/**
 * dataAssimilation.ts — 이기종 기상 관측 · 다중 수치예보(NWP) 변분 자료동화(3D-Var + Advection-Diffusion-OU + Huber-IRLS) 엔진.
 *
 * ## 왜 필요한가
 * 1. **관측 물리(연직 가시 한계 $\mathcal{H}_k$)**: 공항 METAR 의 `CLR/SKC/NSC/NCD` 는 자동 실링미터 상한(약 3,660 m AGL)
 *    아래에 구름이 없음을 뜻할 뿐, 그 위(4~6 km 중층 고적운·고층운)의 부재를 증명하지 못합니다.
 *    단순 덮어쓰기는 상한 너머의 중층 구름까지 0% 로 지워 머리 위만 뚫리는 구멍을 만듭니다.
 * 2. **비공항 지역 일반화**: 대부분의 위치는 반경 60 km 안에 공항이 없습니다. 공항 관측의 정밀도 무게($w_i \to 0$)가
 *    연속적으로 사라지면, 전 지구 어디서나 가용한 **다중 NWP 앙상블 분산(ECMWF·ICON)** 과 **주간 위성 일사 관측($\mathcal{H}_{\text{sat}}$)** 으로
 *    자연스럽게 중심이 옮겨갑니다.
 * 3. **시간 비대칭(과거 · 초단기 미래 0~6h · 중기 미래)**: 이류-확산-OU(Ornstein-Uhlenbeck) 확률편미분방정식(SPDE) 커널을 통해
 *    풍상 공항 관측을 층별 바람 벡터($\mathbf{v}(z)$)로 라그랑주 이류시켜 미래 0~6시간 초단기 예보에 활용하고,
 *    시간이 지날수록 확산 길이 $L^2(\Delta t) = L_0^2 + 2D|\Delta t|$ 와 상관 감쇠 $e^{-|\Delta t|/\tau_c}$ 로 NWP 배경장에 부드럽게 수렴합니다.
 * 4. **이상치 견제**: Huber-IRLS(반복 재가중 최소제곱)로 단일 공항의 국지 이상치나 오보고가 전체 하늘을 뒤집지 못하게 견제합니다.
 */
import type { CloudData } from './weather';
import { OKTA_PCT, metarBandBaseKmAgl, type MetarObs } from './metar'; import { addDeckBase, applyObservedBases, newDeckBaseAcc, remapProfileToBases } from './deckBaseObs'; import { addSurfThermo, applySurfaceThermo, newSurfThermoAcc } from './surfaceThermoObs';
import {
  MODEL_COVER_SIGMA,
  MIN_CLEAR_GHI,
  clearSkyGHIMean,
  columnCover,
  coverFromTau,
  coverResolution,
  tauFromCover,
} from './satelliteBias';
import { sunPosition } from '../astronomy/solarPosition';
import { nativeAssimilateMacroRingSync } from '../../../modules/native-bake'; import { appendClearSkyVetoTerms, applyClearDeadZone } from './clearSkyVeto';

const LOW_TOP_M = 2000;
const MID_TOP_M = 6500;
const FT_TO_M = 0.3048;
const LOGIT_EPS = 0.005;
const HUBER_DELTA = 1.5;
const IRLS_ITERS = 5;
const MAX_METAR_DT_H = 6.5;
const MAX_ADVECTION_DT_H = 4.0;

/** 층별 이류-확산-OU SPDE 상관 파라미터 */
const KERNEL_PARAMS = {
  low: { L0Km: 26, diffKm2PerH: 160, tauH: 3.5, baseObsSigma: 0.16 },
  mid: { L0Km: 45, diffKm2PerH: 280, tauH: 5.0, baseObsSigma: 0.18 },
  high: { L0Km: 80, diffKm2PerH: 420, tauH: 6.0, baseObsSigma: 0.22 },
} as const;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** 운량(%) ↔ 로짓 잠재 공간 변환: 0%/100% 경계에서 비대칭 절단 없이 대칭 변분 최적화를 수행합니다. */
export function pctToLogit(pct: number): number {
  const c = clamp(pct / 100, 0, 1);
  const p = LOGIT_EPS + (1 - 2 * LOGIT_EPS) * c;
  return Math.log(p / (1 - p));
}

function logitToPct(u: number): number {
  const s = 1 / (1 + Math.exp(-clamp(u, -12, 12)));
  const c = clamp((s - LOGIT_EPS) / (1 - 2 * LOGIT_EPS), 0, 1);
  return c * 100;
}

/** 운량 공간 표준편차(0~1) → 균질 로짓 공간 표준편차(모든 관측값이 동일한 기준 정밀도 척도를 공유하도록 0.25 기준 기울기 사용). */
export function sigmaPctToLogit(sigmaFrac: number): number {
  return Math.max(0.2, sigmaFrac / 0.25);
}

