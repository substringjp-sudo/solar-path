/**
 * telephotoSector.ts — 망원 줌(teleX >= 4×) 시 카메라가 향하는 부채꼴(화각의 3배) 안쪽의
 * 4 km 밖 원거리 건물을 고해상도 3D 메시로 추가 로드하는 모듈.
 *
 * - 기존 360° 근거리(≤ 4 km) 메시는 건드리지 않고, 3.75 km ~ 10.5 km 부채꼴 오버레이만 별도로 생성합니다.
 * - MVT z14 타일 중 부채꼴과 겹치는 타일만 선택적으로 받아 개수 상한(16,000채) 안에서 가까운 순으로 채웁니다.
 * - `detailZoom` 을 넘겨 먼 건물도 겉보기 거리에 맞춰 지붕 형태·파라펫·옥탑·벽 분할이 살아나게 합니다.
 */
import {
  BUILDING_RADIUS_M,
  buildMergedBuildingGeometry,
  pushMvtBuilding,
  sortElementsByCell,
  type BuildingMeshData,
  type OsmBuildingElement,
} from './buildingTiles';
import { applyLowRiseHeightInference } from './buildingHeightInfer';
import { prepareFarVerts } from './farVerts';
import {
  decodeMvtTile,
  fetchMvtTileRaw,
  tileListForRadius,
  tilePointToLonLat,
  type TileCoord,
} from './mvtTiles';

export const TELE_SECTOR_MIN_ZOOM = 4.0;
export const TELE_SECTOR_EXIT_ZOOM = 3.2;
export const TELE_SECTOR_FOV_MULT = 3.0;
export const TELE_SECTOR_INNER_M = Math.max(1000, BUILDING_RADIUS_M - 250);
export const TELE_SECTOR_OUTER_MAX_M = 10_500;
export const TELE_SECTOR_MAX_BUILDINGS = 16_000;
export const TELE_SECTOR_DEBOUNCE_MS = 220;
export const TELE_BLUR_DELAY_MS = 110;
export const TELE_BLUR_TIMEOUT_MS = 2200;

export interface TeleSectorSpec {
  /** 부채꼴 중심 방위각 (0=북, 90=동, 180=남, 270=서, deg) */
  azDeg: number;
  /** 부채꼴 반폭 (deg). 전체 폭 = 2 * halfWidthDeg ≈ 수평 화각 × 3 */
  halfWidthDeg: number;
  /** 시작 거리 (m, 근거리 4 km 경계와 250 m 겹침) */
  innerM: number;
  /** 최대 거리 (m) */
  outerM: number;
  /** 디테일 계산용 망원 배율 */
  detailZoom: number;
}

const BUILDING_ONLY_LAYERS = new Set(['building']);
const SECTOR_CACHE_MAX = 8;
const sectorCache = new Map<string, BuildingMeshData | null>();

export function angDiffDeg(a: number, b: number): number {
  let d = ((a - b) % 360 + 540) % 360 - 180;
  if (d < -180) d += 360;
  return d;
}

/** 수직 화각과 종횡비에서 수평 화각(deg) 계산 */
export function horizontalFovDeg(vFovDeg: number, aspect: number): number {
  const halfVRad = (Math.max(1, Math.min(130, vFovDeg)) * 0.5 * Math.PI) / 180;
  const halfHRad = Math.atan(Math.tan(halfVRad) * Math.max(0.4, Math.min(3.5, aspect)));
  return (halfHRad * 2 * 180) / Math.PI;
}

/** 현재 카메라 화각과 배율에 맞는 망원 부채꼴 스펙 산출 */
export function computeTeleSectorSpec(
  camAzDeg: number,
  vFovDeg: number,
  aspect: number,
  teleX: number,
): TeleSectorSpec {
  const hFov = horizontalFovDeg(vFovDeg, aspect);
  const halfWidthDeg = Math.max(10, Math.min(45, (hFov * TELE_SECTOR_FOV_MULT) * 0.5));
  const zoomT = Math.max(0, Math.min(1, (teleX - TELE_SECTOR_MIN_ZOOM) / 4.0));
  // 4× 에서 8 km, 8× 이상에서 10.5 km까지 단계적으로 확장
  const outerM = Math.round((8000 + zoomT * (TELE_SECTOR_OUTER_MAX_M - 8000)) / 500) * 500;
  return {
    azDeg: ((camAzDeg % 360) + 360) % 360,
    halfWidthDeg: Math.round(halfWidthDeg),
    innerM: TELE_SECTOR_INNER_M,
    outerM,
    detailZoom: Math.max(1, Math.min(12, Math.round(teleX))),
  };
}

