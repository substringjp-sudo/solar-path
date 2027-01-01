/**
 * buildingLayers.ts — 건물 메시를 네 겹으로 나눠 그립니다(WebGL). 재질 · 순서 · 자리는 부모 메시와 같고 정점 버퍼와 그릴 칸만 다릅니다.
 *
 *   먼 쪽   : 건물 메시 전부를 한 번만 올림. 정수 정점(`farVerts.ts`)이 있으면 그것을, 없으면 float 을. 눈이 옮겨 가도 다시 올리지 않고 그릴 칸만 바꿈
 *   먼 타일 : 미리 만든 타일의 정수 정점(`BUILDING_VERT` 의 `aTile` 갈래)
 *   가까운 쪽: 눈 둘레의 칸만 모아 벽을 다듬은 것(`nearWalls.ts`, C++ 별도 스레드). 부모 메시가 그림
 *   상판    : 다리 · 고가 · 폰툰
 */
import * as THREE from 'three';
import { unpackBakedCells, type PackedBuildings } from '../../utils/buildings/bakedBuildings';
import { BAKED_BYTES, BAKED_INTS } from '../../utils/buildings/bakedTileCodec';
import type { DeckMesh } from '../../utils/buildings/bridgeDecks';
import { DECK_INTS, deckStep, joinDeckVerts, packDeckVerts, type DeckVerts } from '../../utils/buildings/meshVerts';
import { createBuildingThreeGeometry, type BuildingMeshData } from '../../utils/buildings/buildingTiles';
import { farVertsOf, readyWallsOf } from '../../utils/buildings/farVerts';
import { joinWalls, NEAR_REACH_M, REBUILD_MOVE_M, refineWalls, type RefinedWalls, type WallRun } from '../../utils/buildings/nearWalls';
import { buildingCells, chunkCells, pushVisibleCells, splitCells, type ViewCells } from '../../utils/terrain/viewCells';
import { nearDetailOn } from './terrainLook';
import { drawVisibleRanges } from './viewCulling';

/** 메시와 함께 가운데(0, 0)에서 다듬어 둔 벽을 눈이 이 안일 때만 씀 */
const READY_EYE_M = 10;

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

function createDeckGeometry(d: DeckVerts): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry(), ints = new THREE.InterleavedBuffer(d.ints, DECK_INTS), bytes = new THREE.InterleavedBuffer(d.bytes, 4);
  for (const [name, size, at] of [['position', 3, 0], ['aDeckT', 1, 3], ['aGroundPos', 2, 4], ['aDeckEnd', 2, 6], ['aWallCoord', 4, 8], ['aDeckAB', 4, 12]] as const) geo.setAttribute(name, new THREE.InterleavedBufferAttribute(ints, size, at));
  geo.setAttribute('normal', new THREE.InterleavedBufferAttribute(bytes, 3, 0, true));
  geo.setAttribute('aStyle', new THREE.InterleavedBufferAttribute(bytes, 1, 3, true));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
  return geo;
}

/** 부모마다 정점 버퍼만 다른 자식을 하나씩 붙입니다. */
function attachLayer(parents: THREE.Mesh[], eye: THREE.Vector2, suffix: string) {
  const empty = new THREE.BufferGeometry();
  let cells: ViewCells | null = null;
  const meshes = parents.map((parent) => {
    const m = new THREE.Mesh(empty, parent.material);
    m.name = `${parent.name}${suffix}`; m.frustumCulled = false; m.visible = false; m.layers.mask = parent.layers.mask;
    parent.add(m);
    drawVisibleRanges(m, (w, out) => { if (cells) pushVisibleCells(cells, w, eye.x, eye.y, 0, out); });
    return m;
  });
  return {
    draw: (c: ViewCells | null) => { cells = c; },
    upload: (geo: THREE.BufferGeometry | null) => {
      const old = meshes[0].geometry;
      for (const m of meshes) { m.geometry = geo ?? empty; m.visible = !!geo; m.renderOrder = m.parent!.renderOrder; }
      if (old !== empty) old.dispose();
    },
  };
}

