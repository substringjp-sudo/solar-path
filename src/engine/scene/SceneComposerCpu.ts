/**
 * SceneComposerCpu.ts — CPU/네이티브 2D 후처리 · 장노출 누적 해소 캔버스(JS 참조 구현 + C++ 우선 진입점).
 * SceneComposer.ts 의 뒷부분을 그대로 옮긴 것(2026-12-09 분해). SceneComposer.ts 가 다시 내보내므로 import 경로는 그대로입니다.
 */
import { isNativeBakeGenStale, nativeCanvasResolveAccum, nativeCanvasSkyPost } from '../../../modules/native-bake';

// ── CPU/네이티브 2D 후처리 · 장노출 누적 해소 캔버스 (SceneComposerShaders.ts 동치) ──

function clampF32(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function ditherNoiseJs(px: number, py: number): number {
  const d = px * 0.06711056 + py * 0.00583715;
  const f1 = d - Math.floor(d);
  const p = 52.9829189 * f1;
  return p - Math.floor(p);
}

function linearToSrgbJs(c: number): number {
  const x = clampNum(c, 0, 1);
  return x < 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

function asinhJs(x: number): number {
  return Math.log(x + Math.sqrt(x * x + 1));
}

function acesFilmJs(x: number): number {
  const num = x * (2.51 * x + 0.03);
  const den = x * (2.43 * x + 0.59) + 0.14;
  return clampNum(num / den, 0, 1);
}

function sampleBilinearRgbaF32Js(
  img: Float32Array, w: number, h: number, uvX: number, uvY: number,
  out: [number, number, number],
): void {
  const cx = Math.fround(Math.fround(uvX * w) - 0.5);
  const cy = Math.fround(Math.fround(uvY * h) - 0.5);
  const fx0 = Math.floor(cx);
  const fy0 = Math.floor(cy);
  const tx = Math.fround(cx - fx0);
  const ty = Math.fround(cy - fy0);
  const x0 = fx0 < 0 ? 0 : fx0 >= w ? w - 1 : fx0;
  const x1 = fx0 + 1 < 0 ? 0 : fx0 + 1 >= w ? w - 1 : fx0 + 1;
  const y0 = fy0 < 0 ? 0 : fy0 >= h ? h - 1 : fy0;
  const y1 = fy0 + 1 < 0 ? 0 : fy0 + 1 >= h ? h - 1 : fy0 + 1;
  const o00 = (y0 * w + x0) * 4;
  const o10 = (y0 * w + x1) * 4;
  const o01 = (y1 * w + x0) * 4;
  const o11 = (y1 * w + x1) * 4;
  const itx = Math.fround(1 - tx);
  const ity = Math.fround(1 - ty);
  for (let c = 0; c < 3; c++) {
    const top = Math.fround(Math.fround(img[o00 + c] * itx) + Math.fround(img[o10 + c] * tx));
    const bot = Math.fround(Math.fround(img[o01 + c] * itx) + Math.fround(img[o11 + c] * tx));
    out[c] = Math.fround(Math.fround(top * ity) + Math.fround(bot * ty));
  }
}

export interface SkyPostCanvasParams {
  w: number;
  h: number;
  bloomW: number;
  bloomH: number;
  encodeSrgb: boolean;
  bloomStrength: number;
  threshold: number;
  knee: number;
  rayStrength: number;
  dither: number;
  sceneIn: Float32Array;
  rayIn?: Float32Array | null;
  gen?: number;
  cancelled?: () => boolean;
}

/** JS 참조 구현 — SceneComposerShaders 2D 후처리(BRIGHT → 5탭 가우시안 H+V → BLOOM+RAY → sRGB+DITHER). C++ canvasSkyPostProcess 와 바이트 동일. */
export function composeSkyPostCanvasJs(params: SkyPostCanvasParams): Float32Array {
  const { w, h, bloomW, bloomH, encodeSrgb, sceneIn, rayIn } = params;
  const out = new Float32Array(w * h * 4);
  const bloomStrength = Math.fround(params.bloomStrength);
  const threshold = Math.fround(params.threshold);
  const knee = Math.fround(params.knee);
  const rayStrength = Math.fround(params.rayStrength);
  const ditherD = params.dither;
  const bloomOn = params.bloomStrength > 0.001 && bloomW > 0 && bloomH > 0;
  const rayOn = !!rayIn && rayIn.length >= w * h && params.rayStrength > 0;

  let bloomA: Float32Array | null = null;
  const tmp0: [number, number, number] = [0, 0, 0];
  const tmp1p: [number, number, number] = [0, 0, 0];
  const tmp1m: [number, number, number] = [0, 0, 0];
  const tmp2p: [number, number, number] = [0, 0, 0];
  const tmp2m: [number, number, number] = [0, 0, 0];

  if (bloomOn) {
    bloomA = new Float32Array(bloomW * bloomH * 4);
    const bloomB = new Float32Array(bloomW * bloomH * 4);
    const twoKnee = Math.fround(2 * knee);
    const fourKneeEps = Math.fround(Math.fround(4 * knee) + Math.fround(1e-5));
    const eps1e5 = Math.fround(1e-5);

    for (let y = 0; y < bloomH; y++) {
      const uvY = Math.fround(Math.fround(y + 0.5) / bloomH);
      for (let x = 0; x < bloomW; x++) {
        const uvX = Math.fround(Math.fround(x + 0.5) / bloomW);
        sampleBilinearRgbaF32Js(sceneIn, w, h, uvX, uvY, tmp0);
        const r = tmp0[0], g = tmp0[1], b = tmp0[2];
        let l = r > g ? r : g;
        if (b > l) l = b;
        let soft = clampF32(Math.fround(Math.fround(l - threshold) + knee), 0, twoKnee);
        soft = Math.fround(Math.fround(soft * soft) / fourKneeEps);
        const diff = Math.fround(l - threshold);
        const num = soft > diff ? soft : diff;
        const den = l > eps1e5 ? l : eps1e5;
        const contrib = Math.fround(num / den);
        const o = (y * bloomW + x) * 4;
        bloomA[o] = Math.fround(r * contrib);
        bloomA[o + 1] = Math.fround(g * contrib);
        bloomA[o + 2] = Math.fround(b * contrib);
        bloomA[o + 3] = 1;
      }
    }

    const kW0 = Math.fround(0.2270270270);
    const kW1 = Math.fround(0.3162162162);
    const kW2 = Math.fround(0.0702702703);
    const kOff1 = Math.fround(1.3846153846);
    const kOff2 = Math.fround(3.2307692308);
    const stepX = Math.fround(1 / bloomW);
    const off1X = Math.fround(stepX * kOff1);
    const off2X = Math.fround(stepX * kOff2);

    for (let y = 0; y < bloomH; y++) {
      const uvY = Math.fround(Math.fround(y + 0.5) / bloomH);
      for (let x = 0; x < bloomW; x++) {
        const uvX = Math.fround(Math.fround(x + 0.5) / bloomW);
        sampleBilinearRgbaF32Js(bloomA, bloomW, bloomH, uvX, uvY, tmp0);
        sampleBilinearRgbaF32Js(bloomA, bloomW, bloomH, Math.fround(uvX + off1X), uvY, tmp1p);
        sampleBilinearRgbaF32Js(bloomA, bloomW, bloomH, Math.fround(uvX - off1X), uvY, tmp1m);
        sampleBilinearRgbaF32Js(bloomA, bloomW, bloomH, Math.fround(uvX + off2X), uvY, tmp2p);
        sampleBilinearRgbaF32Js(bloomA, bloomW, bloomH, Math.fround(uvX - off2X), uvY, tmp2m);
        const o = (y * bloomW + x) * 4;
        for (let c = 0; c < 3; c++) {
          let acc = Math.fround(tmp0[c] * kW0);
          acc = Math.fround(acc + Math.fround(tmp1p[c] * kW1));
          acc = Math.fround(acc + Math.fround(tmp1m[c] * kW1));
          acc = Math.fround(acc + Math.fround(tmp2p[c] * kW2));
          acc = Math.fround(acc + Math.fround(tmp2m[c] * kW2));
          bloomB[o + c] = acc;
        }
        bloomB[o + 3] = 1;
      }
    }

    const stepY = Math.fround(1 / bloomH);
    const off1Y = Math.fround(stepY * kOff1);
    const off2Y = Math.fround(stepY * kOff2);
    for (let y = 0; y < bloomH; y++) {
      const uvY = Math.fround(Math.fround(y + 0.5) / bloomH);
      for (let x = 0; x < bloomW; x++) {
        const uvX = Math.fround(Math.fround(x + 0.5) / bloomW);
        sampleBilinearRgbaF32Js(bloomB, bloomW, bloomH, uvX, uvY, tmp0);
        sampleBilinearRgbaF32Js(bloomB, bloomW, bloomH, uvX, Math.fround(uvY + off1Y), tmp1p);
        sampleBilinearRgbaF32Js(bloomB, bloomW, bloomH, uvX, Math.fround(uvY - off1Y), tmp1m);
        sampleBilinearRgbaF32Js(bloomB, bloomW, bloomH, uvX, Math.fround(uvY + off2Y), tmp2p);
        sampleBilinearRgbaF32Js(bloomB, bloomW, bloomH, uvX, Math.fround(uvY - off2Y), tmp2m);
        const o = (y * bloomW + x) * 4;
        for (let c = 0; c < 3; c++) {
          let acc = Math.fround(tmp0[c] * kW0);
          acc = Math.fround(acc + Math.fround(tmp1p[c] * kW1));
          acc = Math.fround(acc + Math.fround(tmp1m[c] * kW1));
          acc = Math.fround(acc + Math.fround(tmp2p[c] * kW2));
          acc = Math.fround(acc + Math.fround(tmp2m[c] * kW2));
          bloomA[o + c] = acc;
        }
        bloomA[o + 3] = 1;
      }
    }
  }

  for (let y = 0; y < h; y++) {
    const uvY = Math.fround(Math.fround(y + 0.5) / h);
    const py = y + 0.5;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      let r = sceneIn[o], g = sceneIn[o + 1], b = sceneIn[o + 2];
      if (bloomA) {
        const uvX = Math.fround(Math.fround(x + 0.5) / w);
        sampleBilinearRgbaF32Js(bloomA, bloomW, bloomH, uvX, uvY, tmp0);
        r = Math.fround(r + Math.fround(tmp0[0] * bloomStrength));
        g = Math.fround(g + Math.fround(tmp0[1] * bloomStrength));
        b = Math.fround(b + Math.fround(tmp0[2] * bloomStrength));
      }
      const shade = rayOn ? rayIn![y * w + x] : 0;
      const mul = Math.fround(1 - Math.fround(shade * rayStrength));
      let rd: number = Math.fround(r * mul);
      let gd: number = Math.fround(g * mul);
      let bd: number = Math.fround(b * mul);
      if (encodeSrgb) {
        rd = linearToSrgbJs(rd);
        gd = linearToSrgbJs(gd);
        bd = linearToSrgbJs(bd);
      }
      if (ditherD > 0) {
        const dOff = (ditherNoiseJs(x + 0.5, py) - 0.5) * (ditherD / 255);
        rd += dOff; gd += dOff; bd += dOff;
      }
      out[o] = rd;
      out[o + 1] = gd;
      out[o + 2] = bd;
      out[o + 3] = 1;
    }
  }
  return out;
}

/** C++ 네이티브 우선 2D 후처리 합성(취소 시 null, 미지원/실패 시 JS 폴백, 결과 바이트 동일). */
export async function composeSkyPostCanvasAsync(params: SkyPostCanvasParams): Promise<Float32Array | null> {
  if (params.cancelled?.() || isNativeBakeGenStale('canvas', params.gen)) return null;
  const nativeOut = await nativeCanvasSkyPost(params);
  if (params.cancelled?.() || isNativeBakeGenStale('canvas', params.gen)) return null;
  return nativeOut ?? composeSkyPostCanvasJs(params);
}

export interface ResolveAccumCanvasParams {
  w: number;
  h: number;
  encodeAccum: boolean;
  useFixedGround: boolean;
  gain: number;
  asinhK: number;
  shadowLift: number;
  dither: number;
  accumIn: Float32Array;
  baseIn?: Float32Array | null;
  gen?: number;
  cancelled?: () => boolean;
}

/** JS 참조 구현 — SceneComposerShaders ACCUM_RESOLVE_FRAG 동치(Asinh/ACES + 고정 지형 + Jimenez 디더). C++ canvasResolveAccumF32 와 바이트 동일. */
export function resolveAccumCanvasJs(params: ResolveAccumCanvasParams): Float32Array {
  const { w, h, encodeAccum, useFixedGround, gain, asinhK, shadowLift, dither, accumIn, baseIn } = params;
  const out = new Float32Array(w * h * 4);
  const asinhS = asinhK > 0 ? asinhJs(asinhK) : 1;
  const invGamma = 1 / 2.2;
  const baseGain = Math.max(1, gain * 0.55);
  const baseLift = shadowLift * 0.5;
  const fixGnd = useFixedGround && !!baseIn;

  const tonemap = (c: number): number =>
    asinhK > 0
      ? Math.pow(clampNum(asinhJs(asinhK * c) / asinhS, 0, 1), invGamma)
      : Math.pow(acesFilmJs(c), invGamma);

  for (let y = 0; y < h; y++) {
    const py = y + 0.5;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      let r: number, g: number, b: number;
      if (fixGnd && baseIn![o + 3] > 0.5) {
        const bR = Math.pow(baseIn![o] > 0 ? baseIn![o] : 0, 2.2);
        const bG = Math.pow(baseIn![o + 1] > 0 ? baseIn![o + 1] : 0, 2.2);
        const bB = Math.pow(baseIn![o + 2] > 0 ? baseIn![o + 2] : 0, 2.2);
        r = tonemap(bR * baseGain + baseLift * (1 - Math.exp(-bR * 4)));
        g = tonemap(bG * baseGain + baseLift * (1 - Math.exp(-bG * 4)));
        b = tonemap(bB * baseGain + baseLift * (1 - Math.exp(-bB * 4)));
      } else {
        const lR0 = (encodeAccum ? accumIn[o] : Math.pow(accumIn[o] > 0 ? accumIn[o] : 0, 2.2)) * gain;
        const lG0 = (encodeAccum ? accumIn[o + 1] : Math.pow(accumIn[o + 1] > 0 ? accumIn[o + 1] : 0, 2.2)) * gain;
        const lB0 = (encodeAccum ? accumIn[o + 2] : Math.pow(accumIn[o + 2] > 0 ? accumIn[o + 2] : 0, 2.2)) * gain;
        r = tonemap(lR0 + shadowLift * (1 - Math.exp(-lR0 * 4)));
        g = tonemap(lG0 + shadowLift * (1 - Math.exp(-lG0 * 4)));
        b = tonemap(lB0 + shadowLift * (1 - Math.exp(-lB0 * 4)));
      }
      const dOff = (ditherNoiseJs(x + 0.5, py) - 0.5) * (dither / 255);
      out[o] = r + dOff;
      out[o + 1] = g + dOff;
      out[o + 2] = b + dOff;
      out[o + 3] = 1;
    }
  }
  return out;
}

/** C++ 네이티브 우선 장노출 누적 해소(취소 시 null, 미지원/실패 시 JS 폴백, 결과 바이트 동일). */
export async function resolveAccumCanvasAsync(params: ResolveAccumCanvasParams): Promise<Float32Array | null> {
  if (params.cancelled?.() || isNativeBakeGenStale('canvas', params.gen)) return null;
  const nativeOut = await nativeCanvasResolveAccum(params);
  if (params.cancelled?.() || isNativeBakeGenStale('canvas', params.gen)) return null;
  return nativeOut ?? resolveAccumCanvasJs(params);
}
