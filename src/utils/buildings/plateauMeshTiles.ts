/**
 * plateauMeshTiles.ts — Project PLATEAU 3D 건물 타일(P3D1) 거리 계층별 로더 · 디코더 · OSM 병합기.
 *
 * 거리 정책 (자동 폴백 포함):
 *  - 0 ~ 200 m  : LOD3 (z=16, 발코니·간판·처마·외부계단 등 외관 장식 + 비정형 정밀 골격)
 *                 → 해당 건물에 LOD3가 없으면 자동으로 LOD2로 폴백, LOD2도 없으면 기존 OSM/MVT 유지
 *  - 200 m ~ 1 km: LOD2 (z=15, 경기장·초고층·비-박스 랜드마크·주요 외관 장식 단순화 골격)
 *                 → 일반 상자 건물이나 미지원 구역은 기존 OSM/MVT 유지
 *  - > 1 km     : 100% 기존 OSM/MVT 파이프라인
 *
 * 렌더링 통합:
 *  - 텍스처·사진·색상 매핑 없이 ForeScape 기존 `BuildingMeshData` 규약
 *    (`positions`, `normals`, `groundPos`, `wallCoords`, `styles`, `pick`)으로 복원해
 *    기존 구름·대기·그림자·야간 창문 셰이더와 단일 드로우콜로 융합합니다.
 *  - PLATEAU 건물이 배치된 발자국 아래의 OSM/MVT 건물만 정밀 억제해 이중 렌더링/Z-fighting을 막습니다.
 */
import { gunzipSync } from 'fflate';
import { nativeGunzipAsync } from '../../../modules/native-bake';
import { fetchCustomBldg3dTile, hasCustomBldg3dAt } from '../geo/geoTileRouter';
import { cellKeyOf } from '../terrain/viewCells';
import { tileListForRadius } from './mvtTiles';
import { concatPickIndex, createPickIndexBuilder, type BuildingPickIndex } from './buildingPick';
import type { BuildingMeshData, OsmBuildingElement } from './buildingTiles';

export const PLATEAU_LOD3_RADIUS_M = 200;
// z=15 타일 과부하(4km 시 100장+) 방지를 위해 1.6km로 유지
export const PLATEAU_LOD2_RADIUS_M = 1600;
const PLATEAU_LOD3_ZOOM = 16;
const PLATEAU_LOD2_ZOOM = 15;

export interface PlateauFootprintXZ {
  cx: number;
  cz: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  ring: { x: number; z: number }[];
}

export interface PlateauOverlayResult {
  mesh: BuildingMeshData;
  /** 관측자 중심 기준 미터 좌표(x=동, z=남)의 채택된 PLATEAU 발자국 목록 — OSM 중복 억제용 */
  footprints: PlateauFootprintXZ[];
  lod3Count: number;
  lod2Count: number;
}

interface DecodedP3d1Tile {
  lod: number;
  tileLat: number;
  tileLon: number;
  minE: number;
  maxE: number;
  minS: number;
  maxS: number;
  minH: number;
  maxH: number;
  buildingCount: number;
  vertexCount: number;
  cx: Float32Array;
  cz: Float32Array;
  topH: Float32Array;
  botH: Float32Array;
  bldHash: Uint32Array;
  vertStart: Uint32Array;
  fpStart: Uint32Array;
  fpCoords: Float32Array;
  styleAndFlags: Uint8Array;
  posQ: Uint16Array;
  normQ: Int8Array;
  wallUV: Int16Array;
  wallGrid: Uint8Array;
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

/** P3D1 바이너리 타일(gzip)을 네이티브 백그라운드 스레드에서 우선 해제 후 디코딩합니다. */
async function decodeP3d1TileAsync(bytes: Uint8Array): Promise<DecodedP3d1Tile | null> {
  let raw = bytes;
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    try {
      raw = (await nativeGunzipAsync(raw)) ?? gunzipSync(raw);
    } catch {
      return null;
    }
  }
  return decodeP3d1Tile(raw);
}

