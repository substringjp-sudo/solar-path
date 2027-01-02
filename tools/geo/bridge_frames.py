"""
bridge_frames.py — 사장교 · 현수교 · 트러스 · 아치의 상부 구조물을 다리 하나를 통째로 보고 세웁니다.

다리 형식은 나라마다 적는 자리가 다릅니다: 한국은 도로 선에, 일본은 대부분 다리 윤곽(man_made=bridge 면)에 bridge:structure 를 적습니다.
둘 다 읽고, 같은 다리를 이루는 도로 · 철도 조각을 모아 축 · 폭 · 노면 높이를 잰 뒤 부재(주탑 · 케이블 · 현재 · 사재)를 절대 고도의 선으로 냅니다.
조각마다 따로 세우면 한 다리에 주탑이 여러 벌 서므로, 여기서 세운 조각의 bridge_struct 는 0 으로 지웁니다.

주탑 자리는 지도의 bridge:support=pylon 을 쓰고, 없으면 형식별 보통 경간비로 잡습니다. 높이는 경간에서 나옵니다.
"""
from __future__ import annotations

import json
import math
from collections import defaultdict
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence, Tuple

ARCH, TRUSS, CABLE_STAYED, SUSPENSION = 1, 2, 3, 4
CABLES = (CABLE_STAYED, SUSPENSION)
MEMBER, TOWER, SPAN = "member", "tower", "span"   # 강재 부재 · 콘크리트 기둥 · 앱이 교각을 세우지 않을 구간(굵기 칸 = 반폭, 점 = 노면)

MIN_LEN_M = 25.0
SAMPLE_M, BIN_M = 5.0, 10.0
ALONG_COS = 0.8              # 다리 축과 이보다 나란한 길만 그 다리의 길(아래를 가로지르는 길은 뺌)
TOP_DECK_M = 3.0             # 가장 높은 노면에서 이 안이면 같은 층
JOIN_GAP_M = 8.0             # 도로 선에만 적힌 다리: 노면 사이가 이보다 좁으면 한 다리
SIDE_M = 0.8                 # 부재는 노면 끝에서 이만큼 바깥
ARCH_SPAN_M = 150.0          # 교각을 모를 때 아치 하나가 건너는 보통 길이
DECK_ARCH = 1 / 12.0         # 노면 아래 빈 높이가 경간의 이 비율이면 아치를 노면 밑에 둠
GUESS_REACH_M = 225.0                             # 외기둥이거나 주탑 자리를 짐작한 사장교에서 한쪽 케이블이 닿는 한도. 나머지는 이어진 고가
GUESS_TRUSS_M = 160.0                             # 받침 자리를 모를 때 한 번에 건넌다고 볼 트러스 길이
SHORT_ARCH_M = 90.0          # 이보다 짧은 '아치'(윤곽에만 적힘)는 대개 노면 밑 돌 · 콘크리트 아치라 위에 세우지 않음
CANTILEVER_M = 250.0         # 이보다 긴 트러스 경간은 지점에서 높아지는 캔틸레버

Pt = Tuple[float, float, Optional[float]]
Line = Tuple[str, float, List[Pt]]           # (종류, 굵기 m, 점들)


def parse_kind(raw: object) -> int:
    s = str(raw or "").strip().lower().replace("_", "-")
    for key, v in (("cable-stayed", CABLE_STAYED), ("suspension", SUSPENSION), ("truss", TRUSS), ("arch", ARCH)):
        if key in s:
            return v
    return 0


def _load_fixes() -> List[dict]:
    p = Path(__file__).resolve().parent / "bridge-fixes.json"
    return json.loads(p.read_text(encoding="utf-8"))["bridges"] if p.exists() else []


def _inside(ring: Sequence[Tuple[float, float]], x: float, y: float) -> bool:
    hit, j = False, len(ring) - 1
    for i, (xi, yi) in enumerate(ring):
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            hit = not hit
        j = i
    return hit


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


