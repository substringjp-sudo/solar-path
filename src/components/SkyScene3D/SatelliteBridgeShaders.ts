/**
 * SatelliteBridgeShaders.ts — 광역 3D 과장 지형(SatelliteBridge)용 GPU GLSL 셰이더.
 * (성층권 스카이 돔 / 4,200km 외곽 곡면 지구 / 육지·바다·산악 실루엣·도시 3D 지형 / 이류 구름 캐노피)
 */
import { GLOBAL_CLOUD_GLSL } from '../../utils/weather/globalCloudGrid';

/** 행성 대기 대순환 바람장 샘플러 (월별 4×3 아틀라스 + 해석적 무역풍/편서풍 폴백) */
const REGIONAL_WIND_AND_CLOUD_GLSL = /* glsl */ `
uniform sampler2D uWindTex;
uniform float uWindValid;
uniform float uMonthF;
uniform vec2 uBlockLatRange; // (minLatDeg, maxLatDeg)
uniform vec2 uBlockLonRange; // (minLonDeg, maxLonDeg)
${GLOBAL_CLOUD_GLSL}

float regionalNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453);
  float b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453);
  float c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
  float d = fract(sin(dot(i + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float regionalFbm(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * regionalNoise(p);
    p = rot * p * 2.04 + vec2(7.3, 13.1);
    a *= 0.5;
  }
  return v;
}

vec2 latLonToEqUv(float latDeg, float lonDeg) {
  float u = fract((lonDeg + 180.0) / 360.0);
  float v = clamp((90.0 - latDeg) / 180.0, 0.002, 0.998);
  return vec2(u, v);
}

vec2 samplePlanetaryWindMs(vec2 eqUv, float latDeg) {
  if (uWindValid > 0.5) {
    float m0 = mod(floor(uMonthF), 12.0);
    float col = mod(m0, 4.0);
    float row = floor(m0 / 4.0);
    vec2 cellUv = vec2((col + eqUv.x) * 0.25, (row + eqUv.y) * (1.0 / 3.0));
    vec3 w = texture2D(uWindTex, cellUv).rgb;
    return vec2((w.g - 0.5) * 50.0, (w.b - 0.5) * 50.0);
  }
  float aLat = abs(latDeg);
  float uMs = -7.0 * exp(-pow((aLat - 12.0) / 16.0, 2.0))
            + 16.0 * exp(-pow((aLat - 44.0) / 18.0, 2.0))
            - 5.0 * smoothstep(64.0, 82.0, aLat);
  float vMs = sin(latDeg * 0.10472) * 2.2;
  return vec2(uMs, vMs);
}

vec4 sampleAdvectedRegionalCloud(vec2 blockUv) {
  if (uGlobalCloudValid < 0.5 || uGlobalCloudWeight <= 0.005) return vec4(0.0);
  float lonDeg = mix(uBlockLonRange.x, uBlockLonRange.y, blockUv.x);
  float latDeg = mix(uBlockLatRange.y, uBlockLatRange.x, blockUv.y);
  vec2 eqUv = latLonToEqUv(latDeg, lonDeg);

  vec2 windMs = samplePlanetaryWindMs(eqUv, latDeg);
  float dtSec = uGlobalCloudAgeH * 3600.0;
  float cosLat = max(0.2, cos(radians(latDeg)));
  float dLonDeg = -(windMs.x * dtSec) / (111320.0 * cosLat);
  float dLatDeg = -(windMs.y * dtSec) / (111320.0);

  vec2 advEqUv = latLonToEqUv(clamp(latDeg + dLatDeg, -86.0, 86.0), lonDeg + dLonDeg);
  vec4 c = sampleGlobalCloudRgbaAt(advEqUv);

  vec2 flowCoord = vec2((lonDeg + dLonDeg * 0.72) * 1.45, (latDeg + dLatDeg * 0.72) * 1.45);
  float nMacro = regionalFbm(flowCoord);
  float nFine = regionalFbm(flowCoord * 2.85 + vec2(3.1, -4.7));
  float detail = mix(nMacro, nFine, 0.42);

  float cover = max(c.a, max(c.r, max(c.g * 0.9, c.b * 0.75)));
  float density = smoothstep(1.0 - cover * 1.18 - 0.12, 1.0 - cover * 0.42 + 0.14, detail);
  density *= smoothstep(0.04, 0.22, cover) * uGlobalCloudWeight;
  return vec4(c.rgb, clamp(density, 0.0, 1.0));
}
`;

