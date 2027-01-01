/**
 * **건물 자리 고도 깎기** (2026-11-18, 사용자 요청: 지형과 건물이 겹침).
 *
 * ## 왜
 *
 * Terrarium 고도 타일은 도시에서 대부분 위성 레이더(SRTM 계열) 값이라 **건물 높이가 섞인 표면 고도(DSM)** 입니다.
 * 나고야역 타일(z15 한 장 넓이)에서 Terrarium 은 −29~24 m, 표준편차 5.4 m 인데, 국토지리원 레이저 맨땅 자료(DEM5A)는
 * −6~9 m, 표준편차 1.2 m 였습니다. 그 '언덕' 위에 지도 건물을 또 세우니 지형과 건물이 겹치거나 떠 보였습니다.
 *
 * ## 어떻게
 *
 * 1. 촘촘한 DEM 패치를 GPU 에서 읽어(readRenderTargetPixels) 고도로 풉니다.
 * 2. 지도 건물 덮개(mvtTiles 의 `bld`)로 DEM 칸마다 **건물 밀도**(둘레 약 100 m 평균 덮개 비율)를 냅니다.
 *    밀도가 낮은 곳(교외 단독주택 드문 곳·산)은 손대지 않습니다 — 진짜 언덕과 봉우리를 지키려고.
 * 3. 건물이 빽빽한 둘레에서만 **열기 다음 닫기**(최솟값→최댓값, 최댓값→최솟값) 회색조 형태학 필터를 겁니다.
 *    창 한 변 약 110 m 보다 작은 솟음(건물)과 꺼짐(레이더 잡음 구멍)은 지워지고 그보다 큰 지형은 남습니다.
 * 4. 원래 고도와 걸러낸 고도를 밀도 가중으로 섞어 다시 Terrarium 으로 싸고, 새 텍스처로 패치를 바꿉니다.
 *
 * 지형 격자·건물 바닥·바다판·하늘 보임(AO) 굽기가 모두 같은 패치를 읽으므로, 바꾼 뒤 setPatch 를 다시 부르면 함께 맞춰집니다.
 * 실측이 아닌 추정이라 맨땅 자료보다는 덜 정확합니다.
 */
import * as THREE from 'three';
import type { DemPatch } from './demTiles';
import { smoothstep } from '../math';
import { perfStart, perfEnd } from '../perf/perfTrace';
import { nativeFlattenDemPatch } from '../../../modules/native-bake';
import { isBareDemTile } from '../geo/geoTileRouter';
import { packRoads, type RoadLine } from './roadGrade';
import { ROAD_SOLVE_HEADER } from '../buildings/roadSurfaceMesh';
import { applyAdaptiveBankBevel, levelClosedLakes } from './demWaterLevel';
import {
  decodeTbk1TileIntoRgba,
  encodeTbk1TileFromRgba,
  readBakedTerrainTile,
  selectCoveredBlockTiles,
  writeBakedTerrainTile,
} from './terrainTileCache';

/** demTiles.ts 의 DEM_TILE_SIZE_PX 와 같음(그 모듈은 앱 의존성을 끌어와 시험에서 못 읽으므로 값만). */
const DEM_TILE_SIZE_PX = 256;

/** 건물 덮개 격자(0/255). 행 = +Z 남, 열 = +X 동, 관측자 중심 ±halfM. */
export interface BuildingCover {
  size: number;
  halfM: number;
  data: Uint8Array;
  /**
   * 2026-11-19 건물 발자국 바깥 고리(동 x, 남 z, m 쌍). 있으면 건물마다 발자국 아래 고도를 **한 높이의 바닥**으로 맞춥니다.
   * 건물은 중심점 지반 고도를 바닥으로 쓰므로(BuildingField), 발자국 아래 지형이 그 한 값이면 떠 보이거나 파묻히지 않습니다.
   */
  footprints?: Float32Array[];
  /**
   * 2026-11-19 물 덮개(0~255, 관측자 둘레 ±halfM), 촘촘한 것 먼저. 있으면 강·호수 자리 고도를 평평한 수면으로 맞춥니다
   * (사용자: 내륙의 물이 땅 위에 씌워져 강이 오르락내리락함). 표면 고도 자료는 수면 위 다리·배·둑 높이와 레이더 잡음이 섞여 있습니다.
   */
  water?: Array<{ size: number; halfM: number; data: Uint8Array }>;
  /**
   * 포장·도로 덮개(stride 2: [시멘트, 아스팔트], 0~255, 관측자 둘레 ±halfM).
   * 있으면 도로 노면 아래의 국소 고도 요철(인접 건물·수목 레이더 반사 잔여분)을 완만하게 다림질해
   * 직선 도로가 위아래·좌우로 구불거리거나 도로 한가운데 가짜 언덕 그림자가 생기는 것을 막습니다.
   */
  pave?: { size: number; halfM: number; data: Uint8Array };
  /** 도로 중심선(`buildings/roadLines.ts`). 있으면 포장 덮개 다림질 대신 기울기 한계를 지키는 도로 다듬기(`roadGrade.ts`)를 씁니다. */
  roads?: readonly RoadLine[] | null;
}

