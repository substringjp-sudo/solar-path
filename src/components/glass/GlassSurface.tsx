/**
 * GlassSurface.tsx — 모따기 테두리(`ChamferBorder`)가 적용된 플랫/반투명 매트 UI 표면 컨테이너.
 */
import React from 'react';
import {
  Platform,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { GLASS } from '../../theme/glassTokens';
import { useGlassInk } from './useGlassTone';
import { ChamferBorder } from './ChamferBorder';

const TINT = `rgba(${GLASS.tintRGB.join(', ')}, ${GLASS.tintAlpha})`;

interface Props {
  style?: StyleProp<ViewStyle>;
  /** 켜진 칩: 하늘색 강조 */
  active?: boolean;
  /** 큰 시트 · 패널 · 헤더 · 모달 컨테이너 */
  blurred?: boolean;
  /**
   * 불투명 면(시트 · 모달 · 펼친 독). 뒤 화면이 전혀 비치지 않는다 — docs/wiki/ui-policy.md 「겹침 규칙」.
   * 하늘 위에 뜬 칩 · 단추처럼 뒤가 보여야 하는 것만 `solid` 없이 쓴다.
   */
  solid?: boolean;
  testID?: string;
  children?: React.ReactNode;
  pointerEvents?: 'auto' | 'none' | 'box-none' | 'box-only';
}

export const GlassSurface: React.FC<Props> = React.memo(({
  style,
  active = false,
  blurred = false,
  solid = false,
  testID,
  children,
  pointerEvents,
}) => {
  const ink = useGlassInk();
  const isLight = ink.scheme === 'light';

  if (blurred) {
    const chamferStroke = isLight ? 'rgba(15, 23, 42, 0.28)' : 'rgba(241, 245, 249, 0.28)';

    return (
      <View
        testID={testID}
        pointerEvents={pointerEvents}
        style={[
          styles.base,
          { backgroundColor: solid ? ink.sheetBg : ink.frostFallbackBg },
          style,
        ]}
      >
        {active ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: TINT }]} /> : null}
        {children}
        <ChamferBorder cut={6} strokeWidth={2} color={chamferStroke} />
      </View>
    );
  }

  const flatChamferStroke = active
    ? ink.activeBorder
    : isLight
      ? 'rgba(15, 23, 42, 0.28)'
      : 'rgba(241, 245, 249, 0.24)';

  return (
    <View
      testID={testID}
      pointerEvents={pointerEvents}
      style={[styles.base, { backgroundColor: active ? ink.activeBg : ink.flatGlassBg }, style]}
    >
      {children}
      <ChamferBorder cut={4} strokeWidth={1.5} color={flatChamferStroke} />
    </View>
  );
});

const styles = StyleSheet.create({
  base: {
    overflow: 'hidden',
    borderRadius: 0,
    borderWidth: 0,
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
