/**
 * farHorizonScanner.ts — 적응형 초원거리 지평선 스캐너 (Stage 1: 최대 ~400 km, Front-to-Back 프루닝).
 *
 * 3D DEM 격자(일반 모드 55 km, 도트 모드 3 km) 너머의 먼 산악 실루엣(예: 가마쿠라→후지산 75 km,
 * 에베레스트 정상→350~400 km 원거리 연봉)을 AWS Terrarium 저줌 타일(z=9/8/7)로 스캔합니다.
 *
 * 핵심 설계:
 * 1. **Front-to-Back Horizon Pruning (앞→뒤 지평선 가지치기)**:
 *    - 관측자 최대 눈높이(`hCamMax = groundElevM + maxCameraLiftM`, 기본 +300 m) 기준으로
 *      가까운 구간(0.5~55 km)의 최대 가림각 θ_occ(az)를 먼저 계산합니다.
 *    - 거리 d 너머 지구상에 존재할 수 있는 이론상 최고봉(에베레스트 8,900 m)의 최대 고도각
 *      θ_upper(d) = atan2(8900 − hCamMax − d²/(2R_eff), d) 와 비교해,
 *      θ_occ(az) ≥ θ_upper(d) 인 방위는 +300 m 까지 올라가도 절대 보일 수 없으므로 즉시 가지치기합니다.
 *    - 히말라야 깊은 계곡처럼 사방이 가까운 능선에 막힌 곳에서는 원거리 타일(z=8, z=7)을 0장만 요청합니다.
 * 2. **방위 섹터 선택적 타일 페치**:
 *    - 가지치기에서 살아남은 방위선(active rays)이 실제로 지나가는 타일 좌표만 중복 없이 모아 병렬 로드합니다.
 * 3. **동적 눈높이(0~300 m) GPU 투영**:
 *    - 각 방위 × 3개 거리대(근·중·원)마다 실제 봉우리의 `(peakElevM, peakDistM, gradE, gradS)` 를 저장하므로,
 *      사용자가 고도 슬라이더(1.6 m ↔ 300 m)를 움직여도 재스캔 없이 GPU 버텍스 셰이더가 실시간으로 각도를 재계산합니다.
 * 4. **Stage 2 망원 줌 국소 보강 확장성**:
 *    - `scanFarHorizonSector` 를 통해 특정 방위 구간 `[azMinDeg, azMaxDeg]` 만 고해상도 줌(z=10/11)으로
 *      보강해 기존 `FarHorizonProfile` 에 덮어쓸 수 있는 구조를 제공합니다.
 */
import { EARTH_RADIUS_M, EARTH_RADIUS_EFFECTIVE_M } from '../earth';
import { lonLatToTileFloat } from './demGeometry';
import type { TileDecoder } from './demCpu';
import { nativeRaymarchFarHorizonRing } from '../../../modules/native-bake';

export const FAR_HORIZON_AZ_BINS = 720; // 0.5° 방위 해상도
export const FAR_HORIZON_BANDS = 3;
export const EVEREST_UPPER_ELEV_M = 8900; // 에베레스트 8,849 m + DEM 여유
export const DEFAULT_MAX_CAMERA_LIFT_M = 300;
export const MAX_FAR_HORIZON_KM = 400;

const TILE_PX = 256;
const DEG2RAD = Math.PI / 180;
const MIN_LAND_ELEV_M = 1.5; // 해수면(0 m) 및 저줌 보간 노이즈 배제
const TILE_MEM_CACHE_MAX = 96;

/** 메모리 내 디코딩된 Terrarium 타일 LRU 캐시 (`z_x_y` → 256×256×4 RGBA). */
const decodedTileCache = new Map<string, Uint8Array>();

function cacheGetTile(key: string): Uint8Array | undefined {
  const hit = decodedTileCache.get(key);
  if (hit) {
    decodedTileCache.delete(key);
    decodedTileCache.set(key, hit);
  }
  return hit;
}

function cachePutTile(key: string, rgba: Uint8Array): void {
  decodedTileCache.set(key, rgba);
  while (decodedTileCache.size > TILE_MEM_CACHE_MAX) {
    const oldest = decodedTileCache.keys().next().value;
    if (oldest === undefined) break;
    decodedTileCache.delete(oldest);
  }
}

export function clearFarHorizonTileCache(): void {
  decodedTileCache.clear();
}

export interface FarHorizonBand {
  minDistKm: number;
  maxDistKm: number;
  /** 각 방위(0..azBins-1)의 지배 봉우리 해발 고도(m). 없음/가림 시 -9999. */
  elevM: Float32Array;
  /** 각 방위(0..azBins-1)의 지배 봉우리 수평 거리(m). */
  distM: Float32Array;
  /** 봉우리 지점의 동쪽(+E) 기울기 dz/dx (조명 법선용). */
  gradE: Float32Array;
  /** 봉우리 지점의 남쪽(+S) 기울기 dz/dy (조명 법선용). */
  gradS: Float32Array;
}

