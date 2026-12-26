/**
 * customCloudLegacySunGlsl.ts — 분포 지도를 **끈 경우**(`distBake` 끔)의 햇빛 · 그늘 · 먼 지평선 식. 2단계(2026-12-26) 전의 식 그대로.
 *
 * 흐름 왜곡 · 생애 · 뭉침 · 세포가 빠진 근사라 그늘이 보이는 구름과 어긋남. 새 식을 지도 없이 쓰면 화면이 1.3 ~ 1.7배 느려져 남겨 둠.
 * 폰 Chrome 측정은 끝났고(2026-12-26) 실제 앱(expo-gl)에서 지도가 맞게 나오는 것을 확인하면 이 파일과 `DIST_BAKE` 의 #else 갈래를 지움.
 */
/** 상층이 아래에 지우는 그늘의 운량 uCov (marchSunOpticalDepth). */
export const LEGACY_SHADE_COV = /* glsl */ `      vec2 pKmU = planeU * 0.001;
      vec2 wDr = k == 0 ? vec2(uDriftU.x, uDriftV.x) : k == 1 ? vec2(uDriftU.y, uDriftV.y) : k == 2 ? vec2(uDriftU.z, uDriftV.z) : vec2(uDriftU.w, uDriftV.w);
      mediump float uCov = dot(textureLod(tWeather, planeU * (1.0 / max(uTileM, 500.0)) + wDr + uLife.xy, 2.0), wMask);
      float mBand = k == 0 ? uMacroBandIdx.x : k == 1 ? uMacroBandIdx.y : k == 2 ? uMacroBandIdx.z : uMacroBandIdx.w;
      if (uMacroOn > 0.5 && mBand >= -0.5) {
        vec2 mDr = k == 0 ? vec2(uMacroDriftU.x, uMacroDriftV.x) : k == 1 ? vec2(uMacroDriftU.y, uMacroDriftV.y) : k == 2 ? vec2(uMacroDriftU.z, uMacroDriftV.z) : vec2(uMacroDriftU.w, uMacroDriftV.w);
        mediump vec4 ms = sampleMacroPair(clamp((pKmU + mDr) * (1.0 / max(uMacroExtentM * 0.001, 1.0)) + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
        mediump float mCov = mBand < 0.5 ? ms.r : mBand < 1.5 ? ms.g : ms.b;
        mediump float gMS = dot(textureLod(tMacroLut, vec2(clamp(mCov, 0.0, 1.0), 0.5), 0.0), wMask);
        uCov = clamp((uCov - gMS) / max(1.0 - gMS, 1e-3), 0.0, 1.0);
      }
`;

/** 빛내림의 운량 covK. */
export const LEGACY_GODRAY_COV = /* glsl */ `            vec2 wDrK = k == 0 ? vec2(uDriftU.x, uDriftV.x) : k == 1 ? vec2(uDriftU.y, uDriftV.y) : k == 2 ? vec2(uDriftU.z, uDriftV.z) : vec2(uDriftU.w, uDriftV.w);
            mediump float covK = dot(textureLod(tWeather, planeC * invTileSub + wDrK + uLife.xy, 1.5), wMaskK);
            float mBandK = k == 0 ? uMacroBandIdx.x : k == 1 ? uMacroBandIdx.y : k == 2 ? uMacroBandIdx.z : uMacroBandIdx.w;
            if (uMacroOn > 0.5 && mBandK >= -0.5) {
              vec2 mDrK = k == 0 ? vec2(uMacroDriftU.x, uMacroDriftV.x) : k == 1 ? vec2(uMacroDriftU.y, uMacroDriftV.y) : k == 2 ? vec2(uMacroDriftU.z, uMacroDriftV.z) : vec2(uMacroDriftU.w, uMacroDriftV.w);
              mediump vec4 msK = sampleMacroPair(clamp((planeC * 0.001 + mDrK) * (1.0 / max(uMacroExtentM * 0.001, 1.0)) + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
              mediump float mCovK = mBandK < 0.5 ? msK.r : mBandK < 1.5 ? msK.g : msK.b;
              mediump float gMSK = dot(textureLod(tMacroLut, vec2(clamp(mCovK, 0.0, 1.0), 0.5), 0.0), wMaskK);
              covK = clamp((covK - gMSK) / max(1.0 - gMSK, 1e-3), 0.0, 1.0);
            }
`;

