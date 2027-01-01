/**
 * bakedBuildings.ts — 미리 만든 건물 타일(`BLT1`)을 받아, 그래픽카드가 바로 읽는 버퍼 한 덩어리로 잇습니다.
 *
 * 펼치기는 C++(`baked_buildings.h`, 별도 스레드)이 하고, 타일 원점은 셰이더가 더합니다(`tiles`).
 * `BAKED_FROM_M` 안쪽 건물은 여기서 빼고, 부르는 쪽이 지도 타일에서 그때 만든 것을 씁니다.
 */
import { nativeBuildBakedBuildings, nativeGunzipAsync } from '../../../modules/native-bake';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';
import { fetchCustomBldMeshTile } from '../geo/geoTileRouter';
import { type ViewCells } from '../terrain/viewCells';
import { BAKED_BYTES, BAKED_FROM_M, BAKED_INTS, BAKED_STYLE, BAKED_TILE_SLOTS, BAKED_U, BAKED_XZ, BAKED_Y } from './bakedTileCodec';
import type { BuildingPickIndex } from './buildingPick';
import { tileListForRadius } from './mvtTiles';

const FETCH_CONCURRENCY = 8;
/** 두 쪽의 중심 자리 반올림 차이(m). 경계의 건물이 양쪽에서 다 빠지지 않게 겹칩니다. */
const SEAM_M = 0.05;
/** 정밀 건물이 끝나는 거리 안팎 이만큼은 거리 대신 실제로 겹치는지로 가름(baked_buildings.h 와 같은 값) */
const FINE_BAND_M = 300;
/** 경계 밖에 중심이 있는 큰 지도 건물까지 닿을 폭 */
const FEET_PAD_M = 200;
const OUT_MAGIC = 0x31504c42;   // 'BLP1'
/** 건물 수에 한도가 있는 기기(앱)가 먼저 받아 볼 거리(m) */
const FIRST_REACH_M = 2200;

/** 가까운 쪽이 놓은 정밀 건물: 놓은 거리와 건물 색인 */
export interface PlacedFine { reachM: number; pick: BuildingPickIndex | undefined }

export interface PackedBuildings {
  /** 정점마다 int16 × 10, int8 × 4 (`bakedTileCodec.ts`) */
  ints: Int16Array;
  bytes: Int8Array;
  vertexCount: number;
  buildingCount: number;
  /** 자리 번호 − 1 마다 (원점 동 m, 원점 남 m, 동서 배율, 남북 배율). 배율 0 = 빈 자리 */
  tiles: Float32Array;
  /** 250 m 칸마다의 정점 구간과 범위 */
  cells: ViewCells;
}

/** 타일 하나(gzip 푼 바이트)를 받습니다. 바다뿐인 자리면 `null`. 못 받았거나 굽지 않은 자리면 던짐(부르는 쪽이 지금 방식으로 전부 만듦). */
async function readTile(z: number, x: number, y: number, version: string, signal: AbortSignal, forceRefresh: boolean): Promise<Uint8Array | null> {
  const disk = `bldt_${version}_${z}_${x}_${y}`;
  let gz = forceRefresh ? null : await readAuxBinaryCache(disk);
  const cached = Boolean(gz?.byteLength);
  if (!gz?.byteLength) {
    const got = await fetchCustomBldMeshTile(z, x, y, signal);
    if (got === 'empty') return null;
    gz = got;
  }
  if (!gz?.byteLength) throw new Error(`baked building tile missing ${z}/${x}/${y}`);
  const raw = gz[0] === 0x1f && gz[1] === 0x8b ? await nativeGunzipAsync(gz) : gz;
  if (!raw?.byteLength) throw new Error(`baked building tile unreadable ${z}/${x}/${y}`);
  if (!cached) writeAuxBinaryCache(disk, gz);
  return raw;
}

export interface BakedBuildingsResult { packed: PackedBuildings | null; pick: BuildingPickIndex | undefined; endM: number }

/** (lat, lon) 둘레 [BAKED_FROM_M, radiusM] 의 건물. maxBuildings(0 = 제한 없음)를 넘으면 가까운 것부터(`endM` = 거기까지의 거리). 한 장이라도 못 받으면 던짐. fine = 놓은 정밀 건물(그와 겹치는 건물은 뺌). */
export async function loadBakedBuildings(
  lat: number, lon: number, radiusM: number, maxBuildings: number, version: string,
  { signal, forceRefresh, onTile, fine }: { signal: AbortSignal; forceRefresh: boolean; onTile?: () => void; fine?: Promise<PlacedFine | null> },
): Promise<BakedBuildingsResult> {
  const all = tileListForRadius(lat, lon, radiusM, 14), have = new Map<string, Uint8Array | null>();
  // 수에 한도가 있으면 가까운 쪽만 받아 보고, 한도가 그 안에서 차지 않을 때만 나머지를 받음
  for (const reach of maxBuildings > 0 && radiusM > FIRST_REACH_M ? [FIRST_REACH_M, radiusM] : [radiusM]) {
    const coords = reach === radiusM ? all : tileListForRadius(lat, lon, reach, 14);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, coords.length) }, async () => {
      while (next < coords.length) {
        if (signal.aborted) throw new Error('aborted');
        const c = coords[next++], key = `${c.x}/${c.y}`;
        if (have.has(key)) continue;
        have.set(key, await readTile(c.z, c.x, c.y, version, signal, forceRefresh));
        onTile?.();
      }
    }));
    if (signal.aborted) throw new Error('aborted');
    const out = await assembleBakedBuildings([...have.values()].filter((t) => t !== null), lat, lon, reach, maxBuildings, await fine);
    if (!out) throw new Error('baked buildings: native core unavailable');
    if (reach === radiusM || out.endM < reach) return out;
  }
  throw new Error('unreachable');
}

