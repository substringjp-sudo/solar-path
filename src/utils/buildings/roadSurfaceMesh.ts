/**
 * roadSurfaceMesh.ts — 땅 위 도로를 그래프에서 바로 만드는 메시. 가까이는 교차로 · 보도 · 연석까지, 멀수록 단순한 리본(`farRoadMesh.ts`).
 *
 * 1. 가까운 고리(0 ~ ROAD_NEAR_M): 체인마다 [보도 | 차도 | 보도] 리본, 갈림목마다 차도 다각형과 둥근 모퉁이.
 *    높이는 땅 다듬기(`road_grade_bake.h`)가 정한 노면 줄에서 읽고, 줄이 없으면 그 자리 땅에 붙입니다.
 * 2. 차선 · 정지선 · 횡단보도는 정점에 실은 자료(가로 자리, 교차로까지 거리, 차로 수, 일방통행)로 셰이더가 그립니다 — 칠한 그림은 없습니다.
 */
import { laneField } from './roadLampAlign';
import { buildRoadGraph, type GroundRoadEdge, type RoadChain, type RoadGraph, type RoadXZ } from './roadGraph';
import type { ViewCells } from '../terrain/viewCells';
import { isRailClass } from '../terrain/rdn1TileCodec';

/**
 * 정점 한 개(8 float):
 * [0..3] 동, 남, 높이(m, ROAD_DRAPE_T 보다 작으면 땅에 붙임 = −10000 + 띄움), 조각 크기(m) + 깊이 층 × ROAD_LAYER
 * [4..7] 가로 자리(m, + = 진행 방향 오른쪽), 교차로 어귀까지 거리 또는 옆 방향 각(먼 리본), 차도 반폭(m), 코드
 */
export const ROAD_FLOATS = 8;
export const ROAD_LAYER = 1024;
export const ROAD_DRAPE_T = -5000;
export const ROAD_DRAPE_BASE = -10000;
/** 땅에 붙인 먼 길 중 다리: 띄움이 ROAD_SPAN_T 를 넘으면 셰이더가 물 위에서만 수면 + ROAD_SPAN_M 로 띄움(땅에서는 보통 길처럼 땅에 붙음) */
export const ROAD_SPAN_M = 7;
export const ROAD_SPAN_T = 4;
/** 코드 비트. 차로 수는 LANES × n (0 ~ 7). */
export const ROAD_CODE = {
  TOP: 1, WALK: 2, JUNCTION: 4, LANES: 8, ONEWAY: 64, YELLOW: 128,
  APPROACH_POS: 256, APPROACH_NEG: 512, CROSS: 1024, STOP: 2048, OPEN_POS: 4096, OPEN_NEG: 8192, FAR: 16384, RAIL: 32768,
} as const;
/** 도로 밑 땅을 노면보다 낮추는 깊이(m) — 땅 메시가 노면을 뚫지 않을 만큼 */
const CUT_M = 0.2;
/** 노면 높이를 푸는 거리(m). 고도가 촘촘한 자료만으로 정해지는 안쪽이라야 땅과 맞습니다. */
const SOLVE_REACH_M = 1100;
/** 가까운 고리의 바깥 끝 */
export const ROAD_NEAR_M = 1060;
/** 도시 지도 · 도로를 다시 받는 이동 거리(m, 두 엔진 공통). 눈 앞 360 m 는 늘 차선이 있는 가까운 도로가 되게 ROAD_NEAR_M 보다 짧아야 함 */
export const URBAN_RELOAD_M = ROAD_NEAR_M - 360;
/** 노면 줄 요청 기록(packRoads 앞에 붙임): [자리 채움, 깎는 깊이, 거리, 보도 폭] */
export const ROAD_SOLVE_HEADER: readonly number[] = [0, CUT_M, SOLVE_REACH_M, 3.5];
/** 보도 높이(m)와, 멀어지며 낮아지는 구간 */
const RAISE_M = 0.12, RAISE_IN_M = 280, RAISE_OUT_M = 400;
const FINE_M = 6, STEP_M = 10;
/** 옹벽 깊이(m) */
const WALL_M = 12;
/** 땅에 붙이는 노면의 띄움(m) */
const DRAPE_LIFT_M = 0.1;
/** 안쪽으로 들어갈 수 있는 교차로 반경의 한도(m) */
const MAX_TRIM_M = 32;

export interface BuildingApronInput {
  footprints: readonly Float32Array[];
  water?: Uint8Array;
  waterSize?: number;
  waterHalfM?: number;
  waterHi?: { data: Uint8Array; size: number; halfM: number };
}

