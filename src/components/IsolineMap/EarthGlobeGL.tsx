/**
 * EarthGlobeGL.tsx — 우주 모드 지구본의 3D 폴리곤 지형 · 해양 광학 · 밤하늘 셰이더 레이어.
 *
 * - 번들된 전 지구 고도·해저 수심(assets/dem/base_terrarium_z0.png)으로 실제 3D 구면 폴리곤
 *   정점을 변위(고산·산맥 입체 폴리곤)하고, 위도·경도·고도·경사도 기반 토질/식생/암석/설선 색을 입힙니다.
 * - 바다는 해저 수심에 따른 Beer-Lambert 흡수·산란, 스넬 법칙 굴절, 프레넬 반사 및 태양 반사광을 계산합니다.
 * - 태양이 닿지 않는 밤 영역은 대기 박명(Rayleigh/Mie) 산란과 우주 시점 암부 대비, NASA 야간 불빛을 표현합니다.
 */
import React, { useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { GLView, type ExpoWebGLRenderingContext } from 'expo-gl';
import { Renderer, loadTextureAsync } from 'expo-three';
import * as THREE from 'three';
import { setGlobeAsset, resetGlobeAssets, type GlobeAssetName } from './globeAssetStatus';
import { perfMark, perfSpan } from '../../utils/perf/appPerf';
import { unzlibSync, gzipSync, gunzipSync } from 'fflate';
import { BASE_DEM_PNG_B64 } from '../../utils/terrain/baseDemData';
import { LAND_SDF_PNG_B64 } from '../../utils/terrain/landMaskData';
import { fromBase64, getCachedNightLights, loadNightLights } from '../../utils/buildings/nightLightsAsset';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../../utils/cache/binaryCache';
import { GLOBE_ATMOS_KM, GLOBE_VERT_EXAG } from './globeScale';
import type { NightLights } from '../../utils/buildings/cityLightMap';
import {
  computeEqToCamMatrix,
  createSpaceMilkyWay,
  createSpaceStarFieldAsync,
  updateSpacePlanets,
  type SpaceMilkyWayHandle,
  type SpaceStarFieldHandle,
} from './SpaceBackdropGL';
import { peekGlobalWindAtlasTexture, loadGlobalWindAtlasTexture } from '../../utils/weather/globalWindCirculation'; import { createGlobalCloudUniforms, syncGlobalCloudUniforms } from '../../utils/weather/globalCloudGrid';
import {
  nativeBuildEarthTerrainMeshSync,
  nativeBuildEarthTerrainMeshAsync,
  nativeBuildNightTextureSync,
  nativeBuildNightTextureAsync,
  nativeDecodePngRgbaSync,
  nativeDecodePngRgbaAsync,
  nativeGzipAsync,
  nativeGunzipAsync,
} from '../../../modules/native-bake';
import { setVolumetricStatus } from '../../engine/volumetric/volumetricStatus';
import { EARTH_VERT, EARTH_FRAG, SHELL_TOP_KM, SHELL_VERT, SHELL_FRAG } from './EarthGlobeShaders'; import { createGlobeLocalDetailController, createGlobeLocalDetailUniforms, type GlobeLocalDetailController } from './globeLocalDetail'; import { GLOBE_LOD_RENDER_SCALE, GlobeScaledBlitter } from './globeScaledBlit'; import type { CloudPathData } from '../../utils/weather/weather';
import { instrumentGlCalls } from '../../utils/perf/glCallStats';
import { createStaggeredShaderCompiler } from '../../utils/perf/staggeredShaderCompiler';
import { isAppForeground, useAppActive, waitForAppActive } from '../../hooks/useAppActive';

interface DecodedDem {
  w: number;
  h: number;
  rgba: Uint8Array;
  elevM: Float32Array;
}

interface DecodedLandMask {
  w: number;
  h: number;
  rgba: Uint8Array;
}

let cachedDem: DecodedDem | null = null;
let cachedLandMask: DecodedLandMask | null = null;
let cachedSphereGeo: THREE.BufferGeometry | null = null;

const yieldFrame = async (): Promise<void> => {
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

function sampleLandSdfCpu(lm: DecodedLandMask, lonRad: number, latRad: number): number {
  let u = (lonRad / (Math.PI * 2) + 0.5) % 1;
  if (u < 0) u += 1;
  const v = Math.max(0, Math.min(1, 0.5 - latRad / Math.PI));
  const x = Math.min(lm.w - 1, Math.max(0, Math.floor(u * lm.w)));
  const y = Math.min(lm.h - 1, Math.max(0, Math.floor(v * lm.h)));
  return lm.rgba[(y * lm.w + x) * 4] / 255;
}

function sampleElevCpu(dem: DecodedDem, lm: DecodedLandMask | null, lonRad: number, latRad: number): number {
  const twoPi = Math.PI * 2;
  let u = (lonRad / twoPi + 0.5) % 1;
  if (u < 0) u += 1;
  const latC = Math.max(-1.48442, Math.min(1.48442, latRad));
  const v = Math.max(0, Math.min(0.996, 0.5 - Math.log(Math.tan(Math.PI * 0.25 + latC * 0.5)) / twoPi));

  const stX = u * dem.w - 0.5;
  const stY = v * dem.h - 0.5;
  const i0x = Math.floor(stX);
  const i0y = Math.floor(stY);
  const fx = stX - i0x;
  const fy = stY - i0y;

  const x0 = ((i0x % dem.w) + dem.w) % dem.w;
  const x1 = (x0 + 1) % dem.w;
  const y0 = Math.max(0, Math.min(dem.h - 1, i0y));
  const y1 = Math.max(0, Math.min(dem.h - 1, i0y + 1));

  const h00 = dem.elevM[y0 * dem.w + x0];
  const h10 = dem.elevM[y0 * dem.w + x1];
  const h01 = dem.elevM[y1 * dem.w + x0];
  const h11 = dem.elevM[y1 * dem.w + x1];
  let h = (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;

  // 남극(-78° ~ -84°) 이남은 메르카토르 절단선 대신 균일한 빙상 고원으로 부드럽게 수렴시켜 극점 핀휠 방지
  if (latRad < -1.36) {
    const t = Math.max(0, Math.min(1, (-1.36 - latRad) / 0.10));
    const st = t * t * (3 - 2 * t);
    h = h * (1 - st) + 2200 * st;
  }

  if (lm) {
    const sdf = sampleLandSdfCpu(lm, lonRad, latRad);
    h = sdf >= 0.5 ? Math.max(h, 25) : Math.min(h, -25);
  }
  return h;
}

/**
 * 실제 지형 고도로 정점을 변위시킨 3D 지구 폴리곤 메시를 생성합니다.
 * 육지 산맥/고원은 반경 최대 +2.4%까지 입체 돌출되고, 해수면 이하는 반경 1.0을 유지합니다.
 */
export function getEarthTerrainGeometry(dem: DecodedDem, lm: DecodedLandMask | null): THREE.BufferGeometry {
  if (cachedSphereGeo) return cachedSphereGeo;
  const geo = new THREE.SphereGeometry(1, 360, 180);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const count = pos.count;
  const idxAttr = geo.index;
  if (idxAttr && pos.array instanceof Float32Array) {
    const idxU32 = idxAttr.array instanceof Uint32Array ? idxAttr.array : Uint32Array.from(idxAttr.array);
    const nativeMesh = nativeBuildEarthTerrainMeshSync({
      vertCount: count,
      indexCount: idxU32.length,
      vertExag: GLOBE_VERT_EXAG,
      demW: dem.w,
      demH: dem.h,
      demElev: dem.elevM,
      lmW: lm?.w ?? 0,
      lmH: lm?.h ?? 0,
      lmRgba: lm?.rgba ?? null,
      posIn: pos.array,
      idxIn: idxU32,
    });
    if (nativeMesh) {
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nativeMesh.positions), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nativeMesh.normals), 3));
      geo.setAttribute('aSphereNormal', new THREE.BufferAttribute(new Float32Array(nativeMesh.sphereNormals), 3));
      geo.setAttribute('aElev', new THREE.BufferAttribute(new Float32Array(nativeMesh.elevAttr), 1));
      cachedSphereGeo = geo;
      return geo;
    }
  }
  const sphereNormals = new Float32Array(count * 3);
  const elevAttr = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const len = Math.hypot(x, y, z) || 1;
    const nx = x / len;
    const ny = y / len;
    const nz = z / len;

    sphereNormals[i * 3] = nx;
    sphereNormals[i * 3 + 1] = ny;
    sphereNormals[i * 3 + 2] = nz;

    const latRad = Math.asin(Math.max(-1, Math.min(1, ny)));
    const lonRad = Math.atan2(nx, nz);
    const h = sampleElevCpu(dem, lm, lonRad, latRad);
    elevAttr[i] = h;

    // 고도 지도가 오기 전 첫 그림용(정점 셰이더가 elev_2048 로 다시 솟게 함). 같은 높이 과장.
    const disp = h > 0 ? (h / 6371000) * GLOBE_VERT_EXAG : 0;
    const r = 1 + disp;
    pos.setXYZ(i, nx * r, ny * r, nz * r);
  }

  geo.setAttribute('aSphereNormal', new THREE.BufferAttribute(sphereNormals, 3));
  geo.setAttribute('aElev', new THREE.BufferAttribute(elevAttr, 1));
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  cachedSphereGeo = geo;
  return geo;
}

