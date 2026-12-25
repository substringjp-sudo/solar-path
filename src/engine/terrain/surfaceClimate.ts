/**
 * src/engine/terrain/surfaceClimate.ts — 날짜 · 위치 · 관측으로 지표 상태(적설 · 젖음 · 계절 · 생물군계)를 정하고
 * 지형 · 먼 지평선 · 건물 uniform 에 쓰는 한 곳.
 *
 * 전에는 연결 코드(SkyScene3D/skySurfaceUniforms)가 눈 상태 · 젖음 · 계절 위상 · 생물군계를 계산해
 * 같은 uniform 묶음에 직접 썼습니다. 지표 날씨를 성장 시뮬(강수 · 기온)에서 받게 바꿀 때 바꿀 자리가 한 곳이 되도록
 * 계산(`computeSurfaceClimate`)과 쓰기(`applySurfaceClimate`)를 엔진으로 모았습니다.
 */
import type * as THREE from 'three';
import { computeSeasonalSnowState, computeSurfaceRainWetness } from '../scene/SkyScene3DHelpers';
import { metarTimeWeight } from '../../utils/weather/metarRing';
import { computeBiomeProfile, type BiomeProfile } from './biomeProfile';

type SnowArgs = Parameters<typeof computeSeasonalSnowState>[0];
type SnowState = ReturnType<typeof computeSeasonalSnowState>;

export interface SurfaceClimate {
  snow: SnowState;
  rainWetness: number;
  seasonPhase: number;
  temperateFactor: number;
  biome: BiomeProfile;
}

export function computeSurfaceClimate(a: { date: Date; latitude: number; longitude: number; obsElevM: number; obs: SnowArgs['obs']; metar?: (NonNullable<SnowArgs['metar']> & { timeMs?: number }) | null }): SurfaceClimate {
  // 지금 보고를 다른 시각의 땅에 쓰지 않게 — 보고 시각에서 멀면(4 시간) 예보만.
  const metar = a.metar && metarTimeWeight((a.date.getTime() - (a.metar.timeMs ?? a.date.getTime())) / 60_000) > 0 ? a.metar : null;
  const snow = computeSeasonalSnowState({ date: a.date, latitude: a.latitude, longitude: a.longitude, obsElevM: a.obsElevM, obs: a.obs, metar });
  const rainWetness = computeSurfaceRainWetness({ obs: a.obs, metar, snowCover: snow.snowCover });
  const startOfYear = Date.UTC(a.date.getUTCFullYear(), 0, 1);
  const dayOfYear = (a.date.getTime() - startOfYear) / 86_400_000;
  const seasonPhase = (((dayOfYear / 365.25) + (a.latitude < 0 ? 0.5 : 0)) % 1 + 1) % 1;
  const temperateFactor = Math.max(0, Math.min(1, (Math.abs(a.latitude) - 18) / 20));
  return { snow, rainWetness, seasonPhase, temperateFactor, biome: computeBiomeProfile(a.latitude, a.longitude) };
}

/** uniform 묶음에 지표 상태를 씁니다(없는 uniform 은 건너뜀). */
export function applySurfaceClimate(u: Record<string, { value: any }>, c: SurfaceClimate): void {
  if (u.uSnowCover) u.uSnowCover.value = c.snow.snowCover;
  if (u.uRainWetness) u.uRainWetness.value = c.rainWetness;
  if (u.uSnowLineM) u.uSnowLineM.value = c.snow.snowLineM;
  if (u.uSnowBeltM) u.uSnowBeltM.value = c.snow.snowBeltM;
  if (u.uSnowLatSign) u.uSnowLatSign.value = c.snow.latSign;
  if (u.uSeasonPhase) u.uSeasonPhase.value = c.seasonPhase;
  if (u.uTemperateFactor) u.uTemperateFactor.value = c.temperateFactor;
  if (u.uBiomeParams?.value) (u.uBiomeParams.value as THREE.Vector4).set(c.biome.aridity, c.biome.volcanic, c.biome.tropical, c.biome.boreal);
}

/** 구름 패스 셰이더가 지표 반사광에 암묵적으로 쓰는 알베도(`customCloudPass` 의 0.14). `groundBounceScale = 평균 알베도 / 이 값`. */
export const CLOUD_PASS_REF_ALBEDO = 0.14;

/**
 * 관측점 둘레 지표의 평균 알베도(스칼라, 샘플러 0개). 생물군계 기본값에 적설(신설 ≈0.8) · 젖음(젖으면 어두워짐)을 섞습니다.
 * 실험(`skySettings.groundBounceAlbedo`, 기본 끔) — 켜면 눈 덮인 땅 위 구름 아랫면이 밝아지고 젖은 숲 위는 어두워집니다.
 */
export function meanGroundAlbedo(c: SurfaceClimate): number {
  const b = c.biome;
  let a = 0.14;
  a += (0.30 - a) * b.aridity * 0.8;      // 사막 · 건조
  a += (0.08 - a) * b.volcanic * 0.6;     // 현무암
  a += (0.11 - a) * b.tropical * 0.7;     // 우림
  a += (0.10 - a) * b.boreal * 0.6;       // 타이가
  a *= 1 - 0.25 * c.rainWetness;          // 젖으면 어두워짐
  a += (0.80 - a) * Math.min(1, c.snow.snowCover / 0.6);
  return Math.max(0.04, Math.min(0.85, a));
}
