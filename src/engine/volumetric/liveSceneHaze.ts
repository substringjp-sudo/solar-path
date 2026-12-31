/** liveScene.ts 분할 조각 — 계산 그대로, 파일만 나눔. */
import { snowFractionOf } from '../../utils/weather/precipPhase';
import { getForecastWeather, type CloudData, type CloudPathData } from '../../utils/weather/weather';
import { GENUS, type GenusKey } from './cloudGenus';
import { GENUS_FLOW } from './cloudFlow';
import { aerosolOpticsFromObs, hazeLayerRh } from '../../utils/weather/sunVisibility';
import { aodForDniSource, cloudOpticalDepthFromDni, diffuseFractionFromIrradiance, dniSunConfidence } from '../../utils/weather/dniOpticalDepth';
import { pickDni } from '../../utils/weather/satelliteIrradiance';
import { effectiveAodOf } from '../../utils/weather/derivedWeather';
import type { HazeInput } from './hazeTypes';
import { thermoAt, type ParticleCloudState, type ThermoInput } from './cloudPhysics';
import { LAYER_BAND_KM } from '../../utils/weather/cloudProfile';
import { dropSeamCopies } from '../../utils/weather/macroField';
import { clamp } from '../../utils/math';
import { LiveSceneArgs, smooth01 } from './liveSceneBase';
import { drawnCoversOf } from './cloudWeather';
import { OPTICS_RATIOS } from './opticsRatios';
import { PIPELINE_THRESHOLDS } from './pipelineThresholds';

/**
 * §146 예보의 에어로졸 → 연무 입력. 대기 표(legacy)에는 에어로졸이 거의 없으므로 모형의 기준(HAZE_BACKGROUND_AOD, 사진으로 맞춘 노출·색이
 * 이미 전제한 깨끗한 날 값)을 넘는 만큼만 더합니다. AOD(CAMS)가 없으면 PM, 그것도 없으면 시정으로 환산합니다.
 * 초미세먼지 비중(PM2.5/PM10)이 클수록 Ångström 지수가 크고(푸른빛 산란 → 해가 붉고 하늘이 누런 회색) 앞산란이 약하며,
 * 먼지·조대 입자가 많으면 지수가 작고(하얗게 흐림) 해 둘레가 넓게 번집니다.
 */
