/**
 * spatialThermoField.ts — 다중 지점 × 고도별 기온·상대습도 2D 공간장(768 km) 생성 및 샘플러.
 *
 * 관측점 1곳의 기온·습도(925/850/700/500 hPa)를 768 km 전역에 일괄 적용하는 대신,
 * 관측점(0 km) + 외곽 8개 열역학 앵커(정방위 4점 100 km + 대각 4점 240 km)의
 * 고도별 기온·습도를 2-패스 Barnes 가우시안 보간으로 64×64 공간장(12 km/셀)에 구축합니다.
 *
 * 소비자:
 *  - `liveScene.ts` (`macroRingStage`): 중층 고리 점마다 현지 중층 습도·기온으로 Sundqvist 게이트 적용
 *  - `satelliteCloud.ts` (`assimilateSatRing`): 점마다 현지 2m 기온·고도별 기온 단면·하층 습도로 IR 구름 판정
 *  - `gpuWeatherSim.ts` / `gpuCloudGrowthSim.ts`: 64×64 RGBA 텍스처로 공간 수증기(R)·중층습도(G)·불안정도(B)·지상기온(A) 전달
 */
import type { CloudData, SpatialThermoPoint } from './weatherTypes';

/** 외곽 열역학 앵커 배치: 정방위 4점(100 km) + 대각 4점(240 km) = 8점 (관측점 포함 총 9점). */
export const OUTER_THERMO_ANCHORS: readonly { distKm: number; azDeg: number }[] = [
  { distKm: 100, azDeg: 0 },
  { distKm: 100, azDeg: 90 },
  { distKm: 100, azDeg: 180 },
  { distKm: 100, azDeg: -90 },
  { distKm: 240, azDeg: 45 },
  { distKm: 240, azDeg: 135 },
  { distKm: 240, azDeg: -135 },
  { distKm: 240, azDeg: -45 },
];

/** 외곽 열역학 API 변수 10개(Open-Meteo 10변수 가중치 1.0× 상한 내). */
export const OUTER_THERMO_VARS = [
  'temperature_2m',
  'dew_point_2m',
  'temperature_925hPa',
  'temperature_850hPa',
  'temperature_700hPa',
  'temperature_500hPa',
  'relative_humidity_925hPa',
  'relative_humidity_850hPa',
  'relative_humidity_700hPa',
  'relative_humidity_500hPa',
] as const;

export interface SpatialThermoField {
  readonly n: number;
  readonly extentKm: number;
  readonly cellKm: number;
  /** 지표 2m 기온 (°C) */
  readonly t2mGrid: Float32Array;
  /** 하층 850 hPa 기온 (°C) */
  readonly tLowGrid: Float32Array;
  /** 중층 700~500 hPa 대표 기온 (°C) */
  readonly tMidGrid: Float32Array;
  /** 하층 925~850 hPa 상대습도 (%) */
  readonly rhLowGrid: Float32Array;
  /** 중층 700~500 hPa 최대 상대습도 (%) */
  readonly rhMidGrid: Float32Array;
  /** 경계층~하층 수증기 잠재량 [0..1] (GPU PDE 기저 수증기장) */
  readonly qMesoGrid: Float32Array;
  /** 대기 연직 감률 기반 불안정도 [0..1] (t850 − t500 정규화) */
  readonly instabilityGrid: Float32Array;
  /** GPU 텍스처 캐시 갱신 판별용 경량 서명 */
  readonly signature: string;
}

