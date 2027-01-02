/**
 * geoTileRouter.ts — 국가·권역별 자체 호스팅 PMTiles(건물/도로 MVT · 지형 DEM) 라우터.
 *
 * - `EXPO_PUBLIC_GEO_MANIFEST_URL` 환경변수(Firebase Storage / Firebase Hosting / Cloudflare R2 등
 *   표준 HTTP URL)가 설정되어 있으면 `manifest.json`을 한 번 읽어 권역별 `.pmtiles` 목록을 캐시합니다.
 * - 요청 타일 `(z, x, y)`이 등록된 권역 bbox·줌 범위에 걸리면 PMTiles HTTP Range 요청으로 먼저 읽고,
 *   범위 밖이거나 오류·미설정 시 `null`을 반환해 기존 글로벌 소스(OpenFreeMap / AWS Terrarium)로 자동 폴백합니다.
 */
import { Compression, EtagMismatch, FetchSource, PMTiles, SharedPromiseCache, type Header, type RangeResponse, type Source } from 'pmtiles';
import { nativeGunzipAsync } from '../../../modules/native-bake';
import { gunzipSync } from 'fflate';
import { riversOn } from '../terrain/riverTrial';
import { readJsonDiskCache, writeJsonDiskCache } from '../cache/jsonDiskCache';
import { createInFlightShare } from './inFlightShare';
import { CachedRangeSource, preferServer } from './cachedRangeSource';

function isReactNativeRuntime(): boolean {
  return typeof navigator !== 'undefined' && navigator.product === 'ReactNative';
}

function ensureSignalThrowIfAborted(signal?: AbortSignal): AbortSignal | undefined {
  if (!signal) return undefined;
  if (typeof (signal as { throwIfAborted?: unknown }).throwIfAborted === 'function') return signal;
  const proto = Object.getPrototypeOf(signal);
  if (proto && typeof proto.throwIfAborted !== 'function') {
    try {
      proto.throwIfAborted = function throwIfAborted(this: AbortSignal) {
        if (this.aborted) {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          throw err;
        }
      };
      return signal;
    } catch {
      return undefined;
    }
  }
  return signal;
}

const RN_RANGE_TIMEOUT_MS = 12_000;

/**
 * React Native(Android OkHttp / iOS NSURLSession) 전용 PMTiles HTTP Range Source.
 * 기본 FetchSource는 whatwg-fetch의 `Response.prototype.arrayBuffer()`에 의존해
 * RN 환경에서 206 Partial Content 바이너리 응답이 실패할 수 있으므로, XHR `arraybuffer`로 직접 읽습니다.
 */
class ReactNativeXhrSource implements Source {
  private url: string;
  private mustReload = false;

  constructor(url: string) {
    this.url = url;
  }

  getKey(): string {
    return this.url;
  }

  private xhrRange(
    offset: number,
    length: number,
    signal?: AbortSignal,
    forceReload = false,
  ): Promise<{
    status: number;
    data: ArrayBuffer;
    etag: string | null;
    contentRange: string | null;
    contentLength: string | null;
    cacheControl: string | null;
    expires: string | null;
  }> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
        return;
      }
      const xhr = new XMLHttpRequest();
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        try { xhr.abort(); } catch { /* ignore */ }
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      };
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      xhr.open('GET', this.url, true);
      xhr.responseType = 'arraybuffer';
      xhr.timeout = RN_RANGE_TIMEOUT_MS;
      xhr.setRequestHeader('Range', `bytes=${offset}-${offset + length - 1}`);
      if (forceReload || this.mustReload) {
        xhr.setRequestHeader('Cache-Control', 'no-cache');
      }
      xhr.onload = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const data = xhr.response instanceof ArrayBuffer ? xhr.response : new ArrayBuffer(0);
        resolve({
          status: xhr.status,
          data,
          etag: xhr.getResponseHeader('ETag'),
          contentRange: xhr.getResponseHeader('Content-Range'),
          contentLength: xhr.getResponseHeader('Content-Length'),
          cacheControl: xhr.getResponseHeader('Cache-Control'),
          expires: xhr.getResponseHeader('Expires'),
        });
      };
      xhr.onerror = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`PMTiles XHR network error (${xhr.status})`));
      };
      xhr.ontimeout = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('PMTiles XHR range timeout'));
      };
      xhr.send();
    });
  }

  async getBytes(
    offset: number,
    length: number,
    signal?: AbortSignal,
    etag?: string,
  ): Promise<RangeResponse> {
    let resp = await this.xhrRange(offset, length, signal, false);

    if (offset === 0 && resp.status === 416) {
      if (!resp.contentRange || !resp.contentRange.startsWith('bytes */')) {
        throw new Error('Missing content-length on 416 response');
      }
      const actualLength = +resp.contentRange.slice(8);
      resp = await this.xhrRange(0, actualLength, signal, true);
    }

    let newEtag = resp.etag;
    if (newEtag?.startsWith('W/')) newEtag = null;

    if (resp.status === 416 || (etag && newEtag && newEtag !== etag)) {
      this.mustReload = true;
      throw new EtagMismatch(`Server returned non-matching ETag ${etag}`);
    }

    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`Bad response code: ${resp.status}`);
    }

    if (resp.status === 200 && (!resp.contentLength || +resp.contentLength > length)) {
      throw new Error('Server does not support HTTP Range byte serving');
    }

    return {
      data: resp.data,
      etag: newEtag || undefined,
      cacheControl: resp.cacheControl || undefined,
      expires: resp.expires || undefined,
    };
  }
}

