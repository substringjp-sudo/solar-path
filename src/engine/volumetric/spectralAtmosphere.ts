/**
 * spectralAtmosphere.ts — 대기 표를 **파장 15개**로 미리 계산합니다(문서 §128, 2026-10-05).
 *
 * Bruneton 원 모형의 "휘도를 미리 계산" 방식 그대로입니다(model.cc Model::Init, num_precomputed_wavelengths = 15):
 * 360~830nm 를 15개 파장으로 나눠 셋씩 다섯 번 미리 계산하고, 매번 그 파장의 CIE 등색 함수 → sRGB 계수
 * (luminanceFromRadiance)로 바꿔 표에 **더합니다**. 표에는 휘도 ÷ 683 이 들어가므로 그리는 쪽의 하늘 환산 상수는
 * 683 입니다(`SPECTRAL_SKY_RADIANCE_TO_RELATIVE_LUMINANCE`). 해 직달빛은 `effectiveTransmittance`
 * (태양 분광 × 등색 함수 가중 평균 투과율)를 씁니다.
 */
import { AtmosphereParameters, type NativeAtmosphereLutGenerator } from '../atmosphere';
import { Matrix3, Vector3 } from 'three';
import { OZONE_APP_SCALE } from '../../utils/weather/atmosphere';
import { CIE_2DEG, OZONE_CROSS_SECTION, SOLAR_IRRADIANCE, XYZ_TO_SRGB } from './spectralTables';

const LAMBDA_MIN = 360, LAMBDA_MAX = 830;
/** 미리 계산할 파장 수(Bruneton 데모의 PRECOMPUTED 와 같음). 3의 배수. */
export const SPECTRAL_WAVELENGTHS = 15;
export const MAX_LUMINOUS_EFFICACY = 683;
/** 상대 휘도 기준(해의 단위 복사휘도 → 휘도) — AtmosphereParameters 생성자와 같은 식. */
const SUN_LUMINANCE = new Vector3(0.2126, 0.7152, 0.0722).dot(new AtmosphereParameters().sunRadianceToLuminance);
/**
 * 표에 값을 키워 저장하는 배율. 16비트 소수(웹 · float 필터링이 없는 기기)는 6e-8 아래를 0 으로 잘라, 해 −7° 아래에서 위쪽 하늘이
 * 파랑부터 사라져 새까매졌음(2026-12-23). 하늘빛은 해 분광에 비례하므로 해를 키워 계산하고, 읽는 상수에서 같은 배율로 나눕니다.
 * 실측 최댓값: 중간 표 한 자리 수, 최종 표 308 → 16비트 상한 65504 안. 2 의 거듭제곱이라 32비트 표의 값은 그대로입니다.
 */
const DELTA_GAIN = 4096, TABLE_GAIN = 128;
/** 분광 표일 때의 하늘 환산 상수(상대, 표 배율 포함). 3파장일 때는 (1.52, 0.94, 0.86) 입니다. */
export const SPECTRAL_SKY_RADIANCE_TO_RELATIVE_LUMINANCE = MAX_LUMINOUS_EFFICACY / SUN_LUMINANCE / TABLE_GAIN;

/** 10nm 표(360~830nm) 선형 보간 — Bruneton Interpolate 와 같음. */
function table10(t: number[], lambda: number): number {
  const x = (lambda - LAMBDA_MIN) / 10;
  if (x <= 0) return t[0];
  if (x >= t.length - 1) return t[t.length - 1];
  const i = Math.floor(x), u = x - i;
  return t[i] * (1 - u) + t[i + 1] * u;
}
/** CIE 등색 함수(5nm 표) 선형 보간 — c = 1 x̄, 2 ȳ, 3 z̄. Bruneton CieColorMatchingFunctionTableValue 와 같음. */
function cmf(lambda: number, c: 1 | 2 | 3): number {
  if (lambda <= LAMBDA_MIN || lambda >= LAMBDA_MAX) return 0;
  const x = (lambda - LAMBDA_MIN) / 5, row = Math.floor(x), u = x - row;
  return CIE_2DEG[4 * row + c] * (1 - u) + CIE_2DEG[4 * (row + 1) + c] * u;
}
/** 파장 λ 의 분광 복사휘도 1 이 sRGB 채널 k 에 보태는 몫(× dλ, 683 은 뺌) — Model::Init 의 coeff. */
function srgbCoeff(lambda: number, k: number, dlambda: number): number {
  const x = cmf(lambda, 1), y = cmf(lambda, 2), z = cmf(lambda, 3);
  return (XYZ_TO_SRGB[3 * k] * x + XYZ_TO_SRGB[3 * k + 1] * y + XYZ_TO_SRGB[3 * k + 2] * z) * dlambda;
}

