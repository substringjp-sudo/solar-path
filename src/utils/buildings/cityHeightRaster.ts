/**
 * cityHeightRaster.ts — 위성 브릿지용 "도시 높이 격자"(2026-12-13).
 *
 * OpenFreeMap(MVT) z14 타일 6×6 장(약 11.5 km 정사각)의 건물 발자국 · 높이와 도로를 1536² RGBA8 로 그린다.
 *  - R = 건물 높이 / 2 m(0..510 m),  G = 도로 마스크(255),  B = 0,  A = 255.
 * 화소 좌표가 웹 메르카토르 타일 좌표(z14 타일 256 px)와 그대로라서, 같은 메르카토르 평면에 놓인 위성 영상 · 지형 블록과 어긋남 없이 겹친다.
 * 셰이더(satelliteCityGlsl.ts)가 이 격자를 시선 · 해 방향으로 걸어 지붕 · 벽 · 그림자 · 창문 불빛을 만든다(건물 정점 메시 없음).
 */
import {
  ROAD_WIDTH_M, decodeMvtTile, extractOuterRings, fetchMvtTileRaw, lonLatToTileXY, ringSignedArea,
  MAX_RENDER_HEIGHT_M, type MvtFeature, type MvtLayer, type TileCoord,
} from './mvtTiles';
import { inferLowRiseHeightM, isUntaggedLowHeight } from './buildingHeightInfer';
import { nativeCityRasterAsync } from '../../../modules/native-bake';

export const CITY_Z = 14;
export const CITY_TILES = 4;
export const CITY_TILE_PX = 256;
export const CITY_PX = CITY_TILES * CITY_TILE_PX;
const LAYERS = new Set(['building', 'transportation']);

export interface CityRaster {
  /** 창의 북서 모서리 z14 타일 좌표 */
  winX: number;
  winY: number;
  rgba: Uint8Array;
}

/** 위경도를 가운데(2번째 타일)에 두는 창의 원점. */
export function cityWindowOrigin(lat: number, lon: number): { winX: number; winY: number } {
  const t = lonLatToTileXY(lat, lon, CITY_Z);
  return { winX: t.x - CITY_TILES / 2, winY: t.y - CITY_TILES / 2 };
}

/** 위경도의 z14 타일 실수 좌표(창 안 위치 판정용). */
export function cityTileFrac(lat: number, lon: number): { x: number; y: number } {
  const n = 1 << CITY_Z;
  const latRad = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180;
  return {
    x: ((lon + 180) / 360) * n,
    y: ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n,
  };
}

/**
 * 그릴 모양을 평평한 수 배열로 모은다(C++ 와 JS 가 같은 입력을 받도록).
 *  - polys: [고리 수, 값(높이/2 m), (점 수, x0, y0, x1, y1, …) × 고리 수] 의 반복. 좌표는 격자 화소.
 *  - roads: [점 수, 반폭(화소), x0, y0, …] 의 반복.
 */
export interface CityShapes { polys: number[]; roads: number[]; }

