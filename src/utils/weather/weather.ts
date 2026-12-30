/**
 * Weather and Geographic Utilities for Sunset Simulation
 * Considers Earth's curvature and multi-point sampling along the sun's path.
 */

import { findPresetTerrain } from '../terrain/presetTerrains';
import { EARTH_RADIUS_KM, EARTH_RADIUS_EFFECTIVE_M, TERRAIN_CURVATURE_MODEL } from '../earth';
import { BLEND_MODELS_PARAM, blendHourly } from './modelBlend';
import { reconcileEnsembleCloudConflict } from './ensembleConflict';
import { FLATBUFFERS_FORMAT_PARAM, parseOpenMeteoResponse } from './openMeteoFlatBuffers';
import { CANARY_VARIABLE, ringCacheKey } from '../cache/cachePolicy';
import { localDateString } from '../localDate';
import { fetchSatelliteIrradiance, attachSatelliteIrradiance, satelliteDateRange } from './satelliteIrradiance';
import { weatherSourceFor, archiveFallbackOf, isArchiveOrigin, isHistoricalForbidden, setHistoricalForbidden, ICON_ONLY_PARAM, type WeatherSource, type WeatherOrigin } from './weatherSource';
import { extractProfile, layerAltitudes, lowDeck } from './cloudProfile';
import { gridBucket } from './weatherCacheKey';
import { getSunPosition } from '../astronomy/celestial';
import { clearSkyGHIMean, estimateBias, correctCloudAt, LOOKBACK_HOURS, MIN_CLEAR_GHI } from './satelliteBias';
import { perfStart, perfEnd } from '../perf/perfTrace';
import { setVolumetricStatus } from '../../engine/volumetric/volumetricStatus';
import { readJsonDiskCache, writeJsonDiskCache } from '../cache/jsonDiskCache';
export type { CloudData, LayerWind, LayerWinds, RawWeatherSnapshot, HourlyCloudData, CloudPathData, LayerWindHourly, AirQualityHourly, ThermoHourly, SpatialThermoPoint, SpatialThermoAnchorHourly } from './weatherTypes';
import type { CloudData, LayerWind, LayerWinds, RawWeatherSnapshot, HourlyCloudData, CloudPathData, LayerWindHourly, AirQualityHourly, ThermoHourly, SpatialThermoPoint, SpatialThermoAnchorHourly } from './weatherTypes';
import { OUTER_THERMO_ANCHORS, OUTER_THERMO_VARS } from './spatialThermoField';
import { REGION_AIR_VARS, REGION_ANCHORS, REGION_WX_VARS, attachRegionalAir, buildRegionalAir } from './regionalAir';
import type { RegionalAirAnchorHourly } from './weatherTypes';
export { computeHourlySnowDepthCm } from './weatherSnow';
import { computeHourlySnowDepthCm } from './weatherSnow';
import { tryFetchWx1WeatherRing } from './wxTileLoader';

const AUX_WEATHER_DISK_TTL_MS = 3 * 3600_000;

// 지구는 utils/earth.ts 한 곳에서만 정의합니다.
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// ── In-Memory Weather & Terrain Cache (30 min TTL) ──
const MAX_RING_MEM_CACHE = 24;
const MAX_AUX_WEATHER_CACHE = 48;
function setCapped<K, V>(map: Map<K, V>, key: K, val: V, max: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
    else break;
  }
}
const MEM_RING_CACHE = new Map<string, { data: CloudPathData[]; time: number }>();
const INFLIGHT_REQUESTS = new Map<string, Promise<any>>();
const CACHE_TTL_MS = 30 * 60 * 1000;
const FALLBACK_CACHE_TTL_MS = 30 * 1000; // API 한도 초과 등 Fallback 대체 데이터는 30초 단기 쿨다운만 적용

export { fetchWithTimeout } from './weatherFetch';
import { fetchWithTimeout } from './weatherFetch';




/**
 * 관측점 `CloudData` 에서 층별 바람을 꺼냅니다. 실측이 없으면 `null`.
 *
 * 성분 → (속도, 방위) 역변환입니다. 저장은 "불어가는" 벡터(u=동, v=북)이고
 * 방위는 "불어오는" 쪽이라 180°를 더합니다.
 */
export const layerWindsFrom = (d?: CloudData | null): LayerWinds | null => {
  if (!d) return null;
  const one = (u?: number, v?: number): LayerWind | null => {
    if (u == null || v == null || !Number.isFinite(u) || !Number.isFinite(v)) return null;
    const speedKmh = Math.hypot(u, v);
    // atan2(u, v) 는 북에서 시계방향 — 지리 방위 그대로입니다.
    const toDeg = (Math.atan2(u, v) * 180) / Math.PI;
    return { speedKmh, bearingDeg: ((toDeg + 180) % 360 + 360) % 360 };
  };
  const low = one(d.windULow, d.windVLow);
  const mid = one(d.windUMid, d.windVMid);
  const high = one(d.windUHigh, d.windVHigh);
  if (!low || !mid || !high) return null;
  return { low, mid, high };
};


let lastRawWeather: RawWeatherSnapshot | null = null;
const rawWeatherListeners = new Set<(snapshot: RawWeatherSnapshot | null) => void>();

export const getLastRawWeather = (): RawWeatherSnapshot | null => lastRawWeather;
export const subscribeRawWeather = (listener: (snapshot: RawWeatherSnapshot | null) => void) => {
  rawWeatherListeners.add(listener);
  return () => { rawWeatherListeners.delete(listener); };
};
export const setLastRawWeather = (snapshot: RawWeatherSnapshot | null) => {
  lastRawWeather = snapshot;
  rawWeatherListeners.forEach(fn => fn(snapshot));
};

export { calculateDestination } from './weatherGeo';
import { calculateDestination } from './weatherGeo';



/**
 * Open-Meteo 일일/분당 API 한도 초과 시 맑은 날씨(구름 0%)를 즉시 생성하는 Fallback 함수
 */
/** 요청 한도에 걸렸을 때 쓸 **실제** 고리(기한이 지났어도) — 메모리·스토어 캐시. 없으면 null. */
function staleRealRing(cacheKey: string, lat: number, lon: number, dateStr: string): CloudPathData[] | null {
  const alias = cacheKey.replace(/^ring_/, 'w_');
  for (const k of [cacheKey, alias]) {
    const m = MEM_RING_CACHE.get(k);
    if (m?.data?.length && !m.data[0]?.isFallback) return m.data;
    const r = ringCache.get(k);
    if (r?.length && !r[0]?.isFallback) return r;
  }
  const f = ringFallbackFinder?.(lat, lon, dateStr);
  return f && f.length > 0 && !f[0]?.isFallback ? f : null;
}

function createClearSkyFallback(
  points: { dist: number; azOffset?: number; az?: number; azimuthOffset?: number }[],
  targetDate: Date,
  source: 'ultra-short' | 'standard' = 'standard'
): CloudPathData[] {
  const yyyy = targetDate.getFullYear();
  const mm = String(targetDate.getMonth() + 1).padStart(2, '0');
  const dd = String(targetDate.getDate()).padStart(2, '0');
  const dateStr = `${yyyy}-${mm}-${dd}`;
  const times: string[] = [];
  const timeMs: number[] = [];
  for (let h = 0; h < 24; h++) {
    const hh = String(h).padStart(2, '0');
    const tStr = `${dateStr}T${hh}:00`;
    times.push(tStr);
    timeMs.push(new Date(tStr).getTime());
  }

  return points.map(p => ({
    distance: p.dist,
    azimuthOffset: p.azOffset ?? p.az ?? p.azimuthOffset ?? 0,
    hourly: {
      time: times,
      timeMs,
      low: Array(24).fill(0),
      mid: Array(24).fill(0),
      high: Array(24).fill(0),
      directNormalIrradiance: Array(24).fill(800),
      visibility: Array(24).fill(25000),
      humidity: Array(24).fill(45),
    },
    source,
    isFallback: true,
    origin: 'synthetic' as const,
  }));
}

// ---------------------------------------------------------------------------
// 360° 하루치 링 — 사전 계산(skyTimeline)용
// ---------------------------------------------------------------------------

/**
 * 날씨 타일(UTC 시간축)로 만들어 저장됐던 고리인지. 시간대를 0 으로 주장하고 자료원 표시가 없습니다
 * (Open-Meteo 고리는 늘 `origin` 이 있거나, 옛 저장본이면 실제 시간대를 가짐). 읽어 쓰면 시계가 UTC 가 되므로 버립니다.
 */
export const isUtcTileRing = (data: CloudPathData[] | undefined): boolean =>
  data?.[0]?.utcOffsetSeconds === 0 && data[0].origin === undefined;

/**
 * **디스크에 둔 고리를 모듈 캐시에 채웁니다.**
 *
 * 이게 있으면 `fetchDayWeatherRing` 을 부르는 쪽(`IsolineMap`·`skyTimeline`)을
 * 하나도 안 고쳐도 됩니다 — 평소처럼 부르면 **네트워크 없이** 돌아옵니다.
 *
 * ⚠ 호출부가 **카나리아가 "그대로" 라고 할 때만** 불러야 합니다. 모듈 고리
 * 캐시에는 나이 검사가 없어서, 아무 때나 채우면 새 런이 나온 뒤에도 옛 고리를
 * 계속 돌려줍니다.
 */
export const primeRingCache = (
  entries: { key: string; data: CloudPathData[]; latitude?: number; longitude?: number }[],
): void => {
  const now = Date.now();
  for (const e of entries) {
    if (!e?.key || !Array.isArray(e.data) || e.data.length === 0 || e.data[0]?.isFallback || isUtcTileRing(e.data)) continue;
    setCapped(ringCache, e.key, e.data, MAX_RING_MEM_CACHE);
    setCapped(MEM_RING_CACHE, e.key, { data: e.data, time: now }, MAX_RING_MEM_CACHE);
    // w_ 와 ring_ 접두어를 상호 등록하여 캐시 누락 방지
    if (e.key.startsWith('w_')) {
      const rKey = e.key.replace(/^w_/, 'ring_');
      setCapped(ringCache, rKey, e.data, MAX_RING_MEM_CACHE);
      setCapped(MEM_RING_CACHE, rKey, { data: e.data, time: now }, MAX_RING_MEM_CACHE);
    } else if (e.key.startsWith('ring_')) {
      const wKey = e.key.replace(/^ring_/, 'w_');
      setCapped(ringCache, wKey, e.data, MAX_RING_MEM_CACHE);
      setCapped(MEM_RING_CACHE, wKey, { data: e.data, time: now }, MAX_RING_MEM_CACHE);
    }
    if (e.latitude != null && e.longitude != null) {
      const datePart = e.key.split('_')[2];
      if (datePart) {
        const k = ringCacheKey(e.latitude, e.longitude, datePart);
        setCapped(ringCache, k, e.data, MAX_RING_MEM_CACHE);
        setCapped(MEM_RING_CACHE, k, { data: e.data, time: now }, MAX_RING_MEM_CACHE);
      }
    }
  }
};

