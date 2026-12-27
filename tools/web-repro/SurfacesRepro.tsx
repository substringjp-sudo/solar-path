/**
 * SurfacesRepro — 설정창 · 데이터창 모음을 웹 하네스에서 한 장씩 그립니다(UI 정리용 이미지 뽑기, 2026-12-04).
 * 주소 # 뒤 JSON: { surfaces: 1, name, w, h, lang }. name:
 *   quick-optics · desktop-optics · settings · layers · devpanel · bag · scenesheet · shoot-photo · shoot-astro · shoot-timelapse · space-layers · learn
 * 사용: node tools/web-repro/shoot-surfaces.js .harness/web-repro .harness/ui-audit
 */
import React from 'react';
import { ScrollView, View } from 'react-native';
import { SettingsModal } from '../../src/components/SettingsModal/SettingsModal';
import { LayerControlModal } from '../../src/components/SunsetSimulation/LayerControlModal';
import { DevTuningPanel } from '../../src/components/SkyScreen/DevTuningPanel';
import { VirtualCameraBagModal } from '../../src/components/AstroCamera/VirtualCameraBagModal';
import { SceneSheet } from '../../src/components/SkyScreen/SceneSheet';
import { SandboxShootPanel, type SandboxShootMode } from '../../src/components/SkyScreen/SandboxShootPanel';
import { SandboxQuickOpticsButtons } from '../../src/components/SkyScreen/SandboxQuickOpticsButtons';
import { DesktopInspectorOpticsTab } from '../../src/components/SkyScreen/DesktopInspectorOpticsTab';
import type { StandardLensControls } from '../../src/components/SkyScreen/standardLensRows';
import { SpaceLayersPanel } from '../../src/components/SkyScreen/SpaceLayersPanel';
import { LearnScreen } from '../../src/components/LearnScreen/LearnScreen';
import { GlassSurface } from '../../src/components/glass/GlassSurface';
import { OVERLAY_THEME } from '../../src/theme/useTheme';
import { createDefaultGearBag } from '../../src/utils/photo/algorithms';
import { planAstroShotSummary, createDefaultAstroSettings } from '../../src/utils/photo/astroCameraUi';
import { DEFAULT_STANDARD_LENS } from '../../src/utils/photo/standardLens';
import { adviseExposure, type PhotoWbPreset } from '../../src/utils/photo/exposureAdvice';
import { makeScene, nextSceneId } from '../../src/utils/scene/savedScenes';
import { useCelestialStore } from '../../src/store/useCelestialStore';
import { DEFAULT_SKY_SETTINGS } from '../../src/components/SkyScene3D/SkyScene3D';
import { sunPosition } from '../../src/utils/astronomy/solarPosition';

const CAPS: any = {
  available: false, cameraId: '', hardwareLevel: -1, rawSupported: false, manualSensorSupported: false,
  minExposureMs: 100, maxExposureMs: 30000, minIso: 100, maxIso: 6400,
  focalLengthMm: 4.5, focal35mm: 24, hfovDeg: 65, sensorOrientation: 90,
  supportsFocusDistance: false, rawWidth: 0, rawHeight: 0, yuvWidth: 0, yuvHeight: 0,
};
const noop = () => {};
const BG = '#0D1320';

