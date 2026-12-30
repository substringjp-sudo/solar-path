import { useState, useEffect } from 'react';
import { Platform } from 'react-native';
import * as Location from 'expo-location';
import { readJsonDiskCache, writeJsonDiskCache } from './cache/jsonDiskCache';

const cache = new Map<string, string>();
const REVGEO_TTL_MS = 30 * 86400_000;

/** 한국 주요 시/도 축약 매핑 */
const SHORT_REGION: Record<string, string> = {
  '서울특별시': '서울',
  '부산광역시': '부산',
  '대구광역시': '대구',
  '인천광역시': '인천',
  '광주광역시': '광주',
  '대전광역시': '대전',
  '울산광역시': '울산',
  '세종특별자치시': '세종',
  '제주특별자치도': '제주',
  '경기도': '경기',
  '강원특별자치도': '강원',
  '강원도': '강원',
  '충청북도': '충북',
  '충청남도': '충남',
  '전라북도': '전북',
  '전북특별자치도': '전북',
  '전라남도': '전남',
  '경상북도': '경북',
  '경상남도': '경남',
};

function formatAddress(addr: Location.LocationGeocodedAddress): string {
  const isKorea = addr.country === '대한민국' || addr.country === 'South Korea' || addr.isoCountryCode === 'KR';

  if (isKorea) {
    const rawRegion = addr.region || '';
    const region = SHORT_REGION[rawRegion] || rawRegion.replace(/(특별시|광역시|특별자치시|특별자치도|도)$/, '');
    const city = (addr.city || addr.subregion || '').replace(/(시|군|구)$/, (m) => m === '구' ? '구' : '');
    const district = addr.district || '';

    // 서울 + 강남구 -> 서울 강남구
    if (region === '서울' && district) return `서울 ${district}`;
    // 경기 + 성남시 + 분당구 -> 성남 분당구
    if (city && district && district.endsWith('구')) return `${city} ${district}`;
    if (region && district) return `${region} ${district}`;
    if (city && district) return `${city} ${district}`;
    if (city) return city;
    if (district) return district;
    if (region) return region;
  }

  // 해외 (도시, 국가 코드 등)
  if (addr.city && addr.country) {
    return `${addr.city}`;
  }
  return addr.city || addr.district || addr.region || addr.country || '';
}

interface InFlightEntry {
  promise: Promise<string | null>;
  ctrl: AbortController;
  refs: number;
  fetchStarted: boolean;
  abortTimer: ReturnType<typeof setTimeout> | null;
}

interface NominatimWaiter {
  resolve: (granted: boolean) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

const inFlight = new Map<string, InFlightEntry>();
const NOMINATIM_MIN_INTERVAL_MS = 1050;
let lastNominatimReqMs = 0;
let nominatimTimer: ReturnType<typeof setTimeout> | null = null;
const nominatimWaiters: NominatimWaiter[] = [];

function pumpNominatimQueue(): void {
  if (nominatimTimer !== null) return;
  while (nominatimWaiters.length > 0) {
    const next = nominatimWaiters[0];
    if (next.signal?.aborted) {
      nominatimWaiters.shift();
      if (next.onAbort) next.signal.removeEventListener('abort', next.onAbort);
      next.resolve(false);
      continue;
    }
    const waitMs = Math.max(0, NOMINATIM_MIN_INTERVAL_MS - (Date.now() - lastNominatimReqMs));
    if (waitMs > 0) {
      nominatimTimer = setTimeout(() => {
        nominatimTimer = null;
        pumpNominatimQueue();
      }, waitMs);
      return;
    }
    nominatimWaiters.shift();
    if (next.onAbort && next.signal) next.signal.removeEventListener('abort', next.onAbort);
    lastNominatimReqMs = Date.now();
    next.resolve(true);
  }
}

/** 취소 가능한 Nominatim 1 req/sec 슬롯 — 취소된 구 좌표는 슬롯·대기 시간을 소모하지 않고 즉시 탈출 */
function scheduleNominatimSlot(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const waiter: NominatimWaiter = { resolve, signal };
    if (signal) {
      const onAbort = () => {
        const idx = nominatimWaiters.indexOf(waiter);
        if (idx >= 0) nominatimWaiters.splice(idx, 1);
        resolve(false);
      };
      waiter.onAbort = onAbort;
      signal.addEventListener('abort', onAbort, { once: true });
    }
    nominatimWaiters.push(waiter);
    pumpNominatimQueue();
  });
}

