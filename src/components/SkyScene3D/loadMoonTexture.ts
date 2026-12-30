/**
 * NASA LRO 달 앞면 바이너리(assets/moon/moon_v1.bin: MOON1, 256×256 2채널 LROC 밝기 + LOLA 고도, gzip) 비동기 로더.
 * PNG 디코딩과 expo-three 없이 lights_v1.bin 과 동일한 바이너리 파이프라인으로 iOS·Android·웹에서 디코딩하며,
 * 실패 시 null 을 돌려 절차적 달 셰이더로 자연 폴백합니다.
 */
import { Platform } from 'react-native';
import * as THREE from 'three';
import { gunzipSync } from 'fflate';
import { fromBase64 } from '../../utils/buildings/nightLightsAsset';
import { nativeGunzipAsync } from '../../../modules/native-bake';

const MOON_ASSET = require('../../../assets/moon/moon_v1.bin');
const LOAD_TIMEOUT_MS = 12000;
const MOON_HEADER_BYTES = 12;

export interface MoonSurfaceData {
  texture: THREE.DataTexture;
  lonSpanRad: number;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`moon binary timeout (${ms}ms)`)), ms);
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

/**
 * MOON1 비압축 바이너리(12B 헤더 + 밝기 평면 + 고도 평면)를 RGBA8 픽셀 버퍼로 복원합니다.
 * 헤더: 'MOON'(4B) + version(u8=1) + flags(u8, bit0=가로 델타) + width(u16LE) + height(u16LE) + lonSpanDeg100(u16LE)
 */
export function decodeMoonBin(raw: Uint8Array): {
  w: number;
  h: number;
  lonSpanRad: number;
  rgba: Uint8Array;
} | null {
  if (raw.byteLength < MOON_HEADER_BYTES) return null;
  if (raw[0] !== 0x4d || raw[1] !== 0x4f || raw[2] !== 0x4f || raw[3] !== 0x4e) return null;
  const ver = raw[4];
  if (ver !== 1) return null;
  const flags = raw[5];
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const w = dv.getUint16(6, true);
  const h = dv.getUint16(8, true);
  const lonSpanDeg100 = dv.getUint16(10, true);
  const planeLen = w * h;
  if (!w || !h || raw.byteLength < MOON_HEADER_BYTES + planeLen * 2) return null;

  const isDelta = (flags & 1) !== 0;
  const rgba = new Uint8Array(planeLen * 4);
  const lOff = MOON_HEADER_BYTES;
  const hOff = MOON_HEADER_BYTES + planeLen;

  for (let y = 0; y < h; y++) {
    let accL = 0;
    let accH = 0;
    const rowIdx = y * w;
    for (let x = 0; x < w; x++) {
      const i = rowIdx + x;
      const lum = isDelta ? (accL = (accL + raw[lOff + i]) & 0xff) : raw[lOff + i];
      const hgt = isDelta ? (accH = (accH + raw[hOff + i]) & 0xff) : raw[hOff + i];
      const dst = i * 4;
      // LROC 평균 광물 색조(미세한 난백색: R×1.014, G×1.000, B×0.960) 복원
      rgba[dst] = lum < 252 ? Math.round(lum * 1.014) : 255;
      rgba[dst + 1] = lum;
      rgba[dst + 2] = Math.round(lum * 0.96);
      rgba[dst + 3] = hgt;
    }
  }

  const lonSpanDeg = lonSpanDeg100 > 0 ? lonSpanDeg100 / 100 : 360;
  return { w, h, lonSpanRad: (lonSpanDeg * Math.PI) / 180, rgba };
}

function configureMoonTexture(tex: THREE.DataTexture, isFullSphere: boolean): THREE.DataTexture {
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = isFullSphere ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export async function loadMoonSurfaceTexture(): Promise<MoonSurfaceData | null> {
  try {
    const { Asset } = require('expo-asset') as {
      Asset: { fromModule: (m: number) => { downloadAsync: () => Promise<unknown>; localUri: string | null; uri: string } };
    };
    const a = Asset.fromModule(MOON_ASSET as number);
    await withTimeout(a.downloadAsync(), LOAD_TIMEOUT_MS);
    const uri = a.localUri ?? a.uri;

    const platformOs: string = Platform?.OS ?? 'node';
    const isNative = platformOs !== 'web' && platformOs !== 'node';
    let bytes: Uint8Array;
    if (platformOs === 'web') {
      const resp = await withTimeout(fetch(uri), LOAD_TIMEOUT_MS);
      bytes = new Uint8Array(await resp.arrayBuffer());
    } else {
      const { File: ExpoFile } = require('expo-file-system') as typeof import('expo-file-system');
      const af = new ExpoFile(uri);
      if (af.exists) {
        bytes = await withTimeout(af.bytes(), LOAD_TIMEOUT_MS);
      } else {
        const FileSystem = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
        const b64 = await withTimeout(
          FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 }),
          LOAD_TIMEOUT_MS,
        );
        bytes = fromBase64(b64);
      }
    }

    const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    let raw = bytes;
    if (isGzip) {
      raw = (isNative ? await nativeGunzipAsync(bytes) : null) ?? gunzipSync(bytes);
    }

    const decoded = decodeMoonBin(raw);
    if (!decoded) return null;
    const isFullSphere = decoded.lonSpanRad > Math.PI * 1.99;
    const texture = configureMoonTexture(
      new THREE.DataTexture(decoded.rgba, decoded.w, decoded.h, THREE.RGBAFormat),
      isFullSphere,
    );
    return { texture, lonSpanRad: decoded.lonSpanRad };
  } catch {
    return null;
  }
}

export function attachMoonSurfaceTexture(
  moon: import('../../engine').MoonHandle,
  moonRef: { current: import('../../engine').MoonHandle | null },
  setTex: (h: import('../../engine').MoonHandle, tex: THREE.Texture | null, lonSpanRad?: number) => void,
): void {
  void loadMoonSurfaceTexture().then(data => {
    if (!data) return;
    if (moonRef.current === moon) setTex(moon, data.texture, data.lonSpanRad);
    else data.texture.dispose();
  });
}
