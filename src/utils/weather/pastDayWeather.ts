/**
 * pastDayWeather.ts — 달력 모달에서 과거·예보 날짜의 대표 날씨 요약(WMO 코드 → 아이콘/라벨)을 경량 1점 일괄 조회로 가져옵니다.
 */
import { FORECAST_DAYS } from '../time/timeBar';
import { readJsonDiskCache, writeJsonDiskCache } from '../cache/jsonDiskCache';
import { localDateString } from '../localDate';
import { L3, type Language } from '../ui/i18n';
import { gridBucket } from './weatherCacheKey';
import {
  archiveFallbackOf,
  isHistoricalForbidden,
  leadDaysBetween,
  setHistoricalForbidden,
  weatherSourceFor,
  type WeatherSource,
} from './weatherSource';

export type PastWeatherKind =
  | 'clear'
  | 'partly_cloudy'
  | 'cloudy'
  | 'fog'
  | 'rain'
  | 'snow'
  | 'storm';

export interface PastDayWeatherSummary {
  kind: PastWeatherKind;
  weatherCode: number | null;
  tempMaxC: number | null;
  tempMinC: number | null;
}

const PAST_WEATHER_DISK_TTL_MS = 7 * 24 * 3600_000;
const MAX_PAST_WEATHER_CACHE = 365;
const MEM_PAST_WEATHER = new Map<string, PastDayWeatherSummary | null>();
function setPastWeatherCache(key: string, val: PastDayWeatherSummary | null): void {
  if (MEM_PAST_WEATHER.has(key)) MEM_PAST_WEATHER.delete(key);
  MEM_PAST_WEATHER.set(key, val);
  while (MEM_PAST_WEATHER.size > MAX_PAST_WEATHER_CACHE) {
    const oldest = MEM_PAST_WEATHER.keys().next().value;
    if (oldest !== undefined) MEM_PAST_WEATHER.delete(oldest);
    else break;
  }
}
const INFLIGHT_PAST_WEATHER = new Map<string, Promise<PastDayWeatherSummary | null>>();
const INFLIGHT_RANGE_WEATHER = new Map<string, Promise<Record<string, PastDayWeatherSummary | null>>>();

export function wmoCodeToWeatherKind(code: number | null | undefined): PastWeatherKind | null {
  if (code == null || !Number.isFinite(code)) return null;
  if (code === 0 || code === 1) return 'clear';
  if (code === 2) return 'partly_cloudy';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if ((code >= 71 && code <= 77) || (code >= 85 && code <= 86)) return 'snow';
  if (code >= 95 && code <= 99) return 'storm';
  return 'cloudy';
}

export function pastWeatherLabel(kind: PastWeatherKind, language: Language): string {
  switch (kind) {
    case 'clear':
      return L3(language, '맑음', 'Clear', '晴れ');
    case 'partly_cloudy':
      return L3(language, '구름조금', 'Partly Cloudy', '晴れ時々曇り');
    case 'cloudy':
      return L3(language, '흐림', 'Cloudy', '曇り');
    case 'fog':
      return L3(language, '안개', 'Fog', '霧');
    case 'rain':
      return L3(language, '비', 'Rain', '雨');
    case 'snow':
      return L3(language, '눈', 'Snow', '雪');
    case 'storm':
      return L3(language, '뇌우', 'Storm', '雷雨');
  }
}

function cacheKeyOf(lat: number, lon: number, dateStr: string): string {
  return `past_wx_v1_${gridBucket(lat, lon)}_${dateStr}`;
}

export function getCachedPastDayWeatherSummary(
  lat: number,
  lon: number,
  dateStr: string,
): PastDayWeatherSummary | null | undefined {
  return MEM_PAST_WEATHER.get(cacheKeyOf(lat, lon, dateStr));
}

async function fetchJsonWithTimeout(url: string, signal?: AbortSignal, timeoutMs = 6000): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(id);
      controller.abort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(id);
    signal?.removeEventListener('abort', onAbort);
  }
}

function parseDailyItem(daily: any, idx: number): PastDayWeatherSummary | null {
  const rawCode = daily?.weather_code?.[idx];
  const code = typeof rawCode === 'number' && Number.isFinite(rawCode) ? rawCode : null;
  const rawMax = daily?.temperature_2m_max?.[idx];
  const rawMin = daily?.temperature_2m_min?.[idx];
  const tempMaxC = typeof rawMax === 'number' && Number.isFinite(rawMax) ? rawMax : null;
  const tempMinC = typeof rawMin === 'number' && Number.isFinite(rawMin) ? rawMin : null;

  let kind = wmoCodeToWeatherKind(code);
  if (!kind) {
    const snowSum = daily?.snowfall_sum?.[idx];
    const precipSum = daily?.precipitation_sum?.[idx];
    if (typeof snowSum === 'number' && snowSum > 0.2) kind = 'snow';
    else if (typeof precipSum === 'number' && precipSum > 0.5) kind = 'rain';
  }
  if (!kind) return null;

  return {
    kind,
    weatherCode: code,
    tempMaxC,
    tempMinC,
  };
}

