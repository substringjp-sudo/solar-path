/**
 * buildingTiles.ts — 관측자 반경 1 km 이내 건물 폴리곤 조회 · 공통 높이 추정 · 단일 병합 기하 생성.
 *
 * - 1차 소스: OpenFreeMap(OpenMapTiles) z=14 MVT 벡터 타일(`mvtTiles.ts`, CDN 고속 응답 · `render_height`/`render_min_height`).
 * - 예비 소스: OpenFreeMap 실패 시 Overpass API (`way`/`relation` building) 폴백.
 * - 외부 라이브러리 없이 순수 Ear-clipping 삼각분할과 벽면/옥상 정점 병합을 수행합니다.
 * - 각 정점은 `(eastM, southM, heightOffsetM)` 와 건물 중심 지반 좌표 `aGroundPos(centerE, centerS)` 를 가져
 *   경사지에서도 옥상이 수평을 유지하고 지형 DEM 위에 정확히 안착합니다.
 */
import { isBrowserRuntime } from '../browserRuntime';
import * as THREE from 'three';
import {
  decodeMvtTile,
  extractOuterRings,
  fetchMvtTileRaw,
  MAX_RENDER_HEIGHT_M,
  mvtBridgeLoader,
  ringSignedArea,
  tileListForRadius,
  tilePointToLonLat,
} from './mvtTiles';
import { createPickIndexBuilder, type BuildingPickIndex } from './buildingPick';
import { applyLowRiseHeightInference, isUntaggedLowHeight } from './buildingHeightInfer';
import { nativeBuildBuildings, nativeBuildingHeightTexSync, nativeGzipAsync, nativeGunzipAsync } from '../../../modules/native-bake';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';
import { gzipSync, gunzipSync } from 'fflate';
import { getOverpassUrls } from '../../config/endpoints';
import { loadBridgeSet, type BridgeDeck } from './bridgeDecks';
import { riversOn } from '../terrain/riverTrial';

const IS_WEB = isBrowserRuntime();

export const BUILDING_RADIUS_M = IS_WEB ? 1600 : 1000;
const OVERPASS_URLS = getOverpassUrls();
const CACHE_MAX = 12;
const WALL_SUBDIV_M = 18;
/** 경사지·비탈에서 건물이 떠 보이지 않게 지면 아래로 연장하는 콘크리트 기단 스커트 깊이(m). 창 칸(3.2 m)의 정수배(6층). */
export const SKIRT_DEPTH_M = 19.2;
/** 외벽 창문 칸 간격 (층고·열 피치 3.2m; 내부 실제 유리창은 약 1.6m × 1.4m) */
export const WINDOW_CELL_M = 3.2;

export interface OsmBuildingPoint {
  lat: number;
  lon: number;
}

export interface OsmBuildingElement {
  id?: number;
  tags?: Record<string, string | undefined>;
  geometry?: OsmBuildingPoint[];
}

export interface BuildingMeshData {
  /** 건물마다 발자국 고리·지붕 높이·벽 아랫단을 적은 고르기용 색인(`utils/buildingPick.ts`). 기하와 같은 반복문에서 만들어 건물 수가 같습니다. */
  pick?: BuildingPickIndex;
  /** (eastM, heightOffsetM, southM) — THREE.BufferGeometry position 규약용으로 (eastM, heightOffsetM, southM) 배치 */
  positions: Float32Array;
  normals: Float32Array;
  /** 각 정점이 속한 건물의 지반 중심 (centerEastM, centerSouthM) */
  groundPos: Float32Array;
  /** 외벽 창문 격자 좌표 (wallU, wallV, cols, rows) — 지붕은 (-1, -1, 0, 0) */
  wallCoords: Float32Array;
  /** 건물 타입별 외장 스타일 ID (0=아파트/주거, 1=오피스/커튼월, 2=상가/벽돌·석재, 3=창고/산업) */
  styles?: Float32Array;
  buildingCount: number;
  vertexCount: number;
  /** 일부 MVT 타일 수신 실패로 불완전하게 생성된 메시 여부(캐시 저장 제외 · 백그라운드 재시도 대상) */
  partial?: boolean;
  /** 물길 시험판의 다리 상판(기하에는 안 섞고 `BuildingField` 가 따로 만듭니다). */
  bridges?: BridgeDeck[];
}

const DEFAULT_HEIGHT_BY_TYPE: Record<string, number> = {
  apartments: 24,
  residential: 18,
  dormitory: 18,
  hotel: 24,
  office: 18,
  commercial: 15,
  hospital: 20,
  university: 15,
  school: 12,
  public: 12,
  civic: 12,
  government: 15,
  tower: 40,
  industrial: 10,
  warehouse: 10,
  retail: 8,
  supermarket: 8,
  church: 14,
  cathedral: 22,
  temple: 11,
  shrine: 8,
  house: 6.5,
  detached: 6.5,
  semidetached_house: 6.5,
  terrace: 7.5,
  bungalow: 5,
  farm: 6,
  cabin: 4.5,
  hut: 4,
  garage: 3.2,
  garages: 3.2,
  carport: 3.0,
  shed: 3.0,
  greenhouse: 3.5,
  kiosk: 3.2,
  roof: 4.5,
  train_station: 12,
  transportation: 10,
  stadium: 20,
};

