#!/usr/bin/env python3
"""
bare_earth.py — 고도 타일에서 **도심의 빌딩 높이를 깎아** 맨땅에 가깝게 만듭니다 (순수 Python 표준 라이브러리).

전 지구 고도 자료(SRTM · Copernicus)는 지표 모델이라 빌딩 높이가 섞입니다. 광화문 둘레는 30 m 대 땅이 39~118 m 로
들쭉날쭉해 길이 언덕처럼 솟고 건물이 떠 보였습니다. 여기서 한 번 구워 두면 앱은 받아 쓰기만 합니다.

방법: 건물 타일(MVT PMTiles)로 화소마다 건물 밀도를 재고, 빽빽한 곳만 **형태학적 열림**(최소 → 최대 필터,
반지름 150 m: 폭 300 m 보다 좁은 솟음을 없애고 비탈은 남김) 결과로 내립니다. 올리지는 않습니다.
건물이 드문 산 · 언덕은 원본 그대로입니다.

  python3 tools/geo/bare_earth.py --bbox 124.5,33.05,131.05,38.65 --buildings dist/r2-geo/kr_buildings_v1.pmtiles \\
      --out .cache/dem-bare/kr --pmtiles dist/r2-geo/kr_dem_city_v1.pmtiles
"""
from __future__ import annotations

import argparse
import concurrent.futures
import gzip
import importlib.util
import math
import os
import struct
import sys
import time
import urllib.request
import zlib
from collections import deque
from pathlib import Path

try:
    import numpy as _np
    from scipy.ndimage import maximum_filter as _maxf, minimum_filter as _minf
    _HAS_SCIPY = True
except ImportError:
    _HAS_SCIPY = False

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("demb", HERE / "build-kr-dem-pmtiles.py")
demb = importlib.util.module_from_spec(_spec)
sys.modules["demb"] = demb
_spec.loader.exec_module(demb)

TS = 256
AWS = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
DENSITY_LO, DENSITY_HI = 0.08, 0.18   # 땅 넓이 중 건물 몫: 이 사이에서 0 → 1
OPEN_RADIUS_M = 150.0
BLUR_RADIUS_M = 75.0
OPEN_LO_RADIUS_M = 45.0
BLUR_LO_RADIUS_M = 25.0
CAP_DILATE_M = 60.0
CAP_BLUR_M = 45.0
SLOPE_SPAN_M = 60.0
SLOPE_REF = 0.14
LAND_MIN_M = 2.0   # 바닷가는 둘레 최솟값이 바다라 땅이 해수면까지 내려가 물로 칠해짐: 원래 이보다 높던 땅은 이 밑으로 안 내림
DENSITY_BLUR_M = 200.0   # 건물 몫을 재는 범위: 좁으면 산꼭대기의 건물 몇 채로 산이 깎임(남산 272 → 254 m)


# ── PNG(8비트 RGB · RGBA, 비월 없음) → 높이 ──
def decode_terrarium(data: bytes) -> list:
    assert data[:8] == b"\x89PNG\r\n\x1a\n", "PNG 아님"
    pos, idat, w, h, bpp = 8, b"", 0, 0, 3
    while pos < len(data):
        n, typ = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + n]
        if typ == b"IHDR":
            w, h, depth, color, _, _, inter = struct.unpack(">IIBBBBB", body)
            assert depth == 8 and color in (2, 6) and inter == 0
            bpp = 3 if color == 2 else 4
        elif typ == b"IDAT":
            idat += body
        pos += 12 + n
    raw = zlib.decompress(idat)
    stride = w * bpp
    prev = bytearray(stride)
    out = []
    for y in range(h):
        f = raw[y * (stride + 1)]
        row = bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        if f == 1:
            for i in range(bpp, stride):
                row[i] = (row[i] + row[i - bpp]) & 255
        elif f == 2:
            for i in range(stride):
                row[i] = (row[i] + prev[i]) & 255
        elif f == 3:
            for i in range(stride):
                a = row[i - bpp] if i >= bpp else 0
                row[i] = (row[i] + ((a + prev[i]) >> 1)) & 255
        elif f == 4:
            for i in range(stride):
                a = row[i - bpp] if i >= bpp else 0
                b = prev[i]
                c = prev[i - bpp] if i >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                row[i] = (row[i] + (a if pa <= pb and pa <= pc else (b if pb <= pc else c))) & 255
        prev = row
        out.extend(row[i] * 256 + row[i + 1] + row[i + 2] / 256 - 32768 for i in range(0, stride, bpp))
    return out


