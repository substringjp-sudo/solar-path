/**
 * nearGround.ts — 가까운 땅(관측자 둘레 ±400 m)의 **차선 자료**와 **건물까지 거리**(근경 정밀 실험, 기본 끔).
 *
 * 포장 지도(3.125 m 칸)로는 차선 폭 15 cm 를 그릴 수 없으므로, 칸마다 "가장 가까운 도로 중심선"을 **식으로** 적습니다
 * (수직 거리 · 방향 · 교차로까지 거리 · 폭 · 종류). 셰이더(`nearDetailGlsl.ts`)가 그 식으로 선을 다시 계산하므로
 * 가까이 가도 또렷하고, 텍스처 단위도 늘지 않습니다(포장 텍스처 아래쪽에 덧붙임, `TerrainField.setUrbanMask`).
 *
 * 차로 수 · 정지선 · 횡단보도 자리는 지도에 없어 도로 종류와 교차 관계에서 정합니다(실제 위치와 다를 수 있음).
 */
import { decodeMvtTile, extractOuterRings, fetchMvtTileRaw, tileListForRadius, tilePointToLonLat, PAVE_SIZE, ROAD_WIDTH_M } from './mvtTiles';
import { fetchCustomRoadsTile } from '../geo/geoTileRouter';
import { decodeRdn1Tile } from '../terrain/rdn1TileCodec';
import { clipToTile } from './bridgeDecks';
import { isLeftDrive, isYellowCentre, laneCountFor } from './roadLampAlign';
export { isLeftDrive, isYellowCentre, laneCountFor };

export const NEAR_GROUND_HALF_M = 400;
export const NEAR_GROUND_CELLS = 512;
/** 건물 거리 한 칸이 담는 최대 거리(m). */
export const NEAR_BLD_DIST_M = 12;
/** 광장 SDF 반폭(m): 0.5 = 경계, 0 = -6 m 밖, 1 = +6 m 안. */
export const NEAR_PLAZA_SDF_HALF_M = 6;
/** 독립 보행로 SDF 반폭(m): 0.5 = 경계, 0 = -4 m 밖, 1 = +4 m 안. */
export const NEAR_FOOTWAY_SDF_HALF_M = 4;
/** 차도 밖 인도(보도블록·연석) 탐색 반폭(m). */
const SIDEWALK_EXT_M = 4.4;
/** 포장 텍스처 아래에 붙는 행 수: 차선(칸당 2 텍셀) + 건물거리·광장·보행로. */
export const NEAR_GROUND_ROWS = NEAR_GROUND_CELLS * 2;

const FLAG_ONEWAY = 1;
const FLAG_CROSS = 2;
const FLAG_LEFT_DRIVE = 32;
const FLAG_YELLOW = 64;
const FLAG_VALID = 128;

const FOOTWAY_HALF_W: Record<string, number> = {
  pedestrian: 2.6,
  footway: 1.4,
  steps: 1.3,
  path: 1.1,
};

export interface FootwayLine {
  pts: { x: number; z: number }[];
  halfW: number;
}

export interface RoadLine {
  pts: { x: number; z: number }[];
  widthM: number;
  oneway: boolean;
  bridge: boolean;
  ramp?: boolean;
  cls?: string;
}

interface Seg {
  ax: number; az: number; dx: number; dz: number; len: number; s0: number; road: number;
  t0x: number; t0z: number; t1x: number; t1z: number;
  h0: number; h1: number;
}
interface Junction { s: number; clearM: number; cross: boolean }

const angleGap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/** 타일 경계에서 잘린 같은 등급·폭 도로 조각을 이어 붙여 가짜 끝점과 경계 겹침을 없앱니다. */
function stitchRoadLines(roads: RoadLine[]): RoadLine[] {
  const valid = roads.filter((r) => r.pts.length >= 2);
  const n = valid.length;
  const used = new Uint8Array(n);
  const TOL = 1.8;
  const CELL = 4;
  const grid = new Map<number, number[]>();
  const keyOf = (x: number, z: number) => (Math.floor(x / CELL) + 16384) * 32768 + Math.floor(z / CELL) + 16384;
  const addEnd = (idx: number, p: { x: number; z: number }) => {
    const k = keyOf(p.x, p.z);
    const l = grid.get(k);
    if (l) l.push(idx); else grid.set(k, [idx]);
  };
  for (let i = 0; i < n; i++) {
    const pts = valid[i].pts;
    addEnd(i, pts[0]);
    addEnd(i, pts[pts.length - 1]);
  }
  const out: RoadLine[] = [];
  for (let start = 0; start < n; start++) {
    if (used[start]) continue;
    used[start] = 1;
    const base = valid[start];
    let pts = base.pts.slice();
    for (let side = 0; side < 2; side++) {
      for (;;) {
        const end = pts[pts.length - 1], prev = pts[pts.length - 2];
        const l0 = Math.hypot(end.x - prev.x, end.z - prev.z) || 1;
        const cx = Math.floor(end.x / CELL) + 16384;
        const cz = Math.floor(end.z / CELL) + 16384;
        let best = -1, bestDot = 0.72, flip = false;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const bucket = grid.get((cx + dx) * 32768 + (cz + dz));
            if (!bucket) continue;
            for (let b = 0; b < bucket.length; b++) {
              const i = bucket[b];
              if (used[i]) continue;
              const cand = valid[i];
              if (cand.widthM !== base.widthM || cand.oneway !== base.oneway || Boolean(cand.ramp) !== Boolean(base.ramp) || cand.bridge !== base.bridge) continue;
              const q = cand.pts;
              for (const rev of [false, true]) {
                const s = rev ? q[q.length - 1] : q[0];
                const nxt = rev ? q[q.length - 2] : q[1];
                if (Math.hypot(s.x - end.x, s.z - end.z) > TOL) continue;
                const l1 = Math.hypot(nxt.x - s.x, nxt.z - s.z) || 1;
                const dot = ((end.x - prev.x) * (nxt.x - s.x) + (end.z - prev.z) * (nxt.z - s.z)) / (l0 * l1);
                if (dot > bestDot) { bestDot = dot; best = i; flip = rev; }
              }
            }
          }
        }
        if (best < 0) break;
        used[best] = 1;
        const q = valid[best].pts;
        const tail = flip ? q.slice().reverse() : q;
        pts = pts.concat(tail.slice(1));
      }
      pts.reverse();
    }
    out.push({ ...base, pts });
  }
  return out;
}

