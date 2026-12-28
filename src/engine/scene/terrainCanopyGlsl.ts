/**
 * 절차적 숲 캐노피 GLSL — Voronoi 직선 경계(파충류 비늘)를 제거하고
 * 도메인 워핑 + 다중 스케일 원형 수관 돔(F1) + 급경사 트라이플래너 투영(늘어짐·뒤틀림 방지)
 * + 바이옴/계절 형상 분기 + 안전한 단일 스텝 경량 시차 + 태양 방향 2-탭 자체 그림자를 구현합니다.
 *
 * 샘플러 추가 없이(지형 16/16 예산 유지) 기존 TERRAIN_NOISE_GLSL(tn_noise, tn_gnoise, tn_hash2, TN_ROT)만 사용합니다.
 */
export const TERRAIN_CANOPY_GLSL = /* glsl */ `
/**
 * 저비용 2-옥타브 연속 수관 높이장(0..1) — 시차 오프셋과 태양 방향 자체 그림자 샘플링 전용.
 */
float tc_canopyHeightFast(vec2 p, float scaleM, float coniferW, float winterBare, float aridW) {
  vec2 p1 = p / (scaleM * 1.45);
  vec2 p2 = (TN_ROT * p) / (scaleM * 0.68) + vec2(13.7, 5.9);
  float n1 = tn_gnoise(p1);
  float n2 = tn_gnoise(p2);
  float h = clamp(0.60 * n1 + 0.40 * n2, 0.0, 1.0);
  float peakExp = mix(0.88, 1.42, coniferW);
  h = pow(max(h, 0.0001), peakExp);
  if (aridW > 0.01) {
    h = smoothstep(aridW * 0.34, 0.92, h) * mix(1.0, 0.55, aridW);
  }
  return h * mix(1.0, 0.34, winterBare);
}

/**
 * 도메인 워핑된 원형 수관 돔(F1 기반, F2-F1 다각형 경계 미사용).
 * 반환: x = 수관 높이(0..1), y = 개체별 색 변주 ID(0..1).
 * grad: 수관 중심(오르막) 방향 기울기 벡터.
 */
vec2 tc_crownLayer(vec2 p, float radiusSq, float peakPow, out vec2 grad) {
  vec2 n = floor(p);
  vec2 f = fract(p);
  float bestH = 0.0;
  float bestId = 0.5;
  vec2 bestGrad = vec2(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = tn_hash2(n + g);
      // 지터 중심과 개체별 수관 반경·높이 변주(0.68~1.22)로 균일한 구슬감을 없앱니다.
      vec2 r = g + (0.12 + 0.76 * o) - f;
      float rScale = 0.68 + 0.54 * fract(o.x * 7.13 + o.y * 3.71);
      float u = clamp(1.0 - dot(r, r) / (radiusSq * rScale * rScale), 0.0, 1.0);
      if (u > 0.0) {
        float hCrown = pow(u, peakPow) * (0.72 + 0.32 * o.y);
        if (hCrown > bestH) {
          bestH = hCrown;
          bestId = o.x;
          bestGrad = r * (2.0 * peakPow * smoothstep(0.0, 0.24, u) * pow(u, max(peakPow - 1.0, 0.0)) / max(radiusSq * rScale * rScale, 0.05));
        }
      }
    }
  }
  grad = bestGrad;
  return vec2(clamp(bestH, 0.0, 1.0), bestId);
}

/**
 * 숲 캐노피 통합 평가:
 * - outNormDelta: 3D 지형 법선에 직접 더할 수관 돔+잎사귀 법선 변위 (급경사 n.y 나눗셈 발산 방지)
 * - outAo: 수관 틈새 하늘빛 차폐(AO) 및 꼭대기 밝기 배율
 * - outSunOcc: 태양 방향 앞 나무에 의한 직달 자체 그림자(0.35..1.0)
 * - outTint: 개체·군락별 색 변주(0..1)
 * - outCrownTop: 수관 꼭대기 양지 노출도(0..1)
 */
void tc_evalCanopy(
  vec2 wGround,
  float elevM,
  vec3 surfN,
  float slope,
  vec3 viewToEye,
  vec3 sunDir,
  float pixG,
  float distM,
  float detailW,
  float coniferW,
  float winterBare,
  float tropW,
  float aridW,
  out vec3 outNormDelta,
  out float outAo,
  out float outSunOcc,
  out float outTint,
  out float outCrownTop
) {
  outNormDelta = vec3(0.0);
  outAo = 1.0;
  outSunOcc = 1.0;
  outTint = 0.5;
  outCrownTop = 0.5;
  if (detailW <= 0.001) return;

  // 바이옴별 대표 수관 폭(m)과 가상 수관 높이(m)
  float scaleM = mix(10.5, 7.6, coniferW);
  scaleM = mix(scaleM, 12.2, tropW * 0.75);
  float canopyH = mix(8.5, 11.5, tropW * 0.8) * mix(1.0, 1.12, coniferW) * mix(1.0, 0.65, winterBare) * mix(1.0, 0.45, aridW);

  // 1) 동일 높이장(tc_crownLayer) 기반 2-스텝 수관 시차 매핑(POM):
  //    별도 노이즈로 시차를 밀면 등고선 띠가 생기므로, 실제 수관 돔(tc_crownLayer)과 같은 높이장에서
  //    스침각 감쇠(ndv)와 중거리 창(40~4800 m)을 걸어 안전하게 수관 두께·틈새 시차를 만듭니다.
  float ndv = max(0.0, dot(surfN, viewToEye));
  float peakPow = mix(0.82, 1.46, coniferW);
  float radSq = mix(0.46, 0.34, coniferW) * mix(1.0, 1.14, tropW * 0.7) * mix(1.0, 0.62, aridW);
  float subVis = smoothstep(1.0, 3.0, (scaleM * 0.48) / pixG);
  float tuftVis = smoothstep(1.0, 3.0, 2.8 / pixG);

  vec2 pCan = wGround;
  float pomW = detailW * smoothstep(0.14, 0.48, ndv) * smoothstep(35.0, 200.0, distM) * (1.0 - smoothstep(2600.0, 4800.0, distM));
  if (pomW > 0.01) {
    vec2 rayXZ = -viewToEye.xz / max(abs(viewToEye.y), 0.38);
    float rayLen = length(rayXZ);
    if (rayLen > 2.0) rayXZ *= (2.0 / rayLen);
    vec2 gTmp = vec2(0.0);
    float h0 = tc_crownLayer(wGround / scaleM + vec2(3.1, 8.7), radSq, peakPow, gTmp).x;
    vec2 pMid = wGround + rayXZ * ((1.0 - h0) * canopyH * 0.42 * pomW);
    float h1 = tc_crownLayer(pMid / scaleM + vec2(3.1, 8.7), radSq, peakPow, gTmp).x;
    pCan = wGround + rayXZ * ((1.0 - 0.5 * (h0 + h1)) * canopyH * 0.42 * pomW);
  }

  // 미세한 유기적 윤곽만 남기고 원형 수관이 찌그러지지 않게 도메인 워프를 최소화(0.08×)합니다.
  vec2 warpY = (vec2(
    tn_gnoise(pCan / (scaleM * 2.4) + vec2(4.3, 11.7)),
    tn_gnoise(pCan / (scaleM * 2.4) + vec2(19.1, 2.8))
  ) - 0.5) * (scaleM * 0.08);
  vec2 pY = pCan + warpY;
  vec2 g1 = vec2(0.0);
  vec2 c1 = tc_crownLayer(pY / scaleM + vec2(3.1, 8.7), radSq, peakPow, g1);
  vec2 g2 = vec2(0.0);
  vec2 c2 = subVis > 0.001
    ? tc_crownLayer((TN_ROT * pY) / (scaleM * 0.52) + vec2(14.3, 6.2), radSq * 0.92, peakPow, g2)
    : vec2(0.0, 0.5);
  vec2 g2w = vec2(dot(TN_ROT[0], g2), dot(TN_ROT[1], g2));
  float h1 = c1.x;
  float h2 = c2.x * 0.84 * subVis;
  float crownH = clamp(max(h1, h2) + 0.12 * min(h1, h2), 0.0, 1.0);
  float pick2 = smoothstep(-0.08, 0.08, h2 - h1) * subVis;
  float crownId = mix(c1.y, c2.y, pick2 * 0.5);
  float tuftAcc = tuftVis > 0.001 ? tn_gnoise((TN_ROT * pY) / 2.2 + vec2(7.4, 21.3)) : 0.5;
  float tYx = tuftVis > 0.001 ? tn_gnoise((TN_ROT * (pY + vec2(0.8, 0.0))) / 2.2 + vec2(7.4, 21.3)) : tuftAcc;
  float tYz = tuftVis > 0.001 ? tn_gnoise((TN_ROT * (pY + vec2(0.0, 0.8))) / 2.2 + vec2(7.4, 21.3)) : tuftAcc;
  vec2 gY = mix(g1, g2w, pick2) * 0.22 + (g1 * 0.08 + g2w * 0.06 * subVis) + vec2(tYx - tuftAcc, tYz - tuftAcc) * (0.62 * tuftVis);
  vec3 normDelta = vec3(-gY.x, 0.0, -gY.y);

  // 겨울 활엽수도 가지 군락의 3D 입체감을 유지해 민둥 얼룩처럼 뭉개지지 않게 합니다.
  float foliageDensity = mix(1.0, 0.72, winterBare) * mix(1.0, 0.72, aridW);
  float effectiveH = clamp(crownH * (0.76 + 0.44 * tuftAcc) * foliageDensity, 0.0, 1.0);

  // 스침각에서는 과도한 법선 요철을 부드럽게 줄여 실루엣 지글거림을 막습니다.
  float gradGain = mix(0.62, 0.86, coniferW) * foliageDensity * detailW * smoothstep(0.08, 0.38, ndv);
  outNormDelta = clamp(normDelta * gradGain, vec3(-0.75), vec3(0.75));

  // 3) 태양 방향 2-탭 자체 그림자: 앞쪽(해 방향) 수관이 더 높으면 직달을 가립니다.
  float sunOcc = 1.0;
  if (sunDir.y > 0.025) {
    vec2 sunXZ = normalize(sunDir.xz + vec2(1e-5));
    float raySlope = clamp(sunDir.y / max(length(sunDir.xz), 0.15), 0.14, 2.5);
    float hHere = tc_canopyHeightFast(pCan, scaleM, coniferW, winterBare, aridW);
    float d1 = scaleM * 0.42;
    float d2 = scaleM * 0.95;
    float hS1 = tc_canopyHeightFast(pCan + sunXZ * d1, scaleM, coniferW, winterBare, aridW);
    float hS2 = tc_canopyHeightFast(pCan + sunXZ * d2, scaleM, coniferW, winterBare, aridW);
    float rise1 = (hS1 - hHere) * canopyH - d1 * raySlope * 0.55;
    float rise2 = (hS2 - hHere) * canopyH - d2 * raySlope * 0.48;
    float occ1 = smoothstep(0.0, canopyH * 0.42 + 0.5, rise1);
    float occ2 = smoothstep(0.0, canopyH * 0.55 + 0.5, rise2) * 0.78;
    float occ = clamp(max(occ1, occ2), 0.0, 1.0);
    float gapBoost = mix(1.0, 0.65, effectiveH);
    sunOcc = mix(1.0, 1.0 - occ * (0.52 * gapBoost) * foliageDensity, detailW);
  }

  // 4) 수관 틈새 AO & 개체별 색 변주
  float groveN = tn_gnoise(pCan / (scaleM * 3.8) + vec2(27.3, 9.4));
  float crevice = smoothstep(0.04, 0.78, effectiveH);
  outAo = mix(1.0, mix(0.64, 1.12, crevice) * mix(0.92, 1.08, groveN), detailW);
  outSunOcc = sunOcc;
  outTint = mix(0.5, clamp(crownId * 0.58 + groveN * 0.42, 0.0, 1.0), detailW);
  outCrownTop = mix(0.5, clamp(effectiveH * (0.75 + 0.35 * tuftAcc), 0.0, 1.0), detailW);
}
`;
