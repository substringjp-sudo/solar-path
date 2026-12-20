/**
 * ensembleConflict.ts — 2모델 앙상블(ECMWF + ICON) 운량 정면충돌 물리 심판 보정.
 *
 * 두 예보 모델이 비슷할 때(편차 < 20%p)는 기존 50:50 평균을 그대로 두고,
 * 한쪽은 맑음·다른 쪽은 흐림으로 크게 갈릴 때(편차 >= 20%p)만
 * 기압면 연직 상대습도(얼음 보정 Sundqvist)·기압면 운량 단면을 심판으로 삼아
 * 물리적으로 모순되는 모델의 가중치를 낮춥니다.
 */
import type { HourlyCloudData } from './weatherTypes';
import { LAYER_BAND_KM } from './cloudProfile';
import { columnCover } from './satelliteBias';

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** 2모델 편차(1σ = |v0 - v1| / 2)가 이 구간에서 물리 심판이 부드럽게 개입합니다. */
const SPREAD_START_PCT = 20;
const SPREAD_FULL_PCT = 35;

/** 관측점 충돌 보정을 인근 고리(8~28 km, 같은 NWP 격자권)에 전파하는 가우시안 반경(km). */
const NEAR_RING_SIGMA_KM = 24;

type BandKey = 'low' | 'mid' | 'high';

const BAND_RANGE_M: Record<BandKey, [number, number]> = {
  low: [0, LAYER_BAND_KM.lowTop * 1000],
  mid: [LAYER_BAND_KM.lowTop * 1000, LAYER_BAND_KM.midTop * 1000],
  high: [LAYER_BAND_KM.midTop * 1000, 25_000],
};

const BAND_RH_CRIT: Record<BandKey, number> = {
  low: 0.80,
  mid: 0.80,
  high: 0.70,
};

const esWater = (tC: number): number => Math.exp((17.62 * tC) / (243.12 + tC));
const esIce = (tC: number): number => Math.exp((22.46 * tC) / (272.62 + tC));

/**
 * 한 시각 `hourIdx` 에서 특정 층(low/mid/high)의 물리적 구름 지지율(0~100%)을 계산합니다.
 * 연직 습도/운량 단면이 모두 없으면 `null` 을 반환해 원래 평균값을 유지합니다.
 */
function physicalBandSupportPct(obs: HourlyCloudData, band: BandKey, hourIdx: number): number | null {
  const heights = obs.profileHeightM;
  if (!heights || heights.length === 0) return null;

  const [zLo, zHi] = BAND_RANGE_M[band];
  const rhCrit = BAND_RH_CRIT[band];
  const covers = obs.profileCoverPct;
  const rhs = obs.profileRhPct;
  const temps = obs.profileTempC;

  let maxRhSupport = -1;
  let maxProfCover = -1;

  for (let lv = 0; lv < heights.length; lv++) {
    const zM = heights[lv]?.[hourIdx];
    if (zM == null || !Number.isFinite(zM) || zM < zLo || zM >= zHi) continue;

    if (covers && lv < covers.length) {
      const c = covers[lv]?.[hourIdx];
      if (c != null && Number.isFinite(c)) {
        if (c > maxProfCover) maxProfCover = clamp(c, 0, 100);
      }
    }

    if (rhs && lv < rhs.length) {
      const rhRaw = rhs[lv]?.[hourIdx];
      if (rhRaw != null && Number.isFinite(rhRaw)) {
        const tC = temps?.[lv]?.[hourIdx];
        const iceRatio = tC != null && Number.isFinite(tC) && tC < 0 ? esWater(tC) / esIce(tC) : 1;
        const rhEff = clamp((rhRaw / 100) * iceRatio, 0, 1);
        const sup = 1 - Math.sqrt(clamp((1 - rhEff) / (1 - rhCrit), 0, 1));
        if (sup > maxRhSupport) maxRhSupport = sup;
      }
    }
  }

  const hasRh = maxRhSupport >= 0;
  const hasProf = maxProfCover >= 0;
  if (!hasRh && !hasProf) return null;

  const rhPct = hasRh ? maxRhSupport * 100 : 0;
  const profPct = hasProf ? maxProfCover : 0;

  if (hasRh && hasProf) {
    // 상층(300 hPa 이상)은 RH 격자 수가 적으므로 기압면 운량 비중을 조금 더 줍니다.
    const wRh = band === 'high' ? 0.35 : 0.55;
    return wRh * rhPct + (1 - wRh) * profPct;
  }
  return hasRh ? rhPct : profPct;
}

/**
 * 관측점의 시간별 앙상블 운량 충돌을 물리 지표로 보정하고,
 * 같은 NWP 격자권(8~28 km)의 인근 지점에도 거리 감쇠 비율로 부드럽게 반영합니다.
 */
