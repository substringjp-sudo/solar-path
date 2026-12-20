/**
 * buildingMeshCodec.ts — 건물 3D 메시(`BuildingMeshData`) 고압축 바이너리 코덱(`BLM2`).
 *
 * 기존 `BLM1` 은 정점당 Float32 13개(52 B)를 생으로 저장해 gzip 효율이 낮았습니다.
 * `BLM2` 는 시각적 손실이 없는 범위로 정점 속성을 양자화(positions/groundPos/wallCoords=Uint16,
 * normals=Int8, styles=Uint8)하고 채널별 SoA + 상위/하위 바이트 평면 분리(byte-shuffle)를 적용해
 * gzip 후 용량을 대폭 줄입니다. 기존 `BLM1` 캐시도 하위 호환으로 복원합니다.
 */
import type { BuildingPickIndex } from './buildingPick';

/** `buildingTiles.ts` 의 `BuildingMeshData` 와 구조적으로 동일한 최소 인터페이스(순환 import 방지) */
export interface BuildingMeshPayload {
  pick?: BuildingPickIndex;
  positions: Float32Array;
  normals: Float32Array;
  groundPos: Float32Array;
  wallCoords: Float32Array;
  styles?: Float32Array;
  buildingCount: number;
  vertexCount: number;
}

export const BLM1_MAGIC = 0x314d4c42; // 'BLM1' (legacy float32)
export const BLM2_MAGIC = 0x324d4c42; // 'BLM2' (quantized SoA + byte-plane split)
const BLM2_HDR_BYTES = 24 + 14 * 4; // 80 B

function minMaxStrided(arr: Float32Array, stride: number, offset: number, count: number): [number, number] {
  let mn = Infinity;
  let mx = -Infinity;
  for (let i = 0; i < count; i++) {
    const v = arr[i * stride + offset];
    if (v < mn) mn = v;
    if (v > mx) mx = v;
  }
  if (!Number.isFinite(mn) || !Number.isFinite(mx)) return [0, 0];
  return [mn, mx - mn];
}

function quantU16(v: number, min: number, invSpan: number): number {
  if (invSpan === 0) return 0;
  const q = Math.round((v - min) * invSpan);
  return q < 0 ? 0 : q > 65535 ? 65535 : q;
}

/** `Uint16` 배열 1채널을 상위 바이트 평면 + 하위 바이트 평면으로 분리 기록 */
function writeSplitU16Strided(
  dst: Uint8Array,
  off: number,
  src: Float32Array,
  stride: number,
  ch: number,
  count: number,
  min: number,
  span: number,
): number {
  const inv = span > 1e-9 ? 65535 / span : 0;
  const hiOff = off;
  const loOff = off + count;
  for (let i = 0; i < count; i++) {
    const q = quantU16(src[i * stride + ch], min, inv);
    dst[hiOff + i] = (q >>> 8) & 0xff;
    dst[loOff + i] = q & 0xff;
  }
  return off + count * 2;
}

function readSplitU16IntoStrided(
  src: Uint8Array,
  off: number,
  dst: Float32Array,
  stride: number,
  ch: number,
  count: number,
  min: number,
  span: number,
): number {
  const scale = span / 65535;
  const hiOff = off;
  const loOff = off + count;
  for (let i = 0; i < count; i++) {
    const q = (src[hiOff + i] << 8) | src[loOff + i];
    dst[i * stride + ch] = min + q * scale;
  }
  return off + count * 2;
}

function writeSplitU16Ints(dst: Uint8Array, off: number, src: Uint16Array): number {
  const n = src.length;
  for (let i = 0; i < n; i++) {
    const q = src[i];
    dst[off + i] = (q >>> 8) & 0xff;
    dst[off + n + i] = q & 0xff;
  }
  return off + n * 2;
}

function readSplitU16Ints(src: Uint8Array, off: number, n: number): Uint16Array {
  const out = new Uint16Array(n);
  for (let i = 0; i < n; i++) out[i] = (src[off + i] << 8) | src[off + n + i];
  return out;
}

