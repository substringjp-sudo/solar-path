/**
 * solidRoads.ts — 입체 도로 메시(시험판 `roadTrial.ts`). 입력은 C++ `road_grade_bake.h` 의 노면 줄, 두 엔진이 같은 메시를 씁니다.
 *
 * 정점마다 리본 자체 좌표(`uAcross`, `sAlong`, `carriageHalfW`, `flags`)를 함께 실어
 * 콘크리트 보도 테두리(3.5m, 고속도로·자동차전용도로는 제외) · 연석 · 아스팔트 · 차선을 매끄럽게 그립니다.
 */
import { ROAD_SIDEWALK_M } from '../buildings/roadLampAlign';

/** 도로 밑 땅을 노면보다 낮추는 깊이(m) — 연석 높이쯤. 땅 메시가 노면을 뚫지 않을 만큼이면 됩니다. */
const CUT_M = 0.2;
/** 입체로 놓는 거리(m). 이 밖은 칠한 도로 그대로. 고도가 촘촘한 자료만으로 정해지는 안쪽이라야 땅과 높이가 맞습니다. */
const REACH_M = 1100;
/** 땅에 칠한 아스팔트 · 연석 · 차선을 끄는 바깥 끝(m, 도시 지도 가운데 기준) — 이 안은 노면 메시만, 밖은 칠만. */
export const SOLID_ROAD_PAINT_CUT_M = REACH_M - 40;
/** 옆벽을 내리는 깊이(m) — 비탈 동네의 옹벽까지 */
const WALL_M = 12;
/** 관측자 둘레 이 거리 안은 조각을 이 크기(m)까지 잘게 — 앱의 깊이가 거리의 로그라 큰 조각은 앞으로 많이 당겨야 해서 가로등 밑동을 가립니다. */
const FINE_REACH_M = 400;
const FINE_M = 6;
/** 노면 줄의 점 간격(m) — `road_grade_bake.h` STEP_M */
const STEP_M = 10;
/** 노면 줄 한 점: 동, 남, 높이, 반폭(음수 = 끝점) */
const REC = 4;
/**
 * 정점 한 개(8 float):
 * - [0..3]: 동, 남, 높이, 조각 크기(m, 깊이를 당기는 양에 씀 · 늘 0 보다 큼) + 깊이 층 × SOLID_ROAD_LAYER
 * - [4..7]: uAcross(중심선 좌우 m), sAlong(중심선 누적 m), carriageHalfW(차도 반폭 m), flags(0=옆벽, 1=윗면 | 2=보도없음 | lanes*8)
 */
export const SOLID_ROAD_FLOATS = 8;
export const SOLID_ROAD_LAYER = 1024;

/** 도로 묶음(packRoads) 앞에 붙이는 요청 기록 */
export const SOLID_ROAD_HEADER: readonly number[] = [0, CUT_M, REACH_M, ROAD_SIDEWALK_M];

export interface SolidRoadMesh { vertices: Float32Array; indices: Uint32Array }

/**
 * 전체 반폭(m)에서 고속도로·자동차전용도로 여부(보도 없음), 차도 반폭(m), 차로 수를 복원합니다.
 * - motorway(24m): 12.0 (보도 없음)
 * - trunk(20m): 10.0 (보도 없음)
 * - primary(16m): 8.0 + 3.5 = 11.5
 * - secondary(12m): 6.0 + 3.5 = 9.5
 * - tertiary(10m): 5.0 + 3.5 = 8.5
 * - minor(7m): 3.5 + 3.5 = 7.0
 */
function classifyRibbonWidth(w: number): { carriageHalfW: number; noSidewalk: boolean; lanes: number } {
  const noSidewalk = Math.abs(w - 12.0) < 0.08 || Math.abs(w - 10.0) < 0.08;
  const carriageHalfW = noSidewalk ? w : Math.max(0.5, w - ROAD_SIDEWALK_M);
  const fullW = carriageHalfW * 2;
  const lanes = fullW >= 20 ? 6 : fullW >= 12 ? 4 : fullW >= 10 ? 2 : 0;
  return { carriageHalfW, noSidewalk, lanes };
}