export type GeoTileKind =
  | 'mvt'
  | 'mvt-lite'
  | 'dem'
  | 'dem-far'
  | 'satellite'
  | 'landcover'
  | 'dem-rivers'
  | 'bldg3d-lod2'
  | 'bldg3d-lod3'
  | 'far-city'
  | 'far-lod'
  | 'bldmesh'
  | 'landmarks'
  | 'signals'
  | 'roads'
  | 'roads-pack';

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
  /** 다시 싼 층(`REPACKED`)만: 바탕이 된 파일 이름. 바탕을 새로 구웠는데 이 층이 옛것이면 쓰지 않습니다 */
  source?: string;
  /** `dem` 층만: 건물 · 나무가 섞이지 않은 맨땅 자료로 구움(`build-tiered-dem.py`) → 땅 다듬기가 "건물 높이 지우기"를 건너뜀 */
  bare?: boolean;
  /** `bare` 층에서 맨땅 자료로 덮이지 않은 줌 13 타일 [x, y] */
  notBare?: Array<[number, number]>;
  /** 굽기 기록(`tools/geo/update-all.py`). 있으면 새 방식으로 구운 층 */
  bake?: unknown;
  /** `dem` 층만: 실제로 구운 칸(줌 z 의 x, y 부터 가로 w 칸, 행 우선, 글자 하나에 네 칸). 권역의 네모 범위는 이웃 권역과 겹치므로, 이 안에 없는 타일은 이 층의 것이 아님 */
  cells?: { z: number; x: number; y: number; w: number; bits: string };
}

export interface GeoTileManifest {
  schemaVersion: number;
  updatedAt?: string;
  layers: GeoTileLayerEntry[];
}

/** 다시 싼 층 → 바탕 층 */
const REPACKED: Partial<Record<GeoTileKind, GeoTileKind>> = { 'roads-pack': 'roads', 'mvt-lite': 'mvt', 'dem-far': 'dem' };

const MANIFEST_TIMEOUT_MS = 5000;
const MANIFEST_RETRY_MS = 60_000;

let runtimeManifestUrlOverride: string | null | undefined;
let cachedManifest: GeoTileManifest | null = null;
let cachedManifestUrl: string | null = null;
let manifestInFlight: Promise<GeoTileManifest | null> | null = null;
let manifestFailedAt = 0;
/** 지난번에 받아 둔 서버 목록. 망이 느리거나 끊겼을 때 이것으로 저장해 둔 자료를 찾음 */
const MANIFEST_KEY = 'geo_manifest_v1', MANIFEST_WAIT_MS = 1500;
let savedManifest: Promise<GeoTileManifest | null> | null = null;

const archiveCache = new Map<string, { tiles: PMTiles; source: CachedRangeSource }>();

/** 테스트·디버그용으로 런타임에 manifest URL을 덮어쓸 수 있습니다. */
export function setGeoManifestUrl(url: string | null): void {
  runtimeManifestUrlOverride = url;
  cachedManifest = null;
  cachedManifestUrl = null;
  manifestInFlight = null;
  manifestFailedAt = 0;
  savedManifest = null;
  demLayers = null;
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
  const saved = savedManifest ??= readJsonDiskCache<{ url: string; manifest: GeoTileManifest }>(MANIFEST_KEY)
    .then((s) => (s?.url === url && Array.isArray(s.manifest?.layers) ? s.manifest : null));
  if (manifestFailedAt > 0 && Date.now() - manifestFailedAt < MANIFEST_RETRY_MS) return saved;
  const fresh = fetchManifest(url);
  // 망이 느리면 지난번 목록으로 시작하고, 새 목록이 오면 그 뒤부터 씀
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), MANIFEST_WAIT_MS); });
  const first = await Promise.race([fresh, late]);
  clearTimeout(timer);
  return first ?? (await saved) ?? fresh;
}

