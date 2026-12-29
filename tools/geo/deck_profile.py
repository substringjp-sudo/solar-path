"""
deck_profile.py — 다리 · 고가 · 램프의 종단 높이를 도로망 전체에서 한 번에 풉니다 (build-road-network-pmtiles.py 가 부름).

OSM 의 layer 는 "누가 위인가"의 순서일 뿐 높이가 아닙니다. 그래서 높이는 다음 조건에서 나옵니다.
  1. 일반 도로 · 터널 입구와 만나는 끝은 땅 높이(교대).
  2. 다리가 다른 길 위를 지나면 그 길보다 CLEAR_M 이상 위. 뭍의 고가는 땅보다 VIADUCT_M 쯤 위.
  3. 1 에서 2 로 오르는 경사는 GRADE 안. 자리가 모자라면 여유고를 줄이지, 절벽을 만들지 않습니다.
그 안에서 '팽팽한 실 + 휨 강성' 의 에너지가 가장 작은 곡선을 고르므로 노드를 넘어서도 매끈하고, 강 위에서는 처지지 않습니다.
필요: numpy · scipy (예: uv run --with numpy --with scipy --with pillow tools/geo/build-road-network-pmtiles.py …)
"""
from __future__ import annotations

import gc
import heapq
import math
from collections import defaultdict
from typing import Dict, List, Optional, Sequence, Tuple

CLEAR_M = 6.0          # 아래 길 노면 → 윗길 노면 (차 높이 4.5 + 상판 두께 1.4)
VIADUCT_M = 6.5        # 뭍 위 고가의 보통 높이
EMBANKMENT_M = 2.8     # 성토(둑) 위 철도의 보통 높이
GRADE = 0.07           # 교대에서 오르는 경사
RAMP_GRADE = 0.09
RAIL_GRADE = 0.04      # 철도 고가·교량 최대 경사
CURVE_M = 20.0         # 교대 앞에서 경사를 서서히 주는 길이(종단 곡선)
BEND_M = 45.0          # 이보다 짧은 물결은 펴짐
ABUT_FROM_M, ABUT_TO_M, ABUT_STEP_M = 10.0, 45.0, 5.0   # 교대 높이를 재는 구간: 끝에서 도로 쪽으로
GROUND_R_M = 40.0      # 고도 자료(표면 모델)에 섞인 다리 · 나무 · 건물을 거르려고 보는 반경
K_VIADUCT, K_GROUND, K_CLEAR = 1 / 22.0 ** 2, 1 / 8.0 ** 2, 1 / 9.0 ** 2   # 받침의 세기 = 1 / (눌린 자국이 퍼지는 길이 m)²
K_TWIN = 1 / 5.0 ** 2  # 나란한 왕복 다리 두 줄은 같은 높이
TWIN_GAP_M = 8.0
FORK_M = 80.0
INNER = 40


