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
import { fetchCustomBldg3dTile, hasCustomBldg3dAt } from '../geo/geoTileRouter';
import { tileListForRadius } from './mvtTiles';
import { concatPickIndex, createPickIndexBuilder, type BuildingPickIndex } from './buildingPick';
import type { BuildingMeshData, OsmBuildingElement } from './buildingTiles';

export const PLATEAU_LOD3_RADIUS_M = 200;
export const PLATEAU_LOD2_RADIUS_M = 1000;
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
 * 관측자 위치 기준 0~200m(LOD3) + 200m~1km(LOD2) 구간의 PLATEAU 3D 타일을 병렬 조회해
 * 단일 `BuildingMeshData`와 OSM 억제용 발자국 목록을 반환합니다.
 * 해당 위치에 등록된 `bldg3d` 레이어가 없으면 즉시 `null`을 반환해 오버헤드가 0입니다.
 */
export async function fetchPlateau3dOverlay(
  centerLat: number,
  centerLon: number,
  maxRadiusM = PLATEAU_LOD2_RADIUS_M,
  signal?: AbortSignal,
): Promise<PlateauOverlayResult | null> {
  const avail = await hasCustomBldg3dAt(centerLat, centerLon);
  if (!avail.lod2 && !avail.lod3) return null;
  if (signal?.aborted) return null;

  const lod3MaxR = Math.min(maxRadiusM, PLATEAU_LOD3_RADIUS_M);
  const lod2MaxR = Math.min(maxRadiusM, PLATEAU_LOD2_RADIUS_M);

  const lod3Coords = avail.lod3 ? tileListForRadius(centerLat, centerLon, lod3MaxR, PLATEAU_LOD3_ZOOM) : [];
  const lod2Coords = avail.lod2 ? tileListForRadius(centerLat, centerLon, lod2MaxR, PLATEAU_LOD2_ZOOM) : [];

  const [lod3Raw, lod2Raw] = await Promise.all([
    Promise.all(
      lod3Coords.map(async (tc) => {
        const bytes = await fetchCustomBldg3dTile(3, tc.z, tc.x, tc.y, signal);
        return bytes ? decodeP3d1Tile(bytes) : null;
      }),
    ),
    Promise.all(
      lod2Coords.map(async (tc) => {
        const bytes = await fetchCustomBldg3dTile(2, tc.z, tc.x, tc.y, signal);
        return bytes ? decodeP3d1Tile(bytes) : null;
      }),
    ),
  ]);

  if (signal?.aborted) return null;

  const mPerDegLat = 110574.0;
  const mPerDegLon = 111320.0 * Math.cos((centerLat * Math.PI) / 180);

  const posOut: number[] = [];
  const normOut: number[] = [];
  const gndOut: number[] = [];
  const winOut: number[] = [];
  const styleOut: number[] = [];
  const pickBuilder = createPickIndexBuilder();
  const footprints: PlateauFootprintXZ[] = [];
  const seenHashes = new Set<number>();

  let lod3Count = 0;
  let lod2Count = 0;

  const appendTileBuildings = (tiles: (DecodedP3d1Tile | null)[], maxR: number, isLod3: boolean) => {
    const maxR2 = maxR * maxR;
    for (const tile of tiles) {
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
        if (d2 > maxR2) continue;

        // 관측자 바로 내부(< 3m) 가림 방지
        const fp0 = tile.fpStart[b];
        const fp1 = tile.fpStart[b + 1];
        if (fp1 - fp0 < 3) continue;
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        const ring: { x: number; z: number }[] = [];
        for (let k = fp0; k < fp1; k++) {
          const rx = tileDx + tile.fpCoords[k * 2];
          const rz = tileDz + tile.fpCoords[k * 2 + 1];
          if (rx < minX) minX = rx;
          if (rx > maxX) maxX = rx;
          if (rz < minZ) minZ = rz;
          if (rz > maxZ) maxZ = rz;
          ring.push({ x: rx, z: rz });
        }
        if (d2 < 9 || (minX <= 2.5 && maxX >= -2.5 && minZ <= 2.5 && maxZ >= -2.5)) continue;

        // LOD2 패스에서 이미 LOD3로 배치된 건물과 발자국 중심이 겹치는 경우도 중복 방지
        if (!isLod3 && footprints.length > 0) {
          let dup = false;
          for (let f = 0; f < footprints.length; f++) {
            const fp = footprints[f];
            if (gx >= fp.minX && gx <= fp.maxX && gz >= fp.minZ && gz <= fp.maxZ && pointInRingXZ(gx, gz, fp.ring)) {
              dup = true;
              break;
            }
          }
          if (dup) continue;
        }

        const v0 = tile.vertStart[b];
        const v1 = tile.vertStart[b + 1];
        if (v1 <= v0) continue;

        const styleId = tile.styleAndFlags[b] & 3;
        for (let v = v0; v < v1; v++) {
          const p3 = v * 3;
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

          const w2 = v * 2;
          const rawU = tile.wallUV[w2];
          const rawV = tile.wallUV[w2 + 1];
          const cols = tile.wallGrid[w2];
          const rows = tile.wallGrid[w2 + 1];
          if (rawU < 0 || rawV < 0 || cols === 0 || rows === 0) {
            winOut.push(-1, -1, 0, 0);
          } else {
            winOut.push(rawU * 0.1, rawV * 0.1, cols, rows);
          }
          styleOut.push(styleId);
        }

        pickBuilder.add(gx, gz, tile.topH[b], tile.botH[b], ring);
        footprints.push({ cx: gx, cz: gz, minX, maxX, minZ, maxZ, ring });
        seenHashes.add(hash);
        if (isLod3) lod3Count++;
        else lod2Count++;
      }
    }
  };

  // 1) 0 ~ 200m: LOD3 우선 배치
  appendTileBuildings(lod3Raw, lod3MaxR, true);
  // 2) 0 ~ 1km: LOD3에 없는 건물 + 200m~1km 구간을 LOD2로 채움 (자동 폴백)
  appendTileBuildings(lod2Raw, lod2MaxR, false);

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