/** P3D1 바이너리 타일(gzip 또는 raw)을 디코딩합니다. 형식이 맞지 않으면 `null`. */
export function decodeP3d1Tile(bytes: Uint8Array): DecodedP3d1Tile | null {
  let raw = bytes;
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    try {
      raw = gunzipSync(raw);
    } catch {
      return null;
    }
  }
  if (raw.byteLength < 60) return null;
  if (raw[0] !== 0x50 || raw[1] !== 0x33 || raw[2] !== 0x44 || raw[3] !== 0x31) return null; // "P3D1"

  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const version = dv.getUint8(4);
  if (version !== 1) return null;
  const lod = dv.getUint8(5);
  const tileLat = dv.getFloat64(8, true);
  const tileLon = dv.getFloat64(16, true);
  const minE = dv.getFloat32(24, true);
  const maxE = dv.getFloat32(28, true);
  const minS = dv.getFloat32(32, true);
  const maxS = dv.getFloat32(36, true);
  const minH = dv.getFloat32(40, true);
  const maxH = dv.getFloat32(44, true);
  const buildingCount = dv.getUint32(48, true);
  const vertexCount = dv.getUint32(52, true);
  const fpVertCount = dv.getUint32(56, true);

  if (buildingCount === 0 || vertexCount === 0) return null;

  // 바이트 오프셋 정렬 보장을 위해 복사본이 필요하면 정렬 버퍼로 slice
  const baseBuf = raw.byteOffset % 4 === 0 ? raw.buffer : raw.slice().buffer;
  const baseOff = raw.byteOffset % 4 === 0 ? raw.byteOffset : 0;
  let off = 60;

  const readF32 = (len: number): Float32Array => {
    const arr = new Float32Array(baseBuf, baseOff + off, len);
    off += len * 4;
    return arr;
  };
  const readU32 = (len: number): Uint32Array => {
    const arr = new Uint32Array(baseBuf, baseOff + off, len);
    off += len * 4;
    return arr;
  };

  const cx = readF32(buildingCount);
  const cz = readF32(buildingCount);
  const topH = readF32(buildingCount);
  const botH = readF32(buildingCount);
  const bldHash = readU32(buildingCount);
  const vertStart = readU32(buildingCount + 1);
  const fpStart = readU32(buildingCount + 1);
  const fpCoords = readF32(fpVertCount * 2);
  const styleAndFlags = new Uint8Array(baseBuf, baseOff + off, buildingCount);
  off = align4(off + buildingCount);

  const posQ = new Uint16Array(baseBuf, baseOff + off, vertexCount * 3);
  off = align4(off + vertexCount * 6);

  const normQ = new Int8Array(baseBuf, baseOff + off, vertexCount * 3);
  off = align4(off + vertexCount * 3);

  const wallUV = new Int16Array(baseBuf, baseOff + off, vertexCount * 2);
  off += vertexCount * 4;

  const wallGrid = new Uint8Array(baseBuf, baseOff + off, vertexCount * 2);
  off = align4(off + vertexCount * 2);

  if (off > raw.byteLength) return null;

  return {
    lod,
    tileLat,
    tileLon,
    minE,
    maxE,
    minS,
    maxS,
    minH,
    maxH,
    buildingCount,
    vertexCount,
    cx,
    cz,
    topH,
    botH,
    bldHash,
    vertStart,
    fpStart,
    fpCoords,
    styleAndFlags,
    posQ,
    normQ,
    wallUV,
    wallGrid,
  };
}

const WINDOW_CELL_M = 3.2;

function pointInRingXZ(x: number, z: number, ring: { x: number; z: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x, zi = ring[i].z;
    const xj = ring[j].x, zj = ring[j].z;
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * 두 건물 발자국 고리가 겹치는지 내측 당김 휴리스틱 없이 직접 검사합니다.
 * - 무게중심 포함(동일 발자국 경계 타이 방어) + 모든 원본 꼭짓점/변 중점 포함 + 변 간 엄격 교차 검사.
 * - 오목·L자형·폭이 좁은 복도형처럼 도형 구조가 달라도 빠짐없이 검출하며,
 *   경계에서 애매하게 겹치는 경우에도 PLATEAU(LOD2/LOD3)가 우선 보이고 OSM이 숨겨지도록 합니다.
 */
function edgesProperlyCrossXZ(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number,
): boolean {
  const eps = 1e-4;
  const o1 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const o2 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
  const o3 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx);
  const o4 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
  return ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
         ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps));
}

function ringsOverlapExactXZ(
  ringA: { x: number; z: number }[],
  cxA: number,
  czA: number,
  ringB: { x: number; z: number }[],
  cxB: number,
  czB: number,
): boolean {
  if (pointInRingXZ(cxA, czA, ringB) || pointInRingXZ(cxB, czB, ringA)) return true;

  const nA = ringA.length;
  const nB = ringB.length;
  for (let i = 0; i < nA; i++) {
    const p = ringA[i];
    if (pointInRingXZ(p.x, p.z, ringB)) return true;
    const q = ringA[(i + 1) % nA];
    if (pointInRingXZ((p.x + q.x) * 0.5, (p.z + q.z) * 0.5, ringB)) return true;
  }
  for (let j = 0; j < nB; j++) {
    const p = ringB[j];
    if (pointInRingXZ(p.x, p.z, ringA)) return true;
    const q = ringB[(j + 1) % nB];
    if (pointInRingXZ((p.x + q.x) * 0.5, (p.z + q.z) * 0.5, ringA)) return true;
  }

  for (let i = 0; i < nA; i++) {
    const a1 = ringA[i];
    const a2 = ringA[(i + 1) % nA];
    for (let j = 0; j < nB; j++) {
      const b1 = ringB[j];
      const b2 = ringB[(j + 1) % nB];
      if (edgesProperlyCrossXZ(a1.x, a1.z, a2.x, a2.z, b1.x, b1.z, b2.x, b2.z)) {
        return true;
      }
    }
  }
  return false;
}

