import React, { useState, useEffect, useRef, useMemo } from 'react';
import { View, StyleSheet, PanResponder, Animated, Easing } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useCelestialStore } from '../store/useCelestialStore';
import { tint } from '../theme/tokens';
import { RING } from '../theme/glassTokens';
import { makeStyles, useThemeColors } from '../theme/useTheme';
import { BAYER_8X8 } from './glass/TileDitherFill';

interface GenericSliderProps {
  value: number; // 0 to 100
  onChange: (value: number) => void;
  onGrant?: () => void;
  onRelease?: () => void;
  theme?: any;
  children?: React.ReactNode; // Custom knob content
  trackColor?: string;
  fillColor?: string;
  colorMap?: { inputRange: number[]; outputRange: string[] };
  knobColor?: string;
  trackOverlay?: React.ReactNode;
  /** true: 줄 위에 얇은 마커만 두고, 누르는 동안에만 수치 칩(children)이 마커 위로 떠오릅니다. 높이가 낮습니다. */
  thin?: boolean;
  testID?: string;
}

const DITHER_CELL = 3;

function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace('#', '');
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  if (clean.length === 6) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return null;
}

function resolveMappedColor(
  value: number,
  colorMap: { inputRange: number[]; outputRange: string[] } | undefined,
  fallback: string,
): string {
  if (!colorMap || colorMap.inputRange.length < 2 || colorMap.outputRange.length < 2) {
    return fallback;
  }
  const { inputRange, outputRange } = colorMap;
  if (value <= inputRange[0]) return outputRange[0];
  const last = inputRange.length - 1;
  if (value >= inputRange[last]) return outputRange[last];
  for (let i = 0; i < last; i++) {
    const a = inputRange[i];
    const b = inputRange[i + 1];
    if (value >= a && value <= b) {
      const t = b > a ? (value - a) / (b - a) : 0;
      const c0 = parseHexRgb(outputRange[i]);
      const c1 = parseHexRgb(outputRange[i + 1]);
      if (!c0 || !c1) return t < 0.5 ? outputRange[i] : outputRange[i + 1];
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * t);
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * t);
      const bl = Math.round(c0[2] + (c1[2] - c0[2]) * t);
      return `rgb(${r},${g},${bl})`;
    }
  }
  return fallback;
}

/**
 * 도트 지터 슬라이더 트랙:
 * - 미채움 영역: TileDitherFill의 OFF 상태와 같은 성긴 대기 도트 격자
 * - 채움 영역: 왼쪽(0%)에서 오른쪽(100%)으로 갈수록 밀도가 점점 진해지고,
 *   채워지는 경계선에서도 Bayer 8×8 도트 지터로 번지며 차오릅니다.
 */
