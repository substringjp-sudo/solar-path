/**
 * NASA LRO 달 표면 텍스처(assets/moon/moon_lro_1024.png: RGB=LROC 알베도, A=LOLA 고도) 비동기 로더.
 * EarthGlobeGLAssets 와 같은 2단 경로(expo-three 네이티브 → Asset+FileSystem+PNG 디코딩 DataTexture 폴백)로
 * iOS · Android · 웹 하네스 모두에서 안전하게 읽으며, 실패 시 null 을 돌려 절차적 달 셰이더로 자연 폴백합니다.
 */
import { loadTextureAsync } from 'expo-three';
import * as THREE from 'three';
import { unzlibSync } from 'fflate';
import { fromBase64 } from '../../utils/buildings/nightLightsAsset';
import { nativeDecodePngRgbaAsync } from '../../../modules/native-bake';

const MOON_ASSET = require('../../../assets/moon/moon_lro_1024.png');
const LOAD_TIMEOUT_MS = 12000;

function configureMoonTexture(tex: THREE.Texture): THREE.Texture {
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

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`moon texture timeout (${ms}ms)`)), ms);
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

function decodePngRgbaJs(bytes: Uint8Array): { w: number; h: number; rgba: Uint8Array } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 8, w = 0, h = 0, ct = 6;
  const idat: Uint8Array[] = [];
  while (p < bytes.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
    const body = bytes.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = dv.getUint32(p + 8); h = dv.getUint32(p + 12); ct = body[9]; }
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : ct === 4 ? 2 : 1;
  const z = new Uint8Array(idat.reduce((a, b) => a + b.length, 0));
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
        const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      const dst = (y * w + x) * 4;
      if (bpp === 4) {
        rgba[dst] = cur[x * 4]; rgba[dst + 1] = cur[x * 4 + 1];
        rgba[dst + 2] = cur[x * 4 + 2]; rgba[dst + 3] = cur[x * 4 + 3];
      } else {
        const g = bpp === 3 ? x * 3 : x * bpp;
        rgba[dst] = cur[g]; rgba[dst + 1] = bpp === 3 ? cur[g + 1] : cur[g];
        rgba[dst + 2] = bpp === 3 ? cur[g + 2] : cur[g]; rgba[dst + 3] = 255;
      }
    }
    const tmp = prev; prev = cur; cur = tmp;
  }
  return { w, h, rgba };
}

export async function loadMoonSurfaceTexture(): Promise<THREE.Texture | null> {
  try {
    const tex = (await withTimeout(
      loadTextureAsync({ asset: MOON_ASSET as never }) as Promise<THREE.Texture>,
      LOAD_TIMEOUT_MS,
    )) as THREE.Texture;
    return configureMoonTexture(tex);
  } catch {
    // 네이티브 경로 실패 시 JS PNG 폴백
  }
  try {
    const { Asset } = require('expo-asset') as {
      Asset: { fromModule: (m: number) => { downloadAsync: () => Promise<unknown>; localUri: string | null; uri: string } };
    };
    const FileSystem = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
    const a = Asset.fromModule(MOON_ASSET as number);
    await withTimeout(a.downloadAsync(), LOAD_TIMEOUT_MS);
    const uri = a.localUri ?? a.uri;
    const b64 = await withTimeout(
      FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 }),
      LOAD_TIMEOUT_MS,
    );
    const pngBytes = fromBase64(b64);
    const decoded = (await nativeDecodePngRgbaAsync(pngBytes)) ?? decodePngRgbaJs(pngBytes);
    return configureMoonTexture(new THREE.DataTexture(decoded.rgba, decoded.w, decoded.h, THREE.RGBAFormat));
  } catch {
    return null;
  }
}

export function attachMoonSurfaceTexture(
  moon: import('../../engine').MoonHandle,
  moonRef: { current: import('../../engine').MoonHandle | null },
  setTex: (h: import('../../engine').MoonHandle, tex: THREE.Texture | null) => void,
): void {
  void loadMoonSurfaceTexture().then(tex => {
    if (!tex) return;
    if (moonRef.current === moon) setTex(moon, tex);
    else tex.dispose();
  });
}
