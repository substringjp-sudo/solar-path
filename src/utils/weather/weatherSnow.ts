/** 시간별 적설 깊이 — weather.ts 에서 분리. */
import { snowFractionOf } from './precipPhase';
import type { HourlyCloudData } from './weatherTypes';
/**
 * 열역학 시계열을 관측점 시각 **문자열**에 맞춰 붙입니다. 짝이 없는 시각은 NaN — 바람처럼 앞 시각을 물려받지 않습니다
 * (CAPE·결빙고도를 지어내면 종류 판정이 통째로 바뀝니다).
 */
export function computeHourlySnowDepthCm(
  hourly: HourlyCloudData,
  sdM?: number[],
  sfCm?: number[],
): number[] {
  const n = hourly.time.length;
  const depthCm = new Array<number>(n);
  let accCm = 0;
  for (let i = 0; i < n; i++) {
    const apiCm = sdM && Number.isFinite(sdM[i]) ? Math.max(0, sdM[i] * 100) : NaN;
    const tempC = hourly.t2mC?.[i];
    const tdC = hourly.td2mC?.[i];
    const wetBulbApprox = Number.isFinite(tempC) && Number.isFinite(tdC)
      ? (tempC! * 0.65 + tdC! * 0.35)
      : (Number.isFinite(tempC) ? tempC! : 5);
    const precipMm = Math.max(0, hourly.precipitation?.[i] ?? 0);
    const snowFrac = snowFractionOf({ t2mC: tempC, td2mC: tdC });
    const stepSnowCm = sfCm && Number.isFinite(sfCm[i])
      ? Math.max(0, sfCm[i])
      : precipMm * snowFrac * (wetBulbApprox < -2 ? 1.15 : 0.95);
    const ghi = Math.max(0, hourly.shortwaveRadiation?.[i] ?? 0);
    const meltCm = (Number.isFinite(tempC) && tempC! > 0.6 ? (tempC! - 0.6) * 0.22 : 0) + ghi * 0.0012;
    if (Number.isFinite(apiCm) && i === 0) accCm = apiCm;
    accCm = Math.max(0, accCm + stepSnowCm - meltCm);
    depthCm[i] = Number.isFinite(apiCm) ? Math.max(apiCm, accCm) : accCm;
  }
  return depthCm;
}
