/**
 * SatelliteBridgeShaders.ts — 광역 3D 과장 지형(SatelliteBridge)용 GPU GLSL 셰이더.
 * (물리 구면 대기 스카이 돔 / 5,800km 외곽 구면 지구 / 3D 실루엣 외곽선·실제 위성 도시 입체·바다 프레넬 지형 / 이류 구름 캐노피)
 */
import { GLOBAL_CLOUD_GLSL } from '../../utils/weather/globalCloudGrid';
import { PHYSICAL_ATMOSPHERE_GLSL } from './satelliteAtmosphereGlsl';
import { CITY_GLSL } from './satelliteCityGlsl';
import { TERRAIN_LIGHT_GLSL } from './satelliteLightBake';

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

  float cover = max(c.a, max(c.r, max(c.g * 0.9, c.b * 0.75)));
  if (cover < 0.04) return vec4(0.0);
  vec2 flowCoord = vec2((lonDeg + dLonDeg * 0.72) * 1.45, (latDeg + dLatDeg * 0.72) * 1.45);
  float nMacro = regionalFbm(flowCoord);
  float nFine = regionalFbm(flowCoord * 2.85 + vec2(3.1, -4.7));
  float detail = mix(nMacro, nFine, 0.42);

  float density = smoothstep(1.0 - cover * 1.18 - 0.12, 1.0 - cover * 0.42 + 0.14, detail);
  density *= smoothstep(0.04, 0.22, cover) * uGlobalCloudWeight;
  return vec4(c.rgb, clamp(density, 0.0, 1.0));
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
uniform float uSunCosR;
uniform float uSunAltDeg;
uniform vec3 uCamPosKm;
uniform mat3 uStarRot;
varying vec3 vDir;

${PHYSICAL_ATMOSPHERE_GLSL}

float skyStarHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 dir = normalize(vDir);
  vec3 L = normalize(uSunDir);

  // 실제 카메라 고도·시선 각도·태양 위치 기반 16-step 구면 대기 산란 적분
  vec3 trans;
  vec3 skyCol = evalPhysicalSky(uCamPosKm, dir, L, trans);

  // 지구 본체에 가리지 않는 하늘 시선에만 태양 원반·코로나·우주 별빛 합성
  vec3 roPlanet = uCamPosKm + vec3(0.0, ATM_RE, 0.0);
  vec2 hitE = atmRaySphere(roPlanet, dir, ATM_RE);
  bool hitsPlanet = (hitE.x > 0.0 && hitE.x < hitE.y);

  if (!hitsPlanet) {
    float cosS = max(0.0, dot(dir, L));
    float sunAng = acos(min(1.0, cosS));
    float sunR = acos(uSunCosR);
    float sunDisc = (1.0 - smoothstep(sunR * 0.94, sunR * 1.06, sunAng)) * 3.8 * (1.0 - 0.25 * (sunAng / sunR) * (sunAng / sunR));
    float sunCorona = pow(cosS, 4000.0) * 0.55;
    skyCol += vec3(1.0, 0.98, 0.94) * trans * (sunDisc + sunCorona);

    // 대기 산란 밝기가 낮을수록(고고도·천정·야간) 별이 물리적으로 드러남
    float skyLuma = dot(skyCol, vec3(0.2126, 0.7152, 0.0722));
    float starVis = clamp((1.0 - smoothstep(0.03, 0.28, skyLuma)) * dot(trans, vec3(0.333)), 0.0, 1.0);
    if (starVis > 0.02) {
      vec3 starDir = normalize(uStarRot * dir);
      vec3 cell = floor(starDir * 320.0);
      float rnd = skyStarHash(cell);
      float star = smoothstep(0.9968, 0.9999, rnd) * starVis;
      vec3 starTint = mix(vec3(0.78, 0.88, 1.0), vec3(1.0, 0.92, 0.80), fract(rnd * 97.3));
      skyCol += starTint * star * 1.15;
    }
  }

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

${PHYSICAL_ATMOSPHERE_GLSL}

