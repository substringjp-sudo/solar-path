/**
 * macroInput.ts — 예보 고리 → 거시 운량 격자(저 · 중 · 상층 운량 지도). WebGL2(volumetricSceneWeather) · WebGPU(WebGpuCloudWeather) 가 함께 씀.
 */
import type { DataTexture } from 'three';
import { buildMacroCoverOnly, samplesFromRing, type MacroSample } from '../../utils/weather/macroField';
import { nativeBarnesMacroAsync, nativeBarnesMacroSync } from '../../../modules/native-bake';
import { makeMacroTexture, makeMacroTextureFromBytes } from './macroShader';
import type { MacroBand } from './volumetricCache';

export type MacroRing = Partial<Record<MacroBand, readonly { distance: number; azimuthOffset: number; cover: number }[]>>;
export type MacroSamples = Partial<Record<MacroBand, MacroSample[]>>;

const BANDS: readonly MacroBand[] = ['low', 'mid', 'high'];
/** 거시 격자 한 변(km). */
export const MACRO_EXTENT_KM = 768;

export function macroRingSamplesOf(ring?: MacroRing): MacroSamples {
  const samples: MacroSamples = {};
  if (!ring) return samples;
  for (const b of BANDS) {
    const pts = ring[b];
    if (pts && pts.length >= 12) samples[b] = samplesFromRing(pts.map(q => ({ distance: q.distance, azimuthOffset: q.azimuthOffset, cover: q.cover * 100 })));
  }
  return samples;
}

export function macroSigOf(samples: MacroSamples, n: number, extentKm: number): string {
  let sig = `${n}|${extentKm}`;
  for (const b of BANDS) {
    const sm = samples[b];
    sig += `|${b}:`;
    if (sm) for (let i = 0; i < sm.length; i++) sig += `${Math.round(sm[i].cover * 1000)},`;
  }
  return sig;
}

export function macroMixAt(date: Date, spanMs?: [number, number]): number {
  if (!spanMs) return 0;
  const [t0, t1] = spanMs;
  if (!(t1 > t0)) return 0;
  return Math.min(1, Math.max(0, (date.getTime() - t0) / (t1 - t0)));
}

const fromSamples = (samples: MacroSamples, n: number, extentKm: number): DataTexture => {
  const f: Partial<Record<MacroBand, Float32Array>> = {};
  for (const b of BANDS) {
    const sm = samples[b];
    if (sm) f[b] = buildMacroCoverOnly(sm, { n, cellKm: extentKm / n });
  }
  return makeMacroTexture(n, { low: f.low, mid: f.mid, high: f.high });
};

export function buildMacroTex(samples: MacroSamples, n: number, extentKm: number): DataTexture {
  const bytes = nativeBarnesMacroSync(n, extentKm / n, samples);
  return bytes ? makeMacroTextureFromBytes(n, bytes) : fromSamples(samples, n, extentKm);
}

export async function buildMacroTexAsync(samples: MacroSamples, n: number, extentKm: number): Promise<DataTexture> {
  const bytes = await nativeBarnesMacroAsync(n, extentKm / n, samples);
  return bytes ? makeMacroTextureFromBytes(n, bytes) : fromSamples(samples, n, extentKm);
}
