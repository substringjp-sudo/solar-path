/**
 * roadGraph.ts — 땅 위 도로의 그래프. 칸마다 받은 엣지를 노드로 잇고, 갈림길이 아닌 마디를 한 줄(체인)로 묶습니다.
 *
 * 자체 도로망(RDN1)은 노드가 이미 나뉘어 있고, 공개 지도(MVT)는 교차로를 지나는 선이 통째라 `splitAtCrossings` 로 먼저 나눕니다.
 * 메시는 `roadSurfaceMesh.ts`, 상판은 `bridgeDecks.ts`.
 */
import { ROAD_SIDEWALK_M } from './roadLampAlign';

export interface RoadXZ { x: number; z: number }

/** 땅 위 도로 한 마디(관측자 기준 동 · 남 m). 일방통행은 늘 pts 순서로 달립니다. */
export interface GroundRoadEdge {
  pts: RoadXZ[];
  /** 굽기가 정한 노면 높이(m). 있으면 그대로 그리고 땅을 여기에 맞춤 */
  elevM?: number[];
  widthM: number;
  lanes: number;
  oneway: boolean;
  cls: string;
  ramp: boolean;
  noSidewalk: boolean;
  /** 다리로 적혀 있으나 상판을 놓지 않은 짧은 구간 */
  bridge: boolean;
  /** 끝점을 같은 노드로 보는 거리(m) — 자체 도로망은 정확, 공개 지도는 칸 해상도만큼 어긋남 */
  snapM: number;
}

import { isRailClass } from '../terrain/rdn1TileCodec';

/** 등급 순위: 클수록 큰 길(겹치면 위에 그림) */
export const ROAD_RANK: Record<string, number> = {
  service: 0, minor: 1, tertiary: 2, secondary: 3, primary: 4, trunk: 5, motorway: 6,
  tram: 2, monorail: 2, light_rail: 3, subway: 3, rail: 4,
};

/** 도로 옆 보도 폭(m). 진입로(service)·자동차 전용 도로·철도에는 없고, 등급별 실제 비율에 맞춰 차등 적용. */
export function sidewalkOf(e: { cls: string; noSidewalk: boolean }): number {
  if (e.noSidewalk || e.cls === 'service' || isRailClass(e.cls)) return 0;
  if (e.cls === 'minor') return 1.0;
  if (e.cls === 'tertiary') return 1.8;
  if (e.cls === 'secondary') return 2.5;
  return Math.min(ROAD_SIDEWALK_M, 3.0);
}

export interface RoadArm { chain: number; start: boolean; /** 노드에서 나가는 단위 방향 */ dx: number; dz: number }
export interface RoadNode extends RoadXZ {
  arms: RoadArm[];
  /** 큰길이 끊기지 않고 지나가는 갈림목이면 그 체인 번호와 그 체인 위 거리, 아니면 -1 */
  through: number;
  throughS: number;
}
export interface RoadChain {
  pts: RoadXZ[];
  half: number;
  walk: number;
  lanes: number;
  oneway: boolean;
  cls: string;
  ramp: boolean;
  rank: number;
  /** 양 끝 노드 */
  n0: number;
  n1: number;
  /** 중간에 지나는 갈림목(옆길이 붙는 자리) */
  visits: number[];
}
export interface RoadGraph { nodes: RoadNode[]; chains: RoadChain[] }

const len2 = (a: RoadXZ, b: RoadXZ) => Math.hypot(b.x - a.x, b.z - a.z);
const cellOf = (x: number, z: number, m: number) => (Math.floor(x / m) + 32768) * 65536 + Math.floor(z / m) + 32768;

