/** terrainCover.ts — 도시 지도(`fetchUrbanMask`)와 도로 중심선을 땅 다듬기(`shapeTerrainRgba`) 입력으로 묶습니다. 두 엔진이 같은 입력을 쓰게 한 곳에서만. */
import type { BuildingCover } from '../terrain/demBuildingFlatten';
import { mvtBridgeLoader, type UrbanMaskResult } from './mvtTiles';
import { loadRoadLines } from './roadLines';

export async function terrainCoverOf(mask: UrbanMaskResult, lat: number, lon: number): Promise<BuildingCover | null> {
  if (!mask.bld) return null;
  return {
    ...mask.bld,
    water: [
      ...(mask.waterHi ? [mask.waterHi] : []),
      ...(mask.water ? [{ size: mask.size, halfM: mask.halfM, data: mask.water }] : []),
    ],
    footprints: mask.footprints,
    pave: mask.pave,
    roads: await loadRoadLines(lat, lon, mvtBridgeLoader),
  };
}
