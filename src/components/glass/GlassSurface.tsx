/**
 * GlassSurface.tsx — 반투명 플랫 매테리얼(칩 · 버튼 · 상단 알약) + 하드웨어 프로스트 블러(펼쳐지는 큰 시트/패널/모달).
 *
 * 디자인 및 광원 연동 구조:
 * 1. 실시간 광원 연동(`glassLightingStore`): 3D 장면의 태양(강한 단일 점광원) · 달(은은한 점광원) ·
 *    도시빛(하단·좌·우 다면 광원)의 방향·색온도·세기를 받아 유리 반사를 동적으로 계산합니다.
 * 2. 큰 패널/시트(`blurred={true}`):
 *    - 네이티브(iOS/Android, 고/중 화질): `GlassSkiaOverlay`(SkSL SDF 베벨 셰이더)로
 *      둥근 테두리 법선 기반 Fresnel + 스펙큘러 + 다면 도시 반사를 픽셀 단위로 렌더링합니다.
 *    - 웹 또는 Skia 미지원 환경: 동적 SVG(`GlassDynamicSvgOverlay` — 가변 RadialGradient + 4면 베벨 림)로 폴백합니다.
 * 3. 작은 칩/버튼/알약(`blurred={false}`): 개별 Canvas/BlurView 없이
 *    실시간 4면 베벨 테두리 색 + 방향성 스펙큘러 림을 적용해 60fps 반응성을 유지합니다.
 */