/** 격자가 놓인 자리 — DemPatch 와 WebGPU 의 고도 묶음이 함께 가진 값. */
export interface DemGrid { blockTiles: number; tileSpanM: number; observerU: number; observerV: number; zoom?: number; originTileX?: number; originTileY?: number }

/** "건물 높이 지우기"에 쓸 건물 덮개 — 맨땅 자료인 타일 자리는 비움(지울 건물 높이가 없어, 걸면 진짜 언덕과 골을 깎음). */
export function coverOutsideBareTiles(grid: DemGrid, cover: BuildingCover, bare: readonly boolean[]): Uint8Array {
  if (!bare.some(Boolean)) return cover.data;
  if (bare.every(Boolean)) return new Uint8Array(cover.data.length);
  const out = cover.data.slice(), s = cover.size, b = grid.blockTiles, m = (2 * cover.halfM) / s;
  const tile = (k: number, obs: number) => Math.floor(((k + 0.5) * m - cover.halfM) / grid.tileSpanM + obs);
  for (let j = 0; j < s; j++) {
    const ty = tile(j, grid.observerV);
    if (ty < 0 || ty >= b) continue;
    for (let i = 0; i < s; i++) {
      const tx = tile(i, grid.observerU);
      if (tx >= 0 && tx < b && bare[ty * b + tx]) out[j * s + i] = 0;
    }
  }
  return out;
}

/** 발자국 둘레에서 바닥 높이를 재는 고리 폭(m). */
export const FOOTPRINT_RING_M = 10;
/** 바닥 = 고리 고도의 이 분위수(0 = 가장 낮은 쪽). 비탈에서는 낮은 쪽 땅에 맞춥니다. */
export const FOOTPRINT_LOW_Q = 0.25;

/** 수면 고도: 물 칸만의 최솟값 창 반폭(m) — 다리(대개 폭 40 m 아래)·배·잡음 솟음을 지움. */
export const WATER_MIN_HALF_M = 60;
/** 수면 고도: 물 칸만의 평균 반폭(m) — 강을 따라 천천히 내려가는 수면만 남김. */
export const WATER_MEAN_HALF_M = 250;
/** 넓은 물 판정 반폭(m). 도심 중형 하천·공원 호수까지 포함하고 10 m 안팎 개울은 제외. */
export const WATER_WIDE_HALF_M = 12;

/** 형태학 창 반폭(m). 창 한 변 ≈ 2·이 값 + 칸 하나. 도심 건물(대개 한 변 100 m 아래)보다 크게. */
export const FLATTEN_WINDOW_HALF_M = 70;
/** 고도 자료의 원래 한 칸(m): 물에서 이 안쪽 칸은 강 높이가 섞여 있어 땅 기준으로 쓰지 않습니다. */
export const SHORE_BLUR_M = 30;
/** 건물 밀도를 재는 둘레 반폭(m). */
export const FLATTEN_DENSITY_HALF_M = 100;
/** 건물 밀도(덮개 비율) → 깎는 정도. 이 사이에서 0 → 1. */
export const FLATTEN_DENSITY_RAMP: [number, number] = [0.06, 0.2];

