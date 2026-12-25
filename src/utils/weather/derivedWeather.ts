/**
 * derivedWeather.ts — 보정된 날씨에서 **뽑아 쓰는 값**의 유일한 자리(2026-12-25).
 *
 * 왜: 보정을 한곳으로 옮긴 뒤에도 같은 자료에서 뽑는 값이 화면마다 달랐습니다. 공기 탁도는 하늘 · 땅이 입자 · 시정 · 안개를 합친 값을,
 * 노을 점수 · 별 · 카메라는 예보 AOD 를 썼고, 총운량 규칙과 '학습' 화면의 구름 종류도 그리는 것과 달랐습니다.
 *
 * 순서: 예보 → 관측 보정(`observedWeather`) → 여기. 입력은 `getInterpolatedWeather` 가 준 값을 그대로 넣으세요.
 * 받은 원자료를 **그대로 보여 주는** 화면(원자료 표)만 `aod550` 을 직접 읽습니다(`tools/audit/verify-observed-weather.js` 가 지킴).
 */
import { classifyGenus } from './cloudGenusForecast';
import type { ProfileLevel } from './cloudProfile';
import { withObservedBases } from './deckBaseObs';
import { aerosolOpticsFromObs } from './sunVisibility';
import { PROFILE_LEVELS } from './weather';
import type { CloudData } from './weatherTypes';

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const smooth01 = (v: number, e0: number, e1: number) => { const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/**
 * 총운량(%) — 모델 총운량(보정 반영)이 있으면 그것, 없으면 층 가운데 가장 큰 값(총운량의 하한). 값이 하나도 없으면 null(모름).
 */
export function totalCoverOf(o: { low?: number; mid?: number; high?: number; total?: number } | null | undefined): number | null {
  if (!o) return null;
  const layers = [o.low, o.mid, o.high].filter(fin);
  const v = fin(o.total) ? o.total : layers.length ? Math.max(...layers) : null;
  return v == null ? null : Math.max(0, Math.min(100, v));
}

/**
 * 공기 탁도(550 nm 광학두께) — 하늘 · 땅이 쓰는 값(`aerosolOpticsFromObs`: 모형 AOD · 입자 · 습도 · 예보와 공항 시정 · 땅 안개)과 같음.
 * 자료가 모자라 그 식이 값을 못 내면 모형 AOD, 그것도 없으면 undefined(부르는 쪽의 시정 · 표준 대기 규칙).
 */
export function effectiveAodOf(o: Parameters<typeof aerosolOpticsFromObs>[0] | null | undefined): number | undefined {
  if (!o) return undefined;
  return aerosolOpticsFromObs(o)?.aod ?? (fin(o.aod550) ? o.aod550 : undefined);
}

/** CloudData 의 기압면 단면 → ProfileLevel[] (PROFILE_LEVELS 순서) */
export function profileOf(obs: CloudData): ProfileLevel[] {
  const hs = obs.profileHeightM, cs = obs.profileCoverPct;
  if (!hs || !cs) return [];
  const out: ProfileLevel[] = [];
  for (let i = 0; i < Math.min(hs.length, cs.length, PROFILE_LEVELS.length); i++) {
    if (Number.isFinite(hs[i]) && Number.isFinite(cs[i])) out.push({ pressureHPa: PROFILE_LEVELS[i], heightM: hs[i], coverPct: cs[i] });
  }
  return out.sort((a, b) => a.heightM - b.heightM);
}

/** 대류 구름을 낮 것으로 보는 정도(0~1) — 해 고도 −4.5° 아래 0, 1.5° 위 1. */
export const cloudDayWeight = (sunAltDeg: number): number => smooth01(sunAltDeg, -4.5, 1.5);

/**
 * 층별 구름 종류와 덱 높이 — 그리는 것과 화면에 이름 붙이는 것이 같은 값. 덱 밑면은 METAR 층별 밑면 쪽으로(deckBaseObs).
 * `minCoverPct` 는 그리기용: 옅은 운량도 종류를 정하려고 분류 입력에만 바닥을 둡니다.
 */
export function genusForecastOf(obs: CloudData, groundM: number, sunAltDeg: number, minCoverPct = 0) {
  return withObservedBases(classifyGenus({
    low: Math.max(obs.low, minCoverPct), mid: Math.max(obs.mid, minCoverPct), high: Math.max(obs.high, minCoverPct),
    profile: profileOf(obs), groundM,
    precipitationMm: obs.precipitation, humidityPct: obs.humidity,
    dayWeight: cloudDayWeight(sunAltDeg),
  }), obs);
}
