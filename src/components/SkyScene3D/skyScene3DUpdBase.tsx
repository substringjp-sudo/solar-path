/**
 * skyScene3DUpdBase.tsx — SkyScene3D updateScene 의 한 덩어리: 한 프레임 장면 갱신의 앞부분 — 해 · 대기 · 달 계산, 땅 · 지형 · 균일값 맞추기.
 *
 * skyScene3DContext.tsx 의 updateScene 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 앞 단계의 이름은 인자 `k` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다(렌더 루프 변수 let 은 `gst` 상자 속성). GL 그림 시험: tools/audit/golden-sky-gl.js.
 */
import SunCalc from 'suncalc';
import { getMoonPositionPrecise } from '../../utils/astronomy/moonPosition';
import { sunPosition } from '../../utils/astronomy/solarPosition';
import { dayOfYearOf, computeSkyAtmosphereMeans, computeMoonGroundLighting } from '../../engine';
import { seaHorizonDipDeg } from '../../engine';
import { aerosolOpticsFromObs } from '../../utils/weather/sunVisibility';
import { sampleTimeline, type SampledSky } from '../../utils/weather/skyTimeline';
import { makeAtmosphereParams } from '../../utils/weather/atmosphere';
import type { UK0, UKState } from './skyScene3DUpdShared';

export function updStage0(k: UK0) {
  const { evalDate, renderedTimeMsRef, predictionRef, volRef, layersRef, locationRef, timelineRef, sunAltRef, sunAzRef, cachedAtmosphereRef, observerWeather, cachedAtmosphereMsRef, eyeHeightRef, simRef, lastSkyMeanSunAltRef, lastSkyMeanSunAzRef, lastSkyMeanAtmosRef, cachedSkyMeanRGBRef, cachedHorizonRGBRef, moonGroundCacheRef } = k;
  const gst = {} as UKState;

    const tUpdStart = performance.now();
    const targetDate = evalDate || new Date(renderedTimeMsRef.current);
    const predOvercast = predictionRef.current?.factors?.overheadOvercast ?? 0;
    const volSun = volRef.current?.surfaceSunTransmittance?.();
    const cloudT = volSun ? Math.min(1 - predOvercast, volSun.cloudDirect) : (1 - predOvercast);
    const sunT = volSun ? Math.min(1 - predOvercast, volSun.direct) : (1 - predOvercast);
    const overcast = Math.max(predOvercast, 1 - cloudT);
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

  return { tUpdStart, targetDate, predOvercast, volSun, sunT, overcast, currentLayers, lat, lng, tl, sampled, nowMs, atmosphere, sunMoved, obsElevForMoonM, seaDipDeg, moonPos, moonIllum, mAltDegG, mAzDegG, moonApparentAltRad, moonAzRad, moonLit, moonIrr, moonBeamRadiance, tAfterSolarAtm, gst };
}
export type UK1 = UK0 & ReturnType<typeof updStage0>;

export function updStage1(k: UK1) {
  const { overcast, atmosphere, moonIrr, syncDemAndSeaUniforms, targetDate, currentLayers, seaDipDeg, moonApparentAltRad, moonAzRad, moonBeamRadiance, terrainFieldRef } = k;

    // ── DEM 근거리 지형 · 해수면 물빛 · 야간 도시 조명 ─────────────────────────────
    syncDemAndSeaUniforms({
      targetDate, overcast, currentLayers, atmosphere, seaDipDeg,
      moonApparentAltRad, moonAzRad, moonIrr, moonBeamRadiance,
    });
    const tAfterUniforms = performance.now();
    const demOn = !!terrainFieldRef.current?.mesh.visible;

  return { tAfterUniforms, demOn };
}
export type UK2 = UK1 & ReturnType<typeof updStage1>;