export interface FarHorizonScanStats {
  maxDistKm: number;
  ring0Tiles: number;
  ring1Tiles: number;
  ring2Tiles: number;
  survivingAfterRing0: number;
  survivingAfterRing1: number;
  elapsedMs: number;
}

export interface FarHorizonProfile {
  lat: number;
  lon: number;
  observerGroundElevM: number;
  azBins: number;
  startDistKm: number;
  maxDistKm: number;
  bands: FarHorizonBand[];
  stats: FarHorizonScanStats;
}

export interface FarTileSource {
  /** 풀어 둔 RGBA 를 바로 주는 길(앱에서는 loadFarDemTile). null 이면 아래 PNG 길로 */
  loadTile?: (z: number, x: number, y: number, signal?: AbortSignal) => Promise<Uint8Array | null>;
  /** 타일 URI 해결기 (앱에서는 getDemTileUri, 테스트에서는 원격/로컬 URL). */
  resolveTileUri: (z: number, x: number, y: number) => Promise<string>;
  /** PNG → 256×256 RGBA 디코더 (앱에서는 skiaTileDecoder). */
  decodeTile: TileDecoder;
}

export interface ScanFarHorizonOptions extends FarTileSource {
  lat: number;
  lon: number;
  /** 관측자 발밑 지반 고도(m). 미지정 시 z=9 중앙 타일에서 자동 추정. */
  observerGroundElevM?: number;
  /** 카메라 최대 상승 고도(m, 기본 300 m). 프루닝 보수 상한에 사용. */
  maxCameraLiftM?: number;
  /** 원거리 실루엣 시작 거리(km). 일반 모드(60 km DEM 활성) = 52, 도트 모드(3 km DEM) = 3. */
  startDistKm?: number;
  /** 최대 탐색 거리 상한(km, 기본 400). */
  maxDistCapKm?: number;
  /** 방위 빈 수(기본 720 = 0.5°). */
  azBins?: number;
  /** 동시 타일 로드 수 (기본 6). */
  concurrency?: number;
  /** 취소 신호. */
  signal?: AbortSignal;
}

/**
 * 지구 곡률 + 표준 대기 굴절(R_eff = 7/6 R) 하에서
 * 관측자 최대 고도(`observerGroundElevM + maxCameraLiftM`)로부터
 * `peakElevM`(기본 에베레스트 8,900 m)이 이론적으로 보일 수 있는 최대 거리(km).
 */
export function theoreticalMaxHorizonKm(
  observerGroundElevM: number,
  maxCameraLiftM: number = DEFAULT_MAX_CAMERA_LIFT_M,
  peakElevM: number = EVEREST_UPPER_ELEV_M,
  capKm: number = MAX_FAR_HORIZON_KM,
): number {
  const hCam = Math.max(0, observerGroundElevM + maxCameraLiftM);
  const hPeak = Math.max(0, peakElevM);
  const dCamM = Math.sqrt(2 * EARTH_RADIUS_EFFECTIVE_M * hCam);
  const dPeakM = Math.sqrt(2 * EARTH_RADIUS_EFFECTIVE_M * hPeak);
  return Math.min(capKm, Math.max(60, (dCamM + dPeakM) / 1000));
}

/**
 * 거리 `distM` 이후 지구상 최고봉(`EVEREST_UPPER_ELEV_M`)이 관측자 최대 눈높이 `hCamMaxM` 에서
 * 도달할 수 있는 이론적 상한 고도각(rad).
 * 이미 가까운 능선이 이 각도 이상으로 가리고 있으면 그 너머는 탐색할 필요가 없습니다.
 */
export function everestUpperBoundRad(distM: number, hCamMaxM: number): number {
  const dropM = (distM * distM) / (2 * EARTH_RADIUS_EFFECTIVE_M);
  return Math.atan2(EVEREST_UPPER_ELEV_M - hCamMaxM - dropM, Math.max(1, distM));
}

/** 구면 대원 이동: (lat1, lon1) 에서 방위 azRad(북=0, 시계방향), 거리 distM 이동한 (lat2, lon2). */
function destinationLatLon(
  lat1Rad: number,
  lon1Rad: number,
  sinLat1: number,
  cosLat1: number,
  azSin: number,
  azCos: number,
  distM: number,
): { latDeg: number; lonDeg: number } {
  const ang = distM / EARTH_RADIUS_M;
  const sinAng = Math.sin(ang);
  const cosAng = Math.cos(ang);
  const sinLat2 = sinLat1 * cosAng + cosLat1 * sinAng * azCos;
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));
  const lon2 = lon1Rad + Math.atan2(azSin * sinAng * cosLat1, cosAng - sinLat1 * sinLat2);
  let lonDeg = (lon2 / DEG2RAD);
  if (lonDeg > 180) lonDeg -= 360;
  else if (lonDeg < -180) lonDeg += 360;
  return { latDeg: lat2 / DEG2RAD, lonDeg };
}

