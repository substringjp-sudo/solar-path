/**
 * roadGraphMesh.ts — 도로 그래프(RDN1)의 고가 · 다리 · 램프 · 지하차도 · 터널 입구 메시.
 *
 * - 고가 · 다리 · 램프는 노드를 넘어 이어지는 리본(단면 계산은 deckRibbons.ts). 난간과 옆벽은 다른 차도로 열린 마디에는 세우지 않습니다.
 * - 평지 지하차도(layer < 0)는 땅 아래로 내려가는 U자형 박스(바닥 + 옹벽 + 어두운 입구).
 */
import { laneField } from './roadLampAlign';
import { fillDeckHoles } from './deckGores';
import { buildDeckRibbons, skirtLiftM, thinRibbon } from './deckRibbons';
import { DECK_ABS_T_BASE, UNDERPASS_CURB_H_M, DECK_LAND_M, DECK_LIFT_M, DECK_STYLE, type BridgeDeck, type DeckSurroundings, type DeckMesh, type TunnelPortal, type XZ } from './bridgeDecks';

/** 이보다 높이가 다르면 틈을 메울 짝이 아님 */
const TWIN_LEVEL_M = 1.2;
const PIER_STEP_M = 40;
const PIER_THICK_M = 2;
const ABUT_M = 30;
const FOOT_M = 30;
/** 구운 띄움의 한도(25.5 m)에 닿은 상판은 실제로 얼마나 높은지 모름 → 교각을 해수면 아래까지 내림(정점 높이 한도 안에서) */
const LIFT_FULL_M = 25.4, FOOT_MAX_M = 300;
const EMBANKMENT_SKIRT_M = 3.5;
const PARAPET_H_M = 0.95;
const PARAPET_W_M = 0.35;
const PORTAL_OPEN_H_M = 5.4;
const PORTAL_HEAD_EXTRA_H_M = 1.6;
const PORTAL_WING_W_M = 1.4;
const PORTAL_DEPTH_M = 3.2;
/** 터널 입구에서 안쪽으로 보이는 깊이 */
const UNDERPASS_INSIDE_M = 18;
/** 이보다 얕은 끝은 터널 입구로 보지 않음(m). 굽기의 가장 낮은 높이 제한 1.8 m + 천장보다 조금 아래 */
const UNDERPASS_MIN_M = 1.9;
const UNDERPASS_WALL_W_M = 0.55;

/** 터널 시설과 그 위 노면 사이(m) · 바닥에서 이만큼은 위여야 "위를 지나는 길"(입구 · 옹벽) */
const ROOF_GAP_M = 0.05, ROOF_MIN_M = 1.5, ROOF_WALL_MIN_M = 0.4;

const dist = (p: XZ, q: XZ) => Math.hypot(p.x - q.x, p.z - q.z);

interface RoofRoad { pts: readonly XZ[]; z: readonly number[]; half: number; x0: number; x1: number; z0: number; z1: number }

/** 터널 시설 위를 지날 수 있는 길: 높이를 아는 땅 도로와 상판 */
function roofRoads(decks: readonly BridgeDeck[], ground: readonly { pts: readonly XZ[]; elevM?: number[]; widthM: number }[]): RoofRoad[] {
  const out: RoofRoad[] = [];
  const add = (pts: readonly XZ[], z: readonly number[] | undefined, widthM: number) => {
    if (!z || z.length !== pts.length || pts.length < 2) return;
    const half = widthM * 0.5, b = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
    for (const p of pts) { b.x0 = Math.min(b.x0, p.x - half); b.x1 = Math.max(b.x1, p.x + half); b.z0 = Math.min(b.z0, p.z - half); b.z1 = Math.max(b.z1, p.z + half); }
    out.push({ pts, z, half, ...b });
  };
  for (const g of ground) add(g.pts, g.elevM, g.widthM);
  for (const d of decks) if (!d.depressed && (d.layer ?? 0) >= 0 && d.kind === 'viaduct') add(d.pts, d.absElevM, d.widthM);
  return out;
}
const roofNear = (roads: readonly RoofRoad[], x: number, z: number, r: number) => roads.filter((o) => o.x0 < x + r && o.x1 > x - r && o.z0 < z + r && o.z1 > z - r);

/** (x, z) 위를 지나는 가장 낮은 노면까지의 높이(바닥 floorZ 에서, m). 없으면 Infinity */
function roofOver(roads: readonly RoofRoad[], x: number, z: number, floorZ: number, minM = ROOF_MIN_M): number {
  let best = Infinity;
  for (const o of roads) {
    if (x < o.x0 || x > o.x1 || z < o.z0 || z > o.z1) continue;
    for (let k = 1; k < o.pts.length; k++) {
      const a = o.pts[k - 1], dx = o.pts[k].x - a.x, dz = o.pts[k].z - a.z, l2 = dx * dx + dz * dz;
      if (l2 < 1e-6) continue;
      const t = ((x - a.x) * dx + (z - a.z) * dz) / l2;
      if (t < 0 || t > 1) continue;
      const ex = x - a.x - dx * t, ez = z - a.z - dz * t;
      if (ex * ex + ez * ez > o.half * o.half) continue;
      const h = o.z[k - 1] + (o.z[k] - o.z[k - 1]) * t - floorZ;
      if (h > minM && h < best) best = h;
    }
  }
  return best - ROOF_GAP_M;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

interface DeckAABB { minX: number; maxX: number; minZ: number; maxZ: number }

function computeDeckAABB(d: BridgeDeck): DeckAABB {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < d.pts.length; i++) {
    const pt = d.pts[i];
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.z < minZ) minZ = pt.z;
    if (pt.z > maxZ) maxZ = pt.z;
  }
  return { minX, maxX, minZ, maxZ };
}

/** 구멍을 메운 조각을 이웃 차도 밑으로 낮추는 깊이 */
const GORE_TUCK_M = 0.04;

/** 점 p 에서 옆(m)으로 나란한 다른 상판의 중심선까지 거리(+ · − 쪽). 없으면 0. */
function sideGap(decks: readonly BridgeDeck[], aabbs: DeckAABB[], self: BridgeDeck, p: XZ, m: XZ, y?: number): [number, number] {
  let plus = 0, minus = 0;
  if (self.isRamp) return [0, 0];   // 합류 램프는 짝이 아니라 본선에 끼어드는 길
  for (let idx = 0; idx < decks.length; idx++) {
    const o = decks[idx];
    if (o === self || o.depressed || o.isRamp) continue;
    const reach = (self.widthM + o.widthM) * 0.5 + 8;
    const b = aabbs[idx];
    if (p.x < b.minX - reach || p.x > b.maxX + reach || p.z < b.minZ - reach || p.z > b.maxZ + reach) continue;
    for (let k = 1; k < o.pts.length; k++) {
      const a = o.pts[k - 1], ex = o.pts[k].x - a.x, ez = o.pts[k].z - a.z, l = Math.hypot(ex, ez);
      if (l < 1e-3) continue;
      const det = m.z * ex - m.x * ez;
      if (Math.abs(det) < 0.94 * l) continue;
      const ax = a.x - p.x, az = a.z - p.z, u = (az * ex - ax * ez) / det, v = (m.x * az - m.z * ax) / det;
      if (v < 0 || v > 1 || Math.abs(u) > reach || Math.abs(u) < 2) continue;
      if (y !== undefined && o.absElevM && Math.abs(o.absElevM[k - 1] + (o.absElevM[k] - o.absElevM[k - 1]) * v - y) > TWIN_LEVEL_M) continue;
      if (u > 0) plus = plus === 0 ? u : Math.min(plus, u); else minus = minus === 0 ? -u : Math.min(minus, -u);
    }
  }
  return [plus, minus];
}