export const HAZE_BACKGROUND_AOD = OPTICS_RATIOS.haze.backgroundAod;
/** 습한 막 문턱: 역전층 아래 습도, 그 위 마른 공기, 막을 켜는 최소 연직 광학두께, 해 둘레 구름이 이미 해를 가린다고 볼 운량. */
/** 적운 그리기 두께 상한(m) */
export const CU_MAX_THICK_M = 1500;
export const MIST_RH_MOIST = 75;
export const MIST_RH_DRY = 50;
export const MIST_MIN_TAU = 0.15;
export const MIST_TAU_PER_DENSITY_KM = OPTICS_RATIOS.cloud.mistTauPerDensityKm;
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
  const op = aerosolOpticsFromObs(obs, 0, groundM), fogTau = op?.fog?.tau ?? 0; // 땅 안개층이 맡은 몫은 막에서 뺌(직달 감소는 effAod 로, 과잉 AOD 는 아래에서)
  const effAod = op?.aod ?? obs.aod550;
  const tauSlant = cloudOpticalDepthFromDni(dni, sunAltDeg, aodForDniSource(dniSource, effAod));
  const sunriseDniW = dniSource === 'sat' ? 1 : smooth01(sunAltDeg, 7.5, 13.5);
  const dniTau = tauSlant != null ? Math.min(6, tauSlant * Math.sin((sunAltDeg * Math.PI) / 180)) : 0;
  // 해가 낮아지거나 진 뒤(sunAltDeg < 13.5° 또는 밤)에는 DNI 만으로 안개 두께를 잴 수 없으므로,
  // 실제 포화(RH ≥ 90% 또는 이슬점차 ≤ 2.5°C)·안개 코드(45/48)·실측 저시정(< 7.5km)이 동반될 때만
  // 열역학적 역전층 박무(thermoTau)를 열어 맑은 새벽 복사역전이 전천 층운(cover=1)으로 오인되지 않게 합니다.
  const aodExcess = Math.max(0, (effAod ?? HAZE_BACKGROUND_AOD) - fogTau - HAZE_BACKGROUND_AOD);
  const rhLowW = smooth01(rl[0].rhPct, 86, 97);
  const isFogCode = obs.weatherCode === 45 || obs.weatherCode === 48;
  const dewSpread = obs.t2mC != null && obs.td2mC != null && Number.isFinite(obs.t2mC - obs.td2mC)
    ? Math.max(0, obs.t2mC - obs.td2mC)
    : Infinity;
  const effVis = obs.visibilityObs ?? obs.visibility;
  const satVisGate = Math.max(
    isFogCode ? 1 : 0,
    smooth01(rl[0].rhPct, 90, 97),
    Number.isFinite(dewSpread) ? smooth01(2.5 - dewSpread, 0, 1.8) : 0,
    effVis != null && Number.isFinite(effVis) && !obs.visibilityObsCapped ? smooth01(7500 - effVis, 0, 4500) : 0,
  );
  const thermoTau = Math.min(2.4, aodExcess * 1.10 + rhLowW * 0.42) * satVisGate;
  const dniAvailW = tauSlant != null ? sunriseDniW * dniSunConfidence(sunAltDeg) : 0;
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
  const { thinDropMax, tauOffset, tauSlope, tauBase, csTauPerDensityKm } = OPTICS_RATIOS.cloud.cirrusDni;
  const dniKnown = i.tauDni != null && Number.isFinite(i.tauDni);
  const veilCover = clamp((cover - 0.25) / 0.55, 0, 1);
  const dniThin = dniKnown ? clamp(1 - Math.max(0, i.tauDni as number) / 0.35, 0, 1) : 0;
  const thinFactor = 1 - thinDropMax * veilCover * dniThin;
  // 반투명 고층 권운(실제 연직 τ ≈ 0.06~0.22)의 하늘색 비침을 살리기 위해 기본 소광을 현실 권운 수준으로 낮추고,
  // 직달일사 감쇠(tauDni)가 실제로 뚜렷할 때(>0.30)만 두꺼운 권층운 베일(tauDensity)로 부드럽게 올립니다.
  const baseDensity = (0.00052 + 0.00058 * flowVeil + 0.00022 * windFeather * (1 - 0.6 * flowVeil)) * (800 / refThick) * thinFactor;
  const tauEffective = tauDni != null && tauDni > tauOffset ? (tauDni - tauOffset) * tauSlope + tauBase : 0;
  const tauDensity = tauEffective > 0
    ? ((tauEffective * highShare) / csTauPerDensityKm) * (1000 / (i.thicknessM ?? 1000))
    : 0;
  const densityScale = Math.round(Math.min(DNI_VEIL_MAX_DENSITY, Math.max(baseDensity, tauDensity)) * 1e4) / 1e4;

  return {
    flowLaminar: 1,
    flowVeil,
    flowMode: 1,
    flowTop: q1(1.0 + 1.4 * flowVeil),
    flowDPow: q1(1.6 - 0.65 * flowVeil),
    // densPow 1.25~1.45 & flowEdge 0.55~0.75 로 얇은 빙정 가장자리가 칼같이 끊기지 않고 파란 하늘이 비치는 반투명 그라데이션 유지
    densPow: q2(1.45 - 0.20 * flowVeil),
    flowEdge: q2(0.55 + 0.20 * flowVeil),
    flowTilt: q1(0.6 + 0.7 * windFeather - 0.30 * flowVeil),
    flowErode: q2(0.22 + 0.08 * windFeather - 0.08 * flowVeil),
    flowCarve: 0,
    flowGrain: q1(3.6 + 2.4 * windFeather),
    flowWisp: q2(Math.min(0.92, 0.68 + 0.16 * windFeather - 0.14 * flowVeil)),
    thin: q2(0.80 - 0.12 * flowVeil),
    tauVar: q2(0.40 - 0.10 * flowVeil),
    // 상층 빙정 구름은 광학적으로 얇아 어두운 회색 밑면 차폐(ao)를 최소화
    ao: q1(0.15 * flowVeil),
    densityScale,
  };
}
/**
 * 구름 종류별 수명 배율(물리 수명 `lifeSec` 에 곱함). 1 = 지금까지(적운 15~30 분). 층 구름은 시간 단위로 가므로 길게.
 * 근거: 적운 한 개 15~30 분, 층적운 · 고적운 군은 1~3 시간, 층운 · 난층운 · 고층운은 수 시간(WMO 운형 기술 · 관측 통념). 시험값 — 기기에서 보고 맞춤.
 */
