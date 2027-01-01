/**
 * buildingMeshCodec.ts — 건물 3D 메시(`BuildingMeshData`) 고압축 바이너리 코덱(`BLM2`).
 *
 * 정점 속성을 양자화(positions/groundPos/wallCoords=Uint16, normals=Int8, styles=Uint8)하고
 * 채널별 SoA + 상위/하위 바이트 평면 분리(byte-shuffle)를 적용해 gzip 후 용량을 대폭 줄입니다.
 */
import { nativePackBuildingMesh } from '../../../modules/native-bake';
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
  detailEndM?: number;
}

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

type MinMax = readonly [min: number, max: number];

function rangesOf(data: BuildingMeshPayload): MinMax[] {
  const v = data.vertexCount, out: MinMax[] = [];
  for (const [arr, stride] of [[data.positions, 3], [data.groundPos, 2], [data.wallCoords, 4]] as const) {
    for (let ch = 0; ch < stride; ch++) {
      let mn = Infinity, mx = -Infinity;
      for (let i = 0; i < v; i++) {
        const x = arr[i * stride + ch];
        if (x < mn) mn = x;
        if (x > mx) mx = x;
      }
      out.push([mn, mx]);
    }
  }
  return out;
}

/** 정점 본문만 빼고(머리 · 고르기 표 · 상세 끝) 채운 버퍼와, 본문을 쌀 때 쓰는 (min, span) 7쌍(x, y, z, 벽 좌표 4). `r` 은 rangesOf 순서. */
function frameOf(data: BuildingMeshPayload, r: readonly MinMax[]): { out: Uint8Array; meta: number[]; planes: number } {
  const vCount = data.vertexCount;
  const hasStyles = hasStylesOf(data);
  const pick = data.pick && data.pick.count > 0 ? data.pick : undefined;
  const pickCount = pick?.count ?? 0;
  const ringPairs = pick ? (pick.ring.length >>> 1) : 0;
  const spanOf = ([mn, mx]: MinMax): [number, number] => (Number.isFinite(mn) && Number.isFinite(mx) ? [mn, mx - mn] : [0, 0]);

  let [minX, spanX] = spanOf(r[0]);
  const [minY, spanY] = spanOf(r[1]);
  let [minZ, spanZ] = spanOf(r[2]);
  let maxX = minX + spanX, maxZ = minZ + spanZ;
  const expand = (x0: number, x1: number, z0: number, z1: number) => {
    if (x0 < minX) minX = x0; if (x1 > maxX) maxX = x1;
    if (z0 < minZ) minZ = z0; if (z1 > maxZ) maxZ = z1;
  };
  expand(r[3][0], r[3][1], r[4][0], r[4][1]);
  if (pick) for (let i = 0; i < ringPairs; i++) { const x = pick.ring[i * 2], z = pick.ring[i * 2 + 1]; expand(x, x, z, z); }
  spanX = Math.max(0, maxX - minX);
  spanZ = Math.max(0, maxZ - minZ);

  const hasDetailEnd = data.detailEndM != null && Number.isFinite(data.detailEndM) && data.detailEndM > 0;
  const planes = 6 + 3 + 4 + 8 + (hasStyles ? 1 : 0);
  const pickBytes = pickCount > 0 ? 24 + pickCount * 12 + ringPairs * 4 : 0;
  const out = new Uint8Array(BLM2_HDR_BYTES + vCount * planes + pickBytes + (hasDetailEnd ? 4 : 0));
  const dv = new DataView(out.buffer);
  dv.setUint32(0, BLM2_MAGIC, true);
  dv.setUint32(4, data.buildingCount >>> 0, true);
  dv.setUint32(8, vCount >>> 0, true);
  dv.setUint32(12, (hasStyles ? 1 : 0) | (pickCount > 0 ? 2 : 0) | (hasDetailEnd ? 4 : 0), true);
  dv.setUint32(16, pickCount >>> 0, true);
  dv.setUint32(20, ringPairs >>> 0, true);
  const meta = [minX, spanX, minY, spanY, minZ, spanZ, ...r.slice(5).flatMap(spanOf)];
  for (let i = 0; i < meta.length; i++) dv.setFloat32(24 + i * 4, meta[i], true);

  let off = BLM2_HDR_BYTES + vCount * planes;
  if (pick && pickCount > 0) off = packPickSection(out, off, pick, minX, spanX, minZ, spanZ);
  if (hasDetailEnd) dv.setFloat32(off, data.detailEndM!, true);
  return { out, meta, planes };
}

const hasStylesOf = (data: BuildingMeshPayload) => !!(data.styles && data.styles.length === data.vertexCount);

