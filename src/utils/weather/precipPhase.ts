/**
 * precipPhase.ts — 내리는 물 가운데 **눈의 몫**(0 = 비, 1 = 눈)을 정하는 유일한 자리(2026-12-27).
 *
 * 왜: 비 · 눈 입자, 눈발이 만드는 뿌연 공기, Windows 화면, 적설 계산이 따로 정해 같은 0.8 °C 에서 눈이 38 % 이기도 85 % 이기도 했습니다.
 * 어떻게: 떨어지는 입자의 온도는 증발로 식은 습구온도에 가깝습니다(습구 ≈ 0.68·기온 + 0.32·이슬점). 습구 2.2 °C 위는 비, −0.4 °C 아래는 눈.
 * 결빙고도가 있으면 눈이 녹으며 떨어지는 거리(결빙고도 − 땅: 200 m 아래면 눈, 650 m 위면 비)를 35 % 섞습니다. 모델 신적설은 하한입니다.
 */
export interface PrecipPhaseInput {
  t2mC?: number | null;
  td2mC?: number | null;
  freezingLevelM?: number | null;
  snowfallCm?: number | null;
  precipitation?: number | null;
}
const fin = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** `groundM` 땅 높이(해발 m), `aglM` 보는 높이(땅에서 m, 기온은 6.5 °C/km 로 낮춤). 기온도 결빙고도도 없으면 신적설 몫만(없으면 0). */
export function snowFractionOf(o: PrecipPhaseInput | null | undefined, groundM = 0, aglM = 0): number {
  if (!o) return 0;
  const lapse = aglM * 0.0065;
  const tWet = fin(o.t2mC) ? (fin(o.td2mC) ? o.t2mC * 0.68 + Math.min(o.td2mC, o.t2mC) * 0.32 : o.t2mC) - lapse : NaN;
  const byTemp = clamp01((2.2 - tWet) / 2.6);
  const byLevel = fin(o.freezingLevelM) ? clamp01((650 - (o.freezingLevelM - groundM - aglM)) / 450) : NaN;
  const phase = Number.isNaN(tWet) ? (Number.isNaN(byLevel) ? 0 : byLevel) : Number.isNaN(byLevel) ? byTemp : byTemp * 0.65 + byLevel * 0.35;
  const fall = fin(o.snowfallCm) ? Math.max(0, o.snowfallCm) : 0;
  const rate = Math.max(fall, fin(o.precipitation) ? o.precipitation : 0);
  return fall > 0 ? Math.max(phase, clamp01(fall / Math.max(0.1, rate))) : phase;
}
