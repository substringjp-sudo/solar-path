/**
 * farLightsNative.ts — 먼 건물 불빛 · 윤곽 · 도로 가로등을 C++ 별도 스레드(far_lights_bake.h)에서 만듭니다. 핵이 없으면 JS(farBuildingsLoad.ts).
 * 화면 스레드가 하는 일은 새로 온 타일을 숫자로 옮겨 적는 것뿐이고, 한 번 적은 타일은 다시 씁니다(자료가 오는 동안 여러 번 만듦).
 */
import { nativeBuildFarLights } from '../../../modules/native-bake';
import { FAR_CLUSTER_RINGS, FAR_INNER_M, FAR_OUTER_M, type FarPick } from './farBuildings';
import {
  buildFarBuildingLights, buildFarRoadLamps, FAR_LAMPS_MAX, farRoofKind, unpackFarLightBundle,
  type FarBuildingCandidate, type FarBuildingLightData, type FarTileData,
} from './farBuildingsLoad';
import { FAR_STAGE, type FarStageLimit } from './farStage';
import { buildSyntheticFarCityBlocksAsync, type SyntheticFarCityOpts } from './farCitySynth';

type Pick = FarPick<FarBuildingCandidate>;
const HEAD = 18, REC = 14;

/** 글자 열쇠 → 53비트 수. 같은 칸의 뭉치를 찾는 데만 씀 */
function keyNumber(s: string): number {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995); b ^= b >>> 15; }
  return (a >>> 0) * 0x200000 + (b >>> 11);
}

/** 건물마다 14칸(far_lights_bake.h buildFarLights 의 차례). 없는 값은 NaN */
function packPicks(picks: readonly Pick[], synth: boolean): Float64Array {
  const out = new Float64Array(picks.length * REC);
  let o = 0;
  for (const p of picks) {
    const b = p.item, ring = b.clusterRing ?? 0, roofH = b.roofHeight ? parseFloat(b.roofHeight) : NaN;
    out[o] = b.lat; out[o + 1] = b.lon; out[o + 2] = b.heightM; out[o + 3] = b.minHeightM; out[o + 4] = p.visibleDeg;
    out[o + 5] = b.halfWidthM ?? NaN; out[o + 6] = b.majorHalfM ?? NaN; out[o + 7] = b.axisE ?? 1; out[o + 8] = b.axisS ?? 0;
    out[o + 9] = b.clusterCover ?? NaN; out[o + 10] = b.areaM2 ?? 0; out[o + 11] = roofH;
    out[o + 12] = (b.isCluster ? 1 : 0) | (b.ring.length >= 3 ? 2 : 0) | (synth ? 4 : 0) | (farRoofKind(b.roofShape) << 3) | ((ring >= 0 && ring < 99 ? ring : 99) << 5);
    if (b.isCluster && !synth) out[o + 13] = keyNumber(b.clusterKey ?? `${ring}:${b.lat.toFixed(5)}:${b.lon.toFixed(5)}`);
    o += REC;
  }
  return out;
}

const packedTiles = new WeakMap<readonly Pick[], Float64Array>();
function packTile(t: FarTileData): Float64Array {
  let r = packedTiles.get(t.picks);
  if (!r || r.length !== t.picks.length * REC) packedTiles.set(t.picks, r = packPicks(t.picks, false));
  return r;
}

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
  if (!synth.length && !list.some((t) => t.picks.length > 0 || (t.roadLamps?.length ?? 0) >= 2)) return { lights: null, lamps: null };
  const raw = await nativeBuildFarLights(() => packFarLights(list, lat0, lon0, synth));
  const made = raw && unpackFarLightBundle(raw);
  if (raw && made) return { ...made, raw };
  return { lights: buildFarBuildingLights(list, lat0, lon0, { syntheticBlocks: synth }), lamps: buildFarRoadLamps(list, lat0, lon0) };
}
