/** liveScene.ts 분할 조각 — 계산 그대로, 파일만 나눔. */
import { sunPosition } from '../../utils/astronomy/solarPosition';
import { PROFILE_LEVELS, THERMO_RH_LEVELS, type CloudData, type CloudPathData } from '../../utils/weather/weather';
import { type ForecastGenus, type GenusForecast } from '../../utils/weather/cloudGenusForecast';
import { type ProfileLevel } from '../../utils/weather/cloudProfile';
import { GENUS, type GenusKey } from './cloudGenus';
import { clearSkyGHIMean } from '../../utils/weather/satelliteBias';
import { DIFFUSE_G, DIFFUSE_K } from './cloudDiffuse';
import type { MetarObs } from '../../utils/weather/metar';
import { type AssimilationDiagnostics } from '../../utils/weather/dataAssimilation';
import type { VolumetricSceneInput } from './volumetricScene';
import { effectiveCapeJkg, type ThermoInput } from './cloudPhysics';
import { clamp } from '../../utils/math';


/**
 * 예보 종류 → 렌더 종류. 아직 렌더에 없는 종류는 가장 가까운 것으로 물러나고(§126 D3 에서 채움),
 * null 은 legacy 기본 잡음입니다.
 */
export function renderGenusFor(g: ForecastGenus | null): GenusKey | null {
  return g ?? null;   // §126 D3 부터 예보 종류와 렌더 종류가 같은 이름을 씁니다.
}
/** 적란운 꼭대기 높이(km, 해발) — 중위도 가을 권계면 근처. 아직 예보에서 받지 않아 상수입니다. */
export const CB_TOP_KM = 10;
export const CB_ANVIL_THICK_M = 1500;
/** §139.4 적운(cu) 층 두께 상한(m) — 세포 폭(≈ 1.4 km) 수준. 사용자 눈 판정: 뼈대 후보보다 K0 이 자연스럽고, 남은 결함은 세로로 늘어난 기둥. */
/**
 * §141 덩어리 가로 크기를 층 두께에 맞춤. 종류별 손값(GENUS.spacingKm 또는 생성기 기본값)은 기준 두께(GENUS.height)에서 사진으로 고른
 * 것이라, 예보 덱이 더 두꺼우면 같은 폭의 덩어리를 위로 늘린 꼴이 되어 비스듬히 올려다볼 때 '기둥·버섯'으로 읽힙니다(기기 캡처 10/16
 * 13:33: sc 1.07 km). 두께는 예보값 그대로 두고 칸 간격을 두께 비례로 키웁니다(폭:높이 비 유지). §139.4 의 cu 두께 상한은 이것으로 대체.
 */
const DEFAULT_SPACING_KM: Partial<Record<GenusKey, number>> = { cu: 2.4, sc: 1.8, ac: 0.35 };
export const aspectSpacingKm = (g: GenusKey, thicknessM: number): number | undefined => {
  const base = GENUS[g].spacingKm ?? DEFAULT_SPACING_KM[g];
  const ref = GENUS[g].height;
  if (base == null || !ref || !(thicknessM > 0)) return undefined;
  return base * clamp(thicknessM / ref, 0.5, 4);
};

/** CloudData 의 기압면 단면 → ProfileLevel[] (PROFILE_LEVELS 순서) */
export function profileOf(obs: CloudData): ProfileLevel[] {
  const hs = obs.profileHeightM, cs = obs.profileCoverPct;
  if (!hs || !cs) return [];
  const out: ProfileLevel[] = [];
  for (let i = 0; i < Math.min(hs.length, cs.length, PROFILE_LEVELS.length); i++) {
    if (Number.isFinite(hs[i]) && Number.isFinite(cs[i])) out.push({ pressureHPa: PROFILE_LEVELS[i], heightM: hs[i], coverPct: cs[i] });
  }
  return out.sort((a, b) => a.heightM - b.heightM);
}

