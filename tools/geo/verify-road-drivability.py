#!/usr/bin/env python3
"""
verify-road-drivability.py

Audits an RDN1 (v1/v2/v3) PMTiles v3 archive for real-world drivability metrics:
  1. Coverage & composition by road class and vertical mode (ground / bakedDeck / tunnel)
  2. Stitched graph connectivity (connected components, largest component share, isolated fragments)
  3. Dangling elevated dead-ends (bakedDeck degree-1 endpoints with lift > 1.5m, interior vs border)
  4. Longitudinal slope distribution (p50/p95/p99/max grade %, >12% and >18% segments)
  5. Explicit RDN1 junction Z-step continuity (deck-to-ground, deck-to-deck, ground-to-ground)
  6. Crossing vertical clearance (deck-vs-deck and deck-vs-ground non-sharing crossings)
  7. Tunnel portal continuity (connected portals and Z-step at portals)
  8. Problem places with coordinates: sharp kinks, ground roads over open underpass pits, steep underpass ramps

Pure Python stdlib (no external packages required).
"""

from __future__ import annotations

import argparse
import gzip
import math
import os
import struct
import sys
from collections import Counter, defaultdict
from typing import Dict, List, Optional, Tuple

CLS_NAMES = [
    "motorway",
    "trunk",
    "primary",
    "secondary",
    "tertiary",
    "minor",
    "service",
    "rail",
    "subway",
    "light_rail",
    "monorail",
    "tram",
]

EF_BRIDGE = 1
EF_TUNNEL = 2
EF_RAMP = 4
EF_NO_SIDEWALK = 8
EF_ONEWAY = 16
EF_REV_ONEWAY = 32
EF_HAS_Z = 64
EF_BAKED_DECK = 128

EARTH_R = 6371000.0


def read_varint(buf: bytes, pos: int) -> Tuple[int, int]:
    val = 0
    shift = 0
    while True:
        b = buf[pos]
        pos += 1
        val |= (b & 0x7F) << shift
        if (b & 0x80) == 0:
            return val, pos
        shift += 7


def decompress_pmtiles(data: bytes, comp: int) -> bytes:
    if comp == 2 or (len(data) >= 2 and data[0] == 0x1F and data[1] == 0x8B):
        return gzip.decompress(data)
    return data


def parse_pmtiles_directory(raw: bytes) -> List[Tuple[int, int, int, int]]:
    """Returns list of (tile_id, offset, length, run_length)."""
    pos = 0
    n, pos = read_varint(raw, pos)
    tile_ids = [0] * n
    last_id = 0
    for i in range(n):
        delta, pos = read_varint(raw, pos)
        last_id += delta
        tile_ids[i] = last_id

    run_lengths = [0] * n
    for i in range(n):
        run_lengths[i], pos = read_varint(raw, pos)

    lengths = [0] * n
    for i in range(n):
        lengths[i], pos = read_varint(raw, pos)

    offsets = [0] * n
    for i in range(n):
        val, pos = read_varint(raw, pos)
        if val == 0 and i > 0:
            offsets[i] = offsets[i - 1] + lengths[i - 1]
        else:
            offsets[i] = val - 1

    return [(tile_ids[i], offsets[i], lengths[i], run_lengths[i]) for i in range(n)]


def iter_pmtiles_tiles(path: str):
    """Yields (tile_id, decompressed_bytes) for all unique tile payloads in a PMTiles v3 file."""
    with open(path, "rb") as f:
        header = f.read(127)
        if len(header) < 127 or header[:7] != b"PMTiles":
            raise ValueError(f"Not a PMTiles v3 archive: {path}")
        spec_ver = header[7]
        if spec_ver != 3:
            raise ValueError(f"Unsupported PMTiles spec version: {spec_ver}")

        (
            root_dir_off,
            root_dir_len,
            _meta_off,
            _meta_len,
            leaf_dirs_off,
            _leaf_dirs_len,
            tile_data_off,
            _tile_data_len,
        ) = struct.unpack_from("<QQQQQQQQ", header, 8)
        internal_comp = header[97]
        tile_comp = header[98]

        def load_dir(offset: int, length: int) -> List[Tuple[int, int, int, int]]:
            f.seek(offset)
            raw = decompress_pmtiles(f.read(length), internal_comp)
            return parse_pmtiles_directory(raw)

        stack = list(reversed(load_dir(root_dir_off, root_dir_len)))
        seen_payloads = set()

        while stack:
            tid, off, length, run_len = stack.pop()
            if run_len == 0:
                leaf_entries = load_dir(leaf_dirs_off + off, length)
                stack.extend(reversed(leaf_entries))
            else:
                key = (off, length)
                if key in seen_payloads:
                    continue
                seen_payloads.add(key)
                f.seek(tile_data_off + off)
                payload = decompress_pmtiles(f.read(length), tile_comp)
                yield tid, payload


