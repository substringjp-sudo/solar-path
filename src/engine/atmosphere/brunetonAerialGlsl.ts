/**
 * brunetonAerialGlsl.ts — 지면(지형 · 바다 · 건물)용 Bruneton LUT 공기원근 GLSL 조각.
 *
 * 하늘 · 구름이 읽는 것과 같은 LUT(투과율 · 4D 산란)에서 "관측자 → 거리 d 의 지면 점" 구간의
 * 투과율 `tSeg` 와 산란 비율 `frac` 을 냅니다. 구름 패스 `computeBrunetonAerial` 과 같은 식(Bruneton 2017
 * GetSkyRadianceToPoint)이지만 카메라를 ECEF 가 아니라 **지역 좌표(눈 고도만 압니다)** 로 받습니다: r_d² = r² + 2·r·μ·d + d².
 *
 * ## 왜 구워서 쓰나 (2026-12-16 측정)
 * 지형 프래그먼트는 이미 샘플러 15/16 개(자체 10 + DEM 4 + 구름 그림자 1)라 LUT 샘플러 4개를 직접 붙일 수 없습니다.
 * 그래서 이 조각을 **작은 3D 텍스처 하나**(거리 × 해와의 각 × 시선 고도)로 미리 굽고(`terrainAerialLut.ts`), 지면 셰이더는
 * 그 텍스처 하나만 읽습니다. 구움은 해 고도·눈 고도가 바뀔 때만 다시 합니다 — 해의 방위는 시선과의 각(nu)으로만 들어오므로 키가 아닙니다.
 *
 * ## 단위 안전
 * LUT 산란은 합성기 노출(relative luminance) 단위이고 지면 셰이더는 자기 노출 단위라, 휘도를 직접 섞지 않고
 * **비율** `frac = 산란(d) / 산란(∞)`(채널별)만 냅니다. 끝색(그 방향 하늘)과 노출은 지면 셰이더가 갖고,
 * LUT 는 "거리 · 고도 · 지구 곡률 · 채널별 색"만 책임집니다.
 */
import { brunetonLutGlsl, type BrunetonLutNames } from './brunetonLutGlsl';

/** 구운 표 크기·범위 — 구움(bake) 셰이더와 읽는 쪽이 같은 값을 써야 합니다. */
export const TA_ND = 48;       // 거리 칸(제곱근 간격)
export const TA_NNU = 24;      // 해와의 각(cos) 칸
export const TA_NMU = 24;      // 시선 고도(sin) 칸 = 3D 의 깊이 — 부호 있는 제곱근 간격(지평선 근처 촘촘)
export const TA_MU0 = -0.2;
export const TA_MU1 = 0.35;
/** 제곱근 공간 범위: s = sign(mu)·√|mu|. */
export const TA_S0 = -Math.sqrt(0.2);
export const TA_S1 = Math.sqrt(0.35);
export const TA_DMAX_KM = 64;
/** 가로 = 3·ND: 첫 블록 = 투과율 rgb, 둘째 = 산란 비율 rgb, 셋째 = 끝색(그 방향 지평선 위 하늘, LUT 노출 단위; 거리와 무관해 열마다 같음). */
export const TA_WIDTH = 3 * TA_ND;

export interface BrunetonAerialNames extends BrunetonLutNames {
  /** 눈 해발고도(m) uniform 이름 */
  eyeAltM: string;
}

