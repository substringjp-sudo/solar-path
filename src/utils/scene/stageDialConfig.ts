/**
 * stageDialConfig.ts — 지상 · 위성 지도 · 우주 단계별 다이얼 파라미터 범위 · 눈금 · 포맷 · 가시성 규칙.
 *
 * `SandboxMasterDial.tsx` 가 비대해지지 않도록 단계별 다이얼 계산을 순수 함수로 분리했습니다.
 */
import { L3, type Language } from '../ui/i18n';
import { tToValue, valueToT, type DialRange } from './sandboxDials';

export type ViewStage = 'ground' | 'satellite' | 'space';

export interface StageViewTelemetry {
  satLat: number;
  satLon: number;
  satAltKm: number;
  satSpanKm: number;
  satZoomX: number;
  satTiltDeg: number;
  satYawDeg: number;
  satExagScale: number;
  satBlockZoom: number;
  satGroundElevM: number | null;
  satPeakElevM: number | null;
  satPeakDistKm: number | null;
  satPeakAzDeg: number | null;
  satWestHorizonDeg: number | null;
  globeLat: number;
  globeLon: number;
  globeDistKm: number;
  globeZoomX: number;
}

export const DEFAULT_STAGE_TELEMETRY: StageViewTelemetry = {
  satLat: 37.5665,
  satLon: 126.978,
  satAltKm: 50,
  satSpanKm: 60,
  satZoomX: 1,
  satTiltDeg: 45,
  satYawDeg: 0,
  satExagScale: 1,
  satBlockZoom: 10,
  satGroundElevM: null,
  satPeakElevM: null,
  satPeakDistKm: null,
  satPeakAzDeg: null,
  satWestHorizonDeg: null,
  globeLat: 37.5665,
  globeLon: 126.978,
  globeDistKm: 12000,
  globeZoomX: 1,
};

export type StageDialParamId =
  | 'date'
  | 'time'
  | 'ev'
  | 'zoom'
  | 'height'
  | 'iso'
  | 'shutter'
  | 'satAlt'
  | 'satZoom'
  | 'satTilt'
  | 'satYaw'
  | 'satExag'
  | 'spaceDist'
  | 'spaceZoom'
  | 'spaceLon'
  | 'spaceLat';

// P_SATELLITE_MAX(1.91)에서 도달 가능한 실제 위성 고도 상한(~273km)과 맞춰 데드 눈금이 남지 않게 합니다.
export const SAT_ALT_RANGE: DialRange = { min: 20, max: 270 };
export const SAT_ALT_MARKS = [20, 40, 80, 140, 200, 270] as const;

export const SAT_ZOOM_RANGE: DialRange = { min: 0.5, max: 4.0 };
export const SAT_ZOOM_MARKS = [0.5, 1, 1.5, 2, 3, 4] as const;

export const SAT_EXAG_RANGE: DialRange = { min: 0.5, max: 3.0 };
export const SAT_EXAG_MARKS = [0.5, 1, 1.5, 2, 3] as const;

export const SPACE_DIST_RANGE: DialRange = { min: 1500, max: 40000 };
export const SPACE_DIST_MARKS = [1500, 3000, 6000, 12000, 24000, 40000] as const;

export const SPACE_ZOOM_RANGE: DialRange = { min: 0.5, max: 3.0 };
export const SPACE_ZOOM_MARKS = [0.5, 1, 1.5, 2, 3] as const;

export const ALL_STAGE_DIAL_PARAMS: readonly StageDialParamId[] = [
  'date', 'time', 'ev', 'zoom', 'height', 'iso', 'shutter',
  'satAlt', 'satZoom', 'satTilt', 'satYaw', 'satExag',
  'spaceDist', 'spaceZoom', 'spaceLon', 'spaceLat',
];

/** 단계와 모드(시뮬레이션 vs 샌드박스)에 따라 보여 줄 다이얼 탭 목록을 반환합니다. */
export function visibleParamsForStage(stage: ViewStage, expertMode: boolean): readonly StageDialParamId[] {
  if (stage === 'satellite') {
    return expertMode
      ? ['date', 'time', 'satAlt', 'satZoom', 'satTilt', 'satYaw', 'satExag']
      : ['date', 'time', 'satAlt', 'satYaw'];
  }
  if (stage === 'space') {
    return expertMode
      ? ['date', 'time', 'spaceDist', 'spaceZoom', 'spaceLon', 'spaceLat']
      : ['date', 'time', 'spaceDist'];
  }
  return expertMode
    ? ['date', 'time', 'ev', 'zoom', 'height', 'iso', 'shutter']
    : ['date', 'time', 'zoom', 'height'];
}