# ── PMTiles v3 읽기 ──
def _varint(b: bytes, i: int):
    r = s = 0
    while True:
        c = b[i]
        i += 1
        r |= (c & 127) << s
        if c < 128:
            return r, i
        s += 7


class PMTilesReader:
    def __init__(self, path: Path):
        self.f = open(path, "rb")
        h = self.f.read(127)
        assert h[:7] == b"PMTiles" and h[7] == 3
        u = lambda o: struct.unpack("<Q", h[o:o + 8])[0]
        self.root = (u(8), u(16))
        self.leaf_off, self.data_off = u(40), u(56)
        self.icomp, self.tcomp = h[97], h[98]
        self.cache = {}

    def _read(self, off, n):
        self.f.seek(off)
        return self.f.read(n)

    def _dir(self, off, n):
        key = (off, n)
        if key not in self.cache:
            b = self._read(off, n)
            if self.icomp == 2:
                b = gzip.decompress(b)
            num, i = _varint(b, 0)
            ids, runs, lens, offs = [], [], [], []
            t = 0
            for _ in range(num):
                d, i = _varint(b, i)
                t += d
                ids.append(t)
            for _ in range(num):
                v, i = _varint(b, i)
                runs.append(v)
            for _ in range(num):
                v, i = _varint(b, i)
                lens.append(v)
            for k in range(num):
                v, i = _varint(b, i)
                offs.append(offs[k - 1] + lens[k - 1] if v == 0 and k > 0 else v - 1)
            self.cache[key] = (ids, runs, lens, offs)
        return self.cache[key]

    def tile(self, z, x, y):
        tid = demb.zxy_to_tileid(z, x, y)
        off, n = self.root
        for _ in range(4):
            ids, runs, lens, offs = self._dir(off, n)
            lo, hi = 0, len(ids) - 1
            while lo <= hi:
                m = (lo + hi) // 2
                if ids[m] <= tid:
                    lo = m + 1
                else:
                    hi = m - 1
            if hi < 0:
                return None
            if runs[hi] == 0:
                off, n = self.leaf_off + offs[hi], lens[hi]
                continue
            if tid - ids[hi] >= runs[hi]:
                return None
            b = self._read(self.data_off + offs[hi], lens[hi])
            return gzip.decompress(b) if self.tcomp == 2 else b
        return None


class Buildings:
    """건물 PMTiles 여러 개(쉼표)를 하나처럼 읽습니다. 권역 범위가 겹치는 일본용.
    MVT 는 층을 이어 붙여도 올바르므로 타일 바이트를 그대로 잇습니다."""

    def __init__(self, paths: str):
        self.readers = [PMTilesReader(Path(p)) for p in str(paths).split(",")]

    def tile(self, z, x, y):
        parts = [d for r in self.readers if (d := r.tile(z, x, y))]
        return b"".join(parts) if parts else None


# ── MVT: building 층의 바깥 고리 ──
def _fields(b: bytes):
    i = 0
    while i < len(b):
        k, i = _varint(b, i)
        fn, wt = k >> 3, k & 7
        if wt == 0:
            v, i = _varint(b, i)
        elif wt == 2:
            n, i = _varint(b, i)
            v, i = b[i:i + n], i + n
        elif wt == 5:
            v, i = b[i:i + 4], i + 4
        else:
            v, i = b[i:i + 8], i + 8
        yield fn, v