/** 타일 맵에서 특정 (z, tx, ty) 픽셀의 Terrarium 고도(m)를 읽습니다. */
function samplePixelRaw(
  tiles: Map<string, Uint8Array>,
  z: number,
  gx: number,
  gy: number,
): number | null {
  const nTiles = 1 << z;
  const ty = Math.floor(gy / TILE_PX);
  if (ty < 0 || ty >= nTiles) return null;
  let tx = Math.floor(gx / TILE_PX);
  tx = ((tx % nTiles) + nTiles) % nTiles;
  const d = tiles.get(`${z}_${tx}_${ty}`);
  if (!d) return null;
  const lx = ((gx % TILE_PX) + TILE_PX) % TILE_PX;
  const ly = gy - ty * TILE_PX;
  const o = (ly * TILE_PX + lx) * 4;
  return d[o] * 256 + d[o + 1] + d[o + 2] / 256 - 32768;
}

/**
 * 저줌 Terrarium 타일의 단일 픽셀 R 채널 스파이크(256 m 튀는 결함)를 제거하는 중앙값 가드.
 * 중앙 픽셀이 4방향 이웃의 최댓값보다 180 m 이상 비정상적으로 높으면 이웃 최댓값으로 클램프합니다.
 */
function sampleDespikedElev(
  tiles: Map<string, Uint8Array>,
  z: number,
  lonDeg: number,
  latDeg: number,
): { elevM: number; gradE: number; gradS: number } | null {
  const tf = lonLatToTileFloat(lonDeg, latDeg, z);
  const pxF = tf.x * TILE_PX - 0.5;
  const pyF = tf.y * TILE_PX - 0.5;
  const x0 = Math.floor(pxF);
  const y0 = Math.floor(pyF);
  const ax = pxF - x0;
  const ay = pyF - y0;

  const p00 = samplePixelRaw(tiles, z, x0, y0);
  if (p00 === null) return null;
  const p10 = samplePixelRaw(tiles, z, x0 + 1, y0);
  const p01 = samplePixelRaw(tiles, z, x0, y0 + 1);
  const p11 = samplePixelRaw(tiles, z, x0 + 1, y0 + 1);
  if (p10 === null || p01 === null || p11 === null) return null;

  // 4개 코너 중 단일 스파이크 가드
  const max3 = (a: number, b: number, c: number) => Math.max(a, Math.max(b, c));
  const c00 = p00 - max3(p10, p01, p11) > 180 ? max3(p10, p01, p11) : p00;
  const c10 = p10 - max3(p00, p01, p11) > 180 ? max3(p00, p01, p11) : p10;
  const c01 = p01 - max3(p00, p10, p11) > 180 ? max3(p00, p10, p11) : p01;
  const c11 = p11 - max3(p00, p10, p01) > 180 ? max3(p00, p10, p01) : p11;

  const elevM =
    c00 * (1 - ax) * (1 - ay) +
    c10 * ax * (1 - ay) +
    c01 * (1 - ax) * ay +
    c11 * ax * ay;

  // 픽셀 간격(m) 기준 대략적 경사(조명용)
  const pxMeters = Math.max(10, (40075016.686 * Math.cos(latDeg * DEG2RAD)) / ((1 << z) * TILE_PX));
  const gradE = ((c10 - c00) * (1 - ay) + (c11 - c01) * ay) / pxMeters;
  const gradS = ((c01 - c00) * (1 - ax) + (c11 - c10) * ax) / pxMeters;
  return { elevM, gradE, gradS };
}

/** 타일 좌표 목록을 병렬 디코딩(메모리 LRU 캐시 포함). */
async function fetchTilesBatch(
  z: number,
  coords: Array<{ x: number; y: number }>,
  { loadTile, resolveTileUri, decodeTile }: FarTileSource,
  concurrency: number,
  signal?: AbortSignal,
): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  const toFetch: Array<{ x: number; y: number; key: string }> = [];
  for (const c of coords) {
    const key = `${z}_${c.x}_${c.y}`;
    const hit = cacheGetTile(key);
    if (hit) out.set(key, hit);
    else toFetch.push({ x: c.x, y: c.y, key });
  }
  if (toFetch.length === 0) return out;

  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, toFetch.length) }, async () => {
    while (cursor < toFetch.length) {
      if (signal?.aborted) return;
      const idx = cursor++;
      const item = toFetch[idx];
      try {
        let rgba = await loadTile?.(z, item.x, item.y, signal);
        if (signal?.aborted) return;
        rgba ??= await decodeTile(await resolveTileUri(z, item.x, item.y));
        if (rgba && rgba.length >= TILE_PX * TILE_PX * 4) {
          cachePutTile(item.key, rgba);
          out.set(item.key, rgba);
        }
      } catch {
        // 개별 타일 실패는 건너뜁니다.
      }
    }
  });
  await Promise.all(workers);
  return out;
}

