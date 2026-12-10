/**
 * photoPipelineShaders.ts — Skia GPU(SkSL RuntimeEffect) 광학 후처리 셰이더 소스.
 *
 * `photoPipeline.ts`에서 사용하는 4개 SkSL 패스:
 *  1) GEOM_SKSL: Brown-Conrady 방사 왜곡 + 건축 수직 시프트 호모그래피 + 가상 돌리 줌
 *  2) SPATIAL_SKSL: 3D 샤임플러그 보케 + ND1000 구름 적분 + Pro-Mist + 고스트 억제 + 선스타/아나모픽 + cos⁴ 비네팅
 *  3) COLOR_SKSL: 노을 WB + GND + CPL + 광해 노치 + Koschmieder 연무/능선 + 톤 LUT + Zone 흑백
 *  4) TIME_SHIFT_SKSL: 블루아워 지형 + 밤하늘 능선 경계 합성
 */

export const GEOM_SKSL = `
uniform shader uImage;
uniform shader uGeom;
uniform float2 uRes;
uniform float2 uGrid;
uniform float3 uShiftR0;
uniform float3 uShiftR1;
uniform float3 uShiftR2;
uniform float4 uCropBox;
uniform float uUseShift;
uniform float uUseDolly;
uniform float uDistortK1;
uniform float uDistortK2;
uniform float uDistortScale;

half4 main(float2 coord) {
  float2 uv = coord / uRes;
  if (abs(uDistortK1) > 0.0001 || abs(uDistortK2) > 0.0001) {
    float asp = uRes.x / max(1.0, uRes.y);
    float ax = asp >= 1.0 ? 1.0 : asp;
    float ay = asp >= 1.0 ? 1.0 / max(0.001, asp) : 1.0;
    float2 p = float2((uv.x - 0.5) * 2.0 * ax, (uv.y - 0.5) * 2.0 * ay) * uDistortScale;
    float r2 = dot(p, p) / max(0.001, ax * ax + ay * ay);
    float fac = 1.0 + uDistortK1 * r2 + uDistortK2 * r2 * r2;
    uv = float2(0.5 + (p.x * fac) / (2.0 * ax), 0.5 + (p.y * fac) / (2.0 * ay));
  }
  if (uUseShift > 0.5) {
    float2 cu = mix(uCropBox.xy, uCropBox.zw, uv);
    float3 dst = float3(cu.x, cu.y, 1.0);
    float w = max(0.0001, dot(uShiftR2, dst));
    uv = float2(dot(uShiftR0, dst) / w, dot(uShiftR1, dst) / w);
  }
  if (uUseDolly > 0.5) {
    half4 g = uGeom.eval(uv * uGrid);
    float2 duv = (float2(g.r, g.g) - 0.5) * 0.8;
    uv += duv;
  }
  uv = clamp(uv, float2(0.0), float2(1.0));
  return uImage.eval(uv * uRes);
}
`;