/** 제자리 Hoare Quickselect (O(R) 평균으로 단일 분위수 추출). */
function quickSelect(arr: number[], len: number, k: number): number {
  let lo = 0, hi = len - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const pivot = arr[mid];
    let i = lo, j = hi;
    while (i <= j) {
      while (arr[i] < pivot) i++;
      while (arr[j] > pivot) j--;
      if (i <= j) {
        const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
        i++; j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
  return arr[k];
}

const yieldToLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * 1D Van Herk / Gil-Werman 정확 슬라이딩 min/max (화소당 O(1) — 창 반경 r 과 무관하게 비교 최대 3회).
 * 경계 클램핑 [max(0, i-r) .. min(n-1, i+r)] 결과를 기존 O(r) 루프와 비트 단위로 100% 동일하게 산출합니다.
 */
function vanHerk1D(
  line: Float32Array,
  out: Float32Array,
  n: number,
  r: number,
  useMin: boolean,
  i0: number,
  i1: number,
  prefix: Float32Array,
  suffix: Float32Array,
): void {
  if (r <= 0 || n <= 1) {
    for (let i = i0; i <= i1; i++) out[i] = line[i];
    return;
  }
  const W = 2 * r + 1;
  const bFirst = Math.floor(Math.max(0, i0 - r) / W);
  const bLast = Math.floor(Math.min(n - 1, i1 + r) / W);
  if (useMin) {
    for (let b = bFirst; b <= bLast; b++) {
      const s = b * W;
      const e = Math.min(n - 1, s + W - 1);
      let acc = line[s];
      prefix[s] = acc;
      for (let k = s + 1; k <= e; k++) {
        const v = line[k];
        if (v < acc) acc = v;
        prefix[k] = acc;
      }
      acc = line[e];
      suffix[e] = acc;
      for (let k = e - 1; k >= s; k--) {
        const v = line[k];
        if (v < acc) acc = v;
        suffix[k] = acc;
      }
    }
    for (let i = i0; i <= i1; i++) {
      const left = i > r ? i - r : 0;
      const right = i + r < n - 1 ? i + r : n - 1;
      const bL = (left / W) | 0;
      const bR = (right / W) | 0;
      if (bL !== bR) {
        const a = suffix[left], b = prefix[right];
        out[i] = a < b ? a : b;
      } else {
        out[i] = left === bL * W ? prefix[right] : suffix[left];
      }
    }
  } else {
    for (let b = bFirst; b <= bLast; b++) {
      const s = b * W;
      const e = Math.min(n - 1, s + W - 1);
      let acc = line[s];
      prefix[s] = acc;
      for (let k = s + 1; k <= e; k++) {
        const v = line[k];
        if (v > acc) acc = v;
        prefix[k] = acc;
      }
      acc = line[e];
      suffix[e] = acc;
      for (let k = e - 1; k >= s; k--) {
        const v = line[k];
        if (v > acc) acc = v;
        suffix[k] = acc;
      }
    }
    for (let i = i0; i <= i1; i++) {
      const left = i > r ? i - r : 0;
      const right = i + r < n - 1 ? i + r : n - 1;
      const bL = (left / W) | 0;
      const bR = (right / W) | 0;
      if (bL !== bR) {
        const a = suffix[left], b = prefix[right];
        out[i] = a > b ? a : b;
      } else {
        out[i] = left === bL * W ? prefix[right] : suffix[left];
      }
    }
  }
}

/** 분리 가능한 정사각형 창 최솟값/최댓값(반폭 r 칸). 경계는 안쪽 값만. */
function rankFilter(src: Float32Array, n: number, r: number, useMin: boolean, y0: number, y1: number, x0: number, x1: number): Float32Array {
  const tmp = new Float32Array(src);
  const out = new Float32Array(src);
  if (x0 > x1 || y0 > y1) return out;
  const line = new Float32Array(n);
  const lineOut = new Float32Array(n);
  const prefix = new Float32Array(n);
  const suffix = new Float32Array(n);
  for (let y = y0; y <= y1; y++) {
    const row = y * n;
    const k0 = Math.max(0, x0 - r), k1 = Math.min(n - 1, x1 + r);
    for (let x = k0; x <= k1; x++) line[x] = src[row + x];
    vanHerk1D(line, lineOut, n, r, useMin, x0, x1, prefix, suffix);
    for (let x = x0; x <= x1; x++) tmp[row + x] = lineOut[x];
  }
  const ky0 = Math.max(0, y0 - r), ky1 = Math.min(n - 1, y1 + r);
  for (let x = x0; x <= x1; x++) {
    for (let y = ky0; y <= ky1; y++) line[y] = tmp[y * n + x];
    vanHerk1D(line, lineOut, n, r, useMin, y0, y1, prefix, suffix);
    for (let y = y0; y <= y1; y++) out[y * n + x] = lineOut[y];
  }
  return out;
}

/** 분리 가능한 상자 평균(반폭 r 칸). */
function boxBlur(src: Float32Array, n: number, r: number): Float32Array {
  const tmp = new Float32Array(n * n);
  const out = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    let acc = 0, cnt = 0;
    for (let x = -r; x < n + r; x++) {
      if (x + r < n && x + r >= 0) { acc += src[y * n + x + r]; cnt++; }
      if (x - r - 1 >= 0 && x - r - 1 < n) { acc -= src[y * n + x - r - 1]; cnt--; }
      if (x >= 0 && x < n) tmp[y * n + x] = cnt > 0 ? acc / cnt : 0;
    }
  }
  for (let x = 0; x < n; x++) {
    let acc = 0, cnt = 0;
    for (let y = -r; y < n + r; y++) {
      if (y + r < n && y + r >= 0) { acc += tmp[(y + r) * n + x]; cnt++; }
      if (y - r - 1 >= 0 && y - r - 1 < n) { acc -= tmp[(y - r - 1) * n + x]; cnt--; }
      if (y >= 0 && y < n) out[y * n + x] = cnt > 0 ? acc / cnt : 0;
    }
  }
  return out;
}

export interface FlattenStats {
  /** 손댄 칸 수(가중 > 0.01) */
  touched: number;
  /** 손댄 칸에서 낮아진 평균·최대(m), 높아진 최대(m) */
  meanDropM: number;
  maxDropM: number;
  maxRaiseM: number;
}

/**
 * 고도 배열(행 = 남쪽으로, 열 = 동쪽으로, 칸 texelM)을 건물 밀도 가중으로 깎습니다. 순수 함수 — 시험용으로도 씁니다.
 * `coverAt(i, j)` 는 그 칸의 건물 덮개 비율(0~1)을 돌려줍니다(범위 밖이면 0).
 */
export function flattenHeights(
  h: Float32Array,
  n: number,
  texelM: number,
  coverAt: (i: number, j: number) => number,
  waterAt?: (i: number, j: number) => number,
): { heights: Float32Array; stats: FlattenStats } {
  const cover = new Float32Array(n * n);
  let any = false;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const c = coverAt(i, j);
    cover[j * n + i] = c;
    if (c > 0) any = true;
  }
  const stats: FlattenStats = { touched: 0, meanDropM: 0, maxDropM: 0, maxRaiseM: 0 };
  if (!any) return { heights: h, stats };
  const density = boxBlur(cover, n, Math.max(1, Math.round(FLATTEN_DENSITY_HALF_M / texelM)));
  const w = new Float32Array(n * n);
  let x0 = n, x1 = -1, y0 = n, y1 = -1;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const v = smoothstep(FLATTEN_DENSITY_RAMP[0], FLATTEN_DENSITY_RAMP[1], density[j * n + i]);
    w[j * n + i] = v;
    if (v > 0.001) { if (i < x0) x0 = i; if (i > x1) x1 = i; if (j < y0) y0 = j; if (j > y1) y1 = j; }
  }
  if (x1 < 0) return { heights: h, stats };
  const r = Math.max(1, Math.round(FLATTEN_WINDOW_HALF_M / texelM));
  // 거르는 범위: 가중이 있는 상자 + 창 두 번 몫의 여유(가장자리 값이 바르게 나오게).
  const m = 4 * r;
  const bx0 = Math.max(0, x0 - m), bx1 = Math.min(n - 1, x1 + m), by0 = Math.max(0, y0 - m), by1 = Math.min(n - 1, y1 + m);
  // 열기(솟음 지움) → 닫기(꺼짐 메움).
  // 물 칸은 땅이 아니므로 창의 최솟값에서 뺍니다(C++ building_pad_bake.h 와 같은 식).
  const NO_LAND = 1e9;
  const land = new Float32Array(h);
  if (waterAt) {
    for (let j = by0; j <= by1; j++) for (let i = bx0; i <= bx1; i++) if (waterAt(i, j) >= 0.5) land[j * n + i] = NO_LAND;
    const near = rankFilter(land, n, Math.max(1, Math.round(SHORE_BLUR_M / texelM)), false, by0, by1, bx0, bx1);
    for (let k = 0; k < n * n; k++) if (near[k] >= NO_LAND) land[k] = NO_LAND;
  }
  let f = rankFilter(land, n, r, true, by0, by1, bx0, bx1);
  for (let k = 0; k < n * n; k++) if (f[k] >= NO_LAND) f[k] = -NO_LAND;
  f = rankFilter(f, n, r, false, by0, by1, bx0, bx1);
  f = rankFilter(f, n, r, false, by0, by1, bx0, bx1);
  for (let k = 0; k < n * n; k++) if (f[k] <= -NO_LAND) f[k] = NO_LAND;
  f = rankFilter(f, n, r, true, by0, by1, bx0, bx1);
  for (let k = 0; k < n * n; k++) if (f[k] >= NO_LAND) f[k] = h[k];
  // 창 모양 계단을 풀려고 칸 하나 반폭 평균.
  f = boxBlur(f, n, 1);
  const out = new Float32Array(h);
  let sumDrop = 0;
  for (let k = 0; k < n * n; k++) {
    const wk = w[k];
    if (wk <= 0.001 || land[k] >= NO_LAND) continue;
    let v = h[k] + wk * (f[k] - h[k]);
    // 해수면(<= 0.05 m) 항구 내항·운하 화소가 주변 건물 형태학 닫기(closing)로 메워져 육지로 솟는 현상을 차단합니다.
    if (h[k] <= 0.05 && cover[k] < 0.5 && v > h[k]) v = h[k];
    const d = h[k] - v;
    out[k] = v;
    if (wk > 0.01) {
      stats.touched++;
      sumDrop += d;
      if (d > stats.maxDropM) stats.maxDropM = d;
      if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
    }
  }
  stats.meanDropM = stats.touched ? sumDrop / stats.touched : 0;
  return { heights: out, stats };
}

