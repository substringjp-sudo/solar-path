/**
 * deckRibbons.ts — 고가 · 다리 · 램프를 **끊기지 않는 리본**으로 만드는 단면 계산(메시는 roadGraphMesh.ts 가 뽑음).
 *
 * 교차점마다 따로 평평한 다각형을 만들어 붙이면, 비탈에서 턱이 지고 그 둘레의 난간이 차도를 가로막습니다. 그래서:
 * 1. 노드에서 가장 곧게 이어지는 두 도로를 짝지어 같은 단면(각이등분 방향 · 같은 폭 · 같은 기울기)을 함께 씁니다.
 * 2. 짝이 없는 도로(합류 램프)는 본선 속까지 그대로 들어가고, 겹치는 동안 본선 노면에 맞춥니다.
 * 3. 다른 도로의 차도가 지나가는 쪽 가장자리는 "열린" 마디 — 난간 · 옆벽 · 보도 · 갓길 선을 놓지 않습니다.
 */
import { ROAD_SIDEWALK_M } from './roadLampAlign';
import type { BridgeDeck, XZ } from './bridgeDecks';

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
/** 같은 높이의 도로로 보는 높이 차 */
const LEVEL_M = 2.5;
/** 겹친 램프가 본선 높이로 다가가는 옆 거리 · 본선 밑으로 숨는 깊이 */
const CONFORM_M = 6;
const TUCK_M = 0.05;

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

/** 상판마다 한 줄기 리본. 못 만드는 상판(너무 짧음 · 지하차도)은 null. */
export function buildDeckRibbons(decks: readonly BridgeDeck[], use: (d: BridgeDeck) => boolean, sideGap: SideGap): (DeckRibbon | null)[] {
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
      open: [new Uint8Array(n), new Uint8Array(n)], buried: new Uint8Array(n), fix: new Float32Array(n * 3),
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

  // 3) 다른 도로와 겹치는 자리
  const CELL = 30, grid = new Map<number, number[]>();
  const key = (x: number, z: number) => (Math.floor(x / CELL) + 4096) * 8192 + Math.floor(z / CELL) + 4096;
  const segs: [number, number][] = [];
  ribbons.forEach((r, di) => {
    if (!r) return;
    for (let k = 1; k < r.n; k++) {
      const a = r.pts[k - 1], b = r.pts[k], w = Math.max(r.road[k - 1], r.road[k]) + CONFORM_M, id = segs.push([di, k]) - 1;
      for (let x = Math.floor((Math.min(a.x, b.x) - w) / CELL); x <= Math.floor((Math.max(a.x, b.x) + w) / CELL); x++) {
        for (let z = Math.floor((Math.min(a.z, b.z) - w) / CELL); z <= Math.floor((Math.max(a.z, b.z) + w) / CELL); z++) {
          const q = (x + 4096) * 8192 + z + 4096, c = grid.get(q);
          if (c) c.push(id); else grid.set(q, [id]);
        }
      }
    }
  });
  const height = (r: DeckRibbon, k: number) => r.absElevM?.[k] ?? r.lifts?.[k] ?? 0;
  /** 넓은 도로가 이깁니다(같으면 먼저 온 쪽) */
  const wins = (a: number, b: number) => decks[a].widthM > decks[b].widthM + 0.1 || (Math.abs(decks[a].widthM - decks[b].widthM) <= 0.1 && a < b);
  /** 자리 (x, z, 높이)에 걸친 다른 도로: 차도 안쪽으로 들어간 깊이(음수 = 밖)와 그 노면 높이 */
  const over = (x: number, z: number, y: number, self: number, mates: readonly (number | undefined)[], onlyWinner: boolean, reach: number) => {
    let depth = -Infinity, top = 0;
    for (const id of grid.get(key(x, z)) ?? []) {
      const [oi, k] = segs[id];
      if (oi === self || mates.includes(oi) || (onlyWinner && !wins(oi, self))) continue;
      const o = ribbons[oi]!, a = o.pts[k - 1], b = o.pts[k], ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez;
      if (l2 < 1e-6) continue;
      const u = ((x - a.x) * ex + (z - a.z) * ez) / l2;
      if (u < -0.01 || u > 1.01) continue;
      const cross = ((z - a.z) * ex - (x - a.x) * ez) / Math.sqrt(l2);
      const inside = mix(o.road[k - 1], o.road[k], u) - Math.abs(cross);
      if (inside < reach || inside <= depth) continue;
      const bank = o.banksRad ? mix(o.banksRad[k - 1], o.banksRad[k], u) : 0;
      const h = mix(height(o, k - 1), height(o, k), u) + cross * Math.sin(bank);
      if (Math.abs(h - y) > LEVEL_M) continue;
      depth = inside; top = h;
    }
    return { depth, top };
  };
  ribbons.forEach((r, di) => {
    if (!r) return;
    const mates = [ends[di][0]?.mate?.deck, ends[di][1]?.mate?.deck];
    const at = (k: number, off: number) => ({ x: r.pts[k].x + r.side[k].x * off, z: r.pts[k].z + r.side[k].z * off, y: height(r, k) + off * Math.sin(r.banksRad?.[k] ?? 0) });
    const inside = new Uint8Array(r.n);
    for (let k = 0; k < r.n; k++) {
      const offs = [-r.half[0].w[k], 0, r.half[1].w[k]];
      let all = true;
      offs.forEach((off, q) => {
        const p = at(k, off), hit = over(p.x, p.z, p.y, di, mates, true, -CONFORM_M);
        if (hit.depth <= -CONFORM_M) { all = false; return; }
        r.fix[k * 3 + q] = (hit.top - TUCK_M - p.y) * smooth((hit.depth + CONFORM_M) / CONFORM_M);
        if (hit.depth < 0.15) all = false;
      });
      inside[k] = all ? 1 : 0;
    }
    for (let k = 1; k < r.n; k++) {
      r.buried[k] = inside[k - 1] & inside[k];
      for (const q of [0, 1]) {
        if (r.half[q].joined) continue;
        const sg = q ? 1 : -1, a = at(k - 1, sg * r.half[q].w[k - 1]), b = at(k, sg * r.half[q].w[k]);
        const hit = over((a.x + b.x) / 2, (a.z + b.z) / 2, (a.y + b.y) / 2, di, mates, false, 0);
        if (hit.depth > 0) r.open[q][k] = 1;
      }
    }
  });
  return ribbons;
}

/** 들어오는 방향 a 와 나가는 방향 b 를 반으로 가르는 옆 벡터. 꺾인 만큼 늘려 폭을 지킵니다. */
function bisector(ax: number, az: number, bx: number, bz: number): XZ {
  let tx = ax + bx, tz = az + bz;
  const l = Math.hypot(tx, tz);
  if (l < 1e-3) { tx = ax; tz = az; } else { tx /= l; tz /= l; }
  const k = 1 / Math.max(0.6, l * 0.5);
  return { x: -tz * k, z: tx * k };
}