/** 이미 로드된 부채꼴이 현재 카메라 시야를 여유 있게 덮고 있는지 확인 */
export function sectorCoversView(
  loaded: TeleSectorSpec | null,
  camAzDeg: number,
  vFovDeg: number,
  aspect: number,
  teleX: number,
): boolean {
  if (!loaded) return false;
  const halfH = horizontalFovDeg(vFovDeg, aspect) * 0.5;
  const margin = Math.abs(angDiffDeg(camAzDeg, loaded.azDeg)) + halfH;
  if (margin > loaded.halfWidthDeg - 1.5) return false;
  const want = computeTeleSectorSpec(camAzDeg, vFovDeg, aspect, teleX);
  if (want.outerM > loaded.outerM + 500) return false;
  return true;
}

function sectorCacheKey(lat: number, lon: number, spec: TeleSectorSpec): string {
  const azBucket = Math.round(spec.azDeg / 6) * 6;
  const hwBucket = Math.round(spec.halfWidthDeg / 4) * 4;
  return `${lat.toFixed(3)}|${lon.toFixed(3)}|${azBucket}|${hwBucket}|${spec.outerM}|z${Math.round(spec.detailZoom)}`;
}

export function getCachedTeleSector(
  lat: number,
  lon: number,
  spec: TeleSectorSpec,
): { hit: true; mesh: BuildingMeshData | null } | { hit: false } {
  const key = sectorCacheKey(lat, lon, spec);
  if (!sectorCache.has(key)) return { hit: false };
  const mesh = sectorCache.get(key) ?? null;
  sectorCache.delete(key);
  sectorCache.set(key, mesh);
  return { hit: true, mesh };
}

function rememberSector(key: string, mesh: BuildingMeshData | null): void {
  sectorCache.set(key, mesh);
  while (sectorCache.size > SECTOR_CACHE_MAX) {
    const oldest = sectorCache.keys().next().value;
    if (oldest !== undefined) sectorCache.delete(oldest);
    else break;
  }
}

/**
 * 망원 부채꼴(화각 × 3, 3.75 km ~ outerM) 안의 z14 MVT 타일을 받아 고해상도 3D 건물 메시를 생성합니다.
 */