function ShootPanel({ mode, Q = {} }: { mode: SandboxShootMode; Q?: any }) {
  const [m, setM] = React.useState<SandboxShootMode>(mode);
  const [bag, setBag] = React.useState(() => createDefaultGearBag());
  const [astro, setAstro] = React.useState<any>(() => ({ ...createDefaultAstroSettings(), mode: 'trails' }));
  const [ev, setEv] = React.useState(0);
  const now = Date.UTC(2026, 11, 4, 8, 0);
  const [lens, setLens] = React.useState(DEFAULT_STANDARD_LENS);
  const [tele, setTele] = React.useState(1);
  const [iso, setIso] = React.useState<number | null>(null);
  const [sh, setSh] = React.useState<number | null>(null);
  const [wb, setWb] = React.useState<PhotoWbPreset | null>(null);
  const advice = adviseExposure(20, { maxShutterS: 1, apertureN: lens.apertureF ?? undefined });
  const controls: StandardLensControls | null = m !== 'photo' ? null : {
    lens, onChangeLens: (p) => setLens(s => ({ ...s, ...p })), onFocusCenter: () => setLens(s => ({ ...s, focusM: 42.3 })), aspect: 390 / 844,
    teleX: tele, onChangeTeleX: setTele, exposure: ev, onChangeExposure: setEv, iso, onChangeIso: setIso,
    shutterS: sh, onChangeShutter: setSh, wb, onChangeWb: setWb, advice, blur: Q.blur ?? 'on',
  };
  const summary = React.useMemo(() => planAstroShotSummary({ settings: astro, caps: CAPS, latitudeDeg: 37.5, azDeg: 180, elDeg: 30 } as any), [astro]);
  if (Q.name === 'quick-optics') return <SandboxQuickOpticsButtons language={Q.lang ?? 'ko'} top={10} gearBag={bag} onChangeGearBag={setBag} lensControls={controls} />;
  if (Q.name === 'desktop-optics') return (
    <ScrollView style={{ width: 312, padding: 12 }}>
      <DesktopInspectorOpticsTab language={Q.lang ?? 'ko'} gearBag={bag} onChangeGearBag={setBag} lensControls={controls} toyboxMode={null} onChangeToyboxMode={noop} sunAltitude={20} weatherObs={null} isLowSpec={false} onOpenCameraBag={noop} />
    </ScrollView>
  );
  return (
    <View style={{ padding: 10 }}>
      <GlassSurface blurred style={{ borderRadius: 16 }}>
        <SandboxShootPanel
          language="ko" mode={m} onModeChange={setM} exposure={ev} onExposureChange={setEv}
          teleX={tele} onChangeTeleX={setTele} onOpenCameraBag={noop} gearBag={bag} onChangeGearBag={setBag}
          lensControls={controls}
          expoAdvice={advice} lensMm="24mm" lensText="광각"
          astroSettings={astro} onAstroSettingsChange={setAstro} astroSummary={summary} astroCaps={CAPS} astroAnalysis={null}
          events={{ sunrise: now - 3600e3, sunset: now + 3600e3 }} nowMs={now} tzHours={9}
          sunAltAt={(ms: number) => sunPosition(new Date(ms), 37.5, 127).altitude * 180 / Math.PI}
          timelapsePlan={null} onTimelapsePlanChange={noop}
        />
      </GlassSurface>
    </View>
  );
}

export function SurfacesRepro({ W, H, Q }: { W: number; H: number; Q: any }) {
  const name: string = Q.name ?? 'settings';
  const lang = (Q.lang ?? 'ko') as 'ko' | 'en' | 'ja';
  const layers = useCelestialStore(s => s.skyLayers);
  const [gear, setGear] = React.useState(() => createDefaultGearBag());
  const draft = React.useMemo(() => makeScene(
    { latitude: 37.5, longitude: 127, eyeHeightM: 1.6, azDeg: 245, elDeg: 8, zoomX: 5, timeMs: Date.UTC(2026, 11, 4, 8, 0), target: null },
    { name: '', nowMs: Date.now(), id: nextSceneId(Date.now()), tzHours: 9, lang },
  ), [lang]);
  let body: React.ReactNode = null;
  switch (name) {
    case 'settings': body = <SettingsModal visible onClose={noop} theme={OVERLAY_THEME} dynamicTheme={OVERLAY_THEME} onOpenGuide={noop} />; break;
    case 'layers': body = <LayerControlModal visible onClose={noop} layers={layers} onToggleLayer={noop} skySettings={DEFAULT_SKY_SETTINGS} onChangeSkySettings={noop} theme={OVERLAY_THEME} {...({ language: lang } as any)} />; break;
    case 'devpanel': body = <DevTuningPanel visible onClose={noop} />; break;
    case 'bag': body = <VirtualCameraBagModal visible language={lang} gear={gear} onChange={setGear} onClose={noop} />; break;
    case 'scenesheet': body = <SceneSheet visible language={lang} scenes={[]} draft={draft} nowMs={Date.now()} tzHours={9} onSave={() => 'saved'} onOpen={noop} onRename={noop} onRemove={noop} onRestoreSamples={noop} onClose={noop} />; break;
    case 'shoot-photo': body = <ShootPanel mode="photo" Q={Q} />; break;
    case 'quick-optics': case 'desktop-optics': body = <ShootPanel mode="photo" Q={Q} />; break;
    case 'shoot-astro': body = <ShootPanel mode="astro" />; break;
    case 'shoot-timelapse': body = <ShootPanel mode="timelapse" />; break;
    case 'space-layers': body = <View style={{ padding: 10 }}><GlassSurface blurred style={{ borderRadius: 16, padding: 12 }}><SpaceLayersPanel language={lang} /></GlassSurface></View>; break;
    case 'learn': body = <LearnScreen isActive setCurrentTime={noop} onOpenSky={noop} entry={null as any} />; break;
  }
  (globalThis as any).__surface = name;
  return <View testID="surface-root" style={{ width: W, height: H, backgroundColor: BG, overflow: 'hidden' }}>{body}</View>;
}
