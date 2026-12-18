/**
 * StartupLoadingOverlay.tsx — 앱 시작 시 노출되는 도트·지터 스타일 로딩 화면.
 *
 * - 배경 노을 사진의 본래 색감과 밝기를 살린 채 Skia RuntimeEffect(SkSL)로
 *   섬세한 셀 지터(spatial jitter) + Bayer 4×4 디더링을 적용합니다.
 * - 전체를 검게 누르는 대신 상단 타이틀과 하단 상태 카드가 놓이는 가장자리에만
 *   부드러운 박명(twilight) 그라데이션을 깔아 노을 분위기와 글자 가독성을 함께 지킵니다.
 * - Skia 이미지가 디코딩되기 전 첫 프레임(및 웹)에도 동일한 밝기의 사진 + SVG 그라데이션으로 이어집니다.
 */
import React, { useMemo } from 'react';
import {
  Animated,
  Dimensions,
  Image,
  Platform,
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Text,
  View,
  type ImageSourcePropType,
} from 'react-native';
import Svg, { Defs, LinearGradient, Pattern, Rect, Stop } from 'react-native-svg';
import { DotMatrixText } from './ui/DotMatrixText';
import { DotProgressBar } from './ui/DotProgressBar';
import { LAYER } from '../theme/layers';
import { makeStyles } from '../theme/useTheme';
import { L3 } from '../utils/ui/i18n';
import type { Language } from '../utils/ui/i18n';

export interface StartupLoadImage {
  source: ImageSourcePropType;
  location: { ko: string; en: string };
  sunX?: number;
}

/** 로딩 화면 순회용 대표 노을 사진 목록 (EXIF 제거본) */
export const STARTUP_LOAD_IMAGES: readonly StartupLoadImage[] = [
  {
    source: require('../../assets/photos_clean/20251019_174521.jpg'),
    location: { ko: '서울특별시, 대한민국', en: 'Seoul, South Korea' },
    sunX: 0.5,
  },
  {
    source: require('../../assets/photos_clean/20220130_174222.jpg'),
    location: { ko: '홍성군, 대한민국', en: 'Hongseong, South Korea' },
    sunX: 0.5,
  },
  {
    source: require('../../assets/photos_clean/20221014_174506.jpg'),
    location: { ko: '평창군 미탄면, 대한민국', en: 'Mitan, South Korea' },
    sunX: 0.5,
  },
  {
    source: require('../../assets/photos_clean/20240516_192636.jpg'),
    location: { ko: '수사미초, 일본', en: 'Susami, Japan' },
    sunX: 0.5,
  },
  {
    source: require('../../assets/photos_clean/20191209_065429.jpg'),
    location: { ko: '방콕, 태국', en: 'Bangkok, Thailand' },
    sunX: 0.5,
  },
];

let skiaMod: any = null;
let ditherEffect: any = null;
let skiaChecked = false;