/** `SandboxMasterDial.hiddenParams` 용으로 해당 단계에서 숨길 파라미터 목록을 반환합니다. */
export function hiddenParamsForStage(stage: ViewStage, expertMode: boolean): StageDialParamId[] {
  const keep = new Set(visibleParamsForStage(stage, expertMode));
  return ALL_STAGE_DIAL_PARAMS.filter((p) => !keep.has(p));
}

export function fmtKmCompact(km: number): string {
  if (km >= 10000) return `${(km / 1000).toFixed(0)}k`;
  if (km >= 1000) return `${(km / 1000).toFixed(1)}k`;
  if (km >= 100) return `${Math.round(km)}km`;
  return `${km.toFixed(0)}km`;
}

export function fmtDistKmFull(km: number): string {
  if (km >= 1000) return `${Math.round(km).toLocaleString('en-US')} km`;
  return `${km.toFixed(km < 100 ? 1 : 0)} km`;
}

export function fmtBearingShort(deg: number): string {
  const d = ((Math.round(deg) % 360) + 360) % 360;
  if (d === 0) return 'N 0°';
  if (d === 90) return 'E 90°';
  if (d === 180) return 'S 180°';
  if (d === 270) return 'W 270°';
  return `${d}°`;
}

export function fmtLonShort(lon: number): string {
  const w = ((((lon + 180) % 360) + 360) % 360) - 180;
  const r = Math.round(w);
  if (r === 0) return '0°';
  return `${Math.abs(r)}°${r > 0 ? 'E' : 'W'}`;
}

export function fmtLatShort(lat: number): string {
  const r = Math.round(Math.max(-85, Math.min(85, lat)));
  if (r === 0) return '0°';
  return `${Math.abs(r)}°${r > 0 ? 'N' : 'S'}`;
}

export function fmtScaleX(x: number): string {
  return x >= 10 ? `${Math.round(x)}×` : `${Number(x.toFixed(1))}×`;
}

export function roundSatAlt(km: number): number {
  const c = Math.max(SAT_ALT_RANGE.min, Math.min(SAT_ALT_RANGE.max, km));
  return c < 100 ? Math.round(c) : Math.round(c / 5) * 5;
}

export function roundSpaceDist(km: number): number {
  const c = Math.max(SPACE_DIST_RANGE.min, Math.min(SPACE_DIST_RANGE.max, km));
  return c < 5000 ? Math.round(c / 50) * 50 : Math.round(c / 250) * 250;
}

export function roundScaleX(x: number, range: DialRange): number {
  const c = Math.max(range.min, Math.min(range.max, x));
  return Math.round(c * 20) / 20;
}

export interface StageDialTick {
  key: string | number;
  u: number;
  kind: 'major' | 'mid' | 'minor';
  label?: string;
}

function buildLogRangeTicks(
  val: number,
  range: DialRange,
  marks: readonly number[],
  prefix: string,
  fmtMark: (m: number) => string,
  edge?: { lowLabel?: string; highLabel?: string },
): StageDialTick[] {
  const out: StageDialTick[] = [];
  const curT = valueToT(Math.max(range.min, Math.min(range.max, val)), range);
  if (edge?.lowLabel) {
    const lowU = (-0.11 - curT) / 0.45;
    if (Math.abs(lowU) <= 1.04) out.push({ key: `${prefix}-lo`, u: lowU, kind: 'major', label: edge.lowLabel });
  }
  if (edge?.highLabel) {
    const highU = (1.11 - curT) / 0.45;
    if (Math.abs(highU) <= 1.04) out.push({ key: `${prefix}-hi`, u: highU, kind: 'major', label: edge.highLabel });
  }
  const totalSub = 60;
  for (let i = 0; i <= totalSub; i++) {
    const t = i / totalSub;
    const u = (t - curT) / 0.45;
    if (Math.abs(u) > 1.04) continue;
    let near: number | null = null;
    for (const m of marks) {
      if (Math.abs(valueToT(m, range) - t) < 0.5 / totalSub) { near = m; break; }
    }
    out.push({
      key: `${prefix}${i}`,
      u,
      kind: near != null ? 'major' : i % 3 === 0 ? 'mid' : 'minor',
      label: near != null ? fmtMark(near) : undefined,
    });
  }
  return out;
}

