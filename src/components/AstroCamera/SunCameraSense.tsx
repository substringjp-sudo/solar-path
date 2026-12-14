/**
 * SunCameraSense.tsx — SunCamera 의 한 덩어리: 센서 · 기울기 · 장비 가방 · 비전 · 천체/타임랩스 상태 · 타임랩스 촬영 줄기.
 *
 * SunCamera.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sun-camera.js.
 */
import { useEffect, useRef, useState, useCallback } from 'react';
import { BackHandler, Alert, Vibration } from 'react-native';
import { createVisionCalibrator } from '../../utils/photo/arVision';
import * as MediaLibrary from 'expo-media-library';
import * as FileSystem from 'expo-file-system/legacy';
import { useCelestialStore } from '../../store/useCelestialStore';
import { L3 } from '../../utils/ui/i18n';
import { type SkyTimeline } from '../../utils/weather/skyTimeline';
import { type AstroCaptureProgress, type AstroCaptureRunResult } from '../../utils/photo/astroCapturePipeline';
import { createDefaultAstroSettings, type AstroSettingsState, type CameraTabMode, type DirectionGuideState, type DirectionTarget } from '../../utils/photo/astroCameraUi';
import { type AstroNightPhase } from './AstroCaptureNightOverlay';
import { useTimelapseRun } from '../../hooks/useTimelapseRun';
import { planTimelapse, shotPlan, type TimelapseKind, type TimelapsePlan } from '../../utils/photo/timelapsePlan';
import { FrameAccumulator } from '../../utils/photo/frameComposite';
import { useRunDevice } from '../../hooks/useRunDevice';
import { readSmallRgba } from '../../utils/photo/imageZones';
import { lumaFromRgba } from '../../utils/photo/runCurve';
import { tabForMode, type CaptureModeKey } from '../../utils/photo/captureMode';
import { createDefaultGearBag, type CameraGearBagState, type SkylineAnchor, type ZoneHistogramResult } from '../../utils/photo/algorithms';
import type { C2 } from './SunCameraBase';
import type { CameraViewMode } from './SunCameraShared';

