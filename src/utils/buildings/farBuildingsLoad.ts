/**
 * 먼 건물 받기 (2026-11-19, docs/SANDBOX_MODE_PLAN.md 6.3) — `farBuildings.ts` 의 계획대로 타일을 받아, 보이는 건물만 남깁니다.
 *
 * 한 번에 받는 양을 세 겹으로 묶습니다. 도심 z14 타일은 한 장이 0.2~0.8 MB(서울 표본)라 사방을 다 받으면 수십 MB 이기 때문입니다.
 *  1. 방위 범위(`sector`): 보는 방향 ± 반폭의 타일만 계획합니다.
 *  2. 타일 수 한도(`maxTiles`)와 바이트 한도(`maxBytes`): 가까운 타일부터 받다가 한도에 닿으면 멈추고 `truncated` 로 알립니다.
 *  3. 타일마다 보이는 건물만 남기고(`perTileCap`), 합칠 때 큰 것부터 `FAR_MAX_BUILDINGS` 채까지.
 *
 * 타일은 받자마자 디코드해 후보만 남기고 바이트는 버립니다(공용 타일 캐시에도 넣지 않습니다). 한 번 읽은 타일은 호출 사이에
 * `existing` 맵으로 이어 받아 다시 받지 않습니다. 네트워크는 `loadTile` 로 바꿔 끼울 수 있어 시험이 가짜 타일로 돕니다.
 */
import {
  decodeMvtTile,
  extractOuterRings,
  fetchMvtTileRaw,
  LAMP_ROAD_CLASSES,
  LAMP_SPACING_M,
  MAX_RENDER_HEIGHT_M,
  ringSignedArea,
  tileListForRadius,
  tilePointToLonLat,
  type MvtLayer,
  type TileCoord,
} from './mvtTiles';
import { decodeFar1Tile } from './far1TileCodec';
import { fetchCustomFarCityTile, hasCustomFarCityAt } from '../geo/geoTileRouter';
import type { HeightSampler } from '../terrain/demPick';
import { buildHorizonProfile, normAz, type HorizonProfile } from '../terrain/horizon';
import type { BuildingMeshData, OsmBuildingElement } from './buildingTiles';
import { inferLowRiseHeightM, isUntaggedLowHeight } from './buildingHeightInfer';
import { concatPickIndex } from './buildingPick';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';
import { gzipSync, gunzipSync } from 'fflate';
import { nativeGzipAsync, nativeGunzipAsync } from '../../../modules/native-bake';
import {
  FAR_CLUSTER_RINGS,
  FAR_INNER_M,
  FAR_MAX_BUILDINGS,
  FAR_MAX_TILES,
  FAR_OUTER_M,
  isVolumeLandmark,
  lonLatToEastSouth,
  planFarTiles,
  selectVisibleFar,
  visibleAngleDeg,
  type FarCandidate,
  type FarPick,
  type FarTilePlan,
} from './farBuildings';
import {
  CITY_REF_LOCAL,
  lightAt,
  sampleCityLightPatch,
  type CityLightField,
  type NightLights,
} from './cityLightMap';

/** 한 번 부를 때 받는 바이트 한도(압축 전 타일 크기 합) — 갯수/바이트 제한 해제. */
export const FAR_MAX_BYTES = Number.POSITIVE_INFINITY;
/** 타일 하나에서 남기는 건물 수 상한 — 제한 해제. */
export const FAR_PER_TILE_CAP = Number.POSITIVE_INFINITY;
const CONCURRENCY = 4;
const FAR_TILE_LAYERS = new Set(['building', 'transportation']);

/** 한 타일을 읽은 결과 — 보이는 건물과 큰 도로(LAMP_ROAD_CLASSES) 일렬 가로등·도로 선분 좌표. */
export interface FarTileData {
  key: string;
  picks: Array<FarPick<FarBuildingCandidate>>;
  /** 큰 도로 중심선을 따라 한 개씩 일렬로 찍은 가로등 위경도 [lat, lon, ...] 쌍 */
  roadLamps?: Float32Array;
  /** 주간 원거리 연속 도로 띠용 선분 [lat0, lon0, lat1, lon1, halfWidthM, ...] */
  roadSegs?: Float32Array;
  /** 받은 바이트(0 = 시험용 가짜 타일) */
  bytes: number;
}

export interface FarBuildingCandidate extends FarCandidate {
  minHeightM: number;
  roofShape?: string;
  roofHeight?: string;
  roofDirection?: string;
  roofOrientation?: string;
  /** 발자국 실효 반폭(m) */
  halfWidthM?: number;
  /** 발자국 장축 반경(m) */
  majorHalfM?: number;
  /** 발자국 주축 단위 벡터 (동, 남) */
  axisE?: number;
  axisS?: number;
}

const tileKey = (t: TileCoord) => `${t.z}/${t.x}/${t.y}`;

/** 타일의 building 레이어 → 후보(바깥 링 하나가 건물 하나). 가까운 건물 읽기와 같은 높이 규칙·중복 규칙을 씁니다. */
export function candidatesFromLayer(
  tc: TileCoord,
  layer: MvtLayer,
  noRing = false,
  keepPromotedRings = false,
): FarBuildingCandidate[] {
  const out: FarBuildingCandidate[] = [];
  const ext = layer.extent;
  const nw = tilePointToLonLat(tc.x, tc.y, tc.z, 0, 0, 1);
  const se = tilePointToLonLat(tc.x, tc.y, tc.z, 1, 1, 1);
  const midLatRad = ((nw.lat + se.lat) * 0.5 * Math.PI) / 180;
  const mPerUnitX = (Math.abs(se.lon - nw.lon) * 111320 * Math.cos(midLatRad)) / ext;
  const mPerUnitY = (Math.abs(nw.lat - se.lat) * 110574) / ext;
  const areaScale = mPerUnitX * mPerUnitY;

  // 1차 패스: hide_3d 기반 발자국(오페라하우스·대성당·의사당 등 다중 building:part 랜드마크)의 경계 상자를 수집합니다.
  const hide3dBoxes: Array<[number, number, number, number]> = [];
  for (const f of layer.features) {
    if (f.type !== 3) continue;
    if (!(f.props.hide_3d === true || f.props.hide_3d === 1 || f.props.hide_3d === 'true')) continue;
    for (const ring of extractOuterRings(f.rings)) {
      if (ring.length < 3) continue;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of ring) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      if (maxX > minX && maxY > minY) hide3dBoxes.push([minX - 2, maxX + 2, minY - 2, maxY + 2]);
    }
  }

  for (const f of layer.features) {
    if (f.type !== 3) continue;
    if (f.props.hide_3d === true || f.props.hide_3d === 1 || f.props.hide_3d === 'true') continue;
    const rawH = typeof f.props.render_height === 'number' ? f.props.render_height : undefined;
    const minH = typeof f.props.render_min_height === 'number' ? Math.max(0, f.props.render_min_height) : 0;
    const bClass = typeof f.props.building === 'string' ? f.props.building
      : typeof f.props['building:part'] === 'string' ? f.props['building:part']
      : typeof f.props.class === 'string' ? f.props.class : undefined;
    const needsInfer = minH <= 0.2 && isUntaggedLowHeight(rawH, bClass);
    const baseH = Math.max(3.5, Math.min(MAX_RENDER_HEIGHT_M, rawH ?? 9));
    const rShape = typeof f.props['roof:shape'] === 'string' ? f.props['roof:shape'] : typeof f.props.roof_shape === 'string' ? f.props.roof_shape : undefined;
    const rHeight = typeof f.props['roof:height'] === 'number' ? String(f.props['roof:height']) : typeof f.props['roof:height'] === 'string' ? f.props['roof:height'] : typeof f.props.roof_height === 'number' ? String(f.props.roof_height) : undefined;
    const rDir = typeof f.props['roof:direction'] === 'number' ? String(f.props['roof:direction']) : typeof f.props['roof:direction'] === 'string' ? f.props['roof:direction'] : typeof f.props.roof_direction === 'number' ? String(f.props.roof_direction) : typeof f.props.roof_direction === 'string' ? f.props.roof_direction : undefined;
    const rOrient = typeof f.props['roof:orientation'] === 'string' ? f.props['roof:orientation'] : typeof f.props.roof_orientation === 'string' ? f.props.roof_orientation : undefined;
    const rShapeNorm = (rShape ?? '').toLowerCase().trim();
    const hasSpecialRoof = rShapeNorm.length > 0 && rShapeNorm !== 'flat';
    for (const ring of extractOuterRings(f.rings)) {
      const rArea = Math.abs(ringSignedArea(ring));
      if (ring.length < 3 || rArea < 1) continue;
      let sx = 0, sy = 0;
      for (const p of ring) { sx += p.x; sy += p.y; }
      const cx = sx / ring.length, cy = sy / ring.length;
      if (cx < 0 || cx >= ext || cy < 0 || cy >= ext) continue;
      // 고리를 버리는(dropRings) 경우에도 2x2 공분산으로 발자국 폭·장축·방향을 가볍게 보존합니다.
      let cxx = 0, cyy = 0, cxy = 0;
      for (const p of ring) {
        const dx = (p.x - cx) * mPerUnitX;
        const dy = (p.y - cy) * mPerUnitY;
        cxx += dx * dx;
        cyy += dy * dy;
        cxy += dx * dy;
      }
      const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
      const axisE = Math.cos(theta);
      const axisS = Math.sin(theta);
      let majMin = Infinity, majMax = -Infinity;
      for (const p of ring) {
        const proj = (p.x - cx) * mPerUnitX * axisE + (p.y - cy) * mPerUnitY * axisS;
        if (proj < majMin) majMin = proj;
        if (proj > majMax) majMax = proj;
      }
      const majorHalfM = Math.max(3.0, Math.min(120.0, (majMax - majMin) * 0.5));
      const areaM2 = rArea * areaScale;
      const halfWidthM = Math.max(4.5, Math.min(60.0, Math.sqrt(areaM2) * 0.52));
      const c = tilePointToLonLat(tc.x, tc.y, tc.z, cx, cy, ext);
      const h = needsInfer ? inferLowRiseHeightM({ areaM2, neighborDensity: 0.45, bClass, seed: ((cx * 0.013 + cy * 0.037) % 1 + 1) % 1 }) : baseH;
      let inHide3d = false;
      for (let bi = 0; bi < hide3dBoxes.length; bi++) {
        const box = hide3dBoxes[bi];
        if (cx >= box[0] && cx <= box[1] && cy >= box[2] && cy <= box[3]) {
          inHide3d = true;
          break;
        }
      }
      const isComplexShape = inHide3d || minH > 0.2 || hasSpecialRoof || (ring.length >= 16 && areaM2 >= 600);
      const keepRing = !noRing || (keepPromotedRings && (isComplexShape || isVolumeLandmark({ heightM: h, areaM2, bClass })));
      out.push({
        lat: c.lat, lon: c.lon, heightM: h, minHeightM: minH,
        roofShape: rShape, roofHeight: rHeight, roofDirection: rDir, roofOrientation: rOrient,
        halfWidthM, majorHalfM, axisE, axisS,
        areaM2, bClass, isComplexShape,
        ring: keepRing ? ring.map(p => tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, ext)) : [],
      });
    }
  }
  return out;
}

