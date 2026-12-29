/**
 * bridgeDecks.ts — 물 위 다리 상판(물길 시험판 `riversOn()`) 및 도심 고가도로 상판 · 터널/지하차도 포탈(기본 켬).
 *
 * - 물을 가로지르는 다리(`kind: 'water'`): `riversOn()` 일 때만 양쪽 둑 두 점(A, B)의 지형 높이를 직선 보간하고 교각·교대를 세웁니다.
 * - 도심 고가도로(`kind: 'viaduct'`): `brunnel=bridge` 간선도로·램프(`ramp=1`)를 사각 단면(콘크리트 밑판 + 윗면 아스팔트 + 양옆 0.95 m 난간)으로
 *   지면 위 `VIADUCT_CLEARANCE_M` 만큼 띄우고, 땅 위 도로와 만나는 양끝은 부드럽게 램프로 내려앉힙니다(다른 상판과 만나는 끝은 그 상판 높이로 보간).
 * - 터널/지하차도 출입구(`TunnelPortal`): 지상 도로와 `brunnel=tunnel` 구간이 만나는 경계점에 콘크리트 옹벽(헤드월) + 어두운 개구부 면을 세웁니다.
 * - 높이는 CPU 에서 재지 않습니다. 정점마다 `aDeckAB`/`aDeckT` 를 주면 정점 셰이더(`DECK_ELEV_GLSL`)가 지형 높이를 읽습니다.
 */
import * as THREE from 'three';
import { decodeRdn1Tile } from '../terrain/rdn1TileCodec';
import { fetchCustomRoadsTile } from '../geo/geoTileRouter';
import { ROAD_SIDEWALK_M, isYellowCentre, laneCountFor } from './roadLampAlign';

export interface BridgeMvtLoader {
  tileListForRadius(lat: number, lon: number, radiusM: number, zoom: number): { z: number; x: number; y: number }[];
  fetchMvtTileRaw(tc: { z: number; x: number; y: number }): Promise<Uint8Array | null>;
  decodeMvtTile(raw: Uint8Array, layers: Set<string>): Record<string, { extent?: number; features: { type: number; props: Record<string, unknown>; rings: { x: number; y: number }[][] }[] } | undefined>;
  tilePointToLonLat(tx: number, ty: number, z: number, px: number, py: number, ext: number): { lat: number; lon: number };
  roadWidthM: Record<string, number>;
}

/** 촘촘한 지형(z13 3×3 장)이 덮는 거리. 밖은 성긴 지형이라 물도 덜 깎여 있어 예전처럼 납작한 도로로 둡니다. */
const REACH_M = 3000;
const GRID_M = 5;
const HALF_M = REACH_M + 400;
const N = Math.ceil((2 * HALF_M) / GRID_M);
/**
 * 물가에서 이만큼 안쪽까지를 둑으로 봅니다(한강: 물가에서 60~120 m 떨어진 땅이 물보다 7~16 m 위).
 * 좁은 물에서는 물 폭 + 40 m 까지만 — 개울을 지나는 긴 고가도로가 통째로 다리가 되지 않게.
 */
const BANK_REACH_M = 150;
/** 길이에 견준 양 끝 거리. 이보다 굽으면 나들목 램프라 물 다리 상판을 놓지 않습니다. */
const MIN_STRAIGHT = 0.9;
/** 섬 · 모래톱을 사이에 둔 물은 한 다리로 봅니다. */
const ISLAND_GAP_M = 400;
const STEP_M = 5;
/** 상판 끝에서 이만큼은 땅 위 도로 칠을 지우지 않습니다. */
const END_KEEP_M = 25;
const MESH_STEP_M = 10;
/** 상판이 땅과 겹쳐 깜박이지 않게 띄우는 높이. */
export const DECK_LIFT_M = 0.15;
export const DECK_STYLE = 4;
/** RDN1 3D 절대 고도(m ASL)를 aDeckT 에 인코딩하는 오프셋과 임계값 (aDeckT >= 5000 → absElevM = aDeckT - 10000). */
export const DECK_ABS_T_BASE = 10000;
export const DECK_ABS_T_THRESHOLD = 5000;
/** 교각 사이 거리와 두께(물 위 다리 전용). */
const PIER_STEP_M = 40;
const PIER_THICK_M = 2;
/** 끝에서 이만큼은 옆면을 땅속까지 내려 상판과 비탈 사이가 비지 않게(물 위 다리 교대). */
const ABUT_M = 30;
/** 땅속 · 물속으로 내리는 깊이. */
const FOOT_M = 30;
/** 도심 고가도로 최소 길이(연결/단독) · 기본 띄움 높이 · 층당 추가 높이 · 지상 고속화도로 성토 높이 · 진입/진출 램프 길이 · 최대 경사. */
const MIN_VIADUCT_LEN_M = 6;
const MIN_ISOLATED_VIADUCT_LEN_M = 12;
const MIN_VIADUCT_WIDTH_M = 6.0;
const MIN_RAMP_WIDTH_M = 3.5;
const VIADUCT_CLEARANCE_M = 6.5;
const VIADUCT_LAYER_STEP_M = 4.5;
const EMBANKMENT_LIFT_M = 0.75;
const VIADUCT_RAMP_M = 45;
const VIADUCT_MAX_SLOPE = 0.14;
/** 지상 성토 상판 옆면이 경사지에 뜨지 않도록 땅속으로 내리는 깊이(m). */
const EMBANKMENT_SKIRT_M = 3.5;
/** 상판 바깥쪽 콘크리트 난간(파라펫) 높이와 두께. */
const PARAPET_H_M = 0.95;
const PARAPET_W_M = 0.35;
/** 터널/지하차도 입구 포탈 치수(m). */
const PORTAL_OPEN_H_M = 5.4;
const PORTAL_HEAD_EXTRA_H_M = 1.6;
const PORTAL_WING_W_M = 1.4;
const PORTAL_DEPTH_M = 3.2;
/** 도심 고가도로로 올릴 도로 등급(골목길·진입로 소교량 제외). */
const VIADUCT_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
/** 지상 구간도 3D 성토 상판으로 통일할 고속화도로 등급(올림픽대로 · 강변북로 · 고속도로 등). */
const EXPRESSWAY_CLASSES = new Set(['motorway', 'trunk']);
const WATERWAY_HALF_M: Record<string, number> = { river: 7, canal: 5.5, stream: 2.6, drain: 2.6, ditch: 2.6 };

export interface XZ { x: number; z: number }
export interface TunnelPortal {
  /** 터널 입구 중심(관측자 기준 동 · 남 m). */
  x: number;
  z: number;
  /** 터널 바깥쪽(지상 도로 쪽) 단위 방향. */
  dx: number;
  dz: number;
  widthM: number;
  /** RDN1 노드 절대 고도(m ASL). 있으면 고가/경사지 직결 터널도 정확한 높이에 맞춥니다. */
  absElevM?: number;
}
export interface BridgeDeck {
  /** 상판 중심선(관측자 기준 동 · 남 m)과 그 자리의 비율(0 = 둑 A, 1 = 둑 B). */
  pts: XZ[];
  t: number[];
  a: XZ;
  b: XZ;
  widthM: number;
  /** 칠한 도로와 같은 차로 수 · 일방통행 · 노란 중앙선(nearGround.ts 와 같은 규칙). */
  lanes: number;
  oneway: boolean;
  yellow: boolean;
  /** 옆 상판의 둑 높이를 빌려 쓰는 상판: 양 끝은 제 땅에 닿게 이 길이만큼에서 내려앉음(0 = 제 둑을 그대로 씀). */
  landM: number;
  /** 'water' = 물 위 다리(둑 직선 보간 + 교각), 'viaduct' = 도심 고가도로(지면 상대 높이 + 램프, 교각 없음). */
  kind?: 'water' | 'viaduct';
  /** 'viaduct' 전용: 각 중심선 정점의 지면 대비 띄움 높이(m). */
  lifts?: number[];
  /** RDN1 DEM 베이크 절대 고도(m ASL). 있으면 런타임 지형 샘플링 대신 이 값을 상판 고도로 씁니다. */
  absElevM?: number[];
  /** RDN1 v2 곡선부 편경사/뱅크각(rad). 있으면 상판 횡단면을 곡선 안쪽으로 기울입니다. */
  banksRad?: number[];
  /** 고속도로 · 자동차전용도로 · 램프: 양옆 3.5 m 보도를 붙이지 않습니다. */
  noSidewalk?: boolean;
  /** 긴 교량 · 도심 고가 상판: 높은 구간(lift >= 5.5 m)에 40 m 간격으로 교각을 세웁니다. */
  hasPiers?: boolean;
  /** 각 중심선 정점 아래에 지상 도로가 있는지 여부(교각이 하부 차로를 관통하지 않도록 회피). */
  pierBlocked?: boolean[];
}
interface Chain { pts: XZ[]; elevM?: number[]; widthM: number; oneway?: boolean; cls?: string; layer?: number; isRamp?: boolean; elevated?: boolean; noSidewalk?: boolean }

const dist = (p: XZ, q: XZ) => Math.hypot(p.x - q.x, p.z - q.z);

/** 5 m 칸 지도(1 = 물, 또는 땅 위 도로). 면은 섬(구멍)을 살려 짝홀 채우기, 선은 폭만큼 찍습니다. */
class CellGrid {
  readonly d = new Uint8Array(N * N);
  at(x: number, z: number): boolean {
    const i = Math.floor((x + HALF_M) / GRID_M), j = Math.floor((z + HALF_M) / GRID_M);
    return i >= 0 && j >= 0 && i < N && j < N && this.d[j * N + i] > 0;
  }
  polygon(rings: XZ[][]): void {
    let lo = Infinity, hi = -Infinity;
    for (const r of rings) for (const p of r) { lo = Math.min(lo, p.z); hi = Math.max(hi, p.z); }
    const j0 = Math.max(0, Math.floor((lo + HALF_M) / GRID_M)), j1 = Math.min(N - 1, Math.floor((hi + HALF_M) / GRID_M));
    for (let j = j0; j <= j1; j++) {
      const z = (j + 0.5) * GRID_M - HALF_M;
      const xs: number[] = [];
      for (const r of rings) {
        for (let k = 0; k < r.length; k++) {
          const p = r[k], q = r[(k + 1) % r.length];
          if (p.z <= z === q.z <= z) continue;
          xs.push(p.x + ((z - p.z) * (q.x - p.x)) / (q.z - p.z));
        }
      }
      xs.sort((m, n) => m - n);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k] + HALF_M) / GRID_M - 0.5)), i1 = Math.min(N - 1, Math.floor((xs[k + 1] + HALF_M) / GRID_M - 0.5));
        if (i1 >= i0) this.d.fill(1, j * N + i0, j * N + i1 + 1);
      }
    }
  }
  line(pts: XZ[], halfM: number): void {
    for (let k = 1; k < pts.length; k++) {
      const p = pts[k - 1], q = pts[k];
      if (Math.max(p.x, q.x) < -HALF_M || Math.min(p.x, q.x) > HALF_M || Math.max(p.z, q.z) < -HALF_M || Math.min(p.z, q.z) > HALF_M) continue;
      const n = Math.max(1, Math.ceil(dist(p, q) / 2)), r = Math.ceil(halfM / GRID_M);
      for (let s = 0; s <= n; s++) {
        const x = p.x + ((q.x - p.x) * s) / n, z = p.z + ((q.z - p.z) * s) / n;
        const ci = Math.floor((x + HALF_M) / GRID_M), cj = Math.floor((z + HALF_M) / GRID_M);
        for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
          if (i < 0 || j < 0 || i >= N || j >= N) continue;
          if (Math.hypot((i + 0.5) * GRID_M - HALF_M - x, (j + 0.5) * GRID_M - HALF_M - z) <= Math.max(halfM, GRID_M * 0.75)) this.d[j * N + i] = 1;
        }
      }
    }
  }
}

