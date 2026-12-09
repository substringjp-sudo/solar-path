/**
 * SunCameraPlan.tsx — SunCamera 의 한 덩어리: 해 지는 때 · 시뮬 미리보기 효과 · 천체 요약 · 분석.
 *
 * SunCamera.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sun-camera.js.
 */
import { useEffect, useRef, useCallback, useMemo } from 'react';
import { InteractionManager, Platform, Vibration } from 'react-native';

import { resolveLayerWinds } from '../../utils/weather/skyColumn';
import { getSunPosition } from '../../utils/astronomy/celestial';
import { getPrimarySky } from '../SkyScene3D/primarySky';
import { sunDayPath, nextSunEvent } from '../../utils/photo/cameraOverlay';
import { getAstroCapabilitiesAsync, getRearLensesAsync } from '../../../modules/astro-camera';
import { analyzeAstroWindow, type AstroWindowAnalysis } from '../../utils/astronomy/astroForecast';
import { buildSkyTimeline } from '../../utils/weather/skyTimeline';
import { computeAstroSimExposureParams, evaluateDirectionGuide, planAstroShotSummary } from '../../utils/photo/astroCameraUi';
import type { C5 } from './SunCameraVision';

export function useSunPlan(c: C5) {
  const { visible, viewMode, displayAz, displayEl, simVFovDeg, displayRoll, centerOffsetYFrac, setRearLenses, setAndroidMaxZoomRatio, setSelectedLensId, selectedLensId, setAstroCaps, cameraTab, camWeatherData, cameraSimState, latitude, longitude, currentTime, language, setAstroTimeline, astroSettings, astroCaps, astroResult, previewUri, camInterpolated, astroTimeline, optics, lockedTarget, isCapturing, astroNightPhase, onTargetHystRef, setGuideState, cameraFacing, deviceAzimuthRef, devicePitchRef, vibrationGuideOn, setLockedTarget, effectiveAz, effectivePitch, frozenView, setFrozenView, camDateStr, goldenTimeInfo } = c;
  useEffect(() => {
    if (!visible || viewMode === 'camera') {
      getPrimarySky()?.clearCameraLensOverride?.();
      return;
    }
    getPrimarySky()?.setCameraView?.(displayAz, displayEl, simVFovDeg, {
      rollDeg: displayRoll,
      centerOffsetYFrac,
    });
    return () => {
      getPrimarySky()?.clearCameraLensOverride?.();
    };
  }, [visible, viewMode, displayAz, displayEl, simVFovDeg, displayRoll, centerOffsetYFrac]);

  // 기기 후면 렌즈 목록 · 줌 배율 범위 인식 (Android Camera2 / iOS CameraView)
  useEffect(() => {
    if (!visible || Platform.OS !== 'android') return;
    let cancelled = false;
    getRearLensesAsync().then(list => {
      if (cancelled) return;
      setRearLenses(list);
      const wide = list.find(l => l.focal35mm >= 18 && l.focal35mm <= 34) ?? list[0];
      if (wide?.maxZoomRatio && wide.maxZoomRatio > 1) {
        setAndroidMaxZoomRatio(wide.maxZoomRatio);
      }
      setSelectedLensId(prev => {
        if (prev && list.some(l => l.cameraId === prev)) return prev;
        return wide?.cameraId ?? null;
      });
    });
    return () => { cancelled = true; };
  }, [visible]);

  // Android Camera2 정적 성능(raw · 노출/ISO · maxZoomRatio · 초점거리) 조회
  useEffect(() => {
    if (!visible || Platform.OS !== 'android') return;
    let cancelled = false;
    getAstroCapabilitiesAsync('back', selectedLensId ?? undefined).then(caps => {
      if (cancelled) return;
      setAstroCaps(caps);
      if (caps.maxZoomRatio && caps.maxZoomRatio > 1 && (!selectedLensId || !selectedLensId.includes('#phys:'))) {
        setAndroidMaxZoomRatio(prev => Math.max(prev, caps.maxZoomRatio ?? 1));
      }
    });
    return () => { cancelled = true; };
  }, [visible, selectedLensId]);

  // 천체 모드 30분 앞당김 구름 타임라인(3분 간격 11프레임) 계산 — 모드 전환 직후 인터랙션이 끝난 뒤 비동기로 실행
  useEffect(() => {
    if (!visible || cameraTab !== 'astro' || !camWeatherData || camWeatherData.length === 0) return;
    let cancelled = false;
    const obsElev = Number(cameraSimState.terrain?.observerElevation) || 0;
    const task = InteractionManager.runAfterInteractions(() => {
      if (cancelled) return;
      buildSkyTimeline({
        latitude,
        longitude,
        date: currentTime,
        observerElevM: obsElev,
        stepMinutes: 3,
        windowStartMs: currentTime.getTime(),
        windowDurationMin: 30,
        pathData: camWeatherData,
        isCancelled: () => cancelled,
        language,
      }).then(tl => {
        if (!cancelled) setAstroTimeline(tl);
      }).catch(() => {});
    });
    return () => { cancelled = true; task.cancel(); };
  }, [visible, cameraTab, camWeatherData, currentTime, latitude, longitude, cameraSimState.terrain?.observerElevation, language]);

  const astroShotSummary = useMemo(
    () => planAstroShotSummary({
      settings: astroSettings,
      caps: astroCaps,
      latitudeDeg: latitude,
      azDeg: displayAz,
      elDeg: displayEl,
    }),
    [astroSettings, astroCaps, latitude, displayAz, displayEl],
  );

  const astroSimParams = useMemo(
    () => computeAstroSimExposureParams(astroSettings.durationSec, astroShotSummary.clampedIso),
    [astroSettings.durationSec, astroShotSummary.clampedIso],
  );
  const astroSimParamsRef = useRef(astroSimParams);
  astroSimParamsRef.current = astroSimParams;
  const astroResultRef = useRef(astroResult);
  astroResultRef.current = astroResult;
  const previewUriRef = useRef(previewUri);
  previewUriRef.current = previewUri;

  const astroAnalysis: AstroWindowAnalysis | null = useMemo(() => {
    if (cameraTab !== 'astro') return null;
    const obsData = camInterpolated[0];
    return analyzeAstroWindow({
      timeline: astroTimeline,
      view: {
        azDeg: displayAz,
        elDeg: displayEl,
        hfovDeg: optics.hFovDeg,
        vfovDeg: optics.vFovDeg,
      },
      startMs: currentTime.getTime(),
      exposureSec: astroSettings.durationSec,
      lookaheadMin: 30,
      layerWinds: resolveLayerWinds(obsData).winds,
    });
  }, [cameraTab, astroTimeline, camInterpolated, displayAz, displayEl, optics.hFovDeg, optics.vFovDeg, currentTime, astroSettings.durationSec]);

  // 목표 방향 진동·화면 가이드 루프 (안 맞으면 진동, 정렬 ≤2.5° 진입 시 진동 완전 정지)
  useEffect(() => {
    const active =
      visible &&
      viewMode === 'camera' &&
      !!lockedTarget &&
      !isCapturing &&
      astroNightPhase === null &&
      astroResult === null &&
      previewUri === null;

    if (!active || !lockedTarget) {
      Vibration.cancel();
      onTargetHystRef.current = false;
      if (!lockedTarget) setGuideState(null);
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const step = () => {
      if (cancelled) return;
      const curAz =
        cameraFacing === 'front'
          ? (deviceAzimuthRef.current + 180) % 360
          : (deviceAzimuthRef.current + 360) % 360;
      const curEl = cameraFacing === 'front' ? -devicePitchRef.current : devicePitchRef.current;
      const g = evaluateDirectionGuide({
        currentAzDeg: curAz,
        currentElDeg: curEl,
        target: lockedTarget,
        wasOnTarget: onTargetHystRef.current,
      });
      onTargetHystRef.current = g.onTarget;
      setGuideState(g);

      if (!vibrationGuideOn || g.onTarget || g.pulseMs <= 0) {
        Vibration.cancel();
        timer = setTimeout(step, 180);
      } else {
        Vibration.vibrate(g.pulseMs);
        timer = setTimeout(step, g.intervalMs);
      }
    };
    step();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      Vibration.cancel();
    };
  }, [
    visible,
    viewMode,
    lockedTarget,
    vibrationGuideOn,
    isCapturing,
    astroNightPhase,
    astroResult,
    previewUri,
    cameraFacing,
  ]);

  const handleToggleFreeze = useCallback(() => {
    if (viewMode === 'camera') {
      if (lockedTarget) {
        Vibration.cancel();
        setLockedTarget(null);
      } else {
        setLockedTarget({ azDeg: effectiveAz, elDeg: effectivePitch });
      }
      return;
    }
    if (frozenView) {
      setFrozenView(null);
      return;
    }
    setFrozenView({ azDeg: effectiveAz, elDeg: effectivePitch, rollDeg: 0 });
    setLockedTarget(null);
  }, [viewMode, lockedTarget, frozenView, effectiveAz, effectivePitch]);

  const sunDayPathPts = useMemo(
    () => sunDayPath(currentTime, latitude, longitude),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 하루에 한 번
    [camDateStr, latitude, longitude],
  );
  /** 지평선에 표시할 출몰 — 골든 타임이면 그 출몰(지났어도), 아니면 다음 출몰. */
  const markerEvent = useMemo(() => {
    const ev = goldenTimeInfo.isActive && goldenTimeInfo.type && goldenTimeInfo.eventTime
      ? { type: goldenTimeInfo.type, at: goldenTimeInfo.eventTime }
      : nextSunEvent(currentTime, latitude, longitude);
    return ev ? { ...ev, az: getSunPosition(ev.at, latitude, longitude).azimuth } : null;
  }, [goldenTimeInfo.isActive, goldenTimeInfo.type, goldenTimeInfo.eventTime, currentTime, latitude, longitude]);


  return { astroShotSummary, astroSimParams, astroSimParamsRef, astroResultRef, previewUriRef, astroAnalysis, handleToggleFreeze, sunDayPathPts, markerEvent };
}
export type C6 = C5 & ReturnType<typeof useSunPlan>;
