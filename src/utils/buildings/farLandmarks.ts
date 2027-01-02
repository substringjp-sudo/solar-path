/**
 * farLandmarks.ts — 1~30 km 의 초고층을 입체로 세우기 위해, 초고층이 선 지도 타일 몇 장(tallLandmarkIndex.ts)을 받아 세울 건물만 고릅니다.
 *
 * 타일 한 장에는 낮은 집도 수천 채 들어 있습니다. 전부 세우면 시부야에서 4만 7천 채가 둘레 윤곽과 겹쳐 두 번 그려졌습니다(2027-01-02).
 * 둘레보다 솟거나(`FAR_TALL_M`) 모양이 복잡한 것만 세우고, 나머지는 둘레 타일처럼 윤곽이 그립니다. 세운 건물은 윤곽에서 빠집니다(farSame.ts).
 * 풀기 · 고르기는 C++ 별도 스레드(far_landmark_bake.h). WebGL · WebGPU 가 같은 함수를 씁니다.
 */
import { strFromU8 } from 'fflate';
import { nativeSelectLandmarks } from '../../../modules/native-bake';
import type { HeightSampler } from '../terrain/demPick';
import type { HeightSamplerWithNative } from '../terrain/demSampler';
import { buildHorizonProfileOffThread, type HorizonProfile } from '../terrain/horizon';
import { effectiveRadiusM } from '../earth';
import { FAR_INNER_M, FAR_LANDMARK_VOLUME_M3, FAR_MIN_VISIBLE_DEG, FAR_MIN_VOLUME_HEIGHT_M, FAR_OUTER_M, isVolumeLandmark, selectVisibleFar, type FarPick } from './farBuildings';
import { candidatesFromLayer, type FarBuildingCandidate, type FarTileData } from './farBuildingsLoad';
import { FAR_TALL_M } from './farStage';
import { decodeMvtTile, fetchMvtTileRaw, MAX_RENDER_HEIGHT_M, type TileCoord } from './mvtTiles';
import { loadRegionalLandmarks, planTallLandmarkTiles } from './tallLandmarkIndex';

type Pick = FarPick<FarBuildingCandidate>;
const HEAD = 28, REC = 16, CONCURRENCY = 4, TILE_TIMEOUT_MS = 12000, INDEX_WAIT_MS = 4000;

/** 둘레 윤곽과 달리 입체로 세울 건물인가 */
export const standsOut = (p: Pick, promoteM: number): boolean => p.item.heightM >= FAR_TALL_M || (p.distM <= promoteM && (Boolean(p.item.isComplexShape) || isVolumeLandmark(p.item)));

export function packLandmarkSelect(profile: HorizonProfile, dem: NonNullable<HeightSamplerWithNative['__demNative']>, lat0: number, lon0: number, tiles: ReadonlyArray<{ tc: TileCoord; raw: Uint8Array }>, promoteM: number): Uint8Array {
  const patches = [dem.fine, dem.far].map((p) => (p && p.rgba.byteLength >= p.n * p.n * 4 ? p : null)), cum = profile.cum;
  const out = new Uint8Array(HEAD * 8 + cum.byteLength + patches.reduce((n, p) => n + (p ? p.n * p.n * 4 : 0), 0) + tiles.reduce((n, t) => n + 16 + ((t.raw.byteLength + 3) & ~3), 0));
  const h = new Float64Array(out.buffer, 0, HEAD), dv = new DataView(out.buffer);
  h.set([1, lat0, lon0, FAR_INNER_M, FAR_OUTER_M, FAR_MIN_VISIBLE_DEG, profile.eyeM, profile.nAz, profile.azStepDeg, profile.nDist, profile.distStepM, effectiveRadiusM()]);
  patches.forEach((p, i) => h.set(p ? [p.n, p.spanM, p.obsU, p.obsV] : [0, 1, 0, 0], 12 + i * 4));
  h.set([tiles.length, MAX_RENDER_HEIGHT_M, FAR_MIN_VOLUME_HEIGHT_M, FAR_LANDMARK_VOLUME_M3, FAR_TALL_M, promoteM], 20);
  let o = HEAD * 8;
  const put = (b: Uint8Array) => { out.set(b, o); o += (b.byteLength + 3) & ~3; };
  put(new Uint8Array(cum.buffer, cum.byteOffset, cum.byteLength));
  for (const p of patches) if (p) put(p.rgba.subarray(0, p.n * p.n * 4));
  for (const { tc, raw } of tiles) { [tc.z, tc.x, tc.y, raw.byteLength].forEach((v, i) => dv.setUint32(o + i * 4, v, true)); o += 16; put(raw); }
  return out;
}