/**
 * 건물마다 발자국 아래를 한 높이로 맞춥니다. 순수 함수 — 시험용으로도 씁니다.
 * `polys` 는 고도 격자 칸 좌표(칸 i 의 중심 = i + 0.5)의 꼭짓점 쌍 (열, 행) 입니다.
 *
 * 건물 하나의 바닥 = 발자국 바로 바깥 고리(다른 건물 칸은 뺌)에서 고도의 낮은 분위수.
 * 고리가 거의 비는 빽빽한 곳(건물이 맞붙음)은 건드리지 않습니다(그곳은 동네 단위 깎기가 맡음).
 * 바닥이 발자국 안의 가장 높은 값보다 높으면 그 높이로 자릅니다(구덩이 위에 짓지 않음).
 */
export function flattenFootprints(
  h: Float32Array,
  n: number,
  texelM: number,
  polys: Float32Array[],
  waterMask?: Uint8Array,
): { heights: Float32Array; stats: FlattenStats } {
  const stats: FlattenStats = { touched: 0, meanDropM: 0, maxDropM: 0, maxRaiseM: 0 };
  if (!polys.length) return { heights: h, stats };
  const own = new Int32Array(n * n);
  const bb = new Int32Array(polys.length * 4); // x0 x1 y0 y1 (칸, 닫힌 구간); 비면 x1 < x0
  const xs: number[] = [];
  for (let k = 0; k < polys.length; k++) {
    const P = polys[k], m = P.length / 2;
    let minY = Infinity, maxY = -Infinity;
    for (let q = 0; q < m; q++) { const y = P[2 * q + 1]; if (y < minY) minY = y; if (y > maxY) maxY = y; }
    const j0 = Math.max(0, Math.ceil(minY - 0.5)), j1 = Math.min(n - 1, Math.floor(maxY - 0.5));
    let bx0 = n, bx1 = -1, by0 = n, by1 = -1;
    for (let j = j0; j <= j1; j++) {
      const yc = j + 0.5;
      xs.length = 0;
      for (let q = 0; q < m; q++) {
        const r = (q + 1) % m;
        const ax = P[2 * q], ay = P[2 * q + 1], bx = P[2 * r], by = P[2 * r + 1];
        if ((ay <= yc && by > yc) || (by <= yc && ay > yc)) xs.push(ax + ((yc - ay) / (by - ay)) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let q = 0; q + 1 < xs.length; q += 2) {
        const i0 = Math.max(0, Math.ceil(xs[q] - 0.5)), i1 = Math.min(n - 1, Math.floor(xs[q + 1] - 0.5));
        for (let i = i0; i <= i1; i++) {
          own[j * n + i] = k + 1;
          if (i < bx0) bx0 = i;
          if (i > bx1) bx1 = i;
          if (j < by0) by0 = j;
          if (j > by1) by1 = j;
        }
      }
    }
    bb[4 * k] = bx0; bb[4 * k + 1] = bx1; bb[4 * k + 2] = by0; bb[4 * k + 3] = by1;
  }
  const R = Math.max(2, Math.round(FOOTPRINT_RING_M / texelM));
  const pads = new Float32Array(polys.length).fill(NaN);
  const ring: number[] = [];
  for (let k = 0; k < polys.length; k++) {
    const x0 = bb[4 * k], x1 = bb[4 * k + 1], y0 = bb[4 * k + 2], y1 = bb[4 * k + 3];
    if (x1 < x0) continue;
    ring.length = 0;
    let inMax = -Infinity;
    let adjWaterMax = -Infinity;
    for (let j = Math.max(0, y0 - R); j <= Math.min(n - 1, y1 + R); j++) {
      for (let i = Math.max(0, x0 - R); i <= Math.min(n - 1, x1 + R); i++) {
        const idx = j * n + i;
        const isW = !!(waterMask && waterMask[idx]);
        const o = own[idx];
        if (o === k + 1) { if (h[idx] > inMax) inMax = h[idx]; }
        else if (o === 0) {
          if (isW) { if (h[idx] > adjWaterMax) adjWaterMax = h[idx]; }
          else ring.push(h[idx]);
        }
      }
    }
    if (ring.length < 6) continue;
    let pad = quickSelect(ring, ring.length, Math.min(ring.length - 1, Math.floor(ring.length * FOOTPRINT_LOW_Q)));
    if (adjWaterMax > -1e20 && pad < adjWaterMax + 0.3) pad = adjWaterMax + 0.3;
    pads[k] = Math.min(pad, inMax);
  }
  const out = new Float32Array(h);
  let sumDrop = 0;
  for (let k = 0; k < polys.length; k++) {
    const pad = pads[k];
    if (!Number.isFinite(pad)) continue;
    for (let j = bb[4 * k + 2]; j <= bb[4 * k + 3]; j++) {
      for (let i = bb[4 * k]; i <= bb[4 * k + 1]; i++) {
        const idx = j * n + i;
        if (own[idx] !== k + 1) continue;
        if (waterMask && waterMask[idx]) continue;
        const d = h[idx] - pad;
        out[idx] = pad;
        stats.touched++;
        sumDrop += d;
        if (d > stats.maxDropM) stats.maxDropM = d;
        if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
      }
    }
  }
  stats.meanDropM = stats.touched ? sumDrop / stats.touched : 0;
  return { heights: out, stats };
}

/**
 * 물 칸을 평평한 수면 고도로 맞춥니다. 순수 함수 — 시험용으로도 씁니다. `waterAt(i, j)` 는 그 칸의 물 비율(0~1).
 * 수면 = 물 칸만으로 창 최솟값(다리·배 지움) → 물 칸만의 넓은 평균 두 번(강을 따라 완만히). 물 칸은 그 값으로 바꿉니다.
 */
export function flattenWaterHeights(
  h: Float32Array,
  n: number,
  texelM: number,
  waterAt: (i: number, j: number) => number,
): { heights: Float32Array; stats: FlattenStats; waterMask: Uint8Array } {
  const frac = new Float32Array(n * n);
  const wm = new Float32Array(n * n);
  const waterMask = new Uint8Array(n * n);
  let x0 = n, x1 = -1, y0 = n, y1 = -1;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const f = waterAt(i, j);
    frac[j * n + i] = f;
    if (f >= 0.5 && Number.isFinite(h[j * n + i])) {
      wm[j * n + i] = 1;
      if (i < x0) x0 = i; if (i > x1) x1 = i; if (j < y0) y0 = j; if (j > y1) y1 = j;
    }
  }
  const stats: FlattenStats = { touched: 0, meanDropM: 0, maxDropM: 0, maxRaiseM: 0 };
  if (x1 < 0) return { heights: h, stats, waterMask };
  // 넓은 물만(반폭 WATER_WIDE_HALF_M 의 44% 이상이 물) — 도심 중형 하천·공원 호수는 평탄화하고 좁은 개울은 유지.
  {
    const rw = Math.max(1, Math.round(WATER_WIDE_HALF_M / texelM)), core = boxBlur(wm, n, rw);
    for (let k = 0; k < n * n; k++) core[k] = core[k] >= 0.44 ? 1 : 0;
    const keep = rankFilter(core, n, rw + 1, false, 0, n - 1, 0, n - 1);
    x0 = n; x1 = -1; y0 = n; y1 = -1;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i;
      if (wm[k] && !keep[k]) wm[k] = 0;
      if (wm[k]) {
        waterMask[k] = 1;
        if (i < x0) x0 = i; if (i > x1) x1 = i; if (j < y0) y0 = j; if (j > y1) y1 = j;
      }
    }
    if (x1 < 0) return { heights: h, stats, waterMask };
  }
  const BIG = 1e9;
  const src = new Float32Array(n * n).fill(BIG);
  for (let k = 0; k < n * n; k++) if (wm[k]) src[k] = h[k];
  const rMin = Math.max(1, Math.round(WATER_MIN_HALF_M / texelM));
  const mn = rankFilter(src, n, rMin, true, Math.max(0, y0 - 1), Math.min(n - 1, y1 + 1), Math.max(0, x0 - 1), Math.min(n - 1, x1 + 1));
  const rMean = Math.max(1, Math.round(WATER_MEAN_HALF_M / texelM));
  let level = new Float32Array(n * n);
  for (let k = 0; k < n * n; k++) level[k] = wm[k] ? mn[k] : 0;
  const wb = boxBlur(wm, n, rMean);
  for (let pass = 0; pass < 3; pass++) {
    const num = boxBlur(level, n, rMean);
    const next = new Float32Array(n * n);
    for (let k = 0; k < n * n; k++) next[k] = wm[k] && wb[k] > 1e-6 ? num[k] / wb[k] : 0;
    level = next;
  }
  const bounds = { n, texelM, x0, x1, y0, y1 };
  levelClosedLakes(wm, mn, level, bounds, quickSelect);
  const out = new Float32Array(h);
  let sumDrop = 0;
  for (let k = 0; k < n * n; k++) {
    if (!wm[k]) continue;
    const wk = 0.9 + 0.1 * smoothstep(0.5, 0.8, frac[k]);
    const v = h[k] + wk * (level[k] - h[k]);
    const d = h[k] - v;
    out[k] = v;
    stats.touched++;
    sumDrop += d;
    if (d > stats.maxDropM) stats.maxDropM = d;
    if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
  }
  applyAdaptiveBankBevel(out, wm, level, bounds, (d) => {
    stats.touched++;
    sumDrop += d;
    if (d > stats.maxDropM) stats.maxDropM = d;
    if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
  });
  stats.meanDropM = stats.touched ? sumDrop / stats.touched : 0;
  return { heights: out, stats, waterMask };
}

