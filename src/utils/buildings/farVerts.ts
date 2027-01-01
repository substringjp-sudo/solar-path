/**
 * farVerts.ts — 그 자리에서 만든 건물 메시(float 52 B/정점)를 미리 만든 타일과 같은 정수 정점(24 B)으로 바꿔 둡니다.
 *
 * 바꾸기는 C++(`building_verts_bake.h`, 별도 스레드)이 조각마다 하고, 두 엔진이 `farVertsOf` 로 꺼내 씁니다.
 * 가까운 건물은 메시를 만드는 C++ 호출이 정점까지 바꿔 오므로(`keepNearVerts`) 다시 바꾸지 않습니다.
 * 핵이 없거나 자리가 모자라면 아무것도 두지 않으며, 그때 엔진은 float 을 그대로 그립니다.
 */
import { nativePackBuildingVerts } from '../../../modules/native-bake';
import { buildingCells, type ViewCells } from '../terrain/viewCells';
import type { PackedBuildings } from './bakedBuildings';
import { BAKED_BYTES, BAKED_INTS, BAKED_TILE_SLOTS, bakedSlot } from './bakedTileCodec';
import type { BuildingMeshData } from './buildingTiles';
import { lonLatToTileXY } from './mvtTiles';
import type { RefinedWalls } from './nearWalls';

const CHUNK_VERTS = 262144;
/** 동시에 바꾸는 조각 수(입력 사본이 이만큼만 떠 있음) */
const JOBS = 4;
/** 화면이 바빠 이만큼 늦으면 기다리지 않고 float 으로 먼저 그림 */
const WAIT_MS = 4000;
const TABLE = BAKED_TILE_SLOTS * 4;
const HEAD_BYTES = 16 + TABLE * 4;

/** `with` = 자리 표를 함께 쓰는 미리 만든 타일 */
interface Entry {
  with: PackedBuildings | undefined; job: Promise<void>; verts: PackedBuildings | null;
  /** 가까운 건물: 자리를 몇 개만 써서, 미리 만든 타일이 뒤늦게 붙어도 그 자리가 비어 있으면 그대로 씀 */
  joined?: WeakMap<PackedBuildings, PackedBuildings | typeof CLASH>;
  walls?: ReadyWalls;
}
const CLASH = 'clash';
/** 눈이 가운데(0, 0)일 때로 미리 다듬은 벽. `runs` = 다듬은 칸마다 원래 start, count */
export interface ReadyWalls { runs: Uint32Array; walls: RefinedWalls; detail: boolean }
const entries = new WeakMap<Float32Array, Entry>();
/** 앞부분이 다른 메시 그대로인 것: 그쪽이 바꿔 두었으면 이어 붙이기만 함 */
const heads = new WeakMap<Float32Array, Float32Array>();

/** `all` 의 앞부분이 `head` 와 같다고 적어 둡니다(먼 건물을 뒤에 이어 붙일 때). */
export function noteHead(all: BuildingMeshData, head: BuildingMeshData): void {
  const of = entries.has(head.positions) ? head.positions : heads.get(head.positions);   // 바꿔 둔 것만 붙들고, 거쳐 간 배열은 놓아 줌
  if (of) heads.set(all.positions, of);
}

/** 칸 크기(m)와 단계 수 — building_verts_bake.h 와 짝. 단계마다 칸과 단위가 네 배 */
const CELL_M = 2000, LEVELS = 5;

/** 쓸 자리를 미리 다 적은 표. 이미 쓰는 자리는 두고 빈 자리에, 가운데 칸부터 적습니다(모자라면 C++ 이 한 단계 거친 칸을 씀). */
function tableFor(used: Float32Array | undefined): Float32Array {
  const t = used ? used.slice() : new Float32Array(TABLE), want: number[][] = [];
  for (let l = 0; l < LEVELS; l++) for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
    const ring = Math.max(Math.abs(i), Math.abs(j)), s = 4 ** l;
    if (ring < 2 || l === 0) want.push([ring === 2 ? LEVELS : l, i * CELL_M * s, j * CELL_M * s, s, s]);
  }
  want.sort((a, b) => a[0] - b[0]);
  for (let k = 0, w = 0; k < BAKED_TILE_SLOTS && w < want.length; k++) if (t[4 * k + 2] === 0) t.set(want[w++].slice(1), 4 * k);
  return t;
}

/** 이 안(m)의 건물은 가운데 칸 아홉으로 다 담김 */
const NEAR_TABLE_M = 2500;
/** 가까운 건물용 표. 미리 만든 타일(줌 14)은 눈 둘레 몇 장만 쓰므로, 네 장 떨어진 줄과 열의 자리를 골라 나중에 함께 그릴 수 있게 합니다. */
export function nearTable(lat: number, lon: number, radiusM: number): Float32Array {
  if (radiusM > NEAR_TABLE_M) return tableFor(undefined);
  const c = lonLatToTileXY(lat, lon, 14), t = new Float32Array(TABLE);
  for (let k = 0; k < 9; k++) {
    const slot = k < 8 ? bakedSlot(c.x + 4, c.y + k) : bakedSlot(c.x + 3, c.y + 4);
    t.set([((k % 3) - 1) * CELL_M, (Math.floor(k / 3) - 1) * CELL_M, 1, 1], 4 * (slot - 1));
  }
  return t;
}