export const SPATIAL_SKSL = `
uniform shader uImage;
uniform shader uBokehLow;
uniform shader uMaskA;
uniform shader uGeom;
uniform float2 uRes;
uniform float2 uGrid;
uniform float uBokehOn;
uniform float uCloudOn;
uniform float2 uCloudFlowUv;
uniform float uFlareOn;
uniform float2 uSunUv;
uniform float uSunstarInt;
uniform float uSunstarRays;
uniform float uSunstarLen;
uniform float uAnaInt;
uniform float uAnaHalfW;
uniform float uProMistStr;
uniform float uProMistRad;
uniform float uGhostOn;
uniform float4 uGhost0;
uniform float4 uGhost1;
uniform float4 uGhost2;
uniform float uVigTanDiag;
uniform float uVigCos4;
uniform float uVigMech;
uniform float uVigAna;

half4 main(float2 coord) {
  float2 uv = coord / uRes;
  half4 base = uImage.eval(coord);
  float3 rgb = float3(base.rgb);

  half4 mA = uMaskA.eval(uv * uGrid);
  half4 g = uGeom.eval(uv * uGrid);
  float skyFlag = g.a; // 1 = sky, 0 = ground

  // ND1000 구름 방향성 장노출 적분 (지형은 100% 고정, 하늘 구름만 바람 벡터 방향 적분)
  if (uCloudOn > 0.5 && skyFlag > 0.2) {
    float3 acc = float3(0.0);
    float wSum = 0.0;
    for (int i = -6; i <= 6; i++) {
      float s = float(i) / 12.0;
      float w = exp(-(s * s) / 0.1764);
      float2 suv = clamp(uv + uCloudFlowUv * s, float2(0.0), float2(1.0));
      half4 sg = uGeom.eval(suv * uGrid);
      float maskW = w * smoothstep(0.15, 0.75, sg.a);
      acc += float3(uImage.eval(suv * uRes).rgb) * maskW;
      wSum += maskW;
    }
    if (wSum > 0.05) {
      float3 flowed = acc / wSum;
      rgb = mix(rgb, flowed, smoothstep(0.2, 0.85, skyFlag));
    }
  }

  // 3D 샤임플러그 기울어진 초점 평면 착란원(CoC) 가변 보케
  if (uBokehOn > 0.5) {
    float coc = abs(g.b - 0.5) * 0.08;
    if (coc > 0.0012) {
      float aspectScale = uRes.x / max(1.0, uRes.y);
      float3 hiAcc = rgb;
      float hiW = 1.0;
      float3 loAcc = rgb;
      float loW = 1.0;
      for (int ring = 0; ring < 3; ring++) {
        float rFrac = (float(ring) + 1.0) / 3.0;
        float angOff = float(ring) * 0.39269908;
        float ringW = 1.0 - 0.25 * rFrac;
        for (int k = 0; k < 8; k++) {
          float ang = float(k) * 0.78539816 + angOff;
          float2 off = float2(cos(ang), sin(ang) * aspectScale) * (coc * rFrac);
          float2 buv = clamp(uv + off, float2(0.0), float2(1.0));
          half4 bg = uGeom.eval(buv * uGrid);
          float bCoc = abs(bg.b - 0.5) * 0.08;
          float tapW = ringW * smoothstep(0.0006, max(0.002, coc * 0.85), bCoc);
          hiAcc += float3(uImage.eval(buv * uRes).rgb) * tapW;
          hiW += tapW;
          if (ring >= 1) {
            loAcc += float3(uBokehLow.eval(buv * uRes).rgb) * tapW;
            loW += tapW;
          }
        }
      }
      float3 diskBlur = hiAcc / hiW;
      float3 softBlur = loAcc / loW;
      float lowMix = smoothstep(0.005, 0.018, coc);
      float3 bokehCol = mix(diskBlur, softBlur, lowMix);
      rgb = mix(rgb, bokehCol, smoothstep(0.0012, 0.0045, coc));
    }
  }

  // Black Pro-Mist 할레이션/하이라이트 글로우
  if (uProMistStr > 0.01) {
    float3 glow = float3(0.0);
    float gW = 0.0;
    float aspect = uRes.x / max(1.0, uRes.y);
    for (int ring = 1; ring <= 2; ring++) {
      float r = uProMistRad * (float(ring) * 0.65);
      float rw = ring == 1 ? 1.0 : 0.7;
      for (int k = 0; k < 8; k++) {
        float ang = float(k) * 0.78539816 + float(ring) * 0.392699;
        float2 off = float2(cos(ang), sin(ang) * aspect) * r;
        float2 suv = clamp(uv + off, float2(0.0), float2(1.0));
        float3 s = float3(uImage.eval(suv * uRes).rgb);
        float lum = dot(s, float3(0.2126, 0.7152, 0.0722));
        float hi = smoothstep(0.32, 0.88, lum);
        glow += s * hi * rw;
        gW += rw;
      }
    }
    float3 softLo = float3(uBokehLow.eval(coord).rgb);
    float loLum = dot(softLo, float3(0.2126, 0.7152, 0.0722));
    float3 halo = mix(glow / max(1.0, gW), softLo * smoothstep(0.25, 0.85, loLum), 0.45);
    rgb = mix(rgb, rgb + halo * (uProMistStr * 0.95), 0.85);
    rgb = mix(rgb, softLo * 0.85 + float3(0.03, 0.028, 0.035), uProMistStr * 0.18);
  }

  // 역광 렌즈 고스트 억제
  if (uGhostOn > 0.5) {
    float gMask = 0.0;
    for (int gi = 0; gi < 3; gi++) {
      float4 gp = gi == 0 ? uGhost0 : (gi == 1 ? uGhost1 : uGhost2);
      if (gp.w > 0.01) {
        float d = length((uv - gp.xy) * float2(1.0, uRes.y / max(1.0, uRes.x)));
        gMask = max(gMask, smoothstep(gp.z * 1.4, gp.z * 0.15, d) * gp.w);
      }
    }
    if (gMask > 0.01) {
      float gLum = dot(rgb, float3(0.2126, 0.7152, 0.0722));
      float chromaDev = length(rgb - float3(gLum));
      float greenCyan = clamp((rgb.g + rgb.b) * 0.5 - rgb.r, 0.0, 1.0);
      float damp = gMask * smoothstep(0.03, 0.25, chromaDev + greenCyan);
      rgb = mix(rgb, float3(gLum * 0.90), damp * 0.65);
    }
  }

  // 아나모픽 광학 플레어 & 3D 차폐 선스타
  if (uFlareOn > 0.5) {
    float aspect = uRes.y / max(1.0, uRes.x);

    if (uAnaInt > 0.01) {
      float3 hNeedle = float3(0.0);
      float3 hCoat = float3(0.0);
      for (int k = -6; k <= 6; k++) {
        float fk = float(k);
        float normK = abs(fk) / 6.0;
        float dx = sign(fk) * pow(normK, 1.35) * 0.26;
        float sagDy = (uv.y - 0.5) * (dx * dx) * 0.32;
        float2 huv = clamp(uv + float2(dx, sagDy), float2(0.0), float2(1.0));
        float3 hs = float3(uImage.eval(huv * uRes).rgb);
        float3 hUp = float3(uImage.eval(clamp(huv + float2(0.0, 0.025), float2(0.0), float2(1.0)) * uRes).rgb);
        float3 hDn = float3(uImage.eval(clamp(huv - float2(0.0, 0.025), float2(0.0), float2(1.0)) * uRes).rgb);
        float lumC = dot(hs, float3(0.2126, 0.7152, 0.0722));
        float lumSur = 0.5 * (dot(hUp, float3(0.2126, 0.7152, 0.0722)) + dot(hDn, float3(0.2126, 0.7152, 0.0722)));
        float peak = max(hs.r, max(hs.g, hs.b));
        float localContrast = clamp((lumC - lumSur * 0.82) / 0.24, 0.0, 1.0);
        float pointEnergy = pow(smoothstep(0.78, 0.99, max(lumC, peak * 0.95)), 2.2) * localContrast;

        float wTight = exp(-normK * 3.1);
        float wWide = exp(-normK * 1.9);
        float3 coatTint = mix(float3(0.45, 0.88, 1.0), float3(0.12, 0.38, 0.96), normK);
        hNeedle += (pointEnergy * wTight) * float3(0.86, 0.96, 1.0);
        hCoat += (pointEnergy * wWide) * coatTint;
      }
      rgb += (hNeedle / 6.0) * (uAnaInt * 0.55) + (hCoat / 6.5) * (uAnaInt * 0.45);
    }

    if (uSunUv.x > -0.20 && uSunUv.x < 1.20 && uSunUv.y > -0.20 && uSunUv.y < 1.20) {
      float2 dSun = uv - uSunUv;
      float sagCurve = (uSunUv.y - 0.5) * (dSun.x * dSun.x) * 0.42;
      float2 dIso = float2(dSun.x, (dSun.y - sagCurve) * aspect);
      float dist = max(1e-4, length(float2(dSun.x, dSun.y * aspect)));

      if (uAnaInt > 0.01) {
        float needleY = exp(-abs(dIso.y) / 0.0020);
        float needleX = exp(-abs(dSun.x) / max(0.10, uAnaHalfW * 1.10));
        float3 needleCol = mix(float3(0.92, 0.98, 1.0), float3(0.32, 0.84, 1.0), clamp(abs(dSun.x) * 2.1, 0.0, 1.0));

        float glowY = exp(-pow(abs(dIso.y) / 0.012, 1.4));
        float glowX = exp(-abs(dSun.x) / max(0.07, uAnaHalfW * 0.72));
        float3 glowCol = mix(float3(0.22, 0.72, 1.0), float3(0.10, 0.28, 0.95), clamp(abs(dSun.x) * 1.8, 0.0, 1.0));

        rgb += needleCol * (needleX * needleY * uAnaInt * 0.95);
        rgb += glowCol * (glowX * glowY * uAnaInt * 0.58);

        float2 axisDir = normalize(float2(0.5 - uSunUv.x, (0.5 - uSunUv.y) * aspect) + float2(1e-5, 0.0));
        for (int gi = 0; gi < 3; gi++) {
          float4 gp = gi == 0 ? uGhost0 : (gi == 1 ? uGhost1 : uGhost2);
          if (gp.w > 0.01) {
            float2 dG = float2((uv.x - gp.x) * 0.54, (uv.y - gp.y) * aspect * 1.15);
            float rG = length(dG) / max(0.008, gp.z);
            float disc = smoothstep(1.05, 0.65, rG) * 0.45;
            float causticRim = exp(-pow((rG - 0.86) / 0.14, 2.0)) * 0.85;
            float dirBias = 0.75 + 0.45 * clamp(dot(normalize(dG + float2(1e-5)), axisDir), -1.0, 1.0);
            float3 gTint = gi == 0
              ? float3(0.28, 0.92, 0.78)
              : (gi == 1 ? float3(0.22, 0.64, 1.0) : float3(0.88, 0.52, 0.92));
            float secStreak = exp(-abs((uv.y - gp.y) * aspect) / 0.0028) * exp(-abs(uv.x - gp.x) / (gp.z * 3.8)) * 0.35;
            rgb += gTint * ((disc + causticRim + secStreak) * dirBias * gp.w * uAnaInt * 0.48);
          }
        }
      }

      if (uSunstarInt > 0.01) {
        float theta = atan(dSun.y * aspect, dSun.x);
        float rays = pow(max(1e-4, cos(theta * uSunstarRays * 0.5)), 22.0);
        float radial = exp(-dist / max(0.04, uSunstarLen * 0.52)) * smoothstep(0.002, 0.016, dist);
        float core = exp(-dist / 0.018) * 0.38;
        rgb += float3(1.0, 0.93, 0.80) * ((rays * radial + core) * uSunstarInt * 0.90);
      }
    }
  }

  // 자연 cos⁴(θ) + 개방 조리개 기계적 비네팅 (단일 물리 광학 모델)
  if (uVigCos4 > 0.001 || uVigMech > 0.001) {
    float asp = uRes.x / max(1.0, uRes.y);
    float ax = asp >= 1.0 ? 1.0 : asp;
    float ay = asp >= 1.0 ? 1.0 / max(0.001, asp) : 1.0;
    float2 vd = float2((uv.x - 0.5) * 2.0 * ax, (uv.y - 0.5) * 2.0 * ay * uVigAna);
    float rNorm = length(vd) / max(0.001, length(float2(ax, ay)));
    float tanT = rNorm * uVigTanDiag;
    float cos2 = 1.0 / (1.0 + tanT * tanT);
    float natV = pow(cos2 * cos2, uVigCos4);
    float mechV = 1.0 - uVigMech * clamp(rNorm * rNorm, 0.0, 1.5);
    rgb *= clamp(natV * mechV, 0.35, 1.0);
  }

  return half4(clamp(rgb, float3(0.0), float3(1.0)), 1.0);
}
`;