/** 짝홀(even-odd) 규칙 스캔라인 채우기 + 선분 반폭 원통으로 도로 그리기. C++ `city_raster_bake.h` 와 같은 식이라 결과가 바이트 단위로 같아야 한다. */
export function fillCityShapes(px: number, polys: Float32Array, roads: Float32Array, out: Uint8Array): void {
  let i = 0;
  while (i < polys.length) {
    const nRings = polys[i++], val = polys[i++];
    const ringStart: number[] = [], ringLen: number[] = [];
    let ymin = Infinity, ymax = -Infinity, xmin = Infinity, xmax = -Infinity;
    for (let r = 0; r < nRings; r++) {
      const n = polys[i++];
      ringStart.push(i); ringLen.push(n);
      for (let k = 0; k < n; k++) {
        const x = polys[i + k * 2], y = polys[i + k * 2 + 1];
        if (y < ymin) ymin = y; if (y > ymax) ymax = y; if (x < xmin) xmin = x; if (x > xmax) xmax = x;
      }
      i += n * 2;
    }
    if (ymax < 0 || ymin > px || xmax < 0 || xmin > px) continue;
    const y0 = Math.max(0, Math.ceil(ymin - 0.5)), y1 = Math.min(px - 1, Math.floor(ymax - 0.5));
    if (y1 < y0) continue;
    const rows: number[][] = new Array(y1 - y0 + 1);
    for (let r = 0; r < nRings; r++) {
      const st = ringStart[r], n = ringLen[r];
      for (let k = 0; k < n; k++) {
        const ax = polys[st + k * 2], ay = polys[st + k * 2 + 1];
        const k2 = (k + 1) % n;
        const bx = polys[st + k2 * 2], by = polys[st + k2 * 2 + 1];
        if (ay === by) continue;
        const lox = ay < by ? ax : bx, loy = ay < by ? ay : by, hix = ay < by ? bx : ax, hiy = ay < by ? by : ay;
        const ys = Math.max(y0, Math.ceil(loy - 0.5)), ye = Math.min(y1, Math.ceil(hiy - 0.5) - 1);
        const sl = (hix - lox) / (hiy - loy);
        for (let y = ys; y <= ye; y++) (rows[y - y0] ??= []).push(lox + (y + 0.5 - loy) * sl);
      }
    }
    for (let y = y0; y <= y1; y++) {
      const xs = rows[y - y0];
      if (!xs) continue;
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xa = Math.max(0, Math.ceil(xs[k] - 0.5)), xb = Math.min(px - 1, Math.floor(xs[k + 1] - 0.5));
        for (let x = xa; x <= xb; x++) {
          const o = (y * px + x) * 4;
          if (out[o] < val) out[o] = val;
        }
      }
    }
  }
  let j = 0;
  while (j < roads.length) {
    const n = roads[j++], half = roads[j++];
    for (let k = 1; k < n; k++) {
      const ax = roads[j + (k - 1) * 2], ay = roads[j + (k - 1) * 2 + 1], bx = roads[j + k * 2], by = roads[j + k * 2 + 1];
      const xa = Math.max(0, Math.floor(Math.min(ax, bx) - half)), xb = Math.min(px - 1, Math.ceil(Math.max(ax, bx) + half));
      const ya = Math.max(0, Math.floor(Math.min(ay, by) - half)), yb = Math.min(px - 1, Math.ceil(Math.max(ay, by) + half));
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-6;
      for (let y = ya; y <= yb; y++) {
        for (let x = xa; x <= xb; x++) {
          const t = Math.max(0, Math.min(1, ((x + 0.5 - ax) * dx + (y + 0.5 - ay) * dy) / l2));
          const ex = ax + dx * t - (x + 0.5), ey = ay + dy * t - (y + 0.5);
          if (ex * ex + ey * ey <= half * half) out[(y * px + x) * 4 + 1] = 255;
        }
      }
    }
    j += n * 2;
  }
}

