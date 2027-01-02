/**
 * mvtTiles.ts — OpenFreeMap(OpenMapTiles) MVT(.pbf) 벡터 타일 디코더 및 도시 토지피복 래스터라이저.
 *
 * - 외부 라이브러리(pbf 등) 없이 순수 TypeScript + 기존 `fflate` 만으로 MVT protobuf 를 해석합니다.
 * - `wantedLayers` 로 관심 레이어(`building`, `landuse`, `landcover`, `park`)만 선별 파싱해 모바일에서도 빠르게 동작합니다.
 */
import { isBrowserRuntime, isReactNativeRuntime } from '../browserRuntime';
import { gunzipSync, gzipSync } from 'fflate';
import { BAKED_FROM_M } from './bakedTileCodec';
import { perfStart, perfEnd } from '../perf/perfTrace';
import {
  getMvtDiskCacheAdapter,
  setMvtDiskCacheAdapter,
  readAuxBinaryCache,
  writeAuxBinaryCache,
} from '../cache/binaryCache';
import { nativeGzipAsync, nativeGunzipAsync, nativeRasterizeUrbanMask, nativeRasterizeUrbanMaskFromPbf } from '../../../modules/native-bake';
import { readJsonDiskCache, writeJsonDiskCache } from '../cache/jsonDiskCache';
import { fetchCustomMvtLiteTile, fetchCustomMvtTile, geoDataStamp, geoTileTag } from '../geo/geoTileRouter';
import { createInFlightShare } from '../geo/inFlightShare';
import { loadBridgeSet, type BridgeMvtLoader } from './bridgeDecks';
import { applyRoadGraph, type RoadMask } from './roadMask';
import type { PitList } from './roadPits';
import { loadTrafficSignals, type StreetPropInstances } from './streetProps';

export { setMvtDiskCacheAdapter, readAuxBinaryCache, writeAuxBinaryCache };

/**
 * 지도 자료 건물 높이(`render_height`)의 상한(m). 오타 같은 터무니없는 값을 막는 안전장치입니다. 지금까지 가장 높은 건물이 828 m(부르즈 할리파)라
 * 상한은 그보다 조금 높게 둡니다. 예전에는 400 m 로 잘라 롯데월드타워(555 m)도 400 m 로 그려지고 "꼭대기에 달 걸기" 같은 계산이 135 m 낮게 나왔습니다.
 */
export const MAX_RENDER_HEIGHT_M = 900;

export interface MvtRingPoint {
  x: number;
  y: number;
}

export interface MvtFeature {
  type: number; // 1=Point, 2=LineString, 3=Polygon
  props: Record<string, string | number | boolean>;
  rings: MvtRingPoint[][];
}

export interface MvtLayer {
  name: string;
  extent: number;
  features: MvtFeature[];
}

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

const PLANET_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
const FALLBACK_TILE_TEMPLATE = 'https://tiles.openfreemap.org/planet/20261101_080013_pt/{z}/{x}/{y}.pbf';
const TILE_TIMEOUT_MS = 9000;
// 한 자리를 여는 데 가까운 건물(4 km) · 땅 지도 · 도로가 40장 가까이 나눠 씁니다. 24장이면 서로 밀어내 같은 타일을 두세 번 읽습니다.
const RAW_CACHE_MAX = 64;
const RAW_CACHE_MAX_BYTES = 24 * 1024 * 1024;

let cachedTemplatePromise: Promise<string> | null = null;
const rawTileCache = new Map<string, Uint8Array>();
let rawTileCacheBytes = 0;
function rememberRawTile(key: string, bytes: Uint8Array): void {
  rawTileCacheBytes += bytes.byteLength - (rawTileCache.get(key)?.byteLength ?? 0);
  rawTileCache.delete(key);
  rawTileCache.set(key, bytes);
  for (const [k, v] of rawTileCache) {
    if (k === key || (rawTileCache.size <= RAW_CACHE_MAX && rawTileCacheBytes <= RAW_CACHE_MAX_BYTES)) break;
    rawTileCache.delete(k);
    rawTileCacheBytes -= v.byteLength;
  }
}

const shareInFlight = createInFlightShare<Uint8Array>();

const textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
function decodeUtf8(bytes: Uint8Array, start: number, end: number): string {
  const slice = bytes.subarray(start, end);
  if (textDecoder) return textDecoder.decode(slice);
  let out = '';
  for (let i = 0; i < slice.length; i++) out += String.fromCharCode(slice[i]);
  return out;
}

