/**
 * farStage.ts — 먼 건물을 **거리가 아니라 채운 수**로 다음 단계에 넘깁니다.
 * 가까운 입체 건물(`near` 채, 늦어도 `nearM` 까지)이 끝나는 곳부터 낱채 `singles` 채, 그 밖은 땅에 고정된 칸으로 묶고, 묶음 수가 `cells` 를 넘으면 칸을 키웁니다.
 * 둘레보다 높이 솟는 건물은 묶지 않습니다. 건물이 적은 곳(낱채가 한도 안)은 받은 그대로입니다.
 * (C++ 짝: far_lights_bake.h stageFar — 한쪽을 고치면 `node tools/precompute/verify-far-lights.js`)
 */
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { isBrowserRuntime } from '../browserRuntime';
import type { FarPick } from './farBuildings';
import type { FarBuildingCandidate } from './farBuildingsLoad';

type Pick = FarPick<FarBuildingCandidate>;
export type FarStageLimit = { singles: number; cells: number; tall: number; near: number; nearM: number };
/** 폰에서 입체로 놓는 가까운 건물 수 */
export const MOBILE_MAX_BUILDINGS = 22_000;
/** 단계마다 그릴 최대 수. near 0 = 수 제한 없음(웹) */
export const FAR_STAGE: FarStageLimit = { singles: 30000, cells: 15000, tall: 15000, near: isBrowserRuntime() ? 0 : MOBILE_MAX_BUILDINGS, nearM: PIPELINE_THRESHOLDS.lod.detailEndM };
/** 둘레보다 솟는 건물의 낮은 끝(m): 낱채로 남기고(`tall` 을 넘으면 올라감), 초고층 타일에서는 입체로 세움 */
export const FAR_TALL_M = 30;
/** 경계 앞뒤로 이 비율만큼 두 단계를 칸마다 섞음 */
const BLEND = 0.15;
/** 모양이 복잡한 · 부피가 큰 낮은 건물을 입체로 세우는 거리(m) */
export const FAR_PROMOTE_M = isBrowserRuntime() ? 9000 : 6000;
/** 칸의 겉보기 크기(라디안) 시작값과 칸의 가장 작은 · 큰 변(m) */
const CELL_RAD = 0.0114, CELL_MIN_M = 40, CELL_MAX_M = 320;

const hash01 = (a: number, b: number, c: number) => { const x = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453; return x - Math.floor(x); };

