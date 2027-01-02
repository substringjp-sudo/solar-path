/**
 * viewCells.ts — 보이는 쪽만 그리기: 큰 메시를 땅 칸 순서로 늘어놓고, 그리기 직전의 카메라에 걸치는 구간만 고릅니다.
 *
 * 메시는 GPU 에 통째로 있고 고르기만 하므로 카메라가 아무리 빨리 돌아도 늦지 않습니다. 셰이더가 정점의 방위를
 * 바꾸지 않으므로(거리만 로그로 접음) 수평 방위로만 거릅니다. 높이 · 고도는 보지 않습니다. 두 엔진이 함께 씁니다.
 */

/** 칸마다 [start, start + count) 구간과 땅 위 범위(동 x, 남 z — 메시 좌표). */
export interface ViewCells {
  n: number;
  start: Uint32Array;
  count: Uint32Array;
  /** 칸마다 minX, minZ, maxX, maxZ */
  box: Float32Array;
}

/** 건물 색인(`BuildingPickIndex`)에서 쓰는 몫: 지반 중심과 반경 */
interface BuildingRadii { count: number; cx: Float32Array; cz: Float32Array; rad: Float32Array }

/** 보이는 방위 쐐기의 왼쪽 · 오른쪽 경계면 법선(안쪽을 향함): [lx, lz, rx, rz]. null = 사방이 다 보임. */
export type ViewWedge = readonly [number, number, number, number] | null;

const CELL_M = 250;
/** 이 밖(먼 랜드마크)은 큰 칸 */
const FINE_M = 5000;
const COARSE_M = 4000;
/** 셰이더가 넓히는 폭 · 처마 여유(m) */
const PAD_M = 25;
/** 경계 여유(°) */
const MARGIN_DEG = 1.5;
/** 이어 그려도 되는 틈(정점 · 색인 수) */
const JOIN_GAP = 1500;
/** 칸 하나의 최소 정점 수(흩어진 먼 건물이 칸을 끝없이 늘리지 않게) */
const MIN_VERTS = 300;

const spread = (v: number): number => {
  let x = v & 0xff;
  x = (x | (x << 4)) & 0x0f0f; x = (x | (x << 2)) & 0x3333; x = (x | (x << 1)) & 0x5555;
  return x;
};

/** 칸 번호(0 ~ 131071). 이웃 칸이 이어지게 Z 순서. */
export function cellKeyOf(x: number, z: number): number {
  const fine = Math.abs(x) < FINE_M && Math.abs(z) < FINE_M, m = fine ? CELL_M : COARSE_M;
  const i = Math.max(0, Math.min(255, Math.floor(x / m) + 128)), j = Math.max(0, Math.min(255, Math.floor(z / m) + 128));
  return (fine ? 0 : 65536) + (spread(i) | (spread(j) << 1));
}

/**
 * 카메라의 네 모서리 방향(동 x, 위 y, 남 z)과 화면에 천정 · 천저가 들어오는지로 쐐기를 만듭니다.
 * 시야 뿔은 볼록하므로 방위의 양 끝은 모서리에 있습니다.
 */
function wedgeFromCorners(corners: ArrayLike<number>, centerX: number, centerZ: number, seesVertical: boolean): ViewWedge {
  if (seesVertical || Math.hypot(centerX, centerZ) < 1e-6) return null;
  const mid = Math.atan2(centerX, -centerZ);
  let lo = 0, hi = 0;
  for (let k = 0; k < 4; k++) {
    let d = Math.atan2(corners[k * 3], -corners[k * 3 + 2]) - mid;
    d -= Math.PI * 2 * Math.round(d / (Math.PI * 2));
    lo = Math.min(lo, d); hi = Math.max(hi, d);
  }
  const m = (MARGIN_DEG * Math.PI) / 180;
  lo -= m; hi += m;
  if (!(hi - lo < Math.PI * 0.95)) return null;
  const a = mid + lo, b = mid + hi;   // 방위: 북(−z)에서 시계방향
  return [Math.cos(a), Math.sin(a), -Math.cos(b), -Math.sin(b)];
}