function parseLengthM(raw: string | undefined): number | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase().replace(',', '.');
  const m = s.match(/^([0-9]+(?:\.[0-9]+)?)\s*(m|meter|meters|ft|feet|')?$/);
  if (!m) return null;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const meters = m[2] === 'ft' || m[2] === 'feet' || m[2] === "'" ? val * 0.3048 : val;
  return Math.min(MAX_RENDER_HEIGHT_M, Math.max(2, meters));
}

/**
 * OSM 태그(`height` → `building:levels` → `building=*` 분류 기본값)로 건물 높이(m) 추정.
 */
export function estimateBuildingHeightM(tags?: Record<string, string | undefined>): number {
  if (!tags) return 9;
  const explicit = parseLengthM(tags.height) ?? parseLengthM(tags['building:height']);
  if (explicit != null) return explicit;

  const levelsRaw = tags['building:levels'] ?? tags.levels;
  if (levelsRaw) {
    const lv = parseFloat(levelsRaw.trim());
    if (Number.isFinite(lv) && lv > 0) {
      const roofLv = parseFloat((tags['roof:levels'] ?? '0').trim());
      const extraRoof = Number.isFinite(roofLv) && roofLv > 0 ? roofLv * 2.2 : 0;
      return Math.min(350, Math.max(3.5, lv * 3.2 + extraRoof));
    }
  }

  const kind = (tags.building ?? 'yes').trim().toLowerCase();
  return DEFAULT_HEIGHT_BY_TYPE[kind] ?? 9;
}

export function estimateBuildingMinHeightM(tags?: Record<string, string | undefined>): number {
  if (!tags) return 0;
  const minH = parseLengthM(tags.min_height) ?? parseLengthM(tags['building:min_height']);
  if (minH != null) return minH;
  const minLvRaw = tags['building:min_level'];
  if (minLvRaw) {
    const lv = parseFloat(minLvRaw.trim());
    if (Number.isFinite(lv) && lv > 0) return Math.min(200, lv * 3.2);
  }
  return 0;
}

/** 2D 다각형 부호 면적 (양수 = (x=동, z=남) 평면 기준 반시계 방향) */
function signedAreaXZ(pts: { x: number; z: number }[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.z - q.x * p.z;
  }
  return a * 0.5;
}

function pointInTriXZ(
  px: number, pz: number,
  ax: number, az: number, bx: number, bz: number, cx: number, cz: number,
): boolean {
  const c1 = (bx - ax) * (pz - az) - (bz - az) * (px - ax);
  const c2 = (cx - bx) * (pz - bz) - (cz - bz) * (px - bx);
  const c3 = (ax - cx) * (pz - cz) - (az - cz) * (px - cx);
  return (c1 >= -1e-7 && c2 >= -1e-7 && c3 >= -1e-7) || (c1 <= 1e-7 && c2 <= 1e-7 && c3 <= 1e-7);
}

/**
 * 단순 다각형(오목 포함) Ear-clipping 삼각분할. `pts` 는 중복 끝점이 제거된 정점 목록.
 */
export function triangulatePolygonXZ(pts: { x: number; z: number }[]): number[] {
  const n = pts.length;
  if (n < 3) return [];
  if (n === 3) return [0, 1, 2];

  const ccw = signedAreaXZ(pts) >= 0;
  const idx = ccw ? Array.from({ length: n }, (_, i) => i) : Array.from({ length: n }, (_, i) => n - 1 - i);
  const tris: number[] = [];
  let guard = n * n;

  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    const m = idx.length;
    for (let k = 0; k < m; k++) {
      const iPrev = idx[(k - 1 + m) % m];
      const iCur = idx[k];
      const iNext = idx[(k + 1) % m];
      const a = pts[iPrev], b = pts[iCur], c = pts[iNext];
      const cross = (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
      if (cross <= 1e-8) continue;

      let inside = false;
      for (let t = 0; t < m; t++) {
        const vi = idx[t];
        if (vi === iPrev || vi === iCur || vi === iNext) continue;
        const p = pts[vi];
        if (pointInTriXZ(p.x, p.z, a.x, a.z, b.x, b.z, c.x, c.z)) { inside = true; break; }
      }
      if (inside) continue;

      tris.push(iPrev, iCur, iNext);
      idx.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (idx.length === 3) tris.push(idx[0], idx[1], idx[2]);
  return tris;
}

/** 긴 외벽 변을 일정 간격으로 나눠 투영 반경(ringRadius) 곡률 왜곡을 줄입니다. */
function subdivideFootprintXZ(pts: { x: number; z: number }[], maxSegM = WALL_SUBDIV_M): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = len > maxSegM ? Math.min(8, Math.ceil(len / maxSegM)) : 1;
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
    }
  }
  return out;
}

/**
 * 건물 태그(OSM `building=*`)와 높이·바닥면적을 바탕으로 외장 스타일 ID를 결정합니다.
 * - 0: 아파트·주거 (아이보리/미색/연회색 도장 + 펀치드 윈도우)
 * - 1: 오피스·상업/타워 (짙은 청회색 커튼월 유리 + 알루미늄 멀리언 + 강한 하늘 반사)
 * - 2: 저층 상가·벽돌/석재·공공/종교 (따뜻한 벽돌/테라코타/사암 + 1층 쇼윈도)
 * - 3: 산업·창고·부속시설 (짙은 슬레이트/금속 패널 + 창문 최소)
 */
function classifyBuildingStyle(
  tags: Record<string, string | undefined> | undefined,
  topH: number,
  areaM2: number,
  cx: number,
  cz: number,
): number {
  const kind = (tags?.building ?? '').trim().toLowerCase();
  if (kind && kind !== 'yes') {
    if (
      kind === 'apartments' || kind === 'residential' || kind === 'dormitory' ||
      kind === 'house' || kind === 'detached' || kind === 'semidetached_house' ||
      kind === 'terrace' || kind === 'bungalow' || kind === 'cabin' || kind === 'hut'
    ) return 0;
    if (
      kind === 'office' || kind === 'commercial' || kind === 'hotel' ||
      kind === 'hospital' || kind === 'university' || kind === 'government' ||
      kind === 'tower' || kind === 'train_station' || kind === 'transportation'
    ) return 1;
    if (
      kind === 'retail' || kind === 'supermarket' || kind === 'school' ||
      kind === 'public' || kind === 'civic' || kind === 'church' ||
      kind === 'cathedral' || kind === 'temple' || kind === 'shrine' || kind === 'stadium'
    ) return 2;
    if (
      kind === 'industrial' || kind === 'warehouse' || kind === 'garage' ||
      kind === 'garages' || kind === 'carport' || kind === 'shed' ||
      kind === 'farm' || kind === 'greenhouse' || kind === 'kiosk' || kind === 'roof'
    ) return 3;
  }

  // MVT 타일 등 building=* 태그가 생략된 경우 높이 + 바닥면적 + 위치 씨앗으로 합리적 분류
  const h = Math.abs(Math.sin(cx * 0.137 + cz * 0.293) * 43758.5453) % 1;
  if (topH <= 11.5 && areaM2 >= 900) return 3; // 넓고 낮은 창고/물류/대형시설
  if (topH >= 38) return h < 0.62 ? 1 : 0;      // 초고층: 오피스 커튼월 62% / 초고층 주상복합·아파트 38%
  if (topH >= 22) return h < 0.34 ? 1 : 0;      // 고층: 아파트 66% / 오피스 34%
  if (topH >= 12) return h < 0.72 ? 0 : (h < 0.88 ? 2 : 1); // 중층: 주거·아파트 위주 + 일부 상가/오피스
  if (areaM2 < 140) return h < 0.65 ? 0 : 2;    // 소형 단독/근린상가
  return h < 0.48 ? 2 : 0;                      // 저층 상가(벽돌/석재)와 다세대 혼합
}

type RoofShape = 'flat' | 'gabled' | 'hipped' | 'pyramidal' | 'dome' | 'skillion';