interface NominatimAddress {
  country?: string;
  country_code?: string;
  province?: string;
  state?: string;
  city?: string;
  county?: string;
  municipality?: string;
  borough?: string;
  city_district?: string;
  suburb?: string;
  town?: string;
  village?: string;
}

function formatNominatimAddress(data: { address?: NominatimAddress; name?: string } | null): string {
  const addr = data?.address;
  if (!addr) return '';
  const isoCountryCode = (addr.country_code || '').toUpperCase();
  const isMetroCity = Boolean(addr.city && /(특별시|광역시|특별자치시|특별자치도)$/.test(addr.city));

  if (isoCountryCode === 'KR') {
    const region = addr.province || addr.state || (isMetroCity ? addr.city : '') || '';
    const city = isMetroCity ? '' : (addr.city || addr.county || '');
    const district = addr.borough || addr.city_district || addr.suburb || addr.town || addr.village || '';
    return formatAddress({
      country: addr.country ?? null,
      isoCountryCode,
      region: region || null,
      city: city || null,
      subregion: addr.county ?? null,
      district: district || null,
      name: null,
      street: null,
      streetNumber: null,
      postalCode: null,
      timezone: null,
      formattedAddress: null,
    });
  }

  return addr.city || addr.town || addr.village || addr.municipality || addr.county || addr.state || addr.country || data?.name || '';
}

function revGeoCacheKey(lat: number, lon: number, language?: string): string {
  const webLang = Platform.OS === 'web' ? (language || 'en') : '';
  return webLang ? `${lat.toFixed(2)}_${lon.toFixed(2)}_${webLang}` : `${lat.toFixed(2)}_${lon.toFixed(2)}`;
}

/** 메모리 캐시 동기 조회 (캐시 히트 시 0 ms 즉시 표시) */
export function peekAdministrativeAreaName(lat?: number, lon?: number, language?: string): string | null {
  if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return cache.get(revGeoCacheKey(lat, lon, language)) ?? null;
}

/**
 * 좌표(위도, 경도)를 친숙한 행정구역 이름으로 역지오코딩
 * `language` 는 웹 캐시 분리용(utils 는 store 를 읽지 않으므로 호출하는 쪽이 넘김).
 */