/** 카메라 축(오른쪽 · 위 · 앞)과 화면 네 변의 기울기(왼 · 오 · 아래 · 위)로 쐐기를 만듭니다. */
export function viewWedge(right: ArrayLike<number>, up: ArrayLike<number>, fwd: ArrayLike<number>, x0: number, x1: number, y0: number, y1: number): ViewWedge {
  const c: number[] = [];
  for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) for (let e = 0; e < 3; e++) c.push(fwd[e] + right[e] * x + up[e] * y);
  // 천정(+y) · 천저(−y)의 화면 자리: 앞쪽이면 (right.y, up.y) / fwd.y
  let vertical = Math.abs(fwd[1]) > 0.9999;
  if (Math.abs(fwd[1]) > 1e-6) {
    const px = right[1] / fwd[1], py = up[1] / fwd[1];
    vertical ||= px >= x0 && px <= x1 && py >= y0 && py <= y1;
  }
  return wedgeFromCorners(c, fwd[0], fwd[2], vertical);
}

/** 이 거리(m) 안쪽 고리부터 차례로 그려 뒤에 가린 화소가 일찍 버려지게 합니다. 고리 안은 메모리 차례대로 이어 그립니다. */
const RING_M = [400, 1500];
let ring = new Int8Array(0);

/** 보이는 구간을 out 에 [start, count, …] 로 이어 붙입니다. off = 메시 좌표에서 눈의 자리, base = 구간에 더할 값. */
export function pushVisibleCells(cells: ViewCells, w: ViewWedge, offX: number, offZ: number, base: number, out: number[]): void {
  const { n, start, count, box } = cells;
  if (ring.length < n) ring = new Int8Array(n);
  let used = 0;
  for (let c = 0; c < n; c++) {
    const x0 = box[c * 4] - offX - PAD_M, z0 = box[c * 4 + 1] - offZ - PAD_M, x1 = box[c * 4 + 2] - offX + PAD_M, z1 = box[c * 4 + 3] - offZ + PAD_M;
    ring[c] = -1;
    if (w && ((w[0] > 0 ? x1 : x0) * w[0] + (w[1] > 0 ? z1 : z0) * w[1] < 0 || (w[2] > 0 ? x1 : x0) * w[2] + (w[3] > 0 ? z1 : z0) * w[3] < 0)) continue;
    const dx = Math.max(x0, 0, -x1), dz = Math.max(z0, 0, -z1), d2 = dx * dx + dz * dz;
    let k = 0;
    while (k < RING_M.length && d2 > RING_M[k] * RING_M[k]) k++;
    ring[c] = k; used |= 1 << k;
  }
  for (let k = 0; k <= RING_M.length; k++) {
    if (!(used & (1 << k))) continue;
    // 사이에 낀 안 보이는 칸은 작으면 이어 그림(호출 수를 줄임). 다른 고리의 칸은 두 번 그려지므로 끊음.
    let s = -1, e = 0, gap = 0;
    for (let c = 0; c < n; c++) {
      if (c > 0 && start[c] !== start[c - 1] + count[c - 1]) gap = JOIN_GAP + 1;   // 빼 둔 칸(`splitCells`)은 건너뛰고 끊음
      if (ring[c] === k) {
        if (s < 0 || gap > JOIN_GAP) { if (s >= 0) out.push(base + s, e - s); s = start[c]; }
        e = start[c] + count[c]; gap = 0;
      } else gap += ring[c] < 0 ? count[c] : JOIN_GAP + 1;
    }
    if (s >= 0) out.push(base + s, e - s);
  }
}