/** 로짓 공간 표준편차 → 운량 공간 표준편차(%p). */
function sigmaLogitToPct(sigmaU: number, pct: number): number {
  const c = clamp(pct / 100, 0, 1);
  const p = LOGIT_EPS + (1 - 2 * LOGIT_EPS) * c;
  const slope = Math.max(p * (1 - p), 0.04);
  return clamp(sigmaU * slope * 100, 1, 50);
}

/** 동·북 평면 좌표 차이(km): target -> station */
function localOffsetKm(lat: number, lon: number, targetLat: number, targetLon: number): [number, number] {
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const dx = (targetLon - lon) * 111.32 * cosLat;
  const dy = (targetLat - lat) * 111.32;
  return [dx, dy];
}

/**
 * 2D 이류-확산-OU SPDE 그린 함수 기반 시공간 상관 커널 $k_i \in [0, 1]$.
 * - `dtHours = (sceneMs - obsMs) / 3600_000`: 양수면 미래 초단기 예보(풍상 관측을 바람 벡터로 라그랑주 이류).
 * - 공항이 없거나 멀리 떨어져 있거나 시간이 오래 지나면 자동으로 0 으로 수렴합니다.
 */
export function spdeSpaceTimeKernel(
  dxKm: number,
  dyKm: number,
  dtHours: number,
  windU: number,
  windV: number,
  band: 'low' | 'mid',
): number {
  const absDt = Math.abs(dtHours);
  if (!Number.isFinite(absDt) || absDt > MAX_METAR_DT_H) return 0;

  const { L0Km, diffKm2PerH, tauH } = KERNEL_PARAMS[band];
  const dtAdv = clamp(dtHours, -MAX_ADVECTION_DT_H, MAX_ADVECTION_DT_H);
  // 라그랑주 이류: 관측점 (dx, dy) 의 구름 덩이가 dtAdv 시간 동안 바람 (windU, windV) 만큼 이동한 유효 위치
  const effX = dxKm + windU * dtAdv;
  const effY = dyKm + windV * dtAdv;

  const L2 = L0Km * L0Km + 2 * diffKm2PerH * absDt;
  const L = Math.sqrt(L2);
  const speed = Math.hypot(windU, windV);

  let dAniso2: number;
  if (speed > 5) {
    const ux = windU / speed;
    const uy = windV / speed;
    const dPar = effX * ux + effY * uy;
    const dPerp = -effX * uy + effY * ux;
    const lPar = L * 1.35;
    const lPerp = L * 0.85;
    dAniso2 = (dPar * dPar) / (lPar * lPar) + (dPerp * dPerp) / (lPerp * lPerp);
  } else {
    dAniso2 = (effX * effX + effY * effY) / L2;
  }

  const diffDilution = Math.sqrt((L0Km * L0Km) / L2);
  const timeDecay = Math.exp(-absDt / tauH);
  const spatialDecay = Math.exp(-0.5 * dAniso2);
  const k = diffDilution * timeDecay * spatialDecay;
  return k > 1e-4 ? k : 0;
}

/**
 * 관측점 연직 단면(또는 중층 대표 고도)에서 실링미터 상한 `clearBelowM`(AGL) 아래에
 * 실제로 존재하는 중층 구름 질량의 비율(0~1)을 계산합니다.
 *
 * 예: `clearBelowM = 3660 m`, 중층 구름이 4,500 m AGL 에 집중되어 있으면 비율 ≈ 0.
 * 즉, 공항 실링미터가 `CLR` 을 보고해도 3,660 m 위의 중층 구름을 관측할 수 없으므로 지우지 않습니다.
 */
export function midObservableFraction(obs: CloudData, groundM: number, clearBelowM: number): number {
  const hs = obs.profileHeightM;
  const cs = obs.profileCoverPct;
  if (hs && cs && hs.length === cs.length) {
    let weightedVis = 0;
    let totalMass = 0;
    for (let i = 0; i < hs.length; i++) {
      const zM = hs[i];
      const c = cs[i];
      if (!Number.isFinite(zM) || !Number.isFinite(c) || c <= 0) continue;
      const zAgl = zM - groundM;
      if (zAgl < LOW_TOP_M || zAgl > MID_TOP_M) continue;
      // clearBelowM ± 400 m 전이 구간에서 부드럽게 1 → 0 으로 감소
      const visW = smoothstep(clearBelowM + 400, clearBelowM - 400, zAgl);
      weightedVis += c * visW;
      totalMass += c;
    }
    if (totalMass > 1) {
      return clamp(weightedVis / totalMass, 0, 1);
    }
  }
  const midAltAglM = (obs.layerAltMidKm ?? 4.5) * 1000 - groundM;
  return smoothstep(clearBelowM + 500, clearBelowM - 500, midAltAglM);
}

interface ParsedStationCloud {
  lowPct: number | null;
  lowObsH: number;
  midPct: number | null;
  midObsH: number;
  lowBaseKmAgl: number | null; midBaseKmAgl: number | null;
  raining: boolean;
  snowing: boolean;
  thunder: boolean;
  saturatedSurface: boolean;
}

