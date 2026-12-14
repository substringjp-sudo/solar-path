/**
 * SunCameraLens.tsx — SunCamera 의 한 덩어리: 예약 촬영 · 장면 맞춤 · 렌즈 · 가방 요약 · HUD · 마무리 효과.
 *
 * SunCamera.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sun-camera.js.
 */
import React, { useEffect, useLayoutEffect, useState, useCallback, useMemo } from 'react';
import { Platform } from 'react-native';
import { predictSkyline, type Attitude } from '../../utils/photo/arVision';
import { loadTerrainSampler } from '../../utils/photo/arVisionNative';
import { resolveLayerWinds } from '../../utils/weather/skyColumn';
import { useCelestialStore } from '../../store/useCelestialStore';
import { color } from '../../theme/tokens';
import { sceneFit, sceneFitText } from '../../utils/scene/sceneFit';
import { CameraLensZoomSection } from './CameraLensZoomSection';
import { hasActiveOpticalGear, matchSkylineAnchor, summarizeGearForCell, type WindLayerInput } from '../../utils/photo/algorithms';
import { autoStartState } from '../../utils/scene/autoStart';
import { lensLine } from '../../utils/photo/lensInfo';
import type { C8 } from './SunCameraShoot';

export function useSunLens(c: C8) {
  const { visible, cameraScene, setAutoStartAt, autoNowMs, latitude, longitude, deviceAzimuth, devicePitch, language, optics, W, stageLayoutH, setSelectedLensId, rearLenses, setMagnification, gearBag, camInterpolated, timeShiftAnchor, horizonRef, viewMode, previewUri, displayAz, displayEl, displayRoll, isCapturing, astroNightPhase, autoTriggerCooldownRef, handleCaptureRef, lensOptions, activeLensId, currentMagnification, maxUiMag, setGearBagOpen, setTopInfoExpanded, setAlignMenuOpen, setCameraFacing, cameraPermGranted, astroResult, screenOff, timelapse, hasInterference, headingStatus, frozenView, cameraTab, topInfoExpanded, alignMenuOpen } = c;
  useEffect(() => { if (!visible || !cameraScene) setAutoStartAt(null); }, [visible, cameraScene]);
  const autoState = cameraScene ? autoStartState(cameraScene.timeMs, autoNowMs) : null;
  // 저장한 장면의 자리·고도·방향이 지금과 맞는지(허용 오차: 방향 < 자리 < 고도). 고도는 두 자리의 DEM 지면 + 눈높이 차.
  const [sceneAltDiffM, setSceneAltDiffM] = useState<number | null>(null);
  useEffect(() => {
    setSceneAltDiffM(null);
    if (!visible || !cameraScene) return;
    let cancelled = false;
    Promise.all([loadTerrainSampler(cameraScene.latitude, cameraScene.longitude), loadTerrainSampler(latitude, longitude)]).then(([a, b]) => {
      if (cancelled || !a || !b) return;
      const ga = a.elev(0, 0), gb = b.elev(0, 0);
      if (ga == null || gb == null) return;
      setSceneAltDiffM((gb + 1.6) - (ga + cameraScene.eyeHeightM));
    });
    return () => { cancelled = true; };
  }, [visible, cameraScene, latitude, longitude]);
  const sceneFitLine = cameraScene
    ? sceneFitText(sceneFit(cameraScene, { latitude, longitude }, sceneAltDiffM, { azDeg: deviceAzimuth, elDeg: devicePitch }), language)
    : null;
  const lensInfoText = useMemo(() => lensLine(optics.vFovDeg, W / Math.max(1, stageLayoutH)), [optics.vFovDeg, W, stageLayoutH]);
  const handleSelectLens = useCallback((id: string) => {
    setSelectedLensId(id);
    if (Platform.OS === 'android') {
      const target = rearLenses.find(l => l.cameraId === id);
      if (target?.zoomRatio != null) {
        setMagnification(target.zoomRatio >= 1.15 ? target.zoomRatio : 1.0);
      }
    }
  }, [rearLenses, setMagnification]);
  const gearActive = useMemo(() => hasActiveOpticalGear(gearBag), [gearBag]);
  const gearSummaryText = useMemo(() => summarizeGearForCell(gearBag, language), [gearBag, language]);

  const camWindLayers = useMemo<WindLayerInput[]>(() => {
    const obsData = camInterpolated[0];
    const w = resolveLayerWinds(obsData).winds;
    return [
      { altitudeM: (obsData?.layerAltLowKm ?? 1.5) * 1000, windFromDeg: w.low.bearingDeg, speedMs: w.low.speedKmh / 3.6, weight: Math.max(0.15, (obsData?.low ?? 30) / 100) },
      { altitudeM: (obsData?.layerAltMidKm ?? 5.5) * 1000, windFromDeg: w.mid.bearingDeg, speedMs: w.mid.speedKmh / 3.6, weight: Math.max(0.15, (obsData?.mid ?? 30) / 100) },
      { altitudeM: (obsData?.layerAltHighKm ?? 9.5) * 1000, windFromDeg: w.high.bearingDeg, speedMs: w.high.speedKmh / 3.6, weight: Math.max(0.15, (obsData?.high ?? 30) / 100) },
    ];
  }, [camInterpolated]);

  const liveAnchorMatch = useMemo(() => {
    if (
      gearBag.filmBack !== 'timeShift' ||
      !timeShiftAnchor ||
      !horizonRef.current ||
      viewMode === 'sim' ||
      !!previewUri
    ) {
      return null;
    }
    const cols = 64;
    const xs = Array.from({ length: cols }, (_, i) => ((i + 0.5) / cols) * optics.k.width);
    const liveAtt: Attitude = { yawDeg: displayAz, pitchDeg: displayEl, rollDeg: displayRoll };
    const ys = predictSkyline(horizonRef.current, liveAtt, optics.k, xs);
    const yNorm = new Float32Array(cols);
    for (let i = 0; i < cols; i++) {
      yNorm[i] = Number.isFinite(ys[i]) ? ys[i] / Math.max(1, optics.k.height) : Number.NaN;
    }
    return matchSkylineAnchor(timeShiftAnchor.anchor, yNorm, liveAtt);
  }, [gearBag.filmBack, timeShiftAnchor, viewMode, previewUri, optics.k, displayAz, displayEl, displayRoll]);

  useEffect(() => {
    if (
      gearBag.filmBack === 'timeShift' &&
      liveAnchorMatch?.shouldTrigger &&
      visible &&
      viewMode === 'camera' &&
      !isCapturing &&
      !previewUri &&
      astroNightPhase === null &&
      Date.now() - autoTriggerCooldownRef.current > 4000
    ) {
      autoTriggerCooldownRef.current = Date.now();
      handleCaptureRef.current();
    }
  }, [gearBag.filmBack, liveAnchorMatch?.shouldTrigger, visible, viewMode, isCapturing, previewUri, astroNightPhase]);

  const lensZoomSection = (
    <CameraLensZoomSection
      language={language}
      lenses={lensOptions}
      selectedLensId={activeLensId}
      onSelectLens={handleSelectLens}
      magnification={currentMagnification}
      maxMag={maxUiMag}
      onChangeMagnification={setMagnification}
      onOpenCameraBag={() => setGearBagOpen(true)}
      gearActive={gearActive}
      gearBadge={gearSummaryText || undefined}
    />
  );

  const toggleTopInfo = useCallback(() => setTopInfoExpanded(v => !v), []);
  const toggleAlignMenu = useCallback(() => setAlignMenuOpen(v => !v), []);
  const switchCameraFacing = useCallback(() => setCameraFacing(prev => (prev === 'back' ? 'front' : 'back')), []);

  const hudHidden = !visible || !cameraPermGranted || !!astroResult || astroNightPhase !== null || !!previewUri || !!(screenOff && timelapse.run?.running);
  const hudAz = Math.round(displayAz);
  const hudEl = Number(displayEl.toFixed(0)) || 0;
  const hudAlignDot = headingStatus?.manualLocked
    ? color.accent
    : (hasInterference ? color.danger : (headingStatus && !headingStatus.trueNorth ? color.warning : null));
  const hudFrozen = viewMode !== 'camera' && !!frozenView;
  const hudCanSwitch = viewMode !== 'sim';
  const hudIsAstro = cameraTab === 'astro';

  useLayoutEffect(() => {
    if (!visible) {
      useCelestialStore.getState().setCameraHud(null);
      return;
    }
    useCelestialStore.getState().setCameraHud({
      hidden: hudHidden,
      isAstro: hudIsAstro,
      azDeg: hudAz,
      elDeg: hudEl,
      frozenActive: hudFrozen,
      topInfoExpanded,
      alignMenuOpen,
      alignDotColor: hudAlignDot,
      canSwitchCamera: hudCanSwitch,
      onToggleTopInfo: toggleTopInfo,
      onToggleAlignMenu: toggleAlignMenu,
      onSwitchCamera: switchCameraFacing,
    });
  }, [visible, hudHidden, hudIsAstro, hudAz, hudEl, hudFrozen, topInfoExpanded, alignMenuOpen, hudAlignDot, hudCanSwitch, toggleTopInfo, toggleAlignMenu, switchCameraFacing]);

  useEffect(() => () => { useCelestialStore.getState().setCameraHud(null); }, []);


  return { autoState, sceneAltDiffM, setSceneAltDiffM, sceneFitLine, lensInfoText, handleSelectLens, gearActive, gearSummaryText, camWindLayers, liveAnchorMatch, lensZoomSection, toggleTopInfo, toggleAlignMenu, switchCameraFacing, hudHidden, hudAz, hudEl, hudAlignDot, hudFrozen, hudCanSwitch, hudIsAstro };
}
export type C9 = C8 & ReturnType<typeof useSunLens>;
