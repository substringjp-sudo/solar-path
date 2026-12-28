/**
 * far1TileCodec.ts — 원거리 야경빛·실루엣·가로등 사전 베이킹 타일(`FAR1` v1) 클라이언트 디코더.
 *
 * `tools/geo/build-far1-pmtiles.py`와 바이트 규격이 1:1로 일치합니다.
 * - 기존 z=14 MVT protobuf 수십~백여 장을 폰에서 디코딩·클러스터링하는 대신,
 *   z=12/13 격자 단위로 압축된 `FAR1` 바이너리를 바로 `FarBuildingCandidate[]` + `roadLamps` + `roadSegs`로 복원합니다.
 */
import { gunzipSync } from 'fflate';
import type { FarBuildingCandidate } from './farBuildingsLoad';

export const FAR1_MAGIC_0 = 0x46; // 'F'
export const FAR1_MAGIC_1 = 0x41; // 'A'
export const FAR1_MAGIC_2 = 0x52; // 'R'
export const FAR1_MAGIC_3 = 0x31; // '1'
export const FAR1_VERSION = 1;
export const FAR1_HEADER_SIZE = 40;
export const FAR1_BLD_SIZE = 20;

const FLAG_COMPLEX_SHAPE = 1 << 0;
const FLAG_CLUSTER = 1 << 1;

export interface DecodedFar1Tile {
  zoom: number;
  tileLat: number;
  tileLon: number;
  candidates: FarBuildingCandidate[];
  roadLamps?: Float32Array;
  roadSegs?: Float32Array;
  rawBytes: number;
}

/** gzip 여부와 무관하게 `FAR1` 바이너리를 디코딩합니다. 헤더가 맞지 않으면 `null`을 반환합니다. */
export function decodeFar1Tile(input: Uint8Array): DecodedFar1Tile | null {
  if (input.byteLength < 4) return null;
  const raw =
    input[0] === 0x1f && input[1] === 0x8b
      ? gunzipSync(input)
      : input;

  if (raw.byteLength < FAR1_HEADER_SIZE) return null;
  if (
    raw[0] !== FAR1_MAGIC_0 ||
    raw[1] !== FAR1_MAGIC_1 ||
    raw[2] !== FAR1_MAGIC_2 ||
    raw[3] !== FAR1_MAGIC_3
  ) {
    return null;
  }

  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const version = dv.getUint8(4);
  if (version !== FAR1_VERSION) return null;

  const zoom = dv.getUint8(5);
  const tileLat = dv.getFloat64(8, true);
  const tileLon = dv.getFloat64(16, true);
  const bldCount = dv.getUint32(24, true);
  const lampCount = dv.getUint32(28, true);
  const roadSegCount = dv.getUint32(32, true);

  const expectedBytes =
    FAR1_HEADER_SIZE + bldCount * FAR1_BLD_SIZE + lampCount * 8 + roadSegCount * 20;
  if (raw.byteLength < expectedBytes) return null;

  let off = FAR1_HEADER_SIZE;
  const candidates: FarBuildingCandidate[] = new Array(bldCount);
  for (let i = 0; i < bldCount; i++) {
    const dLat = dv.getFloat32(off, true);
    const dLon = dv.getFloat32(off + 4, true);
    const heightM = dv.getUint16(off + 8, true) * 0.1;
    const minHeightM = dv.getUint16(off + 10, true) * 0.1;
    const halfWidthM = dv.getUint16(off + 12, true) * 0.1;
    const majorHalfM = dv.getUint16(off + 14, true) * 0.1;
    const axisE = dv.getInt8(off + 16) / 127;
    const axisS = dv.getInt8(off + 17) / 127;
    const areaSqrt = dv.getUint8(off + 18);
    const bldFlags = dv.getUint8(off + 19);
    off += FAR1_BLD_SIZE;

    candidates[i] = {
      lat: tileLat + dLat,
      lon: tileLon + dLon,
      heightM,
      minHeightM,
      ring: [],
      areaM2: areaSqrt * areaSqrt,
      halfWidthM,
      majorHalfM,
      axisE,
      axisS,
      isComplexShape: (bldFlags & FLAG_COMPLEX_SHAPE) !== 0,
      isCluster: (bldFlags & FLAG_CLUSTER) !== 0,
    };
  }

  let roadLamps: Float32Array | undefined;
  if (lampCount > 0) {
    roadLamps = new Float32Array(lampCount * 2);
    for (let i = 0; i < lampCount; i++) {
      roadLamps[i * 2] = tileLat + dv.getFloat32(off, true);
      roadLamps[i * 2 + 1] = tileLon + dv.getFloat32(off + 4, true);
      off += 8;
    }
  }

  let roadSegs: Float32Array | undefined;
  if (roadSegCount > 0) {
    roadSegs = new Float32Array(roadSegCount * 5);
    for (let i = 0; i < roadSegCount; i++) {
      roadSegs[i * 5] = tileLat + dv.getFloat32(off, true);
      roadSegs[i * 5 + 1] = tileLon + dv.getFloat32(off + 4, true);
      roadSegs[i * 5 + 2] = tileLat + dv.getFloat32(off + 8, true);
      roadSegs[i * 5 + 3] = tileLon + dv.getFloat32(off + 12, true);
      roadSegs[i * 5 + 4] = dv.getFloat32(off + 16, true);
      off += 20;
    }
  }

  return {
    zoom,
    tileLat,
    tileLon,
    candidates,
    roadLamps,
    roadSegs,
    rawBytes: raw.byteLength,
  };
}
