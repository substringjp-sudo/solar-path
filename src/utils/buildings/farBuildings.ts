/**
 * 먼 건물 중 "보일 수 있는 것만" 고르기 (2026-11-19, docs/SANDBOX_MODE_PLAN.md 6.3).
 *
 * 지금 건물은 눈 둘레 1 km 만 받습니다. 그 밖은 산이 가리는 곳이 많고, 가리지 않는 곳도 낮은 집은 너무 작아 보이지
 * 않으니 다 받으면 낭비입니다. 반대로 롯데월드타워 같은 높은 건물은 10 km 밖에서도 지평선 위로 우뚝 섭니다.
 *
 * 1. 지평선 프로필(`horizon.ts` 의 `buildHorizonProfile`): 방위 1° 마다, 거리 구간마다 "그 거리까지 땅이 눈에 가장 높게 보이는 앙각"(누적 최대).
 *    앙각은 곡률·굴절을 담은 눈에 보이는 높이입니다(`curvatureDropM`, 렌더링·고르기와 같은 식). 해·달 걸기의 스카이라인도 같은 프로필입니다.
 * 2. 타일 고르기(`planFarTiles`): 타일 안 어딘가에 가장 높은 건물(`hCapM`)이 서 있다면 그 윗부분이 땅에 가리지 않는가.
 *    가리면 그 타일은 받지 않습니다.
 * 3. 건물 고르기(`selectVisibleFar`): 받은 타일의 건물마다 **보이는 각높이** = 꼭대기 앙각 − max(밑동 앙각, 가리는 땅 앙각)
 *    이 `minVisibleDeg` 이상인 것만, 큰 것부터 `maxBuildings` 채까지.
 *
 * 높이 표본은 `HeightSampler`(동 x, 남 z, m → 해발 m)로 추상화해 앱(DEM 패치)과 시험(합성 산)이 같은 식을 씁니다.
 * 건물끼리의 가림(앞 건물이 뒤 건물을 가림)은 보지 않습니다 — 땅이 가리는 것만. 보수적이라 보이지 않는 건물이 섞일 수 있습니다.
 */
import { EYE_MAX_ALT_M } from '../navigation/zoomContinuum';
import { curvatureDropM } from '../earth';
import type { HeightSampler } from '../terrain/demPick';
import { normAz, occluderAngleDeg, type HorizonProfile } from '../terrain/horizon';
import { MAX_RENDER_HEIGHT_M, tileListForRadius, tilePointToLonLat, type TileCoord } from './mvtTiles';

const RAD = Math.PI / 180;
const drop = curvatureDropM;

/** 이 안(눈 둘레)은 가까운 건물 읽기(`fetchNearbyBuildings`)가 맡습니다. PLATEAU_LOD2_RADIUS_M(1000m)과 겹치지 않게 맞춥니다. */
export const FAR_INNER_M = 1000;
/** 길 위의 눈으로 치는 가장 높은 눈높이(m). 넘으면 먼 건물을 높은 눈으로 다시 고릅니다. */
export const FAR_STREET_EYE_M = 5;
export const farEyeIsHigh = (eyeHeightM: number | undefined): boolean => (eyeHeightM ?? 1.6) > FAR_STREET_EYE_M;
/**
 * 먼 건물을 고를 때의 눈 해발(m). 땅에 가린 건물을 빼고 저장하므로 지금 눈높이로 고르면 눈을 올렸을 때 도시 한가운데가 비었습니다
 * (2027-01-01 시부야). 두 단계로만 고름: 길 위(5 m, 시부야 윤곽 약 5만 채 이하) · 그보다 높으면 지상 모드에서 오를 수 있는 가장 높은 눈
 * (약 17만 채, 어느 높이에서 보이는 것도 모두 포함). 내려와도 다시 고르지 않음 — 땅이 가려 줍니다.
 */