/** 스칼라 입력 한 점의 투과율·산란 비율. 구움 셰이더가 씁니다(원본 LUT 샘플러 필요). */
export function brunetonAerialSegmentGlsl(n: BrunetonAerialNames): string {
  return `${brunetonLutGlsl(n)}
void lutAerialSegment(
  float mu, float muS, float nu, float distKm,
  sampler3D tScat, sampler3D tMie,
  out vec3 tSeg, out vec3 frac, out vec3 skyEnd
) {
  float R = ${n.earthRadiusM} * 0.001;
  float rCam = R + max(${n.eyeAltM}, 0.0) * 0.001 + 0.001;
  float rHit = sqrt(max(rCam * rCam + 2.0 * rCam * mu * distKm + distKm * distKm, R * R));
  float muHit = clamp((rCam * mu + distKm) / rHit, -1.0, 1.0);
  float muSHit = clamp((rCam * muS + distKm * nu) / rHit, -1.0, 1.0);
  bool groundHit = (mu < 0.0) && (rCam * rCam * (mu * mu - 1.0) + R * R >= 0.0);
  if (groundHit) {
    tSeg = min(sampleTransmittanceLut(rHit, -muHit) / max(sampleTransmittanceLut(rCam, -mu), vec3(1e-4)), vec3(1.0));
  } else {
    tSeg = min(sampleTransmittanceLut(rCam, mu) / max(sampleTransmittanceLut(rHit, muHit), vec3(1e-4)), vec3(1.0));
  }
  vec3 sCam = sampleScattering4D(tScat, rCam, mu, muS, nu, groundHit);
  vec3 sHit = sampleScattering4D(tScat, rHit, muHit, muSHit, nu, groundHit);
  vec3 mCam = sampleScattering4D(tMie, rCam, mu, muS, nu, groundHit);
  vec3 mHit = sampleScattering4D(tMie, rHit, muHit, muSHit, nu, groundHit);
  float phR = (3.0 / (16.0 * 3.14159265)) * (1.0 + nu * nu);
  float phM = (3.0 / (8.0 * 3.14159265)) * (1.0 - 0.64) * (1.0 + nu * nu) / ((2.0 + 0.64) * pow(max(1.0 + 0.64 - 1.6 * nu, 1e-2), 1.5));
  vec3 inD = max(vec3(0.0), sCam - tSeg * sHit) * phR + max(vec3(0.0), mCam - tSeg * mHit) * phM;
  // 끝색 기준 = 그 방향 지평선 위 하늘(지형 셰이더의 haze 가 하한 0.5° 로 읽는 하늘). 아래를 보는 시선은 수십 m 앞에서 땅에 닿아
  // 자기 산란(∞)이 의미 없으므로 muRef 로 올려 잡습니다.
  float muRef = max(mu, 0.0087);
  vec3 inInf = sampleScattering4D(tScat, rCam, muRef, muS, nu, false) * phR + sampleScattering4D(tMie, rCam, muRef, muS, nu, false) * phM;
  skyEnd = inInf;
  // 해가 한참 지평선 아래라 하늘 산란이 거의 없으면 비율이 불안정 → 옛 식(1 - T)로 대신
  frac = (max(inInf.r, max(inInf.g, inInf.b)) < 1e-6) ? (vec3(1.0) - tSeg) : clamp(inD / max(inInf, vec3(1e-6)), 0.0, 1.0);
}
`;
}

/**
 * 구움 셰이더(GLSL3, 3D 타깃의 한 층을 그림). 층 = 시선 고도 mu, x = 거리(절반마다 투과율/비율), y = 해와의 각.
 * uniform: uLutEarthRadiusM · uLutAtmosTopM · uLutEyeAltM · uBakeMuS(해 고도의 sin) · uBakeLayer · LUT 샘플러 넷.
 */
export const TERRAIN_AERIAL_BAKE_NAMES: BrunetonAerialNames = {
  earthRadiusM: 'uLutEarthRadiusM', atmosTopM: 'uLutAtmosTopM', transmittance: 'tLutTransmittance', irradiance: 'tLutIrradiance', eyeAltM: 'uLutEyeAltM',
};
export function terrainAerialBakeFrag(): string {
  return `precision highp float;
precision highp sampler3D;
uniform float uLutEarthRadiusM;
uniform float uLutAtmosTopM;
uniform float uLutEyeAltM;
uniform float uBakeMuS;
uniform float uBakeLayer;
uniform vec3 uSkyRadToLum;
uniform sampler2D tLutTransmittance;
uniform sampler2D tLutIrradiance;
uniform sampler3D tLutScattering;
uniform sampler3D tLutMie;
layout(location = 0) out vec4 outColor;
${brunetonAerialSegmentGlsl(TERRAIN_AERIAL_BAKE_NAMES)}
void main() {
  float xi = floor(gl_FragCoord.x);
  float blk = floor(xi / ${TA_ND}.0);
  float di = xi - blk * ${TA_ND}.0;
  float yi = floor(gl_FragCoord.y);
  float xd = (di + 0.5) / ${TA_ND}.0;
  float distKm = ${TA_DMAX_KM}.0 * xd * xd;
  float nu = -1.0 + 2.0 * (yi + 0.5) / ${TA_NNU}.0;
  float sq = (${TA_S0}) + (uBakeLayer + 0.5) / ${TA_NMU}.0 * (${TA_S1} - (${TA_S0}));
  float mu = sign(sq) * sq * sq;
  vec3 tSeg, frac, skyEnd;
  lutAerialSegment(mu, uBakeMuS, nu, distKm, tLutScattering, tLutMie, tSeg, frac, skyEnd);
  outColor = vec4(blk < 0.5 ? tSeg : (blk < 1.5 ? frac : skyEnd * uSkyRadToLum), 1.0);
}
`;
}

