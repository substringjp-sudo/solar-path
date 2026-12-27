/**
 * cloudWeather.ts — 구름을 만들 때 쓰는 날씨 값의 **유일한 자리**(2026-12-26). 앱(WebGL2)과 WebGPU 엔진의 모든 단계가 여기 값을 읽습니다.
 *
 * 왜: 보정된 예보는 하나인데 단계마다 따로 해석했습니다 — 비는 P/0.1 · P/0.15 · P/0.25 · 1−e^(−P/0.25), 대류는 CAPE/500 · /600 · /1800,
 * 습도 기본값은 65 · 70 · 75, 운량은 자르기엔 예보값 · 세포와 바닥에는 올린 값.
 *
 * 순서: 관측 보정(observedWeather) → 여기(공기 · 운량) → 층 만들기 → 분포 → 빛. 뒤 단계는 날씨를 다시 해석하지 않습니다.
 */
import { effectiveCapeJkg, type ThermoInput } from './cloudPhysics';
import { OPTICS_RATIOS } from './opticsRatios';
import { overlapExponent } from '../../utils/weather/satelliteBias';
import { mesoMoistureOf } from '../../utils/weather/spatialThermoField';

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** 강수로 머리 위 기둥이 닫히는 정도(0~1). 1 − e^(−P/P0), P0 = 0.25 mm/h: 0.1 mm → 0.33, 0.5 → 0.86, 1 → 0.98. */
export const RAIN_CLOSE_MM = OPTICS_RATIOS.weather.rainCloseMm;
export function rainColumnClosure(precipMm: number | undefined): number {
  return fin(precipMm) ? 1 - Math.exp(-Math.max(0, precipMm) / RAIN_CLOSE_MM) : 0;
}

/** 대류 세기(0~1): 상승 속도 w = √(2·CAPE) 에 비례, CAPE 1800 J/kg(≈ 60 m/s 상한)에서 1. CIN 억제 반영. CAPE 가 없으면 0. */
export const CONVECTION_CAPE_REF = OPTICS_RATIOS.weather.convectionCapeRef;
export function convectionOf(capeJkg?: number | null, cinJkg?: number | null): number {
  return Math.min(1, Math.sqrt(effectiveCapeJkg(capeJkg, cinJkg) / CONVECTION_CAPE_REF));
}

/** 하루 대류 위상(0.25~0.95): 지방 태양시 15시에 가장 셈. */
export function convectionPhaseOf(date: Date, lon: number): number {
  const solarH = (((date.getUTCHours() + date.getUTCMinutes() / 60 + lon / 15) % 24) + 24) % 24;
  return 0.25 + 0.7 * Math.exp(-(((solarH - 15) / 4.2) ** 2));
}

/** 기온 · 이슬점 → 상대습도(%), Magnus. */
const rhFromDew = (t: number, td: number) => 100 * Math.exp((17.62 * td) / (243.12 + td) - (17.62 * t) / (243.12 + t));

/** 지면 습도 기본값(%) — 습도 · 이슬점 · 단면이 모두 없을 때만. */
const RH_DEFAULT = 70;

/** 높이 zM(해발 m)의 상대습도(%): 기압면 단면을 선형 보간, 단면 밖은 가장 가까운 면(아래쪽은 지면 값과 견줘 큰 쪽). */
export function rhAtPct(zM: number, th?: ThermoInput | null): number {
  const surf = fin(th?.rhSurfPct) ? th!.rhSurfPct! : fin(th?.t2mC) && fin(th?.td2mC) ? Math.min(100, rhFromDew(th!.t2mC!, th!.td2mC!)) : null;
  const rl = (th?.rhLevels ?? []).filter((q) => fin(q.zM) && fin(q.rhPct)).sort((p, q) => p.zM - q.zM);
  if (!rl.length) return surf ?? RH_DEFAULT;
  if (zM <= rl[0].zM) return Math.max(rl[0].rhPct, surf ?? 0);
  for (let i = 1; i < rl.length; i++) {
    if (zM > rl[i].zM) continue;
    const f = (zM - rl[i - 1].zM) / Math.max(1, rl[i].zM - rl[i - 1].zM);
    return rl[i - 1].rhPct * (1 - f) + rl[i].rhPct * f;
  }
  return rl[rl.length - 1].rhPct;
}

