/**
 * ShutterDitherDome.tsx — 촬영 버튼 돔의 디더 칠(ForeScape 아이콘과 같은 Bayer 8×8 하늘) + 디더 등장/퇴장.
 *
 * 돔(반지름 31, 수평선 y=46 아래 잘림)을 CELL 크기 정사각 칸으로 나눠 칸마다 Bayer 문턱으로 색 단계를 고릅니다.
 * 같은 색 칸은 Path 하나로 묶어 그립니다(돔당 5~8개 Path). 등장/퇴장은 칸의 문턱 순서대로 켜고 끄는 '디더 디졸브'
 * — 'rise' 는 수평선에서 위로(해가 뜨고 지는 모양), 'radial' 은 가운데에서 바깥으로(렌즈·밤하늘이 열리고 닫히는 모양).
 */
import React from 'react';
import { G, Path } from 'react-native-svg';

export const CELL = 2.4;
const CX = 39;
const CY = 41;
const R = 31;
const Y_TOP = 10;
const Y_BOT = 46;
const B8 = [
  [0, 32, 8, 40, 2, 34, 10, 42], [48, 16, 56, 24, 50, 18, 58, 26], [12, 44, 4, 36, 14, 46, 6, 38], [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41], [51, 19, 59, 27, 49, 17, 57, 25], [15, 47, 7, 39, 13, 45, 5, 37], [63, 31, 55, 23, 61, 29, 53, 21],
];

export interface DitherCell {
  x: number;
  y: number;
  /** Bayer 문턱 0..1 */
  th: number;
  /** 수평선 0 → 맨 위 1 */
  v: number;
  /** 돔 중심에서의 거리 0..1 */
  d: number;
  /** DitherDome.colors 의 번호 */
  c: number;
}
export interface DitherDome {
  cells: DitherCell[];
  colors: string[];
}

const hex = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.substr(i, 2), 16)) as [number, number, number];
const toHex = (c: number[]) => `#${c.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;

/**
 * 위(0)→아래(1) 색 정지점으로 돔을 칠합니다. levels = 채널당 단계 수, density(0..1) = 켜 둘 칸 비율(타임랩스의 옅은 잔상층).
 */
export function buildDitherDome(stops: ReadonlyArray<readonly [number, string]>, levels: number, density = 1): DitherDome {
  const cells: DitherCell[] = [];
  const colors: string[] = [];
  const cols = Math.ceil(2 * R / CELL) + 1;
  const rows = Math.ceil((Y_BOT - Y_TOP) / CELL) + 1;
  const x0 = CX - R;
  const rgb = stops.map((s) => hex(s[1]));
  for (let r = 0; r < rows; r++) {
    const y = Y_BOT - (r + 1) * CELL;
    const cyc = y + CELL / 2;
    for (let q = 0; q < cols; q++) {
      const x = x0 + q * CELL;
      const cxc = x + CELL / 2;
      const dist = Math.hypot(cxc - CX, cyc - CY);
      if (dist > R + CELL * 0.6) continue;
      const th = (B8[r & 7][q & 7] + 0.5) / 64;
      if (th >= density) continue;
      const t = Math.max(0, Math.min(1, (cyc - Y_TOP) / (Y_BOT - Y_TOP)));
      let k = 0;
      while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
      const u = Math.max(0, Math.min(1, (t - stops[k][0]) / (stops[k + 1][0] - stops[k][0] || 1)));
      const col = [0, 1, 2].map((j) => {
        const val = ((rgb[k][j] + (rgb[k + 1][j] - rgb[k][j]) * u) / 255) * (levels - 1);
        const f = Math.floor(val);
        return (Math.min(levels - 1, f + (val - f > th ? 1 : 0)) * 255) / (levels - 1);
      });
      const key = toHex(col);
      let ci = colors.indexOf(key);
      if (ci < 0) { ci = colors.length; colors.push(key); }
      cells.push({ x, y, th, v: Math.max(0, Math.min(1, (Y_BOT - cyc) / (Y_BOT - Y_TOP))), d: Math.min(1, dist / R), c: ci });
    }
  }
  return { cells, colors };
}

export type DitherReveal = 'rise' | 'radial';
/** 칸 하나의 등장/퇴장 순서(작을수록 먼저). 문턱 55% + 위치 45%. */
const order = (c: DitherCell, kind: DitherReveal) => c.th * 0.55 + (kind === 'rise' ? c.v : c.d) * 0.45;

export const ShutterDitherDome: React.FC<{
  dome: DitherDome;
  kind: DitherReveal;
  /** 'enter' 는 p=0 → 1 로 켜지고, 'exit' 는 p=0 → 1 로 꺼집니다. */
  mode: 'enter' | 'exit';
  p: number;
}> = React.memo(({ dome, kind, mode, p }) => {
  const done = mode === 'enter' && p >= 0.999;
  const d: string[] = dome.colors.map(() => '');
  const e = CELL + 0.14;
  for (const c of dome.cells) {
    if (!done) {
      const o = order(c, kind);
      if (mode === 'enter' ? o >= p : o < p) continue;
    }
    d[c.c] += `M${(c.x - 0.07).toFixed(2)} ${(c.y - 0.07).toFixed(2)}h${e.toFixed(2)}v${e.toFixed(2)}h${(-e).toFixed(2)}z`;
  }
  return (
    <G>
      {d.map((s, i) => (s ? <Path key={dome.colors[i]} d={s} fill={dome.colors[i]} /> : null))}
    </G>
  );
});
ShutterDitherDome.displayName = 'ShutterDitherDome';