/** 타일 하나의 건물 · 도로를 모양 배열에 모은다(그리기는 `fillCityShapes`). */
export function collectCityTile(tc: TileCoord, layers: Record<string, MvtLayer>, winX: number, winY: number, mPerPx: number, out: CityShapes): void {
  const ox = (tc.x - winX) * CITY_TILE_PX, oy = (tc.y - winY) * CITY_TILE_PX;
  const bl = layers.building;
  if (bl) {
    const k = CITY_TILE_PX / bl.extent;
    for (const f of bl.features as MvtFeature[]) {
      if (f.type !== 3) continue;
      if (f.props.hide_3d === true || f.props.hide_3d === 1 || f.props.hide_3d === 'true') continue;
      const rawH = typeof f.props.render_height === 'number' ? f.props.render_height : undefined;
      const cls = typeof f.props.building === 'string' ? f.props.building : typeof f.props.class === 'string' ? f.props.class : undefined;
      const minH = typeof f.props.render_min_height === 'number' ? f.props.render_min_height : 0;
      if (minH > 12) continue; // 공중에 뜬 부분(다리 · 캐노피)은 높이 격자에 못 담음
      let h: number;
      if (isUntaggedLowHeight(rawH, cls)) {
        const outer = extractOuterRings(f.rings)[0];
        const areaM2 = outer ? Math.abs(ringSignedArea(outer)) * k * k * mPerPx * mPerPx : 60;
        h = inferLowRiseHeightM({ areaM2, neighborDensity: 0.5, bClass: cls, seed: (((f.rings[0]?.[0]?.x ?? 0) * 0.013 + (f.rings[0]?.[0]?.y ?? 0) * 0.037) % 1 + 1) % 1 });
      } else {
        h = Math.max(3.5, Math.min(MAX_RENDER_HEIGHT_M, rawH ?? 9));
      }
      const rings = f.rings.filter((r) => r.length >= 3);
      if (!rings.length) continue;
      out.polys.push(rings.length, Math.max(2, Math.min(255, Math.round(h / 2))));
      for (const r of rings) { out.polys.push(r.length); for (const p of r) out.polys.push(ox + p.x * k, oy + p.y * k); }
    }
  }
  const tl = layers.transportation;
  if (tl) {
    const k = CITY_TILE_PX / tl.extent;
    for (const f of tl.features as MvtFeature[]) {
      if (f.type !== 2) continue;
      const w = ROAD_WIDTH_M[String(f.props.class ?? '').toLowerCase()];
      if (!w || String(f.props.brunnel ?? '') === 'tunnel') continue;
      const half = Math.max(0.7, w / mPerPx / 2);
      for (const line of f.rings) {
        if (line.length < 2) continue;
        out.roads.push(line.length, half);
        for (const p of line) out.roads.push(ox + p.x * k, oy + p.y * k);
      }
    }
  }
}

/** 창 안 타일을 받아 격자를 만든다. 일부 타일이 실패해도 나머지로 만들고, 전부 실패하면 null. 채우기는 C++(있으면, JS 스레드 밖) → 없으면 JS. */
export async function buildCityRaster(winX: number, winY: number, latForScale: number, signal?: AbortSignal): Promise<CityRaster | null> {
  const mPerPx = 9.5546 * Math.cos((latForScale * Math.PI) / 180);
  let ok = 0;
  const yieldUi = () => new Promise<void>((r) => setTimeout(r, 0));
  // 타일을 받는 것은 동시에, 디코드(JS 스레드)는 한 장씩 하고 사이마다 양보한다(터치 · 블록 승격이 끊기지 않게).
  const fetched = [] as Array<Promise<{ tc: TileCoord; raw: Uint8Array } | null>>;
  for (let dy = 0; dy < CITY_TILES; dy++) {
    for (let dx = 0; dx < CITY_TILES; dx++) {
      const tc: TileCoord = { z: CITY_Z, x: winX + dx, y: winY + dy };
      fetched.push(fetchMvtTileRaw(tc, { signal }).then((raw) => ({ tc, raw })).catch(() => null));
    }
  }
  const shapes: CityShapes = { polys: [], roads: [] };
  for (const f of fetched) {
    const r = await f;
    if (!r || signal?.aborted) continue;
    await yieldUi();
    try { collectCityTile(r.tc, decodeMvtTile(r.raw, LAYERS), winX, winY, mPerPx, shapes); ok++; } catch { /* 타일 하나 실패는 건너뜀 */ }
  }
  if (ok === 0) return null;
  const polys = new Float32Array(shapes.polys), roads = new Float32Array(shapes.roads);
  let rgba = await nativeCityRasterAsync(CITY_PX, polys, roads);
  if (!rgba) {
    await yieldUi();
    rgba = new Uint8Array(CITY_PX * CITY_PX * 4);
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    fillCityShapes(CITY_PX, polys, roads, rgba);
  }
  return { winX, winY, rgba };
}
