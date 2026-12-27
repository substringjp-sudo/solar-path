/**
 * skyScreenStudio.tsx — SkyScreen 의 한 덩어리: 샌드박스 촬영 미리보기 스튜디오(노출 · 장노출 · 타임랩스) · 장면 저장/열기 · 먼 건물 · 하루치 하늘.
 *
 * SkyScreen.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js.
 */
import { perfAction, perfBegin as appPerfBegin, perfEnd as appPerfEnd } from '../../utils/perf/appPerf';
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Dimensions, Platform } from 'react-native';
import { barometricAltitudeM } from '../../hooks/useBarometerAltitude';
import { useAppActive } from '../../hooks/useAppActive';
import { useCelestialStore } from '../../store/useCelestialStore';
import { getInterpolatedWeather } from '../../utils/weather/weather';
import { isTimelineUsable, type SkyTimeline } from '../../utils/weather/skyTimeline';
import { sunPosition } from '../../utils/astronomy/solarPosition';
import { type SaveResult } from './SceneSheet';
import { pendingTargetFromScene, type SavedScene } from '../../utils/scene/savedScenes';
import { rebuildPicked } from '../../utils/terrain/pickedTarget';
import { planAstroShotSummary, computeAstroSimExposureParams, createDefaultAstroSettings, type AstroSettingsState } from '../../utils/photo/astroCameraUi';
import { adviseExposure, type PhotoWbPreset } from '../../utils/photo/exposureAdvice';
import { groundVFovDeg, lensLine } from '../../utils/photo/lensInfo';
import { DEFAULT_STANDARD_LENS, effectiveApertureN, isStandardLensActive, manualExposureEv, standardLensBadge, type StandardLensState } from '../../utils/photo/standardLens';
import type { StandardLensControls } from './standardLensRows';
import { viewDepthOf } from './viewDepthOf';
import { previewTimeAt, videoClock, type TimelapsePlan } from '../../utils/photo/timelapsePlan';
import { analyzeAstroWindow, type AstroWindowAnalysis } from '../../utils/astronomy/astroForecast';
import { createDefaultGearBag, hasActiveOpticalGear, summarizeGearForCell, type CameraGearBagState, type GuidedSkylineResult, type WindLayerInput, type ZoneHistogramResult } from '../../utils/photo/algorithms';
import { applyOpticalGearToPhoto } from '../../utils/photo/photoPipeline';
import { hasViewfinderOpticsOverlay } from '../AstroCamera/ViewfinderOpticsOverlay';
import { intrinsicsFromHfov, type HorizonProfile as ArHorizonProfile } from '../../utils/photo/arVision';
import { resolveLayerWinds } from '../../utils/weather/skyColumn';
import type { ToyboxMode } from '../../engine';
import type { C4 } from './skyScreenScene';
import { ALIGN_VIEW_OFFSET_Y, SANDBOX_ASTRO_CAPS } from './skyScreenShared';
import { effectiveAodOf, totalCoverOf } from '../../utils/weather/derivedWeather';