/** 공개 지도의 선을 서로 만나는 자리(가로지름 · T 자)에서 나눕니다. 고가 · 터널은 부르는 쪽에서 이미 뺐습니다. */
export function splitAtCrossings(edges: readonly GroundRoadEdge[]): GroundRoadEdge[] {
  const CELL = 60, TOUCH = 1.6;
  const grid = new Map<number, number[]>();
  const seg: [number, number][] = [];
  edges.forEach((e, ei) => {
    for (let k = 1; k < e.pts.length; k++) {
      const p = e.pts[k - 1], q = e.pts[k], id = seg.push([ei, k]) - 1;
      const x0 = Math.floor((Math.min(p.x, q.x) - TOUCH) / CELL), x1 = Math.floor((Math.max(p.x, q.x) + TOUCH) / CELL);
      const z0 = Math.floor((Math.min(p.z, q.z) - TOUCH) / CELL), z1 = Math.floor((Math.max(p.z, q.z) + TOUCH) / CELL);
      for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
        const key = (i + 32768) * 65536 + j + 32768, c = grid.get(key);
        if (c) c.push(id); else grid.set(key, [id]);
      }
    }
  });
  /** 엣지마다 [마디 번호 + 비율, 자리] */
  const cuts: { at: number; p: RoadXZ }[][] = edges.map(() => []);
  const seen = new Set<number>();
  for (const bucket of grid.values()) {
    for (let a = 0; a < bucket.length; a++) for (let b = a + 1; b < bucket.length; b++) {
      const [e1, k1] = seg[bucket[a]], [e2, k2] = seg[bucket[b]];
      if (e1 === e2 || isRailClass(edges[e1].cls) !== isRailClass(edges[e2].cls)) continue;
      const pair = Math.min(bucket[a], bucket[b]) * seg.length + Math.max(bucket[a], bucket[b]);
      if (seen.has(pair)) continue;
      seen.add(pair);
      const p = edges[e1].pts[k1 - 1], q = edges[e1].pts[k1], r = edges[e2].pts[k2 - 1], s = edges[e2].pts[k2];
      const ux = q.x - p.x, uz = q.z - p.z, vx = s.x - r.x, vz = s.z - r.z, l1 = Math.hypot(ux, uz), l2 = Math.hypot(vx, vz);
      if (l1 < 1e-3 || l2 < 1e-3) continue;
      const den = ux * vz - uz * vx;
      if (Math.abs(den) < 0.05 * l1 * l2) continue;   // 나란함: 끝점끼리는 노드 묶기가 처리
      const f = ((r.x - p.x) * vz - (r.z - p.z) * vx) / den, g = ((r.x - p.x) * uz - (r.z - p.z) * ux) / den;
      const ef = TOUCH / l1, eg = TOUCH / l2;
      if (f < -ef || f > 1 + ef || g < -eg || g > 1 + eg) continue;
      const cf = Math.min(1, Math.max(0, f)), hit = { x: p.x + ux * cf, z: p.z + uz * cf };
      cuts[e1].push({ at: k1 - 1 + cf, p: hit });
      cuts[e2].push({ at: k2 - 1 + Math.min(1, Math.max(0, g)), p: hit });
    }
  }
  const out: GroundRoadEdge[] = [];
  edges.forEach((e, ei) => {
    if (cuts[ei].length === 0) { out.push(e); return; }
    cuts[ei].sort((m, n) => m.at - n.at);
    let cur: RoadXZ[] = [e.pts[0]], k = 1;
    const end = e.pts[e.pts.length - 1];
    for (const c of cuts[ei]) {
      while (k < e.pts.length && k <= c.at) cur.push(e.pts[k++]);
      if (len2(c.p, e.pts[0]) < 2 || len2(c.p, end) < 2 || (cur.length === 1 && len2(cur[0], c.p) < 2)) continue;
      if (len2(cur[cur.length - 1], c.p) < 0.5) cur.pop();
      cur.push(c.p);
      if (cur.length > 1) out.push({ ...e, pts: cur });
      cur = [c.p];
    }
    while (k < e.pts.length) cur.push(e.pts[k++]);
    if (cur.length > 1) out.push({ ...e, pts: cur });
  });
  return out;
}

