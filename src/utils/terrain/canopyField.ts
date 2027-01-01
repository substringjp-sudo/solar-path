/**
 * canopyField.ts — 숲 덮개(`terrainCanopyShellGlsl.ts` · `canopyShell.wgsl.ts`)가 읽는 두 장. 두 엔진이 같은 바이트를 씁니다.
 *
 * 1) 나무갓 타일(`crownTile`): 256 m 를 되풀이하는 나무갓 높이. 흩뿌린 점마다 둥근 갓을 찍어 부풀린 것(가까운 점이 이기는 보로노이와 같은 모양).
 * 2) 숲 덮개 지도(`buildCanopyCover`): 땅 종류 지도의 숲에서 도로 · 물 · 건물 둘레를 뺀 값. ±1.6 km 와 ±3.2 km 두 겹을 위아래로 붙임.
 */
export const CROWN_TILE_SIZE = 512;
export const CROWN_TILE_M = 256;
/** 나무 사이 간격(m). 우리나라 큰키나무 숲의 갓 지름 6 ~ 11 m. */
const CROWN_SPACING_M = 7.6;

/** 폰(JIT 없는 Hermes)에서 화면이 멈추지 않게 줄 단위로 나눠 돌림. 한 번에 최대 SLICE_MS. */
const SLICE_MS = 6;
async function sliced(rows: number, row: (j: number) => void): Promise<void> {
  let t = Date.now();
  for (let j = 0; j < rows; j++) {
    row(j);
    if (Date.now() - t >= SLICE_MS) { await new Promise<void>((r) => setTimeout(r, 0)); t = Date.now(); }
  }
}

