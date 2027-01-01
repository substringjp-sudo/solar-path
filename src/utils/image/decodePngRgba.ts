/**
 * decodePngRgba.ts — PNG → RGBA. 네이티브(Android) → 브라우저(`createImageBitmap`, 별도 스레드) → 순수 JS 순으로 풉니다.
 * 네이티브 디코더는 Android 에만 있어, 대체 경로가 없으면 웹 · iOS 에서 고도가 비어 땅이 평평해집니다(2027-01-01 발견).
 */
import { unzlibSync } from 'fflate';
import { nativeDecodePngRgbaAsync } from '../../../modules/native-bake';

type Rgba = { w: number; h: number; rgba: Uint8Array };

/** 8비트 비인터레이스 PNG 를 JS 로 풉니다. */
export function decodePngRgbaJs(bytes: Uint8Array): Rgba {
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

async function decodeInBrowser(bytes: Uint8Array): Promise<Rgba | null> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return null;
  try {
    const bmp = await createImageBitmap(new Blob([bytes as unknown as BlobPart], { type: 'image/png' }), { colorSpaceConversion: 'none' });
    const w = bmp.width, h = bmp.height;
    const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const d = ctx.getImageData(0, 0, w, h).data;
    return { w, h, rgba: new Uint8Array(d.buffer, d.byteOffset, d.byteLength) };
  } catch {
    return null;
  }
}

export async function decodePngRgbaAsync(bytes: Uint8Array): Promise<Rgba | null> {
  const out = (await nativeDecodePngRgbaAsync(bytes)) ?? (await decodeInBrowser(bytes));
  if (out) return out;
  try { return decodePngRgbaJs(bytes); } catch { return null; }
}
