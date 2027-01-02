/**
 * platformSeat.ts — 승강장의 높이를 옆 선로에 맞춥니다.
 *
 * 구운 도로 자료의 승강장 높이는 정점마다 땅 높이를 읽은 것이라, 도로 다리 아래를 지나는 승강장은 그 자리만 다리 높이로 솟아
 * 승강장과 지붕이 도로를 덮었습니다(2027-01-01 오차노미즈역 11 m → 18.5 m). 승강장은 선로를 따라가므로 선로 높이를 씁니다.
 * 정점마다 닿는 선로가 달라 높이가 들쭉날쭉하므로(오사카역 39 % 꺾임) 한 승강장은 곧은 한 면으로 맞춥니다.
 */
import type { RoadPropLine, XZ } from './bridgeDecks';

export interface SeatRail { pts: readonly XZ[]; absElevM: readonly number[] }

/** 정점에서 선로 중심까지(m): 승강장 폭 + 차량 반폭. 섬식 승강장의 두 선로가 모두 들어 평균이 됨 */
const REACH_M = 10;
/** 겹층 역에서 다른 층 선로를 거르는 높이 차(m) — 층 사이는 5 m 이상 */
const LEVEL_M = 4;
/** 선로를 못 찾은 승강장에서 허용하는 기울기. 철도 최급 구배 35 ‰ */
const GRADE = 0.035;
/** 둘레 상자가 이 안에서 같으면 같은 승강장(m). 구운 점이 12 m 간격이라 사본끼리 1.5 m 까지 어긋나고, 다른 승강장은 선로를 사이에 둬 5 m 넘게 떨어짐 */
const SAME_M = 3;
const CELL_M = 64;

export function seatPlatforms(lines: RoadPropLine[], rails: readonly SeatRail[]): RoadPropLine[] {
  if (!lines.some((l) => l.kind === 'platform')) return lines;
  lines = dropTwins(lines);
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
    if (z.some((v) => v !== null)) return { ...l, absElevM: straight(l.pts, z) };
    // 선로 자료가 없으면 낮은 쪽에서 철도 구배로 이어지는 높이까지만(다리 높이로 솟은 정점을 깎음)
    return { ...l, absElevM: l.absElevM.map((v, i) => v === null ? null : l.pts.reduce((m, q, j) => {
      const w = l.absElevM[j];
      return w === null ? m : Math.min(m, w + GRADE * Math.hypot(q.x - l.pts[i].x, q.z - l.pts[i].z) + (i === j ? 0 : 0.5));
    }, v)) };
  });
}

/** 같은 승강장이 두 번 든 것을 하나로. 굽기가 닫힌 선을 선 · 면으로 두 번 담았고, 타일 경계에서도 겹침. 제 층을 아는(onDeck) 쪽을 남김 */
function dropTwins(lines: RoadPropLine[]): RoadPropLine[] {
  const box = lines.map((l) => (l.kind === 'platform'
    ? l.pts.reduce((b, p) => [Math.min(b[0], p.x), Math.max(b[1], p.x), Math.min(b[2], p.z), Math.max(b[3], p.z)], [Infinity, -Infinity, Infinity, -Infinity]) : null));
  const better = (i: number, j: number) => (lines[i].onDeck === lines[j].onDeck ? i < j : lines[i].onDeck);
  return lines.filter((_, i) => !box[i] || !lines.some((_, j) => j !== i && box[j] && box[i]!.every((v, k) => Math.abs(v - box[j]![k]) < SAME_M) && better(j, i)));
}

/** 선로에서 읽은 높이들을 지나는 곧은 선(Theil–Sen: 몇 점이 다른 선로에 걸려도 안 흔들림). 기울기는 철도 구배까지 */
function straight(pts: readonly XZ[], z: readonly (number | null)[]): number[] {
  const n = pts.length, cx = pts.reduce((s, p) => s + p.x, 0) / n, cz = pts.reduce((s, p) => s + p.z, 0) / n;
  let xx = 0, xz = 0, zz = 0;
  for (const p of pts) { const x = p.x - cx, y = p.z - cz; xx += x * x; xz += x * y; zz += y * y; }
  const ang = 0.5 * Math.atan2(2 * xz, xx - zz), ux = Math.cos(ang), uz = Math.sin(ang);
  const u = pts.map((p) => (p.x - cx) * ux + (p.z - cz) * uz), known = z.flatMap((v, i) => (v === null ? [] : [i])), slopes: number[] = [];
  for (const i of known) for (const j of known) if (u[j] - u[i] > 10) slopes.push((z[j]! - z[i]!) / (u[j] - u[i]));
  const mid = (a: number[]) => a.sort((p, q) => p - q)[a.length >> 1];
  const k = slopes.length ? Math.max(-GRADE, Math.min(GRADE, mid(slopes))) : 0, base = mid(known.map((i) => z[i]! - k * u[i]));
  return u.map((v) => base + k * v);
}
