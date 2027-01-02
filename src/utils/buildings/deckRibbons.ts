/**
 * deckRibbons.ts — 고가 · 다리 · 램프를 **끊기지 않는 리본**으로 만드는 단면 계산(메시는 roadGraphMesh.ts 가 뽑음).
 *
 * 교차점마다 따로 평평한 다각형을 만들어 붙이면, 비탈에서 턱이 지고 그 둘레의 난간이 차도를 가로막습니다. 그래서:
 * 1. 노드에서 가장 곧게 이어지는 두 도로를 짝지어 같은 단면(각이등분 방향 · 같은 폭 · 같은 기울기)을 함께 씁니다.
 * 2. 짝이 없는 도로(합류 램프)는 본선 속까지 그대로 들어가고, 겹치는 동안 본선 노면에 맞춥니다.
 * 3. 다른 도로의 차도가 지나가는 쪽 가장자리는 "열린" 마디 — 난간 · 옆벽 · 보도 · 갓길 선을 놓지 않습니다.
 *    높이를 아는 땅 도로도 같은 "다른 도로"로 봅니다.
 *    제 차도 가장자리가 더 넓은 도로의 차도 안이면 보도도 놓지 않습니다(보도만 남아 본선 위로 솟지 않게).
 * 4. 갈라지고 합쳐지는 두 도로 사이의 좁은 틈(GORE_M)은 좁은 쪽이 넓혀 메웁니다 — 마주 선 두 난간과 틈이 생기지 않게.
 *    그러고도 사방이 차도로 막힌 조각은 deckGores.ts 가 메웁니다.
 * 5. 붙고 떨어지는 상판만 그 자리의 단면을 촘촘히(NOSE_M) 나눠 한 번 더 계산합니다 — 난간 끝이 비스듬히 튀어나오지 않게.
 */
import { ROAD_SIDEWALK_M } from './roadLampAlign';
import type { BridgeDeck, XZ } from './bridgeDecks';
import type { GroundRoadEdge } from './roadGraph';

const NODE_XZ_M = 2.5;
const NODE_Z_M = 2.2;
/** 짝으로 볼 만큼 곧은 정도(두 바깥 방향의 내적) */
const PAIR_DOT = -0.7;
/** 노드 둘레 이 거리 안은 단면을 촘촘히 — 난간이 열리는 자리의 정밀도 */
const FINE_REACH_M = 60;
const FINE_M = 3;
const COARSE_M = 12;
/** 폭이 다른 도로가 이어질 때 바뀌는 길이 */
const TAPER_M = 18;
/** 같은 노면으로 보는 높이 차. 이보다 크면 나란히 지나는 다른 고가 · 옹벽 위 램프이므로 제 높이와 난간을 지킴 */
const LEVEL_M = 1;
/** 겹친 램프가 본선 높이로 다가가는 옆 거리 · 본선 밑으로 숨는 깊이 */
const CONFORM_M = 6;
const TUCK_M = 0.05;
/** 높이 맞춤이 길을 따라 풀리는 기울기 — 맞출 상대가 나타나고 사라지는 자리에 턱이 지지 않게 */
const EASE_GRADE = 0.08;
/** 높이 맞춤으로 생기는 가로 기울기의 한도 — 모자란 만큼은 단면 전체가 함께 오르내림 */
const CROSS_GRADE = 0.05;
/** 두 차도 사이를 메우는 가장 넓은 틈 */
const GORE_M = 2.5;
/** 메우지 않은 틈이라도 이웃 차도가 이 거리 안이면 갇힌 구멍인지 살핌(deckGores.ts) */
const BESIDE_M = 7;
/** 붙고 떨어지는 자리의 단면 간격 */
const NOSE_M = 1;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); };

export interface DeckRibbon {
  n: number;
  pts: XZ[];
  t: number[];
  lifts?: number[];
  absElevM?: number[];
  banksRad?: number[];
  along: number[];
  /** 단위 옆 벡터 × 꺾인 만큼 늘린 배율(폭 유지) */
  side: XZ[];
  /** 차도 반폭 */
  road: number[];
  /** [− 쪽, + 쪽] 바깥 반폭 */
  half: { joined: boolean; w: number[] }[];
  /** 마디 k(점 k−1 → k)의 [− 쪽, + 쪽]이 다른 차도로 열려 있는지 */
  open: [Uint8Array, Uint8Array];
  /** 마디 전체가 더 넓은 도로 속에 들어가 있음(그릴 것이 없음) */
  buried: Uint8Array;
  /** 점 k 의 [− 쪽 끝, 가운데, + 쪽 끝] 높이 고침(m) — 본선 노면에 맞춘 양 */
  fix: Float32Array;
  /** 점 k 둘레에 다른 도로가 있을 수 있음 */
  near: Uint8Array;
  /** 마디 k 의 [− 쪽, + 쪽] 바로 옆(BESIDE_M 안)에 같은 높이 차도가 있음 */
  beside: [Uint8Array, Uint8Array];
}