class Edge:
    __slots__ = (
        "tile_id",
        "u_node",
        "v_node",
        "width_m",
        "cls_id",
        "bridge_struct",
        "ef",
        "lanes",
        "layer",
        "pts",  # list of (lat, lon, z_or_none, lift_m)
        "length_m",
    )

    def __init__(
        self,
        tile_id: int,
        u_node: int,
        v_node: int,
        width_m: float,
        cls_id: int,
        bridge_struct: int,
        ef: int,
        lanes: int,
        layer: int,
        pts: List[Tuple[float, float, Optional[float], float]],
        length_m: float,
    ):
        self.tile_id = tile_id
        self.u_node = u_node
        self.v_node = v_node
        self.width_m = width_m
        self.cls_id = cls_id
        self.bridge_struct = bridge_struct
        self.ef = ef
        self.lanes = lanes
        self.layer = layer
        self.pts = pts
        self.length_m = length_m

    @property
    def is_bridge(self) -> bool:
        return bool(self.ef & EF_BRIDGE)

    @property
    def is_tunnel(self) -> bool:
        return bool(self.ef & EF_TUNNEL)

    @property
    def is_ramp(self) -> bool:
        return bool(self.ef & EF_RAMP)

    @property
    def is_baked_deck(self) -> bool:
        return bool(self.ef & EF_BAKED_DECK)

    @property
    def mode(self) -> str:
        if self.is_tunnel:
            return "tunnel"
        if self.is_baked_deck:
            return "bakedDeck"
        if self.is_bridge:
            return "bridge(unbaked)"
        return "ground"


def decode_rdn1_tile(tile_id: int, raw: bytes):
    if len(raw) >= 2 and raw[0] == 0x1F and raw[1] == 0x8B:
        raw = gzip.decompress(raw)
    if len(raw) < 32 or raw[:4] != b"RDN1":
        return None

    magic, version, zoom, h_flags, tile_lat, tile_lon, edge_count, junc_count = (
        struct.unpack_from("<4sBBHddII", raw, 0)
    )
    if version not in (1, 2, 3):
        return None

    off = 32
    junctions = []
    for _ in range(junc_count):
        d_lat, d_lon, elev_dm, degree = struct.unpack_from("<ffhH", raw, off)
        off += 12
        junctions.append(
            (
                tile_lat + d_lat,
                tile_lon + d_lon,
                None if elev_dm == -32768 else elev_dm * 0.1,
                degree,
            )
        )

    cos_lat = math.cos(math.radians(tile_lat))
    m_per_lat = 111320.0
    m_per_lon = 111320.0 * cos_lat

    edges: List[Edge] = []
    v_stride = 10 if version == 1 else 12
    for _ in range(edge_count):
        u_node, v_node, width_dm, raw_cls, ef, lanes, layer, pt_count = (
            struct.unpack_from("<HHHBBBbH", raw, off)
        )
        off += 12
        cls_id = raw_cls & 0x0F
        bridge_struct = (raw_cls >> 4) & 0x0F

        pts: List[Tuple[float, float, Optional[float], float]] = []
        total_len = 0.0
        prev_lat = 0.0
        prev_lon = 0.0
        for pi in range(pt_count):
            if version == 1:
                d_lat, d_lon, z_dm = struct.unpack_from("<ffh", raw, off)
                lift_dm = 0
            else:
                d_lat, d_lon, z_dm, lift_dm, _bank_q = struct.unpack_from(
                    "<ffhBb", raw, off
                )
            off += v_stride
            lat = tile_lat + d_lat
            lon = tile_lon + d_lon
            z = None if z_dm == -32768 else z_dm * 0.1
            lift = lift_dm * 0.1
            if pi > 0:
                dx = (lon - prev_lon) * m_per_lon
                dy = (lat - prev_lat) * m_per_lat
                total_len += math.hypot(dx, dy)
            prev_lat = lat
            prev_lon = lon
            pts.append((lat, lon, z, lift))

        if len(pts) >= 2:
            edges.append(
                Edge(
                    tile_id=tile_id,
                    u_node=u_node,
                    v_node=v_node,
                    width_m=width_dm * 0.1,
                    cls_id=cls_id,
                    bridge_struct=bridge_struct,
                    ef=ef,
                    lanes=lanes,
                    layer=layer,
                    pts=pts,
                    length_m=total_len,
                )
            )

    return {
        "version": version,
        "zoom": zoom,
        "h_flags": h_flags,
        "tile_lat": tile_lat,
        "tile_lon": tile_lon,
        "junctions": junctions,
        "edges": edges,
    }


