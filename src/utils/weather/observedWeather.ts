/**
 * observedWeather.ts — 예보에 관측(METAR · 위성)을 합치는 **유일한 자리**(2026-12-25).
 *
 * 왜: 보정이 구름 엔진(`liveScene.observeScene`) 안에만 있어 구름은 관측을 따라가고 땅 · 공기 · 비 · 노을 점수 · Windows 화면은 예보를 봤습니다
 * (도쿄 하네다 12-25 04시 저층운: 예보 2 % ↔ 구름 60 %).
 *
 * 어떻게: `observedPath(예보 고리, 자리)` 가 같은 자료를 담은 **새 배열**을 만들고 보정을 매답니다. 그 배열을 `getInterpolatedWeather` 로 읽으면
 * 누가 읽든 같은 보정값이 나옵니다. 원본 배열 · 저장된 캐시는 바꾸지 않습니다. 예보 그대로가 필요하면 `getForecastWeather`.
 * 새 보고가 오면 배열이 새로 만들어지므로, 배열로 기억하는 계산(useMemo · 점수 기억)이 저절로 다시 셉니다.
 * 관측의 무게는 시간이 지나면 0 이 되므로(±수 시간) 먼 미래는 예보와 같습니다.
 *
 * 구름 엔진은 원본 고리와 `observerCorrectionAt` 을 받아 같은 관측점 값을 씁니다(두 번 보정하지 않음).
 */
