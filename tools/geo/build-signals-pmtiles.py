#!/usr/bin/env python3
"""
build-signals-pmtiles.py — 교차로 신호등 후보 노드(SIG1) PMTiles v3 사전 베이킹 빌더

목적:
  기존 loadTrafficSignals()가 런타임에 z=13 MVT transportation 타일을 다시 받아
  protobuf 디코딩·교차점 탐색·walkDir 축 계산을 수행하던 비용을 없애기 위해,
  3지 이상 간선도로 평면 교차점과 진입로 축 벡터(arm)를 z=13 SIG1 바이너리 타일로 미리 굽습니다.
  기기에서는 이미 메모리에 있는 mask.pave(연석 SDF)·수면·건물 발자국으로 최종 연석 정렬만 수행합니다.

SIG1 v1 바이너리 규격 (Little-Endian):
  Header (32B): <4sBBHddII
    magic=b"SIG1", version=1, zoom, flags=0, tileLat(f64), tileLon(f64), nodeCount(u32), reserved=0
  For each node:
    Node (12B): <ffHBB
      dLat(f32), dLon(f32), maxWidthDm(u16), armCount(u8), reserved=0
    Arms (armCount * 4B): <bbH
      dx(i8, -127..127), dz(i8, -127..127), widthDm(u16)

사용 예:
  python3 tools/geo/build-signals-pmtiles.py --self-test
  python3 tools/geo/build-signals-pmtiles.py \
      --mvt dist/r2-geo/kr_jeju_mvt_v2.pmtiles \
      --out dist/r2-geo --prefix kr_jeju --layer-id kr-jeju-signals
"""

from __future__ import annotations

import argparse
import gzip
import importlib.util
import math
import struct
import sys
import tempfile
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

SIG1_MAGIC = b"SIG1"
SIG1_VERSION = 1
SIG1_DEFAULT_ZOOM = 13
HEADER_FMT = "<4sBBHddII"
HEADER_SIZE = struct.calcsize(HEADER_FMT)  # 32 bytes
NODE_FMT = "<ffHBB"
NODE_SIZE = struct.calcsize(NODE_FMT)  # 12 bytes
ARM_FMT = "<bbH"
ARM_SIZE = struct.calcsize(ARM_FMT)  # 4 bytes

SIGNAL_ROAD_CLASSES = {"trunk", "primary", "secondary", "tertiary"}
ROAD_WIDTH_M = {
    "motorway": 24.0,
    "trunk": 20.0,
    "primary": 16.0,
    "secondary": 12.0,
    "tertiary": 10.0,
    "minor": 7.0,
    "service": 5.0,
}


@dataclass
class SignalArm:
    dx: float  # +X = east
    dz: float  # +Z = south
    w: float


@dataclass
class SignalJunction:
    lat: float
    lon: float
    max_width_m: float
    arms: List[SignalArm] = field(default_factory=list)


def _tile_center_lonlat(z: int, x: int, y: int) -> Tuple[float, float]:
    w, s, e, n = demb.tile_bbox_lonlat(z, x, y)
    return (w + e) * 0.5, (s + n) * 0.5


def _clamp_i8(v: float) -> int:
    return max(-127, min(127, int(round(v * 127.0))))


def _clamp_u16_dm(v: float) -> int:
    return max(0, min(65535, int(round(v * 10.0))))


def encode_sig1_tile(z: int, tx: int, ty: int, junctions: Sequence[SignalJunction]) -> bytes:
    tile_lon, tile_lat = _tile_center_lonlat(z, tx, ty)
    buf = bytearray()
    buf.extend(struct.pack(
        HEADER_FMT,
        SIG1_MAGIC,
        SIG1_VERSION,
        z,
        0,
        tile_lat,
        tile_lon,
        len(junctions),
        0,
    ))
    for j in junctions:
        arms = j.arms[:16]
        buf.extend(struct.pack(
            NODE_FMT,
            j.lat - tile_lat,
            j.lon - tile_lon,
            _clamp_u16_dm(j.max_width_m),
            len(arms),
            0,
        ))
        for a in arms:
            buf.extend(struct.pack(
                ARM_FMT,
                _clamp_i8(a.dx),
                _clamp_i8(a.dz),
                _clamp_u16_dm(a.w),
            ))
    return gzip.compress(bytes(buf), compresslevel=9, mtime=0)


