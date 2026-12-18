/**
 * cloudEnvTexture.ts — 실험(기본 끔: 설정 `cloudEnvTexture`): 구름을 둘러싼 공기가 구름 질감 · 밝기에 주는 세 가지를 층(레인)마다 배율로.
 *
 * 1. 에어로졸 → Twomey: 물방울 수 N ∝ AOD^0.5(Nakajima 2001 류 관측 기울기), 같은 액체 물 경로에서 τ ∝ N^(1/3)
 *    → 밀도 배율 (AOD/0.25)^(1/6). 기준 0.25 는 GENUS_MICRO 의 N(동아시아 대륙성 중간값)이 맞춘 대기. 오염 → 밑면 어둡고 꼭대기 밝음.
 * 2. 결빙: 운종으로 0/1 이던 빙정 비율을 층 가운데 기온의 혼합상 빙정 몫(`iceFraction`, 베르게론)으로 — 영하 깊은 고층운 · 고적운은
 *    얼음 위상(앞쪽 산란 g 0.65, 원거리 소광 낮음). 꼭대기가 아니라 가운데: 적란운 탑은 꼭대기만 얼고 몸통은 물. 얼음 운종(ci · cs · 모루)은 그대로 1.
 * 3. 건조 공기 → 가장자리 침식: 둘레 공기의 포화 부족(1 − RH)에 비례해 증발 혼합이 가장자리를 깎음 — 층 가운데 높이 RH 로
 *    침식 세기 배율 1 + 1.2·(0.8 − RH), 0.75~1.5(RH 80 % = 지금 그대로).
 * (역전 → 평평한 꼭대기는 이미 cloudSkeleton 이 역전 높이로 자르고, 4 단계에서 관측으로 고침. 기후 표는 AOD · RH 가 예보로 오므로 뺌.)
 */
import { GENUS_MICRO, iceFraction, thermoAt, type ThermoInput } from './cloudPhysics';
import type { GenusKey } from './cloudGenusKey';

export interface CloudEnvFactors { densMul: number; iceFrac: number; erodeMul: number }
export const AOD_REF = 0.25;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

export function cloudEnvFactors(genus: GenusKey, baseM: number, heightM: number, th?: ThermoInput | null): CloudEnvFactors {
  const m = GENUS_MICRO[genus];
  const iceGenus = !m || m.phase === 'ice';
  const aod = th?.aod550;
  const densMul = !iceGenus && typeof aod === 'number' && Number.isFinite(aod) ? Math.pow(clamp(aod / AOD_REF, 0.2, 6), 1 / 6) : 1;
  const iceFrac = iceGenus ? 1 : th ? clamp(iceFraction(thermoAt(baseM + Math.max(0, heightM) / 2, th).tC), 0, 1) : 0;
  let erodeMul = 1;
  const rl = th?.rhLevels;
  if (rl?.length) {
    const zMid = baseM + heightM / 2;
    let best = rl[0];
    for (const q of rl) if (Math.abs(q.zM - zMid) < Math.abs(best.zM - zMid)) best = q;
    if (Number.isFinite(best.rhPct)) erodeMul = clamp(1 + 1.2 * (0.8 - best.rhPct / 100), 0.75, 1.5);
  }
  return { densMul, iceFrac, erodeMul };
}

/** 레인 4 개 캐시 — 같은 열역학 객체 · 운종 · 높이면 다시 안 셈(매 프레임 부름). */
export function createCloudEnvLanes() {
  const keys: string[] = ['', '', '', ''], refs: unknown[] = [null, null, null, null];
  const vals: CloudEnvFactors[] = [0, 1, 2, 3].map(() => ({ densMul: 1, iceFrac: 0, erodeMul: 1 }));
  return (i: number, genus: GenusKey, baseM: number, heightM: number, th?: ThermoInput | null): CloudEnvFactors => {
    const k = `${genus}|${Math.round(baseM)}|${Math.round(heightM)}`;
    if (k !== keys[i] || th !== refs[i]) { keys[i] = k; refs[i] = th; vals[i] = cloudEnvFactors(genus, baseM, heightM, th); }
    return vals[i];
  };
}
