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
