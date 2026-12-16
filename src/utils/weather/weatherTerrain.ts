/** 지형 스카이라인 · 카나리아 — weather.ts 에서 분리. */
import { findPresetTerrain } from '../terrain/presetTerrains';
import { EARTH_RADIUS_EFFECTIVE_M, TERRAIN_CURVATURE_MODEL } from '../earth';
import { BLEND_MODELS_PARAM, blendHourly } from './modelBlend';
import { CANARY_VARIABLE } from '../cache/cachePolicy';
import { localDateString } from '../localDate';
import { perfStart, perfEnd } from '../perf/perfTrace';
import { fetchWithTimeout } from './weatherFetch';
import { calculateDestination } from './weatherGeo';

/**
 * 지구 반지름 (m). `TerrainRing.seaHorizonDipDeg` 와 **같은 값**이어야 합니다.
 *
 * `createTerrainBands` 는 `raw > -dipDeg` 로 "산인가 물인가"를 가릅니다.
 * 그 판정이 성립하려면 지형각과 수평선이 **같은 지구**를 써야 합니다 —
 * 곡률이 빠지면 40km 의 해수면이 -0.043° 로 읽혀 수평선(-0.176°)보다 위에
 * 뜨고, 그러면 바다가 산으로 오인돼 수면 위에 회색 띠가 남습니다.
 * (44절에서 지면과 구름이 서로 다른 지평선을 써서 띠가 벌어진 적이 있습니다.)
 */

import type { TerrainData } from './terrainData';
export type { TerrainData };

const terrainCache = new Map<string, TerrainData>();

/**
 * Fetches a panoramic skyline by sampling multiple azimuths around the target.
 */