export const farPlanEyeM = (groundM: number, high: boolean): number => groundM + (high ? EYE_MAX_ALT_M : FAR_STREET_EYE_M);
/** 먼 건물을 찾는 가장 먼 거리. 광역 DEM 패치(62 km) 및 투영 상한(30 km)의 반지름 안쪽. */
export const FAR_OUTER_M = 30000;
/** 보이는 각높이가 이보다 작은 건물은 화면에서 한 줄에 못 미쳐 생략(10 km 에서 약 21 m). */
export const FAR_MIN_VISIBLE_DEG = 0.12;
/** 타일에 서 있을 수 있는 가장 높은 건물(m) — 이보다 낮은 것만 있다고 보고 타일을 거릅니다. 건물 높이 읽기의 상한과 같은 값이라야 높은 탑을 놓치지 않습니다. */
export const FAR_H_CAP_M = MAX_RENDER_HEIGHT_M;
export const FAR_MAX_TILES = Number.POSITIVE_INFINITY;
export const FAR_MAX_BUILDINGS = Number.POSITIVE_INFINITY;

/**
 * 해발 groundM 의 땅에 높이 heightM 로 선 건물의 **보이는 각높이**(°). 0 이하면 땅에 가려 안 보입니다.
 * = 꼭대기 앙각 − max(밑동 앙각, 가리는 땅 앙각).
 */
export function visibleAngleDeg(p: HorizonProfile, azDeg: number, distM: number, groundM: number, heightM: number): number {
  const dr = drop(distM);
  const top = Math.atan2(groundM + heightM - p.eyeM - dr, distM) / RAD;
  const base = Math.atan2(groundM - p.eyeM - dr, distM) / RAD;
  return top - Math.max(base, occluderAngleDeg(p, azDeg, distM));
}

/** 관측점 중심 위경도 → 지상 좌표 (동, 남) m. buildMergedBuildingGeometry 와 같은 환산입니다. */
export function lonLatToEastSouth(lat0: number, lon0: number, lat: number, lon: number): [number, number] {
  const mPerDegLat = 111320.0;
  const mPerDegLon = 111320.0 * Math.cos((lat0 * Math.PI) / 180);
  return [(lon - lon0) * mPerDegLon, -(lat - lat0) * mPerDegLat];
}

/** 지상 좌표 (동, 남) m → 위경도 [lat, lon]. `lonLatToEastSouth` 의 역변환입니다. */
export function eastSouthToLonLat(lat0: number, lon0: number, eastM: number, southM: number): [number, number] {
  const mPerDegLat = 111320.0;
  const mPerDegLon = 111320.0 * Math.cos((lat0 * Math.PI) / 180);
  return [lat0 - southM / mPerDegLat, lon0 + eastM / mPerDegLon];
}

const azOf = (e: number, s: number) => normAz((Math.atan2(e, -s) / RAD));
/** 두 방위의 차(0~180°). */
export const angDiffDeg = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/**
 * 타일 한 장을 (이 칸 수 + 1)² 개 격자점으로 살핍니다. 모서리와 가장자리를 **포함**합니다 — 바깥 반지름 끝을 스치는 타일(가장 가까운
 * 점이 늘 타일 가장자리나 모서리에 있습니다)과 능선 가장자리를 스친 타일을 놓치지 않게.
 */
const PLAN_GRID = 6;

export interface FarTilePlan {
  tiles: TileCoord[];
  /** 거리 안에 든 후보 타일 수 */
  considered: number;
  /** 땅에 가려 거른 타일 수 */
  hidden: number;
}

/**
 * 먼 건물을 받을 타일 목록. 가까운 건물 읽기(`fetchNearbyBuildings`)가 받는 타일과 겹쳐도 **빼지 않습니다** — 그 읽기는
 * 중심이 `innerM` 안인 건물만 쓰고 나머지는 버리므로, 그 타일의 바깥쪽 건물은 여기서 다시 받아야 합니다(같은 타일은 HTTP 캐시가 받아 줍니다).
 * 타일마다 7×7 점을 보고, 어느 점에서든 가장 높은 건물(`hCapM`)의 보이는 각높이가 `minVisibleDeg` 이상이면 받습니다.
 * 가까운 것부터 `maxTiles` 개까지.
 *
 * `sector` 가 있으면 그 방위 범위(중심 ± 반폭)에 든 격자점만 봅니다 — **받는 양을 줄이는 가장 큰 손잡이**입니다. 도심 z14 타일은
 * 한 장이 0.2~0.8 MB 라 사방 15 km 를 다 받으면 수십 MB 입니다(2026-11-19 서울 표본). 보는 방향만 받으면 몇 장입니다.
 */