function fetchManifest(url: string): Promise<GeoTileManifest | null> {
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
            (
              l.kind === 'mvt' || l.kind === 'mvt-lite' || l.kind === 'dem' || l.kind === 'dem-far' || l.kind === 'satellite' ||
              l.kind === 'landcover' || l.kind === 'dem-rivers' ||
              l.kind === 'bldg3d-lod2' || l.kind === 'bldg3d-lod3' || l.kind === 'far-city' || l.kind === 'far-lod' || l.kind === 'bldmesh' ||
              l.kind === 'landmarks' || l.kind === 'signals' || l.kind === 'roads' || l.kind === 'roads-pack'
            ) &&
            typeof l.url === 'string' &&
            Array.isArray(l.bbox) &&
            l.bbox.length === 4
          ))
          .map((l) => ({ ...l, url: resolveEntryUrl(l.url, url) }))
          .filter((l, _, all) => !REPACKED[l.kind] || all.some((r) => r.kind === REPACKED[l.kind] && r.url.split('/').pop() === l.source))
          .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)),
      };
      cachedManifest = normalized;
      cachedManifestUrl = url;
      manifestFailedAt = 0;
      writeJsonDiskCache(MANIFEST_KEY, { url, manifest: normalized }, 365 * 86400_000);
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

/** 앱에는 브라우저의 DecompressionStream 이 없어, 라이브러리에 맡기면 JS 스레드에서 풉니다 → 네이티브 별도 스레드로 */
async function unzipOffThread(buf: ArrayBuffer, compression: Compression): Promise<ArrayBuffer> {
  if (compression === Compression.None || compression === Compression.Unknown) return buf;
  if (compression !== Compression.Gzip) throw new Error('Compression method not supported');
  const gz = new Uint8Array(buf), raw = (await nativeGunzipAsync(gz)) ?? gunzipSync(gz);
  return (raw.byteLength === raw.buffer.byteLength ? raw.buffer : raw.slice().buffer) as ArrayBuffer;
}
/** 받는 쪽(C++)이 풀 때까지 압축된 채로 둠 */
const keepZipped = async (buf: ArrayBuffer): Promise<ArrayBuffer> => buf;

/** 라이브러리 캐시는 못 받은 머리말 · 목차의 실패까지 기억해, 망이 한 번 끊기면 앱을 다시 켤 때까지 그 파일 전체가 죽음 → 실패는 잊음 */
class ForgetFailuresCache extends SharedPromiseCache {
  private forget<T>(key: string, job: Promise<T>): Promise<T> {
    const at = this.cache.get(key);
    job.catch(() => { if (this.cache.get(key) === at) { this.cache.delete(key); this.pendingFetches.delete(key); } });
    return job;
  }
  getHeader(source: Source) { return this.forget(source.getKey(), super.getHeader(source)); }
  getDirectory(source: Source, offset: number, length: number, header: Header, signal?: AbortSignal) {
    return this.forget(`${source.getKey()}|${header.etag || ''}|${offset}|${length}`, super.getDirectory(source, offset, length, header, signal));
  }
}

export function openArchive(source: Source | string, unzip?: typeof unzipOffThread, tileUnzip = unzip): PMTiles {
  return new PMTiles(source, new ForgetFailuresCache(undefined, undefined, unzip), tileUnzip);
}

/** 타일까지 여기서 저장하는 종류. 나머지(지도 · 땅 · 미리 만든 건물 · 먼 건물)는 받는 쪽이 저장함. 위성은 앱만 따로 저장함 */
const KEPT_KINDS = new Set<GeoTileKind>(['bldg3d-lod2', 'bldg3d-lod3', 'roads', 'roads-pack', 'signals', 'landcover']);
/** 다음 잠깐은 저장해 둔 조각보다 서버를 먼저 읽음(새로고침) */
export const refreshGeoTiles = () => preferServer(30_000);

function getArchive(url: string, kind: GeoTileKind): { tiles: PMTiles; source: CachedRangeSource } {
  let archive = archiveCache.get(url);
  if (!archive) {
    const keep = kind === 'bldg3d-lod2' || kind === 'bldg3d-lod3' ? keepZipped : undefined;
    const rn = isReactNativeRuntime();
    const source = new CachedRangeSource(rn ? new ReactNativeXhrSource(url) : new FetchSource(url), url, KEPT_KINDS.has(kind) || (kind === 'satellite' && !rn));
    archive = { source, tiles: rn ? openArchive(source, unzipOffThread, keep ?? unzipOffThread) : openArchive(source, undefined, keep) };
    archiveCache.set(url, archive);
  }
  return archive;
}

