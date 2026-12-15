/**
 * liveScene.ts — 앱의 **지금 예보**로 볼륨 장면 입력을 만듭니다(§126 D2).
 *
 * 관측점·시각·캐시된 예보(CloudPathData)에서 그 시각의 관측점 구름(CloudData)을 뽑고, 예보 → 종류 규칙
 * (`cloudGenusForecast.ts`)으로 층별 종류를 정해 `VolumetricSceneInput` 으로 옮깁니다. 시험 화면과 (다음 단계)
 * 하늘 화면이 같은 함수를 씁니다.
 */
import { sunPosition } from '../../utils/astronomy/solarPosition';
import { getInterpolatedWeather, PROFILE_LEVELS, THERMO_RH_LEVELS, type CloudData, type CloudPathData } from '../../utils/weather/weather';
import { classifyGenus, type ForecastGenus, type GenusForecast } from '../../utils/weather/cloudGenusForecast';
import { FALLBACK_ALT_KM, type ProfileLevel } from '../../utils/weather/cloudProfile';
import { GENUS, type GenusKey } from './cloudGenus';
import { flowSeedOf, GENUS_FLOW } from './cloudFlow';
import { resolveLayerWinds } from '../../utils/weather/skyColumn';
import { aerosolOpticsFromObs, hazeLayerRh } from '../../utils/weather/sunVisibility';
import { cloudOpticalDepthFromDni } from '../../utils/weather/dniOpticalDepth';
import { pickDni } from '../../utils/weather/satelliteIrradiance';
import { clearSkyGHIMean } from '../../utils/weather/satelliteBias';
import { DIFFUSE_G, DIFFUSE_G_ICE, DIFFUSE_K, diffuseTransmittance } from './cloudDiffuse';
import type { MetarObs } from '../../utils/weather/metar';
import { visibilityFromReports } from '../../utils/weather/metarRing';
import { assimilateObserverWeather, assimilateMacroRing, type AssimilationDiagnostics } from '../../utils/weather/dataAssimilation';
import type { HazeInput, VolumetricLayerInput, VolumetricSceneInput } from './volumetricScene';
import { atmosphericStabilityState, GENUS_MICRO, lclBaseKm, particleCloudState, thermoAt, type ThermoInput } from './cloudPhysics';

/**
 * 예보 종류 → 렌더 종류. 아직 렌더에 없는 종류는 가장 가까운 것으로 물러나고(§126 D3 에서 채움),
 * null 은 takram 기본 잡음입니다.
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
export /** 비구름 밑 조각구름(편운). 덱 아래 빛(cloudGenus §L4 gUnderJ)을 고친 뒤 켬 */
const FRACTUS_ON = true;
const FRACTUS_OPTS = { densityScale: 0.06, shapeAmount: 1, shapeDetailAmount: 1, edge: 1.2 } as const;
const FILL_DENSITY_SCALE = 0.03;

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
  const conv = Math.max(fin(obs.capeJkg) ? c01(obs.capeJkg / 600) : 0, fin(obs.showers) && obs.showers >= 0.5 ? 1 : 0);
  const gustMs = fin(obs.gustKmh) ? obs.gustKmh / 3.6 : (Math.hypot(windLowKmh[0], windLowKmh[1]) / 3.6) * 1.3;
  const wind = c01((gustMs - 8) / 12);
  const dry = fin(obs.t2mC) && fin(obs.td2mC) ? c01((obs.t2mC - obs.td2mC - 1.5) / 5) : 0;
  const r = c01(1 - (1 - conv) * (1 - 0.7 * wind) * (1 - 0.4 * dry));
  return { r, conv, wind, dry };
}
export const FILL_RULE = { maxZ: 7500, peak: 80, wetPct: 50, wetLevels: 2, capeMax: 300 } as const;

const smooth01 = (v: number, e0: number, e1: number) => {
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
  if (obs.capeJkg != null && Number.isFinite(obs.capeJkg) && obs.capeJkg >= effCapeMax) return null;
  const minPeak = FILL_RULE.peak - (FILL_RULE.peak - FILL_RULE.wetPct) * wetSatW;
  const minWet = Math.max(1, Math.round(FILL_RULE.wetLevels - (FILL_RULE.wetLevels - 1) * wetSatW));
  const peak = Math.max(...lv.map(q => q.c)), wet = lv.filter(q => q.c >= FILL_RULE.wetPct).length;
  if (peak < minPeak || wet < minWet) return null;
  // 대기 습윤 포화도(wetSatW)와 기압면 운량(c)의 연속 결합으로 주요 습윤 고도가 빈틈없이 포화 시트로 수렴합니다.
  return lv.map(q => {
    const c = Math.round(Math.min(100, Math.max(0, q.c))) / 100;
    const liftW = wetSatW * smooth01(c, 0.38, 0.50);
    return { zM: Math.round(q.zM), cover: Math.round((c + (1 - c) * liftW) * 100) / 100 };
  });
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
    pblM: obs.pblM, capeJkg: obs.capeJkg, freezingLevelM: obs.freezingLevelM, rhLevels: rhLevels.length ? rhLevels : undefined,
    windLowMps: mps(obs.windULow, obs.windVLow), windMidMps: mps(obs.windUMid, obs.windVMid), precipMm: obs.precipitation,
  };
}

import { buildMacroWeatherField } from '../../utils/weather/macroWeatherField';
import { dropSeamCopies } from '../../utils/weather/macroField';
import { clamp } from '../../utils/math';

/**
 * §146 예보의 에어로졸 → 연무 입력. 대기 표(takram)에는 에어로졸이 거의 없으므로 모형의 기준(HAZE_BACKGROUND_AOD, 사진으로 맞춘 노출·색이
 * 이미 전제한 깨끗한 날 값)을 넘는 만큼만 더합니다. AOD(CAMS)가 없으면 PM, 그것도 없으면 시정으로 환산합니다.
 * 초미세먼지 비중(PM2.5/PM10)이 클수록 Ångström 지수가 크고(푸른빛 산란 → 해가 붉고 하늘이 누런 회색) 앞산란이 약하며,
 * 먼지·조대 입자가 많으면 지수가 작고(하얗게 흐림) 해 둘레가 넓게 번집니다.
 */
export const HAZE_BACKGROUND_AOD = 0.12;
/** 습한 막 문턱: 역전층 아래 습도, 그 위 마른 공기, 막을 켜는 최소 연직 광학두께, 해 둘레 구름이 이미 해를 가린다고 볼 운량. */
/** 적운 그리기 두께 상한(m) */
export const CU_MAX_THICK_M = 1500;
export const MIST_RH_MOIST = 75;
export const MIST_RH_DRY = 50;
export const MIST_MIN_TAU = 0.15;
export const MIST_TAU_PER_DENSITY_KM = 670;
/**
 * 역전층 아래 습한 층(지면 위 2.5 km 안) + 직달일사 감소 → 하늘을 덮는 얇은 층운 막. 없으면 null.
 * - 꼭대기: 지면 위 가장 낮은 기압면부터 습도 ≥ MIST_RH_MOIST 가 이어지다 습도 < MIST_RH_DRY 로 30 %p 넘게 뚝 떨어지는 곳(두 면 가운데).
 * - 두께: 직달일사(위성 > 예보)를 관측·예보 에어로졸(effAod)이 반영된 맑은 하늘과 견준 기울기 τ × sin(해 고도) = 연직 τ. 해가 5° 아래면 null.
 * - 예보 DNI(직전 1시간 평균)는 일출 직후(해 5°~13.5°) 구간에 일출 전(DNI=0) 시간대가 섞여 허위 감쇠(τ≈0.4)를 만들므로 sunriseDniW 로 보정.
 * - 중층 30 %·상층 50 % 이상이면 직달일사 감소를 그 구름 몫으로 보고 끔. 저층 60 % 이상이면 저층 구름이 맡으므로 끔.
 * densityScale = τ / (MIST_TAU_PER_DENSITY_KM × 두께 km) — 층운(st)은 cs 의 τ ≈ 57 × densityScale 보다 훨씬 짙어 따로 잼:
 *   하네스 수원 11:52(두께 1,219 m, 해 34.5°) densityScale 0.0007 에서 해 쪽 불투명도 0.635 → 기울기 τ 1.01 → 연직 τ 0.57 → 670/km.
 */
export function mistLayerOf(
  thermo: ThermoInput,
  groundM: number,
  obs: CloudData,
  sunAltDeg: number,
  dni: number | undefined,
  dniSource: 'sat' | 'fc' = 'fc',
): { baseKm: number; thicknessM: number; densityScale: number; tau: number; topAglM: number; weight: number } | null {
  const lowW = 1 - smooth01(obs.low ?? 0, 52, 65);
  const midW = 1 - smooth01(obs.mid ?? 0, 24, 34);
  const highW = 1 - smooth01(obs.high ?? 0, 42, 54);
  const cloudGate = lowW * midW * highW;
  if (cloudGate <= 0.01) return null;
  const rl = (thermo.rhLevels ?? []).filter(q => q.zM > groundM + 20).sort((p, q) => p.zM - q.zM);
  if (rl.length < 2) return null;
  const moistW = smooth01(rl[0].rhPct, MIST_RH_MOIST - 4, MIST_RH_MOIST + 2);
  if (moistW <= 0.01) return null;
  let topM: number | null = null;
  let invW = 0;
  for (let i = 1; i < rl.length; i++) {
    if (rl[i].zM - groundM > 2500) break;
    if (rl[i].rhPct >= MIST_RH_MOIST) continue;
    const dryW = 1 - smooth01(rl[i].rhPct, MIST_RH_DRY - 3, MIST_RH_DRY + 4);
    const dropW = smooth01(rl[i - 1].rhPct - rl[i].rhPct, 25, 32);
    if (dryW * dropW > 0.01) {
      topM = (rl[i - 1].zM + rl[i].zM) / 2;
      invW = dryW * dropW;
    }
    break;
  }
  if (topM == null) return null;
  const effAod = aerosolOpticsFromObs(obs)?.aod ?? obs.aod550;
  const tauSlant = cloudOpticalDepthFromDni(dni, sunAltDeg, effAod);
  const sunriseDniW = dniSource === 'sat' ? 1 : smooth01(sunAltDeg, 7.5, 13.5);
  const dniTau = tauSlant != null ? Math.min(6, tauSlant * Math.sin((sunAltDeg * Math.PI) / 180)) : 0;
  // 해가 낮아지거나 진 뒤(sunAltDeg < 13.5° 또는 밤)에는 DNI 만으로 안개 두께를 잴 수 없으므로,
  // 역전층 아래 포화 습도와 경계층 에어로졸(effAod)로부터 열역학적 역전층 박무 광학두께(thermoTau)를 연속 블렌딩해 일몰 직후 안개가 갑자기 사라지지 않게 합니다.
  const aodExcess = Math.max(0, (effAod ?? HAZE_BACKGROUND_AOD) - HAZE_BACKGROUND_AOD);
  const rhLowW = smooth01(rl[0].rhPct, 78, 95);
  const thermoTau = Math.min(2.4, aodExcess * 1.10 + rhLowW * 0.42);
  const dniAvailW = tauSlant != null ? sunriseDniW : 0;
  const rawTau = dniTau * dniAvailW + thermoTau * (1 - dniAvailW);
  const tauW = smooth01(rawTau, MIST_MIN_TAU * 0.8, MIST_MIN_TAU * 1.4);
  const weight = cloudGate * moistW * invW * tauW;
  const tau = rawTau * weight;
  if (weight <= 0.01 || tau < MIST_MIN_TAU) return null;
  const baseM = groundM + 95;
  const thicknessM = Math.max(200, topM - baseM);
  return { baseKm: baseM / 1000, thicknessM, densityScale: tau / (MIST_TAU_PER_DENSITY_KM * (thicknessM / 1000)), tau, topAglM: topM - groundM, weight };
}

/** §158 DNI 광학두께 문턱: 이 위면 상층 100 % 를 권운이 아닌 시트(cs)로, 더 두꺼우면 중층도 고층운(as)으로. */
export const DNI_VEIL_TAU = 1.5;
export const DNI_SHEET_TAU = 3;
export const DNI_VEIL_MAX_DENSITY = 0.07;

export interface CirrusVeilInput {
  highPct: number;
  midPct?: number;
  lowPct?: number;
  shearU?: number;
  shearV?: number;
  windSpeedMps?: number;
  rhLevels?: { zM: number; rhPct: number }[];
  tauDni?: number | null;
  thicknessM?: number;
}

/**
 * 상층 기상 상태(상층 운량 · 상-중층 연직 시어 · 상층 습도 · 약한 직달일사 감쇠 τ)로부터
 * 권운(가닥) ↔ 빙정 베일 연속 전이 손잡이(flowVeil, 단면, 순위 감마, 소광)를 산출합니다.
 * flowVeil 은 시간 스크럽 캐시 안정을 위해 0.1 눈금으로 양자화합니다.
 */
