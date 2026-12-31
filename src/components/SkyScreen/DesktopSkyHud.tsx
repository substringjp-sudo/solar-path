/**
 * DesktopSkyHud.tsx — 데스크탑 웹 통합 하늘 HUD(절충안: 하단 통합 바 + 접이식 2탭 우측 인스펙터).
 *
 * - 데스크탑에서는 시뮬레이션/샌드박스 모드를 분리하지 않고 모든 기능(건물 피킹, 줌, 눈높이, 노출, 레이어, 광학, 토이박스, 장면)을 통합 제공합니다.
 * - 우측 인스펙터는 기본 접힘 상태로 3D 뷰포트를 넓게 유지하며, 'I'(시점·레이어) 또는 'O'(광학·효과) 키나 하단 버튼으로 열고 닫습니다.
 * - 키보드 단축키: [ / ] 시간 이동, , / . 날짜 이동, Space 재생/정지, N 지금, I 인스펙터, O 광학, M 지도, Esc 닫기
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { toyboxLabel, type LayerState } from '../../engine';
import { mono as monoFont } from '../../theme/tokens';
import { DesktopBottomBar } from './DesktopBottomBar';
import { DesktopInspectorDrawer, type DesktopInspectorTab } from './DesktopInspectorDrawer';
import { formatShutterShort } from './DesktopInspectorShootTab';
import { SANDBOX_ASTRO_CAPS } from './skyScreenShared';
import { useCelestialStore } from '../../store/useCelestialStore';
import { L3 } from '../../utils/ui/i18n';
import type { C9 } from './skyScreenSheet';

const DAY_MS = 86_400_000;
const PLAY_TICK_MS = 120;
const PLAY_STEP_MIN = 5;

const WASD_MIN_SPEED_MPS = 2;
const WASD_MAX_SPEED_MPS = 10;
const WASD_MIN_ALT_M = 0.5;
const WASD_MAX_ALT_M = 200;

function desktopWasdSpeedMps(eyeH: number, shift: boolean): number {
  const h = Number.isFinite(eyeH) ? eyeH : WASD_MIN_ALT_M;
  const t = Math.max(0, Math.min(1, (h - WASD_MIN_ALT_M) / (WASD_MAX_ALT_M - WASD_MIN_ALT_M)));
  const base = WASD_MIN_SPEED_MPS + t * (WASD_MAX_SPEED_MPS - WASD_MIN_SPEED_MPS);
  return Math.min(WASD_MAX_SPEED_MPS, shift ? base * 1.5 : base);
}

function wasdDirOf(e: KeyboardEvent): 'w' | 'a' | 's' | 'd' | null {
  if (e.code === 'KeyW') return 'w';
  if (e.code === 'KeyA') return 'a';
  if (e.code === 'KeyS') return 's';
  if (e.code === 'KeyD') return 'd';
  const k = e.key.toLowerCase();
  return k === 'w' || k === 'a' || k === 's' || k === 'd' ? k : null;
}

function useDesktopWasdMove(
  enabled: boolean,
  driver: C9['shutterMoveDriver'],
  eyeH: number,
): void {
  const driverRef = useRef(driver);
  driverRef.current = driver;
  const eyeHRef = useRef(eyeH);
  eyeHRef.current = eyeH;
  const syncStickRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    syncStickRef.current?.();
  }, [eyeH]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !enabled) return undefined;
    const held = { w: false, a: false, s: false, d: false, shift: false };

    const syncStick = () => {
      const north = (held.w ? 1 : 0) - (held.s ? 1 : 0);
      const east = (held.d ? 1 : 0) - (held.a ? 1 : 0);
      if (north === 0 && east === 0) {
        driverRef.current.onStick({ active: false, east: 0, north: 0, mag: 0 });
        return;
      }
      const len = Math.hypot(east, north);
      const speed = desktopWasdSpeedMps(eyeHRef.current, held.shift);
      driverRef.current.onStick({ active: true, east: east / len, north: north / len, mag: 1 }, speed);
    };
    syncStickRef.current = syncStick;

    const releaseAll = () => {
      if (!held.w && !held.a && !held.s && !held.d) return;
      held.w = false; held.a = false; held.s = false; held.d = false; held.shift = false;
      driverRef.current.onStick({ active: false, east: 0, north: 0, mag: 0 });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (e.key === 'Shift' && !held.shift) {
        held.shift = true;
        if (held.w || held.a || held.s || held.d) syncStick();
        return;
      }
      const dir = wasdDirOf(e);
      if (!dir) return;
      e.preventDefault();
      held.shift = e.shiftKey;
      if (!held[dir]) { held[dir] = true; syncStick(); }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        held.shift = false;
        if (held.w || held.a || held.s || held.d) syncStick();
        return;
      }
      const dir = wasdDirOf(e);
      if (!dir || !held[dir]) return;
      held[dir] = false;
      held.shift = e.shiftKey;
      syncStick();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseAll);
    return () => {
      syncStickRef.current = null;
      releaseAll();
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseAll);
    };
  }, [enabled]);
}

const DesktopMovePill: React.FC<{ speed: number }> = ({ speed }) => (
  <View pointerEvents="none" style={hudStyles.movePillWrap}>
    <View style={hudStyles.movePill}>
      <Text style={hudStyles.moveKeys}>WASD</Text>
      <Text style={hudStyles.moveSpeed}>{`${speed.toFixed(1)} m/s`}</Text>
    </View>
  </View>
);

export const DesktopSkyHud: React.FC<{ k: C9 }> = ({ k }) => {
  const {
    language, tz, currentTime, isTimeMachineEnabled, expertMode, setExpertMode,
    handleBarSlidingStart, handleBarPick, handleBarSlidingComplete, goNow,
    events, interpolatedWeather, teleX, setTeleX, eyeH, setEyeH, userChangedEyeRef,
    sandboxExposure, setSandboxExposure, spaceMode, sceneRef, layers, setSkyLayers,
    skySettings, setSkySettings, farStatus, loadFarBuildings, savedScenes, openScene,
    setSceneSheetOpen, onOpenDatePicker, setMapVisible, setDockInset, isActive,
    sandboxLensControls, sandboxGearActive, sandboxGearBadge, sandboxGearBag, setSandboxGearBag, setSandboxGearBagOpen, toyboxMode, setToyboxMode,
    sunAltitude, graphicsQuality, shutterMoveDriver,
    sandboxShootMode, setSandboxShootMode, setSandboxLongExpUri,
    sandboxIso, setSandboxIso, sandboxShutterS, setSandboxShutterS, sandboxWb, setSandboxWb,
    sandboxExpoAdvice, sandboxAstroSettings, setSandboxAstroSettings, sandboxAstroSummary,
    sandboxAstroAnalysis, sandboxSunAltAt, sandboxTlPlan, setSandboxTlPlan,
    sandboxTlPreviewing, sandboxTlClock, startSandboxTlPreview, stopSandboxTlPreview,
  } = k;

  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<DesktopInspectorTab>('general');
  const [playing, setPlaying] = useState(false);

  const timeMsRef = useRef(currentTime.getTime());
  timeMsRef.current = currentTime.getTime();
  const eyeHRef = useRef(eyeH);
  eyeHRef.current = eyeH;

  const viewStage = useCelestialStore((s) => s.viewStage);
  const stageTelemetry = useCelestialStore((s) => s.stageTelemetry);
  const inGroundStage = !spaceMode && viewStage === 'ground';
  useDesktopWasdMove(isActive && inGroundStage, shutterMoveDriver, eyeH);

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

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !isActive || !inGroundStage) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      const isUp = e.code === 'KeyE' || e.key === 'e' || e.key === 'E';
      const isDown = e.code === 'KeyQ' || e.key === 'q' || e.key === 'Q';
      if (!isUp && !isDown) return;
      e.preventDefault();
      const ratio = e.shiftKey ? 1.4 : 1.18;
      const cur = Math.max(0.5, eyeHRef.current);
      const next = Math.max(0.5, Math.min(2000, Math.round((isUp ? cur * ratio : cur / ratio) * 10) / 10));
      handleChangeEyeH(next);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, inGroundStage, handleChangeEyeH]);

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

      if (e.key === 'i' || e.key === 'I') { e.preventDefault(); toggleTab('general'); }
      else if (e.key === 'c' || e.key === 'C') { e.preventDefault(); toggleTab('shoot'); }
      else if (e.key === 'o' || e.key === 'O') { e.preventDefault(); toggleTab('optics'); }
      else if (e.key === 'Escape' && inspectorOpen) { e.preventDefault(); setInspectorOpen(false); }
      else if (e.key === ' ') { e.preventDefault(); setPlaying((v) => !v); }
      else if (e.key === '[') { e.preventDefault(); stepMinutes(e.shiftKey ? -60 : -15); }
      else if (e.key === ']') { e.preventDefault(); stepMinutes(e.shiftKey ? 60 : 15); }
      else if (e.key === ',') { e.preventDefault(); stepDays(-1); }
      else if (e.key === '.') { e.preventDefault(); stepDays(1); }
      else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); setPlaying(false); goNow(); }
      else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); setMapVisible?.(true); }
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
  const opticsActive = sandboxGearActive || toyboxMode !== null;
  const opticsSummary = useMemo(() => {
    const parts: string[] = [];
    if (sandboxGearBadge) parts.push(sandboxGearBadge);
    if (toyboxMode) parts.push(toyboxLabel(toyboxMode, language));
    return parts.join(' · ');
  }, [sandboxGearBadge, toyboxMode, language]);

  const shootActive =
    sandboxShootMode !== 'photo' ||
    sandboxShutterS != null ||
    sandboxIso != null ||
    (sandboxWb != null && sandboxWb !== 'auto');
  const shootSummary = useMemo(() => {
    if (sandboxShootMode === 'astro') {
      return `${L3(language, '천체', 'Astro', '天体')} ${sandboxAstroSettings.durationSec}s`;
    }
    if (sandboxShootMode === 'timelapse') {
      return sandboxTlPreviewing
        ? `${L3(language, 'TL 재생', 'TL Play', 'TL再生')}`
        : L3(language, '타임랩스', 'Timelapse', 'タイムラプス');
    }
    if (sandboxShutterS != null && sandboxShutterS >= 4) {
      return `${L3(language, '장노출', 'Long', '長露光')} ${formatShutterShort(sandboxShutterS)}`;
    }
    if (sandboxShutterS != null) {
      return formatShutterShort(sandboxShutterS);
    }
    if (sandboxIso != null) {
      return `ISO ${sandboxIso}`;
    }
    return '';
  }, [sandboxShootMode, sandboxAstroSettings.durationSec, sandboxTlPreviewing, sandboxShutterS, sandboxIso, language]);

  const handleChangeShootMode = useCallback((m: typeof sandboxShootMode) => {
    setSandboxShootMode(m);
    setSandboxLongExpUri(null);
    if (sandboxTlPreviewing) stopSandboxTlPreview();
  }, [setSandboxShootMode, setSandboxLongExpUri, sandboxTlPreviewing, stopSandboxTlPreview]);

  return (
    <>
      <DesktopInspectorDrawer
        visible={inspectorOpen}
        activeTab={inspectorTab}
        onChangeTab={setInspectorTab}
        shootActive={shootActive}
        opticsActive={opticsActive}
        shootProps={{
          mode: sandboxShootMode,
          onChangeMode: handleChangeShootMode,
          manualShutterS: sandboxShutterS,
          onChangeShutter: setSandboxShutterS,
          manualIso: sandboxIso,
          onChangeIso: setSandboxIso,
          manualWb: sandboxWb,
          onChangeWb: setSandboxWb,
          expoAdvice: sandboxExpoAdvice,
          astroSettings: sandboxAstroSettings,
          onChangeAstroSettings: setSandboxAstroSettings,
          astroSummary: sandboxAstroSummary,
          astroCaps: SANDBOX_ASTRO_CAPS,
          astroAnalysis: sandboxAstroAnalysis,
          events: {
            sunrise: events?.sunrise ? events.sunrise.getTime() : null,
            sunset: events?.sunset ? events.sunset.getTime() : null,
          },
          nowMs: currentTime.getTime(),
          tzHours: tz,
          sunAltAt: sandboxSunAltAt,
          timelapsePlan: sandboxTlPlan,
          onChangeTimelapsePlan: setSandboxTlPlan,
          tlPreviewing: sandboxTlPreviewing,
          tlClock: sandboxTlClock,
          onStartTlPreview: startSandboxTlPreview,
          onStopTlPreview: stopSandboxTlPreview,
        }}
        language={language}
        teleX={teleX}
        eyeH={eyeH}
        exposureEv={sandboxExposure}
        spaceMode={spaceMode}
        viewStage={viewStage}
        layers={layers}
        skySettings={skySettings}
        farStatus={farStatus}
        savedScenes={savedScenes}
        gearBag={sandboxGearBag}
        onChangeGearBag={setSandboxGearBag}
        lensControls={sandboxLensControls}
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
        onEnterSatellite={() => sceneRef.current?.enterSpace?.()}
        onEnterSpace={() => {
          if (viewStage === 'ground') sceneRef.current?.enterSpace?.();
          sceneRef.current?.enterSpaceFromSatellite?.();
        }}
        onLandToGround={() => sceneRef.current?.landToGround?.()}
        onToggleLayer={handleToggleLayer}
        onChangeSkySettings={setSkySettings}
        onLoadFarBuildings={loadFarBuildings}
        onOpenScene={(sc) => openScene(sc)}
        onOpenSceneSheet={() => setSceneSheetOpen(true)}
      />

      {shutterMoveDriver.readout.moving ? <DesktopMovePill speed={shutterMoveDriver.readout.speed} /> : null}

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
        viewStage={viewStage}
        satAltKm={stageTelemetry.satAltKm}
        globeDistKm={stageTelemetry.globeDistKm}
        inspectorOpen={inspectorOpen}
        shootOpen={inspectorOpen && inspectorTab === 'shoot'}
        shootSummary={shootSummary}
        opticsOpen={inspectorOpen && inspectorTab === 'optics'}
        opticsSummary={opticsSummary}
        weatherObs={interpolatedWeather?.[0] ?? null}
        onSlideStart={handleBarSlidingStart}
        onPickTime={(ms, kind) => { setPlaying(false); handleBarPick(new Date(ms), { scrub: kind }); }}
        onSlideEnd={handleBarSlidingComplete}
        onNow={() => { setPlaying(false); goNow(); }}
        onTogglePlay={() => setPlaying((v) => !v)}
        onOpenCalendar={onOpenDatePicker}
        onOpenShoot={() => toggleTab('shoot')}
        onOpenOptics={() => toggleTab('optics')}
        onToggleInspector={() => toggleTab('general')}
        onChangeZoom={setTeleX}
        onChangeEyeH={handleChangeEyeH}
        onChangeExposure={setSandboxExposure}
        onEnterSatellite={() => sceneRef.current?.enterSpace?.()}
        onEnterSpace={() => {
          if (viewStage === 'ground') sceneRef.current?.enterSpace?.();
          sceneRef.current?.enterSpaceFromSatellite?.();
        }}
        onLandToGround={() => sceneRef.current?.landToGround?.()}
        onSatelliteDial={(patch) => sceneRef.current?.setSatelliteDial?.(patch)}
        onGlobeDial={(patch) => sceneRef.current?.setGlobeDial?.(patch)}
      />
    </>
  );
};

const hudStyles = StyleSheet.create({
  movePillWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 120,
    alignItems: 'center',
    zIndex: 36,
  },
  movePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: 'rgba(11, 18, 32, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.42)',
    ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(12px)' } as any) : null),
  },
  moveKeys: {
    fontFamily: monoFont,
    fontSize: 10.5,
    fontWeight: '800',
    color: '#7DD3FC',
    letterSpacing: 0.6,
  },
  moveSpeed: {
    fontFamily: monoFont,
    fontSize: 11,
    fontWeight: '700',
    color: '#F1F5F9',
    fontVariant: ['tabular-nums'],
  },
});
