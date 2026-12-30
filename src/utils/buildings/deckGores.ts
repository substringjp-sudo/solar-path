/**
 * deckGores.ts — 도로면 속에 갇힌 작은 구멍 메우기.
 *
 * 램프가 여럿 붙었다 갈라지면 사방이 차도로 둘러싸인 조각이 남습니다. 어느 두 도로 사이인지 길을 따라가며 정하면
 * 갈림점을 걸친 조각을 놓치므로, 위에서 본 칸에 차도를 칠하고 갇힌 빈 칸 덩어리를 찾습니다.
 * 메운 덩어리는 노면 조각이 되고, 둘레의 난간 · 옆벽은 엽니다.
 */
import type { DeckRibbon } from './deckRibbons';

const CELL_M = 0.5;
const BLOCK = 32;
/** 메우는 가장 넓은 덩어리(m²)와 평균 폭(m) — 이보다 크면 실제 교통섬 · 녹지 */
const HOLE_AREA_M2 = 120;
const HOLE_WIDTH_M = 4;
/** 둘레 노면의 높이 차가 이보다 크면 위아래로 갈라진 길 */
const HOLE_LEVEL_M = 2.5;
/** 앞뒤가 열렸을 때 걷는 난간 토막의 길이 */
const STUB_M = 4;
/** 이웃 차도 밑으로 밀어 넣는 칸 수 */
const TUCK_CELLS = 2;
/** 조각 한 장의 길이(칸) */
const RUN_CELLS = 8;

/** 메운 조각 한 장: 네 귀(반시계)의 자리와 노면 높이 · 땅에서 띄운 높이 */
export type GoreQuad = { x: number; z: number; y: number; lift: number }[];
type GroundStrip = { pts: readonly { x: number; z: number }[]; elevM?: readonly number[] | null; widthM: number };

const EMPTY = 0, GROUND = 1, DECK = 2, OUTSIDE = 3, SEEN = 4, FILLED = 5;
interface Block { y: Float32Array; lift: Float32Array; kind: Uint8Array }

/** 위에서 본 칸: 무엇이 덮는가 · 노면 높이 · 땅에서 띄운 높이. 칠한 구획만 가짐 */
class Paint {
  private readonly blocks = new Map<number, Block>();
  private lastKey = NaN;
  private last: Block | undefined;
  /** 칸 (i, j) 의 구획. 구획 안 번호는 at(i, j) */
  block(i: number, j: number, make = false): Block | undefined {
    const key = ((i >> 5) + 32768) * 65536 + (j >> 5) + 32768;
    if (key !== this.lastKey) { this.lastKey = key; this.last = this.blocks.get(key); }
    if (!this.last && make) {
      this.last = { y: new Float32Array(BLOCK * BLOCK), lift: new Float32Array(BLOCK * BLOCK), kind: new Uint8Array(BLOCK * BLOCK) };
      this.blocks.set(key, this.last);
    }
    return this.last;
  }
  /** 볼록 사각형을 칠함(열어 둔 구획에만) */
  quad(q: readonly (readonly [number, number])[], y: number, lift: number, kind: number): void {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, area = 0;
    for (let k = 0; k < 4; k++) {
      const p = q[k], n = q[(k + 1) & 3];
      x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]);
      area += p[0] * n[1] - n[0] * p[1];
    }
    const sg = area < 0 ? -1 : 1, i1 = Math.floor(x1 / CELL_M);
    for (let j = Math.floor(z0 / CELL_M); j <= Math.floor(z1 / CELL_M); j++) {
      // 이 줄에서 사각형 안에 드는 x 구간
      const z = (j + 0.5) * CELL_M;
      let lo = x0, hi = x1, out = false;
      for (let k = 0; k < 4 && !out; k++) {
        const p = q[k], n = q[(k + 1) & 3], ex = (n[0] - p[0]) * sg, ez = (n[1] - p[1]) * sg, c = ex * (z - p[1]) + ez * p[0];   // c − ez·x ≥ 0
        if (ez > 1e-9) hi = Math.min(hi, c / ez); else if (ez < -1e-9) lo = Math.max(lo, c / ez); else if (c < -1e-9) out = true;
      }
      if (out) continue;
      for (let i = Math.max(Math.floor(x0 / CELL_M), Math.ceil(lo / CELL_M - 0.5)); i <= i1 && (i + 0.5) * CELL_M <= hi; i++) {
        const b = this.block(i, j);
        if (!b) continue;
        const s = at(i, j);
        if (b.kind[s] !== EMPTY && (kind === OUTSIDE || b.y[s] >= y)) continue;
        b.kind[s] = kind; b.y[s] = y; b.lift[s] = lift;
      }
    }
  }
}
const at = (i: number, j: number) => ((j & 31) << 5) | (i & 31);

