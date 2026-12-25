/**
 * customCloudDistGlsl.ts — 구름 분포(2D 운량) 계산 GLSL. 행진 셰이더(customCloudRaymarch2)와 분포 굽기(customCloudDistBake)가 같은 글을 씀.
 *
 * 들어오는 변수: planeM · pKm · invTileM · baseUv · hf · inLayer · footM.  나가는 변수: cov(레인별 운량 무늬) · gSheetDiff · lane0Wave · mipW · k0..k3 · d0..d3.
 * DIST_PRELUDE 는 뒤에서도 쓰는 선언, DIST_BODY 는 계산. 그 사이의 DIST_READ_OPEN 은 DIST_BAKE 일 때만 '먼 표본은 구운 값 읽기' 분기를 엶.
 */
export const DIST_PRELUDE = /* glsl */ `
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
  mediump vec4 cov = vec4(0.0);
  mediump vec4 gThinCut = vec4(0.0);
`;

export const DIST_BODY = /* glsl */ `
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

  cov = gLA;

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
    gThinCut = mix(vec4(0.0), gMS, hasMacro);
  }

  // 3.5) 2D 운량(cov) 다중스케일 세포 뭉침·찢김 (매크로/로컬 타일 구멍 경계를 뭉친 구름 덩어리·조각으로 파쇄; 고층 빙정·층운 시트는 부드럽게 완화)
  mediump vec4 clumpW = (vec4(1.0) - 0.65 * smoothstep(vec4(0.08), vec4(0.32), uGenusFloor)) * (vec4(1.0) - 0.78 * smoothstep(vec4(0.45), vec4(0.85), uIceFrac));
  if (inLayer.x > 0.5 && !lane0Wave && uGenusOn.x > 0.5) cov.x = mix(cov.x, clumpCloudCov(pKm, k0, d0, cov.x, uWisp.x, footM), clumpW.x);
  if (inLayer.y > 0.5 && uGenusOn.y > 0.5) cov.y = mix(cov.y, clumpCloudCov(pKm, k1, d1, cov.y, uWisp.y, footM), clumpW.y);
  if (inLayer.z > 0.5 && uGenusOn.z > 0.5) cov.z = mix(cov.z, clumpCloudCov(pKm, k2, d2, cov.z, uWisp.z, footM), clumpW.z);
  if (inLayer.w > 0.5 && uGenusOn.w > 0.5) cov.w = mix(cov.w, clumpCloudCov(pKm, k3, d3, cov.w, uWisp.w, footM), clumpW.w);

`;

/** 먼 표본(관측점에서 수평 거리 uDistBake.y..z): 높이 0.2 · 0.8 두 장을 레인별 높이로 섞음 + 시트 차이 한 장. */
export const DIST_READ_OPEN = /* glsl */ `
#ifdef DIST_BAKE
  float rPlane = length(planeM);
  if (uDistBake.x > 0.5 && rPlane > uDistBake.y && rPlane < uDistBake.z) {
    vec2 st = vec2(atan(planeM.x, planeM.y) * 0.15915494, log(rPlane / uDistBake.w) * uDistBakeV.x);
    st.y = clamp(st.y, 0.5 / uDistBakeV.y, 1.0 - 0.5 / uDistBakeV.y);
    mediump vec4 wHi = clamp((hf - vec4(0.2)) / 0.6, vec4(0.0), vec4(1.0));
    cov = (distBakeTile(st, 0.0) * (vec4(1.0) - wHi) + distBakeTile(st, 1.0) * wHi) * inLayer;
    gSheetDiff = (distBakeTile(st, 2.0) * 2.0 - 1.0) * inLayer;
  } else {
#endif
`;

export const DIST_READ_CLOSE = /* glsl */ `
#ifdef DIST_BAKE
  }
#endif
`;