class _Sample:
    __slots__ = ("x", "y", "z", "hw", "dx", "dy", "ei", "used")

    def __init__(self, x: float, y: float, z: float, hw: float, dx: float, dy: float, ei: int):
        self.x, self.y, self.z, self.hw, self.dx, self.dy, self.ei, self.used = x, y, z, hw, dx, dy, ei, False


class _Axis:
    """다리 축을 따라 왼쪽 · 오른쪽 끝, 윗노면 · 아랫노면 높이를 읽는 자"""

    def __init__(self, samples: List[_Sample]):
        c2 = s2 = 0.0
        for s in samples:                     # 방향은 앞뒤 구분이 없으므로 두 배 각으로 평균
            c2 += s.dx * s.dx - s.dy * s.dy
            s2 += 2 * s.dx * s.dy
        a = 0.5 * math.atan2(s2, c2)
        self.ux, self.uy = math.cos(a), math.sin(a)
        keep = [s for s in samples if abs(s.dx * self.ux + s.dy * self.uy) >= ALONG_COS]
        self.keep, self.edges = keep, {s.ei for s in keep}
        self.ok = False
        if len(keep) < 4:
            return
        self.ox, self.oy = keep[0].x, keep[0].y
        us = [self.u_of(s.x, s.y) for s in keep]
        self.u0 = min(us)
        self.length = max(us) - self.u0
        n = int(self.length / BIN_M) + 1
        bins: List[List[Tuple[float, float, float]]] = [[] for _ in range(n)]
        for s, u in zip(keep, us):
            bins[min(n - 1, int((u - self.u0) / BIN_M))].append((-(s.x - self.ox) * self.uy + (s.y - self.oy) * self.ux, s.z, s.hw))
        self.row: List[List[float]] = []      # 가운데 u, 왼쪽, 오른쪽, 윗노면, 아랫노면
        for i, b in enumerate(bins):
            if not b:
                continue
            top = max(z for _, z, _ in b)
            up = [q for q in b if q[1] >= top - TOP_DECK_M]
            self.row.append([(i + 0.5) * BIN_M, min(v - h for v, _, h in up), max(v + h for v, _, h in up), sum(z for _, z, _ in up) / len(up), min(z for _, z, _ in b)])
        for c in (1, 2, 3):                   # 갈림길이 붙는 자리에서 부재가 꺾이지 않게 30 m 평균
            v = [r[c] for r in self.row]
            for i, r in enumerate(self.row):
                w = v[max(0, i - 1):i + 2]
                r[c] = sum(w) / len(w)
        two = sum(1 for r in self.row if 4.0 <= r[3] - r[4] <= 16.0)
        self.double = two * 2 > len(self.row)
        self.ok = len(self.row) >= 2

    def u_of(self, x: float, y: float) -> float:
        return (x - self.ox) * self.ux + (y - self.oy) * self.uy

    def at(self, s: float, col: int) -> float:
        r = self.row
        if s <= r[0][0]:
            return r[0][col]
        for a, b in zip(r, r[1:]):
            if s <= b[0]:
                return a[col] + (b[col] - a[col]) * (s - a[0]) / (b[0] - a[0])
        return r[-1][col]

    def xy(self, s: float, side: int) -> Tuple[float, float]:
        v = (self.at(s, 1) + self.at(s, 2)) / 2 if side == 0 else self.at(s, 1) - SIDE_M if side < 0 else self.at(s, 2) + SIDE_M
        u = self.u0 + s
        return self.ox + self.ux * u - self.uy * v, self.oy + self.uy * u + self.ux * v