import React, { useCallback, useId, useMemo, useState } from 'react';
import {
  Platform,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';
import { GLASS, glassFill } from '../../theme/glassTokens';
import { TOUCH } from '../../theme/tokens';
import { useCelestialStore } from '../../store/useCelestialStore';
import { useGlassInk } from './useGlassTone';
import { useGlassLighting, type GlassLightingState } from './glassLightingStore';
import { GlassSkiaOverlay, isSkiaGlassAvailable } from './GlassSkiaOverlay';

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

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const toHex255 = (v: number): number => Math.round(clamp(v, 0, 1) * 255);
const rgbStr = (r: number, g: number, b: number): string =>
  `rgb(${toHex255(r)}, ${toHex255(g)}, ${toHex255(b)})`;
const rgbaStr = (r: number, g: number, b: number, a: number): string =>
  `rgba(${toHex255(r)}, ${toHex255(g)}, ${toHex255(b)}, ${clamp(a, 0, 1).toFixed(3)})`;

interface FourEdgeRims {
  top: string;
  bottom: string;
  left: string;
  right: string;
  topHex: string;
  topAlpha: number;
  bottomHex: string;
  bottomAlpha: number;
  leftHex: string;
  leftAlpha: number;
  rightHex: string;
  rightAlpha: number;
}

/**
 * 태양(강한 단일 점광원) · 달(은은한 점광원) · 도시빛(하단·좌·우 다면 광원)의 방향과 세기를 합산해
 * 상·하·좌·우 4개 유리 베벨 림의 색과 투명도를 계산합니다.
 */
function computeFourEdgeRims(lighting: GlassLightingState, isLight: boolean): FourEdgeRims {
  const baseA = isLight ? 0.24 : 0.08;
  const gain = isLight ? 1.25 : 1.0;

  const evalEdge = (nx: number, ny: number, isBottom: boolean, isSide: boolean) => {
    let r = lighting.ambient.r * baseA;
    let g = lighting.ambient.g * baseA;
    let b = lighting.ambient.b * baseA;
    let a = baseA;

    // 1) 태양: 방향 일치도가 높을수록 날카롭게 집중
    const sunDot = Math.max(0, nx * lighting.sun.dirX + ny * lighting.sun.dirY);
    const sunPow = 1.6 + lighting.sun.sharpness * 1.8;
    const sunW = lighting.sun.intensity * Math.pow(sunDot, sunPow) * 0.54 * gain;
    if (sunW > 0.002) {
      r += lighting.sun.r * sunW;
      g += lighting.sun.g * sunW;
      b += lighting.sun.b * sunW;
      a += sunW;
    }

    // 2) 달: 부드럽고 은은한 청백 림
    const moonDot = Math.max(0, nx * lighting.moon.dirX + ny * lighting.moon.dirY);
    const moonW = lighting.moon.intensity * Math.pow(moonDot, 1.5) * 0.28 * gain;
    if (moonW > 0.002) {
      r += lighting.moon.r * moonW;
      g += lighting.moon.g * moonW;
      b += lighting.moon.b * moonW;
      a += moonW;
    }

    // 3) 도시빛: 하단 + 좌/우 측면 여러 면에서 함께 발광
    if (lighting.city.intensity > 0.005) {
      let cityEdge = 0;
      if (isBottom) {
        cityEdge = 0.78;
      } else if (isSide) {
        const sideBias = nx < 0
          ? clamp(0.60 - lighting.city.dirX * 0.35, 0.25, 1)
          : clamp(0.60 + lighting.city.dirX * 0.35, 0.25, 1);
        cityEdge = sideBias * (0.44 + 0.32 * lighting.city.spread);
      } else {
        // 상단에도 구름 반사(skyGlow)로 아주 약한 잔광
        cityEdge = 0.12 * lighting.city.spread;
      }
      const cityW = lighting.city.intensity * cityEdge * 0.36 * (isLight ? 0.72 : 1.0);
      if (cityW > 0.002) {
        r += lighting.city.r * cityW;
        g += lighting.city.g * cityW;
        b += lighting.city.b * cityW;
        a += cityW;
      }
    }

    const outA = clamp(a, baseA, isLight ? 0.78 : 0.62);
    const inv = a > 1e-4 ? 1 / a : 1;
    const cr = clamp(r * inv, 0, 1);
    const cg = clamp(g * inv, 0, 1);
    const cb = clamp(b * inv, 0, 1);
    return {
      rgba: rgbaStr(cr, cg, cb, outA),
      hex: rgbStr(cr, cg, cb),
      alpha: outA,
    };
  };

  const top = evalEdge(0, -1, false, false);
  const bottom = evalEdge(0, 1, true, false);
  const left = evalEdge(-1, 0, false, true);
  const right = evalEdge(1, 0, false, true);

  return {
    top: top.rgba,
    bottom: bottom.rgba,
    left: left.rgba,
    right: right.rgba,
    topHex: top.hex,
    topAlpha: top.alpha,
    bottomHex: bottom.hex,
    bottomAlpha: bottom.alpha,
    leftHex: left.hex,
    leftAlpha: left.alpha,
    rightHex: right.hex,
    rightAlpha: right.alpha,
  };
}

/**
 * 동적 SVG 유리 반사 오버레이:
 * - 태양: 광원 좌표를 따라 이동하는 집중 RadialGradient 스펙큘러
 * - 달: 넓은 은청색 RadialGradient
 * - 도시빛: 하단·좌·우 다면에서 올라오는 따뜻한 확산 그라데이션
 * - 상·하·좌·우 4면 가변 베벨 림
 */
const GlassDynamicSvgOverlay: React.FC<{
  scheme: 'dark' | 'light';
  lighting: GlassLightingState;
}> = React.memo(({ scheme, lighting }) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const isLight = scheme === 'light';
  const rims = useMemo(() => computeFourEdgeRims(lighting, isLight), [lighting, isLight]);

  const sunCx = `${Math.round(50 + lighting.sun.dirX * 38)}%`;
  const sunCy = `${Math.round(50 + lighting.sun.dirY * 42)}%`;
  const sunR = `${Math.round(66 - lighting.sun.sharpness * 26)}%`;
  const sunColor = rgbStr(lighting.sun.r, lighting.sun.g, lighting.sun.b);
  const sunPeakOp = clamp(lighting.sun.intensity * (isLight ? 0.34 : 0.20) * (0.65 + 0.35 * lighting.sun.sharpness), 0, 0.38);

  const moonCx = `${Math.round(50 + lighting.moon.dirX * 36)}%`;
  const moonCy = `${Math.round(50 + lighting.moon.dirY * 38)}%`;
  const moonColor = rgbStr(lighting.moon.r, lighting.moon.g, lighting.moon.b);
  const moonPeakOp = clamp(lighting.moon.intensity * (isLight ? 0.18 : 0.13), 0, 0.22);

  const cityColor = rgbStr(lighting.city.r, lighting.city.g, lighting.city.b);
  const cityWashOp = clamp(lighting.city.intensity * (isLight ? 0.08 : 0.14) * lighting.city.spread, 0, 0.18);
  const cityLeftOp = clamp(lighting.city.intensity * (0.55 - lighting.city.dirX * 0.30) * 0.10, 0, 0.12);
  const cityRightOp = clamp(lighting.city.intensity * (0.55 + lighting.city.dirX * 0.30) * 0.10, 0, 0.12);

  const depthId = `gd-${uid}`;
  const sunId = `gs-${uid}`;
  const moonId = `gm-${uid}`;
  const cityBotId = `gcb-${uid}`;
  const citySideId = `gcs-${uid}`;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg
        pointerEvents="none"
        width="100%"
        height="100%"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        style={StyleSheet.absoluteFill}
      >
        <Defs>
          <LinearGradient id={depthId} x1="0" y1="0" x2="0.6" y2="1">
            <Stop offset="0%" stopColor={rgbStr(lighting.ambient.r, lighting.ambient.g, lighting.ambient.b)} stopOpacity={isLight ? 0.20 : 0.07} />
            <Stop offset="55%" stopColor={isLight ? '#FFFFFF' : '#94A3B8'} stopOpacity={isLight ? 0.05 : 0.02} />
            <Stop offset="100%" stopColor={isLight ? '#94A3B8' : '#020617'} stopOpacity={isLight ? 0.10 : 0.14} />
          </LinearGradient>
          {sunPeakOp > 0.008 ? (
            <RadialGradient id={sunId} cx={sunCx} cy={sunCy} r={sunR} fx={sunCx} fy={sunCy}>
              <Stop offset="0%" stopColor={sunColor} stopOpacity={sunPeakOp} />
              <Stop offset="45%" stopColor={sunColor} stopOpacity={sunPeakOp * 0.36} />
              <Stop offset="100%" stopColor={sunColor} stopOpacity={0} />
            </RadialGradient>
          ) : null}
          {moonPeakOp > 0.008 ? (
            <RadialGradient id={moonId} cx={moonCx} cy={moonCy} r="68%" fx={moonCx} fy={moonCy}>
              <Stop offset="0%" stopColor={moonColor} stopOpacity={moonPeakOp} />
              <Stop offset="55%" stopColor={moonColor} stopOpacity={moonPeakOp * 0.32} />
              <Stop offset="100%" stopColor={moonColor} stopOpacity={0} />
            </RadialGradient>
          ) : null}
          {cityWashOp > 0.008 ? (
            <>
              <LinearGradient id={cityBotId} x1="0" y1="1" x2="0" y2="0.18">
                <Stop offset="0%" stopColor={cityColor} stopOpacity={cityWashOp} />
                <Stop offset="55%" stopColor={cityColor} stopOpacity={cityWashOp * 0.28} />
                <Stop offset="100%" stopColor={cityColor} stopOpacity={0} />
              </LinearGradient>
              <LinearGradient id={citySideId} x1="0" y1="0.65" x2="1" y2="0.65">
                <Stop offset="0%" stopColor={cityColor} stopOpacity={cityLeftOp} />
                <Stop offset="35%" stopColor={cityColor} stopOpacity={0} />
                <Stop offset="65%" stopColor={cityColor} stopOpacity={0} />
                <Stop offset="100%" stopColor={cityColor} stopOpacity={cityRightOp} />
              </LinearGradient>
            </>
          ) : null}
        </Defs>

        <Rect x="0" y="0" width="100" height="100" fill={`url(#${depthId})`} />
        {sunPeakOp > 0.008 ? <Rect x="0" y="0" width="100" height="100" fill={`url(#${sunId})`} /> : null}
        {moonPeakOp > 0.008 ? <Rect x="0" y="0" width="100" height="100" fill={`url(#${moonId})`} /> : null}
        {cityWashOp > 0.008 ? (
          <>
            <Rect x="0" y="0" width="100" height="100" fill={`url(#${cityBotId})`} />
            <Rect x="0" y="0" width="100" height="100" fill={`url(#${citySideId})`} />
          </>
        ) : null}

        {/* 4면 베벨 림 (상·하·좌·우) */}
        <Rect x="0" y="0" width="100" height="1.4" fill={rims.topHex} fillOpacity={rims.topAlpha * 0.9} />
        <Rect x="0" y="98.6" width="100" height="1.4" fill={rims.bottomHex} fillOpacity={rims.bottomAlpha * 0.85} />
        <Rect x="0" y="0" width="1.2" height="100" fill={rims.leftHex} fillOpacity={rims.leftAlpha * 0.8} />
        <Rect x="98.8" y="0" width="1.2" height="100" fill={rims.rightHex} fillOpacity={rims.rightAlpha * 0.8} />
      </Svg>
    </View>
  );
});