const LOADING_DITHER_SKSL = `
uniform shader image;
uniform float2 uResolution;
uniform float uCell;

float hash12(float2 p) {
  float3 p3 = fract(float3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float2 hash22(float2 p) {
  float3 p3 = fract(float3(p.xyx) * float3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float bayer4(float2 p) {
  float2 c = mod(floor(p), 4.0);
  int x = int(c.x);
  int y = int(c.y);
  int idx = y * 4 + x;
  if (idx == 0) return 0.0 / 16.0;
  if (idx == 1) return 8.0 / 16.0;
  if (idx == 2) return 2.0 / 16.0;
  if (idx == 3) return 10.0 / 16.0;
  if (idx == 4) return 12.0 / 16.0;
  if (idx == 5) return 4.0 / 16.0;
  if (idx == 6) return 14.0 / 16.0;
  if (idx == 7) return 6.0 / 16.0;
  if (idx == 8) return 3.0 / 16.0;
  if (idx == 9) return 11.0 / 16.0;
  if (idx == 10) return 1.0 / 16.0;
  if (idx == 11) return 9.0 / 16.0;
  if (idx == 12) return 15.0 / 16.0;
  if (idx == 13) return 7.0 / 16.0;
  if (idx == 14) return 13.0 / 16.0;
  return 5.0 / 16.0;
}

half4 main(float2 fragCoord) {
  float cell = max(uCell, 2.0);
  float2 cellIdx = floor(fragCoord / cell);
  float2 localUv = fract(fragCoord / cell);

  // 셀 단위 공간 지터: 사진의 부드러운 색을 ForeScape 도트·입자감 있게 살짝 흩어줌
  float2 jitter = (hash22(cellIdx) - 0.5) * cell * 1.1;
  float2 samplePos = clamp((cellIdx + 0.5) * cell + jitter, float2(0.0), max(uResolution - 1.0, float2(1.0)));
  float3 src = image.eval(samplePos).rgb;

  // Bayer 4×4 + 미세 지터로 부드러운 8단계 디더링 (노을 그라데이션 손상 최소화)
  float th = mix(bayer4(cellIdx), hash12(cellIdx + 17.3), 0.30) - 0.5;
  float levels = 9.0;
  float3 dithered = clamp(floor((src + th / levels) * levels + 0.5) / levels, 0.0, 1.0);

  // 본래 노을 색감과 밝기를 그대로 유지하고 미세한 도트 격자감만 더함
  float dotEdge = step(0.08, localUv.x) * step(0.08, localUv.y);
  float3 tex = dithered * mix(0.95, 1.0, dotEdge);

  // 전체를 검게 누르지 않고, 상단 타이틀(y < 0.34)과 하단(y > 0.72)에만 옅은 박명 톤을 얹음
  float ny = fragCoord.y / max(uResolution.y, 1.0);
  float topShade = (1.0 - smoothstep(0.02, 0.36, ny)) * 0.36;
  float botShade = smoothstep(0.68, 1.0, ny) * 0.24;
  float3 twilight = float3(0.09, 0.075, 0.14);
  float3 outRgb = mix(tex, twilight, clamp(topShade + botShade, 0.0, 0.44));

  return half4(half3(outRgb), 1.0);
}
`;

function ensureSkiaDither(): {
  Canvas: any;
  Fill: any;
  Shader: any;
  ImageShader: any;
  useImage: (src: any) => any;
  effect: any;
} | null {
  if (Platform.OS === 'web') return null;
  if (!skiaChecked) {
    skiaChecked = true;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      skiaMod = require('@shopify/react-native-skia');
      if (skiaMod?.Skia?.RuntimeEffect?.Make) {
        ditherEffect = skiaMod.Skia.RuntimeEffect.Make(LOADING_DITHER_SKSL);
      }
    } catch {
      skiaMod = null;
      ditherEffect = null;
    }
  }
  if (!skiaMod?.Canvas || !skiaMod?.Fill || !skiaMod?.Shader || !skiaMod?.ImageShader || !skiaMod?.useImage || !ditherEffect) {
    return null;
  }
  return {
    Canvas: skiaMod.Canvas,
    Fill: skiaMod.Fill,
    Shader: skiaMod.Shader,
    ImageShader: skiaMod.ImageShader,
    useImage: skiaMod.useImage,
    effect: ditherEffect,
  };
}

interface SkiaDitherPhotoProps {
  source: ImageSourcePropType;
  screenWidth: number;
  screenHeight: number;
  scaledWidth: number;
  leftOffset: number;
}

interface SkiaDitherPhotoInnerProps extends SkiaDitherPhotoProps {
  skia: NonNullable<ReturnType<typeof ensureSkiaDither>>;
}

const SkiaDitherPhotoInner: React.FC<SkiaDitherPhotoInnerProps> = React.memo(({
  skia,
  source,
  screenWidth,
  screenHeight,
  scaledWidth,
  leftOffset,
}) => {
  const skImage = skia.useImage(source);
  const uniforms = useMemo(
    () => ({ uResolution: [screenWidth, screenHeight], uCell: 3.0 }),
    [screenWidth, screenHeight],
  );

  if (!skImage) return null;
  const { Canvas, Fill, Shader, ImageShader, effect } = skia;

  return (
    <Canvas pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Fill>
        <Shader source={effect} uniforms={uniforms}>
          <ImageShader
            image={skImage}
            fit="cover"
            x={leftOffset}
            y={0}
            width={scaledWidth}
            height={screenHeight}
          />
        </Shader>
      </Fill>
    </Canvas>
  );
});
SkiaDitherPhotoInner.displayName = 'SkiaDitherPhotoInner';