function finishNightTexture(rgba: Uint8Array, dw: number, dh: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(rgba, dw, dh, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

const EARTH_TERRAIN_CACHE_MAGIC = 0x31525445; // 'ETR1'
const EARTH_SPHERE_W = 360;
const EARTH_SPHERE_H = 180;
const EARTH_SPHERE_VERTS = (EARTH_SPHERE_W + 1) * (EARTH_SPHERE_H + 1);

/**
 * THREE.SphereGeometry(1, 360, 180)과 정점 순서·UV·인덱스가 1:1 동일한 구면 메시를
 * JS Array.push() 없이 사전 할당 TypedArray + 청크 양보로 생성해 수백 ms JS 정지를 제거합니다.
 */
async function buildUnitSphereGeometryAsync(
  widthSegments: number,
  heightSegments: number,
  needPositions: boolean,
): Promise<{ geo: THREE.BufferGeometry; positions: Float32Array | null; indices: Uint32Array }> {
  const stride = widthSegments + 1;
  const vertCount = stride * (heightSegments + 1);
  const positions = needPositions ? new Float32Array(vertCount * 3) : null;
  const uvs = new Float32Array(vertCount * 2);
  const twoPi = Math.PI * 2;

  let vi = 0;
  for (let iy = 0; iy <= heightSegments; iy++) {
    const v = iy / heightSegments;
    const uOffset = iy === 0 ? 0.5 / widthSegments : (iy === heightSegments ? -0.5 / widthSegments : 0);
    const theta = v * Math.PI;
    const sinTheta = Math.sin(theta);
    const cosTheta = Math.cos(theta);
    for (let ix = 0; ix <= widthSegments; ix++) {
      const u = ix / widthSegments;
      if (positions) {
        const phi = u * twoPi;
        const p3 = vi * 3;
        positions[p3] = -Math.cos(phi) * sinTheta;
        positions[p3 + 1] = cosTheta;
        positions[p3 + 2] = Math.sin(phi) * sinTheta;
      }
      const uv2 = vi * 2;
      uvs[uv2] = u + uOffset;
      uvs[uv2 + 1] = 1 - v;
      vi++;
    }
    if (iy > 0 && (iy & 15) === 0) await yieldFrame();
  }

  const indices = new Uint32Array((heightSegments - 1) * widthSegments * 6);
  let ii = 0;
  for (let iy = 0; iy < heightSegments; iy++) {
    const rowA = iy * stride;
    const rowB = (iy + 1) * stride;
    for (let ix = 0; ix < widthSegments; ix++) {
      const a = rowA + ix + 1;
      const b = rowA + ix;
      const c = rowB + ix;
      const d = rowB + ix + 1;
      if (iy !== 0) {
        indices[ii++] = a;
        indices[ii++] = b;
        indices[ii++] = d;
      }
      if (iy !== heightSegments - 1) {
        indices[ii++] = b;
        indices[ii++] = c;
        indices[ii++] = d;
      }
    }
    if (iy > 0 && (iy & 31) === 0) await yieldFrame();
  }

  const geo = new THREE.BufferGeometry();
  if (positions) {
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return { geo, positions, indices };
}

async function getEarthTerrainGeometryAsync(dem: DecodedDem, lm: DecodedLandMask | null): Promise<THREE.BufferGeometry> {
  if (cachedSphereGeo) return cachedSphereGeo;
  const count = EARTH_SPHERE_VERTS;
  // 디스크 캐시를 먼저 확인해 히트 시 정점 삼각함수 계산을 생략하고 UV·인덱스만 청크 생성합니다.
  try {
    const compressed = await readAuxBinaryCache('earth_terrain_v1');
    if (compressed && compressed.byteLength > 0) {
      const raw = (await nativeGunzipAsync(compressed)) ?? gunzipSync(compressed);
      if (raw.byteLength === 8 + count * 10 * 4) {
        const aligned = raw.byteOffset % 4 === 0
          ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
          : new Uint8Array(raw).buffer;
        const hdr = new Uint32Array(aligned, 0, 2);
        if (hdr[0] === EARTH_TERRAIN_CACHE_MAGIC && hdr[1] === count) {
          await yieldFrame();
          const { geo } = await buildUnitSphereGeometryAsync(EARTH_SPHERE_W, EARTH_SPHERE_H, false);
          let off = 8;
          const take = (n: number) => { const a = new Float32Array(aligned, off, n); off += n * 4; return a; };
          geo.setAttribute('position', new THREE.BufferAttribute(take(count * 3), 3));
          geo.setAttribute('normal', new THREE.BufferAttribute(take(count * 3), 3));
          geo.setAttribute('aSphereNormal', new THREE.BufferAttribute(take(count * 3), 3));
          geo.setAttribute('aElev', new THREE.BufferAttribute(take(count), 1));
          cachedSphereGeo = geo;
          return geo;
        }
      }
    }
  } catch { /* fallback to compute */ }

  const { geo, positions: basePositions, indices: idxU32 } = await buildUnitSphereGeometryAsync(EARTH_SPHERE_W, EARTH_SPHERE_H, true);
  await yieldFrame();
  if (basePositions) {
    const nativeMesh = await nativeBuildEarthTerrainMeshAsync({
      vertCount: count,
      indexCount: idxU32.length,
      vertExag: GLOBE_VERT_EXAG,
      demW: dem.w,
      demH: dem.h,
      demElev: dem.elevM,
      lmW: lm?.w ?? 0,
      lmH: lm?.h ?? 0,
      lmRgba: lm?.rgba ?? null,
      posIn: basePositions,
      idxIn: idxU32,
    });
    if (nativeMesh) {
      const positions = new Float32Array(nativeMesh.positions);
      const normals = new Float32Array(nativeMesh.normals);
      const sphereNormals = new Float32Array(nativeMesh.sphereNormals);
      const elevAttr = new Float32Array(nativeMesh.elevAttr);
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      geo.setAttribute('aSphereNormal', new THREE.BufferAttribute(sphereNormals, 3));
      geo.setAttribute('aElev', new THREE.BufferAttribute(elevAttr, 1));
      cachedSphereGeo = geo;
      void (async () => {
        try {
          await yieldFrame();
          const outBuf = new ArrayBuffer(8 + count * 10 * 4);
          const h = new Uint32Array(outBuf, 0, 2);
          h[0] = EARTH_TERRAIN_CACHE_MAGIC;
          h[1] = count;
          let off = 8;
          const put = (a: Float32Array) => { new Float32Array(outBuf, off, a.length).set(a); off += a.length * 4; };
          put(positions); put(normals); put(sphereNormals); put(elevAttr);
          const raw = new Uint8Array(outBuf);
          const gz = (await nativeGzipAsync(raw)) ?? gzipSync(raw);
          writeAuxBinaryCache('earth_terrain_v1', gz);
        } catch { /* ignore */ }
      })();
      return geo;
    }
  }
  return getEarthTerrainGeometry(dem, lm);
}

async function readEarthNightTexDiskCache(): Promise<THREE.DataTexture | null> {
  try {
    const compressed = await readAuxBinaryCache('earth_night_2048_v1');
    if (!compressed || compressed.byteLength === 0) return null;
    const gray = (await nativeGunzipAsync(compressed)) ?? gunzipSync(compressed);
    const total = 2048 * 1024;
    if (gray.byteLength !== total) return null;
    const rgba = new Uint8Array(total * 4);
    const CHUNK = 65536;
    for (let start = 0; start < total; start += CHUNK) {
      const end = Math.min(total, start + CHUNK);
      for (let i = start; i < end; i++) {
        const v = gray[i];
        const o = i * 4;
        rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
      }
      if (end < total) await yieldFrame();
    }
    return finishNightTexture(rgba, 2048, 1024);
  } catch {
    return null;
  }
}

async function buildNightTextureAsync(m: NightLights): Promise<THREE.DataTexture> {
  const dw = 2048;
  const dh = 1024;
  const diskTex = await readEarthNightTexDiskCache();
  if (diskTex) return diskTex;
  if (!m.data || m.data.length === 0) {
    const full = await loadNightLights();
    if (full && full.data.length > 0) m = full;
  }
  const nativeRgba = await nativeBuildNightTextureAsync(m.w, m.h, dw, dh, m.data);
  const rgba = nativeRgba ?? (buildNightTexture(m).image.data as Uint8Array);
  void (async () => {
    try {
      const total = dw * dh;
      const gray = new Uint8Array(total);
      const CHUNK = 65536;
      for (let start = 0; start < total; start += CHUNK) {
        const end = Math.min(total, start + CHUNK);
        for (let i = start; i < end; i++) gray[i] = rgba[i * 4];
        if (end < total) await yieldFrame();
      }
      const gz = (await nativeGzipAsync(gray)) ?? gzipSync(gray);
      writeAuxBinaryCache('earth_night_2048_v1', gz);
    } catch { /* ignore */ }
  })();
  return finishNightTexture(rgba, dw, dh);
}

function buildNightTexture(m: NightLights): THREE.DataTexture {
  // 2048×1024, 칸 안 최댓값과 평균을 섞어 줄임 — 예전엔 900×450 에 4 칸마다 하나만 집어(최근접) 도시 불빛 점의 대부분이 빠졌고, 확대하면 불빛이 사라져 보였음.
  const dw = 2048;
  const dh = 1024;
  const nativeRgba = nativeBuildNightTextureSync(m.w, m.h, dw, dh, m.data);
  if (nativeRgba) return finishNightTexture(nativeRgba, dw, dh);
  const rgba = new Uint8Array(dw * dh * 4);
  const sx = m.w / dw;
  const sy = m.h / dh;
  for (let y = 0; y < dh; y++) {
    const y0 = Math.min(m.h - 1, Math.floor(y * sy));
    const y1 = Math.min(m.h - 1, Math.max(y0, Math.ceil((y + 1) * sy) - 1));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.min(m.w - 1, Math.floor(x * sx));
      const x1 = Math.min(m.w - 1, Math.max(x0, Math.ceil((x + 1) * sx) - 1));
      let mx = 0, sum = 0, n = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * m.w;
        for (let xx = x0; xx <= x1; xx++) { const v = m.data[row + xx]; if (v > mx) mx = v; sum += v; n++; }
      }
      const v = Math.round(0.6 * mx + 0.4 * (sum / n));
      const dst = (y * dw + x) * 4;
      rgba[dst] = v;
      rgba[dst + 1] = v;
      rgba[dst + 2] = v;
      rgba[dst + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(rgba, dw, dh, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

export { GLOBE_VERT_EXAG };
export { EARTH_VERT, EARTH_FRAG } from './EarthGlobeShaders';

export interface AtmosphereShell { mesh: THREE.Mesh; mat: THREE.ShaderMaterial }
export function createAtmosphereShell(): AtmosphereShell {
  const mat = new THREE.ShaderMaterial({
    vertexShader: SHELL_VERT,
    fragmentShader: SHELL_FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uSunDir: { value: new THREE.Vector3(0, 0, 1) }, uOpacity: { value: 1 }, uExposure: { value: 1.4 }, uMorph: { value: 1 }, uGroundGrain: { value: 1 }, uGroundGrainCell: { value: 2 } },
  });
  const ext = 1 + SHELL_TOP_KM / 6371 + 0.01;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2 * ext, 2 * ext), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;   // 원반보다 먼저(원반이 안쪽을 덮음)
  return { mesh, mat };
}
/** 원반과 같은 자리 · 크기(화면 px)로. sunCam = 원반 셰이더의 uSunDir(카메라 좌표). */
export function updateAtmosphereShell(sh: AtmosphereShell, o: { x: number; y: number; radius: number; z: number; sunCam: THREE.Vector3; opacity: number; exposure: number; morph: number; groundGrain?: number; groundGrainCell?: number }): void {
  sh.mesh.position.set(o.x, o.y, o.z);
  sh.mesh.scale.setScalar(Math.max(1, o.radius));
  (sh.mat.uniforms.uSunDir.value as THREE.Vector3).copy(o.sunCam);
  sh.mat.uniforms.uOpacity.value = o.opacity;
  sh.mat.uniforms.uExposure.value = o.exposure;
  sh.mat.uniforms.uMorph.value = o.morph;
  sh.mat.uniforms.uGroundGrain.value = o.groundGrain ?? 1;
  sh.mat.uniforms.uGroundGrainCell.value = o.groundGrainCell ?? 2;
  sh.mesh.visible = o.morph >= 0.5;
}

interface Props {
  width: number;
  height: number;
  cx: number;
  cy: number;
  radius: number;
  morph?: number;
  rotate: readonly [number, number] | readonly [number, number, number];
  subsolar: { latitude: number; longitude: number };
  selectedDate?: Date;
  opacity?: number;
  /** 전 지구 구름 · 구름 그림자 표시(우주 모드 표시 요소). */
  showClouds?: boolean;
  showCloudShadow?: boolean;
  /** 달 위치(달 바로 아래 지점)와 밝은 면 비율 — 일식 그림자 · 달빛. 없으면 끔. */
  sublunar?: { latitude: number; longitude: number } | null;
  moonFraction?: number;
  /** 오로라: Kp 지수와 켬/끔(우주 모드 표시 요소). */
  auroraKp?: number;
  showAurora?: boolean;
  groundGrain?: boolean;
  groundGrainCell?: number; cloudRing?: CloudPathData[] | null; cloudRingCenter?: { lat: number; lon: number } | null;
  onReadyChange?: (ready: boolean) => void;
}

const smoothstepNum = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export const EarthGlobeGL: React.FC<Props> = ({
  width,
  height,
  cx,
  cy,
  radius,
  morph = 1,
  rotate,
  subsolar,
  selectedDate,
  opacity = 1,
  showClouds = true,
  showCloudShadow = true,
  sublunar = null,
  moonFraction = 0.5,
  auroraKp = 2,
  showAurora = true,
  groundGrain = true,
  groundGrainCell = 2, cloudRing = null, cloudRingCenter = null,
  onReadyChange,
}) => {
  const glRef = useRef<ExpoWebGLRenderingContext | null>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const skySceneRef = useRef<THREE.Scene | null>(null);
  const skyCameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const milkyWayRef = useRef<SpaceMilkyWayHandle | null>(null);
  const starFieldRef = useRef<SpaceStarFieldHandle | null>(null);
  const eqToCamRef = useRef(new THREE.Matrix3()), tmpRotMat4Ref = useRef(new THREE.Matrix4()), blitterRef = useRef(new GlobeScaledBlitter());
  const meshRef = useRef<THREE.Mesh | null>(null);
  const shellRef = useRef<AtmosphereShell | null>(null);
  const matRef = useRef<THREE.ShaderMaterial | null>(null); const localDetailRef = useRef<GlobeLocalDetailController | null>(null);
  const lastMotionKeyRef = useRef('');
  const lodRef = useRef(0);
  const albedoMonthRef = useRef(-1);
  const albedoLoadSeq = useRef(0);
  const lodTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readyRef = useRef(false);
  const onReadyCbRef = useRef(onReadyChange);
  onReadyCbRef.current = onReadyChange;

  const propsRef = useRef({ width, height, cx, cy, radius, morph, rotate, subsolar, selectedDate, opacity, showClouds, showCloudShadow, sublunar, moonFraction, auroraKp, showAurora, groundGrain, groundGrainCell, cloudRing, cloudRingCenter });
  propsRef.current = { width, height, cx, cy, radius, morph, rotate, subsolar, selectedDate, opacity, showClouds, showCloudShadow, sublunar, moonFraction, auroraKp, showAurora, groundGrain, groundGrainCell, cloudRing, cloudRingCenter };

  const appActive = useAppActive();

  const renderNow = (force = false) => {
    if (!isAppForeground()) return;
    const gl = glRef.current;
    const r = rendererRef.current;
    const s = sceneRef.current;
    const c = cameraRef.current;
    const mesh = meshRef.current;
    const m = matRef.current;
    if (!gl || !r || !s || !c || !mesh || !m) return;
    const p = propsRef.current;
    if (!force && p.opacity <= 0.001) return;

    // 움직임 감지: 돌리기 · 확대 · 시간 바꾸기로 값이 달라진 프레임은 가벼운 셰이더(uLod 1), 0.18 초 멈추면 전체 품질로 한 번 더 그림.
    const motionKey = `${p.rotate[0].toFixed(3)}|${p.rotate[1].toFixed(3)}|${(p.rotate[2] ?? 0).toFixed(3)}|${p.radius.toFixed(2)}|${p.morph.toFixed(4)}|${p.selectedDate?.getTime() ?? 0}`;
    if (motionKey !== lastMotionKeyRef.current) {
      const first = lastMotionKeyRef.current === '';
      lastMotionKeyRef.current = motionKey;
      if (!first) {
        lodRef.current = 1;
        if (lodTimerRef.current) clearTimeout(lodTimerRef.current);
        lodTimerRef.current = setTimeout(() => {
          lodTimerRef.current = null;
          lodRef.current = 0;
          renderNow();
        }, 180);
      }
    }
    m.uniforms.uLod.value = lodRef.current;
    m.uniforms.uCloudsOn.value = p.showClouds ? 1 : 0;
    m.uniforms.uAuroraKp.value = p.auroraKp;
    m.uniforms.uAuroraOn.value = p.showAurora ? 1 : 0;
    m.uniforms.uShadowOn.value = p.showCloudShadow && p.showClouds ? 1 : 0;
    m.uniforms.uGroundGrain.value = p.groundGrain ? 1 : 0;
    m.uniforms.uGroundGrainCell.value = Math.max(1, p.groundGrainCell);

    r.setPixelRatio(1);
    r.setSize(gl.drawingBufferWidth, gl.drawingBufferHeight, false);
    r.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    c.left = -p.width / 2;
    c.right = p.width / 2;
    c.top = p.height / 2;
    c.bottom = -p.height / 2;
    c.near = 0.1;
    c.far = Math.max(100, p.radius * 8);
    c.position.set(0, 0, Math.max(10, p.radius * 4));
    c.updateProjectionMatrix();

    const RAD = Math.PI / 180;
    const r0 = p.rotate[0];
    const r1 = p.rotate[1];
    const r2 = p.rotate[2] ?? 0;

    // d3.geoOrthographic().rotate([r0, r1, r2]) 와 1:1 일치하는 ZXY 오일러 회전
    mesh.position.set(p.cx - p.width / 2, p.height / 2 - p.cy, 0);
    mesh.scale.setScalar(Math.max(1, p.radius));
    mesh.rotation.order = 'ZXY';
    mesh.rotation.set(-r1 * RAD, r0 * RAD, r2 * RAD);

    const camDirOf = (latDeg: number, lonDeg: number) => {
      const dLon = (lonDeg + r0) * RAD;
      const sLat = latDeg * RAD;
      const cLat = -r1 * RAD;
      const sx = Math.cos(sLat) * Math.sin(dLon);
      const sy0 = Math.cos(cLat) * Math.sin(sLat) - Math.sin(cLat) * Math.cos(sLat) * Math.cos(dLon);
      const sz = Math.sin(cLat) * Math.sin(sLat) + Math.cos(cLat) * Math.cos(sLat) * Math.cos(dLon);
      const roll = r2 * RAD;
      const cr = Math.cos(roll);
      const sr = Math.sin(roll);
      return [sx * cr - sy0 * sr, sx * sr + sy0 * cr, sz] as const;
    };
    const [sunCamX, sunCamY, sunCamZ] = camDirOf(p.subsolar.latitude, p.subsolar.longitude);
    const curDate = p.selectedDate ?? new Date();

    m.uniforms.uMorph.value = p.morph;
    (m.uniforms.uSizePx.value as THREE.Vector2).set(p.width, p.height);
    (m.uniforms.uCenterPx.value as THREE.Vector2).set(p.cx, p.cy);
    m.uniforms.uRadiusPx.value = p.radius;
    (m.uniforms.uRotateDeg.value as THREE.Vector3).set(r0, r1, r2);
    (m.uniforms.uSunDir.value as THREE.Vector3).set(sunCamX, sunCamY, sunCamZ).normalize();
    m.uniforms.uOpacity.value = p.opacity;
    m.uniforms.uSunDeclDeg.value = p.subsolar.latitude;
    m.uniforms.uTimeHours.value = (curDate.getTime() / 3600000) % 2400;
    m.uniforms.uCloudMonth.value = cloudMonthOf(curDate);
    m.uniforms.uSunEarth.value = sunEarthOf(p.subsolar.latitude, p.subsolar.longitude);
    const windTex = peekGlobalWindAtlasTexture(curDate.getUTCFullYear());
    if (!windTex) void loadGlobalWindAtlasTexture(curDate.getUTCFullYear()); // 같은 약속을 돌려받으므로 반복 호출 안전
    else if (m.uniforms.uWindTex.value !== windTex) {
      m.uniforms.uWindTex.value = windTex;
      m.uniforms.uWindValid.value = 1;
    } syncGlobalCloudUniforms(m.uniforms, curDate.getTime(), () => renderNow());
    if (p.sublunar) {
      const [mx, my, mz] = camDirOf(p.sublunar.latitude, p.sublunar.longitude);
      (m.uniforms.uMoonDir.value as THREE.Vector3).set(mx, my, mz).normalize();
      (m.uniforms.uMoonEarth.value as THREE.Vector3).copy(sunEarthOf(p.sublunar.latitude, p.sublunar.longitude));
      m.uniforms.uMoonLit.value = p.moonFraction;
      m.uniforms.uMoonValid.value = 1;
    } else {
      m.uniforms.uMoonValid.value = 0;
    }
    mesh.updateMatrixWorld();
    (m.uniforms.uEarthToCam.value as THREE.Matrix3).setFromMatrix4(tmpRotMat4Ref.current.extractRotation(mesh.matrixWorld)); localDetailRef.current?.syncView({ renderer: r as unknown as THREE.WebGLRenderer, centerLat: -r1, centerLon: -r0, radiusPx: p.radius, visible: p.opacity > 0.001, isMoving: lodRef.current > 0, onUpdated: () => renderNow() }); localDetailRef.current?.syncLocalCloud({ ring: p.cloudRing ?? null, center: p.cloudRingCenter ?? null, timeMs: curDate.getTime(), onUpdated: () => renderNow() });
    if (shellRef.current) {
      updateAtmosphereShell(shellRef.current, {
        x: mesh.position.x, y: mesh.position.y, z: -Math.max(10, p.radius * 2), radius: Math.max(1, p.radius),
        sunCam: m.uniforms.uSunDir.value as THREE.Vector3, opacity: p.opacity,
        exposure: m.uniforms.uExposure.value as number, morph: p.morph,
        groundGrain: p.groundGrain ? 1 : 0, groundGrainCell: Math.max(1, p.groundGrainCell),
      });
    }

    const renderScale = blitterRef.current.begin(r as unknown as THREE.WebGLRenderer, gl.drawingBufferWidth, gl.drawingBufferHeight, lodRef.current > 0, p.groundGrain, p.groundGrainCell);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, false);

    // Pass 1: 심우주 배경 (은하수 + 6.5등급 별 + 5대 행성 + 카메라 동적 노출)
    const skyOpacity = p.morph >= 0.9 ? Math.min(1, (p.morph - 0.9) / 0.1) * p.opacity : 0;
    const skyScene = skySceneRef.current;
    const skyCam = skyCameraRef.current;
    const mw = milkyWayRef.current;
    const sf = starFieldRef.current;
    if (skyOpacity > 0.005 && skyScene && skyCam && mw && sf) {
      const f = Math.max(p.width, p.height) * 0.9;
      skyCam.fov = (2 * Math.atan((p.height * 0.5) / Math.max(1, f)) * 180) / Math.PI;
      skyCam.aspect = Math.max(0.1, p.width / Math.max(1, p.height));
      skyCam.updateProjectionMatrix();

      computeEqToCamMatrix(curDate, p.rotate, eqToCamRef.current);
      updateSpacePlanets(sf, curDate);

      // 우주 카메라 동적 노출: 낮 지구 면적 + 시야 내 비차폐 태양에 따라 부드럽게 노출 조절 (급격한 on/off 방지)
      const earthFill = Math.max(0.25, Math.min(1.0, p.radius / (Math.min(p.width, p.height) * 0.42)));
      const earthGlare = smoothstepNum(-0.35, 0.55, sunCamZ) * earthFill;
      let sunInView = 0;
      if (sunCamZ < -0.02) {
        const zFade = smoothstepNum(-0.02, -0.22, sunCamZ);
        const sunSx = p.cx + (sunCamX / -sunCamZ) * f;
        const sunSy = p.cy - (sunCamY / -sunCamZ) * f;
        const edgeX = Math.min(smoothstepNum(-80, 40, sunSx), smoothstepNum(p.width + 80, p.width - 40, sunSx));
        const edgeY = Math.min(smoothstepNum(-80, 40, sunSy), smoothstepNum(p.height + 80, p.height - 40, sunSy));
        const limbClear = smoothstepNum(p.radius * 0.94, p.radius * 1.18, Math.hypot(sunSx - p.cx, sunSy - p.cy));
        sunInView = zFade * edgeX * edgeY * limbClear;
      }
      const totalLight = Math.min(1, earthGlare * 0.45 + sunInView * 0.55);
      const exposure = 1.25 * (1 - totalLight) + 0.68 * totalLight;
      const dpr = Math.max(1, gl.drawingBufferWidth / Math.max(1, p.width)) * renderScale;

      (mw.material.uniforms.uEqToCam.value as THREE.Matrix3).copy(eqToCamRef.current);
      mw.material.uniforms.uExposure.value = exposure;
      mw.material.uniforms.uOpacity.value = skyOpacity;
      (mw.material.uniforms.uSunCamDir.value as THREE.Vector3).set(sunCamX, sunCamY, sunCamZ).normalize();
      mw.material.uniforms.uSunVisible.value = sunInView;

      (sf.material.uniforms.uEqToCam.value as THREE.Matrix3).copy(eqToCamRef.current);
      sf.material.uniforms.uExposure.value = exposure;
      sf.material.uniforms.uOpacity.value = skyOpacity;
      sf.material.uniforms.uPixelRatio.value = dpr;
      (sf.material.uniforms.uSunCamDir.value as THREE.Vector3).set(sunCamX, sunCamY, sunCamZ).normalize();
      sf.material.uniforms.uSunVisible.value = sunInView;

      r.render(skyScene, skyCam);
    }

    // Pass 2: 3D 지구본 (심우주 배경을 깊이 버퍼 초기화 후 정확히 가림)
    r.clearDepth();
    r.render(s, c);
    blitterRef.current.end(r as unknown as THREE.WebGLRenderer);
    gl.endFrameEXP();
  };

  useEffect(() => {
    if (!appActive) {
      if (lodTimerRef.current) { clearTimeout(lodTimerRef.current); lodTimerRef.current = null; }
      return;
    }
    renderNow();
  }, [appActive]);

  useEffect(() => {
    renderNow();
  });

  // 달이 바뀌면(시간 슬라이더 · 날짜 선택) 그 달의 지표 그림으로 바꿈 — 섞지 않고 통째로(요청). 빠르게 넘길 때는 마지막 달만 반영.
  const albedoMonth = (selectedDate ?? new Date()).getUTCMonth();
  useEffect(() => {
    const mat = matRef.current;
    if (!mat || albedoMonthRef.current < 0 || albedoMonthRef.current === albedoMonth) return;
    albedoMonthRef.current = albedoMonth;
    const seq = ++albedoLoadSeq.current;
    void loadEarthAlbedoTexture(new Date(Date.UTC(2004, albedoMonth, 15))).then((tex) => {
      if (!tex || seq !== albedoLoadSeq.current || matRef.current !== mat) { tex?.dispose(); return; }
      const old = mat.uniforms.uAlbedoTex.value as THREE.Texture | null;
      mat.uniforms.uAlbedoTex.value = tex;
      mat.uniforms.uAlbedoValid.value = 1;
      old?.dispose();
      renderNow();
    });
  }, [albedoMonth]);

  useEffect(() => () => {
    if (lodTimerRef.current) clearTimeout(lodTimerRef.current);
    setVolumetricStatus({ globePrewarming: false });
    readyRef.current = false;
    onReadyCbRef.current?.(false); localDetailRef.current?.dispose(rendererRef.current as unknown as THREE.WebGLRenderer | null); localDetailRef.current = null;
    blitterRef.current.dispose();
    milkyWayRef.current?.dispose();
    starFieldRef.current?.dispose();
    matRef.current?.dispose();
    rendererRef.current?.dispose();
    glRef.current = rendererRef.current = sceneRef.current = cameraRef.current = null;
    skySceneRef.current = skyCameraRef.current = milkyWayRef.current = starFieldRef.current = null;
    meshRef.current = matRef.current = null;
  }, []);

  const onContextCreate = async (gl: ExpoWebGLRenderingContext) => {
    perfMark("지구본:컨텍스트 시작");
    instrumentGlCalls(gl, 'globe');
    glRef.current = gl;
    const p = propsRef.current;
    const renderer = new Renderer({ gl });
    // 링크 직후 getProgramInfoLog 동기 블로킹 방지(expo-gl 배치 대기 제거)
    renderer.debug.checkShaderErrors = false;
    perfMark("지구본:렌더러 만든 뒤");
    renderer.autoClear = false;
    renderer.setPixelRatio(1);
    renderer.setSize(gl.drawingBufferWidth, gl.drawingBufferHeight, false);
    renderer.setClearColor(0x000000, 0);
    rendererRef.current = renderer;
    await yieldFrame();
    if (glRef.current !== gl) return;

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(
      -p.width / 2,
      p.width / 2,
      p.height / 2,
      -p.height / 2,
      0.1,
      Math.max(100, p.radius * 8),
    );
    camera.position.set(0, 0, Math.max(10, p.radius * 4));

    const skyScene = new THREE.Scene();
    const fInit = Math.max(p.width, p.height) * 0.9;
    const skyCamera = new THREE.PerspectiveCamera(
      (2 * Math.atan((p.height * 0.5) / Math.max(1, fInit)) * 180) / Math.PI,
      Math.max(0.1, p.width / Math.max(1, p.height)),
      1,
      1000,
    );
    perfMark("지구본:카메라 뒤");
    const mw = createSpaceMilkyWay();
    skyScene.add(mw.mesh);
    milkyWayRef.current = mw;
    await yieldFrame();
    if (glRef.current !== gl) { mw.dispose(); return; }

    const sf = await createSpaceStarFieldAsync(8);
    if (glRef.current !== gl) { sf.dispose(); return; }
    skyScene.add(sf.points);
    perfMark("지구본:은하수·별 뒤");
    skySceneRef.current = skyScene;
    skyCameraRef.current = skyCamera;
    starFieldRef.current = sf;
    await yieldFrame();
    if (glRef.current !== gl) return;

    const mat = new THREE.ShaderMaterial({
      vertexShader: EARTH_VERT,
      fragmentShader: EARTH_FRAG,
      transparent: true,
      depthTest: true,
      depthWrite: true,
      uniforms: {
        uMorph: { value: p.morph },
        uSizePx: { value: new THREE.Vector2(p.width, p.height) },
        uCenterPx: { value: new THREE.Vector2(p.cx, p.cy) },
        uRadiusPx: { value: p.radius },
        uRotateDeg: { value: new THREE.Vector3(p.rotate[0], p.rotate[1], p.rotate[2] ?? 0) },
        uSunDir: { value: new THREE.Vector3(0.4, 0.2, 0.85) },
        uDemTex: { value: null },
        uDemValid: { value: 0 },
        uLandTex: { value: null },
        uLandValid: { value: 0 },
        uNightTex: { value: null },
        uNightValid: { value: 0 },
        uOpacity: { value: p.opacity },
        uSunDeclDeg: { value: p.subsolar.latitude },
        uTimeHours: { value: ((p.selectedDate ?? new Date()).getTime() / 3600000) % 2400 },
        uAtmos: { value: 1 },
        uExposure: { value: 1.4 },
        uAlbedoTex: { value: null },
        uAlbedoValid: { value: 0 },
        uBathyTex: { value: null },
        uBathyValid: { value: 0 },
        uCloudClimTex: { value: null },
        uCloudClimValid: { value: 0 },
        uCloudMonth: { value: cloudMonthOf(p.selectedDate ?? new Date()) },
        uSunEarth: { value: sunEarthOf(p.subsolar.latitude, p.subsolar.longitude) },
        uEarthToCam: { value: new THREE.Matrix3() },
        // 아틀라스는 디스크 캐시에서 읽거나 조각내어 계산(예전: 여기서 JS 를 3.4 s 붙잡았음). 준비되면 update 에서 연결.
        uWindTex: { value: peekGlobalWindAtlasTexture((p.selectedDate ?? new Date()).getUTCFullYear()) },
        uWindValid: { value: peekGlobalWindAtlasTexture((p.selectedDate ?? new Date()).getUTCFullYear()) ? 1 : 0 },
        uCloudsOn: { value: 1 },
        uMoonEarth: { value: new THREE.Vector3(1, 0, 0) },
        uMoonDir: { value: new THREE.Vector3(0, 0, 1) },
        uMoonLit: { value: 0.5 },
        uMoonValid: { value: 0 },
        uAuroraKp: { value: 2 },
        uAuroraOn: { value: 1 },
        uShadowOn: { value: 1 },
        uCloudLess: { value: 0.6 },
        uLod: { value: 0 },
        uElevTex: { value: null },
        uElevValid: { value: 0 },
        uVertExag: { value: GLOBE_VERT_EXAG },
        uGroundGrain: { value: p.groundGrain ? 1 : 0 },
        uGroundGrainCell: { value: Math.max(1, p.groundGrainCell) }, ...createGlobeLocalDetailUniforms(), ...createGlobalCloudUniforms(),
      },
    });

    sceneRef.current = scene;
    cameraRef.current = camera;
    matRef.current = mat; localDetailRef.current = createGlobeLocalDetailController(mat.uniforms);
    await yieldFrame();
    if (matRef.current !== mat) return;

    setVolumetricStatus({ globePrewarming: true });
    try {
      perfMark('지구본:준비 시작');
      const dem = await getBaseDemAsync();
      perfMark('지구본:DEM 준비됨');
      if (matRef.current !== mat) return;
      const lm = await getLandMaskAsync();
      perfMark('지구본:육지 마스크 준비됨');
      if (dem && matRef.current === mat) {
        const geo = await getEarthTerrainGeometryAsync(dem, lm);
        perfMark('지구본:지형 격자 준비됨');
        if (matRef.current !== mat) return;
        const mesh = new THREE.Mesh(geo, mat);
        scene.add(mesh);
        meshRef.current = mesh;
        const shell = createAtmosphereShell();
        scene.add(shell.mesh);
        shellRef.current = shell;

        const tex = new THREE.DataTexture(dem.rgba, dem.w, dem.h, THREE.RGBAFormat);
        tex.colorSpace = THREE.NoColorSpace;
        tex.minFilter = THREE.NearestFilter;
        tex.magFilter = THREE.NearestFilter;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.needsUpdate = true;
        mat.uniforms.uDemTex.value = tex;
        mat.uniforms.uDemValid.value = 1;

        if (lm) {
          const landTex = new THREE.DataTexture(lm.rgba, lm.w, lm.h, THREE.RGBAFormat);
          landTex.colorSpace = THREE.NoColorSpace;
          landTex.minFilter = THREE.LinearFilter;
          landTex.magFilter = THREE.LinearFilter;
          landTex.wrapS = THREE.RepeatWrapping;
          landTex.wrapT = THREE.ClampToEdgeWrapping;
          landTex.needsUpdate = true;
          mat.uniforms.uLandTex.value = landTex;
          mat.uniforms.uLandValid.value = 1;
        }

        // 4개 지구본 셰이더(은하수·별·대기림·지구본 본체)를 한 프레임에 몰지 않고 프레임당 1개씩 분할 링크합니다.
        const globeCompiler = createStaggeredShaderCompiler('EarthGlobeGL');
        globeCompiler.enqueueMany([
          { id: 'mw', label: 'globe:milkyWay', object: mw.mesh, camera: skyCamera, targetScene: skyScene, material: mw.material, priority: 1 },
          { id: 'sf', label: 'globe:starField', object: sf.points, camera: skyCamera, targetScene: skyScene, material: sf.material, priority: 2 },
          { id: 'shell', label: 'globe:atmosphereShell', object: shell.mesh, camera, targetScene: scene, material: shell.mat, priority: 3 },
          { id: 'earth', label: 'globe:earth', object: mesh, camera, targetScene: scene, material: mat, priority: 4 },
        ]);
        const threeRenderer = renderer as unknown as THREE.WebGLRenderer;
        while (globeCompiler.hasPending() && matRef.current === mat) {
          await waitForAppActive();
          if (matRef.current !== mat) break;
          globeCompiler.step(threeRenderer, 1);
          gl.endFrameEXP();
          await new Promise<void>(r => {
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => r());
            else setTimeout(r, 16);
          });
        }
        if (matRef.current !== mat) return;

        readyRef.current = true;
        onReadyCbRef.current?.(true);
        renderNow(true);
      }
    } finally {
      setVolumetricStatus({ globePrewarming: false });
    }
    if (matRef.current !== mat) return;

    resetGlobeAssets();
    albedoMonthRef.current = (p.selectedDate ?? new Date()).getUTCMonth();
    // 6개 고해상도 텍스처를 동시에 몰아 올리지 않고 1장씩 양보하며 순차 적재해 컨텍스트 생성 후 JS·GL 정지를 분산합니다.
    const loadSeq = async <T extends THREE.Texture | null>(
      loader: () => Promise<T>,
      assetKey: GlobeAssetName,
      apply: (tex: THREE.Texture) => void,
    ) => {
      if (matRef.current !== mat) return;
      const tex = await loader();
      if (tex && matRef.current !== mat) {
        setGlobeAsset(assetKey, 'dropped');
        tex.dispose();
        return;
      }
      if (tex && matRef.current === mat) {
        apply(tex);
        renderNow();
      }
      await yieldFrame();
    };

    await loadSeq(() => loadEarthAlbedoTexture(propsRef.current.selectedDate ?? new Date()), 'albedo', (albedo) => {
      mat.uniforms.uAlbedoTex.value = albedo;
      mat.uniforms.uAlbedoValid.value = 1;
    });
    await loadSeq(() => loadEarthCloudClimTexture(), 'cloud', (clim) => {
      mat.uniforms.uCloudClimTex.value = clim;
      mat.uniforms.uCloudClimValid.value = 1;
    });
    await loadSeq(() => loadEarthElevTexture(), 'elev', (elev) => {
      mat.uniforms.uElevTex.value = elev;
      mat.uniforms.uElevValid.value = 1;
    });
    await loadSeq(() => loadEarthBathyTexture(), 'bathy', (bathy) => {
      mat.uniforms.uBathyTex.value = bathy;
      mat.uniforms.uBathyValid.value = 1;
    });
    await loadSeq(() => loadEarthLandSdfTexture(), 'sdf', (sdf) => {
      mat.uniforms.uLandTex.value = sdf;
      mat.uniforms.uLandValid.value = 1;
    });
    if (matRef.current !== mat) return;
    const diskTex = await readEarthNightTexDiskCache();
    if (diskTex) {
      setGlobeAsset('night', matRef.current === mat ? 'ok' : 'dropped');
      if (matRef.current === mat) {
        mat.uniforms.uNightTex.value = diskTex;
        mat.uniforms.uNightValid.value = 1;
        renderNow();
      } else {
        diskTex.dispose();
      }
    } else {
      const cached = getCachedNightLights();
      const nl = (cached && cached.data.length > 0)
        ? cached
        : await loadNightLights().catch((e) => { setGlobeAsset('night', 'fail', String((e as Error)?.message ?? e).slice(0, 160)); return null; });
      if (nl) setGlobeAsset('night', matRef.current === mat ? 'ok' : 'dropped');
      if (nl && matRef.current === mat) {
        const nightTex = await buildNightTextureAsync(nl);
        if (matRef.current === mat) {
          mat.uniforms.uNightTex.value = nightTex;
          mat.uniforms.uNightValid.value = 1;
          renderNow();
        } else {
          nightTex.dispose();
        }
      }
    }
  };

  return (
    <View collapsable={false} pointerEvents="none" style={StyleSheet.absoluteFill}>
      <GLView
        style={StyleSheet.absoluteFill}
        onContextCreate={onContextCreate}
      />
    </View>
  );
};
