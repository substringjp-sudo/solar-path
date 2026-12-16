/**
 * demWaterLevel.ts — 닫힌 호수·저수지 연결 성분 단일 수위 고정 및 적응형 제방 경사(Bank Bevel).
 * C++ hydrology_bake.h 와 동일한 판정식·제방 규칙을 공유합니다.
 */
import { smoothstep } from '../math';

export interface WaterGridBounds {
  n: number;
  texelM: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export function levelClosedLakes(
  wm: Float32Array,
  mn: Float32Array,
  level: Float32Array,
  bounds: WaterGridBounds,
  quickSelect: (arr: number[], len: number, k: number) => number,
): void {
  const { n, texelM, x0, x1, y0, y1 } = bounds;
  const vis = new Uint8Array(n * n);
  const q = new Int32Array(n * n);
  const vals: number[] = [];
  for (let j = y0; j <= y1; j++) {
    for (let i = x0; i <= x1; i++) {
      const s = j * n + i;
      if (!wm[s] || vis[s]) continue;
      let hd = 0, tl = 0, bx0 = i, bx1 = i, by0 = j, by1 = j, border = false;
      q[tl++] = s;
      vis[s] = 1;
      while (hd < tl) {
        const c = q[hd++], cx = c % n, cy = (c / n) | 0;
        if (cx === 0 || cx === n - 1 || cy === 0 || cy === n - 1) border = true;
        if (cx < bx0) bx0 = cx; if (cx > bx1) bx1 = cx;
        if (cy < by0) by0 = cy; if (cy > by1) by1 = cy;
        if (cx > 0 && wm[c - 1] && !vis[c - 1]) { vis[c - 1] = 1; q[tl++] = c - 1; }
        if (cx + 1 < n && wm[c + 1] && !vis[c + 1]) { vis[c + 1] = 1; q[tl++] = c + 1; }
        if (cy > 0 && wm[c - n] && !vis[c - n]) { vis[c - n] = 1; q[tl++] = c - n; }
        if (cy + 1 < n && wm[c + n] && !vis[c + n]) { vis[c + n] = 1; q[tl++] = c + n; }
      }
      const bw = (bx1 - bx0 + 1) * texelM, bh = (by1 - by0 + 1) * texelM;
      const longM = Math.max(bw, bh), shortM = Math.min(bw, bh);
      const fill = (tl * texelM * texelM) / Math.max(1, bw * bh);
      if (!border && longM <= 2500 && (longM / Math.max(texelM, shortM) <= 3.5 || fill >= 0.35)) {
        vals.length = 0;
        for (let t = 0; t < tl; t++) vals.push(mn[q[t]]);
        const flatH = quickSelect(vals, vals.length, Math.min(vals.length - 1, Math.floor(vals.length * 0.2)));
        for (let t = 0; t < tl; t++) level[q[t]] = flatH;
      }
    }
  }
}

/**
 * 호수·강 외곽 1~2 텍셀 적응형 제방 경사(Bank Bevel) — C++ hydrology_bake.h 와 동일 수식.
 * - 완만 호안(dh <= 4 m): 부드럽게 베벨
 * - 일반 제방(4 < dh <= 18 m): 최대 제방 경사로 완화해 수면 테두리 올라탐 방지
 * - 절벽(dh > 18 m): 손대지 않아 직각 낙하 보존
 */
export function applyAdaptiveBankBevel(
  out: Float32Array,
  wm: Float32Array,
  level: Float32Array,
  bounds: WaterGridBounds,
  onDelta?: (dropM: number) => void,
): void {
  const { n, texelM, x0, x1, y0, y1 } = bounds;
  const by0 = Math.max(0, y0 - 2), by1 = Math.min(n - 1, y1 + 2);
  const bx0 = Math.max(0, x0 - 2), bx1 = Math.min(n - 1, x1 + 2);
  const ring1Target = new Float32Array(n * n).fill(NaN);
  const ring1Mask = new Uint8Array(n * n);
  const maxBankRise1 = Math.max(4.0, 0.55 * texelM);

  for (let j = by0; j <= by1; j++) {
    for (let i = bx0; i <= bx1; i++) {
      const k = j * n + i;
      if (wm[k] > 0) continue;
      let sumL = 0, cntL = 0;
      for (let dj = -1; dj <= 1; dj++) {
        const nj = j + dj;
        if (nj < 0 || nj >= n) continue;
        const nRow = nj * n;
        for (let di = -1; di <= 1; di++) {
          const ni = i + di;
          if (ni < 0 || ni >= n) continue;
          if (wm[nRow + ni] > 0) {
            sumL += level[nRow + ni];
            cntL++;
          }
        }
      }
      if (cntL === 0) continue;
      const wLevel = sumL / cntL;
      const dh = out[k] - wLevel;
      ring1Mask[k] = 1;
      if (dh > 0 && dh <= 4.0) {
        ring1Target[k] = wLevel + dh * 0.55;
      } else if (dh > 4.0 && dh <= 18.0) {
        const capped = Math.min(dh, maxBankRise1);
        const blendT = 1.0 - smoothstep(12.0, 18.0, dh);
        ring1Target[k] = out[k] + (wLevel + capped - out[k]) * (0.65 * blendT);
      }
    }
  }

  for (let j = by0; j <= by1; j++) {
    const row = j * n;
    for (let i = bx0; i <= bx1; i++) {
      const k = row + i;
      const target = ring1Target[k];
      if (!Number.isFinite(target)) continue;
      const d = out[k] - target;
      out[k] = target;
      onDelta?.(d);
    }
  }

  const ring2Target = new Float32Array(n * n).fill(NaN);
  for (let j = by0; j <= by1; j++) {
    for (let i = bx0; i <= bx1; i++) {
      const k = j * n + i;
      if (wm[k] > 0 || ring1Mask[k]) continue;
      let sumR = 0, cntR = 0;
      if (i > 0 && ring1Mask[k - 1]) { sumR += out[k - 1]; cntR++; }
      if (i + 1 < n && ring1Mask[k + 1]) { sumR += out[k + 1]; cntR++; }
      if (j > 0 && ring1Mask[k - n]) { sumR += out[k - n]; cntR++; }
      if (j + 1 < n && ring1Mask[k + n]) { sumR += out[k + n]; cntR++; }
      if (cntR === 0) continue;
      const r1H = sumR / cntR;
      const dh = out[k] - r1H;
      if (dh > 0 && dh <= 12.0) {
        ring2Target[k] = out[k] - dh * 0.18;
      }
    }
  }

  for (let j = by0; j <= by1; j++) {
    const row = j * n;
    for (let i = bx0; i <= bx1; i++) {
      const k = row + i;
      const target = ring2Target[k];
      if (!Number.isFinite(target)) continue;
      const d = out[k] - target;
      out[k] = target;
      onDelta?.(d);
    }
  }
}
