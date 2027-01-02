#!/usr/bin/env python3
"""
carve_rivers.py — 물길이 **아래로만 흐르게** 지형 타일을 깎습니다(시험판).

왜: 표면 고도 자료에는 다리 · 둑 · 나무가 섞여 강을 따라 1 km 에 15 m 쯤 되돌아 올라갑니다. 앱은 물을 지형 표면에 칠하므로
    타일의 물 자리 고도가 곧 수면입니다. 여기서 수면을 정해 새겨 두면 실행 중에 할 일이 늘지 않습니다.

차례
  1. OSM 물길 선(상류 → 하류로 그림)을 이어 줄기로 나눕니다. 합류점에서는 급이 높고 상류가 긴 쪽이 본류.
  2. 줄기마다 20 m 간격으로 낮은 고도를 읽습니다. 다리 밑 · 복개 구간은 읽지 않습니다(땅이 아니라 구조물 높이).
  3. 하류로 갈수록 낮아지기만 하는 값을 맞춥니다(단조 회귀, 낮은 분위수). 본류 먼저, 지류는 합류점 수위보다 낮아지지 않게.
     보 · 댐 · 폭포에서만 층을 남기고 나머지는 250 m 로 고릅니다. 호수는 한 높이.
  4. 물 면은 가장 가까운 줄기 수위, 물 밖은 물가에서 비탈로 올라와 원래 땅과 만납니다. 비탈보다 낮은 땅은 그대로.
  5. 바뀐 타일만 PMTiles(kind = dem-rivers)로 담습니다. 앱은 `rivers` 를 켰을 때만 읽습니다.

쓰기: uv run --with numpy --with scipy --with pillow python tools/geo/carve_rivers.py \
        --bbox 126.60,37.25,127.60,37.85 --osm .cache/osm-extract/south-korea-latest.osm.pbf --pmtiles .cache/geo-trial/kr_rivers_v1.pmtiles
"""
from __future__ import annotations

import argparse
import importlib.util
import io
import json
import math
import subprocess
import tempfile
from collections import defaultdict
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("bare_earth", HERE / "bare_earth.py")
bare = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bare)
demb = bare.demb

TS = 256
STEP_M = 20.0
RANK = {"river": 4, "canal": 3, "stream": 2, "drain": 1, "ditch": 0}
# 물 면(폴리곤)이 없는 물길에서 이보다 깊이 파야 하면 표시 안 된 복개 · 잘못 그린 선으로 보고 파지 않습니다(m).
MAX_CUT = {"river": 12.0, "canal": 6.0, "stream": 6.0, "drain": 3.0, "ditch": 3.0}
QUANT = 0.2            # 수위 = 낮은 고도의 이 분위수(표면 자료의 솟음은 물이 아니라 구조물)
SMOOTH_M = 250.0       # 보가 없는 자리의 층을 고르는 길이
WIDE_DROP_M = 2.0      # 넓은 강은 이만큼 더 내림(표면 자료의 강 수면은 실제보다 높게 나옴 · 다리 아래 틈)
WIDE_HALF_M = 40.0     # 넓은 강 = 물가까지 이보다 먼 자리가 있는 물
BANK_SLOPE = 0.5       # 물가 비탈(1:2)
BANK_FREE_M = 0.4      # 물가 땅은 수면보다 이만큼 위에서 시작
# 땅을 그대로 잰 칸(g.trust, 예: 5 m 표고)에서 쓰는 값. 나무 · 건물이 섞이지 않아 이웃 최솟값 · 긴 고르기 · 비탈 깎기가 필요 없습니다.
TRUST_MAX_CUT = {"river": 4.0, "canal": 3.0, "stream": 3.0, "drain": 2.0, "ditch": 2.0}
TRUST_MAX_RAISE = 1.0   # 맨땅 자료를 쓸 때 수면이 그 칸에서 잰 높이보다 높아질 수 있는 한계
TIDE_M = 0.5            # 이보다 낮게 잰 수면은 바다와 이어진 물이라 올리지 않음(강 물 도형이 중심선보다 바다 쪽으로 더 뻗은 어귀)
TRUST_SMOOTH_M = 60.0
TRUST_BANK_SLOPE = 1.0 # 물길이 낮아진 만큼만, 물가에서 1:1 로 줄어들게
KEEP_M = 0.5           # 화소 하나라도 이만큼 바뀐 타일만 담음


def osm(pbf: Path, bbox, filters, geom, tmp: Path, name: str):
    """bbox 를 잘라 필터에 맞는 도형을 GeoJSON 으로 냅니다."""
    clip = tmp / "clip.osm.pbf"
    if not clip.exists():
        subprocess.run(["osmium", "extract", "-s", "smart", "-b", ",".join(map(str, bbox)), str(pbf), "-o", str(clip)], check=True)
    sub, out = tmp / f"{name}.osm.pbf", tmp / f"{name}.geojsonseq"
    subprocess.run(["osmium", "tags-filter", str(clip), *filters, "-o", str(sub), "--overwrite"], check=True)
    subprocess.run(["osmium", "export", str(sub), f"--geometry-types={geom}", "-f", "geojsonseq", "-o", str(out), "--overwrite"],
                   check=True, stderr=subprocess.DEVNULL)
    for line in open(out, encoding="utf8"):
        s = line.strip("\x1e\r\n ")
        if not s:
            continue
        f = json.loads(s)
        yield f["properties"], f["geometry"]


