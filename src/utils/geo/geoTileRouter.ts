/**
 * geoTileRouter.ts — 국가·권역별 자체 호스팅 PMTiles(건물/도로 MVT · 지형 DEM) 라우터.
 *
 * - `EXPO_PUBLIC_GEO_MANIFEST_URL` 환경변수(Firebase Storage / Firebase Hosting / Cloudflare R2 등
 *   표준 HTTP URL)가 설정되어 있으면 `manifest.json`을 한 번 읽어 권역별 `.pmtiles` 목록을 캐시합니다.
 * - 요청 타일 `(z, x, y)`이 등록된 권역 bbox·줌 범위에 걸리면 PMTiles HTTP Range 요청으로 먼저 읽고,
 *   범위 밖이거나 오류·미설정 시 `null`을 반환해 기존 글로벌 소스(OpenFreeMap / AWS Terrarium)로 자동 폴백합니다.
 */
import { PMTiles } from 'pmtiles';
import { riversOn } from '../terrain/riverTrial';

export type GeoTileKind = 'mvt' | 'dem' | 'satellite' | 'landcover' | 'dem-rivers';

export interface GeoTileLayerEntry {
  id: string;
  kind: GeoTileKind;
  /** 절대 URL 또는 manifest.json 기준 상대 경로(예: "./kr_buildings_v1.pmtiles") */
  url: string;
  /** [minLon, minLat, maxLon, maxLat] (WGS84) */
  bbox: [number, number, number, number];
  minZoom: number;
  maxZoom: number;
  version?: string;
  priority?: number;
}

export interface GeoTileManifest {
  schemaVersion: number;
  updatedAt?: string;
  layers: GeoTileLayerEntry[];
}

const MANIFEST_TIMEOUT_MS = 5000;
const MANIFEST_RETRY_MS = 60_000;

let runtimeManifestUrlOverride: string | null | undefined;
let cachedManifest: GeoTileManifest | null = null;
let cachedManifestUrl: string | null = null;
let manifestInFlight: Promise<GeoTileManifest | null> | null = null;
let manifestFailedAt = 0;

const archiveCache = new Map<string, PMTiles>();

/** 테스트·디버그용으로 런타임에 manifest URL을 덮어쓸 수 있습니다. */
export function setGeoManifestUrl(url: string | null): void {
  runtimeManifestUrlOverride = url;
  cachedManifest = null;
  cachedManifestUrl = null;
  manifestInFlight = null;
  manifestFailedAt = 0;
}

const DEFAULT_GEO_MANIFEST_URL = 'https://geo.pplaner.com/geo/manifest.json';

function getConfiguredManifestUrl(): string | null {
  if (runtimeManifestUrlOverride !== undefined) {
    return runtimeManifestUrlOverride && runtimeManifestUrlOverride.trim() ? runtimeManifestUrlOverride.trim() : null;
  }
  const envUrl = process.env.EXPO_PUBLIC_GEO_MANIFEST_URL;
  if (typeof envUrl === 'string' && envUrl.trim().length > 0) {
    return envUrl.trim();
  }
  return DEFAULT_GEO_MANIFEST_URL;
}

function resolveEntryUrl(entryUrl: string, manifestUrl: string): string {
  if (/^https?:\/\//i.test(entryUrl)) return entryUrl;
  try {
    const base = /^https?:\/\//i.test(manifestUrl)
      ? manifestUrl
      : (typeof window !== 'undefined' ? new URL(manifestUrl, window.location.origin).toString() : manifestUrl);
    return new URL(entryUrl, base).toString();
  } catch {
    return entryUrl;
  }
}

function tileBoundsWgs84(z: number, x: number, y: number): [number, number, number, number] {
  const n = 1 << z;
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const northRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  const southRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n)));
  const north = (northRad * 180) / Math.PI;
  const south = (southRad * 180) / Math.PI;
  return [west, south, east, north];
}

function tileIntersectsBbox(z: number, x: number, y: number, bbox: [number, number, number, number]): boolean {
  const [west, south, east, north] = tileBoundsWgs84(z, x, y);
  const [minLon, minLat, maxLon, maxLat] = bbox;
  return east >= minLon && west <= maxLon && north >= minLat && south <= maxLat;
}

