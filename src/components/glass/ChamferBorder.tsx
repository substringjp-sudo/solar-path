/**
 * ChamferBorder.tsx — 둥근 borderRadius 대신 45° 코너 깎기(모따기) + 선명한 2px 외곽선을 그리는 공용 SVG 오버레이와
 * 2px 픽셀 격자 기반 닫기(X) 아이콘.
 */
import React, { useCallback, useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Path, Polygon, Rect } from 'react-native-svg';

export interface ChamferBorderProps {
  /** 코너를 45°로 깎는 길이(px). 기본 5. */
  cut?: number;
  /** 외곽선 두께(px). 기본 1.5. 0이면 외곽선 없이 채우기만 그립니다. */
  strokeWidth?: number;
  /** 외곽선 색 */
  color: string;
  /** 모따기 다각형 내부 채우기 색(선택). 컨테이너 backgroundColor를 transparent로 두고 넘기면 45° 밖으로 배경이 삐져나오지 않습니다. */
  fill?: string;
  /** 상단 코너만 깎을지 여부 (하단 시트·도크용). 기본 false (4면 모두 깎기). */
  topOnly?: boolean;
  /** 코너 바깥쪽 삼각형을 덮어 진짜 깎인 모서리처럼 보이게 할 배경색(선택). */
  cornerMaskColor?: string;
}

export const ChamferBorder: React.FC<ChamferBorderProps> = React.memo(({
  cut = 5,
  strokeWidth = 1.5,
  color,
  fill = 'none',
  topOnly = false,
  cornerMaskColor,
}) => {
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    const w = Math.round(width);
    const h = Math.round(height);
    setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
  }, []);

  const { w, h } = size;
  const c = Math.min(cut, Math.floor(Math.min(w, h) / 3));
  const half = strokeWidth / 2;

  let polyPoints = '';
  let maskPath = '';
  if (w > 4 && h > 4 && c > 0) {
    const x0 = half;
    const y0 = half;
    const x1 = w - half;
    const y1 = h - half;
    if (topOnly) {
      polyPoints = `${x0 + c},${y0} ${x1 - c},${y0} ${x1},${y0 + c} ${x1},${y1} ${x0},${y1} ${x0},${y0 + c}`;
      if (cornerMaskColor) {
        maskPath = `M0,0 L${c + 1},0 L0,${c + 1} Z M${w},0 L${w - c - 1},0 L${w},${c + 1} Z`;
      }
    } else {
      polyPoints = `${x0 + c},${y0} ${x1 - c},${y0} ${x1},${y0 + c} ${x1},${y1 - c} ${x1 - c},${y1} ${x0 + c},${y1} ${x0},${y1 - c} ${x0},${y0 + c}`;
      if (cornerMaskColor) {
        maskPath =
          `M0,0 L${c + 1},0 L0,${c + 1} Z ` +
          `M${w},0 L${w - c - 1},0 L${w},${c + 1} Z ` +
          `M${w},${h} L${w - c - 1},${h} L${w},${h - c - 1} Z ` +
          `M0,${h} L${c + 1},${h} L0,${h - c - 1} Z`;
      }
    }
  }

  return (
    <View pointerEvents="none" onLayout={onLayout} style={StyleSheet.absoluteFill}>
      {polyPoints ? (
        <Svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={StyleSheet.absoluteFill}>
          {maskPath && cornerMaskColor ? <Path d={maskPath} fill={cornerMaskColor} /> : null}
          <Polygon
            points={polyPoints}
            fill={fill}
            stroke={strokeWidth > 0 ? color : 'none'}
            strokeWidth={strokeWidth}
            strokeLinejoin="miter"
          />
        </Svg>
      ) : null}
    </View>
  );
});

/** 16×16 픽셀 격자 기반 도트 X 닫기 아이콘 — Lucide <X />와 동일한 props 인터페이스. */
export const PixelCloseIcon: React.FC<{
  size?: number;
  color?: string;
  strokeWidth?: number;
}> = ({ size = 16, color = '#F1F5F9' }) => (
  <Svg width={size} height={size} viewBox="0 0 16 16">
    {/* 2×2 픽셀 블록 대각선 X */}
    <Rect x={2} y={2} width={2} height={2} fill={color} />
    <Rect x={4} y={4} width={2} height={2} fill={color} />
    <Rect x={6} y={6} width={4} height={4} fill={color} />
    <Rect x={10} y={10} width={2} height={2} fill={color} />
    <Rect x={12} y={12} width={2} height={2} fill={color} />
    <Rect x={12} y={2} width={2} height={2} fill={color} />
    <Rect x={10} y={4} width={2} height={2} fill={color} />
    <Rect x={4} y={10} width={2} height={2} fill={color} />
    <Rect x={2} y={12} width={2} height={2} fill={color} />
  </Svg>
);