export function unpackLandmarkSelect(raw: Uint8Array, nTiles: number): Pick[][] | null {
  const b = raw.byteOffset % 8 ? raw.slice() : raw, headB = 8 + nTiles * 8;
  if (b.byteLength < headB) return null;
  const u = new Uint32Array(b.buffer, b.byteOffset, headB / 4);
  if (u[0] !== 0x314b4d4c || u[1] !== nTiles) return null;
  let n = 0;
  for (let t = 0; t < nTiles; t++) n += u[3 + t * 2];
  const ringAt = headB + n * REC * 8;
  if (b.byteLength < ringAt) return null;
  const r = new Float64Array(b.buffer, b.byteOffset + headB, n * REC);
  let pts = 0;
  for (let i = 0; i < n; i++) pts += r[i * REC + 15];
  if (b.byteLength < ringAt + pts * 16) return null;
  const ring = new Float64Array(b.buffer, b.byteOffset + ringAt, pts * 2), words = strFromU8(b.subarray(ringAt + pts * 16)).split('\x1e');
  if (words.length !== n + 1) return null;
  const num = (v: number, s: string) => (Number.isNaN(v) ? s || undefined : String(v));
  let i = 0, q = 0;
  return Array.from({ length: nTiles }, (_, t) => Array.from({ length: u[3 + t * 2] }, () => {
    const o = i * REC, [shape, roofH, roofD, orient, cls] = words[i++].split('\x1f'), g: FarBuildingCandidate['ring'] = [];
    for (let k = r[o + 15]; k > 0; k--, q += 2) g.push({ lat: ring[q], lon: ring[q + 1] });
    return {
      distM: r[o + 5], azDeg: r[o + 6], visibleDeg: r[o + 4],
      item: {
        lat: r[o], lon: r[o + 1], heightM: r[o + 2], minHeightM: r[o + 3], halfWidthM: r[o + 7], majorHalfM: r[o + 8], axisE: r[o + 9], axisS: r[o + 10], areaM2: r[o + 11], isComplexShape: r[o + 12] === 1,
        roofShape: shape || undefined, roofHeight: num(r[o + 13], roofH), roofDirection: num(r[o + 14], roofD), roofOrientation: orient || undefined, bClass: cls || undefined, ring: g,
      },
    };
  }));
}

/** C++ 핵이 없을 때, 그리고 비교 검사의 기준 */
export function selectLandmarksJs(profile: HorizonProfile, sample: HeightSampler, lat: number, lon: number, tc: TileCoord, raw: Uint8Array, promoteM: number): Pick[] {
  const layer = decodeMvtTile(raw, new Set(['building'])).building;
  return layer ? selectVisibleFar(profile, sample, lat, lon, candidatesFromLayer(tc, layer)).filter((p) => standsOut(p, promoteM)) : [];
}

export interface TallLandmarkArgs { lat: number; lon: number; eyeM: number; sample: HeightSampler; /** 복잡한 건물을 세우는 거리(m) */ promoteM: number; signal?: AbortSignal }

/** 초고층 타일을 받아 세울 건물만 돌려줍니다. `complete` = 계획한 타일을 모두 읽음(아니면 저장해 두면 안 됨) */
export async function loadTallLandmarks({ lat, lon, eyeM, sample, promoteM, signal }: TallLandmarkArgs): Promise<{ tiles: Map<string, FarTileData>; complete: boolean }> {
  const tiles = new Map<string, FarTileData>();
  // 지역 목록이 늦게 오면 첫 방문과 다음 방문의 타일이 달라지므로 먼저 기다립니다.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const index = await Promise.race([loadRegionalLandmarks(), new Promise<boolean>((r) => { timer = setTimeout(() => r(false), INDEX_WAIT_MS); })]);
  clearTimeout(timer);
  const profile = await buildHorizonProfileOffThread(sample, eyeM);
  if (signal?.aborted) return { tiles, complete: false };
  const plan = planTallLandmarkTiles(profile, sample, lat, lon), got: Array<{ tc: TileCoord; raw: Uint8Array }> = [];
  let next = 0;
  const read = async (tc: TileCoord) => {
    const ctl = new AbortController(), stop = () => ctl.abort(), t = setTimeout(stop, TILE_TIMEOUT_MS);
    signal?.addEventListener('abort', stop, { once: true });
    try { return await fetchMvtTileRaw(tc, { signal: ctl.signal, cache: false }); } finally { clearTimeout(t); signal?.removeEventListener('abort', stop); }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let tc = plan[next++]; tc && !signal?.aborted; tc = plan[next++]) {
      const raw = (await read(tc).catch(() => null)) ?? (signal?.aborted ? null : await read(tc).catch(() => null));
      if (raw) got.push({ tc, raw });
    }
  }));
  if (signal?.aborted) return { tiles, complete: false };
  got.sort((a, b) => plan.indexOf(a.tc) - plan.indexOf(b.tc));
  const dem = (sample as HeightSamplerWithNative).__demNative;
  const made = got.length && dem && (dem.fine || dem.far) ? await nativeSelectLandmarks(() => packLandmarkSelect(profile, dem, lat, lon, got, promoteM)) : null, picks = made && unpackLandmarkSelect(made, got.length);
  for (let i = 0; i < got.length && !signal?.aborted; i++) {
    const { tc, raw } = got[i], key = `${tc.z}/${tc.x}/${tc.y}`;
    if (!picks) await new Promise((r) => setTimeout(r, 0));
    tiles.set(key, { key, picks: picks ? picks[i] : selectLandmarksJs(profile, sample, lat, lon, tc, raw, promoteM), bytes: raw.length });
  }
  return { tiles, complete: index && got.length === plan.length && !signal?.aborted };
}