/** 공간 해시 셀 키 (정수 2D 좌표를 1개의 숫자로). */
function cellKey(x: number, z: number, cellM: number): number {
  const ix = Math.floor(x / cellM) + 32768;
  const iz = Math.floor(z / cellM) + 32768;
  return ix * 65536 + iz;
}

/** 타일 경계나 길 나눔 · 곡선 램프로 끊긴 다리 선을 공간 해시로 빠르게 잇습니다. */
export function stitchBridgeLines(lines: Chain[]): Chain[] {
  const valid = lines.filter((l) => l.pts.length > 1);
  const count = valid.length;
  const used = new Uint8Array(count);
  const TOL = 5;
  const CELL = 6;
  const endGrid = new Map<number, number[]>();
  const addEnd = (idx: number, pt: XZ) => {
    const k = cellKey(pt.x, pt.z, CELL);
    let arr = endGrid.get(k);
    if (!arr) { arr = []; endGrid.set(k, arr); }
    arr.push(idx);
  };
  for (let i = 0; i < count; i++) {
    const q = valid[i].pts;
    addEnd(i, q[0]);
    addEnd(i, q[q.length - 1]);
  }
  const out: Chain[] = [];
  for (let start = count - 1; start >= 0; start--) {
    if (used[start]) continue;
    used[start] = 1;
    const cur = valid[start];
    let pts = cur.pts;
    let elevM = cur.elevM && cur.elevM.length === cur.pts.length ? cur.elevM : undefined;
    let isRamp = cur.isRamp;
    let widthM = cur.widthM;
    for (let side = 0; side < 2; side++) {
      for (;;) {
        const end = pts[pts.length - 1], prev = pts[pts.length - 2];
        const l0 = dist(prev, end) || 1;
        const cx = Math.floor(end.x / CELL) + 32768;
        const cz = Math.floor(end.z / CELL) + 32768;
        let best = -1, bestDot = 0.45, flip = false;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const bucket = endGrid.get((cx + dx) * 65536 + (cz + dz));
            if (!bucket) continue;
            for (let b = 0; b < bucket.length; b++) {
              const i = bucket[b];
              if (used[i]) continue;
              const cand = valid[i];
              if ((cand.elevated === true) !== (cur.elevated === true)) continue;
              if (cur.elevated && (cand.layer ?? 1) !== (cur.layer ?? 1)) continue;
              if ((cand.isRamp === true) !== (isRamp === true)) continue;
              if (Math.abs(cand.widthM - widthM) > 2.5 && !(cand.isRamp && isRamp)) continue;
              const q = cand.pts;
              for (const rev of [false, true]) {
                const s = rev ? q[q.length - 1] : q[0], n = rev ? q[q.length - 2] : q[1];
                if (dist(s, end) > TOL) continue;
                const l1 = dist(s, n) || 1;
                const dot = ((end.x - prev.x) * (n.x - s.x) + (end.z - prev.z) * (n.z - s.z)) / (l0 * l1);
                if (dot > bestDot) { bestDot = dot; best = i; flip = rev; }
              }
            }
          }
        }
        if (best < 0) break;
        used[best] = 1;
        const chosen = valid[best];
        const q = chosen.pts;
        isRamp = isRamp || chosen.isRamp;
        widthM = Math.max(widthM, chosen.widthM);
        pts = pts.concat((flip ? [...q].reverse() : q).slice(1));
        if (elevM && chosen.elevM && chosen.elevM.length === q.length) {
          const qe = flip ? [...chosen.elevM].reverse() : chosen.elevM;
          elevM = elevM.concat(qe.slice(1));
        } else {
          elevM = undefined;
        }
      }
      pts = [...pts].reverse();
      if (elevM) elevM = [...elevM].reverse();
    }
    out.push({ pts, elevM, widthM, oneway: cur.oneway, cls: cur.cls, layer: cur.layer, isRamp, elevated: cur.elevated, noSidewalk: cur.noSidewalk });
  }
  return out;
}

/** 같은 간격(STEP_M)으로 다시 찍은 점. */
function resample(pts: XZ[], step: number): XZ[] {
  const out: XZ[] = [pts[0]];
  let left = step;
  for (let k = 1; k < pts.length; k++) {
    const p = pts[k - 1], q = pts[k], len = dist(p, q);
    let s = left;
    for (; s <= len; s += step) out.push({ x: p.x + ((q.x - p.x) * s) / len, z: p.z + ((q.z - p.z) * s) / len });
    left = s - len;
  }
  const end = pts[pts.length - 1];
  if (dist(out[out.length - 1], end) > 0.5) out.push(end);
  return out;
}

/** 점과 RDN1 절대 고도(elevM)를 같은 간격으로 함께 보간합니다. */
function resampleWithElev(pts: XZ[], elevM: number[] | undefined, step: number): { pts: XZ[]; elevM?: number[] } {
  if (!elevM || elevM.length !== pts.length) return { pts: resample(pts, step) };
  const outPts: XZ[] = [pts[0]];
  const outElev: number[] = [elevM[0]];
  let left = step;
  for (let k = 1; k < pts.length; k++) {
    const p = pts[k - 1], q = pts[k], len = dist(p, q);
    const z0 = elevM[k - 1], z1 = elevM[k];
    let s = left;
    for (; s <= len; s += step) {
      const f = len > 1e-6 ? s / len : 0;
      outPts.push({ x: p.x + (q.x - p.x) * f, z: p.z + (q.z - p.z) * f });
      outElev.push(z0 + (z1 - z0) * f);
    }
    left = s - len;
  }
  const end = pts[pts.length - 1];
  if (dist(outPts[outPts.length - 1], end) > 0.5) {
    outPts.push(end);
    outElev.push(elevM[elevM.length - 1]);
  }
  return { pts: outPts, elevM: outElev };
}

interface DeckAABB { minX: number; maxX: number; minZ: number; maxZ: number }
function deckAABB(d: BridgeDeck): DeckAABB {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < d.pts.length; i++) {
    const pt = d.pts[i];
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.z < minZ) minZ = pt.z;
    if (pt.z > maxZ) maxZ = pt.z;
  }
  return { minX, maxX, minZ, maxZ };
}

const deckAABBCache = new WeakMap<readonly BridgeDeck[], DeckAABB[]>();
function getDeckAABBs(decks: readonly BridgeDeck[]): DeckAABB[] {
  let arr = deckAABBCache.get(decks);
  if (!arr || arr.length !== decks.length) {
    arr = decks.map(deckAABB);
    deckAABBCache.set(decks, arr);
  }
  return arr;
}

/** 점 q 가 다른 상판(self 제외)의 중심선과 가장 가까운 자리의 띄움 높이(없으면 null) — 방향 정합성으로 입체교차 오연결을 막고, 물 위 다리는 둑 끝단 거리에 맞춰 보간합니다. */
function connectedDeckLift(
  decks: BridgeDeck[],
  aabbs: DeckAABB[],
  self: BridgeDeck,
  q: XZ,
  dir: XZ,
  wet: (x: number, z: number) => boolean,
  allowClimb: boolean,
): number | null {
  let bestScore = Infinity;
  let bestLift: number | null = null;
  for (let idx = 0; idx < decks.length; idx++) {
    const o = decks[idx];
    if (o === self) continue;
    const tol = Math.max(self.widthM, o.widthM) * 0.5 + 10;
    const b = aabbs[idx];
    if (q.x < b.minX - tol || q.x > b.maxX + tol || q.z < b.minZ - tol || q.z > b.maxZ + tol) continue;
    const tol2 = tol * tol;
    for (let k = 1; k < o.pts.length; k++) {
      const p0 = o.pts[k - 1], p1 = o.pts[k], ex = p1.x - p0.x, ez = p1.z - p0.z, l2 = ex * ex + ez * ez;
      if (l2 < 1e-6) continue;
      const u = Math.max(0, Math.min(1, ((q.x - p0.x) * ex + (q.z - p0.z) * ez) / l2));
      const hx = p0.x + ex * u, hz = p0.z + ez * u;
      const dx = q.x - hx, dz = q.z - hz;
      const d2 = dx * dx + dz * dz;
      if (d2 > tol2) continue;
      const l = Math.sqrt(l2);
      const align = Math.abs((dir.x * ex + dir.z * ez) / l);
      const nearOtherEnd = dist({ x: hx, z: hz }, o.pts[0]) < 15 || dist({ x: hx, z: hz }, o.pts[o.pts.length - 1]) < 15;
      // 직교하는 하부/상부 입체교차로를 잘못 이어붙이지 않도록 방향 정합성을 확인합니다.
      if (align < 0.45 && !nearOtherEnd) continue;
      let lift: number;
      if (o.kind === 'viaduct' && o.lifts) {
        lift = o.lifts[k - 1] + (o.lifts[k] - o.lifts[k - 1]) * u;
      } else if (wet(hx, hz)) {
        lift = VIADUCT_CLEARANCE_M;
      } else {
        // 물 위 다리의 둑 끝점(a, b)은 지면/성토 높이, 물가 쪽으로 갈수록 고가 높이로 부드럽게 올립니다.
        const dEnd = Math.min(dist({ x: hx, z: hz }, o.a), dist({ x: hx, z: hz }, o.b));
        const spanHalf = Math.max(30, Math.min(95, dist(o.a, o.b) * 0.25));
        const f = Math.max(0, Math.min(1, dEnd / spanHalf));
        const sf = f * f * (3 - 2 * f);
        lift = EMBANKMENT_LIFT_M + (VIADUCT_CLEARANCE_M - EMBANKMENT_LIFT_M) * sf;
      }
      // 지상 성토 본선이 직교/사선 고가 위로 빨려 올라가지 않게 보호합니다.
      if (!allowClimb && lift > EMBANKMENT_LIFT_M + 1.5 && align < 0.72) continue;
      const score = Math.sqrt(d2) + (1 - align) * 6;
      if (score < bestScore) {
        bestScore = score;
        bestLift = lift;
      }
    }
  }
  return bestLift;
}