export async function fetchTelephotoSectorBuildings(
  lat: number,
  lon: number,
  spec: TeleSectorSpec,
  signal: AbortSignal,
): Promise<BuildingMeshData | null> {
  const key = sectorCacheKey(lat, lon, spec);
  const cached = getCachedTeleSector(lat, lon, spec);
  if (cached.hit) return cached.mesh;

  const kz = 111320.0;
  const kx = 111320.0 * Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const azRad = (spec.azDeg * Math.PI) / 180;
  const secDirX = Math.sin(azRad);
  const secDirZ = -Math.cos(azRad);
  const cosHalf = Math.cos((spec.halfWidthDeg * Math.PI) / 180);

  const at = (tc: TileCoord, u: number, v: number) => {
    const p = tilePointToLonLat(tc.x, tc.y, tc.z, u, v, 1);
    return { x: (p.lon - lon) * kx, z: -(p.lat - lat) * kz };
  };

  // z14 타일 중 [innerM, outerM] 및 부채꼴 방향과 겹치는 것만 선별
  const allTiles = tileListForRadius(lat, lon, spec.outerM, 14);
  const plan: { tc: TileCoord; distM: number; minDistM: number }[] = [];
  for (let i = 0; i < allTiles.length; i++) {
    const tc = allTiles[i];
    const mid = at(tc, 0.5, 0.5);
    const nw = at(tc, 0, 0);
    const se = at(tc, 1, 1);
    const distM = Math.hypot(mid.x, mid.z);
    const minDistM = Math.hypot(Math.max(nw.x, -se.x, 0), Math.max(nw.z, -se.z, 0));
    const maxDistM = Math.max(
      Math.hypot(nw.x, nw.z),
      Math.hypot(se.x, nw.z),
      Math.hypot(nw.x, se.z),
      Math.hypot(se.x, se.z),
    );
    if (maxDistM < spec.innerM || minDistM > spec.outerM) continue;

    // 타일 반경 각도 여유를 두고 부채꼴 방향 검사
    const tileHalfDiag = Math.hypot(se.x - nw.x, se.z - nw.z) * 0.5;
    const padRad = Math.atan2(tileHalfDiag, Math.max(200, distM));
    const tileCosLimit = Math.cos(Math.min(Math.PI, (spec.halfWidthDeg * Math.PI) / 180 + padRad));
    const invD = 1 / Math.max(1, distM);
    const dot = (mid.x * secDirX + mid.z * secDirZ) * invD;
    if (dot < tileCosLimit) continue;

    plan.push({ tc, distM, minDistM });
  }

  plan.sort((a, b) => a.minDistM - b.minDistM || a.distM - b.distM);
  if (plan.length === 0) {
    rememberSector(key, null);
    return null;
  }

  const rawTiles: Array<{ tc: TileCoord; raw: Uint8Array } | null> = new Array(plan.length).fill(null);
  let nextIdx = 0;
  const worker = async () => {
    while (nextIdx < plan.length && !signal.aborted) {
      const i = nextIdx++;
      const tc = plan[i].tc;
      try {
        const raw = await fetchMvtTileRaw(tc, { signal });
        if (!signal.aborted) rawTiles[i] = { tc, raw };
      } catch {
        // 개별 타일 실패는 무시하고 나머지로 계속 진행
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(plan.length, 10) }, worker));
  if (signal.aborted) return null;

  const elements: OsmBuildingElement[] = [];
  const innerSq = spec.innerM * spec.innerM;
  const outerSq = spec.outerM * spec.outerM;
  const tempEls: OsmBuildingElement[] = [];

  for (let i = 0; i < rawTiles.length; i++) {
    if (signal.aborted) return null;
    if (elements.length >= TELE_SECTOR_MAX_BUILDINGS) break;
    const item = rawTiles[i];
    if (!item) continue;
    if (i > 0 && i % 4 === 0) {
      await new Promise<void>((r) => setTimeout(r, 0));
      if (signal.aborted) return null;
    }
    const { building } = decodeMvtTile(item.raw, BUILDING_ONLY_LAYERS);
    if (!building) continue;
    tempEls.length = 0;
    for (const f of building.features) pushMvtBuilding(item.tc, building.extent, f, tempEls);
    for (let j = 0; j < tempEls.length; j++) {
      const el = tempEls[j];
      const g = el.geometry;
      if (!g || g.length < 3) continue;
      let sx = 0;
      let sz = 0;
      for (let k = 0; k < g.length; k++) {
        sx += (g[k].lon - lon) * kx;
        sz += -(g[k].lat - lat) * kz;
      }
      const cx = sx / g.length;
      const cz = sz / g.length;
      const dSq = cx * cx + cz * cz;
      if (dSq < innerSq || dSq > outerSq) continue;
      const invD = 1 / Math.sqrt(dSq);
      if ((cx * secDirX + cz * secDirZ) * invD < cosHalf) continue;
      elements.push(el);
      if (elements.length >= TELE_SECTOR_MAX_BUILDINGS) break;
    }
  }

  if (signal.aborted) return null;
  if (elements.length === 0) {
    rememberSector(key, null);
    return null;
  }

  applyLowRiseHeightInference(elements);
  const sorted = sortElementsByCell(elements, lat, lon);
  const mesh = buildMergedBuildingGeometry(sorted, lat, lon, spec.outerM, undefined, spec.detailZoom);
  if (signal.aborted) return null;
  if (mesh) {
    mesh.detailEndM = spec.outerM;
    await prepareFarVerts(mesh);
  }
  if (signal.aborted) return null;
  rememberSector(key, mesh);
  return mesh;
}