/** MVT 정수 격자 양자화(0.47~0.95 m)로 생긴 미세 지그재그 꼭짓점을 걷어냅니다(Douglas-Peucker). */
function simplifyPolyline(pts: { x: number; z: number }[], tolM: number): { x: number; z: number }[] {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [a, b] = stack.pop()!;
    if (b <= a + 1) continue;
    const pa = pts[a], pb = pts[b];
    const ex = pb.x - pa.x, ez = pb.z - pa.z;
    const len = Math.hypot(ex, ez);
    let maxD = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const p = pts[i];
      const d = len > 1e-4
        ? Math.abs((p.x - pa.x) * ez - (p.z - pa.z) * ex) / len
        : Math.hypot(p.x - pa.x, p.z - pa.z);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tolM && idx >= 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

/** 완만한 곡선 꺾임(5°~70°)을 Chaikin 모서리 깎기로 둥글려 각도·오프셋 튐을 없앱니다(양끝·직각 코너 유지). */
function smoothPolyline(pts: { x: number; z: number }[], passes = 2): { x: number; z: number }[] {
  let cur = pts;
  for (let pass = 0; pass < passes; pass++) {
    if (cur.length < 3) break;
    const next: { x: number; z: number }[] = [cur[0]];
    for (let i = 1; i < cur.length - 1; i++) {
      const a = cur[i - 1], b = cur[i], c = cur[i + 1];
      const l0 = Math.hypot(b.x - a.x, b.z - a.z);
      const l1 = Math.hypot(c.x - b.x, c.z - b.z);
      if (l0 < 0.5 || l1 < 0.5) { next.push(b); continue; }
      const d0x = (b.x - a.x) / l0, d0z = (b.z - a.z) / l0;
      const d1x = (c.x - b.x) / l1, d1z = (c.z - b.z) / l1;
      const dot = d0x * d1x + d0z * d1z;
      if (dot > 0.996 || dot < 0.35) { next.push(b); continue; }
      const cut = Math.min(l0 * 0.25, l1 * 0.25, 6.0);
      next.push(
        { x: b.x - d0x * cut, z: b.z - d0z * cut },
        { x: b.x + d1x * cut, z: b.z + d1z * cut },
      );
    }
    next.push(cur[cur.length - 1]);
    cur = next;
  }
  return cur;
}

/** 건물 거리 필드에서 (x, z) 위치의 최근접 건물까지 거리(m)를 쌍선형 보간으로 읽습니다. */
function sampleBldDist(bldDist: Float32Array, x: number, z: number): number {
  const N = NEAR_GROUND_CELLS, H = NEAR_GROUND_HALF_M, cell = (2 * H) / N;
  const fx = (x + H) / cell - 0.5;
  const fz = (z + H) / cell - 0.5;
  if (fx < 0 || fx > N - 1 || fz < 0 || fz > N - 1) return NEAR_BLD_DIST_M;
  const x0 = Math.floor(fx), z0 = Math.floor(fz);
  const x1 = Math.min(N - 1, x0 + 1), z1 = Math.min(N - 1, z0 + 1);
  const tx = fx - x0, tz = fz - z0;
  const d00 = bldDist[z0 * N + x0], d10 = bldDist[z0 * N + x1];
  const d01 = bldDist[z1 * N + x0], d11 = bldDist[z1 * N + x1];
  return (d00 * (1 - tx) + d10 * tx) * (1 - tz) + (d01 * (1 - tx) + d11 * tx) * tz;
}

/** 긴 직선 세그먼트를 maxStepM 간격으로 나눠 건물 인접 구간만 자연스럽게 폭을 줄일 수 있게 합니다. */
function subdividePolyline(pts: { x: number; z: number }[], maxStepM = 8): { x: number; z: number }[] {
  if (pts.length < 2) return pts;
  const out: { x: number; z: number }[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len > maxStepM) {
      const steps = Math.ceil(len / maxStepM);
      for (let k = 1; k < steps; k++) {
        const t = k / steps;
        out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
      }
    }
    out.push(b);
  }
  return out;
}