/** 처음 몇 m 의 방향(첫 마디가 아주 짧을 때 튀지 않게). */
function outDir(pts: readonly RoadXZ[], start: boolean): [number, number] {
  const n = pts.length, at = (i: number) => pts[start ? i : n - 1 - i];
  const p = at(0);
  for (let i = 1; i < n; i++) {
    const q = at(i), l = len2(p, q);
    if (l > 4 || i === n - 1) return l > 1e-6 ? [(q.x - p.x) / l, (q.z - p.z) / l] : [1, 0];
  }
  return [1, 0];
}

/** 이보다 좁은 옆길이 붙는 자리에서는 큰길의 차선이 끊기지 않습니다. */
const SIDE_ROAD_MAX_M = 9.5;

export function buildRoadGraph(edges: readonly GroundRoadEdge[]): RoadGraph {
  // 1) 끝점 → 노드
  const CELL = 4;
  const pos: RoadXZ[] = [];
  const posRail: boolean[] = [];
  const grid = new Map<number, number[]>();
  const nodeAt = (p: RoadXZ, tol: number, isRail: boolean): number => {
    let best = -1, bd = tol;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const k of grid.get(cellOf(p.x + i * CELL, p.z + j * CELL, CELL)) ?? []) {
        if (posRail[k] !== isRail) continue;
        const d = len2(pos[k], p);
        if (d <= bd) { bd = d; best = k; }
      }
    }
    if (best >= 0) return best;
    const id = pos.push({ x: p.x, z: p.z }) - 1;
    posRail.push(isRail);
    const key = cellOf(p.x, p.z, CELL), c = grid.get(key);
    if (c) c.push(id); else grid.set(key, [id]);
    return id;
  };
  const use: { e: GroundRoadEdge; u: number; v: number }[] = [];
  const dup = new Set<string>();
  for (const e of edges) {
    if (e.pts.length < 2) continue;
    const isRail = isRailClass(e.cls);
    const u = nodeAt(e.pts[0], e.snapM, isRail), v = nodeAt(e.pts[e.pts.length - 1], e.snapM, isRail);
    let l = 0;
    for (let k = 1; k < e.pts.length; k++) l += len2(e.pts[k - 1], e.pts[k]);
    if (l < 0.5 || (u === v && l < 8)) continue;
    // 칸 둘레에 겹쳐 실린 같은 마디
    const m = e.pts[e.pts.length >> 1], key = `${Math.min(u, v)},${Math.max(u, v)},${Math.round(l)},${e.pts.length > 2 ? `${Math.round(m.x / 2)},${Math.round(m.z / 2)}` : ''}`;
    if (dup.has(key)) continue;
    dup.add(key);
    use.push({ e, u, v });
  }
  const adj: { i: number; start: boolean; dx: number; dz: number }[][] = pos.map(() => []);
  use.forEach(({ e, u, v }, i) => {
    const [ax, az] = outDir(e.pts, true), [bx, bz] = outDir(e.pts, false);
    adj[u].push({ i, start: true, dx: ax, dz: az });
    adj[v].push({ i, start: false, dx: bx, dz: bz });
  });

  // 2) 노드에서 같은 길로 이어지는 짝 — 둘뿐이면 곧장, 셋 이상이면 좁은 옆길만 붙는 큰길일 때
  const same = (a: GroundRoadEdge, b: GroundRoadEdge) =>
    a.cls === b.cls && a.ramp === b.ramp && a.oneway === b.oneway && a.lanes === b.lanes && Math.abs(a.widthM - b.widthM) < 0.6 && a.noSidewalk === b.noSidewalk;
  const mate = new Map<number, number>();   // 엣지 끝(2i + 끝) → 이어지는 엣지 끝
  const isThrough = new Uint8Array(pos.length);
  adj.forEach((arms, n) => {
    let best: [number, number] | null = null, bd = arms.length === 2 ? -0.5 : -0.93;
    for (let a = 0; a < arms.length; a++) for (let b = a + 1; b < arms.length; b++) {
      const A = arms[a], B = arms[b], ea = use[A.i].e, eb = use[B.i].e;
      const dot = A.dx * B.dx + A.dz * B.dz;
      if (A.i === B.i || !same(ea, eb) || dot >= bd || (ea.oneway && A.start === B.start)) continue;
      if (arms.length > 2 && arms.some((o, k) => k !== a && k !== b && (use[o.i].e.widthM >= SIDE_ROAD_MAX_M || use[o.i].e.widthM > ea.widthM - 1))) continue;
      best = [a, b]; bd = dot;
    }
    if (!best) return;
    const A = arms[best[0]], B = arms[best[1]];
    mate.set(2 * A.i + (A.start ? 0 : 1), 2 * B.i + (B.start ? 0 : 1));
    mate.set(2 * B.i + (B.start ? 0 : 1), 2 * A.i + (A.start ? 0 : 1));
    if (arms.length > 2) isThrough[n] = 1;
  });

  // 3) 짝을 따라 한 줄로
  const nodes: RoadNode[] = pos.map((p) => ({ x: p.x, z: p.z, arms: [], through: -1, throughS: 0 }));
  const chains: RoadChain[] = [];
  const used = new Uint8Array(use.length);
  for (let i0 = 0; i0 < use.length; i0++) {
    if (used[i0]) continue;
    // 줄의 처음까지 거슬러 감(고리면 제자리에서 멈춤)
    let head = i0, headStart = true;
    for (let guard = 0; guard < use.length; guard++) {
      const m = mate.get(2 * head + (headStart ? 0 : 1));
      if (m === undefined || (m >> 1) === i0) break;
      head = m >> 1; headStart = (m & 1) === 1;   // 짝의 끝으로 들어왔으니 반대쪽 끝으로 나감
    }
    const e0 = use[head].e, pts: RoadXZ[] = [], visits: number[] = [];
    let cur = head, fwd = headStart, first = fwd ? use[head].u : use[head].v, last = first;
    const visitS: number[] = [];
    let s = 0;
    for (;;) {
      if (used[cur]) break;
      used[cur] = 1;
      const src = fwd ? use[cur].e.pts : [...use[cur].e.pts].reverse();
      for (let k = 0; k < src.length; k++) {
        const p = k === 0 ? pos[fwd ? use[cur].u : use[cur].v] : k === src.length - 1 ? pos[fwd ? use[cur].v : use[cur].u] : src[k];
        if (pts.length > 0) { const l = len2(pts[pts.length - 1], p); if (l < 0.05) continue; s += l; }
        pts.push({ x: p.x, z: p.z });
      }
      last = fwd ? use[cur].v : use[cur].u;
      const m = mate.get(2 * cur + (fwd ? 1 : 0));
      if (m === undefined || used[m >> 1]) break;
      if (isThrough[last]) { visits.push(last); visitS.push(s); }
      cur = m >> 1; fwd = (m & 1) === 0;
    }
    if (pts.length < 2) continue;
    if (e0.oneway && !headStart) { pts.reverse(); [first, last] = [last, first]; visits.reverse(); visitS.reverse(); for (let k = 0; k < visitS.length; k++) visitS[k] = s - visitS[k]; }
    const id = chains.length;
    chains.push({
      pts, half: e0.widthM * 0.5, walk: sidewalkOf(e0), lanes: e0.lanes, oneway: e0.oneway, cls: e0.cls, ramp: e0.ramp, rank: ROAD_RANK[e0.cls] ?? 1, n0: first, n1: last, visits,
    });
    visits.forEach((n, k) => { nodes[n].through = id; nodes[n].throughS = visitS[k]; });
    const [ax, az] = outDir(pts, true), [bx, bz] = outDir(pts, false);
    nodes[first].arms.push({ chain: id, start: true, dx: ax, dz: az });
    nodes[last].arms.push({ chain: id, start: false, dx: bx, dz: bz });
  }
  return { nodes, chains };
}