/** 단일 METAR 보고를 관측 연산자 $\mathcal{H}_{\text{metar}}$ 기준으로 해석합니다. */
function parseStationForObs(
  m: MetarObs,
  bgObs: CloudData,
  groundM: number,
): ParsedStationCloud {
  let lowCum: number | null = null;
  let midCum: number | null = null;

  for (const l of m.layers) {
    const baseM = l.baseFtAgl != null ? l.baseFtAgl * FT_TO_M : null;
    const pct = OKTA_PCT[l.cover];
    if (baseM == null || baseM < LOW_TOP_M) {
      lowCum = Math.max(lowCum ?? 0, pct);
    } else if (baseM < MID_TOP_M) {
      midCum = Math.max(midCum ?? 0, pct);
    }
  }

  let lowObsH = lowCum != null ? 1.0 : 0;
  let midObsH = midCum != null ? 1.0 : 0;
  let midOnly: number | null = midCum;

  if (m.clearBelowM != null) {
    if (lowCum == null) {
      lowCum = 0;
      lowObsH = 1.0;
    }
    if (midCum == null && m.clearBelowM > LOW_TOP_M) {
      // 핵심: clearBelowM 아래에 실제로 놓인 중층 구름 비율만큼만 가시성(Jacobian)을 부여
      const frac = midObservableFraction(bgObs, groundM, m.clearBelowM);
      if (frac > 0.02) {
        midOnly = 0;
        midObsH = frac;
      }
    }
  }

  // 저층이 85% 이상 덮이면 지상 실링미터가 중층을 가려 관측 불가
  if (lowCum != null && lowCum >= 85) {
    midOnly = null;
    midObsH = 0;
  } else if (midOnly != null && midCum != null && lowCum != null && lowCum < 100) {
    midOnly = clamp(100 * (1 - (1 - midCum / 100) / (1 - lowCum / 100)), 0, 100);
  }

  const wx = m.wx ?? '';
  const raining = (/(^|[^A-Z])(SH)?(RA|DZ)|TSRA/.test(wx) && !/FZ/.test(wx)) || /FZRA|FZDZ/.test(wx);
  const snowing = /SN|SG|PL|GS|GR/.test(wx);
  const thunder = /TS/.test(wx);
  const dewSpread = m.tempC != null && m.dewC != null && Number.isFinite(m.tempC - m.dewC) ? m.tempC - m.dewC : Infinity;
  const saturatedSurface = (dewSpread <= 1.5 && (m.visM ?? Infinity) < 5000) || raining || snowing;

  return {
    lowPct: lowCum,
    lowObsH,
    midPct: midOnly,
    midObsH,
    lowBaseKmAgl: metarBandBaseKmAgl(m.layers, -Infinity, LOW_TOP_M), midBaseKmAgl: metarBandBaseKmAgl(m.layers, LOW_TOP_M, MID_TOP_M),
    raining,
    snowing,
    thunder,
    saturatedSurface,
  };
}

export interface ObsTerm {
  yLogit: number;
  /** 관측 정밀도(h^2 * k / sigma_u^2) */
  precision: number;
  /** 로짓 공간 1σ */
  sigmaU: number;
  label: string;
}

interface VariationalBandResult {
  pct: number;
  posteriorSigmaPct: number;
  gain: number;
  usedCount: number;
}

/**
 * 로짓 공간 1D Huber-IRLS 변분 동화 솔버.
 * J(u) = 0.5 * (u - u_b)^2 / sigma_b^2 + sum_k w_k * rho_H((u - y_k) / sigma_k)
 */
export function solveHuberVariational(
  bgPct: number,
  bgSigmaFrac: number,
  terms: readonly ObsTerm[],
): VariationalBandResult {
  const uBg = pctToLogit(bgPct);
  const sigUb = sigmaPctToLogit(bgSigmaFrac);
  const pBg = 1 / (sigUb * sigUb);

  if (terms.length === 0) {
    return {
      pct: clamp(bgPct, 0, 100),
      posteriorSigmaPct: Math.round(bgSigmaFrac * 100 * 10) / 10,
      gain: 0,
      usedCount: 0,
    };
  }

  let u = uBg;
  let sumEffPrec = 0;

  for (let iter = 0; iter < IRLS_ITERS; iter++) {
    let num = pBg * uBg;
    let den = pBg;
    sumEffPrec = 0;

    for (const t of terms) {
      const resid = Math.abs(u - t.yLogit) / Math.max(0.2, t.sigmaU);
      const psi = resid <= HUBER_DELTA ? 1 : HUBER_DELTA / resid;
      const effP = t.precision * psi;
      num += effP * t.yLogit;
      den += effP;
      sumEffPrec += effP;
    }
    u = num / Math.max(1e-9, den);
  }

  const outPct = clamp(logitToPct(u), 0, 100);
  const postSigmaU = 1 / Math.sqrt(Math.max(1e-9, pBg + sumEffPrec));
  const gain = clamp(sumEffPrec / Math.max(1e-9, pBg + sumEffPrec), 0, 1);

  return {
    pct: outPct,
    posteriorSigmaPct: Math.round(sigmaLogitToPct(postSigmaU, outPct) * 10) / 10,
    gain: Math.round(gain * 1000) / 1000,
    usedCount: terms.length,
  };
}