export interface SpatialThermoSample {
  t2mC: number;
  tLowC: number;
  tMidC: number;
  rhLowPct: number;
  rhMidPct: number;
  qMeso: number;
  instability: number;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** 경계층 + 하층 수증기 잠재량(0.08~1): 지면 45 % + 925 · 850 · 700 hPa 습도 가중 평균 55 %. 공간장과 관측점(`cloudWeather.cloudAirOf`)이 같은 식. */
export function mesoMoistureOf(rhSurfPct: number, rh925: number, rh850: number, rh700: number): number {
  return clamp((0.45 * rhSurfPct + 0.55 * (0.40 * rh925 + 0.35 * rh850 + 0.25 * rh700)) / 100, 0.08, 1);
}

/** 관측점 CloudData 에서 925/850/700/500 hPa 기온·습도를 추출해 중심점(0, 0) 샘플을 만듭니다. */
function observerThermoPoint(obs: CloudData): SpatialThermoPoint | null {
  // THERMO_TEMP_LEVELS = [1000,975,950,925,900,850,800,750,700,600,500,400,300,250,200]
  // 인덱스: 925->3, 850->5, 700->8, 500->10
  // THERMO_RH_LEVELS = [1000,975,950,925,900,850,800,750,700,600,500,400,300]
  // 인덱스: 925->3, 850->5, 700->8, 500->10
  const pt = obs.profileTempC;
  const pr = obs.profileRhPct;
  const t2mC = obs.t2mC != null && Number.isFinite(obs.t2mC) ? obs.t2mC : NaN;
  const td2mC = obs.td2mC != null && Number.isFinite(obs.td2mC) ? obs.td2mC : NaN;
  const pick = (arr: number[] | undefined, idx: number, fallback: number): number => {
    const v = arr?.[idx];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  const baseT = Number.isFinite(t2mC) ? t2mC : 15;
  const t925C = pick(pt, 3, baseT - 4.5);
  const t850C = pick(pt, 5, baseT - 9.5);
  const t700C = pick(pt, 8, baseT - 19.5);
  const t500C = pick(pt, 10, baseT - 35.5);
  const surfRh = obs.humidity != null && Number.isFinite(obs.humidity) ? obs.humidity : 60;
  const rh925 = pick(pr, 3, surfRh);
  const rh850 = pick(pr, 5, surfRh * 0.9);
  const rh700 = pick(pr, 8, 50);
  const rh500 = pick(pr, 10, 40);
  if (!Number.isFinite(t2mC) && !pt?.some(Number.isFinite) && !pr?.some(Number.isFinite)) return null;
  return {
    xKm: 0,
    yKm: 0,
    t2mC: Number.isFinite(t2mC) ? t2mC : baseT,
    td2mC: Number.isFinite(td2mC) ? td2mC : (baseT - 6),
    t925C,
    t850C,
    t700C,
    t500C,
    rh925,
    rh850,
    rh700,
    rh500,
  };
}

/** 2-패스 가우시안 Barnes 보간(64×64 격자 × ≤9개 앵커 → <0.5ms). */
function barnes2Pass(
  xs: Float32Array,
  ys: Float32Array,
  vals: Float32Array,
  count: number,
  n: number,
  extentKm: number,
  sigma1Km = 165,
  sigma2Km = 90,
): Float32Array {
  const out = new Float32Array(n * n);
  const cellKm = extentKm / n;
  const inv2s1 = 0.5 / (sigma1Km * sigma1Km);
  const inv2s2 = 0.5 / (sigma2Km * sigma2Km);

  // 1차 패스: 격자점 평가 + 앵커 위치 잔차 계산
  const res = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    let ws = 0, vs = 0;
    for (let m = 0; m < count; m++) {
      const dx = xs[k] - xs[m], dy = ys[k] - ys[m];
      const w = Math.exp(-(dx * dx + dy * dy) * inv2s1);
      ws += w;
      vs += w * vals[m];
    }
    res[k] = vals[k] - (ws > 1e-12 ? vs / ws : vals[k]);
  }

  for (let j = 0; j < n; j++) {
    const gy = (j - n / 2 + 0.5) * cellKm;
    for (let i = 0; i < n; i++) {
      const gx = (i - n / 2 + 0.5) * cellKm;
      let ws1 = 0, vs1 = 0, ws2 = 0, vs2 = 0;
      for (let k = 0; k < count; k++) {
        const dx = gx - xs[k], dy = gy - ys[k];
        const d2 = dx * dx + dy * dy;
        const w1 = Math.exp(-d2 * inv2s1);
        const w2 = Math.exp(-d2 * inv2s2);
        ws1 += w1;
        vs1 += w1 * vals[k];
        ws2 += w2;
        vs2 += w2 * res[k];
      }
      const p1 = ws1 > 1e-12 ? vs1 / ws1 : vals[0];
      const p2 = ws2 > 1e-12 ? vs2 / ws2 : 0;
      out[j * n + i] = p1 + p2;
    }
  }
  return out;
}

/**
 * 관측점 `obs` 와 외곽 열역학 점들(`obs.spatialThermo`)을 합쳐 64×64 2D 공간 T/RH 장을 구축합니다.
 * 외곽 앵커가 2개 미만이면 null 을 반환해 기존 국지 감쇠 폴백을 쓰게 합니다.
 */
export function buildSpatialThermoField(
  obs: CloudData,
  outerPoints?: SpatialThermoPoint[],
  n = 64,
  extentKm = 768,
): SpatialThermoField | null {
  const srcOuter = outerPoints ?? obs.spatialThermo;
  if (!srcOuter || srcOuter.length < 2) return null;

  const pts: SpatialThermoPoint[] = [];
  const obsPt = observerThermoPoint(obs);
  if (obsPt) pts.push(obsPt);
  for (const p of srcOuter) {
    if (Number.isFinite(p.xKm) && Number.isFinite(p.yKm) && (Number.isFinite(p.t2mC) || Number.isFinite(p.rh700))) {
      pts.push(p);
    }
  }
  if (pts.length < 3) return null;

  const count = pts.length;
  const xs = new Float32Array(count);
  const ys = new Float32Array(count);
  const vT2m = new Float32Array(count);
  const vTLow = new Float32Array(count);
  const vTMid = new Float32Array(count);
  const vRhLow = new Float32Array(count);
  const vRhMid = new Float32Array(count);
  const vQMeso = new Float32Array(count);
  const vInstab = new Float32Array(count);

  const fallbackT2m = obsPt?.t2mC ?? 15;
  let sig = `${n}|${extentKm}|${count}`;
  for (let k = 0; k < count; k++) {
    const p = pts[k];
    xs[k] = p.xKm;
    ys[k] = p.yKm;
    const t2 = Number.isFinite(p.t2mC) ? p.t2mC : fallbackT2m;
    const td2 = Number.isFinite(p.td2mC) ? p.td2mC : (t2 - 6);
    const t850 = Number.isFinite(p.t850C) ? p.t850C : (t2 - 9.5);
    const t700 = Number.isFinite(p.t700C) ? p.t700C : (t2 - 19.5);
    const t500 = Number.isFinite(p.t500C) ? p.t500C : (t2 - 35.5);
    const rh925 = Number.isFinite(p.rh925) ? clamp(p.rh925, 0, 100) : 60;
    const rh850 = Number.isFinite(p.rh850) ? clamp(p.rh850, 0, 100) : rh925;
    const rh700 = Number.isFinite(p.rh700) ? clamp(p.rh700, 0, 100) : 50;
    const rh500 = Number.isFinite(p.rh500) ? clamp(p.rh500, 0, 100) : 40;

    // 얼음 포화 보정 포함 중층 대표 습도(700 vs 500 hPa 중 구름 유지에 유리한 쪽)
    const esRatio = (tC: number) => (tC < 0 ? Math.exp((17.62 * tC) / (243.12 + tC)) / Math.exp((22.46 * tC) / (272.62 + tC)) : 1);
    const rh700Eff = rh700 * esRatio(t700);
    const rh500Eff = rh500 * esRatio(t500);
    const use500 = rh500Eff > rh700Eff;

    vT2m[k] = t2;
    vTLow[k] = t850;
    vTMid[k] = use500 ? t500 : t700;
    vRhLow[k] = Math.max(rh925, rh850);
    vRhMid[k] = use500 ? rh500 : rh700;

    // 경계층 + 하층 수증기 잠재량 [0..1]
    const rhSurf = 100 * Math.min(1, Math.exp((17.62 * td2) / (243.12 + td2) - (17.62 * t2) / (243.12 + t2)));
    vQMeso[k] = mesoMoistureOf(rhSurf, rh925, rh850, rh700);

    // 850→500 hPa 기온감률(표준 ~22°C, 불안정 ≥28°C, 안정 ≤16°C) 기반 공간 불안정도 [0..1]
    const lapse = t850 - t500;
    vInstab[k] = clamp((lapse - 16.0) / 14.0, 0.05, 1.0);

    sig += `|${Math.round(t2 * 2)},${Math.round(vRhLow[k])},${Math.round(vRhMid[k])}`;
  }

  return {
    n,
    extentKm,
    cellKm: extentKm / n,
    t2mGrid: barnes2Pass(xs, ys, vT2m, count, n, extentKm),
    tLowGrid: barnes2Pass(xs, ys, vTLow, count, n, extentKm),
    tMidGrid: barnes2Pass(xs, ys, vTMid, count, n, extentKm),
    rhLowGrid: barnes2Pass(xs, ys, vRhLow, count, n, extentKm),
    rhMidGrid: barnes2Pass(xs, ys, vRhMid, count, n, extentKm),
    qMesoGrid: barnes2Pass(xs, ys, vQMeso, count, n, extentKm),
    instabilityGrid: barnes2Pass(xs, ys, vInstab, count, n, extentKm),
    signature: sig,
  };
}

function bilinearSample(grid: Float32Array, n: number, fx: number, fy: number): number {
  const x = clamp(fx, 0, n - 1);
  const y = clamp(fy, 0, n - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(n - 1, x0 + 1), y1 = Math.min(n - 1, y0 + 1);
  const tx = x - x0, ty = y - y0;
  const r0 = y0 * n, r1 = y1 * n;
  const a = grid[r0 + x0] * (1 - tx) + grid[r0 + x1] * tx;
  const b = grid[r1 + x0] * (1 - tx) + grid[r1 + x1] * tx;
  return a * (1 - ty) + b * ty;
}

/** (xKm=+동, yKm=+북) 위치의 고도별 기온·습도·수증기·불안정도를 쌍선형 샘플링합니다. */
export function sampleSpatialThermoAt(field: SpatialThermoField, xKm: number, yKm: number): SpatialThermoSample {
  const fx = xKm / field.cellKm + field.n * 0.5 - 0.5;
  const fy = yKm / field.cellKm + field.n * 0.5 - 0.5;
  return {
    t2mC: bilinearSample(field.t2mGrid, field.n, fx, fy),
    tLowC: bilinearSample(field.tLowGrid, field.n, fx, fy),
    tMidC: bilinearSample(field.tMidGrid, field.n, fx, fy),
    rhLowPct: clamp(bilinearSample(field.rhLowGrid, field.n, fx, fy), 0, 100),
    rhMidPct: clamp(bilinearSample(field.rhMidGrid, field.n, fx, fy), 0, 100),
    qMeso: clamp(bilinearSample(field.qMesoGrid, field.n, fx, fy), 0.08, 1),
    instability: clamp(bilinearSample(field.instabilityGrid, field.n, fx, fy), 0.05, 1),
  };
}

/**
 * 64×64 공간 열역학장을 GPU DataTexture 용 RGBA8 바이트 배열로 패킹합니다.
 * - R: qMeso [0..1]
 * - G: rhMid / 100 [0..1]
 * - B: instability [0..1]
 * - A: 정규화 지표 기온 (t2mC ∈ [-30, +40] °C → [0..1])
 */
export function packSpatialThermoRgba(field: SpatialThermoField): Uint8Array {
  const total = field.n * field.n;
  const out = new Uint8Array(total * 4);
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    out[o] = Math.round(clamp(field.qMesoGrid[i], 0, 1) * 255);
    out[o + 1] = Math.round(clamp(field.rhMidGrid[i] / 100, 0, 1) * 255);
    out[o + 2] = Math.round(clamp(field.instabilityGrid[i], 0, 1) * 255);
    out[o + 3] = Math.round(clamp((field.t2mGrid[i] + 30) / 70, 0, 1) * 255);
  }
  return out;
}
