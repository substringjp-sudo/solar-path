/**
 * webDemLoader.ts — 웹 전용 DEM(Terrarium PNG) 고속 로더 · 2D 캔버스 스티처.
 *
 * expo-three / expo-asset-utils 의 `Asset.fromURI().downloadAsync()` 경로는
 * 웹에서 `crossOrigin` 없이 `<img>` 로 먼저 요청해 브라우저 HTTP 캐시를 비-CORS 응답으로
 * 오염시키고, 직후 `THREE.ImageLoader(crossOrigin='anonymous')` 가 CORS 오류로 실패하는
 * 문제를 일으킵니다. 또한 WebGLRenderTarget 합성 + `readRenderTargetPixels` 동기 GPU 스톨이
 * 첫 카메라 반응을 느리게 만듭니다.
 *
 * 이 모듈은 `fetch(..., { mode: 'cors' })` + 재시도 + `createImageBitmap({ colorSpaceConversion: 'none' })`
 * + 2D Canvas 스티칭으로 CORS 오염과 GPU readback 스톨을 동시에 제거합니다.
 */
import { isBrowserRuntime } from '../browserRuntime';
import * as THREE from 'three';
import { fetchCustomDemTileBytes, parseZxyFromTileUrl } from '../geo/geoTileRouter';
import { RIVER_CACHE_TAG } from './riverTrial';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';

const TILE_SIZE_PX = 256;
const WEB_DEM_TILE_TIMEOUT_MS = 5_000;
const WEB_CUSTOM_DEM_TIMEOUT_MS = 4_500;
const WEB_DEM_MAX_ATTEMPTS = 2;

async function decodeBlobToBitmap(blob: Blob): Promise<ImageBitmap | HTMLImageElement | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, { colorSpaceConversion: 'none' });
    } catch {
      try {
        return await createImageBitmap(blob);
      } catch {
        // HTMLImageElement 폴백으로 진행
      }
    }
  }
  if (typeof Image === 'undefined' || typeof URL === 'undefined') return null;
  const objUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = objUrl;
    });
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

async function fetchDemTileBitmap(
  url: string,
  signal?: AbortSignal,
  tryCustomDem = false,
): Promise<ImageBitmap | HTMLImageElement | null> {
  const zxy = parseZxyFromTileUrl(url);
  const cacheKey = zxy ? `dem_png_v1_${RIVER_CACHE_TAG}${zxy.z}_${zxy.x}_${zxy.y}` : null;
  if (cacheKey && !signal?.aborted) {
    const cachedBytes = await readAuxBinaryCache(cacheKey);
    if (cachedBytes && cachedBytes.byteLength > 0 && !signal?.aborted) {
      const copy = new Uint8Array(cachedBytes.byteLength);
      copy.set(cachedBytes);
      const bmp = await decodeBlobToBitmap(new Blob([copy.buffer], { type: 'image/png' }));
      if (bmp) return bmp;
    }
  }
  if (tryCustomDem && zxy && !signal?.aborted) {
    const customCtl = new AbortController();
    const customTimer = setTimeout(() => customCtl.abort(), WEB_CUSTOM_DEM_TIMEOUT_MS);
    const onParentAbort = () => customCtl.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });
    let customBytes: Uint8Array | null = null;
    try {
      customBytes = await fetchCustomDemTileBytes(zxy.z, zxy.x, zxy.y, customCtl.signal);
    } catch {
      customBytes = null;
    } finally {
      clearTimeout(customTimer);
      signal?.removeEventListener('abort', onParentAbort);
    }
    if (customBytes && !signal?.aborted) {
      if (cacheKey) writeAuxBinaryCache(cacheKey, customBytes);
      const copy = new Uint8Array(customBytes.byteLength);
      copy.set(customBytes);
      const bmp = await decodeBlobToBitmap(new Blob([copy.buffer], { type: 'image/png' }));
      if (bmp) return bmp;
    }
  }
  for (let attempt = 0; attempt < WEB_DEM_MAX_ATTEMPTS; attempt++) {
    if (signal?.aborted) return null;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), WEB_DEM_TILE_TIMEOUT_MS);
    const onAbort = () => ctl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetch(url, { mode: 'cors', credentials: 'omit', signal: ctl.signal });
      if (!res.ok) {
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          return null;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const arrBuf = await res.arrayBuffer();
      if (signal?.aborted) return null;
      const bytes = new Uint8Array(arrBuf);
      if (cacheKey && bytes.byteLength > 0) writeAuxBinaryCache(cacheKey, bytes);
      const bmp = await decodeBlobToBitmap(new Blob([bytes], { type: 'image/png' }));
      if (bmp) return bmp;
    } catch {
      if (signal?.aborted) return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    if (attempt + 1 < WEB_DEM_MAX_ATTEMPTS && !signal?.aborted) {
      await new Promise<void>((r) => setTimeout(r, 350 * (attempt + 1)));
    }
  }
  return null;
}