const FP_GRID_CELL_M = 64;

interface FootprintGrid {
  cells: Map<number, number[]>;
  pad: number;
}

function fpCellKey(cx: number, cz: number): number {
  return (cx + 32768) * 65536 + (cz + 32768);
}

function createFootprintGrid(pad = 0): FootprintGrid {
  return { cells: new Map(), pad };
}

function insertFootprintGrid(grid: FootprintGrid, fp: PlateauFootprintXZ, idx: number): void {
  const x0 = Math.floor((fp.minX - grid.pad) / FP_GRID_CELL_M);
  const x1 = Math.floor((fp.maxX + grid.pad) / FP_GRID_CELL_M);
  const z0 = Math.floor((fp.minZ - grid.pad) / FP_GRID_CELL_M);
  const z1 = Math.floor((fp.maxZ + grid.pad) / FP_GRID_CELL_M);
  for (let gx = x0; gx <= x1; gx++) {
    for (let gz = z0; gz <= z1; gz++) {
      const key = fpCellKey(gx, gz);
      let list = grid.cells.get(key);
      if (!list) {
        list = [];
        grid.cells.set(key, list);
      }
      list.push(idx);
    }
  }
}

function hasOverlappingFootprint(
  grid: FootprintGrid,
  footprints: PlateauFootprintXZ[],
  seenStamp: Uint32Array,
  stamp: number,
  ring: { x: number; z: number }[],
  cx: number,
  cz: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
): boolean {
  const pad = grid.pad;
  const x0 = Math.floor((minX - pad) / FP_GRID_CELL_M);
  const x1 = Math.floor((maxX + pad) / FP_GRID_CELL_M);
  const z0 = Math.floor((minZ - pad) / FP_GRID_CELL_M);
  const z1 = Math.floor((maxZ + pad) / FP_GRID_CELL_M);
  for (let gx = x0; gx <= x1; gx++) {
    for (let gz = z0; gz <= z1; gz++) {
      const list = grid.cells.get(fpCellKey(gx, gz));
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        if (seenStamp[f] === stamp) continue;
        seenStamp[f] = stamp;
        const fp = footprints[f];
        if (maxX < fp.minX - pad || minX > fp.maxX + pad || maxZ < fp.minZ - pad || minZ > fp.maxZ + pad) {
          continue;
        }
        if (ringsOverlapExactXZ(ring, cx, cz, fp.ring, fp.cx, fp.cz)) {
          return true;
        }
      }
    }
  }
  return false;
}

/** LOD2 내부 중복 억제용: 교차 바운딩박스 내 7×7 격자 샘플링으로 오목 폴리곤까지 포함해 겹침 면적 비율(≥30%)을 검사합니다. */
function polygonAreaXZ(ring: { x: number; z: number }[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j].x * ring[i].z - ring[i].x * ring[j].z;
  }
  return Math.abs(a) * 0.5;
}

const LOD2_OVERLAP_RATIO = 0.3;
const LOD2_OVERLAP_GRID = 7;

function hasAreaOverlappingFootprint(
  grid: FootprintGrid,
  footprints: PlateauFootprintXZ[],
  areas: number[],
  seenStamp: Uint32Array,
  stamp: number,
  ring: { x: number; z: number }[],
  area: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
): boolean {
  if (area <= 1e-4) return false;
  const x0 = Math.floor(minX / FP_GRID_CELL_M);
  const x1 = Math.floor(maxX / FP_GRID_CELL_M);
  const z0 = Math.floor(minZ / FP_GRID_CELL_M);
  const z1 = Math.floor(maxZ / FP_GRID_CELL_M);
  for (let gx = x0; gx <= x1; gx++) {
    for (let gz = z0; gz <= z1; gz++) {
      const list = grid.cells.get(fpCellKey(gx, gz));
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        if (seenStamp[f] === stamp) continue;
        seenStamp[f] = stamp;
        const fp = footprints[f];
        const ix0 = Math.max(minX, fp.minX);
        const ix1 = Math.min(maxX, fp.maxX);
        const iz0 = Math.max(minZ, fp.minZ);
        const iz1 = Math.min(maxZ, fp.maxZ);
        if (ix1 <= ix0 || iz1 <= iz0) continue;

        const minArea = Math.min(area, areas[f]);
        if (minArea <= 1e-4) continue;
        const boxArea = (ix1 - ix0) * (iz1 - iz0);
        if (boxArea < minArea * LOD2_OVERLAP_RATIO) continue;

        const total = LOD2_OVERLAP_GRID * LOD2_OVERLAP_GRID;
        const cellArea = boxArea / total;
        const needed = Math.ceil((minArea * LOD2_OVERLAP_RATIO) / cellArea);
        if (needed > total) continue;

        const dx = (ix1 - ix0) / LOD2_OVERLAP_GRID;
        const dz = (iz1 - iz0) / LOD2_OVERLAP_GRID;
        let both = 0;
        let remaining = total;
        for (let sx = 0; sx < LOD2_OVERLAP_GRID; sx++) {
          const px = ix0 + (sx + 0.5) * dx;
          for (let sz = 0; sz < LOD2_OVERLAP_GRID; sz++) {
            const pz = iz0 + (sz + 0.5) * dz;
            if (pointInRingXZ(px, pz, ring) && pointInRingXZ(px, pz, fp.ring)) {
              both++;
              if (both >= needed) return true;
            }
            remaining--;
            if (both + remaining < needed) break;
          }
          if (both + remaining < needed) break;
        }
      }
    }
  }
  return false;
}

