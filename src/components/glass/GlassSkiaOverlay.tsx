/**
 * GlassSkiaOverlay.tsx — `@shopify/react-native-skia` RuntimeEffect(SkSL) 기반
 * 물리 베벨 유리 반사 오버레이.
 *
 * 둥근 사각형 SDF에서 테두리 곡면 법선(bevel normal)과 면 돔 법선을 계산해
 * - 태양: 강한 단일 점광원 스펙큘러 + 날카로운 방향성 베벨 림
 * - 달: 부드럽고 은은한 청백색 점광원 스펙큘러 + 얇은 림
 * - 도시빛: 하단·좌·우 여러 면에서 함께 빛나는 다면 베벨 림 + 따뜻한 확산 광택
 * 을 픽셀 단위로 합성합니다.
 */
import React, { useMemo } from 'react';
import { Platform, StyleSheet } from 'react-native';
import type { GlassLightingState } from './glassLightingStore';

let SkiaMod: any = null;
let glassBevelEffect: any = null;
let skiaChecked = false;

const GLASS_BEVEL_SKSL = `
uniform float2 uSize;
uniform float uRadius;
uniform float uIsLight;
uniform float2 uSunDir;
uniform float3 uSunColor;
uniform float uSunStrength;
uniform float uSunSharpness;
uniform float2 uMoonDir;
uniform float3 uMoonColor;
uniform float uMoonStrength;
uniform float uCityStrength;
uniform float uCityDirX;
uniform float uCitySpread;
uniform float3 uCityColor;
uniform float3 uAmbient;

float sdRoundedBox(float2 p, float2 b, float r) {
  float2 q = abs(p) - b + float2(r);
  return length(max(q, float2(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

half4 main(float2 fragCoord) {
  float2 halfSize = max(uSize * 0.5, float2(1.0));
  float r = clamp(uRadius, 0.0, min(halfSize.x, halfSize.y));
  float2 p = fragCoord - halfSize;

  float d = sdRoundedBox(p, halfSize, r);
  if (d > 0.5) {
    return half4(0.0);
  }

  // 분석적 외향 경계 법선 (수치 미분으로 둥근 모서리까지 매끄럽게 계산)
  float eps = 0.75;
  float gx = sdRoundedBox(p + float2(eps, 0.0), halfSize, r) - sdRoundedBox(p - float2(eps, 0.0), halfSize, r);
  float gy = sdRoundedBox(p + float2(0.0, eps), halfSize, r) - sdRoundedBox(p - float2(0.0, eps), halfSize, r);
  float2 edgeN = normalize(float2(gx, gy) + float2(1e-5));

  float distIn = max(0.0, -d);
  float bevelW = clamp(min(uSize.x, uSize.y) * 0.09, 3.0, 9.0);
  // 테두리 베벨 마스크(1 = 가장자리, 0 = 내부) + 1.5px 날카로운 스펙큘러 림
  float bevelT = 1.0 - smoothstep(0.0, bevelW, distIn);
  float sharpRim = 1.0 - smoothstep(0.0, 1.8, distIn);
  float innerRim = 1.0 - smoothstep(0.0, bevelW * 2.2, distIn);

  // 3D 유리 표면 법선: 내부는 아주 완만한 볼록 유리면, 가장자리는 베벨 경사
  float2 uvNorm = p / halfSize;
  float3 faceN = normalize(float3(uvNorm * 0.14, 1.0));
  float3 bevelN = normalize(float3(edgeN * 0.86, 0.51));
  float3 N = normalize(mix(faceN, bevelN, bevelT * bevelT));
  float3 V = float3(0.0, 0.0, 1.0);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

  float3 col = float3(0.0);
  float alpha = 0.0;
  float schemeGain = mix(1.0, 1.38, uIsLight);

  // 1) 태양 — 강한 단일 점광원 (집중된 스펙큘러 + 날카로운 방향성 베벨 림)
  if (uSunStrength > 0.005) {
    float3 Lsun = normalize(float3(uSunDir * 0.88, 0.48));
    float3 Hsun = normalize(Lsun + V);
    float specExp = mix(14.0, 56.0, uSunSharpness);
    float sunSpec = pow(max(dot(N, Hsun), 0.0), specExp);

    // 유리면 위 태양 방향 쪽 집중 광택 스팟
    float2 sunSpotCenter = uSunDir * 0.68;
    float spotDist = length((uvNorm - sunSpotCenter) * float2(1.0, 1.15));
    float spotRadius = mix(0.85, 0.42, uSunSharpness);
    float sunSpot = exp(-pow(spotDist / spotRadius, 2.0)) * mix(0.10, 0.18, uSunSharpness);

    float edgeAlign = max(dot(edgeN, normalize(uSunDir + float2(1e-4))), 0.0);
    float sunRim = sharpRim * pow(edgeAlign, mix(2.0, 4.2, uSunSharpness)) * 0.62
                 + innerRim * pow(edgeAlign, 1.8) * 0.16;

    float sAmt = uSunStrength * (sunSpec * 0.48 + sunSpot + sunRim + fresnel * edgeAlign * 0.22);
    col += uSunColor * sAmt * schemeGain;
    alpha += sAmt * 0.78;
  }

  // 2) 달 — 은은하고 넓은 점광원 (부드러운 은청색 광택 + 얇은 림)
  if (uMoonStrength > 0.005) {
    float3 Lmoon = normalize(float3(uMoonDir * 0.80, 0.62));
    float3 Hmoon = normalize(Lmoon + V);
    float moonSpec = pow(max(dot(N, Hmoon), 0.0), 14.0);

    float2 moonCenter = uMoonDir * 0.62;
    float mDist = length(uvNorm - moonCenter);
    float moonSpot = exp(-pow(mDist / 0.88, 2.0)) * 0.085;

    float mAlign = max(dot(edgeN, normalize(uMoonDir + float2(1e-4))), 0.0);
    float moonRim = sharpRim * pow(mAlign, 2.0) * 0.30 + innerRim * pow(mAlign, 1.4) * 0.09;

    float mAmt = uMoonStrength * (moonSpec * 0.24 + moonSpot + moonRim + fresnel * mAlign * 0.10);
    col += uMoonColor * mAmt * schemeGain;
    alpha += mAmt * 0.68;
  }

  // 3) 도시빛 — 하단·좌·우 여러 면에서 함께 빛나는 다면 광원
  if (uCityStrength > 0.005) {
    float wBottom = max(dot(edgeN, float2(0.0, 1.0)), 0.0);
    float wLeft   = max(dot(edgeN, normalize(float2(-0.92, 0.38))), 0.0);
    float wRight  = max(dot(edgeN, normalize(float2(0.92, 0.38))), 0.0);
    float wBias   = max(dot(edgeN, normalize(float2(uCityDirX * 0.85, 0.55))), 0.0);

    float leftGain = clamp(0.62 - uCityDirX * 0.34, 0.28, 1.0);
    float rightGain = clamp(0.62 + uCityDirX * 0.34, 0.28, 1.0);
    float multiEdge = wBottom * 0.72
                    + (wLeft * leftGain + wRight * rightGain) * (0.42 + 0.32 * uCitySpread)
                    + wBias * 0.35;

    // 하단에서 위로 은은하게 번지는 도시 반사광 + 다면 베벨 림
    float bottomWash = smoothstep(-0.35, 1.0, uvNorm.y) * (0.055 + 0.045 * uCitySpread);
    float sideWash = pow(abs(uvNorm.x), 2.2) * smoothstep(-0.6, 0.8, uvNorm.y) * 0.045 * uCitySpread;
    float cityRim = sharpRim * pow(clamp(multiEdge, 0.0, 1.2), 1.35) * 0.34
                  + innerRim * multiEdge * 0.10;

    float cAmt = uCityStrength * (cityRim + bottomWash + sideWash + fresnel * multiEdge * 0.11);
    col += uCityColor * cAmt * mix(1.0, 0.72, uIsLight);
    alpha += cAmt * 0.72;
  }

  // 4) 기본 유리 두께감 & 미세한 환경 프레넬 (광원이 약할 때도 유리 재질 유지)
  float baseDepth = (1.0 - smoothstep(-0.85, 0.95, uvNorm.y)) * mix(0.045, 0.11, uIsLight);
  float baseRim = sharpRim * mix(0.07, 0.18, uIsLight);
  col += uAmbient * (baseDepth + baseRim + fresnel * 0.04);
  alpha += baseDepth * 0.65 + baseRim * 0.75 + fresnel * 0.03;

  // 텍스트 가독성을 해치지 않도록 최종 알파 상한 유지
  float maxAlpha = mix(0.58, 0.68, uIsLight);
  float outA = clamp(alpha, 0.0, maxAlpha);
  float3 outRgb = clamp(col, float3(0.0), float3(1.0));
  return half4(half3(outRgb * outA), half(outA));
}
`;

