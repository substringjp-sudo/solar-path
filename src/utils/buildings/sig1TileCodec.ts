/**
 * sig1TileCodec.ts — 교차로 신호등 후보 노드(SIG1) 바이너리 타일 디코더.
 *
 * Python 빌더(`tools/geo/build-signals-pmtiles.py`)가 생성한 `SIG1` v1 규격을 해석합니다:
 * - Header (32B, Little-Endian):
 *   magic="SIG1"(4B), version(u8), zoom(u8), flags(u16),
 *   tileLat(f64), tileLon(f64), nodeCount(u32), reserved(u32)
 * - Per node:
 *   Fixed (12B): dLat(f32), dLon(f32), maxWidthDm(u16), armCount(u8), reserved(u8)
 *   Arms (armCount * 4B): dx(i8 / 127), dz(i8 / 127), widthDm(u16)
 */
import { gunzipSync } from 'fflate';

export const SIG1_HEADER_SIZE = 32;
export const SIG1_NODE_SIZE = 12;
export const SIG1_ARM_SIZE = 4;

export interface Sig1Arm {
  dx: number;
  dz: number;
  w: number;
}

export interface Sig1Junction {
  lat: number;
  lon: number;
  maxWidthM: number;
  arms: Sig1Arm[];
}

export interface Sig1TileData {
  zoom: number;
  tileLat: number;
  tileLon: number;
  junctions: Sig1Junction[];
}

export function decodeSig1Tile(rawBytes: Uint8Array): Sig1TileData | null {
  try {
    const bytes =
      rawBytes.length >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b
        ? gunzipSync(rawBytes)
        : rawBytes;
    if (bytes.byteLength < SIG1_HEADER_SIZE) return null;
    if (
      bytes[0] !== 0x53 || // S
      bytes[1] !== 0x49 || // I
      bytes[2] !== 0x47 || // G
      bytes[3] !== 0x31    // 1
    ) {
      return null;
    }

    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = dv.getUint8(4);
    if (version !== 1) return null;
    const zoom = dv.getUint8(5);
    const tileLat = dv.getFloat64(8, true);
    const tileLon = dv.getFloat64(16, true);
    const nodeCount = dv.getUint32(24, true);

    const junctions: Sig1Junction[] = [];
    let off = SIG1_HEADER_SIZE;
    for (let i = 0; i < nodeCount; i++) {
      if (off + SIG1_NODE_SIZE > bytes.byteLength) return null;
      const dLat = dv.getFloat32(off, true);
      const dLon = dv.getFloat32(off + 4, true);
      const maxWidthM = dv.getUint16(off + 8, true) * 0.1;
      const armCount = dv.getUint8(off + 10);
      off += SIG1_NODE_SIZE;
      if (off + armCount * SIG1_ARM_SIZE > bytes.byteLength) return null;
      const arms: Sig1Arm[] = new Array(armCount);
      for (let k = 0; k < armCount; k++) {
        arms[k] = {
          dx: dv.getInt8(off) / 127.0,
          dz: dv.getInt8(off + 1) / 127.0,
          w: dv.getUint16(off + 2, true) * 0.1,
        };
        off += SIG1_ARM_SIZE;
      }
      junctions.push({
        lat: tileLat + dLat,
        lon: tileLon + dLon,
        maxWidthM,
        arms,
      });
    }
    return { zoom, tileLat, tileLon, junctions };
  } catch {
    return null;
  }
}