export interface LiveSceneArgs {
  lat: number; lon: number; heightM: number;
  date: Date;
  pathData?: CloudPathData[];
  /** 이미 보간된 관측점 구름(하늘 화면은 이것을 넘김). */
  obs?: CloudData | null;
  /** 이미 보간된 주변 좌표 구름 목록(SkyScene3D의 weatherRef.current). */
  interpolatedWeather?: CloudData[] | null;
  /** 시선 방위(°). 없으면 해 쪽. */
  az?: number;
  el?: number;
  fov?: number;
  altitudeM?: number;
  /** §160 가장 가까운 공항 METAR — 장면 시각이 보고 ±90 분·60 km 안이면 저층 운량·밑면·강수를 관측으로 바꿉니다. */
  metar?: MetarObs | null;
  /** 주변 공항 여러 곳의 최근 보고(`fetchMetarReports`) — 거시 운량 고리를 관측으로 보정(`metarRing.ts`). 없으면 예보 고리 그대로. */
  metars?: readonly MetarObs[] | null;
  /** 정지위성 적외 구름 격자(satelliteCloud). undefined 면 satelliteCloudStore 의 최신 격자, null 이면 쓰지 않음. */
  satCloud?: import('../../utils/weather/satelliteCloud').SatCloudGrid | null;
  /** 구름 이동 속도 배율(개발 패널, 기본 1 = 예보 바람 그대로). 0~1.5 로 묶음(0 은 진단용 — 바람 정지). 층별 바람(방향 · 전단)은 그대로 두고 속도만 곱함. */
  cloudSpeed?: number;
  /** 구름 수명 배율(개발 패널, 기본 1): 종류별 배율(`GENUS_LIFE_SCALE`)에 곱함. 클수록 구름이 제자리에서 천천히 자라고 사라짐. */
  cloudLife?: number;
  /** 흐린 날 높이별 채우기(docs/WAVE_FIELD_DESIGN.md §9). 기본 켬 — 조건이 맞을 때만 저·중층을 파동 장 한 층으로 바꿉니다. */
  fill?: boolean;
}

/** 흐린 날 채우기 조건: 7.5 km 아래 기압면 운량 최대 80 % 이상 · 50 % 이상인 면 2 개 이상 · CAPE 300 미만(대류 날 아님). */
/**
 * 흐린 날 채우기 층의 소광 배율(2026-11-12). 난층운 값 0.28 을 빌려 쓰면 1~7 km 덱의 기둥 광학두께가 커서 두-흐름 확산광이 거의 0(덱 평균 43/255).
 * 0.02~0.04 에서 회색 덱(80~100/255) — 0.03.
 */
/** 비구름 밑 조각구름(편운). 덱 아래 빛(cloudGenus §L4 gUnderJ)을 고친 뒤 켬 */
export const FRACTUS_ON = true;
export const FRACTUS_OPTS = { densityScale: 0.06, shapeAmount: 1, shapeDetailAmount: 1, edge: 1.2 } as const;
export const FILL_DENSITY_SCALE = 0.03;

/**
 * 일사로 흐린 날 덱의 기둥 광학두께(2026-11-12). GHI(직전 한 시간 평균을 보간한 값)를 같은 창의 맑은 하늘 GHI(Haurwitz)로 나눈
 * 투과율 T 를 두-흐름 T = 1/(1 + K(1−g)τ) 로 되짚음. 11월 8일 13:43 서울 비: 154/520 → T 0.30 → τ ≈ 21 (모형 기본값은 약 2 배 두꺼움).
 * GHI 는 위성 관측이 있으면 그것, 없으면(미래 시각) **예보 GHI**(2026-11-27 — 전에는 기본 밀도로 떨어져 예보 시각의 덱이 τ 58~64 로
 * 해가 맑다는 예보 직달일사와 어긋나게 짙었음). 둘 다 없거나 해가 10° 아래면 null — 기본 밀도 그대로. τ 는 5~150 으로 자름.
 */
export function deckTauFromGhi(obs: CloudData, date: Date, lat: number, lon: number): { tau: number; T: number; source: 'sat' | 'fc' } | null {
  const sat = obs.satShortwaveRadiation;
  const source: 'sat' | 'fc' = sat != null && Number.isFinite(sat) ? 'sat' : 'fc';
  const ghi = source === 'sat' ? sat : obs.shortwaveRadiation;
  if (ghi == null || !Number.isFinite(ghi)) return null;
  const cosZAt = (ms: number) => Math.sin(sunPosition(new Date(ms), lat, lon).altitude);
  if (cosZAt(date.getTime()) < Math.sin((10 * Math.PI) / 180)) return null;
  const clear = clearSkyGHIMean(date.getTime() + 30 * 60_000, cosZAt);
  if (!(clear > 50)) return null;
  const T = clamp(ghi / clear, 0.05, 0.9);
  const tau = clamp((1 / T - 1) / (DIFFUSE_K * (1 - DIFFUSE_G)), 5, 150);
  return { tau: Math.round(tau * 10) / 10, T: Math.round(T * 1000) / 1000, source };
}