/** 물 위 다리(`kind: 'water'`)와 도심 고가도로(`kind: 'viaduct'`)를 모두 상판으로 뽑습니다. */
export function decksFromChains(
  chains: Chain[],
  wet: (x: number, z: number) => boolean,
  reachM = REACH_M,
  includeWater = true,
): BridgeDeck[] {
  const raw: Chain[] = [];
  const viaductChains: Chain[] = [];
  for (const c of chains) {
    const coreRes = resampleWithElev(c.pts, c.elevM, STEP_M);
    const core = coreRes.pts;
    if (core.length < 2) continue;
    // 다리 선이 물가 칸에서 끝나면 그 방향으로 30 m 까지 이어 마른 땅을 찾습니다.
    const extend = (end: XZ, prev: XZ): XZ[] => {
      const l = dist(end, prev) || 1, add: XZ[] = [];
      for (let k = 1; k <= 6 && wet(add.length ? add[add.length - 1].x : end.x, add.length ? add[add.length - 1].z : end.z); k++) {
        add.push({ x: end.x + ((end.x - prev.x) / l) * STEP_M * k, z: end.z + ((end.z - prev.z) / l) * STEP_M * k });
      }
      return add;
    };
    const checkWater = includeWater && c.elevated !== false;
    const ext0 = checkWater ? extend(core[0], core[1]).reverse() : [];
    const ext1 = checkWater ? extend(core[core.length - 1], core[core.length - 2]) : [];
    const p = checkWater ? [...ext0, ...core, ...ext1] : core;
    const w = checkWater ? p.map((q) => wet(q.x, q.z)) : [];
    const spans: [number, number][] = [];
    for (let i = 0; checkWater && i < p.length; i++) {
      if (!w[i]) continue;
      let j = i;
      while (j + 1 < p.length && w[j + 1]) j++;
      if (i > 0 && j < p.length - 1) {
        // 건너는가, 따라가는가: 도로와 직각인 양쪽으로 물이 어디까지 이어지나. 바로 옆 섬(마포대교 옆 밤섬)에 걸리지 않게 세 자리에서 봅니다.
        const span = (j - i + 1) * STEP_M;
        const m = p[(i + j) >> 1], e = p[j + 1], s = p[i - 1], l = dist(s, e) || 1;
        const nx = -(e.z - s.z) / l, nz = (e.x - s.x) / l;
        const ext = (sg: number) => Math.max(...[0.25, 0.5, 0.75].map((f) => {
          const c = p[Math.round(i + (j - i) * f)];
          let r = 0;
          while (r < span && wet(c.x + nx * sg * (r + STEP_M), c.z + nz * sg * (r + STEP_M))) r += STEP_M;
          return r;
        }));
        const inside = Math.hypot(m.x, m.z) < reachM;
        if (inside && (span <= 15 || Math.min(ext(1), ext(-1)) >= span * 0.25)) spans.push([i, j]);
      }
      i = j;
    }
    const fitsViaduct = (c.isRamp || !c.cls || VIADUCT_CLASSES.has(c.cls)) && (c.isRamp ? c.widthM >= MIN_RAMP_WIDTH_M : c.widthM >= MIN_VIADUCT_WIDTH_M);
    if (spans.length > 0) {
      const covered: [number, number][] = [];
      const nPre = ext0.length;
      for (let k = 0; k < spans.length; k++) {
        const [i] = spans[k];
        let j = spans[k][1];
        while (k + 1 < spans.length && (spans[k + 1][0] - j) * STEP_M <= ISLAND_GAP_M) j = spans[++k][1];
        const r = Math.round(Math.min(BANK_REACH_M, 40 + (j - i + 1) * STEP_M) / STEP_M);
        const loP = Math.max(0, i - r), hiP = Math.min(p.length - 1, j + r);
        raw.push({ pts: p.slice(loP, hiP + 1), widthM: c.widthM, oneway: c.oneway, noSidewalk: c.noSidewalk });
        covered.push([Math.max(0, loP - nPre), Math.min(core.length - 1, hiP - nPre)]);
      }
      // 물 위 다리 구간 바깥의 육지 접속 고가 구간도 버리지 않고 도심 고가 후보로 살립니다.
      if (fitsViaduct) {
        covered.sort((a, b) => a[0] - b[0]);
        let cursor = 0;
        const pushDry = (s: number, e: number) => {
          if (e - s < 2) return;
          viaductChains.push({
            ...c,
            pts: core.slice(s, e + 1),
            elevM: coreRes.elevM ? coreRes.elevM.slice(s, e + 1) : undefined,
          });
        };
        for (const [lo, hi] of covered) {
          if (lo > cursor) pushDry(cursor, Math.min(core.length - 1, lo));
          if (hi > cursor) cursor = hi;
        }
        if (cursor < core.length - 1) pushDry(cursor, core.length - 1);
      }
    } else if (fitsViaduct) {
      // 물 위 다리가 아닌 간선 고가도로 및 IC/JC 램프는 도심 고가 후보로 모읍니다.
      viaductChains.push(c);
    }
  }
  // 나란한 왕복 상판은 같은 두 둑 점을 써서 높이를 맞춥니다(긴 것부터).
  raw.sort((m, n) => n.pts.length - m.pts.length);
  const out: BridgeDeck[] = [];
  for (const d of raw) {
    let a = d.pts[0], b = d.pts[d.pts.length - 1];
    const l = dist(a, b);
    if (l < 8 || l < MIN_STRAIGHT * d.pts.reduce((sum, q, k) => sum + (k > 0 ? dist(d.pts[k - 1], q) : 0), 0)) continue;
    const mate = out.find((o) => {
      const L = dist(o.a, o.b), ux = (o.b.x - o.a.x) / L, uz = (o.b.z - o.a.z) / L;
      if (Math.abs(((b.x - a.x) * ux + (b.z - a.z) * uz) / l) < 0.97) return false;
      const off = (q: XZ) => Math.abs((q.x - o.a.x) * -uz + (q.z - o.a.z) * ux), along = (q: XZ) => ((q.x - o.a.x) * ux + (q.z - o.a.z) * uz) / L;
      const lo = Math.min(along(a), along(b)), hi = Math.max(along(a), along(b));
      return Math.max(off(a), off(b)) < 45 && lo > -0.15 && hi < 1.15 && hi - lo > 0.6;
    });
    if (mate) { a = mate.a; b = mate.b; }
    const L = dist(a, b), ux = (b.x - a.x) / L, uz = (b.z - a.z) / L;
    const pts = resample(d.pts, MESH_STEP_M);
    out.push({
      pts, a, b, widthM: d.widthM, lanes: laneCountFor(d.widthM), oneway: d.oneway === true, yellow: false, landM: mate ? Math.min(40, l / 3) : 0,
      t: pts.map((q) => Math.min(1, Math.max(0, ((q.x - a.x) * ux + (q.z - a.z) * uz) / L))),
      kind: 'water',
      noSidewalk: d.noSidewalk,
    });
  }
  // 도심 고가도로 및 지상 고속화도로 성토 상판 생성: 성토 본선 → 고가 본선 → 램프 순으로 3회 수렴시켜 접합부 단차를 없앱니다.
  const unitDir = (a: XZ, b: XZ): XZ => {
    const l = dist(a, b) || 1;
    return { x: (b.x - a.x) / l, z: (b.z - a.z) / l };
  };
  const viaducts: {
    deck: BridgeDeck;
    along: number[];
    len: number;
    baseLift: number;
    elevated: boolean;
    isRamp: boolean;
    dir0: XZ;
    dir1: XZ;
    connected: boolean;
  }[] = [];
  for (const c of viaductChains) {
    const resampled = resampleWithElev(c.pts, c.elevM, MESH_STEP_M);
    const pts = resampled.pts;
    if (pts.length < 2) continue;
    const along = [0];
    let inReach = false;
    for (let k = 0; k < pts.length; k++) {
      if (k > 0) along.push(along[k - 1] + dist(pts[k - 1], pts[k]));
      if (Math.hypot(pts[k].x, pts[k].z) < reachM) inReach = true;
    }
    const len = along[pts.length - 1];
    if (!inReach || len < MIN_VIADUCT_LEN_M) continue;
    const elevated = c.elevated !== false;
    const baseLift = elevated
      ? VIADUCT_CLEARANCE_M + Math.max(0, Math.min(3, (c.layer ?? 1) - 1)) * VIADUCT_LAYER_STEP_M
      : EMBANKMENT_LIFT_M;
    const deck: BridgeDeck = {
      pts, a: pts[0], b: pts[pts.length - 1], widthM: c.widthM, lanes: laneCountFor(c.widthM), oneway: c.oneway === true, yellow: false, landM: 0,
      t: along.map((s) => (len > 1e-3 ? s / len : 0)),
      kind: 'viaduct',
      lifts: new Array(pts.length).fill(baseLift),
      absElevM: resampled.elevM,
      noSidewalk: c.noSidewalk,
    };
    const dir0 = unitDir(pts[0], pts[1]);
    const dir1 = unitDir(pts[pts.length - 2], pts[pts.length - 1]);
    viaducts.push({ deck, along, len, baseLift, elevated, isRamp: c.isRamp === true, dir0, dir1, connected: false });
    out.push(deck);
  }
  const priority = (v: { elevated: boolean; isRamp: boolean }) => (v.isRamp ? 2 : v.elevated ? 1 : 0);
  viaducts.sort((m, n) => priority(m) - priority(n));
  const outAABBs = out.map(deckAABB);
  const smooth = (u: number) => u * u * (3 - 2 * u);
  for (let pass = 0; pass < 3; pass++) {
    for (const v of viaducts) {
      const { deck, along, len, baseLift, elevated, isRamp, dir0, dir1 } = v;
      const allowClimb = elevated || isRamp;
      const startSnap = connectedDeckLift(out, outAABBs, deck, deck.pts[0], dir0, wet, allowClimb);
      const endSnap = connectedDeckLift(out, outAABBs, deck, deck.pts[deck.pts.length - 1], dir1, wet, allowClimb);
      const startConn = startSnap !== null;
      const endConn = endSnap !== null;
      v.connected = startConn || endConn;
      const targetStart = startSnap ?? 0;
      const targetEnd = endSnap ?? 0;
      const rampM = elevated ? Math.min(VIADUCT_RAMP_M, len * 0.48) : Math.min(28, len * 0.48);
      const slopeCap = !elevated
        ? baseLift
        : (!startConn && !endConn ? (len * 0.5) * VIADUCT_MAX_SLOPE : (!startConn || !endConn ? len * VIADUCT_MAX_SLOPE : baseLift));
      const bodyLift = Math.min(baseLift, slopeCap);
      const directBlend = (isRamp && startConn && endConn) || (startConn && endConn && len <= 2 * rampM);
      const oneEndRamp = isRamp && elevated && (startConn !== endConn) && len <= 120;
      deck.lifts = along.map((s) => {
        if (directBlend) {
          const u = len > 1e-3 ? smooth(Math.max(0, Math.min(1, s / len))) : 0;
          return targetStart + (targetEnd - targetStart) * u;
        }
        if (oneEndRamp) {
          const w = startConn
            ? smooth(Math.max(0, Math.min(1, (len - s) / Math.max(1, len))))
            : smooth(Math.max(0, Math.min(1, s / Math.max(1, len))));
          return (startConn ? targetStart : targetEnd) * w;
        }
        const e0 = 1 - smooth(Math.max(0, Math.min(1, s / Math.max(1, rampM))));
        const e1 = 1 - smooth(Math.max(0, Math.min(1, (len - s) / Math.max(1, rampM))));
        return bodyLift + (targetStart - bodyLift) * e0 + (targetEnd - bodyLift) * e1;
      });
    }
  }
  const drop = new Set<BridgeDeck>();
  for (const v of viaducts) {
    if (!v.connected && v.len < MIN_ISOLATED_VIADUCT_LEN_M) drop.add(v.deck);
  }
  return drop.size > 0 ? out.filter((d) => !drop.has(d)) : out;
}

