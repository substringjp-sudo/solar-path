/**
 * buildingHeightInfer.ts — 높이·층수 태그가 누락되거나 OpenMapTiles 평면 기본값(5m)으로
 * 내려온 저층 건물의 바닥 면적 · 주변 밀도 · 건물 분류 기반 기본 높이 추론(#2).
 *
 * 기존 25층(75m 이상) 초고층 랜드마크 규칙(`tallLandmarkIndex.ts`)과는 계층을 분리해
 * 추론 상한을 32m 이하로 제한하고, 명시적 높이 태그나 소형 부속시설 태그는 보존합니다.
 */
export interface InferableBuildingElement {
  tags?: Record<string, string | undefined>;
  geometry?: Array<{ lat: number; lon: number }>;
}

/** OpenMapTiles `building` 레이어가 미태그 건물에 부여하는 평면 기본값(m). */
export const UNTAGGED_SENTINEL_HEIGHT_M = 5;

/** 25층급(75m 이상) 랜드마크 계층 경계 — 저층 추론이 절대 침범하지 않습니다. */
export const LANDMARK_HEIGHT_FLOOR_M = 75;

/** 저층·중층 추론 상한(m). */
export const INFER_MAX_HEIGHT_M = 32;

const LOW_ACCESSORY_CLASSES = new Set([
  'garage', 'garages', 'carport', 'shed', 'greenhouse', 'kiosk', 'hut', 'cabin', 'roof', 'bungalow',
  'service', 'utility', 'toilets', 'substation', 'transformer_tower', 'storage', 'storage_tank', 'silo',
  'outbuilding', 'container', 'guardhouse', 'gatehouse', 'booth', 'stand', 'shelter', 'canopy',
  'pavilion', 'ruins', 'construction', 'entrance', 'subway_entrance', 'bridge', 'barn', 'stable',
  'sty', 'cowshed', 'chicken_coop', 'farm_auxiliary', 'digester', 'hangar', 'boathouse',
  'static_caravan', 'tree_house', 'annex', 'annexe',
]);

const CLASS_ANCHOR_HEIGHT_M: Record<string, number> = {
  apartments: 22,
  residential: 14,
  dormitory: 16,
  hotel: 20,
  office: 16,
  commercial: 13,
  hospital: 18,
  university: 14,
  school: 12,
  public: 11,
  civic: 11,
  government: 14,
  industrial: 9.5,
  warehouse: 9.5,
  retail: 8.5,
  supermarket: 8,
  church: 13,
  temple: 10,
  shrine: 8,
  house: 6.8,
  detached: 6.8,
  semidetached_house: 7.2,
  terrace: 8.2,
  farm: 6.5,
};

/**
 * MVT `render_height` 가 미태그/기본 센티널(누락, <=0, 또는 일반 건물의 정확히 5m)인지 판정합니다.
 * - 명시적 높이(>5.05m 또는 2.0~4.95m)와 랜드마크(>=75m)는 그대로 유지합니다.
 * - 차고·창고·정자 등 명시적 단층 부속시설 분류는 인위적으로 높이지 않습니다.
 */
export function isUntaggedLowHeight(rawH: number | undefined, bClass?: string): boolean {
  const cls = (bClass ?? '').trim().toLowerCase();
  if (cls && LOW_ACCESSORY_CLASSES.has(cls)) return false;
  if (rawH == null || !Number.isFinite(rawH) || rawH <= 0) return true;
  if (rawH >= LANDMARK_HEIGHT_FLOOR_M) return false;
  return Math.abs(rawH - UNTAGGED_SENTINEL_HEIGHT_M) <= 0.05;
}