/** 메시를 만들 때 함께 나온 정수 정점과 다듬은 벽을 적어 둡니다. */
export function keepNearVerts(d: BuildingMeshData, ints: Int16Array, bytes: Int8Array, tiles: Float32Array, cells: ViewCells, walls?: ReadyWalls): void {
  const verts = { ints, bytes, vertexCount: d.vertexCount, buildingCount: d.buildingCount, tiles, cells };
  entries.set(d.positions, { with: undefined, job: Promise.resolve(), verts, joined: new WeakMap(), walls });
}

/** `key` 의 정점을 `packed` 와 함께 그릴 수 있는 모양으로. undefined = 아직 안 바꿈(또는 자리가 겹쳐 다시 바꿔야 함) */
function entryFor(key: Float32Array, packed: PackedBuildings | undefined): Entry | undefined {
  const e = entries.get(key);
  if (!e || e.with === packed) return e;
  if (!e.joined || !e.verts || !packed) return undefined;
  let v = e.joined.get(packed);
  if (!v) {
    const t = packed.tiles.slice(), own = e.verts.tiles;
    let clash = false;
    for (let k = 0; k < TABLE; k += 4) if (own[k + 2] !== 0) { if (t[k + 2] !== 0) clash = true; else t.set(own.subarray(k, k + 4), k); }
    v = clash ? CLASH : { ...e.verts, tiles: t };
    e.joined.set(packed, v);
  }
  return v === CLASH ? undefined : { ...e, with: packed, verts: v };
}
const entryOf = (d: BuildingMeshData): Entry | undefined => entryFor(d.positions, d.packed);

/** 바꿔 둔 정점. `tiles` 는 `d.packed` 의 자리까지 든 표라 둘을 함께 그릴 수 있습니다. */
export const farVertsOf = (d: BuildingMeshData): PackedBuildings | null => entryOf(d)?.verts ?? null;
/** 메시를 만들 때 함께 다듬어 둔 가까운 벽 */
export const readyWallsOf = (d: BuildingMeshData): ReadyWalls | null => entries.get(d.positions)?.walls ?? null;

async function pack(d: BuildingMeshData): Promise<PackedBuildings | null> {
  const V = d.vertexCount, G = d.groundPos;
  const of = heads.get(d.positions), same = of && entryFor(of, d.packed);
  await same?.job;
  const head = same?.verts ?? null, tiles = tableFor((head ?? d.packed)?.tiles);
  const parts: [number, number][] = [];
  for (let s = head?.vertexCount ?? 0; s < V;) {
    let e = Math.min(V, s + CHUNK_VERTS);
    if (e < V) {   // 건물 경계로 물림(한 건물이 자리 둘에 걸치지 않게)
      let k = e;
      while (k > s && G[2 * k] === G[2 * k - 2] && G[2 * k + 1] === G[2 * k - 1]) k--;
      if (k > s) e = k;
    }
    parts.push([s, e]);
    s = e;
  }
  const ints = new Int16Array(V * BAKED_INTS), bytes = new Int8Array(V * BAKED_BYTES);
  if (head) { ints.set(head.ints); bytes.set(head.bytes); }
  let next = 0, ok = true;
  await Promise.all(Array.from({ length: Math.min(JOBS, parts.length) }, async () => {
    while (ok && next < parts.length) {
      const [s, e] = parts[next++], n = e - s;
      const got = await nativePackBuildingVerts(() => {
        const buf = new ArrayBuffer(HEAD_BYTES + n * 52);
        new Uint32Array(buf, 0, 1)[0] = n;
        new Float32Array(buf, 16, TABLE).set(tiles);
        const f = new Float32Array(buf, HEAD_BYTES);
        let o = 0;
        for (const [a, k] of [[d.positions, 3], [d.normals, 3], [G, 2], [d.wallCoords, 4], [d.styles, 1]] as const) {
          if (a) f.set(a.subarray(s * k, e * k), o);
          o += n * k;
        }
        return new Uint8Array(buf);
      });
      if (got?.byteLength !== n * 24) { ok = false; return; }
      const raw = got.byteOffset % 2 ? got.slice() : got;
      ints.set(new Int16Array(raw.buffer, raw.byteOffset, n * BAKED_INTS), s * BAKED_INTS);
      bytes.set(new Int8Array(raw.buffer, raw.byteOffset + n * BAKED_INTS * 2, n * BAKED_BYTES), s * BAKED_BYTES);
    }
  }));
  return ok ? { ints, bytes, vertexCount: V, buildingCount: d.buildingCount, tiles, cells: buildingCells(d) } : null;
}

/** 건물을 화면에 올리기 직전에 부릅니다. 끝나면 `farVertsOf` 가 값을 냅니다. 실패하지 않으며 WAIT_MS 까지만 기다립니다. */
export function prepareFarVerts(d: BuildingMeshData): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([prepare(d), new Promise<void>((r) => { timer = setTimeout(r, WAIT_MS); })]).finally(() => clearTimeout(timer));
}

function prepare(d: BuildingMeshData): Promise<void> {
  if (!(d.vertexCount >= 3)) return Promise.resolve();
  const old = entryOf(d);
  if (old) return old.job;
  const e: Entry = { with: d.packed, verts: null, job: Promise.resolve() };
  e.job = pack(d).then((v) => { e.verts = v; }, () => {});
  const before = entries.get(d.positions);
  e.walls = before?.walls;
  entries.set(d.positions, e);
  return e.job;
}