export function planFarTiles(
  profile: HorizonProfile,
  sample: HeightSampler,
  lat: number,
  lon: number,
  opts: { zoom?: number; innerM?: number; outerM?: number; hCapM?: number; minVisibleDeg?: number; maxTiles?: number; sector?: { azDeg: number; halfWidthDeg: number };
    /** 타일 중심·네 모서리 중 하나라도 true 면 받습니다(밝은 곳 지도로 바다·빈 땅 타일을 미리 거름). 없으면 모두. */
    keepTile?: (lat: number, lon: number) => boolean } = {},
): FarTilePlan {
  const z = opts.zoom ?? 14;
  const innerM = opts.innerM ?? FAR_INNER_M;
  const outerM = opts.outerM ?? FAR_OUTER_M;
  const hCap = opts.hCapM ?? FAR_H_CAP_M;
  const minVis = opts.minVisibleDeg ?? FAR_MIN_VISIBLE_DEG;
  const maxTiles = opts.maxTiles ?? FAR_MAX_TILES;
  const cand: Array<{ t: TileCoord; d: number }> = [];
  let considered = 0, hidden = 0;
  for (const t of tileListForRadius(lat, lon, outerM, z)) {
    const nw = tilePointToLonLat(t.x, t.y, t.z, 0, 0, 1);
    const se = tilePointToLonLat(t.x, t.y, t.z, 1, 1, 1);
    let best = -Infinity, dMin = Infinity, anyIn = false;
    for (let iy = 0; iy <= PLAN_GRID; iy++) {
      for (let ix = 0; ix <= PLAN_GRID; ix++) {
        const pLat = nw.lat + (se.lat - nw.lat) * iy / PLAN_GRID;
        const pLon = nw.lon + (se.lon - nw.lon) * ix / PLAN_GRID;
        const [e, s] = lonLatToEastSouth(lat, lon, pLat, pLon);
        const d = Math.hypot(e, s);
        if (d < innerM || d > outerM) continue;
        const az = azOf(e, s);
        if (opts.sector && angDiffDeg(az, opts.sector.azDeg) > opts.sector.halfWidthDeg) continue;
        anyIn = true;
        if (d < dMin) dMin = d;
        const g = sample(e, s);
        if (g == null) continue;
        const v = visibleAngleDeg(profile, az, d, g, hCap);
        if (v > best) best = v;
      }
    }
    if (!anyIn) continue;
    if (opts.keepTile) {
      const kt = opts.keepTile;
      const mLat = (nw.lat + se.lat) / 2, mLon = (nw.lon + se.lon) / 2;
      if (!(kt(mLat, mLon) || kt(nw.lat, nw.lon) || kt(nw.lat, se.lon) || kt(se.lat, nw.lon) || kt(se.lat, se.lon))) continue;
    }
    considered++;
    if (best >= minVis) cand.push({ t, d: dMin }); else hidden++;
  }
  cand.sort((a, b) => a.d - b.d);
  const kept = Number.isFinite(maxTiles) && cand.length > maxTiles ? cand.slice(0, maxTiles) : cand;
  return { tiles: kept.map(c => c.t), considered, hidden };
}

/** 부피 기준 선별에서 제외할 단순 대형 창고·공장·부속시설 분류 */
export const FAR_LOW_VOLUME_EXCLUDED_CLASSES = new Set([
  'warehouse', 'industrial', 'factory', 'shed', 'greenhouse', 'hangar', 'barn', 'farm_auxiliary', 'garages', 'garage',
]);
/** 부피(높이 × 면적) 기준 랜드마크 선별을 적용할 최소 높이(m) */
export const FAR_MIN_VOLUME_HEIGHT_M = 11;
/** 부피(바닥 면적 × 높이) 기준 대형 저층 랜드마크 임계치(m³) — 예: 10,000m² × 12m, 4,000m² × 30m */
export const FAR_LANDMARK_VOLUME_M3 = 120_000;

