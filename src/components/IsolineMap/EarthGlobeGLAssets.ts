/** EarthGlobeGL 분할 조각 — 코드 그대로, 파일만 나눔. */
import { loadTextureAsync } from 'expo-three';
import * as THREE from 'three';
import { setGlobeAsset, type GlobeAssetName } from './globeAssetStatus';
import { perfSpan } from '../../utils/perf/appPerf';
import { unzlibSync } from 'fflate';
import { BASE_DEM_PNG_B64 } from '../../utils/terrain/baseDemData';
import { LAND_SDF_PNG_B64 } from '../../utils/terrain/landMaskData';
import { fromBase64 } from '../../utils/buildings/nightLightsAsset';
import { nativeDecodePngRgbaSync, nativeDecodePngRgbaAsync } from '../../../modules/native-bake';
import { waitForAppActive } from '../../hooks/useAppActive';

import { createGlobalCloudUniforms, syncGlobalCloudUniforms } from '../../utils/weather/globalCloudGrid';


import { createGlobeLocalDetailController, createGlobeLocalDetailUniforms, type GlobeLocalDetailController } from './globeLocalDetail'; import { GLOBE_LOD_RENDER_SCALE, GlobeScaledBlitter } from './globeScaledBlit'; import type { CloudPathData } from '../../utils/weather/weather';




export interface DecodedDem {
  w: number;
  h: number;
  rgba: Uint8Array;
  elevM: Float32Array;
}

export interface DecodedLandMask {
  w: number;
  h: number;
  rgba: Uint8Array;
}

let cachedDem: DecodedDem | null = null;
let cachedLandMask: DecodedLandMask | null = null;

export const yieldFrame = async (): Promise<void> => {
  await waitForAppActive();
  await new Promise<void>(r => setTimeout(r, 0));
  await waitForAppActive();
};

async function decodePngToRgbaAsync(bytes: Uint8Array): Promise<{ w: number; h: number; rgba: Uint8Array }> {
  const nativeDecoded = await nativeDecodePngRgbaAsync(bytes);
  if (nativeDecoded) return nativeDecoded;
  return decodePngToRgba(bytes);
}

function decodePngToRgba(bytes: Uint8Array): { w: number; h: number; rgba: Uint8Array } {
  return perfSpan('지구본:PNG 디코드', () => decodePngToRgbaRaw(bytes), { 바이트: bytes.length });
}

function decodePngToRgbaRaw(bytes: Uint8Array): { w: number; h: number; rgba: Uint8Array } {
  const nativeDecoded = nativeDecodePngRgbaSync(bytes);
  if (nativeDecoded) return nativeDecoded;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 8;
  let w = 0;
  let h = 0;
  let ct = 0;
  const idat: Uint8Array[] = [];
  while (p < bytes.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
    const body = bytes.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = dv.getUint32(p + 8);
      h = dv.getUint32(p + 12);
      ct = body[9];
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
    p += 12 + len;
  }
  const bpp = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[ct] ?? 3;
  const total = idat.reduce((a, b) => a + b.length, 0);
  const z = new Uint8Array(total);
  let o = 0;
  for (const b of idat) { z.set(b, o); o += b.length; }
  const raw = unzlibSync(z);
  const stride = w * bpp;
  const rgba = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = row[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - b);
        const pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      const dst = (y * w + x) * 4;
      if (bpp === 1) {
        const g = cur[x];
        rgba[dst] = g; rgba[dst + 1] = g; rgba[dst + 2] = g; rgba[dst + 3] = 255;
      } else if (bpp === 2) {
        const g = cur[x * 2];
        rgba[dst] = g; rgba[dst + 1] = g; rgba[dst + 2] = g; rgba[dst + 3] = cur[x * 2 + 1];
      } else if (bpp === 3) {
        rgba[dst] = cur[x * 3];
        rgba[dst + 1] = cur[x * 3 + 1];
        rgba[dst + 2] = cur[x * 3 + 2];
        rgba[dst + 3] = 255;
      } else {
        rgba[dst] = cur[x * 4];
        rgba[dst + 1] = cur[x * 4 + 1];
        rgba[dst + 2] = cur[x * 4 + 2];
        rgba[dst + 3] = cur[x * 4 + 3];
      }
    }
    const tmp = prev; prev = cur; cur = tmp;
  }
  return { w, h, rgba };
}

