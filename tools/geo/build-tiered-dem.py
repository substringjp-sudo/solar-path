#!/usr/bin/env python3
"""
build-tiered-dem.py — 거리별로 자세함을 나눈 지형(일본, 맨땅 자료 Mapterhorn).

  줌 13 (약 16 m)  3 km 안: 도로 · 물길 둘레만 깎고, 깎은 자리는 그 안에서 원래 땅으로 돌아옴
  줌 12 · 11 (31 · 62 m)  깎지 않은 땅. 앱은 줌 12 를 3~8 km 고리로 씀(`demRing.ts`)
  줌 9 (250 m, `dem-far`)  그 너머 55 km 까지. 깎지 않음, 바다 깊이는 지금 층의 값
맨땅이라 건물 지우기 · Copernicus 단계가 없습니다(build-unified-dem.py 보다 짧음).

줄이기는 칸 평균이 아니라 `fit`: 앱처럼 펼쳤을 때(쌍선형) 원래 땅과 가장 가까워지는 값.
평균은 능선을 깎아 해가 산에 걸리는 시각이 어긋남. 용량은 같음.

사용(도시 하나): python3 tools/geo/build-tiered-dem.py --bbox W,S,E,N --pbf X.osm.pbf --cache DIR --out DIR --name numazu --rev 1
권역 통째: 위에 --poly 권역.poly --workers 2 를 더함(보통은 update-all.py 가 부름). 줌 9 타일(약 63 km)씩 나눠 구워 메모리가 권역 크기와 무관하고,
  끝난 덩이는 --parts 폴더에 남아 끊겨도 이어서 합니다. 권역 선에 닿는 줌 11 칸만 구우며, 그 칸들을 목록의 `cells` 에 적습니다.
"""
from __future__ import annotations

import argparse
import gzip
import importlib.util
import json
import math
import multiprocessing
import pickle
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor, as_completed
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import carve_rivers  # noqa: E402
import fine_dem  # noqa: E402
import grade_roads  # noqa: E402
import region_cells  # noqa: E402


def load(name: str, file: str):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


unified = load("unified_dem", "build-unified-dem.py")
far = load("far_dem", "build-far-dem-pmtiles.py")
demb = unified.demb
TS = 256
Z = 13
FAR_LAYER = "https://geo.pplaner.com/geo/far_dem_fix_v1.pmtiles"
SEA_SUB = 4             # 해안선을 칸의 몇 분의 1 로 그릴지(약 4 m)
SEA_LID_M = 5.0         # 바다 쪽이라도 이보다 높으면 자료끼리 어긋난 절벽 · 새 매립지로 보고 그대로 둠
LAND_MIN = 0.25         # 줄이다가 낮은 뭍이 바다(0 이하)로 넘어가지 않게


