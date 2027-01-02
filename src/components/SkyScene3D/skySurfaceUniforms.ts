import { FAR_CITY_LOAD, farEyeIsHigh, farPlanEyeM } from '../../utils/buildings/farBuildings';
import { ensureNightPatch, getNightPatch, patchScaleTo, type NightPatch } from '../../utils/buildings/nightRadiance';
import type React from 'react';
import { PixelRatio, Platform } from 'react-native';
import * as THREE from 'three';
import { TONE_CHROMA_ON } from '../../engine/volumetric/skyLight';
import {
  computeSeasonalSnowState,
  computeSurfaceRainWetness,
  mergeBuildingsAsync, promotedFarMeshAsync,
  sceneHeightSampler,
  type LayerState,
  type SkySettings,
} from '../../engine';
import { readyBuildings, type BuildingMeshData } from '../../utils/buildings/buildingTiles'; import { readFarPromotedCache, writeFarPromotedCache, type FarPromoted } from '../../utils/buildings/farPromotedCache';
import type { TerrainFieldHandle } from '../../engine';
import type { FarHorizonFieldHandle } from '../../engine';
import {
  computeNightWindowGlow,
  computeNightWindowRate,
  type BuildingFieldHandle,
} from '../../engine';
import type { SeaPlaneHandle } from '../../engine';
import type { DemPatch } from '../../utils/terrain/demTiles';
import { blockCovers, denseRadiusM } from '../../utils/terrain/demGeometry';
import {
  loadFarBuildings,
  readFarLightDiskCache,
  writeFarLightDiskCache,
  type FarBuildingLightData,
  type FarTileData,
} from '../../utils/buildings/farBuildingsLoad';
import { FAR_PROMOTE_M } from '../../utils/buildings/farStage';
import {
  CITY_REF_LOCAL,
  lightAt,
  type CityLightField,
  type NightLights,
} from '../../utils/buildings/cityLightMap';
import { ensureNightLightsForLocation, loadNightLights } from '../../utils/buildings/nightLightsAsset';
import { hasCustomFarCityAt } from '../../utils/geo/geoTileRouter';
import type { VolumetricScene } from '../../engine';
import { autoExposure } from '../../engine';
import type { MetarObs } from '../../utils/weather/metar';
import type { LayerWinds } from '../../utils/weather/weather';
import {
  SOLAR_BEAM_SCALE,
  beamAtAltitude,
  groundLighting,
  type makeAtmosphereParams,
} from '../../utils/weather/atmosphere';
import { getApparentAltitude } from '../../utils/weather/sunsetPhysics';
import { cityTimeScaleOf, publishBuildingPatch, setVolumetricStatus } from '../../engine';
import { useCelestialStore } from '../../store/useCelestialStore';
import { perfBegin, perfEnd, perfSpan } from '../../utils/perf/appPerf';
import { computeSurfaceClimate, applySurfaceClimate } from '../../engine';
import { HAZE_BACKGROUND_AOD } from '../../engine';
import { HAZE_SCALE_HEIGHT_KM } from '../../utils/weather/sunVisibility';
import { getTerrainAerialLut, SKY_GAIN_REF_45 } from '../../engine'; import { updateTerrainSkyDir } from '../../engine/scene/terrainSkyDir';

export interface SkySurfaceUniformsContext {
  cachedSkyMeanRGBRef: React.MutableRefObject<{ r: number; g: number; b: number }>;
  cachedHorizonRGBRef: React.MutableRefObject<{ r: number; g: number; b: number }>;
  sunAltRef: React.MutableRefObject<number>;
  sunAzRef: React.MutableRefObject<number>;
  volRef: React.MutableRefObject<VolumetricScene | null>;
  locationRef: React.MutableRefObject<any>;
  simRef: React.MutableRefObject<any>;
  demPatchRef: React.MutableRefObject<DemPatch | null>;
  demMaskPatchRef: React.MutableRefObject<DemPatch | null>;
  weatherRef: React.MutableRefObject<any>;
  metarRef: React.MutableRefObject<MetarObs | null>;
  terrainFieldRef: React.MutableRefObject<TerrainFieldHandle | null>;
  farHorizonFieldRef: React.MutableRefObject<FarHorizonFieldHandle | null>;
  buildingFieldRef: React.MutableRefObject<BuildingFieldHandle | null>;
  seaPlaneRef: React.MutableRefObject<SeaPlaneHandle | null>;
  skySettingsRef: React.MutableRefObject<SkySettings>;
  cityExpCompRef: React.MutableRefObject<number>;
  lastCityPatchRef: React.MutableRefObject<{ field: TerrainFieldHandle; patch: Float32Array | null } | null>;
  bldCenterRef: React.MutableRefObject<{ lat: number; lng: number }>;
  farLightLoadingRef: React.MutableRefObject<boolean>;
  farLightLocKeyRef: React.MutableRefObject<string>;
  farLightAbortRef: React.MutableRefObject<AbortController | null>;
  farLightTilesRef: React.MutableRefObject<Map<string, FarTileData>>;
  farLightCachedDataRef: React.MutableRefObject<FarBuildingLightData | null>;
  nearBuildingDataRef: React.MutableRefObject<BuildingMeshData | null>;
  farTilesRef: React.MutableRefObject<Map<string, FarTileData>>;
  mergedBuildingRef: React.MutableRefObject<BuildingMeshData | null>;
  demSerialRef: React.MutableRefObject<number>;
  volSettleRef: React.MutableRefObject<number>;
  sceneDirtyRef: React.MutableRefObject<boolean>;
  rendererRef: React.MutableRefObject<any>;
  eyeHeightRef: React.MutableRefObject<number | undefined>;
  getCachedCityField: (lat: number, lon: number) => { field: CityLightField; dir: { x: number; z: number } } | null;
  applyCityLights: (lat: number, lng: number) => void;
  fullLightMap: () => NightLights | null;
  applyFarBuildingLights: (lat: number, lng: number, opts?: { skipSynthetic?: boolean }) => Promise<{ lights: FarBuildingLightData | null; lamps: Float32Array | null; raw?: Uint8Array }>;
  prefetchTallLandmarks: (lat: number, lng: number) => Promise<boolean>;
  applyEye: () => void;
  layerWindsNow: () => LayerWinds;
  requestRender: (frames?: number) => void;
}