export function buildRoadGraphDeckMesh(
  decks: readonly BridgeDeck[],
  portals?: readonly TunnelPortal[],
  attachedProps?: DeckSurroundings,
): DeckMesh | null {
  const pos: number[] = [];
  const nor: number[] = [];
  const gnd: number[] = [];
  const wall: number[] = [];
  const ab: number[] = [];
  const tt: number[] = [];
  const en: number[] = [];

  const aabbs = decks.map(computeDeckAABB);
  const plain = [-1, -1, 0, 0];
  const darkOpening = [-1, -1, -2, 0];
  // 케이블 · 트러스 · 아치가 받치는 구간(굽기가 적음)에는 교각을 세우지 않음. 그 아래를 지나는 다른 고가(15 m 넘게 낮음)는 그대로
  const freeSpans = (attachedProps?.propLines ?? []).filter((l) => l.kind === 'bridge_span');
  const spanned = (x: number, z: number, deckZ: number | undefined): boolean => {
    for (const l of freeSpans) for (let k = 1; k < l.pts.length; k++) {
      const a = l.pts[k - 1], b = l.pts[k], dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
      if (l2 < 1e-6) continue;
      const f = ((x - a.x) * dx + (z - a.z) * dz) / l2;
      if (f < 0 || f > 1) continue;
      const ex = x - a.x - dx * f, ez = z - a.z - dz * f, za = l.absElevM[k - 1];
      if (ex * ex + ez * ez <= l.heightM * l.heightM && (deckZ === undefined || za === null || deckZ > za - 15)) return true;
    }
    return false;
  };

  // ── 1) 고가 · 다리 · 램프의 이어진 단면(deckRibbons.ts) ───────────────────────
  const ribbons = buildDeckRibbons(decks, (d) => !d.depressed && (d.layer ?? 0) >= 0, (di, p, m, y) => sideGap(decks, aabbs, decks[di], p, m, y), attachedProps?.ground);
  // 차도로 둘러싸인 작은 구멍 — 차선 없는 노면 조각
  for (const quad of fillDeckHoles(ribbons, attachedProps?.ground ?? [], (di) => Boolean(decks[di].isRail))) for (const i of [0, 1, 2, 0, 2, 3]) {
    const c = quad[i];
    pos.push(c.x, -GORE_TUCK_M, c.z); nor.push(0, 1, 0); gnd.push(c.x, c.z); wall.push(0, 0, 50, 8 + 16 + 128 + 256);
    ab.push(c.x, c.z, c.x, c.z);
    tt.push(DECK_ABS_T_BASE + c.y - DECK_LIFT_M);
    en.push(Math.max(0.01, c.lift), 0, c.lift < DECK_LAND_M ? 0.1 : 0);
  }

  const roofs = roofRoads(decks, attachedProps?.ground ?? []);

  // ── 2) 도로 리본 · 지하차도 박스컷 · 교량 상부구조 · 교각 생성 ──────
  for (let di = 0; di < decks.length; di++) {
    const rawDeck = decks[di];
    if (rawDeck.pts.length < 2) continue;

    // 3a) 평지 지하차도 진입부 (depressed / layer < 0): U자형 박스컷 + 침하 끝단 암흑 터널 포탈
    if (rawDeck.depressed || (rawDeck.layer ?? 0) < 0) {
      const pts = rawDeck.pts;
      const n = pts.length;
      const depths = rawDeck.depthsM;
      if (!depths || depths.length !== n) continue;
      const along = [0];
      for (let k = 1; k < n; k++) along.push(along[k - 1] + dist(pts[k - 1], pts[k]));
      const len = along[n - 1];
      if (len < 1.0) continue;

      const hw = rawDeck.widthM * 0.5;
      const side = pts.map((_, k) => {
        const p = pts[Math.max(0, k - 1)], q = pts[Math.min(n - 1, k + 1)], l = dist(p, q) || 1;
        return { x: -(q.z - p.z) / l, z: (q.x - p.x) / l };
      });
      const code = laneField(rawDeck.lanes) + 8 + 16 + (rawDeck.oneway ? 32 : 0) + (rawDeck.yellow ? 64 : 0);

      const putU = (x: number, y: number, z: number, nx: number, ny: number, nz: number, w4: number[], center: XZ, depthM: number, floorZ?: number, wallTop = false) => {
        pos.push(x, y, z); nor.push(nx, ny, nz); gnd.push(center.x, center.z); wall.push(...w4);
        ab.push(center.x, center.z, center.x, center.z);
        tt.push(DECK_ABS_T_BASE + (floorZ !== undefined ? floorZ - DECK_LIFT_M : 0));
        if (floorZ !== undefined) en.push(0.01, wallTop ? y : 0, wallTop ? 0.3 : 0.1);   // 옹벽 윗변은 옆 땅까지만
        else en.push(-depthM, 0, -1.0);   // 지금 그려지는 땅에서 depthM 아래(DECK_ELEV_GLSL)
      };

      const floorAt = (kk: number) => (rawDeck.ownZ ? rawDeck.absElevM?.[kk] : undefined);
      const over = rawDeck.ownZ && rawDeck.absElevM ? roofNear(roofs, (pts[0].x + pts[n - 1].x) / 2, (pts[0].z + pts[n - 1].z) / 2, len / 2 + hw + 6) : [];
      /** 옹벽 머리 높이(바닥에서). 위로 도로가 지나는 자리는 그 노면 밑까지만 */
      const wallTops = [-1, 1].map((sg) => pts.map((p, kk) => {
        let h = depths[kk] + UNDERPASS_CURB_H_M * smoothstep(0.1, 0.9, depths[kk]);
        if (over.length && depths[kk] > 0.1) for (const q of [-0.5, -0.25, 0, 0.25, 0.5]) {
          const o = pts[clamp(kk + Math.sign(q), 0, n - 1)], f = Math.abs(q), w = sg * (hw + UNDERPASS_WALL_W_M * 0.5);
          h = Math.min(h, roofOver(over, p.x + (o.x - p.x) * f + side[kk].x * w, p.z + (o.z - p.z) * f + side[kk].z * w, floorAt(kk)!, ROOF_WALL_MIN_M));
        }
        return h;
      }));

      for (let k = 1; k < n; k++) {
        const quadU = (c: [number, number, number][], nx: number, ny: number, nz: number, top = false) => {
          for (const i of [0, 1, 2, 0, 2, 3]) {
            const [kk, wOff, y] = c[i];
            const p = pts[kk], m = side[kk];
            putU(p.x + m.x * wOff, y, p.z + m.z * wOff, nx, ny, nz, top ? [wOff, along[kk], hw, code] : plain, p, depths[kk], floorAt(kk), y > 0);
          }
        };
        const m = side[k];
        // 바닥 아스팔트
        quadU([[k - 1, -hw, 0], [k - 1, hw, 0], [k, hw, 0], [k, -hw, 0]], 0, 1, 0, true);
        // 좌우 수직 옹벽 (안쪽면 · 상단 안전연석 윗면 · 바깥쪽 지중 스커트)
        const [lt0, lt1] = [wallTops[0][k - 1], wallTops[0][k]], [wt0, wt1] = [wallTops[1][k - 1], wallTops[1][k]];
        const outW = hw + UNDERPASS_WALL_W_M;
        if (Math.max(wt0, wt1, lt0, lt1) > 0.05) {
          // +쪽(오른쪽) 옹벽
          quadU([[k - 1, hw, 0], [k - 1, hw, wt0], [k, hw, wt1], [k, hw, 0]], -m.x, 0, -m.z);
          quadU([[k - 1, hw, wt0], [k - 1, outW, wt0], [k, outW, wt1], [k, hw, wt1]], 0, 1, 0);
          quadU([[k - 1, outW, wt0], [k - 1, outW, -1.5], [k, outW, -1.5], [k, outW, wt1]], m.x, 0, m.z);
          // -쪽(왼쪽) 옹벽
          quadU([[k - 1, -hw, lt0], [k - 1, -hw, 0], [k, -hw, 0], [k, -hw, lt1]], m.x, 0, m.z);
          quadU([[k - 1, -outW, lt0], [k - 1, -hw, lt0], [k, -hw, lt1], [k, -outW, lt1]], 0, 1, 0);
          quadU([[k - 1, -outW, -1.5], [k - 1, -outW, lt0], [k, -outW, lt1], [k, -outW, -1.5]], -m.x, 0, -m.z);
        }
      }

      // 터널 입구(상인방 + 안쪽 벽 · 천장 · 바닥): 다 내려간 끝이고, 이어지는 다른 진입로가 없을 때
      const deepest = Math.max(...depths);
      for (const pIdx of [0, n - 1]) {
      if (depths[pIdx] < Math.max(UNDERPASS_MIN_M, deepest - 0.1)) continue;
      const pEnd = pts[pIdx], pNext = pts[pIdx === 0 ? 1 : n - 2];
      if (decks.some((o, oi) => oi !== di && o.depressed && (dist(o.pts[0], pEnd) < 1.5 || dist(o.pts[o.pts.length - 1], pEnd) < 1.5))) continue;
      const pl = dist(pEnd, pNext) || 1;
      const fx = (pNext.x - pEnd.x) / pl, fz = (pNext.z - pEnd.z) / pl; // 지상 쪽(진입구 바깥)
      const rx = fz, rz = -fx;
      const pDepth = depths[pIdx];
      const ow = hw + UNDERPASS_WALL_W_M + 0.35;
      let hTop = pDepth + UNDERPASS_CURB_H_M;
      if (over.length) for (const u of [-ow, -hw / 2, 0, hw / 2, ow]) for (const f of [0.25, -1, -2.5]) {
        hTop = Math.min(hTop, roofOver(over, pEnd.x + rx * u + fx * f, pEnd.z + rz * u + fz * f, floorAt(pIdx)!));
      }
      const hOpen = Math.min(pDepth - 0.4, hTop - 0.25);   // 깊이는 그 길의 높이 제한에서 나옴(굽기)
      const quadSP = (c: [number, number, number][], nx: number, ny: number, nz: number, w4: number[] | ((f: number) => number[])) => {
        const toW = (v: [number, number, number]): [number, number, number] => [
          pEnd.x + rx * v[0] + fx * v[2], v[1], pEnd.z + rz * v[0] + fz * v[2],
        ];
        const v0 = toW(c[0]), v1 = toW(c[1]), v2 = toW(c[2]);
        const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
        const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
        const dotN = (e1y * e2z - e1z * e2y) * nx + (e1z * e2x - e1x * e2z) * ny + (e1x * e2y - e1y * e2x) * nz;
        const ord = dotN >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
        for (const i of ord) {
          const wp = toW(c[i]);
          putU(wp[0], wp[1], wp[2], nx, ny, nz, typeof w4 === 'function' ? w4(c[i][2]) : w4,
            c[i][2] < -2.5 ? { x: pEnd.x + fx * c[i][2], z: pEnd.z + fz * c[i][2] } : pEnd, pDepth, floorAt(pIdx));   // 안쪽은 그 위의 땅을 따라감
        }
      };
      // 상인방(앞면 · 윗면 · 뒷면)
      quadSP([[-ow, hOpen, 0.25], [ow, hOpen, 0.25], [ow, hTop, 0.25], [-ow, hTop, 0.25]], fx, 0, fz, plain);
      quadSP([[-ow, hTop, 0.25], [ow, hTop, 0.25], [ow, hTop, -2.5], [-ow, hTop, -2.5]], 0, 1, 0, plain);
      quadSP([[ow, hOpen, -2.5], [-ow, hOpen, -2.5], [-ow, hTop, -2.5], [ow, hTop, -2.5]], -fx, 0, -fz, plain);
      // 안쪽: 들어갈수록 어두워짐
      const D = -UNDERPASS_INSIDE_M;
      const inside = (bright: number) => (f: number) => [-1, -1, -2, bright * Math.max(0, 1 - f / D) ** 2];
      const hIn = Math.max(hOpen - 1, hOpen * 0.7);   // 상인방 뒤 천장은 위 땅과 겹치지 않게 낮춤
      for (const [f0, f1] of [[0, -2.5], [-2.5, D * 0.5], [D * 0.5, D]]) {
        const h = f0 < 0 ? hIn : hOpen;
        quadSP([[-hw, 0, f0], [hw, 0, f0], [hw, 0, f1], [-hw, 0, f1]], 0, 1, 0, inside(0.30));
        quadSP([[-hw, 0, f0], [-hw, h, f0], [-hw, h, f1], [-hw, 0, f1]], rx, 0, rz, inside(0.60));
        quadSP([[hw, 0, f0], [hw, h, f0], [hw, h, f1], [hw, 0, f1]], -rx, 0, -rz, inside(0.60));
        quadSP([[-hw, h, f0], [hw, h, f0], [hw, h, f1], [-hw, h, f1]], 0, -1, 0, inside(0.45));
      }
      quadSP([[-hw, 0, D], [hw, 0, D], [hw, hIn, D], [-hw, hIn, D]], fx, 0, fz, darkOpening);
      }
      continue;
    }

    // 고가 · 다리 · 램프 리본
    const full = ribbons[di];
    if (!full) continue;
    const rb = thinRibbon(full, rawDeck, DECK_LAND_M);
    const { n, pts, t: tArr, lifts, absElevM, banksRad, along, side, half, open, buried, fix } = rb;
    const isViaduct = rawDeck.kind === 'viaduct';
    const len = along[n - 1];
    const thick = isViaduct ? 1.4 : Math.min(2.4, Math.max(0.8, len / 120));
    const h = rawDeck.widthM * 0.5;
    const code = laneField(rawDeck.lanes)
      + ((half[0].joined || rawDeck.noSidewalk) ? 8 : 0)
      + ((half[1].joined || rawDeck.noSidewalk) ? 16 : 0)
      + (rawDeck.oneway ? 32 : 0)
      + (rawDeck.yellow ? 64 : 0)
      + (rawDeck.isRail ? 512 : 0);
    // 다른 차도로 열린 쪽: 보도 · 갓길 선이 없음
    const codeAt = (k: number) => code
      + (open[0][k] ? 128 + (code & 8 ? 0 : 8) : 0)
      + (open[1][k] ? 256 + (code & 16 ? 0 : 16) : 0);
    /** 본선에 맞춘 높이 고침을 옆 자리 wOff 로 */
    const fixAt = (k: number, wOff: number) => {
      const c = fix[k * 3 + 1], e = fix[k * 3 + (wOff < 0 ? 0 : 2)], w = half[wOff < 0 ? 0 : 1].w[k];
      return c + (e - c) * clamp(Math.abs(wOff) / Math.max(0.1, w), 0, 1);
    };

    const landAt = (s: number) => {
      const head = s < len / 2, e = head ? s : len - s;
      return { p: head ? pts[0] : pts[n - 1], w: rawDeck.landM > 0 ? Math.max(0, 1 - e / rawDeck.landM) : 0 };
    };

    const put = (
      x: number, y: number, z: number,
      nx: number, ny: number, nz: number,
      w4: number[], t: number, s: number,
      center?: XZ, liftM?: number, absZ?: number,
    ) => {
      pos.push(x, y, z); nor.push(nx, ny, nz); wall.push(...w4);
      if (isViaduct && center) {
        gnd.push(center.x, center.z);
        ab.push(center.x, center.z, center.x, center.z);
        // 땅 도로와 함께 푼 높이면 셰이더가 더하는 띄움을 미리 빼서 땅 위 노면과 턱 없이 이음
        tt.push(absZ !== undefined ? DECK_ABS_T_BASE + absZ - (rawDeck.ownZ ? DECK_LIFT_M : 0) : 3 + (liftM ?? 0));
        // 땅에 내려앉는 구간은 그 자리의 실제 땅을 따르게 띄움(m)을 함께 보냄(DECK_ELEV_GLSL)
        en.push(Math.max(0.01, liftM ?? 0), 0, absZ !== undefined && (liftM ?? 0) < DECK_LAND_M ? (rawDeck.ownZ ? 0.1 : 1) : 0);
      } else {
        const l = landAt(s);
        gnd.push(rawDeck.a.x, rawDeck.a.z);
        ab.push(rawDeck.a.x, rawDeck.a.z, rawDeck.b.x, rawDeck.b.z);
        tt.push(1 + t);
        en.push(l.p.x, l.p.z, l.w);
      }
    };

    const parapetH = (kk: number) => {
      if (!isViaduct) return 0;
      return PARAPET_H_M * clamp((lifts?.[kk] ?? 0) / 1.5, 0, 1);
    };

    const steelMat = [-1, -1, -4, 0];
    const bStruct = rawDeck.bridgeStruct;
    const hasSpecialStruct = Boolean(bStruct && bStruct !== 'beam');

    for (let k = 1; k < n; k++) {
      if (buried[k]) continue;
      const topCode = codeAt(k);
      const quadW = (c: [number, number, number][], nx: number, ny: number, nz: number, top = false, mat = plain) => {
        for (const i of [0, 1, 2, 0, 2, 3]) {
          const [kk, wOff, y] = c[i], p = pts[kk], m = side[kk];
          const yy = y + wOff * Math.sin(banksRad?.[kk] ?? 0) + fixAt(kk, wOff);
          put(p.x + m.x * wOff, yy, p.z + m.z * wOff, nx, ny, nz, top ? [wOff, along[kk], rb.road[kk], topCode] : mat, tArr[kk], along[kk], p, lifts?.[kk], absElevM?.[kk]);
        }
      };
      const wP0 = half[1].w[k - 1], wP1 = half[1].w[k], wM0 = -half[0].w[k - 1], wM1 = -half[0].w[k];
      const segLift = isViaduct ? Math.min(lifts?.[k - 1] ?? 0, lifts?.[k] ?? 0) : 0;
      const sl = Math.hypot(side[k].x, side[k].z) || 1, m = { x: side[k].x / sl, z: side[k].z / sl };
      const low = !isViaduct && Math.min(along[k - 1], len - along[k]) < ABUT_M
        ? -FOOT_M
        : (isViaduct && segLift < skirtLiftM(!!rawDeck.isRail) ? -EMBANKMENT_SKIRT_M : -thick);
      // 윗면은 가운데에서 갈라 두 쪽으로 — 한쪽만 본선에 맞춰 굽는 자리가 비틀리지 않게
      quadW([[k - 1, wM0, 0], [k - 1, 0, 0], [k, 0, 0], [k, wM1, 0]], 0, 1, 0, true);
      quadW([[k - 1, 0, 0], [k - 1, wP0, 0], [k, wP1, 0], [k, 0, 0]], 0, 1, 0, true);
      quadW([[k - 1, wP0, -thick], [k - 1, wM0, -thick], [k, wM1, -thick], [k, wP1, -thick]], 0, -1, 0);

      const ph0 = parapetH(k - 1), ph1 = parapetH(k), rail = ph0 > 0.01 || ph1 > 0.01;
      // 특수 상부구조물이 없는 철교(하천 철교 · 높이 3.6m+ 철도 고가)는 양측 강재 플레이트 거더로 마감
      const useRailGirder = Boolean(rawDeck.isRail && !hasSpecialStruct && (!isViaduct || segLift >= skirtLiftM(true)));
      const girderH = !isViaduct ? 1.35 : 1.2;
      if (!half[1].joined && !open[1][k]) {
        if (useRailGirder) {
          if (low < -thick) quadW([[k - 1, wP0, -thick], [k - 1, wP0, low], [k, wP1, low], [k, wP1, -thick]], m.x, 0, m.z);
          const flOut0 = wP0 + 0.18, flOut1 = wP1 + 0.18;
          const webOut0 = wP0 + 0.06, webOut1 = wP1 + 0.06;
          const flIn0 = wP0 - 0.22, flIn1 = wP1 - 0.22;
          // 하부 플랜지 · 복부(web) · 상부 플랜지 · 안쪽 벽
          quadW([[k - 1, flOut0, -thick + 0.22], [k - 1, flOut0, -thick], [k, flOut1, -thick], [k, flOut1, -thick + 0.22]], m.x, 0, m.z, false, steelMat);
          quadW([[k - 1, webOut0, -thick + 0.22], [k - 1, flOut0, -thick + 0.22], [k, flOut1, -thick + 0.22], [k, webOut1, -thick + 0.22]], 0, 1, 0, false, steelMat);
          quadW([[k - 1, webOut0, girderH - 0.18], [k - 1, webOut0, -thick + 0.22], [k, webOut1, -thick + 0.22], [k, webOut1, girderH - 0.18]], m.x, 0, m.z, false, steelMat);
          quadW([[k - 1, flOut0, girderH], [k - 1, flOut0, girderH - 0.18], [k, flOut1, girderH - 0.18], [k, flOut1, girderH]], m.x, 0, m.z, false, steelMat);
          quadW([[k - 1, flIn0, girderH], [k - 1, flOut0, girderH], [k, flOut1, girderH], [k, flIn1, girderH]], 0, 1, 0, false, steelMat);
          quadW([[k - 1, flIn0, 0], [k - 1, flIn0, girderH], [k, flIn1, girderH], [k, flIn1, 0]], -m.x, 0, -m.z, false, steelMat);
        } else {
          quadW([[k - 1, wP0, 0], [k - 1, wP0, low], [k, wP1, low], [k, wP1, 0]], m.x, 0, m.z);
          if (rail) {
            const i0 = wP0 - PARAPET_W_M, i1 = wP1 - PARAPET_W_M;
            quadW([[k - 1, wP0, ph0], [k - 1, wP0, 0], [k, wP1, 0], [k, wP1, ph1]], m.x, 0, m.z);
            quadW([[k - 1, i0, ph0], [k - 1, wP0, ph0], [k, wP1, ph1], [k, i1, ph1]], 0, 1, 0);
            quadW([[k - 1, i0, 0], [k - 1, i0, ph0], [k, i1, ph1], [k, i1, 0]], -m.x, 0, -m.z);
          }
        }
      }
      if (!half[0].joined && !open[0][k]) {
        if (useRailGirder) {
          if (low < -thick) quadW([[k - 1, wM0, low], [k - 1, wM0, -thick], [k, wM1, -thick], [k, wM1, low]], -m.x, 0, -m.z);
          const flOut0 = wM0 - 0.18, flOut1 = wM1 - 0.18;
          const webOut0 = wM0 - 0.06, webOut1 = wM1 - 0.06;
          const flIn0 = wM0 + 0.22, flIn1 = wM1 + 0.22;
          quadW([[k - 1, flOut0, -thick], [k - 1, flOut0, -thick + 0.22], [k, flOut1, -thick + 0.22], [k, flOut1, -thick]], -m.x, 0, -m.z, false, steelMat);
          quadW([[k - 1, flOut0, -thick + 0.22], [k - 1, webOut0, -thick + 0.22], [k, webOut1, -thick + 0.22], [k, flOut1, -thick + 0.22]], 0, 1, 0, false, steelMat);
          quadW([[k - 1, webOut0, -thick + 0.22], [k - 1, webOut0, girderH - 0.18], [k, webOut1, girderH - 0.18], [k, webOut1, -thick + 0.22]], -m.x, 0, -m.z, false, steelMat);
          quadW([[k - 1, flOut0, girderH - 0.18], [k - 1, flOut0, girderH], [k, flOut1, girderH], [k, flOut1, girderH - 0.18]], -m.x, 0, -m.z, false, steelMat);
          quadW([[k - 1, flOut0, girderH], [k - 1, flIn0, girderH], [k, flIn1, girderH], [k, flOut1, girderH]], 0, 1, 0, false, steelMat);
          quadW([[k - 1, flIn0, girderH], [k - 1, flIn0, 0], [k, flIn1, 0], [k, flIn1, girderH]], m.x, 0, m.z, false, steelMat);
        } else {
          quadW([[k - 1, wM0, low], [k - 1, wM0, 0], [k, wM1, 0], [k, wM1, low]], -m.x, 0, -m.z);
          if (rail) {
            const i0 = wM0 + PARAPET_W_M, i1 = wM1 + PARAPET_W_M;
            quadW([[k - 1, wM0, 0], [k - 1, wM0, ph0], [k, wM1, ph1], [k, wM1, 0]], -m.x, 0, -m.z);
            quadW([[k - 1, wM0, ph0], [k - 1, i0, ph0], [k, i1, ph1], [k, wM1, ph1]], 0, 1, 0);
            quadW([[k - 1, i0, ph0], [k - 1, i0, 0], [k, i1, 0], [k, i1, ph1]], m.x, 0, m.z);
          }
        }
      }
    }

    const needDeckBeams = (rawDeck.isRail && len >= 30) || (hasSpecialStruct && len >= 25);
    const sampleDeckAt = (sPos: number) => {
      const sc = clamp(sPos, 0, len);
      let kk = 1;
      while (kk < n - 1 && along[kk] < sc) kk++;
      const ff = (sc - along[kk - 1]) / Math.max(1e-3, along[kk] - along[kk - 1]);
      const p0 = pts[kk - 1], p1 = pts[kk];
      const cx = p0.x + (p1.x - p0.x) * ff, cz = p0.z + (p1.z - p0.z) * ff;
      const ttVal = tArr[kk - 1] + (tArr[kk] - tArr[kk - 1]) * ff;
      const liftVal = lifts ? lifts[kk - 1] + (lifts[kk] - lifts[kk - 1]) * ff : undefined;
      const absVal = absElevM ? absElevM[kk - 1] + (absElevM[kk] - absElevM[kk - 1]) * ff : undefined;
      const wPlus = half[1].w[kk - 1] + (half[1].w[kk] - half[1].w[kk - 1]) * ff;
      const wMinus = half[0].w[kk - 1] + (half[0].w[kk] - half[0].w[kk - 1]) * ff;
      const sl = Math.hypot(side[kk].x, side[kk].z) || 1;
      return {
        x: cx, z: cz, m: { x: side[kk].x / sl, z: side[kk].z / sl },
        t: ttVal, s: sc, lift: liftVal, abs: absVal, wPlus, wMinus, buried: Boolean(buried[kk]),
      };
    };
    const addDeckBeam = (
      ax: number, ay: number, az: number,
      bx: number, by: number, bz: number,
      rad: number,
      w4: number[],
      sa: ReturnType<typeof sampleDeckAt>,
      sb: ReturnType<typeof sampleDeckAt>,
    ) => {
      const ex = bx - ax, ey = by - ay, ez = bz - az;
      const el = Math.hypot(ex, ey, ez);
      if (el < 0.2) return;
      const ux = ex / el, uy = ey / el, uz = ez / el;
      let vx = -uz, vy = 0, vz = ux;
      let vl = Math.hypot(vx, vz);
      if (vl < 0.05) { vx = 1; vy = 0; vz = 0; vl = 1; }
      vx /= vl; vz /= vl;
      const wx = uy * vz - uz * vy, wy = uz * vx - ux * vz, wz = ux * vy - uy * vx;
      const offs: [number, number][] = [[-rad, -rad], [rad, -rad], [rad, rad], [-rad, rad]];
      const pA = offs.map(([o1, o2]) => [ax + vx * o1 + wx * o2, ay + vy * o1 + wy * o2, az + vz * o1 + wz * o2]);
      const pB = offs.map(([o1, o2]) => [bx + vx * o1 + wx * o2, by + vy * o1 + wy * o2, bz + vz * o1 + wz * o2]);
      const fNorm: [number, number, number][] = [
        [-wx, -wy, -wz], [vx, vy, vz], [wx, wy, wz], [-vx, -vy, -vz],
      ];
      for (let fi = 0; fi < 4; fi++) {
        const fj = (fi + 1) % 4;
        const [nx, ny, nz] = fNorm[fi];
        const verts: [number[], ReturnType<typeof sampleDeckAt>][] = [
          [pA[fi], sa], [pA[fj], sa], [pB[fj], sb], [pB[fi], sb],
        ];
        const v0 = verts[0][0], v1 = verts[1][0], v2 = verts[2][0];
        const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
        const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
        const dotN = (e1y * e2z - e1z * e2y) * nx + (e1z * e2x - e1x * e2z) * ny + (e1x * e2y - e1y * e2x) * nz;
        const order = dotN >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
        for (const idx of order) {
          const [vp, sm] = verts[idx];
          put(vp[0], vp[1], vp[2], nx, ny, nz, w4, sm.t, sm.s, { x: sm.x, z: sm.z }, sm.lift, sm.abs);
        }
      }
    };

    // 고가·하천 철교 전철주(catenary pole) 및 전차선(contact + messenger wire)
    if (needDeckBeams && rawDeck.isRail && len >= 30) {
      const skipPortalPoles = bStruct === 'truss' || bStruct === 'arch';
      const poleH = 6.2, beamH = 5.65, wireH = 5.15, msgH = 5.75, pw = 0.20;
      const sList: number[] = [];
      if (len < 60) {
        sList.push(len * 0.2, len * 0.8);
      } else {
        for (let s = 20; s < len - 10; s += 40) sList.push(s);
      }
      let prevSm: ReturnType<typeof sampleDeckAt> | null = null;
      for (const s of sList) {
        const sm = sampleDeckAt(s);
        if (sm.buried) { prevSm = null; continue; }
        const mx = sm.m.x, mz = sm.m.z;
        const wL = -sm.wMinus + 0.32, wR = sm.wPlus - 0.32;
        if (!skipPortalPoles) {
          const tx = -mz, tz = mx;
          const emitBox = (u0: number, u1: number, y0: number, y1: number, f0: number, f1: number) => {
            const v = (u: number, y: number, ff: number): [number, number, number] => [
              sm.x + mx * u + tx * ff, y, sm.z + mz * u + tz * ff,
            ];
            const fQuad = (c: [number, number, number][], nx: number, ny: number, nz: number) => {
              for (const idx of [0, 1, 2, 0, 2, 3]) {
                put(c[idx][0], c[idx][1], c[idx][2], nx, ny, nz, steelMat, sm.t, sm.s, { x: sm.x, z: sm.z }, sm.lift, sm.abs);
              }
            };
            fQuad([v(u0, y0, f1), v(u1, y0, f1), v(u1, y1, f1), v(u0, y1, f1)], tx, 0, tz);
            fQuad([v(u1, y0, f0), v(u0, y0, f0), v(u0, y1, f0), v(u1, y1, f0)], -tx, 0, -tz);
            fQuad([v(u1, y0, f1), v(u1, y0, f0), v(u1, y1, f0), v(u1, y1, f1)], mx, 0, mz);
            fQuad([v(u0, y0, f0), v(u0, y0, f1), v(u0, y1, f1), v(u0, y1, f0)], -mx, 0, -mz);
            fQuad([v(u0, y1, f1), v(u1, y1, f1), v(u1, y1, f0), v(u0, y1, f0)], 0, 1, 0);
          };
          emitBox(wL - pw, wL + pw, 0, poleH, -pw, pw);
          emitBox(wR - pw, wR + pw, 0, poleH, -pw, pw);
          emitBox(wL, wR, beamH - 0.15, beamH + 0.15, -0.13, 0.13);
        }
        if (prevSm && sm.s - prevSm.s <= 48) {
          const spanW = sm.wPlus + sm.wMinus;
          const wireUs: [number, number][] = spanW > 6.5
            ? [[-prevSm.wMinus * 0.45, -sm.wMinus * 0.45], [prevSm.wPlus * 0.45, sm.wPlus * 0.45]]
            : [[(prevSm.wPlus - prevSm.wMinus) * 0.5, (sm.wPlus - sm.wMinus) * 0.5]];
          for (const [uA, uB] of wireUs) {
            const ax = prevSm.x + prevSm.m.x * uA, az = prevSm.z + prevSm.m.z * uA;
            const bx = sm.x + mx * uB, bz = sm.z + mz * uB;
            addDeckBeam(ax, wireH, az, bx, wireH, bz, 0.05, steelMat, prevSm, sm);
            addDeckBeam(ax, msgH, az, bx, msgH, bz, 0.04, steelMat, prevSm, sm);
          }
        }
        prevSm = sm;
      }
    }

    // RDN1 v3 교량 상부 구조물 (arch · truss · cable-stayed · suspension)
    if (hasSpecialStruct && len >= 25) {
      const sidesToBuild: number[] = [];
      if (!half[1].joined) sidesToBuild.push(1);
      if (!half[0].joined) sidesToBuild.push(-1);
      if (sidesToBuild.length === 0) sidesToBuild.push(1, -1);
      const edgeOff = (sm: ReturnType<typeof sampleDeckAt>, sg: number) => (sg > 0 ? sm.wPlus : -sm.wMinus);

      if (bStruct === 'arch') {
        const archH = Math.min(26, Math.max(8, len * 0.16));
        const segs = Math.max(8, Math.min(24, Math.round(len / 12)));
        for (let i = 0; i < segs; i++) {
          const u0 = i / segs, u1 = (i + 1) / segs;
          const s0 = sampleDeckAt(u0 * len), s1 = sampleDeckAt(u1 * len);
          const y0 = 4 * archH * u0 * (1 - u0), y1 = 4 * archH * u1 * (1 - u1);
          for (const sg of sidesToBuild) {
            const w0 = edgeOff(s0, sg), w1 = edgeOff(s1, sg);
            const x0 = s0.x + s0.m.x * w0, z0 = s0.z + s0.m.z * w0;
            const x1 = s1.x + s1.m.x * w1, z1 = s1.z + s1.m.z * w1;
            addDeckBeam(x0, y0, z0, x1, y1, z1, 0.42, steelMat, s0, s1);
            if (i > 0 && y0 > 1.2) addDeckBeam(x0, 0, z0, x0, y0, z0, 0.14, steelMat, s0, s0);
          }
          if (i > 0 && y0 > 6.5 && sidesToBuild.length === 2) {
            const wp = edgeOff(s0, 1), wm = edgeOff(s0, -1);
            addDeckBeam(s0.x + s0.m.x * wm, y0, s0.z + s0.m.z * wm, s0.x + s0.m.x * wp, y0, s0.z + s0.m.z * wp, 0.24, steelMat, s0, s0);
          }
        }
      } else if (bStruct === 'truss') {
        const trussH = 7.5;
        const segs = Math.max(4, Math.min(36, Math.round(len / 12)));
        for (let i = 0; i < segs; i++) {
          const s0 = sampleDeckAt((i / segs) * len), s1 = sampleDeckAt(((i + 1) / segs) * len);
          for (const sg of sidesToBuild) {
            const w0 = edgeOff(s0, sg), w1 = edgeOff(s1, sg);
            const x0 = s0.x + s0.m.x * w0, z0 = s0.z + s0.m.z * w0;
            const x1 = s1.x + s1.m.x * w1, z1 = s1.z + s1.m.z * w1;
            addDeckBeam(x0, trussH, z0, x1, trussH, z1, 0.32, steelMat, s0, s1);
            addDeckBeam(x0, 0, z0, x0, trussH, z0, 0.24, steelMat, s0, s0);
            if (i === segs - 1) addDeckBeam(x1, 0, z1, x1, trussH, z1, 0.24, steelMat, s1, s1);
            if (i % 2 === 0) addDeckBeam(x0, 0, z0, x1, trussH, z1, 0.20, steelMat, s0, s1);
            else addDeckBeam(x0, trussH, z0, x1, 0, z1, 0.20, steelMat, s0, s1);
          }
          if (sidesToBuild.length === 2) {
            const wp = edgeOff(s0, 1), wm = edgeOff(s0, -1);
            addDeckBeam(s0.x + s0.m.x * wm, trussH, s0.z + s0.m.z * wm, s0.x + s0.m.x * wp, trussH, s0.z + s0.m.z * wp, 0.24, steelMat, s0, s0);
          }
        }
      } else if (bStruct === 'cable-stayed' || bStruct === 'suspension') {
        const pylonH = Math.min(48, Math.max(18, len * 0.22));
        const pylonUs = len >= 180 ? [0.3, 0.7] : [0.5];
        for (const pu of pylonUs) {
          const sp = sampleDeckAt(pu * len);
          const wp = edgeOff(sp, 1), wm = edgeOff(sp, -1);
          const pxP = sp.x + sp.m.x * wp, pzP = sp.z + sp.m.z * wp;
          const pxM = sp.x + sp.m.x * wm, pzM = sp.z + sp.m.z * wm;
          for (const sg of sidesToBuild) {
            const wOff = edgeOff(sp, sg);
            const px = sp.x + sp.m.x * wOff, pz = sp.z + sp.m.z * wOff;
            addDeckBeam(px, -thick, pz, px, pylonH, pz, 0.95, plain, sp, sp);
          }
          if (sidesToBuild.length === 2) {
            addDeckBeam(pxM, pylonH - 1.2, pzM, pxP, pylonH - 1.2, pzP, 0.75, plain, sp, sp);
            addDeckBeam(pxM, pylonH * 0.55, pzM, pxP, pylonH * 0.55, pzP, 0.55, plain, sp, sp);
          }
          const reachSpan = len >= 180 ? len * 0.28 : len * 0.45;
          const nCables = Math.max(3, Math.min(8, Math.round(reachSpan / 14)));
          for (let ci = 1; ci <= nCables; ci++) {
            const frac = ci / (nCables + 0.5);
            const anchorY = pylonH * (0.62 + 0.34 * (1 - frac));
            for (const dirSign of [-1, 1]) {
              const scPos = pu * len + dirSign * frac * reachSpan;
              if (scPos < 4 || scPos > len - 4) continue;
              const sa = sampleDeckAt(scPos);
              for (const sg of sidesToBuild) {
                const wP = edgeOff(sp, sg), wA = edgeOff(sa, sg);
                addDeckBeam(
                  sp.x + sp.m.x * wP, anchorY, sp.z + sp.m.z * wP,
                  sa.x + sa.m.x * wA, 0.5, sa.z + sa.m.z * wA,
                  0.11, steelMat, sp, sa,
                );
              }
            }
          }
        }
      }
    }

    // 교각 (교량 및 도심 고가)
    if (isViaduct && !rawDeck.hasPiers) continue;
    const free = len - 2 * ABUT_M;
    const piers = free < 20 ? 0 : Math.max(1, Math.round(free / PIER_STEP_M) - 1);
    const findPierSeg = (sPos: number): number => {
      let idx = 1;
      while (idx < n - 1 && along[idx] < sPos) idx++;
      return idx;
    };
    for (let q = 1; q <= piers; q++) {
      let s = ABUT_M + (free * q) / (piers + 1);
      let k = findPierSeg(s);
      if (rawDeck.pierBlocked) {
        const origIdx = Math.min(rawDeck.pierBlocked.length - 1, Math.max(0, Math.round((s / Math.max(1, len)) * (rawDeck.pierBlocked.length - 1))));
        if (rawDeck.pierBlocked[origIdx]) {
          let resolved = false;
          for (const shift of [10, -10]) {
            const cand = s + shift;
            if (cand < ABUT_M || cand > len - ABUT_M) continue;
            const cIdx = Math.min(rawDeck.pierBlocked.length - 1, Math.max(0, Math.round((cand / Math.max(1, len)) * (rawDeck.pierBlocked.length - 1))));
            if (!rawDeck.pierBlocked[cIdx]) { s = cand; k = findPierSeg(cand); resolved = true; break; }
          }
          if (!resolved) continue;
        }
      }
      const f = (s - along[k - 1]) / Math.max(1e-3, along[k] - along[k - 1]);
      const p0 = pts[k - 1], p1 = pts[k];
      const pierLift = lifts ? lifts[k - 1] + (lifts[k] - lifts[k - 1]) * f : undefined;
      if (isViaduct && (pierLift ?? 0) < 5.5) continue;
      const pierAbs = absElevM ? absElevM[k - 1] + (absElevM[k] - absElevM[k - 1]) * f : undefined;
      const cx = p0.x + (p1.x - p0.x) * f, cz = p0.z + (p1.z - p0.z) * f;
      if (freeSpans.length && spanned(cx, cz, pierAbs)) continue;
      const foot = (pierLift ?? 0) >= LIFT_FULL_M && pierAbs !== undefined ? clamp(pierAbs + 4, FOOT_M, FOOT_MAX_M) : FOOT_M;
      const tVal = tArr[k - 1] + (tArr[k] - tArr[k - 1]) * f;
      const pierCenter: XZ = { x: cx, z: cz };
      const m = side[k], ax = { x: m.z, z: -m.x }, hw = h * 0.7, ht = PIER_THICK_M * 0.5;
      const corner = [[-hw, -ht], [hw, -ht], [hw, ht], [-hw, ht]].map(([u, v]) => ({
        x: cx + m.x * u + ax.x * v,
        z: cz + m.z * u + ax.z * v,
      }));
      for (let i = 0; i < 4; i++) {
        const a = corner[i], b = corner[(i + 1) % 4], l = dist(a, b);
        let nx = (b.z - a.z) / l, nz = -(b.x - a.x) / l;
        if (nx * ((a.x + b.x) / 2 - cx) + nz * ((a.z + b.z) / 2 - cz) < 0) { nx = -nx; nz = -nz; }
        const c = [[a, -thick], [a, -foot], [b, -foot], [b, -thick]] as [XZ, number][];
        const wx = -(b.z - a.z), wz = b.x - a.x;
        const order = wx * nx + wz * nz > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
        for (const o of order) put(c[o][0].x, c[o][1], c[o][0].z, nx, 0, nz, plain, tVal, s, pierCenter, pierLift, pierAbs);
      }
    }
  }

  // ── 4) 산악 터널 출입구 포탈 (평지 지하차도는 위 3a에서 자체 침하 포탈 생성) ──
  if (portals && portals.length > 0) {
    const PORTAL_APPROACH_M = 18;
    const APPROACH_END_H = 0.5;
    const APPROACH_SKIRT = -1.5;
    for (const p of portals) {
      const fx = p.dx, fz = p.dz;
      const rx = fz, rz = -fx;
      const hw = p.widthM * 0.5 + 0.4;
      const ow = hw + PORTAL_WING_W_M;
      const frontF = 0.4, wallW = 0.65;
      // 위로 도로가 지나면 그 노면 밑까지만
      const over = p.absElevM !== undefined ? roofNear(roofs, p.x, p.z, ow + PORTAL_APPROACH_M) : [];
      const under = (h: number, us: number[], fs: number[]) => {
        if (over.length) for (const u of us) for (const f of fs) h = Math.min(h, roofOver(over, p.x + rx * u + fx * f, p.z + rz * u + fz * f, p.absElevM!));
        return h;
      };
      const hTop = under(PORTAL_OPEN_H_M + PORTAL_HEAD_EXTRA_H_M, [-ow, -hw / 2, 0, hw / 2, ow], [frontF, -PORTAL_DEPTH_M / 2, -PORTAL_DEPTH_M]);
      const hOpen = Math.min(PORTAL_OPEN_H_M, hTop - 0.4);
      const [hL, hR] = [-1, 1].map((sg) => under(hOpen, [sg * (hw + wallW / 2)], [frontF, 3, 6, 9, 12, 15, PORTAL_APPROACH_M]));
      const portalT = p.absElevM !== undefined ? DECK_ABS_T_BASE + p.absElevM : 3.0;
      const putP = (u: number, y: number, f: number, nx: number, ny: number, nz: number, w4: number[]) => {
        pos.push(p.x + rx * u + fx * f, y, p.z + rz * u + fz * f);
        nor.push(nx, ny, nz);
        gnd.push(p.x, p.z);
        wall.push(...w4);
        ab.push(p.x, p.z, p.x, p.z);
        tt.push(portalT);
        en.push(0, 0, 0);
      };
      const quadP = (c: [number, number, number][], nx: number, ny: number, nz: number, w4: number[]) => {
        const toW = (v: [number, number, number]): [number, number, number] => [
          p.x + rx * v[0] + fx * v[2], v[1], p.z + rz * v[0] + fz * v[2],
        ];
        const v0 = toW(c[0]), v1 = toW(c[1]), v2 = toW(c[2]);
        const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
        const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
        const dotN = (e1y * e2z - e1z * e2y) * nx + (e1z * e2x - e1x * e2z) * ny + (e1x * e2y - e1y * e2x) * nz;
        const order = dotN >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
        for (const i of order) putP(c[i][0], c[i][1], c[i][2], nx, ny, nz, w4);
      };
      quadP([[-ow, hOpen, frontF], [ow, hOpen, frontF], [ow, hTop, frontF], [-ow, hTop, frontF]], fx, 0, fz, plain);
      quadP([[-ow, hTop, frontF], [ow, hTop, frontF], [ow, hTop, -PORTAL_DEPTH_M], [-ow, hTop, -PORTAL_DEPTH_M]], 0, 1, 0, plain);
      quadP([[ow, hOpen, -PORTAL_DEPTH_M], [-ow, hOpen, -PORTAL_DEPTH_M], [-ow, hTop, -PORTAL_DEPTH_M], [ow, hTop, -PORTAL_DEPTH_M]], -fx, 0, -fz, plain);
      quadP([[-ow, APPROACH_SKIRT, frontF], [-hw, APPROACH_SKIRT, frontF], [-hw, hOpen, frontF], [-ow, hOpen, frontF]], fx, 0, fz, plain);
      quadP([[hw, APPROACH_SKIRT, frontF], [ow, APPROACH_SKIRT, frontF], [ow, hOpen, frontF], [hw, hOpen, frontF]], fx, 0, fz, plain);
      quadP([[-ow, APPROACH_SKIRT, -PORTAL_DEPTH_M], [-ow, APPROACH_SKIRT, frontF], [-ow, hTop, frontF], [-ow, hTop, -PORTAL_DEPTH_M]], -rx, 0, -rz, plain);
      quadP([[ow, APPROACH_SKIRT, frontF], [ow, APPROACH_SKIRT, -PORTAL_DEPTH_M], [ow, hTop, -PORTAL_DEPTH_M], [ow, hTop, frontF]], rx, 0, rz, plain);
      const lOut = -hw - wallW, rOut = hw + wallW;
      quadP([[lOut, APPROACH_SKIRT, frontF], [lOut, APPROACH_SKIRT, PORTAL_APPROACH_M], [lOut, APPROACH_END_H, PORTAL_APPROACH_M], [lOut, hL, frontF]], -rx, 0, -rz, plain);
      quadP([[lOut, hL, frontF], [lOut, APPROACH_END_H, PORTAL_APPROACH_M], [-hw, APPROACH_END_H, PORTAL_APPROACH_M], [-hw, hL, frontF]], 0, 1, 0, plain);
      quadP([[-hw, APPROACH_SKIRT, PORTAL_APPROACH_M], [-hw, APPROACH_SKIRT, frontF], [-hw, hL, frontF], [-hw, APPROACH_END_H, PORTAL_APPROACH_M]], rx, 0, rz, plain);
      quadP([[rOut, APPROACH_SKIRT, PORTAL_APPROACH_M], [rOut, APPROACH_SKIRT, frontF], [rOut, hR, frontF], [rOut, APPROACH_END_H, PORTAL_APPROACH_M]], rx, 0, rz, plain);
      quadP([[hw, hR, frontF], [hw, APPROACH_END_H, PORTAL_APPROACH_M], [rOut, APPROACH_END_H, PORTAL_APPROACH_M], [rOut, hR, frontF]], 0, 1, 0, plain);
      quadP([[hw, APPROACH_SKIRT, frontF], [hw, APPROACH_SKIRT, PORTAL_APPROACH_M], [hw, APPROACH_END_H, PORTAL_APPROACH_M], [hw, hR, frontF]], -rx, 0, -rz, plain);
      quadP([[-hw, 0, frontF - 0.15], [hw, 0, frontF - 0.15], [hw, hOpen, frontF - 0.15], [-hw, hOpen, frontF - 0.15]], fx, 0, fz, darkOpening);
    }
  }

  // ── 5) RDN1 v3 도로 부속 구조물 (방음벽 · 방음터널 · 옹벽 · 가드레일 · 요금소 · 갠트리) ──
  if (attachedProps) {
    const glassMat = [-1, -1, -3, 0];
    const steelMat = [-1, -1, -4, 0];
    const putProp = (x: number, y: number, z: number, nx: number, ny: number, nz: number, w4: number[], cx: number, cz: number, zM: number | null) => {
      pos.push(x, y, z); nor.push(nx, ny, nz); gnd.push(cx, cz); wall.push(...w4);
      ab.push(cx, cz, cx, cz);
      tt.push(zM !== null ? DECK_ABS_T_BASE + zM : 3.0);
      en.push(0, 0, 0);
    };
    /** 두 점(절대 고도) 사이의 네모 부재 */
    const addMember = (p0: XZ, p1: XZ, z0: number, z1: number, rad: number, w4: number[]) => {
      const ex = p1.x - p0.x, ey = z1 - z0, ez = p1.z - p0.z, el = Math.hypot(ex, ey, ez);
      if (el < 0.2) return;
      const ux = ex / el, uy = ey / el, uz = ez / el;
      let vx = -uz, vz = ux, vl = Math.hypot(vx, vz);
      if (vl < 0.05) { vx = 1; vz = 0; vl = 1; }
      vx /= vl; vz /= vl;
      const wx = uy * vz, wy = uz * vx - ux * vz, wz = -uy * vx;
      const offs = [[-rad, -rad], [rad, -rad], [rad, rad], [-rad, rad]];
      const norm = [[-wx, -wy, -wz], [vx, 0, vz], [wx, wy, wz], [-vx, 0, -vz]];
      for (let i = 0; i < 4; i++) {
        const o = [offs[i], offs[(i + 1) % 4]], nn = norm[i];
        const at = (q: number): [number, number, number] => {
          const [o1, o2] = o[q === 0 || q === 3 ? 0 : 1], p = q < 2 ? p0 : p1;
          return [p.x + vx * o1 + wx * o2, wy * o2, p.z + vz * o1 + wz * o2];
        };
        const c = [at(0), at(1), at(2), at(3)], dy = [0, 0, ey, ey];
        const e1x = c[1][0] - c[0][0], e1y = c[1][1] - c[0][1], e1z = c[1][2] - c[0][2];
        const e2x = c[2][0] - c[0][0], e2y = c[2][1] + dy[2] - c[0][1], e2z = c[2][2] - c[0][2];
        const dotN = (e1y * e2z - e1z * e2y) * nn[0] + (e1z * e2x - e1x * e2z) * nn[1] + (e1x * e2y - e1y * e2x) * nn[2];
        for (const q of dotN >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]) {
          const p = q < 2 ? p0 : p1;
          putProp(c[q][0], c[q][1], c[q][2], nn[0], nn[1], nn[2], w4, p.x, p.z, q < 2 ? z0 : z1);
        }
      }
    };
    const addWallBand = (
      p0: XZ, p1: XZ, z0: number | null, z1: number | null,
      nx: number, nz: number, halfT: number, yBot: number, yTop: number, w4: number[],
    ) => {
      const qv = (c: [XZ, number | null, number, number][], fnx: number, fny: number, fnz: number) => {
        for (const idx of [0, 1, 2, 0, 2, 3]) {
          const [pt, zm, off, yy] = c[idx];
          putProp(pt.x + nx * off, yy, pt.z + nz * off, fnx, fny, fnz, w4, pt.x, pt.z, zm);
        }
      };
      qv([[p0, z0, halfT, yBot], [p1, z1, halfT, yBot], [p1, z1, halfT, yTop], [p0, z0, halfT, yTop]], nx, 0, nz);
      qv([[p1, z1, -halfT, yBot], [p0, z0, -halfT, yBot], [p0, z0, -halfT, yTop], [p1, z1, -halfT, yTop]], -nx, 0, -nz);
      qv([[p0, z0, -halfT, yTop], [p0, z0, halfT, yTop], [p1, z1, halfT, yTop], [p1, z1, -halfT, yTop]], 0, 1, 0);
    };
    for (const pl of attachedProps.propLines) {
      const nPts = pl.pts.length;
      if (nPts < 2) continue;
      const h = pl.heightM;
      if (pl.kind === 'platform') {
        type CanopySlice = { cx: number; cz: number; ux: number; uz: number; vx: number; vz: number; hw: number; zM: number | null };
        const emitCanopy = (slices: CanopySlice[]) => {
          if (slices.length < 2) return;
          const yEdge = h + 3.45;
          const yPeak = h + 3.72;
          const quadC = (c: [number, number, number, number, number, number | null][], fnx: number, fny: number, fnz: number, w4: number[]) => {
            const v0 = c[0], v1 = c[1], v2 = c[2];
            const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
            const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
            const dotN = (e1y * e2z - e1z * e2y) * fnx + (e1z * e2x - e1x * e2z) * fny + (e1x * e2y - e1y * e2x) * fnz;
            const ord = dotN >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
            for (const idx of ord) {
              const [x, y, z, gx, gz, zm] = c[idx];
              putProp(x, y, z, fnx, fny, fnz, w4, gx, gz, zm);
            }
          };
          const boxC = (sl: CanopySlice, u0: number, u1: number, v0: number, v1: number, y0: number, y1: number, w4: number[]) => {
            const pt = (u: number, v: number, y: number): [number, number, number, number, number, number | null] => [
              sl.cx + sl.ux * u + sl.vx * v, y, sl.cz + sl.uz * u + sl.vz * v, sl.cx, sl.cz, sl.zM,
            ];
            quadC([pt(u1, v0, y0), pt(u1, v1, y0), pt(u1, v1, y1), pt(u1, v0, y1)], sl.ux, 0, sl.uz, w4);
            quadC([pt(u0, v1, y0), pt(u0, v0, y0), pt(u0, v0, y1), pt(u0, v1, y1)], -sl.ux, 0, -sl.uz, w4);
            quadC([pt(u0, v1, y0), pt(u1, v1, y0), pt(u1, v1, y1), pt(u0, v1, y1)], sl.vx, 0, sl.vz, w4);
            quadC([pt(u1, v0, y0), pt(u0, v0, y0), pt(u0, v0, y1), pt(u1, v0, y1)], -sl.vx, 0, -sl.vz, w4);
            quadC([pt(u0, v0, y1), pt(u1, v0, y1), pt(u1, v1, y1), pt(u0, v1, y1)], 0, 1, 0, w4);
          };
          for (const sl of slices) {
            // 중앙 강재 기둥 + 지붕 횡보
            boxC(sl, -0.14, 0.14, -0.14, 0.14, h, yPeak - 0.12, steelMat);
            boxC(sl, -0.10, 0.10, -sl.hw, sl.hw, yEdge - 0.14, yEdge, steelMat);
          }
          for (let i = 1; i < slices.length; i++) {
            const a = slices[i - 1], b = slices[i];
            if (Math.hypot(b.cx - a.cx, b.cz - a.cz) > 24) continue;
            const ptA = (v: number, y: number): [number, number, number, number, number, number | null] => [
              a.cx + a.vx * v, y, a.cz + a.vz * v, a.cx, a.cz, a.zM,
            ];
            const ptB = (v: number, y: number): [number, number, number, number, number, number | null] => [
              b.cx + b.vx * v, y, b.cz + b.vz * v, b.cx, b.cz, b.zM,
            ];
            // 박공형 유리 지붕 윗면 + 강재 하면
            quadC([ptA(-a.hw, yEdge), ptA(0, yPeak), ptB(0, yPeak), ptB(-b.hw, yEdge)], 0, 1, 0, glassMat);
            quadC([ptA(0, yPeak), ptA(a.hw, yEdge), ptB(b.hw, yEdge), ptB(0, yPeak)], 0, 1, 0, glassMat);
            quadC([ptA(-a.hw, yEdge - 0.10), ptA(0, yPeak - 0.10), ptB(0, yPeak - 0.10), ptB(-b.hw, yEdge - 0.10)], 0, -1, 0, steelMat);
            quadC([ptA(0, yPeak - 0.10), ptA(a.hw, yEdge - 0.10), ptB(b.hw, yEdge - 0.10), ptB(0, yPeak - 0.10)], 0, -1, 0, steelMat);
            // 양측 강재 처마 테두리
            quadC([ptA(a.hw, yEdge - 0.14), ptB(b.hw, yEdge - 0.14), ptB(b.hw, yEdge + 0.08), ptA(a.hw, yEdge + 0.08)], a.vx, 0, a.vz, steelMat);
            quadC([ptB(-b.hw, yEdge - 0.14), ptA(-a.hw, yEdge - 0.14), ptA(-a.hw, yEdge + 0.08), ptB(-b.hw, yEdge + 0.08)], -a.vx, 0, -a.vz, steelMat);
          }
        };

        const isClosed = nPts >= 4 && dist(pl.pts[0], pl.pts[nPts - 1]) < 0.8;
        if (isClosed) {
          const ring = pl.pts.slice(0, nPts - 1);
          const rz = pl.absElevM.slice(0, nPts - 1);
          const m = ring.length;
          // 부호가 있는 면적(XZ 평면)으로 시계/반시계 통일
          let area2 = 0;
          for (let i = 0; i < m; i++) {
            const a = ring[i], b = ring[(i + 1) % m];
            area2 += a.x * b.z - b.x * a.z;
          }
          const ptsCCW = area2 >= 0 ? ring : [...ring].reverse();
          const zCCW = area2 >= 0 ? rz : [...rz].reverse();
          // 측면 콘크리트 벽(-0.8m ~ h)
          for (let i = 0; i < m; i++) {
            const j = (i + 1) % m;
            const a = ptsCCW[i], b = ptsCCW[j];
            const sl = dist(a, b);
            if (sl < 0.2) continue;
            const wnx = (b.z - a.z) / sl, wnz = -(b.x - a.x) / sl;
            const za = zCCW[i] ?? null, zb = zCCW[j] ?? null;
            const sideV: [XZ, number | null, number][] = [[a, za, -0.8], [b, zb, -0.8], [b, zb, h], [a, za, h]];
            for (const idx of [0, 1, 2, 0, 2, 3]) {
              const [pt, zm, yy] = sideV[idx];
              putProp(pt.x, yy, pt.z, wnx, 0, wnz, plain, pt.x, pt.z, zm);
            }
          }
          // 윗면 승강장 슬래브: 이어클리핑(최대 160정점, 초과 시 중심 팬)
          if (m >= 3 && m <= 160) {
            const rem = ptsCCW.map((_, idx) => idx);
            const cross2 = (o: XZ, a: XZ, b: XZ) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
            const inTri = (p: XZ, a: XZ, b: XZ, c: XZ) =>
              cross2(a, b, p) >= 0 && cross2(b, c, p) >= 0 && cross2(c, a, p) >= 0;
            // 잇는 선이 가장 짧은 귀부터 잘라, 긴 승강장이 끝에서 끝까지 가는 바늘 모양 삼각형이 되지 않게
            while (rem.length > 2) {
              const R = rem.length;
              let best = -1, bestL = Infinity;
              for (let i = 0; i < R; i++) {
                const i0 = rem[(i + R - 1) % R], i1 = rem[i], i2 = rem[(i + 1) % R];
                const a = ptsCCW[i0], b = ptsCCW[i1], c = ptsCCW[i2];
                const l = (c.x - a.x) * (c.x - a.x) + (c.z - a.z) * (c.z - a.z);
                if (l >= bestL || cross2(a, b, c) <= 1e-4) continue;
                if (!rem.some((ik) => ik !== i0 && ik !== i1 && ik !== i2 && inTri(ptsCCW[ik], a, b, c))) { best = i; bestL = l; }
              }
              if (best < 0) break;
              for (const idx of [rem[(best + R - 1) % R], rem[(best + 1) % R], rem[best]]) {
                const pt = ptsCCW[idx];
                putProp(pt.x, h, pt.z, 0, 1, 0, plain, pt.x, pt.z, zCCW[idx] ?? null);
              }
              rem.splice(best, 1);
            }
          } else if (m >= 3) {
            let cx = 0, cz = 0, zs = 0, zc = 0;
            for (let i = 0; i < m; i++) { cx += ptsCCW[i].x; cz += ptsCCW[i].z; if (zCCW[i] !== null) { zs += zCCW[i]!; zc++; } }
            cx /= m; cz /= m;
            const czm = zc > 0 ? zs / zc : null;
            for (let i = 0; i < m; i++) {
              const j = (i + 1) % m;
              putProp(cx, h, cz, 0, 1, 0, plain, cx, cz, czm);
              putProp(ptsCCW[j].x, h, ptsCCW[j].z, 0, 1, 0, plain, ptsCCW[j].x, ptsCCW[j].z, zCCW[j] ?? null);
              putProp(ptsCCW[i].x, h, ptsCCW[i].z, 0, 1, 0, plain, ptsCCW[i].x, ptsCCW[i].z, zCCW[i] ?? null);
            }
          }
          // 폴리곤 승강장 캐노피(지붕 + 기둥): 2D 주축(PCA) 따라 14m 간격 단면 교차로 곡선 승강장도 내부 맞춤
          if (m >= 3) {
            let cx = 0, cz = 0;
            for (let i = 0; i < m; i++) { cx += ptsCCW[i].x; cz += ptsCCW[i].z; }
            cx /= m; cz /= m;
            let cxx = 0, cxz = 0, czz = 0;
            for (let i = 0; i < m; i++) {
              const dx = ptsCCW[i].x - cx, dz = ptsCCW[i].z - cz;
              cxx += dx * dx; cxz += dx * dz; czz += dz * dz;
            }
            const ang = 0.5 * Math.atan2(2 * cxz, cxx - czz);
            const ux = Math.cos(ang), uz = Math.sin(ang);
            const vx = -uz, vz = ux;
            const uProj = new Float64Array(m), vProj = new Float64Array(m);
            let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
            for (let i = 0; i < m; i++) {
              const dx = ptsCCW[i].x - cx, dz = ptsCCW[i].z - cz;
              const u = dx * ux + dz * uz, v = dx * vx + dz * vz;
              uProj[i] = u; vProj[i] = v;
              if (u < uMin) uMin = u; if (u > uMax) uMax = u;
              if (v < vMin) vMin = v; if (v > vMax) vMax = v;
            }
            const pLen = uMax - uMin, pWid = vMax - vMin;
            if (pLen >= 20 && pWid >= 2.2) {
              const u0 = uMin + pLen * 0.10, u1 = uMax - pLen * 0.10;
              const nSegs = Math.max(1, Math.round((u1 - u0) / 14));
              const slices: CanopySlice[] = [];
              for (let si = 0; si <= nSegs; si++) {
                const u = u0 + ((u1 - u0) * si) / nSegs;
                let vLo = Infinity, vHi = -Infinity, zSum = 0, zCnt = 0, hits = 0;
                for (let i = 0; i < m; i++) {
                  const j = (i + 1) % m;
                  const ua = uProj[i], ub = uProj[j];
                  if ((ua <= u && ub > u) || (ub <= u && ua > u)) {
                    const f = (u - ua) / (ub - ua);
                    const vv = vProj[i] + (vProj[j] - vProj[i]) * f;
                    if (vv < vLo) vLo = vv;
                    if (vv > vHi) vHi = vv;
                    hits++;
                    const za = zCCW[i], zb = zCCW[j];
                    if (za !== null && zb !== null) { zSum += za + (zb - za) * f; zCnt++; }
                    else if (za !== null) { zSum += za; zCnt++; }
                    else if (zb !== null) { zSum += zb; zCnt++; }
                  }
                }
                if (hits < 2) continue;
                const hw = Math.min((vHi - vLo) * 0.44, 4.2);
                if (hw < 0.9) continue;
                const vMid = (vLo + vHi) * 0.5;
                slices.push({
                  cx: cx + ux * u + vx * vMid,
                  cz: cz + uz * u + vz * vMid,
                  ux, uz, vx, vz, hw,
                  zM: zCnt > 0 ? zSum / zCnt : null,
                });
              }
              emitCanopy(slices);
            }
          }
        } else {
          // 선형 승강장(LineString): 폭 3.2m 콘크리트 덱 + 캐노피
          const halfPlat = 1.6;
          const pAlong = [0];
          for (let k = 1; k < nPts; k++) {
            const p0 = pl.pts[k - 1], p1 = pl.pts[k];
            const l = dist(p0, p1);
            pAlong.push(pAlong[k - 1] + l);
            if (l < 0.3) continue;
            const nx = -(p1.z - p0.z) / l, nz = (p1.x - p0.x) / l;
            const z0 = pl.absElevM[k - 1] ?? null, z1 = pl.absElevM[k] ?? null;
            addWallBand(p0, p1, z0, z1, nx, nz, halfPlat, -0.8, h, plain);
          }
          const pLen = pAlong[nPts - 1];
          if (pLen >= 20) {
            const s0 = pLen * 0.10, s1 = pLen * 0.90;
            const nSegs = Math.max(1, Math.round((s1 - s0) / 14));
            const slices: CanopySlice[] = [];
            for (let si = 0; si <= nSegs; si++) {
              const sPos = s0 + ((s1 - s0) * si) / nSegs;
              let kk = 1;
              while (kk < nPts - 1 && pAlong[kk] < sPos) kk++;
              const p0 = pl.pts[kk - 1], p1 = pl.pts[kk];
              const segL = Math.max(1e-3, pAlong[kk] - pAlong[kk - 1]);
              const ff = clamp((sPos - pAlong[kk - 1]) / segL, 0, 1);
              const ux = (p1.x - p0.x) / segL, uz = (p1.z - p0.z) / segL;
              const vx = -uz, vz = ux;
              const z0 = pl.absElevM[kk - 1] ?? null, z1 = pl.absElevM[kk] ?? null;
              const zM = z0 !== null && z1 !== null ? z0 + (z1 - z0) * ff : (z0 ?? z1);
              slices.push({
                cx: p0.x + (p1.x - p0.x) * ff,
                cz: p0.z + (p1.z - p0.z) * ff,
                ux, uz, vx, vz, hw: 1.45, zM,
              });
            }
            emitCanopy(slices);
          }
        }
        continue;
      }
      if (pl.kind === 'bridge_span') continue;
      if (pl.kind === 'bridge_member' || pl.kind === 'bridge_tower') {
        for (let k = 1; k < nPts; k++) {
          const z0 = pl.absElevM[k - 1], z1 = pl.absElevM[k];
          if (z0 !== null && z1 !== null) addMember(pl.pts[k - 1], pl.pts[k], z0, z1, h * 0.5, pl.kind === 'bridge_tower' ? plain : steelMat);
        }
        continue;
      }
      for (let k = 1; k < nPts; k++) {
        const p0 = pl.pts[k - 1], p1 = pl.pts[k];
        const l = dist(p0, p1);
        if (l < 0.3) continue;
        const nx = -(p1.z - p0.z) / l, nz = (p1.x - p0.x) / l;
        const z0 = pl.absElevM[k - 1] ?? null, z1 = pl.absElevM[k] ?? null;
        if (pl.kind === 'noise_barrier') {
          const baseH = Math.min(1.2, h * 0.35);
          addWallBand(p0, p1, z0, z1, nx, nz, 0.16, -0.3, baseH, plain);
          if (h > baseH + 0.1) {
            addWallBand(p0, p1, z0, z1, nx, nz, 0.11, baseH, h, glassMat);
            addWallBand(p0, p1, z0, z1, nx, nz, 0.14, h, h + 0.14, steelMat);
          }
        } else if (pl.kind === 'noise_tunnel') {
          const halfSpan = 7.0;
          const wallH = Math.max(4.8, h);
          for (const sg of [-1, 1]) {
            const q0: XZ = { x: p0.x + nx * sg * halfSpan, z: p0.z + nz * sg * halfSpan };
            const q1: XZ = { x: p1.x + nx * sg * halfSpan, z: p1.z + nz * sg * halfSpan };
            addWallBand(q0, q1, z0, z1, nx, nz, 0.2, -0.3, 1.4, plain);
            addWallBand(q0, q1, z0, z1, nx, nz, 0.14, 1.4, wallH, glassMat);
          }
          const roofC: [XZ, number | null, number, number][] = [
            [p0, z0, -halfSpan, wallH], [p0, z0, halfSpan, wallH], [p1, z1, halfSpan, wallH], [p1, z1, -halfSpan, wallH],
          ];
          for (const idx of [0, 1, 2, 0, 2, 3]) {
            const [pt, zm, off, yy] = roofC[idx];
            putProp(pt.x + nx * off, yy, pt.z + nz * off, 0, 1, 0, glassMat, pt.x, pt.z, zm);
          }
          for (const idx of [0, 2, 1, 0, 3, 2]) {
            const [pt, zm, off, yy] = roofC[idx];
            putProp(pt.x + nx * off, yy - 0.18, pt.z + nz * off, 0, -1, 0, steelMat, pt.x, pt.z, zm);
          }
        } else if (pl.kind === 'retaining_wall') {
          addWallBand(p0, p1, z0, z1, nx, nz, 0.30, -1.5, h, plain);
        } else if (pl.kind === 'guard_rail') {
          addWallBand(p0, p1, z0, z1, nx, nz, 0.08, 0.42, Math.max(0.75, h), steelMat);
        } else if (pl.kind === 'jersey_barrier') {
          addWallBand(p0, p1, z0, z1, nx, nz, 0.24, -0.2, Math.max(0.85, h), plain);
        }
      }
    }
    for (const pp of attachedProps.propPoints) {
      const fx = Math.cos(pp.yawRad), fz = Math.sin(pp.yawRad);
      const rx = fz, rz = -fx;
      const hw = Math.max(3.0, pp.widthM * 0.5);
      const h = Math.max(4.5, pp.heightM);
      const putBox = (u0: number, u1: number, y0: number, y1: number, f0: number, f1: number, w4: number[]) => {
        const v = (u: number, y: number, f: number): [number, number, number] => [
          pp.x + rx * u + fx * f, y, pp.z + rz * u + fz * f,
        ];
        const face = (c: [number, number, number][], fnx: number, fny: number, fnz: number) => {
          const v0 = c[0], v1 = c[1], v2 = c[2];
          const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
          const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
          const dotN = (e1y * e2z - e1z * e2y) * fnx + (e1z * e2x - e1x * e2z) * fny + (e1x * e2y - e1y * e2x) * fnz;
          const order = dotN >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
          for (const idx of order) {
            putProp(c[idx][0], c[idx][1], c[idx][2], fnx, fny, fnz, w4, pp.x, pp.z, pp.absElevM);
          }
        };
        face([v(u0, y0, f1), v(u1, y0, f1), v(u1, y1, f1), v(u0, y1, f1)], fx, 0, fz);
        face([v(u1, y0, f0), v(u0, y0, f0), v(u0, y1, f0), v(u1, y1, f0)], -fx, 0, -fz);
        face([v(u1, y0, f1), v(u1, y0, f0), v(u1, y1, f0), v(u1, y1, f1)], rx, 0, rz);
        face([v(u0, y0, f0), v(u0, y0, f1), v(u0, y1, f1), v(u0, y1, f0)], -rx, 0, -rz);
        face([v(u0, y1, f1), v(u1, y1, f1), v(u1, y1, f0), v(u0, y1, f0)], 0, 1, 0);
        face([v(u0, y0, f0), v(u1, y0, f0), v(u1, y0, f1), v(u0, y0, f1)], 0, -1, 0);
      };
      if (pp.kind === 'gantry') {
        putBox(-hw - 0.55, -hw - 0.05, -0.5, h, -0.28, 0.28, steelMat);
        putBox(hw + 0.05, hw + 0.55, -0.5, h, -0.28, 0.28, steelMat);
        putBox(-hw - 0.55, hw + 0.55, h - 1.1, h, -0.35, 0.35, steelMat);
        putBox(-hw * 0.75, hw * 0.75, h - 1.4, h + 0.35, 0.35, 0.45, glassMat);
      } else if (pp.kind === 'toll_booth') {
        const canopyW = hw + 1.4;
        putBox(-canopyW, canopyW, h - 0.9, h, -4.0, 4.0, plain);
        putBox(-canopyW - 0.08, canopyW + 0.08, h - 1.05, h + 0.08, -4.08, -3.92, steelMat);
        putBox(-canopyW - 0.08, canopyW + 0.08, h - 1.05, h + 0.08, 3.92, 4.08, steelMat);
        putBox(-canopyW + 0.3, -canopyW + 1.0, -0.5, h - 0.9, -0.45, 0.45, plain);
        putBox(canopyW - 1.0, canopyW - 0.3, -0.5, h - 0.9, -0.45, 0.45, plain);
        const nIslands = Math.max(1, Math.min(6, Math.round(pp.widthM / 6.5)));
        for (let ii = 0; ii < nIslands; ii++) {
          const u = nIslands === 1 ? 0 : -hw * 0.7 + (ii / (nIslands - 1)) * (hw * 1.4);
          putBox(u - 0.65, u + 0.65, -0.3, 2.7, -2.2, 2.2, plain);
        }
      }
    }
  }

  if (tt.length === 0) return null;
  const mesh = refineDeckVerts([pos, nor, gnd, wall, ab, tt, en].map((a) => Float32Array.from(a)));
  const [positions, normals, groundPos, wallCoords, deckAB, deckT, deckEnd] = mesh, count = deckT.length;
  return {
    positions, normals, groundPos, wallCoords, deckAB, deckT, deckEnd,
    styles: new Float32Array(count).fill(DECK_STYLE),
    buildingCount: 0,
    vertexCount: count,
  };
}

