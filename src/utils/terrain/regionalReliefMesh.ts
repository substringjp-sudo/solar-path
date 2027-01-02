/**
 * regionalReliefMesh.ts — 광역 3D 과장 지형(SatelliteBridge)용 DEM 타일 수집·디코드 및
 * C++ 멀티스레드 메시 굽기(`nativeBuildRegionalTerrainMeshAsync`) + JS 폴백 모듈.
 *
 * - 3×3 Web Mercator 블록(z=7 광역 ~850km / z=8 중역 ~425km)의 AWS Terrarium DEM 타일을
 *   영구 디스크 캐시(`getDemTileUri`)로 가져와 `decodePngRgbaAsync`로 디코드합니다.
 * - C++ 커널이 96×96 정점의 과장 고도 + 지구 곡률 낙차 + 중심차분 법선을 <1ms에 생성합니다.
 */
import { NetGate } from '../netGate';
import * as FileSystem from 'expo-file-system/legacy';
import {
  nativeBuildRegionalTerrainMeshAsync,
  nativeGunzipAsync,
  nativeGzipAsync,
  type NativeRegionalTerrainOut,
} from '../../../modules/native-bake';
import { gzipSync, gunzipSync } from 'fflate';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';
import { demTileTag } from '../geo/geoTileRouter';
import { decodePngRgbaAsync } from '../image/decodePngRgba';
import { getDemTileUri } from './demTileCache';
import { D2R } from '../math';
import { latLonToMercatorTile } from './satelliteBridgeTiles';

export const REGIONAL_GRID_W = 160;
export const REGIONAL_GRID_H = 160;
export const REGIONAL_BLOCK_SIDE = 7;
export const REGIONAL_TILE_PX = 256;
export const REGIONAL_DEFAULT_EXAG = 3.2;

/** 세로 과장 배율 — 확대 폭(lonDelta°)의 연속 함수(지상 핸드오프 1.0× → 광역 3.8×). */
export function regionalExagForLonDelta(lonDelta: number): number {
  const d = Math.max(0.05, lonDelta);
  if (d <= 0.14) return 1.0;
  if (d < 0.35) { const u = Math.log(d / 0.14) / Math.log(0.35 / 0.14); return 1.0 + u * u * (3 - 2 * u); }
  return 2.0 + 1.8 * Math.max(0, Math.min(1, Math.log(d / 0.35) / Math.log(4.0 / 0.35)));
}

/** 옛 호출부용: 줌 단계 → 대표 배율(블록 중심 확대 폭 기준). */
export function regionalExagForZoom(zoom: number): number {
  if (zoom >= 11) return 2.0;
  if (zoom === 10) return 2.1;
  if (zoom === 9) return 2.6;
  if (zoom === 8) return 3.3;
  return 3.8;
}

export interface RegionalBlockSpec {
  key: string;
  zoom: number;
  originTileX: number;
  originTileY: number;
  centerLat: number;
  centerLon: number;
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  spanKm: number;
}

export interface RegionalTerrainMeshData extends NativeRegionalTerrainOut {
  gridW: number;
  gridH: number;
  block: RegionalBlockSpec;
  hasDem: boolean;
  source: 'native' | 'js';
  /** 고해상 고도(896², RG=16비트). DEM 이 없으면 undefined. */
  hiHeight?: { w: number; h: number; rgba: Uint8Array };
}

const EARTH_CIRCUMFERENCE_KM = 40075.016686;

/** Web Mercator 타일 실수 좌표 → 위경도(°) 역변환. */
export function mercatorTileToLatLon(mx: number, my: number, zoom: number): { lat: number; lon: number } {
  const n = Math.pow(2, zoom);
  const lon = (mx / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * my) / n)));
  return { lat: latRad / D2R, lon };
}

/** 확대 폭(°) → 미세 블록 줌. 현재 줌(curZoom)이 있으면 경계에서 8 % 여유(히스테리시스)를 둬 왔다 갔다 하지 않게 한다. */
export function regionalZoomForLonDelta(lonDeltaDeg: number, curZoom?: number): number {
  const edges = [0.10, 0.30, 0.65, 1.55, 3.4]; // 12 | 11 | 10 | 9 | 8 | 7
  const zooms = [12, 11, 10, 9, 8, 7];
  let k = 0;
  while (k < edges.length && lonDeltaDeg >= edges[k]) k++;
  let z = zooms[k];
  if (curZoom !== undefined && curZoom !== z) {
    const ci = zooms.indexOf(curZoom);
    if (ci >= 0) {
      // 현재 줌 구간의 양 끝을 8 % 넓혀서 벗어나기 전에는 유지
      const lo = ci > 0 ? edges[ci - 1] * 0.92 : 0;
      const hi = ci < edges.length ? edges[ci] * 1.08 : Infinity;
      if (lonDeltaDeg >= lo && lonDeltaDeg < hi) z = curZoom;
    }
  }
  return z;
}

