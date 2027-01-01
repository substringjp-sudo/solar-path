/**
 * cityStructure.ts — 위성 밤 불빛(약 500 m 칸)을 **실제 도로 · 상업지 배치로 나눈** 150 m 칸의 도시 구조.
 *
 * 위성 값은 큰 도시 시가지 전체에서 측정 상한에 붙어, 그 안의 도심과 주택가가 갈리지 않습니다. 둘레 평균에 견줘
 * 간선도로가 모이고 상업지가 있는 곳에 더, 나머지(주택가)에 덜 나눕니다(봉우리는 SHARE_MAX 에서 잘려 총량은 조금 줆).
 *  - share: 둘레 평균에 견준 몫(1 = 평균). 위성이 상한에 붙은 곳은 넓은 둘레(4.5 km), 아닌 곳은 위성 칸 크기 안에서만 나눔.
 *  - road: 간선도로의 빛줄기(0~1).
 * 자료: 건물 · 도로와 같은 벡터 지도의 줌 10 타일(±34 km, 보통 4~9장). 그 밖은 share 1, road 0.
 */
import { decodeMvtTile, extractOuterRings, fetchMvtTileRaw, tileListForRadius, tilePointToLonLat, type MvtLayer, type TileCoord } from './mvtTiles';

export interface CityDetail {
  n: number;
  halfKm: number;
  /** 둘레 평균에 견준 몫 × 255 / SHARE_MAX */
  share: Uint8Array;
  /** 간선도로 빛줄기 0~255 */
  road: Uint8Array;
}
export const SHARE_MAX = 3;
export const SHARE_ONE = Math.round(255 / SHARE_MAX);
const N = 800;
const ZOOM = 10;
const SUPPORT_M = 34000;
const LAYERS = new Set(['transportation', 'landuse']);
/** [활동량, 빛줄기 밝기]. 등급이 높을수록 가로등이 촘촘 · 넓음. 고속도로는 둘레가 상업지가 아니라 활동량은 낮춤. */
const ROAD: Record<string, readonly [number, number]> = {
  motorway: [0.5, 1], trunk: [1, 0.9], primary: [1, 0.75], secondary: [0.8, 0.5], rail: [0.6, 0],
};
const LANDUSE: Record<string, number> = { commercial: 1.6, retail: 1.6, stadium: 1.2, theme_park: 1.2, industrial: 0.7, railway: 0.6, university: 0.5, hospital: 0.6 };
/** 도로도 상업지도 없는 시가지(주택가)가 받는 바닥 몫 */
const FLOOR = 0.35;

interface Raster { act: Float32Array; road: Float32Array }

