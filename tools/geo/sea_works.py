"""
sea_works.py — 방파제 · 부두 · 물막이(OSM man_made=breakwater, groyne, pier, quay)를 물 위에 세웁니다.

땅 자료는 좁은 구조물을 놓치거나 바다로 눌러 두므로, 지도의 선 · 면을 콘크리트 막대로 바꿔 시설물 선으로 담습니다(종류는 다리 주탑과 같은 것이라 앱은 그대로).
막대의 굵기 = 너비, 윗면 = 수면 + 여유. 밑은 물속에 잠겨 안 보입니다.

  방파제 마루 = 만조 + 0.6 × 설계 파고. 파고는 트인 바다 거리(fetch)에서 얻음 → 항구 안은 낮고 외해는 높음
  면 → 막대  = 둘레를 촘촘히 나눠 삼각형으로 쪼갠 뒤 가운데 줄과 그 자리의 너비를 읽음
"""
from __future__ import annotations

import math
from typing import Callable, List, Sequence, Tuple

KINDS = ("breakwater", "groyne", "pier", "quay")
WIDTH_M = {"breakwater": 6.5, "groyne": 3.3, "pier": 3.5, "quay": 6.0}      # 선으로만 그려진 것의 너비 = 간토에서 면으로 그려진 것의 중간값
HIGH_TIDE_M = 1.0
WIND_MS = 30.0             # 설계 바람
WAVE_MAX_M = 7.0
DECK_M = {"pier": 1.5, "quay": 2.0, "floating": 0.5}      # 수면 위 높이
SEA_M = 0.3                # 이보다 낮으면 물
MIN_W, LAND_W, MAX_W = 1.0, 40.0, 120.0   # 막대 너비. LAND_W 보다 넓으면 땅 자료에 물로 나올 때만(땅으로 있으면 그대로 둠)

Pt = Tuple[float, float]


def wave_height(fetch_m: float) -> float:
    """깊은 바다 유의 파고(SMB): gH/U² = 0.0016 √(gF/U²)."""
    return min(WAVE_MAX_M, 0.0016 * WIND_MS * math.sqrt(max(0.0, fetch_m) / 9.81))


def fetch_m(x: float, y: float, sea: Callable[[float, float], bool], far: float = 200_000.0) -> float:
    """가장 트인 쪽으로 물이 이어지는 거리. 이웃한 세 방향의 평균이라 좁은 틈은 열린 바다로 치지 않음."""
    runs = []
    for k in range(16):
        ca, sa, r = math.cos(k * math.pi / 8), math.sin(k * math.pi / 8), 60.0
        while r < far and sea(x + ca * r, y + sa * r):
            r *= 1.12
        runs.append(min(r, far) if r > 60.0 else 0.0)
    return max((runs[k - 1] + runs[k] + runs[(k + 1) % 16]) / 3 for k in range(16))


def _thin(p: List[Pt], tol: float) -> List[int]:
    """남길 점 번호(더글러스–포이커)."""
    keep, todo = {0, len(p) - 1}, [(0, len(p) - 1)]
    while todo:
        a, b = todo.pop()
        ux, uy = p[b][0] - p[a][0], p[b][1] - p[a][1]
        l = math.hypot(ux, uy)
        far, at = tol, -1
        for k in range(a + 1, b):
            dx, dy = p[k][0] - p[a][0], p[k][1] - p[a][1]
            d = abs(dx * uy - dy * ux) / l if l > 1e-6 else math.hypot(dx, dy)
            if d > far:
                far, at = d, k
        if at > 0:
            keep.add(at)
            todo += [(a, at), (at, b)]
    return sorted(keep)


def _inside(ring: Sequence[Pt], x, y):
    import numpy as np  # noqa: PLC0415

    r = np.asarray(ring)
    a, b = r, np.roll(r, -1, axis=0)
    c = np.zeros(len(x), bool)
    for (x0, y0), (x1, y1) in zip(a, b):
        if y0 != y1:
            c ^= ((y0 > y) != (y1 > y)) & (x < (x1 - x0) * (y - y0) / (y1 - y0) + x0)
    return c