const SliderDitherTrack: React.FC<{
  value: number; // 0..100
  fill: string;
  idle: string;
  w: number;
  h: number;
}> = React.memo(({ value, fill, idle, w, h }) => {
  if (w <= 0 || h <= 0) return null;
  const cols = Math.ceil(w / DITHER_CELL);
  const rows = Math.ceil(h / DITHER_CELL);
  const p = Math.max(0, Math.min(1, value / 100));
  const feather = 0.10;
  const e = DITHER_CELL + 0.25;
  let on = '';
  let dots = '';

  for (let r = 0; r < rows; r++) {
    const rowB = BAYER_8X8[r & 7];
    const isIdleRow = (r & 1) === 1;
    for (let q = 0; q < cols; q++) {
      const u = (q + 0.5) / cols;
      const th = (rowB[q & 7] + 0.5) / 64;
      const edgeMask =
        p <= 0.001
          ? 0
          : p >= 0.999
            ? 1
            : Math.max(0, Math.min(1, (p + feather * 0.45 - u) / feather));
      // 왼쪽은 성긴 도트(20%), 오른쪽으로 갈수록 100%로 점점 진해짐
      const gradDensity = 0.20 + 0.80 * Math.pow(u, 0.85);
      const cell = `M${q * DITHER_CELL} ${r * DITHER_CELL}h${e}v${e}h${-e}z`;
      if (gradDensity * edgeMask > th) {
        on += cell;
      } else if (isIdleRow && q % 3 === 1) {
        dots += cell;
      }
    }
  }

  return (
    <Svg pointerEvents="none" width={w} height={h} style={StyleSheet.absoluteFill}>
      {dots ? <Path d={dots} fill={idle} fillOpacity={0.18} /> : null}
      {on ? <Path d={on} fill={fill} /> : null}
    </Svg>
  );
});
SliderDitherTrack.displayName = 'SliderDitherTrack';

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
  testID,
}) => {
  const PAD = thin ? 14 : 27;
  const color = useThemeColors();
  const styles = useStyles();
  const clampedInitial = Math.max(0, Math.min(100, value));
  const animatedValue = useRef(new Animated.Value(clampedInitial)).current;
  const [displayValue, setDisplayValue] = useState(clampedInitial);
  const lastDisplayRef = useRef(clampedInitial);
  const [isDragging, setIsDragging] = useState(false);
  const isDraggingRef = useRef(false);
  const hasMovedRef = useRef(false);
  const chipAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    // 같은 Animated.View(styles.chip)에 left: knobPosition(useNativeDriver: false)과 함께 바인딩되므로 드라이버를 통일합니다.
    Animated.timing(chipAnim, { toValue: isDragging ? 1 : 0, duration: 140, useNativeDriver: false }).start();
  }, [isDragging, chipAnim]);

  useEffect(() => {
    const id = animatedValue.addListener(({ value: v }) => {
      if (Math.abs(v - lastDisplayRef.current) >= 0.4 || v <= 0.1 || v >= 99.9) {
        lastDisplayRef.current = v;
        setDisplayValue(v);
      }
    });
    return () => animatedValue.removeListener(id);
  }, [animatedValue]);

  const [layoutWidth, setLayoutWidth] = useState(0);
  const [trackBox, setTrackBox] = useState({ w: 0, h: 12 });
  const trackRef = useRef<View>(null);
  const dragStartValue = useRef(0);
  const dragStartPageX = useRef(0);
  const leftRef = useRef(0);
  const measureLeft = () => {
    trackRef.current?.measureInWindow?.((x: number) => { if (Number.isFinite(x)) leftRef.current = x; });
  };

  const onChangeRef = useRef(onChange);
  const onGrantRef = useRef(onGrant);
  const onReleaseRef = useRef(onRelease);

  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  useEffect(() => { onGrantRef.current = onGrant; }, [onGrant]);
  useEffect(() => { onReleaseRef.current = onRelease; }, [onRelease]);

  const prevExternalRef = useRef(clampedInitial);
  useEffect(() => {
    const next = Math.max(0, Math.min(100, value));
    if (isDraggingRef.current) {
      prevExternalRef.current = next;
      return;
    }
    const diff = Math.abs(next - prevExternalRef.current);
    prevExternalRef.current = next;
    if (layoutWidth > 0 && diff >= 1.5) {
      Animated.timing(animatedValue, {
        toValue: next,
        duration: Math.min(280, Math.max(140, Math.round(diff * 3.2))),
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }).start();
    } else {
      animatedValue.setValue(next);
      lastDisplayRef.current = next;
      setDisplayValue(next);
    }
  }, [value, layoutWidth, animatedValue]);

  const panResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_, gestureState) => Math.abs(gestureState.dx) > 2,
    onPanResponderGrant: (evt) => {
      useCelestialStore.getState().setGestureBlocked(true);
      isDraggingRef.current = true;
      hasMovedRef.current = false;
      setIsDragging(true);
      onGrantRef.current?.();
      if (layoutWidth === 0) return;

      measureLeft();
      const usableWidth = Math.max(1, layoutWidth - PAD * 2);
      const relativeX = evt.nativeEvent.pageX - leftRef.current - PAD;
      const p = Math.max(0, Math.min(100, (relativeX / usableWidth) * 100));

      dragStartValue.current = p;
      dragStartPageX.current = evt.nativeEvent.pageX;
      // 탭으로 점프할 때는 온오프 지터처럼 도트가 좌르르 차오르도록 짧은 애니메이션 재생
      const dist = Math.abs(p - lastDisplayRef.current);
      if (dist >= 4) {
        Animated.timing(animatedValue, {
          toValue: p,
          duration: Math.min(240, Math.max(110, Math.round(dist * 2.4))),
          easing: Easing.out(Easing.cubic),
          useNativeDriver: false,
        }).start();
      } else {
        animatedValue.setValue(p);
      }
      onChangeRef.current(p);
    },
    onPanResponderMove: (_evt, gestureState) => {
      if (layoutWidth === 0) return;
      if (!hasMovedRef.current && Math.abs(gestureState.dx) > 2) {
        hasMovedRef.current = true;
        animatedValue.stopAnimation();
      }
      const usableWidth = Math.max(1, layoutWidth - PAD * 2);
      const dp = ((gestureState.moveX - dragStartPageX.current) / usableWidth) * 100;
      const p = Math.max(0, Math.min(100, dragStartValue.current + dp));
      animatedValue.setValue(p);
      onChangeRef.current(p);
    },
    onPanResponderRelease: () => {
      useCelestialStore.getState().setGestureBlocked(false);
      isDraggingRef.current = false;
      setIsDragging(false);
      onReleaseRef.current?.();
    },
    onPanResponderTerminate: () => {
      useCelestialStore.getState().setGestureBlocked(false);
      isDraggingRef.current = false;
      setIsDragging(false);
      onReleaseRef.current?.();
    },
  }), [layoutWidth, PAD, animatedValue]);

  const onLayout = (event: any) => {
    const { width } = event.nativeEvent.layout;
    setLayoutWidth(width);
    measureLeft();
  };

  const baseFill = fillColor || theme?.accent || color.accent;
  const resolvedFill = resolveMappedColor(displayValue, colorMap, baseFill);

  const knobPosition = animatedValue.interpolate({
    inputRange: [0, 100],
    outputRange: layoutWidth > 0 ? [PAD, layoutWidth - PAD] : [PAD, PAD],
    extrapolate: 'clamp',
  });

  // 64px 수치 칩이 슬라이더 양 끝(0%·100%)에서 좌우 박스 밖으로 잘리지 않도록 중심 좌표 클램프
  const chipMinX = layoutWidth >= 64 ? 32 : layoutWidth / 2;
  const chipMaxX = layoutWidth >= 64 ? layoutWidth - 32 : layoutWidth / 2;
  const chipPosition = animatedValue.interpolate({
    inputRange: [0, 100],
    outputRange: layoutWidth > 0 ? [chipMinX, chipMaxX] : [PAD, PAD],
    extrapolate: 'clamp',
  });

  return (
    <View
      ref={trackRef}
      testID={testID}
      style={[styles.container, thin && { height: 34, paddingHorizontal: PAD }, isDragging && styles.containerDragging]}
      onLayout={onLayout}
      {...panResponder.panHandlers}
    >
      {/* 1. Track (Bottom): Bayer 8×8 도트 지터 채움 */}
      <View
        style={[
          styles.track,
          {
            backgroundColor: trackColor || tint(color.text, 0.07),
            borderColor: tint(color.text, 0.22),
            zIndex: 1,
          },
        ]}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          if (Math.abs(width - trackBox.w) > 0.5 || Math.abs(height - trackBox.h) > 0.5) {
            setTrackBox({ w: width, h: height });
          }
        }}
      >
        <SliderDitherTrack
          value={displayValue}
          fill={resolvedFill}
          idle={color.textMute}
          w={trackBox.w}
          h={trackBox.h}
        />
      </View>

      {/* 2. Track Overlay (Markers) */}
      {trackOverlay && (
        <View style={{ ...StyleSheet.absoluteFillObject, zIndex: 10, elevation: 10, paddingHorizontal: PAD }} pointerEvents="none">
          {trackOverlay}
        </View>
      )}

      {thin ? (
        <>
          <Animated.View
            pointerEvents="none"
            style={[
              styles.marker,
              {
                left: knobPosition,
                borderColor: color.text,
                backgroundColor: knobColor || resolvedFill,
                zIndex: 100,
                elevation: 100,
              },
            ]}
          />
          {children ? (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.chip,
                {
                  left: chipPosition,
                  borderColor: color.text,
                  backgroundColor: color.panel,
                  opacity: chipAnim,
                  transform: [
                    { translateY: chipAnim.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) },
                    { scale: chipAnim.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }) },
                  ],
                  zIndex: 120,
                  elevation: 120,
                },
              ]}
            >
              <View style={[styles.knobCore, { backgroundColor: color.panel }]}>{children}</View>
            </Animated.View>
          ) : null}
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
            },
          ]}
        >
          <View style={[styles.knobCore, { backgroundColor: knobColor || color.text }]}>{children}</View>
        </Animated.View>
      )}
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  container: { height: 44, justifyContent: 'center', width: '100%', paddingHorizontal: 27, overflow: 'visible', position: 'relative' },
  containerDragging: { zIndex: 120, elevation: 120 },
  track: { height: 12, borderRadius: 0, width: '100%', position: 'relative', borderWidth: RING.thin, borderColor: color.text, overflow: 'hidden' },
  knob: {
    position: 'absolute',
    top: -14,
    width: 62,
    height: 36,
    borderRadius: 0,
    marginLeft: -31,
    borderWidth: RING.mid,
    padding: RING.gap,
  },
  marker: { position: 'absolute', top: 5, width: 10, height: 24, marginLeft: -5, borderRadius: 0, borderWidth: RING.thin },
  chip: { position: 'absolute', top: -34, width: 64, height: 34, marginLeft: -32, borderRadius: 0, borderWidth: RING.mid, padding: RING.gap },
  knobCore: { flex: 1, borderRadius: 0, justifyContent: 'center', alignItems: 'center' },
}));