/** 기울여 보면 가까운 땅이 더 크게 보이므로 그만큼 좁은 폭으로 쳐서 블록 줌을 고른다(장면과 미리 받기가 같이 씀). */
export function tiltedLonDelta(lonDelta: number, tiltDeg: number): number {
  return lonDelta * Math.sqrt(Math.max(0.3, Math.cos((tiltDeg * Math.PI) / 180)));
}

/** 현재 중심 위경도와 가로 경도 폭(°)에 알맞은 7×7 광역 지형 블록 사양을 계산합니다. */
export function buildRegionalBlockSpec(lat: number, lon: number, lonDeltaDeg: number, curZoom?: number): RegionalBlockSpec {
  return buildRegionalBlockSpecAtZoom(lat, lon, regionalZoomForLonDelta(lonDeltaDeg, curZoom));
}

/** 줌을 지정해 7×7 블록 사양을 만든다(기반 블록 = 미세 블록 줌 − 2 로 4 배 넓게). */
export function buildRegionalBlockSpecAtZoom(lat: number, lon: number, zoom: number): RegionalBlockSpec {
  const n = Math.pow(2, zoom);
  const half = Math.floor(REGIONAL_BLOCK_SIDE / 2);
  const { mx, my } = latLonToMercatorTile(lat, lon, zoom);
  const centerTileX = Math.floor(mx);
  const centerTileY = Math.max(half, Math.min(n - half - 1, Math.floor(my)));
  const originTileX = centerTileX - half;
  const originTileY = centerTileY - half;

  const nw = mercatorTileToLatLon(originTileX, originTileY, zoom);
  const se = mercatorTileToLatLon(originTileX + REGIONAL_BLOCK_SIDE, originTileY + REGIONAL_BLOCK_SIDE, zoom);
  const center = mercatorTileToLatLon(originTileX + REGIONAL_BLOCK_SIDE * 0.5, originTileY + REGIONAL_BLOCK_SIDE * 0.5, zoom);
  const cosLat = Math.max(0.15, Math.cos(center.lat * D2R));
  const tileKm = (EARTH_CIRCUMFERENCE_KM * cosLat) / n;
  const spanKm = tileKm * REGIONAL_BLOCK_SIDE;

  return {
    key: `${zoom}_${originTileX}_${originTileY}`,
    zoom,
    originTileX,
    originTileY,
    centerLat: center.lat,
    centerLon: center.lon,
    minLat: se.lat,
    maxLat: nw.lat,
    minLon: nw.lon,
    maxLon: se.lon,
    spanKm,
  };
}

/** 위경도를 현재 3×3 블록의 로컬 메시 좌표(km; +X 동, +Z 남)로 변환합니다. */
export function latLonToBlockKm(
  block: RegionalBlockSpec,
  lat: number,
  lon: number,
): { xKm: number; zKm: number; u: number; v: number } {
  const n = Math.pow(2, block.zoom);
  const { mx, my } = latLonToMercatorTile(lat, lon, block.zoom);
  let dx = mx - block.originTileX;
  if (dx > n * 0.5) dx -= n;
  if (dx < -n * 0.5) dx += n;
  const dy = my - block.originTileY;
  const u = dx / REGIONAL_BLOCK_SIDE;
  const v = dy / REGIONAL_BLOCK_SIDE;
  return {
    xKm: (u - 0.5) * block.spanKm,
    zKm: (v - 0.5) * block.spanKm,
    u,
    v,
  };
}

/** 블록 로컬 메시 좌표(km; +X 동, +Z 남)를 위경도(°)로 역변환합니다. */
export function blockKmToLatLon(
  block: RegionalBlockSpec,
  xKm: number,
  zKm: number,
): { lat: number; lon: number } {
  const u = xKm / block.spanKm + 0.5;
  const v = zKm / block.spanKm + 0.5;
  const mx = block.originTileX + u * REGIONAL_BLOCK_SIDE;
  const my = block.originTileY + v * REGIONAL_BLOCK_SIDE;
  const { lat, lon } = mercatorTileToLatLon(mx, my, block.zoom);
  const wrappedLon = ((((lon + 180) % 360) + 360) % 360) - 180;
  return { lat: Math.max(-85, Math.min(85, lat)), lon: wrappedLon };
}