def decode_sig1_tile(gz_bytes: bytes) -> Dict[str, object]:
    raw = gzip.decompress(gz_bytes) if gz_bytes[:2] == b"\x1f\x8b" else gz_bytes
    magic, ver, z, _flags, t_lat, t_lon, n_cnt, _res = struct.unpack_from(HEADER_FMT, raw, 0)
    assert magic == SIG1_MAGIC and ver == SIG1_VERSION, f"bad SIG1 header: {magic!r} v{ver}"
    off = HEADER_SIZE
    out: List[SignalJunction] = []
    for _ in range(n_cnt):
        dlat, dlon, max_w_dm, a_cnt, _r = struct.unpack_from(NODE_FMT, raw, off)
        off += NODE_SIZE
        arms: List[SignalArm] = []
        for _ in range(a_cnt):
            dx_i, dz_i, w_dm = struct.unpack_from(ARM_FMT, raw, off)
            off += ARM_SIZE
            arms.append(SignalArm(dx=dx_i / 127.0, dz=dz_i / 127.0, w=w_dm * 0.1))
        out.append(SignalJunction(lat=t_lat + dlat, lon=t_lon + dlon, max_width_m=max_w_dm * 0.1, arms=arms))
    assert off == len(raw), f"size mismatch: parsed={off} actual={len(raw)}"
    return {
        "zoom": z,
        "tile_lat": t_lat,
        "tile_lon": t_lon,
        "junctions": out,
        "raw_bytes": len(raw),
        "gz_bytes": len(gz_bytes),
    }


def _walk_dir(
    pts: Sequence[Tuple[float, float]],
    start_idx: int,
    step: int,
    target_dist_m: float = 18.0,
) -> Optional[Tuple[float, float]]:
    ox, oz = pts[start_idx]
    acc = 0.0
    init_dx = init_dz = 0.0
    has_init = False
    end_x, end_z = ox, oz
    i = start_idx
    n = len(pts)
    while True:
        nxt = i + step
        if nxt < 0 or nxt >= n:
            break
        ax, az = pts[i]
        bx, bz = pts[nxt]
        sdx, sdz = bx - ax, bz - az
        slen = math.hypot(sdx, sdz)
        if slen < 0.2:
            i = nxt
            continue
        sux, suz = sdx / slen, sdz / slen
        if not has_init or (acc < 4.0 and slen >= 8.0):
            init_dx, init_dz = sux, suz
            has_init = True
        elif acc >= 4.0 and init_dx * sux + init_dz * suz < 0.766:
            break
        if acc + slen >= target_dist_m:
            t = (target_dist_m - acc) / slen
            end_x = ax + sdx * t
            end_z = az + sdz * t
            break
        acc += slen
        end_x, end_z = bx, bz
        i = nxt
    dx = end_x - ox
    dz = end_z - oz
    ln = math.hypot(dx, dz)
    if ln < 3.5:
        return None
    return dx / ln, dz / ln


