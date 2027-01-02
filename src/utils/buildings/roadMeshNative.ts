/**
 * roadMeshNative.ts — 도로 메시와 도로 지도를 C++ 핵(road_mesh_bake.h)에 맡기는 다리. 웹은 별도 스레드, 앱은 네이티브 스레드에서 돕니다.
 * 계산은 roadSurfaceMesh.ts · farRoads.ts · roadMask.ts 와 같고(tools/precompute/verify-road-mesh.js 가 비교), 핵이 없으면 null 을 돌려 JS 로 넘어갑니다.
 */
import { nativeBuildRoads } from '../../../modules/native-bake';
import { isRailClass } from '../terrain/rdn1TileCodec';
import type { FarRoadLine, FarRoadSet } from './farRoads';
import { ROAD_RANK, sidewalkOf, type GroundRoadEdge } from './roadGraph';
import { ROAD_INTS } from './meshVerts';
import type { BuildingApronInput, RoadBlocker, RoadMesh } from './roadSurfaceMesh';

const MASK = 2, MESH = 3; // 4 = 타일 풀기(roadTileLocal.ts)

/** 도로 한 벌을 숫자 줄로. 같은 목록을 높이 · 마당이 바뀔 때마다 다시 쓰므로 기억해 둡니다. 차례는 buildRoads 와 같아야 함 */
const packed = new WeakMap<readonly GroundRoadEdge[], Float64Array>();
function packEdges(edges: readonly GroundRoadEdge[]): Float64Array {
  let out = packed.get(edges);
  if (out) return out;
  out = new Float64Array(edges.reduce((s, e) => s + 8 + e.pts.length * 2, 0));
  const names = new Map<string, number>();
  let o = 0;
  for (const e of edges) {
    let id = names.get(e.cls);
    if (id === undefined) names.set(e.cls, id = names.size);
    out[o] = e.pts.length; out[o + 1] = e.widthM; out[o + 2] = sidewalkOf(e); out[o + 3] = e.snapM; out[o + 4] = e.lanes; out[o + 5] = id; out[o + 6] = ROAD_RANK[e.cls] ?? 1;
    out[o + 7] = (e.oneway ? 1 : 0) + (e.ramp ? 2 : 0) + (e.noSidewalk ? 4 : 0) + (isRailClass(e.cls) ? 8 : 0) + (e.cls === 'motorway' ? 16 : 0);
    o += 8;
    for (const p of e.pts) { out[o++] = p.x; out[o++] = p.z; }
  }
  packed.set(edges, out);
  return out;
}