const SkiaDitherPhoto: React.FC<SkiaDitherPhotoProps> = React.memo((props) => {
  const skia = ensureSkiaDither();
  if (!skia) return null;
  return <SkiaDitherPhotoInner skia={skia} {...props} />;
});
SkiaDitherPhoto.displayName = 'SkiaDitherPhoto';

/** 첫 프레임(Skia 디코딩 전) 및 웹용: 노을 밝기는 살리고 상·하단만 옅게 정돈하는 베일. */
const FallbackAtmosphereVeil: React.FC = React.memo(() => (
  <Svg pointerEvents="none" style={StyleSheet.absoluteFill} width="100%" height="100%">
    <Defs>
      <LinearGradient id="sunsetEdgeScrim" x1="0" y1="0" x2="0" y2="1">
        <Stop offset="0" stopColor="#171324" stopOpacity="0.42" />
        <Stop offset="0.34" stopColor="#171324" stopOpacity="0" />
        <Stop offset="0.72" stopColor="#171324" stopOpacity="0" />
        <Stop offset="1" stopColor="#171324" stopOpacity="0.30" />
      </LinearGradient>
      <Pattern id="loadingDotGrain" width="4" height="4" patternUnits="userSpaceOnUse">
        <Rect x="0" y="0" width="1.5" height="1.5" fill="rgba(23, 19, 36, 0.12)" />
        <Rect x="2" y="2" width="1.5" height="1.5" fill="rgba(255, 245, 232, 0.05)" />
      </Pattern>
    </Defs>
    <Rect width="100%" height="100%" fill="url(#loadingDotGrain)" />
    <Rect width="100%" height="100%" fill="url(#sunsetEdgeScrim)" />
  </Svg>
));
FallbackAtmosphereVeil.displayName = 'FallbackAtmosphereVeil';

export interface StartupLoadingOverlayProps {
  image: StartupLoadImage;
  opacity: Animated.Value;
  contentFade: Animated.Value;
  progressVal: Animated.Value;
  statusLabel: string;
  language: Language;
  pointerEvents: 'auto' | 'none';
}