/**
 * PLATEAU 3D 건물이 배치된 발자국과 겹치는 OSM/MVT 건물 요소를 제외합니다.
 * OSM 건물의 중심점이 PLATEAU 발자국 내부(±1.5m 여유 AABB)에 들어가거나,
 * 반대로 PLATEAU 중심점이 OSM 발자국 내부에 들어가면 OSM 요소를 숨깁니다.
 */
export function suppressOverlappingOsmElements(
  elements: OsmBuildingElement[],
  footprints: PlateauFootprintXZ[],
  centerLat: number,
  centerLon: number,
): OsmBuildingElement[] {
  if (footprints.length === 0 || elements.length === 0) return elements;
  const mPerDegLat = 110574.0;
  const mPerDegLon = 111320.0 * Math.cos((centerLat * Math.PI) / 180);
  const pad = 1.5;

  const kept: OsmBuildingElement[] = [];
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    const g = el.geometry;
    if (!g || g.length < 3) continue;

    let sx = 0, sz = 0;
    let oMinX = Infinity, oMaxX = -Infinity, oMinZ = Infinity, oMaxZ = -Infinity;
    const osmRing: { x: number; z: number }[] = [];
    for (let j = 0; j < g.length; j++) {
      const x = (g[j].lon - centerLon) * mPerDegLon;
      const z = -(g[j].lat - centerLat) * mPerDegLat;
      sx += x; sz += z;
      if (x < oMinX) oMinX = x;
      if (x > oMaxX) oMaxX = x;
      if (z < oMinZ) oMinZ = z;
      if (z > oMaxZ) oMaxZ = z;
      osmRing.push({ x, z });
    }
    const ocx = sx / g.length;
    const ocz = sz / g.length;

    let overlapped = false;
    for (let f = 0; f < footprints.length; f++) {
      const fp = footprints[f];
      if (oMaxX < fp.minX - pad || oMinX > fp.maxX + pad || oMaxZ < fp.minZ - pad || oMinZ > fp.maxZ + pad) {
        continue;
      }
      if (pointInRingXZ(ocx, ocz, fp.ring) || pointInRingXZ(fp.cx, fp.cz, osmRing)) {
        overlapped = true;
        break;
      }
    }
    if (!overlapped) kept.push(el);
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
    partial: osm.partial,
    bridges: osm.bridges,
    tunnelPortals: osm.tunnelPortals,
  };
}
