/**
 * skyScene3DUpdSky.tsx — SkyScene3D updateScene 의 한 덩어리: 한 프레임 장면 갱신의 뒷부분 — 해 · 달 · 별 · 은하 · 천체 경로, 구름 다시 짓기와 걸린 시간 기록.
 *
 * skyScene3DContext.tsx 의 updateScene 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 앞 단계의 이름은 인자 `k` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다(렌더 루프 변수 let 은 `gst` 상자 속성). GL 그림 시험: tools/audit/golden-sky-gl.js.
 */
import { updateSun, sunDisplayScale } from '../../engine/scene/SunMesh';
import { sunVisibility, aerosolOpticsFromObs, displayPeakAt } from '../../utils/weather/sunVisibility';
import { updateMoonPosition } from '../../engine/scene/MoonMesh';
import { updateStarField, computeEquToHorizon, buildPlanetPoints } from '../../engine/scene/StarField';
import { updateMilkyWay } from '../../engine/scene/MilkyWayBand';
import { updateCelestialPaths, setCelestialPathsNow, setCelestialPathsNearFade, NEAR_FADE_INNER_HOURS } from '../../engine/scene/CelestialPathMesh';
import { getApparentAltitude } from '../../utils/weather/sunsetPhysics';
import { effectiveMagLimit } from '../../utils/astronomy/moonlight';
import { useCelestialStore } from '../../store/useCelestialStore';
import type { UK2 } from './skyScene3DUpdBase';

export function updStage2(k: UK2) {
  const { sunRef, sunAltRef, fovRef, observerWeather, eyeHeightRef, simRef, volRef, volDrewRef, currentLayers, lastCloudOpticsRef, sunAzRef, atmosphere, targetDate, sunDiscRadiusDegRef, moonRef, lat, lng, equToHorizonRef, skySettingsRef, cachedPlanetPointsRef, cachedPlanetPointsMsRef, getLightEst, cachedMoonMagMsRef, cachedMoonBaseMagRef, cachedMoonMagLimitRef, mAltDegG, moonIllum, starBoostOverrideRef, exposureScaleRef, starFieldRef, pixelRatioRef, shutterSRef, milkyWayRef, celestialPathsRef, lastCelestialPathsMsRef, hidePathsForExposureRef } = k;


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
      const cloudOcc = currentLayers.clouds
        ? (volDrewRef.current
            ? (volRef.current?.surfaceSunTransmittance?.()?.direct ?? 1)
            : (lastCloudOpticsRef.current ? lastCloudOpticsRef.current.sunTransmittance : 1))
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

  return { equToHorizon, settings, targetTimeMs, lightEstForStars, baseMagLimit, liveStarBoost, exposureMagBonus, liveMagLimit };
}
export type UK3 = UK2 & ReturnType<typeof updStage2>;

export function updStage3(k: UK3) {
  const { weatherRef, lastCloudWeatherRef, sunAltRef, lastCloudSunAltRef, targetDate, lastCloudSceneMsRef, nowMs, lastCloudRebuildMsRef, sampled, isSlidingRef, cloudRebuildTimerRef, scrubSettleTimerRef, rebuildCloudsForDate, volDrewRef, lastUpdateSubRef, tAfterSolarAtm, tUpdStart, tAfterUniforms } = k;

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
    if (volDrewRef.current) {
      // 볼륨 하늘이 활성화된 상태에서는 숨겨진 레거시 2D 구름(576방위 fBm + 4096 그림자 맵)을 재빌드하지 않습니다.
      if (cloudRebuildTimerRef.current) {
        clearTimeout(cloudRebuildTimerRef.current);
        cloudRebuildTimerRef.current = null;
      }
      if (scrubSettleTimerRef.current) {
        clearTimeout(scrubSettleTimerRef.current);
        scrubSettleTimerRef.current = null;
      }
    } else if (weatherChanged || sceneDeltaMin > sceneThresholdMin || altDelta > 1.0 || wallDeltaSec > 30) {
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

      if (isScrubbing && !sampled) {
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

  return { tAfterStarsPaths, weatherChanged, altDelta, sceneDeltaMin, wallDeltaSec, sceneThresholdMin, tAfterClouds };
}
export type UK4 = UK3 & ReturnType<typeof updStage3>;