const NO_F = new Float32Array(0), NO_B = new Uint8Array(0);
const bytesOf = (a: Float32Array | Float64Array | Uint32Array | Uint8Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

const joinF32 = (list: readonly Float32Array[]) => { const o = new Float32Array(list.reduce((s, a) => s + (a.length & ~1), 0)); let at = 0; for (const a of list) { o.set(a.subarray(0, a.length & ~1), at); at += a.length & ~1; } return o; };
const joinU8 = (list: readonly Uint8Array[], n: number) => { const o = new Uint8Array(n); let at = 0; for (const a of list) { o.set(a, at); at += a.length; } return o; };
/** 물 지도: [넓은 것, 촘촘한 것]. 없으면 크기 0 */
const waterOf = (y: BuildingApronInput | null | undefined) => [{ data: y?.water, size: y?.waterSize ?? 0, halfM: y?.waterHalfM ?? 0 }, y?.waterHi]
  .map((w) => (w?.data && w.size > 0 && w.halfM > 0 ? { data: w.data.subarray(0, w.size ** 2), size: w.size, halfM: w.halfM } : { data: NO_B, size: 0, halfM: 0 }));

function pack(nums: readonly (Float64Array | readonly number[])[], heights: Float32Array, yards: BuildingApronInput | null | undefined, tiles: FarRoadSet['tiles']): Uint8Array {
  const fps = yards?.footprints ?? [], water = waterOf(yards), waterB = water.reduce((s, w) => s + w.size ** 2, 0);
  const n = nums.reduce((s, a) => s + a.length, 0), head = 24 + tiles.length * 8, all = new Float64Array(n);
  nums.reduce((o, a) => { all.set(a, o); return o + a.length; }, 0);
  const parts = [bytesOf(all), bytesOf(heights), bytesOf(joinF32(fps)), bytesOf(Uint32Array.from(fps, (f) => f.length >> 1)), joinU8(water.map((w) => w.data), waterB), ...tiles.map((t) => t.bytes)];
  const out = new Uint8Array(parts.reduce((s, p) => s + ((p.byteLength + 3) & ~3), head));
  new Uint32Array(out.buffer, 0, head / 4).set([n, heights.length, fps.reduce((s, f) => s + (f.length & ~1), 0), fps.length, tiles.length, waterB, ...tiles.flatMap((t) => [t.bytes.byteLength, t.z])]);
  let at = head;
  for (const p of parts) { out.set(p, at); at += (p.byteLength + 3) & ~3; }
  return out;
}

export interface NativeRoadInput {
  lat: number;
  lon: number;
  yellow: boolean;
  leftDrive: boolean;
  edges: readonly GroundRoadEdge[];
  decks: readonly RoadBlocker[];
  far: FarRoadSet | null;
  heights?: Float32Array | null;
  /** 마당을 깔 건물 발자국과 물 지도 */
  aprons?: BuildingApronInput | null;
}


export function packRoadMeshInput(s: NativeRoadInput): Uint8Array {
  const lines = ([[s.far?.z11, 0], [s.far?.z9, 1]] as const).flatMap(([l, ring]) => (l ?? []).map((e) => [e, ring] as [FarRoadLine, number]));
  const rest: number[] = [];
  for (const d of s.decks) { rest.push(d.pts.length, d.halfM); for (const p of d.pts) rest.push(p.x, p.z); for (let k = 0; k < d.pts.length; k++) rest.push(d.lifts?.[k] ?? 9); }
  for (const [l, ring] of lines) {
    const deck = Boolean(l.lifts && l.elevM);
    rest.push(l.pts.length, l.widthM, ROAD_RANK[l.cls] ?? 1, isRailClass(l.cls) ? 1 : 0, deck ? 1 : 0, ring);
    for (const p of l.pts) rest.push(p.x, p.z);
    if (deck) { for (const v of l.lifts!) rest.push(v); for (const v of l.elevM!) rest.push(v); }
  }
  const head = [MESH, s.lat, s.lon, s.yellow ? 1 : 0, s.leftDrive ? 1 : 0, s.edges.length, s.decks.length, lines.length, 0];
  return pack([head, packEdges(s.edges), rest, waterOf(s.aprons).flatMap((w) => [w.size, w.halfM])], s.heights ?? NO_F, s.aprons, s.far?.tiles ?? []);
}

/** 결과가 틀린 모양이면 undefined, 그릴 것이 없으면 null */
export function unpackRoadMesh(raw: Uint8Array): RoadMesh | null | undefined {
  if (raw.byteLength < 16) return undefined;
  const b = raw.byteOffset % 4 ? raw.slice() : raw;
  const [nV, nI, n] = new Uint32Array(b.buffer, b.byteOffset, 3);
  if (b.byteLength !== 16 + nV * ROAD_INTS * 2 + nI * 4 + n * 24) return undefined;
  if (nI === 0) return null;
  let at = b.byteOffset + 16;
  const next = (bytes: number) => { const o = at; at += bytes; return o; };
  return {
    vertices: new Int16Array(b.buffer, next(nV * ROAD_INTS * 2), nV * ROAD_INTS),
    indices: new Uint32Array(b.buffer, next(nI * 4), nI),
    cells: { n, start: new Uint32Array(b.buffer, next(n * 4), n), count: new Uint32Array(b.buffer, next(n * 4), n), box: new Float32Array(b.buffer, next(n * 16), n * 4) },
  };
}

/** undefined = 핵을 쓸 수 없음(부르는 쪽이 JS 로 만듦) */
export async function buildRoadMeshNative(s: NativeRoadInput): Promise<RoadMesh | null | undefined> {
  const raw = await nativeBuildRoads(() => packRoadMeshInput(s));
  return raw ? unpackRoadMesh(raw) : undefined;
}

export interface RoadMaskSpec { size: number; halfM: number; sdfHalfPx: number }

export function packRoadMaskInput(edges: readonly GroundRoadEdge[], specs: readonly RoadMaskSpec[]): Uint8Array {
  return pack([[MASK, 0, 0, 0, 0, edges.length, 0, 0, specs.length], packEdges(edges), specs.flatMap((s) => [s.size, s.halfM, s.sdfHalfPx])], NO_F, null, []);
}

/** 도로 지도 여러 장(크기 · 범위마다)을 한 번에. 핵을 쓸 수 없으면 null */
export async function rasterRoadMasksNative(edges: readonly GroundRoadEdge[], specs: readonly RoadMaskSpec[]): Promise<Uint8Array[] | null> {
  const raw = await nativeBuildRoads(() => packRoadMaskInput(edges, specs));
  if (raw?.byteLength !== specs.reduce((s, m) => s + m.size * m.size, 0)) return null;
  let at = 0;
  return specs.map((m) => raw.slice(at, at += m.size * m.size));
}
