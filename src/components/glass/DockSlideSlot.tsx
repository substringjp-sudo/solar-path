/**
 * DockSlideSlot.tsx — BottomDock 모드 전환(데이터 ↔ 시뮬레이션 · 샌드박스 · 사진 등) 시
 * 좌/우 원형 버튼 · 가운데 셔터 · 상단 다이얼의 방향감 있는 크로스 슬라이드 애니메이션 슬롯.
 */
import React from 'react';
import { Animated, StyleSheet, View } from 'react-native';

export interface DockSlideSlotProps {
  size: number;
  slidePx: number;
  minScale: number;
  slideAnim: Animated.Value;
  dir: -1 | 1 | null;
  prevNode?: React.ReactNode;
  disabled?: boolean;
  /** true면 원형 클립 유지 (가운데 원형 셔터 전용) */
  rounded?: boolean;
  children: React.ReactNode;
}

export const DockSlideSlot: React.FC<DockSlideSlotProps> = ({
  size,
  slidePx,
  minScale,
  slideAnim,
  dir,
  prevNode,
  disabled = false,
  rounded = false,
  children,
}) => {
  const box = { width: size, height: size, borderRadius: rounded ? size / 2 : 0 };
  return (
    <View style={[styles.wrap, box]}>
      {dir != null && prevNode ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.abs,
            {
              opacity: slideAnim.interpolate({ inputRange: [0, 0.65, 1], outputRange: [1, 0.15, 0] }),
              transform: [
                { translateX: slideAnim.interpolate({ inputRange: [0, 1], outputRange: [0, -dir * slidePx] }) },
                { scale: slideAnim.interpolate({ inputRange: [0, 1], outputRange: [1, minScale] }) },
              ],
            },
          ]}
        >
          {prevNode}
        </Animated.View>
      ) : null}
      <Animated.View
        style={[
          styles.inner,
          box,
          disabled && styles.disabled,
          dir != null
            ? {
                opacity: slideAnim.interpolate({ inputRange: [0, 0.25, 1], outputRange: [0, 0.86, 1] }),
                transform: [
                  { translateX: slideAnim.interpolate({ inputRange: [0, 1], outputRange: [dir * slidePx, 0] }) },
                  { scale: slideAnim.interpolate({ inputRange: [0, 1], outputRange: [minScale, 1] }) },
                ],
              }
            : null,
        ]}
      >
        {children}
      </Animated.View>
    </View>
  );
};

export const DockRulerSlideWrap: React.FC<{
  slideAnim: Animated.Value;
  dir: -1 | 1 | null;
  children: React.ReactNode;
}> = ({ slideAnim, dir, children }) => (
  <Animated.View
    style={[
      styles.rulerWrap,
      dir != null
        ? {
            opacity: slideAnim.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0, 0.85, 1] }),
            transform: [
              { translateX: slideAnim.interpolate({ inputRange: [0, 1], outputRange: [dir * 38, 0] }) },
              { scale: slideAnim.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) },
            ],
          }
        : null,
    ]}
  >
    {children}
  </Animated.View>
);

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  inner: { alignItems: 'center', justifyContent: 'center' },
  abs: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  rulerWrap: { alignSelf: 'stretch' },
  disabled: { opacity: 0.45 },
});
