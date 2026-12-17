/**
 * deckBaseObs.ts — 공항 관측(METAR)의 **층별 덱 밑면**을 장면 구름 밑면까지 잇습니다(2026-12-18).
 *
 * 왜: 관측점 동화가 저층 밑면(`lowDeckBaseKm`)을 고쳐도 볼륨 구름은 예보 단면 덱(`classifyGenus` → `forecast.lowBaseKm`)과
 * 기압면 운량 단면(흐린 날 채우기 `fillProfileOf`)을 그대로 써서 "BKN008" 이 와도 구름 밑면이 예보 높이에 머물렀고,
 * 중층 밑면(BKN080 등)은 아예 쓰이지 않았습니다.
 *
 * 방법:
 *   1. 공항마다 띠별 밑면(`metar.metarBandBaseKmAgl` — SCT 이상 가장 낮은 층)을 시공간 핵 무게(바람 이류 포함)로 모읍니다.
 *   2. 목표 밑면 = 예보 덱 밑면 + (관측 − 예보) × 그 층 운량 동화 이득 — 관측이 멀거나 오래되면 이득이 작아 예보 그대로.
 *   3. 기압면 운량 단면에서 그 덱을 목표 높이로 옮깁니다(두께 유지, 덱 위 · 아래 맑은 칸은 늘거나 줄어 이어짐 — 높이 사상).
 *      → 종류 판정 · 흐린 날 채우기 · 산 위 구름 속 판정이 모두 같은 단면을 봄.
 *   4. 종류 판정 결과(`GenusForecast`)의 밑면은 목표값 그대로(단면은 기압면 간격 ±125 m 로만 알므로), 두께는 예보 것.
 *
 * 판정: `tools/shader-preview/verify-deck-base.js`.
 */
import type { CloudData } from './weatherTypes';
import type { GenusForecast } from './cloudGenusForecast';
import { bandDeck, LAYER_BAND_KM, type ProfileLevel } from './cloudProfile';

export interface DeckBaseAcc { lS: number; lW: number; mS: number; mW: number }
export const newDeckBaseAcc = (): DeckBaseAcc => ({ lS: 0, lW: 0, mS: 0, mW: 0 });

/** 관측 무게 합이 이 값 아래면(가까운 공항 없음) 밑면을 쓰지 않습니다. */
export const DECK_BASE_MIN_W = 0.25;
/** 예보 덱이 없을 때 두께(km). */
const LOW_THICK_KM = 0.8, MID_THICK_KM = 1.0;
/** 이보다 작게 옮기는 것은 무시(km) — 기압면 간격보다 훨씬 작음. */
const MIN_SHIFT_KM = 0.03;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 공항 하나의 밑면(지상 위 km)을 핵 무게 w 로 더합니다. */
export function addDeckBase(acc: DeckBaseAcc, band: 'low' | 'mid', baseKmAgl: number | null, w: number): void {
  if (baseKmAgl == null || !Number.isFinite(baseKmAgl) || !(w > 1e-4)) return;
  if (band === 'low') { acc.lS += w * baseKmAgl; acc.lW += w; } else { acc.mS += w * baseKmAgl; acc.mW += w; }
}

function levelsOf(o: CloudData): ProfileLevel[] {
  const hs = o.profileHeightM, cs = o.profileCoverPct, out: ProfileLevel[] = [];
  if (!hs || !cs) return out;
  for (let i = 0; i < Math.min(hs.length, cs.length); i++) if (Number.isFinite(hs[i]) && Number.isFinite(cs[i])) out.push({ pressureHPa: 0, heightM: hs[i], coverPct: cs[i] });
  return out.sort((a, b) => a.heightM - b.heightM);
}
const deckOf = (lv: ProfileLevel[], band: 'low' | 'mid') => (lv.length ? (band === 'low' ? bandDeck(lv, 0, LAYER_BAND_KM.lowTop) : bandDeck(lv, LAYER_BAND_KM.lowTop, LAYER_BAND_KM.midTop)) : null);

/**
 * 동화 결과 `out` 에 관측 밑면을 적습니다: 저층 덱 밑면 · 윗면(이득만큼 섞고 두께 유지 — 강수 · 장면 키가 씀)과
 * 장면용 목표 밑면 `metarBaseKm`(해발 km). 예보 덱은 동화 전 `obs` 의 단면에서.
 */
