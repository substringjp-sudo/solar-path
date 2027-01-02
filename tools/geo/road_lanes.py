"""
road_lanes.py — 갈라지고 합쳐지는 자리의 차로 맞춤. build-road-network-pmtiles.py 가 높이 풀이 앞뒤로 부릅니다.

지도는 차도 하나를 가운데 선 하나로 그리고, 갈라지는 길도 그 가운데 점에서 시작합니다. 그대로 폭을 주면 두 길이 겹치고 램프가 본선 옆구리에 꽂힙니다.
1. prepare: 비어 있는 차로 수를 앞뒤 길에서 채우고(들어온 차로 = 나간 차로), 이음매를 지나는 굽이까지 둥글게 다듬습니다.
2. align: 가지를 제 차로 자리로 옮깁니다. 가지 사이 거리가 두 반폭의 합보다 좁은 동안만 모자란 만큼 벌리므로, 갈라질 때까지 맞닿아 갑니다.
   옆으로 붙는 램프는 바깥 차로에 나란히 닿은 뒤 본선을 따라 점점 좁혀 들어갑니다(가속 · 감속 차로).
"""
from __future__ import annotations

import bisect
import dataclasses
import math
from collections import defaultdict
from typing import Dict, List, Sequence, Tuple

BRIDGE, TUNNEL, RAMP, ONEWAY, REV, BAKED = 1, 2, 4, 16, 32, 128
MAJOR = 4            # tertiary 까지
LANE_M = 3.25
AUX_M = 70.0         # 가속 · 감속 차로가 본선으로 좁혀지는 길이
REACH_M = 320.0      # 가지를 따라가며 자리를 맞추는 거리
STEP_M = 8.0
CLASS_W = (24.0, 20.0, 16.0, 12.0, 10.0, 7.0, 5.0)   # 종류별 가장 넓은 기본 폭(차로 수 자료가 없는 지역)
WEAVE_M = 250.0       # 합류와 다음 분기가 이보다 가까우면 옆 차로를 끝까지 이음
DRIVE_SIDE = 1        # 오른쪽 통행 1, 왼쪽 통행 -1. 굽기 때 set_drive_side 가 회전교차로가 도는 방향으로 정함
Arm = Tuple[int, bool]
SPLIT_DOT = -0.9     # 두 길이 이보다 나란히 갈라질 때만 차로를 나눠 가짐


def width_of(lanes: int) -> float:
    return lanes * LANE_M + 1.0 if lanes >= 2 else 6.0   # 한 차로 길은 갓길까지


def set_drive_side(ccw: int, cw: int) -> int:
    """회전교차로는 오른쪽 통행이면 반시계, 왼쪽 통행이면 시계로 돕니다. 표가 모자라거나 엇갈리면 그대로 둡니다."""
    global DRIVE_SIDE
    n = ccw + cw
    if n >= 5 and max(ccw, cw) >= 0.7 * n:
        DRIVE_SIDE = 1 if ccw > cw else -1
        why = "회전교차로"
    else:
        why = "표가 모자라 기본값 — 확인 필요"
    print(f"[lanes] 통행 방향: {'오른쪽' if DRIVE_SIDE > 0 else '왼쪽'} (반시계 {ccw:,} · 시계 {cw:,}, {why})")
    return DRIVE_SIDE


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
    road_ends = {_key(p) for it in raw if it[1] < 7 and not it[2] & TUNNEL for p in (it[5][0], it[5][-1])}
    # 램프가 다른 길과 가운데 점에서 만나는 평면 교차도 나눔(차로를 다듬으면 점이 조금 옮겨져 만나는 점인 줄 모르게 되므로)
    mid: Dict[tuple, List[bool]] = defaultdict(list)
    for it in raw:
        if it[1] < 7 and not it[2] & TUNNEL:
            for k in {_key(p) for p in it[5][1:-1]}:
                mid[k].append(bool(it[2] & RAMP))
    road_ends |= {k for k, v in mid.items() if len(v) > 1 and any(v)}
    rail_ends = {_key(p) for it in raw if it[1] >= 7 and not it[2] & TUNNEL for p in (it[5][0], it[5][-1])}
    E: List[list] = []
    for it in raw:
        w, c, f, n, ly, pts = it[:6]
        bs = tuple(it[6:]) or (0,)
        if f & REV:
            pts, f = list(pts)[::-1], (f & ~REV) | ONEWAY
        ends = rail_ends if c >= 7 else road_ends
        cut = [0] + [k for k in range(1, len(pts) - 1) if not f & TUNNEL and _key(pts[k]) in ends] + [len(pts) - 1]
        for a, b in zip(cut, cut[1:]):
            E.append([w, c, f, n, ly, list(pts[a:b + 1]), *bs])
    inn, out, deg = defaultdict(list), defaultdict(list), defaultdict(list)
    for i, e in enumerate(E):
        for s in (True, False):
            deg[_key(e[5][0 if s else -1])].append((i, s))
        if e[1] <= MAJOR and e[2] & ONEWAY and not e[2] & TUNNEL:
            out[_key(e[5][0])].append(i)
            inn[_key(e[5][-1])].append(i)

    _halve_both_ways(E, ml, mo)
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

    _fill_widths(E, deg, ml, mo)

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
        turn = bool(e[2] & (RAMP | ONEWAY)) and e[1] < 7      # 유턴 · 연결로 · 일방통행은 직각 모서리도 둥글게
        if (e[1] > MAJOR and not turn) or e[2] & TUNNEL or len(e[5]) < 3:
            continue
        p, o = e[5], [e[5][0]]
        for k in range(1, len(p) - 1):
            o += _corner(p[k - 1], p[k], p[k + 1], ml, mo, 0.45, 0.45, -0.7 if turn else 0.3) or [p[k]]
        near = lambda q, r: math.hypot((q[1] - r[1]) * mo, (q[0] - r[0]) * ml) < 4.0
        e[5] = [p[0]] + [q for q in o[1:] if not near(q, p[0]) and not near(q, p[-1])] + [p[-1]]
    print(f"[lanes] 차로 수: 적힌 마디 {had:,} → 채운 뒤 {len(known):,} / 큰길 일방 {sum(len(v) for v in out.values()):,}")
    return [tuple(e) for e in E]