function footprintAt(tile: DecodedP3d1Tile, b: number, dx: number, dz: number): Omit<PlateauFootprintXZ, 'cx' | 'cz'> | null {
  const k0 = tile.fpStart[b], k1 = tile.fpStart[b + 1];
  if (k1 - k0 < 3) return null;
  const o = { ring: [] as { x: number; z: number }[], minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let k = k0; k < k1; k++) {
    const x = dx + tile.fpCoords[k * 2], z = dz + tile.fpCoords[k * 2 + 1];
    if (x < o.minX) o.minX = x;
    if (x > o.maxX) o.maxX = x;
    if (z < o.minZ) o.minZ = z;
    if (z > o.maxZ) o.maxZ = z;
    o.ring.push({ x, z });
  }
  return o;
}

interface Lod2Pick extends Omit<PlateauFootprintXZ, 'cx' | 'cz'> { hash: number; gx: number; gz: number; area: number; topH: number; vertCount: number }

/** 높이(같으면 정점 수) 내림차순으로, 이미 고른 것과 발자국이 30 % 이상 겹치지 않는 LOD2 건물만 남깁니다. */
function acceptLod2<T extends Lod2Pick>(candidates: T[], seen: ReadonlySet<number>): T[] {
  candidates.sort((a, b) => (b.topH - a.topH) || (b.vertCount - a.vertCount));
  const taken = new Set(seen), grid = createFootprintGrid(0), stamps = new Uint32Array(candidates.length);
  const out: T[] = [], fps: PlateauFootprintXZ[] = [], areas: number[] = [];
  candidates.forEach((c, i) => {
    if (taken.has(c.hash)) return;
    if (fps.length && hasAreaOverlappingFootprint(grid, fps, areas, stamps, i + 1, c.ring, c.area, c.minX, c.maxX, c.minZ, c.maxZ)) return;
    const fp: PlateauFootprintXZ = { cx: c.gx, cz: c.gz, minX: c.minX, maxX: c.maxX, minZ: c.minZ, maxZ: c.maxZ, ring: c.ring };
    insertFootprintGrid(grid, fp, fps.length);
    fps.push(fp); areas.push(c.area); taken.add(c.hash); out.push(c);
  });
  return out;
}

/** LOD2 타일들에서 앱이 실제로 놓는 건물의 발자국(중심 기준 m). 건물 타일을 미리 구울 때 가려지는 건물을 가리는 데 씁니다. */
export function lod2Footprints(tiles: DecodedP3d1Tile[], centerLat: number, centerLon: number): PlateauFootprintXZ[] {
  const kx = 111320 * Math.cos((centerLat * Math.PI) / 180), all: Lod2Pick[] = [];
  for (const t of tiles) {
    const dx = (t.tileLon - centerLon) * kx, dz = -(t.tileLat - centerLat) * 111320;
    for (let b = 0; b < t.buildingCount; b++) {
      const fp = footprintAt(t, b, dx, dz), vertCount = t.vertStart[b + 1] - t.vertStart[b];
      if (fp && vertCount > 0) all.push({ ...fp, hash: t.bldHash[b], gx: dx + t.cx[b], gz: dz + t.cz[b], area: polygonAreaXZ(fp.ring), topH: t.topH[b], vertCount });
    }
  }
  return acceptLod2(all, new Set()).map((c) => ({ cx: c.gx, cz: c.gz, minX: c.minX, maxX: c.maxX, minZ: c.minZ, maxZ: c.maxZ, ring: c.ring }));
}

/** 받은 정밀 건물 타일(풀지 않은 것)과 놓을 거리 */
export interface FineTiles { lod3: Uint8Array[]; lod2: Uint8Array[]; lod3M: number; lod2M: number }

