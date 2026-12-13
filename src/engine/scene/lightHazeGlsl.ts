/**
 * lightHazeGlsl.ts — 연무·안개 속 광원의 2성분 대기 산란(직달 코어 + 전방산란 후광) GLSL 공용 헬퍼.
 *
 * 물리 모델(Narasimhan & Nayar Atmospheric PSF):
 * - 맑은 공기(T ≈ 1): 산란 후광이 0 이므로 기존처럼 또렷한 점광원을 유지합니다.
 * - 중~짙은 연무(T ≈ 0.015..0.55): 직달 코어는 T 로 어두워지되, 에어로졸·안개 입자에 전방 산란된
 *   따뜻한 확산광(Tscatter)이 광원 주위를 부드럽게 밝히고 도심 밀집 구역에서 자연스럽게 겹쳐집니다.
 * - 극원거리·초고농도 안개(T.g <= 0.0004): 산란광도 scatterGate 로 0 에 수렴해 완전히 가려집니다.
 */

/** 정점 셰이더용: 연무 광학두께를 빠르게 근사해 산란 후광 스프라이트 확장 배율(1.0..maxSpread)을 계산합니다. */
export const LIGHT_HAZE_VERT_GLSL = /* glsl */ `
float lh_hazeSpread(float dKm, float distScale, float beta, float fogExtKm, float maxSpread) {
  float fogExcess = max(0.0, beta - 0.026);
  float effKm = dKm * (min(distScale, 1.25) + fogExcess * 6.0);
  float tau = effKm * (0.012 + max(beta, 0.0) * 0.85) + fogExtKm * 0.35 * dKm;
  float hazeEst = 1.0 - exp(-tau);
  return mix(1.0, maxSpread, smoothstep(0.12, 0.92, hazeEst));
}
`;

/** 프래그먼트 셰이더용: 직달 투과율(Tdirect)과 연무·안개 전방산란 투과율(Tscatter)을 분리 계산합니다. */
export const LIGHT_HAZE_FRAG_GLSL = /* glsl */ `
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