export const COLOR_SKSL = `
uniform shader uImage;
uniform shader uMaskA;
uniform shader uMaskB;
uniform shader uLut;
uniform float2 uRes;
uniform float2 uGrid;
uniform float3 uWbR0;
uniform float3 uWbR1;
uniform float3 uWbR2;
uniform float uWbOn;
uniform float uLutMix;
uniform float uGndOn;
uniform float uCplOn;
uniform float uCplStr;
uniform float uDehazeStr;
uniform float uRidgeStr;
uniform float uLpOn;
uniform float3 uSodiumRgb;
uniform float uMonoOn;
uniform float3 uMonoWeights;
uniform float uMonoSkyDark;
uniform float uMonoRelief;

float toLinear(float c) {
  return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
}
float toSrgb(float c) {
  float x = clamp(c, 0.0, 1.0);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1.0 / 2.4) - 0.055;
}

half4 main(float2 coord) {
  float2 uv = coord / uRes;
  half4 px = uImage.eval(coord);
  half4 mA = uMaskA.eval(uv * uGrid);
  half4 mB = uMaskB.eval(uv * uGrid);

  float3 lin = float3(toLinear(px.r), toLinear(px.g), toLinear(px.b));

  if (uWbOn > 0.5) {
    lin = max(float3(0.0), float3(dot(uWbR0, lin), dot(uWbR1, lin), dot(uWbR2, lin)));
  }

  if (uGndOn > 0.5) {
    lin *= mA.r;
  }

  if (uCplOn > 0.5) {
    float cplGain = mix(1.0, mA.g, clamp(uCplStr * 1.25, 0.0, 1.4));
    float polBoost = clamp((1.0 - cplGain) * (1.8 + uCplStr * 1.4), 0.0, 0.85);
    float y = dot(lin, float3(0.2126, 0.7152, 0.0722));
    float3 satLin = max(float3(0.0), mix(float3(y), lin, 1.0 + polBoost));
    float cloudKeep = smoothstep(0.25, 0.78, y) * 0.35;
    lin = satLin * mix(cplGain, 1.0, cloudKeep);
  }

  if (uLpOn > 0.5) {
    float lpW = mB.r;
    if (lpW > 0.01) {
      float sodiumAmt = min(lin.r, lin.g * 1.2) * 0.85 + max(0.0, lin.r - lin.b) * 0.35;
      lin = max(float3(0.0), lin - uSodiumRgb * (sodiumAmt * lpW * 0.75));
      lin.b += sodiumAmt * lpW * 0.14;
    }
  }

  if (abs(uDehazeStr) > 0.02 || uRidgeStr > 0.02) {
    float tPhys = max(0.16, mA.b);
    float3 airlight = float3(0.46, 0.52, 0.62);
    if (uDehazeStr > 0.02 && tPhys < 0.995) {
      float3 clearLin = max(float3(0.0), (lin - airlight * (1.0 - tPhys) * 0.85) / max(0.22, tPhys));
      float cy = dot(clearLin, float3(0.2126, 0.7152, 0.0722));
      clearLin = max(float3(0.0), mix(float3(cy), clearLin, 1.0 + uDehazeStr * 0.35));
      lin = mix(lin, clearLin, clamp(uDehazeStr * 1.15, 0.0, 1.0));
    } else if (uDehazeStr < -0.02 && tPhys < 0.995) {
      float mistAmt = clamp((1.0 - tPhys) * (-uDehazeStr) * 1.65, 0.0, 0.88);
      float3 inkMist = mix(float3(0.42, 0.47, 0.56), float3(0.62, 0.58, 0.54), clamp(lin.r * 1.4, 0.0, 1.0));
      lin = mix(lin, inkMist, mistAmt);
    }
    if (uRidgeStr > 0.02 && mB.b > 0.01) {
      float bandT = mB.b;
      float edge = mB.g;
      float bandGain = 1.0 + (0.5 - bandT) * uRidgeStr * 0.42 + edge * uRidgeStr * 0.38;
      lin *= max(0.2, bandGain);
    }
  }

  float3 srgb = float3(toSrgb(lin.r), toSrgb(lin.g), toSrgb(lin.b));

  if (uLutMix > 0.01) {
    float3 mapped = float3(
      uLut.eval(float2(clamp(srgb.r, 0.0, 1.0) * 255.0 + 0.5, 0.5)).r,
      uLut.eval(float2(clamp(srgb.g, 0.0, 1.0) * 255.0 + 0.5, 0.5)).g,
      uLut.eval(float2(clamp(srgb.b, 0.0, 1.0) * 255.0 + 0.5, 0.5)).b
    );
    srgb = mix(srgb, mapped, uLutMix);
  }

  if (uMonoOn > 0.5) {
    float3 mLin = float3(toLinear(srgb.r), toLinear(srgb.g), toLinear(srgb.b));
    float mono = clamp(dot(mLin, uMonoWeights), 0.0, 1.2);
    float skyness = mB.b < 0.05 ? 1.0 : 0.0;
    float skyGain = pow(2.0, -uMonoSkyDark * skyness * 0.55);
    mono = clamp(mono * skyGain, 0.0, 1.0);
    float g = toSrgb(mono);
    g = clamp((g - 0.5) * uMonoRelief + 0.5, 0.0, 1.0);
    srgb = float3(g);
  }

  return half4(clamp(srgb, float3(0.0), float3(1.0)), 1.0);
}
`;

export const TIME_SHIFT_SKSL = `
uniform shader uBlueImg;
uniform shader uNightImg;
uniform shader uHorizonTex;
uniform float2 uRes;
uniform float2 uOffsetUv;
uniform float uHorizonCols;

half4 main(float2 coord) {
  float2 uv = coord / uRes;
  half4 hCol = uHorizonTex.eval(float2(uv.x * uHorizonCols, 0.5));
  float hy = hCol.r;
  float skyMask = smoothstep(hy + 0.015, hy - 0.015, uv.y);
  half4 bluePx = uBlueImg.eval(coord);
  float2 nightCoord = clamp(uv + uOffsetUv, float2(0.0), float2(1.0)) * uRes;
  half4 nightPx = uNightImg.eval(nightCoord);
  return mix(bluePx, nightPx, skyMask);
}
`;