/** 상판 목록, 그 밑을 지나는 땅 위 도로인가(칠을 지우면 안 되는 자리), 터널/지하차도 출입구 포탈 목록. */
export interface BridgeSet {
  decks: BridgeDeck[];
  groundRoad: (x: number, z: number) => boolean;
  portals?: TunnelPortal[];
}
const cache = new Map<string, Promise<BridgeSet>>();

interface OpenEndpoint { pt: XZ; elevM?: number }

function detectTunnelPortals(
  tunnels: { pts: XZ[]; widthM: number }[],
  openEndpoints: OpenEndpoint[],
): TunnelPortal[] {
  if (tunnels.length === 0 || openEndpoints.length === 0) return [];
  const MATCH_TOL = 12;
  const DEDUPE_TOL = 8;
  const CELL = 16;
  const gGrid = new Map<number, OpenEndpoint[]>();
  for (let i = 0; i < openEndpoints.length; i++) {
    const oe = openEndpoints[i];
    const k = cellKey(oe.pt.x, oe.pt.z, CELL);
    let arr = gGrid.get(k);
    if (!arr) { arr = []; gGrid.set(k, arr); }
    arr.push(oe);
  }
  const pGrid = new Map<number, TunnelPortal[]>();
  const portals: TunnelPortal[] = [];
  for (const tn of tunnels) {
    if (tn.pts.length < 2) continue;
    const ends: [XZ, XZ][] = [
      [tn.pts[0], tn.pts[1]],
      [tn.pts[tn.pts.length - 1], tn.pts[tn.pts.length - 2]],
    ];
    for (const [end, inside] of ends) {
      if (Math.hypot(end.x, end.z) > REACH_M) continue;
      const cx = Math.floor(end.x / CELL) + 32768;
      const cz = Math.floor(end.z / CELL) + 32768;
      let bestD = Infinity;
      let matchedElev: number | undefined;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const bucket = gGrid.get((cx + dx) * 65536 + (cz + dz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const d0 = dist(end, bucket[i].pt);
            if (d0 <= MATCH_TOL && d0 < bestD) {
              bestD = d0;
              matchedElev = bucket[i].elevM;
            }
          }
        }
      }
      if (bestD > MATCH_TOL) continue;
      const l = dist(inside, end);
      if (l < 1e-3) continue;
      const dirX = (end.x - inside.x) / l;
      const dirZ = (end.z - inside.z) / l;
      let dup = false;
      outerDup: for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const bucket = pGrid.get((cx + dx) * 65536 + (cz + dz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            if (dist(bucket[i], end) < DEDUPE_TOL) { dup = true; break outerDup; }
          }
        }
      }
      if (!dup) {
        const portal: TunnelPortal = { x: end.x, z: end.z, dx: dirX, dz: dirZ, widthM: tn.widthM, absElevM: matchedElev };
        portals.push(portal);
        const pk = cx * 65536 + cz;
        let parr = pGrid.get(pk);
        if (!parr) { parr = []; pGrid.set(pk, parr); }
        parr.push(portal);
      }
    }
  }
  return portals;
}

async function loadAt(lat: number, lon: number, mvt: BridgeMvtLoader, includeWater: boolean): Promise<BridgeSet> {
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const grid = new CellGrid(), ground = new CellGrid();
  const lines: Chain[] = [];
  const prebakedItems: {
    pts: XZ[];
    absElevM: number[];
    lifts: number[];
    banksRad?: number[];
    widthM: number;
    lanes: number;
    oneway: boolean;
    cls: string;
    layer: number;
    bridge: boolean;
    ramp: boolean;
    noSidewalk: boolean;
  }[] = [];
  const tunnels: { pts: XZ[]; widthM: number }[] = [];
  const openEndpoints: OpenEndpoint[] = [];
  let failed = 0;
  await Promise.all(mvt.tileListForRadius(lat, lon, REACH_M + 200, 13).map(async (tc) => {
    const rdnRaw = await fetchCustomRoadsTile(tc.z, tc.x, tc.y).catch(() => null);
    const rdn = rdnRaw ? decodeRdn1Tile(rdnRaw) : null;
    if (rdn && rdn.globalBaked && rdn.hasZ) {
      // RDN1 v2 글로벌 3D 사전 베이크 통합 경로: 수계/MVT 조회 없이 교량·고가·램프·터널·지하도를 단일 3D 도로망으로 처리합니다.
      for (const e of rdn.edges) {
        if (e.pts.length < 2) continue;
        const pts: XZ[] = e.pts.map((pt) => ({ x: (pt[1] - lon) * mLon, z: -(pt[0] - lat) * mLat }));
        if (e.tunnel) {
          tunnels.push({ pts, widthM: e.widthM });
          continue;
        }
        if (e.bakedDeck && e.lifts && e.pts.every((pt) => pt[2] !== null)) {
          const absElevM = e.pts.map((pt) => pt[2] as number);
          let inReach = false;
          for (let k = 0; k < pts.length; k++) {
            if (Math.hypot(pts[k].x, pts[k].z) < REACH_M) { inReach = true; break; }
          }
          if (inReach) {
            prebakedItems.push({
              pts,
              absElevM,
              lifts: e.lifts,
              banksRad: e.banksDeg?.map((deg) => (deg * Math.PI) / 180),
              widthM: e.widthM,
              lanes: e.lanes > 0 ? e.lanes : laneCountFor(e.widthM),
              oneway: e.oneway !== 0,
              cls: e.cls,
              layer: Math.max(1, e.layer),
              bridge: e.bridge,
              ramp: e.ramp,
              noSidewalk: e.noSidewalk,
            });
          }
          // 고가/교량/램프 끝점에서 바로 터널로 진입하는 경우도 포탈 후보로 등록
          const p0 = pts[0], p1 = pts[pts.length - 1];
          if (Math.hypot(p0.x, p0.z) <= REACH_M + 40) openEndpoints.push({ pt: p0, elevM: absElevM[0] });
          if (Math.hypot(p1.x, p1.z) <= REACH_M + 40) openEndpoints.push({ pt: p1, elevM: absElevM[absElevM.length - 1] });
          continue;
        }
        ground.line(pts, e.widthM * 0.5 + 3);
        if (e.widthM >= 4) {
          const p0 = pts[0], p1 = pts[pts.length - 1];
          const z0 = e.pts[0][2] ?? undefined;
          const z1 = e.pts[e.pts.length - 1][2] ?? undefined;
          if (Math.hypot(p0.x, p0.z) <= REACH_M + 40) openEndpoints.push({ pt: p0, elevM: z0 });
          if (Math.hypot(p1.x, p1.z) <= REACH_M + 40) openEndpoints.push({ pt: p1, elevM: z1 });
        }
      }
      return;
    }
    const raw = await mvt.fetchMvtTileRaw(tc).catch(() => null);
    if (!raw) { failed++; return; }
    const wanted = rdn ? new Set(['water', 'waterway']) : new Set(['water', 'waterway', 'transportation']);
    const { water, waterway, transportation } = mvt.decodeMvtTile(raw, wanted);
    const local = (p: { x: number; y: number }, ext: number): XZ => {
      const c = mvt.tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, ext);
      return { x: (c.lon - lon) * mLon, z: -(c.lat - lat) * mLat };
    };
    if (includeWater) {
      for (const f of water?.features ?? []) if (f.type === 3) grid.polygon(f.rings.map((r) => r.map((p) => local(p, water?.extent || 4096))));
      for (const f of waterway?.features ?? []) {
        const br = String(f.props.brunnel ?? '');
        if (f.type !== 2 || br === 'tunnel' || br === 'culvert') continue;
        const h = WATERWAY_HALF_M[String(f.props.class ?? '').toLowerCase()] ?? 2.6;
        for (const r of f.rings) grid.line(r.map((p) => local(p, waterway?.extent || 4096)), h);
      }
    }
    if (rdn) {
      const rdnEdges = rdn.edges;
      const localPtsList: (XZ[] | null)[] = new Array(rdnEdges.length);
      const isElevDeck: boolean[] = new Array(rdnEdges.length);
      const elevatedNodes = new Set<number>();
      const elevEndGrid = new Map<number, XZ[]>();
      const ELEV_CELL = 8;
      const ELEV_TOL = 8;
      const addElevEnd = (pt: XZ) => {
        const k = cellKey(pt.x, pt.z, ELEV_CELL);
        let arr = elevEndGrid.get(k);
        if (!arr) { arr = []; elevEndGrid.set(k, arr); }
        arr.push(pt);
      };
      const nearElevEnd = (pt: XZ): boolean => {
        const cx = Math.floor(pt.x / ELEV_CELL) + 32768;
        const cz = Math.floor(pt.z / ELEV_CELL) + 32768;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const bucket = elevEndGrid.get((cx + dx) * 65536 + (cz + dz));
            if (!bucket) continue;
            for (let i = 0; i < bucket.length; i++) {
              if (dist(pt, bucket[i]) <= ELEV_TOL) return true;
            }
          }
        }
        return false;
      };
      // 1패스: 실제 교량 · 고가 엣지 식별 및 접속 끝점/노드 수집
      for (let i = 0; i < rdnEdges.length; i++) {
        const e = rdnEdges[i];
        if (e.pts.length < 2) { localPtsList[i] = null; isElevDeck[i] = false; continue; }
        const pts: XZ[] = e.pts.map((pt) => ({ x: (pt[1] - lon) * mLon, z: -(pt[0] - lat) * mLat }));
        localPtsList[i] = pts;
        if (e.tunnel) { isElevDeck[i] = false; continue; }
        const isBridge = e.bridge;
        const isElevated = isBridge || e.layer >= 1;
        const fitsViaductWidth = (e.ramp || VIADUCT_CLASSES.has(e.cls)) && (e.ramp ? e.widthM >= MIN_RAMP_WIDTH_M : e.widthM >= MIN_VIADUCT_WIDTH_M);
        const promote = isBridge ? (includeWater || fitsViaductWidth) : (isElevated && fitsViaductWidth);
        isElevDeck[i] = promote;
        if (promote) {
          if (e.uNode !== 0xffff) elevatedNodes.add(e.uNode);
          if (e.vNode !== 0xffff) elevatedNodes.add(e.vNode);
          addElevEnd(pts[0]);
          addElevEnd(pts[pts.length - 1]);
        }
      }
      // 2패스: 고가 본선 + 고가 끝점에 직접 연결되는 합류/진출입 램프(layer=0)를 3D 램프 상판으로 승격
      for (let i = 0; i < rdnEdges.length; i++) {
        const e = rdnEdges[i];
        const pts = localPtsList[i];
        if (!pts) continue;
        if (e.tunnel) {
          tunnels.push({ pts, widthM: e.widthM });
          continue;
        }
        if (isElevDeck[i]) {
          const elevM = rdn.hasZ && e.pts.every((pt) => pt[2] !== null)
            ? e.pts.map((pt) => pt[2] as number)
            : undefined;
          lines.push({
            widthM: e.widthM,
            oneway: e.oneway !== 0,
            cls: e.cls,
            layer: Math.max(1, e.layer),
            isRamp: e.ramp,
            elevated: true,
            noSidewalk: e.noSidewalk,
            pts,
            elevM,
          });
          continue;
        }
        const p0 = pts[0], p1 = pts[pts.length - 1];
        const isApproachRamp = e.ramp && e.widthM >= MIN_RAMP_WIDTH_M && (
          (e.uNode !== 0xffff && elevatedNodes.has(e.uNode)) ||
          (e.vNode !== 0xffff && elevatedNodes.has(e.vNode)) ||
          nearElevEnd(p0) || nearElevEnd(p1)
        );
        if (isApproachRamp) {
          // 접속 램프는 고가 끝점에서 지면으로 부드럽게 내려앉도록 elevated: false (상대 lift 보간)로 넘깁니다.
          lines.push({
            widthM: e.widthM,
            oneway: e.oneway !== 0,
            cls: e.cls,
            layer: 0,
            isRamp: true,
            elevated: false,
            noSidewalk: true,
            pts,
          });
          if (Math.hypot(p0.x, p0.z) <= REACH_M + 40) openEndpoints.push({ pt: p0 });
          if (Math.hypot(p1.x, p1.z) <= REACH_M + 40) openEndpoints.push({ pt: p1 });
          continue;
        }
        ground.line(pts, e.widthM * 0.5 + 3);
        if (e.widthM >= 4) {
          if (Math.hypot(p0.x, p0.z) <= REACH_M + 40) openEndpoints.push({ pt: p0 });
          if (Math.hypot(p1.x, p1.z) <= REACH_M + 40) openEndpoints.push({ pt: p1 });
        }
      }
      return;
    }
    const ext = transportation?.extent || 4096;
    for (const f of transportation?.features ?? []) {
      const cls = String(f.props.class ?? '').toLowerCase();
      const rawW = mvt.roadWidthM[cls];
      const kind = String(f.props.brunnel ?? '');
      if (f.type !== 2 || !rawW) continue;
      const isRamp = f.props.ramp === 1 || f.props.ramp === '1' || f.props.ramp === true;
      const w = isRamp ? Math.min(rawW, cls === 'motorway' ? 8.5 : cls === 'trunk' ? 8 : 7.5) : rawW;
      const rawLayer = Number(f.props.layer);
      const layer = Number.isFinite(rawLayer) ? rawLayer : 0;
      if (kind === 'tunnel' || layer < 0) {
        for (const r of f.rings) for (const piece of clipToTile(r, ext)) {
          if (piece.length > 1) tunnels.push({ pts: piece.map((p) => local(p, ext)), widthM: w });
        }
        continue;
      }
      const isBridge = kind === 'bridge';
      const isElevated = isBridge || layer >= 1;
      const fitsViaductWidth = (isRamp || VIADUCT_CLASSES.has(cls)) && (isRamp ? w >= MIN_RAMP_WIDTH_M : w >= MIN_VIADUCT_WIDTH_M);
      const promoteToDeck = isBridge ? (includeWater || fitsViaductWidth) : (isElevated && fitsViaductWidth);
      if (!promoteToDeck) {
        for (const r of f.rings) {
          const pts = r.map((p) => local(p, ext));
          ground.line(pts, w * 0.5 + 3);
          if (pts.length > 1 && rawW >= 4) {
            const p0 = pts[0], p1 = pts[pts.length - 1];
            if (Math.hypot(p0.x, p0.z) <= REACH_M + 40) openEndpoints.push({ pt: p0 });
            if (Math.hypot(p1.x, p1.z) <= REACH_M + 40) openEndpoints.push({ pt: p1 });
          }
        }
        continue;
      }
      const effLayer = Math.max(1, layer);
      const noSidewalk = EXPRESSWAY_CLASSES.has(cls) || isRamp;
      // 타일 밖 여유분을 잘라야 옆 타일 조각과 끝이 맞닿습니다.
      for (const r of f.rings) for (const piece of clipToTile(r, ext)) {
        lines.push({ widthM: w, oneway: Math.abs(Number(f.props.oneway ?? 0)) === 1, cls, layer: effLayer, isRamp, elevated: true, noSidewalk, pts: piece.map((p) => local(p, ext)) });
      }
    }
  }));
  const cacheKey = `${lat},${lon},${includeWater ? 1 : 0}`;
  if (failed > 0) cache.delete(cacheKey);
  const yellow = isYellowCentre(lat, lon);
  const prebakedDecks: BridgeDeck[] = [];
  for (const item of prebakedItems) {
    // RDN1 v2 통합 3D 상판: 수계 교차 여부와 무관하게 교량·고가·램프를 동일한 사전 베이크 좌표로 그립니다.
    const along = [0];
    for (let k = 1; k < item.pts.length; k++) along.push(along[k - 1] + dist(item.pts[k - 1], item.pts[k]));
    const len = along[along.length - 1];
    if (len < MIN_VIADUCT_LEN_M) continue;
    let maxLift = 0;
    for (let k = 0; k < item.lifts.length; k++) if (item.lifts[k] > maxLift) maxLift = item.lifts[k];
    // 램프가 본선과 합류할 때 아스팔트 윗면 Z-fighting 방지용 미세 오프셋(-0.04m)
    const absElevM = item.ramp
      ? item.absElevM.map((zVal, idx) => (item.lifts[idx] >= 1.0 ? zVal - 0.04 : zVal))
      : item.absElevM;
    const hasPiers = (item.bridge || item.layer >= 1) && len >= 40 && maxLift >= 5.5;
    prebakedDecks.push({
      pts: item.pts,
      t: along.map((s) => (len > 1e-3 ? s / len : 0)),
      a: item.pts[0],
      b: item.pts[item.pts.length - 1],
      widthM: item.widthM,
      lanes: item.lanes,
      oneway: item.oneway,
      yellow,
      landM: 0,
      kind: 'viaduct',
      lifts: item.lifts,
      absElevM,
      banksRad: item.banksRad,
      noSidewalk: item.noSidewalk,
      hasPiers,
      pierBlocked: hasPiers ? item.pts.map((p) => ground.at(p.x, p.z)) : undefined,
    });
  }
  const heuristicDecks = lines.length > 0
    ? decksFromChains(stitchBridgeLines(lines), (x, z) => grid.at(x, z), REACH_M, includeWater).map((d) => ({ ...d, yellow }))
    : [];
  const decks = prebakedDecks.length > 0 ? [...prebakedDecks, ...heuristicDecks] : heuristicDecks;
  const portals = detectTunnelPortals(tunnels, openEndpoints);
  return { decks, groundRoad: (x, z) => ground.at(x, z), portals };
}

