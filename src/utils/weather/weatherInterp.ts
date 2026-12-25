/** 시각 보간(단조 3차 에르미트) — weather.ts 에서 분리. */
import type { CloudData, CloudPathData, RegionalAirPoint } from './weatherTypes';
import { computeHourlySnowDepthCm } from './weatherSnow';

/**
 * Fritsch–Carlson 단조 3차 에르미트 스플라인(Monotone Cubic Hermite, C¹ 연속).
 * 정시 경계(12:00, 13:00 등)에서 기울기(1차 도함수)가 부드러운 곡선으로 이어지며,
 * 국소 구간 [min(y1, y2), max(y1, y2)] 밖으로 튀는 오버슈트가 발생하지 않습니다.
 */
const monotoneCubicHermite = (y0: number, y1: number, y2: number, y3: number, u: number): number => {
  if (u <= 0) return y1;
  if (u >= 1) return y2;
  const d0 = y1 - y0;
  const d1 = y2 - y1;
  const d2 = y3 - y2;
  const m1 = d0 * d1 > 0 ? (2 * d0 * d1) / (d0 + d1) : 0;
  const m2 = d1 * d2 > 0 ? (2 * d1 * d2) / (d1 + d2) : 0;
  const u2 = u * u;
  const u3 = u2 * u;
  return (
    (2 * u3 - 3 * u2 + 1) * y1 +
    (u3 - 2 * u2 + u) * m1 +
    (-2 * u3 + 3 * u2) * y2 +
    (u3 - u2) * m2
  );
};

/**
 * Interpolates hourly weather data for a specific time.
 */
/**
 * 위키 optimization-review D1(2026-11-26): 같은 예보 · 같은 시각의 보간을 여러 곳(볼륨 장면 · 연속 갱신 · 노을 예측 · 옛 하늘 …)이
 * 따로 부르므로, 예보 배열마다 최근 시각 몇 개의 결과를 기억합니다(값 동일 — 같은 입력의 같은 계산). 결과는 읽기 전용으로 씁니다.
 */
const INTERP_MEMO_MAX = 8;
const interpMemo = new WeakMap<CloudPathData[], Map<number, CloudData[]>>();
type PathMemo = WeakMap<CloudPathData[], Map<number, CloudData[]>>;
function memoAt(store: PathMemo, path: CloudPathData[], ms: number, compute: () => CloudData[]): CloudData[] {
  let memo = store.get(path);
  const hit = memo?.get(ms);
  if (hit) return hit;
  const out = compute();
  if (!memo) { memo = new Map(); store.set(path, memo); }
  memo.set(ms, out);
  if (memo.size > INTERP_MEMO_MAX) memo.delete(memo.keys().next().value as number);
  return out;
}

/** 그 시각의 **예보 그대로**(관측 보정 없음). 구름 엔진의 입력과 원자료 표만 씁니다 — 나머지는 `getInterpolatedWeather`. */
export const getForecastWeather = (pathData: CloudPathData[], targetTime: Date): CloudData[] => {
  if (!pathData || !Array.isArray(pathData)) return [];
  const ms = targetTime.getTime();
  return memoAt(interpMemo, pathData, ms, () => interpolateWeatherAt(pathData, ms));
};

/** 보간된 예보 고리에 관측을 합치는 함수(`observedWeather.ts` 가 매답니다 — 이 파일은 동화 코드를 모릅니다). */
export type WeatherCorrector = (forecast: CloudData[], ms: number) => CloudData[];
const correctors = new WeakMap<CloudPathData[], WeatherCorrector>();
const correctedMemo: PathMemo = new WeakMap();
export const bindWeatherCorrector = (pathData: CloudPathData[], fn: WeatherCorrector): void => { correctors.set(pathData, fn); };

/** 그 시각의 날씨. `observedPath` 로 만든 고리면 관측으로 보정된 값, 아니면 예보 그대로입니다. */
export const getInterpolatedWeather = (pathData: CloudPathData[], targetTime: Date): CloudData[] => {
  const forecast = getForecastWeather(pathData, targetTime);
  const fix = forecast.length ? correctors.get(pathData) : undefined;
  if (!fix) return forecast;
  const ms = targetTime.getTime();
  return memoAt(correctedMemo, pathData, ms, () => fix(forecast, ms));
};