function packPickSection(
  dst: Uint8Array,
  off: number,
  pick: BuildingPickIndex,
  posMinX: number,
  posSpanX: number,
  posMinZ: number,
  posSpanZ: number,
): number {
  const n = pick.count;
  const ringPairs = pick.ring.length >>> 1;
  const [topMin, topSpan] = minMaxStrided(pick.topH, 1, 0, n);
  const [botMin, botSpan] = minMaxStrided(pick.botH, 1, 0, n);
  const [radMin, radSpan] = minMaxStrided(pick.rad, 1, 0, n);
  const dv = new DataView(dst.buffer, dst.byteOffset + off, 24);
  dv.setFloat32(0, topMin, true); dv.setFloat32(4, topSpan, true);
  dv.setFloat32(8, botMin, true); dv.setFloat32(12, botSpan, true);
  dv.setFloat32(16, radMin, true); dv.setFloat32(20, radSpan, true);
  let p = off + 24;
  p = writeSplitU16Strided(dst, p, pick.cx, 1, 0, n, posMinX, posSpanX);
  p = writeSplitU16Strided(dst, p, pick.cz, 1, 0, n, posMinZ, posSpanZ);
  p = writeSplitU16Strided(dst, p, pick.topH, 1, 0, n, topMin, topSpan);
  p = writeSplitU16Strided(dst, p, pick.botH, 1, 0, n, botMin, botSpan);
  p = writeSplitU16Strided(dst, p, pick.rad, 1, 0, n, radMin, radSpan);
  const deltas = new Uint16Array(n);
  for (let i = 0; i < n; i++) deltas[i] = Math.min(65535, Math.max(0, pick.ringStart[i + 1] - pick.ringStart[i]));
  p = writeSplitU16Ints(dst, p, deltas);
  p = writeSplitU16Strided(dst, p, pick.ring, 2, 0, ringPairs, posMinX, posSpanX);
  p = writeSplitU16Strided(dst, p, pick.ring, 2, 1, ringPairs, posMinZ, posSpanZ);
  return p;
}

function unpackPickSection(
  raw: Uint8Array,
  off: number,
  pickCount: number,
  ringPairs: number,
  posMinX: number,
  posSpanX: number,
  posMinZ: number,
  posSpanZ: number,
): BuildingPickIndex | null {
  const needBytes = 24 + pickCount * 12 + ringPairs * 4;
  if (raw.byteLength < off + needBytes) return null;
  const dv = new DataView(raw.buffer, raw.byteOffset + off, 24);
  const topMin = dv.getFloat32(0, true), topSpan = dv.getFloat32(4, true);
  const botMin = dv.getFloat32(8, true), botSpan = dv.getFloat32(12, true);
  const radMin = dv.getFloat32(16, true), radSpan = dv.getFloat32(20, true);
  let p = off + 24;
  const cx = new Float32Array(pickCount);
  const cz = new Float32Array(pickCount);
  const topH = new Float32Array(pickCount);
  const botH = new Float32Array(pickCount);
  const rad = new Float32Array(pickCount);
  p = readSplitU16IntoStrided(raw, p, cx, 1, 0, pickCount, posMinX, posSpanX);
  p = readSplitU16IntoStrided(raw, p, cz, 1, 0, pickCount, posMinZ, posSpanZ);
  p = readSplitU16IntoStrided(raw, p, topH, 1, 0, pickCount, topMin, topSpan);
  p = readSplitU16IntoStrided(raw, p, botH, 1, 0, pickCount, botMin, botSpan);
  p = readSplitU16IntoStrided(raw, p, rad, 1, 0, pickCount, radMin, radSpan);
  const deltas = readSplitU16Ints(raw, p, pickCount);
  p += pickCount * 2;
  const ringStart = new Uint32Array(pickCount + 1);
  for (let i = 0; i < pickCount; i++) ringStart[i + 1] = ringStart[i] + deltas[i];
  const ring = new Float32Array(ringPairs * 2);
  p = readSplitU16IntoStrided(raw, p, ring, 2, 0, ringPairs, posMinX, posSpanX);
  readSplitU16IntoStrided(raw, p, ring, 2, 1, ringPairs, posMinZ, posSpanZ);
  return { count: pickCount, cx, cz, topH, botH, rad, ringStart, ring };
}

