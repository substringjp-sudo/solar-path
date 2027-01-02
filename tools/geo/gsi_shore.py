#!/usr/bin/env python3
"""
gsi_shore.py — 일본 물가 선의 종류(제방인가)를 국토지리원 최적화 벡터 타일에서 받아 한 파일로 만듭니다.

  python gsi_shore.py --bbox 139.69,35.64,139.78,35.71 --out .cache/gsi-shore/jp-tokyo.json.gz

원본: https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles (17 GB 한 파일, 필요한 칸만 범위로 읽음)
조건: 国土地理院コンテンツ利用規約 = 公共データ利用規約(PDL1.0). 상업 이용 가능, 출처와 가공했다는 표시 필요(src/config/attributions.ts).
바위(5102 · 5202)는 이 파일에서 보통과 합쳐져 있음(제방 여부만 씀).
담는 것: {"bbox", "lines": [[종류, [[lat, lon], …]], …]}. 선은 타일 경계에서 잇고, 뭍이 늘 왼쪽.
"""
from __future__ import annotations

import argparse
import functools
import gzip
import json
import math
import time
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

URL = "https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles"
Z = 16                     # 강 · 호수 물가 선(WL)은 z16 에만 있음. 한 눈금 0.12 m
WATER = range(5000, 5300)  # 물 면 코드(바다 5100 · 강과 호수 5200)
GAP = 64 * 1024            # 이만큼 안쪽으로 떨어진 칸은 한 번에 받음
# levee = 제방에 닿음, river = 구분 안 한 강, still = 구분 안 한 바다 · 호수 · 해자
CODES = {5101: "still", 5102: "still", 5103: "levee", 5201: "river", 5202: "still", 5203: "levee", 5231: "still", 5232: "still", 5233: "levee"}
MARGIN = 0.003             # 도(度). 도시 가장자리에서 선이 끊기지 않게 조금 넓게

Pt = Tuple[float, float]


@functools.lru_cache(maxsize=256)
def _range(off: int, size: int) -> bytes:
    for k in range(5):
        try:
            req = urllib.request.Request(URL, headers={"Range": f"bytes={off}-{off + size - 1}"})
            with urllib.request.urlopen(req, timeout=60) as r:
                if r.status != 206:
                    raise OSError(f"범위 읽기 안 됨: {r.status}")
                b = r.read()
            if len(b) == size:
                return b
        except OSError:
            if k == 4:
                raise
        time.sleep(2**k)
    raise OSError("짧게 받음")


def clip(line: Sequence[Pt], lo: float, hi: float) -> List[List[Pt]]:
    """타일 칸(lo ~ hi) 밖을 자름. 타일마다 이웃 몫이 조금 겹쳐 담겨 있음."""
    out: List[List[Pt]] = []
    for a, b in zip(line, line[1:]):
        t0, t1 = 0.0, 1.0
        for k in (0, 1):
            d = b[k] - a[k]
            if d == 0:
                if not lo <= a[k] <= hi:
                    t0, t1 = 1.0, 0.0
                continue
            u, v = sorted(((lo - a[k]) / d, (hi - a[k]) / d))
            t0, t1 = max(t0, u), min(t1, v)
        if t0 >= t1:
            continue
        p, q = ((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) for t in (t0, t1))
        if out and out[-1][-1] == p:
            out[-1].append(q)
        else:
            out.append([p, q])
    return out


