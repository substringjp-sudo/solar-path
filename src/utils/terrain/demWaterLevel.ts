/**
 * demWaterLevel.ts — 닫힌 호수·저수지 연결 성분을 단일 수위(20분위수)로 수평 고정합니다.
 * demBuildingFlatten.ts 와 C++ terrain_bake.h 가 동일한 판정식을 공유합니다.
 */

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