export interface CloudAir {
  /** 비로 닫히는 정도 */
  rainClose: number;
  /** 대류 세기 */
  convection: number;
  /** 지면 상대습도(%) */
  rhSurfPct: number;
  /** 지면 공기의 포화에 가까운 정도(0~1): 상대습도 76 → 97 % */
  saturation: number;
  /** 하층 기둥의 수증기 양(0~1) — 공간 열역학장(qMeso)과 같은 식 */
  moisture: number;
}

/** 관측점 공기의 값 묶음. 입력은 `thermoOf` 가 준 열역학 하나. */
export function cloudAirOf(th?: ThermoInput | null): CloudAir {
  const rhSurfPct = rhAtPct(th?.groundM ?? 0, th);
  const s = clamp((rhSurfPct - 76) / 21, 0, 1);
  return {
    rainClose: rainColumnClosure(th?.precipMm),
    convection: convectionOf(th?.capeJkg, th?.cinJkg),
    rhSurfPct,
    saturation: s * s * (3 - 2 * s),
    // 925 · 850 · 700 hPa 의 표준 높이.
    moisture: mesoMoistureOf(rhSurfPct, rhAtPct(760, th), rhAtPct(1460, th), rhAtPct(3010, th)),
  };
}

export interface CoverInput { low?: number; mid?: number; high?: number; total?: number; precipitation?: number; capeJkg?: number; cinJkg?: number }
/** 비로 닫힌 하늘의 최대 덮임(로그 식이 무한대가 되지 않게). */
const CLOSED = 0.99;
const frac = (pct: number | undefined) => (fin(pct) ? clamp(pct / 100, 0, 1) : 0);

/**
 * 층별로 **그릴 운량**(0~1) — 관측점 층과 둘레 고리가 같은 식을 씁니다. 예보 운량을 그대로 두고, 근거가 있을 때만 올립니다.
 *  1. 층을 무작위로 겹친 덮임보다 예보 총운량이 크면(겹침 지수 > 1), 모든 층의 빈틈을 같은 지수로 줄여 총운량에 맞춤(`overlapExponent`).
 *     실제 예보 5,520 지점 가운데 78 % 는 지수 1 이하(그대로).
 *  2. 비가 내리는 자리 위에는 비구름이 있음: 저 · 중층의 빈틈을 (1 − 비로 닫히는 정도)배로. 대류성 비(소나기)는 틈이 있으므로 대류 세기만큼 덜.
 *     예보에 저 · 중층 구름이 거의 없으면(10 % 아래) 비와 구름 자료가 서로 어긋난 것이므로 그만큼 덜.
 * `keep` 은 중층 습도 거르기 뒤 남은 비, `highFrac` 은 상층 가닥 보강을 거친 상층 운량.
 */
export function drawnCoversOf(q: CoverInput, highFrac = frac(q.high), keep = 1): { low: number; mid: number; high: number } {
  const low = frac(q.low), mid0 = frac(q.mid), mid = mid0 * keep;
  const kTotal = Math.max(1, overlapExponent(100 * low, 100 * mid0, 100 * frac(q.high), q.total));
  const gapLM = (1 - low) * (1 - mid);
  const close = rainColumnClosure(q.precipitation) * (1 - convectionOf(q.capeJkg, q.cinJkg)) * Math.min(1, (1 - gapLM) / 0.1);
  const kRain = close > 0 && gapLM > 1 - CLOSED ? Math.log(Math.max(gapLM * (1 - close), 1 - CLOSED)) / Math.log(gapLM) : 1;
  const up = (c: number, k: number) => (c >= 1 ? 1 : 1 - Math.pow(1 - c, k));
  const k = Math.max(kTotal, kRain);
  return { low: up(low, k), mid: up(mid, k), high: up(highFrac, kTotal) };
}
