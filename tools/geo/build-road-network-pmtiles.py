#!/usr/bin/env python3
"""
build-road-network-pmtiles.py — 사전 계산된 3D 위상 도로망(RDN1 v3) PMTiles v3 빌더

목적:
  복잡한 입체교차로·고가 합류로·진출입 램프의 고도(zM), 지면 대비 띄움(liftM),
  곡선부 편경사/뱅크각(bankDeg), 3D 상판 여부(FLAG_BAKED_DECK), 교량 상부 구조(bridge:structure),
  도로 부속 구조물(방음벽·방음터널·옹벽·가드레일·요금소·갠트리)을 타일 분할 전에
  전체 글로벌 그래프에서 한 번에 풀어 바이너리 타일로 굽습니다.
  앱 런타임은 타일을 받아 복잡한 휴리스틱 추론 없이 그대로 3D 상판/구조물 메시만 그립니다.

지원 입력:
  1) --pbf <path.osm.pbf> [--bbox ...]: osmium으로 전체 권역 도로망+구조물 추출 → 글로벌 3D 솔버 → z13 타일 분할
  2) --mvt <path_mvt_v2.pmtiles>: 기존 MVT PMTiles에서 순수 Python으로 추출 (osmium 불필요)
  3) --dem <path_dem.pmtiles>: 선택. 있으면 지형 고도 샘플링 + 글로벌 경사/층수/램프/뱅크각/구조물 고도 풀이

RDN1 v3 바이너리 규격 (Little-Endian, 타일별 gzip, v1/v2 하위 호환):
  Header (32B): <4sBBHddII
    magic=b"RDN1", version=3, zoom, flags(bit0=hasZ, bit1=globalBaked, bit2=hasProps, bit3=roadZ),
    tileLat(f64), tileLon(f64), edgeCount(u32), junctionCount(u32)
  Junctions (junctionCount * 12B): <ffhH
    dLat(f32), dLon(f32), elevDm(i16, -32768=없음), degree(u16)
  Edges (edgeCount * (12B + ptCount * 12B)):
    Edge (12B): <HHHBBBbH
      uNode(u16, 0xFFFF=없음), vNode(u16, 0xFFFF=없음), widthDm(u16),
      clsId(u8: 하위 4bit=roadClass 0..6, 상위 4bit=bridgeStruct 0..4), flags(u8), lanes(u8), layer(i8), ptCount(u16)
    Vertices v2/v3 (ptCount * 12B): <ffhBb
      dLat(f32), dLon(f32), zDm(i16, -32768=없음), liftDm(u8, 0.1m, 0..25.5m), bankQ(i8, 0.25deg)
    (v1 호환: ptCount * 10B: <ffh)
  Props (v3, hFlags & 4 일 때만 후미에 추가):
    PropHeader (8B): <II (propLineCount, propPointCount)
    PropLines: Header <BBBH (kind, heightDm, flags, ptCount) + Verts <ffh (dLat, dLon, zDm)
    PropPoints (16B): <ffhBBBBH (dLat, dLon, zDm, kind, heightDm, width2Dm[0.2m], flags, yawCdeg[0.01deg])

flags 비트:
  1: bridge, 2: tunnel, 4: ramp, 8: noSidewalk, 16: oneway, 32: reverseOneway, 64: hasZ, 128: bakedDeck
"""

from __future__ import annotations

import argparse
import bisect
import gc
import gzip
import importlib.util
import io
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
from collections import Counter, OrderedDict, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

HERE = Path(__file__).resolve().parent

_demb_spec = importlib.util.spec_from_file_location("demb", HERE / "build-kr-dem-pmtiles.py")
assert _demb_spec is not None and _demb_spec.loader is not None
demb = importlib.util.module_from_spec(_demb_spec)
sys.modules["demb"] = demb
_demb_spec.loader.exec_module(demb)

_far1_spec = importlib.util.spec_from_file_location("far1", HERE / "build-far1-pmtiles.py")
assert _far1_spec is not None and _far1_spec.loader is not None
far1 = importlib.util.module_from_spec(_far1_spec)
sys.modules["far1"] = far1
_far1_spec.loader.exec_module(far1)

sys.path.insert(0, str(HERE))
import bank_walls  # noqa: E402
import bridge_frames  # noqa: E402
import road_lanes  # noqa: E402
import sea_works  # noqa: E402

RDN1_MAGIC = b"RDN1"
RDN1_VERSION = 3
RDN1_DEFAULT_ZOOM = 13
HEADER_FMT = "<4sBBHddII"
HEADER_SIZE = struct.calcsize(HEADER_FMT)   # 32B
JUNC_FMT = "<ffhH"
JUNC_SIZE = struct.calcsize(JUNC_FMT)       # 12B
EDGE_FMT = "<HHHBBBbH"
EDGE_SIZE = struct.calcsize(EDGE_FMT)       # 12B
VERT_V1_FMT = "<ffh"
VERT_V1_SIZE = struct.calcsize(VERT_V1_FMT) # 10B
VERT_V2_FMT = "<ffhBb"
VERT_V2_SIZE = struct.calcsize(VERT_V2_FMT) # 12B
PROP_HDR_FMT = "<II"
PROP_HDR_SIZE = struct.calcsize(PROP_HDR_FMT)       # 8B
PROP_LINE_FMT = "<BBBH"
PROP_LINE_SIZE = struct.calcsize(PROP_LINE_FMT)     # 5B
PROP_LINE_VERT_FMT = "<ffh"
PROP_LINE_VERT_SIZE = struct.calcsize(PROP_LINE_VERT_FMT)  # 10B
PROP_PT_FMT = "<ffhBBBBH"
PROP_PT_SIZE = struct.calcsize(PROP_PT_FMT)         # 16B

NO_NODE = 0xFFFF
NO_ELEV_DM = -32768

HFLAG_HAS_Z = 1
HFLAG_GLOBAL_BAKED = 2
HFLAG_HAS_PROPS = 4
HFLAG_ROAD_Z = 8        # 땅 도로도 다리와 한 식으로 푼 높이를 가짐(road_profile.py). 앱은 다시 풀지 않고 땅을 여기에 맞춤

PROP_FLAG_HAS_Z = 1
PROP_FLAG_ON_DECK = 2

TUNNEL_PLAIN_U, TUNNEL_PLAIN_V = 1, 2
FLAG_BRIDGE = 1
FLAG_TUNNEL = 2
FLAG_RAMP = 4
FLAG_NO_SIDEWALK = 8
FLAG_ONEWAY = 16
FLAG_REV_ONEWAY = 32
FLAG_HAS_Z = 64
FLAG_BAKED_DECK = 128

CLASS_TO_ID = {
    "motorway": 0,
    "trunk": 1,
    "primary": 2,
    "secondary": 3,
    "tertiary": 4,
    "minor": 5,
    "service": 6,
    "rail": 7,
    "subway": 8,
    "light_rail": 9,
    "monorail": 10,
    "tram": 11,
}
ID_TO_CLASS = {v: k for k, v in CLASS_TO_ID.items()}
RAIL_CLASS_IDS = {7, 8, 9, 10, 11}
VIADUCT_CLASS_IDS = {0, 1, 2, 3, 4, 7, 8, 9, 10, 11}  # motorway..tertiary + railways

ROAD_WIDTH_M = {
    "motorway": 24.0,
    "trunk": 20.0,
    "primary": 16.0,
    "secondary": 12.0,
    "tertiary": 10.0,
    "minor": 7.0,
    "service": 5.0,
    "rail": 4.5,
    "subway": 4.4,
    "light_rail": 4.0,
    "monorail": 3.4,
    "tram": 3.4,
}

ROAD_MAX_GRADE = {
    0: 0.06,  # motorway
    1: 0.08,  # trunk
    2: 0.10,  # primary
    3: 0.12,  # secondary
    4: 0.14,  # tertiary
    5: 0.18,  # minor
    6: 0.22,  # service
    7: 0.035, # rail
    8: 0.04,  # subway
    9: 0.05,  # light_rail
    10: 0.06, # monorail
    11: 0.06, # tram
}

HW_CLASS_MAP = {
    "motorway": "motorway",
    "motorway_link": "motorway",
    "trunk": "trunk",
    "trunk_link": "trunk",
    "primary": "primary",
    "primary_link": "primary",
    "secondary": "secondary",
    "secondary_link": "secondary",
    "tertiary": "tertiary",
    "tertiary_link": "tertiary",
    "residential": "minor",
    "unclassified": "minor",
    "living_street": "minor",
    "road": "minor",
}

RAIL_CLASS_MAP = {
    "rail": "rail",
    "subway": "subway",
    "light_rail": "light_rail",
    "monorail": "monorail",
    "tram": "tram",
    "narrow_gauge": "rail",
}

BRIDGE_STRUCT_TO_ID = {
    "beam": 0,
    "arch": 1,
    "tied-arch": 1,
    "tied_arch": 1,
    "truss": 2,
    "cable-stayed": 3,
    "cable_stayed": 3,
    "suspension": 4,
}

PROP_LINE_NOISE_BARRIER = 1
PROP_LINE_NOISE_TUNNEL = 2
PROP_LINE_RETAINING_WALL = 3
PROP_LINE_GUARD_RAIL = 4
PROP_LINE_JERSEY_BARRIER = 5
PROP_LINE_PLATFORM = 6
PROP_LINE_BRIDGE_MEMBER = 7      # 다리 상부 구조: 강재 부재(height = 굵기, zM = 부재 가운데의 절대 고도)
PROP_LINE_BRIDGE_TOWER = 8       # 다리 상부 구조: 주탑
PROP_LINE_BRIDGE_SPAN = 9        # 그리지 않음: 케이블 · 트러스 · 아치가 받쳐 앱이 교각을 세우지 않을 구간(height = 반폭, zM = 노면)

PROP_PT_TOLL_BOOTH = 1
PROP_PT_GANTRY = 2

LAYER_STEP_M = 7.0
MIN_VIADUCT_WIDTH_M = 6.0
MIN_RAMP_WIDTH_M = 3.5
MIN_RAIL_WIDTH_M = 3.0
DECK_RESAMPLE_M = 12.0
MAX_BANK_DEG = 5.5


@dataclass
class RoadJunction:
    lat: float
    lon: float
    elev_m: Optional[float] = None
    degree: int = 0


@dataclass
class RoadEdge:
    u_node: int
    v_node: int
    width_m: float
    cls_id: int
    flags: int
    lanes: int
    layer: int
    # List of (lat, lon, z_m_or_None)
    pts: List[Tuple[float, float, Optional[float]]] = field(default_factory=list)
    # Per-vertex clearance above local DEM (m) and superelevation bank angle (deg)
    lifts: Optional[List[float]] = None
    banks_deg: Optional[List[float]] = None
    # RDN1 v3: 0=beam, 1=arch, 2=truss, 3=cable-stayed, 4=suspension
    # 터널 엣지에서는 뜻이 다름: 산악 터널 입구를 세우지 않을 끝(TUNNEL_PLAIN_U · TUNNEL_PLAIN_V)
    bridge_struct: int = 0
    # In-memory only: OSM embankment=yes on rail (low raised earth deck)
    embankment: bool = False
    # In-memory only: 지하도 높이 제한(m, 0 = 모름)
    clear_m: float = 0.0


@dataclass
class PropLine:
    kind: int
    height_m: float
    flags: int = 0
    pts: List[Tuple[float, float, Optional[float]]] = field(default_factory=list)
    near_only: bool = False      # In-memory only: 성긴 줌(먼 거리)에는 담지 않음


@dataclass
class PropPoint:
    lat: float
    lon: float
    z_m: Optional[float]
    kind: int
    height_m: float
    width_m: float
    yaw_deg: float
    flags: int = 0


def _tile_center_lonlat(z: int, x: int, y: int) -> Tuple[float, float]:
    w, s, e, n = demb.tile_bbox_lonlat(z, x, y)
    return (w + e) * 0.5, (s + n) * 0.5


def _clamp_u16_dm(v: float) -> int:
    return max(0, min(65535, int(round(v * 10.0))))


def _clamp_u8_dm(v: float) -> int:
    return max(0, min(255, int(round(v * 10.0))))


def _clamp_bank_q(deg: float) -> int:
    # 0.25 deg steps, i8 range [-127, 127]
    return max(-127, min(127, int(round(deg * 4.0))))


def _clamp_elev_dm(v: Optional[float]) -> int:
    if v is None or not math.isfinite(v):
        return NO_ELEV_DM
    return max(-32767, min(32767, int(round(v * 10.0))))


def _parse_float(val: object) -> Optional[float]:
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return float(val) if math.isfinite(val) else None
    try:
        s = str(val).strip().lower().replace("m", "").split(";")[0].strip()
        if not s:
            return None
        v = float(s)
        return v if math.isfinite(v) else None
    except Exception:
        return None


def _lonlat_to_tile(lon: float, lat: float, z: int) -> Tuple[int, int]:
    n = 1 << z
    tx = int((lon + 180.0) / 360.0 * n)
    lat_r = math.radians(max(-85.05112878, min(85.05112878, lat)))
    ty = int((1.0 - math.asinh(math.tan(lat_r)) / math.pi) * 0.5 * n)
    return max(0, min(n - 1, tx)), max(0, min(n - 1, ty))


def _edge_length_m(pts: Sequence[Tuple[float, float, Optional[float]]], m_lat: float, m_lon: float) -> float:
    total = 0.0
    for i in range(1, len(pts)):
        total += math.hypot((pts[i][0] - pts[i - 1][0]) * m_lat, (pts[i][1] - pts[i - 1][1]) * m_lon)
    return total


def _resample_pts_ll(
    pts: Sequence[Tuple[float, float, Optional[float]]],
    step_m: float,
    m_lat: float,
    m_lon: float,
) -> List[Tuple[float, float, Optional[float]]]:
    if len(pts) < 2:
        return list(pts)
    out: List[Tuple[float, float, Optional[float]]] = [pts[0]]
    left = step_m
    for k in range(1, len(pts)):
        p0, p1 = pts[k - 1], pts[k]
        seg = math.hypot((p1[0] - p0[0]) * m_lat, (p1[1] - p0[1]) * m_lon)
        if seg < 1e-3:
            continue
        s = left
        while s <= seg:
            f = s / seg
            out.append((p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f, None))
            s += step_m
        left = s - seg
    end = pts[-1]
    if math.hypot((out[-1][0] - end[0]) * m_lat, (out[-1][1] - end[1]) * m_lon) > 0.5:
        out.append(end)
    else:
        out[-1] = end
    return out


BANK_WINDOW_M = 20.0     # 휘었는지는 앞뒤 이만큼의 방향 차이로 봄(점 사이 잔 꺾임 · 차로가 옆으로 비켜나는 자리를 굽은 길로 잘못 보지 않게)
BANK_MIN_KAPPA = 1 / 600  # 이보다 완만하면 곧은 길


