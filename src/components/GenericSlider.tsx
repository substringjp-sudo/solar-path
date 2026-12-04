import React, { useState, useEffect, useRef, useMemo } from 'react';
import { View, StyleSheet, PanResponder, Animated } from 'react-native';
import { useCelestialStore } from '../store/useCelestialStore';
import { radius } from '../theme/tokens';
import { RING } from '../theme/glassTokens';
import { timeTo } from '../theme/motion';
import { makeStyles, useThemeColors } from '../theme/useTheme';

interface GenericSliderProps {
  value: number; // 0 to 100
  onChange: (value: number) => void;
  onGrant?: () => void;
  onRelease?: () => void;
  theme: any;
  children?: React.ReactNode; // Custom knob content
  trackColor?: string;
  fillColor?: string;
  colorMap?: { inputRange: number[]; outputRange: string[] };
  knobColor?: string;
  trackOverlay?: React.ReactNode;
  /** true: 줄 위에 얇은 마커만 두고, 누르는 동안에만 수치 칩(children)이 마커 위로 떠오릅니다. 높이가 낮습니다. */
  thin?: boolean;
}

export const GenericSlider: React.FC<GenericSliderProps> = ({
  value,
  onChange,
  onGrant,
  onRelease,
  theme,
  children,
  trackColor,
  fillColor,
  colorMap,
  knobColor,
  trackOverlay,
  thin = false,
}) => {
  const PAD = thin ? 16 : 27;
  const color = useThemeColors(); const styles = useStyles();
  const animatedValue = useRef(new Animated.Value(value)).current;
  const [isDragging, setIsDragging] = useState(false);
  const chipAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(chipAnim, { toValue: isDragging ? 1 : 0, duration: 140, useNativeDriver: true }).start();
  }, [isDragging, chipAnim]);

  const [layoutWidth, setLayoutWidth] = useState(0);
  const trackRef = useRef<View>(null);
  const dragStartValue = useRef(0);
  const dragStartPageX = useRef(0);
  /** 슬라이더의 화면 왼쪽(px) — 손가락의 화면 좌표(`pageX`)와 같은 좌표계로 맞추려고 잽니다. */
  const leftRef = useRef(0);
  const measureLeft = () => {
    trackRef.current?.measureInWindow?.((x: number) => { if (Number.isFinite(x)) leftRef.current = x; });
  };

  // Callback refs to prevent PanResponder recreation on parent re-renders
  const onChangeRef = useRef(onChange);
  const onGrantRef = useRef(onGrant);
  const onReleaseRef = useRef(onRelease);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onGrantRef.current = onGrant;
  }, [onGrant]);

  useEffect(() => {
    onReleaseRef.current = onRelease;
  }, [onRelease]);

  // 1. 색상 부드러운 전환을 위한 보간 애니메이션 설계
  const [prevColor, setPrevColor] = useState(fillColor || theme.accent);
  const [nextColor, setNextColor] = useState(fillColor || theme.accent);
  const colorAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const targetColor = fillColor || theme.accent;
    if (targetColor !== nextColor) {
      setPrevColor(nextColor);
      setNextColor(targetColor);
      colorAnim.setValue(0);
      // 색 바뀜은 움직임이 아니라서 동작 줄이기에서도 남깁니다.
      timeTo(colorAnim, 1, 'base', 'standard', { useNativeDriver: false, keepWhenReduced: true }).start();
    }
  }, [fillColor, theme.accent]);

  const animatedFillColor = useMemo(() => {
    if (colorMap && colorMap.inputRange.length > 1) {
      return animatedValue.interpolate({
        inputRange: colorMap.inputRange,
        outputRange: colorMap.outputRange,
        extrapolate: 'clamp',
      });
    }
    return colorAnim.interpolate({
      inputRange: [0, 1],
      outputRange: [prevColor, nextColor],
    });
  }, [colorMap, prevColor, nextColor, colorAnim, animatedValue]);

  // 2. 최초 레이아웃 크기가 잡혔을 때, 게이지가 유실되지 않도록 값을 명시적으로 갱신합니다.
  useEffect(() => {
    if (layoutWidth > 0) {
      animatedValue.setValue(value);
    }
  }, [layoutWidth]);

  useEffect(() => {
    if (!isDragging) {
      // 외부 값이 갱신될 때 부드러운 spring 보간 딜레이 없이 즉시 셋업되도록 강제 주입
      animatedValue.setValue(value);
    }
  }, [value, isDragging]);

  const panResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_, gestureState) => Math.abs(gestureState.dx) > 2,
    onPanResponderGrant: (evt) => {
      useCelestialStore.getState().setGestureBlocked(true);
      setIsDragging(true);
      onGrantRef.current?.();
      if (layoutWidth === 0) return;
      
      // ⚠ `locationX` 는 손가락이 닿은 **가장 안쪽 자식** 기준이라(4px 트랙이면 트랙 시작점 기준) 닿은 자리에 따라
      //   최대 27px 어긋났습니다. 화면 좌표(`pageX`)에서 슬라이더의 화면 왼쪽을 빼면 어디를 눌러도 같습니다.
      measureLeft();
      const usableWidth = layoutWidth - PAD * 2; // Total width minus both paddings
      const relativeX = evt.nativeEvent.pageX - leftRef.current - PAD; // Subtract padding
      const p = Math.max(0, Math.min(100, (relativeX / usableWidth) * 100));
      
      dragStartValue.current = p;
      dragStartPageX.current = evt.nativeEvent.pageX;
      animatedValue.setValue(p);
      onChangeRef.current(p);
    },
    onPanResponderMove: (evt, gestureState) => {
      if (layoutWidth === 0) return;
      const usableWidth = layoutWidth - PAD * 2;
      const dp = ((gestureState.moveX - dragStartPageX.current) / usableWidth) * 100;
      const p = Math.max(0, Math.min(100, dragStartValue.current + dp));
      animatedValue.setValue(p);
      onChangeRef.current(p);
    },
    onPanResponderRelease: () => {
      useCelestialStore.getState().setGestureBlocked(false);
      setIsDragging(false);
      onReleaseRef.current?.();
    },
    onPanResponderTerminate: () => {
      useCelestialStore.getState().setGestureBlocked(false);
      setIsDragging(false);
      onReleaseRef.current?.();
    },
  }), [layoutWidth, PAD]);



  const onLayout = (event: any) => {
    const { width } = event.nativeEvent.layout;
    setLayoutWidth(width);
    measureLeft();
  };

  const fillWidth = animatedValue.interpolate({
    inputRange: [0, 100],
    outputRange: ['0%', '100%']
  });

  const knobPosition = animatedValue.interpolate({
    inputRange: [0, 100],
    outputRange: layoutWidth > 0 ? [PAD, layoutWidth - PAD] : [PAD, PAD]
  });

  return (
    <View 
      ref={trackRef}
      style={[styles.container, thin && { height: 36, paddingHorizontal: PAD }]} 
      onLayout={onLayout}
      {...panResponder.panHandlers}
    >
      {/* 1. Track (Bottom) */}
      <View style={[styles.track, { backgroundColor: trackColor || color.border, zIndex: 1 }]}>
        <Animated.View 
          style={[
            styles.fill, 
            { 
              width: fillWidth,
              backgroundColor: animatedFillColor,
            }
          ]} 
        />
      </View>

      {/* 2. Track Overlay (Markers) - Between Track and Knob */}
      {trackOverlay && (
        <View style={{ ...StyleSheet.absoluteFillObject, zIndex: 10, elevation: 10, paddingHorizontal: PAD }} pointerEvents="none">
           {trackOverlay}
        </View>
      )}

      {thin ? (
        <>
          {/* 얇은 마커: 줄과 위아래 가운데 */}
          <Animated.View
            pointerEvents="none"
            style={[styles.marker, { left: knobPosition, borderColor: color.text, backgroundColor: knobColor || color.accent, zIndex: 100, elevation: 100 }]}
          />
          {/* 수치 칩: 누르는 동안 마커 위로 올라옴(다른 객체를 가려도 됨) */}
          <Animated.View
            pointerEvents="none"
            style={[
              styles.chip,
              {
                left: knobPosition,
                borderColor: color.text,
                backgroundColor: color.panel,
                opacity: chipAnim,
                transform: [{ translateY: chipAnim.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }, { scale: chipAnim.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }) }],
                zIndex: 120,
                elevation: 120,
              },
            ]}
          >
            <View style={[styles.knobCore, { backgroundColor: color.panel }]}>{children}</View>
          </Animated.View>
        </>
      ) : (
      <Animated.View
        pointerEvents="none"
        style={[
          styles.knob,
          {
            left: knobPosition,
            borderColor: color.text,
            backgroundColor: color.panel,
            zIndex: 100,
            elevation: 100,
          }
        ]}
      >
        <View style={[styles.knobCore, { backgroundColor: knobColor || color.text }]}>{children}</View>
      </Animated.View>
      )}
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  container: { height: 44, justifyContent: 'center', width: '100%', paddingHorizontal: 27 },
  track: { height: 12, borderRadius: 6, width: '100%', position: 'relative', borderWidth: RING.thin, borderColor: color.text, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 4, position: 'absolute', left: 0 },
  knob: {
    position: 'absolute',
    top: -14,
    width: 62,
    height: 36,
    borderRadius: 18,
    marginLeft: -31,
    borderWidth: RING.mid,
    padding: RING.gap,
  },
  marker: { position: 'absolute', top: 5, width: 10, height: 26, marginLeft: -5, borderRadius: 5, borderWidth: RING.thin },
  chip: { position: 'absolute', top: -34, width: 62, height: 34, marginLeft: -31, borderRadius: 17, borderWidth: RING.mid, padding: RING.gap },
  knobCore: { flex: 1, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
}));
