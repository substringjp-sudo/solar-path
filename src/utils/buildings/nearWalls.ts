/**
 * nearWalls.ts — 구면 로그 투영(bf_ringRadius) 현(chord) 침하 보정 및 근경 정밀 벽 다듬기.
 *
 *   ① 긴 벽을 **카메라(eyeOffset) 기준 거리에 맞춰 가로·세로로 분할**:
 *      화면 깊이가 거리의 로그(bf_ringRadius)라 벽을 분할 없이 그리면 구면 현이 카메라 쪽으로 크게 파고들어
 *      뒤쪽 고층 건물이 앞쪽 건물을 뚫고 나오거나(대각선 찢어짐), 땅이 벽 밑을 아치형으로 파먹습니다.
 *      가로·세로 각도 폭을 ~8° 이내로 제한해 현 처짐을 억제합니다.
 *   ② 큰 지붕 삼각형도 카메라 근처에서는 재귀 분할해 지붕 가운데가 안쪽으로 꺼지며 벽과 겹치는 현상을 막습니다.
 *   ③ 근경 정밀(`nearDetail: true`)일 때는 창 칸을 벽마다 가운데로 맞추고 벽 스커트를 땅속으로 더 내립니다.
 */
import { nativeCanRefineNearWalls, nativeRefineNearWalls } from '../../../modules/native-bake';
import { SKIRT_DEPTH_M, WINDOW_CELL_M as CELL_M, type BuildingMeshData } from './buildingTiles';

const H_STEP_RATIO = 0.14;
const H_STEP_MIN_M = 1.5;
const V_STEP_RATIO = 0.16;
const V_STEP_MIN_M = 2.5;
const ROOF_STEP_RATIO = 0.18;
const ROOF_STEP_MIN_M = 3.0;
const ROOF_MAX_DEPTH = 3;
const WALL_TRI_RATIO = 0.14;
const WALL_TRI_MIN_M = 2.0;
const WALL_TRI_MAX_DEPTH = 4;
/** 카메라가 재분할 임계치(45m)만큼 이동하기 전에도 근경 품질을 유지하기 위한 안전 여유 거리(m). */
const EYE_MARGIN_M = 35;
const EXTRA_SKIRT_M = 0;   // SKIRT_DEPTH_M 이 이미 19.2 m(6층)로 확장되어 중복 연장 생략

export interface RefineNearWallsOpts {
  eyeEastM?: number;
  eyeSouthM?: number;
  nearDetail?: boolean;
  /** 원본 정점 번호(오름차순, 건물 경계). `marksOut` 에 다듬은 뒤의 자리를 적습니다. */
  marks?: Uint32Array;
  marksOut?: Uint32Array;
}

export type WallSrc = Pick<BuildingMeshData, 'positions' | 'normals' | 'groundPos' | 'wallCoords' | 'styles' | 'vertexCount'>;

/** i 에서 시작하는 벽 조각의 정점 수: 네모 벽이면 6, 아니면 3. */
function wallRun(d: WallSrc, i: number): number {
  const { normals: n, wallCoords: w } = d;
  const j = i + 3;
  if (j + 2 >= d.vertexCount || Math.abs(n[3 * j + 1]) > 0.5) return 3;
  if (Math.abs(n[3 * i] - n[3 * j]) + Math.abs(n[3 * i + 2] - n[3 * j + 2]) > 1e-3) return 3;
  if (d.groundPos[2 * i] !== d.groundPos[2 * j] || d.groundPos[2 * i + 1] !== d.groundPos[2 * j + 1]) return 3;
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (let k = i; k < i + 6; k++) { u0 = Math.min(u0, w[4 * k]); u1 = Math.max(u1, w[4 * k]); v0 = Math.min(v0, w[4 * k + 1]); v1 = Math.max(v1, w[4 * k + 1]); }
  let mask = 0;
  for (let k = i; k < i + 6; k++) {
    const cu = w[4 * k] - u0 < 0.02 ? 0 : u1 - w[4 * k] < 0.02 ? 1 : -9, cv = w[4 * k + 1] - v0 < 0.02 ? 0 : v1 - w[4 * k + 1] < 0.02 ? 2 : -9;
    if (cu < 0 || cv < 0) return 3;
    mask |= 1 << (cu + cv);
  }
  return mask === 0xF ? 6 : 3;
}