/** 관측자 둘레 0~200 m(LOD3) · ~1.6 km(LOD2)의 정밀 건물 타일을 함께 받습니다. 층이 없는 곳이면 바로 `null`. */
export async function fetchFineTiles(lat: number, lon: number, maxRadiusM = PLATEAU_LOD2_RADIUS_M, signal?: AbortSignal): Promise<FineTiles | null> {
  const avail = await hasCustomBldg3dAt(lat, lon);
  if (signal?.aborted || (!avail.lod2 && !avail.lod3)) return null;
  const get = async (lod: 2 | 3, radiusM: number, zoom: number) => (await Promise.all(
    tileListForRadius(lat, lon, radiusM, zoom).map((tc) => fetchCustomBldg3dTile(lod, tc.z, tc.x, tc.y, signal)),
  )).filter((t): t is Uint8Array => !!t?.length);
  const lod3M = Math.min(maxRadiusM, PLATEAU_LOD3_RADIUS_M), lod2M = Math.min(maxRadiusM, PLATEAU_LOD2_RADIUS_M);
  const [lod3, lod2] = await Promise.all([avail.lod3 ? get(3, lod3M, PLATEAU_LOD3_ZOOM) : [], avail.lod2 ? get(2, lod2M, PLATEAU_LOD2_ZOOM) : []]);
  return signal?.aborted || !(lod3.length + lod2.length) ? null : { lod3, lod2, lod3M, lod2M };
}

