/**
 * nearWalls.ts — 근경 정밀(실험, 기본 끔)의 벽 다듬기.
 *
 *   ① 창 칸을 **벽마다 가운데로** 맞춤: 원래 가로 좌표는 건물 둘레를 이어 재서 모서리에서 창이 잘립니다.
 *   ② 긴 벽을 **거리에 맞춰 나눔**: 화면 깊이는 거리의 로그(bf_ringRadius)라, 벽 양 끝 두 점만 이으면 가운데가 실제보다
 *      뒤로 밀려 땅이 벽 밑을 파고듭니다(벽 밑선이 휘어 보임). 조각 길이 = 관측자까지 거리의 약 0.3배라 먼 벽은 그대로입니다.
 *   ③ 벽을 **땅속으로 더 내림**: 도심 고도 자료(지표 모델)에는 빌딩 높이가 섞여 있어 건물 바닥이 앞쪽 땅보다 몇 m 떠 보입니다.
 */
import { SKIRT_DEPTH_M, WINDOW_CELL_M as CELL_M, type BuildingMeshData } from './buildingTiles';

const STEP_RATIO = 0.3;
const STEP_MIN_M = 1.5;
const EXTRA_SKIRT_M = 16;   // 창 칸의 정수배(5층)라 창 자리는 그대로

type WallSrc = Pick<BuildingMeshData, 'positions' | 'normals' | 'groundPos' | 'wallCoords' | 'styles' | 'vertexCount'>;

/** i 에서 시작하는 벽 조각의 정점 수: 네모 벽이면 6, 아니면 3. */
function wallRun(d: WallSrc, i: number): number {
  const { normals: n, wallCoords: w } = d;
  const j = i + 3;
  if (j + 2 >= d.vertexCount || Math.abs(n[3 * j + 1]) > 0.5) return 3;
  if (Math.abs(n[3 * i] - n[3 * j]) + Math.abs(n[3 * i + 2] - n[3 * j + 2]) > 1e-3) return 3;
  if (d.groundPos[2 * i] !== d.groundPos[2 * j] || d.groundPos[2 * i + 1] !== d.groundPos[2 * j + 1]) return 3;
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (let k = i; k < i + 6; k++) { u0 = Math.min(u0, w[4 * k]); u1 = Math.max(u1, w[4 * k]); v0 = Math.min(v0, w[4 * k + 1]); v1 = Math.max(v1, w[4 * k + 1]); }
  const corners = new Set<number>();
  for (let k = i; k < i + 6; k++) {
    const cu = w[4 * k] - u0 < 0.02 ? 0 : u1 - w[4 * k] < 0.02 ? 1 : -9, cv = w[4 * k + 1] - v0 < 0.02 ? 0 : v1 - w[4 * k + 1] < 0.02 ? 2 : -9;
    if (cu < 0 || cv < 0) return 3;
    corners.add(cu + cv);
  }
  return corners.size === 4 ? 6 : 3;
}

export function refineNearWalls(src: BuildingMeshData): BuildingMeshData {
  const { normals: N, groundPos: G, styles: S } = src;
  const nV = src.vertexCount;
  const P = new Float32Array(src.positions), W = new Float32Array(src.wallCoords);
  for (let k = 0; k < nV; k++) {
    if (Math.abs(N[3 * k + 1]) > 0.5 || P[3 * k + 1] > -SKIRT_DEPTH_M + 0.05) continue;
    P[3 * k + 1] -= EXTRA_SKIRT_M;
    W[4 * k + 1] -= EXTRA_SKIRT_M;
  }
  const sunk = { ...src, positions: P, wallCoords: W };
  const pos: number[] = [], nor: number[] = [], gnd: number[] = [], wall: number[] = [], sty: number[] = [];
  const copy = (k: number, du: number, cols: number) => {
    pos.push(P[3 * k], P[3 * k + 1], P[3 * k + 2]);
    nor.push(N[3 * k], N[3 * k + 1], N[3 * k + 2]);
    gnd.push(G[2 * k], G[2 * k + 1]);
    wall.push(W[4 * k] - du, W[4 * k + 1], cols, W[4 * k + 3]);
    sty.push(S ? S[k] : 0);
  };
  for (let i = 0; i + 2 < nV;) {
    if (Math.abs(N[3 * i + 1]) > 0.5) { for (let k = i; k < i + 3; k++) copy(k, 0, W[4 * k + 2]); i += 3; continue; }
    const n = wallRun(sunk, i);
    let k0 = i, k1 = i;
    for (let k = i; k < i + n; k++) { if (W[4 * k] < W[4 * k0]) k0 = k; if (W[4 * k] > W[4 * k1]) k1 = k; }
    const u0 = W[4 * k0], len = W[4 * k1] - u0;
    const cols = Math.floor((len + 0.05) / CELL_M);
    const du = cols >= 1 ? u0 + (len - cols * CELL_M) / 2 : 0;
    const colOf = (k: number) => (cols >= 1 ? cols : W[4 * k + 2]);
    const ax = P[3 * k0], az = P[3 * k0 + 2], ex = P[3 * k1] - ax, ez = P[3 * k1 + 2] - az;
    const cuts = [0];
    if (n === 6 && len > STEP_MIN_M) {
      for (let t = 0; t < 1;) {
        // 조각의 가운데쯤 거리로 길이를 정함(다가가는 쪽에서 너무 길지 않게 한 번 더 봄)
        const at = (q: number) => Math.max(STEP_MIN_M, STEP_RATIO * Math.hypot(ax + ex * q, az + ez * q));
        const step = Math.min(at(t), at(Math.min(1, t + at(t) / len)));
        t = t + step / len > 1 - 0.35 * (step / len) ? 1 : t + step / len;
        cuts.push(t);
      }
    } else cuts.push(1);
    if (cuts.length === 2) { for (let k = i; k < i + n; k++) copy(k, du, colOf(k)); i += n; continue; }
    for (let c = 1; c < cuts.length; c++) {
      for (let k = i; k < i + n; k++) {
        const t = W[4 * k] - u0 < 0.5 * len ? cuts[c - 1] : cuts[c];
        pos.push(ax + ex * t, P[3 * k + 1], az + ez * t);
        nor.push(N[3 * k], N[3 * k + 1], N[3 * k + 2]);
        gnd.push(G[2 * k], G[2 * k + 1]);
        wall.push(u0 + len * t - du, W[4 * k + 1], colOf(k), W[4 * k + 3]);
        sty.push(S ? S[k] : 0);
      }
    }
    i += n;
  }
  return {
    ...src,
    positions: new Float32Array(pos), normals: new Float32Array(nor), groundPos: new Float32Array(gnd),
    wallCoords: new Float32Array(wall), styles: new Float32Array(sty), vertexCount: pos.length / 3,
  };
}