/** 시각 배열에서 targetMs 를 넘지 않는 마지막 칸(앞 칸) — 예전 선형 탐색(while times[i+1] < target)과 같은 i 를 이분 탐색으로. */
export function bracketIndex(times: readonly number[], targetMs: number): number {
  let lo = 0, hi = times.length - 1;   // 답 i ∈ [0, len−1]: times[i+1] < target 인 동안 i++ 와 같음
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] < targetMs) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export const interpolateWeatherAt = (pathData: CloudPathData[], targetMs: number): CloudData[] => {
  return pathData.map(p => {
    if (!p?.hourly?.time || !p?.hourly?.high || !p?.hourly?.low) {
      return { high: 0, mid: 0, low: 0, distance: p.distance || 0, azimuthOffset: p.azimuthOffset || 0 };
    }
    // timeMs is pre-parsed at fetch time. Tolerate legacy / hand-built data
    // that only has the string `time` field by parsing on the fly.
    const times = p.hourly.timeMs ?? p.hourly.time.map(t => new Date(t).getTime());

    if (times.length === 0) {
      return { distance: p.distance || 0, azimuthOffset: p.azimuthOffset || 0, low: 0, mid: 0, high: 0 };
    }

    // Find the two nearest hours(이분 탐색 — 예전 선형 탐색과 같은 칸)
    const i = bracketIndex(times, targetMs);

    const t1 = times[i];
    const t2 = times[i + 1] || t1 + 3600000;
    const ratio = Math.max(0, Math.min(1, (targetMs - t1) / (t2 - t1)));

    const interpolateReq = (arr: number[]): number => {
      const y1 = arr[i] ?? 0;
      const y2 = arr[i + 1] ?? y1;
      const raw0 = i > 0 ? arr[i - 1] : y1;
      const raw3 = i + 2 < arr.length ? arr[i + 2] : y2;
      const y0 = raw0 != null && Number.isFinite(raw0) ? raw0 : y1;
      const y3 = raw3 != null && Number.isFinite(raw3) ? raw3 : y2;
      return monotoneCubicHermite(y0, y1, y2, y3, ratio);
    };
    const interpolateOpt = (arr?: number[]): number | undefined => {
      if (!arr) return undefined;
      const a = arr[i];
      const b = i + 1 < arr.length ? (arr[i + 1] ?? a) : a;
      if (a == null) return undefined;
      if (!Number.isFinite(a) || !Number.isFinite(b as number)) return a + ((b as number) - a) * ratio;
      const raw0 = i > 0 ? arr[i - 1] : a;
      const raw3 = i + 2 < arr.length ? arr[i + 2] : (b as number);
      const y0 = raw0 != null && Number.isFinite(raw0) ? raw0 : a;
      const y3 = raw3 != null && Number.isFinite(raw3) ? raw3 : (b as number);
      return monotoneCubicHermite(y0, a, b as number, y3, ratio);
    };

    // 외곽 고리 지점(distance > 0)은 운량 4종(low, mid, high, total)만 보유하므로 관측점 전용 변수(기압면 단면·열역학·바람·대기질·일사) 보간을 즉시 건너뜁니다.
    if (p.distance > 0) {
      return {
        distance: p.distance,
        azimuthOffset: p.azimuthOffset,
        low: interpolateReq(p.hourly.low),
        mid: interpolateReq(p.hourly.mid),
        high: interpolateReq(p.hourly.high),
        total: interpolateOpt(p.hourly.total),
      };
    }

    if (!p.hourly.snowDepthCm && p.hourly.t2mC && p.hourly.precipitation) {
      p.hourly.snowDepthCm = computeHourlySnowDepthCm(p.hourly);
    }

    return {
      distance: p.distance,
      azimuthOffset: p.azimuthOffset,
      low: interpolateReq(p.hourly.low),
      mid: interpolateReq(p.hourly.mid),
      high: interpolateReq(p.hourly.high),
      total: interpolateOpt(p.hourly.total),
      spreadLow: interpolateOpt(p.hourly.spreadLow as number[] | undefined),
      spreadMid: interpolateOpt(p.hourly.spreadMid as number[] | undefined),
      spreadHigh: interpolateOpt(p.hourly.spreadHigh as number[] | undefined),
      layerAltLowKm: interpolateOpt(p.hourly.layerAltLowKm),
      layerAltMidKm: interpolateOpt(p.hourly.layerAltMidKm),
      layerAltHighKm: interpolateOpt(p.hourly.layerAltHighKm),
      lowDeckBaseKm: interpolateOpt(p.hourly.lowDeckBaseKm),
      lowDeckTopKm: interpolateOpt(p.hourly.lowDeckTopKm),
      // 면마다 따로 시각 보간합니다. 빈 칸(NaN)은 NaN 으로 남아 소비자가 거릅니다.
      profileHeightM: p.hourly.profileHeightM?.map(a => interpolateOpt(a) ?? NaN),
      profileCoverPct: p.hourly.profileCoverPct?.map(a => interpolateOpt(a) ?? NaN),
      // §135 열역학: NaN 은 NaN 으로 보간됩니다(받지 못한 시각을 값으로 지어내지 않음). 소비자는 Number.isFinite 로 거릅니다.
      t2mC: interpolateOpt(p.hourly.t2mC),
      td2mC: interpolateOpt(p.hourly.td2mC),
      capeJkg: interpolateOpt(p.hourly.capeJkg),
      cinJkg: interpolateOpt(p.hourly.cinJkg),
      freezingLevelM: interpolateOpt(p.hourly.freezingLevelM),
      pblM: interpolateOpt(p.hourly.pblM),
      gustKmh: interpolateOpt(p.hourly.gustKmh),
      showers: interpolateOpt(p.hourly.showers),
      weatherCode: (() => {
        const arr = p.hourly.weatherCode;
        if (!arr) return undefined;
        const v = arr[ratio >= 0.5 && i + 1 < times.length ? i + 1 : i];
        return v != null && Number.isFinite(v) ? v : undefined;
      })(),
      profileTempC: p.hourly.profileTempC?.map(a => interpolateOpt(a) ?? NaN),
      profileRhPct: p.hourly.profileRhPct?.map(a => interpolateOpt(a) ?? NaN),
      visibility: interpolateOpt(p.hourly.visibility),
      humidity: interpolateOpt(p.hourly.humidity),
      pressureMsl: interpolateOpt(p.hourly.pressureMsl),
      aod550: interpolateOpt(p.hourly.aod550 as number[] | undefined),
      dust: interpolateOpt(p.hourly.dust as number[] | undefined),
      pm25: interpolateOpt(p.hourly.pm25 as number[] | undefined),
      pm10: interpolateOpt(p.hourly.pm10 as number[] | undefined),
      ozone: interpolateOpt(p.hourly.ozone as number[] | undefined),
      no2: interpolateOpt(p.hourly.no2 as number[] | undefined),
      directNormalIrradiance: interpolateOpt(p.hourly.directNormalIrradiance),
      shortwaveRadiation: interpolateOpt(p.hourly.shortwaveRadiation),
      // §160 위성 관측: 두 시각 중 하나가 없으면 보간하지 않고 없음(관측 없는 시각을 지어내지 않음)
      satDirectNormalIrradiance: interpolateOpt(p.hourly.satDirectNormalIrradiance as number[] | undefined),
      satShortwaveRadiation: interpolateOpt(p.hourly.satShortwaveRadiation as number[] | undefined),
      totalColumnWaterVapour: interpolateOpt(p.hourly.totalColumnWaterVapour),
      precipitation: interpolateOpt(p.hourly.precipitation),
      snowDepthCm: interpolateOpt(p.hourly.snowDepthCm),
      // 성분도 단조 3차 에르미트 곡선으로 매끄럽게 보간합니다.
      windULow: interpolateOpt(p.hourly.windULow),
      windVLow: interpolateOpt(p.hourly.windVLow),
      windUMid: interpolateOpt(p.hourly.windUMid),
      windVMid: interpolateOpt(p.hourly.windVMid),
      windUHigh: interpolateOpt(p.hourly.windUHigh),
      windVHigh: interpolateOpt(p.hourly.windVHigh),
      spatialThermo: p.hourly.spatialThermo?.map(a => ({
        xKm: a.xKm,
        yKm: a.yKm,
        t2mC: interpolateOpt(a.t2mC) ?? NaN,
        td2mC: interpolateOpt(a.td2mC) ?? NaN,
        t925C: interpolateOpt(a.t925C) ?? NaN,
        t850C: interpolateOpt(a.t850C) ?? NaN,
        t700C: interpolateOpt(a.t700C) ?? NaN,
        t500C: interpolateOpt(a.t500C) ?? NaN,
        rh925: interpolateOpt(a.rh925) ?? NaN,
        rh850: interpolateOpt(a.rh850) ?? NaN,
        rh700: interpolateOpt(a.rh700) ?? NaN,
        rh500: interpolateOpt(a.rh500) ?? NaN,
      })),
      regionalAir: p.hourly.regionalAir?.map(a => ({
        index: a.index, lat: a.lat, lon: a.lon, elevationM: a.elevationM,
        v: Object.fromEntries(Object.entries(a.v).map(([k, arr]) => [k, interpolateOpt(arr) ?? NaN])) as RegionalAirPoint['v'],
      })),
    };
  });
};