/**
 * **지도에 맞춰 땅을 다듬는 유일한 차례** — 앱(WebGL)과 Windows(WebGPU)가 함께 씁니다. 계산은 모두 C++/WASM(`terrain_compose.h`):
 * 건물 높이 지우기 → 바닷가를 지도 해안선에 맞추기 → 물 고르기 → 도로 다듬기(기울기 한계, `road_grade_bake.h`) → 건물 바닥.
 * 도로 중심선이 없으면(지도 일부를 못 받음) 도로는 예전처럼 포장 덮개 다림질로 합니다.
 */
export async function shapeTerrainRgba(
  rgba: Uint8Array, grid: DemGrid, cover: BuildingCover, shouldAbort?: () => boolean,
): Promise<{ rgba: Uint8Array; stats: FlattenStats; solidRoads?: Float32Array } | null> {
  const n = DEM_TILE_SIZE_PX * grid.blockTiles;
  const roads = cover.roads?.length ? packRoads(cover.roads, ROAD_SOLVE_HEADER) : null;
  const { zoom, originTileX: ox, originTileY: oy, blockTiles: b } = grid;
  const bare = zoom === undefined || ox === undefined || oy === undefined ? []
    : await Promise.all(Array.from({ length: b * b }, (_, i) => isBareDemTile(zoom, ox + (i % b), oy + Math.floor(i / b)).catch(() => false)));
  const res = await nativeFlattenDemPatch({
    rgba, n, tileSpanM: grid.tileSpanM, observerU: grid.observerU, observerV: grid.observerV,
    coverSize: cover.size, coverHalfM: cover.halfM, coverData: coverOutsideBareTiles(grid, cover, bare),
    water: cover.water,
    footprints: cover.footprints,
    pave: cover.pave,
    roads,
  });
  return shouldAbort?.() ? null : res;
}

