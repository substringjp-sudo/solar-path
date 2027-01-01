/** roadMesh.ts — 두 엔진이 함께 쓰는 도로 메시 한 벌. 가까운 고리는 노면 높이가 풀리면 다시 만들고, 먼 고리는 한 번만 만듭니다. */
import { loadBridgeSet, type BridgeMvtLoader, type BridgeSet } from './bridgeDecks';
import { buildBuildingApronMesh, type BuildingApronInput } from './buildingAprons';
import { buildFarRoadMesh, loadFarRoads, withTileLines, type FarRoadSet } from './farRoads';
import { buildRoadMeshNative } from './roadMeshNative';
import { isLeftDrive, isYellowCentre } from './roadLampAlign';
import { packRoadVerts } from './meshVerts';
import { sortTrianglesByCell } from '../terrain/viewCells';
import { buildNearRoadMesh, ROAD_FLOATS, ROAD_NEAR_M, RoadMeshWriter, type RoadMesh } from './roadSurfaceMesh';

export interface RoadScene {
  /** 자료를 받은 자리(메시 좌표의 원점) */
  lat: number;
  lon: number;
  ground: BridgeSet['groundEdges'];
  decks: BridgeSet['decks'];
  far: FarRoadSet | null;
  /** 가까운 그래프를 빠짐없이 받음(아니면 다음 부름에 다시 받음) */
  complete: boolean;
}

/** 가까운 그래프부터 돌려주고, 먼 고리를 받으면 onFar 로 한 번 더 알립니다. */
export async function loadRoadScene(lat: number, lon: number, mvt: BridgeMvtLoader, onFar?: (s: RoadScene) => void): Promise<RoadScene> {
  const farJob = loadFarRoads(lat, lon, mvt);
  const set = await loadBridgeSet(lat, lon, mvt);
  const scene: RoadScene = { lat, lon, ground: set.groundEdges, decks: set.decks, far: null, complete: set.complete };
  if (!onFar) return { ...scene, far: await farJob };
  void farJob.then((far) => { if (far.z11.length + far.z9.length + far.tiles.length > 0) onFar({ ...scene, far }); });
  return scene;
}

const nearDecks = (s: RoadScene) => s.decks.filter((d) => d.pts.some((p) => Math.hypot(p.x, p.z) < ROAD_NEAR_M)).map((d) => ({ pts: d.pts, halfM: d.widthM * 0.5, lifts: d.lifts }));

/** JS 로 만들기. 계산은 C++ `road_mesh_bake.h` 와 1:1 — 한쪽을 고치면 다른 쪽도 */
function* build(
  s: RoadScene,
  heights: Float32Array | null | undefined,
  aprons: BuildingApronInput | null | undefined,
  w: RoadMeshWriter,
): Generator<void, RoadMesh | null> {
  if (aprons && aprons.footprints.length > 0) {
    yield* buildBuildingApronMesh(aprons, w);
  }
  yield* buildNearRoadMesh({
    edges: s.ground,
    heights,
    yellow: isYellowCentre(s.lat, s.lon),
    leftDrive: isLeftDrive(s.lat, s.lon),
    decks: nearDecks(s),
  }, w);
  yield* buildFarRoadMesh(s.ground, s.far && withTileLines(s.far, s.lat, s.lon), w);
  const m = w.mesh();
  return m ? { vertices: packRoadVerts(m.vertices), ...(yield* sortTrianglesByCell(m.indices, m.vertices, ROAD_FLOATS, 1)) } : null;
}

/** 한 번에 굽기(점검 도구용). */
export function buildRoadMesh(s: RoadScene, heights?: Float32Array | null, aprons?: BuildingApronInput | null): RoadMesh | null {
  const it = build(s, heights, aprons, new RoadMeshWriter());
  for (;;) { const r = it.next(); if (r.done) return r.value; }
}

/** 조각내 끝까지 돌립니다. 그새 더 새로운 요청이 오면(stale) undefined */
async function inSlices<T>(it: Generator<void, T>, stale: () => boolean, sliceMs: number): Promise<T | undefined> {
  for (;;) {
    const t = Date.now();
    do {
      const r = it.next();
      if (r.done) return stale() ? undefined : r.value;
    } while (Date.now() - t < sliceMs);
    await new Promise((r) => { setTimeout(r, 0); });
    if (stale()) return undefined;
  }
}