/** 활성 방위선들이 [minDistM, maxDistM] 구간에서 지나가는 고유 타일 목록을 수집합니다. */
function collectTilesAlongRays(
  latDeg: number,
  lonDeg: number,
  z: number,
  activeIndices: number[],
  azSin: Float64Array,
  azCos: Float64Array,
  minDistM: number,
  maxDistM: number,
): Array<{ x: number; y: number }> {
  const lat1Rad = latDeg * DEG2RAD;
  const lon1Rad = lonDeg * DEG2RAD;
  const sinLat1 = Math.sin(lat1Rad);
  const cosLat1 = Math.cos(lat1Rad);
  const nTiles = 1 << z;
  const tileM = (40075016.686 * Math.cos(lat1Rad)) / nTiles;
  // 타일 폭의 45% 간격으로 샘플링하면 어떤 타일도 건너뛰지 않습니다.
  const stepM = Math.max(8000, tileM * 0.45);
  const seen = new Set<string>();
  const list: Array<{ x: number; y: number }> = [];

  const addLatLon = (la: number, lo: number) => {
    const tf = lonLatToTileFloat(lo, la, z);
    const tx = ((Math.floor(tf.x) % nTiles) + nTiles) % nTiles;
    const ty = Math.max(0, Math.min(nTiles - 1, Math.floor(tf.y)));
    const k = `${tx}_${ty}`;
    if (!seen.has(k)) {
      seen.add(k);
      list.push({ x: tx, y: ty });
    }
  };

  // 타일 수집 시 인접 4방위마다 한 번씩만 훑어도 원거리 타일 폭 대비 충분히 조밀
  const stride = activeIndices.length > 180 ? 2 : 1;
  for (let a = 0; a < activeIndices.length; a += stride) {
    const i = activeIndices[a];
    const sAz = azSin[i];
    const cAz = azCos[i];
    for (let d = minDistM; d <= maxDistM; d += stepM) {
      const p = destinationLatLon(lat1Rad, lon1Rad, sinLat1, cosLat1, sAz, cAz, d);
      addLatLon(p.latDeg, p.lonDeg);
    }
    const pEnd = destinationLatLon(lat1Rad, lon1Rad, sinLat1, cosLat1, sAz, cAz, maxDistM);
    addLatLon(pEnd.latDeg, pEnd.lonDeg);
  }
  return list;
}

function createEmptyBand(azBins: number, minDistKm: number, maxDistKm: number): FarHorizonBand {
  const elevM = new Float32Array(azBins);
  elevM.fill(-9999);
  return {
    minDistKm,
    maxDistKm,
    elevM,
    distM: new Float32Array(azBins),
    gradE: new Float32Array(azBins),
    gradS: new Float32Array(azBins),
  };
}

/** JS 메인 스레드 블로킹을 막기 위한 짧은 양보. */
const yieldFrame = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

/**
 * 한 링(특정 줌 레벨 + 거리 구간)을 로그 간격으로 레이마칭하여
 * (1) `occluderAngleRad` 갱신 및 (2) 해당 거리대의 `FarHorizonBand` 들에 최고 봉우리 기록.
 */
