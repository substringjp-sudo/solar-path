import * as THREE from 'three';
import SunCalc from 'suncalc';
import { type HeightSampler, type PickedTarget } from '../../utils/terrain/demPick';
import { makeDemSampler } from '../../utils/terrain/demSampler';
import { type DemPatch } from '../../utils/terrain/demTiles';
import { BUILDING_RADIUS_M, buildMergedBuildingGeometry, buildMergedBuildingGeometryNative, sortElementsByCell, type BuildingMeshData, type OsmBuildingElement } from '../../utils/buildings/buildingTiles';
import { picksToElements, concatBuildingMeshData, type FarTileData } from '../../utils/buildings/farBuildingsLoad';
import { FAR_OUTER_M } from '../../utils/buildings/farBuildings';
import type { FarPromoted } from '../../utils/buildings/farPromotedCache';
import { flattenDemPatchUnderBuildingsAsync, type BuildingCover } from '../../utils/terrain/demBuildingFlatten';
import { getPlanetEquatorialCoord, PlanetKey } from '../../utils/astronomy/celestialPlanets';
import { skyRadiance, beamAtAltitude, angularSeparationDeg, moonLight, type AtmosphereParams } from '../../utils/weather/atmosphere';
import { getApparentAltitude } from '../../utils/weather/sunsetPhysics';
import { seaHorizonDipDeg } from './TerrainRing';
import { terrainHorizonDegAtAz, isSunVisibleAboveHorizon } from '../../utils/terrain/terrainPick';
import { planetLabelVisible, moonLabelVisible, milkyWayLabelVisible } from '../../utils/ui/labelVisibility';
import { L3, type Language } from '../../utils/ui/i18n';

import { smoothStep } from '../terrain/seasonalSnow';
export { computeSeasonalSnowState, dayOfYearOf, MIN_SNOW_ACCUM_CM, FULL_SNOW_ACCUM_CM, type SeasonalSnowState } from '../terrain/seasonalSnow';
import type { LayerState, SkySettings } from './skySettingsTypes';
export type { LayerState, SkySettings };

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

/** 정밀 근거리 건물 반경(minRadiusM) 안에 중심이 들어가는 원거리/승격 건물은 중복 렌더링 방지를 위해 제외합니다. */
function filterElementsOutsideRadius(
  elements: OsmBuildingElement[],
  centerLat: number,
  centerLon: number,
  minRadiusM: number,
): OsmBuildingElement[] {
  if (minRadiusM <= 0 || elements.length === 0) return elements;
  const mPerDegLat = 111320.0;
  const mPerDegLon = 111320.0 * Math.cos((centerLat * Math.PI) / 180);
  const minR2 = minRadiusM * minRadiusM;
  return elements.filter((el) => {
    const g = el.geometry;
    if (!g || g.length < 3) return false;
    let sx = 0, sz = 0;
    for (let i = 0; i < g.length; i++) {
      sx += (g[i].lon - centerLon) * mPerDegLon;
      sz += -(g[i].lat - centerLat) * mPerDegLat;
    }
    const cx = sx / g.length;
    const cz = sz / g.length;
    return cx * cx + cz * cz >= minR2;
  });
}

/** 원거리 불빛 타일 중 랜드마크(farTiles)가 안 읽은 타일의 복잡한 건물을 3D 로 올린 메시(+쓴 타일 키). 캐시 경로에서는 farPromotedCache 가 이걸 되살립니다. */
export function promotedFarMesh(farTiles: Map<string, FarTileData>, extra: Map<string, FarTileData>, lat: number, lng: number, minRadiusM = 0): FarPromoted | null {
  const keys: string[] = [], tiles: FarTileData[] = [];
  for (const [k, t] of extra) if (!farTiles.has(k)) { keys.push(k); tiles.push(t); }
  const rawEls = tiles.length > 0 ? picksToElements(tiles, 900) : [];
  const els = sortElementsByCell(filterElementsOutsideRadius(rawEls, lat, lng, minRadiusM), lat, lng);
  const mesh = els.length > 0 ? buildMergedBuildingGeometry(els, lat, lng, FAR_OUTER_M) : null;
  return mesh && mesh.vertexCount > 0 ? { mesh, keys } : null;
}

/** 가까운 건물 + 랜드마크(farTiles) + 승격 건물. 불빛 타일이 비었으면(디스크 캐시 경로) `cached` 승격 메시를 쓰고, 그 타일의 랜드마크는 빼서 두 번 그리지 않습니다. */
export function mergeBuildings(near: BuildingMeshData | null, farTiles: Map<string, FarTileData>, lat: number, lng: number, extraFarLightTiles?: Map<string, FarTileData>, cached?: FarPromoted | null): BuildingMeshData | null {
  const nearExcludeM = near ? (near.detailEndM ?? BUILDING_RADIUS_M) : 0;
  const promoted = extraFarLightTiles && extraFarLightTiles.size > 0 ? promotedFarMesh(farTiles, extraFarLightTiles, lat, lng, nearExcludeM) : (cached ?? null);
  const skip = new Set(promoted && promoted === cached ? promoted.keys : []);
  const rawEls = farTiles.size > 0 ? picksToElements([...farTiles].filter(([k]) => !skip.has(k)).map(([, t]) => t), FAR_MAX_BUILDINGS_SHOWN) : [];
  const els = sortElementsByCell(filterElementsOutsideRadius(rawEls, lat, lng, nearExcludeM), lat, lng);
  const far = els.length > 0 ? buildMergedBuildingGeometry(els, lat, lng, FAR_OUTER_M) : null;
  return concatBuildingMeshData(concatBuildingMeshData(near, far), promoted?.mesh ?? null);
}

