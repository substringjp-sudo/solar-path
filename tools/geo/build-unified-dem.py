#!/usr/bin/env python3
"""
build-unified-dem.py — 권역 통합 지형(DEM) PMTiles v3 빌더.

하나의 `*_dem_v2.pmtiles` (`kind: "dem"`, `z=11..13`, `priority: 140`) 안에 아래 전체를 통합 생성합니다:
  1) `z=11..12`: Copernicus GLO-30(또는 로컬 고정밀 GeoTIFF) 원본 지형
  2) `z=13` 전체:
     - 1단계: 건물 평탄화 (`bare_earth.py`, MVT building 밀도 기반)
     - 2단계: 도로 평탄화 (`grade_roads.py`, OSM 주요 도로 종단/횡단)
     - 3단계: 수계 깎기 (`carve_rivers.py`, OSM 하천/운하/호수 단조 하강)

메모리(16 GB) 안전성과 재시작(resume)을 위해 `z=13`은 `18×18` 코어 타일 + 사방 `2`타일(~8 km) 겹침 패딩
청크 단위로 분할 처리하며, 각 청크 결과 PNG를 `.cache/dem-unified/<region>/shaped/`에 캐시합니다.
일본은 `--fine-dem <캐시 폴더>` 로 Mapterhorn 의 맨땅 높이(국토지리원 1~10 m)를 15 m 칸으로 읽어 1단계와 2단계 사이에 넣습니다(`fine_dem.py`).
추후 한국·일본 고정밀 GeoTIFF를 확보하면 `--geotiff <파일...>` 옵션으로 그대로 다시 빌드할 수 있습니다.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import io
import math
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))

import bare_earth  # noqa: E402
import carve_rivers  # noqa: E402
import grade_roads  # noqa: E402
import fine_dem  # noqa: E402

demb = carve_rivers.demb
TS = 256


def parse_bbox(raw: str) -> Tuple[float, float, float, float]:
    parts = [float(v.strip()) for v in raw.split(",")]
    if len(parts) != 4:
        raise ValueError("bbox must be minLon,minLat,maxLon,maxLat")
    return parts[0], parts[1], parts[2], parts[3]


def tile_range_bbox(z: int, x0: int, y0: int, x1: int, y1: int) -> Tuple[float, float, float, float]:
    n = float(1 << z)
    west = (x0 / n) * 360.0 - 180.0
    east = ((x1 + 1) / n) * 360.0 - 180.0
    north = math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * y0 / n))))
    south = math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * (y1 + 1) / n))))
    return west, south, east, north


def overlaps_any(box: Tuple[float, float, float, float], bounds: List[Tuple[float, float, float, float]]) -> bool:
    tw, ts, te, tn = box
    return any(te >= b[0] and tw <= b[2] and tn >= b[1] and ts <= b[3] for b in bounds)


def encode_tile_png(tile_h: np.ndarray, quantize_step: int = 4) -> bytes:
    """256×256 float32 고도 배열을 Terrarium RGB PNG(0.25m 양자화) 바이트로 인코딩."""
    return demb.encode_terrarium_png(
        tile_h.astype(np.float64).ravel().tolist(),
        width=TS,
        height=TS,
        png_filter="up",
        quantize_step=quantize_step,
    )


def decode_tile_png(png: bytes) -> np.ndarray:
    a = np.asarray(Image.open(io.BytesIO(png)).convert("RGB")).astype(np.float32)
    return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768


def render_low_zoom_tiles(
    tif_paths: List[str],
    tif_bounds: List[Tuple[float, float, float, float]],
    bbox: Tuple[float, float, float, float],
    min_zoom: int,
    max_low_zoom: int,
    quantize_step: int,
    workers: int,
) -> Dict[Tuple[int, int, int], bytes]:
    jobs: List[Tuple[int, int, int]] = []
    for z in range(min_zoom, max_low_zoom + 1):
        for tx, ty in demb.tiles_for_bbox(bbox, z):
            if not overlaps_any(demb.tile_bbox_lonlat(z, tx, ty), tif_bounds):
                continue
            jobs.append((z, tx, ty))

    if not jobs:
        return {}

    print(f"[unified-dem] 저줌(z={min_zoom}..{max_low_zoom}) 타일 {len(jobs)}장 인코딩 중...", flush=True)
    tiles: Dict[Tuple[int, int, int], bytes] = {}
    w = max(1, min(workers, len(jobs)))
    if w > 1:
        with concurrent.futures.ProcessPoolExecutor(
            max_workers=w,
            initializer=demb._init_dem_worker,
            initargs=(tif_paths, False, "up", quantize_step),
        ) as pool:
            for done, (coord, png_bytes) in enumerate(pool.map(demb._render_dem_tile, jobs, chunksize=4), 1):
                tiles[coord] = png_bytes
                if done == len(jobs) or done % 100 == 0:
                    print(f"[unified-dem] 저줌 인코딩 {done}/{len(jobs)} ({done * 100 // len(jobs)}%)", flush=True)
    else:
        demb._init_dem_worker(tif_paths, False, "up", quantize_step)
        for done, coord in enumerate(jobs, 1):
            k, png_bytes = demb._render_dem_tile(coord)
            tiles[k] = png_bytes
    return tiles


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bbox", required=True, help="minLon,minLat,maxLon,maxLat")
    ap.add_argument("--pbf", required=True, help="OSM PBF 경로 (도로/수계 추출용)")
    ap.add_argument("--buildings", required=True, help="건물 층이 포함된 MVT PMTiles 경로")
    ap.add_argument("--out", default="dist/r2-geo", help="출력 디렉토리 (기본 dist/r2-geo)")
    ap.add_argument("--filename", required=True, help="출력 PMTiles 파일명 (예: jp_kanto_dem_v2.pmtiles)")
    ap.add_argument("--layer-id", required=True, help="manifest.json 레이어 ID (예: jp-kanto-dem)")
    ap.add_argument("--priority", type=int, default=140, help="manifest.json 우선순위 (기본 140)")
    ap.add_argument("--min-zoom", type=int, default=11, help="최소 줌 레벨 (기본 11)")
    ap.add_argument("--max-zoom", type=int, default=13, help="최대 줌 레벨 (기본 13)")
    ap.add_argument("--quantize-step", type=int, default=4, help="1m당 양자화 단계 수 (기본 4 = 0.25m)")
    ap.add_argument("--geotiff", nargs="+", default=None, help="로컬 고정밀 EPSG:4326 GeoTIFF (미지정 시 Copernicus GLO-30 자동 사용)")
    ap.add_argument("--copernicus-cache-dir", default=".cache/copernicus-dem", help="Copernicus GeoTIFF 캐시 경로")
    ap.add_argument("--cache-dir", required=True, help="중간 bare/shaped z13 타일 캐시 디렉토리 (재시작 시 이어서 실행)")
    ap.add_argument("--chunk-tiles", type=int, default=18, help="z13 청크 코어 폭/높이 (타일 수, 기본 18)")
    ap.add_argument("--pad-tiles", type=int, default=2, help="청크 경계 겹침 패딩 (타일 수, 기본 2 ≈ 8km)")
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 4) - 1), help="병렬 워커 수")
    ap.add_argument("--skip-roads", action="store_true", help="도로 평탄화 생략")
    ap.add_argument("--skip-rivers", action="store_true", help="수계 깎기 생략")
    ap.add_argument("--fine-dem", metavar="CACHE_DIR", default=None, help="일본: 맨땅 높이(Mapterhorn)를 먼저 합침(받은 타일을 모을 폴더)")
    ap.add_argument("--clean-cache", action="store_true", help="완료 후 중간 bare/shaped 캐시 정리")
    args = ap.parse_args()

    t0_all = time.time()
    bbox = parse_bbox(args.bbox)
    w, s, e, n = bbox
    pbf_path = Path(args.pbf).expanduser().resolve()
    bldg_path = Path(args.buildings).expanduser().resolve()
    if not pbf_path.exists():
        print(f"[unified-dem] ERROR: PBF 파일이 없습니다: {pbf_path}", file=sys.stderr)
        return 1
    if not bldg_path.exists():
        print(f"[unified-dem] ERROR: 건물 MVT 파일이 없습니다: {bldg_path}", file=sys.stderr)
        return 1

    # 1) 기반 GeoTIFF 확보 (로컬 고정밀 GeoTIFF 또는 Copernicus GLO-30)
    if args.geotiff:
        tif_paths = [str(Path(p).expanduser().resolve()) for p in args.geotiff]
        source_desc = f"Unified Local GeoTIFF ({len(tif_paths)} files) + bare_earth + roads + rivers"
    else:
        pad_bbox = (w - 0.25, s - 0.25, e + 0.25, n + 0.25)
        tif_paths = [str(p) for p in demb.download_copernicus_tiles(pad_bbox, Path(args.copernicus_cache_dir))]
        if not tif_paths:
            print("[unified-dem] ERROR: Copernicus GeoTIFF를 찾지 못했습니다.", file=sys.stderr)
            return 1
        source_desc = "Unified Copernicus GLO-30 + bare_earth + roads + rivers"

    samplers = [demb.GeoTiffSampler(Path(p)) for p in tif_paths]
    tif_bounds = [(sm.min_lon, sm.min_lat, sm.max_lon, sm.max_lat) for sm in samplers]
    for sm in samplers:
        sm.close()

    cache_root = Path(args.cache_dir)
    bare_dir = cache_root / "bare"
    shaped_dir = cache_root / "shaped"
    bare_dir.mkdir(parents=True, exist_ok=True)
    shaped_dir.mkdir(parents=True, exist_ok=True)

    # 2) 저줌(z=min_zoom..max_zoom-1) 인코딩
    all_tiles: Dict[Tuple[int, int, int], bytes] = {}
    if args.min_zoom < args.max_zoom:
        low_tiles = render_low_zoom_tiles(
            tif_paths=tif_paths,
            tif_bounds=tif_bounds,
            bbox=bbox,
            min_zoom=args.min_zoom,
            max_low_zoom=args.max_zoom - 1,
            quantize_step=args.quantize_step,
            workers=args.workers,
        )
        all_tiles.update(low_tiles)

    # 3) z=max_zoom (기본 13): 건물 평탄화 (bare_earth.py)
    z = args.max_zoom
    print(f"[unified-dem] [1/3] z={z} 건물 평탄화(bare_earth) 실행 중...", flush=True)
    bare_cmd = [
        sys.executable,
        str(HERE / "bare_earth.py"),
        f"--bbox={args.bbox}",
        "--zoom", str(z),
        "--buildings", str(bldg_path),
        "--out", str(bare_dir),
        "--copernicus-cache-dir", str(args.copernicus_cache_dir),
        "--workers", str(max(1, args.workers)),
    ]
    if args.geotiff:
        bare_cmd.extend(["--source", "geotiff", "--geotiff", *tif_paths])
    else:
        bare_cmd.extend(["--source", "copernicus"])
    subprocess.run(bare_cmd, cwd=str(REPO_ROOT), check=True)

    # 4) z=max_zoom 청크별 도로 평탄화 + 수계 깎기
    x0, y0 = demb.lonlat_to_tile_xy(w, n, z)
    x1, y1 = demb.lonlat_to_tile_xy(e, s, z)
    step = max(4, args.chunk_tiles)
    pad = max(1, args.pad_tiles)

    chunks: List[Tuple[int, int, int, int]] = []
    for cy0 in range(y0, y1 + 1, step):
        cy1 = min(y1, cy0 + step - 1)
        for cx0 in range(x0, x1 + 1, step):
            cx1 = min(x1, cx0 + step - 1)
            if not overlaps_any(tile_range_bbox(z, cx0, cy0, cx1, cy1), tif_bounds):
                continue
            chunks.append((cx0, cy0, cx1, cy1))

    print(
        f"[unified-dem] [2/3] z={z} 도로·수계 평탄화: 총 {len(chunks)}개 육지 청크 "
        f"(코어 {step}×{step} + 패딩 {pad}타일)",
        flush=True,
    )

    samplers = [demb.GeoTiffSampler(Path(p)) for p in tif_paths]
    try:
        for idx, (cx0, cy0, cx1, cy1) in enumerate(chunks, 1):
            done_marker = shaped_dir / f".done_{z}_{cx0}_{cy0}_{cx1}_{cy1}"
            if done_marker.exists():
                print(f"[unified-dem] ({idx}/{len(chunks)}) 캐시 재사용: chunk ({cx0}..{cx1}, {cy0}..{cy1})", flush=True)
                continue

            t_chunk = time.time()
            px0, py0 = cx0 - pad, cy0 - pad
            px1, py1 = cx1 + pad, cy1 + pad
            # Grid.__init__이 lonlat_to_tile_xy로 정확히 [px0..px1, py0..py1]를 잡도록 안쪽 1e-6 여유
            pw, ps, pe, pn = tile_range_bbox(z, px0, py0, px1, py1)
            q = 1e-6
            pad_box = (pw + q, ps + q, pe - q, pn - q)

            print(
                f"[unified-dem] ({idx}/{len(chunks)}) chunk ({cx0}..{cx1}, {cy0}..{cy1}) "
                f"처리 중 (padded {px1 - px0 + 1}×{py1 - py0 + 1} 타일)...",
                flush=True,
            )
            g = carve_rivers.Grid(pad_box, z, bare_dir, REPO_ROOT / ".cache/terrarium", cop_samplers=samplers)
            t_step = time.time()
            took: List[str] = [f"바탕 {t_step - t_chunk:.1f}초"]

            def lap(name: str) -> None:
                nonlocal t_step
                took.append(f"{name} {time.time() - t_step:.1f}초")
                t_step = time.time()

            if args.fine_dem:
                st = fine_dem.apply(g, Path(args.fine_dem))
                lap("맨땅 합치기")
                print(f"[unified-dem]   맨땅 자료가 땅의 {st['land_covered'] * 100:.1f}% 를 덮음, 바꾸기 전 치우침 {st['bias_before']:+.2f} m", flush=True)
            out_h = g.h.copy()
            core_mask = None
            if not args.skip_roads:
                out_h, core_mask, _ = grade_roads.grade(g, pad_box, pbf_path, carve_rivers.osm)
                lap("도로")
            if not args.skip_rivers:
                out_h, _ = carve_rivers.carve(g, pad_box, pbf_path, graded=out_h, keep=core_mask)
                lap("물길")

            # 내부 코어 타일(cx0..cx1, cy0..cy1)만 잘라내어 저장 (경계 겹침 이음매 제거)
            saved_n = 0
            for ty in range(cy0, cy1 + 1):
                for tx in range(cx0, cx1 + 1):
                    if not overlaps_any(demb.tile_bbox_lonlat(z, tx, ty), tif_bounds):
                        continue
                    ly = ty - g.y0
                    lx = tx - g.x0
                    if ly < 0 or lx < 0 or ly >= g.ny or lx >= g.nx:
                        continue
                    sl = out_h[ly * TS : (ly + 1) * TS, lx * TS : (lx + 1) * TS]
                    png_bytes = encode_tile_png(sl, quantize_step=args.quantize_step)
                    (shaped_dir / f"{z}_{tx}_{ty}.png").write_bytes(png_bytes)
                    if args.fine_dem:
                        box = np.s_[ly * TS : (ly + 1) * TS, lx * TS : (lx + 1) * TS]
                        land = g.h[box] > fine_dem.SEA_M
                        if (g.trust[box] & land).sum() >= 0.9 * land.sum():
                            (shaped_dir / f"{z}_{tx}_{ty}.bare").touch()
                    saved_n += 1
            done_marker.touch()
            lap("저장")
            print("[unified-dem]   " + " · ".join(took), flush=True)
            print(
                f"[unified-dem] ({idx}/{len(chunks)}) 완료: {saved_n}장 저장 ({time.time() - t_chunk:.1f}초)",
                flush=True,
            )
    finally:
        for sm in samplers:
            sm.close()

    rebuilt: set = set()
    # 5) z=max_zoom 타일 로드 + 단일 PMTiles v3 패킹
    print(f"[unified-dem] [3/3] z={args.min_zoom}..{args.max_zoom} 단일 PMTiles 패킹 중...", flush=True)
    z_files = sorted(shaped_dir.glob(f"{z}_*.png"))
    for fp in z_files:
        parts = fp.stem.split("_")
        if len(parts) == 3:
            all_tiles[(int(parts[0]), int(parts[1]), int(parts[2]))] = fp.read_bytes()

    if args.fine_dem:
        # 저줌도 같은 높이를 쓰게 z13 결과를 반으로 줄여 올림(없는 자리는 원본 그대로)
        source_desc += f" + {fine_dem.CREDIT}"
        for lz in range(z - 1, args.min_zoom - 1, -1):
            for key in [k for k in all_tiles if k[0] == lz]:
                _, lx, ly = key
                h = None
                for q in range(4):
                    child = all_tiles.get((lz + 1, lx * 2 + q % 2, ly * 2 + q // 2))
                    if child is None or (lz + 1 < z and (lz + 1, lx * 2 + q % 2, ly * 2 + q // 2) not in rebuilt):
                        continue
                    if h is None:
                        h = decode_tile_png(all_tiles[key])
                    oy, ox = (q // 2) * 128, (q % 2) * 128
                    h[oy:oy + 128, ox:ox + 128] = decode_tile_png(child).reshape(128, 2, 128, 2).mean((1, 3))
                if h is not None:
                    all_tiles[key] = encode_tile_png(h, quantize_step=args.quantize_step)
                    rebuilt.add(key)

    # 땅을 그대로 잰 타일 목록(도로 굽기가 읽음)
    bare = sorted([int(v) for v in fp.stem.split("_")[1:]] for fp in shaped_dir.glob(f"{z}_*.bare")) if args.fine_dem else []
    bare_meta = {"bareZoom": z, "bareTiles": bare} if bare else {}

    out_dir = Path(args.out)
    pmtiles_path = out_dir / args.filename
    demb.write_pmtiles_v3(
        pmtiles_path,
        all_tiles,
        bbox,
        args.min_zoom,
        args.max_zoom,
        metadata={
            "name": args.layer_id,
            "format": "png",
            "encoding": "terrarium",
            "attribution": source_desc,
            **bare_meta,
        },
    )

    vm = re.search(r"_(v\d+)\.pmtiles$", args.filename)
    version = vm.group(1) if vm else "v2"
    demb.merge_manifest(
        out_dir / "manifest.json",
        {
            "id": args.layer_id,
            "kind": "dem",
            "url": f"./{args.filename}",
            "bbox": [round(v, 5) for v in bbox],
            "minZoom": args.min_zoom,
            "maxZoom": args.max_zoom,
            "version": version,
            "priority": args.priority,
            # 앱의 땅 다듬기가 맨땅에서 "건물 높이 지우기"를 건너뛰게(geoTileRouter.ts isBareDemTile, 줌 13 타일 기준)
            **({"bare": True, "notBare": sorted([x, y] for (tz, x, y) in all_tiles if tz == z and [x, y] not in bare)} if bare and z == 13 else {}),
        },
    )

    if args.clean_cache:
        import shutil
        shutil.rmtree(cache_root, ignore_errors=True)
        print(f"[unified-dem] 중간 캐시 정리 완료: {cache_root}")

    size_mb = pmtiles_path.stat().st_size / (1024 * 1024)
    print(
        f"[unified-dem] 완료: {pmtiles_path} ({size_mb:.1f} MB, 총 타일 {len(all_tiles)}장, "
        f"z{z} {len(z_files)}장, {(time.time() - t0_all) / 60.0:.1f}분)",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