def _gap_to_twin(E, ml: float, mo: float, want) -> Dict[int, Tuple[float, int]]:
    """want 인 일방 길마다 마주 보고 나란히 가는 길까지의 거리(중앙값)와 그 길."""
    C, grid = 30.0, defaultdict(list)
    for j, e in enumerate(E):
        if e[1] <= MAJOR and e[2] & ONEWAY and not e[2] & RAMP:
            for a, b in zip(e[5], e[5][1:]):
                s = (j, a[1] * mo, a[0] * ml, b[1] * mo, b[0] * ml)
                for cx in range(int(min(s[1], s[3]) // C) - 1, int(max(s[1], s[3]) // C) + 2):
                    for cy in range(int(min(s[2], s[4]) // C) - 1, int(max(s[2], s[4]) // C) + 2):
                        grid[cx, cy].append(s)
    out = {}
    for i, e in enumerate(E):
        if not want(e):
            continue
        ln = _Line([(p[1] * mo, p[0] * ml) for p in e[5]])
        if len(ln.p) < 2:
            continue
        m, got = max(1, min(40, round(ln.len / 15.0))), []
        for z in range(m):
            x, y, tx, ty = ln.at((z + 0.5) * ln.len / m)
            near = (1e9, -1)
            for j, x0, y0, x1, y1 in grid.get((int(x // C), int(y // C)), ()):
                ex, ey = x1 - x0, y1 - y0
                l = math.hypot(ex, ey)
                if j == i or E[j][1] != e[1] or E[j][4] != e[4] or l < 1.0 or ex * tx + ey * ty > -0.97 * l:
                    continue
                if 0 <= ((x - x0) * ex + (y - y0) * ey) / (l * l) <= 1:
                    near = min(near, (abs((x - x0) * ey - (y - y0) * ex) / l, j))
            if near[1] >= 0:
                got.append(near)
        if len(got) * 2 >= m:
            got.sort()
            out[i] = got[len(got) // 2]
    return out


def _halve_both_ways(E: List[list], ml: float, mo: float) -> None:
    """마주 보는 두 길에 같은 차로 수가 적혔는데 그 폭이 둘 사이에 도저히 안 들어가면, 두 방향을 합친 수로 봄."""
    twin = _gap_to_twin(E, ml, mo, lambda e: e[1] <= MAJOR and e[2] & ONEWAY and not e[2] & RAMP and e[3] >= 4)
    hit = [i for i, (d, j) in twin.items() if abs(E[j][3] - E[i][3]) <= 1 and d < 0.6 * width_of(E[i][3])]
    for i in hit:
        E[i][3] = (E[i][3] + 1) // 2
        E[i][0] = width_of(E[i][3])
    print(f"[lanes] 두 방향을 합쳐 적은 차로 수를 나눈 마디 {len(hit):,}")


def _fill_widths(E: List[list], deg, ml: float, mo: float) -> None:
    """폭을 모르는 길(폭 0)을 이웃과 자료에서 채움.
    1) 이어지는 같은 길의 폭  2) 이 지역에서 차로 수가 적힌 같은 종류 길의 중앙값  3) 나란한 길과의 간격을 넘지 않게."""
    unknown = {i for i, e in enumerate(E) if e[0] <= 0}
    same = lambda a, b: a[1] == b[1] and (a[2] ^ b[2]) & (RAMP | ONEWAY) == 0
    todo, linked = list(unknown), 0
    while todo:
        nxt = []
        for i in todo:
            got = []
            for s in (True, False):
                d0 = _dir(E[i][5], s, ml, mo)
                for j, t in deg[_key(E[i][5][0 if s else -1])]:
                    if j != i and E[j][0] > 0 and E[j][3] > 0 and same(E[i], E[j]):
                        d = _dir(E[j][5], t, ml, mo)
                        if d[0] * d0[0] + d[1] * d0[1] < -0.94:
                            got.append((E[j][0], E[j][3]))
            if got:
                nxt.append((i, min(got)))
        for i, (w, n) in nxt:
            E[i][0], E[i][3] = w, n
        linked += len(nxt)
        done = {i for i, _ in nxt}
        todo = [i for i in todo if i not in done] if nxt else []
    tagged = defaultdict(list)
    for e in E:
        if e[3] > 0 and e[0] > 0 and e[1] < 7 and not e[2] & RAMP:
            tagged[e[1], bool(e[2] & ONEWAY)].append((e[0], _len(e[5], ml, mo)))
    usual = {}
    for k, v in tagged.items():
        if len(v) >= 30:      # 길이로 단 중앙값
            v.sort()
            half, run = sum(l for _, l in v) / 2, 0.0
            for w, l in v:
                run += l
                if run >= half:
                    usual[k] = w
                    break
    rest = {i for i in unknown if E[i][0] <= 0}
    for i in rest:
        e = E[i]
        e[0] = min(CLASS_W[e[1]], usual.get((e[1], bool(e[2] & ONEWAY)), CLASS_W[e[1]]))
    # 나란한 길과의 간격
    C, grid = 30.0, defaultdict(list)
    kind = lambda e: (bool(e[2] & TUNNEL), e[4])
    for j, e in enumerate(E):
        if e[1] >= 7 or e[2] & RAMP:
            continue
        for a, b in zip(e[5], e[5][1:]):
            x0, y0, x1, y1 = a[1] * mo, a[0] * ml, b[1] * mo, b[0] * ml
            for cx in range(int(min(x0, x1) // C) - 1, int(max(x0, x1) // C) + 2):
                for cy in range(int(min(y0, y1) // C) - 1, int(max(y0, y1) // C) + 2):
                    grid[cx, cy].append((j, x0, y0, x1, y1))
    was = {i: E[i][0] for i in rest}
    new = {}
    for i in rest:
        e = E[i]
        if e[2] & RAMP:
            continue
        L, caps, n = _len(e[5], ml, mo), [], 0
        ln = _Line([(p[1] * mo, p[0] * ml) for p in e[5]])
        if len(ln.p) < 2:
            continue
        m = max(1, min(40, round(L / 15.0)))
        for z in range(m):
            x, y, tx, ty = ln.at((z + 0.5) * ln.len / m)
            near = None
            for j, x0, y0, x1, y1 in grid.get((int(x // C), int(y // C)), ()):
                if j == i or kind(E[j]) != kind(e):
                    continue
                ex, ey = x1 - x0, y1 - y0
                l = math.hypot(ex, ey)
                if l < 1.0 or abs(ex * tx + ey * ty) < 0.97 * l:
                    continue
                u = ((x - x0) * ex + (y - y0) * ey) / (l * l)
                if u < 0 or u > 1:
                    continue
                d = abs((x - x0) * ey - (y - y0) * ex) / l
                if d < 2.5:
                    continue
                c = 2.0 * d - min(was.get(j, E[j][0]), d) if j in rest else 2.0 * d - E[j][0]
                near = c if near is None else min(near, c)
            n += 1
            if near is not None:
                caps.append(near)
        if len(caps) * 3 >= n:
            caps.sort()
            new[i] = max(LANE_M + 1.0 if e[2] & ONEWAY else 6.0, min(e[0], caps[len(caps) // 2]))
    cut = 0
    for i, w in new.items():
        cut += w < E[i][0] - 0.1
        E[i][0] = w
    names = {c: f"{w:.0f}" for (c, o), w in sorted(usual.items()) if o}
    both = {c: f"{w:.0f}" for (c, o), w in sorted(usual.items()) if not o}
    print(f"[lanes] 폭을 모르는 마디 {len(unknown):,}: 이어진 길에서 {linked:,}, 지역 중앙값 {len(rest):,}(일방 {names} · 양방 {both}), 나란한 길에 맞춰 줄임 {cut:,}")


def _corner(a, b, c, ml: float, mo: float, fa: float, fc: float, sharp: float = 0.3):
    """모서리 b 를 접선이 이어지는 곡선으로. 거의 곧으면 None."""
    ax, ay, cx, cy = (b[1] - a[1]) * mo, (b[0] - a[0]) * ml, (c[1] - b[1]) * mo, (c[0] - b[0]) * ml
    la, lc = math.hypot(ax, ay), math.hypot(cx, cy)
    if la < 1.0 or lc < 1.0:
        return None
    dot = (ax * cx + ay * cy) / (la * lc)
    if dot > 0.9994 or dot < sharp:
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


def align(edges: list, ref_lat: float, juncs: list) -> None:
    """높이까지 풀린 엣지의 평면 자리를 옮깁니다(제자리에서 고침).

    갈래는 모두 갈림점에서 멀어지는 쪽으로 봅니다((엣지, 시작이 갈림점인가)). 갈래 수에 상관없이 왼쪽부터 세워 차로 자리를 나눠 줍니다."""
    ml, mo = 110574.0, 111320.0 * math.cos(math.radians(ref_lat))
    pit = lambda e: bool(e.flags & BAKED) and e.layer < 0
    one = lambda i: bool(edges[i].flags & ONEWAY)
    lanes_of = lambda i: edges[i].lanes or max(1, round((edges[i].width_m - 1) / LANE_M))
    major = {i for i, e in enumerate(edges) if e.cls_id <= MAJOR and not e.flags & TUNNEL and (e.layer >= 0 or pit(e)) and len(e.pts) > 1}
    inn, out, two, arms = (defaultdict(list) for _ in range(4))
    for i, e in enumerate(edges):
        arms[e.u_node].append((i, True))
        arms[e.v_node].append((i, False))
        if i in major:
            if one(i):
                out[e.u_node].append((i, True))
                inn[e.v_node].append((i, False))
            else:
                two[e.u_node].append((i, True))
                two[e.v_node].append((i, False))
    end = lambda i, st: edges[i].v_node if st else edges[i].u_node

    def follow(a: Arm, reach: float) -> List[Arm]:
        """갈림점에서 멀어지며 같은 길로 이어지는 엣지들."""
        path, run, seen = [a], 0.0, {a[0]}
        while True:
            i, st = path[-1]
            run += _len(edges[i].pts, ml, mo)
            n = end(i, st)
            if one(i):
                nxt, ok = (out if st else inn)[n], len(out[n]) == 1 and len(inn[n]) == 1
            else:
                nxt = [x for x in two[n] if x[0] != i]
                ok = len(two[n]) == 2 and len(nxt) == 1
            if run >= reach or not ok or nxt[0][0] in seen:
                return path
            path.append(nxt[0])
            seen.add(nxt[0][0])

    order = lambda i, st: range(len(edges[i].pts)) if st else range(len(edges[i].pts) - 1, -1, -1)
    head = lambda a, reach=15.0: _dir(edges[a[0]].pts, a[1], ml, mo, reach)
    dot = lambda p, q: p[0] * q[0] + p[1] * q[1]
    size = lambda a: (lanes_of(a[0]), edges[a[0]].width_m, not edges[a[0]].flags & RAMP)

    # ── 1) 갈림 찾기: (노드, 본선, 갈래들, 본선 차로 수, 본선 반폭, 옆붙임만 허용)
    jobs: List[tuple] = []
    for n in set(inn) | set(out):
        A, B, T = inn[n], out[n], two[n]
        if not T and A and B and len(A) + len(B) >= 3:
            p, q = max(((a, b) for a in A for b in B), key=lambda t: (dot(head(t[0]), head(t[1])) < -0.6, min(size(t[0]), size(t[1])), -dot(head(t[0]), head(t[1]))))
            if dot(head(p), head(q)) > -0.6:
                continue
            A2 = [a for a in A if a == p or dot(head(a), head(q)) < -0.6]
            B2 = [b for b in B if b == q or dot(head(b), head(p)) < -0.6]
            if any(not edges[x[0]].flags & RAMP for x in A + B if x not in A2 and x not in B2):
                continue   # 평면 교차로
            for t, opp, br in ((p, A2, B2), (q, B2, A2)):
                if len(br) < 2:
                    continue
                m = max(br, key=size)
                rest = [x for x in br if x != m]
                if len(opp) == 1 or (abs(lanes_of(t[0]) - lanes_of(m[0])) <= 1 and all(lanes_of(x[0]) <= 2 and lanes_of(x[0]) < lanes_of(m[0]) for x in rest)):
                    jobs.append((n, t, br, lanes_of(t[0]), edges[t[0]].width_m * 0.5, False))
                else:   # 여럿이 모였다가 여럿으로 갈라짐: 맞은편을 한 덩이 본선으로 봄
                    jobs.append((n, t, br, sum(lanes_of(x[0]) for x in opp), sum(edges[x[0]].width_m for x in opp) * 0.5, False))
        elif len(T) == 1 and len(A) == 1 and len(B) == 1:
            if all(dot(head(T[0]), head(x)) < -0.6 for x in (A[0], B[0])):
                jobs.append((n, T[0], [A[0], B[0]], lanes_of(T[0][0]), edges[T[0][0]].width_m * 0.5, False))
        elif len(T) == 2 and dot(head(T[0]), head(T[1])) < -0.6:
            for r in A + B:
                if not edges[r[0]].flags & RAMP:
                    continue
                t, m = sorted(T, key=lambda x: dot(head(x), head(r)))
                if dot(head(t), head(r)) < -0.6:
                    jobs.append((n, t, [m, r], lanes_of(t[0]), edges[t[0]].width_m * 0.5, True))

    def turns_back(a: Arm) -> bool:
        """맞은편 차도로 돌아가는 짧은 유턴 길. 양 끝을 따로 맞추면 서로 엉키므로 지도 그대로 둠."""
        q = follow(a, 100.0)
        i, st = q[-1]
        return bool(edges[a[0]].flags & RAMP) and _len_path(edges, q, ml, mo) < 90.0 and dot(head(a, 6.0), _dir(edges[i].pts, not st, ml, mo, 6.0)) > 0.3

    kept = []
    for n, t, br, *more in jobs:
        rest = [x for x in br if not turns_back(x)]
        if len(rest) > 1:
            kept.append((n, t, rest, *more))
    uturns, jobs = len(jobs) - len(kept), kept

    # ── 2) 갈래마다 제자리와의 차이. 다른 갈림에서 밀려온 몫과 섞이지 않게 갈림별로 적어 둠
    dense = set()

    def densify(i: int) -> None:
        if i not in dense:
            dense.add(i)
            _densify(edges[i], ml, mo, 5.0 if edges[i].flags & RAMP else STEP_M)

    for n, t, br, *_ in jobs:
        for x in (t, *br):
            for i, _ in follow(x, REACH_M):
                densify(i)
    jobn = {j[0] for j in jobs}
    plans: List[tuple] = []   # (갈림, 엣지, 점, 동, 북)
    aux: List[dict] = []
    split_n = side_n = 0
    many = defaultdict(int)
    for n, t, br, tl, HT, only_side in jobs:
        i0, s0 = t
        lat0, lon0 = edges[i0].pts[0 if s0 else -1][:2]
        flat = lambda p: ((p[1] - lon0) * mo, (p[0] - lat0) * ml)
        paths = [follow(x, REACH_M) for x in br]
        lines = [_Line([flat(edges[i].pts[k]) for i, st in q for k in order(i, st)]) for q in paths]
        if any(len(l.p) < 2 for l in lines):
            continue
        td = head(t, 12.0)
        td = (-td[0], -td[1])   # 본선을 갈림점 너머로 이어 간 방향
        N = len(br)
        big = 0 if only_side else max(range(N), key=lambda b: size(br[b]))
        at = [0.0 if b == big else lines[big].side(lines[b].at(min(80.0, lines[b].len, lines[big].len))[:2]) for b in range(N)]
        if any(abs(at[b]) < 0.5 for b in range(N) if b != big):
            continue
        rank = sorted(range(N), key=lambda b: at[b])
        H = [edges[x[0]].width_m * 0.5 for x in br]
        L = [lanes_of(x[0]) for x in br]
        side = only_side or (tl - L[big] <= 1 and all(L[b] <= 2 and L[b] < L[big] for b in range(N) if b != big))
        if only_side and (at[1] > 0) != ((br[1][1]) == (DRIVE_SIDE > 0)):
            continue   # 맞은편 차로를 가로지르는 좌회전 길
        if not side and any(dot(td, head(x, 40.0)) < -SPLIT_DOT for x in br):
            continue
        slot = [0.0] * N
        if side:
            k0 = rank.index(big)
            for sg, seq in ((1.0, rank[k0 + 1:]), (-1.0, rank[:k0][::-1])):
                x = H[big]
                for b in seq:
                    slot[b] = sg * (x + H[b])
                    x += 2 * H[b]
        else:
            x, free = -HT, (2 * HT - 2 * sum(H)) / (N - 1)
            for b in rank:
                slot[b] = x + H[b]
                x += 2 * H[b] + free
        for r, b in enumerate(rank):
            if side and b == big:
                continue
            ln = lines[b]
            nb = [(rank[r + d], float(-d)) for d in (-1, 1) if 0 <= r + d < N]   # 이웃과 내가 있는 쪽

            def tight(p) -> float:
                return max(1.0 - max(0.0, sg * lines[o].side(p)) / (H[b] + H[o]) for o, sg in nb)

            tail = end(*paths[b][-1])
            curve = None
            if side:
                S = 0.0
                while S < ln.len and tight(ln.at(max(S, 0.5))[:2]) > 0 and S < 160.0:
                    S += 6.0
                S = min(max(1.15 * S, 40.0), ln.len * (0.5 if tail in jobn else 0.95))
                x1, y1, tx1, ty1 = ln.at(S)
                r1 = max(0.0, tight((x1, y1))) if S < ln.len * 0.9 else 0.0
                p0 = (ln.p[0][0] + slot[b] * td[1], ln.p[0][1] - slot[b] * td[0])
                p1 = (x1 + r1 * slot[b] * ty1, y1 - r1 * slot[b] * tx1)
                curve = (S, p0, td, p1, (tx1, ty1), math.dist(p0, p1), r1)
            run, prev = 0.0, None
            for i, st in paths[b]:
                for k in order(i, st):
                    p = flat(edges[i].pts[k])
                    if prev is not None:
                        run += math.dist(prev, p)
                    prev = p
                    if curve:
                        S, p0, t0, p1, t1, c, r1 = curve
                        if run <= S:
                            u = run / S if S > 0 else 1.0
                            h1, h2 = u * u * (3 - 2 * u), u * (1 - u) * (1 - u)
                            h3 = u * u * (u - 1)
                            q = [p0[z] * (1 - h1) + p1[z] * h1 + c * (h2 * t0[z] + h3 * t1[z]) for z in (0, 1)]
                            plans.append((n, i, k, q[0] - p[0], q[1] - p[1]))
                        elif r1 > 0:
                            w = min(r1, max(0.0, tight(p))) * max(0.0, 1.0 - (run - S) / 80.0)
                            if w > 0:
                                _, _, tx, ty = ln.at(min(run, ln.len))
                                plans.append((n, i, k, slot[b] * w * ty, -slot[b] * w * tx))
                        continue
                    w = min(1.0, tight(p) if run > 0.5 else 1.0) * min(1.0, max(0.0, (REACH_M - run) / 60.0))
                    if w <= 0:
                        continue
                    _, _, tx, ty = ln.at(min(max(run, 0.3), ln.len))
                    f = min(1.0, run / 40.0)
                    tx, ty = td[0] + (tx - td[0]) * f, td[1] + (ty - td[1]) * f
                    l = math.hypot(tx, ty) or 1.0
                    plans.append((n, i, k, slot[b] * w * ty / l, -slot[b] * w * tx / l))
            if side:
                sg = math.copysign(1.0, slot[b])
                aux.append(dict(n=n, ramp=br[b], trunk=follow(t, WEAVE_M), sg=sg, off0=abs(slot[b]), off1=max(0.0, HT - H[b]),
                                hand=sg if br[b][1] else -sg))
        split_n, side_n = split_n + (not side), side_n + (side and N - 1)
        if N > 2:
            many[N] += 1

    # ── 3) 이음매: 만나는 길의 끝을 모두 가장 많이 옮긴 자리로(갈림 자신의 몫은 빼고 봄)
    move: Dict[Tuple[int, int], List[float]] = {}
    own: Dict[Tuple[int, int, int], List[float]] = {}
    for n, i, k, dx, dy in plans:
        for d, key in ((move, (i, k)), (own, (n, i, k))):
            v = d.setdefault(key, [0.0, 0.0])
            v[0] += dx
            v[1] += dy
    last = lambda i, st: 0 if st else len(edges[i].pts) - 1

    def spread(n: int) -> float:
        q = [edges[i].pts[0 if st else -1] for i, st in arms[n] if not edges[i].flags & TUNNEL]
        return max((math.hypot((p[1] - q[0][1]) * mo, (p[0] - q[0][0]) * ml) for p in q), default=0.0)

    def settle(move, own, hold=()) -> None:
        nodes = {m for i in {i for i, _ in move} for m in (edges[i].u_node, edges[i].v_node)}
        fix = []
        for n in nodes:
            got = []
            for i, st in arms[n]:
                k = last(i, st)
                v, o = move.get((i, k), (0.0, 0.0)), own.get((n, i, k), (0.0, 0.0))
                got.append((v[0] - o[0], v[1] - o[1]))
            goal = (0.0, 0.0) if n in hold else max(got, key=lambda v: v[0] ** 2 + v[1] ** 2)
            fix += [(i, st, goal[0] - v[0], goal[1] - v[1]) for (i, st), v in zip(arms[n], got) if math.dist(v, goal) > 0.02]
        for i in {f[0] for f in fix} - dense:
            densify(i)
        for i, st, dx, dy in fix:
            q, run, prev = edges[i].pts, 0.0, None
            R = min(max(30.0, 8.0 * math.hypot(dx, dy)), 0.95 * _len(q, ml, mo)) or 1.0
            for m in order(i, st):
                if prev is not None:
                    run += math.hypot((q[m][1] - q[prev][1]) * mo, (q[m][0] - q[prev][0]) * ml)
                prev = m
                if run >= R:
                    break
                u = 1.0 - run / R
                u = u * u * (3 - 2 * u)
                v = move.setdefault((i, m), [0.0, 0.0])
                v[0] += dx * u
                v[1] += dy * u

    def apply(move) -> None:
        for (i, k), v in move.items():
            p = edges[i].pts[k]
            edges[i].pts[k] = (p[0] + v[1] / ml, p[1] + v[0] / mo, *p[2:])

    before = {n: spread(n) for n in arms if len(arms[n]) > 1}
    settle(move, own)
    apply(move)

    # ── 4) 지하차도 진입로 옆을 스치는 땅 도로를 구멍 밖으로 비킴
    away = _clear_pits(edges, arms, pit, densify, ml, mo)
    if away:
        hold = {n for n, a in arms.items() if any(pit(edges[i]) for i, _ in a)}
        settle(away, {}, hold)
        apply(away)

    # ── 5) 옆 램프의 가속 · 감속 차로. 합류 바로 뒤에 같은 쪽 분기가 오면 한 차로로 끝까지 이음
    ext, weave = [], 0
    leave = {(a["n"], a["hand"]): a for a in aux if a["ramp"][1]}
    done = set()
    for a in aux:
        if a["ramp"][1]:
            continue
        b = leave.get((end(*a["trunk"][-1]), a["hand"]))
        if b and id(b) not in done and end(*b["trunk"][-1]) == a["n"] and _len_path(edges, a["trunk"], ml, mo) <= WEAVE_M:
            if _merge_lane(edges, a, ml, mo, ext, b["off0"]):
                done |= {id(a), id(b)}
                weave += 1
    for a in aux:
        if id(a) not in done:
            _merge_lane(edges, a, ml, mo, ext, None)
    for (i, start), parts in ext:
        if not _add_tail(edges, juncs, i, start, parts):
            continue
        pts, lifts, _ = parts[0]
        e = edges[i]
        e.pts = pts[::-1] + e.pts if start else e.pts + pts
        if e.lifts is not None:
            e.lifts = lifts[::-1] + e.lifts if start else e.lifts + lifts
        if e.banks_deg is not None:
            z = [0.0] * len(pts)
            e.banks_deg = z + e.banks_deg if start else e.banks_deg + z
    bent = sum(_fair(edges[i], ml, mo) for i in dense)
    for i in dense:
        if not edges[i].flags & BAKED:
            _thin(edges[i], ml, mo)
    # 점검: 갈림이 아닌 이음매는 옮긴 뒤에도 맞닿아 있어야 함
    apart = sorted(((spread(n) - d, n) for n, d in before.items() if n not in jobn and spread(n) > d + 0.3), reverse=True)
    print(f"[lanes] 옮긴 뒤 벌어진 이음매: {len(apart):,}{f' (최대 {apart[0][0]:.1f} m)' if apart else ''}")
    print(f"[lanes] 자리 맞춤: 나뉘는 갈림 {split_n:,}, 옆으로 붙는 램프 {side_n:,}, 세 갈래 이상 {sum(many.values()):,}, 합류 뒤 바로 분기 {weave:,}, 그대로 둔 유턴 {uturns:,}, 구멍에서 비킨 점 {len(away):,}, 편 꺾임 {bent:,}, 옮긴 점 {len(move):,}")


def _len_path(edges, path, ml, mo) -> float:
    return sum(_len(edges[i].pts, ml, mo) for i, _ in path)


def _clear_pits(edges, arms, pit, densify, ml: float, mo: float) -> Dict[Tuple[int, int], List[float]]:
    """깊이가 1 m 를 넘는 진입로와 나란한 땅 도로가 겹치면 모자란 만큼 바깥으로."""
    C = 30.0
    grid = defaultdict(list)
    for j, e in enumerate(edges):
        if not pit(e) or not e.lifts or e.cls_id >= 7:
            continue
        for k in range(1, len(e.pts)):
            if max(e.lifts[k - 1], e.lifts[k]) < 1.0:
                continue
            a, b = e.pts[k - 1], e.pts[k]
            s = (a[1] * mo, a[0] * ml, b[1] * mo, b[0] * ml, e.width_m, min(1.0, max(e.lifts[k - 1], e.lifts[k]) / 2.0))
            for cx in range(int(min(s[0], s[2]) // C) - 1, int(max(s[0], s[2]) // C) + 2):
                for cy in range(int(min(s[1], s[3]) // C) - 1, int(max(s[1], s[3]) // C) + 2):
                    grid[cx, cy].append(s)
    move: Dict[Tuple[int, int], List[float]] = {}
    for i, e in enumerate(edges):
        if e.cls_id >= 7 or e.flags & (TUNNEL | BAKED) or e.layer < 0 or len(e.pts) < 2:
            continue
        if not any((int(p[1] * mo // C), int(p[0] * ml // C)) in grid for p in e.pts) and _len(e.pts, ml, mo) < C:
            continue

        def push(k):
            p, a, b = e.pts[k], e.pts[max(0, k - 1)], e.pts[min(len(e.pts) - 1, k + 1)]
            x, y = p[1] * mo, p[0] * ml
            tx, ty = (b[1] - a[1]) * mo, (b[0] - a[0]) * ml
            l = math.hypot(tx, ty) or 1.0
            best = (0.0, 0.0, 0.0, 0.0)
            for ax, ay, bx, by, w, f in grid.get((int(x // C), int(y // C)), ()):
                ex, ey = bx - ax, by - ay
                m = math.hypot(ex, ey)
                if m < 0.1 or abs(ex * tx + ey * ty) < 0.85 * m * l:
                    continue
                u = ((x - ax) * ex + (y - ay) * ey) / (m * m)
                if u < -0.05 or u > 1.05:
                    continue
                d = ((x - ax) * ey - (y - ay) * ex) / m   # 오른쪽 +
                need = (w + e.width_m) * 0.5 + 0.7 - abs(d)
                if need > 0.2 and abs(d) > 1.5 and need * f > best[0]:
                    sg = math.copysign(1.0, d)
                    # 길의 진행 방향으로 본 쪽도 함께 돌려줌
                    best = (need * f, sg * ey / m, -sg * ex / m, sg * math.copysign(1.0, ex * tx + ey * ty))
            return best

        # 성긴 점에서도 놓치지 않도록 먼저 구간을 훑어봄
        near = any((int((a[1] + (b[1] - a[1]) * f) * mo // C), int((a[0] + (b[0] - a[0]) * f) * ml // C)) in grid
                   for a, b in zip(e.pts, e.pts[1:]) for f in [q / max(1, math.ceil(math.hypot((b[1] - a[1]) * mo, (b[0] - a[0]) * ml) / C)) for q in range(math.ceil(math.hypot((b[1] - a[1]) * mo, (b[0] - a[0]) * ml) / C) + 1)])
        if not near:
            continue
        densify(i)
        got = [push(k) for k in range(len(e.pts))]
        if not any(g[0] for g in got):
            continue
        lean = sum(g[0] * g[3] for g in got)     # 구덩이 위에서 이쪽저쪽으로 흔들리지 않게 한쪽으로만
        got = [g if g[3] * lean > 0 else (0.0, 0.0, 0.0, 0.0) for g in got]
        s = [0.0]
        for a, b in zip(e.pts, e.pts[1:]):
            s.append(s[-1] + math.hypot((b[1] - a[1]) * mo, (b[0] - a[0]) * ml))
        hits = [(s[k], g) for k, g in enumerate(got) if g[0]]
        for k in range(len(e.pts)):
            v = max(((g[0] * max(0.0, 1.0 - abs(s[k] - q) / max(25.0, 8.0 * g[0])), g) for q, g in hits), key=lambda t: t[0])
            if v[0] > 0.02:
                move[i, k] = [v[0] * v[1][1], v[0] * v[1][2]]
    return move


def _fair(e, ml: float, mo: float) -> int:
    """남은 꺾임(35도 넘음)을 둘레 점과 함께 폄. 끝점은 그대로."""
    if not e.flags & (RAMP | ONEWAY) or len(e.pts) < 4:
        return 0
    n, hit = len(e.pts), 0
    x, y = [p[1] * mo for p in e.pts], [p[0] * ml for p in e.pts]
    for _ in range(12):
        bad = set()
        for k in range(1, n - 1):
            ax, ay, bx, by = x[k] - x[k - 1], y[k] - y[k - 1], x[k + 1] - x[k], y[k + 1] - y[k]
            la, lb = math.hypot(ax, ay), math.hypot(bx, by)
            if min(la, lb) < 0.05 or (ax * bx + ay * by) / (la * lb) < 0.82:
                bad |= {j for j in range(max(1, k - 2), min(n - 1, k + 3))}
        if not bad:
            break
        hit = 1
        nx, ny = x[:], y[:]
        for k in bad:
            nx[k], ny[k] = 0.25 * x[k - 1] + 0.5 * x[k] + 0.25 * x[k + 1], 0.25 * y[k - 1] + 0.5 * y[k] + 0.25 * y[k + 1]
        x, y = nx, ny
    if hit:
        e.pts = [(y[k] / ml, x[k] / mo, *p[2:]) if 0 < k < n - 1 else p for k, p in enumerate(e.pts)]
    return hit


def _merge_lane(edges, a: dict, ml: float, mo: float, ext: list, full) -> bool:
    """램프를 본선 옆 차로로 더 이어 붙임. full 이 있으면 다음 분기까지 나란히, 없으면 점점 본선 안으로."""
    r = edges[a["ramp"][0]]
    same = [x for x in a["trunk"]]
    for z, (i, _) in enumerate(same):
        e = edges[i]
        if (e.layer < 0) != (r.layer < 0) or (e.layer < 0 and (e.flags ^ r.flags) & BAKED):
            same = same[:z]
            break
    if not same or (full is not None and len(same) < len(a["trunk"])):
        return False
    total = _len_path(edges, same, ml, mo)
    reach = total if full is not None else min(AUX_M, total)
    if reach < 4.0:
        return False
    parts, run, prev = [], 0.0, None   # 본선이 땅에서 상판으로(또는 거꾸로) 바뀔 때마다 나눔
    for z, (i, st) in enumerate(same):
        e = edges[i]
        q = list(range(len(e.pts))) if st else list(range(len(e.pts) - 1, -1, -1))
        for c, k in enumerate(q):
            p = e.pts[k]
            if prev is not None:
                run += math.hypot((p[1] - prev[1]) * mo, (p[0] - prev[0]) * ml)
            prev = p
            if c == 0:
                continue
            o = e.pts[q[c - 1]]
            tx, ty = (p[1] - o[1]) * mo, (p[0] - o[0]) * ml
            l = math.hypot(tx, ty)
            if l < 0.05:
                continue
            f = min(1.0, run / reach)
            f = f * f * (3 - 2 * f)
            d = a["sg"] * (a["off0"] + ((a["off1"] if full is None else full) - a["off0"]) * f)
            # sg 는 갈림점에서 램프 쪽으로 볼 때의 오른쪽 — 본선으로는 등지고 가므로 뒤집힘
            if not parts or (parts[-1][2].flags ^ e.flags) & BAKED:
                parts.append(([], [], e))
            parts[-1][0].append((p[0] + d * tx / l / ml, p[1] - d * ty / l / mo, *p[2:]))
            parts[-1][1].append(e.lifts[k] if e.lifts else 0.0)
            if full is None and run >= reach:   # 다음 분기까지 잇는 차로는 갈림점까지 다 감
                break
        if full is None and run >= reach:
            break
    if parts:
        ext.append((a["ramp"], parts))
    return bool(parts)


def _add_tail(edges, juncs, i: int, start: bool, parts: list) -> bool:
    """램프와 종류(땅 · 상판)가 다른 본선 옆에서는 본선과 같은 종류의 새 길로 이음(상판으로 땅 위를 덮으면 지형이 뚫고 나옴).
    첫 조각이 램프와 같은 종류라 램프에 그대로 붙이면 되는가를 돌려줌."""
    r = edges[i]
    own = not (parts[0][2].flags ^ r.flags) & BAKED
    last = parts[0][0][-1] if own else r.pts[0 if start else -1]
    n, prev = r.u_node if start else r.v_node, r
    for pts, lifts, t in parts[1 if own else 0:]:
        mid = len(juncs)
        juncs.append(type(juncs[n])(lat=last[0], lon=last[1], elev_m=last[2], degree=2))
        deck = t.flags & BAKED
        q, li = [last, *pts], [lifts[0], *lifts] if deck else [0.0] * (len(pts) + 1)
        e = dataclasses.replace(
            r, u_node=mid, v_node=n, flags=r.flags & ~(BAKED | BRIDGE) | t.flags & (BAKED | BRIDGE),
            layer=t.layer, bridge_struct=0, pts=q, lifts=li, banks_deg=[0.0] * len(q))
        if start:
            e.pts, e.lifts, e.u_node, e.v_node, prev.u_node = q[::-1], li[::-1], n, mid, mid
        else:
            prev.v_node = mid
        edges.append(e)
        prev, last = e, pts[-1]
    return own


def _len(pts, ml: float, mo: float) -> float:
    return sum(math.hypot((b[1] - a[1]) * mo, (b[0] - a[0]) * ml) for a, b in zip(pts, pts[1:]))


def _densify(e, ml: float, mo: float, step: float = STEP_M) -> None:
    pts, li, ba = [e.pts[0]], [e.lifts[0]] if e.lifts else None, [e.banks_deg[0]] if e.banks_deg else None
    for k in range(1, len(e.pts)):
        a, b = e.pts[k - 1], e.pts[k]
        m = max(1, math.ceil(math.hypot((b[1] - a[1]) * mo, (b[0] - a[0]) * ml) / step - 0.2))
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
