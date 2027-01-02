/**
 * farLodLoad.ts — 거리별 3단계 먼 건물(FAR2) 받기 · 고르기.
 *
 * z12 한 장을 바탕으로, 낮은 건물이 낱채로 뽑힐 수 있는 거리 안에서만 z13 · z14 를 더 받습니다. 더 받은 자리는 바탕의 묶음 칸을 쓰지 않습니다.
 * 풀기와 고르기는 C++ 별도 스레드(far_select_bake.h)가 하고, 아래 `selectFar2` 는 핵이 없을 때의 JS 짝입니다.
 * 고르는 규칙(보이는 각 · 부피 · 묶음 칸)은 farBuildings.ts 의 것을 그대로 씁니다. 묶음 칸의 격자만 관측자 기준이 아니라 지도 타일 기준입니다
 * — 구워 둔 칸과 낱채에서 탈락한 건물이 같은 칸에 합쳐지게.
 */
import type { HeightSampler } from '../terrain/demPick';
import type { HeightSamplerWithNative } from '../terrain/demSampler';
import { effectiveRadiusM } from '../earth';
import { normAz, type HorizonProfile } from '../terrain/horizon';
import { MAX_RENDER_HEIGHT_M, type TileCoord } from './mvtTiles';
import {
  FAR_CLUSTER_RINGS, FAR_INNER_M, FAR_LANDMARK_VOLUME_M3, FAR_MIN_VOLUME_HEIGHT_M, FAR_MAX_TILES, FAR_OUTER_M,
  farPickScore, finalizeClusterCells, lonLatToEastSouth, planFarTiles, visibleAngleDeg,
  type ClusterCellAccum, type FarPick, type FarTilePlan,
} from './farBuildings';
import type { FarBuildingCandidate, FarLoadArgs, FarLoadResult, FarTileData } from './farBuildingsLoad';
import { decodeFar2Tile, FAR2_FLAG_COMPLEX, type Far2Tile } from './far2TileCodec';
import { fetchCustomFarLodTile } from '../geo/geoTileRouter';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';
import { packPicks, PICK_REC } from './farPickPack';
import { nativeGunzipAsync, nativeSelectFarBuildings } from '../../../modules/native-bake';
import { perfBegin, perfEnd } from '../perf/appPerf';

const RAD = Math.PI / 180;
const BASE_Z = 12;
/** 단계마다 낱채로 두는 가장 낮은 높이(m) — 굽기(CUT_M)와 같은 값. 이보다 낮은 것은 한 단계 아래 타일에 있음 */
const CUT_M = { 12: 11, 13: 6 } as const;
/** 거리 구간(FAR_CLUSTER_RINGS)마다의 묶음 칸: 지도 z 와 한 변의 칸 수(굽기 CELLS). 위도 35°에서 41 · 83 · 142 m */
const RING_GRID = [{ z: 14, n: 48 }, { z: 13, n: 48 }, { z: 12, n: 56 }] as const;
const FETCH_CONCURRENCY = 8;
/** 이만큼 모이면 먼저 고름 — 부르는 쪽이 12장에서 한 번 먼저 그림 */
const FIRST_BATCH = 12;
/** 받은 타일을 붙드는 한도(바이트, 압축 그대로). 자리를 조금 옮기면 다시 받지 않고 고르기만 새로 */
const HELD_MAX_BYTES = 24e6;

const keyOf = (z: number, x: number, y: number) => `${z}/${x}/${y}`;
/** 그 높이의 건물이 보이는 각 minDeg 로 보일 수 있는 가장 먼 거리(m). 묶음 칸 구간의 끝보다 짧지 않게 */
export function detailReachM(cutM: number, minDeg: number, ringEndM: number): number {
  return Math.max(ringEndM, cutM / Math.tan(Math.max(0.02, minDeg) * RAD));
}

const lonOf = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOf = (y: number, z: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) / RAD;

