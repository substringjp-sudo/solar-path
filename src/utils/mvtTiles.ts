/**
 * mvtTiles.ts — OpenFreeMap(OpenMapTiles) MVT(.pbf) 벡터 타일 디코더 및 도시 토지피복 래스터라이저.
 *
 * - 외부 라이브러리(pbf 등) 없이 순수 TypeScript + 기존 `fflate` 만으로 MVT protobuf 를 해석합니다.
 * - `wantedLayers` 로 관심 레이어(`building`, `landuse`, `landcover`, `park`)만 선별 파싱해 모바일에서도 빠르게 동작합니다.
 */
import { gunzipSync, gzipSync } from 'fflate';
import { perfStart, perfEnd } from './perfTrace';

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
const RAW_CACHE_MAX = 24;

let cachedTemplatePromise: Promise<string> | null = null;
const rawTileCache = new Map<string, Uint8Array>();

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
  else if (wt === 2) st.p += readVarint(b, st);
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

async function getTileUrlTemplate(): Promise<string> {
  if (!cachedTemplatePromise) {
    cachedTemplatePromise = (async () => {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 4500);
      try {
        const res = await fetch(PLANET_TILEJSON_URL, { signal: ctl.signal });
        if (!res.ok) return FALLBACK_TILE_TEMPLATE;
        const json = await res.json();
        const t = Array.isArray(json?.tiles) ? json.tiles[0] : null;
        return typeof t === 'string' && t.includes('{z}') ? t : FALLBACK_TILE_TEMPLATE;
      } catch {
        return FALLBACK_TILE_TEMPLATE;
      } finally {
        clearTimeout(timer);
      }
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
  const isNodeOrBrowserDom =
    (typeof process !== 'undefined' && Boolean((process as { versions?: { node?: string } }).versions?.node)) ||
    (typeof document !== 'undefined' && typeof window !== 'undefined');
  if (!isNodeOrBrowserDom && typeof XMLHttpRequest !== 'undefined') {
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

type MvtDiskCacheAdapter = {
  read(key: string): Promise<Uint8Array | null>;
  write(key: string, bytes: Uint8Array): void;
};
let mvtDiskCacheAdapter: MvtDiskCacheAdapter | null = null;
/** 앱 기동 시 네이티브 파일시스템 기반 MVT 타일 디스크 캐시를 연결합니다(Node 하네스 호환 유지). */
export function setMvtDiskCacheAdapter(adapter: MvtDiskCacheAdapter | null): void {
  mvtDiskCacheAdapter = adapter;
}

export async function readAuxBinaryCache(key: string): Promise<Uint8Array | null> {
  if (!mvtDiskCacheAdapter) return null;
  try {
    return await mvtDiskCacheAdapter.read(key);
  } catch {
    return null;
  }
}

export function writeAuxBinaryCache(key: string, bytes: Uint8Array): void {
  if (!mvtDiskCacheAdapter) return;
  try {
    mvtDiskCacheAdapter.write(key, bytes);
  } catch {
    // ignore disk cache write failure
  }
}

/**
 * 단일 OpenFreeMap `.pbf` 타일을 가져옵니다(메모리 LRU + 디스크 영구 캐시, 실패 시 null 또는 throw).
 * `cache: false` 면 캐시에 **넣지 않습니다**(있으면 읽습니다). 먼 건물처럼 한 번에 수십 장을 받는 쪽이 24 장짜리 캐시에서
 * 가까운 건물·도시 마스크가 쓰는 타일을 밀어내지 않게.
 */
export async function fetchMvtTileRaw(
  tile: TileCoord,
  opts: { signal?: AbortSignal; cache?: boolean } = {},
): Promise<Uint8Array> {
  const key = `${tile.z}/${tile.x}/${tile.y}`;
  const hit = rawTileCache.get(key);
  if (hit) {
    rawTileCache.delete(key);
    rawTileCache.set(key, hit);
    return hit;
  }

  if (mvtDiskCacheAdapter) {
    try {
      const diskBytes = await mvtDiskCacheAdapter.read(key);
      if (diskBytes && diskBytes.length > 0) {
        if (opts.cache !== false) {
          rawTileCache.set(key, diskBytes);
          while (rawTileCache.size > RAW_CACHE_MAX) {
            const oldest = rawTileCache.keys().next().value;
            if (oldest !== undefined) rawTileCache.delete(oldest);
            else break;
          }
        }
        return diskBytes;
      }
    } catch { /* ignore disk read error */ }
  }

  const tpl = await getTileUrlTemplate();
  const url = tpl
    .replace('{z}', String(tile.z))
    .replace('{x}', String(tile.x))
    .replace('{y}', String(tile.y));

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TILE_TIMEOUT_MS);
  const onAbort = () => ctl.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const bytes = await fetchBinaryBytes(url, ctl.signal);
    if (opts.cache !== false) {
      rawTileCache.set(key, bytes);
      while (rawTileCache.size > RAW_CACHE_MAX) {
        const oldest = rawTileCache.keys().next().value;
        if (oldest !== undefined) rawTileCache.delete(oldest);
        else break;
      }
      try { mvtDiskCacheAdapter?.write(key, bytes); } catch { /* ignore disk write error */ }
    }
    return bytes;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

/** 다각형 하나를 래스터 버퍼(`size×size`, 범위 `±halfM`)에 스캔라인 채움 */
function fillPolygonXZ(
  buf: Uint8Array,
  size: number,
  halfM: number,
  pts: { x: number; z: number }[],
  value: number,
): void {
  const n = pts.length;
  if (n < 3) return;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    if (pts[i].z < minZ) minZ = pts[i].z;
    if (pts[i].z > maxZ) maxZ = pts[i].z;
  }
  const scale = size / (2 * halfM);
  const row0 = Math.max(0, Math.floor((minZ + halfM) * scale));
  const row1 = Math.min(size - 1, Math.ceil((maxZ + halfM) * scale));
  const xs: number[] = [];

  for (let row = row0; row <= row1; row++) {
    const z = -halfM + ((row + 0.5) / size) * 2 * halfM;
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const zi = pts[i].z;
      const zj = pts[j].z;
      if ((zi > z) !== (zj > z)) {
        const x = pts[i].x + ((z - zi) / (zj - zi)) * (pts[j].x - pts[i].x);
        xs.push(x);
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const col0 = Math.max(0, Math.floor((xs[k] + halfM) * scale));
      const col1 = Math.min(size - 1, Math.floor((xs[k + 1] + halfM) * scale));
      const base = row * size;
      for (let col = col0; col <= col1; col++) buf[base + col] = value;
    }
  }
}

const URBAN_LANDUSE = new Set([
  'residential', 'commercial', 'industrial', 'retail', 'railway',
  'construction', 'education', 'hospital', 'university', 'school',
  'military', 'harbour', 'port', 'garages', 'brownfield',
]);
const NATURAL_LANDUSE = new Set([
  'park', 'forest', 'grass', 'meadow', 'farmland', 'farmyard', 'orchard',
  'vineyard', 'cemetery', 'recreation_ground', 'village_green', 'allotments',
  'reservoir', 'basin', 'conservation', 'nature_reserve', 'wetland',
]);
const NATURAL_LANDCOVER = new Set([
  'wood', 'forest', 'grass', 'wetland', 'sand', 'glacier', 'farmland',
]);

export interface UrbanMaskResult {
  size: number;
  halfM: number;
  /** 0=자연/비도시, 255=도시·거주지 포장 지반 (행=+Z 남쪽, 열=+X 동쪽) */
  data: Uint8Array;
  /**
   * 2026-11-18 포장 지도(관측자 둘레 ±paveHalfM, paveSize²) — 칸마다 [시멘트, 아스팔트] 0~255 두 바이트(행=+Z 남쪽, 열=+X 동쪽).
   * 시멘트 = 건물 둘레 PAVE_BUILDING_APRON_M + 도로 가장자리(인도), 아스팔트 = 도로 폭(종류별 ROAD_WIDTH_M). 없으면 undefined.
   */
  pave?: { size: number; halfM: number; data: Uint8Array; lamp?: Uint8Array };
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
  /**
   * 받지 못한 타일 수. 타일 하나가 늦거나 실패해도 나머지로 마스크를 만들기 때문에(전부 실패해야 null), 0 보다 크면 그 타일 자리의
   * 물·건물·도로가 빠진 **일부 마스크**입니다. 서 있을 자리 찾기가 "강·호수를 거르지 못했다"고 알리는 데 씁니다(2026-11-19).
   */
  failedTiles?: number;
}

/** 도로 종류(OpenMapTiles transportation class) → 차로 폭(m). 없는 종류(path·track·rail 등)는 그리지 않음. */
export const ROAD_WIDTH_M: Record<string, number> = {
  motorway: 24, trunk: 20, primary: 16, secondary: 12, tertiary: 10, minor: 7, service: 5,
};
/** 도로 양옆 인도·갓길(시멘트) 폭(m) */
export const ROAD_SIDEWALK_M = 3.5;
/** 건물 둘레 시멘트 마당 폭(m) — 도로 인도 바깥으로 둥근 혹처럼 튀어나오지 않도록 건물 바로 둘레(3.5m)로 제한 */
export const PAVE_BUILDING_APRON_M = 3.5;
export const PAVE_HALF_M = 1600;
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
/** 빛 웅덩이 반지름(m) — 가로등 높이 9 m 안팎의 바닥 조도 퍼짐. */
export const LAMP_POOL_R_M = 13;
export const LAMP_MAX = 18000;
/** 건물 덮개 격자 한 변 칸 수(±3200 m 에서 12.5 m 칸). */
export const BLD_COVER_SIZE = 512;
/** 발자국을 모으는 범위(m, 관측자 둘레) — 고도 패치가 덮는 안쪽만 있으면 됩니다. */
export const FOOTPRINT_MAX_M = 1700;
/** 이보다 작은 발자국(m², 대략)은 모으지 않습니다 — 창고 문짝·정자 같은 것. */
export const FOOTPRINT_MIN_AREA_M2 = 12;

/** 선분 둘레 반지름 r(m)의 부호 거리장(SDF, d=r 에서 0.5·value)을 기록(최댓값). buf 는 stride 2 의 채널 ch. */
function stampSegment(buf: Uint8Array, size: number, halfM: number, ch: number,
  a: { x: number; z: number }, b: { x: number; z: number }, rM: number, value: number): void {
  const scale = size / (2 * halfM);
  const ax = (a.x + halfM) * scale, az = (a.z + halfM) * scale, bx = (b.x + halfM) * scale, bz = (b.z + halfM) * scale;
  const r = rM * scale;
  const sdfW = PAVE_SDF_HALF_PX;
  const rOut = r + sdfW;
  const rOut2 = rOut * rOut;
  const hasInner = r >= sdfW;
  const rIn2 = hasInner ? (r - sdfW) * (r - sdfW) : -1;
  const invSpan = 1 / (2 * sdfW);
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - rOut - 1)), x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx) + rOut + 1));
  const z0 = Math.max(0, Math.floor(Math.min(az, bz) - rOut - 1)), z1 = Math.min(size - 1, Math.ceil(Math.max(az, bz) + rOut + 1));
  if (x0 > x1 || z0 > z1) return;
  const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
  const absDz = Math.abs(dz);
  const useScanSpan = absDz > 1e-3 && L2 > 1e-6;
  const invDz = useScanSpan ? dx / dz : 0;
  const rowHalfSpan = useScanSpan ? (rOut * Math.sqrt(L2)) / absDz + 1 : 0;
  for (let zz = z0; zz <= z1; zz++) {
    const pz = zz + 0.5;
    let rx0 = x0, rx1 = x1;
    if (useScanSpan) {
      const xc = ax + (pz - az) * invDz;
      const sx0 = Math.floor(xc - rowHalfSpan);
      const sx1 = Math.ceil(xc + rowHalfSpan);
      if (sx0 > rx0) rx0 = sx0;
      if (sx1 < rx1) rx1 = sx1;
      if (rx0 > rx1) continue;
    }
    const rowBase = zz * size;
    for (let xx = rx0; xx <= rx1; xx++) {
      const px = xx + 0.5;
      let t = L2 > 1e-9 ? ((px - ax) * dx + (pz - az) * dz) / L2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = px - (ax + t * dx), ez = pz - (az + t * dz);
      const d2 = ex * ex + ez * ez;
      if (d2 >= rOut2) continue;
      const o = (rowBase + xx) * 2 + ch;
      if (hasInner && d2 <= rIn2) {
        if (value > buf[o]) buf[o] = value;
        continue;
      }
      const cov = 0.5 + (r - Math.sqrt(d2)) * invSpan;
      if (cov <= 0) continue;
      const v = Math.round(value * cov);
      if (v > buf[o]) buf[o] = v;
    }
  }
}

