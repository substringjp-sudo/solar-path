/**
 * far2TileCodec.ts — 거리별 3단계 먼 건물 타일(`FAR2`) 읽기. 바이트 규격은 `tools/geo/build-far-lod-pmtiles.py` 머리말과 1:1, C++ 짝은 `far_select_bake.h`.
 *
 * 건물마다 객체를 만들지 않고 성분별 배열로 풉니다 — 뽑히는 것은 일부라, 뽑힌 뒤에만 객체로 만듭니다.
 */
import { MAX_RENDER_HEIGHT_M } from './mvtTiles';

const HEAD_BYTES = 40;
const LOW_BITS = 7;
export const FAR2_FLAG_COMPLEX = 1;

export interface Far2Tile {
  z: number; x: number; y: number;
  /** 이 높이(m)보다 낮은 건물은 칸(cells)으로 묶여 있음 */
  cutM: number;
  count: number;
  /** 타일 안 자리(0~1) */
  fx: Float32Array; fy: Float32Array;
  heightM: Float32Array; minHeightM: Float32Array | null;
  halfWidthM: Float32Array; majorHalfM: Float32Array; axisRad: Float32Array; areaM2: Float32Array;
  flags: Uint8Array;
  lamps: { count: number; fx: Float32Array; fy: Float32Array };
  /** 타일 한 변의 묶음 칸 수 */
  gridN: number;
  cells: {
    count: number;
    /** 칸 번호 = 행 × gridN + 열 */
    index: Uint32Array; buildings: Uint8Array; areaM2: Float32Array; heightM: Float32Array; topM: Float32Array;
    /** 칸 안 무게중심(0~1)과 퍼짐(칸 단위 표준편차) · 상관 */
    cx: Float32Array; cy: Float32Array; sx: Float32Array; sy: Float32Array; r: Float32Array;
  };
}

/** gzip 을 푼 바이트를 읽습니다. 모르는 판이거나 길이가 맞지 않으면 `null`. */
export function decodeFar2Tile(raw: Uint8Array): Far2Tile | null {
  if (raw.byteLength < HEAD_BYTES || raw[0] !== 0x46 || raw[1] !== 0x41 || raw[2] !== 0x52 || raw[3] !== 0x32 || raw[4] !== 1) return null;
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const z = raw[5], hasMin = (dv.getUint16(6, true) & 1) !== 0;
  const x = dv.getUint32(8, true), y = dv.getUint32(12, true);
  const count = dv.getUint32(16, true), lampCount = dv.getUint32(20, true), cellCount = dv.getUint32(24, true);
  const cutM = dv.getFloat32(28, true), gridN = dv.getUint16(32, true), bits = dv.getUint16(34, true);
  if (bits < LOW_BITS || bits > 16) return null;
  const side = 1 << (bits - LOW_BITS), buckets = side * side, unit = 1 / (1 << bits);
  const size = HEAD_BYTES + (count ? buckets * 2 + count * (10 + (hasMin ? 2 : 0)) : 0)
    + (lampCount ? buckets * 2 + lampCount * 2 : 0) + (cellCount ? Math.ceil((gridN * gridN) / 8) + cellCount * 10 : 0);
  if (raw.byteLength !== size) return null;

  let off = HEAD_BYTES;
  const plane = (n: number) => { const a = raw.subarray(off, off + n); off += n; return a; };
  const wide = (n: number, scale: number) => {
    const lo = plane(n), hi = plane(n), out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = (lo[i] + hi[i] * 256) * scale;
    return out;
  };
  const scaled = (n: number, scale: number) => {
    const a = plane(n), out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = a[i] * scale;
    return out;
  };
  let broken = false;
  const places = (n: number) => {
    const fx = new Float32Array(n), fy = new Float32Array(n);
    if (!n) return { fx, fy };
    const at = off;
    off += buckets * 2;
    const lx = plane(n), ly = plane(n);
    let i = 0;
    for (let b = 0; b < buckets; b++) {
      const end = i + raw[at + b * 2] + raw[at + b * 2 + 1] * 256;
      if (end === i) continue;
      if (end > n) { broken = true; return { fx, fy }; }
      const bx = (b % side) * 128 + 0.5, by = Math.floor(b / side) * 128 + 0.5;
      for (; i < end; i++) { fx[i] = (bx + lx[i]) * unit; fy[i] = (by + ly[i]) * unit; }
    }
    if (i !== n) broken = true;
    return { fx, fy };
  };

  const at = places(count);
  const heightM = wide(count, 0.1), halfWidthM = wide(count, 0.25), majorHalfM = plane(count), ang = plane(count), root = plane(count), flags = plane(count);
  const minHeightM = hasMin && count ? wide(count, 0.1) : null;
  const major = new Float32Array(count), axisRad = new Float32Array(count), areaM2 = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    if (heightM[i] > MAX_RENDER_HEIGHT_M) heightM[i] = MAX_RENDER_HEIGHT_M;
    if (minHeightM && minHeightM[i] > heightM[i]) minHeightM[i] = heightM[i];
    major[i] = (halfWidthM[i] * majorHalfM[i]) / 31;
    axisRad[i] = (ang[i] * Math.PI) / 256;
    areaM2[i] = root[i] * root[i];
  }
  const lampAt = places(lampCount);

  const index = new Uint32Array(cellCount);
  if (cellCount) {
    const on = plane(Math.ceil((gridN * gridN) / 8));
    let k = 0;
    for (let c = 0; c < gridN * gridN; c++) if ((on[c >> 3] >> (c & 7)) & 1) { if (k < cellCount) index[k] = c; k++; }
    if (k !== cellCount) broken = true;
  }
  const cells = {
    count: cellCount, index, buildings: plane(cellCount), areaM2: wide(cellCount, 1), heightM: scaled(cellCount, 0.05), topM: scaled(cellCount, 0.05),
    cx: scaled(cellCount, 1 / 255), cy: scaled(cellCount, 1 / 255), sx: scaled(cellCount, 1 / 510), sy: scaled(cellCount, 1 / 510), r: scaled(cellCount, 1),
  };
  for (let i = 0; i < cellCount; i++) cells.r[i] = (cells.r[i] - 128) / 127;
  if (broken) return null;
  return {
    z, x, y, cutM, count, fx: at.fx, fy: at.fy, heightM, minHeightM, halfWidthM, majorHalfM: major, axisRad, areaM2, flags,
    lamps: { count: lampCount, fx: lampAt.fx, fy: lampAt.fy }, gridN, cells,
  };
}