def extract_junctions_from_mvt_tile(z: int, tx: int, ty: int, raw: bytes) -> List[SignalJunction]:
    layers = far1.decode_mvt_layers(raw, {"transportation"})
    tr = layers.get("transportation")
    if not tr:
        return []
    ext, feats = tr
    tile_lon, tile_lat = _tile_center_lonlat(z, tx, ty)
    m_per_deg_lat = 111320.0
    m_per_deg_lon = 111320.0 * max(0.2, math.cos(math.radians(tile_lat)))

    nodes: Dict[Tuple[int, int], Dict[str, object]] = {}
    BUCKET_M = 4.0

    def add_arm(x: float, z_: float, dx: float, dz: float, w: float) -> None:
        key = (int(round(x / BUCKET_M)), int(round(z_ / BUCKET_M)))
        info = nodes.get(key)
        if info is None:
            info = {"x_sum": 0.0, "z_sum": 0.0, "count": 0, "max_w": w, "arms": []}
            nodes[key] = info
        info["x_sum"] = float(info["x_sum"]) + x
        info["z_sum"] = float(info["z_sum"]) + z_
        info["count"] = int(info["count"]) + 1
        if w > float(info["max_w"]):
            info["max_w"] = w
        arms: List[SignalArm] = info["arms"]  # type: ignore[assignment]
        for a in arms:
            if a.dx * dx + a.dz * dz > 0.927:
                if w > a.w:
                    a.w = w
                return
        arms.append(SignalArm(dx=dx, dz=dz, w=w))

    for ftype, props, lines in feats:
        if ftype != 2:
            continue
        br = str(props.get("brunnel") or "")
        if br in ("bridge", "tunnel"):
            continue
        cls = str(props.get("class") or "").lower()
        if cls not in SIGNAL_ROAD_CLASSES:
            continue
        w = ROAD_WIDTH_M.get(cls, 10.0)
        if w < 10.0:
            continue
        for line in lines:
            if len(line) < 2:
                continue
            pts: List[Tuple[float, float]] = []
            for px, py in line:
                lon, lat = far1._tile_pt_to_lonlat(tx, ty, z, px, py, ext)
                pts.append(((lon - tile_lon) * m_per_deg_lon, -(lat - tile_lat) * m_per_deg_lat))
            for i, (px, pz) in enumerate(pts):
                if i + 1 < len(pts):
                    fwd = _walk_dir(pts, i, 1)
                    if fwd:
                        add_arm(px, pz, fwd[0], fwd[1], w)
                if i > 0:
                    bwd = _walk_dir(pts, i, -1)
                    if bwd:
                        add_arm(px, pz, bwd[0], bwd[1], w)

    # 타일 경계 안쪽 노드만 유지 & 3지 이상 교차점 + 직교성(bestOrth <= 0.78) 선별
    w_lon, s_lat, e_lon, n_lat = demb.tile_bbox_lonlat(z, tx, ty)
    junctions: List[SignalJunction] = []
    for info in nodes.values():
        arms = info["arms"]  # type: ignore[assignment]
        if len(arms) < 3:
            continue
        cnt = int(info["count"])
        cx = float(info["x_sum"]) / cnt
        cz = float(info["z_sum"]) / cnt
        lat = tile_lat - cz / m_per_deg_lat
        lon = tile_lon + cx / m_per_deg_lon
        if not (s_lat <= lat <= n_lat and w_lon <= lon <= e_lon):
            continue
        sorted_arms = sorted(arms, key=lambda a: -a.w)
        a0 = sorted_arms[0]
        best_orth = min(abs(a0.dx * a.dx + a0.dz * a.dz) for a in sorted_arms[1:])
        if best_orth > 0.78:
            continue
        junctions.append(SignalJunction(lat=lat, lon=lon, max_width_m=float(info["max_w"]), arms=sorted_arms))
    return junctions


def _write_sig1_pmtiles(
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
            "format": "sig1",
            "version": SIG1_VERSION,
            "attribution": "OpenStreetMap contributors / OpenFreeMap",
        },
    )
    with open(out_path, "r+b") as f:
        f.seek(98)
        f.write(bytes([2, 0]))