export function packBuildingMeshData(data: BuildingMeshPayload): Uint8Array {
  const vCount = data.vertexCount;
  const hasStyles = !!(data.styles && data.styles.length === vCount);
  const pick = data.pick && data.pick.count > 0 ? data.pick : undefined;
  const pickCount = pick?.count ?? 0;
  const ringPairs = pick ? (pick.ring.length >>> 1) : 0;

  let [minX, spanX] = minMaxStrided(data.positions, 3, 0, vCount);
  const [minY, spanY] = minMaxStrided(data.positions, 3, 1, vCount);
  let [minZ, spanZ] = minMaxStrided(data.positions, 3, 2, vCount);
  let maxX = minX + spanX, maxZ = minZ + spanZ;
  const expandXZ = (arr: Float32Array, stride: number, count: number) => {
    for (let i = 0; i < count; i++) {
      const x = arr[i * stride], z = arr[i * stride + 1];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  };
  expandXZ(data.groundPos, 2, vCount);
  if (pick) expandXZ(pick.ring, 2, ringPairs);
  spanX = Math.max(0, maxX - minX);
  spanZ = Math.max(0, maxZ - minZ);

  const wcRanges: Array<[number, number]> = [
    minMaxStrided(data.wallCoords, 4, 0, vCount),
    minMaxStrided(data.wallCoords, 4, 1, vCount),
    minMaxStrided(data.wallCoords, 4, 2, vCount),
    minMaxStrided(data.wallCoords, 4, 3, vCount),
  ];

  const meshBytes = vCount * (6 + 3 + 4 + 8 + (hasStyles ? 1 : 0));
  const pickBytes = pickCount > 0 ? 24 + pickCount * 12 + ringPairs * 4 : 0;
  const out = new Uint8Array(BLM2_HDR_BYTES + meshBytes + pickBytes);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, BLM2_MAGIC, true);
  dv.setUint32(4, data.buildingCount >>> 0, true);
  dv.setUint32(8, vCount >>> 0, true);
  dv.setUint32(12, (hasStyles ? 1 : 0) | (pickCount > 0 ? 2 : 0), true);
  dv.setUint32(16, pickCount >>> 0, true);
  dv.setUint32(20, ringPairs >>> 0, true);
  const meta = [minX, spanX, minY, spanY, minZ, spanZ, wcRanges[0][0], wcRanges[0][1], wcRanges[1][0], wcRanges[1][1], wcRanges[2][0], wcRanges[2][1], wcRanges[3][0], wcRanges[3][1]];
  for (let i = 0; i < meta.length; i++) dv.setFloat32(24 + i * 4, meta[i], true);

  let off = BLM2_HDR_BYTES;
  off = writeSplitU16Strided(out, off, data.positions, 3, 0, vCount, minX, spanX);
  off = writeSplitU16Strided(out, off, data.positions, 3, 1, vCount, minY, spanY);
  off = writeSplitU16Strided(out, off, data.positions, 3, 2, vCount, minZ, spanZ);
  for (let ch = 0; ch < 3; ch++) {
    for (let i = 0; i < vCount; i++) {
      const n = Math.max(-1, Math.min(1, data.normals[i * 3 + ch]));
      out[off + i] = Math.round(n * 127) & 0xff;
    }
    off += vCount;
  }
  off = writeSplitU16Strided(out, off, data.groundPos, 2, 0, vCount, minX, spanX);
  off = writeSplitU16Strided(out, off, data.groundPos, 2, 1, vCount, minZ, spanZ);
  for (let ch = 0; ch < 4; ch++) {
    off = writeSplitU16Strided(out, off, data.wallCoords, 4, ch, vCount, wcRanges[ch][0], wcRanges[ch][1]);
  }
  if (hasStyles && data.styles) {
    for (let i = 0; i < vCount; i++) out[off + i] = Math.max(0, Math.min(255, Math.round(data.styles[i])));
    off += vCount;
  }
  if (pick && pickCount > 0) packPickSection(out, off, pick, minX, spanX, minZ, spanZ);
  return out;
}