function stampSegmentMono(buf: Uint8Array, size: number, halfM: number,
  a: { x: number; z: number }, b: { x: number; z: number }, rM: number, value: number): void {
  const scale = size / (2 * halfM);
  const ax = (a.x + halfM) * scale, az = (a.z + halfM) * scale, bx = (b.x + halfM) * scale, bz = (b.z + halfM) * scale;
  const r = rM * scale;
  const sdfW = value > 0 ? PAVE_SDF_HALF_PX : 0.5;
  const rOut = value === 0 ? r : r + sdfW;
  const rOut2 = rOut * rOut;
  const r2 = r * r;
  const hasInner = value > 0 && r >= sdfW;
  const rIn2 = hasInner ? (r - sdfW) * (r - sdfW) : -1;
  const invSpan = 1 / (2 * sdfW);
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - (r + sdfW) - 1)), x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx) + (r + sdfW) + 1));
  const z0 = Math.max(0, Math.floor(Math.min(az, bz) - (r + sdfW) - 1)), z1 = Math.min(size - 1, Math.ceil(Math.max(az, bz) + (r + sdfW) + 1));
  if (x0 > x1 || z0 > z1) return;
  const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
  const absDz = Math.abs(dz);
  const useScanSpan = absDz > 1e-3 && L2 > 1e-6;
  const invDz = useScanSpan ? dx / dz : 0;
  const rowHalfSpan = useScanSpan ? (rOut * Math.sqrt(L2)) / absDz + 1 : 0;
  for (let zz = z0; zz <= z1; zz++) {
    const pz = zz + 0.5;
    let rx0 = x0, rx1 = x1;
    if (useScanSpan) {
      const xc = ax + (pz - az) * invDz;
      const sx0 = Math.floor(xc - rowHalfSpan);
      const sx1 = Math.ceil(xc + rowHalfSpan);
      if (sx0 > rx0) rx0 = sx0;
      if (sx1 < rx1) rx1 = sx1;
      if (rx0 > rx1) continue;
    }
    const rowBase = zz * size;
    for (let xx = rx0; xx <= rx1; xx++) {
      const px = xx + 0.5;
      let t = L2 > 1e-9 ? ((px - ax) * dx + (pz - az) * dz) / L2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = px - (ax + t * dx), ez = pz - (az + t * dz);
      const d2 = ex * ex + ez * ez;
      if (value === 0) {
        if (d2 <= r2) buf[rowBase + xx] = 0;
        continue;
      }
      if (d2 >= rOut2) continue;
      const o = rowBase + xx;
      if (hasInner && d2 <= rIn2) {
        if (value > buf[o]) buf[o] = value;
        continue;
      }
      const cov = 0.5 + (r - Math.sqrt(d2)) * invSpan;
      if (cov <= 0) continue;
      const v = Math.round(value * cov);
      if (v > buf[o]) buf[o] = v;
    }
  }
}