export function useSkyStudioA(c: C4) {
  const { expertMode, ascended, skySettings, language, sceneRef, setCurrentTime, currentTime, latitude, sunAzimuth, isSliding, pathData, userChangedEyeRef, baroPressureHpa, terrainData, setEyeH, sunAltitude, sandboxShootMode } = c;
  const [sandboxExposure, setSandboxExposure] = useState<number>(0);
  const [sandboxIso, setSandboxIso] = useState<number | null>(null);
  const [sandboxShutterS, setSandboxShutterS] = useState<number | null>(null);
  // ISO · 셔터가 둘 다 자동(A)이면 카메라처럼 화면을 재서 노출을 맞춤(측광, EV 는 그 위 보정). 하나라도 손으로 정하면 고정 물리 노출(표 + 보정).
  //   표 노출은 해에서 벗어난 시선으로 맞춘 값이라 해 쪽 시선은 일출 직전에 하늘이 날아감(2026-12-02 측정).
  const sceneSkySettings = useMemo(
    () => (expertMode && !ascended
      ? { ...skySettings, sandboxManualExposure: true, sandboxAutoMeter: sandboxIso == null && sandboxShutterS == null }
      : skySettings),
    [expertMode, ascended, skySettings, sandboxIso, sandboxShutterS],
  );
  const [sandboxWb, setSandboxWb] = useState<PhotoWbPreset | null>(null);
  const [sandboxGearBag, setSandboxGearBag] = useState<CameraGearBagState>(() => createDefaultGearBag());
  const [sandboxGearBagOpen, setSandboxGearBagOpen] = useState<boolean>(false);
  const [toyboxMode, setToyboxMode] = useState<ToyboxMode>(null);
  const [sandboxZoneHist, setSandboxZoneHist] = useState<ZoneHistogramResult | null>(null);
  const [sandboxSkyline, setSandboxSkyline] = useState<GuidedSkylineResult | null>(null);
  const [sandboxLiveView, setSandboxLiveView] = useState<{ az: number; el: number; fov: number; roll: number }>({
    az: 180,
    el: 12,
    fov: 65,
    roll: 0,
  });
  const graphicsQuality = useCelestialStore(s => s.graphicsQuality);
  const effectiveSandboxGearBag = useMemo<CameraGearBagState>(
    () => (graphicsQuality === 'low' ? { ...sandboxGearBag, lensMount: 'standard', verticalShift: false } : sandboxGearBag),
    [graphicsQuality, sandboxGearBag],
  );
  // 표준 렌즈의 조리개 · 초점: "일반" 촬영에서만, 저화질 모드는 그리지 않으므로 자동으로 봅니다.
  const [sandboxStdLensRaw, setSandboxStdLens] = useState<StandardLensState>(DEFAULT_STANDARD_LENS);
  const sandboxStdLens = graphicsQuality !== 'low' && sandboxShootMode === 'photo' && effectiveSandboxGearBag.lensMount === 'standard' ? sandboxStdLensRaw : DEFAULT_STANDARD_LENS;
  const sandboxGearActive = useMemo(() => hasActiveOpticalGear(effectiveSandboxGearBag) || (Platform.OS !== 'web' && isStandardLensActive(sandboxStdLens)), [effectiveSandboxGearBag, sandboxStdLens]);
  const sandboxGearBadge = useMemo(() => [standardLensBadge(sandboxStdLens), summarizeGearForCell(effectiveSandboxGearBag, language)].filter(Boolean).join(' · '), [effectiveSandboxGearBag, sandboxStdLens, language]);
  const [sandboxAstroSettings, setSandboxAstroSettings] = useState<AstroSettingsState>(() => ({ ...createDefaultAstroSettings(), mode: 'trails' }));
  const [sandboxTlPlan, setSandboxTlPlan] = useState<TimelapsePlan | null>(null);
  const [collapseNonce, setCollapseNonce] = useState<number>(0);
  const [sandboxLongExpUri, setSandboxLongExpUri] = useState<string | null>(null);
  const [sandboxLongExpBusy, setSandboxLongExpBusy] = useState<boolean>(false);
  const [sandboxLongExpProgress, setSandboxLongExpProgress] = useState<{ step: number; total: number } | null>(null);
  const [sandboxTlPreviewing, setSandboxTlPreviewing] = useState<boolean>(false);
  const [sandboxTlClock, setSandboxTlClock] = useState<string>('0:00 / 0:00');
  const sbPreviewTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const sbPreviewOriginRef = useRef<Date | null>(null);

  const stopSandboxTlPreview = useCallback(() => {
    if (sbPreviewTimerRef.current) { clearInterval(sbPreviewTimerRef.current); sbPreviewTimerRef.current = null; }
    sceneRef.current?.endLiveAccum?.();
    if (sbPreviewOriginRef.current) { setCurrentTime(sbPreviewOriginRef.current); sbPreviewOriginRef.current = null; }
    setSandboxTlPreviewing(false);
  }, [setCurrentTime]);

  const startSandboxTlPreview = useCallback((plan: TimelapsePlan, startMs: number, endMs: number) => {
    if (sbPreviewTimerRef.current) clearInterval(sbPreviewTimerRef.current);
    if (!sbPreviewOriginRef.current) sbPreviewOriginRef.current = currentTime;
    setSandboxLongExpUri(null);
    const accumMode = plan.kind === 'trail';
    if (accumMode) {
      sceneRef.current?.beginLiveAccum?.({
        lighten: true,
        exposureGain: 1.25,
        shadowLift: 0.012,
        starBoost: 1.45,
      });
    } else {
      sceneRef.current?.endLiveAccum?.();
    }
    setSandboxTlPreviewing(true);
    setSandboxTlClock(videoClock(0, plan.targetVideoSec));
    const t0 = Date.now();
    sbPreviewTimerRef.current = setInterval(() => {
      const elapsed = (Date.now() - t0) / 1000;
      const tMs = previewTimeAt(startMs, endMs, plan.targetVideoSec, elapsed);
      setCurrentTime(new Date(tMs));
      if (accumMode) sceneRef.current?.stepLiveAccum?.(tMs);
      setSandboxTlClock(videoClock(elapsed, plan.targetVideoSec));
      if (elapsed >= plan.targetVideoSec) stopSandboxTlPreview();
    }, accumMode ? 120 : 100);
  }, [currentTime, setCurrentTime, stopSandboxTlPreview]);

  useEffect(() => () => {
    if (sbPreviewTimerRef.current) clearInterval(sbPreviewTimerRef.current);
    sceneRef.current?.endLiveAccum?.();
  }, []);
  useEffect(() => {
    if (!expertMode) {
      setSandboxLongExpUri(null);
      if (sandboxTlPreviewing) stopSandboxTlPreview();
    }
  }, [expertMode, sandboxTlPreviewing, stopSandboxTlPreview]);

  const sandboxAstroSummary = useMemo(() => {
    if (!expertMode) {
      return planAstroShotSummary({
        settings: sandboxAstroSettings,
        caps: SANDBOX_ASTRO_CAPS,
        latitudeDeg: latitude,
        azDeg: 180,
        elDeg: 30,
      });
    }
    const view = sceneRef.current?.getRenderState?.()?.view;
    return planAstroShotSummary({
      settings: sandboxAstroSettings,
      caps: SANDBOX_ASTRO_CAPS,
      latitudeDeg: latitude,
      azDeg: view?.az ?? Math.round(sunAzimuth),
      elDeg: view?.el ?? 30,
    });
  }, [expertMode, sandboxAstroSettings, latitude, sunAzimuth]);

  const longExpReqRef = useRef<number>(0);
  const longExpBusyRef = useRef<boolean>(false);
  const longExpAbortRef = useRef<AbortController | null>(null);

  // 시간 스크롤(isSliding) 중에는 5분 버킷 단위로만 46개 고리 전체 보간을 갱신해 매 터치 이벤트마다 배열 재생성 및 SkyScene3D weatherRef 변동을 막습니다.
  const weatherEvalMs = isSliding
    ? Math.floor(currentTime.getTime() / 300_000) * 300_000
    : currentTime.getTime();
  const interpolatedWeather = useMemo(
    () => (pathData.length ? getInterpolatedWeather(pathData, new Date(weatherEvalMs)) : []),
    [pathData, weatherEvalMs]
  );

  // 기압센서 기반 초기 눈높이(AGL): 사용자가 직접 바꾸기 전까지 해면기압(pressure_msl) 보정 고도 − 지형 고도로 기본값 산출
  const baroCalibDoneRef = useRef<'none' | 'raw' | 'msl'>('none');
  useEffect(() => {
    if (userChangedEyeRef.current || baroPressureHpa == null) return;
    const groundElevM = Number(terrainData?.observerElevation);
    if (!Number.isFinite(groundElevM)) return;
    const mslHpa = interpolatedWeather?.[0]?.pressureMsl;
    const hasMsl = mslHpa != null && Number.isFinite(mslHpa) && mslHpa > 850 && mslHpa < 1100;
    if (baroCalibDoneRef.current === 'msl') return;
    if (baroCalibDoneRef.current === 'raw' && !hasMsl) return;
    baroCalibDoneRef.current = hasMsl ? 'msl' : 'raw';
    const aglM = barometricAltitudeM(baroPressureHpa, hasMsl ? mslHpa : 1013.25) - groundElevM;
    setEyeH(aglM >= 3.0 ? Math.min(2000, Math.round(aglM * 10) / 10) : 1.6);
  }, [baroPressureHpa, terrainData?.observerElevation, interpolatedWeather]);

  const buildArHorizon = useCallback((): ArHorizonProfile | null => {
    const skyFn = sceneRef.current?.getSkyline?.();
    if (skyFn) {
      const stepDeg = 2;
      const bins = 360 / stepDeg;
      const elevDeg = new Float32Array(bins);
      for (let i = 0; i < bins; i++) {
        elevDeg[i] = skyFn(i * stepDeg) ?? 0;
      }
      return { stepDeg, elevDeg };
    }
    if (terrainData?.panoramicAngles?.length) {
      const src = terrainData.panoramicAngles;
      return { stepDeg: 360 / src.length, elevDeg: Float32Array.from(src) };
    }
    return null;
  }, [terrainData?.panoramicAngles]);

  const sandboxWindLayers = useMemo<WindLayerInput[]>(() => {
    const obs0 = interpolatedWeather[0];
    const w = resolveLayerWinds(obs0).winds;
    return [
      {
        altitudeM: (obs0?.layerAltLowKm ?? 1.5) * 1000,
        windFromDeg: w.low.bearingDeg,
        speedMs: w.low.speedKmh / 3.6,
        weight: Math.max(0.15, (obs0?.low ?? 30) / 100),
      },
      {
        altitudeM: (obs0?.layerAltMidKm ?? 5.5) * 1000,
        windFromDeg: w.mid.bearingDeg,
        speedMs: w.mid.speedKmh / 3.6,
        weight: Math.max(0.15, (obs0?.mid ?? 30) / 100),
      },
      {
        altitudeM: (obs0?.layerAltHighKm ?? 9.5) * 1000,
        windFromDeg: w.high.bearingDeg,
        speedMs: w.high.speedKmh / 3.6,
        weight: Math.max(0.15, (obs0?.high ?? 30) / 100),
      },
    ];
  }, [interpolatedWeather]);

  const sandboxOptics = useMemo(() => {
    const win = Dimensions.get('window');
    const sw = Math.max(1, win.width);
    const sh = Math.max(1, win.height);
    const vFovDeg = Math.max(1.5, Math.min(120, sandboxLiveView.fov || 65));
    const tanV = Math.tan((vFovDeg * Math.PI) / 360);
    const hFovDeg = (2 * Math.atan(tanV * (sw / sh)) * 180) / Math.PI;
    return {
      k: intrinsicsFromHfov(sw, sh, hFovDeg),
      hFovDeg,
      vFovDeg,
    };
  }, [sandboxLiveView.fov]);

  // 자동 노출은 지금 조리개에서의 값(조이면 셔터 · ISO 가 따라감). 손으로 정한 값의 밝기 차는 f/1.8 자동 노출을 기준으로 셉니다.
  const sandboxApertureN = sandboxShootMode === 'photo' ? effectiveApertureN(effectiveSandboxGearBag.lensMount, effectiveSandboxGearBag.apertureF, sandboxStdLens) : effectiveApertureN('standard', 0, DEFAULT_STANDARD_LENS);
  const sandboxExpoAdvice = useMemo(() => adviseExposure(Math.round(sunAltitude), { maxShutterS: 1, apertureN: sandboxApertureN }), [sunAltitude, sandboxApertureN]);
  const sandboxManualEv = useMemo(
    () => manualExposureEv(adviseExposure(Math.round(sunAltitude), { maxShutterS: 1 }), sandboxExpoAdvice, sandboxApertureN, sandboxIso, sandboxShutterS),
    [sunAltitude, sandboxExpoAdvice, sandboxApertureN, sandboxIso, sandboxShutterS],
  );
  const sandboxEffShutterS = sandboxShutterS ?? Math.min(1, sandboxExpoAdvice?.shutterS ?? (1 / 30));
  const wantPhotoLongExp = sandboxShootMode === 'photo' && sandboxShutterS != null && sandboxShutterS >= 4;


  return { sandboxStdLens, sandboxStdLensRaw, setSandboxStdLens, sandboxManualEv, sandboxExposure, setSandboxExposure, sandboxIso, setSandboxIso, sandboxShutterS, setSandboxShutterS, sceneSkySettings, sandboxWb, setSandboxWb, sandboxGearBag, setSandboxGearBag, sandboxGearBagOpen, setSandboxGearBagOpen, toyboxMode, setToyboxMode, sandboxZoneHist, setSandboxZoneHist, sandboxSkyline, setSandboxSkyline, sandboxLiveView, setSandboxLiveView, graphicsQuality, effectiveSandboxGearBag, sandboxGearActive, sandboxGearBadge, sandboxAstroSettings, setSandboxAstroSettings, sandboxTlPlan, setSandboxTlPlan, collapseNonce, setCollapseNonce, sandboxLongExpUri, setSandboxLongExpUri, sandboxLongExpBusy, setSandboxLongExpBusy, sandboxLongExpProgress, setSandboxLongExpProgress, sandboxTlPreviewing, setSandboxTlPreviewing, sandboxTlClock, setSandboxTlClock, sbPreviewTimerRef, sbPreviewOriginRef, stopSandboxTlPreview, startSandboxTlPreview, sandboxAstroSummary, longExpReqRef, longExpBusyRef, longExpAbortRef, weatherEvalMs, interpolatedWeather, baroCalibDoneRef, buildArHorizon, sandboxWindLayers, sandboxOptics, sandboxExpoAdvice, sandboxEffShutterS, wantPhotoLongExp };
}
export type C5 = C4 & ReturnType<typeof useSkyStudioA>;