export function useSunSense(c: C2) {
  const { visible, setMagnification, setExposure, cameraRef, mediaPermission, requestMediaPermission, language, setViewMode, setFrozenView, onClose } = c;
  const [gearBag, setGearBag] = useState<CameraGearBagState>(() => createDefaultGearBag());
  const gearBagRef = useRef(gearBag);
  gearBagRef.current = gearBag;
  const [gearBagOpen, setGearBagOpen] = useState(false);
  const [capturedZoneHist, setCapturedZoneHist] = useState<ZoneHistogramResult | null>(null);
  const [timeShiftAnchor, setTimeShiftAnchor] = useState<{ anchor: SkylineAnchor; uri: string } | null>(null);
  const timeShiftAnchorRef = useRef(timeShiftAnchor);
  timeShiftAnchorRef.current = timeShiftAnchor;
  const autoTriggerCooldownRef = useRef(0);
  const [visionStatus, setVisionStatus] = useState<string | null>(null);
  const [isVisionRunning, setIsVisionRunning] = useState(false);
  const visionCalibratorRef = useRef(createVisionCalibrator({ window: 5, agreeDeg: 1.5, maxSpeedDegS: 10, minConfidence: 0.5 }));
  useEffect(() => {
    if (!visible) visionCalibratorRef.current.reset();
  }, [visible]);
  /** 사진 EXIF 로 잰 이 폰 카메라의 가로 화각(세로로 든 사진 기준). 표시만 합니다. */
  const [isCapturing, setIsCapturing] = useState(false);
  const isCapturingRef = useRef(false);
  isCapturingRef.current = isCapturing;

  // 천체 모드 상태 · 야간 암적응 촬영 화면 · 천체 전용 결과
  const [cameraTab, setCameraTab] = useState<CameraTabMode>('sunset');
  // 새 화면 틀(실험, 설정의 "실험")이 켜져 있으면 셔터 아래에 모드 줄이 섭니다(docs/SANDBOX_MODE_PLAN.md 18 · 21절).
  const [astroSettings, setAstroSettings] = useState<AstroSettingsState>(() => createDefaultAstroSettings());
  const [astroNightPhase, setAstroNightPhase] = useState<AstroNightPhase | null>(null);
  const [astroCountdownSec, setAstroCountdownSec] = useState(0);
  const [astroProgress, setAstroProgress] = useState<AstroCaptureProgress | null>(null);
  const [astroMonochromeRed, setAstroMonochromeRed] = useState(true);
  const astroMonochromeRedRef = useRef(true);
  astroMonochromeRedRef.current = astroMonochromeRed;
  const [astroStopEarlyReq, setAstroStopEarlyReq] = useState(false);
  const astroAbortRef = useRef(false);
  const astroStopEarlyRef = useRef(false);
  const astroCountdownSkipRef = useRef(false);
  const [astroResult, setAstroResult] = useState<AstroCaptureRunResult | null>(null);
  const [astroResultIso, setAstroResultIso] = useState(1600);
  const [astroSaving, setAstroSaving] = useState(false);
  const [astroSaved, setAstroSaved] = useState(false);
  const [astroTimeline, setAstroTimeline] = useState<SkyTimeline | null>(null);
  const cameraTabRef = useRef(cameraTab);
  cameraTabRef.current = cameraTab;
  const astroSettingsRef = useRef(astroSettings);
  astroSettingsRef.current = astroSettings;
  const astroBusyRef = useRef(false);
  astroBusyRef.current = astroNightPhase !== null;
  const [lockedTarget, setLockedTarget] = useState<DirectionTarget | null>(null);
  // 샌드박스 "이 장면 찍기"로 넘어온 장면: 그 시각에 맞는 모드를 먼저 열고, 장면의 시선 방향으로 안내합니다(계획 12.3, 목업 4). 카메라를 닫으면 지웁니다.
  const cameraScene = useCelestialStore(s => s.cameraScene);
  const cameraHandoff = useCelestialStore(s => s.cameraHandoff);
  const [handoffTlPlan, setHandoffTlPlan] = useState<TimelapsePlan | null>(null);
  const [tlPlan, setTlPlan] = useState<TimelapsePlan>(() =>
    planTimelapse({ totalMin: 60, videoSec: 10, fps: 30, kind: 'plain', stackSize: 1 }),
  );
  const activeTlPlanRef = useRef<TimelapsePlan | null>(null);
  const [topInfoExpanded, setTopInfoExpanded] = useState(false);
  const [alignMenuOpen, setAlignMenuOpen] = useState(false);
  const arCalDoneRef = useRef(false);
  const dragPreViewModeRef = useRef<CameraViewMode | null>(null);
  const [timelapseMode, setTimelapseMode] = useState(false);
  const [camStage, setCamStage] = useState<'min' | 'mid' | 'full'>('min');
  // 월식 이벤트 모드: 켜짐 계산은 10 분 · 위경도 0.1° 단위로만 다시 하고, 남은 시간만 매초 갱신한다.
  const [eclipseOn, setEclipseOn] = useState(false);
  const [eclipseTick, setEclipseTick] = useState(() => Date.now());
  useEffect(() => {
    if (!visible || !cameraScene) return;
    setLockedTarget({ azDeg: cameraScene.azDeg, elDeg: cameraScene.elDeg });
    setMagnification(cameraScene.zoomX);
    if (!cameraHandoff) {
      const tab = tabForMode('normal');
      if (tab) setCameraTab(tab);
      setTimelapseMode(false);
      setEclipseOn(false);
    }
  }, [visible, cameraScene, cameraHandoff, setMagnification]);
  useEffect(() => {
    if (!visible || !cameraHandoff) return;
    setMagnification(cameraHandoff.zoomX);
    setExposure(cameraHandoff.exposure);
    if (cameraHandoff.astroSettings) setAstroSettings(cameraHandoff.astroSettings);
    if (cameraHandoff.gearBag) setGearBag(cameraHandoff.gearBag);
    if (cameraHandoff.timelapsePlan) {
      setHandoffTlPlan(cameraHandoff.timelapsePlan);
      setTlPlan(cameraHandoff.timelapsePlan);
      activeTlPlanRef.current = cameraHandoff.timelapsePlan;
    }
    setEclipseOn(false);
    if (cameraHandoff.mode === 'timelapse') {
      setTimelapseMode(true);
    } else if (cameraHandoff.mode === 'astro') {
      setTimelapseMode(false);
      setCameraTab('astro');
    } else {
      setTimelapseMode(false);
      setCameraTab('sunset');
    }
  }, [visible, cameraHandoff, setMagnification]);
  useEffect(() => () => {
    useCelestialStore.getState().setCameraScene(null);
    useCelestialStore.getState().setCameraHandoff(null);
  }, []);

  // ── 타임랩스(계획 8.3.1, 목업 9 · 12): 사진 묶음으로 앨범에 저장합니다(영상 만들기는 아직 없습니다) ──
  // 종류에 따라 장마다 `shotPlan` 이 정하는 대로: 일반은 그대로 저장, 밝게 합성은 묶음에 쌓았다가 묶음마다 저장, 궤적 누적은 겹치고 매번 누적 그림을 저장.
  const tlKindRef = useRef<{ kind: TimelapseKind; stackSize: number }>({ kind: 'plain', stackSize: 1 });
  const tlAccRef = useRef<FrameAccumulator | null>(null);
  const saveComposite = useCallback(async (): Promise<boolean> => {
    const acc = tlAccRef.current;
    const file = acc ? await acc.saveToFile() : null;
    if (!file) return false;
    try { await MediaLibrary.saveToLibraryAsync(file); return true; }
    finally { FileSystem.deleteAsync(file, { idempotent: true }).catch(() => {}); }
  }, []);
  // 촬영 중 카드의 "실제 밝기": 찍은 장마다 사진 평균 밝기(선형 0~1)를 재 둡니다(`runCurve`).
  const [tlLumas, setTlLumas] = useState<Array<number | null>>([]);
  const [screenOff, setScreenOff] = useState(false);
  const shootFrame = useCallback(async (index: number, isLast: boolean): Promise<boolean> => {
    if (!cameraRef.current) return false;
    const photo = await cameraRef.current.takePictureAsync({ quality: 0.6, shutterSound: false });
    {
      const rgba = await readSmallRgba(photo.uri).catch(() => null);
      const luma = rgba ? lumaFromRgba(rgba) : null;
      setTlLumas(prev => { const n = prev.slice(); n[index] = luma; return n; });
    }
    const { kind, stackSize } = tlKindRef.current;
    const p = shotPlan(kind, stackSize, index, isLast);
    let ok = true;
    if (p.saveRaw) await MediaLibrary.saveToLibraryAsync(photo.uri);
    if (p.accumulate) {
      if (!tlAccRef.current) tlAccRef.current = new FrameAccumulator(kind === 'trail' ? 'lighten' : 'average');
      ok = await tlAccRef.current.add(photo.uri);
      if (ok && p.flush) ok = await saveComposite();
      if (p.reset) tlAccRef.current.reset();
    }
    FileSystem.deleteAsync(photo.uri, { idempotent: true }).catch(() => {});
    return ok;
  }, [saveComposite]);
  // 마지막 장 없이 끝나면(마치기 · 연속 실패) 합치다 만 묶음을 마저 저장합니다(밝게 합성만, 누적은 매번 저장해 둠).
  const endTimelapse = useCallback(async () => {
    const acc = tlAccRef.current;
    if (acc && acc.count > 0 && tlKindRef.current.kind === 'stacked') await saveComposite().catch(() => false);
    tlAccRef.current = null;
  }, [saveComposite]);
  const timelapse = useTimelapseRun(shootFrame, endTimelapse);
  // 찍는 동안 화면이 꺼지지 않게 하고 배터리를 읽습니다. "화면 끄고 계속"이면 화면을 어둡게(검은 덮개).
  const runBattery = useRunDevice(!!timelapse.run?.running, screenOff);
  useEffect(() => { if (!timelapse.run?.running) setScreenOff(false); }, [timelapse.run?.running]);
  const startTimelapse = useCallback(async (plan: TimelapsePlan) => {
    const granted = mediaPermission?.granted || (await requestMediaPermission()).granted;
    if (!granted) {
      Alert.alert(L3(language, '사진 저장 권한이 필요해요', 'Photo permission needed', '写真の保存権限が必要です'));
      return;
    }
    setViewMode('camera');
    tlKindRef.current = { kind: plan.kind, stackSize: plan.stackSize };
    tlAccRef.current = null;
    setTlLumas([]);
    setScreenOff(false);
    timelapse.start(plan);
  }, [mediaPermission, requestMediaPermission, timelapse, language]);
  const pickMode = (key: CaptureModeKey) => {
    if (key === 'event') { setTimelapseMode(false); setEclipseOn(true); setCameraTab('astro'); return; }
    setEclipseOn(false);
    if (key === 'timelapse') { setTimelapseMode(true); return; }
    setTimelapseMode(false);
    const tab = tabForMode(key);
    if (tab) setCameraTab(tab);
  };
  const [vibrationGuideOn, setVibrationGuideOn] = useState(true);
  const [guideState, setGuideState] = useState<DirectionGuideState | null>(null);
  const onTargetHystRef = useRef(false);
  useEffect(() => {
    if (!visible) {
      astroAbortRef.current = true;
      setViewMode('camera');
      setFrozenView(null);
      arCalDoneRef.current = false;
      dragPreViewModeRef.current = null;
      setAlignMenuOpen(false);
    }
  }, [visible]);
  useEffect(() => () => { astroAbortRef.current = true; Vibration.cancel(); }, []);
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (astroNightPhase !== null) {
        astroAbortRef.current = true;
        return true;
      }
      Vibration.cancel();
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, astroNightPhase, onClose]);

  // 촬영 후 미리보기 상태

  return { gearBag, setGearBag, gearBagRef, gearBagOpen, setGearBagOpen, capturedZoneHist, setCapturedZoneHist, timeShiftAnchor, setTimeShiftAnchor, timeShiftAnchorRef, autoTriggerCooldownRef, visionStatus, setVisionStatus, isVisionRunning, setIsVisionRunning, visionCalibratorRef, isCapturing, setIsCapturing, isCapturingRef, cameraTab, setCameraTab, astroSettings, setAstroSettings, astroNightPhase, setAstroNightPhase, astroCountdownSec, setAstroCountdownSec, astroProgress, setAstroProgress, astroMonochromeRed, setAstroMonochromeRed, astroMonochromeRedRef, astroStopEarlyReq, setAstroStopEarlyReq, astroAbortRef, astroStopEarlyRef, astroCountdownSkipRef, astroResult, setAstroResult, astroResultIso, setAstroResultIso, astroSaving, setAstroSaving, astroSaved, setAstroSaved, astroTimeline, setAstroTimeline, cameraTabRef, astroSettingsRef, astroBusyRef, lockedTarget, setLockedTarget, cameraScene, cameraHandoff, handoffTlPlan, setHandoffTlPlan, tlPlan, setTlPlan, activeTlPlanRef, topInfoExpanded, setTopInfoExpanded, alignMenuOpen, setAlignMenuOpen, arCalDoneRef, dragPreViewModeRef, timelapseMode, setTimelapseMode, camStage, setCamStage, eclipseOn, setEclipseOn, eclipseTick, setEclipseTick, tlKindRef, tlAccRef, saveComposite, tlLumas, setTlLumas, screenOff, setScreenOff, shootFrame, endTimelapse, timelapse, runBattery, startTimelapse, pickMode, vibrationGuideOn, setVibrationGuideOn, guideState, setGuideState, onTargetHystRef };
}
export type C3 = C2 & ReturnType<typeof useSunSense>;