export const StartupLoadingOverlay: React.FC<StartupLoadingOverlayProps> = ({
  image,
  opacity,
  contentFade,
  progressVal,
  statusLabel,
  language,
  pointerEvents,
}) => {
  const styles = useStyles();
  const { width: screenWidth, height: screenHeight } = Dimensions.get('window');

  const imageAspect = 4 / 3;
  const scaledWidth = screenHeight * imageAspect;
  const sunX = image.sunX ?? 0.5;
  const sunPositionInImage = scaledWidth * sunX;
  const leftOffset = Math.max(screenWidth - scaledWidth, Math.min(0, screenWidth / 2 - sunPositionInImage));

  // 화면 폭에 맞춰 도트 타이틀·서브타이틀 크기 보정 (360dp 기기에서도 여유 있게 수납)
  // 배경은 3dp 칸 모자이크 + 디더 → 글자도 점 사이를 붙인 굵은 정사각 픽셀(gap 0)로 같은 결을 맞추고, 화면 폭 안에 자동으로 맞춥니다.
  const titleDotSize = 5.4;
  const subDotSize = 2.1;
  const grainCell = 3;   // SkiaDitherPhoto uCell 과 같은 칸 크기 — 글자도 같은 모자이크 결(지터 · 디더)로
  const textMaxW = screenWidth - 48;

  return (
    <Animated.View
      style={[
        styles.loadingContainer,
        {
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          zIndex: LAYER.startup,
          opacity,
        },
      ]}
      pointerEvents={pointerEvents}
    >
      <StatusBar translucent backgroundColor="transparent" barStyle="light-content" />

      {/* 1) 즉시 노출용 원본 노을 밝기 배경 + 가벼운 도트/상하단 그라데이션 */}
      <Image
        source={image.source}
        style={{
          position: 'absolute',
          width: scaledWidth,
          height: screenHeight,
          left: leftOffset,
          top: 0,
        }}
        resizeMode="cover"
      />
      <FallbackAtmosphereVeil />

      {/* 2) 네이티브 Skia GPU 지터 + Bayer 4×4 디더 배경 (노을 색감 유지) */}
      <SkiaDitherPhoto
        source={image.source}
        screenWidth={screenWidth}
        screenHeight={screenHeight}
        scaledWidth={scaledWidth}
        leftOffset={leftOffset}
      />

      <SafeAreaView style={styles.loadingOverlay}>
        <Animated.View style={[styles.loadingHeader, { opacity: contentFade }]}>
          <DotMatrixText
            text="ForeScape"
            dotSize={titleDotSize}
            gap={0}
            letterGapCols={1}
            maxWidth={textMaxW}
            grain={grainCell}
            color="#FBEFDD"
            glowColor="rgba(22, 16, 40, 0.62)"
          />
          <View style={styles.subtitleWrap}>
            <DotMatrixText
              text="THE SOLAR & SUNSET TRACKER"
              dotSize={subDotSize}
              gap={0}
              letterGapCols={1}
              maxWidth={textMaxW}
              grain={grainCell}
              color="#FFD9A0"
              glowColor="rgba(22, 16, 40, 0.62)"
            />
          </View>
        </Animated.View>

        <Animated.View style={[styles.loadingFooter, { opacity: contentFade }]}>
          <View style={styles.panelShadow} />
          <View style={styles.glassContainer}>
            <DotProgressBar
              animatedProgress={progressVal}
              fillColor="#FFC94D"
              trackColor="rgba(255, 240, 220, 0.20)"
              dotSize={5}
              gap={1}
              rows={2}
            />
            <Text style={styles.preloadStatusText}>{statusLabel}</Text>
            <Text style={styles.capturedText}>
              {L3(
                language,
                `${image.location.ko}에서 촬영된 노을`,
                `Sunset captured in ${image.location.en}`,
                `${image.location.en}で撮影された夕焼け`,
              )}
            </Text>
          </View>
        </Animated.View>
      </SafeAreaView>
    </Animated.View>
  );
};

const PANEL_STEP = 4;   // 카드 픽셀 그림자 비껴 찍는 폭(dp)

const useStyles = makeStyles(() => ({
  loadingContainer: {
    flex: 1,
    backgroundColor: '#171324',
  },
  loadingOverlay: {
    flex: 1,
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 64,
  },
  loadingHeader: {
    alignItems: 'center',
    marginTop: 48,
    paddingHorizontal: 20,
  },
  subtitleWrap: {
    marginTop: 14,
  },
  loadingFooter: {
    alignItems: 'center',
    width: '100%',
    paddingLeft: 36,
    paddingRight: 36 + PANEL_STEP,
    marginBottom: 40 + PANEL_STEP,
  },
  // 번지는 그림자 대신 딱딱한 픽셀 그림자(한 칸 비껴 찍은 어두운 판) + 굵은 테두리 — 배경 모자이크 · 제목 글자와 같은 결.
  panelShadow: {
    position: 'absolute',
    left: 36 + PANEL_STEP,
    right: 36,
    top: PANEL_STEP,
    bottom: -PANEL_STEP,
    backgroundColor: 'rgba(14, 10, 24, 0.62)',
  },
  glassContainer: {
    width: '100%',
    backgroundColor: 'rgba(30, 22, 48, 0.62)',
    borderRadius: 0,
    borderWidth: 2,
    borderColor: 'rgba(255, 226, 190, 0.38)',
    paddingVertical: 16,
    paddingHorizontal: 18,
    alignItems: 'center',
  },

  preloadStatusText: {
    color: '#FFF8EE',
    fontSize: 11,
    fontWeight: '700',
    marginTop: 14,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    letterSpacing: 0.5,
  },
  capturedText: {
    color: 'rgba(255, 239, 216, 0.80)',
    fontSize: 11,
    fontWeight: '500',
    marginTop: 7,
    letterSpacing: 0.4,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
}));