/** `tileOrigins` = uBldTile 유니폼 배열, `eye` = 지금 눈 자리(동, 남 m), `onSwap` = 별도 스레드가 끝나 그림이 바뀜(한 장 새로 그려야 함) */
export function createBuildingLayers(parents: THREE.Mesh[], tileOrigins: Float32Array, eye: THREE.Vector2, onSwap?: () => void) {
  const far = attachLayer(parents, eye, 'Far'), packed = attachLayer(parents, eye, 'Packed'), decks = attachLayer(parents, eye, 'Deck');
  let nearCells: ViewCells | null = null;
  for (const m of parents) drawVisibleRanges(m, (w, out) => { if (nearCells) pushVisibleCells(nearCells, w, eye.x, eye.y, 0, out); });

  let data: BuildingMeshData | null = null, cells: ViewCells | null = null;
  let wantE = Number.NaN, wantS = Number.NaN;   // 벽을 다듬을 눈 자리
  /** 화면에 있는 것과, 그것을 다듬은 눈 자리 */
  let shown: BuildingMeshData | null = null, shownE = Number.NaN, shownS = Number.NaN;
  /** 지금 올려 둔 먼 쪽 정수 정점 · 가까운 벽. 같은 것이면 다시 올리지 않음 */
  let farInts: Int16Array | null = null, nearOf: RefinedWalls | null = null;
  let running = false, queued = false, disposed = false;
  let deckParts: [DeckVerts | null, DeckMesh | null] = [null, null];

  const setNear = (geo: THREE.BufferGeometry, c: ViewCells | null) => {
    const old = parents[0].geometry;
    for (const m of parents) m.geometry = geo;
    nearCells = c;
    if (old !== geo) old.dispose();
  };
  /** 다듬은 것이 없으면 모든 칸을 받은 그대로 그림 */
  const show = (d: BuildingMeshData, e: number, s: number, near?: { walls: RefinedWalls; box: Float32Array; farCells: ViewCells; farPacked: ViewCells | null }) => {
    if (shown !== d) {
      const v = farVertsOf(d), tiles = (v ?? d.packed)?.tiles;
      if (!v || v.ints !== farInts) far.upload(v ? createPackedGeometry(v) : d.vertexCount > 0 ? createBuildingThreeGeometry(d) : null);
      farInts = v?.ints ?? null;
      if (shown?.packed !== d.packed) packed.upload(d.packed ? createPackedGeometry(d.packed) : null);
      if (tiles) tileOrigins.set(tiles);
      shown = d;
    }
    shownE = e; shownS = s;
    far.draw(near ? near.farCells : cells);
    packed.draw(near ? near.farPacked : d.packed?.cells ?? null);
    const w = near?.walls;
    if (w && w === nearOf) return;
    nearOf = w ?? null;
    if (!w || w.vertexCount === 0) { setNear(new THREE.BufferGeometry(), null); return; }
    const n = w.start.length;
    setNear(createBuildingThreeGeometry(w), { n, start: w.start, count: w.start.map((a, c) => (c + 1 < n ? w.start[c + 1] : w.vertexCount) - a), box: near!.box });
  };

  const start = () => {
    queued = false;
    const d = data, e = wantE, s = wantS, ready = d && readyWallsOf(d);
    if (!d || disposed) return;
    cells ??= farVertsOf(d)?.cells ?? buildingCells(d);
    if (ready && ready.detail === nearDetailOn() && Math.hypot(e, s) < READY_EYE_M) {
      const a = splitCells(cells, 0, 0, NEAR_REACH_M), b = d.packed ? splitCells(d.packed.cells, 0, 0, NEAR_REACH_M) : null;
      if (!b?.near.length && a.near.length === ready.runs.length / 2 && a.near.every((c, i) => cells!.start[c] === ready.runs[2 * i] && cells!.count[c] === ready.runs[2 * i + 1])) {
        show(d, e, s, { walls: ready.walls, box: Float32Array.from(a.near.flatMap((c) => [...cells!.box.subarray(c * 4, c * 4 + 4)])), farCells: a.far, farPacked: b?.far ?? null });
        return;
      }
    }
    // 새 자리의 건물이면 다듬기를 기다리지 않고 먼저 보임. 같은 자리면 다 될 때까지 지금 그림을 둠
    if (shown !== d && !(Math.hypot(e - shownE, s - shownS) < REBUILD_MOVE_M)) show(d, Number.NaN, Number.NaN);
    if (running) return;
    const a = splitCells(cells, e, s, NEAR_REACH_M), b = d.packed ? splitCells(d.packed.cells, e, s, NEAR_REACH_M) : null;
    const runs: WallRun[] = a.near.map((c) => ({ from: d, start: cells!.start[c], count: cells!.count[c] }));
    const box = a.near.flatMap((c) => [...cells!.box.subarray(c * 4, c * 4 + 4)]);
    if (b?.near.length) {
      const from = unpackBakedCells(d.packed!, b.near);
      let at = 0;
      for (const c of b.near) { const count = d.packed!.cells.count[c]; runs.push({ from, start: at, count }); at += count; box.push(...d.packed!.cells.box.subarray(c * 4, c * 4 + 4)); }
    }
    const done = (walls: RefinedWalls) => show(d, e, s, { walls, box: Float32Array.from(box), farCells: a.far, farPacked: b?.far ?? null });
    const got = refineWalls(joinWalls(runs), e, s, nearDetailOn());
    if (!(got instanceof Promise)) { done(got); return; }
    running = true;
    void got.then((walls) => {
      running = false;
      if (disposed) return;
      if (data === d) { done(walls); onSwap?.(); }
      if (data && (data !== d || Math.hypot(wantE - e, wantS - s) >= REBUILD_MOVE_M)) kick();
    });
  };
  /** 같은 차례에 건물과 눈 자리가 함께 바뀌므로 끝에 한 번만. 핵이 없으면(그 자리에서 JS) 바로 */
  const kick = () => {
    if (queued) return;
    queued = true;
    void Promise.resolve().then(start);
  };

  return {
    setBuildings: (d: BuildingMeshData | null) => {
      if (d !== data) cells = null;
      data = d; wantE = eye.x; wantS = eye.y;
      if (d) { if (refineWalls.isAsync()) kick(); else start(); return; }
      shown = null; shownE = shownS = Number.NaN;
      farInts = null; nearOf = null;
      far.upload(null); far.draw(null); packed.upload(null); packed.draw(null);
      setNear(new THREE.BufferGeometry(), null);
    },
    /** 눈이 옮겨 갔을 때 */
    moveEye: () => {
      if (!data || Math.hypot(eye.x - wantE, eye.y - wantS) < REBUILD_MOVE_M) return;
      wantE = eye.x; wantS = eye.y;
      if (refineWalls.isAsync()) kick(); else start();
    },
    setDecks: (a: DeckVerts | null, b: DeckMesh | null) => {
      if (deckParts[0] === a && deckParts[1] === b) return;
      deckParts = [a, b];
      const all = joinDeckVerts(a, b && packDeckVerts(b));
      decks.upload(all && all.vertexCount > 0 ? createDeckGeometry(all) : null);
      decks.draw(all ? chunkCells((k, axis) => all.ints[k * DECK_INTS + axis] * deckStep(all.ints, k), 0, all.vertexCount) : null);
    },
    dispose: () => {
      disposed = true; data = shown = null;
      far.upload(null); packed.upload(null); decks.upload(null);
      parents[0].geometry.dispose();
    },
  };
}