/** 패치의 원본 Terrarium RGBA 를 읽습니다. 네이티브 rawRgba 가 있으면 GPU readRenderTargetPixels 를 건너뜁니다. */
function readPatchSourceRgba(
  renderer: THREE.WebGLRenderer,
  patch: DemPatch,
  n: number,
): Uint8Array | null {
  const expected = n * n * 4;
  if (patch.rawRgba && patch.rawRgba.byteLength === expected) {
    return patch.rawRgba;
  }
  const target = patch.target;
  if (!target || typeof renderer.readRenderTargetPixels !== 'function') return null;
  const rgba = new Uint8Array(expected);
  try {
    renderer.readRenderTargetPixels(target, 0, 0, n, n, rgba);
  } catch {
    return null;
  }
  return rgba;
}

const DEM_FLAT_MEM_MAX = 3;
const demFlatMemCache = new Map<string, { rgba: Uint8Array; stats: FlattenStats; solidRoads?: Float32Array }>();

function makeDemFlatKey(patch: DemPatch, cover: BuildingCover, n: number): string {
  return (
    `dem_flat_v14_${patch.zoom}_${patch.originTileX}_${patch.originTileY}_${patch.blockTiles}_` +
    `${n}_${Math.round(patch.observerU * 256)}_${Math.round(patch.observerV * 256)}_` +
    `${cover.size}_${cover.footprints?.length ?? 0}_${cover.water?.length ?? 0}_${cover.pave ? 1 : 0}_${cover.roads ? 1 : 0}`
  );
}