/** 비행기 고공/성층권 대기 색상 함수 — 스카이 돔과 바다 프레넬 반사에서 공용 사용 */
const STRATOSPHERE_SKY_FN_GLSL = /* glsl */ `
vec3 evalStratosphericSky(vec3 dir, vec3 L, float sunAltDeg) {
  float dayT = smoothstep(-10.0, 11.0, sunAltDeg);
  float twilightT = smoothstep(-10.0, 2.0, sunAltDeg) * (1.0 - smoothstep(6.0, 22.0, sunAltDeg));

  // 지평선(-0.04) 얇은 밝은 대기 림 → 중층(0.05..0.30) 선명한 항공기 푸른 하늘 → 상층(0.35..1.0) 우주 암청/흑색
  float y = clamp(dir.y, -0.3, 1.0);
  float elev = clamp((y + 0.045) / 1.045, 0.0, 1.0);
  float limbBand = exp(-abs(y + 0.025) * 15.0);

  vec3 cHoriz = mix(vec3(0.035, 0.075, 0.16), mix(vec3(0.46, 0.72, 0.96), vec3(0.95, 0.48, 0.24), twilightT), dayT);
  vec3 cMid   = mix(vec3(0.012, 0.028, 0.072), mix(vec3(0.07, 0.34, 0.78), vec3(0.18, 0.22, 0.48), twilightT), dayT);
  vec3 cUpper = mix(vec3(0.003, 0.006, 0.017), mix(vec3(0.014, 0.055, 0.19), vec3(0.018, 0.032, 0.10), twilightT), dayT);
  vec3 cSpace = mix(vec3(0.002, 0.004, 0.012), mix(vec3(0.004, 0.009, 0.028), vec3(0.004, 0.007, 0.022), twilightT), dayT);

  // 지평선에서 선명한 파란색으로 빠르게 전환된 뒤 천정으로 갈수록 우주색으로 깊어짐
  vec3 col = mix(cHoriz, cMid, smoothstep(0.0, 0.14, elev));
  col = mix(col, cUpper, smoothstep(0.16, 0.46, elev));
  col = mix(col, cSpace, smoothstep(0.44, 0.88, elev));

  // 지구 곡선 지평선을 따라 빛나는 얇고 선명한 푸른/노을 대기 림
  vec3 limbGlow = mix(
    vec3(0.08, 0.18, 0.34),
    mix(vec3(0.56, 0.82, 1.0), vec3(1.0, 0.56, 0.28), twilightT),
    dayT
  );
  col += limbGlow * limbBand * (0.34 + 0.26 * twilightT);

  // 태양 방향 Mie 산란
  float cosS = max(0.0, dot(dir, L));
  float sunVis = smoothstep(-5.0, 2.0, sunAltDeg);
  vec3 sunTint = mix(vec3(1.0, 0.96, 0.88), vec3(1.0, 0.56, 0.24), twilightT);
  col += sunTint * pow(cosS, 10.0) * (0.18 + 0.34 * twilightT) * sunVis;
  return col;
}
`;