/** 별도 스레드(C++)에서 굽고, 핵이 없으면 화면이 멈추지 않게 조각내 굽습니다. 그새 더 새로운 요청이 오면(stale) null. */
export async function buildRoadMeshAsync(
  s: RoadScene,
  heights: Float32Array | null | undefined,
  aprons: BuildingApronInput | null | undefined,
  stale: () => boolean,
  sliceMs = 6,
): Promise<RoadMesh | null> {
  const w = new RoadMeshWriter();
  if (aprons && aprons.footprints.length > 0) await inSlices(buildBuildingApronMesh(aprons, w), stale, sliceMs);
  if (stale()) return null;
  const mesh = await buildRoadMeshNative({
    lat: s.lat, lon: s.lon, yellow: isYellowCentre(s.lat, s.lon), leftDrive: isLeftDrive(s.lat, s.lon), edges: s.ground, decks: nearDecks(s), far: s.far, heights, aprons: w.mesh(),
  });
  if (stale()) return null;
  return mesh !== undefined ? mesh : (await inSlices(build(s, heights, aprons, new RoadMeshWriter()), stale, sliceMs)) ?? null;
}

/** 장면 하나의 도로를 맡습니다: 자리 · 노면 높이 · 건물 마당이 바뀔 때마다 update, 메시가 되면 emit. 두 엔진이 함께 씁니다. */
export class RoadMeshLoader {
  private scene: RoadScene | null = null;
  private key = '';
  private heights: Float32Array | null = null;
  private aprons: BuildingApronInput | null = null;
  private load = 0;
  private ahead: { key: string; job: Promise<RoadScene> } | null = null;
  private bake = 0;

  constructor(private readonly mvt: BridgeMvtLoader, private readonly emit: (mesh: RoadMesh | null) => void) {}

  /** 옮겨 갈 자리의 도로를 미리 받습니다 — 자리를 바꾸는 순간 도로가 비는 시간을 줄임. 실패해도 update 가 다시 받습니다. */
  async prepare(lat: number, lon: number): Promise<void> {
    const job = loadRoadScene(lat, lon, this.mvt);
    this.ahead = { key: `${lat},${lon}`, job };
    await job.catch(() => undefined);
  }

  /** @param heights 이 자리를 원점으로 푼 노면 줄(`BuildingCover.roads` 로 다듬은 결과). 없으면 땅에 붙여 놓습니다. */
  update(lat: number, lon: number, heights?: Float32Array | null, aprons?: BuildingApronInput | null): void {
    const key = `${lat},${lon}`, h = heights ?? null, ap = aprons ?? null, moved = key !== this.key;
    if (!moved && h === this.heights && ap === this.aprons && (this.scene?.complete ?? true)) return;
    this.key = key;
    this.heights = h;
    this.aprons = ap;
    if (!moved && this.scene?.complete) { void this.rebuild(); return; }
    if (!moved && !this.scene) return;   // 받는 중 — 끝나면 지금 높이·마당으로 만듦
    if (moved) { this.scene = null; this.bake++; this.emit(null); }   // 옛 자리 메시는 원점이 달라 어긋남
    const id = ++this.load, take = (s: RoadScene) => { if (id === this.load) { this.scene = s; void this.rebuild(); } };
    const ahead = this.ahead?.key === key ? this.ahead.job.catch(() => loadRoadScene(lat, lon, this.mvt, take)) : null;
    this.ahead = null;
    void (ahead ?? loadRoadScene(lat, lon, this.mvt, take)).then((s) => { if (!this.scene?.far) take(s); }).catch(() => { if (id === this.load) this.key = ''; });
  }

  private async rebuild(): Promise<void> {
    const id = ++this.bake, scene = this.scene;
    if (!scene) return;
    const stale = () => id !== this.bake || scene !== this.scene;
    const mesh = await buildRoadMeshAsync(scene, this.heights, this.aprons, stale);
    if (!stale()) this.emit(mesh);
  }

  dispose(): void {
    this.load++; this.bake++;
    this.scene = null;
    this.aprons = null;
    this.ahead = null;
    this.key = '';
  }
}
