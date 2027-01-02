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
import { REFRACTION_K, effectiveRadiusM } from '../earth';
import type { HeightSamplerWithNative } from '../terrain/demSampler';
import { SHARE_MAX } from './cityStructure';
import { buildSyntheticFarCityBlocksAsync, INNER_M, MAX_BLOCKS, maxBuildableM, OUTER_M, tileKeyOf, type SyntheticFarCityOpts } from './farCitySynth';
import type { NightPatch } from './nightRadiance';

type Pick = FarPick<FarBuildingCandidate>;
const HEAD = 18, REC = PICK_REC;

/** 빈 도시를 채울 재료(far_synth_bake.h). C++ 에 그대로 넘길 수 없으면(땅 자료가 함수뿐 · 촘촘한 불빛 격자 없음 · 목록에 없는 타일에서 배움) null */
export function packSynth(tiles: readonly FarTileData[], learn: Iterable<FarTileData>, opts: SyntheticFarCityOpts): Uint8Array | null {
  const dem = (opts.sample as HeightSamplerWithNative).__demNative, city = opts.cityField as NightPatch | null | undefined, from = new Set(learn);
  const patches = [dem?.fine, dem?.far].map((p) => (p && p.rgba.byteLength >= p.n * p.n * 4 ? p : null));
  if (!patches.some(Boolean) || !city || city.patch.length < city.n * city.n || !city.n || !(city.halfKm > 0)) return null;
  const share = city.detail && city.detail.share.length >= city.detail.n ** 2 ? city.detail : null, prefixes = new Map<string, number>();
  const rows = tiles.flatMap((t) => {
    const k = tileKeyOf(t.key), learns = from.delete(t) ? 1 : 0;
    if (k && !prefixes.has(k.prefix)) prefixes.set(k.prefix, prefixes.size);
    return [k?.z ?? 0, k?.x ?? 0, k?.y ?? 0, k ? prefixes.get(k.prefix)! : -1, pickCount(t), learns];
  });
  if (from.size) return null;
  const light = city.patch.subarray(0, city.n * city.n), head = new Float64Array(24);
  head.set([tiles.length, opts.innerM ?? INNER_M, opts.outerM ?? OUTER_M, opts.maxBlocks ?? MAX_BLOCKS, opts.eyeM, maxBuildableM(opts), REFRACTION_K, effectiveRadiusM()]);
  patches.forEach((p, i) => head.set(p ? [p.n, p.spanM, p.obsU, p.obsV] : [0, 1, 0, 0], 8 + i * 4));
  head.set([city.n, city.halfKm, share?.n ?? 0, share?.halfKm ?? 0, SHARE_MAX], 16);
  const parts = [head, Float64Array.from(rows), ...patches.flatMap((p) => (p ? [p.rgba.subarray(0, p.n * p.n * 4)] : [])), light, ...(share ? [share.share.subarray(0, share.n ** 2)] : [])];
  const out = new Uint8Array(parts.reduce((n, p) => n + ((p.byteLength + 3) & ~3), 0));
  let o = 0;
  for (const p of parts) { out.set(new Uint8Array(p.buffer, p.byteOffset, p.byteLength), o); o += (p.byteLength + 3) & ~3; }
  return out;
}

/** extra = packSynth 가 만든 것(C++ 가 채움), synth = JS 가 이미 채운 것 */
export function packFarLights(tiles: readonly FarTileData[], lat0: number, lon0: number, synth: readonly Pick[] = [], stage: FarStageLimit = FAR_STAGE, extra: Uint8Array | null = null): Uint8Array {
  const recs = tiles.map(packTile);
  if (synth.length) recs.push(packPicks(synth, true));
  const nRec = recs.reduce((n, r) => n + r.length, 0), nLamp = tiles.reduce((n, t) => n + ((t.roadLamps?.length ?? 0) & ~1), 0);
  const buf = new ArrayBuffer((HEAD + nRec) * 8 + nLamp * 4 + (extra?.byteLength ?? 0)), f = new Float64Array(buf, 0, HEAD + nRec), lamps = new Float32Array(buf, (HEAD + nRec) * 8, nLamp);
  f.set([4, lat0, lon0, FAR_INNER_M, FAR_OUTER_M, FAR_LAMPS_MAX, nRec / REC, nLamp, FAR_CLUSTER_RINGS.length, ...FAR_CLUSTER_RINGS.map((r) => r.cap)]);
  f.set([stage.singles, stage.cells, stage.tall, stage.near, stage.nearM], 13);
  let o = HEAD, l = 0;
  for (const r of recs) { f.set(r, o); o += r.length; }
  for (const t of tiles) if (t.roadLamps) { const v = t.roadLamps.subarray(0, t.roadLamps.length & ~1); lamps.set(v, l); l += v.length; }
  const out = new Uint8Array(buf);
  if (extra) out.set(extra, out.byteLength - extra.byteLength);
  return out;
}

export async function buildFarLightsAndLampsAsync(
  tiles: Iterable<FarTileData>, lat0: number, lon0: number,
  /** syntheticSourceTiles = 빈 곳을 채울 시가지의 분포를 배울 타일(없으면 tiles 전체) */
  opts: { synthetic?: SyntheticFarCityOpts; syntheticSourceTiles?: Iterable<FarTileData> } = {},
): Promise<{ lights: FarBuildingLightData | null; lamps: Float32Array | null; raw?: Uint8Array }> {
  const list = Array.from(tiles);
  const learn = Array.from(opts.syntheticSourceTiles ?? list), extra = opts.synthetic ? packSynth(list, learn, opts.synthetic) : null;
  if (extra) {
    const raw = await nativeBuildFarLights(() => packFarLights(list, lat0, lon0, [], FAR_STAGE, extra)), made = raw && unpackFarLightBundle(raw);
    if (raw && made) return made.lights || made.lamps ? { ...made, raw } : { lights: null, lamps: null };
  }
  const synth = opts.synthetic ? await buildSyntheticFarCityBlocksAsync(learn, lat0, lon0, opts.synthetic) : [];
  if (!synth.length && !list.some((t) => pickCount(t) > 0 || (t.roadLamps?.length ?? 0) >= 2)) return { lights: null, lamps: null };
  const raw = await nativeBuildFarLights(() => packFarLights(list, lat0, lon0, synth));
  const made = raw && unpackFarLightBundle(raw);
  if (raw && made) return { ...made, raw };
  return { lights: buildFarBuildingLights(list, lat0, lon0, { syntheticBlocks: synth }), lamps: buildFarRoadLamps(list, lat0, lon0) };
}
