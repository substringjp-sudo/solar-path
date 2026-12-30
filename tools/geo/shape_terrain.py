#!/usr/bin/env python3
"""
shape_terrain.py — 지형을 한 번에 다듬습니다: **건물 지우기 → 도로 다듬기 → 물길 깎기**.

지역은 regions.json 의 `terrain` 절에서 읽습니다. 새 지역은 거기에 몇 줄을 더하거나 --bbox · --from 으로 바로 돌립니다.

  uv run --with numpy --with scipy --with pillow python tools/geo/shape_terrain.py kr-seoul
  uv run --with numpy --with scipy --with pillow python tools/geo/shape_terrain.py kr-daegu --from kr --bbox 128.4,35.7,128.8,36.0

  --from: 지도 원본(OSM pbf)과 건물 타일을 빌려 올 나라 · 권역(regions.json 의 mvt 절). 여러 번 돌려도 건물 단계는 이어서 합니다.

나오는 것: 바뀐 타일만 담은 PMTiles(kind = dem-rivers). 앱은 `rivers` 를 켰을 때 이 층을 먼저 읽습니다.
차례가 이런 까닭: 도로 높이는 건물이 지워진 땅에서 읽어야 하고, 물은 마지막이라야 도로가 강을 메우지 않습니다.
"""
from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))
import bare_earth  # noqa: E402
import carve_rivers  # noqa: E402
import grade_roads  # noqa: E402

demb = carve_rivers.demb
MAX_CELLS = 60e6      # 이보다 넓으면 메모리(16 GB)가 모자랍니다: 도시권으로 나눠 돌립니다
EDGE_M = 400.0        # 구역 가장자리에서 원래 땅으로 돌아오는 폭(이웃 타일과 턱이 지지 않게)
Z = 13


def region_config(a) -> dict:
    reg = json.loads((HERE / "regions.json").read_text(encoding="utf8"))
    regions = reg["regions"]
    cfg = regions.get(a.region, {})
    t = cfg.get("terrain", {})
    src_key = a.source or t.get("from") or a.region
    src = regions.get(src_key, {}).get("mvt")
    bbox = [float(v) for v in a.bbox.split(",")] if a.bbox else cfg.get("bbox")
    if not src or not bbox:
        raise SystemExit(f"'{a.region}': regions.json 에 없으면 --from(지도 자료가 있는 권역)과 --bbox 가 필요합니다.")
    return {
        "bbox": tuple(bbox),
        "pbf": ROOT / ".cache/osm-extract" / src["pbfFilename"], "pbf_url": src["pbfUrl"],
        "buildings": Path(a.buildings) if a.buildings else ROOT / reg["outDir"] / src["filename"],
        "bare": Path(a.bare) if a.bare else ROOT / ".cache/dem-bare" / t.get("bareCache", src_key.split("-")[0]),
        "id": f"{a.region}-terrain", "file": f"{a.region.replace('-', '_')}_terrain_v1.pmtiles",
    }


