/**
 * farOverlap.ts — 가까운 건물 위에 먼 건물(랜드마크 · 승격 건물)을 얹을 때 겹치는 것을 뺍니다.
 *
 * 먼 건물은 지도 자료에서, 가까운 건물은 지도 + 정밀 3D(PLATEAU)에서 와서 같은 건물이 두 모습으로 겹칠 수 있습니다.
 * 승격 건물은 가까운 건물이 오기 전에 만들어지거나 기기에 저장된 것일 수 있으므로, 만들 때가 아니라 **합칠 때마다** 봅니다.
 *   ① 가까운 건물이 다 놓인 거리(`detailEndM`) 안이면 뺌  ② 그 밖이라도 놓인 건물(정밀 건물은 더 멀리 놓임)과 겹치면 뺌
 */
import type { BuildingPickIndex } from './buildingPick';
import { BUILDING_RADIUS_M, type BuildingMeshData, type OsmBuildingElement } from './buildingTiles';
import { footprintOverlapTester, type PlateauFootprintXZ } from './plateauMeshTiles';

type Ring = { x: number; z: number }[];
/** 중심과 고리(관측자 기준 m)가 가까운 건물에 가려지는지 */
export type NearCover = (cx: number, cz: number, ring: Ring) => boolean;

const ringOf = (p: BuildingPickIndex, i: number): Ring => {
  const r: Ring = [];
  for (let k = p.ringStart[i]; k < p.ringStart[i + 1]; k++) r.push({ x: p.ring[2 * k], z: p.ring[2 * k + 1] });
  return r;
};

/** 가까운 건물이 없으면 `null`(아무것도 빼지 않음) */
export function nearCoverOf(near: BuildingMeshData | null): NearCover | null {
  if (!near) return null;
  const end2 = (near.detailEndM ?? BUILDING_RADIUS_M) ** 2, p = near.pick, feet: PlateauFootprintXZ[] = [];
  for (let i = 0; i < (p?.count ?? 0); i++) {
    const cx = p!.cx[i], cz = p!.cz[i];
    if ((Math.hypot(cx, cz) + p!.rad[i]) ** 2 < end2) continue;
    const ring = ringOf(p!, i);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const q of ring) { minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minZ = Math.min(minZ, q.z); maxZ = Math.max(maxZ, q.z); }
    if (ring.length >= 3) feet.push({ cx, cz, minX, maxX, minZ, maxZ, ring });
  }
  const hit = feet.length ? footprintOverlapTester(feet) : null;
  return (cx, cz, ring) => cx * cx + cz * cz < end2 || !!hit?.(ring, cx, cz);
}

export function dropCoveredElements(els: OsmBuildingElement[], cover: NearCover | null, lat: number, lon: number): OsmBuildingElement[] {
  if (!cover || !els.length) return els;
  const kx = 111320 * Math.cos((lat * Math.PI) / 180);
  return els.filter((e) => {
    const g = e.geometry;
    if (!g || g.length < 3) return false;
    const ring = g.map((q) => ({ x: (q.lon - lon) * kx, z: -(q.lat - lat) * 111320 }));
    return !cover(ring.reduce((s, q) => s + q.x, 0) / ring.length, ring.reduce((s, q) => s + q.z, 0) / ring.length, ring);
  });
}

/** 이미 만든 메시에서 가려지는 건물의 정점과 색인을 뺍니다. 뺄 것이 없으면 받은 것 그대로, 남는 것이 없으면 `null`. */
export function dropCoveredMesh(mesh: BuildingMeshData | null, cover: NearCover | null): BuildingMeshData | null {
  const p = mesh?.pick;
  if (!mesh || !cover || !p) return mesh;
  // 한 건물의 위아래 부분은 색인이 여럿이어도 중심(= 정점의 groundPos)이 같으므로 함께 뺌
  const key = (x: number, z: number) => `${x},${z}`, gone = new Set<string>();
  for (let i = 0; i < p.count; i++) if (cover(p.cx[i], p.cz[i], ringOf(p, i))) gone.add(key(p.cx[i], p.cz[i]));
  if (!gone.size) return mesh;
  const keepB: number[] = [], keepV: number[] = [];
  for (let i = 0; i < p.count; i++) if (!gone.has(key(p.cx[i], p.cz[i]))) keepB.push(i);
  for (let v = 0; v + 2 < mesh.vertexCount; v += 3) if (!gone.has(key(mesh.groundPos[2 * v], mesh.groundPos[2 * v + 1]))) keepV.push(v, v + 1, v + 2);
  if (!keepB.length || !keepV.length) return null;
  const take = (a: Float32Array, ids: number[], n: number) => {
    const o = new Float32Array(ids.length * n);
    ids.forEach((v, i) => { for (let k = 0; k < n; k++) o[i * n + k] = a[v * n + k]; });
    return o;
  };
  const ringStart = new Uint32Array(keepB.length + 1), pts: number[] = [];
  keepB.forEach((b, i) => { for (let k = p.ringStart[b]; k < p.ringStart[b + 1]; k++) pts.push(k); ringStart[i + 1] = pts.length; });
  return {
    ...mesh, vertexCount: keepV.length, buildingCount: keepB.length,
    positions: take(mesh.positions, keepV, 3), normals: take(mesh.normals, keepV, 3), groundPos: take(mesh.groundPos, keepV, 2), wallCoords: take(mesh.wallCoords, keepV, 4),
    ...(mesh.styles ? { styles: take(mesh.styles, keepV, 1) } : {}),
    pick: { count: keepB.length, cx: take(p.cx, keepB, 1), cz: take(p.cz, keepB, 1), topH: take(p.topH, keepB, 1), botH: take(p.botH, keepB, 1), rad: take(p.rad, keepB, 1), ringStart, ring: take(p.ring, pts, 2) },
  };
}
