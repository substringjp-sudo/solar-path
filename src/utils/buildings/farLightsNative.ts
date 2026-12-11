/**
 * farLightsNative.ts — 원거리 건물 불빛·실루엣·가로등의 비동기 C++ 네이티브 빌드 래퍼.
 * 미지원 환경(웹·구버전 네이티브 바이너리)에서는 기존 JS 빌드로 자동 폴백합니다.
 */
import { nativeBuildFarLightsRaw } from '../../../modules/native-bake';
import { FAR_INNER_M, FAR_OUTER_M } from './farBuildings';
import {
  buildFarBuildingLights,
  buildFarRoadLamps,
  unpackFarLightBundle,
  type FarBuildingLightData,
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
): Promise<{ lights: FarBuildingLightData | null; lamps: Float32Array | null; raw?: Uint8Array }> {
  const tileArr = Array.isArray(tiles) ? tiles : Array.from(tiles);
  let bldgCount = 0;
  let lampFloats = 0;
  for (let i = 0; i < tileArr.length; i++) {
    bldgCount += tileArr[i].picks.length;
    const rl = tileArr[i].roadLamps;
    if (rl) lampFloats += rl.length;
  }
  if (bldgCount === 0 && lampFloats < 2) return { lights: null, lamps: null };

  const bldgData = new Float32Array(bldgCount * 5);
  let bi = 0;
  for (let i = 0; i < tileArr.length; i++) {
    const picks = tileArr[i].picks;
    for (let j = 0; j < picks.length; j++) {
      const p = picks[j];
      const b = p.item;
      bldgData[bi++] = b.lat;
      bldgData[bi++] = b.lon;
      bldgData[bi++] = b.heightM;
      bldgData[bi++] = b.minHeightM;
      bldgData[bi++] = p.visibleDeg;
    }
  }
  const lampPairCount = Math.floor(lampFloats / 2);
  const lampData = new Float32Array(lampPairCount * 2);
  let li = 0;
  for (let i = 0; i < tileArr.length; i++) {
    const rl = tileArr[i].roadLamps;
    if (!rl || rl.length < 2) continue;
    const n = Math.floor(rl.length / 2) * 2;
    lampData.set(rl.subarray(0, n), li);
    li += n;
  }

  const raw = await nativeBuildFarLightsRaw({
    bldgCount,
    lampPairCount,
    lat0,
    lon0,
    floorHeightM: opts.floorHeightM,
    maxFloorsPerBldg: opts.maxFloorsPerBldg,
    maxPoints: opts.maxPoints,
    innerM: opts.innerM ?? FAR_INNER_M,
    outerM: opts.outerM ?? FAR_OUTER_M,
    maxLamps: opts.maxLamps,
    bldgData,
    lampData,
  });
  if (raw) {
    const unpacked = unpackFarLightBundle(raw);
    if (unpacked) return { ...unpacked, raw };
  }
  return {
    lights: buildFarBuildingLights(tileArr, lat0, lon0, opts),
    lamps: buildFarRoadLamps(tileArr, lat0, lon0, opts),
  };
}
