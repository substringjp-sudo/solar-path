/**
 * lensOpticsModel.ts — 단일 물리·광학 모델(SSOT) 기반 가상 렌즈 파라미터 엔진.
 *
 * 초점거리(f), 조리개(N = f/#), 센서 크기(W_s × H_s) 3개 물리 인자에서 아래 5개 효과를
 * 일관되게 도출합니다(임의 매직 넘버 분산 금지):
 *  1) 박막 렌즈 착란원(CoC) · 과초점거리(Hyperfocal) · 피사계 심도(DoF)
 *  2) 자연 cos⁴(θ) 광량 저하 + 개방 조리개 기계적 비네팅(Vignetting)
 *  3) 초점거리 기반 Brown-Conrady 방사 왜곡(k1, k2)
 *  4) 조리개·날 수 기반 회절 선스타(Sunstar) 및 고스트/플레어 스케일
 *  5) 노출 삼각형(ISO · 셔터 · 조리개) EV100 ↔ 선형 exposureScale 상호성(Reciprocity)
 */
import type { Intrinsics } from '../arVision';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export interface SensorSpec {
  widthMm: number;
  heightMm: number;
  label?: string;
}

/** 35mm 풀프레임 기준 센서(36 × 24 mm, 대각 43.2666 mm). */
export const FULL_FRAME_35MM: SensorSpec = { widthMm: 36, heightMm: 24, label: '35mm FF' };
export const APSC_SENSOR: SensorSpec = { widthMm: 23.5, heightMm: 15.6, label: 'APS-C' };
export const MFT_SENSOR: SensorSpec = { widthMm: 17.3, heightMm: 13.0, label: 'MFT' };
/** 플래그십 스마트폰 1/1.28" 메인 광각 센서(~9.8 × 7.35 mm). */
export const PHONE_MAIN_SENSOR: SensorSpec = { widthMm: 9.8, heightMm: 7.35, label: '1/1.28"' };

const FF_DIAG_MM = Math.hypot(FULL_FRAME_35MM.widthMm, FULL_FRAME_35MM.heightMm);

export function sensorDiagonalMm(sensor: SensorSpec = FULL_FRAME_35MM): number {
  return Math.hypot(Math.max(1, sensor.widthMm), Math.max(1, sensor.heightMm));
}

export function sensorCropFactor(sensor: SensorSpec = FULL_FRAME_35MM): number {
  return FF_DIAG_MM / sensorDiagonalMm(sensor);
}

/** 핀홀 카메라 내부 파라미터와 센서 크기로 실제 초점거리(mm) 및 35mm 환산 초점거리(mm) 산출. */
export function focalLengthFromIntrinsics(
  intrinsics: Pick<Intrinsics, 'width' | 'height' | 'fx' | 'fy'>,
  sensor: SensorSpec = FULL_FRAME_35MM,
): { focalMm: number; focalMm35: number; aspectWH: number } {
  const w = Math.max(1, intrinsics.width);
  const h = Math.max(1, intrinsics.height);
  const fx = Math.max(1, intrinsics.fx);
  const fy = Math.max(1, intrinsics.fy);
  // 긴 변 기준으로 환산 초점거리를 맞추면 세로(포트레이트)/가로(랜드스케이프) 어느 방향에서도 일관된 초점거리가 나옵니다.
  const longEdgePx = Math.max(w, h);
  const longF = w >= h ? fx : fy;
  const sensorLongMm = Math.max(sensor.widthMm, sensor.heightMm);
  const focalMm = clamp((longF / longEdgePx) * sensorLongMm, 2, 1200);
  const focalMm35 = focalMm * sensorCropFactor(sensor);
  return { focalMm, focalMm35, aspectWH: w / h };
}