/** 타일 한 장을 격자에 얹습니다. 타일 둘레의 겹침(buffer)은 빼서 두 번 세지 않음. */
export function rasterTile(tc: TileCoord, layers: Record<string, MvtLayer>, lat0: number, lon0: number, halfM: number, out: Raster, n = N): void {
  const mLat = 111320, mLon = 111320 * Math.max(0.05, Math.cos((lat0 * Math.PI) / 180)), cell = (2 * halfM) / n;
  const nw = tilePointToLonLat(tc.x, tc.y, tc.z, 0, 0, 1), se = tilePointToLonLat(tc.x, tc.y, tc.z, 1, 1, 1);
  const gx0 = ((nw.lon - lon0) * mLon + halfM) / cell, gx1 = ((se.lon - lon0) * mLon + halfM) / cell;
  const gy0 = ((nw.lat - lat0) * mLat + halfM) / cell, gy1 = ((se.lat - lat0) * mLat + halfM) / cell;   // 행 0 = 남쪽
  const tr = layers.transportation;
  if (tr) {
    const ext = tr.extent || 4096, sx = (gx1 - gx0) / ext, sy = (gy1 - gy0) / ext;
    for (const f of tr.features) {
      const w = f.type === 2 ? ROAD[String(f.props.class ?? '')] : undefined;
      if (!w || String(f.props.brunnel ?? '') === 'tunnel') continue;
      for (const line of f.rings) for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i], len = Math.hypot((b.x - a.x) * sx, (b.y - a.y) * sy);
        const steps = Math.max(1, Math.ceil(len * 2)), part = len / steps;
        for (let k = 0; k < steps; k++) {
          const t = (k + 0.5) / steps, u = a.x + (b.x - a.x) * t, v = a.y + (b.y - a.y) * t;
          if (u < 0 || v < 0 || u >= ext || v >= ext) continue;
          const px = gx0 + u * sx - 0.5, py = gy0 + v * sy - 0.5, ix = Math.floor(px), iy = Math.floor(py);
          if (ix < 0 || iy < 0 || ix >= n - 1 || iy >= n - 1) continue;
          const fx = px - ix, fy = py - iy, c = iy * n + ix;
          const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
          const s = w[0] * part, l = w[1] * part;
          out.act[c] += s * w00; out.act[c + 1] += s * w10; out.act[c + n] += s * w01; out.act[c + n + 1] += s * w11;
          out.road[c] += l * w00; out.road[c + 1] += l * w10; out.road[c + n] += l * w01; out.road[c + n + 1] += l * w11;
        }
      }
    }
  }
  const lu = layers.landuse;
  if (!lu) return;
  const ext = lu.extent || 4096, sx = (gx1 - gx0) / ext, sy = (gy1 - gy0) / ext;
  const tx0 = Math.max(0, Math.ceil(gx0 - 0.5)), tx1 = Math.min(n - 1, Math.ceil(gx1 - 0.5) - 1);
  const ty0 = Math.max(0, Math.ceil(gy1 - 0.5)), ty1 = Math.min(n - 1, Math.ceil(gy0 - 0.5) - 1);
  for (const f of lu.features) {
    const w = f.type === 3 ? LANDUSE[String(f.props.class ?? '')] : undefined;
    if (!w) continue;
    for (const ring of extractOuterRings(f.rings)) {
      let lo = Infinity, hi = -Infinity;
      const pts = ring.map(p => { const y = gy0 + p.y * sy - 0.5; lo = Math.min(lo, y); hi = Math.max(hi, y); return [gx0 + p.x * sx - 0.5, y]; });
      for (let y = Math.max(ty0, Math.ceil(lo)); y <= Math.min(ty1, Math.floor(hi)); y++) {
        const xs: number[] = [];
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i], b = pts[(i + 1) % pts.length];
          if (a[1] <= y !== b[1] <= y) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
        }
        xs.sort((p, q) => p - q);
        for (let i = 0; i + 1 < xs.length; i += 2) for (let x = Math.max(tx0, Math.ceil(xs[i])); x <= Math.min(tx1, Math.floor(xs[i + 1])); x++) out.act[y * n + x] += w;
      }
    }
  }
}

/** 상자 평균(반지름 r 칸), 가로 → 세로. 두 번 돌리면 거의 가우시안. */
function boxBlur(src: Float32Array, n: number, r: number): Float32Array {
  const tmp = new Float32Array(n * n), out = new Float32Array(n * n), k = 1 / (2 * r + 1);
  for (const [s, d, stride, line] of [[src, tmp, 1, n], [tmp, out, n, 1]] as const) {
    for (let j = 0; j < n; j++) {
      const o = j * line;
      let sum = 0;
      for (let i = 0; i <= r && i < n; i++) sum += s[o + i * stride];
      for (let i = 0; i < n; i++) {
        d[o + i * stride] = sum * k;
        if (i + r + 1 < n) sum += s[o + (i + r + 1) * stride];
        if (i - r >= 0) sum -= s[o + (i - r) * stride];
      }
    }
  }
  return out;
}

const yieldNow = () => new Promise<void>(r => setTimeout(r, 0));