/**
 * 타일의 transportation 레이어에서 가로등 기준 도로(motorway·trunk·primary·secondary, 터널 제외)를 골라
 * 양쪽이 아니라 도로 중심선을 따라 한 개씩(LAMP_SPACING_M 간격) 가로등 위경도 [lat, lon, ...] 를 추출합니다.
 */
export function roadLampsFromLayer(tc: TileCoord, layer: MvtLayer, spacingM = LAMP_SPACING_M): Float32Array {
  const ext = layer.extent || 4096;
  const nw = tilePointToLonLat(tc.x, tc.y, tc.z, 0, 0, 1);
  const se = tilePointToLonLat(tc.x, tc.y, tc.z, 1, 1, 1);
  const midLatRad = ((nw.lat + se.lat) * 0.5 * Math.PI) / 180;
  const mPerUnitX = (Math.abs(se.lon - nw.lon) * 111320 * Math.cos(midLatRad)) / ext;
  const mPerUnitY = (Math.abs(nw.lat - se.lat) * 110574) / ext;
  const out: number[] = [];
  const MAX_PER_TILE = 2400;

  for (const f of layer.features) {
    if (f.type !== 2) continue;
    const cls = String(f.props.class ?? '').toLowerCase();
    if (!LAMP_ROAD_CLASSES.has(cls)) continue;
    if (String(f.props.brunnel ?? '') === 'tunnel') continue;
    for (const line of f.rings) {
      if (line.length < 2) continue;
      let carry = spacingM * 0.5;
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i];
        const dxM = (b.x - a.x) * mPerUnitX;
        const dyM = (b.y - a.y) * mPerUnitY;
        const len = Math.hypot(dxM, dyM);
        if (len < 1e-3) continue;
        for (let t = spacingM - carry; t <= len; t += spacingM) {
          const u = t / len;
          const px = a.x + (b.x - a.x) * u;
          const py = a.y + (b.y - a.y) * u;
          // 타일 버퍼 바깥 점은 인접 타일에서 찍히므로 [0, ext) 안쪽만 기록해 경계 중복을 막고 선이 매끄럽게 이어지게 함
          if (px < 0 || px >= ext || py < 0 || py >= ext) continue;
          const c = tilePointToLonLat(tc.x, tc.y, tc.z, px, py, ext);
          out.push(c.lat, c.lon);
          if (out.length >= MAX_PER_TILE * 2) return new Float32Array(out);
        }
        carry = (carry + len) % spacingM;
      }
    }
  }
  return new Float32Array(out);
}

const FAR_ROAD_HALF_WIDTH_M: Record<string, number> = {
  motorway: 13.0,
  trunk: 11.0,
  primary: 9.0,
  secondary: 7.0,
  tertiary: 5.5,
};

/**
 * 타일의 transportation 레이어에서 주간 원거리 연속 도로 리본용 선분 [lat0, lon0, lat1, lon1, halfWidthM, ...] 을 추출합니다.
 * 간선도로(motorway~secondary)를 우선 담고 여유분으로 tertiary 를 채워 도심 주요 도로망이 끊김 없이 이어지게 합니다.
 */
export function roadSegmentsFromLayer(tc: TileCoord, layer: MvtLayer): Float32Array {
  const ext = layer.extent || 4096;
  const nw = tilePointToLonLat(tc.x, tc.y, tc.z, 0, 0, 1);
  const se = tilePointToLonLat(tc.x, tc.y, tc.z, 1, 1, 1);
  const midLatRad = ((nw.lat + se.lat) * 0.5 * Math.PI) / 180;
  const mPerUnitX = (Math.abs(se.lon - nw.lon) * 111320 * Math.cos(midLatRad)) / ext;
  const mPerUnitY = (Math.abs(nw.lat - se.lat) * 110574) / ext;
  const out: number[] = [];
  const MAX_SEGS_PER_TILE = 1600;
  const MIN_SEG_M = 10.0;

  for (let pass = 0; pass < 2; pass++) {
    for (const f of layer.features) {
      if (f.type !== 2) continue;
      const cls = String(f.props.class ?? '').toLowerCase();
      const halfW = FAR_ROAD_HALF_WIDTH_M[cls];
      if (!halfW) continue;
      const isTertiary = cls === 'tertiary';
      if ((pass === 0 && isTertiary) || (pass === 1 && !isTertiary)) continue;
      if (String(f.props.brunnel ?? '') === 'tunnel') continue;
      for (const line of f.rings) {
        if (line.length < 2) continue;
        let ax = line[0].x;
        let ay = line[0].y;
        for (let i = 1; i < line.length; i++) {
          const bx = line[i].x;
          const by = line[i].y;
          const dxM = (bx - ax) * mPerUnitX;
          const dyM = (by - ay) * mPerUnitY;
          const segLen = Math.hypot(dxM, dyM);
          const isLast = i === line.length - 1;
          if (segLen < MIN_SEG_M && !isLast) continue;
          if (segLen < 4.0) {
            ax = bx;
            ay = by;
            continue;
          }
          const mx = (ax + bx) * 0.5;
          const my = (ay + by) * 0.5;
          if (mx >= 0 && mx < ext && my >= 0 && my < ext) {
            const ca = tilePointToLonLat(tc.x, tc.y, tc.z, ax, ay, ext);
            const cb = tilePointToLonLat(tc.x, tc.y, tc.z, bx, by, ext);
            out.push(ca.lat, ca.lon, cb.lat, cb.lon, halfW);
            if (out.length >= MAX_SEGS_PER_TILE * 5) return new Float32Array(out);
          }
          ax = bx;
          ay = by;
        }
      }
    }
  }
  return new Float32Array(out);
}

