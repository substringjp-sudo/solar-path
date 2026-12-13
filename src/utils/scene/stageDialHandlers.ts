/**
 * stageDialHandlers.ts — SandboxMasterDial의 위성·우주 단계 전용 탭·제스처·헤드라인·초기화 로직.
 *
 * `SandboxMasterDial.tsx` 크기 상한을 유지하기 위해 단계별 다이얼 처리를 순수 헬퍼로 분리했습니다.
 */
import { L3, type Language } from '../ui/i18n';
import {
  fmtBearingShort,
  fmtDistKmFull,
  fmtKmCompact,
  fmtLatShort,
  fmtLonShort,
  fmtScaleX,
  roundSatAlt,
  roundScaleX,
  roundSpaceDist,
  SAT_ALT_RANGE,
  SAT_EXAG_RANGE,
  SAT_ZOOM_RANGE,
  SPACE_DIST_RANGE,
  SPACE_ZOOM_RANGE,
  tToValue,
  valueToT,
  type StageViewTelemetry,
} from './stageDialConfig';

export type SatDialPatch = { altKm?: number; fovZoom?: number; tiltDeg?: number; yawDeg?: number; exagScale?: number };
export type GlobeDialPatch = { distKm?: number; fovZoom?: number; lonDeg?: number; latDeg?: number };

export interface StageDialCallbacks {
  onEnterSpace?: () => void;
  onEnterSpaceFromSatellite?: () => void;
  onLandToGround?: () => void;
  onSatelliteDial?: (p: SatDialPatch) => void;
  onGlobeDial?: (p: GlobeDialPatch) => void;
}

export interface StageDragState {
  param: string;
  stageVal: number;
  stageLastVal: number;
  lastQuant: number;
  lastEmitTs: number;
  spaceTriggered: boolean;
}

export function isStageParam(p: string): boolean {
  return (
    p === 'satAlt' || p === 'satZoom' || p === 'satTilt' || p === 'satYaw' || p === 'satExag' ||
    p === 'spaceDist' || p === 'spaceZoom' || p === 'spaceLon' || p === 'spaceLat'
  );
}

export function initialStageDragVal(param: string, tel: StageViewTelemetry): number {
  switch (param) {
    case 'satAlt': return valueToT(tel.satAltKm, SAT_ALT_RANGE);
    case 'satZoom': return valueToT(tel.satZoomX, SAT_ZOOM_RANGE);
    case 'satTilt': return tel.satTiltDeg;
    case 'satYaw': return tel.satYawDeg;
    case 'satExag': return valueToT(tel.satExagScale, SAT_EXAG_RANGE);
    case 'spaceDist': return valueToT(tel.globeDistKm, SPACE_DIST_RANGE);
    case 'spaceZoom': return valueToT(tel.globeZoomX, SPACE_ZOOM_RANGE);
    case 'spaceLon': return tel.globeLon;
    case 'spaceLat': return tel.globeLat;
    default: return 0;
  }
}