def axis_of(ring: Sequence[Pt]) -> List[Tuple[Pt, Pt, float]]:
    """닫힌 면 → (한쪽 끝, 다른 끝, 너비) 막대들. 좌표는 m."""
    import numpy as np  # noqa: PLC0415
    from scipy.spatial import Delaunay, QhullError  # noqa: PLC0415

    ring = [p for p, q in zip(ring, ring[1:] + ring[:1]) if math.dist(p, q) > 0.05]
    if len(ring) < 3:
        return []
    ox, oy = ring[0]
    ring = [(x - ox, y - oy) for x, y in ring]
    per = sum(math.dist(a, b) for a, b in zip(ring, ring[1:] + ring[:1]))
    area = abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1]))) / 2
    if area < 2.0:
        return []
    s = max(0.0, per * per / 4 - 4 * area)
    wide = (per / 2 - math.sqrt(s)) / 2 or 1.0       # 같은 넓이 · 둘레를 갖는 네모의 짧은 변
    step = max(1.0, wide * 0.6, per / 1500)
    pts = []
    for a, b in zip(ring, ring[1:] + ring[:1]):
        n = max(1, math.ceil(math.dist(a, b) / step))
        pts += [(a[0] + (b[0] - a[0]) * q / n, a[1] + (b[1] - a[1]) * q / n) for q in range(n)]
    P = np.array(pts)
    try:
        T = Delaunay(P).simplices
    except QhullError:
        return []
    c = P[T].mean(axis=1)
    T = T[_inside(ring, c[:, 0], c[:, 1])]
    n = len(P)
    rim = {(k, (k + 1) % n) for k in range(n)} | {((k + 1) % n, k) for k in range(n)}
    arms: dict = {}        # 안쪽 변의 가운데 = 가운데 줄의 점. 키 → [(이웃 키, 너비)]
    at: dict = {}

    def link(a, b, w):
        arms.setdefault(a, []).append((b, w))
        arms.setdefault(b, []).append((a, w))

    seen: dict = {}
    for t in T.tolist():
        for u, v in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            if (u, v) not in rim:
                seen[(min(u, v), max(u, v))] = seen.get((min(u, v), max(u, v)), 0) + 1
    for ti, t in enumerate(T.tolist()):
        mids = []
        for u, v in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            k = (min(u, v), max(u, v))
            if seen.get(k) == 2:
                at[k] = ((P[u, 0] + P[v, 0]) / 2, (P[u, 1] + P[v, 1]) / 2)
                mids.append(k)
        if len(mids) == 2:
            shared = set(mids[0]) & set(mids[1])
            tip = P[shared.pop()]
            p, q = (P[i] for i in (set(t) - {k for k in set(mids[0]) & set(mids[1])}))
            base = math.dist(p, q)
            w = abs((q[0] - p[0]) * (tip[1] - p[1]) - (q[1] - p[1]) * (tip[0] - p[0])) / max(base, 1e-6)
            link(mids[0], mids[1], w)
        elif len(mids) == 3:
            at[("c", ti)] = tuple(P[t].mean(axis=0))
            for m in mids:
                link(("c", ti), m, math.dist(P[m[0]], P[m[1]]))
    bars: List[Tuple[Pt, Pt, float]] = []
    used = set()
    for s0 in sorted(arms, key=lambda k: (len(arms[k]) == 2, str(k))):       # 끝 · 갈림에서 시작, 고리는 아무 데서나
        for nb, w0 in arms[s0]:
            if (s0, nb) in used:
                continue
            chain, ws = [s0, nb], [w0]
            used |= {(s0, nb), (nb, s0)}
            while len(arms[chain[-1]]) == 2 and chain[-1] != s0:
                nx = [(b, w) for b, w in arms[chain[-1]] if (chain[-1], b) not in used]
                if not nx:
                    break
                used |= {(chain[-1], nx[0][0]), (nx[0][0], chain[-1])}
                chain.append(nx[0][0])
                ws.append(nx[0][1])
            p = [at[k] for k in chain]
            mid = sorted(ws)[len(ws) // 2]
            run = sum(math.dist(a, b) for a, b in zip(p, p[1:]))
            tip = [len(arms[chain[0]]) == 1, len(arms[chain[-1]]) == 1]
            if any(tip) and not all(tip) and run < 0.8 * max(mid, wide):
                continue                                                       # 모서리로 뻗은 짧은 가지
            if len(p) > 4:                                                     # 삼각형이 번갈아 놓여 생긴 톱니를 고름
                p = [p[0]] + [((a[0] + 2 * b[0] + c[0]) / 4, (a[1] + 2 * b[1] + c[1]) / 4) for a, b, c in zip(p, p[1:], p[2:])] + [p[-1]]
            keep = _thin(p, max(0.3, 0.12 * mid))
            for a, b in zip(keep, keep[1:]):
                w = sorted(ws[a:b])[(b - a) // 2]
                l = math.dist(p[a], p[b])
                if l < 0.3:
                    continue
                ux, uy = (p[b][0] - p[a][0]) / l, (p[b][1] - p[a][1]) / l
                ea = w * (0.3 if tip[0] and a == 0 else 0.15)                  # 끝은 면의 끝까지, 꺾이는 자리는 틈이 없게
                eb = w * (0.3 if tip[1] and b == len(p) - 1 else 0.15)
                bars.append(((p[a][0] - ux * ea + ox, p[a][1] - uy * ea + oy), (p[b][0] + ux * eb + ox, p[b][1] + uy * eb + oy), w))
    if not bars:                                                                # 둥글거나 아주 작은 면
        k = max(range(len(ring)), key=lambda i: math.dist(ring[i], ring[(i + 1) % len(ring)]))
        a, b = ring[k], ring[(k + 1) % len(ring)]
        l = math.dist(a, b)
        ux, uy = (b[0] - a[0]) / l, (b[1] - a[1]) / l
        us, vs = [x * ux + y * uy for x, y in ring], [y * ux - x * uy for x, y in ring]
        v = (min(vs) + max(vs)) / 2
        bars.append(((min(us) * ux - v * uy + ox, min(us) * uy + v * ux + oy), (max(us) * ux - v * uy + ox, max(us) * uy + v * ux + oy), max(vs) - min(vs)))
    return bars


def build(works: Sequence[tuple], ground: Callable[[float, float], float | None], ref_lat: float, road_under: Callable[[Pt, Pt, float], float] | None = None) -> List[Tuple[float, List[Tuple[float, float, float]]]]:
    """works = (종류, 떠 있음, 높이|None, 너비|None, 닫힌 면인가, [(lat, lon)]) → (굵기, [(lat, lon, 막대 가운데의 절대 고도)])."""
    ml, mo = 110574.0, 111320.0 * math.cos(math.radians(ref_lat))

    def sea(x: float, y: float) -> bool:
        z = ground(y / ml, x / mo)
        return z is None or z != z or z <= SEA_M      # 자료가 없는 곳은 먼바다

    out = []
    for kind, floating, height, width, closed, ll in works:
        p = [(lo * mo, la * ml) for la, lo in ll]
        if closed:
            bars = axis_of(p[:-1] if p[0] == p[-1] else p)
        else:
            w = width or WIDTH_M[kind]
            k = _thin(p, 0.3)
            bars = [(p[a], p[b], w) for a, b in zip(k, k[1:])]
        bars = [b for b in bars if MIN_W <= b[2] <= MAX_W and math.dist(b[0], b[1]) > 0.5
                and (b[2] <= LAND_W or sea((b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2))]
        if not bars:
            continue
        low = [z for z in (ground(y / ml, x / mo) for a, b, _ in bars for x, y in (a, ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), b)) if z is not None and z == z]
        if not low:
            continue
        water = max(0.0, sorted(low)[len(low) // 4])      # 호수 · 강은 그 수면
        if kind in ("breakwater", "groyne"):
            far = max(fetch_m((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, sea) for a, b, _ in bars[:: max(1, len(bars) // 3)]) if water <= SEA_M else 1000.0
            above = HIGH_TIDE_M + 0.6 * wave_height(far) if kind == "breakwater" else HIGH_TIDE_M
        else:
            above = DECK_M["floating" if floating else kind]
        top = water + (height if height and kind != "pier" else above)
        for a, b, w in bars:
            t = min(top, road_under(a, b, w)) if road_under else top       # 그 위로 길이 지나면 노면 밑까지만
            if t > water + 0.2:
                out.append((w, [(q[1] / ml, q[0] / mo, t - w / 2) for q in (a, b)]))
    return out


def self_test() -> None:
    # 너비 8 m 의 ㄱ 자 방파제: 막대가 덮는 넓이가 면과 비슷하고, 너비를 맞게 읽음
    ell = [(0, 0), (100, 0), (100, 60), (92, 60), (92, 8), (0, 8)]
    b = axis_of([(float(x), float(y)) for x, y in ell])
    area = sum(math.dist(p, q) * w for p, q, w in b)
    assert 0.85 < area / (100 * 8 + 52 * 8) < 1.35, area
    main = max(b, key=lambda v: math.dist(v[0], v[1]))
    assert abs(main[2] - 8) < 1.0 and math.dist(main[0], main[1]) > 70, main
    # 외해 쪽이 항구 안보다 높음
    def g(la, lo):
        return -1.0 if lo > 139.0 else 5.0
    hi = build([("breakwater", False, None, None, False, [(35.0, 139.01), (35.001, 139.01)])], g, 35.0)
    def pond(la, lo):
        return -1.0 if abs(la - 35.0) < 0.004 and abs(lo - 139.01) < 0.004 else 5.0
    lo = build([("breakwater", False, None, None, False, [(35.0, 139.01), (35.001, 139.01)])], pond, 35.0)
    th, tl = (v[0][1][0][2] + v[0][0] / 2 for v in (hi, lo))
    assert th > 4.0 and 1.0 < tl < 1.6, (th, tl)


if __name__ == "__main__":
    self_test()
    print("sea_works 자체 점검 통과")