export type LoadTileFn = (
  tc: TileCoord,
  signal?: AbortSignal,
) => Promise<{ layer: MvtLayer | null; transportLayer?: MvtLayer | null; bytes: number }>;

/** 기본 타일 읽기: 네트워크에서 받아 building·transportation 레이어를 함께 디코드(공용 캐시에는 넣지 않음). */
export const loadTileFromNetwork = async (
  tc: TileCoord,
  signal?: AbortSignal,
  forceRefresh = false,
): Promise<{ layer: MvtLayer | null; transportLayer?: MvtLayer | null; bytes: number }> => {
  const raw = await fetchMvtTileRaw(tc, { signal, cache: false, forceRefresh });
  const layers = decodeMvtTile(raw, FAR_TILE_LAYERS);
  return {
    layer: layers.building ?? null,
    transportLayer: layers.transportation ?? null,
    bytes: raw.length,
  };
};

export interface FarLoadArgs {
  lat: number;
  lon: number;
  eyeM: number;
  sample: HeightSampler;
  profile?: HorizonProfile;
  /** 보는 방향 ± 반폭(°). 없으면 사방(비쌈). */
  sector?: { azDeg: number; halfWidthDeg: number };
  /** 이미 읽은 타일(이어 받기). 이 맵에 새로 읽은 타일이 더해집니다. */
  existing?: Map<string, FarTileData>;
  signal?: AbortSignal;
  outerM?: number;
  minVisibleDeg?: number;
  /** 건물 하나를 남길 최소 보이는 각(°). 없으면 minVisibleDeg. 불빛 점은 땅 가림을 깊이 시험에 맡기므로 매우 낮게(−90). */
  pickMinVisibleDeg?: number;
  keepTile?: (lat: number, lon: number) => boolean;
  /** 불빛 점만 쓸 때: 건물 윤곽(고리)을 버려 메모리를 아낍니다(건물 7만 채 × 고리 수십 점). */
  dropRings?: boolean;
  /** true 면 1~14 km Track A 탈락 건물을 공간 격자 클러스터(Track B)로 압축해 포함합니다. 기본값: Boolean(dropRings). */
  clusterBlocks?: boolean;
  /** dropRings 모드에서도 이 거리(m) 이내의 복합 형태·대부피 랜드마크는 3D 메시 승격을 위해 윤곽 고리를 유지합니다. */
  promoteComplex3DMaxDistM?: number;
  maxTiles?: number;
  maxBytes?: number;
  perTileCap?: number;
  loadTile?: LoadTileFn;
  onProgress?: (p: { tilesDone: number; tilesTotal: number; bytes: number }) => void;
  /** 진행 중 사용자 조작 시 잠시 양보하도록 일시정지 여부 반환 */
  shouldPause?: () => boolean;
  /** 동시 타일 디코드 수 (기본 CONCURRENCY) */
  concurrency?: number;
  /** 네트워크 다운로드 전용 워커 수(지정 시 네트워크와 JS 디코드를 분리) */
  fetchConcurrency?: number;
  /** 지정 시 planFarTiles 대신 이 타일 목록만 직접 로드합니다(초고층 랜드마크 우선 로딩용). */
  explicitTiles?: TileCoord[];
  /** true 면 메모리·디스크 MVT 캐시를 건너뛰고 네트워크에서 다시 받습니다. */
  forceRefresh?: boolean;
}

export interface FarLoadResult {
  /** 이번까지 읽은 모든 타일(existing 포함) */
  tiles: Map<string, FarTileData>;
  plan: FarTilePlan;
  /** 이번 호출에서 받은 바이트·타일 수·실패 수 */
  bytes: number;
  fetched: number;
  failed: number;
  /** 바이트 한도에 닿아 계획한 타일을 다 못 받았다 */
  truncated: boolean;
}

/**
 * 읽어 둔 먼 타일의 후보(관측 위치와 무관). 자리를 옮기면 겹치는 타일은 다시 받거나 풀지 않고 선별만 새로 합니다.
 * 후보 수로 메모리를 막고, 이번 읽기에서 쓴 타일은 밀어내지 않습니다(순서대로 돌며 서로 밀어내면 하나도 못 씀).
 */
type FarDecoded = { cands: FarBuildingCandidate[]; roadLamps?: Float32Array; roadSegs?: Float32Array; bytes: number; load: number };
const FAR_DECODED_MAX_CANDIDATES = 250_000;
const farDecoded = new Map<string, FarDecoded>();
let farDecodedCount = 0;
let farLoadSeq = 0;

function rememberFarTile(key: string, v: FarDecoded): void {
  const old = farDecoded.get(key);
  if (old) { farDecodedCount -= old.cands.length + 1; farDecoded.delete(key); }
  for (const [k, e] of farDecoded) {
    if (farDecodedCount + v.cands.length + 1 <= FAR_DECODED_MAX_CANDIDATES) break;
    if (e.load === v.load) continue;
    farDecodedCount -= e.cands.length + 1;
    farDecoded.delete(k);
  }
  if (farDecodedCount + v.cands.length + 1 > FAR_DECODED_MAX_CANDIDATES) return;
  farDecoded.set(key, v);
  farDecodedCount += v.cands.length + 1;
}

/**
 * 보는 방향의 먼 타일을 계획하고 받아 보이는 건물만 남깁니다. 실패한 타일은 건너뛰고 `failed` 로 셉니다(나머지는 씁니다).
 * 취소(signal)하면 지금까지 받은 것을 돌려줍니다.
 */
