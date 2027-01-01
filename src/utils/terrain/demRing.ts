/**
 * demRing.ts — 가까운 땅 둘레에 한 단계 성긴 고리를 붙입니다(시험, 기본 끔).
 *
 * 왜: 가까운 땅은 줌 13(약 16 m) 3×3 장이고 그 너머는 바로 줌 9(약 250 m)라, 1~4 km 의 언덕과 물가가 뭉개졌습니다.
 * 줌 12(약 31 m) 3×3 장을 더 받아 줌 13 칸 5×5 장짜리 한 묶음으로 합칩니다 → 약 7.7 km 까지.
 * 셰이더 · 고르기 · 땅 다듬기는 묶음 크기(`blockTiles`)를 따르므로 고칠 것이 없고, 텍스처도 늘지 않습니다.
 *
 * 웹 주소 `?demring=1`/`?demring=0`, 앱 시험판 빌드 `EXPO_PUBLIC_DEM_RING=1`.
 */
import { lonLatToTileFloat } from './demGeometry';

const PX = 256;
export const DEM_RING_BLOCK = 5;
const INNER = 3;
/** 안쪽 가장자리에서 이만큼(칸)에 걸쳐 섞어 이음매를 지움 */
const FADE_PX = 16;

const readSwitch = (): boolean => {
  const q = typeof window !== 'undefined' ? window.location?.search ?? '' : '';
  const m = /[?&]demring=([01])/.exec(q);
  if (m) return m[1] === '1';
  return typeof process !== 'undefined' && process.env.EXPO_PUBLIC_DEM_RING === '1';
};
const on = readSwitch();
export const demRingOn = (): boolean => on;

export interface StitchedDem { rgba: Uint8Array; got: number }
export type DemStitcher = (zoom: number, originX: number, originY: number, block: number) => Promise<StitchedDem | null>;

const heightAt = (a: Uint8Array, o: number): number => a[o] * 65536 + a[o + 1] * 256 + a[o + 2];

/**
 * 안쪽(줌 z, 3×3)과 바깥쪽(줌 z−1, 3×3)을 줌 z 의 5×5 로 합칩니다. (ox, oy) 는 5×5 의 왼쪽 위 타일, (cx, cy) 는 바깥쪽 묶음의 왼쪽 위 타일.
 * 높이는 푼 값(1/256 m 정수)에서 섞습니다 — RGB 를 그대로 섞으면 자리올림에서 255 m 씩 튑니다.
 */
export function composeDemRing(inner: Uint8Array, outer: Uint8Array, ox: number, oy: number, cx: number, cy: number): Uint8Array {
  const n = DEM_RING_BLOCK * PX, m = INNER * PX, out = new Uint8Array(n * n * 4);
  const shiftX = (ox - 2 * cx) * PX, shiftY = (oy - 2 * cy) * PX;
  const fine = (k: number) => k - PX;   // 안쪽 묶음은 한 장 안에서 시작
  for (let j = 0; j < n; j++) {
    const fy = fine(j), v = (shiftY + j + 0.5) / 2 - 0.5;
    const y0 = Math.max(0, Math.min(m - 1, Math.floor(v))), y1 = Math.min(m - 1, y0 + 1), ty = Math.max(0, Math.min(1, v - y0));
    for (let i = 0; i < n; i++) {
      const o = (j * n + i) * 4, fx = fine(i);
      const edge = Math.min(fx, fy, m - 1 - fx, m - 1 - fy);   // 음수 = 고리
      const k = edge >= 0 ? (fy * m + fx) * 4 : -1;
      const has = k >= 0 && inner[k + 3] > 0;
      if (has && edge >= FADE_PX) {
        out[o] = inner[k]; out[o + 1] = inner[k + 1]; out[o + 2] = inner[k + 2]; out[o + 3] = inner[k + 3];
        continue;
      }
      const u = (shiftX + i + 0.5) / 2 - 0.5;
      const x0 = Math.max(0, Math.min(m - 1, Math.floor(u))), x1 = Math.min(m - 1, x0 + 1), tx = Math.max(0, Math.min(1, u - x0));
      let sum = 0, w = 0;
      for (let q = 0; q < 4; q++) {
        const s = ((q < 2 ? y0 : y1) * m + (q & 1 ? x1 : x0)) * 4;
        if (!outer[s + 3]) continue;
        const ww = (q < 2 ? 1 - ty : ty) * (q & 1 ? tx : 1 - tx);
        sum += ww * heightAt(outer, s); w += ww;
      }
      let h: number;
      if (w > 1e-6) {
        h = sum / w;
        if (has) { const t = (edge + 0.5) / FADE_PX; h += (heightAt(inner, k) - h) * t; }
      } else if (has) h = heightAt(inner, k);
      else continue;                       // 둘 다 없는 자리는 빈 칸(알파 0)
      const e = Math.max(0, Math.min(0xffffff, Math.round(h)));
      out[o] = e >> 16; out[o + 1] = (e >> 8) & 255; out[o + 2] = e & 255; out[o + 3] = 255;
    }
  }
  return out;
}

/** 5×5 묶음을 받습니다. 안쪽이 없으면 null(부른 쪽이 예전 3×3 으로). `got` 은 25장 몫으로 셈. */
export async function loadDemRing(lat: number, lon: number, zoom: number, stitch: DemStitcher): Promise<(StitchedDem & { originX: number; originY: number; block: number }) | null> {
  const t = lonLatToTileFloat(lon, lat, zoom), ix = Math.floor(t.x), iy = Math.floor(t.y);
  const cx = Math.floor(ix / 2) - 1, cy = Math.floor(iy / 2) - 1;
  const [inner, outer] = await Promise.all([stitch(zoom, ix - 1, iy - 1, INNER), stitch(zoom - 1, cx, cy, INNER)]);
  if (!inner || inner.got < INNER * INNER || !outer || outer.got < INNER * INNER) return null;
  const originX = ix - 2, originY = iy - 2;
  return { rgba: composeDemRing(inner.rgba, outer.rgba, originX, originY, cx, cy), got: DEM_RING_BLOCK * DEM_RING_BLOCK, originX, originY, block: DEM_RING_BLOCK };
}