export async function fetchPastDayWeatherSummary(
  lat: number,
  lon: number,
  dateStr: string,
  signal?: AbortSignal,
  nowMs?: number,
): Promise<PastDayWeatherSummary | null> {
  const key = cacheKeyOf(lat, lon, dateStr);
  if (MEM_PAST_WEATHER.has(key)) {
    return MEM_PAST_WEATHER.get(key) ?? null;
  }

  const todayStr = localDateString(new Date(nowMs ?? Date.now()));
  const lead = leadDaysBetween(dateStr, todayStr);
  if (lead < 0) {
    const diskHit = await readJsonDiskCache<PastDayWeatherSummary>(key);
    if (diskHit) {
      setPastWeatherCache(key, diskHit);
      return diskHit;
    }
  }

  const inflight = INFLIGHT_PAST_WEATHER.get(key);
  if (inflight) return inflight;

  const task = (async (): Promise<PastDayWeatherSummary | null> => {
    let src = weatherSourceFor(dateStr, todayStr, 'point', {
      historicalForbidden: isHistoricalForbidden(),
    });
    const urlFor = (sr: WeatherSource) =>
      `${sr.baseUrl}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum` +
      `&start_date=${dateStr}&end_date=${dateStr}&timezone=auto${sr.modelParam}`;

    try {
      let res = await fetchJsonWithTimeout(urlFor(src), signal);
      if (res.status === 403 && src.origin.startsWith('historical')) {
        setHistoricalForbidden(true);
        src = archiveFallbackOf(src);
        res = await fetchJsonWithTimeout(urlFor(src), signal);
      }
      if (!res.ok) return null;

      const data = await res.json();
      if (data?.error) return null;

      const summary = parseDailyItem(data?.daily, 0);
      if (!summary) return null;

      setPastWeatherCache(key, summary);
      if (lead < 0) {
        writeJsonDiskCache(key, summary, PAST_WEATHER_DISK_TTL_MS);
      }
      return summary;
    } catch {
      return null;
    } finally {
      INFLIGHT_PAST_WEATHER.delete(key);
    }
  })();

  INFLIGHT_PAST_WEATHER.set(key, task);
  return task;
}

/**
 * 달력 한 달/그리드 등 여러 날짜의 대표 날씨 요약을 자료원별 최소 요청(보통 1~2회)으로 일괄 조회합니다.
 */
export async function fetchDateRangeWeatherSummaries(
  lat: number,
  lon: number,
  dateStrings: readonly string[],
  signal?: AbortSignal,
  nowMs?: number,
): Promise<Record<string, PastDayWeatherSummary | null>> {
  const out: Record<string, PastDayWeatherSummary | null> = {};
  if (dateStrings.length === 0) return out;

  const todayStr = localDateString(new Date(nowMs ?? Date.now()));
  const missing: string[] = [];

  for (const d of dateStrings) {
    if (d < '1940-01-01') continue;
    const lead = leadDaysBetween(d, todayStr);
    if (lead > FORECAST_DAYS - 1) continue;
    const key = cacheKeyOf(lat, lon, d);
    if (MEM_PAST_WEATHER.has(key)) {
      out[d] = MEM_PAST_WEATHER.get(key) ?? null;
    } else {
      missing.push(d);
    }
  }

  if (missing.length === 0) return out;

  const stillMissing: string[] = [];
  await Promise.all(
    missing.map(async (d) => {
      const lead = leadDaysBetween(d, todayStr);
      if (lead < 0) {
        const key = cacheKeyOf(lat, lon, d);
        const diskHit = await readJsonDiskCache<PastDayWeatherSummary>(key);
        if (diskHit) {
          setPastWeatherCache(key, diskHit);
          out[d] = diskHit;
          return;
        }
      }
      stillMissing.push(d);
    }),
  );

  if (stillMissing.length === 0 || signal?.aborted) return out;

  const groups = new Map<string, { src: WeatherSource; dates: string[] }>();
  for (const d of stillMissing) {
    const src = weatherSourceFor(d, todayStr, 'point', {
      historicalForbidden: isHistoricalForbidden(),
    });
    const g = groups.get(src.origin);
    if (g) g.dates.push(d);
    else groups.set(src.origin, { src, dates: [d] });
  }

  await Promise.all(
    Array.from(groups.values()).map(async ({ src, dates }) => {
      dates.sort();
      const minDate = dates[0];
      const maxDate = dates[dates.length - 1];
      const rangeKey = `${gridBucket(lat, lon)}_${src.origin}_${minDate}_${maxDate}`;

      let job = INFLIGHT_RANGE_WEATHER.get(rangeKey);
      if (!job) {
        job = (async (): Promise<Record<string, PastDayWeatherSummary | null>> => {
          const batchOut: Record<string, PastDayWeatherSummary | null> = {};
          let curSrc = src;
          const urlFor = (sr: WeatherSource) =>
            `${sr.baseUrl}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
            `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum` +
            `&start_date=${minDate}&end_date=${maxDate}&timezone=auto${sr.modelParam}`;

          try {
            let res = await fetchJsonWithTimeout(urlFor(curSrc), signal, 8000);
            if (res.status === 403 && curSrc.origin.startsWith('historical')) {
              setHistoricalForbidden(true);
              curSrc = archiveFallbackOf(curSrc);
              res = await fetchJsonWithTimeout(urlFor(curSrc), signal, 8000);
            }
            if (!res.ok) return batchOut;

            const data = await res.json();
            if (data?.error) return batchOut;

            const daily = data?.daily;
            const times: string[] = Array.isArray(daily?.time) ? daily.time : [];
            for (let i = 0; i < times.length; i++) {
              const d = times[i];
              const summary = parseDailyItem(daily, i);
              batchOut[d] = summary;
              const k = cacheKeyOf(lat, lon, d);
              setPastWeatherCache(k, summary);
              if (summary && leadDaysBetween(d, todayStr) < 0) {
                writeJsonDiskCache(k, summary, PAST_WEATHER_DISK_TTL_MS);
              }
            }
            return batchOut;
          } catch {
            return batchOut;
          } finally {
            INFLIGHT_RANGE_WEATHER.delete(rangeKey);
          }
        })();
        INFLIGHT_RANGE_WEATHER.set(rangeKey, job);
      }

      const resMap = await job;
      for (const d of dates) {
        if (d in resMap) out[d] = resMap[d];
      }
    }),
  );

  return out;
}
