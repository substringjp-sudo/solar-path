#!/usr/bin/env python3
"""
build-road-network-pmtiles.py — 사전 계산된 3D 위상 도로망(RDN1 v2) PMTiles v3 빌더

목적:
  복잡한 입체교차로·고가 합류로·진출입 램프의 고도(zM), 지면 대비 띄움(liftM),
  곡선부 편경사/뱅크각(bankDeg), 3D 상판 여부(FLAG_BAKED_DECK)를 타일 분할 전에
  전체 글로벌 그래프에서 한 번에 풀어 바이너리 타일로 굽습니다.
  앱 런타임은 타일을 받아 복잡한 휴리스틱 추론 없이 그대로 3D 상판/리본 메시만 그립니다.

지원 입력:
  1) --pbf <path.osm.pbf> [--bbox ...]: osmium으로 전체 권역 도로망 추출 → 글로벌 3D 솔버 → z13 타일 분할
  2) --mvt <path_mvt_v2.pmtiles>: 기존 MVT PMTiles에서 순수 Python으로 추출 (osmium 불필요)
  3) --dem <path_dem.pmtiles>: 선택. 있으면 지형 고도 샘플링 + 글로벌 경사/층수/램프/뱅크각 풀이

RDN1 v2 바이너리 규격 (Little-Endian, 타일별 gzip):
  Header (32B): <4sBBHddII
    magic=b"RDN1", version=2, zoom, flags(bit0=hasZ, bit1=globalBaked), tileLat(f64), tileLon(f64),
    edgeCount(u32), junctionCount(u32)
  Junctions (junctionCount * 12B): <ffhH
    dLat(f32), dLon(f32), elevDm(i16, -32768=없음), degree(u16)
  Edges (edgeCount * (12B + ptCount * 12B)):
    Edge (12B): <HHHBBBbH
      uNode(u16, 0xFFFF=없음), vNode(u16, 0xFFFF=없음), widthDm(u16),
      clsId(u8), flags(u8), lanes(u8), layer(i8), ptCount(u16)
    Vertices v2 (ptCount * 12B): <ffhBb
      dLat(f32), dLon(f32), zDm(i16, -32768=없음), liftDm(u8, 0.1m, 0..25.5m), bankQ(i8, 0.25deg)
    (v1 호환: ptCount * 10B: <ffh)

flags 비트:
  1: bridge, 2: tunnel, 4: ramp, 8: noSidewalk, 16: oneway, 32: reverseOneway, 64: hasZ, 128: bakedDeck
"""

from __future__ import annotations

import argparse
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
from collections import OrderedDict, defaultdict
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

RDN1_MAGIC = b"RDN1"
RDN1_VERSION = 2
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

NO_NODE = 0xFFFF
NO_ELEV_DM = -32768

HFLAG_HAS_Z = 1
HFLAG_GLOBAL_BAKED = 2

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
}
ID_TO_CLASS = {v: k for k, v in CLASS_TO_ID.items()}
VIADUCT_CLASS_IDS = {0, 1, 2, 3, 4}  # motorway..tertiary

ROAD_WIDTH_M = {
    "motorway": 24.0,
    "trunk": 20.0,
    "primary": 16.0,
    "secondary": 12.0,
    "tertiary": 10.0,
    "minor": 7.0,
    "service": 5.0,
}

