/**
 * pastDayWeather.ts — 달력 모달에서 과거 날짜 선택 시 해당 날짜의 대표 날씨 요약(WMO 코드 → 아이콘/라벨)을 경량 1점 조회로 가져옵니다.
 */
import { readJsonDiskCache, writeJsonDiskCache } from '../cache/jsonDiskCache';
import { localDateString } from '../localDate';
import { L3, type Language } from '../ui/i18n';
import { gridBucket } from './weatherCacheKey';
import {
  archiveFallbackOf,
  isHistoricalForbidden,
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
const MEM_PAST_WEATHER = new Map<string, PastDayWeatherSummary | null>();
const INFLIGHT_PAST_WEATHER = new Map<string, Promise<PastDayWeatherSummary | null>>();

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

  const diskHit = await readJsonDiskCache<PastDayWeatherSummary>(key);
  if (diskHit) {
    MEM_PAST_WEATHER.set(key, diskHit);
    return diskHit;
  }

  const inflight = INFLIGHT_PAST_WEATHER.get(key);
  if (inflight) return inflight;

  const task = (async (): Promise<PastDayWeatherSummary | null> => {
    const todayStr = localDateString(new Date(nowMs ?? Date.now()));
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

      const daily = data?.daily;
      const rawCode = daily?.weather_code?.[0];
      const code = typeof rawCode === 'number' && Number.isFinite(rawCode) ? rawCode : null;
      const rawMax = daily?.temperature_2m_max?.[0];
      const rawMin = daily?.temperature_2m_min?.[0];
      const tempMaxC = typeof rawMax === 'number' && Number.isFinite(rawMax) ? rawMax : null;
      const tempMinC = typeof rawMin === 'number' && Number.isFinite(rawMin) ? rawMin : null;

      let kind = wmoCodeToWeatherKind(code);
      if (!kind) {
        const snowSum = daily?.snowfall_sum?.[0];
        const precipSum = daily?.precipitation_sum?.[0];
        if (typeof snowSum === 'number' && snowSum > 0.2) kind = 'snow';
        else if (typeof precipSum === 'number' && precipSum > 0.5) kind = 'rain';
      }
      if (!kind) return null;

      const summary: PastDayWeatherSummary = {
        kind,
        weatherCode: code,
        tempMaxC,
        tempMinC,
      };
      MEM_PAST_WEATHER.set(key, summary);
      writeJsonDiskCache(key, summary, PAST_WEATHER_DISK_TTL_MS);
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
