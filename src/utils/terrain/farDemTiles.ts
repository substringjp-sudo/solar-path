/**
 * farDemTiles.ts — 먼 땅 고도(`dem-far` 층, 줌 7~9)를 받아 Terrarium RGBA 로 풉니다. 굽는 쪽: tools/geo/build-far-dem-pmtiles.py
 *
 * 타일(`FDM1`, little-endian): u32 × 4 [표식, 눈금(1/256 m), 넘친 값 수, 0] · u8 × 65536 · u16 × 넘친 값 수
 *   화소마다 이웃(왼쪽 · 위 · 왼위)으로 짐작한 값과의 차를 0, -1, 1, -2 … 차례의 번호로. 255 면 뒤의 u16 목록에서 차례로 하나 꺼냄.
 * 줌 9 는 3~55 km 의 땅과 바다에도, 줌 8 · 7 은 능선 윤곽(`farHorizonScanner`)에만 씁니다 — 눈금이 16 · 32 m 라 땅 모양을 그리면 계단이 보입니다.
 * 층이 없거나 못 받으면 null → 부른 쪽이 PNG 타일로. 푸는 식은 C++(far_dem_bake.h)과 바이트까지 같습니다.
 */
import { nativeDecodeFarDem } from '../../../modules/native-bake';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';
import { createInFlightShare } from '../geo/inFlightShare';
import { customFarDemVersion, fetchCustomFarDemTile } from '../geo/geoTileRouter';

const MAGIC = 0x314d4446; // 'FDM1'
const PX = 256;
/** 땅 모양을 그려도 되는 줌 */
export const FAR_DEM_GROUND_ZOOM = 9;

/** 바이트 → RGBA(dst 의 (x0, y0) 자리에, 한 줄 size 화소). 깨졌으면 false */
export function decodeFarDemTile(b: Uint8Array, dst: Uint8Array, size: number, x0: number, y0: number): boolean {
  if (b.length < 16) return false;
  const h = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const step = h.getUint32(4, true), nEsc = h.getUint32(8, true), esc = 16 + PX * PX;
  if (h.getUint32(0, true) !== MAGIC || nEsc > PX * PX || b.length !== esc + 2 * nEsc) return false;
  let prev = new Int32Array(PX), row = new Int32Array(PX), used = 0;
  for (let y = 0; y < PX; y++) {
    for (let x = 0; x < PX; x++) {
      let u = b[16 + y * PX + x];
      if (u === 255) {
        if (used >= nEsc) return false;
        u = b[esc + 2 * used] | (b[esc + 2 * used + 1] << 8);
        used++;
      }
      let p: number;
      if (y === 0) p = x ? row[x - 1] : 0;
      else if (x === 0) p = prev[0];
      else {
        const a = row[x - 1], t = prev[x], c = prev[x - 1];
        p = c >= Math.max(a, t) ? Math.min(a, t) : c <= Math.min(a, t) ? Math.max(a, t) : a + t - c;
      }
      row[x] = p + (u & 1 ? -((u + 1) >> 1) : u >> 1);
      const v = row[x] * step + 8388608;
      if (v < 0 || v > 0xffffff) return false;
      const o = ((y0 + y) * size + x0 + x) * 4;
      dst[o] = v >> 16; dst[o + 1] = (v >> 8) & 255; dst[o + 2] = v & 255; dst[o + 3] = 255;
    }
    [prev, row] = [row, prev];
  }
  return used === nEsc;
}

export function packFarDem(tiles: Uint8Array[], block: number, sea: boolean): Uint8Array {
  const out = new Uint8Array(tiles.reduce((s, t) => s + 4 + ((t.length + 3) & ~3), 16));
  const v = new DataView(out.buffer);
  v.setUint32(0, block, true);
  v.setUint32(4, sea ? 1 : 0, true);
  let at = 16;
  for (const t of tiles) {
    v.setUint32(at, t.length, true);
    out.set(t, at + 4);
    at += 4 + ((t.length + 3) & ~3);
  }
  return out;
}

type SeaMask = (rgba: Uint8Array, size: number) => Uint8Array | null;
export interface FarDemBlock { rgba: Uint8Array; got: number; seaMask: Uint8Array | null }

/** 타일 바이트 block² 장(행 우선) → 이은 한 장. 바다 가르기 함수를 주면 가림판도 */
export async function decodeFarDemBlock(tiles: Uint8Array[], block: number, seaMask?: SeaMask): Promise<FarDemBlock | null> {
  const size = PX * block, len = size * size * 4;
  const packed = await nativeDecodeFarDem(() => packFarDem(tiles, block, Boolean(seaMask))).catch(() => null);
  if (packed && packed.byteLength === len + (seaMask ? size * size : 0)) {
    return { rgba: packed.subarray(0, len), got: tiles.length, seaMask: seaMask ? packed.slice(len) : null };
  }
  const rgba = new Uint8Array(len);
  for (let i = 0; i < tiles.length; i++) {
    if (!decodeFarDemTile(tiles[i], rgba, size, (i % block) * PX, Math.floor(i / block) * PX)) return null;
  }
  return { rgba, got: tiles.length, seaMask: seaMask?.(rgba, size) ?? null };
}

// 줌 9 타일은 능선 찾기와 3~55 km 땅이 같은 때에 부릅니다 → 한 번만 받음
const KEEP = 24;
const recent = new Map<string, Uint8Array>();
const share = createInFlightShare<Uint8Array | null>();

async function farDemBytes(z: number, x: number, y: number, signal?: AbortSignal): Promise<Uint8Array | null> {
  const version = await customFarDemVersion(z, x, y);
  if (!version || signal?.aborted) return null;
  const key = `fdem_${version}_${z}_${x}_${y}`;
  const hit = recent.get(key);
  if (hit) return hit;
  const bytes = await share(key, signal, async (sig) => {
    const kept = await readAuxBinaryCache(key);
    if (kept?.byteLength) return kept;
    const got = await fetchCustomFarDemTile(z, x, y, sig);
    if (got) writeAuxBinaryCache(key, got);
    return got;
  });
  if (bytes) {
    recent.set(key, bytes);
    if (recent.size > KEEP) recent.delete(recent.keys().next().value!);
  }
  return bytes;
}

/** 타일 한 장(RGBA 256²). 능선 찾기용 */
export async function loadFarDemTile(z: number, x: number, y: number, signal?: AbortSignal): Promise<Uint8Array | null> {
  const bytes = await farDemBytes(z, x, y, signal);
  return bytes && !signal?.aborted ? (await decodeFarDemBlock([bytes], 1))?.rgba ?? null : null;
}

/** 이어 붙인 block × block 장. 땅 모양을 그려도 되는 줌이고 모든 장이 있을 때만 */
export async function loadFarDemBlock(zoom: number, originX: number, originY: number, block: number, seaMask: SeaMask, signal?: AbortSignal): Promise<FarDemBlock | null> {
  if (zoom !== FAR_DEM_GROUND_ZOOM) return null;
  try {
    const tiles = await Promise.all(Array.from({ length: block * block }, (_, i) => farDemBytes(zoom, originX + (i % block), originY + Math.floor(i / block), signal)));
    if (signal?.aborted || tiles.some((t) => !t)) return null;
    return await decodeFarDemBlock(tiles as Uint8Array[], block, seaMask);
  } catch {
    return null;
  }
}