export interface SyncDemAndSeaUniformsArgs {
  targetDate: Date;
  overcast: number;
  currentLayers: LayerState;
  atmosphere: ReturnType<typeof makeAtmosphereParams>;
  seaDipDeg: number;
  moonApparentAltRad: number;
  moonAzRad: number;
  moonIrr: { r: number; g: number; b: number } | null;
  moonBeamRadiance: { r: number; g: number; b: number };
}

export function syncDemAndSeaUniformsImpl(
  ctx: SkySurfaceUniformsContext,
  args: SyncDemAndSeaUniformsArgs,
): void {
  const {
    cachedSkyMeanRGBRef,
    cachedHorizonRGBRef,
    sunAltRef,
    sunAzRef,
    volRef,
    locationRef,
    simRef,
    demPatchRef,
    demMaskPatchRef,
    demSerialRef,
    weatherRef,
    metarRef,
    terrainFieldRef,
    eyeHeightRef,
    rendererRef,
    farHorizonFieldRef,
    buildingFieldRef,
    seaPlaneRef,
    skySettingsRef,
    cityExpCompRef,
    lastCityPatchRef,
    bldCenterRef,
    getCachedCityField,
    applyCityLights,
    layerWindsNow,
  } = ctx;

  const {
    targetDate,
    overcast,
    currentLayers,
    atmosphere,
    seaDipDeg,
    moonApparentAltRad,
    moonAzRad,
    moonIrr,
    moonBeamRadiance,
  } = args;

  const sky = cachedSkyMeanRGBRef.current;
  const horizon = cachedHorizonRGBRef.current;
  const beam = beamAtAltitude(sunAltRef.current, 0, atmosphere);
  // 실제 볼륨 하늘의 구름 투과율(cloudDirect)은 흐림·그림자 가시성(uOvercast)에, 연무 포함 직달 투과율(direct)은 지면 직달광에 연결
  const volSun = volRef.current?.surfaceSunTransmittance?.();
  const sunT = volSun ? Math.min(1 - overcast, volSun.direct) : (1 - overcast);
  const diffT = volSun ? volSun.diffuse : 1;
  const effectiveOvercast = Math.max(overcast, 1 - (volSun ? Math.min(1 - overcast, volSun.cloudDirect) : (1 - overcast)));
  const sinAlt = Math.max(0, Math.sin((sunAltRef.current * Math.PI) / 180));
  const direct = (sinAlt * sunT) / Math.PI;
  const surfaceIrr = {
    r: sky.r + beam.r * direct + (moonIrr?.r ?? 0),
    g: sky.g + beam.g * direct + (moonIrr?.g ?? 0),
    b: sky.b + beam.b * direct + (moonIrr?.b ?? 0),
  };
  const sunAzRad = (sunAzRef.current * Math.PI) / 180;
  const sunAltRad = (getApparentAltitude(sunAltRef.current) * Math.PI) / 180;
  const lit = groundLighting(sunAltRef.current, sky, beam, sunT, diffT);

  const volFogExtNow = volRef.current?.surfaceFogExtinctionKm?.() ?? 0;
  const setSharedAtmosUniforms = (u: Record<string, THREE.IUniform>) => {
    u.uMoonAzRad.value = moonAzRad;
    u.uMoonAltRad.value = moonApparentAltRad;
    u.uSunAzRad.value = sunAzRad;
    u.uSunAltRad.value = sunAltRad;
    u.uSunAltDeg.value = sunAltRef.current;
    (u.uHazeRadiance.value as THREE.Vector3).set(horizon.r, horizon.g, horizon.b);
    u.uBeta.value = atmosphere.betaMie;
    if (u.uFogExtKm) u.uFogExtKm.value = volFogExtNow;
    u.uAngstrom.value = atmosphere.angstrom;
    u.uElevScale.value = atmosphere.elevScale;
    if (u.uOzoneDU) u.uOzoneDU.value = atmosphere.ozoneDU;
  };

  const surfaceClimate = computeSurfaceClimate({
    date: targetDate,
    latitude: locationRef.current?.coords?.latitude ?? 37.5665,
    longitude: locationRef.current?.coords?.longitude ?? 126.978,
    obsElevM: simRef.current?.terrain?.observerElevation ?? (demPatchRef.current as { observerElevation?: number } | null)?.observerElevation ?? 0,
    obs: weatherRef.current?.[0] ?? null,
    metar: metarRef.current,
  });

  for (const h of [terrainFieldRef.current, farHorizonFieldRef.current, buildingFieldRef.current]) {
    if (!h) continue;
    const u = h.material.uniforms;
    (u.uSurfaceIrr.value as THREE.Vector3).set(
      lit.surfaceIrr.r + (moonIrr?.r ?? 0),
      lit.surfaceIrr.g + (moonIrr?.g ?? 0),
      lit.surfaceIrr.b + (moonIrr?.b ?? 0),
    );
    (u.uSunRadiance.value as THREE.Vector3).set(lit.sunRadiance.r, lit.sunRadiance.g, lit.sunRadiance.b);
    (u.uMoonRadiance.value as THREE.Vector3).set(
      SOLAR_BEAM_SCALE * moonBeamRadiance.r,
      SOLAR_BEAM_SCALE * moonBeamRadiance.g,
      SOLAR_BEAM_SCALE * moonBeamRadiance.b,
    );
    u.uExposure.value = lit.exposure;
    if (u.uDiagRaw) u.uDiagRaw.value = skySettingsRef.current.diagRawTerrain ? 1 : 0;
    setSharedAtmosUniforms(u);
    if (u.uOvercast) u.uOvercast.value = effectiveOvercast;
    if (u.uFlatGround) u.uFlatGround.value = ((skySettingsRef.current.pixelArtRows ?? 0) > 0 || (skySettingsRef.current.volumetricGroundGrain ?? (Platform.OS === 'web' ? 0 : 1)) > 0) ? 1 : 0;
    applySurfaceClimate(u, surfaceClimate);
  }

  const cityLightsOn = currentLayers.cityLights !== false;
  const locCoords = locationRef.current?.coords;
  const cachedCity = locCoords
    ? getCachedCityField(locCoords.latitude, locCoords.longitude)
    : null;
  const cityField = cachedCity?.field ?? null;
  const localNorm = cityField ? Math.min(1.25, Math.max(0, cityField.local / CITY_REF_LOCAL)) : 0;
  const skyGlow = cityField ? cityField.skyGlow : 0;
  const cityDir = cachedCity ? cachedCity.dir : { x: 0, z: -1 };
  const nightT = Math.max(0, Math.min(1, (2.0 - sunAltRef.current) / 8.0));
  const nightFade = nightT * nightT * (3 - 2 * nightT);
  const cloudBounce = 1.0 + 0.65 * Math.min(1, Math.max(0, effectiveOvercast));
  const expComp = cityExpCompRef.current;
  const tzOffsetHours = useCelestialStore.getState().timezoneOffsetHours ?? (-targetDate.getTimezoneOffset() / 60);
  const localD = new Date(targetDate.getTime() + tzOffsetHours * 3600_000);
  const localHour = localD.getUTCHours() + localD.getUTCMinutes() / 60 + localD.getUTCSeconds() / 3600;
  const cityTimeScale = cityTimeScaleOf(localHour);
  const baseCityTerrainGain = cityLightsOn ? 0.008 * cloudBounce * nightFade * expComp * cityTimeScale : 0;
  const cityTerrainGain = baseCityTerrainGain * skyGlow;
  const cityWallGain = cityLightsOn ? 0.045 * Math.pow(Math.max(0, localNorm), 1.45) * cloudBounce * nightFade * expComp * cityTimeScale : 0;

  // §대기통합2: 지면(지형 · 바다 · 먼 수평선 · 건물) 공기원근 LUT A/B(기본 끔). LUT 는 볼륨 하늘 엔진이 만든 것을 구워 읽음.
  // 엔진 연무 기준 지면 소광: 하늘 · 구름의 hazeP 초과분(volFogExtNow) + 모형이 전제한 맑은 날 기준 연무(HAZE_BACKGROUND_AOD ÷ 연무 척도고도).
  // 하늘은 LUT(AOD≈0.005)만 그리고 그 기준 연무는 노출 · 색 보정에 묻혀 있지만, 지면 공기원근은 눈에 보이는 거리 연무라 따로 더해야 능선이 하늘에 녹습니다(하네스 0.07/km 에서 이음 0.95~0.98).
  const lutFogExtNow = volFogExtNow + HAZE_BACKGROUND_AOD / HAZE_SCALE_HEIGHT_KM;
  let lutAerialTex: THREE.Texture | null = null;
  let lutSkyGain = 0;
  {
    const lutsNow = skySettingsRef.current.terrainLutAerial ? (volRef.current?.atmosphereLuts?.() ?? null) : null;
    const rdr = rendererRef.current;
    if (lutsNow && rdr) {
      const bake = getTerrainAerialLut(rdr);
      const wantEnd = !!skySettingsRef.current.terrainLutSkyEnd;
      bake.update(lutsNow, sunAltRef.current, (simRef.current?.terrain?.observerElevation ?? 0) + (eyeHeightRef.current ?? 2), wantEnd
        ? { wantSkyGain: true, weather: { beta: atmosphere.betaMie, angstrom: atmosphere.angstrom, elevScale: atmosphere.elevScale, ozoneDU: atmosphere.ozoneDU } }
        : {});
      lutAerialTex = bake.texture;
      lutSkyGain = wantEnd ? bake.skyGain : 0;
    }
  }

  if (terrainFieldRef.current) {
    const tf = terrainFieldRef.current;
    // 땅의 불빛은 촘촘한 지도로(없으면 거친 지도). 하늘 · 구름이 받는 넓은 빛은 그대로 거친 지도.
    const groundCity: NightPatch | null = locCoords ? nightPatchOrFetch(locCoords.latitude, locCoords.longitude, ctx) ?? cityField : cityField;
    const nextPatch = groundCity?.patch ?? null;
    if (lastCityPatchRef.current?.field !== tf || lastCityPatchRef.current?.patch !== nextPatch) {
      tf.setCityPatch(nextPatch, groundCity?.n ?? 0, groundCity?.halfKm ?? 0, groundCity?.detail);
      if (tf.material.uniforms.uCityPatchScale) tf.material.uniforms.uCityPatchScale.value = patchScaleTo(cityField, groundCity);
      lastCityPatchRef.current = { field: tf, patch: nextPatch };
      demSerialRef.current += 1;
    }
    const tu = tf.material.uniforms;
    if (tu.uCityTerrainGain) tu.uCityTerrainGain.value = cityTerrainGain;
    if (tu.uCityTimeScale) tu.uCityTimeScale.value = cityTimeScale;
    if (tu.uCityDirXZ?.value) (tu.uCityDirXZ.value as THREE.Vector2).set(cityDir.x, cityDir.z);
    if (tu.uObsElevM) tu.uObsElevM.value = simRef.current?.terrain?.observerElevation ?? 0; for (const su of [tu, farHorizonFieldRef.current?.material.uniforms]) if (su) updateTerrainSkyDir(su, sunAltRef.current, sunAzRef.current, 1 - diffT, atmosphere);
    tf.setLutAerial(!!lutAerialTex, lutAerialTex, lutSkyGain);
    if (tu.uLutHazeSrc) { tu.uLutHazeSrc.value = skySettingsRef.current.terrainLutHazeEngine ? 1.0 : 0.0; tu.uLutFogExtKm.value = lutFogExtNow; }
  }
  // 바다 · 먼 수평선 · 건물도 같은 표(없으면 옛 식)
  for (const h of [seaPlaneRef.current, farHorizonFieldRef.current, buildingFieldRef.current]) {
    const lu = h?.material.uniforms;
    if (!lu?.uUseLutAerial) continue;
    lu.uUseLutAerial.value = lutAerialTex ? 1.0 : 0.0;
    if (lu.uLutSkyGain) lu.uLutSkyGain.value = lutAerialTex ? Math.max(0, lutSkyGain) : 0.0;
    if (lu.uLutHazeSrc) { lu.uLutHazeSrc.value = skySettingsRef.current.terrainLutHazeEngine ? 1.0 : 0.0; lu.uLutFogExtKm.value = lutFogExtNow; }
    if (lutAerialTex) lu.tTerrainAerial.value = lutAerialTex;
  }

  // 표시 경로 D1: 지면 노출을 하늘 표 노출 곡선에 묶음(기본 꺼짐). 45° 에서 옛 값과 같게 정규화.
  {
    // D1+D3: 지면 복사휘도는 atm 단위(낮은 해에서 LUT 보다 skyGain 배 밝음). 하늘 표 노출 비를 그대로 쓰면 그 비를 두 번 빼므로
    // 같은 skyGain 으로 LUT 단위로 되돌린다(화면 곱이라 노출 한 스칼라로 합쳐짐). skyGain 이 없으면(지면 LUT 끝색이 꺼져 있음) 끔.
    const sharedGain = skySettingsRef.current.groundSharedExposure && lutSkyGain > 0
      ? Math.max(1e-3, (autoExposure(sunAltRef.current) / Math.max(1e-6, autoExposure(45))) * (SKY_GAIN_REF_45 / lutSkyGain))
      : 0.0;
    volRef.current?.setToneChroma?.(skySettingsRef.current.toneChroma ? TONE_CHROMA_ON : 0); volRef.current?.setHazeDiag?.(skySettingsRef.current.hazeGlowDiag ?? 0);
    volRef.current?.setSolarSlope?.(skySettingsRef.current.solarSlopeLift ? 0.6 : 0, sunAltRef.current, sunAzRef.current); volRef.current?.setTerrainWave?.(!!skySettingsRef.current.terrainWaveLift);
    for (const h of [terrainFieldRef.current, seaPlaneRef.current, farHorizonFieldRef.current, buildingFieldRef.current]) {
      const su = h?.material.uniforms;
      if (su?.DISP_SHARED_GAIN) su.DISP_SHARED_GAIN.value = sharedGain;
      if (su?.DISP_TONE_CHROMA) su.DISP_TONE_CHROMA.value = skySettingsRef.current.toneChroma ? TONE_CHROMA_ON : 0;   // D4: 하늘(컴포저)과 같은 색도 보존 강도
      if (su?.uLutSeaReflLut) su.uLutSeaReflLut.value = sharedGain > 0 ? 1 : 0;   // 바다 되비침도 하늘과 같은 LUT 하늘로
      if (su?.DISP_TONE_COMPOSER) su.DISP_TONE_COMPOSER.value = sharedGain > 0 ? 1 : 0;   // D2-b: 공유 노출이 켜지면 톤 곡선도 컴포저와 같게
    }
  }

  if (buildingFieldRef.current) {
    const bu = buildingFieldRef.current.material.uniforms;
    if (bu.uCityWallGain) bu.uCityWallGain.value = cityWallGain;
    if (bu.uFlatFacade) bu.uFlatFacade.value = ((skySettingsRef.current.pixelArtRows ?? 0) > 0 || (skySettingsRef.current.volumetricGroundGrain ?? (Platform.OS === 'web' ? 0 : 1)) > 0) ? 1 : 0;
    if (bu.uCityDirXZ?.value) (bu.uCityDirXZ.value as THREE.Vector2).set(cityDir.x, cityDir.z);
    if (bu.uObsElevM) bu.uObsElevM.value = simRef.current?.terrain?.observerElevation ?? 0;
    buildingFieldRef.current.setWindowLighting(
      computeNightWindowRate(localHour),
      computeNightWindowGlow(sunAltRef.current, cityLightsOn, localNorm),
    );
    // 먼 도시 불빛: 지역 빛지도 배율 없이 밤 정도만(시골에서도 멀리 큰 도시는 보임). 점은 위치 바뀔 때만 다시 만듭니다.
    {
      const ct = Math.max(0, Math.min(1, (6.0 - sunAltRef.current) / 10.0));
      buildingFieldRef.current.setCityLightGlow(cityLightsOn ? ct * ct * (3 - 2 * ct) : 0);
      applyCityLights(bldCenterRef.current.lat, bldCenterRef.current.lng);
    }
    const lampT = cityLightsOn ? Math.max(0, Math.min(1, (6.5 - sunAltRef.current) / 7.5)) : 0;
    const lampRegion = 0.25 + 0.75 * Math.max(0, Math.min(1, localNorm));
    const lampTime = 1.0;   // 가로등은 밤새 켜 둠(창문 불빛의 시간대 감쇠 cityTimeScale 을 따르지 않음, 2026-12-17)
    const lampGlow = lampT * lampT * (3 - 2 * lampT) * lampRegion * lampTime;
    const pxRows = skySettingsRef.current.pixelArtRows ?? 0;
    const renderRes = pxRows > 0 ? 1 : Math.max(0.25, Math.min(1, skySettingsRef.current.volumetricRes ?? (Platform.OS === 'web' ? 1.0 : 0.5)));
    const lampPxRatio = pxRows > 0 ? 0.1 : PixelRatio.get() * renderRes;
    buildingFieldRef.current.setLampGlow(lampGlow, lampPxRatio);
    terrainFieldRef.current?.setLampGlow(lampGlow);

    maybeLoadFarBuildingLights(ctx, cityLightsOn);
  }


  const lowWind = layerWindsNow().low;
  const lowWindSpeedMs = Math.max(0, lowWind.speedKmh / 3.6);
  const lowWindToRad = ((lowWind.bearingDeg + 180) * Math.PI) / 180;
  volRef.current?.setWaterWind?.(Math.sin(lowWindToRad), Math.cos(lowWindToRad), lowWindSpeedMs);

  if (seaPlaneRef.current) {
    const u = seaPlaneRef.current.material.uniforms;
    (u.uSurfaceIrr.value as THREE.Vector3).set(surfaceIrr.r, surfaceIrr.g, surfaceIrr.b);
    (u.uSunRadiance.value as THREE.Vector3).set(beam.r * sunT, beam.g * sunT, beam.b * sunT);
    (u.uMoonRadiance.value as THREE.Vector3).set(moonBeamRadiance.r, moonBeamRadiance.g, moonBeamRadiance.b);
    if (u.uSeaDipRad) u.uSeaDipRad.value = (seaDipDeg * Math.PI) / 180;
    u.uSlopeVar.value = 0.003 + 0.00512 * lowWindSpeedMs;
    setSharedAtmosUniforms(u);
  }
}