void main() {
  float cosLat = max(0.15, cos(radians(uCenterLatLon.x)));
  float latDeg = clamp(uCenterLatLon.x - vWorldPos.z / 111.32, -85.0, 85.0);
  float lonDeg = uCenterLatLon.y + vWorldPos.x / (111.32 * cosLat);
  vec2 eqUv = vec2(fract((lonDeg + 180.0) / 360.0), clamp((90.0 - latDeg) / 180.0, 0.002, 0.998));

  vec2 mask = uGlobalMaskValid > 0.5 ? texture2D(uGlobalMaskTex, eqUv).rg : vec2(0.42, 0.0);
  float landT = smoothstep(0.482, 0.518, mask.r);
  float urban = mask.g;

  vec3 N = normalize(vWorldPos + vec3(0.0, ATM_RE, 0.0));
  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCamPosKm - vWorldPos);

  // 지평선 너머(카메라에서 안 보이는 뒷면)는 그리지 않는다 — 앞면 위에 회색 얼룩으로 덧칠되던 문제
  if (dot(N, V) < 0.0) discard;

  vec3 sunAtSurf = atmSunTransmittance(vWorldPos + vec3(0.0, ATM_RE, 0.0), L);
  float ndl = max(0.0, dot(N, L));
  float dayT = smoothstep(-8.0, 10.0, uSunAltDeg);
  float nightT = 1.0 - smoothstep(-6.0, 4.0, uSunAltDeg);

  // 외곽 대양: 깊은 대양색 + 물리 대기 프레넬 반사 + 태양 글린트
  vec3 oceanBase = vec3(0.04, 0.12, 0.24) * (sunAtSurf * ndl * 1.2 + vec3(0.05, 0.10, 0.18) * dayT + vec3(0.014, 0.024, 0.048));
  float fresnel = 0.03 + 0.97 * pow(1.0 - max(dot(N, V), 0.0), 4.6);
  vec3 reflTrans;
  vec3 reflDir = reflect(-V, N);
  vec3 skyRefl = evalPhysicalSkyLite(vWorldPos, normalize(vec3(reflDir.x, max(0.02, reflDir.y), reflDir.z)), L, reflTrans);
  vec3 oceanCol = mix(oceanBase, skyRefl, fresnel * 0.62);
  vec3 H = normalize(L + V);
  oceanCol += sunAtSurf * pow(max(0.0, dot(N, H)), 42.0) * 0.40 * dayT;

  // 외곽 대륙: 위성 육지 톤과 자연스럽게 이어지는 대륙색 + 야간 도시 불빛
  vec3 landBase = vec3(0.22, 0.29, 0.22) * (sunAtSurf * ndl * 1.2 + vec3(0.08, 0.13, 0.20) * dayT + vec3(0.015, 0.022, 0.038));
  landBase += vec3(1.0, 0.78, 0.42) * urban * urban * nightT * 0.65;

  vec3 surfCol = mix(oceanCol, landBase, landT);

  // 물리 대기 원근감: 선형 공간에서 투과율 + 산란광 합성 후 감마 인코딩(과노출 방지)
  vec3 inscatter;
  vec3 trans;
  evalAerialPerspective(uCamPosKm, vWorldPos, L, inscatter, trans);
  float dKm = distance(vWorldPos, uCamPosKm); // 지형 블록과 같은 '가까움' 규칙(경계 이음매 방지)
  float nearK = smoothstep(6.0, 130.0, dKm) * smoothstep(1.3, 4.5, dKm / max(uCamPosKm.y, 1.0));
  inscatter *= nearK; trans = mix(vec3(1.0), trans, nearK);
  vec3 linSurf = pow(max(surfCol, vec3(0.0)), vec3(2.2));
  vec3 linCol = linSurf * trans + inscatter;
  vec3 col = pow(clamp(linCol / (vec3(1.0) + linCol * 0.25), 0.0, 1.0), vec3(1.0 / 2.2));

  // 지평선 가장자리: 땅이 하늘로 칼같이 끊기지 않게, 시선이 땅을 스치듯 볼수록 그 방향 하늘(지평선 대기빛)로 섞는다
  float limbT = 1.0 - smoothstep(0.0, 0.22, dot(N, V));
  if (limbT > 0.001) {
    vec3 hTrans;
    vec3 hSky = evalPhysicalSkyLite(uCamPosKm, normalize(vec3(-V.x, max(-V.y, 0.004), -V.z)), L, hTrans);
    col = mix(col, hSky, limbT * limbT * 0.85);
  }
  float outerFade = 1.0 - smoothstep(5200.0, 5800.0, vDistKm);
  if (outerFade < 0.01) discard;
  gl_FragColor = vec4(col, outerFade);
}
`;

export const REGIONAL_TERRAIN_VERT = /* glsl */ `
attribute float aElev;
uniform float uVertExag;
uniform vec2 uBlockOffsetKm; // 이 블록 중심이 미세 블록(카메라 기준) 중심에서 떨어진 거리(km)
uniform vec3 uCamPosKm;
uniform vec3 uSunDir;
// 대기 원근감은 거리에 따라 부드럽게 변하므로 꼭짓점(약 0.7 km 간격)에서 계산해 보간 — 화소마다 하던 산란 반복을 없앰
varying vec3 vInscatter;
varying vec3 vTrans;
varying vec4 vLimb; // 지평선 가장자리 하늘빛(rgb)과 섞는 정도(a)
${PHYSICAL_ATMOSPHERE_GLSL}
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying float vElevM;