interface End { deck: number; start: boolean; tx: number; tz: number; mate: End | null }

/** 점 p 에서 옆(m)으로 나란한 다른 상판의 중심선까지 거리(+ · − 쪽). 없으면 0. */
type SideGap = (deck: number, p: XZ, m: XZ, absElevM?: number) => [number, number];

/** 노드에서 가장 곧은 짝부터 잇습니다. */
function pairEnds(decks: readonly BridgeDeck[], use: (d: BridgeDeck) => boolean): { ends: (End | undefined)[][]; nodes: End[][] } {
  const ends: (End | undefined)[][] = decks.map(() => []);
  const nodes: { x: number; z: number; e: number; list: End[] }[] = [];
  const grid = new Map<string, number[]>();
  decks.forEach((d, di) => {
    const n = d.pts.length;
    if (n < 2 || !use(d)) return;
    for (const start of [true, false]) {
      const p = d.pts[start ? 0 : n - 1], q = d.pts[start ? 1 : n - 2], l = Math.hypot(q.x - p.x, q.z - p.z);
      if (l < 1e-3) continue;
      const end: End = { deck: di, start, tx: (q.x - p.x) / l, tz: (q.z - p.z) / l, mate: null };
      ends[di][start ? 0 : 1] = end;
      const e = (d.absElevM ?? d.lifts)?.[start ? 0 : n - 1] ?? 0;
      const cx = Math.floor(p.x / 4), cz = Math.floor(p.z / 4);
      let hit = -1;
      for (let i = -1; i <= 1 && hit < 0; i++) for (let j = -1; j <= 1 && hit < 0; j++) {
        for (const k of grid.get(`${cx + i},${cz + j}`) ?? []) {
          const o = nodes[k];
          if (Math.hypot(o.x - p.x, o.z - p.z) <= NODE_XZ_M && Math.abs(o.e - e) <= NODE_Z_M) { hit = k; break; }
        }
      }
      if (hit < 0) {
        hit = nodes.length;
        nodes.push({ x: p.x, z: p.z, e, list: [] });
        const key = `${cx},${cz}`, c = grid.get(key);
        if (c) c.push(hit); else grid.set(key, [hit]);
      }
      nodes[hit].list.push(end);
    }
  });
  for (const { list } of nodes) {
    const free = new Set(list);
    while (free.size >= 2) {
      // 곧은 정도에 폭이 비슷한 쪽을 조금 더 쳐줌 — 갈라지는 자리에서 본선끼리 이어지게
      let best: [End, End] | null = null, score = Infinity;
      const arr = [...free];
      for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
        const a = arr[i], b = arr[j];
        if (a.deck === b.deck) continue;
        const dot = a.tx * b.tx + a.tz * b.tz;
        if (dot > (list.length === 2 ? 0 : PAIR_DOT)) continue;
        const wa = decks[a.deck].widthM, wb = decks[b.deck].widthM;
        const s = dot + 0.4 * Math.abs(wa - wb) / Math.max(wa, wb) - 0.004 * Math.min(wa, wb);
        if (s < score) { score = s; best = [a, b]; }
      }
      if (!best) break;
      best[0].mate = best[1]; best[1].mate = best[0];
      free.delete(best[0]); free.delete(best[1]);
    }
  }
  return { ends, nodes: nodes.map((q) => q.list) };
}

/** 겹침을 볼 도로 한 줄: 상판 리본, 또는 높이를 아는 땅 도로. cover = 차도로 덮는 [− 쪽, + 쪽] 반폭(차도 + 틈을 메운 만큼) */
type Strip = Pick<DeckRibbon, 'n' | 'pts' | 'absElevM' | 'lifts' | 'banksRad'> & { cover: [number[], number[]]; widthM: number; ground: boolean };

/** 상판마다, 그 끝에서 곧게 이어지는 땅 도로의 strips 번호 — 겹친 길이 아니라 같은 길의 다음 토막. 땅 도로는 strips 에서 상판들 뒤에 있음. */
function nextGroundOf(ribbons: readonly (DeckRibbon | null)[], ends: (End | undefined)[][], strips: readonly (Strip | null)[]): number[][] {
  const near = new Map<string, { i: number; c: XZ; q: XZ }[]>();
  for (let i = ribbons.length; i < strips.length; i++) {
    const g = strips[i]!;
    for (const [c, q] of [[g.pts[0], g.pts[1]], [g.pts[g.n - 1], g.pts[g.n - 2]]]) {
      const id = `${Math.floor(c.x / 2)},${Math.floor(c.z / 2)}`, list = near.get(id);
      if (list) list.push({ i, c, q }); else near.set(id, [{ i, c, q }]);
    }
  }
  return ribbons.map((r, di) => {
    const out: number[] = [];
    if (r) for (const e of ends[di]) {
      if (!e) continue;
      const p = r.pts[e.start ? 0 : r.n - 1], cx = Math.floor(p.x / 2), cz = Math.floor(p.z / 2);
      for (let x = cx - 1; x <= cx + 1; x++) for (let z = cz - 1; z <= cz + 1; z++) for (const { i, c, q } of near.get(`${x},${z}`) ?? []) {
        const l = Math.hypot(q.x - c.x, q.z - c.z);
        if (Math.hypot(c.x - p.x, c.z - p.z) < 1 && l > 1e-3 && ((q.x - c.x) * e.tx + (q.z - c.z) * e.tz) / l < PAIR_DOT) out.push(i);
      }
    }
    return out;
  });
}