def block_mean(a: np.ndarray, f: int) -> np.ndarray:
    return a.reshape(a.shape[0] // f, f, a.shape[1] // f, f).mean((1, 3))


def spread(a: np.ndarray, f: int) -> np.ndarray:
    return ndimage.zoom(a, f, order=1, mode="nearest", grid_mode=True)


def fit(a: np.ndarray, f: int, rounds: int = 6) -> np.ndarray:
    """f 배로 줄인 값. 펼친 것과 원래의 차를 되돌려 더해 가며 맞춥니다."""
    out = block_mean(a, f)
    for _ in range(rounds):
        out = out + block_mean(a - spread(out, f), f)
    land = block_mean((a > fine_dem.SEA_M).astype(np.float32), f) >= 0.5
    return np.where(land, np.maximum(out, LAND_MIN), np.minimum(out, 0.0)).astype(np.float32)


def read(src: fine_dem.Source, x0: int, y0: int, nx: int, ny: int, holes: bool = False) -> np.ndarray:
    """줌 13 타일 범위(짝수로 맞춘 값)의 높이. 자료가 없는 바다는 0(holes 면 NaN)."""
    assert not (x0 | y0 | nx | ny) & 1
    keys = [(x, y) for y in range(y0 // 2, (y0 + ny) // 2) for x in range(x0 // 2, (x0 + nx) // 2)]
    h = np.zeros((ny * TS, nx * TS), np.float32)
    with ThreadPoolExecutor(16) as pool:
        for (x, y), t in zip(keys, pool.map(lambda k: src.tile(*k), keys)):
            r, c = (y * 2 - y0) * TS, (x * 2 - x0) * TS
            h[r:r + 512, c:c + 512] = t
    return h if holes else np.nan_to_num(h, nan=0.0)


class Ground(carve_rivers.Grid):
    def __init__(self, h: np.ndarray, x0: int, y0: int):
        self.z, self.x0, self.y0 = Z, x0, y0
        self.ny, self.nx = h.shape[0] // TS, h.shape[1] // TS
        self.x1, self.y1 = x0 + self.nx - 1, y0 + self.ny - 1
        w, s, e, n = unified.tile_range_bbox(Z, x0, y0, self.x1, self.y1)
        self.bbox = (w + 1e-6, s + 1e-6, e - 1e-6, n - 1e-6)
        self.px = 40075016.686 * math.cos(math.radians((s + n) / 2)) / (1 << Z) / TS
        self.trust = ~np.isnan(h)           # 잰 칸. 바다보다 낮은 땅(도쿄 고토 −2 m)도 잰 땅이라 높이로 거르지 않음
        self.h = np.nan_to_num(h, nan=0.0)


def sea_cells(g: Ground, pbf: Path) -> np.ndarray:
    """지도 해안선의 바다 쪽이 절반 넘는 칸. 안벽으로 둘러싼 항구는 물 도형이 없고 해안선뿐이며, 맨땅 자료는 이런 좁은 물을 옆 땅 높이로 메워 둠.

    해안선을 벽으로 세우고, 벽으로 나뉜 구역마다 해안선의 오른쪽(OSM 규칙: 바다)에 놓인 횟수가 왼쪽보다 많으면 바다."""
    H, W = g.h.shape
    im = Image.new("L", (W * SEA_SUB, H * SEA_SUB), 1)
    d, right, left = ImageDraw.Draw(im), [], []
    with tempfile.TemporaryDirectory() as td:
        for _, geo in carve_rivers.osm(pbf, g.bbox, ["w/natural=coastline"], "linestring", Path(td), "coast"):
            p = g.xy(geo["coordinates"]) * SEA_SUB
            d.line([tuple(v) for v in p], fill=0, width=1)
            v = np.diff(p, axis=0)
            size = np.hypot(v[:, 0], v[:, 1])
            ok = size > 1
            mid, nrm = ((p[1:] + p[:-1]) / 2)[ok], (v[ok] / size[ok, None])[:, ::-1] * [-1, 1]    # 화면 좌표(y 아래)에서 진행 방향의 오른쪽
            right.append(mid + 2.5 * nrm)
            left.append(mid - 2.5 * nrm)
    if not right:
        return np.zeros((H, W), bool)
    lab, n = ndimage.label(np.asarray(im))

    def votes(pts):
        q = np.floor(np.concatenate(pts)).astype(int)
        q = q[(q >= 0).all(1) & (q[:, 0] < W * SEA_SUB) & (q[:, 1] < H * SEA_SUB)]
        return np.bincount(lab[q[:, 1], q[:, 0]], minlength=n + 1)

    # 진짜 바다는 거의 모든 해안선의 오른쪽. OSM 원본이 권역 끝에서 잘려 해안선에 틈이 나면 바다와 뭍이 한 구역이 되고 양쪽 표가 비슷해짐 → 손대지 않음
    sea = votes(right) > 3 * votes(left)
    sea[0] = False
    return block_mean(sea[lab].astype(np.float32), SEA_SUB) > 0.5


# 물길 · 도로 · 해안선 단계가 읽는 것 모두(carve_rivers · grade_roads · sea_cells 의 거르기 조건을 더한 것)
OSM_NEEDS = ["w/highway", "w/bridge", "w/waterway", "nw/waterway", "w/natural=coastline", "a/natural=water", "a/waterway", "a/place=island,islet"]


def write(path: Path, tiles: dict, bbox, z0: int, z1: int, meta: dict, entry: dict) -> None:
    demb.write_pmtiles_v3(path, tiles, bbox, z0, z1, metadata=meta)
    demb.merge_manifest(path.parent / "manifest.json", {
        **entry, "url": f"./{path.name}", "bbox": [round(v, 5) for v in bbox], "minZoom": z0, "maxZoom": z1})
    print(f"[tiered] {path.name}: {len(tiles)}장 {path.stat().st_size / 1e6:.2f} MB", flush=True)


def far_tiles(src: fine_dem.Source, cx: int, cy: int, n: int, base: str, pad: int = 0) -> dict:
    """줌 9 타일 (cx, cy) 부터 n×n 장. pad = 둘레로 더 읽는 줌 13 타일(이웃 칸까지 보고 줄이게)."""
    f, arc, out = 1 << (Z - 9), far.Archive(base), {}
    h = fit(read(src, cx * f - pad, cy * f - pad, n * f + 2 * pad, n * f + 2 * pad), f)
    o = pad * TS // f
    for j in range(n):
        for i in range(n):
            x, y = cx + i, cy + j
            new = h[o + j * TS:o + (j + 1) * TS, o + i * TS:o + (i + 1) * TS]
            old = far.elevation(arc.tile(9, x, y) or far.get(far.AWS.format(9, x, y)))
            # 바다는 깊이가 든 지금 값 그대로(물빛 · 바다 판정이 안 바뀌게)
            v = np.where((new <= fine_dem.SEA_M) & (old <= far.SEA_MAX), old, np.maximum(new, LAND_MIN))
            out[9, x, y] = gzip.compress(far.encode(far.quantize(v, 9), far.STEP[9]), 9, mtime=0)
    return out


def near_tiles(src: fine_dem.Source, pbf: Path, x0: int, y0: int, nx: int, ny: int, p: int) -> dict:
    """줌 13 타일 범위(줌 11 경계에 맞춘 값)의 줌 13 · 12 · 11. bare = 땅의 90 % 이상이 잰 값인 줌 13 타일."""
    t0, took = time.time(), {}

    def lap(k: str) -> None:
        nonlocal t0
        took[k] = round(time.time() - t0, 1)
        t0 = time.time()

    h = read(src, x0 - p, y0 - p, nx + 2 * p, ny + 2 * p, holes=True)
    lap("받기")
    if not np.nanmax(h, initial=-1) > 0:        # 땅이 없는 먼바다
        flat = {z: unified.encode_tile_png(np.zeros((TS, TS), np.float32), quantize_step=4 if z > 11 else 2) for z in (13, 12, 11)}
        tiles = {(z, x, y): flat[z] for z in (13, 12, 11) for x in range(x0 >> (Z - z), (x0 + nx) >> (Z - z)) for y in range(y0 >> (Z - z), (y0 + ny) >> (Z - z))}
        return {"tiles": tiles, "bare": [[x0 + i, y0 + j] for j in range(ny) for i in range(nx)], "carved": 0, "same": nx * ny, "took": took, "land": False}
    g = Ground(h, x0 - p, y0 - p)
    sea = sea_cells(g, pbf) & (g.h < SEA_LID_M)
    filled = sea & (g.h > 0)
    g.h[filled] = 0.0
    g.trust &= ~sea
    lap("해안선")
    shaped, roads, _ = grade_roads.grade(g, g.bbox, pbf, carve_rivers.osm)
    lap("도로")
    shaped, _ = carve_rivers.carve(g, g.bbox, pbf, graded=shaped, keep=roads)
    lap("물길")

    tiles, bare, same = {}, [], 0
    for z in (13, 12, 11):
        f = 1 << (Z - z)
        # 펼칠 때 이웃 칸을 쓰므로 둘레까지 줄인 다음 안쪽만 자름
        full = g.h if f == 1 else fit(g.h[:, :] if p % f == 0 else np.pad(g.h, ((f - p % f) * TS), mode="edge"), f)
        off = (p if p % f == 0 else p + f - p % f) * TS // f
        src_h = shaped if z == Z else full
        for j in range(ny // f):
            for i in range(nx // f):
                box = np.s_[off + j * TS:off + (j + 1) * TS, off + i * TS:off + (i + 1) * TS]
                v = src_h[box]
                tiles[z, x0 // f + i, y0 // f + j] = unified.encode_tile_png(v, quantize_step=4 if z > 11 else 2)
                if z == Z:
                    land = ~sea[box]
                    same += int((np.abs(v - g.h[box]) < 0.13).all())
                    if (g.trust[box] & land).sum() >= 0.9 * land.sum():
                        bare.append([x0 + i, y0 + j])
    lap("줄이기 · 저장")
    d = np.abs(shaped - g.h)[p * TS:-p * TS, p * TS:-p * TS]
    return {"tiles": tiles, "bare": bare, "carved": int((d >= 0.13).sum()), "same": same, "filled": int(filled.sum()), "took": took, "land": True}


def near_entry(a, out: dict, bbox, cells: dict | None) -> None:
    near13, bare = [(x, y) for z, x, y in out["tiles"] if z == Z], {tuple(v) for v in out["bare"]}
    write(a.out / f"{a.name}_dem_v{a.rev}.pmtiles", out["tiles"], bbox, 11, 13,
          {"name": f"{a.name}-dem", "format": "png", "encoding": "terrarium", "attribution": fine_dem.CREDIT, "bareZoom": Z, "bareTiles": out["bare"]},
          {"id": a.layer_id or f"{a.name}-dem", "kind": "dem", "version": f"v{a.rev}", "priority": a.priority,
           # 앱의 땅 다듬기가 맨땅에서 "건물 높이 지우기"를 건너뛰게(geoTileRouter.ts isBareDemTile)
           "bare": bool(bare), "notBare": [[x, y] for x, y in sorted(near13, key=lambda k: (k[1], k[0])) if (x, y) not in bare],
           **({"cells": cells} if cells else {})})


def far_entry(a, tiles: dict) -> None:
    xs, ys = [k[1] for k in tiles], [k[2] for k in tiles]
    fp = a.out / f"{a.name}_far_dem_v{a.rev}.pmtiles"
    write(fp, tiles, unified.tile_range_bbox(9, min(xs), min(ys), max(xs), max(ys)), 9, 9,
          {"name": f"{a.name}-far-dem", "format": "fdm1", "type": "overlay", "attribution": fine_dem.CREDIT},
          {"id": a.far_layer_id or f"{a.name}-far-dem", "kind": "dem-far", "source": a.far_base.split("/")[-1], "version": f"v{a.rev}", "priority": a.far_priority or a.priority})
    with open(fp, "r+b") as fh:      # tileCompression = gzip, tileType = 모름
        fh.seek(98)
        fh.write(bytes([2, 0]))


def bake_part(cache: str, pbf: str, part: str, want: list, p: int, base: str) -> str:
    """줌 9 타일 하나. want = 그 안에서 구울 줌 11 칸."""
    out = Path(part)
    src = fine_dem.Source(Path(cache))
    x0, y0 = min(x for x, _ in want), min(y for _, y in want)
    nx, ny = max(x for x, _ in want) - x0 + 1, max(y for _, y in want) - y0 + 1
    r = near_tiles(src, Path(pbf), x0 * 4, y0 * 4, nx * 4, ny * 4, p)
    keep = set(want)
    inside = lambda z, x, y: (x >> (z - 11), y >> (z - 11)) in keep  # noqa: E731
    r["tiles"] = {k: v for k, v in r["tiles"].items() if inside(*k)}
    r["bare"] = [b for b in r["bare"] if inside(Z, *b)]
    r["far"] = far_tiles(src, want[0][0] >> 2, want[0][1] >> 2, 1, base, pad=2) if r["land"] else {}
    tmp = out.with_suffix(".tmp")
    tmp.write_bytes(pickle.dumps(r))
    tmp.replace(out)
    return f"{out.stem} {'땅' if r['land'] else '바다'} 줌13 {nx * ny * 16}장 {json.dumps(r['took'], ensure_ascii=False)}"


def bake_region(a, bbox) -> None:
    rings = region_cells.read_poly(a.poly)
    cells = region_cells.cells(rings, bbox, 11)
    if not cells:
        raise SystemExit("권역 선이 --bbox 안에 없음")
    a.parts.mkdir(parents=True, exist_ok=True)
    pbf = a.parts / "needs.osm.pbf"             # 덩이마다 큰 원본을 처음부터 훑지 않게 쓸 것만 먼저 모음
    if not pbf.exists():
        tmp = a.parts / "needs.tmp.osm.pbf"
        subprocess.run(["osmium", "tags-filter", str(a.pbf), *OSM_NEEDS, "-o", str(tmp), "--overwrite"], check=True)
        tmp.replace(pbf)
    jobs: dict = {}
    for c in sorted(cells):
        jobs.setdefault((c[0] >> 2, c[1] >> 2), []).append(c)
    todo = [(k, w) for k, w in jobs.items() if not (a.parts / f"{k[0]}_{k[1]}.part").exists()]
    print(f"[tiered] 덩이 {len(jobs)}개 가운데 {len(todo)}개 구움, 줌 11 칸 {len(cells)}", flush=True)
    # 덩이 하나가 2~3 GB 까지 쓰므로 매번 새 프로세스
    with ProcessPoolExecutor(a.workers, mp_context=multiprocessing.get_context("spawn"), max_tasks_per_child=1) as pool:
        runs = [pool.submit(bake_part, str(a.cache), str(pbf), str(a.parts / f"{k[0]}_{k[1]}.part"), w, a.pad, a.far_base) for k, w in todo]
        try:
            for i, r in enumerate(as_completed(runs), 1):
                print(f"[tiered] {i}/{len(todo)} {r.result()}", flush=True)
        except BaseException:
            pool.shutdown(wait=False, cancel_futures=True)
            raise
    out, far_out = {"tiles": {}, "bare": []}, {}
    for k in jobs:
        r = pickle.loads((a.parts / f"{k[0]}_{k[1]}.part").read_bytes())
        out["tiles"].update(r["tiles"])
        out["bare"] += r["bare"]
        far_out.update(r["far"])
    xs, ys = [x for x, _ in cells], [y for _, y in cells]
    near_entry(a, out, unified.tile_range_bbox(11, min(xs), min(ys), max(xs), max(ys)), region_cells.pack_cells(cells, 11))
    far_entry(a, far_out)
    shutil.rmtree(a.parts)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bbox", required=True)
    ap.add_argument("--pbf", required=True, type=Path)
    ap.add_argument("--cache", required=True, type=Path, help="받은 Mapterhorn 타일")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--name", required=True)
    ap.add_argument("--rev", type=int, default=1)
    ap.add_argument("--priority", type=int, default=500)
    ap.add_argument("--pad", type=int, default=2, help="둘레로 더 읽는 줌 13 타일(짝수)")
    ap.add_argument("--poly", type=Path, help="권역 선(.poly). 주면 덩이로 나눠 권역 통째를 구움")
    ap.add_argument("--parts", type=Path, help="--poly: 끝난 덩이를 둘 폴더(이어하기)")
    ap.add_argument("--workers", type=int, default=2, help="--poly: 함께 굽는 덩이 수(하나에 2~3 GB)")
    ap.add_argument("--layer-id")
    ap.add_argument("--far-layer-id")
    ap.add_argument("--far-base", default=FAR_LAYER, help="지금 서버 목록에 있는 먼 산 고도(far-dem-fix) 파일")
    ap.add_argument("--far-priority", type=int)
    a = ap.parse_args()
    w, s, e, n = map(float, a.bbox.split(","))
    a.out.mkdir(parents=True, exist_ok=True)
    if a.poly:
        a.parts = a.parts or a.out / f"{a.name}.parts"
        bake_region(a, (w, s, e, n))
        return 0
    src = fine_dem.Source(a.cache)
    # 줌 11 타일 경계에 맞춰야 줌 11 까지 빈 자리 없이 만들어짐
    x0, y0 = demb.lonlat_to_tile_xy(w, n, 11)
    x1, y1 = demb.lonlat_to_tile_xy(e, s, 11)
    x0, y0, nx, ny = x0 * 4, y0 * 4, (x1 - x0 + 1) * 4, (y1 - y0 + 1) * 4
    r = near_tiles(src, a.pbf, x0, y0, nx, ny, a.pad)
    print(f"[tiered] 깎은 칸 {r['carved'] / (nx * ny * TS * TS) * 100:.1f} % · 손대지 않은 줌 13 타일 {r['same']}/{nx * ny} · 땅으로 메워져 있던 바다 칸 {r.get('filled', 0)}", flush=True)
    near_entry(a, r, unified.tile_range_bbox(Z, x0, y0, x0 + nx - 1, y0 + ny - 1), None)
    cx, cy = demb.lonlat_to_tile_xy((w + e) / 2, (s + n) / 2, 9)     # 앱이 먼 땅으로 쓰는 3×3 장
    far_entry(a, far_tiles(src, cx - 1, cy - 1, 3, a.far_base))
    print("[tiered] 걸린 시간(초) " + json.dumps(r["took"], ensure_ascii=False), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