/** 타일 안 자리(0~1) → 관측자 기준 동 · 남(m). 세로는 64 토막으로 나눠 곧게 이음(z12 에서 어긋남 1 cm 미만) */
function projector(t: Far2Tile, lat0: number, lon0: number) {
  const STEPS = 64, [e0] = lonLatToEastSouth(lat0, lon0, lat0, lonOf(t.x, t.z)), [e1] = lonLatToEastSouth(lat0, lon0, lat0, lonOf(t.x + 1, t.z));
  const south = new Float64Array(STEPS + 2);
  for (let i = 0; i <= STEPS + 1; i++) south[i] = lonLatToEastSouth(lat0, lon0, latOf(t.y + i / STEPS, t.z), lon0)[1];
  return {
    e: (fx: number) => e0 + (e1 - e0) * fx,
    s: (fy: number) => { const v = fy * STEPS, k = Math.min(STEPS, Math.max(0, Math.floor(v))); return south[k] + (south[k + 1] - south[k]) * (v - k); },
  };
}

export interface Far2Family { base: Far2Tile; detail: Far2Tile[] }
export interface Far2SelectOpts { innerM?: number; outerM: number; minVisibleDeg: number }

/** z12 한 장과 그 안의 자세한 타일에서 낱채로 뽑을 건물 + 묶음 칸 */
export function selectFar2(
  profile: HorizonProfile, sample: HeightSampler, lat0: number, lon0: number, f: Far2Family, opts: Far2SelectOpts,
): Array<FarPick<FarBuildingCandidate>> {
  const innerM = opts.innerM ?? FAR_INNER_M, { outerM, minVisibleDeg: minVis } = opts;
  const have = new Set(f.detail.map((t) => keyOf(t.z, t.x, t.y)));
  const picks: Array<FarPick<FarBuildingCandidate> & { score: number }> = [];
  const cells = new Map<string, ClusterCellAccum>();
  const mPerDegLat = 111320, mPerDegLon = 111320 * Math.cos(lat0 * RAD);
  const cellAt = (ring: number, gx: number, gy: number): ClusterCellAccum => {
    const key = `${ring}:${gx}:${gy}`;
    let c = cells.get(key);
    if (!c) {
      const g = RING_GRID[ring], [ox, oz] = lonLatToEastSouth(lat0, lon0, latOf(gy / g.n, g.z), lonOf(gx / g.n, g.z));
      c = { ringIdx: ring, key, ox, oz, count: 0, sumArea: 0, sumH: 0, maxH: 0, sumMinH: 0, sumDE: 0, sumDS: 0, sumDE2: 0, sumDS2: 0, sumDEDS: 0, sumVis: 0, maxVis: -Infinity };
      cells.set(key, c);
    }
    return c;
  };
  const add = (c: ClusterCellAccum, e: number, s: number, area: number, n: number, h: number, top: number, minH: number, v: number, vee = 0, vss = 0, ves = 0) => {
    const de = e - c.ox, ds = s - c.oz;
    c.count += n; c.sumArea += area; c.sumH += h * area; c.sumMinH += minH * area;
    if (top > c.maxH) c.maxH = top;
    c.sumDE += de * area; c.sumDS += ds * area;
    c.sumDE2 += (de * de + vee) * area; c.sumDS2 += (ds * ds + vss) * area; c.sumDEDS += (de * ds + ves) * area;
    c.sumVis += v * n;
    if (v > c.maxVis) c.maxVis = v;
  };

  // 묶음 칸 하나를 바탕(z12 → 2, z13 → 1)에서 쓸지: 그 자리의 더 자세한 타일이 없거나, 칸이 자세히 볼 거리 밖일 때
  const reach = [0, detailReachM(CUT_M[13], minVis, FAR_CLUSTER_RINGS[0].maxDistM), detailReachM(CUT_M[12], minVis, FAR_CLUSTER_RINGS[1].maxDistM)];
  const coarse = [new Map<number, boolean>(), new Map<number, boolean>(), new Map<number, boolean>()];
  const usesCell = (ring: 1 | 2, gx: number, gy: number): boolean => {
    const G = RING_GRID[ring], key = gx * 2 ** 26 + gy;
    let u = coarse[ring].get(key);
    if (u === undefined) {
      const X = (gx + 0.5) / G.n, Y = (gy + 0.5) / G.n;
      const [e, s] = lonLatToEastSouth(lat0, lon0, latOf(Y, G.z), lonOf(X, G.z));
      u = e * e + s * s > reach[ring] * reach[ring] || !have.has(keyOf(G.z + 1, Math.floor(X * 2), Math.floor(Y * 2)));
      coarse[ring].set(key, u);
    }
    return u;
  };
  const g1 = 2 ** RING_GRID[1].z * RING_GRID[1].n, g2 = 2 ** RING_GRID[2].z * RING_GRID[2].n;

  for (const t of [f.base, ...f.detail]) {
    const at = projector(t, lat0, lon0), size = 1 / 2 ** t.z;
    for (let i = 0; i < t.count; i++) {
      const X = (t.x + t.fx[i]) * size, Y = (t.y + t.fy[i]) * size;
      const far = usesCell(2, Math.floor(X * g2), Math.floor(Y * g2));
      // 낮은 건물은 묶음 칸을 쓰는 자리에서 그 칸에 이미 들어 있음
      if (t.z > BASE_Z && (far || (t.z === 14 && usesCell(1, Math.floor(X * g1), Math.floor(Y * g1))))) continue;
      const e = at.e(t.fx[i]), s = at.s(t.fy[i]), d = Math.sqrt(e * e + s * s);
      if (d < innerM || d > outerM) continue;
      const g = sample(e, s);
      if (g == null) continue;
      const az = normAz(Math.atan2(e, -s) / RAD), h = t.heightM[i], v = visibleAngleDeg(profile, az, d, g, h);
      const area = t.areaM2[i], major = t.majorHalfM[i], complex = (t.flags[i] & FAR2_FLAG_COMPLEX) !== 0;
      const score = farPickScore(v, d, minVis, h, area, major, complex);
      if (score > -Infinity) {
        picks.push({
          item: {
            lat: lat0 - s / mPerDegLat, lon: lon0 + e / mPerDegLon, heightM: h, minHeightM: t.minHeightM?.[i] ?? 0, ring: [], areaM2: area,
            halfWidthM: t.halfWidthM[i], majorHalfM: major, axisE: Math.cos(t.axisRad[i]), axisS: Math.sin(t.axisRad[i]), isComplexShape: complex, isCluster: false,
          },
          distM: d, azDeg: az, visibleDeg: v, score,
        });
      } else if (v > 0) {
        const ring = d <= FAR_CLUSTER_RINGS[0].maxDistM ? 0 : far ? 2 : 1;
        const G = RING_GRID[ring], m = 2 ** G.z * G.n;
        add(cellAt(ring, Math.floor(X * m), Math.floor(Y * m)), e, s, Math.max(1, area), 1, h, h, t.minHeightM?.[i] ?? 0, v);
      }
    }
    const n = t.gridN, c = t.cells, ring = t.z === BASE_Z ? 2 : 1;
    if (!c.count) continue;
    const wE = at.e(1 / n) - at.e(0), wS = at.s(1 / n) - at.s(0);
    for (let k = 0; k < c.count; k++) {
      const ix = c.index[k] % n, iy = Math.floor(c.index[k] / n);
      if (!usesCell(ring, t.x * n + ix, t.y * n + iy)) continue;
      if (ring === 1 && usesCell(2, Math.floor((t.x + (ix + 0.5) / n) * size * g2), Math.floor((t.y + (iy + 0.5) / n) * size * g2))) continue;
      const e = at.e((ix + c.cx[k]) / n), s = at.s((iy + c.cy[k]) / n), d = Math.sqrt(e * e + s * s);
      if (d < innerM || d > outerM) continue;
      const g = sample(e, s);
      if (g == null) continue;
      const v = visibleAngleDeg(profile, normAz(Math.atan2(e, -s) / RAD), d, g, c.topM[k]);
      if (v <= 0) continue;
      const se = c.sx[k] * wE, ss = c.sy[k] * wS;
      add(cellAt(ring, t.x * n + ix, t.y * n + iy), e, s, c.areaM2[k], c.buildings[k], c.heightM[k], c.topM[k], 0, v, se * se, ss * ss, c.r[k] * se * ss);
    }
  }
  picks.sort((a, b) => b.score - a.score);
  const out: Array<FarPick<FarBuildingCandidate>> = picks.map(({ item, distM, azDeg, visibleDeg }) => ({ item, distM, azDeg, visibleDeg }));
  for (const p of finalizeClusterCells<FarBuildingCandidate>(cells, lat0, lon0)) out.push(p);
  return out;
}

