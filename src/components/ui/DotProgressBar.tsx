/**
 * DotProgressBar.tsx — ForeScape 도트 매트릭스 스타일 프로그레스 바.
 *
 * - 앱 전반의 픽셀/디더 테마(`TileDitherFill`, `DotMatrixText`, `pixelIcons`)에 맞춰
 *   사각 도트 셀이 왼쪽에서 오른쪽으로 하나씩 점등되며 늘어나는 형태로 진행률을 표시합니다.
 * - `progress`(0~1 숫자)와 `animatedProgress`(`Animated.Value`)를 모두 지원하며,
 *   도트 단계가 실제로 바뀔 때만 리렌더해 프레임 부담을 최소화합니다.
 * - `rows >= 2`일 때는 진행 선두 1~2열에 체커보드 디더 경계를 얹어 도트가 유기적으로 차오르는 느낌을 줍니다.
 * - `indeterminate`가 켜져 있거나 진행값이 `null`이면 도트 파동이 왼쪽에서 오른쪽으로 흐릅니다.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  Animated,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useThemeColors } from '../../theme/useTheme';

export interface DotProgressBarProps {
  /** 0..1 진행률 (indeterminate이거나 animatedProgress를 쓸 때는 생략 가능) */
  progress?: number | null;
  /** Animated.Value 기반 0..1 진행률 (StartupLoadingOverlay 등) */
  animatedProgress?: Animated.Value;
  /** 진행률을 모를 때 도트 파동 애니메이션 표시 */
  indeterminate?: boolean;
  /** 채워진 도트 색 (미지정 시 현재 테마 accent) */
  fillColor?: string;
  /** 비활성 트랙 도트 색 (미지정 시 현재 테마 border) */
  trackColor?: string;
  /** 도트 한 변 크기(px) */
  dotSize?: number;
  /** 도트 사이 간격(px) */
  gap?: number;
  /** 세로 도트 줄 수 (1 또는 2 권장) */
  rows?: number;
  /** 컨테이너 스타일 */
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

function appendRect(parts: string[], x: number, y: number, s: number): void {
  parts.push(`M${x} ${y}h${s}v${s}h-${s}Z`);
}

function buildDotPaths(
  cols: number,
  rows: number,
  dotSize: number,
  gap: number,
  offsetX: number,
  value: number,
  indeterminate: boolean,
  waveCol: number,
): { trackD: string; fillD: string; edgeD: string } {
  const pitch = dotSize + gap;
  const trackParts: string[] = [];
  const fillParts: string[] = [];
  const edgeParts: string[] = [];

  // 선두 디더 경계를 표현할 연속 열 위치
  const exactCols = value * cols;
  const solidCols = Math.floor(exactCols);
  const frac = exactCols - solidCols;
  const waveSpan = Math.max(3, Math.round(cols * 0.22));

  for (let c = 0; c < cols; c++) {
    const x = offsetX + c * pitch;
    for (let r = 0; r < rows; r++) {
      const y = r * pitch;
      appendRect(trackParts, x, y, dotSize);

      if (indeterminate) {
        const dist = (c - waveCol + cols) % cols;
        if (dist < waveSpan) {
          const isEdge = dist === 0 || dist === waveSpan - 1;
          if (isEdge && (c + r) % 2 === 1) {
            appendRect(edgeParts, x, y, dotSize);
          } else if (!isEdge || (c + r) % 2 === 0) {
            appendRect(fillParts, x, y, dotSize);
          }
        }
        continue;
      }

      if (c < solidCols) {
        // 진행 완료된 열: 꽉 채움 (단, 진행 중 선두 바로 앞 열은 살짝 디더 전환)
        if (value < 1 && c === solidCols - 1 && rows >= 2 && frac < 0.25 && (c + r) % 2 === 1) {
          appendRect(edgeParts, x, y, dotSize);
        } else {
          appendRect(fillParts, x, y, dotSize);
        }
      } else if (c === solidCols && value > 0 && value < 1) {
        // 진행 선두 열: 분수 진행률에 따라 행별로 도트가 순차 점등
        const threshold = (r + 0.5) / rows;
        if (frac >= threshold) {
          appendRect(fillParts, x, y, dotSize);
        } else if (frac >= threshold * 0.45) {
          appendRect(edgeParts, x, y, dotSize);
        }
      } else if (c === solidCols + 1 && value > 0 && value < 1 && frac > 0.65 && (c + r) % 2 === 0) {
        // 다음 열 예고 반투명 도트 (디더 잔상 느낌)
        appendRect(edgeParts, x, y, dotSize);
      }
    }
  }

  return {
    trackD: trackParts.join(''),
    fillD: fillParts.join(''),
    edgeD: edgeParts.join(''),
  };
}