const id = (i: number, j: number) => (i + 1048576) * 2097152 + j + 1048576;
const AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

/** 갇힌 구멍을 찾아 메울 조각을 돌려주고, 그 둘레의 가장자리를 엽니다(ribbons 의 open 을 고침). */
export function fillDeckHoles(ribbons: readonly (DeckRibbon | null)[], ground: readonly GroundStrip[], isRail: (di: number) => boolean = () => false): GoreQuad[] {
  const paint = new Paint();
  const edge = (r: DeckRibbon, k: number, off: number): [number, number] => [r.pts[k].x + r.side[k].x * off, r.pts[k].z + r.side[k].z * off];
  const midY = (r: DeckRibbon, k: number) => (r.absElevM![k] + r.fix[k * 3 + 1]);
  // 이웃 차도와 나란한 가장자리 둘레의 구획만 봄
  type Seed = [r: DeckRibbon, q: 0 | 1, k: number, i: number, j: number];
  const seeds: Seed[] = [];
  const roads = ribbons.filter((r, di) => r && !isRail(di)), rails = ribbons.filter((r, di) => r && isRail(di));
  for (const r of roads) if (r?.absElevM) for (const q of [0, 1] as const) for (let k = 1; k < r.n; k++) {
    if (!r.beside[q][k] || r.buried[k]) continue;
    const sg = q ? 1 : -1, a = edge(r, k - 1, sg * (r.half[q].w[k - 1] + CELL_M)), b = edge(r, k, sg * (r.half[q].w[k] + CELL_M));
    const i = Math.floor((a[0] + b[0]) / 2 / CELL_M), j = Math.floor((a[1] + b[1]) / 2 / CELL_M);
    seeds.push([r, q, k, i, j]);
    if (r.open[q][k]) continue;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) paint.block(i + di * BLOCK, j + dj * BLOCK, true);
  }
  if (!seeds.length) { dropStubs(roads); return []; }
  // 철길은 차도가 아님 — 닿은 틈은 메우지 않음
  for (const [kind, list] of [[DECK, roads], [OUTSIDE, rails]] as const) for (const r of list) if (r?.absElevM) for (let k = 1; k < r.n; k++) {
    if (r.buried[k] || !paint.block(Math.floor(r.pts[k].x / CELL_M), Math.floor(r.pts[k].z / CELL_M)) && !paint.block(Math.floor(r.pts[k - 1].x / CELL_M), Math.floor(r.pts[k - 1].z / CELL_M))) continue;
    paint.quad(
      [edge(r, k - 1, -r.half[0].w[k - 1]), edge(r, k - 1, r.half[1].w[k - 1]), edge(r, k, r.half[1].w[k]), edge(r, k, -r.half[0].w[k])],
      (midY(r, k - 1) + midY(r, k)) / 2, ((r.lifts?.[k - 1] ?? 0) + (r.lifts?.[k] ?? 0)) / 2, kind,
    );
  }
  for (const g of ground) if (g.elevM) for (let k = 1; k < g.pts.length; k++) {
    const a = g.pts[k - 1], b = g.pts[k], l = Math.hypot(b.x - a.x, b.z - a.z);
    if (l < 1e-3) continue;
    // 긴 토막은 나눠서 — 높이가 한 값이라
    const m = Math.ceil(l / 12), nx = (-(b.z - a.z) / l) * g.widthM * 0.5, nz = ((b.x - a.x) / l) * g.widthM * 0.5;
    for (let q = 0; q < m; q++) {
      const f0 = q / m, f1 = (q + 1) / m, px = a.x + (b.x - a.x) * f0, pz = a.z + (b.z - a.z) * f0, qx = a.x + (b.x - a.x) * f1, qz = a.z + (b.z - a.z) * f1;
      if (!paint.block(Math.floor(px / CELL_M), Math.floor(pz / CELL_M)) && !paint.block(Math.floor(qx / CELL_M), Math.floor(qz / CELL_M))) continue;
      paint.quad([[px - nx, pz - nz], [px + nx, pz + nz], [qx + nx, qz + nz], [qx - nx, qz - nz]], g.elevM[k - 1] + (g.elevM[k] - g.elevM[k - 1]) * (f0 + f1) * 0.5, 0, GROUND);
    }
  }

  // 닫힌 가장자리 바로 바깥 칸에서 시작해 빈 칸을 따라 퍼짐. 넓이를 넘으면 바깥(다음에 닿아도 곧 멈춤)
  const limit = Math.ceil(HOLE_AREA_M2 / (CELL_M * CELL_M)), out: GoreQuad[] = [];
  const flood = (si: number, sj: number) => {
    const cells: [number, number][] = [[si, sj]], sb = paint.block(si, sj)!;
    sb.kind[at(si, sj)] = SEEN;
    let closed = true, rim = 0, lo = Infinity, hi = -Infinity;
    for (let c = 0; c < cells.length && closed; c++) for (const [di, dj] of AROUND) {
      const i = cells[c][0] + di, j = cells[c][1] + dj, b = paint.block(i, j), s = at(i, j);
      if (!b || b.kind[s] === OUTSIDE || cells.length > limit) { closed = false; break; }
      if (b.kind[s] === EMPTY) { b.kind[s] = SEEN; cells.push([i, j]); } else if (b.kind[s] !== SEEN) { rim++; lo = Math.min(lo, b.y[s]); hi = Math.max(hi, b.y[s]); }
    }
    // 넓이 ÷ 둘레의 두 배 = 평균 폭
    const fill = closed && hi - lo <= HOLE_LEVEL_M && (2 * cells.length * CELL_M) / rim <= HOLE_WIDTH_M;
    if (fill) out.push(...patch(paint, cells));
    for (const [i, j] of cells) paint.block(i, j)!.kind[at(i, j)] = fill ? FILLED : OUTSIDE;
  };
  for (const [r, q, k, i, j] of seeds) {
    const b = paint.block(i, j), s = at(i, j);
    if (!b) continue;
    if (b.kind[s] === EMPTY) flood(i, j);
    if (b.kind[s] === FILLED) r.open[q][k] = 1;
  }
  dropStubs(roads);
  return out;
}