function lampLatLon(t: Far2Tile): Float32Array | undefined {
  if (!t.lamps.count) return undefined;
  const out = new Float32Array(t.lamps.count * 2);
  for (let i = 0; i < t.lamps.count; i++) { out[i * 2] = latOf(t.y + t.lamps.fy[i], t.z); out[i * 2 + 1] = lonOf(t.x + t.lamps.fx[i], t.z); }
  return out;
}

/** 어디에서 보든 필요한 자세한 타일의 목록 */
export function planFar2(profile: HorizonProfile, sample: HeightSampler, lat: number, lon: number, args: Pick<FarLoadArgs, 'sector' | 'outerM' | 'minVisibleDeg' | 'pickMinVisibleDeg' | 'keepTile' | 'maxTiles'>): { base: FarTilePlan; detail: Map<string, TileCoord[]> } {
  const common = { sector: args.sector, minVisibleDeg: args.minVisibleDeg, keepTile: args.keepTile };
  const outerM = args.outerM ?? FAR_OUTER_M, pickDeg = args.pickMinVisibleDeg ?? args.minVisibleDeg ?? 0.1;
  const base = planFarTiles(profile, sample, lat, lon, { ...common, zoom: BASE_Z, outerM, maxTiles: args.maxTiles ?? FAR_MAX_TILES });
  const detail = new Map<string, TileCoord[]>();
  for (const [z, cut, ring] of [[13, CUT_M[12], 1], [14, CUT_M[13], 0]] as const) {
    const reach = Math.min(outerM, detailReachM(cut, pickDeg, FAR_CLUSTER_RINGS[ring].maxDistM));
    for (const t of planFarTiles(profile, sample, lat, lon, { ...common, zoom: z, outerM: reach }).tiles) {
      const k = keyOf(BASE_Z, t.x >> (z - BASE_Z), t.y >> (z - BASE_Z)), list = detail.get(k);
      if (list) list.push(t); else detail.set(k, [t]);
    }
  }
  return { base, detail };
}

