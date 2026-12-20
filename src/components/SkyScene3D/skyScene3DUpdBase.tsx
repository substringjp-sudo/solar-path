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
import { updateTerrainBands, updateGroundColors, seaHorizonDipDeg } from '../../engine';
import { aerosolOpticsFromObs } from '../../utils/weather/sunVisibility';
import { sampleTimeline, type SampledSky } from '../../utils/weather/skyTimeline';
import { makeAtmosphereParams, skyRadiance, beamAtAltitude, angularSeparationDeg } from '../../utils/weather/atmosphere';
import type { UK0, UKState } from './skyScene3DUpdShared';

export function updStage0(k: UK0) {
  const { evalDate, renderedTimeMsRef, predictionRef, volRef, layersRef, locationRef, timelineRef, sunAltRef, sunAzRef, cachedAtmosphereRef, observerWeather, cachedAtmosphereMsRef, eyeHeightRef, simRef, lastSkyMeanSunAltRef, lastSkyMeanSunAzRef, lastSkyMeanAtmosRef, cachedSkyMeanRGBRef, cachedHorizonRGBRef, moonGroundCacheRef } = k;
  const gst = {} as UKState;

    const tUpdStart = performance.now();
    const targetDate = evalDate || new Date(renderedTimeMsRef.current);
    const predOvercast = predictionRef.current?.factors?.overheadOvercast ?? 0;
    const volSun = volRef.current?.surfaceSunTransmittance?.();
    const cloudT = volSun ? Math.min(1 - predOvercast, volSun.cloudDirect ?? volSun.direct) : (1 - predOvercast);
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
  const { groundRef, sunAltRef, overcast, cachedSkyMeanRGBRef, atmosphere, waterTexRef, layerWindsNow, sunT, sunAzRef, mAltDegG, mAzDegG, moonIllum, moonIrr, syncDemAndSeaUniforms, targetDate, currentLayers, seaDipDeg, moonApparentAltRad, moonAzRad, moonBeamRadiance, terrainFieldRef, terrainBandsRef } = k;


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

    if (groundRef.current && groundRef.current.visible) {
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

  return { tAfterUniforms, demOn };
}
export type UK2 = UK1 & ReturnType<typeof updStage1>;
