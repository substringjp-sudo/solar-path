"""
road_lanes.py — 갈라지고 합쳐지는 자리의 차로 맞춤. build-road-network-pmtiles.py 가 높이 풀이 앞뒤로 부릅니다.

지도는 차도 하나를 가운데 선 하나로 그리고, 갈라지는 길도 그 가운데 점에서 시작합니다. 그대로 폭을 주면 두 길이 겹치고 램프가 본선 옆구리에 꽂힙니다.
1. prepare: 비어 있는 차로 수를 앞뒤 길에서 채우고(들어온 차로 = 나간 차로), 이음매를 지나는 굽이까지 둥글게 다듬습니다.
2. align: 가지를 제 차로 자리로 옮깁니다. 가지 사이 거리가 두 반폭의 합보다 좁은 동안만 모자란 만큼 벌리므로, 갈라질 때까지 맞닿아 갑니다.
   옆으로 붙는 램프는 바깥 차로에 나란히 닿은 뒤 본선을 따라 점점 좁혀 들어갑니다(가속 · 감속 차로).
"""
from __future__ import annotations

import bisect
import math
from collections import defaultdict
from typing import Dict, List, Sequence, Tuple

BRIDGE, TUNNEL, RAMP, ONEWAY, REV, BAKED = 1, 2, 4, 16, 32, 128
MAJOR = 4            # tertiary 까지
LANE_M = 3.25
AUX_M = 70.0         # 가속 · 감속 차로가 본선으로 좁혀지는 길이
REACH_M = 320.0      # 가지를 따라가며 자리를 맞추는 거리
STEP_M = 8.0
SPLIT_DOT = -0.9     # 두 길이 이보다 나란히 갈라질 때만 차로를 나눠 가짐


def width_of(lanes: int) -> float:
    return lanes * LANE_M + 1.0 if lanes >= 2 else 6.0   # 한 차로 길은 갓길까지


def _key(p) -> Tuple[int, int]:
    return round(p[0] * 1e7), round(p[1] * 1e7)


def _dir(pts, start: bool, ml: float, mo: float, reach: float = 15.0) -> Tuple[float, float]:
    """끝점에서 길 안쪽으로 reach m 의 방향(동, 북)."""
    q = pts if start else pts[::-1]
    run = 0.0
    for k in range(1, len(q)):
        run += math.hypot((q[k][1] - q[k - 1][1]) * mo, (q[k][0] - q[k - 1][0]) * ml)
        if run >= reach or k == len(q) - 1:
            x, y = (q[k][1] - q[0][1]) * mo, (q[k][0] - q[0][0]) * ml
            l = math.hypot(x, y) or 1.0
            return x / l, y / l
    return 1.0, 0.0


