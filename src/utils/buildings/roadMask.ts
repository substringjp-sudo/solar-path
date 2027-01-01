/**
 * roadMask.ts — 도로망 그래프에서 나온 CPU 쪽 지도. 화면에 칠하지 않고 나무 · 숲 · 신호등 자리 고르기와 불빛 지도 손질에만 씁니다.
 */
import { DECK_LIFT_M, underpassDepths, type BridgeSet, type BridgeMvtLoader } from './bridgeDecks';
import { PIT_MARGIN_M, PIT_MAX, PIT_VEC4S, type PitList } from './roadPits';
import { fetchCustomRoadsTile } from '../geo/geoTileRouter';
import { decodeRoadTile } from '../terrain/roadTilePack';
import { rasterRoadMasksNative } from './roadMeshNative';

/** 차도까지의 거리 지도(칸마다 1 바이트): 128 = 차도 가장자리, 255 쪽 = 안쪽. */
export interface RoadMask { size: number; halfM: number; data: Uint8Array }
interface PaveMap { data: Uint8Array; size: number; halfM: number; lamp?: Uint8Array; pits?: PitList }
interface MaskLike { size?: number; halfM?: number; pave?: PaveMap; waterHi?: { data: Uint8Array; size: number; halfM: number } }

/** 선분 둘레 r 안의 칸마다 부름: (칸 번호, 선분까지 거리, 선분 위 비율) */
function eachCell(size: number, halfM: number, ax: number, az: number, bx: number, bz: number, r: number, f: (o: number, d: number, t: number) => void): void {
  const cell = (2 * halfM) / size, ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez, r2 = r * r;
  const lo = (v: number) => Math.max(0, Math.floor((v - r + halfM) / cell)), hi = (v: number) => Math.min(size - 1, Math.floor((v + r + halfM) / cell));
  for (let j = lo(Math.min(az, bz)); j <= hi(Math.max(az, bz)); j++) {
    const z = (j + 0.5) * cell - halfM - az;
    for (let i = lo(Math.min(ax, bx)); i <= hi(Math.max(ax, bx)); i++) {
      const x = (i + 0.5) * cell - halfM - ax, t = l2 > 1e-6 ? Math.min(1, Math.max(0, (x * ex + z * ez) / l2)) : 0;
      const dx = x - ex * t, dz = z - ez * t, d2 = dx * dx + dz * dz;
      if (d2 <= r2) f(j * size + i, Math.sqrt(d2), t);
    }
  }
}

/** @param sdfHalfPx 가장자리에서 값이 0 ~ 255 로 변하는 반폭(칸) */
export function rasterRoadMask(edges: BridgeSet['groundEdges'], size: number, halfM: number, sdfHalfPx: number): RoadMask {
  const data = new Uint8Array(size * size), span = (4 * sdfHalfPx * halfM) / size;
  let half = 0;
  const put = (o: number, d: number) => {
    const v = Math.max(0, Math.min(255, Math.round((0.5 + (half - d) / span) * 255)));
    if (v > data[o]) data[o] = v;
  };
  for (const e of edges) {
    half = e.widthM * 0.5;
    for (let k = 1; k < e.pts.length; k++) eachCell(size, halfM, e.pts[k - 1].x, e.pts[k - 1].z, e.pts[k].x, e.pts[k].z, half + span / 2, put);
  }
  return { size, halfM, data };
}

/** 상판 밑 물 위에 남은 가로등 빛 웅덩이를 지웁니다(밑을 지나는 땅 위 도로와 다리 어귀는 그대로). */
const END_KEEP_M = 14;
function clearLampsUnderDecks(lamp: Uint8Array, mask: MaskLike, set: BridgeSet): void {
  const { size, halfM } = mask.pave!, wet = mask.waterHi?.size === size ? mask.waterHi.data : null, cell = (2 * halfM) / size;
  for (const d of set.decks) {
    if (d.depressed || (d.layer ?? 0) < 0) continue;
    const len = d.pts.map((p, k) => (k > 0 ? Math.hypot(p.x - d.pts[k - 1].x, p.z - d.pts[k - 1].z) : 0)), total = len.reduce((a, b) => a + b, 0);
    let from = 0;
    for (let k = 1; k < d.pts.length; k++) {
      const l = len[k], s0 = from;
      from += l;
      eachCell(size, halfM, d.pts[k - 1].x, d.pts[k - 1].z, d.pts[k].x, d.pts[k].z, d.widthM * 0.5 + 9, (o, _, t) => {
        if (lamp[o] === 0) return;
        const s = s0 + l * t, x = ((o % size) + 0.5) * cell - halfM, z = (Math.floor(o / size) + 0.5) * cell - halfM;
        if (!((wet?.[o] ?? 0) >= 96) && (Math.min(s, total - s) < END_KEEP_M || set.groundRoad(x, z))) return;
        lamp[o] = 0;
      });
    }
  }
}

/**
 * 지도 G 에 적는 값. PIT_NEAR = 구덩이 둘레 표시: 셰이더가 목록을 보게 하되(PIT_GATE 위) 아스팔트로 칠해지지는 않는 값(0.46 아래).
 * PIT_IN = 목록에 못 든 먼 구덩이의 안쪽.
 */
const PIT_NEAR = 104, PIT_IN = 255;