/** 상판마다 한 줄기 리본. 못 만드는 상판(너무 짧음 · 지하차도)은 null. */
export function buildDeckRibbons(decks: readonly BridgeDeck[], use: (d: BridgeDeck) => boolean, sideGap: SideGap, ground: readonly GroundRoadEdge[] = []): (DeckRibbon | null)[] {
  const { ends, nodes } = pairEnds(decks, use);
  const crowded = new Set<End>();
  for (const list of nodes) if (list.length > 2) for (const e of list) crowded.add(e);

  // 1) 단면 놓기
  const ribbons = decks.map((d, di): DeckRibbon | null => {
    if (d.pts.length < 2 || !use(d)) return null;
    const raw = [0];
    for (let k = 1; k < d.pts.length; k++) raw.push(raw[k - 1] + Math.hypot(d.pts[k].x - d.pts[k - 1].x, d.pts[k].z - d.pts[k - 1].z));
    const len = raw[raw.length - 1];
    if (len < 0.2) return null;
    const head = !!ends[di][0] && crowded.has(ends[di][0]!), tail = !!ends[di][1] && crowded.has(ends[di][1]!);
    const pts: XZ[] = [], t: number[] = [], along: number[] = [];
    const lifts = d.lifts ? [] as number[] : undefined, abs = d.absElevM ? [] as number[] : undefined, banks = d.banksRad ? [] as number[] : undefined;
    const add = (k: number, f: number) => {
      const L = <T extends number>(a: readonly T[]) => (f <= 0 ? a[k - 1] : f >= 1 ? a[k] : mix(a[k - 1], a[k], f));
      pts.push({ x: mix(d.pts[k - 1].x, d.pts[k].x, f), z: mix(d.pts[k - 1].z, d.pts[k].z, f) });
      t.push(L(d.t)); along.push(L(raw));
      lifts?.push(L(d.lifts!)); abs?.push(L(d.absElevM!)); banks?.push(L(d.banksRad!));
    };
    add(1, 0);
    for (let k = 1; k < d.pts.length; k++) {
      const l = raw[k] - raw[k - 1];
      if (l < 1e-3) continue;
      const near = (head && raw[k - 1] < FINE_REACH_M) || (tail && len - raw[k] < FINE_REACH_M);
      const m = Math.max(1, Math.ceil(l / (near ? FINE_M : COARSE_M) - 0.01));
      for (let q = 1; q <= m; q++) add(k, q / m);
    }
    const n = pts.length;
    const side = pts.map((_, k) => {
      const p = pts[Math.max(0, k - 1)], c = pts[k], q = pts[Math.min(n - 1, k + 1)];
      let ax = c.x - p.x, az = c.z - p.z, bx = q.x - c.x, bz = q.z - c.z;
      const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
      if (la > 1e-6) { ax /= la; az /= la; } else { ax = bx / lb; az = bz / lb; }
      if (lb > 1e-6) { bx /= lb; bz /= lb; } else { bx = ax; bz = az; }
      return bisector(ax, az, bx, bz);
    });
    const walk = d.noSidewalk ? 0 : ROAD_SIDEWALK_M, h = d.widthM * 0.5;
    // 나란한 왕복 상판(한강 대교 등)은 가운데 틈을 메우고, 나머지는 보도 포함 반폭
    const gaps = pts.map((p, k) => sideGap(di, p, side[k], abs?.[k]));
    const half = [1, 0].map((s) => {
      const g = gaps.map((q) => q[s]);
      const joined = g.filter((v) => v > 0).length > n * 0.5;
      if (!joined) return { joined, w: g.map(() => h + walk) };
      let last = g.find((v) => v > 0)!;
      return { joined, w: g.map((v) => { if (v > 0) last = v; return last * 0.5; }) };
    });
    return {
      n, pts, t, lifts, absElevM: abs, banksRad: banks, along, side, road: pts.map(() => h), half,
      open: [new Uint8Array(n), new Uint8Array(n)], buried: new Uint8Array(n), fix: new Float32Array(n * 3), near: new Uint8Array(n), beside: [new Uint8Array(n), new Uint8Array(n)],
    };
  });

  // 2) 짝지은 끝은 같은 단면을 씀. 폭은 TAPER_M 에 걸쳐 옮겨 감
  const tapers: { r: DeckRibbon; start: boolean; T: number; roadT: number; sideT: number[] }[] = [];
  for (const pair of ends) for (const a of pair) {
    const b = a?.mate;
    if (!a || !b || a.deck > b.deck) continue;
    const ra = ribbons[a.deck], rb = ribbons[b.deck];
    if (!ra || !rb) continue;
    const ia = a.start ? 0 : ra.n - 1, ib = b.start ? 0 : rb.n - 1;
    const s = a.start ? bisector(-b.tx, -b.tz, a.tx, a.tz) : bisector(-a.tx, -a.tz, b.tx, b.tz);
    const flip = a.start === b.start ? -1 : 1;   // 두 상판의 진행 방향이 서로 반대면 좌우도 반대
    ra.side[ia] = s;
    rb.side[ib] = { x: s.x * flip, z: s.z * flip };
    const c = { x: (ra.pts[ia].x + rb.pts[ib].x) / 2, z: (ra.pts[ia].z + rb.pts[ib].z) / 2 };
    ra.pts[ia] = c; rb.pts[ib] = { ...c };
    const share = (xa: number[] | undefined, xb: number[] | undefined, sign = 1) => {
      if (!xa || !xb) return;
      const v = (xa[ia] + sign * xb[ib]) / 2;
      xa[ia] = v; xb[ib] = sign * v;
    };
    share(ra.absElevM, rb.absElevM); share(ra.lifts, rb.lifts); share(ra.banksRad, rb.banksRad, flip);
    for (const [r, i, at] of [[ra, ia, a], [rb, ib, b]] as const) {
      const o = r === ra ? rb : ra, io = r === ra ? ib : ia;
      const L = r.along[r.n - 1], T = Math.min(TAPER_M, L * 0.5);
      const roadT = (decks[a.deck].widthM + decks[b.deck].widthM) * 0.25;
      const sideT = [0, 1].map((q) => {
        const oq = flip < 0 ? 1 - q : q;
        const own = r.half[q].w[i], other = o.half[oq].w[io];
        return (own + other) / 2;
      });
      tapers.push({ r, start: at.start, T, roadT, sideT });
    }
  }
  for (const { r, start, T, roadT, sideT } of tapers) {
    const L = r.along[r.n - 1];
    for (let k = 0; k < r.n; k++) {
      const at = start ? r.along[k] : L - r.along[k];
      if (at >= T) continue;
      const w = smooth(at / T);
      r.road[k] = mix(roadT, r.road[k], w);
      for (const q of [0, 1]) r.half[q].w[k] = mix(sideT[q], r.half[q].w[k], w);
    }
  }

  resolveOverlaps(ribbons, decks, ends, ground);
  return ribbons;
}

