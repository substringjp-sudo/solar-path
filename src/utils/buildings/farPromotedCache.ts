/**
 * farPromotedCache.ts — 원거리 불빛 타일에서 3D 로 올린 1~6 km 건물(승격 메시)의 디스크 캐시.
 *
 * 2026-12-17: 원거리 불빛을 디스크 캐시로 다시 깔 때는 불빛·가로등·도로만 돌아오고 승격 3D 건물은 빠져,
 * 처음 받을 때 보이던 시가지가 다시 찾은 자리에서는 키 큰 랜드마크 몇 채만 남았습니다(폰 고베·부산 동래).
 * 승격 메시를 만든 중심 위경도와 함께 저장해, 읽을 때 지금 중심으로 옮겨 씁니다(캐시 키는 0.001° 격자라 최대 ~70 m 어긋남).
 * 초고층 타일(farLandmarks.ts)이 세우는 건물은 만들 때 이미 빠져 있으므로, 되살린 뒤 둘을 그냥 합치면 됩니다.
 */
import { gzipSync, gunzipSync } from 'fflate';
import { nativeGzipAsync, nativeGunzipAsync } from '../../../modules/native-bake';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';
import { geoDataStamp } from '../geo/geoTileRouter';
import { localOffsetM } from '../terrain/geoMove';
import { packBuildingMeshDataAsync, unpackBuildingMeshData, type BuildingMeshData } from './buildingTiles';

export interface FarPromoted { mesh: BuildingMeshData }

const MAGIC = 0x32504246; // 'FBP2'
const cacheKey = (lat: number, lon: number, high: boolean) => `farpromoted_v7_${lat.toFixed(3)}_${lon.toFixed(3)}${high ? '_h' : ''}`;

/** 동(+x)·남(+z) 로컬 좌표를 (dx, dz) 만큼 옮긴 사본. */
export function translateBuildingMeshData(d: BuildingMeshData, dx: number, dz: number): BuildingMeshData {
  const shift = (a: Float32Array, stride: number, ix: number, iz: number) => {
    const o = new Float32Array(a);
    for (let i = 0; i + stride <= o.length; i += stride) { o[i + ix] += dx; o[i + iz] += dz; }
    return o;
  };
  const p = d.pick;
  const pick = p ? { ...p, cx: p.cx.map(v => v + dx), cz: p.cz.map(v => v + dz), ring: shift(p.ring, 2, 0, 1) } : undefined;
  return { ...d, positions: shift(d.positions, 3, 0, 2), groundPos: shift(d.groundPos, 2, 0, 1), pick };
}

export async function writeFarPromotedCache(lat: number, lon: number, high: boolean, fp: FarPromoted | null): Promise<void> {
  if (!fp || fp.mesh.vertexCount === 0) return;
  try {
    const mesh = await packBuildingMeshDataAsync(fp.mesh);
    const buf = new ArrayBuffer(8 + 16 + mesh.byteLength);
    new Uint32Array(buf, 0, 1)[0] = MAGIC;
    new Float64Array(buf, 8, 2).set([lat, lon]);
    new Uint8Array(buf, 24).set(mesh);
    const raw = new Uint8Array(buf);
    writeAuxBinaryCache(`${await geoDataStamp(lat, lon)}${cacheKey(lat, lon, high)}`, (await nativeGzipAsync(raw)) ?? gzipSync(raw));
  } catch { /* 캐시 쓰기 실패는 무시 */ }
}

export async function readFarPromotedCache(lat: number, lon: number, high: boolean): Promise<FarPromoted | null> {
  const gz = await readAuxBinaryCache(`${await geoDataStamp(lat, lon)}${cacheKey(lat, lon, high)}`);
  if (!gz || gz.byteLength === 0) return null;
  try {
    const raw = (await nativeGunzipAsync(gz)) ?? gunzipSync(gz);
    const buf = raw.byteOffset % 8 === 0 ? raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) : new Uint8Array(raw).buffer;
    if (buf.byteLength < 24) return null;
    if (new Uint32Array(buf, 0, 1)[0] !== MAGIC) return null;
    const [lat0, lon0] = new Float64Array(buf, 8, 2);
    const mesh = unpackBuildingMeshData(new Uint8Array(buf, 24));
    if (!mesh || mesh.vertexCount === 0) return null;
    const off = localOffsetM({ latitude: lat, longitude: lon }, lat0, lon0); // 저장 중심이 지금 중심에서 얼마나 떨어졌나
    return { mesh: translateBuildingMeshData(mesh, off.eastM, -off.northM) };
  } catch {
    return null;
  }
}