/** 정규 격자 (gridW × gridH) 삼각형 인덱스 버퍼 캐시. */
const indexCache = new Map<string, Uint32Array>();
export function getRegularGridIndices(gridW: number, gridH: number): Uint32Array {
  const key = `${gridW}x${gridH}`;
  const hit = indexCache.get(key);
  if (hit) return hit;
  const indices = new Uint32Array((gridW - 1) * (gridH - 1) * 6);
  let ptr = 0;
  for (let iy = 0; iy < gridH - 1; iy++) {
    const r0 = iy * gridW;
    const r1 = (iy + 1) * gridW;
    for (let ix = 0; ix < gridW - 1; ix++) {
      const a = r0 + ix;
      const b = a + 1;
      const c = r1 + ix;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }
  indexCache.set(key, indices);
  return indices;
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = globalThis.atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function readUriBytes(uri: string): Promise<Uint8Array | null> {
  try {
    if (uri.startsWith('file://') && typeof FileSystem.readAsStringAsync === 'function') {
      const b64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
      return decodeBase64ToBytes(b64);
    }
    const resp = await fetch(uri);
    if (!resp.ok) return null;
    return new Uint8Array(await resp.arrayBuffer());
  } catch {
    return null;
  }
}

/** hi: 2×2 평균으로 줄인 128² 고도(RG = 16비트 고도 상·하 바이트, 0..9000 m) — 셰이더 법선 · 골짜기 어둠 · 그림자용. */
type DecodedDemTile = { w: number; h: number; rgba: Uint8Array; hi?: Uint8Array };
export const HI_TILE_PX = 128;
export const HI_HEIGHT_PX = HI_TILE_PX * REGIONAL_BLOCK_SIDE;
const decodedDemTileCache = new Map<string, DecodedDemTile>();
const inFlightDemTile = new Map<string, Promise<DecodedDemTile | null>>();
const MAX_DEM_TILE_CACHE = 260;

function demTileKey(z: number, tx: number, ty: number): string {
  return `${z}_${tx}_${ty}`;
}

function putDemTileCache(key: string, img: DecodedDemTile): void {
  decodedDemTileCache.delete(key);
  decodedDemTileCache.set(key, img);
  while (decodedDemTileCache.size > MAX_DEM_TILE_CACHE) {
    const oldest = decodedDemTileCache.keys().next().value as string;
    decodedDemTileCache.delete(oldest);
  }
}

const demGate = new NetGate(6);
/** 보려던 블록이 바뀌었을 때: 줄 서 있던 옛 블록의 고도 요청을 뒤로 물린다(새 블록이 부르는 타일은 다시 앞으로 온다). */
export function demoteQueuedDemTiles(): void { demGate.demoteHigh(); }

/** 블록 타일 49장을 가운데부터의 순서로 — 화면 한가운데 땅이 먼저 도착하게. */
export function blockTileJobs(block: RegionalBlockSpec): Array<{ dx: number; dy: number; tx: number; ty: number; ring: number }> {
  const n = Math.pow(2, block.zoom), mid = (REGIONAL_BLOCK_SIDE - 1) / 2;
  const jobs: Array<{ dx: number; dy: number; tx: number; ty: number; ring: number }> = [];
  for (let dy = 0; dy < REGIONAL_BLOCK_SIDE; dy++) {
    const ty = Math.max(0, Math.min(n - 1, block.originTileY + dy));
    for (let dx = 0; dx < REGIONAL_BLOCK_SIDE; dx++) {
      const tx = ((block.originTileX + dx) % n + n) % n;
      jobs.push({ dx, dy, tx, ty, ring: Math.max(Math.abs(dx - mid), Math.abs(dy - mid)) });
    }
  }
  return jobs.sort((a, b) => a.ring - b.ring);
}
async function fetchOneDecodedDemTile(z: number, tx: number, ty: number, prio: 'hi' | 'lo' = 'hi'): Promise<DecodedDemTile | null> {
  const key = demTileKey(z, tx, ty);
  const cached = decodedDemTileCache.get(key);
  if (cached) {
    // LRU 갱신
    decodedDemTileCache.delete(key);
    decodedDemTileCache.set(key, cached);
    return cached;
  }
  const existing = inFlightDemTile.get(key);
  if (existing) { if (prio === 'hi') demGate.bump(key); return existing; }

  const job = (async () => {
    try {
      const bytes = await demGate.run(key, prio, async () => readUriBytes(await getDemTileUri(z, tx, ty)));
      if (!bytes) return null;
      const img = await decodePngRgbaAsync(bytes);
      if (!img || img.w <= 0 || img.h <= 0) return null;
      const withHi: DecodedDemTile = { ...img, hi: packHiTile(img) };
      putDemTileCache(key, withHi);
      return withHi;
    } catch {
      return null;
    } finally {
      inFlightDemTile.delete(key);
    }
  })();
  inFlightDemTile.set(key, job);
  return job;
}


/** Terrarium 타일(256²) → 2×2 평균 128² 고도를 16비트(상·하 바이트)로 포장. 바다(음수)는 0 으로 눌러 둔다. */
function packHiTile(img: { w: number; h: number; rgba: Uint8Array }): Uint8Array {
  const out = new Uint8Array(HI_TILE_PX * HI_TILE_PX * 4);
  const { w, h, rgba } = img;
  const sx = w / HI_TILE_PX, sy = h / HI_TILE_PX;
  const scale = 65535 / 9000;
  for (let y = 0; y < HI_TILE_PX; y++) {
    const y0 = Math.floor(y * sy);
    for (let x = 0; x < HI_TILE_PX; x++) {
      const x0 = Math.floor(x * sx);
      let sum = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          sum += decodeTerrariumJs(rgba, w, h, x0 + dx, y0 + dy);
        }
      }
      const e = sum * 0.25;
      const q = e <= 0 ? 0 : e >= 9000 ? 65535 : Math.round(e * scale);
      const o = (y * HI_TILE_PX + x) * 4;
      out[o] = (q >> 8) & 0xff;
      out[o + 1] = q & 0xff;
      out[o + 3] = 255;
    }
  }
  return out;
}