export function cirrusVeilKnobs(i: CirrusVeilInput) {
  const highPct = clamp(i.highPct, 0, 100);
  const midPct = clamp(i.midPct ?? 0, 0, 100);
  const lowPct = clamp(i.lowPct ?? 0, 0, 100);
  const cover = highPct / 100;
  const coverVeil = clamp((cover - 0.35) / 0.55, 0, 1) * 0.85;
  const upperRh = (i.rhLevels ?? []).filter(q => q.zM >= 6000 && Number.isFinite(q.rhPct));
  const maxUpperRh = upperRh.length ? Math.max(...upperRh.map(q => q.rhPct)) : null;
  // 얼음 포화수증기압은 물보다 낮아 상층 물 기준 상대습도 50~80% 구간에서 빙정 베일이 급격히 퍼집니다.
  const rhBonus = maxUpperRh != null ? clamp((maxUpperRh - 50) / 30, 0, 1) * 0.15 : 0;
  const shearMps = Math.hypot(i.shearU ?? 0, i.shearV ?? 0) / 3.6;
  const shearDamp = clamp((shearMps - 6) / 10, 0, 1) * 0.2;
  const highShare = highPct / Math.max(1, highPct + midPct + lowPct);
  const tauDni = i.tauDni != null && Number.isFinite(i.tauDni) ? i.tauDni : null;
  const tauVeil = tauDni != null && tauDni > 0.05 ? clamp(tauDni / DNI_VEIL_TAU, 0, 1) * 0.3 * highShare : 0;
  const flowVeil = Math.round(clamp(coverVeil + rhBonus + tauVeil - shearDamp, 0, 1.0) * 10) / 10;

  const q1 = (v: number) => Math.round(v * 10) / 10;
  const q2 = (v: number) => Math.round(v * 100) / 100;
  const windMps = Math.max(0, i.windSpeedMps ?? 0);
  const windFeather = clamp((windMps - 12) / 30, 0, 1);
  const refThick = i.thicknessM ?? 800;
  // 직달일사로 잰 구름 광학두께 τ_DNI 가 ~0 이면 예보가 "하늘이 투명"하다고 말하는 것 — 상층 운량이 커도 얇은 권운이라는 뜻.
  //   옛 판은 운량만 보고 기본 τ ≈ 1.1(짙은 막)로 그려 해 빔이 7 % 로 막혔음(2026-12-02 수원 8:20: 실제는 햇빛 환한 옅은 줄무늬 권운, τ_DNI 0.0).
  //   운량 ≥ 0.9 인 막(베일) 에서만, τ_DNI 가 0.17(QR 89 % 사진으로 맞춘 값) 아래로 내려갈수록 기본 밀도를 최대 0.35 배까지 낮춤.
  //   (소운량 · τ_DNI ≥ 0.17 은 그대로 — 검증 스크립트의 기존 기준값 유지.)
  const dniKnown = i.tauDni != null && Number.isFinite(i.tauDni);
  const veilCover = clamp((cover - 0.5) / 0.4, 0, 1);
  const dniThin = dniKnown ? clamp(1 - Math.max(0, i.tauDni as number) / 0.17, 0, 1) : 0;
  const thinFactor = 1 - 0.65 * veilCover * dniThin;
  const baseDensity = (0.003 + 0.0022 * flowVeil + 0.0014 * windFeather * (1 - 0.6 * flowVeil)) * (800 / refThick) * thinFactor;
  const tauDensity = tauDni != null && tauDni > 0.05
    ? ((tauDni * highShare) / 57) * (1000 / (i.thicknessM ?? 1000))
    : 0;
  const densityScale = Math.round(Math.min(DNI_VEIL_MAX_DENSITY, Math.max(baseDensity, tauDensity)) * 1e4) / 1e4;

  return {
    flowLaminar: 1,
    flowVeil,
    flowMode: 1,
    flowTop: q1(1.0 + 1.4 * flowVeil),
    flowDPow: q1(1.6 - 0.75 * flowVeil),
    densPow: q2(0.62 - 0.18 * flowVeil),
    flowEdge: q1(1.3 + 0.5 * flowVeil),
    flowTilt: q1(1.0 + 1.1 * windFeather - 0.5 * flowVeil),
    flowErode: q2(0.58 + 0.14 * windFeather - 0.14 * flowVeil),
    flowCarve: q2(0.48 + 0.18 * windFeather - 0.16 * flowVeil),
    flowGrain: q1(3.8 + 3.2 * windFeather),
    flowWisp: q2(Math.min(0.96, 0.78 + 0.18 * windFeather - 0.16 * flowVeil)),
    ao: q1(1.5 * flowVeil),
    densityScale,
  };
}
/**
 * 구름 종류별 수명 배율(물리 수명 `lifeSec` 에 곱함). 1 = 지금까지(적운 15~30 분). 층 구름은 시간 단위로 가므로 길게.
 * 근거: 적운 한 개 15~30 분, 층적운 · 고적운 군은 1~3 시간, 층운 · 난층운 · 고층운은 수 시간(WMO 운형 기술 · 관측 통념). 시험값 — 기기에서 보고 맞춤.
 */
export const GENUS_LIFE_SCALE: Partial<Record<GenusKey, number>> = { cu: 1, cg: 1, cb: 1, cbanvil: 1, sc: 2.5, ac: 2.5, ci: 2.5, cs: 4, as: 5, st: 6, ns: 6 };

export function hazeFromObs(o: { aod550?: number; pm25?: number; pm10?: number; dust?: number; visibility?: number; visibilityObs?: number; visibilityObsWeight?: number; visibilityObsCapped?: boolean; humidity?: number; profileRhPct?: number[]; precipitation?: number; t2mC?: number; td2mC?: number; freezingLevelM?: number }): HazeInput | undefined {
  const op = aerosolOpticsFromObs(o) ?? ((o.precipitation ?? 0) >= 0.05 ? { aod: HAZE_BACKGROUND_AOD, alpha: 1.3, g: 0.64, omega: 0.95 } : undefined);
  if (!op) return undefined;
  const rh = clamp(hazeLayerRh(o) ?? o.humidity ?? 50, 0, 98);
  const precip = Math.max(0, o.precipitation ?? 0);
  // 1) 눈·진눈깨비(지상 기온 <= 2.5°C 또는 영하고도 <= 650m): 낙하하는 눈송이·빙정의 기하광학 산란
  const coldSnowFrac = precip > 0
    ? clamp(
        Math.max(
          o.t2mC != null && Number.isFinite(o.t2mC) ? (2.5 - o.t2mC) / 4.5 : 0,
          o.freezingLevelM != null && Number.isFinite(o.freezingLevelM) ? (650 - o.freezingLevelM) / 550 : 0,
        ),
        0,
        1,
      ) * (1 - Math.exp(-precip / 0.15))
    : 0;
  const snowExtra = coldSnowFrac * clamp(precip / 0.8, 0.15, 1.0) * 0.75;
  // 2) 액체 강수 샤프트(Marshall-Palmer β_rain ∝ R^0.75) 및 구름 밑 증발 포화 수막(Virga / Pannus / Sub-cloud mist):
  //    비는 미세먼지 에어로졸을 세정하지만, 동시에 낙하 빗방울과 포화된 하층 습윤 수막이 파장 중립(회백색) 소광을 더해 구름 틈의 파란 하늘 노출을 가립니다.
  const warmRainDrive = (1 - coldSnowFrac) * (1 - Math.exp(-precip / 0.45));
  const dewSpread = o.t2mC != null && o.td2mC != null && Number.isFinite(o.t2mC - o.td2mC) ? Math.max(0, o.t2mC - o.td2mC) : Infinity;
  const subCloudSat = Math.max(smooth01(rh, 85, 97), Number.isFinite(dewSpread) ? smooth01(2.2 - dewSpread, 0, 1.8) : 0);
  const rainMistExtra = warmRainDrive * (0.18 + 0.34 * clamp(Math.pow(precip, 0.72) / 2.4, 0, 1)) + subCloudSat * (0.04 + 0.14 * warmRainDrive);
  const hydrometeorW = clamp(coldSnowFrac + 0.85 * warmRainDrive + 0.45 * subCloudSat * warmRainDrive, 0, 1);
  const extra = Math.max(0, op.aod - HAZE_BACKGROUND_AOD) + snowExtra + rainMistExtra;
  if (extra < 0.01) return undefined;
  const cap = precip >= 0.05 ? (0.65 + 0.75 * coldSnowFrac + 0.25 * warmRainDrive) : 3;
  // 빗방울·눈송이·구름 밑 수막(D >> λ)은 기하광학 Mie 산란이므로 파장 의존성(Ångström alpha)이 작아 하늘을 중성 회백색으로 뿌옇게 메웁니다.
  const alpha = op.alpha * (1 - 0.70 * hydrometeorW) + 0.20 * (0.70 * hydrometeorW);
  const g = op.g + (0.80 - op.g) * (0.65 * hydrometeorW);
  const omega = Math.max(op.omega, 0.98 * hydrometeorW);
  return { aod: Math.min(cap, extra), alpha, g, omega };
}

/**
 * 그날 지방 태양시 자정부터 장면 시각까지 층 바람(동·북 km/h)을 시간별 예보로 적분한 이동(km, 동·북). 관측점(거리가 가장 짧은 경로 점)의
 * 시간별 층 바람(windU·VLow/Mid/High)을 선형 보간해 10 분 걸음으로 더함. 그 시각 바람이 없으면 fallback(지금 바람)을 씀.
 * 시각이 바뀌어도 이동이 이어지므로 시간 막대를 움직이면 구름이 바람 따라 연속으로 흘러감.
 */