class Grid:
    def __init__(self, bbox, z, bare_dir: Path, raw_dir: Path, cop_samplers: list | None = None):
        w, s, e, n = bbox
        self.z = z
        self.x0, self.y0 = demb.lonlat_to_tile_xy(w, n, z)
        self.x1, self.y1 = demb.lonlat_to_tile_xy(e, s, z)
        self.nx, self.ny = self.x1 - self.x0 + 1, self.y1 - self.y0 + 1
        self.h = np.zeros((self.ny * TS, self.nx * TS), np.float32)
        lat = (s + n) / 2
        self.px = 40075016.686 * math.cos(math.radians(lat)) / (1 << z) / TS
        for ty in range(self.ny):
            for tx in range(self.nx):
                x, y = self.x0 + tx, self.y0 + ty
                p = bare_dir / f"{z}_{x}_{y}.png"
                if p.exists():
                    a = np.asarray(Image.open(p).convert("RGB")).astype(np.float32)
                    self.h[ty * TS:(ty + 1) * TS, tx * TS:(tx + 1) * TS] = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
                elif cop_samplers is not None:
                    tile_h = bare._sample_copernicus_tile(z, x, y, cop_samplers)
                    self.h[ty * TS:(ty + 1) * TS, tx * TS:(tx + 1) * TS] = np.asarray(tile_h, dtype=np.float32).reshape(TS, TS)
                else:
                    bare.fetch_aws(z, x, y, raw_dir)
                    p = raw_dir / f"{z}_{x}_{y}.png"
                    a = np.asarray(Image.open(p).convert("RGB")).astype(np.float32)
                    self.h[ty * TS:(ty + 1) * TS, tx * TS:(tx + 1) * TS] = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768

    def xy(self, lonlat):
        """경위도 → 격자 화소(연속값, 칸 i 는 [i, i+1))."""
        a = np.asarray(lonlat, float).reshape(-1, 2)
        n = 1 << self.z
        r = np.radians(a[:, 1])
        u = (a[:, 0] + 180) / 360 * n
        v = (1 - np.log(np.tan(r) + 1 / np.cos(r)) / np.pi) / 2 * n
        return np.stack([(u - self.x0) * TS, (v - self.y0) * TS], 1)

    def mask(self):
        im = Image.new("L", (self.nx * TS, self.ny * TS), 0)
        return im, ImageDraw.Draw(im)


def resample(pts, px):
    """꺾은선을 STEP_M 간격 점으로(양 끝 점은 지킴)."""
    seg = np.hypot(*np.diff(pts, axis=0).T) * px
    s = np.concatenate([[0], np.cumsum(seg)])
    n = max(1, int(round(s[-1] / STEP_M)))
    t = np.linspace(0, s[-1], n + 1)
    return np.stack([np.interp(t, s, pts[:, 0]), np.interp(t, s, pts[:, 1])], 1)


def monotone(obs):
    """하류로 내려가기만 하는 값(뭉치마다 낮은 분위수). NaN 은 이웃으로 메웁니다."""
    ok = np.flatnonzero(np.isfinite(obs))
    if not len(ok):
        return None
    blocks = []
    for i in ok:
        vals = [obs[i]]
        q = obs[i]
        while blocks and blocks[-1][1] < q:
            pv, _ = blocks.pop()
            vals = pv + vals if len(pv) >= len(vals) else pv + vals
            q = float(np.quantile(vals, QUANT))
        blocks.append((vals, q))
    fit = np.concatenate([np.full(len(v), q) for v, q in blocks])
    return np.interp(np.arange(len(obs)), ok, fit)