const HEAD = 48;
/** far_select_bake.h selectFarBuildings 의 입력. 묶음마다 [z12 바탕, 그 안의 자세한 타일…]의 받은 바이트 */
export function packFar2Select(profile: HorizonProfile, dem: NonNullable<HeightSamplerWithNative['__demNative']>, lat0: number, lon0: number, fams: ReadonlyArray<readonly Uint8Array[]>, opts: Far2SelectOpts): Uint8Array {
  const patches = [dem.fine, dem.far].map((p) => (p && p.rgba.byteLength >= p.n * p.n * 4 ? p : null)), cum = profile.cum;
  let size = HEAD * 8 + cum.byteLength + patches.reduce((n, p) => n + (p ? p.n * p.n * 4 : 0), 0);
  for (const f of fams) { size += 4; for (const t of f) size += 4 + ((t.byteLength + 3) & ~3); }
  const out = new Uint8Array(size), h = new Float64Array(out.buffer, 0, HEAD), dv = new DataView(out.buffer);
  h.set([1, lat0, lon0, opts.innerM ?? FAR_INNER_M, opts.outerM, opts.minVisibleDeg, profile.eyeM, profile.nAz, profile.azStepDeg, profile.nDist, profile.distStepM, effectiveRadiusM()]);
  patches.forEach((p, i) => h.set(p ? [p.n, p.spanM, p.obsU, p.obsV] : [0, 1, 0, 0], 12 + i * 4));
  h.set([fams.length, MAX_RENDER_HEIGHT_M, FAR_MIN_VOLUME_HEIGHT_M, FAR_LANDMARK_VOLUME_M3, CUT_M[13], CUT_M[12]], 20);
  FAR_CLUSTER_RINGS.forEach((r, i) => { h.set([r.maxDistM, r.cellSizeM, r.minAreaM2, r.minCount, r.cap], 26 + i * 5); h.set([RING_GRID[i].z, RING_GRID[i].n], 41 + i * 2); });
  let o = HEAD * 8;
  const put = (b: Uint8Array) => { out.set(b, o); o += (b.byteLength + 3) & ~3; };
  put(new Uint8Array(cum.buffer, cum.byteOffset, cum.byteLength));
  for (const p of patches) if (p) put(p.rgba.subarray(0, p.n * p.n * 4));
  for (const f of fams) {
    dv.setUint32(o, f.length, true); o += 4;
    for (const t of f) { dv.setUint32(o, t.byteLength, true); o += 4; put(t); }
  }
  return out;
}