def prepare(raw: Sequence[tuple], ref_lat: float) -> List[tuple]:
    ml, mo = 110574.0, 111320.0 * math.cos(math.radians(ref_lat))
    # 다른 길의 끝점이 지나는 자리에서 나눔. 거꾸로 적힌 일방통행은 진행 방향으로 돌림.
    ends = {_key(p) for it in raw if not it[2] & TUNNEL for p in (it[5][0], it[5][-1])}
    E: List[list] = []
    for it in raw:
        w, c, f, n, ly, pts = it[:6]
        bs = it[6] if len(it) > 6 else 0
        if f & REV:
            pts, f = list(pts)[::-1], (f & ~REV) | ONEWAY
        cut = [0] + [k for k in range(1, len(pts) - 1) if not f & TUNNEL and _key(pts[k]) in ends] + [len(pts) - 1]
        for a, b in zip(cut, cut[1:]):
            E.append([w, c, f, n, ly, list(pts[a:b + 1]), bs])
    inn, out, deg = defaultdict(list), defaultdict(list), defaultdict(list)
    for i, e in enumerate(E):
        for s in (True, False):
            deg[_key(e[5][0 if s else -1])].append((i, s))
        if e[1] <= MAJOR and e[2] & ONEWAY and not e[2] & TUNNEL:
            out[_key(e[5][0])].append(i)
            inn[_key(e[5][-1])].append(i)

    # 1) 차로 수: 들어온 만큼 나감
    known = {i: e[3] for i, e in enumerate(E) if e[3] > 0}
    had = len(known)
    forks = []
    for k in set(inn) & set(out):
        a, b = inn[k], out[k]
        if len(a) + len(b) > 3:
            continue
        one, many = (a, b) if len(a) == 1 else (b, a)
        at_end = one is a
        d0 = _dir(E[one[0]][5], not at_end, ml, mo)
        if any(d0[0] * d[0] + d0[1] * d[1] > -0.6 for d in (_dir(E[m][5], at_end, ml, mo) for m in many)):
            continue
        flat = len(many) == 1 or all(d0[0] * d[0] + d0[1] * d[1] < SPLIT_DOT for d in (_dir(E[m][5], at_end, ml, mo, 40.0) for m in many))
        forks.append((one[0], many, flat))
    # 이음매를 지나 이어지는 램프의 전체 길이
    link = {}
    for t, br, _ in forks:
        if len(br) == 1 and E[t][2] & RAMP and E[br[0]][2] & RAMP:
            link.setdefault(t, []).append(br[0])
            link.setdefault(br[0], []).append(t)

    def run_of(i: int) -> float:
        seen, todo = {i}, [i]
        while todo:
            for j in link.get(todo.pop(), ()):
                if j not in seen:
                    seen.add(j)
                    todo.append(j)
        return sum(_len(E[j][5], ml, mo) for j in seen)

    guess = False   # 셈으로 정해지는 것부터 끝까지 채운 뒤에야 짐작(램프 = 한 차로)을 씀
    for _ in range(400):
        new = {}
        for t, br, flat in forks:
            if len(br) == 1:
                b = br[0]
                if E[t][2] & RAMP != E[b][2] & RAMP and E[t][1] != E[b][1]:
                    continue
                if t in known and b not in known:
                    new.setdefault(b, known[t])
                elif b in known and t not in known:
                    new.setdefault(t, known[b])
                continue
            p, q = br
            miss = [x for x in (t, p, q) if x not in known]
            if not miss:
                continue
            if len(miss) == 1:
                x = miss[0]
                if x == t:
                    new.setdefault(t, known[p] + known[q] if min(known[p], known[q]) > 1 or not (E[p][2] | E[q][2]) & RAMP else max(known[p], known[q]))
                else:
                    v = max(1, known[t] - known[q if x == p else p])
                    if flat or v <= 2:
                        new.setdefault(x, v)
                    elif guess:   # 교차로로 들어가는 옆길: 차로가 그 자리에서 늘어난 것
                        new.setdefault(x, 1)
            elif guess and bool(E[p][2] & RAMP) != bool(E[q][2] & RAMP):
                r, m = (p, q) if E[p][2] & RAMP else (q, p)
                # 시내 큰길 옆을 길게 따라가는 길은 두 차로로 봄
                n = 2 if flat and 2 <= E[r][1] <= 3 and not E[r][2] & BRIDGE and run_of(r) > 120.0 else 1
                if t in known and known[t] <= 4:
                    new.setdefault(m, known[t] - n + 1)
                    new.setdefault(r, n)
                elif m in known:
                    new.setdefault(t, known[m] + n - 1)
                    new.setdefault(r, n)
        new = {i: max(1, min(8, n)) for i, n in new.items() if i not in known}
        if not new:
            if guess:
                break
            guess = True
            continue
        guess = False
        known.update(new)
    for i, n in known.items():
        if E[i][3] == 0:
            E[i][3], E[i][0] = n, width_of(n)

    # 2) 굽이: 이음매(둘만 만나는 끝)를 지나는 모서리까지 한 곡선으로
    for k, arms in deg.items():
        if len(arms) != 2 or arms[0][0] == arms[1][0]:
            continue
        (i, si), (j, sj) = arms
        if E[i][1] > MAJOR or E[j][1] > MAJOR or (E[i][2] | E[j][2]) & TUNNEL:
            continue
        P, Q = E[i][5], E[j][5]
        p0, b, q0 = P[1 if si else -2], P[0 if si else -1], Q[1 if sj else -2]
        arc = _corner(p0, b, q0, ml, mo, 0.3 if len(P) > 2 else 0.2, 0.3 if len(Q) > 2 else 0.2)
        if not arc:
            continue
        m = len(arc) // 2
        mid = arc[m]
        far = [q for q in arc if math.hypot((q[1] - mid[1]) * mo, (q[0] - mid[0]) * ml) > 4.0]
        a1, a2 = [q for q in arc[:m] if q in far] + [mid], [mid] + [q for q in arc[m + 1:] if q in far]
        E[i][5] = a1[::-1] + P[1:] if si else P[:-1] + a1
        E[j][5] = a2 + Q[1:] if sj else Q[:-1] + a2[::-1]
    for e in E:
        if e[1] > MAJOR or e[2] & TUNNEL or len(e[5]) < 3:
            continue
        p, o = e[5], [e[5][0]]
        for k in range(1, len(p) - 1):
            o += _corner(p[k - 1], p[k], p[k + 1], ml, mo, 0.45, 0.45) or [p[k]]
        near = lambda q, r: math.hypot((q[1] - r[1]) * mo, (q[0] - r[0]) * ml) < 4.0
        e[5] = [p[0]] + [q for q in o[1:] if not near(q, p[0]) and not near(q, p[-1])] + [p[-1]]
    print(f"[lanes] 차로 수: 적힌 마디 {had:,} → 채운 뒤 {len(known):,} / 큰길 일방 {sum(len(v) for v in out.values()):,}")
    return [tuple(e) for e in E]