const fetchTerrainProfileImpl = async (
  lat: number, 
  lon: number, 
  minAz: number, 
  maxAz: number,
  onProgress?: (msg: string) => void
): Promise<TerrainData> => {
  const cacheKey = `${lat.toFixed(3)},${lon.toFixed(3)},${minAz},${maxAz}`;
  if (terrainCache.has(cacheKey)) {
    return terrainCache.get(cacheKey)!;
  }

  const preset = findPresetTerrain(lat, lon);
  if (preset) {
    terrainCache.set(cacheKey, preset);
    return preset;
  }

  const SAMPLES = 31; // Optimized from 61 to query within Open-Meteo's 100 coordinates limit in a single request.
  const DISTANCES = [5, 15, 40]; 
  
  const range = maxAz - minAz;
  const azimuths = Array.from({ length: SAMPLES }, (_, i) => 
    (minAz + (i * range) / (SAMPLES - 1) + 360) % 360
  );

  const points: { lat: number; lon: number; dist: number; az: number }[] = [];
  
  // 1. 관측자 본인(거리 0)을 첫 번째로 포함시켜 단일 호출로 통합
  points.push({ lat, lon, dist: 0, az: 0 });

  azimuths.forEach(az => {
    DISTANCES.forEach(dist => {
      const dest = calculateDestination(lat, lon, dist, az);
      points.push({ lat: dest.latitude, lon: dest.longitude, dist, az });
    });
  });

  const startTime = Date.now();
  if (__DEV__) {
    console.log(`[TerrainAPI] Fetching terrain elevation profile for lat=${lat.toFixed(4)}, lon=${lon.toFixed(4)} (Samples: ${SAMPLES})`);
  }

  try {
    onProgress?.(`Analyzing Terrain Data...`);
    
    const lats = points.map(p => p.lat.toFixed(5)).join(',');
    const lons = points.map(p => p.lon.toFixed(5)).join(',');
    const url = `https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`;
    
    if (__DEV__) {
      console.log(`[TerrainAPI] Request URL: ${url}`);
    }
    
    let results: number[] = [];

    // Open-Meteo Elevation API (단일 요청 배치)
    try {
      const response = await fetchWithTimeout(url, {}, 6000);
      if (response.status === 429) {
        if (__DEV__) console.warn('[TerrainAPI] Open-Meteo elevation rate limited (429). Using flat horizon fallback immediately.');
      } else if (response.ok) {
        const tRingJson = perfStart('Weather', 'mainRingJsonParse');
        const data = await response.json();
        perfEnd(tRingJson);
        if (data && Array.isArray(data.elevation) && data.elevation.length === points.length) {
          results = data.elevation;
        }
      }
    } catch (e: any) {
      if (__DEV__) console.warn('[TerrainAPI] Open-Meteo elevation fetch failed:', e?.message);
    }

    if (results.length !== points.length) {
      if (__DEV__) console.log('[TerrainAPI] Using immediate flat horizon fallback.');
      return {
        panoramicAngles: Array(SAMPLES).fill(0), farAngles: Array(SAMPLES).fill(0),
        bandAngles: DISTANCES.map(() => Array(SAMPLES).fill(0)),
        waterFrac: Array(SAMPLES).fill(0),
        bandDistancesKm: DISTANCES.slice(),
        minAz, maxAz, observerElevation: 0,
        elevations: [],
        isFallback: true,
      };
    }

    const duration = Date.now() - startTime;
    if (__DEV__) {
      console.log(`[TerrainAPI] Successfully fetched ${results.length} terrain elevation points in ${duration}ms`);
    }

    // 0번째 결과가 바로 첫 머리에 끼워넣은 관측자의 고도(observerElevation)
    const observerElev = results[0] || 0;
    
    // 1번째 결과부터 실제 샘플링 지형 데이터
    const terrainPoints = results.slice(1);

    const panoramicAngles: number[] = [];
    const farAngles: number[] = [];
    // 거리대별 지형각. 예전에는 세 거리를 최댓값으로 뭉개 버려서 "가까운 능선
    // 뒤에 먼 능선"이라는 정보가 사라졌습니다. 이미 계산하는 값이므로 그대로
    // 내보냅니다 — 거리별 대기 투시(docs/GROUND_PLAN.md 3단계)에 씁니다.
    // 모양: [거리대][방위]  (기존 두 배열은 호환을 위해 그대로 둡니다)
    const bandAngles: number[][] = DISTANCES.map(() => []);
    // 바다 판정. Open-Meteo elevation API는 **해상에서 정확히 0.0**을
    // 반환합니다 (육지는 0이 아닌 정수). 새 데이터원 없이 방위별 수역 여부를
    // 읽을 수 있습니다. 한계: 해수면 높이의 해안 평야도 0으로 읽힙니다.
    const waterFrac: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      let maxAzAngle = 0;
      let maxFarAngle = 0;
      let water = 0;
      let counted = 0;
      for (let j = 0; j < DISTANCES.length; j++) {
        const idx = i * DISTANCES.length + j;
        const elev = terrainPoints[idx];
        if (elev === undefined) { bandAngles[j].push(0); continue; }

        const distMeters = DISTANCES[j] * 1000;
        // ⚠ **지구 곡률**을 빼야 합니다. 멀리 있는 지면은 그만큼 발밑으로
        // 휘어 내려갑니다 — 낙차는 d²/2R 로, 5km 에서 2m 지만 40km 면
        // **108m** 입니다. 이게 없으면 40km 의 해수면이 -0.043° 로 읽혀
        // 진짜 수평선(-0.176°)보다 위에 뜨고, 능선 띠와 지면 원반이 서로
        // 다른 수평선을 그려 경계가 어긋납니다.
        //
        // R 은 `TerrainRing.seaHorizonDipDeg` 와 **같은 값**을 씁니다.
        // 44절에서 지면과 구름이 서로 다른 지평선을 써서 띠가 벌어진 적이
        // 있습니다 — 같은 종류의 결함을 만들지 않으려고 맞춰 둡니다.
        // 2026-11-19 둘 다 표준 대기 굴절(유효 반지름 7/6 R, utils/earth.ts)을 넣었습니다. 낙차가 6/7 로 줄어듭니다.
        // 저장해 둔 지형각은 `curvatureModel` 이 다르면 버리고 다시 받습니다.
        const curvatureDropM = (distMeters * distMeters) / (2 * EARTH_RADIUS_EFFECTIVE_M);
        const elevDiff = elev - observerElev - curvatureDropM;
        const angle = (Math.atan2(elevDiff, distMeters) * 180) / Math.PI;

        bandAngles[j].push(angle);
        const isWater = elev === 0 ? 1 : 0;
        if (angle > maxAzAngle) maxAzAngle = angle;
        if (j >= 1 && angle > maxFarAngle) maxFarAngle = angle;
        water += isWater;
        counted++;
      }
      panoramicAngles.push(maxAzAngle);
      farAngles.push(maxFarAngle);
      waterFrac.push(counted > 0 ? water / counted : 0);
    }

    const terrainData = {
      panoramicAngles, farAngles, bandAngles, waterFrac, curvatureModel: TERRAIN_CURVATURE_MODEL,
      bandDistancesKm: DISTANCES.slice(),
      minAz, maxAz, observerElevation: observerElev,
      elevations: terrainPoints,
    };
    terrainCache.set(cacheKey, terrainData);
    return terrainData;
  } catch (error: any) {
    const duration = Date.now() - startTime;
    if (__DEV__) {
      console.warn(`[TerrainAPI] Panoramic terrain unavailable (${duration}ms). Using flat horizon fallback: ${error?.message}`);
    }
    // isFallback: true 로 마킹하여 호출부에서 캐싱하지 않도록 방지
    return {
      panoramicAngles: Array(SAMPLES).fill(0), farAngles: Array(SAMPLES).fill(0),
      bandAngles: DISTANCES.map(() => Array(SAMPLES).fill(0)),
      waterFrac: Array(SAMPLES).fill(0),
      bandDistancesKm: DISTANCES.slice(),
      minAz, maxAz, observerElevation: 0,
      elevations: [],
      isFallback: true,
    };
  }
};