function readVarintFast(b: Uint8Array, st: { p: number }): number {
  let val = 0;
  let mult = 1;
  while (st.p < b.length) {
    const byte = b[st.p++];
    val += (byte & 0x7f) * mult;
    if ((byte & 0x80) === 0) return val;
    mult *= 128;
  }
  return val;
}

function skipFieldFast(b: Uint8Array, st: { p: number }, wt: number): void {
  if (wt === 0) readVarintFast(b, st);
  else if (wt === 1) st.p += 8;
  else if (wt === 2) { const n = readVarintFast(b, st); st.p += n; }   // 한 줄로 쓰면 st.p 를 먼저 읽음
  else if (wt === 5) st.p += 4;
  else st.p = b.length;
}

/** MVT(.pbf, gzip 포함) 바이트에 특정 이름의 레이어가 있는지 feature 파싱 없이 빠르게 확인합니다. */
function hasMvtLayer(raw: Uint8Array, target: string): boolean {
  let bytes = raw;
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      bytes = gunzipSync(bytes);
    } catch {
      return false;
    }
  }
  const tLen = target.length;
  const st = { p: 0 };
  while (st.p < bytes.length) {
    const tag = readVarintFast(bytes, st);
    const fn = Math.floor(tag / 8);
    const wt = tag & 7;
    if (fn === 3 && wt === 2) {
      const len = readVarintFast(bytes, st);
      const end = Math.min(bytes.length, st.p + len);
      const lst = { p: st.p };
      while (lst.p < end) {
        const lt = readVarintFast(bytes, lst);
        const lfn = Math.floor(lt / 8);
        const lwt = lt & 7;
        if (lfn === 1 && lwt === 2) {
          const nLen = readVarintFast(bytes, lst);
          if (nLen === tLen && lst.p + nLen <= end) {
            let match = true;
            for (let i = 0; i < tLen; i++) {
              if (bytes[lst.p + i] !== target.charCodeAt(i)) { match = false; break; }
            }
            if (match) return true;
          }
          break;
        } else {
          skipFieldFast(bytes, lst, lwt);
        }
      }
      st.p = end;
    } else {
      skipFieldFast(bytes, st, wt);
    }
  }
  return false;
}

async function fetchFromArchive(
  kind: GeoTileKind,
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
  miss?: { failed: boolean },
  /** 이 파일에서만 */
  onlyUrl?: string,
): Promise<Uint8Array | null> {
  if (signal?.aborted) return null;
  const manifest = await loadManifest();
  if (!manifest || signal?.aborted) {
    if (miss && getConfiguredManifestUrl()) miss.failed = true;
    return null;
  }
  const safeSignal = ensureSignalThrowIfAborted(signal);

  const candidates: GeoTileLayerEntry[] = [];
  for (const entry of manifest.layers) {
    if (entry.kind !== kind) continue;
    if (z < entry.minZoom || z > entry.maxZoom) continue;
    if (!tileIntersectsBbox(z, x, y, entry.bbox)) continue;
    if (onlyUrl && entry.url !== onlyUrl) continue;
    candidates.push(entry);
  }
  if (candidates.length === 0) return null;

  let fallback: Uint8Array | null = null;
  const checkTransport = kind === 'mvt' && candidates.length > 1;
  for (const entry of candidates) {
    try {
      const archive = getArchive(entry.url, kind), read = () => archive.tiles.getZxy(z, x, y, safeSignal);
      // 여러 곳이 같은 타일을 같은 순간에 부르면 한쪽 응답이 깨지기도 함 → 아래 층으로 넘어가기 전에 한 번 더
      const res = await read().catch((err) => {
        if (signal?.aborted) throw err;
        if (!archive.source.isNetError(err)) preferServer(10_000);   // 저장해 둔 조각이 깨졌을 수 있음
        return read();
      });
      if (res?.data && res.data.byteLength > 0) {
        const bytes = new Uint8Array(res.data);
        if (!checkTransport) return bytes;
        // 권역 bbox가 겹치는 경계(예: 관동·중부 경계의 누마즈)에서 건물·바다만 있고 도로(transportation)가 비어 있는
        // 이웃 권역 타일이 먼저 걸리면, 도로가 포함된 온전한 권역 타일을 이어서 찾습니다.
        if (hasMvtLayer(bytes, 'transportation')) return bytes;
        if (!fallback) fallback = bytes;
      }
    } catch {
      if (miss) miss.failed = true;
      if (signal?.aborted) return null;
    }
  }
  return fallback;
}

/** 등록된 자체 MVT PMTiles에서 `{z}/{x}/{y}` PBF 바이트를 읽습니다. 없거나 실패 시 `null`. miss.failed = 더 자세한 층을 못 받아 다른 층으로 대신함(저장하면 안 됨). */
export async function fetchCustomMvtTile(
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
  miss?: { failed: boolean },
): Promise<Uint8Array | null> {
  return fetchFromArchive('mvt', z, x, y, signal, miss);
}

