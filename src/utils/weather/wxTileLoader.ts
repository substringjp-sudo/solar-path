/**
 * wxTileLoader.ts — Cloudflare R2 의 WX1 기상 타일(manifest.json + *.wx1)을 읽어
 * fetchDayWeatherRing() 이 그대로 쓸 수 있는 CloudPathData[] 로 반환하는 로더.
 *
 * ⚠ 기본 끔(`EXPO_PUBLIC_WX_TILES=1` 일 때만 읽음). 지금 타일은 UTC 00~23시만 담고 관측지 시간대를 모릅니다. 앱의 하루는
 * 관측지 현지 00~24시라서(한국은 09시간 어긋남), 이대로 읽으면 시계 · 일출몰이 UTC 로 바뀝니다. 현지 하루를 덮는 타일과
 * 시간대를 갖추기 전에는 켜지 않습니다.
 *
 * 안전장치:
 *  - EXPO_PUBLIC_WX_MANIFEST_URL 이 미설정이면 즉시 null 반환(네트워크 호출 0, 기존 동작 그대로).
 *  - 요청 날짜가 manifest.date 와 다르거나 좌표가 타일 범위 밖이면 null 반환(기존 Open-Meteo 폴백).
 *  - Node 하네스 호환을 위해 expo-modules-core 에 의존하지 않는 fflate gunzipSync 를 기본으로 씁니다.
 */

import { gunzipSync } from 'fflate';
import { fetchWithTimeout } from './weatherFetch';
import { decodeWxTile, type WxTile } from './wxTileDecoder';
import { buildWeatherRingFromWxTiles } from './wxTileAdapter';
import type { CloudPathData } from './weatherTypes';

const MANIFEST_TTL_MS = 5 * 60 * 1000;
const TILE_MEM_TTL_MS = 30 * 60 * 1000;
const MAX_TILE_CACHE = 12;

interface WxTierManifest {
  originLat?: number;
  originLon?: number;
  resDeg: number;
  tileDeg: number;
  nx: number;
  ny: number;
  hours: number;
  varCount: number;
  gzip?: boolean;
  pathTemplate: string;
}

interface WxManifest {
  format: string;
  version: number;
  latestRun: string;
  date: string;
  tiers: {
    sfc?: WxTierManifest;
    '3d'?: WxTierManifest;
    aq?: WxTierManifest;
  };
}

let manifestCache: { url: string; data: WxManifest; time: number } | null = null;
const tileCache = new Map<string, { tile: WxTile; time: number }>();

function getManifestUrl(): string | null {
  const raw = typeof process !== 'undefined' ? process.env.EXPO_PUBLIC_WX_MANIFEST_URL?.trim() : '';
  return raw ? raw : null;
}

function resolveBaseUrl(manifestUrl: string): string {
  const idx = manifestUrl.lastIndexOf('/');
  return idx >= 0 ? manifestUrl.slice(0, idx + 1) : manifestUrl;
}

function setTileCache(key: string, tile: WxTile): void {
  if (tileCache.has(key)) tileCache.delete(key);
  tileCache.set(key, { tile, time: Date.now() });
  while (tileCache.size > MAX_TILE_CACHE) {
    const oldest = tileCache.keys().next().value;
    if (oldest !== undefined) tileCache.delete(oldest);
    else break;
  }
}

async function fetchManifest(manifestUrl: string, signal?: AbortSignal): Promise<WxManifest | null> {
  if (manifestCache && manifestCache.url === manifestUrl && Date.now() - manifestCache.time < MANIFEST_TTL_MS) {
    return manifestCache.data;
  }
  try {
    const res = await fetchWithTimeout(manifestUrl, { signal }, 4000);
    if (!res.ok) return null;
    const data = (await res.json()) as WxManifest;
    if (!data || data.format !== 'WX1' || data.version !== 1 || !data.latestRun || !data.tiers?.sfc) {
      return null;
    }
    manifestCache = { url: manifestUrl, data, time: Date.now() };
    return data;
  } catch {
    return null;
  }
}

function expandTilePath(template: string, run: string, date: string, latMin: number, lonMin: number): string {
  return template
    .replace('{run}', encodeURIComponent(run))
    .replace('{date}', date)
    .replace('{latMin}', String(Math.round(latMin)))
    .replace('{lonMin}', String(Math.round(lonMin)));
}

function isInsideTileBounds(tile: WxTile, lat: number, lon: number): boolean {
  const { latMin, lonMin, nx, ny, resDeg } = tile.header;
  const latMax = latMin + (ny - 1) * resDeg;
  const lonMax = lonMin + (nx - 1) * resDeg;
  return lat >= latMin && lat <= latMax && lon >= lonMin && lon <= lonMax;
}

async function fetchOneTile(
  baseUrl: string,
  tierMeta: WxTierManifest,
  run: string,
  date: string,
  latMin: number,
  lonMin: number,
  signal?: AbortSignal,
): Promise<WxTile | null> {
  const rel = expandTilePath(tierMeta.pathTemplate, run, date, latMin, lonMin);
  const url = `${baseUrl}${rel}`;
  const hit = tileCache.get(url);
  if (hit && Date.now() - hit.time < TILE_MEM_TTL_MS) return hit.tile;

  try {
    const res = await fetchWithTimeout(url, { signal }, 6000);
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    const raw = buf.byteLength >= 2 && buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf;
    const tile = decodeWxTile(raw);
    setTileCache(url, tile);
    return tile;
  } catch {
    return null;
  }
}

/**
 * R2 의 WX1 타일에서 하루치 링(CloudPathData[])을 읽어옵니다.
 * 환경변수 미설정, 날짜 불일치, 커버리지 밖, 네트워크/디코딩 실패 시 null 을 반환해
 * 호출부가 기존 Open-Meteo API 경로로 자연스럽게 폴백하게 합니다.
 */
export async function tryFetchWx1WeatherRing(
  lat: number,
  lon: number,
  dateStr: string,
  signal?: AbortSignal,
): Promise<CloudPathData[] | null> {
  if (process.env.EXPO_PUBLIC_WX_TILES !== '1') return null;
  const manifestUrl = getManifestUrl();
  if (!manifestUrl) return null;

  const manifest = await fetchManifest(manifestUrl, signal);
  if (!manifest || manifest.date !== dateStr || !manifest.tiers.sfc) return null;

  const sfcMeta = manifest.tiers.sfc;
  const baseUrl = resolveBaseUrl(manifestUrl);
  const tileDeg = sfcMeta.tileDeg || 8;
  const originLat = sfcMeta.originLat ?? 0;
  const originLon = sfcMeta.originLon ?? 0;
  const latMin = originLat + Math.floor((lat - originLat) / tileDeg) * tileDeg;
  const lonMin = originLon + Math.floor((lon - originLon) / tileDeg) * tileDeg;

  const [sfc, threed, aq] = await Promise.all([
    fetchOneTile(baseUrl, sfcMeta, manifest.latestRun, dateStr, latMin, lonMin, signal),
    manifest.tiers['3d']
      ? fetchOneTile(baseUrl, manifest.tiers['3d'], manifest.latestRun, dateStr, latMin, lonMin, signal)
      : Promise.resolve(null),
    manifest.tiers.aq
      ? fetchOneTile(baseUrl, manifest.tiers.aq, manifest.latestRun, dateStr, latMin, lonMin, signal)
      : Promise.resolve(null),
  ]);

  if (!sfc || !isInsideTileBounds(sfc, lat, lon)) return null;
  return buildWeatherRingFromWxTiles({ sfc, threed, aq }, lat, lon);
}