export function reconcileEnsembleCloudConflict(
  obs: HourlyCloudData,
  queriedHourly?: Map<string, HourlyCloudData>,
): void {
  const n = obs.time?.length ?? 0;
  if (n === 0) return;

  const hasAnySpread = Boolean(obs.spreadLow || obs.spreadMid || obs.spreadHigh);
  const hasProfile = Boolean(obs.profileHeightM?.length && (obs.profileRhPct?.length || obs.profileCoverPct?.length));
  if (!hasAnySpread || !hasProfile) return;

  const bands: Array<{ key: BandKey; arr: number[]; spread?: (number | null)[] }> = [
    { key: 'low', arr: obs.low, spread: obs.spreadLow },
    { key: 'mid', arr: obs.mid, spread: obs.spreadMid },
    { key: 'high', arr: obs.high, spread: obs.spreadHigh },
  ];

  // 인근 고리(8~28 km)에 전파할 시각별 층별 보정 배율 및 개입 강도
  const ratioByBand: Record<BandKey, number[] | null> = { low: null, mid: null, high: null };
  const weightByBand: Record<BandKey, number[] | null> = { low: null, mid: null, high: null };

  for (let i = 0; i < n; i++) {
    const precip = obs.precipitation?.[i] ?? 0;
    const beforeLow = obs.low[i] ?? 0;
    const beforeMid = obs.mid[i] ?? 0;
    const beforeHigh = obs.high[i] ?? 0;
    let changed = false;

    for (const b of bands) {
      const sp = b.spread?.[i];
      if (sp == null || !Number.isFinite(sp) || sp < 4) continue;
      // 강수 중에는 저층 운량을 깎지 않습니다.
      if (b.key === 'low' && precip >= 0.15) continue;

      const mean = clamp(b.arr[i] ?? 0, 0, 100);
      const loModel = clamp(mean - sp, 0, 100);
      const hiModel = clamp(mean + sp, 0, 100);
      const span = hiModel - loModel;
      const isAsymClear = loModel <= 3 && hiModel >= 10;
      const isFullConflict = sp >= SPREAD_START_PCT && span >= 30;
      if (!isFullConflict && !isAsymClear) continue;

      const physPct = physicalBandSupportPct(obs, b.key, i);
      if (physPct == null) continue;

      let resolved = mean;
      let propWeight = 0;
      if (isFullConflict) {
        const conflictW = smoothstep(SPREAD_START_PCT, SPREAD_FULL_PCT, sp);
        if (conflictW <= 0.01) continue;
        const uRaw = clamp((physPct - loModel) / Math.max(1e-6, span), 0, 1);
        const targetPct = loModel + span * smoothstep(0.15, 0.85, uRaw);
        resolved = Math.round(clamp(mean * (1 - conflictW) + targetPct * conflictW, 0, 100) * 10) / 10;
        propWeight = conflictW;
      } else if (isAsymClear && physPct <= 14) {
        // 한 모델이 쾌청(<=3%)이고 연직 습도/운량도 건조하면 유령 구름 평균을 0% 쪽으로 수렴시킵니다.
        const zeroW = 1 - smoothstep(4, 14, physPct);
        const next = mean * (1 - zeroW * 0.9);
        resolved = next < 3 ? 0 : Math.round(clamp(next, 0, 100) * 10) / 10;
        propWeight = zeroW;
      } else {
        continue;
      }

      if (Math.abs(resolved - mean) >= 0.5) {
        b.arr[i] = resolved;
        changed = true;

        if (mean > 1) {
          if (!ratioByBand[b.key]) {
            ratioByBand[b.key] = new Array<number>(n).fill(1);
            weightByBand[b.key] = new Array<number>(n).fill(0);
          }
          ratioByBand[b.key]![i] = clamp(resolved / mean, 0, 2);
          weightByBand[b.key]![i] = propWeight;
        }
      }
    }

    if (changed && obs.total && obs.total[i] != null && Number.isFinite(obs.total[i])) {
      const colBefore = columnCover(beforeLow, beforeMid, beforeHigh);
      const colAfter = columnCover(obs.low[i] ?? 0, obs.mid[i] ?? 0, obs.high[i] ?? 0);
      const delta = colAfter - colBefore;
      if (Math.abs(delta) > 0.5) {
        const floor = Math.max(obs.low[i] ?? 0, obs.mid[i] ?? 0, obs.high[i] ?? 0);
        obs.total[i] = Math.round(clamp(obs.total[i] + delta, floor, 100) * 10) / 10;
      }
    }
  }

  // 인근 고리(8~28 km)에도 같은 격자 경계 오예보를 거리 감쇠로 부드럽게 전파
  if (!queriedHourly) return;
  const anyBandAdjusted = ratioByBand.low || ratioByBand.mid || ratioByBand.high;
  if (!anyBandAdjusted) return;

  for (const [key, h] of queriedHourly) {
    if (key === '0:0' || h === obs) continue;
    const dist = Number(key.split(':')[0]);
    if (!Number.isFinite(dist) || dist <= 0) continue;
    const wDist = Math.exp(-0.5 * (dist / NEAR_RING_SIGMA_KM) ** 2);
    if (wDist < 0.05) continue;

    const len = Math.min(n, h.time?.length ?? 0);
    for (let i = 0; i < len; i++) {
      const bL = h.low[i] ?? 0;
      const bM = h.mid[i] ?? 0;
      const bH = h.high[i] ?? 0;
      let ptChanged = false;

      (['low', 'mid', 'high'] as const).forEach((bk) => {
        const ratios = ratioByBand[bk];
        const weights = weightByBand[bk];
        if (!ratios || !weights) return;
        const w = wDist * weights[i];
        if (w <= 0.02) return;
        const r = ratios[i];
        if (Math.abs(r - 1) < 0.02) return;
        const prev = h[bk][i] ?? 0;
        if (prev <= 0.5) return;
        const effScale = 1 + (r - 1) * w;
        h[bk][i] = Math.round(clamp(prev * effScale, 0, 100) * 10) / 10;
        ptChanged = true;
      });

      if (ptChanged && h.total && h.total[i] != null && Number.isFinite(h.total[i])) {
        const colBefore = columnCover(bL, bM, bH);
        const colAfter = columnCover(h.low[i] ?? 0, h.mid[i] ?? 0, h.high[i] ?? 0);
        const delta = colAfter - colBefore;
        if (Math.abs(delta) > 0.5) {
          const floor = Math.max(h.low[i] ?? 0, h.mid[i] ?? 0, h.high[i] ?? 0);
          h.total[i] = Math.round(clamp(h.total[i] + delta, floor, 100) * 10) / 10;
        }
      }
    }
  }
}