async function loadManifest(): Promise<GeoTileManifest | null> {
  const url = getConfiguredManifestUrl();
  if (!url) return null;
  if (cachedManifest && cachedManifestUrl === url) return cachedManifest;
  if (manifestFailedAt > 0 && Date.now() - manifestFailedAt < MANIFEST_RETRY_MS) return null;
  if (manifestInFlight) return manifestInFlight;

  manifestInFlight = (async () => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), MANIFEST_TIMEOUT_MS);
    try {
      const res = await fetch(url, { mode: 'cors', credentials: 'omit', signal: ctl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as Partial<GeoTileManifest>;
      if (!Array.isArray(data?.layers)) throw new Error('Invalid manifest');
      const normalized: GeoTileManifest = {
        schemaVersion: typeof data.schemaVersion === 'number' ? data.schemaVersion : 1,
        updatedAt: data.updatedAt,
        layers: data.layers
          .filter((l): l is GeoTileLayerEntry => (
            Boolean(l) &&
            (l.kind === 'mvt' || l.kind === 'dem' || l.kind === 'satellite' || l.kind === 'landcover' || l.kind === 'dem-rivers') &&
            typeof l.url === 'string' &&
            Array.isArray(l.bbox) &&
            l.bbox.length === 4
          ))
          .map((l) => ({ ...l, url: resolveEntryUrl(l.url, url) }))
          .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)),
      };
      cachedManifest = normalized;
      cachedManifestUrl = url;
      manifestFailedAt = 0;
      return normalized;
    } catch {
      manifestFailedAt = Date.now();
      return null;
    } finally {
      clearTimeout(timer);
      manifestInFlight = null;
    }
  })();

  return manifestInFlight;
}

function getArchive(url: string): PMTiles {
  let archive = archiveCache.get(url);
  if (!archive) {
    archive = new PMTiles(url);
    archiveCache.set(url, archive);
  }
  return archive;
}

async function fetchFromArchive(
  kind: GeoTileKind,
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  if (signal?.aborted) return null;
  const manifest = await loadManifest();
  if (!manifest || signal?.aborted) return null;

  for (const entry of manifest.layers) {
    if (entry.kind !== kind) continue;
    if (z < entry.minZoom || z > entry.maxZoom) continue;
    if (!tileIntersectsBbox(z, x, y, entry.bbox)) continue;
    try {
      const res = await getArchive(entry.url).getZxy(z, x, y, signal);
      if (res?.data && res.data.byteLength > 0) {
        return new Uint8Array(res.data);
      }
    } catch {
      if (signal?.aborted) return null;
    }
  }
  return null;
}

/** 등록된 자체 MVT PMTiles에서 `{z}/{x}/{y}` PBF 바이트를 읽습니다. 없거나 실패 시 `null`. */
export async function fetchCustomMvtTile(
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  return fetchFromArchive('mvt', z, x, y, signal);
}

/** 등록된 자체 DEM(Terrarium PNG) PMTiles에서 `{z}/{x}/{y}` PNG 바이트를 읽습니다. 없거나 실패 시 `null`. */
export async function fetchCustomDemTileBytes(
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  if (riversOn()) {
    const carved = await fetchFromArchive('dem-rivers', z, x, y, signal);
    if (carved) return carved;
  }
  return fetchFromArchive('dem', z, x, y, signal);
}

/** 등록된 자체 위성(JPEG/PNG/WebP) PMTiles에서 `{z}/{x}/{y}` 이미지 바이트를 읽습니다. 없거나 실패 시 `null`. */
export async function fetchCustomSatTileBytes(
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  return fetchFromArchive('satellite', z, x, y, signal);
}

/** 등록된 땅 종류 PMTiles(256×256 바이트, 화소마다 종류 번호)에서 한 장을 읽습니다. 없거나 실패 시 `null`. */
export async function fetchCustomLandcoverTile(
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  return fetchFromArchive('landcover', z, x, y, signal);
}

/** Terrarium 타일 URL(`.../{z}/{x}/{y}.png`)에서 `(z, x, y)`를 추출합니다. */
export function parseZxyFromTileUrl(url: string): { z: number; x: number; y: number } | null {
  const m = url.match(/\/(\d+)\/(\d+)\/(\d+)\.(?:png|webp|pbf)(?:\?.*)?$/i);
  if (!m) return null;
  const z = Number(m[1]);
  const x = Number(m[2]);
  const y = Number(m[3]);
  return Number.isFinite(z) && Number.isFinite(x) && Number.isFinite(y) ? { z, x, y } : null;
}
