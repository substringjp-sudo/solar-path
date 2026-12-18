/**
 * atmosphereParameters.ts — Bruneton (2017) 대기 물리 상수 및 LUT 차원 정의.
 * 길이 단위 = km (METER_TO_LENGTH_UNIT = 0.001).
 */
import { Uniform, Vector3 } from 'three';
import { OZONE_APP_SCALE } from '../../utils/weather/atmosphere';

export const METER_TO_LENGTH_UNIT = 0.001;

export const TRANSMITTANCE_TEXTURE_WIDTH = 256;
export const TRANSMITTANCE_TEXTURE_HEIGHT = 64;

export const SCATTERING_TEXTURE_R_SIZE = 32;
export const SCATTERING_TEXTURE_MU_SIZE = 128;
export const SCATTERING_TEXTURE_MU_S_SIZE = 32;
export const SCATTERING_TEXTURE_NU_SIZE = 8;

export const IRRADIANCE_TEXTURE_WIDTH = 64;
export const IRRADIANCE_TEXTURE_HEIGHT = 16;

export interface DensityProfileLayer {
  width: number;
  expTerm: number;
  expScale: number;
  linearTerm: number;
  constantTerm: number;
}

export interface DensityProfile {
  layers: [DensityProfileLayer, DensityProfileLayer];
}

export interface AtmosphereParametersUniformValue {
  solar_irradiance: Vector3;
  sun_angular_radius: number;
  bottom_radius: number;
  top_radius: number;
  rayleigh_density: {
    layers: Array<{
      width: number;
      exp_term: number;
      exp_scale: number;
      linear_term: number;
      constant_term: number;
    }>;
  };
  rayleigh_scattering: Vector3;
  mie_density: {
    layers: Array<{
      width: number;
      exp_term: number;
      exp_scale: number;
      linear_term: number;
      constant_term: number;
    }>;
  };
  mie_scattering: Vector3;
  mie_extinction: Vector3;
  mie_phase_function_g: number;
  absorption_density: {
    layers: Array<{
      width: number;
      exp_term: number;
      exp_scale: number;
      linear_term: number;
      constant_term: number;
    }>;
  };
  absorption_extinction: Vector3;
  ground_albedo: Vector3;
  mu_s_min: number;
}

function toGlslProfile(p: DensityProfile) {
  return {
    layers: p.layers.map(l => ({
      width: l.width,
      exp_term: l.expTerm,
      exp_scale: l.expScale,
      linear_term: l.linearTerm,
      constant_term: l.constantTerm,
    })),
  };
}

/**
 * Bruneton (2017) 표준 지구 대기 파라미터 (680 · 550 · 440 nm 기준, 길이 단위 = km).
 */
export class AtmosphereParameters {
  static readonly DEFAULT = new AtmosphereParameters();

  /** 태양 대기권 외 분광 복사조도 (W / m² / nm) at 680, 550, 440 nm */
  solarIrradiance = new Vector3(1.474, 1.8504, 1.91198);
  /** 태양 각반지름 (rad, 약 0.268°) */
  sunAngularRadius = 0.004675;
  /** 대기 바닥 반지름 (km) */
  bottomRadius = 6360.0;
  /** 대기 꼭대기 반지름 (km) */
  topRadius = 6420.0;
  /** 대기 바닥 반지름 (m). 고도 보정·구름 패스처럼 미터 단위를 받는 곳은 반드시 이쪽을 씁니다(legacy 시절 bottomRadius 는 m 였음). */
  get bottomRadiusM(): number { return this.bottomRadius / METER_TO_LENGTH_UNIT; }
  /** 대기 꼭대기 반지름 (m). */
  get topRadiusM(): number { return this.topRadius / METER_TO_LENGTH_UNIT; }

  /** 레일리 밀도 프로파일 (스케일 높이 8 km) */
  rayleighDensity: DensityProfile = {
    layers: [
      { width: 0, expTerm: 0, expScale: 0, linearTerm: 0, constantTerm: 0 },
      { width: 0, expTerm: 1, expScale: -1 / 8.0, linearTerm: 0, constantTerm: 0 },
    ],
  };
  /** 레일리 산란 계수 (km⁻¹) at 680, 550, 440 nm */
  rayleighScattering = new Vector3(0.005802, 0.013558, 0.0331);