def smooth(level, breaks, r):
    """층을 고릅니다. 보(breaks)는 넘지 않습니다. 이동 평균은 내려가기만 하는 성질을 지킵니다."""
    out = level.copy()
    cuts = [0, *sorted(breaks), len(level)]
    for a, b in zip(cuts, cuts[1:]):
        if b - a > 2:
            k = min(r, (b - a - 1) // 2)
            if k > 0:
                p = np.pad(level[a:b], k, mode="edge")
                out[a:b] = np.convolve(p, np.ones(2 * k + 1) / (2 * k + 1), "valid")
    return out


def carve(g: Grid, bbox, pbf: Path, graded=None, keep=None, report=None, debug=None):
    """물길을 새긴 높이를 냅니다. 수위는 g.h(건물만 지운 땅)에서 읽고, graded(도로를 다듬은 땅)가 있으면 그 위에 새깁니다.
    keep 인 칸(노면)은 물가 비탈로 깎지 않습니다. 돌려주는 값: (새 높이, 물 칸)."""
    H, W = g.h.shape
    top = g.h if graded is None else graded

    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        ways = []
        for p, geo in osm(pbf, bbox, ["w/waterway=river,canal,stream,drain,ditch"], "linestring", tmp, "ways"):
            c = p.get("waterway")
            if c not in RANK or p.get("intermittent") == "yes" and c in ("drain", "ditch"):
                continue
            closed = p.get("tunnel", "no") != "no" or p.get("covered", "no") != "no" or p.get("layer", "0").startswith("-") and c != "river"
            ways.append((c, p.get("name", ""), closed, geo["coordinates"]))
        polys = []
        for p, geo in osm(pbf, bbox, ["a/natural=water", "a/waterway=riverbank"], "polygon", tmp, "water"):
            if p.get("water") in ("wastewater", "fountain") or p.get("covered") == "yes":
                continue
            flow = p.get("water") in ("river", "canal", "stream") or p.get("waterway") == "riverbank"
            flow = 1 if flow else (0 if p.get("water") in ("lake", "reservoir", "pond", "basin", "oxbow", "lagoon", "moat") else 2)
            polys.append((flow, geo["coordinates"] if geo["type"] == "MultiPolygon" else [geo["coordinates"]]))
        n_water = len(polys)
        # 섬은 강 도형의 구멍으로 빠져 있지 않을 때가 있습니다(밤섬 · 선유도). 큰 도형부터 번갈아 칠합니다.
        for p, geo in osm(pbf, bbox, ["a/place=island,islet"], "polygon", tmp, "island"):
            polys.append((None, geo["coordinates"] if geo["type"] == "MultiPolygon" else [geo["coordinates"]]))
        im, d = g.mask()
        for p, geo in osm(pbf, bbox, ["w/bridge"], "linestring", tmp, "bridge"):
            if p.get("bridge") == "no" or not ("highway" in p or "railway" in p):
                continue
            d.line([tuple(v) for v in g.xy(geo["coordinates"])], fill=1, width=4)
        bridge = np.asarray(im).astype(bool)
        weir_nodes = set()
        for p, geo in osm(pbf, bbox, ["nw/waterway=weir,dam,waterfall,lock_gate"], "point,linestring", tmp, "weir"):
            cs = [geo["coordinates"]] if geo["type"] == "Point" else geo["coordinates"]
            weir_nodes.update((round(x, 7), round(y, 7)) for x, y in cs)
    print(f"[river] 물길 {len(ways)} (복개 {sum(w[2] for w in ways)}), 물 면 {n_water}, 섬 {len(polys) - n_water}, 보 꼭짓점 {len(weir_nodes)}", flush=True)

    trust = getattr(g, "trust", None)
    # 물 면 마스크. 호수는 따로 번호를 줍니다.
    im, d = g.mask()
    lake_im = Image.new("I", (W, H), 0)
    ld = ImageDraw.Draw(lake_im)
    def area(ring):
        q = np.asarray(ring, float)
        x, y = q[:, 0] - q[0, 0], q[:, 1] - q[0, 1]
        return abs(float(np.dot(x, np.roll(y, 1)) - np.dot(y, np.roll(x, 1))))

    # 땅을 그대로 잰 칸에서는 물이 칸을 반 넘게 덮은 자리만 물입니다(도형이 스치기만 한 둑 · 절벽 칸은 땅). 3배로 그려 셉니다.
    big = Image.new("L", (W * 3, H * 3), 0) if trust is not None else None

    li = steep = 0
    unnamed = set()
    # 묶음 도형도 조각마다 따로(떨어진 못들이 한 높이가 되지 않게)
    for flow, poly in sorted(((f, q) for f, mp in polys for q in mp), key=lambda t: -area(t[1][0])):
        li += 1
        out = [tuple(v - 0.5) for v in g.xy(poly[0])]
        if len(out) < 3:
            continue
        holes = [[tuple(v - 0.5) for v in g.xy(r)] for r in poly[1:] if len(r) > 3]
        xs, ys = [v[0] for v in out], [v[1] for v in out]
        bx, by = int(max(0, min(xs) - 1)), int(max(0, min(ys) - 1))
        ex, ey = int(min(W, max(xs) + 2)), int(min(H, max(ys) + 2))
        if ex <= bx or ey <= by:
            continue
        one = Image.new("L", (ex - bx, ey - by), 0)
        od = ImageDraw.Draw(one)
        od.polygon([(x - bx, y - by) for x, y in out], fill=255)
        for r in holes:
            od.polygon([(x - bx, y - by) for x, y in r], fill=0)
        if flow in (0, 2):
            # 못 · 저수지인데 안쪽 땅이 크게 기울었으면 잘못 그린 도형(산비탈)입니다.
            q = g.h[by:ey, bx:ex][np.asarray(one) > 0]
            if len(q) and np.quantile(q, 0.9) - np.quantile(q, 0.1) > 15:
                steep += 1
                continue
        if flow == 2:
            unnamed.add(li)
        im.paste(0 if flow is None else 1, (bx, by), one)
        if big is not None:
            up3 = lambda q: [((x + 0.5 - bx) * 3 - 0.5, (y + 0.5 - by) * 3 - 0.5) for x, y in q]
            one3 = Image.new("L", ((ex - bx) * 3, (ey - by) * 3), 0)
            od = ImageDraw.Draw(one3)
            od.polygon(up3(out), fill=255)
            for q in holes:
                od.polygon(up3(q), fill=0)
            big.paste(0 if flow is None else 1, (bx * 3, by * 3), one3)
        lake_im.paste(li if flow in (0, 2) else 0, (bx, by), one)
    water = np.asarray(im).astype(bool)
    lake = np.asarray(lake_im).astype(np.int32)
    if big is not None:
        cov = np.asarray(big).reshape(H, 3, W, 3).sum((1, 3), dtype=np.uint8)
        land = trust & (cov < 5)
        water &= ~land
        lake[land] = 0
        del big, cov
    # 물 면을 가로지르는 다리 자리는 물이지만 높이는 못 믿습니다.
    print(f"[river] 기울어 뺀 물 도형 {steep}", flush=True)
    halfw = ndimage.distance_transform_edt(water) * g.px

    # 읽을 고도: 다리를 뺀 3×3 칸 최솟값
    src = np.where(bridge, np.inf, g.h)
    low = ndimage.minimum_filter(src, 3)

    def at(arr, p):
        i = np.clip(p[:, 0].astype(int), 0, W - 1)
        j = np.clip(p[:, 1].astype(int), 0, H - 1)
        return arr[j, i]

    # ── 점 그래프 ──
    key_id: dict = {}
    P, down, cls, nm, closed_pt, weir = [], defaultdict(list), [], [], [], []

    def node(k, p, c, name, cl):
        i = key_id.get(k)
        if i is None:
            i = len(P)
            key_id[k] = i
            P.append(p); cls.append(c); nm.append(name); closed_pt.append(cl); weir.append(k in weir_nodes)
        else:
            closed_pt[i] = closed_pt[i] and cl
            if RANK[c] > RANK[cls[i]]:
                cls[i], nm[i] = c, name
        return i

    flipped = 0
    shared = defaultdict(int)
    for w in ways:
        for v in w[3]:
            shared[(round(v[0], 7), round(v[1], 7))] += 1
    for wi, (c, name, cl, co) in enumerate(ways):
        px = g.xy(co)
        # 구역 밖으로 이어진 선은 지웁니다(걸친 선은 남기되 밖의 점은 고도를 읽지 않음).
        if not ((px[:, 0] >= 0) & (px[:, 1] >= 0) & (px[:, 0] < W) & (px[:, 1] < H)).any():
            continue
        # 뚜렷이 거꾸로 그린 선은 뒤집습니다.
        ln = float(np.hypot(*np.diff(px, axis=0).T).sum()) * g.px
        if not cl and ln >= 200:
            q = at(low, px)
            k = max(1, len(q) // 5)
            q0, q1 = np.min(q[:k]), np.min(q[-k:])
            if np.isfinite(q0) and np.isfinite(q1) and q1 - q0 > max(5.0, 0.01 * ln):
                co, px = co[::-1], px[::-1]
                flipped += 1
        # 이어지는 꼭짓점 · 보에서 끊어 그 사이만 고르게 나눕니다.
        ks = [(round(v[0], 7), round(v[1], 7)) for v in co]
        stop = [i for i, k in enumerate(ks) if i in (0, len(ks) - 1) or shared[k] > 1 or k in weir_nodes]
        prev = node(ks[0], px[0], c, name, cl)
        for i0, i1 in zip(stop, stop[1:]):
            r = resample(px[i0:i1 + 1], g.px)
            for q in range(1, len(r)):
                k = ks[i1] if q == len(r) - 1 else (wi, i0, q)
                cur = node(k, r[q], c, name, cl)
                if cur != prev:
                    down[prev].append(cur)
                prev = cur
    P = np.array(P, dtype=float).reshape(-1, 2)
    N = len(P)
    up = defaultdict(list)
    for i, ds in down.items():
        for j in ds:
            up[j].append(i)

    # 상류 길이(위상 차례). 고리에 든 점은 줄기에서 빠집니다.
    indeg = np.zeros(N, int)
    for j, us in up.items():
        indeg[j] = len(us)
    order, todo = [], [i for i in range(N) if indeg[i] == 0]
    length = np.zeros(N)
    while todo:
        i = todo.pop()
        order.append(i)
        for j in down.get(i, []):
            length[j] = max(length[j], length[i] + 1)
            indeg[j] -= 1
            if indeg[j] == 0:
                todo.append(j)
    print(f"[river] 점 {N}, 뒤집은 선 {flipped}, 고리에 든 점 {N - len(order)}", flush=True)

    # ── 줄기 나누기: 하류 끝에서 거슬러 오릅니다 ──
    pos = {i: k for k, i in enumerate(order)}
    stem_of = np.full(N, -1)
    stems = []
    # 하류 쪽 점일수록 먼저. 같은 줄기는 이름 · 급 · 상류 길이로 잇습니다.
    for i in sorted(order, key=lambda i: (-RANK[cls[i]], -length[i])):
        if stem_of[i] >= 0:
            continue
        path = [i]
        stem_of[i] = len(stems)
        # 아래로
        j = i
        while True:
            c = [k for k in down.get(j, []) if k in pos]
            if not c:
                end = None
                break
            free = [k for k in c if stem_of[k] < 0]
            if not free or len(free) < len(c) and RANK[cls[free[0]]] < RANK[cls[j]]:
                end = next(k for k in c if stem_of[k] >= 0) if len(free) < len(c) else free[0]
                break
            j = max(free, key=lambda k: (RANK[cls[k]], nm[k] == nm[j], length[k]))
            stem_of[j] = len(stems)
            path.append(j)
        # 위로
        j = i
        head = []
        while True:
            c = [k for k in up.get(j, []) if k in pos and stem_of[k] < 0]
            if not c:
                break
            j = max(c, key=lambda k: (RANK[cls[k]], nm[k] == nm[j], length[k]))
            stem_of[j] = len(stems)
            head.append(j)
        path = head[::-1] + path
        src_nodes = [k for k in up.get(path[0], []) if k in pos and stem_of[k] >= 0]
        stems.append((path, end, src_nodes))

    # ── 수위 ──
    level = np.full(N, np.nan)
    obs = at(low, P).astype(float)
    in_trust = np.zeros(N, bool)
    if trust is not None:       # 이웃 최솟값은 비탈에서 골짜기 바닥이 아니라 아래쪽 비탈을 읽음
        in_trust = at(trust, P) & ~at(bridge, P)
        obs[in_trust] = at(g.h, P)[in_trust]
    obs[~np.isfinite(obs)] = np.nan
    obs[np.array(closed_pt, dtype=bool)] = np.nan
    outside = (P[:, 0] < 0) | (P[:, 1] < 0) | (P[:, 0] >= W) | (P[:, 1] >= H)
    obs[outside] = np.nan
    in_water = at(water, P) & ~outside
    # 물 면 안이면 그 둘레 물 칸의 낮은 값(강폭만큼)
    wet_low = ndimage.minimum_filter(np.where(water, src, np.inf), 5)
    v = at(wet_low, P)
    obs = np.where(in_water & np.isfinite(v) & np.isfinite(obs), v, obs)
    lk = np.where(outside, 0, at(lake, P))
    # 종류가 안 적힌 물 면에 강 · 운하 선이 길게(500 m) 지나면 호수가 아니라 흐르는 물입니다.
    named = {i for i, c in enumerate(cls) if c in ("river", "canal")}
    run = defaultdict(int)
    for i in named:
        run[int(lk[i])] += 1
    flowing = [k for k, v in run.items() if k and v * STEP_M > 500 and k in unnamed]
    if flowing:
        lk = np.where(np.isin(lk, flowing), 0, lk)
        lake = np.where(np.isin(lake, flowing), 0, lake)
    lake_low: dict = {}
    idx = np.flatnonzero(lake.ravel())
    if len(idx):
        ids = lake.ravel()[idx]
        o = np.argsort(ids, kind="stable")
        ids, vals = ids[o], np.where(bridge, np.nan, g.h).ravel()[idx][o]
        st = np.flatnonzero(np.r_[True, ids[1:] != ids[:-1]])
        for s0, s1 in zip(st, np.r_[st[1:], len(ids)]):
            q = vals[s0:s1]
            q = q[np.isfinite(q)]
            if len(q):
                lake_low[int(ids[s0])] = float(np.quantile(q, 0.2))
    for i in np.flatnonzero(lk):
        if int(lk[i]) in lake_low and np.isfinite(obs[i]):
            obs[i] = lake_low[int(lk[i])]

    from scipy.spatial import cKDTree
    trees: dict = {}
    r = int(round(SMOOTH_M / 2 / STEP_M))
    r_trust = int(round(TRUST_SMOOTH_M / 2 / STEP_M))
    waiting = 0
    done = [False] * len(stems)

    def solve(si):
        """줄기 하나. 흘러드는 줄기를 먼저 풀어야 합니다(되부름 대신 쌓아 풂)."""
        path, end, srcs = stems[si]
        ob = obs[path].copy()
        parent = stem_of[end] if end is not None else -1
        if parent >= 0 and len(path) > 1:
            # 지류의 끝이 본류 물 면 안이면 본류 수위를 그대로 씁니다.
            if parent not in trees:
                pp = np.array(stems[parent][0])
                hw = at(ndimage_max, P[pp])
                trees[parent] = (cKDTree(P[pp]), pp, hw)
            t, pp, hw = trees[parent]
            dist, near = t.query(P[path])
            inside = dist * g.px < 1.3 * hw[near]
            k = len(path)
            while k > 0 and inside[k - 1]:
                k -= 1
        else:
            k = len(path)
            near = pp = None
        base = level[end] if end is not None and np.isfinite(level[end]) else None
        if k < len(path):
            base = float(np.max(level[pp[near[k:]]])) if np.isfinite(level[pp[near[k:]]]).all() else base
        lv = monotone(ob[:k]) if k > 0 else np.zeros(0)
        if lv is None:
            lv = np.full(k, base if base is not None else np.nan)
        br = [i for i in range(1, k) if weir[path[i]]]
        if len(lv):
            lv = smooth(lv, br, r_trust if in_trust[path[:k]].mean() > 0.5 else r)
        # 호수를 지나는 동안은 나가는 자리 높이 하나로
        lp = lk[path[:k]]
        i = k - 1
        while i >= 0:
            if lp[i]:
                j = i
                while j >= 0 and lp[j] == lp[i]:
                    lv[j] = lv[i]
                    j -= 1
                i = j
            else:
                i -= 1
        if base is not None and np.isfinite(base):
            lv = np.maximum(lv, base)
        ceil = [level[s] for s in srcs if np.isfinite(level[s])]
        if ceil:
            lv = np.minimum(lv, max(min(ceil), base if base is not None else -1e9))
        level[path[:k]] = lv
        if k < len(path):
            tail = level[pp[near[k:]]]
            level[path[k:]] = np.minimum.accumulate(np.where(np.isfinite(tail), tail, base if base is not None else np.nan))

    ndimage_max = ndimage.maximum_filter(halfw, 9)
    for s in range(len(stems)):
        stack = [s]
        seen = set()
        while stack:
            cur = stack[-1]
            if done[cur]:
                stack.pop()
                continue
            path, end, srcs = stems[cur]
            need = [stem_of[end]] if end is not None else []
            need = [q for q in need if q >= 0 and q != cur and not done[q] and q not in seen]
            seen.add(cur)
            if need:
                stack += need
                continue
            solve(cur)
            done[cur] = True
            stack.pop()

    # 갈라졌다 다시 만나는 곳: 하류를 상류보다 높지 않게 한 번 더 훑습니다(위상 차례라 한 번이면 끝).
    for i in order:
        if np.isfinite(level[i]):
            for j in down.get(i, []):
                if level[j] > level[i]:
                    level[j] = level[i]

    # 넓은 강을 더 내립니다. 하류로는 그대로 이어지고, 지류는 합류점에서 1 % 비탈로 따라 내려갑니다(순서는 그대로).
    if WIDE_DROP_M > 0:
        wide = in_water & (lk == 0) & (at(ndimage_max, P) >= WIDE_HALF_M)
        drop = np.where(wide, WIDE_DROP_M, 0.0)
        for i in reversed(order):
            for j in down.get(i, []):
                drop[i] = max(drop[i], drop[j] - 0.01 * STEP_M)
        for i in order:   # 하류 전파는 마지막에: 갈라지는 자리에서 다른 갈래가 덜 내려가 거꾸로 흐르지 않게
            for j in down.get(i, []):
                drop[j] = max(drop[j], drop[i])
        level = np.maximum(level - drop, np.minimum(level, 0.5))   # 바다 높이 아래로는 안 내림

    # ── 확인: 어디서도 위로 흐르지 않는가 ──
    worst, bad, edges = 0.0, 0, 0
    for i, ds in down.items():
        for j in ds:
            if np.isfinite(level[i]) and np.isfinite(level[j]):
                edges += 1
                rise = level[j] - level[i]
                if rise > 0.02:
                    bad += 1
                    if rise > 0.5:
                        print("   ↑", round(rise, 1), nm[i], cls[i], "→", nm[j], cls[j], "줄기", stem_of[i], stem_of[j], flush=True)
                    worst = max(worst, rise)
    print(f"[river] 이음 {edges} 가운데 위로 흐르는 곳 {bad}(가장 큰 값 {worst:.2f} m)", flush=True)

    # ── 새기기 ──
    ground = at(np.where(np.isfinite(low), low, g.h), P)
    opened = ~np.array(closed_pt, dtype=bool) & np.isfinite(level) & ~outside
    cap = np.array([MAX_CUT[c] for c in cls], dtype=float)
    if in_trust.any():
        ground = np.where(in_trust, at(g.h, P), ground)
        cap = np.where(in_trust, [TRUST_MAX_CUT[c] for c in cls], cap)
    deep = opened & ~in_water & (ground - level > cap)
    # 물 면 없는 물길: 너무 깊은 자리는 짧은 이웃까지 묶어 뺌
    skip = np.zeros(N, bool)
    for path, _, _ in stems:
        dd = deep[path]
        if dd.any():
            skip[np.array(path)[ndimage.binary_dilation(dd, iterations=3)]] = True
    skip &= ~in_water
    lines = opened & ~in_water & ~skip
    seed = np.full((H, W), np.nan, np.float32)
    rank_order = np.argsort([RANK[c] for c in cls], kind="stable")
    ij = P.astype(int)
    ok = (ij[:, 0] >= 0) & (ij[:, 1] >= 0) & (ij[:, 0] < W) & (ij[:, 1] < H)
    for i in rank_order:
        if ok[i] and (in_water[i] and opened[i] or lines[i]):
            seed[ij[i, 1], ij[i, 0]] = level[i]
    has = np.isfinite(seed)
    # 물 면: 그 면 안의 가장 가까운 줄기 수위
    comp, nc = ndimage.label(water, np.ones((3, 3)))
    wseed = has & water
    surf = np.full((H, W), np.nan, np.float32)
    d_idx = ndimage.distance_transform_edt(~wseed, return_distances=False, return_indices=True)
    for _ in range(3 if trust is not None else 0):
        if not wseed.any():                          # 물 위를 지나는 줄기가 하나도 없음(권역 끝 · 섬의 덩이)
            break
        # 맡은 물 칸들이 잰 높이보다 1 m 넘게 높은 줄기는 이 물의 수위가 아님(강어귀 가장자리에서 끝나는 옆 개울이 어귀 전체로 번지던 것)
        cell = np.flatnonzero(water & trust)
        own = (d_idx[0] * W + d_idx[1]).ravel()[cell]
        cnt = np.bincount(own, minlength=H * W)
        mean = np.bincount(own, weights=g.h.ravel()[cell], minlength=H * W) / np.maximum(cnt, 1)
        wrong = (wseed & (cnt.reshape(H, W) > 0)) & (seed > mean.reshape(H, W) + TRUST_MAX_RAISE)
        if not wrong.any():
            break
        wseed &= ~wrong
        d_idx = ndimage.distance_transform_edt(~wseed, return_distances=False, return_indices=True)
    fed = np.zeros(nc + 1, bool)
    fed[np.unique(comp[wseed])] = True
    m = water & fed[comp]
    surf[m] = seed[d_idx[0][m], d_idx[1][m]]
    # 굽이에서 생기는 경계를 물 안에서만 고릅니다(위아래 순서는 그대로).
    wgt = ndimage.uniform_filter(m.astype(np.float32), 5)
    avg = ndimage.uniform_filter(np.where(m, surf, 0).astype(np.float32), 5) / np.maximum(wgt, 1e-6)
    surf[m] = avg[m]
    # 물길이 안 지나는 못: 한 높이
    rest = water & ~fed[comp]
    if rest.any():
        ids = np.unique(comp[rest])
        q = ndimage.labeled_comprehension(g.h, comp, ids, lambda v: float(np.quantile(v, 0.2)), np.float32, 0)
        lut = np.zeros(nc + 1, np.float32)
        lut[ids] = q
        surf[rest] = lut[comp[rest]]
    # 줄기가 지나는 호수도 한 높이
    lake_seed = defaultdict(list)
    for i in np.flatnonzero(lk):
        if np.isfinite(level[i]):
            lake_seed[int(lk[i])].append(level[i])
    if lake_seed:
        lut = np.full(int(lake.max()) + 1, np.nan, np.float32)
        for k, v in lake_seed.items():
            lut[k] = float(np.min(v))
        lv = lut[lake]
        surf = np.where(np.isfinite(lv) & (lake > 0), lv, surf)
    line_cell = has & ~water
    surf[line_cell] = seed[line_cell]
    if trust is not None:       # 잰 수면보다 높으면 물길 방향 · 이음이 틀린 것(방향이 거꾸로 그려진 운하가 상류 높이로 솟던 자리)
        surf = np.minimum(surf, g.h + np.where(g.h <= TIDE_M, 0, TRUST_MAX_RAISE)).astype(np.float32)   # NaN 은 NaN 그대로
    wet = np.isfinite(surf)
    if not wet.any():
        print("[river] 이 구역에 깎을 수계가 없어 건너뜁니다.", flush=True)
        return top.copy(), wet
    # 바다 · 갯벌(고도 0 아래)은 건드리지 않습니다.
    dist, (jy, jx) = ndimage.distance_transform_edt(~wet, return_indices=True)
    near_l = surf[jy, jx]
    limit = near_l + BANK_FREE_M + np.maximum(0, dist - 1) * g.px * BANK_SLOPE
    out = top.copy()
    out[wet] = surf[wet]
    if trust is not None:       # 골짜기 비탈은 그대로 두고, 물길이 낮아진 만큼만 물가를 따라 내림
        # 낮아진 양은 물가의 가장 낮은 땅에서 잼(물에 걸친 둑 높이가 아니라)
        dug = np.maximum(0, (ndimage.minimum_filter(top, 3) - surf)[jy, jx]) - np.maximum(0, dist - 1) * g.px * TRUST_BANK_SLOPE
        limit = np.where(trust, top - np.maximum(0, dug), limit)
    bank = ~wet & (dist * g.px < 60)
    if keep is not None:
        bank &= ~keep
    out[bank] = np.minimum(out[bank], limit[bank])
    # 바로 옆 칸이 수면보다 낮으면 물이 땅 위로 뜹니다 — 수면까지만 올립니다(물 면 없는 개천은 3 m 까지만).
    rim = ~wet & (dist < 1.5)
    raised = rim & (out < near_l) & (water[jy, jx] | (near_l - out < 3))
    out[raised] = near_l[raised]
    # 30 m 넘게 내려가는 칸은 자료끼리 어긋난 산비탈입니다.
    out = np.where(top - out > 30, top, out)
    diff = out - g.h

    # ── 표 ──
    rows = []
    for path, _, _ in stems:
        p = np.array(path)
        name = max(set(nm[i] for i in path), key=lambda n: sum(nm[i] == n for i in path[::10]) if n else -1)
        o = opened[p]
        if len(p) < 50 or not o.any():
            continue
        cut = (at(g.h, P[p]) - level[p])[o]
        rows.append({"name": name, "class": cls[p[len(p) // 2]], "km": round(len(p) * STEP_M / 1000, 1), "top": round(float(level[p[0]]), 1),
                     "bottom": round(float(level[p[-1]]), 1), "cut50": round(float(np.median(cut)), 1), "cut90": round(float(np.quantile(cut, .9)), 1),
                     "cutMax": round(float(cut.max()), 1), "raiseMax": round(float(-cut.min()), 1)})
    rows.sort(key=lambda r: -r["km"])
    for r_ in rows[:25]:
        print("  ", r_["name"] or "(이름 없음)", r_)
    cw = diff[wet]
    for k in np.argsort(-np.where(wet, diff, -np.inf), axis=None)[:60:20].tolist() + np.argsort(np.where(wet, diff, np.inf), axis=None)[:60:20].tolist():
        j, i = divmod(k, W)
        n_ = 1 << g.z
        lon_ = (g.x0 + i / TS) / n_ * 360 - 180
        lat_ = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (g.y0 + j / TS) / n_))))
        print(f"   끝값 {diff[j, i]:+.1f} m ({lon_:.4f},{lat_:.4f}) 원래 {g.h[j, i]:.1f} 물면 {bool(water[j, i])} 호수 {lake[j, i]} 흐름 {bool(m[j, i])}")
    print(f"[river] 물 칸 {wet.sum()} · 내린 중간값 {np.median(-cw):.2f} · 90 % {np.quantile(-cw, .9):.2f} · 최대 {-cw.min():.1f} m · 올린 90 % {np.quantile(cw, .9):.2f} · 최대 {cw.max():.1f} m")
    print(f"[river] 물가 비탈 {int((diff[bank] < -0.1).sum())}칸 · 너무 깊어 뺀 점 {int(skip.sum())}/{int(opened.sum())} · 물가 올린 칸 {int(raised.sum())}")
    if report:
        Path(report).write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf8")

    if debug:
        np.savez(debug, h=g.h, out=out, wet=wet, water=water, x0=g.x0, y0=g.y0, z=g.z, surf=surf)
    return out, wet