/** 삼각형 목록(색인 없음) 건물 메시를 이어진 채로 칸마다 끊습니다. 만들 때 칸 순서로 세워 두었으면(`cellKeyOf`) 칸 하나가 구간 하나가 됩니다. */
export function buildingCells(d: { positions: Float32Array; groundPos: Float32Array; vertexCount: number; pick?: BuildingRadii }): ViewCells {
  const { positions: P, groundPos: G, pick } = d, nV = d.vertexCount - (d.vertexCount % 3);
  const start: number[] = [], box: number[] = [];
  let key = -1, p = 0;
  for (let i = 0; i < nV;) {
    const gx = G[2 * i], gz = G[2 * i + 1];
    let k = i + 3;
    while (k < nV && G[2 * k] === gx && G[2 * k + 1] === gz) k += 3;
    const own = cellKeyOf(gx, gz);
    if (start.length === 0 || (own !== key && i - start[start.length - 1] >= MIN_VERTS)) { key = own; start.push(i); box.push(Infinity, Infinity, -Infinity, -Infinity); }
    let x0 = gx, x1 = gx, z0 = gz, z1 = gz;
    if (pick && p < pick.count && pick.cx[p] === gx && pick.cz[p] === gz) {
      let r = 0;
      for (; p < pick.count && pick.cx[p] === gx && pick.cz[p] === gz; p++) r = Math.max(r, pick.rad[p]);
      x0 -= r; x1 += r; z0 -= r; z1 += r;
    } else {
      for (let v = i; v < k; v++) { const x = P[3 * v], z = P[3 * v + 2]; x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    }
    const o = box.length - 4;
    box[o] = Math.min(box[o], x0); box[o + 1] = Math.min(box[o + 1], z0); box[o + 2] = Math.max(box[o + 2], x1); box[o + 3] = Math.max(box[o + 3], z1);
    i = k;
  }
  return { n: start.length, start: new Uint32Array(start), count: new Uint32Array(start.map((s, c) => (c + 1 < start.length ? start[c + 1] : nV) - s)), box: new Float32Array(box) };
}

/** 눈에서 reachM 안쪽에 걸치는 칸의 번호(near)와 나머지 칸(far). */
export function splitCells(c: ViewCells, eastM: number, southM: number, reachM: number): { near: number[]; far: ViewCells } {
  const near: number[] = [], keep: number[] = [], b = c.box;
  for (let i = 0; i < c.n; i++) {
    const dx = Math.max(b[i * 4] - eastM, 0, eastM - b[i * 4 + 2]), dz = Math.max(b[i * 4 + 1] - southM, 0, southM - b[i * 4 + 3]);
    (dx * dx + dz * dz < reachM * reachM ? near : keep).push(i);
  }
  if (!near.length) return { near, far: c };
  return { near, far: { n: keep.length, start: Uint32Array.from(keep, (i) => c.start[i]), count: Uint32Array.from(keep, (i) => c.count[i]), box: Float32Array.from(keep.flatMap((i) => [...b.subarray(i * 4, i * 4 + 4)])) } };
}

/** 다리 상판 · 물 위 받침을 끊는 정점 수(C++ deck_mesh_bake.h 의 CHUNK 와 같아야 함) */
export const DECK_CHUNK = 3000;
/** 같은 수로 끊은 칸. box = 이미 잰 범위 */
export function evenCells(first: number, vertexCount: number, box: Float32Array): ViewCells {
  const n = box.length / 4;
  return { n, start: Uint32Array.from({ length: n }, (_, c) => first + c * DECK_CHUNK), count: Uint32Array.from({ length: n }, (_, c) => Math.min(DECK_CHUNK, vertexCount - c * DECK_CHUNK)), box };
}

/** 이어진 삼각형 묶음(다리 상판처럼 작은 메시)을 순서 그대로 두고 조각마다 범위를 잽니다. */
export function chunkCells(at: (vertex: number, axis: 0 | 2) => number, first: number, vertexCount: number): ViewCells {
  const chunk = DECK_CHUNK, n = Math.ceil(vertexCount / chunk), box = new Float32Array(n * 4);
  for (let c = 0; c < n; c++) {
    const a = c * chunk, b = Math.min(vertexCount, a + chunk);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let k = a; k < b; k++) {
      const x = at(k, 0), z = at(k, 2);
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    box.set([x0, z0, x1, z1], c * 4);
  }
  return evenCells(first, vertexCount, box);
}

/** 삼각형 색인을 칸 순서로 다시 놓습니다(칸 안의 차례는 그대로). 오래 걸려 조각내 돕니다. */
export function* sortTrianglesByCell(indices: Uint32Array, vertices: Float32Array, stride: number, zAt: number): Generator<void, { indices: Uint32Array; cells: ViewCells }> {
  const nT = Math.floor(indices.length / 3), slot = new Uint32Array(nT), slots = new Map<number, number>(), cnt: number[] = [], box: number[] = [], keys: number[] = [];
  let lastKey = -1, s = 0;
  for (let t = 0; t < nT; t++) {
    const a = indices[t * 3] * stride, b = indices[t * 3 + 1] * stride, c = indices[t * 3 + 2] * stride;
    const ax = vertices[a], az = vertices[a + zAt], bx = vertices[b], bz = vertices[b + zAt], cx = vertices[c], cz = vertices[c + zAt];
    const key = cellKeyOf((ax + bx + cx) / 3, (az + bz + cz) / 3);
    if (key !== lastKey) {
      lastKey = key;
      const hit = slots.get(key);
      if (hit === undefined) { s = keys.length; slots.set(key, s); keys.push(key); cnt.push(0); box.push(Infinity, Infinity, -Infinity, -Infinity); } else s = hit;
    }
    slot[t] = s; cnt[s]++;
    const o = s * 4;
    if (ax < box[o]) box[o] = ax; if (bx < box[o]) box[o] = bx; if (cx < box[o]) box[o] = cx;
    if (az < box[o + 1]) box[o + 1] = az; if (bz < box[o + 1]) box[o + 1] = bz; if (cz < box[o + 1]) box[o + 1] = cz;
    if (ax > box[o + 2]) box[o + 2] = ax; if (bx > box[o + 2]) box[o + 2] = bx; if (cx > box[o + 2]) box[o + 2] = cx;
    if (az > box[o + 3]) box[o + 3] = az; if (bz > box[o + 3]) box[o + 3] = bz; if (cz > box[o + 3]) box[o + 3] = cz;
    if (t % 2000 === 1999) yield;
  }
  const n = keys.length, order = keys.map((_, i) => i).sort((a, b) => keys[a] - keys[b]);
  const cells: ViewCells = { n, start: new Uint32Array(n), count: new Uint32Array(n), box: new Float32Array(n * 4) }, at = new Uint32Array(n);
  let o = 0;
  order.forEach((k, c) => {
    cells.start[c] = o; cells.count[c] = cnt[k] * 3; at[k] = o; o += cnt[k] * 3;
    for (let e = 0; e < 4; e++) cells.box[c * 4 + e] = box[k * 4 + e];
  });
  const out = new Uint32Array(nT * 3);
  for (let t = 0; t < nT; t++) {
    const p = at[slot[t]];
    out[p] = indices[t * 3]; out[p + 1] = indices[t * 3 + 1]; out[p + 2] = indices[t * 3 + 2];
    at[slot[t]] = p + 3;
    if (t % 4000 === 3999) yield;
  }
  return { indices: out, cells };
}

/** 눈을 가운데 둔 동심원 격자의 방위 조각 수 */
const SECTORS = 32;

/** 고리 → 살 차례인 동심원 격자 색인을 조각 → 고리 → 살 차례로 다시 놓습니다(살 수는 SECTORS 의 배수). */
export function sortGridBySector(indices: Uint32Array, spokes: number): Uint32Array {
  const k = (spokes / SECTORS) * 6, rings = indices.length / (spokes * 6), out = new Uint32Array(indices.length);
  for (let s = 0, o = 0; s < SECTORS; s++) for (let r = 0; r < rings; r++, o += k) out.set(indices.subarray(r * spokes * 6 + s * k, r * spokes * 6 + (s + 1) * k), o);
  return out;
}

/** `sortGridBySector` 격자에서 고리 [r0, r1) 의 보이는 조각을 이어 붙입니다. indexCount = 격자 전체 색인 수, base = 구간에 더할 값. */
export function pushVisibleSectors(indexCount: number, spokes: number, r0: number, r1: number, w: ViewWedge, out: number[], base = 0): void {
  const per = indexCount / SECTORS, k = (spokes / SECTORS) * 6, step = (Math.PI * 2) / SECTORS;
  for (let s = 0; s < SECTORS; s++) {
    if (w) {
      const a = s * step, b = a + step, ax = Math.sin(a), az = -Math.cos(a), bx = Math.sin(b), bz = -Math.cos(b);
      if ((ax * w[0] + az * w[1] < 0 && bx * w[0] + bz * w[1] < 0) || (ax * w[2] + az * w[3] < 0 && bx * w[2] + bz * w[3] < 0)) continue;
    }
    const at = base + s * per + r0 * k, n = (r1 - r0) * k, e = out.length - 2;
    if (e >= 0 && out[e] + out[e + 1] === at) out[e + 1] += n; else out.push(at, n);
  }
}