export const GENUS_LIFE_SCALE: Partial<Record<GenusKey, number>> = { cu: 1, cg: 1, cb: 1, cbanvil: 1, sc: 2.5, ac: 2.5, ci: 2.5, cs: 4, as: 5, st: 6, ns: 6 };

export function hazeFromObs(
  o: { aod550?: number; pm25?: number; pm10?: number; dust?: number; no2?: number; ozone?: number; pblM?: number; weatherCode?: number; visibility?: number; visibilityObs?: number; visibilityObsWeight?: number; visibilityObsCapped?: boolean; humidity?: number; profileRhPct?: number[]; precipitation?: number; t2mC?: number; td2mC?: number; freezingLevelM?: number; pressureMsl?: number },
  observerAglM = 0,
  groundM = 0,
): HazeInput | undefined {
  const isRimeFog = o.weatherCode === 48;
  const isFog = o.weatherCode === 45 || isRimeFog;
  const fogW = isRimeFog ? 0.85 : (isFog ? 0.75 : 0);
  const op: NonNullable<ReturnType<typeof aerosolOpticsFromObs>> | undefined = aerosolOpticsFromObs(o, observerAglM, groundM) ?? (((o.precipitation ?? 0) >= 0.05 || isFog) ? { aod: HAZE_BACKGROUND_AOD, alpha: 1.3, g: 0.64, omega: 0.95 } : undefined);
  if (!op) return undefined;
  // 안개 코드 덧셈은 시정이 없을 때의 대역 — 땅 붙은 안개층(op.fog)이 있으면 그 층이 맡으므로 줄임.
  const fogExtra = (isRimeFog ? 0.55 : (isFog ? 0.42 : 0)) * Math.exp(-(op.fog?.extKm ?? 0) / 0.5);
  const fogOut = op.fog ? { fogExtKm: op.fog.extKm, fogTopKm: (groundM + op.fog.depthM) / 1000, fogDepthKm: op.fog.depthM / 1000 } : {};
  const rh = clamp(hazeLayerRh(o) ?? o.humidity ?? 50, 0, 98);
  const precip = Math.max(0, o.precipitation ?? 0);
  // 1) 눈·진눈깨비(비/눈 비율은 precipPhase 한 곳): 낙하하는 눈송이·빙정의 기하광학 산란
  const coldSnowFrac = precip > 0 ? snowFractionOf(o, groundM) * (1 - Math.exp(-precip / 0.15)) : 0;
  const snowExtra = coldSnowFrac * clamp(precip / 0.8, 0.15, 1.0) * 0.75;
  // 2) 액체 강수 샤프트(Marshall-Palmer β_rain ∝ R^0.75) 및 구름 밑 증발 포화 수막(Virga / Pannus / Sub-cloud mist):
  //    비는 미세먼지 에어로졸을 세정하지만, 동시에 낙하 빗방울과 포화된 하층 습윤 수막이 파장 중립(회백색) 소광을 더해 구름 틈의 파란 하늘 노출을 가립니다.
  const warmRainDrive = (1 - coldSnowFrac) * (1 - Math.exp(-precip / 0.45));
  const dewSpread = o.t2mC != null && o.td2mC != null && Number.isFinite(o.t2mC - o.td2mC) ? Math.max(0, o.t2mC - o.td2mC) : Infinity;
  const subCloudSat = Math.max(smooth01(rh, 85, 97), Number.isFinite(dewSpread) ? smooth01(2.2 - dewSpread, 0, 1.8) : 0);
  const rainMistExtra = warmRainDrive * (0.18 + 0.34 * clamp(Math.pow(precip, 0.72) / 2.4, 0, 1)) + subCloudSat * (0.04 + 0.14 * warmRainDrive);
  const hydrometeorW = clamp(coldSnowFrac + 0.85 * warmRainDrive + 0.45 * subCloudSat * warmRainDrive + fogW, 0, 1);
  // 연무 양은 땅에서 잰 기둥(눈높이 몫은 셰이더가 연직 분포로 셈). 대기 표에 이미 든 배경은 위쪽 지수 몫에서 먼저 뺌.
  const mix = op.mix ?? { col: op.aod, mixTau: 0, mixKm: 1, upperHKm: undefined };
  const particle = Math.max(0, mix.col - HAZE_BACKGROUND_AOD);
  const extra = particle + snowExtra + rainMistExtra + fogExtra;
  if (extra < 0.01 && !op.fog) return undefined;
  const H = PIPELINE_THRESHOLDS.weather.haze;
  const precipCapW = smooth01(precip, H.precipRampMm[0], H.precipRampMm[1]);
  const wetCap = 0.65 + 0.75 * coldSnowFrac + 0.25 * warmRainDrive;
  const cap = H.clearCap + (wetCap - H.clearCap) * precipCapW;
  // 빗방울·눈송이·안개·구름 밑 수막(D >> λ)은 기하광학 Mie 산란이므로 파장 의존성(Ångström alpha)이 작아 하늘을 중성 회백색으로 뿌옇게 메웁니다.
  const alpha = op.alpha * (1 - 0.70 * hydrometeorW) + 0.20 * (0.70 * hydrometeorW);
  const g = op.g + (0.80 - op.g) * (0.65 * hydrometeorW);
  const omega = Math.max(op.omega, 0.98 * hydrometeorW);
  const aod = Math.min(cap, extra);
  return { aod, alpha, g, omega, mixTau: (Math.min(mix.mixTau, particle) * aod) / Math.max(extra, 1e-6), mixKm: mix.mixKm, upperHKm: mix.upperHKm, groundKm: groundM / 1000, ...fogOut };
}

