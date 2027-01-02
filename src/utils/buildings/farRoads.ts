/**
 * farRoads.ts — 먼 거리의 도로: 같은 도로망의 성긴 줌(z11 · z9)을 받아 거리마다 단순해지는 리본으로 만듭니다.
 *
 * | 고리 | 자료 | 남는 도로 | 그리는 것 |
 * | --- | --- | --- | --- |
 * | 0 ~ 1.06 km | z13 그래프 | 모두 | 교차로 · 보도 · 연석 · 차선(`roadSurfaceMesh.ts`) |
 * | ~ 3 km | z13 그래프 | 모두(진입로는 1.8 km 까지) | 보도 + 차도 리본 |
 * | ~ 12 km | z11 | 3차 이상 + 램프 | 차도 리본 |
 * | ~ 30 km | z9 | 간선 이상 | 차도 리본 |
 *
 * 화소보다 가는 길은 넓히지 않고 "화소에서 차지하는 몫"으로 땅색과 섞어(셰이더) 멀수록 저절로 옅어집니다.
 */
import { customRoadsBounds, fetchCoarseRoadsTiles } from '../geo/geoTileRouter';
import { isRailClass } from '../terrain/rdn1TileCodec';
import { decodeRoadTile, roadPackBytes } from '../terrain/roadTilePack';
import { ROAD_RANK, sidewalkOf, type GroundRoadEdge, type RoadXZ } from './roadGraph';
import { circleCuts, ROAD_CODE, ROAD_DRAPE_BASE, ROAD_LAYER, ROAD_NEAR_M, type RoadMeshWriter } from './roadSurfaceMesh';
import { clipToTile, mapDeckLiftM, mvtRailClassAndWidth, type BridgeMvtLoader } from './bridgeDecks';

/** 고리의 바깥 끝(m) */
const RING_Z13_M = 3000, RING_Z11_M = 12000, RING_Z9_M = 30000;
/** 등급별로 완전히 사라지는 거리(m) — 순위(`ROAD_RANK`) 차례 */
const RANK_FAR_M = [1800, 3000, 8000, 12000, 20000, 30000, 30000];
/** 땅에 붙이는 띄움(m): 성긴 지형 격자에 묻히지 않을 만큼 */
const LIFT_M = 0.6;

export interface FarRoadLine {
  pts: RoadXZ[];
  /** 상판: 점마다 땅에서 띄운 높이와 절대 고도(지도만 아는 다리는 고도 대신 ROAD_DRAPE_BASE + mapDeckLiftM) */
  lifts?: number[];
  elevM?: number[];
  widthM: number;
  cls: string;
}
export interface FarRoadSet {
  z11: FarRoadLine[];
  z9: FarRoadLine[];
  /** 작게 싼 타일(RDC1): 풀지 않고 C++ 에 넘김. 핵이 없으면 `withTileLines` 로 풉니다 */
  tiles: { z: number; bytes: Uint8Array }[];
}

const RINGS = [
  { z: 11, reach: RING_Z11_M, inner: RING_Z13_M, minRank: ROAD_RANK.tertiary },
  { z: 9, reach: RING_Z9_M, inner: RING_Z11_M, minRank: ROAD_RANK.primary },
] as const;

/** 자체 도로망 타일에서 그 고리에 그리는 길만(C++ readFarTile 과 같은 거르기) */
function linesOfTile(raw: Uint8Array, minRank: number, lat: number, lon: number): FarRoadLine[] {
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)), lines: FarRoadLine[] = [];
  for (const e of decodeRoadTile(raw)?.edges ?? []) {
    if (e.tunnel || (ROAD_RANK[e.cls] ?? 0) < minRank || (e.bakedDeck && e.layer < 0)) continue;
    const deck = e.bakedDeck && e.lifts && e.pts.every((p) => p[2] !== null);
    lines.push({
      pts: e.pts.map((p) => ({ x: (p[1] - lon) * mLon, z: -(p[0] - lat) * mLat })),
      lifts: deck ? e.lifts : undefined,
      elevM: deck ? e.pts.map((p) => p[2] as number) : undefined,
      widthM: e.widthM,
      cls: e.cls,
    });
  }
  return lines;
}