function buildSegs(roads: RoadLine[], bldDist?: Float32Array): Seg[] {
  const segs: Seg[] = [];
  const MAX_TAPER = 0.08; // 1:12.5 완만한 도로 폭 테이퍼 기울기(m/m)
  roads.forEach((r, road) => {
    const baseHalf = r.widthM * 0.5;
    const pts = bldDist && r.widthM >= 6 ? subdividePolyline(r.pts, 4) : r.pts;
    const halfs = new Float32Array(pts.length).fill(baseHalf);
    if (bldDist && r.widthM >= 6) {
      const minHalf = Math.min(baseHalf, 2.6);
      for (let i = 0; i < pts.length; i++) {
        const d = sampleBldDist(bldDist, pts[i].x, pts[i].z);
        halfs[i] = Math.min(baseHalf, Math.max(minHalf, d - 0.65));
      }
      // 양방향 기울기 제한(1:12.5)으로 좁아지거나 넓어지는 구간이 급격히 꺾이지 않게 완만히 이어 줍니다.
      for (let i = 1; i < pts.length; i++) {
        const step = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
        halfs[i] = Math.min(halfs[i], halfs[i - 1] + MAX_TAPER * step);
      }
      for (let i = pts.length - 2; i >= 0; i--) {
        const step = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z);
        halfs[i] = Math.min(halfs[i], halfs[i + 1] + MAX_TAPER * step);
      }
      for (let pass = 0; pass < 4; pass++) {
        const tmp = halfs.slice();
        for (let i = 1; i < pts.length - 1; i++) {
          tmp[i] = Math.min(baseHalf, 0.25 * halfs[i - 1] + 0.5 * halfs[i] + 0.25 * halfs[i + 1]);
        }
        halfs.set(tmp);
      }
    }
    const startIdx = segs.length;
    let s = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 0.3) continue;
      const dx = (b.x - a.x) / len, dz = (b.z - a.z) / len;
      segs.push({ ax: a.x, az: a.z, dx, dz, len, s0: s, road, t0x: dx, t0z: dz, t1x: dx, t1z: dz, h0: halfs[i - 1], h1: halfs[i] });
      s += len;
    }
    // 같은 도로의 연속 세그먼트 경계에 이등분 접선을 부여해 곡선부에서도 off·ang 이 매끄럽게 이어지게 합니다.
    for (let i = startIdx + 1; i < segs.length; i++) {
      const p = segs[i - 1], q = segs[i];
      if (p.dx * q.dx + p.dz * q.dz <= 0.65) continue;
      const bx = p.dx + q.dx, bz = p.dz + q.dz;
      const bl = Math.hypot(bx, bz);
      if (bl < 1e-4) continue;
      const tx = bx / bl, tz = bz / bl;
      p.t1x = tx; p.t1z = tz;
      q.t0x = tx; q.t0z = tz;
    }
  });
  return segs;
}

/** 교차점: 폭 7 m 이상 비램프 도로가 세 방향 이상(분기각 > 42°)으로 만나는 자리. 도로마다 (따라간 거리, 비울 길이, 횡단보도) 목록. */
export function findJunctions(roads: RoadLine[], segs: Seg[]): Junction[][] {
  const out: Junction[][] = roads.map(() => []);
  const main = segs.filter((s) => roads[s.road].widthM >= 7 && !roads[s.road].ramp);
  const CELL = 40;
  const grid = new Map<number, number[]>();
  const keyOf = (x: number, z: number) => (Math.floor(x / CELL) + 2048) * 4096 + Math.floor(z / CELL) + 2048;
  main.forEach((s, i) => {
    const n = Math.max(1, Math.ceil(s.len / (CELL * 0.5)));
    const seen = new Set<number>();
    for (let k = 0; k <= n; k++) {
      const t = (s.len * k) / n;
      const key = keyOf(s.ax + s.dx * t, s.az + s.dz * t);
      if (seen.has(key)) continue;
      seen.add(key);
      const l = grid.get(key);
      if (l) l.push(i); else grid.set(key, [i]);
    }
  });
  const near = (x: number, z: number): number[] => {
    const acc = new Set<number>();
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const i of grid.get(keyOf(x + a * CELL, z + b * CELL)) ?? []) acc.add(i);
    return [...acc];
  };
  const cand: { x: number; z: number }[] = [];
  for (const r of roads) {
    if (r.widthM < 7 || r.ramp) continue;
    cand.push(r.pts[0], r.pts[r.pts.length - 1]);
  }
  for (const list of grid.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = main[list[i]], b = main[list[j]];
        if (a.road === b.road || roads[a.road].bridge || roads[b.road].bridge) continue;
        const det = a.dx * b.dz - a.dz * b.dx;
        if (Math.abs(det) < 0.35) continue;
        const ex = b.ax - a.ax, ez = b.az - a.az;
        const t = (ex * b.dz - ez * b.dx) / det, u = (ex * a.dz - ez * a.dx) / det;
        if (t < 0 || t > a.len || u < 0 || u > b.len) continue;
        cand.push({ x: a.ax + a.dx * t, z: a.az + a.dz * t });
      }
    }
  }
  const TOL = 2.5;
  const done = new Set<number>();
  for (const c of cand) {
    const ck = Math.round(c.x / 3) * 100003 + Math.round(c.z / 3);
    if (done.has(ck)) continue;
    done.add(ck);
    const arms: { deg: number; w: number }[] = [];
    const hits: { road: number; s: number; deg: number }[] = [];
    for (const i of near(c.x, c.z)) {
      const s = main[i];
      const t = Math.min(s.len, Math.max(0, (c.x - s.ax) * s.dx + (c.z - s.az) * s.dz));
      if (Math.hypot(s.ax + s.dx * t - c.x, s.az + s.dz * t - c.z) > TOL) continue;
      const deg = (Math.atan2(s.dz, s.dx) * 180) / Math.PI;
      const w = roads[s.road].widthM;
      const add = (d: number) => {
        const same = arms.find((q) => angleGap(q.deg, d) < 28);
        if (same) same.w = Math.max(same.w, w); else arms.push({ deg: d, w });
      };
      if (s.len - t > TOL) add(deg);
      if (t > TOL) add(deg + 180);
      hits.push({ road: s.road, s: s.s0 + t, deg });
    }
    if (arms.length < 3) continue;
    let hasAcuteArmPair = false;
    if (arms.length >= 4) {
      for (let a = 0; a < arms.length && !hasAcuteArmPair; a++) {
        for (let b = a + 1; b < arms.length; b++) {
          if (angleGap(arms[a].deg, arms[b].deg) < 38) { hasAcuteArmPair = true; break; }
        }
      }
    }
    for (const h of hits) {
      const roadObj = roads[h.road];
      const own = roadObj.widthM;
      // 고속도로(motorway)는 평면 정지선·횡단보도를 그리지 않습니다.
      if (roadObj.cls === 'motorway') continue;
      let other = 0;
      // 예각 분기(대피로·진출입로 합류/분기 < 42°)는 평면 교차로로 보지 않습니다.
      for (const a of arms) if (angleGap(a.deg, h.deg) > 42 && angleGap(a.deg, h.deg + 180) > 42) other = Math.max(other, a.w);
      if (other === 0) continue;
      const list = out[h.road];
      if (list.some((q) => Math.abs(q.s - h.s) < 6)) continue;
      const allowCross = roadObj.cls !== 'trunk' && !hasAcuteArmPair && Math.max(own, other) >= 10 && own < 20;
      list.push({ s: h.s, clearM: other * 0.5 + 1.2, cross: allowCross });
    }
  }
  return out;
}

