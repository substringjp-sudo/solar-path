"""
bank_walls.py — 콘크리트로 곧게 다듬은 물가(호안 · 안벽)와 축대를 세웁니다.

땅 자료(5 m 칸)에서는 수직 벽이 비탈로 뭉개집니다. 지도의 물가 선 · 축대 선을 곧게 펴고, 그 선에서 **높은 쪽으로** 콘크리트 막대를 놓아
뭉개진 비탈을 채웁니다. 막대 윗면은 안쪽 땅보다 조금 낮아, 땅이 제 높이인 곳에서는 땅속에 묻혀 안 보입니다.

  자연 물가(바위 해안 · 절벽 · 모래밭 · 계곡)는 그대로: 지도의 자연물 표시, 해안선이 곧은지, 둘레에 길이 얼마나 있는지로 가림
  물가: 지도의 강 · 운하 · 해자 · 항구 선. 안쪽 땅이 수면보다 0.7 m 넘게 높고 둘레에 길이 있는 곳만(모래톱 · 산속 물가는 그대로)
  일본: 국토지리원이 "제방에 닿음"이라 적은 물가 선(gsi_shore.py)에 세우고, 구분 안 한 강은 도심의 수직 벽 꼴만. 지도(OSM) 물가는 안 씀
  축대: 지도의 barrier=retaining_wall. 높이 = 벽 양쪽 땅의 높이차(짐작값 안 씀)
"""
from __future__ import annotations

import math
from collections import defaultdict
from typing import Callable, Dict, List, Optional, Sequence, Tuple

from sea_works import _inside, _thin

FLOWING = ("river", "canal", "stream", "moat", "dock", "harbour", "lock", "basin")      # 콘크리트로 다듬는 물(연못 · 저수지는 뺌)
LINE_HALF_M = {"river": 7.0, "canal": 5.5, "stream": 2.6}      # 선만 있는 물길의 반폭. 앱이 칠하는 값(bridgeDecks.ts WATERWAY_HALF_M)과 같게
EDGE_UP_M = 0.5            # 물길 바닥에서 이만큼 오르면 물가
STRAIGHT_M = 1.5           # 이보다 작은 굴곡은 폄
STEP_M = 20.0
IN_M, OUT_M = (4.0, 5.0, 6.5), (3.0, 6.0)       # 높은 쪽(벽 발치) · 낮은 쪽 땅을 읽는 거리
TOP_M, FAR_M = (10.0, 12.0, 14.0), (20.0, 25.0, 30.0)
FLAT0, FLAT1 = 0.60, 0.80
# 땅 자료에서 수직 벽은 12 m 쯤에 걸쳐 번짐. 12 m 에서 벌써 평평하면(25 m 높이의 FLAT1 이상) 벽이라 그 높이까지,
# 계속 올라가면(FLAT0 이하) 비탈이라 발치만 세움. 도쿄 실측: 스미다강 0.73 · 우시가후치 0.85(돌벽), 한조 해자 0.58 · 도칸보리 0.43(풀 비탈)
MIN_DROP_M, WALL_MIN_DROP_M, MAX_DROP_M = 0.7, 0.8, 15.0      # 스미다강 산책 둔치의 물가 단이 0.9 ~ 1.1 m
CREST_GRADE = 0.05         # 윗면 선의 기울기 한도
WEAK_DROP_M, GAP_N = 0.3, 8      # 벽과 벽 사이에서 이만큼이라도 높으면 이어 줌(토막 GAP_N 개까지)
SMOOTH_N = 4               # 윗면을 앞뒤 토막 이만큼과 고르게
LEVEE_DROP_M, LEVEE_RUN_M = 0.4, 10.0      # 공식 지도가 제방이라 한 물가는 낮고 짧아도 세움
MIN_RUN_M = 30.0           # 이보다 짧게 동떨어진 벽은 뺌
ROAD_NEAR_M = 40.0
# 자연 물가는 벽을 안 세움. 애매하면 안 세움(없어야 할 벽이 있는 것이, 있어야 할 벽이 없는 것보다 나쁨)
BARE = ("cliff", "bare_rock", "rock", "stone", "scree", "beach", "sand", "shingle", "reef")      # 지도에 이렇게 적힌 곳은 늘 자연
GREEN = ("wood", "scrub", "heath", "grassland")        # 둘레에 길이 적을 때만 자연(도심 비탈 숲은 아님)
STRAIGHT_RUN_M = 50.0      # 바닷가: 곧은 조각(±80 m 가운데값)이 이보다 짧게 꺾이면 바위 해안. 실측 요코하마항 10 % 값 53 m / 미우라 가운데값 24 m
COAST_MAX_M = 6.0          # 바닷가 안벽 · 방조제는 이보다 높지 않음. 더 높으면 절벽
SLOPE_TOWN_M = 700.0       # 벽 뒤로 땅이 계속 오르는 강가(계곡 꼴)는 길이 이만큼 많은 도심만(간다강 오차노미즈)
TOWN_ROAD_M = 500.0        # 강: 둘레 100 m 안의 길이 이보다 적으면 계곡 · 들. 실측 가운데값 도쿄 도심 756 · 스미다강 824 / 오쿠타마 계곡 236 m
MADE = ("canal", "moat", "dock", "harbour", "lock", "basin")      # 사람이 판 물은 늘 다듬은 물가
UNDER_M = 0.10             # 막대 윗면 = 안쪽 땅 − 이만큼
MOUTH_M = 15.0
ROAD_UNDER_M = 0.20        # 길이 그 위로 지나면 노면보다 이만큼 아래
W_MIN, W_MAX = 2.0, 8.0