/** 선을 [0, ext]² 안쪽 조각들로 자릅니다. */
export function clipToTile(r: { x: number; y: number }[], ext: number): { x: number; y: number }[][] {
  const out: { x: number; y: number }[][] = [];
  let cur: { x: number; y: number }[] = [];
  for (let k = 1; k < r.length; k++) {
    const p = r[k - 1], q = r[k], dx = q.x - p.x, dy = q.y - p.y;
    let t0 = 0, t1 = 1;
    for (const [d, o] of [[dx, p.x], [dy, p.y]]) {
      if (d === 0) { if (o < 0 || o > ext) t1 = -1; continue; }
      const u = (0 - o) / d, v = (ext - o) / d;
      t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
    }
    if (t1 <= t0) { if (cur.length > 1) out.push(cur); cur = []; continue; }
    if (cur.length === 0 || t0 > 0) { if (cur.length > 1) out.push(cur); cur = [{ x: p.x + dx * t0, y: p.y + dy * t0 }]; }
    cur.push({ x: p.x + dx * t1, y: p.y + dy * t1 });
    if (t1 < 1) { out.push(cur); cur = []; }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

/** 관측자 둘레 다리/고가 상판 및 터널 포탈. 물 위 다리 판별은 MVT 수계만 쓰므로 항상 포함합니다. */
export async function loadBridgeSet(lat: number, lon: number, mvt: BridgeMvtLoader): Promise<BridgeSet> {
  const includeWater = true;
  const la = Number(lat.toFixed(3)), lo = Number(lon.toFixed(3)), key = `${la},${lo},${includeWater ? 1 : 0}`;
  let job = cache.get(key);
  if (!job) {
    job = loadAt(la, lo, mvt, includeWater).catch(() => { cache.delete(key); return { decks: [], groundRoad: () => false, portals: [] }; });
    cache.set(key, job);
    if (cache.size > 4) cache.delete(cache.keys().next().value!);
  }
  const set = await job;
  const dx = (lo - lon) * 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)), dz = -(la - lat) * 111320;
  if (dx === 0 && dz === 0) return set;
  const mv = (p: XZ): XZ => ({ x: p.x + dx, z: p.z + dz });
  return {
    decks: set.decks.map((d) => ({ ...d, pts: d.pts.map(mv), a: mv(d.a), b: mv(d.b) })),
    groundRoad: (x, z) => set.groundRoad(x - dx, z - dz),
    portals: set.portals?.map((p) => ({ ...p, x: p.x + dx, z: p.z + dz })),
  };
}

export interface DeckHit {
  deck: BridgeDeck;
  t: number;
  liftM?: number;
  absElevM?: number;
  center?: XZ;
}

/** 상판 위 가로등 정점/인스턴스 속성 인코딩(WebGL2 BuildingField · WebGPU WebGpuStreetLamps 공용). */
export function deckLampEncoding(hit: DeckHit, dx = 0, dz = 0): { ab: [number, number, number, number]; t: number } {
  if (hit.deck.kind === 'viaduct' && hit.center) {
    const cx = hit.center.x + dx, cz = hit.center.z + dz;
    const t = hit.absElevM !== undefined ? DECK_ABS_T_BASE + hit.absElevM : 3 + (hit.liftM ?? 0);
    return { ab: [cx, cz, cx, cz], t };
  }
  return {
    ab: [hit.deck.a.x + dx, hit.deck.a.z + dz, hit.deck.b.x + dx, hit.deck.b.z + dz],
    t: 1 + hit.t,
  };
}

/** 이 자리가 상판 위인가 — 위면 높이를 정하는 둑 두 점과 비율(도심 고가도로는 중심선 자리와 띄움/절대 높이). */
export function deckAt(decks: readonly BridgeDeck[], x: number, z: number, padM = 0): DeckHit | null {
  const aabbs = getDeckAABBs(decks);
  for (let idx = 0; idx < decks.length; idx++) {
    const deck = decks[idx];
    const r = deck.widthM * 0.5 + padM;
    const b = aabbs[idx];
    if (x < b.minX - r || x > b.maxX + r || z < b.minZ - r || z > b.maxZ + r) continue;
    for (let k = 1; k < deck.pts.length; k++) {
      const p = deck.pts[k - 1], q = deck.pts[k], ex = q.x - p.x, ez = q.z - p.z, l2 = ex * ex + ez * ez;
      if (l2 < 1e-6) continue;
      const u = ((x - p.x) * ex + (z - p.z) * ez) / l2;
      if (u < 0 || u > 1) continue;
      if (Math.abs((x - p.x) * ez - (z - p.z) * ex) > r * Math.sqrt(l2)) continue;
      const t = deck.t[k - 1] + (deck.t[k] - deck.t[k - 1]) * u;
      if (deck.kind === 'viaduct' && deck.lifts) {
        const liftM = deck.lifts[k - 1] + (deck.lifts[k] - deck.lifts[k - 1]) * u;
        const absElevM = deck.absElevM
          ? deck.absElevM[k - 1] + (deck.absElevM[k] - deck.absElevM[k - 1]) * u
          : undefined;
        return { deck, t, liftM, absElevM, center: { x: p.x + ex * u, z: p.z + ez * u } };
      }
      return { deck, t };
    }
  }
  return null;
}

