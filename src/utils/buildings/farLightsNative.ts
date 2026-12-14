/**
 * farLightsNative.ts — 원거리 건물 불빛·실루엣·가로등 빌드 래퍼.
 * 1안·2안 형태(발자국 폭·지붕 테이퍼·다중 수직 기둥)를 반영하기 위해 JS 빌더를 사용합니다.
 */
import {
  buildFarBuildingLights,
  buildFarRoadLamps,
  buildFarRoadMeshData,
  type FarBuildingLightData,
  type FarRoadMeshData,
  type FarTileData,
} from './farBuildingsLoad';

export async function buildFarLightsAndLampsAsync(
  tiles: Iterable<FarTileData>,
  lat0: number,
  lon0: number,
  opts: {
    floorHeightM?: number;
    maxFloorsPerBldg?: number;
    maxPoints?: number;
    innerM?: number;
    outerM?: number;
    maxLamps?: number;
  } = {},
): Promise<{ lights: FarBuildingLightData | null; lamps: Float32Array | null; roads: FarRoadMeshData | null; raw?: Uint8Array }> {
  const tileArr = Array.isArray(tiles) ? tiles : Array.from(tiles);
  let hasAny = false;
  for (let i = 0; i < tileArr.length; i++) {
    if (
      tileArr[i].picks.length > 0 ||
      (tileArr[i].roadLamps && tileArr[i].roadLamps!.length >= 2) ||
      (tileArr[i].roadSegs && tileArr[i].roadSegs!.length >= 5)
    ) {
      hasAny = true;
      break;
    }
  }
  if (!hasAny) return { lights: null, lamps: null, roads: null };

  return {
    lights: buildFarBuildingLights(tileArr, lat0, lon0, opts),
    lamps: buildFarRoadLamps(tileArr, lat0, lon0, opts),
    roads: buildFarRoadMeshData(tileArr, lat0, lon0),
  };
}
