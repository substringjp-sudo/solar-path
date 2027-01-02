"""
road_profile.py — 땅 도로 · 다리 · 램프의 종단 높이를 한 식으로 풉니다.

sunk = 땅 도로와 함께 푸는 얕은 지하차도(터널 엣지 번호). 제 땅 높이는 없고, 위로 지나는 길에 눌려 내려갑니다.

높이는 도로가 정하고 땅은 나중에 도로에 맞춰 깎거나 돋웁니다. 그래서 입체교차에서 윗길만 억지로 오르지 않고,
아랫길이 파고드는 것까지 포함해 가장 덜 무리한 모양이 나옵니다.
  땅 도로 : 고도 자료를 따라가되, 크게 어긋나는 칸은 덜 믿음(나무 · 둑 · 건물이 섞인 표면 자료)
  다리    : 팽팽한 실 + 휨 강성. 뭍의 고가는 땅보다 VIADUCT_M 쯤 위
  교차    : 원본 지도의 위아래 순서(layer, 다리 표시)대로 CLEAR_M 이상
  갈림    : 노면이 겹치는 동안 두 길은 같은 높이
  경사    : 도로 등급별 한계
"""
from __future__ import annotations

import heapq
import math
import time
from collections import defaultdict
from typing import Dict, List, Optional, Sequence, Tuple

CLASS_GRADE = (0.06, 0.08, 0.10, 0.12, 0.15, 0.20, 0.25)
CURVE_M = 20.0         # 교대 앞에서 경사를 서서히 주는 길이(종단 곡선)
EMBANKMENT_M = 2.8     # 성토(둑) 위 철도의 보통 높이
GRADE = 0.07           # 교대에서 오르는 경사
RAIL_GRADE = 0.04      # 철도 고가·교량 최대 경사
RAMP_GRADE = 0.09
TWIN_GAP_M = 8.0
VIADUCT_M = 6.5        # 뭍 위 고가의 보통 높이

CLEAR_M = 6.0            # 아래 노면 → 위 노면 (차 높이 4.5 + 상판 두께 1.4)
CLEAR_ALLEY_M = 5.3      # 아랫길이 골목일 때(높이 제한 중앙값 3.9 + 1.4)
BEND_M, GROUND_BEND_M = 45.0, 18.0      # 이보다 짧은 물결은 펴짐
GROUND_TENSION = 0.02
K_VIADUCT, K_FLOOR = 1 / 22.0 ** 2, 1 / 8.0 ** 2      # 받침의 세기 = 1 / (눌린 자국이 퍼지는 길이 m)²
K_DATA, TRUST_M = 1 / 8.0 ** 2, 0.5
K_NEAR = 1 / 9.0 ** 2     # 나란히 겹쳐 지나는 위아래 길
K_CROSS_M = 60.0          # 교차점 하나의 세기(길이 1 m 짜리 장력의 몇 배인가)
K_TWIN, K_FORK, K_TOUCH = 1 / 5.0 ** 2, 1 / 2.0 ** 2, 1 / 3.0 ** 2
# 땅을 그대로 잰 고도(dem.bare_tiles, 예: 5 m 표고)에서 쓰는 값. 나무 · 건물이 섞이지 않아 어긋나면 자료가 아니라 도로 쪽이 틀린 것입니다.
BARE_K_DATA, BARE_TRUST_M = 1 / 3.0 ** 2, 3.0
BARE_FOOT = 0.3          # 교대 자리의 고도를 믿는 정도(옛 자료는 0.05)
BARE_MAX_GRADE, BARE_MAX_RAIL_GRADE = 0.35, 0.06      # 땅이 등급별 한계보다 가파르면 여기까지는 땅을 따름
FOOT_BACK_M = (10.0, 15.0, 20.0)      # 교대 높이를 읽는, 다리에서 땅 길 쪽으로 물러난 거리
TIE_TRUST_M = 0.5        # 맞닿은 길끼리 이보다 크게 벌어지면 옹벽으로 나뉜 길로 보고 덜 당김
K_GRADE = 300.0
FORK_M, CROSS_GUARD_M = 80.0, 14.0
STEP_M, ALLEY_STEP_M = 12.0, 24.0
MAX_ITER = 40