def land_side(line: Sequence[Pt], waters: Sequence, step: float = 16.0) -> int:
    """물 면과 견줘 +1 = 뭍이 왼쪽, −1 = 오른쪽, 0 = 모름(양쪽이 같음). y 는 아래로 커지는 타일 눈금."""
    import numpy as np  # noqa: PLC0415

    seg = [(a, b) for a, b in zip(line, line[1:]) if a != b]
    if not seg:
        return 0
    m = np.array([((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (b[1] - a[1]) / math.dist(a, b), -(b[0] - a[0]) / math.dist(a, b), math.dist(a, b)) for a, b in seg])
    wet = []
    for s in (1, -1):                       # 왼쪽(화면에서 위가 북) · 오른쪽
        x, y = m[:, 0] + s * m[:, 2] * step, m[:, 1] + s * m[:, 3] * step
        c = np.zeros(len(m), bool)
        for x0, y0, x1, y1, rings in waters:
            k = np.nonzero((x >= x0) & (x <= x1) & (y >= y0) & (y <= y1))[0]
            for r in rings if len(k) else ():
                for p, q in zip(r, r[1:]):
                    if p[1] != q[1]:
                        c[k] ^= ((p[1] > y[k]) != (q[1] > y[k])) & (x[k] < (q[0] - p[0]) * (y[k] - p[1]) / (q[1] - p[1]) + p[0])
        wet.append(float((c * m[:, 4]).sum()))
    return 0 if abs(wet[0] - wet[1]) < 0.3 * m[:, 4].sum() else 1 if wet[1] > wet[0] else -1


def stitch(parts: Sequence[Tuple[str, List[Pt]]], tol: float) -> List[Tuple[str, List[Pt]]]:
    """끝점이 만나는 같은 종류의 선을 이음(방향 유지)."""
    key = lambda p: (round(p[0] / tol), round(p[1] / tol))  # noqa: E731
    head: Dict[tuple, List[int]] = defaultdict(list)
    for i, (k, p) in enumerate(parts):
        head[(k, *key(p[0]))].append(i)
    used = [False] * len(parts)

    def after(k: str, p: Pt) -> int:
        x, y = key(p)
        return next((j for a in (0, -1, 1) for b in (0, -1, 1) for j in head.get((k, x + a, y + b), ()) if not used[j] and math.dist(parts[j][1][0], p) <= tol), -1)

    tail = Counter()
    for k, p in parts:
        tail[(k, *key(p[-1]))] += 1
    order = sorted(range(len(parts)), key=lambda i: tail[(parts[i][0], *key(parts[i][1][0]))] > 0)      # 앞이 없는 것부터
    out = []
    for i in order:
        if used[i]:
            continue
        used[i] = True
        k, line = parts[i][0], list(parts[i][1])
        while (j := after(k, line[-1])) >= 0:
            used[j] = True
            line += parts[j][1][1:]
        out.append((k, line))
    return out


def fetch(box: Sequence[float]) -> List[Tuple[str, List[Pt]]]:
    import mapbox_vector_tile  # noqa: PLC0415
    from pmtiles.tile import deserialize_directory, deserialize_header, find_tile, zxy_to_tileid  # noqa: PLC0415

    n = 1 << Z
    row = lambda la: (1 - math.asinh(math.tan(math.radians(la))) / math.pi) / 2 * n  # noqa: E731
    x0, x1, y0, y1 = (int(v) for v in ((box[0] + 180) / 360 * n, (box[2] + 180) / 360 * n, row(box[3]), row(box[1])))
    head = deserialize_header(_range(0, 127))

    def where(tid: int):
        off, size = head["root_offset"], head["root_length"]
        for _ in range(4):
            e = find_tile(deserialize(off, size), tid)
            if not e:
                return None
            if e.run_length:
                return head["tile_data_offset"] + e.offset, e.length
            off, size = head["leaf_directory_offset"] + e.offset, e.length
        return None

    deserialize = functools.lru_cache(maxsize=None)(lambda off, size: deserialize_directory(_range(off, size)))
    want = sorted((*w, (x, y)) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1) if (w := where(zxy_to_tileid(Z, x, y))))
    groups: List[list] = []
    for w in want:
        if groups and w[0] - groups[-1][1] <= GAP and w[0] + w[1] - groups[-1][0] < 8 << 20:
            groups[-1][1] = max(groups[-1][1], w[0] + w[1])
            groups[-1][2].append(w)
        else:
            groups.append([w[0], w[0] + w[1], [w]])

    def load(g: list) -> list:
        b = _range.__wrapped__(g[0], g[1] - g[0])
        return [(k, mapbox_vector_tile.decode(gzip.decompress(b[o - g[0]: o - g[0] + m]), default_options={"y_coord_down": True})) for o, m, k in g[2]]

    parts: List[Tuple[str, List[Pt]]] = []
    lost = 0
    with ThreadPoolExecutor(4) as ex:
        for (tx, ty), t in (v for got in ex.map(load, groups) for v in got):
            lines, waters = [], []
            for layer in t.values():
                e = layer["extent"]
                for f in layer["features"]:
                    code, g = f["properties"].get("vt_code"), f["geometry"]
                    if code in WATER and "Polygon" in g["type"]:
                        for poly in [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]:
                            o = poly[0]
                            waters.append((min(p[0] for p in o), min(p[1] for p in o), max(p[0] for p in o), max(p[1] for p in o), poly))
                    elif code in CODES and "LineString" in g["type"]:
                        for c in [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]:
                            lines += [(CODES[code], p) for p in clip([tuple(map(float, q)) for q in c], 0.0, float(e))]
            for kind, p in lines:
                s = land_side(p, waters)
                if not s:
                    lost += 1
                    continue
                parts.append((kind, [(tx * e + q[0], ty * e + q[1]) for q in (p if s > 0 else p[::-1])]))
    out = []
    for kind, p in stitch(parts, 4.0):
        out.append((kind, [(round(math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / e / n)))), 7), round(x / e / n * 360 - 180, 7)) for x, y in p]))
    print(f"[shore] 타일 {len(want)} (요청 {len(groups)}번) → 선 {len(out)} (뭍 쪽을 몰라 뺀 조각 {lost})")
    return out


