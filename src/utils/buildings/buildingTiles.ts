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
import { cellKeyOf } from '../terrain/viewCells';
import { concatPickIndex, createPickIndexBuilder, type BuildingPickIndex } from './buildingPick';
import { loadBakedBuildings, type PackedBuildings } from './bakedBuildings';
import { BAKED_FROM_M } from './bakedTileCodec';
import { prepareFarVerts } from './farVerts';
import { hasCustomBldMeshAt } from '../geo/geoTileRouter';
import { applyLowRiseHeightInference, isUntaggedLowHeight } from './buildingHeightInfer';
import { nativeBuildBuildings, nativeBuildingHeightTexAsync, nativeBuildingHeightTexSync, nativeGzipAsync, nativeGunzipAsync } from '../../../modules/native-bake';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';
import { gzipSync, gunzipSync } from 'fflate';
import { getOverpassUrls } from '../../config/endpoints';
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { perfBegin, perfEnd, perfMark } from '../perf/appPerf';
import { loadBridgeSet, type BridgeDeck, type TunnelPortal } from './bridgeDecks';
import { prebuildDeckMesh } from './deckMeshNative';
import {
  fetchPlateau3dOverlay,
  mergePlateauIntoBuildingMesh,
  PLATEAU_LOD2_RADIUS_M,
  suppressOverlappingOsmElements,
} from './plateauMeshTiles';

const IS_WEB = isBrowserRuntime();

export const BUILDING_RADIUS_M: number = PIPELINE_THRESHOLDS.lod.detailEndM;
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
  /** 다리·고가 상판 및 터널 포탈(기하에는 안 섞고 `BuildingField` 가 따로 만듭니다). */
  bridges?: BridgeDeck[];
  tunnelPortals?: TunnelPortal[];
  /** 정밀 3D 건물 로딩이 끝난 반경(m). 모바일 상한으로 일찍 멈추면 그 거리부터 원거리 실루엣을 띄웁니다. */
  detailEndM?: number;
  /** 정밀 3D 건물(PLATEAU)을 놓은 거리(m). 미리 만든 타일과 함께 쓸 때만 */
  fineM?: number;
  /** 미리 만든 타일에서 온 먼 쪽 건물(정점은 위 배열에 없음 — `vertexCount` 밖, `buildingCount` · `pick` 에는 들어 있음). */
  packed?: PackedBuildings;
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
  return Math.min(MAX_RENDER_HEIGHT_M, Math.max(0.2, meters));
}

const ROOF_DIR_CARDINALS: Record<string, number> = {
  n: 0, nne: 22.5, ne: 45, ene: 67.5,
  e: 90, ese: 112.5, se: 135, sse: 157.5,
  s: 180, ssw: 202.5, sw: 225, wsw: 247.5,
  w: 270, wnw: 292.5, nw: 315, nnw: 337.5,
};

function parseRoofDirectionDeg(raw: string | undefined): number | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s in ROOF_DIR_CARDINALS) return ROOF_DIR_CARDINALS[s];
  const n = parseFloat(s);
  if (!Number.isFinite(n)) return null;
  return ((n % 360) + 360) % 360;
}

/**
 * OSM 태그(`height` → `building:levels` → `building=*` 분류 기본값)로 건물 높이(m) 추정.
 */
function buildingKindTag(tags?: Record<string, string | undefined>): string {
  const b = (tags?.building ?? '').trim().toLowerCase();
  if (b && b !== 'yes') return b;
  const bp = (tags?.['building:part'] ?? '').trim().toLowerCase();
  if (bp && bp !== 'yes' && bp !== 'no' && bp !== 'part') return bp;
  return b || bp || 'yes';
}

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

  const kind = buildingKindTag(tags);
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
  const kind = buildingKindTag(tags);
  if (kind && kind !== 'yes' && kind !== 'part') {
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

type RoofShape =
  | 'flat'
  | 'gabled'
  | 'hipped'
  | 'pyramidal'
  | 'dome'
  | 'skillion'
  | 'mansard'
  | 'half-hipped'
  | 'sawtooth';

function roofRegionCode(lat: number, lon: number): number {
  if (lat >= 33.0 && lat <= 39.2 && lon >= 124.4 && lon <= 129.5) return 1; // Korea
  if (lat >= 24.0 && lat <= 46.0 && lon > 129.5 && lon <= 146.5) return 2;  // Japan
  if (lat >= 35.0 && lat <= 71.0 && lon >= -11.0 && lon <= 40.0) return 3; // Europe
  return 0; // North America / Global
}

function classifyRoofShape(
  tags: Record<string, string | undefined> | undefined,
  styleId: number,
  topH: number,
  areaM2: number,
  cx: number,
  cz: number,
  region: number,
): RoofShape {
  const rs = (tags?.['roof:shape'] ?? '').trim().toLowerCase();
  if (rs === 'gabled') return 'gabled';
  if (rs === 'half-hipped' || rs === 'gambrel') return 'half-hipped';
  if (rs === 'hipped') return 'hipped';
  if (rs === 'mansard') return 'mansard';
  if (rs === 'sawtooth') return 'sawtooth';
  if (rs === 'pyramidal' || rs === 'cone' || rs === 'onion') return 'pyramidal';
  if (rs === 'dome' || rs === 'round') return 'dome';
  if (rs === 'skillion') return 'skillion';
  if (rs === 'flat') return 'flat';

  const kind = buildingKindTag(tags);
  if (kind === 'church' || kind === 'cathedral') return 'pyramidal';
  if (kind === 'temple' || kind === 'shrine') return 'half-hipped';

  const h = Math.abs(Math.sin(cx * 0.271 + cz * 0.193 + 1.7) * 43758.5453) % 1;
  if (region === 1) { // Korea
    if (styleId === 0 && topH <= 9.5 && areaM2 < 240) {
      if (h < 0.38) return 'gabled';
      if (h < 0.52) return 'hipped';
      if (h < 0.58) return 'half-hipped';
      return 'flat';
    }
    if (styleId === 2 && topH <= 12.5 && areaM2 < 450) {
      if (h < 0.16) return 'gabled';
      if (h < 0.24) return 'hipped';
      return 'flat';
    }
    if (styleId === 3 && topH <= 11.5 && areaM2 >= 220) {
      if (h < 0.42) return 'gabled';
      if (h < 0.60) return 'sawtooth';
      return 'flat';
    }
    return 'flat';
  }
  if (region === 2) { // Japan
    if (styleId === 0 && topH <= 10.5 && areaM2 < 280) {
      if (h < 0.54) return 'gabled';
      if (h < 0.82) return 'hipped';
      if (h < 0.92) return 'half-hipped';
      return 'flat';
    }
    if (styleId === 2 && topH <= 12.5 && areaM2 < 450) {
      if (h < 0.28) return 'gabled';
      if (h < 0.46) return 'hipped';
      return 'flat';
    }
    if (styleId === 3 && topH <= 11.5 && areaM2 >= 220) {
      if (h < 0.48) return 'gabled';
      if (h < 0.64) return 'sawtooth';
      return 'flat';
    }
    return 'flat';
  }
  if (region === 3) { // Europe
    if (styleId === 0 && topH <= 12.5 && areaM2 < 320) {
      if (h < 0.52) return 'gabled';
      if (h < 0.76) return 'hipped';
      if (h < 0.90) return 'mansard';
      return 'flat';
    }
    if ((styleId === 0 || styleId === 2) && topH > 12.5 && topH <= 24.0 && areaM2 < 750) {
      if (h < 0.36) return 'mansard';
      if (h < 0.60) return 'hipped';
      return 'flat';
    }
    if (styleId === 2 && topH <= 12.5 && areaM2 < 450) {
      if (h < 0.36) return 'gabled';
      if (h < 0.58) return 'hipped';
      if (h < 0.72) return 'mansard';
      return 'flat';
    }
    if (styleId === 3 && topH <= 11.5 && areaM2 >= 220) {
      if (h < 0.40) return 'gabled';
      if (h < 0.62) return 'sawtooth';
      return 'flat';
    }
    return 'flat';
  }
  // North America / Global
  if (styleId === 0 && topH <= 9.5 && areaM2 < 260) {
    if (h < 0.58) return 'gabled';
    if (h < 0.84) return 'hipped';
    return 'flat';
  }
  if (styleId === 2 && topH <= 12.5 && areaM2 < 450) {
    if (h < 0.22) return 'gabled';
    if (h < 0.36) return 'hipped';
    return 'flat';
  }
  if (styleId === 3 && topH <= 11.5 && areaM2 >= 220) {
    if (h < 0.42) return 'gabled';
    if (h < 0.56) return 'sawtooth';
    return 'flat';
  }
  return 'flat';
}

interface ObbFrame {
  ax: number; az: number;
  rx: number; rz: number;
  ox: number; oz: number;
  lenU: number; lenV: number;
}

function computeObbFrame(
  pts: { x: number; z: number }[],
  cx: number,
  cz: number,
  across: boolean,
): ObbFrame {
  let ax = 1, az = 0, bestL = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    if (l > bestL) { bestL = l; ax = (b.x - a.x) / l; az = (b.z - a.z) / l; }
  }
  let rx = -az, rz = ax;
  const projRange = (ux: number, uz: number): [number, number] => {
    let lo = Infinity, hi = -Infinity;
    for (const p of pts) {
      const d = (p.x - cx) * ux + (p.z - cz) * uz;
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    }
    return [lo, hi];
  };
  let [uMin, uMax] = projRange(ax, az);
  let [vMin, vMax] = projRange(rx, rz);
  let lenU = uMax - uMin, lenV = vMax - vMin;
  if ((lenV > lenU) !== across) {
    [ax, rx] = [rx, ax];
    [az, rz] = [rz, az];
    [uMin, vMin] = [vMin, uMin];
    [uMax, vMax] = [vMax, uMax];
    [lenU, lenV] = [lenV, lenU];
  }
  const uMid = 0.5 * (uMin + uMax);
  const vMid = 0.5 * (vMin + vMax);
  return {
    ax, az, rx, rz,
    ox: cx + ax * uMid + rx * vMid,
    oz: cz + az * uMid + rz * vMid,
    lenU: Math.max(0.5, lenU),
    lenV: Math.max(0.5, lenV),
  };
}

function clipPolyByLine(
  poly: { x: number; z: number }[],
  ox: number, oz: number, rx: number, rz: number, sideSign: number,
): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  const n = poly.length;
  if (n < 3) return out;
  const evalS = (p: { x: number; z: number }) => sideSign * ((p.x - ox) * rx + (p.z - oz) * rz);
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const da = evalS(a), db = evalS(b);
    const inA = da >= -1e-6, inB = db >= -1e-6;
    if (inA) out.push(a);
    if ((inA && !inB) || (!inA && inB)) {
      const denom = da - db;
      if (Math.abs(denom) > 1e-9) {
        const t = Math.max(0, Math.min(1, da / denom));
        const ip = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        const last = out[out.length - 1];
        if (!last || Math.hypot(ip.x - last.x, ip.z - last.z) > 1e-4) out.push(ip);
      }
    }
  }
  if (out.length >= 2) {
    const f = out[0], l = out[out.length - 1];
    if (Math.hypot(l.x - f.x, l.z - f.z) < 1e-4) out.pop();
  }
  return out;
}

