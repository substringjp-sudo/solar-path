/** roadLines.ts — 관측자 둘레 도로 중심선(지도 z13). 땅 다듬기(`terrain/roadGrade.ts`)의 입력. 포장 칠과 같은 폭 표를 씁니다. */
import { ROAD_MAX_GRADE, type RoadLine } from '../terrain/roadGrade';
import { clipToTile, type BridgeMvtLoader } from './bridgeDecks';

/** 다듬는 거리(m) — 이 밖의 도로는 몇 픽셀이라 그대로 둠 */
const REACH_M = 2600;
const cache = new Map<string, Promise<RoadLine[] | null>>();

async function loadAt(lat: number, lon: number, mvt: BridgeMvtLoader): Promise<RoadLine[] | null> {
  const mLat = 111320, mLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const out: RoadLine[] = [];
  let failed = 0;
  await Promise.all(mvt.tileListForRadius(lat, lon, REACH_M, 13).map(async (tc) => {
    const raw = await mvt.fetchMvtTileRaw(tc).catch(() => null);
    if (!raw) { failed++; return; }
    const { transportation } = mvt.decodeMvtTile(raw, new Set(['transportation']));
    const ext = transportation?.extent || 4096;
    for (const f of transportation?.features ?? []) {
      const cls = String(f.props.class ?? '').toLowerCase(), widthM = mvt.roadWidthM[cls];
      const brunnel = String(f.props.brunnel ?? '');
      if (f.type !== 2 || !widthM || brunnel === 'tunnel') continue;
      const rawLayer = Number(f.props.layer);
      if ((brunnel === 'bridge' || (Number.isFinite(rawLayer) && rawLayer >= 1)) && widthM >= 5) continue;
      for (const ring of f.rings) for (const piece of clipToTile(ring, ext)) {
        const bridge = String(f.props.brunnel ?? '') === 'bridge';
        const pts = new Float32Array(piece.length * 2);
        piece.forEach((p, i) => {
          const c = mvt.tilePointToLonLat(tc.x, tc.y, tc.z, p.x, p.y, ext);
          pts[2 * i] = (c.lon - lon) * mLon; pts[2 * i + 1] = -(c.lat - lat) * mLat;
        });
        let near = false;
        for (let i = 0; i < pts.length && !near; i += 2) near = Math.hypot(pts[i], pts[i + 1]) < REACH_M;
        if (!near) continue;
        out.push({ pts, widthM, maxGrade: ROAD_MAX_GRADE[cls] ?? 0.15, bridge });
      }
    }
  }));
  return failed > 0 ? null : out;
}

/** 타일을 하나라도 못 받으면 null(그때는 다듬지 않고, 다음에 다시 받음). */
export function loadRoadLines(lat: number, lon: number, mvt: BridgeMvtLoader): Promise<RoadLine[] | null> {
  const key = `${lat},${lon}`;
  let job = cache.get(key);
  if (!job) {
    job = loadAt(lat, lon, mvt).catch(() => null).then((r) => { if (!r) cache.delete(key); return r; });
    cache.set(key, job);
    if (cache.size > 3) cache.delete(cache.keys().next().value!);
  }
  return job;
}