void main() {
  vUv = uv;
  vElevM = aElev;
  vNormalW = normalize(normal);
  // 메시는 과장 배율 1 로 구워져 있다 — 배율은 여기서 연속으로 키운다(블록이 바뀌어도 높이가 튀지 않음).
  float effElevM = aElev >= 0.0 ? aElev : aElev * 0.04;
  vec3 pos = position;
  pos.y += effElevM * 0.001 * (uVertExag - 1.0);
  vec4 wp = modelMatrix * vec4(pos, 1.0);
  // 구면 곡률 보정: 블록은 자기 중심 기준으로 휘어 구워졌으므로, 기준 블록 좌표계로 옮길 때의 기울기 · 높이 차를 바로잡는다.
  wp.y -= (2.0 * (position.x * uBlockOffsetKm.x + position.z * uBlockOffsetKm.y) + dot(uBlockOffsetKm, uBlockOffsetKm)) / (2.0 * 6371.0);
  vWorldPos = wp.xyz;
  // 대기 밀도는 과장되지 않은 실제 높이로 계산(봉우리가 과장된 만큼 맑은 공기에 들어가 너무 선명해지던 문제)
  vec3 apPos = wp.xyz - vec3(0.0, max(aElev, 0.0) * 0.001 * (uVertExag - 1.0), 0.0);
  evalAerialPerspective(uCamPosKm, apPos, normalize(uSunDir), vInscatter, vTrans);
  // 가까운 땅은 맑게, 먼 곳일수록 뿌옇게 — '가까움'은 카메라 고도에 대한 비율로(높이 날 때 바로 아래 땅까지 뿌옇던 문제)
  float dKm = distance(wp.xyz, uCamPosKm);
  float nearK = smoothstep(6.0, 130.0, dKm) * smoothstep(1.3, 4.5, dKm / max(uCamPosKm.y, 1.0));
  vInscatter *= nearK; vTrans = mix(vec3(1.0), vTrans, nearK);
  vec3 Vv = normalize(uCamPosKm - wp.xyz);
  float limbT = 1.0 - smoothstep(0.0, 0.22, dot(normalize(wp.xyz + vec3(0.0, ATM_RE, 0.0)), Vv));
  vLimb = vec4(0.0);
  if (limbT > 0.001) {
    vec3 hTrans;
    // 같은 방위의 기하 지평선 바로 위 하늘(밝은 대기 띠) 빛을 가져온다
    float dip = acos(clamp(ATM_RE / (ATM_RE + max(uCamPosKm.y, 0.01)), -1.0, 1.0)) - 0.004;
    vec2 hz = normalize(-Vv.xz + vec2(1e-6));
    vLimb.rgb = evalPhysicalSky(uCamPosKm, vec3(hz.x * cos(dip), -sin(dip), hz.y * cos(dip)), normalize(uSunDir), hTrans);
    vLimb.a = limbT * limbT * 0.85;
  }
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const REGIONAL_TERRAIN_FRAG = /* glsl */ `
precision highp float;

uniform sampler2D uSatTex;
uniform float uSatValid;
uniform sampler2D uElevTex; // R,G=16bit elev(0..9000m), B=urban(0..1), A=landSdf(0.5=coast)
uniform float uElevValid;
uniform sampler2D uHiElevTex; // R,G=16bit elev(0..9000m) 896² — 법선 · 골짜기 어둠 · 그림자용 고해상
uniform float uHiValid;
uniform float uVertExag;
uniform float uCloudAltKm;
uniform float uLayerAlpha;
uniform vec3 uSunDir;
uniform float uSunAltDeg;
uniform vec3 uCamPosKm;
uniform float uSpanKm;
uniform float uTiltFrac;
uniform sampler2D uLightTex;
uniform float uLightValid;
${REGIONAL_WIND_AND_CLOUD_GLSL}
${PHYSICAL_ATMOSPHERE_GLSL}
${CITY_GLSL}

varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying float vElevM;
varying vec3 vInscatter;
varying vec3 vTrans;
varying vec4 vLimb;

${TERRAIN_LIGHT_GLSL}

float satLuminance(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  vec4 elevPacked = texture2D(uElevTex, vUv);
  float urbanPrior = elevPacked.b;
  float landSdf = elevPacked.a; // 0.5 = coast, >0.5 = land, <0.5 = sea

  vec3 satCol = uSatValid > 0.5
    ? texture2D(uSatTex, vUv).rgb
    : mix(vec3(0.04, 0.13, 0.25), vec3(0.18, 0.28, 0.20), smoothstep(0.49, 0.51, landSdf));

  vec3 L = normalize(uSunDir);
  vec3 V = normalize(uCamPosKm - vWorldPos);

  float dayT = smoothstep(-10.0, 11.0, uSunAltDeg);
  float sunAbove = smoothstep(-1.5, 4.0, uSunAltDeg);
  float nightT = 1.0 - smoothstep(-6.0, 4.0, uSunAltDeg);
  vec3 sunAtSurf = atmSunTransmittance(vWorldPos + vec3(0.0, ATM_RE, 0.0), L);

  // 1) 육지/바다 경계 SDF + DEM 고도 결합
  float sdfSea = 1.0 - smoothstep(0.472, 0.516, landSdf);
  float demFlat = 1.0 - smoothstep(0.5, 7.5, vElevM);
  float demTinySea = 1.0 - smoothstep(-0.5, 1.4, vElevM);
  float isOcean = clamp(max(sdfSea * demFlat, (1.0 - smoothstep(0.50, 0.535, landSdf)) * demTinySea), 0.0, 1.0);
  float coastBand = exp(-pow((landSdf - 0.50) / 0.024, 2.0)) * isOcean;

  // 2) 고해상도 DEM 텍스처 기반 매끄러운 법선 재구성 + 3D 모델링 실루엣 외곽선(fwidth 기반 일정 1.5px 굵기)
  vec3 N = normalize(vNormalW);
  float terrainSlope = 0.0;
  float valleyAO = 1.0;
  float silhouetteEdge = 0.0;
  float cavity = 1.0;
  if (uElevValid > 0.5 && isOcean < 0.85) {
    // 고해상(896²) 고도로 법선 재구성 — 없으면 160² 로 폴백
    float nTex = uHiValid > 0.5 ? 896.0 : 159.0;
    float texStep = 1.0 / nTex;
    float eL = sampleDemElevM(clamp(vUv + vec2(-texStep, 0.0), 0.0, 1.0));
    float eR = sampleDemElevM(clamp(vUv + vec2(texStep, 0.0), 0.0, 1.0));
    float eU = sampleDemElevM(clamp(vUv + vec2(0.0, -texStep), 0.0, 1.0));
    float eD = sampleDemElevM(clamp(vUv + vec2(0.0, texStep), 0.0, 1.0));
    float cellKm = uSpanKm * texStep;
    float dHdX = ((eR - eL) * 0.001 * uVertExag) / max(0.05, 2.0 * cellKm);
    float dHdZ = ((eD - eU) * 0.001 * uVertExag) / max(0.05, 2.0 * cellKm);
    terrainSlope = length(vec2(dHdX, dHdZ));
    vec3 curvUp = normalize(vWorldPos + vec3(0.0, ATM_RE, 0.0));
    N = normalize(curvUp + vec3(-dHdX, 0.0, -dHdZ));

    vec3 lightS = texture2D(uLightTex, vUv).rgb; // 미리 구운 조명(satelliteLightBake.ts)
    valleyAO = uLightValid > 0.5 ? lightS.g : 1.0;
    cavity = uLightValid > 0.5 ? lightS.b * 1.2 : 1.0;

    // 진짜 3D 모델링 실루엣 외곽선(Contour/Silhouette):
    // 시선 벡터(V)와 표면 법선(N)이 직교에 가까워지는 3D 윤곽선(fwidth로 화면상 일정한 ~1.5px 두께 유지)
    // + 실제로 산 봉우리가 뒤쪽 지형을 가리는(occluding) 구간에만 선명하게 표시
    float ndv = clamp(dot(N, V), 0.0, 1.0);
    float fw = max(fwidth(ndv), 0.015);
    float grazingLine = 1.0 - smoothstep(0.02, fw * 2.2 + 0.14, ndv);

    vec2 viewBackXZ = vWorldPos.xz - uCamPosKm.xz;
    float vbLen = length(viewBackXZ);
    if (vbLen > 0.5 && grazingLine > 0.01 && vElevM > 70.0) {
      vec2 backDir = viewBackXZ / vbLen;
      float hBack1 = sampleDemElevM(clamp(vUv + backDir * (texStep * 1.1), 0.0, 1.0));
      float hBack2 = sampleDemElevM(clamp(vUv + backDir * (texStep * 2.2), 0.0, 1.0));
      float dropBehind = vElevM - min(hBack1, hBack2);
      float occMask = smoothstep(30.0, 160.0, dropBehind) * smoothstep(70.0, 260.0, vElevM);
      silhouetteEdge = grazingLine * occMask;
    }
  }

  // 2.5) 도시: 건물 높이 격자를 시선 · 해 방향으로 걸어 지붕 · 벽 · 그림자 · 창문 불빛을 만든다(물 위는 제외)
  float cityLit = 1.0;
  vec3 cityEmis = vec3(0.0);
  if (isOcean < 0.5) cityShade(vUv, V, L, nightT, sunAbove, satCol, N, cityLit, cityEmis);

  // 3) 지형 + 구름 그림자
  float terrainLit = mix(1.0, uLightValid > 0.5 ? texture2D(uLightTex, vUv).r : 1.0, sunAbove * (1.0 - isOcean * 0.85));
  float directLit = terrainLit * cityLit; // 구름 그림자 임시 제거

  // 4) 실제 위성 영상 + DEM 기반 정밀 도시 판별 (가짜 격자 모자이크 완전 제거, 산림·경사지·강 완벽 배제)
  float satMax = max(satCol.r, max(satCol.g, satCol.b));
  float satMin = min(satCol.r, min(satCol.g, satCol.b));
  float satChroma = (satMax - satMin) / max(satMax, 0.001);
  float satLum = satLuminance(satCol);
  float greenExcess = satCol.g - max(satCol.r, satCol.b) * 0.96;

  float isNotForest = 1.0 - smoothstep(0.015, 0.085, greenExcess);
  float isNotMountain = (1.0 - smoothstep(0.09, 0.22, terrainSlope)) * (1.0 - smoothstep(130.0, 300.0, vElevM));
  float isNotDarkWater = smoothstep(0.11, 0.22, satLum);
  float isBuiltUpTone = smoothstep(0.16, 0.42, satLum) * (1.0 - smoothstep(0.16, 0.38, satChroma));
  float macroUrban = smoothstep(0.08, 0.48, urbanPrior);
  float realUrban = macroUrban * isNotForest * isNotMountain * isNotDarkWater * (1.0 - isOcean) * (0.15 + 0.85 * isBuiltUpTone);

  // 실제 2048px 위성 영상의 건물·도로 휘도 기울기로 미세 3D 법선/음영 생성 (모자이크 격자 0%)
  float citySpec = 0.0;
  if (uSatValid > 0.5 && realUrban > 0.02) {
    float satStep = 1.0 / 2048.0;
    float lumR = satLuminance(texture2D(uSatTex, clamp(vUv + vec2(satStep, 0.0), 0.0, 1.0)).rgb);
    float lumL = satLuminance(texture2D(uSatTex, clamp(vUv - vec2(satStep, 0.0), 0.0, 1.0)).rgb);
    float lumD = satLuminance(texture2D(uSatTex, clamp(vUv + vec2(0.0, satStep), 0.0, 1.0)).rgb);
    float lumU = satLuminance(texture2D(uSatTex, clamp(vUv - vec2(0.0, satStep), 0.0, 1.0)).rgb);
    vec2 satGrad = vec2(lumR - lumL, lumD - lumU);
    N = normalize(N + vec3(-satGrad.x, 0.0, -satGrad.y) * (3.2 * realUrban));

    vec3 Hc = normalize(L + V);
    float roofGloss = smoothstep(0.32, 0.65, satLum) * realUrban;
    citySpec = pow(max(0.0, dot(N, Hc)), 36.0) * 0.22 * roofGloss * directLit * dayT;
  }

  // 5) 육지 셰이딩 (태양 투과광 + 하늘 환경광 + 3D 실루엣 외곽선)
  float ndl = max(0.0, dot(N, L));
  // 음영 대비는 시점과 무관하게 강하게(예전엔 바로 위에서 볼수록 약해서 산이 다 비슷해 보였음)
  float reliefContrast = 0.90;
  float hemi = 0.5 + 0.5 * N.y;
  vec3 sunColor = mix(vec3(1.0, 0.96, 0.90), sunAtSurf * 1.45, 0.65);
  vec3 ambTint = mix(vec3(0.05, 0.09, 0.18), vec3(0.24, 0.36, 0.56), dayT);
  vec3 directTerm = sunColor * (ndl * reliefContrast + (1.0 - reliefContrast) * 0.44) * directLit * dayT;
  vec3 ambientTerm = ambTint * (0.42 + 0.58 * hemi) * valleyAO;
  vec3 landCol = satCol * mix(vec3(0.10, 0.14, 0.24), (ambientTerm + directTerm * 1.18) * 1.18 * cavity, dayT);
  // 가파른 비탈은 바위색 쪽으로, 높은 곳은 살짝 옅고 차갑게 — 숲으로 덮인 산이 모두 같은 질감으로 보이지 않게
  float realSlope = terrainSlope / max(1.0, uVertExag);
  float rockT = smoothstep(0.35, 0.85, realSlope) * (1.0 - isOcean);
  vec3 rockCol = vec3(0.46, 0.41, 0.35) * (0.55 + 0.9 * satLum);
  landCol = mix(landCol, rockCol * (ambientTerm + directTerm) * 1.1, rockT * 0.28);
  float altT = smoothstep(500.0, 2600.0, vElevM) * (1.0 - isOcean);
  landCol = mix(landCol, landCol * vec3(0.94, 1.0, 1.08) + vec3(0.02), altT * 0.22);
  landCol += sunColor * citySpec;

  // 3D 실루엣 외곽선: 겹치는 산 봉우리 경계에 또렷하고 얇은 1.5px 다크 잉크 윤곽선
  vec3 inkCol = mix(vec3(0.03, 0.05, 0.10), vec3(0.09, 0.14, 0.22), dayT);
  landCol = mix(landCol, inkCol, silhouetteEdge * (0.48 + 0.28 * uTiltFrac));

  // 야간/황혼 실제 도시 불빛: 위성 영상의 실제 도로·건물만 은은하게 점등 (산·숲·강은 어둡게 유지)
  if (nightT > 0.02 && realUrban > 0.02) {
    float streetSpark = smoothstep(0.22, 0.58, satLum);
    vec3 warmStreet = vec3(1.0, 0.76, 0.38);
    vec3 brightCore = vec3(1.0, 0.92, 0.76);
    vec3 lightCol = mix(warmStreet, brightCore, smoothstep(0.45, 0.78, satLum));
    float glow = realUrban * (0.28 + 0.85 * streetSpark) * nightT;
    landCol += lightCol * glow * 0.95;
  }

  landCol += cityEmis;

  // 6) 바다 셰이딩 (물리 대기 프레넬 반사 + 미세 파랑 + 태양 글린트 + 연안 얕은 바다 톤)
  vec3 oceanCol = satCol;
  if (isOcean > 0.01) {
    vec2 wp1 = vWorldPos.xz * 0.95;
    vec2 wp2 = vWorldPos.xz * 2.65 + vec2(11.3, -7.1);
    float w0 = regionalNoise(wp1) * 0.6 + regionalNoise(wp2) * 0.4;
    float wx = regionalNoise(wp1 + vec2(0.15, 0.0)) * 0.6 + regionalNoise(wp2 + vec2(0.15, 0.0)) * 0.4 - w0;
    float wz = regionalNoise(wp1 + vec2(0.0, 0.15)) * 0.6 + regionalNoise(wp2 + vec2(0.0, 0.15)) * 0.4 - w0;
    vec3 waterN = normalize(vec3(-wx * 0.20, 1.0, -wz * 0.20));

    float ndvW = max(0.0, dot(waterN, V));
    float fresnel = 0.03 + 0.97 * pow(1.0 - ndvW, 4.8);
    vec3 reflDir = reflect(-V, waterN);
    vec3 reflTrans;
    vec3 skyRefl = evalPhysicalSkyLite(vWorldPos, normalize(vec3(reflDir.x, max(0.02, reflDir.y), reflDir.z)), L, reflTrans);

    vec3 deepSeaTint = mix(vec3(0.012, 0.032, 0.072), vec3(0.038, 0.125, 0.245), dayT);
    vec3 shallowSeaTint = mix(vec3(0.02, 0.06, 0.11), vec3(0.09, 0.30, 0.40), dayT);
    vec3 seaBody = mix(satCol * mix(vec3(0.15, 0.22, 0.34), vec3(0.76, 0.88, 1.0), dayT), deepSeaTint, 0.48);
    seaBody = mix(seaBody, shallowSeaTint, coastBand * 0.38);

    oceanCol = mix(seaBody, skyRefl, clamp(fresnel * (0.72 + 0.18 * uTiltFrac), 0.04, 0.88));

    vec3 Hw = normalize(L + V);
    float ndh = max(0.0, dot(waterN, Hw));
    float broadGlint = pow(ndh, 22.0) * 0.18;
    float sharpGlint = pow(ndh, 140.0) * (0.72 + 0.55 * w0);
    oceanCol += sunColor * (broadGlint + sharpGlint) * directLit * dayT;
  }

  vec3 surfCol = mix(landCol, oceanCol, isOcean);

  // 7) 물리 구면 대기 원근감: 선형 공간에서 투과율 + 산란광 합성 후 감마 인코딩(과노출 방지)
  vec3 inscatter = vInscatter;
  vec3 trans = vTrans;
  vec3 linSurf = pow(max(surfCol, vec3(0.0)), vec3(2.2));
  vec3 linCol = linSurf * trans + inscatter;
  vec3 col = pow(clamp(linCol / (vec3(1.0) + linCol * 0.25), 0.0, 1.0), vec3(1.0 / 2.2));
  col = mix(col, vLimb.rgb, vLimb.a); // 지평선 가장자리는 하늘빛으로 스며들게

  // 블록 외곽 8%를 외곽 구면 지구 스커트 위로 부드럽게 알파 페이드 + 더블버퍼 전환 알파
  float edge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
  float edgeFade = smoothstep(0.0, 0.08, edge);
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
uniform vec3 uCamPosKm;
${REGIONAL_WIND_AND_CLOUD_GLSL}
${PHYSICAL_ATMOSPHERE_GLSL}

varying vec2 vUv;
varying vec3 vWorldPos;

void main() {
  vec4 c = sampleAdvectedRegionalCloud(vUv);
  float alpha = c.a * uCloudOpacity;
  if (alpha < 0.01) discard;

  float edge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
  alpha *= smoothstep(0.0, 0.10, edge);

  float dayT = smoothstep(-10.0, 10.0, uSunAltDeg);
  float twilightT = smoothstep(-8.0, 2.0, uSunAltDeg) * (1.0 - smoothstep(6.0, 20.0, uSunAltDeg));
  float highFrac = clamp(c.b / max(0.05, c.r + c.g + c.b), 0.0, 1.0);

  vec3 dayCol = mix(vec3(0.92, 0.95, 0.99), vec3(0.98, 0.99, 1.0), highFrac);
  vec3 twiCol = mix(vec3(0.95, 0.56, 0.38), vec3(1.0, 0.74, 0.52), highFrac);
  vec3 nightCol = vec3(0.11, 0.16, 0.27);
  vec3 cloudCol = mix(nightCol, mix(dayCol, twiCol, twilightT), dayT);

  // 구름도 땅과 같은 대기 원근(먼 구름은 하늘빛으로 옅어짐)
  vec3 cInscatter;
  vec3 cTrans;
  evalAerialPerspective(uCamPosKm, vWorldPos, normalize(uSunDir), cInscatter, cTrans);
  vec3 cLin = pow(max(cloudCol, vec3(0.0)), vec3(2.2)) * cTrans + cInscatter;
  vec3 cOut = pow(clamp(cLin / (vec3(1.0) + cLin * 0.25), 0.0, 1.0), vec3(1.0 / 2.2));
  gl_FragColor = vec4(cOut, clamp(alpha * 0.84, 0.0, 0.88));
}
`;