type RingFallbackFinder = (lat: number, lon: number, dateStr: string) => CloudPathData[] | null;
let ringFallbackFinder: RingFallbackFinder | null = null;
export const setRingFallbackFinder = (fn: RingFallbackFinder | null): void => { ringFallbackFinder = fn; };

/**
 * 성공한 고리를 어디에 남길지 — **호출부가 꽂아 줍니다.**
 *
 * ⚠ 여기서 `persistentCache` 를 직접 부르면 안 됩니다. 그쪽이 `security.ts` 를
 * 타고 `expo-constants` → `expo-modules-core/src/index.ts` 를 끌어오는데, 그
 * 파일은 Metro 전용 TypeScript 소스라 **Node 가 못 읽습니다.** 이 파일은
 * 판정 하네스가 Node 로 컴파일해 쓰는 자리여서, 한 줄 import 로 하네스
 * 아홉 개가 통째로 죽었습니다. 저장은 앱 쪽(`useCelestialStore`)이 꽂습니다.
 */
type RingPersister = (key: string, lat: number, lon: number, data: CloudPathData[]) => void;
let ringPersister: RingPersister | null = null;
export const setRingPersister = (fn: RingPersister | null): void => { ringPersister = fn; };

/** 성공한 고리를 남깁니다. 아무도 안 꽂았으면 조용히 넘어갑니다. */
const persistRing = (key: string, lat: number, lon: number, data: CloudPathData[]): void => {
  try {
    ringPersister?.(key, lat, lon, data);
  } catch (e) {
    console.warn('[WeatherAPI] 고리를 디스크에 못 남겼습니다:', e);
  }
};

/** 원거리 고리용 8방위 (45° 간격). WeatherFan이 쓰도록 [-180,180]로 매핑합니다. */
const RING_AZIMUTHS_OCT = [0, 45, 90, 135, 180, -135, -90, -45];
/** 엇갈림(체스판) 샘플링용 정방위 4점 (90° 간격) 및 대각 4점, 일출·일몰 보강 6점. */
const RING_AZIMUTHS_CARD = [0, 90, 180, -90];
const RING_AZIMUTHS_DIAG = [45, 135, -135, -45];
const RING_AZIMUTHS_SIX = [45, 90, 135, -135, -90, -45];

/**
 * 수치예보 모델 격자 해상도(11~25km)에 맞춘 5단계 동심원 및 체스판(엇갈림) 방위 샘플링.
 * - API 요청(`queryAzimuths`)은 관측점(1) + 8km(4) + 28km(4) + 80km(4) + 180km(6) + 360km(8) = 총 27점만 조회합니다.
 * - 조회하지 않은 사잇각 방위(`azimuths` 중 나머지)는 같은 고리의 좌우 인접 방위와 안팎 고리의 동일 방위 실측점 4곳으로부터
 *   클라이언트에서 2차원 양선형 근사해 5개 고리 × 8방위(41점 + 이음매 5점 = 46점) 격자를 완비합니다.
 */
const RING: { dist: number; azimuths: number[]; queryAzimuths: number[] }[] = [
  { dist: 8, azimuths: RING_AZIMUTHS_OCT, queryAzimuths: RING_AZIMUTHS_CARD },
  { dist: 28, azimuths: RING_AZIMUTHS_OCT, queryAzimuths: RING_AZIMUTHS_DIAG },
  { dist: 80, azimuths: RING_AZIMUTHS_OCT, queryAzimuths: RING_AZIMUTHS_CARD },
  { dist: 180, azimuths: RING_AZIMUTHS_OCT, queryAzimuths: RING_AZIMUTHS_SIX },
  { dist: 360, azimuths: RING_AZIMUTHS_OCT, queryAzimuths: RING_AZIMUTHS_OCT },
];

/** 고리 거리(km). 16일 예보(`sunForecast.ts`)가 같은 거리로 해 쪽 줄을 받아 오늘 판정과 맞춥니다. */
export const RING_DISTANCES_KM: number[] = RING.map(r => r.dist);

const ringCache = new Map<string, CloudPathData[]>();

// ---------------------------------------------------------------------------
// 층별 바람 — 관측점 한 점만, 기압면에서
// ---------------------------------------------------------------------------

/**
 * 구름 층 고도에 대응하는 기압면.
 *
 * `LAYER_ALTITUDE_KM` 은 1.5 / 4.5 / 10.0 km 이고, 표준대기에서
 * 850 hPa ≈ 1.5 km, 600 hPa ≈ 4.2 km, 250 hPa ≈ 10.4 km 입니다.
 * 지상 10 m 바람(`wind_speed_10m`)을 쓰지 않는 이유는 그게 구름이 아니라
 * 지표 마찰층을 재기 때문입니다 — 상층운은 지상풍의 서너 배로 흐릅니다.
 */
const WIND_LEVELS = { low: '850hPa', mid: '600hPa', high: '250hPa' } as const;

/** 소비자(`cloudProfile.ts`, `liveScene.ts`)가 읽는 표준 15개 기압면 격자. */
export const PROFILE_LEVELS = [1000, 975, 950, 925, 900, 850, 800, 750, 700, 600, 500, 400, 300, 250, 200] as const;
/**
 * 실제 API로 요청할 기압면 부분집합:
 * - 지오퍼텐셜 고도는 정역학 평형(dz ∝ -d ln p)에 의해 ln(p)에 대해 거의 직선이므로 4개 기준면만 받아 ln(p) 보간합니다.
 * - 운량 단면은 중간 950·800·250 hPa 3개 면을 상하 기압면 ln(p) 보간으로 채웁니다.
 */
const PROFILE_HEIGHT_ANCHORS = [1000, 850, 500, 200] as const;
const PROFILE_COVER_ANCHORS = [1000, 975, 925, 900, 850, 750, 700, 600, 500, 400, 300, 200] as const;

/**
 * 부분집합 기압면만 조회한 응답 객체 `h` 에서 빠진 사잇값 기압면을 ln(p) 선형 보간으로 복원합니다.
 */
function fillMissingPressureLevelsLnP(
  h: Record<string, any> | null | undefined,
  targetLevels: readonly number[],
  prefix: string,
  timeLen: number,
): void {
  if (!h || timeLen <= 0) return;
  const avail = targetLevels.filter(p => Array.isArray(h[`${prefix}_${p}hPa`]));
  if (avail.length < 2) return;
  for (const p of targetLevels) {
    const key = `${prefix}_${p}hPa`;
    if (Array.isArray(h[key])) continue;
    let k = 0;
    while (k < avail.length - 2 && avail[k + 1] >= p) k++;
    const p0 = avail[k];
    const p1 = avail[Math.min(avail.length - 1, k + 1)];
    const arr0 = h[`${prefix}_${p0}hPa`] as (number | null)[];
    const arr1 = h[`${prefix}_${p1}hPa`] as (number | null)[];
    if (!Array.isArray(arr0) || !Array.isArray(arr1)) continue;
    const denom = Math.log(p1) - Math.log(p0);
    const t = Math.abs(denom) > 1e-9 ? Math.max(0, Math.min(1, (Math.log(p) - Math.log(p0)) / denom)) : 0;
    const out = new Array<number | null>(timeLen);
    for (let i = 0; i < timeLen; i++) {
      const v0 = arr0[i];
      const v1 = arr1[i];
      out[i] = typeof v0 === 'number' && Number.isFinite(v0) && typeof v1 === 'number' && Number.isFinite(v1)
        ? v0 + (v1 - v0) * t
        : (typeof v0 === 'number' && Number.isFinite(v0) ? v0 : (typeof v1 === 'number' && Number.isFinite(v1) ? v1 : null));
    }
    h[key] = out;
  }
}

/**
 * 위성 편향 캐시. 같은 격자칸·같은 날이면 다시 안 받습니다.
 * `biasTau === null` 은 "받았지만 쓸 수 없었다"(밤·배율 불신 등)는 뜻이고,
 * 그것도 캐시합니다 — 안 그러면 밤새 같은 요청을 되풀이합니다.
 */
const satBiasCache = new Map<string, { biasTau: number | null; observedUntilMs: number }>();

/** 맑은하늘 배율을 잡는 데 쓰는 되돌아보기(일). 7일이면 30일과 거의 같습니다. */
const SCALE_DAYS = 7;
/** 배율이 이보다 낮으면 못 믿습니다 — 그 주가 내내 흐렸다는 뜻이라 보정을 안 씁니다. */
const MIN_CLEAR_SCALE = 0.6;

/**
 * **위성이 방금 본 하늘과 견줘 예보의 치우침을 잽니다.**
 *
 * 왜 이것이 필요한지, 얼마나 듣는지는 `utils/satelliteBias.ts` 머리말에
 * 있습니다(관측점 총운량 τ오차 −32% — 처음 적은 −45% 는 자의 잡음이 섞인 값이었습니다).
 * 그 편향 하나를 경로 점과 층에 어떻게 나누는지는 같은 머리말의 "거리와 층" 입니다.
 *
 * 요청은 **관측점 1점 · 변수 하나 · 8일**입니다 — 가중치 1회입니다.
 * 과거 예보는 이미 받은 자료 안에 있으므로 따로 안 받습니다.
 *
 * @param observer 관측점의 시간별 자료. `total`(모델 총운량)을 씁니다.
 */