export function useSkyStudioB(c: C5) {
  const { sandboxStdLens, sceneRef, sandboxShootMode, sandboxGearActive, sandboxTlPreviewing, wantPhotoLongExp, longExpAbortRef, longExpReqRef, longExpBusyRef, setSandboxLongExpBusy, sandboxAstroSettings, sandboxAstroSummary, setSandboxLongExpProgress, currentTimeRef, sandboxEffShutterS, interpolatedWeather, effectiveSandboxGearBag, buildArHorizon, terrainData, eyeH, sunAzimuth, sunAltitude, sandboxWindLayers, setSandboxZoneHist, setSandboxSkyline, setSandboxLongExpUri, expertMode, isCameraOverlayActive, ascended, isSliding, setSandboxLiveView, isTimeMachineEnabled, setTimeMachineEnabled, sandboxLongExpUri, currentTime, sandboxGearBagOpen } = c;
  const appActive = useAppActive();
  const runSandboxLongExp = useCallback(async () => {
    const sky = sceneRef.current;
    const st = sky?.getRenderState?.();
    if (!sky || !st) return;
    const wantAstro = sandboxShootMode === 'astro';
    const wantGear = sandboxGearActive && !sandboxTlPreviewing;
    if (!wantAstro && !wantGear && !wantPhotoLongExp) return;

    longExpAbortRef.current?.abort();
    const ctl = new AbortController();
    longExpAbortRef.current = ctl;
    longExpReqRef.current += 1;
    const reqId = longExpReqRef.current;
    const captureViewSig = `${Math.round(st.view.az)}_${Math.round(st.view.el)}_${Math.round(st.view.fov * 2)}`;
    const captureTimeMs = currentTimeRef.current.getTime();
    longExpBusyRef.current = true;
    setSandboxLongExpBusy(true);
    const pLx = appPerfBegin('기능:장노출 합성', { 모드: wantAstro ? 'astro' : wantPhotoLongExp ? 'photo' : 'gear' });
    try {
      let baseUri: string | null = null;
      if (wantAstro) {
        const simMode = sandboxAstroSettings.mode === 'tracked'
          ? (sandboxAstroSettings.keepFixedGround ? 'tracked_fixed_ground' : 'tracked')
          : 'trails';
        const sp = computeAstroSimExposureParams(sandboxAstroSettings.durationSec, sandboxAstroSummary.clampedIso);
        setSandboxLongExpProgress({ step: 0, total: sp.stepsForPreview });
        const res = await sky.renderLongExposure(
          { az: st.view.az, el: st.view.el, fov: st.view.fov, rollDeg: st.view.roll },
          {
            mode: simMode,
            startTimeMs: currentTimeRef.current.getTime(),
            durationSec: sandboxAstroSettings.durationSec,
            steps: sp.stepsForPreview,
            exposureGain: sp.exposureGain,
            starBoost: sp.starBoost,
            shadowLift: sp.shadowLift,
            settleFrames: 4,
            requireReady: false,
            waitMs: 5000,
            format: 'jpeg',
            compress: 0.85,
            signal: ctl.signal,
            onStepProgress: (step, total) => {
              if (reqId === longExpReqRef.current && !ctl.signal.aborted) {
                setSandboxLongExpProgress({ step, total });
              }
            },
          },
        );
        baseUri = res.uri;
      } else if (wantPhotoLongExp) {
        const photoSteps = Math.min(12, Math.max(4, Math.round(sandboxEffShutterS / 2)));
        setSandboxLongExpProgress({ step: 0, total: photoSteps });
        const res = await sky.renderLongExposure(
          { az: st.view.az, el: st.view.el, fov: st.view.fov, rollDeg: st.view.roll },
          {
            mode: 'trails',
            startTimeMs: currentTimeRef.current.getTime(),
            durationSec: sandboxEffShutterS,
            steps: photoSteps,
            exposureGain: 1,
            starBoost: 1.25,
            shadowLift: 0,
            settleFrames: 2,
            requireReady: false,
            waitMs: 3800,
            format: 'jpeg',
            compress: 0.85,
            signal: ctl.signal,
            onStepProgress: (step, total) => {
              if (reqId === longExpReqRef.current && !ctl.signal.aborted) {
                setSandboxLongExpProgress({ step, total });
              }
            },
          },
        );
        baseUri = res.uri;
      } else if (wantGear) {
        setSandboxLongExpProgress(null);
        baseUri = await sky.takeSnapshot({ format: 'jpeg', compress: 0.9 });
      }

      if (reqId !== longExpReqRef.current || ctl.signal.aborted || !baseUri) return;

      let finalUri = baseUri;
      let nextZoneHist: ZoneHistogramResult | null = null;
      let nextSkyline: GuidedSkylineResult | null = null;

      if (sandboxGearActive) {
        const win = Dimensions.get('window');
        const sw = Math.max(1, win.width);
        const sh = Math.max(1, win.height);
        const vFov = Math.max(1.5, Math.min(120, st.view.fov || 65));
        const hFov = (2 * Math.atan(Math.tan((vFov * Math.PI) / 360) * (sw / sh)) * 180) / Math.PI;
        const obs0 = interpolatedWeather[0];
        const optRes = await applyOpticalGearToPhoto(baseUri, {
          gear: effectiveSandboxGearBag,
          attitude: { yawDeg: st.view.az, pitchDeg: st.view.el, rollDeg: st.view.roll ?? 0 },
          intrinsics: intrinsicsFromHfov(sw, sh, hFov),
          horizon: buildArHorizon(),
          elev: null,
          eyeElevM: (Number(terrainData?.observerElevation) || 35) + eyeH,
          sunAzDeg: sunAzimuth,
          sunAltDeg: sunAltitude,
          aod: effectiveAodOf(obs0) ?? 0.25,
          humidityPct: typeof obs0?.humidity === 'number' ? obs0.humidity : 55,
          cloudCover01: (totalCoverOf(obs0) ?? 30) / 100,
          windLayers: sandboxWindLayers,
          standardLens: sandboxStdLens,
          viewDepthGrid: (gw, gh) => viewDepthOf(sky, gw, gh, sw / sh, eyeH),
        }).catch(() => null);
        if (optRes?.uri) {
          finalUri = optRes.uri;
          nextZoneHist = optRes.zoneHistogram;
          nextSkyline = optRes.skyline ?? null;
        }
      }

      if (reqId === longExpReqRef.current && !ctl.signal.aborted) {
        if (wantAstro) {
          astroSynthDoneKeyRef.current = JSON.stringify({
            sandboxAstroSettings,
            effectiveSandboxGearBag,
            sandboxViewSig: captureViewSig,
            t: captureTimeMs,
          });
        }
        setSandboxZoneHist(nextZoneHist);
        setSandboxSkyline(nextSkyline);
        setSandboxLongExpUri(finalUri);
      }
    } finally {
      appPerfEnd(pLx, { 취소: ctl.signal.aborted });
      if (reqId === longExpReqRef.current) {
        longExpBusyRef.current = false;
        setSandboxLongExpBusy(false);
        setSandboxLongExpProgress(null);
      }
    }
  }, [
    sandboxShootMode,
    sandboxGearActive,
    sandboxTlPreviewing,
    wantPhotoLongExp,
    sandboxEffShutterS,
    effectiveSandboxGearBag,
    sandboxStdLens,
    sandboxAstroSettings,
    sandboxAstroSummary.clampedIso,
    interpolatedWeather,
    terrainData?.observerElevation,
    eyeH,
    sunAzimuth,
    sunAltitude,
    sandboxWindLayers,
    buildArHorizon,
  ]);

  const isGestureBlocked = useCelestialStore(s => s.isGestureBlocked);
  const [sandboxViewSig, setSandboxViewSig] = useState<string>('');
  const needsSandboxLiveView = sandboxShootMode === 'astro' || sandboxGearActive || wantPhotoLongExp || hasViewfinderOpticsOverlay(effectiveSandboxGearBag);
  useEffect(() => {
    if (!appActive || !expertMode || isCameraOverlayActive || ascended || !needsSandboxLiveView) return undefined;
    const poll = () => {
      if (longExpBusyRef.current || isSliding || isGestureBlocked) return;
      const v = sceneRef.current?.getRenderState?.()?.view;
      if (!v) return;
      setSandboxLiveView(prev => (
        Math.abs(prev.az - v.az) < 0.3 &&
          Math.abs(prev.el - v.el) < 0.3 &&
          Math.abs(prev.fov - v.fov) < 0.2
          ? prev
          : { az: v.az, el: v.el, fov: v.fov, roll: v.roll ?? 0 }
      ));
      if (sandboxShootMode === 'astro' || sandboxGearActive || wantPhotoLongExp) {
        const sig = `${Math.round(v.az)}_${Math.round(v.el)}_${Math.round(v.fov * 2)}`;
        setSandboxViewSig(prev => (prev === sig ? prev : sig));
      }
    };
    // 모드 전환 애니메이션(260ms) 중 추가 전체 리렌더를 막기 위해 첫 폴링은 interval 주기에 실행
    const id = setInterval(poll, 400);
    return () => clearInterval(id);
  }, [appActive, expertMode, isCameraOverlayActive, ascended, needsSandboxLiveView, sandboxShootMode, sandboxGearActive, wantPhotoLongExp, isSliding, isGestureBlocked]);

  // 샌드박스 모드에서는 현재 시각 자동 흐름(초·분 시계 진행)이 발생하지 않도록 시각을 고정합니다.
  useEffect(() => {
    if (expertMode && !isTimeMachineEnabled) {
      setTimeMachineEnabled?.(true);
    }
  }, [expertMode, isTimeMachineEnabled, setTimeMachineEnabled]);

  // 천체 탭: 설정창이 열려 있으면 5초 후 자동 합성, 설정창을 내리면 즉시(200ms) 합성. 일반(광학) 탭: 180ms 후 합성.
  const [sandboxSheetOpen, setSandboxSheetOpen] = useState(false);
  const sandboxLongExpUriRef = useRef<string | null>(null);
  sandboxLongExpUriRef.current = sandboxLongExpUri;
  const astroSynthDoneKeyRef = useRef<string>('');
  const astroSynthKey = useMemo(
    () => (sandboxShootMode === 'astro'
      ? JSON.stringify({ sandboxAstroSettings, effectiveSandboxGearBag, sandboxViewSig, t: currentTime.getTime() })
      : ''),
    [sandboxShootMode, sandboxAstroSettings, effectiveSandboxGearBag, sandboxViewSig, currentTime],
  );
  useEffect(() => {
    const shouldSynthesize =
      appActive &&
      expertMode &&
      !isCameraOverlayActive &&
      !ascended &&
      !sandboxTlPreviewing &&
      (sandboxShootMode === 'astro' || sandboxGearActive || wantPhotoLongExp);

    if (
      shouldSynthesize &&
      sandboxShootMode === 'astro' &&
      !isSliding &&
      !isGestureBlocked &&
      !sandboxGearBagOpen &&
      sandboxLongExpUriRef.current &&
      astroSynthDoneKeyRef.current === astroSynthKey
    ) {
      return undefined;
    }

    longExpReqRef.current += 1;
    longExpBusyRef.current = false;
    longExpAbortRef.current?.abort();
    longExpAbortRef.current = null;
    sceneRef.current?.cancelLongExposure?.();

    if (!shouldSynthesize) {
      astroSynthDoneKeyRef.current = '';
      setSandboxLongExpUri(null);
      setSandboxZoneHist(null);
      setSandboxSkyline(null);
      setSandboxLongExpBusy(false);
      return undefined;
    }
    if (isSliding || isGestureBlocked || sandboxGearBagOpen) {
      astroSynthDoneKeyRef.current = '';
      setSandboxLongExpUri(null);
      setSandboxZoneHist(null);
      setSandboxSkyline(null);
      setSandboxLongExpBusy(false);
      return undefined;
    }
    astroSynthDoneKeyRef.current = '';
    setSandboxLongExpUri(null);
    setSandboxSkyline(null);
    const delayMs = sandboxShootMode === 'astro'
      ? (sandboxSheetOpen ? 5000 : 200)
      : (wantPhotoLongExp ? 300 : 180);
    const keySnapshot = astroSynthKey;
    const t = setTimeout(() => {
      if (sandboxShootMode === 'astro') astroSynthDoneKeyRef.current = keySnapshot;
      runSandboxLongExp();
    }, delayMs);
    return () => {
      clearTimeout(t);
      longExpAbortRef.current?.abort();
      sceneRef.current?.cancelLongExposure?.();
    };
  }, [appActive, expertMode, isCameraOverlayActive, ascended, sandboxTlPreviewing, sandboxShootMode, sandboxGearActive, wantPhotoLongExp, sandboxEffShutterS, effectiveSandboxGearBag, sandboxGearBagOpen, isSliding, isGestureBlocked, sandboxViewSig, currentTime, sandboxSheetOpen, astroSynthKey, runSandboxLongExp]);


  return { runSandboxLongExp, isGestureBlocked, sandboxViewSig, setSandboxViewSig, sandboxSheetOpen, setSandboxSheetOpen, sandboxLongExpUriRef, astroSynthDoneKeyRef, astroSynthKey };
}
export type C6 = C5 & ReturnType<typeof useSkyStudioB>;

