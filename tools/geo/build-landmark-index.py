#!/usr/bin/env python3
"""
build-landmark-index.py — 권역별 MVT PMTiles에서 실제 초고층·대형 볼륨 랜드마크를 추출해
단일 경량 바이너리 인덱스(LMI1, landmarks_v1.bin)로 사전 베이킹합니다.

기존 tallLandmarkIndex.ts 의 하드코딩된 약 100개 좌표를 보완하여,
로컬 dist/r2-geo/*_mvt_v2.pmtiles(z=14) 전체에 있는 실제 초고층 빌딩·타워를
z=14 타일당 최댓값 1건으로 중복 제거해 저장합니다.

LMI1 v1 바이너리 규격 (Little-Endian):
  Header (16B): <4sHHI4x
    magic=b"LMI1", version=1, flags=0, count(u32), reserved(4B)
  Records (count * 12B): <ffHH
    lat(f32), lon(f32), heightDm(u16), recFlags(u16: bit0=isVolumeLandmark)

사용 예:
  python3 tools/geo/build-landmark-index.py --self-test
  python3 tools/geo/build-landmark-index.py --mvt-dir dist/r2-geo --out dist/r2-geo
"""

from __future__ import annotations

import argparse
import gzip
import importlib.util
import math
import struct
import sys
import tempfile
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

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

LMI1_MAGIC = b"LMI1"
LMI1_VERSION = 1
HEADER_FMT = "<4sHHI4x"
HEADER_SIZE = struct.calcsize(HEADER_FMT)  # 16 bytes
REC_FMT = "<ffHH"
REC_SIZE = struct.calcsize(REC_FMT)  # 12 bytes

FLAG_VOLUME_LANDMARK = 1 << 0
DEFAULT_MIN_HEIGHT_M = 45.0
DEFAULT_MIN_VOLUME_M3 = 120_000.0
DEFAULT_VOLUME_MIN_HEIGHT_M = 20.0
MAX_SANE_HEIGHT_M = 900.0


def encode_lmi1(records: Sequence[Tuple[float, float, float, int]]) -> bytes:
    """(lat, lon, height_m, flags) 목록을 LMI1 바이너리로 인코딩합니다."""
    buf = bytearray()
    buf.extend(struct.pack(HEADER_FMT, LMI1_MAGIC, LMI1_VERSION, 0, len(records)))
    for lat, lon, h_m, rflags in records:
        h_dm = max(0, min(65535, int(round(h_m * 10.0))))
        buf.extend(struct.pack(REC_FMT, float(lat), float(lon), h_dm, int(rflags) & 0xFFFF))
    return bytes(buf)


def decode_lmi1(data: bytes) -> List[Tuple[float, float, float, int]]:
    """자가 검증용 LMI1 디코더."""
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
    magic, ver, _flags, count = struct.unpack_from(HEADER_FMT, data, 0)
    assert magic == LMI1_MAGIC and ver == LMI1_VERSION, f"bad LMI1 header: {magic!r} v{ver}"
    expected = HEADER_SIZE + count * REC_SIZE
    assert len(data) == expected, f"size mismatch: got={len(data)} expected={expected}"
    out: List[Tuple[float, float, float, int]] = []
    off = HEADER_SIZE
    for _ in range(count):
        lat, lon, h_dm, rf = struct.unpack_from(REC_FMT, data, off)
        off += REC_SIZE
        out.append((lat, lon, h_dm * 0.1, rf))
    return out