/** 3) 다른 도로와 겹치는 자리: 열린 가장자리 · 메운 틈 · 묻힌 마디 · 높이 맞춤을 정해 ribbons 에 채움 */
function resolveOverlaps(ribbons: (DeckRibbon | null)[], decks: readonly BridgeDeck[], ends: (End | undefined)[][], ground: readonly GroundRoadEdge[]): void {
  const base = ribbons.map((r) => r && [[...r.half[0].w], [...r.half[1].w]]);
  const CELL = 12, grid = new Map<number, number[]>();
  const key = (x: number, z: number) => (Math.floor(x / CELL) + 4096) * 8192 + Math.floor(z / CELL) + 4096;
  const segs: [number, number][] = [];
  /** 마디마다 시작점 · 단위 방향 · 길이 — 안쪽 고리에서 물체를 덜 거치게 */
  const line: number[] = [];
  const strips: (Strip | null)[] = ribbons.map((r, di) => r && { n: r.n, pts: r.pts, absElevM: r.absElevM, lifts: r.lifts, banksRad: r.banksRad, cover: [[...r.road], [...r.road]], widthM: decks[di].widthM, ground: false });
  const box = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
  for (const r of ribbons) if (r) for (const p of r.pts) { box.x0 = Math.min(box.x0, p.x); box.x1 = Math.max(box.x1, p.x); box.z0 = Math.min(box.z0, p.z); box.z1 = Math.max(box.z1, p.z); }
  const deckHalf = decks.reduce((w, d) => Math.max(w, d.widthM * 0.5), 0);
  for (const g of ground) {
    // 두 도로의 반폭과 살피는 거리 안에 들 수 있는 길만
    const m = deckHalf + g.widthM * 0.5 + ROAD_SIDEWALK_M + BESIDE_M;
    if (!g.elevM || !g.pts.some((b, k) => {
      const a = g.pts[Math.max(0, k - 1)];
      return k > 0 && Math.max(a.x, b.x) > box.x0 - m && Math.min(a.x, b.x) < box.x1 + m && Math.max(a.z, b.z) > box.z0 - m && Math.min(a.z, b.z) < box.z1 + m;
    })) continue;
    const w = g.pts.map(() => g.widthM * 0.5);
    strips.push({ n: g.pts.length, pts: g.pts, absElevM: g.elevM, cover: [w, w], widthM: g.widthM, ground: true });
  }
  const enter = (di: number) => {
    const r = strips[di];
    if (!r) return;
    for (let k = 1; k < r.n; k++) {
      const a = r.pts[k - 1], b = r.pts[k], w = r.widthM * 0.5 + CONFORM_M, id = segs.push([di, k]) - 1, l = Math.hypot(b.x - a.x, b.z - a.z);
      line.push(a.x, a.z, l ? (b.x - a.x) / l : 0, l ? (b.z - a.z) / l : 0, l);
      for (let x = Math.floor((Math.min(a.x, b.x) - w) / CELL); x <= Math.floor((Math.max(a.x, b.x) + w) / CELL); x++) {
        for (let z = Math.floor((Math.min(a.z, b.z) - w) / CELL); z <= Math.floor((Math.max(a.z, b.z) + w) / CELL); z++) {
          const q = (x + 4096) * 8192 + z + 4096, c = grid.get(q);
          if (c) c.push(id); else if (!r.ground) grid.set(q, [id]);   // 상판이 없는 칸의 땅 도로는 볼 일이 없음
        }
      }
    }
  };
  strips.forEach((_, di) => enter(di));
  /** 가장 넓은 도로의 반폭 + 살피는 거리 */
  const FAR_M = strips.reduce((m, r) => Math.max(m, r ? r.widthM * 0.5 : 0), 0) + 2 * GORE_M + BESIDE_M;
  const height = (r: Pick<DeckRibbon, 'absElevM' | 'lifts'>, k: number) => r.absElevM?.[k] ?? r.lifts?.[k] ?? 0;
  /** 넓은 도로가 이깁니다(같으면 땅 도로, 그다음 먼저 온 쪽) */
  const wins = (a: number, b: number) => {
    const d = strips[a]!.widthM - strips[b]!.widthM;
    return Math.abs(d) > 0.1 ? d > 0 : strips[a]!.ground !== strips[b]!.ground ? strips[a]!.ground : a < b;
  };
  const nextOf = nextGroundOf(ribbons, ends, strips);
  /** 자리 (x, z, 높이)에 걸친 다른 도로: 차도 안쪽으로 들어간 깊이(음수 = 밖)와 그 노면 높이 */
  const over = (x: number, z: number, y: number, self: number, mates: readonly (number | undefined)[], onlyWinner: boolean, reach: number) => {
    let depth = -Infinity, top = 0;
    const ids = grid.get(key(x, z));
    if (ids) for (const id of ids) {
      const c = id * 5, dx = x - line[c], dz = z - line[c + 1], tx = line[c + 2], tz = line[c + 3], l = line[c + 4], s = dx * tx + dz * tz;
      if (l < 1e-3 || s < -FAR_M || s > l + FAR_M) continue;
      let cross = dz * tx - dx * tz, u = s / l;
      if (Math.abs(cross) > FAR_M) continue;
      const oi = segs[id][0], k = segs[id][1];
      if (oi === self || mates.includes(oi) || (onlyWinner && !wins(oi, self))) continue;
      const o = strips[oi]!;
      if (u < 0 || u > 1) {
        // 꺾인 마디의 바깥쪽은 어느 선분에도 들지 않는 쐐기 — 마디까지의 거리로 봄. 길의 양 끝 너머는 도로가 아님
        if (u < 0 ? k > 1 : k < o.n - 1) cross = Math.sign(cross) * Math.hypot(cross, u < 0 ? s : s - l); else if (u < -0.01 || u > 1.01) continue;
        u = u < 0 ? 0 : 1;
      }
      const cover = o.cover[cross > 0 ? 1 : 0], inside = mix(cover[k - 1], cover[k], u) - Math.abs(cross);
      if (inside < reach || inside <= depth) continue;
      const bank = o.banksRad ? mix(o.banksRad[k - 1], o.banksRad[k], u) : 0;
      const h = mix(height(o, k - 1), height(o, k), u) + cross * Math.sin(bank);
      if (Math.abs(h - y) > LEVEL_M) continue;
      depth = inside; top = h;
    }
    return { depth, top };
  };
  const matesOf = (di: number) => [ends[di][0]?.mate?.deck, ends[di][1]?.mate?.deck, ...nextOf[di]];
  const edgeAt = (r: DeckRibbon) => (k: number, off: number) => ({ x: r.pts[k].x + r.side[k].x * off, z: r.pts[k].z + r.side[k].z * off, y: height(r, k) + off * Math.sin(r.banksRad?.[k] ?? 0) });
  // 더 넓은 차도 속으로 들어간 쪽은 보도를 걷음. 갈라지는 두 차도 사이의 좁은 틈: 지는 쪽이 이기는 쪽 차도 가장자리까지 넓힘
  const matesList = ribbons.map((r, di) => (r ? matesOf(di) : []));
  /** 둘레에 다른 도로가 없는 단면은 아래 계산을 모두 건너뜀 */
  const markNear = (di: number) => {
    const r = ribbons[di]!, seen = new Map<number, number>();
    for (let k = 0; k < r.n; k++) for (const off of [-r.half[0].w[k] - 0.2, 0, r.half[1].w[k] + 0.2]) {
      const c = key(r.pts[k].x + r.side[k].x * off, r.pts[k].z + r.side[k].z * off);
      let v = seen.get(c);
      if (v === undefined) seen.set(c, v = (grid.get(c) ?? []).some((id) => segs[id][0] !== di && !matesList[di].includes(segs[id][0])) ? 1 : 0);
      r.near[k] |= v;
    }
  };
  // 더 넓은 차도 속으로 들어간 쪽은 보도를 걷음. 갈라지는 두 차도 사이의 좁은 틈: 지는 쪽이 이기는 쪽 차도 가장자리까지 넓힘
  const gore: (Uint8Array[] | null)[] = ribbons.map(() => null);
  const widen = (di: number) => {
    const r = ribbons[di]!, mates = matesList[di], at = edgeAt(r), g = gore[di] = [new Uint8Array(r.n), new Uint8Array(r.n)];
    for (const q of [0, 1]) {
      if (r.half[q].joined) continue;
      const sg = q ? 1 : -1;
      for (let k = 0; k < r.n; k++) {
        if (!r.near[k]) continue;
        const e = at(k, sg * r.road[k]);
        if (r.half[q].w[k] > r.road[k] && over(e.x, e.z, e.y, di, mates, true, 0).depth > 0) { r.half[q].w[k] = r.road[k]; continue; }
        const w0 = r.half[q].w[k];
        let w = w0;
        for (let i = 0; i < 3; i++) {   // 비스듬한 틈은 옆으로 재면 더 넓음 — 닿을 때까지
          const p = at(k, sg * w), hit = over(p.x, p.z, p.y, di, mates, true, -GORE_M);
          if (hit.depth <= -GORE_M || hit.depth >= 0 || Math.abs(hit.top - p.y) > LEVEL_M) break;
          const o = at(k, sg * (w + 0.2));
          if (over(o.x, o.z, o.y, di, mates, true, -GORE_M).depth <= hit.depth) break;   // 틈이 바깥이 아니라 안쪽에 있음
          w += 0.1 - hit.depth;
        }
        if (w === w0) continue;
        g[q][k] = 1;
        r.half[q].w[k] = w;
        strips[di]!.cover[q][k] = w;
      }
    }
  };
  /** 이기는 쪽 차도 밑에 든 자리 */
  const under: (Uint8Array | null)[] = ribbons.map(() => null);
  const settle = (di: number) => {
    under[di] = new Uint8Array(ribbons[di]!.n * 3);
    const r = ribbons[di]!, mates = matesList[di], at = edgeAt(r), inside = new Uint8Array(r.n);
    for (let k = 0; k < r.n; k++) {
      if (!r.near[k]) continue;
      const offs = [-r.half[0].w[k], 0, r.half[1].w[k]];
      let all = true;
      offs.forEach((off, q) => {
        const p = at(k, off), hit = over(p.x, p.z, p.y, di, mates, true, -CONFORM_M);
        if (hit.depth <= -CONFORM_M) { all = false; return; }
        r.fix[k * 3 + q] = (hit.top - TUCK_M - p.y) * smooth((hit.depth + CONFORM_M) / CONFORM_M);
        if (hit.depth >= 0) under[di]![k * 3 + q] = 1;
        if (hit.depth < 0.15) all = false;
      });
      inside[k] = all ? 1 : 0;
    }
    for (let k = 1; k < r.n; k++) {
      r.buried[k] = inside[k - 1] & inside[k];
      for (const q of [0, 1]) {
        if (r.half[q].joined || (!r.near[k - 1] && !r.near[k])) continue;
        const sg = q ? 1 : -1, a = at(k - 1, sg * r.half[q].w[k - 1]), b = at(k, sg * r.half[q].w[k]);
        const hit = over((a.x + b.x) / 2, (a.z + b.z) / 2, (a.y + b.y) / 2, di, mates, false, -BESIDE_M);
        if (hit.depth > 0) r.open[q][k] = 1;
        if (hit.depth > -BESIDE_M) r.beside[q][k] = 1;
      }
    }
  };
  const live = ribbons.flatMap((r, i) => (r ? [i] : []));
  live.forEach(markNear); live.forEach(widen); live.forEach(settle);

  // 4) 붙고 떨어지는 마디만 촘촘히 나눠 다시
  const again = live.filter((di) => {
    const r = ribbons[di]!, cut = new Uint8Array(r.n);
    for (const q of [0, 1]) for (let k = 1; k < r.n; k++) {
      if (gore[di]![q][k] !== gore[di]![q][k - 1]) cut[k] = 1;
      if (k + 1 < r.n && r.open[q][k] !== r.open[q][k + 1]) cut[k] = cut[k + 1] = 1;
    }
    const next = cut.includes(1) ? refine(r, base[di]!, cut) : r;
    if (next.n === r.n) return false;
    ribbons[di] = next;
    strips[di] = { ...strips[di]!, n: next.n, pts: next.pts, absElevM: next.absElevM, lifts: next.lifts, banksRad: next.banksRad, cover: [[...next.road], [...next.road]] };
    return true;
  });
  if (again.length) {
    grid.clear(); segs.length = 0; line.length = 0;
    strips.forEach((_, di) => enter(di));
    again.forEach(markNear); again.forEach(widen); again.forEach(settle);
  }
  ease(ribbons, ends, under);
}