/** 거리 구간별 공간 격자 클러스터 압축 사양 (1~14 km 중거리 건물군) */
export interface FarClusterRingSpec {
  /** 이 링의 최대 거리(m) */
  maxDistM: number;
  /** 격자 셀 한 변 길이(m) */
  cellSizeM: number;
  /** 클러스터로 유지할 최소 누적 바닥 면적(m²) */
  minAreaM2: number;
  /** 면적 미달 시에도 유지할 최소 건물 수 */
  minCount: number;
  /** 링별 최대 클러스터 수 (면적 내림차순) */
  cap: number;
}

/** 공간 격자 클러스터 압축을 적용할 최대 거리(m) */
export const FAR_CLUSTER_MAX_DIST_M = 14000;

/**
 * 거리별 공간 격자 클러스터 압축 링 사양: 1~3km 40m/80m², 3~7km 80m/200m²||2, 7~14km 140m/500m²||2.
 * cap 은 메모리 안전선일 뿐, 보통 도시에서는 닿지 않아야 합니다 — 예전 값(800/1200/1000)은 고베에서 닿아
 * 먼 도시가 성겨졌습니다(건물 윤곽 약 3만 7천 → 4만 4천 개, 2026-12-27).
 */
export const FAR_CLUSTER_RINGS: readonly FarClusterRingSpec[] = [
  { maxDistM: 3000, cellSizeM: 40, minAreaM2: 80, minCount: Infinity, cap: 4000 },
  { maxDistM: 7000, cellSizeM: 80, minAreaM2: 200, minCount: 2, cap: 6000 },
  { maxDistM: FAR_CLUSTER_MAX_DIST_M, cellSizeM: 140, minAreaM2: 500, minCount: 2, cap: 8000 },
];

/** 먼 도시(건물 불빛 · 윤곽) 받기 설정. 두 엔진이 같은 값을 씁니다. */
export const FAR_CITY_LOAD = {
  outerM: FAR_CLUSTER_MAX_DIST_M,
  minVisibleDeg: -2.0,
  pickMinVisibleDeg: 0.10,
  dropRings: true,
  clusterBlocks: true,
} as const;

/** 한 건물 후보 — 타일에서 읽은 바깥 링의 위경도와 높이·면적·형상 복잡도. */
export interface FarCandidate {
  lat: number;
  lon: number;
  heightM: number;
  ring: Array<{ lat: number; lon: number }>;
  /** 최소 높이(m) */
  minHeightM?: number;
  /** 바닥 면적(m²) */
  areaM2?: number;
  /** 발자국 실효 반폭(m) */
  halfWidthM?: number;
  /** 발자국 장축 반경(m) */
  majorHalfM?: number;
  /** 발자국 주축 단위 벡터 (동, 남) */
  axisE?: number;
  axisS?: number;
  /** OSM 건물 분류 */
  bClass?: string;
  /** 멀티파트(`hide_3d` 내부 / `min_height > 0`) · 특수 지붕 · 고복잡도 폴리곤 여부 */
  isComplexShape?: boolean;
  /** Track B 공간 격자 클러스터 압축 산출물 여부 */
  isCluster?: boolean;
  /** 셀 내 바닥 면적 점유율 (0.12..1.0) */
  clusterCover?: number;
  /** 소속 클러스터 링 인덱스 (0..FAR_CLUSTER_RINGS.length-1) */
  clusterRing?: number;
  /** 전역 중복 제거용 클러스터 셀 키 */
  clusterKey?: string;
}