async function raymarchRing(params: {
  latDeg: number;
  lonDeg: number;
  z: number;
  tiles: Map<string, Uint8Array>;
  activeIndices: number[];
  azSin: Float64Array;
  azCos: Float64Array;
  minDistM: number;
  maxDistM: number;
  stepRatio: number; // 로그 간격 배율 (예: 1.012 → 1.2% 간격)
  hCamMaxM: number;
  hCamRefM: number;
  occluderAngleRad: Float32Array;
  bands: FarHorizonBand[];
  bandBestAngles: Float32Array[];
  recordBands: boolean;
  signal?: AbortSignal;
}): Promise<void> {
  const {
    latDeg, lonDeg, z, tiles, activeIndices, azSin, azCos,
    minDistM, maxDistM, stepRatio, hCamMaxM, hCamRefM,
    occluderAngleRad, bands, bandBestAngles, recordBands, signal,
  } = params;
  if (tiles.size === 0 || activeIndices.length === 0) return;

  // C++/WASM 가속 경로 (far_horizon_bake.h): 메인 스레드/JS 루프 없이 멀티코어·WASM 워커에서 일괄 레이마칭
  const azBins = occluderAngleRad.length;
  const bandCount = bands.length;
  const TILE_BYTES = TILE_PX * TILE_PX * 4;
  const tileEntries: Array<{ tx: number; ty: number; data: Uint8Array }> = [];
  for (const [key, data] of tiles) {
    if (data.byteLength < TILE_BYTES) continue;
    const parts = key.split('_');
    if (parts.length !== 3) continue;
    tileEntries.push({ tx: Number(parts[1]), ty: Number(parts[2]), data });
  }
  if (tileEntries.length > 0 && !signal?.aborted) {
    const nativeOut = await nativeRaymarchFarHorizonRing(() => {
      const headBytes = 24 + 64;
      const activeBytes = activeIndices.length * 4;
      const bandRangeBytes = bandCount * 8;
      const occBytes = azBins * 4;
      const bestBytes = bandCount * azBins * 4;
      const totalBytes = headBytes + activeBytes + bandRangeBytes + occBytes + bestBytes + tileEntries.length * (8 + TILE_BYTES);
      const buf = new ArrayBuffer(totalBytes);
      const dv = new DataView(buf);
      const u8 = new Uint8Array(buf);
      dv.setInt32(0, z, true);
      dv.setInt32(4, azBins, true);
      dv.setInt32(8, activeIndices.length, true);
      dv.setInt32(12, tileEntries.length, true);
      dv.setInt32(16, bandCount, true);
      dv.setInt32(20, recordBands ? 1 : 0, true);
      dv.setFloat64(24, latDeg, true);
      dv.setFloat64(32, lonDeg, true);
      dv.setFloat64(40, minDistM, true);
      dv.setFloat64(48, maxDistM, true);
      dv.setFloat64(56, stepRatio, true);
      dv.setFloat64(64, hCamMaxM, true);
      dv.setFloat64(72, hCamRefM, true);
      dv.setFloat64(80, EARTH_RADIUS_EFFECTIVE_M, true);
      let off = headBytes;
      const activeI32 = new Int32Array(buf, off, activeIndices.length);
      for (let i = 0; i < activeIndices.length; i++) activeI32[i] = activeIndices[i];
      off += activeBytes;
      const bandRangeF32 = new Float32Array(buf, off, bandCount * 2);
      for (let b = 0; b < bandCount; b++) {
        bandRangeF32[b * 2] = bands[b].minDistKm;
        bandRangeF32[b * 2 + 1] = bands[b].maxDistKm;
      }
      off += bandRangeBytes;
      new Float32Array(buf, off, azBins).set(occluderAngleRad);
      off += occBytes;
      for (let b = 0; b < bandCount; b++) {
        new Float32Array(buf, off, azBins).set(bandBestAngles[b]);
        off += azBins * 4;
      }
      for (let t = 0; t < tileEntries.length; t++) {
        const te = tileEntries[t];
        dv.setInt32(off, te.tx, true);
        dv.setInt32(off + 4, te.ty, true);
        off += 8;
        u8.set(te.data.subarray(0, TILE_BYTES), off);
        off += TILE_BYTES;
      }
      return u8;
    });
    if (signal?.aborted) return;
    const expectedBytes = (azBins + bandCount * azBins * 5) * 4;
    if (nativeOut && nativeOut.byteLength === expectedBytes) {
      const aligned = (nativeOut.byteOffset & 3) === 0 ? nativeOut : nativeOut.slice();
      const f32 = new Float32Array(aligned.buffer, aligned.byteOffset, expectedBytes / 4);
      let off = 0;
      occluderAngleRad.set(f32.subarray(off, off + azBins));
      off += azBins;
      for (let b = 0; b < bandCount; b++) {
        bandBestAngles[b].set(f32.subarray(off, off + azBins));
        off += azBins;
      }
      if (recordBands) {
        for (let b = 0; b < bandCount; b++) {
          const band = bands[b];
          const bElev = f32.subarray(off, off + azBins);
          const bDist = f32.subarray(off + azBins, off + 2 * azBins);
          const bGradE = f32.subarray(off + 2 * azBins, off + 3 * azBins);
          const bGradS = f32.subarray(off + 3 * azBins, off + 4 * azBins);
          for (let i = 0; i < azBins; i++) {
            if (bElev[i] > -9990) {
              band.elevM[i] = bElev[i];
              band.distM[i] = bDist[i];
              band.gradE[i] = bGradE[i];
              band.gradS[i] = bGradS[i];
            }
          }
          off += 4 * azBins;
        }
      }
      return;
    }
  }

  const lat1Rad = latDeg * DEG2RAD;
  const lon1Rad = lonDeg * DEG2RAD;
  const sinLat1 = Math.sin(lat1Rad);
  const cosLat1 = Math.cos(lat1Rad);

  // 로그 간격 거리 테이블 사전 계산
  const dists: number[] = [];
  for (let d = minDistM; d < maxDistM; d *= stepRatio) {
    dists.push(d);
  }
  dists.push(maxDistM);

  // 각 거리 스텝이 어느 밴드에 속하는지 사전 매핑
  const distBandIdx = new Int8Array(dists.length);
  distBandIdx.fill(-1);
  if (recordBands) {
    for (let s = 0; s < dists.length; s++) {
      const km = dists[s] / 1000;
      for (let b = 0; b < bands.length; b++) {
        if (km >= bands[b].minDistKm && km <= bands[b].maxDistKm + 0.01) {
          distBandIdx[s] = b;
          break;
        }
      }
    }
  }

  const invTwoR = 1 / (2 * EARTH_RADIUS_EFFECTIVE_M);
  const CHUNK_RAYS = 48;

  for (let start = 0; start < activeIndices.length; start += CHUNK_RAYS) {
    if (signal?.aborted) return;
    const end = Math.min(activeIndices.length, start + CHUNK_RAYS);
    for (let a = start; a < end; a++) {
      const i = activeIndices[a];
      const sAz = azSin[i];
      const cAz = azCos[i];
      let occ = occluderAngleRad[i];

      for (let s = 0; s < dists.length; s++) {
        const d = dists[s];
        const dropM = d * d * invTwoR;
        // 이 거리 이후 이론상 에베레스트 상한보다 이미 더 높은 능선에 가렸으면 이 방위는 조기 종료!
        const upperRad = Math.atan2(EVEREST_UPPER_ELEV_M - hCamMaxM - dropM, d);
        if (occ >= upperRad) break;

        const p = destinationLatLon(lat1Rad, lon1Rad, sinLat1, cosLat1, sAz, cAz, d);
        const samp = sampleDespikedElev(tiles, z, p.lonDeg, p.latDeg);
        if (!samp) continue;
        const h = samp.elevM;

        // +300 m 최대 눈높이 기준 가림각 갱신 (보수적 프루닝)
        const angMaxCam = Math.atan2(h - hCamMaxM - dropM, d);
        if (angMaxCam > occ) occ = angMaxCam;

        // 실제 밴드 실루엣 기록 (해수면 1.5 m 초과 육지만)
        if (recordBands && h > MIN_LAND_ELEV_M) {
          const bIdx = distBandIdx[s];
          if (bIdx >= 0) {
            const angRef = Math.atan2(h - hCamRefM - dropM, d);
            if (angRef > bandBestAngles[bIdx][i]) {
              bandBestAngles[bIdx][i] = angRef;
              const band = bands[bIdx];
              band.elevM[i] = h;
              band.distM[i] = d;
              band.gradE[i] = samp.gradE;
              band.gradS[i] = samp.gradS;
            }
          }
        }
      }
      occluderAngleRad[i] = occ;
    }
    if (end < activeIndices.length) await yieldFrame();
  }
}