def edge_dedup_key(e: Edge) -> Tuple:
    p0 = (round(e.pts[0][0], 5), round(e.pts[0][1], 5))
    pm = (round(e.pts[len(e.pts) // 2][0], 5), round(e.pts[len(e.pts) // 2][1], 5))
    p1 = (round(e.pts[-1][0], 5), round(e.pts[-1][1], 5))
    ends = (p0, pm, p1) if p0 <= p1 else (p1, pm, p0)
    return (ends, e.cls_id, e.is_tunnel, e.is_baked_deck, len(e.pts))


def percentile(sorted_vals: List[float], p: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, max(0, int(round((p / 100.0) * (len(sorted_vals) - 1)))))
    return sorted_vals[idx]


def seg_intersect_2d(
    ax: float, ay: float, bx: float, by: float, cx: float, cy: float, dx: float, dy: float
) -> Optional[Tuple[float, float]]:
    """Returns (t, u) in (0, 1) if segments AB and CD strictly intersect."""
    rx, ry = bx - ax, by - ay
    sx, sy = dx - cx, dy - cy
    denom = rx * sy - ry * sx
    if abs(denom) < 1e-9:
        return None
    qpx, qpy = cx - ax, cy - ay
    t = (qpx * sy - qpy * sx) / denom
    u = (qpx * ry - qpy * rx) / denom
    if 0.0 < t < 1.0 and 0.0 < u < 1.0:
        return t, u
    return None


KINK_DEG = 50.0
PIT_DEEP_M = 1.0
PIT_OVERLAP_M = 1.0
PIT_GRADE = 0.18         # 굽기 한도 16 % + 높이 눈금(0.1 m)이 6 m 조각에서 내는 오차
LANE_END_M = 3.0         # 갈림점에서 이보다 떨어져 시작하는 선은 나중에 붙는 합류 차로 — 먼 갈림점이 아니라 바로 옆 노면과 견줌


def problem_places(edges: List[Edge]) -> Dict[str, List[Tuple[float, float, float, str]]]:
    """눈으로 봐야 할 곳: 이름 → [(정도, lat, lon, 도로 종류)] 심한 순. 새 지역을 구운 뒤 이 목록만 확인하면 됩니다."""
    if not edges:
        return {}
    lat0, lon0 = edges[0].pts[0][0], edges[0].pts[0][1]
    kx, ky = 111320.0 * math.cos(math.radians(lat0)), 111320.0
    xy = lambda q: ((q[1] - lon0) * kx, (q[0] - lat0) * ky)
    name = lambda e: CLS_NAMES[e.cls_id] if e.cls_id < len(CLS_NAMES) else str(e.cls_id)
    out: Dict[str, List[Tuple[float, float, float, str]]] = {"kink": [], "pit_overlap": [], "pit_steep": []}
    CELL = 40.0
    grid: Dict[Tuple[int, int], List[Tuple[float, float, float, float, float]]] = defaultdict(list)
    pits = []
    for e in edges:
        p = [xy(q) for q in e.pts]
        if e.is_baked_deck and e.layer < 0 and not e.is_tunnel:
            pits.append((e, p))
        elif not e.is_tunnel and not e.is_baked_deck and e.layer >= 0:
            for a, b in zip(p, p[1:]):
                l = math.dist(a, b)
                if l < 0.1:
                    continue
                vx, vy = (b[0] - a[0]) / l, (b[1] - a[1]) / l
                m = max(1, math.ceil(l / 3.0))
                for k in range(m + 1):
                    x, y = a[0] + (b[0] - a[0]) * k / m, a[1] + (b[1] - a[1]) * k / m
                    grid[(math.floor(x / CELL), math.floor(y / CELL))].append((x, y, e.width_m, vx, vy))
        if e.is_ramp or e.ef & (EF_ONEWAY | EF_REV_ONEWAY):
            worst = (0.0, 0)
            for i in range(1, len(p) - 1):
                l1, l2 = math.dist(p[i - 1], p[i]), math.dist(p[i], p[i + 1])
                if l1 < 0.3 or l2 < 0.3:
                    continue
                c = ((p[i][0] - p[i - 1][0]) * (p[i + 1][0] - p[i][0]) + (p[i][1] - p[i - 1][1]) * (p[i + 1][1] - p[i][1])) / (l1 * l2)
                worst = max(worst, (math.degrees(math.acos(max(-1.0, min(1.0, c)))), i))
            if worst[0] > KINK_DEG:
                out["kink"].append((worst[0], e.pts[worst[1]][0], e.pts[worst[1]][1], name(e)))
    for e, p in pits:
        over, steep = (0.0, 0), (0.0, 0)
        for i, (x, y) in enumerate(p):
            if i:
                l = math.dist(p[i - 1], p[i])
                if l > 3.0 and e.pts[i][2] is not None and e.pts[i - 1][2] is not None:      # 땅에서 내려간 깊이가 아니라 노면의 경사
                    steep = max(steep, (abs(e.pts[i][2] - e.pts[i - 1][2]) / l, i))
            if e.pts[i][3] < PIT_DEEP_M:
                continue
            pa, pb = p[max(0, i - 1)], p[min(len(p) - 1, i + 1)]
            pl = math.dist(pa, pb) or 1.0
            ux, uy = (pb[0] - pa[0]) / pl, (pb[1] - pa[1]) / pl
            cx, cy = math.floor(x / CELL), math.floor(y / CELL)
            for a in (-1, 0, 1):
                for b in (-1, 0, 1):
                    for gx, gy, gw, vx, vy in grid.get((cx + a, cy + b), ()):
                        # 길 끝은 폭만큼 앞으로 튀어나오지 않으므로 가로 · 세로를 따로 잼
                        cs, sn = abs(ux * vx + uy * vy), abs(ux * vy - uy * vx)
                        if abs((gx - x) * ux + (gy - y) * uy) <= (3.2 if sn < 0.5 else gw * 0.5 * sn - 1.0):
                            over = max(over, (e.width_m * 0.5 + gw * 0.5 * cs - abs((gx - x) * uy - (gy - y) * ux), i))
        for key, (v, i), lim in (("pit_overlap", over, PIT_OVERLAP_M), ("pit_steep", steep, PIT_GRADE)):
            if v > lim:
                out[key].append((v, e.pts[i][0], e.pts[i][1], name(e)))
    for v in out.values():
        v.sort(reverse=True)
    out["_pits"] = [(float(len(pits)), 0.0, 0.0, "")]
    return out


def at_node(tile, nid: int, p) -> bool:
    if nid >= len(tile["junctions"]):
        return True
    j = tile["junctions"][nid]
    return math.hypot((p[0] - j[0]) * 111320.0, (p[1] - j[1]) * 111320.0 * math.cos(math.radians(j[0]))) <= LANE_END_M


def lane_end_steps(tile) -> List[Tuple[float, float, float]]:
    """갈림점에서 떨어져 시작하는 합류 차로 끝과 바로 옆 노면의 높이 차 [(m, lat, lon)]. 옆에 노면이 없으면 뺌."""
    ky, kx = 111320.0, 111320.0 * math.cos(math.radians(tile["tile_lat"]))
    xy = lambda q: (q[1] * kx, q[0] * ky)
    es = [e for e in tile["edges"] if not e.is_tunnel]
    far = [(i, k) for i, e in enumerate(es) for nid, k in ((e.u_node, 0), (e.v_node, -1))
           if nid != 0xFFFF and nid < len(tile["junctions"]) and math.dist(xy(e.pts[k]), xy(tile["junctions"][nid])) > LANE_END_M]
    grid: Dict[Tuple[int, int], List[Tuple[int, int]]] = defaultdict(list)
    for i, e in enumerate(es if far else ()):
        for k in range(1, len(e.pts)):
            (ax, ay), (bx, by) = xy(e.pts[k - 1]), xy(e.pts[k])
            for cx in range(math.floor((min(ax, bx) - 12) / 30), math.floor((max(ax, bx) + 12) / 30) + 1):
                for cy in range(math.floor((min(ay, by) - 12) / 30), math.floor((max(ay, by) + 12) / 30) + 1):
                    grid[(cx, cy)].append((i, k))
    out = []
    for i, at in far:
        x, y = xy(es[i].pts[at])
        z, best = es[i].pts[at][2], None
        for j, k in grid.get((math.floor(x / 30), math.floor(y / 30)), ()):
            a, b = es[j].pts[k - 1], es[j].pts[k]
            (ax, ay), (bx, by) = xy(a), xy(b)
            l2 = (bx - ax) ** 2 + (by - ay) ** 2
            if j == i or l2 < 1e-6 or z is None or a[2] is None or b[2] is None:
                continue
            t = ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / l2
            if -0.02 <= t <= 1.02 and abs((x - ax) * (by - ay) - (y - ay) * (bx - ax)) / math.sqrt(l2) <= (es[i].width_m + es[j].width_m) * 0.5 + 0.6:
                dz = abs(a[2] * (1 - t) + b[2] * t - z)
                best = dz if best is None else min(best, dz)
        if best is not None:
            out.append((best, es[i].pts[at][0], es[i].pts[at][1]))
    return out


def main():
    parser = argparse.ArgumentParser(description="Audit RDN1 PMTiles road drivability.")
    parser.add_argument("pmtiles", help="Path to RDN1 .pmtiles file")
    parser.add_argument("--list", type=int, default=3, help="Problem places to print per kind")
    parser.add_argument("--json", dest="json_out", help="Optional path to write JSON summary")
    args = parser.parse_args()

    if not os.path.exists(args.pmtiles):
        print(f"ERROR: file not found: {args.pmtiles}", file=sys.stderr)
        sys.exit(1)

    tile_count = 0
    raw_edge_count = 0
    versions = Counter()
    unique_edges: List[Edge] = []
    seen_keys = set()

    # Track explicit tile-level RDN1 junction Z-steps before deduplication
    junc_z_steps: Dict[str, List[float]] = {
        "deck-to-ground": [],
        "deck-to-deck": [],
        "ground-to-ground": [],
        "tunnel-to-open": [],
    }

    with open(args.pmtiles, "rb") as f:
        max_zoom = f.read(102)[101]
    lane_ends: Dict[Tuple[float, float], float] = {}
    for tid, payload in iter_pmtiles_tiles(args.pmtiles):
        tile = decode_rdn1_tile(tid, payload)
        if tile is None or tile["zoom"] < max_zoom:      # 먼 거리용으로 성기게 줄인 타일은 높이 검사 대상이 아님
            continue
        for dz, la, lo in lane_end_steps(tile):
            lane_ends[(round(la, 6), round(lo, 6))] = dz
        tile_count += 1
        versions[tile["version"]] += 1
        raw_edge_count += len(tile["edges"])

        # Explicit junction Z-step check within tile
        junc_incidents: Dict[int, List[Tuple[Edge, Optional[float]]]] = defaultdict(list)
        for e in tile["edges"]:
            if e.u_node != 0xFFFF:
                junc_incidents[e.u_node].append((e, e.pts[0][2] if at_node(tile, e.u_node, e.pts[0]) else None))
            if e.v_node != 0xFFFF:
                junc_incidents[e.v_node].append((e, e.pts[-1][2] if at_node(tile, e.v_node, e.pts[-1]) else None))

            k = edge_dedup_key(e)
            if k not in seen_keys:
                seen_keys.add(k)
                unique_edges.append(e)

        for jid, inc in junc_incidents.items():
            if len(inc) < 2:
                continue
            for i in range(len(inc)):
                ea, za = inc[i]
                if za is None:
                    continue
                for j in range(i + 1, len(inc)):
                    eb, zb = inc[j]
                    if zb is None:
                        continue
                    dz = abs(za - zb)
                    ta, tb = ea.is_tunnel, eb.is_tunnel
                    da, db = ea.is_baked_deck, eb.is_baked_deck
                    if ta != tb:
                        junc_z_steps["tunnel-to-open"].append(dz)
                    elif ta and tb:
                        pass
                    elif da and db:
                        junc_z_steps["deck-to-deck"].append(dz)
                    elif da != db:
                        junc_z_steps["deck-to-ground"].append(dz)
                    else:
                        junc_z_steps["ground-to-ground"].append(dz)

    if not unique_edges:
        print("ERROR: No RDN1 edges decoded.", file=sys.stderr)
        sys.exit(1)

    # Global coordinate frame (meters relative to centroid)
    all_lats = [e.pts[0][0] for e in unique_edges] + [e.pts[-1][0] for e in unique_edges]
    all_lons = [e.pts[0][1] for e in unique_edges] + [e.pts[-1][1] for e in unique_edges]
    min_lat, max_lat = min(all_lats), max(all_lats)
    min_lon, max_lon = min(all_lons), max(all_lons)
    ref_lat = 0.5 * (min_lat + max_lat)
    ref_lon = 0.5 * (min_lon + max_lon)
    m_per_lat = 111320.0
    m_per_lon = 111320.0 * math.cos(math.radians(ref_lat))

    def to_xy(lat: float, lon: float) -> Tuple[float, float]:
        return ((lon - ref_lon) * m_per_lon, (lat - ref_lat) * m_per_lat)

    min_x, min_y = to_xy(min_lat, min_lon)
    max_x, max_y = to_xy(max_lat, max_lon)

    # 1. Composition
    cls_counts = Counter()
    cls_km = defaultdict(float)
    mode_counts = Counter()
    mode_km = defaultdict(float)
    edges_with_z = 0
    edges_with_lift = 0
    total_km = 0.0

    for e in unique_edges:
        cname = CLS_NAMES[e.cls_id] if 0 <= e.cls_id < len(CLS_NAMES) else f"cls_{e.cls_id}"
        km = e.length_m / 1000.0
        total_km += km
        cls_counts[cname] += 1
        cls_km[cname] += km
        mode_counts[e.mode] += 1
        mode_km[e.mode] += km
        if any(p[2] is not None for p in e.pts):
            edges_with_z += 1
        if any(p[3] > 0.05 for p in e.pts):
            edges_with_lift += 1

    # 2. Stitched graph connectivity (spatial snap within 2.5m, separating grade-separated crossings by Z if both valid and |dz| > 3.5m)
    SNAP_R = 2.5
    CELL = 2.5
    grid: Dict[Tuple[int, int], List[int]] = defaultdict(list)
    node_coords: List[Tuple[float, float, Optional[float]]] = []  # (x, y, z)
    edge_nodes: List[Tuple[int, int]] = []

    def get_or_create_node(x: float, y: float, z: Optional[float]) -> int:
        cx, cy = int(math.floor(x / CELL)), int(math.floor(y / CELL))
        best_id = -1
        best_d2 = SNAP_R * SNAP_R
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for nid in grid.get((cx + dx, cy + dy), ()):
                    nx, ny, nz = node_coords[nid]
                    d2 = (x - nx) ** 2 + (y - ny) ** 2
                    if d2 <= best_d2:
                        if z is not None and nz is not None and abs(z - nz) > 3.5:
                            continue
                        best_d2 = d2
                        best_id = nid
        if best_id >= 0:
            return best_id
        nid = len(node_coords)
        node_coords.append((x, y, z))
        grid[(cx, cy)].append(nid)
        return nid

    adj: Dict[int, List[int]] = defaultdict(list)
    node_edges: Dict[int, List[int]] = defaultdict(list)
    for ei, e in enumerate(unique_edges):
        x0, y0 = to_xy(e.pts[0][0], e.pts[0][1])
        x1, y1 = to_xy(e.pts[-1][0], e.pts[-1][1])
        u = get_or_create_node(x0, y0, e.pts[0][2])
        v = get_or_create_node(x1, y1, e.pts[-1][2])
        edge_nodes.append((u, v))
        adj[u].append(v)
        adj[v].append(u)
        node_edges[u].append(ei)
        node_edges[v].append(ei)

    # Connected components (BFS)
    visited = [False] * len(node_coords)
    comp_stats = []  # (edge_count, km, node_count, arterial_edges)
    for nid in range(len(node_coords)):
        if visited[nid]:
            continue
        q = [nid]
        visited[nid] = True
        c_nodes = 0
        c_edge_set = set()
        while q:
            cur = q.pop()
            c_nodes += 1
            for ei in node_edges[cur]:
                c_edge_set.add(ei)
            for nxt in adj[cur]:
                if not visited[nxt]:
                    visited[nxt] = True
                    q.append(nxt)
        c_km = sum(unique_edges[ei].length_m for ei in c_edge_set) / 1000.0
        c_art = sum(1 for ei in c_edge_set if unique_edges[ei].cls_id <= 4)
        comp_stats.append((len(c_edge_set), c_km, c_nodes, c_art))

    comp_stats.sort(key=lambda t: t[1], reverse=True)
    largest_edges, largest_km, largest_nodes, _ = comp_stats[0]
    small_comps = [c for c in comp_stats[1:] if c[0] < 5 or c[1] < 0.2]
    isolated_arterial_edges = sum(c[3] for c in comp_stats[1:])

    # 3. Dangling elevated dead-ends
    BORDER_MARGIN = 500.0
    dangling_interior = []
    dangling_border = []
    for ei, e in enumerate(unique_edges):
        if not e.is_baked_deck:
            continue
        u, v = edge_nodes[ei]
        for end_idx, nid in ((0, u), (-1, v)):
            if len(node_edges[nid]) == 1:
                lat, lon, z, lift = e.pts[end_idx]
                if lift > 1.5:
                    x, y = to_xy(lat, lon)
                    near_border = (
                        x - min_x < BORDER_MARGIN
                        or max_x - x < BORDER_MARGIN
                        or y - min_y < BORDER_MARGIN
                        or max_y - y < BORDER_MARGIN
                    )
                    rec = (lat, lon, lift, e.cls_id, e.length_m)
                    if near_border:
                        dangling_border.append(rec)
                    else:
                        dangling_interior.append(rec)

    # 4. Longitudinal slopes (segments >= 5.0m to avoid 0.1m zDm quantization noise)
    grades_by_mode: Dict[str, List[float]] = defaultdict(list)
    for e in unique_edges:
        m = e.mode
        pts = e.pts
        for i in range(len(pts) - 1):
            z0, z1 = pts[i][2], pts[i + 1][2]
            if z0 is None or z1 is None:
                continue
            x0, y0 = to_xy(pts[i][0], pts[i][1])
            x1, y1 = to_xy(pts[i + 1][0], pts[i + 1][1])
            d = math.hypot(x1 - x0, y1 - y0)
            if d >= 5.0:
                grades_by_mode[m].append(abs(z1 - z0) / d * 100.0)

    # 5. Crossing vertical clearance (spatial hash 50m)
    X_CELL = 50.0
    deck_segs = []  # (ei, ax, ay, az, bx, by, bz)
    ground_segs = []
    deck_grid: Dict[Tuple[int, int], List[int]] = defaultdict(list)
    ground_grid: Dict[Tuple[int, int], List[int]] = defaultdict(list)

    def add_seg_to_grid(seg_list, seg_grid, ei, ax, ay, az, bx, by, bz):
        sid = len(seg_list)
        seg_list.append((ei, ax, ay, az, bx, by, bz))
        x0 = int(math.floor(min(ax, bx) / X_CELL))
        x1 = int(math.floor(max(ax, bx) / X_CELL))
        y0 = int(math.floor(min(ay, by) / X_CELL))
        y1 = int(math.floor(max(ay, by) / X_CELL))
        for cx in range(x0, x1 + 1):
            for cy in range(y0, y1 + 1):
                seg_grid[(cx, cy)].append(sid)

    for ei, e in enumerate(unique_edges):
        if e.is_tunnel:
            continue
        is_dk = e.is_baked_deck
        pts = e.pts
        for i in range(len(pts) - 1):
            z0, z1 = pts[i][2], pts[i + 1][2]
            if z0 is None or z1 is None:
                continue
            ax, ay = to_xy(pts[i][0], pts[i][1])
            bx, by = to_xy(pts[i + 1][0], pts[i + 1][1])
            if is_dk:
                add_seg_to_grid(deck_segs, deck_grid, ei, ax, ay, z0, bx, by, z1)
            else:
                add_seg_to_grid(ground_segs, ground_grid, ei, ax, ay, z0, bx, by, z1)

    def edges_share_node(ei1: int, ei2: int) -> bool:
        u1, v1 = edge_nodes[ei1]
        u2, v2 = edge_nodes[ei2]
        return u1 == u2 or u1 == v2 or v1 == u2 or v1 == v2

    def merging(ax, ay, bx, by, cx, cy, dx, dy) -> bool:
        """20도 안쪽으로 스치는 짝 — 합류 · 분기에서 같은 노면을 나눠 쓰는 차로라 입체교차가 아님"""
        l = math.hypot(bx - ax, by - ay) * math.hypot(dx - cx, dy - cy)
        return l < 1e-6 or abs((bx - ax) * (dx - cx) + (by - ay) * (dy - cy)) / l > 0.94

    deck_deck_clearances: List[float] = []
    seen_dd = set()
    for cell, sids in deck_grid.items():
        if len(sids) < 2:
            continue
        for i in range(len(sids)):
            s1 = sids[i]
            ei1, ax, ay, az, bx, by, bz = deck_segs[s1]
            for j in range(i + 1, len(sids)):
                s2 = sids[j]
                ei2, cx, cy, cz, dx, dy, dz = deck_segs[s2]
                if ei1 == ei2 or edges_share_node(ei1, ei2):
                    continue
                pair = (s1, s2) if s1 < s2 else (s2, s1)
                if pair in seen_dd:
                    continue
                hit = seg_intersect_2d(ax, ay, bx, by, cx, cy, dx, dy)
                if hit is None or merging(ax, ay, bx, by, cx, cy, dx, dy):
                    continue
                seen_dd.add(pair)
                t, u = hit
                ix = ax + t * (bx - ax)
                iy = ay + t * (by - ay)
                # Ignore crossings within 5m of either edge's endpoints (merge/fork aprons)
                e1, e2 = unique_edges[ei1], unique_edges[ei2]
                p1a, p1b = to_xy(e1.pts[0][0], e1.pts[0][1]), to_xy(e1.pts[-1][0], e1.pts[-1][1])
                p2a, p2b = to_xy(e2.pts[0][0], e2.pts[0][1]), to_xy(e2.pts[-1][0], e2.pts[-1][1])
                if (
                    math.hypot(ix - p1a[0], iy - p1a[1]) < 5.0
                    or math.hypot(ix - p1b[0], iy - p1b[1]) < 5.0
                    or math.hypot(ix - p2a[0], iy - p2a[1]) < 5.0
                    or math.hypot(ix - p2b[0], iy - p2b[1]) < 5.0
                ):
                    continue
                za = az + t * (bz - az)
                zb = cz + u * (dz - cz)
                deck_deck_clearances.append(abs(za - zb))

    deck_ground_clearances: List[float] = []
    seen_dg = set()
    for cell, d_sids in deck_grid.items():
        g_sids = ground_grid.get(cell)
        if not g_sids:
            continue
        for s1 in d_sids:
            ei1, ax, ay, az, bx, by, bz = deck_segs[s1]
            for s2 in g_sids:
                ei2, cx, cy, cz, dx, dy, dz = ground_segs[s2]
                if edges_share_node(ei1, ei2):
                    continue
                pair = (s1, s2)
                if pair in seen_dg:
                    continue
                hit = seg_intersect_2d(ax, ay, bx, by, cx, cy, dx, dy)
                if hit is None or merging(ax, ay, bx, by, cx, cy, dx, dy):
                    continue
                seen_dg.add(pair)
                t, u = hit
                ix = ax + t * (bx - ax)
                iy = ay + t * (by - ay)
                e1 = unique_edges[ei1]
                p1a, p1b = to_xy(e1.pts[0][0], e1.pts[0][1]), to_xy(e1.pts[-1][0], e1.pts[-1][1])
                if (
                    math.hypot(ix - p1a[0], iy - p1a[1]) < 5.0
                    or math.hypot(ix - p1b[0], iy - p1b[1]) < 5.0
                ):
                    continue
                za = az + t * (bz - az)
                zb = cz + u * (dz - cz)
                deck_ground_clearances.append(za - zb)

    # 6. Tunnel portal continuity
    tunnel_edges = [ei for ei, e in enumerate(unique_edges) if e.is_tunnel]
    tunnel_edge_set = set(tunnel_edges)
    # Group contiguous tunnel chains via shared nodes
    t_visited = set()
    tunnel_chains_both = 0
    tunnel_chains_one = 0
    tunnel_chains_zero = 0
    for ei in tunnel_edges:
        if ei in t_visited:
            continue
        stack = [ei]
        t_visited.add(ei)
        chain_nodes = Counter()
        while stack:
            cur = stack.pop()
            u, v = edge_nodes[cur]
            chain_nodes[u] += 1
            chain_nodes[v] += 1
            for nid in (u, v):
                for nei in node_edges[nid]:
                    if nei in tunnel_edge_set and nei not in t_visited:
                        t_visited.add(nei)
                        stack.append(nei)
        # Portal nodes are nodes in chain with tunnel-degree == 1
        portals = [nid for nid, deg in chain_nodes.items() if deg == 1]
        connected = 0
        for nid in portals:
            if any(not unique_edges[nei].is_tunnel for nei in node_edges[nid]):
                connected += 1
        if len(portals) >= 2 and connected >= 2:
            tunnel_chains_both += 1
        elif connected == 1:
            tunnel_chains_one += 1
        else:
            tunnel_chains_zero += 1

    # Print report
    print(f"=== RDN1 Road Drivability Audit: {os.path.basename(args.pmtiles)} ===")
    print(
        f"Tiles: {tile_count} (versions: {dict(versions)}) | Raw edges: {raw_edge_count:,} | "
        f"Unique edges: {len(unique_edges):,} | Total length: {total_km:,.1f} km"
    )
    print(
        f"Z-baked edges: {edges_with_z:,}/{len(unique_edges):,} ({100.0*edges_with_z/len(unique_edges):.1f}%) | "
        f"Elevated lift>0 edges: {edges_with_lift:,}"
    )

    print("\n[1] Composition by Class")
    for cname in CLS_NAMES:
        if cls_counts[cname]:
            print(f"  {cname:10s}: {cls_counts[cname]:6,d} edges | {cls_km[cname]:7.1f} km")

    print("\n[2] Composition by Vertical Mode")
    for m in ("ground", "bakedDeck", "tunnel", "bridge(unbaked)"):
        if mode_counts[m]:
            print(f"  {m:15s}: {mode_counts[m]:6,d} edges | {mode_km[m]:7.1f} km")

    print("\n[3] Stitched Graph Connectivity (2.5m XY snap, 3.5m Z separation)")
    print(f"  Total nodes: {len(node_coords):,} | Connected components: {len(comp_stats):,}")
    print(
        f"  Largest component: {largest_edges:,} edges ({100.0*largest_edges/len(unique_edges):.2f}%), "
        f"{largest_km:,.1f} km ({100.0*largest_km/total_km:.2f}%)"
    )
    print(
        f"  Isolated small fragments (<5 edges or <200m): {len(small_comps):,} | "
        f"Isolated arterial edges (motorway..tertiary): {isolated_arterial_edges:,}"
    )

    print("\n[4] Dangling Elevated Dead-Ends (bakedDeck degree=1, lift>1.5m)")
    print(
        f"  Interior dangling: {len(dangling_interior):,} | "
        f"Border-clipped (<500m from bbox edge): {len(dangling_border):,}"
    )
    if dangling_interior:
        sample = sorted(dangling_interior, key=lambda r: r[2], reverse=True)[:5]
        for lat, lon, lift, cid, elen in sample:
            cname = CLS_NAMES[cid] if cid < len(CLS_NAMES) else str(cid)
            print(f"    sample: ({lat:.5f}, {lon:.5f}) lift={lift:.1f}m cls={cname} len={elen:.0f}m")

    print("\n[5] Longitudinal Slope (segments >= 5.0m)")
    for m in ("ground", "bakedDeck", "tunnel"):
        vals = sorted(grades_by_mode.get(m, []))
        if not vals:
            continue
        gt12 = sum(1 for v in vals if v > 12.0)
        gt18 = sum(1 for v in vals if v > 18.0)
        print(
            f"  {m:10s}: n={len(vals):7,d} | p50={percentile(vals,50):.2f}% | "
            f"p95={percentile(vals,95):.2f}% | p99={percentile(vals,99):.2f}% | "
            f"max={vals[-1]:.2f}% | >12%: {gt12:,} ({100.0*gt12/len(vals):.2f}%) | >18%: {gt18:,}"
        )

    print("\n[6] Explicit RDN1 Junction Z-Step Continuity")
    for k in ("deck-to-ground", "deck-to-deck", "ground-to-ground", "tunnel-to-open"):
        vals = sorted(junc_z_steps[k])
        if not vals:
            print(f"  {k:16s}: n=0")
            continue
        gt05 = sum(1 for v in vals if v > 0.5)
        gt15 = sum(1 for v in vals if v > 1.5)
        print(
            f"  {k:16s}: n={len(vals):6,d} | p99={percentile(vals,99):.2f}m | "
            f"max={vals[-1]:.2f}m | >0.5m: {gt05:,} | >1.5m: {gt15:,}"
        )

    ends = sorted(((v, *k) for k, v in lane_ends.items()), reverse=True)
    print(f"  merge-lane ends : n={len(ends):6,d} | >0.3m vs adjacent surface: {sum(1 for v in ends if v[0] > 0.3):,}")
    for v, la, lo in [r for r in ends if r[0] > 0.3][: args.list]:
        print(f"    {la:.5f},{lo:.5f}  {v:.1f} m")

    print("\n[7] Crossing Vertical Clearance (non-sharing edges, >5m from endpoints)")
    dd = sorted(deck_deck_clearances)
    if dd:
        lt3 = sum(1 for v in dd if v < 3.0)
        lt45 = sum(1 for v in dd if v < 4.5)
        print(
            f"  deck-vs-deck  : n={len(dd):5,d} | min={dd[0]:.2f}m | p05={percentile(dd,5):.2f}m | "
            f"p50={percentile(dd,50):.2f}m | <3.0m: {lt3:,} | <4.5m: {lt45:,}"
        )
    else:
        print("  deck-vs-deck  : n=0")

    dg = sorted(deck_ground_clearances)
    if dg:
        lt3 = sum(1 for v in dg if v < 3.0)
        lt45 = sum(1 for v in dg if v < 4.5)
        neg = sum(1 for v in dg if v < 0.0)
        print(
            f"  deck-vs-ground: n={len(dg):5,d} | min={dg[0]:.2f}m | p05={percentile(dg,5):.2f}m | "
            f"p50={percentile(dg,50):.2f}m | <0m: {neg:,} | <3.0m: {lt3:,} | <4.5m: {lt45:,}"
        )
    else:
        print("  deck-vs-ground: n=0")

    print("\n[8] Tunnel Portal Continuity")
    total_chains = tunnel_chains_both + tunnel_chains_one + tunnel_chains_zero
    print(
        f"  Tunnel edges: {len(tunnel_edges):,} | Tunnel chains: {total_chains:,} | "
        f"Both portals connected: {tunnel_chains_both:,} | "
        f"One portal connected: {tunnel_chains_one:,} | Isolated: {tunnel_chains_zero:,}"
    )

    # 개요(z11 · z9) 타일은 같은 길의 간단한 사본이라 뺌
    top = max(e.tile_id for e in unique_edges)
    z = 0
    while (4 ** (z + 1) - 1) // 3 <= top:
        z += 1
    places = problem_places([e for e in unique_edges if e.tile_id >= (4 ** z - 1) // 3])
    n_pits = int(places.pop("_pits")[0][0]) if places else 0
    label = {"kink": f"sharp kinks > {KINK_DEG:.0f} deg", "pit_overlap": f"ground road over open pit > {PIT_OVERLAP_M:.0f} m (of {n_pits:,})", "pit_steep": f"underpass ramp > {PIT_GRADE * 100:.0f} %"}
    print(f"\n[9] Problem Places (z{z} only, worst first)")
    for key, rows in places.items():
        print(f"  {label[key]}: {len(rows):,}")
        for v, la, lo, c in rows[: args.list]:
            print(f"    {la:.5f},{lo:.5f}  {v * 100 if key == 'pit_steep' else v:.1f}  {c}")


if __name__ == "__main__":
    main()