function makeEaveRing(
  pts: { x: number; z: number }[],
  cx: number,
  cz: number,
  outM: number,
): { x: number; z: number }[] {
  return pts.map((p) => {
    const dx = p.x - cx, dz = p.z - cz;
    const d = Math.hypot(dx, dz);
    const sc = d > 1e-3 ? (d + outM) / d : 1;
    return { x: cx + dx * sc, z: cz + dz * sc };
  });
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

interface MajorRoadSeg { ax: number; az: number; bx: number; bz: number }
const MAJOR_ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary']);
const WALL_MODE_ROAD = 0.2;
const WALL_MODE_OCCLUDED = 0.4;
/** 유리/콘크리트 면별 구분이 실제로 식별되는 근거리(m) — 4km 전체 대비 ~3%만 연산해 메인스레드 지연을 없앰 */
const WALL_TAG_RADIUS_M = 650;

function buildWallExposureEvaluator(
  elements: OsmBuildingElement[],
  majorRoads: MajorRoadSeg[] | undefined,
  mPerDegLat: number,
  mPerDegLon: number,
  centerLat: number,
  centerLon: number,
) {
  const B_CELL = 32;
  const INDEX_R = WALL_TAG_RADIUS_M + 60;
  const bGrid = new Map<number, number[]>();
  const boxes: { minX: number; maxX: number; minZ: number; maxZ: number; topH: number }[] = [];
  const hashKey = (ix: number, iz: number) => ix * 73856093 ^ iz * 19349663;

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el.geometry || el.geometry.length < 3) continue;
    const p0 = el.geometry[0];
    const approxX = (p0.lon - centerLon) * mPerDegLon;
    const approxZ = -(p0.lat - centerLat) * mPerDegLat;
    if (Math.abs(approxX) > INDEX_R + 80 || Math.abs(approxZ) > INDEX_R + 80) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const pt of el.geometry) {
      const x = (pt.lon - centerLon) * mPerDegLon;
      const z = -(pt.lat - centerLat) * mPerDegLat;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    if (maxX < -INDEX_R || minX > INDEX_R || maxZ < -INDEX_R || minZ > INDEX_R) continue;
    const bi = boxes.length;
    boxes.push({ minX, maxX, minZ, maxZ, topH: estimateBuildingHeightM(el.tags) });
    const x0 = Math.floor(minX / B_CELL), x1 = Math.floor(maxX / B_CELL);
    const z0 = Math.floor(minZ / B_CELL), z1 = Math.floor(maxZ / B_CELL);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const k = hashKey(ix, iz);
        const arr = bGrid.get(k);
        if (arr) arr.push(bi); else bGrid.set(k, [bi]);
      }
    }
  }

  const R_CELL = 40;
  const rGrid = new Map<number, MajorRoadSeg[]>();
  if (majorRoads && majorRoads.length > 0) {
    for (const s of majorRoads) {
      if (Math.min(Math.abs(s.ax), Math.abs(s.bx)) > INDEX_R + 50 || Math.min(Math.abs(s.az), Math.abs(s.bz)) > INDEX_R + 50) continue;
      const x0 = Math.floor(Math.min(s.ax, s.bx) / R_CELL);
      const x1 = Math.floor(Math.max(s.ax, s.bx) / R_CELL);
      const z0 = Math.floor(Math.min(s.az, s.bz) / R_CELL);
      const z1 = Math.floor(Math.max(s.az, s.bz) / R_CELL);
      for (let ix = x0; ix <= x1; ix++) {
        for (let iz = z0; iz <= z1; iz++) {
          const k = hashKey(ix, iz);
          const arr = rGrid.get(k);
          if (arr) arr.push(s); else rGrid.set(k, [s]);
        }
      }
    }
  }

  const rayAngles = [-0.698, -0.349, 0, 0.349, 0.698];
  const rayDists = [10, 20, 30];
  const maxTagR2 = WALL_TAG_RADIUS_M * WALL_TAG_RADIUS_M;

  return (mx: number, mz: number, nx: number, nz: number, eaveH: number, gx: number, gz: number): number => {
    if (mx * mx + mz * mz > maxTagR2) return 0;
    if (rGrid.size > 0) {
      const rx0 = Math.floor((mx - 35) / R_CELL), rx1 = Math.floor((mx + 35) / R_CELL);
      const rz0 = Math.floor((mz - 35) / R_CELL), rz1 = Math.floor((mz + 35) / R_CELL);
      for (let ix = rx0; ix <= rx1; ix++) {
        for (let iz = rz0; iz <= rz1; iz++) {
          const segs = rGrid.get(hashKey(ix, iz));
          if (!segs) continue;
          for (const s of segs) {
            const dx = s.bx - s.ax, dz = s.bz - s.az;
            const len2 = dx * dx + dz * dz;
            const t = len2 > 1e-4 ? Math.max(0, Math.min(1, ((mx - s.ax) * dx + (mz - s.az) * dz) / len2)) : 0;
            const vx = s.ax + dx * t - mx, vz = s.az + dz * t - mz;
            const d2 = vx * vx + vz * vz;
            if (d2 <= 35 * 35 && d2 > 1e-4) {
              const invD = 1 / Math.sqrt(d2);
              if (nx * vx * invD + nz * vz * invD > 0.3) return WALL_MODE_ROAD;
            }
          }
        }
      }
    }
    const minBlockH = Math.min(eaveH * 0.85, 18);
    let blocked = 0;
    for (const ang of rayAngles) {
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const dx = nx * ca - nz * sa;
      const dz = nx * sa + nz * ca;
      let hit = false;
      for (const dist of rayDists) {
        const px = mx + dx * dist, pz = mz + dz * dist;
        const cand = bGrid.get(hashKey(Math.floor(px / B_CELL), Math.floor(pz / B_CELL)));
        if (!cand) continue;
        for (const bi of cand) {
          const b = boxes[bi];
          if (gx >= b.minX && gx <= b.maxX && gz >= b.minZ && gz <= b.maxZ) continue;
          if (b.topH >= minBlockH && px >= b.minX && px <= b.maxX && pz >= b.minZ && pz <= b.maxZ) {
            hit = true;
            break;
          }
        }
        if (hit) break;
      }
      if (hit) blocked++;
    }
    return blocked / rayAngles.length >= 0.30 ? WALL_MODE_OCCLUDED : 0;
  };
}

/** C++ 네이티브·JS 공통: 생성된 메시의 근거리(≤650m) 외벽에만 styles 소수부(+0.2/+0.4)를 초고속 후처리 태깅합니다. */
function tagNearWallExposure(
  data: BuildingMeshData | null,
  elements: OsmBuildingElement[],
  majorRoads: MajorRoadSeg[],
  centerLat: number,
  centerLon: number,
): BuildingMeshData | null {
  if (!data || !data.styles || data.vertexCount < 3) return data;
  const mPerDegLat = 111320.0;
  const mPerDegLon = 111320.0 * Math.cos((centerLat * Math.PI) / 180);
  const evalFace = buildWallExposureEvaluator(elements, majorRoads, mPerDegLat, mPerDegLon, centerLat, centerLon);
  const pos = data.positions;
  const norm = data.normals;
  const gnd = data.groundPos;
  const styles = data.styles;
  const maxR2 = WALL_TAG_RADIUS_M * WALL_TAG_RADIUS_M;

  for (let v = 0; v + 2 < data.vertexCount; v += 3) {
    const ny = norm[v * 3 + 1];
    if (ny > 0.5 || ny < -0.5) continue;
    const gx = gnd[v * 2], gz = gnd[v * 2 + 1];
    if (gx * gx + gz * gz > maxR2) continue;
    const baseStyle = Math.floor(styles[v] + 0.001);
    if (baseStyle >= 4) continue;
    const i0 = v * 3, i1 = (v + 1) * 3, i2 = (v + 2) * 3;
    const mx = (pos[i0] + pos[i1] + pos[i2]) / 3;
    const mz = (pos[i0 + 2] + pos[i1 + 2] + pos[i2 + 2]) / 3;
    const topY = Math.max(pos[i0 + 1], pos[i1 + 1], pos[i2 + 1]);
    const mode = evalFace(mx, mz, norm[i0], norm[i0 + 2], Math.max(6, topY), gx, gz);
    if (mode > 0) {
      const tagged = baseStyle + mode;
      styles[v] = tagged;
      styles[v + 1] = tagged;
      styles[v + 2] = tagged;
    }
  }
  return data;
}

/**
 * OSM 건물 목록을 단일 병합 버퍼(`BuildingMeshData`)로 변환합니다.
 */