/**
 * 높이 맞춤(fix)을 가로로는 CROSS_GRADE, 길을 따라서는 EASE_GRADE 보다 가파르지 않게 폄. 짝지은 끝은 두 상판이 같은 값을 나눠 가져 이어진 길로 퍼집니다.
 * 이기는 쪽 차도 밑에 든 자리는 그 노면 위로 올라오지 않게 원래 값을 넘지 않습니다.
 */
function ease(ribbons: readonly (DeckRibbon | null)[], ends: (End | undefined)[][], under: readonly (Uint8Array | null)[]): void {
  // [올림, 내림]을 따로 — 서로 지우지 않게
  const parts = ribbons.map((r) => r && [1, -1].map((sg) => r.fix.map((v) => Math.max(0, sg * v))));
  const across = (r: DeckRibbon, v: Float32Array) => {
    for (let k = 0; k < r.n; k++) {
      const a = k * 3, l = r.half[0].w[k] * CROSS_GRADE, h = r.half[1].w[k] * CROSS_GRADE;
      v[a + 1] = Math.max(v[a + 1], v[a] - l, v[a + 2] - h);
      v[a] = Math.max(v[a], v[a + 1] - l);
      v[a + 2] = Math.max(v[a + 2], v[a + 1] - h);
    }
  };
  const spread = (r: DeckRibbon, v: Float32Array, q: number) => {
    for (let k = 1; k < r.n; k++) v[k * 3 + q] = Math.max(v[k * 3 + q], v[(k - 1) * 3 + q] - EASE_GRADE * (r.along[k] - r.along[k - 1]));
    for (let k = r.n - 2; k >= 0; k--) v[k * 3 + q] = Math.max(v[k * 3 + q], v[(k + 1) * 3 + q] - EASE_GRADE * (r.along[k + 1] - r.along[k]));
  };
  let todo = new Set(ribbons.flatMap((r, i) => (r && r.fix.some((v) => v !== 0) ? [i] : [])));
  while (todo.size) {
    const next = new Set<number>();
    for (const di of todo) for (const v of parts[di]!) { across(ribbons[di]!, v); for (let q = 0; q < 3; q++) spread(ribbons[di]!, v, q); }
    for (const di of todo) for (const e of ends[di]) {
      const m = e?.mate, o = m && ribbons[m.deck];
      if (!e || !m || !o) continue;
      const r = ribbons[di]!, a = e.start ? 0 : r.n - 1, b = m.start ? 0 : o.n - 1;
      for (let s = 0; s < 2; s++) for (let q = 0; q < 3; q++) {
        const p = b * 3 + (e.start === m.start ? 2 - q : q), v = parts[di]![s][a * 3 + q];   // 서로 마주 보는 상판은 옆이 뒤집힘
        if (v > parts[m.deck]![s][p] + 0.01) { parts[m.deck]![s][p] = v; next.add(m.deck); }
      }
    }
    todo = next;
  }
  ribbons.forEach((r, di) => {
    if (r) for (let i = 0; i < r.fix.length; i++) {
      const v = parts[di]![0][i] - parts[di]![1][i];
      r.fix[i] = under[di]![i] ? Math.min(v, r.fix[i]) : v;
    }
  });
}

