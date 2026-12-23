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

export const NEAR_GROUND_HALF_M = 400;
export const NEAR_GROUND_CELLS = 512;
/** 건물 거리 한 칸이 담는 최대 거리(m). */
export const NEAR_BLD_DIST_M = 12;
/** 포장 텍스처 아래에 붙는 행 수: 차선(칸당 2 텍셀) + 건물 거리. */
export const NEAR_GROUND_ROWS = NEAR_GROUND_CELLS * 2;

const FLAG_ONEWAY = 1;
const FLAG_CROSS = 2;
const FLAG_LEFT_DRIVE = 32;
const FLAG_YELLOW = 64;
const FLAG_VALID = 128;

export interface RoadLine {
  pts: { x: number; z: number }[];
  widthM: number;
  oneway: boolean;
  bridge: boolean;
}

interface Seg { ax: number; az: number; dx: number; dz: number; len: number; s0: number; road: number }
interface Junction { s: number; clearM: number; cross: boolean }

/** 좌측통행 나라의 대략 범위 [남, 북, 서, 동]. */
const LEFT_DRIVE_BOXES: [number, number, number, number][] = [
  [30.9, 45.6, 129.4, 146], [24, 30.9, 122.9, 131.5],           // 일본
  [49.9, 60.9, -10.7, 1.8],                                     // 영국 · 아일랜드
  [-47.5, -10, 112, 179],                                       // 호주 · 뉴질랜드
  [5.5, 20.4, 97.3, 105.6], [-11, 7.4, 95, 119.3],              // 태국 · 말레이시아 · 싱가포르 · 인도네시아
  [6, 35.5, 68, 92.7],                                          // 인도 · 스리랑카 · 방글라데시
  [-35, -17, 11.7, 40.9], [22.1, 22.6, 113.8, 114.5],           // 남아프리카 · 홍콩
];

export function isLeftDrive(lat: number, lon: number): boolean {
  return LEFT_DRIVE_BOXES.some(([s, n, w, e]) => lat >= s && lat <= n && lon >= w && lon <= e);
}

/** 중앙선이 노란 나라(남북아메리카 · 한국 · 중국 · 대만). 그 밖은 흰 선. */
export function isYellowCentre(lat: number, lon: number): boolean {
  if (lon < -30) return true;
  return lat > 18 && lat < 54 && lon > 73.5 && lon < 135 && !isLeftDrive(lat, lon);
}

/** 도로 폭(m) → 차로 수(두 방향 합). 0 이면 선 없음. */
export function laneCountFor(widthM: number): number {
  if (widthM >= 20) return 6;
  if (widthM >= 12) return 4;
  if (widthM >= 10) return 2;
  return 0;
}

const angleGap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

function buildSegs(roads: RoadLine[]): Seg[] {
  const segs: Seg[] = [];
  roads.forEach((r, road) => {
    let s = 0;
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1], b = r.pts[i];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 0.3) continue;
      segs.push({ ax: a.x, az: a.z, dx: (b.x - a.x) / len, dz: (b.z - a.z) / len, len, s0: s, road });
      s += len;
    }
  });
  return segs;
}