export function buildMergedBuildingGeometry(
  elements: OsmBuildingElement[],
  centerLat: number,
  centerLon: number,
  maxRadiusM = BUILDING_RADIUS_M,
  majorRoads?: MajorRoadSeg[],
): BuildingMeshData | null {
  const mPerDegLat = 111320.0;
  const mPerDegLon = 111320.0 * Math.cos((centerLat * Math.PI) / 180);
  const maxR2 = maxRadiusM * maxRadiusM;
  const region = roofRegionCode(centerLat, centerLon);

  const posOut: number[] = [];
  const normOut: number[] = [];
  const gndOut: number[] = [];
  const winOut: number[] = [];
  const styleOut: number[] = [];
  const pickBuilder = createPickIndexBuilder();
  const evalWallExposure = buildWallExposureEvaluator(elements, majorRoads, mPerDegLat, mPerDegLon, centerLat, centerLon);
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
    const yMin = Math.min(ay, by, cyP);
    const rise = Math.max(ay, by, cyP) - yMin;
    const isSloped = rise > 0.15;
    const wcZ = isSloped ? -1 : 0;
    const wcW = isSloped ? -Math.max(1, Math.round(rise * 10)) : 0;
    const va = isSloped ? ay - yMin : -1;
    const vb = isSloped ? by - yMin : -1;
    const vc = isSloped ? cyP - yMin : -1;
    if (ny < 0) {
      pushTri(ax, ay, az, cxP, cyP, czP, bx, by, bz, -nx, -ny, -nz, gx, gz, 0, vc, 0, vb, 0, va, wcZ, wcW, styleId);
    } else {
      pushTri(ax, ay, az, bx, by, bz, cxP, cyP, czP, nx, ny, nz, gx, gz, 0, va, 0, vb, 0, vc, wcZ, wcW, styleId);
    }
  };

  for (let elIdx = 0; elIdx < elements.length; elIdx++) {
    const el = elements[elIdx];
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
    // 겉모습 씨앗은 건물 첫 점의 경위도(약 1 m 단위) — 어디서 보든, 미리 구워도 같은 건물은 같은 모습(C++ 와 같은 식)
    const seedX = geom[0].lon * 1e5, seedZ = -geom[0].lat * 1e5;
    const styleId = classifyBuildingStyle(el.tags, topH, areaM2, seedX, seedZ);
    const oriented = ccw ? rawPts : [...rawPts].reverse();
    // 근거리(320m 이내)는 곡률 보정을 위해 18m 간격 분할을 유지하고, 중거리(320~550m)는 36m, 원거리(>550m)는 원본 정점을 그대로 써 정점 수를 절감
    const ring = distSq <= (IS_WEB ? 640 * 640 : 320 * 320)
      ? subdivideFootprintXZ(oriented, WALL_SUBDIV_M)
      : distSq <= (IS_WEB ? 1100 * 1100 : 550 * 550)
        ? subdivideFootprintXZ(oriented, WALL_SUBDIV_M * 2)
        : oriented;
    const roofTris = triangulatePolygonXZ(oriented);
    if (roofTris.length < 3) continue;

    const roofAcross = (el.tags?.['roof:orientation'] ?? '').trim().toLowerCase() === 'across';
    const roofDirDeg = parseRoofDirectionDeg(el.tags?.['roof:direction']);
    // 원거리 건물이나 공중 적층 building:part(minH > 0.2)는 명시적 roof:shape 태그가 없으면 평지붕으로 유지
    let roofShape: RoofShape = ((distSq > (IS_WEB ? 950 * 950 : 420 * 420) || minH > 0.2) && !el.tags?.['roof:shape'])
      ? 'flat'
      : classifyRoofShape(el.tags, styleId, topH, areaM2, seedX, seedZ, region);
    const span = Math.min(maxX - minX, maxZ - minZ);
    const explicitRoofH = parseLengthM(el.tags?.['roof:height']);
    const maxRoofH = Math.max(0.4, topH - minH - 0.1);
    const ridgeH = explicitRoofH != null
      ? Math.min(explicitRoofH, maxRoofH)
      : (
        roofShape === 'dome'
          ? Math.min(5.2, Math.max(1.8, span * 0.30))
          : roofShape === 'skillion'
            ? Math.min(2.6, Math.max(1.0, span * 0.16))
            : roofShape === 'mansard'
              ? Math.min(3.4, Math.max(1.8, span * 0.18))
              : roofShape === 'sawtooth'
                ? Math.min(2.2, Math.max(1.1, span * 0.12))
                : styleId === 3
                  ? Math.min(2.2, Math.max(1.1, span * 0.11))
                  : Math.min(3.6, Math.max(1.3, span * 0.24))
      );
    if (topH - minH < 2.2) roofShape = 'flat';
    const eaveH = roofShape === 'flat'
      ? topH
      : explicitRoofH != null
        ? Math.max(minH, topH - ridgeH)
        : Math.max(minH + 0.6, topH - ridgeH * 0.40);
    const peakH = roofShape === 'flat' ? topH : (explicitRoofH != null ? topH : eaveH + ridgeH);

    const starOk = roofShape !== 'flat' && roofShape !== 'skillion' ? isStarShapedCCW(oriented, cx, cz) : false;
    const obb: ObbFrame = roofShape !== 'flat'
      ? computeObbFrame(oriented, cx, cz, roofAcross)
      : { ax: 1, az: 0, rx: 0, rz: 1, ox: cx, oz: cz, lenU: 1, lenV: 1 };

    if (roofShape === 'sawtooth' && (oriented.length !== 4 || obb.lenU < 14)) {
      roofShape = 'gabled';
    }
    if (roofShape === 'half-hipped' && oriented.length !== 4) {
      roofShape = starOk ? 'hipped' : 'flat';
    }
    if (roofShape === 'mansard' && !starOk) {
      roofShape = 'flat';
    }
    if ((roofShape === 'hipped' || roofShape === 'pyramidal' || roofShape === 'dome') && !starOk) {
      roofShape = 'flat';
    }

    let hasMultiGable = false;
    let halfA: { x: number; z: number }[] = [];
    let halfB: { x: number; z: number }[] = [];
    let trisA: number[] = [];
    let trisB: number[] = [];
    if (roofShape === 'gabled' && oriented.length !== 4) {
      if (oriented.length <= 12) {
        halfA = clipPolyByLine(oriented, obb.ox, obb.oz, obb.rx, obb.rz, -1);
        halfB = clipPolyByLine(oriented, obb.ox, obb.oz, obb.rx, obb.rz, +1);
        trisA = triangulatePolygonXZ(halfA);
        trisB = triangulatePolygonXZ(halfB);
        if (halfA.length >= 3 && halfB.length >= 3 && trisA.length >= 3 && trisB.length >= 3) {
          hasMultiGable = true;
        } else {
          roofShape = starOk ? 'hipped' : 'flat';
        }
      } else {
        roofShape = starOk ? 'hipped' : 'flat';
      }
    }

    const eaveR2 = IS_WEB ? 720 * 720 : 420 * 420;
    const eaveOut = (distSq <= eaveR2 && span >= 4) ? Math.min(0.38, span * 0.08) : 0;
    const eaveTipH = eaveOut > 0
      ? Math.max(minH + 0.3, eaveH - eaveOut * (ridgeH / Math.max(1.5, obb.lenV * 0.5)))
      : eaveH;

    const emitSoffitEdge = (
      a: { x: number; z: number }, b: { x: number; z: number },
      ae: { x: number; z: number }, be: { x: number; z: number }, tipY: number,
    ) => {
      pushTri(a.x, eaveH, a.z, ae.x, tipY, ae.z, b.x, eaveH, b.z, 0, -1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
      pushTri(b.x, eaveH, b.z, ae.x, tipY, ae.z, be.x, tipY, be.z, 0, -1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
    };

    const multiGableAt = (x: number, z: number) => {
      const v = Math.abs((x - obb.ox) * obb.rx + (z - obb.oz) * obb.rz);
      const f = 1 - Math.min(1, v / Math.max(0.5, obb.lenV * 0.5));
      return eaveH + ridgeH * f;
    };

    // 3. 지붕 기하 생성 (9종: flat / gabled / hipped / pyramidal / dome / skillion / mansard / half-hipped / sawtooth)
    let skillionHeightAt: ((x: number, z: number) => number) | null = null;
    if (roofShape === 'skillion') {
      let vx: number, vz: number;
      if (roofDirDeg != null) {
        // OSM S3DB roof:direction은 내리막(마루→처마) 방위각(0=N, 90=E). (+x=동, +z=남)에서 오르막 벡터는 (-sin, +cos).
        const rad = (roofDirDeg * Math.PI) / 180;
        vx = -Math.sin(rad);
        vz = Math.cos(rad);
      } else {
        let cxx = 0, czz = 0, cxz = 0;
        for (const p of oriented) {
          const dx = p.x - cx, dz = p.z - cz;
          cxx += dx * dx; czz += dz * dz; cxz += dx * dz;
        }
        const theta = 0.5 * Math.atan2(2 * cxz, cxx - czz);
        vx = -Math.sin(theta);
        vz = Math.cos(theta);
      }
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
      if (roofAcross) shift = 1 - shift;
      const wp0 = oriented[shift % 4];
      const wp1 = oriented[(shift + 1) % 4];
      const wp2 = oriented[(shift + 2) % 4];
      const wp3 = oriented[(shift + 3) % 4];
      if (eaveOut > 0) {
        const er = makeEaveRing(oriented, cx, cz, eaveOut);
        const p0 = er[shift % 4], p1 = er[(shift + 1) % 4], p2 = er[(shift + 2) % 4], p3 = er[(shift + 3) % 4];
        const m0 = { x: (p0.x + p1.x) * 0.5, z: (p0.z + p1.z) * 0.5 };
        const m1 = { x: (p2.x + p3.x) * 0.5, z: (p2.z + p3.z) * 0.5 };
        pushRoofTri(p1.x, eaveTipH, p1.z, p2.x, eaveTipH, p2.z, m1.x, peakH, m1.z, cx, cz, styleId);
        pushRoofTri(p1.x, eaveTipH, p1.z, m1.x, peakH, m1.z, m0.x, peakH, m0.z, cx, cz, styleId);
        pushRoofTri(p3.x, eaveTipH, p3.z, p0.x, eaveTipH, p0.z, m0.x, peakH, m0.z, cx, cz, styleId);
        pushRoofTri(p3.x, eaveTipH, p3.z, m0.x, peakH, m0.z, m1.x, peakH, m1.z, cx, cz, styleId);
        emitSoffitEdge(wp1, wp2, p1, p2, eaveTipH);
        emitSoffitEdge(wp3, wp0, p3, p0, eaveTipH);
      } else {
        const m0 = { x: (wp0.x + wp1.x) * 0.5, z: (wp0.z + wp1.z) * 0.5 };
        const m1 = { x: (wp2.x + wp3.x) * 0.5, z: (wp2.z + wp3.z) * 0.5 };
        pushRoofTri(wp1.x, eaveH, wp1.z, wp2.x, eaveH, wp2.z, m1.x, peakH, m1.z, cx, cz, styleId);
        pushRoofTri(wp1.x, eaveH, wp1.z, m1.x, peakH, m1.z, m0.x, peakH, m0.z, cx, cz, styleId);
        pushRoofTri(wp3.x, eaveH, wp3.z, wp0.x, eaveH, wp0.z, m0.x, peakH, m0.z, cx, cz, styleId);
        pushRoofTri(wp3.x, eaveH, wp3.z, m0.x, peakH, m0.z, m1.x, peakH, m1.z, cx, cz, styleId);
      }
    } else if (roofShape === 'gabled' && hasMultiGable) {
      for (let t = 0; t < trisA.length; t += 3) {
        const a = halfA[trisA[t]], b = halfA[trisA[t + 1]], c = halfA[trisA[t + 2]];
        pushRoofTri(a.x, multiGableAt(a.x, a.z), a.z, c.x, multiGableAt(c.x, c.z), c.z, b.x, multiGableAt(b.x, b.z), b.z, cx, cz, styleId);
      }
      for (let t = 0; t < trisB.length; t += 3) {
        const a = halfB[trisB[t]], b = halfB[trisB[t + 1]], c = halfB[trisB[t + 2]];
        pushRoofTri(a.x, multiGableAt(a.x, a.z), a.z, c.x, multiGableAt(c.x, c.z), c.z, b.x, multiGableAt(b.x, b.z), b.z, cx, cz, styleId);
      }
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
    } else if (roofShape === 'mansard') {
      const insetF = Math.min(0.22, Math.max(0.12, 1.4 / Math.max(2, span * 0.5)));
      const innerRing = oriented.map(p => ({ x: p.x + (cx - p.x) * insetF, z: p.z + (cz - p.z) * insetF }));
      for (let i = 0; i < oriented.length; i++) {
        const j = (i + 1) % oriented.length;
        const a = oriented[i], b = oriented[j], ai = innerRing[i], bi = innerRing[j];
        pushRoofTri(a.x, eaveH, a.z, bi.x, peakH, bi.z, b.x, eaveH, b.z, cx, cz, styleId);
        pushRoofTri(a.x, eaveH, a.z, ai.x, peakH, ai.z, bi.x, peakH, bi.z, cx, cz, styleId);
      }
      for (let t = 0; t < roofTris.length; t += 3) {
        const a = innerRing[roofTris[t]], b = innerRing[roofTris[t + 1]], c = innerRing[roofTris[t + 2]];
        pushTri(a.x, peakH, a.z, c.x, peakH, c.z, b.x, peakH, b.z, 0, 1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
      }
    } else if (roofShape === 'half-hipped' && oriented.length === 4) {
      const e01 = Math.hypot(oriented[1].x - oriented[0].x, oriented[1].z - oriented[0].z)
        + Math.hypot(oriented[3].x - oriented[2].x, oriented[3].z - oriented[2].z);
      const e12 = Math.hypot(oriented[2].x - oriented[1].x, oriented[2].z - oriented[1].z)
        + Math.hypot(oriented[0].x - oriented[3].x, oriented[0].z - oriented[3].z);
      let shift = e12 < e01 ? 1 : 0;
      if (roofAcross) shift = 1 - shift;
      let baseRing = oriented;
      let baseY = eaveH;
      if (eaveOut > 0) {
        baseRing = makeEaveRing(oriented, cx, cz, eaveOut);
        baseY = eaveTipH;
        for (let k = 0; k < 4; k++) {
          const kn = (k + 1) % 4;
          emitSoffitEdge(oriented[k], oriented[kn], baseRing[k], baseRing[kn], eaveTipH);
        }
      }
      const p0 = baseRing[shift % 4], p1 = baseRing[(shift + 1) % 4], p2 = baseRing[(shift + 2) % 4], p3 = baseRing[(shift + 3) % 4];
      const midH = eaveH + ridgeH * 0.56;
      const uF = 0.18, vF = 0.24;
      const q0 = { x: p0.x + (p3.x - p0.x) * uF + (p1.x - p0.x) * vF, z: p0.z + (p3.z - p0.z) * uF + (p1.z - p0.z) * vF };
      const q1 = { x: p1.x + (p2.x - p1.x) * uF + (p0.x - p1.x) * vF, z: p1.z + (p2.z - p1.z) * uF + (p0.z - p1.z) * vF };
      const q2 = { x: p2.x + (p1.x - p2.x) * uF + (p3.x - p2.x) * vF, z: p2.z + (p1.z - p2.z) * uF + (p3.z - p2.z) * vF };
      const q3 = { x: p3.x + (p0.x - p3.x) * uF + (p2.x - p3.x) * vF, z: p3.z + (p0.z - p3.z) * uF + (p2.z - p3.z) * vF };
      const r0 = { x: (q0.x + q1.x) * 0.5, z: (q0.z + q1.z) * 0.5 };
      const r1 = { x: (q2.x + q3.x) * 0.5, z: (q2.z + q3.z) * 0.5 };
      pushRoofTri(p0.x, baseY, p0.z, q1.x, midH, q1.z, p1.x, baseY, p1.z, cx, cz, styleId);
      pushRoofTri(p0.x, baseY, p0.z, q0.x, midH, q0.z, q1.x, midH, q1.z, cx, cz, styleId);
      pushRoofTri(p2.x, baseY, p2.z, q3.x, midH, q3.z, p3.x, baseY, p3.z, cx, cz, styleId);
      pushRoofTri(p2.x, baseY, p2.z, q2.x, midH, q2.z, q3.x, midH, q3.z, cx, cz, styleId);
      pushRoofTri(p1.x, baseY, p1.z, q2.x, midH, q2.z, p2.x, baseY, p2.z, cx, cz, styleId);
      pushRoofTri(p1.x, baseY, p1.z, q1.x, midH, q1.z, q2.x, midH, q2.z, cx, cz, styleId);
      pushRoofTri(p3.x, baseY, p3.z, q0.x, midH, q0.z, p0.x, baseY, p0.z, cx, cz, styleId);
      pushRoofTri(p3.x, baseY, p3.z, q3.x, midH, q3.z, q0.x, midH, q0.z, cx, cz, styleId);
      pushRoofTri(q1.x, midH, q1.z, r1.x, peakH, r1.z, q2.x, midH, q2.z, cx, cz, styleId);
      pushRoofTri(q1.x, midH, q1.z, r0.x, peakH, r0.z, r1.x, peakH, r1.z, cx, cz, styleId);
      pushRoofTri(q3.x, midH, q3.z, r0.x, peakH, r0.z, q0.x, midH, q0.z, cx, cz, styleId);
      pushRoofTri(q3.x, midH, q3.z, r1.x, peakH, r1.z, r0.x, peakH, r0.z, cx, cz, styleId);
      const emitUpperGable = (ga: { x: number; z: number }, gb: { x: number; z: number }, apex: { x: number; z: number }) => {
        const gex = gb.x - ga.x, gez = gb.z - ga.z;
        const gLen = Math.hypot(gex, gez);
        if (gLen < 0.15) return;
        pushTri(ga.x, midH, ga.z, apex.x, peakH, apex.z, gb.x, midH, gb.z, gez / gLen, 0, -gex / gLen, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
      };
      emitUpperGable(q0, q1, r0);
      emitUpperGable(q2, q3, r1);
    } else if (roofShape === 'sawtooth' && oriented.length === 4) {
      const e01 = Math.hypot(oriented[1].x - oriented[0].x, oriented[1].z - oriented[0].z)
        + Math.hypot(oriented[3].x - oriented[2].x, oriented[3].z - oriented[2].z);
      const e12 = Math.hypot(oriented[2].x - oriented[1].x, oriented[2].z - oriented[1].z)
        + Math.hypot(oriented[0].x - oriented[3].x, oriented[0].z - oriented[3].z);
      let shift = e12 < e01 ? 1 : 0;
      if (roofAcross) shift = 1 - shift;
      const p0 = oriented[shift % 4], p1 = oriented[(shift + 1) % 4], p2 = oriented[(shift + 2) % 4], p3 = oriented[(shift + 3) % 4];
      const nTeeth = Math.max(2, Math.min(4, Math.round(obb.lenU / 9)));
      let nxA = p0.z - p3.z, nzA = -(p0.x - p3.x);
      const lA = Math.hypot(nxA, nzA); if (lA > 1e-4) { nxA /= lA; nzA /= lA; }
      let nxB = p2.z - p1.z, nzB = -(p2.x - p1.x);
      const lB = Math.hypot(nxB, nzB); if (lB > 1e-4) { nxB /= lB; nzB /= lB; }
      for (let k = 0; k < nTeeth; k++) {
        const t0 = k / nTeeth, t1 = (k + 1) / nTeeth, tP = t0 + (t1 - t0) * 0.25;
        const a0 = { x: p0.x + (p3.x - p0.x) * t0, z: p0.z + (p3.z - p0.z) * t0 };
        const b0 = { x: p1.x + (p2.x - p1.x) * t0, z: p1.z + (p2.z - p1.z) * t0 };
        const aP = { x: p0.x + (p3.x - p0.x) * tP, z: p0.z + (p3.z - p0.z) * tP };
        const bP = { x: p1.x + (p2.x - p1.x) * tP, z: p1.z + (p2.z - p1.z) * tP };
        const a1 = { x: p0.x + (p3.x - p0.x) * t1, z: p0.z + (p3.z - p0.z) * t1 };
        const b1 = { x: p1.x + (p2.x - p1.x) * t1, z: p1.z + (p2.z - p1.z) * t1 };
        pushRoofTri(a0.x, eaveH, a0.z, b0.x, eaveH, b0.z, bP.x, peakH, bP.z, cx, cz, styleId);
        pushRoofTri(a0.x, eaveH, a0.z, bP.x, peakH, bP.z, aP.x, peakH, aP.z, cx, cz, styleId);
        pushRoofTri(aP.x, peakH, aP.z, bP.x, peakH, bP.z, b1.x, eaveH, b1.z, cx, cz, styleId);
        pushRoofTri(aP.x, peakH, aP.z, b1.x, eaveH, b1.z, a1.x, eaveH, a1.z, cx, cz, styleId);
        pushTri(a1.x, eaveH, a1.z, aP.x, peakH, aP.z, a0.x, eaveH, a0.z, nxA, 0, nzA, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
        pushTri(b0.x, eaveH, b0.z, bP.x, peakH, bP.z, b1.x, eaveH, b1.z, nxB, 0, nzB, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
      }
    } else if (roofShape === 'hipped' || roofShape === 'pyramidal') {
      let roofPts = oriented;
      let baseY = eaveH;
      if (eaveOut > 0) {
        roofPts = makeEaveRing(oriented, cx, cz, eaveOut);
        baseY = eaveTipH;
        for (let i = 0; i < oriented.length; i++) {
          const j = (i + 1) % oriented.length;
          emitSoffitEdge(oriented[i], oriented[j], roofPts[i], roofPts[j], eaveTipH);
        }
      }
      let useRidge = false;
      let r0 = { x: cx, z: cz }, r1 = { x: cx, z: cz };
      if (roofShape === 'hipped' && obb.lenU > obb.lenV * 1.12) {
        const inset = Math.min(obb.lenU * 0.48, obb.lenV * 0.45);
        let ridgeHalf = Math.max(0, obb.lenU * 0.5 - inset);
        if (ridgeHalf >= 0.35) {
          r0 = { x: obb.ox - obb.ax * ridgeHalf, z: obb.oz - obb.az * ridgeHalf };
          r1 = { x: obb.ox + obb.ax * ridgeHalf, z: obb.oz + obb.az * ridgeHalf };
          if (isStarShapedCCW(oriented, r0.x, r0.z) && isStarShapedCCW(oriented, r1.x, r1.z)) {
            useRidge = true;
          } else {
            ridgeHalf *= 0.5;
            if (ridgeHalf >= 0.35) {
              r0 = { x: obb.ox - obb.ax * ridgeHalf, z: obb.oz - obb.az * ridgeHalf };
              r1 = { x: obb.ox + obb.ax * ridgeHalf, z: obb.oz + obb.az * ridgeHalf };
              useRidge = isStarShapedCCW(oriented, r0.x, r0.z) && isStarShapedCCW(oriented, r1.x, r1.z);
            }
          }
        }
      }
      if (useRidge) {
        for (let i = 0; i < roofPts.length; i++) {
          const a = roofPts[i], b = roofPts[(i + 1) % roofPts.length];
          const ua = (a.x - obb.ox) * obb.ax + (a.z - obb.oz) * obb.az;
          const ub = (b.x - obb.ox) * obb.ax + (b.z - obb.oz) * obb.az;
          const sa = ua >= 0 ? 1 : 0, sb = ub >= 0 ? 1 : 0;
          if (sa === sb) {
            const r = sa === 1 ? r1 : r0;
            pushRoofTri(a.x, baseY, a.z, r.x, peakH, r.z, b.x, baseY, b.z, cx, cz, styleId);
          } else {
            const ra = sa === 1 ? r1 : r0, rb = sb === 1 ? r1 : r0;
            pushRoofTri(a.x, baseY, a.z, ra.x, peakH, ra.z, b.x, baseY, b.z, cx, cz, styleId);
            pushRoofTri(b.x, baseY, b.z, ra.x, peakH, ra.z, rb.x, peakH, rb.z, cx, cz, styleId);
          }
        }
      } else {
        for (let i = 0; i < roofPts.length; i++) {
          const a = roofPts[i], b = roofPts[(i + 1) % roofPts.length];
          pushRoofTri(a.x, baseY, a.z, cx, peakH, cz, b.x, baseY, b.z, cx, cz, styleId);
        }
      }
    } else {
      for (let t = 0; t < roofTris.length; t += 3) {
        const a = oriented[roofTris[t]];
        const b = oriented[roofTris[t + 1]];
        const c = oriented[roofTris[t + 2]];
        pushTri(a.x, eaveH, a.z, c.x, eaveH, c.z, b.x, eaveH, b.z, 0, 1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
      }
      // 근·중거리 평지붕 건물에 옥상 난간(파라펫) + 옥탑 기계실/실외기 박스를 절차적으로 올려 스카이라인 디테일을 보강
      const nearRoof = distSq <= 480 * 480 && topH >= 8.5 && areaM2 >= 75 && minH <= 0.2;
      const midRoof = !nearRoof && distSq <= 900 * 900 && topH >= 12 && areaM2 >= 140 && minH <= 0.2;
      if (nearRoof || midRoof) {
        const paraH = styleId === 3 ? 0.72 : topH >= 30 ? 1.35 : 1.05;
        const paraTop = eaveH + paraH;
        const flatStar = isStarShapedCCW(oriented, cx, cz);
        const pIn = nearRoof && flatStar
          ? oriented.map((p) => {
            const d = Math.hypot(cx - p.x, cz - p.z);
            const f = d > 1e-3 ? Math.min(0.16, 0.38 / d) : 0;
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
          const pw = -Math.max(1, Math.round(eLen * 10));
          const ph = -Math.max(1, Math.round(paraH * 10));
          pushTri(a.x, eaveH, a.z, a.x, paraTop, a.z, b.x, paraTop, b.z, nx, 0, nz, cx, cz, 0, 0, 0, paraH, eLen, paraH, pw, ph, styleId);
          pushTri(a.x, eaveH, a.z, b.x, paraTop, b.z, b.x, eaveH, b.z, nx, 0, nz, cx, cz, 0, 0, eLen, paraH, eLen, 0, pw, ph, styleId);
          if (pIn) {
            const ai = pIn[i], bi = pIn[j];
            const capThick = Math.max(0.25, Math.hypot(ai.x - a.x, ai.z - a.z));
            const capD = -Math.max(1, Math.round(capThick * 10));
            pushTri(a.x, paraTop, a.z, bi.x, paraTop, bi.z, b.x, paraTop, b.z, 0, 1, 0, cx, cz, 0, 0, eLen, capThick, eLen, 0, pw, capD, styleId);
            pushTri(a.x, paraTop, a.z, ai.x, paraTop, ai.z, bi.x, paraTop, bi.z, 0, 1, 0, cx, cz, 0, 0, 0, capThick, eLen, capThick, pw, capD, styleId);
            const inLen = Math.max(0.3, Math.hypot(bi.x - ai.x, bi.z - ai.z));
            const inW = -Math.max(1, Math.round(inLen * 10));
            pushTri(bi.x, eaveH, bi.z, bi.x, paraTop, bi.z, ai.x, paraTop, ai.z, -nx, 0, -nz, cx, cz, 0, 0, 0, paraH, inLen, paraH, inW, ph, styleId);
            pushTri(bi.x, eaveH, bi.z, ai.x, paraTop, ai.z, ai.x, eaveH, ai.z, -nx, 0, -nz, cx, cz, 0, 0, inLen, paraH, inLen, 0, inW, ph, styleId);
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
            const bh = Math.max(0.2, y1 - y0);
            const bhDm = -Math.max(1, Math.round(bh * 10));
            for (let i = 0; i < 4; i++) {
              const pa = pts[i], pb = pts[(i + 1) % 4];
              const l = Math.hypot(pb.x - pa.x, pb.z - pa.z);
              if (l < 0.1) continue;
              const nx = (pb.z - pa.z) / l, nz = -(pb.x - pa.x) / l;
              const bwDm = -Math.max(1, Math.round(l * 10));
              pushTri(pa.x, y0, pa.z, pa.x, y1, pa.z, pb.x, y1, pb.z, nx, 0, nz, cx, cz, 0, 0, 0, bh, l, bh, bwDm, bhDm, styleId);
              pushTri(pa.x, y0, pa.z, pb.x, y1, pb.z, pb.x, y0, pb.z, nx, 0, nz, cx, cz, 0, 0, l, bh, l, 0, bwDm, bhDm, styleId);
            }
            const topW = 2 * hx, topD = 2 * hz;
            const topWDm = -Math.max(1, Math.round(topW * 10));
            const topDDm = -Math.max(1, Math.round(topD * 10));
            pushTri(pts[0].x, y1, pts[0].z, pts[2].x, y1, pts[2].z, pts[1].x, y1, pts[1].z, 0, 1, 0, cx, cz, 0, 0, topW, topD, topW, 0, topWDm, topDDm, styleId);
            pushTri(pts[0].x, y1, pts[0].z, pts[3].x, y1, pts[3].z, pts[2].x, y1, pts[2].z, 0, 1, 0, cx, cz, 0, 0, 0, topD, topW, topD, topWDm, topDDm, styleId);
          };
          const rh = Math.abs(Math.sin(seedX * 0.419 + seedZ * 0.317) * 43758.5453) % 1;
          const hx = Math.min(span * 0.20, 5.2);
          const hz = Math.min(span * 0.16, 4.0);
          if (rh < 0.88) {
            const ph = topH >= 28 ? 3.5 + rh * 2.4 : 2.4 + rh * 1.2;
            emitRoofBox(cx, cz, eaveH, eaveH + ph, hx, hz);
          }
          if (nearRoof && areaM2 >= 220 && span >= 12.5) {
            const hx2 = Math.min(2.2, span * 0.08);
            const hz2 = Math.min(1.5, span * 0.06);
            const shift = hx + hx2 + 1.0;
            if (shift + hx2 < span * 0.42) {
              const sgn = rh < 0.5 ? 1 : -1;
              emitRoofBox(cx + ax * shift * sgn, cz + az * shift * sgn, eaveH, eaveH + 1.4 + rh * 0.6, hx2, hz2);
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
    const winRows = Math.floor(Math.max(0, eaveH - winBaseH - 0.15) / WINDOW_CELL_M);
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
      const faceStyle = styleId + evalWallExposure((a.x + b.x) * 0.5, (a.z + b.z) * 0.5, nx, nz, eaveH, cx, cz);
      const u0 = uAcc;
      const u1 = uAcc + eLen;
      uAcc = u1;
      if (hasMultiGable) {
        const va = (a.x - obb.ox) * obb.rx + (a.z - obb.oz) * obb.rz;
        const vb = (b.x - obb.ox) * obb.rx + (b.z - obb.oz) * obb.rz;
        const hA = multiGableAt(a.x, a.z);
        const hB = multiGableAt(b.x, b.z);
        if ((va < -1e-4 && vb > 1e-4) || (va > 1e-4 && vb < -1e-4)) {
          const t = va / (va - vb);
          const mx = a.x + ex * t, mz = a.z + ez * t;
          const um = u0 + eLen * t;
          const vTopA = hA - winBaseH, vTopM = peakH - winBaseH, vTopB = hB - winBaseH;
          pushTri(a.x, baseH, a.z, a.x, hA, a.z, mx, peakH, mz, nx, 0, nz, cx, cz, u0, vBot, u0, vTopA, um, vTopM, winCols, winRows, faceStyle);
          pushTri(a.x, baseH, a.z, mx, peakH, mz, mx, baseH, mz, nx, 0, nz, cx, cz, u0, vBot, um, vTopM, um, vBot, winCols, winRows, faceStyle);
          pushTri(mx, baseH, mz, mx, peakH, mz, b.x, hB, b.z, nx, 0, nz, cx, cz, um, vBot, um, vTopM, u1, vTopB, winCols, winRows, faceStyle);
          pushTri(mx, baseH, mz, b.x, hB, b.z, b.x, baseH, b.z, nx, 0, nz, cx, cz, um, vBot, u1, vTopB, u1, vBot, winCols, winRows, faceStyle);
        } else {
          const vTopA = hA - winBaseH, vTopB = hB - winBaseH;
          pushTri(a.x, baseH, a.z, a.x, hA, a.z, b.x, hB, b.z, nx, 0, nz, cx, cz, u0, vBot, u0, vTopA, u1, vTopB, winCols, winRows, faceStyle);
          pushTri(a.x, baseH, a.z, b.x, hB, b.z, b.x, baseH, b.z, nx, 0, nz, cx, cz, u0, vBot, u1, vTopB, u1, vBot, winCols, winRows, faceStyle);
        }
      } else {
        const hA = skillionHeightAt ? skillionHeightAt(a.x, a.z) : eaveH;
        const hB = skillionHeightAt ? skillionHeightAt(b.x, b.z) : eaveH;
        const vTopA = hA - winBaseH;
        const vTopB = hB - winBaseH;
        pushTri(a.x, baseH, a.z, a.x, hA, a.z, b.x, hB, b.z, nx, 0, nz, cx, cz, u0, vBot, u0, vTopA, u1, vTopB, winCols, winRows, faceStyle);
        pushTri(a.x, baseH, a.z, b.x, hB, b.z, b.x, baseH, b.z, nx, 0, nz, cx, cz, u0, vBot, u1, vTopB, u1, vBot, winCols, winRows, faceStyle);
      }
    }

    // 박공(gabled) 양 끝 벽면 삼각형 마감 (4각형 박공만; 다각형 박공은 외벽 루프에서 자동 마감)
    if (roofShape === 'gabled' && oriented.length === 4) {
      const e01 = Math.hypot(oriented[1].x - oriented[0].x, oriented[1].z - oriented[0].z)
        + Math.hypot(oriented[3].x - oriented[2].x, oriented[3].z - oriented[2].z);
      const e12 = Math.hypot(oriented[2].x - oriented[1].x, oriented[2].z - oriented[1].z)
        + Math.hypot(oriented[0].x - oriented[3].x, oriented[0].z - oriented[3].z);
      let shift = e12 < e01 ? 1 : 0;
      if (roofAcross) shift = 1 - shift;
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

    // 공중 적층/캔틸레버 building:part(minH > 0.2) 밑면 소피트 캡 마감 (법선 -Y)
    if (minH > 0.2) {
      for (let t = 0; t < roofTris.length; t += 3) {
        const a = oriented[roofTris[t]];
        const b = oriented[roofTris[t + 1]];
        const c = oriented[roofTris[t + 2]];
        pushTri(a.x, minH, a.z, b.x, minH, b.z, c.x, minH, c.z, 0, -1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
      }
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

export const BUILDING_HEIGHT_HALF_M: number = PIPELINE_THRESHOLDS.lod.detailEndM;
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
  const own = halfM === BUILDING_HEIGHT_HALF_M && size === BUILDING_HEIGHT_TEX_SIZE ? readyHeights.get(pick) : undefined;
  if (own) readyHeights.delete(pick);
  const rgba = own ?? nativeBuildingHeightTexSync(pick.count, size, halfM, pick.topH, pick.ringStart, pick.ring) ?? rasterBuildingHeightJs(pick, halfM, size);
  const texture = new THREE.DataTexture(rgba, size, size, THREE.RGBAFormat);
  texture.colorSpace = THREE.NoColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return { texture, halfM };
}

/** 별도 스레드에서 미리 만들어 둔 높이 지도. buildBuildingHeightTexture 가 한 번 꺼내 씀 */
const readyHeights = new WeakMap<BuildingPickIndex, Uint8Array>();
/** 다른 굽기에 밀려 이만큼 늦으면 기다리지 않음(그때는 올리면서 만듦) */
const HEIGHT_WAIT_MS = 400;

/** 건물을 화면에 올리기(setBuildings) 직전에 거쳐, 정수 정점과 높이 지도를 별도 스레드에서 미리 만들어 둡니다. 받은 것을 그대로 돌려주며 실패하지 않습니다. */
export async function readyBuildings<T extends BuildingMeshData | null>(data: T): Promise<T> {
  if (data) await Promise.all([prepareFarVerts(data), readyHeight(data.pick)]);
  return data;
}

async function readyHeight(pick: BuildingPickIndex | undefined): Promise<void> {
  if (!pick || pick.count <= 0 || readyHeights.has(pick)) return;
  const job = nativeBuildingHeightTexAsync(pick.count, BUILDING_HEIGHT_TEX_SIZE, BUILDING_HEIGHT_HALF_M, pick.topH, pick.ringStart, pick.ring);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const rgba = await Promise.race([job, new Promise<null>((r) => { timer = setTimeout(() => r(null), HEIGHT_WAIT_MS); })]);
  clearTimeout(timer);
  if (rgba) readyHeights.set(pick, rgba);
}

/** terrain_bake.h rasterizeBuildingHeightRgba 의 JS 짝(핵이 없을 때) */
export function rasterBuildingHeightJs(pick: BuildingPickIndex, halfM: number, size: number): Uint8Array {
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

  return rgba;
}

/** `BuildingMeshData` -> Three.js `BufferGeometry` 래퍼 */
export function createBuildingThreeGeometry(data: Pick<BuildingMeshData, 'positions' | 'normals' | 'groundPos' | 'wallCoords' | 'styles' | 'vertexCount'>): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geo.setAttribute('aGroundPos', new THREE.BufferAttribute(data.groundPos, 2));
  geo.setAttribute('aWallCoord', new THREE.BufferAttribute(data.wallCoords, 4));
  geo.setAttribute('aStyle', new THREE.BufferAttribute(data.styles ?? new Float32Array(data.vertexCount), 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);   // 늘 그리는 메시라, three 가 정점을 다 훑어 구하지 않게 함
  return geo;
}

import { packBuildingMeshData, packBuildingMeshDataAsync, unpackBuildingMeshData } from './buildingMeshCodec';
export { packBuildingMeshData, packBuildingMeshDataAsync, unpackBuildingMeshData };

async function readBuildingMeshDiskCache(key: string): Promise<BuildingMeshData | null> {
  const compressed = await readAuxBinaryCache(`bldmesh_v16_${key}`);
  if (!compressed || compressed.byteLength === 0) return null;
  try {
    const raw = (await nativeGunzipAsync(compressed)) ?? gunzipSync(compressed);
    return unpackBuildingMeshData(raw);
  } catch { return null; }
}
async function writeBuildingMeshDiskCache(key: string, data: BuildingMeshData): Promise<void> {
  try {
    const raw = await packBuildingMeshDataAsync(data);
    const gz = (await nativeGzipAsync(raw, true)) ?? (raw.byteLength ? gzipSync(raw) : null);   // 비었으면 워커가 가져간 뒤 실패한 것
    if (gz) writeAuxBinaryCache(`bldmesh_v16_${key}`, gz);
  } catch { /* ignore */ }
}

const buildingCache = new Map<string, BuildingMeshData | null>();
function cacheKey(lat: number, lon: number, radiusM: number): string {
  return `${lat.toFixed(3)}|${lon.toFixed(3)}|${Math.round(radiusM)}`;
}

const BUILDING_ONLY_MVT_LAYERS = new Set(['building']);
const BUILDING_ROAD_MVT_LAYERS = new Set(['building', 'transportation']);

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

type MvtLayer = NonNullable<ReturnType<typeof decodeMvtTile>['building']>;

/** MVT 건물 한 조각을 높이 · 지붕 태그를 단 외곽 고리로 풀어 out 에 넣습니다. 조각의 중심이 이 타일 밖이면 이웃 타일의 몫. */
export function pushMvtBuilding(tc: { x: number; y: number; z: number }, extent: number, f: MvtLayer['features'][number], out: OsmBuildingElement[]): void {
  if (f.type !== 3) return;
  if (f.props.hide_3d === true || f.props.hide_3d === 1 || f.props.hide_3d === 'true') return;
  const rawH = typeof f.props.render_height === 'number' ? f.props.render_height : undefined;
  const minH = typeof f.props.render_min_height === 'number' ? Math.max(0, f.props.render_min_height) : 0;
  const bClass = typeof f.props.building === 'string' ? f.props.building
    : typeof f.props['building:part'] === 'string' ? f.props['building:part']
    : typeof f.props.class === 'string' ? f.props.class
    : typeof f.props.type === 'string' ? f.props.type : undefined;
  const needsInfer = minH <= 0.2 && isUntaggedLowHeight(rawH, bClass);
  const h = Math.max(3.5, Math.min(MAX_RENDER_HEIGHT_M, rawH ?? 9));
  // 거리순 동심원 채우기: 외곽 저층 건물을 임의로 건너뛰지 않고, 상한에 닿으면 타일 추출 자체를 멈춥니다.
  const rShape = typeof f.props['roof:shape'] === 'string' ? f.props['roof:shape']
    : typeof f.props.roof_shape === 'string' ? f.props.roof_shape : undefined;
  const rOrient = typeof f.props['roof:orientation'] === 'string' ? f.props['roof:orientation']
    : typeof f.props.roof_orientation === 'string' ? f.props.roof_orientation : undefined;
  const rDir = typeof f.props['roof:direction'] === 'number' ? String(f.props['roof:direction'])
    : typeof f.props['roof:direction'] === 'string' ? f.props['roof:direction']
    : typeof f.props.roof_direction === 'number' ? String(f.props.roof_direction)
    : typeof f.props.roof_direction === 'string' ? f.props.roof_direction : undefined;
  const rLevelsNum = typeof f.props['roof:levels'] === 'number' ? f.props['roof:levels']
    : typeof f.props['roof:levels'] === 'string' ? parseFloat(f.props['roof:levels'])
    : typeof f.props.roof_levels === 'number' ? f.props.roof_levels
    : typeof f.props.roof_levels === 'string' ? parseFloat(f.props.roof_levels) : NaN;
  const rHeight = typeof f.props['roof:height'] === 'number' ? String(f.props['roof:height'])
    : typeof f.props['roof:height'] === 'string' ? f.props['roof:height']
    : typeof f.props.roof_height === 'number' ? String(f.props.roof_height)
    : typeof f.props.roof_height === 'string' ? f.props.roof_height
    : Number.isFinite(rLevelsNum) && rLevelsNum > 0 ? (rLevelsNum * 2.2).toFixed(2) : undefined;
  for (const ring of extractOuterRings(f.rings)) {
    if (ring.length < 3 || Math.abs(ringSignedArea(ring)) < 1) continue;
    const { cx, cy } = ringCenterTile(ring);
    if (cx < 0 || cx >= extent || cy < 0 || cy >= extent) continue;
    const tags: Record<string, string | undefined> = { height: h.toFixed(2) };
    if (needsInfer) tags._infer_low = '1';
    if (minH > 0.2) tags.min_height = minH.toFixed(2);
    if (bClass) tags.building = bClass;
    if (rShape) tags['roof:shape'] = rShape;
    if (rHeight) tags['roof:height'] = rHeight;
    if (rOrient) tags['roof:orientation'] = rOrient;
    if (rDir) tags['roof:direction'] = rDir;
    if (Number.isFinite(rLevelsNum) && rLevelsNum > 0) tags['roof:levels'] = String(rLevelsNum);
    out.push({ tags, geometry: ring.map((pt) => tilePointToLonLat(tc.x, tc.y, tc.z, pt.x, pt.y, extent)) });
  }
}

async function fetchBuildingsFromMvt(
  lat: number,
  lon: number,
  radiusM: number,
  signal: AbortSignal,
  onProgress?: (p: BuildingFetchProgress) => void,
  forceRefresh = false,
  onCenterReady?: (res: { elements: OsmBuildingElement[]; majorRoads: MajorRoadSeg[] }) => void,
): Promise<{ elements: OsmBuildingElement[]; majorRoads: MajorRoadSeg[]; partial: boolean; stoppedAtDistM?: number }> {
  const mPerDegLatR = 111320.0;
  const mPerDegLonR = 111320.0 * Math.cos((lat * Math.PI) / 180);
  const tileDistM = (tc: { x: number; y: number; z: number }) => {
    const mid = tilePointToLonLat(tc.x, tc.y, tc.z, 0.5, 0.5, 1);
    return Math.hypot((mid.lon - lon) * mPerDegLonR, (mid.lat - lat) * mPerDegLatR);
  };
  const tileMinDistM = (tc: { x: number; y: number; z: number }) => {
    const nw = tilePointToLonLat(tc.x, tc.y, tc.z, 0, 0, 1);
    const se = tilePointToLonLat(tc.x, tc.y, tc.z, 1, 1, 1);
    const minX = Math.min((nw.lon - lon) * mPerDegLonR, (se.lon - lon) * mPerDegLonR);
    const maxX = Math.max((nw.lon - lon) * mPerDegLonR, (se.lon - lon) * mPerDegLonR);
    const minZ = Math.min(-(nw.lat - lat) * mPerDegLatR, -(se.lat - lat) * mPerDegLatR);
    const maxZ = Math.max(-(nw.lat - lat) * mPerDegLatR, -(se.lat - lat) * mPerDegLatR);
    const dx = 0 < minX ? minX : 0 > maxX ? -maxX : 0;
    const dz = 0 < minZ ? minZ : 0 > maxZ ? -maxZ : 0;
    return Math.hypot(dx, dz);
  };
  const tiles = tileListForRadius(lat, lon, radiusM, 14)
    .map((tc) => ({ tc, distM: tileDistM(tc), minDistM: tileMinDistM(tc) }))
    .sort((a, b) => a.minDistM - b.minDistM || a.distM - b.distM);

  const centerCutoffM = 1800;
  let centerTotal = 0;
  for (const t of tiles) if (t.distM <= centerCutoffM) centerTotal++;
  let centerDone = 0;
  let centerFired = false;
  let centerExtractPromise: Promise<void> | null = null;
  const centerOk: { tc: { x: number; y: number; z: number }; distM: number; minDistM: number; bld: ReturnType<typeof decodeMvtTile>['building'] | null; tr: ReturnType<typeof decodeMvtTile>['transportation'] | null }[] = [];

  let stoppedAtDistM: number | undefined;
  const extractTiles = async (
    list: typeof centerOk,
    outElements: OsmBuildingElement[],
    outRoads: MajorRoadSeg[],
  ) => {
    const sorted = [...list].sort((a, b) => a.minDistM - b.minDistM || a.distM - b.distM);
    let lastYield = Date.now();
    for (const { tc, minDistM: tileEdgeDist, bld, tr } of sorted) {
      if (signal.aborted) throw new Error('aborted');
      if (!IS_WEB && outElements.length >= MOBILE_MAX_BUILDINGS) {
        stoppedAtDistM = stoppedAtDistM == null ? tileEdgeDist : Math.min(stoppedAtDistM, tileEdgeDist);
        break;
      }
      if (tr) {
        for (const f of tr.features) {
          if (f.type !== 2) continue;
          const cls = typeof f.props.class === 'string' ? f.props.class : '';
          if (!MAJOR_ROAD_CLASSES.has(cls)) continue;
          for (const r of f.rings) {
            for (let i = 0; i < r.length - 1; i++) {
              const p0 = tilePointToLonLat(tc.x, tc.y, tc.z, r[i].x, r[i].y, tr.extent);
              const p1 = tilePointToLonLat(tc.x, tc.y, tc.z, r[i + 1].x, r[i + 1].y, tr.extent);
              outRoads.push({
                ax: (p0.lon - lon) * mPerDegLonR,
                az: -(p0.lat - lat) * mPerDegLatR,
                bx: (p1.lon - lon) * mPerDegLonR,
                bz: -(p1.lat - lat) * mPerDegLatR,
              });
            }
          }
        }
      }
      if (!bld) continue;
      let featIdx = 0;
      for (const f of bld.features) {
        if ((++featIdx & 127) === 0 && Date.now() - lastYield >= 10) {
          await new Promise<void>(r => setTimeout(r, 0));
          lastYield = Date.now();
          if (signal.aborted) throw new Error('aborted');
        }
        pushMvtBuilding(tc, bld.extent, f, outElements);
      }
    }
  };

  let done = 0;
  onProgress?.({ done, total: tiles.length });
  const centerElements: OsmBuildingElement[] = [];
  const majorRoads: MajorRoadSeg[] = [];
  const fetchConcurrency = Math.min(tiles.length, IS_WEB ? 10 : 8);
  const results: Array<(typeof centerOk[number] & { isCenter: boolean }) | null> = new Array(tiles.length).fill(null);
  let nextTileIdx = 0;
  let lastDecodeYield = Date.now();
  const runWorker = async () => {
    while (nextTileIdx < tiles.length && !signal.aborted) {
      const idx = nextTileIdx++;
      const { tc, distM, minDistM } = tiles[idx];
      const isCenter = distM <= centerCutoffM;
      try {
        const raw = await fetchMvtTileRaw(tc, { signal, forceRefresh });
        if (signal.aborted) return;
        if (Date.now() - lastDecodeYield >= 12) {
          await new Promise<void>((r) => setTimeout(r, 0));
          lastDecodeYield = Date.now();
          if (signal.aborted) return;
        }
        // 큰 길가 판정이 필요한 근거리 타일만 transportation을 디코딩해 외곽 25~30장 디코딩 시간을 대폭 절감
        const layers = decodeMvtTile(raw, isCenter ? BUILDING_ROAD_MVT_LAYERS : BUILDING_ONLY_MVT_LAYERS);
        const item = { tc, distM, minDistM, bld: layers.building ?? null, tr: layers.transportation ?? null };
        if (isCenter) centerOk.push(item);
        results[idx] = { ...item, isCenter };
      } catch {
        results[idx] = null;
      } finally {
        done += 1;
        onProgress?.({ done, total: tiles.length });
        if (isCenter) {
          centerDone += 1;
          if (!centerFired && centerDone >= centerTotal && onCenterReady && centerOk.length > 0 && !signal.aborted && tiles.length > centerTotal) {
            centerFired = true;
            centerExtractPromise = extractTiles([...centerOk], centerElements, majorRoads).then(() => {
              if (signal.aborted || centerElements.length === 0) return;
              applyLowRiseHeightInference(centerElements);
              onCenterReady({ elements: centerElements, majorRoads });
            }).catch(() => {});
          }
        }
      }
    }
  };
  await Promise.all(Array.from({ length: fetchConcurrency }, () => runWorker()));
  const okTiles = results.filter((r): r is NonNullable<typeof r> => r !== null);
  if (okTiles.length === 0) throw new Error('MVT building tiles unavailable');

  if (centerExtractPromise) await centerExtractPromise;
  const elements: OsmBuildingElement[] = centerFired ? [...centerElements] : [];
  const todoTiles = centerFired ? okTiles.filter((r) => !r.isCenter) : okTiles;
  let abortedPartial = false;
  try {
    await extractTiles(todoTiles, elements, majorRoads);
  } catch (err) {
    if (elements.length > 0 && signal.aborted) {
      abortedPartial = true;
    } else {
      throw err;
    }
  }
  applyLowRiseHeightInference(elements);
  return { elements, majorRoads, partial: abortedPartial || okTiles.length < tiles.length, stoppedAtDistM };
}

function pointInRingLatLon(lat: number, lon: number, ring: OsmBuildingPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = ring[i].lat, xi = ring[i].lon;
    const yj = ring[j].lat, xj = ring[j].lon;
    if (((yi > lat) !== (yj > lat)) && (lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function ringMetricsLatLon(ring: OsmBuildingPoint[]) {
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  let sLat = 0, sLon = 0, area2 = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    if (a.lat < minLat) minLat = a.lat;
    if (a.lat > maxLat) maxLat = a.lat;
    if (a.lon < minLon) minLon = a.lon;
    if (a.lon > maxLon) maxLon = a.lon;
    sLat += a.lat; sLon += a.lon;
    area2 += a.lon * b.lat - b.lon * a.lat;
  }
  return { minLat, maxLat, minLon, maxLon, cLat: sLat / n, cLon: sLon / n, area: Math.abs(area2) * 0.5 };
}

/**
 * Overpass 폴백에서 building 외곽과 building:part 가 함께 내려올 때,
 * part 들이 외곽 면적의 55% 이상을 덮는 부모 building 외곽만 숨겨 Z-fighting 을 방지합니다.
 */
function filterOverpassBuildingParts(
  outlines: OsmBuildingElement[],
  parts: OsmBuildingElement[],
): OsmBuildingElement[] {
  if (parts.length === 0) return outlines;
  const partMeta = parts
    .filter((p) => p.geometry && p.geometry.length >= 3)
    .map((p) => ({ el: p, ...ringMetricsLatLon(p.geometry!) }));
  const kept: OsmBuildingElement[] = [];
  for (const ol of outlines) {
    const g = ol.geometry;
    if (!g || g.length < 3) continue;
    const m = ringMetricsLatLon(g);
    if (m.area <= 0) continue;
    let covered = 0;
    for (let i = 0; i < partMeta.length; i++) {
      const pm = partMeta[i];
      if (pm.cLat < m.minLat || pm.cLat > m.maxLat || pm.cLon < m.minLon || pm.cLon > m.maxLon) continue;
      if (pointInRingLatLon(pm.cLat, pm.cLon, g)) {
        covered += pm.area;
        if (covered >= m.area * 0.55) break;
      }
    }
    if (covered < m.area * 0.55) kept.push(ol);
  }
  for (let i = 0; i < parts.length; i++) kept.push(parts[i]);
  return kept;
}

async function fetchBuildingsFromOverpass(
  lat: number,
  lon: number,
  radiusM: number,
  signal: AbortSignal,
): Promise<OsmBuildingElement[]> {
  const r = Math.round(radiusM);
  const la = lat.toFixed(5);
  const lo = lon.toFixed(5);
  const query = `[out:json][timeout:12];(way["building"](around:${r},${la},${lo});relation["building"](around:${r},${la},${lo});way["building:part"](around:${r},${la},${lo});relation["building:part"](around:${r},${la},${lo}););out tags geom;`;
  for (const base of OVERPASS_URLS) {
    if (signal.aborted) break;
    try {
      const res = await fetch(`${base}?data=${encodeURIComponent(query)}`, { signal });
      if (!res.ok) continue;
      const json = await res.json();
      const rawEls: any[] = Array.isArray(json?.elements) ? json.elements : [];
      const outlines: OsmBuildingElement[] = [];
      const parts: OsmBuildingElement[] = [];
      const pushEl = (item: OsmBuildingElement) => {
        const bp = (item.tags?.['building:part'] ?? '').trim().toLowerCase();
        if (bp === 'no') return;
        if (bp) parts.push(item);
        else outlines.push(item);
      };
      for (const el of rawEls) {
        if (Array.isArray(el?.geometry)) {
          pushEl(el);
        } else if (el?.type === 'relation' && Array.isArray(el.members)) {
          for (const m of el.members) {
            if ((m?.role === 'outer' || m?.role === 'part') && Array.isArray(m.geometry)) {
              pushEl({ id: el.id, tags: el.tags, geometry: m.geometry });
            }
          }
        }
      }
      return filterOverpassBuildingParts(outlines, parts);
    } catch {
      // 다음 미러 시도
    }
  }
  throw new Error('Overpass building fetch failed');
}

function explicitStyleHint(tags?: Record<string, string | undefined>): number {
  const kind = buildingKindTag(tags);
  if (!kind || kind === 'yes' || kind === 'part') return -1;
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
  if (rs === 'gabled') return 1;
  if (rs === 'hipped') return 2;
  if (rs === 'pyramidal' || rs === 'cone' || rs === 'onion') return 3;
  if (rs === 'dome' || rs === 'round') return 4;
  if (rs === 'skillion') return 5;
  if (rs === 'mansard') return 6;
  if (rs === 'half-hipped' || rs === 'gambrel') return 7;
  if (rs === 'sawtooth') return 8;
  const kind = buildingKindTag(tags);
  if (kind === 'church' || kind === 'cathedral') return 3;
  if (kind === 'temple' || kind === 'shrine') return 7;
  return -1;
}

/** 땅 칸 순서로 세웁니다 — 메시가 칸마다 이어져 보이는 쪽만 그릴 수 있게(`viewCells.ts`). */
export function sortElementsByCell(elements: OsmBuildingElement[], centerLat: number, centerLon: number): OsmBuildingElement[] {
  const mPerDegLon = 111320 * Math.cos((centerLat * Math.PI) / 180);
  return elements.map((el) => {
    let x = 0, z = 0;
    const g = el.geometry ?? [], n = Math.max(1, g.length);
    for (const p of g) { x += p.lon - centerLon; z += centerLat - p.lat; }
    return { el, key: cellKeyOf((x / n) * mPerDegLon, (z / n) * 111320) };
  }).sort((a, b) => a.key - b.key).map((e) => e.el);
}

export async function buildMergedBuildingGeometryNative(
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
    const isAcross = (el.tags?.['roof:orientation'] ?? '').trim().toLowerCase() === 'across';
    const rDirDeg = parseRoofDirectionDeg(el.tags?.['roof:direction']);
    elemMeta[mOff + 6] = rDirDeg != null ? (isAcross ? 2000 : 1000) + rDirDeg : (isAcross ? 1 : 0);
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
    -1,   // 세대 번호 없이: 1차 근거리와 전체가 겹치면 서로 취소해, 취소된 쪽이 메인 스레드에서 JS 로 다시 만들었음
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
  opts: {
    radiusM?: number;
    signal?: AbortSignal;
    forceRefresh?: boolean;
    onProgress?: (p: BuildingFetchProgress) => void;
    /** 4km 전체 수신 전 근거리(중앙 ~1.5km) 건물이 먼저 준비되면 즉시 화면에 표시하기 위한 1차 콜백 */
    onNearReady?: (mesh: BuildingMeshData) => void;
    /** 지정 시 다리/고가(loadBridgeSet) 완료를 기다리지 않고 건물 메시를 먼저 반환한 뒤, 준비되면 콜백으로 전달합니다. */
    onBridgesReady?: (b: { bridges: BridgeDeck[]; tunnelPortals?: TunnelPortal[] }) => void;
  } = {},
): Promise<BuildingMeshData | null> {
  const bridgePromise = loadBridgeSet(lat, lon, mvtBridgeLoader).then(async (b) => {
    if (!opts.signal?.aborted) await prebuildDeckMesh(b.decks, b.portals);
    return b;
  });
  if (opts.onBridgesReady) {
    const mesh = await fetchBuildingMesh(lat, lon, opts);
    if (!mesh) return null;
    void bridgePromise.then((b) => {
      if (opts.signal?.aborted) return;
      opts.onBridgesReady?.({ bridges: b.decks, tunnelPortals: b.portals });
    });
    return mesh;
  }
  const [mesh, bridges] = await Promise.all([fetchBuildingMesh(lat, lon, opts), bridgePromise]);
  return mesh ? { ...mesh, bridges: bridges.decks, tunnelPortals: bridges.portals } : null;
}

const MOBILE_MAX_BUILDINGS = 22_000;

/** 모바일 OOM 방지: 관측자로부터 가까운 동심원 순으로 상한까지 채우고, 멈춘 반경(detailEndM)을 반환합니다. */
function capMobileBuildingElements(
  elements: OsmBuildingElement[],
  centerLat: number,
  centerLon: number,
  radiusM: number,
  stoppedAtDistM?: number,
): { elements: OsmBuildingElement[]; detailEndM: number } {
  const clampEnd = (d: number) => Math.max(1000, Math.min(radiusM, d));
  if (IS_WEB || elements.length <= MOBILE_MAX_BUILDINGS) {
    const end = stoppedAtDistM != null ? clampEnd(stoppedAtDistM) : radiusM;
    return { elements, detailEndM: end };
  }
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));
  const scored: { el: OsmBuildingElement; d: number }[] = [];
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    const g = el.geometry;
    if (!g || g.length < 3) continue;
    const p0 = g[0];
    const dx = (p0.lon - centerLon) * mPerDegLon;
    const dz = -(p0.lat - centerLat) * mPerDegLat;
    scored.push({ el, d: Math.hypot(dx, dz) });
  }
  scored.sort((a, b) => a.d - b.d);
  const limit = Math.min(MOBILE_MAX_BUILDINGS, scored.length);
  const out: OsmBuildingElement[] = new Array(limit);
  for (let i = 0; i < limit; i++) out[i] = scored[i].el;
  const lastDist = limit > 0 ? scored[limit - 1].d : radiusM;
  const rawEnd = stoppedAtDistM != null ? Math.min(lastDist, stoppedAtDistM) : lastDist;
  return { elements: out, detailEndM: clampEnd(rawEnd) };
}

function rememberMesh(key: string, data: BuildingMeshData): void {
  buildingCache.set(key, data);
  while (buildingCache.size > CACHE_MAX) buildingCache.delete(buildingCache.keys().next().value!);
}

/** 정밀 건물과 그에 가려지는 건물은 중심이 조금 달라, 경계에서 둘 다 빠지지 않게 두는 겹침(m) */
const FINE_SEAM_M = 15;

/** 가까운 곳은 지금처럼 지도 타일에서, 그 밖은 미리 만든 타일에서. 굽지 않은 자리이거나 받지 못하면 `null`(부르는 쪽이 전부 지도 타일로 만듦). */
async function fetchBakedMesh(
  lat: number, lon: number, radiusM: number,
  opts: { signal?: AbortSignal; forceRefresh?: boolean; onProgress?: (p: BuildingFetchProgress) => void; onNearReady?: (mesh: BuildingMeshData) => void },
): Promise<BuildingMeshData | null> {
  const layer = await hasCustomBldMeshAt(lat, lon);
  if (!layer || opts.signal?.aborted) return null;
  const span = perfBegin('건물:미리만든타일', { version: layer.version });
  const ctl = new AbortController(), onAbort = () => ctl.abort();
  // 느린 망 · 기기에서 받던 것을 버리지 않게, 이만큼 진행이 없을 때만 그만둠
  let timer = setTimeout(onAbort, 30_000);
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  const p = { near: 0, nearTotal: 0, far: 0, farTotal: tileListForRadius(lat, lon, radiusM, 14).length };
  const report = () => {
    clearTimeout(timer);
    if (!ctl.signal.aborted) timer = setTimeout(onAbort, 30_000);
    opts.onProgress?.({ done: p.near + p.far, total: p.nearTotal + p.farTotal });
  };
  try {
    let farDone = false;
    const nearJob = fetchBuildingMesh(lat, lon, {
      radiusM: BAKED_FROM_M, fineM: layer.fine ? PLATEAU_LOD2_RADIUS_M : undefined, signal: ctl.signal, forceRefresh: opts.forceRefresh,
      onProgress: (n) => { p.near = n.done; p.nearTotal = n.total; report(); },
    }).then((m) => { if (m && !farDone && !ctl.signal.aborted) opts.onNearReady?.(m); return m; });
    const farJob = loadBakedBuildings(lat, lon, radiusM, IS_WEB ? 0 : MOBILE_MAX_BUILDINGS, layer.version, {
      signal: ctl.signal, forceRefresh: Boolean(opts.forceRefresh), onTile: () => { p.far++; report(); },
      fineM: layer.fine ? nearJob.then((m) => Math.max(0, (m?.fineM ?? 0) - FINE_SEAM_M)) : undefined,
    })
      .then((f) => { farDone = true; return f; });
    farJob.catch(() => ctl.abort());
    const [far, near] = await Promise.all([farJob, nearJob]);
    if (!near && !far.packed) return null;
    const none = new Float32Array(0);
    const base: BuildingMeshData = near ?? { positions: none, normals: none, groundPos: none, wallCoords: none, styles: none, buildingCount: 0, vertexCount: 0 };
    perfEnd(span, { near: base.buildingCount, far: far.packed?.buildingCount ?? 0, verts: far.packed?.vertexCount ?? 0 });
    return {
      ...base, detailEndM: far.endM, pick: concatPickIndex(base.pick, far.pick), buildingCount: base.buildingCount + (far.packed?.buildingCount ?? 0),
      ...(far.packed ? { packed: far.packed } : {}),
    };
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    perfEnd(span, { failed: String(err) });
    return null;
  } finally {
    clearTimeout(timer);
    ctl.abort();   // 한쪽이 실패했으면 다른 쪽 받기도 멈춤
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

async function fetchBuildingMesh(
  lat: number,
  lon: number,
  opts: {
    radiusM?: number;
    /** 정밀 3D 건물을 놓을 거리(없으면 radiusM 까지) */
    fineM?: number;
    signal?: AbortSignal;
    forceRefresh?: boolean;
    onProgress?: (p: BuildingFetchProgress) => void;
    onNearReady?: (mesh: BuildingMeshData) => void;
  } = {},
): Promise<BuildingMeshData | null> {
  const radiusM = opts.radiusM ?? BUILDING_RADIUS_M;
  const key = cacheKey(lat, lon, radiusM) + (opts.fineM ? `|f${opts.fineM}` : '');
  const forceRefresh = Boolean(opts.forceRefresh);
  if (!forceRefresh && buildingCache.has(key)) {
    const hit = buildingCache.get(key)!;
    buildingCache.delete(key);
    buildingCache.set(key, hit);
    perfMark('건물:메모리캐시히트', { key, blds: hit?.buildingCount ?? 0 });
    return hit;
  }

  if (radiusM > BAKED_FROM_M) {
    const baked = await fetchBakedMesh(lat, lon, radiusM, opts);
    if (baked) {
      if (!baked.partial) rememberMesh(key, baked);
      return baked;
    }
  }

  if (!forceRefresh) {
    const pDisk = perfBegin('건물:디스크캐시조회', { key });
    const diskHit = await readBuildingMeshDiskCache(key);
    perfEnd(pDisk, { hit: Boolean(diskHit), blds: diskHit?.buildingCount ?? 0 });
    if (diskHit) {
      if (opts.fineM) diskHit.fineM = opts.fineM;   // 정밀 건물이 빠진 것은 저장하지 않으므로
      rememberMesh(key, diskHit);
      return diskHit;
    }
  }

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), IS_WEB ? 44_000 : 42_000);
  const onAbort = () => ctl.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const plateauPromise = fetchPlateau3dOverlay(
      lat,
      lon,
      Math.min(opts.fineM ?? radiusM, PLATEAU_LOD2_RADIUS_M),
      ctl.signal,
    ).catch(() => null);

    let elements: OsmBuildingElement[];
    let majorRoads: MajorRoadSeg[] = [];
    let partialMvt = false;
    let stoppedAtDistM: number | undefined;
    const mvtCtl = new AbortController();
    const mvtTimer = setTimeout(() => mvtCtl.abort(), IS_WEB ? 36_000 : 35_000);
    const onOuterAbort = () => mvtCtl.abort();
    ctl.signal.addEventListener('abort', onOuterAbort, { once: true });
    let fullFinished = false;
    const onCenterReady = opts.onNearReady && radiusM > 1800
      ? ({ elements: cEls, majorRoads: cRoads }: { elements: OsmBuildingElement[]; majorRoads: MajorRoadSeg[] }) => {
          void (async () => {
            if (ctl.signal.aborted || fullFinished) return;
            const { elements: nearest, detailEndM: nearDetailEndM } = capMobileBuildingElements(cEls, lat, lon, 1600);
            const capped = sortElementsByCell(nearest, lat, lon);
            const pNearBuild = perfBegin('건물:1차근거리빌드', { els: capped.length, rawEls: cEls.length, roads: cRoads.length, nearDetailEndM: Math.round(nearDetailEndM) });
            const builtNat = await buildMergedBuildingGeometryNative(capped, lat, lon, 1600);
            const built = builtNat ?? buildMergedBuildingGeometry(capped, lat, lon, 1600, cRoads);
            perfEnd(pNearBuild, { native: Boolean(builtNat), blds: built?.buildingCount ?? 0, verts: built?.vertexCount ?? 0 });
            if (ctl.signal.aborted || fullFinished || !built) return;
            built.detailEndM = nearDetailEndM;
            const pNearTag = perfBegin('건물:1차벽면태깅', { verts: built.vertexCount });
            tagNearWallExposure(built, capped, cRoads, lat, lon);
            perfEnd(pNearTag);
            opts.onNearReady?.(built);
          })();
        }
      : undefined;
    try {
      const pMvt = perfBegin('건물:MVT수신+추출', { key, radiusM: Math.round(radiusM) });
      const mvtRes = await fetchBuildingsFromMvt(lat, lon, radiusM, mvtCtl.signal, opts.onProgress, forceRefresh, onCenterReady);
      if (ctl.signal.aborted) throw new Error('aborted');
      elements = mvtRes.elements;
      majorRoads = mvtRes.majorRoads;
      partialMvt = mvtRes.partial;
      stoppedAtDistM = mvtRes.stoppedAtDistM;
      perfEnd(pMvt, { els: elements.length, roads: majorRoads.length, partial: partialMvt });
    } catch (mvtErr) {
      if (ctl.signal.aborted) throw mvtErr;
      perfMark('건물:Overpass폴백', { key });
      opts.onProgress?.({ done: 0, total: 0 });   // 예비 경로는 한 번에 받으므로 전체를 모릅니다
      const pOvp = perfBegin('건물:Overpass수신', { key });
      elements = await fetchBuildingsFromOverpass(lat, lon, Math.min(radiusM, 1000), ctl.signal);
      perfEnd(pOvp, { els: elements.length });
    } finally {
      clearTimeout(mvtTimer);
      ctl.signal.removeEventListener('abort', onOuterAbort);
    }

    const pPlat = perfBegin('건물:PLATEAU대기');
    const plateauOverlay = await plateauPromise;
    perfEnd(pPlat, { hasMesh: Boolean(plateauOverlay?.mesh), fp: plateauOverlay?.footprints.length ?? 0 });
    if (plateauOverlay && plateauOverlay.footprints.length > 0) {
      elements = suppressOverlappingOsmElements(elements, plateauOverlay.footprints, lat, lon);
    }

    const rawElsCount = elements.length;
    const cappedRes = capMobileBuildingElements(elements, lat, lon, radiusM, stoppedAtDistM);
    elements = sortElementsByCell(cappedRes.elements, lat, lon);
    const detailEndM = cappedRes.detailEndM;
    const pBuild = perfBegin('건물:전체메시빌드', { els: elements.length, rawEls: rawElsCount, radiusM: Math.round(radiusM), detailEndM: Math.round(detailEndM) });
    const osmNat = await buildMergedBuildingGeometryNative(elements, lat, lon, radiusM);
    const osmData = osmNat ?? buildMergedBuildingGeometry(elements, lat, lon, radiusM, majorRoads);
    if (osmData) osmData.detailEndM = detailEndM;
    perfEnd(pBuild, { native: Boolean(osmNat), blds: osmData?.buildingCount ?? 0, verts: osmData?.vertexCount ?? 0 });
    const pTag = perfBegin('건물:벽면태깅', { verts: osmData?.vertexCount ?? 0 });
    tagNearWallExposure(osmData, elements, majorRoads, lat, lon);
    perfEnd(pTag);
    fullFinished = true;
    const pMerge = perfBegin('건물:PLATEAU병합');
    const data = mergePlateauIntoBuildingMesh(osmData, plateauOverlay?.mesh ?? null);
    perfEnd(pMerge, { blds: data?.buildingCount ?? 0, verts: data?.vertexCount ?? 0 });
    if (data && opts.fineM && plateauOverlay?.mesh) data.fineM = opts.fineM;
    if (!partialMvt) {
      buildingCache.set(key, data);
      if (data && data.vertexCount > 0 && (!opts.fineM || data.fineM)) {   // 정밀 건물을 못 받은 것은 저장하지 않음
        // 싸기 · 압축은 별도 스레드지만 자료를 넘기는 복사가 있어, 로딩이 몰린 때를 피해 뒤로 미룸
        setTimeout(() => { void writeBuildingMeshDiskCache(key, data); }, 4500);
      }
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
