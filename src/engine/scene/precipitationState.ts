/**
 * precipitationState.ts — 비 · 눈이 보이는 세기 · 비/눈 비율 · 지표 바람. 앱 입자(PrecipitationField)와 Windows 화면(WebGPU)이 같이 읽습니다.
 */
import { snowFractionOf } from '../../utils/weather/precipPhase';

export const PRECIP_MIN_MM_H = 0.05;
export const PRECIP_MAX_PARTICLES = 1400;
/** 떨어지는 속도(m/s) */
export const RAIN_FALL_MPS = 10.5;
export const SNOW_FALL_MPS = 1.35;
const SURFACE_WIND_SCALE = 0.45;
const MAX_SURFACE_WIND_MPS = 14.0;

export interface PrecipitationWeatherInput {
  precipitation?: number | null;
  snowfallCm?: number | null;
  t2mC?: number | null;
  td2mC?: number | null;
  freezingLevelM?: number | null;
  windULow?: number | null;
  windVLow?: number | null;
  gustKmh?: number | null;
  lowDeckBaseKm?: number | null;
  layerAltLowKm?: number | null;
}

export interface PrecipitationState {
  active: boolean;
  /** 0..1 overall visual intensity */
  intensity: number;
  /** 0 = pure rain, 0.5 = sleet/mixed, 1 = pure snow */
  snowFrac: number;
  /** Effective precipitation rate (mm/h equivalent) */
  rateMmH: number;
  /** Near-surface horizontal wind in Three.js world (+X East, +Z South), m/s */
  windX: number;
  windZ: number;
  /** Altitude / cloud-base visibility fade (0..1) */
  altFade: number;
  /** Active instanced particle count */
  particleCount: number;
}

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const fin = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

/**
 * 기상 관측/예보 + 관측 고도로부터 강수 활성 여부, 강도, 비/진눈깨비/눈 비율, 지표 바람을 계산합니다.
 * liveScene.ts::hazeFromObs 와 같은 비/눈 비율(precipPhase)을 써 파티클과 시정 연무가 일치합니다.
 */
export function computePrecipitationState(
  obs: PrecipitationWeatherInput | null | undefined,
  altitudeM: number,
  observerElevM: number,
  maxParticles: number = PRECIP_MAX_PARTICLES,
): PrecipitationState {
  const precipMmH = obs && fin(obs.precipitation) ? Math.max(0, obs.precipitation) : 0;
  const snowfallCmH = obs && fin(obs.snowfallCm) ? Math.max(0, obs.snowfallCm) : 0;
  const rateMmH = Math.max(precipMmH, snowfallCmH);

  // 고도 감쇠: 상공 상승(우주 전환) 및 저층 운저(cloud base) 위에서는 강수 소멸
  const alt = Math.max(0, Number.isFinite(altitudeM) ? altitudeM : 1.6);
  const elev = Number.isFinite(observerElevM) ? observerElevM : 0;
  let altFade = 1 - smoothstep(120, 420, alt);
  const baseKm = obs && fin(obs.lowDeckBaseKm) ? obs.lowDeckBaseKm : (obs && fin(obs.layerAltLowKm) ? obs.layerAltLowKm - 0.3 : null);
  if (baseKm != null) {
    const cloudBaseAglM = Math.max(180, baseKm * 1000 - elev);
    altFade *= 1 - smoothstep(cloudBaseAglM - 80, cloudBaseAglM + 40, alt);
  }

  if (rateMmH < PRECIP_MIN_MM_H || altFade <= 0.01) {
    return { active: false, intensity: 0, snowFrac: 0, rateMmH, windX: 0, windZ: 0, altFade: 0, particleCount: 0 };
  }

  const snowFrac = snowFractionOf(obs, elev, alt);

  // 저층 바람(동/북 km/h) → Three.js 월드 지표풍(+X 동, +Z 남, m/s)
  const uMps = obs && fin(obs.windULow) ? (obs.windULow / 3.6) * SURFACE_WIND_SCALE : 0;
  const vMps = obs && fin(obs.windVLow) ? (obs.windVLow / 3.6) * SURFACE_WIND_SCALE : 0;
  const wMag = Math.hypot(uMps, vMps);
  const wScale = wMag > MAX_SURFACE_WIND_MPS ? MAX_SURFACE_WIND_MPS / wMag : 1;
  const windX = uMps * wScale;
  const windZ = -vMps * wScale;

  const rawIntensity = clamp(Math.pow(rateMmH / 6.0, 0.55), 0.14, 1.0);
  const intensity = rawIntensity * altFade;
  const particleCount = Math.max(1, Math.min(maxParticles, Math.round(intensity * maxParticles)));

  return { active: true, intensity, snowFrac, rateMmH, windX, windZ, altFade, particleCount };
}
