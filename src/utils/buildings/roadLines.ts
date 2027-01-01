/** roadLines.ts — 땅 다듬기(`terrain/roadGrade.ts`)의 입력: 그리는 도로와 **같은** 그래프의 중심선. */
import { ROAD_MAX_GRADE, type RoadLine } from '../terrain/roadGrade';
import { loadBridgeSet, type BridgeMvtLoader } from './bridgeDecks';

/** 다듬는 거리(m) — 이 밖의 도로는 몇 픽셀이라 그대로 둠 */
const REACH_M = 2600;

/** 타일을 하나라도 못 받으면 null(그때는 다듬지 않고, 다음에 다시 받음). */
export async function loadRoadLines(lat: number, lon: number, mvt: BridgeMvtLoader): Promise<RoadLine[] | null> {
  const set = await loadBridgeSet(lat, lon, mvt);
  if (!set.complete) return null;
  const out: RoadLine[] = [];
  // 제 높이를 가진 상판의 끝 자리(m 격자). 이웃 칸까지 봐서 반올림 차이를 덮음
  const ends = new Set<string>(), key = (x: number, z: number) => `${x},${z}`;
  for (const d of set.decks) {
    if (!d.ownZ || d.pts.length < 2) continue;
    for (const p of [d.pts[0], d.pts[d.pts.length - 1]]) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) ends.add(key(Math.round(p.x) + i, Math.round(p.z) + j));
  }
  const onDeck = (p: { x: number; z: number }) => ends.has(key(Math.round(p.x), Math.round(p.z)));
  for (const e of set.groundEdges) {
    // 진입로(service)는 땅을 깎지 않고 그 위에 붙입니다(수가 많고 대부분 평지).
    if (e.cls === 'service' || !e.pts.some((p) => Math.hypot(p.x, p.z) < REACH_M)) continue;
    const pts = new Float32Array(e.pts.length * 2);
    e.pts.forEach((p, i) => { pts[2 * i] = p.x; pts[2 * i + 1] = p.z; });
    out.push({ pts, z: e.elevM && Float32Array.from(e.elevM), widthM: e.widthM, maxGrade: ROAD_MAX_GRADE[e.cls] ?? 0.15, bridge: e.bridge, noSidewalk: e.noSidewalk, pinA: onDeck(e.pts[0]), pinB: onDeck(e.pts[e.pts.length - 1]) });
  }
  // 제 높이를 가진 상판: 상판을 뚫는 땅은 깎고(옆 언덕길을 받치는 흙 등), 지하차도 둘레의 땅은 그 길의 원래 높이에 맞춤
  for (const d of set.decks) {
    if (!d.ownZ || !d.absElevM || !d.pts.some((p) => Math.hypot(p.x, p.z) < REACH_M)) continue;
    const pts = new Float32Array(d.pts.length * 2), z = new Float32Array(d.pts.length);
    d.pts.forEach((p, k) => { pts[2 * k] = p.x; pts[2 * k + 1] = p.z; z[k] = d.absElevM![k] + (d.depressed ? d.depthsM?.[k] ?? 0 : 0); });
    out.push({ pts, z, only: d.depressed ? 'land' : 'cut', widthM: d.widthM, maxGrade: 1, noSidewalk: true });
  }
  return out;
}