export const REGIONAL_SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const REGIONAL_SKY_FRAG = /* glsl */ `
precision highp float;

uniform vec3 uSunDir;
uniform float uSunAltDeg;
varying vec3 vDir;

${STRATOSPHERE_SKY_FN_GLSL}

float skyStarHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 dir = normalize(vDir);
  vec3 L = normalize(uSunDir);

  float dayT = smoothstep(-10.0, 11.0, uSunAltDeg);
  float twilightT = smoothstep(-10.0, 2.0, uSunAltDeg) * (1.0 - smoothstep(6.0, 22.0, uSunAltDeg));
  float nightT = 1.0 - smoothstep(-12.0, 2.0, uSunAltDeg);

  vec3 skyCol = evalStratosphericSky(dir, L, uSunAltDeg);

  // 실제 태양 원반 + 좁은 코로나
  float cosS = max(0.0, dot(dir, L));
  float sunVis = smoothstep(-4.0, 1.5, uSunAltDeg) * (1.0 - smoothstep(-0.02, -0.10, dir.y));
  vec3 sunTint = mix(vec3(1.0, 0.97, 0.90), vec3(1.0, 0.58, 0.28), twilightT);
  float mieTight = pow(cosS, 96.0) * 0.65;
  float sunDisc = smoothstep(0.9991, 0.99975, cosS) * 2.4;
  skyCol += sunTint * (mieTight + sunDisc) * sunVis;

  // 천정 우주 영역 별빛 (성층권 상층은 낮에도 미세하게, 밤에는 선명하게)
  float starMask = max(nightT, smoothstep(0.45, 0.92, dir.y) * 0.28);
  if (starMask > 0.04 && dir.y > 0.02) {
    vec3 cell = floor(dir * 270.0);
    float rnd = skyStarHash(cell);
    float star = smoothstep(0.9964, 0.9998, rnd) * smoothstep(0.02, 0.30, dir.y) * starMask;
    skyCol += vec3(0.84, 0.91, 1.0) * star * 0.90;
  }

  // 지평선 아래(외곽 지구 스커트 너머)는 깊은 대기 청색으로 마감
  float belowHorizon = smoothstep(-0.04, -0.28, dir.y);
  vec3 deepOceanMist = mix(
    vec3(0.015, 0.038, 0.090),
    mix(vec3(0.22, 0.44, 0.72), vec3(0.55, 0.32, 0.22), twilightT),
    dayT
  );
  skyCol = mix(skyCol, deepOceanMist, belowHorizon);

  gl_FragColor = vec4(skyCol, 1.0);
}
`;

export const REGIONAL_OUTER_EARTH_VERT = /* glsl */ `
varying vec3 vWorldPos;
varying float vDistKm;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vDistKm = length(position.xz);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const REGIONAL_OUTER_EARTH_FRAG = /* glsl */ `
precision highp float;

uniform sampler2D uGlobalMaskTex; // R=landSdf(0.5=coast), G=urban(0..1)
uniform float uGlobalMaskValid;
uniform vec2 uCenterLatLon; // (centerLatDeg, centerLonDeg)
uniform vec3 uSunDir;
uniform float uSunAltDeg;
uniform vec3 uCamPosKm;

varying vec3 vWorldPos;
varying float vDistKm;

${STRATOSPHERE_SKY_FN_GLSL}

