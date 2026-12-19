/**
 * brunetonLutGlsl.ts — Bruneton 사전 계산 대기 LUT(투과율 · 지표 조도 · 4D 산란) 조회 GLSL 공용 조각.
 *
 * 구름 패스(customCloudPass)가 쓰던 조회 함수를 그대로 옮긴 것이며, 이름만 인자로 받습니다. 지형 · 바다 · 건물 셰이더가
 * 자기 uniform 이름으로 같은 코드를 쓰면 하늘 · 구름 · 지면이 **같은 대기 표**를 읽게 됩니다(대기 이중 모델 통합의 첫 단계).
 *
 * 규약: LUT 형식은 `atmosphereLutGenerator` 의 출력(투과율 256×64 · 조도 64×16 · 산란 256×128×32 3D)과 같아야 합니다.
 * 주의: 구름 패스 셰이더에 들어가는 문자열은 이 분리 전과 글자까지 같아야 합니다(verify-bruneton-chunk.js 가 확인).
 */

export interface BrunetonLutNames {
  /** 지구 반지름(m) uniform 이름 */
  earthRadiusM: string;
  /** 대기 상단 반지름(m) uniform 이름 */
  atmosTopM: string;
  /** 투과율 LUT sampler2D 이름 */
  transmittance: string;
  /** 지표 조도 LUT sampler2D 이름 */
  irradiance: string;
}

/** 구름 패스가 쓰는 이름(분리 전과 같은 셰이더 문자열을 내기 위한 기본값). */
export const CLOUD_PASS_LUT_NAMES: BrunetonLutNames = {
  earthRadiusM: 'uEarthRadiusM',
  atmosTopM: 'uAtmosTopM',
  transmittance: 'tTransmittance',
  irradiance: 'tIrradiance',
};

export function brunetonLutGlsl(n: BrunetonLutNames): string {
  return `// Bruneton LUT UV 매핑 (${n.transmittance}: [mu, r] -> 256x64)
mediump vec3 sampleTransmittanceLut(float rKm, float mu) {
  float R = ${n.earthRadiusM} * 0.001;
  float Rt = ${n.atmosTopM} * 0.001;
  float H = sqrt(max(0.0, Rt * Rt - R * R));
  float rho = sqrt(max(0.0, rKm * rKm - R * R));
  float d = max(0.0, -rKm * mu + sqrt(max(0.0, rKm * rKm * (mu * mu - 1.0) + Rt * Rt)));
  float dMin = Rt - rKm;
  float dMax = rho + H;
  float xMu = (d - dMin) / max(dMax - dMin, 1e-4);
  float xR = rho / max(H, 1e-4);
  vec2 uv = vec2(clamp(xMu, 0.002, 0.998), clamp(xR, 0.002, 0.998));
  return texture(${n.transmittance}, uv).rgb;
}

mediump vec3 sampleIrradianceLut(float rKm, float muS) {
  float R = ${n.earthRadiusM} * 0.001;
  float Rt = ${n.atmosTopM} * 0.001;
  float xR = clamp((rKm - R) / max(Rt - R, 1e-3), 0.008, 0.992);
  float xMuS = clamp(muS * 0.5 + 0.5, 0.0, 1.0);
  // §178 irradianceLogMu 와 동일: 박명 지수 구간에서 μs 축 선형 보간의 +85~+112% 과대평가 방지
  float irrU = 0.5 / 64.0 + xMuS * (63.0 / 64.0);
  float irrX = clamp(irrU * 64.0 - 0.5, 0.0, 63.0);
  float irrI = min(floor(irrX), 62.0);
  float irrF = irrX - irrI;
  vec3 irrA = texture(${n.irradiance}, vec2((irrI + 0.5) / 64.0, xR)).rgb;
  vec3 irrB = texture(${n.irradiance}, vec2((irrI + 1.5) / 64.0, xR)).rgb;
  vec3 irrLa = log(max(irrA, vec3(1e-30)));
  vec3 irrLb = log(max(irrB, vec3(1e-30)));
  vec3 irrLog = exp(mix(irrLa, irrLb, irrF));
  vec3 irrUseLog = step(vec3(1e-30), min(irrA, irrB)) * clamp((abs(irrLb - irrLa) - 0.6931472) / 0.6931472, 0.0, 1.0);
  return mix(mix(irrA, irrB, irrF), irrLog, irrUseLog);
}

// Bruneton 4D 산란 LUT (32x128x32x8 -> 256x128x32 3D 텍스처) 조회 — 하늘/지형과 동일한 대기 원근 통합
mediump vec3 sampleScattering4D(sampler3D tex, float rKm, float mu, float muS, float nu, bool rayIntersectsGround) {
  float R = ${n.earthRadiusM} * 0.001;
  float Rt = ${n.atmosTopM} * 0.001;
  float r = clamp(rKm, R + 0.001, Rt - 0.001);
  float H = sqrt(max(0.0, Rt * Rt - R * R));
  float rho = sqrt(max(0.0, r * r - R * R));
  float uR = 0.5 / 32.0 + (rho / max(H, 1e-4)) * (31.0 / 32.0);
  float rMu = r * clamp(mu, -1.0, 1.0);
  float disc = rMu * rMu - r * r + R * R;
  float uMu;
  if (rayIntersectsGround) {
    float d = -rMu - sqrt(max(0.0, disc));
    float dMin = r - R;
    float dMax = rho;
    uMu = 0.5 - 0.5 * (0.5 / 64.0 + (dMax <= dMin + 1e-5 ? 0.0 : (d - dMin) / (dMax - dMin)) * (63.0 / 64.0));
  } else {
    float d = -rMu + sqrt(max(0.0, disc + H * H));
    float dMin = Rt - r;
    float dMax = rho + H;
    uMu = 0.5 + 0.5 * (0.5 / 64.0 + ((d - dMin) / max(dMax - dMin, 1e-4)) * (63.0 / 64.0));
  }
  float dS = max(0.0, -R * muS + sqrt(max(0.0, R * R * (muS * muS - 1.0) + Rt * Rt)));
  float dSMin = Rt - R;
  float dSMax = H;
  float a = (dS - dSMin) / max(dSMax - dSMin, 1e-4);
  float muSMin = -0.3420201433256687;
  float D = max(0.0, -R * muSMin + sqrt(max(0.0, R * R * (muSMin * muSMin - 1.0) + Rt * Rt)));
  float A = (D - dSMin) / max(dSMax - dSMin, 1e-4);
  float uMuS = 0.5 / 32.0 + (clamp(1.0 - a / max(A, 1e-4), 0.0, 1.0) / (1.0 + a)) * (31.0 / 32.0);
  float texCoordX = clamp((nu + 1.0) * 0.5, 0.0, 1.0) * 7.0;
  float texX = floor(texCoordX);
  float lerpX = texCoordX - texX;
  vec3 uv0 = vec3((texX + uMuS) / 8.0, clamp(uMu, 0.004, 0.996), clamp(uR, 0.015, 0.985));
  vec3 uv1 = vec3((min(texX + 1.0, 7.0) + uMuS) / 8.0, clamp(uMu, 0.004, 0.996), clamp(uR, 0.015, 0.985));
  float beyondMinFade = smoothstep(muSMin - 0.06, muSMin, muS);
  return mix(texture(tex, uv0).rgb, texture(tex, uv1).rgb, lerpX) * beyondMinFade;
}

`;
}