/** 위성 · 우주 전용 다이얼 눈금을 생성합니다. */
export function buildStageDialTicks(
  param: StageDialParamId,
  tel: StageViewTelemetry,
  language: Language,
): StageDialTick[] | null {
  if (param === 'satAlt') {
    return buildLogRangeTicks(tel.satAltKm, SAT_ALT_RANGE, SAT_ALT_MARKS, 'sa', (m) => `${m}km`, {
      lowLabel: L3(language, '착륙↓', 'Land↓', '着陸↓'),
      highLabel: L3(language, '우주↗', 'Space↗', '宇宙↗'),
    });
  }
  if (param === 'satZoom') {
    return buildLogRangeTicks(tel.satZoomX, SAT_ZOOM_RANGE, SAT_ZOOM_MARKS, 'sz', fmtScaleX);
  }
  if (param === 'satExag') {
    return buildLogRangeTicks(tel.satExagScale, SAT_EXAG_RANGE, SAT_EXAG_MARKS, 'se', fmtScaleX);
  }
  if (param === 'satTilt') {
    const out: StageDialTick[] = [];
    for (let deg = 0; deg <= 80; deg += 2) {
      const u = (deg - tel.satTiltDeg) / 36;
      if (Math.abs(u) > 1.04) continue;
      const isMajor = deg % 20 === 0;
      const isMid = deg % 10 === 0;
      out.push({ key: `st${deg}`, u, kind: isMajor ? 'major' : isMid ? 'mid' : 'minor', label: isMajor ? `${deg}°` : undefined });
    }
    return out;
  }
  if (param === 'satYaw') {
    const out: StageDialTick[] = [];
    const cur = ((tel.satYawDeg % 360) + 360) % 360;
    const base = Math.round(cur / 5) * 5;
    for (let step = -18; step <= 18; step++) {
      const rawDeg = base + step * 5;
      const u = (rawDeg - cur) / 85;
      if (Math.abs(u) > 1.04) continue;
      const d = ((rawDeg % 360) + 360) % 360;
      const isCard = d % 90 === 0;
      const isMid = d % 30 === 0;
      const lbl = d === 0 ? 'N' : d === 90 ? 'E' : d === 180 ? 'S' : d === 270 ? 'W' : isMid ? `${d}°` : undefined;
      out.push({ key: `sy${rawDeg}`, u, kind: isCard ? 'major' : isMid ? 'mid' : 'minor', label: lbl });
    }
    return out;
  }
  if (param === 'spaceDist') {
    return buildLogRangeTicks(tel.globeDistKm, SPACE_DIST_RANGE, SPACE_DIST_MARKS, 'sd', fmtKmCompact, {
      lowLabel: L3(language, '위성↓', 'Map↓', '衛星↓'),
    });
  }
  if (param === 'spaceZoom') {
    return buildLogRangeTicks(tel.globeZoomX, SPACE_ZOOM_RANGE, SPACE_ZOOM_MARKS, 'spz', fmtScaleX);
  }
  if (param === 'spaceLon') {
    const out: StageDialTick[] = [];
    const cur = tel.globeLon;
    const base = Math.round(cur / 5) * 5;
    for (let step = -18; step <= 18; step++) {
      const raw = base + step * 5;
      const u = (raw - cur) / 85;
      if (Math.abs(u) > 1.04) continue;
      const w = ((((raw + 180) % 360) + 360) % 360) - 180;
      const isMajor = Math.abs(w) % 45 === 0;
      const isMid = Math.abs(w) % 15 === 0;
      out.push({ key: `slon${raw}`, u, kind: isMajor ? 'major' : isMid ? 'mid' : 'minor', label: isMajor ? fmtLonShort(w) : undefined });
    }
    return out;
  }
  if (param === 'spaceLat') {
    const out: StageDialTick[] = [];
    for (let deg = -85; deg <= 85; deg += 5) {
      const u = (deg - tel.globeLat) / 55;
      if (Math.abs(u) > 1.04) continue;
      const isMajor = deg % 30 === 0;
      const isMid = deg % 15 === 0;
      out.push({ key: `slat${deg}`, u, kind: isMajor ? 'major' : isMid ? 'mid' : 'minor', label: isMajor ? fmtLatShort(deg) : undefined });
    }
    return out;
  }
  return null;
}

export { tToValue, valueToT };