const PARTS = [3, 3, 2, 4, 4, 1, 3], F = 20;   // 자리 · 법선 · 중심 · 겉칠 · 두 둑 · 높이 · 끝
const tKind = (t: number) => (t < 0.5 ? 0 : t >= 5000 ? 1 : t >= 2.5 ? 2 : 3);

/**
 * 긴 삼각형을 변 길이 한도 아래로 나눔(deck_mesh_bake.h refineVerts 와 1:1). 앱 엔진의 깊이는 거리의 로그라, 긴 변의 가운데는 실제보다
 * 가깝게 나와 앞 건물을 뚫고 보임(2027-01-02 오사카역 400 m 승강장). 한도 0.85·√거리 = 가운데가 어긋나는 몫을 거리와 상관없이 1 m 안팎으로.
 * 나눌지는 변의 두 끝만 보고 정하므로 이웃 삼각형과 맞닿은 변도 똑같이 나뉘어 틈이 없음.
 */
function refineDeckVerts(src: Float32Array[]): Float32Array[] {
  const n = src[5].length;
  const plainEnd = (e: number) => e === 0 || (e > 0.05 && e < 0.15) || e > 0.5;   // 뜸 · 땅 옆 · 내려앉음(지하차도 · 옹벽 윗변은 아님)
  const over = (a: Float32Array, b: Float32Array): number => {
    const dx = a[0] - b[0], dz = a[2] - b[2], l2 = dx * dx + dz * dz;
    if (l2 <= 36) return 0;
    const mx = (a[0] + b[0]) / 2, mz = (a[2] + b[2]) / 2, d2 = mx * mx + mz * mz;
    if (!(d2 < 6e4 * 6e4) || !(l2 < 6e4 * 6e4)) return 0;
    const lim = clamp(0.85 * Math.sqrt(Math.sqrt(d2)), 6, 40);
    if (l2 <= lim * lim) return 0;
    const k = tKind(a[16]);
    if (k !== tKind(b[16]) || a[11] !== b[11]) return 0;
    if (k === 3) {   // 두 둑 사이: 같은 둑 · 같은 끝이라야 사잇값이 뜻이 있음(끝은 19 가 0 이면 안 쓰임)
      for (let i = 12; i < 16; i++) if (a[i] !== b[i]) return 0;
      if (a[19] !== 0 && b[19] !== 0 && (a[17] !== b[17] || a[18] !== b[18])) return 0;
    } else if (a[19] !== b[19] && !(plainEnd(a[19]) && plainEnd(b[19]))) return 0;
    return l2;
  };
  const vert = (i: number): Float32Array => {
    const v = new Float32Array(F);
    for (let p = 0, o = 0; p < PARTS.length; o += PARTS[p++]) for (let c = 0; c < PARTS[p]; c++) v[o + c] = src[p][i * PARTS[p] + c];
    return v;
  };
  const out: Float32Array[] = [], todo: Float32Array[][] = [];
  for (let i = 0; i + 2 < n; i += 3) {
    todo.push([vert(i), vert(i + 1), vert(i + 2)]);
    while (todo.length) {
      const [a, b, c] = todo.pop()!;
      const ab = over(a, b), bc = over(b, c), ca = over(c, a), top = Math.max(ab, bc, ca);
      if (top === 0) { out.push(a, b, c); continue; }
      const [p0, p1, p2] = top === ab ? [a, b, c] : top === bc ? [b, c, a] : [c, a, b], m = new Float32Array(F);
      for (let k = 0; k < F; k++) m[k] = (p0[k] + p1[k]) / 2;
      if (p0[19] !== p1[19]) {
        if (tKind(p0[16]) !== 3) m[19] = Math.max(p0[19], p1[19]);   // 내려앉는 식은 높이 뜬 곳에서 제 높이와 같아 이어짐
        else if (p0[19] === 0 || p1[19] === 0) { const e = p0[19] !== 0 ? p0 : p1; m[17] = e[17]; m[18] = e[18]; }
      }
      todo.push([m, p1, p2], [p0, m, p2]);
    }
  }
  let o = 0;
  return PARTS.map((size) => {
    const r = new Float32Array(out.length * size);
    out.forEach((v, i) => { for (let c = 0; c < size; c++) r[i * size + c] = v[o + c]; });
    o += size;
    return r;
  });
}