const put16 = (d: Uint8Array, o: number, v01: number) => {
  const q = Math.max(0, Math.min(65535, Math.round(v01 * 65535)));
  d[o] = q >> 8;
  d[o + 1] = q & 255;
};

/** 차선 칸 채우기: 행 0..CELLS-1, 칸마다 2 텍셀. */
export function rasterRoadMarks(out: Uint8Array, texW: number, roads: RoadLine[], regionFlags: number, bldDist?: Float32Array): void {
  const segs = buildSegs(roads, bldDist);
  const junctions = findJunctions(roads, segs);
  const N = NEAR_GROUND_CELLS, H = NEAR_GROUND_HALF_M, cell = (2 * H) / N;
  const best = new Float32Array(N * N).fill(Infinity);
  const winRoad = new Int32Array(N * N).fill(-1);
  const winDx = new Float32Array(N * N);
  const winDz = new Float32Array(N * N);
  const overlap = new Uint8Array(N * N);
  const totals = roads.map(() => 0);
  const widthSum = new Float32Array(roads.length);
  const lenSum = new Float32Array(roads.length);
  for (const s of segs) {
    totals[s.road] = Math.max(totals[s.road], s.s0 + s.len);
    widthSum[s.road] += (s.h0 + s.h1) * s.len;
    lenSum[s.road] += s.len;
  }
  // 도로별 평균 유효 폭으로 차로 수를 일관되게 정해, 부분 협소 구간에서 차선이 6→4→2로 뚝 끊기는 현상을 방지합니다.
  const roadLanes = new Uint8Array(roads.length);
  for (let ri = 0; ri < roads.length; ri++) {
    const baseLanes = laneCountFor(roads[ri].widthM);
    const avgW = lenSum[ri] > 0 ? widthSum[ri] / lenSum[ri] : roads[ri].widthM;
    roadLanes[ri] = baseLanes === 0 ? 0 : Math.min(baseLanes, avgW >= 19 ? 6 : avgW >= 11.5 ? 4 : avgW >= 6.2 ? 2 : 0);
  }
  for (const s of segs) {
    const r = roads[s.road];
    const stableLanes = roadLanes[s.road];
    const maxHalf = Math.max(s.h0, s.h1);
    // 고속도로·램프를 제외한 일반 도로는 차도 밖 ±4.4 m(최대 off 15.2 m 이내)까지 인도 좌표를 확장 기록합니다.
    const swExt = r.cls === 'motorway' || r.ramp ? cell : Math.min(SIDEWALK_EXT_M, Math.max(cell, 15.2 - maxHalf));
    const pad = maxHalf + swExt;
    const bx = s.ax + s.dx * s.len, bz = s.az + s.dz * s.len;
    const c0 = Math.max(0, Math.floor((Math.min(s.ax, bx) - pad + H) / cell)), c1 = Math.min(N - 1, Math.ceil((Math.max(s.ax, bx) + pad + H) / cell));
    const r0 = Math.max(0, Math.floor((Math.min(s.az, bz) - pad + H) / cell)), r1 = Math.min(N - 1, Math.ceil((Math.max(s.az, bz) + pad + H) / cell));
    const rampPenalty = r.ramp ? 40 : 0;
    for (let j = r0; j <= r1; j++) {
      const z = (j + 0.5) * cell - H;
      for (let i = c0; i <= c1; i++) {
        const x = (i + 0.5) * cell - H;
        const t = (x - s.ax) * s.dx + (z - s.az) * s.dz;
        const tc = Math.min(s.len, Math.max(0, t));
        const u = tc / s.len;
        const half = s.h0 + (s.h1 - s.h0) * u;
        const px = s.ax + s.dx * tc, pz = s.az + s.dz * tc;
        const dist = Math.hypot(x - px, z - pz);
        if (dist - half > swExt) continue;
        const k = j * N + i;
        const tx0 = s.t0x + (s.t1x - s.t0x) * u, tz0 = s.t0z + (s.t1z - s.t0z) * u;
        const tl = Math.hypot(tx0, tz0) || 1;
        const curDx = tx0 / tl, curDz = tz0 / tl;
        const inRoad = dist <= half + 0.4;
        if (inRoad && winRoad[k] >= 0 && winRoad[k] !== s.road) {
          if (Math.abs(winDx[k] * curDx + winDz[k] * curDz) < 0.94) overlap[k] = 1;
        }
        // 본선(넓은 비램프 도로) 안쪽은 램프·대피로·이면도로가 침범하지 못하게 우선순위를 부여합니다.
        const score = dist <= half
          ? rampPenalty - r.widthM * 2 + dist / Math.max(1, half)
          : 100 + rampPenalty + (dist - half);
        if (score >= best[k]) continue;
        best[k] = score;
        if (inRoad) {
          winRoad[k] = s.road;
          winDx[k] = curDx;
          winDz[k] = curDz;
        }
        const along = s.s0 + tc;
        let d = 300 + (totals[s.road] - along), sign = 1, cross = false;
        let bestJ = Infinity;
        for (const q of junctions[s.road]) {
          const e = Math.abs(q.s - along) - q.clearM;
          if (e < bestJ) { bestJ = e; d = e; sign = q.s >= along ? 1 : -1; cross = q.cross; }
        }
        const dx = curDx * sign, dz = curDz * sign;
        const off = (x - px) * -dz + (z - pz) * dx;       // 교차로를 향해 갈 때 오른쪽이 +
        const effW = half * 2;
        const lanes = effW < 5.0 ? 0 : stableLanes;
        const o = (j * texW + i * 2) * 4;
        put16(out, o, (off + 16) / 32);
        put16(out, o + 2, ((Math.atan2(dz, dx) / (2 * Math.PI)) + 1) % 1);
        put16(out, o + 4, (d + 32) / 512);
        out[o + 6] = Math.min(255, Math.round(half * 10));
        out[o + 7] = FLAG_VALID | regionFlags | (r.oneway ? FLAG_ONEWAY : 0) | (cross ? FLAG_CROSS : 0) | (lanes << 2);
      }
    }
  }
  // 비평행 도로 겹침(복잡 교차로·예각 합류부) 셀은 차선/횡단보도를 지워 깔끔한 아스팔트로 정리합니다.
  for (let j = 0; j < N; j++) {
    const rowOff = j * N;
    for (let i = 0; i < N; i++) {
      if (!overlap[rowOff + i]) continue;
      const o = (j * texW + i * 2) * 4;
      put16(out, o + 4, (-10 + 32) / 512);
      out[o + 7] &= ~FLAG_CROSS;
    }
  }
}