/** 빼도 되는 단면으로 볼 어긋남(m) */
const THIN_TOL_M = 0.01;
/** 옹벽 치마 · 거더가 바뀌는 띄움(roadGraphMesh.ts 의 low · useRailGirder 와 같은 값) */
export const skirtLiftM = (isRail: boolean) => (isRail ? 3.6 : 2.2);

/**
 * 앞뒤와 곧게 이어지는 단면을 뺌 — 겹침 계산은 촘촘해야 하지만, 다 정해진 뒤에는 자리 · 폭 · 높이가 THIN_TOL_M 안에서 직선이면 그릴 것이 같습니다(땅에서 띄운 높이는 그림자 · 교각에만 쓰여 20배 느슨하게).
 * 땅을 따라가는 상판(높이를 모르거나, 땅에 내려앉으며 지금 땅에 맞추는 구간)은 정점마다 땅을 읽으므로 그대로 둡니다.
 */
export function thinRibbon(r: DeckRibbon, d: BridgeDeck, landLiftM: number): DeckRibbon {
  const { n, lifts, absElevM, banksRad } = r;
  if (n < 3 || d.kind !== 'viaduct' || !lifts || !absElevM || (!d.ownZ && lifts.some((v) => v < landLiftM))) return r;
  const skirt = skirtLiftM(!!d.isRail), C = 15, vals = new Float64Array(n * C), flag = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    vals.set([
      r.pts[k].x, r.pts[k].z, r.side[k].x * r.half[1].w[k], r.side[k].z * r.half[1].w[k], r.side[k].x * r.half[0].w[k], r.side[k].z * r.half[0].w[k],
      r.road[k], r.half[0].w[k], r.half[1].w[k], absElevM[k] + r.fix[k * 3 + 1], absElevM[k] + r.fix[k * 3], absElevM[k] + r.fix[k * 3 + 2],
      Math.min(lifts[k], 1.5), lifts[k] * 0.05, (banksRad?.[k] ?? 0) * r.half[1].w[k],
    ], k * C);
    if (k) flag[k] = r.open[0][k] | (r.open[1][k] << 1) | (r.buried[k] << 2) | (Math.min(lifts[k - 1], lifts[k]) < skirt ? 8 : 0);
  }
  const keep = [0];
  for (let a = 0; a < n - 1;) {
    let b = a + 1;
    for (; b + 1 < n && flag[b + 1] === flag[a + 1]; b++) {
      const L = r.along[b + 1] - r.along[a];
      let ok = true;
      for (let k = a + 1; k <= b && ok; k++) {
        const u = (r.along[k] - r.along[a]) / L;
        for (let i = 0; i < C && ok; i++) ok = Math.abs(vals[k * C + i] - mix(vals[a * C + i], vals[(b + 1) * C + i], u)) <= THIN_TOL_M;
      }
      if (!ok) break;
    }
    keep.push(b);
    a = b;
  }
  if (keep.length === n) return r;
  const at = <T>(a: readonly T[]) => keep.map((k) => a[k]), bytes = (a: Uint8Array) => Uint8Array.from(keep, (k) => a[k]);
  return {
    n: keep.length, pts: at(r.pts), t: at(r.t), along: at(r.along), side: at(r.side), road: at(r.road),
    lifts: at(lifts), absElevM: at(absElevM), banksRad: banksRad && at(banksRad),
    half: r.half.map((h) => ({ joined: h.joined, w: at(h.w) })),
    open: [bytes(r.open[0]), bytes(r.open[1])], buried: bytes(r.buried), near: bytes(r.near), beside: [bytes(r.beside[0]), bytes(r.beside[1])],
    fix: Float32Array.from(keep.flatMap((k) => [r.fix[k * 3], r.fix[k * 3 + 1], r.fix[k * 3 + 2]])),
  };
}