/** 디코드 캐시에 있는 타일들로 블록 전체 고해상 고도(896²) 를 조립(없는 타일은 0 m). 타일마다 행 복사뿐이라 빠르다. */
export function assembleHiHeight(block: RegionalBlockSpec, into?: Uint8Array, fill?: Map<string, DecodedDemTile>): { w: number; h: number; rgba: Uint8Array; hitCount: number } {
  const n = Math.pow(2, block.zoom);
  const side = HI_HEIGHT_PX;
  const rgba = into && into.length === side * side * 4 ? into : new Uint8Array(side * side * 4);
  // 빈 곳은 고도 0(hi=lo=0), 불투명
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  let hitCount = 0;
  for (let dy = 0; dy < REGIONAL_BLOCK_SIDE; dy++) {
    const ty = Math.max(0, Math.min(n - 1, block.originTileY + dy));
    for (let dx = 0; dx < REGIONAL_BLOCK_SIDE; dx++) {
      const tx = ((block.originTileX + dx) % n + n) % n;
      const key = demTileKey(block.zoom, tx, ty);
      const tile = decodedDemTileCache.get(key) ?? fill?.get(key);
      if (!tile?.hi) continue;
      hitCount++;
      for (let y = 0; y < HI_TILE_PX; y++) {
        const src = y * HI_TILE_PX * 4;
        rgba.set(tile.hi.subarray(src, src + HI_TILE_PX * 4), ((dy * HI_TILE_PX + y) * side + dx * HI_TILE_PX) * 4);
      }
    }
  }
  return { w: side, h: side, rgba, hitCount };
}

function stitchDemTiles(
  items: Array<{ dx: number; dy: number; img: DecodedDemTile | null }>,
): { w: number; h: number; rgba: Uint8Array; hitCount: number } {
  let hitCount = 0;
  const fullSide = REGIONAL_TILE_PX * REGIONAL_BLOCK_SIDE;
  const stitched = new Uint8Array(fullSide * fullSide * 4);
  for (let i = 0; i < fullSide * fullSide; i++) {
    stitched[i * 4 + 0] = 128;
    stitched[i * 4 + 3] = 255;
  }
  for (const item of items) {
    if (!item.img) continue;
    hitCount++;
    const { dx, dy, img } = item;
    const copyW = Math.min(REGIONAL_TILE_PX, img.w);
    const copyH = Math.min(REGIONAL_TILE_PX, img.h);
    const dstX0 = dx * REGIONAL_TILE_PX;
    const dstY0 = dy * REGIONAL_TILE_PX;
    for (let y = 0; y < copyH; y++) {
      const srcOff = y * img.w * 4;
      const dstOff = ((dstY0 + y) * fullSide + dstX0) * 4;
      stitched.set(img.rgba.subarray(srcOff, srcOff + copyW * 4), dstOff);
    }
  }
  return { w: fullSide, h: fullSide, rgba: stitched, hitCount };
}

/** 이미 디코드 캐시에 올라와 있는 타일만으로 3×3 DEM 버퍼를 즉시(0ms) 조립합니다. */
export function assembleCachedDemRgba(
  block: RegionalBlockSpec,
): { w: number; h: number; rgba: Uint8Array; hitCount: number } | null {
  const n = Math.pow(2, block.zoom);
  const items: Array<{ dx: number; dy: number; img: DecodedDemTile | null }> = [];
  for (let dy = 0; dy < REGIONAL_BLOCK_SIDE; dy++) {
    const ty = Math.max(0, Math.min(n - 1, block.originTileY + dy));
    for (let dx = 0; dx < REGIONAL_BLOCK_SIDE; dx++) {
      const tx = ((block.originTileX + dx) % n + n) % n;
      items.push({ dx, dy, img: decodedDemTileCache.get(demTileKey(block.zoom, tx, ty)) ?? null });
    }
  }
  const stitched = stitchDemTiles(items);
  return stitched.hitCount > 0 ? stitched : null;
}