class _Frame:
    """부재를 모으는 그릇"""

    def __init__(self, ax: _Axis, m_lat: float, m_lon: float, ground: Callable[[float, float], Optional[float]]):
        self.ax, self.m_lat, self.m_lon, self.ground, self.out = ax, m_lat, m_lon, ground, []

    def line(self, kind: str, thick: float, pts: Sequence[Tuple[float, int, float]]) -> None:
        q = []
        for s, side, z in pts:
            x, y = self.ax.xy(s, side)
            q.append((y / self.m_lat, x / self.m_lon, z))
        self.out.append((kind, _clamp(thick, 0.1, 25.0), q))

    def deck(self, s: float) -> float:
        return self.ax.at(s, 3)

    def base(self, s: float) -> float:
        """땅(물 위면 수면) 높이. 모르면 노면에서 20 m 아래"""
        x, y = (sum(c) / 2 for c in zip(self.ax.xy(s, -1), self.ax.xy(s, 1)))
        g = self.ground(y / self.m_lat, x / self.m_lon)
        return min(self.deck(s) - 1.0, max(g, 0.0) if g is not None else self.deck(s) - 20.0)

    def tower(self, s: float, top: float) -> None:
        d, t = self.deck(s), _clamp((top - self.base(s)) * 0.045, 1.5, 7.0)
        for side in (-1, 1):
            self.line(TOWER, t, [(s, side, self.base(s) - 4.0), (s, side, d), (s, side, top)])
        for z in (top - t * 0.6, d + (top - d) * 0.5, d - 2.5):
            if abs(z - d) > 5.5 or z < d:     # 차가 지나는 높이에는 가로보를 두지 않음
                self.line(TOWER, t * 0.7, [(s, -1, z), (s, 1, z)])

    def free(self, a: float, b: float) -> None:
        """케이블 · 트러스 · 아치가 받치는 구간: 앱의 40 m 간격 교각을 막음"""
        a, b = max(0.0, a), min(self.ax.length, b)
        if b - a < 10.0:
            return
        n = max(1, int(math.ceil((b - a) / 50.0)))
        at = [a + (b - a) * k / n for k in range(n + 1)]
        half = max(math.dist(self.ax.xy(s, -1), self.ax.xy(s, 1)) for s in at) / 2 + 3.0
        self.line(SPAN, half, [(s, 0, self.deck(s)) for s in at])

    def pier(self, s: float, top: float) -> None:
        """지도에 적힌 받침 자리의 교각"""
        if top - self.base(s) < 4.0:
            return
        for side in (-1, 1):
            self.line(TOWER, 3.0, [(s, side, self.base(s) - 4.0), (s, side, top)])
        self.line(TOWER, 2.0, [(s, -1, top - 1.0), (s, 1, top - 1.0)])

    # ── 형식별 ──
    def cable_ends(self, ts: List[float], anchors: List[float], ratio: float) -> List[float]:
        """케이블이 끝나는 자리: 앵커리지, 모르면 옆 경간의 보통 한도(윤곽이 진입로까지 길게 그려진 다리)"""
        L = self.ax.length
        S = max((b - a for a, b in zip(ts, ts[1:])), default=L) * ratio
        a = max([max(0.0, ts[0] - S), *(q for q in anchors if ts[0] - S <= q < ts[0] - 20.0)])
        b = min([min(L, ts[-1] + S), *(q for q in anchors if ts[-1] + 20.0 < q <= ts[-1] + S)])
        return [a, *ts, b]

    def suspension(self, ts: List[float], tops: List[Optional[float]], anchors: List[float]) -> None:
        L, d = self.ax.length, self.deck
        ends = self.cable_ends(ts, anchors, 0.5)
        S = max(b - a for a, b in zip(ts, ts[1:])) if len(ts) > 1 else 2 * max(ts[0], L - ts[0])
        hang = 2.5                                          # 케이블이 가장 낮은 곳과 노면 사이
        zt = [z if z is not None else d(t) + S * 0.1 + hang for z, t in zip(tops, ts)]
        for t, z in zip(ts, zt):
            self.tower(t, z)
        za = [d(ends[0]) + 0.5, *zt, d(ends[-1]) + 0.5]
        thick = _clamp(S / 900.0, 0.35, 1.1)
        self.free(ends[0], ends[-1])
        step = max(10.0, S / 40.0)
        for side in (-1, 1):
            pts: List[Tuple[float, int, float]] = []
            for i, (a, b) in enumerate(zip(ends, ends[1:])):
                l = b - a
                if l < 1.0:
                    continue
                n = max(4, int(round(l / step)))
                main = 0 < i < len(ends) - 2
                mid = (a + b) / 2
                sag = min(S / 9.0, (za[i] + za[i + 1]) / 2 - (d(mid) + hang)) if main else (S * 0.1) * (l / S) ** 2
                for k in range(n + 1):
                    f = k / n
                    s, z = a + l * f, za[i] + (za[i + 1] - za[i]) * f - 4 * max(0.0, sag) * f * (1 - f)
                    if k == 0 and pts:
                        continue
                    pts.append((s, side, z))
                    if 0 < k < n and z - d(s) > 1.5:
                        self.line(MEMBER, 0.2, [(s, side, d(s)), (s, side, z)])
            self.line(MEMBER, thick, pts)

    def cable_stayed(self, ts: List[float], tops: List[Optional[float]], anchors: List[float], known: bool) -> None:
        d = self.deck
        ends = self.cable_ends(ts, anchors, 0.6)
        for i, t in enumerate(ts):
            left, right = ends[i + 1] - ends[i], ends[i + 2] - ends[i + 1]
            # 이웃 주탑과는 가운데에서 만나고, 다리 끝 쪽은 끝까지
            reach = (left / 2 if i > 0 else left, right / 2 if i < len(ts) - 1 else right)
            own = max(reach) if (known and len(ts) > 1) or tops[i] is not None else min(max(reach), GUESS_REACH_M)
            h = (tops[i] - d(t)) if tops[i] is not None else max(18.0, own * 0.42)
            top = d(t) + h
            self.tower(t, top)
            self.free(t - min(reach[0], own), t + min(reach[1], own))
            n = int(_clamp(round(own / 14.0), 4, 14))
            for sign, r in ((-1, min(reach[0], own)), (1, min(reach[1], own))):
                for k in range(1, n + 1):
                    f = k / n                                # 먼 케이블일수록 높은 데서 내려옴
                    s = t + sign * r * 0.97 * f
                    for side in (-1, 1):
                        self.line(MEMBER, 0.25, [(t, side, top - h * (0.05 + 0.4 * (1 - f))), (s, side, d(s) + 0.4)])

    def truss(self, gaps: List[float]) -> None:
        L, d = self.ax.length, self.deck
        ends = list(gaps) if len(gaps) >= 2 else [0.0, *gaps, L]      # 양끝은 진입 고가일 수 있어 지점 사이만
        S = max(b - a for a, b in zip(ends, ends[1:]))
        big = len(gaps) >= 2 and S >= CANTILEVER_M
        s0, s1 = 0.0, L
        if big:                                              # 캔틸레버 트러스는 주경간과 그 양옆까지. 윤곽은 진입 고가까지 그려져 있기도 함
            a = next(a for a, b in zip(ends, ends[1:]) if b - a == S)
            s0, s1 = max(0.0, a - S * 0.4), min(L, a + S * 1.4)
            gaps = [g for g in gaps if s0 <= g <= s1]
            L = s1 - s0
        H = _clamp(S / 10.0 if gaps else L / 10.0, 6.0, 14.0)
        clear = self.deck((s0 + s1) / 2) - self.base((s0 + s1) / 2)
        if self.ax.double:
            lo = lambda s: self.ax.at(s, 4)                  # noqa: E731
            hi = lambda s: max(d(s), lo(s) + H)              # noqa: E731
        elif not big and clear >= H + 8.0:                   # 아래가 넉넉하면 노면 밑 트러스
            lo, hi = (lambda s: d(s) - 1.0 - H), (lambda s: d(s) - 1.0)
        else:
            lo, hi = d, (lambda s: d(s) + H)
        if big:                                              # 지점 위에서 높아지고 경간 가운데로 가며 낮아짐
            base_hi = hi
            hi = lambda s: base_hi(s) + S * 0.06 * max(max(0.0, 1 - abs(s - g) / (S * 0.3)) ** 1.5 for g in gaps)   # noqa: E731
        if gaps or L <= GUESS_TRUSS_M:                       # 받침을 모르는 긴 트러스는 앱의 교각을 그대로 둠
            self.free(s0, s1)
            for g in gaps:
                self.pier(g, lo(g) - 0.5)
        n = int(_clamp(round(L / (H * 1.1)), 4, 70))
        n += n % 2
        at = [s0 + L * k / n for k in range(n + 1)]
        thick = _clamp(H * 0.05, 0.4, 0.9) * (1.5 if big else 1.0)
        for side in (-1, 1):
            self.line(MEMBER, thick, [(s, side, hi(s)) for s in at])
            self.line(MEMBER, thick, [(s, side, lo(s)) for s in at])
            self.line(MEMBER, thick * 0.7, [(s, side, hi(s) if k % 2 else lo(s)) for k, s in enumerate(at)])
            for s in at:
                self.line(MEMBER, thick * 0.6, [(s, side, lo(s)), (s, side, hi(s))])
        for s in at:
            if hi(s) - d(s) > 5.5 or hi(s) < d(s):
                self.line(MEMBER, thick * 0.6, [(s, -1, hi(s)), (s, 1, hi(s))])

    def arch(self, gaps: List[float], sure: bool) -> None:
        L, d = self.ax.length, self.deck
        ends = [0.0, *gaps, L]
        if not gaps:
            m = max(1, round(L / ARCH_SPAN_M))
            ends = [L * i / m for i in range(m + 1)]
        for a, b in zip(ends, ends[1:]):
            S = b - a
            if S < MIN_LEN_M:
                continue
            clear = d((a + b) / 2) - min(self.base(a + S * k / 8) for k in range(1, 8))      # 골짜기에서 가장 낮은 곳
            under = clear >= max(4.0, S * DECK_ARCH)
            if not under and not sure and S < SHORT_ARCH_M:
                continue
            self.free(a, b)
            if a > 0:
                self.pier(a, self.ax.at(a, 4) - 1.5)
            rise = clear * 0.85 if under else _clamp(S / 6.0, 7.0, 70.0)
            rise = min(rise, S / 4.0)
            n = int(_clamp(round(S / 9.0), 8, 28))
            thick = _clamp(S / 130.0, 0.5, 2.0)
            z = (lambda f, s: d(s) - 1.5 - rise * (2 * f - 1) ** 2) if under else (lambda f, s: d(s) + 4 * rise * f * (1 - f))   # noqa: E731
            for side in (-1, 1):
                self.line(MEMBER, thick, [(a + S * k / n, side, z(k / n, a + S * k / n)) for k in range(n + 1)])
                for k in range(1, n):
                    s = a + S * k / n
                    if abs(z(k / n, s) - d(s)) > 1.5:
                        self.line(MEMBER, 0.3, [(s, side, d(s)), (s, side, z(k / n, s))])
            for k in range(1, n):
                s = a + S * k / n
                if z(k / n, s) - d(s) > 6.5:
                    self.line(MEMBER, thick * 0.6, [(s, -1, z(k / n, s)), (s, 1, z(k / n, s))])