export async function getAdministrativeAreaName(
  lat: number,
  lon: number,
  language?: string,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || signal?.aborted) return null;

  // 약 1km 격자 키 (웹에서는 앱 언어별로 분리 캐시)
  const webLang = Platform.OS === 'web' ? (language || 'en') : '';
  const cacheKey = revGeoCacheKey(lat, lon, language);
  if (cache.has(cacheKey)) {
    return cache.get(cacheKey) || null;
  }
  const diskName = await readJsonDiskCache<string>(`revgeo_v1_${cacheKey}`);
  if (diskName) {
    cache.set(cacheKey, diskName);
    return diskName;
  }
  if (signal?.aborted) return null;

  let entry = inFlight.get(cacheKey);
  if (!entry) {
    const ctrl = new AbortController();
    const created: InFlightEntry = {
      promise: Promise.resolve(null),
      ctrl,
      refs: 0,
      fetchStarted: false,
      abortTimer: null,
    };
    const task = (async (): Promise<string | null> => {
      try {
        // 1. 네이티브 OS 지오코더 (iOS CoreLocation / Android Geocoder)
        if (Platform.OS !== 'web') {
          const results = await Location.reverseGeocodeAsync({ latitude: lat, longitude: lon });
          if (results && results.length > 0) {
            const name = formatAddress(results[0]);
            if (name) {
              cache.set(cacheKey, name);
              writeJsonDiskCache(`revgeo_v1_${cacheKey}`, name, REVGEO_TTL_MS);
              return name;
            }
          }
        } else {
          // 2. 웹(Web) 환경 OpenStreetMap Nominatim 역지오코딩 (취소 가능한 1 req/sec 스로틀 + 언어 반영)
          const granted = await scheduleNominatimSlot(ctrl.signal);
          if (!granted || ctrl.signal.aborted) return null;
          created.fetchStarted = true;
          const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&zoom=12&addressdetails=1&accept-language=${encodeURIComponent(webLang)}`;
          const res = await fetch(url, { signal: ctrl.signal });
          if (res.ok) {
            const data = await res.json();
            const name = formatNominatimAddress(data);
            if (name) {
              cache.set(cacheKey, name);
              writeJsonDiskCache(`revgeo_v1_${cacheKey}`, name, REVGEO_TTL_MS);
              return name;
            }
          }
        }
      } catch (err) {
        if (!ctrl.signal.aborted && __DEV__) {
          console.log('[ReverseGeocode] Failed to reverse geocode:', err);
        }
      }
      return null;
    })();

    created.promise = task;
    entry = created;
    inFlight.set(cacheKey, created);
    void task.finally(() => {
      if (created.abortTimer) clearTimeout(created.abortTimer);
      if (inFlight.get(cacheKey) === created) inFlight.delete(cacheKey);
    });
  }

  // 참조 카운트로 공유: 대기열 단계는 즉시 취소, 이미 발송된 fetch는 MapPicker→AppHeader 인계 유예(200ms) 후 중단
  const shared = entry;
  if (shared.abortTimer) {
    clearTimeout(shared.abortTimer);
    shared.abortTimer = null;
  }
  shared.refs += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    shared.refs = Math.max(0, shared.refs - 1);
    if (shared.refs === 0) {
      if (!shared.fetchStarted) {
        shared.ctrl.abort();
      } else if (!shared.abortTimer) {
        shared.abortTimer = setTimeout(() => {
          shared.abortTimer = null;
          if (shared.refs === 0) shared.ctrl.abort();
        }, 200);
      }
    }
  };
  if (signal) {
    if (signal.aborted) {
      release();
      return null;
    }
    signal.addEventListener('abort', release, { once: true });
  }
  try {
    return await shared.promise;
  } finally {
    if (signal) signal.removeEventListener('abort', release);
    release();
  }
}

export interface UseAdministrativeAreaOptions {
  /** 웹 환경에서 빠른 좌표 변경을 묶는 디바운스(ms). 캐시 히트 시에는 지연 없이 즉시 반환 */
  debounceMs?: number;
}

/**
 * 행정구역 이름 실시간 연동 React Hook
 */
export function useAdministrativeArea(
  lat?: number,
  lon?: number,
  language?: string,
  opts?: UseAdministrativeAreaOptions,
): string | null {
  const valid = lat != null && lon != null && Number.isFinite(lat) && Number.isFinite(lon);
  const gridKey = valid ? revGeoCacheKey(lat!, lon!, language) : '';
  const debounceMs = opts?.debounceMs ?? (Platform.OS === 'web' ? 120 : 0);

  const [areaName, setAreaName] = useState<string | null>(() =>
    valid ? peekAdministrativeAreaName(lat, lon, language) : null,
  );

  useEffect(() => {
    if (!valid) {
      setAreaName(null);
      return undefined;
    }
    const cached = peekAdministrativeAreaName(lat, lon, language);
    if (cached) {
      setAreaName(cached);
      return undefined;
    }
    // 다른 격자(새 행정구역 후보)로 이동하면 이전 도시 잔상을 즉시 비우고 새 이름을 조회
    setAreaName(null);
    let cancelled = false;
    const ctrl = new AbortController();
    const run = () => {
      void getAdministrativeAreaName(lat!, lon!, language, ctrl.signal).then((name) => {
        if (!cancelled && name) setAreaName(name);
      });
    };
    if (debounceMs > 0) {
      const timer = setTimeout(run, debounceMs);
      return () => {
        cancelled = true;
        clearTimeout(timer);
        ctrl.abort();
      };
    }
    run();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [gridKey, debounceMs]);

  return areaName;
}
