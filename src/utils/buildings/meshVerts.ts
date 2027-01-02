/**
 * meshVerts.ts — 도로 · 다리 정점을 그래픽카드가 그대로 읽는 작은 정수로(C++ `mesh_verts_bake.h` 와 1:1 — 한쪽을 고치면 다른 쪽도).
 *
 * 가로 자리는 1/32 m, 원점에서 멀수록 눈금(단)을 4배씩(1 · 4 · 16 · 65 km). 높이는 1 cm, −200 ~ 4,387 m.
 * 도로 16 B  int16 × 8: 동 · 높이 · 남 · [크기 11 | 단 2 | 층 3] · 가로 · 거리(먼 리본은 옆 방향 각) · [반폭 12 | 높이 윗자리 3(7 = 땅에 붙임) | 거리 윗자리 1] · 코드
 *   땅 격자도 같은 버퍼를 씀(넷째 = 0): 동 · 남 · 깊이 반경을 두 칸에 나눠 담음(`packGridVerts`).
 * 다리 36 B  int16 × 16: 동 · y · 남 · 높이 │ 중심 동 · 남 · 끝 비중 · 깃발 │ 겉칠 좌표 4 │ 끝 2 · 다른 쪽 둑 2, int8 × 4: 법선 · 외장
 *   깃발 = 1 + 2·단 + 8·종류(DECK_KIND) + 32·높이 윗자리 + 256·겉칠 세로 윗자리
 */
import type { ViewCells } from '../terrain/viewCells';
import { ROAD_CODE, ROAD_DRAPE_BASE, ROAD_DRAPE_T, ROAD_FLOATS, ROAD_LAYER } from './roadSurfaceMesh';

export const ROAD_INTS = 8;
export const DECK_INTS = 16;
const XZ = 32, CM = 100, ELEV0 = 20000, GRID = 256, GRID_R = 16384;
const LAT = 256, FAR_ANG = 10000, ALONG = 16, HALF = 64;
const WALL = 512, WALL_Y = 64, WALL_Y0 = 100, WALL_W = 32, END = 200, END_Z = 1000, MIX = 16000;
/** 높이를 정하는 법: 0 = 원점의 땅(폰툰), 1 = 해발, 2 = 중심선 땅 + 띄움, 3 = 두 둑의 땅을 이음 */
const DECK_KIND = { none: 0, abs: 1, lift: 2, mix: 3 } as const;

const round = (v: number) => Math.floor(v + 0.5);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const i16 = (v: number) => clamp(round(v), -32768, 32767);
const levelOf = (m: number) => (m * XZ <= 32767 ? 0 : m * XZ <= 4 * 32767 ? 1 : m * XZ <= 16 * 32767 ? 2 : 3);

export function packRoadVerts(v: Float32Array): Int16Array {
  const n = v.length / ROAD_FLOATS, out = new Int16Array(n * ROAD_INTS);
  for (let i = 0; i < n; i++) {
    const s = i * ROAD_FLOATS, o = i * ROAD_INTS, h = v[s + 2], lv = levelOf(Math.max(Math.abs(v[s]), Math.abs(v[s + 1]))), k = XZ / 4 ** lv, code = round(v[s + 7]);
    const layer = Math.floor(v[s + 3] / ROAD_LAYER), size = clamp(round((v[s + 3] - layer * ROAD_LAYER) * 4), 1, 2047);
    const drape = h < ROAD_DRAPE_T, e = drape ? 0 : clamp(round(h * CM) + ELEV0, 0, 7 * 65536 - 1), far = code % ROAD_CODE.RAIL >= ROAD_CODE.FAR;
    const along = far ? 0 : clamp(round(v[s + 5] * ALONG), 0, 131071);
    out[o] = i16(v[s] * k); out[o + 1] = drape ? i16((h - ROAD_DRAPE_BASE) * CM) : (e & 65535) - 32768; out[o + 2] = i16(v[s + 1] * k);
    out[o + 3] = size | (lv << 11) | (Math.min(7, layer) << 13);
    out[o + 4] = i16(v[s + 4] * LAT); out[o + 5] = far ? i16(v[s + 5] * FAR_ANG) : (along & 65535) - 32768;
    out[o + 6] = clamp(round(v[s + 6] * HALF), 0, 4095) | ((drape ? 7 : e >> 16) << 12) | ((along >> 16) << 15);
    out[o + 7] = code;
  }
  return out;
}