function hash01(x: number, z: number): number {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * 바닥 면적(m²), 주변 밀도(0..1), 인근 태그 건물 중앙 높이(선택), 건물 분류를 조합해
 * 미태그 저층 건물의 자연스러운 높이(m)를 추론합니다.
 */
export function inferLowRiseHeightM(opts: {
  areaM2: number;
  neighborDensity: number;
  neighborMedianH?: number;
  bClass?: string;
  seed?: number;
}): number {
  const area = Math.max(8, opts.areaM2);
  const density = Math.max(0, Math.min(1, opts.neighborDensity));
  const cls = (opts.bClass ?? '').trim().toLowerCase();
  const seed = opts.seed ?? 0.5;
  const jitter = (seed - 0.5) * 2.2;

  // 1) 면적 구간별 기본 높이(1~6층)
  let areaH: number;
  if (area < 45) {
    areaH = 4.8 + (area / 45) * 1.4;
  } else if (area < 120) {
    areaH = 6.2 + ((area - 45) / 75) * 3.4;
  } else if (area < 350) {
    areaH = 9.6 + ((area - 120) / 230) * 4.8;
  } else if (area < 900) {
    areaH = 14.4 + ((area - 350) / 550) * 5.6;
  } else {
    areaH = 13.5 + Math.min(5.5, Math.log2(area / 900) * 2.2);
  }

  // 2) 명시적 건물 분류 앵커 혼합
  const anchor = cls ? CLASS_ANCHOR_HEIGHT_M[cls] : undefined;
  let baseH = anchor != null ? anchor * 0.65 + areaH * 0.35 : areaH;

  // 3) 주변 밀도 및 인근 태그 건물 중앙 높이 반영 (소형 부속시설·단독 건물이 주변 초고층에 끌려 솟지 않게 강하게 억제)
  const smallDamp = area < 60 ? 0.12 : area < 120 ? 0.35 : area < 220 ? 0.65 : 1.0;
  baseH += density * 2.4 * smallDamp;

  if (
    opts.neighborMedianH != null &&
    Number.isFinite(opts.neighborMedianH) &&
    opts.neighborMedianH > 8 &&
    area >= 60
  ) {
    const ctxH = Math.min(20, Math.max(6, opts.neighborMedianH * 0.72));
    const blend = 0.28 * smallDamp * (0.4 + 0.6 * density);
    baseH = baseH * (1 - blend) + ctxH * blend;
  }

  const maxForArea = area < 45 ? 6.2 : area < 90 ? 9.5 : area < 180 ? 16.0 : INFER_MAX_HEIGHT_M;
  return Math.max(4.0, Math.min(maxForArea, baseH + jitter * (area < 60 ? 0.4 : 0.8)));
}

/** 주변 밀도를 세는 칸의 가로 기준 위도 간격(°) — 이 띠 안에서는 칸이 경위도에 고정 */
const LAT_BAND_DEG = 0.1;

/**
 * 자리는 관측자와 무관한 지구 고정 미터(칸 번호용), 넓이는 건물 자리의 위도로 잽니다.
 * 같은 건물은 어디서 보든, 미리 구워도 같은 높이로 추론됩니다.
 */
function approxRingMetricsM(geom: Array<{ lat: number; lon: number }>): { cx: number; cz: number; areaM2: number } {
  const lat0 = geom[0].lat, lon0 = geom[0].lon;
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * Math.max(0.2, Math.cos((lat0 * Math.PI) / 180));
  const n = geom.length;
  let sLon = 0, sLat = 0, area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = geom[i], b = geom[(i + 1) % n];
    sLon += a.lon - lon0; sLat += a.lat - lat0;
    area2 += (a.lon - lon0) * (b.lat - lat0) - (b.lon - lon0) * (a.lat - lat0);
  }
  const lat = lat0 + sLat / n, lon = lon0 + sLon / n;
  const band = Math.round(lat / LAT_BAND_DEG) * LAT_BAND_DEG;
  return {
    cx: lon * 111320 * Math.max(0.2, Math.cos((band * Math.PI) / 180)),
    cz: -lat * mPerDegLat,
    areaM2: Math.abs(area2) * 0.5 * mPerDegLat * mPerDegLon,
  };
}