/** 먼 지평선 구름의 운량 dens. */
export const LEGACY_FAR_COV = /* glsl */ `          float invTileM = 1.0 / max(uTileM, 500.0);
          float invTileKm = 1000.0 * invTileM;
          float invExtKm = 1.0 / max(uMacroExtentM * 0.001, 1.0);
          vec2 wDr = k == 0 ? vec2(uDriftU.x, uDriftV.x) : k == 1 ? vec2(uDriftU.y, uDriftV.y) : k == 2 ? vec2(uDriftU.z, uDriftV.z) : vec2(uDriftU.w, uDriftV.w);
          vec2 kDr = k == 0 ? vec2(uDriftKmU.x, uDriftKmV.x) : k == 1 ? vec2(uDriftKmU.y, uDriftKmV.y) : k == 2 ? vec2(uDriftKmU.z, uDriftKmV.z) : vec2(uDriftKmU.w, uDriftKmV.w);
          float fMip = mix(0.8, 2.2, smoothstep(uMaxRayM * 0.85, 260000.0, d));
          vec2 fPk = fPm * 0.001;
          vec2 baseUv = fPm * invTileM;
          vec2 wUv = baseUv + wDr;
          mediump float fA = dot(textureLod(tWeather, wUv + uLife.xy, fMip), wMask);
          mediump float fB = uLifeW > 0.002 ? dot(textureLod(tWeather, wUv + uLife.zw, fMip), wMask) : fA;
          dens = uLifeW > 0.002 ? mix(fA, fB, uLifeW) : fA;
          if (uSheetOn > 0.5) {
            vec2 wUvB = genusSheetB(baseUv + kDr * invTileKm);
            mediump float fBA = dot(textureLod(tWeather, wUvB + uLife.xy, fMip), wMask);
            mediump float fBB = uLifeW > 0.002 ? dot(textureLod(tWeather, wUvB + uLife.zw, fMip), wMask) : fBA;
            mediump float densB = uLifeW > 0.002 ? mix(fBA, fBB, uLifeW) : fBA;
            dens = genusSheetMix(vec4(dens), vec4(densB), vec4(genusSheetW(fPk + kDr))).x;
          }
          if (uLsAmt > 0.001) {
            mediump float densC = clamp(dens, 0.0, 1.0);
            dens = pow(max(densC, 1e-4), exp(-uLsAmt * (1.0 - 0.65 * fFloor) * 0.75 * (2.0 * genusLsField(fPk + kDr) - 1.0))) * step(1e-4, densC);
          }
          float mBand = k == 0 ? uMacroBandIdx.x : k == 1 ? uMacroBandIdx.y : k == 2 ? uMacroBandIdx.z : uMacroBandIdx.w;
          if (uMacroOn > 0.5 && mBand >= -0.5) {
            vec2 mDr = k == 0 ? vec2(uMacroDriftU.x, uMacroDriftV.x) : k == 1 ? vec2(uMacroDriftU.y, uMacroDriftV.y) : k == 2 ? vec2(uMacroDriftU.z, uMacroDriftV.z) : vec2(uMacroDriftU.w, uMacroDriftV.w);
            vec2 mUv = clamp((fPk + mDr) * invExtKm + 0.5, vec2(0.0), vec2(1.0));
            mediump vec4 ms = sampleMacroPair(mUv, uMacroMix);
            mediump float mCov = mBand < 0.5 ? ms.r : mBand < 1.5 ? ms.g : ms.b;
            mediump float gMSRaw = dot(textureLod(tMacroLut, vec2(clamp(mCov, 0.0, 1.0), 0.5), 0.0), wMask);
            mediump float gMS = breakCloudHole(fPk, kDr, length(kDr), gMSRaw, fWisp);
            dens = clamp((dens - gMS) / max(1.0 - gMS, 1e-3), 0.0, 1.0);
            mediump float fEdgePow = mix(1.35, 1.05, clamp(fWisp, 0.0, 1.0));
            dens = pow(max(dens, 1e-4), mix(1.0, fEdgePow, clamp(gMS * 1.25, 0.0, 1.0) * (1.0 - smoothstep(0.72, 0.96, mCov)))) * step(1e-4, dens);
          }
`;