export interface ClusterCellAccum {
  ringIdx: number;
  key: string;
  ox: number;
  oz: number;
  count: number;
  sumArea: number;
  sumH: number;
  maxH: number;
  sumMinH: number;
  sumDE: number;
  sumDS: number;
  sumDE2: number;
  sumDS2: number;
  sumDEDS: number;
  sumVis: number;
  maxVis: number;
}

function ringSpecForDist(distM: number): number {
  for (let i = 0; i < FAR_CLUSTER_RINGS.length; i++) {
    if (distM <= FAR_CLUSTER_RINGS[i].maxDistM) return i;
  }
  return -1;
}

export function finalizeClusterCells<T extends FarCandidate>(
  cells: Map<string, ClusterCellAccum>,
  lat0: number,
  lon0: number,
): FarPick<T>[] {
  const byRing: Array<Array<FarPick<T> & { sumArea: number }>> = FAR_CLUSTER_RINGS.map(() => []);
  for (const acc of cells.values()) {
    const spec = FAR_CLUSTER_RINGS[acc.ringIdx];
    if (!spec || acc.sumArea <= 0) continue;
    if (acc.sumArea < spec.minAreaM2 && acc.count < spec.minCount) continue;
    const meanDE = acc.sumDE / acc.sumArea;
    const meanDS = acc.sumDS / acc.sumArea;
    const ce = acc.ox + meanDE;
    const cs = acc.oz + meanDS;
    const distM = Math.hypot(ce, cs);
    const azDeg = azOf(ce, cs);
    const meanH = acc.sumH / acc.sumArea;
    // 단일 고층 건물이 넓은 클러스터 셀 전체를 과도하게 끌어올리지 않도록 면적 가중 평균 중심으로 산정합니다.
    const heightM = Math.min(0.85 * meanH + 0.15 * acc.maxH, meanH * 1.45, acc.maxH);
    const minHeightM = Math.max(0, acc.sumMinH / acc.sumArea);
    const halfWidthM = Math.min(spec.cellSizeM * 0.48, Math.sqrt(acc.sumArea) * 0.56);

    let axisE = 1;
    let axisS = 0;
    let majorHalfM = halfWidthM;
    if (acc.count >= 2) {
      const cxx = Math.max(0, acc.sumDE2 / acc.sumArea - meanDE * meanDE);
      const cyy = Math.max(0, acc.sumDS2 / acc.sumArea - meanDS * meanDS);
      const cxy = acc.sumDEDS / acc.sumArea - meanDE * meanDS;
      const trace = cxx + cyy;
      const diff = cxx - cyy;
      const disc = Math.sqrt(diff * diff + 4 * cxy * cxy);
      const lambda1 = 0.5 * (trace + disc);
      const lambda2 = Math.max(0, 0.5 * (trace - disc));
      if (lambda1 / Math.max(lambda2, 1e-4) > 1.4) {
        const theta = 0.5 * Math.atan2(2 * cxy, diff);
        axisE = Math.cos(theta);
        axisS = Math.sin(theta);
        majorHalfM = Math.max(halfWidthM, Math.min(spec.cellSizeM * 0.72, Math.sqrt(lambda1) * 1.65));
      }
    }

    const clusterCover = Math.max(0.12, Math.min(1.0, acc.sumArea / (spec.cellSizeM * spec.cellSizeM)));
    const [lat, lon] = eastSouthToLonLat(lat0, lon0, ce, cs);
    const item = {
      lat,
      lon,
      heightM,
      minHeightM,
      ring: [],
      areaM2: acc.sumArea,
      halfWidthM,
      majorHalfM,
      axisE,
      axisS,
      isCluster: true,
      clusterCover,
      clusterRing: acc.ringIdx,
      clusterKey: acc.key,
    } as unknown as T;
    byRing[acc.ringIdx].push({
      item,
      distM,
      azDeg,
      visibleDeg: acc.maxVis,
      sumArea: acc.sumArea,
    });
  }

  const out: FarPick<T>[] = [];
  for (let i = 0; i < byRing.length; i++) {
    const list = byRing[i];
    if (list.length === 0) continue;
    list.sort((a, b) => b.sumArea - a.sumArea);
    const cap = FAR_CLUSTER_RINGS[i].cap;
    const kept = list.length > cap ? list.slice(0, cap) : list;
    for (const k of kept) {
      out.push({ item: k.item, distM: k.distM, azDeg: k.azDeg, visibleDeg: k.visibleDeg });
    }
  }
  return out;
}

