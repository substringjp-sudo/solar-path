/**
 * clearSkyVeto.ts — 주간 위성 DNI · 유인 METAR SKC / CLR+IR 합동 쾌청 확정(Clear-Sky Veto) 및
 * 로짓 동화 잔여 꼬리(0~7%) 시각적 데드존 정리.
 *
 * 추가 API 호출 없이 이미 수신한 관측(위성 직달일사, METAR, Himawari 적외)의 결합 규칙으로
 * "실제 창밖은 구름 한 점 없는데 예보 잡음으로 구름이 조금 그려지는" 오차를 줄입니다.
 */
import type { CloudData } from './weatherTypes';
import type { MetarObs } from './metar';
import { sunPosition } from '../astronomy/solarPosition';
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';

/** `dataAssimilation.ts` 의 `ObsTerm` 과 구조적으로 동일한 최소 인터페이스(순환 import 방지). */
export interface VetoObsTerm {
  yLogit: number;
  precision: number;
  sigmaU: number;
  label: string;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * 1시간 평균 맑은 하늘 직달일사량(DNI, W/m²) 간이 추정.
 * `endMs` 까지 직전 1시간을 5개 구간으로 평균해 시간평균 위성 DNI 와 분모를 맞춥니다.
 */
export function clearSkyDNIMean(endMs: number, sinAltAt: (ms: number) => number): number {
  let sum = 0;
  for (let i = 0; i < 5; i++) {
    const ms = endMs - ((i + 0.5) / 5) * 3600_000;
    const s = sinAltAt(ms);
    if (s > 0.05) sum += 1000 * Math.exp(-0.14 / s);
  }
  return sum / 5;
}

export interface ClearSkyVetoArgs {
  obs: CloudData;
  sceneMs: number;
  lat: number;
  lon: number;
  sunAltDeg: number;
  stations: readonly MetarObs[];
  extraTerms?: {
    low: readonly VetoObsTerm[];
    mid: readonly VetoObsTerm[];
    high: readonly VetoObsTerm[];
  } | null;
  lowTerms: VetoObsTerm[];
  midTerms: VetoObsTerm[];
  highTerms: VetoObsTerm[];
  pctToLogit: (pct: number) => number;
  sigmaPctToLogit: (sigmaFrac: number) => number;
}

export interface ClearSkyVetoResult {
  dniClearUsed: boolean;
  metarHighClear: boolean;
}

/**
 * 위성 직달일사(DNI) 및 유인 METAR SKC / CLR+IR 합동 쾌청 관측 항을 각 층 term 배열에 추가합니다.
 */
export function appendClearSkyVetoTerms(args: ClearSkyVetoArgs): ClearSkyVetoResult {
  const { obs, sceneMs, lat, lon, sunAltDeg, stations, extraTerms, lowTerms, midTerms, highTerms, pctToLogit, sigmaPctToLogit } = args;
  let dniClearUsed = false;
  let metarHighClear = false;
  const zeroLogit = pctToLogit(0);
  const irColdThreshold = pctToLogit(25);
  const irHasColdCloud = Boolean(
    extraTerms && (
      extraTerms.high.some(t => t.yLogit > irColdThreshold) ||
      extraTerms.mid.some(t => t.yLogit > irColdThreshold)
    ),
  );
  const irHighClear = Boolean(extraTerms?.high?.some(t => t.yLogit <= pctToLogit(5)));

  const CV = PIPELINE_THRESHOLDS.weather.clearSkyVeto;
  // A) 주간 위성 직달일사(DNI) 쾌청 확정: 태양고도·DNI비율·강수량을 0-기점 연속 램프로 결합해 경계 점프 제거
  const satDni = obs.satDirectNormalIrradiance;
  const sunW = smoothstep(CV.sunAltRampDeg[0], CV.sunAltRampDeg[1], sunAltDeg);
  const dryW = 1 - smoothstep(CV.precipFadeMm[0], CV.precipFadeMm[1], Math.max(0, obs.precipitation ?? 0));
  if (
    sunW > 0.01 &&
    dryW > 0.01 &&
    satDni != null &&
    Number.isFinite(satDni) &&
    !irHasColdCloud
  ) {
    const clearDni = clearSkyDNIMean(
      sceneMs + 30 * 60_000,
      ms => Math.sin(sunPosition(new Date(ms), lat, lon).altitude),
    );
    if (clearDni >= CV.clearDniMinWm2) {
      const ratio = satDni / clearDni;
      const ratioW = smoothstep(CV.ratioRamp[0], CV.ratioRamp[1], ratio);
      const w = ratioW * sunW * dryW;
      if (w > 0.01) {
        const sigmaU = sigmaPctToLogit(0.14);
        const prec = w / (sigmaU * sigmaU);
        const mk = (): VetoObsTerm => ({ yLogit: zeroLogit, precision: prec, sigmaU, label: 'SAT-DNI' });
        lowTerms.push(mk());
        midTerms.push(mk());
        highTerms.push(mk());
        dniClearUsed = true;
      }
    }
  }

  // B) 유인 METAR SKC(전 고도 쾌청) 또는 AUTO CLR/CAVOK + 위성 IR 상층 무구름 합동 판정
  for (const m of stations) {
    const dtH = Math.abs(sceneMs - m.timeMs) / 3600_000;
    if (dtH > CV.metarMaxDtH || m.distanceKm > CV.metarMaxDistKm) continue;
    const distW = Math.exp(-0.5 * (m.distanceKm / 45) ** 2) * Math.exp(-dtH / CV.metarMaxDtH);
    if (distW < CV.metarMinWeight) continue;

    if (m.fullSkyClear && m.layers.length === 0) {
      const sigmaU = sigmaPctToLogit(0.16);
      const prec = distW / (sigmaU * sigmaU);
      highTerms.push({ yLogit: zeroLogit, precision: prec, sigmaU, label: m.icao });
      metarHighClear = true;
    } else if (m.clearBelowM != null && m.layers.length === 0 && irHighClear) {
      const sigmaU = sigmaPctToLogit(0.22);
      const prec = (distW * 0.85) / (sigmaU * sigmaU);
      highTerms.push({ yLogit: zeroLogit, precision: prec, sigmaU, label: `${m.icao}+IR` });
      metarHighClear = true;
    }
  }

  return { dniClearUsed, metarHighClear };
}

/**
 * 시각적 쾌청 데드존: 인근 METAR 에 실제 구름층(FEW/SCT/BKN/OVC)이 없고 강수가 없을 때,
 * 로짓 평균이 남기는 0~6%(쾌청 신호 시 0~8%) 잔여 잡음을 부드럽게 0% 로 눌러 유령 구름을 제거합니다.
 */
export function applyClearDeadZone(
  out: CloudData,
  hasObservedCloudLayer: boolean,
  clearSignal: boolean,
): void {
  if (hasObservedCloudLayer) return;
  const CV = PIPELINE_THRESHOLDS.weather.clearSkyVeto;
  const dryW = 1 - smoothstep(CV.precipFadeMm[0], CV.precipFadeMm[1], Math.max(0, out.precipitation ?? 0));
  if (dryW <= 0.01) return;
  const cut = (clearSignal ? CV.deadZoneClearCut : CV.deadZoneBaseCut) * dryW;
  const span = CV.deadZoneSpan;
  const snap = (v: number): number => {
    if (!Number.isFinite(v) || v <= 0) return 0;
    if (v <= cut) return 0;
    if (v >= cut + span) return v;
    return Math.round(v * smoothstep(cut, cut + span, v) * 10) / 10;
  };
  out.low = snap(out.low);
  out.mid = snap(out.mid);
  out.high = snap(out.high);
  if (out.low === 0 && out.mid === 0 && out.high === 0 && out.total != null && Number.isFinite(out.total)) {
    const tLo = CV.totalSnapLo * dryW;
    const tHi = CV.totalSnapHi * dryW;
    if (out.total <= tLo) out.total = 0;
    else if (out.total < tHi) out.total = Math.round(out.total * smoothstep(tLo, tHi, out.total) * 10) / 10;
  }
}
