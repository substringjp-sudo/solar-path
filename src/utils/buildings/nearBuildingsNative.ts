/**
 * nearBuildingsNative.ts — 가까운 건물을 받은 타일 바이트째로 C++ 핵(near_buildings_bake.h)에 맡기는 다리.
 *
 * 지도 타일과 정밀 건물(PLATEAU) 타일 풀기 → 높이 추정 · 겹침 제거 → 메시 → 그리는 정수 정점 · 보이는 칸 · 가까운 벽 다듬기까지
 * 한 번에 별도 스레드에서 돌고, JS 는 결과를 들여다보기만 합니다. 핵이 없으면 null(부른 쪽이 JS 로).
 */
import { nativeBuildNearBuildings } from '../../../modules/native-bake';
import type { ViewCells } from '../terrain/viewCells';
import { BAKED_BYTES, BAKED_INTS } from './bakedTileCodec';
import type { BuildingMeshData } from './buildingTiles';
import { keepNearVerts, nearTable, type ReadyWalls } from './farVerts';
import { NEAR_REACH_M } from './nearWalls';
import type { FineTiles } from './plateauMeshTiles';

export interface NearTile {
  tc: { x: number; y: number; z: number };
  /** 타일 가장자리까지의 거리(m) */
  minDistM: number;
  /** 큰길도 읽을 타일인가(벽 태그용, 가까운 것만) */
  roads: boolean;
  /** 압축을 푼 .pbf */
  raw: Uint8Array;
}

const MAGIC = 0x3242424e;   // 'NBB2'
const HEAD = 24 + 48 + 1024, OUT_HEAD = 56;
/** 할 일: 정수 정점 1 · 벽 다듬기 2 · 근경 정밀 4 */
const WORK = 3, DETAIL = 4;

/** 타일은 가까운 순서로. maxBuildings 0 = 상한 없음, detail = 근경 정밀(벽 다듬기가 달라짐) */
export async function buildNearBuildingsNative(tiles: NearTile[], fine: FineTiles | null, lat: number, lon: number, radiusM: number, maxBuildings: number, detail: boolean) {
  const table = nearTable(lat, lon, radiusM), fines = fine ? [...fine.lod3, ...fine.lod2] : [];
  const res = await nativeBuildNearBuildings(() => {
    const all = [...tiles.map((t) => t.raw), ...fines], lens = HEAD + tiles.length * 32;
    let at = Math.ceil((lens + fines.length * 4) / 8) * 8;
    const buf = new ArrayBuffer(Math.ceil(all.reduce((n, b) => n + b.byteLength, at) / 8) * 8);
    const u32 = new Uint32Array(buf), f64 = new Float64Array(buf), out = new Uint8Array(buf);
    u32.set([MAGIC, tiles.length, fines.length, fine?.lod3.length ?? 0, maxBuildings, WORK | (detail ? DETAIL : 0)]);
    f64.set([lat, lon, radiusM, fine?.lod3M ?? 0, fine?.lod2M ?? 0, NEAR_REACH_M], 3);
    new Float32Array(buf, 72, 256).set(table);
    tiles.forEach((t, i) => {
      const o = HEAD + i * 32;
      u32.set([t.tc.z, t.tc.x, t.tc.y, t.roads ? 1 : 0], o / 4);
      f64[o / 8 + 2] = t.minDistM;
      u32[o / 4 + 6] = t.raw.byteLength;
    });
    u32.set(fines.map((b) => b.byteLength), lens / 4);
    for (const b of all) { out.set(b, at); at += b.byteLength; }
    return out;
  });
  if (!res || res.byteLength < OUT_HEAD) return null;
  const buf = res.buffer as ArrayBuffer;
  const [decoded, roads, , fineCount, , mapVerts, meshBytes, nCells, nInts, nRuns, nWall] = new Uint32Array(buf, res.byteOffset, 12);
  const detailEndM = new DataView(buf, res.byteOffset + 48, 8).getFloat64(0, true);
  let o = res.byteOffset + OUT_HEAD;
  const u32 = (n: number) => { const a = new Uint32Array(buf, o, n); o += n * 4; return a; };
  const f32 = (n: number) => { const a = new Float32Array(buf, o, n); o += n * 4; return a; };
  const info = { decoded, roads, fine: fineCount };
  if (!meshBytes) return { mesh: null, ...info };
  const [count, V, ringPts] = u32(4);
  if (count === 0 || V === 0) return { mesh: null, ...info };
  const mesh: BuildingMeshData = {
    positions: f32(V * 3), normals: f32(V * 3), groundPos: f32(V * 2), wallCoords: f32(V * 4), styles: f32(V),
    pick: { count, cx: f32(count), cz: f32(count), topH: f32(count), botH: f32(count), rad: f32(count), ringStart: u32(count + 1), ring: f32(ringPts * 2) },
    buildingCount: count, vertexCount: V,
    ...(mapVerts ? { detailEndM } : {}),   // 지도 건물이 하나도 없으면 끝 거리를 모름
  };
  const cells: ViewCells = { n: nCells, start: u32(nCells), count: u32(nCells), box: f32(nCells * 4) };
  if (nInts === V) {
    const ints = new Int16Array(buf, o, V * BAKED_INTS); o += V * BAKED_INTS * 2;
    const bytes = new Int8Array(buf, o, V * BAKED_BYTES); o += V * BAKED_BYTES;
    const runs = u32(nRuns * 2), start = u32(nRuns);
    const walls: ReadyWalls | undefined = nRuns ? { runs, detail, walls: { start, positions: f32(nWall * 3), normals: f32(nWall * 3), groundPos: f32(nWall * 2), wallCoords: f32(nWall * 4), styles: f32(nWall), vertexCount: nWall } } : undefined;
    keepNearVerts(mesh, ints, bytes, table, cells, walls);
  }
  return { mesh, ...info };
}