/** 교차점: 폭 7 m 이상 도로가 세 방향 이상으로 만나는 자리. 도로마다 (따라간 거리, 비울 길이, 횡단보도) 목록. */
export function findJunctions(roads: RoadLine[], segs: Seg[]): Junction[][] {
  const out: Junction[][] = roads.map(() => []);
  const main = segs.filter((s) => roads[s.road].widthM >= 7);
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
    if (r.widthM < 7) continue;
    cand.push(r.pts[0], r.pts[r.pts.length - 1]);
  }
  for (const list of grid.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = main[list[i]], b = main[list[j]];
        if (a.road === b.road || roads[a.road].bridge || roads[b.road].bridge) continue;
        const det = a.dx * b.dz - a.dz * b.dx;
        if (Math.abs(det) < 0.2) continue;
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
        const same = arms.find((q) => angleGap(q.deg, d) < 24);
        if (same) same.w = Math.max(same.w, w); else arms.push({ deg: d, w });
      };
      if (s.len - t > TOL) add(deg);
      if (t > TOL) add(deg + 180);
      hits.push({ road: s.road, s: s.s0 + t, deg });
    }
    if (arms.length < 3) continue;
    for (const h of hits) {
      const own = roads[h.road].widthM;
      let other = 0;
      for (const a of arms) if (angleGap(a.deg, h.deg) > 28 && angleGap(a.deg, h.deg + 180) > 28) other = Math.max(other, a.w);
      if (other === 0) continue;
      const list = out[h.road];
      if (list.some((q) => Math.abs(q.s - h.s) < 6)) continue;
      list.push({ s: h.s, clearM: other * 0.5 + 1.2, cross: Math.max(own, other) >= 10 });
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
export function rasterRoadMarks(out: Uint8Array, texW: number, roads: RoadLine[], regionFlags: number): void {
  const segs = buildSegs(roads);
  const junctions = findJunctions(roads, segs);
  const N = NEAR_GROUND_CELLS, H = NEAR_GROUND_HALF_M, cell = (2 * H) / N;
  const best = new Float32Array(N * N).fill(1);
  const totals = roads.map(() => 0);
  for (const s of segs) totals[s.road] = Math.max(totals[s.road], s.s0 + s.len);
  for (const s of segs) {
    const r = roads[s.road];
    const half = r.widthM * 0.5;
    const pad = half + cell;
    const bx = s.ax + s.dx * s.len, bz = s.az + s.dz * s.len;
    const c0 = Math.max(0, Math.floor((Math.min(s.ax, bx) - pad + H) / cell)), c1 = Math.min(N - 1, Math.ceil((Math.max(s.ax, bx) + pad + H) / cell));
    const r0 = Math.max(0, Math.floor((Math.min(s.az, bz) - pad + H) / cell)), r1 = Math.min(N - 1, Math.ceil((Math.max(s.az, bz) + pad + H) / cell));
    for (let j = r0; j <= r1; j++) {
      const z = (j + 0.5) * cell - H;
      for (let i = c0; i <= c1; i++) {
        const x = (i + 0.5) * cell - H;
        const t = (x - s.ax) * s.dx + (z - s.az) * s.dz;
        const tc = Math.min(s.len, Math.max(0, t));
        const dist = Math.hypot(s.ax + s.dx * tc - x, s.az + s.dz * tc - z);
        const score = dist - half;                       // 도로 안쪽으로 깊을수록 작음
        const k = j * N + i;
        if (score > cell || score >= best[k]) continue;
        best[k] = score;
        const along = s.s0 + t;
        let d = 300 + (totals[s.road] - along), sign = 1, cross = false;
        let bestJ = Infinity;
        for (const q of junctions[s.road]) {
          const e = Math.abs(q.s - along) - q.clearM;
          if (e < bestJ) { bestJ = e; d = e; sign = q.s >= along ? 1 : -1; cross = q.cross; }
        }
        const dx = s.dx * sign, dz = s.dz * sign;
        const off = (x - s.ax) * -dz + (z - s.az) * dx;  // 교차로를 향해 갈 때 오른쪽이 +
        const o = (j * texW + i * 2) * 4;
        put16(out, o, (off + 16) / 32);
        put16(out, o + 2, ((Math.atan2(dz, dx) / (2 * Math.PI)) + 1) % 1);
        put16(out, o + 4, (d + 32) / 512);
        out[o + 6] = Math.round(half * 10);
        out[o + 7] = FLAG_VALID | regionFlags | (r.oneway ? FLAG_ONEWAY : 0) | (cross ? FLAG_CROSS : 0) | (laneCountFor(r.widthM) << 2);
      }
    }
  }
}

/** 건물 바닥 윤곽까지의 거리(0 = 닿음, 1 = NEAR_BLD_DIST_M 이상). 안쪽은 0. */
export function rasterBuildingDistance(out: Uint8Array, texW: number, rowOff: number, footprints: Float32Array[]): void {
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
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) out[((rowOff + j) * texW + i) * 4] = Math.round((dist[j * N + i] / R) * 255);
}

