/**
 * TileDitherFill.tsx — 온오프 타일(OptionToggleTile)의 도트 룩 배경.
 *
 *  - OFF(꺼짐): 바탕 위에 아주 옅은 규칙 도트 격자(3칸마다 1개)의 '대기' 질감.
 *  - 전환 중: 강조색이 Bayer 8×8 디더로 왼쪽(아이콘 워터마크 쪽)에서 오른쪽으로 칸 단위로 번지며 켜지고, 끌 땐 그 역순으로 꺼짐.
 *  - ON(켜짐 완료): 단색 면(렌더 비용 0).
 * 칸 크기 4px 고정, 같은 색 칸은 Path 하나로 묶어 그립니다.
 */
import React from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

const C = 4;
export const BAYER_8X8 = [
  [0, 32, 8, 40, 2, 34, 10, 42], [48, 16, 56, 24, 50, 18, 58, 26], [12, 44, 4, 36, 14, 46, 6, 38], [60, 28, 52, 20, 62, 30, 54, 22],
  [3, 35, 11, 43, 1, 33, 9, 41], [51, 19, 59, 27, 49, 17, 57, 25], [15, 47, 7, 39, 13, 45, 5, 37], [63, 31, 55, 23, 61, 29, 53, 21],
] as const;
const B8 = BAYER_8X8;

export const TileDitherFill: React.FC<{
  sel: Animated.Value;
  tone: string;
  /** 대기 도트 색(옅게 그려짐). */
  idle: string;
  w: number;
  h: number;
}> = ({ sel, tone, idle, w, h }) => {
  const [n, setN] = React.useState<number>(() => (sel as any).__getValue?.() ?? 0);
  React.useEffect(() => {
    const id = sel.addListener(({ value }) => setN(value));
    setN((sel as any).__getValue?.() ?? 0);
    return () => sel.removeListener(id);
  }, [sel]);

  if (n >= 0.999) return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: tone }]} />;
  if (w <= 0 || h <= 0) return null;
  const cols = Math.ceil(w / C);
  const rows = Math.ceil(h / C);
  let on = '';
  let dots = '';
  const e = C + 0.3;
  for (let r = 0; r < rows; r++) {
    for (let q = 0; q < cols; q++) {
      const th = (B8[r & 7][q & 7] + 0.5) / 64;
      const order = th * 0.6 + (q / cols) * 0.4;
      const cell = `M${q * C} ${r * C}h${e}v${e}h${-e}z`;
      if (order < n) on += cell;
      else if (q % 3 === 1 && r % 3 === 1) dots += cell;
    }
  }
  return (
    <Svg pointerEvents="none" width={w} height={h} style={StyleSheet.absoluteFill}>
      {dots ? <Path d={dots} fill={idle} fillOpacity={0.16} /> : null}
      {on ? <Path d={on} fill={tone} /> : null}
    </Svg>
  );
};

/**
 * 워터마크 아이콘 위에 덮는 디더 구멍: 타일 배경색(tone) 칸을 아이콘 위에 Bayer 문턱으로 깔아, 아이콘이 오른쪽 위(타일 바깥쪽)로 갈수록
 * 칸 단위로 지터를 내며 사라지는 모양으로 만듭니다. 아이콘 자체는 굵은 실선 그대로라 어떤 아이콘이든 같은 방식으로 먹힙니다.
 */
const WM_CELL = 3;
const wmPathCache = new Map<number, string>();
function watermarkHoles(size: number): string {
  const cached = wmPathCache.get(size);
  if (cached) return cached;
  const n = Math.ceil(size / WM_CELL);
  const e = WM_CELL + 0.2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let q = 0; q < n; q++) {
      const th = (B8[r & 7][q & 7] + 0.5) / 64;
      // 왼쪽 아래 0(온전) → 오른쪽 위 1(전부 구멍)
      const fade = (q / n) * 0.55 + (1 - r / n) * 0.55 - 0.25;
      if (th < fade) d += `M${q * WM_CELL} ${r * WM_CELL}h${e}v${e}h${-e}z`;
    }
  }
  wmPathCache.set(size, d);
  return d;
}
export const WatermarkDither: React.FC<{ tone: string; size: number }> = ({ tone, size }) => (
  <Svg pointerEvents="none" width={size} height={size} style={StyleSheet.absoluteFill}>
    <Path d={watermarkHoles(size)} fill={tone} />
  </Svg>
);