/** 활동량 → 몫. `sat(i, j)` 는 위성 값이 상한에 붙은 정도(0~1). */
export async function shareOf(act: Float32Array, n: number, halfM: number, sat: (i: number, j: number) => number): Promise<Uint8Array> {
  const cell = (2 * halfM) / n, r = (m: number) => Math.max(1, Math.round(m / cell));
  const a = boxBlur(boxBlur(act, n, r(200)), n, r(200));
  await yieldNow();
  const near = boxBlur(boxBlur(a, n, r(500)), n, r(500));
  await yieldNow();
  const wide = boxBlur(boxBlur(a, n, r(3000)), n, r(3000));
  await yieldNow();
  const out = new Uint8Array(n * n).fill(SHARE_ONE);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const d = Math.hypot(i + 0.5 - n / 2, j + 0.5 - n / 2) * cell;
    if (d > SUPPORT_M) continue;
    const c = j * n + i, s = sat(i, j), m = near[c] * (1 - s) + wide[c] * s;
    if (m < 1e-4) continue;
    const v = (a[c] + FLOOR * m) / ((1 + FLOOR) * m), edge = Math.min(1, (SUPPORT_M - d) / 4000);
    out[c] = Math.round((Math.min(SHARE_MAX, 1 + (v - 1) * edge) / SHARE_MAX) * 255);
  }
  return out;
}

/** 줌 10 타일을 받아 도시 구조를 만듭니다. 하나라도 못 받으면 null. */
export async function loadCityDetail(lat: number, lon: number, halfKm: number, sat: (u: number, v: number) => number): Promise<CityDetail | null> {
  const halfM = halfKm * 1000, raster: Raster = { act: new Float32Array(N * N), road: new Float32Array(N * N) };
  const tiles = tileListForRadius(lat, lon, SUPPORT_M, ZOOM);
  const raws = await Promise.all(tiles.map(t => fetchMvtTileRaw(t, { lite: true }).catch(() => null)));
  for (let i = 0; i < tiles.length; i++) {
    const raw = raws[i];
    if (!raw) return null;
    rasterTile(tiles[i], decodeMvtTile(raw, LAYERS), lat, lon, halfM, raster);
    await yieldNow();
  }
  const share = await shareOf(raster.act, N, halfM, (i, j) => sat((i + 0.5) / N, (j + 0.5) / N));
  const road = new Uint8Array(N * N);
  for (let i = 0; i < road.length; i++) road[i] = Math.round(Math.min(1, raster.road[i]) * 255);
  return { n: N, halfKm, share, road };
}

/** 관측점 기준 (동, 남) m 의 몫. */
export function shareAt(d: CityDetail | null | undefined, eastM: number, southM: number): number {
  if (!d) return 1;
  const i = Math.floor((eastM / (2000 * d.halfKm) + 0.5) * d.n), j = Math.floor((-southM / (2000 * d.halfKm) + 0.5) * d.n);
  return i < 0 || j < 0 || i >= d.n || j >= d.n ? 1 : (d.share[j * d.n + i] / 255) * SHARE_MAX;
}

/** 땅 셰이더의 도시 텍스처: R = 위성 불빛 / 1.25, G = 몫 / SHARE_MAX, B = 간선도로 빛줄기. 구조가 없으면 몫 1 · 도로 0. */
export function packCityPatch(patch: Float32Array, n: number, detail?: CityDetail | null): { rgba: Uint8Array; n: number } {
  const m = detail?.n ?? n, rgba = new Uint8Array(m * m * 4), k = n / m;
  for (let j = 0; j < m; j++) {
    const fy = Math.max(0, Math.min(n - 1, (j + 0.5) * k - 0.5)), y0 = Math.floor(fy), y1 = Math.min(n - 1, y0 + 1), v = fy - y0;
    for (let i = 0; i < m; i++) {
      const fx = Math.max(0, Math.min(n - 1, (i + 0.5) * k - 0.5)), x0 = Math.floor(fx), x1 = Math.min(n - 1, x0 + 1), u = fx - x0;
      const l = (patch[y0 * n + x0] * (1 - u) + patch[y0 * n + x1] * u) * (1 - v) + (patch[y1 * n + x0] * (1 - u) + patch[y1 * n + x1] * u) * v;
      const c = j * m + i;
      rgba[c * 4] = Math.round(Math.max(0, Math.min(1, l / 1.25)) * 255);
      rgba[c * 4 + 1] = detail ? detail.share[c] : SHARE_ONE;
      rgba[c * 4 + 2] = detail ? detail.road[c] : 0;
      rgba[c * 4 + 3] = 255;
    }
  }
  return { rgba, n: m };
}