function readVarint(b: Uint8Array, st: { p: number }): number {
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

function zigzagDecode(n: number): number {
  return n % 2 === 1 ? -(n + 1) / 2 : n / 2;
}

function skipField(b: Uint8Array, st: { p: number }, wt: number): void {
  if (wt === 0) readVarint(b, st);
  else if (wt === 1) st.p += 8;
  else if (wt === 2) { const n = readVarint(b, st); st.p += n; }   // 한 줄로 쓰면 st.p 를 먼저 읽어 길이 바이트만큼 덜 나아감
  else if (wt === 5) st.p += 4;
}

function parseValue(b: Uint8Array, end: number, st: { p: number }): string | number | boolean {
  let out: string | number | boolean = '';
  while (st.p < end) {
    const tag = readVarint(b, st);
    const fn = Math.floor(tag / 8);
    const wt = tag & 7;
    if (fn === 1 && wt === 2) {
      const len = readVarint(b, st);
      out = decodeUtf8(b, st.p, st.p + len);
      st.p += len;
    } else if (fn === 2 && wt === 5) {
      out = new DataView(b.buffer, b.byteOffset + st.p, 4).getFloat32(0, true);
      st.p += 4;
    } else if (fn === 3 && wt === 1) {
      out = new DataView(b.buffer, b.byteOffset + st.p, 8).getFloat64(0, true);
      st.p += 8;
    } else if ((fn === 4 || fn === 5) && wt === 0) {
      out = readVarint(b, st);
    } else if (fn === 6 && wt === 0) {
      out = zigzagDecode(readVarint(b, st));
    } else if (fn === 7 && wt === 0) {
      out = readVarint(b, st) !== 0;
    } else {
      skipField(b, st, wt);
    }
  }
  return out;
}

function decodeGeometryRings(geomInts: number[]): MvtRingPoint[][] {
  const rings: MvtRingPoint[][] = [];
  let ring: MvtRingPoint[] | null = null;
  let cx = 0;
  let cy = 0;
  let i = 0;
  while (i < geomInts.length) {
    const cmdInt = geomInts[i++];
    const cmd = cmdInt & 7;
    const count = Math.floor(cmdInt / 8);
    if (cmd === 1 || cmd === 2) {
      for (let k = 0; k < count && i + 1 < geomInts.length; k++) {
        cx += zigzagDecode(geomInts[i++]);
        cy += zigzagDecode(geomInts[i++]);
        if (cmd === 1) {
          if (ring && ring.length >= 2) rings.push(ring);
          ring = [{ x: cx, y: cy }];
        } else if (ring) {
          ring.push({ x: cx, y: cy });
        }
      }
    } else if (cmd === 7) {
      if (ring && ring.length >= 3) {
        rings.push(ring);
        ring = null;
      }
    }
  }
  if (ring && ring.length >= 2) rings.push(ring);
  return rings;
}

function parseLayer(
  b: Uint8Array,
  start: number,
  end: number,
  wantedLayers?: Set<string>,
): MvtLayer | null {
  // 레이어 이름을 먼저 훑거나, 필드를 수집해 원치 않는 대용량 레이어(poi 등)는 feature 파싱을 건너뜀
  const st = { p: start };
  let name = '';
  let extent = 4096;
  const keys: string[] = [];
  const values: (string | number | boolean)[] = [];
  const featureSlices: [number, number][] = [];

  while (st.p < end) {
    const tag = readVarint(b, st);
    const fn = Math.floor(tag / 8);
    const wt = tag & 7;
    if (fn === 1 && wt === 2) {
      const len = readVarint(b, st);
      name = decodeUtf8(b, st.p, st.p + len);
      st.p += len;
      if (wantedLayers && !wantedLayers.has(name)) {
        st.p = end;
        return null;
      }
    } else if (fn === 2 && wt === 2) {
      const len = readVarint(b, st);
      featureSlices.push([st.p, st.p + len]);
      st.p += len;
    } else if (fn === 3 && wt === 2) {
      const len = readVarint(b, st);
      keys.push(decodeUtf8(b, st.p, st.p + len));
      st.p += len;
    } else if (fn === 4 && wt === 2) {
      const len = readVarint(b, st);
      const vEnd = st.p + len;
      values.push(parseValue(b, vEnd, st));
      st.p = vEnd;
    } else if (fn === 5 && wt === 0) {
      extent = readVarint(b, st) || 4096;
    } else {
      skipField(b, st, wt);
    }
  }

  if (!name || (wantedLayers && !wantedLayers.has(name))) return null;

  const features: MvtFeature[] = [];
  for (let f = 0; f < featureSlices.length; f++) {
    const [fStart, fEnd] = featureSlices[f];
    const fst = { p: fStart };
    let type = 0;
    const tags: number[] = [];
    const geomInts: number[] = [];

    while (fst.p < fEnd) {
      const tag = readVarint(b, fst);
      const fn = Math.floor(tag / 8);
      const wt = tag & 7;
      if (fn === 2 && wt === 2) {
        const len = readVarint(b, fst);
        const pEnd = fst.p + len;
        while (fst.p < pEnd) tags.push(readVarint(b, fst));
      } else if (fn === 3 && wt === 0) {
        type = readVarint(b, fst);
      } else if (fn === 4 && wt === 2) {
        const len = readVarint(b, fst);
        const pEnd = fst.p + len;
        while (fst.p < pEnd) geomInts.push(readVarint(b, fst));
      } else {
        skipField(b, fst, wt);
      }
    }

    const props: Record<string, string | number | boolean> = {};
    for (let i = 0; i + 1 < tags.length; i += 2) {
      const k = keys[tags[i]];
      const v = values[tags[i + 1]];
      if (k !== undefined && v !== undefined) props[k] = v;
    }

    const rings = decodeGeometryRings(geomInts);
    if (rings.length > 0) features.push({ type, props, rings });
  }

  return { name, extent, features };
}

/**
 * MVT(.pbf, 필요시 gzip 해제) 바이트 배열을 레이어 맵으로 디코드합니다.
 */
export function decodeMvtTile(
  rawBytes: Uint8Array,
  wantedLayers?: Set<string>,
): Record<string, MvtLayer> {
  const bytes =
    rawBytes.length >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b
      ? gunzipSync(rawBytes)
      : rawBytes;
  const st = { p: 0 };
  const layers: Record<string, MvtLayer> = {};
  while (st.p < bytes.length) {
    const tag = readVarint(bytes, st);
    const fn = Math.floor(tag / 8);
    const wt = tag & 7;
    if (fn === 3 && wt === 2) {
      const len = readVarint(bytes, st);
      const end = Math.min(bytes.length, st.p + len);
      const layer = parseLayer(bytes, st.p, end, wantedLayers);
      if (layer) layers[layer.name] = layer;
      st.p = end;
    } else {
      skipField(bytes, st, wt);
    }
  }
  return layers;
}

/** 2D Shoelace 부호 면적 (Y-down 타일 좌표 기준 양수 = 외곽선 CW) */
export function ringSignedArea(pts: MvtRingPoint[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

/** 폴리곤 피처의 외곽 링만 추립니다(중정/구멍 링 제외). */
export function extractOuterRings(rings: MvtRingPoint[][]): MvtRingPoint[][] {
  if (rings.length <= 1) return rings;
  const outers = rings.filter((r) => ringSignedArea(r) > 0);
  return outers.length > 0 ? outers : [rings[0]];
}

/** 구멍(섬)이 있는 물 다각형을 한 고리로 잇습니다(짝홀 채우기에서 구멍만 빠짐). C++ 짝: mvt_decode.h `ringsWithHoles`. */
export function ringsWithHoles(rings: MvtRingPoint[][]): MvtRingPoint[][] {
  const out: MvtRingPoint[][] = [];
  for (const r of rings) {
    if (r.length < 3) continue;
    if (!out.length || ringSignedArea(r) > 0) { out.push([...r]); continue; }
    const o = out[out.length - 1], back = o[0];
    o.push(back);
    for (const p of r) o.push(p);
    o.push(r[0], back);
  }
  return out;
}

export function lonLatToTileXY(lat: number, lon: number, z: number): TileCoord {
  const n = 1 << z;
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const x = Math.max(0, Math.min(n - 1, Math.floor(((lon + 180) / 360) * n)));
  const y = Math.max(
    0,
    Math.min(n - 1, Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n)),
  );
  return { z, x, y };
}

export function tileListForRadius(lat: number, lon: number, radiusM: number, z: number): TileCoord[] {
  const dLat = radiusM / 111320;
  const dLon = radiusM / (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const tl = lonLatToTileXY(lat + dLat, lon - dLon, z);
  const br = lonLatToTileXY(lat - dLat, lon + dLon, z);
  const out: TileCoord[] = [];
  for (let ty = tl.y; ty <= br.y; ty++) {
    for (let tx = tl.x; tx <= br.x; tx++) {
      out.push({ z, x: tx, y: ty });
    }
  }
  return out;
}

/** 타일 내부 좌표 (u, v ∈ [0, extent]) -> 위경도 변환 */
export function tilePointToLonLat(
  tx: number,
  ty: number,
  z: number,
  u: number,
  v: number,
  extent: number,
): { lat: number; lon: number } {
  const n = 1 << z;
  const lon = ((tx + u / extent) / n) * 360 - 180;
  const mercN = Math.PI - (2 * Math.PI * (ty + v / extent)) / n;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(mercN) - Math.exp(-mercN)));
  return { lat, lon };
}

let forceRefreshTileTemplate = false;

function invalidateTileUrlTemplate(): void {
  cachedTemplatePromise = null;
  forceRefreshTileTemplate = true;
}

async function getTileUrlTemplate(): Promise<string> {
  if (!cachedTemplatePromise) {
    const skipDisk = forceRefreshTileTemplate;
    forceRefreshTileTemplate = false;
    cachedTemplatePromise = (async () => {
      if (!skipDisk) {
        const diskTpl = await readJsonDiskCache<string>('tilejson_planet_v1');
        if (diskTpl && diskTpl.includes('{z}')) return diskTpl;
      }
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 8000);
      try {
        const res = await fetch(PLANET_TILEJSON_URL, { signal: ctl.signal });
        if (!res.ok) { cachedTemplatePromise = null; return FALLBACK_TILE_TEMPLATE; }
        const json = await res.json();
        const t = Array.isArray(json?.tiles) ? json.tiles[0] : null;
        if (typeof t === 'string' && t.includes('{z}')) { writeJsonDiskCache('tilejson_planet_v1', t, 24 * 3600_000); return t; }
        cachedTemplatePromise = null; return FALLBACK_TILE_TEMPLATE;
      } catch {
        cachedTemplatePromise = null; return FALLBACK_TILE_TEMPLATE;
      } finally { clearTimeout(timer); }
    })();
  }
  return cachedTemplatePromise;
}