/** 되풀기(점검 도구용) */
export function unpackRoadVerts(q: Int16Array): Float32Array {
  const n = q.length / ROAD_INTS, out = new Float32Array(n * ROAD_FLOATS);
  for (let i = 0; i < n; i++) {
    const o = i * ROAD_INTS, u = q[o + 3] & 65535, p = q[o + 6] & 65535, code = q[o + 7] & 65535, k = 4 ** ((u >> 11) & 3) / XZ, hi = (p >> 12) & 7;
    out.set([
      q[o] * k, q[o + 2] * k, hi === 7 ? ROAD_DRAPE_BASE + q[o + 1] / CM : (hi * 65536 + q[o + 1] + 32768 - ELEV0) / CM, (u & 2047) / 4 + (u >> 13) * ROAD_LAYER,
      q[o + 4] / LAT, code % ROAD_CODE.RAIL >= ROAD_CODE.FAR ? q[o + 5] / FAR_ANG : ((p >> 15) * 65536 + q[o + 5] + 32768) / ALONG, (p & 4095) / HALF, code,
    ], i * ROAD_FLOATS);
  }
  return out;
}

/** 땅 격자(동, 깊이 반경, 남 float × 3)를 도로와 같은 짜임으로 out 앞에 */
export function packGridVerts(pos: Float32Array, out: Int16Array): void {
  for (let i = 0, o = 0; i < pos.length; i += 3, o += ROAD_INTS) {
    const x = round(pos[i] * GRID), r = round(pos[i + 1] * GRID_R), z = round(pos[i + 2] * GRID);
    out[o] = (x & 65535) - 32768; out[o + 1] = (r & 65535) - 32768; out[o + 2] = (z & 65535) - 32768; out[o + 3] = 0;
    out[o + 4] = x >> 16; out[o + 5] = z >> 16; out[o + 6] = r >> 16; out[o + 7] = 0;
  }
}

/** 실수로 만든 다리 메시(`buildRoadGraphDeckMesh` · 폰툰) */
export interface DeckFloats {
  positions: Float32Array; normals: Float32Array; groundPos: Float32Array; wallCoords: Float32Array;
  deckAB?: Float32Array; deckT?: Float32Array; deckEnd?: Float32Array; vertexCount: number;
}
export interface DeckVerts { ints: Int16Array; bytes: Int8Array; vertexCount: number; /** 시야 밖을 건너뛸 칸. C++ 가 만든 것은 함께 오고, 없으면 그릴 때 잼 */ cells?: ViewCells }