/** 다중 모델 앙상블 spread(1σ, %p)를 반영한 동적 배경오차(0~1). */
export function dynamicBgSigma(spreadPct?: number): number {
  const base = MODEL_COVER_SIGMA;
  if (spreadPct == null || !Number.isFinite(spreadPct) || spreadPct <= 0) return base;
  const ens = (spreadPct / 100) * 1.4;
  return clamp(Math.hypot(base, ens), 0.20, 0.48);
}

/**
 * 관측소별 최신/최근접 시각 보고 선택: 같은 ICAO 에서 여러 시각 보고가 있으면 장면 시각에 가장 가까운 1건을 사용합니다.
 */
function selectBestReportPerStation(reports: readonly MetarObs[], sceneMs: number): MetarObs[] {
  const best = new Map<string, MetarObs>();
  for (const r of reports) {
    const dt = Math.abs(sceneMs - r.timeMs);
    if (dt > MAX_METAR_DT_H * 3600_000) continue;
    const prev = best.get(r.icao);
    if (!prev || dt < Math.abs(sceneMs - prev.timeMs)) {
      best.set(r.icao, r);
    }
  }
  return Array.from(best.values());
}

/**
 * 주간 위성 전천 일사 관측($\mathcal{H}_{\text{sat}}$) → 층별 유사 관측(ObsTerm) 생성.
 * 공항이 전혀 없는 지역(바다·산간·사막·농촌)에서도 전 지구적으로 동작합니다.
 */
function buildSatelliteTerms(
  obs: CloudData,
  sceneMs: number,
  lat: number,
  lon: number,
  sunAltDeg: number,
): { low?: ObsTerm; mid?: ObsTerm; high?: ObsTerm; active: boolean } {
  const satGhi = obs.satShortwaveRadiation;
  if (satGhi == null || !Number.isFinite(satGhi) || sunAltDeg < 15) {
    return { active: false };
  }
  const clearGhi = clearSkyGHIMean(
    sceneMs + 30 * 60_000,
    ms => Math.sin(sunPosition(new Date(ms), lat, lon).altitude),
  );
  if (!(clearGhi >= MIN_CLEAR_GHI)) return { active: false };

  const tauSat = clamp(satGhi / clearGhi, 0.22, 1.0);
  const colObsPct = clamp(coverFromTau(tauSat), 0, 100);
  const colBgPct = columnCover(obs.low, obs.mid, obs.high);
  const res = coverResolution(Math.max(colBgPct, colObsPct));
  if (res <= 0.05) return { active: false };

  // 목표 기둥 운량에 도달하도록 각 층에 비례 배분한 목표치 계산
  const bgL = clamp(obs.low ?? 0, 0, 100);
  const bgM = clamp(obs.mid ?? 0, 0, 100);
  const bgH = clamp(obs.high ?? 0, 0, 100);
  const sumBg = bgL + bgM + bgH;

  let targetL = bgL;
  let targetM = bgM;
  let targetH = bgH;

  if (sumBg > 5) {
    // 이분 탐색으로 columnCover(k*L, k*M, k*H) == colObsPct 를 만족하는 배율 k 탐색
    let lo = colObsPct > colBgPct ? 1 : 0;
    let hi = colObsPct > colBgPct ? 100 / Math.max(bgL, bgM, bgH) : 1;
    for (let it = 0; it < 24; it++) {
      const k = 0.5 * (lo + hi);
      const c = columnCover(Math.min(100, k * bgL), Math.min(100, k * bgM), Math.min(100, k * bgH));
      if (c < colObsPct) lo = k; else hi = k;
    }
    const k = 0.5 * (lo + hi);
    targetL = clamp(k * bgL, 0, 100);
    targetM = clamp(k * bgM, 0, 100);
    targetH = clamp(k * bgH, 0, 100);
  } else if (colObsPct >= 35) {
    // NWP 가 완전 맑음인데 위성이 뚜렷한 흐림을 본 경우: 저/중/상 기본 비중(0.55/0.35/0.10)으로 복원
    targetL = clamp(colObsPct * 0.65, 0, 100);
    targetM = clamp(colObsPct * 0.45, 0, 100);
    targetH = clamp(colObsPct * 0.2, 0, 100);
  } else {
    return { active: false };
  }

  const satSigmaFrac = 0.18 / Math.sqrt(res);
  const mkTerm = (targetPct: number, shareW: number): ObsTerm | undefined => {
    if (shareW <= 0.05) return undefined;
    const sigmaU = sigmaPctToLogit(satSigmaFrac);
    return {
      yLogit: pctToLogit(targetPct),
      precision: (res * Math.sqrt(shareW)) / (sigmaU * sigmaU),
      sigmaU,
      label: 'SAT',
    };
  };

  const wL = sumBg > 5 ? bgL / sumBg : 0.55;
  const wM = sumBg > 5 ? bgM / sumBg : 0.35;
  const wH = sumBg > 5 ? bgH / sumBg : 0.10;

  return {
    low: mkTerm(targetL, wL),
    mid: mkTerm(targetM, wM),
    high: mkTerm(targetH, wH),
    active: true,
  };
}