def _corner(a, b, c, ml: float, mo: float, fa: float, fc: float):
    """모서리 b 를 접선이 이어지는 곡선으로. 거의 곧으면 None."""
    ax, ay, cx, cy = (b[1] - a[1]) * mo, (b[0] - a[0]) * ml, (c[1] - b[1]) * mo, (c[0] - b[0]) * ml
    la, lc = math.hypot(ax, ay), math.hypot(cx, cy)
    if la < 1.0 or lc < 1.0:
        return None
    dot = (ax * cx + ay * cy) / (la * lc)
    if dot > 0.9994 or dot < 0.3:
        return None
    cut = min(fa * la, fc * lc, 45.0)
    p = (b[0] - ay / la * cut / ml, b[1] - ax / la * cut / mo)
    q = (b[0] + cy / lc * cut / ml, b[1] + cx / lc * cut / mo)
    m = 2 * max(1, min(4, math.ceil(math.degrees(math.acos(max(-1.0, min(1.0, dot)))) / 7)))
    out = []
    for i in range(m + 1):
        t = i / m
        u = 1 - t
        out.append((u * u * p[0] + 2 * u * t * b[0] + t * t * q[0], u * u * p[1] + 2 * u * t * b[1] + t * t * q[1], *b[2:]))
    return out


class _Line:
    """평면 위 꺾은선(동, 북 m). 옆 거리는 진행 방향 오른쪽이 +."""

    def __init__(self, xy):
        self.p = [xy[0]]
        self.s = [0.0]
        for q in xy[1:]:
            d = math.dist(self.p[-1], q)
            if d > 0.01:
                self.p.append(q)
                self.s.append(self.s[-1] + d)
        self.len = self.s[-1]

    def at(self, s: float):
        k = max(1, min(len(self.p) - 1, bisect.bisect_left(self.s, s)))
        a, b, l = self.p[k - 1], self.p[k], self.s[k] - self.s[k - 1]
        f = (s - self.s[k - 1]) / l
        return a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, (b[0] - a[0]) / l, (b[1] - a[1]) / l

    def side(self, q) -> float:
        best, sg = 1e18, 0.0
        for a, b in zip(self.p, self.p[1:]):
            ex, ey = b[0] - a[0], b[1] - a[1]
            t = max(0.0, min(1.0, ((q[0] - a[0]) * ex + (q[1] - a[1]) * ey) / (ex * ex + ey * ey)))
            dx, dy = q[0] - a[0] - ex * t, q[1] - a[1] - ey * t
            d = dx * dx + dy * dy
            if d < best:
                best, sg = d, dx * ey - dy * ex
        return math.copysign(math.sqrt(best), sg)


