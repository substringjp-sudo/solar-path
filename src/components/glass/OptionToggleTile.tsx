/**
 * OptionToggleTile.tsx
 *
 * 공용 온오프(ON/OFF) 옵션 버튼 컴포넌트.
 * - OFF: 회색 반투명 바탕 + 이름 옆에 작은 아이콘 표시
 * - ON: 지정한 강조색(기본 accent)으로 배경이 채워지며, 아이콘이 오른쪽 배경 워터마크로
 *       스프링 애니메이션과 함께 확대·회전 배치되고 글자가 대비색으로 전환됨
 * - 선택적으로 하단 확장 영역(children)과 정보 버튼(onInfo), 부제목(subtitle)을 지원합니다.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle, Platform } from 'react-native';
import { Info, type LucideIcon } from '../ui/icons';
import { radius, tint } from '../../theme/tokens';
import { RING } from '../../theme/glassTokens';
import { PressScale } from '../ui';
import { makeStyles, useThemeColors } from '../../theme/useTheme';
import { TileDitherFill, WatermarkDither } from './TileDitherFill';
import { ChamferBorder } from './ChamferBorder';
import { PixelIcon, pixelKindFor, type PixelKind } from './pixelIcons';

export interface ToneInk {
  text: string;
  subText: string;
  watermark: string;
  divider: string;
  innerBg: string;
  btnBg: string;
  btnText: string;
  sliderFill: string;
  sliderKnob: string;
}

/** 배경색(hex)의 밝기에 맞춰 글자·워터마크·내부 컨트롤 대비색을 결정합니다. */
export function toneContrast(hex: string): ToneInk {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum > 0.42) {
    return {
      text: '#0B1220',
      subText: 'rgba(11, 18, 32, 0.72)',
      watermark: lum > 0.72 ? 'rgba(11, 18, 32, 0.14)' : 'rgba(255, 255, 255, 0.34)',
      divider: 'rgba(11, 18, 32, 0.14)',
      innerBg: 'rgba(11, 18, 32, 0.10)',
      btnBg: '#0B1220',
      btnText: '#F8FAFC',
      sliderFill: '#0B1220',
      sliderKnob: '#0B1220',
    };
  }
  return {
    text: '#F8FAFC',
    subText: 'rgba(248, 250, 252, 0.78)',
    watermark: 'rgba(255, 255, 255, 0.26)',
    divider: 'rgba(255, 255, 255, 0.20)',
    innerBg: 'rgba(0, 0, 0, 0.18)',
    btnBg: '#F8FAFC',
    btnText: '#0B1220',
    sliderFill: '#F8FAFC',
    sliderKnob: '#F8FAFC',
  };
}