function computeBuildingDistGrid(footprints: Float32Array[]): Float32Array {
  const N = NEAR_GROUND_CELLS, H = NEAR_GROUND_HALF_M, cell = (2 * H) / N, R = NEAR_BLD_DIST_M;
  const dist = new Float32Array(N * N).fill(R);
  const xs: number[] = [];
  for (const f of footprints) {
    const n = f.length >> 1;
    if (n < 3) continue;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      x0 = Math.min(x0, f[2 * i]); x1 = Math.max(x1, f[2 * i]); z0 = Math.min(z0, f[2 * i + 1]); z1 = Math.max(z1, f[2 * i + 1]);
    }
    if (x1 < -H - R || x0 > H + R || z1 < -H - R || z0 > H + R) continue;
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      const ax = f[2 * i], az = f[2 * i + 1], ex = f[2 * k] - ax, ez = f[2 * k + 1] - az;
      const l2 = Math.max(1e-6, ex * ex + ez * ez);
      const c0 = Math.max(0, Math.floor((Math.min(ax, ax + ex) - R + H) / cell)), c1 = Math.min(N - 1, Math.ceil((Math.max(ax, ax + ex) + R + H) / cell));
      const r0 = Math.max(0, Math.floor((Math.min(az, az + ez) - R + H) / cell)), r1 = Math.min(N - 1, Math.ceil((Math.max(az, az + ez) + R + H) / cell));
      for (let j = r0; j <= r1; j++) {
        const z = (j + 0.5) * cell - H - az;
        for (let q = c0; q <= c1; q++) {
          const x = (q + 0.5) * cell - H - ax;
          const t = Math.min(1, Math.max(0, (x * ex + z * ez) / l2));
          const d = Math.hypot(x - ex * t, z - ez * t);
          if (d < dist[j * N + q]) dist[j * N + q] = d;
        }
      }
    }
    for (let j = Math.max(0, Math.floor((z0 + H) / cell)); j <= Math.min(N - 1, Math.ceil((z1 + H) / cell)); j++) {
      const z = (j + 0.5) * cell - H;
      xs.length = 0;
      for (let i = 0, k = n - 1; i < n; k = i++) {
        const zi = f[2 * i + 1], zk = f[2 * k + 1];
        if ((zi <= z && zk > z) || (zk <= z && zi > z)) xs.push(f[2 * i] + ((z - zi) * (f[2 * k] - f[2 * i])) / (zk - zi));
      }
      xs.sort((a, b) => a - b);
      for (let p = 0; p + 1 < xs.length; p += 2) {
        const a = Math.max(0, Math.ceil((xs[p] + H) / cell - 0.5)), b = Math.min(N - 1, Math.floor((xs[p + 1] + H) / cell - 0.5));
        for (let i = a; i <= b; i++) dist[j * N + i] = 0;
      }
    }
  }
  return dist;
}

/** 건물 바닥 윤곽까지의 거리(0 = 닿음, 1 = NEAR_BLD_DIST_M 이상). 안쪽은 0. 거리 배열(m)을 함께 반환합니다. */
export function rasterBuildingDistance(out: Uint8Array, texW: number, rowOff: number, footprints: Float32Array[]): Float32Array {
  const N = NEAR_GROUND_CELLS, R = NEAR_BLD_DIST_M;
  const dist = computeBuildingDistGrid(footprints);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const o = ((rowOff + j) * texW + i) * 4;
      out[o] = Math.round((dist[j * N + i] / R) * 255);
      out[o + 3] = 255;
    }
  }
  return dist;
}