/**
 * 비구름 거칠기(2026-11-12). 매끈한 난층운 = 안정·약한 바람·구름 아래 포화, 거친 비구름 = 대류(CAPE·소나기)·센 바람(돌풍)·구름 아래 건조.
 *   conv = max(CAPE/600, 소나기 0/1) · wind = (돌풍 m/s − 8)/12(돌풍 없으면 저층 바람 × 1.3) · dry = (기온 − 이슬점 − 1.5)/5, 모두 0~1
 *   r = 1 − (1 − conv)(1 − 0.7·wind)(1 − 0.4·dry)
 */
export function rainRoughness(obs: CloudData, windLowKmh: [number, number]): { r: number; conv: number; wind: number; dry: number } {
  const c01 = (v: number) => Math.min(1, Math.max(0, v));
  const fin = (v: number | undefined): v is number => v != null && Number.isFinite(v);
  const isThunder = obs.weatherCode === 95 || obs.weatherCode === 96 || obs.weatherCode === 99;
  const effCape = effectiveCapeJkg(obs.capeJkg, obs.cinJkg);
  const conv = Math.max(c01(effCape / 600), isThunder || (fin(obs.showers) && obs.showers >= 0.5) ? 1 : 0);
  const gustMs = fin(obs.gustKmh) ? obs.gustKmh / 3.6 : (Math.hypot(windLowKmh[0], windLowKmh[1]) / 3.6) * 1.3;
  const wind = c01((gustMs - 8) / 12);
  const dry = fin(obs.t2mC) && fin(obs.td2mC) ? c01((obs.t2mC - obs.td2mC - 1.5) / 5) : 0;
  const r = c01(1 - (1 - conv) * (1 - 0.7 * wind) * (1 - 0.4 * dry));
  return { r, conv, wind, dry };
}
export const FILL_RULE = { maxZ: 7500, peak: 80, wetPct: 50, wetLevels: 2, capeMax: 300 } as const;

