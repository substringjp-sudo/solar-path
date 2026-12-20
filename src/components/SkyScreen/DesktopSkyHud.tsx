/**
 * DesktopSkyHud.tsx — 데스크탑 웹 통합 하늘 HUD(절충안: 하단 통합 바 + 접이식 2탭 우측 인스펙터).
 *
 * - 데스크탑에서는 시뮬레이션/샌드박스 모드를 분리하지 않고 모든 기능(건물 피킹, 줌, 눈높이, 노출, 레이어, 광학, 토이박스, 장면)을 통합 제공합니다.
 * - 우측 인스펙터는 기본 접힘 상태로 3D 뷰포트를 넓게 유지하며, 'I'(시점·레이어) 또는 'O'(광학·효과) 키나 하단 버튼으로 열고 닫습니다.
 * - 키보드 단축키: [ / ] 시간 이동, , / . 날짜 이동, Space 재생/정지, N 지금, I 인스펙터, O 광학, M 지도, Esc 닫기
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { toyboxLabel, type LayerState } from '../../engine';
import { hasActiveOpticalGear, summarizeGearForCell } from '../../utils/photo/algorithms/cameraGearBag';
import { DesktopBottomBar } from './DesktopBottomBar';
import { DesktopInspectorDrawer, type DesktopInspectorTab } from './DesktopInspectorDrawer';
import type { C9 } from './skyScreenSheet';

const DAY_MS = 86_400_000;
const PLAY_TICK_MS = 120;
const PLAY_STEP_MIN = 5;

export const DesktopSkyHud: React.FC<{ k: C9 }> = ({ k }) => {
  const {
    language, tz, currentTime, isTimeMachineEnabled, expertMode, setExpertMode,
    handleBarSlidingStart, handleBarPick, handleBarSlidingComplete, goNow,
    events, interpolatedWeather, teleX, setTeleX, eyeH, setEyeH, userChangedEyeRef,
    sandboxExposure, setSandboxExposure, spaceMode, sceneRef, layers, setSkyLayers,
    skySettings, setSkySettings, farStatus, loadFarBuildings, savedScenes, openScene,
    setSceneSheetOpen, onOpenDatePicker, setMapVisible, setDockInset, isActive,
    sandboxGearBag, setSandboxGearBag, setSandboxGearBagOpen, toyboxMode, setToyboxMode,
    sunAltitude, graphicsQuality,
  } = k;

  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<DesktopInspectorTab>('general');
  const [playing, setPlaying] = useState(false);

  const timeMsRef = useRef(currentTime.getTime());
  timeMsRef.current = currentTime.getTime();

  useEffect(() => {
    if (!expertMode) setExpertMode(true);
  }, [expertMode, setExpertMode]);

  useEffect(() => {
    setDockInset(112);
  }, [setDockInset]);

  const handleChangeEyeH = useCallback((next: number) => {
    userChangedEyeRef.current = true;
    setEyeH(next);
  }, [setEyeH, userChangedEyeRef]);

  const handleToggleLayer = useCallback((key: keyof LayerState) => {
    setSkyLayers((prev) => (key === 'paths' ? { ...prev, paths: !prev.paths, labels: !prev.paths } : { ...prev, [key]: !prev[key] }));
  }, [setSkyLayers]);

  const toggleTab = useCallback((tab: DesktopInspectorTab) => {
    setInspectorOpen((open) => {
      if (open && inspectorTab === tab) return false;
      setInspectorTab(tab);
      return true;
    });
  }, [inspectorTab]);

  const stepMinutes = useCallback((deltaMin: number) => {
    setPlaying(false);
    handleBarPick(new Date(timeMsRef.current + deltaMin * 60_000), { scrub: 'time' });
  }, [handleBarPick]);

  const stepDays = useCallback((deltaDays: number) => {
    setPlaying(false);
    handleBarSlidingStart('date');
    handleBarPick(new Date(timeMsRef.current + deltaDays * DAY_MS), { scrub: 'date' });
    handleBarSlidingComplete('date');
  }, [handleBarPick, handleBarSlidingComplete, handleBarSlidingStart]);

  useEffect(() => {
    if (!playing || !isActive) return undefined;
    const id = setInterval(() => {
      handleBarPick(new Date(timeMsRef.current + PLAY_STEP_MIN * 60_000), { scrub: 'time' });
    }, PLAY_TICK_MS);
    return () => clearInterval(id);
  }, [playing, isActive, handleBarPick]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !isActive) return undefined;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'i' || e.key === 'I') {
        e.preventDefault();
        toggleTab('general');
      } else if (e.key === 'o' || e.key === 'O') {
        e.preventDefault();
        toggleTab('optics');
      } else if (e.key === 'Escape' && inspectorOpen) {
        e.preventDefault();
        setInspectorOpen(false);
      } else if (e.key === ' ') {
        e.preventDefault();
        setPlaying((v) => !v);
      } else if (e.key === '[') {
        e.preventDefault();
        stepMinutes(e.shiftKey ? -60 : -15);
      } else if (e.key === ']') {
        e.preventDefault();
        stepMinutes(e.shiftKey ? 60 : 15);
      } else if (e.key === ',') {
        e.preventDefault();
        stepDays(-1);
      } else if (e.key === '.') {
        e.preventDefault();
        stepDays(1);
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        setPlaying(false);
        goNow();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        setMapVisible?.(true);
      }
    };

    const onTimeWheel = (e: Event) => {
      const detail = (e as CustomEvent<{ deltaMinutes?: number }>).detail;
      if (typeof detail?.deltaMinutes === 'number') stepMinutes(detail.deltaMinutes);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('forescape:time-scrub', onTimeWheel);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('forescape:time-scrub', onTimeWheel);
    };
  }, [isActive, inspectorOpen, toggleTab, stepMinutes, stepDays, goNow, setMapVisible]);

  const isLive = !isTimeMachineEnabled && Math.abs(currentTime.getTime() - Date.now()) <= 60_000;
  const opticsActive = hasActiveOpticalGear(sandboxGearBag) || toyboxMode !== null;
  const opticsSummary = useMemo(() => {
    const parts: string[] = [];
    const gearTxt = summarizeGearForCell(sandboxGearBag, language);
    if (gearTxt) parts.push(gearTxt);
    if (toyboxMode) parts.push(toyboxLabel(toyboxMode, language));
    return parts.join(' · ');
  }, [sandboxGearBag, toyboxMode, language]);

  return (
    <>
      <DesktopInspectorDrawer
        visible={inspectorOpen}
        activeTab={inspectorTab}
        onChangeTab={setInspectorTab}
        opticsActive={opticsActive}
        language={language}
        teleX={teleX}
        eyeH={eyeH}
        exposureEv={sandboxExposure}
        spaceMode={spaceMode}
        layers={layers}
        skySettings={skySettings}
        farStatus={farStatus}
        savedScenes={savedScenes}
        gearBag={sandboxGearBag}
        onChangeGearBag={setSandboxGearBag}
        toyboxMode={toyboxMode}
        onChangeToyboxMode={setToyboxMode}
        sunAltitude={sunAltitude}
        weatherObs={interpolatedWeather?.[0] ?? null}
        isLowSpec={graphicsQuality === 'low'}
        onOpenCameraBag={() => setSandboxGearBagOpen(true)}
        onClose={() => setInspectorOpen(false)}
        onChangeZoom={setTeleX}
        onChangeEyeH={handleChangeEyeH}
        onChangeExposure={setSandboxExposure}
        onEnterSpace={() => sceneRef.current?.enterSpace?.()}
        onLandToGround={() => sceneRef.current?.landToGround?.()}
        onToggleLayer={handleToggleLayer}
        onChangeSkySettings={setSkySettings}
        onLoadFarBuildings={loadFarBuildings}
        onOpenScene={(sc) => openScene(sc)}
        onOpenSceneSheet={() => setSceneSheetOpen(true)}
      />

      <DesktopBottomBar
        language={language}
        tz={tz}
        timeMs={currentTime.getTime()}
        live={isLive}
        playing={playing}
        sunriseMs={events?.sunrise ? events.sunrise.getTime() : null}
        sunsetMs={events?.sunset ? events.sunset.getTime() : null}
        teleX={teleX}
        eyeH={eyeH}
        exposureEv={sandboxExposure}
        inspectorOpen={inspectorOpen}
        opticsOpen={inspectorOpen && inspectorTab === 'optics'}
        opticsSummary={opticsSummary}
        weatherObs={interpolatedWeather?.[0] ?? null}
        onSlideStart={handleBarSlidingStart}
        onPickTime={(ms, kind) => { setPlaying(false); handleBarPick(new Date(ms), { scrub: kind }); }}
        onSlideEnd={handleBarSlidingComplete}
        onNow={() => { setPlaying(false); goNow(); }}
        onTogglePlay={() => setPlaying((v) => !v)}
        onOpenCalendar={onOpenDatePicker}
        onOpenScenes={() => setSceneSheetOpen(true)}
        onOpenOptics={() => toggleTab('optics')}
        onToggleInspector={() => toggleTab('general')}
        onChangeZoom={setTeleX}
        onChangeEyeH={handleChangeEyeH}
        onChangeExposure={setSandboxExposure}
      />
    </>
  );
};
