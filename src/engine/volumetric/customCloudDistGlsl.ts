/**
 * customCloudDistGlsl.ts — 구름 분포(2D 운량) 계산 GLSL. **분포 식은 이 파일의 DIST_EXACT 한 벌**이고, 결과를 쓰는 곳은 모두 여기 함수를 부름:
 *   보이는 구름(evalCloudDensity) · 해 쪽 밀도(evalSunDensity) · 상층이 아래에 지우는 그늘 · 먼 지평선 구름 · 빛내림.
 *
 *   DIST_EXACT      날씨 타일 A/B 시트 · 흐름 왜곡 · 장파장 · 덩어리 생애 · 거시 문턱 · 구멍 파쇄 · 뭉침 → 레인별 운량
 *   cloudDistMap    위 결과를 구워 둔 지도 읽기(customCloudDistBake.ts). 지도를 쓰는 기기(DIST_BAKE)에서는 구름 셰이더가 **지도만** 읽음
 *   (지도를 안 쓰는 기기는 보이는 구름만 DIST_EXACT 를 그 자리에서 계산하고, 햇빛 · 그늘 · 먼 구름은 옛 근사식 — customCloudLegacySunGlsl.ts)
 *   cloudCells      세포 무늬(ac · sc). 지도 칸보다 잘아서 굽지 않고, 읽는 쪽의 폭(footM)에 맞춰 같은 식으로 흐려짐
 *   cloudCovLane    한 레인의 운량(높이 가운데, 세포 포함) — 빛이 층 하나를 통째로 지날 때
 */

/**
 * 들어오는 변수: planeM · pKm · invTileM · baseUv · hf · inLayer · footM · lane0Wave · k0 · d0.  채우는 변수: cov · gSheetDiff · gThinCut.
 * 함수로 부르지 않고 글을 그 자리에 펼침 — 함수로 부르면 구름 행진이 13 % 느려짐(2026-12-26, 맥 M4).
 */
export const DIST_EXACT = /* glsl */ `  // 1) 로컬 날씨 타일 A + 둘째 무늬판 B(37°·1.618×, 3D 높이 전이) + 차등 컬 난류 변형
  mediump vec4 gLA = vec4(0.0);
  gSheetDiff = vec4(0.0);
  float mipW = max(0.0, log2(max(footM, 1.0) / max(uTileM / 512.0, 1.0)));
  float invTileKm = 1000.0 * invTileM;
  vec2 k1 = vec2(uDriftKmU.y, uDriftKmV.y);
  vec2 k2 = vec2(uDriftKmU.z, uDriftKmV.z);
  vec2 k3 = vec2(uDriftKmU.w, uDriftKmV.w);
  float d1 = length(k1), d2 = length(k2), d3 = length(k3);
  cov = vec4(0.0);
  gThinCut = vec4(0.0);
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

export const DIST_FUNCS = /* glsl */ `
// 얇은 층(uThin)의 투명도 자리: 거친 무늬를 운량과 같은 문턱(thinCut)으로 자른 값.
mediump vec4 cloudThinK(vec2 planeM, float footM, mediump vec4 thinCut) {
  float mipW = max(0.0, log2(max(footM, 1.0) / max(uTileM / 512.0, 1.0)));
  mediump vec4 coarseCov = textureLod(tWeather, planeM / max(uTileM, 500.0), mipW + 3.0);
  return smoothstep(vec4(0.08), vec4(0.6), clamp((coarseCov - thinCut) / max(vec4(1.0) - thinCut, vec4(1e-3)), vec4(0.0), vec4(1.0)));
}

#ifdef DIST_BAKE
// 지도: 방위각 × log(1 + r/Rc) 격자 4장(높이 0.2 · 0.8 운량, 시트 차이, 투명도 자리). 표본 높이로 두 장을 섞음.
vec2 cloudDistSt(vec2 planeM) {
  float r = length(planeM);
  float v = log(1.0 + r / uDistBake.w) * uDistBakeV.x;
  return vec2(r > 1e-3 ? atan(planeM.x, planeM.y) * 0.15915494 : 0.0, clamp(v, 0.5 / uDistBakeV.y, 1.0 - 0.5 / uDistBakeV.y));
}
mediump vec4 cloudThinKMap(vec2 planeM) { return distBakeTile(cloudDistSt(planeM), 3.0); }
void cloudDistMap(vec2 planeM, mediump vec4 hf, vec4 inLayer, out mediump vec4 cov, out mediump vec4 gSheetDiff) {
  vec2 st = cloudDistSt(planeM);
  mediump vec4 wHi = clamp((hf - vec4(0.2)) / 0.6, vec4(0.0), vec4(1.0));
  cov = (distBakeTile(st, 0.0) * (vec4(1.0) - wHi) + distBakeTile(st, 1.0) * wHi) * inLayer;
  gSheetDiff = (distBakeTile(st, 2.0) * 2.0 - 1.0) * inLayer;
}
#endif

