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
  MAX_RENDER_HEIGHT_M, type MvtFeature, type MvtLayer, type MvtRingPoint, type TileCoord,
} from './mvtTiles';
import { inferLowRiseHeightM, isUntaggedLowHeight } from './buildingHeightInfer';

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

/** 짝홀(even-odd) 규칙 스캔라인 채우기. 변마다 걸치는 줄에만 교점을 넣어(줄 × 변 전수 검사 없음) 큰 다각형도 빠르다. max 합성. */
function fillPolygon(rings: MvtRingPoint[][], out: Uint8Array, val: number): void {
  let ymin = Infinity, ymax = -Infinity, xmin = Infinity, xmax = -Infinity;
  for (const r of rings) for (const p of r) { if (p.y < ymin) ymin = p.y; if (p.y > ymax) ymax = p.y; if (p.x < xmin) xmin = p.x; if (p.x > xmax) xmax = p.x; }
  if (ymax < 0 || ymin > CITY_PX || xmax < 0 || xmin > CITY_PX) return;
  const y0 = Math.max(0, Math.ceil(ymin - 0.5)), y1 = Math.min(CITY_PX - 1, Math.floor(ymax - 0.5));
  if (y1 < y0) return;
  const rows: number[][] = new Array(y1 - y0 + 1);
  for (const r of rings) {
    for (let i = 0, n = r.length; i < n; i++) {
      const a = r[i], b = r[(i + 1) % n];
      if (a.y === b.y) continue;
      const lo = a.y < b.y ? a : b, hi = a.y < b.y ? b : a;
      const ys = Math.max(y0, Math.ceil(lo.y - 0.5)), ye = Math.min(y1, Math.ceil(hi.y - 0.5) - 1);
      const k = (hi.x - lo.x) / (hi.y - lo.y);
      for (let y = ys; y <= ye; y++) (rows[y - y0] ??= []).push(lo.x + (y + 0.5 - lo.y) * k);
    }
  }
  for (let y = y0; y <= y1; y++) {
    const xs = rows[y - y0];
    if (!xs) continue;
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(0, Math.ceil(xs[k] - 0.5)), xb = Math.min(CITY_PX - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = xa; x <= xb; x++) {
        const o = (y * CITY_PX + x) * 4;
        if (out[o] < val) out[o] = val;
      }
    }
  }
}

function drawRoad(line: MvtRingPoint[], halfPx: number, out: Uint8Array): void {
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const xa = Math.max(0, Math.floor(Math.min(a.x, b.x) - halfPx)), xb = Math.min(CITY_PX - 1, Math.ceil(Math.max(a.x, b.x) + halfPx));
    const ya = Math.max(0, Math.floor(Math.min(a.y, b.y) - halfPx)), yb = Math.min(CITY_PX - 1, Math.ceil(Math.max(a.y, b.y) + halfPx));
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1e-6;
    for (let y = ya; y <= yb; y++) {
      for (let x = xa; x <= xb; x++) {
        const t = Math.max(0, Math.min(1, ((x + 0.5 - a.x) * dx + (y + 0.5 - a.y) * dy) / l2));
        const ex = a.x + dx * t - (x + 0.5), ey = a.y + dy * t - (y + 0.5);
        if (ex * ex + ey * ey <= halfPx * halfPx) out[(y * CITY_PX + x) * 4 + 1] = 255;
      }
    }
  }
}

/** 타일 하나의 건물 · 도로를 격자에 그린다. */
export function rasterizeCityTile(tc: TileCoord, layers: Record<string, MvtLayer>, winX: number, winY: number, mPerPx: number, out: Uint8Array): void {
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
      const rings = f.rings.map((r) => r.map((p) => ({ x: ox + p.x * k, y: oy + p.y * k })));
      let h: number;
      if (isUntaggedLowHeight(rawH, cls)) {
        const outer = extractOuterRings(f.rings)[0];
        const areaM2 = outer ? Math.abs(ringSignedArea(outer)) * k * k * mPerPx * mPerPx : 60;
        h = inferLowRiseHeightM({ areaM2, neighborDensity: 0.5, bClass: cls, seed: (((f.rings[0]?.[0]?.x ?? 0) * 0.013 + (f.rings[0]?.[0]?.y ?? 0) * 0.037) % 1 + 1) % 1 });
      } else {
        h = Math.max(3.5, Math.min(MAX_RENDER_HEIGHT_M, rawH ?? 9));
      }
      fillPolygon(rings, out, Math.max(2, Math.min(255, Math.round(h / 2))));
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
      for (const line of f.rings) drawRoad(line.map((p) => ({ x: ox + p.x * k, y: oy + p.y * k })), half, out);
    }
  }
}

/** 창 안 타일 16장을 받아 격자를 만든다. 일부 타일이 실패해도 나머지로 만들고, 전부 실패하면 null. */
export async function buildCityRaster(winX: number, winY: number, latForScale: number, signal?: AbortSignal): Promise<CityRaster | null> {
  const rgba = new Uint8Array(CITY_PX * CITY_PX * 4);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  const mPerPx = 9.5546 * Math.cos((latForScale * Math.PI) / 180);
  let ok = 0;
  const yieldUi = () => new Promise<void>((r) => setTimeout(r, 0));
  // 타일을 받는 것은 동시에, 디코드 · 그리기(JS 스레드)는 한 장씩 하고 사이마다 양보한다(터치 · 블록 승격이 끊기지 않게).
  const fetched = [] as Array<Promise<{ tc: TileCoord; raw: Uint8Array } | null>>;
  for (let dy = 0; dy < CITY_TILES; dy++) {
    for (let dx = 0; dx < CITY_TILES; dx++) {
      const tc: TileCoord = { z: CITY_Z, x: winX + dx, y: winY + dy };
      fetched.push(fetchMvtTileRaw(tc, { signal }).then((raw) => ({ tc, raw })).catch(() => null));
    }
  }
  for (const f of fetched) {
    const r = await f;
    if (!r || signal?.aborted) continue;
    await yieldUi();
    try { rasterizeCityTile(r.tc, decodeMvtTile(r.raw, LAYERS), winX, winY, mPerPx, rgba); ok++; } catch { /* 타일 하나 실패는 건너뜀 */ }
  }
  return ok > 0 ? { winX, winY, rgba } : null;
}