export interface OptionToggleTileProps {
  /** 옵션 이름 */
  label: string;
  /** 옵션 아이콘 (OFF 시 이름 옆, ON 시 배경 워터마크로 자동 전환) */
  Icon: LucideIcon;
  /** 켜짐/꺼짐 상태 */
  active: boolean;
  /** 토글 콜백 */
  onPress: () => void;
  /** 배경 워터마크로 쓸 도트 룩 아이콘(생략하면 Icon 에 맞는 것을 자동 선택, 없으면 Icon 을 디더로 깎아 그림). */
  pixel?: PixelKind;
  /** ON 상태 배경색 (hex). 생략 시 테마 기본 강조색(accent)을 사용합니다. */
  tone?: string;
  /** 이름 아래 보조 설명 (선택) */
  subtitle?: string;
  /** 2열 그리드 안에서 한 줄 전체 너비를 차지할지 여부 */
  fullWidth?: boolean;
  /** 우측 정보(i) 버튼 콜백 (선택) */
  onInfo?: () => void;
  /** ON 상태에서 타일 안쪽으로 부드럽게 펼쳐지는 추가 컨트롤 (선택) */
  children?: React.ReactNode;
  /** 애니메이션 길이 배율(기본 1). 1보다 크면 더 여유 있게 전환합니다. */
  durationScale?: number;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

export const OptionToggleTile: React.FC<OptionToggleTileProps> = ({
  label,
  Icon,
  pixel,
  active,
  onPress,
  tone,
  subtitle,
  fullWidth = false,
  onInfo,
  children,
  durationScale = 1,
  testID,
  style,
}) => {
  const DARK = useThemeColors();
  const styles = useStyles();
  const activeTone = tone ?? DARK.accent;
  const toneInk = toneContrast(activeTone);
  const pixelKind = pixel ?? pixelKindFor(Icon);

  const sel = useRef(new Animated.Value(active ? 1 : 0)).current;
  const pop = useRef(new Animated.Value(active ? 1 : 0)).current;
  const press = useRef(new Animated.Value(0)).current;
  const hasBody = !!children;
  const [bodyH, setBodyH] = useState(0);
  const [bodyMounted, setBodyMounted] = useState(active && hasBody);
  const [box, setBox] = useState({ w: 0, h: 0 });

  useEffect(() => {
    if (active && hasBody) setBodyMounted(true);
    const scale = durationScale > 0 ? durationScale : 1;
    Animated.timing(sel, {
      toValue: active ? 1 : 0,
      duration: Math.round((active ? 520 : 400) * scale),
      easing: active ? Easing.out(Easing.cubic) : Easing.inOut(Easing.cubic),
      useNativeDriver: false,
    }).start(({ finished }) => {
      if (finished && !active) setBodyMounted(false);
    });
    if (active) {
      Animated.spring(pop, { toValue: 1, friction: 7, tension: Math.round(38 / scale), useNativeDriver: Platform.OS !== 'web' }).start();
    } else {
      Animated.timing(pop, { toValue: 0, duration: Math.round(340 * scale), easing: Easing.inOut(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start();
    }
  }, [active, hasBody, durationScale, sel, pop]);

  const onPressIn = () => Animated.spring(press, { toValue: 1, friction: 7, tension: 160, useNativeDriver: Platform.OS !== 'web' }).start();
  const onPressOut = () => Animated.spring(press, { toValue: 0, friction: 5, tension: 120, useNativeDriver: Platform.OS !== 'web' }).start();

  const off = sel.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
  const offX = sel.interpolate({ inputRange: [0, 1], outputRange: [0, -10] });
  const onX = sel.interpolate({ inputRange: [0, 1], outputRange: [10, 0] });
  const bodyHeight = sel.interpolate({ inputRange: [0, 1], outputRange: [0, bodyH] });
  const markScale = pop.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] });
  const markX = pop.interpolate({ inputRange: [0, 1], outputRange: [-90, 0] });
  const markY = pop.interpolate({ inputRange: [0, 1], outputRange: [16, 0] });
  const markRot = pop.interpolate({ inputRange: [0, 1], outputRange: ['-24deg', '0deg'] });
  const markOpacity = pop.interpolate({ inputRange: [0, 0.35, 1], outputRange: [0, 0.6, 1], extrapolate: 'clamp' });
  const tileScale = press.interpolate({ inputRange: [0, 1], outputRange: [1, 0.965] });

  return (
    <Animated.View style={[styles.tileOuter, fullWidth && styles.tileFullWidth, { transform: [{ scale: tileScale }] }, style]}>
      <View
        style={[
          styles.tileRing,
          {
            backgroundColor: 'transparent',
          },
        ]}
      >
        <ChamferBorder cut={5} strokeWidth={0} color="transparent" fill={DARK.panel} />
        <View
          style={styles.tileCore}
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            if (Math.abs(width - box.w) > 0.5 || Math.abs(height - box.h) > 0.5) setBox({ w: width, h: height });
          }}
        >
          {/* 도트 룩: 꺼짐 = 성긴 대기 도트, 전환 = 디더로 번지며 켜짐/꺼짐, 켜짐 = 45° 모따기 단색 면 */}
          {box.w > 0 ? (
            <TileDitherFill sel={sel} tone={activeTone} idle={DARK.textMute} w={box.w} h={box.h} cut={5} />
          ) : null}
          <View pointerEvents="none" style={styles.watermarkClip}>
            <Animated.View
              pointerEvents="none"
              style={[
                styles.tileWatermark,
                { opacity: markOpacity, transform: [{ translateX: markX }, { translateY: markY }, { rotate: markRot }, { scale: markScale }] },
              ]}
            >
              {/* 도트 룩: 항목의 뜻을 16×16 칸으로 새로 그린 아이콘(없는 아이콘은 굵은 선 아이콘을 디더로 깎아 대체) */}
              {pixelKind ? (
                <PixelIcon kind={pixelKind} size={58} color={toneInk.watermark} />
              ) : (
                <View style={{ width: 58, height: 58 }}>
                  <Icon size={58} color={toneInk.watermark} strokeWidth={2.2} />
                  <WatermarkDither tone={activeTone} size={58} />
                </View>
              )}
            </Animated.View>
          </View>

