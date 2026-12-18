/**
 * DotSpinner.tsx — 픽셀 도트 격자 기반 회전 로딩 인디케이터.
 *
 * ActivityIndicator 대신 앱의 도트·디더 UI(`DotProgressBar`, `DotMatrixText`)와
 * 결을 맞추기 위해 8개의 정사각 픽셀 도트가 시계 방향으로 꼬리를 끌며 회전합니다.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import { isReducedMotion } from '../../theme/motion';
import { useAppActive } from '../../hooks/useAppActive';

export interface DotSpinnerProps {
  /** 전체 정사각 크기(dp). 기본 16. */
  size?: number;
  /** 도트 색상. 기본 '#F1F5F9'. */
  color?: string;
  /** 개별 정사각 도트 한 변 크기(dp). 생략하면 size 에 비례해 계산합니다. */
  dotSize?: number;
  /** 한 칸 회전 주기(ms). 기본 90. */
  stepMs?: number;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}

const STEPS = 8;
const TRAIL_OPACITIES = [1.0, 0.72, 0.48, 0.3, 0.18, 0.12, 0.12, 0.12] as const;

export const DotSpinner: React.FC<DotSpinnerProps> = React.memo(({
  size = 16,
  color = '#F1F5F9',
  dotSize,
  stepMs = 90,
  style,
  accessibilityLabel = '로딩 중',
}) => {
  const appActive = useAppActive();
  const [phase, setPhase] = useState(0);

  useEffect(() => {
    if (!appActive || isReducedMotion()) return;
    const id = setInterval(() => {
      setPhase(p => (p + 1) % STEPS);
    }, stepMs);
    return () => clearInterval(id);
  }, [appActive, stepMs]);

  const dots = useMemo(() => {
    const d = dotSize ?? Math.max(2, Math.round(size * 0.2));
    const half = size * 0.5;
    const r = Math.max(d, half - d * 0.65);
    return Array.from({ length: STEPS }, (_, i) => {
      const ang = (i / STEPS) * Math.PI * 2 - Math.PI * 0.5;
      // 픽셀 격자(0.5dp 단위)에 맞춰 스냅해 날카로운 사각 도트 유지
      const x = Math.round((half + Math.cos(ang) * r - d * 0.5) * 2) / 2;
      const y = Math.round((half + Math.sin(ang) * r - d * 0.5) * 2) / 2;
      return { x, y, d };
    });
  }, [size, dotSize]);

  return (
    <View
      style={[{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }, style]}
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
    >
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {dots.map((pt, i) => {
          const dist = (phase - i + STEPS) % STEPS;
          const opacity = TRAIL_OPACITIES[dist];
          return (
            <Rect
              key={i}
              x={pt.x}
              y={pt.y}
              width={pt.d}
              height={pt.d}
              fill={color}
              fillOpacity={opacity}
            />
          );
        })}
      </Svg>
    </View>
  );
});

DotSpinner.displayName = 'DotSpinner';