def self_test() -> None:
    assert clip([(-5.0, 5.0), (5.0, 5.0), (5.0, 15.0)], 0.0, 10.0) == [[(0.0, 5.0), (5.0, 5.0), (5.0, 10.0)]]
    water = [(0, 50, 100, 100, [[(0, 50), (100, 50), (100, 100), (0, 100), (0, 50)]])]      # 화면 아래(남쪽)가 물
    assert land_side([(0.0, 50.0), (100.0, 50.0)], water) == 1      # 동쪽으로 가면 왼쪽(북)이 뭍
    assert land_side([(100.0, 50.0), (0.0, 50.0)], water) == -1
    assert land_side([(0.0, 10.0), (100.0, 10.0)], water) == 0
    got = stitch([("levee", [(10.0, 0.0), (20.0, 0.0)]), ("levee", [(0.0, 0.0), (10.0, 0.5)]), ("rock", [(20.0, 0.0), (30.0, 0.0)])], 2.0)
    assert sorted(len(p) for _, p in got) == [2, 3], got


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bbox", type=str)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args()
    self_test()
    if a.self_test:
        print("gsi_shore 자체 점검 통과")
    else:
        w, s, e_, n_ = map(float, a.bbox.split(","))
        box_ = (w - MARGIN, s - MARGIN, e_ + MARGIN, n_ + MARGIN)
        got_ = fetch(box_)
        a.out.parent.mkdir(parents=True, exist_ok=True)
        tmp = a.out.with_suffix(".part")
        with gzip.open(tmp, "wt") as fp:
            json.dump({"bbox": box_, "lines": got_}, fp)
        tmp.replace(a.out)
        size: Counter = Counter()
        for k_, p_ in got_:
            size[k_] += sum(math.hypot((u[0] - v[0]) * 110574, (u[1] - v[1]) * 111320 * math.cos(math.radians(u[0]))) for u, v in zip(p_, p_[1:]))
        print("[shore]", {k_: f"{v_ / 1000:.1f} km" for k_, v_ in size.items()}, a.out)