import { sunPosition } from '../astronomy/solarPosition';
import { assimilateMacroRing, assimilateObserverWeather, type MacroRing, type MacroRingBand } from './dataAssimilation';
import { nearestStationLatest, type MetarObs } from './metar';
import { visibilityFromReports } from './metarRing';
import { observationSigFor, observationsFor } from './observationStore';
import { totalAfterLayers } from './satelliteBias';
import { assimilateSatRing, satObserverTerms, type SatCloudGrid } from './satelliteCloud';
import { getSatCloudFor, satCloudSigFor } from './satelliteCloudStore';
import { bindWeatherCorrector, getForecastWeather } from './weatherInterp';
import type { CloudData, CloudPathData } from './weatherTypes';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smooth01 = (v: number, e0: number, e1: number) => { const t = clamp((v - e0) / Math.max(1e-6, e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
/** 위성 적외의 밤 무게 — 해 고도 −4° 아래 1, 8° 위 0. */
export const satNightWeight = (sunAltDeg: number) => 1 - smooth01(sunAltDeg, -4, 8);

export interface ObserverCorrectionArgs {
  obs: CloudData;
  lat: number;
  lon: number;
  groundM: number;
  sceneMs: number;
  sunAltDeg: number;
  metars?: readonly MetarObs[] | null;
  nearestMetar?: MetarObs | null;
  sat?: SatCloudGrid | null;
}

/** 관측점 하나의 보정: 운량 · 밑면 · 기온 · 습도 · 강수(변분 동화) + 주변 공항 시정. */
export function correctObserver(a: ObserverCorrectionArgs) {
  const { obs: raw, lat, lon, groundM, sceneMs, sunAltDeg, metars, nearestMetar, sat } = a;
  const assim = assimilateObserverWeather({
    obs: raw, lat, lon, groundM, sceneMs, sunAltDeg, metars, nearestMetar,
    extraTerms: sat ? satObserverTerms(sat, raw, groundM, sceneMs, satNightWeight(sunAltDeg)) : null,
  });
  // 관측 시정: 주변 공항 여러 곳의 거리 · 시간 무게 평균(예보 시정은 맑게 나오는 날이 많음 — 2026-11-27 예보 24 km, 공항 4~13 km 박무).
  // 단, 모든 관측소가 상한 보고(9999 / 6+ SM / CAVOK = '10km 이상 맑음')일 때는 capped=true 로 전달해 10km 박무(AOD ~0.60)로 오인하지 않게 한다.
  const visFix = metars?.length ? visibilityFromReports(metars, sceneMs, lat, lon) : null;
  const obs: CloudData = visFix
    ? { ...assim.obs, visibilityObs: visFix.visM, visibilityObsWeight: visFix.weight, visibilityObsCapped: visFix.capped }
    : assim.obs;
  return { raw, assim, visFix, obs };
}
export type ObserverCorrection = ReturnType<typeof correctObserver>;

/** 고리 점이 관측점 값을 얼마나 따르나(거리 km) — 구름 엔진의 거시 고리와 같은 식. */
export const observerAnchorWeight = (distanceKm: number): number => {
  const d = Math.max(0, distanceKm);
  return d <= 0.5 ? 1 : Math.exp(-0.5 * (d / 18) ** 2);
};

export interface WeatherSite { lat: number; lon: number; groundM: number }

interface Binding { raw: CloudPathData[]; site: WeatherSite; reports: MetarObs[]; nearest: MetarObs | null; memo: Map<number, ObserverCorrection | null> }
const bindings = new WeakMap<CloudPathData[], Binding>();
const byRaw = new WeakMap<CloudPathData[], Map<string, CloudPathData[]>>();
const MEMO_MAX = 16;
const PER_RAW_MAX = 3;

const sunAltAt = (ms: number, s: WeatherSite) => (sunPosition(new Date(ms), s.lat, s.lon).altitude * 180) / Math.PI;

/** `observedPath` 가 만든 고리의 그 시각 관측점 보정. 보정이 안 매달린 고리면 null. */
export function observerCorrectionAt(path: CloudPathData[] | null | undefined, ms: number): ObserverCorrection | null {
  const b = path ? bindings.get(path) : undefined;
  if (!b) return null;
  const hit = b.memo.get(ms);
  if (hit !== undefined) return hit;
  const raw = getForecastWeather(b.raw, new Date(ms));
  const obs = raw.find((p) => p.distance === 0) ?? raw[0];
  const out = obs ? correctObserver({
    obs, lat: b.site.lat, lon: b.site.lon, groundM: b.site.groundM, sceneMs: ms, sunAltDeg: sunAltAt(ms, b.site),
    metars: b.reports, nearestMetar: b.nearest, sat: getSatCloudFor(b.site.lat, b.site.lon, ms),
  }) : null;
  b.memo.set(ms, out);
  if (b.memo.size > MEMO_MAX) b.memo.delete(b.memo.keys().next().value as number);
  return out;
}

const BANDS = ['low', 'mid', 'high'] as const;

/** 관측점 보정을 구하는 공용 입구: 고리에 매달린 보정이 있으면 그것(다른 화면과 같은 값), 없으면(하네스 · 시험) 받은 보고로 같은 식. */
export function observerCorrectionOf(a: Omit<ObserverCorrectionArgs, 'obs'> & { obs: CloudData | null | undefined; path?: CloudPathData[] | null }): ObserverCorrection | null {
  return observerCorrectionAt(a.path, a.sceneMs) ?? (a.obs ? correctObserver({ ...a, obs: a.obs }) : null);
}

/** 보간된 고리 전체의 보정: 바깥 점은 주변 공항 · 위성으로, 가까운 점은 관측점이 바뀐 만큼 함께 움직입니다. 관측이 없으면 입력 그대로. */
export function correctRingPoints(raw: CloudData[], c: ObserverCorrection, site: WeatherSite, reports: readonly MetarObs[] | null | undefined, sat: SatCloudGrid | null | undefined, ms: number): CloudData[] {
  const bandOf = (k: (typeof BANDS)[number]): MacroRingBand => raw.map((p) => ({ distance: p.distance, azimuthOffset: p.azimuthOffset, cover: clamp((p[k] ?? 0) / 100, 0, 1) }));
  let ring: MacroRing | null = null;
  if (raw.length > 1 && reports?.length) {
    const r = assimilateMacroRing({ low: bandOf('low'), mid: bandOf('mid') }, reports as MetarObs[], ms, site.lat, site.lon, c.obs, site.groundM);
    if (r.used > 0) ring = r.ring;
  }
  if (sat && raw.length > 1) ring = assimilateSatRing({ low: ring?.low ?? bandOf('low'), mid: ring?.mid ?? bandOf('mid'), high: bandOf('high') }, sat, c.obs, site.groundM, ms, satNightWeight(sunAltAt(ms, site))).ring;
  // 관측점은 엔진이 쓰는 값 통째로(운량만이 아니라 강수 · 기온 · 밑면 · 시정까지).
  const iObs = Math.max(0, raw.findIndex((p) => p.distance === 0));
  return raw.map((p, i) => {
    if (i === iObs) return c.obs;
    const w = observerAnchorWeight(p.distance);
    const next = { low: p.low, mid: p.mid, high: p.high };
    let moved = 0;
    for (const k of BANDS) {
      const pct = p[k] ?? 0, cov = ring?.[k]?.[i]?.cover;
      const d = (1 - w) * (cov != null ? cov * 100 - pct : 0) + w * ((c.obs[k] ?? 0) - (c.raw[k] ?? 0));
      if (Math.abs(d) > 1e-6) { next[k] = clamp(pct + d, 0, 100); moved = Math.max(moved, Math.abs(d)); }
    }
    if (moved < 0.05) return p;
    return { ...p, ...next, total: totalAfterLayers(p, p.total, next.low, next.mid, next.high) };
  });
}

function correctRing(raw: CloudData[], path: CloudPathData[], ms: number): CloudData[] {
  const c = observerCorrectionAt(path, ms), b = bindings.get(path);
  return c && b ? correctRingPoints(raw, c, b.site, b.reports, getSatCloudFor(b.site.lat, b.site.lon, ms), ms) : raw;
}

/**
 * 예보 고리에 지금 받아 둔 관측을 매단 새 배열. 같은 원본 · 자리 · 관측이면 같은 배열을 돌려줍니다(화면끼리 계산을 나눠 씀).
 * 저장(캐시)에는 늘 원본을 넣으세요.
 */
export function observedPath(path: CloudPathData[], site: WeatherSite): CloudPathData[] {
  if (!path.length || !Number.isFinite(site.lat) || !Number.isFinite(site.lon)) return path;
  const raw = bindings.get(path)?.raw ?? path;
  const groundM = Number.isFinite(site.groundM) ? site.groundM : 50;
  // 자리는 0.01°(약 1 km) · 땅 높이는 10 m 칸 — GPS 가 조금 흔들릴 때마다 새 배열을 만들지 않게.
  const sig = `${site.lat.toFixed(2)},${site.lon.toFixed(2)},${Math.round(groundM / 10)}|${observationSigFor(site.lat, site.lon)}|${satCloudSigFor(site.lat, site.lon)}`;
  let made = byRaw.get(raw);
  const hit = made?.get(sig);
  if (hit) return hit;
  const out = raw.slice();
  const reports = observationsFor(site.lat, site.lon) as MetarObs[];
  bindings.set(out, { raw, site: { lat: site.lat, lon: site.lon, groundM }, reports, nearest: reports.length ? nearestStationLatest(reports) : null, memo: new Map() });
  bindWeatherCorrector(out, (wx, ms) => correctRing(wx, out, ms));
  if (!made) { made = new Map(); byRaw.set(raw, made); }
  made.set(sig, out);
  if (made.size > PER_RAW_MAX) made.delete(made.keys().next().value as string);
  return out;
}
