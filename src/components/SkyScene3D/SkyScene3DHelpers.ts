import * as THREE from 'three';
import SunCalc from 'suncalc';
import { type HeightSampler, type PickedTarget } from '../../utils/terrain/demPick';
import { makeDemSampler } from '../../utils/terrain/demSampler';
import { type DemPatch } from '../../utils/terrain/demTiles';
import { buildMergedBuildingGeometry, type BuildingMeshData } from '../../utils/buildings/buildingTiles';
import { picksToElements, concatBuildingMeshData, type FarTileData } from '../../utils/buildings/farBuildingsLoad';
import { FAR_OUTER_M } from '../../utils/buildings/farBuildings';
import { flattenDemPatchUnderBuildings, flattenDemPatchUnderBuildingsAsync, type BuildingCover } from '../../utils/terrain/demBuildingFlatten';
import { getPlanetEquatorialCoord, PlanetKey } from '../../utils/astronomy/celestialPlanets';
import { skyRadiance, beamAtAltitude, angularSeparationDeg, moonLight, type AtmosphereParams } from '../../utils/weather/atmosphere';
import { getApparentAltitude } from '../../utils/weather/sunsetPhysics';
import { seaHorizonDipDeg } from './TerrainRing';
import { terrainHorizonDegAtAz, isSunVisibleAboveHorizon } from '../../utils/terrain/terrainPick';
import { planetLabelVisible, moonLabelVisible, milkyWayLabelVisible } from '../../utils/ui/labelVisibility';
import { L3, type Language } from '../../utils/ui/i18n';

export interface LayerState {
  labels: boolean;
  sun: boolean;
  moon: boolean;
  stars: boolean;
  milkyway: boolean;
  planets: boolean;
  clouds: boolean;
  paths: boolean;
  cityLights: boolean;
  buildings?: boolean;
}

/** 별 표현을 사용자가 조절하는 값 (레이어 ON/OFF와 달리 연속값이라 따로 둡니다) */
export interface SkySettings {
  starBrightness: number;
  starMagLimit: number;
  pixelArtRows: number;
  volumetricSky?: boolean;
  volumetricQuality?: 'low' | 'medium' | 'high';
  volumetricRes?: number;
  volumetricAutoRes?: boolean;
  volumetricFlow?: boolean;
  volumetricFlowUv?: boolean;
  volumetricPhysics?: boolean;
  volumetricPhysicsIce?: boolean;
  volumetricMacro?: 0 | 1 | 2;
  volumetricMorph?: boolean;
  volumetricBillow?: boolean;
  volumetricFill?: boolean;
  volumetricAccurateSun?: boolean;
  volumetricLowSunShadow?: boolean;
  volumetricFarSun?: boolean;
  /** 구름 빛 진단 보기(개발 패널, 기본 0 끔): 1 직사+확산 · 2 하늘빛 · 3 지면 반사 · 4 거짓색(빔 투과/τ/하늘빛 바닥) · 5 이상값(NaN·Inf·음수). */
  volumetricCloudDebug?: number;
  /** 조각구름 3차원 확산광(volumetricScene `cloudDiffuse3d`, 기본 켬 0.4) — 끄면 이전 빛(구름 속 고른 회색). 2026-12-02 */
  volumetricDiffuse3d?: boolean;
  /** 구름 알갱이 다듬기(표본 누적 + 정착 뒤 몇 초 더 그림, PR #171). 끄면 그 전과 같음. 기본 켬. */
  volumetricRefine?: boolean;
  /** 땅 알갱이(실험, 기본 0 끔): 1 켬(위치 표본) — 땅 · 건물을 구름과 같은 표본 방식으로(volumetricScene `GROUND_GRAIN_GLSL`). */
  volumetricGroundGrain?: number;
  /** 개발모드 안티앨리어싱(FXAA, 기본 끔) */
  volumetricAntiAlias?: boolean;
  volumetricSheetDiffuse?: boolean;
  /** 구름 이동 속도 배율(개발 패널): 1 = 예보 바람 그대로, 0.5 · 0.25 로 느리게. */
  volumetricCloudSpeed?: number;
  /** 구름 수명 배율(개발 패널): 1 = 종류별 기본, 2 · 4 로 더 오래(제자리 변화가 느려짐). */
  volumetricCloudLife?: number;
  /** 노출 방식(개발 패널): 'metered' 화면 평균 휘도 측광(기본) · 'table' 해 고도 표만(옛 방식). 샌드박스는 이 값과 무관하게 수동. */
  volumetricExposureMode?: 'metered' | 'table';
  /** 샌드박스 수동 노출 켬(SkyScreen 이 전문가 모드일 때 채움 — 저장 설정 아님). 켜면 자동 노출 없이 고정 노출 + `sandboxExposureEv`. */
  sandboxManualExposure?: boolean;
  /** 샌드박스 ISO · 셔터가 둘 다 자동(A)일 때 true — 카메라처럼 화면을 재서 노출을 맞춤(측광). 수동이면 고정 물리 노출. SkyScreen 이 채움(저장 설정 아님). */
  sandboxAutoMeter?: boolean;
  /** 샌드박스 수동 노출 보정(EV, 0 = 해 30° 맑은 하늘 기준). 설정 창 슬라이더, 저장됨. */
  sandboxExposureEv?: number;
  diagRawTerrain?: boolean;
  volumetricClampInscatter?: boolean;
  volumetricIrradianceLogMu?: boolean;
  cameraVolumetric?: boolean;
}

