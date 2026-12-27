/**
 * WebGpuHaze.web.ts — 공기 뿌염(연무 · 비 · 눈 · 안개)을 셰이더 값으로. 값은 앱과 같은 `hazeFromObs` → `hazeLayerParams` 에서만 나옵니다(2026-12-27).
 * 전에는 "탁도 × 1.35" 같은 환산을 따로 써서 비 · 눈이 만드는 뿌염과 입자 색이 빠져 있었습니다.
 */
import { hazeLayerParams } from '../engine/volumetric/hazeLayer';
import type { HazeInput } from '../engine/volumetric/hazeTypes';
import { OPTICS_RATIOS } from '../engine/volumetric/opticsRatios';
import { HAZE_SCALE_HEIGHT_KM } from '../utils/weather/sunVisibility';

export interface WebGpuHaze {
  /** 기둥 광학두께(대기 표의 배경 제외) · 색 지수 · 비대칭 · 단일산란 비율 */
  p: [number, number, number, number];
  /** 연직 분포(hazeLayerParams 의 l · g). g.w 는 해 쪽 유효 두께 비율(1 − 0.52·ω·g²) */
  l: [number, number, number, number];
  g: [number, number, number, number];
  /** 지표 소광(km⁻¹) */
  surfExtKm: number;
  /** 땅 안개: 소광(km⁻¹) · 꼭대기(해발 km) · 번짐(km, 앱 volumetricSceneSetup 과 같은 0.12 × 두께) · 연직 두께 */
  f: [number, number, number, number];
  fogExtKm: number;
}

export function webGpuHazeOf(h: HazeInput | undefined, groundKm: number): WebGpuHaze {
  const L = hazeLayerParams(h, groundKm), aod = Math.max(0, h?.aod ?? 0);
  const g = h?.g ?? 0.64, omega = h?.omega ?? 0.95;
  const zG = L.g[1], fogExtKm = Math.max(0, h?.fogExtKm ?? 0), fogTopKm = h?.fogTopKm ?? zG;
  const fogDepth = h?.fogDepthKm ?? Math.max(0, fogTopKm - zG);
  return {
    p: [aod, h?.alpha ?? 1.3, g, omega],
    l: L.l,
    g: [L.g[0], zG, L.g[2], 1 - OPTICS_RATIOS.haze.deltaEddingtonK * omega * g * g],
    surfExtKm: L.g[2] / HAZE_SCALE_HEIGHT_KM,
    f: [fogExtKm, fogTopKm, Math.max(0.005, OPTICS_RATIOS.haze.layerSoftFrac * fogDepth), fogExtKm * fogDepth],
    fogExtKm,
  };
}

/** 균일변수의 hazeP · hazeL · hazeG · hazeF 자리(16칸, airHaze.wgsl.ts)를 채움 */
export const HAZE_FLOATS = 16;
export function writeHaze(d: Float32Array, offset: number, h: WebGpuHaze): void {
  d.set(h.p, offset); d.set(h.l, offset + 4); d.set(h.g, offset + 8); d.set(h.f, offset + 12);
}