def align(edges: list, ref_lat: float) -> None:
    """높이까지 풀린 엣지의 평면 자리를 옮깁니다(제자리에서 고침)."""
    ml, mo = 110574.0, 111320.0 * math.cos(math.radians(ref_lat))
    use = [i for i, e in enumerate(edges) if e.cls_id <= MAJOR and e.flags & ONEWAY and not e.flags & TUNNEL and e.layer >= 0 and len(e.pts) > 1]
    inn, out, arms = defaultdict(list), defaultdict(list), defaultdict(list)
    for i in use:
        out[edges[i].u_node].append(i)
        inn[edges[i].v_node].append(i)
    for i, e in enumerate(edges):
        arms[e.u_node].append((i, True))
        arms[e.v_node].append((i, False))

    def follow(i: int, fwd: bool, reach: float) -> List[int]:
        """i 에서 같은 길로 이어지는 엣지들(달리는 쪽 또는 거스르는 쪽)."""
        path, run, seen = [i], 0.0, {i}
        while True:
            e = edges[path[-1]]
            run += _len(e.pts, ml, mo)
            n = e.v_node if fwd else e.u_node
            nxt, back = (out[n], inn[n]) if fwd else (inn[n], out[n])
            if run >= reach or len(nxt) != 1 or len(back) != 1 or nxt[0] in seen:
                return path
            path.append(nxt[0])
            seen.add(nxt[0])

    def xy(i: int, fwd: bool):
        q = [((p[1] - lon0) * mo, (p[0] - lat0) * ml) for p in edges[i].pts]
        return q if fwd else q[::-1]

    jobs = []
    for n in set(inn) & set(out):
        a, b = inn[n], out[n]
        if (len(a), len(b)) not in ((1, 2), (2, 1)):
            continue
        fork = len(a) == 1
        t, br = (a[0], b) if fork else (b[0], a)
        d0 = _dir(edges[t].pts, not fork, ml, mo)
        if any(d0[0] * d[0] + d0[1] * d[1] > -0.6 for d in (_dir(edges[x].pts, fork, ml, mo) for x in br)):
            continue
        jobs.append((n, fork, t, br))

    def spread(n: int) -> float:
        q = [edges[i].pts[0 if st else -1] for i, st in arms[n] if not edges[i].flags & TUNNEL]
        return max((math.hypot((p[1] - q[0][1]) * mo, (p[0] - q[0][0]) * ml) for p in q), default=0.0)

    before = {n: spread(n) for n in arms if len(arms[n]) > 1}
    move: Dict[Tuple[int, int], List[float]] = {}
    dense = set()

    def densify(i: int) -> None:
        if i not in dense:
            dense.add(i)
            _densify(edges[i], ml, mo)

    plans, split_n, side_n = [], 0, 0
    for n, fork, t, br in jobs:
        for x in (t, *br):
            for y in follow(x, fork, REACH_M) if x != t else follow(t, fork is False, REACH_M):
                densify(y)
    for n, fork, t, br in jobs:
        lat0, lon0 = edges[t].pts[-1 if fork else 0][:2]
        paths = [follow(x, fork, REACH_M) for x in br]
        lines = [_Line([p for x in q for p in xy(x, fork)]) for q in paths]
        far = min(80.0, lines[0].len, lines[1].len)
        # 가지를 노드에서 멀어지는 쪽으로 볼 때 오른쪽(+)에 있는 것
        s01 = lines[0].side(lines[1].at(far)[:2])
        if abs(s01) < 0.5:
            continue
        L, R = (0, 1) if s01 > 0 else (1, 0)
        H = [edges[x].width_m * 0.5 for x in br]
        td = _dir(edges[t].pts, not fork, ml, mo, 12.0)
        td = (-td[0], -td[1])   # 노드에서 가지 쪽으로 이어 간 본선 방향
        lanes, tl = [edges[x].lanes or max(1, round((edges[x].width_m - 1) / LANE_M)) for x in br], edges[t].lanes or max(1, round((edges[t].width_m - 1) / LANE_M))
        big = 0 if (lanes[0], H[0]) > (lanes[1], H[1]) else 1
        side = tl - lanes[big] <= 1 and lanes[1 - big] <= 2 and lanes[big] > lanes[1 - big]
        if not side and any(td[0] * d[0] + td[1] * d[1] < -SPLIT_DOT for d in (_dir(edges[x].pts, fork, ml, mo, 40.0) for x in br)):
            continue
        need = H[0] + H[1]
        HT = edges[t].width_m * 0.5
        for b in (0, 1):
            if side and b == big:
                continue
            sg = 1.0 if b == R else -1.0
            off = need if side else HT - H[b]
            run, k0 = 0.0, None
            for ei in paths[b]:
                pts = xy(ei, fork)
                m = len(pts)
                for k, p in enumerate(pts):
                    if k0 is not None:
                        run += math.dist(k0, p)
                    k0 = p
                    gap = max(0.0, sg * lines[1 - b].side(p)) if run > 0.5 else 0.0
                    w = max(0.0, 1.0 - gap / need) * min(1.0, max(0.0, (REACH_M - run) / 60.0))
                    if w <= 0:
                        continue
                    _, _, tx, ty = lines[b].at(min(max(run, 0.3), lines[b].len))
                    f = min(1.0, run / 40.0)
                    tx, ty = td[0] + (tx - td[0]) * f, td[1] + (ty - td[1]) * f
                    l = math.hypot(tx, ty) or 1.0
                    tx, ty = tx / l, ty / l
                    plans.append((ei, k if fork else m - 1 - k, sg * off * w * ty, -sg * off * w * tx))
        split_n, side_n = split_n + (not side), side_n + side
        if side:
            _merge_lane(edges, br[1 - big], follow(t, not fork, AUX_M + 20.0), fork, 1.0 if 1 - big == R else -1.0, need, HT - H[1 - big], ml, mo, plans)
    for ei, k, dx, dy in plans:
        v = move.setdefault((ei, k), [0.0, 0.0])
        v[0] += dx
        v[1] += dy
    # 갈림이 아닌 이음매: 만나는 길의 끝을 모두 가장 많이 옮긴 자리로 맞춤(모자란 만큼을 30 m 에 걸쳐 풂)
    forkn = {j[0] for j in jobs}
    last = lambda i, st: 0 if st else len(edges[i].pts) - 1
    nodes = {n for i in {ei for ei, _ in move} for n in (edges[i].u_node, edges[i].v_node)} - forkn
    fix = []
    for n in nodes:
        own = [move.get((i, last(i, st)), [0.0, 0.0]) for i, st in arms[n]]
        goal = max(own, key=lambda v: v[0] ** 2 + v[1] ** 2)
        for (i, st), v in zip(arms[n], own):
            if math.dist(v, goal) > 0.02:
                fix.append((i, st, goal[0] - v[0], goal[1] - v[1]))
    for i in {f[0] for f in fix} - dense:
        for k0 in (0, len(edges[i].pts) - 1):   # 점이 늘어나므로 끝점에 적힌 옮김도 옮겨 적음
            assert (i, k0) not in move
        densify(i)
    for i, st, dx, dy in fix:
        q, run = edges[i].pts, 0.0
        L = min(30.0, 0.95 * _len(q, ml, mo)) or 1.0
        idx = range(len(q)) if st else range(len(q) - 1, -1, -1)
        prev = None
        for m in idx:
            if prev is not None:
                run += math.hypot((q[m][1] - q[prev][1]) * mo, (q[m][0] - q[prev][0]) * ml)
            prev = m
            w = 1.0 - run / L
            if w <= 0:
                break
            v = move.setdefault((i, m), [0.0, 0.0])
            v[0] += dx * w
            v[1] += dy * w
    ext = _EXT
    for (i, k), v in move.items():
        p = edges[i].pts[k]
        edges[i].pts[k] = (p[0] + v[1] / ml, p[1] + v[0] / mo, *p[2:])
    for i, start, pts, lifts in ext:
        e = edges[i]
        e.pts = pts[::-1] + e.pts if start else e.pts + pts
        if e.lifts is not None:
            e.lifts = lifts[::-1] + e.lifts if start else e.lifts + lifts
        if e.banks_deg is not None:
            z = [0.0] * len(pts)
            e.banks_deg = z + e.banks_deg if start else e.banks_deg + z
    ext.clear()
    for i in dense:
        if not edges[i].flags & BAKED:
            _thin(edges[i], ml, mo)
    # 점검: 갈림이 아닌 이음매는 옮긴 뒤에도 맞닿아 있어야 함
    shifted = {j[0] for j in jobs}
    apart = sorted(((spread(n) - d, n) for n, d in before.items() if n not in shifted and spread(n) > d + 0.3), reverse=True)
    print(f"[lanes] 옮긴 뒤 벌어진 이음매: {len(apart):,}{f' (최대 {apart[0][0]:.1f} m)' if apart else ''}")
    print(f"[lanes] 자리 맞춤: 나뉘는 갈림 {split_n:,}, 옆으로 붙는 램프 {side_n:,}, 옮긴 점 {len(move):,}")


