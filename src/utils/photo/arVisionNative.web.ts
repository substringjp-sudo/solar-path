/**
 * arVisionNative.web.ts — 웹용 이미지/DEM 타일 RGBA 디코더.
 *
 * 네이티브(`arVisionNative.ts`)는 `@shopify/react-native-skia` 로 DEM PNG 를 디코드합니다.
 * 웹에서는 Skia 대신 브라우저 `fetch(..., { mode: 'cors' })` + `createImageBitmap` + 2D Canvas 로
 * 원거리 지평선(farHorizonField, 52~400km) 타일을 정확히 디코드합니다.
 */
import {
  horizonProfileAsync,
  hfovFromFocal35,
  type GroundElevation,
  type HorizonProfile,
  type RgbFrame,
} from './arVision';
import { loadCpuDemBlock, combineSamplers, type TileDecoder } from '../terrain/demCpu';
import { decodeWebImageRgba } from '../terrain/webDemLoader';

export const VISION_FRAME_WIDTH = 240;
const EYE_HEIGHT_M = 1.6;
const FINE_RADIUS_M = 3000;
const COARSE_RADIUS_M = 60000;

export async function decodeRgba(
  uri: string,
): Promise<{ width: number; height: number; data: Uint8Array } | null> {
  return decodeWebImageRgba(uri);
}

export const skiaTileDecoder: TileDecoder = async (url) => {
  const r = await decodeRgba(url);
  return r && r.width === 256 && r.height === 256 ? r.data : null;
};

export interface TerrainSamplerData {
  horizon: HorizonProfile;
  elev: GroundElevation;
  eyeElevM: number;
}

const terrainCache = new Map<string, Promise<TerrainSamplerData | null>>();

export function loadTerrainSampler(lat: number, lon: number): Promise<TerrainSamplerData | null> {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const hit = terrainCache.get(key);
  if (hit) return hit;
  const job = (async (): Promise<TerrainSamplerData | null> => {
    const [fine, coarse] = await Promise.all([
      loadCpuDemBlock(lat, lon, FINE_RADIUS_M, skiaTileDecoder),
      loadCpuDemBlock(lat, lon, COARSE_RADIUS_M, skiaTileDecoder),
    ]);
    if (!fine && !coarse) return null;
    const elev = combineSamplers(fine?.elevAtGround ?? null, coarse?.elevAtGround ?? null);
    const ground = elev(0, 0);
    const eyeElevM = Math.max(0, ground ?? 0) + EYE_HEIGHT_M;
    const horizon: HorizonProfile = await horizonProfileAsync(elev, eyeElevM);
    return { horizon, elev, eyeElevM };
  })().catch(() => null);
  terrainCache.set(key, job);
  job.then((v) => {
    if (!v) terrainCache.delete(key);
  });
  return job;
}

export function loadHorizon(lat: number, lon: number): Promise<HorizonProfile | null> {
  return loadTerrainSampler(lat, lon).then((d) => d?.horizon ?? null);
}

export async function frameFromPhoto(uri: string): Promise<RgbFrame | null> {
  const d = await decodeRgba(uri);
  if (!d) return null;
  return { width: d.width, height: d.height, data: d.data, channels: 4 };
}

export function hfovFromExif(
  exif: Record<string, unknown> | undefined | null,
  width: number,
  height: number,
): number | null {
  if (!exif) return null;
  const raw = exif.FocalLengthIn35mmFilm ?? exif.FocalLenIn35mmFilm ?? exif['{Exif}FocalLenIn35mmFilm'];
  const f35 = typeof raw === 'number' ? raw : typeof raw === 'string' ? parseFloat(raw) : NaN;
  if (!Number.isFinite(f35) || f35 < 8 || f35 > 400) return null;
  return hfovFromFocal35(f35, width, height);
}