void main() {
  float cosLat = max(0.15, cos(radians(uCenterLatLon.x)));
  float latDeg = clamp(uCenterLatLon.x - vWorldPos.z / 111.32, -85.0, 85.0);
  float lonDeg = uCenterLatLon.y + vWorldPos.x / (111.32 * cosLat);
  vec2 eqUv = vec2(fract((lonDeg + 180.0) / 360.0), clamp((90.0 - latDeg) / 180.0, 0.002, 0.998));

  vec2 mask = uGlobalMaskValid > 0.5 ? texture2D(uGlobalMaskTex, eqUv).rg : vec2(0.42, 0.0);
  float landT = smoothstep(0.485, 0.515, mask.r);
  float urban = mask.g;

  vec3 N = normalize(vec3(-vWorldPos.x / 6371.0, 1.0, -vWorldPos.z / 6371.0));
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCamPosKm - vWorldPos);

  float dayT = smoothstep(-10.0, 11.0, uSunAltDeg);
  float twilightT = smoothstep(-10.0, 2.0, uSunAltDeg) * (1.0 - smoothstep(6.0, 22.0, uSunAltDeg));
  float nightT = 1.0 - smoothstep(-6.0, 4.0, uSunAltDeg);
  float ndl = max(0.0, dot(N, L));

  // 외곽 바다: 깊은 대양색 + 프레넬 하늘 반사 + 태양 글린트
  vec3 oceanBase = mix(vec3(0.015, 0.035, 0.075), vec3(0.045, 0.13, 0.25) * (0.45 + 0.65 * ndl), dayT);
  float fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(N, V), 0.0), 4.5);
  vec3 skyRefl = evalStratosphericSky(reflect(-V, N), L, uSunAltDeg);
  vec3 oceanCol = mix(oceanBase, skyRefl, fresnel * 0.62);
  vec3 H = normalize(L + V);
  vec3 sunTint = mix(vec3(1.0, 0.96, 0.88), vec3(1.0, 0.58, 0.26), twilightT);
  oceanCol += sunTint * pow(max(0.0, dot(N, H)), 38.0) * 0.36 * dayT;

  // 외곽 육지: 자연스러운 위성 대륙 톤 + 야간 도시 불빛
  vec3 landBase = mix(vec3(0.035, 0.048, 0.068), vec3(0.18, 0.25, 0.19) * (0.42 + 0.72 * ndl), dayT);
  landBase += vec3(1.0, 0.78, 0.42) * urban * urban * nightT * 0.95;

  vec3 col = mix(oceanCol, landBase, landT);

  // 지구 곡선 지평선으로 갈수록 깨끗한 성층권 레일리 청색 대기 원근감
  float distCam = length(uCamPosKm - vWorldPos);
  float aerialT = smoothstep(320.0, 2900.0, distCam);
  vec3 limbHaze = mix(
    vec3(0.03, 0.07, 0.15),
    mix(vec3(0.28, 0.56, 0.88), vec3(0.84, 0.45, 0.26), twilightT),
    dayT
  );
  col = mix(col, limbHaze, clamp(aerialT * 0.88, 0.0, 0.90));

  float outerFade = 1.0 - smoothstep(3400.0, 4200.0, vDistKm);
  if (outerFade < 0.01) discard;
  gl_FragColor = vec4(col, outerFade);
}
`;

export const REGIONAL_TERRAIN_VERT = /* glsl */ `
attribute float aElev;
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying float vElevM;

