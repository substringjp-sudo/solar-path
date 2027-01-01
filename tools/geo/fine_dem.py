"""
fine_dem.py — 공개 지형 Mapterhorn 에서 맨땅 높이를 z13 격자(약 15 m)로 읽어, 지금 자료를 그 값으로 바꿉니다(일본).

- 원본: https://download.mapterhorn.com/planet.pmtiles (z12 · 512 px = z13 칸 그대로, 필요한 타일만 부분 요청).
  일본은 국토지리원 기반지도정보 1 · 5 · 10 m(건물 · 나무를 뺀 땅)이 사용 승인(R 8JHs 131)을 받아 들어 있음.
  출처에 Mapterhorn · 국토지리원 · 승인 번호를 적을 것.
- 측량이 없는 칸(바다 · 넓은 강)은 Mapterhorn 도 Copernicus 로 채워 두므로, 물인데 지금 자료와 값이 같은 칸은 '빈 칸'으로 봅니다.
- 빈 칸은 지금 자료(건물을 지운 Copernicus)를 쓰되, 가장 가까운 잰 칸에서의 차이를 거리에 따라 줄여 가며 더해 턱을 없앱니다.
- Mapterhorn 에 Copernicus 만 있는 나라(한국 등)에는 쓰지 말 것: 나무 높이가 섞인 값을 맨땅으로 믿게 됨.

도로 다듬기 · 물길 깎기보다 **먼저** 부릅니다(뒤에 부르면 깎은 것이 지워짐).
"""
from __future__ import annotations

import bisect
import gzip
import io
import struct
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

URL = "https://download.mapterhorn.com/planet.pmtiles"
CREDIT = "Mapterhorn (国土地理院 基盤地図情報, 測量法に基づく国土地理院長承認（使用）R 8JHs 131)"
Z = 12                  # 512 px 타일이라 한 칸이 z13 · 256 px 와 같음
SAME_M = 0.26           # 물에서 지금 자료와 이 안으로 같으면 Copernicus 로 채운 칸(값 눈금 0.25 m)
FADE_M = 200.0          # 빈 칸으로 번지는 차이가 1/e 로 줄어드는 거리
SEA_M = 0.3             # 지금 자료가 이보다 낮은 빈 칸은 바다로 봄
WATER_CELLS = 40        # 이보다 넓은 '완전 평평'은 Copernicus 가 눌러 둔 물


def _varints(b: bytes, p: int, n: int):
    out = []
    for _ in range(n):
        r = s = 0
        while True:
            c = b[p]
            p += 1
            r |= (c & 127) << s
            s += 7
            if c < 128:
                break
        out.append(r)
    return out, p


def _directory(b: bytes):
    """PMTiles v3 목록 → (id, 연속 수, 길이, 위치)."""
    b = gzip.decompress(b) if b[:2] == b"\x1f\x8b" else b
    (n,), p = _varints(b, 0, 1)
    d, p = _varints(b, p, n)
    run, p = _varints(b, p, n)
    size, p = _varints(b, p, n)
    o, p = _varints(b, p, n)
    ids, off = [], []
    for i in range(n):
        ids.append(d[i] + (ids[-1] if i else 0))
        off.append(off[-1] + size[i - 1] if i and o[i] == 0 else o[i] - 1)
    return ids, run, size, off


def tile_id(z: int, x: int, y: int) -> int:
    d, s, n = 0, 1 << (z - 1), (1 << z) - 1
    while s:
        rx, ry = int(x & s > 0), int(y & s > 0)
        d += s * s * ((3 * rx) ^ ry)
        if not ry:
            if rx:
                x, y = n - x, n - y
            x, y = y, x
        s >>= 1
    return (4 ** z - 1) // 3 + d


