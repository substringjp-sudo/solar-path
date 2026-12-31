#!/usr/bin/env python3
"""
build-far-dem-pmtiles.py — 먼 땅 고도(줌 7~9)를 그림(PNG) 대신 작은 바이너리(`FDM1`)로 담은 PMTiles v3(`dem-far` 층)

  줌 9    3~55 km 의 실제 땅: 0.25 m 눈금(1 m 와 크기 차이가 거의 없음), 바다는 -30 m 까지(그보다 깊으면 물빛이 같음)
  줌 8·7  52 km 밖 능선 윤곽만: 16 · 32 m 눈금(그 거리에서 0.1 화소 남짓), 바다 밑은 0
가까운 땅(줌 11~13)과 망원 줌 10 은 그대로 `dem` 층을 씁니다. 푸는 곳: far_dem_bake.h(C++) = src/utils/terrain/farDemTiles.ts(JS) — 규격은 거기.

원본은 앱과 같은 순서: --dem 의 PMTiles 들(주소 또는 파일, 쉼표로 차례대로. 먼 땅의 가짜 봉우리를 고친 것) → 거기 없으면 AWS Terrarium.
매니페스트 항목의 source(첫 파일)가 지금 올라가 있는 dem 파일과 다르면 앱은 이 층을 쓰지 않습니다.

사용(서울 시험. --reach 400 = 능선을 찾는 거리):
  uv run --with numpy --with pillow python tools/geo/build-far-dem-pmtiles.py --bbox 126.6,37.25,127.6,37.85 --out DIR --name kr_seoul_far_dem_v1 --layer-id kr-seoul-far-dem
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import gzip
import importlib.util
import io
import json
import math
import struct
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
DEM = "https://geo.pplaner.com/geo/far_dem_fix_v1.pmtiles,https://geo.pplaner.com/geo/far_dem_fix_world_nogl_v1.pmtiles"
AWS = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{}/{}/{}.png"
PX = 256
MAGIC = 0x314D4446          # 'FDM1'
STEP = {7: 32, 8: 16, 9: 0.25}  # m
SEA_FLOOR = {7: 0, 8: 0, 9: -30}
SEA_MAX = 0.05              # 앱이 바다로 보는 가장 높은 값(demTiles.ts SEA_FLOOD_MAX_ELEV_M)


def load(name: str, file: str):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


demb = load("demb", "build-kr-dem-pmtiles.py")
far1 = load("far1", "build-far1-pmtiles.py")


def get(url: str, rng: tuple[int, int] | None = None) -> bytes | None:
    """404 만 None. 그 밖의 실패는 예외 — 빈 땅으로 오해하지 않게"""
    head = {"User-Agent": "tile-bake"}
    if rng:
        head["Range"] = f"bytes={rng[0]}-{rng[0] + rng[1] - 1}"
    for k in range(4):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=head), timeout=30).read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if k == 3:
                raise
        except Exception:
            if k == 3:
                raise
        time.sleep(2 * (k + 1))
    return None


class Archive:
    """PMTiles 에서 타일 한 장씩(주소면 필요한 조각만 받음)"""

    def __init__(self, src: str):
        self.src, self.dirs, self.lock = src, {}, threading.Lock()
        h = self.read(0, 127)
        if h[:7] != b"PMTiles" or h[7] != 3:
            raise SystemExit(f"PMTiles v3 가 아님: {src}")
        self.root, self.root_len, _, _, self.leaf, _, self.data, _ = struct.unpack_from("<8Q", h, 8)
        self.inner, self.comp = h[97], h[98]

    def read(self, off: int, n: int) -> bytes:
        if self.src.startswith("http"):
            b = get(self.src, (off, n))
        else:
            with open(self.src, "rb") as f:
                f.seek(off)
                b = f.read(n)
        if b is None or len(b) != n:
            raise RuntimeError(f"{self.src}: {off}+{n} 을 다 읽지 못함")
        return b

    def directory(self, off: int, n: int):
        with self.lock:
            if off not in self.dirs:
                b = self.read(off, n)
                self.dirs[off] = far1._decode_pmtiles_directory(gzip.decompress(b) if self.inner == 2 else b)
            return self.dirs[off]

    def tile(self, z: int, x: int, y: int) -> bytes | None:
        tid, off, n = demb.zxy_to_tileid(z, x, y), self.root, self.root_len
        for _ in range(4):
            hit = None
            for e in self.directory(off, n):
                if e[0] > tid:
                    break
                hit = e
            if hit is None:
                return None
            start, at, size, run = hit
            if run > 0:
                if tid >= start + run:
                    return None
                b = self.read(self.data + at, size)
                return gzip.decompress(b) if self.comp == 2 else b
            off, n = self.leaf + at, size
        return None


def elevation(png: bytes) -> np.ndarray:
    a = np.asarray(Image.open(io.BytesIO(png)).convert("RGB")).astype(np.float64)
    return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768


def quantize(e: np.ndarray, z: int, step: float | None = None) -> np.ndarray:
    s = step or STEP[z]
    land = np.floor(e / s + 0.5)
    if s <= 1:
        land = np.maximum(land, 1)      # 낮은 뭍이 0 이 되어 바다로 넘어가지 않게
    # 바다는 0 쪽으로 자름: 앱의 바다 문턱(-2 · -3 · -15 m)보다 깊은지가 화소마다 그대로
    return np.where(e > SEA_MAX, land, np.ceil(np.clip(e, SEA_FLOOR[z], 0) / s)).astype(np.int64)


def encode(q: np.ndarray, step: float) -> bytes:
    a, b, c = np.zeros_like(q), np.zeros_like(q), np.zeros_like(q)
    a[:, 1:], b[1:], c[1:, 1:] = q[:, :-1], q[:-1], q[:-1, :-1]
    p = np.where(c >= np.maximum(a, b), np.minimum(a, b), np.where(c <= np.minimum(a, b), np.maximum(a, b), a + b - c))
    p[0], p[1:, 0] = a[0], b[1:, 0]
    d = (q - p).ravel()
    u = np.where(d >= 0, 2 * d, -2 * d - 1)
    if u.max() > 65535:
        raise RuntimeError("이웃 높이 차가 규격을 넘음")
    esc = u[u >= 255].astype("<u2")
    return struct.pack("<4I", MAGIC, round(step * 256), len(esc), 0) + np.minimum(u, 255).astype(np.uint8).tobytes() + esc.tobytes()


def decode(raw: bytes) -> np.ndarray:
    """확인용"""
    magic, step, n, _ = struct.unpack_from("<4I", raw)
    assert magic == MAGIC
    u = np.frombuffer(raw, np.uint8, PX * PX, 16).astype(np.int64)
    u[u == 255] = np.frombuffer(raw, "<u2", n, 16 + PX * PX)
    d = np.where(u & 1, -((u + 1) >> 1), u >> 1).reshape(PX, PX).tolist()
    for y in range(PX):
        for x in range(PX):
            a, b, c = d[y][x - 1] if x else 0, d[y - 1][x] if y else 0, d[y - 1][x - 1] if x and y else 0
            d[y][x] += a if not y else b if not x else min(a, b) if c >= max(a, b) else max(a, b) if c <= min(a, b) else a + b - c
    return np.array(d) * step / 256


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--bbox", required=True, help="보는 자리의 범위 minLon,minLat,maxLon,maxLat")
    ap.add_argument("--reach", type=float, default=400, help="km. 이만큼 넓혀 담음")
    ap.add_argument("--dem", default=DEM, help="쉼표로 여럿, 앞의 것이 먼저")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--name", required=True)
    ap.add_argument("--layer-id", required=True)
    ap.add_argument("--priority", type=int, default=10)
    a = ap.parse_args()
    w, s, e, n = map(float, a.bbox.split(","))
    dlat = a.reach / 111.2
    s, n = max(-85.0, s - dlat), min(85.0, n + dlat)
    dlon = dlat / max(0.05, math.cos(math.radians(max(abs(s), abs(n)))))
    bbox = (max(-180.0, w - dlon), s, min(180.0, e + dlon), n)
    ty = lambda lat, z: int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * 2 ** z)  # noqa: E731
    keys = [(z, x, y) for z in STEP for x in range(int((bbox[0] + 180) / 360 * 2 ** z), min(2 ** z - 1, int((bbox[2] + 180) / 360 * 2 ** z)) + 1)
            for y in range(max(0, ty(bbox[3], z)), min(2 ** z - 1, ty(bbox[1], z)) + 1)]
    arcs = [Archive(src) for src in a.dem.split(",")]

    def one(k):
        png, own = next((b for b in (arc.tile(*k) for arc in arcs) if b), None), True
        if png is None:
            png, own = get(AWS.format(*k)), False
        if png is None:
            return k, None, 0, own
        return k, gzip.compress(encode(quantize(elevation(png), k[0]), STEP[k[0]]), 9, mtime=0), len(png), own

    tiles, stat = {}, {z: [0, 0, 0, 0] for z in STEP}
    with cf.ThreadPoolExecutor(8) as ex:
        for k, data, size, own in ex.map(one, keys):
            if data is None:
                continue
            tiles[k] = data
            for i, v in enumerate((1, size, len(data), int(own))):
                stat[k[0]][i] += v
    a.out.mkdir(parents=True, exist_ok=True)
    out = a.out / f"{a.name}.pmtiles"
    demb.write_pmtiles_v3(out, tiles, bbox, min(STEP), max(STEP), metadata={"name": a.layer_id, "format": "fdm1", "type": "overlay"})
    with open(out, "r+b") as f:      # tileCompression = gzip, tileType = 모름
        f.seek(98)
        f.write(bytes([2, 0]))
    entry = {"id": a.layer_id, "kind": "dem-far", "url": f"./{out.name}", "source": a.dem.split(",")[0].split("/")[-1], "bbox": [round(v, 4) for v in bbox], "minZoom": min(STEP), "maxZoom": max(STEP), "priority": a.priority}
    (a.out / f"{out.stem}.layer.json").write_text(json.dumps(entry, indent=2))
    print(json.dumps({"file": str(out), "tiles": len(tiles), "mb": round(out.stat().st_size / 1e6, 2),
                      "줌별 [장, PNG MB, 후 MB, 고친 자료에서 온 장]": {z: [v[0], round(v[1] / 1e6, 2), round(v[2] / 1e6, 2), v[3]] for z, v in stat.items()}}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