/** 아직 안 온 타일을 이미 있는 더 넓은(줌 −1 · −2 …) 타일에서 늘려 만든다(128² 쌍선형). 없으면 null. */
function upsampleFromParent(z: number, tx: number, ty: number): DecodedDemTile | null {
  for (let up = 1; up <= 3; up++) {
    const f = 1 << up;
    const p = decodedDemTileCache.get(demTileKey(z - up, Math.floor(tx / f), Math.floor(ty / f)));
    if (!p?.hi) continue;
    const S = HI_TILE_PX, src = p.hi, step = 1 / f;
    const u0 = ((tx % f) * S) / f, v0 = ((ty % f) * S) / f;
    const W = S * 2, hi = new Uint8Array(S * S * 4), rgba = new Uint8Array(W * W * 4); // rgba 는 받은 타일과 같은 256² (한 값을 2×2 로)
    for (let y = 0; y < S; y++) {
      const fy = Math.max(0, Math.min(S - 1, v0 + (y + 0.5) * step - 0.5)), y0 = Math.min(S - 2, Math.floor(fy)), b = fy - y0;
      for (let x = 0; x < S; x++) {
        const fx = Math.max(0, Math.min(S - 1, u0 + (x + 0.5) * step - 0.5)), x0 = Math.min(S - 2, Math.floor(fx)), a = fx - x0;
        const i = (y0 * S + x0) * 4, j = i + S * 4;
        const q = ((src[i] * 256 + src[i + 1]) * (1 - a) + (src[i + 4] * 256 + src[i + 5]) * a) * (1 - b)
          + ((src[j] * 256 + src[j + 1]) * (1 - a) + (src[j + 4] * 256 + src[j + 5]) * a) * b;
        const o = (y * S + x) * 4, qi = Math.round(q), t = (q * 9000) / 65535 + 32768, ti = Math.floor(t);
        hi[o] = qi >> 8; hi[o + 1] = qi & 255; hi[o + 3] = 255;
        for (let k = 0; k < 4; k++) {
          const w = ((y * 2 + (k >> 1)) * W + x * 2 + (k & 1)) * 4;
          rgba[w] = ti >> 8; rgba[w + 1] = ti & 255; rgba[w + 2] = Math.floor((t - ti) * 256); rgba[w + 3] = 255;
        }
      }
    }
    return { w: W, h: W, rgba, hi };
  }
  return null;
}

/** 지금 있는 타일 + 빈 칸은 더 넓은 타일에서 늘린 것으로 임시 고도를 조립. 가운데 5×5 가 모인 뒤 먼저 보여 줄 때 쓴다. */
function assembleProvisionalDem(block: RegionalBlockSpec): { w: number; h: number; rgba: Uint8Array; fill: Map<string, DecodedDemTile> } | null {
  const fill = new Map<string, DecodedDemTile>();
  const items = blockTileJobs(block).map(({ dx, dy, tx, ty }) => {
    const key = demTileKey(block.zoom, tx, ty);
    const have = decodedDemTileCache.get(key);
    if (have) return { dx, dy, img: have };
    const made = upsampleFromParent(block.zoom, tx, ty);
    if (made) fill.set(key, made);
    return { dx, dy, img: made };
  });
  const s = stitchDemTiles(items);
  return s.hitCount > 0 ? { w: s.w, h: s.h, rgba: s.rgba, fill } : null;
}

/** 블록 가운데 5×5(바깥 고리 빼고)의 고도가 모두 왔을 때. 요청은 이미 나갔다고 보고 같은 요청에 얹힌다. */
export async function waitBlockCenterDem(block: RegionalBlockSpec): Promise<boolean> {
  const inner = blockTileJobs(block).filter((j) => j.ring < (REGIONAL_BLOCK_SIDE - 1) / 2);
  const got = await Promise.all(inner.map((j) => fetchOneDecodedDemTile(block.zoom, j.tx, j.ty)));
  return got.every(Boolean);
}

/** 전부 오기 전에 먼저 보여 줄 임시 메시(저장하지 않음). */
export async function loadProvisionalTerrainMesh(block: RegionalBlockSpec, vertExag: number): Promise<RegionalTerrainMeshData | null> {
  const dem = assembleProvisionalDem(block);
  return dem ? loadRegionalTerrainMesh(block, { vertExag, demRgbaOverride: dem, hiFill: dem.fill }) : null;
}

/** 현재 3×3 블록 외곽 1링(상하좌우 12타일)의 DEM을 백그라운드에서 미리 디코드 캐시에 워밍합니다. */
export function prefetchAdjacentDemTiles(block: RegionalBlockSpec): void {
  const n = Math.pow(2, block.zoom);
  const ring: Array<[number, number]> = [];
  for (let d = 0; d < REGIONAL_BLOCK_SIDE; d++) {
    ring.push([block.originTileX + d, block.originTileY - 1]);
    ring.push([block.originTileX + d, block.originTileY + REGIONAL_BLOCK_SIDE]);
    ring.push([block.originTileX - 1, block.originTileY + d]);
    ring.push([block.originTileX + REGIONAL_BLOCK_SIDE, block.originTileY + d]);
  }
  for (const [rx, ry] of ring) {
    if (ry < 0 || ry >= n) continue;
    const tx = ((rx % n) + n) % n;
    if (decodedDemTileCache.has(demTileKey(block.zoom, tx, ry))) continue;
    void fetchOneDecodedDemTile(block.zoom, tx, ry, 'lo');
  }
}