def extract_landmarks_from_mvt_tile(
    z: int,
    tx: int,
    ty: int,
    raw: bytes,
    min_height_m: float = DEFAULT_MIN_HEIGHT_M,
    min_volume_m3: float = DEFAULT_MIN_VOLUME_M3,
    volume_min_height_m: float = DEFAULT_VOLUME_MIN_HEIGHT_M,
) -> Optional[Tuple[float, float, float, int]]:
    """단일 z=14 MVT 타일에서 가장 높은/유의미한 랜드마크 1건을 반환합니다."""
    layers = far1.decode_mvt_layers(raw, {"building"})
    bld_layer = layers.get("building")
    if not bld_layer:
        return None

    ext, feats = bld_layer
    w, s, e, n = demb.tile_bbox_lonlat(z, tx, ty)
    mid_lat_rad = math.radians((s + n) * 0.5)
    m_per_u_x = abs(e - w) * 111320.0 * math.cos(mid_lat_rad) / ext
    m_per_u_y = abs(n - s) * 110574.0 / ext
    area_scale = m_per_u_x * m_per_u_y

    best: Optional[Tuple[float, float, float, int]] = None
    best_h = -1.0

    for ftype, props, rings in feats:
        if ftype != 3:
            continue
        if props.get("hide_3d") in (True, 1, "true"):
            continue
        h_raw = props.get("render_height")
        if not isinstance(h_raw, (int, float)):
            continue
        h = float(h_raw)
        if h > MAX_SANE_HEIGHT_M or h < volume_min_height_m:
            continue

        b_cls = str(props.get("building") or props.get("class") or "").lower()
        is_tall = h >= min_height_m
        is_vol = False

        if not is_tall and b_cls in far1.LOW_VOLUME_EXCLUDED_CLASSES:
            continue

        for ring in rings:
            if len(ring) < 3:
                continue
            area_u2 = 0.0
            sx = sy = 0.0
            for i in range(len(ring)):
                x0, y0 = ring[i]
                x1, y1 = ring[(i + 1) % len(ring)]
                area_u2 += x0 * y1 - x1 * y0
                sx += x0
                sy += y0
            area_m2 = abs(area_u2) * 0.5 * area_scale
            if area_m2 < 16.0:
                continue
            if not is_tall:
                if b_cls in far1.LOW_VOLUME_EXCLUDED_CLASSES:
                    continue
                if area_m2 * h < min_volume_m3:
                    continue
                is_vol = True

            cx = sx / len(ring)
            cy = sy / len(ring)
            if cx < 0 or cx >= ext or cy < 0 or cy >= ext:
                continue
            if h > best_h:
                lon, lat = far1._tile_pt_to_lonlat(tx, ty, z, cx, cy, ext)
                best_h = h
                best = (lat, lon, h, FLAG_VOLUME_LANDMARK if is_vol else 0)

    return best


def build_landmark_index(
    mvt_files: Iterable[Path],
    out_dir: Path,
    out_name: str = "landmarks_v1.bin",
    layer_id: str = "global-landmarks",
    src_zoom: int = 14,
    min_height_m: float = DEFAULT_MIN_HEIGHT_M,
    min_volume_m3: float = DEFAULT_MIN_VOLUME_M3,
    priority: int = 100,
    update_manifest: bool = True,
    base: Optional[Path] = None,
) -> Dict[str, object]:
    """여러 MVT PMTiles 파일을 스캔해 z=14 타일당 1건으로 중복 제거된 LMI1 인덱스를 생성합니다."""
    by_tile: Dict[Tuple[int, int, int], Tuple[float, float, float, int]] = {}
    old = {(src_zoom, *demb.lonlat_to_tile_xy(r[1], r[0], src_zoom)): r for r in decode_lmi1(base.read_bytes())} if base else {}
    scanned_tiles = 0
    file_stats: List[Tuple[str, int, int]] = []

    for mvt_path in sorted(mvt_files):
        f_tiles = 0
        f_hits = 0
        for z, tx, ty, raw in far1.iter_pmtiles_tiles(mvt_path, src_zoom):
            f_tiles += 1
            old.pop((z, tx, ty), None)
            rec = extract_landmarks_from_mvt_tile(
                z, tx, ty, raw,
                min_height_m=min_height_m,
                min_volume_m3=min_volume_m3,
            )
            if rec is None:
                continue
            f_hits += 1
            key = (z, tx, ty)
            prev = by_tile.get(key)
            if prev is None or rec[2] > prev[2]:
                by_tile[key] = rec
        scanned_tiles += f_tiles
        file_stats.append((mvt_path.name, f_tiles, f_hits))

    by_tile.update(old)      # 이번에 훑지 않은 자리는 옛 목록 그대로
    records = sorted(by_tile.values(), key=lambda r: (-r[2], r[0], r[1]))
    raw_bytes = encode_lmi1(records)

    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / out_name
    out_path.write_bytes(raw_bytes)

    if records:
        min_lat = min(r[0] for r in records)
        max_lat = max(r[0] for r in records)
        min_lon = min(r[1] for r in records)
        max_lon = max(r[1] for r in records)
        bbox = [round(min_lon, 4), round(min_lat, 4), round(max_lon, 4), round(max_lat, 4)]
    else:
        bbox = [-180.0, -85.0, 180.0, 85.0]

    if update_manifest:
        demb.merge_manifest(
            out_dir / "manifest.json",
            {
                "id": layer_id,
                "kind": "landmarks",
                "url": f"./{out_name}",
                "bbox": bbox,
                "minZoom": 0,
                "maxZoom": src_zoom,
                "version": "v1",
                "priority": priority,
            },
        )

    tall_cnt = sum(1 for r in records if (r[3] & FLAG_VOLUME_LANDMARK) == 0)
    vol_cnt = len(records) - tall_cnt
    return {
        "out_path": out_path,
        "bytes": len(raw_bytes),
        "scanned_tiles": scanned_tiles,
        "count": len(records),
        "tall_count": tall_cnt,
        "volume_count": vol_cnt,
        "max_height_m": records[0][2] if records else 0.0,
        "file_stats": file_stats,
    }