/** 싼 타일을 JS 로 풀어 줄로(C++ 핵이 없을 때). 차례도 C++ 와 같게 타일이 뒤 */
export function withTileLines(far: FarRoadSet, lat: number, lon: number): FarRoadSet {
  const of = (i: 0 | 1) => far.tiles.filter((t) => t.z === RINGS[i].z).flatMap((t) => linesOfTile(t.bytes, RINGS[i].minRank, lat, lon));
  return far.tiles.length === 0 ? far : { z11: [...far.z11, ...of(0)], z9: [...far.z9, ...of(1)], tiles: [] };
}

async function loadRing(lat: number, lon: number, mvt: BridgeMvtLoader, ring: (typeof RINGS)[number]): Promise<{ lines: FarRoadLine[]; tiles: FarRoadSet['tiles']; ok: boolean }> {
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const lines: FarRoadLine[] = [], tiles: FarRoadSet['tiles'] = [];
  const bounds = await customRoadsBounds(ring.z).catch(() => []);
  const covered = (la: number, lo: number) => bounds.some(([w, s, e, n]) => lo >= w && lo <= e && la >= s && la <= n);
  let ok = true;
  await Promise.all(mvt.tileListForRadius(lat, lon, ring.reach, ring.z).map(async (tc) => {
    const got = await fetchCoarseRoadsTiles(tc.z, tc.x, tc.y).catch(() => []), own = got.length > 0;
    for (const t of got) {
      const bytes = roadPackBytes(t);
      if (bytes) tiles.push({ z: ring.z, bytes });
      else for (const l of linesOfTile(t, ring.minRank, lat, lon)) lines.push(l);
    }
    const corner = (u: number, v: number) => mvt.tilePointToLonLat(tc.x, tc.y, tc.z, u, v, 1);
    if (own && [corner(0, 0), corner(1, 1), corner(0, 1), corner(1, 0)].every((c) => covered(c.lat, c.lon))) return;
    const raw = await mvt.fetchMvtTileRaw(tc).catch(() => null);
    if (!raw) { ok = false; return; }
    const { transportation } = mvt.decodeMvtTile(raw, new Set(['transportation'])), ext = transportation?.extent || 4096;
    for (const f of transportation?.features ?? []) {
      if (f.type !== 2) continue;
      const railInfo = mvtRailClassAndWidth(f.props);
      const cls = railInfo ? railInfo.cls : String(f.props.class ?? '').toLowerCase();
      const widthM = railInfo ? railInfo.widthM : mvt.roadWidthM[cls];
      const layer = Number(f.props.layer ?? 0);
      if (!widthM || (ROAD_RANK[cls] ?? 0) < ring.minRank || String(f.props.brunnel ?? '') === 'tunnel' || layer < 0) continue;
      for (const r of f.rings) for (const piece of clipToTile(r, ext)) {
        let pts: RoadXZ[] = [];
        const span = String(f.props.brunnel ?? '') === 'bridge' ? mapDeckLiftM(layer || 1) : 0;
        const flush = () => {
          if (pts.length > 1) lines.push(span > 0 ? { pts, widthM, cls, lifts: pts.map(() => span), elevM: pts.map(() => ROAD_DRAPE_BASE + span) } : { pts, widthM, cls });
          pts = [];
        };
        for (const p of piece) {
          const c = mvt.tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, ext);
          if (own && covered(c.lat, c.lon)) { flush(); continue; }
          pts.push({ x: (c.lon - lon) * mLon, z: -(c.lat - lat) * mLat });
        }
        flush();
      }
    }
  }));
  return { lines, tiles, ok };
}