/** 지금 보이는(또는 받는 중인) 먼 도시를 높은 눈으로 골랐는가(`farPlanEyeM`) */
let farLightHigh = false;
export const farLightPlanIsHigh = (): boolean => farLightHigh;

let farLightForceRefreshKey: string | null = null;

export function markFarLightsForceRefresh(key = '*'): void {
  farLightForceRefreshKey = key;
}

/** 먼 땅 높이를 기다리는 한도(ms). 넘으면 가까운 자료만으로 그리되 저장하지 않아 다음에 다시 받습니다. */
const FAR_DEM_WAIT_MS = 20000;
const TALL_WAIT_MS = 15000;

/** 촘촘한 밤 불빛 지도. 아직 없으면 받기 시작하고, 오면 한 번 다시 그립니다. */
function nightPatchOrFetch(lat: number, lon: number, ctx: Pick<SkySurfaceUniformsContext, 'sceneDirtyRef' | 'requestRender'>): NightPatch | null {
  const p = getNightPatch(lat, lon);
  if (!p) void ensureNightPatch(lat, lon).then((got) => { if (got) { ctx.sceneDirtyRef.current = true; ctx.requestRender(4); } });
  return p;
}

function maybeLoadFarBuildingLights(ctx: SkySurfaceUniformsContext, cityLightsOn: boolean): void {
  const {
    sunAltRef,
    simRef,
    demPatchRef,
    demMaskPatchRef,
    terrainFieldRef,
    buildingFieldRef,
    bldCenterRef,
    farLightLoadingRef,
    farLightLocKeyRef,
    farLightAbortRef,
    farLightTilesRef,
    farLightCachedDataRef,
    nearBuildingDataRef,
    farTilesRef,
    mergedBuildingRef,
    demSerialRef,
    volSettleRef,
    sceneDirtyRef,
    rendererRef,
    eyeHeightRef,
    skySettingsRef,
    applyCityLights,
    fullLightMap,
    applyFarBuildingLights,
    prefetchTallLandmarks,
    applyEye,
    requestRender,
  } = ctx;
  // 낮·박명·밤 구분 없이 원거리 건물 실루엣·도로선·층별 불빛 점 데이터를 자동 로드합니다.
  if (!(!farLightLoadingRef.current && demPatchRef.current && rendererRef.current)) {
    return;
  }
  const center = bldCenterRef.current;
  const hasCenter = Number.isFinite(center.lat) && Number.isFinite(center.lng) && (center.lat !== 0 || center.lng !== 0);
  if (!hasCenter) return;
  const lightLocKey = `${center.lat.toFixed(3)},${center.lng.toFixed(3)}`;
  const wantHigh = farEyeIsHigh(eyeHeightRef.current);
  const levelUp = wantHigh && !farLightHigh;
  if (farLightLocKeyRef.current === lightLocKey && !levelUp) return;
  if (!blockCovers(demPatchRef.current, center.lat, center.lng, denseRadiusM(demPatchRef.current), 0)) return;
  if (!sceneHeightSampler(rendererRef.current, demPatchRef.current, demMaskPatchRef.current)) return;
  const prevFarKey = farLightLocKeyRef.current;
  const prevParts = prevFarKey.split(',');
  const prevLat = prevParts.length === 2 ? Number(prevParts[0]) : NaN;
  const prevLng = prevParts.length === 2 ? Number(prevParts[1]) : NaN;
  const farJumpDistM = Number.isFinite(prevLat) && Number.isFinite(prevLng)
    ? Math.hypot((center.lat - prevLat) * 111320, (center.lng - prevLng) * 111320 * Math.cos((center.lat * Math.PI) / 180))
    : Infinity;
  /** 거의 같은 자리에서 눈만 높아짐: 옛 도시를 보여 주는 동안 다시 고름 */
  const raise = levelUp && farJumpDistM < 2500;
  const forceRefresh = farLightForceRefreshKey === '*' || farLightForceRefreshKey === lightLocKey;
  if (forceRefresh) farLightForceRefreshKey = null;
  // 원거리 야간 불빛·건물 실루엣은 반경 3~40km 범위이므로 2.5km 이내 근거리 이동에서는 기존 데이터를 재사용합니다.
  if (
    !forceRefresh &&
    !raise &&
    farJumpDistM < 2500 &&
    (farLightTilesRef.current.size > 0 || farLightCachedDataRef.current !== null)
  ) {
    return;
  }
  farLightAbortRef.current?.abort();
  const ctl = new AbortController();
  farLightAbortRef.current = ctl;
  farLightLoadingRef.current = true;
  farLightLocKeyRef.current = lightLocKey;
  farLightHigh = wantHigh;
  const cLat = center.lat;
  const cLng = center.lng;
  if ((farLightTilesRef.current.size > 0 || farLightCachedDataRef.current !== null) && (farJumpDistM >= 4000 || (levelUp && !raise))) {
    farLightTilesRef.current = new Map();
    farLightCachedDataRef.current = null;
    void applyFarBuildingLights(cLat, cLng, { skipSynthetic: true });
  } else if (!raise && farLightCachedDataRef.current !== null) {
    farLightCachedDataRef.current = null;
  }
  const freshTiles = raise ? new Map<string, FarTileData>() : farLightTilesRef.current;
  /** 낮은 눈으로 고른 것을 치우고 새로 고른 것으로 바꿈 */
  const swapRaised = () => {
    if (!raise) return;
    farLightTilesRef.current = freshTiles;
    farLightCachedDataRef.current = null;
    void prefetchTallLandmarks(cLat, cLng);   // 초고층 타일도 높은 눈으로 다시
  };
  /** 승격 3D 건물(네트워크로 막 만든 것 또는 디스크 캐시에서 되살린 것)을 가까운 건물·랜드마크와 합쳐 비동기로 반영합니다. */
  const applyPromoted = (promoted: FarPromoted) => {
    if (ctl.signal.aborted || !buildingFieldRef.current) return;
    const nearSnap = nearBuildingDataRef.current;
    void mergeBuildingsAsync(nearSnap, farTilesRef.current, cLat, cLng, undefined, promoted).then(readyBuildings).then((merged) => {
      if (ctl.signal.aborted || !buildingFieldRef.current || nearBuildingDataRef.current !== nearSnap) return;
      mergedBuildingRef.current = merged;
      buildingFieldRef.current.setBuildings(merged);
      const hm = buildingFieldRef.current.heightMap();
      terrainFieldRef.current?.setBuildingHeightMap?.(hm.texture, hm.halfM, hm.deckTexture);
      demSerialRef.current += 1;
      volSettleRef.current = Math.max(volSettleRef.current, 18);
      sceneDirtyRef.current = true;
      requestRender(6);
    }).catch(() => {});
  };
  void (async () => {
    let showedStatus = false;
    const pTotal = perfBegin('원거리불빛:전체');
    try {
      if (!forceRefresh) {
        const pCacheRead = perfBegin('원거리불빛:캐시읽기');
        const [cached, cachedPromoted] = await Promise.all([readFarLightDiskCache(cLat, cLng, wantHigh), readFarPromotedCache(cLat, cLng, wantHigh)]);
        perfEnd(pCacheRead);
        if (ctl.signal.aborted || !buildingFieldRef.current) return;
        if (cached && (cached.lights || cached.lamps)) {
          swapRaised();
          perfSpan('원거리불빛:캐시반영', () => {
            farLightCachedDataRef.current = cached.lights; if (cached.lights) cached.lights.promoted = cachedPromoted; if (cachedPromoted) applyPromoted(cachedPromoted); // 2026-12-17 캐시 경로에도 승격 3D 건물
            farLightLocKeyRef.current = lightLocKey;
            publishBuildingPatch(buildingFieldRef.current, demPatchRef.current, demMaskPatchRef.current);
            buildingFieldRef.current!.setFarBuildingLights(cached.lights);
            buildingFieldRef.current!.setFarLamps(cached.lamps);
            applyCityLights(cLat, cLng);
            applyEye();
          });
          requestRender(4);
          return;
        }
      }

      // DEM 도착 대기 동안 밤 불빛 지도(NLB1)·패치·FAR1 manifest를 병렬 사전 워밍해 직렬 지연을 제거합니다.
      const lightMapPromise = fullLightMap() ? Promise.resolve(fullLightMap()) : loadNightLights().catch(() => null);
      const nightPatchPromise = ensureNightPatch(cLat, cLng).catch(() => null);
      void hasCustomFarCityAt(cLat, cLng).catch(() => null);
      // 먼 땅 높이(60 km)가 오기 전에 타일을 고르면 가까운 자료 밖의 타일이 모두 '땅에 가림'으로 빠져 도시가 몇 km 에서 끊깁니다 — 올 때까지 기다립니다.
      // 저화질(도트) 모드는 먼 땅 높이를 받지 않으므로 기다리지 않습니다(저장도 안 함 — 보통 모드가 잘린 도시를 읽지 않게).
      const farDemWaitMs = (skySettingsRef.current.pixelArtRows ?? 0) > 0 ? 0 : FAR_DEM_WAIT_MS;
      const farDemReady = () => Boolean(demMaskPatchRef.current && blockCovers(demMaskPatchRef.current, cLat, cLng, 0, 0));
      for (let w = 0; w < farDemWaitMs && !farDemReady() && !ctl.signal.aborted; w += 80) await new Promise(r => setTimeout(r, 80));
      if (ctl.signal.aborted || !buildingFieldRef.current || !rendererRef.current || !demPatchRef.current) return;
      const lightMap = fullLightMap() ?? (await lightMapPromise);
      if (ctl.signal.aborted || !buildingFieldRef.current || !rendererRef.current || !demPatchRef.current) return;
      const planComplete = farDemReady();
      const patch = demPatchRef.current;
      const maskPatch = demMaskPatchRef.current;
      const sample = sceneHeightSampler(rendererRef.current, patch, maskPatch);
      if (!sample) return;
      const eye = farPlanEyeM(sample(0, 0) ?? simRef.current?.terrain?.observerElevation ?? 0, wantHigh);
      let waveShown = false;
      const pLoadTiles = perfBegin('원거리불빛:타일로딩');
      const baseFarLoadOpts = {
        lat: cLat,
        lon: cLng,
        eyeM: eye,
        sample,
        existing: freshTiles,
        ...FAR_CITY_LOAD,
        maxTiles: Platform.OS === 'web' ? 128 : 96,
        promoteComplex3DMaxDistM: FAR_PROMOTE_M,
        keepTile: lightMap ? (la: number, lo: number) => lightAt(lightMap, la, lo) >= 0.008 : undefined,
        concurrency: Platform.OS === 'web' ? 6 : 4,
        fetchConcurrency: Platform.OS === 'web' ? 12 : 10,
        shouldPause: () => useCelestialStore.getState().isGestureBlocked,
        signal: ctl.signal,
      };
      let loadRes = await loadFarBuildings({
        ...baseFarLoadOpts,
        forceRefresh,
        onProgress: (p) => {
          if (ctl.signal.aborted) return;
          // 새로 받을 타일이 있을 때만 불립니다 — 전부 읽어 둔 것이면 '준비 중'을 띄우지 않습니다.
          showedStatus = true;
          setVolumetricStatus({ farLightsLoading: true, farLightsProgress: { done: p.tilesReceived ?? p.tilesDone, total: p.tilesTotal } });
          if (!buildingFieldRef.current) return;
          if (useCelestialStore.getState().isGestureBlocked) return;
          // 가까운 타일부터 오므로 12타일이 오면 한 번만 먼저 보이고(1~3 km 공백 방지), 나머지는 다 온 뒤 한 번에 만듭니다.
          if (!raise && !waveShown && p.tilesDone >= 12 && p.tilesDone < p.tilesTotal) {
            publishBuildingPatch(buildingFieldRef.current, patch, maskPatch);
            waveShown = true;
            const pWave = perfBegin(`원거리불빛:점진반영(${p.tilesDone}/${p.tilesTotal})`);
            void applyFarBuildingLights(cLat, cLng, { skipSynthetic: true }).then(() => {
              if (ctl.signal.aborted || !buildingFieldRef.current) return;
              applyEye();
              requestRender(3);
            }).finally(() => {
              perfEnd(pWave);
            });
          }
        },
      });
      // 일부 타일이 네트워크 오류·시간 초과로 실패한 경우 실패한 타일만 1회 자동 재시도합니다.
      if (loadRes.failed > 0 && !ctl.signal.aborted && buildingFieldRef.current) {
        await new Promise(r => setTimeout(r, 400));
        if (!ctl.signal.aborted && buildingFieldRef.current) {
          const retryRes = await loadFarBuildings({
            ...baseFarLoadOpts,
            forceRefresh: true,
            onProgress: (p) => {
              if (ctl.signal.aborted) return;
              setVolumetricStatus({ farLightsProgress: { done: p.tilesReceived ?? p.tilesDone, total: p.tilesTotal } });
            },
          });
          loadRes = {
            ...retryRes,
            fetched: loadRes.fetched + retryRes.fetched,
            bytes: loadRes.bytes + retryRes.bytes,
          };
        }
      }
      perfEnd(pLoadTiles);
      let waited = 0;
      while (useCelestialStore.getState().isGestureBlocked && !ctl.signal.aborted && waited < 1500) {
        await new Promise(r => setTimeout(r, 100));
        waited += 100;
      }
      if (ctl.signal.aborted || !buildingFieldRef.current) return;
      swapRaised();
      farLightLocKeyRef.current = lightLocKey;
      const pFinal = perfBegin('원거리불빛:최종반영');
      publishBuildingPatch(buildingFieldRef.current, patch, maskPatch);
      // 입체로 세울 초고층이 정해져야 같은 건물을 윤곽에서 뺄 수 있음. 늦으면 먼저 만들고, 온 뒤 skyScene3DState 가 다시 만듦(저장은 안 함)
      const tallDone = await Promise.race([prefetchTallLandmarks(cLat, cLng), new Promise<boolean>((r) => setTimeout(() => r(false), TALL_WAIT_MS))]);
      if (ctl.signal.aborted || !buildingFieldRef.current) return;
      const promoted = await promotedFarMeshAsync(farTilesRef.current, farLightTilesRef.current, cLat, cLng, nearBuildingDataRef.current);
      if (ctl.signal.aborted || !buildingFieldRef.current) return;
      if (promoted) applyPromoted(promoted);
      const nightPatch = await nightPatchPromise;   // 병렬로 미리 시작한 밤 불빛 패치 수거
      if (!nightPatch && !fullLightMap() && !ctx.getCachedCityField(cLat, cLng)) {
        await ensureNightLightsForLocation(cLat, cLng).catch(() => null);
      }
      if (ctl.signal.aborted || !buildingFieldRef.current) return;
      const tallTiles = farTilesRef.current;
      let built = await applyFarBuildingLights(cLat, cLng);
      // 만드는 동안 온 초고층 타일은 여기서 한 번 더 넣습니다(불러오는 중에는 skyScene3DState 가 따로 만들지 않음).
      if (farTilesRef.current !== tallTiles && !ctl.signal.aborted) built = await applyFarBuildingLights(cLat, cLng);
      perfEnd(pFinal);
      if (ctl.signal.aborted || !buildingFieldRef.current) return;
      if (farLightAbortRef.current === ctl) farLightLoadingRef.current = false;
      applyCityLights(cLat, cLng);
      applyEye();
      requestRender(4);
      // 일부 타일이 실패하거나 잘린 결과는 디스크 캐시에 쓰지 않아 깨진 도시가 영구 고정되는 것을 막습니다.
      if (loadRes.failed === 0 && !loadRes.truncated && planComplete && tallDone && nightPatch) {
        void (async () => {
          const pCacheWrite = perfBegin('원거리불빛:캐시쓰기');
          try {
            await Promise.all([writeFarLightDiskCache(cLat, cLng, wantHigh, built.lights, built.lamps, built.raw), writeFarPromotedCache(cLat, cLng, wantHigh, promoted)]);
          } finally {
            perfEnd(pCacheWrite);
          }
        })();
      } else if (__DEV__) {
        console.warn(`[FarLights] 부분 실패(failed=${loadRes.failed}, truncated=${loadRes.truncated}) — 디스크 캐시 저장 건너뜀`);
      }
    } catch (e) {
      if (farLightAbortRef.current === ctl && farLightLocKeyRef.current === lightLocKey) {
        farLightLocKeyRef.current = '';
      }
      if (__DEV__) console.warn('[FarLights] 불빛 타일 읽기 실패', e);
    } finally {
      perfEnd(pTotal);
      if (farLightAbortRef.current === ctl) {
        farLightLoadingRef.current = false;
        if (ctl.signal.aborted && farLightLocKeyRef.current === lightLocKey) {
          farLightLocKeyRef.current = '';
        }
        if (showedStatus) setVolumetricStatus({ farLightsLoading: false, farLightsProgress: null });
      }
    }
  })();
}