export function packDeckVerts(d: DeckFloats): DeckVerts {
  const n = d.vertexCount, ints = new Int16Array(n * DECK_INTS), bytes = new Int8Array(n * 4);
  const { positions: p, normals: nn, groundPos: g, wallCoords: w } = d;
  for (let i = 0; i < n; i++) {
    const a = i * 3, b = i * 2, c = i * 4, o = i * DECK_INTS, t = d.deckT ? d.deckT[i] : 0;
    const kind = t < 0.5 ? DECK_KIND.none : t >= 5000 ? DECK_KIND.abs : t >= 2.5 ? DECK_KIND.lift : DECK_KIND.mix, mix = kind === DECK_KIND.mix;
    const e0 = kind ? d.deckEnd![a] : 0, e1 = kind ? d.deckEnd![a + 1] : 0, ez = kind ? d.deckEnd![a + 2] : 0, bx = mix ? d.deckAB![c + 2] : 0, bz = mix ? d.deckAB![c + 3] : 0;
    let far = Math.max(Math.abs(p[a]), Math.abs(p[a + 2]), Math.abs(g[b]), Math.abs(g[b + 1]));
    if (mix) far = Math.max(far, Math.abs(e0), Math.abs(e1), Math.abs(bx), Math.abs(bz));
    const lv = levelOf(far), k = XZ / 4 ** lv, elev = kind === DECK_KIND.abs ? clamp(round((t - 10000) * CM) + ELEV0, 0, 8 * 65536 - 1) : 0, wy = clamp(round((w[c + 1] + WALL_Y0) * WALL_Y), 0, 128 * 65536 - 1);
    ints[o] = i16(p[a] * k); ints[o + 1] = i16(p[a + 1] * CM); ints[o + 2] = i16(p[a + 2] * k);
    ints[o + 3] = kind === DECK_KIND.abs ? (elev & 65535) - 32768 : kind === DECK_KIND.lift ? i16((t - 3) * CM) : mix ? i16(t * MIX) : 0;
    ints[o + 4] = i16(g[b] * k); ints[o + 5] = i16(g[b + 1] * k); ints[o + 6] = i16(ez * END_Z);
    ints[o + 7] = 1 + 2 * lv + 8 * kind + 32 * (elev >> 16) + 256 * (wy >> 16);
    ints[o + 8] = i16(w[c] * WALL); ints[o + 9] = (wy & 65535) - 32768; ints[o + 10] = i16(w[c + 2] * WALL); ints[o + 11] = i16(w[c + 3] * WALL_W);
    ints[o + 12] = i16(e0 * (mix ? k : END)); ints[o + 13] = i16(e1 * (mix ? k : END)); ints[o + 14] = i16(bx * k); ints[o + 15] = i16(bz * k);
    bytes[c] = round(nn[a] * 127); bytes[c + 1] = round(nn[a + 1] * 127); bytes[c + 2] = round(nn[a + 2] * 127); bytes[c + 3] = 40;
  }
  return { ints, bytes, vertexCount: n };
}

/** 정점 하나의 가로 눈금(m) */
export const deckStep = (ints: Int16Array, i: number): number => 4 ** ((ints[i * DECK_INTS + 7] >> 1) & 3) / XZ;

export function joinDeckVerts(a: DeckVerts | null, b: DeckVerts | null): DeckVerts | null {
  if (!a || !b) return a ?? b;
  const ints = new Int16Array(a.ints.length + b.ints.length), bytes = new Int8Array(a.bytes.length + b.bytes.length);
  ints.set(a.ints); ints.set(b.ints, a.ints.length); bytes.set(a.bytes); bytes.set(b.bytes, a.bytes.length);
  const p = a.cells, q = b.cells, tie = (x: Uint32Array, y: Uint32Array) => { const o = new Uint32Array(x.length + y.length); o.set(x); o.set(y, x.length); return o; };
  const cells = p && q && { n: p.n + q.n, start: tie(p.start, q.start.map((v) => v + a.vertexCount)), count: tie(p.count, q.count), box: Float32Array.of(...p.box, ...q.box) };
  return { ints, bytes, vertexCount: a.vertexCount + b.vertexCount, cells: cells || undefined };
}

const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
/** 단 → 눈금(m). 거듭제곱 함수는 기계마다 어림이 달라 표로 */
const STEP = (lv: string) => `((${lv} < 0.5 ? 1.0 : ${lv} < 1.5 ? 4.0 : ${lv} < 2.5 ? 16.0 : 64.0) / ${f(XZ)})`;
const U16 = (v: string) => `(${v} < 0.0 ? ${v} + 65536.0 : ${v})`;