/** 3×3 Terrarium DEM PNG 타일을 캐시 우선으로 디코드해 단일 768×768 RGBA 버퍼로 합칩니다. */
async function fetchStitchedDemRgba(block: RegionalBlockSpec, prio: 'hi' | 'lo' = 'hi', isWanted?: () => boolean): Promise<{ w: number; h: number; rgba: Uint8Array; complete: boolean } | null> {
  const decoded = await Promise.all(
    blockTileJobs(block).map(async (job) => ({ dx: job.dx, dy: job.dy, img: await fetchOneDecodedDemTile(block.zoom, job.tx, job.ty, prio) })),
  );
  if (isWanted && !isWanted()) throw new Error('superseded');
  const stitched = stitchDemTiles(decoded);
  return stitched.hitCount > 0 ? { w: stitched.w, h: stitched.h, rgba: stitched.rgba, complete: stitched.hitCount === decoded.length } : null;
}

function decodeTerrariumJs(rgba: Uint8Array, w: number, h: number, x: number, y: number): number {
  const cx = x < 0 ? 0 : x >= w ? w - 1 : x;
  const cy = y < 0 ? 0 : y >= h ? h - 1 : y;
  const off = (cy * w + cx) * 4;
  const a = rgba[off + 3];
  const r = rgba[off];
  const g = rgba[off + 1];
  const b = rgba[off + 2];
  if (a < 128 || (r === 0 && g === 0 && b === 0)) return 0;
  return r * 256 + g + b / 256 - 32768;
}

/** 네이티브/WASM 미지원 환경용 동일 수식 JS 폴백 메시 빌더. */
export function buildRegionalTerrainMeshJs(args: {
  gridW: number;
  gridH: number;
  spanKm: number;
  vertExag: number;
  curvatureStrength?: number;
  demW: number;
  demH: number;
  demRgba: Uint8Array | null;
}): NativeRegionalTerrainOut {
  const { gridW, gridH, spanKm, vertExag, demW, demH, demRgba } = args;
  const curvStr = args.curvatureStrength ?? 1.0;
  const vertCount = gridW * gridH;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const elevs = new Float32Array(vertCount);
  const invW = 1 / (gridW - 1);
  const invH = 1 / (gridH - 1);
  const inv2R = curvStr / (2 * 6371);
  const exagKm = vertExag * 0.001;
  const hasDem = !!demRgba && demW > 0 && demH > 0;

  for (let iy = 0; iy < gridH; iy++) {
    const v = iy * invH;
    const zKm = (v - 0.5) * spanKm;
    const z2 = zKm * zKm;
    for (let ix = 0; ix < gridW; ix++) {
      const u = ix * invW;
      const xKm = (u - 0.5) * spanKm;
      let rawElevM = 0;
      if (hasDem) {
        const fx = u * (demW - 1);
        const fy = v * (demH - 1);
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const x1 = Math.min(x0 + 1, demW - 1);
        const y1 = Math.min(y0 + 1, demH - 1);
        const tx = fx - x0;
        const ty = fy - y0;
        const h00 = decodeTerrariumJs(demRgba!, demW, demH, x0, y0);
        const h10 = decodeTerrariumJs(demRgba!, demW, demH, x1, y0);
        const h01 = decodeTerrariumJs(demRgba!, demW, demH, x0, y1);
        const h11 = decodeTerrariumJs(demRgba!, demW, demH, x1, y1);
        rawElevM = (h00 + (h10 - h00) * tx) * (1 - ty) + (h01 + (h11 - h01) * tx) * ty;
      }
      const effElevM = rawElevM >= 0 ? rawElevM : rawElevM * 0.04;
      const yKm = effElevM * exagKm - (xKm * xKm + z2) * inv2R;
      const idx = iy * gridW + ix;
      positions[idx * 3] = xKm;
      positions[idx * 3 + 1] = yKm;
      positions[idx * 3 + 2] = zKm;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
      elevs[idx] = rawElevM;
    }
  }

  for (let iy = 0; iy < gridH; iy++) {
    const ym = Math.max(0, iy - 1);
    const yp = Math.min(gridH - 1, iy + 1);
    for (let ix = 0; ix < gridW; ix++) {
      const xm = Math.max(0, ix - 1);
      const xp = Math.min(gridW - 1, ix + 1);
      const iL = iy * gridW + xm;
      const iR = iy * gridW + xp;
      const iU = ym * gridW + ix;
      const iD = yp * gridW + ix;
      const dxX = positions[iR * 3] - positions[iL * 3];
      const dxY = positions[iR * 3 + 1] - positions[iL * 3 + 1];
      const dxZ = positions[iR * 3 + 2] - positions[iL * 3 + 2];
      const dzX = positions[iD * 3] - positions[iU * 3];
      const dzY = positions[iD * 3 + 1] - positions[iU * 3 + 1];
      const dzZ = positions[iD * 3 + 2] - positions[iU * 3 + 2];
      let nx = dzY * dxZ - dzZ * dxY;
      let ny = dzZ * dxX - dzX * dxZ;
      let nz = dzX * dxY - dzY * dxX;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-12) { nx /= len; ny /= len; nz /= len; }
      else { nx = 0; ny = 1; nz = 0; }
      const idx = iy * gridW + ix;
      normals[idx * 3] = nx;
      normals[idx * 3 + 1] = ny;
      normals[idx * 3 + 2] = nz;
    }
  }

  return { positions, normals, uvs, elevs };
}