/**
 * 줄마다 깊이 층(0 ~ 7) — 겹치는 줄끼리는 다르게. 같은 깊이로 겹치면 더하기로 그리는 가로등 빛이 두 번 더해져 자글거립니다.
 * 돌려주는 값은 점마다(한 줄의 점은 모두 같음).
 */
function depthLayers(pts: Float32Array, n: number): Uint8Array {
  const CELL = 40, layer = new Uint8Array(n), cells = new Map<number, number[]>();
  for (let a = 0; a < n;) {
    let b = a, used = 0, l = 0;
    while (b < n - 1 && pts[b * REC + 3] >= 0) b++;
    for (let i = a; i <= b; i++) {
      const e = pts[i * REC], s = pts[i * REC + 1], w = Math.abs(pts[i * REC + 3]), cx = Math.floor(e / CELL), cy = Math.floor(s / CELL);
      for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) for (const j of cells.get(y * 4096 + x) ?? []) {
        if (Math.hypot(pts[j * REC] - e, pts[j * REC + 1] - s) < w + Math.abs(pts[j * REC + 3]) + STEP_M / 2) used |= 1 << layer[j];
      }
    }
    while (l < 7 && used & (1 << l)) l++;
    for (let i = a; i <= b; i++) {
      layer[i] = l;
      const key = Math.floor(pts[i * REC + 1] / CELL) * 4096 + Math.floor(pts[i * REC] / CELL), c = cells.get(key);
      if (c) c.push(i); else cells.set(key, [i]);
    }
    a = b + 1;
  }
  return layer;
}

