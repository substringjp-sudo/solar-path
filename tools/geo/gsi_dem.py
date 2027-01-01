"""
gsi_dem.py — 일본 국토지리원 5 m 표고 타일을 z13 격자(약 15 m)로 압축해, 있는 칸은 그 값으로 바꿉니다.

- 원본: https://cyberjapandata.gsi.go.jp/xyz/{dem5a_png|dem5b_png|dem5c_png}/15/{x}/{y}.png (건물 · 나무를 뺀 땅 높이).
  정밀한 순서(a → b → c)로 읽고, 앞의 것이 빈 화소만 뒤의 것으로 채웁니다.
- z15 화소 4×4 의 평균 = z13 칸 하나. 화소가 4개보다 적게 찬 칸은 빈 칸으로 봅니다.
- 빈 칸은 지금 자료(건물을 지운 Copernicus)를 쓰되, 가장 가까운 5 m 칸에서 잰 차이를 거리에 따라 줄여 가며 더해 턱을 없앱니다.
  Copernicus 가 물로 눌러 둔 곳(완전히 평평한 넓은 칸)과 바다는 건드리지 않습니다.

도로 다듬기 · 물길 깎기보다 **먼저** 부릅니다(뒤에 부르면 깎은 것이 지워짐).
"""
from __future__ import annotations

import io
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

URL = "https://cyberjapandata.gsi.go.jp/xyz/{layer}/15/{x}/{y}.png"
LAYERS = ("dem5a_png", "dem5b_png", "dem5c_png")
MIN_FILLED = 4          # z13 칸(화소 16개)에 이만큼은 차 있어야 씀
FADE_M = 200.0          # 빈 칸으로 번지는 차이가 1/e 로 줄어드는 거리
SEA_M = 0.3             # 지금 자료가 이보다 낮은 빈 칸은 바다로 봄
WATER_CELLS = 40        # 이보다 넓은 '완전 평평'은 Copernicus 가 눌러 둔 물


def decode(png: bytes) -> np.ndarray:
    v = np.asarray(Image.open(io.BytesIO(png)).convert("RGB")).astype(np.int64)
    q = v[..., 0] * 65536 + v[..., 1] * 256 + v[..., 2]
    h = np.where(q > 1 << 23, q - (1 << 24), q) * 0.01
    h[q == 1 << 23] = np.nan
    return h


def _get(layer: str, x: int, y: int, cache: Path) -> bytes | None:
    """없는 타일(404)은 None. 통신 오류는 '없음'으로 넘기지 않고 멈춥니다."""
    f = cache / f"{layer}_{x}_{y}.png"
    if f.exists():
        return f.read_bytes() or None
    for i in range(5):
        try:
            with urllib.request.urlopen(URL.format(layer=layer, x=x, y=y), timeout=20) as r:
                b = r.read()
            break
        except urllib.error.HTTPError as e:
            if e.code == 404:
                b = b""
                break
            if i == 4:
                raise
        except OSError:
            if i == 4:
                raise
        time.sleep(1.5 * (i + 1))
    tmp = f.with_suffix(".tmp")
    tmp.write_bytes(b)
    tmp.replace(f)
    return b or None


def _tile15(x: int, y: int, cache: Path) -> np.ndarray:
    out = np.full((256, 256), np.nan)
    for layer in LAYERS:
        b = _get(layer, x, y, cache)
        if b:
            h = decode(b)
            out = np.where(np.isnan(out), h, out)
        if not np.isnan(out).any():
            break
    return out


def tile13(x: int, y: int, cache: Path, pool: ThreadPoolExecutor) -> np.ndarray:
    parts = list(pool.map(lambda k: _tile15(x * 4 + k % 4, y * 4 + k // 4, cache), range(16)))
    a = np.vstack([np.hstack(parts[j * 4:j * 4 + 4]) for j in range(4)]).reshape(256, 4, 256, 4)
    n = (~np.isnan(a)).sum((1, 3))
    return np.where(n >= MIN_FILLED, np.nansum(a, (1, 3)) / np.maximum(n, 1), np.nan)


def merge(base: np.ndarray, fine: np.ndarray, px_m: float) -> np.ndarray:
    """5 m 를 압축한 값 fine(빈 칸 NaN)을 지금 자료 base 에 합칩니다."""
    ok = ~np.isnan(fine)
    if not ok.any():
        return base
    diff = np.where(ok, fine - base, 0.0)
    k = ndimage.gaussian_filter(ok.astype(np.float64), 4)
    smooth = ndimage.gaussian_filter(diff, 4) / np.maximum(k, 1e-6)      # 칸 하나의 튐이 번지지 않게
    dist, (iy, ix) = ndimage.distance_transform_edt(~ok, return_indices=True)
    flat = (ndimage.maximum_filter(base, 3) - ndimage.minimum_filter(base, 3)) < 0.01
    lab, n = ndimage.label(flat)
    water = flat & (np.bincount(lab.ravel(), minlength=n + 1)[lab] >= WATER_CELLS)
    water = ndimage.binary_dilation(water) | (base <= SEA_M)
    filled = base + np.where(water, 0.0, smooth[iy, ix] * np.exp(-dist * px_m / FADE_M))
    return np.where(ok, fine, filled).astype(np.float32)


def apply(g, cache: Path, workers: int = 8) -> dict:
    """carve_rivers.Grid 의 높이를 그 자리에서 바꾸고, 점검용 수치를 냅니다."""
    cache.mkdir(parents=True, exist_ok=True)
    fine = np.full(g.h.shape, np.nan)
    with ThreadPoolExecutor(workers) as pool:
        for ty in range(g.ny):
            for tx in range(g.nx):
                fine[ty * 256:(ty + 1) * 256, tx * 256:(tx + 1) * 256] = tile13(g.x0 + tx, g.y0 + ty, cache, pool)
    land = g.h > SEA_M
    ok = ~np.isnan(fine)
    d = (g.h - fine)[ok & land]
    stats = {"land_covered": float((ok & land).sum() / max(1, land.sum())), "bias_before": float(np.median(d)) if d.size else 0.0}
    g.h = merge(g.h, fine, g.px)
    g.trust = ok      # 땅을 그대로 잰 칸: 도로 · 물길이 낮아진 만큼만 옆을 건드림(grade_roads · carve_rivers)
    return stats