export const DotProgressBar: React.FC<DotProgressBarProps> = React.memo(({
  progress,
  animatedProgress,
  indeterminate,
  fillColor,
  trackColor,
  dotSize = 3,
  gap = 2,
  rows = 2,
  style,
  accessibilityLabel,
}) => {
  const theme = useThemeColors();
  const resolvedFill = fillColor ?? theme.accent;
  const resolvedTrack = trackColor ?? theme.borderStrong;
  const isIndeterminate = indeterminate ?? (progress == null && !animatedProgress);

  const [width, setWidth] = useState(0);
  const [animValue, setAnimValue] = useState<number>(() => {
    if (!animatedProgress) return clamp01(progress ?? 0);
    const initial = (animatedProgress as unknown as { _value?: number })._value;
    return clamp01(typeof initial === 'number' ? initial : 0);
  });
  const [waveTick, setWaveTick] = useState(0);

  const pitch = dotSize + gap;
  const cols = width > 0 ? Math.max(1, Math.floor((width + gap) / pitch)) : 0;
  const height = rows * dotSize + Math.max(0, rows - 1) * gap;

  // Animated.Value 구독: 도트 반칸(rows*2) 단위로 양자화해 불필요한 리렌더 차단
  useEffect(() => {
    if (!animatedProgress) return;
    const steps = Math.max(24, cols * Math.max(2, rows));
    let lastBucket = -1;
    const id = animatedProgress.addListener(({ value }) => {
      const clamped = clamp01(value);
      const bucket = Math.round(clamped * steps);
      if (bucket !== lastBucket) {
        lastBucket = bucket;
        setAnimValue(clamped);
      }
    });
    return () => {
      animatedProgress.removeListener(id);
    };
  }, [animatedProgress, cols, rows]);

  // indeterminate 모드 파동 타이머
  useEffect(() => {
    if (!isIndeterminate || cols <= 0) return;
    const timer = setInterval(() => {
      setWaveTick(t => (t + 1) % Math.max(1, cols));
    }, 90);
    return () => clearInterval(timer);
  }, [isIndeterminate, cols]);

  const currentValue = animatedProgress ? animValue : clamp01(progress ?? 0);

  const handleLayout = (e: LayoutChangeEvent) => {
    const nextW = Math.floor(e.nativeEvent.layout.width);
    if (nextW > 0 && nextW !== width) {
      setWidth(nextW);
    }
  };

  const { trackD, fillD, edgeD } = useMemo(() => {
    if (cols <= 0) return { trackD: '', fillD: '', edgeD: '' };
    const gridW = cols * pitch - gap;
    const offsetX = Math.max(0, Math.floor((width - gridW) / 2));
    return buildDotPaths(cols, rows, dotSize, gap, offsetX, currentValue, isIndeterminate, waveTick);
  }, [cols, rows, dotSize, gap, pitch, width, currentValue, isIndeterminate, waveTick]);

  return (
    <View
      onLayout={handleLayout}
      style={[styles.container, { height }, style]}
      accessible={Boolean(accessibilityLabel)}
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={
        isIndeterminate
          ? undefined
          : { min: 0, max: 100, now: Math.round(currentValue * 100) }
      }
    >
      {width > 0 && cols > 0 && (
        <Svg width={width} height={height}>
          {trackD ? <Path d={trackD} fill={resolvedTrack} /> : null}
          {edgeD ? <Path d={edgeD} fill={resolvedFill} fillOpacity={0.48} /> : null}
          {fillD ? <Path d={fillD} fill={resolvedFill} /> : null}
        </Svg>
      )}
    </View>
  );
});
DotProgressBar.displayName = 'DotProgressBar';

const styles = StyleSheet.create({
  container: {
    width: '100%',
    justifyContent: 'center',
  },
});