/**
 * 위성 지표 색(NASA Blue Marble Next Generation 2004, 퍼블릭 도메인 — 위키미디어 공용 World.topo.2004-06/12.png 를 2048×1024 JPEG 로 줄임, 2026-12-02).
 * 손으로 정한 위도별 땅 색 대신 실제 숲 · 농지 · 사막 · 습지 · 호수 무늬. 4~9 월은 6 월 판, 그 밖은 12 월 판(북반구 눈 덮임).
 * expo-three 가 네이티브로 디코딩(JS 디코딩 없음). 실패하면 null — 셰이더는 위도 규칙 색으로 남음.
 */
function finishEarthTexture(tex: THREE.Texture): THREE.Texture {
  // 기존 데이터 텍스처(DEM · 육지 마스크)처럼 이미지 첫 행 = 북쪽(v = eqV)이 되도록 뒤집지 않고 올림.
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
const ASSET_TIMEOUT_MS = 12000;
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timeout (${ms}ms)`)), ms);
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}
/**
 * 1) 네이티브 경로: expo-three 로더 → expo-gl 이 stb_image 로 디코딩(빠름). 단 expo-three 로더는 비동기 블록의 오류를 잡지 않아
 *    자산 해석이 실패하면 onError 도 resolve 도 없이 영원히 대기 → 시간 제한을 둠. 네이티브 디코더는 localUri 가 file:// 가 아니면 조용히 빈 이미지.
 * 2) 폴백 경로: 폰에서 이미 검증된 야간 불빛과 같은 방식 — Asset.downloadAsync → FileSystem base64 → JS PNG 디코딩 → DataTexture.
 *    PNG(8 비트 · 비인터레이스)만 가능 — 그래서 월별 지표도 PNG.
 * 하네스(웹)는 expo-three 스텁이 TextureLoader 로 읽으므로 1) 만 쓰임. 둘 다 실패하면 null — 셰이더는 대체 색(위도 규칙색 · 내장 해안 · 잡음 구름 · 256 px 수심).
 */
async function loadEarthImageTexture(asset: unknown, what: string, key?: GlobeAssetName): Promise<THREE.Texture | null> {
  const errStr = (e: unknown) => String((e as Error)?.stack ?? (e as Error)?.message ?? e).replace(/\s+/g, ' ').slice(0, 300);
  const tag = '[EarthGlobeGL] ' + what;
  // 진단(2026-12-02 폰 로그): 자산 메타와 단계별 상태를 문자열로 남김 — RN console.warn 은 두 번째 인자(Error)를 로그캣에 안 찍음.
  try {
    const A = (require('expo-asset') as { Asset: { fromModule: (m: number) => { uri: string; localUri: string | null; width?: number; height?: number; downloaded?: boolean; hash?: string | null } } }).Asset;
    const a0 = A.fromModule(asset as number);
    console.warn(`${tag} 시작 uri=${a0.uri} local=${a0.localUri} wh=${a0.width}x${a0.height} dl=${a0.downloaded} hash=${a0.hash}`);
  } catch (e) { console.warn(`${tag} 자산 메타 조회 실패 ${errStr(e)}`); }
  let nativeErr = '';
  const t0 = Date.now();
  try {
    const tex = (await withTimeout(loadTextureAsync({ asset: asset as never }) as Promise<THREE.Texture>, ASSET_TIMEOUT_MS, what)) as THREE.Texture;
    if (key) setGlobeAsset(key, 'ok', 'native');
    console.warn(`${tag} 네이티브 성공 ${Date.now() - t0}ms`);
    return finishEarthTexture(tex);
  } catch (e) {
    nativeErr = errStr(e);
    console.warn(`${tag} 네이티브 실패 ${Date.now() - t0}ms → JS 폴백: ${nativeErr}`);
  }
  let step = '시작';
  try {
    const { Asset } = require('expo-asset') as { Asset: { fromModule: (m: number) => { downloadAsync: () => Promise<unknown>; localUri: string | null; uri: string } } };
    step = 'expo-file-system 불러오기';
    const FileSystem = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
    step = 'Asset.fromModule';
    const a = Asset.fromModule(asset as number);
    step = 'downloadAsync';
    await withTimeout(a.downloadAsync(), ASSET_TIMEOUT_MS, what + ' 내려받기');
    const uri = a.localUri ?? a.uri;
    console.warn(`${tag} 폴백: 내려받음 uri=${uri}`);
    step = 'readAsStringAsync';
    const b64 = await withTimeout(FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 }), ASSET_TIMEOUT_MS, what + ' 읽기');
    console.warn(`${tag} 폴백: 읽음 base64 길이=${b64.length}`);
    await yieldFrame();   // 디코딩 전에 UI 에 양보
    step = 'fromBase64';
    const pngBytes = fromBase64(b64);
    await yieldFrame();
    step = 'decodePngToRgbaAsync';
    const { w, h, rgba } = await decodePngToRgbaAsync(pngBytes);
    step = 'DataTexture';
    const tex = new THREE.DataTexture(rgba, w, h, THREE.RGBAFormat);
    if (key) setGlobeAsset(key, 'ok', 'js — 네이티브 실패: ' + nativeErr);
    console.warn(`${tag} 폴백 성공 ${w}x${h}`);
    return finishEarthTexture(tex);
  } catch (e) {
    const jsErr = `[${step}] ${errStr(e)}`;
    if (key) setGlobeAsset(key, 'fail', '네이티브: ' + nativeErr + ' / JS: ' + jsErr);
    console.warn(`${tag} JS 폴백 실패 ${jsErr}`);
    return null;
  }
}
// 월별 위성 지표(Blue Marble Next Generation 2004 의 12 달 판 — 눈 · 식생 · 계절 습지가 달마다 다름). 1536×768 PNG(JS 폴백 디코딩이 가능하도록 JPEG 에서 바꿈)(최대 확대에서도 위성 영상 자체가 한계라 2048 에서 줄임).
const ALBEDO_BY_MONTH = [
  require('../../../assets/earth/bluemarble_1536_01.png'), require('../../../assets/earth/bluemarble_1536_02.png'),
  require('../../../assets/earth/bluemarble_1536_03.png'), require('../../../assets/earth/bluemarble_1536_04.png'),
  require('../../../assets/earth/bluemarble_1536_05.png'), require('../../../assets/earth/bluemarble_1536_06.png'),
  require('../../../assets/earth/bluemarble_1536_07.png'), require('../../../assets/earth/bluemarble_1536_08.png'),
  require('../../../assets/earth/bluemarble_1536_09.png'), require('../../../assets/earth/bluemarble_1536_10.png'),
  require('../../../assets/earth/bluemarble_1536_11.png'), require('../../../assets/earth/bluemarble_1536_12.png'),
];
export function loadEarthAlbedoTexture(date: Date): Promise<THREE.Texture | null> {
  return loadEarthImageTexture(ALBEDO_BY_MONTH[date.getUTCMonth()], 'albedo', 'albedo');
}
/**
 * 육지 SDF 4096×2048(같은 위성 영상의 바다 색에서 뽑음 — tools/globe-preview/make-land-sdf.js, 128 = 해안, 1 화소 = 4 단계).
 * 내장 1440×720(Natural Earth 110m)보다 해안이 촘촘(적도 약 10 km 칸). 지형 메시는 내장 마스크 그대로, 셰이더 텍스처만 바꿈.
 */
/** 육지 고도 2048×1024(tools/globe-preview/make-land-elev.js — AWS 공개 고도 타일 z3, h = 9000 m · v²). 산 높이(과장) · 음영. */
export function loadEarthElevTexture(): Promise<THREE.Texture | null> {
  return loadEarthImageTexture(require('../../../assets/earth/elev_2048.png'), 'land elevation', 'elev');
}
/** 해저 깊이 2048×1024(tools/globe-preview/make-bathy.js — AWS 공개 고도 타일 z3, d = 8000 m · v²). */
export function loadEarthBathyTexture(): Promise<THREE.Texture | null> {
  return loadEarthImageTexture(require('../../../assets/earth/bathy_2048.png'), 'bathy', 'bathy');
}
/**
 * 월별 운량 스냅샷(tools/globe-preview/make-cloud-clim.js … snap — NASA GIBS MODIS Terra + Aqua 2024, 달마다 15 일 하루).
 * 평균(여러 날)은 그날의 저기압 · 전선 · 맑은 구역을 지워 지구 전체 화면이 고르게 얼룩졌음 → 실제 하루의 배치.
 */
export function loadEarthCloudClimTexture(): Promise<THREE.Texture | null> {
  return loadEarthImageTexture(require('../../../assets/earth/cloud_snap_2024.png'), 'cloud snapshot', 'cloud');
}
/** 해 바로 아래 위도 · 경도 → 지구 좌표 단위 벡터(셰이더 nEarth 와 같은 축: x = cosφ·sinλ, y = sinφ, z = cosφ·cosλ). */
export function sunEarthOf(latDeg: number, lonDeg: number): THREE.Vector3 {
  const la = (latDeg * Math.PI) / 180, lo = (lonDeg * Math.PI) / 180;
  return new THREE.Vector3(Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo));
}
/** 날짜 → 월 위치(0 = 1 월 1 일, 12 = 다음 1 월 1 일). 셰이더가 앞뒤 달을 섞음. */
export function cloudMonthOf(d: Date): number {
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  const start = Date.UTC(y, m, 1), next = Date.UTC(y, m + 1, 1);
  return m + (d.getTime() - start) / (next - start);
}
export function loadEarthLandSdfTexture(): Promise<THREE.Texture | null> {
  return loadEarthImageTexture(require('../../../assets/earth/land_sdf_4096.png'), 'land sdf', 'sdf');
}

export function getBaseDemSync(): DecodedDem | null {
  if (cachedDem) return cachedDem;
  try {
    const bytes = fromBase64(BASE_DEM_PNG_B64);
    const { w, h, rgba } = decodePngToRgba(bytes);
    const elevM = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const idx = i * 4;
      elevM[i] = rgba[idx] * 256 + rgba[idx + 1] + rgba[idx + 2] / 256 - 32768;
    }
    cachedDem = { w, h, rgba, elevM };
    return cachedDem;
  } catch (e) {
    if (__DEV__) console.warn('[EarthGlobeGL] base DEM decode failed', e);
    return null;
  }
}

export async function getBaseDemAsync(): Promise<DecodedDem | null> {
  if (cachedDem) return cachedDem;
  try {
    const bytes = fromBase64(BASE_DEM_PNG_B64);
    await yieldFrame();
    const { w, h, rgba } = await decodePngToRgbaAsync(bytes);
    const total = w * h;
    const elevM = new Float32Array(total);
    const CHUNK = 262144;
    for (let start = 0; start < total; start += CHUNK) {
      const end = Math.min(total, start + CHUNK);
      for (let i = start; i < end; i++) {
        const idx = i * 4;
        elevM[i] = rgba[idx] * 256 + rgba[idx + 1] + rgba[idx + 2] / 256 - 32768;
      }
      if (end < total) await yieldFrame();
    }
    cachedDem = { w, h, rgba, elevM };
    return cachedDem;
  } catch (e) {
    if (__DEV__) console.warn('[EarthGlobeGL] base DEM async decode failed', e);
    return null;
  }
}

export function getLandMaskSync(): DecodedLandMask | null {
  if (cachedLandMask) return cachedLandMask;
  try {
    const bytes = fromBase64(LAND_SDF_PNG_B64);
    const { w, h, rgba } = decodePngToRgba(bytes);
    cachedLandMask = { w, h, rgba };
    return cachedLandMask;
  } catch (e) {
    if (__DEV__) console.warn('[EarthGlobeGL] land mask decode failed', e);
    return null;
  }
}

export async function getLandMaskAsync(): Promise<DecodedLandMask | null> {
  if (cachedLandMask) return cachedLandMask;
  try {
    const bytes = fromBase64(LAND_SDF_PNG_B64);
    await yieldFrame();
    const { w, h, rgba } = await decodePngToRgbaAsync(bytes);
    cachedLandMask = { w, h, rgba };
    return cachedLandMask;
  } catch (e) {
    if (__DEV__) console.warn('[EarthGlobeGL] land mask async decode failed', e);
    return null;
  }
}