def run_build(
    mvt_path: Path,
    out_dir: Path,
    prefix: str,
    layer_id: str,
    zoom: int = SIG1_DEFAULT_ZOOM,
    priority: int = 110,
) -> Dict[str, object]:
    out_tiles: Dict[Tuple[int, int, int], bytes] = {}
    min_lon = min_lat = float("inf")
    max_lon = max_lat = float("-inf")
    src_tiles = 0
    total_junctions = 0

    for z, tx, ty, raw in far1.iter_pmtiles_tiles(mvt_path, zoom):
        src_tiles += 1
        junctions = extract_junctions_from_mvt_tile(z, tx, ty, raw)
        if not junctions:
            continue
        w, s, e, n = demb.tile_bbox_lonlat(z, tx, ty)
        min_lon = min(min_lon, w); max_lon = max(max_lon, e)
        min_lat = min(min_lat, s); max_lat = max(max_lat, n)
        total_junctions += len(junctions)
        out_tiles[(z, tx, ty)] = encode_sig1_tile(z, tx, ty, junctions)

    if not out_tiles:
        raise RuntimeError(f"교차로 신호등 데이터를 찾지 못했습니다: {mvt_path} (z={zoom}, 읽은 타일={src_tiles})")

    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"{prefix}_sig1_z{zoom}_v1.pmtiles"
    bbox = (min_lon, min_lat, max_lon, max_lat)
    _write_sig1_pmtiles(out_path, out_tiles, bbox, zoom, layer_id)
    demb.merge_manifest(
        out_dir / "manifest.json",
        {
            "id": layer_id,
            "kind": "signals",
            "url": f"./{out_path.name}",
            "bbox": [round(v, 5) for v in bbox],
            "minZoom": zoom,
            "maxZoom": zoom,
            "version": "v1",
            "priority": priority,
        },
    )
    return {
        "src_tiles": src_tiles,
        "out_tiles": len(out_tiles),
        "junctions": total_junctions,
        "out_path": out_path,
        "size_bytes": out_path.stat().st_size,
    }


def run_self_test() -> int:
    sample = [
        SignalJunction(
            lat=37.5665,
            lon=126.9780,
            max_width_m=20.0,
            arms=[
                SignalArm(dx=1.0, dz=0.0, w=20.0),
                SignalArm(dx=-1.0, dz=0.0, w=20.0),
                SignalArm(dx=0.0, dz=1.0, w=12.0),
            ],
        )
    ]
    gz = encode_sig1_tile(13, 6985, 3172, sample)
    dec = decode_sig1_tile(gz)
    juncs: List[SignalJunction] = dec["junctions"]  # type: ignore[assignment]
    assert len(juncs) == 1
    assert len(juncs[0].arms) == 3
    assert abs(juncs[0].max_width_m - 20.0) < 0.2
    with tempfile.TemporaryDirectory(prefix="sig1_test_") as tmp:
        p = Path(tmp) / "test_sig1.pmtiles"
        _write_sig1_pmtiles(p, {(13, 6985, 3172): gz}, (126.9, 37.5, 127.0, 37.6), 13, "test-signals")
        assert p.exists() and p.stat().st_size > 127
        print(f"[self-test] SIG1 tile raw={dec['raw_bytes']}B gz={dec['gz_bytes']}B pmtiles={p.stat().st_size}B")
    print("[self-test] ALL CHECKS PASSED")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="교차로 신호등 후보 노드(SIG1) PMTiles v3 빌더")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--mvt", type=Path, help="입력 MVT PMTiles 파일")
    ap.add_argument("--out", type=Path, default=Path("dist/r2-geo"))
    ap.add_argument("--prefix", type=str, default="region")
    ap.add_argument("--layer-id", type=str, default="region-signals")
    ap.add_argument("--zoom", type=int, default=SIG1_DEFAULT_ZOOM)
    ap.add_argument("--priority", type=int, default=110)
    args = ap.parse_args()

    if args.self_test:
        return run_self_test()
    if not args.mvt:
        ap.error("--mvt 또는 --self-test를 지정하세요.")
    res = run_build(args.mvt, args.out, args.prefix, args.layer_id, zoom=args.zoom, priority=args.priority)
    print(
        f"[sig1] 완료: z{args.zoom} {res['src_tiles']}타일 → {res['out_tiles']}타일 "
        f"(교차로={res['junctions']:,}) → {res['out_path']} ({res['size_bytes'] / 1024:.1f} KB)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
