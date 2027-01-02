/**
 * farLightsNative.ts — 먼 건물 불빛 · 윤곽 · 도로 가로등을 C++ 별도 스레드(far_lights_bake.h)에서 만듭니다. 핵이 없으면 JS(farBuildingsLoad.ts).
 * 화면 스레드가 하는 일은 건물 표(farPickPack.ts)를 이어 붙이는 것뿐입니다.
 */
import { nativeBuildFarLights } from '../../../modules/native-bake';
import { FAR_CLUSTER_RINGS, FAR_INNER_M, FAR_OUTER_M, type FarPick } from './farBuildings';
import {
  buildFarBuildingLights, buildFarRoadLamps, FAR_LAMPS_MAX, unpackFarLightBundle,
  type FarBuildingCandidate, type FarBuildingLightData, type FarTileData,
} from './farBuildingsLoad';
import { FAR_STAGE, type FarStageLimit } from './farStage';
import { packPicks, packTile, pickCount, PICK_REC } from './farPickPack';
import { buildSyntheticFarCityBlocksAsync, type SyntheticFarCityOpts } from './farCitySynth';

type Pick = FarPick<FarBuildingCandidate>;
const HEAD = 18, REC = PICK_REC;

export function packFarLights(tiles: readonly FarTileData[], lat0: number, lon0: number, synth: readonly Pick[] = [], stage: FarStageLimit = FAR_STAGE): Uint8Array {
  const recs = tiles.map(packTile);
  if (synth.length) recs.push(packPicks(synth, true));
  const nRec = recs.reduce((n, r) => n + r.length, 0), nLamp = tiles.reduce((n, t) => n + ((t.roadLamps?.length ?? 0) & ~1), 0);
  const buf = new ArrayBuffer((HEAD + nRec) * 8 + nLamp * 4), f = new Float64Array(buf, 0, HEAD + nRec), lamps = new Float32Array(buf, (HEAD + nRec) * 8, nLamp);
  f.set([3, lat0, lon0, FAR_INNER_M, FAR_OUTER_M, FAR_LAMPS_MAX, nRec / REC, nLamp, FAR_CLUSTER_RINGS.length, ...FAR_CLUSTER_RINGS.map((r) => r.cap)]);
  f.set([stage.singles, stage.cells, stage.tall, stage.near, stage.nearM], 13);
  let o = HEAD, l = 0;
  for (const r of recs) { f.set(r, o); o += r.length; }
  for (const t of tiles) if (t.roadLamps) { const v = t.roadLamps.subarray(0, t.roadLamps.length & ~1); lamps.set(v, l); l += v.length; }
  return new Uint8Array(buf);
}

export async function buildFarLightsAndLampsAsync(
  tiles: Iterable<FarTileData>, lat0: number, lon0: number,
  /** syntheticSourceTiles = 빈 곳을 채울 시가지의 분포를 배울 타일(없으면 tiles 전체) */
  opts: { synthetic?: SyntheticFarCityOpts; syntheticSourceTiles?: Iterable<FarTileData> } = {},
): Promise<{ lights: FarBuildingLightData | null; lamps: Float32Array | null; raw?: Uint8Array }> {
  const list = Array.from(tiles);
  const synth = opts.synthetic ? await buildSyntheticFarCityBlocksAsync(opts.syntheticSourceTiles ?? list, lat0, lon0, opts.synthetic) : [];
  if (!synth.length && !list.some((t) => pickCount(t) > 0 || (t.roadLamps?.length ?? 0) >= 2)) return { lights: null, lamps: null };
  const raw = await nativeBuildFarLights(() => packFarLights(list, lat0, lon0, synth));
  const made = raw && unpackFarLightBundle(raw);
  if (raw && made) return { ...made, raw };
  return { lights: buildFarBuildingLights(list, lat0, lon0, { syntheticBlocks: synth }), lamps: buildFarRoadLamps(list, lat0, lon0) };
}