const meshCache = new Map<string, RegionalTerrainMeshData>();
const MAX_MESH_CACHE = 12;
const REG_MESH_MAGIC = 0x524d5348; // 'RMSH'
const REG_MESH_DISK_VERSION = 1;

export function isRegionalMeshCached(cacheKey: string): boolean { return meshCache.has(cacheKey); }

export function clearRegionalMeshCache(): void {
  meshCache.clear();
  decodedDemTileCache.clear();
}

function putMeshRamCache(cacheKey: string, result: RegionalTerrainMeshData): void {
  meshCache.set(cacheKey, result);
  while (meshCache.size > MAX_MESH_CACHE) {
    const oldest = meshCache.keys().next().value as string;
    meshCache.delete(oldest);
  }
}

export function packRegionalMeshData(data: RegionalTerrainMeshData): Uint8Array {
  const hiW = data.hiHeight?.w ?? 0;
  const hiH = data.hiHeight?.h ?? 0;
  const hiBytes = hiW > 0 && hiH > 0 && data.hiHeight ? data.hiHeight.rgba.byteLength : 0;
  const posB = data.positions.byteLength;
  const normB = data.normals.byteLength;
  const uvB = data.uvs.byteLength;
  const elevB = data.elevs.byteLength;
  const totalBytes = 24 + posB + normB + uvB + elevB + hiBytes;
  const out = new Uint8Array(totalBytes);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, REG_MESH_MAGIC, true);
  dv.setUint32(4, REG_MESH_DISK_VERSION, true);
  dv.setUint32(8, data.gridW, true);
  dv.setUint32(12, data.gridH, true);
  dv.setUint32(16, hiW, true);
  dv.setUint32(20, hiH, true);
  let off = 24;
  out.set(new Uint8Array(data.positions.buffer, data.positions.byteOffset, posB), off); off += posB;
  out.set(new Uint8Array(data.normals.buffer, data.normals.byteOffset, normB), off); off += normB;
  out.set(new Uint8Array(data.uvs.buffer, data.uvs.byteOffset, uvB), off); off += uvB;
  out.set(new Uint8Array(data.elevs.buffer, data.elevs.byteOffset, elevB), off); off += elevB;
  if (hiBytes > 0 && data.hiHeight) {
    out.set(data.hiHeight.rgba, off);
  }
  return out;
}

export function unpackRegionalMeshData(raw: Uint8Array, block: RegionalBlockSpec): RegionalTerrainMeshData | null {
  if (raw.byteLength < 24) return null;
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (dv.getUint32(0, true) !== REG_MESH_MAGIC || dv.getUint32(4, true) !== REG_MESH_DISK_VERSION) return null;
  const gridW = dv.getUint32(8, true);
  const gridH = dv.getUint32(12, true);
  const hiW = dv.getUint32(16, true);
  const hiH = dv.getUint32(20, true);
  if (gridW <= 0 || gridH <= 0 || gridW > 2048 || gridH > 2048) return null;
  const nVerts = gridW * gridH;
  const posB = nVerts * 3 * 4;
  const normB = nVerts * 3 * 4;
  const uvB = nVerts * 2 * 4;
  const elevB = nVerts * 4;
  const hiBytes = hiW > 0 && hiH > 0 ? hiW * hiH * 4 : 0;
  if (raw.byteLength !== 24 + posB + normB + uvB + elevB + hiBytes) return null;
  let off = 24;
  const positions = new Float32Array(raw.slice(off, off + posB).buffer); off += posB;
  const normals = new Float32Array(raw.slice(off, off + normB).buffer); off += normB;
  const uvs = new Float32Array(raw.slice(off, off + uvB).buffer); off += uvB;
  const elevs = new Float32Array(raw.slice(off, off + elevB).buffer); off += elevB;
  const hiHeight = hiBytes > 0 ? { w: hiW, h: hiH, rgba: raw.slice(off, off + hiBytes) } : undefined;
  return {
    positions,
    normals,
    uvs,
    elevs,
    gridW,
    gridH,
    block,
    hasDem: true,
    source: 'native',
    hiHeight,
  };
}

