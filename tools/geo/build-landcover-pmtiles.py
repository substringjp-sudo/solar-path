#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10,<3.14"
# dependencies = ["rasterio", "numpy"]
# ///
"""
build-landcover-pmtiles.py — 위성 땅 종류 지도(ESA WorldCover 2021, 10 m)를 앱용 PMTiles 로 굽습니다.

타일 한 장 = 256×256 바이트(화소마다 종류 번호), gzip. 줌 9(≈240 m) · 11(≈60 m) · 13(≈15 m) 만 씁니다
(앱이 ±56 · ±14 · ±3 km 세 겹으로 읽음 — src/utils/terrain/landcoverTiles.ts).
번호: 0 없음 · 1 숲 · 2 덤불 · 3 풀밭 · 4 논밭 · 5 시가지 · 6 맨땅(모래 · 바위 · 황무지) · 7 눈얼음 · 8 물 · 9 습지 · 10 이끼.

원본은 S3 의 공개 COG 를 필요한 만큼만 읽습니다(통째로 받지 않음).
자료: © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium (CC BY 4.0) — 앱에 출처 표기 필요.

  uv run --script tools/geo/build-landcover-pmtiles.py --bbox 124.5,33.05,131.05,38.65 --out dist/r2-geo/kr_landcover_v1.pmtiles --layer-id kr-landcover
"""
from __future__ import annotations

import argparse
import concurrent.futures
import gzip
import importlib.util
import math
import os
import sys
from pathlib import Path

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_bounds
from rasterio.vrt import WarpedVRT

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("demb", HERE / "build-kr-dem-pmtiles.py")
demb = importlib.util.module_from_spec(_spec)
sys.modules["demb"] = demb
_spec.loader.exec_module(demb)

SRC = "/vsicurl/https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_{ns}{lat:02d}{ew}{lon:03d}_Map.tif"
ENV = dict(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MULTIRANGE="YES", GDAL_HTTP_MERGE_CONSECUTIVE_RANGES="YES",
           GDAL_HTTP_MAX_RETRY="5", GDAL_HTTP_RETRY_DELAY="2", VSI_CACHE="TRUE", GDAL_CACHEMAX=256)
MERC = 20037508.342789244
TS = 256
BLOCK = 4   # 원본을 한 번에 읽는 타일 묶음(한 변)
LUT = np.zeros(256, np.uint8)
for code, idx in {10: 1, 20: 2, 30: 3, 40: 4, 50: 5, 60: 6, 70: 7, 80: 8, 90: 9, 95: 1, 100: 10}.items():
    LUT[code] = idx


def source_names(west, south, east, north):
    for la in range(math.floor(south / 3) * 3, math.floor(north / 3) * 3 + 1, 3):
        for lo in range(math.floor(west / 3) * 3, math.floor(east / 3) * 3 + 1, 3):
            yield SRC.format(ns="N" if la >= 0 else "S", lat=abs(la), ew="E" if lo >= 0 else "W", lon=abs(lo))


def exists(url: str) -> bool:
    try:
        with rasterio.Env(**ENV), rasterio.open(url):
            return True
    except rasterio.errors.RasterioIOError as e:
        if "404" in str(e) or "not exist" in str(e) or "not recognized" in str(e):
            return False   # 바다뿐인 칸은 원본이 없음
        raise


def lonlat(z, x, y):
    n = 1 << z
    return x / n * 360 - 180, math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))


def read_block(z, bx, by, sources):
    """타일 (bx..bx+BLOCK-1, by..) 를 한 장의 종류 배열로. 자료가 없으면 None."""
    step = 2 * MERC / (1 << z)
    left, top = -MERC + bx * step, MERC - by * step
    size = TS * BLOCK
    tr = from_bounds(left, top - step * BLOCK, left + step * BLOCK, top, size, size)
    out = np.zeros((size, size), np.uint8)
    w, n = lonlat(z, bx, by)
    e, s = lonlat(z, bx + BLOCK, by + BLOCK)
    with rasterio.Env(**ENV):
        for url in source_names(w, s, e - 1e-9, n - 1e-9):
            if url not in sources:
                continue
            with rasterio.open(url) as src, WarpedVRT(src, crs="EPSG:3857", transform=tr, width=size, height=size,
                                                      resampling=Resampling.mode if z > 11 else Resampling.nearest) as vrt:
                a = vrt.read(1)
            out = np.where(out == 0, a, out)
    return LUT[out] if out.any() else None


def run(job):
    z, bx, by, sources = job
    a = read_block(z, bx, by, sources)
    if a is None:
        return []
    res = []
    for j in range(BLOCK):
        for i in range(BLOCK):
            t = a[j * TS:(j + 1) * TS, i * TS:(i + 1) * TS]
            if np.any((t != 0) & (t != 8)):
                res.append(((z, bx + i, by + j), gzip.compress(t.tobytes(), 9, mtime=0)))
    return res


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bbox", required=True, action="append", help="minLon,minLat,maxLon,maxLat (여러 번 가능)")
    ap.add_argument("--out", required=True)
    ap.add_argument("--layer-id", required=True)
    ap.add_argument("--priority", type=int, default=100)
    ap.add_argument("--workers", type=int, default=max(2, (os.cpu_count() or 4) - 2))
    a = ap.parse_args()
    boxes = [tuple(float(v) for v in b.split(",")) for b in a.bbox]
    names = {u for b in boxes for u in source_names(*b)}
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        sources = {u for u, ok in zip(names, pool.map(exists, names)) if ok}
    print(f"[lc] 원본 {len(sources)}/{len(names)}장", flush=True)
    jobs = set()
    for w, s, e, n in boxes:
        for z in (9, 11, 13):
            x0, y0 = demb.lonlat_to_tile_xy(w, n, z)
            x1, y1 = demb.lonlat_to_tile_xy(e, s, z)
            jobs |= {(z, bx * BLOCK, by * BLOCK) for by in range(y0 // BLOCK, y1 // BLOCK + 1) for bx in range(x0 // BLOCK, x1 // BLOCK + 1)}
    tiles = {}
    with concurrent.futures.ProcessPoolExecutor(a.workers) as pool:
        for i, part in enumerate(pool.map(run, [(*j, sources) for j in sorted(jobs)]), 1):
            tiles.update(part)
            if i % 50 == 0 or i == len(jobs):
                print(f"[lc] {i}/{len(jobs)} 묶음, {len(tiles)}장, {sum(map(len, tiles.values())) / 1e6:.0f} MB", flush=True)
    bbox = (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))
    target = Path(a.out)
    demb.write_pmtiles_v3(target, tiles, bbox, 9, 13, metadata={
        "name": a.layer_id, "format": "raw-u8-256", "encoding": "worldcover-index",
        "attribution": "© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium",
    })
    # 헤더의 타일 압축(98) = gzip(2), 타일 종류(99) = 알 수 없음(0). 앱의 pmtiles 라이브러리가 알아서 풉니다.
    with open(target, "r+b") as f:
        f.seek(98)
        f.write(bytes([2, 0]))
    demb.merge_manifest(target.parent / "manifest.json", {
        "id": a.layer_id, "kind": "landcover", "url": f"./{target.name}", "bbox": [round(v, 5) for v in bbox],
        "minZoom": 9, "maxZoom": 13, "version": "v1", "priority": a.priority,
    })
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