const URBAN_LAYERS = new Set(['landuse', 'landcover', 'park', 'building', 'transportation', 'water', 'waterway', 'aeroway']);
const URBAN_MASK_MAGIC = 0x324b4d55; // 'UMK2'
const URBAN_MEM_CACHE_MAX = 4;
const urbanMaskMemCache = new Map<string, UrbanMaskResult>();

function packUrbanMask(m: UrbanMaskResult): Uint8Array | null {
  if (!m.pave || !m.pave.lamp || !m.bld || !m.water || !m.waterHi || !m.lamps || !m.lampDirs || !m.footprints) {
    return null;
  }
  const pSize = m.pave.size;
  const bldSize = m.bld.size;
  const lampsLen = m.lamps.length;
  const fpCount = m.footprints.length;
  let totalFpFloats = 0;
  for (let i = 0; i < fpCount; i++) totalFpFloats += m.footprints[i].length;

  const headerBytes = 32;
  const u8Bytes =
    m.data.byteLength +
    m.pave.data.byteLength +
    m.pave.lamp.byteLength +
    m.bld.data.byteLength +
    m.water.byteLength +
    m.waterHi.data.byteLength;
  const alignedFloatOff = (headerBytes + u8Bytes + 3) & ~3;
  const floatBytes = (lampsLen * 2 + fpCount + totalFpFloats) * 4;
  const buf = new ArrayBuffer(alignedFloatOff + floatBytes);
  const u32Header = new Uint32Array(buf, 0, 8);
  const f32Header = new Float32Array(buf, 0, 8);
  u32Header[0] = URBAN_MASK_MAGIC;
  u32Header[1] = m.size;
  f32Header[2] = m.halfM;
  u32Header[3] = pSize;
  f32Header[4] = m.pave.halfM;
  u32Header[5] = bldSize;
  u32Header[6] = lampsLen;
  u32Header[7] = fpCount;

  const bytes = new Uint8Array(buf);
  let off = headerBytes;
  for (const part of [m.data, m.pave.data, m.pave.lamp, m.bld.data, m.water, m.waterHi.data]) {
    bytes.set(part, off);
    off += part.byteLength;
  }

  let fOff = alignedFloatOff;
  new Float32Array(buf, fOff, lampsLen).set(m.lamps);
  fOff += lampsLen * 4;
  new Float32Array(buf, fOff, lampsLen).set(m.lampDirs);
  fOff += lampsLen * 4;
  const fpLens = new Uint32Array(buf, fOff, fpCount);
  fOff += fpCount * 4;
  const fpData = new Float32Array(buf, fOff, totalFpFloats);
  let fpCursor = 0;
  for (let i = 0; i < fpCount; i++) {
    const fp = m.footprints[i];
    fpLens[i] = fp.length;
    fpData.set(fp, fpCursor);
    fpCursor += fp.length;
  }
  return gzipSync(bytes, { level: 1 });
}