export const fetchSatelliteBias = async (
  lat: number,
  lon: number,
  targetDate: Date,
  observer: HourlyCloudData | null | undefined,
): Promise<{ biasTau: number | null; observedUntilMs: number } | null> => {
  if (!observer?.time?.length || !observer.total) return null;

  const dateStr = localDateString(targetDate);
  const key = `sat_${gridBucket(lat, lon)}_${dateStr}`;
  const hit = satBiasCache.get(key);
  if (hit) return hit;

  const url = `https://satellite-api.open-meteo.com/v1/archive?latitude=${lat.toFixed(5)}` +
    `&longitude=${lon.toFixed(5)}&hourly=shortwave_radiation` +
    `&models=satellite_radiation_seamless${satelliteDateRange(targetDate, SCALE_DAYS)}`;

  try {
    const res = await fetchWithTimeout(url, {}, 8000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const t: string[] = data?.hourly?.time ?? [];
    const sw: (number | null)[] = data?.hourly?.shortwave_radiation ?? [];
    if (t.length === 0) throw new Error('empty');

    // ⚠ `timezone=auto` 가 주는 시각에는 시간대 표시가 없습니다. `new Date(s)`
    //   로 읽으면 **기기 시간대**로 해석되어, 기기와 관측지가 다르면 태양 위치가
    //   통째로 어긋납니다(§59 와 같은 부류). 실제로 그렇게 짜 놓고 재니 09:00 의
    //   맑은하늘이 107W/m² 로 나와 배율이 1.895 가 됐습니다 — 9시간 밀린 것입니다.
    //   응답이 주는 `utc_offset_seconds` 로 **참 시각**을 못 박습니다.
    const offsetMs = (data?.utc_offset_seconds ?? 0) * 1000;
    const trueMs = (local: string) => Date.parse(local + 'Z') - offsetMs;

    // 1) 맑은하늘 배율 — 지난 SCALE_DAYS 일의 τ 상위 5%.
    //    Haurwitz 는 연무를 무시하므로 지역마다 몇 % 씩 어긋납니다(§56 README).
    const raws: number[] = [];
    // ⚠ 원시 τ 만 담으면 안 됩니다. `estimateBias` 는 맑은하늘이 80 미만인
    //   표본을 버리므로(태양이 낮으면 잡음이 큼), **일사와 맑은하늘을 그대로**
    //   넘겨야 합니다. 처음에 τ 를 넘기고 맑은하늘을 1 로 뒀다가 전 표본이
    //   버려져 보정이 한 번도 안 걸릴 뻔했습니다.
    const obs: { local: string; raw: number; sw: number; cs: number }[] = [];
    for (let i = 0; i < t.length; i++) {
      if (sw[i] == null) continue;
      const d = new Date(trueMs(t[i]));
      // ⚠ 일사는 **직전 한 시간의 평균**이므로 분모도 같은 창에서 평균해야
      //   합니다. 순간값으로 나누다가 재 보니 아침은 1.53배 흐리게, **일몰은
      //   0.49배 맑게** 읽히고 있었습니다. 배율(p95)은 하루에 하나뿐이라 이
      //   시각별 오차를 못 지웁니다. 이 앱이 겨누는 일몰에서 가장 컸습니다.
      const cs = clearSkyGHIMean(
        d.getTime(),
        ms => Math.sin((getSunPosition(new Date(ms), lat, lon).altitude * Math.PI) / 180),
      );
      if (cs < MIN_CLEAR_GHI) continue;            // 태양고도 15° 미만은 버립니다
      const raw = (sw[i] as number) / cs;
      raws.push(raw);
      // 예보와는 **현지 시각 문자열**로 맞춥니다 — 둘 다 같은 자리의
      // `timezone=auto` 라 문자열이 그대로 겹칩니다. 기기 시간대와 무관합니다.
      obs.push({ local: t[i], raw, sw: sw[i] as number, cs });
    }
    if (raws.length < 20 || obs.length === 0) {
      const miss = { biasTau: null, observedUntilMs: 0 };
      setCapped(satBiasCache, key, miss, MAX_AUX_WEATHER_CACHE);
      return miss;
    }
    raws.sort((a, b) => a - b);
    const scale = raws[Math.floor(0.95 * (raws.length - 1))];
    if (!(scale > MIN_CLEAR_SCALE)) {
      const miss = { biasTau: null, observedUntilMs: 0 };
      setCapped(satBiasCache, key, miss, MAX_AUX_WEATHER_CACHE);
      return miss;
    }

    // 2) 가장 최근 관측 시각에서 LOOKBACK_HOURS 만큼 거슬러 편향을 모읍니다.
    obs.sort((a, b) => a.local.localeCompare(b.local));
    const lastLocal = obs[obs.length - 1].local;
    const lastMs = trueMs(lastLocal);
    const obsAt = new Map(obs.map(o => [o.local, o]));
    const fcAt = new Map<string, number>();
    for (let i = 0; i < observer.time.length; i++) {
      const v = observer.total?.[i];
      if (v != null) fcAt.set(observer.time[i], v);
    }

    const samples: { forecastCoverPct: number; observedGHI: number; clearSkyGHI: number }[] = [];
    for (let k = 0; k < LOOKBACK_HOURS; k++) {
      // 현지 시각 문자열을 한 시간씩 거슬러 만듭니다.
      const local = new Date(Date.parse(lastLocal + 'Z') - k * 3600_000)
        .toISOString().slice(0, 16);
      const o = obsAt.get(local);
      const cover = fcAt.get(local);
      if (!o || cover == null) continue;
      samples.push({ forecastCoverPct: cover, observedGHI: o.sw, clearSkyGHI: o.cs });
    }
    const biasTau = samples.length ? estimateBias(samples, scale) : null;
    const out = { biasTau, observedUntilMs: lastMs };
    setCapped(satBiasCache, key, out, MAX_AUX_WEATHER_CACHE);
    if (__DEV__) {
      console.log(`[SatBias] ${key} 배율 ${scale.toFixed(3)} 편향 ${biasTau?.toFixed(3) ?? 'none'} 표본 ${samples.length}`);
    }
    return out;
  } catch (error) {
    // 보정은 있으면 좋은 것입니다 — 없다고 하늘을 못 그리지 않습니다.
    console.warn('위성 보정을 못 받았습니다. 예보 그대로 갑니다:', error);
    const miss = { biasTau: null, observedUntilMs: 0 };
    setCapped(satBiasCache, key, miss, MAX_AUX_WEATHER_CACHE);
    return miss;
  }
};

/**
 * 예보 배열에 편향을 **시각마다** 적용합니다. 앞선 시간이 길수록 덜 적용하고,
 * 6시간을 넘으면 아예 안 합니다(`satelliteBias.ts` 의 감쇠 곡선).
 *
 * ⚠ **지금 앱에서 부르는 곳이 없습니다.** 해 방향 부채꼴 요청(`fetchSunsetWeather`)이 유일한 호출처였고
 * 그 요청을 지웠습니다(§166). 360° 고리 경로(`fetchDayWeatherRing`)에는 이 **운량 편향** 보정이 붙어 있지 않습니다
 * (위성 일사로 관측점 τ 를 구하는 일은 `satelliteIrradiance.ts` 로 별개, 살아 있음).
 * 다시 붙일 때는 관측점 `fetchSatelliteBias` 값을 이 함수로 고리 점에 거는 것이 가장 짧습니다.
 *
 * ⚠ 편향은 **관측점 1점**에서 낸 것입니다. 점마다 거리로 줄이고, 층에는 모델이 둔 구름에
 * 비례해 나눕니다(`correctCloudAt`). 예전에는 380km 밖 저·중·상층에 똑같이 더해 후쿠이
 * 2026-10-02 의 서쪽 바다 위에 없던 저층 28~51% 를 만들었습니다(`satelliteBias.ts` 머리말).
 */
export function applyBiasToPath(path: CloudPathData[], bias: number | null, observedUntilMs: number): void {
  if (bias == null || !Number.isFinite(observedUntilMs) || observedUntilMs <= 0) return;
  for (const p of path) {
    const h = p.hourly;
    if (!h?.timeMs) continue;
    for (let i = 0; i < h.timeMs.length; i++) {
      const lead = (h.timeMs[i] - observedUntilMs) / 3600_000;
      const c = correctCloudAt(
        { low: h.low[i] ?? 0, mid: h.mid[i] ?? 0, high: h.high[i] ?? 0, total: h.total?.[i] },
        bias, lead, p.distance,
      );
      h.low[i] = c.low;
      h.mid[i] = c.mid;
      h.high[i] = c.high;
      if (h.total && h.total[i] != null && c.total != null) h.total[i] = c.total;
    }
  }
}



const airCache = new Map<string, AirQualityHourly | null>();

/**
 * 관측점 한 곳의 하루치 대기질(2026-10-01) — CAMS 에어로졸 광학두께·먼지·PM.
 *
 * 노을 색은 구름만큼 공기 속 입자에 달려 있는데, 예전에는 그것을 **시정**으로만 짐작했습니다. 시정은
 * 지표 근처 모델 값이라 상공의 황사·연기 층을 모릅니다. CAMS 는 위성 AOD 를 동화한 기둥 전체 값입니다
 * (`sunsetPhysics.AOD_TO_APP_BETA` 주석).
 *
 * 바람과 같은 원칙입니다: 따로 요청하고, 실패하면 null — 그때 예측은 예전 시정 식으로 내려앉습니다.
 * CAMS 전 지구 예보는 약 5일까지라, 그보다 먼 날은 자료가 없고 그것이 정상입니다.
 */
export const fetchAirQuality = async (
  lat: number,
  lon: number,
  targetDate: Date = new Date(),
  signal?: AbortSignal,
  forceRefresh: boolean = false,
): Promise<AirQualityHourly | null> => {
  const dateStr = localDateString(targetDate);
  const key = `aq_${gridBucket(lat, lon)}_${dateStr}`;
  if (!forceRefresh && airCache.has(key)) return airCache.get(key) ?? null;
  if (!forceRefresh) {
    const diskHit = await readJsonDiskCache<AirQualityHourly>(`aq_v2_${key}`);
    if (diskHit) {
      setCapped(airCache, key, diskHit, MAX_AUX_WEATHER_CACHE);
      return diskHit;
    }
  }

  const aqVars = ['aerosol_optical_depth', 'dust', 'pm2_5', 'pm10', 'ozone', 'nitrogen_dioxide'] as const;
  const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat.toFixed(5)}&longitude=${lon.toFixed(5)}` +
    `&hourly=${aqVars.join(',')}&start_date=${dateStr}&end_date=${dateStr}&timezone=auto${FLATBUFFERS_FORMAT_PARAM}`;
  try {
    const response = await fetchWithTimeout(url, { signal }, 6000);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const tRingJson = perfStart('Weather', 'mainRingJsonParse');
    const { data } = await parseOpenMeteoResponse(response, aqVars, false);
    perfEnd(tRingJson);
    if (data?.error) throw new Error(data.reason || 'unknown');
    const h = data?.hourly;
    const time: string[] = Array.isArray(h?.time) ? h.time : [];
    const aod: (number | null)[] | undefined = h?.aerosol_optical_depth;
    if (time.length === 0 || !Array.isArray(aod) || !aod.some(v => v != null)) throw new Error('empty');
    const col = (a: unknown): (number | null)[] =>
      time.map((_, i) => {
        const v = Array.isArray(a) ? a[i] : null;
        return typeof v === 'number' && Number.isFinite(v) ? v : null;
      });
    const out: AirQualityHourly = { time, aod550: col(aod), dust: col(h.dust), pm25: col(h.pm2_5), pm10: col(h.pm10), ozone: col(h.ozone), no2: col(h.nitrogen_dioxide) };
    setCapped(airCache, key, out, MAX_AUX_WEATHER_CACHE);
    writeJsonDiskCache(`aq_v2_${key}`, out, AUX_WEATHER_DISK_TTL_MS);
    return out;
  } catch (error) {
    if (__DEV__) console.warn('대기질을 받지 못했습니다. 시정으로 진행합니다:', error);
    if (forceRefresh && airCache.get(key)) return airCache.get(key) ?? null;
    setCapped(airCache, key, null, MAX_AUX_WEATHER_CACHE);
    return null;
  }
};

/**
 * 대기질을 관측점 시각 축에 붙입니다. 시각 **문자열**로 맞추고, 짝이 없는 시각은 null 로 둡니다 —
 * 바람처럼 앞 시각을 물려받지 않습니다. 에어로졸은 없는 값을 지어내면 그 날의 색이 통째로 바뀝니다.
 */
export function attachAirQuality(hourly: HourlyCloudData, aq: AirQualityHourly): void {
  const pos = new Map<string, number>();
  aq.time.forEach((t, i) => pos.set(t, i));
  const pick = (src: (number | null)[]) => hourly.time.map(t => {
    const j = pos.get(t);
    return j === undefined ? null : src[j] ?? null;
  });
  hourly.aod550 = pick(aq.aod550); hourly.dust = pick(aq.dust);
  hourly.pm25 = pick(aq.pm25); hourly.pm10 = pick(aq.pm10);
  if (aq.ozone) hourly.ozone = pick(aq.ozone); if (aq.no2) hourly.no2 = pick(aq.no2);
}

/**
 * §135 열역학 입력 하루치 — 응결고도(지상 기온·이슬점)·안정도/역전(기압면 기온)·상대습도·CAPE·결빙고도·경계층 높이.
 * 구름 종류별 물리(밑면 높이, 물/얼음, 단열 물 함량)를 예보에서 정하는 재료입니다.
 *
 * Why 바람 요청에 **얹지 않고 따로** 받는가: 변수 하나가 모델·기간에 없어서 400 이 나면 요청이 통째로 실패합니다. 바람 요청에
 * 얹으면 바람·기압면 단면까지 같이 잃습니다. 따로 두면 열역학만 포기합니다(소비자는 없는 값을 NaN 으로 보고 예전 상수로 갑니다).
 * 변수 수는 5 + 15 + 13 = 33 → 호출 가중치 3.3. 관측점 1점·(위경도 칸, 날짜)당 한 번 받고 캐시합니다.
 *
 * 아카이브(5일 넘은 과거)는 CAPE·결빙고도·기압면 기온·습도를 주지 않습니다(단위가 `undefined` 로 와서 값이 전부 null,
 * 2026-10 확인). 그때는 NaN 으로 채워 돌려줍니다 — 지상 기온·이슬점·경계층 높이만 값이 있습니다.
 */
export const THERMO_TEMP_LEVELS = [1000, 975, 950, 925, 900, 850, 800, 750, 700, 600, 500, 400, 300, 250, 200] as const;
/** 상대습도는 300 hPa 위(권운 높이)는 모델이 믿을 만하지 않아 받지 않습니다. */
export const THERMO_RH_LEVELS = [1000, 975, 950, 925, 900, 850, 800, 750, 700, 600, 500, 400, 300] as const;
/**
 * 실제 API로 조회할 열역학 기준 기압면:
 * - 기온은 대류권 감률이 완만하므로 7개 기준면만 받아 나머지 8개 면을 ln(p) 선형 보간합니다.
 * - 상대습도는 연무층(975·925 hPa → 950 보간 시 평균 동일)·역전층(850·750 hPa)·상층(500·300 hPa) 8개 기준면만 받아 나머지 5개 면을 ln(p) 보간합니다.
 */
const THERMO_TEMP_ANCHORS = [1000, 925, 850, 700, 500, 300, 200] as const;
const THERMO_RH_ANCHORS = [1000, 975, 925, 850, 750, 600, 500, 300] as const;


const thermoCache = new Map<string, ThermoHourly | null>();
const thermoMiss = new Map<string, number>();

export const fetchThermoProfile = async (
  lat: number,
  lon: number,
  targetDate: Date = new Date(),
  signal?: AbortSignal,
  nowMs?: number,
  forceRefresh: boolean = false,
): Promise<ThermoHourly | null> => {
  const dateStr = localDateString(targetDate);
  const key = `thermo_${gridBucket(lat, lon)}_${dateStr}`;
  if (forceRefresh) thermoMiss.delete(key);
  else if (thermoCache.has(key)) return thermoCache.get(key) ?? null;
  if (!forceRefresh) {
    const diskHit = await readJsonDiskCache<ThermoHourly>(`thermo_v2_${key}`);
    if (diskHit) {
      setCapped(thermoCache, key, diskHit, MAX_AUX_WEATHER_CACHE);
      return diskHit;
    }
  }
  // 403·429·네트워크 오류는 날짜 단위로 기억하지 않고 30 초만 쉽니다(RULER-source §2) — 음성 캐시는 '값이 전부 없음' 에만.
  const missAt = thermoMiss.get(key);
  if (!forceRefresh && missAt != null && Date.now() - missAt < FALLBACK_CACHE_TTL_MS) return null;

  const baseVars = ['temperature_2m', 'dew_point_2m', 'cape', 'freezing_level_height', 'boundary_layer_height', 'wind_gusts_10m', 'weather_code']
    .concat(THERMO_TEMP_ANCHORS.map(p => `temperature_${p}hPa`))
    .concat(THERMO_RH_ANCHORS.map(p => `relative_humidity_${p}hPa`));
  const varsWithSnowArr = baseVars.concat(['snow_depth', 'snowfall', 'convective_inhibition']);
  const varsWithSnow = varsWithSnowArr.join(',');
  const varsNoSnow = baseVars.join(',');
  // §163 자료원 해석기 — 관측점 요청은 모델 미지정(best_match) 그대로, base URL 만 forecast / historical / archive.
  let src = weatherSourceFor(dateStr, localDateString(new Date(nowMs ?? Date.now())), 'point', { historicalForbidden: isHistoricalForbidden() });
  const urlFor = (sr: WeatherSource, vList: string) => `${sr.baseUrl}?latitude=${lat.toFixed(5)}&longitude=${lon.toFixed(5)}` +
    `&hourly=${vList}&start_date=${dateStr}&end_date=${dateStr}&timezone=auto${sr.modelParam}${FLATBUFFERS_FORMAT_PARAM}`;

  try {
    let usedVars: string[] = varsWithSnowArr;
    let response = await fetchWithTimeout(urlFor(src, varsWithSnow), { signal }, 8000);
    if (response.status === 403 && src.origin.startsWith('historical')) {
      setHistoricalForbidden(true);
      src = archiveFallbackOf(src);
      response = await fetchWithTimeout(urlFor(src, varsWithSnow), { signal }, 8000);
    }
    if (response.status === 400) {
      usedVars = baseVars;
      response = await fetchWithTimeout(urlFor(src, varsNoSnow), { signal }, 8000);
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const tRingJson = perfStart('Weather', 'mainRingJsonParse');
    const { data } = await parseOpenMeteoResponse(response, usedVars, false);
    perfEnd(tRingJson);
    if (data?.error) throw new Error(data.reason || 'unknown');
    const h = data?.hourly;
    const time: string[] = Array.isArray(h?.time) ? h.time : [];
    if (time.length === 0) throw new Error('empty');
    fillMissingPressureLevelsLnP(h, THERMO_TEMP_LEVELS, 'temperature', time.length);
    fillMissingPressureLevelsLnP(h, THERMO_RH_LEVELS, 'relative_humidity', time.length);
    const col = (k: string): number[] => time.map((_, i) => {
      const v = (h[k] as (number | null)[] | undefined)?.[i];
      return typeof v === 'number' && Number.isFinite(v) ? v : NaN;
    });
    const wc = col('weather_code');
    const out: ThermoHourly = {
      time,
      t2mC: col('temperature_2m'), td2mC: col('dew_point_2m'),
      capeJkg: col('cape'), cinJkg: col('convective_inhibition'), freezingLevelM: col('freezing_level_height'), pblM: col('boundary_layer_height'),
      gustKmh: col('wind_gusts_10m'), weatherCode: wc,
      showers: wc.map(c => (Number.isFinite(c) ? ([80, 81, 82, 85, 86, 95, 96, 99].includes(c) ? 1 : 0) : NaN)),
      snowDepthM: col('snow_depth'), snowfallCm: col('snowfall'),
      profileTempC: THERMO_TEMP_LEVELS.map(p => col(`temperature_${p}hPa`)),
      profileRhPct: THERMO_RH_LEVELS.map(p => col(`relative_humidity_${p}hPa`)),
    };
    // 값이 하나도 없으면(지원하지 않는 모델·기간) 없는 것으로 캐시합니다.
    if (!out.t2mC.some(Number.isFinite) && !out.profileTempC.some(a => a.some(Number.isFinite))) throw new Error('no values');
    setCapped(thermoCache, key, out, MAX_AUX_WEATHER_CACHE);
    writeJsonDiskCache(`thermo_v2_${key}`, out, AUX_WEATHER_DISK_TTL_MS);
    return out;
  } catch (error) {
    // 열역학은 있으면 좋은 재료입니다 — 없다고 하늘을 못 그리지 않습니다(소비자는 예전 상수로 진행).
    if (__DEV__) console.warn('열역학 입력을 받지 못했습니다. 예전 상수로 진행합니다:', error);
    if (forceRefresh && thermoCache.get(key)) return thermoCache.get(key) ?? null;
    if (/no values|empty/.test(String((error as Error)?.message ?? ''))) setCapped(thermoCache, key, null, MAX_AUX_WEATHER_CACHE);
    else setCapped(thermoMiss, key, Date.now(), MAX_AUX_WEATHER_CACHE);
    return null;
  }
};


export function attachThermo(hourly: HourlyCloudData, t: ThermoHourly): void {
  const same = t.time.length === hourly.time.length && t.time.every((x, i) => x === hourly.time[i]);
  const pos = new Map<string, number>();
  if (!same) t.time.forEach((x, i) => pos.set(x, i));
  const pick = (src: number[]): number[] => same ? src : hourly.time.map(x => { const j = pos.get(x); return j === undefined ? NaN : src[j]; });
  hourly.t2mC = pick(t.t2mC); hourly.td2mC = pick(t.td2mC);
  hourly.capeJkg = pick(t.capeJkg); hourly.cinJkg = t.cinJkg ? pick(t.cinJkg) : undefined;
  hourly.freezingLevelM = pick(t.freezingLevelM); hourly.pblM = pick(t.pblM);
  hourly.gustKmh = t.gustKmh ? pick(t.gustKmh) : undefined;
  hourly.showers = t.showers ? pick(t.showers) : undefined; hourly.weatherCode = t.weatherCode ? pick(t.weatherCode) : undefined;
  hourly.profileTempC = t.profileTempC.map(pick);
  hourly.profileRhPct = t.profileRhPct.map(pick);

  const sdM = t.snowDepthM ? pick(t.snowDepthM) : undefined;
  const sfCm = t.snowfallCm ? pick(t.snowfallCm) : undefined;
  hourly.snowDepthCm = computeHourlySnowDepthCm(hourly, sdM, sfCm);
}

const outerThermoCache = new Map<string, SpatialThermoAnchorHourly[] | null>();
const outerThermoMiss = new Map<string, number>();

/**
 * 외곽 8개 열역학 앵커(정방위 4점 100 km + 대각 4점 240 km)의 고도별 기온·습도(10변수 = Open-Meteo 가중치 1.0×)를
 * 단일 FlatBuffers 배치 요청으로 조회합니다. 실패하면 null(기존 관측점 + 국지 감쇠 폴백 유지).
 */
export const fetchOuterThermoAnchors = async (
  lat: number,
  lon: number,
  targetDate: Date = new Date(),
  signal?: AbortSignal,
  nowMs?: number,
  forceRefresh: boolean = false,
): Promise<SpatialThermoAnchorHourly[] | null> => {
  const dateStr = localDateString(targetDate);
  const key = `sthermo_${gridBucket(lat, lon)}_${dateStr}`;
  if (forceRefresh) outerThermoMiss.delete(key);
  else if (outerThermoCache.has(key)) return outerThermoCache.get(key) ?? null;
  if (!forceRefresh) {
    const diskHit = await readJsonDiskCache<SpatialThermoAnchorHourly[]>(`sthermo_v1_${key}`);
    if (diskHit && diskHit.length >= 2) {
      setCapped(outerThermoCache, key, diskHit, MAX_AUX_WEATHER_CACHE);
      return diskHit;
    }
  }
  const missAt = outerThermoMiss.get(key);
  if (!forceRefresh && missAt != null && Date.now() - missAt < FALLBACK_CACHE_TTL_MS) return null;

  const coords = OUTER_THERMO_ANCHORS.map(a => {
    const dest = calculateDestination(lat, lon, a.distKm, a.azDeg);
    const rad = (a.azDeg * Math.PI) / 180;
    return {
      distance: a.distKm,
      azimuthOffset: a.azDeg,
      xKm: a.distKm * Math.sin(rad),
      yKm: a.distKm * Math.cos(rad),
      lat: dest.latitude,
      lon: dest.longitude,
    };
  });
  const lats = coords.map(c => c.lat.toFixed(5)).join(',');
  const lons = coords.map(c => c.lon.toFixed(5)).join(',');
  const vars = OUTER_THERMO_VARS.join(',');
  let src = weatherSourceFor(dateStr, localDateString(new Date(nowMs ?? Date.now())), 'point', { historicalForbidden: isHistoricalForbidden() });
  const urlFor = (sr: WeatherSource) => `${sr.baseUrl}?latitude=${lats}&longitude=${lons}` +
    `&hourly=${vars}&start_date=${dateStr}&end_date=${dateStr}&timezone=auto${sr.modelParam}${FLATBUFFERS_FORMAT_PARAM}`;

  try {
    let response = await fetchWithTimeout(urlFor(src), { signal }, 8000);
    if (response.status === 403 && src.origin.startsWith('historical')) {
      setHistoricalForbidden(true);
      src = archiveFallbackOf(src);
      response = await fetchWithTimeout(urlFor(src), { signal }, 8000);
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { data } = await parseOpenMeteoResponse(response, OUTER_THERMO_VARS, false);
    if (data?.error) throw new Error(data.reason || 'unknown');
    const items: any[] = Array.isArray(data) ? data : (data ? [data] : []);
    if (items.length < 2) throw new Error('empty');
    const out: SpatialThermoAnchorHourly[] = [];
    for (let idx = 0; idx < Math.min(coords.length, items.length); idx++) {
      const h = items[idx]?.hourly;
      const time: string[] = Array.isArray(h?.time) ? h.time : [];
      if (time.length === 0) continue;
      const col = (k: string): number[] => time.map((_, i) => {
        const v = (h[k] as (number | null)[] | undefined)?.[i];
        return typeof v === 'number' && Number.isFinite(v) ? v : NaN;
      });
      const t2mC = col('temperature_2m');
      const rh700 = col('relative_humidity_700hPa');
      if (!t2mC.some(Number.isFinite) && !rh700.some(Number.isFinite)) continue;
      out.push({
        distance: coords[idx].distance,
        azimuthOffset: coords[idx].azimuthOffset,
        xKm: coords[idx].xKm,
        yKm: coords[idx].yKm,
        time,
        t2mC,
        td2mC: col('dew_point_2m'),
        t925C: col('temperature_925hPa'),
        t850C: col('temperature_850hPa'),
        t700C: col('temperature_700hPa'),
        t500C: col('temperature_500hPa'),
        rh925: col('relative_humidity_925hPa'),
        rh850: col('relative_humidity_850hPa'),
        rh700,
        rh500: col('relative_humidity_500hPa'),
      });
    }
    if (out.length < 2) throw new Error('no values');
    setCapped(outerThermoCache, key, out, MAX_AUX_WEATHER_CACHE);
    writeJsonDiskCache(`sthermo_v1_${key}`, out, AUX_WEATHER_DISK_TTL_MS);
    return out;
  } catch (error) {
    if (__DEV__) console.warn('외곽 열역학 앵커를 받지 못했습니다. 관측점 열역학으로 진행합니다:', error);
    if (forceRefresh && outerThermoCache.get(key)) return outerThermoCache.get(key) ?? null;
    if (/no values|empty/.test(String((error as Error)?.message ?? ''))) setCapped(outerThermoCache, key, null, MAX_AUX_WEATHER_CACHE);
    else setCapped(outerThermoMiss, key, Date.now(), MAX_AUX_WEATHER_CACHE);
    return null;
  }
};

export function attachSpatialThermo(hourly: HourlyCloudData, anchors: SpatialThermoAnchorHourly[]): void {
  if (!anchors.length) return;
  hourly.spatialThermo = anchors.map(a => {
    const same = a.time.length === hourly.time.length && a.time.every((x, i) => x === hourly.time[i]);
    if (same) return a;
    const pos = new Map<string, number>();
    a.time.forEach((x, i) => pos.set(x, i));
    const pick = (src: number[]): number[] => hourly.time.map(x => { const j = pos.get(x); return j === undefined ? NaN : src[j]; });
    return {
      ...a,
      time: hourly.time,
      t2mC: pick(a.t2mC),
      td2mC: pick(a.td2mC),
      t925C: pick(a.t925C),
      t850C: pick(a.t850C),
      t700C: pick(a.t700C),
      t500C: pick(a.t500C),
      rh925: pick(a.rh925),
      rh850: pick(a.rh850),
      rh700: pick(a.rh700),
      rh500: pick(a.rh500),
    };
  });
}

const regionAirCache = new Map<string, RegionalAirAnchorHourly[]>();
const regionAirMiss = new Map<string, number>();
/** 둘레 16곳의 대기질 + 시정 · 습도(요청 두 번, 지점 묶음). 대기질만 실패하면 시정 · 습도만으로. 둘 다 없으면 null. */
export const fetchRegionalAir = async (
  lat: number, lon: number, targetDate: Date = new Date(), signal?: AbortSignal, nowMs?: number, forceRefresh = false,
): Promise<RegionalAirAnchorHourly[] | null> => {
  const dateStr = localDateString(targetDate), key = `rair_v2_${gridBucket(lat, lon)}_${dateStr}`;
  if (!forceRefresh) {
    const hit = regionAirCache.get(key) ?? await readJsonDiskCache<RegionalAirAnchorHourly[]>(key);
    if (hit?.length) { setCapped(regionAirCache, key, hit, MAX_AUX_WEATHER_CACHE); return hit; }
    const missAt = regionAirMiss.get(key);
    if (missAt != null && Date.now() - missAt < FALLBACK_CACHE_TTL_MS) return null;
  }
  const coords = REGION_ANCHORS.map(a => { const d = calculateDestination(lat, lon, a.distKm, a.azDeg); return { lat: d.latitude, lon: d.longitude }; });
  const loc = `latitude=${coords.map(c => c.lat.toFixed(4)).join(',')}&longitude=${coords.map(c => c.lon.toFixed(4)).join(',')}`;
  const tail = `&start_date=${dateStr}&end_date=${dateStr}&timezone=auto`;
  const get = async (url: string, vars: readonly string[]) => {
    const r = await fetchWithTimeout(url, { signal }, 8000);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { data } = await parseOpenMeteoResponse(r, vars, false);
    if (data?.error) throw new Error(data.reason || 'unknown');
    return (Array.isArray(data) ? data : [data]) as Parameters<typeof buildRegionalAir>[1];
  };
  try {
    const src = weatherSourceFor(dateStr, localDateString(new Date(nowMs ?? Date.now())), 'point', { historicalForbidden: isHistoricalForbidden() });
    const [air, wx] = await Promise.all([
      get(`https://air-quality-api.open-meteo.com/v1/air-quality?${loc}&hourly=${REGION_AIR_VARS.join(',')}${tail}${FLATBUFFERS_FORMAT_PARAM}`, REGION_AIR_VARS).catch(() => []),
      get(`${src.baseUrl}?${loc}&hourly=${REGION_WX_VARS.join(',')}${tail}${src.modelParam}${FLATBUFFERS_FORMAT_PARAM}`, REGION_WX_VARS),
    ]);
    const out = buildRegionalAir(coords, air, wx);
    if (out.length < 8) throw new Error('empty');
    setCapped(regionAirCache, key, out, MAX_AUX_WEATHER_CACHE);
    if (air.length) writeJsonDiskCache(key, out, AUX_WEATHER_DISK_TTL_MS);
    return out;
  } catch (error) {
    if (__DEV__) console.warn('둘레 대기질 · 시정을 받지 못했습니다. 관측점 값 하나로 진행합니다:', error);
    setCapped(regionAirMiss, key, Date.now(), MAX_AUX_WEATHER_CACHE);
    return regionAirCache.get(key) ?? null;
  }
};

