/**
 * photoBurstShaders.ts — 멀티프레임 MFNR · HDR 노출 융합 · 색상 보존 톤매핑 SkSL 셰이더.
 */

/**
 * MFNR_BLEND_SKSL — 멀티프레임 로버스트 정합 융합(Huber 고스트 억제 + Mertens HDR 노출 가중).
 * 누적 이미지(uAccImg)와 오프셋 정렬된 신규 프레임(uCurImg)을 선형 광량 도메인에서 융합합니다.
 */
export const MFNR_BLEND_SKSL = `
uniform shader uAccImg;
uniform shader uCurImg;
uniform float2 uRes;
uniform float2 uOffsetPx;
uniform float uBaseAlpha;
uniform float uSigmaClip;
uniform float uGhostFloor;
uniform float uHdrMode;

float toLin(float c) {
  return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
}
float toSrgb(float c) {
  float x = clamp(c, 0.0, 1.0);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1.0 / 2.4) - 0.055;
}

half4 main(float2 coord) {
  half4 accPx = uAccImg.eval(coord);
  float2 srcCoord = clamp(coord - uOffsetPx, float2(0.0), uRes - float2(1.0));
  half4 curPx = uCurImg.eval(srcCoord);

  float3 accLin = float3(toLin(accPx.r), toLin(accPx.g), toLin(accPx.b));
  float3 curLin = float3(toLin(curPx.r), toLin(curPx.g), toLin(curPx.b));
  float accY = dot(accLin, float3(0.2126, 0.7152, 0.0722));
  float curY = dot(curLin, float3(0.2126, 0.7152, 0.0722));

  float alpha = clamp(uBaseAlpha, 0.02, 0.98);

  // HDR 브라켓 모드: Mertens well-exposedness(중간톤 0.5 근처 선호)로 암부/명부 디테일 융합
  if (uHdrMode > 0.5) {
    float accS = dot(float3(accPx.rgb), float3(0.2126, 0.7152, 0.0722));
    float curS = dot(float3(curPx.rgb), float3(0.2126, 0.7152, 0.0722));
    float wAccE = exp(-pow(accS - 0.5, 2.0) / 0.08) + 0.05;
    float wCurE = exp(-pow(curS - 0.5, 2.0) / 0.08) + 0.05;
    float wRatio = (alpha * wCurE) / max(1e-4, (1.0 - alpha) * wAccE + alpha * wCurE);
    alpha = clamp(wRatio, 0.05, 0.92);
  }

  // MFNR 아웃라이어/고스트 거부: 누적 픽셀과 명도 차이가 크면 Huber 역제곱 감쇠
  if (uSigmaClip > 0.1) {
    float sigma = 0.035 + 0.10 * max(accY, curY);
    float z = abs(curY - accY) / sigma;
    if (z > uSigmaClip) {
      float r = uSigmaClip / z;
      alpha *= clamp(r * r, max(0.01, uGhostFloor), 1.0);
    }
  }

  float3 outLin = mix(accLin, curLin, alpha);
  return half4(toSrgb(outLin.r), toSrgb(outLin.g), toSrgb(outLin.b), 1.0);
}
`;

/**
 * HDR_FINISH_SKSL — 색상 보존형 Asinh + Filmic/ACES HDR 톤매핑 + 에지-보존 암부 크로마 디노이즈.
 */
export const HDR_FINISH_SKSL = `
uniform shader uImage;
uniform float2 uRes;
uniform float uStretchGain;
uniform float uAsinhK;
uniform float uHighlightRolloff;
uniform float uShadowLift;
uniform float uChromaDenoise;
uniform float uColorPreserve;
uniform float uSatBoost;

float toLin(float c) {
  return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
}
float toSrgb(float c) {
  float x = clamp(c, 0.0, 1.0);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1.0 / 2.4) - 0.055;
}
float asinhApprox(float x) {
  return log(x + sqrt(x * x + 1.0));
}
float toneScalar(float v) {
  float x = max(0.0, v);
  if (x <= 0.0) return 0.0;
  float lift = clamp(uShadowLift, 0.0, 0.6);
  float lifted = x + lift * x / (x + 0.12);
  float k = max(0.5, uAsinhK);
  float stretched = asinhApprox(k * lifted) / asinhApprox(k);
  float roll = clamp(uHighlightRolloff, 0.0, 1.0);
  if (roll <= 0.001) return clamp(stretched, 0.0, 1.0);
  float aces = (stretched * (2.51 * stretched + 0.03)) / (stretched * (2.43 * stretched + 0.59) + 0.14);
  return clamp(mix(stretched, aces, roll), 0.0, 1.0);
}

half4 main(float2 coord) {
  half4 px = uImage.eval(coord);
  float3 lin = float3(toLin(px.r), toLin(px.g), toLin(px.b)) * max(0.05, uStretchGain);
  float y = dot(lin, float3(0.2126, 0.7152, 0.0722));

  // 에지-보존 암부 크로마 디노이즈 (4-이웃 휘도 게이트)
  if (uChromaDenoise > 0.02 && y < 0.30) {
    float gate = 0.05 + 0.25 * y;
    float crAcc = lin.r - y;
    float cbAcc = lin.b - y;
    float nW = 1.0;
    for (int k = 0; k < 4; k++) {
      float2 off = k == 0 ? float2(-1.5, 0.0) : (k == 1 ? float2(1.5, 0.0) : (k == 2 ? float2(0.0, -1.5) : float2(0.0, 1.5)));
      half4 np = uImage.eval(clamp(coord + off, float2(0.0), uRes - float2(1.0)));
      float3 nLin = float3(toLin(np.r), toLin(np.g), toLin(np.b)) * max(0.05, uStretchGain);
      float ny = dot(nLin, float3(0.2126, 0.7152, 0.0722));
      float d = abs(ny - y);
      if (d < gate) {
        float ew = 1.0 - d / gate;
        crAcc += (nLin.r - ny) * ew;
        cbAcc += (nLin.b - ny) * ew;
        nW += ew;
      }
    }
    if (nW > 1.05) {
      float sw = clamp((0.30 - y) / 0.25, 0.0, 1.0) * clamp(uChromaDenoise, 0.0, 1.0);
      float cr = mix(lin.r - y, crAcc / nW, sw);
      float cb = mix(lin.b - y, cbAcc / nW, sw);
      float cg = -(0.2126 * cr + 0.0722 * cb) / 0.7152;
      lin = max(float3(0.0), float3(y + cr, y + cg, y + cb));
      y = dot(lin, float3(0.2126, 0.7152, 0.0722));
    }
  }

  float3 outLin = float3(0.0);
  if (y > 1e-6) {
    float yOut = toneScalar(y);
    float3 presCol = lin * (yOut / y);
    float peak = max(presCol.r, max(presCol.g, presCol.b));
    if (peak > 1.0) {
      float desat = clamp((peak - 1.0) / max(1e-5, peak - yOut), 0.0, 1.0);
      presCol = mix(presCol, float3(yOut), desat);
    }
    float3 chCol = float3(toneScalar(lin.r), toneScalar(lin.g), toneScalar(lin.b));
    outLin = mix(chCol, presCol, clamp(uColorPreserve, 0.0, 1.0));
    float sat = clamp(uSatBoost, 0.5, 1.5);
    if (abs(sat - 1.0) > 0.005) {
      float yo = dot(outLin, float3(0.2126, 0.7152, 0.0722));
      outLin = max(float3(0.0), mix(float3(yo), outLin, sat));
    }
  }
  return half4(toSrgb(outLin.r), toSrgb(outLin.g), toSrgb(outLin.b), 1.0);
}
`;
