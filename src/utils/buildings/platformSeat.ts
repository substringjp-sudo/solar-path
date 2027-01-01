/**
 * platformSeat.ts — 승강장의 높이를 옆 선로에 맞춥니다.
 *
 * 구운 도로 자료의 승강장 높이는 정점마다 땅 높이를 읽은 것이라, 도로 다리 아래를 지나는 승강장은 그 자리만 다리 높이로 솟아
 * 승강장과 지붕이 도로를 덮었습니다(2027-01-01 오차노미즈역 11 m → 18.5 m). 승강장은 선로를 따라가므로 선로 높이를 씁니다.
 */
import type { RoadPropLine, XZ } from './bridgeDecks';

export interface SeatRail { pts: readonly XZ[]; absElevM: readonly number[] }

/** 정점에서 선로 중심까지(m): 승강장 폭 + 차량 반폭. 섬식 승강장의 두 선로가 모두 들어 평균이 됨 */
const REACH_M = 10;
/** 겹층 역에서 다른 층 선로를 거르는 높이 차(m) — 층 사이는 5 m 이상 */
const LEVEL_M = 4;
/** 선로를 못 찾은 승강장에서 허용하는 기울기. 철도 최급 구배 35 ‰ */
const GRADE = 0.035;
const CELL_M = 64;

export function seatPlatforms(lines: RoadPropLine[], rails: readonly SeatRail[]): RoadPropLine[] {
  if (!lines.some((l) => l.kind === 'platform')) return lines;
  const grid = new Map<number, [number, number][]>();
  const keyOf = (i: number, j: number) => (i + 4096) * 8192 + (j + 4096);
  rails.forEach((r, ri) => {
    for (let k = 1; k < r.pts.length; k++) {
      const a = r.pts[k - 1], b = r.pts[k];
      const i1 = Math.floor((Math.max(a.x, b.x) + REACH_M) / CELL_M), j1 = Math.floor((Math.max(a.z, b.z) + REACH_M) / CELL_M);
      for (let i = Math.floor((Math.min(a.x, b.x) - REACH_M) / CELL_M); i <= i1; i++) {
        for (let j = Math.floor((Math.min(a.z, b.z) - REACH_M) / CELL_M); j <= j1; j++) {
          const q = grid.get(keyOf(i, j));
          if (q) q.push([ri, k]); else grid.set(keyOf(i, j), [[ri, k]]);
        }
      }
    }
  });
  /** 그 자리 둘레 선로들의 높이(선로마다 가장 가까운 점 하나) */
  const near = (p: XZ): number[] => {
    const best = new Map<number, [number, number]>();
    for (const [ri, k] of grid.get(keyOf(Math.floor(p.x / CELL_M), Math.floor(p.z / CELL_M))) ?? []) {
      const r = rails[ri], a = r.pts[k - 1], b = r.pts[k], ex = b.x - a.x, ez = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * ex + (p.z - a.z) * ez) / (ex * ex + ez * ez || 1)));
      const d = Math.hypot(p.x - a.x - ex * t, p.z - a.z - ez * t);
      if (d <= REACH_M && d < (best.get(ri)?.[0] ?? Infinity)) best.set(ri, [d, r.absElevM[k - 1] * (1 - t) + r.absElevM[k] * t]);
    }
    return [...best.values()].map((v) => v[1]);
  };
  return lines.map((l) => {
    if (l.kind !== 'platform') return l;
    const own = l.absElevM.filter((v): v is number => v !== null).sort((a, b) => a - b);
    const mid = own.length ? own[own.length >> 1] : null;
    const z = l.pts.map((p) => {
      const h = near(p).filter((v) => mid === null || Math.abs(v - mid) < LEVEL_M);
      return h.length ? h.reduce((s, v) => s + v, 0) / h.length : null;
    });
    if (z.some((v) => v !== null)) return { ...l, absElevM: z.map((v, i) => v ?? nearest(l.pts, z, i)) };
    // 선로 자료가 없으면 낮은 쪽에서 철도 구배로 이어지는 높이까지만(다리 높이로 솟은 정점을 깎음)
    return { ...l, absElevM: l.absElevM.map((v, i) => v === null ? null : l.pts.reduce((m, q, j) => {
      const w = l.absElevM[j];
      return w === null ? m : Math.min(m, w + GRADE * Math.hypot(q.x - l.pts[i].x, q.z - l.pts[i].z) + (i === j ? 0 : 0.5));
    }, v)) };
  });
}

function nearest(pts: readonly XZ[], z: readonly (number | null)[], i: number): number {
  let best = Infinity, out = 0;
  for (let j = 0; j < pts.length; j++) {
    const v = z[j], d = Math.hypot(pts[j].x - pts[i].x, pts[j].z - pts[i].z);
    if (v !== null && d < best) { best = d; out = v; }
  }
  return out;
}