def _decode_mvt_value(raw: bytes) -> float:
    for fn, v in _fields(raw):
        if fn == 2 and len(v) == 4:
            return float(struct.unpack("<f", v)[0])
        if fn == 3 and len(v) == 8:
            return float(struct.unpack("<d", v)[0])
        if fn in (4, 5):
            return float(v)
        if fn == 6:
            return float((v >> 1) ^ -(v & 1))
    return 0.0


def building_rings(tile: bytes):
    """(extent, [(부호 있는 넓이, 중심 x, 중심 y, render_height)]) — 타일 좌표."""
    out, extent = [], 4096
    for fn, layer in _fields(tile):
        if fn != 3:
            continue
        name, feats, keys, vals, layer_extent = b"", [], [], [], 4096
        for f2, v in _fields(layer):
            if f2 == 1:
                name = v
            elif f2 == 2:
                feats.append(v)
            elif f2 == 3:
                keys.append(v)
            elif f2 == 4:
                vals.append(v)
            elif f2 == 5:
                layer_extent = v
        if name != b"building":
            continue
        extent = layer_extent
        rh_key = keys.index(b"render_height") if b"render_height" in keys else -1
        for feat in feats:
            tags, typ, geom = b"", 0, b""
            for f3, v in _fields(feat):
                if f3 == 2:
                    tags = v
                elif f3 == 3:
                    typ = v
                elif f3 == 4:
                    geom = v
            if typ != 3:
                continue
            rh = 0.0
            if rh_key >= 0 and tags:
                ti = 0
                while ti < len(tags):
                    ki, ti = _varint(tags, ti)
                    if ti >= len(tags):
                        break
                    vi, ti = _varint(tags, ti)
                    if ki == rh_key and 0 <= vi < len(vals):
                        rh = _decode_mvt_value(vals[vi])
                        break
            i, x, y, ring = 0, 0, 0, []
            while i < len(geom):
                cmd, i = _varint(geom, i)
                op, cnt = cmd & 7, cmd >> 3
                if op == 7:
                    a = cx = cy = 0.0
                    for k in range(len(ring)):
                        x0, y0 = ring[k - 1]
                        x1, y1 = ring[k]
                        a += x0 * y1 - x1 * y0
                        cx += x1
                        cy += y1
                    if len(ring) >= 3 and a > 0:   # 바깥 고리만
                        out.append((a * 0.5, cx / len(ring), cy / len(ring), rh))
                    continue
                if op == 1:
                    ring = []
                for _ in range(cnt):
                    dx, i = _varint(geom, i)
                    dy, i = _varint(geom, i)
                    x += (dx >> 1) ^ -(dx & 1)
                    y += (dy >> 1) ^ -(dy & 1)
                    ring.append((x, y))
    return extent, out


# ── 격자 거르기 ──
def _line_extreme(a: list, r: int, smaller: bool) -> list:
    n, q, out = len(a), deque(), [0.0] * len(a)
    j = 0
    for i in range(n):
        while j < n and j <= i + r:
            v = a[j]
            while q and (a[q[-1]] >= v if smaller else a[q[-1]] <= v):
                q.pop()
            q.append(j)
            j += 1
        while q[0] < i - r:
            q.popleft()
        out[i] = a[q[0]]
    return out


def _line_mean(a: list, r: int) -> list:
    n = len(a)
    acc = [0.0]
    for v in a:
        acc.append(acc[-1] + v)
    return [(acc[min(n, i + r + 1)] - acc[max(0, i - r)]) / (min(n, i + r + 1) - max(0, i - r)) for i in range(n)]


def _separable(g: list, w: int, h: int, fn) -> list:
    rows = []
    for y in range(h):
        rows.extend(fn(g[y * w:(y + 1) * w]))
    for x in range(w):
        rows[x::w] = fn(rows[x::w])
    return rows