/** evalSunDensity 의 앞부분(뒤는 customCloudRaymarch3 가 이음). footM 은 안 씀. */
export const LEGACY_SUN_DENSITY = /* glsl */ `mediump float evalSunDensity(vec3 posEcef, float heightM, float footM) {
  vec4 thick = max(uMaxHeightsM - uMinHeightsM, vec4(1.0));
  vec4 hFrac = (vec4(heightM) - uMinHeightsM) / thick;
  vec4 inLayer = step(vec4(0.0), hFrac) * step(hFrac, vec4(1.0)) * step(vec4(1e-6), uDensityScales);
  if (dot(inLayer, vec4(1.0)) < 0.5) return 0.0;

  vec3 dRel = posEcef - uOriginM;
  vec2 planeM = vec2(dot(dRel, uEast), dot(dRel, uNorth));
  vec2 pKm = planeM * 0.001;
  float invTileM = 1.0 / max(uTileM, 500.0);
  vec2 baseUv = planeM * invTileM;
  mediump vec4 hf = clamp(hFrac, vec4(0.0), vec4(1.0));
  bool lane0Wave = uWaveOn > 0.5 && inLayer.x > 0.5;

  float invTileKm = 1000.0 * invTileM;
  vec2 k0 = vec2(uDriftKmU.x, uDriftKmV.x);
  vec2 k1 = vec2(uDriftKmU.y, uDriftKmV.y);
  vec2 k2 = vec2(uDriftKmU.z, uDriftKmV.z);
  vec2 k3 = vec2(uDriftKmU.w, uDriftKmV.w);
  float d0 = length(k0);

  mediump vec4 cov = vec4(0.0);
  if (inLayer.x > 0.5 && !lane0Wave) cov.x = textureLod(tWeather, baseUv + vec2(uDriftU.x, uDriftV.x) + uLife.xy, 2.0).r;
  if (inLayer.y > 0.5) cov.y = textureLod(tWeather, baseUv + vec2(uDriftU.y, uDriftV.y) + uLife.xy, 2.0).g;
  if (inLayer.z > 0.5) cov.z = textureLod(tWeather, baseUv + vec2(uDriftU.z, uDriftV.z) + uLife.xy, 2.0).b;
  if (inLayer.w > 0.5) cov.w = textureLod(tWeather, baseUv + vec2(uDriftU.w, uDriftV.w) + uLife.xy, 2.0).a;

  if (uSheetOn > 0.5) {
    mediump vec4 gLB = vec4(0.0);
    mediump vec4 gSw = vec4(0.0);
    if (inLayer.x > 0.5 && !lane0Wave) { gLB.x = textureLod(tWeather, genusSheetB(baseUv + k0 * invTileKm) + uLife.xy, 2.0).r; gSw.x = genusSheetW(pKm + k0); }
    if (inLayer.y > 0.5) { gLB.y = textureLod(tWeather, genusSheetB(baseUv + k1 * invTileKm) + uLife.xy, 2.0).g; gSw.y = genusSheetW(pKm + k1); }
    if (inLayer.z > 0.5) { gLB.z = textureLod(tWeather, genusSheetB(baseUv + k2 * invTileKm) + uLife.xy, 2.0).b; gSw.z = genusSheetW(pKm + k2); }
    if (inLayer.w > 0.5) { gLB.w = textureLod(tWeather, genusSheetB(baseUv + k3 * invTileKm) + uLife.xy, 2.0).a; gSw.w = genusSheetW(pKm + k3); }
    mediump vec4 gSheetDiff = clamp(cov - gLB, vec4(-1.0), vec4(1.0));
    mediump vec4 gSw3D = clamp(mix(gSw, clamp(gSw * 0.44 + 0.56 * hf + 0.14 * gSheetDiff, vec4(0.0), vec4(1.0)), 0.74 * uGenusOn), vec4(0.0), vec4(1.0));
    cov = genusSheetMix(cov, gLB, gSw3D);
  }

  if (uMacroOn > 0.5) {
    float invExtKm = 1.0 / max(uMacroExtentM * 0.001, 1.0);
    mediump vec4 ms = sampleMacroPair(clamp((pKm + vec2(uMacroDriftU.x, uMacroDriftV.x)) * invExtKm + 0.5, vec2(0.0), vec2(1.0)), uMacroMix);
    mediump vec4 gMC = vec4(
      uMacroBandIdx.x < 0.5 ? ms.r : uMacroBandIdx.x < 1.5 ? ms.g : ms.b,
      uMacroBandIdx.y < 0.5 ? ms.r : uMacroBandIdx.y < 1.5 ? ms.g : ms.b,
      uMacroBandIdx.z < 0.5 ? ms.r : uMacroBandIdx.z < 1.5 ? ms.g : ms.b,
      uMacroBandIdx.w < 0.5 ? ms.r : uMacroBandIdx.w < 1.5 ? ms.g : ms.b
    );
    mediump vec4 gMS = vec4(
      textureLod(tMacroLut, vec2(clamp(gMC.x, 0.0, 1.0), 0.5), 0.0).r,
      textureLod(tMacroLut, vec2(clamp(gMC.y, 0.0, 1.0), 0.5), 0.0).g,
      textureLod(tMacroLut, vec2(clamp(gMC.z, 0.0, 1.0), 0.5), 0.0).b,
      textureLod(tMacroLut, vec2(clamp(gMC.w, 0.0, 1.0), 0.5), 0.0).a
    );
    mediump vec4 gLin = clamp((cov - gMS) / max(vec4(1.0) - gMS, vec4(1e-3)), vec4(0.0), vec4(1.0));
    mediump vec4 gEdgeTargetPow = mix(vec4(1.85), vec4(1.12), clamp(uWisp, vec4(0.0), vec4(1.0)));
    mediump vec4 gMacroEdgePow = mix(vec4(1.0), gEdgeTargetPow, clamp(gMS * 1.25, 0.0, 1.0) * (vec4(1.0) - smoothstep(vec4(0.72), vec4(0.96), gMC)));
    cov = mix(cov, pow(max(gLin, vec4(1e-4)), gMacroEdgePow) * step(vec4(1e-4), gLin), step(vec4(-0.5), uMacroBandIdx));
  }

  mediump vec4 sGrowW = vec4(0.5);
  mediump vec4 sGrowM = vec4(0.0);
  if (uGrowthOn > 0.5 && uGrowthStrength > 0.001) {
    mediump float gEnv = 1.0 - smoothstep(0.65 * uGrowthExtentM, 1.35 * uGrowthExtentM, length(planeM));
    mediump float gMix = clamp(uGrowthStrength * gEnv, 0.0, 0.85);
    mediump vec4 gMixV = gMix * growthIceW();
    if (gMix > 0.001) {
      if (inLayer.x > 0.5 && !lane0Wave) { mediump vec4 gr = sampleGrowthLane(planeM, 0); mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r)); cov.x = clamp(mix(cov.x, mix(cov.x, gr.g, 0.58) * dryCut, gMixV.x), 0.0, 1.0); sGrowW.x = gr.b; sGrowM.x = gr.a; }
      if (inLayer.y > 0.5) { mediump vec4 gr = sampleGrowthLane(planeM, 1); mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r)); cov.y = clamp(mix(cov.y, mix(cov.y, gr.g, 0.58) * dryCut, gMixV.y), 0.0, 1.0); sGrowW.y = gr.b; sGrowM.y = gr.a; }
      if (inLayer.z > 0.5) { mediump vec4 gr = sampleGrowthLane(planeM, 2); mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r)); cov.z = clamp(mix(cov.z, mix(cov.z, gr.g, 0.58) * dryCut, gMixV.z), 0.0, 1.0); sGrowW.z = gr.b; sGrowM.z = gr.a; }
      if (inLayer.w > 0.5) { mediump vec4 gr = sampleGrowthLane(planeM, 3); mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r)); cov.w = clamp(mix(cov.w, mix(cov.w, gr.g, 0.58) * dryCut, gMixV.w), 0.0, 1.0); sGrowW.w = gr.b; sGrowM.w = gr.a; }
    }
  }

  mediump vec4 gRamp = smoothstep(vec4(0.0), max(uGenusBase, vec4(1e-4)), hf);
  mediump vec4 gDome = gRamp * pow(max(vec4(1.0) - hf, vec4(1e-4)), max(uGenusTop, vec4(0.05)));
  mediump vec4 gCoreH = clamp(uGenusBase * 1.08 + (vec4(1.0) - cov) * 0.28, vec4(0.16), vec4(0.72));
  mediump vec4 gSheetFloorW = smoothstep(vec4(0.05), vec4(0.25), uGenusFloor);
  mediump vec4 gCoreElevW = mix(exp(-6.5 * (hf - gCoreH) * (hf - gCoreH)), vec4(1.0), gSheetFloorW * 0.85);
  mediump vec4 gFloorMask = max(smoothstep(vec4(0.18), vec4(0.68), cov), smoothstep(vec4(0.004), vec4(0.12), cov) * gSheetFloorW);
  cov = mix(cov, mix(uGenusFloor, vec4(1.0), cov), gFloorMask * gCoreElevW * uGenusOn);
  mediump vec4 gDist1 = clamp(abs(hf - vec4(0.50)) / max(mix(vec4(0.20), vec4(0.28), gSheetFloorW) + vec4(0.30) * cov, vec4(0.16)), vec4(0.0), vec4(1.0));
  mediump vec4 gLensPow = mix(vec4(0.80), vec4(1.75), gSheetFloorW);
  mediump vec4 gLens = clamp(vec4(1.0) - pow(max(gDist1, vec4(1e-4)), gLensPow), vec4(0.0), vec4(1.0));
  mediump vec4 gUp = clamp((hf - gCoreH) / max(vec4(1.0) - gCoreH, vec4(1e-3)), vec4(0.0), vec4(1.0));
  mediump vec4 gDn = clamp((gCoreH - hf) / max(gCoreH, vec4(1e-3)), vec4(0.0), vec4(1.0));
  mediump vec4 gDomeL = gRamp * clamp(vec4(1.0) - max(pow(max(gUp, vec4(1e-4)), vec4(0.78)), pow(max(gDn, vec4(1e-4)), vec4(0.86)) * 0.96), vec4(0.0), vec4(1.0));
  mediump vec4 gHs = mix(mix(gDome, gLens, clamp(uGenusMode, vec4(0.0), vec4(1.0))), gDomeL, clamp(uGenusMode - vec4(1.0), vec4(0.0), vec4(1.0)));
  if (uGrowthOn > 0.5 && uGrowthStrength > 0.001) {
    mediump vec4 wLift = clamp((sGrowW - vec4(0.5)) * 2.0, vec4(-0.6), vec4(1.0));
    mediump vec4 topEnv = smoothstep(vec4(0.30), vec4(0.85), hf);
    gHs = clamp(gHs + (wLift * 0.24 + sGrowM * 0.28 * topEnv) * uGrowthStrength * growthIceW() * gRamp, vec4(0.0), vec4(1.0));
  }

  mediump vec4 covPow = pow(max(cov, vec4(1e-4)), uDensPow);
  mediump vec4 iceSoftSun = smoothstep(vec4(0.45), vec4(0.85), uIceFrac);
  mediump vec4 gSdSun = mix((cov - (vec4(1.0) - gHs)) * max(uGenusEdge, vec4(1.0)), cov * gHs * clamp(uGenusEdge, vec4(0.35), vec4(1.2)), iceSoftSun);
  mediump vec4 gDens = clamp(gSdSun, vec4(0.0), vec4(1.0)) * covPow * smoothstep(vec4(0.0), vec4(2.0 / 255.0), cov);
  mediump vec4 vBox = smoothstep(vec4(0.0), vec4(0.18), hf) * (1.0 - smoothstep(vec4(0.68), vec4(1.0), hf));
  mediump vec4 rawDens = mix(covPow * step(vec4(1e-4), cov) * vBox, gDens, uGenusOn) * inLayer;

  if (lane0Wave) {
    vec2 wWindDir = d0 > 1e-3 ? (k0 / d0) : vec2(1.0, 0.0);
    vec2 wxy = planeM + uWaveDriftM + wWindDir * ((hf.x - 0.5) * 520.0);
    mediump float wv = textureLod(tWave, vec3(wxy / max(2.0 * uWaveBox.x, 1000.0) + 0.5, hf.x), 0.0).r;
    mediump float ws = wv - uWaveP.x;
    mediump float wfb = clamp((heightM - uWaveBox.y) / max(uWaveBox.z, 1.0), 0.0, 1.0);
    rawDens.x = (0.25 + 0.75 * pow(max(wfb, 1e-4), 0.6667) * step(1e-4, wfb)) * clamp(uWaveP.z * ws, 0.0, 1.0);
  }
`;