function integratedDriftKm(a: LiveSceneArgs, band: 'low' | 'mid' | 'high', fallback: [number, number]): [number, number] {
  const DAY = 86400000, t = a.date.getTime(), lonMs = (a.lon / 360) * DAY;
  const t0 = Math.floor((t + lonMs) / DAY) * DAY - lonMs;
  const pts = a.pathData ?? [];
  let obsPt = pts[0];
  for (const q of pts) if (Number.isFinite(q.distance) && (!obsPt || q.distance < obsPt.distance)) obsPt = q;
  const h = obsPt?.hourly;
  const key = band === 'low' ? 'Low' : band === 'mid' ? 'Mid' : 'High';
  const us = h?.[`windU${key}` as const], vs = h?.[`windV${key}` as const], ts = h?.timeMs;
  const windAt = (tm: number): [number, number] => {
    if (!ts || !us || !vs || ts.length < 2) return fallback;
    let i = 0;
    while (i + 1 < ts.length && ts[i + 1] < tm) i++;
    if (i + 1 >= ts.length || tm < ts[0]) return fallback;
    const f = Math.min(1, Math.max(0, (tm - ts[i]) / Math.max(1, ts[i + 1] - ts[i])));
    const u = us[i] + (us[i + 1] - us[i]) * f, v = vs[i] + (vs[i + 1] - vs[i]) * f;
    return Number.isFinite(u) && Number.isFinite(v) ? [u, v] : fallback;
  };
  const STEP = 600000;
  let x = 0, y = 0;
  for (let tm = t0; tm < t; tm += STEP) {
    const dt = Math.min(STEP, t - tm) / 3600000, [u, v] = windAt(tm + Math.min(STEP, t - tm) / 2);
    x += u * dt; y += v * dt;
  }
  return [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
}

const macroKnotCache = new Map<string, Partial<Record<'low' | 'mid' | 'high', { distance: number; azimuthOffset: number; cover: number }[]>>>();
const MACRO_KNOT_CACHE_MAX = 24;

interface DayPathStatsCacheEntry {
  dayT0: number;
  obsPt: CloudPathData | undefined;
  dLow: [number, number] | null;
  dMid: [number, number] | null;
  dHigh: [number, number] | null;
  dayBandMax: Record<'low' | 'mid' | 'high', number>;
  dayFairLowGenus: 'cu' | 'sc' | null;
  dayHighMeanPct: number | null;
}
const dayPathStatsCache = new WeakMap<CloudPathData[], DayPathStatsCacheEntry>();

function getDayPathStats(ptsAll: CloudPathData[], dayT0: number, dayT1: number): DayPathStatsCacheEntry {
  const hit = dayPathStatsCache.get(ptsAll);
  if (hit && hit.dayT0 === dayT0) return hit;

  let obsPt = ptsAll[0];
  for (const q of ptsAll) if (Number.isFinite(q.distance) && (!obsPt || q.distance < obsPt.distance)) obsPt = q;

  const dayWindOf = (band: 'low' | 'mid' | 'high'): [number, number] | null => {
    if (!ptsAll.length) return null;
    const h = obsPt?.hourly;
    const ts = h?.timeMs;
    const key = band === 'low' ? 'Low' : band === 'mid' ? 'Mid' : 'High';
    const us = h?.[`windU${key}` as const], vs = h?.[`windV${key}` as const];
    if (!ts || !us || !vs || ts.length === 0) return null;
    let su = 0, sv = 0, cnt = 0;
    for (let i = 0; i < ts.length; i++) {
      if (ts[i] >= dayT0 && ts[i] <= dayT1 && Number.isFinite(us[i]) && Number.isFinite(vs[i])) {
        su += us[i]; sv += vs[i]; cnt++;
      }
    }
    if (cnt === 0) {
      for (let i = 0; i < ts.length; i++) {
        if (Number.isFinite(us[i]) && Number.isFinite(vs[i])) {
          su += us[i]; sv += vs[i]; cnt++;
        }
      }
    }
    return cnt > 0 ? [su / cnt, sv / cnt] : null;
  };

  const dLow = dayWindOf('low'), dMid = dayWindOf('mid'), dHigh = dayWindOf('high');
  const hasDayWind = !!(dLow && dMid && dHigh);

  const dayBandMax: Record<'low' | 'mid' | 'high', number> = { low: 0, mid: 0, high: 0 };
  if (ptsAll.length >= 20) {
    const uniqPts = dropSeamCopies(ptsAll);
    for (const p of uniqPts) {
      if (!Number.isFinite(p.distance) || (p.distance ?? 0) > 400) continue;
      const h = p.hourly;
      const ts = h?.timeMs;
      if (!h) continue;
      const n = ts?.length ?? h.low?.length ?? 0;
      for (let i = 0; i < n; i++) {
        if (ts && ts.length === n && (ts[i] < dayT0 - 3600000 || ts[i] > dayT1 + 3600000)) continue;
        const lv = (h.low?.[i] ?? 0) / 100;
        const mv = (h.mid?.[i] ?? 0) / 100;
        const hv = (h.high?.[i] ?? 0) / 100;
        if (lv > dayBandMax.low) dayBandMax.low = lv;
        if (mv > dayBandMax.mid) dayBandMax.mid = mv;
        if (hv > dayBandMax.high) dayBandMax.high = hv;
      }
    }
  }

  const dayFairLowGenus = ((): 'cu' | 'sc' | null => {
    if (!hasDayWind || !obsPt?.hourly) return null;
    const h = obsPt.hourly;
    const ts = h.timeMs;
    const db = h.lowDeckBaseKm, dt = h.lowDeckTopKm;
    if (!ts || !db || !dt) return null;
    let sumLow = 0, cntLow = 0, sumThick = 0, cntThick = 0;
    for (let i = 0; i < ts.length; i++) {
      if (ts[i] < dayT0 + 8 * 3600000 || ts[i] > dayT0 + 18 * 3600000) continue;
      const c = h.low?.[i] ?? 0;
      if (c >= 5) { sumLow += c; cntLow++; }
      const b = db[i], t = dt[i];
      if (Number.isFinite(b) && Number.isFinite(t) && t > b) { sumThick += (t - b); cntThick++; }
    }
    if (cntLow === 0 || cntThick === 0) return null;
    return (sumLow / cntLow) < 55 && (sumThick / cntThick) >= 0.6 ? 'cu' : 'sc';
  })();

  const dayHighMeanPct = ((): number | null => {
    if (!hasDayWind || !obsPt?.hourly?.high) return null;
    const h = obsPt.hourly;
    const ts = h.timeMs;
    let s = 0, c = 0;
    for (let i = 0; i < h.high.length; i++) {
      if (ts && (ts[i] < dayT0 || ts[i] > dayT1)) continue;
      const v = h.high[i] ?? 0;
      if (v > 0) { s += v; c++; }
    }
    return c > 0 ? s / c : 20;
  })();

  const entry: DayPathStatsCacheEntry = {
    dayT0,
    obsPt,
    dLow,
    dMid,
    dHigh,
    dayBandMax,
    dayFairLowGenus,
    dayHighMeanPct,
  };
  if (ptsAll.length > 0) dayPathStatsCache.set(ptsAll, entry);
  return entry;
}

/**
 * 상층 권운(ci)의 실효 겉보기 하늘 덮임(0~1):
 * NWP 격자 평균 상층 운량이 1~15% 로 낮게 예보되는 날에도 상층 제트기류(20~55 m/s)나 낙하 빙정 꼬리(virga/mare's tails)가
 * 하늘을 가로질러 길게 뻗으면 시야를 가로지르는 가닥 면적은 격자 평균보다 훨씬 넓게 펼쳐집니다.
 * 2% 예보가 거시 문턱(macroLut)과 겹쳐 1~2 조각 점으로 소멸하지 않고 하늘을 가로지르는 새털구름 결을 형성하도록 연속 보강합니다.
 */
export function effectiveHighCoverOf(q: CloudData, fallbackWindHighKmh = 0): number {
  const rawPct = Math.min(100, Math.max(0, q.high ?? 0));
  if (rawPct <= 0) return 0;
  const c0 = rawPct / 100;
  const wKmh = q.windUHigh != null && q.windVHigh != null && Number.isFinite(q.windUHigh) && Number.isFinite(q.windVHigh)
    ? Math.hypot(q.windUHigh, q.windVHigh)
    : fallbackWindHighKmh;
  const jetW = clamp((wKmh / 3.6 - 14) / 28, 0, 1);
  // 관측점(dist ≈ 0)에서는 극저운량(1~12%) 권운만 거시 문턱(macroLut)에 의해 1~2 조각 점으로 소멸하지 않게 가닥 바닥을 보강하고,
  // 15% 이상 구간에서는 FLOW_COVER_REMAP.ci 와 이중으로 증폭되어 30% 권운이 하늘 75%를 덮는 현상을 막기 위해 rawPct >= 18% 에서 보강분이 0 으로 수렴하게 합니다.
  const distKm = Math.max(0, q.distance ?? 0);
  const azRad = ((q.azimuthOffset ?? 0) * Math.PI) / 180;
  const corridorWave = distKm > 1
    ? Math.max(0, 0.45 + 0.35 * Math.sin(azRad * 2.0 + distKm * 0.043 + 0.7) + 0.20 * Math.cos(azRad * 3.0 - distKm * 0.029 + 1.9))
    : 1;
  const distDamp = distKm > 1 ? Math.exp(-distKm / 72) * corridorWave : 1;
  const lowEndTaper = Math.max(0, 1 - smooth01(rawPct, 10, 22));
  const streakFloor = (0.06 + 0.08 * jetW) * Math.pow(clamp(rawPct / 10, 0, 1), 0.5) * lowEndTaper * distDamp;
  return Math.min(1, c0 + streakFloor * (1 - c0));
}

function toMacroRing(list: CloudData[]): Partial<Record<'low' | 'mid' | 'high', { distance: number; azimuthOffset: number; cover: number }[]>> | undefined {
  const ringPts = dropSeamCopies(list.filter(q => Number.isFinite(q.distance) && Number.isFinite(q.azimuthOffset)));
  if (ringPts.length < 20) return undefined;
  const dewOf = (q: CloudData) => (q.t2mC != null && q.td2mC != null && Number.isFinite(q.t2mC - q.td2mC) ? q.t2mC - q.td2mC : Infinity);
  return {
    low: ringPts.map(q => ({
      distance: q.distance ?? 0,
      azimuthOffset: q.azimuthOffset ?? 0,
      cover: closedBandCoverOf(q.low ?? 0, q.mid ?? 0, q.precipitation ?? 0, q.humidity ?? 70, dewOf(q), q.total ?? 0),
    })),
    mid: ringPts.map(q => ({
      distance: q.distance ?? 0,
      azimuthOffset: q.azimuthOffset ?? 0,
      cover: closedBandCoverOf(q.mid ?? 0, Math.max(q.low ?? 0, q.high ?? 0), q.precipitation ?? 0, q.humidity ?? 70, dewOf(q), q.total ?? 0),
    })),
    high: ringPts.map(q => ({ distance: q.distance ?? 0, azimuthOffset: q.azimuthOffset ?? 0, cover: effectiveHighCoverOf(q) })),
  };
}

function getCachedMacroKnot(pathData: CloudPathData[], knotMs: number): Partial<Record<'low' | 'mid' | 'high', { distance: number; azimuthOffset: number; cover: number }[]>> | undefined {
  const p0 = pathData[0];
  const sig = `${pathData.length}|${p0?.hourly?.time?.[0] ?? ''}|${p0?.hourly?.low?.[0] ?? ''}|${p0?.hourly?.low?.[12] ?? ''}|${knotMs}`;
  const hit = macroKnotCache.get(sig);
  if (hit) {
    macroKnotCache.delete(sig);
    macroKnotCache.set(sig, hit);
    return hit;
  }
  const wx = getInterpolatedWeather(pathData, new Date(knotMs));
  const ring = toMacroRing(wx);
  if (ring) {
    macroKnotCache.set(sig, ring);
    if (macroKnotCache.size > MACRO_KNOT_CACHE_MAX) {
      const oldest = macroKnotCache.keys().next().value;
      if (oldest !== undefined) macroKnotCache.delete(oldest);
    }
  }
  return ring;
}

/**
 * 개발 전용 주입: `globalThis.__volInputOverride`(장면 내보내기 JSON 의 input)가 있으면 그 값으로 장면 입력을 덮어씀.
 * 폰에서 나온 장면을 맥북 웹 하네스(앱 화면 코드 그대로)에서 재현해 '앱 경로 차이'와 'GPU 차이'를 가르려는 것(2026-11-30). 평소엔 undefined 라 아무 일도 없음.
 */
export function buildLiveScene(a: LiveSceneArgs): LiveScene {
  const r = buildLiveSceneImpl(a);
  const o = (globalThis as { __volInputOverride?: VolumetricSceneInput & { date: string | number | Date } }).__volInputOverride;
  if (!o) return r;
  return { ...r, input: { ...r.input, ...o, date: new Date(o.date) } as VolumetricSceneInput };
}

// ── buildLiveSceneImpl 의 단계들(2026-12-09 분해; 본문은 줄 그대로, 출력은 tools/audit/golden-live-scene.js 로 고정) ──

type C1 = { a: LiveSceneArgs } & ReturnType<typeof observeScene> & { obs: CloudData };
type C2 = C1 & ReturnType<typeof weatherStage>;
type C3 = C2 & ReturnType<typeof windStage>;
type C4 = C3 & ReturnType<typeof particleStage>;
type C5 = C4 & ReturnType<typeof flowOptsStage>;
type C6 = C5 & ReturnType<typeof layerSeedStage>;
type C7 = C6 & ReturnType<typeof dniStage>;
type C8 = C7 & ReturnType<typeof lowLayerStage>;
type C9 = C8 & ReturnType<typeof deckThickStage>;
type C10 = C9;
type C11 = C10;
type C12 = C11 & ReturnType<typeof fillStage>;
type C13 = C12 & ReturnType<typeof mistStage>;
type C14 = C13 & ReturnType<typeof adjustStage>;
type C15 = C14 & ReturnType<typeof summaryStage>;
type C16 = C15 & ReturnType<typeof macroRingStage>;

/** 해 위치 · 관측(예보 + METAR + 시정) 고르기 — 관측이 없으면 obs 가 null. */
function observeScene(a: LiveSceneArgs) {
  const sun = sunPosition(a.date, a.lat, a.lon);
  const sunAz = ((sun.azimuth * 180) / Math.PI + 180 + 360) % 360;
  const sunAltDeg = (sun.altitude * 180) / Math.PI;
  const obsRaw = a.obs ?? (a.interpolatedWeather?.[0] ?? (a.pathData?.length ? getInterpolatedWeather(a.pathData, a.date)[0] ?? null : null));
  // 변분 자료동화(3D-Var + Advection-Diffusion-OU + Huber-IRLS): METAR 연직 가시 한계(clearBelowM)와 다중 NWP 앙상블 분산, 주간 위성 일사를 결합합니다.
  const assim = obsRaw ? assimilateObserverWeather({
    obs: obsRaw,
    lat: a.lat,
    lon: a.lon,
    groundM: a.heightM,
    sceneMs: a.date.getTime(),
    sunAltDeg,
    metars: a.metars,
    nearestMetar: a.metar,
  }) : null;
  const metarOv = assim && assim.assimilated ? { obs: assim.obs, note: assim.diagnostics.note } : null;
  const assimilation = assim?.diagnostics ?? null;
  // 관측 시정: 주변 공항 여러 곳의 거리 · 시간 무게 평균(예보 시정은 맑게 나오는 날이 많음 — 2026-11-27 예보 24 km, 공항 4~13 km 박무).
  // 단, 모든 관측소가 상한 보고(9999 / 6+ SM / CAVOK = '10km 이상 맑음')일 때는 capped=true 로 전달해 10km 박무(AOD ~0.60)로 오인하지 않게 한다.
  const visFix = obsRaw && a.metars?.length ? visibilityFromReports(a.metars, a.date.getTime(), a.lat, a.lon) : null;
  const obs0 = assim?.obs ?? obsRaw;
  const obs = obs0 && visFix ? { ...obs0, visibilityObs: visFix.visM, visibilityObsWeight: visFix.weight, visibilityObsCapped: visFix.capped } : obs0;
  const base: VolumetricSceneInput = {
    lat: a.lat, lon: a.lon, heightM: a.heightM, date: a.date,
    az: a.az ?? sunAz, el: a.el ?? 15, fov: a.fov ?? 60,
    altitudeM: a.altitudeM,
    layers: [],
  };
  return { sun, sunAz, sunAltDeg, obsRaw, metarOv, assimilation, visFix, obs0, obs, base };
}

/** 거시 상태장 · 층별 종류 판정(forecast · renderForecast). */
function weatherStage(c: C1) {
  const { a, sunAz, sunAltDeg, metarOv, obs } = c;
  // §132 거시 상태장: 주변 10여개 좌표로부터 동서/남북 1차 운량 기울기와 해 방향 직달광 차폐율 계산
  const interpolatedList = (a.interpolatedWeather && a.interpolatedWeather.length > 1)
    ? a.interpolatedWeather
    : (a.pathData?.length ? getInterpolatedWeather(a.pathData, a.date) : [obs]);
  const macro = buildMacroWeatherField(dropSeamCopies(interpolatedList), sunAz, sunAltDeg, metarOv ? { low: obs.low, mid: obs.mid, high: obs.high } : undefined);

  const forecast = classifyGenus({
    low: obs.low, mid: obs.mid, high: obs.high,
    profile: profileOf(obs), groundM: a.heightM,
    precipitationMm: obs.precipitation, humidityPct: obs.humidity,
    isDay: sunAltDeg > -1.5,
  });
  // 0 < 운량 < 20% 구간에서 classifyGenus 기본 문턱(minCover=20) 때문에 genus 가 null(takram 기본 잡음)로 빠져
  // 20% 경계를 넘을 때 구름 형태가 통째로 튀는 현상을 막기 위해 렌더용 보조 분류는 최소 운량 바닥을 20%로 올려 판정합니다.
  const renderForecast = classifyGenus({
    low: Math.max(obs.low, 20), mid: Math.max(obs.mid, 20), high: Math.max(obs.high, 20),
    profile: profileOf(obs), groundM: a.heightM,
    precipitationMm: obs.precipitation, humidityPct: obs.humidity,
    isDay: sunAltDeg > -1.5,
  });
  return { interpolatedList, macro, forecast, renderForecast };
}

/** 층별 바람 · 하루 경로 통계 · 전단 · 흐름 시드 · 드리프트. */
function windStage(c: C2) {
  const { a, obs } = c;
  // §130 층별 바람(부는 방향 성분, km/h, 동·북) — 예보 기압면 바람(850/600/250 hPa)이 있으면 그것, 없으면 대용값(skyColumn).
  // 5 km/h 눈금, 전단 방향 10° 눈금으로 묶습니다 — 10분 예보 보간마다 날씨 타일(수 초)을 다시 만들지 않게. 흐름 시드는 자리·날짜 해시.
  const { winds } = resolveLayerWinds(obs);
  const q5 = (v: number) => Math.round(v / 5) * 5;
  const windOf = (band: 'low' | 'mid' | 'high'): [number, number] => {
    const u = band === 'low' ? obs.windULow : band === 'mid' ? obs.windUMid : obs.windUHigh;
    const v = band === 'low' ? obs.windVLow : band === 'mid' ? obs.windVMid : obs.windVHigh;
    if (u != null && v != null && Number.isFinite(u) && Number.isFinite(v)) return [u, v];
    const w = winds[band], to = ((w.bearingDeg + 180) * Math.PI) / 180;   // bearing 은 불어오는 쪽
    return [w.speedKmh * Math.sin(to), w.speedKmh * Math.cos(to)];
  };
  const spd = Math.max(0, Math.min(1.5, Number.isFinite(a.cloudSpeed as number) ? (a.cloudSpeed as number) : 1));
  const sp = (w: [number, number]): [number, number] => (spd === 1 ? w : [w[0] * spd, w[1] * spd]);
  const W = { low: sp(windOf('low')), mid: sp(windOf('mid')), high: sp(windOf('high')) };
  const ptsAll = a.pathData ?? [];
  const DAY = 86400000, lonMs = (a.lon / 360) * DAY;
  const dayT0 = Math.floor((a.date.getTime() + lonMs) / DAY) * DAY - lonMs;
  const dayT1 = dayT0 + DAY;
  const { dLow, dMid, dHigh, dayBandMax, dayFairLowGenus, dayHighMeanPct } = getDayPathStats(ptsAll, dayT0, dayT1);
  const hasDayWind = !!(dLow && dMid && dHigh);
  const Wpat = hasDayWind ? { low: sp(dLow!), mid: sp(dMid!), high: sp(dHigh!) } : W;

  const envCoverOf = (m: number) => (m >= 0.82 ? Math.round((0.96 + 0.04 * smooth01(m, 0.82, 0.92)) * 100) / 100 : m >= 0.02 ? 0.96 : 0);
  const tileCoverEnvelope: Partial<Record<'low' | 'mid' | 'high', number>> | undefined = ptsAll.length >= 20 ? {
    low: envCoverOf(dayBandMax.low),
    mid: envCoverOf(dayBandMax.mid),
    high: envCoverOf(dayBandMax.high),
  } : undefined;

  const shearOf = (band: 'low' | 'mid' | 'high'): [number, number] => {
    const [au, av] = band === 'low' ? Wpat.mid : Wpat.high, [bu, bv] = band === 'low' ? Wpat.low : Wpat.mid;
    const su = au - bu, sv = av - bv, m = Math.hypot(su, sv);
    if (m < 1e-6) return [0, 0];
    const ang = ((Math.round((Math.atan2(su, sv) * 180) / Math.PI / 10) * 10) * Math.PI) / 180, mq = q5(m);
    return [mq * Math.sin(ang), mq * Math.cos(ang)];
  };
  // 2026-11-13 무늬 씨앗은 하루 하나(지방 태양시 자정에 바뀜) — 한 시간마다 바뀌면 시간 막대가 정시를 넘을 때마다 구름 배치가 통째로 새로 나왔음.
  // 운량·종류가 바뀌면 같은 무늬에서 문턱만 달라져 구름이 자라거나 줄어듦. 자리는 아래 driftKm(바람 적분)이 옮김.
  const flowSeed = flowSeedOf(a.lat, a.lon, a.date, 24);
  const driftKm = (band: 'low' | 'mid' | 'high'): [number, number] => {
    if (hasDayWind) {
      // setGenusDrift 가 q5(Wpat) 속도로 장면 시각 이후 드리프트를 외삽하므로, 자정(dayT0)부터 장면 시각까지의 누적 이동도
      // 동일한 q5(Wpat) 속도로 적분해야 장면 시각(버킷)이 바뀔 때 위상 단차(UV 점프)가 0이 됩니다.
      const dtH = (a.date.getTime() - dayT0) / 3600000;
      return [q5(Wpat[band][0]) * dtH, q5(Wpat[band][1]) * dtH];
    }
    return integratedDriftKm(a, band, W[band]);
  };
  return { winds, q5, windOf, spd, sp, W, ptsAll, DAY, dayT0, dayT1, dLow, dMid, dHigh, dayBandMax, dayFairLowGenus, dayHighMeanPct, hasDayWind, Wpat, envCoverOf, tileCoverEnvelope, shearOf, flowSeed, driftKm };
}

/** 열역학 단면 · 층 밑면 추정 · 층별 입자 상태(pState). */
function particleStage(c: C3) {
  const { a, obs, forecast, Wpat, shearOf } = c;
  const thermo = thermoOf(obs, a.heightM);
  const lowBaseEstM = Math.max(a.heightM + 300, (forecast.lowBaseKm ?? (obs.layerAltLowKm ?? FALLBACK_ALT_KM.low)) * 1000);
  const midBaseEstM = Math.max(a.heightM + 1000, (forecast.midBaseKm ?? (obs.layerAltMidKm ?? FALLBACK_ALT_KM.mid)) * 1000);
  const highBaseEstM = Math.max(7200, (forecast.highBaseKm ?? (obs.layerAltHighKm ?? FALLBACK_ALT_KM.high)) * 1000);
  const [shLowU, shLowV] = shearOf('low');
  const [shMidU, shMidV] = shearOf('mid');
  const [shHighU, shHighV] = shearOf('high');
  const pStateLow = particleCloudState({
    tCloudC: thermoAt(lowBaseEstM + 400, thermo).tC,
    t2mC: obs.t2mC,
    rhPct: obs.humidity ?? 75,
    precipMm: obs.precipitation ?? 0,
    windSpeedMps: Math.hypot(Wpat.low[0], Wpat.low[1]) / 3.6,
    shearPerSec: Math.hypot(shLowU, shLowV) / 3.6 / 2500,
    freezingLevelM: obs.freezingLevelM,
    cloudBaseM: lowBaseEstM,
  });
  const pStateMid = particleCloudState({
    tCloudC: thermoAt(midBaseEstM + 500, thermo).tC,
    t2mC: obs.t2mC,
    rhPct: obs.humidity ?? 70,
    precipMm: obs.precipitation ?? 0,
    windSpeedMps: Math.hypot(Wpat.mid[0], Wpat.mid[1]) / 3.6,
    shearPerSec: Math.hypot(shMidU, shMidV) / 3.6 / 3500,
    freezingLevelM: obs.freezingLevelM,
    cloudBaseM: midBaseEstM,
  });
  const pStateHigh = particleCloudState({
    tCloudC: thermoAt(highBaseEstM + 500, thermo).tC,
    t2mC: obs.t2mC,
    rhPct: Math.max(60, obs.humidity ?? 65),
    precipMm: 0,
    windSpeedMps: Math.hypot(Wpat.high[0], Wpat.high[1]) / 3.6,
    shearPerSec: Math.hypot(shHighU, shHighV) / 3.6 / 4000,
    freezingLevelM: obs.freezingLevelM,
    cloudBaseM: highBaseEstM,
  });
  return { thermo, lowBaseEstM, midBaseEstM, highBaseEstM, shLowU, shLowV, shMidU, shMidV, shHighU, shHighV, pStateLow, pStateMid, pStateHigh };
}

/** 층별 흐름 옵션(flowOpts) 만드는 함수. */
function flowOptsStage(c: C4) {
  const { obs, macro, q5, hasDayWind, Wpat, shearOf, flowSeed, thermo, pStateLow, pStateMid, pStateHigh } = c;
  const NBAND: Record<'low' | 'mid' | 'high', [number, number]> = { low: [1000, 2500], mid: [3000, 6000], high: [7000, 11000] };
  const flowOpts = (band: 'low' | 'mid' | 'high') => {
    const [u, v] = Wpat[band], [su, sv] = shearOf(band);
    const nB = !hasDayWind ? bruntN(thermo, NBAND[band][0], NBAND[band][1]) : (band === 'high' ? 0.014 : 0.012);
    const mGrad = macro[band];
    const pBand = band === 'low' ? pStateLow : band === 'mid' ? pStateMid : pStateHigh;
    const stab = atmosphericStabilityState({
      thermo,
      zLoM: NBAND[band][0],
      zHiM: NBAND[band][1],
      windSpeedMps: Math.hypot(u, v) / 3.6,
      shearPerSec: Math.hypot(su, sv) / 3.6 / (band === 'low' ? 2500 : band === 'mid' ? 3500 : 4000),
      gustKmh: obs.gustKmh,
      showersMm: obs.showers,
      band,
    });
    return {
      windU: q5(u), windV: q5(v), shearU: su, shearV: sv, flowSeed,
      turbulence: stab.turbulence,
      waveCoherence: stab.waveCoherence,
      ...(nB != null ? { flowN: nB } : {}),
      ...(pBand && pBand.spectralSigmaKm > 0 ? { spectralSigmaKm: pBand.spectralSigmaKm } : {}),
      ...(pBand ? { flowLifeSec: pBand.lifeSec, effectiveG: pBand.effectiveG } : {}),
      ...(hasDayWind ? {
        shearDzKm: band === 'low' ? 2.5 : 4.0,
        flowCoreWindU: q5(Wpat.low[0]),
        flowCoreWindV: q5(Wpat.low[1]),
        flowCoreAniso: 1.0,
      } : {}),
      macroGradX: mGrad?.gradXPer100Km ?? 0,
      macroGradY: mGrad?.gradYPer100Km ?? 0,
      beamTransmittance: macro.beamTransmittance[band] ?? 1,
      sunGap: macro.sunGap,
    };
  };
  return { NBAND, flowOpts };
}

/** 층 목록 · 먼 구름 전용 레인(farOnlyLayer). */
function layerSeedStage(c: C5) {
  const { a, obs, interpolatedList, forecast, dayFairLowGenus, dayHighMeanPct, tileCoverEnvelope, flowOpts } = c;
  const groundKm = a.heightM / 1000;
  const layers: VolumetricLayerInput[] = [];
  // 2026-11-19 먼 구름만 있는 층(서울 일출: 관측점 저층 0~11 %, 동쪽 70~130 km 저층 47~76 %). 관측점 운량이 0 이면 레인이 없어
  // 테두리 덱(50~385 km)이 그 층을 아예 그리지 못했음 → 고리 400 km 안 상위 분위수(p90)가 15 % 이상이거나 하루 중 그 띠에 구름이 있으면 작은 운량 레인을 유지합니다.
  // 타일 운량은 volumetricScene 의 macroTileCover 가 고리 값으로 올리고, 가까운 하늘은 거시 문턱이 관측점 운량(≈0)으로 깎습니다.
  const farRing = interpolatedList.filter(q => Number.isFinite(q.distance) && (q.distance ?? 0) > 0 && (q.distance ?? 0) <= 400);
  // 하루 중 잠깐이라도 구름이 있었다는 이유(tileCoverEnvelope = 0.96)만으로 관측점 0%인 맑은 시각에도 farOnlyLayer(sc τ27 등)가 상시 켜지지 않도록,
  // 반드시 '현재 시각'의 주변 고리(farRing) 상위 분위수(p90)가 FAR_ONLY_MIN(15%) 이상일 때만 먼 구름 전용 레인을 활성화합니다.
  const farCap = (band: 'low' | 'mid' | 'high') => {
    if (farRing.length < 12) return 0;
    const v = farRing.map(q => Math.min(100, Math.max(0, q[band] ?? 0)) / 100).sort((x, y) => x - y);
    return v[Math.min(v.length - 1, Math.floor(v.length * 0.9))];
  };
  const FAR_ONLY_MIN = 0.15, FAR_ONLY_COVER = 0.001;
  const farOnlyLayer = (band: 'low' | 'mid' | 'high'): VolumetricLayerInput | null => {
    if (farCap(band) < FAR_ONLY_MIN) return null;
    if (band === 'low') {
      const gLow = dayFairLowGenus ?? 'sc';
      const baseKm = Math.max(groundKm + 0.15, forecast.lowBaseKm ?? (obs.layerAltLowKm ?? FALLBACK_ALT_KM.low) - 0.3);
      return { genus: gLow, cover: FAR_ONLY_COVER, baseKm, thicknessM: 550, band, opts: { ...flowOpts('low'), tileGenus: gLow, spacingKm: aspectSpacingKm(gLow, 550) } };
    }
    if (band === 'mid') {
      const baseKm = Math.max(groundKm + 0.5, 2.2, forecast.midBaseKm ?? (obs.layerAltMidKm ?? FALLBACK_ALT_KM.mid) - 0.3);
      return { genus: 'ac', cover: FAR_ONLY_COVER, baseKm, band, opts: { ...flowOpts('mid'), tileGenus: 'ac' } };
    }
    const baseKm = Math.max(7.2, forecast.highBaseKm ?? (obs.layerAltHighKm ?? FALLBACK_ALT_KM.high) - 0.2);
    const baseOpts = flowOpts('high');
    const ciKnobs = dayHighMeanPct != null
      ? cirrusVeilKnobs({ highPct: dayHighMeanPct, midPct: 25, lowPct: 25, shearU: baseOpts.shearU, shearV: baseOpts.shearV, thicknessM: 1000 })
      : {};
    return { genus: 'ci', cover: FAR_ONLY_COVER, baseKm, band, opts: { ...baseOpts, ...ciKnobs, tileGenus: 'ci' } };
  };
  return { groundKm, layers, farRing, farCap, FAR_ONLY_MIN, farOnlyLayer };
}

/** 직달일사(DNI) 두께 · 빔 하한 · 두꺼운 상층 승격 · 응결고도 · 산 위 구름 속 판정. */
function dniStage(c: C6) {
  const { a, sunAltDeg, metarOv, obs, macro, forecast, W, thermo, groundKm } = c;
  /**
   * §158 직달일사(DNI)가 말하는 구름 두께. 운량 규칙은 상층 100 % 를 얇은 권운으로, 중층을 고적운으로 그리는데 DNI 가 맑은 날의 5 % 아래면
   * (해가 가려짐) 그 층은 두꺼운 **시트**입니다 — 상층 ci → cs(소광을 τ 에 맞춤), 중층 ac → as. 10/24 서울 "상층 100 %·DNI 29 W/m²"
   * 가 맑게 그려진 일에서. 하네스로 잰 cs 소광 ↔ 아래에서 본 불투명도: τ_render ≈ 57 × densityScale(1000 m 층) → densityScale = τ/57.
   */
  // §160 관측 덮어쓰기 2 — 위성 관측 DNI 가 그 시각에 있으면 예보 DNI 대신(관측 없는 시각·밤·미래는 예보).
  const dniPick = pickDni(obs);
  const effAodForDni = aerosolOpticsFromObs(obs)?.aod ?? obs.aod550;
  const tauDni = cloudOpticalDepthFromDni(dniPick.dni, sunAltDeg, effAodForDni);
  // 2026-12-03 일사 보정: 땅에 닿은 직달(DNI/맑은 날 DNI = e^−τ_DNI)은 해 쪽 광선이 모든 높이를 지나온 값이므로, 어느 층 꼭대기에 닿는 빔도 이보다 작을 수 없음.
  //   단, METAR 관측이 저·중층을 짙은 흐림으로 덮어쓴 상태에서 예보(비위성) DNI 는 구 예보의 맑은 직달일 수 있으므로 관측 운량에 따라 연속 감쇠합니다.
  if (tauDni != null) {
    const obsBlockW = metarOv && dniPick.source !== 'sat' ? smooth01(Math.max(obs.low ?? 0, obs.mid ?? 0), 75, 94) : 0;
    const tDni = Math.exp(-Math.max(0, tauDni)) * (1 - obsBlockW);
    const bt = macro.beamTransmittance;
    bt.low = Math.max(bt.low, tDni); bt.mid = Math.max(bt.mid, tDni); bt.high = Math.max(bt.high, tDni);
  }
  const thickVeil = tauDni != null && tauDni >= DNI_VEIL_TAU;
  const promoteHigh = thickVeil && forecast.high === 'ci' && obs.high >= 80;
  // 상층이 두꺼운 시트를 다 맡으면 중층은 그대로; 상층이 모자라면(80 % 미만) 중층 50 % 이상을 고층운으로.
  const promoteMid = thickVeil && tauDni! >= DNI_SHEET_TAU && forecast.mid === 'ac' && obs.mid >= 50 && !(promoteHigh && obs.high >= 95);
  // §136 적운류 밑면 = 지면 + 응결고도(물리를 켰을 때만 volumetricScene 이 씀). 지상 이슬점이 없으면 없음.
  const lclKm = lclBaseKm(thermo);
  const rhAtGround = (() => {
    const rl = thermo.rhLevels;
    if (!rl?.length) return obs.humidity ?? 0;
    const sorted = [...rl].sort((p, q) => p.zM - q.zM);
    if (a.heightM <= sorted[0].zM) return Math.max(sorted[0].rhPct, obs.humidity ?? 0);
    for (let i = 1; i < sorted.length; i++) {
      if (a.heightM <= sorted[i].zM) {
        const span = Math.max(1, sorted[i].zM - sorted[i - 1].zM);
        const f = (a.heightM - sorted[i - 1].zM) / span;
        return sorted[i - 1].rhPct * (1 - f) + sorted[i].rhPct * f;
      }
    }
    return obs.humidity ?? sorted[sorted.length - 1].rhPct;
  })();
  const dewSpread = obs.t2mC != null && obs.td2mC != null ? obs.t2mC - obs.td2mC : Infinity;
  const inMountainCloud =
    forecast.lowBaseKm != null &&
    groundKm >= forecast.lowBaseKm - 0.05 &&
    (forecast.lowTopKm == null || groundKm <= forecast.lowTopKm) &&
    (rhAtGround >= 95 || dewSpread <= 1.5);
  const smoothStep01 = (v: number, e0: number, e1: number) => {
    const t = clamp((v - e0) / Math.max(1e-6, e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const q05 = (x: number) => Math.round(x * 20) / 20;
  return { dniPick, effAodForDni, tauDni, thickVeil, promoteHigh, promoteMid, lclKm, rhAtGround, dewSpread, inMountainCloud, smoothStep01, q05 };
}

/** 저층 레이어(cb 모루 · cg · 층적운/적운/층운 연속 보간). */
function lowLayerStage(c: C7) {
  const { sunAltDeg, obs, base, forecast, renderForecast, dayFairLowGenus, hasDayWind, pStateLow, pStateHigh, flowOpts, groundKm, layers, farOnlyLayer, lclKm, rhAtGround, dewSpread, inMountainCloud, smoothStep01, q05 } = c;
  let anvil: VolumetricLayerInput | null = null;
  // 저층: 단면 덱이 있으면 밑면·두께를 그대로, 없으면 층 높이(가운데)에서 두께의 반을 뺀 밑면.
  if (obs.low > 0) {
    const thick = forecast.lowBaseKm != null && forecast.lowTopKm != null ? (forecast.lowTopKm - forecast.lowBaseKm) * 1000 : NaN;
    let thicknessM = Number.isFinite(thick) ? clamp(thick, 300, 3000) : undefined;
    const centerKm = obs.layerAltLowKm ?? FALLBACK_ALT_KM.low;
    const minBaseKm = inMountainCloud ? Math.max(0, groundKm - 0.05) : groundKm + 0.15;
    const baseKm = Math.max(
      minBaseKm,
      forecast.lowBaseKm ?? centerKm - (thicknessM ?? 1200) / 2000,
    );
    const rawLowGenus = forecast.low ?? renderForecast.low ?? 'sc';
    const convCover = closedBandCoverOf(obs.low, obs.mid ?? 0, obs.precipitation ?? 0, obs.humidity ?? 75, dewSpread, obs.total ?? 0);
    const convSatW = smoothStep01(convCover, 0.78, 0.98);
    const convRainW = clamp((obs.precipitation ?? 0) / 0.25, 0, 1);
    const convSheetW = convSatW * Math.max(0.55 * convSatW, convRainW, pStateLow.largeDropFrac + pStateLow.snowFlakeFrac);
    const convFloor = q05(clamp(convSheetW * 0.36 + pStateLow.satFloor * convSatW, 0, 0.42));
    const convMode = q05(2.0 - 0.9 * convSheetW);
    if (rawLowGenus === 'cb') {
      // 적란운: 탑은 밑면~권계면 한 층, 모루는 4번째 채널에 같은 씨앗으로 — 바람 방향은 중층 바람.
      const topKm = Math.max(baseKm + 4, CB_TOP_KM);
      const windDeg = obs.windUMid != null && obs.windVMid != null ? ((Math.atan2(obs.windUMid, obs.windVMid) * 180) / Math.PI + 360) % 360 : 30;
      const opts = { seed: 7, windDeg, ...flowOpts('low'), flowMode: convMode, flowFloor: convFloor, powderWeight: pStateLow.powderScale, haloWeight: GENUS_MICRO.cbanvil.halo * pStateHigh.haloScale };
      layers.push({ genus: 'cb', cover: convCover, baseKm, thicknessM: (topKm - baseKm) * 1000, band: 'low', opts, physBaseKm: lclKm ?? undefined });
      anvil = { genus: 'cbanvil', cover: 1, baseKm: topKm - CB_ANVIL_THICK_M / 1000 * 0.8, thicknessM: CB_ANVIL_THICK_M, band: 'high', opts };
    } else if (rawLowGenus === 'cg') {
      layers.push({ genus: 'cg', cover: convCover, baseKm, thicknessM: Math.max(thicknessM ?? 0, 2500), band: 'low', opts: { ...flowOpts('low'), flowMode: convMode, flowFloor: convFloor, powderWeight: pStateLow.powderScale, haloWeight: 0 }, physBaseKm: lclKm ?? undefined });
    } else {
      const g = ((rawLowGenus === 'cu' || rawLowGenus === 'sc') && dayFairLowGenus ? dayFairLowGenus : renderGenusFor(rawLowGenus)) ?? 'sc';
      // ── 확장 2: 구름 종류(cu ↔ sc ↔ st/ns) 전환 경계의 연속 형태·단면·광학 보간 ──
      // 운량·두께·강수·입자 구성비로부터 대류성(convW: cu 쪽)과 층운/시트성(sheetW: st/ns 쪽)을 연속 가중치로 계산해,
      // 문턱(54→55% 등)을 넘을 때 단면·조명·결이 튀지 않고 2D 베이스 타일(tileGenus)도 하루 동안 재사용됩니다.
      const coverFrac = clamp(obs.low / 100, 0.05, 1);
      const rainWeight = clamp((obs.precipitation ?? 0) / 0.25, 0, 1);
      const capeW = obs.capeJkg != null && Number.isFinite(obs.capeJkg) ? smoothStep01(obs.capeJkg, 40, 500) : 0;
      const thickEstM = Number.isFinite(thick) ? thick : (g === 'cu' ? 900 : 650);
      const dayConvFade = smoothStep01(sunAltDeg, -1.5, 2.5);
      const convW = clamp(
        (0.55 * smoothStep01(58, 25, obs.low) + 0.30 * smoothStep01(450, 1100, thickEstM) + 0.15 * capeW)
          * (1 - 0.75 * rainWeight) * (0.5 + 0.5 * pStateLow.smallDropFrac) * dayConvFade,
        0,
        1,
      );
      const rhSatW = Math.max(smoothStep01(rhAtGround, 76, 97), Number.isFinite(dewSpread) ? smoothStep01(3.5 - dewSpread, 0, 2.6) : 0);
      const sheetW = clamp(
        Math.max(
          smoothStep01(obs.low, 56, 94) * (0.45 + 0.55 * (1 - convW)),
          rainWeight * 0.8 + pStateLow.snowFlakeFrac * 0.75 + pStateLow.largeDropFrac * 0.45 + rhSatW * smoothStep01(obs.low, 62, 90) * 0.55,
        ),
        0,
        1,
      );
      const fairCapCu = 360 + 940 * Math.pow(coverFrac, 0.75);
      // 2026-12-03 층적운 두께 상한을 낮춤(320 + 680·c^0.75 → 200 + 400·c^0.75, 운량 50 % 720 → 440 m, 100 % 1000 → 600 m).
      //   층적운 두께는 대개 200 ~ 700 m. 예전 상한에선 세포 파장(2.75 × 두께)과 옆면이 커져 50 % 날에도 화면을 덮는 혹 · 벽이 됨(.harness/thick_cmp.png).
      const fairCapSc = 200 + 400 * Math.pow(coverFrac, 0.75);
      const fairCapBlend = Math.round(((fairCapSc + (fairCapCu - fairCapSc) * convW) * (1 + 0.35 * sheetW)) / 50) * 50;
      if (g === 'cu' || g === 'sc') {
        thicknessM = thicknessM != null ? Math.min(thicknessM, fairCapBlend, CU_MAX_THICK_M) : fairCapBlend;
      }
      const tileGenusLow: GenusKey = hasDayWind ? (dayFairLowGenus ?? 'sc') : g;
      const spacingKm = aspectSpacingKm(tileGenusLow, thicknessM ?? GENUS[g].height);
      const closeWeight = Math.max(
        0.75 * smoothStep01(obs.low, 58, 96) + 0.25 * smoothStep01(obs.low, 84, 98),
        sheetW * smoothStep01(obs.low, 60, 86),
        rainWeight * smoothStep01(obs.low, 70, 90),
      );
      const lowCover = Math.max(
        (obs.low / 100) * (1 - closeWeight) + 1.0 * closeWeight,
        closedBandCoverOf(obs.low, obs.mid ?? 0, obs.precipitation ?? 0, rhAtGround, dewSpread, obs.total ?? 0),
      );

      // cu ↔ sc ↔ st/ns 단면·조명·흐름 결·과포화 바닥 연속 보간
      const lerp3 = (vCu: number, vSc: number, vSt: number) => {
        const cuSc = vSc + (vCu - vSc) * convW;
        return cuSc + (vSt - cuSc) * sheetW;
      };
      const lowSatClose = smoothStep01(lowCover, 0.55, 0.96);
      const lowFlowMode = q05(lerp3(2.0, 2.0 - 0.55 * lowSatClose, 1.0));
      const lowFlowFloor = q05(clamp(lowSatClose * (0.18 + 0.26 * sheetW) + pStateLow.satFloor * lowSatClose, 0, 0.45));
      const lowBase = q05(lerp3(GENUS.cu.base, GENUS.sc.base, 0.08));
      const lowTop = q05(lerp3(GENUS.cu.top, GENUS.sc.top, 1.8));
      const lowFlowTop = q05(lerp3(GENUS_FLOW.cu?.flowTop ?? 1.8, GENUS_FLOW.sc?.flowTop ?? 1.6, 2.2));
      const baseLowEdge = lerp3(GENUS.cu.edge, GENUS.sc.edge, 1.8);
      const lowEdge = q05(baseLowEdge * pStateLow.edgeScale);
      const lowAO = q05(lerp3(GENUS.cu.ao, GENUS.sc.ao, 3.2) * pStateLow.aoScale);
      // 1D 평면 확산광(thru)은 하늘이 실제로 닫히는 층운·난층운 전환 구간(sheetW·closeWeight)에서만 켬 — 조각구름(cu·sc)에 켜지면 밑면 3D 그늘이 지워짐
      const lowThru = q05(clamp(sheetW * (0.65 + 0.35 * pStateLow.thruBoost) * closeWeight, 0, 1));
      const lowDensPow = q05(lerp3(GENUS_FLOW.cu?.densPow ?? 0.8, GENUS_FLOW.sc?.densPow ?? 0.65, 0.55));
      const baseLowCarve = lerp3(GENUS_FLOW.cu?.flowCarve ?? 0.68, GENUS_FLOW.sc?.flowCarve ?? 0.55, 0.18);
      const lowCarve = q05(baseLowCarve * pStateLow.carveScale * (1 - 0.65 * sheetW));
      const baseLowWisp = lerp3(GENUS_FLOW.cu?.flowWisp ?? 0.5, GENUS_FLOW.sc?.flowWisp ?? 0.42, 0.32);
      const lowWisp = q05(clamp(baseLowWisp + pStateLow.wispBoost, 0, 1));
      const baseLowTilt = lerp3(GENUS_FLOW.cu?.flowTilt ?? 0.35, GENUS_FLOW.sc?.flowTilt ?? 0.2, 0.25);
      const lowTilt = q05(baseLowTilt + pStateLow.tiltBoost);

      layers.push({
        genus: g,
        cover: lowCover,
        baseKm,
        thicknessM,
        band: 'low',
        opts: {
          ...flowOpts('low'),
          tileGenus: tileGenusLow,
          flowMode: lowFlowMode,
          flowFloor: lowFlowFloor,
          base: lowBase,
          top: lowTop,
          flowTop: lowFlowTop,
          edge: lowEdge,
          flowEdge: lowEdge,
          ao: lowAO,
          thru: lowThru,
          densPow: lowDensPow,
          flowCarve: lowCarve,
          flowWisp: lowWisp,
          flowTilt: lowTilt,
          powderWeight: pStateLow.powderScale,
          haloWeight: 0,
          // 2026-12-03 세포(대류 세포 무늬)는 시트성만큼 연속으로 약해짐 — 비 · 이슬비 구름(층운성)은 세포로 끊기지 않습니다.
          //   예전엔 운량(0.7→0.95)으로만 줄여, 운량 70 % 비 오는 날 3 km 세포가 1 km 높이 벽 · 매달린 혹으로 보였습니다(12-03 10:20 수원).
          cellScale: q05(1 - sheetW),
          ...(spacingKm != null ? { spacingKm } : {}),
        },
        physBaseKm: g === 'cu' ? lclKm ?? undefined : undefined,
      });
    }
  } else layers.push(farOnlyLayer('low') ?? { genus: null, cover: 0, baseKm: FALLBACK_ALT_KM.low, band: 'low' });
  return { anvil };
}

/** 중 · 상층 단면 덱 두께. */
function deckThickStage(c: C8) {
  const { forecast } = c;
  // §165 중·상층 밑면·두께 — 단면 덱(반값 폭, `bandDeck`)이 있으면 저층과 같은 규칙(밑면 = 덱 밑면, 두께 = 덱 두께 300~3,000 m).
  // 없으면 예전대로: 밑면 = 운량 가중 평균 높이 − 0.3/0.2 km, 두께 = 종류 상수(GENUS.height).
  // 두께는 덱이 **두 면 이상**에 걸칠 때만 자료로 본다 — 한 면짜리 덱의 두께는 면 간격(700 → 600 hPa 1.2 km)의 산물이라, 얇은 고적운(상수 400 m)이
  // 1 km 덩어리로 두꺼워진다(검토 지적). 그때는 밑면만 덱에서 가져오고 두께는 종류 상수.
  const midDeckThick = forecast.midBaseKm != null && forecast.midTopKm != null && forecast.midDeckLevels >= 2 ? (forecast.midTopKm - forecast.midBaseKm) * 1000 : NaN;
  const midThicknessM = Number.isFinite(midDeckThick) ? clamp(midDeckThick, 300, 3000) : undefined;
  const highDeckThick = forecast.highBaseKm != null && forecast.highTopKm != null && forecast.highDeckLevels >= 2 ? (forecast.highTopKm - forecast.highBaseKm) * 1000 : NaN;
  const highThicknessM = Number.isFinite(highDeckThick) ? clamp(highDeckThick, 300, 3000) : undefined;
  return { midDeckThick, midThicknessM, highDeckThick, highThicknessM };
}

/** 중층 레이어(ac ↔ as 연속 보간). */
function midLayerStage(c: C9) {
  const { a, obs, forecast, renderForecast, pStateMid, flowOpts, layers, farOnlyLayer, tauDni, promoteHigh, promoteMid, dewSpread, smoothStep01, q05, midThicknessM } = c;
  if (obs.mid > 0) {
    const centerKm = obs.layerAltMidKm ?? FALLBACK_ALT_KM.mid;
    const midGenus = (promoteMid ? 'as' : renderGenusFor(forecast.mid ?? renderForecast.mid ?? 'ac')) ?? 'ac';
    const baseKm = Math.max(a.heightM / 1000 + 0.5, 2.2, forecast.midBaseKm ?? (centerKm - 0.3));
    // ── 확장 2: 중층 고적운(ac) ↔ 고층운(as) 전환 경계의 연속 형태·광학 블렌딩 ──
    const highClearW = promoteHigh ? 1 - smoothStep01(obs.high, 80, 98) : 1;
    const tauMidW = tauDni != null ? smoothStep01(tauDni, 1.2, DNI_SHEET_TAU + 0.4) * highClearW : 0;
    const coverMidW = smoothStep01(obs.mid, 45, 92);
    const totalMidW = smoothStep01(obs.total ?? obs.mid, 65, 98);
    const iceMidW = clamp(pStateMid.snowFlakeFrac * 0.85 + pStateMid.iceCrystalFrac * 0.45, 0, 1);
    const midSheetW = clamp(
      midGenus === 'as'
        ? Math.max(0.65, 0.55 * coverMidW + 0.45 * Math.max(tauMidW, iceMidW))
        : coverMidW * (0.35 + 0.40 * totalMidW + 0.25 * Math.max(tauMidW, iceMidW)),
      0,
      1,
    );
    const lerpMid = (vAc: number, vAs: number) => vAc + (vAs - vAc) * midSheetW;
    const midTop = q05(lerpMid(GENUS.ac.top, GENUS.as.top));
    const midFlowTop = q05(lerpMid(GENUS_FLOW.ac?.flowTop ?? 1.5, 2.8));
    const baseMidEdge = lerpMid(GENUS.ac.edge, GENUS.as.edge);
    const midEdge = q05(baseMidEdge * pStateMid.edgeScale);
    const midAO = q05(lerpMid(GENUS.ac.ao, GENUS.as.ao) * pStateMid.aoScale);
    const midCloseW = Math.max(midSheetW * smoothStep01(obs.mid, 58, 92), smoothStep01(obs.mid, 72, 96) * (0.5 + 0.5 * totalMidW));
    const midThru = q05(clamp((midGenus === 'as' ? lerpMid(0.35, 1) : midCloseW * 0.75) + pStateMid.thruBoost * 0.35 * midCloseW, 0, 1));
    const midDensPow = q05(lerpMid(GENUS_FLOW.ac?.densPow ?? 0.72, 0.55));
    const midCarve = q05(lerpMid(GENUS_FLOW.ac?.flowCarve ?? 1.15, 0.55) * Math.max(0.75, pStateMid.carveScale));
    const midWisp = q05(clamp(lerpMid(GENUS_FLOW.ac?.flowWisp ?? 0.68, 0.52) + pStateMid.wispBoost, 0, 1));
    const midTilt = q05(lerpMid(GENUS_FLOW.ac?.flowTilt ?? 0.2, 0.25) + pStateMid.tiltBoost);
    const midCover = Math.max(
      (obs.mid / 100) * (1 - midCloseW) + Math.max(obs.mid / 100, 0.99) * midCloseW,
      closedBandCoverOf(obs.mid, Math.max(obs.low ?? 0, obs.high ?? 0), obs.precipitation ?? 0, obs.humidity ?? 70, dewSpread, obs.total ?? 0),
    );
    const midSatClose = smoothStep01(midCover, 0.55, 0.96);
    const midFlowFloor = q05(clamp(midSatClose * (0.16 + 0.22 * midSheetW) + pStateMid.satFloor * midSatClose, 0, 0.40));
    // 단일 기압면일 때도 중층 운량·고층운 전이 비중(midSheetW)에 비례해 물리 두께를 연속 보간하되,
    // 700-600 hPa 성긴 기압면 간격(~1.4km)이 세포형 고적운(ac, 폭 350m)을 1407m 수직 굴뚝으로 늘리지 않도록 midSheetW 비례 상한(480~1600m)을 적용합니다.
    const midCapM = Math.round((480 + 1120 * midSheetW) / 25) * 25;
    const effMidThickM = midThicknessM != null
      ? Math.min(midThicknessM, midCapM)
      : Math.min(midCapM, Math.round((380 + 220 * smoothStep01(obs.mid, 35, 85) + 320 * midSheetW) / 25) * 25);
    const midSpacingKm = aspectSpacingKm('ac', effMidThickM);

    layers.push({
      genus: midGenus,
      cover: midCover,
      baseKm,
      thicknessM: effMidThickM,
      band: 'mid',
      opts: {
        ...flowOpts('mid'),
        tileGenus: 'ac',
        flowFloor: midFlowFloor,
        top: midTop,
        flowTop: midFlowTop,
        edge: midEdge,
        flowEdge: midEdge,
        ao: midAO,
        thru: midThru,
        densPow: midDensPow,
        flowCarve: midCarve,
        flowWisp: midWisp,
        flowTilt: midTilt,
        powderWeight: pStateMid.powderScale,
        haloWeight: Math.round(pStateMid.iceCrystalFrac * 0.35 * pStateMid.haloScale * 20) / 20,
        ...(midSpacingKm != null ? { spacingKm: midSpacingKm } : {}),
      },
    });
  } else layers.push(farOnlyLayer('mid') ?? { genus: null, cover: 0, baseKm: FALLBACK_ALT_KM.mid, band: 'mid' });

}

/** 상층 레이어(권운 · 권층운 · 베일). */
function highLayerStage(c: C10) {
  const { obs, forecast, renderForecast, dayHighMeanPct, Wpat, thermo, pStateHigh, flowOpts, layers, farOnlyLayer, tauDni, smoothStep01, highThicknessM } = c;
  if (obs.high > 0) {
    const centerKm = obs.layerAltHighKm ?? FALLBACK_ALT_KM.high;
    const baseKm = Math.max(7.2, forecast.highBaseKm ?? (centerKm - 0.2));
    const highGenus = (renderGenusFor(forecast.high ?? renderForecast.high ?? 'ci')) ?? 'ci';
    const baseOpts = flowOpts('high');
    const liveCiKnobs = highGenus === 'ci'
      ? cirrusVeilKnobs({
          highPct: obs.high,
          midPct: obs.mid ?? 0,
          lowPct: obs.low ?? 0,
          shearU: baseOpts.shearU,
          shearV: baseOpts.shearV,
          windSpeedMps: Math.hypot(Wpat.high[0], Wpat.high[1]) / 3.6,
          rhLevels: thermo.rhLevels,
          tauDni,
          thicknessM: highThicknessM,
        })
      : {};
    // 2D 타일 생성에 쓰이는 flowVeil·flowDPow 는 하루 평균 상층 운량으로 고정해 정시마다 타일이 재합성되지 않게 하고,
    // 셰이더 유니폼(densityScale·flowTop·flowEdge·densPow 등)은 실시간 보간 값을 그대로 반영합니다.
    const tileCiKnobs = highGenus === 'ci' && dayHighMeanPct != null
      ? cirrusVeilKnobs({
          highPct: dayHighMeanPct,
          midPct: 25,
          lowPct: 25,
          shearU: baseOpts.shearU,
          shearV: baseOpts.shearV,
          thicknessM: 1000,
        })
      : null;
    const tileVeil = tileCiKnobs
      ? Math.min(tileCiKnobs.flowVeil, (liveCiKnobs as { flowVeil?: number }).flowVeil ?? tileCiKnobs.flowVeil)
      : undefined;
    const ciKnobs = tileCiKnobs
      ? { ...liveCiKnobs, flowVeil: tileVeil, flowDPow: tileCiKnobs.flowDPow }
      : liveCiKnobs;
    const veilPromoteW = tauDni != null && forecast.high === 'ci'
      ? smoothStep01(tauDni, DNI_VEIL_TAU * 0.7, DNI_VEIL_TAU * 1.3) * smoothStep01(obs.high, 65, 90)
      : 0;
    const baseHighCover = effectiveHighCoverOf(obs, Math.hypot(Wpat.high[0], Wpat.high[1]));
    const highCover = baseHighCover + (Math.max(obs.high / 100, 0.99) - baseHighCover) * veilPromoteW;
    const baseHighHalo = GENUS_MICRO[highGenus].halo + (GENUS_MICRO.cs.halo - GENUS_MICRO[highGenus].halo) * veilPromoteW;
    const highHalo = Math.round(baseHighHalo * pStateHigh.haloScale * 20) / 20;
    layers.push({
      genus: highGenus,
      cover: highCover,
      baseKm,
      thicknessM: highThicknessM,
      band: 'high',
      opts: {
        ...baseOpts,
        ...ciKnobs,
        tileGenus: 'ci',
        haloWeight: highHalo,
        powderWeight: 0,
      },
    });
  } else layers.push(farOnlyLayer('high') ?? { genus: null, cover: 0, baseKm: FALLBACK_ALT_KM.high, band: 'high' });

}

/** 흐린 날 높이별 채우기(파동 장 한 층) · 편운. */
function fillStage(c: C11) {
  const { a, obs, hasDayWind, Wpat, flowSeed, thermo, pStateLow, flowOpts, layers, inMountainCloud, smoothStep01, q05, anvil } = c;
  // 흐린 날 높이별 채우기(docs/WAVE_FIELD_DESIGN.md §9): 저·중층 두 종류 층 대신 파동 장 한 층. 적란운 날은 쓰지 않음.
  const fillProf = a.fill !== false && !anvil ? fillProfileOf(obs) : null;
  let fillOn = false;
  let fillRough = 0;
  let deckTau: { tau: number; T: number; source: 'sat' | 'fc' } | null = null;
  if (fillProf) {
    const rr = rainRoughness(obs, Wpat.low);
    const rEff = hasDayWind ? Math.round(rr.r * 4) / 4 : rr.r;
    const q2 = (v: number) => Math.round(v * 100) / 100;
    const baseProf = hasDayWind
      ? fillProf.map(q => ({
          zM: Math.round(q.zM / 200) * 200,
          cover: q.cover <= 0.01 ? 0 : Math.min(1, Math.round(q.cover * 10) / 10),
        }))
      : fillProf;
    // 거친 비구름(2026-11-12): 밑면이 평평한 판으로 끝나 아래에서 거칠기가 안 보였음 → 밑면 아래로 운량이 줄어드는 자락(깊이 500·r m)을 붙여
    // 덱 밑에 늘어진 덩어리·틈이 생기게 함. 자락 안의 원래 높이 칸은 자락 값으로 바꿈.
    // 자락은 덱 본체(운량 0.5 이상) 밑면에서 — 그 아래 얇은 칸(예: 0.09)은 자락으로 바뀜.
    const z0 = baseProf.find(q => q.cover >= 0.5)?.zM;
    const c0 = baseProf.find(q => q.cover >= 0.5)?.cover ?? 1;
    const snowCurtainW = clamp(pStateLow.snowFlakeFrac * 1.15 + pStateLow.iceCrystalFrac * 0.5, 0, 1);
    // 입자 물리 기반 하단 낙하·승화 커튼 깊이: 거친 비구름 자락(500·rEff)과 눈송이·빙정 낙하 커튼(fallScaleM)의 연속 결합
    const curtainTargetM = Math.max(500 * rEff, pStateLow.fallScaleM);
    let prof = baseProf;
    if (z0 != null && curtainTargetM > 75 && z0 - a.heightM > 420) {
      const minClearM = snowCurtainW > 0.25 ? 260 : 400;
      const d = Math.round(Math.max(0, Math.min(curtainTargetM, z0 - a.heightM - minClearM)));
      if (d >= 60) {
        // 눈송이·빙정 비율이 높을수록 밑면 아래 커튼이 더 완만하고 뿌옇게(높은 운량 비율로) 이어집니다.
        const botCover = q2(c0 * (0.45 + 0.22 * snowCurtainW));
        const midCover = q2(c0 * (0.78 + 0.12 * snowCurtainW));
        prof = [
          ...baseProf.filter(q => q.zM >= z0 || q.zM < z0 - d - 100),
          { zM: z0 - d, cover: botCover },
          { zM: z0 - Math.round(d / 2), cover: midCover },
        ].sort((a, b) => a.zM - b.zM);
      }
    }
    // 지면 가까운 가장 낮은 기압면의 포화도(91%→98%)·운량(55%→85%)·고도(450m→250m)에 따라 지면 안개 밑면을 연속 블렌딩합니다.
    const rhLow = (thermo.rhLevels ?? []).filter(q => q.zM > a.heightM + 20).sort((p, q) => p.zM - q.zM)[0];
    const onRaw = prof.filter(q => q.cover > 0.02);
    if (onRaw.length && onRaw[0].zM > 0 && rhLow) {
      const fogBaseW = smoothStep01(450 - onRaw[0].zM, 0, 200) * smoothStep01(onRaw[0].cover, 0.55, 0.85) * smoothStep01(rhLow.rhPct, 91, 98);
      if (fogBaseW > 0.01) prof = [{ zM: 0, cover: onRaw[0].cover * fogBaseW }, ...prof];
    }
    const on = prof.filter(q => q.cover > 0.02);
    if (on.length) {
      const zLo = on[0].zM, zHi = on[on.length - 1].zM;
      const [lu, lv] = Wpat.low, [mu, mv] = Wpat.mid;
      const dz = hasDayWind ? 2500 : Math.max(500, ((obs.layerAltMidKm ?? FALLBACK_ALT_KM.mid) - (obs.layerAltLowKm ?? FALLBACK_ALT_KM.low)) * 1000);
      const shear = Math.hypot(mu - lu, mv - lv) / 3.6 / dz;
      const shearDeg = Math.round(((Math.atan2(mu - lu, mv - lv) * 180) / Math.PI + 360) % 360 / 10) * 10;
      fillRough = rr.r;
      deckTau = deckTauFromGhi(obs, a.date, a.lat, a.lon);
      // 거칠기 r 과 입자 물리 상태(pStateLow)의 연속 결합:
      // 눈송이·빙정 비중이 클수록 가장자리 선명도(edge)와 대류성 요철(chi, baseBump)은 낮아지고 3차원 공간 흐림(smoothM)은 넓어집니다.
      const waveEdge = q2(Math.max(0.65, (1.5 + 1.5 * rEff) * pStateLow.edgeScale));
      const waveSmoothM = Math.round(clamp((450 - 300 * rEff) + 380 * snowCurtainW, 120, 850) / 25) * 25;
      const waveChi = q05((0.1 + 0.5 * rEff) * (1 - 0.55 * snowCurtainW));
      const waveBaseBump = q2(rEff * (1 - 0.65 * snowCurtainW));
      const wave = {
        ziM: 3200, baseM: zLo, thickM: Math.max(300, zHi - zLo), cover: Math.max(...on.map(q => q.cover)), chi: waveChi,
        shear: Math.round(shear * 1e3) / 1e3, shearDeg, edge: waveEdge, spec: 1.6, vstretch: 1.5, mix3d: q05(0.55 + 0.35 * rEff),
        fillM: 1500, smoothM: waveSmoothM, smoothZ: (rEff > 0.5 && snowCurtainW < 0.35) ? 1 : 2, profile: prof, baseBump: waveBaseBump, tauTarget: deckTau?.tau,
        seed: flowSeed % 997, nxy: 96, nz: 24,
      };
      const minFillM = inMountainCloud ? Math.max(0, a.heightM - 50) : a.heightM + 350;
      const zMin = Math.max(minFillM, zLo - 300), zMax = zHi + 400;
      layers[0] = { genus: 'ns', cover: wave.cover, baseKm: zMin / 1000, thicknessM: zMax - zMin, band: 'low', opts: { ...flowOpts('low'), wave, densityScale: FILL_DENSITY_SCALE, powderWeight: pStateLow.powderScale } as VolumetricLayerInput['opts'] };
      layers[1] = { genus: null, cover: 0, baseKm: FALLBACK_ALT_KM.mid, band: 'mid' };
      // 편운(밑면 아래 조각구름): 강수·강풍·건조도의 연속 곱으로 운량을 부드럽게 올려 경계 점프를 없앱니다.
      const fractusW = FRACTUS_ON
        ? clamp((obs.precipitation ?? 0) / 0.15, 0, 1) * clamp((rr.wind - 0.2) / 0.25, 0, 1) * clamp((rr.dry - 0.1) / 0.2, 0, 1)
        : 0;
      if (fractusW > 0.01) {
        const fBase = Math.max(a.heightM / 1000 + 0.15, zLo / 1000 - 0.45);
        // 옅고 찢어진 조각: 밀도 sc 의 약 1/4, 표면 깎기·잔무늬 최대, 가장자리 무르게(edge 1.2), 얇게(250 m).
        layers[1] = { genus: 'sc', cover: q2((0.15 + 0.2 * rr.wind) * fractusW), baseKm: fBase, thicknessM: 250, band: 'low', opts: { ...flowOpts('low'), ...FRACTUS_OPTS, powderWeight: pStateLow.powderScale } };
      }
      fillOn = true;
    }
  }
  return { fillProf, fillOn, fillRough, deckTau };
}

/** 습한 막 층 · 모루 합치기. */
function mistStage(c: C12) {
  const { a, sunAltDeg, obs, dayFairLowGenus, hasDayWind, thermo, flowOpts, layers, dniPick, anvil, fillOn } = c;
  // 습한 막(2026-11-13 수원 11:52): 역전층 아래 갇힌 습한 연무·걷히는 안개. 예보 운량은 포화가 아니라 0 % 지만 해가 젖빛 유리 너머처럼 보이고
  // 하늘이 어느 쪽이나 고른 회색 — 연무 셰이더(한 번 산란)로는 해 둘레만 넓게 희어져 못 그림. 구름 패스(다중산란)의 얇은 층운으로 그림.
  const mist = !fillOn && !anvil ? mistLayerOf(thermo, a.heightM, obs, sunAltDeg, dniPick.dni, dniPick.source ?? undefined) : null;
  if (mist) {
    const tileGenusLow: GenusKey = hasDayWind ? (dayFairLowGenus ?? 'sc') : 'st';
    layers[0] = {
      genus: 'st',
      cover: 1,
      baseKm: mist.baseKm,
      thicknessM: mist.thicknessM,
      band: 'low',
      opts: { ...flowOpts('low'), tileGenus: tileGenusLow, densityScale: mist.densityScale, powderWeight: 0.35, thru: 1 },
    };
  }
  if (anvil) layers.push(anvil);
  return { mist };
}

/** 위층 덮개 직달광 감쇠 · 덱 빔 상한 · 드리프트 · 수명 보정(layers 를 그 자리에서 고침). */
function adjustStage(c: C13) {
  const { a, sunAltDeg, macro, driftKm, layers, deckTau } = c;
  // 위층 덮개 구름이 아래층으로 내려오는 직달 햇빛을 가릴 때(거시 15~360km 외 국지 다층 겹침) 두-흐름 확산광에 반영합니다.
  for (let i = 0; i < layers.length; i++) {
    const L = layers[i];
    if (!L || !L.genus) continue;
    let upperT = 1;
    for (let j = 0; j < layers.length; j++) {
      if (i === j) continue;
      const U = layers[j];
      if (!U || !U.genus || !(U.cover > 0.05) || U.baseKm <= L.baseKm + 0.3) continue;
      if ((U.opts as { wave?: unknown } | undefined)?.wave) continue;
      const dsU = U.opts?.densityScale ?? GENUS[U.genus].densityScale;
      const thickU = U.thicknessM ?? GENUS[U.genus].height;
      const physCompU = U.genus === 'ac' ? (1 / 0.38) : (U.genus === 'cu' || U.genus === 'sc') ? (1 / 0.55) : 1;
      const gU = (U.opts as { effectiveG?: number } | undefined)?.effectiveG
        ?? (U.genus === 'ci' || U.genus === 'cs' || U.genus === 'cbanvil' ? DIFFUSE_G_ICE : DIFFUSE_G);
      const tLayer = diffuseTransmittance(0.057 * dsU * thickU * physCompU, gU);
      upperT *= 1 - U.cover + U.cover * tLayer;
    }
    if (upperT < 0.995) {
      const nextBt = Math.round((L.opts?.beamTransmittance ?? 1) * upperT * 1000) / 1000;
      L.opts = { ...L.opts, beamTransmittance: nextBt, beamTop: nextBt };
    }
  }
  // 2026-12-03 일사로 잰 덱(τ) 또는 저고도(<10°) 채우기 비구름 덱의 물리 광학두께와 해 직달 통과율은 모순이면 안 됨.
  // 해가 10° 아래로 내려가 deckTau(GHI)가 null 이 되더라도, 채우기 덱(ns) 자체의 연속 투과율로 빔 상한을 이어받아 해질녘 붉어짐·빔 62% 튐을 방지합니다.
  {
    const sinAlt = Math.max(0.06, Math.sin((Math.max(0, sunAltDeg) * Math.PI) / 180));
    for (const L of layers) {
      const wv = (L?.opts as { wave?: { thickM?: number; cover?: number } } | undefined)?.wave;
      if (!L || !L.genus || !wv) continue;
      const bt = L.opts?.beamTransmittance ?? 1;
      const tauEst = deckTau?.tau ?? (FILL_DENSITY_SCALE * (wv.thickM ?? L.thicknessM ?? 2000) * 0.45);
      const cov = clamp(wv.cover ?? L.cover, 0, 1);
      const tDeckCap = deckTau ? deckTau.T : ((1 - cov) + cov * Math.exp(-Math.min(20, tauEst / sinAlt)));
      const cap = Math.min(1, Math.max(0, tDeckCap));
      // 덱 꼭대기 빔(beamTop)은 남겨 둠: 덱 확산장의 광원은 꼭대기에 닿는 빛이고, 덱 투과(≈T)는 확산장 식이 셈.
      if (bt > cap) {
        const nextBt = Math.round(cap * 1000) / 1000;
        L.opts = { ...L.opts, beamTop: bt, beamTransmittance: nextBt };
        macro.beamTransmittance.low = Math.min(macro.beamTransmittance.low, nextBt);
        macro.beamTransmittance.mid = Math.min(macro.beamTransmittance.mid, nextBt);
      }
    }
  }
  for (const L of layers) if (L && L.genus) L.driftKm = driftKm(L.band ?? (L.baseKm >= 7 ? 'high' : L.baseKm >= 2 ? 'mid' : 'low'));
  // 구름 수명(제자리에서 무늬가 새로 바뀌는 간격): 물리식 `lifeSec`(15~80 분)는 증발 · 혼합만 보고 종류를 모름 — 층 구름이 적운처럼 15~25 분마다 통째로 바뀌었음(기기, 2026-11-27).
  const lifeUser = Math.max(0.25, Math.min(8, Number.isFinite(a.cloudLife as number) ? (a.cloudLife as number) : 1));
  for (const L of layers) {
    const fls = (L?.opts as { flowLifeSec?: number } | undefined)?.flowLifeSec;
    if (L && L.genus && fls != null) L.opts = { ...L.opts, flowLifeSec: Math.round(fls * (GENUS_LIFE_SCALE[L.genus] ?? 1) * lifeUser / 300) * 300 };
  }
  return { lifeUser };
}

/** 요약 글 · 습한 막 연무 감쇠 · 거시 고리 매듭. */
function summaryStage(c: C14) {
  const { a, sunAltDeg, metarOv, visFix, obs, interpolatedList, macro, forecast, renderForecast, ptsAll, dniPick, tauDni, promoteHigh, promoteMid, fillOn, fillRough, deckTau, mist } = c;
  // 요약 텍스트의 층 표시도 실제 렌더링되는 층 종류와 일치시킵니다(예: 중층 19%가 minCover=20% 문턱 때문에 요약에선 '중 —'로 숨겨지고 실제로는 ac 19%가 그려지던 불일치 해소).
  const shownLowGenus = obs.low >= 1 ? (forecast.low ?? renderForecast.low) : null;
  const shownMidGenus = obs.mid >= 1 ? (promoteMid ? 'as' : (forecast.mid ?? renderForecast.mid)) : null;
  const shownHighGenus = obs.high >= 1 ? (promoteHigh ? 'cs' : (forecast.high ?? renderForecast.high)) : null;
  const name = (g: ForecastGenus | null, cover: number) => (g && Math.round(cover) > 0 ? `${g} ${Math.round(cover)}%` : '—');
  const beamPct = Math.round((macro.beamTransmittance.low * 0.5 + macro.beamTransmittance.mid * 0.5) * 100);
  const summary = `${fillOn ? `채우기 r${fillRough.toFixed(1)}${deckTau ? ` τ${Math.round(deckTau.tau)}(${deckTau.source === 'sat' ? '위성' : '예보'} 일사 ${Math.round(deckTau.T * 100)}%)` : ''} · ` : ''}저 ${name(shownLowGenus, obs.low)} · 중 ${name(shownMidGenus, obs.mid)} · 상 ${name(shownHighGenus, obs.high)} · 해 ${sunAltDeg.toFixed(1)}° · 빔 ${beamPct}%${tauDni != null ? ` · τ ${tauDni.toFixed(1)}${dniPick.source === 'sat' ? '(위성)' : ''}` : ''}${mist ? ` · 습한 막 τ${mist.tau.toFixed(2)} ~${Math.round(mist.topAglM)}m` : ''}${metarOv && metarOv.note ? ` · ${metarOv.note}` : ''}${visFix ? ` · 시정 ${(visFix.visM / 1000).toFixed(1)} km(공항 ${visFix.used}곳${visFix.weight < 0.99 ? ` ${Math.round(visFix.weight * 100)}%` : ''})` : ''}${(() => { const o = a.pathData?.[0]?.origin; return o && o !== 'forecast' ? ` · 출처 ${o}` : ''; })()}`;
  // 습한 막이 있으면 그 막이 곧 습한 에어로졸층(직달일사 감소 전체로 두께를 정함) — 연무를 따로 더하면 두 번 셈. 막 가중치(mist.weight)만큼 연속 감쇠해 전환 점프를 막습니다.
  const rawHaze = hazeFromObs(obs);
  const mistFade = mist ? Math.max(0, 1 - (mist.weight ?? 1)) : 1;
  const haze = rawHaze && mistFade * rawHaze.aod >= 0.01 ? { ...rawHaze, aod: rawHaze.aod * mistFade } : undefined;
  // §156 거시 운량 격자 입력 — 30분 간격 에르미트 곡선 매듭([K0, K1])을 전후로 잡아 GPU에서 연속 블렌딩합니다.
  const MACRO_KNOT_MS = 1800000;
  const k0Ms = Math.floor(a.date.getTime() / MACRO_KNOT_MS) * MACRO_KNOT_MS;
  const k1Ms = k0Ms + MACRO_KNOT_MS;
  const macroRing = ptsAll.length >= 20
    ? (getCachedMacroKnot(ptsAll, k0Ms) ?? toMacroRing(interpolatedList))
    : toMacroRing(interpolatedList);
  const macroRingNext = ptsAll.length >= 20
    ? getCachedMacroKnot(ptsAll, k1Ms)
    : undefined;
  const genus = { low: shownLowGenus, mid: shownMidGenus, high: shownHighGenus };
  return { shownLowGenus, shownMidGenus, shownHighGenus, name, beamPct, summary, rawHaze, mistFade, haze, MACRO_KNOT_MS, k0Ms, k1Ms, macroRing, macroRingNext, genus };
}

/** 공항 관측으로 거시 고리 보정 · 관측점 운량 정박. */
function macroRingStage(c: C15) {
  const { a, obs, mist, k0Ms, k1Ms, macroRing, macroRingNext } = c;
  // 공항 관측으로 거시 고리 보정(30 분 매듭마다 그 시각 기준 — 시간 무게가 매듭 사이에서 이어짐). 캐시된 고리는 바꾸지 않고 복사본을 씁니다.
  // 관측점(dist=0) 운량(METAR 공항 융합 obs.low / obs.mid)도 거시 고리의 안쪽 반경(0~30km)에 정박시켜, 관측점이 저 0% · 중 19% 일 때
  // 주변 20~40km 공항 하나(예: 성남 BKN 75%)나 외곽 예보 잔차가 머리 위~근거리 시야(3~15km)까지 구름을 밀어 넣지 않도록 합니다.
  const ringFix = macroRing && a.metars?.length ? assimilateMacroRing(macroRing, a.metars, k0Ms, a.lat, a.lon, obs, a.heightM) : null;
  const ringNextFix = macroRingNext && a.metars?.length ? assimilateMacroRing(macroRingNext, a.metars, k1Ms, a.lat, a.lon, obs, a.heightM) : null;
  const anchorObserverMacro = (ring: typeof macroRing) => {
    if (!ring) return ring;
    const obsLowFrac = clamp((obs.low ?? 0) / 100, 0, 1);
    const obsMidFrac = clamp((obs.mid ?? 0) / 100, 0, 1);
    const blendBand = (pts: { distance: number; azimuthOffset: number; cover: number }[] | undefined, obsFrac: number) => {
      if (!pts) return pts;
      return pts.map(q => {
        const d = Math.max(0, q.distance ?? 0);
        if (d <= 0.5) return { ...q, cover: obsFrac };
        const wObs = Math.exp(-0.5 * (d / 18) ** 2);
        return wObs > 1e-3 ? { ...q, cover: q.cover * (1 - wObs) + obsFrac * wObs } : q;
      });
    };
    let nextLow = blendBand(ring.low, obsLowFrac);
    if (mist && nextLow) {
      const mw = Math.min(1, Math.max(0, mist.weight));
      nextLow = nextLow.map(q => ({ ...q, cover: Math.max(q.cover, mw * Math.exp(-Math.max(0, q.distance - 40) / 220)) }));
    }
    return {
      ...ring,
      ...(nextLow ? { low: nextLow } : {}),
      ...(ring.mid ? { mid: blendBand(ring.mid, obsMidFrac) } : {}),
    };
  };
  const macroRingUse = anchorObserverMacro(ringFix && ringFix.used > 0 ? ringFix.ring : macroRing);
  const macroRingNextUse = anchorObserverMacro(ringNextFix && ringNextFix.used > 0 ? ringNextFix.ring : macroRingNext);
  return { ringFix, ringNextFix, anchorObserverMacro, macroRingUse, macroRingNextUse };
}

function buildLiveSceneImpl(a: LiveSceneArgs): LiveScene {
  const o0 = observeScene(a);
  if (!o0.obs) return { input: o0.base, forecast: null, obs: null, summary: '예보 없음', tauDni: null, genus: null };
  const c1: C1 = { a, ...o0, obs: o0.obs };
  const c2: C2 = { ...c1, ...weatherStage(c1) };
  const c3: C3 = { ...c2, ...windStage(c2) };
  const c4: C4 = { ...c3, ...particleStage(c3) };
  const c5: C5 = { ...c4, ...flowOptsStage(c4) };
  const c6: C6 = { ...c5, ...layerSeedStage(c5) };
  const c7: C7 = { ...c6, ...dniStage(c6) };
  const c8: C8 = { ...c7, ...lowLayerStage(c7) };
  const c9: C9 = { ...c8, ...deckThickStage(c8) };
  midLayerStage(c9);
  const c10: C10 = c9;
  highLayerStage(c10);
  const c11: C11 = c10;
  const c12: C12 = { ...c11, ...fillStage(c11) };
  const c13: C13 = { ...c12, ...mistStage(c12) };
  const c14: C14 = { ...c13, ...adjustStage(c13) };
  const c15: C15 = { ...c14, ...summaryStage(c14) };
  const c16: C16 = { ...c15, ...macroRingStage(c15) };
  const { base, layers, thermo, haze, macroRingUse, macroRingNextUse, tileCoverEnvelope, k0Ms, k1Ms, forecast, obs, ringFix, summary, tauDni, genus, assimilation } = c16;
  return {
    input: {
      ...base,
      layers,
      thermo,
      ...(haze ? { haze } : {}),
      ...(macroRingUse ? { macro: macroRingUse } : {}),
      ...(macroRingNextUse ? { macroNext: macroRingNextUse, macroSpanMs: [k0Ms, k1Ms] as [number, number] } : {}),
      ...(tileCoverEnvelope ? { tileCoverEnvelope } : {}),
    },
    forecast,
    obs,
    summary: ringFix && ringFix.used > 0 ? `${summary} · 고리 공항 ${ringFix.used}곳` : summary,
    tauDni,
    genus,
    assimilation,
  };
}