const windCache = new Map<string, LayerWindHourly | null>();
const windMiss = new Map<string, number>();

/**
 * 관측점의 층별 바람을 하루치 받아옵니다.
 *
 * Why 링과 **따로** 요청하는가:
 * 1. 기압면 변수는 모델에 따라 없을 수 있습니다. 링 요청에 끼워 넣으면
 *    변수 하나 때문에 **운량까지 통째로** 실패합니다. 따로 두면 바람만
 *    포기하고 대용 상수로 내려앉습니다.
 * 2. 바람은 하늘 전체에 하나의 이류 벡터로 쓰므로 84개 지점이 필요 없습니다.
 *    한 점이면 충분하고, 그만큼 요청이 가볍습니다.
 *
 * 실패하면 `null` 을 돌려주고 **그 사실을 캐시합니다** — 지원하지 않는
 * 지역/날짜에서 매번 다시 두드리지 않도록.
 */
export const fetchLayerWinds = async (
  lat: number,
  lon: number,
  targetDate: Date = new Date(),
  signal?: AbortSignal,
  nowMs?: number,
  forceRefresh: boolean = false,
): Promise<LayerWindHourly | null> => {
  const dateStr = localDateString(targetDate);
  const key = `wind_${gridBucket(lat, lon)}_${dateStr}`;
  if (forceRefresh) windMiss.delete(key);
  else if (windCache.has(key)) return windCache.get(key) ?? null;
  if (!forceRefresh) {
    const diskHit = await readJsonDiskCache<LayerWindHourly>(`wind_v1_${key}`);
    if (diskHit) {
      setCapped(windCache, key, diskHit, MAX_AUX_WEATHER_CACHE);
      return diskHit;
    }
  }
  const missAt = windMiss.get(key);
  if (!forceRefresh && missAt != null && Date.now() - missAt < FALLBACK_CACHE_TTL_MS) return null;

  // 바람 6 + 시정 1 + 기압면 운량 12 + 지오퍼텐셜 고도 기준면 4 = 23개(기존 37개에서 14개 감축).
  const windVarList = (['low', 'mid', 'high'] as const)
    .flatMap(k => [`wind_speed_${WIND_LEVELS[k]}`, `wind_direction_${WIND_LEVELS[k]}`])
    .concat(['visibility'])
    .concat(PROFILE_COVER_ANCHORS.map(p => `cloud_cover_${p}hPa`))
    .concat(PROFILE_HEIGHT_ANCHORS.map(p => `geopotential_height_${p}hPa`));
  const vars = windVarList.join(',');

  // §163 자료원 해석기 — 관측점 요청은 모델 미지정(best_match) 그대로, base URL 만 forecast / historical / archive.
  let src = weatherSourceFor(dateStr, localDateString(new Date(nowMs ?? Date.now())), 'point', { historicalForbidden: isHistoricalForbidden() });
  const urlFor = (sr: WeatherSource) => `${sr.baseUrl}?latitude=${lat.toFixed(5)}&longitude=${lon.toFixed(5)}` +
    `&hourly=${vars}&start_date=${dateStr}&end_date=${dateStr}&timezone=auto${sr.modelParam}${FLATBUFFERS_FORMAT_PARAM}`;

  try {
    let response = await fetchWithTimeout(urlFor(src), { signal }, 8000);
    if (response.status === 403 && src.origin.startsWith('historical')) {
      setHistoricalForbidden(true);
      src = archiveFallbackOf(src);
      response = await fetchWithTimeout(urlFor(src), { signal }, 8000);
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const tRingJson = perfStart('Weather', 'mainRingJsonParse');
    const { data } = await parseOpenMeteoResponse(response, windVarList, false);
    perfEnd(tRingJson);
    if (data?.error) throw new Error(data.reason || 'unknown');
    const h = data?.hourly;
    const time: string[] = Array.isArray(h?.time) ? h.time : [];
    if (time.length === 0) throw new Error('empty');

    const comps = (k: 'low' | 'mid' | 'high') => {
      const sp = h[`wind_speed_${WIND_LEVELS[k]}`];
      const dir = h[`wind_direction_${WIND_LEVELS[k]}`];
      if (!Array.isArray(sp) || !Array.isArray(dir)) return null;
      const u = new Array<number>(time.length);
      const v = new Array<number>(time.length);
      for (let i = 0; i < time.length; i++) {
        const speed = sp[i];
        const from = dir[i];
        if (speed == null || from == null) { u[i] = 0; v[i] = 0; continue; }
        // 기상 방위는 **불어오는 쪽**입니다. 이류 벡터는 그 반대이므로
        // 180°를 돌려 (동, 북) 성분으로 바꿉니다.
        const rad = ((from + 180) * Math.PI) / 180;
        u[i] = speed * Math.sin(rad);
        v[i] = speed * Math.cos(rad);
      }
      return { u, v };
    };

    const cl = comps('low'), cm = comps('mid'), ch = comps('high');
    if (!cl || !cm || !ch) throw new Error('missing level');

    const out: LayerWindHourly = {
      time,
      windULow: cl.u, windVLow: cl.v,
      windUMid: cm.u, windVMid: cm.v,
      windUHigh: ch.u, windVHigh: ch.v,
    };
    // 시정은 없어도 바람은 살립니다 — 있을 때만 싣습니다.
    if (Array.isArray(h.visibility) && h.visibility.some((v: unknown) => v != null)) {
      out.visibility = h.visibility;
    }

    // 단면에서 시각마다 층 높이를 뽑습니다. 조회를 생략한 사잇값 기압면은 정역학 ln(p) 선형 보간으로 먼저 채웁니다.
    if (PROFILE_LEVELS.some(p => Array.isArray(h[`cloud_cover_${p}hPa`]))) {
      fillMissingPressureLevelsLnP(h, PROFILE_LEVELS, 'geopotential_height', time.length);
      fillMissingPressureLevelsLnP(h, PROFILE_LEVELS, 'cloud_cover', time.length);
      const lo: number[] = [], mi: number[] = [], hi: number[] = [];
      // 덱 밑면·윗면. 저층이 빈 시각은 NaN — 보간이 NaN 을 퍼뜨리므로
      // 소비자는 Number.isFinite 로 거릅니다(null 은 배열 보간이 못 받음).
      const db: number[] = [], dt: number[] = [];
      for (let i = 0; i < time.length; i++) {
        const prof = extractProfile(h, i);
        const a = layerAltitudes(prof);
        lo.push(a.lowKm); mi.push(a.midKm); hi.push(a.highKm);
        const d = lowDeck(prof);
        db.push(d ? d.baseKm : NaN); dt.push(d ? d.topKm : NaN);
      }
      out.layerAltLowKm = lo; out.layerAltMidKm = mi; out.layerAltHighKm = hi;
      out.lowDeckBaseKm = db; out.lowDeckTopKm = dt;
      const col = (key: string) => time.map((_, i) => {
        const v = (h[key] as (number | null)[] | undefined)?.[i];
        return v == null || !Number.isFinite(v) ? NaN : v;
      });
      out.profileHeightM = PROFILE_LEVELS.map(p => col(`geopotential_height_${p}hPa`));
      out.profileCoverPct = PROFILE_LEVELS.map(p => col(`cloud_cover_${p}hPa`));
    }
    setCapped(windCache, key, out, MAX_AUX_WEATHER_CACHE);
    writeJsonDiskCache(`wind_v1_${key}`, out, AUX_WEATHER_DISK_TTL_MS);
    return out;
  } catch (error) {
    // 바람은 있으면 좋은 재료입니다 — 없다고 하늘을 못 그리지 않습니다.
    console.warn('층별 바람을 받지 못했습니다. 대용 상수로 진행합니다:', error);
    if (forceRefresh && windCache.get(key)) return windCache.get(key) ?? null;
    if (/missing level|empty/.test(String((error as Error)?.message ?? ''))) setCapped(windCache, key, null, MAX_AUX_WEATHER_CACHE);
    else setCapped(windMiss, key, Date.now(), MAX_AUX_WEATHER_CACHE);
    return null;
  }
};

/**
 * 바람 시계열을 운량 시계열의 **시각 축에 맞춰** 붙입니다.
 *
 * 두 요청은 같은 날짜·같은 `timezone=auto` 라 보통 시각이 그대로 겹치지만,
 * 모델이 다르면 시간 수가 어긋날 수 있습니다. 길이가 같을 때만 그대로 쓰고,
 * 다르면 시각 문자열로 맞춥니다. 못 맞춘 시각은 0(무풍)이 아니라
 * **가장 가까운 앞 시각**을 물려받습니다.
 */
function attachLayerWinds(hourly: HourlyCloudData, w: LayerWindHourly): void {
  const keys = ['windULow', 'windVLow', 'windUMid', 'windVMid', 'windUHigh', 'windVHigh'] as const;
  // 층 높이도 이 요청에 얹혀 옵니다. 시각 축이 그대로 겹칠 때만 씁니다 —
  // 어긋난 채로 붙이면 엉뚱한 시각의 높이가 들어갑니다.
  if (w.layerAltLowKm && w.time.length === hourly.time.length) {
    hourly.layerAltLowKm = w.layerAltLowKm;
    hourly.layerAltMidKm = w.layerAltMidKm;
    hourly.layerAltHighKm = w.layerAltHighKm;
    hourly.lowDeckBaseKm = w.lowDeckBaseKm;
    hourly.lowDeckTopKm = w.lowDeckTopKm;
    hourly.profileHeightM = w.profileHeightM;
    hourly.profileCoverPct = w.profileCoverPct;
  }
  // 시정은 이 요청에 얹혀 옵니다(LayerWindHourly.visibility 주석). 큰 요청이
  // 이미 시정을 받았으면 덮지 않습니다 — 아카이브 경로가 그렇습니다.
  if (w.visibility && !hourly.visibility) {
    if (w.time.length === hourly.time.length) {
      hourly.visibility = w.visibility;
    } else {
      const at = new Map<string, number>();
      w.time.forEach((t, i) => at.set(t, i));
      hourly.visibility = hourly.time.map(t => {
        const j = at.get(t);
        return j !== undefined ? w.visibility![j] : 10000;
      });
    }
  }
  if (w.time.length === hourly.time.length) {
    for (const k of keys) hourly[k] = w[k];
    return;
  }
  const pos = new Map<string, number>();
  w.time.forEach((t, i) => pos.set(t, i));
  for (const k of keys) {
    const src = w[k];
    const dst = new Array<number>(hourly.time.length);
    let last = 0;
    for (let i = 0; i < hourly.time.length; i++) {
      const j = pos.get(hourly.time[i]);
      if (j !== undefined && src[j] != null) last = src[j];
      dst[i] = last;
    }
    hourly[k] = dst;
  }
}

/**
 * 하루치 날씨를 **360° 전 방위**로 한 번에 받아옵니다.
 *
 * Why 팬이 아니라 링인가:
 * 예전 `fetchSunsetWeather`(§166 에서 지움)의 팬은 **태양 방위 중심**이라 캐시 키에 방위 버킷이
 * 들어갔습니다. 시간을 옮기면 태양 방위가 30° 버킷을 넘어가고, 그때마다
 * 캐시 미스 → 재요청입니다. 하루를 스크럽하면 방위가 180° 넘게 도니
 * 같은 날 같은 장소인데도 6번 이상 새로 받습니다. "날씨를 매번 받아온다"의
 * 정체가 이것입니다.
 *
 * 링은 방위에 의존하지 않으므로 **(위경도, 날짜)당 한 번**이면 끝입니다.
 * 덤으로 품질도 올라갑니다 — 팬은 ±20°만 실측이라 나머지 하늘은
 * 관측점 값 + 노이즈로 메웠는데(신뢰도 0), 링은 전 방위가 실측입니다.
 *
 * 반환 `azimuthOffset`은 **절대 방위**(-180~180)입니다. 그래서
 * `new WeatherFan(samples, 0)` 으로 감싸면 됩니다 (중심 0 = 북).
 */
export const fetchDayWeatherRing = async (
  lat: number,
  lon: number,
  targetDate: Date = new Date(),
  forceRefresh: boolean = false,
  signal?: AbortSignal,
  /** 테스트 주입용 '지금'(ms). 자료원 해석(§163)에만 쓰입니다. */
  nowMs?: number
): Promise<CloudPathData[]> => {
  const targetDateStr = localDateString(targetDate);
  // ⚠ 예전에는 `lat.toFixed(3)` — **111m** 였습니다. §68 에서 일몰 날씨 키를,
  //   §77 에서 스토어 키를 격자 크기로 고쳤는데 **고리만 남아 있었습니다.**
  //   같은 부류의 세 번째 자리입니다. 111m 움직일 때마다 139KB 를 다시 받습니다.
  const cacheKey = ringCacheKey(lat, lon, targetDateStr);
  if (forceRefresh) {
    const wAlias = cacheKey.replace(/^ring_/, 'w_');
    MEM_RING_CACHE.delete(cacheKey);
    MEM_RING_CACHE.delete(wAlias);
    ringCache.delete(cacheKey);
    ringCache.delete(wAlias);
    INFLIGHT_REQUESTS.delete(cacheKey);
  } else {
    const cachedEntry = MEM_RING_CACHE.get(cacheKey) || MEM_RING_CACHE.get(cacheKey.replace(/^ring_/, 'w_'));
    if (cachedEntry) {
      const isFallback = Boolean(cachedEntry.data?.[0]?.isFallback);
      const ttl = isFallback ? FALLBACK_CACHE_TTL_MS : CACHE_TTL_MS;
      if (Date.now() - cachedEntry.time < ttl) {
        if (__DEV__) console.log(`[WeatherAPI] Ring cache hit for ${cacheKey} (fallback: ${isFallback})`);
        return cachedEntry.data;
      }
    }

    const fallbackData = ringFallbackFinder?.(lat, lon, targetDateStr);
    if (fallbackData && fallbackData.length > 0 && !fallbackData[0]?.isFallback) {
      if (__DEV__) console.log(`[WeatherAPI] Fallback store cache hit for ${cacheKey}`);
      setCapped(ringCache, cacheKey, fallbackData, MAX_RING_MEM_CACHE);
      setCapped(MEM_RING_CACHE, cacheKey, { data: fallbackData, time: Date.now() }, MAX_RING_MEM_CACHE);
      return fallbackData;
    }

    if (INFLIGHT_REQUESTS.has(cacheKey)) {
      if (__DEV__) console.log(`[WeatherAPI] Joining inflight ring request for ${cacheKey}`);
      return INFLIGHT_REQUESTS.get(cacheKey)!;
    }
  }

  const ringPromise = (async () => {
    if (!forceRefresh) {
      const r2Ring = await tryFetchWx1WeatherRing(lat, lon, targetDateStr, signal).catch(() => null);
      if (r2Ring && r2Ring.length > 0) {
        if (__DEV__) console.log(`[WeatherAPI] WX1 R2 tile hit for ${cacheKey} (points=${r2Ring.length})`);
        setCapped(ringCache, cacheKey, r2Ring, MAX_RING_MEM_CACHE);
        setCapped(MEM_RING_CACHE, cacheKey, { data: r2Ring, time: Date.now() }, MAX_RING_MEM_CACHE);
        persistRing(cacheKey, lat, lon, r2Ring);
        INFLIGHT_REQUESTS.delete(cacheKey);
        return r2Ring;
      }
    }

    // 1) 출력용 전체 가상 격자(관측점 1 + 5개 고리 × 8방위 = 41점)와 실제 API 조회용 체스판 부분집합(27점)을 분리합니다.
    const virtualPoints: { dist: number; az: number; lat: number; lon: number }[] = [
      { dist: 0, az: 0, lat, lon },
    ];
    const queryPoints: { dist: number; az: number; lat: number; lon: number }[] = [
      { dist: 0, az: 0, lat, lon },
    ];
    for (const ring of RING) {
      for (const az of ring.azimuths) {
        const dest = calculateDestination(lat, lon, ring.dist, az);
        virtualPoints.push({ dist: ring.dist, az, lat: dest.latitude, lon: dest.longitude });
        if (ring.queryAzimuths.includes(az)) {
          queryPoints.push({ dist: ring.dist, az, lat: dest.latitude, lon: dest.longitude });
        }
      }
    }

    const uniquePoints: { lat: number; lon: number; key: string }[] = [];
    const seen = new Map<string, number>();
    const keyOf = (la: number, lo: number) => `${la.toFixed(4)},${lo.toFixed(4)}`;
    const queryIdxOf: number[] = queryPoints.map(qp => {
      const k = keyOf(qp.lat, qp.lon);
      let i = seen.get(k);
      if (i === undefined) {
        i = uniquePoints.length;
        seen.set(k, i);
        uniquePoints.push({ lat: qp.lat, lon: qp.lon, key: k });
      }
      return i;
    });

    const obsPt = uniquePoints[0];
    const outerPoints = uniquePoints.slice(1);
    const outerLats = outerPoints.map(p => p.lat.toFixed(5)).join(',');
    const outerLons = outerPoints.map(p => p.lon.toFixed(5)).join(',');

    // §163 자료원 해석기(RULER-source §2): 달력 날짜 차로 forecast / historical / archive 를 가르고(하루는 한 자료원),
    // 보관 API 가 403 이면 세션 동안 기억하고 archive 로 후퇴합니다. 429 는 기억하지 않고 아래 기존 갈래로 갑니다.
    const todayStr = localDateString(new Date(nowMs ?? Date.now()));
    let src = weatherSourceFor(targetDateStr, todayStr, 'ring', { historicalForbidden: isHistoricalForbidden() });

    // 관측점(1점)은 전체 10개 변수, 외곽 26점은 실제로 쓰는 운량 4개 변수만 FlatBuffers 바이너리로 요청해
    // 전송량·파싱·블렌딩 부하를 대폭 줄이고 Open-Meteo 호출 가중치도 절감합니다(4×2=8 ≤ 10 → 1.0배).
    const obsArchiveVars = ['cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'visibility', 'relative_humidity_2m', 'pressure_msl', 'direct_normal_irradiance', 'shortwave_radiation', 'precipitation'];
    const obsForecastVars = ['cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'relative_humidity_2m', 'pressure_msl', 'direct_normal_irradiance', 'shortwave_radiation', 'total_column_integrated_water_vapour', 'precipitation'];
    const outerVars = ['cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high'];
    const obsUrlFor = (sr: WeatherSource) => isArchiveOrigin(sr.origin)
      ? `${sr.baseUrl}?latitude=${obsPt.lat.toFixed(5)}&longitude=${obsPt.lon.toFixed(5)}&hourly=${obsArchiveVars.join(',')}&start_date=${targetDateStr}&end_date=${targetDateStr}&timezone=auto${FLATBUFFERS_FORMAT_PARAM}`
      : `${sr.baseUrl}?latitude=${obsPt.lat.toFixed(5)}&longitude=${obsPt.lon.toFixed(5)}&hourly=${obsForecastVars.join(',')}&start_date=${targetDateStr}&end_date=${targetDateStr}&timezone=auto${sr.modelParam}${FLATBUFFERS_FORMAT_PARAM}`;
    const outerRingUrlFor = (sr: WeatherSource) => `${sr.baseUrl}?latitude=${outerLats}&longitude=${outerLons}&hourly=${outerVars.join(',')}&start_date=${targetDateStr}&end_date=${targetDateStr}&timezone=auto${isArchiveOrigin(sr.origin) ? '' : sr.modelParam}${FLATBUFFERS_FORMAT_PARAM}`;

    const attemptFetchWith403Fallback = async (
      urlBuilder: (sr: WeatherSource) => string,
      sr: WeatherSource,
      timeoutMs: number,
    ): Promise<{ res: Response; usedSrc: WeatherSource }> => {
      let res = await fetchWithTimeout(urlBuilder(sr), { signal }, timeoutMs);
      if (res.status === 403 && sr.origin.startsWith('historical')) {
        setHistoricalForbidden(true);
        sr = archiveFallbackOf(sr);
        res = await fetchWithTimeout(urlBuilder(sr), { signal }, timeoutMs);
      }
      return { res, usedSrc: sr };
    };

    const fetchWithIconFallback = async (
      urlBuilder: (sr: WeatherSource) => string,
      initSrc: WeatherSource,
      label: string,
    ): Promise<{ res: Response; usedSrc: WeatherSource }> => {
      try {
        const first = await attemptFetchWith403Fallback(urlBuilder, initSrc, 10000);
        if (first.res.status >= 500) throw new Error(`HTTP_ERROR: ${first.res.status}`);
        return first;
      } catch (firstErr: any) {
        if (signal?.aborted) throw firstErr;
        if (firstErr?.message?.startsWith('HTTP_ERROR:') && !/^HTTP_ERROR: 5\d\d/.test(firstErr.message)) {
          throw firstErr;
        }
        console.warn(`[WeatherAPI] ${label} 1차 수신 지연/오류, 경량 폴백 재시도: ${firstErr?.name || ''} ${firstErr?.message || firstErr}`);
        await sleep(300);
        if (signal?.aborted) throw firstErr;
        const fallbackSrc = (!isArchiveOrigin(initSrc.origin) && initSrc.modelParam && initSrc.modelParam !== ICON_ONLY_PARAM)
          ? { ...initSrc, modelParam: ICON_ONLY_PARAM }
          : initSrc;
        return await attemptFetchWith403Fallback(urlBuilder, fallbackSrc, 16000);
      }
    };

    setVolumetricStatus({ weatherProgress: 0.08 });
    const tMainRing = perfStart('Weather', `mainRingFetch(${targetDateStr})`);
    // 관측점 1점(10변수) + 외곽 26점(운량 4변수) + 보조 API 4종을 모두 병렬로 시작해 대기 시간을 최소화합니다.
    const tAux = perfStart('Weather', 'auxApis(winds+air+thermo+sat)');
    let auxDone = 0;
    let mainRingDone = false;
    const stepAux = <T>(p: Promise<T>): Promise<T> =>
      p.finally(() => {
        auxDone++;
        const base = mainRingDone ? 0.46 : 0.10;
        setVolumetricStatus({ weatherProgress: Math.min(0.94, base + auxDone * 0.10) });
      });
    const auxPromise = Promise.all([
      stepAux(fetchLayerWinds(lat, lon, targetDate, signal, nowMs, forceRefresh).catch(() => null)),
      stepAux(fetchAirQuality(lat, lon, targetDate, signal, forceRefresh).catch(() => null)),
      stepAux(fetchThermoProfile(lat, lon, targetDate, signal, nowMs, forceRefresh).catch(() => null)),
      stepAux(fetchSatelliteIrradiance(lat, lon, targetDate, signal, forceRefresh).catch(() => null)),
      stepAux(fetchOuterThermoAnchors(lat, lon, targetDate, signal, nowMs, forceRefresh).catch(() => null)),
      stepAux(fetchRegionalAir(lat, lon, targetDate, signal, nowMs, forceRefresh).catch(() => null)),
    ]);

    const [obsFetched, outerFetched] = await Promise.all([
      fetchWithIconFallback(obsUrlFor, src, '관측점'),
      outerPoints.length > 0 ? fetchWithIconFallback(outerRingUrlFor, src, '외곽링') : Promise.resolve(null),
    ]);
    src = obsFetched.usedSrc;
    const obsResponse = obsFetched.res;
    const outerResponse = outerFetched?.res ?? null;
    perfEnd(tMainRing, `obs=${obsResponse.status},outer=${outerResponse?.status ?? 0}`);

    const handleRateLimit = (): CloudPathData[] => {
      const stale = staleRealRing(cacheKey, lat, lon, targetDateStr);
      if (stale) { INFLIGHT_REQUESTS.delete(cacheKey); return stale; }
      console.warn(`[WeatherAPI] fetchCloudRing 429 rate limit. Using synthetic clear sky fallback.`);
      const ringFallback = createClearSkyFallback(virtualPoints.map(vp => ({ dist: vp.dist, azimuthOffset: vp.az })), targetDate, 'standard');
      setCapped(MEM_RING_CACHE, cacheKey, { data: ringFallback, time: Date.now() }, MAX_RING_MEM_CACHE);
      INFLIGHT_REQUESTS.delete(cacheKey);
      return ringFallback;
    };

    if (obsResponse.status === 429 || outerResponse?.status === 429) {
      return handleRateLimit();
    }
    if (!obsResponse.ok) {
      throw new Error(`HTTP_ERROR: 날씨 데이터를 가져오지 못했습니다. (${obsResponse.status})`);
    }
    if (outerResponse && !outerResponse.ok) {
      throw new Error(`HTTP_ERROR: 날씨 데이터를 가져오지 못했습니다. (${outerResponse.status})`);
    }

    const tRingJson = perfStart('Weather', 'mainRingJsonParse');
    setVolumetricStatus({ weatherProgress: Math.max(0.36, 0.10 + auxDone * 0.10) });
    const [obsParsed, outerParsed] = await Promise.all([
      parseOpenMeteoResponse(obsResponse, isArchiveOrigin(src.origin) ? obsArchiveVars : obsForecastVars, true),
      outerResponse ? parseOpenMeteoResponse(outerResponse, outerVars, false) : Promise.resolve({ data: [], preBlended: true }),
    ]);
    const obsData = obsParsed.data;
    const outerData = outerParsed.data;
    perfEnd(tRingJson);
    mainRingDone = true;
    setVolumetricStatus({ weatherProgress: Math.min(0.94, 0.46 + auxDone * 0.10) });

    const isRateErr = (d: any) => d?.error && d?.reason && (d.reason.includes('limit reached') || d.reason.includes('Hourly limit') || d.reason.includes('Minutely usage'));
    if (isRateErr(obsData) || isRateErr(outerData)) {
      return handleRateLimit();
    }
    if (obsData?.error) throw new Error(`HTTP_ERROR: ${obsData.reason || 'Unknown'}`);
    if (outerData?.error) throw new Error(`HTTP_ERROR: ${outerData.reason || 'Unknown'}`);

    const [winds, air, thermo, satIrr, outerThermo, regionAir] = await auxPromise;
    perfEnd(tAux);
    setVolumetricStatus({ weatherProgress: 0.98 });
    const tBuildRing = perfStart('Weather', 'ringBuild+Blend');
    const observerRaw = Array.isArray(obsData) ? obsData[0] : obsData;
    const obsUtcOffsetSeconds = typeof observerRaw?.utc_offset_seconds === 'number' && Number.isFinite(observerRaw.utc_offset_seconds)
      ? observerRaw.utc_offset_seconds
      : undefined;
    const outerResults = Array.isArray(outerData) ? outerData : (outerData ? [outerData] : []);
    const results = [observerRaw, ...outerResults];
    setLastRawWeather({
      fetchedAt: Date.now(),
      latitude: lat,
      longitude: lon,
      targetDate: targetDateStr,
      sourceUrl: obsUrlFor(src),
      mainForecast: observerRaw,
      winds,
      airQuality: air,
      thermo,
    });

    // 실제 조회한 27개 지점의 시계열을 파싱합니다. 동일한 시각 축(time)은 첫 지점에서 1회만 epoch ms 로 변환해 공유합니다.
    let sharedTime: string[] | null = null;
    let sharedTimeMs: number[] | null = null;
    const queriedHourly = new Map<string, HourlyCloudData>();
    queryPoints.forEach((qp, qi) => {
      const res = results[queryIdxOf[qi]];
      const isObs = qp.dist === 0;
      const alreadyBlended = isObs ? obsParsed.preBlended : outerParsed.preBlended;
      const rh = (alreadyBlended ? res?.hourly : blendHourly(res?.hourly, isObs)) as any;
      const time: string[] = rh?.time ?? [];
      let timeMs: number[];
      if (sharedTime && sharedTimeMs && time.length === sharedTime.length && (time.length === 0 || (time[0] === sharedTime[0] && time[time.length - 1] === sharedTime[sharedTime.length - 1]))) {
        timeMs = sharedTimeMs;
      } else {
        timeMs = new Array<number>(time.length);
        for (let i = 0; i < time.length; i++) timeMs[i] = new Date(time[i]).getTime();
        if (!sharedTime && time.length > 0) {
          sharedTime = time;
          sharedTimeMs = timeMs;
        }
      }
      const fill = (a: any) => (Array.isArray(a) && a.length ? a : Array(Math.max(1, time.length)).fill(0));
      const hourly: HourlyCloudData = {
        time: sharedTime && timeMs === sharedTimeMs ? sharedTime : time,
        timeMs,
        low: fill(rh?.cloud_cover_low),
        mid: fill(rh?.cloud_cover_mid),
        high: fill(rh?.cloud_cover_high),
        total: Array.isArray(rh?.cloud_cover) ? rh.cloud_cover : undefined,
      };
      if (isObs) {
        if (Array.isArray(rh?.cloud_cover_low_spread)) hourly.spreadLow = rh.cloud_cover_low_spread;
        if (Array.isArray(rh?.cloud_cover_mid_spread)) hourly.spreadMid = rh.cloud_cover_mid_spread;
        if (Array.isArray(rh?.cloud_cover_high_spread)) hourly.spreadHigh = rh.cloud_cover_high_spread;
        hourly.directNormalIrradiance = rh?.direct_normal_irradiance;
        // 예보 전천 일사(GHI, 직전 한 시간 평균) — 위성 관측이 없는 시각(미래)의 흐린 날 덱 두께를 맞춥니다(liveScene `deckTauFromGhi`).
        if (Array.isArray(rh?.shortwave_radiation)) hourly.shortwaveRadiation = rh.shortwave_radiation;
        hourly.totalColumnWaterVapour = rh?.total_column_integrated_water_vapour;
        hourly.precipitation = rh?.precipitation;
        if (Array.isArray(rh?.visibility)) hourly.visibility = rh.visibility;
        if (Array.isArray(rh?.relative_humidity_2m)) hourly.humidity = rh.relative_humidity_2m;
        if (Array.isArray(rh?.pressure_msl)) hourly.pressureMsl = rh.pressure_msl;
        if (winds) attachLayerWinds(hourly, winds);
        if (thermo) attachThermo(hourly, thermo);
        if (air) attachAirQuality(hourly, air);
        if (satIrr) attachSatelliteIrradiance(hourly, satIrr);
        if (outerThermo) attachSpatialThermo(hourly, outerThermo);
        if (regionAir) attachRegionalAir(hourly, regionAir);
      }
      queriedHourly.set(`${qp.dist}:${qp.az}`, hourly);
    });

    const obsH = queriedHourly.get('0:0')!;
    reconcileEnsembleCloudConflict(obsH, queriedHourly);
    const blendSeries = (
      a: number[] | undefined,
      b: number[] | undefined,
      inner: number[] | undefined,
      outer: number[] | undefined,
      rFrac: number,
      wRad: number,
    ): number[] | undefined => {
      if (!a || !b) return a ?? b;
      const n = a.length;
      const res = new Array<number>(n);
      const wAng = 1 - wRad;
      for (let t = 0; t < n; t++) {
        const hAvg = 0.5 * ((a[t] ?? 0) + (b[t] ?? 0));
        if (inner && outer && inner[t] != null && outer[t] != null) {
          const rAvg = inner[t] + (outer[t] - inner[t]) * rFrac;
          res[t] = Math.round((wAng * hAvg + wRad * rAvg) * 10) / 10;
        } else if (inner && inner[t] != null) {
          res[t] = Math.round((wAng * hAvg + wRad * inner[t]) * 10) / 10;
        } else {
          res[t] = Math.round(hAvg * 10) / 10;
        }
      }
      return res;
    };

    const out: CloudPathData[] = virtualPoints.map((vp) => {
      const direct = queriedHourly.get(`${vp.dist}:${vp.az}`);
      if (direct) {
        return {
          distance: vp.dist,
          azimuthOffset: vp.az,
          hourly: direct,
          source: 'standard' as const,
          origin: src.origin,
          ...(vp.dist === 0 && obsUtcOffsetSeconds !== undefined ? { utcOffsetSeconds: obsUtcOffsetSeconds } : {}),
        };
      }
      const rIdx = RING.findIndex(r => r.dist === vp.dist);
      const k = RING_AZIMUTHS_OCT.indexOf(vp.az);
      const azL = RING_AZIMUTHS_OCT[(k + 7) % 8];
      const azR = RING_AZIMUTHS_OCT[(k + 1) % 8];
      const hL = queriedHourly.get(`${vp.dist}:${azL}`) ?? obsH;
      const hR = queriedHourly.get(`${vp.dist}:${azR}`) ?? obsH;
      const dInner = rIdx > 0 ? RING[rIdx - 1].dist : 0;
      const hInner = rIdx > 0 ? (queriedHourly.get(`${dInner}:${vp.az}`) ?? obsH) : obsH;
      const dOuter = rIdx + 1 < RING.length ? RING[rIdx + 1].dist : vp.dist;
      const hOuter = rIdx + 1 < RING.length ? queriedHourly.get(`${dOuter}:${vp.az}`) : undefined;
      const rFrac = dOuter > dInner ? (vp.dist - dInner) / (dOuter - dInner) : 0;
      const wRad = hOuter ? 0.35 : 0.2;
      const hourly: HourlyCloudData = {
        time: obsH.time,
        timeMs: obsH.timeMs,
        low: blendSeries(hL.low, hR.low, hInner.low, hOuter?.low, rFrac, wRad)!,
        mid: blendSeries(hL.mid, hR.mid, hInner.mid, hOuter?.mid, rFrac, wRad)!,
        high: blendSeries(hL.high, hR.high, hInner.high, hOuter?.high, rFrac, wRad)!,
        total: obsH.total ? blendSeries(hL.total, hR.total, hInner.total, hOuter?.total, rFrac, wRad) : undefined,
      };
      return { distance: vp.dist, azimuthOffset: vp.az, hourly, source: 'standard' as const, origin: src.origin };
    });

    for (const p of out.filter(p => p.azimuthOffset === 180)) {
      out.push({ ...p, azimuthOffset: -180 });
    }
    perfEnd(tBuildRing, `points=${out.length}`);

    setCapped(ringCache, cacheKey, out, MAX_RING_MEM_CACHE);
    setCapped(MEM_RING_CACHE, cacheKey, { data: out, time: Date.now() }, MAX_RING_MEM_CACHE);
    // ⚠ **진짜 자료일 때만** 디스크에 남깁니다. 위쪽 한도 초과 갈래의
    //   맑은하늘 대용값은 지어낸 것이라 저장하면 안 됩니다 — 저장하면
    //   다음 실행이 그걸 "받아 둔 고리" 로 믿습니다.
    persistRing(cacheKey, lat, lon, out);
    INFLIGHT_REQUESTS.delete(cacheKey);
    return out;
  })();

  INFLIGHT_REQUESTS.set(cacheKey, ringPromise);
  try {
    return await ringPromise;
  } catch (err) {
    INFLIGHT_REQUESTS.delete(cacheKey);
    throw err;
  }
};

export { getInterpolatedWeather, getForecastWeather, bracketIndex } from './weatherInterp';


export { fetchTerrainProfile, fetchWeatherCanary } from './weatherTerrain';
export type { TerrainData } from './terrainData';