function applyFlattenedBytes(patch: DemPatch, cover: BuildingCover, out: Uint8Array, n: number, solidRoads?: Float32Array): void {
  const tex = new THREE.DataTexture(out, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = false;
  tex.needsUpdate = true;
  patch.flattenedTexture?.dispose();
  patch.flattenedTexture = tex;
  patch.texture = tex;
  patch.solidRoads = solidRoads;
  patch.flattenedBy = cover;
}

/**
 * 가까운 땅 패치를 제자리에서 다듬습니다(텍스처를 새것으로 바꿈) + 디스크/메모리 캐시. 같은 덮개로 두 번 부르면 아무것도 안 합니다.
 * 이미 같은 DEM 블록·도시 마스크 조합으로 평탄화한 결과가 디스크에 있으면 `readRenderTargetPixels` 와
 * 모든 형태학·발자국·도로 필터를 100% 생략하고 즉시 복원합니다.
 */
export async function flattenDemPatchUnderBuildingsAsync(
  renderer: THREE.WebGLRenderer,
  patch: DemPatch,
  cover: BuildingCover,
  shouldAbort?: () => boolean,
): Promise<FlattenStats | null> {
  if (patch.flattenedBy === cover) return null;
  const n = DEM_TILE_SIZE_PX * patch.blockTiles;
  const hasSource =
    (patch.rawRgba && patch.rawRgba.byteLength === n * n * 4) ||
    (patch.target && typeof renderer.readRenderTargetPixels === 'function');
  if (!hasSource) return null;
  const cacheKey = makeDemFlatKey(patch, cover, n);

  const memHit = demFlatMemCache.get(cacheKey);
  if (memHit) {
    demFlatMemCache.delete(cacheKey);
    demFlatMemCache.set(cacheKey, memHit);
    if (memHit.stats.touched > 0) applyFlattenedBytes(patch, cover, memHit.rgba, n, memHit.solidRoads);
    else patch.flattenedBy = cover;
    return memHit.stats;
  }

  // 1) 타일 단위 TBK1 캐시 조회: 관측자가 같은 동네 안에서 이동해도 덮개 영역 타일이 모두 구워져 있으면 즉시 조립
  const tTbk = perfStart('DEM', `readTbk1Tiles(${patch.zoom}/${patch.originTileX}/${patch.originTileY})`);
  // 저장된 타일에는 노면 줄이 없어, 도로가 있는 곳은 늘 새로 다듬습니다.
  const needTiles = !cover.roads || cover.roads.length > 0 ? [] : selectCoveredBlockTiles({
    blockTiles: patch.blockTiles,
    originTileX: patch.originTileX,
    originTileY: patch.originTileY,
    observerU: patch.observerU,
    observerV: patch.observerV,
    tileSpanM: patch.tileSpanM,
    coverHalfM: cover.halfM,
    minOverlap: 0.15,
  });
  if (needTiles.length > 0) {
    const tbkHits = await Promise.all(
      needTiles.map((t) => readBakedTerrainTile(patch.zoom, t.tx, t.ty)),
    );
    if (shouldAbort?.()) return null;
    if (tbkHits.every((b) => b !== null)) {
      const srcRgba = readPatchSourceRgba(renderer, patch, n);
      if (srcRgba) {
        const assembled = new Uint8Array(srcRgba);
        let allOk = true;
        for (let i = 0; i < needTiles.length; i++) {
          const tile = needTiles[i];
          const ok = decodeTbk1TileIntoRgba(tbkHits[i]!, assembled, n, tile.dx, tile.dy);
          if (!ok) { allOk = false; break; }
        }
        if (allOk) {
          const stats: FlattenStats = {
            touched: needTiles.length * DEM_TILE_SIZE_PX * DEM_TILE_SIZE_PX,
            meanDropM: 0,
            maxDropM: 0,
            maxRaiseM: 0,
          };
          applyFlattenedBytes(patch, cover, assembled, n);
          demFlatMemCache.set(cacheKey, { rgba: assembled, stats });
          while (demFlatMemCache.size > DEM_FLAT_MEM_MAX) {
            const oldest = demFlatMemCache.keys().next().value;
            if (oldest !== undefined) demFlatMemCache.delete(oldest);
            else break;
          }
          perfEnd(tTbk, `hit ${needTiles.length} tiles`);
          return stats;
        }
      }
    }
  }
  perfEnd(tTbk, 'miss');

  const rgba = readPatchSourceRgba(renderer, patch, n);
  if (!rgba) return null;
  await yieldToLoop();
  if (shouldAbort?.()) return null;

  const shaped = await shapeTerrainRgba(rgba, patch, cover, shouldAbort);
  if (shouldAbort?.() || !shaped) return null;
  if (shaped.stats.touched === 0) {
    patch.flattenedBy = cover;
    return shaped.stats;
  }
  const out = shaped.rgba;
  const stats = shaped.stats;
  applyFlattenedBytes(patch, cover, out, n, shaped.solidRoads);
  demFlatMemCache.set(cacheKey, { rgba: out, stats, solidRoads: shaped.solidRoads });
  while (demFlatMemCache.size > DEM_FLAT_MEM_MAX) {
    const oldest = demFlatMemCache.keys().next().value;
    if (oldest !== undefined) demFlatMemCache.delete(oldest);
    else break;
  }

  // 덮개 안에 95% 이상 포함된 타일은 타일 단위 TBK1 캐시로 영구 저장
  const saveTiles = selectCoveredBlockTiles({
    blockTiles: patch.blockTiles,
    originTileX: patch.originTileX,
    originTileY: patch.originTileY,
    observerU: patch.observerU,
    observerV: patch.observerV,
    tileSpanM: patch.tileSpanM,
    coverHalfM: cover.halfM,
    minOverlap: 0.95,
  });

  if (saveTiles.length > 0 && cover.roads?.length === 0) {   // 도로를 못 받은 판(null)과 도로가 있는 판은 저장하지 않음
    setTimeout(() => {
      void (async () => {
        for (const tile of saveTiles) {
          try {
            const tbk = encodeTbk1TileFromRgba(out, n, tile.dx, tile.dy, patch.zoom, tile.tx, tile.ty);
            if (tbk) await writeBakedTerrainTile(patch.zoom, tile.tx, tile.ty, tbk);
          } catch { /* ignore tile save failure */ }
        }
      })();
    }, 80);
  }
  return stats;
}