class Source:
    """원격 PMTiles 에서 타일을 읽어 폴더에 모아 둡니다. 통신 오류는 '없음'으로 넘기지 않고 멈춥니다."""

    def __init__(self, cache: Path) -> None:
        self.cache = cache
        cache.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.leaves: dict = {}
        self.root = None

    def _range(self, off: int, n: int) -> bytes:
        for i in range(5):
            try:
                req = urllib.request.Request(URL, headers={"Range": f"bytes={off}-{off + n - 1}", "User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req, timeout=60) as r:
                    b = r.read(n + 1)
                if len(b) == n:
                    return b
                raise OSError(f"{n} B 를 청했는데 {len(b)} B 가 옴")
            except OSError:
                if i == 4:
                    raise
            time.sleep(1.5 * (i + 1))
        raise AssertionError

    def _find(self, tid: int) -> bytes | None:
        with self.lock:
            if self.root is None:
                ro, rl, _, _, self.leaf0, _, self.data0, _ = struct.unpack("<8Q", self._range(0, 127)[8:72])
                self.root = _directory(self._range(ro, rl))
        d = self.root
        for _ in range(4):
            i = bisect.bisect_right(d[0], tid) - 1
            if i < 0:
                return None
            if d[1][i]:
                return self._range(self.data0 + d[3][i], d[2][i]) if tid < d[0][i] + d[1][i] else None
            with self.lock:
                k = d[3][i]
                if k not in self.leaves:
                    self.leaves[k] = _directory(self._range(self.leaf0 + k, d[2][i]))
                d = self.leaves[k]
        return None

    def tile(self, x: int, y: int) -> np.ndarray:
        f = self.cache / f"mapterhorn_{Z}_{x}_{y}.webp"
        if f.exists():
            b = f.read_bytes()
        else:
            b = self._find(tile_id(Z, x, y)) or b""
            tmp = f.with_suffix(".tmp")
            tmp.write_bytes(b)
            tmp.replace(f)
        if not b:
            return np.full((512, 512), np.nan)
        v = np.asarray(Image.open(io.BytesIO(b)).convert("RGB")).astype(np.float64)
        if v.shape[0] != 512:
            raise ValueError(f"타일 크기가 512 가 아님: {v.shape}")
        return v[..., 0] * 256 + v[..., 1] + v[..., 2] / 256 - 32768


def still_water(base: np.ndarray) -> np.ndarray:
    """Copernicus 가 평평하게 눌러 둔 물과 바다."""
    flat = (ndimage.maximum_filter(base, 3) - ndimage.minimum_filter(base, 3)) < 0.01
    lab, n = ndimage.label(flat)
    water = flat & (np.bincount(lab.ravel(), minlength=n + 1)[lab] >= WATER_CELLS)
    return ndimage.binary_dilation(water) | (base <= SEA_M)


def merge(base: np.ndarray, fine: np.ndarray, px_m: float) -> np.ndarray:
    """맨땅 값 fine(빈 칸 NaN)을 지금 자료 base 에 합칩니다."""
    ok = ~np.isnan(fine)
    if not ok.any():
        return base
    diff = np.where(ok, fine - base, 0.0)
    k = ndimage.gaussian_filter(ok.astype(np.float64), 4)
    smooth = ndimage.gaussian_filter(diff, 4) / np.maximum(k, 1e-6)      # 칸 하나의 튐이 번지지 않게
    dist, (iy, ix) = ndimage.distance_transform_edt(~ok, return_indices=True)
    filled = base + np.where(still_water(base), 0.0, smooth[iy, ix] * np.exp(-dist * px_m / FADE_M))
    return np.where(ok, fine, filled).astype(np.float32)


def apply(g, cache: Path, workers: int = 8) -> dict:
    """carve_rivers.Grid 의 높이를 그 자리에서 바꾸고, 점검용 수치를 냅니다."""
    src = Source(cache)
    fine = np.full(g.h.shape, np.nan)
    jobs = [(x, y) for y in range(g.y0 // 2, (g.y0 + g.ny - 1) // 2 + 1) for x in range(g.x0 // 2, (g.x0 + g.nx - 1) // 2 + 1)]
    with ThreadPoolExecutor(workers) as pool:
        for (x, y), t in zip(jobs, pool.map(lambda k: src.tile(*k), jobs)):
            r, c = (y * 2 - g.y0) * 256, (x * 2 - g.x0) * 256        # 이 타일의 왼쪽 위가 놓일 칸(밖이면 음수)
            r0, c0 = max(r, 0), max(c, 0)
            r1, c1 = min(r + 512, fine.shape[0]), min(c + 512, fine.shape[1])
            fine[r0:r1, c0:c1] = t[r0 - r:r1 - r, c0 - c:c1 - c]
    fine[still_water(g.h) & (np.abs(fine - g.h) <= SAME_M)] = np.nan
    land = g.h > SEA_M
    ok = ~np.isnan(fine)
    d = (g.h - fine)[ok & land]
    stats = {"land_covered": float((ok & land).sum() / max(1, land.sum())), "bias_before": float(np.median(d)) if d.size else 0.0}
    g.h = merge(g.h, fine, g.px)
    g.trust = ok      # 땅을 그대로 잰 칸: 도로 · 물길이 낮아진 만큼만 옆을 건드림(grade_roads · carve_rivers)
    return stats