/**
 * Stage 1 메인 엔트리:
 * 관측자 위치에서 Front-to-Back Horizon Pruning을 적용해 3개 거리대의 초원거리 산악 프로필을 생성합니다.
 */
export async function scanFarHorizon(opts: ScanFarHorizonOptions): Promise<FarHorizonProfile | null> {
  const t0 = Date.now();
  const {
    lat,
    lon,
    maxCameraLiftM = DEFAULT_MAX_CAMERA_LIFT_M,
    startDistKm = 52,
    maxDistCapKm = MAX_FAR_HORIZON_KM,
    azBins = FAR_HORIZON_AZ_BINS,
    concurrency = 6,
    signal,
  } = opts;

  if (signal?.aborted) return null;

  const azSin = new Float64Array(azBins);
  const azCos = new Float64Array(azBins);
  for (let i = 0; i < azBins; i++) {
    const rad = (i / azBins) * Math.PI * 2;
    azSin[i] = Math.sin(rad);
    azCos[i] = Math.cos(rad);
  }

  // ── Ring 0 (z=9, 0.5 km ~ 55 km): 발밑 고도 확인 + 앞산 가림각(occluderAngleRad) 시드 ──
  // 일반 모드에서는 60 km DEM 로드로 이미 로컬 캐시에 들어 있는 타일이므로 매우 빠르게 끝납니다.
  const allIndices = Array.from({ length: azBins }, (_, i) => i);
  const ring0Coords = collectTilesAlongRays(lat, lon, 9, allIndices, azSin, azCos, 1000, 55_000);
  const ring0Tiles = await fetchTilesBatch(9, ring0Coords, opts, concurrency, signal);
  if (signal?.aborted) return null;

  // 발밑 고도 확정
  let observerGroundElevM = opts.observerGroundElevM;
  if (observerGroundElevM === undefined || !Number.isFinite(observerGroundElevM)) {
    const centerSample = sampleDespikedElev(ring0Tiles, 9, lon, lat);
    observerGroundElevM = centerSample ? Math.max(0, centerSample.elevM) : 0;
  }

  const maxDistKm = theoreticalMaxHorizonKm(observerGroundElevM, maxCameraLiftM, EVEREST_UPPER_ELEV_M, maxDistCapKm);
  const hCamMaxM = observerGroundElevM + maxCameraLiftM;
  // 대표 밴드 봉우리 선정용 기준 눈높이 (지상 + 100 m 중간 기준 — 실제 투영은 GPU 가 uEyeHeightM 으로 동적 계산)
  const hCamRefM = observerGroundElevM + Math.min(100, maxCameraLiftM * 0.35);

  // 3개 거리대 분할:
  // - 도트 모드(startDistKm < 45): [startDistKm..55], [55..175], [175..maxDistKm]
  // - 일반 모드(startDistKm ≈ 52): [52..115], [115..215], [215..maxDistKm]
  const bandSplits: Array<[number, number]> = startDistKm < 45
    ? [
        [startDistKm, 55],
        [55, Math.min(175, maxDistKm)],
        [Math.min(175, maxDistKm), maxDistKm],
      ]
    : [
        [startDistKm, Math.min(115, maxDistKm)],
        [Math.min(115, maxDistKm), Math.min(215, maxDistKm)],
        [Math.min(215, maxDistKm), maxDistKm],
      ];

  const bands: FarHorizonBand[] = bandSplits.map(([a, b]) => createEmptyBand(azBins, a, b));
  const bandBestAngles: Float32Array[] = bands.map(() => {
    const arr = new Float32Array(azBins);
    arr.fill(-Infinity);
    return arr;
  });
  const occluderAngleRad = new Float32Array(azBins);
  occluderAngleRad.fill(-Math.PI / 2);

  // Ring 0 레이마칭: 0.5 km → 55 km
  // (도트 모드면 startDistKm~55 km 구간을 Band 0 에 기록, 일반 모드면 가림각 시드 전용)
  await raymarchRing({
    latDeg: lat,
    lonDeg: lon,
    z: 9,
    tiles: ring0Tiles,
    activeIndices: allIndices,
    azSin,
    azCos,
    minDistM: 500,
    maxDistM: 55_000,
    stepRatio: 1.018,
    hCamMaxM,
    hCamRefM,
    occluderAngleRad,
    bands,
    bandBestAngles,
    recordBands: startDistKm < 45,
    signal,
  });
  if (signal?.aborted) return null;

  // ── 프루닝 1: 52 km 너머 에베레스트 상한보다 낮은 방위만 생존 ──
  const ring1StartM = Math.max(52_000, startDistKm * 1000);
  const ring1EndM = Math.min(180_000, maxDistKm * 1000);
  const upperAtRing1 = everestUpperBoundRad(ring1StartM, hCamMaxM);
  const activeRing1: number[] = [];
  if (ring1EndM > ring1StartM) {
    for (let i = 0; i < azBins; i++) {
      if (occluderAngleRad[i] < upperAtRing1) activeRing1.push(i);
    }
  }

  let ring1TilesCount = 0;
  if (activeRing1.length > 0) {
    const ring1Coords = collectTilesAlongRays(lat, lon, 8, activeRing1, azSin, azCos, ring1StartM, ring1EndM);
    ring1TilesCount = ring1Coords.length;
    const ring1Tiles = await fetchTilesBatch(8, ring1Coords, opts, concurrency, signal);
    if (signal?.aborted) return null;

    await raymarchRing({
      latDeg: lat,
      lonDeg: lon,
      z: 8,
      tiles: ring1Tiles,
      activeIndices: activeRing1,
      azSin,
      azCos,
      minDistM: ring1StartM,
      maxDistM: ring1EndM,
      stepRatio: 1.008, // 75 km 부근 약 600 m 간격 (z=8 해상도와 일치)
      hCamMaxM,
      hCamRefM,
      occluderAngleRad,
      bands,
      bandBestAngles,
      recordBands: true,
      signal,
    });
    if (signal?.aborted) return null;
  }

  // ── 프루닝 2: 180 km 너머 에베레스트 상한보다 낮은 방위만 생존 ──
  const ring2StartM = 180_000;
  const ring2EndM = maxDistKm * 1000;
  const upperAtRing2 = everestUpperBoundRad(ring2StartM, hCamMaxM);
  const activeRing2: number[] = [];
  if (ring2EndM > ring2StartM && activeRing1.length > 0) {
    for (let a = 0; a < activeRing1.length; a++) {
      const i = activeRing1[a];
      if (occluderAngleRad[i] < upperAtRing2) activeRing2.push(i);
    }
  }

  let ring2TilesCount = 0;
  if (activeRing2.length > 0) {
    const ring2Coords = collectTilesAlongRays(lat, lon, 7, activeRing2, azSin, azCos, ring2StartM, ring2EndM);
    ring2TilesCount = ring2Coords.length;
    const ring2Tiles = await fetchTilesBatch(7, ring2Coords, opts, concurrency, signal);
    if (signal?.aborted) return null;

    await raymarchRing({
      latDeg: lat,
      lonDeg: lon,
      z: 7,
      tiles: ring2Tiles,
      activeIndices: activeRing2,
      azSin,
      azCos,
      minDistM: ring2StartM,
      maxDistM: ring2EndM,
      stepRatio: 1.008,
      hCamMaxM,
      hCamRefM,
      occluderAngleRad,
      bands,
      bandBestAngles,
      recordBands: true,
      signal,
    });
    if (signal?.aborted) return null;
  }

  return {
    lat,
    lon,
    observerGroundElevM,
    azBins,
    startDistKm,
    maxDistKm,
    bands,
    stats: {
      maxDistKm,
      ring0Tiles: ring0Coords.length,
      ring1Tiles: ring1TilesCount,
      ring2Tiles: ring2TilesCount,
      survivingAfterRing0: activeRing1.length,
      survivingAfterRing1: activeRing2.length,
      elapsedMs: Date.now() - t0,
    },
  };
}