/** 받은 타일로 정밀 건물 메시와 지도 건물을 가릴 발자국을 만듭니다(C++ 핵이 없을 때의 예비 경로 — 짝은 fine_buildings_bake.h, 규칙을 고치면 함께). */
export async function buildPlateauOverlay(fine: FineTiles | null, centerLat: number, centerLon: number): Promise<PlateauOverlayResult | null> {
  if (!fine) return null;
  const lod3MaxR = fine.lod3M, lod2MaxR = fine.lod2M;
  const [lod3Raw, lod2Raw] = await Promise.all([Promise.all(fine.lod3.map(decodeP3d1TileAsync)), Promise.all(fine.lod2.map(decodeP3d1TileAsync))]);

  const mPerDegLat = 111320.0;
  const mPerDegLon = 111320.0 * Math.cos((centerLat * Math.PI) / 180);

  const posOut: number[] = [];
  const normOut: number[] = [];
  const gndOut: number[] = [];
  const winOut: number[] = [];
  const styleOut: number[] = [];
  const pickBuilder = createPickIndexBuilder();
  const footprints: PlateauFootprintXZ[] = [];
  const lod3Grid = createFootprintGrid(0);
  let lod3SeenStamp = new Uint32Array(0);
  let lod3Stamp = 0;
  const seenHashes = new Set<number>();

  let lod3Count = 0;
  let lod2Count = 0;

  const emitBuilding = (
    tile: DecodedP3d1Tile,
    b: number,
    tileDx: number,
    tileDz: number,
    scaleE: number,
    scaleS: number,
    scaleH: number,
    gx: number,
    gz: number,
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    ring: { x: number; z: number }[],
    isLod3: boolean,
  ) => {
    const hash = tile.bldHash[b];
    const v0 = tile.vertStart[b];
    const v1 = tile.vertStart[b + 1];
    const styleId = tile.styleAndFlags[b] & 3;
    const bWinStart = winOut.length;

    // 건물 내부 각 수직 벽면 구간의 실제 상단 높이(vMax)를 추적해 저층부/단차 벽에서 최상단 창문이 잘리지 않게 행 수를 보정
    interface WallTriSpan {
      winIdx: number;
      planeKey: number;
      uMin: number;
      uMax: number;
      vMin: number;
      vMax: number;
      origRows: number;
    }
    const wallSpans: WallTriSpan[] = [];

    for (let v = v0; v < v1; v += 3) {
      if (v + 2 >= v1) break;
      let triUMin = Infinity, triUMax = -Infinity, triVMin = Infinity, triVMax = -Infinity;
      let triHasWin = true;
      let triNy = 0, triNx = 0, triNz = 0, triEx = 0, triSz = 0;
      let triOrigRows = 0;
      const triWinStart = winOut.length;

      for (let k = 0; k < 3; k++) {
        const vi = v + k;
        const p3 = vi * 3;
        const ex = tileDx + tile.minE + tile.posQ[p3] * scaleE;
        const hy = tile.minH + tile.posQ[p3 + 1] * scaleH;
        const sz = tileDz + tile.minS + tile.posQ[p3 + 2] * scaleS;
        posOut.push(ex, hy, sz);

        let nx = tile.normQ[p3] / 127;
        let ny = tile.normQ[p3 + 1] / 127;
        let nz = tile.normQ[p3 + 2] / 127;
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 1e-4) {
          nx /= nLen; ny /= nLen; nz /= nLen;
        } else {
          nx = 0; ny = 1; nz = 0;
        }
        normOut.push(nx, ny, nz);
        gndOut.push(gx, gz);
        if (k === 0) {
          triNx = nx; triNy = ny; triNz = nz; triEx = ex; triSz = sz;
        }

        const w2 = vi * 2;
        const rawU = tile.wallUV[w2];
        const rawV = tile.wallUV[w2 + 1];
        const cols = tile.wallGrid[w2];
        const rows = tile.wallGrid[w2 + 1];
        if (rawU < 0 || rawV < 0 || cols === 0 || rows === 0) {
          winOut.push(-1, -1, 0, 0);
          triHasWin = false;
        } else {
          const uM = rawU * 0.1;
          const vM = rawV * 0.1;
          winOut.push(uM, vM, cols, rows);
          if (uM < triUMin) triUMin = uM;
          if (uM > triUMax) triUMax = uM;
          if (vM < triVMin) triVMin = vM;
          if (vM > triVMax) triVMax = vM;
          triOrigRows = rows;
        }
        styleOut.push(styleId);
      }

      if (triHasWin && Math.abs(triNy) <= 0.5 && triOrigRows > 0) {
        const pDot = Math.round((triEx * triNx + triSz * triNz) * 2);
        const planeKey = ((Math.round(triNx * 16) + 32) << 20) ^ ((Math.round(triNz * 16) + 32) << 12) ^ (pDot & 0xfff);
        wallSpans.push({
          winIdx: triWinStart,
          planeKey,
          uMin: triUMin,
          uMax: triUMax,
          vMin: triVMin,
          vMax: triVMax,
          origRows: triOrigRows,
        });
      }
    }

    // 같은 벽 평면(planeKey)끼리 묶고 가로(u) 4m 버킷으로 좁혀 수직 연결 상단(sectionTopV)을 빠르게 계산 (기존 O(T²) → 근사 O(T))
    if (wallSpans.length > 0 && winOut.length > bWinStart) {
      const byPlane = new Map<number, WallTriSpan[]>();
      for (let s = 0; s < wallSpans.length; s++) {
        const sp = wallSpans[s];
        let list = byPlane.get(sp.planeKey);
        if (!list) {
          list = [];
          byPlane.set(sp.planeKey, list);
        }
        list.push(sp);
      }
      const U_BIN_M = 4.0;
      for (const bucket of byPlane.values()) {
        if (bucket.length === 1) {
          const cur = bucket[0];
          const safeRows = Math.min(cur.origRows, Math.floor(Math.max(0, cur.vMax - 0.18) / WINDOW_CELL_M));
          if (safeRows !== cur.origRows) {
            const wi = cur.winIdx;
            winOut[wi + 3] = safeRows;
            winOut[wi + 7] = safeRows;
            winOut[wi + 11] = safeRows;
          }
          continue;
        }
        const uBins = new Map<number, WallTriSpan[]>();
        for (let s = 0; s < bucket.length; s++) {
          const sp = bucket[s];
          const b0 = Math.floor(sp.uMin / U_BIN_M);
          const b1 = Math.floor(sp.uMax / U_BIN_M);
          for (let bi = b0; bi <= b1; bi++) {
            let bl = uBins.get(bi);
            if (!bl) {
              bl = [];
              uBins.set(bi, bl);
            }
            bl.push(sp);
          }
        }
        for (const bl of uBins.values()) {
          bl.sort((a, b) => a.vMin - b.vMin);
        }
        for (let s = 0; s < bucket.length; s++) {
          const cur = bucket[s];
          let sectionTopV = cur.vMax;
          const b0 = Math.floor(cur.uMin / U_BIN_M);
          const b1 = Math.floor(cur.uMax / U_BIN_M);
          for (let bi = b0; bi <= b1; bi++) {
            const bl = uBins.get(bi);
            if (!bl) continue;
            for (let o = 0; o < bl.length; o++) {
              const oth = bl[o];
              if (oth.vMin > sectionTopV + 0.45) break;
              if (oth === cur) continue;
              if (oth.uMax > cur.uMin + 0.15 && oth.uMin < cur.uMax - 0.15 && oth.vMax > sectionTopV) {
                sectionTopV = oth.vMax;
              }
            }
          }
          const safeRows = Math.min(cur.origRows, Math.floor(Math.max(0, sectionTopV - 0.18) / WINDOW_CELL_M));
          if (safeRows !== cur.origRows) {
            const wi = cur.winIdx;
            winOut[wi + 3] = safeRows;
            winOut[wi + 7] = safeRows;
            winOut[wi + 11] = safeRows;
          }
        }
      }
    }

    pickBuilder.add(gx, gz, tile.topH[b], tile.botH[b], ring);
    const fpIdx = footprints.length;
    const fpObj: PlateauFootprintXZ = { cx: gx, cz: gz, minX, maxX, minZ, maxZ, ring };
    footprints.push(fpObj);
    if (isLod3) insertFootprintGrid(lod3Grid, fpObj, fpIdx);
    seenHashes.add(hash);
    if (isLod3) lod3Count++;
    else lod2Count++;
  };

  // 1) 0 ~ 200m: LOD3 우선 배치
  const lod3MaxR2 = lod3MaxR * lod3MaxR;
  for (const tile of lod3Raw) {
    if (!tile) continue;
    const tileDx = (tile.tileLon - centerLon) * mPerDegLon;
    const tileDz = -(tile.tileLat - centerLat) * mPerDegLat;
    const scaleE = (tile.maxE - tile.minE) / 65535;
    const scaleS = (tile.maxS - tile.minS) / 65535;
    const scaleH = (tile.maxH - tile.minH) / 65535;

    for (let b = 0; b < tile.buildingCount; b++) {
      const hash = tile.bldHash[b];
      if (seenHashes.has(hash)) continue;
      const gx = tileDx + tile.cx[b];
      const gz = tileDz + tile.cz[b];
      const d2 = gx * gx + gz * gz;
      if (d2 > lod3MaxR2) continue;

      const fp = footprintAt(tile, b, tileDx, tileDz);
      if (!fp) continue;
      const { ring, minX, maxX, minZ, maxZ } = fp;
      if (d2 < 9 || (minX <= 2.5 && maxX >= -2.5 && minZ <= 2.5 && maxZ >= -2.5)) continue;
      if (tile.vertStart[b + 1] <= tile.vertStart[b]) continue;

      emitBuilding(tile, b, tileDx, tileDz, scaleE, scaleS, scaleH, gx, gz, minX, maxX, minZ, maxZ, ring, true);
    }
  }
  lod3SeenStamp = new Uint32Array(footprints.length);

  // 2) 0 ~ 1.6km: LOD2 후보를 모은 뒤 높이(동률 시 정점 수) 내림차순으로 정렬해
  //    발자국 겹침 면적 비율(≥30%) 기준으로 중복을 제거하면서 더 높고 정밀한 본 건물을 남깁니다.
  interface Lod2Candidate {
    tile: DecodedP3d1Tile;
    b: number;
    hash: number;
    tileDx: number;
    tileDz: number;
    scaleE: number;
    scaleS: number;
    scaleH: number;
    gx: number;
    gz: number;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    ring: { x: number; z: number }[];
    area: number;
    topH: number;
    vertCount: number;
  }
  const lod2Candidates: Lod2Candidate[] = [];
  const lod2MaxR2 = lod2MaxR * lod2MaxR;
  for (const tile of lod2Raw) {
    if (!tile) continue;
    const tileDx = (tile.tileLon - centerLon) * mPerDegLon;
    const tileDz = -(tile.tileLat - centerLat) * mPerDegLat;
    const scaleE = (tile.maxE - tile.minE) / 65535;
    const scaleS = (tile.maxS - tile.minS) / 65535;
    const scaleH = (tile.maxH - tile.minH) / 65535;

    for (let b = 0; b < tile.buildingCount; b++) {
      const hash = tile.bldHash[b];
      if (seenHashes.has(hash)) continue;
      const gx = tileDx + tile.cx[b];
      const gz = tileDz + tile.cz[b];
      const d2 = gx * gx + gz * gz;
      if (d2 > lod2MaxR2) continue;

      const fp = footprintAt(tile, b, tileDx, tileDz);
      if (!fp) continue;
      const { ring, minX, maxX, minZ, maxZ } = fp;
      if (d2 < 9 || (minX <= 2.5 && maxX >= -2.5 && minZ <= 2.5 && maxZ >= -2.5)) continue;

      const v0 = tile.vertStart[b];
      const v1 = tile.vertStart[b + 1];
      if (v1 <= v0) continue;

      // 이미 LOD3로 배치된 건물과 발자국이 겹치는 경우도 중복 방지 (64m 공간 그리드)
      if (lod3Grid.cells.size > 0) {
        lod3Stamp++;
        if (hasOverlappingFootprint(lod3Grid, footprints, lod3SeenStamp, lod3Stamp, ring, gx, gz, minX, maxX, minZ, maxZ)) {
          continue;
        }
      }

      lod2Candidates.push({
        tile,
        b,
        hash,
        tileDx,
        tileDz,
        scaleE,
        scaleS,
        scaleH,
        gx,
        gz,
        minX,
        maxX,
        minZ,
        maxZ,
        ring,
        area: polygonAreaXZ(ring),
        topH: tile.topH[b],
        vertCount: v1 - v0,
      });
    }
  }

  // 높이 순으로 골랐으니, 그릴 때 덩어리로 이어지게 땅 칸 순으로 다시 놓음
  const accepted = acceptLod2(lod2Candidates, seenHashes).sort((p, q) => cellKeyOf(p.gx, p.gz) - cellKeyOf(q.gx, q.gz));
  for (const c of accepted) {
    emitBuilding(c.tile, c.b, c.tileDx, c.tileDz, c.scaleE, c.scaleS, c.scaleH, c.gx, c.gz, c.minX, c.maxX, c.minZ, c.maxZ, c.ring, false);
  }

  const buildingCount = lod3Count + lod2Count;
  if (buildingCount === 0 || posOut.length === 0) return null;
  return {
    mesh: {
      pick: pickBuilder.finish(),
      positions: new Float32Array(posOut),
      normals: new Float32Array(normOut),
      groundPos: new Float32Array(gndOut),
      wallCoords: new Float32Array(winOut),
      styles: new Float32Array(styleOut),
      buildingCount,
      vertexCount: posOut.length / 3,
    },
    footprints,
    lod3Count,
    lod2Count,
  };
}