export function clearFarLightsIfStale(
  c: Pick<SkySurfaceUniformsContext, 'farLightLocKeyRef' | 'farLightAbortRef' | 'farLightTilesRef' | 'farLightCachedDataRef' | 'farLightLoadingRef' | 'buildingFieldRef'>,
  key: string,
  preserveTiles = false,
): void {
  if (
    c.farLightLocKeyRef.current !== key &&
    (c.farLightLocKeyRef.current || c.farLightLoadingRef.current || c.farLightTilesRef.current.size > 0 || c.farLightCachedDataRef.current)
  ) {
    c.farLightAbortRef.current?.abort();
    if (!preserveTiles) {
      c.farLightTilesRef.current = new Map();
      c.buildingFieldRef.current?.setFarBuildingLights(null);
      c.buildingFieldRef.current?.setFarLamps(null);
    }
    c.farLightCachedDataRef.current = null;
    c.farLightLocKeyRef.current = '';
    c.farLightLoadingRef.current = false;
    setVolumetricStatus({ farLightsLoading: false, farLightsProgress: null });
  }
}

export function clearBuildingsForLocationJump(
  c: Pick<SkySurfaceUniformsContext, 'farLightLocKeyRef' | 'farLightAbortRef' | 'farLightTilesRef' | 'farLightCachedDataRef' | 'farLightLoadingRef' | 'buildingFieldRef' | 'terrainFieldRef' | 'bldCenterRef' | 'requestRender'> & {
    tallPrefetchAbortRef: React.MutableRefObject<AbortController | null>;
    farAbortRef: React.MutableRefObject<AbortController | null>;
    farTilesRef: React.MutableRefObject<Map<string, FarTileData>>;
    farLocKeyRef: React.MutableRefObject<string>;
    nearBuildingDataRef: React.MutableRefObject<any>;
    mergedBuildingRef: React.MutableRefObject<any>;
    sceneDirtyRef: React.MutableRefObject<boolean>;
  },
  lat: number,
  lng: number,
  preserveFarTiles = false,
): void {
  c.tallPrefetchAbortRef.current?.abort();
  c.farAbortRef.current?.abort();
  c.farTilesRef.current = new Map();
  c.farLocKeyRef.current = '';
  clearFarLightsIfStale(c, '__jump__', preserveFarTiles);
  c.nearBuildingDataRef.current = null;
  c.mergedBuildingRef.current = null;
  c.buildingFieldRef.current?.setBuildings(null);
  c.buildingFieldRef.current?.setLamps(null);
  c.buildingFieldRef.current?.setStreetProps(null);
  c.terrainFieldRef.current?.setBuildingHeightMap?.(null);
  c.bldCenterRef.current = { lat, lng };
  c.sceneDirtyRef.current = true;
  c.requestRender(2);
}