/** 도로 · 땅 격자 정점 풀기. 돌려주는 값 = 옛 position(동, 깊이 반경, 남), rdRoad = (높이, 크기 + 층 × ROAD_LAYER; 격자는 0), rdAttr = (가로, 거리 또는 각, 반폭, 코드) */
export const ROAD_UNPACK_GLSL = /* glsl */ `attribute float aRoad;
attribute vec4 aRoadAttr;
vec2 rdRoad;
vec4 rdAttr;
vec3 rd_unpack() {
  float u = ${U16('aRoad')};
  rdRoad = vec2(0.0);
  rdAttr = vec4(0.0);
  if (u < 0.5) return vec3(aRoadAttr.x * ${f(65536 / GRID)} + (position.x + 32768.0) / ${f(GRID)}, aRoadAttr.z * ${f(65536 / GRID_R)} + (position.y + 32768.0) / ${f(GRID_R)}, aRoadAttr.y * ${f(65536 / GRID)} + (position.z + 32768.0) / ${f(GRID)});
  float layer = floor(u / 8192.0), lv = floor((u - layer * 8192.0) / 2048.0), s = ${STEP('lv')};
  float p = ${U16('aRoadAttr.z')}, code = ${U16('aRoadAttr.w')}, bHi = floor(p / 32768.0);
  p -= bHi * 32768.0;
  float hHi = floor(p / 4096.0);
  bool far = code - (code >= ${f(ROAD_CODE.RAIL)} ? ${f(ROAD_CODE.RAIL)} : 0.0) >= ${f(ROAD_CODE.FAR)};
  rdRoad = vec2(hHi > 6.5 ? ${f(ROAD_DRAPE_BASE)} + position.y / ${f(CM)} : (hHi * 65536.0 + position.y + ${f(32768 - ELEV0)}) / ${f(CM)}, (u - layer * 8192.0 - lv * 2048.0) * 0.25 + layer * ${f(ROAD_LAYER)});
  rdAttr = vec4(aRoadAttr.x / ${f(LAT)}, far ? aRoadAttr.y / ${f(FAR_ANG)} : (bHi * 65536.0 + aRoadAttr.y + 32768.0) / ${f(ALONG)}, (p - hHi * 4096.0) / ${f(HALF)}, code);
  return vec3(position.x * s, 0.0, position.z * s);
}
`;

/** 다리 정점 풀기. 깃발(aDeckEnd.y)이 없으면(건물 · 가로등) 그대로 두고 dk* 는 실수 속성을 씀 */
export const DECK_UNPACK_GLSL = /* glsl */ `
attribute vec4 aDeckAB;
attribute float aDeckT;
attribute vec3 aDeckEnd;
vec4 dkAB;
float dkT;
vec3 dkEnd;   // 끝점(동 · 남)과 그 땅 높이를 따르는 비중
bool bf_deckUnpack(inout vec3 pos, inout vec2 ground, inout vec4 wall) {
  dkAB = aDeckAB; dkT = aDeckT; dkEnd = vec3(0.0);
  if (aDeckEnd.y < 0.5) return false;
  float fl = aDeckEnd.y, wHi = floor(fl / 256.0);
  fl -= wHi * 256.0;
  float tHi = floor(fl / 32.0);
  fl -= tHi * 32.0;
  float kind = floor(fl / 8.0), lv = floor((fl - kind * 8.0) * 0.5), s = ${STEP('lv')};
  bool blend = kind > 2.5;
  pos = vec3(position.x * s, position.y / ${f(CM)}, position.z * s);
  ground = aGroundPos * s;
  wall = vec4(aWallCoord.x / ${f(WALL)}, (wHi * 65536.0 + aWallCoord.y + 32768.0) / ${f(WALL_Y)} - ${f(WALL_Y0)}, aWallCoord.z / ${f(WALL)}, aWallCoord.w / ${f(WALL_W)});
  dkT = kind < 0.5 ? 0.0 : kind < 1.5 ? 10000.0 + (tHi * 65536.0 + aDeckT + ${f(32768 - ELEV0)}) / ${f(CM)} : blend ? aDeckT / ${f(MIX)} : 3.0 + aDeckT / ${f(CM)};
  dkAB = vec4(ground, blend ? aDeckAB.zw * s : ground);
  dkEnd = vec3(aDeckAB.xy * (blend ? s : ${f(1 / END)}), aDeckEnd.x / ${f(END_Z)});
  return true;
}
`;