def remove_buildings(c) -> None:
    """건물 지우기. 끝낸 묶음은 건너뛰므로, 묶음(4×4장)이 잘리지 않게 범위를 바깥으로 맞춥니다."""
    b, n = bare_earth.BLOCK, 1 << Z
    w, s, e, nn = c["bbox"]
    x0, y0 = demb.lonlat_to_tile_xy(w, nn, Z)
    x1, y1 = demb.lonlat_to_tile_xy(e, s, Z)
    x0, y0, x1, y1 = x0 // b * b, y0 // b * b, x1 // b * b + b, y1 // b * b + b
    lon = lambda x: x / n * 360 - 180
    lat = lambda y: math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    q = 1e-6
    box = f"{lon(x0) + q},{lat(y1) + q},{lon(x1) - q},{lat(y0) - q}"
    subprocess.run([sys.executable, str(HERE / "bare_earth.py"), f"--bbox={box}", "--buildings", str(c["buildings"]),
                    "--out", str(c["bare"]), "--cache-dir", str(ROOT / ".cache/terrarium")], check=True)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region", help="regions.json 의 키, 또는 새 이름(--bbox · --from 과 함께)")
    ap.add_argument("--bbox", help="minLon,minLat,maxLon,maxLat")
    ap.add_argument("--from", dest="source", help="지도 · 건물 자료를 빌릴 권역 키(kr, hk, tw, jp-kanto …)")
    ap.add_argument("--steps", default="buildings,roads,rivers")
    ap.add_argument("--out", default=".cache/geo-trial", help="PMTiles 와 manifest.json 을 둘 폴더")
    ap.add_argument("--buildings", help="건물 층이 든 지도 타일(기본: regions.json 의 파일)")
    ap.add_argument("--bare", help="'건물 지운 타일'을 둘 폴더(기본: .cache/dem-bare/<나라>)")
    ap.add_argument("--debug", help="단계별 높이 격자(npz)")
    a = ap.parse_args()
    steps = set(a.steps.split(","))
    if steps - {"buildings", "roads", "rivers"}:
        raise SystemExit("--steps 는 buildings,roads,rivers 가운데서 고릅니다.")
    c = region_config(a)
    bbox = c["bbox"]
    t0 = time.time()

    x0, y0 = demb.lonlat_to_tile_xy(bbox[0], bbox[3], Z)
    x1, y1 = demb.lonlat_to_tile_xy(bbox[2], bbox[1], Z)
    cells = (x1 - x0 + 1) * (y1 - y0 + 1) * 256 ** 2
    if cells > MAX_CELLS:
        raise SystemExit(f"너무 넓습니다({cells / 1e6:.0f}M 칸 > {MAX_CELLS / 1e6:.0f}M). 도시권으로 나눠 주세요(서울권 1.0°×0.6° 가 약 26M).")
    if not c["pbf"].exists():
        c["pbf"].parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["curl", "-L", "--fail", "-o", str(c["pbf"]), c["pbf_url"]], check=True)

    if "buildings" in steps:
        if not c["buildings"].exists():
            raise SystemExit(f"건물 타일이 없습니다: {c['buildings']} — build-region.py <권역> --layers mvt 를 먼저 돌려 주세요.")
        remove_buildings(c)
    g = carve_rivers.Grid(bbox, Z, c["bare"], ROOT / ".cache/terrarium")
    print(f"[shape] {a.region} 격자 {g.h.shape[1]}×{g.h.shape[0]}, 한 칸 {g.px:.1f} m ({time.time() - t0:.0f}초)", flush=True)

    out, core, table = g.h.copy(), None, None
    if "roads" in steps:
        out, core, table = grade_roads.grade(g, bbox, c["pbf"], carve_rivers.osm)
        print(f"[shape] 도로 끝({time.time() - t0:.0f}초)", flush=True)
    roads_only, wet = out, None
    if "rivers" in steps:
        out, wet = carve_rivers.carve(g, bbox, c["pbf"], graded=out, keep=core)
        print(f"[shape] 물길 끝({time.time() - t0:.0f}초)", flush=True)

    H, W = g.h.shape
    edge = np.minimum(np.minimum.outer(np.arange(H), np.arange(W)), np.minimum.outer(np.arange(H)[::-1], np.arange(W)[::-1]))
    out = g.h + (out - g.h) * np.clip(edge * g.px / EDGE_M, 0, 1).astype(np.float32)

    if table is not None:
        print("[shape] 도로 전", grade_roads.road_stats(g.h, table))
        print("[shape] 도로 후", grade_roads.road_stats(out, table))
    if wet is not None:
        # 앱은 기울기 0.06~0.16 에서 물을 지웁니다(flatWaterGuard) — 물 칸 가운데 지워질 몫
        for name, h in (("전", g.h), ("후", out)):
            gy, gx = np.gradient(h, g.px)
            s = np.hypot(gx, gy)[wet]
            print(f"[shape] 물 칸 기울기 0.11 넘음 {name}: {(s > 0.11).mean() * 100:.1f} %")
    if a.debug:
        np.savez(a.debug, bare=g.h, roads=roads_only, out=out, core=core if core is not None else 0, wet=wet if wet is not None else 0,
                 x0=g.x0, y0=g.y0, z=g.z, px=g.px)
    # 같은 자리의 예전 물길 시험판(우선순위 100)보다 먼저 읽히게
    carve_rivers.write_layer(g, out, bbox, ROOT / a.out / c["file"], c["id"], 120)
    print(f"[shape] 끝 {time.time() - t0:.0f}초")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