export function handleStageDialMove(
  ds: StageDragState,
  dx: number,
  now: number,
  cb: StageDialCallbacks,
  tick: () => void,
  tickMajor: () => void,
): boolean {
  const p = ds.param;
  if (p === 'satAlt') {
    if (cb.onLandToGround && ds.stageVal <= 0.02 && dx > 52 && !ds.spaceTriggered) {
      ds.spaceTriggered = true; tickMajor(); cb.onLandToGround(); return true;
    }
    if (cb.onEnterSpaceFromSatellite && ds.stageVal >= 0.98 && -dx > 52 && !ds.spaceTriggered) {
      ds.spaceTriggered = true; tickMajor(); cb.onEnterSpaceFromSatellite(); return true;
    }
    const nextT = Math.max(0, Math.min(1, ds.stageVal - dx / 240));
    const val = roundSatAlt(tToValue(nextT, SAT_ALT_RANGE));
    ds.stageLastVal = val;
    const q = Math.round(nextT * 45);
    if (q !== ds.lastQuant) { (q % 9 === 0 ? tickMajor : tick)(); ds.lastQuant = q; }
    if (now - ds.lastEmitTs >= 24) { ds.lastEmitTs = now; cb.onSatelliteDial?.({ altKm: val }); }
    return true;
  }
  if (p === 'satZoom' || p === 'satExag') {
    const range = p === 'satZoom' ? SAT_ZOOM_RANGE : SAT_EXAG_RANGE;
    const nextT = Math.max(0, Math.min(1, ds.stageVal - dx / 220));
    const val = roundScaleX(tToValue(nextT, range), range);
    ds.stageLastVal = val;
    const q = Math.round(nextT * 40);
    if (q !== ds.lastQuant) { (q % 8 === 0 ? tickMajor : tick)(); ds.lastQuant = q; }
    if (now - ds.lastEmitTs >= 24) {
      ds.lastEmitTs = now;
      cb.onSatelliteDial?.(p === 'satZoom' ? { fovZoom: val } : { exagScale: val });
    }
    return true;
  }
  if (p === 'satTilt') {
    const val = Math.round(Math.max(0, Math.min(80, ds.stageVal - dx / 3)));
    ds.stageLastVal = val;
    if (val !== ds.lastQuant) { (val % 10 === 0 ? tickMajor : tick)(); ds.lastQuant = val; cb.onSatelliteDial?.({ tiltDeg: val }); }
    return true;
  }
  if (p === 'satYaw') {
    const raw = Math.round(ds.stageVal - dx / 1.4);
    const val = ((raw % 360) + 360) % 360;
    ds.stageLastVal = val;
    const q = Math.round(raw / 2);
    if (q !== ds.lastQuant) { (val % 45 === 0 ? tickMajor : tick)(); ds.lastQuant = q; cb.onSatelliteDial?.({ yawDeg: val }); }
    return true;
  }
  if (p === 'spaceDist') {
    if (cb.onEnterSpace && ds.stageVal <= 0.02 && dx > 52 && !ds.spaceTriggered) {
      ds.spaceTriggered = true; tickMajor(); cb.onEnterSpace(); return true;
    }
    const nextT = Math.max(0, Math.min(1, ds.stageVal - dx / 240));
    const val = roundSpaceDist(tToValue(nextT, SPACE_DIST_RANGE));
    ds.stageLastVal = val;
    const q = Math.round(nextT * 45);
    if (q !== ds.lastQuant) { (q % 9 === 0 ? tickMajor : tick)(); ds.lastQuant = q; }
    if (now - ds.lastEmitTs >= 24) { ds.lastEmitTs = now; cb.onGlobeDial?.({ distKm: val }); }
    return true;
  }
  if (p === 'spaceZoom') {
    const nextT = Math.max(0, Math.min(1, ds.stageVal - dx / 220));
    const val = roundScaleX(tToValue(nextT, SPACE_ZOOM_RANGE), SPACE_ZOOM_RANGE);
    ds.stageLastVal = val;
    const q = Math.round(nextT * 40);
    if (q !== ds.lastQuant) { (q % 8 === 0 ? tickMajor : tick)(); ds.lastQuant = q; }
    if (now - ds.lastEmitTs >= 24) { ds.lastEmitTs = now; cb.onGlobeDial?.({ fovZoom: val }); }
    return true;
  }
  if (p === 'spaceLon') {
    const raw = Math.round(ds.stageVal - dx / 1.4);
    const val = ((((raw + 180) % 360) + 360) % 360) - 180;
    ds.stageLastVal = val;
    const q = Math.round(raw / 2);
    if (q !== ds.lastQuant) { (Math.abs(val) % 45 === 0 ? tickMajor : tick)(); ds.lastQuant = q; cb.onGlobeDial?.({ lonDeg: val }); }
    return true;
  }
  if (p === 'spaceLat') {
    const val = Math.round(Math.max(-85, Math.min(85, ds.stageVal - dx / 2.2)));
    ds.stageLastVal = val;
    if (val !== ds.lastQuant) { (Math.abs(val) % 15 === 0 ? tickMajor : tick)(); ds.lastQuant = val; cb.onGlobeDial?.({ latDeg: val }); }
    return true;
  }
  return false;
}

export function handleStageDialRelease(
  ds: StageDragState,
  tel: StageViewTelemetry,
  cb: StageDialCallbacks,
): void {
  if (ds.spaceTriggered) return;
  if (ds.param === 'satAlt') cb.onSatelliteDial?.({ altKm: ds.stageLastVal || roundSatAlt(tToValue(ds.stageVal, SAT_ALT_RANGE)) });
  else if (ds.param === 'satZoom') cb.onSatelliteDial?.({ fovZoom: ds.stageLastVal || tel.satZoomX });
  else if (ds.param === 'satExag') cb.onSatelliteDial?.({ exagScale: ds.stageLastVal || tel.satExagScale });
  else if (ds.param === 'spaceDist') cb.onGlobeDial?.({ distKm: ds.stageLastVal || roundSpaceDist(tToValue(ds.stageVal, SPACE_DIST_RANGE)) });
  else if (ds.param === 'spaceZoom') cb.onGlobeDial?.({ fovZoom: ds.stageLastVal || tel.globeZoomX });
}

