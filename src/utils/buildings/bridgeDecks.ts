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
import { ROAD_GLSL_COLOR } from '../../engine/scene/roadPalette';
import { splitAtCrossings, type GroundRoadEdge } from './roadGraph';
import {
  isRailClass,
  type Rdn1BridgeStruct,
  type Rdn1PropLineKind,
  type Rdn1PropPointKind,
} from '../terrain/rdn1TileCodec';
import { localRoadTile } from './roadTileLocal';
import { fetchCoarseRoadsTiles, fetchCustomRoadsTile } from '../geo/geoTileRouter';
import { seatPlatforms } from './platformSeat';
import { LANES_OF_FIELD, ROAD_SIDEWALK_M, isYellowCentre, laneCountFor } from './roadLampAlign';
import { DECK_UNPACK_GLSL, packDeckVerts, type DeckVerts } from './meshVerts';
import { buildRoadGraphDeckMesh } from './roadGraphMesh';

export interface BridgeMvtLoader {
  tileListForRadius(lat: number, lon: number, radiusM: number, zoom: number): { z: number; x: number; y: number }[];
  fetchMvtTileRaw(tc: { z: number; x: number; y: number }): Promise<Uint8Array | null>;
  decodeMvtTile(raw: Uint8Array, layers: Set<string>): Record<string, { extent?: number; features: { type: number; props: Record<string, unknown>; rings: { x: number; y: number }[][] }[] } | undefined>;
  tilePointToLonLat(tx: number, ty: number, z: number, px: number, py: number, ext: number): { lat: number; lon: number };
  roadWidthM: Record<string, number>;
}

/** 촘촘한 지형(z13 3×3 장)이 덮는 거리. 밖은 성긴 지형이라 물도 덜 깎여 있어 예전처럼 납작한 도로로 둡니다. */
const REACH_M = 3000;
/** 주탑 · 케이블이 보이는 거리와 그것을 담은 성긴 줌 */
const FRAME_REACH_M = 12000, FRAME_ZOOM = 11;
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
const MESH_STEP_M = 10;
/** 상판이 땅과 겹쳐 깜박이지 않게 띄우는 높이. */
/** 띄움이 이보다 작은 상판은 구운 고도에서 실제 땅으로 서서히 옮겨 감(m). */
export const DECK_LAND_M = 4;
export const DECK_LIFT_M = 0.15;
/** 바다 칸에 선 건물 바닥의 최저 높이(m). 다리 상판은 수면(0 m)부터 잼 */
export const SEA_SEAT_M = 0.6;
/** 지하차도 바닥의 깊이(m). 깊이를 싣지 않은 옛 타일에서 씁니다. */
const UNDERPASS_DEPTH_M = 4.8;
/** 지하차도 진입로의 깊이(m). 새 타일은 lifts 에 싣고, 옛 타일은 한쪽 끝에서 다른 끝까지 내려가는 것으로 봅니다. */
export function underpassDepths(lifts: readonly number[], along: readonly number[], elevM: readonly (number | null)[]): number[] {
  if (lifts.some((v) => v > 0)) return [...lifts];
  const n = along.length, len = Math.max(1e-3, along[n - 1]), first = (elevM[0] ?? 0) < (elevM[n - 1] ?? 0);
  return along.map((s) => { const u = first ? 1 - s / len : s / len; return UNDERPASS_DEPTH_M * u * u * (3 - 2 * u); });
}
export const DECK_STYLE = 4;
/** 지하차도 옹벽이 옆 땅 위로 나오는 안전 턱(m) */
export const UNDERPASS_CURB_H_M = 0.85;
/** RDN1 3D 절대 고도(m ASL)를 aDeckT 에 인코딩하는 오프셋과 임계값 (aDeckT >= 5000 → absElevM = aDeckT - 10000). */
export const DECK_ABS_T_BASE = 10000;
export const DECK_ABS_T_THRESHOLD = 5000;
/** 교각 사이 거리와 두께(물 위 다리 전용). */
const PIER_STEP_M = 40;
const PIER_THICK_M = 2;
/** 끝에서 이만큼은 옆면을 땅속까지 내려 상판과 비탈 사이가 비지 않게(물 위 다리 교대). */
const ABUT_M = 30;
/** 도심 고가도로 최소 길이(연결/단독) · 기본 띄움 높이 · 층당 추가 높이 · 지상 고속화도로 성토 높이 · 진입/진출 램프 길이 · 최대 경사. */
const MIN_VIADUCT_LEN_M = 6;
const MIN_ISOLATED_VIADUCT_LEN_M = 12;
const MIN_VIADUCT_WIDTH_M = 6.0;
const MIN_RAMP_WIDTH_M = 3.5;
const MIN_RAIL_WIDTH_M = 3.0;
const VIADUCT_CLEARANCE_M = 6.5;
const VIADUCT_LAYER_STEP_M = 4.5;
/** 구운 높이가 없는 다리 · 고가가 땅(물 위에서는 수면)에서 뜨는 높이 — 가까운 상판과 먼 리본이 같은 값을 써야 이어짐 */
export const mapDeckLiftM = (layer: number): number => VIADUCT_CLEARANCE_M + Math.max(0, Math.min(3, layer - 1)) * VIADUCT_LAYER_STEP_M;
/** 낮은 둑 사이의 긴 다리도 가운데는 배가 지나게 수면에서 뜨는 높이(기울기 5 %까지). GLSL · WGSL 공용 식 */
export const spanClearExpr = (a: string, b: string, t: string): string => `min(${VIADUCT_CLEARANCE_M.toFixed(1)}, 0.05 * distance(${a}, ${b}) * min(${t} - 1.0, 2.0 - ${t}))`;
const EMBANKMENT_LIFT_M = 0.75;
const VIADUCT_RAMP_M = 45;
const VIADUCT_MAX_SLOPE = 0.14;
/** 터널 · 지하차도 입구 옆벽 폭(m). */
const PORTAL_WING_W_M = 1.4;
/** 도심 고가도로로 올릴 도로 등급(골목길·진입로 소교량 제외). */
const VIADUCT_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);

const MVT_RAIL_WIDTH_M: Record<string, number> = {
  rail: 4.5,
  subway: 4.4,
  light_rail: 4.0,
  monorail: 3.4,
  tram: 3.4,
};
const MVT_RAIL_SKIP_SUBCLASS = new Set(['abandoned', 'disused', 'construction', 'miniature', 'razed', 'proposed']);
const MVT_RAIL_YARD_SVC = new Set(['yard', 'siding', 'spur', 'crossover']);

