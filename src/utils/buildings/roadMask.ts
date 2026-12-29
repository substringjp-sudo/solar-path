/**
 * roadMask.ts — 도로망 그래프에서 나온 CPU 쪽 지도. 화면에 칠하지 않고 나무 · 숲 · 신호등 자리 고르기와 불빛 지도 손질에만 씁니다.
 */
import type { BridgeSet, BridgeMvtLoader } from './bridgeDecks';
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

/** 땅속으로 내려가는 지하차도 어귀: 그 자리의 땅을 뚫음(G = 255). */
async function cutUnderpasses(pave: PaveMap, lat: number, lon: number, mvt: BridgeMvtLoader): Promise<void> {
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  await Promise.all(mvt.tileListForRadius(lat, lon, pave.halfM + 100, 13).map(async (tc) => {
    const raw = await fetchCustomRoadsTile(tc.z, tc.x, tc.y).catch(() => null), rdn = raw ? decodeRdn1Tile(raw) : null;
    for (const e of rdn?.edges ?? []) {
      if (e.tunnel || !e.bakedDeck || e.layer >= 0 || e.pts.length < 2) continue;
      const m = e.pts.length, portalFirst = (e.pts[0][2] ?? 0) < (e.pts[m - 1][2] ?? 0), at = (k: number) => [(e.pts[k][1] - lon) * mLon, -(e.pts[k][0] - lat) * mLat] as const;
      for (let k = 1; k < m; k++) {
        const f = (k - 0.5) / (m - 1);
        if ((portalFirst ? 1 - f : f) < 0.12) continue;
        eachCell(pave.size, pave.halfM, ...at(k - 1), ...at(k), e.widthM * 0.5 + 0.5, (o) => {
          pave.data[2 * o] = 0; pave.data[2 * o + 1] = 255;
          if (pave.lamp) pave.lamp[o] = 0;
        });
      }
    }
  }));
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