function classifyRoofShape(
  tags: Record<string, string | undefined> | undefined,
  styleId: number,
  topH: number,
  areaM2: number,
  cx: number,
  cz: number,
): RoofShape {
  const rs = (tags?.['roof:shape'] ?? '').trim().toLowerCase();
  if (rs === 'gabled' || rs === 'half-hipped') return 'gabled';
  if (rs === 'hipped' || rs === 'mansard') return 'hipped';
  if (rs === 'pyramidal' || rs === 'cone' || rs === 'onion') return 'pyramidal';
  if (rs === 'dome' || rs === 'round') return 'dome';
  if (rs === 'skillion') return 'skillion';
  if (rs === 'flat') return 'flat';

  const kind = (tags?.building ?? '').trim().toLowerCase();
  if (kind === 'church' || kind === 'cathedral') return 'pyramidal';
  if (kind === 'temple' || kind === 'shrine') return 'hipped';

  const h = Math.abs(Math.sin(cx * 0.271 + cz * 0.193 + 1.7) * 43758.5453) % 1;
  if (styleId === 0 && topH <= 9.5 && areaM2 < 240) {
    if (h < 0.62) return 'gabled';
    if (h < 0.84) return 'hipped';
    return 'flat';
  }
  if (styleId === 2 && topH <= 12.5 && areaM2 < 450) {
    if (h < 0.26) return 'gabled';
    if (h < 0.42) return 'hipped';
    return 'flat';
  }
  if (styleId === 3 && topH <= 11.5 && areaM2 >= 220) {
    return h < 0.50 ? 'gabled' : 'flat';
  }
  return 'flat';
}

function isStarShapedCCW(pts: { x: number; z: number }[], cx: number, cz: number): boolean {
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const cross = (b.x - a.x) * (cz - a.z) - (b.z - a.z) * (cx - a.x);
    if (cross <= 0.01) return false;
  }
  return true;
}

/**
 * OSM 건물 목록을 단일 병합 버퍼(`BuildingMeshData`)로 변환합니다.
 */
