/**
 * satelliteAtmosphereGlsl.ts — 광역 3D 위성 브릿지(SatelliteBridge)용 물리 기반 구면 대기 산란 GLSL.
 *
 * - 지구 반지름(R_E = 6,371km)과 대기 상한(R_A = 6,471km) 구면 껍질에서
 *   실제 카메라 고도(uCamPosKm), 시선 방향(rd), 태양 위치(uSunDir)를 입력으로 받아
 *   레일리(Rayleigh)·미(Mie)·오존(Ozone Chappuis) 광학 두께와 2차 다중 산란(Hillaire 근사),
 *   지표 반사광(Ground Bounce)을 적분합니다.
 * - 지평선 부근 접선 구간에 샘플을 집중 배치해 저고도 대류권(H_R=8km, H_M=1.2km)에서도
 *   광학 두께 폭주나 무지개 밴딩 없이 실제 항공기/성층권에서 보는 하늘(밝은 청백 지평선 → 코발트 성층권 → 우주 암흑)을 재현합니다.
 */

export const PHYSICAL_ATMOSPHERE_GLSL = /* glsl */ `
const float ATM_RE = 6371.0;
const float ATM_RA = 6471.0;
const float ATM_HR = 8.0;
const float ATM_HM = 1.5;
const vec3 ATM_BETA_R = vec3(5.8e-3, 13.5e-3, 33.1e-3);
// 에어로졸(연무): 광학 두께(AOD) ≈ 0.07 — 한국·동아시아 맑은~약한 연무 날. 옛 값 3.2e-3 은 AOD 0.004 로 사실상 없었음.
const vec3 ATM_BETA_M = vec3(0.030);
const vec3 ATM_BETA_O = vec3(0.65e-3, 1.88e-3, 0.085e-3);

vec2 atmRaySphere(vec3 ro, vec3 rd, float rad) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - rad * rad;
  float d = b * b - c;
  if (d < 0.0) return vec2(1e9, -1e9);
  float s = sqrt(d);
  return vec2(-b - s, -b + s);
}

vec3 atmDensities(float hKm) {
  float h = max(0.0, hKm);
  float dR = exp(-h / ATM_HR);
  float dM = exp(-h / ATM_HM);
  float dO = max(0.0, 1.0 - abs(h - 25.0) / 15.0);
  return vec3(dR, dM, dO);
}

float atmEarthVis(vec3 pPlanet, vec3 sunDir, out float tMax) {
  float r = length(pPlanet);
  vec3 up = pPlanet / max(r, 1.0);
  float muS = dot(up, sunDir);
  float sinHorizon = ATM_RE / max(r, ATM_RE);
  float cosHorizon = -sqrt(max(0.0, 1.0 - sinHorizon * sinHorizon));
  // 지구 본체 그림자 경계를 부드럽게 처리 (완전 야간/지평선 아래)
  float earthVis = smoothstep(cosHorizon - 0.025, cosHorizon + 0.015, muS);
  vec2 hitA = atmRaySphere(pPlanet, sunDir, ATM_RA);
  tMax = max(0.0, hitA.y);
  return earthVis;
}

// 태양 방향 구면 대기 투과율(4-step 비선형 적분 + 지구 본체 그림자 판정)
vec3 atmSunTransmittance(vec3 pPlanet, vec3 sunDir) {
  float tMax = 0.0;
  float earthVis = atmEarthVis(pPlanet, sunDir, tMax);
  if (earthVis <= 0.001) return vec3(0.0);
  if (tMax < 1e-3) return vec3(earthVis);

  vec3 od = vec3(0.0);
  float prevT = 0.0;
  for (int i = 1; i <= 4; i++) {
    float f = float(i) / 4.0;
    float curT = tMax * (f * f * 0.65 + f * 0.35);
    float midT = 0.5 * (prevT + curT);
    float ds = curT - prevT;
    prevT = curT;
    vec3 q = pPlanet + sunDir * midT;
    float h = length(q) - ATM_RE;
    od += atmDensities(h) * ds;
  }
  vec3 tau = ATM_BETA_R * od.x + (ATM_BETA_M * 1.11) * od.y + ATM_BETA_O * od.z;
  return exp(-tau) * earthVis;
}

// 경량 태양 방향 구면 대기 투과율(2-step 비선형 적분 — 반사/외곽 지평선용)
vec3 atmSunTransmittanceLite(vec3 pPlanet, vec3 sunDir) {
  float tMax = 0.0;
  float earthVis = atmEarthVis(pPlanet, sunDir, tMax);
  if (earthVis <= 0.001) return vec3(0.0);
  if (tMax < 1e-3) return vec3(earthVis);

  vec3 od = vec3(0.0);
  float prevT = 0.0;
  for (int i = 1; i <= 2; i++) {
    float f = float(i) / 2.0;
    float curT = tMax * (f * f * 0.65 + f * 0.35);
    float midT = 0.5 * (prevT + curT);
    float ds = curT - prevT;
    prevT = curT;
    vec3 q = pPlanet + sunDir * midT;
    float h = length(q) - ATM_RE;
    od += atmDensities(h) * ds;
  }
  vec3 tau = ATM_BETA_R * od.x + (ATM_BETA_M * 1.11) * od.y + ATM_BETA_O * od.z;
  return exp(-tau) * earthVis;
}

vec3 atmAcesToneMap(vec3 x) {
  x = max(vec3(0.0), x);
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

bool atmSkyBounds(vec3 ro, vec3 rd, out float t0, out float t1) {
  vec2 hitA = atmRaySphere(ro, rd, ATM_RA);
  if (hitA.y <= 0.0) { t0 = 0.0; t1 = 0.0; return false; }
  t0 = max(0.0, hitA.x);
  t1 = hitA.y;
  vec2 hitE = atmRaySphere(ro, rd, ATM_RE);
  if (hitE.x > 0.0 && hitE.x < t1) t1 = hitE.x;
  return (t1 - t0) >= 1e-3;
}

float atmWarpSkyT(float u, float t0, float t1, float segLen, float tClosest) {
  float s = 2.0 * u - 1.0;
  float warped = 0.5 + 0.5 * sign(s) * (abs(s) * 0.35 + s * s * 0.65);
  float curT = mix(t0, t1, warped);
  float fClosest = (tClosest - t0) / max(segLen, 1.0);
  if (fClosest > 0.05 && fClosest < 0.95) {
    float rel = u - fClosest;
    float w2 = fClosest + sign(rel) * (abs(rel) * 0.45 + rel * rel * 0.55);
    curT = t0 + clamp(w2, 0.0, 1.0) * segLen;
  }
  return curT;
}

void atmIntegrateStep(vec3 p, float dt, vec3 sunDir, vec3 tSun, float phaseR, float phaseM, float msScale, inout vec3 lum, inout vec3 throughput) {
  float h = length(p) - ATM_RE;
  vec3 dens = atmDensities(h);
  vec3 sigmaS_R = ATM_BETA_R * dens.x;
  vec3 sigmaS_M = ATM_BETA_M * dens.y;
  vec3 sigmaT = sigmaS_R + (ATM_BETA_M * 1.11) * dens.y + ATM_BETA_O * dens.z;
  vec3 stepTrans = exp(-sigmaT * dt);
  vec3 singleScat = tSun * (sigmaS_R * phaseR + sigmaS_M * phaseM);
  // 2차 다중 산란 + 지표 반사광(Hillaire 근사): 정오 지평선이 맑은 하늘빛으로 빛나도록 보정
  vec3 localUp = normalize(p);
  float dayIso = smoothstep(-0.12, 0.22, dot(localUp, sunDir));
  vec3 msSun = mix(vec3(0.40, 0.64, 1.0), tSun + vec3(0.12, 0.20, 0.36), 0.55) * dayIso;
  vec3 multiScat = (sigmaS_R * vec3(0.85, 0.95, 1.12) + sigmaS_M * 0.45) * msSun * msScale;
  vec3 stepScat = singleScat + multiScat;
  // 구간 내 해석적 적분: (1 - exp(-sigmaT * dt)) / sigmaT (광학 두께가 커도 폭주/밴딩 0%)
  vec3 integ = (stepScat - stepScat * stepTrans) / max(sigmaT, vec3(1e-6));
  lum += throughput * integ;
  throughput *= stepTrans;
}

vec3 atmFinishSky(vec3 lum, vec3 throughput, vec3 sunDir) {
  vec3 rad = lum * 9.5;
  // 야간 극미량 대기광(airglow)
  float nightT = 1.0 - smoothstep(-0.18, 0.04, sunDir.y);
  rad += (1.0 - throughput) * vec3(0.003, 0.008, 0.020) * nightT;
  return pow(atmAcesToneMap(rad), vec3(1.0 / 2.2));
}

// 스카이 돔용 16-step 구면 대기 물리 산란 적분 (접선 구간 밀집 샘플링 + 다중 산란)
vec3 evalPhysicalSky(vec3 roWorld, vec3 rd, vec3 sunDir, out vec3 outTransmittance) {
  vec3 ro = roWorld + vec3(0.0, ATM_RE, 0.0);
  float t0 = 0.0;
  float t1 = 0.0;
  if (!atmSkyBounds(ro, rd, t0, t1)) {
    outTransmittance = vec3(1.0);
    return vec3(0.0);
  }
  float segLen = t1 - t0;
  float tClosest = clamp(-dot(ro, rd), t0, t1);
  float mu = dot(rd, sunDir);
  float phaseR = 0.0596831 * (1.0 + mu * mu);
  float g = 0.76;
  float g2 = g * g;
  float phaseM = 0.0795775 * ((1.0 - g2) / pow(max(0.06, 1.0 + g2 - 2.0 * g * mu), 1.5));

  vec3 lum = vec3(0.0);
  vec3 throughput = vec3(1.0);
  const int STEPS = 16;
  float prevT = t0;
  for (int i = 1; i <= STEPS; i++) {
    float curT = i == STEPS ? t1 : atmWarpSkyT(float(i) / float(STEPS), t0, t1, segLen, tClosest);
    float dt = max(0.0, curT - prevT);
    float midT = 0.5 * (prevT + curT);
    prevT = curT;
    if (dt < 1e-4) continue;
    vec3 p = ro + rd * midT;
    atmIntegrateStep(p, dt, sunDir, atmSunTransmittance(p, sunDir), phaseR, phaseM, 0.065, lum, throughput);
  }
  outTransmittance = throughput;
  return atmFinishSky(lum, throughput, sunDir);
}

// 바다 반사·외곽 지평선용 5×2=10-step 경량 구면 대기 산란 적분
vec3 evalPhysicalSkyLite(vec3 roWorld, vec3 rd, vec3 sunDir, out vec3 outTransmittance) {
  vec3 ro = roWorld + vec3(0.0, ATM_RE, 0.0);
  float t0 = 0.0;
  float t1 = 0.0;
  if (!atmSkyBounds(ro, rd, t0, t1)) {
    outTransmittance = vec3(1.0);
    return vec3(0.0);
  }
  float segLen = t1 - t0;
  float tClosest = clamp(-dot(ro, rd), t0, t1);
  float mu = dot(rd, sunDir);
  float phaseR = 0.0596831 * (1.0 + mu * mu);
  float g = 0.76;
  float g2 = g * g;
  float phaseM = 0.0795775 * ((1.0 - g2) / pow(max(0.06, 1.0 + g2 - 2.0 * g * mu), 1.5));

  vec3 lum = vec3(0.0);
  vec3 throughput = vec3(1.0);
  const int STEPS = 5;
  float prevT = t0;
  for (int i = 1; i <= STEPS; i++) {
    float curT = i == STEPS ? t1 : atmWarpSkyT(float(i) / float(STEPS), t0, t1, segLen, tClosest);
    float dt = max(0.0, curT - prevT);
    float midT = 0.5 * (prevT + curT);
    prevT = curT;
    if (dt < 1e-4) continue;
    vec3 p = ro + rd * midT;
    atmIntegrateStep(p, dt, sunDir, atmSunTransmittanceLite(p, sunDir), phaseR, phaseM, 0.065, lum, throughput);
  }
  outTransmittance = throughput;
  return atmFinishSky(lum, throughput, sunDir);
}

// 지표·외곽 지구용 5-step 물리 대기 원근감 (해석적 구간 적분으로 지평선까지 스카이 돔과 100% 연속)
void evalAerialPerspective(vec3 roWorld, vec3 targetWorld, vec3 sunDir, out vec3 outInscatter, out vec3 outTransmittance) {
  vec3 ro = roWorld + vec3(0.0, ATM_RE, 0.0);
  vec3 diff = targetWorld - roWorld;
  float dist = length(diff);
  if (dist < 0.1) {
    outInscatter = vec3(0.0);
    outTransmittance = vec3(1.0);
    return;
  }
  vec3 rd = diff / dist;
  vec2 hitA = atmRaySphere(ro, rd, ATM_RA);
  float t0 = max(0.0, hitA.x);
  float t1 = min(dist, hitA.y);
  // 지구 본체를 뚫고 가는 광선(지평선 너머 뒷면)은 땅에서 끊는다 — 땅속 공기 밀도 폭주(회색 얼룩) 방지
  vec2 hitE = atmRaySphere(ro, rd, ATM_RE);
  if (hitE.x > 0.0 && hitE.x < t1 - 0.5) t1 = hitE.x;
  if (t1 <= t0) {
    outInscatter = vec3(0.0);
    outTransmittance = vec3(1.0);
    return;
  }

  float mu = dot(rd, sunDir);
  float phaseR = 0.0596831 * (1.0 + mu * mu);
  float g = 0.74;
  float g2 = g * g;
  float phaseM = 0.0795775 * ((1.0 - g2) / pow(max(0.06, 1.0 + g2 - 2.0 * g * mu), 1.5));

  vec3 lum = vec3(0.0);
  vec3 throughput = vec3(1.0);

  const int STEPS = 5;
  float prevT = t0;
  for (int i = 1; i <= STEPS; i++) {
    float f = float(i) / float(STEPS);
    // 지표 부근(t1 쪽) 대류권 밀도가 높으므로 끝단으로 갈수록 촘촘하게 적분
    float curT = mix(t0, t1, 1.0 - (1.0 - f) * (1.0 - f) * 0.55 - (1.0 - f) * 0.45);
    if (i == STEPS) curT = t1;
    float dt = max(0.0, curT - prevT);
    float midT = 0.5 * (prevT + curT);
    prevT = curT;
    if (dt < 1e-4) continue;
    vec3 p = ro + rd * midT;
    atmIntegrateStep(p, dt, sunDir, atmSunTransmittance(p, sunDir), phaseR, phaseM, 0.055, lum, throughput);
  }

  outTransmittance = throughput;
  // 선형 공간(linear) 산란광으로 반환 — 지형/외곽 지구 셰이더에서 선형 합성 후 한 번만 감마 인코딩
  outInscatter = lum * 3.8;
}
`;
