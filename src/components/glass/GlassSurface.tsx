/**
 * GlassSurface.tsx — 반투명 플랫 매테리얼(칩 · 버튼 · 상단 알약) + 하드웨어 프로스트 블러(펼쳐지는 큰 시트/패널/모달).
 *
 * 디자인 및 성능 구조:
 * 1. 기본(`blurred={false}`): 작은 칩 · 아이콘 버튼 · 알약은 개별 BlurView 없이
 *    단일 View 의 반투명 글래스 매트(`ink.flatGlassBg`)와 미세한 테두리·상단 하이라이트만 그려
 *    오버드로우 없이 60fps 반응성을 유지합니다.
 * 2. 큰 패널/시트(`blurred={true}`): 펼쳐지는 하단 시트, 팝오버, 모달 컨테이너에
 *    iOS에서는 네이티브 `expo-blur` + 프로스트 틴트, Android에서는 `GLView(TextureView)` 위에서
 *    `dimezisBlurView`가 불투명하게 막히는 문제를 피해 반투명 글래스 매트(`ink.frostFallbackBg`) +
 *    상단 스펙큘러 하이라이트를 적용합니다.
 * 3. 웹 하네스(`Platform.OS === 'web'`)에서는 기존 CSS `backdrop-filter`와 픽셀 검증 호환을 그대로 유지합니다.
 */
import React from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { GLASS, glassFill } from '../../theme/glassTokens';
import { TOUCH } from '../../theme/tokens';
import { useCelestialStore } from '../../store/useCelestialStore';
import { useGlassInk } from './useGlassTone';

let BlurViewImpl: React.ComponentType<any> | null = null;
if (Platform.OS === 'ios') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    BlurViewImpl = require('expo-blur').BlurView ?? null;
  } catch {
    BlurViewImpl = null;
  }
}

const TINT = `rgba(${GLASS.tintRGB.join(', ')}, ${GLASS.tintAlpha})`;
const DEFAULT_BLUR_INTENSITY = 68;

interface Props {
  style?: StyleProp<ViewStyle>;
  /** 켜진 칩: 하늘색 매테리얼 강조 */
  active?: boolean;
  /** 큰 시트 · 패널 · 헤더 · 모달 컨테이너에 하드웨어 프로스트 블러 적용 */
  blurred?: boolean;
  /** 드래그 · 스크롤 중 일시적으로 실시간 블러를 멈추고 반투명 매트로 폴백 */
  blurPaused?: boolean;
  /** 네이티브 블러 강도 오버라이드 */
  blurIntensity?: number;
  testID?: string;
  children?: React.ReactNode;
  pointerEvents?: 'auto' | 'none' | 'box-none' | 'box-only';
}

export const GlassSurface: React.FC<Props> = React.memo(({
  style,
  active = false,
  blurred = false,
  blurPaused = false,
  blurIntensity,
  testID,
  children,
  pointerEvents,
}) => {
  const ink = useGlassInk();
  const graphicsQuality = useCelestialStore((st) => st.graphicsQuality);

  if (Platform.OS === 'web') {
    const webBlur: any = {
      backdropFilter: `blur(${GLASS.blurPx}px) saturate(${GLASS.saturate * 100}%)`,
      WebkitBackdropFilter: `blur(${GLASS.blurPx}px) saturate(${GLASS.saturate * 100}%)`,
    };
    return (
      <View testID={testID} pointerEvents={pointerEvents} style={[styles.base, webBlur, style]}>
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: glassFill(true) }]} />
        {active ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: TINT }]} /> : null}
        {children}
      </View>
    );
  }

  // 큰 패널/시트/헤더/모달:
  // - iOS: UIVisualEffectView가 Metal/GLView 위에서도 실제 배경 블러를 합성하므로 네이티브 BlurView 사용.
  // - Android: expo-blur(dimezisBlurView)는 View.draw(canvas) 기반이라 OpenGL ES TextureView(GLView)의
  //   픽셀을 캡처하지 못하고 불투명한 decorView.background만 블러해 패널이 불투명하게 막혀 버립니다.
  //   따라서 Android에서는 dimezisBlurView를 올리지 않고 반투명 글래스 매트(frostFallbackBg) +
  //   상단 스펙큘러 하이라이트로 크기 변경/고정 상태 모두 일관된 반투명 유리를 유지합니다.
  if (blurred) {
    const useLiveBlur = Platform.OS === 'ios' && Boolean(BlurViewImpl) && graphicsQuality !== 'low' && !blurPaused;
    const intensity = blurIntensity ?? DEFAULT_BLUR_INTENSITY;
    const topSheen = ink.scheme === 'light' ? 'rgba(255, 255, 255, 0.42)' : GLASS.highlight;
    return (
      <View
        testID={testID}
        pointerEvents={pointerEvents}
        style={[
          styles.frostBase,
          { backgroundColor: useLiveBlur ? 'transparent' : ink.frostFallbackBg },
          style,
        ]}
      >
        {useLiveBlur && BlurViewImpl ? (
          <BlurViewImpl
            pointerEvents="none"
            tint={ink.scheme === 'light' ? 'systemUltraThinMaterialLight' : 'systemUltraThinMaterialDark'}
            intensity={intensity}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        {useLiveBlur ? (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: ink.frostTintBg }]} />
        ) : null}
        <View pointerEvents="none" style={[styles.topSheen, { backgroundColor: topSheen }]} />
        {active ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: TINT }]} /> : null}
        {children}
      </View>
    );
  }

  // 기본(칩 · 버튼 · 알약): 테두리 없는 가벼운 반투명 글래스 매트
  return (
    <View
      testID={testID}
      pointerEvents={pointerEvents}
      style={[
        styles.flatBase,
        active
          ? { backgroundColor: ink.activeBg }
          : { backgroundColor: ink.flatGlassBg },
        style,
      ]}
    >
      {children}
    </View>
  );
});

const styles = StyleSheet.create({
  base: { overflow: 'hidden', borderWidth: 0, borderRadius: TOUCH / 2 },
  flatBase: {
    overflow: 'hidden',
    borderRadius: TOUCH / 2,
    borderWidth: 0,
  },
  frostBase: {
    overflow: 'hidden',
    borderRadius: TOUCH / 2,
    borderWidth: 0,
  },
  topSheen: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
  },
});

/**
 * 글자 그림자(글자 색은 `TEXT`).
 * 네이티브에서는 칩·눈금마다 텍스트 그림자 래스터라이징이 걸리는 것을 막기 위해 빈 객체로 둡니다.
 */
export const glassTextShadow = (Platform.OS === 'web'
  ? {
      textShadowColor: GLASS.textShadow.color,
      textShadowOffset: { width: GLASS.textShadow.x, height: GLASS.textShadow.y },
      textShadowRadius: GLASS.textShadow.blur,
    }
  : {}) as {
  readonly textShadowColor?: string;
  readonly textShadowOffset?: { readonly width: number; readonly height: number };
  readonly textShadowRadius?: number;
};