export const REFINE_RADIUS_M = 650;
/** 눈이 이만큼 옮겨 가면 벽을 다시 다듬음 */
export const REBUILD_MOVE_M = 45;
/** 다듬을 칸을 고르는 거리 */
export const NEAR_REACH_M = REFINE_RADIUS_M + REBUILD_MOVE_M;
const FAR_SKIP_R2 = REFINE_RADIUS_M * REFINE_RADIUS_M;

/** C++ 짝: near_walls_bake.h refineNearWalls — 바이트까지 같게 둘을 함께 고칩니다. 보통은 `refineWalls` 로 부릅니다. */
export function refineNearWalls(src: WallSrc, opts: RefineNearWallsOpts = {}): WallSrc {
  const eyeE = Number.isFinite(opts.eyeEastM) ? opts.eyeEastM! : 0;
  const eyeS = Number.isFinite(opts.eyeSouthM) ? opts.eyeSouthM! : 0;
  const nearDetail = opts.nearDetail ?? true;

  const { normals: N, groundPos: G, styles: S } = src;
  const nV = src.vertexCount;
  if (nV <= 0) return src;
  const marks = opts.marks, marksOut = opts.marksOut;
  let mk = 0;
  const needSkirt = nearDetail && EXTRA_SKIRT_M > 0;
  const P = needSkirt ? new Float32Array(src.positions) : src.positions;
  const W = needSkirt ? new Float32Array(src.wallCoords) : src.wallCoords;
  if (needSkirt) {
    for (let k = 0; k < nV; k++) {
      if (Math.abs(N[3 * k + 1]) > 0.5 || P[3 * k + 1] > -SKIRT_DEPTH_M + 0.05) continue;
      P[3 * k + 1] -= EXTRA_SKIRT_M;
      W[4 * k + 1] -= EXTRA_SKIRT_M;
    }
  }
  const sunk = needSkirt ? { ...src, positions: P, wallCoords: W } : src;

  let cap = Math.max(64, Math.ceil(nV * 1.12));
  let vLen = 0;
  let pos = new Float32Array(cap * 3);
  let nor = new Float32Array(cap * 3);
  let gnd = new Float32Array(cap * 2);
  let wall = new Float32Array(cap * 4);
  let sty = new Float32Array(cap);

  const grow = (need: number) => {
    let nextCap = cap;
    while (nextCap < need) nextCap = Math.ceil(nextCap * 1.5);
    const nPos = new Float32Array(nextCap * 3); nPos.set(pos.subarray(0, vLen * 3)); pos = nPos;
    const nNor = new Float32Array(nextCap * 3); nNor.set(nor.subarray(0, vLen * 3)); nor = nNor;
    const nGnd = new Float32Array(nextCap * 2); nGnd.set(gnd.subarray(0, vLen * 2)); gnd = nGnd;
    const nWall = new Float32Array(nextCap * 4); nWall.set(wall.subarray(0, vLen * 4)); wall = nWall;
    const nSty = new Float32Array(nextCap); nSty.set(sty.subarray(0, vLen)); sty = nSty;
    cap = nextCap;
  };

  const pushVert = (
    px: number, py: number, pz: number,
    nx: number, ny: number, nz: number,
    gx: number, gz: number,
    w0: number, w1: number, w2: number, w3: number,
    st: number,
  ) => {
    if (vLen >= cap) grow(vLen + 1);
    const i3 = vLen * 3, i2 = vLen * 2, i4 = vLen * 4;
    pos[i3] = px; pos[i3 + 1] = py; pos[i3 + 2] = pz;
    nor[i3] = nx; nor[i3 + 1] = ny; nor[i3 + 2] = nz;
    gnd[i2] = gx; gnd[i2 + 1] = gz;
    wall[i4] = w0; wall[i4 + 1] = w1; wall[i4 + 2] = w2; wall[i4 + 3] = w3;
    sty[vLen] = st;
    vLen++;
  };

  const copyBulk = (start: number, count: number) => {
    if (vLen + count > cap) grow(vLen + count);
    pos.set(P.subarray(start * 3, (start + count) * 3), vLen * 3);
    nor.set(N.subarray(start * 3, (start + count) * 3), vLen * 3);
    gnd.set(G.subarray(start * 2, (start + count) * 2), vLen * 2);
    wall.set(W.subarray(start * 4, (start + count) * 4), vLen * 4);
    if (S) sty.set(S.subarray(start, start + count), vLen);
    vLen += count;
  };

  const effDist = (x: number, z: number) => Math.max(8, Math.hypot(x - eyeE, z - eyeS) - EYE_MARGIN_M);

  const copy = (k: number, du: number, cols: number) => {
    pushVert(
      P[3 * k], P[3 * k + 1], P[3 * k + 2],
      N[3 * k], N[3 * k + 1], N[3 * k + 2],
      G[2 * k], G[2 * k + 1],
      W[4 * k] - du, W[4 * k + 1], cols, W[4 * k + 3],
      S ? S[k] : 0,
    );
  };

  const emitRoofTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    nx: number, ny: number, nz: number,
    gx: number, gz: number,
    w0: number, w1: number, w2: number, w3: number,
    styleId: number,
    depth: number,
  ) => {
    if (depth < ROOF_MAX_DEPTH) {
      const eAB = Math.hypot(bx - ax, bz - az);
      const eBC = Math.hypot(cx - bx, cz - bz);
      const eCA = Math.hypot(ax - cx, az - cz);
      const maxE = Math.max(eAB, eBC, eCA);
      if (maxE > ROOF_STEP_MIN_M) {
        const dMin = Math.min(
          effDist(ax, az),
          effDist(bx, bz),
          effDist(cx, cz),
          effDist((ax + bx + cx) / 3, (az + bz + cz) / 3),
        );
        const allow = Math.max(ROOF_STEP_MIN_M, ROOF_STEP_RATIO * dMin);
        if (maxE > allow) {
          const mabx = (ax + bx) * 0.5, maby = (ay + by) * 0.5, mabz = (az + bz) * 0.5;
          const mbcx = (bx + cx) * 0.5, mbcy = (by + cy) * 0.5, mbcz = (bz + cz) * 0.5;
          const mcax = (cx + ax) * 0.5, mcay = (cy + ay) * 0.5, mcaz = (cz + az) * 0.5;
          const d1 = depth + 1;
          emitRoofTri(ax, ay, az, mabx, maby, mabz, mcax, mcay, mcaz, nx, ny, nz, gx, gz, w0, w1, w2, w3, styleId, d1);
          emitRoofTri(mabx, maby, mabz, bx, by, bz, mbcx, mbcy, mbcz, nx, ny, nz, gx, gz, w0, w1, w2, w3, styleId, d1);
          emitRoofTri(mcax, mcay, mcaz, mbcx, mbcy, mbcz, cx, cy, cz, nx, ny, nz, gx, gz, w0, w1, w2, w3, styleId, d1);
          emitRoofTri(mabx, maby, mabz, mbcx, mbcy, mbcz, mcax, mcay, mcaz, nx, ny, nz, gx, gz, w0, w1, w2, w3, styleId, d1);
          return;
        }
      }
    }
    pushVert(ax, ay, az, nx, ny, nz, gx, gz, w0, w1, w2, w3, styleId);
    pushVert(bx, by, bz, nx, ny, nz, gx, gz, w0, w1, w2, w3, styleId);
    pushVert(cx, cy, cz, nx, ny, nz, gx, gz, w0, w1, w2, w3, styleId);
  };

  const emitWallTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    ua: number, va: number,
    ub: number, vb: number,
    uc: number, vc: number,
    nx: number, ny: number, nz: number,
    gx: number, gz: number,
    cols: number, rows: number,
    styleId: number,
    depth: number,
  ) => {
    if (depth < WALL_TRI_MAX_DEPTH) {
      const eAB = Math.hypot(bx - ax, by - ay, bz - az);
      const eBC = Math.hypot(cx - bx, cy - by, cz - bz);
      const eCA = Math.hypot(ax - cx, ay - cy, az - cz);
      const maxE = Math.max(eAB, eBC, eCA);
      if (maxE > WALL_TRI_MIN_M) {
        const dMin = Math.min(
          effDist(ax, az),
          effDist(bx, bz),
          effDist(cx, cz),
          effDist((ax + bx + cx) / 3, (az + bz + cz) / 3),
        );
        const allow = Math.max(WALL_TRI_MIN_M, WALL_TRI_RATIO * dMin);
        if (maxE > allow) {
          const mabx = (ax + bx) * 0.5, maby = (ay + by) * 0.5, mabz = (az + bz) * 0.5;
          const mbcx = (bx + cx) * 0.5, mbcy = (by + cy) * 0.5, mbcz = (bz + cz) * 0.5;
          const mcax = (cx + ax) * 0.5, mcay = (cy + ay) * 0.5, mcaz = (cz + az) * 0.5;
          const hasWin = cols > 0 && rows > 0 && ua >= 0 && ub >= 0 && uc >= 0;
          const uab = hasWin ? (ua + ub) * 0.5 : ua, vab = hasWin ? (va + vb) * 0.5 : va;
          const ubc = hasWin ? (ub + uc) * 0.5 : ub, vbc = hasWin ? (vb + vc) * 0.5 : vb;
          const uca = hasWin ? (uc + ua) * 0.5 : uc, vca = hasWin ? (vc + va) * 0.5 : vc;
          const d1 = depth + 1;
          emitWallTri(ax, ay, az, mabx, maby, mabz, mcax, mcay, mcaz, ua, va, uab, vab, uca, vca, nx, ny, nz, gx, gz, cols, rows, styleId, d1);
          emitWallTri(mabx, maby, mabz, bx, by, bz, mbcx, mbcy, mbcz, uab, vab, ub, vb, ubc, vbc, nx, ny, nz, gx, gz, cols, rows, styleId, d1);
          emitWallTri(mcax, mcay, mcaz, mbcx, mbcy, mbcz, cx, cy, cz, uca, vca, ubc, vbc, uc, vc, nx, ny, nz, gx, gz, cols, rows, styleId, d1);
          emitWallTri(mabx, maby, mabz, mbcx, mbcy, mbcz, mcax, mcay, mcaz, uab, vab, ubc, vbc, uca, vca, nx, ny, nz, gx, gz, cols, rows, styleId, d1);
          return;
        }
      }
    }
    pushVert(ax, ay, az, nx, ny, nz, gx, gz, ua, va, cols, rows, styleId);
    pushVert(bx, by, bz, nx, ny, nz, gx, gz, ub, vb, cols, rows, styleId);
    pushVert(cx, cy, cz, nx, ny, nz, gx, gz, uc, vc, cols, rows, styleId);
  };

  for (let i = 0; i + 2 < nV;) {
    while (marks && marksOut && mk < marks.length && marks[mk] <= i) marksOut[mk++] = vLen;
    // 650m 바깥 건물은 구면 현 분할/근거리 창문 정렬이 불필요하므로 연속 구간을 TypedArray.set으로 일괄 복사
    const gdx = G[2 * i] - eyeE;
    const gdz = G[2 * i + 1] - eyeS;
    if (gdx * gdx + gdz * gdz > FAR_SKIP_R2) {
      let end = i + 3;
      const stop = marks && mk < marks.length ? marks[mk] : nV;
      while (end + 2 < nV && end < stop) {
        const dx = G[2 * end] - eyeE;
        const dz = G[2 * end + 1] - eyeS;
        if (dx * dx + dz * dz <= FAR_SKIP_R2) break;
        end += 3;
      }
      copyBulk(i, end - i);
      i = end;
      continue;
    }
    if (Math.abs(N[3 * i + 1]) > 0.5) {
      const styleId = S ? S[i] : 0;
      emitRoofTri(
        P[3 * i], P[3 * i + 1], P[3 * i + 2],
        P[3 * (i + 1)], P[3 * (i + 1) + 1], P[3 * (i + 1) + 2],
        P[3 * (i + 2)], P[3 * (i + 2) + 1], P[3 * (i + 2) + 2],
        N[3 * i], N[3 * i + 1], N[3 * i + 2],
        G[2 * i], G[2 * i + 1],
        W[4 * i], W[4 * i + 1], W[4 * i + 2], W[4 * i + 3],
        styleId,
        0,
      );
      i += 3;
      continue;
    }

    const n = wallRun(sunk, i);
    if (n === 3) {
      const styleId = S ? S[i] : 0;
      emitWallTri(
        P[3 * i], P[3 * i + 1], P[3 * i + 2],
        P[3 * (i + 1)], P[3 * (i + 1) + 1], P[3 * (i + 1) + 2],
        P[3 * (i + 2)], P[3 * (i + 2) + 1], P[3 * (i + 2) + 2],
        W[4 * i], W[4 * i + 1],
        W[4 * (i + 1)], W[4 * (i + 1) + 1],
        W[4 * (i + 2)], W[4 * (i + 2) + 1],
        N[3 * i], N[3 * i + 1], N[3 * i + 2],
        G[2 * i], G[2 * i + 1],
        W[4 * i + 2], W[4 * i + 3],
        styleId,
        0,
      );
      i += 3;
      continue;
    }

    // subdivideFootprintXZ가 긴 평면 외벽을 18m(중거리 36m) 간격으로 쪼갠 연속 쿼드를 하나의 벽면으로 묶어
    // 창문 열(u) 오프셋이 분할선마다 0으로 초기화되며 불 켜짐 패턴이 옆으로 반복되는 현상을 막습니다.
    const quadMetrics = (base: number) => {
      let qk0 = base, qk1 = base;
      let qyMin = Infinity, qyMax = -Infinity, qvMin = Infinity, qvMax = -Infinity;
      for (let k = base; k < base + 6; k++) {
        if (W[4 * k] < W[4 * qk0]) qk0 = k;
        if (W[4 * k] > W[4 * qk1]) qk1 = k;
        const y = P[3 * k + 1], v = W[4 * k + 1];
        if (y < qyMin) qyMin = y;
        if (y > qyMax) qyMax = y;
        if (v < qvMin) qvMin = v;
        if (v > qvMax) qvMax = v;
      }
      const qu0 = W[4 * qk0], qu1 = W[4 * qk1];
      return { k0: qk0, k1: qk1, u0: qu0, u1: qu1, len: qu1 - qu0, yMin: qyMin, yMax: qyMax, vMin: qvMin, vMax: qvMax };
    };

    const firstM = quadMetrics(i);
    const hasWin = W[4 * i + 2] > 0 && W[4 * i + 3] > 0 && firstM.u0 >= 0;
    const baseStyle = S ? S[i] : 0;
    const baseRows = W[4 * i + 3];
    const quads: Array<{ idx: number; m: ReturnType<typeof quadMetrics> }> = [{ idx: i, m: firstM }];
    let groupU1 = firstM.u1;
    let next = i + n;
    while (hasWin && next + 5 < nV) {
      if (Math.abs(N[3 * next + 1]) > 0.5) break;
      if (wallRun(sunk, next) !== 6) break;
      if (G[2 * next] !== G[2 * i] || G[2 * next + 1] !== G[2 * i + 1]) break;
      if (Math.abs(N[3 * next] - N[3 * i]) + Math.abs(N[3 * next + 2] - N[3 * i + 2]) > 1e-3) break;
      if ((S ? S[next] : 0) !== baseStyle || Math.abs(W[4 * next + 3] - baseRows) > 1e-2) break;
      const nm = quadMetrics(next);
      if (nm.u0 < 0 || W[4 * next + 2] <= 0 || Math.abs(nm.u0 - groupU1) > 0.05) break;
      if (
        Math.abs(nm.yMin - firstM.yMin) > 0.05 ||
        Math.abs(nm.yMax - firstM.yMax) > 0.05 ||
        Math.abs(nm.vMin - firstM.vMin) > 0.05 ||
        Math.abs(nm.vMax - firstM.vMax) > 0.05
      ) break;
      quads.push({ idx: next, m: nm });
      groupU1 = nm.u1;
      next += 6;
    }

    const groupLen = groupU1 - firstM.u0;
    const cols = nearDetail && hasWin ? Math.floor((groupLen + 0.05) / CELL_M) : 0;
    const du = nearDetail && hasWin && cols >= 1 ? firstM.u0 + (groupLen - cols * CELL_M) / 2 : 0;
    const colOf = (k: number) => (nearDetail && hasWin && cols >= 1 ? cols : W[4 * k + 2]);

    for (let qi = 0; qi < quads.length; qi++) {
      const qIdx = quads[qi].idx;
      const { k0, k1, u0, len, yMin, yMax, vMin, vMax } = quads[qi].m;
      const ax = P[3 * k0], az = P[3 * k0 + 2], ex = P[3 * k1] - ax, ez = P[3 * k1 + 2] - az;
      const hCuts = [0];
      if (len > H_STEP_MIN_M) {
        const at = (q: number) => Math.max(H_STEP_MIN_M, H_STEP_RATIO * effDist(ax + ex * q, az + ez * q));
        for (let t = 0; t < 1;) {
          const step = Math.min(at(t), at(Math.min(1, t + at(t) / len)));
          t = t + step / len > 1 - 0.35 * (step / len) ? 1 : t + step / len;
          hCuts.push(t);
        }
      } else {
        hCuts.push(1);
      }

      const hSpan = yMax - yMin;
      const vSpan = vMax - vMin;
      let vStrips = 1;
      if (hSpan > V_STEP_MIN_M) {
        const dWall = Math.min(
          effDist(ax, az),
          effDist(ax + ex, az + ez),
          effDist(ax + ex * 0.5, az + ez * 0.5),
        );
        const vStep = Math.max(V_STEP_MIN_M, V_STEP_RATIO * dWall);
        if (hSpan > vStep * 1.15) {
          vStrips = Math.min(20, Math.ceil(hSpan / vStep));
        }
      }

      if (hCuts.length === 2 && vStrips === 1) {
        for (let k = qIdx; k < qIdx + 6; k++) copy(k, du, colOf(k));
        continue;
      }

      const yMidThresh = yMin + hSpan * 0.5;
      for (let r = 0; r < vStrips; r++) {
        const s0 = r / vStrips;
        const s1 = (r + 1) / vStrips;
        for (let c = 1; c < hCuts.length; c++) {
          for (let k = qIdx; k < qIdx + 6; k++) {
            const t = W[4 * k] - u0 < 0.5 * len ? hCuts[c - 1] : hCuts[c];
            const s = P[3 * k + 1] < yMidThresh ? s0 : s1;
            pushVert(
              ax + ex * t, yMin + hSpan * s, az + ez * t,
              N[3 * k], N[3 * k + 1], N[3 * k + 2],
              G[2 * k], G[2 * k + 1],
              u0 + len * t - du, vMin + vSpan * s, colOf(k), W[4 * k + 3],
              S ? S[k] : 0,
            );
          }
        }
      }
    }
    i = next;
  }
  return {
    ...src,
    positions: pos.subarray(0, vLen * 3),
    normals: nor.subarray(0, vLen * 3),
    groundPos: gnd.subarray(0, vLen * 2),
    wallCoords: wall.subarray(0, vLen * 4),
    styles: sty.subarray(0, vLen),
    vertexCount: vLen,
  };
}

