/**
 * skyScene3DContext.tsx — SkyScene3D 의 한 덩어리: GL 문맥 만들기(onContextCreate) — 장면 · 렌더 루프.
 *
 * SkyScene3D.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js --real3d (GL 그리기 경로는 못 봄 — tsc 와 글자 그대로 옮김이 보증).
 */


import { useCallback } from 'react';

import { ExpoWebGLRenderingContext } from 'expo-gl';



import SunCalc from 'suncalc';
import { getMoonPositionPrecise } from '../../utils/astronomy/moonPosition';
import { sunPosition } from '../../utils/astronomy/solarPosition';
import { dayOfYearOf, computeSkyAtmosphereMeans, computeMoonGroundLighting } from '../../engine/scene/SkyScene3DHelpers';
import { updateTerrainBands, updateGroundColors, seaHorizonDipDeg } from '../../engine/scene/TerrainRing';
import { updateSun, sunDisplayScale } from '../../engine/scene/SunMesh';
import { sunVisibility, aerosolOpticsFromObs, displayPeakAt } from '../../utils/weather/sunVisibility';
import { markCameraEvent } from '../../utils/perf/cameraPerfTrace';

import { updateMoonPosition } from '../../engine/scene/MoonMesh';


import { buildCloudShadowTexture, CLOUD_SHADOW_HALF_M } from '../../utils/weather/cloudShadowMap';
import { updateStarField, computeEquToHorizon, buildPlanetPoints } from '../../engine/scene/StarField';
import { updateMilkyWay } from '../../engine/scene/MilkyWayBand';



import { syncDemAndSeaUniformsImpl } from './skySurfaceUniforms';
import { updateCelestialPaths, setCelestialPathsNow, setCelestialPathsNearFade, NEAR_FADE_INNER_HOURS } from '../../engine/scene/CelestialPathMesh';
import { sampleTimeline, type SampledSky } from '../../utils/weather/skyTimeline';
import { representativeTauForObserver } from '../../utils/weather/cloudPresets';
import { WeatherFan, buildSkyColumns, solveColumnOptics, resolveLayerWinds, elevationGrid, layerMeanCover, PLACEHOLDER_WIND_SPEED_KMH, PLACEHOLDER_WIND_BEARING_DEG, type ColumnOptics } from '../../utils/weather/skyColumn';
import { makeAtmosphereParams, skyRadiance, beamAtAltitude, angularSeparationDeg } from '../../utils/weather/atmosphere';
import { getApparentAltitude } from '../../utils/weather/sunsetPhysics';
import { effectiveMagLimit } from '../../utils/astronomy/moonlight';
import { useCelestialStore } from '../../store/useCelestialStore';
import type { C3 } from './skyScene3DSync';
import type { GK0 } from './skyScene3DGlShared';
import { glStage0 } from './skyScene3DGlSetup';
import { glStage1 } from './skyScene3DGlFrame';
import { glStage2 } from './skyScene3DGlVolPrep';
import { glStage3 } from './skyScene3DGlVolStep';
import { glStage4 } from './skyScene3DGlRender';
import { glStage5 } from './skyScene3DGlLoop';

export function useSky3D3(c: C3) {
  const { cachedSkyMeanRGBRef, cachedHorizonRGBRef, sunAltRef, sunAzRef, volRef, locationRef, simRef, demPatchRef, demMaskPatchRef, weatherRef, metarRef, terrainFieldRef, buildingFieldRef, seaPlaneRef, skySettingsRef, cityExpCompRef, lastCityPatchRef, bldCenterRef, farLightLoadingRef, farLightLocKeyRef, farLightAbortRef, farLightTilesRef, farLightCachedDataRef, farLightApplyAtRef, rendererRef, eyeHeightRef, getCachedCityField, applyCityLights, fullLightMap, applyFarBuildingLights, applyEye, layerWindsNow, requestRender, renderedTimeMsRef, predictionRef, layersRef, timelineRef, cachedAtmosphereRef, observerWeather, cachedAtmosphereMsRef, lastSkyMeanSunAltRef, lastSkyMeanSunAzRef, lastSkyMeanAtmosRef, moonGroundCacheRef, groundRef, waterTexRef, terrainBandsRef, sunRef, fovRef, lastCloudOpticsRef, sunDiscRadiusDegRef, moonRef, equToHorizonRef, cachedPlanetPointsRef, cachedPlanetPointsMsRef, getLightEst, cachedMoonMagMsRef, cachedMoonBaseMagRef, cachedMoonMagLimitRef, starBoostOverrideRef, exposureScaleRef, starFieldRef, pixelRatioRef, shutterSRef, milkyWayRef, celestialPathsRef, lastCelestialPathsMsRef, hidePathsForExposureRef, lastCloudWeatherRef, lastCloudSunAltRef, lastCloudSceneMsRef, lastCloudRebuildMsRef, isSlidingRef, cloudRebuildTimerRef, scrubSettleTimerRef, volDrewRef, lastUpdateSubRef, location, cloudShadowKeyRef, cloudShadowTexRef, opticsForLayer } = c;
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
    const k0: GK0 = { ...c, updateScene, gl };
    const k1 = { ...k0, ...(glStage0(k0)) };
    const k2 = { ...k1, ...(glStage1(k1)) };
    const k3 = { ...k2, ...(glStage2(k2)) };
    const k4 = { ...k3, ...(glStage3(k3)) };
    const k5 = { ...k4, ...(glStage4(k4)) };
    glStage5(k5);
  }, []);


  return { syncDemAndSeaUniforms, updateScene, rebuildCloudsForDate, onContextCreate };
}
export type C4 = C3 & ReturnType<typeof useSky3D3>;