/** 오존 최대 수밀도(m⁻³): 300 돕슨 ÷ 밀도 단면 적분 15km — demo.cc kMaxOzoneNumberDensity. */
const MAX_OZONE_NUMBER_DENSITY = (300 * OZONE_APP_SCALE * 2.687e20) / 15000;   // 300 DU × 앱 배율(§23)
/**
 * 파장 셋의 대기 값(길이 단위 = km). 기본값이 바로 이 식의 680·550·440nm 값입니다
 * (레일리 5.802e-3 · 오존 6.5e-4/km 등) — 에어로졸·지면 반사·밀도 단면은 파장과 무관해 그대로 둡니다.
 */
export function spectralParameters(lambdas: readonly [number, number, number]): AtmosphereParameters {
  const p = new AtmosphereParameters();
  const at = (f: (l: number) => number) => new Vector3(f(lambdas[0]), f(lambdas[1]), f(lambdas[2]));
  p.solarIrradiance.copy(at(l => table10(SOLAR_IRRADIANCE, l)));
  p.rayleighScattering.copy(at(l => 1.24062e-6 * Math.pow(l * 1e-3, -4) * 1000));
  p.absorptionExtinction.copy(at(l => MAX_OZONE_NUMBER_DENSITY * table10(OZONE_CROSS_SECTION, l) * 1000));
  return p;
}

export interface SpectralBatch {
  lambdas: [number, number, number];
  params: AtmosphereParameters;
  /** 이 파장 셋의 복사휘도(×DELTA_GAIN) → sRGB 휘도 ÷ 683(×TABLE_GAIN) */
  luminanceFromRadiance: Matrix3;
  /** 유효 투과율 가중치: 행 k = 채널 k 에 이 파장 셋의 투과율이 보태는 몫(모든 묶음 합 = 1) */
  transmittanceWeights: Matrix3;
}

export function spectralBatches(n: number = SPECTRAL_WAVELENGTHS): SpectralBatch[] {
  const iters = Math.ceil(n / 3), dl = (LAMBDA_MAX - LAMBDA_MIN) / (3 * iters);
  const all: number[] = [];
  for (let i = 0; i < 3 * iters; i++) all.push(LAMBDA_MIN + (i + 0.5) * dl);
  // 유효 투과율: T_k = Σ E(λ)·c_k(λ)·T(λ) ÷ Σ E(λ)·c_k(λ) — 해 직달빛(태양 분광)을 sRGB 로 적분한 가중치.
  const norm = [0, 1, 2].map(k => all.reduce((s, l) => s + table10(SOLAR_IRRADIANCE, l) * srgbCoeff(l, k, dl), 0));
  const out: SpectralBatch[] = [];
  for (let i = 0; i < iters; i++) {
    const L = [all[3 * i], all[3 * i + 1], all[3 * i + 2]] as [number, number, number];
    const c = (j: number, k: number) => srgbCoeff(L[j], k, dl);
    const w = (j: number, k: number) => (table10(SOLAR_IRRADIANCE, L[j]) * c(j, k)) / norm[k];
    const params = spectralParameters(L);
    params.solarIrradiance.multiplyScalar(DELTA_GAIN);
    out.push({
      lambdas: L,
      params,
      luminanceFromRadiance: new Matrix3().set(c(0, 0), c(1, 0), c(2, 0), c(0, 1), c(1, 1), c(2, 1), c(0, 2), c(1, 2), c(2, 2)).multiplyScalar(TABLE_GAIN / DELTA_GAIN),
      transmittanceWeights: new Matrix3().set(w(0, 0), w(1, 0), w(2, 0), w(0, 1), w(1, 1), w(2, 1), w(0, 2), w(1, 2), w(2, 2)),
    });
  }
  return out;
}

/** 그리는 쪽 대기 값: 분광 표면 하늘 환산 상수만 683(상대)로. 해 쪽 상수·나머지는 기본. */
export function renderAtmosphere(spectral: boolean): AtmosphereParameters {
  const p = new AtmosphereParameters();
  if (spectral) p.skyRadianceToRelativeLuminance.setScalar(SPECTRAL_SKY_RADIANCE_TO_RELATIVE_LUMINANCE);
  return p;
}

/**
 * 자체 LUT 생성기를 15파장 분광 미리 계산 모드로 설정합니다(`update()` 호출 전 한 번).
 * effectiveTransmittance: 투과율 표를 680·550·440nm 대신 태양 분광 × 등색 함수 가중 평균으로 계산.
 */
export function patchSpectralGenerator(
  gen: NativeAtmosphereLutGenerator,
  opts: { effectiveTransmittance?: boolean } = {},
): boolean {
  gen.spectralBatches = spectralBatches();
  gen.effectiveTransmittance = Boolean(opts.effectiveTransmittance);
  return true;
}