export async function loadFarBuildings(args: FarLoadArgs): Promise<FarLoadResult> {
  const { lat, lon, eyeM, sample, signal } = args;
  const profile = args.profile ?? buildHorizonProfile(sample, eyeM);
  const tiles = args.existing ?? new Map<string, FarTileData>();
  const loadTile: LoadTileFn = args.loadTile ?? ((tc, sig) => loadTileFromNetwork(tc, sig, Boolean(args.forceRefresh)));
  const maxBytes = args.maxBytes ?? FAR_MAX_BYTES;
  const perTileCap = args.perTileCap ?? FAR_PER_TILE_CAP;

  // 사전 베이킹된 원거리 야경빛/실루엣(FAR1) PMTiles가 등록된 권역이면 z=14 MVT 수십~백여 장 대신 z=12/13 FAR1을 먼저 사용합니다.
  if (!args.loadTile && args.dropRings && !args.explicitTiles && !signal?.aborted) {
    const farLayer = await hasCustomFarCityAt(lat, lon);
    if (farLayer && !signal?.aborted) {
      const farZ = farLayer.maxZoom;
      const farOuterM = args.outerM ?? FAR_OUTER_M;
      const mPerDegLatF = 110574.0;
      const mPerDegLonF = 111320.0 * Math.cos((lat * Math.PI) / 180);
      const rawFarTiles = tileListForRadius(lat, lon, farOuterM, farZ).filter((tc) => {
        if (!args.keepTile) return true;
        const kt = args.keepTile;
        const nw = tilePointToLonLat(tc.x, tc.y, tc.z, 0, 0, 1);
        const se = tilePointToLonLat(tc.x, tc.y, tc.z, 1, 1, 1);
        const mLat = (nw.lat + se.lat) * 0.5;
        const mLon = (nw.lon + se.lon) * 0.5;
        return kt(mLat, mLon) || kt(nw.lat, nw.lon) || kt(nw.lat, se.lon) || kt(se.lat, nw.lon) || kt(se.lat, se.lon);
      }).sort((a, b) => {
        const ma = tilePointToLonLat(a.x, a.y, a.z, 0.5, 0.5, 1);
        const mb = tilePointToLonLat(b.x, b.y, b.z, 0.5, 0.5, 1);
        const da = Math.hypot((ma.lon - lon) * mPerDegLonF, (ma.lat - lat) * mPerDegLatF);
        const db = Math.hypot((mb.lon - lon) * mPerDegLonF, (mb.lat - lat) * mPerDegLatF);
        return da - db;
      });
      const farPlan: FarTilePlan = { tiles: rawFarTiles, considered: rawFarTiles.length, hidden: 0 };
      const seq = ++farLoadSeq;
      const farKeyOf = (tc: TileCoord) => `far1:${tileKey(tc)}`;
      const farWanted = rawFarTiles.filter((t) => !tiles.has(farKeyOf(t)));
      const farReused = !args.forceRefresh ? farWanted.filter((t) => farDecoded.has(farKeyOf(t))) : [];
      for (const t of farReused) farDecoded.get(farKeyOf(t))!.load = seq;
      const farTodo = farReused.length ? farWanted.filter((t) => !farDecoded.has(farKeyOf(t))) : farWanted;

      let fNext = 0;
      let fDone = 0;
      let fBytes = 0;
      let fFetched = 0;
      let fFailed = 0;

      const applyFar1Decoded = (tc: TileCoord, d: Omit<FarDecoded, 'load'>) => {
        const key = farKeyOf(tc);
        const picks = selectVisibleFar(profile, sample, lat, lon, d.cands, {
          outerM: farOuterM,
          minVisibleDeg: args.pickMinVisibleDeg ?? args.minVisibleDeg,
          maxBuildings: perTileCap,
          fairCap: true,
          clusterBlocks: false,
        });
        tiles.set(key, { key, picks, roadLamps: d.roadLamps, roadSegs: d.roadSegs, bytes: d.bytes });
        fFetched++;
      };

      for (let i = 0; i < farReused.length && !signal?.aborted; i++) {
        applyFar1Decoded(farReused[i], farDecoded.get(farKeyOf(farReused[i]))!);
      }
      if (farTodo.length) args.onProgress?.({ tilesDone: 0, tilesTotal: farTodo.length, bytes: 0 });

      const fConc = Math.max(1, Math.min(args.fetchConcurrency ?? args.concurrency ?? CONCURRENCY, Math.max(1, farTodo.length)));
      const fWorker = async () => {
        for (;;) {
          if (signal?.aborted) return;
          const idx = fNext++;
          if (idx >= farTodo.length) return;
          const tc = farTodo[idx];
          try {
            const raw = await fetchCustomFarCityTile(tc.z, tc.x, tc.y, signal);
            if (!raw || raw.byteLength === 0) {
              fDone++;
              args.onProgress?.({ tilesDone: fDone, tilesTotal: farTodo.length, bytes: fBytes });
              continue;
            }
            const decoded = decodeFar1Tile(raw);
            if (decoded && !signal?.aborted) {
              const d = {
                cands: decoded.candidates,
                roadLamps: decoded.roadLamps,
                roadSegs: decoded.roadSegs,
                bytes: raw.byteLength,
              };
              rememberFarTile(farKeyOf(tc), { ...d, load: seq });
              applyFar1Decoded(tc, d);
              fBytes += raw.byteLength;
            } else if (!decoded) {
              fFailed++;
            }
          } catch {
            if (signal?.aborted) return;
            fFailed++;
          }
          fDone++;
          args.onProgress?.({ tilesDone: fDone, tilesTotal: farTodo.length, bytes: fBytes });
        }
      };
      if (farTodo.length > 0) {
        await Promise.all(Array.from({ length: fConc }, fWorker));
      }
      if (fFetched > 0 || farReused.length > 0) {
        return { tiles, plan: farPlan, bytes: fBytes, fetched: fFetched, failed: fFailed, truncated: false };
      }
      if (__DEV__) {
        console.warn('[FarLights] far-city(FAR1) 타일 없음 — 기존 z=14 MVT로 폴백합니다.');
      }
    }
  }

  const plan: FarTilePlan = args.explicitTiles
    ? { tiles: args.explicitTiles, considered: args.explicitTiles.length, hidden: 0 }
    : planFarTiles(profile, sample, lat, lon, {
        sector: args.sector,
        outerM: args.outerM,
        minVisibleDeg: args.minVisibleDeg,
        keepTile: args.keepTile,
        maxTiles: args.maxTiles ?? FAR_MAX_TILES,
      });
  const loadSeq = ++farLoadSeq;
  const reusable = !args.loadTile && !args.forceRefresh;
  const decodedKey = (tc: TileCoord) => `${tileKey(tc)}|${args.dropRings ? 1 : 0}${(args.promoteComplex3DMaxDistM ?? 0) > 0 ? 1 : 0}`;
  const wanted = plan.tiles.filter(t => !tiles.has(tileKey(t)));
  const reused = reusable ? wanted.filter(t => farDecoded.has(decodedKey(t))) : [];
  for (const t of reused) farDecoded.get(decodedKey(t))!.load = loadSeq;   // 새 타일에 밀려나지 않게 먼저 표시
  const todo = reused.length ? wanted.filter(t => !farDecoded.has(decodedKey(t))) : wanted;
  let next = 0, done = 0, bytes = 0, fetched = 0, failed = 0, truncated = false;

  const conc = Math.max(1, Math.min(args.concurrency ?? CONCURRENCY, Math.max(1, todo.length)));
  const fetchConc = !args.loadTile ? Math.max(conc, Math.min(args.fetchConcurrency ?? 0, Math.max(1, todo.length))) : 0;
  const promoteDistM = args.dropRings ? (args.promoteComplex3DMaxDistM ?? 0) : 0;
  const keepPromoted = promoteDistM > 0;
  const useClusterBlocks = args.clusterBlocks ?? Boolean(args.dropRings);
  const stripOrPromote = (picks: Array<FarPick<FarBuildingCandidate>>) => {
    if (!args.dropRings) return picks;
    if (!keepPromoted) return picks.map(p => ({ ...p, item: { ...p.item, ring: [] } }));
    return picks.map(p => {
      const keep = p.item.ring.length >= 3 && p.distM <= promoteDistM && p.visibleDeg > 0.02 && (p.item.isComplexShape || isVolumeLandmark(p.item));
      return keep ? p : { ...p, item: { ...p.item, ring: [] } };
    });
  };

  /** 타일 후보를 지금 자리에서 다시 골라 결과에 넣습니다. */
  const keepTileResult = (tc: TileCoord, d: Omit<FarDecoded, 'load'>) => {
    const picks = selectVisibleFar(profile, sample, lat, lon, d.cands, {
      outerM: args.outerM,
      minVisibleDeg: args.pickMinVisibleDeg ?? args.minVisibleDeg,
      maxBuildings: perTileCap,
      fairCap: args.dropRings,
      clusterBlocks: useClusterBlocks,
    });
    tiles.set(tileKey(tc), { key: tileKey(tc), picks: stripOrPromote(picks), roadLamps: d.roadLamps, roadSegs: d.roadSegs, bytes: d.bytes });
    fetched++;
  };
  const addDecoded = (tc: TileCoord, layer: MvtLayer | null, transportLayer: MvtLayer | null | undefined, size: number) => {
    const d = {
      cands: layer ? candidatesFromLayer(tc, layer, !!args.dropRings, keepPromoted) : [],
      roadLamps: transportLayer ? roadLampsFromLayer(tc, transportLayer) : undefined,
      roadSegs: transportLayer ? roadSegmentsFromLayer(tc, transportLayer) : undefined,
      bytes: size,
    };
    if (!args.loadTile) rememberFarTile(decodedKey(tc), { ...d, load: loadSeq });
    keepTileResult(tc, d);
  };

  const waitIfPaused = async (maxWaitMs = 1500) => {
    let waited = 0;
    while (args.shouldPause?.() && !signal?.aborted && waited < maxWaitMs) {
      await new Promise(r => setTimeout(r, 80));
      waited += 80;
    }
  };

  const withTileTimeout = async <T>(fn: (sig: AbortSignal) => Promise<T>, timeoutMs = 12000): Promise<T> => {
    const tileCtl = new AbortController();
    const onParentAbort = () => tileCtl.abort();
    if (signal) {
      if (signal.aborted) {
        tileCtl.abort();
      } else {
        signal.addEventListener('abort', onParentAbort, { once: true });
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        fn(tileCtl.signal),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => {
            tileCtl.abort();
            rej(new Error('far tile timeout'));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onParentAbort);
    }
  };

  for (let i = 0; i < reused.length && !signal?.aborted; i++) {
    keepTileResult(reused[i], farDecoded.get(decodedKey(reused[i]))!);
    if (i % 8 === 7) await new Promise(r => setTimeout(r, 0));
  }
  if (todo.length) args.onProgress?.({ tilesDone: 0, tilesTotal: todo.length, bytes: 0 });

  if (fetchConc > conc) {
    // 네트워크(N병렬)와 JS protobuf 디코드(M병렬)를 분리해 다운로드 대기와 JS 점유를 겹치지 않게 합니다.
    const MAX_QUEUE = 10;
    const rawQueue: Array<{ tc: TileCoord; raw: Uint8Array }> = [];
    let producersDone = false;

    const producer = async () => {
      for (;;) {
        if (signal?.aborted || bytes >= maxBytes) {
          if (bytes >= maxBytes) truncated = true;
          return;
        }
        while (rawQueue.length >= MAX_QUEUE && !signal?.aborted) {
          await new Promise(r => setTimeout(r, 25));
        }
        if (signal?.aborted || bytes >= maxBytes) return;
        const i = next++;
        if (i >= todo.length) return;
        const tc = todo[i];
        try {
          const raw = await withTileTimeout((sig) => fetchMvtTileRaw(tc, { signal: sig, cache: false, forceRefresh: args.forceRefresh }));
          bytes += raw.length;
          if (signal?.aborted) return;
          rawQueue.push({ tc, raw });
        } catch {
          if (signal?.aborted) return;
          failed++;
          done++;
          args.onProgress?.({ tilesDone: done, tilesTotal: todo.length, bytes });
        }
      }
    };

    const consumer = async () => {
      for (;;) {
        if (signal?.aborted) return;
        const item = rawQueue.shift();
        if (!item) {
          if (producersDone) return;
          await new Promise(r => setTimeout(r, 15));
          continue;
        }
        await waitIfPaused();
        if (signal?.aborted) return;
        try {
          const layers = decodeMvtTile(item.raw, FAR_TILE_LAYERS);
          addDecoded(item.tc, layers.building ?? null, layers.transportation, item.raw.length);
        } catch {
          if (signal?.aborted) return;
          failed++;
        }
        done++;
        args.onProgress?.({ tilesDone: done, tilesTotal: todo.length, bytes });
        await new Promise(r => setTimeout(r, 0));
      }
    };

    const prodAll = Promise.all(Array.from({ length: fetchConc }, producer)).finally(() => { producersDone = true; });
    await Promise.all([prodAll, ...Array.from({ length: conc }, consumer)]);
  } else {
    const worker = async () => {
      for (;;) {
        await waitIfPaused();
        if (signal?.aborted) return;
        if (bytes >= maxBytes) { truncated = true; return; }
        const i = next++;
        if (i >= todo.length) return;
        const tc = todo[i];
        try {
          // 타일 하나가 응답 없이 걸려도 전체(Promise.all)가 영영 안 끝나지 않게 12 초 시한 + AbortController 취소를 둡니다.
          const { layer, transportLayer, bytes: b } = await withTileTimeout((sig) => loadTile(tc, sig));
          bytes += b;
          await waitIfPaused();
          if (signal?.aborted) return;
          addDecoded(tc, layer, transportLayer, b);
        } catch {
          if (signal?.aborted) return;
          failed++;
        }
        done++;
        args.onProgress?.({ tilesDone: done, tilesTotal: todo.length, bytes });
        await new Promise(r => setTimeout(r, 0));
      }
    };
    await Promise.all(Array.from({ length: conc }, worker));
  }
  if (next < todo.length && bytes >= maxBytes) truncated = true;
  return { tiles, plan, bytes, fetched, failed, truncated };
}

/** 읽은 타일들의 보이는 건물을 큰 것부터 `cap` 채까지 건물 요소로 바꿉니다(병합 기하의 입력). */
export function picksToElements(tiles: Iterable<FarTileData>, cap = FAR_MAX_BUILDINGS): OsmBuildingElement[] {
  const all: Array<FarPick<FarBuildingCandidate>> = [];
  for (const t of tiles) {
    for (const p of t.picks) {
      if (p.item.ring.length >= 3) all.push(p);
    }
  }
  all.sort((a, b) => (b.visibleDeg + (b.item.isComplexShape ? 0.25 : 0)) - (a.visibleDeg + (a.item.isComplexShape ? 0.25 : 0)));
  const keep = Number.isFinite(cap) && all.length > cap ? all.slice(0, cap) : all;
  return keep.map(p => {
    const tags: Record<string, string | undefined> = { height: p.item.heightM.toFixed(2) };
    if (p.item.minHeightM > 0.2) tags.min_height = p.item.minHeightM.toFixed(2);
    if (p.item.roofShape) tags['roof:shape'] = p.item.roofShape;
    if (p.item.roofHeight) tags['roof:height'] = p.item.roofHeight;
    if (p.item.roofDirection) tags['roof:direction'] = p.item.roofDirection;
    if (p.item.roofOrientation) tags['roof:orientation'] = p.item.roofOrientation;
    if (p.item.bClass) tags.building = p.item.bClass;
    return { tags, geometry: p.item.ring };
  });
}

/** 원거리 건물의 층별 야간 불빛 점 데이터(3D 메시 없이 점만 렌더링). */
export interface FarBuildingLightData {
  /** [eastM, localY, southM] × count */
  positions: Float32Array;
  /** [turnOffThreshold(0..1), toneSeed(0..1)] × count */
  seeds: Float32Array;
  count: number;
  /** 건물별 세로 어두운 실루엣 띠 정점 [eastM, y, southM] × (silCount * 4) */
  silPositions: Float32Array;
  /** 실루엣 좌우 부호 · 반폭 · 건물 방향(`packSilSide`) × (silCount * 4) */
  silSides: Float32Array;
  /** 실루엣 삼각형 인덱스 (Uint32Array, 건물당 6개, 15,000채 제한 없이 전 건물 수용) */
  silIndices: Uint32Array;
  silCount: number; /** 디스크 캐시 경로에서 되살린 1~6 km 승격 3D 건물(farPromotedCache.ts) — 불빛 타일이 빈 동안 mergeBuildings 가 씁니다. */ promoted?: import('./farPromotedCache').FarPromoted | null;
}

function hash01(a: number, b: number, c: number): number {
  const x = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * 윤곽 한 변: 부호 = 좌우, 정수부 = 반폭 × 10(0.1 m 눈금), 소수부 = 건물 방향(0~90° → 0~0.98). 풀기는 farCityGlsl.ts `SIL_SIDE_VERT_GLSL` · farCity.wgsl.ts.
 * 정점 자료를 늘리지 않고 방향을 함께 싣습니다(디스크 캐시 꼴 그대로).
 */
export function packSilSide(sign: number, halfWidthM: number, axisE: number, axisS: number): number {
  const q = Math.PI / 2, a = Math.atan2(axisS, axisE);
  return sign * (Math.max(1, Math.round(halfWidthM * 10)) + 0.98 * Math.min(0.9999, (((a % q) + q) % q) / q));
}

/** 읽은 원거리 타일에서 건물당 대략 층별 1개씩 야간 창문 불빛 좌표를 추출합니다. */
export function buildFarBuildingLights(
  tiles: Iterable<FarTileData>,
  lat0: number,
  lon0: number,
  opts: {
    floorHeightM?: number;
    maxFloorsPerBldg?: number;
    maxPoints?: number;
    syntheticBlocks?: ReadonlyArray<FarPick<FarBuildingCandidate>>;
  } = {},
): FarBuildingLightData | null {
  const floorHeightM = opts.floorHeightM ?? 3.2;
  const maxFloorsPerBldg = opts.maxFloorsPerBldg ?? 28;
  const maxPoints = opts.maxPoints ?? Number.POSITIVE_INFINITY;
  const singles: Array<FarPick<FarBuildingCandidate>> = [];
  const clusterDedup = new Map<string, FarPick<FarBuildingCandidate>>();
  for (const t of tiles) {
    for (const p of t.picks) {
      if (p.item.isCluster) {
        const key = p.item.clusterKey ?? `${p.item.clusterRing ?? 0}:${p.item.lat.toFixed(5)}:${p.item.lon.toFixed(5)}`;
        const prev = clusterDedup.get(key);
        if (!prev || (p.item.areaM2 ?? 0) > (prev.item.areaM2 ?? 0)) {
          clusterDedup.set(key, p);
        }
      } else {
        singles.push(p);
      }
    }
  }
  const synth = opts.syntheticBlocks;
  if (singles.length === 0 && clusterDedup.size === 0 && (!synth || synth.length === 0)) return null;
  singles.sort((a, b) => b.visibleDeg - a.visibleDeg);

  // 전역 클러스터 링별 상한(FAR_CLUSTER_RINGS.cap)을 면적 내림차순으로 강제합니다.
  const clusterByRing: Array<Array<FarPick<FarBuildingCandidate>>> = FAR_CLUSTER_RINGS.map(() => []);
  for (const p of clusterDedup.values()) {
    const ri = p.item.clusterRing ?? 0;
    if (ri >= 0 && ri < clusterByRing.length) clusterByRing[ri].push(p);
  }
  const keptClusters: Array<FarPick<FarBuildingCandidate>> = [];
  for (let ri = 0; ri < clusterByRing.length; ri++) {
    const list = clusterByRing[ri];
    if (list.length === 0) continue;
    list.sort((a, b) => (b.item.areaM2 ?? 0) - (a.item.areaM2 ?? 0));
    const cap = FAR_CLUSTER_RINGS[ri].cap;
    const sliced = list.length > cap ? list.slice(0, cap) : list;
    for (const p of sliced) keptClusters.push(p);
  }
  const baseAll = keptClusters.length > 0 ? [...singles, ...keptClusters] : singles;
  const all = synth && synth.length > 0 ? [...baseAll, ...synth] : baseAll;

  const posList: number[] = [];
  const seedList: number[] = [];
  const silPos: number[] = [];
  const silSides: number[] = [];
  const silIdx: number[] = [];
  let count = 0;
  let silCount = 0;
  for (const pick of all) {
    if (Number.isFinite(maxPoints) && count >= maxPoints) break;
    const b = pick.item;
    const isCluster = Boolean(b.isCluster);
    const cover = isCluster ? Math.max(0.12, Math.min(1.0, b.clusterCover ?? 0.5)) : 1.0;
    const [eastM, southM] = lonLatToEastSouth(lat0, lon0, b.lat, b.lon);
    const usableH = Math.max(floorHeightM, b.heightM - b.minHeightM);
    // 멀수록 층별 점을 솎습니다(4.5 km 밖에서 거리에 반비례) — 중거리(0.9~4.5 km) 창문 밀도를 충분히 유지.
    const dM = Math.hypot(eastM, southM);
    const isPromoted3D = b.ring.length >= 3;
    // 30.5 km 이내 3D 승격 랜드마크는 windowMesh/litMesh가 이미 원거리 창문·층띠를 그리므로 중복 원거리 점을 생략합니다.
    if (isPromoted3D && dM < 30500) continue;
    const rawFloors = Math.round((usableH / floorHeightM) * Math.min(1, 4500 / Math.max(dM, 1)));
    const floors = Math.max(1, Math.min(isCluster ? Math.min(maxFloorsPerBldg, 18) : maxFloorsPerBldg, rawFloors));
    const stepY = usableH / floors;

    // 1안+2안: 발자국 크기·방향 및 지붕 형태를 반영해 다중 수직 기둥(rib)과 상·하단 폭 테이퍼를 만듭니다.
    const baseHalfW = isCluster
      ? Math.max(5.0, Math.min(68.0, b.halfWidthM ?? Math.max(9.5, Math.min(34.0, 8.0 + usableH * 0.16))))
      : Math.max(6.0, Math.min(46.0, b.halfWidthM ?? Math.max(9.5, Math.min(22.0, 8.0 + usableH * 0.16))));
    const majorHalf = b.majorHalfM ?? baseHalfW;
    const axisE = b.axisE ?? 1;
    const axisS = b.axisS ?? 0;

    // 다중 기둥 배치: 높거나(>=48m) 넓은(장축 반경>=22m) 건물만 2~4열로 분할하고 일반 건물은 1열 유지
    let colOffsets: number[] = [0];
    if (isCluster) {
      if (majorHalf >= 42) {
        const span = Math.min(54.0, majorHalf * 0.58);
        colOffsets = [-span, 0, span];
      } else if (majorHalf >= 22) {
        const span = Math.max(7.5, Math.min(40.0, majorHalf * 0.54));
        colOffsets = [-span, span];
      }
    } else if (majorHalf >= 65) {
      const span = Math.min(60.0, majorHalf * 0.64);
      colOffsets = [-span, -span * 0.34, span * 0.34, span];
    } else if (majorHalf >= 40 || (usableH >= 95 && majorHalf >= 24)) {
      const span = Math.min(52.0, majorHalf * 0.62);
      colOffsets = [-span, 0, span];
    } else if (usableH >= 48 || majorHalf >= 22) {
      const span = Math.max(7.5, Math.min(40.0, majorHalf * 0.56));
      colOffsets = [-span, span];
    }
    const numCols = colOffsets.length;
    const ribBaseHalfW = numCols === 1
      ? baseHalfW
      : Math.max(5.2, Math.min(isCluster ? 28.0 : 18.0, (baseHalfW / numCols) * 1.18));

    const rs = (b.roofShape ?? '').toLowerCase().trim();
    const parsedRoofH = b.roofHeight ? parseFloat(b.roofHeight) : NaN;
    const isPointedRoof = rs === 'pyramidal' || rs === 'cone' || rs === 'onion' || rs === 'spire';
    const isDomeRoof = rs === 'dome' || rs === 'round';
    const isSlopedRoof = rs === 'gabled' || rs === 'hipped' || rs === 'mansard' || rs === 'gambrel' || rs === 'skillion' || rs === 'saltbox';
    const hasShapedRoof = isPointedRoof || isDomeRoof || isSlopedRoof;
    const rawRoofH = Number.isFinite(parsedRoofH) && parsedRoofH > 0.5
      ? parsedRoofH
      : (hasShapedRoof ? Math.max(3.0, Math.min(usableH * 0.28, baseHalfW * 0.65)) : 0);
    const roofH = Math.min(usableH * 0.45, rawRoofH);

    const emitSilSegment = (cx: number, cz: number, y0: number, y1: number, w0: number, w1: number) => {
      if (y1 - y0 < 0.5) return;
      const base = silCount * 4;
      silPos.push(
        cx, y0, cz,
        cx, y0, cz,
        cx, y1, cz,
        cx, y1, cz,
      );
      silSides.push(packSilSide(-1, w0, axisE, axisS), packSilSide(1, w0, axisE, axisS), packSilSide(1, w1, axisE, axisS), packSilSide(-1, w1, axisE, axisS));
      silIdx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      silCount++;
    };

    for (let ci = 0; ci < numCols; ci++) {
      const off = colOffsets[ci];
      const colE = eastM + axisE * off;
      const colS = southM + axisS * off;
      // 3~4열 대형 랜드마크의 바깥 날개는 높이를 살짝 낮춰 계단식 셋백 실루엣을 표현합니다.
      const isOuterWing = numCols >= 3 && (ci === 0 || ci === numCols - 1);
      const wingScale = isOuterWing && usableH >= 75 ? 0.80 : 1.0;
      const colTopY = b.minHeightM + usableH * wingScale;
      const colUsableH = Math.max(floorHeightM, colTopY - b.minHeightM);
      const colFloors = isOuterWing
        ? Math.max(1, Math.round(floors * wingScale))
        : floors;
      const wBase = isOuterWing ? ribBaseHalfW * 0.88 : ribBaseHalfW;
      // 중거리(0.9~5.5 km) 막대 건물도 실제 건물 폭에 맞춰 가로 2~4열 창문 점을 배치해 3D 건물과의 밀도 단차를 줄입니다.
      let subCols = 1;
      if (isCluster) {
        const denseW = wBase * Math.sqrt(cover);
        if (dM < 4500) {
          subCols = denseW >= 16 ? 4 : denseW >= 9.5 ? 3 : denseW >= 5.0 ? 2 : 1;
        } else if (dM < 9000) {
          subCols = denseW >= 14 ? 3 : denseW >= 7.0 ? 2 : 1;
        } else {
          subCols = denseW >= 12 ? 2 : 1;
        }
      } else if (dM < 2800) {
        subCols = wBase >= 14 ? 4 : wBase >= 8.5 ? 3 : wBase >= 5.2 ? 2 : 1;
      } else if (dM < 5500) {
        subCols = wBase >= 12 ? 3 : wBase >= 6.5 ? 2 : 1;
      }
      const jitterSpan = isCluster ? Math.min(12.0, wBase * 0.45) : 0.7;
      const guaranteedFloor = Math.floor(hash01(colE + 3.1, colS + 7.7, 99 + ci) * colFloors);
      const perpE = -axisS;
      const perpS = axisE;
      // 시선과 평행한 축에 놓여도 창문이 한 줄로 겹치지 않도록, 건물 장축이 시선과 가까울수록 가로(수직) 축으로 펼칩니다.
      const viewE = dM > 1 ? eastM / dM : 1;
      const viewS = dM > 1 ? southM / dM : 0;
      const axisAlign = Math.abs(axisE * viewE + axisS * viewS);
      const spreadE = axisAlign > 0.72 ? perpE : axisE;
      const spreadS = axisAlign > 0.72 ? perpS : axisS;

      const countBefore = count;
      for (let si = 0; si < subCols && count < maxPoints; si++) {
        const uCol = subCols === 1 ? 0 : (-0.66 + (1.32 * si) / (subCols - 1));
        const subOff = uCol * wBase;
        const baseE = colE + spreadE * subOff;
        const baseS = colS + spreadS * subOff;
        const subGuaranteed = si === 0
          ? guaranteedFloor
          : Math.floor(hash01(baseE + 5.3, baseS - 4.1, 71 + si) * colFloors);
        for (let f = 0; f < colFloors && count < maxPoints; f++) {
          const h1 = hash01(baseE, baseS, f + 1 + si * 37);
          const h2 = hash01(baseE + 17.3, baseS - 11.7, f + 5 + si * 53);
          const h3 = hash01(baseE - 9.1, baseS + 23.4, f + 13 + si * 79);
          const jx = (h1 - 0.5) * jitterSpan;
          const jz = (h2 - 0.5) * jitterSpan;
          const jy = (hash01(baseE + 31.7, baseS + 19.3, f + 29 + si * 61) - 0.5) * stepY * 0.7;
          const localY = Math.max(b.minHeightM + 0.5, Math.min(colTopY, b.minHeightM + (f + 0.5) * stepY + jy));
          if (localY > colTopY) break;
          // 클러스터는 점유율(cover)에 따라 소등 임계값을 높여 성긴 밝은 덩어리·수직 레이저 스택을 방지합니다.
          const turnOff = isCluster
            ? Math.min(1.0, h3 * (0.45 + 0.55 / Math.sqrt(cover)) + (1 - cover) * 0.30)
            : ((f === subGuaranteed && si < 2) ? h3 * 0.14 : h3);
          posList.push(baseE + jx, localY, baseS + jz);
          seedList.push(turnOff, h2);
          count++;
        }
      }

      if ((count > countBefore || isCluster) && !isPromoted3D) {
        if (isPointedRoof) {
          if (colUsableH > 18 && roofH >= 2.5 && !isOuterWing) {
            const eaveY = colTopY - roofH;
            const eaveW = wBase * 0.90;
            emitSilSegment(colE, colS, b.minHeightM, eaveY, wBase, eaveW);
            emitSilSegment(colE, colS, eaveY, colTopY, eaveW, 0.12);
          } else {
            emitSilSegment(colE, colS, b.minHeightM, colTopY, wBase, 0.12);
          }
        } else if (isDomeRoof) {
          if (colUsableH > 18 && roofH >= 2.5 && !isOuterWing) {
            const eaveY = colTopY - roofH;
            const eaveW = wBase * 0.92;
            emitSilSegment(colE, colS, b.minHeightM, eaveY, wBase, eaveW);
            emitSilSegment(colE, colS, eaveY, colTopY, eaveW, wBase * 0.28);
          } else {
            emitSilSegment(colE, colS, b.minHeightM, colTopY, wBase, wBase * 0.34);
          }
        } else if (isSlopedRoof) {
          if (colUsableH > 22 && roofH >= 2.5 && !isOuterWing) {
            const eaveY = colTopY - roofH;
            emitSilSegment(colE, colS, b.minHeightM, eaveY, wBase, wBase * 0.96);
            emitSilSegment(colE, colS, eaveY, colTopY, wBase * 0.96, wBase * 0.48);
          } else {
            emitSilSegment(colE, colS, b.minHeightM, colTopY, wBase, wBase * 0.55);
          }
        } else if (colUsableH >= 80 && !isOuterWing) {
          // 초고층 평지붕 랜드마크: 상층부 셋백(setback) 2단 실루엣
          const stepYSetback = b.minHeightM + colUsableH * 0.68;
          emitSilSegment(colE, colS, b.minHeightM, stepYSetback, wBase, wBase * 0.94);
          emitSilSegment(colE, colS, stepYSetback, colTopY, wBase * 0.78, wBase * 0.68);
        } else {
          const topW = colUsableH >= 40 ? wBase * 0.88 : wBase;
          emitSilSegment(colE, colS, b.minHeightM, colTopY, wBase, topW);
        }
      }
    }
  }
  if (count === 0) return null;
  return {
    positions: new Float32Array(posList),
    seeds: new Float32Array(seedList),
    count,
    silPositions: new Float32Array(silPos),
    silSides: new Float32Array(silSides),
    silIndices: new Uint32Array(silIdx),
    silCount,
  };
}

/**
 * 읽은 원거리 타일들에서 큰 도로(motorway·trunk·primary·secondary, 터널 제외) 중심선을 따라
 * 한 개씩 일렬로 찍은 가로등 좌표를 로컬 미터 [eastM, southM, ...] 쌍(최대 30 km)으로 변환합니다.
 */
export function buildFarRoadLamps(
  tiles: Iterable<FarTileData>,
  lat0: number,
  lon0: number,
  opts: { innerM?: number; outerM?: number; maxLamps?: number } = {},
): Float32Array | null {
  const innerM = opts.innerM ?? FAR_INNER_M;
  const outerM = opts.outerM ?? FAR_OUTER_M;
  const maxLamps = opts.maxLamps ?? 120000;
  const out: number[] = [];
  let count = 0;
  for (const t of tiles) {
    const rl = t.roadLamps;
    if (!rl || rl.length < 2) continue;
    for (let i = 0; i + 1 < rl.length; i += 2) {
      const [eastM, southM] = lonLatToEastSouth(lat0, lon0, rl[i], rl[i + 1]);
      const d = Math.hypot(eastM, southM);
      if (d < innerM || d > outerM) continue;
      out.push(eastM, southM);
      count++;
      if (count >= maxLamps) return new Float32Array(out);
    }
  }
  return count > 0 ? new Float32Array(out) : null;
}


/** 원거리 주간 도로 리본 메시 데이터 (지면 밀착 연속 쿼드). */
export interface FarRoadMeshData {
  /** [eastM, 0, southM] × (segCount * 4) */
  positions: Float32Array;
  /** [perpE, perpS, signedHalfWidthM] × (segCount * 4) */
  offsets: Float32Array;
  /** 삼각형 인덱스 (Uint32Array, 선분당 6개) */
  indices: Uint32Array;
  segCount: number;
}

/**
 * 읽은 원거리 타일들에서 주간 중·원거리 연속 도로 리본 메시를 만듭니다.
 * 근거리 uPaveTex(±1.6 km)와 자연스럽게 이어지도록 800 m ~ 26 km 구간을 덮습니다.
 */
export function buildFarRoadMeshData(
  tiles: Iterable<FarTileData>,
  lat0: number,
  lon0: number,
  opts: { innerM?: number; outerM?: number; maxSegs?: number } = {},
): FarRoadMeshData | null {
  const innerM = opts.innerM ?? 800;
  const outerM = opts.outerM ?? 26000;
  const maxSegs = opts.maxSegs ?? 28000;
  const posList: number[] = [];
  const offList: number[] = [];
  const idxList: number[] = [];
  let segCount = 0;

  for (const t of tiles) {
    const rs = t.roadSegs;
    if (!rs || rs.length < 5) continue;
    for (let i = 0; i + 4 < rs.length; i += 5) {
      const [e0, s0] = lonLatToEastSouth(lat0, lon0, rs[i], rs[i + 1]);
      const [e1, s1] = lonLatToEastSouth(lat0, lon0, rs[i + 2], rs[i + 3]);
      const dMid = Math.hypot((e0 + e1) * 0.5, (s0 + s1) * 0.5);
      if (dMid < innerM || dMid > outerM) continue;
      const dx = e1 - e0;
      const dz = s1 - s0;
      const len = Math.hypot(dx, dz);
      if (len < 2.0) continue;
      const tx = dx / len;
      const tz = dz / len;
      const px = -tz;
      const pz = tx;
      const halfW = rs[i + 4];
      const cap = Math.min(halfW * 0.45, 6.0);
      const ae = e0 - tx * cap;
      const as = s0 - tz * cap;
      const be = e1 + tx * cap;
      const bs = s1 + tz * cap;
      const base = segCount * 4;
      posList.push(
        ae, 0, as,
        ae, 0, as,
        be, 0, bs,
        be, 0, bs,
      );
      offList.push(
        px, pz, -halfW,
        px, pz, halfW,
        px, pz, halfW,
        px, pz, -halfW,
      );
      idxList.push(base, base + 1, base + 2, base, base + 2, base + 3);
      segCount++;
      if (segCount >= maxSegs) break;
    }
    if (segCount >= maxSegs) break;
  }
  if (segCount === 0) return null;
  return {
    positions: new Float32Array(posList),
    offsets: new Float32Array(offList),
    indices: new Uint32Array(idxList),
    segCount,
  };
}

const FAR_LIGHT_MAGIC = 0x324c5246; // 'FRL2'

export function packFarLightBundle(
  lights: FarBuildingLightData | null,
  lamps: Float32Array | null,
  roads: FarRoadMeshData | null = null,
): Uint8Array {
  const count = lights?.count ?? 0;
  const silCount = lights?.silCount ?? 0;
  const lampFloats = lamps?.length ?? 0;
  const roadSegs = roads?.segCount ?? 0;
  const totalBytes = 20 + (count * 5 + silCount * 22 + lampFloats + roadSegs * 30) * 4;
  const buf = new ArrayBuffer(totalBytes);
  const u32 = new Uint32Array(buf, 0, 5);
  u32[0] = FAR_LIGHT_MAGIC;
  u32[1] = count;
  u32[2] = silCount;
  u32[3] = lampFloats;
  u32[4] = roadSegs;
  let off = 20;
  const putF32 = (src: Float32Array | undefined, len: number) => {
    if (len > 0 && src) new Float32Array(buf, off, len).set(src.subarray(0, len));
    off += len * 4;
  };
  const putU32 = (src: Uint32Array | undefined, len: number) => {
    if (len > 0 && src) new Uint32Array(buf, off, len).set(src.subarray(0, len));
    off += len * 4;
  };
  putF32(lights?.positions, count * 3);
  putF32(lights?.seeds, count * 2);
  putF32(lights?.silPositions, silCount * 12);
  putF32(lights?.silSides, silCount * 4);
  putU32(lights?.silIndices, silCount * 6);
  putF32(lamps ?? undefined, lampFloats);
  putF32(roads?.positions, roadSegs * 12);
  putF32(roads?.offsets, roadSegs * 12);
  putU32(roads?.indices, roadSegs * 6);
  return new Uint8Array(buf);
}

export function unpackFarLightBundle(
  raw: Uint8Array,
): { lights: FarBuildingLightData | null; lamps: Float32Array | null; roads: FarRoadMeshData | null } | null {
  try {
    if (raw.byteLength < 20) return null;
    const aligned = raw.byteOffset % 4 === 0
      ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
      : new Uint8Array(raw).buffer;
    const hdr = new Uint32Array(aligned, 0, 5);
    if (hdr[0] !== FAR_LIGHT_MAGIC) return null;
    const count = hdr[1];
    const silCount = hdr[2];
    const lampFloats = hdr[3];
    const roadSegs = hdr[4];
    const expected = 20 + (count * 5 + silCount * 22 + lampFloats + roadSegs * 30) * 4;
    if (aligned.byteLength !== expected) return null;
    let off = 20;
    const takeF32 = (len: number) => {
      const view = new Float32Array(aligned, off, len);
      off += len * 4;
      return view;
    };
    const takeU32 = (len: number) => {
      const view = new Uint32Array(aligned, off, len);
      off += len * 4;
      return view;
    };
    const positions = takeF32(count * 3);
    const seeds = takeF32(count * 2);
    const silPositions = takeF32(silCount * 12);
    const silSides = takeF32(silCount * 4);
    const silIndices = takeU32(silCount * 6);
    const lampsRaw = takeF32(lampFloats);
    const roadPositions = takeF32(roadSegs * 12);
    const roadOffsets = takeF32(roadSegs * 12);
    const roadIndices = takeU32(roadSegs * 6);
    const lights: FarBuildingLightData | null = count > 0
      ? { positions, seeds, count, silPositions, silSides, silIndices, silCount }
      : null;
    const lamps: Float32Array | null = lampFloats > 0 ? lampsRaw : null;
    const roads: FarRoadMeshData | null = roadSegs > 0
      ? { positions: roadPositions, offsets: roadOffsets, indices: roadIndices, segCount: roadSegs }
      : null;
    return { lights, lamps, roads };
  } catch {
    return null;
  }
}

export function farLightDiskCacheKey(lat: number, lon: number): string {
  return `farlights_v14_${lat.toFixed(3)}_${lon.toFixed(3)}`;
}

export async function readFarLightDiskCache(
  lat: number,
  lon: number,
): Promise<{ lights: FarBuildingLightData | null; lamps: Float32Array | null; roads: FarRoadMeshData | null } | null> {
  const compressed = await readAuxBinaryCache(farLightDiskCacheKey(lat, lon));
  if (!compressed || compressed.byteLength === 0) return null;
  try {
    const raw = (await nativeGunzipAsync(compressed)) ?? gunzipSync(compressed);
    return unpackFarLightBundle(raw);
  } catch {
    return null;
  }
}

export async function writeFarLightDiskCache(
  lat: number,
  lon: number,
  lights: FarBuildingLightData | null,
  lamps: Float32Array | null,
  roads: FarRoadMeshData | null = null,
  prepackedRaw?: Uint8Array,
): Promise<void> {
  if (!lights && !lamps && !roads && !prepackedRaw) return;
  try {
    const raw = prepackedRaw ?? packFarLightBundle(lights, lamps, roads);
    const gz = (await nativeGzipAsync(raw)) ?? gzipSync(raw);
    writeAuxBinaryCache(farLightDiskCacheKey(lat, lon), gz);
  } catch {
    // ignore cache write errors
  }
}

/**
 * 병합 기하 둘을 하나로 잇습니다(같은 중심 위경도로 만든 것끼리). 가까운 건물에 먼 건물을 붙일 때 씁니다.
 * 둘 중 하나가 비면 다른 쪽을 그대로 돌려줍니다.
 */
export function concatBuildingMeshData(a: BuildingMeshData | null, b: BuildingMeshData | null): BuildingMeshData | null {
  const bridges = a?.bridges ?? b?.bridges;
  if (!a || a.vertexCount === 0) return b && bridges ? { ...b, bridges } : b;
  if (!b || b.vertexCount === 0) return a;
  const cat = (x: Float32Array, y: Float32Array) => { const o = new Float32Array(x.length + y.length); o.set(x, 0); o.set(y, x.length); return o; };
  const sa = a.styles ?? new Float32Array(a.vertexCount);
  const sb = b.styles ?? new Float32Array(b.vertexCount);
  return {
    pick: concatPickIndex(a.pick, b.pick),
    positions: cat(a.positions, b.positions),
    normals: cat(a.normals, b.normals),
    groundPos: cat(a.groundPos, b.groundPos),
    wallCoords: cat(a.wallCoords, b.wallCoords),
    styles: cat(sa, sb),
    buildingCount: a.buildingCount + b.buildingCount,
    vertexCount: a.vertexCount + b.vertexCount,
    ...(bridges ? { bridges } : {}),
  };
}