/** 이 발자국들 가운데 하나라도 겹치는지 묻는 함수(64 m 격자로 좁힘) */
export function footprintOverlapTester(footprints: PlateauFootprintXZ[]): (ring: { x: number; z: number }[], cx: number, cz: number) => boolean {
  const grid = createFootprintGrid(1.5), seenStamp = new Uint32Array(footprints.length);
  footprints.forEach((f, i) => insertFootprintGrid(grid, f, i));
  let stamp = 0;
  return (ring, cx, cz) => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const { x, z } of ring) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    return hasOverlappingFootprint(grid, footprints, seenStamp, ++stamp, ring, cx, cz, minX, maxX, minZ, maxZ);
  };
}

/**
 * PLATEAU 3D 건물이 배치된 발자국과 겹치는 OSM/MVT 건물 요소를 제외합니다.
 * 내측 당김 휴리스틱 없이 무게중심·원본 꼭짓점·변 중점 포함 여부와 변 간 교차를 직접 검사해
 * 도형 구조가 달라도 웬만하면 PLATEAU(LOD2/LOD3)가 우선 보이고 OSM이 숨겨지게 합니다.
 */
export function suppressOverlappingOsmElements(
  elements: OsmBuildingElement[],
  footprints: PlateauFootprintXZ[],
  centerLat: number,
  centerLon: number,
): OsmBuildingElement[] {
  if (footprints.length === 0 || elements.length === 0) return elements;
  const t0 = Date.now();
  const mPerDegLat = 111320.0;
  const mPerDegLon = 111320.0 * Math.cos((centerLat * Math.PI) / 180);
  const overlaps = footprintOverlapTester(footprints);

  const kept: OsmBuildingElement[] = [];
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    const g = el.geometry;
    if (!g || g.length < 3) continue;

    let sx = 0, sz = 0;
    const osmRing: { x: number; z: number }[] = [];
    for (let j = 0; j < g.length; j++) {
      const x = (g[j].lon - centerLon) * mPerDegLon;
      const z = -(g[j].lat - centerLat) * mPerDegLat;
      sx += x; sz += z;
      osmRing.push({ x, z });
    }
    if (!overlaps(osmRing, sx / g.length, sz / g.length)) kept.push(el);
  }
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    console.log(
      `[plateau] suppressOsm=${Date.now() - t0}ms osm=${elements.length}->${kept.length} fp=${footprints.length}`,
    );
  }
  return kept;
}