ROAD_MAX_GRADE = {
    0: 0.06,  # motorway
    1: 0.08,  # trunk
    2: 0.10,  # primary
    3: 0.12,  # secondary
    4: 0.14,  # tertiary
    5: 0.18,  # minor
    6: 0.22,  # service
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

LAYER_STEP_M = 5.5
MIN_VIADUCT_WIDTH_M = 6.0
MIN_RAMP_WIDTH_M = 3.5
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


def _compute_banks_deg(
    pts: Sequence[Tuple[float, float, Optional[float]]],
    lifts: Sequence[float],
    m_lat: float,
    m_lon: float,
) -> List[float]:
    n = len(pts)
    if n < 3:
        return [0.0] * n
    raw = [0.0] * n
    for k in range(1, n - 1):
        ax = (pts[k][1] - pts[k - 1][1]) * m_lon
        az = -(pts[k][0] - pts[k - 1][0]) * m_lat
        bx = (pts[k + 1][1] - pts[k][1]) * m_lon
        bz = -(pts[k + 1][0] - pts[k][0]) * m_lat
        la = math.hypot(ax, az)
        lb = math.hypot(bx, bz)
        if la < 1.0 or lb < 1.0:
            continue
        cross = (ax * bz - az * bx) / (la * lb)
        dot = max(-1.0, min(1.0, (ax * bx + az * bz) / (la * lb)))
        ang = math.atan2(cross, dot)  # signed turn angle (rad)
        kappa = ang / (0.5 * (la + lb))  # 1/m
        # 곡률에 비례한 편경사(최대 ±5.5°): 반경 60m → ~3°, 반경 35m → ~5.2°
        raw[k] = max(-MAX_BANK_DEG, min(MAX_BANK_DEG, kappa * 180.0))
    # 3점 이동 평균으로 부드럽게 하고, 지면 접속부(lift < 1.5m)에서는 0°로 자연 감쇠
    out = [0.0] * n
    for k in range(n):
        lo = max(0, k - 1)
        hi = min(n - 1, k + 1)
        avg = sum(raw[lo : hi + 1]) / (hi - lo + 1)
        taper = max(0.0, min(1.0, lifts[k] / 1.5)) if k < len(lifts) else 0.0
        out[k] = avg * taper
    return out


def encode_rdn1_tile(
    z: int,
    tx: int,
    ty: int,
    junctions: Sequence[RoadJunction],
    edges: Sequence[RoadEdge],
    has_z: bool = False,
    global_baked: bool = False,
) -> bytes:
    tile_lon, tile_lat = _tile_center_lonlat(z, tx, ty)
    h_flags = (HFLAG_HAS_Z if has_z else 0) | (HFLAG_GLOBAL_BAKED if global_baked else 0)
    valid_edges = [e for e in edges if 2 <= len(e.pts) <= 65535]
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
        buf.extend(struct.pack(
            EDGE_FMT,
            e.u_node if 0 <= e.u_node < NO_NODE else NO_NODE,
            e.v_node if 0 <= e.v_node < NO_NODE else NO_NODE,
            _clamp_u16_dm(e.width_m),
            e.cls_id,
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
    return gzip.compress(bytes(buf), compresslevel=9, mtime=0)


def decode_rdn1_tile(gz_bytes: bytes) -> Dict[str, object]:
    raw = gzip.decompress(gz_bytes) if gz_bytes[:2] == b"\x1f\x8b" else gz_bytes
    magic, ver, z, h_flags, t_lat, t_lon, e_cnt, j_cnt = struct.unpack_from(HEADER_FMT, raw, 0)
    assert magic == RDN1_MAGIC and ver in (1, 2), f"bad RDN1 header: {magic!r} v{ver}"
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
        un, vn, w_dm, cid, ef, lanes, layer, p_cnt = struct.unpack_from(EDGE_FMT, raw, off)
        off += EDGE_SIZE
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
        ))
    assert off == len(raw), f"size mismatch: parsed={off} actual={len(raw)}"
    return {
        "version": ver,
        "zoom": z,
        "has_z": (h_flags & HFLAG_HAS_Z) != 0,
        "global_baked": (h_flags & HFLAG_GLOBAL_BAKED) != 0,
        "tile_lat": t_lat,
        "tile_lon": t_lon,
        "junctions": juncs,
        "edges": edges,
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
        root_off, root_len, _md_off, _md_len, leaf_off, _leaf_len, self._data_off, _data_len = struct.unpack_from("<8Q", hdr, 8)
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

        self._tile_size = 256
        from PIL import Image  # noqa: PLC0415
        import numpy as np  # noqa: PLC0415
        self._Image = Image
        self._np = np

    def close(self) -> None:
        self._fp.close()

    def _load_tile(self, tx: int, ty: int):
        key = (tx, ty)
        hit = self._cache.get(key)
        if hit is not None:
            self._cache.move_to_end(key)
            return hit
        ent = self._index.get(key)
        if ent is None:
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
    is_elev = is_bridge or layer >= 1
    if not is_elev:
        return False
    fits_width = (is_ramp or cls_id in VIADUCT_CLASS_IDS) and (
        width_m >= MIN_RAMP_WIDTH_M if is_ramp else width_m >= MIN_VIADUCT_WIDTH_M
    )
    return is_bridge or fits_width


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


def _solve_global_3d_network(
    raw_edges: List[Tuple[float, int, int, int, int, List[Tuple[float, float, Optional[float]]]]],
    dem_sampler: Optional[DemPmtilesSampler],
    ref_lat: float,
    passes: int = 100,
) -> Tuple[List[RoadJunction], List[RoadEdge]]:
    """
    타일 분할 전 전체 권역 도로망을 하나의 위상 그래프로 묶어
    고가 본선 + 접속 합류/분기 램프의 3D 고도(zM)·띄움(liftM)·뱅크각(bankDeg)을 일괄 풀이합니다.
    """
    m_lat = 110574.0
    m_lon = 111320.0 * max(0.1, math.cos(math.radians(ref_lat)))
    bucket_deg = 0.000018  # ~2m

    # 1) 공간+layer 기반 초기 노드 생성 (u_idx, v_idx는 전역 int, 65535 제한 없음)
    key_to_nid: Dict[Tuple[int, int, int], int] = {}
    juncs: List[RoadJunction] = []
    # 같은 2m 평면 버킷에 속하는 노드 목록 (고가 시·종점 접속 램프 매칭용)
    pos_to_nids: Dict[Tuple[int, int], List[int]] = defaultdict(list)

    def get_node(lat: float, lon: float, layer_key: int) -> int:
        bx = int(round(lat / bucket_deg))
        by = int(round(lon / bucket_deg))
        k = (bx, by, layer_key)
        nid = key_to_nid.get(k)
        if nid is None:
            nid = len(juncs)
            key_to_nid[k] = nid
            juncs.append(RoadJunction(lat=lat, lon=lon, degree=0))
            pos_to_nids[(bx, by)].append(nid)
        return nid

    edges: List[RoadEdge] = []
    core_elev: List[bool] = []
    for width_m, cls_id, flags, lanes, layer, pts in raw_edges:
        if len(pts) < 2:
            continue
        is_core = _is_core_elevated_deck(width_m, cls_id, flags, layer)
        eff_layer = max(1, min(3, layer)) if is_core else (0 if (flags & FLAG_TUNNEL) == 0 else -1)
        un = get_node(pts[0][0], pts[0][1], eff_layer)
        vn = get_node(pts[-1][0], pts[-1][1], eff_layer)
        edges.append(RoadEdge(
            u_node=un,
            v_node=vn,
            width_m=width_m,
            cls_id=cls_id,
            flags=flags,
            lanes=lanes,
            layer=layer,
            pts=pts,
        ))
        core_elev.append(is_core)

    # 2) 고가 시·종점(교대)에서 방향이 이어지는 지상 접속 램프/연결도로를 같은 노드로 병합
    # (직교 통과하는 하부도로는 방향 내적 <= 0.35 이므로 분리 유지)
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

    for (_bx, _by), nids in pos_to_nids.items():
        if len(nids) < 2:
            continue
        elev_nids = [n for n in nids if any(core_elev[ei] for ei, _ in nid_to_edges[n])]
        gnd_nids = [n for n in nids if all(not core_elev[ei] and (edges[ei].flags & FLAG_TUNNEL) == 0 for ei, _ in nid_to_edges[n])]
        if not elev_nids or not gnd_nids:
            continue
        for en in elev_nids:
            e_dirs = [_unit_dir_end(edges[ei].pts, at_s, m_lat, m_lon) for ei, at_s in nid_to_edges[en] if core_elev[ei]]
            for gn in gnd_nids:
                g_dirs = [_unit_dir_end(edges[ei].pts, at_s, m_lat, m_lon) for ei, at_s in nid_to_edges[gn]]
                # 한 쌍이라도 방향이 이어지면(합류/연장) 같은 접속 노드로 묶음
                aligned = any(
                    abs(d1[0] * d2[0] + d1[1] * d2[1]) > 0.35
                    for d1 in e_dirs for d2 in g_dirs
                )
                if aligned:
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

    for ei, e in enumerate(edges):
        if baked_deck[ei]:
            e.flags |= FLAG_BAKED_DECK
            # 3D 상판은 12m 간격으로 리샘플링해 부드러운 종단 곡선과 뱅크각을 확보
            e.pts = _resample_pts_ll(e.pts, DECK_RESAMPLE_M, m_lat, m_lon)

    if dem_sampler is None:
        return juncs, edges

    # 4) 전역 DEM 샘플링 + 고가/램프/지상 노드 분류
    base_ground: List[Optional[float]] = [dem_sampler.sample(j.lat, j.lon) for j in juncs]
    sampled_cnt = sum(1 for v in base_ground if v is not None and math.isfinite(v))
    if sampled_cnt == 0:
        return juncs, edges

    j_core_layer = [0] * len(juncs)
    j_has_ground_nonramp = [False] * len(juncs)
    j_has_baked_ramp = [False] * len(juncs)
    for ei, e in enumerate(edges):
        if (e.flags & FLAG_TUNNEL) != 0:
            continue
        if core_elev[ei]:
            ly = max(1, min(3, e.layer))
            if ly > j_core_layer[e.u_node]:
                j_core_layer[e.u_node] = ly
            if ly > j_core_layer[e.v_node]:
                j_core_layer[e.v_node] = ly
        elif baked_deck[ei]:
            j_has_baked_ramp[e.u_node] = True
            j_has_baked_ramp[e.v_node] = True
        else:
            j_has_ground_nonramp[e.u_node] = True
            j_has_ground_nonramp[e.v_node] = True

    # 노드별 초기 고도, 고정 여부(지상 접속부), 최소 여유고 설정
    z = [v if (v is not None and math.isfinite(v)) else 0.0 for v in base_ground]
    valid_z = [v is not None and math.isfinite(v) for v in base_ground]
    min_z = list(z)
    pinned_ground = [False] * len(juncs)
    lifted = [False] * len(juncs)

    for i in range(len(juncs)):
        if not valid_z[i]:
            continue
        if j_core_layer[i] > 0 and not j_has_ground_nonramp[i]:
            # 순수 고가 내부/분기점 및 고가-램프 접합점: 층수만큼 확실히 띄움
            lift = j_core_layer[i] * LAYER_STEP_M
            z[i] = base_ground[i] + lift  # type: ignore[operator]
            min_z[i] = base_ground[i] + max(4.2, lift - 1.0)  # type: ignore[operator]
            lifted[i] = True
        elif j_has_baked_ramp[i] and not j_has_ground_nonramp[i]:
            # 두 램프 사이의 중간 분기점: 완화 과정에서 이웃 높이에 맞춰 부드럽게 떠 있도록 자유화
            z[i] = base_ground[i] + 2.5  # type: ignore[operator]
            min_z[i] = base_ground[i]  # type: ignore[operator]
            lifted[i] = True
        elif j_has_ground_nonramp[i] and (j_core_layer[i] > 0 or j_has_baked_ramp[i]):
            # 지상 일반도로와 만나는 교대/램프 시·종점: 지면 고도에 고정
            pinned_ground[i] = True

    # 인접 리스트 (경사 제약)
    adj: List[List[Tuple[int, float, bool]]] = [[] for _ in range(len(juncs))]
    for ei, e in enumerate(edges):
        if (e.flags & FLAG_TUNNEL) != 0:
            continue
        u, v = e.u_node, e.v_node
        if u == v or not valid_z[u] or not valid_z[v]:
            continue
        length = _edge_length_m(e.pts, m_lat, m_lon)
        max_g = 0.12 if (e.flags & FLAG_RAMP) != 0 else ROAD_MAX_GRADE.get(e.cls_id, 0.14)
        max_rise = max(0.15, length * max_g)
        is_dk = baked_deck[ei]
        adj[u].append((v, max_rise, is_dk))
        adj[v].append((u, max_rise, is_dk))

    # 5) 전역 경사 제약 + 고가·교량·램프 노드 라플라시안 스무딩 (200 패스)
    # 순수 고가 내부 노드(예: 한강 교량 중간 교각 노드)도 최소 여유고(min_z) 이상을 유지하면서
    # 양쪽 강변/접속부 높이를 따라 직선·완만하게 수렴하므로 별도 수계 판정 없이도 다리가 평탄하게 걸립니다.
    smooth_nodes = [
        i for i in range(len(juncs))
        if valid_z[i] and not pinned_ground[i] and (j_core_layer[i] > 0 or j_has_baked_ramp[i])
    ]
    for _ in range(max(passes, 200)):
        worst = 0.0
        for i in smooth_nodes:
            nbs = adj[i]
            if not nbs:
                continue
            dk_vals = [z[nb] for nb, _mr, is_dk in nbs if is_dk]
            if len(dk_vals) >= 2:
                avg = sum(dk_vals) / len(dk_vals)
                nz = max(min_z[i], z[i] * 0.35 + avg * 0.65)
                if abs(nz - z[i]) > worst:
                    worst = abs(nz - z[i])
                z[i] = nz
        for i, nbs in enumerate(adj):
            if not nbs:
                continue
            for nb, max_rise, _is_dk in nbs:
                if nb <= i:
                    continue
                d = z[i] - z[nb]
                over = abs(d) - max_rise
                if over > 0.0:
                    worst = max(worst, over)
                    if pinned_ground[i] and not pinned_ground[nb]:
                        z[nb] = max(min_z[nb], z[nb] + (over if d > 0 else -over))
                    elif pinned_ground[nb] and not pinned_ground[i]:
                        z[i] = max(min_z[i], z[i] - (over if d > 0 else -over))
                    elif not pinned_ground[i] and not pinned_ground[nb]:
                        m = 0.5 * over if d > 0 else -0.5 * over
                        z[i] = max(min_z[i], z[i] - m)
                        z[nb] = max(min_z[nb], z[nb] + m)
        if worst < 0.03:
            break

    for i, j in enumerate(juncs):
        if valid_z[i]:
            j.elev_m = z[i]

    # 6) 엣지 정점별 zM · liftM · bankDeg 확정
    for ei, e in enumerate(edges):
        zu = juncs[e.u_node].elev_m if valid_z[e.u_node] else None
        zv = juncs[e.v_node].elev_m if valid_z[e.v_node] else None
        if zu is None or zv is None or len(e.pts) < 2:
            continue
        n = len(e.pts)
        # 누적 호장 비율 t (0..1)
        cum = [0.0] * n
        for k in range(1, n):
            cum[k] = cum[k - 1] + math.hypot(
                (e.pts[k][0] - e.pts[k - 1][0]) * m_lat,
                (e.pts[k][1] - e.pts[k - 1][1]) * m_lon,
            )
        total_len = cum[-1] if cum[-1] > 1e-3 else 1.0

        u_lift = lifted[e.u_node]
        v_lift = lifted[e.v_node]
        # 양 끝이 모두 지상 접속부인 단경간 교량: 중앙 지면 대비 부족한 여유고만큼만 아치를 더합니다.
        # (한강처럼 양쪽 둑이 이미 강 수면보다 높으면 needed_arch=0 → 평탄한 다리 유지,
        #  평지 도로 위 육교/고가는 needed_arch=5.5m → 부드러운 아치형 통과고 확보)
        arch_lift = 0.0
        if core_elev[ei] and not (u_lift or v_lift):
            mid_pt = e.pts[n // 2]
            gz_mid = dem_sampler.sample(mid_pt[0], mid_pt[1])
            if gz_mid is None or not math.isfinite(gz_mid):
                gz_mid = 0.5 * ((base_ground[e.u_node] or 0.0) + (base_ground[e.v_node] or 0.0))
            base_mid = 0.5 * (zu + zv)
            arch_lift = max(0.0, (gz_mid + max(1, min(3, e.layer)) * LAYER_STEP_M) - base_mid)
        # 한쪽은 지상, 한쪽은 고가인 램프는 S-커브(3t² - 2t³)로 진입·진출 경사를 부드럽게
        use_scurve = baked_deck[ei] and (u_lift != v_lift)

        out_pts: List[Tuple[float, float, Optional[float]]] = []
        lifts: List[float] = []
        for k, (lat, lon, _old_z) in enumerate(e.pts):
            t = cum[k] / total_len
            st = (t * t * (3.0 - 2.0 * t)) if use_scurve else t
            arch = math.sin(math.pi * t) * arch_lift if arch_lift > 0.0 else 0.0
            zk = zu + (zv - zu) * st + arch
            if baked_deck[ei]:
                gz = dem_sampler.sample(lat, lon)
                if gz is None or not math.isfinite(gz):
                    gz = (base_ground[e.u_node] or 0.0) * (1.0 - t) + (base_ground[e.v_node] or 0.0) * t
                # 상판이 지형 아래로 파묻히지 않도록 최소 지면 높이 보장
                if zk < gz:
                    zk = gz
                lm = max(0.0, min(25.5, zk - gz))
            else:
                lm = 0.0
            out_pts.append((lat, lon, zk))
            lifts.append(lm)

        e.pts = out_pts
        e.lifts = lifts
        e.banks_deg = _compute_banks_deg(out_pts, lifts, m_lat, m_lon) if baked_deck[ei] else [0.0] * n

    return juncs, edges


def _split_global_to_tiles(
    juncs: List[RoadJunction],
    edges: List[RoadEdge],
    zoom: int,
    has_z: bool,
) -> Tuple[Dict[Tuple[int, int, int], bytes], Tuple[float, float, float, float], int, int, int]:
    """
    글로벌 풀이된 엣지를 중점(midpoint) 기준 z13 타일에 정확히 1회씩 배치합니다.
    타일 경계 절단이나 중복 드로우 없이 연속 3D 기하가 그대로 유지됩니다.
    """
    tile_edges: Dict[Tuple[int, int], List[RoadEdge]] = defaultdict(list)
    for e in edges:
        if len(e.pts) < 2:
            continue
        mid = e.pts[len(e.pts) // 2]
        tx, ty = _lonlat_to_tile(mid[1], mid[0], zoom)
        tile_edges[(tx, ty)].append(e)

    out_tiles: Dict[Tuple[int, int, int], bytes] = {}
    min_lon = min_lat = float("inf")
    max_lon = max_lat = float("-inf")
    total_edges = total_juncs = 0

    for (tx, ty), elist in tile_edges.items():
        # 이 타일에 속한 엣지들이 참조하는 로컬 교차점 테이블 구성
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
            ))
        w, s, e_lon, n = demb.tile_bbox_lonlat(zoom, tx, ty)
        min_lon = min(min_lon, w); max_lon = max(max_lon, e_lon)
        min_lat = min(min_lat, s); max_lat = max(max_lat, n)
        total_edges += len(local_edges)
        total_juncs += len(local_juncs)
        out_tiles[(zoom, tx, ty)] = encode_rdn1_tile(
            zoom, tx, ty, local_juncs, local_edges, has_z=has_z, global_baked=True,
        )

    return out_tiles, (min_lon, min_lat, max_lon, max_lat), len(tile_edges), total_edges, total_juncs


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
        zoom,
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
            br = str(props.get("brunnel") or "")
            is_ramp = props.get("ramp") in (1, "1", True)
            raw_w = _parse_float(props.get("width")) or ROAD_WIDTH_M.get(cls, 7.0)
            if is_ramp:
                raw_w = min(raw_w, 8.5 if cls == "motorway" else 8.0 if cls == "trunk" else 7.5)
            lanes = int(round(_parse_float(props.get("lanes")) or 0))
            layer = max(-5, min(5, int(round(_parse_float(props.get("layer")) or 0))))
            oneway_v = _parse_float(props.get("oneway")) or 0
            flags = 0
            if br == "bridge" and layer >= 0:
                flags |= FLAG_BRIDGE
            elif br == "tunnel" or layer < 0:
                flags |= FLAG_TUNNEL
            if is_ramp:
                flags |= FLAG_RAMP
            if cls in ("motorway", "trunk") or is_ramp:
                flags |= FLAG_NO_SIDEWALK
            if oneway_v == 1:
                flags |= FLAG_ONEWAY
            elif oneway_v == -1:
                flags |= FLAG_REV_ONEWAY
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
    has_z = dem_sampler is not None and any(j.elev_m is not None for j in juncs)
    return _split_global_to_tiles(juncs, edges, zoom, has_z)


def _extract_from_pbf(
    pbf_path: Path,
    zoom: int,
    bbox: Optional[Tuple[float, float, float, float]],
    dem_sampler: Optional[DemPmtilesSampler] = None,
) -> Tuple[Dict[Tuple[int, int, int], bytes], Tuple[float, float, float, float], int, int, int]:
    os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "")
    osmium = shutil.which("osmium")
    if not osmium:
        raise RuntimeError("PBF 직접 추출에는 osmium-tool이 필요합니다 (`brew install osmium-tool`). 또는 --mvt 모드를 쓰세요.")

    raw_edges: List[Tuple[float, int, int, int, int, List[Tuple[float, float, Optional[float]]]]] = []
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
        subprocess.run([osmium, "tags-filter", "--overwrite", str(src), "w/highway", "-o", str(filtered)], check=True)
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
                if geom.get("type") != "LineString":
                    continue
                tags = feat.get("properties") or {}
                hw = str(tags.get("highway") or "").strip().lower()
                if hw not in HW_CLASS_MAP or str(tags.get("area") or "").lower() == "yes":
                    continue
                cls = HW_CLASS_MAP[hw]
                cls_id = CLASS_TO_ID[cls]
                is_ramp = hw.endswith("_link")
                br = str(tags.get("bridge") or "").strip().lower()
                tn = str(tags.get("tunnel") or "").strip().lower()
                cv = str(tags.get("covered") or "").strip().lower()
                loc = str(tags.get("location") or "").strip().lower()
                layer = max(-5, min(5, int(round(_parse_float(tags.get("layer")) or 0))))
                flags = 0
                if br in ("yes", "true", "1", "viaduct", "cantilever", "trestle") and layer >= 0:
                    flags |= FLAG_BRIDGE
                elif (
                    tn in ("yes", "true", "1", "building_passage", "avalanche_protector")
                    or cv in ("yes", "true", "1")
                    or loc == "underground"
                    or layer < 0
                ):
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
                lanes = int(round(_parse_float(tags.get("lanes")) or 0))
                lanes = max(0, min(16, lanes))
                raw_w = _parse_float(tags.get("width")) or (lanes * 3.25 + 1.0 if lanes >= 2 else ROAD_WIDTH_M.get(cls, 7.0))
                if is_ramp:
                    raw_w = min(raw_w, 8.5 if cls == "motorway" else 8.0 if cls == "trunk" else 7.5)

                coords = geom.get("coordinates") or []
                if len(coords) < 2:
                    continue
                pts = [(float(c[1]), float(c[0]), None) for c in coords if len(c) >= 2]
                if len(pts) < 2:
                    continue
                lat_sum += pts[0][0]
                lat_cnt += 1
                raw_edges.append((raw_w, cls_id, flags, lanes, layer, pts))

    if not raw_edges:
        return {}, (0.0, 0.0, 0.0, 0.0), 0, 0, 0

    ref_lat = lat_sum / max(1, lat_cnt)
    print(f"[rdn1] 글로벌 3D 그래프 풀이 시작: {len(raw_edges):,}개 도로 선분...")
    juncs, edges = _solve_global_3d_network(raw_edges, dem_sampler, ref_lat)
    baked_cnt = sum(1 for e in edges if (e.flags & FLAG_BAKED_DECK) != 0)
    ramp_baked_cnt = sum(1 for e in edges if (e.flags & FLAG_BAKED_DECK) != 0 and (e.flags & FLAG_RAMP) != 0)
    print(f"[rdn1] 글로벌 풀이 완료: 교차점={len(juncs):,}, 3D 상판={baked_cnt:,} (이 중 램프={ramp_baked_cnt:,})")
    has_z = dem_sampler is not None and any(j.elev_m is not None for j in juncs)
    return _split_global_to_tiles(juncs, edges, zoom, has_z)


def run_self_test() -> int:
    class _FlatDem:
        def sample(self, lat: float, lon: float) -> float:
            return 20.0

    # 고가(layer=1) + 이에 접속하는 곡선 합류 램프(layer=0) + 지상 도로
    raw_edges = [
        # 고가 본선 (동쪽으로 100m, layer=1)
        (16.0, CLASS_TO_ID["trunk"], FLAG_BRIDGE | FLAG_ONEWAY | FLAG_NO_SIDEWALK, 4, 1,
         [(37.5200, 126.9700, None), (37.5200, 126.9711, None)]),
        # 고가 끝점(126.9711)에서 이어지는 곡선 하강 램프 (layer=0, bridge 없음!)
        (7.5, CLASS_TO_ID["trunk"], FLAG_RAMP | FLAG_ONEWAY | FLAG_NO_SIDEWALK, 2, 0,
         [(37.5200, 126.9711, None), (37.5201, 126.9717, None), (37.5205, 126.9722, None), (37.5210, 126.9724, None)]),
        # 램프 끝점이 합류하는 지상 간선도로
        (16.0, CLASS_TO_ID["primary"], FLAG_ONEWAY, 4, 0,
         [(37.5210, 126.9724, None), (37.5220, 126.9724, None)]),
    ]
    juncs, edges = _solve_global_3d_network(raw_edges, _FlatDem(), 37.52)  # type: ignore[arg-type]
    assert (edges[0].flags & FLAG_BAKED_DECK) != 0, "viaduct should be baked deck"
    assert (edges[1].flags & FLAG_BAKED_DECK) != 0, "connected approach ramp should be promoted to baked deck"
    assert (edges[2].flags & FLAG_BAKED_DECK) == 0, "ground arterial should stay ground"
    # 램프 시작점(고가 접속)은 ~25.5m, 끝점(지상 접속)은 ~20.0m
    assert edges[1].pts[0][2] is not None and edges[1].pts[0][2] > 24.0, f"ramp top too low: {edges[1].pts[0]}"
    assert edges[1].pts[-1][2] is not None and abs(edges[1].pts[-1][2] - 20.0) < 0.2, f"ramp bot not ground: {edges[1].pts[-1]}"
    assert edges[1].lifts is not None and edges[1].lifts[0] > 4.0 and edges[1].lifts[-1] < 0.2
    assert edges[1].banks_deg is not None and any(abs(b) > 0.2 for b in edges[1].banks_deg), f"expected curve bank: {edges[1].banks_deg}"

    gz = encode_rdn1_tile(13, 6985, 3173, juncs, edges, has_z=True, global_baked=True)
    dec = decode_rdn1_tile(gz)
    assert dec["version"] == 2 and dec["has_z"] is True and dec["global_baked"] is True
    e1 = dec["edges"][1]  # type: ignore[index]
    assert (e1.flags & FLAG_BAKED_DECK) != 0
    assert e1.lifts is not None and len(e1.lifts) == len(e1.pts)
    assert e1.banks_deg is not None and len(e1.banks_deg) == len(e1.pts)

    with tempfile.TemporaryDirectory(prefix="rdn1_test_") as tmp:
        p = Path(tmp) / "test_rdn1_v2.pmtiles"
        _write_rdn1_pmtiles(p, {(13, 6985, 3173): gz}, (126.9, 37.5, 127.0, 37.6), 13, "test-roads")
        assert p.exists() and p.stat().st_size > 127
        print(f"[self-test] RDN1 v2 tile raw={dec['raw_bytes']}B gz={dec['gz_bytes']}B pmtiles={p.stat().st_size}B")
    print("[self-test] ALL CHECKS PASSED")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="사전 계산된 3D 위상 도로망(RDN1 v2) PMTiles v3 빌더")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--pbf", type=Path, help="입력 OSM PBF 파일 (osmium 필요)")
    ap.add_argument("--mvt", type=Path, help="입력 MVT PMTiles 파일 (순수 Python 폴백)")
    ap.add_argument("--dem", type=Path, help="선택: Terrarium RGB PMTiles (있으면 zDm/liftDm/bankQ 사전 계산)")
    ap.add_argument("--dem-zoom", type=int, help="DEM 샘플링 줌 레벨 (생략 시 maxZoom 사용)")
    ap.add_argument("--bbox", type=str, help="PBF 자르기 bbox: minLon,minLat,maxLon,maxLat")
    ap.add_argument("--out", type=Path, default=Path("dist/r2-geo"))
    ap.add_argument("--prefix", type=str, default="region")
    ap.add_argument("--layer-id", type=str, default="region-roads")
    ap.add_argument("--zoom", type=int, default=RDN1_DEFAULT_ZOOM)
    ap.add_argument("--priority", type=int, default=115)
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
            dem_sampler = DemPmtilesSampler(args.dem, zoom=args.dem_zoom)
            print(f"[rdn1] DEM 로드: {args.dem} (z{dem_sampler.zoom}, {len(dem_sampler._index):,}타일)")
        if args.pbf:
            tiles, bbox, src_t, n_edges, n_juncs = _extract_from_pbf(args.pbf, args.zoom, bbox_arg, dem_sampler)  # type: ignore[arg-type]
        else:
            tiles, bbox, src_t, n_edges, n_juncs = _extract_from_mvt(args.mvt, args.zoom, dem_sampler)  # type: ignore[arg-type]
    finally:
        if dem_sampler is not None:
            dem_sampler.close()

    if not tiles:
        raise RuntimeError(f"도로망 데이터를 찾지 못했습니다 (z={args.zoom}, 입력 타일={src_t})")

    args.out.mkdir(parents=True, exist_ok=True)
    out_path = args.out / f"{args.prefix}_rdn1_z{args.zoom}_v1.pmtiles"
    _write_rdn1_pmtiles(out_path, tiles, bbox, args.zoom, args.layer_id)
    demb.merge_manifest(
        args.out / "manifest.json",
        {
            "id": args.layer_id,
            "kind": "roads",
            "url": f"./{out_path.name}",
            "bbox": [round(v, 5) for v in bbox],
            "minZoom": args.zoom,
            "maxZoom": args.zoom,
            "version": "v2",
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