/** 진행 중인 지형 요청 — 켜는 루틴과 하늘 화면이 같은 자리의 요청을 겹쳐 보내던 것을 하나로 합칩니다. */
const terrainInflight = new Map<string, Promise<TerrainData>>();

export const fetchTerrainProfile = (
  lat: number,
  lon: number,
  minAz: number,
  maxAz: number,
  onProgress?: (msg: string) => void,
): Promise<TerrainData> => {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)},${minAz},${maxAz}`;
  const hit = terrainCache.get(key);
  if (hit) return Promise.resolve(hit);
  const running = terrainInflight.get(key);
  if (running) return running;
  const p = fetchTerrainProfileImpl(lat, lon, minAz, maxAz, onProgress).finally(() => { terrainInflight.delete(key); });
  terrainInflight.set(key, p);
  return p;
};

/**
 * **카나리아 한 점.** 큰 요청을 건너뛰어도 되는지 묻는 데만 씁니다.
 *
 * 관측점 한 곳의 `temperature_2m` 하루치만 받습니다 — 35점 · 변수 8개 · 모델
 * 둘짜리 본 요청의 **약 1/300** 입니다.
 *
 * 왜 기온이고 왜 운량이 아닌지, 왜 같은 모델을 물어야 하는지는
 * `cachePolicy.ts` 의 카나리아 절에 있습니다. 요지만 옮기면 — `cloud_cover` 는
 * 맑은 날 24시간이 통째로 0 이라 **런이 갈려도 "안 바뀜" 이라고 거짓말**합니다.
 *
 * ⚠ 본 요청과 **같은 모델**(`BLEND_MODELS_PARAM`)을 물어야 합니다. 갱신 주기가
 * 다른 모델을 물으면 엉뚱한 답이 나옵니다.
 *
 * 실패하면 `null` — 호출부는 그때 **그냥 다 받습니다.**
 */
export const fetchWeatherCanary = async (
  lat: number, lon: number, targetDate: Date = new Date(), signal?: AbortSignal,
): Promise<number[] | null> => {
  const dateStr = localDateString(targetDate);
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(5)}&longitude=${lon.toFixed(5)}`
    + `&hourly=${CANARY_VARIABLE}`
    + `&start_date=${dateStr}&end_date=${dateStr}&timezone=auto${BLEND_MODELS_PARAM}`;
  try {
    const res = await fetchWithTimeout(url, { signal }, 4000);
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.error) return null;
    const h = blendHourly((Array.isArray(data) ? data[0] : data)?.hourly) as any;
    const series = h?.[CANARY_VARIABLE];
    return Array.isArray(series) ? series : null;
  } catch {
    // 카나리아가 실패하면 **아무 결론도 내리지 않습니다.** 그냥 다 받습니다.
    return null;
  }
};