/** 상판 아래에 칠해 둔 다리 도로와 가로등 웅덩이를 지웁니다(그 밑을 지나는 땅 위 도로와 이어지는 도로는 그대로). */
export function clearPaveUnderDecks<
  T extends {
    pave?: { data: Uint8Array; size: number; halfM: number; lamp?: Uint8Array };
    waterHi?: { data: Uint8Array; size: number; halfM: number };
  },
>(mask: T, { decks, groundRoad }: BridgeSet): T {
  const pave = mask.pave, wh = mask.waterHi;
  if (!pave || !wh || wh.size !== pave.size || decks.length === 0) return mask;
  const n = pave.size, H = pave.halfM, cell = (2 * H) / n;
  const data = new Uint8Array(pave.data), lamp = pave.lamp ? new Uint8Array(pave.lamp) : undefined;
  for (const d of decks) {
    const r = d.widthM * 0.5 + 9;   // 도로 칠의 인도 · 번짐까지
    let total = 0, before = 0;
    for (let k = 1; k < d.pts.length; k++) total += dist(d.pts[k - 1], d.pts[k]);
    for (let k = 1; k < d.pts.length; k++) {
      const p = d.pts[k - 1], q = d.pts[k], l = dist(p, q);
      const from = before; before += l;
      if (l < 1e-3) continue;
      const ux = (q.x - p.x) / l, uz = (q.z - p.z) / l;
      const ix = (v: number) => Math.min(n - 1, Math.max(0, Math.floor((v + H) / cell)));
      if (Math.max(Math.abs((p.x + q.x) / 2), Math.abs((p.z + q.z) / 2)) > H + r) continue;
      for (let j = ix(Math.min(p.z, q.z) - r); j <= ix(Math.max(p.z, q.z) + r); j++) {
        for (let i = ix(Math.min(p.x, q.x) - r); i <= ix(Math.max(p.x, q.x) + r); i++) {
          const o = j * n + i;
          const gx = (i + 0.5) * cell - H, gz = (j + 0.5) * cell - H, x = gx - p.x, z = gz - p.z, s = x * ux + z * uz;
          if (s < -cell || s > l + cell || Math.abs(x * uz - z * ux) > r) continue;
          // 뭍의 양 끝은 칠을 남겨 상판과 땅 위 길이 겹치게 합니다(칠 가장자리가 번져 있어 딱 맞춰 지우면 틈이 보임).
          if (wh.data[o] < 96 && (groundRoad(gx, gz) || Math.min(from + s, total - from - s) < END_KEEP_M)) continue;
          data[2 * o] = 0; data[2 * o + 1] = 0;
          if (lamp) lamp[o] = 0;
        }
      }
    }
  }
  return { ...mask, pave: { ...pave, data, lamp } } as T;
}

export type DeckMesh = {
  positions: Float32Array;
  normals: Float32Array;
  groundPos: Float32Array;
  wallCoords: Float32Array;
  styles?: Float32Array;
  buildingCount: number;
  vertexCount: number;
  deckAB: Float32Array;
  deckT: Float32Array;
  deckEnd: Float32Array;
};

/** 점 p 에서 옆(m)으로 나란한 다른 상판의 중심선까지 거리(+ · − 쪽). 없으면 0. */
function sideGap(decks: BridgeDeck[], aabbs: DeckAABB[], self: BridgeDeck, p: XZ, m: XZ): [number, number] {
  let plus = 0, minus = 0;
  for (let idx = 0; idx < decks.length; idx++) {
    const o = decks[idx];
    if (o === self) continue;
    const reach = (self.widthM + o.widthM) * 0.5 + 8;
    const b = aabbs[idx];
    if (p.x < b.minX - reach || p.x > b.maxX + reach || p.z < b.minZ - reach || p.z > b.maxZ + reach) continue;
    for (let k = 1; k < o.pts.length; k++) {
      const a = o.pts[k - 1], ex = o.pts[k].x - a.x, ez = o.pts[k].z - a.z, l = Math.hypot(ex, ez);
      if (l < 1e-3) continue;
      const det = m.z * ex - m.x * ez;
      if (Math.abs(det) < 0.94 * l) continue;   // 나란하지 않음
      const ax = a.x - p.x, az = a.z - p.z, u = (az * ex - ax * ez) / det, v = (m.x * az - m.z * ax) / det;
      if (v < 0 || v > 1 || Math.abs(u) > reach || Math.abs(u) < 2) continue;
      if (u > 0) plus = plus === 0 ? u : Math.min(plus, u); else minus = minus === 0 ? -u : Math.min(minus, -u);
    }
  }
  return [plus, minus];
}