function medianOf(values: number[]): number | undefined {
  if (values.length < 3) return undefined;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

/**
 * MVT에서 추출한 근거리 건물 목록에 대해 100m 격자 밀도 및 인근 태그 건물 높이를 집계한 뒤,
 * 미태그 저층 건물(`_inferLow` 표시 또는 미지정/5m 센티널)의 `tags.height` 를 추론값으로 채웁니다.
 */
export function applyLowRiseHeightInference(
  elements: InferableBuildingElement[],
): void {
  if (elements.length === 0) return;
  const CELL_M = 100;
  const cellCounts = new Map<string, number>();
  const cellTaggedH = new Map<string, number[]>();
  const metrics: Array<{ cx: number; cz: number; areaM2: number; needsInfer: boolean } | null> = new Array(elements.length);

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    const geom = el.geometry;
    if (!geom || geom.length < 3) {
      metrics[i] = null;
      continue;
    }
    const m = approxRingMetricsM(geom);
    const rawH = el.tags?.height != null ? parseFloat(el.tags.height) : undefined;
    const minHRaw = el.tags?.min_height ?? el.tags?.['building:min_height'];
    const minH = minHRaw != null ? parseFloat(minHRaw) : 0;
    const isElevatedPart = Number.isFinite(minH) && minH > 0.2;
    const bClass = (el.tags?.building && el.tags.building !== 'yes')
      ? el.tags.building
      : el.tags?.['building:part'];
    const explicitInferFlag = el.tags?.['_infer_low'] === '1';
    const needsInfer = !isElevatedPart && (explicitInferFlag || isUntaggedLowHeight(rawH, bClass));
    metrics[i] = { ...m, needsInfer };

    const gx = Math.floor(m.cx / CELL_M);
    const gz = Math.floor(m.cz / CELL_M);
    const key = `${gx},${gz}`;
    cellCounts.set(key, (cellCounts.get(key) ?? 0) + 1);
    if (!needsInfer && rawH != null && Number.isFinite(rawH) && rawH > 5.05 && rawH < LANDMARK_HEIGHT_FLOOR_M) {
      let arr = cellTaggedH.get(key);
      if (!arr) {
        arr = [];
        cellTaggedH.set(key, arr);
      }
      arr.push(rawH);
    }
  }

  // 둘레 밀도와 중앙 높이는 칸마다 같으므로 칸에 한 번만 셉니다(건물마다 정렬하면 도심에서 1초 가까이 멈춤).
  const around = new Map<string, { density: number; medianH: number | undefined }>();
  const aroundOf = (gx: number, gz: number) => {
    const key = `${gx},${gz}`;
    const known = around.get(key);
    if (known) return known;
    let countSum = 0;
    const taggedNeighbors: number[] = [];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const k = `${gx + dx},${gz + dz}`;
        countSum += cellCounts.get(k) ?? 0;
        const arr = cellTaggedH.get(k);
        if (arr) {
          for (let j = 0; j < arr.length; j++) taggedNeighbors.push(arr[j]);
        }
      }
    }
    // 3x3 (9 ha) 평균 밀도: ha당 14채 이상을 고밀도 1.0으로 정규화
    const res = { density: Math.min(1, countSum / (9 * 14)), medianH: medianOf(taggedNeighbors) };
    around.set(key, res);
    return res;
  };

  for (let i = 0; i < elements.length; i++) {
    const m = metrics[i];
    if (!m || !m.needsInfer) continue;
    const { density, medianH } = aroundOf(Math.floor(m.cx / CELL_M), Math.floor(m.cz / CELL_M));
    const bClass = (elements[i].tags?.building && elements[i].tags?.building !== 'yes')
      ? elements[i].tags?.building
      : elements[i].tags?.['building:part'];
    const inferred = inferLowRiseHeightM({
      areaM2: m.areaM2,
      neighborDensity: density,
      neighborMedianH: medianH,
      bClass,
      seed: hash01(elements[i].geometry![0].lon * 1e5, elements[i].geometry![0].lat * 1e5),
    });
    const tags = elements[i].tags ?? (elements[i].tags = {});
    tags.height = inferred.toFixed(2);
    delete tags['_infer_low'];
  }
}