export function buildSolidRoadMesh(pts: Float32Array | null | undefined): SolidRoadMesh | null {
  const n = pts ? Math.floor(pts.length / REC) : 0;
  if (!pts || n < 2) return null;
  const vert: number[] = [], indices: number[] = [];
  const quad = (a: number, b: number, c: number, d: number) => { indices.push(a, b, c, b, d, c); };

  const layer = depthLayers(pts, n);

  // 점마다 옆으로 벌릴 벡터(왼쪽 끝 → 가운데 → 오른쪽 끝): 앞뒤 방향의 평균에 직각, 꺾인 만큼 늘려 폭을 지킴
  const side = new Float32Array(n * 2);
  const along = new Float32Array(n);
  const isStart = (i: number) => i === 0 || pts[i * REC - 1] < 0, isEnd = (i: number) => i === n - 1 || pts[i * REC + 3] < 0;
  for (let i = 0; i < n; i++) {
    const o = i * REC, w = Math.abs(pts[o + 3]);
    along[i] = isStart(i) ? 0 : along[i - 1] + Math.hypot(pts[o] - pts[o - REC], pts[o + 1] - pts[o - REC + 1]);
    let ax = 0, ay = 0, bx = 0, by = 0, la = 0, lb = 0;
    if (!isStart(i)) { ax = pts[o] - pts[o - REC]; ay = pts[o + 1] - pts[o - REC + 1]; la = Math.hypot(ax, ay); }
    if (!isEnd(i)) { bx = pts[o + REC] - pts[o]; by = pts[o + REC + 1] - pts[o + 1]; lb = Math.hypot(bx, by); }
    if (la > 1e-3) { ax /= la; ay /= la; }
    if (lb > 1e-3) { bx /= lb; by /= lb; }
    let tx = ax + bx, ty = ay + by;
    const l = Math.hypot(tx, ty);
    if (l < 1e-3) { tx = ax || 1; ty = ay; } else { tx /= l; ty /= l; }
    const cos = la > 1e-3 && lb > 1e-3 ? Math.max(0.6, l * 0.5) : 1;
    side[2 * i] = (-ty * w) / cos; side[2 * i + 1] = (tx * w) / cos;
  }
  /** 노면을 가로지르는 한 줄(윗면 m + 1 개, 벽 밑 2 개). 첫 정점 번호를 돌려줌 */
  const row = (
    e: number, s: number, z: number, nx: number, ny: number, m: number, size: number,
    uHalf: number, sPos: number, carriageHalfW: number, topFlags: number,
  ): number => {
    const v = vert.length / SOLID_ROAD_FLOATS;
    for (let q = 0; q <= m; q++) {
      const f = (2 * q) / m - 1;
      vert.push(e + nx * f, s + ny * f, z, size, f * uHalf, sPos, carriageHalfW, topFlags);
    }
    // 옆벽(옹벽) 하단 두 정점은 flags = 0 (콘크리트 면)
    vert.push(
      e - nx, s - ny, z - WALL_M, size, -uHalf, sPos, carriageHalfW, 0,
      e + nx, s + ny, z - WALL_M, size, uHalf, sPos, carriageHalfW, 0,
    );
    return v;
  };
  /** 끝을 반원(두 마디)으로 — 칠한 도로의 끝이 둥글어, 네모로 자르면 교차로 모퉁이 칠이 밑의 땅에 남습니다. */
  const cap = (i: number, dir: number, from: number, m: number, size: number, w: number, carriageHalfW: number, topFlags: number) => {
    const o = i * REC, nx = side[2 * i], ny = side[2 * i + 1];
    let prev = from;
    for (const [al, wide] of [[0.71, 0.71], [1, 0.3]]) {
      const v = row(
        pts[o] + ny * al * dir, pts[o + 1] - nx * al * dir, pts[o + 2],
        nx * wide, ny * wide, m, size,
        w * wide, along[i] + al * w * dir, carriageHalfW, topFlags,
      );
      for (let c = 0; c < m; c++) quad(prev + c, prev + c + 1, v + c, v + c + 1);
      quad(prev, prev + m + 1, v, v + m + 1);
      quad(prev + m, prev + m + 2, v + m, v + m + 2);
      prev = v;
    }
    quad(prev, prev + m, prev + m + 1, prev + m + 2);
  };
  let last = -1, lastM = 0;
  for (let i = 0; i + 1 < n; i++) {
    if (isEnd(i)) continue;
    const o = i * REC, p = o + REC, w = Math.abs(pts[o + 3]), len = Math.hypot(pts[p] - pts[o], pts[p + 1] - pts[o + 1]);
    const info = classifyRibbonWidth(w);
    const topFlags = 1 + (info.noSidewalk ? 2 : 0) + info.lanes * 8;
    const fine = Math.hypot(pts[o], pts[o + 1]) < FINE_REACH_M;
    const m = fine ? Math.max(1, Math.ceil((2 * w) / FINE_M)) : 1, k = fine ? Math.max(1, Math.ceil(len / FINE_M)) : 1;
    const size = Math.hypot(fine ? FINE_M : STEP_M, (2 * w) / m) + layer[i] * SOLID_ROAD_LAYER;
    // 앞 마디와 이어지면 그 끝 줄을 함께 씀
    const joined = !isStart(i) && lastM === m;
    let prev = joined ? last : -1;
    for (let q = joined ? 1 : 0; q <= k; q++) {
      const f = q / k, mix = (a: number, b: number) => a + (b - a) * f;
      const sPos = mix(along[i], along[i + 1]);
      const v = row(
        mix(pts[o], pts[p]), mix(pts[o + 1], pts[p + 1]), mix(pts[o + 2], pts[p + 2]),
        mix(side[2 * i], side[2 * i + 2]), mix(side[2 * i + 1], side[2 * i + 3]),
        m, size, w, sPos, info.carriageHalfW, topFlags,
      );
      if (prev >= 0) {
        for (let c = 0; c < m; c++) quad(prev + c, prev + c + 1, v + c, v + c + 1);
        quad(prev, prev + m + 1, v, v + m + 1);
        quad(prev + m, prev + m + 2, v + m, v + m + 2);
      }
      if (q === 0 && isStart(i)) cap(i, -1, v, m, size, w, info.carriageHalfW, topFlags);
      if (q === k && isEnd(i + 1)) cap(i + 1, 1, v, m, size, w, info.carriageHalfW, topFlags);
      prev = v;
    }
    last = prev; lastM = m;
  }
  return { vertices: Float32Array.from(vert), indices: Uint32Array.from(indices) };
}