Pt = Tuple[float, float]


class Roads:
    """노면 점들. 막대가 길을 덮지 않게 봄."""

    def __init__(self, edges: Sequence, flag_tunnel: int, ml: float, mo: float) -> None:
        self.grid: Dict[Tuple[int, int], List[Tuple[float, float, float, float]]] = defaultdict(list)
        self.near: set = set()
        self.length: Dict[Tuple[int, int], float] = defaultdict(float)      # 20 m 칸마다 길 길이
        ends = {(round(p[0] * 1e6), round(p[1] * 1e6)): p[2] for e in edges if not e.flags & flag_tunnel for p in (e.pts[0], e.pts[-1]) if p[2] is not None}
        for e in edges:
            pts = e.pts
            if e.flags & flag_tunnel:                       # 터널로 들어가는 첫 구간은 입구 구멍이라 막지 않음
                for q in (pts, pts[::-1]):
                    z = ends.get((round(q[0][0] * 1e6), round(q[0][1] * 1e6)))
                    if z is None:
                        continue
                    x, y, dx, dy = q[0][1] * mo, q[0][0] * ml, (q[1][1] - q[0][1]) * mo, (q[1][0] - q[0][0]) * ml
                    l = math.hypot(dx, dy) or 1.0
                    for k in range(-1, 6):
                        u, v = x + dx / l * k * MOUTH_M / 5, y + dy / l * k * MOUTH_M / 5
                        self.grid[(int(u // 20), int(v // 20))].append((u, v, z, e.width_m / 2 + 1.0))
                continue
            for a, b in zip(pts, pts[1:]):
                if a[2] is None or b[2] is None:
                    continue
                ax, ay, bx, by = a[1] * mo, a[0] * ml, b[1] * mo, b[0] * ml
                l = math.hypot(bx - ax, by - ay)
                n = max(1, math.ceil(l / 4.0))
                for q in range(n + 1):
                    t = q / n
                    x, y = ax + (bx - ax) * t, ay + (by - ay) * t
                    if q and e.cls_id < 7:
                        self.length[(int(x // 20), int(y // 20))] += l / n
                    self.grid[(int(x // 20), int(y // 20))].append((x, y, a[2] + (b[2] - a[2]) * t, e.width_m / 2))
                    if e.cls_id < 7:
                        self.near.add((int(x // ROAD_NEAR_M), int(y // ROAD_NEAR_M)))

    def close(self, x: float, y: float) -> bool:
        cx, cy = int(x // ROAD_NEAR_M), int(y // ROAD_NEAR_M)
        return any((cx + i, cy + j) in self.near for i in (-1, 0, 1) for j in (-1, 0, 1))

    def around(self, x: float, y: float) -> float:
        cx, cy = int(x // 20), int(y // 20)
        return sum(self.length.get((cx + i, cy + j), 0.0) for i in range(-5, 6) for j in range(-5, 6) if i * i + j * j <= 25)

    def lowest(self, p: Pt, q: Pt, nx: float, ny: float, w: float) -> float:
        """선 pq 에서 높은 쪽(nx, ny)으로 너비 w 인 자리를 지나는 가장 낮은 노면."""
        l = math.dist(p, q)
        ux, uy = (q[0] - p[0]) / l, (q[1] - p[1]) / l
        low = math.inf
        r = w + 12.0
        for i in range(int((min(p[0], q[0]) - r) // 20), int((max(p[0], q[0]) + r) // 20) + 1):
            for j in range(int((min(p[1], q[1]) - r) // 20), int((max(p[1], q[1]) + r) // 20) + 1):
                for x, y, z, h in self.grid.get((i, j), ()):
                    dx, dy = x - p[0], y - p[1]
                    s, t = dx * ux + dy * uy, dx * nx + dy * ny
                    if z < low and 0.5 < t < w + h and -h < s < l + h:
                        low = z
        return low


    def under(self, p: Pt, q: Pt, w: float) -> float:
        """가운데 줄이 pq 인 너비 w 막대가 길을 덮지 않을 윗면."""
        l = math.dist(p, q)
        nx, ny = -(q[1] - p[1]) / l, (q[0] - p[0]) / l
        s = w / 2 + 0.5
        return self.lowest((p[0] - nx * s, p[1] - ny * s), (q[0] - nx * s, q[1] - ny * s), nx, ny, w + 0.5) - ROAD_UNDER_M


def roads_of(edges: Sequence, flag_tunnel: int, ref_lat: float) -> Roads:
    return Roads(edges, flag_tunnel, 110574.0, 111320.0 * math.cos(math.radians(ref_lat)))


def _mid(v: List[float]) -> Optional[float]:
    v = sorted(z for z in v if z is not None and z == z)
    return v[len(v) // 2] if v else None


class Nature:
    """지도의 자연물: [(종류, 면인가, [(lat, lon)])]"""

    def __init__(self, items: Sequence[tuple], ml: float, mo: float) -> None:
        self.polys, self.cliffs = [], set()
        for kind, closed, ll in items:
            r = [(lo * mo, la * ml) for la, lo in ll]
            if closed:
                self.polys.append((kind in BARE, min(p[0] for p in r), min(p[1] for p in r), max(p[0] for p in r), max(p[1] for p in r), r))
            elif kind in BARE:
                self.cliffs.update((int(x // 15), int(y // 15)) for x, y in _even(r))

    def at(self, pts: List[tuple]) -> List[str]:
        """(x, y, 뭍 쪽 단위벡터) → '' · 'bare' · 'green'"""
        import numpy as np  # noqa: PLC0415

        out = np.zeros(len(pts), int)
        v = np.array(pts, float).reshape(-1, 4)
        lo, hi = v[:, :2].min(0) - 20, v[:, :2].max(0) + 20
        near = [q for q in self.polys if q[1] <= hi[0] and q[3] >= lo[0] and q[2] <= hi[1] and q[4] >= lo[1]]
        for d in (5.0, 12.0, 20.0):
            x, y = v[:, 0] + v[:, 2] * d, v[:, 1] + v[:, 3] * d
            for bare, x0, y0, x1, y1, r in near:
                m = np.nonzero((x >= x0) & (x <= x1) & (y >= y0) & (y <= y1))[0]
                if len(m):
                    m = m[np.asarray(_inside(r, x[m], y[m]), bool)]
                    out[m] = np.maximum(out[m], 2 if bare else 1)
        for i, (x, y, _, _) in enumerate(pts):
            cx, cy = int(x // 15), int(y // 15)
            if self.cliffs and any((cx + a, cy + b) in self.cliffs for a in range(-2, 3) for b in range(-2, 3)):
                out[i] = 2
        return [("", "green", "bare")[k] for k in out]


def _natural(segs: List[tuple], side: int, kind: str, roads: Roads, nature: Optional[Nature]) -> Tuple[List[bool], List[float]]:
    """토막마다 (자연 물가인가, 둘레 길 길이). kind: coast(바닷가) · MADE(사람이 판 물) · 그 밖(강)"""
    pts, size = [], []
    for a, b, _ in segs:
        l = math.dist(a, b)
        size.append(l)
        pts.append(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, -(b[1] - a[1]) / l * side, (b[0] - a[0]) / l * side))
    if not pts:
        return [], []
    tag = nature.at(pts) if nature is not None else [""] * len(pts)
    piece: Dict[int, float] = defaultdict(float)
    for (_, _, k), l in zip(segs, size):
        piece[k] += l
    pos = [0.0]
    for l in size:
        pos.append(pos[-1] + l)
    road = [roads.around(x, y) for x, y, _, _ in pts]
    out, dense = [], []
    for i, t in enumerate(tag):
        mid = (pos[i] + pos[i + 1]) / 2
        i0, i1 = i, i
        while i0 > 0 and mid - pos[i0] < 80:
            i0 -= 1
        while i1 < len(pts) - 1 and pos[i1 + 1] - mid < 80:
            i1 += 1
        win = range(i0, i1 + 1)
        dense.append(_mid([road[k] for k in win]))
        town = dense[-1] >= TOWN_ROAD_M
        rough = False
        if kind == "coast":
            order, left = sorted((piece[segs[k][2]], size[k]) for k in win), sum(size[k] for k in win) / 2
            for run, l in order:
                left -= l
                if left <= 0:
                    rough = run < STRAIGHT_RUN_M
                    break
        out.append(t == "bare" or rough or (t == "green" and not town) or (kind != "coast" and kind not in MADE and not town))
    return out, dense


def _line(p: List[Pt], side: int, ground, roads: Optional[Roads], min_drop: float, lower: bool, given: Optional[float] = None, kind: str = "", nature: Optional[Nature] = None) -> List[tuple]:
    """곧게 편 선 하나 → (굵기, 시작, 끝, 시작 윗면, 끝 윗면). side: +1 = 높은 쪽이 왼쪽, −1 = 오른쪽, 0 = 땅을 보고 정함."""
    keep = _thin(p, STRAIGHT_M)
    segs = []                       # (a, b, 꺾임 번호)
    for k, (i, j) in enumerate(zip(keep, keep[1:])):
        a, b = p[i], p[j]
        n = max(1, math.ceil(math.dist(a, b) / STEP_M))
        for q in range(n):
            s0, s1 = (tuple(a[c] + (b[c] - a[c]) * t / n for c in (0, 1)) for t in (q, q + 1))
            if math.dist(s0, s1) > 0.5:
                segs.append((s0, s1, k))
    sure = kind == "levee"                     # 공식 지도가 제방이라 함
    wild, dense = _natural(segs, side, kind, roads, nature) if lower and roads is not None and not sure else ([False] * len(segs), None)
    raw: List[Optional[tuple]] = []      # (높은 쪽, 벽 발치, 낮은 쪽, 12 m 안쪽, 평평한 정도)
    for (a, b, _), skip in zip(segs, wild):
        if skip:
            raw.append(None)
            continue
        l = math.dist(a, b)
        x, y, lx, ly = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, -(b[1] - a[1]) / l, (b[0] - a[0]) / l

        def at(ds, k: int) -> Optional[float]:
            return _mid([ground(x + lx * d * k, y + ly * d * k) for d in ds])

        sg = side
        if not sg:
            lh, rh = at(TOP_M, 1), at(TOP_M, -1)
            sg = 0 if lh is None or rh is None else 1 if lh >= rh else -1
        foot, lo, flat, far = (at(IN_M, sg), at(OUT_M, -sg), at(TOP_M, sg), at(FAR_M, sg)) if sg else (None,) * 4
        if foot is None or lo is None or (roads is not None and lower and not sure and not roads.close(x, y)):
            raw.append(None)
            continue
        if lower:
            lo = max(lo, 0.0) if lo > -0.6 or foot > 0 else lo      # 바다 · 조수 강은 0 m 부터
        t = (flat - lo) / max(far - lo, 0.1) if flat is not None and far is not None and flat > foot else 0.0
        raw.append((sg, foot, lo, max(foot, flat if flat is not None else foot), t, x, y, lx * sg, ly * sg))
    got: List[Optional[tuple]] = []
    for i, v in enumerate(raw):
        if not v:
            got.append(None)
            continue
        sg, foot, lo, flat, _, x, y, nx, ny = v
        t = _mid([raw[k][4] for k in range(max(0, i - SMOOTH_N), min(len(raw), i + SMOOTH_N + 1)) if raw[k]])
        if dense is not None and (
            (kind == "coast" and (t < FLAT0 or flat - lo > COAST_MAX_M)) or (kind != "coast" and kind not in MADE and t < FLAT0 and (kind == "plain" or dense[i] < SLOPE_TOWN_M))
        ):
            got.append(None)      # 비탈진 · 높은 바닷가와 계곡 꼴 강가
            continue
        hi = foot + (flat - foot) * min(1.0, max(0.0, (t - FLAT0) / (FLAT1 - FLAT0)))
        drop = max(hi - lo, given or 0.0)
        if not min(WEAK_DROP_M, min_drop) <= drop <= MAX_DROP_M:
            got.append(None)
            continue
        back = next((d for d in (3.0, 5.0, 6.5) if (ground(x + nx * d, y + ny * d) or -99.0) > hi - 0.3), W_MAX)      # 땅이 윗면에 닿는 자리까지 메움
        got.append((lo + drop, lo, sg, nx, ny, drop >= min_drop, back))
    # 낮은 토막은 양쪽이 벽일 때만 이어 줌
    firm = [i for i, g in enumerate(got) if g and g[5]]
    keep_i = set(firm)
    for i, j in zip(firm, firm[1:]):
        if 1 < j - i <= GAP_N + 1 and all(got[k] and got[k][2] == got[i][2] for k in range(i, j)):
            keep_i.update(range(i, j))
    got = [g if i in keep_i else None for i, g in enumerate(got)]
    # 짧게 동떨어진 벽은 뺌(선 전체가 짧은 축대는 그대로)
    i = 0
    while i < len(got):
        j = i
        while j < len(got) and got[j]:
            j += 1
        if j > i and lower and sum(math.dist(*segs[k][:2]) for k in range(i, j)) < (LEVEE_RUN_M if sure else MIN_RUN_M):
            got[i:j] = [None] * (j - i)
        i = max(j, i + 1)
    # 윗면을 이웃과 고르게(다듬은 호안은 들쭉날쭉하지 않음)
    tops: List[Optional[float]] = []
    for i, g in enumerate(got):
        near = [got[k][0] for k in range(max(0, i - SMOOTH_N), min(len(got), i + SMOOTH_N + 1)) if got[k]] if g else []
        tops.append(_mid(near))
    for seq in (range(1, len(got)), range(len(got) - 2, -1, -1)):      # 윗면 선이 급히 오르내리지 않게(낮은 쪽에 맞춤)
        for i in seq:
            j = i - seq.step
            if got[i] and got[j] and got[i][2] == got[j][2]:
                tops[i] = min(tops[i], tops[j] + CREST_GRADE * (math.dist(*segs[i][:2]) + math.dist(*segs[j][:2])) / 2)
    out = []
    for i, g in enumerate(got):
        if not g:
            continue
        a, b, k = segs[i]
        top, lo, s, nx, ny = tops[i], g[1], g[2], g[3], g[4]
        za = (top + tops[i - 1]) / 2 if i and tops[i - 1] is not None and got[i - 1] and got[i - 1][2] == s else top
        zb = (top + tops[i + 1]) / 2 if i + 1 < len(segs) and tops[i + 1] is not None and got[i + 1][2] == s else top
        za, zb = za - UNDER_M, zb - UNDER_M
        w = min(W_MAX, max(W_MIN, max(got[k][6] for k in range(max(0, i - 1), min(len(got), i + 2)) if got[k])))
        if roads is not None:
            cap = roads.lowest(a, b, nx, ny, w) - ROAD_UNDER_M
            za, zb = min(za, cap), min(zb, cap)
        if min(za, zb) - lo < 0.25:
            continue
        out.append([w, a, b, za, zb, lo, nx, ny, k])
    # 한 줄로 이어지고 윗면이 고른 것은 하나로
    run: List[list] = []
    for v in out:
        u = run[-1] if run else None
        if u and u[8] == v[8] and u[2] == v[1] and u[0] == v[0] and abs(u[4] - v[3]) < 0.05 and u[6] * v[6] + u[7] * v[7] > 0.99:
            la, lb = math.dist(u[1], u[2]), math.dist(v[1], v[2])
            if abs(u[3] + (v[4] - u[3]) * la / (la + lb) - u[4]) < 0.2:
                u[2], u[4], u[5] = v[2], v[4], min(u[5], v[5])
                continue
        run.append(list(v))
    return run


def build(waters: Sequence[tuple], walls: Sequence[tuple], ground: Callable[[float, float], Optional[float]], roads: "Roads", ref_lat: float, naturals: Sequence[tuple] = (), shore: Optional[Sequence[tuple]] = None):
    """waters = (꼴, 물 종류, [(lat, lon)]), 꼴: area(물이 안쪽) · hole(물이 바깥) · coast(왼쪽이 뭍) · line(물길 가운데 선)
    walls = (높이|None, [(lat, lon)]) → ([(굵기, [(lat, lon, 막대 가운데 고도)])], {물가 m, 축대 m})"""
    ml, mo = 110574.0, 111320.0 * math.cos(math.radians(ref_lat))
    def g(x: float, y: float) -> Optional[float]:
        return ground(y / ml, x / mo)

    def xy(ll) -> List[Pt]:
        return [(lo * mo, la * ml) for la, lo in ll]

    nature = Nature(naturals, ml, mo) if naturals else None
    areas = []
    for shape, _, ll in waters:
        if shape == "area":
            r = xy(ll)
            areas.append((min(p[0] for p in r), min(p[1] for p in r), max(p[0] for p in r), max(p[1] for p in r), r))

    def in_area(x: float, y: float) -> bool:
        import numpy as np  # noqa: PLC0415

        return any(a[0] <= x <= a[2] and a[1] <= y <= a[3] and bool(_inside(a[4], np.array([x]), np.array([y]))[0]) for a in areas)

    runs, size = [], {"물가": 0.0, "축대": 0.0}
    for kind, ll in shore or ():             # 공식 물가 선(뭍이 왼쪽). 있으면 waters 대신 씀
        if kind == "levee" or (kind == "river" and math.dist(*xy((ll[0], ll[-1]))) > 5.0):      # 닫힌 고리는 연못
            got = _line(xy(ll), 1, g, roads, LEVEE_DROP_M if kind == "levee" else MIN_DROP_M, True, kind="levee" if kind == "levee" else "plain", nature=nature)
            size["물가"] += sum(math.dist(v[1], v[2]) for v in got)
            runs += got
    for shape, kind, ll in () if shore is not None else waters:
        p = xy(ll)
        if shape == "line":
            h = LINE_HALF_M[kind]
            parts: List[List[Pt]] = [[]]
            for a, b in zip(p, p[1:]):
                if in_area((a[0] + b[0]) / 2, (a[1] + b[1]) / 2):
                    parts.append([])
                    continue
                parts[-1] += [b] if parts[-1] else [a, b]
            todo = []
            for q in parts:
                q = _even(q) if len(q) > 1 else []
                for s in (1, -1) if q else ():
                    d = _channel(q, s, h, g)
                    todo.append(([_shift(q, i, s * d[i]) for i in range(len(q))], s))
        elif shape == "coast":
            todo = [(p, 1)]
        else:
            ccw = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip([(x - p[0][0], y - p[0][1]) for x, y in p], [(x - p[0][0], y - p[0][1]) for x, y in p[1:]])) > 0
            land_in = shape == "hole"
            todo = [(p, 1 if ccw == land_in else -1)]
        for q, s in todo:
            got = _line(q, s, g, roads, MIN_DROP_M, True, kind="coast" if shape == "coast" else kind or "river", nature=nature)
            size["물가"] += sum(math.dist(v[1], v[2]) for v in got)
            runs += got
    for height, ll in walls:
        got = _line(xy(ll), 0, g, roads, WALL_MIN_DROP_M, False, height)
        size["축대"] += sum(math.dist(v[1], v[2]) for v in got)
        runs += got
    out = []
    for w, a, b, za, zb, lo, nx, ny, _ in runs:
        l = math.dist(a, b)
        ux, uy = (b[0] - a[0]) / l * 0.1, (b[1] - a[1]) / l * 0.1
        for k in range(max(1, math.ceil((max(za, zb) - lo + 0.5) / w))):      # 벽이 막대보다 높으면 아래로 쌓음
            out.append((w, [((y + ny * w / 2) / ml, (x + nx * w / 2) / mo, z - w * (k + 0.5)) for x, y, z in ((a[0] - ux, a[1] - uy, za), (b[0] + ux, b[1] + uy, zb))]))
    return out, size


def _even(p: List[Pt], step: float = 10.0) -> List[Pt]:
    out = [p[0]]
    for a, b in zip(p, p[1:]):
        n = max(1, math.ceil(math.dist(a, b) / step))
        out += [(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n) for k in range(1, n + 1)]
    return out


def _channel(p: List[Pt], side: int, half: float, ground) -> List[float]:
    """가운데 선만 있는 물길: 점마다 선에서 물길 끝(바닥보다 EDGE_UP_M 오르는 자리)까지의 거리. 지도 선은 실제 물길 한쪽으로 치우쳐 있곤 함."""
    d: List[Optional[float]] = []
    for i in range(len(p)):
        h = []
        for k in range(-8, 25):
            x, y = _shift(p, i, float(side * k))
            h.append(ground(x, y))
        if any(v is None for v in h):
            d.append(None)
            continue
        low = min(range(4, 21), key=lambda k: h[k])      # 선 둘레 -4 ~ 12 m 에서 가장 낮은 바닥
        up = next((k for k in range(low, len(h)) if h[k] > h[low] + EDGE_UP_M), None)
        d.append(None if up is None else max(0.0, up - 8.0))
    mid = [_mid([v for v in d[max(0, i - 4): i + 5] if v is not None]) for i in range(len(d))]
    mid = [half if v is None else v for v in mid]
    return [sum(mid[max(0, i - 4): i + 5]) / len(mid[max(0, i - 4): i + 5]) for i in range(len(mid))]


def _shift(p: List[Pt], i: int, d: float) -> Pt:
    """꺾은선의 점을 왼쪽으로 d 만큼(꺾인 자리는 두 변에서 같은 거리)."""
    n = []
    for a, b in ((i - 1, i), (i, i + 1)):
        if 0 <= a and b < len(p):
            l = math.dist(p[a], p[b]) or 1.0
            n.append((-(p[b][1] - p[a][1]) / l, (p[b][0] - p[a][0]) / l))
    x, y = sum(v[0] for v in n), sum(v[1] for v in n)
    l = math.hypot(x, y)
    if l < 0.5:
        return p[i][0] + n[0][0] * d, p[i][1] + n[0][1] * d
    c = max(0.5, (x * n[0][0] + y * n[0][1]) / l)
    return p[i][0] + x / l * d / c, p[i][1] + y / l * d / c


def self_test() -> None:
    from types import SimpleNamespace as NS

    ml, mo = 110574.0, 111320.0 * math.cos(math.radians(35.0))
    ll = lambda x, y: (35.0 + y / ml, 139.0 + x / mo)
    far = NS(flags=0, cls_id=5, width_m=6.0, pts=[(*ll(x, 30.0), 4.0) for x in (-50.0, 250.0)])
    # 남쪽이 물(0 m), 북쪽이 4 m 둑. 5 m 에 걸쳐 비탈로 뭉개짐
    bank = lambda la, lo: max(0.0, min(4.0, (la - 35.0) * ml / 5.0 * 4.0))
    wavy = [ll(x, 0.8 * math.sin(x / 7.0)) for x in range(0, 201, 5)]
    out, size = build([("coast", "", wavy[::1])], [], bank, roads_of([far], 1, 35.0), 35.0)
    assert 150 < size["물가"] < 215, size
    tops = [p[2] + w / 2 for w, pts in out for p in pts]
    assert max(tops) < 4.0 and min(p[2] - w / 2 for w, pts in out for p in pts) < 0.0, (min(tops), max(tops))
    assert all((p[0] - 35.0) * ml > 0.5 for _, pts in out for p in pts), "막대는 뭍 쪽"
    # 그 위로 낮은 길이 지나면 덮지 않음
    low = NS(flags=0, cls_id=5, width_m=6.0, pts=[(*ll(x, 3.0), 2.0) for x in (-50.0, 250.0)])
    out, _ = build([("coast", "", wavy)], [], bank, roads_of([far, low], 1, 35.0), 35.0)
    assert out and max(p[2] + w / 2 for w, pts in out for p in pts) <= 1.81
    # 가운데 선만 있는 강: 물길이 선에서 5 m 치우쳐 있어도 실제 물가에 세움(폭 16 m, 벽 5 m 가 6 m 에 걸쳐 번짐)
    def ditch(la, lo):
        v = abs((la - 35.0) * ml - 5.0) - 8.0
        return max(0.0, min(5.0, v / 6.0 * 5.0))

    road = NS(flags=0, cls_id=5, width_m=6.0, pts=[(*ll(x, 32.0), 5.0) for x in (-50.0, 350.0)])
    town = [NS(flags=0, cls_id=5, width_m=6.0, pts=[(*ll(x, y), 5.0) for x in (-50.0, 350.0)]) for y in (45.0, 60.0, -50.0, -65.0)]
    out, size = build([("line", "river", [ll(x, 0.0) for x in (0.0, 300.0)])], [], ditch, roads_of([road] + town, 1, 35.0), 35.0)
    north = [(p[0] - 35.0) * ml - w / 2 for w, pts in out for p in pts if p[0] > 35.0]
    assert size["물가"] > 550 and all(12.0 < v < 16.0 for v in north), (size, north)
    # 벽이 터널 입구를 막지 않음
    hole = NS(flags=1, cls_id=5, width_m=8.0, pts=[(*ll(100.0, 0.0), None), (*ll(100.0, 80.0), None)])
    road = NS(flags=0, cls_id=5, width_m=8.0, pts=[(*ll(100.0, -60.0), 0.1), (*ll(100.0, 0.0), 0.1)])
    out, _ = build([("coast", "", wavy)], [], bank, roads_of([far, hole, road], 1, 35.0), 35.0)
    at = lambda v: [(p[1] - 139.0) * mo for p in v[1]]
    assert out and not any(min(at(v)) < 99 and max(at(v)) > 101 for v in out)
    # 길이 없는 물가는 그대로, 완만한 모래톱도 그대로
    assert not build([("coast", "", wavy)], [], bank, roads_of([], 1, 35.0), 35.0)[0]
    assert not build([("coast", "", wavy)], [], lambda la, lo: max(0.0, (la - 35.0) * ml * 0.06), roads_of([far], 1, 35.0), 35.0)[0]
    # 자연 물가: 들쭉날쭉한 바위 해안, 지도에 절벽 · 모래밭이라 적힌 곳, 길이 드문 계곡
    jag = [ll(x, 6.0 * (k % 2)) for k, x in enumerate(range(0, 201, 12))]
    assert not build([("coast", "", jag)], [], lambda la, lo: bank(la - 6.0 / ml, lo), roads_of([far], 1, 35.0), 35.0)[0]
    box = [ll(-20, -2), ll(220, -2), ll(220, 40), ll(-20, 40), ll(-20, -2)]
    for kind, walls_up in (("cliff", False), ("beach", False), ("wood", False)):
        assert bool(build([("coast", "", wavy)], [], bank, roads_of([far], 1, 35.0), 35.0, [(kind, True, box)])[0]) == walls_up, kind
    assert not build([("coast", "", wavy)], [], bank, roads_of([far], 1, 35.0), 35.0, [("cliff", False, [ll(0, 8), ll(200, 8)])])[0]
    # 표시가 없어도 높은 절벽 · 계속 오르는 바닷가는 자연
    assert not build([("coast", "", wavy)], [], lambda la, lo: max(0.0, min(12.0, (la - 35.0) * ml * 2.0)), roads_of([far], 1, 35.0), 35.0)[0]
    assert not build([("coast", "", wavy)], [], lambda la, lo: max(0.0, (la - 35.0) * ml * 0.4), roads_of([far], 1, 35.0), 35.0)[0]
    assert not build([("line", "river", [ll(x, 0.0) for x in (0.0, 300.0)])], [], ditch, roads_of([road], 1, 35.0), 35.0)[0]
    assert build([("line", "canal", [ll(x, 0.0) for x in (0.0, 300.0)])], [], ditch, roads_of([road], 1, 35.0), 35.0)[0]
    # 공식 물가 선: 제방은 길이 없어도 세우고, 바다 · 호수의 구분 안 한 선과 길이 드문 강은 안 세움. 지도(OSM) 물가는 안 씀
    none = roads_of([], 1, 35.0)
    assert build([("coast", "", wavy)], [], bank, none, 35.0, shore=[("levee", wavy)])[0]
    for kind in ("still", "river"):
        assert not build([("coast", "", wavy)], [], bank, none, 35.0, shore=[(kind, wavy)])[0]
    assert build([], [], bank, roads_of([far] + town, 1, 35.0), 35.0, shore=[("river", wavy)])[0]
    # 축대: 높이를 땅에서 읽음
    out, size = build([], [(None, [ll(0, 0), ll(60, 0)])], lambda la, lo: 20.0 + max(0.0, min(6.0, (la - 35.0) * ml + 3.0)), roads_of([far], 1, 35.0), 35.0)
    assert size["축대"] > 55 and 25.5 < max(p[2] + w / 2 for w, pts in out for p in pts) < 26.1


if __name__ == "__main__":
    self_test()
    print("bank_walls 자체 점검 통과")
