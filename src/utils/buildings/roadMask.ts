/**
 * roadMask.ts — 도로망 그래프에서 나온 CPU 쪽 지도. 화면에 칠하지 않고 나무 · 숲 · 신호등 자리 고르기와 불빛 지도 손질에만 씁니다.
 */
import { DECK_LIFT_M, underpassDepths, type BridgeSet, type BridgeMvtLoader } from './bridgeDecks';
import { fetchCustomRoadsTile } from '../geo/geoTileRouter';
import { decodeRdn1Tile } from '../terrain/rdn1TileCodec';

/** 차도까지의 거리 지도(칸마다 1 바이트): 128 = 차도 가장자리, 255 쪽 = 안쪽. */
export interface RoadMask { size: number; halfM: number; data: Uint8Array }
interface PaveMap { data: Uint8Array; size: number; halfM: number; lamp?: Uint8Array }
interface MaskLike { size?: number; halfM?: number; pave?: PaveMap; waterHi?: { data: Uint8Array; size: number; halfM: number } }

/** 선분 둘레 r 안의 칸마다 부름: (칸 번호, 선분까지 거리, 선분 위 비율) */
function eachCell(size: number, halfM: number, ax: number, az: number, bx: number, bz: number, r: number, f: (o: number, d: number, t: number) => void): void {
  const cell = (2 * halfM) / size, ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez;
  const lo = (v: number) => Math.max(0, Math.floor((v - r + halfM) / cell)), hi = (v: number) => Math.min(size - 1, Math.floor((v + r + halfM) / cell));
  for (let j = lo(Math.min(az, bz)); j <= hi(Math.max(az, bz)); j++) {
    const z = (j + 0.5) * cell - halfM - az;
    for (let i = lo(Math.min(ax, bx)); i <= hi(Math.max(ax, bx)); i++) {
      const x = (i + 0.5) * cell - halfM - ax, t = l2 > 1e-6 ? Math.min(1, Math.max(0, (x * ex + z * ez) / l2)) : 0;
      const d = Math.hypot(x - ex * t, z - ez * t);
      if (d <= r) f(j * size + i, d, t);
    }
  }
}

/** @param sdfHalfPx 가장자리에서 값이 0 ~ 255 로 변하는 반폭(칸) */
export function rasterRoadMask(edges: BridgeSet['groundEdges'], size: number, halfM: number, sdfHalfPx: number): RoadMask {
  const data = new Uint8Array(size * size), span = (4 * sdfHalfPx * halfM) / size;
  for (const e of edges) {
    const half = e.widthM * 0.5;
    for (let k = 1; k < e.pts.length; k++) {
      eachCell(size, halfM, e.pts[k - 1].x, e.pts[k - 1].z, e.pts[k].x, e.pts[k].z, half + span / 2, (o, d) => {
        const v = Math.max(0, Math.min(255, Math.round((0.5 + (half - d) / span) * 255)));
        if (v > data[o]) data[o] = v;
      });
    }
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

/** 구멍 경계의 값(셰이더의 pave.g > 0.90)과 구멍이 노면 밖으로 나가는 폭(옹벽 두께 안) */
const HOLE_EDGE = 229.5, HOLE_MARGIN_M = 0.3;

/**
 * 땅속으로 내려가는 지하차도 어귀: 그 자리의 땅을 뚫음(G 가 HOLE_EDGE 넘으면 구멍).
 * 칸이 3 m 라 안팎만 적으면 경계가 뭉개지므로 경계까지의 거리를 적어, 보간된 값이 노면 가장자리에서 정확히 HOLE_EDGE 가 되게 합니다.
 */
async function cutUnderpasses(pave: PaveMap, lat: number, lon: number, mvt: BridgeMvtLoader): Promise<void> {
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const { size, halfM } = pave, cell = (2 * halfM) / size, hole = new Map<number, number>();
  await Promise.all(mvt.tileListForRadius(lat, lon, halfM + 100, 13).map(async (tc) => {
    const raw = await fetchCustomRoadsTile(tc.z, tc.x, tc.y).catch(() => null), rdn = raw ? decodeRdn1Tile(raw) : null;
    for (const e of rdn?.edges ?? []) {
      if (e.tunnel || !e.bakedDeck || e.layer >= 0 || e.pts.length < 2) continue;
      const p = e.pts.map((q) => [(q[1] - lon) * mLon, -(q[0] - lat) * mLat] as const), along = [0];
      for (let k = 1; k < p.length; k++) along.push(along[k - 1] + Math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]));
      const depth = underpassDepths(e.lifts ?? [], along, e.pts.map((q) => q[2]));
      const sunk = (k: number) => k >= 1 && k < p.length && Math.max(depth[k - 1], depth[k]) >= DECK_LIFT_M;   // 이보다 얕으면 바닥이 아직 땅 위에 있음
      for (let k = 1; k < p.length; k++) {
        const [ax, az] = p[k - 1], l = along[k] - along[k - 1];
        if (!sunk(k) || l < 0.05) continue;
        const ux = (p[k][0] - ax) / l, uz = (p[k][1] - az) / l;
        eachCell(size, halfM, ...p[k - 1], ...p[k], e.widthM * 0.5 + 2 * cell, (o) => {
          const x = ((o % size) + 0.5) * cell - halfM - ax, z = (Math.floor(o / size) + 0.5) * cell - halfM - az;
          const s = x * ux + z * uz, over = Math.max(-s, s - l), lat0 = Math.abs(x * uz - z * ux);
          // 이어지는 마디 쪽은 둥글게, 구멍이 끝나는 쪽은 반듯하게
          const open = over > 0 && sunk(s < 0 ? k - 1 : k + 1);
          const out = open ? Math.hypot(lat0, over) - e.widthM * 0.5 : Math.max(lat0 - e.widthM * 0.5, over);
          const v = Math.min(255, HOLE_EDGE + ((HOLE_MARGIN_M - out) * 24) / cell);
          if (v > 204 && v > (hole.get(o) ?? 0)) hole.set(o, v);
        });
      }
    }
  }));
  for (const [o, v] of hole) {
    pave.data[2 * o] = 0; pave.data[2 * o + 1] = Math.round(v);
    if (v > HOLE_EDGE && pave.lamp) pave.lamp[o] = 0;
  }
}

/** 도시 지도에 도로망 그래프에서 나온 것(차도 지도 · 지하차도 구멍 · 상판 밑 불빛)을 더합니다. */
export async function applyRoadGraph<T extends MaskLike>(mask: T, set: BridgeSet, lat: number, lon: number, mvt: BridgeMvtLoader, sdfHalfPx: number): Promise<T & { roadMask?: RoadMask; roadWide?: RoadMask }> {
  if (!mask.pave || mask.pave.size <= 0) return mask;
  const pave: PaveMap = { ...mask.pave, data: new Uint8Array(mask.pave.data), lamp: mask.pave.lamp && new Uint8Array(mask.pave.lamp) };
  for (let i = 1; i < pave.data.length; i += 2) if (pave.data[i] > 204) pave.data[i] = 204;   // 255 는 구멍 표시로만
  if (pave.lamp) clearLampsUnderDecks(pave.lamp, { ...mask, pave }, set);
  await cutUnderpasses(pave, lat, lon, mvt);
  return {
    ...mask, pave,
    roadMask: rasterRoadMask(set.groundEdges, pave.size, pave.halfM, sdfHalfPx),
    roadWide: mask.size && mask.halfM ? rasterRoadMask(set.groundEdges, mask.size, mask.halfM, 1) : undefined,
  };
}
