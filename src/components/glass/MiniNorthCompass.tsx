/**
 * MiniNorthCompass.tsx — 현재 카메라 시선(12시 방향) 기준으로 북쪽(N) 방향을 가리키는 도트/디더 미니 나침반.
 */
import React from 'react';
import Svg, { G, Path } from 'react-native-svg';
import { useThemeColors } from '../../theme/useTheme';
import { useGlassInk } from './useGlassTone';

export interface MiniNorthCompassProps {
  /** Camera viewing azimuth in degrees (0 = North, 90 = East, 180 = South, 270 = West). */
  azDeg: number | null | undefined;
  /** Rendered square size in dp (default 18). */
  size?: number;
}

const N = 16;
const cell = (x: number, y: number) => `M${x} ${y}h1.04v1.04h-1.04z`;

const { RING_D, TICK_D, NORTH_D, SOUTH_D, HUB_D } = (() => {
  let ringD = '';
  let tickD = '';
  let northD = '';
  let southD = '';
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const dx = x - 7.5;
      const dy = y - 7.5;
      const d = Math.hypot(dx, dy);
      if (Math.abs(d - 6.7) < 0.72) {
        if ((x + y) % 2 === 0) ringD += cell(x, y);
      }
      // 12시 방향 정면 눈금
      if ((x === 7 || x === 8) && y <= 1) tickD += cell(x, y);
      // 바늘 (중심 7.5,7.5 기준 상단 북쪽 / 하단 남쪽)
      const adx = Math.abs(dx);
      const ady = Math.abs(dy);
      if (adx * 2.1 <= Math.max(0, 5.2 - ady)) {
        if (dy < 0 && y >= 2) northD += cell(x, y);
        else if (dy > 0 && y <= 13 && (x + y) % 2 === 0) southD += cell(x, y);
      }
    }
  }
  const hubD = cell(7, 7) + cell(8, 7) + cell(7, 8) + cell(8, 8);
  return { RING_D: ringD, TICK_D: tickD, NORTH_D: northD, SOUTH_D: southD, HUB_D: hubD };
})();

export const MiniNorthCompass: React.FC<MiniNorthCompassProps> = React.memo(({ azDeg, size = 18 }) => {
  const color = useThemeColors();
  const ink = useGlassInk();
  const hasAz = azDeg != null && Number.isFinite(azDeg);
  // 12시 방향이 현재 카메라 정면이므로, 북쪽 바늘은 -az 만큼 회전해야 실제 북쪽을 가리킵니다.
  const rot = hasAz ? -(((azDeg % 360) + 360) % 360) : 0;

  return (
    <Svg
      width={size}
      height={size}
      viewBox={`0 0 ${N} ${N}`}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Path d={RING_D} fill={ink.icon} fillOpacity={0.65} />
      <Path d={TICK_D} fill={ink.icon} fillOpacity={0.92} />
      {hasAz ? (
        <G rotation={rot} originX={8} originY={8}>
          <Path d={NORTH_D} fill={color.danger} />
          <Path d={SOUTH_D} fill={ink.textDim} fillOpacity={0.8} />
          <Path d={HUB_D} fill={ink.flatBg} />
        </G>
      ) : (
        <Path d={HUB_D} fill={ink.textDim} fillOpacity={0.6} />
      )}
    </Svg>
  );
});
