/** customCloudPass 레이마치 GLSL 조각 2/4 — 이어 붙이면 원래 CLOUD_RAYMARCH_FRAG(customCloudPassGlsl.ts 가 조립). 조각 경계는 줄 단위라 문자열은 그대로. */
export const RAYMARCH_PART_2 = /* glsl */ `
  vec3 dRel = posEcef - uOriginM;
  vec2 planeM = vec2(dot(dRel, uEast), dot(dRel, uNorth));
  vec2 pKm = planeM * 0.001;
  float invTileM = 1.0 / max(uTileM, 500.0);
  vec2 baseUv = planeM * invTileM;
  mediump vec4 hf = clamp(hFrac, vec4(0.0), vec4(1.0));

  // 1) 로컬 날씨 타일 A + 둘째 무늬판 B(37°·1.618×, 3D 높이 전이) + 차등 컬 난류 변형
  mediump vec4 gLA = vec4(0.0);
  mediump vec4 gSheetDiff = vec4(0.0);
  bool lane0Wave = uWaveOn > 0.5 && inLayer.x > 0.5;
  float mipW = max(0.0, log2(max(footM, 1.0) / max(uTileM / 512.0, 1.0)));
  float invTileKm = 1000.0 * invTileM;
  vec2 k0 = vec2(uDriftKmU.x, uDriftKmV.x);
  vec2 k1 = vec2(uDriftKmU.y, uDriftKmV.y);
  vec2 k2 = vec2(uDriftKmU.z, uDriftKmV.z);
  vec2 k3 = vec2(uDriftKmU.w, uDriftKmV.w);
  float d0 = length(k0), d1 = length(k1), d2 = length(k2), d3 = length(k3);
  mediump vec4 iceWarpKeep = vec4(1.0) - 0.88 * smoothstep(vec4(0.45), vec4(0.85), uIceFrac);
  vec2 w0 = (inLayer.x > 0.5 && !lane0Wave && uGenusOn.x > 0.5) ? warpWeatherUv(pKm, k0, d0, invTileKm, footM) * iceWarpKeep.x : vec2(0.0);
  vec2 w1 = (inLayer.y > 0.5 && uGenusOn.y > 0.5) ? warpWeatherUv(pKm, k1, d1, invTileKm, footM) * iceWarpKeep.y : vec2(0.0);
  vec2 w2 = (inLayer.z > 0.5 && uGenusOn.z > 0.5) ? warpWeatherUv(pKm, k2, d2, invTileKm, footM) * iceWarpKeep.z : vec2(0.0);
  vec2 w3 = (inLayer.w > 0.5 && uGenusOn.w > 0.5) ? warpWeatherUv(pKm, k3, d3, invTileKm, footM) * iceWarpKeep.w : vec2(0.0);
  vec2 u0 = baseUv + vec2(uDriftU.x, uDriftV.x) + w0;
  vec2 u1 = baseUv + vec2(uDriftU.y, uDriftV.y) + w1;
  vec2 u2 = baseUv + vec2(uDriftU.z, uDriftV.z) + w2;
  vec2 u3 = baseUv + vec2(uDriftU.w, uDriftV.w) + w3;
  if (inLayer.x > 0.5 && !lane0Wave) gLA.x = textureLod(tWeather, u0 + uLife.xy, mipW).r;
  if (inLayer.y > 0.5) gLA.y = textureLod(tWeather, u1 + uLife.xy, mipW).g;
  if (inLayer.z > 0.5) gLA.z = textureLod(tWeather, u2 + uLife.xy, mipW).b;
  if (inLayer.w > 0.5) gLA.w = textureLod(tWeather, u3 + uLife.xy, mipW).a;
  if (uLifeW > 0.002) {
    mediump vec4 gLA2 = vec4(0.0);
    if (inLayer.x > 0.5 && !lane0Wave) gLA2.x = textureLod(tWeather, u0 + uLife.zw, mipW).r;
    if (inLayer.y > 0.5) gLA2.y = textureLod(tWeather, u1 + uLife.zw, mipW).g;
    if (inLayer.z > 0.5) gLA2.z = textureLod(tWeather, u2 + uLife.zw, mipW).b;
    if (inLayer.w > 0.5) gLA2.w = textureLod(tWeather, u3 + uLife.zw, mipW).a;
    gLA = mix(gLA, gLA2, uLifeW);
  }

  if (uSheetOn > 0.5) {
    mediump vec4 gLB = vec4(0.0);
    mediump vec4 gSw = vec4(0.0);
    vec2 b0 = genusSheetB(baseUv + k0 * invTileKm + w0);
    vec2 b1 = genusSheetB(baseUv + k1 * invTileKm + w1);
    vec2 b2 = genusSheetB(baseUv + k2 * invTileKm + w2);
    vec2 b3 = genusSheetB(baseUv + k3 * invTileKm + w3);
    if (inLayer.x > 0.5 && !lane0Wave) { gLB.x = textureLod(tWeather, b0 + uLife.xy, mipW).r; gSw.x = genusSheetW(pKm + k0); }
    if (inLayer.y > 0.5) { gLB.y = textureLod(tWeather, b1 + uLife.xy, mipW).g; gSw.y = genusSheetW(pKm + k1); }
    if (inLayer.z > 0.5) { gLB.z = textureLod(tWeather, b2 + uLife.xy, mipW).b; gSw.z = genusSheetW(pKm + k2); }
    if (inLayer.w > 0.5) { gLB.w = textureLod(tWeather, b3 + uLife.xy, mipW).a; gSw.w = genusSheetW(pKm + k3); }
    if (uLifeW > 0.002) {
      mediump vec4 gLB2 = vec4(0.0);
      if (inLayer.x > 0.5 && !lane0Wave) gLB2.x = textureLod(tWeather, b0 + uLife.zw, mipW).r;
      if (inLayer.y > 0.5) gLB2.y = textureLod(tWeather, b1 + uLife.zw, mipW).g;
      if (inLayer.z > 0.5) gLB2.z = textureLod(tWeather, b2 + uLife.zw, mipW).b;
      if (inLayer.w > 0.5) gLB2.w = textureLod(tWeather, b3 + uLife.zw, mipW).a;
      gLB = mix(gLB, gLB2, uLifeW);
    }
    gSheetDiff = clamp(gLA - gLB, vec4(-1.0), vec4(1.0));
    mediump vec4 gSw3D = clamp(mix(gSw, clamp(gSw * 0.44 + 0.56 * hf + 0.14 * gSheetDiff, vec4(0.0), vec4(1.0)), 0.74 * uGenusOn), vec4(0.0), vec4(1.0));
    gLA = genusSheetMix(gLA, gLB, gSw3D);
  }

  mediump vec4 cov = gLA;

  // 2) 장파장 비주기 변조 (genusLsField)
  if (uLsAmt > 0.001) {
    mediump vec4 gLs = vec4(
      inLayer.x > 0.5 ? genusLsField(pKm + k0) : 0.5,
      inLayer.y > 0.5 ? genusLsField(pKm + k1) : 0.5,
      inLayer.z > 0.5 ? genusLsField(pKm + k2) : 0.5,
      inLayer.w > 0.5 ? genusLsField(pKm + k3) : 0.5
    );
    mediump vec4 gLsExp = exp(-uLsAmt * (vec4(1.0) - 0.65 * uGenusFloor) * 0.75 * (2.0 * gLs - 1.0));
    mediump vec4 covC = clamp(cov, vec4(0.0), vec4(1.0));
    cov = pow(max(covC, vec4(1e-4)), gLsExp) * step(vec4(1e-4), covC);
  }

  // 2.5) 덩어리 생애 — 무늬 값을 운량 문턱 둘레에서 ±0.25·진폭만큼 올리고 내림(매크로 컷 전이라 덩어리가 실제로 생기고 사라짐).
  // 화소 발자국이 λ 를 넘는 먼 곳은 평균(0)으로 — 깜빡임 방지.
  // 매크로가 있는 레인은 생애를 무늬 값이 아니라 목표 운량(gMC)에 곱함(아래 3단계) — 문턱 전에 무늬에 더하면 분산이 늘어
  // 문턱이 높은 저운량에서 넓이가 부풀었음(중층 고리 5 % → 보이는 넓이 11 %, 30 % → 27 %, 2026-12-19 하네스). 목표 운량을
  // 평균 0 인 생애장으로 흔들면 덩어리는 그대로 생기고 사라지되 평균 넓이는 목표와 같음.
  mediump vec4 cycC = vec4(0.0);
  if (dot(uCycleAmp, inLayer) > 0.001) {
    vec4 cycFade = vec4(1.0) - smoothstep(uCellLamKm * 500.0, uCellLamKm * 2000.0, vec4(footM));
    vec4 cycA = uCycleAmp * cycFade * 0.25;
    if (inLayer.x > 0.5 && !lane0Wave && cycA.x > 0.001 && cov.x > 1e-4) { mediump float cf = cycA.x * cycleField(pKm + k0, uCellLamKm.x, uCycle.x); if (uMacroOn > 0.5 && uMacroBandIdx.x >= -0.5) cycC.x = cf; else cov.x = clamp(cov.x + cf, 1e-4, 1.0); }
    if (inLayer.y > 0.5 && cycA.y > 0.001 && cov.y > 1e-4) { mediump float cf = cycA.y * cycleField(pKm + k1, uCellLamKm.y, uCycle.y); if (uMacroOn > 0.5 && uMacroBandIdx.y >= -0.5) cycC.y = cf; else cov.y = clamp(cov.y + cf, 1e-4, 1.0); }
    if (inLayer.z > 0.5 && cycA.z > 0.001 && cov.z > 1e-4) { mediump float cf = cycA.z * cycleField(pKm + k2, uCellLamKm.z, uCycle.z); if (uMacroOn > 0.5 && uMacroBandIdx.z >= -0.5) cycC.z = cf; else cov.z = clamp(cov.z + cf, 1e-4, 1.0); }
    if (inLayer.w > 0.5 && cycA.w > 0.001 && cov.w > 1e-4) { mediump float cf = cycA.w * cycleField(pKm + k3, uCellLamKm.w, uCycle.w); if (uMacroOn > 0.5 && uMacroBandIdx.w >= -0.5) cycC.w = cf; else cov.w = clamp(cov.w + cf, 1e-4, 1.0); }
  }

  // 3) 매크로 히스토그램 문턱 LUT 컷 + 컬 왜곡·구멍 경계 다중스케일 프랙탈 파쇄 (3km 텍셀 매끈한 타원 제거)
  if (uMacroOn > 0.5) {
    float extKm = max(uMacroExtentM * 0.001, 1.0);
    mediump vec4 gMC = vec4(1.0);
    mediump vec4 gMS = vec4(0.0);
    if (inLayer.x > 0.5 && uMacroBandIdx.x >= -0.5) {
      vec2 mUv = clamp((pKm + vec2(uMacroDriftU.x, uMacroDriftV.x)) / extKm + 0.5, vec2(0.0), vec2(1.0));
      mediump vec4 ms = sampleMacroPair(mUv, uMacroMix);
      gMC.x = uMacroBandIdx.x < 0.5 ? ms.r : uMacroBandIdx.x < 1.5 ? ms.g : ms.b;
      gMC.x = clamp(gMC.x * (1.0 + 4.0 * cycC.x), 0.0, 1.0);
      gMS.x = breakCloudHole(pKm, k0, d0, textureLod(tMacroLut, vec2(clamp(gMC.x, 0.0, 1.0), 0.5), 0.0).r, uWisp.x);
    }
    if (inLayer.y > 0.5 && uMacroBandIdx.y >= -0.5) {
      vec2 mUv = clamp((pKm + vec2(uMacroDriftU.y, uMacroDriftV.y)) / extKm + 0.5, vec2(0.0), vec2(1.0));
      mediump vec4 ms = sampleMacroPair(mUv, uMacroMix);
      gMC.y = uMacroBandIdx.y < 0.5 ? ms.r : uMacroBandIdx.y < 1.5 ? ms.g : ms.b;
      gMC.y = clamp(gMC.y * (1.0 + 4.0 * cycC.y), 0.0, 1.0);
      gMS.y = breakCloudHole(pKm, k1, d1, textureLod(tMacroLut, vec2(clamp(gMC.y, 0.0, 1.0), 0.5), 0.0).g, uWisp.y);
    }
    if (inLayer.z > 0.5 && uMacroBandIdx.z >= -0.5) {
      vec2 mUv = clamp((pKm + vec2(uMacroDriftU.z, uMacroDriftV.z)) / extKm + 0.5, vec2(0.0), vec2(1.0));
      mediump vec4 ms = sampleMacroPair(mUv, uMacroMix);
      gMC.z = uMacroBandIdx.z < 0.5 ? ms.r : uMacroBandIdx.z < 1.5 ? ms.g : ms.b;
      gMC.z = clamp(gMC.z * (1.0 + 4.0 * cycC.z), 0.0, 1.0);
      gMS.z = breakCloudHole(pKm, k2, d2, textureLod(tMacroLut, vec2(clamp(gMC.z, 0.0, 1.0), 0.5), 0.0).b, uWisp.z);
    }
    if (inLayer.w > 0.5 && uMacroBandIdx.w >= -0.5) {
      vec2 mUv = clamp((pKm + vec2(uMacroDriftU.w, uMacroDriftV.w)) / extKm + 0.5, vec2(0.0), vec2(1.0));
      mediump vec4 ms = sampleMacroPair(mUv, uMacroMix);
      gMC.w = uMacroBandIdx.w < 0.5 ? ms.r : uMacroBandIdx.w < 1.5 ? ms.g : ms.b;
      gMC.w = clamp(gMC.w * (1.0 + 4.0 * cycC.w), 0.0, 1.0);
      gMS.w = breakCloudHole(pKm, k3, d3, textureLod(tMacroLut, vec2(clamp(gMC.w, 0.0, 1.0), 0.5), 0.0).a, uWisp.w);
    }
    mediump vec4 gLin = clamp((cov - gMS) / max(vec4(1.0) - gMS, vec4(1e-3)), vec4(0.0), vec4(1.0));
    mediump vec4 gEdgeTargetPow = mix(vec4(1.85), vec4(1.12), clamp(uWisp, vec4(0.0), vec4(1.0)));
    mediump vec4 gMacroEdgePow = mix(vec4(1.0), gEdgeTargetPow, clamp(gMS * 1.25, 0.0, 1.0) * (vec4(1.0) - smoothstep(vec4(0.72), vec4(0.96), gMC)));
    mediump vec4 cutCov = pow(max(gLin, vec4(1e-4)), gMacroEdgePow) * step(vec4(1e-4), gLin);
    mediump vec4 hasMacro = step(vec4(-0.5), uMacroBandIdx);
    cov = mix(cov, cutCov, hasMacro);
  }

  // 3.5) 2D 운량(cov) 다중스케일 세포 뭉침·찢김 (매크로/로컬 타일 구멍 경계를 뭉친 구름 덩어리·조각으로 파쇄; 고층 빙정·층운 시트는 부드럽게 완화)
  mediump vec4 clumpW = (vec4(1.0) - 0.65 * smoothstep(vec4(0.08), vec4(0.32), uGenusFloor)) * (vec4(1.0) - 0.78 * smoothstep(vec4(0.45), vec4(0.85), uIceFrac));
  if (inLayer.x > 0.5 && !lane0Wave && uGenusOn.x > 0.5) cov.x = mix(cov.x, clumpCloudCov(pKm, k0, d0, cov.x, uWisp.x, footM), clumpW.x);
  if (inLayer.y > 0.5 && uGenusOn.y > 0.5) cov.y = mix(cov.y, clumpCloudCov(pKm, k1, d1, cov.y, uWisp.y, footM), clumpW.y);
  if (inLayer.z > 0.5 && uGenusOn.z > 0.5) cov.z = mix(cov.z, clumpCloudCov(pKm, k2, d2, cov.z, uWisp.z, footM), clumpW.z);
  if (inLayer.w > 0.5 && uGenusOn.w > 0.5) cov.w = mix(cov.w, clumpCloudCov(pKm, k3, d3, cov.w, uWisp.w, footM), clumpW.w);

  // 매크로 컷 직후 빈 공간 조기 탈출 (tGrowth 미사용 시 세포·3D 셰이프·단면 계산 전체 생략)
  if (!lane0Wave && !inOroSea && !(uGrowthOn > 0.5 && uGrowthStrength > 0.001) && dot(step(vec4(1e-4), cov), inLayer) < 0.5) {
    return 0.0;
  }

  // 4) 네이티브 세포 무늬 (ac/sc): 매크로 LUT 컷 **직후** 적용 (난류 강도 기반 등방성 완화)
  if (dot(uCellAmp, inLayer) > 0.001) {
    if (inLayer.x > 0.5 && !lane0Wave && uCellAmp.x > 0.001 && cov.x > 1e-4) {
      cov.x = mix(cov.x, evalCellLane(pKm + vec2(uDriftKmU.x, uDriftKmV.x), uCellLamKm.x, uCellDir.x, cov.x, footM, uTurbulence.x), uCellAmp.x);
    }
    if (inLayer.y > 0.5 && uCellAmp.y > 0.001 && cov.y > 1e-4) {
      cov.y = mix(cov.y, evalCellLane(pKm + vec2(uDriftKmU.y, uDriftKmV.y), uCellLamKm.y, uCellDir.y, cov.y, footM, uTurbulence.y), uCellAmp.y);
    }
    if (inLayer.z > 0.5 && uCellAmp.z > 0.001 && cov.z > 1e-4) {
      cov.z = mix(cov.z, evalCellLane(pKm + vec2(uDriftKmU.z, uDriftKmV.z), uCellLamKm.z, uCellDir.z, cov.z, footM, uTurbulence.z), uCellAmp.z);
    }
    if (inLayer.w > 0.5 && uCellAmp.w > 0.001 && cov.w > 1e-4) {
      cov.w = mix(cov.w, evalCellLane(pKm + vec2(uDriftKmU.w, uDriftKmV.w), uCellLamKm.w, uCellDir.w, cov.w, footM, uTurbulence.w), uCellAmp.w);
    }
  }

  // 4.5) GPU 4층 근거리 구름 성장 PDE 변조 (응결 질량 qc, 상승기류 w, 성숙도 m, 가장자리 증발 qv)
  mediump vec4 gGrowW = vec4(0.5);
  mediump vec4 gGrowM = vec4(0.0);
  if (uGrowthOn > 0.5 && uGrowthStrength > 0.001) {
    mediump float gEnv = 1.0 - smoothstep(0.65 * uGrowthExtentM, 1.35 * uGrowthExtentM, length(planeM));
    mediump float gMix = clamp(uGrowthStrength * gEnv, 0.0, 0.85);
    mediump vec4 gMixV = gMix * growthIceW();
    if (gMix > 0.001) {
      if (inLayer.x > 0.5 && !lane0Wave) {
        mediump vec4 gr = sampleGrowthLane(planeM, 0);
        mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r));
        cov.x = clamp(mix(cov.x, mix(cov.x, gr.g, 0.58) * dryCut, gMixV.x), 0.0, 1.0);
        gGrowW.x = gr.b; gGrowM.x = gr.a;
      }
      if (inLayer.y > 0.5) {
        mediump vec4 gr = sampleGrowthLane(planeM, 1);
        mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r));
        cov.y = clamp(mix(cov.y, mix(cov.y, gr.g, 0.58) * dryCut, gMixV.y), 0.0, 1.0);
        gGrowW.y = gr.b; gGrowM.y = gr.a;
      }
      if (inLayer.z > 0.5) {
        mediump vec4 gr = sampleGrowthLane(planeM, 2);
        mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r));
        cov.z = clamp(mix(cov.z, mix(cov.z, gr.g, 0.58) * dryCut, gMixV.z), 0.0, 1.0);
        gGrowW.z = gr.b; gGrowM.z = gr.a;
      }
      if (inLayer.w > 0.5) {
        mediump vec4 gr = sampleGrowthLane(planeM, 3);
        mediump float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r));
        cov.w = clamp(mix(cov.w, mix(cov.w, gr.g, 0.58) * dryCut, gMixV.w), 0.0, 1.0);
        gGrowW.w = gr.b; gGrowM.w = gr.a;
      }
    }
  }

  // 2D 덮임(cov)이 모두 0이면 3D tShape 조회 및 연직 단면 계산 생략
  if (!lane0Wave && !inOroSea && dot(step(vec4(1e-4), cov), inLayer) < 0.5) {
    return 0.0;
  }

  // 5) 운종별 수직 단면 (gDome / gLens / gDomeL, cloudFlowShader.ts 일치)
  mediump float gTn = 0.0;
  if (detailed) {
    gTn = clamp((textureLod(tShape, vec3(baseUv.x * 2.0, heightM * 0.0022 + 0.31, baseUv.y * 2.0), 0.0).r - 0.7906) / 0.157, -1.5, 1.5);
  }
  mediump vec4 gCloudMask = smoothstep(vec4(0.0), vec4(1.5 / 255.0), cov);
  mediump vec4 gRamp = smoothstep(vec4(0.0), max(uGenusBase, vec4(1e-4)), hf);
  mediump vec4 gDome = gRamp * pow(max(vec4(1.0) - hf, vec4(1e-4)), max(uGenusTop, vec4(0.05)));
  mediump vec4 gCoreH = clamp(uGenusBase * 1.08 + (vec4(1.0) - cov) * 0.28 + (0.18 * gSheetDiff + 0.10 * gTn), vec4(0.16), vec4(0.72));
  mediump vec4 gSheetFloorW = smoothstep(vec4(0.05), vec4(0.25), uGenusFloor);
  mediump vec4 gCoreElevW = mix(exp(-6.5 * (hf - gCoreH) * (hf - gCoreH)), vec4(1.0), gSheetFloorW * 0.85);
  mediump vec4 gFloorMask = max(smoothstep(vec4(0.18), vec4(0.68), cov), smoothstep(vec4(0.004), vec4(0.12), cov) * gSheetFloorW);
  cov = mix(cov, mix(uGenusFloor, vec4(1.0), cov), gFloorMask * gCoreElevW * uGenusOn);

  mediump vec4 gCenter1 = clamp(vec4(0.50) + (0.24 * gSheetDiff + 0.12 * gTn), vec4(0.20), vec4(0.80));
  mediump vec4 gHalfSpan1 = max(mix(vec4(0.20), vec4(0.28), gSheetFloorW) + vec4(0.30) * cov, vec4(0.16));
  mediump vec4 gDist1 = clamp(abs(hf - gCenter1) / gHalfSpan1, vec4(0.0), vec4(1.0));
  mediump vec4 gLensPow = mix(vec4(0.80), vec4(1.75), gSheetFloorW);
  mediump vec4 gLens = clamp(vec4(1.0) - pow(max(gDist1, vec4(1e-4)), gLensPow) + 0.10 * gTn * (vec4(1.0) - cov * 0.5), vec4(0.0), vec4(1.0));

  mediump vec4 gUp = clamp((hf - gCoreH) / max(vec4(1.0) - gCoreH, vec4(1e-3)), vec4(0.0), vec4(1.0));
  mediump vec4 gDn = clamp((gCoreH - hf) / max(gCoreH, vec4(1e-3)), vec4(0.0), vec4(1.0));
  mediump vec4 gWedge = vec4(1.0) - max(pow(max(gUp, vec4(1e-4)), vec4(0.78)), pow(max(gDn, vec4(1e-4)), vec4(0.86)) * 0.96) + 0.12 * gTn * (vec4(1.0) - cov * 0.45);
  mediump vec4 gDomeL = gRamp * clamp(gWedge, vec4(0.0), vec4(1.0));
  mediump vec4 gHs = mix(mix(gDome, gLens, clamp(uGenusMode, vec4(0.0), vec4(1.0))), gDomeL, clamp(uGenusMode - vec4(1.0), vec4(0.0), vec4(1.0)));

  // 상승기류(w)와 성장 성숙도(m)에 따른 연직 돔/탑 솟구침 및 상부 모루 확산
  if (uGrowthOn > 0.5 && uGrowthStrength > 0.001) {
    mediump vec4 wLift = clamp((gGrowW - vec4(0.5)) * 2.0, vec4(-0.6), vec4(1.0));
    mediump vec4 topEnv = smoothstep(vec4(0.30), vec4(0.85), hf);
    mediump vec4 upBoost = (wLift * 0.24 + gGrowM * 0.28 * topEnv) * uGrowthStrength * growthIceW();
    gHs = clamp(gHs + upBoost * gRamp, vec4(0.0), vec4(1.0));
  }

  // 3D 적란운(Cb) 모루(Anvil) 상층 확산 + 중층 잘록한 허리 + 일중 대류 위상 변조
  if (dot(uAnvilLanes, inLayer) > 0.001) {
    mediump vec4 anvilTop = smoothstep(vec4(0.60), vec4(0.84), hf) * (vec4(1.0) - smoothstep(vec4(0.90), vec4(1.0), hf));
    mediump vec4 waistPinch = smoothstep(vec4(0.28), vec4(0.50), hf) * (vec4(1.0) - smoothstep(vec4(0.54), vec4(0.76), hf));
    mediump float convBoost = (uConvectionPhase - 0.5) * 0.26;
    mediump vec4 gAnvil = clamp(gHs * (vec4(1.0) - 0.22 * waistPinch) + anvilTop * (0.42 + convBoost) + convBoost * 0.16 * gRamp, vec4(0.0), vec4(1.0));
    gHs = mix(gHs, gAnvil, clamp(uAnvilLanes, vec4(0.0), vec4(1.0)));
  }

  mediump vec4 covPow = pow(max(cov, vec4(1e-4)), uDensPow);
  mediump vec4 iceSoftW = smoothstep(vec4(0.45), vec4(0.85), uIceFrac);
  mediump vec4 gSdWater = (cov - (vec4(1.0) - gHs)) * max(uGenusEdge, vec4(1.0));
  mediump vec4 gSdIce = cov * gHs * clamp(uGenusEdge, vec4(0.35), vec4(1.2));
  mediump vec4 gSd = mix(gSdWater, gSdIce, iceSoftW);
  mediump vec4 gDens = clamp(gSd, vec4(0.0), vec4(1.0)) * covPow * smoothstep(vec4(0.0), vec4(2.0 / 255.0), cov);
  // 투명도 다양화 (genusThin + genusTauVar)
  if (detailed && dot(uThin, inLayer) > 0.001) {
    mediump vec4 coarseCov = textureLod(tWeather, baseUv, mipW + 3.0);
    gDens *= mix(vec4(1.0), mix(vec4(1.0) - uThin, vec4(1.0), smoothstep(vec4(0.08), vec4(0.6), coarseCov)), step(vec4(1e-3), uThin));
  }
  if (dot(uTauVar, inLayer) > 0.001) {
    gDens *= mix(vec4(1.0), exp(uTauVar * (gTn - 0.35)), step(vec4(1e-3), uTauVar));
  }
  mediump vec4 vBox = smoothstep(vec4(0.0), vec4(0.18), hf) * (1.0 - smoothstep(vec4(0.68), vec4(1.0), hf));
  mediump vec4 boxDens = covPow * step(vec4(1e-4), cov) * vBox;
  mediump vec4 rawDens = mix(boxDens, gDens, uGenusOn) * inLayer;

  // S6 광학두께 대리 깊이 (하늘빛 AO용)
  mediump vec4 gColDens = clamp(cov * max(uGenusEdge, vec4(1.0)), vec4(0.0), vec4(1.0)) * covPow * gCloudMask;
  mediump vec4 gSpanUp = max((vec4(1.0) - hf) * 0.72, vec4(0.0));
  mediump vec4 depthVec = (0.95 * gColDens * gSpanUp * thick * uDensityScales * 0.25) * inLayer;

  // 6) 네이티브 3D 파동장 (레인 0 흐린 날/비구름 채우기) + 컬 변형·연직 시어·구멍 호흡·다중스케일 너덜경계
  if (lane0Wave) {
    vec2 wWindDir = d0 > 1e-3 ? (k0 / d0) : vec2(1.0, 0.0);
    vec2 wShearM = wWindDir * ((hf.x - 0.5) * 520.0);
    vec2 wxy = planeM + uWaveDriftM + wShearM;
    vec3 wuv = vec3(wxy / max(2.0 * uWaveBox.x, 1000.0) + 0.5, hf.x);
    mediump float wv = textureLod(tWave, wuv, 0.0).r;
    mediump float ws = wv - uWaveP.x;
    if (detailed && abs(ws) < 1.8) {
      vec3 rPos1 = vec3(wxy.x, heightM * 1.15, wxy.y) * 0.00038 + vec3(d0 * 0.055, 0.0, -d0 * 0.041);
      mediump float wr1 = clamp((textureLod(tShape, rPos1, 0.0).r - 0.7906) / 0.157, -1.5, 1.5);
      mediump float wr2 = (textureLod(tNoiseTile, wxy * 0.00042 + vec2(d0 * 0.028, -d0 * 0.022), 0.0).a - 0.5) * 2.0;
      mediump float wr3 = clamp((textureLod(tShape, rPos1 * 2.35 + vec3(0.37, 0.61, 0.23), 0.0).r - 0.7906) / 0.157, -1.5, 1.5);
      ws += (0.42 * wr1 + 0.26 * wr2 + 0.20 * wr3) / max(sqrt(max(uWaveP.z, 1.0)), 1.0) * exp(-ws * ws * 1.15);
    }
    mediump float wfb = clamp((heightM - uWaveBox.y) / max(uWaveBox.z, 1.0), 0.0, 1.0);
    mediump float wprof = 0.25 + 0.75 * pow(max(wfb, 1e-4), 0.6667) * step(1e-4, wfb);
    mediump float wc = clamp(uWaveP.z * ws, 0.0, 1.0);
    if (detailed && wc > 0.001 && wc < 0.999) {
      mediump float wshRaw = textureLod(tShape, vec3(wxy.x, heightM * 1.15, wxy.y) * 0.00022 + vec3(d0 * 0.032, 0.0, d0 * 0.024), 0.0).r;
      mediump float wshN = clamp(0.5 + (wshRaw - 0.7906) / 0.24, 0.0, 1.0);
      mediump float wFine = textureLod(tNoiseTile, wxy * 0.00032 + vec2(d0 * 0.018, -d0 * 0.013), 0.0).a;
      mediump float wshMix = mix(wshN, wFine, 0.38);
      mediump float wCarveFloor = clamp(uWaveP.z * 0.26, 0.24, 0.56);
      mediump float carve = (1.0 - wshMix) * mix(wCarveFloor, 1.0, uWaveP.y);
      wc = clamp((wc - carve) / max(1.0 - carve, 0.15), 0.0, 1.0);
    }
    rawDens.x = wprof * wc * (1.0 + 0.3 * (1.0 - uWaveP.y) * tanh(clamp(wv, -4.0, 4.0)));
    depthVec.x = wc * (1.0 - wfb);
  }

  mediump float rawSum = dot(rawDens, vec4(1.0));
  if (rawSum <= 0.001 && !inOroSea) return 0.0;

  // 7) 네이티브 뭉게구름 표면 혹(billow): cloudBillow.ts 수식 일치 (깎기 꼴)
  if (detailed && uBillowOn > 0.5 && dot(uBillowLanes, inLayer) > 0.5) {
    mediump vec4 bNear = uBillowLanes * inLayer * step(vec4(-uBillowP.y), gSd) * step(gSd, vec4(1.0 + uBillowP.y));
    if (dot(bNear, vec4(1.0)) > 0.5) {
      mediump float bField = evalBillowField(vec3(planeM.x, planeM.y, heightM), footM);
      mediump float bV = uBillowP.w > 0.5 ? min(bField, 0.0) : bField;
      mediump vec4 bH = smoothstep(vec4(0.05), vec4(0.30), hf);
      mediump vec4 bBaseScale = rawDens / max(clamp(gSd, vec4(0.0), vec4(1.0)), vec4(1e-4));
      rawDens = mix(rawDens, clamp(gSd + uBillowP.y * bV * bH - uBillowP.z, vec4(0.0), vec4(1.0)) * clamp(bBaseScale, vec4(0.0), vec4(1.0)), bNear);
      rawSum = dot(rawDens, vec4(1.0));
      if (rawSum <= 0.001) return 0.0;
    }
  }

  // 8) Legacy shapeRepeat 기반 영점 정규화(0.7906) 3D 침식 + 조건부 카빙 + 권운 바람결 실타래
  if (detailed && (!lane0Wave || dot(rawDens.yzw, vec3(1.0)) > 0.001)) {
    mediump vec4 dw = rawDens / max(rawSum, 1e-4);
    mediump float wispW = clamp(dot(uWisp, dw), 0.0, 1.0);
    mediump float highDeckW = smoothstep(5200.0, 8200.0, heightM);
    mediump float iceMix = smoothstep(0.45, 0.85, dot(uIceFrac, dw));

    vec3 shapePos = posEcef * uShapeRepeat + uShapeOffset;
    mediump float sMain = textureLod(tShape, shapePos, 0.0).r;
    mediump float shapeZero = clamp(0.5 + (sMain - 0.7906) / 0.314, 0.0, 1.0);
    mediump vec4 shapeN = vec4(shapeZero);

    // 권운/상층 바람결 실타래 (uWisp > 0; 빙정 고층운은 리지 대신 부드러운 실크 톤·낮은 굽힘 적용)
    if (wispW > 0.02) {
      vec2 dirV = dw.x * vec2(sin(uGrainDir.x), cos(uGrainDir.x))
                + dw.y * vec2(sin(uGrainDir.y), cos(uGrainDir.y))
                + dw.z * vec2(sin(uGrainDir.z), cos(uGrainDir.z))
                + dw.w * vec2(sin(uGrainDir.w), cos(uGrainDir.w));
      vec2 ww = length(dirV) > 1e-4 ? normalize(dirV) : vec2(0.0, 1.0);
      vec2 wn = vec2(-ww.y, ww.x);
      float gA = dot(planeM, ww);
      float gC = dot(planeM, wn);
      mediump float hfAct = dot(hf, dw);
      float bend = clamp((textureLod(tShape, vec3(gA * 0.22, hfAct * 1650.0 + 37.0, gC * 0.22) * uShapeRepeat + uShapeOffset, 0.0).r - 0.7906) / 0.157, -1.0, 1.0);
      float cw = gC + bend * mix(620.0 + 520.0 * highDeckW, 210.0, iceMix);
      float sW1 = clamp((textureLod(tShape, vec3(gA / (6.0 + 5.0 * highDeckW), hfAct * 1850.0, cw) * uShapeRepeat * 2.8 + uShapeOffset, 0.0).r - 0.7906) / 0.157, -1.0, 1.0);
      mediump float rBase = clamp(1.0 - abs(sW1), 0.0, 1.0);
      mediump float ridge = pow(max(rBase, 1e-4), 1.42) * step(1e-4, rBase);
      mediump float silky = 0.28 + 0.72 * smoothstep(-0.70, 0.80, sW1);
      // 고층 빙정(iceMix): 얇은 기저 베일(하부·저밀도)은 부드러운 silky 를 유지하고,
      // 상부·밀도 코어에서는 양(+)의 봉우리 깃털 결(featherPeak)을 혼합해 베일과 깃털 가닥이 공존하게 합니다.
      mediump float featherPeak = pow(smoothstep(-0.15, 0.82, sW1), 1.35);
      mediump float iceFeatherW = smoothstep(0.32, 0.78, hfAct) * smoothstep(0.18, 0.62, rawSum);
      mediump float iceWisp = mix(silky, 0.48 * silky + 0.52 * featherPeak, iceFeatherW);
      mediump float wispTex = mix(ridge, iceWisp, iceMix);
      shapeN = mix(shapeN, vec4(clamp(0.68 * wispTex + 0.32 * shapeZero, 0.0, 1.0)), clamp(uWisp, vec4(0.0), vec4(1.0)));
    }

    // 평균 보존 침식 (cloudFlowShader.ts S7 일치 — 강제 최소값 없음)
    mediump vec4 erodeFade = max(
      mix(vec4(1.0 - smoothstep(400.0, 2200.0, footM)), vec4(1.0 - smoothstep(8000.0, 45000.0, footM)), clamp(uWisp, vec4(0.0), vec4(1.0))),
      vec4(0.52 * (1.0 - smoothstep(12000.0, 65000.0, footM)))
    );
    mediump vec4 erodeAmt = uErode * erodeFade;
    mediump vec4 carved = rawDens * clamp(vec4(1.0) + erodeAmt * (2.0 * shapeN - 1.0), vec4(0.0), vec4(2.0));

    // 조건부 카빙: 고체 구름 내부(rawSum > 0.78)는 건드리지 않고, 구름·구멍 경계(rimMask)에만 3D 너덜 카빙 자동 적용 (고층 빙정은 반투명 실타래 유지를 위해 하드 컷아웃 카빙 제거)
    mediump float rimMask = smoothstep(0.01, 0.14, rawSum) * (1.0 - smoothstep(0.32, 0.78, rawSum));
    mediump float carveFade = max(highDeckW, max(1.0 - smoothstep(4500.0, 22000.0, footM), 0.44 * exp(-max(footM - 2200.0, 0.0) / 14000.0)));
    mediump float iceCarveKeep = 1.0 - iceMix;
    mediump vec4 carveAmt = max(uCarve, vec4(max(0.32 * highDeckW, 0.34 * rimMask))) * carveFade * iceCarveKeep;
    if (dot(carveAmt, dw) > 0.01) {
      mediump float hfAct = dot(hf, dw);
      mediump float vertEdge = smoothstep(0.38, 0.0, hfAct) * 0.98 + smoothstep(0.34, 0.98, hfAct) * 1.15;
      mediump vec4 invShape = clamp(vec4(1.0) - shapeN, vec4(0.0), vec4(1.0));
      mediump vec4 gLo = carveAmt * (0.82 + 0.48 * vertEdge) * pow(max(invShape, vec4(1e-4)), vec4(1.12)) * step(vec4(1e-4), invShape);
      carved *= smoothstep(gLo * 0.28, gLo * 0.94 + vec4(1e-3), carved);
    }

    rawDens = lane0Wave ? vec4(rawDens.x, carved.yzw) : carved;
    rawSum = dot(rawDens, vec4(1.0));
    if (rawSum <= 0.001) return 0.0;
  }

  // 9) Legacy sampleMedia 1:1 소광 계산: saturate(rawDens * densityScales * getLayerDensity(hf)) * extUnit
  //    단, 파동장 덱(lane0Wave)은 wprof가 수직 프로파일을 대체하므로 getLayerDensity.x 중복 곱셈 차단 (cloudWave.ts:446 일치)
  mediump vec4 ld = getLayerDensity(hf);
  if (lane0Wave) ld.x = 1.0;
  mediump vec4 layerDens = clamp(rawDens * uDensityScales * ld, vec4(0.0), vec4(1.0));
  mediump float densSum = dot(layerDens, vec4(1.0));

  // 지형 계곡 운해(Sea of Clouds): 저고도(0..uOrographicP.y) 부드러운 뭉게 운해
  mediump float seaDens = 0.0;
  mediump float seaHf = 0.5;
  if (inOroSea) {
    seaHf = clamp(heightM / max(uOrographicP.y, 60.0), 0.0, 1.0);
    mediump float seaTopWave = textureLod(tNoiseTile, pKm * 0.065, 0.0).r * 0.22;
    mediump float seaVert = smoothstep(0.0, 0.14, seaHf) * (1.0 - smoothstep(0.62 + seaTopWave, 0.98, seaHf));
    mediump float seaBillow = 0.72;
    if (detailed) {
      seaBillow = clamp(0.45 + (textureLod(tShape, vec3(planeM.x, heightM * 1.8, planeM.y) * 0.00024, 0.0).r - 0.7906) * 4.5, 0.15, 1.0);
    }
    seaDens = uOrographicP.x * seaVert * seaBillow * 0.12;
  }

  float totalDens = float(densSum) + float(seaDens);
  if (volBadF(totalDens) || totalDens <= 1e-5) return 0.0;

  float invSum = 1.0 / max(totalDens, 1e-5);
  outIce = clamp(float(dot(layerDens, uIceFrac)) * invSum, 0.0, 1.0);
  outHFrac = clamp((float(dot(layerDens, hf)) + float(seaDens * seaHf)) * invSum, 0.0, 1.0);
  outDepth = clamp((float(dot(layerDens, depthVec)) + float(seaDens * (1.0 - seaHf) * 0.6)) * invSum, 0.0, 1.0);
  outAO = clamp((float(dot(layerDens, uGenusAO)) + float(seaDens) * 0.85) * invSum, 0.0, 1.0);
  outBeamT = clamp((float(dot(layerDens, max(uBeamTrans, vec4(0.0)))) + float(seaDens)) * invSum, 0.0, 1.0);

  return float(totalDens) * uExtUnit;
}

// 태양 행진 전용 밀도 평가 (단일 매크로 샘플로 IR 축소, 분산 보존 genusSheetMix·3종 운종 단면 유지)
mediump float evalSunDensity(vec3 posEcef, float heightM) {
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