export interface AssimilationDiagnostics {
  /** 동화 후 사후 불확실성 1σ(%p) */
  posteriorSigmaPct: { low: number; mid: number; high: number };
  /** 층별 유효 칼만 이득 K_eff (0 = 순수 NWP, 1 = 관측 지배) */
  kalmanGain: { low: number; mid: number; high: number };
  /** 활성화된 관측원 목록 (예: ['METAR(3)', 'SAT']) */
  activeSources: string[];
  /** 유효 METAR 관측소 수 */
  metarUsed: number;
  /** 위성 일사 동화 참여 여부 */
  satelliteUsed: boolean;
  /** 실링미터 상한 위 중층 구름 보존 비율(0~1, 1이면 전량 보존) */
  midProtectedFrac: number;
  /** 요약 표시용 짧은 문자열 (관측 참여 없으면 빈 문자열) */
  note: string;
}

export interface AssimilationResult {
  obs: CloudData;
  diagnostics: AssimilationDiagnostics;
  /** 관측이 실질적으로 상태를 갱신했는지 여부 */
  assimilated: boolean;
}

export interface AssimilateObserverArgs {
  obs: CloudData;
  lat: number;
  lon: number;
  groundM: number;
  sceneMs: number;
  sunAltDeg: number;
  metars?: readonly MetarObs[] | null;
  nearestMetar?: MetarObs | null;
  extraTerms?: { low: readonly ObsTerm[]; mid: readonly ObsTerm[]; high: readonly ObsTerm[] } | null;   // 정지위성 적외 구름 관측 항(satelliteCloud.satObserverTerms) — 밤낮 모두, 층별 꼭대기 비율
}

/**
 * 관측점 기상 상태에 대해 변분 자료동화(3D-Var + Advection-Diffusion-OU + Huber-IRLS)를 수행합니다.
 */