export function stageFarPicks(singles: Pick[], clusters: Pick[], lat0: number, lon0: number, limit: FarStageLimit = FAR_STAGE): { singles: Pick[]; clusters: Pick[]; merged: Pick[] } {
  const same = { singles, clusters, merged: [] };
  if (singles.length <= limit.singles) return same;
  const RAD = Math.PI / 180, mLat = 111320, mLon = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const east = (p: Pick) => (p.item.lon - lon0) * mLon, south = (p: Pick) => -(p.item.lat - lat0) * mLat;
  let tallM = FAR_TALL_M;
  for (;; tallM *= 1.25) {
    let n = 0;
    for (const p of singles) if (p.item.heightM >= tallM) n++;
    if (n <= limit.tall) break;
  }
  const stays = (p: Pick) => p.item.ring.length >= 3 || p.item.heightM >= tallM;
  const dist: number[] = [];
  for (const p of singles) if (!stays(p)) { const e = east(p), s = south(p); dist.push(Math.sqrt(e * e + s * s)); }
  // 입체 건물이 덮는 곳의 윤곽은 숨겨지므로 낱채 수에 넣지 않음. 자료는 1 km 밖부터라 그 안은 1~2 km 고리(넓이 3배)의 1/3 로 봄
  const sorted = Float64Array.from(dist).sort(), within = (m: number) => { let n = 0; while (n < sorted.length && sorted[n] < m) n++; return n; };
  const full = within(limit.nearM), skip = limit.near > 0 ? Math.max(0, Math.min(full, limit.near - Math.floor(within(2000) / 3))) : full;
  if (skip + limit.singles >= sorted.length) return same;
  const edgeM = sorted[skip + limit.singles], from = edgeM * (1 - BLEND), span = edgeM * 2 * BLEND;
  const all = singles.concat(clusters), stepLon0 = 111320 * Math.max(0.05, Math.cos(Math.round(lat0) * RAD));

  for (let rad = CELL_RAD; ; rad *= 1.15) {
    const keep: Pick[] = [], keepCells: Pick[] = [], at = new Map<number, number>(), acc: number[][] = [];
    for (let i = 0; i < all.length; i++) {
      const p = all[i], b = p.item, out = i < singles.length ? keep : keepCells;
      const e = east(p), s = south(p), d = Math.sqrt(e * e + s * s);
      if (d < from * 0.9 || (i < singles.length && stays(p))) { out.push(p); continue; }
      let level = 0, size = CELL_MIN_M;
      while (size < rad * d && size < CELL_MAX_M) { size *= Math.SQRT2; level++; }
      const stepLat = size / mLat, stepLon = size / stepLon0, iy = Math.floor(b.lat / stepLat), ix = Math.floor(b.lon / stepLon);
      const ce = ((ix + 0.5) * stepLon - lon0) * mLon, cs = -((iy + 0.5) * stepLat - lat0) * mLat;
      const share = (Math.sqrt(ce * ce + cs * cs) - from) / span;
      if (share < 1 && hash01(((ix % 4099) + 4099) % 4099, ((iy % 4093) + 4093) % 4093, 17.9 + level) >= share) { out.push(p); continue; }
      const key = (level * 4194304 + iy + 2097152) * 4194304 + ix + 2097152;
      let k = at.get(key);
      if (k === undefined) { at.set(key, k = acc.length); acc.push([ce, cs, size, 0, 0, 0, 0, 0, 0, 0, 0, 0]); }
      const a = acc[k], area = Math.max(1, b.areaM2 ?? 0), de = e - a[0], ds = s - a[1];
      const half = b.halfWidthM ?? 0, major = b.majorHalfM ?? half, ae = b.axisE ?? 1, as = b.axisS ?? 0, u = (major * major) / 3, v = (half * half) / 3;
      a[3] += area; a[4] += b.heightM * area; a[5] = Math.max(a[5], b.heightM); a[6] += b.minHeightM * area;
      a[7] += de * area; a[8] += ds * area;
      a[9] += (de * de + u * ae * ae + v * as * as) * area; a[10] += (ds * ds + u * as * as + v * ae * ae) * area; a[11] += (de * ds + (u - v) * ae * as) * area;
    }
    // 칸이 가장 커진 뒤에도 넘치면 더 줄일 방법이 없음(rad 가 커져도 같음)
    if (acc.length > limit.cells && rad * edgeM < CELL_MAX_M) continue;
    return { singles: keep, clusters: keepCells, merged: acc.map((a) => mergedPick(a, lat0, lon0, mLat, mLon)) };
  }
}

/** 칸 하나 → 뭉치(farBuildings.ts finalizeClusterCells 와 같은 모양 규칙) */
function mergedPick([ce, cs, size, area, sumH, top, sumMin, sE, sS, sEE, sSS, sES]: number[], lat0: number, lon0: number, mLat: number, mLon: number): Pick {
  const de = sE / area, ds = sS / area, h = sumH / area;
  const heightM = Math.min(0.85 * h + 0.15 * top, h * 1.45, top), halfWidthM = Math.min(size * 0.48, Math.sqrt(area) * 0.56);
  const cxx = Math.max(0, sEE / area - de * de), cyy = Math.max(0, sSS / area - ds * ds), cxy = sES / area - de * ds;
  const tr = cxx + cyy, diff = cxx - cyy, disc = Math.sqrt(diff * diff + 4 * cxy * cxy), l1 = 0.5 * (tr + disc), l2 = Math.max(0, 0.5 * (tr - disc));
  let axisE = 1, axisS = 0, majorHalfM = halfWidthM;
  if (l1 / Math.max(l2, 1e-4) > 1.4) {
    const t = 0.5 * Math.atan2(2 * cxy, diff);
    axisE = Math.cos(t); axisS = Math.sin(t); majorHalfM = Math.max(halfWidthM, Math.min(size * 0.72, Math.sqrt(l1) * 1.65));
  }
  const e = ce + de, s = cs + ds;
  return {
    item: {
      lat: lat0 - s / mLat, lon: lon0 + e / mLon, heightM, minHeightM: sumMin / area, ring: [], areaM2: area, halfWidthM, majorHalfM, axisE, axisS,
      isCluster: true, clusterCover: Math.max(0.12, Math.min(1, area / (size * size))),
    } as FarBuildingCandidate,
    distM: Math.sqrt(e * e + s * s), azDeg: 0, visibleDeg: 0,
  };
}
