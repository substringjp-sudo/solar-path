/**
 * sharedPlace.ts — 외부 지도 앱(구글지도 · 네이버지도 · 카카오맵 · 애플지도 · geo:) 공유 링크/텍스트 → 좌표 해석기.
 *
 * 흐름:
 *  1) Android MainActivity가 ACTION_SEND(text/plain)를 `beforeglow://share?text=...&subject=...`로 변환하거나,
 *     `geo:lat,lng` 인텐트를 그대로 전달합니다.
 *  2) URL/텍스트에서 직접 좌표(geo:, @lat,lng, !3d!4d, q=lat,lng, 네이버 Web Mercator c=x,y 등)를 먼저 추출합니다.
 *  3) 단축 URL(maps.app.goo.gl, naver.me, kko.to 등)이면 리다이렉트 최종 URL 및 메타 태그에서 좌표를 추출합니다.
 *  4) URL에 좌표가 없으면 공유 텍스트에 포함된 주소·장소명으로 `expo-location` 지오코딩 폴백을 수행합니다.
 */
import * as Location from 'expo-location';

export interface ParsedSharedPlace {
  coords?: { latitude: number; longitude: number };
  label?: string;
  shareUrl?: string;
  addressQueries: string[];
}

export interface ResolvedSharedPlace {
  location: Location.LocationObject;
  label?: string;
}

const MERCATOR_MAX = 20037508.34;

function isValidLatLon(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180 &&
    !(Math.abs(lat) < 1e-5 && Math.abs(lon) < 1e-5)
  );
}

/** Web Mercator(EPSG:3857, 네이버지도 c=x,y) 미터 좌표를 WGS84 위도/경도로 변환합니다. */
export function webMercatorToLatLon(x: number, y: number): { latitude: number; longitude: number } | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (Math.abs(x) < 100000 || Math.abs(x) > MERCATOR_MAX) return null;
  if (Math.abs(y) < 100000 || Math.abs(y) > MERCATOR_MAX) return null;
  const longitude = (x / MERCATOR_MAX) * 180;
  const latitude = (Math.atan(Math.sinh((y / MERCATOR_MAX) * Math.PI)) * 180) / Math.PI;
  return isValidLatLon(latitude, longitude) ? { latitude, longitude } : null;
}

function makeLocationObject(latitude: number, longitude: number): Location.LocationObject {
  return {
    coords: {
      latitude,
      longitude,
      altitude: 0,
      accuracy: 5,
      altitudeAccuracy: 5,
      heading: 0,
      speed: 0,
    },
    timestamp: Date.now(),
  };
}

function parseQueryParams(url: string): Record<string, string> {
  const out: Record<string, string> = {};
  const qIdx = url.indexOf('?');
  if (qIdx === -1) return out;
  const hashIdx = url.indexOf('#', qIdx);
  const raw = hashIdx === -1 ? url.slice(qIdx + 1) : url.slice(qIdx + 1, hashIdx);
  for (const pair of raw.split('&')) {
    const eq = pair.indexOf('=');
    const k = eq === -1 ? pair : pair.slice(0, eq);
    const v = eq === -1 ? '' : pair.slice(eq + 1);
    if (!k) continue;
    try {
      out[decodeURIComponent(k).toLowerCase()] = decodeURIComponent(v.replace(/\+/g, ' '));
    } catch {
      out[k.toLowerCase()] = v;
    }
  }
  return out;
}

/**
 * URL 또는 공유 텍스트에서 위도/경도를 직접 추출합니다.
 */