export const PIXEL_ART_CHOICES: { rows: number; label: string }[] = [
  { rows: 0, label: '끔' },
  { rows: 256, label: '가늘게' },
  { rows: 160, label: '보통' },
  { rows: 96, label: '굵게' },
];

export const VOLUMETRIC_SKY_ENABLED = true;
export const REMOTE_SETTLE_FRAMES = 20;
export const FAR_MAX_BUILDINGS_SHOWN = Number.POSITIVE_INFINITY;

export type LongExposureSimMode = 'trails' | 'tracked' | 'tracked_fixed_ground';

export interface LongExposureSimOptions {
  mode: LongExposureSimMode;
  startTimeMs?: number;
  durationSec?: number;
  steps?: number;
  exposureGain?: number;
  shadowLift?: number;
  starBoost?: number;
  settleFrames?: number;
  requireReady?: boolean;
  waitMs?: number;
  format?: 'jpeg' | 'png';
  compress?: number;
  signal?: AbortSignal;
  /** 한 장씩 누적될 때마다 (현재 완료 장수 1..totalSteps, 전체 장수)를 알립니다. */
  onStepProgress?: (step: number, totalSteps: number) => void;
}

export interface LongExposureSimResult {
  uri: string | null;
  ready: boolean;
  error: string | null;
  mode: LongExposureSimMode;
  durationSec: number;
  steps: number;
  exposureGain: number;
  state: SkyRenderState | null;
}

export interface EyeState {
  eye: { latitude: number; longitude: number } | null;
  moving: boolean;
  obs: Record<string, [number, number] | null>;
  block: { zoom: number; originTileX: number; originTileY: number; blockTiles: number; tileSpanM: number } | null;
}

export interface FarBuildingsResult {
  planned: number;
  fetched: number;
  failed: number;
  bytes: number;
  truncated: boolean;
  tilesTotal: number;
  buildings: number;
}

export type VolumetricPhaseOf = 'off' | 'creating' | 'updating' | 'running' | 'failed';

export interface VolumetricSceneState {
  t: string;
  low: number; mid: number; high: number; total?: number;
  genus: string;
  tau?: number;
}

export interface SkyRenderState {
  view: { az: number; el: number; roll: number; fov: number; aspect: number };
  slab: null;
  volPhase: VolumetricPhaseOf;
  scene: VolumetricSceneState | null;
}

const tempPlanetVec = new THREE.Vector3();
const projTempVec = new THREE.Vector3();
const trackingMwVec = new THREE.Vector3();

/** 건물 자리 고도 깎기 — 바뀌었으면 true(호출부가 패치를 다시 꽂음). */
export function flattenDemForBuildings(renderer: any, patch: DemPatch, cover: BuildingCover): boolean {
  try {
    const st = flattenDemPatchUnderBuildings(renderer, patch, cover);
    if (__DEV__ && st) console.log('[DEM] 건물 자리 고도 깎기', st.touched, '칸, 평균', st.meanDropM.toFixed(1), 'm, 최대', st.maxDropM.toFixed(1), 'm 낮춤');
    return !!st && st.touched > 0;
  } catch (e) {
    if (__DEV__) console.warn('[DEM] 건물 자리 고도 깎기 실패', e);
    return false;
  }
}

export async function flattenDemForBuildingsAsync(
  renderer: any,
  patch: DemPatch,
  cover: BuildingCover,
  shouldAbort?: () => boolean,
): Promise<boolean> {
  try {
    const st = await flattenDemPatchUnderBuildingsAsync(renderer, patch, cover, shouldAbort);
    if (__DEV__ && st) console.log('[DEM] 건물 자리 고도 깎기', st.touched, '칸, 평균', st.meanDropM.toFixed(1), 'm, 최대', st.maxDropM.toFixed(1), 'm 낮춤');
    return !!st && st.touched > 0;
  } catch (e) {
    if (__DEV__) console.warn('[DEM] 건물 자리 고도 깎기 실패', e);
    return false;
  }
}