export interface Far2Selected { ok: boolean; bad: number; packed: Float64Array; roadLamps?: Float32Array }
export function unpackFar2Select(raw: Uint8Array, nFam: number): Far2Selected[] | null {
  const b = raw.byteOffset % 8 ? raw.slice() : raw;
  if (b.byteLength < 8 + nFam * 16) return null;
  const u = new Uint32Array(b.buffer, b.byteOffset, 2 + nFam * 4);
  if (u[0] !== 0x314c5346 || u[1] !== nFam) return null;
  const out: Far2Selected[] = [];
  let o = 8 + nFam * 16;
  for (let i = 0; i < nFam; i++) {
    const [ok, bad, n, nl] = u.subarray(2 + i * 4, 6 + i * 4);
    if (o + n * PICK_REC * 8 + nl * 4 > b.byteLength) return null;
    const packed = new Float64Array(b.buffer, b.byteOffset + o, n * PICK_REC); o += packed.byteLength;
    const lamps = new Float32Array(b.buffer, b.byteOffset + o, nl); o += lamps.byteLength;
    out.push({ ok: ok === 1, bad, packed, roadLamps: nl ? lamps : undefined });
  }
  return out;
}

/** C++ 핵이 없을 때: 한 묶음씩 화면 스레드에서 */
async function selectInJs(profile: HorizonProfile, sample: HeightSampler, lat: number, lon: number, fam: readonly Uint8Array[], opts: Far2SelectOpts): Promise<Far2Selected> {
  const tiles = await Promise.all(fam.map(async (raw) => decodeFar2Tile(raw[0] === 0x1f && raw[1] === 0x8b ? ((await nativeGunzipAsync(raw)) ?? raw) : raw)));
  const [base, ...detail] = tiles, bad = tiles.filter((t) => !t).length;
  if (!base) return { ok: false, bad, packed: new Float64Array(0) };
  return { ok: true, bad, packed: packPicks(selectFar2(profile, sample, lat, lon, { base, detail: detail.filter((d): d is Far2Tile => d !== null) }, opts)), roadLamps: lampLatLon(base) };
}

/** 받은 타일(압축 그대로). `raw` null = 그 자리에 없음 */
type Held = { raw: Uint8Array | null; size: number; seq: number };
const held = new Map<string, Held>();
let heldBytes = 0, loadSeq = 0;
function hold(key: string, h: Held): void {
  const old = held.get(key);
  if (old) { heldBytes -= old.size; held.delete(key); }
  for (const [k, e] of held) {
    if (heldBytes + h.size <= HELD_MAX_BYTES) break;
    if (e.seq === h.seq) continue;   // 이번 읽기에서 쓴 것은 밀어내지 않음
    heldBytes -= e.size; held.delete(k);
  }
  if (heldBytes + h.size > HELD_MAX_BYTES) return;
  held.set(key, h); heldBytes += h.size;
}