def _grid_extreme(g: list, w: int, h: int, r: int, smaller: bool) -> list:
    if _HAS_SCIPY:
        a = _np.asarray(g, dtype=_np.float64).reshape(h, w)
        f = _minf if smaller else _maxf
        return f(a, size=2 * r + 1, mode="nearest").ravel().tolist()
    return _separable(g, w, h, lambda a: _line_extreme(a, r, smaller))


def _grid_mean(g: list, w: int, h: int, r: int) -> list:
    if _HAS_SCIPY:
        a = _np.asarray(g, dtype=_np.float64).reshape(h, w)
        for _ in range(2):
            n = a.shape[1]
            acc = _np.pad(_np.cumsum(a, axis=1), ((0, 0), (1, 0)))
            idx = _np.arange(n)
            hi = _np.minimum(n, idx + r + 1)
            lo = _np.maximum(0, idx - r)
            a = ((acc[:, hi] - acc[:, lo]) / (hi - lo)).T
        return a.ravel().tolist()
    return _separable(g, w, h, lambda a: _line_mean(a, r))


def _open_smooth(height: list, w: int, h: int, open_m: float, blur_m: float, px_m: float) -> list:
    r = max(1, round(open_m / px_m))
    b = max(1, round(blur_m / px_m))
    low = _grid_extreme(height, w, h, r, True)
    opened = _grid_extreme(low, w, h, r, False)
    for _ in range(2):
        opened = _grid_mean(opened, w, h, b)
    return opened


def bare_earth(height: list, density: list, w: int, h: int, px_m: float, max_h: list | None = None) -> list:
    op_hi = _open_smooth(height, w, h, OPEN_RADIUS_M, BLUR_RADIUS_M, px_m)
    d = density
    db = max(1, round(DENSITY_BLUR_M / px_m))
    for _ in range(2):
        d = _grid_mean(d, w, h, db)
    if max_h is None:
        out = []
        for z, o, dn in zip(height, op_hi, d):
            t = min(1.0, max(0.0, (dn - DENSITY_LO) / (DENSITY_HI - DENSITY_LO)))
            out.append(max(z - t * t * (3 - 2 * t) * max(0.0, z - o), min(z, LAND_MIN_M)))
        return out
    op_lo = _open_smooth(height, w, h, OPEN_LO_RADIUS_M, BLUR_LO_RADIUS_M, px_m)
    cd = max(1, round(CAP_DILATE_M / px_m))
    cb = max(1, round(CAP_BLUR_M / px_m))
    cap = _grid_extreme(max_h, w, h, cd, False)
    cap = _grid_mean(cap, w, h, cb)
    sr = max(1, round(SLOPE_SPAN_M / px_m))
    slope_ref2 = SLOPE_REF * SLOPE_REF
    out = [0.0] * (w * h)
    for y in range(h):
        y0 = max(0, y - sr)
        y1 = min(h - 1, y + sr)
        dy_m = max(px_m, (y1 - y0) * px_m)
        row_off = y * w
        y0_off = y0 * w
        y1_off = y1 * w
        for x in range(w):
            i = row_off + x
            dn = d[i]
            z = height[i]
            if dn <= DENSITY_LO:
                out[i] = z
                continue
            c_h = cap[i]
            u = min(1.0, max(0.0, (c_h - 12.0) / 24.0))
            u = u * u * (3.0 - 2.0 * u)
            o = op_lo[i] * (1.0 - u) + op_hi[i] * u
            if z <= o:
                out[i] = z
                continue
            x0 = max(0, x - sr)
            x1 = min(w - 1, x + sr)
            gx = (op_lo[row_off + x1] - op_lo[row_off + x0]) / max(px_m, (x1 - x0) * px_m)
            gy = (op_lo[y1_off + x] - op_lo[y0_off + x]) / dy_m
            slope_w = 1.0 / (1.0 + (gx * gx + gy * gy) / slope_ref2)
            t = min(1.0, max(0.0, (dn - DENSITY_LO) / (DENSITY_HI - DENSITY_LO)))
            w_d = t * t * (3.0 - 2.0 * t) * slope_w
            allowed = min(max(0.0, z - o), max(4.0, c_h * 0.85))
            out[i] = max(z - w_d * allowed, min(z, LAND_MIN_M))
    return out