def _compute_banks_deg(
    pts: Sequence[Tuple[float, float, Optional[float]]],
    lifts: Sequence[float],
    m_lat: float,
    m_lon: float,
    before: Sequence[Tuple[float, float]] = (),
    after: Sequence[Tuple[float, float]] = (),
) -> List[float]:
    """곡률에 비례한 편경사(최대 ±5.5°): 반경 60m → ~3°, 반경 35m → ~5.2°. before · after 는 양 끝 너머로 이어지는 길의 점들."""
    n = len(pts)
    if n < 2:
        return [0.0] * n
    line = [(p[1] * m_lon, -p[0] * m_lat) for p in (*before, *pts, *after)]
    cum = [0.0]
    for a, b in zip(line, line[1:]):
        cum.append(cum[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
    w = min(BANK_WINDOW_M, cum[-1] * 0.5)
    if w < BANK_WINDOW_M * 0.5:
        return [0.0] * n

    def at(s: float) -> Tuple[float, float]:
        k = max(1, min(len(cum) - 1, bisect.bisect_left(cum, s)))
        f = (s - cum[k - 1]) / max(1e-6, cum[k] - cum[k - 1])
        return line[k - 1][0] + (line[k][0] - line[k - 1][0]) * f, line[k - 1][1] + (line[k][1] - line[k - 1][1]) * f

    out = [0.0] * n
    for k in range(n):
        s = max(w, min(cum[-1] - w, cum[len(before) + k]))
        p, q, r = at(s - w), at(s), at(s + w)
        ax, az, bx, bz = q[0] - p[0], q[1] - p[1], r[0] - q[0], r[1] - q[1]
        kappa = math.atan2(ax * bz - az * bx, ax * bx + az * bz) / w      # 1/m, 부호 = 도는 쪽
        kappa = math.copysign(max(0.0, abs(kappa) - BANK_MIN_KAPPA), kappa)
        # 지면 접속부(lift < 1.5m)에서는 0°로 자연 감쇠
        taper = max(0.0, min(1.0, lifts[k] / 1.5)) if k < len(lifts) else 0.0
        out[k] = max(-MAX_BANK_DEG, min(MAX_BANK_DEG, kappa * 180.0)) * taper
    return out


def _bank_decks(edges: Sequence[RoadEdge], m_lat: float, m_lon: float) -> None:
    """상판 편경사. 선분 끝에서는 곧게 이어지는 다음 선분까지 이어서 재므로 이음매 양쪽이 같은 기울기가 됩니다."""
    arms: Dict[int, List[Tuple[int, bool]]] = defaultdict(list)
    for ei, e in enumerate(edges):
        if not e.flags & FLAG_TUNNEL and len(e.pts) >= 2:
            arms[e.u_node].append((ei, True))
            arms[e.v_node].append((ei, False))

    def beyond(ei: int, at_start: bool) -> List[Tuple[float, float]]:
        out: List[Tuple[float, float]] = []
        run, seen = 0.0, {ei}
        while run < BANK_WINDOW_M:
            e = edges[ei]
            end = e.pts[0] if at_start else e.pts[-1]
            d = _unit_dir_end(e.pts, at_start, m_lat, m_lon)      # 선분이 놓인 방향(끝에서 안쪽이든 바깥쪽이든 부호는 아래에서 맞춤)
            d = d if at_start else (-d[0], -d[1])                 # 끝에서 제 선분 안쪽
            best, pick = -0.85, None
            for x, st in arms[e.u_node if at_start else e.v_node]:
                o = edges[x]
                p = o.pts[0] if st else o.pts[-1]
                if x in seen or (o.cls_id in RAIL_CLASS_IDS) != (e.cls_id in RAIL_CLASS_IDS) or math.hypot((p[0] - end[0]) * m_lat, (p[1] - end[1]) * m_lon) > 0.5:
                    continue
                v = _unit_dir_end(o.pts, st, m_lat, m_lon)
                v = v if st else (-v[0], -v[1])
                if v[0] * d[0] + v[1] * d[1] < best:
                    best, pick = v[0] * d[0] + v[1] * d[1], (x, st)
            if pick is None:
                break
            ei, st = pick
            seen.add(ei)
            q = edges[ei].pts if st else edges[ei].pts[::-1]
            for a, b in zip(q, q[1:]):
                out.append((b[0], b[1]))
                run += math.hypot((b[0] - a[0]) * m_lat, (b[1] - a[1]) * m_lon)
                if run >= BANK_WINDOW_M:
                    break
            at_start = not st
        return out

    for ei, e in enumerate(edges):
        if e.flags & FLAG_BAKED_DECK and e.layer >= 0 and e.lifts and not e.flags & FLAG_TUNNEL:
            e.banks_deg = _compute_banks_deg(e.pts, e.lifts, m_lat, m_lon, beyond(ei, True)[::-1], beyond(ei, False))


def _clamp_u8_2dm(v: float) -> int:
    # 0.2m step, u8 range [0, 51.0m]
    return max(0, min(255, int(round(v * 5.0))))


def _clamp_yaw_cdeg(deg: float) -> int:
    # 0.01 deg step, [0, 35999]
    return int(round((deg % 360.0) * 100.0)) % 36000


def encode_rdn1_tile(
    z: int,
    tx: int,
    ty: int,
    junctions: Sequence[RoadJunction],
    edges: Sequence[RoadEdge],
    has_z: bool = False,
    global_baked: bool = False,
    prop_lines: Sequence[PropLine] = (),
    prop_points: Sequence[PropPoint] = (),
) -> bytes:
    tile_lon, tile_lat = _tile_center_lonlat(z, tx, ty)
    valid_edges = [e for e in edges if 2 <= len(e.pts) <= 65535]
    valid_plines = [pl for pl in prop_lines if 2 <= len(pl.pts) <= 65535]
    valid_ppts = list(prop_points)
    has_props = bool(valid_plines or valid_ppts)
    h_flags = (
        (HFLAG_HAS_Z if has_z else 0)
        | (HFLAG_GLOBAL_BAKED if global_baked else 0)
        | (HFLAG_HAS_PROPS if has_props else 0)
        | (HFLAG_ROAD_Z if has_z and global_baked else 0)
    )
    buf = bytearray()
    buf.extend(struct.pack(
        HEADER_FMT,
        RDN1_MAGIC,
        RDN1_VERSION,
        z,
        h_flags,
        tile_lat,
        tile_lon,
        len(valid_edges),
        len(junctions),
    ))
    for j in junctions:
        buf.extend(struct.pack(
            JUNC_FMT,
            j.lat - tile_lat,
            j.lon - tile_lon,
            _clamp_elev_dm(j.elev_m),
            min(65535, j.degree),
        ))
    for e in valid_edges:
        ef = e.flags
        if has_z and any(p[2] is not None for p in e.pts):
            ef |= FLAG_HAS_Z
        packed_cls = (e.cls_id & 0x0F) | ((e.bridge_struct & 0x0F) << 4)
        buf.extend(struct.pack(
            EDGE_FMT,
            e.u_node if 0 <= e.u_node < NO_NODE else NO_NODE,
            e.v_node if 0 <= e.v_node < NO_NODE else NO_NODE,
            _clamp_u16_dm(e.width_m),
            packed_cls,
            ef,
            max(0, min(255, e.lanes)),
            max(-5, min(5, e.layer)),
            len(e.pts),
        ))
        lifts = e.lifts
        banks = e.banks_deg
        for idx, (lat, lon, z_m) in enumerate(e.pts):
            lm = lifts[idx] if lifts is not None and idx < len(lifts) else 0.0
            bd = banks[idx] if banks is not None and idx < len(banks) else 0.0
            buf.extend(struct.pack(
                VERT_V2_FMT,
                lat - tile_lat,
                lon - tile_lon,
                _clamp_elev_dm(z_m),
                _clamp_u8_dm(lm),
                _clamp_bank_q(bd),
            ))
    if has_props:
        buf.extend(struct.pack(PROP_HDR_FMT, len(valid_plines), len(valid_ppts)))
        for pl in valid_plines:
            pf = pl.flags
            if any(p[2] is not None for p in pl.pts):
                pf |= PROP_FLAG_HAS_Z
            buf.extend(struct.pack(
                PROP_LINE_FMT,
                max(0, min(255, pl.kind)),
                _clamp_u8_dm(pl.height_m),
                pf,
                len(pl.pts),
            ))
            for lat, lon, z_m in pl.pts:
                buf.extend(struct.pack(
                    PROP_LINE_VERT_FMT,
                    lat - tile_lat,
                    lon - tile_lon,
                    _clamp_elev_dm(z_m),
                ))
        for pp in valid_ppts:
            pf = pp.flags | (PROP_FLAG_HAS_Z if pp.z_m is not None else 0)
            buf.extend(struct.pack(
                PROP_PT_FMT,
                pp.lat - tile_lat,
                pp.lon - tile_lon,
                _clamp_elev_dm(pp.z_m),
                max(0, min(255, pp.kind)),
                _clamp_u8_dm(pp.height_m),
                _clamp_u8_2dm(pp.width_m),
                pf,
                _clamp_yaw_cdeg(pp.yaw_deg),
            ))
    return gzip.compress(bytes(buf), compresslevel=9, mtime=0)


def decode_rdn1_tile(gz_bytes: bytes) -> Dict[str, object]:
    raw = gzip.decompress(gz_bytes) if gz_bytes[:2] == b"\x1f\x8b" else gz_bytes
    magic, ver, z, h_flags, t_lat, t_lon, e_cnt, j_cnt = struct.unpack_from(HEADER_FMT, raw, 0)
    assert magic == RDN1_MAGIC and ver in (1, 2, 3), f"bad RDN1 header: {magic!r} v{ver}"
    off = HEADER_SIZE
    juncs: List[RoadJunction] = []
    for _ in range(j_cnt):
        dlat, dlon, el_dm, deg = struct.unpack_from(JUNC_FMT, raw, off)
        off += JUNC_SIZE
        juncs.append(RoadJunction(
            lat=t_lat + dlat,
            lon=t_lon + dlon,
            elev_m=None if el_dm == NO_ELEV_DM else el_dm * 0.1,
            degree=deg,
        ))
    edges: List[RoadEdge] = []
    for _ in range(e_cnt):
        un, vn, w_dm, raw_cid, ef, lanes, layer, p_cnt = struct.unpack_from(EDGE_FMT, raw, off)
        off += EDGE_SIZE
        cid = raw_cid & 0x0F
        bstruct = (raw_cid >> 4) & 0x0F if ver >= 3 else 0
        pts: List[Tuple[float, float, Optional[float]]] = []
        lifts: Optional[List[float]] = [] if ver >= 2 else None
        banks: Optional[List[float]] = [] if ver >= 2 else None
        for _ in range(p_cnt):
            if ver >= 2:
                dlat, dlon, z_dm, lift_dm, bank_q = struct.unpack_from(VERT_V2_FMT, raw, off)
                off += VERT_V2_SIZE
                lifts.append(lift_dm * 0.1)  # type: ignore[union-attr]
                banks.append(bank_q * 0.25)  # type: ignore[union-attr]
            else:
                dlat, dlon, z_dm = struct.unpack_from(VERT_V1_FMT, raw, off)
                off += VERT_V1_SIZE
            pts.append((t_lat + dlat, t_lon + dlon, None if z_dm == NO_ELEV_DM else z_dm * 0.1))
        edges.append(RoadEdge(
            u_node=un,
            v_node=vn,
            width_m=w_dm * 0.1,
            cls_id=cid,
            flags=ef,
            lanes=lanes,
            layer=layer,
            pts=pts,
            lifts=lifts,
            banks_deg=banks,
            bridge_struct=bstruct,
        ))
    prop_lines: List[PropLine] = []
    prop_points: List[PropPoint] = []
    if (h_flags & HFLAG_HAS_PROPS) != 0:
        pl_cnt, pp_cnt = struct.unpack_from(PROP_HDR_FMT, raw, off)
        off += PROP_HDR_SIZE
        for _ in range(pl_cnt):
            kind, h_dm, pf, p_cnt = struct.unpack_from(PROP_LINE_FMT, raw, off)
            off += PROP_LINE_SIZE
            p_pts: List[Tuple[float, float, Optional[float]]] = []
            for _ in range(p_cnt):
                dlat, dlon, z_dm = struct.unpack_from(PROP_LINE_VERT_FMT, raw, off)
                off += PROP_LINE_VERT_SIZE
                p_pts.append((t_lat + dlat, t_lon + dlon, None if z_dm == NO_ELEV_DM else z_dm * 0.1))
            prop_lines.append(PropLine(kind=kind, height_m=h_dm * 0.1, flags=pf, pts=p_pts))
        for _ in range(pp_cnt):
            dlat, dlon, z_dm, kind, h_dm, w_2dm, pf, yaw_cdeg = struct.unpack_from(PROP_PT_FMT, raw, off)
            off += PROP_PT_SIZE
            prop_points.append(PropPoint(
                lat=t_lat + dlat,
                lon=t_lon + dlon,
                z_m=None if z_dm == NO_ELEV_DM else z_dm * 0.1,
                kind=kind,
                height_m=h_dm * 0.1,
                width_m=w_2dm * 0.2,
                yaw_deg=yaw_cdeg * 0.01,
                flags=pf,
            ))
    assert off == len(raw), f"size mismatch: parsed={off} actual={len(raw)}"
    return {
        "version": ver,
        "zoom": z,
        "has_z": (h_flags & HFLAG_HAS_Z) != 0,
        "global_baked": (h_flags & HFLAG_GLOBAL_BAKED) != 0,
        "has_props": (h_flags & HFLAG_HAS_PROPS) != 0,
        "tile_lat": t_lat,
        "tile_lon": t_lon,
        "junctions": juncs,
        "edges": edges,
        "prop_lines": prop_lines,
        "prop_points": prop_points,
        "raw_bytes": len(raw),
        "gz_bytes": len(gz_bytes),
    }


class DemPmtilesSampler:
    """Terrarium RGB PNG PMTiles v3 파일에서 (lat, lon) 지형 고도(m)를 이중선형 샘플링합니다."""

    def __init__(self, pmtiles_path: Path, zoom: Optional[int] = None, max_cache: int = 48) -> None:
        self.path = pmtiles_path
        self._fp = open(pmtiles_path, "rb")
        hdr = self._fp.read(127)
        if hdr[:7] != b"PMTiles" or hdr[7] != 3:
            self._fp.close()
            raise ValueError(f"지원하지 않는 DEM PMTiles 헤더: {pmtiles_path}")
        root_off, root_len, md_off, md_len, leaf_off, _leaf_len, self._data_off, _data_len = struct.unpack_from("<8Q", hdr, 8)
        self._internal_comp = hdr[97]
        self._tile_comp = hdr[98]
        self.zoom = zoom if zoom is not None else int(hdr[101])
        self.max_cache = max_cache
        self._cache: OrderedDict[Tuple[int, int], object] = OrderedDict()
        self._index: Dict[Tuple[int, int], Tuple[int, int]] = {}

        def _decomp(b: bytes, comp: int) -> bytes:
            return gzip.decompress(b) if comp == 2 else b

        def _read_dir(off: int, ln: int) -> List[Tuple[int, int, int, int]]:
            self._fp.seek(off)
            return far1._decode_pmtiles_directory(_decomp(self._fp.read(ln), self._internal_comp))

        # 땅을 그대로 잰 타일(5 m 표고). 도로 높이가 이 땅을 훨씬 세게 따름(road_profile.py)
        self.bare_tiles = frozenset()
        if md_len:
            self._fp.seek(md_off)
            md = json.loads(_decomp(self._fp.read(md_len), self._internal_comp) or b"{}")
            if md.get("bareZoom") == self.zoom:
                self.bare_tiles = frozenset((x, y) for x, y in md.get("bareTiles", ()))

        stack = _read_dir(root_off, root_len)
        while stack:
            tid, off, ln, rl = stack.pop()
            if rl == 0:
                stack.extend(_read_dir(leaf_off + off, ln))
                continue
            for i in range(rl):
                z, x, y = far1._tile_id_to_zxy(tid + i)
                if z == self.zoom:
                    self._index[(x, y)] = (off, ln)

        self.more: Optional["DemPmtilesSampler"] = None      # 이 파일에 없는 타일을 읽을 다음 파일
        self._tile_size = 256
        from PIL import Image  # noqa: PLC0415
        import numpy as np  # noqa: PLC0415
        self._Image = Image
        self._np = np

    def add(self, other: "DemPmtilesSampler") -> None:
        """두 권역에 걸친 다리: 앞 파일에 없는 타일은 뒤 파일에서"""
        if other.zoom != self.zoom:
            raise ValueError(f"고도 파일의 줌이 다름: {self.zoom} · {other.zoom}")
        if self.more:
            self.more.add(other)
        else:
            self.more = other
        self.bare_tiles |= other.bare_tiles - set(self._index)
        for k in other._index:
            self._index.setdefault(k, None)

    def close(self) -> None:
        self._fp.close()
        if self.more:
            self.more.close()

    def _load_tile(self, tx: int, ty: int):
        key = (tx, ty)
        hit = self._cache.get(key)
        if hit is not None:
            self._cache.move_to_end(key)
            return hit
        ent = self._index.get(key)
        if ent is None:
            if key in self._index:
                elev = self.more._load_tile(tx, ty)
                self._tile_size = self.more._tile_size
                return elev
            return None
        off, ln = ent
        self._fp.seek(self._data_off + off)
        raw = self._fp.read(ln)
        if self._tile_comp == 2:
            raw = gzip.decompress(raw)
        img = self._Image.open(io.BytesIO(raw)).convert("RGB")
        arr = self._np.asarray(img, dtype=self._np.float32)
        elev = arr[:, :, 0] * 256.0 + arr[:, :, 1] + arr[:, :, 2] / 256.0 - 32768.0
        self._tile_size = int(elev.shape[0])
        self._cache[key] = elev
        if len(self._cache) > self.max_cache:
            self._cache.popitem(last=False)
        return elev

    def sample(self, lat: float, lon: float) -> Optional[float]:
        if not self._index:
            return None
        n = 1 << self.zoom
        ts = self._tile_size
        fx_all = ((lon + 180.0) / 360.0) * n * ts - 0.5
        lat_r = math.radians(max(-85.05112878, min(85.05112878, lat)))
        fy_all = (1.0 - math.asinh(math.tan(lat_r)) / math.pi) * 0.5 * n * ts - 0.5
        x0 = int(math.floor(fx_all))
        y0 = int(math.floor(fy_all))
        wx = fx_all - x0
        wy = fy_all - y0

        def _px(gx: int, gy: int) -> Optional[float]:
            tx, px = divmod(gx, ts)
            ty, py = divmod(gy, ts)
            tile = self._load_tile(tx, ty)
            if tile is None:
                return None
            return float(tile[py, px])

        h00 = _px(x0, y0)
        h10 = _px(x0 + 1, y0)
        h01 = _px(x0, y0 + 1)
        h11 = _px(x0 + 1, y0 + 1)
        vals = [v for v in (h00, h10, h01, h11) if v is not None]
        if not vals:
            return None
        if len(vals) < 4:
            return sum(vals) / len(vals)
        top = h00 * (1.0 - wx) + h10 * wx  # type: ignore[operator]
        bot = h01 * (1.0 - wx) + h11 * wx  # type: ignore[operator]
        return top * (1.0 - wy) + bot * wy


def _is_core_elevated_deck(width_m: float, cls_id: int, flags: int, layer: int) -> bool:
    if (flags & FLAG_TUNNEL) != 0:
        return False
    is_bridge = (flags & FLAG_BRIDGE) != 0
    is_ramp = (flags & FLAG_RAMP) != 0
    is_rail = cls_id in RAIL_CLASS_IDS
    is_elev = is_bridge or layer >= 1
    if not is_elev:
        return False
    if is_rail:
        return is_bridge or width_m >= MIN_RAIL_WIDTH_M
    fits_width = (is_ramp or cls_id in VIADUCT_CLASS_IDS) and (
        width_m >= MIN_RAMP_WIDTH_M if is_ramp else width_m >= MIN_VIADUCT_WIDTH_M
    )
    return is_bridge or fits_width


def _z_along(pts: Sequence[Tuple[float, float, Optional[float]]], from_start: bool, dist_m: float, default: float) -> float:
    """끝에서 dist_m 만큼 들어간 자리의 높이."""
    q = pts if from_start else pts[::-1]
    c = 111320.0 * math.cos(math.radians(q[0][0]))
    run = 0.0
    for a, b in zip(q, q[1:]):
        seg = math.hypot((b[0] - a[0]) * 111320.0, (b[1] - a[1]) * c)
        if a[2] is None or b[2] is None:
            return default
        if run + seg >= dist_m:
            return a[2] + (b[2] - a[2]) * (dist_m - run) / max(1e-6, seg)
        run += seg
    return default if q[-1][2] is None else q[-1][2]


def _unit_dir_end(
    pts: Sequence[Tuple[float, float, Optional[float]]],
    at_start: bool,
    m_lat: float,
    m_lon: float,
) -> Tuple[float, float]:
    if len(pts) < 2:
        return (1.0, 0.0)
    if at_start:
        dx = (pts[1][1] - pts[0][1]) * m_lon
        dz = -(pts[1][0] - pts[0][0]) * m_lat
    else:
        dx = (pts[-1][1] - pts[-2][1]) * m_lon
        dz = -(pts[-1][0] - pts[-2][0]) * m_lat
    l = math.hypot(dx, dz)
    return (dx / l, dz / l) if l > 1e-4 else (1.0, 0.0)


def _span_over_low_roads(edges, juncs, node_z, edge_z, edge_gz, baked, core, lows, m_lat: float, m_lon: float) -> int:
    """아래로 지나는 길(lows)의 노면 위에 놓인 땅 도로 구간을 상판으로 바꿉니다. 띄움은 아랫길 노면부터."""
    CELL, GAP_M, MARGIN_M = 30.0, 3.0, 1.5
    grid: Dict[Tuple[int, int], List[Tuple]] = defaultdict(list)
    near_e: set[int] = set()
    pos = lambda p: (p[1] * m_lon, p[0] * m_lat)
    for lo in lows:
        if edge_z[lo] is None:
            continue
        r = edges[lo].width_m * 0.5 + MARGIN_M
        for k in range(1, len(edges[lo].pts)):
            (ax, ay), (bx, by) = pos(edges[lo].pts[k - 1]), pos(edges[lo].pts[k])
            sg = (lo, r, ax, ay, bx, by, edge_z[lo][k - 1], edge_z[lo][k])
            for cx in range(math.floor((min(ax, bx) - r) / CELL), math.floor((max(ax, bx) + r) / CELL) + 1):
                for cy in range(math.floor((min(ay, by) - r) / CELL), math.floor((max(ay, by) + r) / CELL) + 1):
                    grid[(cx, cy)].append(sg)

    def low_at(ei: int, x: float, y: float, z: float) -> Optional[float]:
        best = None
        for lo, r, ax, ay, bx, by, z0, z1 in grid.get((math.floor(x / CELL), math.floor(y / CELL)), ()):
            if lo == ei:
                continue
            dx, dy = bx - ax, by - ay
            t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / max(1e-6, dx * dx + dy * dy)))
            zl = z0 + (z1 - z0) * t
            if z - zl > GAP_M and math.hypot(x - ax - dx * t, y - ay - dy * t) < r and (best is None or zl > best):
                best = zl
        return best

    done = 0
    for ei in range(len(edges)):
        e, zs = edges[ei], edge_z[ei]
        if baked[ei] or zs is None or e.flags & FLAG_TUNNEL:
            continue
        P = [pos(p) for p in e.pts]
        if not any((math.floor((a[0] + (b[0] - a[0]) * q) / CELL), math.floor((a[1] + (b[1] - a[1]) * q) / CELL)) in grid for a, b in zip(P, P[1:]) for q in (0.0, 0.5, 1.0)):
            continue
        # 1 m 마다 아랫길 위인지 보고, 바뀌는 자리에 점을 넣음
        pts, z, gz, on = [e.pts[0]], [zs[0]], [edge_gz[ei][0]], [low_at(ei, *P[0], zs[0])]
        for k in range(1, len(P)):
            (ax, ay), (bx, by) = P[k - 1], P[k]
            n = max(1, math.ceil(math.hypot(bx - ax, by - ay)))
            prev = on[-1]
            for q in range(1, n + 1):
                t = q / n
                zz = zs[k - 1] + (zs[k] - zs[k - 1]) * t
                v = low_at(ei, ax + (bx - ax) * t, ay + (by - ay) * t, zz)
                if q == n or (v is None) != (prev is None):
                    a, b = e.pts[k - 1], e.pts[k]
                    pts.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, None) if q < n else b)
                    z.append(zz); gz.append(edge_gz[ei][k - 1] + (edge_gz[ei][k] - edge_gz[ei][k - 1]) * t); on.append(v)
                prev = v
        if all(v is None for v in on):
            continue
        # 구간으로 나눔. 상판 끝점은 아랫길 바로 밖(on 이 바뀌기 전후 점)
        cuts, state = [0], on[0] is not None
        for k in range(1, len(on)):
            now = on[k] is not None
            if now != state:
                c = k - 1 if now else k
                if c > cuts[-1] and c < len(on) - 1:
                    cuts.append(c)
                state = now
        cuts.append(len(on) - 1)
        u, last = e.u_node, e.v_node
        for q, (a, b) in enumerate(zip(cuts, cuts[1:])):
            over = any(v is not None for v in on[a + 1:b]) or (on[a] is not None and on[b] is not None)
            v = last
            if q < len(cuts) - 2:
                v = len(juncs)
                juncs.append(RoadJunction(lat=pts[b][0], lon=pts[b][1], degree=2))
                node_z.append(z[b])
            sl = slice(a, b + 1)
            r = RoadEdge(u_node=u, v_node=v, width_m=e.width_m, cls_id=e.cls_id, flags=e.flags | (FLAG_BAKED_DECK if over else 0),
                         lanes=e.lanes, layer=max(1, e.layer) if over else e.layer, pts=pts[sl], bridge_struct=0)
            lowz = [w for w in on[a:b + 1] if w is not None]
            g = [min(gz[k], on[k] if on[k] is not None else lowz[0] if k == a else lowz[-1]) for k in range(a, b + 1)] if over else gz[sl]
            if q == 0:
                edges[ei], edge_z[ei], edge_gz[ei], baked[ei] = r, z[sl], g, over
            else:
                edges.append(r); edge_z.append(z[sl]); edge_gz.append(g); baked.append(over); core.append(False)
            done += over
            u = v
    return done


def _solve_global_3d_network(
    raw_edges: Sequence[Tuple],
    dem_sampler: Optional[DemPmtilesSampler],
    ref_lat: float,
    exact: bool = False,
) -> Tuple[List[RoadJunction], List[RoadEdge]]:
    """도로망 전체의 높이를 풉니다. 진입로를 놓을 자리가 없는 지하차도가 나오면 땅 도로와 함께 풀도록 넣고 다시(많아야 세 번)."""
    sunk: frozenset = frozenset()
    for left in (2, 1, 0):
        juncs, edges, more = _solve_network_pass(raw_edges, dem_sampler, ref_lat, exact, sunk, left == 0)
        if not more:
            break
        print(f"[deck] 자리가 없는 지하차도 {len(more):,}곳을 땅 도로와 함께 다시 풉니다")
        sunk |= more
        del juncs, edges
        gc.collect()
    return juncs, edges