void main() {
  vUv = uv;
  vElevM = aElev;
  vNormalW = normalize(normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const REGIONAL_TERRAIN_FRAG = /* glsl */ `
precision highp float;

uniform sampler2D uSatTex;
uniform float uSatValid;
uniform sampler2D uElevTex; // R,G=16bit elev(0..9000m), B=urban(0..1), A=landSdf(0.5=coast)
uniform float uElevValid;
uniform float uVertExag;
uniform float uCloudAltKm;
uniform float uLayerAlpha;
uniform vec3 uSunDir;
uniform float uSunAltDeg;
uniform vec3 uCamPosKm;
uniform float uSpanKm;
uniform float uTiltFrac;
${REGIONAL_WIND_AND_CLOUD_GLSL}
${STRATOSPHERE_SKY_FN_GLSL}

varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying float vElevM;

float sampleDemElevM(vec2 uv) {
  vec2 rg = texture2D(uElevTex, uv).rg;
  return (rg.r * 255.0 + rg.g) * (9000.0 / 256.0);
}

float computeTerrainShadow(vec2 uv, float baseElevM, vec3 L) {
  if (uElevValid < 0.5 || L.y <= 0.015) return 0.0;
  vec2 horiz = vec2(L.x, L.z);
  float hLen = length(horiz);
  if (hLen < 0.005) return 1.0;

  vec2 uvDir = horiz / hLen;
  float slopeMPerUv = (L.y / hLen) * (uSpanKm * 1000.0) / max(0.5, uVertExag);
  float maxRayUv = clamp((3800.0 / max(150.0, slopeMPerUv)), 0.015, 0.18);

  float occ = 0.0;
  float startElev = max(0.0, baseElevM);
  for (int i = 1; i <= 18; i++) {
    float f = float(i) / 18.0;
    float dUv = maxRayUv * (f * f * 0.75 + f * 0.25);
    vec2 sUv = uv + uvDir * dUv;
    if (sUv.x < 0.0 || sUv.x > 1.0 || sUv.y < 0.0 || sUv.y > 1.0) break;
    float h = sampleDemElevM(sUv);
    float rayH = startElev + slopeMPerUv * dUv;
    float excess = h - rayH;
    if (excess > 0.0) {
      float penumbra = clamp(excess / max(45.0, dUv * slopeMPerUv * 0.45), 0.0, 1.0);
      occ = max(occ, penumbra);
      if (occ > 0.96) break;
    }
  }
  return 1.0 - occ;
}

// 절차적 3D 도시 블록 높이장(월드 km 좌표 기반) — 도심 빌딩군 입체 음영/그림자 생성
float sampleCityBlockHeight(vec2 xzKm, float urban) {
  // 대블록(약 0.9km) + 중블록(약 0.35km) + 초고층 코어 클러스터 조합
  vec2 g1 = xzKm * 1.15;
  vec2 c1 = floor(g1);
  vec2 f1 = fract(g1);
  float pad1 = smoothstep(0.06, 0.18, f1.x) * smoothstep(0.06, 0.18, 1.0 - f1.x)
             * smoothstep(0.06, 0.18, f1.y) * smoothstep(0.06, 0.18, 1.0 - f1.y);
  float h1 = fract(sin(dot(c1, vec2(127.1, 311.7))) * 43758.5453);

  vec2 g2 = xzKm * 2.85 + vec2(4.2, -2.7);
  vec2 c2 = floor(g2);
  vec2 f2 = fract(g2);
  float pad2 = smoothstep(0.08, 0.22, f2.x) * smoothstep(0.08, 0.22, 1.0 - f2.x)
             * smoothstep(0.08, 0.22, f2.y) * smoothstep(0.08, 0.22, 1.0 - f2.y);
  float h2 = fract(sin(dot(c2, vec2(269.5, 183.3))) * 43758.5453);

  float tower = pow(h1, 2.2) * pad1 * 0.72 + h2 * pad2 * 0.42;
  return tower * smoothstep(0.08, 0.85, urban);
}

void main() {
  vec4 elevPacked = texture2D(uElevTex, vUv);
  float urban = elevPacked.b;
  float landSdf = elevPacked.a; // 0.5 = coast, >0.5 = land, <0.5 = sea

  vec3 satCol = uSatValid > 0.5
    ? texture2D(uSatTex, vUv).rgb
    : mix(vec3(0.04, 0.13, 0.25), vec3(0.18, 0.28, 0.20), smoothstep(0.49, 0.51, landSdf));

  vec3 N = normalize(vNormalW);
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCamPosKm - vWorldPos);

  float dayT = smoothstep(-10.0, 11.0, uSunAltDeg);
  float sunAbove = smoothstep(-1.5, 4.0, uSunAltDeg);
  float twilightT = smoothstep(-10.0, 2.0, uSunAltDeg) * (1.0 - smoothstep(6.0, 22.0, uSunAltDeg));
  float nightT = 1.0 - smoothstep(-6.0, 4.0, uSunAltDeg);

  // 1) 육지/바다 경계 SDF + DEM 고도 결합 (내륙 저지대 평야는 육지로 유지, 실제 바다만 분리)
  float sdfSea = 1.0 - smoothstep(0.472, 0.516, landSdf);
  float demFlat = 1.0 - smoothstep(0.5, 7.5, vElevM);
  float demTinySea = 1.0 - smoothstep(-0.5, 1.4, vElevM);
  float isOcean = clamp(max(sdfSea * demFlat, (1.0 - smoothstep(0.50, 0.535, landSdf)) * demTinySea), 0.0, 1.0);
  float coastBand = exp(-pow((landSdf - 0.50) / 0.024, 2.0)) * isOcean;

  // 2) 지형 + 구름 그림자
  float terrainLit = mix(1.0, computeTerrainShadow(vUv, vElevM, L), sunAbove * (1.0 - isOcean * 0.85));
  vec2 cloudShiftUv = vec2(L.x, L.z) * (uCloudAltKm / max(0.22, L.y)) / max(1.0, uSpanKm);
  vec4 cloudSh = sampleAdvectedRegionalCloud(clamp(vUv + cloudShiftUv, 0.0, 1.0));
  float cloudLit = 1.0 - cloudSh.a * 0.58 * sunAbove;
  float directLit = terrainLit * cloudLit;

  // 3) 산악 3D 입체감: 계곡 AO + 급경사 암석 미세 법선 + 시선 방향 봉우리 실루엣/능선 분리
  float valleyAO = 1.0;
  float ridgeSilhouette = 0.0;
  float ridgeCrease = 0.0;
  if (uElevValid > 0.5 && isOcean < 0.85) {
    float stepUv = 0.011;
    float eL = sampleDemElevM(clamp(vUv + vec2(-stepUv, 0.0), 0.0, 1.0));
    float eR = sampleDemElevM(clamp(vUv + vec2(stepUv, 0.0), 0.0, 1.0));
    float eU = sampleDemElevM(clamp(vUv + vec2(0.0, -stepUv), 0.0, 1.0));
    float eD = sampleDemElevM(clamp(vUv + vec2(0.0, stepUv), 0.0, 1.0));
    float avgN = 0.25 * (eL + eR + eU + eD);
    float curv = vElevM - avgN; // 양수=능선/봉우리, 음수=계곡
    valleyAO = clamp(1.0 + curv / 420.0, 0.66, 1.16);

    // 시선 방향 뒤쪽(카메라에서 멀어지는 쪽) 고도가 급락하면 앞쪽 봉우리 실루엣으로 판정
    vec2 viewBackXZ = vWorldPos.xz - uCamPosKm.xz;
    float vbLen = length(viewBackXZ);
    if (vbLen > 0.5) {
      vec2 backUvDir = (viewBackXZ / vbLen);
      float hBack1 = sampleDemElevM(clamp(vUv + backUvDir * 0.012, 0.0, 1.0));
      float hBack2 = sampleDemElevM(clamp(vUv + backUvDir * 0.026, 0.0, 1.0));
      float hFront = sampleDemElevM(clamp(vUv - backUvDir * 0.014, 0.0, 1.0));
      float dropBehind = vElevM - min(hBack1, hBack2);
      ridgeSilhouette = smoothstep(90.0, 520.0, dropBehind) * smoothstep(140.0, 650.0, vElevM);
      // 바로 앞 산에 가려지기 직전 계곡에는 은은한 깊이 음영
      float riseFront = hFront - vElevM;
      ridgeCrease = smoothstep(140.0, 620.0, riseFront);
    }

    // 급경사 산악 미세 암석 법선 섭동
    float steep = clamp(1.0 - N.y, 0.0, 1.0);
    if (steep > 0.025) {
      vec2 rockP = vWorldPos.xz * 0.55;
      float r0 = regionalFbm(rockP);
      float rx = regionalFbm(rockP + vec2(0.18, 0.0)) - r0;
      float rz = regionalFbm(rockP + vec2(0.0, 0.18)) - r0;
      N = normalize(N + vec3(-rx, 0.0, -rz) * (1.35 * steep));
    }
  }

  // 4) 도시 3D 입체감: 주간 빌딩 블록 미세 법선·그림자·유리 반사 + 야간 도시 불빛
  float cityMask = smoothstep(0.07, 0.35, urban) * (1.0 - isOcean);
  float cityLit = 1.0;
  float citySpec = 0.0;
  float cityH = 0.0;
  if (cityMask > 0.01) {
    cityH = sampleCityBlockHeight(vWorldPos.xz, urban);
    float eps = 0.08;
    float hx = sampleCityBlockHeight(vWorldPos.xz + vec2(eps, 0.0), urban) - cityH;
    float hz = sampleCityBlockHeight(vWorldPos.xz + vec2(0.0, eps), urban) - cityH;
    N = normalize(mix(N, normalize(N + vec3(-hx, 0.0, -hz) * 4.2), cityMask * 0.78));

    // 태양 방향 2-step 빌딩 미세 그림자 (도심 거리 협곡 입체감)
    vec2 sunXZ = normalize(vec2(L.x, L.z) + vec2(1e-4));
    float hSun1 = sampleCityBlockHeight(vWorldPos.xz + sunXZ * 0.24, urban);
    float hSun2 = sampleCityBlockHeight(vWorldPos.xz + sunXZ * 0.52, urban);
    float bldgOcc = smoothstep(0.05, 0.42, max(hSun1, hSun2 * 0.85) - cityH);
    cityLit = 1.0 - bldgOcc * 0.44 * cityMask * sunAbove;

    vec3 Hc = normalize(L + V);
    citySpec = pow(max(0.0, dot(N, Hc)), 32.0) * (0.28 * cityMask * (0.3 + 0.7 * cityH)) * directLit * dayT;
  }

  // 5) 육지 셰이딩 (온난 태양광 / 한랭 코발트 그림자 대비 + 실루엣 림 + 도시 입체감)
  float ndl = max(0.0, dot(N, L));
  float reliefContrast = mix(0.38, 0.76, uTiltFrac);
  float hemi = 0.5 + 0.5 * N.y;
  vec3 sunTint = mix(vec3(1.0, 0.96, 0.90), vec3(1.0, 0.58, 0.30), twilightT);
  vec3 ambTint = mix(vec3(0.06, 0.11, 0.22), vec3(0.24, 0.36, 0.56), dayT);
  vec3 directTerm = sunTint * (ndl * reliefContrast + (1.0 - reliefContrast) * 0.42) * directLit * cityLit * dayT;
  vec3 ambientTerm = ambTint * (0.38 + 0.62 * hemi) * valleyAO;
  vec3 landCol = satCol * mix(vec3(0.13, 0.18, 0.30), (ambientTerm + directTerm * 1.22) * 1.24, dayT);

  // 봉우리 실루엣 분리: 앞쪽 능선 끝단에 은은한 대기 외곽 림 + 가려지는 뒤 계곡에 미세 깊이 음영
  vec3 rimTint = mix(vec3(0.36, 0.58, 0.86), mix(vec3(0.76, 0.88, 1.0), vec3(1.0, 0.72, 0.48), twilightT), dayT);
  landCol += rimTint * ridgeSilhouette * (0.14 + 0.16 * uTiltFrac) * (0.35 + 0.65 * directLit) * dayT;
  landCol *= 1.0 - ridgeCrease * (0.14 + 0.12 * uTiltFrac) * dayT;
  landCol += sunTint * citySpec;

  // 야간/황혼 도시 불빛 (빌딩 블록 격자 + 중심부 백색/주황빛 반짝임)
  if (nightT > 0.02 && cityMask > 0.01) {
    vec3 warmCity = vec3(1.0, 0.76, 0.36);
    vec3 coreCity = vec3(1.0, 0.93, 0.78);
    vec3 lightCol = mix(warmCity, coreCity, smoothstep(0.35, 0.85, urban * cityH * 1.6));
    float glow = (0.32 + 0.95 * cityH) * urban * cityMask * nightT;
    landCol += lightCol * glow * 1.15;
  }

  // 6) 바다 셰이딩 (물리 기반 프레넬 하늘 반사 + 미세 파랑 + 태양 글린트 + 연안 얕은 바다 톤)
  vec3 oceanCol = satCol;
  if (isOcean > 0.01) {
    vec2 wp1 = vWorldPos.xz * 0.95;
    vec2 wp2 = vWorldPos.xz * 2.65 + vec2(11.3, -7.1);
    float w0 = regionalNoise(wp1) * 0.6 + regionalNoise(wp2) * 0.4;
    float wx = regionalNoise(wp1 + vec2(0.15, 0.0)) * 0.6 + regionalNoise(wp2 + vec2(0.15, 0.0)) * 0.4 - w0;
    float wz = regionalNoise(wp1 + vec2(0.0, 0.15)) * 0.6 + regionalNoise(wp2 + vec2(0.0, 0.15)) * 0.4 - w0;
    vec3 waterN = normalize(vec3(-wx * 0.22, 1.0, -wz * 0.22));

    float ndv = max(0.0, dot(waterN, V));
    float fresnel = 0.03 + 0.97 * pow(1.0 - ndv, 4.8);
    vec3 reflDir = reflect(-V, waterN);
    vec3 skyRefl = evalStratosphericSky(vec3(reflDir.x, max(0.01, reflDir.y), reflDir.z), L, uSunAltDeg);

    vec3 deepSeaTint = mix(vec3(0.012, 0.032, 0.072), vec3(0.038, 0.125, 0.245), dayT);
    vec3 shallowSeaTint = mix(vec3(0.02, 0.06, 0.11), vec3(0.09, 0.30, 0.40), dayT);
    vec3 seaBody = mix(satCol * mix(vec3(0.15, 0.22, 0.34), vec3(0.76, 0.88, 1.0), dayT), deepSeaTint, 0.48);
    seaBody = mix(seaBody, shallowSeaTint, coastBand * 0.38);
    seaBody *= 0.48 + 0.52 * cloudLit;

    oceanCol = mix(seaBody, skyRefl, clamp(fresnel * (0.72 + 0.18 * uTiltFrac), 0.04, 0.88));

    vec3 Hw = normalize(L + V);
    float ndh = max(0.0, dot(waterN, Hw));
    float broadGlint = pow(ndh, 22.0) * 0.18;
    float sharpGlint = pow(ndh, 140.0) * (0.72 + 0.55 * w0);
    oceanCol += sunTint * (broadGlint + sharpGlint) * directLit * dayT;
  }

  vec3 col = mix(landCol, oceanCol, isOcean);

  // 7) 원경 레일리 청색 대기 원근감 (근경은 선명하게 유지, 원경만 맑은 푸른 대기로 융합)
  float distKm = length(uCamPosKm - vWorldPos);
  float hazeT = smoothstep(uSpanKm * 0.36, uSpanKm * 1.12, distKm) * (0.34 + 0.26 * uTiltFrac);
  vec3 hazeCol = mix(
    vec3(0.025, 0.058, 0.135),
    mix(vec3(0.28, 0.56, 0.88), vec3(0.84, 0.45, 0.26), twilightT),
    dayT
  );
  col = mix(col, hazeCol, clamp(hazeT, 0.0, 0.62));

  // 블록 외곽 10%를 외곽 곡면 지구 스커트 위로 부드럽게 알파 페이드 + 더블버퍼 전환 알파
  float edge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
  float edgeFade = smoothstep(0.0, 0.10, edge);
  float finalAlpha = edgeFade * uLayerAlpha;
  if (finalAlpha < 0.005) discard;

  gl_FragColor = vec4(col, finalAlpha);
}
`;

export const REGIONAL_CLOUD_VERT = /* glsl */ `
uniform float uCloudAltKm;
varying vec2 vUv;
varying vec3 vWorldPos;

void main() {
  vUv = uv;
  vec3 p = position;
  float r2 = p.x * p.x + p.z * p.z;
  p.y = uCloudAltKm - r2 / (2.0 * 6371.0);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const REGIONAL_CLOUD_FRAG = /* glsl */ `
precision highp float;

uniform vec3 uSunDir;
uniform float uSunAltDeg;
uniform float uCloudOpacity;
${REGIONAL_WIND_AND_CLOUD_GLSL}

varying vec2 vUv;
varying vec3 vWorldPos;

void main() {
  vec4 c = sampleAdvectedRegionalCloud(vUv);
  float alpha = c.a * uCloudOpacity;
  if (alpha < 0.01) discard;

  float edge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
  alpha *= smoothstep(0.0, 0.12, edge);

  float dayT = smoothstep(-10.0, 10.0, uSunAltDeg);
  float twilightT = smoothstep(-8.0, 2.0, uSunAltDeg) * (1.0 - smoothstep(6.0, 20.0, uSunAltDeg));
  float highFrac = clamp(c.b / max(0.05, c.r + c.g + c.b), 0.0, 1.0);

  vec3 dayCol = mix(vec3(0.92, 0.95, 0.99), vec3(0.98, 0.99, 1.0), highFrac);
  vec3 twiCol = mix(vec3(0.95, 0.56, 0.38), vec3(1.0, 0.74, 0.52), highFrac);
  vec3 nightCol = vec3(0.11, 0.16, 0.27);
  vec3 cloudCol = mix(nightCol, mix(dayCol, twiCol, twilightT), dayT);

  gl_FragColor = vec4(cloudCol, clamp(alpha * 0.84, 0.0, 0.88));
}
`;