/** 푼 타일들을 C++(`baked_buildings.h`)로 이어 펼칩니다. 핵이 없거나 타일이 깨졌으면 `null`. */
export async function assembleBakedBuildings(tiles: Uint8Array[], lat: number, lon: number, radiusM: number, maxBuildings: number, fine: PlacedFine | null = null): Promise<BakedBuildingsResult | null> {
  const head = Float64Array.from([lat, lon, BAKED_FROM_M - SEAM_M, radiusM, maxBuildings, fine?.reachM ?? 0, tiles.length, 0, ...tiles.map((t) => t.byteLength)]);
  const feet: number[] = [], p = fine?.pick;
  for (let i = 0; i < (p?.count ?? 0); i++) {
    const from = p!.ringStart[i], to = p!.ringStart[i + 1];
    if (to - from < 3 || Math.abs(Math.hypot(p!.cx[i], p!.cz[i]) - fine!.reachM) > FINE_BAND_M + p!.rad[i] + FEET_PAD_M) continue;
    feet.push(p!.cx[i], p!.cz[i], to - from, ...p!.ring.subarray(2 * from, 2 * to));
    head[7]++;
  }
  const input = new Uint8Array(tiles.reduce((s, t) => s + ((t.byteLength + 3) & ~3), head.byteLength) + feet.length * 4);
  input.set(new Uint8Array(head.buffer));
  let at = head.byteLength;
  for (const t of tiles) { input.set(t, at); at += (t.byteLength + 3) & ~3; }
  input.set(new Uint8Array(Float32Array.from(feet).buffer), at);
  const res = await nativeBuildBakedBuildings(input);
  if (!res || res.byteLength < 28) return null;
  const raw = res.byteOffset % 4 ? res.slice() : res;
  const [magic, nB, nV, nR, nC] = new Uint32Array(raw.buffer, raw.byteOffset, 5);
  if (magic !== OUT_MAGIC) return null;
  let o = raw.byteOffset + 24;
  const f32 = (n: number) => { const a = new Float32Array(raw.buffer, o, n); o += n * 4; return a; };
  const u32 = (n: number) => { const a = new Uint32Array(raw.buffer, o, n); o += n * 4; return a; };
  const endM = f32(1)[0], org3 = f32(BAKED_TILE_SLOTS * 3), org = new Float32Array(BAKED_TILE_SLOTS * 4);
  for (let i = 0; i < BAKED_TILE_SLOTS; i++) { org.set(org3.subarray(i * 3, i * 3 + 3), i * 4); org[i * 4 + 3] = org3[i * 3 + 2] ? 1 : 0; }
  const cells: ViewCells = { n: nC, start: u32(nC), count: u32(nC), box: f32(nC * 4) };
  // 색인은 가까운 건물 것과 이어 붙여 복사되므로 여기서는 보기만
  const pick: BuildingPickIndex = { count: nB, cx: f32(nB), cz: f32(nB), topH: f32(nB), botH: f32(nB), rad: f32(nB), ringStart: u32(nB + 1), ring: f32(nR * 2) };
  if (!nB) return { packed: null, pick: undefined, endM };
  const ints = new Int16Array(raw.buffer, o, nV * BAKED_INTS); o += nV * BAKED_INTS * 2;
  return { packed: { ints, bytes: new Int8Array(raw.buffer, o, nV * BAKED_BYTES), vertexCount: nV, buildingCount: nB, tiles: org, cells }, pick, endM };
}

/** 고른 칸의 정점을 보통 기하(float)로 풉니다 — 눈이 옮겨 가 가까워진 건물의 벽을 다듬을 때만. */
export function unpackBakedCells(p: PackedBuildings, which: number[]): { positions: Float32Array; normals: Float32Array; groundPos: Float32Array; wallCoords: Float32Array; styles: Float32Array; vertexCount: number } {
  let n = 0;
  for (const c of which) n += p.cells.count[c];
  const o = { positions: new Float32Array(n * 3), normals: new Float32Array(n * 3), groundPos: new Float32Array(n * 2), wallCoords: new Float32Array(n * 4), styles: new Float32Array(n), vertexCount: n };
  let v = 0;
  for (const c of which) for (let k = p.cells.start[c], e = k + p.cells.count[c]; k < e; k++, v++) {
    const a = k * BAKED_INTS, q = k * BAKED_BYTES, s = (p.ints[a + 3] - 1) * 4, ox = p.tiles[s], oz = p.tiles[s + 1], sx = p.tiles[s + 2] / BAKED_XZ, sz = p.tiles[s + 3] / BAKED_XZ;
    o.positions[3 * v] = ox + p.ints[a] * sx; o.positions[3 * v + 1] = p.ints[a + 1] / BAKED_Y; o.positions[3 * v + 2] = oz + p.ints[a + 2] * sz;
    o.groundPos[2 * v] = ox + p.ints[a + 4] * sx; o.groundPos[2 * v + 1] = oz + p.ints[a + 5] * sz;
    o.wallCoords[4 * v] = p.ints[a + 6] / BAKED_U; o.wallCoords[4 * v + 1] = p.ints[a + 7] / BAKED_Y; o.wallCoords[4 * v + 2] = p.ints[a + 8]; o.wallCoords[4 * v + 3] = p.ints[a + 9];
    const nx = p.bytes[q], ny = p.bytes[q + 1], nz = p.bytes[q + 2], l = Math.hypot(nx, ny, nz) || 1;
    o.normals[3 * v] = nx / l; o.normals[3 * v + 1] = ny / l; o.normals[3 * v + 2] = nz / l;
    o.styles[v] = p.bytes[q + 3] / BAKED_STYLE;
  }
  return o;
}