/** 상판 및 터널 포탈 메시. 건물 정점 형식에 둑 두 점(aDeckAB)과 비율+1(aDeckT, 0 = 상판 아님, >= 2.5 = 지면 상대 높이)을 더했습니다. */
export function buildDeckMesh(decks: BridgeDeck[], portals?: readonly TunnelPortal[]): DeckMesh | null {
  const pos: number[] = [], nor: number[] = [], gnd: number[] = [], wall: number[] = [], ab: number[] = [], tt: number[] = [], en: number[] = [];
  const aabbs = getDeckAABBs(decks);
  for (const d of decks) {
    const n = d.pts.length, h = d.widthM * 0.5;
    const isViaduct = d.kind === 'viaduct';
    const along = [0];
    for (let k = 1; k < n; k++) along.push(along[k - 1] + dist(d.pts[k - 1], d.pts[k]));
    const len = along[n - 1];
    const thick = isViaduct ? 1.4 : Math.min(2.4, Math.max(0.8, len / 120));
    // 꺾이는 점은 앞뒤 방향의 평균으로 벌려 틈이 없게 합니다.
    const side = d.pts.map((_, k) => {
      const p = d.pts[Math.max(0, k - 1)], q = d.pts[Math.min(n - 1, k + 1)], l = dist(p, q) || 1;
      return { x: -(q.z - p.z) / l, z: (q.x - p.x) / l };
    });
    // 양쪽 반폭: 나란한 짝이 있는 쪽은 가운데에서 만나고(칠한 도로처럼 한 면), 없는 쪽은 인도까지.
    const gaps = d.pts.map((p, k) => sideGap(decks, aabbs, d, p, side[k]));
    const sidewalkW = d.noSidewalk ? 0 : ROAD_SIDEWALK_M;
    const half = [1, 0].map((w) => {   // [− 쪽, + 쪽]
      const g = gaps.map((q) => q[w]), joined = g.filter((v) => v > 0).length > n * 0.5;
      if (!joined) return { joined, w: g.map(() => h + sidewalkW) };
      const near = (k: number) => { for (let q = 0; q < n; q++) { if (g[k - q] > 0) return g[k - q]; if (g[k + q] > 0) return g[k + q]; } return 2 * h; };
      return { joined, w: g.map((_, k) => near(k) * 0.5) };
    });
    const code = d.lanes + ((half[0].joined || d.noSidewalk) ? 8 : 0) + ((half[1].joined || d.noSidewalk) ? 16 : 0) + (d.oneway ? 32 : 0) + (d.yellow ? 64 : 0);
    // 끝에서 landM 안쪽: 가까운 끝점과 그 땅 높이를 따르는 비중(끝 1 → 안쪽 0).
    const landAt = (s: number) => {
      const head = s < len / 2, e = head ? s : len - s;
      return { p: head ? d.pts[0] : d.pts[n - 1], w: d.landM > 0 ? Math.max(0, 1 - e / d.landM) : 0 };
    };
    const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number, w4: number[], t: number, s: number, center?: XZ, liftM?: number, absElevM?: number) => {
      pos.push(x, y, z); nor.push(nx, ny, nz); wall.push(...w4);
      if (isViaduct && center) {
        gnd.push(center.x, center.z);
        ab.push(center.x, center.z, center.x, center.z);
        tt.push(absElevM !== undefined ? DECK_ABS_T_BASE + absElevM : 3 + (liftM ?? 0));
        en.push(0, 0, 0);
      } else {
        const l = landAt(s);
        gnd.push(d.a.x, d.a.z);
        ab.push(d.a.x, d.a.z, d.b.x, d.b.z);
        tt.push(1 + t);
        en.push(l.p.x, l.p.z, l.w);
      }
    };
    const plain = [-1, -1, 0, 0];
    // 입체교차로 합류/분기 끝단 감지: 다른 3D 상판과 맞닿는 끝에서는 16m 구간 난간을 내려 차로를 막지 않게 합니다.
    const endTouchesOtherDeck = (pt: XZ): boolean => {
      for (let idx = 0; idx < decks.length; idx++) {
        const o = decks[idx];
        if (o === d) continue;
        const tol = Math.max(d.widthM, o.widthM) * 0.5 + 8;
        const b = aabbs[idx];
        if (pt.x < b.minX - tol || pt.x > b.maxX + tol || pt.z < b.minZ - tol || pt.z > b.maxZ + tol) continue;
        for (let m = 0; m < o.pts.length; m++) {
          if (dist(pt, o.pts[m]) <= tol) return true;
        }
      }
      return false;
    };
    const startMerged = isViaduct && endTouchesOtherDeck(d.pts[0]);
    const endMerged = isViaduct && endTouchesOtherDeck(d.pts[n - 1]);
    const MERGE_CUT_M = 16;
    const parapetH = (kk: number) => {
      if (!isViaduct) return 0;
      let scale = Math.min(1, (d.lifts?.[kk] ?? 0) / 1.5);
      if (startMerged && along[kk] < MERGE_CUT_M) scale *= along[kk] / MERGE_CUT_M;
      if (endMerged && len - along[kk] < MERGE_CUT_M) scale *= (len - along[kk]) / MERGE_CUT_M;
      return PARAPET_H_M * Math.max(0, scale);
    };
    for (let k = 1; k < n; k++) {
      const quadW = (c: [number, number, number][], nx: number, ny: number, nz: number, top = false) => {
        for (const i of [0, 1, 2, 0, 2, 3]) {
          const [kk, w, y] = c[i], p = d.pts[kk], m = side[kk];
          const bank = d.banksRad?.[kk] ?? 0;
          const yBanked = bank !== 0 ? y + w * Math.sin(bank) : y;
          put(p.x + m.x * w, yBanked, p.z + m.z * w, nx, ny, nz, top ? [w, along[kk], h, code] : plain, d.t[kk], along[kk], p, d.lifts?.[kk], d.absElevM?.[kk]);
        }
      };
      const quad = (c: [number, number, number][], nx: number, ny: number, nz: number, top = false) => {
        quadW(c.map(([kk, sg, y]) => [kk, sg * half[sg > 0 ? 1 : 0].w[kk], y]), nx, ny, nz, top);
      };
      const segLift = isViaduct ? Math.min(d.lifts?.[k - 1] ?? 0, d.lifts?.[k] ?? 0) : 0;
      const m = side[k], low = !isViaduct && Math.min(along[k - 1], len - along[k]) < ABUT_M ? -FOOT_M : (isViaduct && segLift < 2.2 ? -EMBANKMENT_SKIRT_M : -thick);
      quad([[k - 1, -1, 0], [k - 1, 1, 0], [k, 1, 0], [k, -1, 0]], 0, 1, 0, true);
      quad([[k - 1, 1, -thick], [k - 1, -1, -thick], [k, -1, -thick], [k, 1, -thick]], 0, -1, 0);
      if (!half[1].joined) quad([[k - 1, 1, 0], [k - 1, 1, low], [k, 1, low], [k, 1, 0]], m.x, 0, m.z);
      if (!half[0].joined) quad([[k - 1, -1, low], [k - 1, -1, 0], [k, -1, 0], [k, -1, low]], -m.x, 0, -m.z);
      // 도심 고가도로 바깥쪽 콘크리트 난간(파라펫): 땅으로 내려앉는 끝 · 합류 끝에서는 높이가 0 으로 줄어듭니다.
      const ph0 = parapetH(k - 1), ph1 = parapetH(k);
      if (ph0 > 0.01 || ph1 > 0.01) {
        if (!half[1].joined) {
          const o0 = half[1].w[k - 1], o1 = half[1].w[k], i0 = o0 - PARAPET_W_M, i1 = o1 - PARAPET_W_M;
          quadW([[k - 1, o0, ph0], [k - 1, o0, 0], [k, o1, 0], [k, o1, ph1]], m.x, 0, m.z);
          quadW([[k - 1, i0, ph0], [k - 1, o0, ph0], [k, o1, ph1], [k, i1, ph1]], 0, 1, 0);
          quadW([[k - 1, i0, 0], [k - 1, i0, ph0], [k, i1, ph1], [k, i1, 0]], -m.x, 0, -m.z);
        }
        if (!half[0].joined) {
          const o0 = -half[0].w[k - 1], o1 = -half[0].w[k], i0 = o0 + PARAPET_W_M, i1 = o1 + PARAPET_W_M;
          quadW([[k - 1, o0, 0], [k - 1, o0, ph0], [k, o1, ph1], [k, o1, 0]], -m.x, 0, -m.z);
          quadW([[k - 1, o0, ph0], [k - 1, i0, ph0], [k, i1, ph1], [k, o1, ph1]], 0, 1, 0);
          quadW([[k - 1, i0, ph0], [k - 1, i0, 0], [k, i1, 0], [k, i1, ph1]], m.x, 0, m.z);
        }
      }
    }
    if (isViaduct && !d.hasPiers) continue;
    // 교각(교량 및 도심 고가): 끝 교대 사이를 고르게 나누고, 하부 지상도로 위에는 교각이 떨어지지 않도록 회피합니다.
    const free = len - 2 * ABUT_M, piers = free < 20 ? 0 : Math.max(1, Math.round(free / PIER_STEP_M) - 1);
    const findPierSeg = (sPos: number): number => {
      let idx = 1;
      while (idx < n - 1 && along[idx] < sPos) idx++;
      return idx;
    };
    for (let q = 1; q <= piers; q++) {
      let s = ABUT_M + (free * q) / (piers + 1);
      let k = findPierSeg(s);
      if (d.pierBlocked && (d.pierBlocked[k - 1] || d.pierBlocked[k])) {
        // 하부 지상도로와 겹치면 ±10m 이동해 빈 공간을 찾고, 없으면 해당 교각을 건너뜁니다.
        let resolved = false;
        for (const shift of [10, -10]) {
          const cand = s + shift;
          if (cand < ABUT_M || cand > len - ABUT_M) continue;
          const ck = findPierSeg(cand);
          if (!d.pierBlocked[ck - 1] && !d.pierBlocked[ck]) { s = cand; k = ck; resolved = true; break; }
        }
        if (!resolved) continue;
      }
      const f = (s - along[k - 1]) / Math.max(1e-3, along[k] - along[k - 1]), p0 = d.pts[k - 1], p1 = d.pts[k];
      const pierLift = d.lifts ? d.lifts[k - 1] + (d.lifts[k] - d.lifts[k - 1]) * f : undefined;
      if (isViaduct && (pierLift ?? 0) < 5.5) continue;
      const pierAbs = d.absElevM ? d.absElevM[k - 1] + (d.absElevM[k] - d.absElevM[k - 1]) * f : undefined;
      const cx = p0.x + (p1.x - p0.x) * f, cz = p0.z + (p1.z - p0.z) * f, t = d.t[k - 1] + (d.t[k] - d.t[k - 1]) * f;
      const pierCenter: XZ = { x: cx, z: cz };
      const m = side[k], ax = { x: m.z, z: -m.x }, hw = h * 0.7, ht = PIER_THICK_M * 0.5;
      const corner = [[-hw, -ht], [hw, -ht], [hw, ht], [-hw, ht]].map(([u, v]) => ({ x: cx + m.x * u + ax.x * v, z: cz + m.z * u + ax.z * v }));
      for (let i = 0; i < 4; i++) {
        const a = corner[i], b = corner[(i + 1) % 4], l = dist(a, b);
        let nx = (b.z - a.z) / l, nz = -(b.x - a.x) / l;
        const flip = nx * ((a.x + b.x) / 2 - cx) + nz * ((a.z + b.z) / 2 - cz) < 0;
        if (flip) { nx = -nx; nz = -nz; }
        const c = [[a, -thick], [a, -FOOT_M], [b, -FOOT_M], [b, -thick]] as [XZ, number][];
        // 감는 방향: 첫 삼각형의 바깥 법선이 (nx, nz) 와 같게.
        const e1x = 0, e1y = -1, e2x = b.x - a.x, e2z = b.z - a.z;
        const wx = e1y * e2z, wz = e1x - e1y * e2x;
        const order = wx * nx + wz * nz > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
        for (const o of order) put(c[o][0].x, c[o][1], c[o][0].z, nx, 0, nz, plain, t, s, pierCenter, pierLift, pierAbs);
      }
    }
  }
  // 터널/지하차도 출입구 포탈 + 진입부 U자 콘크리트 옹벽: RDN1 절대 고도가 있으면 고가/경사지에도 정확히 정합합니다.
  if (portals && portals.length > 0) {
    const plain = [-1, -1, 0, 0];
    const darkOpening = [-1, -1, -2, 0];
    const PORTAL_APPROACH_M = 18;
    const APPROACH_END_H = 0.5;
    const APPROACH_SKIRT = -1.5;
    for (const p of portals) {
      const fx = p.dx, fz = p.dz;        // 터널 바깥(지상 도로 쪽)
      const rx = -fz, rz = fx;           // 오른쪽
      const hw = p.widthM * 0.5 + 0.4;
      const ow = hw + PORTAL_WING_W_M;
      const hOpen = PORTAL_OPEN_H_M;
      const hTop = hOpen + PORTAL_HEAD_EXTRA_H_M;
      const portalT = p.absElevM !== undefined ? DECK_ABS_T_BASE + p.absElevM : 3.0;
      const putP = (u: number, y: number, f: number, nx: number, ny: number, nz: number, w4: number[]) => {
        pos.push(p.x + rx * u + fx * f, y, p.z + rz * u + fz * f);
        nor.push(nx, ny, nz);
        gnd.push(p.x, p.z);
        wall.push(...w4);
        ab.push(p.x, p.z, p.x, p.z);
        tt.push(portalT);
        en.push(0, 0, 0);
      };
      const quadP = (c: [number, number, number][], nx: number, ny: number, nz: number, w4: number[]) => {
        for (const i of [0, 1, 2, 0, 2, 3]) putP(c[i][0], c[i][1], c[i][2], nx, ny, nz, w4);
      };
      // 상인방(앞면 · 윗면 · 뒷면)
      quadP([[-ow, hOpen, 0], [ow, hOpen, 0], [ow, hTop, 0], [-ow, hTop, 0]], fx, 0, fz, plain);
      quadP([[-ow, hTop, 0], [ow, hTop, 0], [ow, hTop, -PORTAL_DEPTH_M], [-ow, hTop, -PORTAL_DEPTH_M]], 0, 1, 0, plain);
      quadP([[ow, hOpen, -PORTAL_DEPTH_M], [-ow, hOpen, -PORTAL_DEPTH_M], [-ow, hTop, -PORTAL_DEPTH_M], [ow, hTop, -PORTAL_DEPTH_M]], -fx, 0, -fz, plain);
      // 좌/우 옹벽(앞면 · 바깥 옆면 · 안쪽 옆면)
      quadP([[-ow, APPROACH_SKIRT, 0], [-hw, APPROACH_SKIRT, 0], [-hw, hOpen, 0], [-ow, hOpen, 0]], fx, 0, fz, plain);
      quadP([[hw, APPROACH_SKIRT, 0], [ow, APPROACH_SKIRT, 0], [ow, hOpen, 0], [hw, hOpen, 0]], fx, 0, fz, plain);
      quadP([[-ow, APPROACH_SKIRT, -PORTAL_DEPTH_M], [-ow, APPROACH_SKIRT, 0], [-ow, hTop, 0], [-ow, hTop, -PORTAL_DEPTH_M]], -rx, 0, -rz, plain);
      quadP([[ow, APPROACH_SKIRT, 0], [ow, APPROACH_SKIRT, -PORTAL_DEPTH_M], [ow, hTop, -PORTAL_DEPTH_M], [ow, hTop, 0]], rx, 0, rz, plain);
      // 지하차도/터널 진입부 U자형 테이퍼 옹벽 (입구 앞 18m 구간으로 부드럽게 내려앉음)
      const wallW = 0.65;
      const lOut = -hw - wallW, rOut = hw + wallW;
      // 왼쪽 진입 옹벽 (바깥면 · 윗면 · 안쪽면)
      quadP([[lOut, APPROACH_SKIRT, 0], [lOut, APPROACH_SKIRT, PORTAL_APPROACH_M], [lOut, APPROACH_END_H, PORTAL_APPROACH_M], [lOut, hOpen, 0]], -rx, 0, -rz, plain);
      quadP([[lOut, hOpen, 0], [lOut, APPROACH_END_H, PORTAL_APPROACH_M], [-hw, APPROACH_END_H, PORTAL_APPROACH_M], [-hw, hOpen, 0]], 0, 1, 0, plain);
      quadP([[-hw, APPROACH_SKIRT, PORTAL_APPROACH_M], [-hw, APPROACH_SKIRT, 0], [-hw, hOpen, 0], [-hw, APPROACH_END_H, PORTAL_APPROACH_M]], rx, 0, rz, plain);
      // 오른쪽 진입 옹벽 (바깥면 · 윗면 · 안쪽면)
      quadP([[rOut, APPROACH_SKIRT, PORTAL_APPROACH_M], [rOut, APPROACH_SKIRT, 0], [rOut, hOpen, 0], [rOut, APPROACH_END_H, PORTAL_APPROACH_M]], rx, 0, rz, plain);
      quadP([[hw, hOpen, 0], [hw, APPROACH_END_H, PORTAL_APPROACH_M], [rOut, APPROACH_END_H, PORTAL_APPROACH_M], [rOut, hOpen, 0]], 0, 1, 0, plain);
      quadP([[hw, APPROACH_SKIRT, 0], [hw, APPROACH_SKIRT, PORTAL_APPROACH_M], [hw, APPROACH_END_H, PORTAL_APPROACH_M], [hw, hOpen, 0]], -rx, 0, -rz, plain);
      // 어두운 터널 개구부(살짝 안쪽에 배치해 콘크리트 앞면과 겹치지 않음)
      quadP([[-hw, 0, -0.3], [hw, 0, -0.3], [hw, hOpen, -0.3], [-hw, hOpen, -0.3]], fx, 0, fz, darkOpening);
    }
  }
  const count = tt.length;
  if (count === 0) return null;
  return {
    positions: Float32Array.from(pos), normals: Float32Array.from(nor), groundPos: Float32Array.from(gnd), wallCoords: Float32Array.from(wall),
    styles: new Float32Array(count).fill(DECK_STYLE), buildingCount: 0, vertexCount: count, deckAB: Float32Array.from(ab), deckT: Float32Array.from(tt), deckEnd: Float32Array.from(en),
  };
}