const hash = (x: number, y: number, k: number): number => {
  let h = (x * 374761393 + y * 668265263 + k * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** 침엽수로 그리는 나무(forestPaletteGlsl.ts 의 kind 와 같은 식). */
const isConiferTag = (t: number): boolean => (t * 7.31 + 0.13) % 1 > 0.64;

let crown: Promise<Uint8Array> | null = null;
/** RGBA: R 갓 높이(0..1) · G 나무마다 다른 값 · B 잎 뭉치 결 · A 겨울 가지 골격 밀도(침엽 255, 활엽 줄기·주가지). 가장자리가 이어짐. */
export function crownTile(): Promise<Uint8Array> {
  return (crown ??= bakeCrown());
}
async function bakeCrown(): Promise<Uint8Array> {
  const N = CROWN_TILE_SIZE, px = N / CROWN_TILE_M;
  const n = Math.round(CROWN_TILE_M / CROWN_SPACING_M);
  const h = new Float32Array(N * N), id = new Uint8Array(N * N), br = new Float32Array(N * N);
  // 둥근 갓 하나: 꼭대기 top, 반지름 r(칸). 옆면은 타원이라 가장자리에서 가파르게 떨어짐.
  const dome = (cx: number, cy: number, r: number, top: number, drop: number, tag: number, core = false): void => {
    for (let y = Math.ceil(cy - r); y <= cy + r; y++) {
      const row = (((y % N) + N) % N) * N;
      for (let x = Math.ceil(cx - r); x <= cx + r; x++) {
        const q = ((x - cx) * (x - cx) + (y - cy) * (y - cy)) / (r * r);
        if (q >= 1) continue;
        const v = top - drop * (1 - Math.sqrt(1 - q)), o = row + (((x % N) + N) % N);
        if (v > h[o]) {
          h[o] = v;
          id[o] = tag;
          // 활엽수 중심 줄기 기둥은 굵게, 외곽 잎 자리는 듬성한 잔가지 배경만 남김
          br[o] = core ? Math.max(0.14, 1.0 - Math.sqrt(q) * 2.1) : 0.16;
        }
      }
    }
  };
  // 활엽수 주가지 선분: (x0,y0)→(x1,y1)을 따라 굵기가 가늘어지는 가지 골격을 A 채널에 기록
  const limb = (x0: number, y0: number, x1: number, y1: number, w0: number, w1: number): void => {
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
    const steps = Math.max(2, Math.ceil(len * 1.4));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps, sx = x0 + dx * t, sy = y0 + dy * t;
      const w = w0 + (w1 - w0) * t, str = 0.88 - 0.36 * t;
      const r = Math.ceil(w + 0.5);
      for (let oy = -r; oy <= r; oy++) {
        const row = ((((Math.round(sy) + oy) % N) + N) % N) * N;
        for (let ox = -r; ox <= r; ox++) {
          const d = Math.hypot(ox, oy);
          if (d > w + 0.5) continue;
          const v = str * (1 - d / (w + 0.8));
          const o = row + ((((Math.round(sx) + ox) % N) + N) % N);
          if (v > br[o]) br[o] = v;
        }
      }
    }
  };
  const cone = (cx: number, cy: number, r: number, top: number, drop: number, tag: number): void => {
    for (let y = Math.ceil(cy - r); y <= cy + r; y++) {
      const row = (((y % N) + N) % N) * N;
      for (let x = Math.ceil(cx - r); x <= cx + r; x++) {
        const q = Math.hypot(x - cx, y - cy) / r;
        if (q >= 1) continue;
        const v = top - drop * Math.pow(q, 1.25), o = row + (((x % N) + N) % N);
        if (v > h[o]) { h[o] = v; id[o] = tag; br[o] = 1.0; }
      }
    }
  };
  // 아래층 어린나무 → 위층 큰나무 차례. 위층 일곱에 하나쯤은 비어 숲에 틈이 남.
  for (const [n1, layer] of [[Math.round(n * 1.45), 0], [n, 1]] as const) {
    const cell = N / n1, s = layer * 100;
    await sliced(n1, (j) => { for (let i = 0; i < n1; i++) {
      if (layer === 1 && hash(i, j, 9) < 0.13) continue;
      const cx = (i + 0.08 + 0.84 * hash(i, j, s + 1)) * cell, cy = (j + 0.08 + 0.84 * hash(i, j, s + 2)) * cell;
      const size = hash(i, j, s + 3), tag = Math.floor(hash(i, j, s + 4) * 255);
      const top = layer ? 0.60 + 0.38 * size : 0.34 + 0.26 * size;
      const r = (layer ? 3.2 + 3.0 * size : 2.4 + 1.4 * size) * px;
      if (isConiferTag(tag / 255)) { cone(cx, cy, r * 0.8, Math.min(1, top + 0.05), top * 0.75, tag); continue; }
      dome(cx, cy, r * 0.86, top, top * 0.62, tag, true);
      // 큰 가지 뭉치로 갓을 울퉁불퉁하게 + 같은 방향으로 겨울 주가지 골격 기록
      for (let k = 0; k < 7; k++) {
        const a = (k + hash(i, j, s + 10 + k)) * 0.8976, q = r * (0.45 + 0.35 * hash(i, j, s + 20 + k));
        const bx = cx + Math.cos(a) * q, by = cy + Math.sin(a) * q;
        dome(bx, by, r * (0.30 + 0.18 * hash(i, j, s + 30 + k)), top - 0.03 - 0.22 * hash(i, j, s + 40 + k), 0.24, tag, false);
        limb(cx, cy, cx + Math.cos(a) * (q * 1.15), cy + Math.sin(a) * (q * 1.15), Math.max(1.0, r * 0.14), 0.55);
      }
    } });
  }
  // 잎 뭉치 결(2 m · 1 m)
  const leaf = (x: number, y: number, m: number, k: number): number => {
    const u = x / (m * px), v = y / (m * px), c = CROWN_TILE_M / m, i = Math.floor(u), j = Math.floor(v), fx = u - i, fy = v - j;
    const p = (a: number, b: number) => hash(a % c, b % c, k), sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return (p(i, j) * (1 - sx) + p(i + 1, j) * sx) * (1 - sy) + (p(i, j + 1) * (1 - sx) + p(i + 1, j + 1) * sx) * sy;
  };
  const out = new Uint8Array(N * N * 4);
  await sliced(N, (y) => { for (let x = 0; x < N; x++) {
    const o = y * N + x, l = 0.6 * leaf(x, y, 2, 5) + 0.4 * leaf(x, y, 1, 6);
    out[o * 4] = Math.max(0, Math.min(255, Math.round((h[o] + (h[o] > 0.1 ? (l - 0.5) * 0.13 : 0)) * 255)));
    out[o * 4 + 1] = id[o];
    out[o * 4 + 2] = Math.round(l * 255);
    out[o * 4 + 3] = Math.max(0, Math.min(255, Math.round(br[o] * 255)));
  } });
  return out;
}

export const COVER_SIZE = 512;
export const COVER_HALF_NEAR_M = 1600;
export const COVER_HALF_FAR_M = 3200;
/** 차도 가장자리에서 이만큼 떨어진 곳부터 나무, 이만큼이면 온전한 숲(m) */
const ROAD_CLEAR_M = 1, ROAD_FULL_M = 6;

interface Grid { size: number; halfM: number; data: Uint8Array }
interface CoverSource {
  size: number; halfM: number; landcover?: Uint8Array; nature?: Uint8Array; water?: Uint8Array;
  bld?: Grid; waterHi?: Grid; roadMask?: Grid; roadWide?: Grid;
}

/** 칸 하나의 값(범위 밖 0). stride · off 로 여러 채널 자료도 읽음. */
const at = (d: Uint8Array, size: number, halfM: number, x: number, z: number, stride = 1, off = 0): number => {
  const i = Math.floor((x + halfM) / (2 * halfM) * size), j = Math.floor((z + halfM) / (2 * halfM) * size);
  return i < 0 || j < 0 || i >= size || j >= size ? 0 : d[(j * size + i) * stride + off];
};
const linear = (d: Uint8Array, size: number, halfM: number, x: number, z: number, stride: number): number => {
  const u = (x + halfM) / (2 * halfM) * size - 0.5, v = (z + halfM) / (2 * halfM) * size - 0.5;
  const i = Math.max(0, Math.min(size - 2, Math.floor(u))), j = Math.max(0, Math.min(size - 2, Math.floor(v)));
  const fx = Math.max(0, Math.min(1, u - i)), fy = Math.max(0, Math.min(1, v - j)), o = (j * size + i) * stride, s = size * stride;
  return (d[o] * (1 - fx) + d[o + stride] * fx) * (1 - fy) + (d[o + s] * (1 - fx) + d[o + s + stride] * fx) * fy;
};

/**
 * 숲 덮개 지도(1바이트, 512 × 1024: 위 ±1.6 km · 아래 ±3.2 km). 자료가 없으면 null — 짐작으로 나무를 세우지 않습니다.
 * @param natureSize 위성 땅 종류 한 겹의 칸 수(첫 겹 = ±3.2 km, R = 숲)
 */
export async function buildCanopyCover(m: CoverSource | null, natureSize: number, sdfHalfPx: number): Promise<Uint8Array | null> {
  if (!m || (!m.nature && !m.landcover)) return null;
  const N = COVER_SIZE, out = new Uint8Array(N * N * 2);
  let any = false;
  for (let level = 0; level < 2; level++) {
    const half = level === 0 ? COVER_HALF_NEAR_M : COVER_HALF_FAR_M;
    const road = level === 0 && m.roadMask ? m.roadMask : m.roadWide;
    const span = road ? (4 * (road === m.roadMask ? sdfHalfPx : 1) * road.halfM) / road.size : 0;
    await sliced(N, (j) => {
      const z = ((j + 0.5) / N * 2 - 1) * half;
      for (let i = 0; i < N; i++) {
        const x = ((i + 0.5) / N * 2 - 1) * half;
        let v = m.nature ? linear(m.nature, natureSize, COVER_HALF_FAR_M, x, z, 4) : linear(m.landcover!, m.size, m.halfM, x, z, 4);
        if (v < 24) continue;
        if (m.bld && at(m.bld.data, m.bld.size, m.bld.halfM, x, z) > 200) continue;   // 낮은 값은 도로 둘레의 도시 땅 띠라 나무가 설 수 있음
        if (m.waterHi && at(m.waterHi.data, m.waterHi.size, m.waterHi.halfM, x, z) > 96) continue;
        if (!m.waterHi && m.water && at(m.water, m.size, m.halfM, x, z) > 128) continue;
        if (road) {
          const out2 = (0.5 - at(road.data, road.size, road.halfM, x, z) / 255) * span;   // 차도 가장자리 밖으로 몇 m
          if (out2 < span / 2 - 0.01) v *= Math.max(0, Math.min(1, (out2 - ROAD_CLEAR_M) / (Math.min(ROAD_FULL_M, span / 2) - ROAD_CLEAR_M)));
        }
        out[(level * N + j) * N + i] = v;
        any = any || v > 60;
      }
    });
  }
  return any ? out : null;
}
