/**
 * skyScreenScene.tsx — SkyScreen 의 한 덩어리: 장면 · 해달 걸기 · 이동(저장한 장면 · 시선 겨누기).
 *
 * SkyScreen.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js.
 */
import { perfAction } from '../../utils/perf/appPerf';
import { useState, useEffect, useRef } from 'react';
import { useCelestialStore } from '../../store/useCelestialStore';
import { perfLog, watchJsStall } from '../../utils/perf/perfTrace';
import { distanceM } from '../../utils/terrain/geoMove';
import type { PickedTarget } from '../../utils/terrain/demPick';
import { targetPointOf } from '../../utils/terrain/pickedTarget';
import type { MoveMode } from '../../utils/navigation/joystickMotion';
import { type FarStatus } from './SandboxPanel';
import { makeScene, nextSceneId, pendingTargetFromScene, targetFromPicked, type SavedScene } from '../../utils/scene/savedScenes';
import { eyeForMode } from '../../utils/navigation/flightAssist';
import { useGlide } from '../../hooks/useGlide';
import { useSunCameraSensors } from '../../hooks/useSunCameraSensors';
import type { C3 } from './skyScreenTime';

export function useSkyScene(c: C3) {
  const { latitude, longitude, sceneRef, moveMode, eyeH, userChangedEyeRef, setEyeH, setMoveMode, isCacheHydrated, picked, setPicked, setPickedDetailOpen, ascended, teleX, currentTime, tz, language, homeCoords, expertMode, setTimeMachineEnabled } = c;
  const [isDevPanelOpen, setDevPanelOpen] = useState(false);
  const alignedViewRef = useRef(false);
  /** 해 · 달 걸기로 맞춰 둔 천체(장면 저장이 기억합니다). 고른 대상이 지워지면 함께 지웁니다. */
  const alignedBodyRef = useRef<'sun' | 'moon' | null>(null);
  // 먼 건물(샌드박스): 보는 방향만 받습니다 — 도심 z14 타일은 한 장이 0.2~0.8 MB 라 사방을 받으면 수십 MB 입니다.
  const [farStatus, setFarStatus] = useState<FarStatus | null>(null);
  /** 저장된 위치를 (lat, lon) 으로 바꿉니다(샌드박스 이동의 확정 · 내 위치로 · 저장한 장면 열기). */
  const setSpot = (p: { latitude: number; longitude: number }) => {
    perfLog('Location', 'setSpot(move)', 0, `${p.latitude.toFixed(3)},${p.longitude.toFixed(3)}`);
    watchJsStall('LocationMove', 5000);
    useCelestialStore.getState().setLocation({
      coords: { latitude: p.latitude, longitude: p.longitude, altitude: 0, accuracy: 0, altitudeAccuracy: 0, heading: 0, speed: 0 },
      timestamp: Date.now(),
    });
  };
  // ── 여기로 가기(12.5 6번) · 비행 모드 눈 높이 ───────────────────────────────
  // 고른 점까지 눈을 부드럽게 옮기고(저장된 위치는 그대로) 도착하면 한 번 저장합니다. 조이스틱을 쥐거나 위치가 바깥에서 바뀌면 접습니다.
  const glide = useGlide({
    getOrigin: () => {
      const c = useCelestialStore.getState().location?.coords ?? { latitude, longitude };
      return { latitude: c.latitude, longitude: c.longitude };
    },
    setEye: (p) => sceneRef.current?.setEyeLocation?.(p.latitude, p.longitude),
    clearEye: () => sceneRef.current?.clearEyeLocation?.(),
    commit: (p) => {
      setPicked(null);
      setSpot(p);
    },
  });
  /** 선택한 지형·건물로 부드럽게 이동. 건물일 때 현재 눈 높이가 건물 높이보다 낮으면 옥상 +6m 위로 자동 상향 */
  const goToTarget = (target: PickedTarget) => {
    const pt = targetPointOf(target);
    if (!pt) return;
    if (target.kind === 'building' && target.building && Number.isFinite(target.building.heightM)) {
      const minSafeEyeH = Math.ceil(Math.max(0, target.building.heightM) + 6);
      if (!Number.isFinite(eyeH) || eyeH < minSafeEyeH) {
        userChangedEyeRef.current = true;
        setEyeH(minSafeEyeH);
      }
    }
    setPickedDetailOpen(false);
    glide.start({ latitude: pt.latitude, longitude: pt.longitude });
  };
  const flyStashRef = useRef<number | null>(null);
  const changeMoveMode = (m: MoveMode) => {
    perfAction(`카메라:이동방식 ${moveMode}→${m}`);
    const r = eyeForMode(moveMode, m, eyeH, flyStashRef.current);
    flyStashRef.current = r.stash;
    if (r.eyeH !== eyeH) { userChangedEyeRef.current = true; setEyeH(r.eyeH); }
    setMoveMode(m);
  };
  // ── 장면 저장(docs/SANDBOX_MODE_PLAN.md 12.3) ───────────────────────────────
  // 자리 · 눈 높이 · 보는 방향 · 줌 · 시각 · 고른 대상을 이 기기에만 저장하고(날씨는 저장하지 않고 열 때 새로 받습니다) 저장한 장면 시트에서 엽니다.
  const savedScenes = useCelestialStore(s => s.savedScenes);
  const sampleScenesSeeded = useCelestialStore(s => s.sampleScenesSeeded);
  const seenHints = useCelestialStore(s => s.seenHints);
  const markHintSeen = useCelestialStore(s => s.markHintSeen);
  const restoreSampleScenes = useCelestialStore(s => s.restoreSampleScenes);
  useEffect(() => {
    if (isCacheHydrated && !sampleScenesSeeded && savedScenes.length === 0) {
      restoreSampleScenes();
    }
  }, [isCacheHydrated, sampleScenesSeeded, savedScenes.length, restoreSampleScenes]);
  useEffect(() => {
    if (picked) {
      if (!seenHints?.sandboxPick) markHintSeen('sandboxPick');
    }
  }, [picked, seenHints?.sandboxPick, markHintSeen]);
  useEffect(() => {
    if (ascended && !seenHints?.spaceZoom) {
      markHintSeen('spaceZoom');
    }
  }, [ascended, seenHints?.spaceZoom, markHintSeen]);
  const [sceneSheetOpen, setSceneSheetOpen] = useState(false);
  const pendingSceneTargetRef = useRef<ReturnType<typeof pendingTargetFromScene>>(null);
  const scenePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopScenePoll = () => { if (scenePollRef.current) { clearInterval(scenePollRef.current); scenePollRef.current = null; } };
  useEffect(() => stopScenePoll, []);
  /** 지금 장면을 읽습니다. 장면이 아직 안 올라와 시선을 못 읽으면 null. 눈이 움직이는 중이면 눈의 자리를 씁니다. */
  const readScene = (name: string): SavedScene | null => {
    const view = sceneRef.current?.getRenderState?.()?.view;
    if (!view) return null;
    const spot = sceneRef.current?.getEyeState?.().eye ?? { latitude, longitude };
    const now = Date.now();
    return makeScene(
      { latitude: spot.latitude, longitude: spot.longitude, eyeHeightM: eyeH, azDeg: view.az, elDeg: view.el, zoomX: teleX, timeMs: currentTime.getTime(), target: targetFromPicked(picked), aligned: alignedBodyRef.current },
      { name, nowMs: now, id: nextSceneId(now), tzHours: tz, lang: language },
    );
  };
  /**
   * 왼쪽 아래 버튼: "지금 · 이 자리 · 폰이 향한 방향" 장면으로 맞춥니다.
   * 센서(자이로+나침반 융합)를 잠깐(약 2 초) 켜서 수렴시킨 뒤 방위·앙각을 읽고, 시각은 지금, 자리는 내 위치로 돌립니다.
   */
  const [aimSensing, setAimSensing] = useState(false);
  const aimSensors = useSunCameraSensors({ visible: aimSensing, language });
  const aimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (aimTimerRef.current) clearTimeout(aimTimerRef.current); }, []);
  const aimHere = () => {
    if (aimSensing) return;
    setAimSensing(true);
    if (homeCoords && distanceM(homeCoords, { latitude, longitude }) > 20) {
      sceneRef.current?.setEyeLocation?.(homeCoords.latitude, homeCoords.longitude);
      setSpot(homeCoords);
    }
    if (expertMode) useCelestialStore.getState().pinTime(new Date());
    else setTimeMachineEnabled?.(false);
    aimTimerRef.current = setTimeout(() => {
      const az = aimSensors.deviceAzimuthRef.current;
      const el = Math.max(-89, Math.min(89, aimSensors.devicePitchRef.current));
      if (Number.isFinite(az) && Number.isFinite(el)) sceneRef.current?.setCameraView?.(az, el);
      setAimSensing(false);
    }, 2000);
  };
  // ── 샌드박스 촬영 미리보기 스튜디오 (사진 노출 · 천체 장노출 · 타임랩스 미리보기 → 카메라 전달) ──

  return { isDevPanelOpen, setDevPanelOpen, alignedViewRef, alignedBodyRef, farStatus, setFarStatus, setSpot, glide, goToTarget, flyStashRef, changeMoveMode, savedScenes, sampleScenesSeeded, seenHints, markHintSeen, restoreSampleScenes, sceneSheetOpen, setSceneSheetOpen, pendingSceneTargetRef, scenePollRef, stopScenePoll, readScene, aimSensing, setAimSensing, aimSensors, aimTimerRef, aimHere };
}
export type C4 = C3 & ReturnType<typeof useSkyScene>;