export function assimilateObserverWeather(args: AssimilateObserverArgs): AssimilationResult {
  const { obs, lat, lon, groundM, sceneMs, sunAltDeg } = args;

  const rawReports: MetarObs[] = [];
  if (args.metars && args.metars.length > 0) {
    rawReports.push(...args.metars);
  } else if (args.nearestMetar) {
    rawReports.push(args.nearestMetar);
  }
  const stations = selectBestReportPerStation(rawReports, sceneMs);

  const windLowU = Number.isFinite(obs.windULow) ? obs.windULow! : 0;
  const windLowV = Number.isFinite(obs.windVLow) ? obs.windVLow! : 0;
  const windMidU = Number.isFinite(obs.windUMid) ? obs.windUMid! : 0;
  const windMidV = Number.isFinite(obs.windVMid) ? obs.windVMid! : 0;

  const lowTerms: ObsTerm[] = [];
  const midTerms: ObsTerm[] = [];
  const highTerms: ObsTerm[] = [];

  let metarUsed = 0;
  let maxLowWeight = 0;
  const baseAcc = newDeckBaseAcc(), surfAcc = newSurfThermoAcc();   // 층별 관측 밑면 · 지상 기온/이슬점(핵 무게) — deckBaseObs · surfaceThermoObs
  let rainVote = 0;
  let snowVote = 0;
  let dryVote = 0;
  let clearBelowMin: number | null = null;
  let midProtectedSum = 0;
  let midProtectedW = 0;

  const isNight = sunAltDeg < -2;
  const highLowRh = (obs.humidity ?? 0) >= 80;

  for (const m of stations) {
    const dtH = (sceneMs - m.timeMs) / 3600_000;
    const [dx, dy] = localOffsetKm(lat, lon, m.lat, m.lon);
    const kLow = spdeSpaceTimeKernel(dx, dy, dtH, windLowU, windLowV, 'low');
    const kMid = spdeSpaceTimeKernel(dx, dy, dtH, windMidU, windMidV, 'mid');
    if (kLow <= 1e-4 && kMid <= 1e-4) continue;

    const parsed = parseStationForObs(m, obs, groundM); addSurfThermo(surfAcc, m, obs, groundM, kLow);
    let stationContributed = false;

    if (kLow > 1e-4 && parsed.lowPct != null && parsed.lowObsH > 0) {
      let obsSigma = KERNEL_PARAMS.low.baseObsSigma;
      // 물리 교차 검증: 강수·포화 동반 시 관측 정밀도 상향, 야간 얇은 층운 누락 가능 시 보수적 완화
      if (parsed.saturatedSurface && parsed.lowPct >= 40) obsSigma *= 0.78;
      if (parsed.lowPct === 0 && isNight && highLowRh && (obs.low ?? 0) >= 40) obsSigma *= 1.3;

      // 비·눈 동반 BKN(75%)이 원 예보 흐림(>=85%)과 만날 때 BKN 상단(85%) 쪽으로 자연스럽게 해석
      let effLowPct = parsed.lowPct;
      if ((parsed.raining || parsed.snowing) && parsed.lowPct === OKTA_PCT.BKN && (obs.low ?? 0) >= 85) {
        effLowPct = 88;
      }

      const sigmaU = sigmaPctToLogit(obsSigma);
      const prec = (parsed.lowObsH * parsed.lowObsH * kLow) / (sigmaU * sigmaU);
      lowTerms.push({ yLogit: pctToLogit(effLowPct), precision: prec, sigmaU, label: m.icao });
      stationContributed = true;

      if (kLow > maxLowWeight) maxLowWeight = kLow;
      if (effLowPct > 0) addDeckBase(baseAcc, 'low', parsed.lowBaseKmAgl, kLow);
      if (parsed.raining) rainVote += kLow;
      if (parsed.snowing) snowVote += kLow;
      if (!parsed.raining && !parsed.snowing && m.wx == null) dryVote += kLow;
      if (m.clearBelowM != null) {
        clearBelowMin = clearBelowMin == null ? m.clearBelowM : Math.min(clearBelowMin, m.clearBelowM);
      }
    }

    if (kMid > 1e-4) {
      if (m.clearBelowM != null && parsed.midObsH < 1) {
        midProtectedSum += (1 - parsed.midObsH) * kMid;
        midProtectedW += kMid;
      }
      if (parsed.midPct != null && parsed.midObsH > 0.02) {
        const obsSigma = KERNEL_PARAMS.mid.baseObsSigma;
        const sigmaU = sigmaPctToLogit(obsSigma);
        const prec = (parsed.midObsH * parsed.midObsH * kMid) / (sigmaU * sigmaU);
        midTerms.push({ yLogit: pctToLogit(parsed.midPct), precision: prec, sigmaU, label: m.icao }); if (parsed.midPct > 0) addDeckBase(baseAcc, 'mid', parsed.midBaseKmAgl, kMid * parsed.midObsH);
        stationContributed = true;
      }
    }

    if (stationContributed) metarUsed++;
  }

  // 전 지구 주간 위성 일사 + 위성 DNI/SKC 쾌청 확정 항 추가
  const sat = buildSatelliteTerms(obs, sceneMs, lat, lon, sunAltDeg);
  if (sat.low) lowTerms.push(sat.low); if (sat.mid) midTerms.push(sat.mid); if (sat.high) highTerms.push(sat.high);
  const ir = args.extraTerms; if (ir) { lowTerms.push(...ir.low); midTerms.push(...ir.mid); highTerms.push(...ir.high); }
  const veto = appendClearSkyVetoTerms({ obs, sceneMs, lat, lon, sunAltDeg, stations, extraTerms: ir, lowTerms, midTerms, highTerms, pctToLogit, sigmaPctToLogit });
  const resLow = solveHuberVariational(obs.low ?? 0, dynamicBgSigma(obs.spreadLow), lowTerms);
  const resMid = solveHuberVariational(obs.mid ?? 0, dynamicBgSigma(obs.spreadMid), midTerms);
  const resHigh = solveHuberVariational(obs.high ?? 0, dynamicBgSigma(obs.spreadHigh), highTerms);
  const out: CloudData = { ...obs, low: Math.round(resLow.pct * 10) / 10, mid: Math.round(resMid.pct * 10) / 10, high: Math.round(resHigh.pct * 10) / 10 };
  const hasObsCloud = stations.some(m => m.layers.length > 0 && Math.abs(sceneMs - m.timeMs) <= 3 * 3600_000 && m.distanceKm <= 60);
  applyClearDeadZone(out, hasObsCloud, veto.dniClearUsed || veto.metarHighClear || clearBelowMin != null);

  // 총운량 일관성 보정: 층별 동화로 기둥 운량이 변했다면 total 도 같은 비율 변화로 정합
  if (obs.total != null && Number.isFinite(obs.total)) {
    const colBefore = columnCover(obs.low ?? 0, obs.mid ?? 0, obs.high ?? 0);
    const colAfter = columnCover(out.low, out.mid, out.high);
    const deltaCol = colAfter - colBefore;
    if (Math.abs(deltaCol) > 0.5) {
      out.total = Math.round(clamp(obs.total + deltaCol, Math.max(out.low, out.mid, out.high), 100) * 10) / 10;
    }
  }

  // 층별 밑면 높이 연속 보정(저층 덱 + 장면용 저 · 중층 관측 밑면)
  applyObservedBases(obs, out, baseAcc, groundM, resLow.gain, resMid.gain); applySurfaceThermo(obs, out, surfAcc, groundM);   // 지상 기온 · 이슬점 → LCL · 혼합층 깊이

  // 연직 단면(profileCoverPct) 일관성 갱신 — 실링미터 상한 위(clearBelowMin 초과)는 절대 건드리지 않음
  if (out.profileHeightM && out.profileCoverPct && (resLow.gain > 0.05 || resMid.gain > 0.05)) {
    const lowScale = (obs.low ?? 0) > 1 ? out.low / obs.low : 1;
    const midScale = (obs.mid ?? 0) > 1 ? out.mid / obs.mid : 1;
    const midCapM = clearBelowMin ?? MID_TOP_M;

    out.profileCoverPct = out.profileCoverPct.map((c, idx) => {
      if (!Number.isFinite(c)) return c;
      const zM = out.profileHeightM![idx];
      if (!Number.isFinite(zM)) return c;
      const zAgl = zM - groundM;
      if (zAgl < LOW_TOP_M && resLow.gain > 0.05) {
        return (obs.low ?? 0) > 1
          ? clamp(c * lowScale, 0, 100)
          : clamp(c + (out.low - (obs.low ?? 0)), 0, 100);
      }
      if (zAgl >= LOW_TOP_M && zAgl <= MID_TOP_M && resMid.gain > 0.05) {
        const obsVis = clearBelowMin != null ? smoothstep(midCapM + 400, midCapM - 400, zAgl) : 1;
        const scaled = (obs.mid ?? 0) > 1 ? c * midScale : c + (out.mid - (obs.mid ?? 0));
        return clamp(c * (1 - obsVis) + scaled * obsVis, 0, 100);
      }
      return c;
    });

    if (out.low < 5 && maxLowWeight >= 0.4) {
      out.lowDeckBaseKm = undefined;
      out.lowDeckTopKm = undefined;
    }
  }

  remapProfileToBases(out);   // 단면의 저 · 중층 덱을 관측 목표 밑면으로(deckBaseObs)

  // 강수 일관성 갱신(근거리 가중 투표가 충분할 때만)
  if (rainVote + snowVote >= 0.45) {
    out.precipitation = Math.max(obs.precipitation ?? 0, 0.5);
  } else if (dryVote >= 0.55 && rainVote + snowVote < 0.1 && (out.precipitation ?? 0) >= 0.3) {
    const dryBlend = clamp(dryVote / (dryVote + 0.3), 0, 1);
    out.precipitation = (obs.precipitation ?? 0) * (1 - dryBlend) + 0.05 * dryBlend;
  }

  const activeSources: string[] = [];
  if (metarUsed > 0) activeSources.push(`METAR(${metarUsed})`);
  if (sat.active || veto.dniClearUsed) activeSources.push('SAT'); if (ir && ir.low.length + ir.mid.length + ir.high.length) activeSources.push('IR');

  const midProtectedFrac = midProtectedW > 0 ? Math.round((midProtectedSum / midProtectedW) * 100) / 100 : 0;
  const assimilated = resLow.gain > 0.02 || resMid.gain > 0.02 || resHigh.gain > 0.02;

  const note = assimilated
    ? `동화 ${activeSources.join('+')} (K 저${Math.round(resLow.gain * 100)}/중${Math.round(resMid.gain * 100)}%)`
    : '';

  return {
    obs: out,
    assimilated,
    diagnostics: {
      posteriorSigmaPct: {
        low: resLow.posteriorSigmaPct,
        mid: resMid.posteriorSigmaPct,
        high: resHigh.posteriorSigmaPct,
      },
      kalmanGain: {
        low: resLow.gain,
        mid: resMid.gain,
        high: resHigh.gain,
      },
      activeSources,
      metarUsed,
      satelliteUsed: sat.active,
      midProtectedFrac,
      note,
    },
  };
}