def run_self_test() -> int:
    sample = [
        (37.5125, 127.1025, 555.0, 0),
        (35.1613, 129.1695, 412.0, 0),
        (37.5665, 126.9780, 32.5, FLAG_VOLUME_LANDMARK),
    ]
    blob = encode_lmi1(sample)
    dec = decode_lmi1(blob)
    assert len(dec) == 3
    assert abs(dec[0][0] - 37.5125) < 1e-4
    assert abs(dec[0][2] - 555.0) < 0.15
    assert dec[2][3] == FLAG_VOLUME_LANDMARK
    print(f"[self-test] LMI1 raw={len(blob)}B count={len(dec)}")
    print("[self-test] ALL CHECKS PASSED")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="MVT PMTiles → 단일 LMI1 초고층·볼륨 랜드마크 인덱스 빌더")
    ap.add_argument("--self-test", action="store_true", help="LMI1 인코드/디코드 자가 검증")
    ap.add_argument("--mvt-dir", type=Path, help="*_mvt_v2.pmtiles 파일이 있는 디렉토리")
    ap.add_argument("--mvt", type=Path, nargs="*", help="개별 MVT PMTiles 파일 목록")
    ap.add_argument("--out", type=Path, default=Path("dist/r2-geo"), help="출력 디렉토리")
    ap.add_argument("--out-name", type=str, default="landmarks_v1.bin", help="출력 파일명")
    ap.add_argument("--min-height-m", type=float, default=DEFAULT_MIN_HEIGHT_M)
    ap.add_argument("--min-volume-m3", type=float, default=DEFAULT_MIN_VOLUME_M3)
    ap.add_argument("--base", type=Path, help="옛 목록(.bin). --mvt 로 훑은 자리만 바꾸고 나머지는 그대로 둠")
    ap.add_argument("--no-manifest", action="store_true", help="manifest.json 갱신 생략")
    args = ap.parse_args()

    if args.self_test:
        return run_self_test()

    mvt_files: List[Path] = []
    if args.mvt:
        mvt_files.extend(args.mvt)
    if args.mvt_dir:
        mvt_files.extend(sorted(args.mvt_dir.glob("*_mvt_v2.pmtiles")))
    if not mvt_files:
        ap.error("--mvt-dir, --mvt 또는 --self-test를 지정하세요.")

    res = build_landmark_index(
        mvt_files=mvt_files,
        out_dir=args.out,
        out_name=args.out_name,
        min_height_m=args.min_height_m,
        min_volume_m3=args.min_volume_m3,
        update_manifest=not args.no_manifest,
        base=args.base,
    )
    for name, ft, fh in res["file_stats"]:
        print(f"  - {name}: z14 {ft:,}타일 → 랜드마크 {fh:,}타일")
    print(
        f"[lmi1] 완료: 총 {res['scanned_tiles']:,}타일 스캔 → "
        f"{res['count']:,}개 랜드마크 (초고층={res['tall_count']:,}, 볼륨={res['volume_count']:,}, "
        f"최고={res['max_height_m']:.1f}m) → {res['out_path']} ({res['bytes'] / 1024:.1f} KB)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