function ensureSkia(): { Canvas: any; Fill: any; Shader: any; effect: any } | null {
  if (Platform.OS === 'web') return null;
  if (!skiaChecked) {
    skiaChecked = true;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      SkiaMod = require('@shopify/react-native-skia');
      if (SkiaMod?.Skia?.RuntimeEffect?.Make) {
        glassBevelEffect = SkiaMod.Skia.RuntimeEffect.Make(GLASS_BEVEL_SKSL);
      }
    } catch {
      SkiaMod = null;
      glassBevelEffect = null;
    }
  }
  if (!SkiaMod?.Canvas || !SkiaMod?.Fill || !SkiaMod?.Shader || !glassBevelEffect) return null;
  return {
    Canvas: SkiaMod.Canvas,
    Fill: SkiaMod.Fill,
    Shader: SkiaMod.Shader,
    effect: glassBevelEffect,
  };
}

export function isSkiaGlassAvailable(): boolean {
  return ensureSkia() !== null;
}

interface GlassSkiaOverlayProps {
  width: number;
  height: number;
  borderRadius: number;
  scheme: 'dark' | 'light';
  lighting: GlassLightingState;
}

export const GlassSkiaOverlay: React.FC<GlassSkiaOverlayProps> = React.memo(({
  width,
  height,
  borderRadius,
  scheme,
  lighting,
}) => {
  const skia = ensureSkia();
  const uniforms = useMemo(() => ({
    uSize: [width, height],
    uRadius: borderRadius,
    uIsLight: scheme === 'light' ? 1 : 0,
    uSunDir: [lighting.sun.dirX, lighting.sun.dirY],
    uSunColor: [lighting.sun.r, lighting.sun.g, lighting.sun.b],
    uSunStrength: lighting.sun.intensity,
    uSunSharpness: lighting.sun.sharpness,
    uMoonDir: [lighting.moon.dirX, lighting.moon.dirY],
    uMoonColor: [lighting.moon.r, lighting.moon.g, lighting.moon.b],
    uMoonStrength: lighting.moon.intensity,
    uCityStrength: lighting.city.intensity,
    uCityDirX: lighting.city.dirX,
    uCitySpread: lighting.city.spread,
    uCityColor: [lighting.city.r, lighting.city.g, lighting.city.b],
    uAmbient: [lighting.ambient.r, lighting.ambient.g, lighting.ambient.b],
  }), [width, height, borderRadius, scheme, lighting]);

  if (!skia || width < 4 || height < 4) return null;
  const { Canvas, Fill, Shader, effect } = skia;

  return (
    <Canvas pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Fill>
        <Shader source={effect} uniforms={uniforms} />
      </Fill>
    </Canvas>
  );
});