/** 저층이라도 면적×높이 부피가 큰 비산업 대형 랜드마크(오페라하우스·경기장·궁궐·의사당 등)인지 판정합니다. */
export function isVolumeLandmark(c: Pick<FarCandidate, 'heightM' | 'areaM2' | 'bClass'>): boolean {
  if (c.heightM < FAR_MIN_VOLUME_HEIGHT_M || !c.areaM2 || c.areaM2 <= 0) return false;
  const cls = (c.bClass ?? '').trim().toLowerCase();
  if (cls && FAR_LOW_VOLUME_EXCLUDED_CLASSES.has(cls)) return false;
  return c.areaM2 * c.heightM >= FAR_LANDMARK_VOLUME_M3;
}

export interface FarPick<T extends FarCandidate> {
  item: T;
  distM: number;
  azDeg: number;
  visibleDeg: number;
}

/** 낱채로 뽑을지와 그 순위. −Infinity = 뽑지 않음(격자 칸으로 묶음). v = 보이는 각(°), d = 거리(m) */
export function farPickScore(
  v: number, d: number, minVis: number,
  heightM: number, areaM2: number, majorHalfM: number | undefined, isComplex: boolean, bClass?: string,
): number {
  let pass = v >= minVis;
  let score = v;
  if (minVis > 0 && v > 0) {
    if (isComplex) {
      if (!pass && v >= Math.min(minVis, 0.03)) pass = true;
      score += 0.16;
    }
    if (areaM2 > 0 && heightM >= FAR_MIN_VOLUME_HEIGHT_M) {
      const cls = (bClass ?? '').trim().toLowerCase();
      if (!cls || !FAR_LOW_VOLUME_EXCLUDED_CLASSES.has(cls)) {
        const halfSpanM = majorHalfM ?? Math.sqrt(areaM2) * 0.56;
        const widthDeg = ((2 * halfSpanM) / Math.max(d, 1)) / RAD;
        const appAreaDeg2 = v * widthDeg;
        if (
          !pass &&
          ((appAreaDeg2 >= minVis * minVis * 2.5 && v >= minVis * 0.35) ||
            (areaM2 * heightM >= FAR_LANDMARK_VOLUME_M3 && v >= minVis * 0.30))
        ) {
          pass = true;
        }
        if (pass) score += Math.min(0.25, Math.sqrt(Math.max(0, appAreaDeg2)) * 0.35);
      }
    }
  }
  return pass ? score : -Infinity;
}

/**
 * 후보 중 지평선 위로 보이는 건물을 선별합니다.
 * - 기본: 보이는 각높이(`visibleDeg`) >= `minVisibleDeg`
 * - 복잡한 형태(`isComplexShape`): 지평선에 가리지 않으면 높이·부피 기준을 대폭 완화해 우선 통과
 * - 대형 저층 부피 랜드마크: 높이가 낮아도 화면 점유 각면적(`각높이 × 각너비`) 또는 부피(`areaM2 × heightM`)가 충분하면 통과
 */
