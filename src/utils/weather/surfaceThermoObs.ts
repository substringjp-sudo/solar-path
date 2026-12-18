/**
 * surfaceThermoObs.ts — METAR 지상 기온 · 이슬점으로 관측점 예보 t2m · td2m 을 고치고, 그 증분으로 주간 혼합층(역전) 높이를 고칩니다.
 *
 * - 높이 맞춤: 관측소 고도 → 관측점 지면 고도. 기온은 표준 감률 6.5 K/km, 이슬점은 혼합층 안 감률 1.8 K/km
 *   (비습이 보존되는 공기 덩이의 이슬점 하강률). 관측소 고도(`elevM`)가 없으면 높이 차를 모르므로 쓰지 않음.
 * - 무게: 구름 동화와 같은 시공간 핵(바람 이류 · 시간 감쇠, 저층). 이득 g = ΣK / (ΣK + R), R = (σ_o/σ_b)² ≈ 0.6
 *   (대표성 오차 1.2 K · 예보 오차 1.5 K). 예보의 하루 변화 모양은 그대로 두고 지금 관측과의 차만 핵 무게로 더함.
 * - 응답: LCL(적운 밑면 ≈ 125 m·(T − Td))이 따라 움직이고, 혼합층 깊이(경계층 pblM — 층적운 꼭대기 · 적운 깊이 한도)는
 *   건조단열 공기 덩이 방법으로 예보 단면과 만나는 높이의 차만큼 옮김. 밤(지면 냉각)엔 두 높이 모두 거의 0 이라 증분도 0.
 */
import type { CloudData } from './weatherTypes';

export const SURF_T_LAPSE = 6.5;   // K/km
export const SURF_TD_LAPSE = 1.8;  // K/km
export const SURF_R = 0.6;         // (σ_o/σ_b)²
/** 지면 가열 공기 덩이의 초과 온도(K, Holtslag 류 열기포 여분) — 예보 지상 기온 그대로면 깊이 0 이 되는 것 방지 */
export const PARCEL_EXCESS_K = 0.5;

export interface SurfThermoAcc { w: number; dT: number; dTd: number; n: number }
export const newSurfThermoAcc = (): SurfThermoAcc => ({ w: 0, dT: 0, dTd: 0, n: 0 });

/** 관측소 하나(기온 · 이슬점 · 고도)를 핵 무게 k 로 더함. 예보 값이 없거나 관측이 이상하면 무시. */
export function addSurfThermo(acc: SurfThermoAcc, m: { tempC?: number; dewC?: number; elevM?: number }, obs: Pick<CloudData, 't2mC' | 'td2mC'>, groundM: number, k: number): void {
  const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (!(k > 1e-4) || !fin(m.tempC) || !fin(m.dewC) || !fin(m.elevM) || !fin(obs.t2mC) || !fin(obs.td2mC) || m.dewC > m.tempC + 0.5) return;
  const dzKm = (groundM - m.elevM) / 1000;
  if (Math.abs(dzKm) > 1.5) return;   // 고도 차가 크면 감률 가정이 못 미더움(산꼭대기 · 골짜기 바닥)
  const t = m.tempC - SURF_T_LAPSE * dzKm, td = Math.min(t, m.dewC - SURF_TD_LAPSE * dzKm);
  acc.w += k; acc.dT += k * (t - obs.t2mC); acc.dTd += k * (td - obs.td2mC); acc.n++;
}

/**
 * 지면 위 혼합층 깊이(m) — 지상 기온 tSfcC 의 건조단열 공기 덩이가 환경 기온(지상 envSfcC + 단면 면들)보다 차가워지는 첫 높이.
 * 공기 덩이는 tSfcC + 0.5 K(열기포 여분)에서 출발. 단면이 없으면 null.
 */
export function mixedLayerDepthM(tSfcC: number, envSfcC: number, groundM: number, hs?: number[], ts?: number[]): number | null {
  if (!hs || !ts) return null;
  const env: { z: number; t: number }[] = [{ z: 0, t: envSfcC }];
  for (let i = 0; i < Math.min(hs.length, ts.length); i++) {
    const z = hs[i] - groundM;
    if (Number.isFinite(z) && Number.isFinite(ts[i]) && z > 20 && z < 6000) env.push({ z, t: ts[i] });
  }
  if (env.length < 2) return null;
  env.sort((a, b) => a.z - b.z);
  const excess = (z: number, tEnv: number) => tSfcC + PARCEL_EXCESS_K - 0.0098 * z - tEnv;   // 공기 덩이 − 환경(K)
  if (excess(0, env[0].t) <= 0) return 0;
  for (let i = 1; i < env.length; i++) {
    const a = env[i - 1], b = env[i], ea = excess(a.z, a.t), eb = excess(b.z, b.t);
    if (eb <= 0) return a.z + (b.z - a.z) * (ea / Math.max(ea - eb, 1e-6));
  }
  return env[env.length - 1].z;
}

/** 쌓인 증분을 out 에 적용(t2mC · td2mC · humidity · pblM). 쓴 이득을 돌려줌(0 = 안 고침). */
export function applySurfaceThermo(obs: CloudData, out: CloudData, acc: SurfThermoAcc, groundM: number): number {
  if (acc.w <= 1e-4 || obs.t2mC == null || obs.td2mC == null) return 0;
  const g = acc.w / (acc.w + SURF_R);
  const t = obs.t2mC + g * (acc.dT / acc.w);
  const td = Math.min(t, obs.td2mC + g * (acc.dTd / acc.w));
  out.t2mC = Math.round(t * 10) / 10;
  out.td2mC = Math.round(td * 10) / 10;
  const es = (c: number) => Math.exp((17.625 * c) / (c + 243.04));
  out.humidity = Math.round(Math.min(100, (100 * es(out.td2mC)) / es(out.t2mC)));
  if (typeof obs.pblM === 'number' && Number.isFinite(obs.pblM)) {
    const z0 = mixedLayerDepthM(obs.t2mC, obs.t2mC, groundM, obs.profileHeightM, obs.profileTempC);
    const z1 = mixedLayerDepthM(out.t2mC, obs.t2mC, groundM, obs.profileHeightM, obs.profileTempC);
    if (z0 != null && z1 != null) out.pblM = Math.round(Math.max(20, obs.pblM + (z1 - z0)));
  }
  return g;
}
