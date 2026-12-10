/**
 * cameraQualityProfiles.ts — 실제 카메라 결과 퀄리티 고도화(MFNR · HDR 톤매핑 · 야간/천체 전용 프로파일) SSOT.
 *
 * 네이티브 Android Stacker(`AstroStackAccumulator.kt`), SkSL 버스트 합성(`photoPipeline.ts`),
 * 및 회귀 검증(`tools/audit/verify-camera-quality.mjs`)이 동일한 물리/수치 파라미터를 공유합니다.
 */

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export type CameraQualityProfileId =
  | 'daylight_hdr'
  | 'sunset_hdr'
  | 'night_handheld'
  | 'astro_tracked'
  | 'astro_trails';

export interface CameraQualityProfileInput {
  mode?: 'photo' | 'sunset_bracket' | 'nd1000' | 'astro_tracked' | 'astro_trails';
  sunAltDeg: number;
  iso?: number;
  shutterS?: number;
  frameCount?: number;
  bortleClass?: number;
  exposureGainHint?: number;
}

export interface CameraQualityProfile {
  id: CameraQualityProfileId;
  /** MFNR 아웃라이어(위성·항공기·핫픽셀·고스트) 거부 시그마 임계값. 0이면 비활성(별 궤적 보존). */
  mfnrSigmaClip: number;
  /** Huber 잔차 감쇠 최저 가중치 비율(0.01~0.25). */
  mfnrGhostWeightFloor: number;
  /** 암부/중간톤 에지-보존 크로마 노이즈 억제 강도(0~1). */
  chromaDenoiseStrength: number;
  /** 약한 휘도 노이즈 억제 강도(0~1). 천체 모드에서는 점광원 별 보호를 위해 낮게 유지. */
  lumaDenoiseStrength: number;
  /** 톤매핑 전 선형 스트레칭 게인. */
  stretchGain: number;
  /** Asinh 암부 스트레칭 강도 k. */
  asinhStrength: number;
  /** Filmic/ACES 하이라이트 숄더 압축 강도(0~1). */
  highlightRolloff: number;
  /** 암부 섀도우 리프트 강도(0~1). */
  shadowLift: number;
  /** 광해·배경 하늘 바닥 차감 백분위(0~0.35). */
  subtractBlackPercentile: number;
  /** 휘도 비례 색상 보존 비율(0~1): 별 코어 및 노을 하이라이트 색 번짐·탈색 방지. */
  starColorPreserve: number;
  /** 최종 채도 보정 배수(0.95~1.25). */
  saturationBoost: number;
  /** 핸드헬드 촬영 시 권장 MFNR 버스트 프레임 수. */
  recommendedBurstFrames: number;
}

/**
 * 장면(태양 고도 · 촬영 모드 · ISO · 광해 Bortle 등급)에 따라 최적의 실제 카메라 화질 프로파일을 산출합니다.
 */