def fetch_aws(z, x, y, cache: Path) -> bytes:
    p = cache / f"{z}_{x}_{y}.png"
    if not p.exists():
        cache.mkdir(parents=True, exist_ok=True)
        for attempt in range(4):
            try:
                with urllib.request.urlopen(AWS.format(z=z, x=x, y=y), timeout=60) as r:
                    data = r.read()
                break
            except OSError:
                if attempt == 3:
                    raise
                time.sleep(2 ** attempt)
        tmp = cache / f".{z}_{x}_{y}.{os.getpid()}"
        tmp.write_bytes(data)
        tmp.replace(p)
    return p.read_bytes()


_WORKER_COP_SAMPLERS: list = []


def _init_copernicus_worker(tif_path_strs: list[str]) -> None:
    global _WORKER_COP_SAMPLERS
    _WORKER_COP_SAMPLERS = [demb.GeoTiffSampler(Path(p)) for p in tif_path_strs]


def _sample_copernicus_tile(z: int, tx: int, ty: int, samplers: list) -> list[float]:
    n = float(1 << z)
    inv_n_ts = 1.0 / (n * TS)
    tw, ts, te, tn = demb.tile_bbox_lonlat(z, tx, ty)
    active = [
        s for s in samplers
        if te >= s.min_lon and tw <= s.max_lon and tn >= s.min_lat and ts <= s.max_lat
    ]
    if not active:
        return [0.0] * (TS * TS)
    lons = [(((tx * TS + px + 0.5) * inv_n_ts) * 360.0 - 180.0) for px in range(TS)]
    lats = [
        math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * (ty * TS + py + 0.5) * inv_n_ts))))
        for py in range(TS)
    ]
    heights = [0.0] * (TS * TS)
    idx = 0
    for lat in lats:
        for lon in lons:
            val = 0.0
            for s in active:
                v = s.sample(lon, lat)
                if v is not None:
                    val = v
                    break
            heights[idx] = val
            idx += 1
    return heights


def process_block(
    z,
    x0,
    y0,
    x1,
    y1,
    buildings: PMTilesReader,
    cache: Path,
    pad: int = 1,
    source: str = "copernicus",
    cop_samplers: list | None = None,
):
    """타일 x0..x1 × y0..y1 을 둘레 pad 장과 함께 거른 뒤 (x, y) → (256×256 높이 목록, 가장 많이 내린 m) 를 냅니다."""
    bx0, by0 = x0 - pad, y0 - pad
    nx, ny = x1 - x0 + 1 + 2 * pad, y1 - y0 + 1 + 2 * pad
    w, h = nx * TS, ny * TS
    height = [0.0] * (w * h)
    for ty in range(ny):
        for tx in range(nx):
            if source == "copernicus":
                v = _sample_copernicus_tile(z, bx0 + tx, by0 + ty, cop_samplers or [])
            else:
                v = decode_terrarium(fetch_aws(z, bx0 + tx, by0 + ty, cache))
            for row in range(TS):
                o = (ty * TS + row) * w + tx * TS
                height[o:o + TS] = v[row * TS:(row + 1) * TS]
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (by0 + ny / 2) / (1 << z)))))
    px_m = 40075016.686 * math.cos(math.radians(lat)) / (1 << z) / TS
    density = [0.0] * (w * h)
    max_h = [0.0] * (w * h)
    bz = 14
    k = 1 << (bz - z)
    for ty in range(ny * k):
        for tx in range(nx * k):
            data = buildings.tile(bz, bx0 * k + tx, by0 * k + ty)
            if not data:
                continue
            extent, rings = building_rings(data)
            unit = TS / k / extent          # 타일 좌표 → 격자 화소
            m_per_unit = unit * px_m
            m2_per_unit2 = m_per_unit * m_per_unit
            for area, cx, cy, rh in rings:
                if not (0 <= cx < extent and 0 <= cy < extent):
                    continue
                i = int(tx * TS / k + cx * unit)
                j = int(ty * TS / k + cy * unit)
                idx = j * w + i
                density[idx] += area * unit * unit
                area_m2 = area * m2_per_unit2
                # OpenMapTiles uses 5 m as the untagged default sentinel.
                eff_h = rh if rh > 5.5 else (7.0 if area_m2 < 350.0 else 12.0 if area_m2 < 1200.0 else 18.0)
                if eff_h > max_h[idx]:
                    max_h[idx] = eff_h
    out = bare_earth(height, density, w, h, px_m, max_h=max_h)
    tiles = {}
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            ox, oy = (x - bx0) * TS, (y - by0) * TS
            cut = lambda g: [v for row in range(TS) for v in g[(oy + row) * w + ox:(oy + row) * w + ox + TS]]
            new = cut(out)
            tiles[(x, y)] = (new, max(a - b for a, b in zip(cut(height), new)))
    return tiles