function unpackBlm1Legacy(raw: Uint8Array): BuildingMeshPayload | null {
  if (raw.byteLength < 20) return null;
  const aligned = raw.byteOffset % 4 === 0
    ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
    : new Uint8Array(raw).buffer;
  const hdr = new Uint32Array(aligned, 0, 5);
  const buildingCount = hdr[1], vertexCount = hdr[2], hasStyles = hdr[3] === 1, pickCount = hdr[4];
  const meshBytes = 20 + vertexCount * (hasStyles ? 13 : 12) * 4;
  if (aligned.byteLength < meshBytes) return null;
  let off = 20;
  const takeF32 = (len: number) => { const v = new Float32Array(aligned, off, len); off += len * 4; return v; };
  const takeU32 = (len: number) => { const v = new Uint32Array(aligned, off, len); off += len * 4; return v; };
  const positions = takeF32(vertexCount * 3);
  const normals = takeF32(vertexCount * 3);
  const groundPos = takeF32(vertexCount * 2);
  const wallCoords = takeF32(vertexCount * 4);
  const styles = hasStyles ? takeF32(vertexCount) : undefined;
  let pick: BuildingPickIndex | undefined;
  if (pickCount > 0) {
    if (aligned.byteLength < off + (pickCount * 5 + (pickCount + 1)) * 4) return null;
    const cx = takeF32(pickCount), cz = takeF32(pickCount), topH = takeF32(pickCount), botH = takeF32(pickCount), rad = takeF32(pickCount);
    const ringStart = takeU32(pickCount + 1);
    const ringFloats = (ringStart[pickCount] ?? 0) * 2;
    if (aligned.byteLength < off + ringFloats * 4) return null;
    pick = { count: pickCount, cx, cz, topH, botH, rad, ringStart, ring: takeF32(ringFloats) };
  }
  return { pick, positions, normals, groundPos, wallCoords, styles, buildingCount, vertexCount };
}

export function unpackBuildingMeshData(raw: Uint8Array): BuildingMeshPayload | null {
  try {
    if (raw.byteLength < 20) return null;
    const dv0 = new DataView(raw.buffer, raw.byteOffset, 4);
    const magic = dv0.getUint32(0, true);
    if (magic === BLM1_MAGIC) return unpackBlm1Legacy(raw);
    if (magic !== BLM2_MAGIC || raw.byteLength < BLM2_HDR_BYTES) return null;

    const dv = new DataView(raw.buffer, raw.byteOffset, BLM2_HDR_BYTES);
    const buildingCount = dv.getUint32(4, true), vCount = dv.getUint32(8, true);
    const flags = dv.getUint32(12, true), hasStyles = (flags & 1) !== 0;
    const pickCount = dv.getUint32(16, true), ringPairs = dv.getUint32(20, true);
    if (raw.byteLength < BLM2_HDR_BYTES + vCount * (6 + 3 + 4 + 8 + (hasStyles ? 1 : 0))) return null;

    const minX = dv.getFloat32(24, true), spanX = dv.getFloat32(28, true);
    const minY = dv.getFloat32(32, true), spanY = dv.getFloat32(36, true);
    const minZ = dv.getFloat32(40, true), spanZ = dv.getFloat32(44, true);
    const wcMin = [dv.getFloat32(48, true), dv.getFloat32(56, true), dv.getFloat32(64, true), dv.getFloat32(72, true)];
    const wcSpan = [dv.getFloat32(52, true), dv.getFloat32(60, true), dv.getFloat32(68, true), dv.getFloat32(76, true)];

    const positions = new Float32Array(vCount * 3);
    const normals = new Float32Array(vCount * 3);
    const groundPos = new Float32Array(vCount * 2);
    const wallCoords = new Float32Array(vCount * 4);
    const styles = hasStyles ? new Float32Array(vCount) : undefined;

    let off = BLM2_HDR_BYTES;
    off = readSplitU16IntoStrided(raw, off, positions, 3, 0, vCount, minX, spanX);
    off = readSplitU16IntoStrided(raw, off, positions, 3, 1, vCount, minY, spanY);
    off = readSplitU16IntoStrided(raw, off, positions, 3, 2, vCount, minZ, spanZ);
    for (let ch = 0; ch < 3; ch++) {
      for (let i = 0; i < vCount; i++) {
        const b = raw[off + i];
        normals[i * 3 + ch] = (b > 127 ? b - 256 : b) / 127;
      }
      off += vCount;
    }
    off = readSplitU16IntoStrided(raw, off, groundPos, 2, 0, vCount, minX, spanX);
    off = readSplitU16IntoStrided(raw, off, groundPos, 2, 1, vCount, minZ, spanZ);
    for (let ch = 0; ch < 4; ch++) off = readSplitU16IntoStrided(raw, off, wallCoords, 4, ch, vCount, wcMin[ch], wcSpan[ch]);
    if (hasStyles && styles) { for (let i = 0; i < vCount; i++) styles[i] = raw[off + i]; off += vCount; }
    let pick: BuildingPickIndex | undefined;
    if (pickCount > 0) {
      const p = unpackPickSection(raw, off, pickCount, ringPairs, minX, spanX, minZ, spanZ);
      if (!p) return null;
      pick = p;
    }
    return { pick, positions, normals, groundPos, wallCoords, styles, buildingCount, vertexCount: vCount };
  } catch {
    return null;
  }
}
