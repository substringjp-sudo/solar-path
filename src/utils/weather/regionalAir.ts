/**
 * regionalAir.ts — 관측점 둘레 16곳(8방위 × 50 · 140 km)의 대기질 · 시정 · 습도 · 적설. 연무(미세먼지)와 땅 안개를 방향 · 거리마다 다르게 그리는 자료.
 * 대기질 예보(CAMS) 격자가 약 45 km, 시정은 수 km~십수 km 라 이보다 촘촘히 받아도 새 정보가 적음. 실패하면 null → 관측점 값 하나로(예전 그대로).
 */
import type { CloudData, HourlyCloudData, RegionKey, RegionalAirAnchorHourly, RegionalAirPoint } from './weatherTypes';
export type { RegionKey };
import type { MetarObs } from './metar';
import { visibilityFromReports } from './metarRing';

import { REGION_RINGS_KM } from './regionRings';
export { REGION_RINGS_KM };
export const REGION_AZ_COUNT = 8;
/** 순서: 방위 k × 45°(북 → 동) 안에 고리 2개. */
export const REGION_ANCHORS: readonly { distKm: number; azDeg: number }[] =
  Array.from({ length: REGION_AZ_COUNT * 2 }, (_, i) => ({ distKm: REGION_RINGS_KM[i % 2], azDeg: (i >> 1) * 45 }));

export const REGION_AIR_VARS = ['aerosol_optical_depth', 'dust', 'pm2_5', 'pm10', 'ozone', 'nitrogen_dioxide'] as const;
export const REGION_WX_VARS = [
  'visibility', 'boundary_layer_height', 'temperature_2m', 'dew_point_2m', 'snow_depth', 'precipitation',
  'relative_humidity_1000hPa', 'relative_humidity_975hPa', 'relative_humidity_950hPa', 'relative_humidity_925hPa',
] as const;
const KEYS = ['aod550', 'dust', 'pm25', 'pm10', 'ozone', 'no2', 'visibility', 'pblM', 't2mC', 'td2mC', 'snowDepthCm', 'precipitation', 'rh1000', 'rh975', 'rh950', 'rh925'] as const;

type Raw = { hourly?: Record<string, unknown>; elevation?: number } | undefined;
/** 두 API 응답(지점 순서 같음) → 지점별 시계열. 대기질이 없어도 시정 · 습도만으로 만듭니다. */
export function buildRegionalAir(coords: readonly { lat: number; lon: number }[], air: Raw[], wx: Raw[]): RegionalAirAnchorHourly[] {
  const out: RegionalAirAnchorHourly[] = [];
  coords.forEach((c, i) => {
    const w = wx[i]?.hourly, q = air[i]?.hourly;
    const time = (Array.isArray(w?.time) ? w?.time : q?.time) as string[] | undefined;
    if (!time?.length) return;
    const qt = Array.isArray(q?.time) ? (q?.time as string[]) : [];
    const at = qt.length === time.length && qt[0] === time[0] ? null : new Map(qt.map((t, k) => [t, k]));
    const col = (h: Record<string, unknown> | undefined, name: string, isAir: boolean) => time.map((t, k) => {
      const v = (h?.[name] as (number | null)[] | undefined)?.[isAir && at ? (at.get(t) ?? -1) : k];
      return typeof v === 'number' && Number.isFinite(v) ? v : NaN;
    });
    const names = [...REGION_AIR_VARS, ...REGION_WX_VARS];
    const v = Object.fromEntries(KEYS.map((k, n) => [k, col(n < REGION_AIR_VARS.length ? q : w, names[n], n < REGION_AIR_VARS.length)])) as Record<RegionKey, number[]>;
    v.snowDepthCm = v.snowDepthCm.map((m) => m * 100);
    out.push({ index: i, lat: c.lat, lon: c.lon, elevationM: Number.isFinite(wx[i]?.elevation) ? (wx[i]!.elevation as number) : 0, time, v });
  });
  return out;
}

export function attachRegionalAir(hourly: HourlyCloudData, anchors: RegionalAirAnchorHourly[]): void {
  if (!anchors.length) return;
  hourly.regionalAir = anchors.map(a => {
    if (a.time.length === hourly.time.length && a.time.every((x, i) => x === hourly.time[i])) return a;
    const pos = new Map(a.time.map((x, i) => [x, i]));
    const pick = (src: number[]) => hourly.time.map(x => { const j = pos.get(x); return j === undefined ? NaN : src[j]; });
    return { ...a, time: hourly.time, v: Object.fromEntries(KEYS.map(k => [k, pick(a.v[k])])) as Record<RegionKey, number[]> };
  });
}

/** 기온 · 이슬점(°C) → 상대습도 %(Magnus). 요청 변수 10개를 지키려고 습도 대신 적설을 받음 */
const humidityOf = (t: number, td: number) => !Number.isFinite(t) || !Number.isFinite(td) ? NaN : 100 * Math.min(1, Math.exp((17.625 * td) / (243.04 + td) - (17.625 * t) / (243.04 + t)));

/** 지점 하나를 관측점 자료와 같은 모양으로 — 공항 시정이 가까우면 그 지점 거리로 다시 무게를 매겨 붙입니다. */
export function regionalObsOf(p: RegionalAirPoint, obs: CloudData, metars: readonly MetarObs[] | undefined, sceneMs: number): Partial<CloudData> & { visibilityObs?: number; visibilityObsWeight?: number; visibilityObsCapped?: boolean } {
  const n = (x: number) => (Number.isFinite(x) ? x : undefined);
  const v = p.v, fix = metars?.length ? visibilityFromReports(metars, sceneMs, p.lat, p.lon) : null;
  return {
    aod550: n(v.aod550), dust: n(v.dust), pm25: n(v.pm25), pm10: n(v.pm10), ozone: n(v.ozone), no2: n(v.no2),
    visibility: n(v.visibility), pblM: n(v.pblM), t2mC: n(v.t2mC), td2mC: n(v.td2mC), humidity: n(humidityOf(v.t2mC, v.td2mC)), precipitation: n(v.precipitation),
    profileRhPct: [v.rh1000, v.rh975, v.rh950, v.rh925], pressureMsl: obs.pressureMsl,
    ...(fix ? { visibilityObs: fix.visM, visibilityObsWeight: fix.weight, visibilityObsCapped: fix.capped } : {}),
  };
}
