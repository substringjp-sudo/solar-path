/**
 * packedBuildings.ts — 미리 만든 먼 쪽 건물(정수 정점 24 B)을 건물 메시들 밑에 붙여 그립니다(WebGL).
 * 정점 모양만 다르고 재질 · 순서 · 자리 · 보임 · 층은 부모와 같습니다. 단위를 풀고 타일 원점을 더하는 것은 BUILDING_VERT 의 `aTile` 갈래.
 */
import * as THREE from 'three';
import { unpackBakedCells, type PackedBuildings } from '../../utils/buildings/bakedBuildings';
import { BAKED_BYTES, BAKED_INTS } from '../../utils/buildings/bakedTileCodec';
import type { BuildingMeshData } from '../../utils/buildings/buildingTiles';
import { concatBuildingMeshData } from '../../utils/buildings/farBuildingsLoad';
import { pushVisibleCells, type ViewCells } from '../../utils/terrain/viewCells';
import { drawVisibleRanges } from './viewCulling';

function createPackedGeometry(p: PackedBuildings): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const ints = new THREE.InterleavedBuffer(p.ints, BAKED_INTS), bytes = new THREE.InterleavedBuffer(p.bytes, BAKED_BYTES);
  geo.setAttribute('position', new THREE.InterleavedBufferAttribute(ints, 3, 0));
  geo.setAttribute('aTile', new THREE.InterleavedBufferAttribute(ints, 1, 3));
  geo.setAttribute('aGroundPos', new THREE.InterleavedBufferAttribute(ints, 2, 4));
  geo.setAttribute('aWallCoord', new THREE.InterleavedBufferAttribute(ints, 4, 6));
  geo.setAttribute('normal', new THREE.InterleavedBufferAttribute(bytes, 3, 0, true));
  geo.setAttribute('aStyle', new THREE.InterleavedBufferAttribute(bytes, 1, 3, true));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);   // 늘 그리는 메시라, three 가 정점을 다 훑어 구하지 않게 함
  return geo;
}

/** `tileOrigins` = uBldTile 유니폼 배열, `eye` = 지금 눈 자리(동, 남 m) */
export function attachPackedBuildings(parents: THREE.Mesh[], tileOrigins: Float32Array, eye: THREE.Vector2) {
  const empty = new THREE.BufferGeometry();
  /** 지금 버퍼에 올라간 것. 눈이 옮겨 가도 다시 올리지 않고 그릴 칸만 바꿈 */
  let now: PackedBuildings | null = null;
  let cells: ViewCells | null = null;
  const meshes = parents.map((parent) => {
    const m = new THREE.Mesh(empty, parent.material);
    m.name = `${parent.name}Packed`; m.frustumCulled = false; m.visible = false; m.layers.mask = parent.layers.mask;
    parent.add(m);
    drawVisibleRanges(m, (w, out) => { if (cells) pushVisibleCells(cells, w, eye.x, eye.y, 0, out); });
    return m;
  });
  const sync = (p: PackedBuildings | null) => {
    if (p === now) return;
    now = p;
    const old = meshes[0].geometry, geo = p ? createPackedGeometry(p) : empty;
    for (const m of meshes) { m.geometry = geo; m.visible = !!p; m.renderOrder = m.parent!.renderOrder; }
    if (old !== empty) old.dispose();
    if (p) tileOrigins.set(p.tiles);
  };
  return {
    clear: () => { cells = null; sync(null); },
    /** 버퍼를 올리고, 눈에서 reachM 안쪽의 칸은 벽을 다듬을 수 있게 보통 기하로 풀어 돌려줍니다(그 칸은 여기서 그리지 않음). */
    split: (raw: BuildingMeshData, eastM: number, southM: number, reachM: number): BuildingMeshData => {
      const p = raw.packed ?? null;
      sync(p);
      cells = p?.cells ?? null;
      if (!p) return raw;
      const near: number[] = [], keep: number[] = [], b = p.cells.box;
      for (let c = 0; c < p.cells.n; c++) {
        const dx = Math.max(b[c * 4] - eastM, 0, eastM - b[c * 4 + 2]), dz = Math.max(b[c * 4 + 1] - southM, 0, southM - b[c * 4 + 3]);
        (dx * dx + dz * dz < reachM * reachM ? near : keep).push(c);
      }
      if (!near.length) return raw;
      cells = { n: keep.length, start: Uint32Array.from(keep, (c) => p.cells.start[c]), count: Uint32Array.from(keep, (c) => p.cells.count[c]), box: Float32Array.from(keep.flatMap((c) => [...b.subarray(c * 4, c * 4 + 4)])) };
      return concatBuildingMeshData({ ...raw, pick: undefined }, { ...unpackBakedCells(p, near), buildingCount: 0 })!;
    },
  };
}