/** 읽는 쪽(지형·바다·건물 프래그먼트) — 구운 3D 텍스처 하나만 필요. dir 은 월드(y 위) 단위 시선, sunDir 도 같은 좌표. */
export function terrainAerialFetchGlsl(samplerName: string): string {
  return `// 구운 지면 공기원근 표 읽기(terrainAerialLut.ts): tSeg 투과율 · frac 산란 비율(채널별 0~1)
void terrainAerialFetch(vec3 dir, float distKm, vec3 sunDir, out vec3 tSeg, out vec3 frac) {
  float xd = sqrt(clamp(distKm / ${TA_DMAX_KM}.0, 0.0, 1.0));
  float xt = (xd * ${TA_ND - 1}.0 + 0.5) / ${TA_ND}.0;
  float nu = clamp(dot(dir, sunDir), -1.0, 1.0);
  float v = ((nu * 0.5 + 0.5) * ${TA_NNU - 1}.0 + 0.5) / ${TA_NNU}.0;
  float sq = sign(dir.y) * sqrt(abs(dir.y));
  float m = clamp((sq - (${TA_S0})) / (${TA_S1} - (${TA_S0})), 0.0, 1.0);
  float w = (m * ${TA_NMU - 1}.0 + 0.5) / ${TA_NMU}.0;
  tSeg = texture(${samplerName}, vec3(xt / 3.0, v, w)).rgb;
  frac = texture(${samplerName}, vec3((1.0 + xt) / 3.0, v, w)).rgb;
}
// 끝색(LUT 노출 단위): 그 방향 지평선 위 하늘. 곱할 환산 배율은 호출 쪽이 압니다(TerrainAerialLut.skyGain).
vec3 terrainAerialSkyEnd(vec3 dir, vec3 sunDir) {
  float nu = clamp(dot(dir, sunDir), -1.0, 1.0);
  float v = ((nu * 0.5 + 0.5) * ${TA_NNU - 1}.0 + 0.5) / ${TA_NNU}.0;
  float sq = sign(dir.y) * sqrt(abs(dir.y));
  float m = clamp((sq - (${TA_S0})) / (${TA_S1} - (${TA_S0})), 0.0, 1.0);
  float w = (m * ${TA_NMU - 1}.0 + 0.5) / ${TA_NMU}.0;
  return texture(${samplerName}, vec3((2.0 + 0.5) / 3.0, v, w)).rgb;
}
`;
}

/** 지면 셰이더들이 같이 쓰는 선언 + 읽기(지형 · 바다 · 먼 수평선 · 건물). uUseLutAerial=0 이면 읽지 않습니다. */
export const GROUND_AERIAL_LUT_GLSL = `uniform float uUseLutAerial;
uniform float uLutSkyGain;   // >0 이면 끝색을 LUT 하늘 × 이 배율(A안)로
uniform float uLutHazeSrc;   // 0 = 날씨 β 하한(옛 식이 더 탁하면 그 초과분) · 1 = 엔진 연무 기준(하늘 · 구름이 쓰는 hazeP 초과분, uLutFogExtKm)
uniform float uLutFogExtKm;  // 엔진 연무 지면 소광(km⁻¹) = surfaceFogExtinctionKm(AOD 초과분 ÷ 1.5 km)
uniform sampler3D tTerrainAerial;
${terrainAerialFetchGlsl('tTerrainAerial')}
// 날씨 연무 하한(2026-12-16 frac 점검): LUT 는 엔진 고정 에어로졸이라 날씨 β 를 모릅니다. 옛 식(날씨 β · Å 로 정한 투과율)이
// LUT 보다 더 탁하면 그 초과분(Tx = 옛 T ÷ LUT T)을 얹습니다: T' = T·Tx, frac' = frac·Tx + (1 − Tx).
// 방향(해와의 각)·곡률·채널별 색 의존은 LUT 것을 그대로 두고, 맑은 날 전체 연무량만 날씨가 정합니다.
// ATMOSPHERE_GLSL(atm_aerialTransmittance)이 먼저 포함돼 있어야 합니다.
void terrainAerialFetchW(vec3 dir, float distKm, vec3 sunDir, float beta, float angstrom, float elevScale, out vec3 tSeg, out vec3 frac) {
  terrainAerialFetch(dir, distKm, sunDir, tSeg, frac);
  // 엔진 연무 기준: 하늘 · 구름은 'LUT(맑은 날 기준 · AOD≈0.005) + 모형 기준 0.12 를 넘는 초과분(hazeP)' 이라 지면도 똑같이.
  // 날씨 β 기준: 옛 지면 식(날씨 β)이 더 탁하면 그 초과분.
  vec3 tOld = uLutHazeSrc > 0.5 ? vec3(exp(-max(uLutFogExtKm, 0.0) * distKm)) * tSeg : atm_aerialTransmittance(distKm, 0.0, beta, angstrom, elevScale);
  vec3 tx = clamp(tOld / max(tSeg, vec3(1e-4)), vec3(0.0), vec3(1.0));
  tSeg *= tx;
  frac = frac * tx + (vec3(1.0) - tx);
}`;
