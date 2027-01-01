/**
 * satelliteBlockLoad.ts — 위성 브릿지 블록의 고도 메시를 점진적으로 불러온다(2026-12-13 · 2027-01-01).
 *
 * 타일은 가운데부터 받는다. PROVISIONAL_WAIT_MS 안에 49장이 다 오면 그대로 쓰고, 늦으면 가운데 5×5 가 모이는 대로 임시 메시를 먼저 보인다.
 * 아직 안 온 바깥 칸은 이미 있는 더 넓은 타일을 늘려 채우므로 절벽이 생기지 않는다. 전체가 오면 `onFull` 로 제자리 교체한다.
 */
import {
  loadProvisionalTerrainMesh, loadRegionalTerrainMesh, waitBlockCenterDem,
  type RegionalBlockSpec, type RegionalTerrainMeshData,
} from '../../utils/terrain/regionalReliefMesh';

const PROVISIONAL_WAIT_MS = 1200;

export async function loadMeshProgressive(
  block: RegionalBlockSpec,
  vertExag: number,
  onFull: (mesh: RegionalTerrainMeshData) => void,
  isWanted?: () => boolean,
): Promise<RegionalTerrainMeshData> {
  const full = loadRegionalTerrainMesh(block, { vertExag, isWanted });
  const late = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), PROVISIONAL_WAIT_MS));
  const first = await Promise.race([full, late(null)]);
  if (first) return first;
  if (isWanted && !isWanted()) return full;
  const center = await Promise.race([full, waitBlockCenterDem(block)]);
  if (typeof center !== 'boolean') return center;
  if (!center || (isWanted && !isWanted())) return full;
  const quick = await loadProvisionalTerrainMesh(block, vertExag);
  if (!quick) return full;
  void full.then(onFull).catch(() => {});
  return quick;
}