def densify(pts, step, m_lat, m_lon):
    """원래 점은 그대로 두고 step 보다 긴 구간에만 점을 더합니다."""
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        n = max(1, math.ceil(math.hypot((a[0] - b[0]) * m_lat, (a[1] - b[1]) * m_lon) / step - 0.25))
        out += [(a[0] + (b[0] - a[0]) * q / n, a[1] + (b[1] - a[1]) * q / n, None) for q in range(1, n)]
        out.append(b)
    return out


def _sampler(dem, m_lat, m_lon):
    """(x, y) 배열 → 고도 배열. 타일마다 한 번에."""
    import numpy as np  # noqa: PLC0415

    if not hasattr(dem, "_load_tile"):
        return lambda x, y: np.array([dem.sample(-b / m_lat, a / m_lon) for a, b in zip(x, y)], dtype=float)

    def f(x, y):
        dem.sample(-float(y[0]) / m_lat, float(x[0]) / m_lon)      # 타일 크기를 알게 됨
        ts, n = dem._tile_size, 1 << dem.zoom
        fx = ((x / m_lon + 180.0) / 360.0) * n * ts - 0.5
        fy = (1.0 - np.arcsinh(np.tan(np.radians(-y / m_lat))) / math.pi) * 0.5 * n * ts - 0.5
        x0, y0 = np.floor(fx).astype(np.int64), np.floor(fy).astype(np.int64)
        wx, wy = fx - x0, fy - y0
        acc, wsum = np.zeros(len(x)), np.zeros(len(x))
        for dx, dy, w in ((0, 0, (1 - wx) * (1 - wy)), (1, 0, wx * (1 - wy)), (0, 1, (1 - wx) * wy), (1, 1, wx * wy)):
            gx, gy = x0 + dx, y0 + dy
            key = (gx // ts) * (1 << 32) + gy // ts
            order = np.argsort(key, kind="stable")
            ks = key[order]
            cut = np.flatnonzero(np.diff(ks)) + 1
            for idx in np.split(order, cut):
                if not len(idx):
                    continue
                t = dem._load_tile(int(gx[idx[0]] // ts), int(gy[idx[0]] // ts))
                if t is None:
                    continue
                v = t[gy[idx] % ts, gx[idx] % ts].astype(float)
                acc[idx] += v * w[idx]
                wsum[idx] += w[idx]
        return np.where(wsum > 1e-6, acc / np.maximum(wsum, 1e-9), np.nan)

    return f


def solve_road_profiles(edges: Sequence, n_nodes: int, baked, core, border, flag_tunnel: int, flag_ramp: int, flag_bridge: int, dem, m_lat: float, m_lon: float, sunk=frozenset(), mouths: Optional[Dict[int, float]] = None):
    """노드 높이 · 엣지 정점 높이 · 엣지 정점 땅 · 교차점마다 (윗 엣지, 아랫 엣지, 높이 차, lat, lon)."""
    import numpy as np  # noqa: PLC0415
    import scipy.sparse as sp  # noqa: PLC0415
    from scipy.sparse.linalg import splu  # noqa: PLC0415

    t0 = time.time()
    X, Y = [0.0] * n_nodes, [0.0] * n_nodes
    edge_idx: List[Optional[List[int]]] = [None] * len(edges)
    at: Dict[Tuple[int, int], int] = {}      # 좌표가 같은 점 = 만나는 점(사거리 · 건널목). 엣지 가운데 점이라도 높이를 함께 가짐
    same = list(range(n_nodes))
    for ei, e in enumerate(edges):
        if ((e.flags & flag_tunnel) and ei not in sunk) or len(e.pts) < 2:
            continue
        ids = []
        for k, p in enumerate(e.pts):
            key = (round(p[0] * 1e7), round(p[1] * 1e7))
            i = at.get(key)
            if i is None:
                if k in (0, len(e.pts) - 1):
                    i = e.u_node if k == 0 else e.v_node
                else:
                    i = len(X)
                    X.append(0.0); Y.append(0.0)
                at[key] = i
                X[i], Y[i] = p[1] * m_lon, -p[0] * m_lat
            ids.append(i)
        same[e.u_node], same[e.v_node] = ids[0], ids[-1]
        edge_idx[ei] = ids
    N = len(X)
    lay = [min(-1, e.layer) if ei in sunk else e.layer for ei, e in enumerate(edges)]
    on_deck, on_gnd, on_core, on_emb = (np.zeros(N, bool) for _ in range(4))
    grade = [GRADE] * N
    seen_n = np.zeros(N, bool)
    for ei, ids in enumerate(edge_idx):
        if ids is None:
            continue
        seen_n[ids] = True
        if not baked[ei]:
            on_gnd[ids] = True
            continue
        on_deck[ids] = True
        if core[ei]:
            on_core[ids] = True
        if getattr(edges[ei], "embankment", False):
            on_emb[ids] = True
        for i in ids:
            if edges[ei].cls_id >= 7:
                grade[i] = min(grade[i], RAIL_GRADE)
            elif edges[ei].flags & flag_ramp:
                grade[i] = RAMP_GRADE
    # 막다른 다리 끝(지도 가장자리 제외)과 터널 입구도 땅에 닿음
    deg = np.zeros(N, int)
    for ei, ids in enumerate(edge_idx):
        if ids is not None:
            deg[ids[0]] += 1
            deg[ids[-1]] += 1
    for ei, e in enumerate(edges):
        if e.flags & flag_tunnel and ei not in sunk:
            on_gnd[[same[e.u_node], same[e.v_node]]] = True
    foot = on_deck & (on_gnd | ((deg == 1) & ~np.array([i < n_nodes and border[i] for i in range(N)])))

    xa, ya = np.array(X), np.array(Y)
    samp = _sampler(dem, m_lat, m_lon)
    G = np.full(N, np.nan)
    g_ids = np.flatnonzero(seen_n & ~on_deck)
    if len(g_ids):
        G[g_ids] = samp(xa[g_ids], ya[g_ids])
    d_ids = np.flatnonzero(seen_n & on_deck)
    if len(d_ids):       # 상판 밑은 넓게(다리 자신이 자료에 섞임)
        r = np.where(foot[d_ids], 15.0, 40.0)
        ring = [(0.0, 0.0)] + [(q * math.cos(t * math.pi / 4), q * math.sin(t * math.pi / 4)) for q in (0.5, 1.0) for t in range(8)]
        vals = np.sort(np.stack([samp(xa[d_ids] + a * r, ya[d_ids] + b * r) for a, b in ring]), axis=0)      # nan 은 뒤로
        n_ok = np.sum(~np.isnan(vals), axis=0)
        G[d_ids] = np.where(n_ok > 0, vals[(n_ok * 0.35).astype(int).clip(0, 16), np.arange(len(d_ids))], np.nan)
    # 교대 둘레에는 다리가 건너는 개천 · 철길 바닥이 섞여 낮게 나옴 → 이어지는 땅 길을 따라 물러난 둑 위 높이보다 낮게 보지 않음
    back = {i: [] for i in np.flatnonzero(foot).tolist()}
    for ei, ids in enumerate(edge_idx):
        if ids is None or baked[ei] or ei in sunk:
            continue
        for q in (ids, ids[::-1]):
            if q[0] not in back:
                continue
            run, k = 0.0, 1
            for d in FOOT_BACK_M:
                while k < len(q):
                    l = math.hypot(X[q[k]] - X[q[k - 1]], Y[q[k]] - Y[q[k - 1]])
                    if run + l >= d:
                        f = (d - run) / max(l, 1e-6)
                        back[q[0]].append((X[q[k - 1]] + (X[q[k]] - X[q[k - 1]]) * f, Y[q[k - 1]] + (Y[q[k]] - Y[q[k - 1]]) * f))
                        break
                    run += l
                    k += 1
    at_back = [(i, x, y) for i, v in back.items() for x, y in v]
    if at_back:
        bi = np.array([v[0] for v in at_back])
        bz = samp(np.array([v[1] for v in at_back]), np.array([v[2] for v in at_back]))
        by: Dict[int, List[float]] = defaultdict(list)
        for i, v in zip(bi.tolist(), bz.tolist()):
            if v == v:
                by[i].append(v)
        for i, v in by.items():
            m = sorted(v)[(len(v) - 1) // 2]      # 길이 여럿이면 낮은 쪽 가운데값
            if not G[i] >= m:
                G[i] = m
    ok = seen_n & ~np.isnan(G)
    if not ok.any():
        return [None] * n_nodes, [None] * len(edges), [None] * len(edges), []
    gnd = np.where(ok, G, 0.0)
    # 다리가 바로 터널로 이어지는 자리: 둑 속으로 들어갈 높이를 땅 높이 대신 씀
    mouth = {same[n]: z for n, z in (mouths or {}).items() if ok[same[n]]}
    for n, z in mouth.items():
        gnd[n] = z

    def limit_of(ei: int) -> float:
        e = edges[ei]
        if e.cls_id >= 7:
            return RAIL_GRADE
        g = CLASS_GRADE[e.cls_id]
        return max(g, RAMP_GRADE) if e.flags & flag_ramp else g

    # ── 장력 · 휨 ──
    sa: List[int] = []; sb: List[int] = []; sl: List[float] = []; sw: List[float] = []; slim: List[float] = []; sten: List[float] = []; srail: List[bool] = []
    ch: List[Tuple[int, int, int, float, float, float]] = []      # (앞, 가운데, 뒤, 길이, 길이, 세기)
    adj: Dict[int, List[Tuple[int, float]]] = defaultdict(list)
    ends: Dict[int, List[Tuple[int, float, float, float, float, float]]] = defaultdict(list)
    for ei, ids in enumerate(edge_idx):
        if ids is None:
            continue
        dk = bool(baked[ei])
        w = max(3.0, edges[ei].width_m) ** 2 / 50.0
        bend = BEND_M if dk or edges[ei].cls_id >= 7 else GROUND_BEND_M
        ls = [max(0.5, math.hypot(X[a] - X[b], Y[a] - Y[b])) for a, b in zip(ids, ids[1:])]
        lim = limit_of(ei)
        sa += ids[:-1]; sb += ids[1:]; sl += ls
        sw += [w] * len(ls); slim += [lim] * len(ls); sten += [1.0 if dk else GROUND_TENSION] * len(ls); srail += [edges[ei].cls_id >= 7] * len(ls)
        if dk:
            for a, b, l in zip(ids, ids[1:], ls):
                adj[a].append((b, l)); adj[b].append((a, l))
        for k in range(1, len(ids) - 1):
            ch.append((ids[k - 1], ids[k], ids[k + 1], ls[k - 1], ls[k], w * bend * bend))
        for n0, n1, l in ((ids[0], ids[1], ls[0]), (ids[-1], ids[-2], ls[-1])):
            ends[n0].append((n1, l, (X[n1] - X[n0]) / l, (Y[n1] - Y[n0]) / l, w, bend))
    # 노드를 넘는 휨: 가장 곧게 이어지는 짝끼리. 합류하는 램프도 본선 앞뒤 가운데 곧은 쪽과 짝을 지음
    for nid, lst in ends.items():
        left = list(range(len(lst)))
        while len(left) >= 2:
            best = min((lst[a][2] * lst[b][2] + lst[a][3] * lst[b][3], a, b) for ai, a in enumerate(left) for b in left[ai + 1:])
            if best[0] > -0.7:
                break
            a, b = lst[best[1]], lst[best[2]]
            ch.append((a[0], nid, b[0], a[1], b[1], min(a[4], b[4]) * min(a[5], b[5]) ** 2))
            left = [q for q in left if q not in (best[1], best[2])]
            for q in list(left):
                cand = min((lst[q][2] * lst[m][2] + lst[q][3] * lst[m][3], m) for m in (best[1], best[2]))
                if cand[0] < -0.7:
                    c = lst[cand[1]]
                    ch.append((lst[q][0], nid, c[0], lst[q][1], c[1], lst[q][4] * min(lst[q][5], c[5]) ** 2))
                    left.remove(q)
    SA, SB, SL, SW, LIM, TEN, RAIL = (np.array(v) for v in (sa, sb, sl, sw, slim, sten, srail))
    span = np.zeros(N)
    np.add.at(span, SA, 0.5 * SL * SW)
    np.add.at(span, SB, 0.5 * SL * SW)

    # 교대에서 경사 안으로 오를 수 있는 높이(고가의 보통 높이를 교대 가까이에서 줄이는 데만 씀)
    cap = [math.inf] * N
    hq = [(0.0, int(i), float(gnd[i])) for i in np.flatnonzero(foot & ok)]
    heapq.heapify(hq)
    cnt: Dict[int, int] = defaultdict(int)
    while hq:
        d, i, z0 = heapq.heappop(hq)
        if cnt[i] >= 2 or d > 600.0:
            continue
        cnt[i] += 1
        g = grade[i]
        cap[i] = min(cap[i], z0 + (g * d * d / (2 * CURVE_M) if d < CURVE_M else g * (d - CURVE_M / 2)))
        if d > 0 and foot[i]:
            continue
        for j, l in adj[i]:
            heapq.heappush(hq, (d + l, j, z0))
    capa = np.array(cap)
    # 곧 땅속으로 들어갈 다리: 옆에 나란한 길 위로 올리지 않음(터널이 그 밑을 지나감)
    diving = np.zeros(N, bool)
    hq = [(0.0, n) for n in mouth]
    while hq:
        d, i = heapq.heappop(hq)
        if diving[i] or d > FORK_M:
            continue
        diving[i] = True
        for j, l in adj[i]:
            heapq.heappush(hq, (d + l, j))

    # ── 교차 · 겹침 · 갈림 ──
    CELL = 40.0
    grid: Dict[Tuple[int, int], List[Tuple[int, int]]] = defaultdict(list)
    for ej, ids in enumerate(edge_idx):
        if ids is None:
            continue
        r = edges[ej].width_m * 0.5 + 8.0
        for m in range(1, len(ids)):
            a, b = ids[m - 1], ids[m]
            for cx in range(int((min(X[a], X[b]) - r) // CELL), int((max(X[a], X[b]) + r) // CELL) + 1):
                for cy in range(int((min(Y[a], Y[b]) - r) // CELL), int((max(Y[a], Y[b]) + r) // CELL) + 1):
                    grid[(cx, cy)].append((ej, m))
    rank = [(max(1, min(3, e.layer)) if core[ei] and not getattr(e, "embankment", False) else 0, 1 if e.flags & flag_bridge else 0, e.layer) if edge_idx[ei] else None for ei, e in enumerate(edges)]

    def above(a: int, b: int) -> int:
        """a 가 위면 1, 아래면 -1, 모르면 0."""
        ra, rb = (lay[a], rank[a][1]), (lay[b], rank[b][1])
        if core[a] != core[b] and lay[a] == lay[b]:
            return 1 if core[a] else -1
        if ra == rb and main_rail[a] != main_rail[b]:       # 점을 나누지 않고 본선 철도를 가로지르면 건널목이 아님(표시가 빠진 육교)
            return -1 if main_rail[a] else 1
        return (ra > rb) - (ra < rb)

    main_rail = [e.cls_id >= 7 and e.width_m > 4.0 for e in edges]
    runs: List[Optional[List[float]]] = [None] * len(edges)
    for ei, ids in enumerate(edge_idx):
        if ids is not None:
            r_ = [0.0]
            for a, b in zip(ids, ids[1:]):
                r_.append(r_[-1] + math.hypot(X[a] - X[b], Y[a] - Y[b]))
            runs[ei] = r_

    # (1) 실제로 가로지르는 점. 같은 갈림점에서 나온 두 길도 멀리 돌아와 가로지르면(클로버 고리) 교차임
    cross: List[Tuple[int, int, float, int, int, float, float, float, int, int]] = []
    been = set()
    near_ends = lambda ei, s: min(s, runs[ei][-1] - s)
    for lst in grid.values():
        for p in range(len(lst)):
            ei, m = lst[p]
            a, b = edge_idx[ei][m - 1], edge_idx[ei][m]
            for ej, n in lst:
                if ej <= ei or (lay[ei] == lay[ej] and not core[ei] and not core[ej] and main_rail[ei] == main_rail[ej]) or (ei, m, ej, n) in been:
                    continue
                c, d = edge_idx[ej][n - 1], edge_idx[ej][n]
                rx, ry, qx, qy = X[b] - X[a], Y[b] - Y[a], X[d] - X[c], Y[d] - Y[c]
                det = rx * qy - ry * qx
                if abs(det) < 1e-6:
                    continue
                t = ((X[c] - X[a]) * qy - (Y[c] - Y[a]) * qx) / det
                u = ((X[c] - X[a]) * ry - (Y[c] - Y[a]) * rx) / det
                if not (0.0 <= t <= 1.0 and 0.0 <= u <= 1.0):
                    continue
                been.add((ei, m, ej, n))
                share = set(edge_idx[ei]) & set(edge_idx[ej])
                sx, sy = X[a] + rx * t, Y[a] + ry * t
                if any(math.hypot(X[q] - sx, Y[q] - sy) < CROSS_GUARD_M for q in share):
                    continue
                o = above(ei, ej)
                if o == 0:
                    continue
                low = ej if o > 0 else ei
                want = CLEAR_ALLEY_M if edges[low].cls_id in (5, 6) else CLEAR_M
                if edges[low].clear_m > 0:
                    want = edges[low].clear_m + CLEAR_M - 4.5      # 적혀 있는 높이 제한
                w = max(3.0, min(edges[ei].width_m, edges[ej].width_m)) ** 2 / 50.0
                up, lo = ((a, b, t), (c, d, u)) if o > 0 else ((c, d, u), (a, b, t))
                cross.append((*up, *lo, want, w, ei if o > 0 else ej, low))
    crossed = {(q[8], q[9]) for q in cross}
    # (2) 나란히 겹치는 위아래 길, (3) 왕복 다리 두 줄, (4) 갈라지는 동안 노면이 겹치는 두 길
    over: List[Tuple[int, int, int, float, float]] = []
    tie: List[Tuple[int, int, int, float, float]] = []
    for ei, ids in enumerate(edge_idx):
        if ids is None:
            continue
        e, run = edges[ei], runs[ei]
        busy = baked[ei] or on_deck[ids[0]] or on_deck[ids[-1]] or e.flags & flag_ramp or e.cls_id <= 3
        if not busy:
            continue
        for k in range(1, len(ids) - 1):
            i = ids[k]
            hx, hy = X[ids[k + 1]] - X[ids[k - 1]], Y[ids[k + 1]] - Y[ids[k - 1]]
            hl = math.hypot(hx, hy) or 1.0
            mate, below, fork = None, {}, {}
            for ej, m in grid.get((int(X[i] // CELL), int(Y[i] // CELL)), ()):
                if ej == ei:
                    continue
                o = edges[ej]
                a, b = edge_idx[ej][m - 1], edge_idx[ej][m]
                ex, ey = X[b] - X[a], Y[b] - Y[a]
                l2 = ex * ex + ey * ey
                if l2 < 1e-6:
                    continue
                t = max(0.0, min(1.0, ((X[i] - X[a]) * ex + (Y[i] - Y[a]) * ey) / l2))
                d = math.hypot(X[i] - X[a] - ex * t, Y[i] - Y[a] - ey * t)
                half = (e.width_m + o.width_m) * 0.5
                if d > half + 8.0:
                    continue
                cosv = abs(hx * ex + hy * ey) / (hl * math.sqrt(l2))
                same_kind = (o.cls_id >= 7) == (e.cls_id >= 7)
                shared = (run[k] < 150.0 and ids[0] in (edge_idx[ej][0], edge_idx[ej][-1])) or (run[-1] - run[k] < 150.0 and ids[-1] in (edge_idx[ej][0], edge_idx[ej][-1]))
                touching = lay[ei] == lay[ej] and cosv > 0.9 and 0.0 < t < 1.0 and e.cls_id < 5 and o.cls_id < 5
                if (shared or touching) and same_kind and cosv > 0.8 and d < half and (ei, ej) not in crossed and (ej, ei) not in crossed:
                    if ej not in fork or d < fork[ej][0]:
                        fork[ej] = (d, a, b, t, shared)
                    continue
                if core[ei] and core[ej] and lay[ei] == lay[ej] and same_kind and not (e.flags | o.flags) & flag_ramp and d > 2.0 and d < half + TWIN_GAP_M and 0.0 < t < 1.0 and cosv > 0.97:
                    if mate is None or d < mate[0]:
                        mate = (d, a, b, t)
                near_fork = (run[k] < FORK_M and ids[0] in (edge_idx[ej][0], edge_idx[ej][-1])) or (run[-1] - run[k] < FORK_M and ids[-1] in (edge_idx[ej][0], edge_idx[ej][-1]))
                if core[ei] and not near_fork and d < o.width_m * 0.5 + 7.0 and above(ei, ej) > 0 and (ej not in below or d < below[ej][0]):
                    below[ej] = (d, a, b, t)
            for d, a, b, t in below.values() if not diving[i] else ():
                over.append((i, a, b, t, min(CLEAR_M, max(0.0, capa[i] - (gnd[a] * (1 - t) + gnd[b] * t)))))
            if mate:
                tie.append((i, mate[1], mate[2], mate[3], K_TWIN * span[i]))
            for d, a, b, t, near in fork.values():
                tie.append((i, a, b, t, (K_FORK if near else K_TOUCH) * span[i]))
    t1 = time.time()

    # ── 풀이 ──
    # 고도 자료 밖으로 나간 점(땅 높이를 모름)이 낀 관계는 풀 수 없으니 뺌
    cross = [q for q in cross if ok[[q[0], q[1], q[3], q[4]]].all()]
    tie = [q for q in tie if ok[q[0]] and ok[q[1]] and ok[q[2]]]
    over = [q for q in over if ok[q[0]] and ok[q[1]] and ok[q[2]]]
    free = np.flatnonzero(ok)
    fid = np.full(N, -1)
    fid[free] = np.arange(len(free))
    nf = len(free)
    good = ok[SA] & ok[SB]
    SA, SB, SL, SW, LIM, TEN, RAIL = SA[good], SB[good], SL[good], SW[good], LIM[good], TEN[good], RAIL[good]
    ns = len(SA)
    D = sp.csr_matrix((np.concatenate([np.ones(ns), -np.ones(ns)]), (np.tile(np.arange(ns), 2), np.concatenate([fid[SA], fid[SB]]))), shape=(ns, nf))
    c = np.array([q for q in ch if ok[q[0]] and ok[q[1]] and ok[q[2]]])
    h = 0.5 * (c[:, 3] + c[:, 4])
    cw = np.sqrt(c[:, 5] * h)
    nb = len(c)
    B = sp.csr_matrix((
        np.concatenate([cw / (c[:, 3] * h), -cw * (1 / c[:, 3] + 1 / c[:, 4]) / h, cw / (c[:, 4] * h)]),
        (np.tile(np.arange(nb), 3), np.concatenate([fid[c[:, q].astype(int)] for q in range(3)])),
    ), shape=(nb, nf))
    K0 = (B.T @ B + D.T @ sp.diags(TEN * SW / SL) @ D).tocsc()
    if tie:
        q = np.array(tie)
        nt = len(q)
        T = sp.csr_matrix((np.concatenate([np.ones(nt), -(1 - q[:, 3]), -q[:, 3]]), (np.tile(np.arange(nt), 3), np.concatenate([fid[q[:, k].astype(int)] for k in range(3)]))), shape=(nt, nf))
        KT = q[:, 4]
    else:
        T, KT = sp.csr_matrix((0, nf)), np.zeros(0)
    bt = getattr(dem, "bare_tiles", None)
    bare_n = np.zeros(N, bool)       # 땅을 그대로 잰 타일 위의 점
    if bt:
        nz = 1 << dem.zoom
        tx = np.floor((xa / m_lon + 180.0) / 360.0 * nz).astype(int)
        ty = np.floor((1.0 - np.arcsinh(np.tan(np.radians(-ya / m_lat))) / math.pi) * 0.5 * nz).astype(int)
        bare_n = np.array([t in bt for t in zip(tx.tolist(), ty.tolist())])
    bare = bare_n[free]
    wt = KT.copy()
    rows, wants, ks = [], [], []
    nc = len(cross)
    if nc:
        q = np.array([v[:8] for v in cross], dtype=float)
        rows.append(sp.csr_matrix((np.concatenate([1 - q[:, 2], q[:, 2], -(1 - q[:, 5]), -q[:, 5]]), (np.tile(np.arange(nc), 4), np.concatenate([fid[q[:, k].astype(int)] for k in (0, 1, 3, 4)]))), shape=(nc, nf)))
        wants.append(q[:, 6]); ks.append(K_CROSS_M * q[:, 7])
    if over:
        q = np.array(over)
        no = len(q)
        rows.append(sp.csr_matrix((np.concatenate([np.ones(no), -(1 - q[:, 3]), -q[:, 3]]), (np.tile(np.arange(no), 3), np.concatenate([fid[q[:, k].astype(int)] for k in range(3)]))), shape=(no, nf)))
        wants.append(q[:, 4]); ks.append(K_NEAR * span[q[:, 0].astype(int)])
    C = sp.vstack(rows).tocsr() if rows else sp.csr_matrix((0, nf))
    want = np.concatenate(wants) if wants else np.zeros(0)
    kc = np.concatenate(ks) if ks else np.zeros(0)
    g, sf = gnd[free], span[free]
    deck_only = (on_deck & ~foot)[free]
    data_w = np.where(deck_only, 0.0, np.where(foot[free], np.where(bare, BARE_FOOT, 0.05), 1.0)) * np.where(bare, BARE_K_DATA, K_DATA) * sf       # 교대 자리의 고도는 거의 안 믿음(강둑 · 절벽 끝)
    at_mouth = np.zeros(N, bool)
    at_mouth[list(mouth)] = True
    data_w = np.where(at_mouth[free], BARE_K_DATA * sf, data_w)
    dug = np.zeros(N, bool)
    for ei in sunk:
        if edge_idx[ei] is not None:
            dug[edge_idx[ei]] = True
    data_w = np.where(dug[free], 0.0, data_w)
    soft = np.where((on_core & ~foot)[free], np.minimum(g + np.where(on_emb[free], EMBANKMENT_M, VIADUCT_M), np.maximum(capa[free], g)), -1e9)
    kv, kf = K_VIADUCT * sf, np.where(deck_only, K_FLOOR * sf, 0.0)
    z = np.maximum(g, soft)
    if bare.any():
        top = np.where(RAIL, BARE_MAX_RAIL_GRADE, np.minimum(2.0 * LIM, BARE_MAX_GRADE))      # 큰길은 땅이 패여 있어도 제 한계의 두 배까지만
        LIM = np.where((TEN < 1.0) & bare_n[SA] & bare_n[SB], np.maximum(LIM, np.minimum(np.abs(gnd[SA] - gnd[SB]) / SL, top)), LIM)
    lim = LIM * SL
    kg = K_GRADE * SW / SL
    wr = data_w.copy()
    for it in range(MAX_ITER):
        s_on, f_on, c_on = z < soft, (z < g) & deck_only, (C @ z < want)
        dz = D @ z
        g_on = np.where(np.abs(dz) > lim, 1.0, 0.0) if it else np.zeros(ns)
        diag = wr + kv * s_on + kf * f_on + 1e-7
        M = K0 + T.T @ sp.diags(wt) @ T + sp.diags(diag) + C.T @ sp.diags(kc * c_on) @ C + D.T @ sp.diags(kg * g_on) @ D
        rhs = (wr + kf * f_on + 1e-7) * g + np.where(s_on, kv * soft, 0.0) + C.T @ (kc * c_on * want) + D.T @ (kg * g_on * np.sign(dz) * lim)
        zn = splu(M.tocsc(), permc_spec="MMD_AT_PLUS_A", diag_pivot_thresh=0.0, options={"SymmetricMode": True}).solve(rhs)
        step = np.abs(zn - z)
        z = zn
        wt = KT * np.minimum(1.0, TIE_TRUST_M / np.maximum(np.abs(T @ z), 1e-6))
        wr = data_w * np.minimum(1.0, np.where(bare, BARE_TRUST_M, TRUST_M) / np.maximum(np.abs(z - g), 1e-6))
        if it > 3 and np.percentile(step, 99.99) < 0.03:
            break
    full = np.full(N, np.nan)
    full[free] = z
    node_z = [float(full[same[i]]) if ok[same[i]] else None for i in range(n_nodes)]
    out_z: List[Optional[List[float]]] = [None] * len(edges)
    out_g: List[Optional[List[float]]] = [None] * len(edges)
    for ei, ids in enumerate(edge_idx):
        if ids is not None and ok[ids].all():
            out_z[ei], out_g[ei] = full[ids].tolist(), G[ids].tolist()
    gaps = (C @ z)[:nc] if nc else np.zeros(0)
    st = np.abs(D @ z) / SL
    st = st[SL > 4]
    print(f"[road] 정점 {nf:,} · 교차 {nc:,} · 갈림/나란함 {len(tie):,} · {it + 1}번 · 준비 {t1 - t0:.0f}초 풀이 {time.time() - t1:.0f}초 | "
          f"경사 >12 % {100 * np.mean(st > .12):.2f} % 최대 {st.max() * 100:.0f} % | 교차 높이차 <1.5/3.5/4.5: {int((gaps < 1.5).sum())}/{int((gaps < 3.5).sum())}/{int((gaps < 4.5).sum())}")
    info = [(q[8], q[9], float(v), -(Y[q[0]] + (Y[q[1]] - Y[q[0]]) * q[2]) / m_lat, (X[q[0]] + (X[q[1]] - X[q[0]]) * q[2]) / m_lon) for q, v in zip(cross, gaps)]
    return node_z, out_z, out_g, info