def _solve_network_pass(
    raw_edges: Sequence[Tuple],
    dem_sampler: Optional[DemPmtilesSampler],
    ref_lat: float,
    exact: bool,
    sunk: frozenset,
    last: bool,
) -> Tuple[List[RoadJunction], List[RoadEdge], frozenset]:
    """
    타일 분할 전 전체 권역 도로망을 하나의 위상 그래프로 묶어
    고가 본선 + 접속 합류/분기 램프의 3D 고도(zM)·띄움(liftM)·뱅크각(bankDeg)을 일괄 풀이합니다.
    """
    # 앞 풀이에서 넘어온 것: 엣지 번호 = 함께 풀 얕은 터널, ("mouth", 노드) = 더 낮게 들어가야 하는 다리 끝
    low_mouths = {x[1] for x in sunk if isinstance(x, tuple)}
    sunk = frozenset(x for x in sunk if not isinstance(x, tuple))
    # sunk = 땅 도로와 함께 풀 지하차도(앞 풀이가 찾은 것). 새로 찾으면 셋째 값으로 돌려주고, last 면 있는 대로 끝냅니다.
    import road_profile  # noqa: PLC0415

    m_lat = 110574.0
    m_lon = 111320.0 * max(0.1, math.cos(math.radians(ref_lat)))
    bucket_deg = 0.000018  # ~2m
    # 원본 OSM 은 만나는 길끼리 점을 공유하므로 좌표가 똑같습니다. 거리로 묶으면 다리 이음매 바로 밑을 지나는 길까지 한 점이 됩니다.
    # 타일에서 읽은 자료(--mvt)는 좌표가 반올림돼 있어 2.5 m 로 묶습니다.
    join_m = 0.02 if exact else 2.5

    # 0) T/Y 분기점 분할: 다른 비터널 엣지의 끝점이 중간 정점(2.5m 이내)에 닿으면 분할해 위상 단절 방지 (철도·도로 분리)
    end_buckets: Dict[Tuple[int, int, bool], List[Tuple[float, float]]] = defaultdict(list)
    for item in raw_edges:
        cls_0, flags_0, pts_0 = item[1], item[2], item[5]
        if (flags_0 & FLAG_TUNNEL) != 0 or len(pts_0) < 2:
            continue
        is_rail_0 = cls_0 in RAIL_CLASS_IDS
        for ep in (pts_0[0], pts_0[-1]):
            end_buckets[(int(round(ep[0] / bucket_deg)), int(round(ep[1] / bucket_deg)), is_rail_0)].append((ep[0], ep[1]))

    split_raw_edges: List[Tuple] = []
    for item in raw_edges:
        width_m, cls_id, flags, lanes, layer, pts = item[:6]
        bstruct = int(item[6]) if len(item) >= 7 else 0
        is_emb = bool(item[7]) if len(item) >= 8 else False
        clear = float(item[8]) if len(item) >= 9 else 0.0
        if (flags & FLAG_TUNNEL) != 0 or len(pts) < 3:
            split_raw_edges.append((width_m, cls_id, flags, lanes, layer, pts, bstruct, is_emb, clear))
            continue
        is_rail_e = cls_id in RAIL_CLASS_IDS
        cut_idxs: List[int] = [0]
        for k in range(1, len(pts) - 1):
            lat_k, lon_k = pts[k][0], pts[k][1]
            bx = int(round(lat_k / bucket_deg))
            by = int(round(lon_k / bucket_deg))
            hit = False
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    cand_list = end_buckets.get((bx + dx, by + dy, is_rail_e))
                    if not cand_list:
                        continue
                    for clat, clon in cand_list:
                        if math.hypot((lat_k - clat) * m_lat, (lon_k - clon) * m_lon) <= join_m:
                            hit = True
                            break
                    if hit:
                        break
                if hit:
                    break
            if hit:
                cut_idxs.append(k)
        cut_idxs.append(len(pts) - 1)
        if len(cut_idxs) == 2:
            split_raw_edges.append((width_m, cls_id, flags, lanes, layer, pts, bstruct, is_emb, clear))
        else:
            for ci in range(len(cut_idxs) - 1):
                sub = pts[cut_idxs[ci] : cut_idxs[ci + 1] + 1]
                if len(sub) >= 2:
                    split_raw_edges.append((width_m, cls_id, flags, lanes, layer, sub, bstruct, is_emb, clear))
    end_buckets.clear()

    # 1) 공간+layer+철도여부 기반 초기 노드 생성 (철도와 도로 노드는 병합하지 않음)
    key_to_nid: Dict[Tuple[int, int, int, bool], int] = {}
    juncs: List[RoadJunction] = []
    # 같은 2m 평면 버킷에 속하는 노드 목록 (고가 시·종점 접속 램프 매칭용, 철도·도로 분리)
    pos_to_nids: Dict[Tuple[int, int, bool], List[int]] = defaultdict(list)

    def get_node(lat: float, lon: float, layer_key: int, is_rail: bool) -> int:
        bx = int(round(lat / bucket_deg))
        by = int(round(lon / bucket_deg))
        k = (int(round(lat * 1e7)), int(round(lon * 1e7)), 0, is_rail) if exact else (bx, by, layer_key, is_rail)
        nid = key_to_nid.get(k)
        if nid is None:
            nid = len(juncs)
            key_to_nid[k] = nid
            juncs.append(RoadJunction(lat=lat, lon=lon, degree=0))
            pos_to_nids[(bx, by, is_rail)].append(nid)
        return nid

    edges: List[RoadEdge] = []
    core_elev: List[bool] = []
    for item in split_raw_edges:
        width_m, cls_id, flags, lanes, layer, pts, bstruct, is_emb, clear = item
        if len(pts) < 2:
            continue
        is_core = _is_core_elevated_deck(width_m, cls_id, flags, layer) or (is_emb and (flags & FLAG_TUNNEL) == 0)
        is_rail = cls_id in RAIL_CLASS_IDS
        eff_layer = max(1, min(3, layer)) if (is_core and not is_emb) else (0 if (flags & FLAG_TUNNEL) == 0 else -1)
        un = get_node(pts[0][0], pts[0][1], eff_layer, is_rail)
        vn = get_node(pts[-1][0], pts[-1][1], eff_layer, is_rail)
        edges.append(RoadEdge(
            u_node=un,
            v_node=vn,
            width_m=width_m,
            cls_id=cls_id,
            flags=flags,
            lanes=lanes,
            layer=layer,
            pts=pts,
            bridge_struct=bstruct,
            embankment=is_emb,
            clear_m=clear,
        ))
        core_elev.append(is_core)
    split_raw_edges.clear()

    # 2) 고가 층간 전이(layer=1↔2) 및 고가 시·종점(교대)에서 방향이 이어지는 지상 접속 램프/연결도로/터널 포탈을 같은 노드로 병합
    # (3x3 인접 버킷 2.5m 이내 검사로 셀 경계 누락 방지; 직교 통과 하부도로는 방향 내적 <= 0.35 이므로 분리 유지)
    nid_to_edges: List[List[Tuple[int, bool]]] = [[] for _ in range(len(juncs))]
    for ei, e in enumerate(edges):
        nid_to_edges[e.u_node].append((ei, True))
        nid_to_edges[e.v_node].append((ei, False))

    parent = list(range(len(juncs)))

    def find(a: int) -> int:
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    is_elev_nid = [any(core_elev[ei] for ei, _ in nid_to_edges[n]) for n in range(len(juncs))]
    is_gnd_or_tunnel_nid = [
        (not is_elev_nid[n]) and len(nid_to_edges[n]) > 0
        for n in range(len(juncs))
    ]
    elev_dirs_cache: Dict[int, List[Tuple[float, float]]] = {}
    all_dirs_cache: Dict[int, List[Tuple[float, float]]] = {}

    def _get_elev_dirs(n: int) -> List[Tuple[float, float]]:
        d = elev_dirs_cache.get(n)
        if d is None:
            d = [_unit_dir_end(edges[ei].pts, at_s, m_lat, m_lon) for ei, at_s in nid_to_edges[n] if core_elev[ei]]
            elev_dirs_cache[n] = d
        return d

    def _get_all_dirs(n: int) -> List[Tuple[float, float]]:
        d = all_dirs_cache.get(n)
        if d is None:
            d = [_unit_dir_end(edges[ei].pts, at_s, m_lat, m_lon) for ei, at_s in nid_to_edges[n]]
            all_dirs_cache[n] = d
        return d

    for (bx, by, is_rail_b), nids in ({} if exact else pos_to_nids).items():
        elev_here = [n for n in nids if is_elev_nid[n]]
        if not elev_here:
            continue
        # 3x3 인접 버킷의 후보 노드 수집 (2.5m 이내, 같은 철도/도로 도메인 내)
        cand_elev: List[int] = []
        cand_gnd: List[int] = []
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                nb_nids = pos_to_nids.get((bx + dx, by + dy, is_rail_b))
                if not nb_nids:
                    continue
                for cn in nb_nids:
                    if is_elev_nid[cn]:
                        cand_elev.append(cn)
                    elif is_gnd_or_tunnel_nid[cn]:
                        cand_gnd.append(cn)

        for en in elev_here:
            je = juncs[en]
            e_dirs = _get_elev_dirs(en)
            # 2a) 서로 다른 층(layer=1↔2) 또는 셀 경계에 걸친 연속 고가/교량 끝점 병합
            for eb in cand_elev:
                if eb <= en:
                    continue
                jb = juncs[eb]
                if math.hypot((je.lat - jb.lat) * m_lat, (je.lon - jb.lon) * m_lon) > 2.5:
                    continue
                if any(
                    abs(d1[0] * d2[0] + d1[1] * d2[1]) > 0.35
                    for d1 in e_dirs for d2 in _get_elev_dirs(eb)
                ):
                    union(en, eb)
            # 2b) 고가 시·종점(교대) ↔ 지상 램프/연결도로/터널 포탈 병합
            min_dot = 0.15 if len(e_dirs) == 1 else 0.35
            for gn in cand_gnd:
                jg = juncs[gn]
                if math.hypot((je.lat - jg.lat) * m_lat, (je.lon - jg.lon) * m_lon) > 2.5:
                    continue
                if any(
                    abs(d1[0] * d2[0] + d1[1] * d2[1]) > min_dot
                    for d1 in e_dirs for d2 in _get_all_dirs(gn)
                ):
                    union(en, gn)

    # 병합된 노드 ID 재매핑
    root_to_new: Dict[int, int] = {}
    new_juncs: List[RoadJunction] = []
    for i, j in enumerate(juncs):
        r = find(i)
        ni = root_to_new.get(r)
        if ni is None:
            ni = len(new_juncs)
            root_to_new[r] = ni
            new_juncs.append(RoadJunction(lat=j.lat, lon=j.lon, degree=0))
    juncs = new_juncs
    for e in edges:
        e.u_node = root_to_new[find(e.u_node)]
        e.v_node = root_to_new[find(e.v_node)]
        juncs[e.u_node].degree += 1
        juncs[e.v_node].degree += 1
    key_to_nid.clear()
    pos_to_nids.clear()
    nid_to_edges.clear()
    elev_dirs_cache.clear()
    all_dirs_cache.clear()
    root_to_new.clear()
    del parent, is_elev_nid, is_gnd_or_tunnel_nid, new_juncs
    gc.collect()

    # 3) 최대 4-hop(400m 이하) 접속 합류/분기/루프 램프 승격 (FLAG_BAKED_DECK)
    baked_deck = list(core_elev)
    frontier_nodes = set()
    for ei, e in enumerate(edges):
        if core_elev[ei]:
            frontier_nodes.add(e.u_node)
            frontier_nodes.add(e.v_node)

    for hop in range(4):
        next_nodes = set()
        max_len = 9999.0 if hop == 0 else 400.0
        for ei, e in enumerate(edges):
            if baked_deck[ei] or (e.flags & FLAG_TUNNEL) != 0:
                continue
            if (e.flags & FLAG_RAMP) != 0 and e.width_m >= MIN_RAMP_WIDTH_M:
                if e.u_node in frontier_nodes or e.v_node in frontier_nodes:
                    if _edge_length_m(e.pts, m_lat, m_lon) <= max_len:
                        baked_deck[ei] = True
                        next_nodes.add(e.u_node)
                        next_nodes.add(e.v_node)
        if not next_nodes:
            break
        frontier_nodes = next_nodes

    def _bake_edge(ei: int) -> None:
        e = edges[ei]
        baked_deck[ei] = True
        e.flags |= FLAG_BAKED_DECK
        # 3D 상판 리샘플링: 36m 미만 짧은 교량도 최소 5정점
        elen = _edge_length_m(e.pts, m_lat, m_lon)
        step_m = min(DECK_RESAMPLE_M, max(2.5, elen / 4.0)) if elen < 36.0 else DECK_RESAMPLE_M
        e.pts = road_profile.densify(e.pts, step_m, m_lat, m_lon)

    for ei in range(len(edges)):
        if baked_deck[ei]:
            _bake_edge(ei)

    if dem_sampler is None:
        return juncs, edges, frozenset()

    # 4) 전역 DEM 샘플링 + 고가/램프/지상 노드 분류
    base_ground: List[Optional[float]] = [dem_sampler.sample(j.lat, j.lon) for j in juncs]
    sampled_cnt = sum(1 for v in base_ground if v is not None and math.isfinite(v))
    if sampled_cnt == 0:
        return juncs, edges, frozenset()

    # 전체 영역 외곽 경계 (350m 이내는 bbox 절단 끝점으로 간주)
    min_jlat = min(j.lat for j in juncs)
    max_jlat = max(j.lat for j in juncs)
    min_jlon = min(j.lon for j in juncs)
    max_jlon = max(j.lon for j in juncs)
    border_dlat = 350.0 / m_lat
    border_dlon = 350.0 / m_lon

    def _is_border_node(j: RoadJunction) -> bool:
        return (
            (j.lat - min_jlat) < border_dlat
            or (max_jlat - j.lat) < border_dlat
            or (j.lon - min_jlon) < border_dlon
            or (max_jlon - j.lon) < border_dlon
        )

    # 5) 종단 높이 풀이: 땅 도로 · 다리 · 램프를 한 식으로(road_profile.py). 땅은 나중에 이 높이에 맞춰 깎거나 돋웁니다.
    for ei, e in enumerate(edges):
        if not baked_deck[ei] and (not e.flags & FLAG_TUNNEL or ei in sunk) and len(e.pts) >= 2:
            e.pts = road_profile.densify(e.pts, road_profile.ALLEY_STEP_M if e.cls_id in (5, 6) else road_profile.STEP_M, m_lat, m_lon)
    # 다리가 땅 위 구간 없이 바로 터널로 이어지는 자리(강둑 · 산비탈로 들어가는 철도 · 도로)
    COVER_M = 4.8              # 노면에서 위 땅까지(천장 두께 포함)
    arms_of: Dict[int, List[Tuple[int, bool]]] = defaultdict(list)
    for ei, e in enumerate(edges):
        arms_of[e.u_node].append((ei, True))
        arms_of[e.v_node].append((ei, False))

    def _tunnel_chain(nid: int, reach: float) -> List[Tuple[int, bool, float]]:
        """nid 에서 땅속으로 이어지는 터널들 [(엣지, 시작점부터인가, 앞까지 거리)]. 땅속 갈림에서 멈춤."""
        arms = [a for a in arms_of[nid] if edges[a[0]].flags & FLAG_TUNNEL and a[0] not in sunk]
        out, run = [], 0.0
        while len(arms) == 1 and run < reach and all(arms[0][0] != c[0] for c in out) and len(edges[arms[0][0]].pts) >= 2:
            ei, st = arms[0]
            out.append((ei, st, run))
            run += _edge_length_m(edges[ei].pts, m_lat, m_lon)
            nxt = [a for a in arms_of[edges[ei].v_node if st else edges[ei].u_node] if a[0] != ei]
            arms = nxt if len(nxt) == 1 and edges[nxt[0][0]].flags & FLAG_TUNNEL and nxt[0][0] not in sunk else []
        return out

    def _chain_line(chain) -> List[Tuple[float, float]]:
        line: List[Tuple[float, float]] = []
        for ei, st, _ in chain:
            q = [(p[0], p[1]) for p in (edges[ei].pts if st else edges[ei].pts[::-1])]
            line += q[1:] if line else q
        return line

    def _ground_along(line, reach: float, step: float = 2.0) -> List[Tuple[float, float]]:
        """line 을 따라 (거리, 땅 높이)."""
        out, run, want = [], 0.0, 0.0
        for a, b in zip(line, line[1:]):
            l = math.hypot((b[0] - a[0]) * m_lat, (b[1] - a[1]) * m_lon)
            while l > 1e-6 and want <= min(run + l, reach):
                t = (want - run) / l
                v = dem_sampler.sample(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
                if v is None or not math.isfinite(v):
                    return out
                out.append((want, v))
                want += step
            run += l
        return out

    COVERED_M = 130.0          # 다리 사이의 이보다 짧은 철도 터널은 땅을 뚫은 것이 아니라 덮개
    MOUTH_LOOK_M = 45.0        # 이 안에서 땅이 솟는 만큼 낮게 들어감
    MOUTH_DIP_M = 2.0          # 다리 끝이 그 자리 땅보다 이보다 낮아지지는 않음(나머지는 안쪽에서 내려감)
    mouths: Dict[int, float] = {}
    for nid, arms in arms_of.items():
        decks_here = [a for a, _ in arms if baked_deck[a] and not edges[a].flags & FLAG_TUNNEL]
        if not decks_here or any(not baked_deck[a] and not edges[a].flags & FLAG_TUNNEL for a, _ in arms):
            continue
        chain = _tunnel_chain(nid, MOUTH_LOOK_M)
        g = _ground_along(_chain_line(chain), MOUTH_LOOK_M) if chain else []
        if g:
            dip = COVER_M + 0.5 if nid in low_mouths else MOUTH_DIP_M
            mouths[nid] = g[0][1] - dip if nid in low_mouths else min(g[0][1], max(g[0][1] - dip, max(v for _, v in g) - COVER_M - 0.5))
    node_z, edge_z, edge_gz, cross_info = road_profile.solve_road_profiles(
        edges, len(juncs), baked_deck, core_elev, [_is_border_node(j) for j in juncs], FLAG_TUNNEL, FLAG_RAMP, FLAG_BRIDGE, dem_sampler, m_lat, m_lon, sunk, mouths)
    # 5a) 짧은 지하차도는 열린 길로(윗길이 짧은 다리가 됨). 긴 것은 터널로 두고 양 끝에 입구를 세움
    OPEN_TUNNEL_M = 80.0
    for ei in sunk:
        if edge_z[ei] is not None and _edge_length_m(edges[ei].pts, m_lat, m_lon) <= (COVERED_M if edges[ei].cls_id in RAIL_CLASS_IDS else OPEN_TUNNEL_M):
            edges[ei].flags &= ~FLAG_TUNNEL
            edges[ei].layer = 0
            # 고가 사이의 덮개(역사 · 건물 밑): 땅보다 높으면 다리로 이음
            if max(a - g for a, g in zip(edge_z[ei], edge_gz[ei])) > 1.2 and any(baked_deck[a] for n in (edges[ei].u_node, edges[ei].v_node) for a, _ in arms_of[n]):
                baked_deck[ei] = True
                edges[ei].flags |= FLAG_BAKED_DECK
                edges[ei].layer = 1
    # 5b) 땅에 그냥 누워 있는 램프는 일반 도로로 되돌립니다(땅 위에 상판을 겹쳐 깔지 않게).
    for ei, e in enumerate(edges):
        if baked_deck[ei] and not core_elev[ei] and edge_z[ei] is not None and max(a - g for a, g in zip(edge_z[ei], edge_gz[ei])) < 0.7:
            baked_deck[ei] = False
            e.flags &= ~FLAG_BAKED_DECK
    # 5c) 다리로 오르느라 땅보다 높아진 땅 도로 구간은 옹벽 진입로(상판)로 바꿉니다. 다리에서 이어진 구간만.
    APPROACH_ON_M, APPROACH_OFF_M = 1.2, 0.5
    touch: Dict[int, List[int]] = defaultdict(list)
    for ei, e in enumerate(edges):
        if not baked_deck[ei] and not e.flags & FLAG_TUNNEL and edge_z[ei] is not None and e.cls_id not in RAIL_CLASS_IDS and e.width_m >= MIN_RAMP_WIDTH_M and e.u_node != e.v_node:
            touch[e.u_node].append(ei)
            touch[e.v_node].append(ei)
    todo_n = sorted({n for ei, e in enumerate(edges) if baked_deck[ei] and not e.flags & FLAG_TUNNEL for n in (e.u_node, e.v_node)})
    n_appr = 0
    while todo_n:
        nid = todo_n.pop()
        for ei in list(touch.get(nid, ())):
            e = edges[ei]
            if baked_deck[ei] or nid not in (e.u_node, e.v_node):
                continue
            at_u = e.u_node == nid
            up = [a - g for a, g in zip(edge_z[ei], edge_gz[ei])]
            seq = up if at_u else up[::-1]
            end = next((q for q, v in enumerate(seq) if v < APPROACH_OFF_M), len(seq) - 1)
            if end < 1 or max(seq[:end + 1]) < APPROACH_ON_M:
                continue
            baked_deck[ei] = True
            e.flags |= FLAG_BAKED_DECK
            n_appr += 1
            if end < len(seq) - 1:
                cut = end if at_u else len(seq) - 1 - end
                mid = len(juncs)
                juncs.append(RoadJunction(lat=e.pts[cut][0], lon=e.pts[cut][1], degree=2))
                node_z.append(edge_z[ei][cut])
                keep, rest = (slice(0, cut + 1), slice(cut, None)) if at_u else (slice(cut, None), slice(0, cut + 1))
                r = RoadEdge(
                    u_node=mid if at_u else e.u_node, v_node=e.v_node if at_u else mid, width_m=e.width_m, cls_id=e.cls_id,
                    flags=e.flags & ~FLAG_BAKED_DECK, lanes=e.lanes, layer=e.layer, pts=e.pts[rest], bridge_struct=0,
                )
                edges.append(r)
                baked_deck.append(False)
                core_elev.append(False)
                edge_z.append(edge_z[ei][rest]); edge_gz.append(edge_gz[ei][rest])
                far = r.v_node if at_u else r.u_node
                touch[far] = [len(edges) - 1 if q == ei else q for q in touch[far]]
                touch[mid] = [ei, len(edges) - 1]
                e.pts = e.pts[keep]
                edge_z[ei], edge_gz[ei] = edge_z[ei][keep], edge_gz[ei][keep]
                if at_u:
                    e.v_node = mid
                else:
                    e.u_node = mid
            else:
                todo_n.append(e.v_node if at_u else e.u_node)
    print(f"[road] 다리로 오르는 옹벽 진입로 {n_appr:,}")
    # 5d) 땅 도로가 다른 길 위를 건너는 구간은 짧은 다리로
    lows = {ei for ei in sunk if not edges[ei].flags & FLAG_TUNNEL} | {lo for up, lo, gap, _a, _b in cross_info if gap > 3.0 and not baked_deck[up]}
    n_span = _span_over_low_roads(edges, juncs, node_z, edge_z, edge_gz, baked_deck, core_elev, lows, m_lat, m_lon)
    print(f"[road] 함께 푼 지하차도 {len(sunk):,}(열린 길 {sum(1 for ei in sunk if not edges[ei].flags & FLAG_TUNNEL):,}), 윗길 짧은 다리 {n_span:,}")
    for i, j in enumerate(juncs):
        if node_z[i] is not None:
            j.elev_m = node_z[i]
    for ei, e in enumerate(edges):
        z_vals, gz_samples = edge_z[ei], edge_gz[ei]
        if z_vals is None:
            continue
        e.pts = [(lat, lon, z_vals[k]) for k, (lat, lon, _old) in enumerate(e.pts)]
        if baked_deck[ei]:
            e.lifts = [max(0.0, min(25.5, z_vals[k] - gz_samples[k])) for k in range(len(e.pts))]
        else:
            e.lifts = [0.0] * len(e.pts)
        e.banks_deg = [0.0] * len(e.pts)
    del node_z, edge_z, edge_gz, cross_info, base_ground
    gc.collect()

    # 6c) 평지 지하차도(flat-ground underpass) vs 산악 터널 분류 및 진입부 침하(depressed) 승격
    UNDERPASS_DEPTH_M = 4.8       # 높이 제한 자료가 없을 때 · 철도. 노면에서 천장까지 4.5 + 천장 두께 0.3
    UNDERPASS_ROOF_M = 0.3
    UNDERPASS_GRADE = 0.12        # 자리가 짧으면 이 경사가 되는 깊이까지 얕게(같은 종류 길에 실제로 있는 낮은 높이 제한까지만)
    limits: Dict[bool, List[float]] = defaultdict(list)     # 골목인가 → 이 지역의 높이 제한들
    for e in edges:
        if e.clear_m > 0:
            limits[e.cls_id >= 5].append(e.clear_m)
    usual_h = {k: sorted(v)[len(v) // 2] for k, v in limits.items() if len(v) >= 8}
    low_h = {k: sorted(v)[len(v) // 10] for k, v in limits.items() if len(v) >= 8}
    print(f"[deck] 지하도 높이 제한(골목인가: 중앙값): {usual_h}, 낮은 쪽 10 %: {low_h}")

    def _full_depth(e: RoadEdge) -> Tuple[float, float]:
        """(제 깊이, 자리가 짧을 때 줄일 수 있는 깊이)."""
        if e.cls_id in RAIL_CLASS_IDS:
            return UNDERPASS_DEPTH_M, UNDERPASS_DEPTH_M
        alley = e.cls_id >= 5
        full = (e.clear_m or usual_h.get(alley, UNDERPASS_DEPTH_M - UNDERPASS_ROOF_M)) + UNDERPASS_ROOF_M
        return full, full if e.clear_m > 0 else min(full, low_h.get(alley, full) + UNDERPASS_ROOF_M)

    UNDERPASS_RAMP_LEN_M = 90.0   # 가장 가파른 곳이 8 % (= 1.5 · 깊이 / 길이). 갈림길까지가 더 짧으면 거기까지
    RAIL_RAMP_LEN_M = 180.0       # 철도는 가장 가파른 곳이 4 %
    UNDERPASS_MIN_LEN_M = 14.0
    UNDERPASS_MAX_GRADE = 0.16    # 가장 가파른 곳. 이보다 가팔라야만 들어가는 자리는 함께 풀기로 넘김
    RAIL_SHORT_M = 120.0          # 철도에서 같은 길이(가장 가파른 곳 6 %)
    UNDERPASS_SHORT_M = 60.0      # 땅 위에 자리가 모자라면 입구를 터널 쪽으로 옮겨서라도 확보하는 길이(가장 가파른 곳 12 %)
    UNDERPASS_RESAMPLE_M = 6.0
    UNDERPASS_MOUNTAIN_RISE_M = 4.5

    gnd_end_buckets: Dict[Tuple[int, int], List[Tuple[int, bool]]] = defaultdict(list)
    for ei, e in enumerate(edges):
        min_w = MIN_RAIL_WIDTH_M if e.cls_id in RAIL_CLASS_IDS else 5.5
        if baked_deck[ei] or (e.flags & FLAG_TUNNEL) != 0 or e.width_m < min_w or len(e.pts) < 2:
            continue
        p0, p1 = e.pts[0], e.pts[-1]
        gnd_end_buckets[(int(round(p0[0] / bucket_deg)), int(round(p0[1] / bucket_deg)))].append((ei, True))
        gnd_end_buckets[(int(round(p1[0] / bucket_deg)), int(round(p1[1] / bucket_deg)))].append((ei, False))

    def _sample_along_pts(
        pts_seq: Sequence[Tuple[float, float, Optional[float]]],
        from_start: bool,
        target_d: float,
    ) -> Tuple[float, float]:
        ordered = pts_seq if from_start else list(reversed(pts_seq))
        acc = 0.0
        for kk in range(1, len(ordered)):
            a, b = ordered[kk - 1], ordered[kk]
            seg = math.hypot((b[0] - a[0]) * m_lat, (b[1] - a[1]) * m_lon)
            if seg < 1e-3:
                continue
            if acc + seg >= target_d:
                frac = (target_d - acc) / seg
                return (a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac)
            acc += seg
        return (ordered[-1][0], ordered[-1][1])

    node_arms: Dict[int, List[Tuple[int, bool]]] = defaultdict(list)
    for ei, e in enumerate(edges):
        node_arms[e.u_node].append((ei, True))
        node_arms[e.v_node].append((ei, False))

    def _can_sink(ei: int) -> bool:
        e = edges[ei]
        min_w = MIN_RAIL_WIDTH_M if e.cls_id in RAIL_CLASS_IDS else 5.5
        return not baked_deck[ei] and not e.flags & (FLAG_TUNNEL | FLAG_BRIDGE) and e.width_m >= min_w and len(e.pts) >= 2

    # 엣지 → [(입구에 가까운 끝이 시작점인가, 그 끝까지 이미 내려온 거리, 진입로 전체 길이, 입구 노드, 입구 땅 높이)]
    sink: Dict[int, List[Tuple[bool, float, float, float]]] = defaultdict(list)
    started: set[Tuple[int, bool]] = set()
    inner_n = none_n = gates_n = 0
    n_orig_edges = len(edges)

    # 땅 위 도로 조각을 칸에 담아 두고 터널 축을 가로지르는 곳을 찾음
    CELL = 60.0
    xy = lambda p: ((p[1] - ref_lon) * m_lon, (p[0] - ref_lat) * m_lat)
    ref_lon = edges[0].pts[0][1] if edges else 0.0
    gseg: Dict[Tuple[int, int], List[Tuple]] = defaultdict(list)
    for ei, e in enumerate(edges):
        if baked_deck[ei] or e.flags & (FLAG_TUNNEL | FLAG_BRIDGE) or e.layer != 0 or e.width_m < MIN_RAIL_WIDTH_M:
            continue
        for p, q in zip(e.pts, e.pts[1:]):
            (x0, y0), (x1, y1) = xy(p), xy(q)
            for cx in range(math.floor(min(x0, x1) / CELL), math.floor(max(x0, x1) / CELL) + 1):
                for cy in range(math.floor(min(y0, y1) / CELL), math.floor(max(y0, y1) / CELL) + 1):
                    gseg[(cx, cy)].append((ei, x0, y0, x1, y1, p[2], q[2]))

    def _blocks(line, sign: float, reach: float, width: float, own) -> List[Tuple[float, float]]:
        """line(입구에서 멀어지는 순)을 가로지르는 땅 도로가 덮는 구간들. 거의 나란한 길(25도 아래)은 뺌."""
        out, run = [], 0.0
        for p, q in zip(line, line[1:]):
            (ax, ay), (bx, by) = xy(p), xy(q)
            l = math.hypot(bx - ax, by - ay)
            if l < 1e-3:
                continue
            ux, uy = (bx - ax) / l, (by - ay) / l
            seen = set()
            for cx in range(math.floor((min(ax, bx) - 1) / CELL), math.floor((max(ax, bx) + 1) / CELL) + 1):
                for cy in range(math.floor((min(ay, by) - 1) / CELL), math.floor((max(ay, by) + 1) / CELL) + 1):
                    for sg in gseg.get((cx, cy), ()):
                        if sg[0] in own or sg in seen:
                            continue
                        seen.add(sg)
                        x0, y0, x1, y1 = sg[1:5]
                        m = math.hypot(x1 - x0, y1 - y0)
                        if m < 1e-3:
                            continue
                        vx, vy = (x1 - x0) / m, (y1 - y0) / m
                        sn = ux * vy - uy * vx
                        if abs(sn) < 0.42:
                            continue
                        t = ((x0 - ax) * vy - (y0 - ay) * vx) / sn       # 축 위 거리
                        w = ((x0 - ax) * uy - (y0 - ay) * ux) / sn       # 도로 조각 위 거리
                        if -0.6 <= t <= l + 0.6 and -0.6 <= w <= m + 0.6:
                            half = (edges[sg[0]].width_m * 0.5 + width * 0.5 * abs(ux * vx + uy * vy)) / abs(sn) + 1.0
                            c = sign * (run + t)
                            out.append((c - half, c + half))
            run += l
            if run > reach + 30.0:
                break
        return out

    PORTAL_REACH_M = 45.0     # 입구에서 안쪽으로 이만큼은 천장이 위 도로 밑에 있어야 함(더 안쪽은 화면에 그리지 않음)

    def _pokes_out(line, own, floor_z: float, depth: float) -> bool:
        """line(입구에서 안쪽으로)을 따라 floor_z 바닥에 depth 높이로 뚫으면 위에 놓인 땅 도로를 뚫고 나오는가."""
        at = 3.0
        while at < PORTAL_REACH_M:
            la, lo = _sample_along_pts(line, True, at)
            x, y = xy((la, lo))
            for ei, x0, y0, x1, y1, z0, z1 in gseg.get((math.floor(x / CELL), math.floor(y / CELL)), ()):
                if ei in own or z0 is None or z1 is None:
                    continue
                dx, dy = x1 - x0, y1 - y0
                t = max(0.0, min(1.0, ((x - x0) * dx + (y - y0) * dy) / max(1e-6, dx * dx + dy * dy)))
                if math.hypot(x - x0 - dx * t, y - y0 - dy * t) < edges[ei].width_m * 0.5 and z0 + (z1 - z0) * t < floor_z + depth - 0.5:
                    return True
            at += 4.0
        return False

    # 다리 → 터널: 위 땅이 충분히 두꺼워지는 첫 자리에 입구를 세우고, 거기까지는 옹벽 사이 열린 길로 내려감
    MOUTH_REACH_M = 260.0
    mouth_done: set[Tuple[int, bool]] = set()
    opened: List[RoadEdge] = []
    face_n = cut_n = bare_n = 0
    lower: set = set()

    def _over(line, s_m: float, own) -> Optional[float]:
        """line 을 따라 s_m 자리 위에 놓인 땅 도로 · 철도의 높이."""
        x, y = xy(_sample_along_pts(line, True, s_m))
        best = None
        for ei, x0, y0, x1, y1, za, zb in gseg.get((math.floor(x / CELL), math.floor(y / CELL)), ()):
            if ei in own or za is None or zb is None:
                continue
            dx, dy = x1 - x0, y1 - y0
            t = max(0.0, min(1.0, ((x - x0) * dx + (y - y0) * dy) / max(1e-6, dx * dx + dy * dy)))
            if math.hypot(x - x0 - dx * t, y - y0 - dy * t) < edges[ei].width_m * 0.5 + 1.0:
                best = max(best if best is not None else -math.inf, za + (zb - za) * t)
        return best

    for nid in mouths:
        z0 = juncs[nid].elev_m
        chain = _tunnel_chain(nid, MOUTH_REACH_M)
        if z0 is None or not chain:
            continue
        line = _chain_line(chain)
        t0 = edges[chain[0][0]]
        mouth_done.add(chain[0][:2])
        total = chain[-1][2] + _edge_length_m(edges[chain[-1][0]].pts, m_lat, m_lon)
        g = _ground_along(line, min(MOUTH_REACH_M, 0.45 * total))
        if not g:
            continue
        mine = {c[0] for c in chain}
        roads = [b for b in _blocks(line, 1.0, MOUTH_REACH_M, t0.width_m, mine) if b[1] > 2.0]
        wall = min((b0 for b0, _ in roads), default=math.inf)      # 땅 도로가 위로 지나면 그 앞에서 들어가야 함
        g = [(s_m, max(v, _over(line, s_m, mine) or v) if s_m <= wall + 8.0 else v) for s_m, v in g]
        spot = None
        for grade in (0.04, 0.06) if t0.cls_id in RAIL_CLASS_IDS else (0.08, 0.12):
            spot = next(((s, max(0.0, COVER_M - (v - z0))) for s, v in g if s <= max(0.0, wall + 8.0) and COVER_M - (v - z0) <= grade * s / 1.5), None)
            if spot:
                break
        if spot is None:
            bare_n += 1            # 자리가 없음: 다시 풀고, 그래도 없으면 다리 끝에 입구만 세움
            if total <= COVERED_M:
                lower.update(c[0] for c in chain)
            elif nid not in low_mouths:
                lower.add(("mouth", nid))
            continue
        cut, drop = spot
        if cut < 3.0:
            face_n += 1
            continue
        cut_n += 1
        gz = lambda s_m: g[min(len(g) - 1, int(round(s_m / 2.0)))][1]

        def track_z(s_m: float) -> float:
            t = min(1.0, s_m / cut)
            return z0 - drop * t * t * (3.0 - 2.0 * t)

        for ei, st, d0 in chain:
            if d0 >= cut - 0.5:
                break
            e = edges[ei]
            L = _edge_length_m(e.pts, m_lat, m_lon)
            whole = d0 + L <= cut + 3.0
            q = [(p[0], p[1], None) for p in (e.pts if st else e.pts[::-1])]
            if not whole:
                at = _sample_along_pts(q, True, cut - d0)
                near, far, run = [q[0]], [(at[0], at[1], None)], 0.0
                for k, (a, b) in enumerate(zip(q, q[1:])):
                    run += math.hypot((b[0] - a[0]) * m_lat, (b[1] - a[1]) * m_lon)
                    if run < cut - d0 - 0.5:
                        near.append(b)
                    elif run > cut - d0 + 0.5 or k == len(q) - 2:
                        far.append(b)
                near.append((at[0], at[1], None))
            else:
                near = q
            near = _resample_pts_ll(near, UNDERPASS_RESAMPLE_M, m_lat, m_lon)
            run, out_pts, deep = d0, [], []
            for k, p in enumerate(near):
                if k:
                    run += math.hypot((p[0] - near[k - 1][0]) * m_lat, (p[1] - near[k - 1][1]) * m_lon)
                out_pts.append((p[0], p[1], track_z(run)))
                deep.append(max(0.0, min(25.5, gz(run) - track_z(run))))
            n0 = e.u_node if st else e.v_node
            n1 = e.v_node if st else e.u_node
            if not whole:
                n1 = len(juncs)
                juncs.append(RoadJunction(lat=at[0], lon=at[1], elev_m=out_pts[-1][2], degree=2))
                e.pts = far if st else far[::-1]
                if st:
                    e.u_node = n1
                else:
                    e.v_node = n1
                e.lifts, e.banks_deg = [0.0] * len(e.pts), [0.0] * len(e.pts)
                e.bridge_struct |= TUNNEL_PLAIN_U if st else TUNNEL_PLAIN_V
                mouth_done.add((ei, st))
            else:
                juncs[n1].elev_m = out_pts[-1][2]
                nx = next((c for c in chain if c[2] > d0), None)
                if nx:
                    edges[nx[0]].bridge_struct |= TUNNEL_PLAIN_U if nx[1] else TUNNEL_PLAIN_V
                    mouth_done.add(nx[:2])
            cut_e = RoadEdge(
                u_node=n0 if st else n1, v_node=n1 if st else n0, width_m=e.width_m, cls_id=e.cls_id,
                flags=(e.flags & ~FLAG_TUNNEL) | FLAG_BAKED_DECK | FLAG_NO_SIDEWALK, lanes=e.lanes, layer=-1,
                pts=out_pts if st else out_pts[::-1], lifts=deep if st else deep[::-1], banks_deg=[0.0] * len(out_pts), bridge_struct=0,
            )
            if whole:
                edges[ei] = cut_e
            else:
                opened.append(cut_e)
    print(f"[deck] 다리에서 바로 들어가는 터널 {len(mouths):,}: 비탈에 바로 입구 {face_n:,}, 옹벽 길로 내려가 입구 {cut_n:,}, 자리가 없어 다리 끝에 입구 {bare_n:,}")

    poke_n = 0
    no_room: set[int] = set()
    for t_ei in range(n_orig_edges):
        t_e = edges[t_ei]
        if (t_e.flags & FLAG_TUNNEL) == 0 or len(t_e.pts) < 2:
            continue
        t_len = _edge_length_m(t_e.pts, m_lat, m_lon)
        if t_ei in sunk:
            for st, nid in ((True, t_e.u_node), (False, t_e.v_node)):
                if any(x != t_ei and edges[x].flags & FLAG_TUNNEL for x, _ in node_arms[nid]):
                    t_e.bridge_struct |= TUNNEL_PLAIN_U if st else TUNNEL_PLAIN_V
            continue
        for t_at_start in (True, False):
            if (t_ei, t_at_start) in mouth_done:
                continue
            tn_pt = t_e.pts[0] if t_at_start else t_e.pts[-1]
            tn_nid = t_e.u_node if t_at_start else t_e.v_node
            dem_portal = dem_sampler.sample(tn_pt[0], tn_pt[1])
            if dem_portal is None or not math.isfinite(dem_portal):
                continue
            # 터널 내부 25m / 45m(짧으면 중점/반대편 끝) 지형 고도로 산악 터널 여부 판별
            probe_dists = [min(25.0, t_len * 0.5), min(45.0, t_len * 0.9)]
            dem_inside_vals: List[float] = []
            for pd in probe_dists:
                if pd < 1.0:
                    continue
                plat, plon = _sample_along_pts(t_e.pts, t_at_start, pd)
                dv = dem_sampler.sample(plat, plon)
                if dv is not None and math.isfinite(dv):
                    dem_inside_vals.append(dv)
            if not dem_inside_vals:
                continue
            dem_inside = max(dem_inside_vals)
            mountain = (dem_inside - dem_portal) >= UNDERPASS_MOUNTAIN_RISE_M
            joint = any(x != t_ei and edges[x].flags & FLAG_TUNNEL for x, _ in node_arms[tn_nid])
            if mountain and not joint:
                gates_n += 1
            else:       # 평지 지하도이거나 터널끼리 이어지는 땅속 자리
                t_e.bridge_struct |= TUNNEL_PLAIN_U if t_at_start else TUNNEL_PLAIN_V
            arms = [(x, st) for x, st in node_arms[tn_nid] if not edges[x].flags & FLAG_TUNNEL]
            arm_z = [z for z in ((edges[x].pts[0] if st else edges[x].pts[-1])[2] for x, st in arms) if z is not None]
            inward = t_e.pts if t_at_start else t_e.pts[::-1]
            if arm_z and t_e.cls_id not in RAIL_CLASS_IDS and t_len > 10.0:
                full_d, low_d = _full_depth(t_e)
                if _pokes_out(inward, {x for x, _ in arms}, max(arm_z) - (0.0 if mountain else low_d), full_d if mountain else low_d):
                    poke_n += 1
                    no_room.add(t_ei)
                    if not last:
                        continue
            if mountain:
                # 산악 터널: 지면 진입부 그대로 유지
                continue

            d_tn = _unit_dir_end(t_e.pts, t_at_start, m_lat, m_lon)
            full_len = RAIL_RAMP_LEN_M if t_e.cls_id in RAIL_CLASS_IDS else UNDERPASS_RAMP_LEN_M
            if not t_at_start:
                d_tn = (-d_tn[0], -d_tn[1])  # 터널 안쪽으로 향하는 단위 벡터

            bx = int(round(tn_pt[0] / bucket_deg))
            by = int(round(tn_pt[1] / bucket_deg))
            matched_ground: List[Tuple[int, bool]] = []
            t_is_rail = t_e.cls_id in RAIL_CLASS_IDS
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    for g_ei, g_at_start in gnd_end_buckets.get((bx + dx, by + dy), ()):
                        g_e = edges[g_ei]
                        if (g_e.cls_id in RAIL_CLASS_IDS) != t_is_rail:
                            continue
                        gp = g_e.pts[0] if g_at_start else g_e.pts[-1]
                        if math.hypot((gp[0] - tn_pt[0]) * m_lat, (gp[1] - tn_pt[1]) * m_lon) > 3.5:
                            continue
                        d_g = _unit_dir_end(g_e.pts, g_at_start, m_lat, m_lon)
                        if not g_at_start:
                            d_g = (-d_g[0], -d_g[1])  # 포탈에서 지상 쪽으로 멀어지는 단위 벡터
                        if (d_g[0] * d_tn[0] + d_g[1] * d_tn[1]) < -0.55:
                            matched_ground.append((g_ei, g_at_start))

            if not matched_ground:
                continue

            todo = [(g, st) for g, st in matched_ground if (g, st) not in started and _can_sink(g)]
            if not todo:
                continue
            # 입구에서 땅 위로: 갈림길을 만나기 전까지 이어지는 길이 진입로 후보
            chains, limit = [], math.inf
            for g_ei, g_at_start in todo:
                chain, run, ei, st = [], 0.0, g_ei, g_at_start
                while True:
                    chain.append((ei, st, run))
                    run += _edge_length_m(edges[ei].pts, m_lat, m_lon)
                    nxt = [x for x in node_arms[edges[ei].v_node if st else edges[ei].u_node] if x[0] != ei]
                    if run >= full_len or len(nxt) != 1 or not _can_sink(nxt[0][0]) or any(nxt[0][0] == c[0] for c in chain):
                        break
                    ei, st = nxt[0]
                chains.append(chain)
                limit = min(limit, run)
            # 터널 축을 따라 잰 거리 s(입구 0, 밖 +, 터널 안 -)에서 위를 가로지르는 땅 도로가 없는 빈 구간을 찾음
            own = {c[0] for ch in chains for c in ch} | {t_ei}
            room = 0.45 * _edge_length_m(t_e.pts, m_lat, m_lon)
            blocks = _blocks(t_e.pts if t_at_start else t_e.pts[::-1], -1.0, room, t_e.width_m, own)
            for ch in chains:
                line = [p for ei, st, _ in ch for p in (edges[ei].pts if st else edges[ei].pts[::-1])]
                blocks += _blocks(line, 1.0, full_len, t_e.width_m, own)
            free, hi = [], min(limit, full_len)
            # 입구에서 땅 도로가 함께 갈라지면 갈림점은 땅 높이여야 하므로 진입로를 모두 터널 쪽에 둠
            mine = {t_ei, *(g for g, _ in matched_ground)}
            if any(x not in mine and (_can_sink(x) or baked_deck[x]) for g, st in todo for x, _ in node_arms[edges[g].u_node if st else edges[g].v_node]):
                hi = min(hi, 0.0)
            for b0, b1 in sorted(blocks, key=lambda b: -b[1]):
                if b1 < hi:
                    free.append((b1, hi))
                hi = min(hi, b0)
                if (b0 + b1) * 0.5 < -2.0:      # 터널이 밑으로 지나는 도로. 이걸 넘어 입구를 놓으면 평면으로 가로지르게 됨
                    break
            else:
                free.append((-room, hi))
            full, low = _full_depth(t_e)
            tight = max(UNDERPASS_MIN_LEN_M, 1.5 * low / UNDERPASS_MAX_GRADE)
            spot = next((f for need in ((45.0,) if t_is_rail else (max(45.0, tight), tight)) for f in free if f[0] <= 0.0 and f[1] - max(f[0], -room) >= need), None)
            if spot is None:
                none_n += 1
                if t_e.cls_id not in RAIL_CLASS_IDS:
                    no_room.add(t_ei)
                continue
            # 입구 자리 = -inner. 밖에 자리가 넉넉하면 그대로 0
            inner = -min(0.0, max(spot[0], -room, spot[1] - (RAIL_SHORT_M if t_is_rail else UNDERPASS_SHORT_M)))
            if inner < 2.0:
                inner = 0.0
            ramp = min(full_len, spot[1] + inner)
            deep_m = max(low, min(full, ramp * UNDERPASS_GRADE / 1.5))
            started.update(todo)
            # 입구에서 이어지는 도로 높이. 터널 안쪽은 위에 덮인 땅이 아니라 여기서 이어짐(땅이 완만히 오르내리면 2 % 까지만 따라감)
            mouth = [z for z in ((edges[g].pts[0] if st else edges[g].pts[-1])[2] for g, st in todo) if z is not None]
            z_mouth = sum(mouth) / len(mouth) if mouth else dem_portal

            def base_z(la: float, lo: float, s_m: float) -> float:
                v = dem_sampler.sample(la, lo)
                return z_mouth + (max(-0.02 * s_m, min(0.02 * s_m, v - z_mouth)) if v is not None and math.isfinite(v) else 0.0)

            if inner > 0.0:
                q = t_e.pts if t_at_start else t_e.pts[::-1]
                cut = _sample_along_pts(q, True, inner)
                near, far, run = [(q[0][0], q[0][1], z_mouth)], [(cut[0], cut[1], None)], 0.0
                for k, (a, b) in enumerate(zip(q, q[1:])):
                    run += math.hypot((b[0] - a[0]) * m_lat, (b[1] - a[1]) * m_lon)
                    if run < inner - 0.5:
                        near.append((b[0], b[1], base_z(b[0], b[1], run)))
                    elif run > inner + 0.5 or k == len(q) - 2:
                        far.append(b)
                gz = base_z(cut[0], cut[1], inner)
                near.append((cut[0], cut[1], gz))
                nid = len(juncs)
                juncs.append(RoadJunction(lat=cut[0], lon=cut[1], elev_m=gz - deep_m, degree=2))
                t_e.pts = far if t_at_start else far[::-1]
                if t_at_start:
                    t_e.u_node = nid
                else:
                    t_e.v_node = nid
                t_e.lifts, t_e.banks_deg = [0.0] * len(t_e.pts), [0.0] * len(t_e.pts)
                edges.append(RoadEdge(
                    u_node=tn_nid if t_at_start else nid, v_node=nid if t_at_start else tn_nid, width_m=t_e.width_m, cls_id=t_e.cls_id,
                    flags=t_e.flags & ~FLAG_TUNNEL, lanes=t_e.lanes, layer=0, pts=near if t_at_start else near[::-1], bridge_struct=0,
                ))
                sink[len(edges) - 1].append((not t_at_start, 0.0, ramp, deep_m, None))
                inner_n += 1
            else:
                juncs[tn_nid].elev_m = z_mouth - deep_m
                for g_ei, g_at_start in todo:
                    juncs[edges[g_ei].u_node if g_at_start else edges[g_ei].v_node].elev_m = z_mouth - deep_m
            out_m = ramp - inner
            for ch in chains:
                # 비탈의 기준: 입구와 땅으로 나오는 자리를 잇는 고른 비탈. 그 사이 땅의 굴곡(이미 파인 자리 · 입구 위로 솟은 둑)을 노면이 따라가지 않음
                z_out = z_mouth
                for ei, st, d0 in ch:
                    if d0 <= out_m:
                        z_out = _z_along(edges[ei].pts, st, out_m - d0, z_mouth)
                for ei, st, d0 in ch:
                    if d0 < out_m - 1.0:
                        sink[ei].append((st, d0 + inner, ramp, deep_m, (z_mouth, z_out, inner)))

    print(f"[deck] 지하차도 진입로 {len(started):,}, 입구를 터널 쪽으로 옮긴 곳 {inner_n:,}, 자리가 없어 평평하게 둔 곳 {none_n:,}, 산악 터널 입구 {gates_n:,}")
    print(f"[deck] 천장이 윗길을 뚫는 터널 입구 {poke_n:,}")
    if (no_room or lower) and not last:
        return juncs, edges, frozenset(no_room | lower)
    new_edges: List[RoadEdge] = opened
    for ei, src in sink.items():
        e = edges[ei]
        L = _edge_length_m(e.pts, m_lat, m_lon)
        # 내려가는 구간(시작점부터 잰 거리)과 그대로 땅 위인 구간으로 나눔
        spans = sorted((0.0, min(L, r - d0)) if st else (max(0.0, L - (r - d0)), L) for st, d0, r, _, _ in src)
        cuts, low = [], []
        for a, b in spans:
            if b - a < min(2.0, L * 0.9):      # 통째로 내려가는 짧은 조각은 빼면 앞뒤 사이에 턱이 남음
                continue
            if low and a <= low[-1][1] + 6.0:
                low[-1][1] = max(low[-1][1], b)
            else:
                low.append([a, b])
        if not low:
            continue
        if low[0][0] < 6.0:
            low[0][0] = 0.0
        if low[-1][1] > L - 6.0:
            low[-1][1] = L
        at = 0.0
        for a, b in low:
            if a > at:
                cuts.append((at, a, False))
            cuts.append((a, b, True))
            at = b
        if at < L:
            cuts.append((at, L, False))

        def sink_z(s_m: float, ground: float) -> float:
            """s_m 에서 내려간 노면 높이(땅보다 높지 않게)."""
            best = ground
            for st, d0, r, dm, ref in src:
                at_r = d0 + (s_m if st else L - s_m)
                t = max(0.0, min(1.0, 1.0 - at_r / r))
                if t <= 0.0:
                    continue
                base = ground if ref is None else ref[0] + (ref[1] - ref[0]) * max(0.0, min(1.0, (at_r - ref[2]) / max(1.0, r - ref[2])))
                best = min(best, base - dm * t * t * (3.0 - 2.0 * t))
            return best

        cum = [0.0]
        for p, q in zip(e.pts, e.pts[1:]):
            cum.append(cum[-1] + math.hypot((q[0] - p[0]) * m_lat, (q[1] - p[1]) * m_lon))
        own_z = [p[2] if len(p) > 2 and p[2] is not None else dem_sampler.sample(p[0], p[1]) or 0.0 for p in e.pts]

        def road_z(s_m: float) -> float:
            q = max(1, min(len(cum) - 1, bisect.bisect_left(cum, s_m)))
            t = max(0.0, min(1.0, (s_m - cum[q - 1]) / max(1e-6, cum[q] - cum[q - 1])))
            return own_z[q - 1] + (own_z[q] - own_z[q - 1]) * t

        parts, left = [], e.u_node
        for z, (a, b, sunk) in enumerate(cuts):
            inner = [(e.pts[k][0], e.pts[k][1]) for k in range(len(cum)) if a + 0.5 < cum[k] < b - 0.5]
            pa = (e.pts[0][0], e.pts[0][1]) if a <= 0 else _sample_along_pts(e.pts, True, a)
            pb = (e.pts[-1][0], e.pts[-1][1]) if b >= L else _sample_along_pts(e.pts, True, b)
            pts: List[Tuple[float, float, Optional[float]]] = [(la, lo, None) for la, lo in [pa, *inner, pb]]
            deep = [0.0] * len(pts)
            if sunk:
                pts = _resample_pts_ll(pts, UNDERPASS_RESAMPLE_M, m_lat, m_lon)
                run, deep = a, [road_z(a) - sink_z(a, road_z(a))]
                for p, q in zip(pts, pts[1:]):
                    run += math.hypot((q[0] - p[0]) * m_lat, (q[1] - p[1]) * m_lon)
                    g_z = road_z(min(b, run))
                    deep.append(g_z - sink_z(min(b, run), g_z))
            out_pts = []
            at_m = a
            for q, ((la, lo, _z), d) in enumerate(zip(pts, deep)):
                if q:
                    at_m = min(b, at_m + math.hypot((la - pts[q - 1][0]) * m_lat, (lo - pts[q - 1][1]) * m_lon))
                out_pts.append((la, lo, road_z(at_m) - d))
            right = e.v_node
            if z < len(cuts) - 1:
                right = len(juncs)
                juncs.append(RoadJunction(lat=pb[0], lon=pb[1], elev_m=out_pts[-1][2], degree=2))
            # 지하차도의 lifts 는 땅에서 내려간 깊이(m). 화면에서는 그때 그려지는 땅에서 이만큼 아래에 놓음
            parts.append(RoadEdge(
                u_node=left, v_node=right, width_m=e.width_m, cls_id=e.cls_id,
                flags=(e.flags | FLAG_BAKED_DECK | FLAG_NO_SIDEWALK) if sunk else e.flags,
                lanes=e.lanes, layer=-1 if sunk else e.layer, pts=out_pts, lifts=deep, banks_deg=[0.0] * len(out_pts), bridge_struct=0,
            ))
            left = right
        edges[ei] = parts[0]
        new_edges += parts[1:]
    edges.extend(new_edges)
    gnd_end_buckets.clear()
    node_arms.clear()
    gseg.clear()
    sink.clear()
    started.clear()
    gc.collect()

    return juncs, edges, frozenset()


def _bake_road_props(
    edges: Sequence[RoadEdge],
    raw_prop_lines: Sequence[PropLine],
    raw_prop_points: Sequence[PropPoint],
    dem_sampler: Optional[DemPmtilesSampler],
    ref_lat: float,
) -> Tuple[List[PropLine], List[PropPoint]]:
    """
    방음벽·방음터널·옹벽·가드레일(선형)과 요금소·톨 갠트리(점형)를 글로벌 도로망과 DEM에 스냅합니다.
    - 선형 구조물: 12m 리샘플링 후 인근 bakedDeck(고가/교량) 위면 또는 DEM 고도에 스냅.
    - 점형 구조물: 가장 가까운 도로 선분에 투영하여 도로 진행 방향(yaw_deg), 도로 폭(width_m), 고도(z_m)를 사전 베이크.
    """
    if not raw_prop_lines and not raw_prop_points:
        return [], []

    m_lat = 110574.0
    m_lon = 111320.0 * max(0.1, math.cos(math.radians(ref_lat)))
    cell_m = 40.0

    seg_grid: Dict[Tuple[int, int], List[Tuple[int, int, bool]]] = defaultdict(list)
    deck_grid: Dict[Tuple[int, int], List[Tuple[int, int]]] = defaultdict(list)
    for ei, e in enumerate(edges):
        if (e.flags & FLAG_TUNNEL) != 0 or len(e.pts) < 2:
            continue
        is_deck = (e.flags & FLAG_BAKED_DECK) != 0
        for k in range(1, len(e.pts)):
            p0, p1 = e.pts[k - 1], e.pts[k]
            x0, z0 = p0[1] * m_lon, -p0[0] * m_lat
            x1, z1 = p1[1] * m_lon, -p1[0] * m_lat
            ix0, ix1 = int(math.floor(min(x0, x1) / cell_m)), int(math.floor(max(x0, x1) / cell_m))
            iz0, iz1 = int(math.floor(min(z0, z1) / cell_m)), int(math.floor(max(z0, z1) / cell_m))
            for ix in range(ix0, ix1 + 1):
                for iz in range(iz0, iz1 + 1):
                    seg_grid[(ix, iz)].append((ei, k, is_deck))
                    if is_deck:
                        deck_grid[(ix, iz)].append((ei, k))

    def _snap_to_deck(lat: float, lon: float) -> Optional[float]:
        px, pz = lon * m_lon, -lat * m_lat
        cx, cz = int(math.floor(px / cell_m)), int(math.floor(pz / cell_m))
        best_d2 = float("inf")
        best_z: Optional[float] = None
        for dx in (-1, 0, 1):
            for dz in (-1, 0, 1):
                for ei, k in deck_grid.get((cx + dx, cz + dz), ()):
                    e = edges[ei]
                    p0, p1 = e.pts[k - 1], e.pts[k]
                    if p0[2] is None or p1[2] is None:
                        continue
                    ax, az = p0[1] * m_lon, -p0[0] * m_lat
                    bx, bz = p1[1] * m_lon, -p1[0] * m_lat
                    ex, ez = bx - ax, bz - az
                    l2 = ex * ex + ez * ez
                    if l2 < 1e-6:
                        continue
                    u = max(0.0, min(1.0, ((px - ax) * ex + (pz - az) * ez) / l2))
                    qx, qz = ax + ex * u, az + ez * u
                    d2 = (px - qx) ** 2 + (pz - qz) ** 2
                    max_r = e.width_m * 0.5 + 4.5
                    if d2 <= max_r * max_r and d2 < best_d2:
                        best_d2 = d2
                        best_z = p0[2] + (p1[2] - p0[2]) * u
        return best_z

    baked_lines: List[PropLine] = []
    for pl in raw_prop_lines:
        if len(pl.pts) < 2:
            continue
        if pl.kind == PROP_LINE_PLATFORM:            # 승강장은 모서리를 살려 변마다 나눔
            rpts = [pl.pts[0]]
            for p, q in zip(pl.pts, pl.pts[1:]):
                n = max(1, math.ceil(math.hypot((q[0] - p[0]) * m_lat, (q[1] - p[1]) * m_lon) / DECK_RESAMPLE_M))
                rpts += [(p[0] + (q[0] - p[0]) * i / n, p[1] + (q[1] - p[1]) * i / n, None) for i in range(1, n)] + [q]
        else:
            rpts = _resample_pts_ll(pl.pts, DECK_RESAMPLE_M, m_lat, m_lon)
        if len(rpts) < 2:
            continue
        out_pts: List[Tuple[float, float, Optional[float]]] = []
        on_deck_cnt = 0
        for lat, lon, _old_z in rpts:
            dz_val = _snap_to_deck(lat, lon)
            if dz_val is not None:
                on_deck_cnt += 1
                out_pts.append((lat, lon, dz_val))
            else:
                gz = dem_sampler.sample(lat, lon) if dem_sampler is not None else None
                out_pts.append((lat, lon, gz))
        pf = PROP_FLAG_ON_DECK if on_deck_cnt * 2 >= len(out_pts) else 0
        if any(p[2] is not None for p in out_pts):
            pf |= PROP_FLAG_HAS_Z
        baked_lines.append(PropLine(kind=pl.kind, height_m=pl.height_m, flags=pf, pts=out_pts))

    baked_points: List[PropPoint] = []
    for pp in raw_prop_points:
        px, pz = pp.lon * m_lon, -pp.lat * m_lat
        cx, cz = int(math.floor(px / cell_m)), int(math.floor(pz / cell_m))
        best_d2 = 25.0 * 25.0
        best_match: Optional[Tuple[RoadEdge, int, float, bool]] = None
        for dx in (-1, 0, 1):
            for dz in (-1, 0, 1):
                for ei, k, is_deck in seg_grid.get((cx + dx, cz + dz), ()):
                    e = edges[ei]
                    p0, p1 = e.pts[k - 1], e.pts[k]
                    ax, az = p0[1] * m_lon, -p0[0] * m_lat
                    bx, bz = p1[1] * m_lon, -p1[0] * m_lat
                    ex, ez = bx - ax, bz - az
                    l2 = ex * ex + ez * ez
                    if l2 < 1e-6:
                        continue
                    u = max(0.0, min(1.0, ((px - ax) * ex + (pz - az) * ez) / l2))
                    qx, qz = ax + ex * u, az + ez * u
                    d2 = (px - qx) ** 2 + (pz - qz) ** 2
                    if d2 < best_d2:
                        best_d2 = d2
                        best_match = (e, k, u, is_deck)
        yaw_deg = pp.yaw_deg
        width_m = pp.width_m
        z_m = pp.z_m
        pf = 0
        if best_match is not None:
            me, mk, mu, is_deck = best_match
            p0, p1 = me.pts[mk - 1], me.pts[mk]
            ex = (p1[1] - p0[1]) * m_lon
            ez = -(p1[0] - p0[0]) * m_lat
            if math.hypot(ex, ez) > 1e-3:
                yaw_deg = math.degrees(math.atan2(ez, ex)) % 360.0
            if width_m <= 0.1:
                pad = 2.0 if pp.kind == PROP_PT_TOLL_BOOTH else 1.5
                width_m = max(6.0, min(48.0, me.width_m + pad))
            if p0[2] is not None and p1[2] is not None:
                z_m = p0[2] + (p1[2] - p0[2]) * mu
            if is_deck:
                pf |= PROP_FLAG_ON_DECK
        if z_m is None and dem_sampler is not None:
            z_m = dem_sampler.sample(pp.lat, pp.lon)
        if width_m <= 0.1:
            width_m = 14.0 if pp.kind == PROP_PT_TOLL_BOOTH else 12.0
        if z_m is not None:
            pf |= PROP_FLAG_HAS_Z
        baked_points.append(PropPoint(
            lat=pp.lat,
            lon=pp.lon,
            z_m=z_m,
            kind=pp.kind,
            height_m=pp.height_m,
            width_m=width_m,
            yaw_deg=yaw_deg,
            flags=pf,
        ))

    return baked_lines, baked_points


def _split_global_to_tiles(
    juncs: List[RoadJunction],
    edges: List[RoadEdge],
    zoom: int,
    has_z: bool,
    prop_lines: Sequence[PropLine] = (),
    prop_points: Sequence[PropPoint] = (),
) -> Tuple[Dict[Tuple[int, int, int], bytes], Tuple[float, float, float, float], int, int, int]:
    """
    글로벌 풀이된 엣지와 도로 부속 구조물을 중점(midpoint) 기준 z13 타일에 정확히 1회씩 배치합니다.
    타일 경계 절단이나 중복 드로우 없이 연속 3D 기하가 그대로 유지됩니다.
    """
    tile_edges: Dict[Tuple[int, int], List[RoadEdge]] = defaultdict(list)
    for e in edges:
        if len(e.pts) < 2:
            continue
        mid = e.pts[len(e.pts) // 2]
        mid_tile = _lonlat_to_tile(mid[1], mid[0], zoom)
        tile_edges[mid_tile].append(e)
        # 긴 터널은 시·종점 타일에도 포함시켜 출입구 포탈이 타일 경계 밖에서 누락되지 않도록 함
        if (e.flags & FLAG_TUNNEL) != 0:
            seen_t = {mid_tile}
            for ep in (e.pts[0], e.pts[-1]):
                et = _lonlat_to_tile(ep[1], ep[0], zoom)
                if et not in seen_t:
                    seen_t.add(et)
                    tile_edges[et].append(e)

    tile_plines: Dict[Tuple[int, int], List[PropLine]] = defaultdict(list)
    for pl in prop_lines:
        if len(pl.pts) < 2:
            continue
        mid = pl.pts[len(pl.pts) // 2]
        tx, ty = _lonlat_to_tile(mid[1], mid[0], zoom)
        tile_plines[(tx, ty)].append(pl)

    tile_ppts: Dict[Tuple[int, int], List[PropPoint]] = defaultdict(list)
    for pp in prop_points:
        tx, ty = _lonlat_to_tile(pp.lon, pp.lat, zoom)
        tile_ppts[(tx, ty)].append(pp)

    all_keys = set(tile_edges.keys()) | set(tile_plines.keys()) | set(tile_ppts.keys())

    out_tiles: Dict[Tuple[int, int, int], bytes] = {}
    min_lon = min_lat = float("inf")
    max_lon = max_lat = float("-inf")
    total_edges = total_juncs = 0

    for tx, ty in all_keys:
        elist = tile_edges.get((tx, ty), [])
        g2l: Dict[int, int] = {}
        local_juncs: List[RoadJunction] = []
        local_edges: List[RoadEdge] = []
        for e in elist:
            lu = g2l.get(e.u_node)
            if lu is None:
                if len(local_juncs) < NO_NODE:
                    lu = len(local_juncs)
                    g2l[e.u_node] = lu
                    local_juncs.append(juncs[e.u_node])
                else:
                    lu = NO_NODE
            lv = g2l.get(e.v_node)
            if lv is None:
                if len(local_juncs) < NO_NODE:
                    lv = len(local_juncs)
                    g2l[e.v_node] = lv
                    local_juncs.append(juncs[e.v_node])
                else:
                    lv = NO_NODE
            local_edges.append(RoadEdge(
                u_node=lu,
                v_node=lv,
                width_m=e.width_m,
                cls_id=e.cls_id,
                flags=e.flags,
                lanes=e.lanes,
                layer=e.layer,
                pts=e.pts,
                lifts=e.lifts,
                banks_deg=e.banks_deg,
                bridge_struct=e.bridge_struct,
            ))
        w, s, e_lon, n = demb.tile_bbox_lonlat(zoom, tx, ty)
        min_lon = min(min_lon, w); max_lon = max(max_lon, e_lon)
        min_lat = min(min_lat, s); max_lat = max(max_lat, n)
        total_edges += len(local_edges)
        total_juncs += len(local_juncs)
        out_tiles[(zoom, tx, ty)] = encode_rdn1_tile(
            zoom, tx, ty, local_juncs, local_edges,
            has_z=has_z, global_baked=True,
            prop_lines=tile_plines.get((tx, ty), ()),
            prop_points=tile_ppts.get((tx, ty), ()),
        )

    return out_tiles, (min_lon, min_lat, max_lon, max_lat), len(all_keys), total_edges, total_juncs


# ─────────────────────────── 먼 거리용 성긴 도로망 ───────────────────────────

# (줌, 남기는 가장 낮은 등급, 램프를 남길지, 수평 오차 m, 높이 오차 m) — 오차는 그 줌을 쓰기 시작하는 거리에서 화소 하나 안팎
OVERVIEW_LEVELS: Tuple[Tuple[int, str, bool, float, float], ...] = (
    (11, "tertiary", True, 4.0, 1.5),
    (9, "primary", False, 15.0, 4.0),
)


GROUND_KEEP_XY_M, GROUND_KEEP_Z_M = 0.25, 0.08


def _thin_ground(edges: Sequence[RoadEdge], ref_lat: float) -> None:
    """높이를 풀려고 더했던 점 가운데 모양에 보탬이 안 되는 것을 뺍니다(땅 도로만)."""
    m_lat, m_lon = 110574.0, 111320.0 * max(0.1, math.cos(math.radians(ref_lat)))
    for e in edges:
        if e.flags & (FLAG_BAKED_DECK | FLAG_TUNNEL) or len(e.pts) < 3 or any(len(p) < 3 or p[2] is None for p in e.pts):
            continue
        la0, lo0, _ = e.pts[0]
        keep = _simplify_keep([((p[1] - lo0) * m_lon, (p[0] - la0) * m_lat, p[2]) for p in e.pts], GROUND_KEEP_XY_M, GROUND_KEEP_Z_M)
        e.pts = [e.pts[q] for q in keep]
        e.lifts = [0.0] * len(keep)
        e.banks_deg = [0.0] * len(keep)


def _simplify_keep(xyz: Sequence[Tuple[float, float, float]], tol: float, tol_z: float) -> List[int]:
    """더글러스-포이커. 높이 차는 tol/tol_z 를 곱해 같은 자로 잽니다. 남길 점 번호를 돌려줍니다."""
    kz = tol / max(tol_z, 1e-6)
    p = [(x, y, z * kz) for x, y, z in xyz]
    keep = {0, len(p) - 1}
    stack = [(0, len(p) - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        ax, ay, az = p[a]
        dx, dy, dz = p[b][0] - ax, p[b][1] - ay, p[b][2] - az
        ll = dx * dx + dy * dy + dz * dz
        worst, at = -1.0, -1
        for k in range(a + 1, b):
            qx, qy, qz = p[k][0] - ax, p[k][1] - ay, p[k][2] - az
            t = max(0.0, min(1.0, (qx * dx + qy * dy + qz * dz) / ll)) if ll > 1e-9 else 0.0
            d = (qx - dx * t) ** 2 + (qy - dy * t) ** 2 + (qz - dz * t) ** 2
            if d > worst:
                worst, at = d, k
        if worst > tol * tol:
            keep.add(at)
            stack.append((a, at))
            stack.append((at, b))
    return sorted(keep)


def _overview_network(
    juncs: Sequence[RoadJunction],
    edges: Sequence[RoadEdge],
    lowest_cls: str,
    keep_ramps: bool,
    tol_m: float,
    tol_z_m: float,
) -> Tuple[List[RoadJunction], List[RoadEdge]]:
    """
    풀이가 끝난 3D 그래프에서 먼 거리에 보일 도로만 남기고, 갈림길이 아닌 마디를 이어 붙여 점을 줄입니다.
    터널은 땅 위에 없으므로 뺍니다. 상판의 절대 고도와 띄움은 남은 점에 그대로 실립니다.
    """
    max_cls = CLASS_TO_ID[lowest_cls]
    # 먼 거리 개요에도 주요 철도(z11: 일반철도+지하철, z9: 일반철도) 포함
    rail_keep = (7, 8) if max_cls >= CLASS_TO_ID["tertiary"] else (7,)
    sel = [
        e for e in edges
        if (e.cls_id <= max_cls or e.cls_id in rail_keep) and len(e.pts) >= 2 and not (e.flags & FLAG_TUNNEL) and (keep_ramps or not (e.flags & FLAG_RAMP))
    ]
    if not sel:
        return [], []
    m_lat = 110574.0
    m_lon = 111320.0 * max(0.2, math.cos(math.radians(sel[0].pts[0][0])))
    adj: Dict[int, List[int]] = defaultdict(list)
    for i, e in enumerate(sel):
        adj[e.u_node].append(i)
        adj[e.v_node].append(i)

    def key(e: RoadEdge) -> Tuple:
        return (e.cls_id, e.flags & ~(FLAG_BRIDGE | FLAG_HAS_Z), round(e.width_m * 2), e.lanes, e.layer if e.flags & FLAG_BAKED_DECK else 0)

    def oriented(i: int, start: int) -> Tuple[List, List[float], int]:
        e = sel[i]
        lifts = list(e.lifts) if e.lifts else [0.0] * len(e.pts)
        if e.u_node == start:
            return list(e.pts), lifts, e.v_node
        return list(reversed(e.pts)), list(reversed(lifts)), e.u_node

    used = [False] * len(sel)
    one_way = FLAG_ONEWAY | FLAG_REV_ONEWAY
    out_edges: List[RoadEdge] = []
    for i0, e0 in enumerate(sel):
        if used[i0]:
            continue
        used[i0] = True
        k0 = key(e0)
        pts = list(e0.pts)
        lifts = list(e0.lifts) if e0.lifts else [0.0] * len(pts)
        ends = [e0.u_node, e0.v_node]
        for side in (1, 0):
            while True:
                node = ends[side]
                nb = [j for j in adj[node] if not used[j]]
                if len(adj[node]) != 2 or len(nb) != 1 or key(sel[nb[0]]) != k0:
                    break
                e = sel[nb[0]]
                # 일방통행은 진행 방향이 이어질 때만 붙임
                if (e0.flags & one_way) and (e.u_node == node) != (side == 1):
                    break
                q, ql, other = oriented(nb[0], node)
                used[nb[0]] = True
                if side == 1:
                    pts += q[1:]
                    lifts += ql[1:]
                else:
                    pts = list(reversed(q[1:])) + pts
                    lifts = list(reversed(ql[1:])) + lifts
                ends[side] = other
        baked = (e0.flags & FLAG_BAKED_DECK) != 0
        xyz = [((p[1] - pts[0][1]) * m_lon, (p[0] - pts[0][0]) * m_lat, (p[2] or 0.0) if baked else 0.0) for p in pts]
        keep = _simplify_keep(xyz, tol_m, tol_z_m)
        out_edges.append(RoadEdge(
            u_node=ends[0], v_node=ends[1], width_m=e0.width_m, cls_id=e0.cls_id, flags=e0.flags, lanes=e0.lanes, layer=e0.layer,
            pts=[pts[k] for k in keep], lifts=[lifts[k] for k in keep], banks_deg=[0.0] * len(keep), bridge_struct=0,
        ))

    remap: Dict[int, int] = {}
    out_juncs: List[RoadJunction] = []
    for e in out_edges:
        ids = []
        for nid in (e.u_node, e.v_node):
            if nid not in remap:
                remap[nid] = len(out_juncs)
                j = juncs[nid]
                out_juncs.append(RoadJunction(lat=j.lat, lon=j.lon, elev_m=j.elev_m, degree=0))
            out_juncs[remap[nid]].degree += 1
            ids.append(remap[nid])
        e.u_node, e.v_node = ids
    return out_juncs, out_edges


def _tiles_all_zooms(
    juncs: List[RoadJunction],
    edges: List[RoadEdge],
    zoom: int,
    has_z: bool,
    prop_lines: Sequence[PropLine] = (),
    prop_points: Sequence[PropPoint] = (),
) -> Tuple[Dict[Tuple[int, int, int], bytes], Tuple[float, float, float, float], int, int, int]:
    """가까운 거리용 원본 줌과 먼 거리용 성긴 줌을 한 묶음으로. 범위(bbox)는 원본 줌의 것."""
    tiles, bbox, n_tiles, n_edges, n_juncs = _split_global_to_tiles(juncs, edges, zoom, has_z, prop_lines, prop_points)
    for oz, lowest, ramps, tol, tol_z in OVERVIEW_LEVELS:
        if oz >= zoom:
            continue
        oj, oe = _overview_network(juncs, edges, lowest, ramps, tol, tol_z)
        if not oe:
            continue
        # 주탑 · 케이블은 수 km 밖에서도 보이므로 가까운 쪽 성긴 줌에도(앱은 FRAME_REACH_M 까지 읽음)
        frames = [p for p in prop_lines if p.kind in (PROP_LINE_BRIDGE_TOWER, PROP_LINE_BRIDGE_MEMBER) and not p.near_only] if ramps else []
        ot, _, ont, one, _ = _split_global_to_tiles(oj, oe, oz, has_z, frames)
        tiles.update(ot)
        print(f"[rdn1] 먼 거리용 z{oz}({lowest} 이상): {ont}타일, 도로선={one:,}, 점={sum(len(e.pts) for e in oe):,}, {sum(len(b) for b in ot.values()) / 1024:.0f} KB")
        del oj, oe, ot
        gc.collect()
    return tiles, bbox, n_tiles, n_edges, n_juncs


def _write_rdn1_pmtiles(
    out_path: Path,
    tiles: Dict[Tuple[int, int, int], bytes],
    bbox: Tuple[float, float, float, float],
    zoom: int,
    layer_id: str,
) -> None:
    demb.write_pmtiles_v3(
        out_path,
        tiles,
        bbox,
        min(z for z, _, _ in tiles),
        zoom,
        metadata={
            "name": layer_id,
            "format": "rdn1",
            "version": RDN1_VERSION,
            "attribution": "OpenStreetMap contributors",
        },
    )
    with open(out_path, "r+b") as f:
        f.seek(98)
        f.write(bytes([2, 0]))


def _extract_from_mvt(
    mvt_path: Path,
    zoom: int,
    dem_sampler: Optional[DemPmtilesSampler] = None,
) -> Tuple[Dict[Tuple[int, int, int], bytes], Tuple[float, float, float, float], int, int, int]:
    raw_edges: List[Tuple[float, int, int, int, int, List[Tuple[float, float, Optional[float]]]]] = []
    lat_sum = 0.0
    lat_cnt = 0

    for z, tx, ty, raw in far1.iter_pmtiles_tiles(mvt_path, zoom):
        layers = far1.decode_mvt_layers(raw, {"transportation"})
        tr = layers.get("transportation")
        if not tr:
            continue
        ext, feats = tr
        for ftype, props, lines in feats:
            if ftype != 2:
                continue
            cls = str(props.get("class") or "").lower()
            if cls == "service" or cls not in CLASS_TO_ID:
                continue
            cls_id = CLASS_TO_ID[cls]
            is_rail = cls_id in RAIL_CLASS_IDS
            br = str(props.get("brunnel") or "")
            is_ramp = (not is_rail) and props.get("ramp") in (1, "1", True)
            raw_w = _parse_float(props.get("width")) or ROAD_WIDTH_M.get(cls, 7.0)
            if is_ramp:
                raw_w = min(raw_w, 8.5 if cls == "motorway" else 8.0 if cls == "trunk" else 7.5)
            lanes = 0 if is_rail else int(round(_parse_float(props.get("lanes")) or 0))
            layer = max(-5, min(5, int(round(_parse_float(props.get("layer")) or 0))))
            oneway_v = 0 if is_rail else (_parse_float(props.get("oneway")) or 0)
            flags = 0
            if br == "bridge" and layer >= 0:
                flags |= FLAG_BRIDGE
            elif br == "tunnel" or layer < 0:
                flags |= FLAG_TUNNEL
            if is_ramp:
                flags |= FLAG_RAMP
            if is_rail or cls in ("motorway", "trunk") or is_ramp:
                flags |= FLAG_NO_SIDEWALK
            if oneway_v == 1:
                flags |= FLAG_ONEWAY
            elif oneway_v == -1:
                flags |= FLAG_REV_ONEWAY
            elif is_ramp and props.get("oneway") not in (0, "0", "no", False):
                flags |= FLAG_ONEWAY
            for line in lines:
                if len(line) < 2:
                    continue
                pts = [(far1._tile_pt_to_lonlat(tx, ty, z, px, py, ext)[1],
                        far1._tile_pt_to_lonlat(tx, ty, z, px, py, ext)[0], None) for px, py in line]
                lat_sum += pts[0][0]
                lat_cnt += 1
                raw_edges.append((raw_w, cls_id, flags, lanes, layer, pts))

    if not raw_edges:
        return {}, (0.0, 0.0, 0.0, 0.0), 0, 0, 0
    ref_lat = lat_sum / max(1, lat_cnt)
    juncs, edges = _solve_global_3d_network(raw_edges, dem_sampler, ref_lat)
    raw_edges.clear()
    if dem_sampler is not None:
        dem_sampler._cache.clear()
    gc.collect()
    has_z = dem_sampler is not None and any(j.elev_m is not None for j in juncs)
    return _tiles_all_zooms(juncs, edges, zoom, has_z)


def _is_underground(tags: dict, layer: int) -> bool:
    """땅 밑으로 지나는 길인가. 건물 밑 통로 · 지붕 덮인 길 · 낙석 덮개는 땅 높이 그대로라 아님."""
    return (
        layer < 0
        or str(tags.get("tunnel") or "").strip().lower() in ("yes", "true", "1")
        or str(tags.get("location") or "").strip().lower() == "underground"
    )


def _parse_clear_m(tags: dict) -> float:
    """높이 제한(m). 단위가 없거나 m 인 것만, 1.8 ~ 6 m 밖은 버림."""
    raw = str(tags.get("maxheight") or tags.get("maxheight:physical") or "").strip().lower().removesuffix("m").strip()
    try:
        v = float(raw)
    except ValueError:
        return 0.0
    return v if 1.8 <= v <= 6.0 else 0.0


def _parse_bridge_struct(raw: object) -> int:
    s = str(raw or "").strip().lower()
    if not s:
        return 0
    if s in BRIDGE_STRUCT_TO_ID:
        return BRIDGE_STRUCT_TO_ID[s]
    for k, v in BRIDGE_STRUCT_TO_ID.items():
        if k != "beam" and k in s:
            return v
    return 0


def _extract_from_pbf(
    pbf_path: Path,
    zoom: int,
    bbox: Optional[Tuple[float, float, float, float]],
    dem_sampler: Optional[DemPmtilesSampler] = None,
    shore: Optional[List[tuple]] = None,
) -> Tuple[Dict[Tuple[int, int, int], bytes], Tuple[float, float, float, float], int, int, int]:
    os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "")
    osmium = shutil.which("osmium")
    if not osmium:
        raise RuntimeError("PBF 직접 추출에는 osmium-tool이 필요합니다 (`brew install osmium-tool`). 또는 --mvt 모드를 쓰세요.")

    service_decks: List[tuple] = []
    works: List[tuple] = []          # 방파제 · 부두
    waters: List[tuple] = []         # 물가 선
    walls: List[tuple] = []          # 축대
    naturals: List[tuple] = []       # 절벽 · 바위 · 모래밭 · 숲(벽을 안 세울 자리)
    raw_edges: List[Tuple] = []
    spins = [0, 0]      # 회전교차로가 도는 방향: 반시계, 시계
    raw_prop_lines: List[PropLine] = []
    raw_prop_points: List[PropPoint] = []
    outlines: List[Tuple[int, List[Tuple[float, float]], Optional[float]]] = []       # 다리 윤곽에 적힌 형식(일본은 대부분 여기)
    supports: List[Tuple[str, float, float, Optional[float]]] = []
    lat_sum = 0.0
    lat_cnt = 0

    with tempfile.TemporaryDirectory(prefix="rdn1_pbf_") as td:
        tmp = Path(td)
        src = pbf_path
        if bbox is not None:
            clipped = tmp / "clip.osm.pbf"
            bstr = f"{bbox[0]},{bbox[1]},{bbox[2]},{bbox[3]}"
            subprocess.run([osmium, "extract", "--overwrite", "-b", bstr, str(pbf_path), "-o", str(clipped)], check=True)
            src = clipped
        filtered = tmp / "roads.osm.pbf"
        subprocess.run([
            osmium, "tags-filter", "--overwrite", str(src),
            "w/highway",
            "w/railway=rail,subway,light_rail,monorail,tram,narrow_gauge,platform",
            "w/wall=noise_barrier",
            "w/barrier=noise_barrier,retaining_wall,guard_rail,jersey_barrier,toll_booth",
            "w/noise_barrier",
            "w/tunnel=noise_barrier",
            "n/barrier=toll_booth",
            "n/highway=toll_gantry",
            "w/highway=toll_gantry",
            "n/man_made=gantry",
            "w/man_made=gantry",
            "wr/man_made=bridge",
            "wr/man_made=" + ",".join(sea_works.KINDS),
            "wr/natural=water",
            "wr/waterway=riverbank",
            "w/waterway=river,canal,stream",
            "w/natural=coastline",
            "wr/natural=" + ",".join(bank_walls.BARE + bank_walls.GREEN),
            "wr/landuse=forest",
            "nw/bridge:support",
            "wr/tower:type=*ridge*",
            "-o", str(filtered),
        ], check=True)
        seq = tmp / "roads.geojsonseq"
        subprocess.run([osmium, "export", "--overwrite", "-f", "geojsonseq", str(filtered), "-o", str(seq)], check=True)

        with open(seq, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip().lstrip("\x1e")
                if not line:
                    continue
                try:
                    feat = json.loads(line)
                except json.JSONDecodeError:
                    continue
                geom = feat.get("geometry") or {}
                gtype = geom.get("type")
                tags = feat.get("properties") or {}
                hw = str(tags.get("highway") or "").strip().lower()
                wall_tag = str(tags.get("wall") or "").strip().lower()
                bar_tag = str(tags.get("barrier") or "").strip().lower()
                nb_tag = str(tags.get("noise_barrier") or "").strip().lower()
                tn = str(tags.get("tunnel") or "").strip().lower()
                mm = str(tags.get("man_made") or "").strip().lower()

                # 0) 다리 윤곽 · 받침
                sup = str(tags.get("bridge:support") or "").strip().lower()
                if not sup and "bridge" in str(tags.get("tower:type") or "").lower():     # 건물로 그려진 주탑
                    sup = "pylon"
                if (mm == "bridge" or sup) and hw not in HW_CLASS_MAP and not tags.get("railway"):
                    g = geom.get("coordinates") or []
                    rings = [[g]] if gtype == "Point" else g[:1] if gtype == "Polygon" else [q[0] for q in g if q] if gtype == "MultiPolygon" else []
                    for ring in rings:
                        if mm == "bridge":
                            bk = bridge_frames.parse_kind(tags.get("bridge:structure"))
                            if bk and len(ring) >= 4 and ring[0] == ring[-1]:
                                outlines.append((bk, [(float(c[1]), float(c[0])) for c in ring], _parse_float(tags.get("height"))))
                        else:
                            supports.append((sup if sup in ("pylon", "abutment") else "abutment" if sup == "anchorage" else "pier", sum(float(c[1]) for c in ring) / len(ring), sum(float(c[0]) for c in ring) / len(ring), _parse_float(tags.get("height"))))
                    continue

                # 0b) 방파제 · 부두: 지도에 선이나 면으로 그려짐
                if mm in sea_works.KINDS and str(tags.get("layer") or "0").strip()[:1] != "-":
                    g = geom.get("coordinates") or []
                    shapes = [(False, g)] if gtype == "LineString" else [(True, g[0])] if gtype == "Polygon" and g else [(True, q[0]) for q in g if q] if gtype == "MultiPolygon" else []
                    for closed, ring in shapes:
                        if len(ring) < 2 or (not closed and ring[0] == ring[-1] and tags.get("area") != "no"):
                            continue                         # 닫힌 길은 면으로도 나오므로 거기서 한 번만
                        works.append((mm, str(tags.get("floating") or "").lower() == "yes", _parse_float(tags.get("height")), _parse_float(tags.get("width")), closed, [(float(c[1]), float(c[0])) for c in ring]))
                    if hw not in HW_CLASS_MAP:
                        continue

                # 0c) 물가 선: 콘크리트 호안 · 안벽을 세울 자리
                nat, wway = (str(tags.get(k) or "").strip().lower() for k in ("natural", "waterway"))
                if (nat in ("water", "coastline") or wway) and hw not in HW_CLASS_MAP and not tags.get("railway"):
                    g = geom.get("coordinates") or []
                    wkind = str(tags.get("water") or "").strip().lower()
                    ll = lambda ring: [(float(c[1]), float(c[0])) for c in ring]
                    if nat == "coastline":
                        if gtype == "LineString" and len(g) >= 2:
                            waters.append(("coast", "", ll(g)))
                    elif nat == "water" or wway == "riverbank":
                        if wway == "riverbank" or wkind in bank_walls.FLOWING:
                            for poly in [g] if gtype == "Polygon" else g if gtype == "MultiPolygon" else []:
                                waters += [("hole" if k else "area", wkind, ll(ring)) for k, ring in enumerate(poly) if len(ring) >= 4]
                    elif gtype == "LineString" and wway in bank_walls.LINE_HALF_M and not _is_underground(tags, int(_parse_float(tags.get("layer")) or 0)) and tn not in ("culvert", "covered", "flooded"):
                        waters.append(("line", wway, ll(g)))
                    continue

                wild = nat if nat in bank_walls.BARE + bank_walls.GREEN else "wood" if str(tags.get("landuse") or "") == "forest" else ""
                if wild and hw not in HW_CLASS_MAP and not tags.get("railway") and not tags.get("barrier"):
                    g = geom.get("coordinates") or []
                    for poly in [g] if gtype == "Polygon" else g if gtype == "MultiPolygon" else []:
                        naturals.append((wild, True, [(float(c[1]), float(c[0])) for c in poly[0]]))
                    if gtype == "LineString" and wild == "cliff":
                        naturals.append((wild, False, [(float(c[1]), float(c[0])) for c in g]))
                    continue

                # 1) 점형 도로 구조물 (요금소 · 톨 갠트리)
                pt_kind = 0
                if bar_tag == "toll_booth":
                    pt_kind = PROP_PT_TOLL_BOOTH
                elif hw == "toll_gantry" or mm == "gantry":
                    pt_kind = PROP_PT_GANTRY
                if pt_kind != 0:
                    coords = geom.get("coordinates")
                    plat = plon = None
                    span_w = 0.0
                    if gtype == "Point" and isinstance(coords, list) and len(coords) >= 2:
                        plon, plat = float(coords[0]), float(coords[1])
                    elif gtype == "LineString" and isinstance(coords, list) and len(coords) >= 2:
                        mid = coords[len(coords) // 2]
                        plon, plat = float(mid[0]), float(mid[1])
                        p0, p1 = coords[0], coords[-1]
                        mlon_approx = 111320.0 * max(0.2, math.cos(math.radians(plat)))
                        span_w = math.hypot((p1[0] - p0[0]) * mlon_approx, (p1[1] - p0[1]) * 110574.0)
                        span_w = max(6.0, min(48.0, span_w)) if span_w >= 4.0 else 0.0
                    elif gtype == "Polygon" and isinstance(coords, list) and coords and len(coords[0]) >= 3:
                        ring = coords[0]
                        plon = sum(float(c[0]) for c in ring) / len(ring)
                        plat = sum(float(c[1]) for c in ring) / len(ring)
                    if plat is not None and plon is not None:
                        h_default = 5.5 if pt_kind == PROP_PT_TOLL_BOOTH else 6.5
                        h_val = _parse_float(tags.get("height")) or h_default
                        h_val = max(2.5, min(18.0, h_val))
                        raw_prop_points.append(PropPoint(
                            lat=plat, lon=plon, z_m=None, kind=pt_kind,
                            height_m=h_val, width_m=span_w, yaw_deg=0.0,
                        ))
                    if hw not in HW_CLASS_MAP:
                        continue

                # 1b) 철도 승강장(railway=platform): 지상·고가 승강장만 추출 (지하 승강장 제외)
                rw_early = str(tags.get("railway") or "").strip().lower()
                if rw_early == "platform":
                    loc_p = str(tags.get("location") or "").strip().lower()
                    layer_p = int(round(_parse_float(tags.get("layer")) or 0))
                    if tn in ("yes", "true", "1") or loc_p == "underground" or layer_p < 0:
                        continue
                    h_plat = max(0.5, min(2.0, _parse_float(tags.get("height")) or 1.1))
                    if gtype == "LineString":
                        coords_p = geom.get("coordinates") or []
                        if len(coords_p) >= 4 and coords_p[0] == coords_p[-1] and tags.get("area") != "no":
                            continue                         # 닫힌 길은 면으로도 나오므로 거기서 한 번만
                        p_pts = [(float(c[1]), float(c[0]), None) for c in coords_p if len(c) >= 2]
                        if len(p_pts) >= 2:
                            raw_prop_lines.append(PropLine(kind=PROP_LINE_PLATFORM, height_m=h_plat, pts=p_pts))
                    elif gtype == "Polygon":
                        rings = geom.get("coordinates") or []
                        if rings and len(rings[0]) >= 4:
                            p_pts = [(float(c[1]), float(c[0]), None) for c in rings[0] if len(c) >= 2]
                            if len(p_pts) >= 4:
                                raw_prop_lines.append(PropLine(kind=PROP_LINE_PLATFORM, height_m=h_plat, pts=p_pts))
                    elif gtype == "MultiPolygon":
                        for poly in (geom.get("coordinates") or []):
                            if poly and len(poly[0]) >= 4:
                                p_pts = [(float(c[1]), float(c[0]), None) for c in poly[0] if len(c) >= 2]
                                if len(p_pts) >= 4:
                                    raw_prop_lines.append(PropLine(kind=PROP_LINE_PLATFORM, height_m=h_plat, pts=p_pts))
                    continue

                if gtype != "LineString":
                    continue
                coords = geom.get("coordinates") or []
                if len(coords) < 2:
                    continue
                pts = [(float(c[1]), float(c[0]), None) for c in coords if len(c) >= 2]
                if len(pts) < 2:
                    continue

                # 2) 도로 본선/고가/램프/터널
                if hw in HW_CLASS_MAP and str(tags.get("area") or "").lower() != "yes":
                    cls = HW_CLASS_MAP[hw]
                    cls_id = CLASS_TO_ID[cls]
                    is_ramp = hw.endswith("_link")
                    br = str(tags.get("bridge") or "").strip().lower()
                    layer = max(-5, min(5, int(round(_parse_float(tags.get("layer")) or 0))))
                    flags = 0
                    if br in ("yes", "true", "1", "viaduct", "cantilever", "trestle") and layer >= 0:
                        flags |= FLAG_BRIDGE
                    elif _is_underground(tags, layer):
                        flags |= FLAG_TUNNEL
                    if is_ramp:
                        flags |= FLAG_RAMP
                    if cls in ("motorway", "trunk") or is_ramp:
                        flags |= FLAG_NO_SIDEWALK
                    ow = str(tags.get("oneway") or "").strip().lower()
                    if ow in ("yes", "true", "1"):
                        flags |= FLAG_ONEWAY
                    elif ow == "-1":
                        flags |= FLAG_REV_ONEWAY
                    elif is_ramp and ow not in ("no", "false", "0"):
                        flags |= FLAG_ONEWAY
                    lanes = int(round(_parse_float(tags.get("lanes")) or 0))
                    lanes = max(0, min(16, lanes))
                    one_way = flags & (FLAG_ONEWAY | FLAG_REV_ONEWAY)
                    raw_w = _parse_float(tags.get("width")) or (road_lanes.width_of(lanes) if lanes >= 2 or (lanes == 1 and one_way) else 0.0)   # 0 = 모름, road_lanes 가 채움
                    if is_ramp and lanes < 2:
                        raw_w = min(raw_w or 99.0, 8.5 if cls == "motorway" else 8.0 if cls == "trunk" else 7.5)
                    bstruct = _parse_bridge_struct(tags.get("bridge:structure")) if ((flags & FLAG_BRIDGE) or layer >= 1) else 0
                    lat_sum += pts[0][0]
                    lat_cnt += 1
                    if str(tags.get("junction") or "").strip().lower() == "roundabout" and pts[0][:2] == pts[-1][:2]:
                        turn = sum((a[1] - pts[0][1]) * (b[0] - pts[0][0]) - (b[1] - pts[0][1]) * (a[0] - pts[0][0]) for a, b in zip(pts, pts[1:]))
                        spins[turn < 0] += 1
                    raw_edges.append((raw_w, cls_id, flags, lanes, layer, pts, bstruct, False, _parse_clear_m(tags) if flags & FLAG_TUNNEL else 0.0))
                    # 도로 way 자체에 tunnel=noise_barrier 가 붙은 경우 방음터널 구조물도 함께 등록
                    if tn == "noise_barrier":
                        h_val = max(4.5, min(12.0, _parse_float(tags.get("height")) or 6.5))
                        raw_prop_lines.append(PropLine(kind=PROP_LINE_NOISE_TUNNEL, height_m=h_val, pts=pts))
                    continue

                # 2a) 관리 도로 다리(고가 휴게소 · 주차장 진입). 고가나 램프에 이어진 것만 나중에 넣음
                if hw == "service" and str(tags.get("bridge") or "").strip().lower() in ("yes", "true", "1", "viaduct") and str(tags.get("area") or "").lower() != "yes":
                    layer = max(0, min(5, int(round(_parse_float(tags.get("layer")) or 0))))
                    ow = str(tags.get("oneway") or "").strip().lower()
                    flags = FLAG_BRIDGE | FLAG_NO_SIDEWALK | (FLAG_ONEWAY if ow in ("yes", "true", "1") else FLAG_REV_ONEWAY if ow == "-1" else 0)
                    service_decks.append((_parse_float(tags.get("width")) or ROAD_WIDTH_M["service"], CLASS_TO_ID["service"], flags, 1 if flags & (FLAG_ONEWAY | FLAG_REV_ONEWAY) else 2, layer, pts, 0, False, 0.0))
                    continue

                # 2b) 철도 본선/도시철도/경전철/모노레일/트램
                rw = str(tags.get("railway") or "").strip().lower()
                if rw in RAIL_CLASS_MAP and str(tags.get("area") or "").lower() != "yes":
                    if str(tags.get("disused") or "").lower() == "yes" or str(tags.get("abandoned") or "").lower() == "yes":
                        continue
                    rcls = RAIL_CLASS_MAP[rw]
                    rcls_id = CLASS_TO_ID[rcls]
                    br = str(tags.get("bridge") or "").strip().lower()
                    layer = max(-5, min(5, int(round(_parse_float(tags.get("layer")) or 0))))
                    rflags = FLAG_NO_SIDEWALK
                    if br in ("yes", "true", "1", "viaduct", "cantilever", "trestle") and layer >= 0:
                        rflags |= FLAG_BRIDGE
                    elif _is_underground(tags, layer):
                        rflags |= FLAG_TUNNEL
                    tracks = int(round(_parse_float(tags.get("tracks")) or 1))
                    svc = str(tags.get("service") or "").strip().lower()
                    raw_w = _parse_float(tags.get("width"))
                    if raw_w is None:
                        if tracks >= 2:
                            raw_w = min(18.0, tracks * 3.8)
                        elif svc in ("yard", "siding", "spur", "crossover"):
                            raw_w = 3.8
                        else:
                            raw_w = ROAD_WIDTH_M.get(rcls, 4.4)
                    emb_flag = str(tags.get("embankment") or "").strip().lower() == "yes"
                    is_emb_rail = emb_flag and (rflags & (FLAG_TUNNEL | FLAG_BRIDGE)) == 0 and layer == 0
                    bstruct = _parse_bridge_struct(tags.get("bridge:structure")) if ((rflags & FLAG_BRIDGE) or layer >= 1) else 0
                    lat_sum += pts[0][0]
                    lat_cnt += 1
                    raw_edges.append((raw_w, rcls_id, rflags, 0, layer, pts, bstruct, is_emb_rail))
                    continue

                # 3) 독립 선형 구조물 (방음벽 · 방음터널 · 옹벽 · 가드레일 · 중앙분리대)
                pl_kind = 0
                h_default = 3.0
                if tn == "noise_barrier":
                    pl_kind, h_default = PROP_LINE_NOISE_TUNNEL, 6.5
                elif wall_tag == "noise_barrier" or bar_tag == "noise_barrier" or (nb_tag not in ("", "no")):
                    pl_kind, h_default = PROP_LINE_NOISE_BARRIER, 4.0
                elif bar_tag == "retaining_wall":
                    pl_kind, h_default = PROP_LINE_RETAINING_WALL, 3.0
                elif bar_tag == "guard_rail":
                    pl_kind, h_default = PROP_LINE_GUARD_RAIL, 0.9
                elif bar_tag == "jersey_barrier":
                    pl_kind, h_default = PROP_LINE_JERSEY_BARRIER, 1.0
                if pl_kind == PROP_LINE_RETAINING_WALL and dem_sampler is not None:
                    walls.append((_parse_float(tags.get("height")), [(p[0], p[1]) for p in pts]))
                elif pl_kind != 0:
                    h_val = max(0.5, min(20.0, _parse_float(tags.get("height")) or h_default))
                    raw_prop_lines.append(PropLine(kind=pl_kind, height_m=h_val, pts=pts))

    # 땅끼리만 잇거나 한쪽이 막다른(건물 · 주차장 안으로 드는) 관리 도로 다리는 빼고, 고가 · 램프에서 갈라져 다시 길로 이어지는 것만
    reach = {p[:2] for it in raw_edges if it[1] < 7 and it[2] & (FLAG_BRIDGE | FLAG_RAMP) for p in it[5]}
    n_all, joined = len(service_decks), []
    while True:
        hit = [any(p[:2] in reach for p in it[5]) for it in service_decks]
        if not any(hit):
            break
        new = [it for it, h in zip(service_decks, hit) if h]
        service_decks = [it for it, h in zip(service_decks, hit) if not h]
        joined += new
        reach |= {p[:2] for it in new for p in it[5]}
    main_pts = {p[:2] for it in raw_edges if it[1] < 7 and not it[2] & FLAG_TUNNEL for p in it[5]} if joined else set()
    while True:
        cnt = Counter(p for it in joined for p in {q[:2] for q in it[5]})
        keep = [it for it in joined if all(it[5][k][:2] in main_pts or cnt[it[5][k][:2]] > 1 for k in (0, -1))]
        if len(keep) == len(joined):
            break
        joined = keep
    raw_edges += joined
    print(f"[rdn1] 고가 · 램프에 이어진 관리 도로 다리 {len(joined):,}, 뺀 것 {n_all - len(joined):,}")

    if not raw_edges:
        return {}, (0.0, 0.0, 0.0, 0.0), 0, 0, 0

    ref_lat = lat_sum / max(1, lat_cnt)
    print(f"[rdn1] 글로벌 3D 그래프 풀이 시작: {len(raw_edges):,}개 도로 선분...")
    road_lanes.set_drive_side(*spins)
    raw_edges = road_lanes.prepare(raw_edges, ref_lat)
    juncs, edges = _solve_global_3d_network(raw_edges, dem_sampler, ref_lat, exact=True)
    raw_edges.clear()
    gc.collect()
    road_lanes.align(edges, ref_lat, juncs)
    _bank_decks(edges, 111320.0, 111320.0 * math.cos(math.radians(ref_lat)))     # 차로를 옆으로 옮긴 뒤의 모양으로 잼
    _thin_ground(edges, ref_lat)
    baked_cnt = sum(1 for e in edges if (e.flags & FLAG_BAKED_DECK) != 0)
    ramp_baked_cnt = sum(1 for e in edges if (e.flags & FLAG_BAKED_DECK) != 0 and (e.flags & FLAG_RAMP) != 0)
    depressed_cnt = sum(1 for e in edges if (e.flags & FLAG_BAKED_DECK) != 0 and e.layer < 0)
    bstruct_cnt = sum(1 for e in edges if e.bridge_struct != 0 and not e.flags & FLAG_TUNNEL)
    rail_cnt = sum(1 for e in edges if e.cls_id in RAIL_CLASS_IDS)
    rail_baked_cnt = sum(1 for e in edges if e.cls_id in RAIL_CLASS_IDS and (e.flags & FLAG_BAKED_DECK) != 0)
    print(f"[rdn1] 글로벌 풀이 완료: 교차점={len(juncs):,}, 3D 상판={baked_cnt:,} (램프={ramp_baked_cnt:,}, 지하차도 진입부={depressed_cnt:,}, 특수교량={bstruct_cnt:,}) | 철도={rail_cnt:,} (3D 철도상판={rail_baked_cnt:,})")
    baked_plines, baked_ppts = _bake_road_props(edges, raw_prop_lines, raw_prop_points, dem_sampler, ref_lat)
    frames, kinds = bridge_frames.build(edges, outlines, supports, (lambda la, lo: dem_sampler.sample(la, lo) or 0.0) if dem_sampler is not None else (lambda _la, _lo: None), ref_lat, FLAG_TUNNEL, FLAG_BRIDGE)
    baked_plines += [PropLine(kind={bridge_frames.TOWER: PROP_LINE_BRIDGE_TOWER, bridge_frames.SPAN: PROP_LINE_BRIDGE_SPAN}.get(k, PROP_LINE_BRIDGE_MEMBER), height_m=t, flags=PROP_FLAG_ON_DECK | PROP_FLAG_HAS_Z, pts=q) for k, t, q in frames]
    print(f"[rdn1] 다리 상부 구조: 아치={kinds.get(1, 0)}, 트러스={kinds.get(2, 0)}, 사장교={kinds.get(3, 0)}, 현수교={kinds.get(4, 0)} (윤곽={len(outlines):,}, 받침={len(supports):,}, 부재={len(frames):,})")
    on_bars = bank_walls.roads_of(edges, FLAG_TUNNEL, ref_lat) if works or waters or walls or shore else None
    if dem_sampler is not None and works:
        bars = sea_works.build(works, dem_sampler.sample, ref_lat, on_bars.under)
        baked_plines += [PropLine(kind=PROP_LINE_BRIDGE_TOWER, height_m=t, flags=PROP_FLAG_ON_DECK | PROP_FLAG_HAS_Z, pts=q) for t, q in bars]
        print(f"[rdn1] 방파제 · 부두 {len(works):,}개 → 막대 {len(bars):,}")
    if dem_sampler is not None and (waters or walls or shore):
        bars, size = bank_walls.build(waters, walls, dem_sampler.sample, on_bars, ref_lat, naturals, shore)
        baked_plines += [PropLine(kind=PROP_LINE_BRIDGE_TOWER, height_m=t, flags=PROP_FLAG_ON_DECK | PROP_FLAG_HAS_Z, pts=q, near_only=True) for t, q in bars]
        print(f"[rdn1] 콘크리트 물가 {size['물가'] / 1000:.1f} km · 축대 {size['축대'] / 1000:.1f} km → 막대 {len(bars):,}")
    raw_prop_lines.clear()
    raw_prop_points.clear()
    if dem_sampler is not None:
        dem_sampler._cache.clear()
    gc.collect()
    print(f"[rdn1] 도로 부속 구조물 베이크 완료: 선형={len(baked_plines):,}, 점형={len(baked_ppts):,}")
    has_z = dem_sampler is not None and any(j.elev_m is not None for j in juncs)
    return _tiles_all_zooms(juncs, edges, zoom, has_z, baked_plines, baked_ppts)


def run_self_test() -> int:
    sea_works.self_test()
    bank_walls.self_test()

    class _FlatDem:
        def sample(self, lat: float, lon: float) -> float:
            return 20.0

    # 고가(layer=1, arch 교량) + 이에 접속하는 곡선 합류 램프(layer=0) + 지상 도로
    raw_edges = [
        # 고가 본선 (동쪽으로 100m, layer=1, bridge_struct=1 arch)
        (16.0, CLASS_TO_ID["trunk"], FLAG_BRIDGE | FLAG_ONEWAY | FLAG_NO_SIDEWALK, 4, 1,
         [(37.5200, 126.9700, None), (37.5200, 126.9711, None)], 1),
        # 고가 끝점(126.9711)에서 이어지는 곡선 하강 램프 (layer=0, bridge 없음!)
        (7.5, CLASS_TO_ID["trunk"], FLAG_RAMP | FLAG_ONEWAY | FLAG_NO_SIDEWALK, 2, 0,
         [(37.5200, 126.9711, None), (37.5201, 126.9717, None), (37.5205, 126.9722, None), (37.5210, 126.9724, None)], 0),
        # 램프 끝점이 합류하는 지상 간선도로
        (16.0, CLASS_TO_ID["primary"], FLAG_ONEWAY, 4, 0,
         [(37.5210, 126.9724, None), (37.5220, 126.9724, None)], 0),
    ]
    juncs, edges = _solve_global_3d_network(raw_edges, _FlatDem(), 37.52)  # type: ignore[arg-type]
    assert (edges[0].flags & FLAG_BAKED_DECK) != 0, "viaduct should be baked deck"
    assert edges[0].bridge_struct == 1, f"expected arch bridge_struct=1, got {edges[0].bridge_struct}"
    assert (edges[1].flags & FLAG_BAKED_DECK) != 0, "connected approach ramp should be promoted to baked deck"
    assert (edges[2].flags & FLAG_BAKED_DECK) == 0, "ground arterial should stay ground"
    # 램프 시작점(고가 접속)은 ~25.5m, 끝점(지상 접속)은 ~20.0m
    assert edges[1].pts[0][2] is not None and edges[1].pts[0][2] > 24.0, f"ramp top too low: {edges[1].pts[0]}"
    assert edges[1].pts[-1][2] is not None and abs(edges[1].pts[-1][2] - 20.0) < 0.5, f"ramp bot not ground: {edges[1].pts[-1]}"
    assert edges[1].lifts is not None and edges[1].lifts[0] > 4.0 and edges[1].lifts[-1] < 0.5
    _bank_decks(edges, 111320.0, 111320.0 * math.cos(math.radians(37.52)))
    assert edges[1].banks_deg is not None and any(abs(b) > 0.2 for b in edges[1].banks_deg), f"expected curve bank: {edges[1].banks_deg}"

    raw_plines = [
        PropLine(kind=PROP_LINE_NOISE_BARRIER, height_m=4.0, pts=[(37.52005, 126.9701, None), (37.52005, 126.9710, None)]),
    ]
    raw_ppts = [
        PropPoint(lat=37.5215, lon=126.9724, z_m=None, kind=PROP_PT_GANTRY, height_m=6.5, width_m=0.0, yaw_deg=0.0),
    ]
    b_plines, b_ppts = _bake_road_props(edges, raw_plines, raw_ppts, _FlatDem(), 37.52)  # type: ignore[arg-type]
    assert len(b_plines) == 1 and (b_plines[0].flags & PROP_FLAG_ON_DECK) != 0
    assert len(b_ppts) == 1 and b_ppts[0].width_m >= 16.0 and b_ppts[0].z_m is not None

    gz = encode_rdn1_tile(
        13, 6985, 3173, juncs, edges,
        has_z=True, global_baked=True,
        prop_lines=b_plines, prop_points=b_ppts,
    )
    dec = decode_rdn1_tile(gz)
    assert dec["version"] == 3 and dec["has_z"] is True and dec["global_baked"] is True and dec["has_props"] is True
    e0 = dec["edges"][0]  # type: ignore[index]
    assert e0.bridge_struct == 1 and e0.cls_id == CLASS_TO_ID["trunk"]
    e1 = dec["edges"][1]  # type: ignore[index]
    assert (e1.flags & FLAG_BAKED_DECK) != 0
    assert e1.lifts is not None and len(e1.lifts) == len(e1.pts)
    assert e1.banks_deg is not None and len(e1.banks_deg) == len(e1.pts)
    assert len(dec["prop_lines"]) == 1 and len(dec["prop_points"]) == 1  # type: ignore[arg-type]

    with tempfile.TemporaryDirectory(prefix="rdn1_test_") as tmp:
        p = Path(tmp) / "test_rdn1_v3.pmtiles"
        _write_rdn1_pmtiles(p, {(13, 6985, 3173): gz}, (126.9, 37.5, 127.0, 37.6), 13, "test-roads")
        assert p.exists() and p.stat().st_size > 127
        print(f"[self-test] RDN1 v3 tile raw={dec['raw_bytes']}B gz={dec['gz_bytes']}B pmtiles={p.stat().st_size}B")

    # 평지 지하차도 테스트: 평탄 지형(20m)에서 지상 도로(160m) → 터널(80m) 직결 시 포탈 앞 90m만 depressed(layer=-1) 승격
    up_raw = [
        (12.0, CLASS_TO_ID["primary"], FLAG_ONEWAY, 3, 0,
         [(37.5200, 126.9691, None), (37.5200, 126.9709, None)], 0),
        (12.0, CLASS_TO_ID["primary"], FLAG_TUNNEL | FLAG_ONEWAY, 3, -1,
         [(37.5200, 126.9709, None), (37.5200, 126.9718, None)], 0),
    ]
    _uj, up_edges = _solve_global_3d_network(up_raw, _FlatDem(), 37.52)  # type: ignore[arg-type]
    dep_list = [e for e in up_edges if (e.flags & FLAG_BAKED_DECK) != 0 and e.layer < 0]
    assert len(dep_list) == 1, f"expected 1 depressed underpass ramp, got {len(dep_list)}"
    dep_e = dep_list[0]
    assert dep_e.pts[0][2] is not None and abs(dep_e.pts[0][2] - 20.0) < 0.2, f"ground end should stay ~20m: {dep_e.pts[0]}"
    assert dep_e.pts[-1][2] is not None and abs(dep_e.pts[-1][2] - 15.2) < 0.2, f"portal end should drop ~4.8m to 15.2m: {dep_e.pts[-1]}"
    # 바깥 분할 구간은 지상 도로로 유지되어야 함
    gnd_outer = [e for e in up_edges if (e.flags & FLAG_BAKED_DECK) == 0 and (e.flags & FLAG_TUNNEL) == 0]
    assert len(gnd_outer) == 1, f"expected 1 outer ground road after split, got {len(gnd_outer)}"

    # 산악 터널 테스트: 터널 내부로 들어가면 지형이 +12m 상승 → 진입부는 지상 도로(layer=0, bakedDeck 없음) 유지
    class _MountainDem:
        def sample(self, lat: float, lon: float) -> float:
            return 20.0 + max(0.0, (lon - 126.9709) * 111320.0 * 0.8 * 0.5)

    _mj, mtn_edges = _solve_global_3d_network(up_raw, _MountainDem(), 37.52)  # type: ignore[arg-type]
    mtn_dep = [e for e in mtn_edges if (e.flags & FLAG_BAKED_DECK) != 0 and e.layer < 0]
    assert len(mtn_dep) == 0, f"mountain tunnel approach must not be depressed, got {len(mtn_dep)}"
    assert (mtn_edges[0].flags & FLAG_BAKED_DECK) == 0 and mtn_edges[0].layer == 0
    # 입구 표시: 산으로 들어가는 끝만 세움. 평지 지하도는 양 끝 모두 세우지 않음
    mt = next(e for e in mtn_edges if e.flags & FLAG_TUNNEL)
    ft = next(e for e in up_edges if e.flags & FLAG_TUNNEL)
    assert not mt.bridge_struct & TUNNEL_PLAIN_U, "mountain portal must stay"
    assert ft.bridge_struct == TUNNEL_PLAIN_U | TUNNEL_PLAIN_V, f"flat underpass must not get mountain portals: {ft.bridge_struct}"

    # 먼 거리용: 갈림길 아닌 마디는 한 줄로, 곧은 점은 없어지고, 골목과 터널은 빠져야 함
    P, M, S = CLASS_TO_ID["primary"], CLASS_TO_ID["minor"], CLASS_TO_ID["secondary"]
    ov_j = [RoadJunction(37.52, 126.97 + 0.001 * k) for k in range(4)] + [RoadJunction(37.53, 126.972)]
    mk = lambda u, v, c, f=0: RoadEdge(u, v, 16.0, c, f, 4, 0, pts=[(ov_j[u].lat, ov_j[u].lon, None), ((ov_j[u].lat + ov_j[v].lat) / 2, (ov_j[u].lon + ov_j[v].lon) / 2, None), (ov_j[v].lat, ov_j[v].lon, None)])
    oj, oe = _overview_network(ov_j, [mk(0, 1, P), mk(2, 1, P), mk(2, 3, P), mk(2, 4, S), mk(1, 4, M), mk(0, 3, P, FLAG_TUNNEL)], "secondary", True, 4.0, 1.5)
    assert len(oe) == 3 and all(len(e.pts) == 2 for e in oe), f"overview merge: {[(e.cls_id, len(e.pts)) for e in oe]}"
    assert abs(oe[0].pts[0][1] - 126.97) < 1e-9 and abs(oe[0].pts[-1][1] - 126.972) < 1e-9
    assert max(j.degree for j in oj) == 3

    # 철도 테스트: 트러스 철교(layer=1) + 지상 철도 + 평지 지하철 터널 포탈 + 직교 하부 도로 (노드 분리 및 클리어런스 확인)
    rail_raw = [
        (4.5, CLASS_TO_ID["rail"], FLAG_BRIDGE | FLAG_NO_SIDEWALK, 0, 1,
         [(37.5200, 126.9700, None), (37.5200, 126.9718, None)], 2),
        (4.5, CLASS_TO_ID["rail"], FLAG_NO_SIDEWALK, 0, 0,
         [(37.5200, 126.9718, None), (37.5200, 126.9736, None)], 0),
        (4.5, CLASS_TO_ID["rail"], FLAG_TUNNEL | FLAG_NO_SIDEWALK, 0, -1,
         [(37.5200, 126.9736, None), (37.5200, 126.9746, None)], 0),
        # 철교 아래를 지나는 도로 (교차해도 노드 병합되면 안 됨)
        (16.0, CLASS_TO_ID["primary"], 0, 4, 0,
         [(37.5190, 126.9709, None), (37.5210, 126.9709, None)], 0),
    ]
    _rj, rail_edges = _solve_global_3d_network(rail_raw, _FlatDem(), 37.52)  # type: ignore[arg-type]
    r_br = [e for e in rail_edges if e.cls_id == CLASS_TO_ID["rail"] and (e.flags & FLAG_BRIDGE) != 0]
    r_dep = [e for e in rail_edges if e.cls_id == CLASS_TO_ID["rail"] and (e.flags & FLAG_BAKED_DECK) != 0 and e.layer < 0]
    r_road = [e for e in rail_edges if e.cls_id == CLASS_TO_ID["primary"]]
    assert len(r_br) == 1 and (r_br[0].flags & FLAG_BAKED_DECK) != 0 and r_br[0].bridge_struct == 2
    assert r_dep and all(max(e.lifts) <= 4.8 + 1e-6 for e in r_dep), "expected a depressed rail tunnel approach"

    # 다리 → 바로 터널(강둑으로 들어가는 철도): 다리 끝이 뜨지 않고, 둑 속에 입구가 생겨야 함
    class _BankDem:
        def sample(self, lat: float, lon: float) -> float:
            x = (lon - 126.97) * 88300.0
            return 8.0 if x < 0 else min(18.0, 8.0 + x * 0.25)

    bk = lambda x: (37.52, 126.97 + x / 88300.0, None)
    for flat in (False, True):
        _bj, b_edges = _solve_global_3d_network([  # type: ignore[arg-type]
            (4.4, CLASS_TO_ID["subway"], FLAG_BRIDGE | FLAG_NO_SIDEWALK, 0, 1, [bk(-80), bk(0)], 0),
            (4.4, CLASS_TO_ID["subway"], FLAG_TUNNEL | FLAG_NO_SIDEWALK, 0, -1, [bk(0), bk(12)], 0),
            (4.4, CLASS_TO_ID["subway"], FLAG_TUNNEL | FLAG_NO_SIDEWALK, 0, -1, [bk(12), bk(700)], 0),
        ], _FlatDem() if flat else _BankDem(), 37.52)
        b_cut = [e for e in b_edges if e.layer < 0 and e.flags & FLAG_BAKED_DECK]
        b_deck = next(e for e in b_edges if e.flags & FLAG_BRIDGE)
        g0 = 20.0 if flat else 8.0
        assert b_cut, "bridge straight into a tunnel needs an open cut"
        assert abs(b_deck.pts[-1][2] - g0) < 2.5, f"bridge end must enter the bank, not float: {b_deck.pts[-1]}"
        assert abs(max(max(e.lifts) for e in b_cut) - 4.8) < 0.6, f"portal needs cover: {[e.lifts for e in b_cut]}"
        nodes = {n for e in b_cut for n in (e.u_node, e.v_node)}
        assert b_deck.v_node in nodes and any(e.flags & FLAG_TUNNEL and {e.u_node, e.v_node} & nodes for e in b_edges), "cut must join bridge and tunnel"
    # 이어지는 조각끼리 깊이가 같아야 함(입구를 터널 쪽으로 옮기면 진입로가 두 조각이 됨)
    r_end = defaultdict(list)
    for e in r_dep:
        r_end[e.u_node].append(e.lifts[0])
        r_end[e.v_node].append(e.lifts[-1])
    assert all(max(v) - min(v) < 0.05 for v in r_end.values()), f"rail approach depth step: {dict(r_end)}"
    assert max(max(e.lifts) for e in r_dep) > 4.7
    assert len(r_road) == 1 and (r_road[0].flags & FLAG_BAKED_DECK) == 0
    rail_nodes = {n for e in rail_edges if e.cls_id in RAIL_CLASS_IDS for n in (e.u_node, e.v_node)}
    road_nodes = {n for e in rail_edges if e.cls_id not in RAIL_CLASS_IDS for n in (e.u_node, e.v_node)}
    assert rail_nodes.isdisjoint(road_nodes), "rail and road nodes must stay disjoint"

    # 입구가 교차로에 붙은 지하차도: 진입로는 가로지르는 도로를 피해 터널 쪽으로 옮겨야 함
    x_raw = [
        (16.0, CLASS_TO_ID["primary"], FLAG_TUNNEL | FLAG_ONEWAY, 0, -1, [(37.5200, 126.9700, None), (37.5200, 126.9730, None)], 0),
        (16.0, CLASS_TO_ID["primary"], FLAG_ONEWAY, 0, 0, [(37.5200, 126.9680, None), (37.5200, 126.9700, None)], 0),
        (16.0, CLASS_TO_ID["primary"], 0, 0, 0, [(37.5190, 126.9700, None), (37.5200, 126.9700, None)], 0),
        (16.0, CLASS_TO_ID["primary"], 0, 0, 0, [(37.5200, 126.9700, None), (37.5210, 126.9700, None)], 0),
    ]
    _xj, x_edges = _solve_global_3d_network(x_raw, _FlatDem(), 37.52)  # type: ignore[arg-type]
    x_dep = [e for e in x_edges if e.layer < 0 and e.flags & FLAG_BAKED_DECK]
    x_lon = [p[1] for e in x_dep for p in e.pts]
    assert x_dep and (min(x_lon) - 126.9700) * 88300 > 8.0, f"ramp must clear the crossing road: {x_lon[:3]}"

    # 다리 상부 구조: 윤곽에만 적힌 형식(일본), 여러 조각으로 나뉜 쌍둥이 길, 아래를 가로지르는 길
    def _way(y_m: float, x0: float, x1: float, z: float, struct_id: int = 0, flags: int = FLAG_BRIDGE) -> RoadEdge:
        q = [(37.5 + y_m / 110574.0, 127.0 + x / 88300.0, z) for x in (x0, (x0 + x1) / 2, x1)]
        return RoadEdge(u_node=0, v_node=0, width_m=10.0, cls_id=0, flags=flags, lanes=2, layer=1, pts=q, bridge_struct=struct_id)
    ring = [(37.5 + y / 110574.0, 127.0 + x / 88300.0) for x, y in ((0, -15), (800, -15), (800, 15), (0, 15), (0, -15))]
    pylons = [("pylon", 37.5 + y / 110574.0, 127.0 + x / 88300.0, 120.0) for x in (150, 650) for y in (-10, 10)]
    water = lambda _la, _lo: 0.0                                                       # noqa: E731
    twin = [_way(y, x, x + 200, 30.0) for y in (-6, 6) for x in (0, 200, 400, 600)]
    under = RoadEdge(u_node=0, v_node=0, width_m=8.0, cls_id=2, flags=FLAG_BRIDGE, lanes=2, layer=1, pts=[(37.499, 127.0045, 4.0), (37.501, 127.0045, 4.0)])
    for kind in (3, 4):
        fr, n = bridge_frames.build([*twin, under], [(kind, ring, None)], pylons, water, 37.5, FLAG_TUNNEL, FLAG_BRIDGE)
        legs = [q for k, _, q in fr if k == bridge_frames.TOWER and len(q) == 3]
        assert n == {kind: 1} and len(legs) == 4, f"one bridge, two towers: {n} {len(legs)}"
        assert all(abs(q[-1][2] - 120.0) < 0.1 for q in legs), "mapped tower height"
        assert {round((q[0][1] - 127.0) * 88300.0 / 10) * 10 for q in legs} == {150, 650}, "mapped tower place"
        assert min(p[2] for k, _, q in fr if k == bridge_frames.MEMBER for p in q) > 29.0, "cables stay above the deck"
        free = [round((p[1] - 127.0) * 88300.0) for k, _, q in fr if k == bridge_frames.SPAN for p in q]
        assert min(free) < 160 and max(free) > 640, "no piers between the towers"
    tagged = [_way(y, x, x + 200, 30.0, 3) for y in (-6, 6) for x in (0, 200, 400, 600)]
    fr, n = bridge_frames.build(tagged, [], pylons, water, 37.5, FLAG_TUNNEL, FLAG_BRIDGE)
    assert n == {3: 1} and not any(e.bridge_struct for e in tagged), "tagged pieces make one bridge"
    short = bridge_frames.build([_way(0, 0, 40, 3.0)], [(1, [(37.5 + y / 110574.0, 127.0 + x / 88300.0) for x, y in ((0, -8), (40, -8), (40, 8), (0, 8), (0, -8))], None)], [], water, 37.5, FLAG_TUNNEL, FLAG_BRIDGE)
    assert not short[0], "a short low stone arch must not grow a steel arch on top"

    print("[self-test] ALL CHECKS PASSED")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="사전 계산된 3D 위상 도로망(RDN1 v3) PMTiles v3 빌더")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--pbf", type=Path, help="입력 OSM PBF 파일 (osmium 필요)")
    ap.add_argument("--mvt", type=Path, help="입력 MVT PMTiles 파일 (순수 Python 폴백)")
    ap.add_argument("--dem", type=Path, nargs="+", help="선택: Terrarium RGB PMTiles, 여럿이면 앞의 것이 먼저 (있으면 zDm/liftDm/bankQ 사전 계산)")
    ap.add_argument("--shore", type=Path, help="선택: 공식 물가 선(gsi_shore.py 결과). 있으면 콘크리트 물가를 여기서만 정함")
    ap.add_argument("--dem-zoom", type=int, help="DEM 샘플링 줌 레벨 (생략 시 maxZoom 사용)")
    ap.add_argument("--bbox", type=str, help="PBF 자르기 bbox: minLon,minLat,maxLon,maxLat")
    ap.add_argument("--out", type=Path, default=Path("dist/r2-geo"))
    ap.add_argument("--prefix", type=str, default="region")
    ap.add_argument("--layer-id", type=str, default="region-roads")
    ap.add_argument("--zoom", type=int, default=RDN1_DEFAULT_ZOOM)
    ap.add_argument("--priority", type=int, default=115)
    ap.add_argument("--rev", type=int, default=2, help="파일 이름의 판 번호. 같은 이름으로 다시 굽지 말고 올립니다(기기 · CDN 캐시).")
    args = ap.parse_args()

    if args.self_test:
        return run_self_test()
    if not args.pbf and not args.mvt:
        ap.error("--pbf, --mvt, 또는 --self-test를 지정하세요.")

    bbox_arg = tuple(float(x.strip()) for x in args.bbox.split(",")) if args.bbox else None
    if bbox_arg is not None and len(bbox_arg) != 4:
        ap.error("--bbox는 minLon,minLat,maxLon,maxLat 형식이어야 합니다.")

    dem_sampler: Optional[DemPmtilesSampler] = None
    try:
        if args.dem:
            dem_sampler = DemPmtilesSampler(args.dem[0], zoom=args.dem_zoom)
            for p in args.dem[1:]:
                dem_sampler.add(DemPmtilesSampler(p, zoom=dem_sampler.zoom))
            print(f"[rdn1] DEM 로드: {' '.join(map(str, args.dem))} (z{dem_sampler.zoom}, {len(dem_sampler._index):,}타일)")
        if args.pbf:
            shore = json.loads(gzip.decompress(args.shore.read_bytes()))["lines"] if args.shore else None
            tiles, bbox, src_t, n_edges, n_juncs = _extract_from_pbf(args.pbf, args.zoom, bbox_arg, dem_sampler, shore)  # type: ignore[arg-type]
        else:
            tiles, bbox, src_t, n_edges, n_juncs = _extract_from_mvt(args.mvt, args.zoom, dem_sampler)  # type: ignore[arg-type]
    finally:
        if dem_sampler is not None:
            dem_sampler.close()

    if not tiles:
        raise RuntimeError(f"도로망 데이터를 찾지 못했습니다 (z={args.zoom}, 입력 타일={src_t})")

    args.out.mkdir(parents=True, exist_ok=True)
    out_path = args.out / f"{args.prefix}_rdn1_z{args.zoom}_v{args.rev}.pmtiles"
    _write_rdn1_pmtiles(out_path, tiles, bbox, args.zoom, args.layer_id)
    demb.merge_manifest(
        args.out / "manifest.json",
        {
            "id": args.layer_id,
            "kind": "roads",
            "url": f"./{out_path.name}",
            "bbox": [round(v, 5) for v in bbox],
            "minZoom": min(z for z, _, _ in tiles),
            "maxZoom": args.zoom,
            "version": "v3",
            "priority": args.priority,
        },
    )
    print(
        f"[rdn1] 완료: z{args.zoom} → {len(tiles)}타일 "
        f"(교차/끝점={n_juncs:,}, 도로선={n_edges:,}) → {out_path} ({out_path.stat().st_size / 1024:.1f} KB)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
