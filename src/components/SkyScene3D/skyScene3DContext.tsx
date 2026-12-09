/**
 * skyScene3DContext.tsx — SkyScene3D 의 한 덩어리: GL 문맥 만들기(onContextCreate) — 장면 · 렌더 루프.
 *
 * SkyScene3D.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js --real3d (GL 그리기 경로는 못 봄 — tsc 와 글자 그대로 옮김이 보증).
 */
import { perfSpan, perfMark } from '../../utils/perf/appPerf';
import { instrumentGlCalls } from '../../utils/perf/glCallStats';
import { createStaggeredShaderCompiler } from '../../utils/perf/staggeredShaderCompiler';
import { useCallback } from 'react';
import { PixelRatio } from 'react-native';
import { ExpoWebGLRenderingContext } from 'expo-gl';
import { Renderer } from 'expo-three';
import * as THREE from 'three';
import { localOffsetM } from '../../utils/terrain/geoMove';

import SunCalc from 'suncalc';
import { getMoonPositionPrecise } from '../../utils/astronomy/moonPosition';
import { sunPosition } from '../../utils/astronomy/solarPosition';
import { VOLUMETRIC_SKY_ENABLED, dayOfYearOf, computeSkyAtmosphereMeans, computeMoonGroundLighting, computeTrackingStep, projectCelestialScreenLabels } from '../../engine/scene/SkyScene3DHelpers';
import { createTerrainBands, updateTerrainBands, createGroundPlane, createCompassGroup, updateGroundColors, seaHorizonDipDeg } from '../../engine/scene/TerrainRing';
import { createSun, updateSun, sunDisplayScale, setSunCloudAlpha } from '../../engine/scene/SunMesh';
import { sunVisibility, aerosolOpticsFromObs, displayPeakAt } from '../../utils/weather/sunVisibility';
import { perfStart, perfEnd, perfLog } from '../../utils/perf/perfTrace';
import { markCameraEvent, recordCameraFrame } from '../../utils/perf/cameraPerfTrace';
import { recordAscent } from '../../utils/perf/ascentTrace';
import { createMoonGroup, updateMoonPosition, setMoonCloudAlpha } from '../../engine/scene/MoonMesh';
import { createWaterMask2DTexture } from '../../utils/terrain/waterMask';
import { clearDemCache } from '../../utils/terrain/demTiles';
import { buildCloudShadowTexture, CLOUD_SHADOW_HALF_M } from '../../utils/weather/cloudShadowMap';
import { createTerrainField, updateTerrainFieldEye, FAR_FIELD_FAR_M, FAR_FIELD_RINGS, FIELD_RINGS } from '../../engine/scene/TerrainField';
import { createBuildingField, updateBuildingFieldEye } from '../../engine/scene/BuildingField';
import { cancelNativeBake, nextNativeBakeGen } from '../../../modules/native-bake';
import { createSeaPlane, updateSeaPlaneEye } from '../../engine/scene/SeaPlane';
import { createStarField, updateStarField, computeEquToHorizon, buildPlanetPoints } from '../../engine/scene/StarField';
import { createMilkyWayBand, updateMilkyWay } from '../../engine/scene/MilkyWayBand';
import { ensureNightLightsForLocation, getCachedNightLights } from '../../utils/buildings/nightLightsAsset';
import { getPrehydratedCityLightField } from '../../utils/buildings/cityLightMap';
import type { VolumetricOptions, VolumetricScene } from '../../engine/volumetric/volumetricScene';
import { createResolutionGovernor, volumetricStats } from '../../utils/perf/volumetricGovernor';
import { setVolumetricStatus } from '../../engine/volumetric/volumetricStatus';
import { setSceneExportProvider } from '../../engine/volumetric/sceneExport';
import { CLOUD_DIFFUSE_3D_APP, VOL_REFINE_FRAMES, VOL_REFINE_MAX_MS, layerOpticsNote } from './SkyScene3DTypes';
import { syncDemAndSeaUniformsImpl } from './skySurfaceUniforms';
import { evaluateVolDateSync, buildDayPrewarmBuckets, nextPrewarmBucket } from '../../utils/time/sliderSettle';
import { createCelestialPathsGroup, updateCelestialPaths, setCelestialPathsNow, setCelestialPathsNearFade, NEAR_FADE_INNER_HOURS } from '../../engine/scene/CelestialPathMesh';
import { sampleTimeline, type SampledSky } from '../../utils/weather/skyTimeline';
import { createSceneComposer, assignLayer, DEFAULT_SOFT_SCALE, DEFAULT_BLOOM, LAYER_MID, LAYER_FRONT, LAYER_CELESTIAL, LAYER_TERRAIN_DIST, LAYER_TERRAIN_LIT, type SceneComposerHandle } from '../../engine/scene/SceneComposer';
import { P_FOV_END, cameraPoseForProgress, glVisibleForProgress } from '../../utils/navigation/zoomContinuum';
import { getInterpolatedWeather, type CloudPathData } from '../../utils/weather/weather';
import { representativeTauForObserver } from '../../utils/weather/cloudPresets';
import { WeatherFan, buildSkyColumns, solveColumnOptics, resolveLayerWinds, elevationGrid, layerMeanCover, PLACEHOLDER_WIND_SPEED_KMH, PLACEHOLDER_WIND_BEARING_DEG, type ColumnOptics } from '../../utils/weather/skyColumn';
import { makeAtmosphereParams, skyRadiance, beamAtAltitude, applyTuningUniforms, angularSeparationDeg, setSceneCityLight } from '../../utils/weather/atmosphere';
import { getApparentAltitude } from '../../utils/weather/sunsetPhysics';
import { DEFAULT_TUNING, getTuning } from '../../utils/weather/skyTuning';
import { effectiveMagLimit } from '../../utils/astronomy/moonlight';
import { useCelestialStore } from '../../store/useCelestialStore';
import type { C3 } from './skyScene3DSync';
import { loadVolumetric, loadLiveScene, loadSceneKey, sunDirRayVec } from './skyScene3DShared';