const segDist = (px: number, pz: number, a: readonly number[], b: readonly number[]): number => {
  const ex = b[0] - a[0], ez = b[1] - a[1], l2 = ex * ex + ez * ez, t = l2 > 1e-9 ? Math.min(1, Math.max(0, ((px - a[0]) * ex + (pz - a[1]) * ez) / l2)) : 0;
  return Math.hypot(px - a[0] - ex * t, pz - a[1] - ez * t);
};
/** 거의 곧은 점을 뺌(벗어남 tol 아래) */
function straighten(p: (readonly number[])[], tol: number): (readonly number[])[] {
  let far = 0, at = 0;
  for (let k = 1; k < p.length - 1; k++) { const d = segDist(p[k][0], p[k][1], p[0], p[p.length - 1]); if (d > far) { far = d; at = k; } }
  return far <= tol ? [p[0], p[p.length - 1]] : [...straighten(p.slice(0, at + 1), tol).slice(0, -1), ...straighten(p.slice(at), tol)];
}

/**
 * 땅속으로 내려가는 지하차도 어귀의 땅을 뚫습니다. 지도 한 칸(약 8 m)이 차도 폭과 비슷해 지도만으로는 경계를 못 그리므로,
 * 지도에는 "가까이 있음"만 적고 정확한 모양은 선분 목록으로 넘깁니다(셰이더는 표시가 있는 곳에서만 목록을 봄).
 */
async function cutUnderpasses(pave: PaveMap, lat: number, lon: number, mvt: BridgeMvtLoader): Promise<PitList> {
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const { size, halfM } = pave, cell = (2 * halfM) / size;
  const segs: { a: readonly number[]; b: readonly number[]; half: number; ends: number; d: number }[] = [];
  await Promise.all(mvt.tileListForRadius(lat, lon, halfM + 100, 13).map(async (tc) => {
    const raw = await fetchCustomRoadsTile(tc.z, tc.x, tc.y).catch(() => null), rdn = raw ? decodeRoadTile(raw) : null;
    for (const e of rdn?.edges ?? []) {
      if (e.tunnel || !e.bakedDeck || e.layer >= 0 || e.pts.length < 2) continue;
      const p = e.pts.map((q) => [(q[1] - lon) * mLon, -(q[0] - lat) * mLat] as const), along = [0], half = e.widthM * 0.5;
      for (let k = 1; k < p.length; k++) along.push(along[k - 1] + Math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]));
      const depth = underpassDepths(e.lifts ?? [], along, e.pts.map((q) => q[2]));
      const sunk = (k: number) => k < p.length && Math.max(depth[k - 1], depth[k]) >= DECK_LIFT_M;   // 이보다 얕으면 바닥이 아직 땅 위에 있음
      for (let k = 1; k < p.length; k++) {
        if (!sunk(k)) continue;
        let to = k;
        while (sunk(to + 1)) to++;
        const line = straighten(p.slice(k - 1, to + 1), 0.15);
        for (let i = 1; i < line.length; i++) {
          segs.push({ a: line[i - 1], b: line[i], half, ends: (i === 1 ? 64 : 0) + (i === line.length - 1 ? 128 : 0), d: segDist(0, 0, line[i - 1], line[i]) });
        }
        k = to;
      }
    }
  }));
  segs.sort((x, y) => x.d - y.d);
  segs.forEach((s, i) => eachCell(size, halfM, s.a[0], s.a[1], s.b[0], s.b[1], s.half + 1.5 * cell, (o, d) => {
    const inside = d < s.half, v = inside && i >= PIT_MAX ? PIT_IN : PIT_NEAR;
    if (pave.data[2 * o + 1] < v) pave.data[2 * o + 1] = v;
    if (inside && pave.lamp) pave.lamp[o] = 0;
  }));
  const vec4s = new Float32Array(PIT_VEC4S * 4);
  segs.slice(0, PIT_MAX).forEach((s, i) => {
    vec4s.set([s.a[0], s.a[1], s.b[0], s.b[1]], i * 4);
    vec4s[PIT_MAX * 4 + i] = s.half + PIT_MARGIN_M + s.ends;
  });
  return { vec4s, reachM: segs.length > PIT_MAX ? Math.max(0, segs[PIT_MAX].d - 20) : 1e6 };
}

/** 도시 지도에 도로망 그래프에서 나온 것(차도 지도 · 지하차도 구멍 · 상판 밑 불빛)을 더합니다. */
export async function applyRoadGraph<T extends MaskLike>(mask: T, set: BridgeSet, lat: number, lon: number, mvt: BridgeMvtLoader, sdfHalfPx: number): Promise<T & { roadMask?: RoadMask; roadWide?: RoadMask }> {
  if (!mask.pave || mask.pave.size <= 0) return mask;
  const pave: PaveMap = { ...mask.pave, data: new Uint8Array(mask.pave.data), lamp: mask.pave.lamp && new Uint8Array(mask.pave.lamp) };
  for (let i = 1; i < pave.data.length; i += 2) if (pave.data[i] > 204) pave.data[i] = 204;   // 255 는 구멍 표시로만
  if (pave.lamp) clearLampsUnderDecks(pave.lamp, { ...mask, pave }, set);
  pave.pits = await cutUnderpasses(pave, lat, lon, mvt);
  const specs = [{ size: pave.size, halfM: pave.halfM, sdfHalfPx }];
  if (mask.size && mask.halfM) specs.push({ size: mask.size, halfM: mask.halfM, sdfHalfPx: 1 });
  const data = await rasterRoadMasksNative(set.groundEdges, specs);
  const [roadMask, roadWide] = specs.map((s, i): RoadMask => (data ? { size: s.size, halfM: s.halfM, data: data[i] } : rasterRoadMask(set.groundEdges, s.size, s.halfM, s.sdfHalfPx)));
  return { ...mask, pave, roadMask, roadWide };
}