function unpackUrbanMask(compressed: Uint8Array): UrbanMaskResult | null {
  try {
    const raw = gunzipSync(compressed);
    if (raw.byteLength < 32) return null;
    const aligned = raw.byteOffset % 4 === 0
      ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
      : new Uint8Array(raw).buffer;
    const u32Header = new Uint32Array(aligned, 0, 8);
    const f32Header = new Float32Array(aligned, 0, 8);
    if (u32Header[0] !== URBAN_MASK_MAGIC) return null;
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
      failedTiles: 0,
    };
  } catch {
    return null;
  }
}

/**
 * 관측자 반경 `halfM`(기본 3200m) 내 OpenFreeMap z=13 타일의 토지이용/건물 분포를 래스터화해
 * 시가지(회색 콘크리트/아스팔트)와 자연 녹지·산지를 구분하는 256×256 마스크를 생성합니다.
 */
export async function fetchUrbanMask(
  lat: number,
  lon: number,
  opts: { halfM?: number; size?: number; signal?: AbortSignal } = {},
): Promise<UrbanMaskResult | null> {
  const halfM = opts.halfM ?? 3200;
  const size = opts.size ?? 256;
  const z = 13;
  const maskCacheKey = `urban_mask_v2_${z}_${lat.toFixed(3)}_${lon.toFixed(3)}_${halfM}_${size}_${PAVE_SIZE}`;
  const memHit = urbanMaskMemCache.get(maskCacheKey);
  if (memHit) {
    urbanMaskMemCache.delete(maskCacheKey);
    urbanMaskMemCache.set(maskCacheKey, memHit);
    return memHit;
  }
  if (mvtDiskCacheAdapter) {
    const tCache = perfStart('MVT', `readUrbanMaskCache(${lat.toFixed(3)},${lon.toFixed(3)})`);
    try {
      const cachedBytes = await mvtDiskCacheAdapter.read(maskCacheKey);
      if (opts.signal?.aborted) return null;
      if (cachedBytes && cachedBytes.length > 0) {
        const unpacked = unpackUrbanMask(cachedBytes);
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
  const tiles = tileListForRadius(lat, lon, halfM, z);
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));

  const tFetch = perfStart('MVT', `fetch+decodeUrban(${tiles.length} tiles)`);
  const decoded = await Promise.all(
    tiles.map(async (tc) => {
      try {
        const raw = await fetchMvtTileRaw(tc, { signal: opts.signal });
        return { tc, layers: decodeMvtTile(raw, URBAN_LAYERS) };
      } catch {
        return null;
      }
    }),
  );
  perfEnd(tFetch);
  if (opts.signal?.aborted) return null;
  const okTiles = decoded.filter((t): t is NonNullable<typeof t> => t !== null);
  if (okTiles.length === 0) return null;
  const tRaster = perfStart('MVT', `rasterizeUrban(size=${size}, pave=${PAVE_SIZE})`);

  const grid = new Uint8Array(size * size);
  const bldCover = new Uint8Array(BLD_COVER_SIZE * BLD_COVER_SIZE);
  const footprints: Float32Array[] = [];
  const toLocal = (tc: TileCoord, u: number, v: number, ext: number) => {
    const ll = tilePointToLonLat(tc.x, tc.y, tc.z, u, v, ext);
    return {
      x: (ll.lon - lon) * mPerDegLon,
      z: -(ll.lat - lat) * mPerDegLat,
    };
  };

  for (const { tc, layers } of okTiles) {
    // 1) 도시 토지이용(주거·상업·공업 등) 채우기
    const lu = layers.landuse;
    if (lu) {
      for (const f of lu.features) {
        if (f.type !== 3) continue;
        const cls = String(f.props.class ?? '').toLowerCase();
        if (!URBAN_LANDUSE.has(cls)) continue;
        for (const r of extractOuterRings(f.rings)) {
          fillPolygonXZ(grid, size, halfM, r.map((p) => toLocal(tc, p.x, p.y, lu.extent)), 235);
        }
      }
    }

    // 2) 공원·산림·녹지 덮어 비우기 (도시 내부 남산/공원 보존)
    const lc = layers.landcover;
    if (lc) {
      for (const f of lc.features) {
        if (f.type !== 3) continue;
        const cls = String(f.props.class ?? '').toLowerCase();
        if (!NATURAL_LANDCOVER.has(cls)) continue;
        for (const r of extractOuterRings(f.rings)) {
          fillPolygonXZ(grid, size, halfM, r.map((p) => toLocal(tc, p.x, p.y, lc.extent)), 0);
        }
      }
    }
    if (lu) {
      for (const f of lu.features) {
        if (f.type !== 3) continue;
        const cls = String(f.props.class ?? '').toLowerCase();
        if (!NATURAL_LANDUSE.has(cls)) continue;
        for (const r of extractOuterRings(f.rings)) {
          fillPolygonXZ(grid, size, halfM, r.map((p) => toLocal(tc, p.x, p.y, lu.extent)), 0);
        }
      }
    }
    const pk = layers.park;
    if (pk) {
      for (const f of pk.features) {
        if (f.type !== 3) continue;
        for (const r of extractOuterRings(f.rings)) {
          fillPolygonXZ(grid, size, halfM, r.map((p) => toLocal(tc, p.x, p.y, pk.extent)), 0);
        }
      }
    }

    // 3) 건물 footprint 위는 항상 도시 바닥
    const bld = layers.building;
    if (bld) {
      for (const f of bld.features) {
        if (f.type !== 3) continue;
        for (const r of extractOuterRings(f.rings)) {
          const pts = r.map((p) => toLocal(tc, p.x, p.y, bld.extent));
          fillPolygonXZ(grid, size, halfM, pts, 255);
          fillPolygonXZ(bldCover, BLD_COVER_SIZE, halfM, pts, 255);
          if (pts.length >= 3) {
            let sx = 0, sz = 0, area2 = 0;
            for (let k = 0; k < pts.length; k++) {
              const a = pts[k], b = pts[(k + 1) % pts.length];
              sx += a.x; sz += a.z;
              area2 += a.x * b.z - b.x * a.z;
            }
            const cx = sx / pts.length, cz = sz / pts.length;
            if (Math.abs(area2) / 2 >= FOOTPRINT_MIN_AREA_M2 && Math.abs(cx) <= FOOTPRINT_MAX_M && Math.abs(cz) <= FOOTPRINT_MAX_M) {
              const fp = new Float32Array(pts.length * 2);
              for (let k = 0; k < pts.length; k++) { fp[2 * k] = pts[k].x; fp[2 * k + 1] = pts[k].z; }
              footprints.push(fp);
            }
          }
        }
      }
    }
  }

  // 2026-11-18 포장 지도: 건물 둘레 시멘트 + 도로(가장자리 시멘트, 가운데 아스팔트). 흙이 보이지 않고 도로 느낌이 나게(사용자 제안).
  const pSize = PAVE_SIZE, pHalf = PAVE_HALF_M;
  const pave = new Uint8Array(pSize * pSize * 2);
  const lampPool = new Uint8Array(pSize * pSize);
  const lampXZ: number[] = [];
  const lampDirXZ: number[] = [];
  {
    const bGrid = new Uint8Array(pSize * pSize);
    for (const { tc, layers } of okTiles) {
      const bld = layers.building;
      if (bld) {
        for (const f of bld.features) {
          if (f.type !== 3) continue;
          for (const r of extractOuterRings(f.rings)) fillPolygonXZ(bGrid, pSize, pHalf, r.map((p) => toLocal(tc, p.x, p.y, bld.extent)), 255);
        }
      }
    }
    await new Promise(r => setTimeout(r, 0));
    if (opts.signal?.aborted) return null;
    // 건물 둘레 마당: 내부 픽셀은 즉시 255로 채우고, 외곽 경계 픽셀만 원판 SDF 팽창을 수행해 104만 픽셀 × 80탭 루프를 90% 이상 줄입니다.
    const rA = PAVE_BUILDING_APRON_M * pSize / (2 * pHalf);
    const sdfW = PAVE_SDF_HALF_PX;
    const R = Math.ceil(rA + sdfW);
    const offs: [number, number, number][] = [];
    for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
      const d = Math.hypot(dx, dy);
      if (d < rA + sdfW) {
        const cov = d <= rA - sdfW ? 1 : 0.5 + (rA - d) / (2 * sdfW);
        offs.push([dx, dy, Math.round(255 * cov)]);
      }
    }
    for (let y = 0; y < pSize; y++) {
      const rowOff = y * pSize;
      for (let x = 0; x < pSize; x++) {
        const idx = rowOff + x;
        if (bGrid[idx] < 128) continue;
        pave[idx * 2] = 255;
        const isInterior =
          x > 0 && x < pSize - 1 && y > 0 && y < pSize - 1 &&
          bGrid[idx - 1] >= 128 && bGrid[idx + 1] >= 128 &&
          bGrid[idx - pSize] >= 128 && bGrid[idx + pSize] >= 128;
        if (isInterior) continue;
        for (const [dx, dy, v] of offs) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= pSize || yy >= pSize) continue;
          const o = (yy * pSize + xx) * 2;
          if (v > pave[o]) pave[o] = v;
        }
      }
    }
    await new Promise(r => setTimeout(r, 0));
    if (opts.signal?.aborted) return null;
    let lastRoadYield = Date.now();
    for (const { tc, layers } of okTiles) {
      const tr = layers.transportation;
      if (!tr) continue;
      for (const f of tr.features) {
        if (f.type !== 2) continue;
        const cls = String(f.props.class ?? '').toLowerCase();
        const w = ROAD_WIDTH_M[cls];
        if (!w) continue;
        if (String(f.props.brunnel ?? '') === 'tunnel') continue;
        const lit = LAMP_ROAD_CLASSES.has(cls);
        for (const line of f.rings) {
          const pts = line.map((p) => toLocal(tc, p.x, p.y, tr.extent));
          let carry = LAMP_SPACING_M * 0.5;   // 짧은 도로 마디도 누락되지 않고 앞 마디와 간격이 이어지게
          for (let i = 1; i < pts.length; i++) {
            stampSegment(pave, pSize, pHalf, 0, pts[i - 1], pts[i], w / 2 + ROAD_SIDEWALK_M, 255);
            stampSegment(pave, pSize, pHalf, 1, pts[i - 1], pts[i], w / 2, 255);
            // 도로 구간도 도시 고도 평탄화(bldCover)에 포함해 공원·강변 도로가 SRTM 수목/건물 고도 요철로 출렁이지 않게 함
            stampSegmentMono(bldCover, BLD_COVER_SIZE, halfM, pts[i - 1], pts[i], w / 2 + ROAD_SIDEWALK_M + 10, 255);
            if (!lit) continue;
            // 가로등: 양쪽이 아니라 한 개씩 도로를 따라 일렬로 세워 선처럼 이어지게 합니다.
            // 3D 가로등 기둥이 그려지는 근거리(435 m 이내)는 차도 한쪽 연석(w/2 - 0.5 m)에 세우고, 그 밖은 도로 중심선 위에 일렬로 놓습니다.
            const a = pts[i - 1], b = pts[i];
            const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz);
            if (len < 1e-3) continue;
            const nx = -dz / len, nz = dx / len, curbOff = Math.max(1, w / 2 - 0.5);
            for (let t = LAMP_SPACING_M - carry; t <= len; t += LAMP_SPACING_M) {
              const cx = a.x + (dx * t) / len, cz = a.z + (dz * t) / len;
              const d = Math.hypot(cx, cz);
              const off = d < 435 ? curbOff : 0;
              const x = cx + nx * off, z = cz + nz * off;
              if (Math.abs(x) < halfM && Math.abs(z) < halfM && lampXZ.length < LAMP_MAX * 2) {
                lampXZ.push(x, z);
                lampDirXZ.push(-nx, -nz);
              }
            }
            carry = (carry + len) % LAMP_SPACING_M;
          }
        }
        if (Date.now() - lastRoadYield >= 12) {
          await new Promise(r => setTimeout(r, 0));
          if (opts.signal?.aborted) return null;
          lastRoadYield = Date.now();
        }
      }
    }
    // 빛 웅덩이: 가로등마다 반지름 LAMP_POOL_R_M 의 둥근 감쇠(가운데 255), 겹치면 최댓값.
    {
      const sc = pSize / (2 * pHalf);
      const rPx = LAMP_POOL_R_M * sc, R = Math.ceil(rPx);
      const invR2 = 1 / (rPx * rPx);
      for (let k = 0; k < lampXZ.length; k += 2) {
        if (Math.abs(lampXZ[k]) >= pHalf + LAMP_POOL_R_M || Math.abs(lampXZ[k + 1]) >= pHalf + LAMP_POOL_R_M) continue;
        const cx = (lampXZ[k] + pHalf) * sc, cy = (lampXZ[k + 1] + pHalf) * sc;
        const x0 = Math.max(0, Math.floor(cx - R)), x1 = Math.min(pSize - 1, Math.ceil(cx + R));
        const y0 = Math.max(0, Math.floor(cy - R)), y1 = Math.min(pSize - 1, Math.ceil(cy + R));
        for (let y = y0; y <= y1; y++) {
          const dy = y + 0.5 - cy;
          const dy2 = dy * dy;
          const rowOff = y * pSize;
          for (let x = x0; x <= x1; x++) {
            const dx = x + 0.5 - cx;
            const d2 = (dx * dx + dy2) * invR2;
            if (d2 >= 1) continue;
            const om = 1 - d2;
            const v = Math.round(255 * om * om);
            const o = rowOff + x;
            if (v > lampPool[o]) lampPool[o] = v;
          }
        }
      }
    }
  }

  // 물(바다·호수·강·하천) + 공항(활주로/계류장) 래스터화 — 해발 0m 매립지 침수 방지 및 내륙 호수·하천 표현
  const waterGrid = new Uint8Array(size * size);
  const waterHi = new Uint8Array(pSize * pSize);
  const WATERWAY_HALF_M: Record<string, number> = {
    river: 18, canal: 10, stream: 3.5, drain: 2.2, ditch: 2.0,
  };
  for (const { tc, layers } of okTiles) {
    const wt = layers.water;
    if (wt) {
      for (const f of wt.features) {
        if (f.type !== 3) continue;
        for (const r of extractOuterRings(f.rings)) {
          const pts = r.map((p) => toLocal(tc, p.x, p.y, wt.extent));
          fillPolygonXZ(waterGrid, size, halfM, pts, 255);
          fillPolygonXZ(waterHi, pSize, pHalf, pts, 255);
        }
      }
    }
    const ww = layers.waterway;
    if (ww) {
      for (const f of ww.features) {
        if (f.type !== 2) continue;
        const br = String(f.props.brunnel ?? '');
        if (br === 'tunnel' || br === 'culvert') continue;
        const cls = String(f.props.class ?? '').toLowerCase();
        const rM = WATERWAY_HALF_M[cls] ?? 4;
        for (const line of f.rings) {
          const pts = line.map((p) => toLocal(tc, p.x, p.y, ww.extent));
          for (let i = 1; i < pts.length; i++) {
            stampSegmentMono(waterHi, pSize, pHalf, pts[i - 1], pts[i], rM, 255);
            stampSegmentMono(waterGrid, size, halfM, pts[i - 1], pts[i], Math.max(rM, 14), 255);
          }
        }
      }
    }
    const aero = layers.aeroway;
    if (aero) {
      for (const f of aero.features) {
        const cls = String(f.props.class ?? '').toLowerCase();
        const isRunway = cls === 'runway';
        if (f.type === 3) {
          for (const r of extractOuterRings(f.rings)) {
            const pts = r.map((p) => toLocal(tc, p.x, p.y, aero.extent));
            fillPolygonXZ(grid, size, halfM, pts, 235);
            fillPolygonXZ(waterGrid, size, halfM, pts, 0);
            fillPolygonXZ(waterHi, pSize, pHalf, pts, 0);
            if (isRunway || cls === 'taxiway' || cls === 'apron') {
              const ch = isRunway ? 1 : 0;
              const tmp = new Uint8Array(pSize * pSize);
              fillPolygonXZ(tmp, pSize, pHalf, pts, 255);
              for (let i = 0; i < pSize * pSize; i++) {
                if (tmp[i] > pave[i * 2 + ch]) pave[i * 2 + ch] = tmp[i];
              }
            }
          }
        } else if (f.type === 2) {
          const rM = isRunway ? 22.5 : cls === 'taxiway' ? 9 : 0;
          if (rM > 0) {
            const ch = isRunway ? 1 : 0;
            for (const line of f.rings) {
              const pts = line.map((p) => toLocal(tc, p.x, p.y, aero.extent));
              for (let i = 1; i < pts.length; i++) {
                stampSegment(pave, pSize, pHalf, ch, pts[i - 1], pts[i], rM, 255);
                stampSegmentMono(waterHi, pSize, pHalf, pts[i - 1], pts[i], rM, 0);
              }
            }
          }
        }
      }
    }
  }

  // 경계 부드럽게 (3×3 가벼운 블러 1회 — 약 25m 전환)
  const smooth = new Uint8Array(size * size);
  let lastSmoothYield = Date.now();
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let acc = 0;
      let w = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = Math.max(0, Math.min(size - 1, y + dy));
        for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.max(0, Math.min(size - 1, x + dx));
          const wt = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
          acc += grid[yy * size + xx] * wt;
          w += wt;
        }
      }
      smooth[y * size + x] = Math.round(acc / w);
    }
    if ((y & 31) === 31 && Date.now() - lastSmoothYield >= 12) {
      await new Promise(r => setTimeout(r, 0));
      if (opts.signal?.aborted) return null;
      lastSmoothYield = Date.now();
    }
  }

  perfEnd(tRaster, `lamps=${lampXZ.length / 2}, footprints=${footprints.length}`);
  const result: UrbanMaskResult = {
    size,
    halfM,
    data: smooth,
    pave: { size: pSize, halfM: pHalf, data: pave, lamp: lampPool }, lamps: Float32Array.from(lampXZ), lampDirs: Float32Array.from(lampDirXZ),
    bld: { size: BLD_COVER_SIZE, halfM, data: bldCover },
    footprints,
    water: waterGrid,
    waterHi: { size: pSize, halfM: pHalf, data: waterHi },
    failedTiles: tiles.length - okTiles.length,
  };
  if (result.failedTiles === 0) {
    urbanMaskMemCache.set(maskCacheKey, result);
    while (urbanMaskMemCache.size > URBAN_MEM_CACHE_MAX) {
      const oldest = urbanMaskMemCache.keys().next().value;
      if (oldest !== undefined) urbanMaskMemCache.delete(oldest);
      else break;
    }
    if (mvtDiskCacheAdapter) {
      setTimeout(() => {
        try {
          const packed = packUrbanMask(result);
          if (packed) mvtDiskCacheAdapter?.write(maskCacheKey, packed);
        } catch { /* ignore cache pack error */ }
      }, 60);
    }
  }
  return result;
}