/** 첫 화면에 쓰는 것만 남긴 벡터 지도(`tools/geo/lite-mvt-tiles.ts`). 줌 9~13 = 건물 없는 땅 + 건물 점지도, 줌 14 = 건물 윤곽만. 없으면 null */
export async function fetchCustomMvtLiteTile(z: number, x: number, y: number, signal?: AbortSignal): Promise<Uint8Array | null> {
  return fetchFromArchive('mvt-lite', z, x, y, signal);
}

/** 자체 서버가 실패해 공개 자료로 대신 그리는 땅 타일("z/x/y"). 매립지 · 인공섬이 바다로 나오므로 완성으로 치지 않고 다시 받음 */
const demStandIns = new Set<string>();
export const isDemStandIn = (z: number, x: number, y: number): boolean => demStandIns.has(`${z}/${x}/${y}`);

/**
 * 등록된 자체 DEM(Terrarium PNG) PMTiles에서 `{z}/{x}/{y}` PNG 바이트를 읽습니다.
 * 받다가 실패하면 한 번 더 받습니다. `sure` = 서버의 답이 확실함(받았거나, 정말 없음). 확실하지 않은 타일(실패 뒤 다른 층 · AWS 로 대신한 것)은
 * 저장하면 안 됩니다 — 이웃 타일과 강 수위 · 땅 높이가 몇 m 씩 다른 채로 굳습니다.
 */
export async function fetchCustomDemTile(
  z: number,
  x: number,
  y: number,
  timeoutMs: number,
  parent?: AbortSignal,
): Promise<{ bytes: Uint8Array | null; sure: boolean }> {
  let bytes: Uint8Array | null = null;
  for (let attempt = 0; attempt < 2 && !parent?.aborted; attempt++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const onAbort = () => ctl.abort();
    parent?.addEventListener('abort', onAbort, { once: true });
    const miss = { failed: false };
    let got: Uint8Array | null = null;
    try {
      if (riversOn()) got = await fetchFromArchive('dem-rivers', z, x, y, ctl.signal, miss);
      if (!got) got = await fetchFromArchive('dem', z, x, y, ctl.signal, miss);
    } catch {
      miss.failed = true;
    } finally {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onAbort);
    }
    if (ctl.signal.aborted && !got) miss.failed = true;
    if (!miss.failed) { demStandIns.delete(`${z}/${x}/${y}`); return { bytes: got, sure: true }; }
    bytes = got ?? bytes;
  }
  if (!parent?.aborted) demStandIns.add(`${z}/${x}/${y}`);
  return { bytes, sure: false };
}

function hasCell(c: GeoTileLayerEntry['cells'], z: number, x: number, y: number): boolean {
  if (!c || z < c.z) return true;
  const d = 2 ** (z - c.z), i = Math.floor(x / d) - c.x, k = (Math.floor(y / d) - c.y) * c.w + i;
  return i >= 0 && i < c.w && k >= 0 && ((parseInt(c.bits[k >> 2] ?? '0', 16) >> (3 - (k & 3))) & 1) === 1;
}

/** 이 타일의 땅이 맨땅 자료인가(그 자리에서 가장 앞선 `dem` 층의 표시). 층 범위의 경계에 닿기만 한 이웃 타일이 걸리지 않게 타일 가운데로 봅니다. */
export async function isBareDemTile(z: number, x: number, y: number): Promise<boolean> {
  const [w, s, e, n] = tileBoundsWgs84(z, x, y), lon = (w + e) / 2, lat = (s + n) / 2;
  const at = (l: GeoTileLayerEntry) => z >= l.minZoom && z <= l.maxZoom && lon > l.bbox[0] && lon < l.bbox[2] && lat > l.bbox[1] && lat < l.bbox[3] && hasCell(l.cells, z, x, y);
  const layers = (await loadManifest())?.layers ?? [];
  if (riversOn() && layers.some((l) => l.kind === 'dem-rivers' && at(l))) return false;
  const top = layers.find((l) => l.kind === 'dem' && at(l));
  if (!top?.bare) return false;
  const d = 2 ** (z - 13);
  return !top.notBare?.some(([tx, ty]) => tx === Math.floor(x / d) && ty === Math.floor(y / d));
}

type DemTagLayer = Pick<GeoTileLayerEntry, 'kind' | 'bbox' | 'minZoom' | 'maxZoom' | 'cells'> & { tag: string };
const DEM_LAYERS_KEY = 'dem_layers_v1', DEM_TAG_WAIT_MS = 1500;
let demLayers: Promise<DemTagLayer[]> | null = null;