def solve_deck_profiles(
    edges: Sequence, n_nodes: int, baked: Sequence[bool], core: Sequence[bool], pinned: Sequence[bool],
    flag_tunnel: int, flag_ramp: int, dem, m_lat: float, m_lon: float,
) -> Tuple[List[Optional[float]], List[Optional[List[float]]], List[Optional[List[float]]], Dict[int, float]]:
    """노드 높이 · 엣지 정점 높이 · 엣지 정점 땅 · 여유고가 모자란 엣지(모자란 m)."""
    import numpy as np  # noqa: PLC0415
    import scipy.sparse as sp  # noqa: PLC0415
    from scipy.sparse.linalg import splu  # noqa: PLC0415

    sampled: Dict[Tuple[int, int], Optional[float]] = {}

    def raw(x: float, y: float) -> Optional[float]:
        k = (int(round(x / 4.0)), int(round(y / 4.0)))
        if k not in sampled:
            v = dem.sample(-k[1] * 4.0 / m_lat, k[0] * 4.0 / m_lon)
            sampled[k] = v if v is not None and math.isfinite(v) else None
        return sampled[k]

    ring = [(0.0, 0.0)] + [(r * math.cos(t * math.pi / 4), r * math.sin(t * math.pi / 4)) for r in (0.5, 1.0) for t in range(8)]

    def ground(x: float, y: float, r: float) -> Optional[float]:
        vals = sorted(v for v in (raw(x + a * r, y + b * r) for a, b in ring) if v is not None)
        return vals[int(len(vals) * 0.35)] if vals else None

    # ── 정점: 노드가 앞, 엣지 안쪽 점이 뒤 ──
    X = [0.0] * n_nodes
    Y = [0.0] * n_nodes
    edge_idx: List[Optional[List[int]]] = [None] * len(edges)
    for ei, e in enumerate(edges):
        if (e.flags & flag_tunnel) or len(e.pts) < 2:
            continue
        ids = [e.u_node]
        for k in range(1, len(e.pts) - 1):
            ids.append(len(X))
            X.append(0.0)
            Y.append(0.0)
        ids.append(e.v_node)
        for i, p in zip(ids, e.pts):
            X[i], Y[i] = p[1] * m_lon, -p[0] * m_lat
        edge_idx[ei] = ids
    N = len(X)
    on_deck = [False] * N
    on_core = [False] * N
    on_emb = [False] * N
    grade = [GRADE] * N
    for ei, ids in enumerate(edge_idx):
        if ids is None or not baked[ei]:
            continue
        is_rail = edges[ei].cls_id >= 7
        is_emb = bool(getattr(edges[ei], "embankment", False))
        for i in ids:
            on_deck[i] = True
            on_core[i] = on_core[i] or core[ei]
            if is_emb:
                on_emb[i] = True
            if is_rail:
                grade[i] = min(grade[i], RAIL_GRADE)
            elif edges[ei].flags & flag_ramp:
                grade[i] = RAMP_GRADE
    pin = [i < n_nodes and pinned[i] and on_deck[i] for i in range(N)]
    # 땅: 상판 밑은 넓게(다리 자신이 자료에 섞임), 교대와 일반 도로는 좁게
    G: List[Optional[float]] = [ground(X[i], Y[i], GROUND_R_M if on_deck[i] and not pin[i] else 15.0) for i in range(N)]
    # 교대 높이는 이어지는 땅 도로에서 잽니다. 교대는 강둑 · 절벽 끝에 있어서 둘레(ring)로 재면 물가의 낮은 값에 끌려 내려갑니다.
    roads_at: Dict[int, List[List[int]]] = defaultdict(list)
    for ei, ids in enumerate(edge_idx):
        if ids is not None and not baked[ei]:
            roads_at[ids[0]].append(ids)
            roads_at[ids[-1]].append(ids[::-1])
    raised = 0
    for i in range(n_nodes):
        if not pin[i] or not roads_at.get(i):
            continue
        obs: List[Tuple[float, float]] = []
        todo, been = [(i, 0.0)], {i}
        while todo:         # 짧은 토막이 이어져도 ABUT_TO_M 까지 따라감
            nd, run0 = todo.pop()
            for ids in roads_at.get(nd, ()):
                run = run0
                for a, b in zip(ids, ids[1:]):
                    l = math.hypot(X[b] - X[a], Y[b] - Y[a])
                    for q in range(int(ABUT_FROM_M // ABUT_STEP_M), int(ABUT_TO_M // ABUT_STEP_M) + 1):
                        s = q * ABUT_STEP_M
                        if run <= s < run + l:
                            t = (s - run) / l
                            v = ground(X[a] + (X[b] - X[a]) * t, Y[a] + (Y[b] - Y[a]) * t, 6.0)
                            if v is not None:
                                obs.append((s, v))
                    run += l
                    if run > ABUT_TO_M:
                        break
                if run <= ABUT_TO_M and ids[-1] not in been:
                    been.add(ids[-1])
                    todo.append((ids[-1], run))
        if len(obs) < 3:
            continue
        # 도로의 기울기를 따라 끝까지 잇기: 짝마다의 기울기 가운데 값(솟은 칸 · 꺼진 칸에 안 끌림)
        sl = sorted((v1 - v0) / (s1 - s0) for k, (s0, v0) in enumerate(obs) for s1, v1 in obs[k + 1:] if s1 != s0)
        g = max(-GRADE, min(GRADE, sl[len(sl) // 2])) if sl else 0.0
        z0 = sorted(v - g * s for s, v in obs)[len(obs) // 2]
        if G[i] is None or abs(z0 - G[i]) > 1.0:
            raised += 1
        G[i] = z0
    print(f"[deck] 교대 {sum(pin):,} 가운데 이어지는 도로에서 다시 잰 곳(1 m 넘게 바뀜) {raised:,}")
    # 지반 고도 샘플링이 끝난 초대형 캐시·인접 테이블을 즉시 비워 피크 메모리 억제
    sampled.clear()
    roads_at.clear()
    gc.collect()
    known = [g for g in G if g is not None]
    if not known:
        return [None] * n_nodes, [None] * len(edges), [None] * len(edges), {}

    # ── 상판 그래프와 교대까지의 거리 ──
    seg: List[Tuple[int, int, float, float]] = []     # (i, j, 길이, 무게) — 넓은 본선이 램프를 이끌게
    chain: List[Tuple[int, int, int, float, float, float]] = []
    adj: Dict[int, List[Tuple[int, float]]] = defaultdict(list)
    ends: Dict[int, List[Tuple[int, float, float, float, float]]] = defaultdict(list)
    for ei, ids in enumerate(edge_idx):
        if ids is None or not baked[ei]:
            continue
        w = max(3.0, edges[ei].width_m) ** 2 / 50.0
        ls = [max(0.5, math.hypot(X[a] - X[b], Y[a] - Y[b])) for a, b in zip(ids, ids[1:])]
        for a, b, l in zip(ids, ids[1:], ls):
            seg.append((a, b, l, w))
            adj[a].append((b, l))
            adj[b].append((a, l))
        for k in range(1, len(ids) - 1):
            chain.append((ids[k - 1], ids[k], ids[k + 1], ls[k - 1], ls[k], w))
        for n0, n1, l in ((ids[0], ids[1], ls[0]), (ids[-1], ids[-2], ls[-1])):
            ends[n0].append((n1, l, (X[n1] - X[n0]) / l, (Y[n1] - Y[n0]) / l, w))
    # 노드를 넘는 휨: 가장 곧게 이어지는 짝끼리
    for nid, lst in ends.items():
        left = list(range(len(lst)))
        while len(left) >= 2:
            best = min(((lst[a][2] * lst[b][2] + lst[a][3] * lst[b][3], a, b) for ai, a in enumerate(left) for b in left[ai + 1:]))
            if best[0] > -0.7:
                break
            a, b = lst[best[1]], lst[best[2]]
            chain.append((a[0], nid, b[0], a[1], b[1], min(a[4], b[4])))
            # 합류하는 램프도 본선의 앞뒤와 나란히 붙도록 하나까지는 본선 쪽과 짝을 지어 둡니다
            left = [q for q in left if q not in (best[1], best[2])]
            for q in list(left):
                cand = min((lst[q][2] * lst[m][2] + lst[q][3] * lst[m][3], m) for m in (best[1], best[2]))
                if cand[0] < -0.7:
                    c = lst[cand[1]]
                    chain.append((lst[q][0], nid, c[0], lst[q][1], c[1], lst[q][4]))
                    left.remove(q)

    cap = [math.inf] * N     # 교대에서 경사 안으로 오를 수 있는 가장 높은 곳

    def climb(d: float, g: float) -> float:
        return g * d * d / (2 * CURVE_M) if d < CURVE_M else g * (d - CURVE_M / 2)

    q2 = [(0.0, i, G[i]) for i in range(N) if pin[i] and G[i] is not None]
    heapq.heapify(q2)
    seen: Dict[int, int] = defaultdict(int)
    while q2:
        d, i, z0 = heapq.heappop(q2)
        if seen[i] >= 2 or d > 600.0:      # 가까운 교대 둘이면 넉넉
            continue
        seen[i] += 1
        v = z0 + climb(d, grade[i])
        if v < cap[i]:
            cap[i] = v
        if d > 0 and pin[i]:
            continue
        for j, l in adj[i]:
            heapq.heappush(q2, (d + l, j, z0))

    # ── 입체교차: 윗길 정점이 아랫길 노면 위에 있는 곳 ──
    cell = 40.0
    grid: Dict[Tuple[int, int], List[Tuple[int, int]]] = defaultdict(list)
    for ej, ids in enumerate(edge_idx):
        if ids is None:
            continue
        for m in range(1, len(ids)):
            a, b = ids[m - 1], ids[m]
            x0, x1 = sorted((X[a], X[b]))
            y0, y1 = sorted((Y[a], Y[b]))
            r = edges[ej].width_m * 0.5 + 8.0
            for cx in range(int((x0 - r) // cell), int((x1 + r) // cell) + 1):
                for cy in range(int((y0 - r) // cell), int((y1 + r) // cell) + 1):
                    grid[(cx, cy)].append((ej, m))
    # 같은 노드에서 갈라진 도로끼리는 갈라지는 동안(FORK_M) 겹쳐도 교차가 아님
    node_edges: Dict[int, set] = defaultdict(set)
    for ei, ids in enumerate(edge_idx):
        if ids is not None:
            node_edges[ids[0]].add(ei)
            node_edges[ids[-1]].add(ei)

    over: List[Tuple[int, int, int, float]] = []     # (윗 정점, 아랫 a, 아랫 b, 비율)
    over_edge: List[int] = []
    twin: List[Tuple[int, int, int, float]] = []
    for ei, ids in enumerate(edge_idx):
        if ids is None or not core[ei]:
            continue
        e = edges[ei]
        run = [0.0]
        for a, b in zip(ids, ids[1:]):
            run.append(run[-1] + math.hypot(X[a] - X[b], Y[a] - Y[b]))
        for k in range(len(ids)):
            i = ids[k]
            if pin[i]:
                continue
            found: Dict[int, Tuple[float, int, int, float]] = {}
            mate: Optional[Tuple[float, int, int, float]] = None
            q0, q1 = ids[max(0, k - 1)], ids[min(len(ids) - 1, k + 1)]
            hx, hy = X[q1] - X[q0], Y[q1] - Y[q0]
            hl = math.hypot(hx, hy) or 1.0
            for ej, m in grid.get((int(X[i] // cell), int(Y[i] // cell)), ()):
                if ej == ei or (run[k] < FORK_M and ej in node_edges[ids[0]]) or (run[-1] - run[k] < FORK_M and ej in node_edges[ids[-1]]):
                    continue
                o = edges[ej]
                a, b = edge_idx[ej][m - 1], edge_idx[ej][m]
                ex, ey = X[b] - X[a], Y[b] - Y[a]
                l2 = ex * ex + ey * ey
                if l2 < 1e-6:
                    continue
                t = max(0.0, min(1.0, ((X[i] - X[a]) * ex + (Y[i] - Y[a]) * ey) / l2))
                d = math.hypot(X[i] - X[a] - ex * t, Y[i] - Y[a] - ey * t)
                if (
                    core[ej] and o.layer == e.layer and (o.cls_id >= 7) == (e.cls_id >= 7) and not ((e.flags | o.flags) & flag_ramp)
                    and 2.0 < d < (e.width_m + o.width_m) * 0.5 + TWIN_GAP_M and 0.0 < t < 1.0
                    and abs(hx * ex + hy * ey) > 0.97 * hl * math.sqrt(l2) and (mate is None or d < mate[0])
                ):
                    mate = (d, a, b, t)
                if core[ej] and o.layer >= e.layer:
                    continue
                if d > o.width_m * 0.5 + 7.0:      # 정점 간격 12 m 의 절반까지
                    continue
                if ej not in found or d < found[ej][0]:
                    found[ej] = (d, a, b, t)
            over.extend((i, a, b, t) for d, a, b, t in found.values())
            over_edge.extend([ei] * len(found))
            if mate is not None:
                twin.append((i, mate[1], mate[2], mate[3]))

    # 희소행렬 조립·LU 분해 진입 전 공간 그리드와 탐색 보조 구조 해제
    grid.clear()
    node_edges.clear()
    adj.clear()
    ends.clear()
    seen.clear()
    gc.collect()

    # ── 에너지 최소: 장력 + 휨 + 한쪽 벌점(뉴턴) ──
    free_id = [-1] * N
    nf = 0
    for i in range(N):
        if on_deck[i] and not pin[i] and G[i] is not None:
            free_id[i] = nf
            nf += 1
    z = np.array([g if g is not None else 0.0 for g in G])
    if nf:
        rows: List[int] = []
        cols: List[int] = []
        vals: List[float] = []
        r = 0
        for a, b, l, w in seg:
            c = math.sqrt(w / l)
            rows += [r, r]; cols += [a, b]; vals += [c, -c]
            r += 1
        for a, i, b, l0, l1, w in chain:
            h = 0.5 * (l0 + l1)
            c = math.sqrt(w * h) * BEND_M
            rows += [r, r, r]; cols += [a, i, b]
            vals += [c / (l0 * h), -c * (1 / l0 + 1 / l1) / h, c / (l1 * h)]
            r += 1
        span = np.zeros(N)       # 정점이 맡는 길이 × 무게
        for a, b, l, w in seg:
            span[a] += 0.5 * l * w
            span[b] += 0.5 * l * w
        for i, a, b, t in twin:
            c = math.sqrt(K_TWIN * span[i])
            rows += [r, r, r]; cols += [i, a, b]; vals += [c, -c * (1 - t), -c * t]
            r += 1
        A = sp.csr_matrix((vals, (rows, cols)), shape=(r, N))
        del rows, cols, vals
        free = np.array([i for i in range(N) if free_id[i] >= 0])
        is_free = np.zeros(N, bool)
        is_free[free] = True
        Af = A[:, free].tocsc()
        K0 = (Af.T @ Af).tocsc()
        capa = np.array(cap)
        gnd = z.copy()
        # 고가는 땅 + VIADUCT, 성토 철도는 땅 + EMBANKMENT, 램프는 땅. 교대 가까이는 오를 수 있는 데까지만.
        target_lift = np.where(np.array(on_emb), EMBANKMENT_M, VIADUCT_M)
        soft = np.where(np.array(on_core), np.minimum(gnd + target_lift, np.maximum(capa, gnd)), gnd)
        ksoft = np.where(np.array(on_core), K_VIADUCT, K_GROUND) * span
        z = np.where(is_free, np.maximum(soft, gnd), gnd)
        # 여유고는 윗길과 아랫길을 잇는 용수철: 모자라면 윗길은 오르고 아래 상판은 내려옵니다(일반 도로는 못 움직임).
        # 교대 가까이라 못 오르는 만큼은 처음부터 덜 바랍니다.
        no = len(over)
        up = np.array([o[0] for o in over], dtype=int)
        la, lb, lt = np.array([o[1] for o in over], dtype=int), np.array([o[2] for o in over], dtype=int), np.array([o[3] for o in over])
        khard = K_GROUND * span
        if no:
            want = np.clip(capa[up] - (gnd[la] * (1 - lt) + gnd[lb] * lt), 0.0, CLEAR_M)
            kc = np.sqrt(K_CLEAR * span[up])
            rr = np.arange(no)
            C = sp.csr_matrix((np.concatenate([kc, -kc * (1 - lt), -kc * lt]), (np.concatenate([rr, rr, rr]), np.concatenate([up, la, lb]))), shape=(no, N))
            Cf = C[:, free].tocsr()
        fixed = np.where(is_free, 0.0, z)
        rhs0 = -(Af.T @ (A @ fixed))
        act_prev = None
        for _inner in range(INNER):
            s_on = (z < soft)[free]
            h_on = (z < gnd)[free]
            c_on = (C @ z < kc * want) if no else np.zeros(0, bool)
            act = np.concatenate([s_on, h_on, c_on])
            if act_prev is not None and np.array_equal(act, act_prev):
                break
            act_prev = act
            ks, kh = ksoft[free] * s_on, khard[free] * h_on
            K = K0 + sp.diags(ks + kh + 1e-9).tocsc()
            rhs = rhs0 + ks * soft[free] + kh * gnd[free] + 1e-9 * gnd[free]
            if no:
                Ca = Cf[c_on]
                K = (K + Ca.T @ Ca).tocsc()
                rhs = rhs + Ca.T @ (kc * want - C @ fixed)[c_on]
                del Ca
            lu = splu(K)
            z[free] = lu.solve(rhs)
            del lu, K
        del A, Af, K0, fixed, rhs0, capa, gnd, soft, ksoft, khard, up, la, lb, lt
        if no:
            del C, Cf, want, kc, rr
        gc.collect()

    node_z: List[Optional[float]] = [float(z[i]) if G[i] is not None else None for i in range(n_nodes)]
    out_z: List[Optional[List[float]]] = [None] * len(edges)
    out_g: List[Optional[List[float]]] = [None] * len(edges)
    for ei, ids in enumerate(edge_idx):
        if ids is None or any(G[i] is None for i in ids):
            continue
        out_z[ei] = [float(z[i]) for i in ids]
        out_g[ei] = [float(G[i]) for i in ids]
    if nf:
        g_all = sorted(abs(z[a] - z[b]) / l for a, b, l, _w in seg if l > 4)
        short = sorted((z[a] * (1 - t) + z[b] * t + CLEAR_M) - z[i] for i, a, b, t in over) or [0.0]
        print(f"[deck] 상판 정점 {nf:,} · 입체교차 {len(over):,} · 경사 p95 {g_all[int(len(g_all) * .95)] * 100:.1f} % p99 {g_all[int(len(g_all) * .99)] * 100:.1f} % 최대 {g_all[-1] * 100:.0f} % · 여유고 모자람 p90 {short[int(len(short) * .9)]:.1f} m")
    lack: Dict[int, float] = {}
    for (i, a, b, t), ei in zip(over, over_edge):
        v = float(z[a] * (1 - t) + z[b] * t + CLEAR_M - z[i])
        if v > lack.get(ei, 0.0):
            lack[ei] = v
    return node_z, out_z, out_g, lack