export const smooth01 = (v: number, e0: number, e1: number) => {
  const t = Math.min(1, Math.max(0, (v - e0) / Math.max(1e-6, e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * 대기 기둥의 습윤 포화도(강수 플럭스 · 상대습도 · 이슬점차 · 타층 습윤 중첩)로부터
 * NWP 부분 운량(rawPct)이 전천 과포화 시트(1.0)로 닫히는 연속 운량(0~1)을 계산합니다.
 * 조건문 분기 없이 관측점 레이어와 768 km 거시 고리(toMacroRing)에 동일하게 적용됩니다.
 */
export function closedBandCoverOf(
  rawPct: number,
  otherBandPct: number,
  precipMm = 0,
  rhPct = 70,
  dewSpreadC = Infinity,
  totalPct = 0,
): number {
  const c0 = Math.min(1, Math.max(0, rawPct / 100));
  if (c0 <= 0) return 0;
  const precipW = Math.min(1, Math.max(0, precipMm / 0.25));
  const rhW = smooth01(rhPct, 75, 97);
  const dewW = Number.isFinite(dewSpreadC) ? smooth01(3.8 - dewSpreadC, 0, 2.8) : 0;
  const multiW = Math.max(smooth01(otherBandPct, 45, 88), smooth01(totalPct, 70, 98));
  const wetSheetW = Math.min(1, Math.max(0, Math.max(precipW * 0.85, Math.max(rhW, dewW) * (0.45 + 0.55 * multiW) + 0.35 * precipW)));
  const dryBaseCloseW = 0.72 * smooth01(rawPct, 58, 96) + 0.28 * smooth01(rawPct, 82, 98);
  const totalAssistW = smooth01(totalPct, 68, 98) * smooth01(rawPct, 52, 88) * (0.45 + 0.55 * multiW);
  const closeW = Math.min(1, Math.max(
    dryBaseCloseW,
    totalAssistW,
    wetSheetW * smooth01(rawPct, 60, 86),
    precipW * smooth01(rawPct, 68, 90),
  ));
  return c0 * (1 - closeW) + 1.0 * closeW;
}

/** 강수로 관측점 머리 위 기둥이 닫히는 정도(0~1). 1 − e^(−P/P0), P0 = 0.25 mm/h(닫힌 층 운량 함수의 강수 척도와 같음): 0.1 mm → 0.33, 0.5 → 0.86, 1 → 0.98. */
export const RAIN_CLOSE_MM = 0.25;
export function rainColumnClosure(precipMm: number | undefined): number {
  return precipMm != null && Number.isFinite(precipMm) ? 1 - Math.exp(-Math.max(0, precipMm) / RAIN_CLOSE_MM) : 0;
}

/** 기압면 단면에서 높이별 운량(0~1)을 뽑습니다. 조건이 안 맞으면 null. */
export function fillProfileOf(obs: CloudData): { zM: number; cover: number }[] | null {
  const hs = obs.profileHeightM, cs = obs.profileCoverPct;
  if (!hs || !cs || hs.length !== cs.length) return null;
  const lv = hs.map((z, i) => ({ zM: z, c: cs[i] })).filter(q => Number.isFinite(q.zM) && Number.isFinite(q.c) && q.zM <= FILL_RULE.maxZ).sort((a, b) => a.zM - b.zM);
  if (!lv.length) return null;
  const precipW = Math.min(1, Math.max(0, (obs.precipitation ?? 0) / 0.1));
  const effLowPct = Math.max(obs.low ?? 0, ((obs.low ?? 0) >= 85 && (obs.total ?? 0) >= 93) ? 92 : (obs.low ?? 0));
  const lowCovW = smooth01(effLowPct, 78, 92);
  const rhW = smooth01(obs.humidity ?? 70, 82, 96);
  const wetSatW = Math.min(1, Math.max(0, precipW * lowCovW + 0.45 * rhW * lowCovW * precipW));
  // 습윤 종관 강수장(wetSatW -> 1)에서는 대류 불안정(CAPE)이 있어도 층상 비구름 덱이 공존하므로 대류 상한이 연속 확장됩니다.
  const effCapeMax = FILL_RULE.capeMax + 750 * wetSatW;
  if (effectiveCapeJkg(obs.capeJkg, obs.cinJkg) >= effCapeMax) return null;
  const minPeak = FILL_RULE.peak - (FILL_RULE.peak - FILL_RULE.wetPct) * wetSatW;
  const minWet = Math.max(1, Math.round(FILL_RULE.wetLevels - (FILL_RULE.wetLevels - 1) * wetSatW));
  const peak = Math.max(...lv.map(q => q.c)), wet = lv.filter(q => q.c >= FILL_RULE.wetPct).length;
  if (peak < minPeak || wet < minWet) return null;
  // 대기 습윤 포화도(wetSatW)와 기압면 운량(c)의 연속 결합으로 주요 습윤 고도가 빈틈없이 포화 시트로 수렴합니다.
  const sheet = lv.map(q => {
    const c = Math.min(100, Math.max(0, q.c)) / 100;
    return { zM: Math.round(q.zM), c: c + (1 - c) * wetSatW * smooth01(c, 0.38, 0.50) };
  });
  // 비가 내리는 자리의 하늘은 비를 내리는 구름이 덮고 있음(2026-12-25): 가장 짙은 높이가 강수량만큼 1 로 수렴하고, 나머지 높이는 같은 비율로
  // 따라 올라 단면 꼴을 지킴. 하층 운량과 무관 — 하층 64 % · 비 4.9 mm 에서 모든 높이의 같은 자리가 비어 하늘이 뚫렸음. 비 0 이면 예보 그대로.
  const rainClose = rainColumnClosure(obs.precipitation);
  const top = Math.max(...sheet.map(q => q.c));
  const gain = 1 + rainClose * (1 / Math.max(top, 1e-3) - 1);
  return sheet.map(q => ({ zM: q.zM, cover: Math.round(Math.min(1, q.c * gain) * 100) / 100 }));
}

export interface LiveScene {
  input: VolumetricSceneInput;
  forecast: GenusForecast | null;
  obs: CloudData | null;
  /** 시험 화면 표시용 한 줄 */
  summary: string;
  /** §158 DNI 광학두께(해 5° 아래·DNI 없음이면 null) — QR 장면 상태·캐시 키가 읽습니다(§165). */
  tauDni: number | null;
  /** 층별 종류 — §158 승격(ac → as, ci → cs)까지 적용한 **그려진** 종류. 예보 없음이면 null. */
  genus: { low: ForecastGenus | null; mid: ForecastGenus | null; high: ForecastGenus | null } | null;
  /** 변분 자료동화(3D-Var + Advection-Diffusion-OU + Huber-IRLS) 진단 정보 */
  assimilation?: AssimilationDiagnostics | null;
}


/** §136 관측점 예보의 열역학 입력 → cloudPhysics 형식(기압면 높이·기온이 둘 다 있는 면만). */
/**
 * 층(zLo~zHi m, 해발)의 부력 진동수 N(1/s) — 기압면 기온으로 온위 θ = T·(1000/p)^0.286 을 만들고 N² = g/θ·dθ/dz.
 * 그 높이 범위를 걸치는 두 면(없으면 가장 가까운 두 면)으로. 0.002 눈금(날씨 캐시가 자주 안 바뀌게). 자료가 없으면 null.
 */
export function bruntN(th: ThermoInput, zLo: number, zHi: number): number | null {
  const lv = (th.levels ?? []).filter(l => Number.isFinite(l.zM) && Number.isFinite(l.tC) && l.pHPa > 0).sort((a, b) => a.zM - b.zM);
  if (lv.length < 2) return null;
  const mid = (zLo + zHi) / 2;
  let i = lv.findIndex(l => l.zM >= mid);
  if (i <= 0) i = i === 0 ? 1 : lv.length - 1;
  const a = lv[i - 1], b = lv[i];
  const th1 = (a.tC + 273.15) * Math.pow(1000 / a.pHPa, 0.286), th2 = (b.tC + 273.15) * Math.pow(1000 / b.pHPa, 0.286);
  const dz = b.zM - a.zM;
  if (!(dz > 50)) return null;
  const n2 = (9.81 / ((th1 + th2) / 2)) * ((th2 - th1) / dz);
  const n = Math.sqrt(Math.max(n2, 1e-6));
  return Math.round(n / 0.002) * 0.002;
}

export function thermoOf(obs: CloudData, groundM: number): ThermoInput {
  const hs = obs.profileHeightM, ts = obs.profileTempC;
  const levels: ThermoInput['levels'] = [];
  if (hs && ts) {
    for (let i = 0; i < Math.min(hs.length, ts.length, PROFILE_LEVELS.length); i++) {
      if (Number.isFinite(hs[i]) && Number.isFinite(ts[i])) levels.push({ zM: hs[i], tC: ts[i], pHPa: PROFILE_LEVELS[i] });
    }
  }
  // §139 뼈대 입력 — 경계층 높이·CAPE·영하고도·상대습도 단면(기압면 높이는 운량 단면의 같은 기압면에서)·850/600 바람(km/h → m/s)·강수.
  const rhLevels: NonNullable<ThermoInput['rhLevels']> = [];
  if (hs && obs.profileRhPct) {
    THERMO_RH_LEVELS.forEach((p, j) => {
      const i = (PROFILE_LEVELS as readonly number[]).indexOf(p), rh = obs.profileRhPct![j];
      if (i >= 0 && Number.isFinite(hs[i]) && Number.isFinite(rh)) rhLevels.push({ zM: hs[i], rhPct: rh });
    });
  }
  const mps = (u?: number, v?: number): [number, number] | undefined => (u != null && v != null && Number.isFinite(u) && Number.isFinite(v) ? [u / 3.6, v / 3.6] : undefined);
  return {
    groundM, t2mC: obs.t2mC, td2mC: obs.td2mC, levels,
    pblM: obs.pblM, capeJkg: obs.capeJkg, cinJkg: obs.cinJkg, freezingLevelM: obs.freezingLevelM, weatherCode: obs.weatherCode, rhLevels: rhLevels.length ? rhLevels : undefined,
    windLowMps: mps(obs.windULow, obs.windVLow), windMidMps: mps(obs.windUMid, obs.windVMid), precipMm: obs.precipitation, aod550: obs.aod550,
  };
}