/** FAR2 로 먼 건물을 받습니다. 한 장도 못 얻으면 `null`(부르는 쪽이 FAR1 · MVT 로 넘어감). */
export async function loadFarLod(
  args: FarLoadArgs, profile: HorizonProfile, tiles: Map<string, FarTileData>, version: string,
  hooks: { waitIfPaused: () => Promise<void>; withTimeout: <T>(fn: (sig: AbortSignal) => Promise<T>, ms: number) => Promise<T> },
): Promise<FarLoadResult | null> {
  const { lat, lon, sample, signal } = args, seq = ++loadSeq;
  const plan = planFar2(profile, sample, lat, lon, args);
  const outerM = args.outerM ?? FAR_OUTER_M, minVisibleDeg = args.pickMinVisibleDeg ?? args.minVisibleDeg ?? 0.1;
  const resKey = (t: TileCoord) => `far2:${keyOf(t.z, t.x, t.y)}`;
  const todo = plan.base.tiles.filter((t) => !tiles.has(resKey(t)));
  const span = perfBegin('원거리:FAR2전체', { total: plan.base.tiles.length, todo: todo.length, hidden: plan.base.hidden });
  let bytes = 0, fetched = 0, failed = 0, gotTiles = 0, selectMs = 0;

  // 동시에 받는 수 제한(타일 묶음과 무관하게)
  let running = 0;
  const waiting: Array<() => void> = [];
  const slot = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (running >= FETCH_CONCURRENCY) await new Promise<void>((r) => waiting.push(r)); else running++;
    try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else running--; }
  };

  /** tile null = 그 자리에 없음. 못 받으면 던짐 */
  const read = async (t: TileCoord): Promise<Uint8Array | null> => {
    const key = `${version}/${keyOf(t.z, t.x, t.y)}`, hit = args.forceRefresh ? undefined : held.get(key);
    if (hit) { hit.seq = seq; return hit.raw; }
    const disk = `far2_${version}_${t.z}_${t.x}_${t.y}`;
    let raw = args.forceRefresh ? null : await readAuxBinaryCache(disk);
    if (!raw?.byteLength) {
      const miss = { failed: false };
      raw = await slot(() => hooks.withTimeout((sig) => fetchCustomFarLodTile(t.z, t.x, t.y, sig, miss), 10000));
      if (!raw?.byteLength) {
        if (miss.failed || signal?.aborted) throw new Error('far2 tile failed');
        hold(key, { raw: null, size: 64, seq });
        return null;
      }
      writeAuxBinaryCache(disk, raw);
      bytes += raw.byteLength;
    }
    gotTiles++;
    hold(key, { raw, size: raw.byteLength + 64, seq });
    return raw;
  };

  if (todo.length) args.onProgress?.({ tilesDone: 0, tilesTotal: todo.length, bytes: 0 });
  // 받기는 모두 미리 걸어 두고(slot 이 순서대로 내보냄), 고르기는 가까운 12묶음 → 나머지 두 번에. 별도 스레드라 화면을 막지 않음
  const batches = [todo.slice(0, FIRST_BATCH), todo.slice(FIRST_BATCH)].filter((b) => b.length);
  const jobs = batches.map((batch) => batch.map((t) => Promise.all([
    read(t).catch(() => { failed++; return null; }),
    // 자세한 타일을 못 받으면 바탕의 묶음 칸이 그 자리를 채움
    ...(plan.detail.get(keyOf(t.z, t.x, t.y)) ?? []).map((d) => read(d).catch(() => { failed++; return null; })),
  ])));
  const dem = (sample as HeightSamplerWithNative).__demNative, opts = { outerM, minVisibleDeg };
  let start = 0;
  for (let b = 0; b < batches.length; b++) {
    const batch = batches[b], end = start + batch.length;
    let got = 0;
    // tilesDone = 골라서 `tiles` 에 넣은 수, tilesReceived = 받은 수(진행 막대)
    for (const j of jobs[b]) void j.then(() => { got++; if (!signal?.aborted && got < batch.length) args.onProgress?.({ tilesDone: start, tilesTotal: todo.length, bytes, tilesReceived: start + got }); });
    const fams = (await Promise.all(jobs[b])).map(([base, ...detail], i) => ({ t: batch[i], raw: base ? [base, ...detail.filter((d): d is Uint8Array => d !== null)] : null }));
    if (signal?.aborted) break;
    const have = fams.filter((f): f is { t: TileCoord; raw: Uint8Array[] } => f.raw !== null);
    const t0 = Date.now(), raw = have.length && dem && (dem.fine || dem.far) ? await nativeSelectFarBuildings(() => packFar2Select(profile, dem, lat, lon, have.map((f) => f.raw), opts)) : null;
    const made = raw && unpackFar2Select(raw, have.length);
    for (let i = 0; i < have.length && !signal?.aborted; i++) {
      if (!made) { await hooks.waitIfPaused(); await new Promise((r) => setTimeout(r, 0)); }
      const { t, raw: src } = have[i], r = made ? made[i] : await selectInJs(profile, sample, lat, lon, src, opts), key = resKey(t);
      failed += r.bad;
      if (!r.ok) continue;
      tiles.set(key, { key, picks: [], packed: r.packed, roadLamps: r.roadLamps, bytes: src[0].byteLength });
      fetched++;
    }
    selectMs += Date.now() - t0;
    if (signal?.aborted) break;
    args.onProgress?.({ tilesDone: start = end, tilesTotal: todo.length, bytes });
  }
  perfEnd(span, { fetched, failed, bytes, got: gotTiles, selectMs });
  // 몇 장만 다시 받다 실패한 것이면 이미 있는 것으로 그림(FAR1 을 통째로 겹쳐 받지 않게)
  if (!fetched && (todo.length === plan.base.tiles.length || !plan.base.tiles.length)) return null;
  return { tiles, plan: plan.base, bytes, fetched, failed, truncated: false };
}