export function buildMergedBuildingGeometry(
  elements: OsmBuildingElement[],
  centerLat: number,
  centerLon: number,
  maxRadiusM = BUILDING_RADIUS_M,
): BuildingMeshData | null {
  const mPerDegLat = 110574.0;
  const mPerDegLon = 111320.0 * Math.cos((centerLat * Math.PI) / 180);
  const maxR2 = maxRadiusM * maxRadiusM;

  const posOut: number[] = [];
  const normOut: number[] = [];
  const gndOut: number[] = [];
  const winOut: number[] = [];
  const styleOut: number[] = [];
  const pickBuilder = createPickIndexBuilder();
  let buildingCount = 0;

  const pushTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    nx: number, ny: number, nz: number,
    gx: number, gz: number,
    ua: number, va: number,
    ub: number, vb: number,
    uc: number, vc: number,
    cols: number, rows: number,
    styleId: number,
  ) => {
    posOut.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    normOut.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    gndOut.push(gx, gz, gx, gz, gx, gz);
    winOut.push(ua, va, cols, rows, ub, vb, cols, rows, uc, vc, cols, rows);
    styleOut.push(styleId, styleId, styleId);
  };

  /** (x=동, y=높이, z=남) 지붕 삼각형 — 법선이 항상 +Y 위를 향하도록 자동 와인딩 */
  const pushRoofTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cxP: number, cyP: number, czP: number,
    gx: number, gz: number,
    styleId: number,
  ) => {
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cxP - ax, vy = cyP - ay, vz = czP - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-6) return;
    nx /= len; ny /= len; nz /= len;
    if (ny < 0) {
      pushTri(ax, ay, az, cxP, cyP, czP, bx, by, bz, -nx, -ny, -nz, gx, gz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
    } else {
      pushTri(ax, ay, az, bx, by, bz, cxP, cyP, czP, nx, ny, nz, gx, gz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
    }
  };

  for (const el of elements) {
    const geom = el.geometry;
    if (!geom || geom.length < 3) continue;

    // 1. 위경도 -> (동 x, 남 z) 미터 + 중복 종점/너무 가까운 점 제거
    const rawPts: { x: number; z: number }[] = [];
    for (let i = 0; i < geom.length; i++) {
      const p = geom[i];
      if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
      const x = (p.lon - centerLon) * mPerDegLon;
      const z = -(p.lat - centerLat) * mPerDegLat; // +x=동, +z=남
      if (rawPts.length > 0) {
        const prev = rawPts[rawPts.length - 1];
        if (Math.hypot(x - prev.x, z - prev.z) < 0.4) continue;
      }
      rawPts.push({ x, z });
    }
    if (rawPts.length >= 3) {
      const first = rawPts[0], last = rawPts[rawPts.length - 1];
      if (Math.hypot(last.x - first.x, last.z - first.z) < 0.4) rawPts.pop();
    }
    if (rawPts.length < 3) continue;

    // 2. 건물 무게중심 & 반경/관측점 바로 위(내부 2m 안쪽) 제외 검사
    let cx = 0, cz = 0;
    for (const p of rawPts) { cx += p.x; cz += p.z; }
    cx /= rawPts.length;
    cz /= rawPts.length;
    const distSq = cx * cx + cz * cz;
    if (distSq > maxR2) continue;
    // 자기 바로 발밑(< 3m) 또는 관측점을 둘러싼 건물 내부 가림 방지
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of rawPts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    if (distSq < 9 || (minX <= 2.5 && maxX >= -2.5 && minZ <= 2.5 && maxZ >= -2.5)) continue;

    const topH = estimateBuildingHeightM(el.tags);
    const minH = estimateBuildingMinHeightM(el.tags);
    if (topH <= minH + 0.5) continue;
    const baseH = minH > 0.2 ? minH : -SKIRT_DEPTH_M;

    const rawArea = signedAreaXZ(rawPts);
    const ccw = rawArea >= 0;
    const areaM2 = Math.abs(rawArea);
    // 550m 밖의 아주 작은 부속 건물(창고·가건물 < 26m², 높이 < 6m)은 서브픽셀이므로 정점 폭증을 막기 위해 생략
    if (distSq > (IS_WEB ? 1100 * 1100 : 550 * 550) && areaM2 < (IS_WEB ? 14 : 26) && topH < (IS_WEB ? 4.5 : 6)) continue;
    const styleId = classifyBuildingStyle(el.tags, topH, areaM2, cx, cz);
    const oriented = ccw ? rawPts : [...rawPts].reverse();
    // 근거리(320m 이내)는 곡률 보정을 위해 18m 간격 분할을 유지하고, 중거리(320~550m)는 36m, 원거리(>550m)는 원본 정점을 그대로 써 정점 수를 절감
    const ring = distSq <= (IS_WEB ? 640 * 640 : 320 * 320)
      ? subdivideFootprintXZ(oriented, WALL_SUBDIV_M)
      : distSq <= (IS_WEB ? 1100 * 1100 : 550 * 550)
        ? subdivideFootprintXZ(oriented, WALL_SUBDIV_M * 2)
        : oriented;
    const roofTris = triangulatePolygonXZ(oriented);
    if (roofTris.length < 3) continue;

    // 420m 밖의 원거리 건물은 명시적 roof:shape 태그가 없으면 평지붕으로 단순화해 박공/모임지붕 정점 수를 절약
    let roofShape: RoofShape = (distSq > (IS_WEB ? 950 * 950 : 420 * 420) && !el.tags?.['roof:shape'])
      ? 'flat'
      : classifyRoofShape(el.tags, styleId, topH, areaM2, cx, cz);
    const span = Math.min(maxX - minX, maxZ - minZ);
    const explicitRoofH = parseLengthM(el.tags?.['roof:height']);
    let ridgeH = explicitRoofH ?? (
      roofShape === 'dome'
        ? Math.min(5.2, Math.max(1.8, span * 0.30))
        : roofShape === 'skillion'
          ? Math.min(2.6, Math.max(1.0, span * 0.16))
          : styleId === 3
            ? Math.min(2.2, Math.max(1.1, span * 0.11))
            : Math.min(3.6, Math.max(1.3, span * 0.24))
    );
    if (topH - minH < 2.2) roofShape = 'flat';
    const eaveH = roofShape === 'flat' ? topH : Math.max(minH + 0.6, topH - ridgeH * 0.40);
    const peakH = eaveH + ridgeH;

    const starOk = roofShape !== 'flat' && roofShape !== 'skillion' ? isStarShapedCCW(oriented, cx, cz) : false;
    if (roofShape === 'gabled' && oriented.length !== 4) {
      roofShape = starOk ? 'hipped' : 'flat';
    } else if ((roofShape === 'hipped' || roofShape === 'pyramidal' || roofShape === 'dome') && !starOk) {
      roofShape = 'flat';
    }

    // 3. 지붕 기하 생성 (flat / gabled / hipped / pyramidal / dome / skillion)
    let skillionHeightAt: ((x: number, z: number) => number) | null = null;
    if (roofShape === 'skillion') {
      let cxx = 0, czz = 0, cxz = 0;
      for (const p of oriented) {
        const dx = p.x - cx, dz = p.z - cz;
        cxx += dx * dx; czz += dz * dz; cxz += dx * dz;
      }
      const theta = 0.5 * Math.atan2(2 * cxz, cxx - czz);
      const vx = -Math.sin(theta), vz = Math.cos(theta);
      let vMin = Infinity, vMax = -Infinity;
      for (const p of oriented) {
        const pv = (p.x - cx) * vx + (p.z - cz) * vz;
        if (pv < vMin) vMin = pv;
        if (pv > vMax) vMax = pv;
      }
      const vSpan = Math.max(0.5, vMax - vMin);
      skillionHeightAt = (x: number, z: number) => eaveH + ridgeH * (((x - cx) * vx + (z - cz) * vz - vMin) / vSpan);
      for (let t = 0; t < roofTris.length; t += 3) {
        const a = oriented[roofTris[t]];
        const b = oriented[roofTris[t + 1]];
        const c = oriented[roofTris[t + 2]];
        pushRoofTri(a.x, skillionHeightAt(a.x, a.z), a.z, c.x, skillionHeightAt(c.x, c.z), c.z, b.x, skillionHeightAt(b.x, b.z), b.z, cx, cz, styleId);
      }
    } else if (roofShape === 'gabled' && oriented.length === 4) {
      const e01 = Math.hypot(oriented[1].x - oriented[0].x, oriented[1].z - oriented[0].z)
        + Math.hypot(oriented[3].x - oriented[2].x, oriented[3].z - oriented[2].z);
      const e12 = Math.hypot(oriented[2].x - oriented[1].x, oriented[2].z - oriented[1].z)
        + Math.hypot(oriented[0].x - oriented[3].x, oriented[0].z - oriented[3].z);
      let shift = e12 < e01 ? 1 : 0;
      if ((el.tags?.['roof:orientation'] ?? '').trim().toLowerCase() === 'across') shift = 1 - shift;
      const p0 = oriented[shift % 4];
      const p1 = oriented[(shift + 1) % 4];
      const p2 = oriented[(shift + 2) % 4];
      const p3 = oriented[(shift + 3) % 4];
      const m0 = { x: (p0.x + p1.x) * 0.5, z: (p0.z + p1.z) * 0.5 };
      const m1 = { x: (p2.x + p3.x) * 0.5, z: (p2.z + p3.z) * 0.5 };
      pushRoofTri(p1.x, eaveH, p1.z, p2.x, eaveH, p2.z, m1.x, peakH, m1.z, cx, cz, styleId);
      pushRoofTri(p1.x, eaveH, p1.z, m1.x, peakH, m1.z, m0.x, peakH, m0.z, cx, cz, styleId);
      pushRoofTri(p3.x, eaveH, p3.z, p0.x, eaveH, p0.z, m0.x, peakH, m0.z, cx, cz, styleId);
      pushRoofTri(p3.x, eaveH, p3.z, m0.x, peakH, m0.z, m1.x, peakH, m1.z, cx, cz, styleId);
    } else if (roofShape === 'dome') {
      const midH = eaveH + ridgeH * 0.78;
      const ring55 = oriented.map(p => ({ x: cx + (p.x - cx) * 0.55, z: cz + (p.z - cz) * 0.55 }));
      for (let i = 0; i < oriented.length; i++) {
        const j = (i + 1) % oriented.length;
        const a = oriented[i], b = oriented[j], a2 = ring55[i], b2 = ring55[j];
        pushRoofTri(a.x, eaveH, a.z, b2.x, midH, b2.z, b.x, eaveH, b.z, cx, cz, styleId);
        pushRoofTri(a.x, eaveH, a.z, a2.x, midH, a2.z, b2.x, midH, b2.z, cx, cz, styleId);
        pushRoofTri(a2.x, midH, a2.z, cx, peakH, cz, b2.x, midH, b2.z, cx, cz, styleId);
      }
    } else if (roofShape === 'hipped' || roofShape === 'pyramidal') {
      for (let i = 0; i < oriented.length; i++) {
        const a = oriented[i], b = oriented[(i + 1) % oriented.length];
        pushRoofTri(a.x, eaveH, a.z, cx, peakH, cz, b.x, eaveH, b.z, cx, cz, styleId);
      }
    } else {
      for (let t = 0; t < roofTris.length; t += 3) {
        const a = oriented[roofTris[t]];
        const b = oriented[roofTris[t + 1]];
        const c = oriented[roofTris[t + 2]];
        pushTri(a.x, eaveH, a.z, c.x, eaveH, c.z, b.x, eaveH, b.z, 0, 1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
      }
      // 근·중거리 평지붕 건물에 옥상 난간(파라펫) + 옥탑 기계실/실외기 박스를 절차적으로 올려 스카이라인 디테일을 보강
      const detailR2 = IS_WEB ? 720 * 720 : 480 * 480;
      if (distSq <= detailR2 && topH >= 8.5 && areaM2 >= 75 && minH <= 0.2) {
        const paraH = styleId === 3 ? 0.65 : topH >= 30 ? 1.15 : 0.90;
        const paraTop = eaveH + paraH;
        const flatStar = isStarShapedCCW(oriented, cx, cz);
        const pIn = flatStar
          ? oriented.map((p) => {
            const d = Math.hypot(cx - p.x, cz - p.z);
            const f = d > 1e-3 ? Math.min(0.16, 0.35 / d) : 0;
            return { x: p.x + (cx - p.x) * f, z: p.z + (cz - p.z) * f };
          })
          : null;
        for (let i = 0; i < oriented.length; i++) {
          const j = (i + 1) % oriented.length;
          const a = oriented[i], b = oriented[j];
          const ex = b.x - a.x, ez = b.z - a.z;
          const eLen = Math.hypot(ex, ez);
          if (eLen < 0.3) continue;
          const nx = ez / eLen, nz = -ex / eLen;
          pushTri(a.x, eaveH, a.z, a.x, paraTop, a.z, b.x, paraTop, b.z, nx, 0, nz, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
          pushTri(a.x, eaveH, a.z, b.x, paraTop, b.z, b.x, eaveH, b.z, nx, 0, nz, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
          if (pIn) {
            const ai = pIn[i], bi = pIn[j];
            pushTri(a.x, paraTop, a.z, bi.x, paraTop, bi.z, b.x, paraTop, b.z, 0, 1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
            pushTri(a.x, paraTop, a.z, ai.x, paraTop, ai.z, bi.x, paraTop, bi.z, 0, 1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
            pushTri(bi.x, eaveH, bi.z, bi.x, paraTop, bi.z, ai.x, paraTop, ai.z, -nx, 0, -nz, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
            pushTri(bi.x, eaveH, bi.z, ai.x, paraTop, ai.z, ai.x, eaveH, ai.z, -nx, 0, -nz, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
          }
        }
        if (flatStar && areaM2 >= 110 && span >= 8.5) {
          let ax = 1, az = 0, bestL = 0;
          for (let i = 0; i < oriented.length; i++) {
            const a = oriented[i], b = oriented[(i + 1) % oriented.length];
            const l = Math.hypot(b.x - a.x, b.z - a.z);
            if (l > bestL) { bestL = l; ax = (b.x - a.x) / l; az = (b.z - a.z) / l; }
          }
          const rx = -az, rz = ax;
          const emitRoofBox = (bx: number, bz: number, y0: number, y1: number, hx: number, hz: number) => {
            const pts = [
              { x: bx - ax * hx - rx * hz, z: bz - az * hx - rz * hz },
              { x: bx + ax * hx - rx * hz, z: bz + az * hx - rz * hz },
              { x: bx + ax * hx + rx * hz, z: bz + az * hx + rz * hz },
              { x: bx - ax * hx + rx * hz, z: bz - az * hx + rz * hz },
            ];
            for (let i = 0; i < 4; i++) {
              const pa = pts[i], pb = pts[(i + 1) % 4];
              const l = Math.hypot(pb.x - pa.x, pb.z - pa.z);
              if (l < 0.1) continue;
              const nx = (pb.z - pa.z) / l, nz = -(pb.x - pa.x) / l;
              pushTri(pa.x, y0, pa.z, pa.x, y1, pa.z, pb.x, y1, pb.z, nx, 0, nz, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
              pushTri(pa.x, y0, pa.z, pb.x, y1, pb.z, pb.x, y0, pb.z, nx, 0, nz, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
            }
            pushTri(pts[0].x, y1, pts[0].z, pts[2].x, y1, pts[2].z, pts[1].x, y1, pts[1].z, 0, 1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
            pushTri(pts[0].x, y1, pts[0].z, pts[3].x, y1, pts[3].z, pts[2].x, y1, pts[2].z, 0, 1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
          };
          const rh = Math.abs(Math.sin(cx * 0.419 + cz * 0.317) * 43758.5453) % 1;
          const hx = Math.min(span * 0.20, 5.0);
          const hz = Math.min(span * 0.16, 3.8);
          if (rh < 0.78) {
            const ph = topH >= 28 ? 3.2 + rh * 2.2 : 2.2 + rh * 1.1;
            emitRoofBox(cx, cz, eaveH, eaveH + ph, hx, hz);
          }
          if (areaM2 >= 260 && span >= 14) {
            const hx2 = Math.min(2.2, span * 0.08);
            const hz2 = Math.min(1.5, span * 0.06);
            const shift = hx + hx2 + 1.0;
            if (shift + hx2 < span * 0.42) {
              const sgn = rh < 0.5 ? 1 : -1;
              emitRoofBox(cx + ax * shift * sgn, cz + az * shift * sgn, eaveH, eaveH + 1.3 + rh * 0.5, hx2, hz2);
            }
          }
        }
      }
    }

    // 4. 외벽 쿼드 (ring 은 +x=동, +z=남 기준 반시계이므로 바깥 법선은 (+dz, 0, -dx))
    let wallPerimM = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const eLen = Math.hypot(b.x - a.x, b.z - a.z);
      if (eLen >= 0.2) wallPerimM += eLen;
    }
    const winBaseH = minH > 0.2 ? minH : 0;
    const winCols = Math.floor(wallPerimM / WINDOW_CELL_M);
    const winRows = Math.floor(Math.max(0, eaveH - winBaseH) / WINDOW_CELL_M);
    const vBot = baseH - winBaseH;
    const vEave = eaveH - winBaseH;
    let uAcc = 0;

    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const ex = b.x - a.x, ez = b.z - a.z;
      const eLen = Math.hypot(ex, ez);
      if (eLen < 0.2) continue;
      const nx = ez / eLen, nz = -ex / eLen;
      const u0 = uAcc;
      const u1 = uAcc + eLen;
      uAcc = u1;
      const hA = skillionHeightAt ? skillionHeightAt(a.x, a.z) : eaveH;
      const hB = skillionHeightAt ? skillionHeightAt(b.x, b.z) : eaveH;
      const vTopA = hA - winBaseH;
      const vTopB = hB - winBaseH;
      pushTri(a.x, baseH, a.z, a.x, hA, a.z, b.x, hB, b.z, nx, 0, nz, cx, cz, u0, vBot, u0, vTopA, u1, vTopB, winCols, winRows, styleId);
      pushTri(a.x, baseH, a.z, b.x, hB, b.z, b.x, baseH, b.z, nx, 0, nz, cx, cz, u0, vBot, u1, vTopB, u1, vBot, winCols, winRows, styleId);
    }

    // 박공(gabled) 양 끝 벽면 삼각형 마감 (벽면 재질과 동일하게 연결)
    if (roofShape === 'gabled' && oriented.length === 4) {
      const e01 = Math.hypot(oriented[1].x - oriented[0].x, oriented[1].z - oriented[0].z)
        + Math.hypot(oriented[3].x - oriented[2].x, oriented[3].z - oriented[2].z);
      const e12 = Math.hypot(oriented[2].x - oriented[1].x, oriented[2].z - oriented[1].z)
        + Math.hypot(oriented[0].x - oriented[3].x, oriented[0].z - oriented[3].z);
      let shift = e12 < e01 ? 1 : 0;
      if ((el.tags?.['roof:orientation'] ?? '').trim().toLowerCase() === 'across') shift = 1 - shift;
      const p0 = oriented[shift % 4];
      const p1 = oriented[(shift + 1) % 4];
      const p2 = oriented[(shift + 2) % 4];
      const p3 = oriented[(shift + 3) % 4];
      const emitGableCap = (ga: { x: number; z: number }, gb: { x: number; z: number }) => {
        const gex = gb.x - ga.x, gez = gb.z - ga.z;
        const gLen = Math.hypot(gex, gez);
        if (gLen < 0.2) return;
        const gnx = gez / gLen, gnz = -gex / gLen;
        const mx = (ga.x + gb.x) * 0.5, mz = (ga.z + gb.z) * 0.5;
        pushTri(ga.x, eaveH, ga.z, mx, peakH, mz, gb.x, eaveH, gb.z, gnx, 0, gnz, cx, cz, 0, vEave, gLen * 0.5, peakH - winBaseH, gLen, vEave, winCols, winRows, styleId);
      };
      emitGableCap(p0, p1);
      emitGableCap(p2, p3);
    }

    pickBuilder.add(cx, cz, topH, baseH, oriented);
    buildingCount++;
  }

  if (buildingCount === 0 || posOut.length === 0) return null;
  return {
    pick: pickBuilder.finish(),
    positions: new Float32Array(posOut),
    normals: new Float32Array(normOut),
    groundPos: new Float32Array(gndOut),
    wallCoords: new Float32Array(winOut),
    styles: new Float32Array(styleOut),
    buildingCount,
    vertexCount: posOut.length / 3,
  };
}

export const BUILDING_HEIGHT_HALF_M = IS_WEB ? 1600 : 1200;
export const BUILDING_HEIGHT_TEX_SIZE = IS_WEB ? 1024 : 512;

export function createEmptyBuildingHeightTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 건물 발자국 폴리곤(`BuildingPickIndex`)을 512×512 높이장 텍스처(`±1200 m`)로 스캔라인 래스터화합니다.
 * - 지형 DEM 은 건물 메시와의 간섭을 막기 위해 `flattenDemForBuildingsAsync` 로 건물 높이를 평탄화하므로,
 *   지형(땅·도로·인도)과 이웃 건물 외벽·옥상에 건물 그림자를 드리우기 위해 이 전용 2D 건물 높이장을 사용합니다.
 * - 인코딩: `hM = (tex.r + tex.g) * 255.0 + tex.b` (0 ~ 511 m 범위, 하드웨어 LinearFilter 호환).
 */
export function buildBuildingHeightTexture(
  pick: BuildingPickIndex | undefined | null,
  halfM = BUILDING_HEIGHT_HALF_M,
  size = BUILDING_HEIGHT_TEX_SIZE,
): { texture: THREE.DataTexture; halfM: number } | null {
  if (!pick || pick.count <= 0) return null;
  const natRgba = nativeBuildingHeightTexSync(pick.count, size, halfM, pick.topH, pick.ringStart, pick.ring);
  if (natRgba) {
    const texture = new THREE.DataTexture(natRgba, size, size, THREE.RGBAFormat);
    texture.colorSpace = THREE.NoColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.needsUpdate = true;
    return { texture, halfM };
  }
  const hGrid = new Float32Array(size * size);
  const scale = size / (2 * halfM);
  const xs: number[] = [];

  for (let i = 0; i < pick.count; i++) {
    const s0 = pick.ringStart[i];
    const s1 = pick.ringStart[i + 1];
    const nPts = s1 - s0;
    if (nPts < 3) continue;
    const h = Math.max(0, Math.min(510, pick.topH[i]));
    if (h < 1.5) continue;

    let minZ = Infinity;
    let maxZ = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    for (let j = s0; j < s1; j++) {
      const x = pick.ring[2 * j];
      const z = pick.ring[2 * j + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    if (maxX < -halfM || minX > halfM || maxZ < -halfM || minZ > halfM) continue;

    const r0 = Math.max(0, Math.min(size - 1, Math.floor((minZ + halfM) * scale)));
    const r1 = Math.max(0, Math.min(size - 1, Math.ceil((maxZ + halfM) * scale)));

    for (let r = r0; r <= r1; r++) {
      const z = (r + 0.5) / scale - halfM;
      xs.length = 0;
      for (let j = s0, k = s1 - 1; j < s1; k = j++) {
        const xj = pick.ring[2 * j], zj = pick.ring[2 * j + 1];
        const xk = pick.ring[2 * k], zk = pick.ring[2 * k + 1];
        if ((zj <= z && zk > z) || (zk <= z && zj > z)) {
          const xInt = xj + ((z - zj) * (xk - xj)) / (zk - zj);
          xs.push(xInt);
        }
      }
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      const rowOff = r * size;
      for (let p = 0; p + 1 < xs.length; p += 2) {
        const c0 = Math.max(0, Math.min(size - 1, Math.floor((xs[p] + halfM) * scale)));
        const c1 = Math.max(0, Math.min(size - 1, Math.ceil((xs[p + 1] + halfM) * scale)));
        for (let c = c0; c <= c1; c++) {
          if (h > hGrid[rowOff + c]) hGrid[rowOff + c] = h;
        }
      }
    }
  }

  const rgba = new Uint8Array(size * size * 4);
  for (let idx = 0; idx < size * size; idx++) {
    const h = hGrid[idx];
    const o = idx * 4;
    if (h > 0) {
      const rByte = Math.min(255, Math.floor(h));
      const gByte = Math.min(255, Math.floor(Math.max(0, h - 255)));
      const bByte = Math.min(255, Math.round((h - Math.floor(h)) * 255));
      rgba[o] = rByte;
      rgba[o + 1] = gByte;
      rgba[o + 2] = bByte;
      rgba[o + 3] = 255;
    } else {
      rgba[o + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(rgba, size, size, THREE.RGBAFormat);
  texture.colorSpace = THREE.NoColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return { texture, halfM };
}

/** `BuildingMeshData` -> Three.js `BufferGeometry` 래퍼 */
export function createBuildingThreeGeometry(data: BuildingMeshData): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geo.setAttribute('aGroundPos', new THREE.BufferAttribute(data.groundPos, 2));
  geo.setAttribute('aWallCoord', new THREE.BufferAttribute(data.wallCoords, 4));
  geo.setAttribute('aStyle', new THREE.BufferAttribute(data.styles ?? new Float32Array(data.vertexCount), 1));
  return geo;
}

import { packBuildingMeshData, unpackBuildingMeshData } from './buildingMeshCodec';
export { packBuildingMeshData, unpackBuildingMeshData };

async function readBuildingMeshDiskCache(key: string): Promise<BuildingMeshData | null> {
  const compressed = await readAuxBinaryCache(`bldmesh_v3_${key}`);
  if (!compressed || compressed.byteLength === 0) return null;
  try {
    const raw = (await nativeGunzipAsync(compressed)) ?? gunzipSync(compressed);
    return unpackBuildingMeshData(raw);
  } catch { return null; }
}
async function writeBuildingMeshDiskCache(key: string, data: BuildingMeshData): Promise<void> {
  try {
    const raw = packBuildingMeshData(data);
    const gz = (await nativeGzipAsync(raw)) ?? gzipSync(raw);
    writeAuxBinaryCache(`bldmesh_v3_${key}`, gz);
  } catch { /* ignore */ }
}

const buildingCache = new Map<string, BuildingMeshData | null>();
function cacheKey(lat: number, lon: number, radiusM: number): string {
  return `${lat.toFixed(3)}|${lon.toFixed(3)}|${Math.round(radiusM)}`;
}

const BUILDING_MVT_LAYERS = new Set(['building']);

function ringCenterTile(ring: { x: number; y: number }[]): { cx: number; cy: number } {
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < ring.length; i++) {
    sx += ring[i].x;
    sy += ring[i].y;
  }
  return { cx: sx / ring.length, cy: sy / ring.length };
}

/** 건물 받기 진행: 끝난 타일 수와 받을 타일 수. `total` 이 0 이면 전체를 모르는 것입니다(예비 경로로 한 번에 받는 중). */
export interface BuildingFetchProgress {
  done: number;
  total: number;
}

async function fetchBuildingsFromMvt(
  lat: number,
  lon: number,
  radiusM: number,
  signal: AbortSignal,
  onProgress?: (p: BuildingFetchProgress) => void,
  forceRefresh = false,
): Promise<{ elements: OsmBuildingElement[]; partial: boolean }> {
  const tiles = tileListForRadius(lat, lon, radiusM, 14);
  let done = 0;
  onProgress?.({ done, total: tiles.length });
  const results = await Promise.all(
    tiles.map(async (tc) => {
      try {
        const raw = await fetchMvtTileRaw(tc, { signal, forceRefresh });
        const layers = decodeMvtTile(raw, BUILDING_MVT_LAYERS);
        return { tc, bld: layers.building ?? null };
      } catch {
        return null;
      } finally {
        done += 1;
        onProgress?.({ done, total: tiles.length });
      }
    }),
  );
  const okTiles = results.filter((r): r is NonNullable<typeof r> => r !== null);
  if (okTiles.length === 0) throw new Error('MVT building tiles unavailable');

  const elements: OsmBuildingElement[] = [];
  let lastYield = Date.now();
  for (const { tc, bld } of okTiles) {
    if (signal.aborted) throw new Error('aborted');
    if (!bld) continue;
    let featIdx = 0;
    for (const f of bld.features) {
      if ((++featIdx & 127) === 0 && Date.now() - lastYield >= 10) {
        await new Promise<void>(r => setTimeout(r, 0));
        lastYield = Date.now();
        if (signal.aborted) throw new Error('aborted');
      }
      if (f.type !== 3) continue;
      if (f.props.hide_3d === true || f.props.hide_3d === 1 || f.props.hide_3d === 'true') continue;
      const rawH = typeof f.props.render_height === 'number' ? f.props.render_height : undefined;
      const bClass = typeof f.props.building === 'string' ? f.props.building
        : typeof f.props.class === 'string' ? f.props.class
        : typeof f.props.type === 'string' ? f.props.type : undefined;
      const needsInfer = isUntaggedLowHeight(rawH, bClass);
      const h = Math.max(3.5, Math.min(MAX_RENDER_HEIGHT_M, rawH ?? 9));
      const minH = typeof f.props.render_min_height === 'number' ? Math.max(0, f.props.render_min_height) : 0;
      const rShape = typeof f.props['roof:shape'] === 'string' ? f.props['roof:shape']
        : typeof f.props.roof_shape === 'string' ? f.props.roof_shape : undefined;
      const rHeight = typeof f.props['roof:height'] === 'number' ? String(f.props['roof:height'])
        : typeof f.props['roof:height'] === 'string' ? f.props['roof:height']
        : typeof f.props.roof_height === 'number' ? String(f.props.roof_height) : undefined;
      for (const ring of extractOuterRings(f.rings)) {
        if (ring.length < 3 || Math.abs(ringSignedArea(ring)) < 1) continue;
        const { cx, cy } = ringCenterTile(ring);
        if (cx < 0 || cx >= bld.extent || cy < 0 || cy >= bld.extent) continue;
        const tags: Record<string, string | undefined> = { height: h.toFixed(2) };
        if (needsInfer) tags._infer_low = '1';
        if (minH > 0.2) tags.min_height = minH.toFixed(2);
        if (bClass) tags.building = bClass;
        if (rShape) tags['roof:shape'] = rShape;
        if (rHeight) tags['roof:height'] = rHeight;
        elements.push({ tags, geometry: ring.map((pt) => tilePointToLonLat(tc.x, tc.y, tc.z, pt.x, pt.y, bld.extent)) });
      }
    }
  }
  applyLowRiseHeightInference(elements, lat, lon);
  return { elements, partial: okTiles.length < tiles.length };
}

async function fetchBuildingsFromOverpass(
  lat: number,
  lon: number,
  radiusM: number,
  signal: AbortSignal,
): Promise<OsmBuildingElement[]> {
  const query = `[out:json][timeout:10];(way["building"](around:${Math.round(radiusM)},${lat.toFixed(5)},${lon.toFixed(5)});relation["building"](around:${Math.round(radiusM)},${lat.toFixed(5)},${lon.toFixed(5)}););out tags geom;`;
  for (const base of OVERPASS_URLS) {
    if (signal.aborted) break;
    try {
      const res = await fetch(`${base}?data=${encodeURIComponent(query)}`, { signal });
      if (!res.ok) continue;
      const json = await res.json();
      const rawEls: any[] = Array.isArray(json?.elements) ? json.elements : [];
      const out: OsmBuildingElement[] = [];
      for (const el of rawEls) {
        if (Array.isArray(el?.geometry)) {
          out.push(el);
        } else if (el?.type === 'relation' && Array.isArray(el.members)) {
          for (const m of el.members) {
            if (m?.role === 'outer' && Array.isArray(m.geometry)) {
              out.push({ id: el.id, tags: el.tags, geometry: m.geometry });
            }
          }
        }
      }
      return out;
    } catch {
      // 다음 미러 시도
    }
  }
  throw new Error('Overpass building fetch failed');
}

function explicitStyleHint(tags?: Record<string, string | undefined>): number {
  const kind = (tags?.building ?? '').trim().toLowerCase();
  if (!kind || kind === 'yes') return -1;
  if (
    kind === 'apartments' || kind === 'residential' || kind === 'dormitory' ||
    kind === 'house' || kind === 'detached' || kind === 'semidetached_house' ||
    kind === 'terrace' || kind === 'bungalow' || kind === 'cabin' || kind === 'hut'
  ) return 0;
  if (
    kind === 'office' || kind === 'commercial' || kind === 'hotel' ||
    kind === 'hospital' || kind === 'university' || kind === 'government' ||
    kind === 'tower' || kind === 'train_station' || kind === 'transportation'
  ) return 1;
  if (
    kind === 'retail' || kind === 'supermarket' || kind === 'school' ||
    kind === 'public' || kind === 'civic' || kind === 'church' ||
    kind === 'cathedral' || kind === 'temple' || kind === 'shrine' || kind === 'stadium'
  ) return 2;
  if (
    kind === 'industrial' || kind === 'warehouse' || kind === 'garage' ||
    kind === 'garages' || kind === 'carport' || kind === 'shed' ||
    kind === 'farm' || kind === 'greenhouse' || kind === 'kiosk' || kind === 'roof'
  ) return 3;
  return -1;
}

function explicitRoofHint(tags?: Record<string, string | undefined>): number {
  const rs = (tags?.['roof:shape'] ?? '').trim().toLowerCase();
  if (rs === 'flat') return 0;
  if (rs === 'gabled' || rs === 'half-hipped') return 1;
  if (rs === 'hipped' || rs === 'mansard') return 2;
  if (rs === 'pyramidal' || rs === 'cone' || rs === 'onion') return 3;
  if (rs === 'dome' || rs === 'round') return 4;
  if (rs === 'skillion') return 5;
  const kind = (tags?.building ?? '').trim().toLowerCase();
  if (kind === 'church' || kind === 'cathedral') return 3;
  if (kind === 'temple' || kind === 'shrine') return 2;
  return -1;
}

async function buildMergedBuildingGeometryNative(
  elements: OsmBuildingElement[],
  centerLat: number,
  centerLon: number,
  maxRadiusM = BUILDING_RADIUS_M,
): Promise<BuildingMeshData | null> {
  if (elements.length === 0) return null;
  let totalPts = 0;
  for (let i = 0; i < elements.length; i++) {
    const g = elements[i].geometry;
    if (g && g.length >= 3) totalPts += g.length;
  }
  if (totalPts < 3) return null;

  const elemMeta = new Float64Array(elements.length * 7);
  const elemCoords = new Float64Array(totalPts * 2);
  let validCount = 0;
  let coordIdx = 0;
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    const g = el.geometry;
    if (!g || g.length < 3) continue;
    const mOff = validCount * 7;
    elemMeta[mOff + 0] = g.length;
    elemMeta[mOff + 1] = estimateBuildingHeightM(el.tags);
    elemMeta[mOff + 2] = estimateBuildingMinHeightM(el.tags);
    elemMeta[mOff + 3] = explicitStyleHint(el.tags);
    elemMeta[mOff + 4] = explicitRoofHint(el.tags);
    elemMeta[mOff + 5] = parseLengthM(el.tags?.['roof:height']) ?? -1;
    elemMeta[mOff + 6] = (el.tags?.['roof:orientation'] ?? '').trim().toLowerCase() === 'across' ? 1 : 0;
    for (let j = 0; j < g.length; j++) {
      elemCoords[coordIdx++] = g[j].lat;
      elemCoords[coordIdx++] = g[j].lon;
    }
    validCount++;
  }
  if (validCount === 0) return null;
  return nativeBuildBuildings(
    validCount,
    centerLat,
    centerLon,
    maxRadiusM,
    elemMeta.subarray(0, validCount * 7),
    elemCoords.subarray(0, coordIdx),
  );
}

/**
 * 관측 위치 주변 반경 1 km 건물을 OpenFreeMap MVT(1차) / Overpass(예비)에서 조회해 병합 기하를 반환합니다.
 * 네트워크 실패 시에는 `null`을 캐시하지 않고 예외를 던져 호출부에서 재시도할 수 있게 합니다.
 * `onProgress` 는 타일이 하나 끝날 때마다 불립니다(샌드박스의 "주변 불러오는 중 · 건물 62 %" 막대). 캐시에 있으면 한 번도 안 불립니다.
 */
export async function fetchNearbyBuildings(
  lat: number,
  lon: number,
  opts: { radiusM?: number; signal?: AbortSignal; forceRefresh?: boolean; onProgress?: (p: BuildingFetchProgress) => void } = {},
): Promise<BuildingMeshData | null> {
  if (!riversOn()) return fetchBuildingMesh(lat, lon, opts);
  const [mesh, bridges] = await Promise.all([fetchBuildingMesh(lat, lon, opts), loadBridgeSet(lat, lon, mvtBridgeLoader)]);
  return mesh ? { ...mesh, bridges: bridges.decks } : null;
}

async function fetchBuildingMesh(
  lat: number,
  lon: number,
  opts: { radiusM?: number; signal?: AbortSignal; forceRefresh?: boolean; onProgress?: (p: BuildingFetchProgress) => void } = {},
): Promise<BuildingMeshData | null> {
  const radiusM = opts.radiusM ?? BUILDING_RADIUS_M;
  const key = cacheKey(lat, lon, radiusM);
  const forceRefresh = Boolean(opts.forceRefresh);
  if (!forceRefresh && buildingCache.has(key)) {
    const hit = buildingCache.get(key)!;
    buildingCache.delete(key);
    buildingCache.set(key, hit);
    return hit;
  }

  if (!forceRefresh) {
    const diskHit = await readBuildingMeshDiskCache(key);
    if (diskHit) {
      buildingCache.set(key, diskHit);
      while (buildingCache.size > CACHE_MAX) {
        const oldest = buildingCache.keys().next().value;
        if (oldest !== undefined) buildingCache.delete(oldest);
      }
      return diskHit;
    }
  }

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), IS_WEB ? 30_000 : 24_000);
  const onAbort = () => ctl.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let elements: OsmBuildingElement[];
    let partialMvt = false;
    const mvtCtl = new AbortController();
    const mvtTimer = setTimeout(() => mvtCtl.abort(), IS_WEB ? 20_000 : 12_000);
    const onOuterAbort = () => mvtCtl.abort();
    ctl.signal.addEventListener('abort', onOuterAbort, { once: true });
    try {
      const mvtRes = await fetchBuildingsFromMvt(lat, lon, radiusM, mvtCtl.signal, opts.onProgress, forceRefresh);
      elements = mvtRes.elements;
      partialMvt = mvtRes.partial;
    } catch (mvtErr) {
      if (ctl.signal.aborted) throw mvtErr;
      opts.onProgress?.({ done: 0, total: 0 });   // 예비 경로는 한 번에 받으므로 전체를 모릅니다
      elements = await fetchBuildingsFromOverpass(lat, lon, Math.min(radiusM, 1000), ctl.signal);
    } finally {
      clearTimeout(mvtTimer);
      ctl.signal.removeEventListener('abort', onOuterAbort);
    }
    const data =
      (await buildMergedBuildingGeometryNative(elements, lat, lon, radiusM)) ??
      buildMergedBuildingGeometry(elements, lat, lon, radiusM);
    if (!partialMvt) {
      buildingCache.set(key, data);
      if (data && data.vertexCount > 0) void writeBuildingMeshDiskCache(key, data);
    } else {
      if (data && data.vertexCount > 0) data.partial = true;
      buildingCache.delete(key);
    }
    while (buildingCache.size > CACHE_MAX) {
      const oldest = buildingCache.keys().next().value;
      if (oldest !== undefined) buildingCache.delete(oldest);
      else break;
    }
    return data;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}