/**
 * 바이너리 응답 바이트를 안전하게 수신합니다.
 * React Native에서는 whatwg-fetch(Blob -> FileReader.readAsDataURL) 경로 대신
 * XMLHttpRequest responseType='arraybuffer'를 직접 사용해 네이티브 base64 디코드 경로를 탑니다.
 */
async function fetchBinaryBytes(url: string, signal: AbortSignal): Promise<Uint8Array> {
  if (signal.aborted) throw new Error('MVT aborted');
  const isRn = isReactNativeRuntime() || (typeof navigator !== 'undefined' && navigator.product === 'ReactNative');
  if (isRn && typeof XMLHttpRequest !== 'undefined') {
    return new Promise<Uint8Array>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      let settled = false;
      const cleanup = () => signal.removeEventListener('abort', onAbort);
      const finish = (cb: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        cb();
      };
      const onAbort = () => {
        try { xhr.abort(); } catch { /* noop */ }
        finish(() => reject(new Error('MVT aborted')));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      xhr.open('GET', url, true);
      xhr.responseType = 'arraybuffer';
      xhr.timeout = TILE_TIMEOUT_MS;
      xhr.onload = () => {
        finish(() => {
          const buf = xhr.response as ArrayBuffer | null | undefined;
          if (xhr.status >= 200 && xhr.status < 300 && buf && typeof buf.byteLength === 'number') {
            resolve(new Uint8Array(buf));
          } else {
            reject(new Error(`MVT HTTP ${xhr.status || 0}`));
          }
        });
      };
      xhr.onerror = () => finish(() => reject(new Error('MVT XHR network error')));
      xhr.ontimeout = () => finish(() => reject(new Error('MVT XHR timeout')));
      xhr.send();
    });
  }

  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`MVT HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * 단일 OpenFreeMap `.pbf` 타일을 가져옵니다(메모리 LRU + 디스크 영구 캐시, 실패 시 null 또는 throw).
 * `cache: false` 면 메모리 캐시에 **넣지 않습니다**(있으면 읽고, 기기에는 저장합니다). 먼 건물처럼 한 번에 수십 장을 받는 쪽이 24 장짜리 캐시에서
 * 가까운 건물·도시 마스크가 쓰는 타일을 밀어내지 않게.
 */
export async function fetchMvtTileRaw(
  tile: TileCoord,
  opts: { signal?: AbortSignal; cache?: boolean; forceRefresh?: boolean; lite?: boolean } = {},
): Promise<Uint8Array> {
  const { signal, cache, forceRefresh } = opts;
  if (opts.lite) {
    const lite = await fetchLiteTile(tile, signal, forceRefresh);
    if (lite) return lite;
  }
  return shareInFlight(`${tile.z}/${tile.x}/${tile.y}|${cache !== false ? 1 : 0}${forceRefresh ? 1 : 0}`, signal,
    (sig) => loadMvtTileRaw(tile, { signal: sig, cache, forceRefresh }));
}

/** 가벼운 타일(건물 없는 땅 · 줌 14 는 건물 윤곽만). 서버에 없으면 null → 온전한 타일. 온전한 타일을 이미 갖고 있으면 받지 않음 */
async function fetchLiteTile(tile: TileCoord, signal?: AbortSignal, forceRefresh = false): Promise<Uint8Array | null> {
  const key = `${tile.z}/${tile.x}/${tile.y}`, name = `lite1/${key}`;
  const have = forceRefresh ? undefined : rawTileCache.get(name) ?? rawTileCache.get(key);
  if (have) return have;
  return shareInFlight(name, signal, async (sig) => {
    const disk = getMvtDiskCacheAdapter(), diskName = `lite1/${await geoTileTag('mvt-lite', tile.z, tile.x, tile.y)}${key}`;
    const saved = forceRefresh ? null : await disk?.read(diskName).catch(() => null);
    const got = saved?.length ? saved : await fetchCustomMvtLiteTile(tile.z, tile.x, tile.y, sig);
    if (!got) return new Uint8Array(0);
    const bytes = got[0] === 0x1f && got[1] === 0x8b ? (await nativeGunzipAsync(got)) ?? gunzipSync(got) : got;
    rememberRawTile(name, bytes);
    if (got !== saved) try { disk?.write(diskName, got); } catch { /* 저장 실패는 다음에 다시 받음 */ }
    return bytes;
  }).then((b) => (b.length ? b : null)).catch((err) => { if (signal?.aborted) throw err; return null; });
}
/** 건물이 점지도로만 든 가벼운 타일인가(필드 15 가 맨 앞) */
const isLiteTile = (raw: Uint8Array) => raw[0] === 0x7a;

async function loadMvtTileRaw(
  tile: TileCoord,
  opts: { signal?: AbortSignal; cache?: boolean; forceRefresh?: boolean },
): Promise<Uint8Array> {
  const key = `${tile.z}/${tile.x}/${tile.y}`;
  if (!opts.forceRefresh) {
    const hit = rawTileCache.get(key);
    if (hit) {
      rawTileCache.delete(key);
      rawTileCache.set(key, hit);
      return hit;
    }
  }

  const maybeGunzipAsync = async (b: Uint8Array): Promise<Uint8Array> =>
    b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b
      ? ((await nativeGunzipAsync(b)) ?? gunzipSync(b))
      : b;

  // 서버 파일 이름이 들어가 새로 구우면 다시 받음. sea4 = 권역 경계 겹침에서 도로(transportation)가 빠진 옛 타일을 읽지 않게
  const diskKey = `sea4/${await geoTileTag('mvt', tile.z, tile.x, tile.y)}${key}`;
  const diskCache = getMvtDiskCacheAdapter();
  if (!opts.forceRefresh && diskCache) {
    try {
      const diskRaw = await diskCache.read(diskKey);
      if (diskRaw && diskRaw.length > 0) {
        const diskBytes = await maybeGunzipAsync(diskRaw);
        if (opts.cache !== false) {
          rememberRawTile(key, diskBytes);
        }
        return diskBytes;
      }
    } catch { /* ignore disk read error */ }
  }

  const buildUrl = (tpl: string) =>
    tpl
      .replace('{z}', String(tile.z))
      .replace('{x}', String(tile.x))
      .replace('{y}', String(tile.y));

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TILE_TIMEOUT_MS);
  const onAbort = () => ctl.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const miss = { failed: false };
    let rawBytes: Uint8Array | null = await fetchCustomMvtTile(tile.z, tile.x, tile.y, ctl.signal, miss);
    if (!rawBytes) {
      let tpl = await getTileUrlTemplate();
      try {
        rawBytes = await fetchBinaryBytes(buildUrl(tpl), ctl.signal);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if ((msg.includes('HTTP 404') || msg.includes('HTTP 410')) && !ctl.signal.aborted) {
          invalidateTileUrlTemplate();
          const nextTpl = await getTileUrlTemplate();
          if (nextTpl !== tpl) { tpl = nextTpl; rawBytes = await fetchBinaryBytes(buildUrl(tpl), ctl.signal); }
          else throw err;
        } else if (!ctl.signal.aborted && !opts.signal?.aborted) {
          await new Promise<void>((r) => setTimeout(r, 300));
          if (ctl.signal.aborted) throw err;
          rawBytes = await fetchBinaryBytes(buildUrl(tpl), ctl.signal);
        } else {
          throw err;
        }
      }
    }
    const bytes = await maybeGunzipAsync(rawBytes);
    if (miss.failed) return bytes;   // 자세한 층 대신 받은 타일은 남기지 않음(남산타워처럼 형태가 빠진 채 굳음)
    if (opts.cache !== false) {
      rememberRawTile(key, bytes);
    }
    // `cache: false` 는 메모리 캐시만 건너뜁니다. 기기 저장은 늘 해야 먼 타일을 다시 받지 않습니다.
    try { getMvtDiskCacheAdapter()?.write(diskKey, bytes); } catch { /* ignore disk write error */ }
    return bytes;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}


const URBAN_LANDUSE = new Set([
  'residential', 'commercial', 'industrial', 'retail', 'railway',
  'construction', 'education', 'hospital', 'university', 'school',
  'military', 'harbour', 'port', 'garages', 'brownfield',
]);
const UNPAVED_SURFACES = new Set([
  'unpaved', 'gravel', 'dirt', 'earth', 'ground', 'sand', 'mud', 'compacted', 'fine_gravel',
]);
function classifyUrbanZoneCode(cls: string): number {
  if (cls === 'commercial' || cls === 'retail') return 1;
  if (cls === 'residential') return 2;
  if (cls === 'industrial' || cls === 'harbour' || cls === 'port' || cls === 'garages' || cls === 'military') return 3;
  if (cls === 'education' || cls === 'school' || cls === 'university' || cls === 'hospital' || cls === 'institutional') return 4;
  if (cls === 'construction' || cls === 'brownfield' || cls === 'quarry') return 5;
  if (cls === 'railway') return 6;
  if (cls === 'parking') return 10;
  if (cls === 'pitch' || cls === 'stadium' || cls === 'track') return 11;
  if (cls === 'greenhouse' || cls === 'greenhouse_horticulture') return 12;
  return 0;
}
const LANDCOVER_FOREST = new Set(['forest', 'wood', 'conservation', 'nature_reserve']);
const LANDCOVER_GRASS = new Set([
  'park', 'grass', 'grassland', 'meadow', 'cemetery', 'recreation_ground', 'village_green',
  'allotments', 'wetland', 'scrub', 'heath', 'reservoir', 'basin', 'golf_course',
]);
const LANDCOVER_FARM = new Set(['farmland', 'farmyard', 'paddy', 'orchard', 'vineyard']);
const LANDCOVER_SAND = new Set(['sand', 'beach', 'dune', 'mud', 'shingle']);
const LANDCOVER_BARE = new Set(['glacier', 'ice', 'rock', 'bare_rock', 'cliff', 'scree']);

function classifyNaturalLandcoverCode(cls: string): number {
  if (LANDCOVER_FOREST.has(cls)) return 1;
  if (LANDCOVER_GRASS.has(cls)) return 2;
  if (LANDCOVER_FARM.has(cls)) return 3;
  if (LANDCOVER_SAND.has(cls)) return 4;
  if (LANDCOVER_BARE.has(cls)) return 0;
  return -1;
}

export interface UrbanMaskResult {
  size: number;
  halfM: number;
  /** 0=자연/비도시, 255=도시·거주지 포장 지반 (행=+Z 남쪽, 열=+X 동쪽) */
  data: Uint8Array;
  /**
   * 2026-11-18 포장 지도(관측자 둘레 ±paveHalfM, paveSize²) — 칸마다 [시멘트 바닥, 활주로(255 = 지하차도 구멍)] 0~255 두 바이트(행=+Z 남쪽, 열=+X 동쪽).
   * 시멘트 = 건물 둘레 PAVE_BUILDING_APRON_M + 도로 가장자리(인도), 아스팔트 = 도로 폭(종류별 ROAD_WIDTH_M). 없으면 undefined.
   */
  pave?: { size: number; halfM: number; data: Uint8Array; lamp?: Uint8Array; pits?: PitList };
  /** 2026-11-18 큰 도로 가로등 자리(동 x, 남 z, m) 쌍. 관측자 둘레 ±PAVE_HALF_M. */
  lamps?: Float32Array;
  /** 2026-11-23 각 가로등이 도로 안쪽을 향하는 단위 방향(dx, dz) 쌍. */
  lampDirs?: Float32Array;
  /** 건물 덮개(0/255, 관측자 둘레 ±halfM, 512칸 ≈ 12.5 m). 고도의 건물 높이 깎기(demBuildingFlatten.ts)에 씁니다. */
  bld?: { size: number; halfM: number; data: Uint8Array };
  /**
   * 2026-11-19 건물 발자국 바깥 고리(동 x, 남 z, m 쌍을 이어 붙인 것, 닫는 점 없음). 관측자 둘레 ±FOOTPRINT_MAX_M 안, 너무 작은 것은 뺌.
   * 건물마다 바닥을 한 높이로 맞추는 데 씁니다(demBuildingFlatten.flattenFootprints).
   */
  footprints?: Float32Array[];
  /** 물(바다·호수·강, 0/255, 관측자 둘레 ±halfM, size²). 해발 0m 매립지/인공섬과 내륙 수면을 가르는 데 씁니다. */
  water?: Uint8Array;
  /** 고해상도 물 마스크(0~255, ±paveHalfM, paveSize²). 지형 위 호수·하천·운하 경계에 씁니다. */
  waterHi?: { size: number; halfM: number; data: Uint8Array };
  nearGround?: Uint8Array; nature?: Uint8Array;   // 실험: 포장 텍스처 아래 건물 거리 · 광장(nearGround.ts) / 위성 땅 종류 세 겹(landcoverTiles.ts)
  /** 도로망 그래프의 차도 지도(나무 · 신호등 자리용, 화면에는 안 씀) */
  roadMask?: RoadMask;
  /** 같은 것을 도시 지도 크기로(숲이 도로 위를 덮지 않게) */
  roadWide?: RoadMask;
  /** 4채널 토지피복 RGBA8 (size²×4: R=숲, G=초원·공원, B=논밭, A=모래·해변). 구버전 UMK2 캐시/네이티브에서는 undefined. */
  landcover?: Uint8Array;
  /** 세분 구역 코드(size², code*25: 1상업·2주거·3공업·4캠퍼스·5공사·6철도·7공항·8농로·9수로). UMK4 에서 제공. */
  zone?: Uint8Array;
  /** 교차로 3D 신호등 배치 (동 x, 남 z, m + 도로 안쪽 단위 방향). 캐시된 z=13 MVT 에서 계산. */
  signals?: StreetPropInstances;
  /**
   * 받지 못한 타일 수. 타일 하나가 늦거나 실패해도 나머지로 마스크를 만들기 때문에(전부 실패해야 null), 0 보다 크면 그 타일 자리의
   * 물·건물·도로가 빠진 **일부 마스크**입니다. 서 있을 자리 찾기가 "강·호수를 거르지 못했다"고 알리는 데 씁니다(2026-11-19).
   */
  failedTiles?: number;
}

/** 도로 종류(OpenMapTiles transportation class) → 차로 폭(m). 없는 종류(path·track·rail 등)는 그리지 않음. */
export const ROAD_WIDTH_M: Record<string, number> = {
  motorway: 24, trunk: 20, primary: 16, secondary: 12, tertiary: 8.5, minor: 5.5, service: 4,
};
/** 건물 둘레 시멘트 마당 폭(m) — 도로 인도 바깥으로 둥근 혹처럼 튀어나오지 않도록 건물 바로 둘레(3.5m)로 제한 */
export const PAVE_BUILDING_APRON_M = 3.5;
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
export const PAVE_HALF_M: number = PIPELINE_THRESHOLDS.lod.detailEndM;
export const PAVE_SIZE = 1024;
/**
 * 포장·도로 경계 SDF(Signed Distance Field) 반폭(텍셀).
 * 0.5(바이트 128)를 정확한 기하학적 경계(d = r)로 두고 ±PAVE_SDF_HALF_PX 텍셀 구간에 선형 거리를 기록합니다.
 * 쌍선형 보간(THREE.LinearFilter) 시 4개 코너 텍셀이 모두 클램프(0/255) 안쪽 선형 구간에 놓이므로,
 * 셰이더에서 0.5 등고선을 자르면 3.125 m 격자에서도 물결(Scalloping) 없이 완벽한 대각선 직선이 복원됩니다.
 */
export const PAVE_SDF_HALF_PX = 2.75;
/** 가로등을 세우는 큰 도로 종류. */
export const LAMP_ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary']);
/** 가로등 간격(m). 양쪽이 아니라 도로를 따라 한 개씩 일렬로 배치합니다. */
export const LAMP_SPACING_M = 34;
/** 건물 덮개 격자 한 변 칸 수(±3200 m 에서 12.5 m 칸). */
export const BLD_COVER_SIZE = 512;
/** 발자국을 모으는 범위(m, 관측자 둘레) — 고도 패치가 덮는 안쪽만 있으면 됩니다. */
export const FOOTPRINT_MAX_M = 1700;

const URBAN_LAYERS = new Set(['landuse', 'landcover', 'park', 'building', 'transportation', 'water', 'waterway', 'aeroway']);
const URBAN_MASK_MAGIC_V2 = 0x324b4d55; // 'UMK2'
const URBAN_MASK_MAGIC_V3 = 0x334b4d55; // 'UMK3' (UMK2 + 4ch RGBA landcover)
const URBAN_MASK_MAGIC_V4 = 0x344b4d55; // 'UMK4' (UMK3 + 1ch zoneGrid)
const URBAN_MEM_CACHE_MAX = 4;
const urbanMaskMemCache = new Map<string, UrbanMaskResult>();

function unpackUrbanMaskRaw(raw: Uint8Array, failedTiles = 0): UrbanMaskResult | null {
  try {
    if (raw.byteLength < 32) return null;
    const aligned = raw.byteOffset % 4 === 0
      ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
      : new Uint8Array(raw).buffer;
    const u32Header = new Uint32Array(aligned, 0, 8);
    const f32Header = new Float32Array(aligned, 0, 8);
    const magic = u32Header[0];
    if (magic !== URBAN_MASK_MAGIC_V2 && magic !== URBAN_MASK_MAGIC_V3 && magic !== URBAN_MASK_MAGIC_V4) return null;
    const size = u32Header[1];
    const halfM = f32Header[2];
    const pSize = u32Header[3];
    const pHalf = f32Header[4];
    const bldSize = u32Header[5];
    const lampsLen = u32Header[6];
    const fpCount = u32Header[7];

    let off = 32;
    const sliceU8 = (len: number) => {
      const s = new Uint8Array(aligned, off, len);
      off += len;
      return s;
    };
    const data = sliceU8(size * size);
    const paveData = sliceU8(pSize * pSize * 2);
    const lampPool = sliceU8(pSize * pSize);
    const bldCover = sliceU8(bldSize * bldSize);
    const waterGrid = sliceU8(size * size);
    const waterHi = sliceU8(pSize * pSize);
    const landcover = (magic === URBAN_MASK_MAGIC_V3 || magic === URBAN_MASK_MAGIC_V4) ? sliceU8(size * size * 4) : undefined;
    const zone = magic === URBAN_MASK_MAGIC_V4 ? sliceU8(size * size) : undefined;

    let fOff = (off + 3) & ~3;
    const lamps = new Float32Array(aligned, fOff, lampsLen);
    fOff += lampsLen * 4;
    const lampDirs = new Float32Array(aligned, fOff, lampsLen);
    fOff += lampsLen * 4;
    const fpLens = new Uint32Array(aligned, fOff, fpCount);
    fOff += fpCount * 4;
    const footprints: Float32Array[] = new Array(fpCount);
    for (let i = 0; i < fpCount; i++) {
      const len = fpLens[i];
      footprints[i] = new Float32Array(aligned, fOff, len);
      fOff += len * 4;
    }
    return {
      size,
      halfM,
      data,
      pave: { size: pSize, halfM: pHalf, data: paveData, lamp: lampPool },
      lamps,
      lampDirs,
      bld: { size: bldSize, halfM, data: bldCover },
      footprints,
      water: waterGrid,
      waterHi: { size: pSize, halfM: pHalf, data: waterHi },
      landcover,
      zone,
      failedTiles,
    };
  } catch {
    return null;
  }
}

async function unpackUrbanMaskAsync(compressed: Uint8Array): Promise<UrbanMaskResult | null> {
  try {
    const raw = (await nativeGunzipAsync(compressed)) ?? gunzipSync(compressed);
    return unpackUrbanMaskRaw(raw, 0);
  } catch {
    return null;
  }
}

/**
 * 관측자 반경 `halfM`(기본 3200m) 내 OpenFreeMap z=13 타일의 토지이용/건물 분포를 래스터화해
 * 시가지(회색 콘크리트/아스팔트)와 자연 녹지·산지를 구분하는 256×256 마스크를 생성합니다.
 */
export const mvtBridgeLoader: BridgeMvtLoader = {
  tileListForRadius,
  fetchMvtTileRaw: (tc) => fetchMvtTileRaw(tc, { lite: tc.z < 14 }),   // 도로 · 물만 봄
  decodeMvtTile,
  tilePointToLonLat,
  roadWidthM: ROAD_WIDTH_M,
};

export async function fetchUrbanMask(
  lat: number,
  lon: number,
  opts: { halfM?: number; size?: number; signal?: AbortSignal; forceRefresh?: boolean } = {},
): Promise<UrbanMaskResult | null> {
  const mask = await buildUrbanMask(lat, lon, opts);
  if (!mask || opts.signal?.aborted) return mask;
  const set = await loadBridgeSet(lat, lon, mvtBridgeLoader);
  if (opts.signal?.aborted) return mask;
  const out = await applyRoadGraph(mask, set, lat, lon, mvtBridgeLoader, PAVE_SDF_HALF_PX);
  if (opts.signal?.aborted) return out;
  const signals = out.signals ?? (await loadTrafficSignals(lat, lon, mvtBridgeLoader, 420, opts.signal, out).catch(() => null)) ?? undefined;
  return signals ? { ...out, signals } : out;
}

async function buildUrbanMask(
  lat: number,
  lon: number,
  opts: { halfM?: number; size?: number; signal?: AbortSignal; forceRefresh?: boolean } = {},
): Promise<UrbanMaskResult | null> {
  const halfM = opts.halfM ?? 3200;
  const size = opts.size ?? 256;
  const z = 13;
  const forceRefresh = Boolean(opts.forceRefresh);
  const maskCacheKey = `urban_mask_v15_${z}_${lat.toFixed(5)}_${lon.toFixed(5)}_${halfM}_${size}_${PAVE_SIZE}`;
  if (!forceRefresh) {
    const memHit = urbanMaskMemCache.get(maskCacheKey);
    if (memHit) {
      urbanMaskMemCache.delete(maskCacheKey);
      urbanMaskMemCache.set(maskCacheKey, memHit);
      return memHit;
    }
    const urbanDiskCache = getMvtDiskCacheAdapter();
    if (urbanDiskCache) {
      const tCache = perfStart('MVT', `readUrbanMaskCache(${lat.toFixed(3)},${lon.toFixed(3)})`);
      try {
        const cachedBytes = await urbanDiskCache.read(`${await geoDataStamp(lat, lon)}${maskCacheKey}`);
        if (opts.signal?.aborted) return null;
        if (cachedBytes && cachedBytes.length > 0) {
          const unpacked = await unpackUrbanMaskAsync(cachedBytes);
          if (unpacked) {
            perfEnd(tCache, `hit ${Math.round(cachedBytes.length / 1024)}KB`);
            urbanMaskMemCache.set(maskCacheKey, unpacked);
            while (urbanMaskMemCache.size > URBAN_MEM_CACHE_MAX) {
              const oldest = urbanMaskMemCache.keys().next().value;
              if (oldest !== undefined) urbanMaskMemCache.delete(oldest);
              else break;
            }
            return unpacked;
          }
        }
        perfEnd(tCache, 'miss');
      } catch {
        perfEnd(tCache, 'err');
      }
    }
  }
  const stamp = await geoDataStamp(lat, lon);   // 받기 전에 — 받는 사이 서버 목록이 바뀌면 다음에 다시 만듦
  const tiles = tileListForRadius(lat, lon, halfM, z);
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));

  const tFetch = perfStart('MVT', `fetchUrbanRaw(${tiles.length} tiles)`);
  const fetched = await Promise.all(
    tiles.map(async (tc) => {
      try {
        const raw = await fetchMvtTileRaw(tc, { signal: opts.signal, forceRefresh, lite: true });
        return { tc, raw };
      } catch {
        return null;
      }
    }),
  );
  // 가벼운 타일에는 건물이 점지도뿐이라, 윤곽이 필요한 안쪽만 줌 14 로. 3D 건물이 어차피 받는 타일(1 km)은 온전한 것을 나눠 씀
  const slim = new Set(fetched.flatMap((t) => (t && isLiteTile(t.raw) ? [`${t.tc.x}/${t.tc.y}`] : [])));
  const own = new Set(tileListForRadius(lat, lon, BAKED_FROM_M, 14).map((t) => `${t.x}/${t.y}`));
  const inner = tileListForRadius(lat, lon, FOOTPRINT_MAX_M, 14).filter((t) => slim.has(`${t.x >> 1}/${t.y >> 1}`));
  const outlines = await Promise.all(inner.map(async (tc) => ({ tc, raw: await fetchMvtTileRaw(tc, { signal: opts.signal, forceRefresh, lite: !own.has(`${tc.x}/${tc.y}`) }).catch(() => null) })));
  perfEnd(tFetch);
  if (opts.signal?.aborted) return null;
  const okTiles: { tc: TileCoord; raw: Uint8Array }[] = fetched.filter((t): t is NonNullable<typeof t> => t !== null);
  const missing = tiles.length - okTiles.length + outlines.filter((t) => !t.raw).length;
  if (okTiles.length === 0) return null;
  const tRaster = perfStart('MVT', `decode+rasterizeUrban(size=${size}, pave=${PAVE_SIZE})`);

  // 1순위: C++ 원스톱 경로 (Protobuf 디코드 + 좌표 변환 + 도시 마스크/SDF/가로등 래스터화를 백그라운드에서 일괄 수행)
  let packedRaw = await nativeRasterizeUrbanMaskFromPbf({
    size,
    pSize: PAVE_SIZE,
    bldSize: BLD_COVER_SIZE,
    centerLat: lat,
    centerLon: lon,
    halfM,
    pHalf: PAVE_HALF_M,
    tiles: [...okTiles, ...outlines.filter((t): t is { tc: TileCoord; raw: Uint8Array } => t.raw !== null)].map(({ tc, raw }) => ({ z: tc.z, x: tc.x, y: tc.y, bytes: raw })),
  });

  // 2순위 폴백: 구버전 네이티브/WASM 환경에서는 JS MVT 디코드 후 명령 버퍼를 전달
  if (!packedRaw && !opts.signal?.aborted) {
    // JS 는 점지도를 읽지 않으므로 온전한 타일로 바꿔 놓고 시작
    for (const t of okTiles) if (isLiteTile(t.raw)) t.raw = await fetchMvtTileRaw(t.tc, { signal: opts.signal, forceRefresh }).catch(() => t.raw);
    const toLocal = (tc: TileCoord, u: number, v: number, ext: number) => {
      const ll = tilePointToLonLat(tc.x, tc.y, tc.z, u, v, ext);
      return {
        x: (ll.lon - lon) * mPerDegLon,
        z: -(ll.lat - lat) * mPerDegLat,
      };
    };
    const WATERWAY_HALF_M_NATIVE: Record<string, number> = {
      river: 7.0, canal: 5.5, stream: 2.2, drain: 1.6, ditch: 1.4,
    };
    const metaArr: number[] = [];
    const coordArr: number[] = [];
    const pushCmd = (op: number, p0: number, p1: number, tc: TileCoord, ext: number, ring: MvtRingPoint[]) => {
      const n = ring.length;
      if (n < 2) return;
      metaArr.push(op, p0, p1, n);
      for (let i = 0; i < n; i++) {
        const p = toLocal(tc, ring[i].x, ring[i].y, ext);
        coordArr.push(p.x, p.z);
      }
    };
    for (const { tc, raw } of okTiles) {
      const layers = decodeMvtTile(raw, URBAN_LAYERS);
      const lu = layers.landuse;
      if (lu) {
        for (const f of lu.features) {
          if (f.type !== 3) continue;
          const cls = String(f.props.class ?? '').toLowerCase();
          const zc = classifyUrbanZoneCode(cls);
          if (zc > 0) {
            for (const r of extractOuterRings(f.rings)) pushCmd(0, zc, 0, tc, lu.extent, r);
          } else {
            const lcCode = classifyNaturalLandcoverCode(cls);
            if (lcCode >= 0) {
              for (const r of extractOuterRings(f.rings)) pushCmd(1, lcCode, 0, tc, lu.extent, r);
            }
          }
        }
      }
      const lc = layers.landcover;
      if (lc) {
        for (const f of lc.features) {
          if (f.type !== 3) continue;
          const cls = String(f.props.class ?? '').toLowerCase();
          const lcCode = classifyNaturalLandcoverCode(cls);
          if (lcCode < 0) continue;
          for (const r of extractOuterRings(f.rings)) pushCmd(1, lcCode, 0, tc, lc.extent, r);
        }
      }
      const pk = layers.park;
      if (pk) {
        for (const f of pk.features) {
          if (f.type !== 3) continue;
          for (const r of extractOuterRings(f.rings)) pushCmd(1, 2, 0, tc, pk.extent, r);
        }
      }
      const bld = layers.building;
      if (bld) {
        for (const f of bld.features) {
          if (f.type !== 3) continue;
          for (const r of extractOuterRings(f.rings)) pushCmd(2, 0, 0, tc, bld.extent, r);
        }
      }
      const tr = layers.transportation;
      if (tr) {
        for (const f of tr.features) {
          if (f.type !== 2) continue;
          if (String(f.props.brunnel ?? '') === 'tunnel') continue;
          const cls = String(f.props.class ?? '').toLowerCase();
          const w = ROAD_WIDTH_M[cls];
          if (w) {
            const lit = LAMP_ROAD_CLASSES.has(cls) ? 1 : 0;
            const isCement = cls === 'service' ? 2 : 0;
            const noSidewalk = (cls === 'motorway' || cls === 'trunk' || Number(f.props.ramp) === 1) ? 4 : 0;
            for (const line of f.rings) pushCmd(5, w, lit | isCement | noSidewalk, tc, tr.extent, line);
          } else {
            const surf = String(f.props.surface ?? '').toLowerCase();
            if (cls === 'track' || UNPAVED_SURFACES.has(surf)) {
              const rM = cls === 'track' ? 11 : 9;
              for (const line of f.rings) pushCmd(8, rM, 0, tc, tr.extent, line);
            }
          }
        }
      }
      const wt = layers.water;
      if (wt) {
        for (const f of wt.features) {
          if (f.type !== 3) continue;
          for (const r of ringsWithHoles(f.rings)) pushCmd(3, 0, 0, tc, wt.extent, r);
        }
      }
      const ww = layers.waterway;
      if (ww) {
        for (const f of ww.features) {
          if (f.type !== 2) continue;
          const br = String(f.props.brunnel ?? '');
          if (br === 'tunnel' || br === 'culvert') continue;
          const cls = String(f.props.class ?? '').toLowerCase();
          const rM = WATERWAY_HALF_M_NATIVE[cls] ?? 2.5;
          for (const line of f.rings) pushCmd(6, rM, 0, tc, ww.extent, line);
        }
      }
      const aero = layers.aeroway;
      if (aero) {
        for (const f of aero.features) {
          const cls = String(f.props.class ?? '').toLowerCase();
          const isRunway = cls === 'runway';
          if (f.type === 3) {
            const sub = isRunway ? 1 : (cls === 'taxiway' || cls === 'apron') ? 2 : 0;
            for (const r of extractOuterRings(f.rings)) pushCmd(4, sub, 0, tc, aero.extent, r);
          } else if (f.type === 2) {
            const rM = isRunway ? 22.5 : cls === 'taxiway' ? 9 : 0;
            if (rM > 0) {
              const ch = isRunway ? 1 : 0;
              for (const line of f.rings) pushCmd(7, rM, ch, tc, aero.extent, line);
            }
          }
        }
      }
    }
    packedRaw = await nativeRasterizeUrbanMask({
      size,
      pSize: PAVE_SIZE,
      bldSize: BLD_COVER_SIZE,
      halfM,
      pHalf: PAVE_HALF_M,
      cmdCount: metaArr.length / 4,
      cmdMeta: Float32Array.from(metaArr),
      cmdCoords: Float32Array.from(coordArr),
    });
  }
  if (opts.signal?.aborted || !packedRaw) {
    perfEnd(tRaster, 'unavailable');
    return null;
  }
  const result = unpackUrbanMaskRaw(packedRaw, missing);
  if (!result) {
    perfEnd(tRaster, 'unpack_err');
    return null;
  }
  perfEnd(tRaster, `native lamps=${(result.lamps?.length ?? 0) / 2}, footprints=${result.footprints?.length ?? 0}`);
  if (result.failedTiles === 0) {
    urbanMaskMemCache.set(maskCacheKey, result);
    while (urbanMaskMemCache.size > URBAN_MEM_CACHE_MAX) {
      const oldest = urbanMaskMemCache.keys().next().value;
      if (oldest !== undefined) urbanMaskMemCache.delete(oldest);
      else break;
    }
    if (getMvtDiskCacheAdapter()) {
      setTimeout(() => {
        void (async () => {
          try {
            const gz = (await nativeGzipAsync(packedRaw)) ?? gzipSync(packedRaw, { level: 1 });
            getMvtDiskCacheAdapter()?.write(`${stamp}${maskCacheKey}`, gz);
          } catch { /* ignore cache pack error */ }
        })();
      }, 60);
    }
  }
  return result;
}