export function packBuildingMeshData(data: BuildingMeshPayload): Uint8Array {
  const vCount = data.vertexCount, { out, meta } = frameOf(data, rangesOf(data));
  const [minX, spanX, minY, spanY, minZ, spanZ] = meta;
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
    off = writeSplitU16Strided(out, off, data.wallCoords, 4, ch, vCount, meta[6 + ch * 2], meta[7 + ch * 2]);
  }
  if (hasStylesOf(data)) for (let i = 0; i < vCount; i++) out[off + i] = Math.max(0, Math.min(255, Math.round(data.styles![i])));
  return out;
}

/** 한 번에 넘기는 정점 수(약 7 MB). 시부야 메시는 730만 정점이라 통째로 넘기면 수백 MB 가 한꺼번에 듦 */
const PACK_CHUNK_VERTS = 131072;

/** `packBuildingMesh`(building_pack_bake.h) 입력 한 조각. `meta` 가 없으면 폭 재기. */
function chunkInput(data: BuildingMeshPayload, start: number, n: number, meta?: readonly number[]): Uint8Array {
  const hasStyles = hasStylesOf(data), head = meta ? 16 + 14 * 8 : 16;
  const buf = new ArrayBuffer(head + n * (hasStyles ? 13 : 12) * 4);
  new Uint32Array(buf, 0, 3).set([n, hasStyles ? 1 : 0, meta ? 1 : 0]);
  if (meta) new Float64Array(buf, 16, 14).set(meta);
  const f = new Float32Array(buf, head);
  let off = 0;
  for (const [a, k] of [[data.positions, 3], [data.normals, 3], [data.groundPos, 2], [data.wallCoords, 4], [hasStyles ? data.styles! : null, 1]] as const) {
    if (a) { f.set(a.subarray(start * k, (start + n) * k), off); off += n * k; }
  }
  return new Uint8Array(buf);
}

async function packInChunks(data: BuildingMeshPayload): Promise<Uint8Array | null> {
  const v = data.vertexCount;
  if (v <= 0 || data.positions.length < v * 3 || data.normals.length < v * 3 || data.groundPos.length < v * 2 || data.wallCoords.length < v * 4) return null;
  const r: Array<[number, number]> = Array.from({ length: 9 }, () => [Infinity, -Infinity]);
  for (let s = 0; s < v; s += PACK_CHUNK_VERTS) {
    const got = await nativePackBuildingMesh(() => chunkInput(data, s, Math.min(PACK_CHUNK_VERTS, v - s)));
    if (got?.byteLength !== 18 * 8) return null;
    const m = new Float64Array(got.slice().buffer);
    for (let i = 0; i < 9; i++) { if (m[i * 2] < r[i][0]) r[i][0] = m[i * 2]; if (m[i * 2 + 1] > r[i][1]) r[i][1] = m[i * 2 + 1]; }   // Math.min 은 −0 을 골라 JS 와 어긋남
  }
  const { out, meta, planes } = frameOf(data, r);
  for (let s = 0; s < v; s += PACK_CHUNK_VERTS) {
    const n = Math.min(PACK_CHUNK_VERTS, v - s), got = await nativePackBuildingMesh(() => chunkInput(data, s, n, meta));
    if (got?.byteLength !== n * planes) return null;
    for (let k = 0; k < planes; k++) out.set(got.subarray(k * n, (k + 1) * n), BLM2_HDR_BYTES + k * v + s);
  }
  return out;
}

/** 화면 스레드 밖(C++: 웹 워커 · Android)에서 쌉니다. `packBuildingMeshData` 와 바이트까지 같고, 안 되면 그것을 씁니다. */
export async function packBuildingMeshDataAsync(data: BuildingMeshPayload): Promise<Uint8Array> {
  return (await packInChunks(data)) ?? packBuildingMeshData(data);
}

export function unpackBuildingMeshData(raw: Uint8Array): BuildingMeshPayload | null {
  try {
    if (raw.byteLength < BLM2_HDR_BYTES) return null;
    const dv = new DataView(raw.buffer, raw.byteOffset, BLM2_HDR_BYTES);
    if (dv.getUint32(0, true) !== BLM2_MAGIC) return null;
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
      off += 24 + pickCount * 12 + ringPairs * 4;
    }
    let detailEndM: number | undefined;
    if ((flags & 4) !== 0 && raw.byteLength >= off + 4) {
      const v = new DataView(raw.buffer, raw.byteOffset + off, 4).getFloat32(0, true);
      if (Number.isFinite(v) && v > 0) detailEndM = v;
    }
    return { pick, positions, normals, groundPos, wallCoords, styles, buildingCount, vertexCount: vCount, detailEndM };
  } catch {
    return null;
  }
}