_EXT: list = []


def _merge_lane(edges, ramp: int, trunk: List[int], fork: bool, sg: float, off0: float, off1: float, ml: float, mo: float, plans) -> None:
    """램프를 본선 옆 차로로 AUX_M 만큼 더 이어 붙임(점점 본선 안으로)."""
    r = edges[ramp]
    pts, lifts, run, prev = [], [], 0.0, None
    # fork 면 갈라지기 앞(거슬러), 합류면 뒤(달리는 쪽)
    for ei in trunk:
        e = edges[ei]
        if (e.flags ^ r.flags) & BAKED:
            break
        q = list(range(len(e.pts)))
        if fork:
            q.reverse()
        for a, k in enumerate(q):
            p = e.pts[k]
            if prev is not None:
                run += math.hypot((p[1] - prev[1]) * mo, (p[0] - prev[0]) * ml)
            prev = p
            if a == 0 and ei == trunk[0]:
                continue
            if a == 0:
                continue
            o = e.pts[q[a - 1]]
            tx, ty = (p[1] - o[1]) * mo, (p[0] - o[0]) * ml
            l = math.hypot(tx, ty)
            if l < 0.05:
                continue
            f = min(1.0, run / AUX_M)
            f = f * f * (3 - 2 * f)
            d = sg * (off0 + (off1 - off0) * f)
            # sg 는 노드에서 가지 쪽으로 볼 때의 오른쪽 — 본선으로는 등지고 가므로 뒤집힘
            pts.append((p[0] + d * tx / l / ml, p[1] - d * ty / l / mo, *p[2:]))
            lifts.append(e.lifts[k] if e.lifts else 0.0)
            if run >= AUX_M:
                break
        if run >= AUX_M:
            break
    if pts:
        _EXT.append((ramp, fork, pts, lifts))


