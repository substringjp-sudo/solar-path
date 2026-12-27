#!/usr/bin/env python3
"""
fix-far-dem.py — 먼 땅(줌 7~10) 공개 고도 타일에서 **가짜 봉우리 · 구덩이**를 찾아 고친 타일만 모읍니다.

앱은 약 3 km 너머를 줌 7~10 AWS Terrarium 타일로 그리는데, 그 안에 실제로 없는 수백~천 m 봉우리가 섞여 있습니다
(도쿄만 1,767 m, 고베 앞바다 487 m). 독립된 자료인 Copernicus GLO-90(전 세계, 빠진 나라 없음)과 비교합니다.

규칙: 넓은 칸의 평균 높이는 둘레 실제 최고점보다 높을 수 없습니다. 둘레 --radius 안 최고 + --margin 보다 높으면 가짜 봉우리,
      최저 - --margin 보다 낮으면 가짜 구덩이(물이 섞인 둘레는 바닥 깊이가 정상이라 뺌).
고침: 걸린 화소와 거기 이어진 비탈만 — 땅은 Copernicus 평균, 바다는 둘레의 원래 깊이로 메움. 나머지 화소는 원본 바이트 값 그대로.

  uv run --with numpy --with scipy --with pillow --with rasterio python tools/geo/fix-far-dem.py --regions kr,jp --out .cache/far-dem/out
줌 7 타일 하나(약 280 km)씩 처리하므로 메모리 · 디스크가 지역 크기와 무관합니다. 결과를 서버 목록에 넣는 일은 하지 않습니다.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import importlib.util
import io
import json
import math
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import binary_dilation, binary_propagation, distance_transform_edt, label, map_coordinates, maximum_filter, minimum_filter

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
_spec = importlib.util.spec_from_file_location("demb", HERE / "build-kr-dem-pmtiles.py")
demb = importlib.util.module_from_spec(_spec)
sys.modules["demb"] = demb
_spec.loader.exec_module(demb)

AWS = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
COP = "https://copernicus-dem-90m.s3.amazonaws.com/{0}/{0}.tif"
ZB, ZR = 7, 11          # 처리 덩이 줌 · 기준 자료를 펴는 줌
PAD = 32                # 기준 격자 둘레 여유(줌 10 화소)
EARTH = 40075016.686


def get(url: str, dst: Path) -> bytes | None:
    """받아서 저장. 404(바다)는 빈 파일로 적어 다시 묻지 않음. 그 밖의 실패는 예외 — 바다로 오해하지 않게."""
    if dst.exists():
        return dst.read_bytes() or None
    for k in range(4):
        try:
            data = urllib.request.urlopen(url, timeout=60).read()
            break
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                data = b""
                break
            err = e
        except Exception as e:  # noqa: BLE001
            err = e
        time.sleep(1 + 2 * k)
    else:
        raise RuntimeError(f"{url}: {err}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(".tmp")
    tmp.write_bytes(data)
    tmp.replace(dst)
    return data or None


def decode(png: bytes) -> np.ndarray:
    a = np.asarray(Image.open(io.BytesIO(png)).convert("RGB")).astype(np.float32)
    return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768


def encode(rgb: np.ndarray) -> bytes:
    b = io.BytesIO()
    Image.fromarray(rgb, "RGB").save(b, "PNG", optimize=True)
    return b.getvalue()


def to_rgb(h: np.ndarray) -> np.ndarray:
    v = np.round((h + 32768) * 256).astype(np.int64)
    return np.stack([(v >> 16) & 255, (v >> 8) & 255, v & 255], -1).astype(np.uint8)


def cop_name(la: int, lo: int) -> str:
    return f"Copernicus_DSM_COG_30_{'N' if la >= 0 else 'S'}{abs(la):02d}_00_{'E' if lo >= 0 else 'W'}{abs(lo):03d}_00_DEM"


def reference(bx: int, by: int, cache: Path) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """줌 7 타일 (bx, by) + 둘레 여유의 기준 고도를 줌 10 화소로: (평균, 최고, 최저). 자료 없는 곳 = 바다 0."""
    import rasterio
    f = 1 << (ZR - 10)
    size = (256 * 8 + 2 * PAD) * f
    n = 256 * (1 << ZR)
    px = bx * 256 * (1 << (ZR - ZB)) - PAD * f + np.arange(size) + 0.5
    py = by * 256 * (1 << (ZR - ZB)) - PAD * f + np.arange(size) + 0.5
    lon = px / n * 360 - 180
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * py / n))))
    out = np.zeros((size, size), np.float32)
    cells = [(la, lo) for la in range(math.floor(lat.min()), math.floor(lat.max()) + 1) for lo in range(math.floor(lon.min()), math.floor(lon.max()) + 1)]
    wrap = lambda lo: (lo + 180) % 360 - 180  # noqa: E731
    path = lambda la, lo: cache / "cop90" / f"{cop_name(la, wrap(lo))}.tif"  # noqa: E731
    with cf.ThreadPoolExecutor(8) as ex:
        have = list(ex.map(lambda c: get(COP.format(cop_name(c[0], wrap(c[1]))), path(*c)) is not None, cells))
    for (la, lo), ok in zip(cells, have):
        if not ok:
            continue
        r = np.where((lat >= la) & (lat < la + 1))[0]
        c = np.where((lon >= lo) & (lon < lo + 1))[0]
        if not len(r) or not len(c):
            continue
        with rasterio.open(path(la, lo)) as ds:
            a = ds.read(1)
        rr = (la + 1 - lat[r]) * a.shape[0]
        cc = (lon[c] - lo) * a.shape[1]
        out[np.ix_(r, c)] = map_coordinates(a, np.meshgrid(rr, cc, indexing="ij"), order=1, mode="nearest")
    b = out.reshape(size // f, f, size // f, f)
    return b.mean((1, 3)), b.max((1, 3)), b.min((1, 3))


def reduce_to(ref, z: int):
    """줌 10 기준 → 줌 z (여유 포함)."""
    k = 1 << (10 - z)
    m, hi, lo = ref
    s = m.shape[0] // k
    b = lambda a: a.reshape(s, k, s, k)  # noqa: E731
    return b(m).mean((1, 3)), b(hi).max((1, 3)), b(lo).min((1, 3))


def repair(a: np.ndarray, m: np.ndarray, hi: np.ndarray, lo: np.ndarray, px_m: float, radius: float, margin: float):
    """a: 원본 높이, m/hi/lo: 같은 격자의 기준. → (고친 높이, 바뀐 화소, 봉우리 씨앗, 구덩이 씨앗, 초과 높이)"""
    q = max(1, math.ceil(radius / px_m))
    top, bot = maximum_filter(hi, 2 * q + 1), minimum_filter(lo, 2 * q + 1)
    over = a - top
    peak = over > margin
    pit = (a < bot - margin) & (bot > 1) & (top - bot > 2)     # 물(0 m) · 잔잔한 호수면이 섞인 둘레는 바닥 깊이일 수 있음
    seed = peak | pit
    if not seed.any():
        return a, seed, peak, pit, over
    # 씨앗에 이어진 비탈: 바로 옆 칸까지의 실제 높이 범위를 margin/2 넘게 벗어난 화소만(보통 산비탈의 어긋남은 안 건드림)
    near_hi, near_lo = maximum_filter(hi, 3), minimum_filter(lo, 3)
    skirt = ((a > near_hi + margin / 2) | ((a < near_lo - margin / 2) & (near_lo > 1))) & (distance_transform_edt(~seed) * px_m < 3000)
    bad = binary_dilation(binary_propagation(seed, mask=skirt | seed), iterations=1)
    out = a.copy()
    sea = m <= 0.01
    out[bad & ~sea] = m[bad & ~sea]
    if (bad & sea).any():
        good = ~bad & sea & (a <= 0)
        if good.any():
            ix = distance_transform_edt(~good, return_distances=False, return_indices=True)
            out[bad & sea] = np.minimum(a[tuple(ix)][bad & sea], -1)
        else:
            out[bad & sea] = -1
    return out, bad, peak, pit, over


def ll(z: int, x: float, y: float) -> tuple[float, float]:
    n = 1 << z
    return round(math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n)))), 4), round(x / n * 360 - 180, 4)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--regions", default="", help="regions.json 이름(쉼표). 'jp' 는 jp-* 전부")
    ap.add_argument("--bbox", action="append", default=[], help="minLon,minLat,maxLon,maxLat (여러 번 가능)")
    ap.add_argument("--radius", type=float, default=1500)
    ap.add_argument("--margin", type=float, default=20, help="m. 한국 · 일본에서 정상 땅의 초과는 거의 0, 5 m 를 넘는 화소가 0.005 % 뿐이라 20")
    ap.add_argument("--cache", default=".cache/far-dem")
    ap.add_argument("--out", default=".cache/far-dem/out")
    ap.add_argument("--filename", default="far_dem_fix_v1.pmtiles")
    ap.add_argument("--stats", action="store_true", help="문턱을 정하기 위한 초과 높이 분포만 잼")
    ap.add_argument("--drop-cache", action="store_true", help="덩이가 끝날 때마다 받은 AWS 타일을 지움(넓은 지역용, 기준 자료는 남음)")
    args = ap.parse_args()
    boxes = [tuple(float(v) for v in b.split(",")) for b in args.bbox]
    regs = json.loads((HERE / "regions.json").read_text())["regions"]
    for r in filter(None, args.regions.split(",")):
        sub = [k for k in regs if k.startswith(f"{r}-") and "dem" in regs[k]]
        boxes += [tuple(regs[k]["bbox"]) for k in (sub or [r])]
    if not boxes:
        ap.error("--regions 또는 --bbox")
    cache, out_dir = ROOT / args.cache, ROOT / args.out
    want = {z: {t for b in boxes for t in demb.tiles_for_bbox(b, z)} for z in range(ZB, 11)}
    print(f"[far-dem] 덩이 {len(want[ZB])} · 타일 { {z: len(v) for z, v in want.items()} }", flush=True)
    edges = np.array([0, 5, 10, 15, 20, 30, 40, 60, 100, 200, 500, 1e5])
    hist = {z: np.zeros(len(edges) - 1, np.int64) for z in want}
    total = {z: 0 for z in want}
    fixed: dict[tuple[int, int, int], bytes] = {}
    spots, t0 = [], time.time()
    for i, (bx, by) in enumerate(sorted(want[ZB]), 1):
        ref = reference(bx, by, cache)
        nb = 0
        for z in range(ZB, 11):
            k = 1 << (z - ZB)
            tiles = [(bx * k + x, by * k + y) for y in range(k) for x in range(k) if (bx * k + x, by * k + y) in want[z]]
            if not tiles:
                continue
            m, hi, lo = reduce_to(ref, z)
            p = PAD >> (10 - z)
            with cf.ThreadPoolExecutor(16) as ex:
                pngs = list(ex.map(lambda t: get(AWS.format(z=z, x=t[0], y=t[1]), cache / "aws" / f"{z}_{t[0]}_{t[1]}.png"), tiles))
            a = np.full((256 * k, 256 * k), np.nan, np.float32)
            for (tx, ty), d in zip(tiles, pngs):
                if d is None:
                    continue
                r, c = (ty - by * k) * 256, (tx - bx * k) * 256
                a[r:r + 256, c:c + 256] = decode(d)
            miss = np.isnan(a)
            full = np.where(miss, m[p:-p, p:-p], a)
            full = np.pad(full, p, mode="edge")
            if p:
                full[:p], full[-p:], full[:, :p], full[:, -p:] = m[:p], m[-p:], m[:, :p], m[:, -p:]
            lat = ll(ZB, bx, by + 0.5)[0]
            px_m = EARTH * math.cos(math.radians(lat)) / (256 << z)
            new, bad, peak, pit, over = repair(full, m, hi, lo, px_m, args.radius, args.margin)
            cut = np.s_[p:-p, p:-p] if p else np.s_[:, :]
            ov = np.where(miss, -1, over[cut])
            hist[z] += np.histogram(ov, edges)[0]
            total[z] += int((~miss).sum())
            if args.stats:
                continue
            new, bad, peak, pit = new[cut], bad[cut] & ~miss, peak[cut] & ~miss, pit[cut] & ~miss
            for kind, s in (("봉우리", peak), ("구덩이", pit)):
                L, n = label(s, np.ones((3, 3)))
                for j in range(1, n + 1):
                    rr, cc = np.where(L == j)
                    v = a[rr, cc]
                    q = int(v.argmax() if kind == "봉우리" else v.argmin())
                    la, lon = ll(z, bx * k + (cc[q] + .5) / 256, by * k + (rr[q] + .5) / 256)
                    spots.append({"z": z, "kind": kind, "lat": la, "lon": lon, "m": round(float(v[q]), 1), "ref": round(float(m[cut][rr[q], cc[q]]), 1),
                                  "to": round(float(new[rr[q], cc[q]]), 1), "px": len(rr)})
            for (tx, ty), d in zip(tiles, pngs):
                r, c = (ty - by * k) * 256, (tx - bx * k) * 256
                b = bad[r:r + 256, c:c + 256]
                if d is None or not b.any():
                    continue
                rgb = np.asarray(Image.open(io.BytesIO(d)).convert("RGB")).copy()
                rgb[b] = to_rgb(new[r:r + 256, c:c + 256])[b]
                fixed[(z, tx, ty)] = encode(rgb)
                nb += 1
        print(f"[far-dem] ({i}/{len(want[ZB])}) {bx}/{by} {ll(ZB, bx + .5, by + .5)} 고친 타일 {nb} · {time.time() - t0:.0f}초", flush=True)
        if args.drop_cache:
            for f in (cache / "aws").glob("*.png"):
                f.unlink()
    for z in hist:
        print(f"z{z} 화소 {total[z]:,} | 둘레 최고보다 높은 화소:", " ".join(f"{int(edges[j])}m~:{int(h)}" for j, h in enumerate(hist[z])))
    if args.stats:
        return 0
    out_dir.mkdir(parents=True, exist_ok=True)
    spots.sort(key=lambda s: -abs(s["m"] - s["ref"]))
    (out_dir / "spots.json").write_text(json.dumps(spots, ensure_ascii=False, indent=0))
    bb = (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))
    if fixed:
        demb.write_pmtiles_v3(out_dir / args.filename, fixed, bb, ZB, 10, metadata={
            "name": "far-dem-fix", "format": "png", "encoding": "terrarium", "attribution": "Mapzen/AWS Terrain Tiles; Copernicus GLO-90"})
    print(f"[far-dem] 고친 타일 {len(fixed)}장({ {z: sum(1 for t in fixed if t[0] == z) for z in want} }) · 자리 {len(spots)}곳 → {out_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