export function getPlanetDirectionVector(
  key: PlanetKey,
  date: Date,
  targetVec: THREE.Vector3 = tempPlanetVec,
): THREE.Vector3 {
  const eq = getPlanetEquatorialCoord(key, date);
  const raRad = (eq.raHours / 24) * Math.PI * 2;
  const decRad = (eq.decDeg * Math.PI) / 180;
  const cd = Math.cos(decRad);
  return targetVec.set(cd * Math.cos(raRad), cd * Math.sin(raRad), Math.sin(decRad)).normalize();
}

export function sceneHeightSampler(renderer: THREE.WebGLRenderer, patch: DemPatch, farPatch: DemPatch | null): HeightSampler | null {
  const fine = makeDemSampler(renderer, patch);
  const far = farPatch ? makeDemSampler(renderer, farPatch) : null;
  if (!fine && !far) return null;
  const fn = ((e, s) => fine?.(e, s) ?? far?.(e, s) ?? null) as HeightSampler & {
    __demNative?: {
      fine?: ReturnType<typeof makeDemSampler> extends infer T ? T extends { __demNative?: { fine?: infer F } } ? F : never : never;
      far?: ReturnType<typeof makeDemSampler> extends infer T ? T extends { __demNative?: { fine?: infer F } } ? F : never : never;
    };
  };
  fn.__demNative = {
    fine: fine?.__demNative?.fine ?? null,
    far: far?.__demNative?.fine ?? null,
  };
  return fn;
}

export function mergeBuildings(near: BuildingMeshData | null, farTiles: Map<string, FarTileData>, lat: number, lng: number): BuildingMeshData | null {
  if (farTiles.size === 0) return near;
  const els = picksToElements(farTiles.values(), FAR_MAX_BUILDINGS_SHOWN);
  if (els.length === 0) return near;
  return concatBuildingMeshData(near, buildMergedBuildingGeometry(els, lat, lng, FAR_OUTER_M));
}

export function dayOfYearOf(d: Date): number {
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  return Math.floor((d.getTime() - start) / 86400000);
}

export interface SeasonalSnowState {
  /** 0(여름·무설) ~ 1(한겨울·적설) 전체 적설 강도 */
  snowCover: number;
  /** 설선 해발 고도(m) — 이 고도 위쪽부터 눈이 쌓이며, 음수면 해수면 평지까지 눈이 덮입니다. */
  snowLineM: number;
  /** 설선 전이 폭 반경(m) */
  snowBeltM: number;
  /** 북반구 +1, 남반구 -1 (응달 북사면/남사면 적설 고도 보정용) */
  latSign: number;
}

/** 지면과 건물에 눈이 실제로 쌓이기 시작하는 최소 적설량 문턱(cm)과 완전히 덮이는 적설량(cm). */
export const MIN_SNOW_ACCUM_CM = 1.0;
export const FULL_SNOW_ACCUM_CM = 4.5;