/** C++ 네이티브(buildMergedBuildingGeometryNative) 비동기 버전 — JS 메인 스레드 1.5~2초 정지 없이 원거리 승격 건물을 굽습니다. */
export async function promotedFarMeshAsync(
  farTiles: Map<string, FarTileData>,
  extra: Map<string, FarTileData>,
  lat: number,
  lng: number,
  minRadiusM = 0,
): Promise<FarPromoted | null> {
  const keys: string[] = [], tiles: FarTileData[] = [];
  for (const [k, t] of extra) if (!farTiles.has(k)) { keys.push(k); tiles.push(t); }
  if (tiles.length === 0) return null;
  const els = sortElementsByCell(filterElementsOutsideRadius(picksToElements(tiles, 900), lat, lng, minRadiusM), lat, lng);
  if (els.length === 0) return null;
  const mesh = (await buildMergedBuildingGeometryNative(els, lat, lng, FAR_OUTER_M))
    ?? buildMergedBuildingGeometry(els, lat, lng, FAR_OUTER_M);
  return mesh && mesh.vertexCount > 0 ? { mesh, keys } : null;
}

/** C++ 네이티브 비동기 버전의 mergeBuildings — 랜드마크·원거리 승격 건물을 백그라운드 C++ 스레드에서 병합합니다. */
export async function mergeBuildingsAsync(
  near: BuildingMeshData | null,
  farTiles: Map<string, FarTileData>,
  lat: number,
  lng: number,
  extraFarLightTiles?: Map<string, FarTileData>,
  cached?: FarPromoted | null,
): Promise<BuildingMeshData | null> {
  const nearExcludeM = near ? (near.detailEndM ?? BUILDING_RADIUS_M) : 0;
  const promoted = extraFarLightTiles && extraFarLightTiles.size > 0
    ? await promotedFarMeshAsync(farTiles, extraFarLightTiles, lat, lng, nearExcludeM)
    : (cached ?? null);
  const skip = new Set(promoted && promoted === cached ? promoted.keys : []);
  const rawEls = farTiles.size > 0
    ? picksToElements([...farTiles].filter(([k]) => !skip.has(k)).map(([, t]) => t), FAR_MAX_BUILDINGS_SHOWN)
    : [];
  const els = sortElementsByCell(filterElementsOutsideRadius(rawEls, lat, lng, nearExcludeM), lat, lng);
  const far = els.length > 0
    ? ((await buildMergedBuildingGeometryNative(els, lat, lng, FAR_OUTER_M))
      ?? buildMergedBuildingGeometry(els, lat, lng, FAR_OUTER_M))
    : null;
  return concatBuildingMeshData(concatBuildingMeshData(near, far), promoted?.mesh ?? null);
}

/**
 * 현재 기상(강수량·기온·METAR)에서 지면·도로·지붕의 강우 젖음 강도(0..1)를 계산합니다.
 * - 영하/강설(snowCover >= 0.7 또는 t2mC <= 0.5°C)에서는 비가 아닌 눈이므로 0 을 반환합니다.
 * - 맑은 날에는 0 을 반환해 기존 색감을 100% 유지합니다.
 */
export function computeSurfaceRainWetness(args: {
  obs?: { t2mC?: number; precipitation?: number } | null;
  metar?: { wx?: string | null; raining?: boolean } | null;
  snowCover?: number;
}): number {
  const { obs, metar, snowCover = 0 } = args;
  if (snowCover >= 0.7) return 0;
  const t2m = obs?.t2mC;
  if (typeof t2m === 'number' && Number.isFinite(t2m) && t2m <= 0.5) return 0;

  const precip = typeof obs?.precipitation === 'number' && Number.isFinite(obs.precipitation) ? obs.precipitation : 0;
  let wet = smoothStep(precip, 0.08, 2.8);

  const wx = typeof metar?.wx === 'string' ? metar.wx : '';
  const m = wx.match(/(?:^|\s)([+-])?(?:SH|TS)?(RA|DZ)(?:\s|$)/);
  if (m) {
    const intensity = m[1] ?? '';
    const kind = m[2];
    const metarFloor = intensity === '-' || kind === 'DZ' ? 0.55 : 0.85;
    wet = Math.max(wet, metarFloor);
  } else if (metar?.raining) {
    wet = Math.max(wet, 0.55);
  }

  const snowDamp = 1 - smoothStep(snowCover, 0.25, 0.7);
  return Math.max(0, Math.min(1, wet * snowDamp));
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