/** 서버의 땅을 새로 구우면 바뀌는 글자(블록 가운데 타일) */
const blockTag = (b: RegionalBlockSpec) => demTileTag(b.zoom, b.originTileX + 1, b.originTileY + 1);

async function readRegionalMeshDiskCache(cacheKey: string, block: RegionalBlockSpec): Promise<RegionalTerrainMeshData | null> {
  try {
    const gz = await readAuxBinaryCache(`regmesh_v3_${await blockTag(block)}${cacheKey}`);
    if (!gz || gz.byteLength < 12) return null;
    const raw = (await nativeGunzipAsync(gz)) ?? gunzipSync(gz);
    return raw ? unpackRegionalMeshData(raw, block) : null;
  } catch {
    return null;
  }
}

function writeRegionalMeshDiskCache(cacheKey: string, data: RegionalTerrainMeshData): void {
  void (async () => {
    try {
      const raw = packRegionalMeshData(data);
      const gz = (await nativeGzipAsync(raw)) ?? gzipSync(raw, { level: 1 });
      writeAuxBinaryCache(`regmesh_v3_${await blockTag(data.block)}${cacheKey}`, gz);
    } catch { /* ignore */ }
  })();
}

/**
 * 지정한 3×3 블록의 광역 3D 과장 지형 메시를 비동기 생성합니다(메모리 · 디스크 캐시 포함).
 * `demRgbaOverride`가 없으면 AWS Terrarium DEM 타일을 받아 C++ 멀티스레드 커널로 굽습니다.
 */
export async function loadRegionalTerrainMesh(
  block: RegionalBlockSpec,
  opts: { gridW?: number; gridH?: number; vertExag?: number; demRgbaOverride?: { w: number; h: number; rgba: Uint8Array } | null; hiFill?: Map<string, DecodedDemTile>;
    /** 'lo' = 미리 받기(지금 볼 블록에 자리를 내줌) */ prio?: 'hi' | 'lo'; /** 거짓이면 받은 뒤 계산을 건너뛰고 실패로 끝낸다 */ isWanted?: () => boolean } = {},
): Promise<RegionalTerrainMeshData> {
  const gridW = opts.gridW ?? REGIONAL_GRID_W;
  const gridH = opts.gridH ?? REGIONAL_GRID_H;
  // 메시는 배율 1 로 굽고 정점 셰이더(uVertExag)가 키운다 — 블록이 바뀌어도 배율이 튀지 않음.
  const vertExag = opts.vertExag ?? 1.0;
  const cacheKey = `${block.key}_${gridW}x${gridH}_${vertExag.toFixed(1)}`;

  if (!opts.demRgbaOverride) {
    const hit = meshCache.get(cacheKey);
    if (hit) return hit;
    const diskHit = await readRegionalMeshDiskCache(cacheKey, block);
    if (diskHit) {
      putMeshRamCache(cacheKey, diskHit);
      return diskHit;
    }
  }

  const dem: { w: number; h: number; rgba: Uint8Array; complete?: boolean } | null = opts.demRgbaOverride !== undefined ? opts.demRgbaOverride : await fetchStitchedDemRgba(block, opts.prio, opts.isWanted);
  const nativeOut = await nativeBuildRegionalTerrainMeshAsync({
    gridW,
    gridH,
    spanKm: block.spanKm,
    vertExag,
    curvatureStrength: 1.0,
    demW: dem?.w ?? 0,
    demH: dem?.h ?? 0,
    demRgba: dem?.rgba ?? null,
  });

  const out = nativeOut ?? buildRegionalTerrainMeshJs({
    gridW,
    gridH,
    spanKm: block.spanKm,
    vertExag,
    curvatureStrength: 1.0,
    demW: dem?.w ?? 0,
    demH: dem?.h ?? 0,
    demRgba: dem?.rgba ?? null,
  });

  const result: RegionalTerrainMeshData = {
    ...out,
    gridW,
    gridH,
    block,
    hasDem: !!dem,
    source: nativeOut ? 'native' : 'js',
    hiHeight: dem ? assembleHiHeight(block, undefined, opts.hiFill) : undefined,
  };

  // 빠진 타일이 있는 메시를 저장하면 구멍이 그대로 남으므로 다 모였을 때만 저장한다.
  if (dem && dem.complete && opts.demRgbaOverride === undefined) {
    putMeshRamCache(cacheKey, result);
    writeRegionalMeshDiskCache(cacheKey, result);
  }
  return result;
}