export function useSky3D3(c: C3) {
  const { cachedSkyMeanRGBRef, cachedHorizonRGBRef, sunAltRef, sunAzRef, volRef, locationRef, simRef, demPatchRef, demMaskPatchRef, weatherRef, metarRef, terrainFieldRef, buildingFieldRef, seaPlaneRef, skySettingsRef, cityExpCompRef, lastCityPatchRef, bldCenterRef, farLightLoadingRef, farLightLocKeyRef, farLightAbortRef, farLightTilesRef, farLightCachedDataRef, farLightApplyAtRef, rendererRef, eyeHeightRef, getCachedCityField, applyCityLights, fullLightMap, applyFarBuildingLights, applyEye, layerWindsNow, requestRender, renderedTimeMsRef, predictionRef, layersRef, timelineRef, cachedAtmosphereRef, observerWeather, cachedAtmosphereMsRef, lastSkyMeanSunAltRef, lastSkyMeanSunAzRef, lastSkyMeanAtmosRef, moonGroundCacheRef, groundRef, waterTexRef, terrainBandsRef, sunRef, fovRef, lastCloudOpticsRef, sunDiscRadiusDegRef, moonRef, equToHorizonRef, cachedPlanetPointsRef, cachedPlanetPointsMsRef, getLightEst, cachedMoonMagMsRef, cachedMoonBaseMagRef, cachedMoonMagLimitRef, starBoostOverrideRef, exposureScaleRef, starFieldRef, pixelRatioRef, shutterSRef, milkyWayRef, celestialPathsRef, lastCelestialPathsMsRef, hidePathsForExposureRef, lastCloudWeatherRef, lastCloudSunAltRef, lastCloudSceneMsRef, lastCloudRebuildMsRef, isSlidingRef, cloudRebuildTimerRef, scrubSettleTimerRef, volDrewRef, lastUpdateSubRef, location, cloudShadowKeyRef, cloudShadowTexRef, opticsForLayer, glRef, animFrameRef, isLoopRunningRef, demLoadedKeyRef, demLoadingKeyRef, urbanLoadedKeyRef, buildingLoadedKeyRef, buildingRetryCountRef, prewarmCancelRef, prewarmedDayKeyRef, clearVolBakeDebounce, volBuildSeqRef, volBusyRef, volFailedRef, volHasSceneRef, volPendingRef, volKeyRef, volQualityRef, volSizeRef, volViewRef, lastAppliedTuningRef, lastCityLightValRef, lastVolCityLightRef, layoutSizeRef, glScaleRef, syncGlDrawingBufferSize, bufSizeRef, sceneRef, cameraRef, setBuildingSyncTick, compassGroupRef, waterMaskHandleRef, sceneWidthRef, composerRef, sceneDirtyRef, trackingTargetRef, trackingActiveUntilRef, cameraAzRef, cameraElevRef, onSelectTrackingTargetRef, lastTrackingHudSyncMsRef, setCameraAzimuth, setCameraElevation, remoteViewRef, cameraAzimuthPropRef, cameraElevationPropRef, fovPropRef, zoomProgressRef, aerialAzUnwrappedRef, homeRef, viewCenterOffsetYFracRef, cameraRollRef, eyeCoords, noiseOriginRef, urbanCenterRef, volInteractingRef, nightLightsRef, lastAppliedExposureScaleRef, overrideStartBucketMsRef, volBucketWxRef, volPrewarmBakeKeyRef, metarsRef, volGovRef, volSettleRef, framesToRenderRef, isActiveRef, lastInteractionEndPerfRef, lastVolIsFastRef, volBakeDebounceTimerRef, eyeMovingRef, settleFrameRef, divingAnimFrameRef, volBakeDebounceKeyRef, lastSlidingVolBuildTimeRef, volSceneOriginRef, lastVolContMinRef, lastVolSceneRef, lastVolDateSyncRef, volFreshRef, lastTargetSyncPerfRef, VOL_BAKE_DEBOUNCE_MS, overrideSceneTimeMsRef, targetTimeMsRef, driftAnchorRef, volRefineRef, lastVolContWallMsRef, lastRenderTsRef, urbanSerialRef, demSerialRef, volAccumOnRef, longExpSkipVolRef, volRefineStartRef, accumDirectiveRef, liveAccumRef, activeBatchAccumResolveRef, isSceneReadyRef, viewSizeRef, sunEdgeRef, bottomInsetRef, hideHudOverlayRef, lastLabelUpdateMsRef, pickedTargetRef, pickedViewRef, prevLabelsRef, setCelestialLabels, isSnapshottingRef, prevFrameEndPerfRef, lastUpdateSceneTimeMsRef, lastUpdateSceneWallMsRef, prevCamPoseRef, remoteFramesRef, lastRenderedSceneTimeMsRef, animateRef, setDemRetryTick } = c;
  const syncDemAndSeaUniforms = (args: Parameters<typeof syncDemAndSeaUniformsImpl>[1]) => {
    syncDemAndSeaUniformsImpl({
      cachedSkyMeanRGBRef,
      cachedHorizonRGBRef,
      sunAltRef,
      sunAzRef,
      volRef,
      locationRef,
      simRef,
      demPatchRef,
      demMaskPatchRef,
      weatherRef,
      metarRef,
      terrainFieldRef,
      buildingFieldRef,
      seaPlaneRef,
      skySettingsRef,
      cityExpCompRef,
      lastCityPatchRef,
      bldCenterRef,
      farLightLoadingRef,
      farLightLocKeyRef,
      farLightAbortRef,
      farLightTilesRef,
      farLightCachedDataRef,
      farLightApplyAtRef,
      rendererRef,
      eyeHeightRef,
      getCachedCityField,
      applyCityLights,
      fullLightMap,
      applyFarBuildingLights,
      applyEye,
      layerWindsNow,
      requestRender,
    }, args);
  };

  const updateScene = useCallback((evalDate?: Date) => {
    const tUpdStart = performance.now();
    const targetDate = evalDate || new Date(renderedTimeMsRef.current);
    const predOvercast = predictionRef.current?.factors?.overheadOvercast ?? 0;
    const volSun = volRef.current?.surfaceSunTransmittance?.();
    const sunT = volSun ? Math.min(1 - predOvercast, volSun.direct) : (1 - predOvercast);
    const overcast = Math.max(predOvercast, 1 - sunT);
    const currentLayers = layersRef.current;
    const lat = locationRef.current?.coords?.latitude ?? 37.5;
    const lng = locationRef.current?.coords?.longitude ?? 127.0;

    // 사전 계산된 타임라인이 있으면 **전부 여기서 읽습니다.**
    // 태양 위치·대기·하늘 기둥이 한 번에 나오므로 아래 캐시들이 필요 없습니다.
    const tl = timelineRef.current;
    const sampled: SampledSky | null = tl ? sampleTimeline(tl, targetDate.getTime()) : null;

    if (sampled) {
      sunAltRef.current = sampled.sunAltDeg;
      sunAzRef.current = sampled.sunAzDeg;
    } else {
      // 태양 위치는 가볍고 매 프레임 필요 → 항상 계산
      const sunPos = sunPosition(targetDate, lat, lng);
      sunAltRef.current = (sunPos.altitude * 180) / Math.PI;
      sunAzRef.current = (sunPos.azimuth * 180) / Math.PI + 180;
    }

    const nowMs = Date.now();

    // ── makeAtmosphereParams: 기상/시각 변화 시 즉시 갱신 ───────────────────────
    if (sampled) {
      cachedAtmosphereRef.current = sampled.atmosphere;
    } else {
      const ow = observerWeather();
      const effOptics = ow ? aerosolOpticsFromObs(ow) : null;
      const effAod = effOptics?.aod ?? ow?.aod550;
      const prevAtm = cachedAtmosphereRef.current as (ReturnType<typeof makeAtmosphereParams> & { __aodKey?: number; __sceneMin?: number }) | null;
      const aodKey = Math.round((effAod ?? 0.12) * 200);
      const sceneMin = Math.floor(targetDate.getTime() / 300_000);
      if (!prevAtm || nowMs - cachedAtmosphereMsRef.current > 30_000 || prevAtm.__aodKey !== aodKey || prevAtm.__sceneMin !== sceneMin) {
        const eyeOffsetM = Math.max(0, (eyeHeightRef.current ?? 1.6) - 1.6);
        const nextAtm = makeAtmosphereParams({
          visibilityM: ow?.visibilityObs ?? ow?.visibility,
          humidityPct: ow?.humidity,
          aod550: effAod,
          dustUgM3: ow?.dust,
          pm10: ow?.pm10,
          observerElevM: (simRef.current?.terrain?.observerElevation ?? 0) + eyeOffsetM,
          latitude: lat,
          dayOfYear: dayOfYearOf(targetDate),
        }) as ReturnType<typeof makeAtmosphereParams> & { __aodKey?: number; __sceneMin?: number };
        nextAtm.__aodKey = aodKey;
        nextAtm.__sceneMin = sceneMin;
        cachedAtmosphereRef.current = nextAtm;
        cachedAtmosphereMsRef.current = nowMs;
      }
    }
    const atmosphere = cachedAtmosphereRef.current!;

    // 지면·능선이 **같이 쓰는** 하늘 조도. 몇 방향만 뽑아 평균해도 충분합니다
    // (지면은 방향을 구분해 보지 않고 전부 합쳐 받습니다). 태양 쪽이 훨씬
    // 밝으므로 방위도 같이 훑어야 편향이 없습니다.
    //
    // **코사인 가중이 핵심입니다.** 수평면이 받는 조도는 ∫L·cosθ dΩ 이라
    // 천정 쪽이 크게, 지평선 쪽이 작게 기여합니다. 균등 평균으로 내면
    // 지평선의 노을빛을 과대 반영해 지면이 실제보다 따뜻해집니다.
    // ── skyRadiance 조도 연산(24회 삼각함수 루프) 캐싱 ────────────────────────
    // 태양 고도/방위 또는 대기 파라미터가 0.04° 이상 변했을 때만 무거운 물리 연산 재계산
    const sunMoved =
      Math.abs(sunAltRef.current - lastSkyMeanSunAltRef.current) > 0.04 ||
      Math.abs(sunAzRef.current - lastSkyMeanSunAzRef.current) > 0.04 ||
      atmosphere !== lastSkyMeanAtmosRef.current;

    if (sunMoved) {
      lastSkyMeanSunAltRef.current = sunAltRef.current;
      lastSkyMeanSunAzRef.current = sunAzRef.current;
      lastSkyMeanAtmosRef.current = atmosphere;
      const means = computeSkyAtmosphereMeans(sunAltRef.current, sunAzRef.current, atmosphere);
      cachedSkyMeanRGBRef.current = means.skyMean;
      cachedHorizonRGBRef.current = means.horizonMean;
    }

    // ── 달빛 조명 연산 (공통) ────────────────────────────────────────────────
    const obsElevForMoonM = atmosphere.observerElevM ?? ((simRef.current?.terrain?.observerElevation ?? 0) + Math.max(0, (eyeHeightRef.current ?? 1.6) - 1.6));
    const seaDipDeg = seaHorizonDipDeg(obsElevForMoonM);
    const moonPos = getMoonPositionPrecise(targetDate, lat, lng, obsElevForMoonM);
    const moonIllum = SunCalc.getMoonIllumination(targetDate);
    const mAltDegG = (moonPos.altitude * 180) / Math.PI;
    const mAzDegG = (moonPos.azimuth * 180) / Math.PI + 180;
    const moonApparentAltRad = moonPos.altitude;
    const moonAzRad = (mAzDegG * Math.PI) / 180;
    const moonLit = computeMoonGroundLighting({
      sunAltDeg: sunAltRef.current,
      mAltDeg: mAltDegG,
      mAzDeg: mAzDegG,
      seaDipDeg,
      moonFraction: moonIllum.fraction,
      overcast,
      atmosphere,
      cache: moonGroundCacheRef.current,
    });
    moonGroundCacheRef.current = moonLit.nextCache;
    const moonIrr = moonLit.moonIrr;
    const moonBeamRadiance = moonLit.moonBeamRadiance;
    const tAfterSolarAtm = performance.now();

    if (groundRef.current) {
      updateGroundColors(groundRef.current, sunAltRef.current, overcast, {
        skyMean: cachedSkyMeanRGBRef.current,
        betaMie: atmosphere.betaMie,
        angstrom: atmosphere.angstrom,
        elevScale: atmosphere.elevScale,
        waterTex2D: waterTexRef.current,
        windSpeedMs: layerWindsNow().low.speedKmh / 3.6,
        beam: beamAtAltitude(sunAltRef.current, 0, atmosphere),
        sunTransmittance: sunT,
        sunAzimuthDeg: sunAzRef.current,
        moonAltitudeDeg: mAltDegG,
        moonAzimuthDeg: mAzDegG,
        moonFraction: moonIllum.fraction,
        moonIrradiance: moonIrr,
      });
    }

    // ── DEM 근거리 지형 · 해수면 물빛 · 야간 도시 조명 ─────────────────────────────
    syncDemAndSeaUniforms({
      targetDate, overcast, currentLayers, atmosphere, seaDipDeg,
      moonApparentAltRad, moonAzRad, moonIrr, moonBeamRadiance,
    });
    const tAfterUniforms = performance.now();

    // ── 옛 능선 띠는 DEM 이 실리면 **끕니다** ──────────────────────────────
    //
    // 먼 지형 격자(3~55km)가 같은 자리를 훨씬 촘촘히 그립니다 — 띠는 방위마다
    // 5·15·40km 딱 세 점만 보고, 격자는 96 고리 × 256 살입니다. 껐다 켠 두
    // 장의 차이 화소를 세 보니 DEM 이 있을 때 띠가 이기는 자리가 거의
    // 없습니다 (내륙 0.007% · 바닷가 0% · 높은 곳 0%).
    //
    // ⚠ 그런데 **지우지는 않습니다.** DEM 이 없으면 띠가 유일한 능선
    //   실루엣이고(0.46%), 무엇보다 자료원이 다릅니다 — 띠는 고도 API,
    //   격자는 AWS 타일이라 한쪽이 죽어도 다른 쪽은 살아 있을 수 있습니다.
    //   원반과 같은 규약입니다: 죽은 코드가 아니라 대비책이므로 끕니다.
    //
    // 수치는 tools/shader-preview/verify-bands-need.js 에 못 박혀 있습니다.
    // ── 옛 지면 원반도 같은 규약으로 끕니다 ───────────────────────────────
    //
    // 원반은 DEM 이 있어도 화면의 0.016~0.809% 를 칠하고 있었는데, 그 몫이
    // 두 가지로 갈립니다:
    //
    //   ① 바닷가 4,821화소 — 지형과 해수면 사이의 **구멍**이었습니다.
    //      원반이 뒤에서 메워 주고 있었을 뿐입니다. 해수면 한쪽 겹침
    //      (uShoreOverlapM)으로 구멍 자체를 닫았으니 이제 0 입니다.
    //   ② 산꼭대기 75,742화소 — **하늘을 지면으로 칠하던 것**입니다.
    //      setGroundHorizon 이 원반을 내리는데 카메라도 같이 내려가 서로
    //      지워, 테두리가 고도와 무관하게 −0.191° 에 고정됩니다. 진짜
    //      수평선은 455m 에서 −0.686° 라 그 사이 0.495° 가 가짜 지면이었습니다.
    //      끄면 그 자리가 하늘로 돌아옵니다 — 고치는 것이 아니라 없애는 쪽.
    //
    // ⚠ 껐을 때 하늘에 구멍이 나면 안 됩니다. 원반을 끈 장면에서 지평선
    //   아래인데 아무것도 안 그려진 화소를 세어 못 박아 뒀습니다 —
    //   바닷가 0 · 내륙 3 · 산꼭대기 1,134(화면의 0.108%). 켜 두면 대신
    //   0.495° 짜리 가짜 지평선을 얻으므로 끄는 쪽이 낫습니다.
    //
    //   산꼭대기의 1,134 는 처음에 "해수면 격자가 60km 에서 끝나 76km
    //   수평선에 못 닿는다" 한 가지로 적었는데 **틀렸습니다.** 방위별로
    //   갈라 보니 74% 는 수평선과 무관한 16~22km 밖의 복잡한 실제 해안선을
    //   근거리·광역 격자가 다르게 근사해 생기는 별개의 결함이고, 수평선
    //   문제는 6% 뿐입니다. 그 6% 는 `createConcentricGeometry` 의 꼬리
    //   고리(SeaPlane 의 `SEA_TAIL_*`)로 화소 폭 아래까지 줄였습니다 —
    //   SEA_FAR_M 자체를 늘리면(200km) 기존 고리가 옅어져 되레 나빠집니다.
    //   나머지 74% 는 아직 안 고쳤습니다. 수치는 verify-disc-horizon.js 에.
    //
    // ⚠ 원반에는 내륙 강·호수의 OSM 마스크(uWaterTex2D)가 달려 있습니다.
    //   반경 475m 짜리 128×128 이라 지금도 사실상 안 보이지만(원반이 이기는
    //   화소가 내륙에서 3개), 끄면 **내륙 물의 코드 경로가 사라집니다.**
    //   나중에 강·호수를 그리려면 해수면이나 지형 셰이더에 새로 넣어야 합니다.
    // ⚠ **끄는 것은 그리기뿐입니다 — 원반 객체는 살려 둡니다.** 카메라 높이가
    //   `groundRef.position.y + 1.6` 이라(setGroundHorizon) 원반을 없애면
    //   눈높이가 같이 사라집니다. visible 만 내리면 위치 계산은 그대로입니다.
    const demOn = !!terrainFieldRef.current?.mesh.visible;
    if (groundRef.current) groundRef.current.visible = !demOn;
    if (terrainBandsRef.current) {
      terrainBandsRef.current.group.visible = !demOn;
    }

    if (terrainBandsRef.current && terrainBandsRef.current.group.visible) {
      updateTerrainBands(terrainBandsRef.current, sunAltRef.current, {
        skyMean: cachedSkyMeanRGBRef.current,
        hazeAt: (az: number, elev: number) =>
          skyRadiance(
            elev,
            angularSeparationDeg(az, elev, sunAzRef.current, sunAltRef.current),
            sunAltRef.current,
            atmosphere
          ),
        beam: beamAtAltitude(sunAltRef.current, 0, atmosphere),
        sunTransmittance: sunT,
        betaMie: atmosphere.betaMie,
        angstrom: atmosphere.angstrom,
        elevScale: atmosphere.elevScale,
        moonIrradiance: moonIrr,
      });
    }

    if (sunRef.current) {
      // 원반은 **보이는 자리**(겉보기 고도)에 놓습니다. 앱이 알리는 일몰(기하 −0.833°)은 굴절 34′ 를 담은
      // 관례라, 기하 고도에 그리면 원반이 그보다 2~3분 먼저 수평선 아래로 숨었습니다.
      const sunPlaceAlt = getApparentAltitude(sunAltRef.current);
      const sunScale = sunDisplayScale(fovRef.current, sunPlaceAlt);
      const ow = observerWeather();
      const sunOptics = (ow && aerosolOpticsFromObs(ow)) ?? { aod: 0.12, alpha: 1.3, g: 0.64, omega: 0.95 };
      const eyeOffsetM = Math.max(0, (eyeHeightRef.current ?? 1.6) - 1.6);
      const sunVisBase = sunVisibility(sunPlaceAlt, (simRef.current?.terrain?.observerElevation ?? 0) + eyeOffsetM, sunOptics);
      // 원반 밝기는 하늘과 같은 노출 단위로: 지금 화면 노출(EV · ISO · 셔터 · 측광)이 표 노출의 몇 배인지를 반영.
      const sunVis = { ...sunVisBase, displayPeak: displayPeakAt(sunVisBase, volRef.current?.exposureRel?.() ?? 1) };
      const cloudOcc = (currentLayers.clouds && lastCloudOpticsRef.current)
        ? lastCloudOpticsRef.current.sunTransmittance
        : 1;
      updateSun(sunRef.current, sunAltRef.current, sunAzRef.current, atmosphere, cloudOcc, sunPlaceAlt, sunScale.scale, sunVis, {
        fovDeg: fovRef.current,
        dateMs: targetDate.getTime(),
      });
      sunDiscRadiusDegRef.current = sunScale.radiusDeg;
      if (!currentLayers.sun) sunRef.current.mesh.visible = false;
    }

    if (moonRef.current) {
      updateMoonPosition(moonRef.current, targetDate, lat, lng, {
        atmosphere,
        sunAltDeg: sunAltRef.current,
        fovDeg: fovRef.current,
      });
      moonRef.current.group.visible = currentLayers.moon && moonRef.current.group.visible;
    }

    // ── computeEquToHorizon: targetDate 기준으로 실시간 계산 ───────────────────
    // LST 계산 및 3x3 회전 행렬 구성은 0.001ms 미만의 단순 삼각함수 연산으로,
    // 슬라이더를 움직일 때 실시간으로 지구 자전(별자리 이동)이 자연스럽게 회전합니다.
    computeEquToHorizon(targetDate, lat, lng, equToHorizonRef.current);
    const equToHorizon = equToHorizonRef.current;
    const settings = skySettingsRef.current;

    // ── buildPlanetPoints: 씬 시각 10분 단위 갱신 ────────────────────────────
    const targetTimeMs = targetDate.getTime();
    if (!cachedPlanetPointsRef.current || Math.abs(targetTimeMs - cachedPlanetPointsMsRef.current) > 600_000) {
      cachedPlanetPointsRef.current = buildPlanetPoints(targetDate);
      cachedPlanetPointsMsRef.current = targetTimeMs;
    }

    // ── 달빛·빛지도가 깎아먹는 한계등급: 씬 시각(5분) 또는 기준 등급 변동 시 즉시 갱신 ───
    const lightEstForStars = getLightEst(lat, lng);
    const baseMagLimit = lightEstForStars ? lightEstForStars.magLimit : settings.starMagLimit;
    if (
      Math.abs(targetTimeMs - cachedMoonMagMsRef.current) > 300_000 ||
      Math.abs(baseMagLimit - cachedMoonBaseMagRef.current) > 1e-3
    ) {
      cachedMoonMagLimitRef.current = effectiveMagLimit(baseMagLimit, mAltDegG, moonIllum.fraction);
      cachedMoonMagMsRef.current = targetTimeMs;
      cachedMoonBaseMagRef.current = baseMagLimit;
    }
    // 장노출·노출 배율에 비례해 어두운 한계등급 별까지 드러나도록 보너스 부여
    const liveStarBoost = starBoostOverrideRef.current * Math.max(1, Math.min(2.5, Math.pow(exposureScaleRef.current, 0.45)));
    const exposureMagBonus =
      liveStarBoost > 1
        ? Math.min(2.0, Math.log2(liveStarBoost) * 1.15)
        : 0;
    const liveMagLimit = cachedMoonMagLimitRef.current + exposureMagBonus;

    if (starFieldRef.current) {
      const pxRows = settings.pixelArtRows ?? 0;
      updateStarField(starFieldRef.current, {
        equToHorizon,
        sunAltDeg: sunAltRef.current,
        brightness: settings.starBrightness * liveStarBoost,
        magLimit: liveMagLimit,
        pixelRatio: pixelRatioRef.current,
        pixelArt: pxRows > 0,
        planets: cachedPlanetPointsRef.current,
        showStars: currentLayers.stars,
        showPlanets: currentLayers.planets,
        shutterS: shutterSRef.current,
      });
      starFieldRef.current.points.visible = currentLayers.stars || currentLayers.planets;
    }

    if (milkyWayRef.current) {
      updateMilkyWay(
        milkyWayRef.current,
        equToHorizon,
        sunAltRef.current,
        settings.starBrightness * liveStarBoost,
        liveMagLimit
      );
      milkyWayRef.current.mesh.visible = currentLayers.milkyway;
    }

    // ── updateCelestialPaths: 씬 날짜 변경 또는 1시간 단위 갱신 ──────────────────
    if (celestialPathsRef.current) {
      if (Math.abs(targetTimeMs - lastCelestialPathsMsRef.current) > 3600_000) {
        updateCelestialPaths(celestialPathsRef.current, targetDate, lat, lng, sunAltRef.current, sunAzRef.current);
        lastCelestialPathsMsRef.current = targetTimeMs;
      }
      // 지금 시각·원반 크기는 궤적을 다시 채우지 않아도 매 프레임 맞춥니다(시간 슬라이더를 움직일 때 비움 자리가 태양을 따라가게).
      setCelestialPathsNow(celestialPathsRef.current, targetDate);
      setCelestialPathsNearFade(celestialPathsRef.current, Math.max(NEAR_FADE_INNER_HOURS, (sunDiscRadiusDegRef.current * 2.2) / 15));
      celestialPathsRef.current.containerGroup.visible = currentLayers.paths && !hidePathsForExposureRef.current;
    }
    const tAfterStarsPaths = performance.now();

    // ── 구름 재빌드 조건 ──────────────────────────────────────────────────────
    //
    // 벽시계 시간만으로 조이면 두 가지를 놓칩니다.
    //
    // ① **기상 데이터가 바뀌어도 안 그립니다.** 슬라이더를 끌면
    //    `interpolatedWeather`가 새로 계산되는데, 그게 트리거에 없으면
    //    최대 30초 동안 예전 운량으로 그린 하늘을 보게 됩니다.
    // ② **태양 고도가 정체된 시간대에 멈춥니다.** 고도 변화율은 남중·자정
    //    부근에서 0에 가까우므로, 그 근처를 스크럽하면 `altDelta`가 안 자라
    //    씬 시각이 몇 시간을 건너뛰어도 구름이 그대로입니다.
    //
    // 그래서 **씬 시각**과 **기상 배열 정체성**을 함께 봅니다. 벽시계 조건은
    // 실시간 관측 중 구름이 서서히 흐르게 하는 안전망으로만 남깁니다.
    const weatherChanged = weatherRef.current !== lastCloudWeatherRef.current;
    const altDelta = Math.abs(sunAltRef.current - lastCloudSunAltRef.current);
    const sceneDeltaMin = Math.abs(targetDate.getTime() - lastCloudSceneMsRef.current) / 60000;
    const wallDeltaSec = (nowMs - lastCloudRebuildMsRef.current) / 1000;

    // 타임라인이 있으면 재빌드가 fBm 없이 조명만 다시 계산하는 수준이라
    // 훨씬 촘촘히 갱신해도 됩니다 (씬 시각 1분 = 실제 구름 변화 한 칸).
    const sceneThresholdMin = sampled ? 0.5 : 2;
    if (weatherChanged || sceneDeltaMin > sceneThresholdMin || altDelta > 1.0 || wallDeltaSec > 30) {
      const isScrubbing = isSlidingRef.current || useCelestialStore.getState().isGestureBlocked;

      if (cloudRebuildTimerRef.current) {
        clearTimeout(cloudRebuildTimerRef.current);
        cloudRebuildTimerRef.current = null;
      }
      if (scrubSettleTimerRef.current) {
        clearTimeout(scrubSettleTimerRef.current);
        scrubSettleTimerRef.current = null;
      }

      const executeRebuild = () => {
        rebuildCloudsForDate(targetDate, sampled);
        lastCloudRebuildMsRef.current = Date.now();
        lastCloudSunAltRef.current = sunAltRef.current;
        lastCloudSceneMsRef.current = targetDate.getTime();
        lastCloudWeatherRef.current = weatherRef.current;
      };

      // 볼륨 하늘이 켜진 상태에서 슬라이더를 끄는 중에는 숨겨진 레거시 구름(576방위 fBm + 4096 그림자 맵) 재빌드를 미룹니다.
      if (isSlidingRef.current && volDrewRef.current) {
        cloudRebuildTimerRef.current = setTimeout(executeRebuild, 180);
      } else if (isScrubbing && volDrewRef.current) {
        cloudRebuildTimerRef.current = setTimeout(executeRebuild, 250);
      } else if (isScrubbing && !sampled) {
        cloudRebuildTimerRef.current = setTimeout(executeRebuild, 70);
      } else {
        executeRebuild();
      }
    }
    const tAfterClouds = performance.now();
    lastUpdateSubRef.current = {
      solarAtmMs: tAfterSolarAtm - tUpdStart,
      uniformsMs: tAfterUniforms - tAfterSolarAtm,
      starsPathsMs: tAfterStarsPaths - tAfterUniforms,
      cloudsMs: tAfterClouds - tAfterStarsPaths,
    };
  }, [location]);

  const rebuildCloudsForDate = useCallback((targetDate: Date, sampled?: SampledSky | null) => {
    let builtSamples;
    let builtOptics: ColumnOptics;
    // 성능 로그(2026-12-01): 시간 바꾼 뒤 이 함수가 ~570 ms — 어느 부분인지.
    const tCld0 = performance.now();
    let tCld1 = tCld0;
    if (sampled) {
      builtSamples = sampled.samples;
      builtOptics = sampled.optics;
    } else {
      const fan = new WeatherFan(weatherRef.current ?? [], 0);
      const obs = fan.observerData();
      const { winds: layerWinds } = resolveLayerWinds(obs);
      const driftMinutes = (targetDate.getTime() / 60000) % 1440;
      builtSamples = buildSkyColumns({
        fan,
        driftMinutes,
        windSpeedKmh: PLACEHOLDER_WIND_SPEED_KMH,
        windBearingDeg: PLACEHOLDER_WIND_BEARING_DEG,
        layerWinds,
      });
      builtOptics = solveColumnOptics(builtSamples, sunAzRef.current, sunAltRef.current, layer =>
        representativeTauForObserver(layer, obs)
      );
    }
    tCld1 = performance.now();

    lastCloudOpticsRef.current = builtOptics;

    // ── 땅에 지는 구름 그림자 지도 ─────────────────────────────────────────
    //
    // 하늘의 구름과 **같은 표본 배열**을 읽습니다 (utils/cloudShadowMap).
    // 따로 만들면 하늘의 구름과 땅의 그늘이 서로 다른 구름을 가리킵니다.
    //
    // 구름·해가 안 바뀌면 다시 굽지 않습니다 — 4,096번 조회라 싸지만
    // 매 프레임 할 일은 아닙니다.
    if (!volDrewRef.current) {
      const obsNow = observerWeather();
      const qAngle = (deg: number) =>
        isSlidingRef.current && volDrewRef.current
          ? (Math.round(deg / 2) * 2).toFixed(1)
          : deg.toFixed(1);
      const key = [
        qAngle(sunAltRef.current), qAngle(sunAzRef.current),
        builtSamples.length, layerMeanCover(builtSamples, 'low').toFixed(3),
        layerMeanCover(builtSamples, 'mid').toFixed(3),
        layerMeanCover(builtSamples, 'high').toFixed(3),
      ].join('|');
      if (key !== cloudShadowKeyRef.current) {
        cloudShadowKeyRef.current = key;
        cloudShadowTexRef.current = buildCloudShadowTexture({
          samples: builtSamples,
          azSteps: 24,
          elevs: elevationGrid(),
          sunAltDeg: sunAltRef.current,
          sunAzDeg: sunAzRef.current,
          tauFor: (layer) => opticsForLayer(layer, obsNow).tau,
        }, cloudShadowTexRef.current);
      }
      markCameraEvent('cldRebuild', `cols+optics=${(tCld1 - tCld0).toFixed(0)},shadowTex=${(performance.now() - tCld1).toFixed(0)}${sampled ? ',sampled' : ''}`);
      for (const h of [terrainFieldRef.current, seaPlaneRef.current]) {
        if (!h) continue;
        const cu = h.material.uniforms;
        if (cu.uCloudShadowTex && cloudShadowTexRef.current) {
          cu.uCloudShadowTex.value = cloudShadowTexRef.current;
          cu.uCloudShadowHalfM.value = CLOUD_SHADOW_HALF_M;
          cu.uCloudShadow.value = layersRef.current.clouds ? 1 : 0;
        }
      }
    } else {
      markCameraEvent('cldRebuild', `cols+optics=${(tCld1 - tCld0).toFixed(0)},shadowTex=skip(vol)${sampled ? ',sampled' : ''}`);
    }

    // 태양 원반 차폐
    if (sunRef.current) {
      sunRef.current.material.uniforms.uOcclusion.value = layersRef.current.clouds
        ? builtOptics.sunTransmittance
        : 1;
    }
  }, [location]);

  const onContextCreate = useCallback(async (gl: ExpoWebGLRenderingContext) => {
    perfMark('GL:컨텍스트 받음');
    instrumentGlCalls(gl, 'sky');
    // GL 컨텍스트를 **다시** 받는 경우(앱을 내렸다 올렸을 때, SurfaceTexture 재생성 등):
    // 1) 이전 컨텍스트 루프를 즉시 중단하고
    // 2) 옛 렌더러에 묶여 있던 DEM 패치(demPatchRef)·볼륨 하늘(volRef)·구름 그림자·튜닝 캐시를 모두 비워
    //    새 GL 컨텍스트에서 높이장과 볼륨 하늘이 정상 재생성되게 합니다.
    //    (demPatchRef 나 volRef 가 남으면 loadDemForRef 가 blockCovers 조기 반환으로 새 terrainField 에 패치를
    //     안 꽂아 평면 원반만 남고, volRef 는 죽은 컨텍스트의 텍스처를 반환해 하늘이 검게 됩니다.)
    if (glRef.current && (glRef.current as any).__contextLostRef) {
      (glRef.current as any).__contextLostRef(true);
    }
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = 0;
    }
    isLoopRunningRef.current = false;
    if (rendererRef.current) clearDemCache(rendererRef.current);
    demPatchRef.current = null;
    demMaskPatchRef.current = null;
    demLoadedKeyRef.current = null;
    demLoadingKeyRef.current = null;
    urbanLoadedKeyRef.current = null;
    buildingLoadedKeyRef.current = null;
    buildingRetryCountRef.current = 0;
    cloudShadowTexRef.current = null;
    cloudShadowKeyRef.current = '';
    prewarmCancelRef.current?.();
    prewarmedDayKeyRef.current = '';
    clearVolBakeDebounce();
    ++volBuildSeqRef.current;
    cancelNativeBake(['weather', 'wave', 'canvas', 'buildings', 'dem', 'urban']);
    volRef.current = null;
    volBusyRef.current = false;
    volFailedRef.current = null;
    volHasSceneRef.current = false;
    volPendingRef.current = false;
    volKeyRef.current = '';
    volQualityRef.current = '';
    volSizeRef.current = '';
    volViewRef.current = '';
    lastAppliedTuningRef.current = null;
    lastCityLightValRef.current = -1;
    lastVolCityLightRef.current = -1;
    glRef.current = gl;
    if (layoutSizeRef.current.w > 0 && gl.drawingBufferWidth > 0) {
      glScaleRef.current = gl.drawingBufferWidth / layoutSizeRef.current.w;
    } else if (layoutSizeRef.current.h > 0 && gl.drawingBufferHeight > 0) {
      glScaleRef.current = gl.drawingBufferHeight / layoutSizeRef.current.h;
    } else {
      glScaleRef.current = PixelRatio.get() || 1;
    }
    syncGlDrawingBufferSize(gl);

    const renderer = new Renderer({ gl });
    renderer.setSize(gl.drawingBufferWidth, gl.drawingBufferHeight);
    bufSizeRef.current = `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`;
    renderer.setClearColor(0x000000, 1);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera(
      fovRef.current,
      gl.drawingBufferWidth / gl.drawingBufferHeight,
      0.1,
      1000
    );
    // 지면 위 160cm(1.6 유닛) 사람 눈높이 시점
    camera.position.set(0, 1.6, 0);
    cameraRef.current = camera;

    // 2a. Ground Plane (3D 대지 원반) — 지금은 근거리(0~3km)의 **대비책**입니다.
    // DEM 이 없거나 아직 못 받았을 때, 그리고 3km 밖에서 계속 이 자리를
    // 채웁니다. 아래 2a′ 가 그 위에 실제 지형을 얹습니다.
    const ground = createGroundPlane();
    scene.add(ground);
    assignLayer(ground, LAYER_MID);
    groundRef.current = ground;

    // 2a′. DEM 높이장 근거리 지형 · 해수면 (docs/COASTLINE_PLAN.md).
    //
    // ⚠ **원반보다 나중에** 그립니다 (−0.48 / −0.47 > 원반 −0.5).
    //
    // 처음엔 반대로 짰습니다 — 원반보다 **먼저**(−0.6/−0.55) 두고 "깊이로
    // 겨루니 있는 곳에서는 새 메시가 이긴다"고 적었습니다. 틀렸습니다.
    // 원반은 눈 아래 0.5 에 놓인 **평평한 판**이라, 내려다보는 각 θ 에서
    // 깊이가 `0.5/sin θ` 입니다 — θ=1° 에서 29, θ=7° 에서 4.1. 새 지형과
    // 해수면은 반지름 120~470 의 각도 돔 위에 있으니 **거의 언제나 원반이
    // 더 가깝습니다.** 원반은 depthWrite:false 라 깊이를 안 쓰지만
    // depthTest:true 로 이겨서 **색을 덮어씁니다.**
    //
    // 그래서 실기에서 새 지형이 거의 안 보였습니다: 수평선 바로 아래
    // 얇은 띠(polygonOffset 이 스치는 각에서 크게 밀어 주는 자리)만 남고
    // 나머지는 평평한 원반이었습니다. 사용자가 "내가 선 자리 둘레 땅이
    // 전부 해발 0 처럼 평평하고 물이 고여 있다"고 본 것이 이것입니다.
    // 하네스로 재 보니 원반을 빼는 것만으로 보이는 바다가 675 → 5,307화소
    // (마니산 정상에서는 1,328 → 14,740화소, 띠 0.31° → 8.58°)였습니다.
    //
    // 고침은 순서 하나입니다. 원반이 **먼저** 배경을 칠하고, 새 메시가 그
    // 위에 그립니다. 새 메시가 없거나 버리는 자리(뭍의 물, 3km 밖)에는
    // 원반이 그대로 남아 이어받습니다. 하늘 천체(은하수 −0.6, 해·달
    // −0.55, 별 −0.5)와 원반의 앞뒤는 **건드리지 않습니다** — 그걸 뒤집으면
    // 지평선 아래로 진 해가 땅 위에 뜹니다.
    // ⚠ **격자는 하나입니다** (구조 개편 ②). 예전에는 근거리(0.6m~3km, 줌 13)와
    //   먼 지형(3km~55km, 줌 9) 둘이었고 3km 에서 딱 맞닿았습니다 — 서로 다른
    //   자료로 그려진 하드 이음매였습니다. 이제 한 메시가 발밑부터 55km 까지
    //   맡고, 촘촘한 패치가 보장하는 반지름의 30% 지점부터 가장자리까지
    //   부드럽게 성긴 자료로 넘깁니다.
    //
    //   섞는 폭 0.30 은 훑어서 골랐습니다. 좁히면 나빠집니다 — 섞는 구간의
    //   가짜 기울기가 w'(r)·Δh 인데 두 자료가 10.9m 어긋나므로, 폭이 좁으면
    //   그 어긋남이 한 자리에 몰립니다(0.75 에서 이음매 0.84 → 1.35).
    //
    //   ⚠ 이음매가 **좋아지지는 않습니다** — 두 격자와 비슷합니다(평균 0.838
    //     대 0.818). 얻는 것은 메시가 하나가 되는 것입니다: 자료 경계가
    //     구조적으로 사라지고 드로우 콜이 하나 줄고, 실루엣 정확도는 동률
    //     입니다(절대중앙 0.0872). verify-unified-field.js 참고.
    const terrainField = createTerrainField({
      eyeHeightM: 1.6,
      farM: FAR_FIELD_FAR_M,
      rings: FIELD_RINGS + FAR_FIELD_RINGS,
    });
    terrainField.mesh.renderOrder = -0.48;
    // DEM 이 오기 전엔 발밑 고도를 모르니 uObsElevM 대비책(0m)으로
    // 평평하게 그립니다 — 그 근사가 화면에 잠깐이라도 비치지 않도록,
    // 패치가 실제로 들어올 때까지는 아예 숨겨 둡니다(아래 DEM 요청
    // 이펙트가 켭니다). 그동안은 원반이 그 자리를 이어받습니다.
    terrainField.mesh.visible = false;
    scene.add(terrainField.mesh);
    assignLayer(terrainField.mesh, LAYER_MID);
    // §117 — 지형 거리 판의 쌍둥이(합성기가 구름 해상도로 따로 그림). 보임은 격자를 따라갑니다.
    terrainField.distMesh.visible = false;
    scene.add(terrainField.distMesh);
    assignLayer(terrainField.distMesh, LAYER_TERRAIN_DIST);
    // §129 — 지형 빛 판의 쌍둥이(볼륨 하늘일 때만 합성기가 그림).
    terrainField.litMesh.visible = false;
    scene.add(terrainField.litMesh);
    assignLayer(terrainField.litMesh, LAYER_TERRAIN_LIT);
    // 2026-11-18 가로등 빛 웅덩이(더하기) — 지형·건물 깊이 뒤에.
    terrainField.lampMesh.renderOrder = -0.47;
    scene.add(terrainField.lampMesh);
    assignLayer(terrainField.lampMesh, LAYER_MID);
    terrainFieldRef.current = terrainField;

    const buildingField = createBuildingField({ eyeHeightM: 1.6 });
    buildingField.mesh.renderOrder = -0.475;
    scene.add(buildingField.mesh);
    assignLayer(buildingField.mesh, LAYER_MID);
    buildingField.windowMesh.renderOrder = -0.468;
    scene.add(buildingField.windowMesh);
    assignLayer(buildingField.windowMesh, LAYER_MID);
    buildingField.lampMesh3D.renderOrder = -0.467;
    scene.add(buildingField.lampMesh3D);
    // 근거리 3D 가로등은 거리 판(LAYER_TERRAIN_DIST)에 들어가지 않으므로, extFrontQuad(하늘·구름 안개 덮기) 이후 LAYER_FRONT에서
    // 기존 깊이 버퍼(depthTest: true)를 유지한 채 자기 거리(vDistM)의 안개 투과율로 균일하게 블렌딩합니다.
    assignLayer(buildingField.lampMesh3D, LAYER_FRONT);
    // 원거리 건물 실루엣(depthWrite: true)을 가로등 점(lampPoints)보다 먼저 그려, 건물 뒤에 있는 먼 도로 불빛이 건물 깊이 버퍼에 정확히 가려지게 합니다.
    buildingField.farLightSilhouettes.renderOrder = -0.466;
    scene.add(buildingField.farLightSilhouettes);
    assignLayer(buildingField.farLightSilhouettes, LAYER_MID);
    buildingField.lampPoints.renderOrder = -0.465;
    scene.add(buildingField.lampPoints);
    assignLayer(buildingField.lampPoints, LAYER_MID);
    buildingField.farLightPoints.renderOrder = -0.464;
    scene.add(buildingField.farLightPoints);
    assignLayer(buildingField.farLightPoints, LAYER_MID);
    buildingField.cityLightPoints.renderOrder = -0.463;
    scene.add(buildingField.cityLightPoints);
    assignLayer(buildingField.cityLightPoints, LAYER_MID);
    scene.add(buildingField.distMesh);
    assignLayer(buildingField.distMesh, LAYER_TERRAIN_DIST);
    scene.add(buildingField.litMesh);
    assignLayer(buildingField.litMesh, LAYER_TERRAIN_LIT);
    buildingFieldRef.current = buildingField;
    setBuildingSyncTick(t => t + 1);

    const seaPlane = createSeaPlane({ eyeHeightM: 1.6 });
    seaPlane.mesh.renderOrder = -0.47;
    seaPlane.mesh.visible = false;
    scene.add(seaPlane.mesh);
    assignLayer(seaPlane.mesh, LAYER_MID);
    // §129 — 바다도 거리 판(바다 표시)·빛 판에 쌍둥이를 둡니다(볼륨 하늘이 되비침을 칠함).
    scene.add(seaPlane.distMesh);
    assignLayer(seaPlane.distMesh, LAYER_TERRAIN_DIST);
    scene.add(seaPlane.litMesh);
    assignLayer(seaPlane.litMesh, LAYER_TERRAIN_LIT);
    seaPlaneRef.current = seaPlane;
    // 하네스 전용(tools/web-repro) — 지형·해수면 손잡이를 열어 한쪽만 끄거나 균일변수를 바꿔 원인을 가릅니다. 기기에서는 정의되지 않습니다.
    if ((globalThis as unknown as { __volCreateOpts?: unknown }).__volCreateOpts) (globalThis as unknown as Record<string, unknown>).__skyDebug = { terrainField: terrainFieldRef.current, seaPlane };

    // 2b. Compass Ring & Direction Markers (3D 지평선 방위 마커)
    const compassGroup = createCompassGroup();
    scene.add(compassGroup);
    assignLayer(compassGroup, LAYER_FRONT);
    compassGroupRef.current = compassGroup;

    // 2c. 거리대별 능선.
    //
    // 예전에는 `createTerrainRing(panoramicAngles)` 하나였습니다. 그 배열은
    // 5·15·40km 지형각의 **최댓값**이라 "가까운 언덕 뒤에 먼 산"이 사라지고,
    // 게다가 재질이 FrontSide여서 안쪽에서 보면 통째로 컬링돼 **한 번도
    // 화면에 안 나왔습니다** (docs/GROUND_PLAN.md 3단계).
    const bandAngles = simRef.current?.terrain?.bandAngles;
    const bandDist = simRef.current?.terrain?.bandDistancesKm;
    if (bandAngles && bandDist && bandAngles.length > 0) {
      const bands = createTerrainBands(
        bandAngles,
        bandDist,
        undefined,
        simRef.current?.terrain?.waterFrac,
        simRef.current?.terrain?.observerElevation ?? 50
      );
      scene.add(bands.group);
      assignLayer(bands.group, LAYER_MID);
      terrainBandsRef.current = bands;
    }

    // 초기 2D 수역 마스크(해안선·만·반도·강·호수) 즉시 생성
    const initLat = locationRef.current?.coords?.latitude ?? 37.5;
    const initLng = locationRef.current?.coords?.longitude ?? 127.0;
    const initWaterHandle = createWaterMask2DTexture({
      latitude: initLat,
      longitude: initLng,
      observerElevation: simRef.current?.terrain?.observerElevation ?? 50,
      elevations: (simRef.current?.terrain as any)?.elevations,
      waterFrac: simRef.current?.terrain?.waterFrac,
    });
    waterMaskHandleRef.current = initWaterHandle;
    waterTexRef.current = initWaterHandle.texture;

    // 3. Sun
    const sun = createSun();
    scene.add(sun.mesh);
    assignLayer(sun.mesh, LAYER_CELESTIAL);   // 구름 아래 (§94)
    sunRef.current = sun;

    // 4. Moon
    const moon = createMoonGroup();
    scene.add(moon.group);
    assignLayer(moon.group, LAYER_CELESTIAL);   // 구름 아래 (§94)
    moonRef.current = moon;

    // 5a. 은하수
    const milkyWay = createMilkyWayBand();
    scene.add(milkyWay.mesh);
    assignLayer(milkyWay.mesh, LAYER_CELESTIAL);   // 구름 아래 (§94)
    milkyWayRef.current = milkyWay;

    // 5b. 항성 + 행성
    const starField = createStarField(8);
    scene.add(starField.points);
    // 별은 점 광원이라 **반드시 원해상도**입니다 (SceneComposer 주석).
    assignLayer(starField.points, LAYER_CELESTIAL);   // 구름 아래 (§94)
    assignLayer(starField.trails, LAYER_CELESTIAL);
    starFieldRef.current = starField;

    pixelRatioRef.current = Math.max(
      1,
      gl.drawingBufferWidth / Math.max(1, sceneWidthRef.current)
    );

    // 6. Celestial Paths & Standard Gnomon Shadow Pole (160cm/100cm)
    const celPaths = createCelestialPathsGroup();
    scene.add(celPaths.containerGroup);
    assignLayer(celPaths.containerGroup, LAYER_FRONT);
    celestialPathsRef.current = celPaths;

    // ── 분리 해상도 합성 (docs 배율 훑기 결과) ──────────────────────────
    //
    // 하늘돔과 구름 덱만 절반 해상도로 그린 뒤 화면에 얹습니다. 별·태양·
    // 지형·빌보드는 원해상도 그대로입니다 — 별은 점 광원이라 해상도를
    // 낮추면 흐려지고 깜빡입니다.
    //
    // 프래그먼트 부하도 그 두 층에서 1/4이 됩니다.
    const composer = createSceneComposer(
      gl.drawingBufferWidth,
      gl.drawingBufferHeight,
      DEFAULT_SOFT_SCALE
    );
    composer.setStaggeredCompile?.(true);
    composerRef.current = composer;
    // §117·§127 지형 거리 판 — 볼륨 하늘이 이 판으로 구름 행진을 지형에서 멈춥니다(vol.setTerrainDistance).
    // ⚠ 슬랩 전용이 아닙니다. 꺼지면 빈 판(0km)이 넘어가 하늘 전체가 "지형"으로 칠해져 검어집니다.
    composer.setTerrainDistance(true);

    // 씬 셰이더 분할 사전 컴파일: 지형·건물·바다·천체 셰이더를 프레임당 1개씩 나누어 링크합니다.
    const sceneShaderCompiler = createStaggeredShaderCompiler('SkyScene3D');
    sceneShaderCompiler.enqueueMany([
      { id: 'ter:lit', label: 'terrain:lit', object: terrainField.litMesh, camera, targetScene: scene, priority: 10 },
      { id: 'ter:dist', label: 'terrain:dist', object: terrainField.distMesh, camera, targetScene: scene, priority: 11 },
      { id: 'ter:mesh', label: 'terrain:mesh', object: terrainField.mesh, camera, targetScene: scene, priority: 12 },
      { id: 'ter:lamp', label: 'terrain:lamp', object: terrainField.lampMesh, camera, targetScene: scene, priority: 13 },
      { id: 'sea:lit', label: 'sea:lit', object: seaPlane.litMesh, camera, targetScene: scene, priority: 14 },
      { id: 'sea:dist', label: 'sea:dist', object: seaPlane.distMesh, camera, targetScene: scene, priority: 15 },
      { id: 'sea:mesh', label: 'sea:mesh', object: seaPlane.mesh, camera, targetScene: scene, priority: 16 },
      { id: 'bld:lit', label: 'bld:lit', object: buildingField.litMesh, camera, targetScene: scene, priority: 20 },
      { id: 'bld:dist', label: 'bld:dist', object: buildingField.distMesh, camera, targetScene: scene, priority: 21 },
      { id: 'bld:mesh', label: 'bld:mesh', object: buildingField.mesh, camera, targetScene: scene, priority: 22 },
      { id: 'bld:win', label: 'bld:window', object: buildingField.windowMesh, camera, targetScene: scene, priority: 23 },
      { id: 'bld:lamp3d', label: 'bld:lamp3d', object: buildingField.lampMesh3D, camera, targetScene: scene, priority: 24 },
      { id: 'bld:farSil', label: 'bld:farSil', object: buildingField.farLightSilhouettes, camera, targetScene: scene, priority: 25 },
      { id: 'bld:lampPt', label: 'bld:lampPt', object: buildingField.lampPoints, camera, targetScene: scene, priority: 26 },
      { id: 'bld:farPt', label: 'bld:farPt', object: buildingField.farLightPoints, camera, targetScene: scene, priority: 27 },
      { id: 'bld:cityPt', label: 'bld:cityPt', object: buildingField.cityLightPoints, camera, targetScene: scene, priority: 28 },
    ]);

    // 초기 업데이트
    updateScene();

    // Render loop
    let contextLost = false;
    let consecutiveErrors = 0;
    (gl as any).__contextLostRef = (v: boolean) => { contextLost = v; };

    /**
     * **적응 해상도** — 기기가 감당하는 만큼만 선명하게.
     *
     * 하늘·구름은 저해상도 버퍼에 그린 뒤 확대합니다. 배율이 그림을 얼마나
     * 깎는지 재봤습니다 (`build-app-vs-harness.js`, 세부 = 이웃 화소 밝기차
     * 평균, 원해상도를 100%로):
     *
     *   배율 2 (예전 고정값)  세부 77~81%   렌더 비용 0.35배
     *   배율 1.5              세부 84~87%   렌더 비용 0.53배
     *   배율 1                세부 98~100%  렌더 비용 0.97배
     *
     * 색·휘도·채도는 세 배율에서 소수점까지 같습니다. 배율은 **선명도만**
     * 바꿉니다. 그래서 고정값 하나로 정할 문제가 아닙니다 — 빠른 기기는
     * 배율 1로 하네스 습작과 같은 그림을 낼 수 있고, 느린 기기는 2가 아니면
     * 프레임을 못 맞춥니다.
     *
     * 2에서 **시작**해 여유가 확인되면 내려갑니다. 반대 방향(느려서 올림)이
     * 즉시 반응하도록 비대칭으로 둡니다 — 끊기는 것이 흐린 것보다 나쁩니다.
     */
    const ADAPT_MIN = 1.0;
    const ADAPT_MAX = 2.0;
    const ADAPT_STEP = 0.5;
    /** 이 프레임 시간을 넘으면 무겁다고 보고 배율을 올립니다 (약 38fps). */
    const ADAPT_SLOW_MS = 26;
    /** 이보다 빠르면 여유가 있다고 보고 배율을 내립니다 (약 55fps). */
    const ADAPT_FAST_MS = 18;
    /** 판단에 쓰는 프레임 수. 너무 짧으면 한 번 튄 프레임에 흔들립니다. */
    const ADAPT_WINDOW = 45;
    let adaptAccMs = 0;
    let adaptCount = 0;
    let adaptLastTs = 0;
    /** 배율을 막 바꾼 직후 몇 프레임은 렌더 타깃 재생성 비용이 섞이므로 버립니다. */
    let adaptSettle = 0;

    const syncBufferSize = (dw: number, dh: number, bufKey: string) => {
      if (dw <= 0 || dh <= 0 || bufKey === bufSizeRef.current) return;
      bufSizeRef.current = bufKey;
      renderer.setSize(dw, dh, false);
      renderer.setViewport(0, 0, dw, dh);
      renderer.setScissor(0, 0, dw, dh);
      renderer.setScissorTest(false);
      camera.aspect = dw / Math.max(1, dh);
      camera.updateProjectionMatrix();
      composerRef.current?.setSize(dw, dh);
      if (volRef.current) {
        volRef.current.setSize(dw, dh);
        volSizeRef.current = bufKey;
      }
      pixelRatioRef.current = Math.max(1, dw / Math.max(1, sceneWidthRef.current));
      volViewRef.current = '';
      sceneDirtyRef.current = true;
    };

    const stepAdaptiveSoftScale = (now: number) => {
      if (volRef.current && volHasSceneRef.current) return;
      if (adaptLastTs > 0) {
        const dt = now - adaptLastTs;
        if (dt < 200) {
          if (adaptSettle > 0) adaptSettle--;
          else { adaptAccMs += dt; adaptCount++; }
        }
      }
      adaptLastTs = now;
      const composerAdapt = composerRef.current;
      if (!composerAdapt || adaptCount < ADAPT_WINDOW) return;
      const avg = adaptAccMs / adaptCount;
      adaptAccMs = 0; adaptCount = 0;
      const cur = composerAdapt.softScale;
      let next = cur;
      if (avg > ADAPT_SLOW_MS) next = Math.min(ADAPT_MAX, cur + ADAPT_STEP);
      else if (avg < ADAPT_FAST_MS) next = Math.max(ADAPT_MIN, cur - ADAPT_STEP);
      if (Math.abs(next - cur) > 1e-3) {
        composerAdapt.setSoftScale(next);
        adaptSettle = 5;
      }
    };

    const applyTrackingStep = (frameDate: Date): boolean => {
      if (!trackingTargetRef.current) {
        trackingActiveUntilRef.current = 0;
        return false;
      }
      const step = computeTrackingStep({
        target: trackingTargetRef.current,
        sunPos: sunRef.current?.mesh?.position ?? null,
        moonPos: moonRef.current?.group?.position ?? null,
        equToHorizon: equToHorizonRef.current,
        frameDate,
        terrain: simRef.current?.terrain,
        sunDiscRadiusDeg: sunDiscRadiusDegRef.current,
        currentAz: cameraAzRef.current,
        currentElev: cameraElevRef.current,
      });
      if (step.clearTarget) {
        trackingTargetRef.current = null;
        trackingActiveUntilRef.current = 0;
        onSelectTrackingTargetRef.current?.(null);
        return false;
      }
      if (step.nextAz !== undefined && step.nextElev !== undefined) {
        const nowPerf = performance.now();
        cameraAzRef.current = step.nextAz;
        cameraElevRef.current = step.nextElev;
        if (step.moving) {
          trackingActiveUntilRef.current = nowPerf + 160;
        } else if (!isSlidingRef.current) {
          trackingActiveUntilRef.current = 0;
        }
        // 3D 카메라는 ref로 60fps 즉시 반영하고, HUD 표시용 React state는 쓰로틀해 매 프레임 전체 리렌더를 방지
        if (!step.moving || nowPerf - lastTrackingHudSyncMsRef.current >= 150) {
          lastTrackingHudSyncMsRef.current = nowPerf;
          setCameraAzimuth(step.nextAz);
          setCameraElevation(step.nextElev);
        }
        return step.moving;
      }
      if (!isSlidingRef.current) trackingActiveUntilRef.current = 0;
      return false;
    };

    const syncCameraPoseAndSurfaceOffsets = (rv: typeof remoteViewRef.current) => {
      if (cameraAzimuthPropRef.current !== undefined) cameraAzRef.current = cameraAzimuthPropRef.current;
      if (cameraElevationPropRef.current !== undefined) cameraElevRef.current = cameraElevationPropRef.current;
      if (fovPropRef.current !== undefined && Math.abs(fovRef.current - fovPropRef.current) > 0.05) {
        fovRef.current = fovPropRef.current;
        camera.fov = fovPropRef.current;
        camera.updateProjectionMatrix();
      }
      if (rv) {
        cameraAzRef.current = rv.az; cameraElevRef.current = rv.el;
        if (Math.abs(fovRef.current - rv.fov) > 0.05) { fovRef.current = rv.fov; camera.fov = rv.fov; camera.updateProjectionMatrix(); }
      }

      const groundY = groundRef.current ? groundRef.current.position.y : 0;
      // 지상 값(0~360)은 상공에 들어설 때 −180~180 으로 접어 두고(북으로 가까운 쪽), 상공에서는 끊기지 않게 이어 갑니다. 지상으로 돌아오면 다시 0~360.
      if (zoomProgressRef.current > P_FOV_END) {
        if (!aerialAzUnwrappedRef.current) { cameraAzRef.current = ((cameraAzRef.current + 540) % 360) - 180; aerialAzUnwrappedRef.current = true; }
      } else if (aerialAzUnwrappedRef.current) {
        cameraAzRef.current = ((cameraAzRef.current % 360) + 360) % 360; aerialAzUnwrappedRef.current = false;
      }
      const pose = cameraPoseForProgress(
        zoomProgressRef.current, cameraElevRef.current, cameraAzRef.current,
        homeRef.current.latitude, camera.aspect, fovRef.current,
      );
      const altitudeM = zoomProgressRef.current <= P_FOV_END && eyeHeightRef.current !== undefined ? eyeHeightRef.current : pose.altitudeM;
      const cameraY = groundY + altitudeM;
      camera.position.set(0, cameraY, 0);
      if (starFieldRef.current) starFieldRef.current.points.position.set(0, cameraY, 0);
      if (milkyWayRef.current) milkyWayRef.current.mesh.position.set(0, cameraY, 0);
      if (celestialPathsRef.current) celestialPathsRef.current.containerGroup.position.set(0, cameraY, 0);
      if (compassGroupRef.current) compassGroupRef.current.position.set(0, cameraY, 0);
      const effectiveElev = pose.elevDeg;
      const effectiveAz = pose.azDeg;
      if (Math.abs(camera.fov - pose.fovDeg) > 0.05) {
        camera.fov = pose.fovDeg;
        camera.updateProjectionMatrix();
      }
      const targetFar = Math.max(1000, altitudeM * 8);
      if (Math.abs(camera.far - targetFar) > 50) {
        camera.far = targetFar;
        camera.updateProjectionMatrix();
      }

      const azRad = (effectiveAz * Math.PI) / 180;
      const elevRad = (effectiveElev * Math.PI) / 180;
      const lookDist = Math.max(100, altitudeM);
      const curOffFrac = camera.view?.enabled ? camera.view.offsetY / camera.view.fullHeight : 0;
      const curViewAspect = camera.view?.enabled ? camera.view.fullWidth / Math.max(1, camera.view.fullHeight) : camera.aspect;
      if (
        Math.abs(curOffFrac - viewCenterOffsetYFracRef.current) > 1e-4 ||
        (camera.view?.enabled && Math.abs(curViewAspect - camera.aspect) > 1e-4)
      ) {
        if (Math.abs(viewCenterOffsetYFracRef.current) > 1e-4) {
          const aw = 1000 * (camera.aspect || 1);
          camera.setViewOffset(aw, 1000, 0, viewCenterOffsetYFracRef.current * 1000, aw, 1000);
        } else {
          camera.clearViewOffset();
        }
      }
      camera.up.set(pose.up[0], pose.up[1], pose.up[2]);
      const activeRollDeg = rv?.rollDeg ?? cameraRollRef.current;
      if (activeRollDeg && Math.abs(activeRollDeg) > 1e-4) {
        const fwdRoll = new THREE.Vector3(
          Math.cos(elevRad) * Math.sin(azRad),
          Math.sin(elevRad),
          -Math.cos(elevRad) * Math.cos(azRad),
        ).normalize();
        camera.up.applyAxisAngle(fwdRoll, (activeRollDeg * Math.PI) / 180);
      }
      camera.lookAt(
        lookDist * Math.cos(elevRad) * Math.sin(azRad),
        cameraY + lookDist * Math.sin(elevRad),
        -lookDist * Math.cos(elevRad) * Math.cos(azRad),
      );

      const curEye = eyeCoords();
      if (terrainFieldRef.current) {
        updateTerrainFieldEye(terrainFieldRef.current, camera);
        terrainFieldRef.current.material.uniforms.uEyeHeightM.value = altitudeM;
        if (curEye) {
          if (
            !noiseOriginRef.current ||
            Math.hypot(
              localOffsetM({ latitude: noiseOriginRef.current.lat, longitude: noiseOriginRef.current.lng }, curEye.latitude, curEye.longitude).eastM,
              localOffsetM({ latitude: noiseOriginRef.current.lat, longitude: noiseOriginRef.current.lng }, curEye.latitude, curEye.longitude).northM,
            ) > 10_000
          ) {
            noiseOriginRef.current = { lat: curEye.latitude, lng: curEye.longitude };
          }
          const nOff = localOffsetM({ latitude: noiseOriginRef.current.lat, longitude: noiseOriginRef.current.lng }, curEye.latitude, curEye.longitude);
          terrainFieldRef.current.setNoiseEyeOffset?.(nOff.eastM, -nOff.northM);
        }
        const uc = urbanCenterRef.current;
        const uOff = curEye && uc ? localOffsetM({ latitude: uc.lat, longitude: uc.lng }, curEye.latitude, curEye.longitude) : { eastM: 0, northM: 0 };
        terrainFieldRef.current.setUrbanEyeOffset?.(uOff.eastM, -uOff.northM);
        seaPlaneRef.current?.setWaterMaskEyeOffset?.(uOff.eastM, -uOff.northM);
      }
      if (buildingFieldRef.current) {
        const bc = bldCenterRef.current;
        const bldFresh = buildingLoadedKeyRef.current !== null;
        const bOff = curEye ? localOffsetM({ latitude: bc.lat, longitude: bc.lng }, curEye.latitude, curEye.longitude) : { eastM: 0, northM: 0 };
        buildingFieldRef.current.material.uniforms.uEyeHeightM.value = altitudeM;
        buildingFieldRef.current.setEyeOffset(bOff.eastM, -bOff.northM);
        const bldInRange = Math.hypot(bOff.eastM, bOff.northM) < 2500;
        const bldAerialVisible = altitudeM <= 900;
        buildingFieldRef.current.setVisible(Boolean(layersRef.current.buildings) && bldFresh && bldInRange && bldAerialVisible);
        const hm = buildingFieldRef.current.heightMap();
        terrainFieldRef.current?.setBuildingHeightMap?.(hm.texture, hm.halfM);
        terrainFieldRef.current?.setBuildingEyeOffset?.(bOff.eastM, -bOff.northM);
        updateBuildingFieldEye(buildingFieldRef.current, camera);
      }
      if (seaPlaneRef.current) {
        updateSeaPlaneEye(seaPlaneRef.current, camera);
        if (seaPlaneRef.current.material.uniforms.uEyeHeightM) {
          seaPlaneRef.current.material.uniforms.uEyeHeightM.value = altitudeM;
        }
        if (!volDrewRef.current) { seaPlaneRef.current.distMesh.visible = false; seaPlaneRef.current.litMesh.visible = false; }
      }
      let bakeMs = 0;
      if (terrainFieldRef.current?.mesh.visible && rendererRef.current) {
        const tBake0 = performance.now();
        const fastShadow = isSlidingRef.current || volInteractingRef.current || performance.now() < trackingActiveUntilRef.current;
        terrainFieldRef.current.bakeSunShadow(rendererRef.current, fastShadow);
        terrainFieldRef.current.bakeAmbient(rendererRef.current);
        bakeMs = performance.now() - tBake0;
      }
      return { altitudeM, effectiveAz, effectiveElev, bakeMs };
    };

    const syncTuningAndCityLightUniforms = () => {
      const locNow = locationRef.current;
      const lightEstNow = getLightEst(locNow?.coords?.latitude ?? 37.5, locNow?.coords?.longitude ?? 127.0);
      terrainFieldRef.current?.setFarUrban(lightEstNow ? lightEstNow.pollution : 0);
      const cityLightsEnabled = layersRef.current.cityLights !== false;
      const cityLightNow = !cityLightsEnabled
        ? 0
        : lightEstNow
          ? lightEstNow.pollution
          : Math.max(0, Math.min(1, (6.5 - skySettingsRef.current.starMagLimit) / 3.5));
      // 구름·하늘 도시광 기준은 3등급(1.0)으로 고정하고 실제 세기/분포는 밤 불빛 지도가 정합니다.
      const hasCitySource = Boolean(
        nightLightsRef.current ||
        getPrehydratedCityLightField(locNow?.coords?.latitude ?? 37.5, locNow?.coords?.longitude ?? 127.0),
      );
      const volCityLightNow = cityLightsEnabled && hasCitySource ? 1.0 : 0;
      const tuningNow = getTuning();
      const expScaleNow = zoomProgressRef.current > P_FOV_END ? 1 : exposureScaleRef.current;
      if (
        tuningNow === lastAppliedTuningRef.current &&
        Math.abs(cityLightNow - lastCityLightValRef.current) <= 1e-4 &&
        Math.abs(volCityLightNow - lastVolCityLightRef.current) <= 1e-4 &&
        Math.abs(expScaleNow - lastAppliedExposureScaleRef.current) <= 1e-4
      ) {
        return;
      }
      lastAppliedTuningRef.current = tuningNow;
      lastCityLightValRef.current = cityLightNow;
      lastVolCityLightRef.current = volCityLightNow;
      lastAppliedExposureScaleRef.current = expScaleNow;
      setSceneCityLight(cityLightNow);
      volRef.current?.setCityLight(volCityLightNow);
      volRef.current?.setExposureScale((tuningNow.displayExposure / DEFAULT_TUNING.displayExposure) * expScaleNow);
      const applyExpoUniforms = (uniforms: Record<string, any> | undefined | null) => {
        if (!uniforms) return;
        applyTuningUniforms(uniforms);
        if (uniforms.DISP_EXPO) uniforms.DISP_EXPO.value *= expScaleNow;
      };
      applyExpoUniforms(sunRef.current?.material.uniforms);
      if (groundRef.current) applyExpoUniforms((groundRef.current.material as THREE.ShaderMaterial).uniforms);
      if (terrainFieldRef.current) applyExpoUniforms(terrainFieldRef.current.material.uniforms);
      if (buildingFieldRef.current) applyExpoUniforms(buildingFieldRef.current.material.uniforms);
      if (seaPlaneRef.current) applyExpoUniforms(seaPlaneRef.current.material.uniforms);
    };

    const buildVolInitOpts = (s: typeof skySettingsRef.current): Partial<VolumetricOptions> => {
      const isLowSpecInit = (s.pixelArtRows ?? 0) > 0;
      const effBillowInit = isLowSpecInit ? false : (s.volumetricBillow ?? true);
      return {
        genus: true,
        celestial: false,
        sunBake: (useCelestialStore.getState().sunBakePref ?? 'auto') as boolean | 'auto',
        flow: s.volumetricFlow ?? true,
        flowUv: s.volumetricFlowUv ?? true,
        physics: !!s.volumetricPhysics,
        physicsIce: !!s.volumetricPhysics && !!s.volumetricPhysicsIce,
        macro: s.volumetricMacro ?? 1,
        morph: !!s.volumetricMorph,
        billow: effBillowInit,
        cells: !isLowSpecInit,
        edgeRough: isLowSpecInit ? 0 : 0.5,
        temporalUpscale: !isLowSpecInit,
        shadowTemporal: !isLowSpecInit,
        accurateSunBelowDeg: (s.volumetricAccurateSun ?? true) ? 91 : null,
        shadowMinSunDeg: (s.volumetricLowSunShadow ?? true) ? -4 : 12,
        farSun: s.volumetricFarSun ?? true,
        diffuse: (s.volumetricSheetDiffuse ?? true) ? 4 : 0,
        sunLowpass: 1,
        sunMarch: (effBillowInit ? [6, 90, 1.75] : [4, 280, 2.0]) as [number, number, number],
        clampInscatter: s.volumetricClampInscatter ?? true,
        irradianceLogMu: s.volumetricIrradianceLogMu ?? true,
        cloudAccum: ((s.volumetricRefine ?? true) && !isLowSpecInit) ? 0.25 : 1,
        keepIceShaderLoaded: true,
        cloudDebugView: s.volumetricCloudDebug ?? 0,
        cloudDiffuse3d: (s.volumetricDiffuse3d ?? true) ? CLOUD_DIFFUSE_3D_APP : 0,
      };
    };

    const maybePrewarmVolumetricBake = (
      mod: NonNullable<ReturnType<typeof loadVolumetric>>,
      initOpts: ReturnType<typeof buildVolInitOpts>,
      isLowSpecInit: boolean,
    ) => {
      try {
        const live = loadLiveScene();
        const sceneKeyMod = loadSceneKey();
        if (!live || !sceneKeyMod) return;
        const curLocCoords = locationRef.current?.coords;
        const vLat = curLocCoords?.latitude ?? 37.5, vLon = curLocCoords?.longitude ?? 127.0;
        const vElev = simRef.current?.terrain?.observerElevation ?? curLocCoords?.altitude ?? 50;
        const vDate = new Date(renderedTimeMsRef.current);
        const vPath: CloudPathData[] = simRef.current?.pathData ?? [];
        const vBucketMs = overrideStartBucketMsRef.current ?? (Math.floor(renderedTimeMsRef.current / 3600000) * 3600000 + 1800000);
        if (!volBucketWxRef.current || volBucketWxRef.current.ms !== vBucketMs || volBucketWxRef.current.path !== vPath || volBucketWxRef.current.live !== weatherRef.current) {
          volBucketWxRef.current = { ms: vBucketMs, path: vPath, live: weatherRef.current, wx: vPath.length ? getInterpolatedWeather(vPath, new Date(vBucketMs)) : (weatherRef.current ?? []) };
        }
        const vWx = volBucketWxRef.current.wx;
        const vObs = vWx?.[0] ?? null;
        const wSample = vWx?.[Math.min(4, Math.max(0, (vWx?.length ?? 0) - 1))];
        const key = sceneKeyMod.effectiveVolSceneKey({
          sceneMs: vBucketMs, lat: vLat, lon: vLon, elevM: vElev,
          metarId: '', metar: metarRef.current, obs: vObs, sample: wSample,
        });
        if (key === volPrewarmBakeKeyRef.current) return;
        volPrewarmBakeKeyRef.current = key;
        const vBucketDate = vPath.length ? new Date(vBucketMs) : vDate;
        const bucketWx = vPath.length ? vWx : (weatherRef.current ?? []);
        const built = live.buildLiveScene({
          lat: vLat, lon: vLon, heightM: vElev, date: vBucketDate, pathData: vPath,
          obs: bucketWx[0] ?? vObs, interpolatedWeather: bucketWx.length ? bucketWx : vWx,
          az: cameraAzRef.current, el: cameraElevRef.current, fov: camera.fov, altitudeM: 2,
          metar: metarRef.current, metars: metarsRef.current,
          cloudSpeed: skySettingsRef.current.volumetricCloudSpeed, cloudLife: skySettingsRef.current.volumetricCloudLife, fill: skySettingsRef.current.volumetricFill ?? true,
        });
        void mod.prewarmVolumetricBake(built.input, initOpts, isLowSpecInit);
      } catch { /* 선계산 실패는 본 굽기가 다시 처리 */ }
    };

    const ensureVolumetricInstance = () => {
      if (volRef.current || volBusyRef.current) return;
      const mod = loadVolumetric();
      if (!mod) {
        volFailedRef.current = '볼륨 모듈을 불러오지 못했습니다';
        setVolumetricStatus({ phase: 'failed', error: volFailedRef.current });
        return;
      }
      volBusyRef.current = true;
      setVolumetricStatus({ phase: 'creating', sinceMs: Date.now(), error: null });
      perfMark('GL:볼륨 장면 만들기 요청');
      const tAtmos = Date.now();
      const s = skySettingsRef.current;
      const isLowSpecInit = (s.pixelArtRows ?? 0) > 0;
      const volInitOpts = buildVolInitOpts(s);
      maybePrewarmVolumetricBake(mod, volInitOpts, isLowSpecInit);
      const harnessVolOpts = (globalThis as unknown as { __volCreateOpts?: (r: THREE.WebGLRenderer) => Promise<Record<string, unknown>> }).__volCreateOpts;
      (harnessVolOpts ? harnessVolOpts(renderer as unknown as THREE.WebGLRenderer) : Promise.resolve({}))
        .then(extra => mod.createVolumetricScene(renderer as unknown as THREE.WebGLRenderer, gl.drawingBufferWidth, gl.drawingBufferHeight, {
          ...volInitOpts,
          ...extra,
        }))
        .then(v => {
          volumetricStats.atmosMs = Date.now() - tAtmos;
          perfLog('Volumetric', 'createScene', volumetricStats.atmosMs);
          volumetricStats.spectral = v.spectral;
          volGovRef.current = createResolutionGovernor({ maxScale: skySettingsRef.current.volumetricRes ?? 0.5 });
          v.setResolutionScale(volGovRef.current.scale);
          v.setStaggeredCompile?.(true);
          volQualityRef.current = '';
          volRef.current = v;
          lastVolCityLightRef.current = -1;
          const curLat = locationRef.current?.coords?.latitude ?? 37.5665;
          const curLon = locationRef.current?.coords?.longitude ?? 126.9780;
          if (nightLightsRef.current) v.setCityMap(nightLightsRef.current);
          else if (!getPrehydratedCityLightField(curLat, curLon)) {
            ensureNightLightsForLocation(curLat, curLon).then(() => {
              if (volRef.current === v && getCachedNightLights()) v.setCityMap(getCachedNightLights());
            });
          }
          clearVolBakeDebounce();
          volBusyRef.current = false; volKeyRef.current = ''; volHasSceneRef.current = false; volPendingRef.current = false;
          volSizeRef.current = `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`; volSettleRef.current = 18;
          setVolumetricStatus({ phase: 'running' }); requestRender(3);
          setSceneExportProvider(() => (volRef.current === v ? v.exportJob() : null));
        })
        .catch(e => { volFailedRef.current = '생성: ' + String((e as Error)?.message ?? e); volBusyRef.current = false; setVolumetricStatus({ phase: 'failed', error: volFailedRef.current }); console.warn('[SkyScene] 볼륨 하늘 생성 실패:', (e as Error)?.stack ?? e); requestRender(2); });
    };

    const startDayPrewarmIfNeeded = (
      live: NonNullable<ReturnType<typeof loadLiveScene>>,
      vol: VolumetricScene,
      vLat: number, vLon: number, vElev: number, vDate: Date, vBucketMs: number,
      vPath: CloudPathData[], effectiveAz: number, effectiveElev: number, altitudeM: number,
    ) => {
      const dayStart = new Date(vDate);
      dayStart.setHours(0, 0, 0, 0);
      const dayStartMs = dayStart.getTime();
      const dayPrewarmKey = `${vLat.toFixed(2)}|${vLon.toFixed(2)}|${Math.round(vElev / 100)}|${dayStartMs}|${(vPath[0] as any)?.time ?? ''}|${vPath.length}|${volQualityRef.current}|${metarRef.current?.icao ?? ''}`;
      if (dayPrewarmKey === prewarmedDayKeyRef.current) return;
      prewarmCancelRef.current?.();
      prewarmedDayKeyRef.current = dayPrewarmKey;
      setVolumetricStatus({ prewarmDone: false });
      let aborted = false;
      prewarmCancelRef.current = () => {
        if (aborted) return;
        aborted = true;
        cancelNativeBake(['weather', 'wave']);
      };
      const hourBuckets = buildDayPrewarmBuckets(dayStartMs, vBucketMs);
      const metarSnap = metarRef.current;
      const metarsSnap = metarsRef.current;
      const fillSnap = skySettingsRef.current.volumetricFill ?? true;
      // 2026-11-26 시간 막대를 끄는 동안에도 굽기(짧은 조각) — 예전에는 끄는 동안 멈춰, 안 구운 시간으로 가면 구름이 수 초 늦게 바뀌었음.
      // 같은 텍스처를 미리 만드는 것뿐이라 손을 뗐을 때 그림은 그대로(근사 없음). 지금 장면 굽기(volPending)가 우선.
      // volSettleRef(> 0)를 일시정지 조건에 넣으면, 초기 로딩 시 렌더 루프가 멈춘 상태(framesToRenderRef=0)에서 volSettleRef=18 이 0 으로 줄지 않아 프리워밍이 80%에서 영구 대기(데드락)합니다.
      const shouldPausePrewarm = () =>
        !isActiveRef.current ||
        !glVisibleForProgress(zoomProgressRef.current) ||
        useCelestialStore.getState().isGestureBlocked ||
        volPendingRef.current;
      const focusBucketNow = () => Math.floor(renderedTimeMsRef.current / 3600000) * 3600000 + 1800000;
      const buildBucketInput = (bMs: number) => {
        const bDate = new Date(bMs);
        const bWx = getInterpolatedWeather(vPath, bDate);
        return live.buildLiveScene({
          lat: vLat, lon: vLon, heightM: vElev, date: bDate,
          pathData: vPath, obs: bWx[0] ?? null, interpolatedWeather: bWx,
          az: effectiveAz, el: effectiveElev, fov: camera.fov,
          altitudeM, metar: metarSnap, metars: metarsSnap,
          cloudSpeed: skySettingsRef.current.volumetricCloudSpeed,
          cloudLife: skySettingsRef.current.volumetricCloudLife,
          fill: fillSnap,
        }).input;
      };
      const nearbyBuckets = hourBuckets.filter((bMs) => Math.abs(bMs - vBucketMs) <= 2 * 3600000);
      const restBuckets = hourBuckets.filter((bMs) => Math.abs(bMs - vBucketMs) > 2 * 3600000);
      (async () => {
        const totalHours = nearbyBuckets.length;
        const readyMs: number[] = [];
        setVolumetricStatus({ prewarm: { active: totalHours > 0, done: 0, total: totalHours, readyMs: [] }, prewarmDone: totalHours === 0 });
        if (totalHours > 0) {
          await new Promise(r => setTimeout(r, 60));
          const tPrewarmAll = perfStart('Prewarm', `nearbyPrewarm(buckets=${totalHours})`);
          let bakedCount = 0;
          let reportedActive = true;
          const remaining = nearbyBuckets.slice();
          for (let idx = 0; idx < totalHours; idx++) {
            if (aborted) { perfEnd(tPrewarmAll, `aborted at ${idx}/${totalHours}`); return; }
            while (shouldPausePrewarm() && !aborted) {
              await new Promise(r => setTimeout(r, 60));
            }
            if (aborted) { perfEnd(tPrewarmAll, `aborted at ${idx}/${totalHours}`); return; }
            // 막대가 움직였으면 지금 가리키는 시간 칸에 가장 가까운 것부터.
            const bMs = nextPrewarmBucket(remaining, focusBucketNow())!;
            remaining.splice(remaining.indexOf(bMs), 1);
            const input = buildBucketInput(bMs);
            const alreadyCached = vol.hasCachedScene?.(input, false) ?? false;
            if (!alreadyCached) {
              if (!reportedActive) {
                reportedActive = true;
                setVolumetricStatus({ prewarm: { active: true, done: idx, total: totalHours, readyMs: readyMs.slice() } });
              }
              const tOne = perfStart('Prewarm', `bucket(${idx + 1}/${totalHours})`);
              await vol.prewarmScenesAsync!(
                [input],
                () => aborted,
                (_d, _t, bucketFrac) => {
                  if (!aborted) {
                    setVolumetricStatus({
                      prewarm: { active: true, done: idx, total: totalHours, bucketProgress: bucketFrac ?? 0, readyMs: readyMs.slice() },
                    });
                  }
                },
                shouldPausePrewarm,
                true,
              );
              perfEnd(tOne);
              bakedCount++;
              if (aborted) { perfEnd(tPrewarmAll, `aborted after bake ${idx + 1}/${totalHours}`); return; }
              await new Promise(r => setTimeout(r, 50));
            }
            const done = idx + 1;
            readyMs.push(bMs);
            setVolumetricStatus({
              prewarm: { active: done < totalHours, done, total: totalHours, bucketProgress: 0, readyMs: readyMs.slice() },
            });
          }
          perfEnd(tPrewarmAll, `baked=${bakedCount}/${totalHours}`);
        }
        if (!aborted) setVolumetricStatus({ prewarm: null, prewarmDone: true });

        // Phase 2: ±2시간 초기 프리워밍 완료 후, 당일 나머지 시간대를 배너 없이 유휴 시간에 조용히 미리 굽습니다.
        if (restBuckets.length > 0 && !aborted) {
          const restRemaining = restBuckets.slice();
          const pauseBg = () =>
            shouldPausePrewarm() ||
            isSlidingRef.current ||
            (performance.now() - lastInteractionEndPerfRef.current < 1500);
          while (restRemaining.length > 0) {
            if (aborted) return;
            while (pauseBg() && !aborted) {
              await new Promise(r => setTimeout(r, 120));
            }
            if (aborted) return;
            const bMs = nextPrewarmBucket(restRemaining, focusBucketNow());
            if (bMs == null) break;
            restRemaining.splice(restRemaining.indexOf(bMs), 1);
            const input = buildBucketInput(bMs);
            if (!(vol.hasCachedScene?.(input, false) ?? false)) {
              await vol.prewarmScenesAsync!(
                [input],
                () => aborted,
                undefined,
                pauseBg,
                false,
              );
            }
            if (aborted) return;
            await new Promise(r => setTimeout(r, 220));
          }
        }
      })().catch(() => {
        if (!aborted) setVolumetricStatus({ prewarm: null, prewarmDone: true });
      });
    };

    const stepVolumetricScene = (
      now: number,
      composerNow: SceneComposerHandle,
      altitudeM: number,
      effectiveAz: number,
      effectiveElev: number,
      rv: typeof remoteViewRef.current,
    ): {
      volTex: THREE.Texture | null;
      terrainMrtMs: number;
      terrainMrtRendered: boolean;
      volSyncMs: number;
      volRenderMs: number;
      isInteractingNow: boolean;
    } => {
      let volTex: THREE.Texture | null = null;
      let terrainMrtMs = 0;
      let terrainMrtRendered = false;
      let volSyncMs = 0;
      let volRenderMs = 0;
      let isInteractingOut = false;
      const volSet = skySettingsRef.current;
      const volSetting = VOLUMETRIC_SKY_ENABLED;
      if (!volSetting && volFailedRef.current) { volFailedRef.current = null; }
      if (VOLUMETRIC_SKY_ENABLED && !volSetting && !volBusyRef.current) setVolumetricStatus({ phase: 'off', error: null });
      const volWant = volSetting && !volFailedRef.current;
      if (volWant && !volRef.current && !volBusyRef.current) ensureVolumetricInstance();
      if (!volWant || !volRef.current) {
        if (volWant && volBusyRef.current) {
          const mod = loadVolumetric();
          if (mod) maybePrewarmVolumetricBake(mod, buildVolInitOpts(volSet), (volSet.pixelArtRows ?? 0) > 0);
        }
        return { volTex: null, terrainMrtMs: 0, terrainMrtRendered: false, volSyncMs: 0, volRenderMs: 0, isInteractingNow: false };
      }

      const tVolStep0 = performance.now();
      try {
        const vol = volRef.current;
        const live = loadLiveScene();
        const isLowSpec = (volSet.pixelArtRows ?? 0) > 0;
        const volTarget = isLowSpec
          ? composerNow.renderSize()
          : { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight };
        const szKey = `${volTarget.width}x${volTarget.height}`;
        if (szKey !== volSizeRef.current) { vol.setSize(volTarget.width, volTarget.height); volSizeRef.current = szKey; }
        const q = volSet.volumetricQuality ?? 'medium';
        const effRes = isLowSpec ? 1.0 : (volSet.volumetricRes ?? 0.5);
        const effBillow = isLowSpec ? false : (volSet.volumetricBillow ?? true);
        const effCells = !isLowSpec;
        const effEdgeRough = isLowSpec ? 0 : 0.5;
        const qKey = `${q}|${effRes}|${isLowSpec ? 1 : 0}|${(volSet.volumetricFlow ?? true) ? 1 : 0}|${(volSet.volumetricFlowUv ?? true) ? 1 : 0}|${volSet.volumetricPhysics ? 1 : 0}|${volSet.volumetricPhysicsIce ? 1 : 0}|${volSet.volumetricMacro ?? 1}|${volSet.volumetricMorph ? 1 : 0}|${effBillow ? 1 : 0}|${volSet.volumetricFill ?? true ? 1 : 0}|${volSet.volumetricAccurateSun ?? true ? 1 : 0}|${volSet.volumetricLowSunShadow ?? true ? 1 : 0}|${volSet.volumetricFarSun ?? true ? 1 : 0}|${volSet.volumetricSheetDiffuse ?? true ? 1 : 0}|${volSet.volumetricClampInscatter ?? true ? 1 : 0}|${volSet.volumetricIrradianceLogMu ?? true ? 1 : 0}|${(volSet.volumetricRefine ?? true) && !isLowSpec ? 1 : 0}|${volSet.volumetricCloudSpeed ?? 1}|${volSet.volumetricCloudLife ?? 1}|${volSet.volumetricCloudDebug ?? 0}|${volSet.volumetricDiffuse3d ?? true ? 1 : 0}`;
        if (qKey !== volQualityRef.current) {
          const prevKey = volQualityRef.current;
          vol.setQuality(q);
          vol.setOptions({
            flow: volSet.volumetricFlow ?? true,
            flowUv: volSet.volumetricFlowUv ?? true,
            physics: !!volSet.volumetricPhysics,
            physicsIce: !!volSet.volumetricPhysics && !!volSet.volumetricPhysicsIce,
            macro: volSet.volumetricMacro ?? 1,
            morph: !!volSet.volumetricMorph,
            billow: effBillow,
            cells: effCells,
            edgeRough: effEdgeRough,
            temporalUpscale: !isLowSpec,
            shadowTemporal: !isLowSpec,
            accurateSunBelowDeg: (volSet.volumetricAccurateSun ?? true) ? 91 : null,
            shadowMinSunDeg: (volSet.volumetricLowSunShadow ?? true) ? -4 : 12,
            farSun: volSet.volumetricFarSun ?? true,
            diffuse: (volSet.volumetricSheetDiffuse ?? true) ? 4 : 0,
            sunLowpass: 1,
            sunMarch: effBillow ? [6, 90, 1.75] : [4, 280, 2.0],
            clampInscatter: volSet.volumetricClampInscatter ?? true,
            irradianceLogMu: volSet.volumetricIrradianceLogMu ?? true,
            cloudAccum: ((volSet.volumetricRefine ?? true) && !isLowSpec) ? 0.25 : 1,
            // 얼음 셰이더는 항상 처음부터 싣습니다(+0.6% 글자). 나중에 얼음 층이 나타나 셰이더가 바뀌면 기기에서 4초대 재컴파일 멈춤이 생김(2026-12-05 실측).
            keepIceShaderLoaded: true,
            cloudDebugView: volSet.volumetricCloudDebug ?? 0,
            cloudDiffuse3d: (volSet.volumetricDiffuse3d ?? true) ? CLOUD_DIFFUSE_3D_APP : 0,
          }, false);
          // 고화질 → 저화질 전환 시에는 기존 구름 타일을 그대로 재사용하고, 저화질 → 고화질로 올릴 때만 S=128 타일이었다면 고해상도(S=256) 재합성을 트리거합니다.
          if (!prevKey || (!isLowSpec && lastVolIsFastRef.current)) {
            if (volBakeDebounceTimerRef.current) {
              clearVolBakeDebounce();
              ++volBuildSeqRef.current;
              volPendingRef.current = false;
            }
            volKeyRef.current = '';
          }
          if (isLowSpec) {
            vol.setResolutionScale(1.0);
          } else {
            const changed = volGovRef.current?.setMax(effRes);
            vol.setResolutionScale(changed ?? Math.min(effRes, vol.resolutionScale()));
          }
          volQualityRef.current = qKey; volSettleRef.current = Math.max(volSettleRef.current, isLowSpec ? 8 : 18);
        }

        const curLocCoords = locationRef.current?.coords;
        const vLat = curLocCoords?.latitude ?? 37.5, vLon = curLocCoords?.longitude ?? 127.0;
        const vElev = simRef.current?.terrain?.observerElevation ?? curLocCoords?.altitude ?? 50;
        const vDate = new Date(renderedTimeMsRef.current);
        const vPath: CloudPathData[] = simRef.current?.pathData ?? [];
        const vBucketMs = overrideStartBucketMsRef.current ?? (Math.floor(renderedTimeMsRef.current / 3600000) * 3600000 + 1800000);
        if (!volBucketWxRef.current || volBucketWxRef.current.ms !== vBucketMs || volBucketWxRef.current.path !== vPath || volBucketWxRef.current.live !== weatherRef.current) {
          volBucketWxRef.current = { ms: vBucketMs, path: vPath, live: weatherRef.current, wx: vPath.length ? getInterpolatedWeather(vPath, new Date(vBucketMs)) : (weatherRef.current ?? []) };
        }
        const vWx = volBucketWxRef.current.wx;
        const vObs = vWx?.[0] ?? null;
        const wSample = vWx?.[Math.min(4, Math.max(0, (vWx?.length ?? 0) - 1))];
        const key = loadSceneKey()!.effectiveVolSceneKey({
          sceneMs: vBucketMs, lat: vLat, lon: vLon, elevM: vElev,
          metarId: '', metar: metarRef.current, obs: vObs, sample: wSample,
        });
        const volRollDeg = rv?.rollDeg ?? cameraRollRef.current ?? 0;
        const volOffY = viewCenterOffsetYFracRef.current;
        const curEyeForKey = eyeCoords();
        const eyeKey = curEyeForKey ? `${curEyeForKey.latitude.toFixed(6)},${curEyeForKey.longitude.toFixed(6)}` : '';
        const nowPerf = performance.now();
        const isSlidingNow = !!isSlidingRef.current;
        const isTrackingActive = nowPerf < trackingActiveUntilRef.current;
        const isInteractingNow = isSlidingNow || isTrackingActive || eyeMovingRef.current || useCelestialStore.getState().isGestureBlocked || settleFrameRef.current !== null || divingAnimFrameRef.current !== null;
        isInteractingOut = isInteractingNow;
        const altQuant = altitudeM > 50
          ? Math.round(altitudeM / Math.max(10, altitudeM * (isInteractingNow ? 0.06 : 0.02)))
          : Math.round(altitudeM);
        const viewKey = `${effectiveAz.toFixed(2)}|${effectiveElev.toFixed(2)}|${camera.fov.toFixed(2)}|${altQuant}|${volRollDeg.toFixed(2)}|${volOffY.toFixed(3)}|${eyeKey}`;
        const isFast = isLowSpec;
        const volKeyChanged = Boolean(live && key !== volKeyRef.current);
        const debounceKey = `${key}|${isFast ? 1 : 0}`;
        const samePendingDebounce = Boolean(volBakeDebounceTimerRef.current && volBakeDebounceKeyRef.current === debounceKey);

        if (!volKeyChanged && volBakeDebounceTimerRef.current) {
          // 디바운스 도중 기존 적용 장면으로 되돌아오면 대기 중인 굽기 요청을 취소합니다.
          clearVolBakeDebounce();
          ++volBuildSeqRef.current;
          volPendingRef.current = false;
          setVolumetricStatus({ buildingScene: false });
        }

        if (volInteractingRef.current !== isInteractingNow) {
          volInteractingRef.current = isInteractingNow;
          markCameraEvent(isInteractingNow ? 'interactOn' : 'interactOff');
          vol.setInteracting?.(isInteractingNow, !isInteractingNow && volKeyChanged);
          composerNow.setInteracting?.(isInteractingNow);
          if (!isInteractingNow) {
            lastInteractionEndPerfRef.current = performance.now();
            sceneDirtyRef.current = true;
            if (!volPendingRef.current && !volKeyChanged) {
              volSettleRef.current = Math.max(volSettleRef.current, 18);
            }
          }
        }
        if (volKeyChanged && live && !samePendingDebounce) {
          // 프리워밍과 같은 시간대 버킷(vBucketMs) 날씨로 구름 타일 캐시를 조회·생성해 분 단위 스크롤에서 불필요한 재계산을 막습니다.
          const vBucketDate = vPath.length ? new Date(vBucketMs) : vDate;
          const bucketWx = vPath.length ? vWx : (weatherRef.current ?? []);
          const built = perfSpan('구름굽기:buildLiveScene', () => live.buildLiveScene({
            lat: vLat, lon: vLon, heightM: vElev, date: vBucketDate, pathData: vPath,
            obs: bucketWx[0] ?? vObs, interpolatedWeather: bucketWx.length ? bucketWx : vWx,
            az: effectiveAz, el: effectiveElev, fov: camera.fov, altitudeM,
            metar: metarRef.current, metars: metarsRef.current, cloudSpeed: skySettingsRef.current.volumetricCloudSpeed, cloudLife: skySettingsRef.current.volumetricCloudLife, fill: skySettingsRef.current.volumetricFill ?? true,
          }));
          const cachedHit = vol.hasCachedScene?.(built.input, isFast) ?? false;
          if (cachedHit) {
            clearVolBakeDebounce();
            ++volBuildSeqRef.current;
            lastSlidingVolBuildTimeRef.current = nowPerf;
            lastVolIsFastRef.current = isFast;
            volKeyRef.current = key;
            volPendingRef.current = false;
            vol.setScene(built.input);
            volSceneOriginRef.current = { latitude: vLat, longitude: vLon };
            lastVolContMinRef.current = null;
            volumetricStats.weatherMs = vol.weatherMs();
            volHasSceneRef.current = true;
            if (!isSlidingNow) setVolumetricStatus({ buildingScene: false, summary: built.summary + layerOpticsNote(built.input.layers, vol.physicsInfo()) });
            else setVolumetricStatus({ buildingScene: false });
            const g = built.genus;
            lastVolSceneRef.current = built.obs ? {
              t: vDate.toISOString(),
              low: Math.round(built.obs.low), mid: Math.round(built.obs.mid), high: Math.round(built.obs.high),
              total: built.obs.total != null ? Math.round(built.obs.total) : undefined,
              genus: g ? `${g.low ?? '-'}/${g.mid ?? '-'}/${g.high ?? '-'}` : '-',
              tau: built.tauDni != null ? Math.round(built.tauDni * 10) / 10 : undefined,
            } : null;
            volViewRef.current = '';
            lastVolDateSyncRef.current.targetMs = null;
            volSettleRef.current = 18;
            volFreshRef.current = false;
          } else if (
            !volHasSceneRef.current ||
            !isSlidingNow ||
            (nowPerf - lastTargetSyncPerfRef.current >= 165 && nowPerf - lastSlidingVolBuildTimeRef.current > 280)
          ) {
            const hadDebounce = volBakeDebounceTimerRef.current !== null;
            clearVolBakeDebounce();
            // 직전 비동기 굽기가 아직 적용 전 진행 중이었다면 키를 비우고 바로 취소 신호를 보냅니다.
            if (!hadDebounce && volPendingRef.current) {
              volKeyRef.current = '';
            }
            vol.cancelAsync?.();
            const isFirstCloudScene = !volHasSceneRef.current;
            if (isFirstCloudScene) {
              perfSpan('구름굽기:첫 setScene(빈 층)', () => vol.setScene({ ...built.input, layers: [], macro: undefined }));
              volSceneOriginRef.current = { latitude: vLat, longitude: vLon };
              volHasSceneRef.current = true;
              volViewRef.current = '';
              lastVolDateSyncRef.current.targetMs = null;
            }
            lastSlidingVolBuildTimeRef.current = nowPerf;
            lastVolIsFastRef.current = isFast;
            volPendingRef.current = true;
            volSettleRef.current = 0;
            setVolumetricStatus({ buildingScene: true, sceneProgress: 0.04 });
            if (framesToRenderRef.current > 1) framesToRenderRef.current = 1;
            const myBuildSeq = ++volBuildSeqRef.current;
            volBakeDebounceKeyRef.current = debounceKey;
            volBakeDebounceTimerRef.current = setTimeout(() => {
              volBakeDebounceTimerRef.current = null;
              volBakeDebounceKeyRef.current = '';
              if (volBuildSeqRef.current !== myBuildSeq || volRef.current !== vol) return;
              volKeyRef.current = key;
              const tW = Date.now();
              const asyncSliceMs = isFirstCloudScene ? 8 : (isSlidingRef.current ? 4 : 10);
              const nativeGen = nextNativeBakeGen(['weather', 'wave']);
              vol.setSceneAsync(built.input, isFast, asyncSliceMs, frac => {
                if (volBuildSeqRef.current === myBuildSeq) {
                  setVolumetricStatus({ sceneProgress: frac });
                }
              }, nativeGen).then(applied => {
                if (volBuildSeqRef.current !== myBuildSeq) return;
                perfLog('Volumetric', isFirstCloudScene ? 'firstBake' : 'sceneBake', Date.now() - tW, `applied=${applied}, fast=${isFast}`);
                volPendingRef.current = false;
                volumetricStats.weatherMs = vol.weatherMs();
                if (applied) {
                  volHasSceneRef.current = true;
                  volSceneOriginRef.current = { latitude: vLat, longitude: vLon };
                  lastVolContMinRef.current = null;
                  setVolumetricStatus({ buildingScene: false, sceneProgress: 1, summary: built.summary + layerOpticsNote(built.input.layers, vol.physicsInfo()) });
                  const g = built.genus;
                  lastVolSceneRef.current = built.obs ? {
                    t: vDate.toISOString(),
                    low: Math.round(built.obs.low), mid: Math.round(built.obs.mid), high: Math.round(built.obs.high),
                    total: built.obs.total != null ? Math.round(built.obs.total) : undefined,
                    genus: g ? `${g.low ?? '-'}/${g.mid ?? '-'}/${g.high ?? '-'}` : '-',
                    tau: built.tauDni != null ? Math.round(built.tauDni * 10) / 10 : undefined,
                  } : null;
                  volViewRef.current = '';
                  lastVolDateSyncRef.current.targetMs = null;
                  volSettleRef.current = 18;
                  volFreshRef.current = false;
                } else if (volKeyRef.current === key) {
                  volKeyRef.current = '';
                  setVolumetricStatus({ buildingScene: false });
                } else {
                  setVolumetricStatus({ buildingScene: false });
                }
                if (__DEV__ && Date.now() - tW > 50) console.log(`[SkyScene] 볼륨 층 ${applied ? '바꿈' : '버림'} ${Date.now() - tW}ms`);
                requestRender(3);
              }).catch(e => {
                if (volBuildSeqRef.current !== myBuildSeq) return;
                volPendingRef.current = false;
                if (volKeyRef.current === key) volKeyRef.current = '';
                volFailedRef.current = '층: ' + String((e as Error)?.message ?? e);
                setVolumetricStatus({ phase: 'failed', buildingScene: false, error: volFailedRef.current });
                console.warn('[SkyScene] 볼륨 층 생성 실패:', (e as Error)?.stack ?? e); requestRender(2);
              });
            }, VOL_BAKE_DEBOUNCE_MS);
          } else if (volBakeDebounceTimerRef.current) {
            clearVolBakeDebounce();
            ++volBuildSeqRef.current;
            volPendingRef.current = false;
            setVolumetricStatus({ buildingScene: false });
          }
        }
        // 시간 막대를 끄는 중에도 시작(다른 날로 넘어가면 그날을 곧바로 굽기 시작) — 저화질(도트) 모드에서는 24시간 백그라운드 사전 합성을 생략합니다.
        if (!isLowSpec && live && volHasSceneRef.current && !volPendingRef.current && vPath.length > 0 && vol.prewarmScenesAsync) {
          startDayPrewarmIfNeeded(live, vol, vLat, vLon, vElev, vDate, vBucketMs, vPath, effectiveAz, effectiveElev, altitudeM);
        }
        // 프리워밍이 아예 돌지 않는 환경(저화질 · 날씨 없음 · 프리워밍 미지원)은 시작 로딩이 영원히 기다리지 않게 "끝남"으로 표시.
        if (live && volHasSceneRef.current && !volPendingRef.current && (isLowSpec || vPath.length === 0 || !vol.prewarmScenesAsync)) {
          setVolumetricStatus({ prewarmDone: true });
        }
        if (volHasSceneRef.current) {
          const nowWall = Date.now();
          const vMs = vDate.getTime();
          const overrideMs = overrideSceneTimeMsRef.current;
          const syncDecision = evaluateVolDateSync({
            targetMs: overrideMs ?? targetTimeMsRef.current,
            overrideActive: overrideMs !== null,
            renderedMs: vMs,
            nowWall,
            lastSync: lastVolDateSyncRef.current,
            driftAnchor: driftAnchorRef.current,
            volPending: volPendingRef.current,
            isInteracting: isInteractingNow,
            // 다듬기 중에도 바람 드리프트를 미룸 — 그리는 동안 구름이 흐르면 누적이 흐르는 그림을 섞어 일렁임.
            volSettleRemaining: volSettleRef.current + volRefineRef.current,
            isLiveClock: !useCelestialStore.getState().isTimeMachineEnabled && Math.abs(targetTimeMsRef.current - nowWall) <= 60_000,
          });
          driftAnchorRef.current = syncDecision.nextAnchor;
          lastVolDateSyncRef.current = syncDecision.nextLastSync;
          const curMin = Math.floor(vMs / 60000);
          const contThrottleOk = !isInteractingNow || nowPerf - lastVolContWallMsRef.current >= 250;
          if (live && !volPendingRef.current && vol.updateContinuousScene && lastVolContMinRef.current !== curMin && contThrottleOk) {
            lastVolContMinRef.current = curMin;
            lastVolContWallMsRef.current = nowPerf;
            const contWx = vPath.length ? getInterpolatedWeather(vPath, vDate) : (weatherRef.current ?? []);
            if (contWx.length > 0) {
              const tCont0 = performance.now();
              const contBuilt = live.buildLiveScene({
                lat: vLat, lon: vLon, heightM: vElev, date: vDate, pathData: vPath,
                obs: contWx[0] ?? null, interpolatedWeather: contWx,
                az: effectiveAz, el: effectiveElev, fov: camera.fov, altitudeM,
                metar: metarRef.current, metars: metarsRef.current, cloudSpeed: skySettingsRef.current.volumetricCloudSpeed, cloudLife: skySettingsRef.current.volumetricCloudLife, fill: skySettingsRef.current.volumetricFill ?? true,
              });
              const tCont1 = performance.now();
              vol.updateContinuousScene(contBuilt.input);
              markCameraEvent('volCont', `build=${(tCont1 - tCont0).toFixed(0)},update=${(performance.now() - tCont1).toFixed(0)}`);
              if (!isSlidingNow) setVolumetricStatus({ summary: contBuilt.summary + layerOpticsNote(contBuilt.input.layers, vol.physicsInfo()) });
            }
          }
          if (syncDecision.shouldCallSetDate) {
            const tDate0 = performance.now();
            vol.setDate(vDate, syncDecision.driftSec);
            markCameraEvent('volDate', (performance.now() - tDate0).toFixed(0));
          }
          if (syncDecision.shouldResetSettle) volSettleRef.current = Math.max(volSettleRef.current, 18);
          const intervalMs = lastRenderTsRef.current > 0 ? now - lastRenderTsRef.current : 0;
          const dtSec = intervalMs > 0 ? Math.min(0.1, Math.max(0.001, intervalMs / 1000)) : 1 / 60;
          const gov = volGovRef.current;
          if (gov && !isLowSpec && (volSet.volumetricAutoRes ?? true) && isInteractingNow) {
            const next = gov.sample(intervalMs);
            if (next != null) {
              markCameraEvent('resScaleChange', next.toFixed(2));
              vol.setResolutionScale(next);
              volSettleRef.current = Math.max(volSettleRef.current, 18);
            }
          }
          volumetricStats.frameMs = gov?.emaMs ?? 0;
          volumetricStats.resScale = vol.resolutionScale();
          volumetricStats.quality = q;

          const terrainOn = !!terrainFieldRef.current?.mesh.visible;
          const buildingsOn = !!buildingFieldRef.current?.mesh.visible;
          const anyTerrainOn = terrainOn || buildingsOn;
          const qSunStep = isSlidingNow ? (1 / 1.5) : (isInteractingNow ? 4 : 20);
          const qSunAlt = Math.round(sunAltRef.current * qSunStep);
          const qSunAz = Math.round(sunAzRef.current * qSunStep);
          const bldSerial = buildingsOn ? buildingFieldRef.current!.geomSerial() : -1;
          const qSnow = Math.round(((terrainFieldRef.current?.material.uniforms.uSnowCover?.value as number | undefined) ?? 0) * 50);
          const qSnowLine = Math.round(((terrainFieldRef.current?.material.uniforms.uSnowLineM?.value as number | undefined) ?? 6000) / 25);
          const terrainPassKey = `${viewKey}|${qSunAlt}|${qSunAz}|${terrainFieldRef.current?.mesh.uuid ?? ''}|${terrainOn ? 1 : 0}|${bldSerial}|${urbanSerialRef.current}|${demSerialRef.current}|${qSnow}|${qSnowLine}`;
          composerNow.setTerrainLit(true);
          const tTer0 = performance.now();
          terrainMrtRendered = composerNow.prepareTerrainDistance(renderer as unknown as THREE.WebGLRenderer, scene, camera, terrainPassKey);
          terrainMrtMs = performance.now() - tTer0;
          const ridge = terrainOn ? terrainFieldRef.current!.sunRidge() : null;
          vol.setTerrainDistance(anyTerrainOn ? composerNow.terrainDistanceTexture() : null, anyTerrainOn ? composerNow.terrainLitTexture() : null,
            ridge?.valid ? ridge.texture : null, (seaPlaneRef.current?.material.uniforms.uSlopeVar?.value as number | undefined) ?? 0.03,
            anyTerrainOn ? composerNow.terrainLit2Texture() : null);

          if (viewKey !== volViewRef.current) {
            const volHere = volSceneOriginRef.current ?? locationRef.current?.coords;
            const rawEyeOff = curEyeForKey && volHere ? localOffsetM(volHere, curEyeForKey.latitude, curEyeForKey.longitude) : { eastM: 0, northM: 0 };
            const farFromOrigin = Math.hypot(rawEyeOff.eastM, rawEyeOff.northM) > 30_000;
            vol.setEyeOffset?.(farFromOrigin ? 0 : rawEyeOff.northM, farFromOrigin ? 0 : rawEyeOff.eastM);
            vol.setView(effectiveAz, effectiveElev, camera.fov, altitudeM, volRollDeg, volOffY);
            volViewRef.current = viewKey;
            if (overrideSceneTimeMsRef.current === null && !volPendingRef.current) {
              volSettleRef.current = Math.max(volSettleRef.current, 18);
            }
          }
          // 표본 누적은 가만히 있는 다듬기 동안만(이번 프레임을 그리기 전에 정함) — 움직일 때 섞으면 구름이 일렁이고 끌립니다.
          const accumWant = volRefineRef.current > 0 && volSettleRef.current === 0 && !isInteractingNow && !isSlidingNow
            && (skySettingsRef.current.volumetricRefine ?? true) && (skySettingsRef.current.pixelArtRows ?? 0) <= 0;
          if (accumWant !== volAccumOnRef.current) { volAccumOnRef.current = accumWant; vol.setCloudAccumActive?.(accumWant); }
          vol.setGroundGrain?.(isLowSpec ? -1 : (skySettingsRef.current.volumetricGroundGrain ?? 1));
          vol.setExposureMode?.(
            skySettingsRef.current.sandboxManualExposure && !skySettingsRef.current.sandboxAutoMeter && zoomProgressRef.current <= P_FOV_END
              ? 'table'
              : (skySettingsRef.current.volumetricExposureMode ?? 'metered'),
            skySettingsRef.current.sandboxExposureEv ?? 0,
          );
          // 성능 로그: 이번 볼륨 렌더에서 셰이더가 새로 컴파일됐는지 · 텍스처(렌더 타깃)가 다시 할당됐는지(드래그 시작 때 volTex 300 ms 급 정체, 2026-12-01).
          // three 는 새 프로그램을 만들면 옛것을 버려 개수는 같을 수 있음 → 프로그램 id 최댓값(새로 만들 때마다 증가)으로 셈.
          const rInfo = rendererRef.current?.info as { programs?: { id: number }[]; memory?: { textures: number } } | undefined;
          const maxProgId = () => (rInfo?.programs ?? []).reduce((m, p) => Math.max(m, p.id ?? 0), 0);
          const progs0 = maxProgId(), texs0 = rInfo?.memory?.textures ?? 0;
          const tVolTex0 = performance.now();
          const cachedVolTex = longExpSkipVolRef.current ? vol.getLastOutputTexture?.() ?? null : null;
          volTex = cachedVolTex ?? vol.renderToTexture(dtSec);
          volRenderMs = performance.now() - tVolTex0;
          const dP = rInfo ? maxProgId() - progs0 : 0;
          const dT = rInfo ? (rInfo.memory?.textures ?? 0) - texs0 : 0;
          if (dP !== 0) markCameraEvent('volCompile', String(dP));
          if (volRenderMs >= 300 || dP !== 0) perfMark('볼륨렌더', { ms: Math.round(volRenderMs), 새셰이더: dP, 새텍스처: dT, 프로그램수: rInfo?.programs?.length ?? -1, 해상도: volGovRef.current?.scale });
          if (dT !== 0) markCameraEvent('volTexAlloc', String(dT));
          // GPU 안전장치(2026-12-02): 셰이더 컴파일 프레임(dP !== 0)은 빼고, 단일 볼륨 렌더가 250ms/700ms를 넘으면
          // GPU watchdog(log_gpu_snapshot → signal 9)에 걸리기 전에 즉시 해상도·행진 걸음 수를 낮춥니다.
          if (gov && !isLowSpec && dP === 0) {
            const guard = gov.reportRenderMs(volRenderMs);
            if (guard.scale != null && (volSet.volumetricAutoRes ?? true)) {
              markCameraEvent('resScaleChange', `guard:${guard.scale.toFixed(2)}`);
              vol.setResolutionScale(guard.scale);
              volSettleRef.current = Math.max(volSettleRef.current, 18);
            }
            if (guard.guardChanged) {
              markCameraEvent('gpuGuard', `${guard.guardLevel}(${volRenderMs.toFixed(0)}ms)`);
              vol.setGpuGuardLevel?.(guard.guardLevel);
            }
            volumetricStats.gpuGuard = guard.guardLevel;
            volumetricStats.resScale = vol.resolutionScale();
          }
          if (volSettleRef.current > 0) {
            volSettleRef.current--;
            // 도트 모드(저화질)도 다듬기: 정착 18 프레임에서 멈추면 표본 잡음이 굳어 자글거림(2026-12-02 사용자). 도트 버퍼(384 줄)라 프레임이 쌈 — 상한 2.5 초 그대로.
            if (volSettleRef.current === 0 && (skySettingsRef.current.volumetricRefine ?? true)) { volRefineRef.current = VOL_REFINE_FRAMES; volRefineStartRef.current = performance.now(); }
            if (framesToRenderRef.current < 2) framesToRenderRef.current = 2;
          } else if (volRefineRef.current > 0 && (isInteractingNow || isSlidingNow || performance.now() - volRefineStartRef.current > VOL_REFINE_MAX_MS)) {
            volRefineRef.current = 0;   // 손을 대거나 시간 상한을 넘기면 다듬기를 끝냄(느린 기기에서 오래 붙잡지 않게)
          } else if (volRefineRef.current > 0) {
            // 정착 뒤 다듬기(2026-11-26 알갱이 잡음): 시간 업스케일은 화소마다 16 프레임에 표본 하나라, 정착(18 프레임)에서 멈추면
            // 표본 1 개의 행진 잡음이 굳습니다. 손을 뗀 채로 몇 초 더 그려 구름 패스의 누적(cloudAccum)이 표본을 평균하게 합니다.
            volRefineRef.current--;
            if (framesToRenderRef.current < 2) framesToRenderRef.current = 2;
          }
        }
      } catch (e) {
        volTex = null;
        volFailedRef.current = '프레임: ' + String((e as Error)?.message ?? e);
        setVolumetricStatus({ phase: 'failed', error: volFailedRef.current });
        try { volRef.current?.dispose(); } catch { /* 이미 망가진 장면 */ }
        volRef.current = null;
        volHasSceneRef.current = false;
        volPendingRef.current = false;
        console.warn('[SkyScene] 볼륨 하늘 프레임 실패:', (e as Error)?.stack ?? e);
      }
      volSyncMs = Math.max(0, performance.now() - tVolStep0 - terrainMrtMs - volRenderMs);
      return { volTex, terrainMrtMs, terrainMrtRendered, volSyncMs, volRenderMs, isInteractingNow: isInteractingOut };
    };

    const renderFrameWithComposer = (composerNow: SceneComposerHandle, dw: number, dh: number, volTex: THREE.Texture | null) => {
      composerNow.setExternalSky(volTex);
      if (sunRef.current) setSunCloudAlpha(sunRef.current, volTex);
      if (moonRef.current) setMoonCloudAlpha(moonRef.current, volTex);
      if (!volTex) composerNow.setTerrainLit(false);
      composerNow.setAntiAlias(Boolean(skySettingsRef.current.volumetricAntiAlias));
      const volFogExtKm = volTex ? (volRef.current?.surfaceFogExtinctionKm?.() ?? 0) : 0;
      const isLowSpecNow = (skySettingsRef.current.pixelArtRows ?? 0) > 0;
      const grainOnNow = volTex && !isLowSpecNow && (skySettingsRef.current.volumetricGroundGrain ?? 1) > 0 ? 1 : 0;
      const grainCellNow = volTex && volRef.current ? 1 / Math.max(0.05, volRef.current.resolutionScale()) : 2;
      for (const h of [terrainFieldRef.current, buildingFieldRef.current, seaPlaneRef.current]) {
        if (!h) continue;
        h.material.colorWrite = !volTex;
        if (h.material.uniforms.uDepthOnly) h.material.uniforms.uDepthOnly.value = volTex ? 1 : 0;
        if (h.material.uniforms.uFogExtKm) h.material.uniforms.uFogExtKm.value = volFogExtKm;
        if (h.material.uniforms.uGroundGrain) h.material.uniforms.uGroundGrain.value = grainOnNow;
        if (h.material.uniforms.uGroundGrainCell) h.material.uniforms.uGroundGrainCell.value = grainCellNow;
      }
      volDrewRef.current = !!volTex;
      if (volTex) volFreshRef.current = true;

      const accumDir = accumDirectiveRef.current;
      if (accumDir) {
        const threeRenderer = renderer as unknown as THREE.WebGLRenderer;
        accumDirectiveRef.current = null;
        if (accumDir.begin) composerNow.beginAccumulation(threeRenderer);
        if (accumDir.captureStep) {
          composerNow.renderAccumStep(threeRenderer, scene, camera, {
            weight: accumDir.captureStep.weight,
            captureAsFixedBase: accumDir.captureStep.fixedBase,
            lighten: accumDir.captureStep.lighten,
          });
        }
        if (accumDir.pendingResolve) {
          composerNow.resolveAccumulation(threeRenderer, {
            exposureGain: accumDir.pendingResolve.gain,
            shadowLift: accumDir.pendingResolve.shadowLift,
            useFixedGround: accumDir.pendingResolve.fixedGround,
          });
        }
        accumDir.onDone?.();
      } else if (liveAccumRef.current?.started) {
        const liveAcc = liveAccumRef.current;
        composerNow.resolveAccumulation(renderer as unknown as THREE.WebGLRenderer, {
          exposureGain: liveAcc.exposureGain,
          shadowLift: liveAcc.shadowLift,
          useFixedGround: false,
        });
      } else if (activeBatchAccumResolveRef.current) {
        const batchAcc = activeBatchAccumResolveRef.current;
        composerNow.resolveAccumulation(renderer as unknown as THREE.WebGLRenderer, {
          exposureGain: batchAcc.gain,
          shadowLift: batchAcc.shadowLift,
          useFixedGround: batchAcc.fixedGround,
        });
      } else {
        renderer.setViewport(0, 0, dw, dh);
        renderer.setScissorTest(false);
        composerNow.render(renderer as unknown as THREE.WebGLRenderer, scene, camera);
      }

      if (!isSceneReadyRef.current) {
        if (!VOLUMETRIC_SKY_ENABLED || !!volTex) {
          isSceneReadyRef.current = true;
          useCelestialStore.getState().setAppReady(true);
        }
      }
    };

    const refreshCelestialLabels = (frameDate: Date) => {
      const ratio = pixelRatioRef.current || 1;
      const curVw = layoutSizeRef.current.w || sceneWidthRef.current || gl.drawingBufferWidth / ratio;
      const curVh = layoutSizeRef.current.h || viewSizeRef.current.h || gl.drawingBufferHeight / ratio;
      sunEdgeRef.current?.updateFromCamera({
        camera,
        vw: curVw,
        vh: curVh,
        bottomInset: bottomInsetRef.current,
        sunAltDeg: sunAltRef.current,
        sunAzDeg: sunAzRef.current,
        visible:
          !hideHudOverlayRef.current &&
          layersRef.current.sun !== false &&
          zoomProgressRef.current <= P_FOV_END + 0.05 &&
          remoteViewRef.current === null,
      });
      const nowForLabel = Date.now();
      if (layersRef.current.labels === false || nowForLabel - lastLabelUpdateMsRef.current < 250) return;
      lastLabelUpdateMsRef.current = nowForLabel;
      const labs = zoomProgressRef.current <= P_FOV_END + 0.05
        ? projectCelestialScreenLabels({
            camera,
            vw: layoutSizeRef.current.w || sceneWidthRef.current || gl.drawingBufferWidth / ratio,
            vh: layoutSizeRef.current.h || viewSizeRef.current.h || gl.drawingBufferHeight / ratio,
            layers: layersRef.current,
            sunPos: sunRef.current?.mesh?.position ?? null,
            moonPos: moonRef.current?.group?.position ?? null,
            sunAltDeg: sunAltRef.current,
            sunDiscRadiusDeg: sunDiscRadiusDegRef.current,
            eyeHeightM: eyeHeightRef.current,
            terrain: simRef.current?.terrain,
            equToHorizon: equToHorizonRef.current,
            frameDate,
            lang: useCelestialStore.getState().language,
            pickedTarget: pickedTargetRef.current,
            pickedView: pickedViewRef.current,
          })
        : [];
      const prevLabs = prevLabelsRef.current;
      const labelsChanged =
        labs.length !== prevLabs.length ||
        labs.some((a, i) => {
          const b = prevLabs[i];
          return a.id !== b.id || a.name !== b.name || a.color !== b.color || Math.hypot(a.x - b.x, a.y - b.y) >= 1.5;
        });
      if (labelsChanged) {
        markCameraEvent('reactLabel');
        prevLabelsRef.current = labs;
        setCelestialLabels(labs);
      }
    };

    const animate = () => {
      if (contextLost || isSnapshottingRef.current) {
        isLoopRunningRef.current = false;
        return;
      }
      if (!isActiveRef.current && !remoteViewRef.current) {
        isLoopRunningRef.current = false;
        return;
      }
      if (!remoteViewRef.current && !glVisibleForProgress(zoomProgressRef.current)) {
        isLoopRunningRef.current = false;
        return;
      }

      const now = performance.now();
      if (lastRenderTsRef.current > 0 && now - lastRenderTsRef.current < 15.5) {
        animFrameRef.current = requestAnimationFrame(animate);
        return;
      }

      if (lastRenderTsRef.current > 0) recordAscent('gl', zoomProgressRef.current, now - lastRenderTsRef.current);
      const jsGapMs = prevFrameEndPerfRef.current > 0 ? Math.max(0, now - prevFrameEndPerfRef.current) : 0;
      let updateSceneMs = 0;
      let frameUpdateSub: typeof lastUpdateSubRef.current = undefined;
      let poseMs = 0;
      let bakeMs = 0;
      let terrainMrtMs = 0;
      let terrainMrtRendered = false;
      let volSyncMs = 0;
      let volRenderMs = 0;
      let composerMs = 0;
      let labelsMs = 0;
      let isInteractingFrame = false;
      let curAz = cameraAzRef.current;
      let curEl = cameraElevRef.current;
      let curAltM = 1.6;

      syncGlDrawingBufferSize(gl);
      const dw = gl.drawingBufferWidth;
      const dh = gl.drawingBufferHeight;
      syncBufferSize(dw, dh, `${dw}x${dh}`);
      stepAdaptiveSoftScale(now);

      let isTrackingMoving = false;
      try {
        const isLive = !useCelestialStore.getState().isTimeMachineEnabled && Math.abs(targetTimeMsRef.current - Date.now()) <= 60_000;
        const wallElapsedMs = (isSlidingRef.current || !isLive) ? 0 : Math.max(0, performance.now() - lastTargetSyncPerfRef.current);
        const effectiveTimeMs = overrideSceneTimeMsRef.current ?? (targetTimeMsRef.current + wallElapsedMs);
        renderedTimeMsRef.current = effectiveTimeMs;
        const frameDate = new Date(renderedTimeMsRef.current);
        const isPureCameraDrag =
          useCelestialStore.getState().isGestureBlocked &&
          !isSlidingRef.current &&
          overrideSceneTimeMsRef.current === null;
        if (
          sceneDirtyRef.current ||
          isSlidingRef.current ||
          overrideSceneTimeMsRef.current !== null ||
          (!isPureCameraDrag && (
            Math.abs(effectiveTimeMs - lastUpdateSceneTimeMsRef.current) >= 500 ||
            now - lastUpdateSceneWallMsRef.current >= 500
          ))
        ) {
          const tUpd0 = performance.now();
          updateScene(frameDate);
          updateSceneMs = performance.now() - tUpd0;
          frameUpdateSub = lastUpdateSubRef.current;
          sceneDirtyRef.current = false;
          lastUpdateSceneTimeMsRef.current = effectiveTimeMs;
          lastUpdateSceneWallMsRef.current = now;
        }

        const tPose0 = performance.now();
        isTrackingMoving = applyTrackingStep(frameDate);
        if (isTrackingMoving) markCameraEvent('track');
        const rv = remoteViewRef.current;
        const poseRes = syncCameraPoseAndSurfaceOffsets(rv);
        const altitudeM = poseRes.altitudeM;
        const effectiveAz = poseRes.effectiveAz;
        const effectiveElev = poseRes.effectiveElev;
        bakeMs = poseRes.bakeMs;
        curAz = effectiveAz;
        curEl = effectiveElev;
        curAltM = altitudeM;
        syncTuningAndCityLightUniforms();
        poseMs = Math.max(0, performance.now() - tPose0 - bakeMs);

        const composerNow = composerRef.current;
        if (composerNow) {
          composerNow.setPixelArt(skySettingsRef.current.pixelArtRows ?? 0);
          {
            // 밤 불빛 번짐: 해가 −6° 아래로 깊어질수록(−14° 에서 최대) 블룸 문턱을 낮추고 세기를 올려 불빛 점이 번지게 합니다. 낮·박명엔 기본값 그대로(연속 보간).
            const nbT = Math.max(0, Math.min(1, (-6 - sunAltRef.current) / 8));
            const nb = layersRef.current.cityLights !== false ? nbT * nbT * (3 - 2 * nbT) : 0;
            composerNow.setBloom({
              strength: DEFAULT_BLOOM.strength + (2.5 - DEFAULT_BLOOM.strength) * nb,
              threshold: DEFAULT_BLOOM.threshold + (0.22 - DEFAULT_BLOOM.threshold) * nb,
              knee: DEFAULT_BLOOM.knee + (0.2 - DEFAULT_BLOOM.knee) * nb,
            });
          }
          const useMoonComposerDir = sunAltRef.current < -6 && !!moonRef.current?.group.visible && layersRef.current.moon;
          if (useMoonComposerDir && moonRef.current) {
            sunDirRayVec.copy(moonRef.current.group.position).normalize();
            const moonComposerAlt = (Math.asin(Math.max(-1, Math.min(1, sunDirRayVec.y))) * 180) / Math.PI;
            composerNow.setSun(sunDirRayVec, moonComposerAlt);
          } else {
            const rayAlt = (getApparentAltitude(sunAltRef.current) * Math.PI) / 180;
            const rayAz = (sunAzRef.current * Math.PI) / 180;
            composerNow.setSun(
              sunDirRayVec.set(Math.cos(rayAlt) * Math.sin(rayAz), Math.sin(rayAlt), -Math.cos(rayAlt) * Math.cos(rayAz)),
              sunAltRef.current,
            );
          }
          {
            // 해 둘레 아지랑이: 해 쪽으로 크게 당길 때(화각 18°→4°, 해 원반 줌 디테일과 같은 곡선)만, 해가 떠 있는 동안.
            const tz = Math.max(0, Math.min(1, (18 - fovRef.current) / 14));
            const altRamp = Math.max(0, Math.min(1, (sunAltRef.current + 1) / 4));
            const shimmerAmt = tz * tz * (3 - 2 * tz) * altRamp;
            const shimmerSec = now / 1000;
            composerNow.setShimmer(shimmerAmt, shimmerSec);
            const sunU = sunRef.current?.material.uniforms;
            if (sunU?.uShimmer) { sunU.uShimmer.value = shimmerAmt; sunU.uTime.value = shimmerSec % 600; }
          }
          const liveStaggerOk =
            !rv && !accumDirectiveRef.current && !liveAccumRef.current?.started && !activeBatchAccumResolveRef.current;
          composerNow.setStaggeredCompile?.(liveStaggerOk);
          volRef.current?.setStaggeredCompile?.(liveStaggerOk);
          const volRes = stepVolumetricScene(now, composerNow, altitudeM, effectiveAz, effectiveElev, rv);
          terrainMrtMs = volRes.terrainMrtMs;
          terrainMrtRendered = volRes.terrainMrtRendered;
          volSyncMs = volRes.volSyncMs;
          volRenderMs = volRes.volRenderMs;
          isInteractingFrame = volRes.isInteractingNow;
          const tComp0 = performance.now();
          renderFrameWithComposer(composerNow, dw, dh, volRes.volTex);
          composerMs = performance.now() - tComp0;
          // 분할 사전 컴파일: 현재 프레임에 새 셰이더 링크가 없었으면 대기 중인 합성기·볼륨·씬 셰이더 중 최대 1개만 미리 링크합니다.
          if (liveStaggerOk) {
            const threeR = renderer as unknown as THREE.WebGLRenderer;
            let didPrecompile = false;
            const cStep = composerNow.prewarmShadersStep?.(threeR, 1);
            if (cStep && cStep.compiled > 0) didPrecompile = true;
            if (!didPrecompile && volRef.current?.precompileStep) {
              const vStep = volRef.current.precompileStep(1);
              if (vStep.compiled > 0) didPrecompile = true;
            }
            if (!didPrecompile && sceneShaderCompiler.hasPending()) {
              const sStep = sceneShaderCompiler.step(threeR, 1);
              if (sStep.compiled > 0) didPrecompile = true;
            }
            const morePending =
              Boolean(composerNow.wasDeferredForCompile?.()) ||
              Boolean(cStep && !cStep.done) ||
              sceneShaderCompiler.hasPending();
            if (morePending && framesToRenderRef.current < 2) {
              framesToRenderRef.current = 2;
            }
          }
        } else {
          const tComp0 = performance.now();
          renderer.setViewport(0, 0, dw, dh);
          renderer.setScissorTest(false);
          renderer.render(scene, camera);
          if (accumDirectiveRef.current) {
            const cb = accumDirectiveRef.current.onDone;
            accumDirectiveRef.current = null;
            cb?.();
          }
          if (!isSceneReadyRef.current) {
            isSceneReadyRef.current = true;
            useCelestialStore.getState().setAppReady(true);
          }
          composerMs = performance.now() - tComp0;
        }
        consecutiveErrors = 0;
        const tLbl0 = performance.now();
        refreshCelestialLabels(frameDate);
        labelsMs = performance.now() - tLbl0;
      } catch (e) {
        consecutiveErrors++;
        console.warn(`[SkyScene] Render frame warning (${consecutiveErrors}/10):`, e);
        if (consecutiveErrors >= 10) {
          console.error('[SkyScene] Exceeded consecutive render error limit, pausing loop.');
          contextLost = true;
          isLoopRunningRef.current = false;
          return;
        }
      }

      const tFlush0 = performance.now();
      gl.endFrameEXP();
      const frameEndPerf = performance.now();
      const glFlushMs = frameEndPerf - tFlush0;
      const dtMs = prevFrameEndPerfRef.current > 0 ? frameEndPerf - prevFrameEndPerfRef.current : frameEndPerf - now;
      const cpuTotalMs = frameEndPerf - now;
      if (cpuTotalMs >= 300) perfMark('GL프레임 느림', { 총: Math.round(cpuTotalMs), 씬갱신: Math.round(updateSceneMs), 포즈: Math.round(poseMs), 굽기: Math.round(bakeMs), 지형MRT: Math.round(terrainMrtMs), 볼륨동기: Math.round(volSyncMs), 볼륨렌더: Math.round(volRenderMs), 합성: Math.round(composerMs), 플러시: Math.round(glFlushMs), 라벨: Math.round(labelsMs), 앞공백: Math.round(jsGapMs) });

      const curEyeNow = eyeCoords();
      const eyeLat = curEyeNow?.latitude ?? 0;
      const eyeLon = curEyeNow?.longitude ?? 0;
      const prevPose = prevCamPoseRef.current;
      const camMoved =
        prevPose.az !== -999 &&
        (Math.abs(((curAz - prevPose.az + 540) % 360) - 180) > 0.015 ||
          Math.abs(curEl - prevPose.el) > 0.015 ||
          Math.abs(camera.fov - prevPose.fov) > 0.015 ||
          Math.abs(curAltM - prevPose.alt) > 0.05 ||
          Math.abs(eyeLat - prevPose.eyeLat) > 1e-7 ||
          Math.abs(eyeLon - prevPose.eyeLon) > 1e-7);
      prevPose.az = curAz;
      prevPose.el = curEl;
      prevPose.fov = camera.fov;
      prevPose.alt = curAltM;
      prevPose.eyeLat = eyeLat;
      prevPose.eyeLon = eyeLon;

      // 시간 슬라이더 조작도 성능 기록(카메라가 안 움직여도) — 시간 바꿀 때 버벅임 추적(2026-12-01).
      if (isSlidingRef.current) markCameraEvent('timeSlide');
      recordCameraFrame({
        cameraMoved: camMoved,
        isInteracting: isInteractingFrame,
        dtMs,
        jsGapMs,
        cpuTotalMs,
        updateSceneMs,
        updateSub: frameUpdateSub,
        poseMs,
        bakeMs,
        terrainMrtMs,
        terrainMrtRendered,
        volSyncMs,
        volRenderMs,
        composerMs,
        glFlushMs,
        labelsMs,
        az: curAz,
        el: curEl,
        fov: camera.fov,
        altM: curAltM,
        resScale: volRef.current ? volRef.current.resolutionScale() : 1,
      });

      if (remoteViewRef.current) remoteFramesRef.current++;
      prevFrameEndPerfRef.current = frameEndPerf;
      lastRenderTsRef.current = frameEndPerf;
      lastRenderedSceneTimeMsRef.current = targetTimeMsRef.current;

      if (framesToRenderRef.current > 0) framesToRenderRef.current--;
      if (!isSceneReadyRef.current || framesToRenderRef.current > 0 || isTrackingMoving) {
        animFrameRef.current = requestAnimationFrame(animate);
      } else {
        isLoopRunningRef.current = false;
      }
    };

    animateRef.current = animate;
    isLoopRunningRef.current = true;
    // onContextCreate 의 3D 메시/합성기 조립 직후 한 프레임 양보해 첫 렌더·볼륨 생성과 스톨이 한 턴에 겹치지 않게 합니다.
    animFrameRef.current = requestAnimationFrame(() => animate());
    // 렌더러가 생긴 **뒤에** DEM 을 받게 합니다. 요청 이펙트는 location 에만 걸려 있어서,
    // 마운트 때 렌더러가 아직 없으면 위치가 바뀔 때까지 지형을 안 받았습니다.
    setDemRetryTick(t => t + 1);
  }, []);


  return { syncDemAndSeaUniforms, updateScene, rebuildCloudsForDate, onContextCreate };
}
export type C4 = C3 & ReturnType<typeof useSky3D3>;