/** 이어진 정점 구간 하나(칸 하나 = 건물 경계에서 끊김) */
export interface WallRun { from: WallSrc; start: number; count: number }
/** 여러 구간을 이어 C++ 입력 모양으로 놓은 것. `src` 의 배열은 모두 `input` 을 들여다봅니다. */
export interface WallPart { input: Uint8Array; src: WallSrc; marks: Uint32Array }
/** `start` = 구간마다 다듬은 뒤의 첫 정점 */
export type RefinedWalls = WallSrc & { start: Uint32Array };

const HEAD_BYTES = 32;

export function joinWalls(runs: readonly WallRun[]): WallPart {
  const n = runs.reduce((a, r) => a + r.count, 0), m = runs.length;
  const buf = new ArrayBuffer(HEAD_BYTES + m * 4 + n * 13 * 4), marks = new Uint32Array(buf, HEAD_BYTES, m);
  let o = HEAD_BYTES + m * 4;
  const f32 = (k: number) => { const a = new Float32Array(buf, o, n * k); o += n * k * 4; return a; };
  const src = { positions: f32(3), normals: f32(3), groundPos: f32(2), wallCoords: f32(4), styles: f32(1), vertexCount: n };
  let v = 0;
  runs.forEach(({ from, start, count }, i) => {
    marks[i] = v;
    for (const [to, a, k] of [[src.positions, from.positions, 3], [src.normals, from.normals, 3], [src.groundPos, from.groundPos, 2], [src.wallCoords, from.wallCoords, 4], [src.styles, from.styles, 1]] as const) {
      if (a) to.set(a.subarray(start * k, (start + count) * k), v * k);
    }
    v += count;
  });
  return { input: new Uint8Array(buf), src, marks };
}