/** 앞뒤가 열린 짧은 난간 토막은 차도 위에 홀로 남으므로 엶 */
function dropStubs(roads: readonly (DeckRibbon | null)[]): void {
  for (const r of roads) if (r) for (const q of [0, 1] as const) {
    if (r.half[q].joined) continue;
    let from = -1;   // 마지막으로 열린 마디
    for (let k = 1; k < r.n; k++) {
      if (!r.open[q][k] && !r.buried[k]) continue;
      if (from > 0 && k - from > 1 && r.along[k - 1] - r.along[from] < STUB_M) r.open[q].fill(1, from + 1, k);
      from = k;
    }
  }
}

/** 빈 칸 덩어리를 둘레 노면 높이로 고르게 이어 조각으로. 이웃 차도 밑으로 TUCK_CELLS 만큼 넓힘 */
function patch(paint: Paint, cells: readonly [number, number][]): GoreQuad[] {
  const y = new Map<number, number>(), lift = new Map<number, number>(), all: [number, number][] = [...cells];
  const hole = new Set(cells.map(([i, j]) => id(i, j)));
  let ring = all;
  for (let t = 0; t < TUCK_CELLS; t++) {
    const next: [number, number][] = [];
    for (const [i, j] of ring) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const k = id(i + a, j + b), g = paint.block(i + a, j + b), s = at(i + a, j + b);
      if (!g || hole.has(k) || y.has(k) || (g.kind[s] !== DECK && g.kind[s] !== GROUND)) continue;
      y.set(k, g.y[s]); lift.set(k, g.lift[s]);
      next.push([i + a, j + b]);
    }
    all.push(...next);
    ring = next;
  }
  const rimY = [...y.values()], mean = (v: number[]) => v.reduce((p, c) => p + c, 0) / Math.max(1, v.length);
  const y0 = mean(rimY), l0 = mean([...lift.values()]);
  for (const k of hole) { y.set(k, y0); lift.set(k, l0); }
  for (let pass = 0; pass < 16; pass++) for (const [i, j] of cells) for (const m of [y, lift]) {
    let s = 0, n = 0;
    for (const [a, b] of AROUND) { const v = m.get(id(i + a, j + b)); if (v !== undefined) { s += v; n++; } }
    if (n) m.set(id(i, j), s / n);
  }
  // 귀의 높이 = 닿는 칸들의 평균
  const corner = (i: number, j: number) => {
    let sy = 0, sl = 0, n = 0;
    for (const a of [-1, 0]) for (const b of [-1, 0]) { const k = id(i + a, j + b), v = y.get(k); if (v !== undefined) { sy += v; sl += lift.get(k)!; n++; } }
    return { x: i * CELL_M, z: j * CELL_M, y: sy / n, lift: sl / n };
  };
  const out: GoreQuad[] = [], rows = new Map<number, number[]>();
  for (const [i, j] of all) { const r = rows.get(j); if (r) r.push(i); else rows.set(j, [i]); }
  for (const [j, is] of rows) {
    is.sort((a, b) => a - b);
    for (let a = 0; a < is.length;) {
      let b = a;
      while (b + 1 < is.length && is[b + 1] === is[b] + 1 && is[b + 1] % RUN_CELLS !== 0) b++;
      out.push([corner(is[a], j), corner(is[a], j + 1), corner(is[b] + 1, j + 1), corner(is[b] + 1, j)]);
      a = b + 1;
    }
  }
  return out;
}