const cache = new Map<string, Promise<FarRoadSet>>();
/** 먼 거리용 도로(관측자 기준 m). 하나라도 못 받으면 저장하지 않아 다음에 다시 받습니다. */
export function loadFarRoads(lat: number, lon: number, mvt: BridgeMvtLoader): Promise<FarRoadSet> {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  let job = cache.get(key);
  if (!job) {
    job = Promise.all(RINGS.map((r) => loadRing(lat, lon, mvt, r))).then(([a, b]) => {
      if (!a.ok || !b.ok) cache.delete(key);
      return { z11: a.lines, z9: b.lines, tiles: [...a.tiles, ...b.tiles] };
    }).catch(() => { cache.delete(key); return { z11: [], z9: [], tiles: [] }; });
    cache.set(key, job);
    if (cache.size > 2) cache.delete(cache.keys().next().value!);
  }
  return job;
}

/** 선을 [r0, r1] 고리 안쪽 조각들로 */
function clipRing(l: FarRoadLine, r0: number, r1: number): FarRoadLine[] {
  const out: FarRoadLine[] = [];
  let pts: RoadXZ[] = [], lifts: number[] = [], elev: number[] = [];
  const flush = () => {
    if (pts.length > 1) out.push({ ...l, pts, lifts: l.lifts && lifts, elevM: l.elevM && elev });
    pts = []; lifts = []; elev = [];
  };
  for (let k = 1; k < l.pts.length; k++) {
    const a = l.pts[k - 1], b = l.pts[k];
    const at = [0, ...circleCuts(a, b, r0), ...circleCuts(a, b, r1), 1].sort((m, n) => m - n);
    const put = (t: number) => {
      pts.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
      if (l.lifts) lifts.push(l.lifts[k - 1] + (l.lifts[k] - l.lifts[k - 1]) * t);
      if (l.elevM) elev.push(l.elevM[k - 1] + (l.elevM[k] - l.elevM[k - 1]) * t);
    };
    for (let i = 0; i + 1 < at.length; i++) {
      const m = (at[i] + at[i + 1]) / 2, r = Math.hypot(a.x + (b.x - a.x) * m, a.z + (b.z - a.z) * m);
      if (r < r0 || r > r1) { flush(); continue; }
      if (pts.length === 0) put(at[i]);
      put(at[i + 1]);
    }
  }
  flush();
  return out;
}

/**
 * 가운데 줄에 정점을 겹쳐 두고 옆으로 벌리는 일은 셰이더가 합니다(화소보다 가늘면 화소만큼 넓히고 그만큼 옅게).
 * @param walkM 양옆 보도 폭(0 = 차도만)
 */