function refineJs({ src, marks }: WallPart, eyeEastM: number, eyeSouthM: number, nearDetail: boolean): RefinedWalls {
  const start = new Uint32Array(marks.length);
  return { ...refineNearWalls(src, { eyeEastM, eyeSouthM, nearDetail, marks, marksOut: start }), start };
}

/**
 * 벽 다듬기 — C++ 핵이 준비돼 있으면 별도 스레드(Promise), 아니면 그 자리에서 JS. 실패하면 JS 로 다시 합니다.
 * C++ 로 갈 때는 `part` 의 버퍼를 복사해 넘깁니다(실패하면 다시 써야 하므로).
 */
export function refineWalls(part: WallPart, eyeEastM: number, eyeSouthM: number, nearDetail: boolean): RefinedWalls | Promise<RefinedWalls> {
  const n = part.src.vertexCount, m = part.marks.length;
  if (n < 3) return { ...part.src, start: new Uint32Array(m) };
  const job = nativeRefineNearWalls(() => {
    const head = part.input.slice();
    new Uint32Array(head.buffer, 0, 4).set([n, 1 | (nearDetail ? 2 : 0), m, 0]);
    new Float64Array(head.buffer, 16, 2).set([eyeEastM, eyeSouthM]);
    return head;
  });
  if (!job) return refineJs(part, eyeEastM, eyeSouthM, nearDetail);
  return job.then((res) => {
    const raw = res && res.byteOffset % 4 ? res.slice() : res;
    const v = raw && raw.byteLength >= 8 ? new Uint32Array(raw.buffer, raw.byteOffset, 1)[0] : 0;
    if (!raw || raw.byteLength !== 8 + m * 4 + v * 52 || v < 3) return refineJs(part, eyeEastM, eyeSouthM, nearDetail);
    let o = raw.byteOffset + 8;
    const start = new Uint32Array(raw.buffer, o, m); o += m * 4;
    const f32 = (k: number) => { const a = new Float32Array(raw.buffer, o, v * k); o += v * k * 4; return a; };
    return { positions: f32(3), normals: f32(3), groundPos: f32(2), wallCoords: f32(4), styles: f32(1), vertexCount: v, start };
  });
}
/** 지금 부르면 별도 스레드로 가는지 */
refineWalls.isAsync = (): boolean => nativeCanRefineNearWalls();
