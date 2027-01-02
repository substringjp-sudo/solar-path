/**
 * WebGpuDemLoader.web.ts — Three.js / WebGLRenderer 없이 동작하는 웹 전용 DEM 로더.
 *
 * 기존 ForeScape DEM 유틸(`demZoomForRadius`, `getDemTileUri`, `loadWebDemStitched`,
 * `computeConnectedSeaMask`)을 그대로 재사용해 근거리(약 3.5 km)와 원거리(약 45 km + 외해 바다 마스크)
 * Terrarium RGBA8 버퍼를 로드하고, CPU에서 관측자 발밑 고도도 정밀 샘플링합니다.
 */
import {
  computeConnectedSeaMask,
  DEM_BLOCK_TILES,
  DEM_TILE_SIZE_PX,
  demZoomForRadius,
  pickBlockOrigin,
  stitchDemBlock,
} from '../utils/terrain/demTiles';
import { demRingOn, loadDemRing } from '../utils/terrain/demRing';
import { lonLatToTileFloat, tileSpanMetres } from '../utils/terrain/demGeometry';
import { getDemTileUri } from '../utils/terrain/demTileCache';
import { loadFarDemBlock } from '../utils/terrain/farDemTiles';
import { loadWebDemStitched } from '../utils/terrain/webDemLoader';
import { isDemStandIn } from '../utils/geo/geoTileRouter';
import type { WebGpuDemPatchData } from './webgpuTypes';

async function loadSingleWebGpuDemPatch(
  lat: number,
  lon: number,
  radiusM: number,
  block: number,
  signal?: AbortSignal,
): Promise<WebGpuDemPatchData | null> {
  if (signal?.aborted) return null;
  const zoom = demZoomForRadius(radiusM, lat, { block });
  const tileSpanM = tileSpanMetres(zoom, lat);
  const t = lonLatToTileFloat(lon, lat, zoom);
  const { originX, originY } = pickBlockOrigin(t.x, t.y, block);

  let stitched = await loadFarDemBlock(zoom, originX, originY, block, computeConnectedSeaMask, signal);
  if (!stitched) {
    const coords: Array<{ dx: number; dy: number }> = [];
    for (let dy = 0; dy < block; dy++) {
      for (let dx = 0; dx < block; dx++) {
        coords.push({ dx, dy });
      }
    }

    const urls = await Promise.all(
      coords.map(async ({ dx, dy }) => {
        try {
          return await getDemTileUri(zoom, originX + dx, originY + dy);
        } catch {
          return null;
        }
      }),
    );
    if (signal?.aborted) return null;

    stitched = await loadWebDemStitched(urls, block, zoom, computeConnectedSeaMask, signal);
  }
  if (!stitched || stitched.got === 0 || signal?.aborted) return null;

  const size = DEM_TILE_SIZE_PX * block;
  return {
    rgba: stitched.rgba,
    size,
    zoom,
    originTileX: originX,
    originTileY: originY,
    blockTiles: block,
    tileSpanM,
    observerU: t.x - originX,
    observerV: t.y - originY,
    seaMask: stitched.seaMask,
  };
}

async function loadNear(lat: number, lon: number, signal?: AbortSignal): Promise<WebGpuDemPatchData | null> {
  if (demRingOn()) {
    const zoom = demZoomForRadius(3500, lat);
    const r = await loadDemRing(lat, lon, zoom, stitchDemBlock(signal));
    if (signal?.aborted) return null;
    const t = lonLatToTileFloat(lon, lat, zoom);
    if (r) return { rgba: r.rgba, size: DEM_TILE_SIZE_PX * r.block, zoom, originTileX: r.originX, originTileY: r.originY, blockTiles: r.block,
      tileSpanM: tileSpanMetres(zoom, lat), observerU: t.x - r.originX, observerV: t.y - r.originY, seaMask: null };
  }
  return loadSingleWebGpuDemPatch(lat, lon, 3500, DEM_BLOCK_TILES, signal);
}