export type MacroRingBand = { distance: number; azimuthOffset: number; cover: number }[];
export type MacroRing = Partial<Record<'low' | 'mid' | 'high', MacroRingBand>>;

/**
 * 46점 거시 운량 고리(`MacroRing`)를 관측점과 동일한 이류-확산-OU + 연직 가시성 + Huber-IRLS 로 동화합니다.
 * 머리 위(0~18 km)와 수평선(80~360 km)이 수학적으로 일관되게 이어지며, `CLR` 상한 위의 중층 고리는 보존됩니다.
 */
export function assimilateMacroRing(
  ring: MacroRing,
  reports: readonly MetarObs[],
  sceneMs: number,
  lat: number,
  lon: number,
  obsContext: CloudData,
  groundM: number,
): { ring: MacroRing; used: number } {
  const stations = selectBestReportPerStation(reports, sceneMs);
  if (!stations.length) return { ring, used: 0 };

  const windLowU = Number.isFinite(obsContext.windULow) ? obsContext.windULow! : 0;
  const windLowV = Number.isFinite(obsContext.windVLow) ? obsContext.windVLow! : 0;
  const windMidU = Number.isFinite(obsContext.windUMid) ? obsContext.windUMid! : 0;
  const windMidV = Number.isFinite(obsContext.windVMid) ? obsContext.windVMid! : 0;

  const parsedStations = stations.map(m => {
    const [sx, sy] = localOffsetKm(lat, lon, m.lat, m.lon);
    return {
      m,
      sx,
      sy,
      dtH: (sceneMs - m.timeMs) / 3600_000,
      parsed: parseStationForObs(m, obsContext, groundM),
    };
  });

  const bgSigLow = dynamicBgSigma(obsContext.spreadLow);
  const bgSigMid = dynamicBgSigma(obsContext.spreadMid);

  // C++17 멀티스레드 네이티브(Android JNI) / WASM 가속 경로 우선 시도 (실패·미지원 시 아래 JS 동일 수식으로 폴백)
  const nLow = ring.low?.length ?? 0;
  const nMid = ring.mid?.length ?? 0;
  if (nLow + nMid > 0) {
    const stPacked: number[] = new Array(parsedStations.length * 7);
    for (let i = 0; i < parsedStations.length; i++) {
      const s = parsedStations[i];
      const off = i * 7;
      stPacked[off + 0] = s.sx;
      stPacked[off + 1] = s.sy;
      stPacked[off + 2] = s.dtH;
      stPacked[off + 3] = s.parsed.lowPct ?? -1;
      stPacked[off + 4] = s.parsed.lowObsH;
      stPacked[off + 5] = s.parsed.midPct ?? -1;
      stPacked[off + 6] = s.parsed.midObsH;
    }
    const ringPacked: number[] = new Array((nLow + nMid) * 3);
    let rOff = 0;
    if (ring.low) {
      for (let i = 0; i < nLow; i++) {
        const p = ring.low[i];
        ringPacked[rOff++] = p.distance ?? 0;
        ringPacked[rOff++] = p.azimuthOffset ?? 0;
        ringPacked[rOff++] = p.cover ?? 0;
      }
    }
    if (ring.mid) {
      for (let i = 0; i < nMid; i++) {
        const p = ring.mid[i];
        ringPacked[rOff++] = p.distance ?? 0;
        ringPacked[rOff++] = p.azimuthOffset ?? 0;
        ringPacked[rOff++] = p.cover ?? 0;
      }
    }
    const nat = nativeAssimilateMacroRingSync({
      nLow,
      nMid,
      nStations: parsedStations.length,
      scalars: [windLowU, windLowV, windMidU, windMidV, bgSigLow, bgSigMid],
      stations: stPacked,
      ring: ringPacked,
    });
    if (nat) {
      const nextLow = ring.low ? ring.low.map((p, i) => ({ ...p, cover: clamp(nat.lowCovers[i], 0, 1) })) : undefined;
      const nextMid = ring.mid ? ring.mid.map((p, i) => ({ ...p, cover: clamp(nat.midCovers[i], 0, 1) })) : undefined;
      return {
        ring: {
          ...ring,
          ...(nextLow ? { low: nextLow } : {}),
          ...(nextMid ? { mid: nextMid } : {}),
        },
        used: nat.used,
      };
    }
  }

  const usedIcao = new Set<string>();

  const assimilateBand = (band: 'low' | 'mid', pts: MacroRingBand | undefined): MacroRingBand | undefined => {
    if (!pts) return pts;
    const windU = band === 'low' ? windLowU : windMidU;
    const windV = band === 'low' ? windLowV : windMidV;
    const bgSig = band === 'low' ? bgSigLow : bgSigMid;
    const baseObsSigma = KERNEL_PARAMS[band].baseObsSigma;

    return pts.map(p => {
      const azRad = ((p.azimuthOffset ?? 0) * Math.PI) / 180;
      const px = (p.distance ?? 0) * Math.sin(azRad);
      const py = (p.distance ?? 0) * Math.cos(azRad);
      const bgPct = clamp((p.cover ?? 0) * 100, 0, 100);

      const terms: ObsTerm[] = [];
      for (const s of parsedStations) {
        const val = band === 'low' ? s.parsed.lowPct : s.parsed.midPct;
        const obsH = band === 'low' ? s.parsed.lowObsH : s.parsed.midObsH;
        if (val == null || obsH <= 0.02) continue;
        const k = spdeSpaceTimeKernel(s.sx - px, s.sy - py, s.dtH, windU, windV, band);
        if (k <= 1e-4) continue;
        const sigmaU = sigmaPctToLogit(baseObsSigma);
        terms.push({
          yLogit: pctToLogit(val),
          precision: (obsH * obsH * k) / (sigmaU * sigmaU),
          sigmaU,
          label: s.m.icao,
        });
        usedIcao.add(s.m.icao);
      }

      if (terms.length === 0) return p;
      const solved = solveHuberVariational(bgPct, bgSig, terms);
      return { ...p, cover: clamp(solved.pct / 100, 0, 1) };
    });
  };

  const nextLow = assimilateBand('low', ring.low);
  const nextMid = assimilateBand('mid', ring.mid);
  return {
    ring: {
      ...ring,
      ...(nextLow ? { low: nextLow } : {}),
      ...(nextMid ? { mid: nextMid } : {}),
    },
    used: usedIcao.size,
  };
}
