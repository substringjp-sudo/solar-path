#!/usr/bin/env python3
"""
grade_roads.py — 도로 자리를 실제 도로처럼 다듬습니다(shape_terrain.py 의 가운데 단계).

왜: 고도 자료는 30 m 표면 모델이라 길 위에 나무 · 고가 · 옆 건물 높이가 섞여 울퉁불퉁하고, 산길은 비탈 그대로 옆으로 기웁니다.

방법(도로 공사와 같은 차례)
  1. 종단: 도로망의 점(10 m 간격) 높이를 한꺼번에 풉니다. 땅에서 멀지 않으면서 경사가 급히 꺾이지 않는 값.
     땅보다 솟은 관측(나무 · 고가 · 건물)은 덜 믿습니다. 교차로는 한 점이라 저절로 맞습니다.
     다리 · 터널은 관측 없이 양 끝을 잇기만 하고 땅에는 새기지 않습니다.
  2. 횡단: 노면 폭은 평평하게, 옆은 깎기 1:1 · 쌓기 1:1.5 비탈로 원래 땅과 만납니다. 비탈 안쪽에 이미 드는 땅은 그대로 둡니다.
  3. 깎기 · 쌓기가 너무 큰 자리는 표시 빠진 터널 · 고가로 보고 뺍니다.
"""
from __future__ import annotations

import math
import tempfile
from collections import defaultdict
from pathlib import Path

import numpy as np
from scipy import ndimage, sparse
from scipy.sparse.linalg import splu
from scipy.spatial import cKDTree

# 종류 → (한쪽 폭 m, 고르는 길이 m). 골목(residential · service)은 폭이 격자 한 칸(약 15 m)보다 훨씬 좁아
# 다듬으면 비탈 동네가 계단이 되므로 뺍니다.
ROADS = {
    "motorway": (8.0, 400), "trunk": (8.0, 300), "primary": (8.0, 250), "secondary": (7.0, 200), "tertiary": (5.0, 150),
    "unclassified": (3.5, 120), "motorway_link": (4.0, 150), "trunk_link": (4.0, 150), "primary_link": (4.0, 120),
    "secondary_link": (4.0, 120), "tertiary_link": (4.0, 120),
}
LANE_M = 3.25
STEP_M = 10.0
CUT_SLOPE = 1.0           # 깎은 비탈 1:1
FILL_SLOPE = 1 / 1.5      # 쌓은 비탈 1:1.5
TRUST_SLOPE = 2.0         # 땅을 그대로 잰 칸(g.trust): 길 옆 비탈은 이미 자료에 있으니 옹벽보다 가파른 자리만 고침
MAX_CUT_M, MAX_FILL_M = 12.0, 8.0
MAX_CUT_UNDER_M = 25.0    # 고가 밑은 상판 높이만큼 더 내려가도 됨
REACH_M = 60.0            # 비탈이 닿는 가장 먼 거리
SEA_M = 0.5               # 이보다 낮은 땅(바다 · 갯벌)은 올리지 않음


def bilinear(a, p):
    """p: 격자 화소(칸 i 의 가운데가 i + 0.5)."""
    return ndimage.map_coordinates(a, [p[:, 1] - 0.5, p[:, 0] - 0.5], order=1, mode="nearest")


def half_width(props) -> float:
    base = ROADS[props["highway"]][0]
    try:
        lanes = float(str(props.get("lanes", "")).split(";")[0])
    except ValueError:
        return base
    return min(20.0, max(base * 0.6, lanes * LANE_M / 2 + 1.5))