/** 포장 지도와 같은 타일(줌 13)의 도로 중심선 — 관측자 기준 동(x) · 남(z) m. */
async function loadRoadLines(lat: number, lon: number, signal?: AbortSignal): Promise<RoadLine[]> {
  const reach = NEAR_GROUND_HALF_M + 60;
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const roads: RoadLine[] = [];
  for (const tc of tileListForRadius(lat, lon, reach, 13)) {
    const raw = await fetchMvtTileRaw(tc, { signal }).catch(() => null);
    if (signal?.aborted || !raw) continue;
    const layer = decodeMvtTile(raw, new Set(['transportation'])).transportation;
    if (!layer) continue;
    for (const f of layer.features) {
      if (f.type !== 2) continue;
      const w = ROAD_WIDTH_M[String(f.props.class ?? '').toLowerCase()];
      const brunnel = String(f.props.brunnel ?? '');
      if (!w || brunnel === 'tunnel') continue;
      for (const line of f.rings) {
        const pts = line.map((p) => {
          const c = tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, layer.extent || 4096);
          return { x: (c.lon - lon) * mLon, z: -(c.lat - lat) * mLat };
        });
        if (pts.length < 2 || !pts.some((p, i) => i > 0 && Math.min(Math.abs(p.x), Math.abs(pts[i - 1].x)) < reach && Math.min(Math.abs(p.z), Math.abs(pts[i - 1].z)) < reach)) continue;
        roads.push({ pts, widthM: w, oneway: Math.abs(Number(f.props.oneway ?? 0)) === 1, bridge: brunnel === 'bridge' });
      }
    }
  }
  return roads;
}

/** 땅에 닿아 서 있는 건물 바닥 윤곽(줌 14, 3D 건물과 같은 자료). 부품만 그리는 겉 윤곽(hide_3d)과 떠 있는 부분은 뺍니다. */
async function loadFootprints(lat: number, lon: number, signal?: AbortSignal): Promise<Float32Array[]> {
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const out: Float32Array[] = [];
  for (const tc of tileListForRadius(lat, lon, NEAR_GROUND_HALF_M + NEAR_BLD_DIST_M, 14)) {
    const raw = await fetchMvtTileRaw(tc, { signal }).catch(() => null);
    if (signal?.aborted || !raw) continue;
    const layer = decodeMvtTile(raw, new Set(['building'])).building;
    if (!layer) continue;
    for (const f of layer.features) {
      if (f.type !== 3 || f.props.hide_3d === true || f.props.hide_3d === 1 || f.props.hide_3d === 'true') continue;
      if (Number(f.props.render_min_height ?? 0) > 1.5) continue;
      for (const ring of extractOuterRings(f.rings)) {
        const r = new Float32Array(ring.length * 2);
        ring.forEach((p, i) => {
          const c = tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, layer.extent || 4096);
          r[2 * i] = (c.lon - lon) * mLon;
          r[2 * i + 1] = -(c.lat - lat) * mLat;
        });
        out.push(r);
      }
    }
  }
  return out;
}

/** 포장 텍스처 아래에 붙일 바이트(RGBA, 폭 PAVE_SIZE × NEAR_GROUND_ROWS). 못 받은 타일 자리는 비워 둡니다(선 없음 · 그늘 없음). */
export async function buildNearGround(
  lat: number, lon: number, signal?: AbortSignal,
): Promise<Uint8Array> {
  const out = new Uint8Array(PAVE_SIZE * NEAR_GROUND_ROWS * 4);
  const [roads, footprints] = await Promise.all([loadRoadLines(lat, lon, signal), loadFootprints(lat, lon, signal)]);
  const region = (isLeftDrive(lat, lon) ? FLAG_LEFT_DRIVE : 0) | (isYellowCentre(lat, lon) ? FLAG_YELLOW : 0);
  rasterRoadMarks(out, PAVE_SIZE, roads, region);
  rasterBuildingDistance(out, PAVE_SIZE, NEAR_GROUND_CELLS, footprints);
  return out;
}