/** OpenMapTiles(OpenFreeMap) 및 커스텀 MVT의 transportation 철도 피처를 RDN1 철도 등급·폭으로 정규화합니다. */
export function mvtRailClassAndWidth(props: Record<string, unknown>): { cls: string; widthM: number } | null {
  const rawCls = String(props.class ?? '').toLowerCase();
  const sub = String(props.subclass ?? '').toLowerCase();
  let cls = '';
  if (rawCls === 'rail') {
    if (MVT_RAIL_SKIP_SUBCLASS.has(sub)) return null;
    cls = sub in MVT_RAIL_WIDTH_M ? sub : 'rail';
  } else if (rawCls === 'transit') {
    if (sub in MVT_RAIL_WIDTH_M) cls = sub;
    else if (sub === 'narrow_gauge') cls = 'rail';
    else return null;
  } else if (rawCls in MVT_RAIL_WIDTH_M) {
    cls = rawCls;
  } else {
    return null;
  }
  const svc = String(props.service ?? '').toLowerCase();
  const widthM = MVT_RAIL_YARD_SVC.has(svc) ? 3.8 : MVT_RAIL_WIDTH_M[cls];
  return { cls, widthM };
}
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
export interface RoadPropLine {
  kind: Rdn1PropLineKind;
  heightM: number;
  onDeck: boolean;
  pts: XZ[];
  /** 정점별 절대 고도(m ASL, 없으면 null → 지면 상대). */
  absElevM: (number | null)[];
}
export interface RoadPropPoint {
  x: number;
  z: number;
  absElevM: number | null;
  kind: Rdn1PropPointKind;
  heightM: number;
  widthM: number;
  /** 도로 진행 방향 각도(rad, +X 동 / +Z 남 평면). */
  yawRad: number;
  onDeck: boolean;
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
  /** 땅 도로와 함께 푼 높이: 끝을 그려지는 땅에 맞추지 않고 이 높이 그대로(땅이 도로에 맞춤) */
  ownZ?: boolean;
  /** RDN1 v2 곡선부 편경사/뱅크각(rad). 있으면 상판 횡단면을 곡선 안쪽으로 기울입니다. */
  banksRad?: number[];
  /** 고속도로 · 자동차전용도로 · 램프: 양옆 3.5 m 보도를 붙이지 않습니다. */
  noSidewalk?: boolean;
  /** 긴 교량 · 도심 고가 상판: 높은 구간(lift >= 5.5 m)에 40 m 간격으로 교각을 세웁니다. */
  hasPiers?: boolean;
  /** 각 중심선 정점 아래에 지상 도로가 있는지 여부(교각이 하부 차로를 관통하지 않도록 회피). */
  pierBlocked?: boolean[];
  /** RDN1 v3 교량 상부 구조 형식 (beam | arch | truss | cable-stayed | suspension). */
  bridgeStruct?: Rdn1BridgeStruct;
  /** 평지 지하차도 진입부(지면 아래로 침하하는 U자형 박스컷). */
  depressed?: boolean;
  /** 'depressed' 전용: 각 중심선 정점이 땅에서 내려간 깊이(m). */
  depthsM?: number[];
  /** 도로 위상 층수 (음수 = 지하/침하, 0 = 지상/램프, 양수 = 고가). */
  layer?: number;
  /** 진출입 램프 여부. */
  isRamp?: boolean;
  /** 철도(rail/subway/light_rail/monorail/tram) 상판 여부. */
  isRail?: boolean;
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
      const n = Math.max(1, Math.ceil(dist(p, q) / 2)), r = Math.ceil(halfM / GRID_M), reach = Math.max(halfM, GRID_M * 0.75), r2 = reach * reach;
      for (let s = 0; s <= n; s++) {
        const x = p.x + ((q.x - p.x) * s) / n, z = p.z + ((q.z - p.z) * s) / n;
        const ci = Math.floor((x + HALF_M) / GRID_M), cj = Math.floor((z + HALF_M) / GRID_M);
        const i0 = Math.max(0, ci - r), i1 = Math.min(N - 1, ci + r);
        for (let j = Math.max(0, cj - r), j1 = Math.min(N - 1, cj + r); j <= j1; j++) {
          const dz = (j + 0.5) * GRID_M - HALF_M - z, left = r2 - dz * dz;
          for (let i = i0, o = j * N + i0; i <= i1; i++, o++) {
            if (this.d[o] > 0) continue;
            const dx = (i + 0.5) * GRID_M - HALF_M - x;
            if (dx * dx <= left) this.d[o] = 1;
          }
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
              if (isRailClass(cand.cls ?? '') !== isRailClass(cur.cls ?? '')) continue;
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
    if (o === self || Boolean(o.isRail) !== Boolean(self.isRail)) continue;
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
  anchorDecks: readonly BridgeDeck[] = [],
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
    const isRailChain = isRailClass(c.cls ?? '');
    const fitsViaduct = isRailChain
      ? c.widthM >= MIN_RAIL_WIDTH_M
      : (c.isRamp || !c.cls || VIADUCT_CLASSES.has(c.cls)) && (c.isRamp ? c.widthM >= MIN_RAMP_WIDTH_M : c.widthM >= MIN_VIADUCT_WIDTH_M);
    if (spans.length > 0) {
      const covered: [number, number][] = [];
      const nPre = ext0.length;
      for (let k = 0; k < spans.length; k++) {
        const [i] = spans[k];
        let j = spans[k][1];
        while (k + 1 < spans.length && (spans[k + 1][0] - j) * STEP_M <= ISLAND_GAP_M) j = spans[++k][1];
        const r = Math.round(Math.min(BANK_REACH_M, 40 + (j - i + 1) * STEP_M) / STEP_M);
        const loP = Math.max(0, i - r), hiP = Math.min(p.length - 1, j + r);
        raw.push({ ...c, elevM: undefined, pts: p.slice(loP, hiP + 1) });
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
    // 둑을 잇는 직선으로 볼 수 없게 굽은 다리는 고가로(버리면 물속 땅에 깔림)
    if (l < 8 || l < MIN_STRAIGHT * d.pts.reduce((sum, q, k) => sum + (k > 0 ? dist(d.pts[k - 1], q) : 0), 0)) { viaductChains.push(d); continue; }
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
      isRail: isRailClass(d.cls ?? ''),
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
      ? mapDeckLiftM(c.layer ?? 1)
      : EMBANKMENT_LIFT_M;
    const deck: BridgeDeck = {
      pts, a: pts[0], b: pts[pts.length - 1], widthM: c.widthM, lanes: laneCountFor(c.widthM), oneway: c.oneway === true, yellow: false, landM: 0,
      t: along.map((s) => (len > 1e-3 ? s / len : 0)),
      kind: 'viaduct',
      lifts: new Array(pts.length).fill(baseLift),
      absElevM: resampled.elevM,
      noSidewalk: c.noSidewalk,
      isRail: isRailClass(c.cls ?? ''),
    };
    const dir0 = unitDir(pts[0], pts[1]);
    const dir1 = unitDir(pts[pts.length - 2], pts[pts.length - 1]);
    viaducts.push({ deck, along, len, baseLift, elevated, isRamp: c.isRamp === true, dir0, dir1, connected: false });
    out.push(deck);
  }
  const priority = (v: { elevated: boolean; isRamp: boolean }) => (v.isRamp ? 2 : v.elevated ? 1 : 0);
  viaducts.sort((m, n) => priority(m) - priority(n));
  // RDN1 사전 베이크 상판(anchorDecks)을 동일 그래프 경계 앵커로 포함해 RDN↔MVT 타일 경계 높이·폭 단차를 해소합니다.
  const allDecks: BridgeDeck[] = anchorDecks.length > 0 ? [...anchorDecks, ...out] : out;
  const allAABBs = allDecks.map(deckAABB);
  if (anchorDecks.length > 0) {
    const anchorAABBs = allAABBs.slice(0, anchorDecks.length);
    for (const v of viaducts) {
      const { deck, dir0, dir1 } = v;
      const pStart = deck.pts[0], pEnd = deck.pts[deck.pts.length - 1];
      for (let ai = 0; ai < anchorDecks.length; ai++) {
        const ad = anchorDecks[ai];
        if (ad.depressed || (ad.layer ?? 0) < 0 || ad.pts.length < 2) continue;
        const ab = anchorAABBs[ai];
        const tol = 5.0;
        const checkEnd = (pt: XZ, dir: XZ): boolean => {
          if (pt.x < ab.minX - tol || pt.x > ab.maxX + tol || pt.z < ab.minZ - tol || pt.z > ab.maxZ + tol) return false;
          const a0 = ad.pts[0], a1 = ad.pts[1];
          const b0 = ad.pts[ad.pts.length - 1], b1 = ad.pts[ad.pts.length - 2];
          for (const [ep, np] of [[a0, a1], [b0, b1]] as [XZ, XZ][]) {
            if (dist(pt, ep) > 4.5) continue;
            const al = dist(ep, np) || 1;
            const align = Math.abs((dir.x * (np.x - ep.x) + dir.z * (np.z - ep.z)) / al);
            if (align > 0.7 && Math.abs(ad.widthM - deck.widthM) < 5.0) {
              deck.widthM = ad.widthM;
              deck.lanes = ad.lanes;
              return true;
            }
          }
          return false;
        };
        if (checkEnd(pStart, dir0) || checkEnd(pEnd, dir1)) break;
      }
    }
  }
  const smooth = (u: number) => u * u * (3 - 2 * u);
  for (let pass = 0; pass < 3; pass++) {
    for (const v of viaducts) {
      const { deck, along, len, baseLift, elevated, isRamp, dir0, dir1 } = v;
      const allowClimb = elevated || isRamp;
      const startSnap = connectedDeckLift(allDecks, allAABBs, deck, deck.pts[0], dir0, wet, allowClimb);
      const endSnap = connectedDeckLift(allDecks, allAABBs, deck, deck.pts[deck.pts.length - 1], dir1, wet, allowClimb);
      // 물 위에서 끝나는 상판은 거기서 내려앉는 것이 아니라 받은 지도가 끝난 것 → 높이를 그대로 둠
      const p0 = deck.pts[0], p1 = deck.pts[deck.pts.length - 1];
      const startCut = startSnap === null && elevated && wet(p0.x, p0.z);
      const endCut = endSnap === null && elevated && wet(p1.x, p1.z);
      const startConn = startSnap !== null || startCut;
      const endConn = endSnap !== null || endCut;
      v.connected = startConn || endConn;
      const targetStart = startSnap ?? (startCut ? baseLift : 0);
      const targetEnd = endSnap ?? (endCut ? baseLift : 0);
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
  /** 상판 · 터널이 아닌 나머지 = 땅 위 도로(모든 등급). 도로 메시 · 땅 다듬기 · 소품 자리의 한 가지 원본. */
  groundEdges: GroundRoadEdge[];
  /** 받지 못한 타일이 없음 */
  complete: boolean;
  groundRoad: (x: number, z: number) => boolean;
  portals?: TunnelPortal[];
  propLines?: RoadPropLine[];
  propPoints?: RoadPropPoint[];
}
const cache = new Map<string, Promise<BridgeSet>>();
/** 상판 메시가 함께 봐야 하는 것: 부속 구조물과, 높이를 아는 땅 도로(그 차도 위에는 난간 · 옆벽을 세우지 않음) */
export interface DeckSurroundings { propLines: RoadPropLine[]; propPoints: RoadPropPoint[]; ground: readonly GroundRoadEdge[] }
const deckPropsMap = new WeakMap<readonly BridgeDeck[], DeckSurroundings>();
/** 상판 목록에 딸린 부속 구조물 · 땅 도로 — 사본이 아니라 원본 목록이어야 찾음 */
export const deckSurroundings = (decks: readonly BridgeDeck[]) => deckPropsMap.get(decks);

interface OpenEndpoint { pt: XZ; elevM?: number }

function detectTunnelPortals(
  tunnels: { pts: XZ[]; widthM: number; plainEnds?: [boolean, boolean] }[],
  openEndpoints: OpenEndpoint[],
): TunnelPortal[] {
  if (tunnels.length === 0 || openEndpoints.length === 0) return [];
  const MATCH_TOL = 12;
  const DEDUPE_TOL = 8;      // 마주 보는 입구끼리
  const SAME_TOL = 1;        // 이웃 타일에서 두 번 온 같은 입구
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
    for (const [ei, [end, inside]] of ends.entries()) {
      if (tn.plainEnds?.[ei]) continue;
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
            const facing = bucket[i].dx * dirX + bucket[i].dz * dirZ;
            if (dist(bucket[i], end) < (facing > 0.8 ? SAME_TOL : DEDUPE_TOL)) { dup = true; break outerDup; }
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
  return mergeSidePortals(portals);
}

/** 나란한 터널의 입구 모형이 서로 파고들면 하나의 넓은 입구로 합칩니다. */
export function mergeSidePortals(portals: readonly TunnelPortal[]): TunnelPortal[] {
  const MAX_STEP_M = 8, MAX_DROP_M = 1.5;      // 앞뒤 · 위아래로 이보다 어긋나면 따로 선 입구
  const out = portals.map((p) => ({ ...p }));
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      const a = out[i], b = out[j];
      if (a.dx * b.dx + a.dz * b.dz < 0.9) continue;
      const l = Math.hypot(a.dx + b.dx, a.dz + b.dz), fx = (a.dx + b.dx) / l, fz = (a.dz + b.dz) / l;
      const ox = b.x - a.x, oz = b.z - a.z;
      const along = ox * fx + oz * fz, side = ox * fz - oz * fx;
      if (Math.abs(along) > MAX_STEP_M || Math.abs(side) > (a.widthM + b.widthM) * 0.5 + 2 * PORTAL_WING_W_M) continue;
      if (a.absElevM !== undefined && b.absElevM !== undefined && Math.abs(a.absElevM - b.absElevM) > MAX_DROP_M) continue;
      const lo = Math.min(-a.widthM * 0.5, side - b.widthM * 0.5), hi = Math.max(a.widthM * 0.5, side + b.widthM * 0.5);
      const mid = (lo + hi) * 0.5, fwd = Math.max(0, along);
      const z = [a.absElevM, b.absElevM].filter((v): v is number => v !== undefined);
      out[i] = {
        x: a.x + fz * mid + fx * fwd, z: a.z - fx * mid + fz * fwd, dx: fx, dz: fz, widthM: hi - lo,
        absElevM: z.length ? Math.min(...z) : undefined,
      };
      out.splice(j, 1);
      j = i;      // 넓어진 입구로 처음부터 다시 견줌
    }
  }
  return out;
}

/** RDN1과 MVT를 구분 없이 하나의 런타임 도로 그래프로 합치기 위한 단일 엣지 표현. */
interface UnifiedGraphEdge {
  source: 'rdn1' | 'mvt';
  pts: XZ[];
  widthM: number;
  lanes: number;
  oneway: boolean;
  cls: string;
  layer: number;
  bridge: boolean;
  tunnel: boolean;
  ramp: boolean;
  noSidewalk: boolean;
  /** 일방통행인데 점 차례가 진행 방향과 반대 */
  reversed: boolean;
  /** true = 3D 상판/침하 구간(RDN1 사전 베이크 또는 MVT 교량·고가). */
  bakedDeck: boolean;
  /** RDN1 글로벌 3D 사전 베이크 절대 고도(m ASL) 및 지면 상대 띄움(m). */
  absElevM?: number[];
  /** 이 높이가 땅 도로까지 함께 푼 노면 높이(rdn1 roadZ) */
  ownZ?: boolean;
  lifts?: number[];
  banksRad?: number[];
  bridgeStruct?: Rdn1BridgeStruct;
  /** 터널만: 산악 터널 입구를 세우지 않을 끝(굽기가 지형을 보고 정함) */
  plainEnds?: [boolean, boolean];
  /** 타일 내 원본 노드 ID(레거시 RDN1 접속 램프 판별용). */
  uNodeKey?: string;
  vNodeKey?: string;
}

async function loadAt(lat: number, lon: number, mvt: BridgeMvtLoader, includeWater: boolean): Promise<BridgeSet> {
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const grid = new CellGrid(), ground = new CellGrid();
  const graphEdges: UnifiedGraphEdge[] = [];
  let propLines: RoadPropLine[] = [];
  const propPoints: RoadPropPoint[] = [];
  let failed = 0;
  const isNear = (l: { pts: XZ[] }) => l.pts.some((p) => Math.hypot(p.x, p.z) < REACH_M);
  /** 받은 타일의 네모(동 · 남 m). 그 밖은 땅인지 물인지 모름 */
  const seen: [number, number, number, number][] = [];
  const unknown = (x: number, z: number) => !seen.some(([x0, z0, x1, z1]) => x >= x0 && x <= x1 && z >= z0 && z <= z1);

  // 더 먼 다리는 상판이 먼 리본(farRoads)이고, 주탑 · 케이블만 성긴 줌에서 이어 받습니다.
  const farFrames = Promise.all(mvt.tileListForRadius(lat, lon, FRAME_REACH_M, FRAME_ZOOM).map(async (tc) => {
    const got = await Promise.all((await fetchCoarseRoadsTiles(tc.z, tc.x, tc.y).catch(() => [])).map((raw) => localRoadTile(raw, lat, lon, 2)));
    return got.flatMap((t) => t?.propLines ?? []).flatMap(({ kind, ...l }): RoadPropLine[] =>
      (kind === 'bridge_tower' || kind === 'bridge_member') && !isNear(l) && l.pts.some((p) => Math.hypot(p.x, p.z) < FRAME_REACH_M) ? [{ ...l, kind }] : []);
  }));

  // 1단계: 모든 z13 타일에서 RDN1 우선, 없으면 MVT로 폴백해 단일 UnifiedGraphEdge 리스트로 수집합니다.
  await Promise.all(mvt.tileListForRadius(lat, lon, REACH_M + 200, 13).map(async (tc) => {
    const see = () => {
      const a = mvt.tilePointToLonLat(tc.x, tc.y, tc.z, 0, 0, 1), b = mvt.tilePointToLonLat(tc.x, tc.y, tc.z, 1, 1, 1);
      seen.push([(a.lon - lon) * mLon, -(a.lat - lat) * mLat, (b.lon - lon) * mLon, -(b.lat - lat) * mLat]);
    };
    const rdnRaw = await fetchCustomRoadsTile(tc.z, tc.x, tc.y).catch(() => null);
    const rdn = rdnRaw ? await localRoadTile(rdnRaw, lat, lon) : null;
    if (rdn && rdn.globalBaked && rdn.hasZ) {
      for (const e of rdn.edges) {
        const { pts, hasAllZ } = e;
        if (pts.length < 2) continue;
        const absElevM = hasAllZ ? e.elevM as number[] : undefined;
        graphEdges.push({
          source: 'rdn1',
          pts,
          widthM: e.widthM,
          lanes: e.lanes > 0 ? e.lanes : laneCountFor(e.widthM),
          oneway: e.oneway !== 0,
          reversed: e.oneway === -1,
          cls: e.cls,
          layer: e.layer,
          bridge: e.bridge,
          tunnel: e.tunnel,
          ramp: e.ramp,
          noSidewalk: e.noSidewalk,
          bakedDeck: Boolean(e.bakedDeck && e.lifts && absElevM),
          absElevM,
          ownZ: rdn.roadZ && hasAllZ,
          lifts: e.lifts ?? undefined,
          banksRad: e.banksRad,
          bridgeStruct: e.bridgeStruct,
          plainEnds: e.plainEnds,
        });
      }
      for (const { kind, ...l } of rdn.propLines) if (kind !== 'none' && l.pts.length >= 2 && isNear(l)) propLines.push({ ...l, kind });
      for (const { kind, ...p } of rdn.propPoints) if (kind !== 'none' && Math.hypot(p.x, p.z) < REACH_M) propPoints.push({ ...p, kind });
      see();
      return;
    }
    const raw = await mvt.fetchMvtTileRaw(tc).catch(() => null);
    if (!raw) { failed++; return; }
    see();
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
    const tileKey = `${tc.z}/${tc.x}/${tc.y}`;
    if (rdn) {
      for (const e of rdn.edges) {
        const { pts } = e;
        if (pts.length < 2) continue;
        const isRailEdge = isRailClass(e.cls);
        const isElevated = e.bridge || e.layer >= 1;
        const fitsViaductWidth = isRailEdge
          ? e.widthM >= MIN_RAIL_WIDTH_M
          : (e.ramp || VIADUCT_CLASSES.has(e.cls)) && (e.ramp ? e.widthM >= MIN_RAMP_WIDTH_M : e.widthM >= MIN_VIADUCT_WIDTH_M);
        const promote = !e.tunnel && (e.bridge ? (includeWater || fitsViaductWidth) : (isElevated && fitsViaductWidth));
        const absElevM = rdn.hasZ && e.hasAllZ ? e.elevM as number[] : undefined;
        graphEdges.push({
          source: 'rdn1',
          pts,
          widthM: e.widthM,
          lanes: isRailEdge ? 0 : (e.lanes > 0 ? e.lanes : laneCountFor(e.widthM)),
          oneway: !isRailEdge && e.oneway !== 0,
          reversed: !isRailEdge && e.oneway === -1,
          cls: e.cls,
          layer: promote ? Math.max(1, e.layer) : e.layer,
          bridge: e.bridge,
          tunnel: e.tunnel,
          ramp: !isRailEdge && e.ramp,
          noSidewalk: isRailEdge || e.noSidewalk,
          bakedDeck: promote,
          absElevM,
          uNodeKey: e.uNode !== 0xffff ? `${tileKey}:${e.uNode}` : undefined,
          vNodeKey: e.vNode !== 0xffff ? `${tileKey}:${e.vNode}` : undefined,
        });
      }
      return;
    }
    const ext = transportation?.extent || 4096;
    for (const f of transportation?.features ?? []) {
      if (f.type !== 2) continue;
      const railInfo = mvtRailClassAndWidth(f.props);
      const isRailEdge = railInfo !== null;
      const cls = railInfo ? railInfo.cls : String(f.props.class ?? '').toLowerCase();
      const rawW = railInfo ? railInfo.widthM : mvt.roadWidthM[cls];
      const kind = String(f.props.brunnel ?? '');
      if (!rawW) continue;
      const isRamp = !isRailEdge && (f.props.ramp === 1 || f.props.ramp === '1' || f.props.ramp === true);
      const w = isRamp ? Math.min(rawW, cls === 'motorway' ? 8.5 : cls === 'trunk' ? 8 : 7.5) : rawW;
      const rawLayer = Number(f.props.layer);
      const layer = Number.isFinite(rawLayer) ? rawLayer : 0;
      const isTunnel = kind === 'tunnel' || layer < 0;
      const isBridge = kind === 'bridge';
      const isElevated = isBridge || layer >= 1;
      const fitsViaductWidth = isRailEdge
        ? w >= MIN_RAIL_WIDTH_M
        : (isRamp || VIADUCT_CLASSES.has(cls)) && (isRamp ? w >= MIN_RAMP_WIDTH_M : w >= MIN_VIADUCT_WIDTH_M);
      const promote = !isTunnel && (isBridge ? (includeWater || fitsViaductWidth) : (isElevated && fitsViaductWidth));
      const noSidewalk = isRailEdge || EXPRESSWAY_CLASSES.has(cls) || isRamp;
      const oneway = !isRailEdge && Math.abs(Number(f.props.oneway ?? 0)) === 1;
      for (const r of f.rings) {
        const pieces = clipToTile(r, ext);
        for (const piece of pieces) {
          if (piece.length < 2) continue;
          graphEdges.push({
            source: 'mvt',
            pts: piece.map((p) => local(p, ext)),
            widthM: w,
            lanes: isRailEdge ? 0 : laneCountFor(w),
            oneway,
            reversed: !isRailEdge && Number(f.props.oneway ?? 0) === -1,
            cls,
            layer: promote ? Math.max(1, layer) : layer,
            bridge: isBridge,
            tunnel: isTunnel,
            ramp: isRamp,
            noSidewalk,
            bakedDeck: promote,
          });
        }
      }
    }
  }));
  propLines = seatPlatforms(propLines, graphEdges.flatMap((e) => (e.absElevM && !e.tunnel && isRailClass(e.cls) ? [{ pts: e.pts, absElevM: e.absElevM }] : [])));
  const cacheKey = `${lat},${lon},${includeWater ? 1 : 0}`;
  if (failed > 0) cache.delete(cacheKey);
  const yellow = isYellowCentre(lat, lon);

  // 2단계: 단일 통합 도로 그래프 풀이 (RDN1 + MVT 경계 접속 램프 승격 · 고도/폭 연속 매칭 · 통합 터널 포탈 탐지)
  const tunnels: { pts: XZ[]; widthM: number; plainEnds?: [boolean, boolean] }[] = [];
  const openEndpoints: OpenEndpoint[] = [];
  const elevatedNodeKeys = new Set<string>();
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

  // 2a) 전체 그래프(RDN1 + MVT)의 고가/교량 끝점 인덱싱
  for (const e of graphEdges) {
    if (e.tunnel || !e.bakedDeck || e.layer < 0) continue;
    if (e.uNodeKey) elevatedNodeKeys.add(e.uNodeKey);
    if (e.vNodeKey) elevatedNodeKeys.add(e.vNodeKey);
    addElevEnd(e.pts[0]);
    addElevEnd(e.pts[e.pts.length - 1]);
  }

  // 2b) RDN1 사전 베이크 상판(anchorDecks) · MVT/레거시 3D 체인 · 지상 도로 · 터널을 단일 그래프에서 분류
  const anchorDecks: BridgeDeck[] = [];
  const dynamicChains: Chain[] = [];
  const rdnAnchorEdges: UnifiedGraphEdge[] = [];
  const ownGround: GroundRoadEdge[] = [], mvtGround: GroundRoadEdge[] = [];
  /** 상판 후보로 넘긴 엣지 — 끝내 상판이 되지 않은 구간은 땅 위 도로로 되돌립니다. */
  const maybeDeck: UnifiedGraphEdge[] = [];
  const addGround = (e: UnifiedGraphEdge, pts: XZ[]) => {
    (e.source === 'rdn1' ? ownGround : mvtGround).push({
      pts: e.reversed ? [...pts].reverse() : pts,
      elevM: e.ownZ && e.absElevM && pts === e.pts ? (e.reversed ? [...e.absElevM].reverse() : e.absElevM) : undefined,
      widthM: e.widthM, lanes: e.lanes, oneway: e.oneway, cls: e.cls, ramp: e.ramp, noSidewalk: e.noSidewalk, bridge: e.bridge, snapM: e.source === 'rdn1' ? 0.6 : 2,
    });
  };

  for (const e of graphEdges) {
    const pts = e.pts;
    const p0 = pts[0], p1 = pts[pts.length - 1];
    if (e.tunnel) {
      tunnels.push({ pts, widthM: e.widthM, plainEnds: e.plainEnds });
      continue;
    }
    if (e.bakedDeck && e.lifts && e.absElevM) {
      // RDN1 글로벌 3D 사전 베이크 앵커 엣지
      let inReach = false;
      for (let k = 0; k < pts.length; k++) {
        if (Math.hypot(pts[k].x, pts[k].z) < REACH_M) { inReach = true; break; }
      }
      if (inReach) rdnAnchorEdges.push(e);
      if (e.layer >= 0) {
        if (Math.hypot(p0.x, p0.z) <= REACH_M + 40) openEndpoints.push({ pt: p0, elevM: e.absElevM[0] });
        if (Math.hypot(p1.x, p1.z) <= REACH_M + 40) openEndpoints.push({ pt: p1, elevM: e.absElevM[e.absElevM.length - 1] });
      }
      continue;
    }
    if (e.bakedDeck) {
      maybeDeck.push(e);
      // MVT 또는 레거시 RDN1 고가/교량 엣지
      dynamicChains.push({
        widthM: e.widthM,
        oneway: e.oneway,
        cls: e.cls,
        layer: Math.max(1, e.layer),
        isRamp: e.ramp,
        elevated: true,
        noSidewalk: e.noSidewalk,
        pts,
        elevM: e.absElevM,
      });
      continue;
    }
    // RDN1/MVT 구분 없이 고가 끝점에 직접 연결되는 진출입 램프(layer=0)를 통합 그래프에서 3D 접속 램프로 승격
    // (땅 도로와 함께 높이를 푼 자료는 램프도 이미 제 높이가 있으므로 올리지 않음 — 올리면 같은 길이 땅과 다리로 두 번 그려짐)
    const isApproachRamp = !e.ownZ && e.ramp && e.widthM >= MIN_RAMP_WIDTH_M && (
      (e.uNodeKey !== undefined && elevatedNodeKeys.has(e.uNodeKey)) ||
      (e.vNodeKey !== undefined && elevatedNodeKeys.has(e.vNodeKey)) ||
      nearElevEnd(p0) || nearElevEnd(p1)
    );
    if (isApproachRamp) {
      maybeDeck.push(e);
      dynamicChains.push({
        widthM: e.widthM,
        oneway: e.oneway,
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
    addGround(e, pts);
    if (e.widthM >= 4) {
      const z0 = e.absElevM?.[0];
      const z1 = e.absElevM?.[e.absElevM.length - 1];
      if (Math.hypot(p0.x, p0.z) <= REACH_M + 40) openEndpoints.push({ pt: p0, elevM: z0 });
      if (Math.hypot(p1.x, p1.z) <= REACH_M + 40) openEndpoints.push({ pt: p1, elevM: z1 });
    }
  }

  // 2c) RDN1 앵커 상판 생성 (ground 마스크가 완성된 뒤 pierBlocked를 정확히 마킹)
  for (const e of rdnAnchorEdges) {
    const lifts = e.lifts!;
    const absElevM = e.absElevM!;
    const along = [0];
    for (let k = 1; k < e.pts.length; k++) along.push(along[k - 1] + dist(e.pts[k - 1], e.pts[k]));
    const len = along[along.length - 1];
    if (len < 1.0) continue;
    let maxLift = 0;
    for (let k = 0; k < lifts.length; k++) if (lifts[k] > maxLift) maxLift = lifts[k];
    const isDepressed = e.layer < 0;
    const hasPiers = !isDepressed && (e.bridge || e.layer >= 1) && len >= 40 && maxLift >= 5.5;
    anchorDecks.push({
      pts: e.pts,
      t: along.map((s) => (len > 1e-3 ? s / len : 0)),
      a: e.pts[0],
      b: e.pts[e.pts.length - 1],
      widthM: e.widthM,
      lanes: e.lanes,
      oneway: e.oneway,
      yellow,
      landM: 0,
      kind: 'viaduct',
      lifts: isDepressed ? lifts.map(() => 0) : lifts,
      absElevM,
      ownZ: e.ownZ,
      depthsM: isDepressed ? underpassDepths(lifts, along, absElevM) : undefined,
      banksRad: e.banksRad,
      noSidewalk: e.noSidewalk,
      hasPiers,
      pierBlocked: hasPiers ? e.pts.map((p) => ground.at(p.x, p.z)) : undefined,
      bridgeStruct: e.bridgeStruct,
      depressed: isDepressed,
      layer: e.layer,
      isRamp: e.ramp,
      isRail: isRailClass(e.cls),
    });
  }

  // 2d) MVT/레거시 체인을 RDN1 앵커 상판과 함께 수렴시켜 RDN↔MVT 경계 높이·폭 단차를 해소합니다.
  // 받은 지도 밖에서 끝나는 다리는 거기가 둑이 아니라 모르는 곳 → 물로 쳐서 높이를 그대로 이어 감(땅으로 치면 바다로 내려감)
  const dynamicDecks = dynamicChains.length > 0
    ? decksFromChains(stitchBridgeLines(dynamicChains), (x, z) => grid.at(x, z) || unknown(x, z), REACH_M, includeWater, anchorDecks).map((d) => ({ ...d, yellow }))
    : [];
  for (const e of maybeDeck) {
    let run: XZ[] = [];
    for (const p of resample(e.pts, STEP_M)) {
      if (deckAt(dynamicDecks, p.x, p.z)) { if (run.length > 2) addGround(e, run); run = []; } else run.push(p);
    }
    if (run.length > 2) addGround(e, run);
  }
  const decks = anchorDecks.length > 0 ? [...anchorDecks, ...dynamicDecks] : dynamicDecks;
  const portals = detectTunnelPortals(tunnels, openEndpoints);
  const groundEdges = mvtGround.length > 0 ? [...ownGround, ...splitAtCrossings(mvtGround)] : ownGround;
  for (const l of await farFrames) propLines.push(...l);
  deckPropsMap.set(decks, { propLines, propPoints, ground: ownGround.filter((e) => e.elevM) });
  return { decks, groundEdges, complete: failed === 0, groundRoad: (x, z) => ground.at(x, z), portals, propLines, propPoints };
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
    job = loadAt(la, lo, mvt, includeWater).catch(() => { cache.delete(key); return { decks: [], groundEdges: [], complete: false, groundRoad: () => false, portals: [], propLines: [], propPoints: [] }; });
    cache.set(key, job);
    if (cache.size > 4) cache.delete(cache.keys().next().value!);
  }
  const set = await job;
  const dx = (lo - lon) * 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)), dz = -(la - lat) * 111320;
  if (dx === 0 && dz === 0) return set;
  const mv = (p: XZ): XZ => ({ x: p.x + dx, z: p.z + dz });
  const shiftedDecks = set.decks.map((d) => ({ ...d, pts: d.pts.map(mv), a: mv(d.a), b: mv(d.b) }));
  const shiftedPropLines = set.propLines?.map((pl) => ({ ...pl, pts: pl.pts.map(mv) }));
  const shiftedPropPoints = set.propPoints?.map((pp) => ({ ...pp, x: pp.x + dx, z: pp.z + dz }));
  const groundEdges = set.groundEdges.map((e) => ({ ...e, pts: e.pts.map(mv) }));
  deckPropsMap.set(shiftedDecks, { propLines: shiftedPropLines ?? [], propPoints: shiftedPropPoints ?? [], ground: groundEdges.filter((e) => e.elevM) });
  return {
    decks: shiftedDecks,
    groundEdges,
    complete: set.complete,
    groundRoad: (x, z) => set.groundRoad(x - dx, z - dz),
    portals: set.portals?.map((p) => ({ ...p, x: p.x + dx, z: p.z + dz })),
    propLines: shiftedPropLines,
    propPoints: shiftedPropPoints,
  };
}

export interface DeckHit {
  deck: BridgeDeck;
  t: number;
  liftM?: number;
  absElevM?: number;
  center?: XZ;
}

/** 상판 위 가로등 정점/인스턴스 속성 인코딩(WebGL2 BuildingField · WebGPU WebGpuStreetLamps 공용). dx · dz = 가로등 좌표 → 상판 좌표. 셰이더가 가로등 원점으로 땅을 읽으므로 빼서 되돌립니다. */
export function deckLampEncoding(hit: DeckHit, dx = 0, dz = 0): { ab: [number, number, number, number]; t: number } {
  if (hit.deck.kind === 'viaduct' && hit.center) {
    const cx = hit.center.x - dx, cz = hit.center.z - dz;
    const t = hit.absElevM !== undefined ? DECK_ABS_T_BASE + hit.absElevM : 3 + (hit.liftM ?? 0);
    return { ab: [cx, cz, cx, cz], t };
  }
  return {
    ab: [hit.deck.a.x - dx, hit.deck.a.z - dz, hit.deck.b.x - dx, hit.deck.b.z - dz],
    t: 1 + hit.t,
  };
}

/** 상판 마디를 칸으로 나눈 색인 [상판, 마디, …](목록 순서) — 가로등 하나마다 모든 상판을 훑지 않게 */
const DECK_CELL_M = 32, DECK_CELL_PAD_M = 6;
const deckCellKey = (x: number, z: number) => (Math.floor(x / DECK_CELL_M) + 4096) * 8192 + Math.floor(z / DECK_CELL_M) + 4096;
const deckCellMap = new WeakMap<readonly BridgeDeck[], { n: number; cells: Map<number, number[]> }>();
function deckCells(decks: readonly BridgeDeck[]): Map<number, number[]> {
  const old = deckCellMap.get(decks);
  if (old?.n === decks.length) return old.cells;
  const cells = new Map<number, number[]>();
  for (let di = 0; di < decks.length; di++) {
    const { pts, widthM } = decks[di], r = widthM * 0.5 + DECK_CELL_PAD_M;
    for (let k = 1; k < pts.length; k++) {
      const p = pts[k - 1], q = pts[k], x1 = Math.max(p.x, q.x) + r, z1 = Math.max(p.z, q.z) + r;
      for (let x = Math.floor((Math.min(p.x, q.x) - r) / DECK_CELL_M) * DECK_CELL_M; x <= x1; x += DECK_CELL_M) {
        for (let z = Math.floor((Math.min(p.z, q.z) - r) / DECK_CELL_M) * DECK_CELL_M; z <= z1; z += DECK_CELL_M) {
          const key = deckCellKey(x, z), at = cells.get(key);
          if (at) at.push(di, k); else cells.set(key, [di, k]);
        }
      }
    }
  }
  deckCellMap.set(decks, { n: decks.length, cells });
  return cells;
}

/** 이 자리가 상판 위인가(padM 은 DECK_CELL_PAD_M 까지) — 위면 높이를 정하는 둑 두 점과 비율(도심 고가도로는 중심선 자리와 띄움/절대 높이). */
export function deckAt(decks: readonly BridgeDeck[], x: number, z: number, padM = 0): DeckHit | null {
  const pad = Math.min(padM, DECK_CELL_PAD_M), spots = deckCells(decks).get(deckCellKey(x, z));
  if (!spots) return null;
  for (let i = 0; i < spots.length; i += 2) {
    const deck = decks[spots[i]], k = spots[i + 1], r = deck.widthM * 0.5 + pad;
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
  return null;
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

/** 상판 및 터널 포탈 메시. 그래프 기반 통합 3D 도로 메시 빌더(`roadGraphMesh.ts`)에 위임합니다. */
export function buildDeckMesh(decks: readonly BridgeDeck[], portals?: readonly TunnelPortal[]): DeckVerts | null {
  if (lastDeckMesh?.decks !== decks || lastDeckMesh.portals !== portals) {
    const m = buildRoadGraphDeckMesh(decks, portals, deckPropsMap.get(decks));
    rememberDeckMesh(decks, portals, m && packDeckVerts(m));
  }
  return lastDeckMesh!.mesh;
}

/** 마지막으로 만든 메시 하나 — 도로를 받을 때 미리 만들어 두고(deckMeshNative.ts prebuildDeckMesh), 건물을 다시 합칠 때마다 새로 만들지 않게 */
let lastDeckMesh: { decks: readonly BridgeDeck[]; portals?: readonly TunnelPortal[]; mesh: DeckVerts | null } | null = null;
export function rememberDeckMesh(decks: readonly BridgeDeck[], portals: readonly TunnelPortal[] | undefined, mesh: DeckVerts | null): void {
  lastDeckMesh = { decks, portals, mesh };
}

/** 정점 셰이더: 상판이면 두 둑의 땅 높이를 잇는 직선, 아니면 그 자리 땅. `bf_groundElev` 뒤에 끼웁니다. */
export const DECK_ELEV_GLSL = /* glsl */ `${DECK_UNPACK_GLSL}// g = 상판이 아닐 때 쓰는 자리(건물 중심), gOwn = 이 정점의 자리. 둑이 상판보다 높은 곳에서는 땅을 따라가 묻히지 않습니다.
float bf_deckElev(vec2 g, vec2 gOwn, vec2 eyeOffset) {
  if (aDeckEnd.y < 0.5) { dkAB = aDeckAB; dkT = aDeckT; dkEnd = vec3(0.0); }   // 가로등: 실수 속성 그대로
  if (dkT < 0.5) return bf_seatElev(g, ${SEA_SEAT_M.toFixed(1)});
  if (dkT >= ${DECK_ABS_T_THRESHOLD.toFixed(1)}) {
    float h = (dkT - ${DECK_ABS_T_BASE.toFixed(1)}) + ${DECK_LIFT_M.toFixed(2)};
    // 땅에 내려앉는 구간은 구운 고도가 아니라 지금 그려지는 땅(길 · 건물로 다듬은 뒤)에 맞춤
    if (dkEnd.z < -0.5) return bf_seatElev(dkAB.xy - eyeOffset, 0.0) + dkEnd.x + ${DECK_LIFT_M.toFixed(2)};   // 지하차도: 지금 땅에서 깊이만큼 아래
    if (dkEnd.z > 0.2 && dkEnd.z < 0.4) return h - dkEnd.y + clamp(bf_groundElev(gOwn) + ${UNDERPASS_CURB_H_M.toFixed(2)} - h, 0.0, dkEnd.y);   // 옹벽 윗변: 옆 땅 + 턱, 벽 높이 안에서
    if (dkEnd.z > 0.5) {
      h = mix(bf_seatElev(dkAB.xy - eyeOffset, 0.0) + dkEnd.x + 0.15, h, smoothstep(0.5, ${DECK_LAND_M.toFixed(1)}, dkEnd.x));
      h = max(h, bf_groundElev(gOwn) + 0.05);
    }
    return h;
  }
  if (dkT >= 2.5) {
    // 상판 가장자리(gOwn)의 노이즈 DEM 둔덕에 상판이 계단처럼 밀려 올라가지 않도록 중심선 고도 + 띄움을 그대로 씁니다.
    float h = bf_seatElev(dkAB.xy - eyeOffset, 0.0) + (dkT - 3.0);
    return h + ${DECK_LIFT_M.toFixed(2)};
  }
  float h = mix(bf_seatElev(dkAB.xy - eyeOffset, 0.0), bf_seatElev(dkAB.zw - eyeOffset, 0.0), dkT - 1.0);
  h = max(h, ${spanClearExpr('dkAB.xy', 'dkAB.zw', 'dkT')});
  if (dkEnd.z > 0.0) h = mix(h, bf_seatElev(dkEnd.xy - eyeOffset, 0.0), dkEnd.z);
  return h + ${DECK_LIFT_M.toFixed(2)};
}
// 그림자 지도(rasterizeDeck…)와 같은 기준의 띄움(m). 지금 땅과의 차이로 재면 구운 땅과 어긋난 만큼 상판이 제 그림자를 받습니다.
float bf_deckLocalH(float h, float ground, float y) {
  if (dkT >= ${DECK_ABS_T_THRESHOLD.toFixed(1)}) return dkEnd.x > 0.0 ? max(0.0, dkEnd.x + ${DECK_LIFT_M.toFixed(2)} + y) : max(0.0, h - ground);
  return dkT >= 2.5 ? max(0.0, dkT - 3.0 + ${DECK_LIFT_M.toFixed(2)} + y) : max(0.0, h - ground);
}
// 땅에 닿는 상판 끝·지하차도만 지형과 깜박이지 않게 아주 살짝 당깁니다(건물과 같은 반경 기준인 고가·승강장·옹벽·방음벽·전철주는 당기지 않음).
float bf_deckPull(float d) {
  if (aDeckEnd.y < 0.5 || dkT < 0.5 || abs(dkEnd.z) < 0.01) return 0.0;
  return mix(0.03, 0.015, smoothstep(400.0, 1800.0, d));
}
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
    if (vWallCoord.z < -5.5) {
      // 수면 건물 부유 폰툰 하부 선체/스커트 (어두운 해양 콘크리트·강재 + 흘수선 젖음)
      float wetBand = 1.0 - smoothstep(-0.35, 0.28, vWallCoord.y);
      outMatAlb = mix(vec3(0.082, 0.088, 0.096), vec3(0.044, 0.049, 0.056), wetBand);
      if (n.y < -0.5) outMatAlb *= 0.55;
      return;
    }
    if (vWallCoord.z < -4.5) {
      // 수면 건물 부유 콘크리트 데크 상판·외곽 연석 (밝은 콘크리트 + 신축 줄눈 + 눈/비 대응)
      float rimW = clamp(vWallCoord.x, 0.0, 1.0);
      vec3 deckBase = mix(vec3(0.225, 0.222, 0.214), vec3(0.278, 0.275, 0.266), rimW);
      if (n.y > 0.5) {
        vec2 pWorld = vGroundRel + uBldEyeOffset;
        vec2 jCell = abs(fract(pWorld / 4.0 + 0.5) - 0.5) * 4.0;
        float jSeam = (1.0 - smoothstep(0.03, 0.09, min(jCell.x, jCell.y))) * (1.0 - smoothstep(220.0, 620.0, vDistM));
        deckBase *= 1.0 - 0.14 * jSeam * (1.0 - rimW);
        deckBase = mix(deckBase, vec3(0.42, 0.45, 0.50), clamp(bldSnow * 0.82, 0.0, 0.92));
      } else {
        deckBase *= 0.86;
      }
      outMatAlb = deckBase * mix(1.0, 0.68, bldRainWet);
      return;
    }
    if (vWallCoord.z < -3.5) {
      outMatAlb = vec3(0.32, 0.34, 0.37);
      return;
    }
    if (vWallCoord.z < -2.5) {
      outMatAlb = vec3(0.18, 0.24, 0.29);
      return;
    }
    if (vWallCoord.z < -1.5) {
      outMatAlb = mix(vec3(0.004), vec3(0.15, 0.148, 0.142), clamp(vWallCoord.w, 0.0, 1.0));   // 터널 안: w = 남은 빛
      return;
    }
    outMatAlb = vec3(0.15, 0.148, 0.142);
    if (n.y > 0.5 && vWallCoord.z > 0.1) {
      float dkCode = floor(vWallCoord.w + 0.5), dkHalf = vWallCoord.z, dkX = vWallCoord.x, dkA = abs(dkX);
      float dkLaneBits = mod(dkCode, 8.0), dkLanes = ${LANES_OF_FIELD.glsl('dkLaneBits')};
      bool dkJoin = mod(floor(dkCode / (dkX < 0.0 ? 8.0 : 16.0)), 2.0) > 0.5;
      bool dkOneway = mod(floor(dkCode / 32.0), 2.0) > 0.5, dkYellow = mod(floor(dkCode / 64.0), 2.0) > 0.5;
      bool dkRail = mod(floor(dkCode / 512.0), 2.0) > 0.5;
      float dkRim = 1.0 - mod(floor(dkCode / (dkX < 0.0 ? 128.0 : 256.0)), 2.0);   // 다른 차도로 열린 쪽엔 갓길 선이 없음
      float dkPx = max(fwidth(vWallCoord.x), 0.02), dkPy = max(fwidth(vWallCoord.y), 0.02);
      if (dkRail) {
        // 자갈 도상 + 침목(0.65m 간격) + 복선 강철 레일(표준궤 1.435m)
        float bNoise = fract(sin(dot(floor(vec2(dkX * 5.0, vWallCoord.y * 5.0)), vec2(127.1, 311.7))) * 43758.5453);
        vec3 ballast = mix(vec3(0.11, 0.105, 0.098), vec3(0.16, 0.15, 0.14), bNoise);
        float tieOn = smoothstep(0.45, 0.55, 1.0 - abs(fract(vWallCoord.y / 0.65) - 0.5) * 2.0 / 0.34);
        float trackOff = dkHalf >= 2.8 ? abs(abs(dkX) - 1.9) : abs(dkX);
        float tieMask = tieOn * (1.0 - smoothstep(1.05, 1.25, trackOff)) * (1.0 - smoothstep(180.0, 320.0, vDistM));
        vec3 railCol = mix(ballast, vec3(0.085, 0.068, 0.055), tieMask * 0.85);
        float railLine = 1.0 - smoothstep(0.06, 0.11 + dkPx * 0.5, abs(abs(trackOff - 0.7175)));
        float railFade = 1.0 - smoothstep(260.0, 480.0, vDistM);
        outMatAlb = mix(railCol, vec3(0.36, 0.37, 0.39), railLine * railFade);
        return;
      }
      float dkWalk = dkJoin ? 0.0 : smoothstep(dkHalf - 0.5 * dkPx, dkHalf + 0.5 * dkPx, dkA);
      float dkEdge = dkJoin ? 0.0 : clamp((0.45 + dkPx * 0.5 - abs(dkA - dkHalf - 0.2)) / dkPx, 0.0, 1.0);
      outMatAlb = mix(${ROAD_GLSL_COLOR.asphalt}, vec3(0.110, 0.108, 0.104), dkWalk);
      outMatAlb = mix(outMatAlb, vec3(0.240, 0.245, 0.255), dkEdge * dkWalk);
#ifdef NEAR_DETAIL
      if (dkLanes > 1.5) {
        #define DK_LINE(x, w) (clamp((0.5 * (w) + 0.5 * dkPx - abs(x)) / dkPx, 0.0, 1.0) * min(1.0, (w) / dkPx))
        float dkLaneW = (2.0 * dkHalf - 1.0) / dkLanes;
        float dkK = dkOneway ? abs(fract(dkX / dkLaneW + 0.5 * dkLanes + 0.5) - 0.5) * dkLaneW : abs(fract(dkA / dkLaneW + 0.5) - 0.5) * dkLaneW;
        float dkIn = step(0.5 * dkLaneW, dkHalf - 0.5 - dkA) * (dkOneway ? 1.0 : step(0.5 * dkLaneW, dkA));
        float dkDash = mix(step(fract(vWallCoord.y / 8.0), 0.375), 0.375, smoothstep(4.0, 8.0, dkPy));
        float dkWhite = max(DK_LINE(dkA - dkHalf + 0.45, 0.15) * dkRim, DK_LINE(dkK, 0.15) * dkIn * dkDash);
        float dkCtr = dkOneway ? 0.0 : (dkLanes > 3.5 ? DK_LINE(dkA - 0.17, 0.14) : DK_LINE(dkX, 0.15));
        outMatAlb = mix(outMatAlb, ${ROAD_GLSL_COLOR.white}, dkWhite);
        outMatAlb = mix(outMatAlb, dkYellow ? ${ROAD_GLSL_COLOR.yellow} : ${ROAD_GLSL_COLOR.white}, dkCtr);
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

export const DECK_HEIGHT_TEX_SIZE = 512;
/** RGBA8 각 채널(0..255)을 0.5 m 단위로 인코딩 (최대 127.5 m, 셰이더에서 tex.rgb * 127.5). */
export const DECK_HEIGHT_MAX_M = 127.5;

/**
 * 교량·고가 상판([botH, topH])과 교각(pierH)을 512×512 RGBA8 높이장(±halfM)으로 래스터화합니다.
 * - R = 상판 윗면 지면 상대 높이(topH, m / 127.5)
 * - G = 상판 아랫면 지면 상대 높이(botH, m / 127.5) — 태양광이 상판 밑으로 통과할 수 있게 공중 슬래브로 판정
 * - B = 교각 기둥 높이(pierH, m / 127.5) — 지면부터 상판 밑면까지 막는 실체 기둥
 * - A = 상판 윗면 해발(0.5 m 단위, 127.5 m 마다 되풀이 0 ~ 254). 상판끼리는 이것으로 견줌 — 띄움은 밑의 땅이 바뀌면 같은 높이의 이웃도 달라짐. 255 = 해발 모름
 * WebGL2(`buildDeckHeightTexture`)와 WebGPU(`WebGpuSceneWorld`) 공용입니다.
 */
export function buildDeckHeightRgba(
  decks: readonly BridgeDeck[] | undefined | null,
  halfM: number,
  size = DECK_HEIGHT_TEX_SIZE,
): Uint8Array | null {
  if (!decks || decks.length === 0 || halfM <= 1) return null;
  const rgba = new Uint8Array(size * size * 4);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  const cell = (2 * halfM) / size;
  const invCell = 1 / cell;
  const toByte = (m: number) => Math.max(0, Math.min(255, Math.round((m / DECK_HEIGHT_MAX_M) * 255)));
  const ix = (v: number) => Math.max(0, Math.min(size - 1, Math.floor((v + halfM) * invCell)));
  let wroteAny = false;

  for (let di = 0; di < decks.length; di++) {
    const d = decks[di];
    const n = d.pts.length;
    if (n < 2) continue;
    const isViaduct = d.kind === 'viaduct', abs = d.absElevM;
    const along = new Float32Array(n);
    for (let k = 1; k < n; k++) along[k] = along[k - 1] + dist(d.pts[k - 1], d.pts[k]);
    const len = along[n - 1];
    if (len < 1) continue;
    const thick = isViaduct ? 1.4 : Math.min(2.4, Math.max(0.8, len / 120));
    const hwDeck = d.widthM * 0.5 + (d.noSidewalk ? 0 : ROAD_SIDEWALK_M);

    // 물 위 다리는 양 끝 교대(ABUT_M) 안쪽에서 8m 높이를 부드럽게 추정합니다.
    const waterLiftAt = (s: number): number => {
      const dEnd = Math.min(s, len - s);
      const u = Math.max(0, Math.min(1, dEnd / Math.max(ABUT_M, 1)));
      return 8.0 * u * u * (3 - 2 * u);
    };

    // 1) 상판 슬래브 [botH, topH] 래스터화
    for (let k = 1; k < n; k++) {
      const p0 = d.pts[k - 1], p1 = d.pts[k];
      const l = dist(p0, p1);
      if (l < 1e-3) continue;
      const lift0 = isViaduct ? (d.lifts?.[k - 1] ?? 0) : waterLiftAt(along[k - 1]);
      const lift1 = isViaduct ? (d.lifts?.[k] ?? 0) : waterLiftAt(along[k]);
      if (Math.max(lift0, lift1) < 1.2) continue;
      const rPad = Math.max(hwDeck, cell * 0.65);
      if (
        Math.max(p0.x, p1.x) < -halfM - rPad || Math.min(p0.x, p1.x) > halfM + rPad ||
        Math.max(p0.z, p1.z) < -halfM - rPad || Math.min(p0.z, p1.z) > halfM + rPad
      ) continue;
      const ux = (p1.x - p0.x) / l, uz = (p1.z - p0.z) / l;
      const c0 = ix(Math.min(p0.x, p1.x) - rPad), c1 = ix(Math.max(p0.x, p1.x) + rPad);
      const r0 = ix(Math.min(p0.z, p1.z) - rPad), r1 = ix(Math.max(p0.z, p1.z) + rPad);
      for (let r = r0; r <= r1; r++) {
        const gz = (r + 0.5) * cell - halfM;
        const rowOff = r * size;
        for (let c = c0; c <= c1; c++) {
          const gx = (c + 0.5) * cell - halfM;
          const dx = gx - p0.x, dz = gz - p0.z;
          const s = dx * ux + dz * uz;
          if (s < -cell * 0.5 || s > l + cell * 0.5) continue;
          const perp = Math.abs(dx * uz - dz * ux);
          if (perp > rPad) continue;
          const f = Math.max(0, Math.min(1, s / l));
          const lift = lift0 + (lift1 - lift0) * f;
          if (lift < 1.0) continue;
          const topB = toByte(lift + DECK_LIFT_M);
          const botB = toByte(Math.max(0, lift + DECK_LIFT_M - thick));
          const o = (rowOff + c) * 4;
          if (topB > rgba[o]) {
            rgba[o] = topB;
            rgba[o + 1] = botB;
            rgba[o + 3] = abs ? Math.round((abs[k - 1] + (abs[k] - abs[k - 1]) * f + DECK_LIFT_M) * 2 + 255 * 64) % 255 : 255;
            wroteAny = true;
          }
        }
      }
    }

    // 2) 교각 기둥(pierH) 래스터화 — buildDeckMesh와 동일한 배치·회피 규칙 사용
    if (isViaduct && !d.hasPiers) continue;
    const free = len - 2 * ABUT_M;
    const piers = free < 20 ? 0 : Math.max(1, Math.round(free / PIER_STEP_M) - 1);
    if (piers <= 0) continue;
    const side = d.pts.map((_, k) => {
      const p = d.pts[Math.max(0, k - 1)], q = d.pts[Math.min(n - 1, k + 1)], l = dist(p, q) || 1;
      return { x: -(q.z - p.z) / l, z: (q.x - p.x) / l };
    });
    const findPierSeg = (sPos: number): number => {
      let idx = 1;
      while (idx < n - 1 && along[idx] < sPos) idx++;
      return idx;
    };
    for (let q = 1; q <= piers; q++) {
      let s = ABUT_M + (free * q) / (piers + 1);
      let k = findPierSeg(s);
      if (d.pierBlocked && (d.pierBlocked[k - 1] || d.pierBlocked[k])) {
        let resolved = false;
        for (const shift of [10, -10]) {
          const cand = s + shift;
          if (cand < ABUT_M || cand > len - ABUT_M) continue;
          const ck = findPierSeg(cand);
          if (!d.pierBlocked[ck - 1] && !d.pierBlocked[ck]) { s = cand; k = ck; resolved = true; break; }
        }
        if (!resolved) continue;
      }
      const f = (s - along[k - 1]) / Math.max(1e-3, along[k] - along[k - 1]);
      const pierLift = isViaduct
        ? (d.lifts ? d.lifts[k - 1] + (d.lifts[k] - d.lifts[k - 1]) * f : 0)
        : waterLiftAt(s);
      if (isViaduct && pierLift < 5.5) continue;
      if (pierLift < 1.5) continue;
      const p0 = d.pts[k - 1], p1 = d.pts[k];
      const cx = p0.x + (p1.x - p0.x) * f, cz = p0.z + (p1.z - p0.z) * f;
      const hw = Math.max(d.widthM * 0.35, cell * 0.65);
      const ht = Math.max(PIER_THICK_M * 0.5, cell * 0.65);
      const rad = Math.hypot(hw, ht);
      if (cx < -halfM - rad || cx > halfM + rad || cz < -halfM - rad || cz > halfM + rad) continue;
      const m = side[k], ax = { x: m.z, z: -m.x };
      const pierB = toByte(Math.max(0, pierLift + DECK_LIFT_M - thick * 0.5));
      const c0 = ix(cx - rad), c1 = ix(cx + rad);
      const r0 = ix(cz - rad), r1 = ix(cz + rad);
      for (let r = r0; r <= r1; r++) {
        const gz = (r + 0.5) * cell - halfM;
        const rowOff = r * size;
        for (let c = c0; c <= c1; c++) {
          const gx = (c + 0.5) * cell - halfM;
          const dx = gx - cx, dz = gz - cz;
          const u = Math.abs(dx * m.x + dz * m.z);
          const v = Math.abs(dx * ax.x + dz * ax.z);
          if (u <= hw && v <= ht) {
            const o = (rowOff + c) * 4;
            if (pierB > rgba[o + 2]) {
              rgba[o + 2] = pierB;
              wroteAny = true;
            }
          }
        }
      }
    }
  }
  if (!wroteAny) return null;
  return rgba;
}

export function createEmptyDeckHeightTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

export function buildDeckHeightTexture(
  decks: readonly BridgeDeck[] | undefined | null,
  halfM: number,
  size = DECK_HEIGHT_TEX_SIZE,
): THREE.DataTexture | null {
  const rgba = buildDeckHeightRgba(decks, halfM, size);
  if (!rgba) return null;
  const tex = new THREE.DataTexture(rgba, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}