  /** 미(에어로졸) 밀도 프로파일 (스케일 높이 1.2 km) */
  mieDensity: DensityProfile = {
    layers: [
      { width: 0, expTerm: 0, expScale: 0, linearTerm: 0, constantTerm: 0 },
      { width: 0, expTerm: 1, expScale: -1 / 1.2, linearTerm: 0, constantTerm: 0 },
    ],
  };
  /** 미 산란 계수 (km⁻¹) */
  mieScattering = new Vector3(0.003996, 0.003996, 0.003996);
  /** 미 소광 계수 (km⁻¹) */
  mieExtinction = new Vector3(0.00444, 0.00444, 0.00444);
  /** 미 위상 함수 비대칭도 g */
  miePhaseFunctionG = 0.8;

  /** 오존 흡수 밀도 프로파일 (10~40 km 삼각 분포, 25 km 정점) */
  absorptionDensity: DensityProfile = {
    layers: [
      { width: 25.0, expTerm: 0, expScale: 0, linearTerm: 1 / 15.0, constantTerm: -2 / 3.0 },
      { width: 0, expTerm: 0, expScale: 0, linearTerm: -1 / 15.0, constantTerm: 8 / 3.0 },
    ],
  };
  /** 오존 흡수 소광 계수 (km⁻¹) at 680, 550, 440 nm */
  absorptionExtinction = new Vector3(0.00065, 0.001881, 0.000085).multiplyScalar(OZONE_APP_SCALE);

  /** 평균 지표 알베도 */
  groundAlbedo = new Vector3(0.1, 0.1, 0.1);
  /** LUT 에 저장할 최소 태양 천정각 코사인 (110°, 지평선 아래 20° — 구면 대기 단일산란 한계 -15.9° 및 천문박명 -18° 포함) */
  muSMin = Math.cos((110 * Math.PI) / 180);

  /**
   * 3파장(680·550·440nm) 복사휘도 → 절대 휘도(cd/m²) 환산 상수 (Bruneton demo.cc).
   */
  sunRadianceToLuminance = new Vector3(98242.786222, 69954.398112, 66475.012354);
  skyRadianceToLuminance = new Vector3(114974.916437, 71305.954816, 65310.548555);

  /** 상대 휘도 단위 환산 상수 (태양 Y=1 기준 정규화). */
  sunRadianceToRelativeLuminance: Vector3;
  skyRadianceToRelativeLuminance: Vector3;

  constructor() {
    const sunLum =
      0.2126 * this.sunRadianceToLuminance.x +
      0.7152 * this.sunRadianceToLuminance.y +
      0.0722 * this.sunRadianceToLuminance.z;
    this.sunRadianceToRelativeLuminance = this.sunRadianceToLuminance.clone().divideScalar(sunLum);
    this.skyRadianceToRelativeLuminance = this.skyRadianceToLuminance.clone().divideScalar(sunLum);
  }

  toUniform(): Uniform<AtmosphereParametersUniformValue> {
    return new Uniform({
      solar_irradiance: this.solarIrradiance.clone(),
      sun_angular_radius: this.sunAngularRadius,
      bottom_radius: this.bottomRadius,
      top_radius: this.topRadius,
      rayleigh_density: toGlslProfile(this.rayleighDensity),
      rayleigh_scattering: this.rayleighScattering.clone(),
      mie_density: toGlslProfile(this.mieDensity),
      mie_scattering: this.mieScattering.clone(),
      mie_extinction: this.mieExtinction.clone(),
      mie_phase_function_g: this.miePhaseFunctionG,
      absorption_density: toGlslProfile(this.absorptionDensity),
      absorption_extinction: this.absorptionExtinction.clone(),
      ground_albedo: this.groundAlbedo.clone(),
      mu_s_min: this.muSMin,
    });
  }
}