/** 땅 높이 층 목록. 서버 목록이 늦거나 오프라인이면 지난번 것. 한 번 정하면 켜 있는 동안 그대로(같은 타일을 두 이름으로 저장하지 않게) */
async function readDemLayers(): Promise<DemTagLayer[]> {
  const fresh = loadManifest().then((m) => {
    if (!m) return null;
    const list = m.layers.filter((l) => l.kind === 'dem' || l.kind === 'dem-rivers')
      .map((l) => ({ kind: l.kind, bbox: l.bbox, minZoom: l.minZoom, maxZoom: l.maxZoom, cells: l.cells, tag: l.bake ? `${versionOf(l)!.version}_` : '' }));
    writeJsonDiskCache(DEM_LAYERS_KEY, list, 365 * 86400_000);
    return list;
  });
  const saved = readJsonDiskCache<DemTagLayer[]>(DEM_LAYERS_KEY);
  return (await Promise.race([fresh, new Promise<null>((r) => setTimeout(() => r(null), DEM_TAG_WAIT_MS))])) ?? (await saved) ?? [];
}

/**
 * 저장해 둔 땅 높이 타일의 이름에 붙일 판. 서버의 땅을 새로 구우면 바뀌어, 옛 땅 위에 새 도로가 얹히지 않습니다.
 * 굽기 기록이 없는 옛 층은 빈 글자(이미 받은 타일을 그대로 씀).
 */
export async function demTileTag(z: number, x: number, y: number): Promise<string> {
  const list = await (demLayers ??= readDemLayers());
  const [w, s, e, n] = tileBoundsWgs84(z, x, y), lon = (w + e) / 2, lat = (s + n) / 2;
  const at = (l: DemTagLayer) => z >= l.minZoom && z <= l.maxZoom && lon > l.bbox[0] && lon < l.bbox[2] && lat > l.bbox[1] && lat < l.bbox[3] && hasCell(l.cells, z, x, y);
  return ((riversOn() && list.find((l) => l.kind === 'dem-rivers' && at(l))) || list.find((l) => l.kind === 'dem' && at(l)))?.tag ?? '';
}

/** 먼 땅 고도(`dem-far`, 줌 7~9) 층의 판 이름. 그 자리에 층이 없으면 null */
export async function customFarDemVersion(z: number, x: number, y: number): Promise<string | null> {
  const e = (await loadManifest())?.layers.find((l) => l.kind === 'dem-far' && z >= l.minZoom && z <= l.maxZoom && tileIntersectsBbox(z, x, y, l.bbox)) ?? null;
  return versionOf(e)?.version ?? null;
}

