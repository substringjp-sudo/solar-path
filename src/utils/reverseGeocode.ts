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

const inFlight = new Map<string, Promise<string | null>>();
const NOMINATIM_MIN_INTERVAL_MS = 1100;
let lastNominatimReqMs = 0;
let nominatimQueue: Promise<void> = Promise.resolve();

function scheduleNominatimSlot(): Promise<void> {
  const slot = nominatimQueue.then(async () => {
    const waitMs = Math.max(0, NOMINATIM_MIN_INTERVAL_MS - (Date.now() - lastNominatimReqMs));
    if (waitMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    }
    lastNominatimReqMs = Date.now();
  });
  nominatimQueue = slot.catch(() => {});
  return slot;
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

/**
 * 좌표(위도, 경도)를 친숙한 행정구역 이름으로 역지오코딩
 */
/** `language` 는 웹 캐시 분리용(utils 는 store 를 읽지 않으므로 호출하는 쪽이 넘김). */
export async function getAdministrativeAreaName(lat: number, lon: number, language?: string): Promise<string | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  // 약 1km 격자 키 (웹에서는 앱 언어별로 분리 캐시)
  const webLang = Platform.OS === 'web' ? (language || 'en') : '';
  const cacheKey = webLang ? `${lat.toFixed(2)}_${lon.toFixed(2)}_${webLang}` : `${lat.toFixed(2)}_${lon.toFixed(2)}`;
  if (cache.has(cacheKey)) {
    return cache.get(cacheKey) || null;
  }
  const diskName = await readJsonDiskCache<string>(`revgeo_v1_${cacheKey}`);
  if (diskName) {
    cache.set(cacheKey, diskName);
    return diskName;
  }

  const pending = inFlight.get(cacheKey);
  if (pending) return pending;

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
        // 2. 웹(Web) 환경 OpenStreetMap Nominatim 역지오코딩 (1 req/sec 스로틀 + 언어 반영)
        await scheduleNominatimSlot();
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&zoom=12&addressdetails=1&accept-language=${encodeURIComponent(webLang)}`;
        const res = await fetch(url);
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
      if (__DEV__) console.log('[ReverseGeocode] Failed to reverse geocode:', err);
    }
    return null;
  })();

  inFlight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlight.delete(cacheKey);
  }
}

/**
 * 행정구역 이름 실시간 연동 React Hook
 */
export function useAdministrativeArea(lat?: number, lon?: number, language?: string): string | null {
  const [areaName, setAreaName] = useState<string | null>(null);

  useEffect(() => {
    if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      setAreaName(null);
      return;
    }
    let cancelled = false;
    getAdministrativeAreaName(lat, lon, language).then((name) => {
      if (!cancelled && name) setAreaName(name);
    });
    return () => {
      cancelled = true;
    };
  }, [lat, lon, language]);

  return areaName;
}