function ribbon(w: RoadMeshWriter, l: FarRoadLine, walkM: number): void {
  const n = l.pts.length, half = l.widthM * 0.5, rank = ROAD_RANK[l.cls] ?? 1, far = RANK_FAR_M[rank];
  const dir = (k: number): [number, number] => {
    const a = l.pts[k - 1], b = l.pts[k], q = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return [(b.x - a.x) / q, (b.z - a.z) / q];
  };
  const rows: { x: number; z: number; ang: number; m: number; y: number; fade: number }[] = [];
  const row = (x: number, z: number, tx: number, tz: number, m: number, lift: number, elev: number | undefined) => {
    const r = Math.hypot(x, z), fade = Math.min(1, Math.max(0, (far - r) / (0.3 * far)));
    rows.push({ x, z, ang: Math.atan2(tx, -tz), m, y: elev !== undefined && lift >= 2 ? elev : ROAD_DRAPE_BASE + LIFT_M + lift, fade });
  };
  for (let k = 0; k < n; k++) {
    const p = l.pts[k], a = k > 0 ? dir(k) : dir(1), b = k + 1 < n ? dir(k + 1) : a;
    let tx = a[0] + b[0], tz = a[1] + b[1];
    const t = Math.hypot(tx, tz);
    if (t < 1e-3) { tx = b[0]; tz = b[1]; } else { tx /= t; tz /= t; }
    row(p.x, p.z, tx, tz, 1 / Math.max(0.6, t / 2), l.lifts?.[k] ?? 0, l.elevM?.[k]);
    if (k + 1 === n) break;
    // 땅의 굴곡을 따라가게 나눔(지형 격자의 간격쯤)
    const q = l.pts[k + 1], len = Math.hypot(q.x - p.x, q.z - p.z), step = Math.max(40, 0.02 * Math.hypot((p.x + q.x) / 2, (p.z + q.z) / 2)), m = Math.ceil(len / step);
    for (let i = 1; i < m; i++) {
      const f = i / m, mix = (v?: number[]) => (v ? v[k] + (v[k + 1] - v[k]) * f : undefined);
      row(p.x + (q.x - p.x) * f, p.z + (q.z - p.z) * f, b[0], b[1], 1, mix(l.lifts) ?? 0, mix(l.elevM));
    }
  }
  const pass = (hw: number, layer: number, bits: number) => {
    let prev = -1;
    rows.forEach((r, i) => {
      const code = ROAD_CODE.FAR + ROAD_CODE.TOP + bits + 64 * Math.round(r.fade * 63), size = Math.min(500, Math.max(20, 0.02 * Math.hypot(r.x, r.z))) + layer * ROAD_LAYER;
      const v = w.put(r.x, r.z, r.y, size, -hw * r.m, r.ang, half, code);
      w.put(r.x, r.z, r.y, size, hw * r.m, r.ang, half, code);
      if (prev >= 0 && (r.fade > 0 || rows[i - 1].fade > 0)) w.quad(prev, prev + 1, v, v + 1);
      prev = v;
    });
  };
  if (walkM > 0) pass(half + walkM, 0, ROAD_CODE.WALK);
  pass(half, 1 + rank, isRailClass(l.cls) ? ROAD_CODE.RAIL : 0);
}

/** 화면에서 티 나지 않는 점을 솎음(더글러스-포이커) */
function thin(pts: readonly RoadXZ[], tol: number): RoadXZ[] {
  if (pts.length < 3) return [...pts];
  const keep = new Uint8Array(pts.length), stack: [number, number][] = [[0, pts.length - 1]];
  keep[0] = keep[pts.length - 1] = 1;
  while (stack.length > 0) {
    const [a, b] = stack.pop()!, p = pts[a], q = pts[b], ex = q.x - p.x, ez = q.z - p.z, l2 = ex * ex + ez * ez;
    let worst = tol, at = -1;
    for (let k = a + 1; k < b; k++) {
      const t = l2 > 1e-9 ? Math.min(1, Math.max(0, ((pts[k].x - p.x) * ex + (pts[k].z - p.z) * ez) / l2)) : 0;
      const d = Math.hypot(pts[k].x - p.x - ex * t, pts[k].z - p.z - ez * t);
      if (d > worst) { worst = d; at = k; }
    }
    if (at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, k) => keep[k] > 0);
}

export function* buildFarRoadMesh(edges: readonly GroundRoadEdge[], far: FarRoadSet | null, w: RoadMeshWriter): Generator<void> {
  let n = 0;
  for (const e of edges) {
    if (n++ % 200 === 0) yield;
    const rank = ROAD_RANK[e.cls] ?? 1;
    for (const l of clipRing({ pts: thin(e.pts, 1.2), widthM: e.widthM, cls: e.cls }, ROAD_NEAR_M, Math.min(RING_Z13_M, RANK_FAR_M[rank]))) ribbon(w, l, sidewalkOf(e));
  }
  for (const [list, r] of [[far?.z11, RINGS[0]], [far?.z9, RINGS[1]]] as const) {
    for (const src of list ?? []) {
      if (n++ % 200 === 0) yield;
      const limit = Math.min(r.reach, RANK_FAR_M[ROAD_RANK[src.cls] ?? 1]);
      if (limit > r.inner) for (const l of clipRing(src, r.inner, limit)) ribbon(w, l, 0);
    }
  }
}