export async function decodeWebImageRgba(
  url: string,
  signal?: AbortSignal,
): Promise<{ width: number; height: number; data: Uint8Array } | null> {
  if (!isBrowserRuntime()) return null;
  const bmp = await fetchDemTileBitmap(url, signal);
  if (!bmp || signal?.aborted) {
    if (bmp && 'close' in bmp && typeof bmp.close === 'function') bmp.close();
    return null;
  }
  try {
    const width = 'width' in bmp ? bmp.width : 0;
    const height = 'height' in bmp ? bmp.height : 0;
    if (width <= 0 || height <= 0) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(bmp, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height);
    return {
      width,
      height,
      data: new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength),
    };
  } catch {
    return null;
  } finally {
    if ('close' in bmp && typeof bmp.close === 'function') {
      try { bmp.close(); } catch { /* noop */ }
    }
  }
}

export async function loadWebDemStitched(
  urls: (string | null)[],
  block: number,
  zoom: number,
  computeSeaMask: (rgba: Uint8Array, size: number) => Uint8Array | null,
  signal?: AbortSignal,
): Promise<{ rgba: Uint8Array; got: number; seaMask: Uint8Array | null } | null> {
  if (!isBrowserRuntime() || signal?.aborted) return null;
  const bitmaps = await Promise.all(
    urls.map((url) => (url ? fetchDemTileBitmap(url, signal, true) : Promise.resolve(null))),
  );
  const cleanup = () => {
    for (const bmp of bitmaps) {
      if (bmp && 'close' in bmp && typeof bmp.close === 'function') {
        try { bmp.close(); } catch { /* noop */ }
      }
    }
  };
  if (signal?.aborted) {
    cleanup();
    return null;
  }

  let got = 0;
  for (let i = 0; i < bitmaps.length; i++) {
    if (bitmaps[i]) got++;
  }
  if (got === 0) {
    cleanup();
    return null;
  }

  try {
    const size = TILE_SIZE_PX * block;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, size, size);
    for (let i = 0; i < bitmaps.length; i++) {
      const bmp = bitmaps[i];
      if (!bmp) continue;
      const dx = i % block;
      const dy = Math.floor(i / block);
      ctx.drawImage(bmp, dx * TILE_SIZE_PX, dy * TILE_SIZE_PX, TILE_SIZE_PX, TILE_SIZE_PX);
    }
    const imgData = ctx.getImageData(0, 0, size, size);
    const rgba = new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength);
    const seaMask = zoom <= 10 ? computeSeaMask(rgba, size) : null;
    return { rgba, got, seaMask };
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

export function isWebBrowserEnv(): boolean {
  return isBrowserRuntime();
}

export function createTerrariumDataTexture(rgba: Uint8Array, size: number): THREE.DataTexture {
  const dataTex = new THREE.DataTexture(rgba, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  dataTex.colorSpace = THREE.NoColorSpace;
  dataTex.minFilter = THREE.NearestFilter;
  dataTex.magFilter = THREE.NearestFilter;
  dataTex.generateMipmaps = false;
  dataTex.wrapS = THREE.ClampToEdgeWrapping;
  dataTex.wrapT = THREE.ClampToEdgeWrapping;
  dataTex.flipY = false;
  dataTex.needsUpdate = true;
  return dataTex;
}
