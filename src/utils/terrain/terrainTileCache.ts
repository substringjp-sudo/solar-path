/**
 * **타일 단위 구운 지형 바이너리 캐시 (`TBK1`)** — docs/TERRAIN_ENGINE_PLAN.md 1단계.
 *
 * ## 왜 타일 단위인가
 * 기존 `dem_flat_v3` 캐시는 관측자 위치(`observerU`, `observerV`)를 키에 포함해,
 * 같은 동네에서 조금만 이동해도 캐시가 미스되고 전체 평탄화를 다시 돌렸습니다.
 *
 * `TBK1` 은 표준 Slippy 타일 `(z, tx, ty)` 단위로 평탄화된 256×256 고도를 저장합니다:
 * - 헤더 24바이트: `[magic='TBK1', z, tx, ty, minH(f32), stepM(f32)]`
 * - 본문 131,072바이트: `Uint16Array(256*256)` (`65535` = 결측/투명, `0..65534` = 양자화 고도)
 *   - 타일 내 기복이 ~256 m 이하인 평지·도시는 `stepM = 1/256 m ≈ 3.9 mm` (Terrarium 원본 정밀도 100% 유지)
 *   - 에베레스트·마리아나 해구 등 극단 기복에서도 클리핑 없이 자동 스케일
 * - gzip 압축 시 타일당 ~25–45 KB
 */
import { gunzipSync, gzipSync } from 'fflate';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';
import { nativeGunzipAsync, nativeGzipAsync } from '../../../modules/native-bake';

export const TBK1_TILE_PX = 256;
export const TBK1_MAGIC = 0x314b4254; // 'TBK1' little-endian (legacy)
export const TBK2_MAGIC = 0x324b4254; // 'TBK2' little-endian (row delta + hi/lo byte-plane split)
export const TBK1_HEADER_BYTES = 24;
export const TBK1_NODATA_U16 = 0xffff;
export const TBK1_MAX_QUANT = 0xfffe;
export const TBK1_RAW_BYTES = TBK1_HEADER_BYTES + TBK1_TILE_PX * TBK1_TILE_PX * 2;
const TBK1_MIN_STEP_M = 0.1;

const TBK1_MEM_MAX = 32;
const tbkMemCache = new Map<string, Uint8Array>();

export function makeTbk1CacheKey(z: number, tx: number, ty: number): string {
  return `tbk1_v1_${z}_${tx}_${ty}`;
}

function putMem(key: string, bytes: Uint8Array): void {
  tbkMemCache.delete(key);
  tbkMemCache.set(key, bytes);
  while (tbkMemCache.size > TBK1_MEM_MAX) {
    const oldest = tbkMemCache.keys().next().value;
    if (oldest !== undefined) tbkMemCache.delete(oldest);
    else break;
  }
}

/**
 * `patchSize × patchSize` Terrarium RGBA 버퍼에서 타일 `(dx, dy)` 의 256×256 영역을 추출해
 * `TBK1` 비압축 바이너리(131,096 B)로 인코딩합니다. 유효 화소가 하나도 없으면 `null`.
 */
