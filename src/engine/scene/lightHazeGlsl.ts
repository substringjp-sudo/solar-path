/**
 * lightHazeGlsl.ts — 야간 광원 공통 감광 곡선(거리 절대 밝기 감소 + 날씨·연무·안개 2성분 대기 산란 + 공통 색 팔레트).
 *
 * 가까운 3D 건물 창문 · 중간 막대 건물 · 가로등 · 원거리 빛지도 지형 알갱이 · 초원거리 도시 점이
 * 모두 동일한 거리 감쇠(`lh_distFalloff`)와 동일한 기상 감쇠(`lh_eval`)를 공유해
 * 관측자 위치에서 지평선까지 절대 밝기가 매끄럽게 감소하고 날씨(연무·안개)에 따라 일관되게 흐려집니다.
 */

/** 정점 셰이더용: 공통 거리 감쇠 + 연무 산란 후광 스프라이트 확장 배율(1.0..maxSpread). */
export const LIGHT_HAZE_VERT_GLSL = /* glsl */ `
float lh_distFalloff(float dM) {
  float dKm = max(dM, 0.0) * 0.001;
  float base = 1.0 / pow(1.0 + dKm / 3.2, 0.88);
  float lift = 0.22 * smoothstep(2.0, 8.0, dKm) * exp(-0.025 * dKm);
  return base + lift;
}

float lh_hazeSpread(float dKm, float distScale, float beta, float fogExtKm, float maxSpread) {
  float fogExcess = max(0.0, beta - 0.026);
  float effKm = dKm * (min(distScale, 1.25) + fogExcess * 6.0);
  float tau = effKm * (0.012 + max(beta, 0.0) * 0.85) + fogExtKm * 0.35 * dKm;
  float hazeEst = 1.0 - exp(-tau);
  return mix(1.0, maxSpread, smoothstep(0.12, 0.92, hazeEst));
}
`;

/** 프래그먼트 셰이더용: 공통 거리 감쇠 · 공통 색 팔레트 · 기준 휘도 · 직달/전방산란 투과율. */
export const LIGHT_HAZE_FRAG_GLSL = /* glsl */ `
float lh_distFalloff(float dM) {
  float dKm = max(dM, 0.0) * 0.001;
  float base = 1.0 / pow(1.0 + dKm / 3.2, 0.88);
  float lift = 0.22 * smoothstep(2.0, 8.0, dKm) * exp(-0.025 * dKm);
  return base + lift;
}

float lh_toneLuminance(float tone) {
  float t = clamp(tone, 0.0, 1.0);
  float base = smoothstep(0.0, 1.0, t);
  float hero = smoothstep(0.85, 1.0, t);
  return 0.72 + 1.955 * base + 0.565 * hero;
}

vec3 lh_lightTint(float tone) {
  vec3 colWarm = vec3(1.00, 0.68, 0.30);
  vec3 colSoft = vec3(1.00, 0.86, 0.62);
  vec3 colCool = vec3(0.84, 0.91, 1.00);
  vec3 base = tone < 0.58 ? mix(colWarm, colSoft, tone / 0.58)
                          : mix(colSoft, colCool, ((tone - 0.58) / 0.42) * 0.65);
  float pick = fract(tone * 91.7 + 0.37);
  float sel = fract(tone * 517.3 + 0.11);
  float accentW = 1.0 - smoothstep(0.070, 0.090, pick);
  vec3 acc = sel < 0.20 ? vec3(0.55, 0.80, 1.00)
           : sel < 0.40 ? vec3(0.62, 1.00, 0.72)
           : sel < 0.58 ? vec3(1.00, 0.34, 0.24)
           : sel < 0.78 ? vec3(1.00, 0.50, 0.82)
           :              vec3(0.78, 0.62, 1.00);
  return mix(base, acc, accentW);
}

struct LightHazeAtten {
  vec3 Tdirect;
  vec3 Tscatter;
  float hazeAmt;
  float alive;
};

LightHazeAtten lh_eval(float dKm, float distScale, float beta, float fogExtKm, float angstrom, float elevScale) {
  LightHazeAtten res;
  float fogExcess = max(0.0, beta - 0.026);
  float effKm = dKm * (min(distScale, 1.25) + fogExcess * 6.0);
  vec3 T = atm_aerialTransmittance(effKm, 0.0, beta, angstrom, elevScale) * exp(-fogExtKm * 0.35 * dKm);
  float directGate = smoothstep(0.005, 0.055, T.g);
  float scatterGate = smoothstep(0.0004, 0.016, T.g);
  float hazeAmt = clamp(1.0 - T.g, 0.0, 1.0);
  res.Tdirect = T * directGate;
  vec3 Tsoft = pow(max(T, vec3(1e-5)), vec3(0.52));
  res.Tscatter = Tsoft * vec3(1.06, 0.88, 0.66) * smoothstep(0.08, 0.68, hazeAmt) * scatterGate;
  res.hazeAmt = hazeAmt;
  res.alive = max(directGate, scatterGate);
  return res;
}

float lh_scatterProfile(float r2, float spread) {
  float radial = exp(-r2 * 2.6) * max(0.0, 1.0 - r2);
  return radial / pow(max(spread, 1.0), 1.55);
}
`;