# 화소 하나라도 이만큼 내려간 타일만 담습니다. 나머지는 원본(Copernicus z13 DEM)을 그대로 씁니다.
KEEP_DROP_M = 1.0
BLOCK = 4


def has_city(buildings: PMTilesReader, z, x, y) -> bool:
    """이 타일에 문턱을 넘길 만큼 건물이 모인 자리(약 150 m 칸)가 있는가."""
    k = 1 << (14 - z)
    cells: dict = {}
    for dy in range(k):
        for dx in range(k):
            data = buildings.tile(14, x * k + dx, y * k + dy)
            if not data:
                continue
            extent, rings = building_rings(data)
            for area, cx, cy, _rh in rings:
                key = (dx, dy, int(cx * 8 // extent), int(cy * 8 // extent))
                cells[key] = cells.get(key, 0.0) + area / (extent / 8) ** 2
    return any(v > DENSITY_LO for v in cells.values())


def _run_block(job):
    z, block, members, bpath, cache, out, source = job
    done = out / f".done_{source}_{z}_{block[0]}_{block[1]}"
    if done.exists():
        return 0
    xs, ys = [m[0] for m in members], [m[1] for m in members]
    tiles = process_block(
        z,
        min(xs),
        min(ys),
        max(xs),
        max(ys),
        Buildings(bpath),
        cache,
        source=source,
        cop_samplers=_WORKER_COP_SAMPLERS if source == "copernicus" else None,
    )
    n = 0
    for x, y in members:
        heights, drop = tiles[(x, y)]
        if drop >= KEEP_DROP_M:
            (out / f"{z}_{x}_{y}.png").write_bytes(demb.encode_terrarium_png(heights, png_filter="up", quantize_step=4))
            n += 1
    done.touch()
    return n


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bbox", required=True, help="minLon,minLat,maxLon,maxLat")
    ap.add_argument("--zoom", type=int, default=13)
    ap.add_argument("--buildings", required=True, help="building 층이 든 MVT PMTiles(줌 14), 여럿이면 쉼표")
    ap.add_argument("--out", required=True, help="바뀐 타일 PNG 를 모으는 폴더(다시 돌리면 이어서)")
    ap.add_argument("--source", choices=("copernicus", "aws", "geotiff"), default="copernicus", help="원본 고도 소스 (기본 copernicus: 바다 0m 깔끔)")
    ap.add_argument("--geotiff", nargs="+", default=None, help="로컬 EPSG:4326 GeoTIFF 파일 경로 (--source geotiff 자동 전환)")
    ap.add_argument("--cache-dir", default=".cache/terrarium", help="AWS Terrarium 캐시 경로 (--source aws 전용)")
    ap.add_argument("--copernicus-cache-dir", default=".cache/copernicus-dem", help="Copernicus GLO-30 GeoTIFF 캐시 경로")
    ap.add_argument("--pmtiles", help="모은 타일을 담을 PMTiles 경로(manifest.json 을 같은 폴더에 병합)")
    ap.add_argument("--layer-id", default="kr-dem-city")
    ap.add_argument("--priority", type=int, default=135)
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 2))
    a = ap.parse_args()
    if a.geotiff:
        a.source = "geotiff"
    bbox = tuple(float(v) for v in a.bbox.split(","))
    w, s, e, n = bbox
    z = a.zoom
    x0, y0 = demb.lonlat_to_tile_xy(w, n, z)
    x1, y1 = demb.lonlat_to_tile_xy(e, s, z)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    tif_paths: list[str] = []
    use_geotiff_worker = a.source in ("copernicus", "geotiff")
    if a.source == "geotiff":
        tif_paths = [str(Path(p).expanduser().resolve()) for p in (a.geotiff or [])]
        if not tif_paths:
            print("[bare] --geotiff 파일이 지정되지 않았습니다.", file=sys.stderr)
            return 1
    elif a.source == "copernicus":
        # 패딩 1타일 여유를 포함해 Copernicus GeoTIFF 확보 (이미 캐시된 파일 재사용)
        pad_bbox = (w - 0.15, s - 0.15, e + 0.15, n + 0.15)
        tif_paths = [str(p) for p in demb.download_copernicus_tiles(pad_bbox, Path(a.copernicus_cache_dir))]
        if not tif_paths:
            print("[bare] 다운로드된 Copernicus GeoTIFF가 없습니다.", file=sys.stderr)
            return 1
    reader = Buildings(a.buildings)
    blocks: dict = {}
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            if has_city(reader, z, x, y):
                blocks.setdefault((x // BLOCK, y // BLOCK), []).append((x, y))
    print(
        f"[bare] 소스={a.source}, 도심 후보 {sum(map(len, blocks.values()))}장 / "
        f"{(x1 - x0 + 1) * (y1 - y0 + 1)}장, 묶음 {len(blocks)}",
        flush=True,
    )
    worker_source = "copernicus" if use_geotiff_worker else "aws"
    jobs = [(z, k, v, a.buildings, Path(a.cache_dir), out, worker_source) for k, v in sorted(blocks.items())]
    if jobs:
        pool_kwargs = (
            {"initializer": _init_copernicus_worker, "initargs": (tif_paths,)}
            if use_geotiff_worker
            else {}
        )
        with concurrent.futures.ProcessPoolExecutor(a.workers, **pool_kwargs) as pool:
            for i, _ in enumerate(pool.map(_run_block, jobs), 1):
                if i % 20 == 0 or i == len(jobs):
                    print(f"[bare] {i}/{len(jobs)}", flush=True)
    files = sorted(out.glob(f"{z}_*.png"))
    print(f"[bare] 바뀐 타일 {len(files)}장, {sum(f.stat().st_size for f in files) / 1e6:.0f} MB → {out}")
    if a.pmtiles:
        import re as _re
        target = Path(a.pmtiles)
        _vm = _re.search(r"_(v\d+)\.pmtiles$", target.name)
        _version = _vm.group(1) if _vm else "v1"
        entries = {tuple(int(v) for v in f.stem.split("_")): f.read_bytes() for f in files}
        demb.write_pmtiles_v3(target, entries, bbox, z, z, metadata={"name": a.layer_id, "format": "png", "encoding": "terrarium"})
        demb.merge_manifest(target.parent / "manifest.json", {
            "id": a.layer_id, "kind": "dem", "url": f"./{target.name}", "bbox": [round(v, 5) for v in bbox],
            "minZoom": z, "maxZoom": z, "version": _version, "priority": a.priority,
        })
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