export function applyObservedBases(obs: CloudData, out: CloudData, acc: DeckBaseAcc, groundM: number, gainLow: number, gainMid: number): void {
  const g0 = groundM / 1000, lv = levelsOf(obs);
  const mb: NonNullable<CloudData['metarBaseKm']> = {};
  if (acc.lW >= DECK_BASE_MIN_W && out.low > 2) {
    // 예보 밑면: 단면 덱, 없으면 시간 자료의 저층 덱 — 목표는 장면 · 강수 · 키가 같은 값을 씀
    const obsBaseKm = g0 + acc.lS / acc.lW, g = clamp01(gainLow);
    const d = deckOf(lv, 'low'), cur = d?.baseKm ?? (Number.isFinite(obs.lowDeckBaseKm) ? obs.lowDeckBaseKm! : null);
    const next = cur != null ? cur + (obsBaseKm - cur) * g : obsBaseKm;
    const oldThick = d ? Math.max(0.3, d.topKm - d.baseKm) : obs.lowDeckBaseKm != null && obs.lowDeckTopKm != null && Number.isFinite(obs.lowDeckTopKm - obs.lowDeckBaseKm)
      ? Math.max(0.3, obs.lowDeckTopKm - obs.lowDeckBaseKm) : LOW_THICK_KM;
    out.lowDeckBaseKm = next;
    out.lowDeckTopKm = next + oldThick;
    mb.low = next;
  }
  if (acc.mW >= DECK_BASE_MIN_W && out.mid > 2) {
    const obsBaseKm = g0 + acc.mS / acc.mW, fc = deckOf(lv, 'mid')?.baseKm;
    mb.mid = fc != null ? fc + (obsBaseKm - fc) * clamp01(gainMid) : obsBaseKm;
  }
  if (mb.low != null || mb.mid != null) out.metarBaseKm = mb;
}

/** 단조 꺾은선 사상: xs → ys 의 역(ys 축에서 y → x). */
function invPiecewise(y: number, xs: readonly number[], ys: readonly number[]): number {
  for (let k = 1; k < ys.length; k++) if (y <= ys[k]) { const t = (y - ys[k - 1]) / Math.max(1e-9, ys[k] - ys[k - 1]); return xs[k - 1] + (xs[k] - xs[k - 1]) * t; }
  return xs[xs.length - 1];
}
/** 높이(m)에서 단면 운량 — 이웃 면 사이 선형. */
function coverAt(lv: readonly ProfileLevel[], zM: number): number {
  if (zM <= lv[0].heightM) return lv[0].coverPct;
  for (let k = 1; k < lv.length; k++) if (zM <= lv[k].heightM) { const t = (zM - lv[k - 1].heightM) / Math.max(1e-6, lv[k].heightM - lv[k - 1].heightM); return lv[k - 1].coverPct + (lv[k].coverPct - lv[k - 1].coverPct) * t; }
  return lv[lv.length - 1].coverPct;
}

/**
 * `out.profileCoverPct` 의 저 · 중층 덱을 `metarBaseKm` 목표 밑면으로 옮깁니다 — 높이 사상 [바닥, 밑면, 윗면, 위 고정점] →
 * [바닥, 목표, 목표+두께, 위 고정점], 각 기압면 높이의 새 운량 = 사상 전 높이의 운량. 바닥 · 위 고정점 밖은 그대로.
 */
export function remapProfileToBases(out: CloudData): void {
  const mb = out.metarBaseKm, hs = out.profileHeightM, cs = out.profileCoverPct;
  if (!mb || !hs || !cs || hs.length !== cs.length) return;
  let lv = levelsOf(out);
  if (lv.length < 3) return;
  const next = cs.slice();
  for (const band of ['low', 'mid'] as const) {
    const target = mb[band], deck = deckOf(lv, band);
    if (target == null || !deck || Math.abs(target - deck.baseKm) < MIN_SHIFT_KM) continue;
    const thick = Math.max(0.1, deck.topKm - deck.baseKm);
    const zA = Math.min(band === 'low' ? lv[0].heightM / 1000 : LAYER_BAND_KM.lowTop, Math.min(deck.baseKm, target) - 0.05);
    const zB = Math.max(deck.topKm, target + thick) + 0.5;
    const xs = [zA, deck.baseKm, deck.topKm, zB], ys = [zA, target, target + thick, zB];
    const src = lv;
    for (let i = 0; i < hs.length; i++) {
      const zKm = hs[i] / 1000;
      if (!Number.isFinite(zKm) || zKm <= zA || zKm >= zB) continue;
      next[i] = Math.round(coverAt(src, invPiecewise(zKm, xs, ys) * 1000) * 10) / 10;
    }
    out.profileCoverPct = next.slice();
    lv = levelsOf(out);
  }
}

/** 종류 판정 결과의 저 · 중층 덱 밑면을 관측 목표로 — 두께는 예보 것, 위 덱과 겹치지 않게. 관측이 없으면 그대로. */
export function withObservedBases(f: GenusForecast, obs: CloudData | null | undefined): GenusForecast {
  const mb = obs?.metarBaseKm;
  if (!mb) return f;
  const r: GenusForecast = { ...f };
  if (mb.low != null) {
    const th = r.lowBaseKm != null && r.lowTopKm != null ? Math.max(0.1, r.lowTopKm - r.lowBaseKm) : LOW_THICK_KM;
    r.lowBaseKm = mb.low; r.lowTopKm = mb.low + th;
  }
  if (mb.mid != null) {
    const th = r.midBaseKm != null && r.midTopKm != null ? Math.max(0.1, r.midTopKm - r.midBaseKm) : MID_THICK_KM;
    r.midBaseKm = mb.mid; r.midTopKm = mb.mid + th;
    if (r.highBaseKm != null && r.midTopKm > r.highBaseKm) r.midTopKm = Math.max(r.midBaseKm + 0.1, r.highBaseKm);
  }
  if (r.lowBaseKm != null && r.lowTopKm != null && r.midBaseKm != null && r.lowTopKm > r.midBaseKm) r.lowTopKm = Math.max(r.lowBaseKm + 0.1, r.midBaseKm);
  return r;
}