const smoothStep = (v: number, e0: number, e1: number): number => {
  const t = Math.max(0, Math.min(1, (v - e0) / Math.max(1e-6, e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * 한 번 눈이 쌓이면 겨우내 녹지 않고 유지되는 다설 지역·상시 설원 지대의 기후학적 잔설 깊이(cm)를 추정합니다.
 * - 서울·도쿄 등 일반 중위도 저지대는 겨울에도 0 cm 를 반환해 실제 눈이 1.0 cm 이상 쌓인 날에만 눈이 보입니다.
 * - 반면 (1) 고위도·한대 영구/계절 설원(|lat| >= 42.5° 또는 한겨울 해수면 평균 기온 영하권: 홋카이도, 시베리아, 캐나다, 북유럽 등),
 *   (2) 해양성·지형성 대표 다설 벨트(일본 호쿠리쿠·니가타·도호쿠 동해안, 한국 태백산맥·대관령·영동 고지대·울릉도),
 *   (3) 겨울철 영하 고산 지대는 눈이 오지 않는 맑은 날에도 쌓인 눈이 사라지지 않고 유지됩니다.
 */
function estimatePersistentRegionSnowCm(args: {
  lat: number;
  lon?: number;
  elevM: number;
  winterSeason: number;
  tClimSea: number;
  localTempC: number;
}): number {
  const { lat, lon, elevM, winterSeason, tClimSea, localTempC } = args;
  if (winterSeason <= 0.05 || localTempC > 6.5) return 0;

  const absLat = Math.abs(lat);
  const deepWinter = smoothStep(winterSeason, 0.35, 0.90);

  // 1) 고위도·한대 계절 설원 (삿포로·하코다테 등 |lat| >= 41.5° 및 한겨울 기후 기온 <= -1.8°C)
  // 서울(37.5°N, 한겨울 tClimSea ≈ -0.6°C)은 0 이며, 홋카이도(43°N, tClimSea ≈ -4.5°C)나 북유럽·캐나다는 5~25 cm 잔설 유지
  const subarcticColdW = smoothStep(-1.8 - tClimSea, 0, 5.5) * smoothStep(absLat, 40.5, 44.0);
  const subarcticSnowCm = subarcticColdW * deepWinter * 18.0;

  // 2) 해양성·지형성 다설 벨트 (Sea-effect / Orographic Heavy-Snow Belts)
  let heavySnowBeltCm = 0;
  if (typeof lon === 'number' && Number.isFinite(lon) && lat > 0) {
    // (a) 일본 동해안 다설 지대: 호쿠리쿠(가나자와·도야마·후쿠이 북부) ~ 니가타 ~ 도호쿠 ~ 홋카이도 서안
    const inJapanSnowCountry =
      smoothStep(lat, 35.6, 36.6) * (1 - smoothStep(lat, 45.5, 46.5)) *
      smoothStep(lon, 135.8, 136.5) * (1 - smoothStep(lon, 141.8, 143.2));
    // 호쿠리쿠 평지는 한겨울(deepWinter > 0.5, 기온 <= 4°C)에 잔설이 남고, 니가타·아오모리·산간은 겨우내 두꺼운 설원 유지
    const jpLatBoost = 0.45 + 0.55 * smoothStep(lat, 36.8, 40.5);
    const jpElevBoost = 1.0 + smoothStep(elevM, 120, 700) * 1.4;
    const jpColdGate = smoothStep(4.5 - localTempC, 0, 3.5);
    heavySnowBeltCm = Math.max(
      heavySnowBeltCm,
      inJapanSnowCountry * deepWinter * jpLatBoost * jpElevBoost * jpColdGate * 8.5,
    );

    // (b) 한국 태백산맥·대관령·영동 산간(해발 450m 이상) 및 울릉도 다설 지대
    const inTaebaekMtn =
      smoothStep(lat, 36.8, 37.4) * (1 - smoothStep(lat, 38.8, 39.5)) *
      smoothStep(lon, 128.3, 128.6) * (1 - smoothStep(lon, 129.4, 129.8)) *
      smoothStep(elevM, 420, 750);
    const inUlleungdo =
      smoothStep(lat, 37.40, 37.46) * (1 - smoothStep(lat, 37.56, 37.62)) *
      smoothStep(lon, 130.78, 130.84) * (1 - smoothStep(lon, 130.96, 131.02));
    const krColdGate = smoothStep(3.8 - localTempC, 0, 3.0);
    heavySnowBeltCm = Math.max(
      heavySnowBeltCm,
      Math.max(inTaebaekMtn * 12.0, inUlleungdo * 7.5) * deepWinter * krColdGate,
    );
  }

  // 3) 겨울철 고산·산악 상시 잔설 (관측점 자체가 영하 산악 고도에 위치할 때)
  const localClimTempC = tClimSea - 0.0065 * elevM;
  const mountainSnowW = smoothStep(elevM, 550, 1150) * smoothStep(-0.8 - localClimTempC, 0, 3.5);
  const mountainSnowCm = mountainSnowW * deepWinter * 10.0;

  return Math.max(subarcticSnowCm, heavySnowBeltCm, mountainSnowCm);
}

/**
 * 계절(날짜·위도·경도)과 기상(실제 지면 잔설 `snowDepthCm`·기온·강수)을 결합해 적설 상태와 산악 설선 고도를 계산합니다.
 * - 눈이 그친 뒤 맑은 날에도 지면에 이미 쌓여 있는 잔설(`obs.snowDepthCm`, Open-Meteo `snow_depth` 및 적분 수지)이 `1.0 cm` 이상이면 녹기 전까지 그대로 눈이 유지됩니다.
 * - 눈이 쌓이면 겨우내 사라지지 않는 다설 지역(홋카이도·호쿠리쿠·니가타·대관령/태백산맥·울릉도·고위도 설원·고산 지대)은 기후학적 잔설층이 반영되어 한겨울 내내 설원이 유지됩니다.
 * - 반면 일반 저지대·도심에서 누적 적설량이 `MIN_SNOW_ACCUM_CM (1.0 cm)` 미만일 때는 눈이 조금 날려도 바닥에 쌓이지 않고(`snowCover = 0`) 원래 지형·건물 색을 유지합니다.
 */
export function computeSeasonalSnowState(args: {
  date: Date;
  latitude: number;
  longitude?: number;
  obsElevM?: number;
  obs?: { t2mC?: number; precipitation?: number; snowDepthCm?: number } | null;
  metar?: { snowing?: boolean; wx?: string | null } | null;
}): SeasonalSnowState {
  const { date, latitude, longitude, obsElevM = 0, obs, metar } = args;
  const metarHeavySnow =
    typeof metar?.wx === 'string' && /(?:^|\s)\+(?:SH|BL|DR|FZ)?(?:SN|SG|GS|PL)(?:\s|$)/.test(metar.wx);
  const lat = Number.isFinite(latitude) ? latitude : 37.5;
  const latSign = lat >= 0 ? 1 : -1;
  const absLat = Math.min(85, Math.abs(lat));
  const doy = dayOfYearOf(date);
  // 북반구 한겨울 중심 1월 22일(DOY 22), 남반구 한겨울 중심 7월 23일(DOY 204)
  const peakWinterDoy = lat >= 0 ? 22 : 204;
  const seasonCos = Math.cos(((doy - peakWinterDoy) / 365.25) * Math.PI * 2);

  // 계절 적설 계수: 여름~초가을(seasonCos <= -0.05)에는 0, 늦가을~겨울~초봄에 0→1 부드럽게 상승
  const sRaw = Math.max(0, Math.min(1, (seasonCos + 0.05) / 0.80));
  const winterSeason = sRaw * sRaw * (3 - 2 * sRaw);

  // 위도·계절 기반 해수면 기후 평균 기온(°C)
  const tMeanSea = 26.8 - 0.24 * absLat - 0.0045 * absLat * absLat;
  const tAmpSea = 1.5 + 17.5 * Math.min(1, Math.pow(absLat / 46, 1.15));
  const tClimSea = tMeanSea - tAmpSea * seasonCos;

  const elevM = Math.max(0, Number.isFinite(obsElevM) ? obsElevM : 0);
  const obsT2m = obs?.t2mC;
  const hasMatchingObsT =
    typeof obsT2m === 'number' &&
    Number.isFinite(obsT2m) &&
    Math.abs(tClimSea - (obsT2m + 0.0065 * elevM)) < 13;
  const tSeaC = hasMatchingObsT
    ? 0.55 * tClimSea + 0.45 * (obsT2m + 0.0065 * elevM)
    : tClimSea;

  const precip = typeof obs?.precipitation === 'number' && Number.isFinite(obs.precipitation) ? obs.precipitation : 0;
  const localTempC = hasMatchingObsT ? obsT2m! : (tClimSea - 0.0065 * elevM);

  // 1) 기상 모델 지면 잔설(`obs.snowDepthCm`: 눈이 그친 뒤에도 남아 있는 적설 깊이) + 강한 강설 추정
  const weatherSnowDepthCm =
    typeof obs?.snowDepthCm === 'number' && Number.isFinite(obs.snowDepthCm)
      ? obs.snowDepthCm
      : (localTempC <= 0.8 && precip >= 1.2 ? precip * 0.95 : 0);
  // 2) 다설 지역·고위도·산악 상시 잔설 깊이
  const regionSnowDepthCm = estimatePersistentRegionSnowCm({
    lat,
    lon: longitude,
    elevM,
    winterSeason,
    tClimSea,
    localTempC,
  });
  const effectiveSnowDepthCm = Math.max(weatherSnowDepthCm, regionSnowDepthCm, metarHeavySnow ? 2.5 : 0);

  if (winterSeason <= 0.001 && effectiveSnowDepthCm < MIN_SNOW_ACCUM_CM) {
    return { snowCover: 0, snowLineM: 6000, snowBeltM: 180, latSign };
  }

  // 특정 적설량(MIN_SNOW_ACCUM_CM = 1.0 cm) 이상일 때만 평지·건물 적설(snowCover)이 켜집니다.
  // 이미 두껍게 쌓인 눈(>= 5 cm)은 낮 기온이 영상(3~7°C)으로 올라가도 갑자기 사라지지 않도록 적설 두께에 비례해 융설 감쇠 한계를 높입니다.
  let snowCover = 0;
  if (effectiveSnowDepthCm >= MIN_SNOW_ACCUM_CM) {
    const tAccum = Math.max(0, Math.min(1, (effectiveSnowDepthCm - MIN_SNOW_ACCUM_CM) / (FULL_SNOW_ACCUM_CM - MIN_SNOW_ACCUM_CM)));
    const accumCurve = tAccum * tAccum * (3 - 2 * tAccum);
    const meltLimitC = 2.8 + Math.min(6.5, effectiveSnowDepthCm * 0.65);
    const meltDamp = localTempC <= 1.0 ? 1 : Math.max(0, 1 - (localTempC - 1.0) / Math.max(1.5, meltLimitC - 1.0));
    snowCover = Math.min(0.94, (0.24 + 0.70 * accumCurve) * meltDamp);
  }

  // 산악 설선(snowLineM): 평지 적설이 없는 날에도 겨울철 높은 산봉우리(중위도 약 1,100~1,450m 이상, 다설 지대는 더 낮음)에는 잔설이 남아 있게 합니다.
  const freezeElevM = Math.max(0, tSeaC / 0.0065);
  const alpineFloorM = Math.max(650, 2650 - absLat * 36 - (regionSnowDepthCm > 0.5 ? 350 : 0));
  const baseAlpineLineM = Math.max(alpineFloorM, freezeElevM + 520 - winterSeason * 280);
  const accumPullM = snowCover > 0 ? Math.min(1, snowCover / 0.45) * (baseAlpineLineM - (elevM - 200)) : 0;
  const snowLineM = Math.max(-450, Math.min(5500, baseAlpineLineM - accumPullM));
  const snowBeltM = Math.max(260, Math.min(460, 420 - snowCover * 140));

  return { snowCover, snowLineM, snowBeltM, latSign };
}

/** 코사인 가중 24방위 하늘 평균 조도 + 지평선(2°) 6방위 평균 공기원근 색 */
export function computeSkyAtmosphereMeans(sunAltDeg: number, sunAzDeg: number, atmosphere: AtmosphereParams) {
  let sr = 0, sg = 0, sb = 0, sw = 0;
  for (const elev of [10, 30, 50, 75]) {
    const w = Math.sin((elev * Math.PI) / 180);
    for (let a = 0; a < 6; a++) {
      const az = (a * 360) / 6;
      const gamma = angularSeparationDeg(az, elev, sunAzDeg, sunAltDeg);
      const L = skyRadiance(elev, gamma, sunAltDeg, atmosphere);
      sr += L.r * w; sg += L.g * w; sb += L.b * w; sw += w;
    }
  }
  let hr = 0, hg = 0, hb = 0;
  for (let a = 0; a < 6; a++) {
    const az = (a * 360) / 6;
    const gamma = angularSeparationDeg(az, 2, sunAzDeg, sunAltDeg);
    const L = skyRadiance(2, gamma, sunAltDeg, atmosphere);
    hr += L.r; hg += L.g; hb += L.b;
  }
  return {
    skyMean: { r: sr / sw, g: sg / sw, b: sb / sw },
    horizonMean: { r: hr / 6, g: hg / 6, b: hb / 6 },
  };
}

export interface MoonGroundCacheEntry {
  alt: number;
  az: number;
  atmos: unknown;
  sky: { r: number; g: number; b: number };
  beam: { r: number; g: number; b: number };
}

export function computeMoonGroundLighting(args: {
  sunAltDeg: number;
  mAltDeg: number;
  mAzDeg: number;
  seaDipDeg: number;
  moonFraction: number;
  overcast: number;
  atmosphere: AtmosphereParams;
  cache: MoonGroundCacheEntry | null;
}) {
  const { sunAltDeg, mAltDeg, mAzDeg, seaDipDeg, moonFraction, overcast, atmosphere, cache } = args;
  const mGain = moonLight(sunAltDeg, mAltDeg + seaDipDeg, moonFraction, atmosphere).gain;
  let moonIrr: { r: number; g: number; b: number } | null = null;
  let moonBeamRadiance = { r: 0, g: 0, b: 0 };
  let nextCache = cache;

  if (mGain > 0 && mAltDeg > -seaDipDeg - 0.3) {
    if (!nextCache || Math.abs(nextCache.alt - mAltDeg) > 0.2 || Math.abs(nextCache.az - mAzDeg) > 0.2 || nextCache.atmos !== atmosphere) {
      let sr = 0, sg = 0, sb = 0, sw = 0;
      for (const elev of [10, 30, 50, 75]) {
        const w = Math.sin((elev * Math.PI) / 180);
        for (let a = 0; a < 6; a++) {
          const az = (a * 360) / 6;
          const L = skyRadiance(elev, angularSeparationDeg(az, elev, mAzDeg, mAltDeg), mAltDeg + seaDipDeg, atmosphere);
          sr += L.r * w; sg += L.g * w; sb += L.b * w; sw += w;
        }
      }
      const beamM = beamAtAltitude(mAltDeg + seaDipDeg, 0, atmosphere);
      const direct = Math.max(0, Math.sin(((mAltDeg + seaDipDeg) * Math.PI) / 180)) / Math.PI;
      nextCache = {
        alt: mAltDeg, az: mAzDeg, atmos: atmosphere,
        sky: { r: sr / sw, g: sg / sw, b: sb / sw },
        beam: { r: beamM.r * direct, g: beamM.g * direct, b: beamM.b * direct },
      };
    }
    const t = 1 - overcast;
    moonIrr = {
      r: (nextCache.sky.r + nextCache.beam.r * t) * mGain,
      g: (nextCache.sky.g + nextCache.beam.g * t) * mGain,
      b: (nextCache.sky.b + nextCache.beam.b * t) * mGain,
    };
    const beamM = beamAtAltitude(mAltDeg + seaDipDeg, 0, atmosphere);
    moonBeamRadiance = { r: beamM.r * mGain * t, g: beamM.g * mGain * t, b: beamM.b * mGain * t };
  }

  return { moonIrr, moonBeamRadiance, nextCache };
}

/** 3D 천체 트래킹 목표 방위·고도 스무딩 계산 */
export function computeTrackingStep(args: {
  target: string;
  sunPos: THREE.Vector3 | null;
  moonPos: THREE.Vector3 | null;
  equToHorizon: THREE.Matrix3;
  frameDate: Date;
  terrain: any;
  sunDiscRadiusDeg: number;
  currentAz: number;
  currentElev: number;
}): { clearTarget?: boolean; nextAz?: number; nextElev?: number; moving: boolean } {
  const { target, sunPos, moonPos, equToHorizon, frameDate, terrain, sunDiscRadiusDeg, currentAz, currentElev } = args;
  let tPos: THREE.Vector3 | null = null;
  if (target === 'sun' && sunPos) {
    tPos = sunPos;
  } else if (target === 'moon' && moonPos) {
    tPos = moonPos;
  } else if (target === 'milkyway') {
    tPos = trackingMwVec.set(0.5, -0.4, -0.7).normalize().multiplyScalar(400).applyMatrix3(equToHorizon);
  } else if (target.startsWith('planet_')) {
    const idx = parseInt(target.split('_')[1], 10);
    const keys: PlanetKey[] = ['jupiter', 'saturn', 'venus'];
    if (keys[idx]) {
      const dir = getPlanetDirectionVector(keys[idx], frameDate, tempPlanetVec);
      tPos = dir.multiplyScalar(380).applyMatrix3(equToHorizon);
    }
  }
  if (!tPos) return { moving: false };

  const targetAz = (Math.atan2(tPos.x, -tPos.z) * (180 / Math.PI) + 360) % 360;
  const targetElev = Math.atan2(tPos.y, Math.hypot(tPos.x, tPos.z)) * (180 / Math.PI);
  const horizonDeg = (target === 'sun' || target === 'moon') ? terrainHorizonDegAtAz(terrain, targetAz) : 0;

  if (target === 'moon' && targetElev < Math.max(0, horizonDeg) - 0.5) {
    return { clearTarget: true, moving: false };
  }
  const sunVisible = target !== 'sun' || isSunVisibleAboveHorizon(targetElev, sunDiscRadiusDeg, horizonDeg, targetElev > -1.5);
  if (!sunVisible) return { moving: false };

  let azDiff = targetAz - currentAz;
  while (azDiff > 180) azDiff -= 360;
  while (azDiff < -180) azDiff += 360;

  const minElev = target === 'sun' ? Math.max(0, horizonDeg) : -20;
  const elevDiff = Math.max(minElev, targetElev) - currentElev;
  const moving = Math.abs(azDiff) > 0.05 || Math.abs(elevDiff) > 0.05;
  return {
    nextAz: (currentAz + azDiff * 0.14 + 360) % 360,
    nextElev: currentElev + elevDiff * 0.14,
    moving,
  };
}

export interface CelestialLabelItem {
  id: string;
  name: string;
  x: number;
  y: number;
  color: string;
}

export function projectCelestialScreenLabels(args: {
  camera: THREE.Camera;
  vw: number;
  vh: number;
  layers: LayerState;
  sunPos: THREE.Vector3 | null;
  moonPos: THREE.Vector3 | null;
  sunAltDeg: number;
  sunDiscRadiusDeg: number;
  eyeHeightM?: number;
  terrain: any;
  equToHorizon: THREE.Matrix3;
  frameDate: Date;
  lang: Language;
  pickedTarget: PickedTarget | null;
  pickedView: { azDeg: number; elDeg: number } | null;
}): CelestialLabelItem[] {
  const {
    camera, vw, vh, layers, sunPos, moonPos, sunAltDeg, sunDiscRadiusDeg,
    eyeHeightM, terrain, equToHorizon, frameDate, lang, pickedTarget, pickedView,
  } = args;
  const labs: CelestialLabelItem[] = [];

  const proj = (v3: THREE.Vector3) => {
    projTempVec.copy(v3).project(camera);
    const visible =
      projTempVec.z > -1.0 && projTempVec.z < 1.0 &&
      projTempVec.x >= -0.96 && projTempVec.x <= 0.96 &&
      projTempVec.y >= -0.92 && projTempVec.y <= 0.96;
    return {
      px: ((projTempVec.x + 1) * vw) / 2,
      py: ((-projTempVec.y + 1) * vh) / 2,
      visible,
    };
  };
  const projEye = (v3: THREE.Vector3) => proj(projTempVec.copy(v3).add(camera.position));
  const azOf = (v: THREE.Vector3) => ((Math.atan2(v.x, -v.z) * 180) / Math.PI + 360) % 360;

  if (sunPos && layers.sun) {
    const sunHoriz = terrainHorizonDegAtAz(terrain, azOf(sunPos));
    const sunAppAlt = getApparentAltitude(sunAltDeg);
    if (isSunVisibleAboveHorizon(sunAppAlt, sunDiscRadiusDeg, sunHoriz, sunAppAlt > -0.8)) {
      const p = projEye(sunPos);
      if (p.visible) labs.push({ id: 'sun', name: L3(lang, '태양', 'Sun', '太陽'), x: p.px, y: p.py, color: '#FBBF24' });
    }
  }
  if (moonPos && layers.moon) {
    const mLen = moonPos.length() || 1;
    const moonAltDeg = (Math.asin(Math.max(-1, Math.min(1, moonPos.y / mLen))) * 180) / Math.PI;
    const moonHoriz = terrainHorizonDegAtAz(terrain, azOf(moonPos));
    let sepDeg = 180;
    if (sunPos) {
      const sLen = sunPos.length() || 1;
      const cos = (moonPos.x * sunPos.x + moonPos.y * sunPos.y + moonPos.z * sunPos.z) / (mLen * sLen);
      sepDeg = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
    }
    const illum = SunCalc.getMoonIllumination(frameDate).fraction;
    const seaDipLabelDeg = seaHorizonDipDeg((terrain?.observerElevation ?? 0) + Math.max(0, (eyeHeightM ?? 1.6) - 1.6));
    if (moonAltDeg + 0.26 > Math.max(-seaDipLabelDeg, moonHoriz) && moonLabelVisible({ moonAltDeg, sunAltDeg, illum, sepDeg })) {
      const p = projEye(moonPos);
      if (p.visible) labs.push({ id: 'moon', name: L3(lang, '달', 'Moon', '月'), x: p.px, y: p.py, color: '#38BDF8' });
    }
  }
  if (layers.milkyway) {
    const mwPos = trackingMwVec.set(0.5, -0.4, -0.7).normalize().multiplyScalar(400).applyMatrix3(equToHorizon);
    const mwAltDeg = (Math.asin(Math.max(-1, Math.min(1, mwPos.y / (mwPos.length() || 1)))) * 180) / Math.PI;
    const mwHoriz = terrainHorizonDegAtAz(terrain, azOf(mwPos));
    if (mwAltDeg > Math.max(0.5, mwHoriz) && milkyWayLabelVisible(mwAltDeg, sunAltDeg)) {
      const p = projEye(mwPos);
      if (p.visible) labs.push({ id: 'milkyway', name: L3(lang, '은하수 중심', 'Milky Way center', '天の川中心'), x: p.px, y: p.py, color: '#C4B5FD' });
    }
  }
  if (layers.planets) {
    const planetList: Array<{ key: PlanetKey; name: string; color: string }> = [
      { key: 'jupiter', name: L3(lang, '목성', 'Jupiter', '木星'), color: '#F43F5E' },
      { key: 'saturn', name: L3(lang, '토성', 'Saturn', '土星'), color: '#F59E0B' },
      { key: 'venus', name: L3(lang, '금성', 'Venus', '金星'), color: '#38BDF8' },
    ];
    planetList.forEach((pl, idx) => {
      const pWorld = getPlanetDirectionVector(pl.key, frameDate, tempPlanetVec).multiplyScalar(380).applyMatrix3(equToHorizon);
      const pAltDeg = (Math.asin(Math.max(-1, Math.min(1, pWorld.y / (pWorld.length() || 1)))) * 180) / Math.PI;
      const pHoriz = terrainHorizonDegAtAz(terrain, azOf(pWorld));
      if (pAltDeg > Math.max(0.5, pHoriz) && planetLabelVisible(pl.key, pAltDeg, sunAltDeg)) {
        const p = projEye(pWorld);
        if (p.visible) labs.push({ id: `planet_${idx}`, name: pl.name, x: p.px, y: p.py, color: pl.color });
      }
    });
  }
  if (pickedTarget) {
    const pkEl = pickedView?.elDeg ?? pickedTarget.elDeg;
    const pkAz = pickedView?.azDeg ?? pickedTarget.azDeg;
    const ce = Math.cos((pkEl * Math.PI) / 180), se = Math.sin((pkEl * Math.PI) / 180);
    const a = (pkAz * Math.PI) / 180;
    const pp = proj(new THREE.Vector3(Math.sin(a) * ce * 400, se * 400, -Math.cos(a) * ce * 400).add(camera.position));
    if (pp.visible) labs.push({ id: 'pick', name: '', x: pp.px, y: pp.py, color: '#38BDF8' });
  }
  return labs;
}

export function resolveCelestialLabelY(
  rawX: number,
  rawY: number,
  placed: Array<{ x: number; y: number; w: number; h: number }>,
  maxY: number,
  lblW: number,
  lblH: number,
): number {
  let y = rawY;
  const MARGIN = 4;
  for (let attempt = 0; attempt < 5; attempt++) {
    const overlapping = placed.some(p =>
      rawX < p.x + p.w + MARGIN &&
      rawX + lblW > p.x - MARGIN &&
      y < p.y + p.h + MARGIN &&
      y + lblH > p.y - MARGIN,
    );
    if (!overlapping) break;
    const downY = y + lblH + MARGIN;
    const upY = y - lblH - MARGIN;
    y = downY + lblH <= maxY ? downY : Math.max(10, upY);
  }
  return y;
}
