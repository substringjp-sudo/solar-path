/**
 * liveScene.ts — 앱의 **지금 예보**로 볼륨 장면 입력을 만듭니다(§126 D2).
 *
 * 관측점·시각·캐시된 예보(CloudPathData)에서 그 시각의 관측점 구름(CloudData)을 뽑고, 예보 → 종류 규칙
 * (`cloudGenusForecast.ts`)으로 층별 종류를 정해 `VolumetricSceneInput` 으로 옮깁니다. 시험 화면과 (다음 단계)
 * 하늘 화면이 같은 함수를 씁니다.
 */
import { sunPosition } from '../../utils/astronomy/solarPosition';
import { getInterpolatedWeather, type CloudData } from '../../utils/weather/weather';
import { classifyGenus, type ForecastGenus } from '../../utils/weather/cloudGenusForecast'; import { withObservedBases } from '../../utils/weather/deckBaseObs';
import { FALLBACK_ALT_KM } from '../../utils/weather/cloudProfile';
import { GENUS, type GenusKey } from './cloudGenus';
import { flowSeedOf, GENUS_FLOW } from './cloudFlow';
import { resolveLayerWinds } from '../../utils/weather/skyColumn';
import { aerosolOpticsFromObs } from '../../utils/weather/sunVisibility';
import { cloudOpticalDepthFromDni } from '../../utils/weather/dniOpticalDepth';
import { pickDni } from '../../utils/weather/satelliteIrradiance';
import { DIFFUSE_G, DIFFUSE_G_ICE, diffuseTransmittance } from './cloudDiffuse';
import { visibilityFromReports } from '../../utils/weather/metarRing';
import { withHazeRegion } from './hazeRegion';
import { assimilateObserverWeather, assimilateMacroRing } from '../../utils/weather/dataAssimilation'; import { assimilateSatRing, satObserverTerms } from '../../utils/weather/satelliteCloud'; import { getSatCloudFor } from '../../utils/weather/satelliteCloudStore';
import type { VolumetricLayerInput, VolumetricSceneInput } from './volumetricScene';
import { atmosphericStabilityState, effectiveCapeJkg, GENUS_MICRO, lclBaseKm, particleCloudState, thermoAt } from './cloudPhysics';
import { buildMacroWeatherField } from '../../utils/weather/macroWeatherField';
import { buildSpatialThermoField, sampleSpatialThermoAt } from '../../utils/weather/spatialThermoField';
import { dropSeamCopies } from '../../utils/weather/macroField';
import { clamp } from '../../utils/math';
import { CB_ANVIL_THICK_M, CB_TOP_KM, FILL_DENSITY_SCALE, FRACTUS_ON, FRACTUS_OPTS, LiveScene, LiveSceneArgs, aspectSpacingKm, bruntN, closedBandCoverOf, deckTauFromGhi, fillProfileOf, profileOf, rainRoughness, renderGenusFor, smooth01, thermoOf } from './liveSceneBase';
import { CU_MAX_THICK_M, DNI_SHEET_TAU, DNI_VEIL_TAU, GENUS_LIFE_SCALE, cirrusVeilKnobs, effectiveHighCoverOf, midHumidityGate, midHumidityKeepAt, getCachedMacroKnot, getDayPathStats, hazeFromObs, integratedDriftKm, mistLayerOf, toMacroRing } from './liveSceneHaze';
export * from './liveSceneBase';
export * from './liveSceneHaze';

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
/** midKeep: 중층 습도 거르기가 관측점 중층 운량에 곱한 비(거시 고리 중층에도 같은 비를 곱함 — macroRingStage) */
type C4 = C3 & ReturnType<typeof particleStage> & { midKeep: number };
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
  const obsRaw = a.obs ?? (a.interpolatedWeather?.[0] ?? (a.pathData?.length ? getInterpolatedWeather(a.pathData, a.date)[0] ?? null : null)); const sat = a.satCloud === undefined ? getSatCloudFor(a.lat, a.lon, a.date.getTime()) : a.satCloud;
  // 변분 자료동화(3D-Var + Advection-Diffusion-OU + Huber-IRLS): METAR 연직 가시 한계(clearBelowM)와 다중 NWP 앙상블 분산, 주간 위성 일사를 결합합니다.
  const assim = obsRaw ? assimilateObserverWeather({
    obs: obsRaw,
    lat: a.lat,
    lon: a.lon,
    groundM: a.heightM,
    sceneMs: a.date.getTime(),
    sunAltDeg,
    metars: a.metars,
    nearestMetar: a.metar, extraTerms: sat && obsRaw ? satObserverTerms(sat, obsRaw, a.heightM, a.date.getTime(), 1 - smooth01(sunAltDeg, -4, 8)) : null,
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
  return { sun, sunAz, sunAltDeg, obsRaw, metarOv, assimilation, visFix, obs0, obs, base, sat };
}

/** 거시 상태장 · 층별 종류 판정(forecast · renderForecast). */
function weatherStage(c: C1) {
  const { a, sunAz, sunAltDeg, metarOv, obs } = c;
  // §132 거시 상태장: 주변 10여개 좌표로부터 동서/남북 1차 운량 기울기와 해 방향 직달광 차폐율 계산
  const interpolatedList = (a.interpolatedWeather && a.interpolatedWeather.length > 1)
    ? a.interpolatedWeather
    : (a.pathData?.length ? getInterpolatedWeather(a.pathData, a.date) : [obs]);
  const macro = buildMacroWeatherField(dropSeamCopies(interpolatedList), sunAz, sunAltDeg, metarOv ? { low: obs.low, mid: obs.mid, high: obs.high } : undefined);

  const forecast = withObservedBases(classifyGenus({   // 덱 밑면은 METAR 층별 밑면 쪽으로(deckBaseObs)
    low: obs.low, mid: obs.mid, high: obs.high,
    profile: profileOf(obs), groundM: a.heightM,
    precipitationMm: obs.precipitation, humidityPct: obs.humidity,
    dayWeight: smooth01(sunAltDeg, -4.5, 1.5),
  }), obs);
  // 0 < 운량 < 20% 구간에서 classifyGenus 기본 문턱(minCover=20) 때문에 genus 가 null(legacy 기본 잡음)로 빠져
  // 20% 경계를 넘을 때 구름 형태가 통째로 튀는 현상을 막기 위해 렌더용 보조 분류는 최소 운량 바닥을 20%로 올려 판정합니다.
  const renderForecast = withObservedBases(classifyGenus({
    low: Math.max(obs.low, 20), mid: Math.max(obs.mid, 20), high: Math.max(obs.high, 20),
    profile: profileOf(obs), groundM: a.heightM,
    precipitationMm: obs.precipitation, humidityPct: obs.humidity,
    dayWeight: smooth01(sunAltDeg, -4.5, 1.5),
  }), obs);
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
  const spatialThermo = buildSpatialThermoField(obs);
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
  return { thermo, spatialThermo, lowBaseEstM, midBaseEstM, highBaseEstM, shLowU, shLowV, shMidU, shMidV, shHighU, shHighV, pStateLow, pStateMid, pStateHigh };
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
  // 하루 중 잠깐이라도 구름이 있었다는 이유(tileCoverEnvelope = 0.96)만으로 관측점 0%인 맑은 시각에도 farOnlyLayer가 상시 켜지지 않도록 하되,
  // 해질녘 서쪽 지평선처럼 특정 방위에만 원거리 구름대가 몰린 경우(예: 180~360km 56~65%)가 전체 p90 문턱에서 탈락하지 않도록
  // 주변 고리 p90 ≥ 15% 또는 단일 방위 최대치 ≥ 25% 이면 먼 구름 전용 레인을 활성화합니다.
  const farCap = (band: 'low' | 'mid' | 'high') => {
    if (farRing.length < 12) return 0;
    const v = farRing.map(q => Math.min(100, Math.max(0, q[band] ?? 0)) / 100).sort((x, y) => x - y);
    const p90 = v[Math.min(v.length - 1, Math.floor(v.length * 0.9))];
    const peak = v[v.length - 1];
    return peak >= 0.25 ? Math.max(p90, peak) : p90;
  };
  const FAR_ONLY_MIN = 0.15, FAR_ONLY_COVER = 0.001;
  const farOnlyLayer = (band: 'low' | 'mid' | 'high', force = false): VolumetricLayerInput | null => {
    if (!force && farCap(band) < FAR_ONLY_MIN) return null;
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
      const effCape = effectiveCapeJkg(obs.capeJkg, obs.cinJkg); const capeW = effCape > 0 ? smoothStep01(effCape, 40, 500) : 0;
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
    const veilPromoteW = tauDni != null && forecast.high === 'ci' ? smoothStep01(tauDni, DNI_VEIL_TAU * 0.7, DNI_VEIL_TAU * 1.3) * smoothStep01(obs.high, 65, 90) : 0;
    // 300–200 hPa 성긴 기압면 간격이 얇은 권운을 2~3 km 두꺼운 슬래브로 늘리지 않도록 상한(520~900 m) 적용
    const highCapM = Math.round((520 + 380 * Math.max(veilPromoteW, highGenus === 'cs' ? 0.85 : smoothStep01(obs.high, 55, 95) * 0.65)) / 25) * 25;
    const effHighThickM = highThicknessM != null ? Math.min(highThicknessM, highCapM) : Math.min(highCapM, highGenus === 'cs' ? 700 : 550);
    const liveCiKnobs = highGenus === 'ci'
      ? cirrusVeilKnobs({ highPct: obs.high, midPct: obs.mid ?? 0, lowPct: obs.low ?? 0, shearU: baseOpts.shearU, shearV: baseOpts.shearV, windSpeedMps: Math.hypot(Wpat.high[0], Wpat.high[1]) / 3.6, rhLevels: thermo.rhLevels, tauDni, thicknessM: effHighThickM })
      : {};
    // 2D 타일 생성에 쓰이는 flowVeil·flowDPow 는 하루 평균 상층 운량으로 고정해 정시마다 타일이 재합성되지 않게 하고, 셰이더 유니폼은 실시간 보간 값을 반영합니다.
    const tileCiKnobs = highGenus === 'ci' && dayHighMeanPct != null
      ? cirrusVeilKnobs({ highPct: dayHighMeanPct, midPct: 25, lowPct: 25, shearU: baseOpts.shearU, shearV: baseOpts.shearV, thicknessM: 1000 })
      : null;
    const tileVeil = tileCiKnobs ? Math.min(tileCiKnobs.flowVeil, (liveCiKnobs as { flowVeil?: number }).flowVeil ?? tileCiKnobs.flowVeil) : undefined;
    const ciKnobs = tileCiKnobs ? { ...liveCiKnobs, flowVeil: tileVeil, flowDPow: tileCiKnobs.flowDPow } : liveCiKnobs;
    const baseHighCover = effectiveHighCoverOf(obs, Math.hypot(Wpat.high[0], Wpat.high[1]));
    const highCover = baseHighCover + (Math.max(obs.high / 100, 0.99) - baseHighCover) * veilPromoteW;
    const highHalo = Math.round((GENUS_MICRO[highGenus].halo + (GENUS_MICRO.cs.halo - GENUS_MICRO[highGenus].halo) * veilPromoteW) * pStateHigh.haloScale * 20) / 20;
    layers.push({ genus: highGenus, cover: highCover, baseKm, thicknessM: effHighThickM, band: 'high', opts: { ...baseOpts, ...ciKnobs, tileGenus: 'ci', haloWeight: highHalo, powderWeight: 0 } });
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
  // 구름 수명(제자리에서 무늬가 새로 바뀌는 간격): 물리식 `lifeSec`(15~80 분)는 증발 · 혼합만 보고 종류를 모름 — 층 구름이 적운처럼 15~25 분마다 통째로 바뀌었음(기기, 2026-11-27). 덩어리 하나의 생애(cellLifeSec)는 배율 없이 물리 수명 그대로(2026-12-17).
  const lifeUser = Math.max(0.25, Math.min(8, Number.isFinite(a.cloudLife as number) ? (a.cloudLife as number) : 1));
  for (const L of layers) {
    const fls = (L?.opts as { flowLifeSec?: number } | undefined)?.flowLifeSec;
    if (L && L.genus && fls != null) L.opts = { ...L.opts, flowLifeSec: Math.round(fls * (GENUS_LIFE_SCALE[L.genus] ?? 1) * lifeUser / 300) * 300, cellLifeSec: Math.round(fls * lifeUser / 60) * 60 };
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
  const rawHaze = hazeFromObs(obs, a.altitudeM ?? 0, a.heightM);
  const mistFade = mist ? Math.max(0, 1 - (mist.weight ?? 1)) : 1;
  const haze = withHazeRegion(rawHaze && (mistFade * rawHaze.aod >= 0.01 || rawHaze.fogExtKm) ? { ...rawHaze, aod: rawHaze.aod * mistFade, mixTau: (rawHaze.mixTau ?? 0) * mistFade } : undefined, obs, a.heightM, a.date.getTime(), a.metars ?? undefined, mistFade);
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
  const { a, obs, mist, k0Ms, k1Ms, macroRing, macroRingNext, sat, sunAltDeg, midKeep, spatialThermo, assimilation } = c;
  const gainMid = assimilation?.kalmanGain.mid ?? 0;
  const satNightW = 1 - smooth01(sunAltDeg, -4, 8);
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
    // 중층 습도 거르기: 공간 열역학장(9점 Barnes)이 있으면 각 지점의 현지 중층 습도·기온으로 독립 게이팅하고,
    // 없으면 관측점 midKeep 을 σ=60 km 국지 감쇠로만 적용해 원거리(동쪽 지평선 등) 구름을 관측점 건조도로 지우지 않습니다.
    const gatedMid = ring.mid ? ring.mid.map(q => {
      const d = Math.max(0, q.distance ?? 0);
      let keep = 1;
      if (spatialThermo) {
        const rad = ((q.azimuthOffset ?? 0) * Math.PI) / 180;
        const st = sampleSpatialThermoAt(spatialThermo, d * Math.sin(rad), d * Math.cos(rad));
        keep = midHumidityKeepAt(st.rhMidPct, st.tMidC, gainMid, d);
      } else if (midKeep < 0.999) {
        keep = 1 - Math.exp(-0.5 * (d / 60) ** 2) * (1 - midKeep);
      }
      return keep < 0.999 ? { ...q, cover: q.cover * keep } : q;
    }) : undefined;
    return {
      ...ring,
      ...(nextLow ? { low: nextLow } : {}),
      ...(gatedMid ? { mid: blendBand(gatedMid, obsMidFrac) } : {}),
    };
  };
  const satFix = (r: typeof macroRing, ms: number) => (r && sat ? assimilateSatRing(r, sat, obs, a.heightM, ms, satNightW, spatialThermo).ring : r);
  const macroRingUse = anchorObserverMacro(satFix(ringFix && ringFix.used > 0 ? ringFix.ring : macroRing, k0Ms));
  const macroRingNextUse = anchorObserverMacro(satFix(ringNextFix && ringNextFix.used > 0 ? ringNextFix.ring : macroRingNext, k1Ms));
  return { ringFix, ringNextFix, anchorObserverMacro, macroRingUse, macroRingNextUse };
}

function buildLiveSceneImpl(a: LiveSceneArgs): LiveScene {
  const o0 = observeScene(a);
  if (!o0.obs) return { input: o0.base, forecast: null, obs: null, summary: '예보 없음', tauDni: null, genus: null };
  const c1: C1 = { a, ...o0, obs: o0.obs };
  const c2: C2 = { ...c1, ...weatherStage(c1) };
  const c3: C3 = { ...c2, ...windStage(c2) };
  const p4 = particleStage(c3), obsGated = midHumidityGate(c3.obs, p4.thermo, c3.assimilation?.kalmanGain.mid ?? 0);
  const midKeep = (c3.obs.mid ?? 0) > 0 ? clamp((obsGated.mid ?? 0) / (c3.obs.mid ?? 1), 0, 1) : 1;
  const c4: C4 = { ...c3, ...p4, obs: obsGated, midKeep };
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
  // NWP 예보는 맑았으나 METAR·위성 동화 후 400 km 고리에 원거리 구름(p90 ≥ 15%)이 잡힌 빈 레인은 farOnlyLayer 로 승격합니다.
  if (c16.macroRingUse) {
    const bandSlots: readonly ['low' | 'mid' | 'high', number][] = [['low', 0], ['mid', 1], ['high', 2]];
    for (const [band, idx] of bandSlots) {
      if (c16.layers[idx]?.genus !== null) continue;
      const pts = (c16.macroRingUse[band] ?? []).filter(q => Number.isFinite(q.distance) && q.distance > 0 && q.distance <= 400);
      if (pts.length < 12) continue;
      const vals = pts.map(q => clamp(q.cover ?? 0, 0, 1)).sort((x, y) => x - y);
      const p90 = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.9))];
      const peak = vals[vals.length - 1];
      if (p90 >= c16.FAR_ONLY_MIN || peak >= 0.25) {
        const promoted = c16.farOnlyLayer(band, true);
        if (promoted && promoted.genus) {
          promoted.driftKm = c16.driftKm(band);
          const fls = (promoted.opts as { flowLifeSec?: number } | undefined)?.flowLifeSec;
          if (fls != null) {
            promoted.opts = {
              ...promoted.opts,
              flowLifeSec: Math.round(fls * (GENUS_LIFE_SCALE[promoted.genus] ?? 1) * c16.lifeUser / 300) * 300,
              cellLifeSec: Math.round(fls * c16.lifeUser / 60) * 60,
            };
          }
          c16.layers[idx] = promoted;
        }
      }
    }
  }
  const { base, layers, thermo, spatialThermo, haze, macroRingUse, macroRingNextUse, tileCoverEnvelope, k0Ms, k1Ms, forecast, obs, ringFix, summary, tauDni, genus, assimilation } = c16;
  return {
    input: {
      ...base,
      layers,
      thermo,
      ...(spatialThermo ? { spatialThermo } : {}),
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