interface Props {
  style?: StyleProp<ViewStyle>;
  /** 켜진 칩: 하늘색 매테리얼 강조 */
  active?: boolean;
  /** 큰 시트 · 패널 · 헤더 · 모달 컨테이너에 하드웨어 프로스트 블러 + Skia 물리 베벨 적용 */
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
  const isLight = ink.scheme === 'light';
  const dynamicEnabled = graphicsQuality !== 'low';
  const lighting = useGlassLighting(dynamicEnabled);

  const [layoutSize, setLayoutSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const useSkiaBevel = blurred && dynamicEnabled && Platform.OS !== 'web' && isSkiaGlassAvailable();

  const handleLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setLayoutSize((prev) =>
      Math.abs(prev.w - width) > 1 || Math.abs(prev.h - height) > 1
        ? { w: width, h: height }
        : prev,
    );
  }, []);

  const resolvedRadius = useMemo(() => {
    const flat = StyleSheet.flatten(style);
    return typeof flat?.borderRadius === 'number' ? flat.borderRadius : TOUCH / 2;
  }, [style]);

  const rims = useMemo(
    () => (dynamicEnabled ? computeFourEdgeRims(lighting, isLight) : null),
    [dynamicEnabled, lighting, isLight],
  );

  if (Platform.OS === 'web') {
    const webBlur: any = {
      backdropFilter: `blur(${GLASS.blurPx}px) saturate(${GLASS.saturate * 100}%)`,
      WebkitBackdropFilter: `blur(${GLASS.blurPx}px) saturate(${GLASS.saturate * 100}%)`,
    };
    const sunX = Math.round(50 + lighting.sun.dirX * 38);
    const sunY = Math.round(50 + lighting.sun.dirY * 42);
    const sunRad = Math.round(68 - lighting.sun.sharpness * 26);
    const sunOp = clamp(lighting.sun.intensity * (isLight ? 0.32 : 0.20), 0, 0.36);
    const moonX = Math.round(50 + lighting.moon.dirX * 36);
    const moonY = Math.round(50 + lighting.moon.dirY * 38);
    const moonOp = clamp(lighting.moon.intensity * (isLight ? 0.16 : 0.12), 0, 0.20);
    const cityOp = clamp(lighting.city.intensity * (isLight ? 0.08 : 0.14) * lighting.city.spread, 0, 0.18);

    const layers: string[] = [];
    if (sunOp > 0.008) {
      layers.push(
        `radial-gradient(circle at ${sunX}% ${sunY}%, ${rgbaStr(lighting.sun.r, lighting.sun.g, lighting.sun.b, sunOp)} 0%, rgba(255,255,255,0) ${sunRad}%)`,
      );
    }
    if (moonOp > 0.008) {
      layers.push(
        `radial-gradient(circle at ${moonX}% ${moonY}%, ${rgbaStr(lighting.moon.r, lighting.moon.g, lighting.moon.b, moonOp)} 0%, rgba(255,255,255,0) 68%)`,
      );
    }
    if (cityOp > 0.008) {
      layers.push(
        `linear-gradient(0deg, ${rgbaStr(lighting.city.r, lighting.city.g, lighting.city.b, cityOp)} 0%, rgba(255,255,255,0) 62%)`,
      );
    }
    layers.push(
      isLight
        ? 'linear-gradient(135deg, rgba(255,255,255,0.22) 0%, rgba(255,255,255,0.06) 45%, rgba(148,163,184,0.12) 100%)'
        : 'linear-gradient(135deg, rgba(255,255,255,0.09) 0%, rgba(203,213,225,0.02) 45%, rgba(2,6,23,0.16) 100%)',
    );
    const webSheen: any = { backgroundImage: layers.join(', ') };
    const webRimStyle: ViewStyle | undefined = rims
      ? {
          borderWidth: StyleSheet.hairlineWidth,
          borderTopColor: rims.top,
          borderBottomColor: rims.bottom,
          borderLeftColor: rims.left,
          borderRightColor: rims.right,
        }
      : undefined;

    return (
      <View testID={testID} pointerEvents={pointerEvents} style={[styles.base, webBlur, webRimStyle, style]}>
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: glassFill(true) }]} />
        {blurred ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, webSheen]} /> : null}
        {active ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: TINT }]} /> : null}
        {children}
      </View>
    );
  }

  // 큰 패널/시트/헤더/모달:
  // - iOS: UIVisualEffectView가 Metal/GLView 위에서도 실제 배경 블러를 합성하므로 네이티브 BlurView 사용.
  // - Android: expo-blur(dimezisBlurView)가 GLView 위에서 불투명하게 막히는 문제를 피해 반투명 매트 사용.
  // - 공통(고/중 화질): Skia RuntimeEffect(SkSL SDF 베벨 셰이더)로 태양·달·도시빛 물리 반사 오버레이 합성,
  //   레이아웃 측정 전이거나 Skia 불가 시 동적 SVG + 4면 베벨 림으로 폴백.
  if (blurred) {
    const useLiveBlur = Platform.OS === 'ios' && Boolean(BlurViewImpl) && dynamicEnabled && !blurPaused;
    const intensity = blurIntensity ?? DEFAULT_BLUR_INTENSITY;
    const topSheen = isLight ? 'rgba(255, 255, 255, 0.55)' : 'rgba(255, 255, 255, 0.22)';
    const rimStyle: ViewStyle = rims
      ? {
          borderTopColor: rims.top,
          borderBottomColor: rims.bottom,
          borderLeftColor: rims.left,
          borderRightColor: rims.right,
        }
      : { borderColor: isLight ? 'rgba(255, 255, 255, 0.44)' : 'rgba(255, 255, 255, 0.13)' };

    return (
      <View
        testID={testID}
        pointerEvents={pointerEvents}
        onLayout={useSkiaBevel ? handleLayout : undefined}
        style={[
          styles.frostBase,
          { backgroundColor: useLiveBlur ? 'transparent' : ink.frostFallbackBg },
          rimStyle,
          style,
        ]}
      >
        {useLiveBlur && BlurViewImpl ? (
          <BlurViewImpl
            pointerEvents="none"
            tint={isLight ? 'systemUltraThinMaterialLight' : 'systemUltraThinMaterialDark'}
            intensity={intensity}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        {useLiveBlur ? (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: ink.frostTintBg }]} />
        ) : null}
        {dynamicEnabled ? (
          useSkiaBevel && layoutSize.w >= 4 && layoutSize.h >= 4 ? (
            <GlassSkiaOverlay
              width={layoutSize.w}
              height={layoutSize.h}
              borderRadius={resolvedRadius}
              scheme={ink.scheme}
              lighting={lighting}
            />
          ) : (
            <GlassDynamicSvgOverlay scheme={ink.scheme} lighting={lighting} />
          )
        ) : (
          <View pointerEvents="none" style={[styles.topSheen, { backgroundColor: topSheen }]} />
        )}
        {active ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: TINT }]} /> : null}
        {children}
      </View>
    );
  }

  // 기본(칩 · 버튼 · 알약): 개별 Canvas/BlurView 없이 실시간 4면 베벨 림 + 방향성 하이라이트로 60fps 유지
  const flatRimStyle: ViewStyle = active
    ? { backgroundColor: ink.activeBg, borderColor: ink.activeBorder }
    : rims
      ? {
          backgroundColor: ink.flatGlassBg,
          borderTopColor: rims.top,
          borderBottomColor: rims.bottom,
          borderLeftColor: rims.left,
          borderRightColor: rims.right,
        }
      : {
          backgroundColor: ink.flatGlassBg,
          borderColor: isLight ? 'rgba(255, 255, 255, 0.42)' : 'rgba(255, 255, 255, 0.14)',
        };
  const flatTopSheen = rims
    ? rims.top
    : isLight
      ? 'rgba(255, 255, 255, 0.52)'
      : 'rgba(255, 255, 255, 0.16)';
  const showCityBottomRim = Boolean(rims && lighting.city.intensity > 0.08);

  return (
    <View
      testID={testID}
      pointerEvents={pointerEvents}
      style={[styles.flatBase, flatRimStyle, style]}
    >
      <View pointerEvents="none" style={[styles.topSheen, { backgroundColor: flatTopSheen }]} />
      {showCityBottomRim && rims ? (
        <View pointerEvents="none" style={[styles.bottomSheen, { backgroundColor: rims.bottom }]} />
      ) : null}
      {children}
    </View>
  );
});

const styles = StyleSheet.create({
  base: { overflow: 'hidden', borderWidth: 0, borderRadius: TOUCH / 2 },
  flatBase: {
    overflow: 'hidden',
    borderRadius: TOUCH / 2,
    borderWidth: StyleSheet.hairlineWidth,
  },
  frostBase: {
    overflow: 'hidden',
    borderRadius: TOUCH / 2,
    borderWidth: StyleSheet.hairlineWidth,
  },
  topSheen: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
  },
  bottomSheen: {
    position: 'absolute',
    bottom: 0,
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