export function resolveCameraQualityProfile(input: CameraQualityProfileInput): CameraQualityProfile {
  const mode = input.mode ?? 'photo';
  const sunAlt = Number.isFinite(input.sunAltDeg) ? input.sunAltDeg : 15;
  const iso = clamp(input.iso ?? 400, 50, 25600);
  const bortle = clamp(input.bortleClass ?? 6, 1, 9);
  const isoNorm = clamp(Math.log2(Math.max(100, iso) / 100) / 6, 0, 1); // ISO 100->0, 6400->1
  const gainHint = input.exposureGainHint != null && Number.isFinite(input.exposureGainHint)
    ? clamp(input.exposureGainHint, 0.7, 3.0)
    : null;

  if (mode === 'astro_tracked') {
    const blackPct = clamp(0.14 + (bortle - 1) * 0.018, 0.12, 0.30);
    return {
      id: 'astro_tracked',
      mfnrSigmaClip: 2.6,
      mfnrGhostWeightFloor: 0.02,
      chromaDenoiseStrength: clamp(0.32 + isoNorm * 0.36, 0.25, 0.72),
      lumaDenoiseStrength: 0.08,
      stretchGain: gainHint ?? clamp(1.7 + (1 - bortle / 12) * 0.6, 1.4, 2.5),
      asinhStrength: clamp(10.5 + (9 - bortle) * 0.45, 9.0, 14.0),
      highlightRolloff: 0.36,
      shadowLift: 0.14,
      subtractBlackPercentile: blackPct,
      starColorPreserve: 0.88,
      saturationBoost: 1.08,
      recommendedBurstFrames: 1,
    };
  }

  if (mode === 'astro_trails') {
    const blackPct = clamp(0.12 + (bortle - 1) * 0.016, 0.10, 0.26);
    return {
      id: 'astro_trails',
      // 별 궤적 모드에서는 이동하는 별이 아웃라이어로 잘리지 않도록 시그마 클리핑 비활성화
      mfnrSigmaClip: 0,
      mfnrGhostWeightFloor: 1.0,
      chromaDenoiseStrength: clamp(0.28 + isoNorm * 0.30, 0.22, 0.62),
      lumaDenoiseStrength: 0.06,
      stretchGain: gainHint ?? clamp(1.5 + (1 - bortle / 12) * 0.4, 1.2, 2.2),
      asinhStrength: 7.5,
      highlightRolloff: 0.42,
      shadowLift: 0.10,
      subtractBlackPercentile: blackPct,
      starColorPreserve: 0.90,
      saturationBoost: 1.12,
      recommendedBurstFrames: 1,
    };
  }

  if (mode === 'sunset_bracket' || (mode === 'photo' && sunAlt >= -6 && sunAlt <= 10)) {
    return {
      id: 'sunset_hdr',
      mfnrSigmaClip: 2.8,
      mfnrGhostWeightFloor: 0.04,
      chromaDenoiseStrength: clamp(0.12 + isoNorm * 0.28, 0.10, 0.45),
      lumaDenoiseStrength: 0.12,
      stretchGain: gainHint ?? 1.05,
      asinhStrength: 2.2,
      highlightRolloff: 0.78,
      shadowLift: 0.24,
      subtractBlackPercentile: 0.0,
      starColorPreserve: 0.82,
      saturationBoost: 1.08,
      recommendedBurstFrames: 3,
    };
  }

  if (sunAlt < -6 || iso >= 800) {
    return {
      id: 'night_handheld',
      mfnrSigmaClip: 2.8,
      mfnrGhostWeightFloor: 0.03,
      chromaDenoiseStrength: clamp(0.35 + isoNorm * 0.40, 0.30, 0.78),
      lumaDenoiseStrength: clamp(0.16 + isoNorm * 0.18, 0.14, 0.36),
      stretchGain: gainHint ?? 1.25,
      asinhStrength: 3.6,
      highlightRolloff: 0.52,
      shadowLift: 0.28,
      subtractBlackPercentile: 0.05,
      starColorPreserve: 0.78,
      saturationBoost: 1.04,
      recommendedBurstFrames: iso >= 1600 || sunAlt < -10 ? 4 : 3,
    };
  }

  return {
    id: 'daylight_hdr',
    mfnrSigmaClip: mode === 'nd1000' ? 0 : 3.2,
    mfnrGhostWeightFloor: 0.05,
    chromaDenoiseStrength: clamp(0.06 + isoNorm * 0.16, 0.05, 0.25),
    lumaDenoiseStrength: 0.05,
    stretchGain: gainHint ?? 1.0,
    asinhStrength: 1.2,
    highlightRolloff: 0.58,
    shadowLift: 0.12,
    subtractBlackPercentile: 0.0,
    starColorPreserve: 0.72,
    saturationBoost: 1.02,
    recommendedBurstFrames: 1,
  };
}

/**
 * 단일 패스 온라인 MFNR 가중치 계산 (AstroStackAccumulator.kt와 동일 수식).
 * 누적 평균·분산 대비 잔차가 sigmaClip을 초과하면 역제곱(Huber/Tukey 유사) 감쇠를 적용해
 * 핫픽셀·위성 궤적·움직이는 고스트를 억제합니다.
 */
