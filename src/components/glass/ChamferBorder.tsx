/**
 * ChamferBorder.tsx — 안쪽은 90° 직각 사각형이고 바깥 4개 모서리의 끝 2px만 비우는 픽셀 계기판 테두리 오버레이와
 * 2px 픽셀 격자 기반 닫기(X) 아이콘.
 */
import React, { useCallback, useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

export interface ChamferBorderProps {
  /** (호환용 유지 — 실제 모서리 비움 크기는 외곽선 두께 2px에 맞춰 자동 결정됩니다) */
  cut?: number;
  /** 외곽선 두께(px). 기본 2. 0이면 외곽선 없이 채우기만 그립니다. */
  strokeWidth?: number;
  /** 외곽선 색 */
  color: string;
  /** 모서리 2px가 빠진 직교 다각형 내부 채우기 색(선택). 컨테이너 backgroundColor를 transparent로 두고 넘기면 모서리 밖으로 배경이 삐져나오지 않습니다. */
  fill?: string;
  /** 상단 모서리만 비울지 여부 (하단 시트·도크용). 기본 false (4면 모두 비움). */
  topOnly?: boolean;
  /** (미사용, 호환용 유지) */
  cornerMaskColor?: string;
}

export const ChamferBorder: React.FC<ChamferBorderProps> = React.memo(({
  strokeWidth = 2,
  color,
  fill = 'none',
  topOnly = false,
}) => {
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    const w = Math.round(width);
    const h = Math.round(height);
    setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
  }, []);

  const { w, h } = size;
  const s = strokeWidth > 0 ? Math.max(2, Math.round(strokeWidth)) : 0;
  const n = s > 0 ? s : 2;
  const valid = w > n * 2 + 1 && h > n * 2 + 1;

  const fillPath = valid && fill && fill !== 'none'
    ? (topOnly
        ? `M${n},0 H${w - n} V${n} H${w} V${h} H0 V${n} H${n} Z`
        : `M${n},0 H${w - n} V${n} H${w} V${h - n} H${w - n} V${h} H${n} V${h - n} H0 V${n} H${n} Z`)
    : '';

  return (
    <View pointerEvents="none" onLayout={onLayout} style={StyleSheet.absoluteFill}>
      {valid ? (
        <Svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={StyleSheet.absoluteFill}>
          {fillPath ? <Path d={fillPath} fill={fill} /> : null}
          {s > 0 ? (
            <>
              {/* 상단 2px (양끝 2px 비움) */}
              <Rect x={n} y={0} width={w - n * 2} height={s} fill={color} />
              {/* 하단 2px (topOnly면 양끝 포함, 아니면 양끝 2px 비움) */}
              <Rect x={topOnly ? 0 : n} y={h - s} width={topOnly ? w : w - n * 2} height={s} fill={color} />
              {/* 좌측 2px (안쪽 90° 직각) */}
              <Rect x={0} y={n} width={s} height={topOnly ? h - n : h - n * 2} fill={color} />
              {/* 우측 2px (안쪽 90° 직각) */}
              <Rect x={w - s} y={n} width={s} height={topOnly ? h - n : h - n * 2} fill={color} />
            </>
          ) : null}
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