def write_layer(g: Grid, out, bbox, target: Path, layer_id: str, priority: int) -> None:
    """g.h 와 KEEP_M 넘게 달라진 타일만 PMTiles 로 담고 옆의 manifest.json 에 올립니다."""
    diff = out - g.h
    entries = {}
    for ty in range(g.ny):
        for tx in range(g.nx):
            sl = np.s_[ty * TS:(ty + 1) * TS, tx * TS:(tx + 1) * TS]
            if np.abs(diff[sl]).max() < KEEP_M:
                continue
            q = np.round((out[sl].astype(np.float64) + 32768) * 64).astype(np.int64) * 4
            rgb = np.stack([q >> 16 & 255, q >> 8 & 255, q & 255], -1).astype(np.uint8)
            b = io.BytesIO()
            Image.fromarray(rgb).save(b, "PNG", optimize=True)
            entries[(g.z, g.x0 + tx, g.y0 + ty)] = b.getvalue()
    target.parent.mkdir(parents=True, exist_ok=True)
    demb.write_pmtiles_v3(target, entries, bbox, g.z, g.z, metadata={"name": layer_id, "format": "png", "encoding": "terrarium"})
    demb.merge_manifest(target.parent / "manifest.json", {
        "id": layer_id, "kind": "dem-rivers", "url": f"./{target.name}", "bbox": [round(v, 5) for v in bbox],
        "minZoom": g.z, "maxZoom": g.z, "version": "v1", "priority": priority,
    })
    print(f"[river] 타일 {len(entries)}/{g.nx * g.ny}장, {target.stat().st_size / 1e6:.1f} MB → {target}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bbox", required=True)
    ap.add_argument("--osm", required=True)
    ap.add_argument("--zoom", type=int, default=13)
    ap.add_argument("--bare", default=".cache/dem-bare/kr", help="건물 지운 타일(없으면 원본)")
    ap.add_argument("--raw", default=".cache/terrarium")
    ap.add_argument("--pmtiles", required=True)
    ap.add_argument("--layer-id", default="kr-rivers")
    ap.add_argument("--debug", help="확인용 격자(npz)")
    ap.add_argument("--report", help="줄기별 높이 표(JSON)")
    a = ap.parse_args()
    bbox = tuple(float(v) for v in a.bbox.split(","))
    g = Grid(bbox, a.zoom, Path(a.bare), Path(a.raw))
    H, W = g.h.shape
    print(f"[river] 격자 {W}×{H}, 한 칸 {g.px:.1f} m", flush=True)
    out, _ = carve(g, bbox, Path(a.osm), report=a.report, debug=a.debug)
    write_layer(g, out, bbox, Path(a.pmtiles), a.layer_id, 100)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