export function extractCoordsFromText(raw: string): { latitude: number; longitude: number } | null {
  if (!raw) return null;
  let text = raw;
  try {
    text = decodeURIComponent(raw);
  } catch {
    // 부분 인코딩 문자열은 원문 그대로 탐색
  }

  // 1) geo:lat,lng (Android 표준 지도 URI)
  const geoMatch = text.match(/geo:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i);
  if (geoMatch) {
    const lat = parseFloat(geoMatch[1]);
    const lon = parseFloat(geoMatch[2]);
    if (isValidLatLon(lat, lon)) return { latitude: lat, longitude: lon };
  }

  // 2) 구글지도 !3d{lat}!4d{lon} (정확한 핀 좌표 우선)
  const bangMatch = text.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  if (bangMatch) {
    const lat = parseFloat(bangMatch[1]);
    const lon = parseFloat(bangMatch[2]);
    if (isValidLatLon(lat, lon)) return { latitude: lat, longitude: lon };
  }

  // 3) 구글지도 / 애플지도 @lat,lon 또는 쿼리 q/ll/sll/center/p=lat,lon
  const atMatch = text.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (atMatch) {
    const lat = parseFloat(atMatch[1]);
    const lon = parseFloat(atMatch[2]);
    if (isValidLatLon(lat, lon)) return { latitude: lat, longitude: lon };
  }

  const paramPairMatch = text.match(/[?&](?:q|ll|sll|center|query|p|destination)=(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/i);
  if (paramPairMatch) {
    const lat = parseFloat(paramPairMatch[1]);
    const lon = parseFloat(paramPairMatch[2]);
    if (isValidLatLon(lat, lon)) return { latitude: lat, longitude: lon };
  }

  // 4) 네이버/카카오/일반 lat=...&lng=... 또는 y=...&x=...
  const latLngMatch = text.match(/[?&]lat=(-?\d+\.\d+)[^#\s]*?[?&](?:lng|lon)=(-?\d+\.\d+)/i)
    ?? text.match(/[?&](?:lng|lon)=(-?\d+\.\d+)[^#\s]*?[?&]lat=(-?\d+\.\d+)/i);
  if (latLngMatch) {
    const isLatFirst = /[?&]lat=/i.test(latLngMatch[0].slice(0, 6));
    const lat = parseFloat(isLatFirst ? latLngMatch[1] : latLngMatch[2]);
    const lon = parseFloat(isLatFirst ? latLngMatch[2] : latLngMatch[1]);
    if (isValidLatLon(lat, lon)) return { latitude: lat, longitude: lon };
  }

  // 5) 카카오맵 링크 /link/map/이름,lat,lon
  const kakaoLinkMatch = text.match(/\/link\/(?:map|to)\/[^,\s/]+,(-?\d+\.\d+),(-?\d+\.\d+)/i);
  if (kakaoLinkMatch) {
    const lat = parseFloat(kakaoLinkMatch[1]);
    const lon = parseFloat(kakaoLinkMatch[2]);
    if (isValidLatLon(lat, lon)) return { latitude: lat, longitude: lon };
  }

  // 6) 네이버지도 Web Mercator c=x,y,zoom,... (예: c=14135213.42,4518393.51,15,0,0,0,dh)
  const naverMercMatch = text.match(/[?&/]c=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),\d+/i);
  if (naverMercMatch) {
    const conv = webMercatorToLatLon(parseFloat(naverMercMatch[1]), parseFloat(naverMercMatch[2]));
    if (conv) return conv;
  }

  // 7) HTML/JSON 임베디드 좌표 ("lat":37.5...,"lng":126.9... 또는 "y":"37.5...","x":"126.9...")
  const jsonLatLng = text.match(/"lat(?:itude)?"\s*:\s*"?(-?\d+\.\d{3,})"?[^{}]{0,80}"(?:lng|lon|longitude)"\s*:\s*"?(-?\d+\.\d{3,})"?/i);
  if (jsonLatLng) {
    const lat = parseFloat(jsonLatLng[1]);
    const lon = parseFloat(jsonLatLng[2]);
    if (isValidLatLon(lat, lon)) return { latitude: lat, longitude: lon };
  }

  // 8) 일반 텍스트 내 좌표쌍 "37.5665, 126.9780"
  const plainPair = text.match(/(?:^|[\s(])(-?\d{1,2}\.\d{4,})\s*,\s*(-?\d{1,3}\.\d{4,})(?:$|[\s),])/);
  if (plainPair) {
    const lat = parseFloat(plainPair[1]);
    const lon = parseFloat(plainPair[2]);
    if (isValidLatLon(lat, lon)) return { latitude: lat, longitude: lon };
  }

  return null;
}

function extractShareUrl(text: string): string | undefined {
  const m = text.match(/https?:\/\/[^\s<>()]+/i);
  return m ? m[0].replace(/[.,;!?]+$/, '') : undefined;
}

function extractAddressQueries(text: string, subject?: string): { label?: string; queries: string[] } {
  const withoutUrls = text.replace(/https?:\/\/[^\s]+/gi, '').trim();
  const lines = withoutUrls
    .split(/\r?\n/)
    .map(l => l.replace(/^\[(?:네이버\s*지도|카카오맵|Google\s*지도|Google\s*Maps|TMAP)\]\s*/i, '').trim())
    .filter(l => l.length >= 2 && !/^[\d.\-,\s]+$/.test(l));

  const queries: string[] = [];
  // 네이버/카카오 공유 형식은 보통 1줄=장소명, 2줄=도로명/지번 주소 → 주소 줄을 지오코딩 최우선으로 둠
  if (lines.length >= 2) {
    queries.push(lines[1]);
    queries.push(`${lines[1]} ${lines[0]}`);
    queries.push(lines[0]);
  } else if (lines.length === 1) {
    queries.push(lines[0]);
  }
  const cleanSubj = subject?.trim();
  if (cleanSubj && cleanSubj.length >= 2 && !queries.includes(cleanSubj)) {
    queries.push(cleanSubj);
  }
  return {
    label: lines[0] ?? cleanSubj,
    queries: Array.from(new Set(queries)),
  };
}

/** 이 URL이 외부 지도 공유 또는 geo: 인텐트인지 판별합니다. */
export function isSharedPlaceUrl(url: string): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  return (
    lower.startsWith('beforeglow://share') ||
    lower.startsWith('geo:') ||
    /(?:maps\.app\.goo\.gl|goo\.gl\/maps|google\.[^/]+\/maps|naver\.me|map\.naver\.com|kko\.to|kko\.kakao\.com|map\.kakao\.com|maps\.apple\.com)/i.test(url)
  );
}

/**
 * 들어온 딥링크/공유 URL에서 즉시 파싱 가능한 좌표 · 단축 URL · 주소 후보를 추출합니다.
 */
export function parseSharedPlaceInput(url: string): ParsedSharedPlace | null {
  if (!isSharedPlaceUrl(url)) return null;

  let rawText = url;
  let subject: string | undefined;

  if (url.toLowerCase().startsWith('beforeglow://share')) {
    const params = parseQueryParams(url);
    rawText = params.text || params.url || '';
    subject = params.subject || undefined;
  } else if (url.toLowerCase().startsWith('geo:')) {
    const params = parseQueryParams(url);
    const labelMatch = params.q?.match(/\(([^)]+)\)/);
    subject = labelMatch?.[1] ?? (params.q && !extractCoordsFromText(params.q) ? params.q : undefined);
  }

  const coords = extractCoordsFromText(rawText) ?? (subject ? extractCoordsFromText(subject) : null) ?? undefined;
  const shareUrl = extractShareUrl(rawText);
  const { label, queries } = extractAddressQueries(rawText, subject);

  return {
    coords,
    label,
    shareUrl,
    addressQueries: queries,
  };
}

function extractMetaContent(html: string, key: string): string | undefined {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']`, 'i');
  const m = html.match(re);
  if (m) return m[1];
  const reRev = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${key}["']`, 'i');
  return html.match(reRev)?.[1];
}

async function resolveCoordsFromRemoteUrl(shareUrl: string): Promise<{
  coords?: { latitude: number; longitude: number };
  extraQueries: string[];
  label?: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const res = await fetch(shareUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Mobile Safari/537.36' },
    });
    const finalUrl = res.url || shareUrl;
    const fromFinalUrl = extractCoordsFromText(finalUrl);
    if (fromFinalUrl) {
      return { coords: fromFinalUrl, extraQueries: [] };
    }
    const html = (await res.text()).slice(0, 48000);
    const ogUrl = extractMetaContent(html, 'og:url');
    const ogTitle = extractMetaContent(html, 'og:title');
    const ogDesc = extractMetaContent(html, 'og:description');
    const fromHtml =
      (ogUrl ? extractCoordsFromText(ogUrl) : null) ??
      extractCoordsFromText(html);
    if (fromHtml) {
      return { coords: fromHtml, extraQueries: [], label: ogTitle };
    }
    const extraQueries = [ogDesc, ogTitle].filter((s): s is string => !!s && s.trim().length >= 2);
    return { extraQueries, label: ogTitle };
  } catch {
    return { extraQueries: [] };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 외부 지도 공유 URL/텍스트를 실제 좌표(`LocationObject`)로 비동기 해석합니다.
 */
export async function resolveSharedPlaceLocation(
  url: string,
  geocodeFn?: (query: string) => Promise<Array<{ latitude: number; longitude: number }>>,
): Promise<ResolvedSharedPlace | null> {
  const parsed = parseSharedPlaceInput(url);
  if (!parsed) return null;

  if (parsed.coords) {
    return {
      location: makeLocationObject(parsed.coords.latitude, parsed.coords.longitude),
      label: parsed.label,
    };
  }

  let label = parsed.label;
  const queries = [...parsed.addressQueries];

  if (parsed.shareUrl) {
    const remote = await resolveCoordsFromRemoteUrl(parsed.shareUrl);
    if (remote.label && !label) label = remote.label;
    if (remote.coords) {
      return {
        location: makeLocationObject(remote.coords.latitude, remote.coords.longitude),
        label,
      };
    }
    for (const q of remote.extraQueries) {
      if (!queries.includes(q)) queries.push(q);
    }
  }

  const runGeocode = geocodeFn ?? ((q: string) => Location.geocodeAsync(q));
  for (const query of queries) {
    try {
      const hits = await runGeocode(query);
      if (hits && hits.length > 0 && isValidLatLon(hits[0].latitude, hits[0].longitude)) {
        return {
          location: makeLocationObject(hits[0].latitude, hits[0].longitude),
          label: label ?? query,
        };
      }
    } catch {
      // 다음 주소 후보 시도
    }
  }

  return null;
}