          <Pressable
            testID={testID}
            onPress={onPress}
            onPressIn={onPressIn}
            onPressOut={onPressOut}
            accessibilityRole="switch"
            accessibilityState={{ checked: active }}
            accessibilityLabel={label}
            style={({ pressed }) => [styles.tileHeader, subtitle && styles.tileHeaderTall, pressed && { opacity: 0.86 }]}
          >
            <View style={styles.tileTitleSlot}>
              <Animated.View pointerEvents="none" style={[styles.tileTitleOff, { opacity: off, transform: [{ translateX: offX }] }]}>
                {pixelKind ? (
                  <PixelIcon kind={pixelKind} size={16} color={DARK.textMute} />
                ) : (
                  <Icon size={15} color={DARK.textMute} strokeWidth={RING.stroke} />
                )}
                <View style={styles.labelCol}>
                  <Text style={[styles.tileLabel, { color: DARK.textMute }]} numberOfLines={1}>
                    {label}
                  </Text>
                  {subtitle ? (
                    <Text style={[styles.tileSub, { color: DARK.textMute }]} numberOfLines={1}>
                      {subtitle}
                    </Text>
                  ) : null}
                </View>
              </Animated.View>
              <Animated.View pointerEvents="none" style={[styles.tileTitleOn, { opacity: sel, transform: [{ translateX: onX }] }]}>
                <View style={styles.labelCol}>
                  <Text style={[styles.tileLabelOn, { color: toneInk.text }]} numberOfLines={1}>
                    {label}
                  </Text>
                  {subtitle ? (
                    <Text style={[styles.tileSub, { color: toneInk.subText }]} numberOfLines={1}>
                      {subtitle}
                    </Text>
                  ) : null}
                </View>
              </Animated.View>
            </View>
            {onInfo ? (
              <PressScale
                onPress={onInfo}
                hitSlop={8}
                style={[styles.infoBtn, active && { backgroundColor: toneInk.innerBg }]}
              >
                <Info size={13} color={active ? toneInk.text : DARK.textDim} />
              </PressScale>
            ) : null}
          </Pressable>

          {bodyMounted && children ? (
            <Animated.View style={{ height: bodyH ? bodyHeight : undefined, opacity: sel, overflow: 'hidden' }}>
              <View
                onLayout={(e) => {
                  const h = Math.ceil(e.nativeEvent.layout.height);
                  if (h > 0 && Math.abs(h - bodyH) > 1) setBodyH(h);
                }}
                style={[
                  styles.tileBody,
                  { borderTopColor: toneInk.divider, backgroundColor: toneInk.innerBg },
                  bodyH ? styles.tileBodyMeasured : null,
                ]}
              >
                {children}
              </View>
            </Animated.View>
          ) : null}
        </View>
        <ChamferBorder
          cut={5}
          strokeWidth={2}
          color={active ? (toneInk.text === '#F8FAFC' ? 'rgba(255,255,255,0.65)' : 'rgba(7,10,18,0.58)') : DARK.borderStrong}
        />
      </View>
    </Animated.View>
  );
};

const useStyles = makeStyles(() => ({
  tileOuter: {
    width: '48.6%',
    flexGrow: 1,
    minWidth: 136,
  },
  tileFullWidth: {
    width: '100%',
  },
  tileRing: {
    borderRadius: 0,
    borderWidth: 0,
    overflow: 'hidden',
  },
  tileCore: {
    borderRadius: 0,
    overflow: 'hidden',
  },
  watermarkClip: {
    position: 'absolute',
    top: 2,
    bottom: 2,
    left: 2,
    right: 2,
    overflow: 'hidden',
  },
  tileWatermark: {
    position: 'absolute',
    right: -14,
    top: -8,
  },
  tileHeader: {
    minHeight: 48,
    paddingHorizontal: 13,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  tileHeaderTall: {
    minHeight: 54,
    paddingVertical: 10,
  },
  tileTitleSlot: {
    flex: 1,
    minHeight: 20,
    justifyContent: 'center',
  },
  tileTitleOff: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  tileTitleOn: {
    ...StyleSheet.absoluteFillObject,
    flexDirection: 'row',
    alignItems: 'center',
  },
  labelCol: {
    flex: 1,
    minWidth: 0,
  },
  tileLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  tileLabelOn: {
    fontSize: 13.5,
    fontWeight: '800',
    letterSpacing: -0.1,
  },
  tileSub: {
    fontSize: 10.5,
    fontWeight: '600',
    marginTop: 1,
  },
  infoBtn: {
    padding: 4,
    borderRadius: radius.pill,
    zIndex: 2,
  },
  tileBodyMeasured: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
  },
  tileBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
}));