export function selectVisibleFar<T extends FarCandidate>(
  profile: HorizonProfile,
  sample: HeightSampler,
  lat0: number,
  lon0: number,
  items: Iterable<T>,
  opts: {
    innerM?: number;
    outerM?: number;
    minVisibleDeg?: number;
    maxBuildings?: number;
    fairCap?: boolean;
    /** true 면 Track A 탈락 중거리(<= 14 km) 보이는 건물을 공간 격자 클러스터(Track B)로 압축해 추가합니다. */
    clusterBlocks?: boolean;
  } = {},
): FarPick<T>[] {
  const innerM = opts.innerM ?? FAR_INNER_M;
  const outerM = opts.outerM ?? FAR_OUTER_M;
  const minVis = opts.minVisibleDeg ?? FAR_MIN_VISIBLE_DEG;
  const cap = opts.maxBuildings ?? FAR_MAX_BUILDINGS;
  const clusterBlocks = Boolean(opts.clusterBlocks);
  const clusterOuterM = Math.min(outerM, FAR_CLUSTER_MAX_DIST_M);
  const clusterCells = clusterBlocks ? new Map<string, ClusterCellAccum>() : null;
  const out: Array<FarPick<T> & { score: number }> = [];
  for (const it of items) {
    const [e, s] = lonLatToEastSouth(lat0, lon0, it.lat, it.lon);
    const d = Math.hypot(e, s);
    if (d < innerM || d > outerM) continue;
    const g = sample(e, s);
    if (g == null) continue;
    const az = azOf(e, s);
    const v = visibleAngleDeg(profile, az, d, g, it.heightM);
    const score = farPickScore(v, d, minVis, it.heightM, it.areaM2 ?? 0, it.majorHalfM, Boolean(it.isComplexShape), it.bClass);

    if (score > -Infinity) {
      out.push({ item: it, distM: d, azDeg: az, visibleDeg: v, score });
    } else if (clusterCells && v > 0 && d <= clusterOuterM) {
      const ringIdx = ringSpecForDist(d);
      if (ringIdx >= 0) {
        const spec = FAR_CLUSTER_RINGS[ringIdx];
        const ix = Math.floor(e / spec.cellSizeM);
        const iz = Math.floor(s / spec.cellSizeM);
        const key = `${ringIdx}:${ix}:${iz}`;
        const area = Math.max(1, it.areaM2 ?? 60);
        const minH = it.minHeightM ?? 0;
        let acc = clusterCells.get(key);
        if (!acc) {
          acc = {
            ringIdx,
            key,
            ox: ix * spec.cellSizeM,
            oz: iz * spec.cellSizeM,
            count: 0,
            sumArea: 0,
            sumH: 0,
            maxH: 0,
            sumMinH: 0,
            sumDE: 0,
            sumDS: 0,
            sumDE2: 0,
            sumDS2: 0,
            sumDEDS: 0,
            sumVis: 0,
            maxVis: -Infinity,
          };
          clusterCells.set(key, acc);
        }
        const de = e - acc.ox;
        const ds = s - acc.oz;
        acc.count += 1;
        acc.sumArea += area;
        acc.sumH += it.heightM * area;
        if (it.heightM > acc.maxH) acc.maxH = it.heightM;
        acc.sumMinH += minH * area;
        acc.sumDE += de * area;
        acc.sumDS += ds * area;
        acc.sumDE2 += de * de * area;
        acc.sumDS2 += ds * ds * area;
        acc.sumDEDS += de * ds * area;
        acc.sumVis += v;
        if (v > acc.maxVis) acc.maxVis = v;
      }
    }
  }

  let trackA: FarPick<T>[];
  if (opts.fairCap && Number.isFinite(cap) && out.length > cap) {
    // 불빛용: 보이는 각 순으로 자르면 높은 건물만 남아 덩어리지고 듬성듬성해집니다 — 균등하게 건너뛰며 남깁니다.
    const step = out.length / cap;
    trackA = [];
    for (let i = 0; i < cap; i++) {
      const p = out[Math.floor(i * step)];
      trackA.push({ item: p.item, distM: p.distM, azDeg: p.azDeg, visibleDeg: p.visibleDeg });
    }
  } else {
    out.sort((a, b) => b.score - a.score);
    const sliced = Number.isFinite(cap) && out.length > cap ? out.slice(0, cap) : out;
    trackA = sliced.map(({ item, distM, azDeg, visibleDeg }) => ({ item, distM, azDeg, visibleDeg }));
  }

  if (!clusterCells || clusterCells.size === 0) return trackA;
  const trackB = finalizeClusterCells<T>(clusterCells, lat0, lon0);
  return trackB.length > 0 ? [...trackA, ...trackB] : trackA;
}