/**
 * 그날 지방 태양시 자정부터 장면 시각까지 층 바람(동·북 km/h)을 시간별 예보로 적분한 이동(km, 동·북). 관측점(거리가 가장 짧은 경로 점)의
 * 시간별 층 바람(windU·VLow/Mid/High)을 선형 보간해 10 분 걸음으로 더함. 그 시각 바람이 없으면 fallback(지금 바람)을 씀.
 * 시각이 바뀌어도 이동이 이어지므로 시간 막대를 움직이면 구름이 바람 따라 연속으로 흘러감.
 */
export function integratedDriftKm(a: LiveSceneArgs, band: 'low' | 'mid' | 'high', fallback: [number, number]): [number, number] {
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

type MacroKnotRing = Partial<Record<'low' | 'mid' | 'high', { distance: number; azimuthOffset: number; cover: number }[]>>;
// 예보 자료(배열) 하나마다 매듭 시각 → 고리. 2026-12-19 고침: 예전 키는 `점 수|첫 시각|관측점 저층[0]·[12]|매듭` 이라
// 위치도 예보 내용도 키에 없었음 — 같은 날 저층이 0 인 곳(서울 · 수원 · 부산 · 강릉이 12-19 에 모두 `46|…T00:00|0|0`)이나
// 같은 곳을 다시 받은 새 예보가 앞서 만든 다른 곳 · 옛 예보의 고리를 그대로 썼음(서울 운량 18 % 인데 하늘 절반 구름).
// getDayPathStats 처럼 자료 배열 자체를 키로 둡니다(새로 받으면 새 배열 → 새로 계산).
const macroKnotCache = new WeakMap<CloudPathData[], Map<number, MacroKnotRing>>();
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

export function getDayPathStats(ptsAll: CloudPathData[], dayT0: number, dayT1: number): DayPathStatsCacheEntry {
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

/**
 * 중층 운량을 그 높이의 습도로 거릅니다(2026-12-19, 서울 서초 12:37: 모델 중층 50 % · METAR FEW120 → 동화 30 %, 그런데 중층
 * 얼음 기준 습도는 55~74 % 라 실제 하늘엔 고적운이 거의 없었음).
 *  - 받쳐 주는 운량: 중층 띠(LAYER_BAND_KM) 기압면들의 얼음 기준 상대습도(영하면 Magnus 물/얼음 포화수증기압 비, 영상이면 물 기준)
 *    최댓값으로 Sundqvist 운량 C = 1 − √((1 − RH) / (1 − RHc)), RHc = 0.8(중층 격자 구름 매개화의 통상값).
 *  - 관측 몫은 남김: 동화 칼만 이득 K(METAR · 위성이 중층을 정한 비중)만큼은 그대로, 모델 몫(1 − K)만 C 로 줄임.
 *  - 습도 단면이 없으면 그대로.
 */
/**
 * 임의 지점의 중층 상대습도(%)·기온(°C)으로 Sundqvist 운량 유지율(0~1)을 계산합니다.
 * 공간 열역학장(`SpatialThermoField`)의 각 격자/고리 지점마다 독립적으로 중층 습도 게이트를 적용하기 위해 분리했습니다.
 */
/** 직달·전천일사 신호 묶음(출처별 AOD 보정 + 확산광 비율). */
export function irradianceSignalsOf(obs: CloudData, sunAltDeg: number) {
  const dniPick = pickDni(obs);
  const effAodForDni = effectiveAodOf(obs);
  const dniConf = dniSunConfidence(sunAltDeg);
  const tauDni = dniConf > 0.01 ? cloudOpticalDepthFromDni(dniPick.dni, sunAltDeg, aodForDniSource(dniPick.source, effAodForDni)) : null;
  const ghi = dniPick.source === 'sat' ? obs.satShortwaveRadiation : dniPick.source === 'fc' ? obs.shortwaveRadiation : undefined;
  const diffuseFrac = dniConf > 0.01 ? diffuseFractionFromIrradiance(dniPick.dni, ghi, sunAltDeg) : null;
  return { dniPick, effAodForDni, dniConf, tauDni, diffuseFrac };
}

/** 앙상블 합의 중층 흐림(WMO=3·고총운량·저spread) + 일사 감쇠 시 midHumidityGate 최소 유지율(0~0.92). */
export function midHumidityFloorOf(obs: CloudData, tauDni: number | null, diffuseFrac: number | null, sunAltDeg: number): number {
  const mid = obs.mid ?? 0;
  if (mid < 45) return 0;
  const midW = smooth01(mid, 45, 72);
  const totalW = smooth01(obs.total ?? mid, 60, 82);
  const wmoW = obs.weatherCode === 3 ? 0.8 : 0;
  const ensW = obs.spreadMid != null && Number.isFinite(obs.spreadMid) ? 1 - smooth01(obs.spreadMid, 6, 18) : 0.35;
  const dniConf = dniSunConfidence(sunAltDeg);
  let radScale = 0.72;
  if (dniConf > 0.2 && (tauDni != null || diffuseFrac != null)) {
    const tauW = tauDni != null ? smooth01(tauDni, 0.12, 0.50) : 0;
    const diffW = diffuseFrac != null ? smooth01(diffuseFrac, 0.24, 0.46) : 0;
    radScale = 0.15 + 0.85 * Math.max(tauW, diffW);
  }
  return clamp(0.92 * midW * Math.max(totalW, wmoW) * (0.35 + 0.65 * ensW) * radScale, 0, 0.92);
}

/** 중층 고적운(ac) ↔ 고층운(as) 연속 시트 블렌딩(확산비·안정 흐림·세포 감쇠 cellScale 포함). */
export function midSheetParamsOf(a: {
  obs: CloudData; midGenus: 'ac' | 'as'; midCover: number; pStateMid: ParticleCloudState;
  convection: number; promoteHigh: boolean; dniConf: number; tauDni: number | null; diffuseFrac: number | null; midThicknessM?: number;
}) {
  const q05 = (x: number) => Math.round(x * 20) / 20;
  const highClearW = a.promoteHigh ? 1 - smooth01(a.obs.high, 80, 98) : 1;
  const tauMidW = a.tauDni != null ? smooth01(a.tauDni, 1.2, DNI_SHEET_TAU + 0.4) * highClearW * a.dniConf : 0;
  const diffMidW = a.diffuseFrac != null ? smooth01(a.diffuseFrac, 0.30, 0.62) * highClearW * a.dniConf : 0;
  const stableOvercastW = smooth01(a.obs.total ?? a.obs.mid, 65, 88) * (1 - clamp(a.convection, 0, 1)) * (a.obs.weatherCode === 3 ? 1 : 0.6);
  const coverMidW = smooth01(a.obs.mid, 42, 75);
  const totalMidW = smooth01(a.obs.total ?? a.obs.mid, 62, 90);
  const iceMidW = clamp(a.pStateMid.snowFlakeFrac * 0.85 + a.pStateMid.iceCrystalFrac * 0.45, 0, 1);
  const veilDrive = Math.max(tauMidW, iceMidW, diffMidW, 0.85 * stableOvercastW);
  const midSheetW = clamp(
    a.midGenus === 'as'
      ? Math.max(0.65, 0.55 * coverMidW + 0.45 * veilDrive)
      : coverMidW * (0.30 + 0.30 * totalMidW + 0.40 * veilDrive) + 0.35 * coverMidW * stableOvercastW * Math.max(diffMidW, 0.5),
    0,
    1,
  );
  const lerpMid = (vAc: number, vAs: number) => vAc + (vAs - vAc) * midSheetW;
  const midEdge = q05(lerpMid(GENUS.ac.edge, GENUS.as.edge) * a.pStateMid.edgeScale);
  const midSatClose = smooth01(a.midCover, 0.55, 0.96);
  const midVeilClose = smooth01(a.midCover, 0.45, 0.70);
  // 단일 기압면일 때도 midSheetW 비례 상한(480~1600m)을 적용해 성긴 면 간격이 세포형 ac를 수직 굴뚝으로 늘리지 않게 함.
  const midCapM = Math.round((480 + 1120 * midSheetW) / 25) * 25;
  const effMidThickM = a.midThicknessM != null
    ? Math.min(a.midThicknessM, midCapM)
    : Math.min(midCapM, Math.round((380 + 220 * smooth01(a.obs.mid, 35, 85) + 320 * midSheetW) / 25) * 25);
  return {
    effMidThickM,
    opts: {
      flowFloor: q05(clamp(midSatClose * (0.16 + 0.24 * midSheetW) + midSheetW * midVeilClose * 0.32 + a.pStateMid.satFloor * midSatClose, 0, 0.42)),
      top: q05(lerpMid(GENUS.ac.top, GENUS.as.top)),
      flowTop: q05(lerpMid(GENUS_FLOW.ac?.flowTop ?? 1.5, 2.8)),
      edge: midEdge,
      flowEdge: midEdge,
      ao: q05(lerpMid(GENUS.ac.ao, GENUS.as.ao) * a.pStateMid.aoScale),
      thru: q05(clamp((a.midGenus === 'as' ? lerpMid(0.35, 1) : Math.max(midSatClose * 0.75, midSheetW * 0.85)) + a.pStateMid.thruBoost * 0.35 * midSatClose, 0, 1)),
      densPow: q05(lerpMid(GENUS_FLOW.ac?.densPow ?? 0.72, 0.55)),
      flowCarve: q05(lerpMid(GENUS_FLOW.ac?.flowCarve ?? 1.15, 0.38) * Math.max(0.75, a.pStateMid.carveScale)),
      flowWisp: q05(clamp(lerpMid(GENUS_FLOW.ac?.flowWisp ?? 0.68, 0.52) + a.pStateMid.wispBoost, 0, 1)),
      flowTilt: q05(lerpMid(GENUS_FLOW.ac?.flowTilt ?? 0.2, 0.25) + a.pStateMid.tiltBoost),
      cellScale: q05(1 - midSheetW),
      powderWeight: a.pStateMid.powderScale,
      haloWeight: Math.round(a.pStateMid.iceCrystalFrac * 0.35 * a.pStateMid.haloScale * 20) / 20,
    },
  };
}

export function midHumidityKeepAt(rhMidPct: number, tMidC: number, gainMid: number, distKm = 0, floor = 0): number {
  if (!Number.isFinite(rhMidPct)) return 1;
  const esW = (t: number) => Math.exp((17.62 * t) / (243.12 + t));
  const esI = (t: number) => Math.exp((22.46 * t) / (272.62 + t));
  const t = Number.isFinite(tMidC) ? tMidC : -5;
  const rhEff = (rhMidPct / 100) * (t < 0 ? esW(t) / esI(t) : 1);
  const support = 1 - Math.sqrt(clamp((1 - Math.min(1, rhEff)) / (1 - OPTICS_RATIOS.weather.midRhCrit), 0, 1));
  const k = clamp(gainMid, 0, 1);
  const localKeep = Math.max(clamp(floor, 0, 1), k + (1 - k) * support);
  // 원거리(80~260 km)로 갈수록 9점 700/500 hPa 성긴 열역학장만으로 NWP 중층 구름대를 단정해 삭제하지 않도록 유지율을 1로 완화합니다.
  if (distKm <= 80) return localKeep;
  const farRelax = smooth01(distKm, 80, 260);
  return localKeep + (1 - localKeep) * farRelax;
}

export function midHumidityGate(obs: CloudData, thermo: ThermoInput, gainMid: number, floor = 0): CloudData {
  const mid = obs.mid ?? 0;
  const rl = (thermo.rhLevels ?? []).filter(q => Number.isFinite(q.zM) && Number.isFinite(q.rhPct)
    && q.zM >= LAYER_BAND_KM.lowTop * 1000 && q.zM <= LAYER_BAND_KM.midTop * 1000);
  if (mid <= 0 || !rl.length) return obs;
  let bestKeep = 0;
  for (const q of rl) {
    const t = thermoAt(q.zM, thermo).tC;
    const keep = midHumidityKeepAt(q.rhPct, t, gainMid, 0, floor);
    if (keep > bestKeep) bestKeep = keep;
  }
  return bestKeep >= 0.999 ? obs : { ...obs, mid: mid * bestKeep };
}

export function toMacroRing(list: CloudData[]): Partial<Record<'low' | 'mid' | 'high', { distance: number; azimuthOffset: number; cover: number }[]>> | undefined {
  const ringPts = dropSeamCopies(list.filter(q => Number.isFinite(q.distance) && Number.isFinite(q.azimuthOffset)));
  if (ringPts.length < 20) return undefined;
  const covers = ringPts.map(q => drawnCoversOf(q, effectiveHighCoverOf(q)));
  const band = (b: 'low' | 'mid' | 'high') => ringPts.map((q, i) => ({ distance: q.distance ?? 0, azimuthOffset: q.azimuthOffset ?? 0, cover: covers[i][b] }));
  return { low: band('low'), mid: band('mid'), high: band('high') };
}

export function getCachedMacroKnot(pathData: CloudPathData[], knotMs: number): MacroKnotRing | undefined {
  let byKnot = macroKnotCache.get(pathData);
  if (!byKnot) { byKnot = new Map(); macroKnotCache.set(pathData, byKnot); }
  const hit = byKnot.get(knotMs);
  if (hit) {
    byKnot.delete(knotMs);
    byKnot.set(knotMs, hit);
    return hit;
  }
  const wx = getForecastWeather(pathData, new Date(knotMs));
  const ring = toMacroRing(wx);
  if (ring) {
    byKnot.set(knotMs, ring);
    if (byKnot.size > MACRO_KNOT_CACHE_MAX) {
      const oldest = byKnot.keys().next().value;
      if (oldest !== undefined) byKnot.delete(oldest);
    }
  }
  return ring;
}