const STEP_WGSL = `array<f32, 4>(${[1, 4, 16, 64].map((v) => f(v / XZ)).join(', ')})`;
/** WebGPU 도로: [동, 높이, 남, 묶음] · [가로, 거리, 묶음, 코드] → v = [동, 남, 높이, 크기 + 층], a = [가로, 거리 또는 각, 반폭, 코드] */
export const ROAD_UNPACK_WGSL = /* wgsl */ `
const RD_STEP = ${STEP_WGSL};
fn rdPlace(q: vec4<i32>, b: vec4<i32>) -> vec4<f32> {
  let u = q.w & 65535;
  let hi = (b.z >> 12u) & 7;
  let s = RD_STEP[(u >> 11u) & 3];
  let h = select(f32(hi * 65536 + q.y + ${32768 - ELEV0}) / ${f(CM)}, ${f(ROAD_DRAPE_BASE)} + f32(q.y) / ${f(CM)}, hi == 7);
  return vec4<f32>(f32(q.x) * s, f32(q.z) * s, h, f32(u & 2047) * 0.25 + f32(u >> 13u) * ${f(ROAD_LAYER)});
}
fn rdAttr(b: vec4<i32>) -> vec4<f32> {
  let code = b.w & 65535;
  let along = f32(((b.z >> 15u) & 1) * 65536 + b.y + 32768) / ${f(ALONG)};
  return vec4<f32>(f32(b.x) / ${f(LAT)}, select(along, f32(b.y) / ${f(FAR_ANG)}, (code & ${ROAD_CODE.RAIL - 1}) >= ${ROAD_CODE.FAR}), f32(b.z & 4095) / ${f(HALF)}, f32(code));
}
`;

/** WebGPU 다리: 정수 네 묶음을 옛 실수 속성(DeckVsIn)으로 */
export const DECK_UNPACK_WGSL = /* wgsl */ `
struct DeckPacked {
  @location(0) q0: vec4<i32>,
  @location(1) q1: vec4<i32>,
  @location(2) q2: vec4<i32>,
  @location(3) q3: vec4<i32>,
  @location(4) normal: vec4<f32>,
};
struct DeckVsIn {
  position: vec3<f32>,
  normal: vec3<f32>,
  wallCoord: vec4<f32>,
  deckAB: vec4<f32>,
  deckT: f32,
  deckEnd: vec3<f32>,
};
const DK_STEP = ${STEP_WGSL};
fn dkUnpack(p: DeckPacked) -> DeckVsIn {
  let fl = p.q1.w;
  let s = DK_STEP[(fl >> 1u) & 3];
  let kind = (fl >> 3u) & 3;
  let blend = kind == ${DECK_KIND.mix};
  let g = vec2<f32>(p.q1.xy) * s;
  var t = 0.0;
  if (kind == ${DECK_KIND.abs}) { t = 10000.0 + f32(((fl >> 5u) & 7) * 65536 + p.q0.w + ${32768 - ELEV0}) / ${f(CM)}; }
  else if (kind == ${DECK_KIND.lift}) { t = 3.0 + f32(p.q0.w) / ${f(CM)}; }
  else if (blend) { t = f32(p.q0.w) / ${f(MIX)}; }
  var o: DeckVsIn;
  o.position = vec3<f32>(f32(p.q0.x) * s, f32(p.q0.y) / ${f(CM)}, f32(p.q0.z) * s);
  o.normal = p.normal.xyz;
  o.wallCoord = vec4<f32>(f32(p.q2.x) / ${f(WALL)}, f32((fl >> 8u) * 65536 + p.q2.y + 32768) / ${f(WALL_Y)} - ${f(WALL_Y0)}, f32(p.q2.z) / ${f(WALL)}, f32(p.q2.w) / ${f(WALL_W)});
  o.deckAB = vec4<f32>(g, select(g, vec2<f32>(p.q3.zw) * s, blend));
  o.deckT = t;
  o.deckEnd = vec3<f32>(vec2<f32>(p.q3.xy) * select(${f(1 / END)}, s, blend), f32(p.q1.z) / ${f(END_Z)});
  return o;
}
`;