def _default_towers(kind: int, L: float) -> List[float]:
    """주탑 자리를 모를 때: 짧으면 하나, 길면 옆 경간 : 가운데 경간의 보통 비"""
    if L < 180.0:
        return [L * 0.5]
    side = 0.2 if kind == SUSPENSION else 0.24
    return [L * side, L * (1 - side)]


def _cluster(us: List[Tuple[float, Optional[float]]], gap: float) -> List[Tuple[float, Optional[float]]]:
    out: List[List[Tuple[float, Optional[float]]]] = []
    for q in sorted(us, key=lambda q: q[0]):
        if out and q[0] - out[-1][-1][0] <= gap:
            out[-1].append(q)
        else:
            out.append([q])
    return [(sum(u for u, _ in g) / len(g), max((h for _, h in g if h), default=None)) for g in out]


def build(
    edges: Sequence,
    outlines: Sequence[Tuple[int, List[Tuple[float, float]], Optional[float]]],
    supports: Sequence[Tuple[str, float, float, Optional[float]]],
    ground: Callable[[float, float], Optional[float]],
    ref_lat: float,
    flag_tunnel: int,
    flag_bridge: int,
) -> Tuple[List[Line], Dict[int, int]]:
    """
    edges: 푼 도로 조각(위도 · 경도 · 높이). outlines: (형식, [(위도, 경도)], 적힌 높이 m). supports: (종류, 위도, 경도, 높이 m).
    돌려주는 것: 부재들, 형식별 다리 수. 세운 조각은 bridge_struct 를 0 으로 바꿉니다.
    """
    m_lat, m_lon = 110574.0, 111320.0 * max(0.1, math.cos(math.radians(ref_lat)))
    fixes = [(f["lon"] * m_lon, f["lat"] * m_lat, f) for f in _load_fixes()]

    grid: Dict[Tuple[int, int], List[_Sample]] = defaultdict(list)
    own: Dict[int, List[_Sample]] = {}
    for ei, e in enumerate(edges):
        if e.flags & flag_tunnel or not (e.flags & flag_bridge or e.layer >= 1) or len(e.pts) < 2:
            continue
        mine: List[_Sample] = []
        for p, q in zip(e.pts, e.pts[1:]):
            if p[2] is None or q[2] is None:
                continue
            x0, y0, x1, y1 = p[1] * m_lon, p[0] * m_lat, q[1] * m_lon, q[0] * m_lat
            l = math.hypot(x1 - x0, y1 - y0)
            if l < 0.05:
                continue
            n = max(1, int(math.ceil(l / SAMPLE_M)))
            for k in range(n + 1):
                f = k / n
                mine.append(_Sample(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, p[2] + (q[2] - p[2]) * f, e.width_m / 2, (x1 - x0) / l, (y1 - y0) / l, ei))
        if mine:
            own[ei] = mine
            for s in mine:
                grid[(int(s.x // 50), int(s.y // 50))].append(s)

    lines: List[Line] = []
    count: Dict[int, int] = defaultdict(int)
    was = {ei: edges[ei].bridge_struct for ei in own}
    raised: set = set()

    def raise_one(kind: int, samples: List[_Sample], sure: bool, height: Optional[float] = None) -> bool:
        ax = _Axis(samples)
        if not ax.ok or ax.length < MIN_LEN_M:
            return False
        known: dict = {}
        for fx, fy, f in fixes:                              # 지도에 형식 · 경간이 없거나 틀린 다리
            s = ax.u_of(fx, fy) - ax.u0
            if 0 <= s <= ax.length and abs(-(fx - ax.ox) * ax.uy + (fy - ax.oy) * ax.ux - (ax.at(s, 1) + ax.at(s, 2)) / 2) < 60:
                known, kind = f, parse_kind(f.get("structure")) or kind
        posts: Dict[str, List[Tuple[float, Optional[float]]]] = {"pylon": [], "pier": [], "abutment": []}
        for what, la, lo, h in supports:
            x, y = lo * m_lon, la * m_lat
            s = ax.u_of(x, y) - ax.u0
            if not -15 <= s <= ax.length + 15:
                continue
            v = -(x - ax.ox) * ax.uy + (y - ax.oy) * ax.ux
            if ax.at(s, 1) - 18 <= v <= ax.at(s, 2) + 18:
                posts[what].append((_clamp(s, 0.0, ax.length), h))
        if "mainSpanM" in known:
            half = known["mainSpanM"] / 2
            mid = _clamp(ax.u_of(known["lon"] * m_lon, known["lat"] * m_lat) - ax.u0, half, max(half, ax.length - half))
            posts["pylon"], posts["pier"] = [(mid - half, known.get("towerM")), (mid + half, known.get("towerM"))], []
        fr = _Frame(ax, m_lat, m_lon, ground)
        if kind in CABLES:
            inner = lambda q, gap: [t for t in _cluster(q, gap) if ax.length * 0.04 < t[0] < ax.length * 0.96]      # noqa: E731
            piers = inner(posts["pier"], 30.0)
            tw = inner(posts["pylon"], 25.0) or ([(t, None) for t, _ in piers] if 1 <= len(piers) <= 2 else []) or [(t, None) for t in _default_towers(kind, ax.length)]
            tw = [(t, h or height) for t, h in tw]            # 윤곽에 적힌 높이는 주탑 꼭대기까지
            ts = [t for t, _ in tw]
            tops = [fr.base(t) + h if h and fr.base(t) + h > fr.deck(t) + 8 else None for t, h in tw]
            anchors = [t for t, _ in _cluster(posts["abutment"], 25.0)]
            if kind == SUSPENSION:
                fr.suspension(ts, tops, anchors)
            else:
                fr.cable_stayed(ts, tops, anchors, bool(posts["pylon"] or posts["pier"]))
        else:
            gaps = [t for t, _ in _cluster(posts["pier"] + posts["pylon"], 15.0) if ax.length * 0.06 < t < ax.length * 0.94]
            if kind == TRUSS:
                fr.truss(gaps)
            else:
                fr.arch(gaps, sure)
        raised.update(ax.edges)
        for s in ax.keep:
            s.used = True
        for ei in ax.edges:
            edges[ei].bridge_struct = 0
        if fr.out:
            lines.extend(fr.out)
            count[kind] += 1
        return True

    # 1) 다리 윤곽에 적힌 형식
    for kind, ll, height in outlines:
        ring = [(lo * m_lon, la * m_lat) for la, lo in ll]
        if kind == 0 or len(ring) < 4:
            continue
        xs, ys = [p[0] for p in ring], [p[1] for p in ring]
        got = [s for ix in range(int(min(xs) // 50), int(max(xs) // 50) + 1) for iy in range(int(min(ys) // 50), int(max(ys) // 50) + 1)
               for s in grid.get((ix, iy), ()) if not s.used and _inside(ring, s.x, s.y)]
        if got:
            raise_one(kind, got, False, height)

    # 2) 도로 선에 적힌 형식: 이어지거나 나란히 붙은 조각을 한 다리로
    tagged = [ei for ei in own if was[ei]]
    root = {ei: ei for ei in tagged}

    def find(i: int) -> int:
        while root[i] != i:
            root[i] = root[root[i]]
            i = root[i]
        return i

    for ei in tagged:
        for s in own[ei][::3]:
            cx, cy = int(s.x // 50), int(s.y // 50)
            for ix in (cx - 1, cx, cx + 1):
                for iy in (cy - 1, cy, cy + 1):
                    for o in grid.get((ix, iy), ()):
                        if o.ei in root and o.ei != ei and was[o.ei] == was[ei] and abs(o.dx * s.dx + o.dy * s.dy) >= ALONG_COS \
                                and math.hypot(o.x - s.x, o.y - s.y) <= o.hw + s.hw + JOIN_GAP_M:
                            root[find(o.ei)] = find(ei)
    groups: Dict[int, List[int]] = defaultdict(list)
    for ei in tagged:
        groups[find(ei)].append(ei)
    for ids in groups.values():
        if any(ei in raised for ei in ids):                  # 윤곽으로 이미 세운 다리
            for ei in ids:
                edges[ei].bridge_struct = 0
            continue
        raise_one(was[ids[0]], [s for ei in ids for s in own[ei]], True)
    return lines, dict(count)
