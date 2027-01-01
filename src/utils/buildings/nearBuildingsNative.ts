/**
 * nearBuildingsNative.ts — 가까운 건물을 지도 타일 바이트째로 C++ 핵(near_buildings_bake.h)에 맡기는 다리.
 * 타일 풀기부터 벽 태그까지 한 번에 별도 스레드에서 돌아, 건물 수만 채를 JS 개체로 만들지 않습니다. 핵이 없으면 null(부른 쪽이 JS 로).
 */
import { nativeBuildNearBuildings } from '../../../modules/native-bake';
import type { PlateauFootprintXZ } from './plateauMeshTiles';

export interface NearTile {
  tc: { x: number; y: number; z: number };
  /** 타일 가장자리까지의 거리(m) */
  minDistM: number;
  /** 큰길도 읽을 타일인가(벽 태그용, 가까운 것만) */
  roads: boolean;
  /** 압축을 푼 .pbf */
  raw: Uint8Array;
}

const MAGIC = 0x3142424e;   // 'NBB1'

function packNear(tiles: NearTile[], feet: PlateauFootprintXZ[], lat: number, lon: number, radiusM: number, maxBuildings: number): Uint8Array {
  let pts = 0, bytes = 0;
  for (const f of feet) pts += f.ring.length;
  for (const t of tiles) bytes += t.raw.byteLength;
  const ringAt = 40 + tiles.length * 32 + feet.length * 56, dataAt = ringAt + pts * 16;
  const buf = new ArrayBuffer(Math.ceil((dataAt + bytes) / 8) * 8), u32 = new Uint32Array(buf), f64 = new Float64Array(buf), out = new Uint8Array(buf);
  u32.set([MAGIC, tiles.length, feet.length, maxBuildings]);
  f64.set([lat, lon, radiusM], 2);
  let o = 40, q = ringAt / 8, d = dataAt;
  for (const t of tiles) {
    u32.set([t.tc.z, t.tc.x, t.tc.y, t.roads ? 1 : 0], o / 4);
    f64[o / 8 + 2] = t.minDistM;
    u32[o / 4 + 6] = t.raw.byteLength;
    out.set(t.raw, d);
    d += t.raw.byteLength; o += 32;
  }
  for (const f of feet) {
    f64.set([f.cx, f.cz, f.minX, f.maxX, f.minZ, f.maxZ], o / 8);
    u32[o / 4 + 12] = f.ring.length;
    for (const p of f.ring) { f64[q++] = p.x; f64[q++] = p.z; }
    o += 56;
  }
  return out;
}

/** 타일은 가까운 순서로. maxBuildings 0 = 상한 없음 */
export function buildNearBuildingsNative(tiles: NearTile[], feet: PlateauFootprintXZ[], lat: number, lon: number, radiusM: number, maxBuildings: number) {
  return nativeBuildNearBuildings(() => packNear(tiles, feet, lat, lon, radiusM, maxBuildings));
}