/**
 * Stage 2 확장 훅: 망원 줌 시 특정 방위 섹터 `[azMinDeg, azMaxDeg]` 만 고해상도 줌(예: z=10)으로
 * 국소 재스캔하여 기존 `FarHorizonProfile` 에 덮어씁니다.
 */
export async function scanFarHorizonSector(
  profile: FarHorizonProfile,
  sector: FarTileSource & {
    azMinDeg: number;
    azMaxDeg: number;
    minDistKm: number;
    maxDistKm: number;
    targetZoom: number;
    concurrency?: number;
    signal?: AbortSignal;
  },
): Promise<boolean> {
  const { azBins, lat, lon, observerGroundElevM, bands } = profile;
  const norm = (d: number) => ((d % 360) + 360) % 360;
  const a0 = norm(sector.azMinDeg);
  const a1 = norm(sector.azMaxDeg);
  const wraps = a1 < a0;
  const indices: number[] = [];
  const azSin = new Float64Array(azBins);
  const azCos = new Float64Array(azBins);
  for (let i = 0; i < azBins; i++) {
    const deg = (i / azBins) * 360;
    const rad = deg * DEG2RAD;
    azSin[i] = Math.sin(rad);
    azCos[i] = Math.cos(rad);
    const inside = wraps ? (deg >= a0 || deg <= a1) : (deg >= a0 && deg <= a1);
    if (inside) indices.push(i);
  }
  if (indices.length === 0) return false;

  const minM = Math.max(1000, sector.minDistKm * 1000);
  const maxM = Math.min(profile.maxDistKm * 1000, sector.maxDistKm * 1000);
  if (maxM <= minM) return false;

  const coords = collectTilesAlongRays(lat, lon, sector.targetZoom, indices, azSin, azCos, minM, maxM);
  const tiles = await fetchTilesBatch(
    sector.targetZoom,
    coords,
    sector,
    sector.concurrency ?? 6,
    sector.signal,
  );
  if (sector.signal?.aborted || tiles.size === 0) return false;

  const hCamMaxM = observerGroundElevM + DEFAULT_MAX_CAMERA_LIFT_M;
  const hCamRefM = observerGroundElevM + 100;
  const occ = new Float32Array(azBins);
  occ.fill(-Math.PI / 2);
  const bandBest = bands.map(() => {
    const arr = new Float32Array(azBins);
    arr.fill(-Infinity);
    return arr;
  });

  await raymarchRing({
    latDeg: lat,
    lonDeg: lon,
    z: sector.targetZoom,
    tiles,
    activeIndices: indices,
    azSin,
    azCos,
    minDistM: minM,
    maxDistM: maxM,
    stepRatio: 1.004,
    hCamMaxM,
    hCamRefM,
    occluderAngleRad: occ,
    bands,
    bandBestAngles: bandBest,
    recordBands: true,
    signal: sector.signal,
  });
  return !sector.signal?.aborted;
}