/** 보행자 광장 폴리곤 SDF(+ 안쪽, - 바깥쪽, ±NEAR_PLAZA_SDF_HALF_M)를 건물 거리 행의 G 채널에 기록합니다. */
export function rasterPlazaSdf(out: Uint8Array, texW: number, rowOff: number, plazas: Float32Array[]): void {
  if (plazas.length === 0) return;
  const N = NEAR_GROUND_CELLS, H = NEAR_GROUND_HALF_M, cell = (2 * H) / N, R = NEAR_PLAZA_SDF_HALF_M;
  const sdf = new Float32Array(N * N).fill(-R);
  const xs: number[] = [];
  for (const f of plazas) {
    const n = f.length >> 1;
    if (n < 3) continue;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const px = f[2 * i], pz = f[2 * i + 1];
      if (px < x0) x0 = px; if (px > x1) x1 = px;
      if (pz < z0) z0 = pz; if (pz > z1) z1 = pz;
    }
    if (x1 < -H - R || x0 > H + R || z1 < -H - R || z0 > H + R) continue;
    const bc0 = Math.max(0, Math.floor((x0 - R + H) / cell));
    const bc1 = Math.min(N - 1, Math.ceil((x1 + R + H) / cell));
    const br0 = Math.max(0, Math.floor((z0 - R + H) / cell));
    const br1 = Math.min(N - 1, Math.ceil((z1 + R + H) / cell));
    const bw = bc1 - bc0 + 1, bh = br1 - br0 + 1;
    if (bw <= 0 || bh <= 0) continue;
    const localDist = new Float32Array(bw * bh).fill(R);
    const localIn = new Uint8Array(bw * bh);
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      const ax = f[2 * i], az = f[2 * i + 1], ex = f[2 * k] - ax, ez = f[2 * k + 1] - az;
      const l2 = Math.max(1e-6, ex * ex + ez * ez);
      const c0 = Math.max(bc0, Math.floor((Math.min(ax, ax + ex) - R + H) / cell));
      const c1 = Math.min(bc1, Math.ceil((Math.max(ax, ax + ex) + R + H) / cell));
      const r0 = Math.max(br0, Math.floor((Math.min(az, az + ez) - R + H) / cell));
      const r1 = Math.min(br1, Math.ceil((Math.max(az, az + ez) + R + H) / cell));
      for (let j = r0; j <= r1; j++) {
        const z = (j + 0.5) * cell - H - az;
        const rowBase = (j - br0) * bw;
        for (let q = c0; q <= c1; q++) {
          const x = (q + 0.5) * cell - H - ax;
          const t = Math.min(1, Math.max(0, (x * ex + z * ez) / l2));
          const d = Math.hypot(x - ex * t, z - ez * t);
          const idx = rowBase + (q - bc0);
          if (d < localDist[idx]) localDist[idx] = d;
        }
      }
    }
    for (let j = Math.max(br0, Math.floor((z0 + H) / cell)); j <= Math.min(br1, Math.ceil((z1 + H) / cell)); j++) {
      const z = (j + 0.5) * cell - H;
      xs.length = 0;
      for (let i = 0, k = n - 1; i < n; k = i++) {
        const zi = f[2 * i + 1], zk = f[2 * k + 1];
        if ((zi <= z && zk > z) || (zk <= z && zi > z)) xs.push(f[2 * i] + ((z - zi) * (f[2 * k] - f[2 * i])) / (zk - zi));
      }
      xs.sort((a, b) => a - b);
      const rowBase = (j - br0) * bw;
      for (let p = 0; p + 1 < xs.length; p += 2) {
        const a = Math.max(bc0, Math.ceil((xs[p] + H) / cell - 0.5));
        const b = Math.min(bc1, Math.floor((xs[p + 1] + H) / cell - 0.5));
        for (let q = a; q <= b; q++) localIn[rowBase + (q - bc0)] = 1;
      }
    }
    for (let j = br0; j <= br1; j++) {
      const rowBase = (j - br0) * bw;
      const outRow = j * N;
      for (let q = bc0; q <= bc1; q++) {
        const idx = rowBase + (q - bc0);
        const sVal = localIn[idx] ? localDist[idx] : -localDist[idx];
        if (sVal > sdf[outRow + q]) sdf[outRow + q] = sVal;
      }
    }
  }
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const v = sdf[j * N + i];
      if (v <= -R + 1e-3) continue;
      const o = ((rowOff + j) * texW + i) * 4;
      out[o + 1] = Math.max(1, Math.min(255, Math.round(((v / R) * 0.5 + 0.5) * 255)));
    }
  }
}

/** 독립 보행로·산책로 SDF(+ 안쪽, - 바깥쪽, ±NEAR_FOOTWAY_SDF_HALF_M)를 건물 거리 행의 B 채널에 기록합니다. */
export function rasterFootwaySdf(out: Uint8Array, texW: number, rowOff: number, footways: FootwayLine[]): void {
  if (footways.length === 0) return;
  const N = NEAR_GROUND_CELLS, H = NEAR_GROUND_HALF_M, cell = (2 * H) / N, R = NEAR_FOOTWAY_SDF_HALF_M;
  const sdf = new Float32Array(N * N).fill(-R);
  for (const fw of footways) {
    const pts = fw.pts;
    const hw = fw.halfW;
    const pad = hw + R;
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1].x, az = pts[i - 1].z;
      const ex = pts[i].x - ax, ez = pts[i].z - az;
      const l2 = ex * ex + ez * ez;
      if (l2 < 0.04) continue;
      const c0 = Math.max(0, Math.floor((Math.min(ax, pts[i].x) - pad + H) / cell));
      const c1 = Math.min(N - 1, Math.ceil((Math.max(ax, pts[i].x) + pad + H) / cell));
      const r0 = Math.max(0, Math.floor((Math.min(az, pts[i].z) - pad + H) / cell));
      const r1 = Math.min(N - 1, Math.ceil((Math.max(az, pts[i].z) + pad + H) / cell));
      for (let j = r0; j <= r1; j++) {
        const z = (j + 0.5) * cell - H - az;
        const outRow = j * N;
        for (let q = c0; q <= c1; q++) {
          const x = (q + 0.5) * cell - H - ax;
          const t = Math.min(1, Math.max(0, (x * ex + z * ez) / l2));
          const sVal = hw - Math.hypot(x - ex * t, z - ez * t);
          if (sVal > sdf[outRow + q]) sdf[outRow + q] = sVal;
        }
      }
    }
  }
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const v = sdf[j * N + i];
      if (v <= -R + 1e-3) continue;
      const o = ((rowOff + j) * texW + i) * 4;
      out[o + 2] = Math.max(1, Math.min(255, Math.round(((v / R) * 0.5 + 0.5) * 255)));
    }
  }
}

