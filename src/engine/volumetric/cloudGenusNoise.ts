/** cloudGenus.ts 분할 조각 — 계산 그대로, 파일만 나눔. */
import { mulberry32 as rng } from '../../utils/math';
import { GenusLayer } from './cloudGenusParams';

// ───── 주기 경계 잡음 ─────
export type F2 = (u: number, v: number) => number;
function periodicNoise(n: number, seed: number): F2 {
  const r = rng(seed), g = new Float32Array(n * n);
  for (let i = 0; i < g.length; i++) g[i] = r();
  return (u, v) => {
    const x = u * n, y = v * n, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    let i0 = x0 % n; if (i0 < 0) i0 += n;
    const i1 = i0 + 1 === n ? 0 : i0 + 1;
    let j0 = y0 % n; if (j0 < 0) j0 += n;
    const j1 = j0 + 1 === n ? 0 : j0 + 1;
    const r0 = j0 * n, r1 = j1 * n;
    const a = g[r0 + i0], b = g[r0 + i1], c = g[r1 + i0], d = g[r1 + i1];
    const ab = a + (b - a) * sx;
    return ab + (c + (d - c) * sx - ab) * sy;
  };
}
/** 가로·세로 격자 수가 다른 주기 잡음 — 늘인 무늬(권운)를 주기 경계를 지키며 만들려고 축에 맞춰 늘입니다. */
function periodicNoise2(nx: number, ny: number, seed: number): F2 {
  const r = rng(seed), g = new Float32Array(nx * ny);
  for (let i = 0; i < g.length; i++) g[i] = r();
  return (u, v) => {
    const x = u * nx, y = v * ny, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    let i0 = x0 % nx; if (i0 < 0) i0 += nx;
    const i1 = i0 + 1 === nx ? 0 : i0 + 1;
    let j0 = y0 % ny; if (j0 < 0) j0 += ny;
    const j1 = j0 + 1 === ny ? 0 : j0 + 1;
    const r0 = j0 * nx, r1 = j1 * nx;
    const a = g[r0 + i0], b = g[r0 + i1], c = g[r1 + i0], d = g[r1 + i1];
    const ab = a + (b - a) * sx;
    return ab + (c + (d - c) * sx - ab) * sy;
  };
}
interface Fbm2Data {
  n: number;
  nx: Int32Array;
  ny: Int32Array;
  amp: Float64Array;
  grids: Float32Array[];
}

export function makeFbm2Data(nx0: number, ny0: number, oct: number, seed: number, seedStep: number): Fbm2Data {
  const nx = new Int32Array(oct), ny = new Int32Array(oct), amp = new Float64Array(oct);
  const grids: Float32Array[] = new Array(oct);
  let w = 0, a0 = 0.5;
  for (let k = 0; k < oct; k++) { w += a0; a0 *= 0.5; }
  const invW = 1 / w;
  a0 = 0.5;
  for (let k = 0; k < oct; k++) {
    const gx = nx0 << k, gy = ny0 << k;
    nx[k] = gx; ny[k] = gy;
    amp[k] = a0 * invW;
    a0 *= 0.5;
    const r = rng(seed + k * seedStep), g = new Float32Array(gx * gy);
    for (let i = 0; i < g.length; i++) g[i] = r();
    grids[k] = g;
  }
  return { n: oct, nx, ny, amp, grids };
}

export function evalFbm2(d: Fbm2Data, u: number, v: number): number {
  u -= Math.floor(u); if (u >= 1) u = 0;
  v -= Math.floor(v); if (v >= 1) v = 0;
  let s = 0;
  for (let k = 0; k < d.n; k++) {
    const nx = d.nx[k], ny = d.ny[k], g = d.grids[k];
    const x = u * nx, y = v * ny, i0 = x | 0, j0 = y | 0, fx = x - i0, fy = y - j0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const i1 = i0 + 1 === nx ? 0 : i0 + 1;
    const j1 = j0 + 1 === ny ? 0 : j0 + 1;
    const r0 = j0 * nx, r1 = j1 * nx;
    const a = g[r0 + i0], ab = a + (g[r0 + i1] - a) * sx;
    const c = g[r1 + i0], cd = c + (g[r1 + i1] - c) * sx;
    s += d.amp[k] * (ab + (cd - ab) * sy);
  }
  return s;
}

export function bilinearPow2(grid: Float32Array, size: number, mask: number, u: number, v: number): number {
  const x = u * size, y = v * size, x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const i0 = x0 & mask, i1 = (i0 + 1) & mask;
  const j0 = y0 & mask, j1 = (j0 + 1) & mask;
  const r0 = j0 * size, r1 = j1 * size;
  const a = grid[r0 + i0], ab = a + (grid[r0 + i1] - a) * fx;
  const c = grid[r1 + i0], cd = c + (grid[r1 + i1] - c) * fx;
  return ab + (cd - ab) * fy;
}

export function fbm2(nx: number, ny: number, oct: number, seed: number): F2 {
  const d = makeFbm2Data(nx, ny, oct, seed, 131);
  return (u, v) => evalFbm2(d, u, v);
}
export function fbm(n0: number, oct: number, seed: number): F2 {
  const d = makeFbm2Data(n0, n0, oct, seed, 101);
  return (u, v) => evalFbm2(d, u, v);
}
interface Pt { x: number; y: number; s: number; t: number }
export function cells(n: number, seed: number, jitter = 0.9) {
  const r = rng(seed), pts: Pt[] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    pts.push({ x: (i + 0.5 + (r() - 0.5) * jitter) / n, y: (j + 0.5 + (r() - 0.5) * jitter) / n, s: r(), t: r() });
  }
  return { at: (i: number, j: number) => pts[(((j % n) + n) % n) * n + (((i % n) + n) % n)] };
}
export const wrapD = (a: number, b: number) => { let d = a - b; d -= Math.round(d); return d; };
export function quantile(arr: Float32Array, q: number): number {
  const s = Float32Array.from(arr).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))];
}

// ───── 종류별 수평 무늬(원시 장 f: 클수록 기둥이 높음) ─────
/** 화소 함수 — 준비(세포·잡음)를 한 번 하고 (x, y) → 장 값. 날씨를 잘라 만들 수 있게(§127, 폰에서 JS 를 오래 막지 않게) 화소 단위로 둡니다. */
export type FieldPx = (x: number, y: number) => number;
export type Field = (S: number, tileKm: number, seed: number, L: GenusLayer) => FieldPx;
