/**
 * AppHeaderTransitions.tsx — 상단 통합 헤더 바의 버튼·중앙 슬롯 전환 애니메이션.
 *
 *  - `CollapsibleHeaderSlot`: 시뮬레이션↔샌드박스 전환 시 우측 레이어 버튼처럼 나타나거나 사라지는 슬롯의
 *    너비·여백·투명도·크기를 함께 보간해 중앙 나침반/배지가 뚝 끊기지 않고 부드럽게 자리를 옮깁니다.
 *  - `AnimatedHeaderCenter`: 나침반 ↔ 고른 대상 배지 ↔ 추적 배지 전환을 방향감 있는 크로스페이드 + 미세 슬라이드로
 *    연결하고, 같은 모드 안에서 대상만 바뀔 때는 가벼운 마이크로 팝으로 반응합니다.
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { NATIVE, timeTo } from '../theme/motion';

export type HeaderCenterMode = 'tracking' | 'picked' | 'compass' | 'dataTime' | 'none';

const MODE_RANK: Record<HeaderCenterMode, number> = {
  none: 0,
  compass: 1,
  dataTime: 1,
  picked: 2,
  tracking: 3,
};

interface CollapsibleHeaderSlotProps {
  visible: boolean;
  width: number;
  marginRight?: number;
  children: React.ReactNode;
}

export const CollapsibleHeaderSlot: React.FC<CollapsibleHeaderSlotProps> = ({
  visible,
  width,
  marginRight = 0,
  children,
}) => {
  const [mounted, setMounted] = useState(visible);
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const lastChildRef = useRef<React.ReactNode>(visible ? children : null);
  if (visible) lastChildRef.current = children;

  useLayoutEffect(() => {
    if (visible) {
      setMounted(true);
      progress.stopAnimation();
      timeTo(progress, 1, 'base', 'standard', { useNativeDriver: false }).start();
    } else {
      progress.stopAnimation();
      timeTo(progress, 0, 'base', 'standard', { useNativeDriver: false }).start(({ finished }) => {
        if (finished) setMounted(false);
      });
    }
  }, [visible, progress]);

  if (!mounted && !visible) return null;

  const animWidth = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, width],
  });
  const animMarginRight = marginRight
    ? progress.interpolate({ inputRange: [0, 1], outputRange: [0, marginRight] })
    : 0;
  const animOpacity = progress.interpolate({
    inputRange: [0, 0.35, 1],
    outputRange: [0, 0, 1],
  });
  const animScale = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.76, 1],
  });

  return (
    <Animated.View
      pointerEvents={visible ? 'auto' : 'none'}
      style={[
        styles.slotOuter,
        { width: animWidth, marginRight: animMarginRight },
      ]}
    >
      <Animated.View
        style={[
          styles.slotInner,
          { width, opacity: animOpacity, transform: [{ scale: animScale }] },
        ]}
      >
        {visible ? children : lastChildRef.current}
      </Animated.View>
    </Animated.View>
  );
};

interface AnimatedHeaderCenterProps {
  mode: HeaderCenterMode;
  contentKey?: string | null;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

export const AnimatedHeaderCenter: React.FC<AnimatedHeaderCenterProps> = ({
  mode,
  contentKey,
  style,
  children,
}) => {
  const prevModeRef = useRef<HeaderCenterMode>(mode);
  const prevNodeRef = useRef<React.ReactNode>(children);
  const prevKeyRef = useRef<string | null | undefined>(contentKey);
  const [exiting, setExiting] = useState<{ node: React.ReactNode; dir: number } | null>(null);
  const [enterDir, setEnterDir] = useState(1);

  const enterAnim = useRef(new Animated.Value(mode === 'none' ? 0 : 1)).current;
  const exitAnim = useRef(new Animated.Value(0)).current;
  const popAnim = useRef(new Animated.Value(1)).current;

  useLayoutEffect(() => {
    const prevMode = prevModeRef.current;
    if (prevMode !== mode) {
      const dir = MODE_RANK[mode] >= MODE_RANK[prevMode] ? 1 : -1;
      const outgoing = prevNodeRef.current;
      prevModeRef.current = mode;
      prevKeyRef.current = contentKey;
      setEnterDir(dir);

      if (prevMode !== 'none' && outgoing) {
        setExiting({ node: outgoing, dir });
        exitAnim.stopAnimation();
        exitAnim.setValue(1);
        timeTo(exitAnim, 0, 'fast', 'exit', { useNativeDriver: NATIVE }).start(({ finished }) => {
          if (finished) setExiting(null);
        });
      } else {
        setExiting(null);
      }

      enterAnim.stopAnimation();
      if (mode !== 'none') {
        enterAnim.setValue(0);
        timeTo(enterAnim, 1, 'base', 'enter', { useNativeDriver: NATIVE }).start();
      } else {
        enterAnim.setValue(0);
      }
    } else if (
      mode !== 'none' &&
      prevKeyRef.current !== contentKey &&
      prevKeyRef.current != null &&
      contentKey != null
    ) {
      prevKeyRef.current = contentKey;
      popAnim.stopAnimation();
      popAnim.setValue(0.94);
      timeTo(popAnim, 1, 'fast', 'enter', { useNativeDriver: NATIVE }).start();
    } else {
      prevKeyRef.current = contentKey;
    }

    prevNodeRef.current = children;
  });

  const enterTranslateY = enterAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [enterDir * 6, 0],
  });
  const enterScale = Animated.multiply(
    enterAnim.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }),
    popAnim,
  );

  const exitTranslateY = exiting
    ? exitAnim.interpolate({
        inputRange: [0, 1],
        outputRange: [-exiting.dir * 5, 0],
      })
    : 0;
  const exitScale = exitAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.92, 1],
  });

  return (
    <Animated.View style={[styles.centerWrap, style]} pointerEvents="box-none">
      {exiting ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.centerLayer,
            styles.exitingLayer,
            {
              opacity: exitAnim,
              transform: [{ translateY: exitTranslateY }, { scale: exitScale }],
            },
          ]}
        >
          {exiting.node}
        </Animated.View>
      ) : null}
      {mode !== 'none' ? (
        <Animated.View
          pointerEvents="box-none"
          style={[
            styles.centerLayer,
            {
              opacity: enterAnim,
              transform: [{ translateY: enterTranslateY }, { scale: enterScale }],
            },
          ]}
        >
          {children}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  slotOuter: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  slotInner: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerWrap: {
    overflow: 'hidden',
    height: 34,
    justifyContent: 'center',
    alignItems: 'center',
  },
  centerLayer: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  exitingLayer: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
  },
});