/** 공개 자료로 대신 받은 타일이 섞였나(매립지 · 인공섬이 바다로 나옴) → 부르는 쪽이 다시 받음 */
export function demHasStandIn(p: WebGpuDemPatchData | null): boolean {
  if (!p) return false;
  for (let i = 0; i < p.blockTiles * p.blockTiles; i++) if (isDemStandIn(p.zoom, p.originTileX + (i % p.blockTiles), p.originTileY + Math.floor(i / p.blockTiles))) return true;
  return false;
}

/**
 * 근거리(3.5 km)와 원거리(45 km, 바다 마스크 포함) DEM 패치를 병렬로 로드합니다.
 */
export async function loadWebGpuDemBundle(
  lat: number,
  lon: number,
  signal?: AbortSignal,
): Promise<{ near: WebGpuDemPatchData | null; far: WebGpuDemPatchData | null }> {
  const [near, far] = await Promise.all([
    loadNear(lat, lon, signal),
    loadSingleWebGpuDemPatch(lat, lon, 45000, DEM_BLOCK_TILES, signal),
  ]);
  return { near, far };
}

function decodeTerrariumAt(rgba: Uint8Array, size: number, tx: number, ty: number): number {
  const cx = Math.max(0, Math.min(size - 1, tx));
  const cy = Math.max(0, Math.min(size - 1, ty));
  const idx = (cy * size + cx) * 4;
  if (rgba[idx + 3] < 128) return 0;
  return rgba[idx] * 256 + rgba[idx + 1] + rgba[idx + 2] / 256 - 32768;
}

/** 관측자가 선 땅의 높이. 다듬은 땅(알파 160)이면 바다보다 낮아도 그대로, 바다이거나 아직 모르면 0 m 아래로 내려가지 않음(물속에 서지 않게). */
export function observerGroundM(patch: WebGpuDemPatchData | null, eastM: number, southM: number): number | null {
  const h = sampleWebGpuDemElevM(patch, eastM, southM);
  if (!patch || h == null || !Number.isFinite(h)) return null;
  if (h >= 0) return h;
  const at = (obs: number, d: number) => Math.max(0, Math.min(patch.size - 1, Math.floor(((obs + d / patch.tileSpanM) / patch.blockTiles) * patch.size)));
  const a = patch.rgba[(at(patch.observerV, southM) * patch.size + at(patch.observerU, eastM)) * 4 + 3];
  return a > 128 && a < 200 ? h : 0;
}

/**
 * Terrarium RGBA8 버퍼에서 지상 좌표(eastM, southM)의 고도(m)를 수동 쌍선형 보간으로 읽습니다.
 */
export function sampleWebGpuDemElevM(
  patch: WebGpuDemPatchData | null,
  eastM: number,
  southM: number,
): number | null {
  if (!patch) return null;
  const u = (patch.observerU + eastM / patch.tileSpanM) / patch.blockTiles;
  const v = (patch.observerV + southM / patch.tileSpanM) / patch.blockTiles;
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;

  const tX = u * patch.size - 0.5;
  const tY = v * patch.size - 0.5;
  const ix = Math.floor(tX);
  const iy = Math.floor(tY);
  const fx = tX - ix;
  const fy = tY - iy;

  const h00 = decodeTerrariumAt(patch.rgba, patch.size, ix, iy);
  const h10 = decodeTerrariumAt(patch.rgba, patch.size, ix + 1, iy);
  const h01 = decodeTerrariumAt(patch.rgba, patch.size, ix, iy + 1);
  const h11 = decodeTerrariumAt(patch.rgba, patch.size, ix + 1, iy + 1);
  const h0 = h00 + (h10 - h00) * fx;
  const h1 = h01 + (h11 - h01) * fx;
  return h0 + (h1 - h0) * fy;
}