interface NearTransportData {
  roads: RoadLine[];
  footways: FootwayLine[];
  plazas: Float32Array[];
}

/** 줌 14(실패·부재 시 줌 13)의 도로 중심선 + 보행로 + 광장 폴리곤을 한 번의 디코드로 추출합니다. */
async function loadNearTransportFromZoom(
  lat: number, lon: number, zoom: number, signal?: AbortSignal,
): Promise<NearTransportData> {
  const reach = NEAR_GROUND_HALF_M + 60;
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const rawRoads: RoadLine[] = [];
  const footways: FootwayLine[] = [];
  const plazas: Float32Array[] = [];
  const wanted = new Set(['transportation', 'landuse']);
  for (const tc of tileListForRadius(lat, lon, reach, zoom)) {
    const raw = await fetchMvtTileRaw(tc, { signal }).catch(() => null);
    if (signal?.aborted || !raw) continue;
    const layers = decodeMvtTile(raw, wanted);
    const layer = layers.transportation;
    if (layer) {
      const ext = layer.extent || 4096;
      for (const f of layer.features) {
        const cls = String(f.props.class ?? '').toLowerCase();
        const brunnel = String(f.props.brunnel ?? '');
        if (brunnel === 'tunnel') continue;
        // 보행자 광장 폴리곤 (OpenMapTiles transportation Polygon: pedestrian / path / footway)
        if (f.type === 3 && (cls === 'pedestrian' || cls === 'footway' || cls === 'path')) {
          for (const ring of extractOuterRings(f.rings)) {
            if (ring.length < 3) continue;
            const poly = new Float32Array(ring.length * 2);
            let inReach = false;
            ring.forEach((p, i) => {
              const c = tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, ext);
              const px = (c.lon - lon) * mLon;
              const pz = -(c.lat - lat) * mLat;
              poly[2 * i] = px;
              poly[2 * i + 1] = pz;
              if (Math.abs(px) < reach && Math.abs(pz) < reach) inReach = true;
            });
            if (inReach) plazas.push(poly);
          }
          continue;
        }
        if (f.type !== 2) continue;
        const rawW = ROAD_WIDTH_M[cls];
        if (!rawW) {
          // 독립 보행로·보행자 전용도로·계단·산책로
          const fwHalf = FOOTWAY_HALF_W[cls];
          if (!fwHalf || brunnel === 'bridge') continue;
          for (const line of f.rings) {
            for (const piece of clipToTile(line, ext)) {
              const pts = piece.map((p) => {
                const c = tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, ext);
                return { x: (c.lon - lon) * mLon, z: -(c.lat - lat) * mLat };
              });
              if (pts.length < 2 || !pts.some((p, i) => i > 0 && Math.min(Math.abs(p.x), Math.abs(pts[i - 1].x)) < reach && Math.min(Math.abs(p.z), Math.abs(pts[i - 1].z)) < reach)) continue;
              footways.push({ pts, halfW: fwHalf });
            }
          }
          continue;
        }
        const isRamp = f.props.ramp === 1 || f.props.ramp === '1' || f.props.ramp === true;
        const w = isRamp ? Math.min(rawW, cls === 'motorway' ? 8.5 : cls === 'trunk' ? 8 : 7.5) : rawW;
        const rawLayer = Number(f.props.layer);
        const isElevated = brunnel === 'bridge' || (Number.isFinite(rawLayer) && rawLayer >= 1);
        // 3D 상판(bridgeDecks.ts)으로 올라가는 고가·교량은 지면 차선에 겹쳐 쓰지 않습니다.
        if (isElevated && (isRamp ? w >= 5 : w >= 10)) continue;
        const oneway = isRamp || Math.abs(Number(f.props.oneway ?? 0)) === 1;
        for (const line of f.rings) {
          for (const piece of clipToTile(line, ext)) {
            const pts = piece.map((p) => {
              const c = tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, ext);
              return { x: (c.lon - lon) * mLon, z: -(c.lat - lat) * mLat };
            });
            if (pts.length < 2 || !pts.some((p, i) => i > 0 && Math.min(Math.abs(p.x), Math.abs(pts[i - 1].x)) < reach && Math.min(Math.abs(p.z), Math.abs(pts[i - 1].z)) < reach)) continue;
            rawRoads.push({ pts, widthM: w, oneway, bridge: brunnel === 'bridge', ramp: isRamp, cls });
          }
        }
      }
    }
    const lu = layers.landuse;
    if (lu) {
      const ext = lu.extent || 4096;
      for (const f of lu.features) {
        if (f.type !== 3) continue;
        const cls = String(f.props.class ?? '').toLowerCase();
        if (cls !== 'plaza' && cls !== 'square' && cls !== 'pedestrian') continue;
        for (const ring of extractOuterRings(f.rings)) {
          if (ring.length < 3) continue;
          const poly = new Float32Array(ring.length * 2);
          let inReach = false;
          ring.forEach((p, i) => {
            const c = tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, ext);
            const px = (c.lon - lon) * mLon;
            const pz = -(c.lat - lat) * mLat;
            poly[2 * i] = px;
            poly[2 * i + 1] = pz;
            if (Math.abs(px) < reach && Math.abs(pz) < reach) inReach = true;
          });
          if (inReach) plazas.push(poly);
        }
      }
    }
  }
  const tolM = zoom >= 14 ? 0.65 : 0.95;
  const roads = rawRoads.length === 0 ? [] : stitchRoadLines(rawRoads).map((r) => ({
    ...r,
    pts: smoothPolyline(simplifyPolyline(r.pts, tolM), 2),
  }));
  return { roads, footways, plazas };
}

