/** FIELD_FRAG 조각 3/4 — 이어 붙이면 원래 문자열(줄 단위 경계). 조립은 원본 파일. */
import { FAR_CITY_GROUND_GLSL } from './farCityGlsl';
import { NEAR_GROUND_LIT_GLSL, NEAR_GROUND_WET_GLSL } from './nearDetailGlsl';
import { ROAD_GLSL_COLOR } from './roadPalette';
import { NATURE_FARM_GLSL, NATURE_FOREST_GLSL, NATURE_LIT_GLSL, NATURE_SAND_GLSL } from './natureGlsl';

export const FIELD_FRAG_3 = /* glsl */ `
      // 급경사 암벽(slope > 0.44)과 바람이 강한 볼록 능선은 눈이 미끄러져 암반·식생이 드러나고, 완만한 사면과 골짜기에는 눈이 두껍게 남음
      float ridgeScour = clamp(-localConcavity, 0.0, 0.75) * smoothstep(0.25, 0.65, slope) * 0.35;
      float slopeHold = (1.0 - smoothstep(0.44, 0.84, slope) * 0.80) * (1.0 - ridgeScour);
      // 도심 간선 차도(paveA)는 제설·차량 통행으로 눈이 덜 쌓이고, 인도(paveC)·공원·지붕·산지는 하얗게 덮임
      float roadClear = mix(1.0, 0.22, paveA) * mix(1.0, 0.78, paveC);
      float shoreMelt = smoothstep(0.4, 2.4, elevF);
      snowDrift = clamp(0.88 + 0.24 * tn_noise(wGround / 24.0 + 11.4) + 0.08 * voxelGrain, 0.72, 1.15);
      snowMask = clamp(baseSnow * slopeHold * roadClear * shoreMelt * (1.0 - waterMix), 0.0, 0.96);
    }
    rainWet = uRainWetness * (1.0 - smoothstep(0.65, 1.35, slope)) * (1.0 - waterMix) * (1.0 - snowMask);
  }
  // ── 전역 경량 바이옴(사막·화산·열대·아한대) · 계절 위상 · 높이 기반 스플랫 블렌딩 ──
  float biomeArid = clamp(uBiomeParams.x, 0.0, 1.0);
  float biomeVolc = clamp(uBiomeParams.y, 0.0, 1.0);
  float biomeTrop = clamp(uBiomeParams.z, 0.0, 1.0);
  float biomeBor  = clamp(uBiomeParams.w, 0.0, 1.0);
  float tempW = clamp(uTemperateFactor * (1.0 - biomeArid * 0.45), 0.0, 1.0);
  float springW = seasonBell(uSeasonPhase, 0.26, 0.16) * tempW;
  float autumnW = seasonBell(uSeasonPhase, 0.78, 0.17) * tempW;
  float winterW = seasonBell(uSeasonPhase, 0.02, 0.17) * tempW;

  // 화산대 고지대 화산쇄설물/현무암 원뿔 노출 보강 (수목한계선 이상 + 급경사에서만)
  float volcConeRock = biomeVolc * smoothstep(treelineM - 100.0, treelineM + 450.0, vElevM) * smoothstep(0.42, 0.85, slope) * 0.75;
  rockMask = clamp(max(rockMask, volcConeRock), 0.0, 1.0);

  // 재질별 절차적 높이장(Height-based Splat Blending 용 — 거시 옥타브 포함해 경계가 부드럽게 번짐)
  float macroBlendN = tn_noise(wGround / 140.0 + vec2(3.7, 11.9));
  float strataWarp = tn_noise(wGround / 65.0 + vec2(4.1, 8.3)) * 5.2 + tn_noise(wGround / 22.0 + vec2(13.2, 5.7)) * 2.4;
  float strataWave = sin(elevF * 0.34 + strataWarp);
  float hRock = 0.22 * macroBlendN
              + 0.38 * tn_noise(wGround / 22.0 + vec2(11.2, 3.7))
              + 0.40 * tn_noise(wGround / 6.5 + vec2(6.4, 15.8));
  float hForest = 0.24 * macroBlendN
                + 0.38 * tn_noise(wGround / 26.0 + vec2(2.9, 17.4))
                + 0.38 * tn_noise(wGround / 8.0 + vec2(14.1, 5.2));
  float sandRippleVis = smoothstep(1.0, 3.0, 4.0 / pixG);
  float sandRipple = mix(0.5, 0.5 + 0.5 * sin(dot(wGround, vec2(0.76, 0.65)) * 1.45 + tn_noise(wGround / 12.0) * 3.2), sandRippleVis);
  float hSand = 0.45 * tn_noise(wGround / 18.0 + vec2(18.4, 9.1))
              + 0.20 * macroBlendN
              + 0.35 * sandRipple;
  float hGrass = 0.22 * macroBlendN
               + 0.38 * tn_noise(wGround / 16.0 + vec2(8.7, 21.3))
               + 0.40 * tn_noise(wGround / 5.0 + vec2(3.3, 12.6));

  // 암반·적설 높이 기반 스플랫 경계 보정 (좁은 전이폭으로 저해상도 에어브러시 번짐 억제)
  rockMask = splatHeightBlend(rockMask, hForest, hRock, 0.22);
  if (snowMask > 0.001) {
    float hSnow = clamp(((snowDrift - 0.72) / 0.43) * 0.50 + 0.30 * macroBlendN + 0.20 * tn_noise(wGround / 16.0 + vec2(9.1, 2.7)), 0.0, 1.0);
    snowMask = splatHeightBlend(snowMask, mix(hForest, hRock, rockMask), hSnow, 0.48);
  }

  // 산지 판정: 근거리 평지(40~100m 도시·평야)에는 숲이 번지지 않게 유지하면서,
  // 2.0~3.6 km 밖 demFar 평활화 구간에서는 완만해진 산비탈(slope 0.06~0.15, 고도 68~245 m)도 산림으로 판정합니다.
  float farDemW = smoothstep(2000.0, 3600.0, vDistM);
  float mountainRelief = clamp(max(
    smoothstep(mix(0.15, 0.06, farDemW), mix(0.30, 0.15, farDemW), slope),
    max(smoothstep(mix(160.0, 68.0, farDemW), mix(300.0, 165.0, farDemW), elevF)
          * smoothstep(mix(0.05, 0.025, farDemW), mix(0.14, 0.085, farDemW), slope),
        smoothstep(mix(260.0, 135.0, farDemW), mix(420.0, 245.0, farDemW), elevF))
  ), 0.0, 1.0);
  float shoreClear = smoothstep(1.8, 7.0, elevF);
  float nonNat = clamp(max(max(urbanMask, paveAny), max(wet, waterMix)), 0.0, 1.0);
  float natClear = (1.0 - snowMask) * (1.0 - nonNat);

  // 모래사장 + 사막 사구: MVT 모래/해변(lcWeights.a) + 해안선 SDF(terrainAttr.g) + 건조 사막 완경사(biomeArid)
  float desertDune = biomeArid * (1.0 - smoothstep(0.18, 0.48, slope)) * (0.68 + 0.32 * tn_noise(wGround / 340.0 + vec2(5.1, 12.8)));
${NATURE_SAND_GLSL}  float sandMaskRaw = clamp(max(max(lcWeights.a, terrainAttr.g * 0.85), desertDune) * natClear * (1.0 - rockMask * 0.80), 0.0, 1.0);
  float sandMask = splatHeightBlend(sandMaskRaw, mix(hGrass, hForest, mountainRelief), hSand, 0.18);
  // 논밭(B): MVT 토지피복 채널
  float farmMask = clamp(lcWeights.b * natClear * (1.0 - rockMask) * (1.0 - sandMask), 0.0, 1.0);
  // 숲: 실제 산지(mountainRelief) + MVT 숲(R) + 공원(G) 내 자연 수목 군락에만 적용합니다.
  float aridForestSuppress = 1.0 - biomeArid * 0.88;
  float parkGroveN = 0.65 * tn_noise(wGround / 55.0 + vec2(8.3, 14.7)) + 0.35 * tn_noise(wGround / 18.0 + vec2(2.1, 9.4));
  float parkForest = lcWeights.g * smoothstep(0.36, 0.62, parkGroveN) * (1.0 - sandMask) * aridForestSuppress;
  float mtnForest = mountainRelief * shoreClear * (1.0 - clamp(sandMask + farmMask + lcWeights.g * 0.35, 0.0, 1.0)) * aridForestSuppress;
${NATURE_FOREST_GLSL}  float forestBase = max(mtnForest, max(lcWeights.r * (1.0 - sandMask), parkForest));
  float forestMask = clamp(splatHeightBlend(forestBase, hGrass, hForest, 0.20) * (1.0 - rockMask) * natClear, 0.0, 1.0);
  // 초원/공원: 명시적 공원·녹지(G)뿐 아니라 숲·도시·농경지·모래·암반이 아닌 나머지 평지 자연 지반을 초원 느낌으로 채웁니다.
  float openMeadowDefault = natClear * (1.0 - rockMask) * (1.0 - sandMask) * (1.0 - farmMask) * (1.0 - forestMask) * (1.0 - biomeArid * 0.75);
  float grassMaskRaw = clamp(max(lcWeights.g * natClear * (1.0 - rockMask) * (1.0 - sandMask) * (1.0 - farmMask) * (1.0 - forestMask), openMeadowDefault), 0.0, 1.0);
  float grassMask = splatHeightBlend(grassMaskRaw, hForest, hGrass, 0.20);
  float rockNatMask = clamp(rockMask * natClear, 0.0, 1.0);
  float valleyMoist = terrainAttr.a; // >0.5 계곡 습윤, <0.5 능선 건조

  // 해안 3단 모래(젖은 띠→습윤 띠→마른 모래) 및 해안 절벽 파도 물보라 젖은 암반 띠 + Triplanar 지층 음영
  float dampBeach = (uDemValid > 0.5 && isSeaZone)
    ? smoothstep(0.0, max(0.05, uWetBandM * 0.7), elevF)
      * (1.0 - smoothstep(max(0.15, uWetBandM * 0.9), max(0.6, uWetBandM * 2.4), elevF)) * sandMask * (1.0 - desertDune * 0.8)
    : 0.0;
  float coastCliffWet = (uDemValid > 0.5 && isSeaZone)
    ? terrainAttr.r * smoothstep(0.46, 0.88, slope)
      * (1.0 - smoothstep(0.0, max(1.2, uWetBandM * 2.6), elevF)) * rockNatMask
    : 0.0;
  float strataCombined = mix(0.5 + 0.5 * strataWave, cliffStrataRelief, smoothstep(0.52, 1.05, slope));
  float rockStrataShade = mix(1.0, 0.93 + 0.14 * strataCombined, smoothstep(0.58, 1.15, slope) * smoothstep(1.0, 3.0, 12.0 / pixG));

  // 논밭 절차적 필지 구획(52×34m) · 논두렁 경계 · 이랑(furrow) · 봄철 담수 논 반사
  float farmBorder = 0.0;
  float farmFurrow = 0.5;
  float farmPaddyWet = 0.0;
  vec3 farmPlotColor = vec3(0.058, 0.072, 0.032);
  float natFarmTone = 0.5, natFarmEdge = 99.0;
  if (farmMask > 0.001) {
    vec2 farmP = mat2(0.96, -0.28, 0.28, 0.96) * wGround;
    vec2 farmSz = vec2(52.0, 34.0);
${NATURE_FARM_GLSL}    vec2 plotUv = farmP / farmSz;
    vec2 plotId = floor(plotUv);
    vec2 plotF = fract(plotUv);
    float plotR1 = tn_hash(plotId + vec2(5.7, 2.3));
    float plotR2 = tn_hash(plotId + vec2(17.1, 31.9));
#ifdef NATURE
    natFarmTone = plotR2; natFarmEdge = natDist.y * 215.0;
#endif
    float edgeDist = min(min(plotF.x, 1.0 - plotF.x) * farmSz.x, min(plotF.y, 1.0 - plotF.y) * farmSz.y);
    float borderVis = smoothstep(1.0, 3.0, 3.5 / pixG);
    farmBorder = (1.0 - smoothstep(0.55, 1.65, edgeDist)) * borderVis;
    float furrowAxis = plotR2 > 0.5 ? (plotF.x * farmSz.x) : (plotF.y * farmSz.y);
    float furrowVis = smoothstep(1.0, 3.0, 2.2 / pixG);
    farmFurrow = mix(0.5, 0.5 + 0.5 * sin(furrowAxis * 2.85), furrowVis);
    // 계절별 논밭 선형 알베도: 여름(녹색 작물), 봄(담수 논 + 갈아엎은 흙), 가을(황금 벼 + 추수 밭), 겨울(휴경지 갈색 흙)
    vec3 farmSummer = mix(vec3(0.042, 0.074, 0.026), vec3(0.068, 0.078, 0.034), plotR1);
    vec3 farmSpringDry = mix(vec3(0.064, 0.056, 0.038), vec3(0.056, 0.072, 0.034), plotR2);
    vec3 farmSpringWet = vec3(0.026, 0.036, 0.038);
    float isPaddy = smoothstep(0.62, 0.42, plotR1);
    farmPaddyWet = farmMask * springW * isPaddy * (1.0 - farmBorder);
    vec3 farmAutumn = mix(vec3(0.118, 0.094, 0.036), vec3(0.084, 0.064, 0.036), smoothstep(0.58, 0.78, plotR1));
    vec3 farmWinter = mix(vec3(0.068, 0.056, 0.040), vec3(0.052, 0.046, 0.036), plotR1);
    farmPlotColor = mix(farmSummer, mix(farmSpringDry, farmSpringWet, isPaddy), springW);
    farmPlotColor = mix(farmPlotColor, farmAutumn, autumnW);
    farmPlotColor = mix(farmPlotColor, farmWinter, winterW);
    farmPlotColor *= mix(0.92, 1.08, farmFurrow);
    farmPlotColor = mix(farmPlotColor, vec3(0.046, 0.044, 0.032), farmBorder * 0.72);
  }

  // ── 거시 숲 캐노피 디테일 (원형 수관 돔 + 바이옴·계절 형상 분기 + 태양 방향 자체 그림자) ──
  // 68 m 단위의 거친 0/1 얼룩 대신 완만한 군락 비율(0.32..0.68)과 나무 개체별 변주(canopyCrownTint)를 섞어 혼효림이 자연스럽게 섞이게 합니다.
  float canopyStandN = 0.55 * tn_noise(wGround / 68.0 + vec2(19.3, 7.1)) + 0.45 * tn_noise(wGround / 16.0 + vec2(5.2, 13.8));
  float decidBase = mix(0.32, 0.68, smoothstep(0.20, 0.80, canopyStandN))
                  * (1.0 - smoothstep(1100.0, 1700.0, vElevM) * 0.65)
                  * (1.0 - biomeBor * 0.72) * (1.0 - biomeTrop * 0.85);
  float coniferW = clamp(max(biomeBor * 0.88, smoothstep(850.0, 1650.0, vElevM) * 0.72) + (1.0 - decidBase) * 0.38 * (1.0 - biomeTrop), 0.0, 1.0);
  float winterBare = clamp(winterW * decidBase, 0.0, 1.0);

  float canopyCreviceAo = 1.0;
  float canopySunOcc = 1.0;
  float canopyCrownTint = 0.5;
  float canopyCrownTop = 0.5;
  vec3 viewToEye = -normalize(vViewDir);
  {
    float canopyDetailW = (1.0 - styOn) * forestMask * (1.0 - snowMask * 0.75) * smoothstep(1.0, 3.0, 12.0 / pixG) * (1.0 - smoothstep(1600.0, 4800.0, vDistM));
    if (canopyDetailW > 0.001) {
      vec3 crownNormDelta = vec3(0.0);
      tc_evalCanopy(
        wGround, elevF, n, slope, viewToEye, sun, pixG, vDistM, canopyDetailW,
        coniferW, winterBare, biomeTrop, biomeArid,
        crownNormDelta, canopyCreviceAo, canopySunOcc, canopyCrownTint, canopyCrownTop
      );
      n = normalize(n + crownNormDelta);
      ndlSunDot = dot(n, sun);
      ndlSunRaw = max(0.0, ndlSunDot);
      ndl = ndlSunRaw * sunVis * canopySunOcc;
      ndlMoonDot = dot(n, moon);
      ndlMoonRaw = max(0.0, ndlMoonDot);
      ndlMoon = ndlMoonRaw * moonVis;
    }
    // 중·원거리(1.0 km ~ 34 km) 3옥타브 산림 거시 수관 텍스처(16 m / 42 m / 115 m): 4배 줌 원경에서도 민둥산 느낌을 없애고 수목 군락 결·음영·혼효림 색조 변주를 유지합니다.
    float farForestW = (1.0 - styOn) * forestMask * (1.0 - snowMask * 0.75)
                     * smoothstep(650.0, 1900.0, vDistM)
                     * (1.0 - smoothstep(20000.0, 35000.0, vDistM));
    if (farForestW > 0.001) {
      float vis0 = smoothstep(0.85, 2.4, 16.0 / pixG);
      float visA = smoothstep(0.85, 2.5, 42.0 / pixG);
      float visB = smoothstep(0.85, 2.6, 115.0 / pixG);
      float wSum = 0.42 * vis0 + 0.36 * visA + 0.22 * visB;
      float farGain = farForestW * max(vis0, max(visA, visB * 0.90));
      if (farGain > 0.001 && wSum > 1e-4) {
        vec2 p0 = (TN_ROT * wGround) / 16.0 + vec2(4.1, 13.7);
        vec2 pA = wGround / 42.0 + vec2(2.3, 8.9);
        vec2 pB = wGround / 115.0 + vec2(11.3, 7.7);
        float c0 = vis0 > 0.01 ? tn_gnoise(p0) : 0.5;
        float cA = tn_gnoise(pA);
        float cB = tn_noise(pB);
        float h0 = c0 * 0.42 * vis0 + cA * 0.36 * visA + cB * 0.22 * visB;
        float hX = (vis0 > 0.01 ? tn_gnoise(p0 + TN_ROT[0] * 0.28) : 0.5) * 0.42 * vis0
                 + tn_gnoise(pA + vec2(0.26, 0.0)) * 0.36 * visA
                 + tn_noise(pB + vec2(0.22, 0.0)) * 0.22 * visB;
        float hZ = (vis0 > 0.01 ? tn_gnoise(p0 + TN_ROT[1] * 0.28) : 0.5) * 0.42 * vis0
                 + tn_gnoise(pA + vec2(0.0, 0.26)) * 0.36 * visA
                 + tn_noise(pB + vec2(0.0, 0.22)) * 0.22 * visB;
        vec2 gFar = vec2(h0 - hX, h0 - hZ) / wSum;
        vec3 farNormDelta = vec3(gFar.x, 0.0, gFar.y) * (2.35 * farGain);
        n = normalize(n + farNormDelta);
        ndlSunDot = dot(n, sun);
        ndlSunRaw = max(0.0, ndlSunDot);
        ndl = ndlSunRaw * sunVis * canopySunOcc;
        ndlMoonDot = dot(n, moon);
        ndlMoonRaw = max(0.0, ndlMoonDot);
        ndlMoon = ndlMoonRaw * moonVis;

        float clumpVal = clamp(h0 / wSum, 0.0, 1.0);
        canopyCreviceAo *= mix(1.0, mix(0.42, 1.12, smoothstep(0.16, 0.84, clumpVal)), farGain);
        canopyCrownTop = mix(canopyCrownTop, smoothstep(0.20, 0.82, clumpVal), farGain * 0.88);
        canopyCrownTint = mix(canopyCrownTint, clamp(0.45 * cB + 0.35 * cA + 0.20 * c0, 0.0, 1.0), farGain * 0.82);
      }
    }
  }

  // 계절 + 전역 바이옴별 숲·초원·모래·암반 선형 기준 알베도
  float decidShare = clamp(decidBase * mix(0.75, 1.25, canopyCrownTint), 0.0, 1.0);
  float canopyVar = (0.94 + 0.12 * tn_noise(wGround / 180.0 + vec2(7.3, 19.1)))
                  * mix(1.04, 0.94, valleyMoist)
                  * (0.90 + 0.20 * canopyCrownTint) * canopyCreviceAo;
  vec3 forestBaseCol = vec3(0.022, 0.036, 0.020);
  forestBaseCol = mix(forestBaseCol, vec3(0.014, 0.038, 0.016), biomeTrop * 0.85);
  forestBaseCol = mix(forestBaseCol, vec3(0.016, 0.030, 0.022), biomeBor * 0.80);
  // 수관 꼭대기(따뜻한 양지 잎) vs 수관 깊은 틈새(차갑고 어두운 청녹 그늘) 색조 분화
  forestBaseCol *= mix(vec3(0.88, 0.96, 1.06), vec3(1.08, 1.04, 0.88), canopyCrownTop);
  vec3 forestSpring = vec3(0.030, 0.048, 0.020);
  vec3 forestAutumn = mix(vec3(0.064, 0.036, 0.015), vec3(0.078, 0.054, 0.016), clamp(tn_noise(wGround / 140.0 + vec2(4.4, 13.2)) * 0.55 + canopyCrownTint * 0.45, 0.0, 1.0));
  vec3 forestWinter = vec3(0.029, 0.026, 0.022);
  vec3 forestSeasonCol = mix(forestBaseCol, forestSpring, springW * decidShare * 0.65);
  forestSeasonCol = mix(forestSeasonCol, forestAutumn, autumnW * decidShare * 0.85);
  forestSeasonCol = mix(forestSeasonCol, forestWinter, winterW * decidShare * 0.82);

  vec3 grassSeasonCol = vec3(0.044, 0.072, 0.029);
  grassSeasonCol = mix(grassSeasonCol, vec3(0.034, 0.066, 0.024), biomeTrop * 0.75);
  grassSeasonCol = mix(grassSeasonCol, vec3(0.056, 0.058, 0.030), biomeBor * 0.65);
  grassSeasonCol = mix(grassSeasonCol, vec3(0.098, 0.084, 0.048), biomeArid * 0.75);
  grassSeasonCol = mix(grassSeasonCol, vec3(0.052, 0.084, 0.032), springW * 0.65);
  grassSeasonCol = mix(grassSeasonCol, vec3(0.070, 0.068, 0.032), autumnW * 0.70);
  grassSeasonCol = mix(grassSeasonCol, vec3(0.066, 0.056, 0.034), winterW * 0.88);

  // 모래·암반 기준 색 (화산대 현무암/검은 모래, 사막 적황토 사구/사암 반영)
  vec3 sandBaseCol = vec3(0.165, 0.145, 0.110);
  sandBaseCol = mix(sandBaseCol, vec3(0.205, 0.148, 0.092), biomeArid * 0.85);
  sandBaseCol = mix(sandBaseCol, vec3(0.042, 0.040, 0.042), biomeVolc * 0.78 * (1.0 - biomeArid * 0.6));
  vec3 rockBaseCol = vec3(0.072, 0.076, 0.082);
  rockBaseCol = mix(rockBaseCol, vec3(0.118, 0.082, 0.056), biomeArid * 0.85);
  vec3 volcBasalt = mix(vec3(0.028, 0.028, 0.032), vec3(0.052, 0.036, 0.030), smoothstep(0.55, 0.85, strataCombined));
  rockBaseCol = mix(rockBaseCol, volcBasalt, biomeVolc * 0.88);

  // 비볼륨(폴백) 경로용 알베도에 바이옴·계절·토지피복·해안 질감 반영
  vec3 albForestSeason = uAlbedo * (forestSeasonCol / vec3(0.022, 0.036, 0.020)) * vec3(0.42, 0.62, 0.40);
  vec3 albGrass = uAlbedo * (grassSeasonCol / vec3(0.044, 0.068, 0.030)) * vec3(0.62, 0.88, 0.50);
  vec3 albFarm = uAlbedo * (farmPlotColor / vec3(0.058, 0.072, 0.032)) * vec3(0.90, 0.88, 0.56);
  vec3 albSand = uAlbedo * (sandBaseCol / vec3(0.165, 0.145, 0.110)) * vec3(1.42, 1.32, 1.08) * mix(0.95, 1.05, sandRipple) * mix(1.0, 0.72, dampBeach);
  vec3 albRockBiome = uAlbedo * (rockBaseCol / vec3(0.072, 0.076, 0.082)) * vec3(1.12, 1.18, 1.28);
  alb = mix(alb, albRockBiome, rockNatMask);
  alb = mix(alb, albForestSeason * canopyVar, forestMask);
  alb = mix(alb, albGrass * mix(1.04, 0.92, valleyMoist), grassMask);
  alb = mix(alb, albFarm, farmMask);
  alb = mix(alb, albSand, sandMask);
  alb *= mix(1.0, rockStrataShade * mix(1.0, 0.54, coastCliffWet), rockNatMask);
  vec3 albSnow = vec3(0.28, 0.31, 0.36) * snowDrift;
  alb = mix(alb, albSnow, snowMask);
  if (rainWet > 0.001) {
    alb *= mix(1.0, mix(0.72, 0.58, paveAny), rainWet);
  }

  // 표면별 물리 산란 거칠기(Oren-Nayar σ) 및 수관 자기그림자/다중산란 계수:
  //   - 숲(나무 산): σ=0.85, 역광 시 나무 수관 뒤쪽 그림자가 보여 반사 급감(0.54×), 정광 시 핫스팟(1.06×), 하늘빛 수관 내부 포획(0.72×)
  //   - 돌산(암반): σ=0.52, 거친 광물 확산(역광 0.88× ~ 정광 1.04×), 하늘빛 개방(0.96×)
  //   - 눈 덮인 산: σ=0.20, 적설 내부 다중산란(wrap) + 역광 전방산란(1.08×), 높은 하늘빛 되반사(1.15×)
  float surfSigma = mix(0.45, 0.52, rockNatMask);
  surfSigma = mix(surfSigma, 0.85, forestMask);
  surfSigma = mix(surfSigma, 0.20, snowMask);
  surfSigma = mix(surfSigma, 0.30, nonNat);

  float vDotSun = dot(viewToEye, sun);
  float onSun = mountainOrenNayarRatio(n, sun, viewToEye, surfSigma);
  float backLitW = smoothstep(0.15, -0.65, vDotSun);
  float forestPhaseSun = mix(0.54, 1.06, smoothstep(-0.85, 0.85, vDotSun)) * mix(1.0, mix(0.70, 1.0, smoothstep(0.05, 0.55, ndlSunRaw)), backLitW);
  float rockPhaseSun = mix(0.88, 1.04, smoothstep(-0.85, 0.85, vDotSun));
  float snowPhaseSun = mix(1.08, 0.96, smoothstep(-0.85, 0.85, vDotSun));
  float phaseSun = mix(1.0, rockPhaseSun, rockNatMask);
  phaseSun = mix(phaseSun, forestPhaseSun, forestMask);
  phaseSun = mix(phaseSun, snowPhaseSun, snowMask);
  phaseSun = mix(phaseSun, 1.0, nonNat);
  // 낮은 해(일출·일몰, 고도 < 22°)에서 숲 수관·거친 사면의 수직 면이 수평에 가까운 햇빛을 정면으로 받는 효과(그늘·등진 사면은 0 유지)
  float lowSunW = smoothstep(0.38, 0.03, max(0.0, sin(uSunAltRad)));
  float roughSurf = clamp(forestMask + rockNatMask * 0.65 + (1.0 - forestMask - rockNatMask) * 0.45, 0.0, 1.0) * (1.0 - waterMix);
  float grazingCatch = pow(ndlSunRaw, 0.52) * smoothstep(0.0, 0.14, ndlSunRaw);
  float ndlSunEff = mix(ndlSunRaw, max(ndlSunRaw, grazingCatch), lowSunW * roughSurf * 0.85);
#ifdef TERRAIN_LIT_OUT
  // 볼륨 합성(volumetricShaders.ts)이 vtCloudEffT를 한 번 곱하므로, 여기서는 구름 그림자(cloudT)를 중복 곱하지 않고 지형·건물 그림자만 반영
  float sunVisLit = 1.0 - shade;
  float moonVisLit = 1.0 - moonShade;
#else
  float sunVisLit = sunVis;
  float moonVisLit = moonVis;
#endif
  float snowWrapSun = clamp((ndlSunDot + 0.16) / 1.16, 0.0, 1.0) * sunVisLit;
  float ndlScatSun = mix(ndlSunEff * sunVisLit * canopySunOcc * onSun * phaseSun, max(ndlSunEff * sunVisLit * canopySunOcc * onSun * phaseSun, snowWrapSun * 0.92), snowMask * 0.34);

  float vDotMoon = dot(viewToEye, moon);
  float onMoon = mountainOrenNayarRatio(n, moon, viewToEye, surfSigma);
  float backLitMoonW = smoothstep(0.15, -0.65, vDotMoon);
  float forestPhaseMoon = mix(0.56, 1.05, smoothstep(-0.85, 0.85, vDotMoon)) * mix(1.0, mix(0.72, 1.0, smoothstep(0.05, 0.55, ndlMoonRaw)), backLitMoonW);
  float rockPhaseMoon = mix(0.88, 1.04, smoothstep(-0.85, 0.85, vDotMoon));
  float snowPhaseMoon = mix(1.08, 0.96, smoothstep(-0.85, 0.85, vDotMoon));
  float phaseMoon = mix(1.0, rockPhaseMoon, rockNatMask);
  phaseMoon = mix(phaseMoon, forestPhaseMoon, forestMask);
  phaseMoon = mix(phaseMoon, snowPhaseMoon, snowMask);
  phaseMoon = mix(phaseMoon, 1.0, nonNat);
  float snowWrapMoon = clamp((ndlMoonDot + 0.16) / 1.16, 0.0, 1.0) * moonVisLit;
  float ndlScatMoon = mix(ndlMoonRaw * moonVisLit * onMoon * phaseMoon, max(ndlMoonRaw * moonVisLit * onMoon * phaseMoon, snowWrapMoon * 0.92), snowMask * 0.34);

  // 확산 하늘빛에 대한 표면별 흡수/다중산란 배율 (숲 수관 내부 포획 vs 암반 vs 적설)
  float ambTrapScale = mix(1.0, 0.96, rockNatMask);
  ambTrapScale = mix(ambTrapScale, 0.72, forestMask);
  ambTrapScale = mix(ambTrapScale, 1.15, snowMask);

#ifdef TERRAIN_LIT_OUT
  // §129 볼륨 하늘 — 색 대신 **알베도(선형)와 햇빛 몫**을 적습니다. §157 부터 둘째 출력에 하늘빛 몫·젖음·구름 투과를 더합니다.
  //
  // ⚠ 알베도는 **sqrt 로 적습니다.** 땅 알베도가 0.05 안팎이라 8비트에 선형으로 담으면 단계가 값의 8% 입니다 —
  //   어두운 땅이 층지고 흙·암반·젖은 물가의 비율 차이(×0.52~×1.3)가 정수 몇 칸으로 뭉개졌습니다. 볼륨 하늘의 대기 효과가
  //   제곱해서 읽습니다(volumetricScene.ts 의 vtAlb).
  float sunLum = dot(uSunRadiance, vec3(0.2126, 0.7152, 0.0722));
  float surfLum = dot(uSurfaceIrr, vec3(0.2126, 0.7152, 0.0722));
  float moonLum = dot(uMoonRadiance, vec3(0.2126, 0.7152, 0.0722));
  float moonShare = moonLum / max(max(sunLum, surfLum) + moonLum, 1e-6);
  float litFactor = clamp(mix(ndlScatSun, ndlScatMoon, moonShare), 0.0, 1.0);
  float rockMaskHi = nearW > 0.001 ? mix(rockMask, tn_hblend(rockMask, detailH, detailRockH), nearW) : rockMask;
  float forestMaskHi = clamp(splatHeightBlend(forestBase, hGrass, hForest, 0.24) * (1.0 - rockMaskHi) * (1.0 - snowMask) * (1.0 - nonNat), 0.0, 1.0);
  float grassMaskHi = clamp(max(grassMask, (1.0 - snowMask) * (1.0 - nonNat) * (1.0 - rockMaskHi) * (1.0 - sandMask) * (1.0 - farmMask) * (1.0 - forestMaskHi) * (1.0 - biomeArid * 0.75)), 0.0, 1.0);
  if (nearW > 0.001) {
    alb = mix(albSoil, albRock, rockMaskHi);
    alb = mix(alb, albGrass * mix(1.04, 0.92, valleyMoist), grassMaskHi);
    alb = mix(alb, albForest * canopyVar, forestMaskHi);
    alb = mix(alb, alb * 0.52, wet);
    alb = mix(alb, albUrban, urbanMask);
    alb = mix(mix(mix(alb, albConcrete, paveC), albRoadEdge, roadEdgeLine), albAsphalt, paveA);
    alb *= 1.0 + voxelGrain * 0.055 * voxelPaveScale;
    alb = mix(alb, albSnow, snowMask);
  }

  // ── 알베도 얼룩 + 초근접 입자감 ─────────────────────────────────────────
  // 원거리 3겹은 기존과 같이 유지해 산 풍경을 보존하고, 중간·근거리 옥타브는 회전/Gradient Noise + 0.13m/0.04m
  // 2겹을 추가해 발밑(0.6~95m)의 흐린 얼룩을 자갈·풀·토양 알갱이로 쪼갭니다.
  float mot = 0.0;
  if (uLookMottle > 0.001) {
    float Lc = 120.0, ampC = 0.35;
    vec2 mg = wGround;
    for (int o = 0; o < 8; o++) {
      float vis = smoothstep(1.0, 3.0, Lc / pixG);
      if (o >= 6) vis *= nearW;
      if (vis > 0.001) {
        float nVal = o < 3 ? tn_noise(wGround / Lc + 17.3 * float(o))
                           : tn_gnoise(mg / Lc + vec2(17.3, 11.7) * float(o));
        mot += (nVal - 0.5) * ampC * vis;
      }
      Lc *= 0.32;
      ampC = min(0.5, ampC * 1.16);
      mg = TN_ROT * mg;
    }
  }
  float slopeFlat = 1.0 - smoothstep(0.03, 0.18, slope);
  float slopeFlat0 = 1.0 - smoothstep(0.35, 0.8, slope);   // 군락은 급사면(암반)만 아니면 어디서나
  // 지형 고도·볼록도(능선/계곡)에 따른 깨끗한 그라데이션만 부여하고 노이즈 얼룩은 배제
  float elevTint = clamp(vElevM / 650.0, 0.0, 1.0);
  vec3 albL = mix(alb, alb * vec3(0.92, 0.98, 1.06), elevTint * (1.0 - urbanMask) * (1.0 - paveAny));
  albL *= 1.0 + 0.18 * (convex - 0.5) * (1.0 - 0.85 * paveAny);
  if (uLookMottle > 0.001) {
    albL *= 1.0 + uLookMottle * mix(mix(vec3(0.50, 0.34, -0.12), vec3(0.15, 0.15, 0.15), urbanMask), vec3(0.03), paveAny) * mot;
    vec2 patchG = wGround + nearWarp * (1.2 * nearW);
    float shrub = clamp(smoothstep(0.58, 0.64, tn_noise(patchG / 46.0 + 9.1)) * smoothstep(1.0, 3.0, 46.0 / pixG)
                      + smoothstep(0.62, 0.68, tn_noise(patchG / 9.5 + 23.7)) * smoothstep(1.0, 3.0, 9.5 / pixG) * 0.7, 0.0, 1.0);
    float bare = smoothstep(0.62, 0.68, tn_noise(patchG / 23.0 + 51.3)) * smoothstep(1.0, 3.0, 23.0 / pixG);
    if (nearW > 0.001) {
      shrub = mix(shrub, tn_hblend(shrub, detailH * 0.85, detailGrain), nearW);
      bare = mix(bare, tn_hblend(bare, detailH, detailRockH), nearW);
    }
    float natVeg = slopeFlat0 * (1.0 - urbanMask * 0.85) * (1.0 - paveAny);
    albL = mix(albL, albL * vec3(0.70, 0.80, 0.62), shrub * 0.8 * uLookMottle * natVeg);
    albL = mix(albL, albL * vec3(1.38, 1.20, 0.95), bare * 0.7 * uLookMottle * natVeg);
    if (nearW > 0.001) {
      float dryNear = nearW * (1.0 - wet);
      float soilMicro = (detailCellId - 0.5) * 0.06 + (detailGrain - 0.5) * 0.28;
      float tuftTip = mix(0.86, 1.14, detailH);
      float rockFissure = 1.0 - 0.10 * clamp(rockCrack, 0.0, 1.0);
      float rockSpeck = 1.0 + 0.16 * (detailCellId - 0.5);
      float grassMod = mix(mix(1.0 + soilMicro, tuftTip, shrub * 0.75), 1.0 + soilMicro * 0.65, urbanMask);
      grassMod = mix(grassMod, 1.0 + (detailGrain - 0.5) * 0.05, paveAny);
      float grainFactor = mix(grassMod, rockFissure * rockSpeck, rockMaskHi * (1.0 - paveAny));
      albL *= mix(1.0, grainFactor, dryNear * clamp(uLookMottle, 0.0, 1.2));
    }
  }
  // 갯벌 윗자락·방조제 밑은 마르고 밝습니다 — 젖은 아랫자락(×0.52, 위)과 이어져 물가에서 땅으로 가는 깨끗한 그라데이션이 생깁니다.
  float dryBand = smoothstep(0.9, 1.8, elevF) * (1.0 - smoothstep(2.5, 5.0, elevF)) * slopeFlat * (1.0 - paveAny);
  albL = mix(albL, albL * vec3(1.32, 1.26, 1.14), dryBand * 0.45);

  float microStrength = nearW * (1.0 - wet) * uLookMicro * (1.0 - paveAny);
  float crackOcc = clamp(rockCrack * 0.55 * mix(0.4, 1.0, rockMaskHi), 0.0, 0.45);
  float microAo = mix(1.0, clamp(mix(0.76, 1.16, detailH) - crackOcc * 0.20, 0.60, 1.14), microStrength);
  float microDirect = mix(1.0, clamp(mix(0.80, 1.16, detailH) - crackOcc * 0.16, 0.64, 1.14), microStrength);
  float litOut = clamp(litFactor * microDirect * (1.0 + voxelGrain * 0.03 * voxelPaveScale), 0.0, 1.0);

  // ── 하늘빛 몫: 지평선 가림(AO) × 사면 방향(반구) × Micro Cavity AO × 수관/암반/설원 포획률 ──
  // 수평면이 받는 하늘 조도(legacy) 에 곱합니다. 직달이 구름에 가려진 날 땅의 형태를 보여 주는 것은 이것뿐입니다.
  // 야간에는 사면 방위(uCityDirXZ 기준)와 능선 볼록도(convex) 차이를 더해 달이 없는 밤에도 산 능선·계곡 음영이 살도록 합니다.
  float nightAzW = smoothstep(2.0, -6.0, uSunAltDeg) * smoothstep(0.05, 0.35, slope) * (1.0 - paveAny);
  vec2 cDirT = normalize(uCityDirXZ + vec2(1e-5));
  vec2 cPerpT = vec2(-cDirT.y, cDirT.x);
  vec2 nHorizT = normalize(vec2(n.x, n.z) + vec2(1e-5));
  // 2026-12-17 하늘빛을 방위별로(terrainSkyDir.ts): 8방위 지평선 위로 보이는 하늘 × 그 방향 휘도(해 쪽이 밝음) × 법선 코사인. 막힌 몫은 기존 땅 반사(1 − uLookHemi) 그대로.
  float skyR, gndB, skyT; terrainSkyDir(dem_uv(vGround), n, hasAmbSample ? 1.0 - smoothstep(dem_probeRadiusM() * 0.6, dem_probeRadiusM() * 0.97, length(vGround)) : 0.0, skyR, gndB, skyT);
  float terrainAzWrap = 1.0 + nightAzW * (0.34 * dot(nHorizT, cDirT) + 0.12 * dot(nHorizT, cPerpT));
  float ridgeOcc = 1.0 + 0.28 * (convex - 0.5) * (1.0 - paveAny);
  float amb = (skyR + (1.0 - uLookHemi) * gndB) * uLookAmbGain * microAo * ridgeOcc * terrainAzWrap * ambTrapScale; float ambTint = terrainSkyTint(skyR, skyT, (1.0 - uLookHemi) * gndB); // 하늘빛 색 위치(거리 판 A)
  amb *= 1.0 + voxelGrain * 0.045 * voxelPaveScale;
  // 구름 그늘의 땅에 닿는 **구름을 뚫은 햇빛**(확산) — 여기선 면의 방향 몫만 적고, 그 자리 구름에 막힌 만큼은 볼륨 합성이 곱함(cloudGroundFillMul).
  // 구름을 뚫은 햇빛은 **해 쪽이 밝은 넓은 빛**입니다(해 둘레가 가장 밝은 구름 밑면) — 랩 램버트로 사면의 향을 보여 줍니다.
  // 평지의 값으로 나눠 평평한 벌판의 밝기는 그대로 둡니다.
  float fillGeo = clamp((dot(n, sun) + 0.6) / 1.6, 0.0, 1.0);
  float fillFlat = clamp((sin(uSunAltRad) + 0.6) / 1.6, 0.05, 1.0);
  float fill = uLookFill * clamp(fillGeo / fillFlat, 0.0, 2.0) * mix(1.0, 0.72, forestMask);
  // 야간(해 +2°→-6°): lit2.b(fill)에 실제 광원 지도 3종(±60 km 도시 분포 + 가로등 빛 웅덩이 + 도시 방향 산 사면)의 공간별 간접광 계수를 인코딩
  float nightW = smoothstep(0.035, -0.105, uSunAltRad);
  if (nightW > 0.001) {
    vec2 cUv = vec2(vGround.x, -vGround.y) / max(1.0, 2.0 * uCityPatchHalfM) + 0.5;
    float localCity = uFarUrban;
    vec2 citySlopeDir = normalize(uCityDirXZ + vec2(1e-5));
    if (uCityPatchValid > 0.5 && cUv.x > 0.01 && cUv.x < 0.99 && cUv.y > 0.01 && cUv.y < 0.99) {
      float du = 1.0 / 48.0;
      float cC = tf_cityLight(cUv);
      float cE = tf_cityLight(clamp(cUv + vec2(du, 0.0), 0.005, 0.995));
      float cW = tf_cityLight(clamp(cUv - vec2(du, 0.0), 0.005, 0.995));
      float cN = tf_cityLight(clamp(cUv + vec2(0.0, du), 0.005, 0.995));
      float cS = tf_cityLight(clamp(cUv - vec2(0.0, du), 0.005, 0.995));
      float cEdge = 1.0 - smoothstep(0.85, 0.99, max(abs(cUv.x * 2.0 - 1.0), abs(cUv.y * 2.0 - 1.0)));
      float cNbr = 0.25 * (cE + cW + cN + cS);
      localCity = mix(uFarUrban, mix(cNbr, cC, 0.2), cEdge);   // 간접광은 둘레 몇 km 의 불빛이 만듦 — 제자리 불빛은 일부만
      vec2 cGrad = vec2(cE - cW, -(cN - cS));
      float cGradLen = length(cGrad);
      if (cGradLen > 0.015) {
        citySlopeDir = normalize(mix(citySlopeDir, cGrad / cGradLen, clamp(cGradLen * 4.0, 0.0, 0.85)));
      }
    }
    vec2 nHorizC = normalize(vec2(n.x, n.z) + vec2(1e-5));
    float slopeW = smoothstep(0.04, 0.30, slope) * (1.0 - paveAny);
    float cityFacing = mix(1.0, 0.45 + 0.75 * max(0.0, dot(nHorizC, citySlopeDir)) + 0.18 * (convex - 0.5), slopeW);
    float mtnCity = clamp(localCity, 0.0, 1.2) * cityFacing;
    float lampPool = paveLamp(vGround) * lampFlat();
    float cityPresence = smoothstep(0.02, 0.25, max(localCity, uFarUrban));
    float streetBounce = clamp(lampPool * 0.70 + paveAny * 0.38 + urbanMask * 0.22, 0.0, 1.0) * cityPresence * (1.0 - waterMix);
    float spatialCity = clamp(mtnCity * 0.90 + streetBounce * 0.48, 0.0, 1.0) * (1.0 - 0.55 * waterMix);
    fill = mix(fill, spatialCity, nightW);
  }
  // 젖은 면의 하늘 되비침: 갯벌(wet), 습윤 모래(dampBeach), 해안절벽 파도 젖음(coastCliffWet), 봄철 담수 논(farmPaddyWet).
  float sheen = wet * slopeFlat * uLookSheen * (1.0 - forestMask);
  sheen = max(sheen, dampBeach * 0.28 * slopeFlat * uLookSheen);
  sheen = max(sheen, coastCliffWet * 0.34 * uLookSheen);
  sheen = max(sheen, farmPaddyWet * slopeFlat * 0.62 * max(0.35, uLookSheen));

  // 볼륨 경로 선형 가시광 알베도 (계절·지층·모래결·논밭 필지 반영):
  vec3 natLitAlb = albL * (uLitAlbedo / max(uAlbedo, vec3(1e-4)));
  float ridgeShade = 1.0 + 0.16 * (convex - 0.5) + voxelGrain * 0.04 * voxelPaveScale;
  vec3 forestLitAlb = forestSeasonCol * canopyVar * ridgeShade * mix(vec3(1.0), vec3(0.90, 0.96, 1.04), elevTint);
  float meadowVar = 0.88 + 0.16 * tn_noise(wGround / 65.0 + vec2(3.1, 11.4)) + 0.08 * tn_noise(wGround / 18.0 + vec2(12.7, 5.3));
  vec3 grassLitAlb = grassSeasonCol * meadowVar * mix(1.05, 0.91, valleyMoist);
  vec3 farmLitAlb = farmPlotColor * (0.94 + 0.12 * tn_noise(wGround / 120.0 + vec2(5.7, 2.3)));
  vec3 sandLitAlb = sandBaseCol * (0.94 + 0.12 * tn_noise(wGround / 26.0 + vec2(14.2, 6.8))) * mix(0.95, 1.05, sandRipple) * mix(1.0, 0.68, dampBeach);
  vec3 rockLitAlb = rockBaseCol * (0.92 + 0.18 * (convex - 0.5) + 0.08 * smoothstep(0.45, 1.1, slope)) * rockStrataShade * mix(1.0, 0.50, coastCliffWet) * (1.0 + voxelGrain * 0.05 * voxelPaveScale);
  natLitAlb = mix(natLitAlb, grassLitAlb, grassMaskHi);
  natLitAlb = mix(natLitAlb, forestLitAlb, clamp(forestMaskHi, 0.0, 1.0));
  natLitAlb = mix(natLitAlb, farmLitAlb, farmMask);
  natLitAlb = mix(natLitAlb, sandLitAlb, sandMask);
  natLitAlb = mix(natLitAlb, rockLitAlb, clamp(rockMaskHi * (1.0 - snowMask) * (1.0 - nonNat) * (1.0 - sandMask * 0.8), 0.0, 1.0));
${NATURE_LIT_GLSL}  float urbLumaScale = clamp(dot(albL, vec3(0.30, 0.59, 0.11)) / max(dot(uAlbedo, vec3(0.30, 0.59, 0.11)), 1e-4), 0.70, 1.30);
  // 도시 대지 2스케일 패턴(18 m 필지 톤 변화 + 3 m 콘크리트 슬래브 줄눈)으로 단색 회색 판 느낌 제거
  float lotTone = 0.88 + 0.24 * tn_hash(floor(wGround / 18.0) + vec2(3.7, 11.3));
  float slabVis = (1.0 - smoothstep(140.0, 340.0, vDistM)) * (1.0 - smoothstep(0.18, 0.55, pixG / 3.0));
  vec2 slabCell = abs(fract(wGround / 3.0 + 0.5) - 0.5) * 3.0;
  float slabJoint = (1.0 - smoothstep(0.03, max(0.07, pixG * 0.8), min(slabCell.x, slabCell.y))) * slabVis;
  vec3 urbLitAlb = mix(vec3(0.056, 0.058, 0.062), vec3(0.084, 0.083, 0.080), bldSurroundMask) * urbLumaScale * lotTone * (1.0 - 0.15 * slabJoint);
  // 포장은 도시 평균 회색(urbLitAlb, 밝기 ±30% 로 묶임)을 거치지 않고 제 색을 씁니다.
  float paveGrain = 1.0 + 0.018 * mot + voxelGrain * 0.025 + (nearW > 0.001 ? (detailGrain - 0.5) * 0.02 * nearW : 0.0);
  vec3 concreteLit = vec3(0.142, 0.138, 0.132) * paveGrain * (1.0 - 0.14 * slabJoint);
  vec3 roadEdgeLit = vec3(0.240, 0.245, 0.255) * paveGrain;
  vec3 asphaltLit = ${ROAD_GLSL_COLOR.asphalt} * paveGrain;
  float urbEdgeSharp = smoothstep(0.20, 0.62, urbanMask + (tn_noise(wGround / 11.0 + vec2(4.7, 13.1)) - 0.5) * 0.22) * smoothstep(0.02, 0.14, urbanMask);
  vec3 outLitAlb = mix(natLitAlb, urbLitAlb, urbEdgeSharp);
  // 포장(paveC)↔자연 경계: 바깥쪽 마른 흙/접촉 음영 엣지 + 경계석 하이라이트 (도로 메시 위 제외)
  float vergeVis = (1.0 - smoothstep(260.0, 680.0, vDistM)) * paveSlopeW * (onRoad ? 0.0 : 1.0);
  float vergeBand = smoothstep(0.36, 0.47, pvN.r) * (1.0 - paveC) * vergeVis;
  float curbEdge = smoothstep(0.47, 0.505, pvN.r) * (1.0 - smoothstep(0.515, 0.555, pvN.r)) * vergeVis;
  outLitAlb = mix(outLitAlb, vec3(0.062, 0.056, 0.044) * paveGrain, vergeBand * 0.65 * (1.0 - urbEdgeSharp * 0.5));
  outLitAlb *= 1.0 - 0.16 * vergeBand;
  outLitAlb = mix(mix(mix(outLitAlb, concreteLit, paveC), roadEdgeLit, roadEdgeLine), asphaltLit, paveA);
  outLitAlb = mix(outLitAlb, vec3(0.145, 0.146, 0.142) * paveGrain, curbEdge * 0.72 * (1.0 - paveA));
  // 차선 · 정지선 · 횡단보도(정점 자료에서 계산) · 철도(자갈 도상/침목/복선 레일)
  bool onRail = onRoad && rs_isRail();
  vec3 roadMk = (onRoad && !onRail) ? rs_marks(roadFw) : vec3(0.0, 0.0, 100.0);
  roadMk.xy *= vIsRoad * (1.0 - smoothstep(600.0, 1000.0, vDistM));
${NEAR_GROUND_LIT_GLSL}
#ifdef NEAR_DETAIL
  vec3 ndPedAlb = outLitAlb;
#endif
  outLitAlb = mix(mix(outLitAlb, ${ROAD_GLSL_COLOR.white}, roadMk.x), ${ROAD_GLSL_COLOR.yellow}, roadMk.y);
  if (onRail) {
    float rNoise = fract(sin(dot(floor(vec2(vRoadAttr.x * 5.0, vRoadAttr.y * 5.0)), vec2(127.1, 311.7))) * 43758.5453);
    vec3 rBallast = mix(vec3(0.11, 0.105, 0.098), vec3(0.16, 0.15, 0.14), rNoise) * paveGrain;
    float rTieOn = smoothstep(0.45, 0.55, 1.0 - abs(fract(vRoadAttr.y / 0.65) - 0.5) * 2.0 / 0.34);
    float rTrackOff = vRoadAttr.z >= 2.8 ? abs(abs(vRoadAttr.x) - 1.9) : abs(vRoadAttr.x);
    float rTieMask = rTieOn * (1.0 - smoothstep(1.05, 1.25, rTrackOff)) * (1.0 - smoothstep(180.0, 320.0, vDistM));
    vec3 rCol = mix(rBallast, vec3(0.085, 0.068, 0.055), rTieMask * 0.85);
    float rLine = 1.0 - smoothstep(0.06, 0.11 + roadFw.x * 0.5, abs(rTrackOff - 0.7175));
    float rFade = 1.0 - smoothstep(260.0, 480.0, vDistM);
    outLitAlb = mix(rCol, vec3(0.36, 0.37, 0.39), rLine * rFade);
  }
  if (snowMask > 0.001) {
    vec3 snowLit = vec3(0.46, 0.50, 0.57) * snowDrift * (0.94 + 0.12 * (convex - 0.5));
    outLitAlb = mix(outLitAlb, snowLit, snowMask);
    sheen = mix(sheen, max(sheen, 0.16 * slopeFlat), snowMask * 0.45);
  }
  if (rainWet > 0.001) {
    outLitAlb *= mix(1.0, mix(0.68, 0.54, paveAny), rainWet);
    sheen = max(sheen, rainWet * mix(0.22, 0.58, paveAny) * slopeFlat * (1.0 - forestMask));
  }
${NEAR_GROUND_WET_GLSL}  // 호수·강 가장자리 젖은 물가 띠(lakeShoreWet)로 수면과 육지 경계를 부드럽게 이어줍니다.
  outLitAlb *= mix(1.0, 0.62, lakeShoreWet);
  sheen = max(sheen, lakeShoreWet * 0.32 * slopeFlat * uLookSheen);
  vec3 inlandWaterAlb = mix(vec3(0.024, 0.056, 0.058), vec3(0.010, 0.036, 0.054), smoothstep(0.35, 0.92, waterRawFlat));
  outLitAlb = mix(outLitAlb, inlandWaterAlb, waterMix);
  // 볼륨 수면 셰이더(volSurfaceCloudGlsl)가 이미 vtSunH(sin(sunAlt))를 곱하므로,
  // 수면 픽셀의 litOut 은 ndl 대신 그림자 투과율(1 - shade)로 맞춰 SeaPlane(1.0)과 밝기 단차를 없앱니다.
  float waterDirectVis = clamp(mix(1.0 - shade, 1.0 - moonShade, moonShare), 0.0, 1.0);
  if (styOn > 0.5) {
    // ── 단색 면 + 화면 공간 디더 경계 + 젤다식 계조 음영 지터링 ────────────────
    float styD0 = tf_ditherNoise(gl_FragCoord.xy);
    float styD1 = tf_ditherNoise(gl_FragCoord.xy + vec2(5.588238, 2.314159));
    vec3 styAlb = grassSeasonCol * mix(1.03, 0.94, valleyMoist);
    vec3 styForestCol = forestSeasonCol * mix(vec3(1.0), vec3(0.90, 0.96, 1.05), elevTint) * mix(0.94, 1.06, smoothstep(0.35, 0.65, convex));
    styAlb = mix(styAlb, styForestCol, tf_ditherCut(forestMaskHi, styD0, 0.24, 0.76));
    styAlb = mix(styAlb, farmPlotColor, tf_ditherCut(farmMask, styD0, 0.26, 0.74));
    vec3 stySandCol = sandBaseCol * mix(1.0, 0.68, tf_ditherCut(dampBeach, styD1, 0.25, 0.75));
    styAlb = mix(styAlb, stySandCol, tf_ditherCut(sandMask, styD0, 0.24, 0.76));
    float styRockMask = clamp(rockMaskHi * (1.0 - snowMask) * (1.0 - nonNat) * (1.0 - sandMask * 0.8), 0.0, 1.0);
    float strataBand = step(0.5, fract(elevF * 0.11 + styD1 * 0.14));
    vec3 styRockCol = rockBaseCol * mix(1.0, mix(0.91, 1.07, strataBand), smoothstep(0.55, 1.05, slope)) * mix(1.0, 0.55, tf_ditherCut(coastCliffWet, styD1, 0.25, 0.75));
    styAlb = mix(styAlb, styRockCol, tf_ditherCut(styRockMask, styD0, 0.24, 0.76));
    // 도심 세분 구역별 단색 팔레트 (1상업·2주거·3공업·4캠퍼스·5공사/채석·6철도·7공항·10주차장) + 디더 경계
    vec3 styUrbanCol = vec3(0.064, 0.066, 0.071);
    if (abs(urbanZoneCode - 1.0) < 0.5) styUrbanCol = vec3(0.054, 0.060, 0.074);      // 상업·업무: 쿨 슬레이트
    else if (abs(urbanZoneCode - 2.0) < 0.5) styUrbanCol = vec3(0.080, 0.076, 0.068); // 주거·단지: 따뜻한 스톤
    else if (abs(urbanZoneCode - 3.0) < 0.5) styUrbanCol = vec3(0.044, 0.048, 0.055); // 공업·항만: 짙은 블루차콜
    else if (abs(urbanZoneCode - 4.0) < 0.5) styUrbanCol = vec3(0.094, 0.089, 0.076); // 캠퍼스·병원: 밝은 샌드스톤
    else if (abs(urbanZoneCode - 5.0) < 0.5) styUrbanCol = vec3(0.114, 0.088, 0.058); // 공사장·나대지·채석장: 황토
    else if (abs(urbanZoneCode - 6.0) < 0.5) styUrbanCol = vec3(0.068, 0.061, 0.056); // 철도부지: 자갈 갈회색
    else if (abs(urbanZoneCode - 7.0) < 0.5) styUrbanCol = vec3(0.098, 0.100, 0.105); // 공항·계류장: 밝은 콘크리트
    else if (abs(urbanZoneCode - 10.0) < 0.5) styUrbanCol = vec3(0.036, 0.038, 0.044);// 노외 주차장: 어두운 아스팔트
    styAlb = mix(styAlb, styUrbanCol, tf_ditherCut(urbanMask, styD0, 0.26, 0.74));
    // 비포장 농로(8) · 실개천/농수로(9) · 운동장/구장(11) · 비닐하우스(12) 단색 오버레이
    if (abs(urbanZoneCode - 8.0) < 0.5 && paveAny < 0.35 && waterMix < 0.35) {
      styAlb = mix(styAlb, vec3(0.118, 0.096, 0.066), (1.0 - smoothstep(0.35, 0.75, slope)) * (1.0 - snowMask * 0.85));
    } else if (abs(urbanZoneCode - 9.0) < 0.5 && paveAny < 0.35 && waterMix < 0.35) {
      styAlb = mix(styAlb, vec3(0.022, 0.054, 0.062), (1.0 - smoothstep(0.18, 0.36, slope)) * (1.0 - snowMask * 0.75));
    } else if (abs(urbanZoneCode - 11.0) < 0.5 && paveAny < 0.35 && waterMix < 0.35) {
      styAlb = mix(styAlb, vec3(0.112, 0.072, 0.048), (1.0 - smoothstep(0.22, 0.48, slope)) * (1.0 - snowMask * 0.85));
    } else if (abs(urbanZoneCode - 12.0) < 0.5 && paveAny < 0.35 && waterMix < 0.35) {
      styAlb = mix(styAlb, vec3(0.235, 0.248, 0.258), (1.0 - smoothstep(0.25, 0.52, slope)) * (1.0 - snowMask * 0.65));
    }
    // 포장 도로 · 인도 · 광장 · 차선 · 철도: NEAR_DETAIL 보도·광장·화단 포장은 덮어쓰지 않고 보존
    styAlb = mix(mix(mix(styAlb, vec3(0.142, 0.138, 0.132), paveC), vec3(0.240, 0.245, 0.255), roadEdgeLine), ${ROAD_GLSL_COLOR.asphalt}, paveA);
#ifdef NEAR_DETAIL
    if (ndPavedPed > 0.005) {
      styAlb = mix(styAlb, ndPedAlb, clamp(ndPavedPed, 0.0, 1.0) * (1.0 - paveA));
    }
#endif
    styAlb = mix(mix(styAlb, ${ROAD_GLSL_COLOR.white}, roadMk.x), ${ROAD_GLSL_COLOR.yellow}, roadMk.y);
    if (onRail) {
      float rTrackOffS = vRoadAttr.z >= 2.8 ? abs(abs(vRoadAttr.x) - 1.9) : abs(vRoadAttr.x);
      float rLineS = 1.0 - smoothstep(0.06, 0.11 + roadFw.x * 0.5, abs(rTrackOffS - 0.7175));
      styAlb = mix(vec3(0.125, 0.118, 0.110), vec3(0.36, 0.37, 0.39), rLineS * (1.0 - smoothstep(260.0, 480.0, vDistM)));
    }
    if (snowMask > 0.001) {
      styAlb = mix(styAlb, vec3(0.46, 0.50, 0.57), tf_ditherCut(snowMask, styD0, 0.26, 0.74));
    }
    if (rainWet > 0.001) {
      styAlb *= mix(1.0, mix(0.72, 0.58, paveAny), rainWet);
    }
    styAlb *= mix(1.0, 0.64, tf_ditherCut(lakeShoreWet, styD1, 0.24, 0.76));
    styAlb = mix(styAlb, inlandWaterAlb, waterMix);
    outLitAlb = styAlb;
    // 직달(4단) · 하늘빛 AO(5단) 음영을 화면 픽셀 디더로 계조화(수면 제외)
    float celLit = tf_celDither(litOut, 4.0, styD0, 0.28);
    float celAmb = tf_celDither(amb / 1.25, 5.0, styD1, 0.30) * 1.25;
    litOut = mix(celLit, litOut, waterMix);
    amb = mix(celAmb, amb, waterMix);
  }
  litOut = mix(litOut, waterDirectVis, waterMix);
  amb = mix(amb, 1.0, waterMix);
  fill = mix(fill, uLookFill, waterMix * (1.0 - nightW));
  sheen = mix(sheen, 0.0, waterMix);
${FAR_CITY_GROUND_GLSL}  gl_FragColor = vec4(sqrt(clamp(outLitAlb, 0.0, 1.0)), litOut);
  pc_fragColor1 = lit2Encode(amb, sheen, fill);
  vec4 distOut = terrainDistEncode(vSlantM / 1000.0);
  float waterFlagW = clamp(waterMix, 0.0, 1.0);
  if (waterFlagW > 0.02) distOut.b = 0.505 + 0.495 * waterFlagW;
  distOut.a = ambTint;
  pc_fragColor2 = distOut;
  return;
#else

  // ── 조도 × 알베도 ────────────────────────────────────────────────────────
  //
  // ⚠ 여기에 천공률(그 점이 보는 하늘의 몫)을 넣어 봤습니다. 물리로는 맞지만
  // 재 보니 **음영이 오히려 줄었습니다**(σ 1.192 → 0.618) — 급한 사면을
  // 밝게 하는 위의 암반 알베도와 정확히 반대로 작용해 서로를 지웁니다.
  // 근거 없이 남기지 않고 뺐습니다. 자세한 것은 tools/shader-preview/
  // build-relief.js 주석에 있습니다.
  // ⚠ **직달을 두 번 세고 있었습니다.** uSurfaceIrr 에는 이미 수평면이 받는
  // 직달 몫(beam·sin(고도)/π)이 들어 있는데, 거기에 uSunRadiance·ndl 을 또
  // 더했습니다. 그러면 사면의 향과 **무관한** 직달 받침이 깔려, 해를 등진
  // 면도 마주한 면과 같은 몫을 먼저 받습니다. 산에 입체감이 없던 두 원인
  // 가운데 하나가 이것입니다 (다른 하나는 직달 눈금 자체였습니다 —
  // atmosphere.ts 의 SOLAR_BEAM_SCALE 주석).
  //
  // 받침을 빼고 그 자리에 **제 각도의 몫**을 넣습니다. 평평하고 위를 보는
  // 면은 ndl = sin(고도) 라 값이 정확히 같고, 기울어진 곳만 달라집니다.
  float sunUp = max(0.0, sin(uSunAltRad));
  vec3 directFlat = (uSunRadiance * sunUp + uMoonRadiance * moonUp) / 3.14159265;
  vec3 skyIrr = max(vec3(0.0), uSurfaceIrr - directFlat) * ambTrapScale;
  vec3 directLit = (uSunRadiance * ndlScatSun + uMoonRadiance * ndlScatMoon) / 3.14159265;
  vec3 col = alb * (skyIrr + directLit);
  if (waterMix > 0.01) {
    vec3 wV = normalize(vViewDir);
    float fres = 0.02 + 0.98 * pow(1.0 - clamp(abs(wV.y), 0.0, 1.0), 5.0);
    vec3 wBody = vec3(0.012, 0.042, 0.056) * uSurfaceIrr;
    vec3 wRefl = uHazeRadiance * fres;
    col = mix(col, wBody + wRefl, waterMix);
  }

  // ── 달빛 반사광 (Moon Specular Sheen) ──────────────────────────────────
  // 달을 향한 사면 및 젖은 모래/암반/설원의 스펙큘러 하이라이트 (숲은 수관 흡수로 감쇠)
  if (moonUp > 0.0 && length(uMoonRadiance) > 1e-4) {
    vec3 V = -normalize(vViewDir);
    vec3 H = normalize(V + moon);
    float ndh = max(0.0, dot(n, H));
    float specPower = mix(16.0, 48.0, wet + 0.5 * rockNatMask + 0.35 * snowMask);
    float spec = pow(ndh, specPower) * (1.0 - moonShade) * cloudShadowAt(vGround);
    float f0 = mix(0.03, 0.15, wet) * (1.0 - forestMask * 0.88) + snowMask * 0.05;
    col += uMoonRadiance * spec * f0 * 1.5;
  }

  // ── 지역 빛지도 기반 야간 지형 스카이글로우 간접 반사 ──────────────────
  if (uCityTerrainGain > 1e-5) {
    float cSlope = 0.12 + 0.88 * max(0.0, dot(normalize(vec2(n.x, n.z) + vec2(1e-5)), normalize(uCityDirXZ + vec2(1e-5))));
    col += alb * vec3(1.00, 0.787, 0.573) * (uCityTerrainGain * cSlope * (0.40 + 0.60 * clamp(n.y, 0.0, 1.0)));
  }
#endif
#endif
#endif
`;
