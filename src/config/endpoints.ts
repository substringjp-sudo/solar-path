/**
 * endpoints.ts — 플랫폼별 외부 API 엔드포인트 해석기.
 *
 * - 모바일(Android/iOS): CORS 제약이 없으므로 외부 기상·위성·지도 API 를 직접 호출합니다.
 * - 웹 브라우저: 브라우저 CORS 에 막히거나 CDN 공유 캐시 이점이 큰 API(METAR · Himawari · Overpass)를
 *   Firebase Hosting `/api/*` 프록시(Cloud Functions `apiProxy`)로 우회합니다.
 * - 로컬 웹 개발(`npx expo start --web`)에서는 `EXPO_PUBLIC_API_BASE_URL` 로 배포된 프록시나 에뮬레이터 주소를 지정할 수 있습니다.
 *
 * ⚠ `utils/` 계층에서도 불러쓰므로 `react-native` 를 import 하지 않고 `isBrowserRuntime()` 으로 웹 환경을 판별합니다.
 */
import { isBrowserRuntime } from '../utils/browserRuntime';

const DIRECT_METAR_BASE = 'https://aviationweather.gov/api/data/metar';
const DIRECT_HIMAWARI_BASE = 'https://www.jma.go.jp/bosai/himawari/data/satimg';
const DIRECT_OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
] as const;

export function isWebBrowserRuntime(): boolean {
  return isBrowserRuntime();
}

function getWebApiBase(): string {
  const envBase =
    typeof process !== 'undefined' && process.env
      ? process.env.EXPO_PUBLIC_API_BASE_URL
      : undefined;
  return envBase ? envBase.replace(/\/+$/, '') : '';
}

/** 공항 METAR 조회 URL (웹은 `/api/metar` 프록시 경유) */
export function buildMetarUrl(bbox: string, hours = 6): string {
  const qs = `bbox=${bbox}&format=json&hours=${hours}`;
  if (isWebBrowserRuntime()) {
    return `${getWebApiBase()}/api/metar?${qs}`;
  }
  return `${DIRECT_METAR_BASE}?${qs}`;
}

/** 기상청(JMA) Himawari 위성 타일 기준 URL (웹은 `/api/himawari` 프록시 경유) */
export function getHimawariBaseUrl(): string {
  if (isWebBrowserRuntime()) {
    return `${getWebApiBase()}/api/himawari`;
  }
  return DIRECT_HIMAWARI_BASE;
}

/** 천리안 2A 일사(중계 서버 전용 — 기상청 인증키가 서버에만 있어 앱도 서버에 물음). 0.05° 칸으로 맞춰 같은 동네는 저장된 답을 나눠 씀 */
export function buildGk2aUrl(lat: number, lon: number, dateStr: string): string {
  const base = isWebBrowserRuntime() ? getWebApiBase() : getWebApiBase() || 'https://forescape-web.web.app';
  const g = (v: number) => (Math.round(v * 20) / 20).toFixed(2);
  return `${base}/api/gk2a?lat=${g(lat)}&lon=${g(lon)}&day=${dateStr.replace(/-/g, '')}`;
}

/** Overpass API 후보 목록 (웹은 `/api/overpass` 프록시를 1순위로 시도 후 직접 미러 폴백) */
export function getOverpassUrls(): readonly string[] {
  if (isWebBrowserRuntime()) {
    return [`${getWebApiBase()}/api/overpass`, ...DIRECT_OVERPASS_URLS];
  }
  return DIRECT_OVERPASS_URLS;
}

/** 단일 Overpass 엔드포인트 (수계 마스크 등 경량 조회용) */
export function getOverpassPrimaryUrl(): string {
  if (isWebBrowserRuntime()) {
    return `${getWebApiBase()}/api/overpass`;
  }
  return DIRECT_OVERPASS_URLS[0];
}
