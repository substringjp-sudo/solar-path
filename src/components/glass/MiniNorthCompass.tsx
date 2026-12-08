/**
 * MiniNorthCompass.tsx — 현재 카메라 시선(12시 방향) 기준으로 북쪽(N) 방향을 가리키는 미니 나침반.
 */
import React from 'react';
import Svg, { Circle, G, Line, Polygon } from 'react-native-svg';
import { useThemeColors } from '../../theme/useTheme';
import { useGlassInk } from './useGlassTone';

export interface MiniNorthCompassProps {
  /** Camera viewing azimuth in degrees (0 = North, 90 = East, 180 = South, 270 = West). */
  azDeg: number | null | undefined;
  /** Rendered square size in dp (default 18). */
  size?: number;
}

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
      viewBox="0 0 24 24"
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Circle
        cx={12}
        cy={12}
        r={10.2}
        stroke={ink.text}
        strokeOpacity={0.32}
        strokeWidth={1.5}
        fill="none"
      />
      <Line
        x1={12}
        y1={0.7}
        x2={12}
        y2={2.8}
        stroke={ink.text}
        strokeOpacity={0.75}
        strokeWidth={1.6}
        strokeLinecap="round"
      />
      {hasAz ? (
        <G rotation={rot} originX={12} originY={12}>
          <Polygon points="12,3.4 15.1,12 8.9,12" fill={color.danger} />
          <Polygon points="12,20.6 15.1,12 8.9,12" fill={ink.textDim} fillOpacity={0.55} />
          <Circle cx={12} cy={12} r={1.35} fill={ink.flatBg} />
        </G>
      ) : (
        <Circle cx={12} cy={12} r={1.6} fill={ink.textDim} fillOpacity={0.5} />
      )}
    </Svg>
  );
});
