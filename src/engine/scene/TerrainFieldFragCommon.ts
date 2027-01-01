/** FIELD_FRAG 조각과 그림자 굽기가 같이 쓰는 지형 셰이더 상수 · 공유 GLSL. */
/** 구운 능선 꼭대기 높이(눈 위 m)의 범위 ±. 16비트(R·G)에 담아 0.125m 간격입니다. */
export const SUN_SHADOW_RANGE_M = 4096;

// 36걸음 지평선 각도 계산 — FIELD_FRAG 와 256×256 그림자 사전 굽기(TERRAIN_SHADE_BAKE_FRAG)가 공유합니다.
export const TERRAIN_HORIZON_GLSL = /* glsl */ `
float terrainHorizonAngle(vec2 g0, float h0, vec2 sunHoriz) {
  float best = -1.5;
  float spanFar = uDemFarValid > 0.5 ? uDemFarSpanM : uDemSpanM;
  float t = max(6.0, min(uDemSpanM, spanFar) / 256.0);
  for (int i = 0; i < 36; i++) {
    vec2 g = g0 + sunHoriz * t;
    float inFine = uDemValid > 0.5 ? dem_inside(g) : 0.0;
    float inFar = uDemFarValid > 0.5 ? demFar_inside(g) : 0.0;
    if (inFine < 0.5 && inFar < 0.5) break;
    float h = 0.0;
    if (inFine > 0.5) h = dem_elevationAt(g);
    else h = demFar_elevationAt(g);
    best = max(best, atan(h - h0, t));
    t *= 1.2;
  }
  return best;
}
`;

/**
 * 땅을 비우는(바다에 넘기는) 판정이 읽는 정밀 물 경계 — 바다 면(SeaPlaneShaders)과 같은 자료 · 같은 경계를 써야
 * 둘 다 안 그리는 구멍이 물가에 안 생깁니다(거친 마스크만 보던 거리 판 · 가벼운 땅에서 생겼음, 2027-01-01 누마즈 부두).
 * 돌려주는 값: x = 물 몫, y = 정밀 지도가 있는 몫(0 이면 없음).
 */
export const WATER_HI_CUT_GLSL = /* glsl */ `
uniform sampler2D uPaveTex;
uniform float uPaveValid;
uniform float uPaveHalfM;
uniform float uPaveVScale;
vec2 waterHiCut(vec2 g) {
  if (uPaveValid < 0.5) return vec2(0.0);
  vec2 pUv = (g + uUrbanEyeOffset + uPaveHalfM) / max(1.0, 2.0 * uPaveHalfM);
  if (pUv.x <= 0.0 || pUv.x >= 1.0 || pUv.y <= 0.0 || pUv.y >= 1.0) return vec2(0.0);
  float edge = 1.0 - smoothstep(0.85, 0.99, max(abs(pUv.x * 2.0 - 1.0), abs(pUv.y * 2.0 - 1.0)));
  return vec2(texture2D(uPaveTex, vec2(pUv.x, pUv.y * uPaveVScale)).b, edge);
}
`;
