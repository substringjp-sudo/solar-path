/**
 * satelliteBlockLoad.ts — 위성 브릿지 블록의 고도 메시를 점진적으로 불러온다(2026-12-13).
 *
 * 고도(DEM) 49장 중 한 장이 늦으면 블록 전체가 기다리던 것을 줄인다: 전체 메시를 PROVISIONAL_WAIT_MS 안에 못 받으면,
 * 이미 디코드 캐시에 있는 타일(≥ MIN_CACHED_FRAC)로 임시 메시를 먼저 만들어 보이고, 전체가 도착하면 `onFull` 로 제자리 교체한다.
 * 빠진 칸은 바깥 고리라 가장자리 페이드(edgeFade)에 가려진다.
 */
import {
  REGIONAL_BLOCK_SIDE, assembleCachedDemRgba, loadRegionalTerrainMesh,
  type RegionalBlockSpec, type RegionalTerrainMeshData,
} from '../../utils/terrain/regionalReliefMesh';

const PROVISIONAL_WAIT_MS = 1200;
const MIN_CACHED_FRAC = 0.6;

export async function loadMeshProgressive(
  block: RegionalBlockSpec,
  vertExag: number,
  onFull: (mesh: RegionalTerrainMeshData) => void,
): Promise<RegionalTerrainMeshData> {
  const full = loadRegionalTerrainMesh(block, { vertExag });
  const first = await Promise.race([full, new Promise<null>((r) => setTimeout(() => r(null), PROVISIONAL_WAIT_MS))]);
  if (first) return first;
  const cached = assembleCachedDemRgba(block);
  if (!cached || cached.hitCount < REGIONAL_BLOCK_SIDE * REGIONAL_BLOCK_SIDE * MIN_CACHED_FRAC) return full;
  const quick = await loadRegionalTerrainMesh(block, { vertExag, demRgbaOverride: { w: cached.w, h: cached.h, rgba: cached.rgba } });
  void full.then(onFull).catch(() => {});
  return quick;
}
