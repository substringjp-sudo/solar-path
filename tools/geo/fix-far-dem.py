#!/usr/bin/env python3
"""
fix-far-dem.py — 먼 땅(줌 7~10) 공개 고도 타일에서 **가짜 봉우리 · 구덩이**를 찾아 고친 타일만 모읍니다.

앱은 약 3 km 너머를 줌 7~10 AWS Terrarium 타일로 그리는데, 그 안에 실제로 없는 수백~천 m 봉우리가 섞여 있습니다
(도쿄만 1,767 m, 고베 앞바다 487 m). 독립된 자료인 Copernicus GLO-90(전 세계, 빠진 나라 없음)과 비교합니다.

규칙: 넓은 칸의 평균 높이는 둘레 실제 최고점보다 높을 수 없습니다. 둘레 --radius 안 최고 + --margin 보다 높으면 가짜 봉우리,
      최저 - --margin 보다 낮으면 가짜 구덩이(물이 섞인 둘레는 바닥 깊이가 정상이라 뺌).
고침: 걸린 화소와 거기 이어진 비탈만 — 땅은 Copernicus 평균, 바다는 둘레의 원래 깊이로 메움. 나머지 화소는 원본 바이트 값 그대로.

  uv run --with numpy --with scipy --with pillow --with rasterio python tools/geo/fix-far-dem.py --regions kr,jp --out .cache/far-dem/out
  전 세계: … python tools/geo/fix-far-dem.py --world --workers 3 --drop-cache --work .cache/far-dem/world --filename far_dem_fix_world_v1.pmtiles
줌 7 타일 하나(약 280 km)씩 처리하고 덩이마다 저장하므로, 끊겨도 같은 명령으로 이어집니다. 결과를 서버 목록에 넣는 일은 하지 않습니다.

고치지 않고 남기는 곳: 넓은 땅을 바다로 바꾸게 되는 덩어리(기록의 skipped), 기준 자료에 없는 1° 칸인데 땅이 넓은 곳(unknown).
넓게 어긋난 땅은 고침 — 예: 그린란드 빙상은 AWS 가 얼음 표면이 아니라 바닥 바위라 1,400 m 낮음. AWS 의 호수는 수면 높이라 따로 다루지 않음.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import gzip
import importlib.util
import io
import json
import math
import os
import re
import shutil
import struct
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import binary_dilation, binary_propagation, distance_transform_edt, label, map_coordinates, maximum_filter, maximum_position, minimum_filter, minimum_position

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
RELIEF_SHARE = 0.1      # 문턱 = max(--margin, 둘레 높낮이 차의 이 몫)
BROAD_KM2 = 50.0        # 이보다 넓은 '땅'을 바다로 바꾸게 되면 고치지 않고 기록만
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
    tmp = dst.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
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


def cop_cells(cache: Path) -> set[tuple[int, int]]:
    """GLO-90 에 있는 1° 칸 (위도, 경도) 목록."""
    txt = get("https://copernicus-dem-90m.s3.amazonaws.com/tileList.txt", cache / "cop90_tileList.txt").decode()
    out = set()
    for m in re.finditer(r"COG_30_([NS])(\d\d)_00_([EW])(\d\d\d)_00_DEM", txt):
        out.add((int(m[2]) * (1 if m[1] == "N" else -1), int(m[4]) * (1 if m[3] == "E" else -1)))
    return out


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


def repair(a: np.ndarray, m: np.ndarray, hi: np.ndarray, lo: np.ndarray, px_m: float, radius: float, margin: float, known=True):
    """a: 원본 높이, m/hi/lo: 같은 격자의 기준. → (고친 높이, 바뀐 화소, 봉우리 씨앗, 구덩이 씨앗, 초과 높이, 남긴 넓은 곳). known: 기준이 있는 화소"""
    q = max(1, math.ceil(radius / px_m))
    top, bot = maximum_filter(hi, 2 * q + 1), minimum_filter(lo, 2 * q + 1)
    over = a - top
    # 기준도 90 m 평균이라 뾰족한 꼭대기를 낮게 담음(융프라우 · 마테호른 30~100 m) → 둘레가 험할수록 문턱을 높임
    margin = np.maximum(margin, RELIEF_SHARE * (top - bot))
    peak = over > margin
    pit = (a < bot - margin) & (bot > 1) & (top - bot > 2)     # 물(0 m) · 잔잔한 호수면이 섞인 둘레는 바닥 깊이일 수 있음
    a_km2 = (px_m / 1000) ** 2
    seed = (peak | pit) & known
    peak, pit = peak & known, pit & known
    skipped: list = []
    if not seed.any():
        return a, seed, peak, pit, over, skipped
    # 씨앗에 이어진 비탈: 바로 옆 칸까지의 실제 높이 범위를 margin/2 넘게 벗어난 화소만(보통 산비탈의 어긋남은 안 건드림)
    near_hi, near_lo = maximum_filter(hi, 3), minimum_filter(lo, 3)
    skirt = ((a > near_hi + margin / 2) | ((a < near_lo - margin / 2) & (near_lo > 1))) & (distance_transform_edt(~seed) * px_m < 3000)
    core = binary_propagation(seed, mask=skirt | seed)
    L, n = label(core, np.ones((3, 3)))
    size = np.bincount(L.ravel(), minlength=n + 1) * a_km2
    for j in 1 + np.where(size[1:] > max(BROAD_KM2, 12 * a_km2))[0]:      # 줌 7 은 한 화소가 약 1 km²라 화소 수로도 막음
        rr, cc = np.where(L == j)
        if (np.abs(m[rr, cc]) <= 0.01).mean() < 0.5:
            continue
        skipped.append((int(rr[len(rr) // 2]), int(cc[len(cc) // 2]), round(float(size[j]), 1), round(float(np.median((a - m)[rr, cc])), 1)))
        core[rr, cc] = False
    peak, pit = peak & core, pit & core
    bad = binary_dilation(core, iterations=1) & known
    out = a.copy()
    sea = np.abs(m) <= 0.01
    out[bad & ~sea] = m[bad & ~sea]
    if (bad & sea).any():
        good = ~bad & sea & (a <= 0)
        if good.any():
            ix = distance_transform_edt(~good, return_distances=False, return_indices=True)
            out[bad & sea] = np.minimum(a[tuple(ix)][bad & sea], -1)
        else:
            out[bad & sea] = -1
    return out, bad, peak, pit, over, skipped


def ll(z: int, x: float, y: float) -> tuple[float, float]:
    n = 1 << z
    return round(math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n)))), 4), round(x / n * 360 - 180, 4)


EDGES = np.array([0, 5, 10, 15, 20, 30, 40, 60, 100, 200, 500, 1e5])


def chunk(job) -> str:
    """줌 7 타일 하나를 검사 · 수정해 work/tiles 와 work/chunks/<x>_<y>.json 으로 저장."""
    bx, by, want, cells, a_ = job
    cache, work, t0 = Path(a_["cache"]), Path(a_["work"]), time.time()
    ref = reference(bx, by, cache)
    rec = {"tiles": 0, "spots": [], "skipped": [], "unknown": [], "hist": {}, "px": {}}
    known10 = np.ones(ref[0].shape, bool)
    for z in range(10, ZB - 1, -1):         # 자세한 줌부터: 기준이 빠진 칸 판정을 줌 10 에서 한 번
        k = 1 << (z - ZB)
        tiles = [t for t in want.get(z, ()) if t[0] >> (z - ZB) == bx and t[1] >> (z - ZB) == by]
        if not tiles:
            continue
        m, hi, lo = reduce_to(ref, z)
        p = PAD >> (10 - z)
        cut = np.s_[p:-p, p:-p]
        paths = [cache / "aws" / f"{z}_{x}_{y}.png" for x, y in tiles]
        with cf.ThreadPoolExecutor(16) as ex:
            pngs = list(ex.map(lambda t: get(AWS.format(z=z, x=t[0][0], y=t[0][1]), t[1]), zip(tiles, paths)))
        a = np.full((256 * k, 256 * k), np.nan, np.float32)
        for (tx, ty), d in zip(tiles, pngs):
            if d is not None:
                r, c = (ty - by * k) * 256, (tx - bx * k) * 256
                a[r:r + 256, c:c + 256] = decode(d)
        miss = np.isnan(a)
        full = m.copy()
        full[cut] = np.where(miss, m[cut], a)
        if z == 10 and cells is not None:
            n10 = 256 * 1024
            la = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * (by * 2048 - PAD + np.arange(known10.shape[0]) + .5) / n10))))
            lon = (bx * 2048 - PAD + np.arange(known10.shape[1]) + .5) / n10 * 360 - 180
            fla, flo = np.floor(la).astype(int), np.floor(lon).astype(int)
            for cla in np.unique(fla):
                for clo in np.unique(flo):
                    if (int(cla), int((clo + 180) % 360 - 180)) in cells:
                        continue
                    ix = np.ix_(fla == cla, flo == clo)
                    if (full[ix] > 5).mean() > 0.02:
                        known10[ix] = False
                        rec["unknown"].append([int(cla), int(clo)])
        kk = 1 << (10 - z)
        kn = known10.reshape(m.shape[0], kk, m.shape[1], kk).all((1, 3))
        px_m = EARTH * math.cos(math.radians(ll(ZB, bx, by + 0.5)[0])) / (256 << z)
        new, bad, peak, pit, over, skipped = repair(full, m, hi, lo, px_m, a_["radius"], a_["margin"], kn)
        rec["hist"][z] = np.histogram(np.where(miss | ~kn[cut], -1, over[cut]), EDGES)[0].tolist()
        rec["px"][z] = int((~miss).sum())
        new, bad, peak, pit = new[cut], bad[cut] & ~miss, peak[cut] & ~miss, pit[cut] & ~miss
        at = lambda r, c: ll(z, bx * k + (c + .5) / 256, by * k + (r + .5) / 256)  # noqa: E731
        for r, c, km2, d in skipped:
            rec["skipped"].append([z, *at(r - p, c - p), km2, d])
        for kind, sd in (("봉우리", peak), ("구덩이", pit)):
            L, n = label(sd, np.ones((3, 3)))
            if not n:
                continue
            pick = (maximum_position if kind == "봉우리" else minimum_position)(a, L, range(1, n + 1))
            cnt = np.bincount(L.ravel(), minlength=n + 1)
            for j, (r, c) in enumerate(pick, 1):
                la_, lo_ = at(r, c)
                rec["spots"].append({"z": z, "kind": kind, "lat": la_, "lon": lo_, "m": round(float(a[r, c]), 1), "ref": round(float(m[cut][r, c]), 1),
                                     "to": round(float(new[r, c]), 1), "px": int(cnt[j])})
        for (tx, ty), d in zip(tiles, pngs):
            r, c = (ty - by * k) * 256, (tx - bx * k) * 256
            b = bad[r:r + 256, c:c + 256]
            if d is None or not b.any():
                continue
            rgb = np.asarray(Image.open(io.BytesIO(d)).convert("RGB")).copy()
            rgb[b] = to_rgb(new[r:r + 256, c:c + 256])[b]
            (work / "tiles" / f"{z}_{tx}_{ty}.png").write_bytes(encode(rgb))
            rec["tiles"] += 1
        if a_["drop"]:
            for f in paths:
                f.unlink(missing_ok=True)
    rec["sec"] = round(time.time() - t0, 1)
    tmp = work / "chunks" / f"{bx}_{by}.tmp"
    tmp.write_text(json.dumps(rec, ensure_ascii=False))
    tmp.replace(tmp.with_suffix(".json"))
    return f"{bx}/{by} {ll(ZB, bx + .5, by + .5)} 고친 타일 {rec['tiles']} · 자리 {len(rec['spots'])} · 남김 {len(rec['skipped'])} · 기준 없음 {len(rec['unknown'])} · {rec['sec']}초"


def write_stream(out: Path, files: dict, bbox, min_zoom: int, max_zoom: int, metadata: dict) -> None:
    """타일 파일들을 메모리에 올리지 않고 PMTiles v3 하나로 — `demb.write_pmtiles_v3` 와 같은 배치(겹치는 타일 합치기만 안 함)."""
    order = sorted((demb.zxy_to_tileid(*t), f) for t, f in files.items())
    entries, off = [], 0
    for tid, f in order:
        n = f.stat().st_size
        entries.append((tid, off, n, 1))
        off += n
    limit = 16384 - 127
    root, leaves, step = demb._serialize_directory(entries), b"", 4096
    while len(root) > limit:
        top, parts, at = [], [], 0
        for i in range(0, len(entries), step):
            d = demb._serialize_directory(entries[i:i + step])
            top.append((entries[i][0], at, len(d), 0))
            parts.append(d)
            at += len(d)
        root, leaves = demb._serialize_directory(top), b"".join(parts)
        step *= 2
    meta = gzip.compress(json.dumps(metadata, ensure_ascii=False).encode(), compresslevel=6)
    h = bytearray(127)
    h[0:8] = b"PMTiles\x03"
    mo = 127 + len(root)
    struct.pack_into("<11Q", h, 8, 127, len(root), mo, len(meta), mo + len(meta), len(leaves), mo + len(meta) + len(leaves), off, len(order), len(entries), len(order))
    h[96:102] = bytes((1, 2, 1, 2, min_zoom, max_zoom))
    struct.pack_into("<4i", h, 102, *(int(round(v * 1e7)) for v in bbox))
    h[118] = min_zoom
    struct.pack_into("<2i", h, 119, int(round((bbox[0] + bbox[2]) * 5e6)), int(round((bbox[1] + bbox[3]) * 5e6)))
    tmp = out.with_suffix(".tmp")
    with open(tmp, "wb") as fh:
        for part in (h, root, meta, leaves):
            fh.write(part)
        for _, f in order:
            fh.write(f.read_bytes())
    tmp.replace(out)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--regions", default="", help="regions.json 이름(쉼표). 'jp' 는 jp-* 전부")
    ap.add_argument("--bbox", action="append", default=[], help="minLon,minLat,maxLon,maxLat (여러 번 가능)")
    ap.add_argument("--world", action="store_true", help="기준 자료가 있는 모든 땅(남위 60°~북위 84°)")
    ap.add_argument("--radius", type=float, default=1500)
    ap.add_argument("--margin", type=float, default=20, help="m. 한국 · 일본에서 정상 땅의 초과는 거의 0, 5 m 를 넘는 화소가 0.005 %% 뿐이라 20")
    ap.add_argument("--cache", default=".cache/far-dem")
    ap.add_argument("--work", default=".cache/far-dem/work", help="덩이별 결과(이어하기). 규칙을 바꿨으면 비울 것")
    ap.add_argument("--out", default=".cache/far-dem/out")
    ap.add_argument("--filename", default="far_dem_fix_v1.pmtiles")
    ap.add_argument("--workers", type=int, default=1)
    ap.add_argument("--drop-cache", action="store_true", help="쓴 원본을 바로 지움(넓은 지역용)")
    ap.add_argument("--min-free-gb", type=float, default=4, help="디스크 여유가 이보다 적으면 멈춤(이어하기 가능)")
    ap.add_argument("--pack-only", action="store_true", help="지금까지 된 덩이만 묶음")
    args = ap.parse_args()
    cache, work, out_dir = ROOT / args.cache, ROOT / args.work, ROOT / args.out
    for d in (work / "tiles", work / "chunks", out_dir, cache / "aws"):
        d.mkdir(parents=True, exist_ok=True)
    cells = cop_cells(cache)
    regs = json.loads((HERE / "regions.json").read_text())["regions"]
    boxes = [tuple(float(v) for v in b.split(",")) for b in args.bbox]
    for r in filter(None, args.regions.split(",")):
        sub = [k for k in regs if k.startswith(f"{r}-") and "dem" in regs[k]]
        boxes += [tuple(regs[k]["bbox"]) for k in (sub or [r])]
    if args.world:
        e = 1e-6
        boxes = [(lo + e, la + e, lo + 1 - e, min(la + 1, 85) - e) for la, lo in cells if -60 <= la < 84]
    if not boxes:
        ap.error("--world, --regions 또는 --bbox")
    want = {z: {t for b in boxes for t in demb.tiles_for_bbox(b, z)} for z in range(ZB, 11)}
    group: dict = {}
    for z, ts in want.items():
        for t in ts:
            group.setdefault((t[0] >> (z - ZB), t[1] >> (z - ZB)), {}).setdefault(z, []).append(t)
    todo = [b for b in sorted(group) if not (work / "chunks" / f"{b[0]}_{b[1]}.json").exists()]
    print(f"[far-dem] 덩이 {len(group)} (남은 것 {len(todo)}) · 타일 { {z: len(v) for z, v in want.items()} }", flush=True)
    opts = {"cache": str(cache), "work": str(work), "radius": args.radius, "margin": args.margin, "drop": args.drop_cache}
    t0, fail = time.time(), 0
    if not args.pack_only and todo:
        with cf.ProcessPoolExecutor(args.workers) as ex:
            it, run, done = iter(todo), {}, 0
            def push():
                b = next(it, None)
                if b is not None:
                    run[ex.submit(chunk, (*b, group[b], cells, opts))] = b
            for _ in range(args.workers):
                push()
            while run:
                for f in cf.wait(run, return_when=cf.FIRST_COMPLETED).done:
                    b = run.pop(f)
                    done += 1
                    try:
                        msg = f.result()
                    except Exception as e:  # noqa: BLE001
                        fail += 1
                        msg = f"{b} 실패: {str(e)[:200]}"
                    print(f"[far-dem] ({done}/{len(todo)}) {msg} · 전체 {(time.time() - t0) / 60:.0f}분", flush=True)
                    if args.drop_cache:       # 남은 덩이가 안 쓰는 서쪽 기준 자료를 지움(x 순서로 처리)
                        west = min((r[0] for r in run.values()), default=b[0]) / 128 * 360 - 180 - 0.2
                        for t in (cache / "cop90").glob("*.tif"):
                            q = re.search(r"_([EW])(\d{3})_00_DEM", t.name)
                            lon = int(q[2]) * (1 if q[1] == "E" else -1)
                            if -179 < lon + 1 < west:       # 날짜변경선 옆(W180)은 동쪽 끝 덩이가 씀
                                t.unlink(missing_ok=True)
                    if shutil.disk_usage(work).free < args.min_free_gb * 1e9:
                        print("[far-dem] 디스크 여유 부족 — 멈춤. 같은 명령으로 이어집니다.", flush=True)
                        it = iter(())
                    push()
    # 묶기
    recs = [json.loads((work / "chunks" / f"{x}_{y}.json").read_text()) for x, y in sorted(group) if (work / "chunks" / f"{x}_{y}.json").exists()]
    spots = sorted((q for r in recs for q in r["spots"]), key=lambda q: -abs(q["m"] - q["ref"]))
    (out_dir / (Path(args.filename).stem + ".json")).write_text(json.dumps({
        "spots": spots, "skipped": [q for r in recs for q in r["skipped"]], "unknown": [q for r in recs for q in r["unknown"]]}, ensure_ascii=False))
    for z in want:
        h = np.sum([r["hist"].get(str(z), [0] * (len(EDGES) - 1)) for r in recs], 0) if recs else []
        print(f"z{z} 화소 {sum(r['px'].get(str(z), 0) for r in recs):,} | 둘레 최고보다 높은 화소:", " ".join(f"{int(EDGES[j])}m~:{int(v)}" for j, v in enumerate(h)))
    fixed = {}
    for f in (work / "tiles").glob("*.png"):
        t = tuple(map(int, f.stem.split("_")))
        if t[1:] in want.get(t[0], ()):
            fixed[t] = f
    if fixed and not fail and len(recs) == len(group) or args.pack_only:
        bb = (min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes))
        write_stream(out_dir / args.filename, fixed, bb, ZB, 10, metadata={
            "name": Path(args.filename).stem, "format": "png", "encoding": "terrarium", "attribution": "Mapzen/AWS Terrain Tiles; Copernicus GLO-90"})
        print(f"[far-dem] 묶음 → {out_dir / args.filename}")
    print(f"[far-dem] 덩이 {len(recs)}/{len(group)} · 실패 {fail} · 고친 타일 {len(fixed)}장 {sum(f.stat().st_size for f in fixed.values()) / 1e6:.0f} MB · 자리 {len(spots)}곳")
    return 1 if fail else 0


if __name__ == "__main__":
    raise SystemExit(main())