/** 정점은 meshVerts.ts 의 정수 짜임 */
export interface RoadMesh { vertices: Int16Array; /** 땅 칸 순서 */ indices: Uint32Array; cells: ViewCells }
export interface RoadBlocker { pts: readonly RoadXZ[]; halfM: number; lifts?: readonly number[] }
export interface RoadSurfaceInput {
  edges: readonly GroundRoadEdge[];
  /** C++ 가 돌려준 노면 줄 [동, 남, 높이, 반폭(음수 = 끝)] */
  heights?: Float32Array | null;
  yellow: boolean;
  leftDrive: boolean;
  /** 땅에 닿은 상판(램프 어귀 등) — 그 차도 위로는 보도를 놓지 않음 */
  decks?: readonly RoadBlocker[];
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** 가까운 고리의 삼각형 변 길이 한도(m): 관측자 둘레는 촘촘히 */
const cellAt = (x: number, z: number) => clamp(6 + (Math.hypot(x, z) - 150) / 60, 6, 14);

/** 정점 · 색인을 모으는 그릇(모자라면 두 배로 늘림). */
export class RoadMeshWriter {
  private v = new Float32Array(1 << 17);
  private idx = new Uint32Array(1 << 16);
  private nv = 0;
  private ni = 0;
  put(x: number, z: number, h: number, size: number, a: number, b: number, c: number, code: number): number {
    if (this.nv + ROAD_FLOATS > this.v.length) { const g = new Float32Array(this.v.length * 2); g.set(this.v); this.v = g; }
    const o = this.nv, v = this.v;
    v[o] = x; v[o + 1] = z; v[o + 2] = h; v[o + 3] = size; v[o + 4] = a; v[o + 5] = b; v[o + 6] = c; v[o + 7] = code;
    this.nv = o + ROAD_FLOATS;
    return o / ROAD_FLOATS;
  }
  tri(a: number, b: number, c: number): void {
    if (this.ni + 3 > this.idx.length) { const g = new Uint32Array(this.idx.length * 2); g.set(this.idx); this.idx = g; }
    this.idx[this.ni++] = a; this.idx[this.ni++] = b; this.idx[this.ni++] = c;
  }
  quad(a: number, b: number, c: number, d: number): void { this.tri(a, b, c); this.tri(b, d, c); }
  /**
   * 지금까지의 삼각형을 변 길이 한도(cellAt) 아래로 잘게 나눕니다. 앱 엔진의 깊이는 거리의 로그라 큰 삼각형 가운데가 어긋나,
   * 겹친 두 길이 서로 뚫고 나옵니다. 긴 변의 가운데만 나누므로 이웃과 맞닿은 변에 틈이 없습니다.
   */
  *refine(): Generator<void> {
    const old = this.idx.slice(0, this.ni), mids = new Map<number, number>(), F = ROAD_FLOATS;
    const split = (a: number, b: number): number => {
      const key = Math.min(a, b) * 0x4000000 + Math.max(a, b), hit = mids.get(key);
      if (hit !== undefined) return hit;
      const v = this.v, i = a * F, j = b * F, m = (k: number) => (v[i + k] + v[j + k]) / 2;
      // 한쪽만 땅에 붙은 변: 붙임 표시(−10000)와 실제 높이의 평균은 뜻이 없음(땅 위아래 수천 m 기둥) → 가운데도 땅에 붙임
      const hi = v[i + 2], hj = v[j + 2], h = hi < ROAD_DRAPE_T !== hj < ROAD_DRAPE_T ? Math.min(hi, hj) : m(2);
      const id = this.put(m(0), m(1), h, Math.min(v[i + 3], v[j + 3]), m(4), m(5), m(6), v[i + 7]);
      mids.set(key, id);
      return id;
    };
    const cut = (a: number, b: number, c: number): void => {
      const v = this.v, d2 = (i: number, j: number) => (v[i * F] - v[j * F]) ** 2 + (v[i * F + 1] - v[j * F + 1]) ** 2;
      const ab = d2(a, b), bc = d2(b, c), ca = d2(c, a), top = Math.max(ab, bc, ca), [p, q, r] = top === ab ? [a, b, c] : top === bc ? [b, c, a] : [c, a, b];
      const lim = cellAt((v[p * F] + v[q * F]) / 2, (v[p * F + 1] + v[q * F + 1]) / 2);
      if (top <= lim * lim) { this.tri(a, b, c); return; }
      const m = split(p, q);
      cut(p, m, r); cut(m, q, r);
    };
    this.ni = 0;
    for (let i = 0; i < old.length; i += 3) { cut(old[i], old[i + 1], old[i + 2]); if (i % 6000 === 5997) yield; }
    for (let o = 0; o < this.nv; o += F) {
      const l = Math.floor(this.v[o + 3] / ROAD_LAYER) * ROAD_LAYER;
      this.v[o + 3] = l + Math.min(this.v[o + 3] - l, cellAt(this.v[o], this.v[o + 1]));
    }
  }
  mesh(): { vertices: Float32Array; indices: Uint32Array } | null {
    return this.ni > 0 ? { vertices: this.v.slice(0, this.nv), indices: this.idx.slice(0, this.ni) } : null;
  }
}

/** 선분 묶음을 칸에 담아 가까운 것만 봅니다. */
class SegmentGrid {
  private readonly cells = new Map<number, number[]>();
  readonly seg: { ax: number; az: number; bx: number; bz: number; p: number; q: number; tag: number }[] = [];
  constructor(private readonly cellM: number) {}
  add(ax: number, az: number, bx: number, bz: number, p: number, q: number, tag: number, padM: number): void {
    const id = this.seg.push({ ax, az, bx, bz, p, q, tag }) - 1, m = this.cellM;
    for (let i = Math.floor((Math.min(ax, bx) - padM) / m); i <= Math.floor((Math.max(ax, bx) + padM) / m); i++) {
      for (let j = Math.floor((Math.min(az, bz) - padM) / m); j <= Math.floor((Math.max(az, bz) + padM) / m); j++) {
        const k = (i + 32768) * 65536 + j + 32768, c = this.cells.get(k);
        if (c) c.push(id); else this.cells.set(k, [id]);
      }
    }
  }
  at(x: number, z: number): readonly number[] {
    return this.cells.get((Math.floor(x / this.cellM) + 32768) * 65536 + Math.floor(z / this.cellM) + 32768) ?? [];
  }
  /** 선분까지의 거리와 그 자리 비율 */
  near(id: number, x: number, z: number): [number, number] {
    const s = this.seg[id], ex = s.bx - s.ax, ez = s.bz - s.az, l2 = ex * ex + ez * ez;
    const t = l2 > 1e-9 ? clamp(((x - s.ax) * ex + (z - s.az) * ez) / l2, 0, 1) : 0;
    return [Math.hypot(x - s.ax - ex * t, z - s.az - ez * t), t];
  }
}

/** 노면 줄에서 높이 읽기. 교차로에서는 만나는 줄들을 거리로 섞어 이어집니다. */
function heightReader(rows: Float32Array | null | undefined): (x: number, z: number) => number | undefined {
  const n = rows ? Math.floor(rows.length / 4) : 0, REACH = 4;
  if (!rows || n < 2) return () => undefined;
  const g = new SegmentGrid(24);
  for (let i = 0; i + 1 < n; i++) {
    if (rows[4 * i + 3] < 0) continue;
    g.add(rows[4 * i], rows[4 * i + 1], rows[4 * i + 4], rows[4 * i + 5], rows[4 * i + 2], rows[4 * i + 6], 0, REACH);
  }
  return (x, z) => {
    let sw = 0, sh = 0;
    for (const id of g.at(x, z)) {
      const [d, t] = g.near(id, x, z);
      if (d > REACH) continue;
      const w = 1 / (d * d + 0.02) ** 2;
      sw += w; sh += w * mix(g.seg[id].p, g.seg[id].q, t);
    }
    return sw > 0 ? sh / sw : undefined;
  };
}

/** 꺾인 자리를 둥글게(차가 도는 길은 각지지 않음). 노드인 양 끝은 그대로. */
export function roundBends(pts: readonly RoadXZ[]): RoadXZ[] {
  if (pts.length < 3) return [...pts];
  const out: RoadXZ[] = [pts[0]];
  for (let k = 1; k < pts.length - 1; k++) {
    const a = pts[k - 1], b = pts[k], c = pts[k + 1];
    const l0 = Math.hypot(b.x - a.x, b.z - a.z), l1 = Math.hypot(c.x - b.x, c.z - b.z);
    if (l0 < 1e-3 || l1 < 1e-3) continue;
    const dot = ((b.x - a.x) * (c.x - b.x) + (b.z - a.z) * (c.z - b.z)) / (l0 * l1);
    if (dot > 0.985) { out.push(b); continue; }
    const cut = Math.min(0.42 * l0, 0.42 * l1, 14), m = dot < 0.75 ? 4 : 2;
    const p = { x: b.x - ((b.x - a.x) * cut) / l0, z: b.z - ((b.z - a.z) * cut) / l0 }, q = { x: b.x + ((c.x - b.x) * cut) / l1, z: b.z + ((c.z - b.z) * cut) / l1 };
    for (let i = 0; i <= m; i++) {
      const t = i / m, u = 1 - t;
      out.push({ x: u * u * p.x + 2 * u * t * b.x + t * t * q.x, z: u * u * p.z + 2 * u * t * b.z + t * t * q.z });
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** 옆 방향(+ = 진행 방향 오른쪽)과 꺾임 보정 배율이 든 단면 한 줄 */
/** half = 그 줄의 차도 반폭(마주 오는 차도와 겹치면 좁아지고 가운데도 옮겨짐) */
interface Row { x: number; z: number; nx: number; nz: number; s: number; h?: number; half: number; wPos: number; wNeg: number }
/** 노드에서 본 팔: 단면 자리와 갈림목 어귀까지의 거리 */
interface Mouth { trim: number; cross: boolean; stop: boolean }

interface Path { pts: RoadXZ[]; along: number[]; len: number }
function pathOf(c: RoadChain): Path {
  const pts = roundBends(c.pts), along = [0];
  for (let k = 1; k < pts.length; k++) along.push(along[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z));
  return { pts, along, len: along[along.length - 1] };
}
/** 길 위 거리 s 의 자리와 옆 벡터 */
function sample(p: Path, s: number): { x: number; z: number; nx: number; nz: number } {
  let k = 1;
  while (k < p.pts.length - 1 && p.along[k] < s) k++;
  const a = p.pts[k - 1], b = p.pts[k], l = p.along[k] - p.along[k - 1] || 1, f = clamp((s - p.along[k - 1]) / l, 0, 1);
  const tx = (b.x - a.x) / l, tz = (b.z - a.z) / l;
  // 마디 이음매에서는 앞뒤 방향의 가운데
  const nb = f > 0.999 && k + 1 < p.pts.length ? k + 1 : f < 0.001 && k > 1 ? k - 1 : k;
  let ux = tx, uz = tz, m = 1;
  if (nb !== k) {
    const c = p.pts[nb - 1], d = p.pts[nb], q = Math.hypot(d.x - c.x, d.z - c.z) || 1;
    const vx = tx + (d.x - c.x) / q, vz = tz + (d.z - c.z) / q, vl = Math.hypot(vx, vz);
    if (vl > 1e-3) { ux = vx / vl; uz = vz / vl; m = 1 / Math.max(0.6, vl * 0.5); }
  }
  return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, nx: -uz * m, nz: ux * m };
}

/** 갈림목마다 팔을 얼마나 물릴지, 횡단보도 · 정지선이 있는지. */
function solveMouths(g: RoadGraph, paths: readonly Path[]): Map<string, Mouth> {
  const out = new Map<string, Mouth>();
  g.nodes.forEach((_, n) => {
    const arms = armsAround(g, n, paths);
    if (arms.length < 2) return;
    const wide = arms.filter((a) => { const c = g.chains[a.chain]; return c.half >= 3.4 && !c.ramp; });
    const signal = arms.length > 2 && !wide.some((a) => g.chains[a.chain].cls === 'motorway');
    arms.forEach((a, i) => {
      const c = g.chains[a.chain], outer = c.half + c.walk;
      let trim = 0;
      if (arms.length > 2 || cosBetween(arms[0], arms[1]) > -0.5) {
        for (const o of [arms[(i + 1) % arms.length], arms[(i + arms.length - 1) % arms.length]]) {
          if (o === a) continue;
          const oc = g.chains[o.chain], cos = cosBetween(a, o), sin = Math.sqrt(Math.max(0, 1 - cos * cos));
          if (sin < 0.2) continue;
          trim = Math.max(trim, (oc.half + oc.walk + outer * cos) / sin + 0.8);
        }
        trim = clamp(trim, 0.5, MAX_TRIM_M);
      }
      // 옆길 말고 가로지르는 넓은 길이 있을 때만 칠이 있는 교차로
      const crossing = signal && !c.ramp && wide.some((o) => o !== a && g.chains[o.chain].half >= 5 && Math.abs(cosBetween(a, o)) < 0.85);
      const long = paths[a.chain].len > trim + 24, acute = arms.some((o) => o !== a && cosBetween(a, o) > 0.82);
      out.set(`${n},${a.chain},${a.start ? 0 : 1},${a.mid ? 1 : 0}`, {
        trim,
        cross: crossing && long && !acute && c.half >= 3.4 && c.half < 10 && c.rank < 5,
        stop: crossing && long && c.half >= 3.4,
      });
    });
  });
  return out;
}

interface AroundArm { chain: number; start: boolean; dx: number; dz: number; /** 지나가는 큰길의 한쪽 */ mid: boolean }
const cosBetween = (a: { dx: number; dz: number }, b: { dx: number; dz: number }) => a.dx * b.dx + a.dz * b.dz;
/** 노드 둘레의 팔(지나가는 큰길은 앞뒤 두 팔로)을 각도 차례로. */
function armsAround(g: RoadGraph, n: number, paths: readonly Path[]): AroundArm[] {
  const node = g.nodes[n], out: AroundArm[] = node.arms.map((a) => ({ ...a, mid: false }));
  if (node.through >= 0) {
    const p = paths[node.through], s = nearestS(p, node);
    for (const sg of [1, -1]) {
      const q = sample(p, clamp(s + sg * 6, 0, p.len)), l = Math.hypot(q.x - node.x, q.z - node.z) || 1;
      out.push({ chain: node.through, start: sg > 0, dx: (q.x - node.x) / l, dz: (q.z - node.z) / l, mid: true });
    }
  }
  return out.sort((a, b) => Math.atan2(a.dz, a.dx) - Math.atan2(b.dz, b.dx));
}
function nearestS(p: Path, q: RoadXZ): number {
  let best = 0, bd = Infinity;
  for (let k = 1; k < p.pts.length; k++) {
    const a = p.pts[k - 1], b = p.pts[k], ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez;
    const t = l2 > 1e-9 ? clamp(((q.x - a.x) * ex + (q.z - a.z) * ez) / l2, 0, 1) : 0, d = Math.hypot(q.x - a.x - ex * t, q.z - a.z - ez * t);
    if (d < bd) { bd = d; best = p.along[k - 1] + (p.along[k] - p.along[k - 1]) * t; }
  }
  return best;
}

const raiseAt = (x: number, z: number) => RAISE_M * (1 - clamp((Math.hypot(x, z) - RAISE_IN_M) / (RAISE_OUT_M - RAISE_IN_M), 0, 1));
/** 높이 값(노면 줄이 없으면 땅에 붙이는 표시) + 더할 높이 */
const enc = (h: number | undefined, add: number) => (h === undefined ? ROAD_DRAPE_BASE + DRAPE_LIFT_M : h) + add;

/** 중간중간 쉬어 갈 수 있게 generator 로 둡니다(부르는 쪽이 시간 조각마다 화면에 양보). */
export function* buildNearRoadMesh(input: RoadSurfaceInput, w: RoadMeshWriter): Generator<void> {
  const near = input.edges.filter((e) => e.pts.some((p, k) => Math.hypot(p.x, p.z) < ROAD_NEAR_M || (k > 0 && segDist0(e.pts[k - 1], p) < ROAD_NEAR_M)));
  if (near.length === 0) { yield* w.refine(); return; }
  const g = buildRoadGraph(near);
  const paths = g.chains.map(pathOf);
  const mouths = solveMouths(g, paths);
  const mouthOf = (n: number, chain: number, start: boolean, mid = false) => mouths.get(`${n},${chain},${start ? 0 : 1},${mid ? 1 : 0}`);
  const heightAt = heightReader(input.heights);
  const flip = input.leftDrive ? -1 : 1;

  // 다른 차도 — 그 위로는 보도를 놓지 않음
  const lanesGrid = new SegmentGrid(30);
  g.chains.forEach((c, ci) => {
    const p = paths[ci].pts;
    for (let k = 1; k < p.length; k++) lanesGrid.add(p[k - 1].x, p[k - 1].z, p[k].x, p[k].z, c.half, c.half, ci, c.half + 4);
  });
  for (const d of input.decks ?? []) {
    for (let k = 1; k < d.pts.length; k++) {
      if ((d.lifts?.[k - 1] ?? 9) > 1.5 && (d.lifts?.[k] ?? 9) > 1.5) continue;
      const a = d.pts[k - 1], b = d.pts[k];
      if (Math.hypot(a.x, a.z) < ROAD_NEAR_M + 100) lanesGrid.add(a.x, a.z, b.x, b.z, d.halfM, d.halfM, -1, d.halfM + 4);
    }
  }
  /** 옆에 나란히 마주 오는 차도가 겹치면, 두 차도의 폭 비율로 나눈 경계까지의 거리. 겹치지 않으면 half. */
  const shareOf = (ci: number, q: { x: number; z: number; nx: number; nz: number }, sg: number): number => {
    const c = g.chains[ci], l = Math.hypot(q.nx, q.nz), sx = (sg * q.nx) / l, sz = (sg * q.nz) / l;
    let best = c.half;
    for (const id of lanesGrid.at(q.x + sx * c.half, q.z + sz * c.half)) {
      const s = lanesGrid.seg[id];
      if (s.tag < 0 || s.tag === ci || !g.chains[s.tag].oneway) continue;
      const ex = s.bx - s.ax, ez = s.bz - s.az, el = Math.hypot(ex, ez) || 1;
      if ((ex * sz - ez * sx) * sg / el > -0.95) continue;   // 진행 방향 (sz, −sx)·sg 과 마주 봄
      const [d, t] = lanesGrid.near(id, q.x, q.z);
      if (t <= 0 || t >= 1 || (s.ax + ex * t - q.x) * sx + (s.az + ez * t - q.z) * sz < 0.9 * d || d >= c.half + s.p) continue;
      best = Math.min(best, Math.max(0.55 * c.half, (d * c.half) / (c.half + s.p)));
    }
    return best;
  };
  const inLane = (x: number, z: number, skip: (tag: number) => boolean): boolean => {
    for (const id of lanesGrid.at(x, z)) {
      const s = lanesGrid.seg[id];
      if (!skip(s.tag) && lanesGrid.near(id, x, z)[0] < s.p) return true;
    }
    return false;
  };

  /** 갈림목이 쓰는 단면(노드, 체인, 앞뒤) */
  const sections = new Map<string, Row>();
  const chainMesh = (c: RoadChain, ci: number) => {
    const p = paths[ci];
    const m0 = mouthOf(c.n0, ci, true), m1 = mouthOf(c.n1, ci, false);
    let t0 = m0?.trim ?? 0, t1 = m1?.trim ?? 0;
    const over = (t0 + t1) / Math.max(1e-3, 0.92 * p.len);
    if (over > 1) { t0 /= over; t1 /= over; }
    const s0 = t0, s1 = p.len - t1;
    // 이어지는 길(두 팔 노드)끼리는 서로를 가로막는 차도로 보지 않음
    const kin = new Set<number>([ci]);
    for (const n of [c.n0, c.n1]) if (g.nodes[n].arms.length === 2 && g.nodes[n].through < 0) for (const a of g.nodes[n].arms) kin.add(a.chain);
    // 지나가는 갈림목: 그 폭만큼 보도를 엶
    const gaps = c.visits.map((n) => ({ n, s: nearestS(p, g.nodes[n]), t0: mouthOf(n, ci, false, true)?.trim ?? 4, t1: mouthOf(n, ci, true, true)?.trim ?? 4 }));

    // 줄 자리: 꺾인 점 + 일정 간격 + 갈림목 어귀 + 반씩 나누는 자리
    const cuts = new Set<number>([s0, s1, (s0 + s1) / 2]);
    for (const a of p.along) if (a > s0 + 0.4 && a < s1 - 0.4) cuts.add(a);
    for (const q of gaps) for (const v of [q.s - q.t0, q.s + q.t1]) if (v > s0 && v < s1) cuts.add(v);
    // 가까운 고리의 둘레
    for (let k = 1; k < p.pts.length; k++) for (const f of circleCuts(p.pts[k - 1], p.pts[k], ROAD_NEAR_M)) {
      const v = mix(p.along[k - 1], p.along[k], f);
      if (v > s0 && v < s1) cuts.add(v);
    }
    const base = [...cuts].sort((a, b) => a - b), at: number[] = [];
    for (let k = 0; k < base.length; k++) {
      at.push(base[k]);
      if (k + 1 === base.length) break;
      const mid = sample(p, (base[k] + base[k + 1]) / 2), step = Math.hypot(mid.x, mid.z) < RAISE_OUT_M ? FINE_M : STEP_M;
      const m = Math.ceil((base[k + 1] - base[k]) / step - 0.05);
      for (let i = 1; i < m; i++) at.push(mix(base[k], base[k + 1], i / m));
    }
    const rows: Row[] = at.map((s) => {
      const q0 = sample(p, s), l = Math.hypot(q0.nx, q0.nz);
      const right = c.oneway ? shareOf(ci, q0, 1) : c.half, left = c.oneway ? shareOf(ci, q0, -1) : c.half, off = (right - left) / 2, hw = (right + left) / 2;
      const q = { x: q0.x + (q0.nx / l) * off, z: q0.z + (q0.nz / l) * off, nx: q0.nx, nz: q0.nz };
      const free = (sg: number) => {
        let r = 0;
        for (let d = 0.5; d <= c.walk; d += 0.75) {
          if (inLane(q.x + (sg * q.nx * (hw + d)) / l, q.z + (sg * q.nz * (hw + d)) / l, (t) => kin.has(t))) return r;
          r = d;
        }
        return c.walk;
      };
      return { x: q.x, z: q.z, nx: q.nx, nz: q.nz, s, h: heightAt(q0.x, q0.z), half: hw, wPos: c.walk > 0 ? free(1) : 0, wNeg: c.walk > 0 ? free(-1) : 0 };
    });
    if (rows.length < 2) return;
    // 두 팔 노드: 옆 길과 같은 옆 방향 · 같은 폭으로
    const endHalf = [c.half, c.half];
    [c.n0, c.n1].forEach((n, e) => {
      const node = g.nodes[n], row = e === 0 ? rows[0] : rows[rows.length - 1];
      if (node.arms.length !== 2 || node.through >= 0 || (e === 0 ? t0 : t1) > 0.01) return;
      const me = node.arms.find((a) => a.chain === ci && a.start === (e === 0)), ot = node.arms.find((a) => a !== me);
      if (!me || !ot || ot.chain === ci) return;
      const sg = e === 0 ? 1 : -1;
      let ux = sg * (me.dx - ot.dx), uz = sg * (me.dz - ot.dz);
      const ul = Math.hypot(ux, uz);
      if (ul < 0.5) return;
      ux /= ul; uz /= ul;
      const m = 1 / Math.max(0.6, ul / 2);
      row.nx = -uz * m; row.nz = ux * m;
      endHalf[e] = (c.half + g.chains[ot.chain].half) / 2;
    });
    sections.set(`${c.n0},${ci},0,0`, rows[0]);
    sections.set(`${c.n1},${ci},1,0`, rows[rows.length - 1]);
    for (const q of gaps) {
      const pick = (v: number) => rows.reduce((b, r) => (Math.abs(r.s - v) < Math.abs(b.s - v) ? r : b));
      sections.set(`${q.n},${ci},1,1`, pick(q.s - q.t0));
      sections.set(`${q.n},${ci},0,1`, pick(q.s + q.t1));
    }

    const half = (r: Row) => {
      const a = clamp((r.s - s0) / 12, 0, 1), b = clamp((s1 - r.s) / 12, 0, 1);
      return r.half + (endHalf[0] - c.half) * (1 - a) + (endHalf[1] - c.half) * (1 - b);
    };
    const isRail = isRailClass(c.cls);
    const base0 = isRail
      ? ROAD_CODE.TOP + ROAD_CODE.RAIL
      : ROAD_CODE.TOP + ROAD_CODE.LANES * laneField(c.lanes) + (c.oneway ? ROAD_CODE.ONEWAY : 0) + (input.yellow ? ROAD_CODE.YELLOW : 0);
    const far1 = (m1?.stop || m1?.cross) ?? false, far0 = (m0?.stop || m0?.cross) ?? false;
    const midS = far0 && far1 ? (s0 + s1) / 2 : far0 ? s1 + 1 : s0 - 1;
    /** 지난 칸의 끝 정점(같은 코드면 이어 씀) */
    let lastKey = '', lastAsph: number[] = [];
    let lastWalk: (number[] | null)[] = [null, null], lastFine = true;
    for (let k = 0; k + 1 < rows.length; k++) {
      const a = rows[k], b = rows[k + 1], mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, r = Math.hypot(mx, mz), sm = (a.s + b.s) / 2;
      if (r > ROAD_NEAR_M) { lastKey = ''; lastWalk = [null, null]; continue; }
      const gap = gaps.find((q) => sm > q.s - q.t0 && sm < q.s + q.t1);
      const toEnd = sm > midS;   // 가까운 어귀가 줄 끝 쪽인가
      const mouth = toEnd ? m1 : m0;
      const dOf = (q: Row) => (mouth?.stop || mouth?.cross ? (toEnd ? s1 - q.s : q.s - s0) : q.s - s0 + 512);
      // 그 어귀로 다가가는 쪽: 오른쪽 통행이면 진행 방향의 오른쪽(+)이 끝으로 다가감
      let code = base0;
      if (mouth?.cross) code += ROAD_CODE.CROSS;
      if (mouth?.stop) {
        code += ROAD_CODE.STOP;
        if (!c.oneway) code += (toEnd ? flip > 0 : flip < 0) ? ROAD_CODE.APPROACH_POS : ROAD_CODE.APPROACH_NEG;
        else if (toEnd) code += ROAD_CODE.APPROACH_POS + ROAD_CODE.APPROACH_NEG;
      }
      // 다른 차도로 열린 옆에는 가장자리선이 없음(마주 오는 차도와 나눈 경계에는 있음)
      const split = Math.min(a.half, b.half) < c.half - 0.05, open = [!split && c.walk > 0 && Math.min(a.wPos, b.wPos) <= 0, !split && c.walk > 0 && Math.min(a.wNeg, b.wNeg) <= 0];
      if (open[0]) code += ROAD_CODE.OPEN_POS;
      if (open[1]) code += ROAD_CODE.OPEN_NEG;
      const fine = r < RAISE_OUT_M, m = fine ? Math.max(1, Math.ceil((2 * c.half) / FINE_M)) : 1;
      const cell = Math.hypot(fine ? FINE_M : STEP_M, (2 * c.half) / m), size = cell + (1 + c.rank) * ROAD_LAYER;
      if (fine !== lastFine) { lastWalk = [null, null]; lastFine = fine; }
      const rowA = (q: Row) => {
        const ids: number[] = [], hh = half(q), y = enc(q.h, 0);
        for (let i = 0; i <= m; i++) { const f = (2 * i) / m - 1; ids.push(w.put(q.x + q.nx * hh * f, q.z + q.nz * hh * f, y, size, f * hh, dOf(q), hh, code)); }
        return ids;
      };
      const key = `${code},${m}`;
      const pa = key === lastKey ? lastAsph : rowA(a), pb = rowA(b);
      for (let i = 0; i < m; i++) w.quad(pa[i], pa[i + 1], pb[i], pb[i + 1]);
      lastKey = key; lastAsph = pb;
      // 양옆: 보도(연석 낯 + 윗면) + 옹벽
      for (const [side, sg] of [[0, 1], [1, -1]] as const) {
        const wa = gap ? 0 : side === 0 ? a.wPos : a.wNeg, wb = gap ? 0 : side === 0 ? b.wPos : b.wNeg;
        const wantWalk = c.walk > 0 && !gap && (wa > 0 || wb > 0);
        if (c.walk > 0 && !wantWalk) { lastWalk[side] = null; continue; }
        const rowW = (q: Row, wd: number) => {
          const hh = half(q), up = c.walk > 0 ? raiseAt(q.x, q.z) : 0, o = hh + wd, at2 = (d: number) => [q.x + sg * q.nx * d, q.z + sg * q.nz * d] as const;
          const [ix, iz] = at2(hh), [ox, oz] = at2(o), sz = cell, tag = ROAD_CODE.TOP + ROAD_CODE.WALK;
          const inn = w.put(ix, iz, enc(q.h, up), sz, sg * hh, q.s, hh, tag), out = w.put(ox, oz, enc(q.h, up), sz, sg * o, q.s, hh, tag);
          // 멀면 연석 낯을 빼고 옹벽은 보도 정점을 함께 씀
          if (!fine) return [inn, inn, out, out, w.put(ox, oz, enc(q.h, up - WALL_M), sz, sg * o, q.s, hh, tag)];
          return [w.put(ix, iz, enc(q.h, 0), sz, sg * hh, q.s, hh, tag), inn, out, w.put(ox, oz, enc(q.h, up), sz, 0, q.s, hh, 0), w.put(ox, oz, enc(q.h, up - WALL_M), sz, 0, q.s, hh, 0)];
        };
        const qa = lastWalk[side] ?? rowW(a, wa), qb = rowW(b, wb);
        if (c.walk > 0) { if (fine) w.quad(qa[0], qa[1], qb[0], qb[1]); w.quad(qa[1], qa[2], qb[1], qb[2]); }
        if (!inLane(mx + sg * a.nx * (a.half + wa + 0.6), mz + sg * a.nz * (a.half + wa + 0.6), (t) => kin.has(t))) w.quad(qa[3], qa[4], qb[3], qb[4]);
        lastWalk[side] = qb;
      }
    }
  };
  for (let ci = 0; ci < g.chains.length; ci++) { chainMesh(g.chains[ci], ci); if (ci % 24 === 0) yield; }

  // 갈림목: 차도 다각형 + 둥근 모퉁이 보도
  const nodeMesh = (node: RoadGraph['nodes'][number], n: number) => {
    if (Math.hypot(node.x, node.z) > ROAD_NEAR_M) return;
    const arms = armsAround(g, n, paths);
    if (arms.length < 2 || (arms.length === 2 && cosBetween(arms[0], arms[1]) <= -0.5)) return;
    const h0 = heightAt(node.x, node.z), nodeUp = raiseAt(node.x, node.z);
    /** 팔 i 의 단면에서, 노드를 보고 선 사람 기준이 아니라 밖을 보고 선 사람의 오른쪽(+1) · 왼쪽(−1) */
    const edgeOf = (a: AroundArm, right: number) => {
      const r = sections.get(`${n},${a.chain},${a.start ? 0 : 1},${a.mid ? 1 : 0}`);
      if (!r) return null;
      const sg = a.start ? right : -right, wd = sg > 0 ? r.wPos : r.wNeg;
      const p = (d: number) => ({ x: r.x + sg * r.nx * d, z: r.z + sg * r.nz * d });
      return { curb: p(r.half), outer: p(r.half + wd), wd, h: r.h, dx: a.dx, dz: a.dz };
    };
    const ring: { x: number; z: number; h?: number }[] = [];
    const JR = 5, code = ROAD_CODE.TOP + ROAD_CODE.JUNCTION, size = 10 + ROAD_LAYER, wsz = 6;
    for (let i = 0; i < arms.length; i++) {
      const A = arms[i], B = arms[(i + 1) % arms.length];
      // 각도가 커지는 차례 = (동, 남) 평면에서 오른쪽으로 돎 → A 의 오른쪽과 B 의 왼쪽이 모퉁이를 이룸
      const al = edgeOf(A, -1), ar = edgeOf(A, 1), bl = edgeOf(B, -1);
      if (!al || !ar || !bl) continue;
      ring.push({ ...al.curb, h: al.h }, { ...ar.curb, h: ar.h });
      const ctrl = (p: RoadXZ, q: RoadXZ): RoadXZ => {
        // 두 가장자리 선이 만나는 자리. 거의 나란하면 가운데.
        const den = A.dx * B.dz - A.dz * B.dx, mid = { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 };
        if (Math.abs(den) < 0.25) return mid;
        const t = ((q.x - p.x) * B.dz - (q.z - p.z) * B.dx) / den, c = { x: p.x + A.dx * t, z: p.z + A.dz * t };
        const L = Math.hypot(q.x - p.x, q.z - p.z);
        return Math.hypot(c.x - mid.x, c.z - mid.z) > 1.2 * L ? mid : c;
      };
      const c0 = ctrl(ar.curb, bl.curb), c1 = ctrl(ar.outer, bl.outer);
      const bez = (p: RoadXZ, c: RoadXZ, q: RoadXZ, t: number): RoadXZ => ({ x: (1 - t) * (1 - t) * p.x + 2 * (1 - t) * t * c.x + t * t * q.x, z: (1 - t) * (1 - t) * p.z + 2 * (1 - t) * t * c.z + t * t * q.z });
      const band = ar.wd > 0.3 || bl.wd > 0.3;
      let prev: number[] | null = null, run = 0, lastIn: RoadXZ | null = null;
      for (let k = 0; k <= JR; k++) {
        const t = k / JR, q = bez(ar.curb, c0, bl.curb, t), o = bez(ar.outer, c1, bl.outer, t);
        const h = ar.h !== undefined && bl.h !== undefined ? mix(ar.h, bl.h, t) : undefined, wd = Math.hypot(o.x - q.x, o.z - q.z);
        if (k > 0 && k < JR) ring.push({ ...q, h });
        if (lastIn) run += Math.hypot(q.x - lastIn.x, q.z - lastIn.z);
        lastIn = q;
        const blocked = inLane((q.x + o.x) / 2, (q.z + o.z) / 2, (tag) => tag === A.chain || tag === B.chain);
        if (!band || blocked) { prev = null; continue; }
        const tag = ROAD_CODE.TOP + ROAD_CODE.WALK, cur = [
          w.put(q.x, q.z, enc(h, 0), wsz, 0, run, 0, tag), w.put(q.x, q.z, enc(h, nodeUp), wsz, 0, run, 0, tag), w.put(o.x, o.z, enc(h, nodeUp), wsz, wd, run, 0, tag),
          w.put(o.x, o.z, enc(h, nodeUp), wsz, 0, run, 0, 0), w.put(o.x, o.z, enc(h, nodeUp - WALL_M), wsz, 0, run, 0, 0),
        ];
        if (prev) { w.quad(prev[0], prev[1], cur[0], cur[1]); w.quad(prev[1], prev[2], cur[1], cur[2]); w.quad(prev[3], prev[4], cur[3], cur[4]); }
        prev = cur;
      }
    }
    if (ring.length < 3) return;
    const put = (x: number, z: number, h?: number) => w.put(x, z, enc(h, 0), size, 0, 512, 60, code);
    const center = put(node.x, node.z, h0);
    const inner = ring.map((q) => put((q.x + node.x) / 2, (q.z + node.z) / 2, h0 !== undefined && q.h !== undefined ? (h0 + q.h) / 2 : undefined));
    const outer = ring.map((q) => put(q.x, q.z, q.h));
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      w.tri(center, inner[i], inner[j]);
      w.quad(inner[i], outer[i], inner[j], outer[j]);
    }
  };
  for (let n = 0; n < g.nodes.length; n++) { nodeMesh(g.nodes[n], n); if (n % 48 === 0) yield; }
  yield* w.refine();
}

/** 원점에서 선분까지 거리 */
function segDist0(a: RoadXZ, b: RoadXZ): number {
  const ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez, t = l2 > 1e-9 ? clamp(-(a.x * ex + a.z * ez) / l2, 0, 1) : 0;
  return Math.hypot(a.x + ex * t, a.z + ez * t);
}

/** 선분이 원점 둘레 반지름 r 의 원과 만나는 비율들(0 ~ 1) */
export function circleCuts(a: RoadXZ, b: RoadXZ, r: number): number[] {
  const ex = b.x - a.x, ez = b.z - a.z, A = ex * ex + ez * ez, B = a.x * ex + a.z * ez, D = B * B - A * (a.x * a.x + a.z * a.z - r * r);
  if (A < 1e-9 || D <= 0) return [];
  const q = Math.sqrt(D);
  return [(-B - q) / A, (-B + q) / A].filter((t) => t > 1e-4 && t < 1 - 1e-4);
}