function concatF32(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** OSM/MVT 병합 메시와 PLATEAU 3D 오버레이 메시를 단일 `BuildingMeshData`로 합칩니다. */
export function mergePlateauIntoBuildingMesh(
  osm: BuildingMeshData | null,
  plateau: BuildingMeshData | null,
): BuildingMeshData | null {
  if (!plateau || plateau.vertexCount === 0) return osm;
  if (!osm || osm.vertexCount === 0) return plateau;

  const osmStyles = osm.styles ?? new Float32Array(osm.vertexCount);
  const pStyles = plateau.styles ?? new Float32Array(plateau.vertexCount);
  const mergedPick: BuildingPickIndex | undefined = concatPickIndex(osm.pick, plateau.pick);

  return {
    pick: mergedPick,
    positions: concatF32(osm.positions, plateau.positions),
    normals: concatF32(osm.normals, plateau.normals),
    groundPos: concatF32(osm.groundPos, plateau.groundPos),
    wallCoords: concatF32(osm.wallCoords, plateau.wallCoords),
    styles: concatF32(osmStyles, pStyles),
    buildingCount: osm.buildingCount + plateau.buildingCount,
    vertexCount: osm.vertexCount + plateau.vertexCount,
    detailEndM: osm.detailEndM,
    partial: osm.partial,
    bridges: osm.bridges,
    tunnelPortals: osm.tunnelPortals,
  };
}