/** 반 대각 화각(rad): tan(θ_max) = (sensorDiag / 2) / focalMm. */
export function halfDiagonalFovRad(focalMm: number, sensor: SensorSpec = FULL_FRAME_35MM): number {
  const f = Math.max(1, focalMm);
  return Math.atan((sensorDiagonalMm(sensor) * 0.5) / f);
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. 박막 렌즈 착란원(CoC) · 과초점거리(Hyperfocal) · 피사계 심도(DoF)
// ─────────────────────────────────────────────────────────────────────────────

export interface ThinLensCocInput {
  focalMm: number;
  apertureF: number;
  sensor?: SensorSpec;
  focusDistM: number;
  subjectDistM: number;
}

export interface ThinLensCocResult {
  /** 부호 있는 상면 착란원 지름(mm). 음수=전경 흐림(d < s), 양수=배경 흐림(d > s). */
  signedCocMm: number;
  /** 센서 긴 변 폭 대비 정규화 착란원(음수=전경, 양수=배경). */
  signedCocNorm: number;
  /** 입사 동공 지름 D = f / N (mm). */
  entrancePupilMm: number;
  /** 허용 착란원(sensorDiag / 1500, mm). */
  permissibleCocMm: number;
  /** 과초점거리 H (m). */
  hyperfocalM: number;
  /** 피사계 심도 근점/원점 (m, 원점이 무한대면 Infinity). */
  nearDofM: number;
  farDofM: number;
}

/**
 * 박막 렌즈 공식:
 *   c = (f² / (N · (s - f))) · ((d - s) / d)
 * 모든 단위를 m 기준으로 계산한 뒤 mm 및 센서 폭 정규화 값으로 반환합니다.
 */
export function computeThinLensCoc(input: ThinLensCocInput): ThinLensCocResult {
  const sensor = input.sensor ?? FULL_FRAME_35MM;
  const fMm = clamp(input.focalMm, 2, 1200);
  const fM = fMm / 1000;
  const N = clamp(input.apertureF, 0.7, 32);
  const sM = Math.max(fM * 2.5, input.focusDistM);
  const sensorW = Math.max(sensor.widthMm, sensor.heightMm);
  const permissibleCocMm = sensorDiagonalMm(sensor) / 1500;
  const cPermM = permissibleCocMm / 1000;

  const entrancePupilMm = fMm / N;
  const hyperfocalM = (fM * fM) / (N * cPermM) + fM;
  const nearDofM = (hyperfocalM * sM) / (hyperfocalM + (sM - fM));
  const farDen = hyperfocalM - (sM - fM);
  const farDofM = farDen <= 1e-6 ? Number.POSITIVE_INFINITY : (hyperfocalM * sM) / farDen;

  const baseM = (fM * fM) / (N * Math.max(1e-4, sM - fM));
  let signedCocM: number;
  if (!Number.isFinite(input.subjectDistM) || input.subjectDistM <= 0) {
    // 무한원(하늘)
    signedCocM = baseM;
  } else {
    const dM = Math.max(fM * 1.5, input.subjectDistM);
    signedCocM = baseM * ((dM - sM) / dM);
  }
  const signedCocMm = signedCocM * 1000;
  const signedCocNorm = signedCocMm / Math.max(1, sensorW);

  return {
    signedCocMm,
    signedCocNorm,
    entrancePupilMm,
    permissibleCocMm,
    hyperfocalM,
    nearDofM,
    farDofM,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. 자연 cos⁴(θ) + 개방 조리개 기계적 비네팅
// ─────────────────────────────────────────────────────────────────────────────

export interface LensVignettingParams {
  /** 중심에서 대각 코너까지의 tan(θ_max) = sensorDiag / (2·f). 셰이더에서 cos⁴(atan(r·tanMax))로 직접 사용. */
  tanHalfDiag: number;
  /** 자연 cos⁴(θ) 적용 강도(0..1). */
  cos4Weight: number;
  /** 개방 조리개 기계적 비네팅 강도(0..0.45). 조리개를 조일수록 감소. */
  mechStrength: number;
  /** 아나모픽 실린더 타원 비율(1.0=원형, >1.0=세로 방향 추가 감광). */
  anamorphicYRatio: number;
  /** 참고용: 대각 끝 코너(r=1)에서의 최종 광량 투과율(0..1). */
  cornerGain: number;
  /** 참고용: 중간 반경(r=0.5)에서의 최종 광량 투과율(0..1). */
  midGain: number;
}

export function computeLensVignetting(
  focalMm: number,
  apertureF: number,
  sensor: SensorSpec = FULL_FRAME_35MM,
  anamorphic = false,
): LensVignettingParams {
  const f = clamp(focalMm, 2, 1200);
  const N = clamp(apertureF, 0.7, 32);
  const tanHalfDiag = (sensorDiagonalMm(sensor) * 0.5) / f;
  // 실물 레트로포커스 광각은 이상적 cos⁴보다 약간 완화되므로 지수 가중치 0.45로 현실적 감쇠 유지
  const cos4Weight = 0.45;
  // 대구경 개방(f/1.4~f/2.0)에서 경통/전면부 기계적 비네팅이 강하고 f/5.6 이상에서는 거의 사라짐
  const mechBase = clamp((3.2 / N - 0.55) * 0.14, 0, 0.28);
  const mechStrength = clamp(mechBase + (anamorphic ? 0.14 : 0), 0, 0.42);
  const anamorphicYRatio = anamorphic ? 1.38 : 1.0;

  const evalAtR = (rNorm: number): number => {
    const tanT = rNorm * tanHalfDiag;
    const cos2 = 1 / (1 + tanT * tanT);
    const natural = Math.pow(cos2 * cos2, cos4Weight);
    const mech = 1 - mechStrength * clamp(rNorm * rNorm, 0, 1.5);
    return clamp(natural * mech, 0.35, 1);
  };

  return {
    tanHalfDiag,
    cos4Weight,
    mechStrength,
    anamorphicYRatio,
    cornerGain: evalAtR(1.0),
    midGain: evalAtR(0.5),
  };
}

/** CPU/테스트용 비네팅 평가 함수 — SPATIAL_SKSL과 수식 1:1 동일. */
export function evalVignetteGain(
  u: number,
  v: number,
  aspectWH: number,
  params: LensVignettingParams,
): number {
  const ax = aspectWH >= 1 ? 1 : aspectWH;
  const ay = aspectWH >= 1 ? 1 / Math.max(1e-3, aspectWH) : 1;
  const dx = (u - 0.5) * 2 * ax;
  const dy = (v - 0.5) * 2 * ay * params.anamorphicYRatio;
  const diagNorm = Math.hypot(ax, ay);
  const rNorm = Math.hypot(dx, dy) / Math.max(1e-3, diagNorm);
  const tanT = rNorm * params.tanHalfDiag;
  const cos2 = 1 / (1 + tanT * tanT);
  const natural = Math.pow(cos2 * cos2, params.cos4Weight);
  const mech = 1 - params.mechStrength * clamp(rNorm * rNorm, 0, 1.5);
  return clamp(natural * mech, 0.35, 1);
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Brown-Conrady 방사 왜곡 (k1, k2)
// ─────────────────────────────────────────────────────────────────────────────

export interface RadialDistortionParams {
  /** 1차 방사 왜곡 계수(음수=배럴, 양수=핀쿠션). */
  k1: number;
  /** 2차 방사 왜곡 안정화 계수. */
  k2: number;
  /** 가장자리 검은 여백이 들어오지 않도록 살짝 확대하는 역보정 스케일(<= 1.0). */
  edgeScale: number;
}

/**
 * 35mm 환산 초점거리 기반 Brown-Conrady 방사 왜곡 계수.
 *  - 초광각(12~22mm): 배럴 왜곡 (k1 < 0)
 *  - 표준(35~55mm): 거의 0 (무왜곡에 가까움)
 *  - 망원(70~200mm): 약한 핀쿠션 왜곡 (k1 > 0)
 *  - 아나모픽: 특유의 미세 배럴 성분 가산
 */
export function computeRadialDistortionCoeffs(
  focalMm35: number,
  anamorphic = false,
): RadialDistortionParams {
  const f35 = clamp(focalMm35, 10, 600);
  // log2(f35 / 40): 13mm → -1.62, 24mm → -0.74, 40mm → 0, 135mm → +1.75
  const logRel = Math.log2(f35 / 40);
  let k1: number;
  if (logRel < 0) {
    // 광각 쪽: 비선형 배럴 증가 (13mm ≈ -0.056, 24mm ≈ -0.015, 35mm ≈ -0.001)
    k1 = -0.022 * Math.pow(-logRel, 1.9);
  } else {
    // 망원 쪽: 완만한 핀쿠션 (85mm ≈ +0.010, 135mm ≈ +0.018, 200mm ≈ +0.023)
    k1 = 0.011 * Math.pow(Math.min(logRel, 2.5), 1.25);
  }
  if (anamorphic) {
    k1 -= 0.024;
  }
  k1 = clamp(k1, -0.09, 0.04);
  const k2 = -0.18 * k1;
  // 배럴(k1 < 0)일 때 모서리 r=1에서 샘플 좌표가 안쪽(1+k1+k2 < 1)을 보므로 edgeScale = 1.0.
  // 핀쿠션(k1 > 0)일 때 모서리 r=1에서 샘플 좌표가 바깥(1+k1+k2 > 1)을 보므로 1/(1+k1+k2)로 스케일.
  const cornerFactor = 1 + k1 + k2;
  const edgeScale = cornerFactor > 1 ? 1 / cornerFactor : 1;
  return { k1, k2, edgeScale };
}

/** CPU/테스트용 방사 왜곡 UV 매핑 — GEOM_SKSL과 수식 1:1 동일. */
export function applyRadialDistortionUv(
  u: number,
  v: number,
  aspectWH: number,
  params: RadialDistortionParams,
): [number, number] {
  if (Math.abs(params.k1) < 1e-5 && Math.abs(params.k2) < 1e-5) return [u, v];
  const ax = aspectWH >= 1 ? 1 : aspectWH;
  const ay = aspectWH >= 1 ? 1 / Math.max(1e-3, aspectWH) : 1;
  const pX = (u - 0.5) * 2 * ax * params.edgeScale;
  const pY = (v - 0.5) * 2 * ay * params.edgeScale;
  const r2 = (pX * pX + pY * pY) / Math.max(1e-3, ax * ax + ay * ay);
  const factor = 1 + params.k1 * r2 + params.k2 * r2 * r2;
  const outU = 0.5 + (pX * factor) / (2 * ax);
  const outV = 0.5 + (pY * factor) / (2 * ay);
  return [clamp(outU, 0, 1), clamp(outV, 0, 1)];
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. 조리개·초점거리 기반 회절 선스타 & 고스트/플레어 계수
// ─────────────────────────────────────────────────────────────────────────────

export interface DiffractionFlareFactors {
  /** 조리개 회절 선스타 배율(f/1.4에서 약 ~0.32, f/8~f/16에서 ~1.25). */
  sunstarApertureGain: number;
  /** 조리개 날 수에 따른 회절 광선 개수(짝수=N, 홀수=2N). */
  rayCount: number;
  /** 광학 고스트 반경 배율(대구경·망원일수록 디포커스 동공 원판이 커짐). */
  ghostRadiusScale: number;
  /** 개방 조리개 구면수차 베일링 글로우 배율(f/1.4에서 높고 조일수록 감소). */
  veilingFlareGain: number;
}

export function computeDiffractionFlareFactors(
  focalMm35: number,
  apertureF: number,
  apertureBlades = 8,
): DiffractionFlareFactors {
  const f35 = clamp(focalMm35, 10, 600);
  const N = clamp(apertureF, 0.7, 32);
  const blades = Math.max(3, Math.round(apertureBlades));
  const rayCount = blades % 2 === 0 ? blades : blades * 2;
  // 조리개를 조일수록(N 증가) 모서리 회절 대비가 날카로워져 선스타가 강해짐
  const stopLog = Math.log2(N / 1.4); // f/1.4 → 0, f/2.8 → 1, f/5.6 → 2, f/11 → 3
  const sunstarApertureGain = clamp(0.32 + 0.30 * stopLog, 0.25, 1.35);
  // 고스트 동공 크기는 초점거리(배율)에 완만히 비례하고 조리개(N)에 반비례
  const focalScale = Math.pow(f35 / 35, 0.22);
  const pupilScale = Math.pow(2.0 / N, 0.28);
  const ghostRadiusScale = clamp(focalScale * pupilScale, 0.55, 1.85);
  // 대구경 개방 시 베일링 플레어/할레이션 증가
  const veilingFlareGain = clamp(1.25 - 0.16 * stopLog, 0.55, 1.35);
  return { sunstarApertureGain, rayCount, ghostRadiusScale, veilingFlareGain };
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. 노출 삼각형 (ISO · 셔터 · 조리개) EV100 & 선형 exposureScale
// ─────────────────────────────────────────────────────────────────────────────

export interface ExposureTriangle {
  apertureF: number;
  shutterS: number;
  iso: number;
}

/** 표준 노출값 EV100 = log2(N² / t) - log2(ISO / 100). */
export function computeExposureEv100(tri: ExposureTriangle): number {
  const N = Math.max(0.5, tri.apertureF);
  const t = Math.max(1e-6, tri.shutterS);
  const iso = Math.max(1, tri.iso);
  return Math.log2((N * N) / t) - Math.log2(iso / 100);
}

/**
 * 기준 노출(reference) 대비 현재 노출(current)의 스톱 차이(ΔEV).
 * 양수(+1 EV) = 현재 세팅이 기준보다 2배 더 밝게 찍힘.
 *   ΔEV = EV100(ref) - EV100(cur) = log2((N_ref² / N_cur²) · (t_cur / t_ref) · (ISO_cur / ISO_ref))
 */
export function computeExposureDeltaEv(
  current: ExposureTriangle,
  reference: ExposureTriangle,
): number {
  return clamp(computeExposureEv100(reference) - computeExposureEv100(current), -6, 6);
}

/** 노출 삼각형 차이 + 사용자 EV 보정(evBias) → 3D 렌더러 선형 exposureScale (2^ΔEV). */
export function computeExposureScale(
  current: ExposureTriangle,
  reference: ExposureTriangle,
  evBias = 0,
): number {
  const totalEv = clamp(computeExposureDeltaEv(current, reference) + evBias, -6, 6);
  return Math.pow(2, totalEv);
}

// ─────────────────────────────────────────────────────────────────────────────
// 통합 진입점: 단일 물리 인자 → 전체 가상 렌즈 광학 프로파일
// ─────────────────────────────────────────────────────────────────────────────

export interface LensOpticsInput {
  /** 실제 초점거리(mm). 생략 시 intrinsics 또는 focalMm35에서 유도. */
  focalMm?: number;
  /** 35mm 환산 초점거리(mm). focalMm·intrinsics가 모두 없을 때 사용(기본 35mm). */
  focalMm35?: number;
  /** 카메라 내부 파라미터(제공 시 센서 크기와 함께 focalMm 자동 산출). */
  intrinsics?: Pick<Intrinsics, 'width' | 'height' | 'fx' | 'fy'>;
  /** 센서 크기. 기본 35mm 풀프레임(36 × 24 mm). */
  sensor?: SensorSpec;
  /** 조리개 F값(예: 1.4, 2.0, 2.8, 4.0, 8.0). */
  apertureF: number;
  /** 기준 초점 거리(m). 기본 100m. */
  focusDistM?: number;
  /** 조리개 날 수. 기본 8. */
  sunstarBlades?: number;
  /** 아나모픽 렌즈 장착 여부. */
  anamorphic?: boolean;
  /** 노출 삼각형(선택). */
  exposure?: ExposureTriangle;
  referenceExposure?: ExposureTriangle;
  evBias?: number;
}

export interface LensOpticsProfile {
  sensor: SensorSpec;
  cropFactor: number;
  focalMm: number;
  focalMm35: number;
  apertureF: number;
  halfDiagFovRad: number;
  infinityCoc: ThinLensCocResult;
  vignetting: LensVignettingParams;
  distortion: RadialDistortionParams;
  diffraction: DiffractionFlareFactors;
  ev100: number | null;
  exposureScale: number;
}

export function computeLensOpticsProfile(input: LensOpticsInput): LensOpticsProfile {
  const sensor = input.sensor ?? FULL_FRAME_35MM;
  const crop = sensorCropFactor(sensor);
  const apertureF = clamp(input.apertureF, 0.7, 32);

  let focalMm: number;
  let focalMm35: number;
  if (input.focalMm != null && Number.isFinite(input.focalMm)) {
    focalMm = clamp(input.focalMm, 2, 1200);
    focalMm35 = focalMm * crop;
  } else if (input.intrinsics) {
    const derived = focalLengthFromIntrinsics(input.intrinsics, sensor);
    focalMm = derived.focalMm;
    focalMm35 = derived.focalMm35;
  } else {
    focalMm35 = clamp(input.focalMm35 ?? 35, 10, 600);
    focalMm = focalMm35 / crop;
  }

  const focusDistM = Math.max(0.5, input.focusDistM ?? 100);
  const anamorphic = input.anamorphic === true;

  const infinityCoc = computeThinLensCoc({
    focalMm,
    apertureF,
    sensor,
    focusDistM,
    subjectDistM: Number.POSITIVE_INFINITY,
  });
  const vignetting = computeLensVignetting(focalMm, apertureF, sensor, anamorphic);
  const distortion = computeRadialDistortionCoeffs(focalMm35, anamorphic);
  const diffraction = computeDiffractionFlareFactors(focalMm35, apertureF, input.sunstarBlades ?? 8);

  const ev100 = input.exposure ? computeExposureEv100(input.exposure) : null;
  const exposureScale = input.exposure && input.referenceExposure
    ? computeExposureScale(input.exposure, input.referenceExposure, input.evBias ?? 0)
    : Math.pow(2, clamp(input.evBias ?? 0, -6, 6));

  return {
    sensor,
    cropFactor: crop,
    focalMm,
    focalMm35,
    apertureF,
    halfDiagFovRad: halfDiagonalFovRad(focalMm, sensor),
    infinityCoc,
    vignetting,
    distortion,
    diffraction,
    ev100,
    exposureScale,
  };
}