def _len(pts, ml: float, mo: float) -> float:
    return sum(math.hypot((b[1] - a[1]) * mo, (b[0] - a[0]) * ml) for a, b in zip(pts, pts[1:]))


def _densify(e, ml: float, mo: float) -> None:
    pts, li, ba = [e.pts[0]], [e.lifts[0]] if e.lifts else None, [e.banks_deg[0]] if e.banks_deg else None
    for k in range(1, len(e.pts)):
        a, b = e.pts[k - 1], e.pts[k]
        m = max(1, math.ceil(math.hypot((b[1] - a[1]) * mo, (b[0] - a[0]) * ml) / STEP_M - 0.2))
        for i in range(1, m + 1):
            f = i / m
            z = a[2] + (b[2] - a[2]) * f if a[2] is not None and b[2] is not None else b[2]
            pts.append((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, z))
            if li is not None:
                li.append(e.lifts[k - 1] + (e.lifts[k] - e.lifts[k - 1]) * f)
            if ba is not None:
                ba.append(e.banks_deg[k - 1] + (e.banks_deg[k] - e.banks_deg[k - 1]) * f)
    e.pts, e.lifts, e.banks_deg = pts, li, ba


def _thin(e, ml: float, mo: float, tol: float = 0.06, tol_z: float = 0.08) -> None:
    """촘촘히 나눴던 땅 도로에서 직선 위의 점을 다시 뺌."""
    q = [((p[1] - e.pts[0][1]) * mo, (p[0] - e.pts[0][0]) * ml, p[2] or 0.0) for p in e.pts]
    keep, todo = {0, len(q) - 1}, [(0, len(q) - 1)]
    while todo:
        a, b = todo.pop()
        if b - a < 2:
            continue
        ex, ey = q[b][0] - q[a][0], q[b][1] - q[a][1]
        l2 = ex * ex + ey * ey or 1e-9
        worst, at = 1.0, -1
        for k in range(a + 1, b):
            t = max(0.0, min(1.0, ((q[k][0] - q[a][0]) * ex + (q[k][1] - q[a][1]) * ey) / l2))
            d = max(math.hypot(q[k][0] - q[a][0] - ex * t, q[k][1] - q[a][1] - ey * t) / tol, abs(q[k][2] - q[a][2] - (q[b][2] - q[a][2]) * t) / tol_z)
            if d > worst:
                worst, at = d, k
        if at > 0:
            keep.add(at)
            todo += [(a, at), (at, b)]
    ix = sorted(keep)
    e.pts = [e.pts[k] for k in ix]
    if e.lifts:
        e.lifts = [e.lifts[k] for k in ix]
    if e.banks_deg:
        e.banks_deg = [e.banks_deg[k] for k in ix]
