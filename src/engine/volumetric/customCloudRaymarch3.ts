/** customCloudPass 레이마치 GLSL 조각 3/4 — 이어 붙이면 원래 CLOUD_RAYMARCH_FRAG(customCloudPassGlsl.ts 가 조립). 조각 경계는 줄 단위라 문자열은 그대로. */
export const RAYMARCH_PART_3 = /* glsl */ `
  mediump vec4 ld = getLayerDensity(hf);
  if (lane0Wave) ld.x = 1.0;
  mediump float sunDens = dot(clamp(rawDens * uDensityScales * ld, vec4(0.0), vec4(1.0)), vec4(1.0)) * uExtUnit;
  return volBadF(sunDens) ? 0.0 : max(0.0, sunDens);
}

#ifndef SUN_BAKE_PASS
// 굽은 해 쪽 먼 광학두께 읽기 (customCloudSunBake.ts 의 아틀라스). 굽기 끔 · 범위 밖 · 층 밖이면 -1 → 전부 걸음.
float sunBakeFar(vec3 p, float h) {
  if (uSunBake.x < 0.5) return -1.0;
  vec3 d = p - uOriginM;
  vec2 xy = vec2(dot(d, uEast), dot(d, uNorth));
  float H = uSunBake.y;
  if (!(abs(xy.x) < H && abs(xy.y) < H)) return -1.0;
  // h 를 담는 가장 얇은 층의 채널(세로 해상도가 가장 높음 — 어느 층이든 같은 위치의 값).
  int lane = -1;
  float thick = 1e9, hf = 0.0;
  for (int k = 0; k < 4; k++) {
    float ds = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
    float lo = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
    float hi = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
    if (ds > 1e-6 && h >= lo - 1.0 && h <= hi + 1.0 && hi - lo < thick) {
      lane = k;
      thick = hi - lo;
      hf = clamp((h - lo) / max(hi - lo, 1.0), 0.0, 1.0);
    }
  }
  if (lane < 0) return -1.0;
  float N = uSunBake.z, tx = uSunBake.w, S = uSunBakeV.x;
  vec2 st = sign(xy) * sqrt(abs(xy) / H) * 0.5 + 0.5;
  vec2 px = clamp(st * N, vec2(0.5), vec2(N - 0.5));
  vec2 size = N * vec2(tx, ceil(S / tx));
  float kf = hf * (S - 1.0);
  float k0 = floor(kf), k1 = min(k0 + 1.0, S - 1.0);
  vec4 a = textureLod(tSunBake, (vec2(mod(k0, tx), floor(k0 / tx)) * N + px) / size, 0.0);
  vec4 b = textureLod(tSunBake, (vec2(mod(k1, tx), floor(k1 / tx)) * N + px) / size, 0.0);
  vec4 v = mix(a, b, kf - k0);
  return lane == 0 ? v.x : lane == 1 ? v.y : lane == 2 ? v.z : v.w;
}
#endif

// 3~4스텝 미세 자기음영 기하 보폭 태양 행진 + 상층 구름 3D 투영 그림자 (추가 샘플러 0개)
mediump float marchSunOpticalDepth(vec3 startPos, float startH, float maxAlt, float muSun, mediump float jitter, int maxSunSteps, out mediump float outHasUpper) {
  outHasUpper = 0.0;
  float localTop = -1.0;
  for (int k = 0; k < 4; k++) {
    float ds = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
    if (ds <= 1e-6) continue;
    float lo = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
    float hi = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
    if (startH >= lo - 20.0 && startH <= hi + 20.0) localTop = max(localTop, hi);
  }
  if (localTop < 0.0) localTop = maxAlt;

#ifdef SUN_BAKE_PASS
  // 굽기: 같은 n 걸음 배치의 K 번째 걸음부터(먼 구간) + 상층 투영 그늘.
  int sunN = int(uSunBakeV.z);
  int sunFrom = int(uSunBakeV.y);
  int sunTo = sunN;
#else
  // 굽은 값이 있으면 가까운 K 걸음만 정확히 걷고 나머지는 읽음.
  float bakedFar = sunBakeFar(startPos, startH);
  int sunN = bakedFar >= 0.0 ? int(uSunBakeV.z) : clamp(min(uSunSteps, maxSunSteps), 1, 4);
  int sunFrom = 0;
  int sunTo = bakedFar >= 0.0 ? int(uSunBakeV.y) : sunN;
#endif
  float nF = float(sunN);
  float dTop = clamp((localTop - startH) / max(muSun, 0.16), 80.0, 4200.0);
  // 첫 걸음을 24m 대로 조여 뭉게구름 표면 주름과 혹(billow)의 미세 자기음영(micro-occlusion)을 포착
  float ratio = sunN > 1 ? max(1.85, pow(dTop / 24.0, 1.0 / (nF - 1.0))) : 1.0;
  float stepM = sunN > 1 ? dTop * (ratio - 1.0) / max(pow(ratio, nF) - 1.0, 1e-4) : dTop;
  float dStart = 0.0;
  float tau = 0.0;
  for (int i = 0; i < sunTo; i++) {
    if (i >= sunFrom) {
      float dSample = dStart + stepM * (0.25 + 0.50 * jitter);
      vec3 p = startPos + uSunDir * dSample;
      float h = length(p) - uEarthRadiusM;
      if (h < 0.0 || h > 18000.0) break;
      float sd = float(evalSunDensity(p, h));
      if (!volBadF(sd)) tau += max(0.0, sd) * stepM;
      if (tau > 32.0) break;
    }
    dStart += stepM;
    stepM *= ratio;
  }

  // 상층 구름의 3D 하층 투영 그림자 (해석적 상층 교차 탭, 단일 층 장면에서는 비용 0)
  // 옛 muSun > 0.03(1.7°) 컷은 해질녘 상층 그늘을 한 번에 지웠음 — 구름 높이(≤ 8 km)의 지평선 내림각(−2.9°) 아래만 건너뜀(그곳은 직달 0).
#ifndef SUN_BAKE_PASS
  if (bakedFar >= 0.0) {
    // 상층 투영 그늘은 굽은 값에 들어 있음 — 상층이 있는지만 알림.
    if (muSun > -0.05) {
      for (int k = 0; k < 4; k++) {
        float ds = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
        float lo = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
        float hi = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
        if (ds > 1e-6 && lo > localTop + 30.0 && hi > lo) outHasUpper = 1.0;
      }
    }
    return clamp(tau + bakedFar, 0.0, 64.0);
  }
#endif
  if (muSun > -0.05) {
    float invTileM = 1.0 / max(uTileM, 500.0);
    float invExtKm = 1.0 / max(uMacroExtentM * 0.001, 1.0);
    for (int k = 0; k < 4; k++) {
      float ds = k == 0 ? uDensityScales.x : k == 1 ? uDensityScales.y : k == 2 ? uDensityScales.z : uDensityScales.w;
      if (ds <= 1e-6) continue;
      float lo = k == 0 ? uMinHeightsM.x : k == 1 ? uMinHeightsM.y : k == 2 ? uMinHeightsM.z : uMinHeightsM.w;
      float hi = k == 0 ? uMaxHeightsM.x : k == 1 ? uMaxHeightsM.y : k == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
      if (lo <= localTop + 30.0 || hi <= lo) continue;
      outHasUpper = 1.0;
      if (tau > 28.0) continue;
      float hUpperMid = 0.5 * (lo + hi);
      float dUpper = clamp((hUpperMid - startH) / max(muSun, 0.06), 60.0, 48000.0);
      vec3 pUp = startPos + uSunDir * dUpper;
      vec3 dRelU = pUp - uOriginM;
      vec2 planeU = vec2(dot(dRelU, uEast), dot(dRelU, uNorth));
      vec2 pKmU = planeU * 0.001;
      vec2 wDr = k == 0 ? vec2(uDriftU.x, uDriftV.x) : k == 1 ? vec2(uDriftU.y, uDriftV.y) : k == 2 ? vec2(uDriftU.z, uDriftV.z) : vec2(uDriftU.w, uDriftV.w);
      mediump vec4 wMask = vec4(k == 0 ? 1.0 : 0.0, k == 1 ? 1.0 : 0.0, k == 2 ? 1.0 : 0.0, k == 3 ? 1.0 : 0.0);
      mediump float uCov = dot(textureLod(tWeather, planeU * invTileM + wDr + uLife.xy, 2.0), wMask);
      float mBand = k == 0 ? uMacroBandIdx.x : k == 1 ? uMacroBandIdx.y : k == 2 ? uMacroBandIdx.z : uMacroBandIdx.w;
      if (uMacroOn > 0.5 && mBand >= -0.5) {
        vec2 mDr = k == 0 ? vec2(uMacroDriftU.x, uMacroDriftV.x) : k == 1 ? vec2(uMacroDriftU.y, uMacroDriftV.y) : k == 2 ? vec2(uMacroDriftU.z, uMacroDriftV.z) : vec2(uMacroDriftU.w, uMacroDriftV.w);
        mediump vec4 ms = sampleMacroPair(clamp((pKmU + mDr) * invExtKm + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
        mediump float mCov = mBand < 0.5 ? ms.r : mBand < 1.5 ? ms.g : ms.b;
        mediump float gMS = dot(textureLod(tMacroLut, vec2(clamp(mCov, 0.0, 1.0), 0.5), 0.0), wMask);
        uCov = clamp((uCov - gMS) / max(1.0 - gMS, 1e-3), 0.0, 1.0);
      }
      mediump float uGrowMul = 1.0;
      if (uGrowthOn > 0.5 && uGrowthStrength > 0.001) {
        mediump float gEnvU = 1.0 - smoothstep(0.65 * uGrowthExtentM, 1.35 * uGrowthExtentM, length(planeU));
        mediump float gMixU = clamp(uGrowthStrength * gEnvU, 0.0, 0.85) * dot(growthIceW(), wMask);
        if (gMixU > 0.001) {
          mediump vec4 grU = sampleGrowthLane(planeU, k);
          mediump float dryCutU = mix(0.84, 1.08, smoothstep(0.22, 0.78, grU.r));
          uCov = clamp(mix(uCov, mix(uCov, grU.g, 0.58) * dryCutU, gMixU), 0.0, 1.0);
          mediump float wLiftU = max(0.0, (grU.b - 0.5) * 2.0);
          uGrowMul = 1.0 + (0.20 * wLiftU + 0.32 * grU.a) * gMixU;
        }
      }
      if (uCov > 0.02) {
        mediump float dpU = k == 0 ? uDensPow.x : k == 1 ? uDensPow.y : k == 2 ? uDensPow.z : uDensPow.w;
        mediump float iceU = k == 0 ? uIceFrac.x : k == 1 ? uIceFrac.y : k == 2 ? uIceFrac.z : uIceFrac.w;
        float uThickPath = (hi - lo) / max(muSun, 0.22);
        float iceSoft = mix(0.42, 0.16, float(iceU));
        float uAdd = pow(max(float(uCov), 1e-4), float(dpU)) * float(ds) * float(uExtUnit) * uThickPath * iceSoft * float(uGrowMul);
        if (!volBadF(uAdd)) tau += max(0.0, uAdd);
      }
    }
  }
  return clamp(tau, 0.0, 64.0);
}

// 단계 나누기(웹 전용, customCloudPassGlsl.ts 의 CLOUD_STAGE_*): 정의가 없으면 예전처럼 한 셰이더가 모두 계산.
//   FAR(먼 지평선 구름, 바탕) → MARCH(본체) → SUB(빛내림 · 비) 순서로 같은 버퍼에 premultiplied over 로 겹치면 한 셰이더의 식과 같음.
//   거리 버퍼도 같은 블렌딩을 받음: 맞은 화소는 a=1 이라 통째로 바뀌고, 못 맞은 화소는 0 을 내 앞 단계 값을 남김.
#if defined(CLOUD_STAGE_MARCH) || defined(CLOUD_STAGE_SUB)
#define CLOUD_NO_DEPTH vec4(0.0)
#else
#define CLOUD_NO_DEPTH vec4(250.0, 1.0, 0.0, 0.0)
#endif

#if !defined(CLOUD_STAGE_SUB) && !defined(CLOUD_STAGE_MARCH)
// 먼 지평선 구름(2D)의 연직 평균 밀도 — evalCloudDensity 5)·9) 의 단면·가장자리·층 프로파일을 한 레인만 5점 적분(잔무늬 침식은 평균 보존이라 뺌).
// 예전엔 단면 대신 상수 0.38 만 곱해 덮임 × 가장자리 몫이 빠졌고, 얇은 권운이 3D 에서 넘겨받는 거리(약 85~100 km)부터 짙은 흰 띠로 바뀌었음(2026-12-25).
mediump float farColumnDens(mediump float cov0, mediump vec4 m, float ds) {
  mediump float gBase = dot(uGenusBase, m), gTop = dot(uGenusTop, m), gEdge = dot(uGenusEdge, m), gMode = dot(uGenusMode, m);
  mediump float gFloor = dot(uGenusFloor, m), gOn = dot(uGenusOn, m), gThin = dot(uThin, m), dp = dot(uDensPow, m);
  mediump float iceW = smoothstep(0.45, 0.85, dot(uIceFrac, m));
  mediump float sheetW = smoothstep(0.05, 0.25, gFloor);
  mediump float floorMask = max(smoothstep(0.18, 0.68, cov0), smoothstep(0.004, 0.12, cov0) * sheetW);
  mediump float coreH = clamp(gBase * 1.08 + (1.0 - cov0) * 0.28, 0.16, 0.72);
  mediump float thinMul = mix(1.0, mix(1.0 - gThin, 1.0, smoothstep(0.08, 0.6, cov0)), step(1e-3, gThin));
  float sum = 0.0;
  for (int j = 0; j < 5; j++) {
    mediump float h = (float(j) + 0.5) * 0.2;
    mediump float cv = mix(cov0, mix(gFloor, 1.0, cov0), floorMask * mix(exp(-6.5 * (h - coreH) * (h - coreH)), 1.0, sheetW * 0.85) * gOn);
    mediump float ramp = smoothstep(0.0, max(gBase, 1e-4), h);
    mediump float dome = ramp * pow(1.0 - h, max(gTop, 0.05));
    mediump float dist = clamp(abs(h - 0.5) / max(mix(0.20, 0.28, sheetW) + 0.30 * cv, 0.16), 0.0, 1.0);
    mediump float lens = 1.0 - pow(max(dist, 1e-4), mix(0.80, 1.75, sheetW));
    mediump float up = clamp((h - coreH) / max(1.0 - coreH, 1e-3), 0.0, 1.0);
    mediump float dn = clamp((coreH - h) / max(coreH, 1e-3), 0.0, 1.0);
    mediump float domeL = ramp * clamp(1.0 - max(pow(max(up, 1e-4), 0.78), pow(max(dn, 1e-4), 0.86) * 0.96), 0.0, 1.0);
    mediump float hs = mix(mix(dome, lens, clamp(gMode, 0.0, 1.0)), domeL, clamp(gMode - 1.0, 0.0, 1.0));
    mediump float sd = mix((cv - (1.0 - hs)) * max(gEdge, 1.0), cv * hs * clamp(gEdge, 0.35, 1.2), iceW);
    mediump float covPow = pow(max(cv, 1e-4), dp);
    mediump float gDens = clamp(sd, 0.0, 1.0) * covPow * smoothstep(0.0, 2.0 / 255.0, cv) * thinMul;
    mediump float vBox = covPow * smoothstep(0.0, 0.18, h) * (1.0 - smoothstep(0.68, 1.0, h));
    sum += clamp(float(mix(vBox, gDens, gOn)) * ds * float(dot(getLayerDensity(vec4(h)), m)), 0.0, 1.0);
  }
  return sum * 0.2;
}
#endif

void main() {
  vec2 uv = uUpscaleOn > 0.5
    ? clamp((floor(gl_FragCoord.xy) * 2.0 + uActiveCell + 0.5) / max(uFullSize, vec2(1.0)), vec2(0.0005), vec2(0.9995))
    : clamp(vUv, vec2(0.0005), vec2(0.9995));
  vec4 ndc = vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec4 viewPos = uInvProj * ndc;
  vec3 viewDir = normalize(viewPos.xyz / max(abs(viewPos.w), 1e-6));
  vec3 rayDir = normalize((uCamToEcef * vec4(viewDir, 0.0)).xyz);

  vec3 camUp = normalize(uCamPosEcef);
  float rayUp = abs(dot(rayDir, camUp));

  // 활성 구름층 전체 수직 범위 및 실제 구름층 두께 합산 (+ 상층 순수 빙정 권운 여부 판별)
  float minAlt = 1e9;
  float maxAlt = -1e9;
  float minLayerThick = 1e9;
  float activeSpan = 0.0;
  bool hasActiveLayer = false;
  bool isHighIceOnly = uOrographicP.x <= 0.001;
  for (int i = 0; i < 4; i++) {
    float ds = i == 0 ? uDensityScales.x : i == 1 ? uDensityScales.y : i == 2 ? uDensityScales.z : uDensityScales.w;
    if (ds > 1e-6) {
      float lo = i == 0 ? uMinHeightsM.x : i == 1 ? uMinHeightsM.y : i == 2 ? uMinHeightsM.z : uMinHeightsM.w;
      float hi = i == 0 ? uMaxHeightsM.x : i == 1 ? uMaxHeightsM.y : i == 2 ? uMaxHeightsM.z : uMaxHeightsM.w;
      float iceL = i == 0 ? uIceFrac.x : i == 1 ? uIceFrac.y : i == 2 ? uIceFrac.z : uIceFrac.w;
      if (hi > lo) {
        hasActiveLayer = true;
        if (lo < 5200.0 || iceL < 0.65) isHighIceOnly = false;
        minAlt = min(minAlt, lo);
        maxAlt = max(maxAlt, hi);
        minLayerThick = min(minLayerThick, hi - lo);
        activeSpan += min((hi - lo) / max(rayUp, 0.14), 16000.0);
      }
    }
  }
  float minLayerPath = minLayerThick < 1e8 ? minLayerThick / max(rayUp, 0.08) : 4000.0;
  if (!hasActiveLayer) isHighIceOnly = false;
  float cloudBaseAlt = minAlt;
  if (uOrographicP.x > 0.001) {
    minAlt = min(minAlt, 0.0);
    maxAlt = max(maxAlt, max(uOrographicP.y, 120.0));
    activeSpan += min(max(uOrographicP.y, 120.0) / max(rayUp, 0.14), 8000.0);
  }
  if (maxAlt <= minAlt) {
    fragColor = vec4(0.0);
    fragDepth = CLOUD_NO_DEPTH;
    return;
  }

  float camR = length(uCamPosEcef);
  float camH = camR - uEarthRadiusM;
  vec2 hitOuter = intersectSphere(uCamPosEcef, rayDir, uEarthRadiusM + maxAlt);
  if (hitOuter.y <= 0.0) {
    fragColor = vec4(0.0);
    fragDepth = CLOUD_NO_DEPTH;
    return;
  }
  vec2 hitInner = intersectSphere(uCamPosEcef, rayDir, uEarthRadiusM + minAlt);
  vec2 hitGround = intersectSphere(uCamPosEcef, rayDir, uEarthRadiusM);

  float tStart = 0.0;
  float tEnd = hitOuter.y;
  bool wantSubCloud = (uGodRayIntensity > 0.001 || uRainShaftIntensity > 0.001) && camH < max(cloudBaseAlt, uRainBaseM);
  // 땅으로 가는 시선: 구름은 없지만 빛내림 · 빗줄기는 땅까지 있음(건너뛰면 눈높이에서 건물이 가로로 갈라져 보임)
  bool groundRay = camH < minAlt && hitGround.x > 0.0 && hitGround.x < hitInner.y;
  if (groundRay) {
    if (!wantSubCloud) {
      fragColor = vec4(0.0);
      fragDepth = CLOUD_NO_DEPTH;
      return;
    }
    tEnd = 0.0;
  } else if (camH < minAlt) {
    tStart = max(0.0, hitInner.y);
    tEnd = hitOuter.y;
  } else if (camH > maxAlt) {
    tStart = max(0.0, hitOuter.x);
    tEnd = hitInner.x > 0.0 ? hitInner.x : hitOuter.y;
  } else {
    tStart = 0.0;
    tEnd = hitGround.x > 0.0 ? min(hitOuter.y, hitGround.x) : hitOuter.y;
  }

  // 지형 거리 및 최대 레이마칭 거리로 상한 자르기 (terM은 소프트 지형 접촉 및 원거리 지평선 분기에도 재사용)
  float terM = 1e12;
  if (uTerrainOn > 0.5) {
    terM = decodeTerrainDistM(texture(tTerrainDist, uv));
  }
  if (groundRay) terM = min(terM, hitGround.x);
#if defined(CLOUD_STAGE_SUB)
  bool stageSkip = !wantSubCloud;
#elif defined(CLOUD_STAGE_FAR)
  bool stageSkip = uFarHorizonOn < 0.5 || terM < 1e11;
#elif defined(CLOUD_STAGE_MARCH)
  bool stageSkip = groundRay;
#else
  bool stageSkip = false;
#endif
  if (stageSkip) {
    fragColor = vec4(0.0);
    fragDepth = CLOUD_NO_DEPTH;
    return;
  }
  float maxAllowed = min(uMaxRayM, terM);
  tEnd = min(tEnd, maxAllowed);
#if defined(CLOUD_STAGE_MARCH)
  if (tEnd <= tStart + 1.0) {
#else
  if (tEnd <= tStart + 1.0 && !wantSubCloud && (uFarHorizonOn < 0.5 || terM < 1e11)) {
#endif
    fragColor = vec4(0.0);
    fragDepth = CLOUD_NO_DEPTH;
    return;
  }

  // 관측점 기준 대표 태양/하늘 조도 (행진당 1회 LUT 조회로 모바일 텍스처 대역폭 절감)
  float midAltKm = clamp((minAlt + maxAlt) * 0.0005, 0.5, 14.0);
  float rMidKm = uEarthRadiusM * 0.001 + midAltKm;
  float muSun = dot(camUp, uSunDir);
  float baseHorMu = -sqrt(max(0.0, 2.0 * midAltKm / (uEarthRadiusM * 0.001)));
  mediump float baseSunVis = smoothstep(baseHorMu - 0.009, baseHorMu + 0.009, muSun);
  mediump vec3 sunTrans = sampleTransmittanceLut(rMidKm, muSun) * cloudSunHazeT(midAltKm, muSun, uHazeP);
  mediump vec3 sunIrrBase = uSolarIrradiance * sunTrans * uSunRadToLum * baseSunVis;
  // Legacy GetSunAndSkyScalarIrradiance 일치: 평면 irradiance_texture × 2π = 스칼라 하늘 조도
  mediump vec3 skyIrr = sampleIrradianceLut(rMidKm, muSun) * (2.0 * PI) * uSkyRadToLum;

  mediump float cosTheta = dot(rayDir, uSunDir);
  mediump float fwdW = smoothstep(0.05, 0.85, cosTheta);
  vec2 fullPx = floor(uv * max(uFullSize, vec2(1.0)));
  float jit = ignJitter(fullPx);

  // 동시 복사 전달: 달빛(uMoonDir, uMoonIrrRatio)을 각도 문턱 없이 물리 조도비로 연속 합산
  float muMoon = dot(camUp, uMoonDir);
  mediump vec3 moonIrrBase = vec3(0.0);
  mediump vec3 moonSkyIrr = vec3(0.0);
  mediump float moonPhaseW = RECIPROCAL_PI4;
  if (uMoonIrrRatio > 1e-9 && muMoon > -0.08) {
    mediump vec3 mSpec = vec3(1.10, 0.98, 0.84);
    mediump vec3 mTrans = sampleTransmittanceLut(rMidKm, muMoon) * cloudSunHazeT(midAltKm, muMoon, uHazeP);
    mediump float mVis = smoothstep(baseHorMu - 0.009, baseHorMu + 0.009, muMoon);
    moonIrrBase = uSolarIrradiance * (uMoonIrrRatio * mVis) * mTrans * uSunRadToLum * mSpec;
    moonSkyIrr = sampleIrradianceLut(rMidKm, muMoon) * (2.0 * PI * uMoonIrrRatio * mVis) * uSkyRadToLum * mSpec;
    mediump float cosMoon = dot(rayDir, uMoonDir);
    moonPhaseW = mix(RECIPROCAL_PI4, hgPhase(cosMoon, 0.68), 0.62);
  }

  // 화소당 8옥타브 물방울/빙정 위상함수 레지스터 사전 계산 (전역 배열 제거)
  mediump vec4 phW0 = vec4(cloudPhase(cosTheta, 1.0, 0.0), cloudPhase(cosTheta, 0.5, 0.0), cloudPhase(cosTheta, 0.25, 0.0), cloudPhase(cosTheta, 0.125, 0.0));
  mediump vec4 phW1 = vec4(cloudPhase(cosTheta, 0.0625, 0.0), cloudPhase(cosTheta, 0.03125, 0.0), cloudPhase(cosTheta, 0.015625, 0.0), cloudPhase(cosTheta, 0.0078125, 0.0));
  mediump vec4 phI0 = vec4(cloudPhase(cosTheta, 1.0, 1.0), cloudPhase(cosTheta, 0.5, 1.0), cloudPhase(cosTheta, 0.25, 1.0), cloudPhase(cosTheta, 0.125, 1.0));
  mediump vec4 phI1 = vec4(cloudPhase(cosTheta, 0.0625, 1.0), cloudPhase(cosTheta, 0.03125, 1.0), cloudPhase(cosTheta, 0.015625, 1.0), cloudPhase(cosTheta, 0.0078125, 1.0));

  mediump vec3 accumLight = vec3(0.0);
  mediump float transmittance = 1.0;
  float firstHitDist = -1.0;
  float firstHitH = minAlt;

#if !defined(CLOUD_STAGE_FAR) && !defined(CLOUD_STAGE_SUB)
  if (tEnd > tStart + 1.0) {
    // 해석적 층간 점프 + 지평선 저각(rain_wave_deck 등 40~100km) 장거리 보폭 보장
    // 순수 상층 빙정 권운(cirrus)은 광학적으로 얇아 투과율 조기 종료가 드물므로 스텝 상한을 44로 제한하고 보폭을 2.2× 확장
    float raySpan = tEnd - tStart;
    int maxStepsClamped = clamp(uMaxSteps, 16, 128);
    if (isHighIceOnly) maxStepsClamped = min(maxStepsClamped, 44);
    float stepsF = float(max(maxStepsClamped, 24));
    float longRayW = smoothstep(18000.0, 75000.0, raySpan);
    float maxBaseStep = mix(240.0, 720.0, longRayW);
    // 보폭 = 광선 길이 × 0.55 / 걸음 수(층 통과 합보다 짧아지지 않게). 2026-12-19 되돌림: 층 통과 합(activeSpan) · min(raySpan, 4 km) 기준은
    // 걸음을 잘게 해 구름 프레임이 14 → 27 ms(맥북 GPU 하네스, docs/wiki/performance.md). 줄무늬는 입구 지터가 맡음.
    float spanForStep = max(activeSpan, raySpan * 0.55);
    float minStepEff = max(uMinStepM, 44.0);
    float baseStep = clamp(spanForStep / stepsF, minStepEff, maxBaseStep);
    if (isHighIceOnly) baseStep = max(baseStep * 2.2, 260.0);
    float distGrow = mix(0.000032, 0.000058, longRayW);
    float emptyStepCap = max(110.0, minLayerPath * 0.38);
    float entryStep = min(baseStep * (1.0 + tStart * distGrow), emptyStepCap);
    float t = tStart + max(entryStep * jit, 10.0 + 2e-4 * tStart);   // 입구 지터를 층 통과 길이의 38% 이하로 제한해 얇은 구름층 건너뜀(흰 점) 방지
    int emptyStreak = 0;
    // 되감기 바닥: 지금 지나는 층의 입구. 층 사이 점프 뒤에도 tStart(맨 아래층 입구)를 쓰면 위층 입구에서 되감기가
    // 층 밖으로 빠지고 → 같은 입구로 다시 점프 → 다시 되감기를 걸음이 바닥날 때까지 되풀이해 위층이 통째로 빠짐(2026-12-19)
    float tLayerIn = tStart;
    bool inCloud = false;
    bool didRewind = false;

    for (int i = 0; i < maxStepsClamped; i++) {
      if (t >= tEnd || transmittance < 0.015) break;

      vec3 pos = uCamPosEcef + rayDir * t;
      float h = length(pos) - uEarthRadiusM;

      // 4개 활성 층 및 계곡 운해 고도 범위 밖이면 다음 활성 층 경계로 1스텝에 점프
      vec4 hChk = step(uMinHeightsM, vec4(h)) * step(vec4(h), uMaxHeightsM) * step(vec4(1e-6), uDensityScales);
      bool inSeaBand = uOrographicP.x > 0.001 && h >= 0.0 && h <= uOrographicP.y;
      if (dot(hChk, vec4(1.0)) < 0.5 && !inSeaBand) {
        inCloud = false;
        didRewind = false;
        emptyStreak = 0;
        float tJump = nextActiveLayerEntryT(uCamPosEcef, rayDir, t, h, tEnd);
        if (tJump >= tEnd) break;
        float jumpStep = min(baseStep * (1.0 + tJump * distGrow), emptyStepCap);
        t = tJump + max(jumpStep * jit, 10.0 + 2e-4 * tJump);
        tLayerIn = tJump;
        continue;
      }

      // 카메라 실거리(t) 기반 보폭 확장: 30km+ 고층 권운(cirrus_only)이 50m 미세 보폭으로 과다 행진하는 현상 방지
      float distScale = 1.0 + t * distGrow;
      float fineStep = baseStep * distScale;

      // 빈 공간 가속(Empty-Space Acceleration): 구름 밖에서 활성 층의 거시 기상장(tMacro)이 모두 비어 있으면 evalCloudDensity 생략 후 4× 보폭 도약
      if (!inCloud && !inSeaBand && uMacroOn > 0.5 && !(uWaveOn > 0.5 && hChk.x > 0.5)) {
        vec3 dRelM = pos - uOriginM;
        vec2 pKmM = vec2(dot(dRelM, uEast), dot(dRelM, uNorth)) * 0.001;
        float invExtKm = 1.0 / max(uMacroExtentM * 0.001, 1.0);
        bool anyMacro = false;
        if (hChk.x > 0.5) {
          if (uMacroBandIdx.x < -0.5) anyMacro = true;
          else {
            mediump vec4 ms = sampleMacroPair(clamp((pKmM + vec2(uMacroDriftU.x, uMacroDriftV.x)) * invExtKm + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
            mediump float mc = uMacroBandIdx.x < 0.5 ? ms.r : uMacroBandIdx.x < 1.5 ? ms.g : ms.b;
            if (mc >= 0.004) anyMacro = true;
          }
        }
        if (!anyMacro && hChk.y > 0.5) {
          if (uMacroBandIdx.y < -0.5) anyMacro = true;
          else {
            mediump vec4 ms = sampleMacroPair(clamp((pKmM + vec2(uMacroDriftU.y, uMacroDriftV.y)) * invExtKm + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
            mediump float mc = uMacroBandIdx.y < 0.5 ? ms.r : uMacroBandIdx.y < 1.5 ? ms.g : ms.b;
            if (mc >= 0.004) anyMacro = true;
          }
        }
        if (!anyMacro && hChk.z > 0.5) {
          if (uMacroBandIdx.z < -0.5) anyMacro = true;
          else {
            mediump vec4 ms = sampleMacroPair(clamp((pKmM + vec2(uMacroDriftU.z, uMacroDriftV.z)) * invExtKm + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
            mediump float mc = uMacroBandIdx.z < 0.5 ? ms.r : uMacroBandIdx.z < 1.5 ? ms.g : ms.b;
            if (mc >= 0.004) anyMacro = true;
          }
        }
        if (!anyMacro && hChk.w > 0.5) {
          if (uMacroBandIdx.w < -0.5) anyMacro = true;
          else {
            mediump vec4 ms = sampleMacroPair(clamp((pKmM + vec2(uMacroDriftU.w, uMacroDriftV.w)) * invExtKm + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
            mediump float mc = uMacroBandIdx.w < 0.5 ? ms.r : uMacroBandIdx.w < 1.5 ? ms.g : ms.b;
            if (mc >= 0.004) anyMacro = true;
          }
        }
        if (!anyMacro) {
          t += fineStep * 4.0;
          continue;
        }
      }

      // 비행 통과(Fly-Through) 근접 마이크로 스텝: 카메라 550m 이내에서는 보폭을 22m까지 축소해 몰입감 확보
      float nearStep = mix(min(22.0, fineStep), fineStep, smoothstep(60.0, 550.0, t));
      float curStep = inCloud ? nearStep : min(fineStep * 1.25, emptyStepCap);
      float footM = max(1.0, t * uPixelAngle);

      mediump float iceF, hFrac, cDepth, cAO, cBeamT;
      mediump float density = evalCloudDensity(pos, h, footM, inCloud, iceF, hFrac, cDepth, cAO, cBeamT);
      if (volBadF(density)) density = 0.0;

      // 산악 지형성 모자구름(Orographic Cap): 산 능선·사면 직전 응결대
      if (uOrographicP.z > 0.001 && uTerrainOn > 0.5 && terM < 1e11 && h > 280.0) {
        float dTer = terM - t;
        float capW = max(uOrographicP.w, 120.0);
        if (dTer > 0.0 && dTer < capW) {
          mediump float capEnv = smoothstep(0.0, capW * 0.28, dTer) * (1.0 - smoothstep(capW * 0.42, capW, dTer));
          mediump float capN = clamp(0.45 + (textureLod(tShape, pos * 0.00035 + uShapeOffset, 0.0).r - 0.7906) * 4.2, 0.0, 1.0);
          mediump float capD = uOrographicP.z * capEnv * capN * 0.14 * uExtUnit;
          if (capD > 1e-6) {
            if (density <= 1e-6) { iceF = 0.0; hFrac = 0.45; cDepth = 0.25; cAO = 0.65; cBeamT = 0.85; }
            density += capD;
          }
        }
      }

      if (density > 1e-6) {
        if (!inCloud) {
          inCloud = true;
          emptyStreak = 0;
          if (!didRewind) {
            didRewind = true;
            t = max(tLayerIn + nearStep * jit, t - curStep * 0.65);
            continue;
          }
        }
        // 근접 비행 통과 몰입 페이드 (t < 95m 에서 클리핑 없이 부드럽게 감싸임)
        if (t < 95.0) {
          density *= smoothstep(10.0, 95.0, t);
          if (density <= 1e-6) { t += curStep; continue; }
        }
        // 소프트 지형 접촉 페이드: 산 사면/능선과 구름이 만날 때 하드 클리핑 경계선 제거
        if (uTerrainOn > 0.5 && terM < 1e11) {
          density *= smoothstep(0.0, clamp(curStep * 2.5, 120.0, 380.0), terM - t);
          if (density <= 1e-6) {
            t += curStep;
            continue;
          }
        }
        // 원거리 2D 지평선 셸과의 연속 핸드오프: 광학두께를 나눠 가짐(3D 1 → 0, 2D 0 → 1, 합 = 1)
        if (uFarHorizonOn > 0.5 && terM > 1e11 && t > uMaxRayM * 0.84) {
          density *= 1.0 - smoothstep(uMaxRayM * 0.84, uMaxRayM, t);
          if (density <= 1e-6) {
            t += curStep;
            continue;
          }
        }
        emptyStreak = 0;
        if (firstHitDist < 0.0) {
          firstHitDist = t;
          firstHitH = h;
        }

        // 고도별 지평선 딥(dip) 및 골든아워/저고도(~16°) 위치별 태양 투과율 LUT 정밀 조회 (물리 태양 시지름+대기굴절 반음영 ±0.5°)
        float horizonMu = -sqrt(max(0.0, 2.0 * max(h, 0.0) / uEarthRadiusM));
        float muLocal = muSun < 0.28 ? dot(normalize(pos), uSunDir) : muSun;
        mediump float sunAltVis = smoothstep(horizonMu - 0.009, horizonMu + 0.009, muLocal);
        mediump vec3 sunIrr;
        if (muSun < 0.28 && sunAltVis > 0.001) {
          float hKm = max(0.0, h * 0.001);
          mediump vec3 localTrans = sampleTransmittanceLut(uEarthRadiusM * 0.001 + hKm, muLocal) * cloudSunHazeT(hKm, muLocal, uHazeP);
          sunIrr = uSolarIrradiance * localTrans * uSunRadToLum * sunAltVis;
        } else {
          sunIrr = sunIrrBase * sunAltVis;
        }

        // 태양 방향 광학두께: 광학적으로 얇은 상층 빙정 권운은 1스텝 해석 근사로 태양 행진 생략 (권운 4배 병목 해소)
        // 이 점에서 해가 지평선 아래(sunAltVis≈0 — 직달·DIFF3D 가 이미 0)면 행진 결과는 빛에 쓰이지 않으므로 같은 해석 근사로 대신함.
        // 2026-12-19 측정: 밤 흐림 27.7 → 15.2 ms(픽셀 동일), 해 진 뒤 흐림 20 → 10 ms(하늘 확산광 항 차이 평균 1~2/255).
        mediump float hasUpperShadow = 0.0;
        mediump float sunTau = 0.0;
        if (sunAltVis <= 0.001 || (iceF > 0.7 && density * curStep < 0.025)) {
          sunTau = density * max(0.0, maxAlt - h) * 0.45 / max(muSun, 0.18);
        } else {
          int sunStepCap = (iceF > 0.7 && density * curStep < 0.06) ? 2 : 4;
          sunTau = marchSunOpticalDepth(pos, h, maxAlt, muSun, jit, sunStepCap, hasUpperShadow);
        }
        sunTau = volBadF(sunTau) ? 8.0 : clamp(sunTau, 0.0, 64.0);
        // 상층 3D 투영 그림자가 작동하면 균일 스칼라 감쇠(cBeamT)를 완화해 햇빛 틈새와 그림자 대비를 자연스럽게 유지
        mediump float effBeamT = hasUpperShadow > 0.5 ? mix(cBeamT, 1.0, 0.72) : cBeamT;

        // 고도별 원거리 태양 투과율(tFarSun R=저층, G=중층, B=상층) 보간
        mediump float farT = 1.0;
        if (uFarSunOn > 0.5 && uFarSunWeight > 0.001) {
          vec3 dRel = pos - uOriginM;
          vec2 fUv = clamp(vec2(dot(dRel, uEast), dot(dRel, uNorth)) / max(2.0 * uFarSunHalfM, 1000.0) + 0.5, vec2(0.0), vec2(1.0));
          mediump vec4 fSample = textureLod(tFarSun, fUv, 0.0);
          mediump float midW = smoothstep(2200.0, 3800.0, h);
          mediump float hiW = max(iceF, smoothstep(6000.0, 7800.0, h));
          mediump float fChan = mix(mix(fSample.r, fSample.g, midW), fSample.b, hiW);
          farT = mix(1.0, clamp(fChan, 0.04, 1.0), uFarSunWeight);
        }

        // Bruneton 15파장 유효 투과 LUT 자체가 단파장 선소광을 물리적으로 반영하므로 인위적 적색 보정 제거
        mediump vec3 sunIrrDirect = sunIrr;

        // 수직 기둥 광학두께 추정 (조각구름 vs 파동장 덱)
        mediump float isWaveDeck = (uWaveOn > 0.5 && h <= uMaxHeightsM.x + 20.0) ? 1.0 : 0.0;
        mediump float hClamped = clamp(hFrac, 0.0, 0.96);
        mediump float tauAbove = isWaveDeck > 0.5
          ? max(0.0, cDepth * uWaveBox.z * uDensityScales.x * uExtUnit)
          : max(0.0, cDepth * uExtUnit * 4.0);
        mediump float tauTotal = tauAbove / max(1.0 - hClamped, 0.12);

        // 복사전달 확산 극한(Diffusion Limit): 광학두께가 두꺼워질수록 다중산란 위상함수가 연속적으로 등방(1/4π)화되어 두꺼운 구름 중심의 역광 핫스팟을 막고 얇은 가장자리 은테(silver lining)만 살림
        mediump float viewTau = -log(max(transmittance, 1e-4));
        mediump float tauPath = sunTau + viewTau + 0.35 * tauTotal;
        mediump float dirFrac = exp(-mix(0.18, 0.34, fwdW) * tauPath);
        mediump vec4 effPh0 = mix(vec4(RECIPROCAL_PI4), mix(phW0, phI0, iceF), dirFrac);
        mediump vec4 effPh1 = mix(vec4(RECIPROCAL_PI4), mix(phW1, phI1, iceF), dirFrac);

        // Oz Volumes 8옥타브 다중산란(gSimT 클램프) + 역광/자기 그늘 대비(THRU_BLOCK 1:1) + Legacy 파우더
        mediump float ms = approxMS(sunTau, cosTheta, effPh0, effPh1);
        mediump float thinRim = exp(-0.55 * sunTau) * exp(-0.45 * viewTau);
        mediump float frontShadow = 1.0 / (1.0 + 0.14 * sunTau + 0.010 * sunTau * sunTau);
        // approxMS 내부 gSimT가 이미 2차 감쇠를 수행하므로 역광 자기음영은 과도한 이중 제곱 감쇠를 피해 밑면 흑화를 방지
        mediump float backShadow = mix(
          max(0.24, 1.0 / (1.0 + 0.24 * sunTau + 0.14 * viewTau)),
          1.0 / (1.0 + 0.12 * sunTau),
          thinRim
        );
        mediump float sunSelfAtten = mix(frontShadow, backShadow, fwdW) * mix(1.0, max(0.48, exp(-0.05 * max(0.0, tauTotal - 2.0))), fwdW * (1.0 - dirFrac));
        mediump float powderMask = 1.0 - smoothstep(0.90, 0.99, cosTheta) * exp(-1.2 * sunTau) * exp(-0.8 * viewTau);
        mediump float powder = mix(1.0, 1.0 - 0.80 * powderMask * exp(-density * 150.0), 1.0 - iceF);

        // ForeScape DIFF3D (두-흐름 다중산란 투과광은 구름 내부에서 등방화되므로 역광 시에도 밑면 확산광 바닥을 유지; 얇은 고층 빙정은 단일산란 위주로 감쇠)
        mediump vec3 diff3DTerm = vec3(0.0);
        if (uDiff3D > 0.0 && isWaveDeck < 0.5) {
          mediump float gT3 = 1.0 / (1.0 + 0.1125 * sunTau);
          mediump float gMu3D = smoothstep(-0.015, 0.20, muLocal);
          mediump float gDiff3DBack = mix(1.0, 0.52 + 0.48 * exp(-0.28 * sunTau), smoothstep(0.10, 0.85, cosTheta));
          mediump float thinIceDiffFade = mix(1.0, smoothstep(0.25, 1.4, tauTotal), smoothstep(0.5, 0.85, iceF));
          diff3DTerm = sunIrrDirect * (uDiff3D * 0.159155 * farT * effBeamT * gMu3D * gDiff3DBack * gT3 * (1.0 - exp(-sunTau)) * thinIceDiffFade);
        }

        // 파동장 덱(rain_wave_deck) 전용 두-흐름 확산장 gJ (경사 광학두께 보정으로 저고도 태양 밑면 과암화 방지)
        mediump vec3 deckDiffTerm = vec3(0.0);
        if (isWaveDeck > 0.5 && tauTotal > 0.01) {
          mediump float muPos = max(0.0, muLocal);
          mediump float gMu0 = sqrt(muPos * muPos + 0.0625 * smoothstep(-0.015, 0.14, muLocal)) * smoothstep(-0.018, 0.035, muLocal);
          mediump float gDsun = genusDiffuseField(tauAbove, tauTotal, 1.0 / max(gMu0, 0.03));
          mediump float gDsky = genusDiffuseField(tauAbove, tauTotal, 2.0);
          mediump float gSunW = 0.428571 * (1.0 + 2.0 * max(0.05, gMu0));
          // sunTau는 경사 경로이므로 수직 tauAbove를 경사 보정(1/mu)한 값과 비교해 외부 구름 그림자만 분리
          mediump float selfSlantTau = tauAbove / max(gMu0, 0.22);
          mediump float gExtShadow = max(0.32, exp(-min(max(0.0, sunTau - selfSlantTau * 0.95) * 0.25, 6.0)));
          mediump float gDiffBacklit = mix(1.0, 0.58 + 0.42 * exp(-0.18 * max(0.0, tauTotal - 1.5)), smoothstep(0.15, 0.88, cosTheta));
          mediump vec3 gJ = (sunIrrDirect * (effBeamT * gExtShadow * gDiffBacklit * gMu0 * gSunW * gDsun) + skyIrr * (0.159155 * gDsky)) * 0.159155;
          mediump float gTn = 1.0 / (1.0 + 0.1125 * tauTotal);
          mediump float gDir = max(0.0, 1.0 + clamp(gTn / max(gDsun, 1e-3), 0.0, 1.0) * dot(rayDir, camUp));
          deckDiffTerm = gJ * gDir;
        }

        // 하늘 확산광 (skyIrr 가 이미 2π 를 포함하므로 1/(4π²) = 0.025330 기준으로 스케일 일치; 얇은 고층 빙정은 밑면 암화 제거)
        mediump float iceThinW = smoothstep(0.45, 0.85, iceF);
        mediump float gAoTerm = max(0.48, exp(-0.34 * cAO * cDepth));
        mediump float gVertAmb = mix(mix(0.58, 0.94, iceThinW), 1.08, smoothstep(0.04, 0.82, hClamped)) * mix(mix(0.65, 0.94, iceThinW), 1.0, gAoTerm);
        mediump float gAntiSolarAmb = mix(mix(0.62, 0.88, iceThinW), 1.0, exp(-0.18 * sunTau));
        mediump float gSkyPhys = (genusDiffuseField(tauAbove, tauTotal, 2.0) + exp(-0.3 * tauAbove)) * 0.025330 * gVertAmb * gAntiSolarAmb;
        mediump float skyGrad = mix(0.58 + 0.42 * hClamped, 0.94 + 0.08 * hClamped, iceThinW) * max(mix(0.50, 0.88, iceThinW), exp(-0.75 * cAO * cDepth));
        mediump float gSkyOld = mix(0.025330, 0.025330 * exp(-0.24 * tauAbove), isWaveDeck) * skyGrad * gAntiSolarAmb;
        mediump float gOverSkyT = mix(0.48, 1.0, cBeamT);
        mediump float gSkyBr = max(gSkyPhys, gSkyOld * gOverSkyT);
        mediump vec3 skyTerm = skyIrr * mix(gSkyBr, gSkyOld, isWaveDeck) * uSkyLightScale;
`;