export function encodeTbk1TileFromRgba(
  rgba: Uint8Array,
  patchSize: number,
  dx: number,
  dy: number,
  z: number,
  tx: number,
  ty: number,
): Uint8Array | null {
  const xOff = dx * TBK1_TILE_PX;
  const yOff = dy * TBK1_TILE_PX;
  if (xOff < 0 || yOff < 0 || xOff + TBK1_TILE_PX > patchSize || yOff + TBK1_TILE_PX > patchSize) {
    return null;
  }
  const elev = new Float32Array(TBK1_TILE_PX * TBK1_TILE_PX);
  let minH = Infinity;
  let maxH = -Infinity;
  let valid = 0;

  for (let row = 0; row < TBK1_TILE_PX; row++) {
    const srcRow = (yOff + row) * patchSize + xOff;
    const dstRow = row * TBK1_TILE_PX;
    for (let col = 0; col < TBK1_TILE_PX; col++) {
      const o = (srcRow + col) * 4;
      if (rgba[o + 3] < 128) {
        elev[dstRow + col] = NaN;
        continue;
      }
      const h = rgba[o] * 256 + rgba[o + 1] + rgba[o + 2] / 256 - 32768;
      elev[dstRow + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      valid++;
    }
  }
  if (valid === 0 || !Number.isFinite(minH) || !Number.isFinite(maxH)) return null;

  const span = maxH - minH;
  const stepM = Math.max(TBK1_MIN_STEP_M, span / TBK1_MAX_QUANT);
  const invStep = 1 / stepM;

  const out = new Uint8Array(TBK1_RAW_BYTES);
  const dv = new DataView(out.buffer, out.byteOffset, TBK1_RAW_BYTES);
  dv.setUint32(0, TBK2_MAGIC, true);
  dv.setInt32(4, z, true);
  dv.setInt32(8, tx, true);
  dv.setInt32(12, ty, true);
  dv.setFloat32(16, minH, true);
  dv.setFloat32(20, stepM, true);

  const pxCount = TBK1_TILE_PX * TBK1_TILE_PX;
  const hiBase = TBK1_HEADER_BYTES;
  const loBase = TBK1_HEADER_BYTES + pxCount;
  for (let row = 0; row < TBK1_TILE_PX; row++) {
    let prev = 0;
    const rowBase = row * TBK1_TILE_PX;
    for (let col = 0; col < TBK1_TILE_PX; col++) {
      const idx = rowBase + col;
      const h = elev[idx];
      const q = Number.isNaN(h)
        ? TBK1_NODATA_U16
        : Math.max(0, Math.min(TBK1_MAX_QUANT, Math.round((h - minH) * invStep)));
      const delta = (q - prev) & 0xffff;
      prev = q;
      out[hiBase + idx] = (delta >>> 8) & 0xff;
      out[loBase + idx] = delta & 0xff;
    }
  }
  return out;
}

/**
 * `TBK1` 비압축 바이너리를 Terrarium RGBA 로 복원해 `dstRgba` 의 `(dx, dy)` 타일 위치에 기록합니다.
 */
export function decodeTbk1TileIntoRgba(
  tbkBytes: Uint8Array,
  dstRgba: Uint8Array,
  patchSize: number,
  dx: number,
  dy: number,
): boolean {
  if (tbkBytes.byteLength !== TBK1_RAW_BYTES) return false;
  const xOff = dx * TBK1_TILE_PX;
  const yOff = dy * TBK1_TILE_PX;
  if (xOff < 0 || yOff < 0 || xOff + TBK1_TILE_PX > patchSize || yOff + TBK1_TILE_PX > patchSize) {
    return false;
  }
  const dv = new DataView(tbkBytes.buffer, tbkBytes.byteOffset, TBK1_HEADER_BYTES);
  const magic = dv.getUint32(0, true);
  if (magic !== TBK1_MAGIC && magic !== TBK2_MAGIC) return false;
  const minH = dv.getFloat32(16, true);
  const stepM = dv.getFloat32(20, true);
  if (!Number.isFinite(minH) || !Number.isFinite(stepM) || stepM <= 0) return false;

  const isDelta = magic === TBK2_MAGIC;
  const hiBase = TBK1_HEADER_BYTES;
  const loBase = TBK1_HEADER_BYTES + TBK1_TILE_PX * TBK1_TILE_PX;
  let bytePos = TBK1_HEADER_BYTES;
  for (let row = 0; row < TBK1_TILE_PX; row++) {
    const dstRow = (yOff + row) * patchSize + xOff;
    const rowBase = row * TBK1_TILE_PX;
    let prev = 0;
    for (let col = 0; col < TBK1_TILE_PX; col++) {
      let q: number;
      if (isDelta) {
        const idx = rowBase + col;
        const delta = (tbkBytes[hiBase + idx] << 8) | tbkBytes[loBase + idx];
        q = (prev + delta) & 0xffff;
        prev = q;
      } else {
        q = tbkBytes[bytePos] | (tbkBytes[bytePos + 1] << 8);
        bytePos += 2;
      }
      const o = (dstRow + col) * 4;
      if (q === TBK1_NODATA_U16) {
        dstRgba[o] = 0;
        dstRgba[o + 1] = 0;
        dstRgba[o + 2] = 0;
        dstRgba[o + 3] = 0;
      } else {
        const h = minH + q * stepM;
        const v = Math.max(0, Math.min(16777215, Math.round((h + 32768) * 256)));
        dstRgba[o] = (v >> 16) & 255;
        dstRgba[o + 1] = (v >> 8) & 255;
        dstRgba[o + 2] = v & 255;
        dstRgba[o + 3] = 255;
      }
    }
  }
  return true;
}

/**
 * 블록 내 각 타일 `(dx, dy)` 와 도시 덮개 영역 `[obsU ± halfTiles, obsV ± halfTiles]` 의 면적 겹침 비율(0~1)을 계산합니다.
 */
export function selectCoveredBlockTiles(args: {
  blockTiles: number;
  originTileX: number;
  originTileY: number;
  observerU: number;
  observerV: number;
  tileSpanM: number;
  coverHalfM: number;
  minOverlap: number;
}): Array<{ dx: number; dy: number; tx: number; ty: number; overlap: number }> {
  const { blockTiles, originTileX, originTileY, observerU, observerV, tileSpanM, coverHalfM, minOverlap } = args;
  if (tileSpanM <= 0 || coverHalfM <= 0) return [];
  const halfTiles = coverHalfM / tileSpanM;
  const u0 = observerU - halfTiles;
  const u1 = observerU + halfTiles;
  const v0 = observerV - halfTiles;
  const v1 = observerV + halfTiles;
  const out: Array<{ dx: number; dy: number; tx: number; ty: number; overlap: number }> = [];
  for (let dy = 0; dy < blockTiles; dy++) {
    const oy = Math.max(0, Math.min(dy + 1, v1) - Math.max(dy, v0));
    if (oy <= 0) continue;
    for (let dx = 0; dx < blockTiles; dx++) {
      const ox = Math.max(0, Math.min(dx + 1, u1) - Math.max(dx, u0));
      const overlap = ox * oy;
      if (overlap >= minOverlap) {
        out.push({ dx, dy, tx: originTileX + dx, ty: originTileY + dy, overlap });
      }
    }
  }
  return out;
}

/** 메모리 LRU 또는 디스크 gzip 캐시에서 `TBK1` 타일을 읽어 옵니다. 없으면 `null`. */
export async function readBakedTerrainTile(z: number, tx: number, ty: number): Promise<Uint8Array | null> {
  const key = makeTbk1CacheKey(z, tx, ty);
  const mem = tbkMemCache.get(key);
  if (mem) {
    putMem(key, mem);
    return mem;
  }
  const gz = await readAuxBinaryCache(key);
  if (!gz || gz.byteLength <= TBK1_HEADER_BYTES) return null;
  try {
    const raw = (await nativeGunzipAsync(gz)) ?? gunzipSync(gz);
    if (raw.byteLength !== TBK1_RAW_BYTES) return null;
    const dv = new DataView(raw.buffer, raw.byteOffset, TBK1_HEADER_BYTES);
    const magic = dv.getUint32(0, true);
    if (magic !== TBK1_MAGIC && magic !== TBK2_MAGIC) return null;
    const copy = new Uint8Array(TBK1_RAW_BYTES);
    copy.set(raw);
    putMem(key, copy);
    return copy;
  } catch {
    return null;
  }
}

/** `TBK1` 타일을 메모리 LRU 와 디스크 gzip 캐시에 비동기로 저장합니다. */
export async function writeBakedTerrainTile(
  z: number,
  tx: number,
  ty: number,
  tbkBytes: Uint8Array,
): Promise<void> {
  if (tbkBytes.byteLength !== TBK1_RAW_BYTES) return;
  const key = makeTbk1CacheKey(z, tx, ty);
  putMem(key, tbkBytes);
  try {
    const gz = (await nativeGzipAsync(tbkBytes)) ?? gzipSync(tbkBytes, { level: 6 });
    await writeAuxBinaryCache(key, gz);
  } catch {
    // ignore disk save failure
  }
}
