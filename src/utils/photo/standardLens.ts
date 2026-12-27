/**
 * standardLens.ts — 샌드박스 "일반" 촬영의 **표준 렌즈** 상태와 식(순수 함수).
 *
 * 값: 조리개 · 초점(여기), 초점거리(배줌과 같은 상태라 `lensInfo.teleForFocalMm`), 노출 · 셔터 · ISO · 화이트밸런스(바깥 다이얼과 같은 상태).
 * 광학 가방(`CameraGearBagState`)에 넣지 않는 까닭: 가방은 실제 카메라로 넘어가는데, 실제 사진에는 이미 그 폰 렌즈의 조리개 · 초점이 담겨 있습니다.
 */
import { computeThinLensCoc, computeExposureDeltaEv, FULL_FRAME_35MM } from './algorithms/lensOpticsModel';
import { APERTURE_N, type ExposureAdvice } from './exposureAdvice';

export interface StandardLensState {
  /** null = 자동(f/1.8, 폰처럼 전부 선명 — 흐림 없음) */
  apertureF: number | null;
  /** 초점 거리(m). null = 무한대 */
  focusM: number | null;
}

export const DEFAULT_STANDARD_LENS: StandardLensState = { apertureF: null, focusM: null };
export const STD_APERTURE_CHOICES: readonly number[] = [1.4, 1.8, 2.8, 4, 5.6, 8, 11, 16];
export const STD_FOCUS_CHOICES: readonly number[] = [2, 5, 10, 30, 100, 300];
export const STD_FOCAL_CHOICES: readonly number[] = [14, 24, 35, 50, 85, 135, 200, 400, 600];

export const isStandardLensActive = (s: StandardLensState): boolean => s.apertureF != null || s.focusM != null;

/** 지금 노출에 쓰는 조리개: 틸트시프트는 그 렌즈의 값, 표준은 고른 값(자동이면 f/1.8). */
export function effectiveApertureN(lensMount: string, tiltApertureF: number, std: StandardLensState): number {
  if (lensMount === 'scheimpflug') return tiltApertureF;
  return lensMount === 'standard' ? std.apertureF ?? APERTURE_N : APERTURE_N;
}

export const focusLabel = (m: number | null): string =>
  m == null || !Number.isFinite(m) ? '∞' : m >= 1000 ? `${(m / 1000).toFixed(1)}km` : m >= 10 ? `${Math.round(m)}m` : `${Math.round(m * 10) / 10}m`;

/** 칸에 붙는 짧은 글("f/8 · 50m"). 자동이면 빈 글. */
export function standardLensBadge(s: StandardLensState): string {
  return [s.apertureF != null ? `f/${s.apertureF}` : '', s.focusM != null ? focusLabel(s.focusM) : ''].filter(Boolean).join(' · ');
}

/**
 * 고른 값이 만드는 노출 차(EV). `ref` = f/1.8 의 자동 노출, `atN` = 지금 조리개의 자동 노출.
 * ISO · 셔터가 둘 다 자동이면 조리개를 바꿔도 셔터 · ISO 가 따라 움직여 밝기가 그대로입니다(카메라의 A 모드).
 * 하나라도 손으로 정하면 나머지 자동 값은 `atN` 에서 오고, 실제 빛의 양 차이가 그대로 나옵니다.
 */
export function manualExposureEv(
  ref: ExposureAdvice | null, atN: ExposureAdvice | null, apertureN: number, iso: number | null, shutterS: number | null,
): number {
  if (!ref || !atN || (iso == null && shutterS == null)) return 0;
  return computeExposureDeltaEv(
    { apertureF: apertureN, shutterS: shutterS ?? Math.min(1, atN.shutterS), iso: iso ?? atN.iso },
    { apertureF: APERTURE_N, shutterS: Math.min(1, ref.shutterS), iso: ref.iso },
  );
}

/**
 * 거리 격자 → 셰이더의 흐림 반지름 격자(부호: 앞 −, 뒤 +; 단위 = 화면 **폭**의 몫). 풀프레임 박막 렌즈 식 그대로(과장 없음).
 * 착란원 지름은 센서 긴 변의 몫으로 나오므로 화면 긴 변 ÷ 폭을 곱하고 반으로 나눕니다.
 */
export function standardLensCocGrid(
  depthM: Float32Array, focal35mm: number, apertureN: number, focusM: number | null, widthPx: number, heightPx: number,
): Float32Array {
  const toRadiusU = Math.max(widthPx, heightPx) / Math.max(1, widthPx) / 2;
  const out = new Float32Array(depthM.length);
  for (let i = 0; i < depthM.length; i++) {
    out[i] = toRadiusU * computeThinLensCoc({
      focalMm: focal35mm,
      apertureF: apertureN,
      sensor: FULL_FRAME_35MM,
      focusDistM: focusM ?? 1e7,   // 무한대: 10,000 km
      subjectDistM: Number.isFinite(depthM[i]) ? depthM[i] : 1e9,
    }).signedCocNorm;
  }
  return out;
}