/** 먼 땅 고도 타일(FDM1) 바이트. 푸는 곳: `farDemTiles.ts`. 없거나 실패 시 null */
export async function fetchCustomFarDemTile(z: number, x: number, y: number, signal?: AbortSignal): Promise<Uint8Array | null> {
  return fetchFromArchive('dem-far', z, x, y, signal);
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

/** 현재 좌표에 등록된 3D 정밀 건물(PLATEAU P3D1) 레이어가 하나라도 있는지 빠르게 확인합니다. */
export async function hasCustomBldg3dAt(lat: number, lon: number): Promise<{ lod2: boolean; lod3: boolean }> {
  const manifest = await loadManifest();
  if (!manifest) return { lod2: false, lod3: false };
  let lod2 = false;
  let lod3 = false;
  const pad = 0.015; // ~1.5 km 여유
  for (const entry of manifest.layers) {
    if (entry.kind !== 'bldg3d-lod2' && entry.kind !== 'bldg3d-lod3') continue;
    const [minLon, minLat, maxLon, maxLat] = entry.bbox;
    if (lon + pad < minLon || lon - pad > maxLon || lat + pad < minLat || lat - pad > maxLat) continue;
    if (entry.kind === 'bldg3d-lod2') lod2 = true;
    else lod3 = true;
    if (lod2 && lod3) break;
  }
  return { lod2, lod3 };
}

/** 등록된 3D 정밀 건물(PLATEAU P3D1) PMTiles에서 `{z}/{x}/{y}` 타일 바이트를 압축(gzip)된 채로 읽습니다. 없거나 실패 시 `null`. */
export async function fetchCustomBldg3dTile(
  lod: 2 | 3,
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  return fetchFromArchive(lod === 3 ? 'bldg3d-lod3' : 'bldg3d-lod2', z, x, y, signal);
}

/** 현재 좌표에 등록된 사전 베이킹 원거리 야경빛/실루엣(FAR1) 레이어가 있는지 확인합니다. */
export async function hasCustomFarCityAt(
  lat: number,
  lon: number,
): Promise<{ minZoom: number; maxZoom: number } | null> {
  return layerNear('far-city', lat, lon);
}

/** 현재 좌표에 거리별 3단계 먼 건물(FAR2) 층이 있는지. version 은 디스크 캐시 이름에 씁니다. */
export async function hasCustomFarLodAt(lat: number, lon: number): Promise<{ version: string } | null> {
  return versionOf(await layerNear('far-lod', lat, lon));
}

const fileName = (l: GeoTileLayerEntry) => l.url.split('/').pop()!;
/** 이름 여럿 → 짧은 글자. 없으면 빈 글자 */
function shortHash(names: string[]): string {
  if (!names.length) return '';
  let a = 0x811c9dc5, b = 5381;
  for (const c of names.join('|')) { const k = c.charCodeAt(0); a = Math.imul(a ^ k, 0x01000193); b = (Math.imul(b, 33) + k) | 0; }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}_`;
}

/** 이 타일을 내주는 서버 파일들의 표. 저장 이름에 붙여, 서버를 새로 구우면 옛 타일을 읽지 않게 함. 서버에 없는 자리는 빈 글자 */
export async function geoTileTag(kind: GeoTileKind, z: number, x: number, y: number): Promise<string> {
  const layers = (await loadManifest())?.layers ?? [];
  return shortHash(layers.filter((l) => l.kind === kind && z >= l.minZoom && z <= l.maxZoom && tileIntersectsBbox(z, x, y, l.bbox)).map(fileName));
}

/** 이 자리 둘레(약 30 km)의 서버 자료 전체의 표. 여러 자료를 섞어 미리 계산해 둔 것(건물 기하 · 도시 지도 · 먼 불빛)의 저장 이름에 붙임 */
export async function geoDataStamp(lat: number, lon: number): Promise<string> {
  const near = 0.3, wide = near / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const layers = (await loadManifest())?.layers ?? [];
  return shortHash(layers.filter((l) => l.kind !== 'satellite'
    && lon + wide >= l.bbox[0] && lon - wide <= l.bbox[2] && lat + near >= l.bbox[1] && lat - near <= l.bbox[3]).map(fileName).sort());
}

/** 새로 구우면 파일 이름의 판 번호가 오름 */
const versionOf = (e: GeoTileLayerEntry | null) => e && { version: e.url.split('/').pop()!.replace(/\W+/g, '_') };

/** 현재 좌표에 미리 만든 건물 기하(BLT1) 층이 있는지. fine = 정밀 3D 건물(PLATEAU) 층도 겹치는 곳. */
export async function hasCustomBldMeshAt(lat: number, lon: number): Promise<{ version: string; fine: boolean } | null> {
  const [entry, fine] = await Promise.all([layerNear('bldmesh', lat, lon), hasCustomBldg3dAt(lat, lon)]);
  const v = versionOf(entry);
  return v && { ...v, fine: fine.lod2 || fine.lod3 };
}

/** 미리 만든 건물 기하(BLT1) 타일 바이트(gzip). `'empty'` = 구운 범위 안인데 지도에도 타일이 없는 자리(바다), `null` = 굽지 않은 자리이거나 받지 못함. */
export async function fetchCustomBldMeshTile(z: number, x: number, y: number, signal?: AbortSignal): Promise<Uint8Array | 'empty' | null> {
  const miss = { failed: false }, got = await fetchFromArchive('bldmesh', z, x, y, signal, miss);
  if (got || miss.failed || signal?.aborted) return got;
  const layers = (await loadManifest())?.layers ?? [];
  if (!layers.some((e) => e.kind === 'bldmesh' && z >= e.minZoom && z <= e.maxZoom && tileIntersectsBbox(z, x, y, e.bbox))) return null;
  const map = await fetchFromArchive('mvt', z, x, y, signal, miss);
  return map || miss.failed || signal?.aborted ? null : 'empty';
}

async function layerNear(kind: GeoTileKind, lat: number, lon: number): Promise<GeoTileLayerEntry | null> {
  const manifest = await loadManifest();
  if (!manifest) return null;
  const pad = 0.02; // ~2 km 여유
  for (const entry of manifest.layers) {
    if (entry.kind !== kind) continue;
    const [minLon, minLat, maxLon, maxLat] = entry.bbox;
    if (lon + pad < minLon || lon - pad > maxLon || lat + pad < minLat || lat - pad > maxLat) continue;
    return entry;
  }
  return null;
}

/** 등록된 사전 베이킹 원거리 야경빛/실루엣(FAR1) PMTiles에서 `{z}/{x}/{y}` 바이트를 읽습니다. 없거나 실패 시 `null`. */
export async function fetchCustomFarCityTile(
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  return fetchFromArchive('far-city', z, x, y, signal);
}

/** FAR2 타일 바이트. `null` = 그 자리에 없음. miss.failed = 받지 못함(저장 · 확정하면 안 됨). */
export async function fetchCustomFarLodTile(
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
  miss?: { failed: boolean },
): Promise<Uint8Array | null> {
  return fetchFromArchive('far-lod', z, x, y, signal, miss);
}

let cachedLandmarksBytes: Uint8Array | null = null;
let landmarksInFlight: Promise<Uint8Array | null> | null = null;

/** 등록된 통합 초고층·볼륨 랜드마크 인덱스(LMI1, landmarks_v1.bin) 바이트를 읽습니다. 없거나 실패 시 `null`. */
export async function fetchCustomLandmarksBytes(signal?: AbortSignal): Promise<Uint8Array | null> {
  if (cachedLandmarksBytes) return cachedLandmarksBytes;
  if (signal?.aborted) return null;
  if (landmarksInFlight) return landmarksInFlight;

  landmarksInFlight = (async () => {
    try {
      const manifest = await loadManifest();
      if (!manifest || signal?.aborted) return null;
      const entry = manifest.layers.find((l) => l.kind === 'landmarks');
      if (!entry) return null;
      const res = await fetch(entry.url, { mode: 'cors', credentials: 'omit', signal });
      if (!res.ok) return null;
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength < 16) return null;
      cachedLandmarksBytes = buf;
      return buf;
    } catch {
      return null;
    } finally {
      landmarksInFlight = null;
    }
  })();

  return landmarksInFlight;
}

/** 등록된 사전 베이킹 교차로 신호등 후보 노드(SIG1) PMTiles에서 `{z}/{x}/{y}` 바이트를 읽습니다. 없거나 실패 시 `null`. */
export async function fetchCustomSignalsTile(
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  return fetchFromArchive('signals', z, x, y, signal);
}

/** 등록된 사전 베이킹 위상 도로망(RDN1, 다시 싼 층이 있으면 RDC1) PMTiles에서 `{z}/{x}/{y}` 바이트를 읽습니다. 푸는 곳: `decodeRoadTile`. 없거나 실패 시 `null`. */
export async function fetchCustomRoadsTile(
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  const key = `${z}/${x}/${y}`;
  const hit = roadTiles.get(key);
  if (hit) { roadTiles.delete(key); roadTiles.set(key, hit); return hit; }
  const bytes = await shareRoadTile(key, signal, async (sig) => (await fetchFromArchive('roads-pack', z, x, y, sig)) ?? fetchFromArchive('roads', z, x, y, sig));
  if (bytes) {
    roadTiles.set(key, bytes);
    if (roadTiles.size > ROAD_TILES_MAX) roadTiles.delete(roadTiles.keys().next().value!);
  }
  return bytes;
}

// 다리 · 지하차도 · 먼 도로가 같은 도로망 타일을 따로 부릅니다. 바이트만 나눠 갖고, 푼 결과는 저마다 고쳐 쓰므로 나누지 않습니다.
const ROAD_TILES_MAX = 32;
const roadTiles = new Map<string, Uint8Array>();
const shareRoadTile = createInFlightShare<Uint8Array | null>();

/** 성긴 줌의 도로망 타일 — 한 장에 이웃한 여러 곳(고베 · 아카시, 도쿄 · 요코하마)이 걸치므로 걸친 곳의 것을 모두. 하나만 쓰면 나머지 곳의 먼 길이 통째로 빔 */
export async function fetchCoarseRoadsTiles(z: number, x: number, y: number): Promise<Uint8Array[]> {
  const layers = (await loadManifest())?.layers ?? [];
  const own = layers.filter((l) => l.kind === 'roads' && z >= l.minZoom && z <= l.maxZoom && tileIntersectsBbox(z, x, y, l.bbox));
  const got = await Promise.all(own.map(async (l) => {
    const pack = layers.find((p) => p.kind === 'roads-pack' && p.source === l.url.split('/').pop()), key = `${l.url}|${z}/${x}/${y}`;
    return shareRoadTile(key, undefined, async (sig) => (pack ? await fetchFromArchive('roads-pack', z, x, y, sig, undefined, pack.url) : null) ?? fetchFromArchive('roads', z, x, y, sig, undefined, l.url));
  }));
  return got.filter((b): b is Uint8Array => !!b);
}

/** 그 줌의 자체 도로망이 덮는 범위들. 성긴 줌에서는 타일 하나가 범위 밖까지 걸치므로, 밖은 공개 지도로 채웁니다. */
export async function customRoadsBounds(z: number): Promise<[number, number, number, number][]> {
  const manifest = await loadManifest();
  return (manifest?.layers ?? []).filter((l) => l.kind === 'roads' && z >= l.minZoom && z <= l.maxZoom).map((l) => l.bbox);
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
