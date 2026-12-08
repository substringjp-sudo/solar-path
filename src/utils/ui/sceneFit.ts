/**
 * sceneFit.ts — 저장한 장면(자리·고도·방향)이 지금 서 있는 곳·보는 방향과 얼마나 맞는지.
 * 허용 오차는 방향이 가장 빡빡하고, 자리는 그보다 널널하고, 고도는 가장 널널합니다.
 * (날짜·시간은 오차가 아니라 카메라의 자동 촬영 카운트다운이 씁니다 — `autoStartState`.)
 */
import { distanceM } from '../terrain/geoMove';

export const FIT_TOL = { dirDeg: 3, posM: 40, altM: 25 } as const;

type Lang = 'ko' | 'en' | 'ja';
const RAD = Math.PI / 180;

/** 두 시선(방위·고도각) 사이 각(도). */
export function dirSeparationDeg(az1: number, el1: number, az2: number, el2: number): number {
  const c = Math.sin(el1 * RAD) * Math.sin(el2 * RAD) + Math.cos(el1 * RAD) * Math.cos(el2 * RAD) * Math.cos((az1 - az2) * RAD);
  return Math.acos(Math.max(-1, Math.min(1, c))) / RAD;
}

export interface SceneFit {
  posM: number;
  posOk: boolean;
  /** 지금 자리 − 저장한 자리의 눈 해발(m). 모르면 null. */
  altDiffM: number | null;
  altOk: boolean | null;
  dirDeg: number | null;
  dirOk: boolean | null;
}

export function sceneFit(
  sc: { latitude: number; longitude: number; azDeg: number; elDeg: number },
  here: { latitude: number; longitude: number },
  altDiffM: number | null,
  cam: { azDeg: number; elDeg: number } | null,
): SceneFit {
  const posM = distanceM({ latitude: sc.latitude, longitude: sc.longitude }, here);
  const dirDeg = cam ? dirSeparationDeg(sc.azDeg, sc.elDeg, cam.azDeg, cam.elDeg) : null;
  return {
    posM,
    posOk: posM <= FIT_TOL.posM,
    altDiffM,
    altOk: altDiffM == null ? null : Math.abs(altDiffM) <= FIT_TOL.altM,
    dirDeg,
    dirOk: dirDeg == null ? null : dirDeg <= FIT_TOL.dirDeg,
  };
}

const mark = (ok: boolean | null) => (ok == null ? '·' : ok ? '✓' : '✗');
const dist = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)}km` : `${Math.round(m)}m`);

/** "자리 12m ✓ · 고도 +3m ✓ · 방향 1.2° ✓" */
export function sceneFitText(f: SceneFit, lang: Lang): string {
  const w = lang === 'en' ? ['Spot', 'Alt', 'Aim'] : lang === 'ja' ? ['位置', '高度', '向き'] : ['자리', '고도', '방향'];
  const alt = f.altDiffM == null ? '?' : `${f.altDiffM >= 0 ? '+' : '−'}${Math.round(Math.abs(f.altDiffM))}m`;
  const dir = f.dirDeg == null ? '?' : `${f.dirDeg.toFixed(1)}°`;
  return `${w[0]} ${dist(f.posM)} ${mark(f.posOk)} · ${w[1]} ${alt} ${mark(f.altOk)} · ${w[2]} ${dir} ${mark(f.dirOk)}`;
}