/** cut 이 선 마디를 NOSE_M 간격으로 나눈 새 리본. 폭은 틈을 메우기 전(base)에서 다시 시작 */
function refine(r: DeckRibbon, base: number[][], cut: Uint8Array): DeckRibbon {
  const from: number[] = [0], f: number[] = [0];   // 새 점 = 옛 점 from 과 from+1 사이의 f
  for (let k = 1; k < r.n; k++) {
    const c = cut[k] ? Math.max(1, Math.ceil((r.along[k] - r.along[k - 1]) / NOSE_M - 0.01)) : 1;
    for (let i = 1; i <= c; i++) { from.push(i === c ? k : k - 1); f.push(i === c ? 0 : i / c); }
  }
  const n = from.length;
  const num = (a: readonly number[]) => from.map((k, i) => (f[i] ? mix(a[k], a[k + 1], f[i]) : a[k]));
  const xz = (a: readonly XZ[]) => from.map((k, i) => (f[i] ? { x: mix(a[k].x, a[k + 1].x, f[i]), z: mix(a[k].z, a[k + 1].z, f[i]) } : { ...a[k] }));
  return {
    n, pts: xz(r.pts), t: num(r.t), along: num(r.along), side: xz(r.side), road: num(r.road),
    lifts: r.lifts && num(r.lifts), absElevM: r.absElevM && num(r.absElevM), banksRad: r.banksRad && num(r.banksRad),
    half: r.half.map((h, q) => ({ joined: h.joined, w: num(base[q]) })),
    open: [new Uint8Array(n), new Uint8Array(n)], buried: new Uint8Array(n), fix: new Float32Array(n * 3),
    near: new Uint8Array(n), beside: [new Uint8Array(n), new Uint8Array(n)],
  };
}

/** 들어오는 방향 a 와 나가는 방향 b 를 반으로 가르는 옆 벡터. 꺾인 만큼 늘려 폭을 지킵니다. */
function bisector(ax: number, az: number, bx: number, bz: number): XZ {
  let tx = ax + bx, tz = az + bz;
  const l = Math.hypot(tx, tz);
  if (l < 1e-3) { tx = ax; tz = az; } else { tx /= l; tz /= l; }
  const k = 1 / Math.max(0.6, l * 0.5);
  return { x: -tz * k, z: tx * k };
}