export function evaluateOnlineMfnrWeight(
  sampleLuma: number,
  meanLuma: number,
  varianceLuma: number,
  accumulatedWeight: number,
  sigmaClip: number,
  ghostWeightFloor = 0.02,
): number {
  if (sigmaClip <= 0 || accumulatedWeight < 1.5) return 1.0;
  // 점광원 별의 미세 서브픽셀 지터를 오탐하지 않도록 광량 비례 노이즈 바닥 설정
  const noiseFloor = 0.015 + 0.04 * Math.max(0, meanLuma);
  const sigma = Math.max(noiseFloor, Math.sqrt(Math.max(0, varianceLuma)));
  const residual = Math.abs(sampleLuma - meanLuma) / sigma;
  if (residual <= sigmaClip) return 1.0;
  const ratio = sigmaClip / residual;
  return clamp(ratio * ratio, clamp(ghostWeightFloor, 0.005, 1.0), 1.0);
}

export interface MfnrFuseResult {
  r: number;
  g: number;
  b: number;
  effectiveSamples: number;
  rejectedCount: number;
}

/**
 * 멀티프레임 RGB 픽셀 스택에 대한 로버스트 MFNR 융합(중앙값 기준 시그마 클리핑 + Huber 가중 평균).
 */
export function fuseMfnrPixelStack(
  samples: ReadonlyArray<readonly [number, number, number]>,
  sigmaClip = 2.6,
  weights?: readonly number[],
  ghostWeightFloor = 0.02,
): MfnrFuseResult {
  const n = samples.length;
  if (n === 0) return { r: 0, g: 0, b: 0, effectiveSamples: 0, rejectedCount: 0 };
  if (n === 1) {
    const [r, g, b] = samples[0];
    return { r, g, b, effectiveSamples: 1, rejectedCount: 0 };
  }

  const lumas = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const [r, g, b] = samples[i];
    lumas[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  const sorted = Array.from(lumas).sort((a, b) => a - b);
  const med = n % 2 === 1 ? sorted[(n - 1) >> 1] : 0.5 * (sorted[(n >> 1) - 1] + sorted[n >> 1]);

  const absDevs = sorted.map(v => Math.abs(v - med)).sort((a, b) => a - b);
  const mad = n % 2 === 1 ? absDevs[(n - 1) >> 1] : 0.5 * (absDevs[(n >> 1) - 1] + absDevs[n >> 1]);
  const robustSigma = Math.max(0.015 + 0.04 * Math.max(0, med), 1.4826 * mad);

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let wSum = 0;
  let rejectedCount = 0;

  for (let i = 0; i < n; i++) {
    const baseW = Math.max(0, weights?.[i] ?? 1);
    if (baseW <= 0) continue;
    let mfnrW = 1.0;
    if (sigmaClip > 0 && n >= 3) {
      const z = Math.abs(lumas[i] - med) / robustSigma;
      if (z > sigmaClip) {
        const ratio = sigmaClip / z;
        mfnrW = clamp(ratio * ratio, clamp(ghostWeightFloor, 0.005, 1.0), 1.0);
        rejectedCount++;
      }
    }
    const effW = baseW * mfnrW;
    rSum += samples[i][0] * effW;
    gSum += samples[i][1] * effW;
    bSum += samples[i][2] * effW;
    wSum += effW;
  }

  if (wSum <= 1e-9) {
    return { r: samples[0][0], g: samples[0][1], b: samples[0][2], effectiveSamples: 0, rejectedCount };
  }
  return {
    r: rSum / wSum,
    g: gSum / wSum,
    b: bSum / wSum,
    effectiveSamples: wSum,
    rejectedCount,
  };
}

/**
 * 스칼라 HDR 톤매핑 커브: 암부 리프트 + Asinh 스트레칭 + Filmic/ACES 하이라이트 롤오프.
 * 단조 증가(x1 < x2 => f(x1) <= f(x2)) 및 [0, 1] 유계 출력을 보장합니다.
 */
export function toneMapScalarHdr(
  linVal: number,
  asinhStrength: number,
  highlightRolloff: number,
  shadowLift = 0,
): number {
  const x = Math.max(0, linVal);
  if (x <= 0) return 0;

  // 1) 부드러운 암부 리프트 (x=0에서는 0 유지해 검은 바닥 들뜸 방지)
  const lift = clamp(shadowLift, 0, 0.6);
  const lifted = x + lift * x / (x + 0.12);

  // 2) Asinh 스트레칭 (어두운 별·은하수·노을 암부 계조 확보)
  const k = Math.max(0.5, asinhStrength);
  const stretched = Math.asinh(k * lifted) / Math.asinh(k);

  // 3) Filmic/ACES 유사 하이라이트 숄더 압축 (1.0 이상 HDR 초과광을 부드럽게 롤오프)
  const roll = clamp(highlightRolloff, 0, 1);
  if (roll <= 0.001) return clamp(stretched, 0, 1);
  const aces = (stretched * (2.51 * stretched + 0.03)) / (stretched * (2.43 * stretched + 0.59) + 0.14);
  const blended = stretched * (1 - roll) + aces * roll;
  return clamp(blended, 0, 1);
}

export interface HdrToneMapParams {
  stretchGain: number;
  asinhStrength: number;
  highlightRolloff: number;
  shadowLift?: number;
  starColorPreserve?: number;
  saturationBoost?: number;
  skyFloor?: number;
}

/**
 * 색상 보존형 HDR 톤매핑 (선형 RGB → 톤매핑된 선형 RGB [0, 1]).
 * 휘도 기반 스케일링(R:G:B 비율 유지)과 채널별 톤매핑을 `starColorPreserve`로 블렌딩해
 * 별 코어와 노을 하이라이트의 색상 왜곡(분홍/흰색 클리핑)을 방지합니다.
 */
export function toneMapHdrColorPreserving(
  rIn: number,
  gIn: number,
  bIn: number,
  params: HdrToneMapParams,
): [number, number, number] {
  const floor = Math.max(0, params.skyFloor ?? 0);
  const gain = Math.max(0.01, params.stretchGain);
  const r = Math.max(0, rIn - floor) * gain;
  const g = Math.max(0, gIn - floor) * gain;
  const b = Math.max(0, bIn - floor) * gain;

  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (y <= 1e-7) return [0, 0, 0];

  const shadowLift = params.shadowLift ?? 0;
  const yMapped = toneMapScalarHdr(y, params.asinhStrength, params.highlightRolloff, shadowLift);
  const scale = yMapped / y;

  // 휘도 비례(색상 보존) 결과
  let rPres = r * scale;
  let gPres = g * scale;
  let bPres = b * scale;
  const peak = Math.max(rPres, gPres, bPres);
  if (peak > 1.0) {
    // 1.0을 넘는 극단 채널만 휘도 방향으로 부드럽게 압축해 색조(hue)를 유지
    const over = (peak - 1.0) / Math.max(1e-5, peak - yMapped);
    const desat = clamp(over, 0, 1);
    rPres = rPres * (1 - desat) + yMapped * desat;
    gPres = gPres * (1 - desat) + yMapped * desat;
    bPres = bPres * (1 - desat) + yMapped * desat;
  }

  // 채널별 독립 톤매핑 결과
  const rCh = toneMapScalarHdr(r, params.asinhStrength, params.highlightRolloff, shadowLift);
  const gCh = toneMapScalarHdr(g, params.asinhStrength, params.highlightRolloff, shadowLift);
  const bCh = toneMapScalarHdr(b, params.asinhStrength, params.highlightRolloff, shadowLift);

  const pres = clamp(params.starColorPreserve ?? 0.8, 0, 1);
  let rOut = rCh * (1 - pres) + rPres * pres;
  let gOut = gCh * (1 - pres) + gPres * pres;
  let bOut = bCh * (1 - pres) + bPres * pres;

  const sat = clamp(params.saturationBoost ?? 1.0, 0.5, 1.5);
  if (Math.abs(sat - 1.0) > 0.005) {
    const yOut = 0.2126 * rOut + 0.7152 * gOut + 0.0722 * bOut;
    rOut = yOut + (rOut - yOut) * sat;
    gOut = yOut + (gOut - yOut) * sat;
    bOut = yOut + (bOut - yOut) * sat;
  }

  return [clamp(rOut, 0, 1), clamp(gOut, 0, 1), clamp(bOut, 0, 1)];
}