export function useSkyStudioC(c: C6) {
  const { eyeH, sandboxStdLensRaw, setSandboxStdLens, setSandboxExposure, sandboxIso, setSandboxIso, sandboxShutterS, setSandboxShutterS, sandboxWb, setSandboxWb, sandboxExpoAdvice, graphicsQuality, teleX, latitude, longitude, sandboxShootMode, readScene, sandboxTlPreviewing, stopSandboxTlPreview, setSandboxLongExpUri, expertMode, sandboxExposure, sandboxAstroSettings, sandboxTlPlan, sandboxGearBag, onCameraPress, setSceneSheetOpen, stopScenePoll, pendingSceneTargetRef, alignedBodyRef, setPicked, userChangedEyeRef, setEyeH, setTeleX, setCurrentTime, setSpot, sceneRef, scenePollRef, alignedViewRef, setSkyLayers, setFarStatus, picked, currentTime, isSliding, sunAzimuth, currentDateStr } = c;
  const sandboxLensInfo = useMemo(() => {
    const win = Dimensions.get('window');
    return lensLine(groundVFovDeg(teleX), win.width / Math.max(1, win.height));
  }, [teleX]);

  /** 표준 렌즈 하위 설정(촬영 시트 · 빠른 트레이 · 데스크탑 광학 탭 공용). "일반" 촬영이 아니면 null — 그 줄을 보이지 않습니다. */
  const sandboxLensControls: StandardLensControls | null = sandboxShootMode !== 'photo' ? null : {
    lens: sandboxStdLensRaw,
    onChangeLens: (patch) => setSandboxStdLens(s => ({ ...s, ...patch })),
    onFocusCenter: () => {
      const win = Dimensions.get('window');
      const d = viewDepthOf(sceneRef.current, 1, 1, win.width / Math.max(1, win.height), eyeH)?.[0];
      setSandboxStdLens(s => ({ ...s, focusM: d != null && Number.isFinite(d) ? Math.round(d * 10) / 10 : null }));
    },
    aspect: Dimensions.get('window').width / Math.max(1, Dimensions.get('window').height),
    teleX, onChangeTeleX: setTeleX,
    exposure: sandboxExposure, onChangeExposure: setSandboxExposure,
    iso: sandboxIso, onChangeIso: setSandboxIso,
    shutterS: sandboxShutterS, onChangeShutter: setSandboxShutterS,
    wb: sandboxWb, onChangeWb: setSandboxWb,
    advice: sandboxExpoAdvice,
    blur: graphicsQuality === 'low' ? 'lowSpec' : Platform.OS === 'web' ? 'web' : 'on',
  };

  const sandboxSunAltAt = useCallback((ms: number) => {
    return sunPosition(new Date(ms), latitude, longitude).altitude * (180 / Math.PI);
  }, [latitude, longitude]);

  /** "이 장면 찍기 / 카메라로 이동": 지금 장면과 샌드박스 촬영 세팅을 그대로 카메라로 넘깁니다. */
  const shootScene = (overridePlan?: TimelapsePlan) => {
    perfAction(`기능:촬영(${sandboxShootMode})`);
    const sc = readScene('');
    if (!sc) return;
    if (sandboxTlPreviewing) stopSandboxTlPreview();
    setSandboxLongExpUri(null);
    const store = useCelestialStore.getState();
    store.setCameraScene(sc);
    store.setCameraHandoff(expertMode ? {
      mode: sandboxShootMode,
      zoomX: teleX,
      exposure: sandboxExposure,
      astroSettings: sandboxAstroSettings,
      timelapsePlan: overridePlan ?? sandboxTlPlan,
      gearBag: sandboxGearBag,
    } : null);
    onCameraPress?.();
  };
  const saveScene = (name: string): SaveResult => {
    const sc = readScene(name);
    if (!sc) return 'unavailable';
    const r = useCelestialStore.getState().addSavedScene(sc);
    return r.ok ? 'saved' : r.reason === 'full' ? 'full' : 'unavailable';
  };
  /**
   * 저장한 장면으로 샌드박스를 엽니다: 자리, 눈 높이, 줌, 시각을 맞추고 시선을 돌린 뒤, 고른 대상이 있었으면 새 자리의 지형이 오는 대로(최대 1 분)
   * 같은 대상을 새 눈 기준으로 다시 잡습니다(`targetFromLatLon` + `rebuildPicked`). 날씨는 새 자리와 시각으로 새로 받습니다("내 위치 아님" 표시는 거리로 저절로 켜집니다).
   */
  const openScene = (sc: SavedScene) => {
    setSceneSheetOpen(false);
    stopScenePoll();
    pendingSceneTargetRef.current = null;
    alignedBodyRef.current = null;
    setPicked(null);
    userChangedEyeRef.current = true;
    setEyeH(sc.eyeHeightM);
    setTeleX(sc.zoomX);
    setCurrentTime(new Date(sc.timeMs));
    setSpot({ latitude: sc.latitude, longitude: sc.longitude });
    sceneRef.current?.setCameraView?.(sc.azDeg, sc.elDeg);
    const p = pendingTargetFromScene(sc);
    if (!p) return;
    const aligned = sc.aligned;
    pendingSceneTargetRef.current = p;
    let tries = 0;
    scenePollRef.current = setInterval(() => {
      const w = pendingSceneTargetRef.current;
      if (!w) { stopScenePoll(); return; }
      const tp = sceneRef.current?.targetFromLatLon?.(w.latitude, w.longitude, w.elevM);
      if (!tp) {
        if (++tries > 120) { pendingSceneTargetRef.current = null; stopScenePoll(); }   // 1 분이 지나도 지형이 안 오면 대상은 포기합니다
        return;
      }
      pendingSceneTargetRef.current = null;
      stopScenePoll();
      const np = rebuildPicked(w.kind, w.building, tp);
      setPicked(np);
      // 해 · 달에 맞춰 저장한 장면이면 같은 맞춤을 다시 합니다(화각을 좁히고 시야 중심을 올려 대상과 천체가 패널 위에 보이게).
      if (aligned && np) {
        alignedBodyRef.current = aligned;
        alignedViewRef.current = true;
        sceneRef.current?.setCameraView?.(np.azDeg, np.elDeg, 14, { centerOffsetYFrac: ALIGN_VIEW_OFFSET_Y });
      }
    }, 500);
  };
  const loadFarBuildings = async () => {
    // 먼 건물을 보려는 것이니 건물 레이어가 꺼져 있으면 켭니다(기본은 꺼짐).
    setSkyLayers(prev => (prev.buildings ? prev : { ...prev, buildings: true }));
    setFarStatus({ state: 'loading', tilesDone: 0, tilesTotal: 0, bytes: 0 });
    try {
      const r = await sceneRef.current?.loadFarBuildings?.({ onProgress: p => setFarStatus({ state: 'loading', ...p }) });
      setFarStatus(r
        ? { state: 'done', tilesDone: r.fetched, tilesTotal: r.planned, bytes: r.bytes, buildings: r.buildings, truncated: r.truncated, failed: r.failed }
        : { state: 'off', tilesDone: 0, tilesTotal: 0, bytes: 0 });
    } catch {
      setFarStatus({ state: 'error', tilesDone: 0, tilesTotal: 0, bytes: 0 });
    }
  };
  useEffect(() => { setFarStatus(null); }, [latitude, longitude]);   // 자리가 바뀌면 먼 건물은 비워지므로 표시도 지웁니다
  useEffect(() => {
    if (!picked && alignedViewRef.current) {
      alignedViewRef.current = false;
      sceneRef.current?.clearCameraLensOverride?.();
    }
    if (!picked) alignedBodyRef.current = null;
  }, [picked]);
  const [timeline, setTimeline] = useState<SkyTimeline | null>(null);

  // 날짜나 장소가 바뀌면 계산해 둔 하늘은 더 이상 맞지 않습니다.
  const timelineValid = isTimelineUsable(timeline, latitude, longitude, currentTime);
  const lastAstroAnalysisRef = useRef<AstroWindowAnalysis | null>(null);
  const sandboxAstroAnalysis: AstroWindowAnalysis | null = useMemo(() => {
    if (!expertMode) return null;
    const isTlAstro = sandboxShootMode === 'timelapse' && (sandboxTlPlan?.kind ?? 'plain') !== 'plain';
    if (sandboxShootMode !== 'astro' && !isTlAstro) return null;
    if (isSliding) return lastAstroAnalysisRef.current;
    const view = sceneRef.current?.getRenderState?.()?.view;
    const win = Dimensions.get('window');
    const vFov = view?.fov ?? Math.max(10, Math.min(85, 65 / Math.max(1, teleX)));
    const hFov = vFov * (win.width / Math.max(1, win.height));
    const durSec = sandboxShootMode === 'astro'
      ? sandboxAstroSettings.durationSec
      : (sandboxTlPlan?.totalMin ?? 60) * 60;
    const next = analyzeAstroWindow({
      timeline: timelineValid ? timeline : null,
      view: {
        azDeg: view?.az ?? sunAzimuth,
        elDeg: view?.el ?? 30,
        hfovDeg: hFov,
        vfovDeg: vFov,
      },
      startMs: currentTime.getTime(),
      exposureSec: durSec,
      lookaheadMin: Math.max(30, Math.round(durSec / 60)),
    });
    lastAstroAnalysisRef.current = next;
    return next;
  }, [expertMode, isSliding, sandboxShootMode, sandboxTlPlan, sandboxAstroSettings.durationSec, timelineValid, timeline, teleX, sunAzimuth, currentTime]);
  // 촬영하기(카메라)도 같은 하루치 하늘을 쓰도록 스토어에 내놓습니다(저장하지 않는 칸).
  const setSkyTimeline = useCelestialStore(s => s.setSkyTimeline);
  useEffect(() => { setSkyTimeline(timelineValid ? timeline : null); }, [timelineValid, timeline, setSkyTimeline]);
  useEffect(() => {
    if (timeline && !isTimelineUsable(timeline, latitude, longitude, currentTime)) {
      setTimeline(null);
    }
  }, [timeline, latitude, longitude, currentDateStr]);


  return { sandboxLensControls, sandboxLensInfo, sandboxSunAltAt, shootScene, saveScene, openScene, loadFarBuildings, timeline, setTimeline, timelineValid, lastAstroAnalysisRef, sandboxAstroAnalysis, setSkyTimeline };
}
export type C7 = C6 & ReturnType<typeof useSkyStudioC>;
