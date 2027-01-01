/**
 * roadMeshNative.ts — 도로 메시와 도로 지도를 C++ 핵(road_mesh_bake.h)에 맡기는 다리. 웹은 별도 스레드, 앱은 네이티브 스레드에서 돕니다.
 * 계산은 roadSurfaceMesh.ts · farRoads.ts · roadMask.ts 와 같고(tools/precompute/verify-road-mesh.js 가 비교), 핵이 없으면 null 을 돌려 JS 로 넘어갑니다.
 */
import { nativeBuildRoads } from '../../../modules/native-bake';
import { isRailClass } from '../terrain/rdn1TileCodec';
import type { FarRoadLine, FarRoadSet } from './farRoads';
import { ROAD_RANK, sidewalkOf, type GroundRoadEdge } from './roadGraph';
import { ROAD_INTS } from './meshVerts';
import type { RoadBlocker, RoadMesh } from './roadSurfaceMesh';

const MESH = 1, MASK = 2;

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

const bytesOf = (a: Float32Array | Float64Array | Uint32Array | Uint8Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

function pack(nums: readonly (Float64Array | readonly number[])[], heights: Float32Array, vertices: Float32Array, indices: Uint32Array, tiles: FarRoadSet['tiles']): Uint8Array {
  const n = nums.reduce((s, a) => s + a.length, 0), head = 24 + tiles.length * 8, all = new Float64Array(n);
  nums.reduce((o, a) => { all.set(a, o); return o + a.length; }, 0);
  const parts = [bytesOf(all), bytesOf(heights), bytesOf(vertices), bytesOf(indices), ...tiles.map((t) => t.bytes)];
  const out = new Uint8Array(parts.reduce((s, p) => s + ((p.byteLength + 3) & ~3), head));
  new Uint32Array(out.buffer, 0, head / 4).set([n, heights.length, vertices.length, indices.length, tiles.length, 0, ...tiles.flatMap((t) => [t.bytes.byteLength, t.z])]);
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
  /** 먼저 만들어 둔 건물 마당(같은 정점 모양) */
  aprons?: { vertices: Float32Array; indices: Uint32Array } | null;
}

const NO_F = new Float32Array(0), NO_U = new Uint32Array(0);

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
  return pack([head, packEdges(s.edges), rest], s.heights ?? NO_F, s.aprons?.vertices ?? NO_F, s.aprons?.indices ?? NO_U, s.far?.tiles ?? []);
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
  return pack([[MASK, 0, 0, 0, 0, edges.length, 0, 0, specs.length], packEdges(edges), specs.flatMap((s) => [s.size, s.halfM, s.sdfHalfPx])], NO_F, NO_F, NO_U, []);
}

/** 도로 지도 여러 장(크기 · 범위마다)을 한 번에. 핵을 쓸 수 없으면 null */
export async function rasterRoadMasksNative(edges: readonly GroundRoadEdge[], specs: readonly RoadMaskSpec[]): Promise<Uint8Array[] | null> {
  const raw = await nativeBuildRoads(() => packRoadMaskInput(edges, specs));
  if (raw?.byteLength !== specs.reduce((s, m) => s + m.size * m.size, 0)) return null;
  let at = 0;
  return specs.map((m) => raw.slice(at, at += m.size * m.size));
}