// 조건부 카빙의 문턱: 고체 구름 내부(rawSum > 0.78)는 건드리지 않고, 구름·구멍 경계(rimMask)에만 3D 너덜 카빙 자동 적용 (고층 빙정은 반투명 실타래 유지를 위해 하드 컷아웃 카빙 제거)
// 잡음(1 − shapeN)^1.12 을 곱하기 전의 값. 0 이면 깎지 않음.
mediump vec4 cloudCarveLo(mediump vec4 dw, mediump float rawSum, mediump float iceMix, mediump float highDeckW, mediump vec4 hf, float footM) {
  mediump float rimMask = smoothstep(0.01, 0.14, rawSum) * (1.0 - smoothstep(0.32, 0.78, rawSum));
  mediump float carveFade = max(highDeckW, max(1.0 - smoothstep(4500.0, 22000.0, footM), 0.44 * exp(-max(footM - 2200.0, 0.0) / 14000.0)));
  mediump vec4 carveAmt = max(uCarve, vec4(max(0.32 * highDeckW, 0.34 * rimMask))) * carveFade * (1.0 - iceMix);
  if (dot(carveAmt, dw) <= 0.01) return vec4(0.0);
  mediump float hfAct = dot(hf, dw);
  mediump float vertEdge = (1.0 - smoothstep(0.0, 0.38, hfAct)) * 0.98 + smoothstep(0.34, 0.98, hfAct) * 1.15;
  return carveAmt * (0.82 + 0.48 * vertEdge);
}
mediump vec4 cloudCarve(mediump vec4 dens, mediump vec4 lo, mediump vec4 shapeN) {
  mediump vec4 invShape = clamp(vec4(1.0) - shapeN, vec4(0.0), vec4(1.0));
  mediump vec4 gLo = lo * pow(max(invShape, vec4(1e-4)), vec4(1.12)) * step(vec4(1e-4), invShape);
  return dens * smoothstep(gLo * 0.28, gLo * 0.94 + vec4(1e-3), dens);
}
// 보이는 구름의 3D 침식 + 카빙(앱 · 웹 공통). shapeN: 평균 0.5 · 표준편차 0.25 잡음
mediump vec4 cloudErodeCarve(mediump vec4 dens, mediump vec4 dw, mediump float rawSum, mediump float iceMix, mediump float highDeckW, mediump vec4 hf, float footM, mediump vec4 shapeN) {
  // 평균 보존 침식 (cloudFlowShader.ts S7 일치 — 강제 최소값 없음)
  mediump vec4 erodeFade = max(
    mix(vec4(1.0 - smoothstep(400.0, 2200.0, footM)), vec4(1.0 - smoothstep(8000.0, 45000.0, footM)), clamp(uWisp, vec4(0.0), vec4(1.0))),
    vec4(0.52 * (1.0 - smoothstep(12000.0, 65000.0, footM)))
  );
  mediump vec4 carved = dens * clamp(vec4(1.0) + uErode * erodeFade * (2.0 * shapeN - 1.0), vec4(0.0), vec4(2.0));
  mediump vec4 carveLo = cloudCarveLo(dw, rawSum, iceMix, highDeckW, hf, footM);
  if (dot(carveLo, vec4(1.0)) > 0.0) carved = cloudCarve(carved, carveLo, shapeN);
  return carved;
}
// 침식(1 + uErode·(2·잡음 − 1)) × 카빙의 잡음 평균 — 해 쪽이 씀. 두 식이 같은 잡음을 쓰므로 함께 평균 냄:
// 잡음 분포(평균 0.5 · 표준편차 0.25 = 3D 셰이프 0.0785 / 0.314)로 적분한 곡선의 맞춤(uErode 0~0.6 에서 오차 0.02~0.05).
// 잡음에 평균값을 넣는 것과 다름: 문턱이 있는 식이라 옅은 곳을 통째로 지워 햇빛이 너무 많이 들어왔음(2026-12-26).
mediump vec4 cloudCarveMean(mediump vec4 dens, mediump vec4 lo) {
  mediump vec4 g = lo * 0.46;
  mediump vec4 er = clamp(uErode, vec4(0.0), vec4(0.6));
  return dens * smoothstep(-g * (0.16 + 0.55 * er), g * (1.36 + 0.3 * er) + vec4(1e-3), dens);
}

// 세포 무늬(ac · sc): 거시 문턱 뒤에 적용. footM 이 세포보다 크면 평균으로.
mediump vec4 cloudCells(vec2 pKm, mediump vec4 cov, vec4 inLayer, float footM) {
  if (dot(uCellAmp, inLayer) <= 0.001) return cov;
  if (inLayer.x > 0.5 && uWaveOn < 0.5 && uCellAmp.x > 0.001 && cov.x > 1e-4) cov.x = mix(cov.x, evalCellLane(pKm + vec2(uDriftKmU.x, uDriftKmV.x), uCellLamKm.x, uCellDir.x, cov.x, footM, uTurbulence.x), uCellAmp.x);
  if (inLayer.y > 0.5 && uCellAmp.y > 0.001 && cov.y > 1e-4) cov.y = mix(cov.y, evalCellLane(pKm + vec2(uDriftKmU.y, uDriftKmV.y), uCellLamKm.y, uCellDir.y, cov.y, footM, uTurbulence.y), uCellAmp.y);
  if (inLayer.z > 0.5 && uCellAmp.z > 0.001 && cov.z > 1e-4) cov.z = mix(cov.z, evalCellLane(pKm + vec2(uDriftKmU.z, uDriftKmV.z), uCellLamKm.z, uCellDir.z, cov.z, footM, uTurbulence.z), uCellAmp.z);
  if (inLayer.w > 0.5 && uCellAmp.w > 0.001 && cov.w > 1e-4) cov.w = mix(cov.w, evalCellLane(pKm + vec2(uDriftKmU.w, uDriftKmV.w), uCellLamKm.w, uCellDir.w, cov.w, footM, uTurbulence.w), uCellAmp.w);
  return cov;
}

#ifdef DIST_BAKE
mediump float cloudCovLane(vec2 planeM, vec4 mask, float footM) {
  mediump vec4 cov, sd;
  cloudDistMap(planeM, vec4(0.5), mask, cov, sd);
  return dot(cloudCells(planeM * 0.001, cov, mask, footM), mask);
}
#endif
`;