def grade(g, bbox, pbf: Path, osm):
    """(다듬은 높이, 노면 칸, 점검용 표) — g.h 는 건물을 지운 땅."""
    H, W = g.h.shape
    ways = []
    im, d = g.mask()
    with tempfile.TemporaryDirectory() as td:
        for p, geo in osm(pbf, bbox, ["w/highway=" + ",".join(ROADS)], "linestring", Path(td), "roads"):
            if p.get("highway") not in ROADS or p.get("area") == "yes":
                continue
            built = (p.get("bridge", "no") != "no" or p.get("tunnel", "no") != "no" or p.get("covered", "no") != "no"
                     or p.get("layer", "0") not in ("0", ""))
            ways.append((p, built, geo["coordinates"]))
            if p.get("bridge", "no") != "no":
                d.line([tuple(v) for v in g.xy(geo["coordinates"])], fill=1, width=3)
    under = ndimage.binary_dilation(np.asarray(im).astype(bool))   # 고가 밑 · 옆: 고도에 상판 높이가 섞임

    # ── 도로망 점 ──
    ids: dict = {}
    P, halfw, smooth_m, ground_pt = [], [], [], []

    def node(k, p, hw, sm, built):
        i = ids.get(k)
        if i is None:
            i = ids[k] = len(P)
            P.append(p); halfw.append(hw); smooth_m.append(sm); ground_pt.append(not built)
        else:
            halfw[i] = max(halfw[i], hw)
            smooth_m[i] = max(smooth_m[i], sm)
            ground_pt[i] = ground_pt[i] and not built
        return i

    shared = defaultdict(int)
    for _, _, co in ways:
        for v in co:
            shared[(round(v[0], 7), round(v[1], 7))] += 1
    chains, nb = [], defaultdict(set)
    for wi, (p, built, co) in enumerate(ways):
        px = g.xy(co)
        if not ((px[:, 0] >= 0) & (px[:, 1] >= 0) & (px[:, 0] < W) & (px[:, 1] < H)).any():
            continue
        hw, sm = half_width(p), ROADS[p["highway"]][1]
        ks = [(round(v[0], 7), round(v[1], 7)) for v in co]
        stop = [i for i, k in enumerate(ks) if i in (0, len(ks) - 1) or shared[k] > 1]
        chain = [node(ks[0], px[0], hw, sm, built)]
        for i0, i1 in zip(stop, stop[1:]):
            q = px[i0:i1 + 1]
            s = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q, axis=0).T) * g.px)])
            n = max(1, int(round(s[-1] / STEP_M)))
            t = np.linspace(0, s[-1], n + 1)[1:]
            r = np.stack([np.interp(t, s, q[:, 0]), np.interp(t, s, q[:, 1])], 1)
            for j, v in enumerate(r):
                k = ks[i1] if j == len(r) - 1 else (wi, i0, j)
                i = node(k, v, hw, sm, built)
                if i != chain[-1]:
                    nb[i].add(chain[-1]); nb[chain[-1]].add(i)
                    chain.append(i)
        if len(chain) > 1:
            chains.append(chain)
    if not P:
        print("[road] 이 구역에 다듬을 주요 도로가 없어 건너뜁니다.", flush=True)
        return g.h.astype(np.float32).copy(), np.zeros((H, W), bool), None
    P = np.array(P, dtype=float).reshape(-1, 2)
    halfw, smooth_m, ground_pt = np.array(halfw), np.array(smooth_m, float), np.array(ground_pt)
    N = len(P)
    print(f"[road] 도로 {len(ways)}(다리 · 터널 {sum(w[1] for w in ways)}), 점 {N}", flush=True)

    # ── 종단: 가중 최소제곱 + 경사 꺾임 벌점 ──
    tri = [t for c in chains for t in zip(c, c[1:], c[2:])]
    ends = {(e, c[1] if e == c[0] else c[-2]) for c in chains for e in (c[0], c[-1])}
    for e, inner in ends:        # 끊긴 길끼리는 가장 곧게 이어지는 쪽과 잇습니다
        u = P[e] - P[inner]
        best, bc = None, 0.8
        for k in nb[e]:
            if k == inner:
                continue
            v = P[k] - P[e]
            c = float(u @ v) / (math.hypot(*u) * math.hypot(*v) + 1e-9)
            if c > bc:
                best, bc = k, c
        if best is not None:
            tri.append((inner, e, best))
    if not tri:
        print("[road] 이 구역에 연속 도로 구간이 부족해 건너뜁니다.", flush=True)
        return g.h.astype(np.float32).copy(), np.zeros((H, W), bool), None
    tri = np.array(tri)
    l1 = np.maximum(np.hypot(*(P[tri[:, 1]] - P[tri[:, 0]]).T) * g.px, 2.0)
    l2 = np.maximum(np.hypot(*(P[tri[:, 2]] - P[tri[:, 1]]).T) * g.px, 2.0)
    m = np.arange(len(tri))
    D = sparse.csr_matrix((np.r_[1 / l1, -1 / l1 - 1 / l2, 1 / l2] * STEP_M, (np.r_[m, m, m], tri.T.ravel())), (len(tri), N))
    lam = (smooth_m[tri[:, 1]] / (2 * math.pi * STEP_M)) ** 4      # 이 길이보다 짧은 굴곡은 고릅니다
    R = D.T @ sparse.diags(lam) @ D

    obs = bilinear(g.h, P)
    ij = np.floor(P).astype(int)
    inside = (ij[:, 0] >= 0) & (ij[:, 1] >= 0) & (ij[:, 0] < W) & (ij[:, 1] < H)
    base_w = np.where(ground_pt & inside, 1.0, 1e-4)
    at = lambda a: a[np.clip(ij[:, 1], 0, H - 1), np.clip(ij[:, 0], 0, W - 1)]
    base_w = np.where(at(under) & ground_pt, 0.05, base_w)
    w, z = base_w, obs
    for _ in range(6):
        z = splu((sparse.diags(w) + R).tocsc(), permc_spec="MMD_AT_PLUS_A", diag_pivot_thresh=0.0,
                 options={"SymmetricMode": True}).solve(w * obs)
        res = obs - z
        w = base_w / (1 + (res / np.where(res > 0, 1.5, 4.0)) ** 2)

    # ── 새길 점 고르기 ──
    move = z - obs
    odd = ground_pt & inside & ~at(under) & ((move < -MAX_CUT_M) | (move > MAX_FILL_M))
    odd |= ground_pt & inside & ((move > MAX_FILL_M) | (move < -MAX_CUT_UNDER_M))
    skip = odd.copy()
    for _ in range(4):
        for i in np.flatnonzero(skip):
            for k in nb[i]:
                skip[k] = True
    use = ground_pt & inside & ~skip
    # 점마다 진행 방향과 경사(이웃 평균)
    tan, gr = np.zeros((N, 2)), np.zeros(N)
    for c in chains:
        c = np.array(c)
        a, b = c[np.r_[0, np.arange(len(c) - 1)]], c[np.r_[np.arange(1, len(c)), len(c) - 1]]
        v = (P[b] - P[a]) * g.px
        L = np.maximum(np.hypot(*v.T), 1e-6)
        tan[c] = v / L[:, None]
        gr[c] = (z[b] - z[a]) / L

    # ── 횡단 ──
    q = np.flatnonzero(use)
    if len(q) == 0:
        print("[road] 이 구역에 새길 도로 점이 없어 건너뜁니다.", flush=True)
        return g.h.astype(np.float32).copy(), np.zeros((H, W), bool), None
    tree = cKDTree(P[q])
    near = np.ones((H, W), bool)
    near[ij[q, 1], ij[q, 0]] = False
    cells = np.flatnonzero(ndimage.distance_transform_edt(near).ravel() * g.px < REACH_M + 25)
    out = g.h.astype(np.float32).ravel().copy()
    core = np.zeros(H * W, bool)
    trust = getattr(g, "trust", None)
    flat = halfw + 0.6 * g.px       # 두 칸 사이는 곧게 이어지므로 노면 밖 반 칸까지 평평해야 노면이 평평함
    for a in range(0, len(cells), 2_000_000):
        c = cells[a:a + 2_000_000]
        pc = np.stack([c % W + 0.5, c // W + 0.5], 1)
        dist, k = tree.query(pc, k=6, distance_upper_bound=(REACH_M + 25) / g.px, workers=-1)
        hit = np.isfinite(dist)
        k = q[np.where(hit, k, 0)]
        v = (pc[:, None] - P[k]) * g.px
        along = np.clip((v * tan[k]).sum(-1), -STEP_M, STEP_M)
        d2 = np.maximum((v ** 2).sum(-1) - along ** 2, 0)
        wt = np.where(hit, 1 / (d2 + 9) ** 2, 0)
        ws = np.maximum(wt.sum(1), 1e-30)
        level = (wt * (z[k] + gr[k] * along)).sum(1) / ws
        away = np.where(hit, np.sqrt(d2) - flat[k], np.inf).min(1)
        cut_s, fill_s = CUT_SLOPE, FILL_SLOPE
        if trust is not None:       # 노면 폭만 평평하게(반 칸 여유는 산비탈을 깎음)
            tc = trust.ravel()[c]
            away = np.where(tc, away + 0.6 * g.px, away)
            cut_s, fill_s = np.where(tc, TRUST_SLOPE, CUT_SLOPE), np.where(tc, TRUST_SLOPE, FILL_SLOPE)
        e = np.maximum(away, 0)
        h = g.h.ravel()[c]
        new = np.clip(h, level - e * fill_s, level + e * cut_s)
        new = h + (new - h) * np.clip((REACH_M - e) / 20, 0, 1)
        new = h + np.clip(new - h, -MAX_CUT_UNDER_M, MAX_FILL_M)
        new = np.where((h < SEA_M) & (new > h), h, new)
        ok = hit[:, 0]
        out[c[ok]] = new[ok]
        core[c[ok]] = (away <= 0)[ok]
    out, core = out.reshape(H, W), core.reshape(H, W)

    # 점검은 새긴 점에서: 옆 기울기(노면 양 끝 높이 차)와 진행 방향 꺾임
    side = np.stack([-tan[q][:, 1], tan[q][:, 0]], 1) * (halfw[q] / g.px)[:, None]
    ts = tri[use[tri].all(1)]
    table = {"P": P, "q": q, "side": side, "halfw": halfw[q], "tri": ts,
             "l1": l1[use[tri].all(1)], "l2": l2[use[tri].all(1)], "z": z}
    mv = move[q]
    print(f"[road] 새긴 점 {len(q)} · 뺀 점 {int(skip.sum())} · 노면 칸 {int(core.sum())} · 깎기 90 % {np.quantile(-mv, .9):.1f} m · 쌓기 90 % {np.quantile(mv, .9):.1f} m", flush=True)
    return out, core, table


def road_stats(h, t) -> dict:
    """노면 옆 기울기 · 진행 방향 경사 꺾임(점 사이 % 차이)의 분포."""
    p = t["P"][t["q"]]
    cross = np.abs(bilinear(h, p + t["side"]) - bilinear(h, p - t["side"])) / (2 * t["halfw"]) * 100
    a = bilinear(h, t["P"])
    i, j, k = t["tri"].T
    kink = np.abs((a[k] - a[j]) / t["l2"] - (a[j] - a[i]) / t["l1"]) * 100
    return {"옆기울기% 중간": round(float(np.median(cross)), 2), "옆기울기% 90": round(float(np.quantile(cross, .9)), 2),
            "옆기울기 8% 넘음": round(float((cross > 8).mean() * 100), 1),
            "경사꺾임% 90": round(float(np.quantile(kink, .9)), 2), "경사꺾임% 99": round(float(np.quantile(kink, .99)), 2)}