/** RDN1 글로벌 3D 도로망에서 지상 도로(bakedDeck·tunnel 제외)를 직접 추출해 MVT와의 불일치를 제거합니다. */
async function loadNearRdnRoads(lat: number, lon: number, signal?: AbortSignal): Promise<RoadLine[]> {
  const reach = NEAR_GROUND_HALF_M + 60;
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const rawRoads: RoadLine[] = [];
  const tiles = tileListForRadius(lat, lon, reach, 13);
  const fetched = await Promise.all(tiles.map((tc) => fetchCustomRoadsTile(tc.z, tc.x, tc.y).catch(() => null)));
  if (signal?.aborted) return [];
  for (const raw of fetched) {
    if (!raw) continue;
    const rdn = decodeRdn1Tile(raw);
    if (!rdn) continue;
    for (const e of rdn.edges) {
      if (e.tunnel || e.bakedDeck || e.pts.length < 2) continue;
      const pts = e.pts.map((pt) => ({ x: (pt[1] - lon) * mLon, z: -(pt[0] - lat) * mLat }));
      if (!pts.some((p, i) => i > 0 && Math.min(Math.abs(p.x), Math.abs(pts[i - 1].x)) < reach && Math.min(Math.abs(p.z), Math.abs(pts[i - 1].z)) < reach)) continue;
      rawRoads.push({
        pts,
        widthM: e.widthM,
        oneway: e.oneway !== 0 || e.ramp,
        bridge: e.bridge,
        ramp: e.ramp,
        cls: e.cls,
      });
    }
  }
  if (rawRoads.length === 0) return [];
  return stitchRoadLines(rawRoads).map((r) => ({
    ...r,
    pts: smoothPolyline(simplifyPolyline(r.pts, 0.5), 2),
  }));
}

async function loadNearTransport(lat: number, lon: number, signal?: AbortSignal): Promise<NearTransportData> {
  const [rdnRoads, mvtZ14] = await Promise.all([
    loadNearRdnRoads(lat, lon, signal),
    loadNearTransportFromZoom(lat, lon, 14, signal),
  ]);
  const base = (mvtZ14.roads.length > 0 || mvtZ14.plazas.length > 0 || mvtZ14.footways.length > 0 || signal?.aborted)
    ? mvtZ14
    : await loadNearTransportFromZoom(lat, lon, 13, signal);
  return rdnRoads.length > 0 ? { ...base, roads: rdnRoads } : base;
}

/** 땅에 닿아 서 있는 건물 바닥 윤곽(줌 14, 3D 건물과 같은 자료). 부품만 그리는 겉 윤곽(hide_3d)과 떠 있는 부분은 뺍니다. */
async function loadFootprints(lat: number, lon: number, signal?: AbortSignal): Promise<{ all: Float32Array[]; major: Float32Array[] }> {
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const all: Float32Array[] = [];
  const major: Float32Array[] = [];
  for (const tc of tileListForRadius(lat, lon, NEAR_GROUND_HALF_M + NEAR_BLD_DIST_M, 14)) {
    const raw = await fetchMvtTileRaw(tc, { signal }).catch(() => null);
    if (signal?.aborted || !raw) continue;
    const layer = decodeMvtTile(raw, new Set(['building'])).building;
    if (!layer) continue;
    for (const f of layer.features) {
      if (f.type !== 3 || f.props.hide_3d === true || f.props.hide_3d === 1 || f.props.hide_3d === 'true') continue;
      if (Number(f.props.render_min_height ?? 0) > 1.5) continue;
      const h = Number(f.props.render_height ?? 9);
      for (const ring of extractOuterRings(f.rings)) {
        const n = ring.length;
        const r = new Float32Array(n * 2);
        ring.forEach((p, i) => {
          const c = tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, layer.extent || 4096);
          r[2 * i] = (c.lon - lon) * mLon;
          r[2 * i + 1] = -(c.lat - lat) * mLat;
        });
        all.push(r);
        // 지하철 출입구 캐노피·버스정류장·키오스크 같은 소형 저층 구조물은 간선도로 폭 축소 대상에서 제외(접촉 AO는 유지)
        let area2 = 0, perim = 0;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          const ax = r[2 * i], az = r[2 * i + 1], bx = r[2 * j], bz = r[2 * j + 1];
          area2 += ax * bz - bx * az;
          perim += Math.hypot(bx - ax, bz - az);
        }
        const areaM2 = Math.abs(area2) * 0.5;
        const isSmallStreetStruct = h <= 7.5 && (areaM2 < 120 || (4 * areaM2) / Math.max(1, perim) < 5.2);
        if (!isSmallStreetStruct) major.push(r);
      }
    }
  }
  return { all, major };
}

/** 포장 텍스처 아래에 붙일 바이트(RGBA, 폭 PAVE_SIZE × NEAR_GROUND_ROWS). 못 받은 타일 자리는 비워 둡니다(선 없음 · 그늘 없음). */
export async function buildNearGround(
  lat: number, lon: number, signal?: AbortSignal,
): Promise<Uint8Array> {
  const out = new Uint8Array(PAVE_SIZE * NEAR_GROUND_ROWS * 4);
  const [transport, footprints] = await Promise.all([loadNearTransport(lat, lon, signal), loadFootprints(lat, lon, signal)]);
  const region = (isLeftDrive(lat, lon) ? FLAG_LEFT_DRIVE : 0) | (isYellowCentre(lat, lon) ? FLAG_YELLOW : 0);
  const bldDist = rasterBuildingDistance(out, PAVE_SIZE, NEAR_GROUND_CELLS, footprints.all);
  const roadBldDist = footprints.major.length === footprints.all.length ? bldDist : computeBuildingDistGrid(footprints.major);
  rasterPlazaSdf(out, PAVE_SIZE, NEAR_GROUND_CELLS, transport.plazas);
  rasterFootwaySdf(out, PAVE_SIZE, NEAR_GROUND_CELLS, transport.footways);
  rasterRoadMarks(out, PAVE_SIZE, transport.roads, region, roadBldDist);
  return out;
}