export function buildStageParamTabs(
  language: Language,
  tel: StageViewTelemetry,
  hasSat: boolean,
  hasGlobe: boolean,
): Array<{ id: 'satAlt' | 'satZoom' | 'satTilt' | 'satYaw' | 'satExag' | 'spaceDist' | 'spaceZoom' | 'spaceLon' | 'spaceLat'; label: string; value: string; modified: boolean }> {
  const out: Array<{ id: 'satAlt' | 'satZoom' | 'satTilt' | 'satYaw' | 'satExag' | 'spaceDist' | 'spaceZoom' | 'spaceLon' | 'spaceLat'; label: string; value: string; modified: boolean }> = [];
  if (hasSat) {
    out.push(
      { id: 'satAlt', label: L3(language, '고도', 'ALT', '高度'), value: fmtKmCompact(tel.satAltKm), modified: Math.abs(tel.satAltKm - 50) > 2 },
      { id: 'satZoom', label: L3(language, '줌', 'ZOOM', 'ズーム'), value: fmtScaleX(tel.satZoomX), modified: Math.abs(tel.satZoomX - 1) >= 0.05 },
      { id: 'satTilt', label: L3(language, '기울기', 'TILT', '傾き'), value: `${Math.round(tel.satTiltDeg)}°`, modified: Math.abs(tel.satTiltDeg - 45) >= 2 },
      { id: 'satYaw', label: L3(language, '방위', 'HDG', '方位'), value: fmtBearingShort(tel.satYawDeg), modified: Math.abs(((tel.satYawDeg + 180) % 360) - 180) >= 2 },
      { id: 'satExag', label: L3(language, '지형', 'EXAG', '地形'), value: fmtScaleX(tel.satExagScale), modified: Math.abs(tel.satExagScale - 1) >= 0.05 },
    );
  }
  if (hasGlobe) {
    out.push(
      { id: 'spaceDist', label: L3(language, '고도', 'DIST', '距離'), value: fmtKmCompact(tel.globeDistKm), modified: Math.abs(tel.globeDistKm - 12000) > 500 },
      { id: 'spaceZoom', label: L3(language, '줌', 'ZOOM', 'ズーム'), value: fmtScaleX(tel.globeZoomX), modified: Math.abs(tel.globeZoomX - 1) >= 0.05 },
      { id: 'spaceLon', label: L3(language, '방위', 'LON', '経度'), value: fmtLonShort(tel.globeLon), modified: false },
      { id: 'spaceLat', label: L3(language, '위도', 'LAT', '緯度'), value: fmtLatShort(tel.globeLat), modified: Math.abs(tel.globeLat) >= 2 },
    );
  }
  return out;
}

export function formatStageHeadline(param: string, tel: StageViewTelemetry, language: Language): string | null {
  switch (param) {
    case 'satAlt': return `${L3(language, '카메라 고도', 'Camera Altitude', 'カメラ高度')} ${fmtDistKmFull(tel.satAltKm)}`;
    case 'satZoom': return `${L3(language, '화각 줌', 'FOV Zoom', '画角ズーム')} ${fmtScaleX(tel.satZoomX)}`;
    case 'satTilt': return `${L3(language, '기울기', 'Tilt', '傾き')} ${Math.round(tel.satTiltDeg)}°`;
    case 'satYaw': return `${L3(language, '화면 방위', 'Heading', '方位')} ${fmtBearingShort(tel.satYawDeg)}`;
    case 'satExag': return `${L3(language, '지형 과장', 'Terrain Relief', '地形強調')} ${fmtScaleX(tel.satExagScale)}`;
    case 'spaceDist': return `${L3(language, '지구 거리', 'Earth Distance', '地球からの距離')} ${fmtDistKmFull(tel.globeDistKm)}`;
    case 'spaceZoom': return `${L3(language, '화각 줌', 'FOV Zoom', '画角ズーム')} ${fmtScaleX(tel.globeZoomX)}`;
    case 'spaceLon': return `${L3(language, '시점 경도', 'View Longitude', '視点経度')} ${fmtLonShort(tel.globeLon)}`;
    case 'spaceLat': return `${L3(language, '시점 위도', 'View Latitude', '視点緯度')} ${fmtLatShort(tel.globeLat)}`;
    default: return null;
  }
}

export function resetStageParam(param: string, cb: StageDialCallbacks): void {
  switch (param) {
    case 'satAlt': cb.onSatelliteDial?.({ altKm: 50 }); break;
    case 'satZoom': cb.onSatelliteDial?.({ fovZoom: 1 }); break;
    case 'satTilt': cb.onSatelliteDial?.({ tiltDeg: 45 }); break;
    case 'satYaw': cb.onSatelliteDial?.({ yawDeg: 0 }); break;
    case 'satExag': cb.onSatelliteDial?.({ exagScale: 1 }); break;
    case 'spaceDist': cb.onGlobeDial?.({ distKm: 12000 }); break;
    case 'spaceZoom': cb.onGlobeDial?.({ fovZoom: 1 }); break;
    case 'spaceLon': cb.onGlobeDial?.({ lonDeg: 127 }); break;
    case 'spaceLat': cb.onGlobeDial?.({ latDeg: 0 }); break;
  }
}