/** 건물 기하 뒤에 상판을 붙입니다. 건물 정점의 비율은 0(= 상판 아님). */
export function appendDeckMesh(geo: THREE.BufferGeometry, deck: DeckMesh | null): void {
  const nB = geo.getAttribute('position')?.count ?? 0, nD = deck?.vertexCount ?? 0;
  const join = (name: string, size: number, add: Float32Array | undefined) => {
    const old = geo.getAttribute(name)?.array as Float32Array | undefined;
    const out = new Float32Array((nB + nD) * size);
    if (old) out.set(old, 0);
    if (add) out.set(add, nB * size);
    geo.setAttribute(name, new THREE.BufferAttribute(out, size));
  };
  if (deck) {
    join('position', 3, deck.positions); join('normal', 3, deck.normals); join('aGroundPos', 2, deck.groundPos);
    join('aWallCoord', 4, deck.wallCoords); join('aStyle', 1, deck.styles);
  }
  join('aDeckAB', 4, deck?.deckAB); join('aDeckT', 1, deck?.deckT); join('aDeckEnd', 3, deck?.deckEnd);
}

/** 정점 셰이더: 상판이면 두 둑의 땅 높이를 잇는 직선, 아니면 그 자리 땅. `bf_groundElev` 뒤에 끼웁니다. */
export const DECK_ELEV_GLSL = /* glsl */ `
attribute vec4 aDeckAB;
attribute float aDeckT;
attribute vec3 aDeckEnd;   // 끝점(동 · 남)과 그 땅 높이를 따르는 비중
// g = 상판이 아닐 때 쓰는 자리(건물 중심), gOwn = 이 정점의 자리. 둑이 상판보다 높은 곳에서는 땅을 따라가 묻히지 않습니다.
float bf_deckElev(vec2 g, vec2 gOwn, vec2 eyeOffset) {
  if (aDeckT < 0.5) return bf_groundElev(g);
  if (aDeckT >= ${DECK_ABS_T_THRESHOLD.toFixed(1)}) {
    return (aDeckT - ${DECK_ABS_T_BASE.toFixed(1)}) + ${DECK_LIFT_M.toFixed(2)};
  }
  if (aDeckT >= 2.5) {
    // 상판 가장자리(gOwn)의 노이즈 DEM 둔덕에 상판이 계단처럼 밀려 올라가지 않도록 중심선 고도 + 띄움을 그대로 씁니다.
    float h = bf_groundElev(aDeckAB.xy - eyeOffset) + (aDeckT - 3.0);
    return h + ${DECK_LIFT_M.toFixed(2)};
  }
  float h = mix(bf_groundElev(aDeckAB.xy - eyeOffset), bf_groundElev(aDeckAB.zw - eyeOffset), aDeckT - 1.0);
  if (aDeckEnd.z > 0.0) h = mix(h, bf_groundElev(aDeckEnd.xy - eyeOffset), aDeckEnd.z);
  return h + ${DECK_LIFT_M.toFixed(2)};
}
// 땅에 붙는 양 끝이 지형 조각과 깜박이지 않게 깊이만 살짝 앞으로(원거리 능선 관통을 막기 위해 거리별로 감쇠).
float bf_deckPull(float d) { return aDeckT < 0.5 ? 0.0 : mix(0.3, 0.08, smoothstep(400.0, 1800.0, d)); }
`;

/** 상판 밤빛에 쓰는 가까운 가로등 수(더 먼 등은 평균 밝기로만). */
export const DECK_LAMPS_MAX = 24;
/** 빛 판 · 가로등 웅덩이: 땅 위 도로는 포장 지도의 가로등 채널을 읽지만 상판은 그 지도에서 지워졌으므로 등 자리(건물 기준 m)로 같은 식을 계산합니다(urban_bake.h, 반지름 13 m). */
export const DECK_LAMP_GLSL = /* glsl */ `
uniform vec3 uDeckLamps[${DECK_LAMPS_MAX}];   // x 동, y 남, z 1 = 있음
uniform float uSkyTFlat;
float bf_deckPool(vec2 p) {
  float best = 0.0;
  for (int i = 0; i < ${DECK_LAMPS_MAX}; i++) {
    vec2 q = p - uDeckLamps[i].xy;
    float om = max(0.0, 1.0 - dot(q, q) / 169.0);
    best = max(best, om * om * uDeckLamps[i].z);
  }
  return best;
}
`;

/** 밤 바탕빛: 땅 위 도로(TerrainFieldFrag3 의 spatialCity)와 같은 도시 불빛 지도 · 같은 식. g 는 관찰자 기준 동 · 남 m. */
export const DECK_CITY_GLSL = /* glsl */ `
uniform sampler2D uCityPatchTex;
uniform float uCityPatchScale;
uniform float uCityPatchValid, uCityPatchHalfM, uFarUrban;
float bf_deckCity(vec2 g, float pool) {
  vec2 c = vec2(g.x, -g.y) / max(1.0, 2.0 * uCityPatchHalfM) + 0.5;
  float city = uFarUrban;
  if (uCityPatchValid > 0.5 && c.x > 0.01 && c.x < 0.99 && c.y > 0.01 && c.y < 0.99) {
    vec2 e = abs(c * 2.0 - 1.0);
    city = mix(uFarUrban, texture2D(uCityPatchTex, c).r * 1.25 * uCityPatchScale, 1.0 - smoothstep(0.85, 0.99, max(e.x, e.y)));
  }
  float street = clamp(pool * 0.70 + 0.38, 0.0, 1.0) * smoothstep(0.02, 0.25, city);   // 포장(paveAny) = 1
  return clamp(clamp(city, 0.0, 1.2) * 0.90 + street * 0.48, 0.0, 1.0);
}
`;

/** 겉칠: 윗면은 칠한 도로(TerrainFieldFrag3 · nearDetailGlsl)와 같은 색 · 폭 · 차선, 옆 · 밑 · 교각은 콘크리트, 터널 개구부는 암흑. `bf_facadeMaterial` 에서 눈 · 비 값이 정해진 뒤에 끼웁니다. */
export const DECK_MATERIAL_GLSL = /* glsl */ `
  if (vStyle > 3.5) {
    if (vWallCoord.z < -1.5) {
      outMatAlb = vec3(0.012, 0.012, 0.015);
      return;
    }
    outMatAlb = vec3(0.15, 0.148, 0.142);
    if (n.y > 0.5 && vWallCoord.z > 0.1) {
      float dkCode = floor(vWallCoord.w + 0.5), dkHalf = vWallCoord.z, dkX = vWallCoord.x, dkA = abs(dkX);
      float dkLanes = mod(dkCode, 8.0);
      bool dkJoin = mod(floor(dkCode / (dkX < 0.0 ? 8.0 : 16.0)), 2.0) > 0.5;
      bool dkOneway = mod(floor(dkCode / 32.0), 2.0) > 0.5, dkYellow = dkCode > 63.5;
      float dkPx = max(fwidth(vWallCoord.x), 0.02), dkPy = max(fwidth(vWallCoord.y), 0.02);
      float dkWalk = dkJoin ? 0.0 : smoothstep(dkHalf - 0.5 * dkPx, dkHalf + 0.5 * dkPx, dkA);
      float dkEdge = dkJoin ? 0.0 : clamp((0.45 + dkPx * 0.5 - abs(dkA - dkHalf - 0.2)) / dkPx, 0.0, 1.0);
      outMatAlb = mix(vec3(0.046, 0.047, 0.050), vec3(0.110, 0.108, 0.104), dkWalk);
      outMatAlb = mix(outMatAlb, vec3(0.240, 0.245, 0.255), dkEdge * dkWalk);
#ifdef NEAR_DETAIL
      if (dkLanes > 1.5) {
        #define DK_LINE(x, w) (clamp((0.5 * (w) + 0.5 * dkPx - abs(x)) / dkPx, 0.0, 1.0) * min(1.0, (w) / dkPx))
        float dkLaneW = (2.0 * dkHalf - 1.0) / dkLanes;
        float dkFade = 1.0 - smoothstep(300.0, 390.0, vDistM);
        float dkK = dkOneway ? abs(fract(dkX / dkLaneW + 0.5 * dkLanes + 0.5) - 0.5) * dkLaneW : abs(fract(dkA / dkLaneW + 0.5) - 0.5) * dkLaneW;
        float dkIn = step(0.5 * dkLaneW, dkHalf - 0.5 - dkA) * (dkOneway ? 1.0 : step(0.5 * dkLaneW, dkA));
        float dkDash = mix(step(fract(vWallCoord.y / 8.0), 0.375), 0.375, smoothstep(4.0, 8.0, dkPy));
        float dkWhite = max(DK_LINE(dkA - dkHalf + 0.45, 0.15), DK_LINE(dkK, 0.15) * dkIn * dkDash);
        float dkCtr = dkOneway ? 0.0 : (dkLanes > 3.5 ? DK_LINE(dkA - 0.17, 0.14) : DK_LINE(dkX, 0.15));
        outMatAlb = mix(outMatAlb, vec3(0.40, 0.40, 0.39), dkWhite * dkFade);
        outMatAlb = mix(outMatAlb, dkYellow ? vec3(0.40, 0.25, 0.045) : vec3(0.40, 0.40, 0.39), dkCtr * dkFade);
      }
#endif
      outMatAlb = mix(outMatAlb, vec3(0.42, 0.45, 0.50), clamp(bldSnow * mix(0.22, 0.85, dkWalk), 0.0, 0.94));
      outMatAlb *= mix(1.0, 0.54, bldRainWet);
    } else if (n.y < -0.5) {
      outMatAlb *= 0.35;
    }
    return;
  }
`;
