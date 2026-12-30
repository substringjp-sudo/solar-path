/** BuildingFieldShaders 분할 조각 — 셰이더 문자열 그대로. */
import { ATMOSPHERE_GLSL, GROUND_DISPLAY_GLSL } from '../../utils/weather/atmosphere';
import { TERRAIN_DIST_GLSL } from './SceneComposer';
import { FAR_CITY_ALB_GLSL, SIL_FACE_GLSL, SIL_SIDE_VERT_GLSL } from './farCityGlsl';
import { LIT2_ENCODE_GLSL, TERRAIN_LOOK } from './terrainLook';
import { LIGHT_HAZE_FRAG_GLSL, LIGHT_HAZE_VERT_GLSL } from './lightHazeGlsl';
import { BF_DETAIL_OCC_VERT_GLSL, BUILDING_VERT, DECK_PULL, deckElev, GRAIN_JITTER_GLSL, LIGHT_TINT_GLSL, TERRAIN_DIST_OCCLUDE_GLSL } from './BuildingFieldShaders';
import { PIPELINE_THRESHOLDS } from '../volumetric/pipelineThresholds';

const LOD = PIPELINE_THRESHOLDS.lod;
const F_BLD_MAX = LOD.farCityBuildingDiscardM[1].toFixed(1);
const F_BLD_OUT0 = LOD.farCityBuildingFadeOutM[0].toFixed(1);
const F_BLD_OUT1 = LOD.farCityBuildingFadeOutM[1].toFixed(1);

/**
 * 원거리(900 m ~ 30 km) 건물의 세로 실루엣 띠 — 낮에는 밝은 대기광·연무에 자연스럽게 묻히고, 밤에는 아주 어두운 암회색/검은색으로 어둠에 묻히며 불빛 점 뒤 배경을 가립니다.
 */
export const FAR_BLD_SIL_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + SIL_SIDE_VERT_GLSL + BF_DETAIL_OCC_VERT_GLSL + /* glsl */ `
attribute float aSide;
uniform float uWinGlow;
uniform float uFarCityInnerM;
varying float vSide;
varying float vAxis;
varying vec2 vBldPos;
varying float vLocalY;
void main() {
  vec2 g = vec2(position.x, position.z) - uBldEyeOffset;
  float d = max(length(g), 0.1);
  if (d < uFarCityInnerM || d > ${F_BLD_MAX} || bf_hasDetailBuildingAt(vec2(position.x, position.z))) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // 지형(bf_ringRadius)보다 앞(-0.24), 원거리 도로·가로등(-0.12)보다 앞, 자기 불빛 점(-0.38)보다는 뒤에 배치합니다.
  float r = bf_ringRadius(d) - 0.24;
  float h = bf_groundElev(g) + position.y;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  float sideSign = aSide < 0.0 ? -1.0 : 1.0;
  float halfWidthM = sil_halfWidthM(aSide);
  vAxis = sil_axis(aSide);
  float pxDiam = clamp(3400.0 / max(d, uFarCityInnerM), 2.0, 5.4);
  float minPxScale = smoothstep(0.0, 4.0, halfWidthM);
  float zoomInv = 1.0 / max(1.0, projectionMatrix[1][1] / 1.73205);
  float halfRad = max(halfWidthM / max(d, uFarCityInnerM), pxDiam * 0.00058 * minPxScale * zoomInv);
  vec3 right = normalize(vec3(-p.z, 0.0, p.x) + vec3(0.0, 0.0, 1e-5));
  p += right * (sideSign * length(p) * halfRad);
  vDistM = d;
  float dzM = h - eyeElevM - gp_drop(d);
  vSlantM = sqrt(d * d + dzM * dzM);
  vSide = sideSign;
  vGroundRel = g;
  vBldPos = vec2(position.x, position.z);
  vLocalY = position.y;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;
export const FAR_BLD_SIL_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${GROUND_DISPLAY_GLSL}
${GRAIN_JITTER_GLSL}
varying float vDistM;
varying float vSlantM;
varying float vSide;
varying float vAxis;
varying vec2 vGroundRel;
varying vec2 vBldPos;
varying float vLocalY;
uniform float uDepthOnly;
uniform float uWinGlow;
uniform float uLampGlow;
uniform vec3 uHazeRadiance;
uniform float uBeta;
uniform float uFogExtKm;
uniform float uAngstrom;
uniform float uElevScale;
uniform float uExposure;
uniform float uSaturation;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uSunAltDeg;
uniform vec3 uSunRadiance;
uniform vec3 uSurfaceIrr;
uniform float uOvercast;
uniform float uFarCityInnerM;
uniform vec2 uFarCityFadeIn;
${SIL_FACE_GLSL}
void main() {
  float dSideX = clamp(dFdx(vSide), -0.5, 0.5);
  float dSideY = clamp(dFdy(vSide), -0.5, 0.5);
  if (vDistM < uFarCityInnerM || abs(vSide) > 0.92) discard;
  float sideSample = vSide;
  if (uGroundGrain > 0.5) {
    float silR = mix(0.15, 0.35, exp(-max(vDistM * 0.001 - 1.5, 0.0) / 4.5));
    vec2 dPx = bf_grainDeltaPx(silR, 1.0);
    sideSample = vSide + dSideX * dPx.x + dSideY * dPx.y;
  }
  // 투명한 바깥 날개(|sideSample| > 0.74)를 주·야간 모두 폐기해 깊이 버퍼가 뒤쪽 불빛·도로를 불필요하게 가리지 않게 합니다.
  if (abs(sideSample) > 0.74) discard;
  if (uDepthOnly > 0.5) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  float fade = smoothstep(uFarCityFadeIn.x, uFarCityFadeIn.y, vDistM) * (1.0 - smoothstep(${F_BLD_OUT0}, ${F_BLD_OUT1}, vDistM));
  float coreEdge = 1.0 - smoothstep(0.32, 0.74, abs(sideSample));
  float dKm = vDistM / 1000.0;
  float fogExcess = max(0.0, uBeta - 0.026);
  float effKm = dKm * (1.1 + fogExcess * 6.0);
  vec3 T = atm_aerialTransmittance(effKm, 0.0, uBeta, uAngstrom, uElevScale) * exp(-uFogExtKm * 0.35 * dKm);
  float KoschDead = smoothstep(0.005, 0.045, T.g);
  float hazeMix = clamp(1.0 - T.g * 0.96 * KoschDead, 0.0, 1.0);
  float nightPhase = smoothstep(3.0, -4.5, uSunAltDeg);

  // 3D 폴리곤 건물(BUILDING_FRAG / TERRAIN_LIT_OUT)과 동일한 태양 방향 직달광·그늘 하늘광 분리 셰이딩
  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
  float cloudT = clamp(1.0 - uOvercast, 0.05, 1.0);
  float sunUp = max(0.0, sin(uSunAltRad));
  vec3 directFlat = (uSunRadiance * sunUp) / 3.14159265;
  vec3 skyIrr = max(vec3(0.0), uSurfaceIrr - directFlat);
  vec2 viewToBld = normalize(vGroundRel + vec2(1e-5));
  vec2 faceFwd = -viewToBld;
  vec2 faceRight = vec2(-viewToBld.y, viewToBld.x);
  vec2 nHoriz = sil_faceNormal(sideSample / 0.74, vAxis, faceFwd, faceRight);
  float ndl = max(0.0, dot(vec3(nHoriz.x, 0.0, nHoriz.y), sun)) * cloudT;

  vec2 bSeed = fract(vBldPos * 0.0173) * 97.0;
  float bTone = fract(sin(dot(bSeed, vec2(127.1, 311.7))) * 43758.5453);
  float bWarm = fract(sin(dot(bSeed, vec2(269.5, 183.3))) * 43758.5453);
  vec3 bldAlb = mix(vec3(0.145, 0.142, 0.138), vec3(0.118, 0.124, 0.134), bWarm) * (0.88 + 0.24 * bTone);
  float hGrad = 0.74 + 0.30 * smoothstep(0.0, 32.0, vLocalY);
  vec3 coolSky = skyIrr * vec3(0.90, 0.96, 1.08) * 0.62;
  vec3 warmBounce = (skyIrr * 0.14 + directFlat * 0.08) * vec3(1.12, 0.98, 0.82);
  vec3 directLit = (uSunRadiance * ndl) / 3.14159265;
  vec3 daySurfRad = bldAlb * hGrad * (coolSky + warmBounce + directLit);
  float cosVS = clamp(dot(vec3(viewToBld.x, 0.0, viewToBld.y), sun), 0.0, 1.0);
  float rimEdge = smoothstep(0.30, 0.68, abs(sideSample));
  daySurfRad += bldAlb * (uSunRadiance * 0.025 + skyIrr * 0.18) * pow(cosVS, 2.2) * rimEdge * 0.65;

  vec3 daySurfSrgb = atm_display_ground(daySurfRad * uExposure, uSaturation, uSunAltDeg);
  vec3 hazeSrgb = atm_display(uHazeRadiance * 1.05, uSaturation, uSunAltDeg);
  vec3 daySrgb = mix(daySurfSrgb, hazeSrgb, hazeMix);
  // 볼륨 구름·땅 알갱이와 동일한 셀 격자 디더(stipple)를 실어 낮이나 안개 속에서 매끈한 회색 판으로 튀지 않게 합니다.
  float dNoise = bf_grainCellNoise(1.7);
  float stippleW = clamp(1.0 + dNoise * 0.14, 0.86, 1.14);
  float cityWarm = clamp(uWinGlow, 0.0, 1.0);
  vec3 nightSurfSrgb = mix(vec3(0.020, 0.021, 0.025), vec3(0.038, 0.032, 0.026), cityWarm * 0.70);
  vec3 nightHazeSrgb = mix(vec3(0.022, 0.023, 0.028), vec3(0.046, 0.038, 0.030), cityWarm * 0.80);
  vec3 nightSrgb = mix(nightSurfSrgb, nightHazeSrgb, hazeMix * 0.65);
  vec3 finalSrgb = mix(daySrgb, nightSrgb, nightPhase) * clamp(1.0 + dNoise * 0.05, 0.95, 1.05);
  // 헤이즈 때문에 건물을 투명하게 만들지 않고 실루엣은 그대로 존재하되(색만 헤이즈로 수렴), 코어 가장자리와 25~30km 경계만 페이드합니다.
  float baseAlpha = mix(0.88 * stippleW, 0.92 * clamp(1.0 + dNoise * 0.08, 0.92, 1.08), nightPhase);
  float alpha = clamp(baseAlpha, 0.0, 1.0) * coreEdge * fade;
  gl_FragColor = vec4(finalSrgb, alpha);
}
`;

/**
 * 원거리(900 m ~ 30 km) 건물 실루엣의 볼륨 MRT(LAYER_TERRAIN_LIT) 패스:
 * 근거리 3D 건물(TERRAIN_LIT_OUT) 및 지형(TerrainField)과 완전히 동일한 Bruneton GetSkyRadianceToPoint,
 * 경계층 연무(volEvalHaze), 3D 구름 그림자, ACESFilmic 톤매핑을 통과해 공기원근이 지형과 1:1로 일치합니다.
 */
export const FAR_BLD_SIL_LIT_FRAG = /* glsl */ `
precision highp float;
${FAR_CITY_ALB_GLSL}${TERRAIN_DIST_GLSL}
${LIT2_ENCODE_GLSL}
${GRAIN_JITTER_GLSL}
varying float vDistM;
varying float vSlantM;
varying float vSide;
varying float vAxis;
varying vec2 vGroundRel;
varying vec2 vBldPos;
varying float vLocalY;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform vec3  uSurfaceIrr;
uniform vec3  uSunRadiance;
uniform vec3  uMoonRadiance;
uniform float uOvercast;
uniform vec2  uCityDirXZ;
uniform float uWinRate;
uniform float uWinGlow;
uniform float uFarCityInnerM;
uniform vec2 uFarCityFadeIn;

layout(location = 1) out highp vec4 pc_fragColor1;
layout(location = 2) out highp vec4 pc_fragColor2;

${SIL_FACE_GLSL}
void main() {
  float dSideX = clamp(dFdx(vSide), -0.5, 0.5);
  float dSideY = clamp(dFdy(vSide), -0.5, 0.5);
  if (vDistM < uFarCityInnerM || vDistM > ${F_BLD_MAX} || abs(vSide) > 0.92) discard;
  float sideSample = vSide;
  if (uGroundGrain > 0.5) {
    float silR = mix(0.15, 0.35, exp(-max(vDistM * 0.001 - 1.5, 0.0) / 4.5));
    vec2 dPx = bf_grainDeltaPx(silR, 1.0);
    sideSample = vSide + dSideX * dPx.x + dSideY * dPx.y;
  }
  if (abs(sideSample) > 0.74) discard;
  vec2 viewToBld = normalize(vGroundRel + vec2(1e-5));
  vec2 faceFwd = -viewToBld;
  vec2 faceRight = vec2(-viewToBld.y, viewToBld.x);
  vec2 nXZ = sil_faceNormal(sideSample / 0.74, vAxis, faceFwd, faceRight);
  vec3 n = vec3(nXZ.x, 0.0, nXZ.y);

  float sunLum = dot(uSunRadiance, vec3(0.2126, 0.7152, 0.0722));
  float surfLum = dot(uSurfaceIrr, vec3(0.2126, 0.7152, 0.0722));
  float moonLum = dot(uMoonRadiance, vec3(0.2126, 0.7152, 0.0722));
  float moonShare = moonLum / max(max(sunLum, surfLum) + moonLum, 1e-6);

  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
  float ndl = max(0.0, dot(n, sun));
  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad), sin(uMoonAltRad), -cos(uMoonAltRad) * cos(uMoonAzRad));
  float moonAltFade = smoothstep(-0.02, 0.02, uMoonAltRad);
  float ndlMoon = max(0.0, dot(n, moon)) * moonAltFade;
  float litDirect = clamp(mix(ndl, ndlMoon, moonShare), 0.0, 1.0);

  vec2 bSeed = fract(vBldPos * 0.0173) * 97.0;
  float bTone = fract(sin(dot(bSeed, vec2(127.1, 311.7))) * 43758.5453);
  float bWarm = fract(sin(dot(bSeed, vec2(269.5, 183.3))) * 43758.5453);
  vec3 bldAlb = mix(FC_WALL_WARM, FC_WALL_COOL, bWarm) * (0.88 + 0.24 * bTone);
  float hGrad = 0.74 + 0.30 * smoothstep(0.0, 32.0, vLocalY);
  vec3 litAlb = bldAlb * hGrad;

  vec2 cDir = normalize(uCityDirXZ + vec2(1e-5));
  vec2 cPerp = vec2(-cDir.y, cDir.x);
  float wallAz = 0.80 + 0.44 * dot(nXZ, cDir) + 0.18 * dot(nXZ, cPerp);
  float rawWallHemi = clamp(0.62 * wallAz * hGrad, 0.36, 1.12);
  float skyHemi = rawWallHemi;
  float bldHeightCode = clamp(0.02 + 0.88 * clamp(vLocalY / 36.0, 0.0, 1.0), 0.02, 0.90);

  float fillGeo = clamp((dot(n, sun) + 0.6) / 1.6, 0.0, 1.0);
  float fillFlat = clamp((sin(uSunAltRad) + 0.6) / 1.6, 0.05, 1.0);
  float fill = ${TERRAIN_LOOK.cloudFill.toFixed(3)} * clamp(fillGeo / fillFlat, 0.0, 2.0);
  float nightW = smoothstep(0.035, -0.105, uSunAltRad);
  float bldSpatial = clamp(0.42 + 0.24 * clamp(wallAz - 0.5, 0.0, 0.9), 0.0, 1.0);
  fill = mix(fill, bldSpatial, nightW);

  gl_FragColor = vec4(sqrt(clamp(litAlb, 0.0, 1.0)), litDirect);
  pc_fragColor1 = lit2Encode(skyHemi, bldHeightCode, fill);
  vec4 bldDist = terrainDistEncode(vSlantM / 1000.0);
  bldDist.b = 0.4;
  float bldWinEmit = 0.0;
  if (uWinGlow > 0.001 && uWinRate > 0.0 && vLocalY >= 0.0) {
    float floorRow = floor(vLocalY / 4.2);
    float winCol = floor((sideSample + 0.74) / 0.49);
    vec3 wp3 = fract(vec3(winCol + 1.0, floorRow + 1.0, bSeed.x * 1.31 + bSeed.y * 2.17) * 0.1031);
    wp3 += dot(wp3, wp3.zyx + 31.32);
    float wHash = fract((wp3.x + wp3.y) * wp3.z);
    if (wHash < clamp(uWinRate, 0.0, 1.0)) {
      float fy = fract(vLocalY / 4.2);
      float floorMask = mix(smoothstep(0.14, 0.28, fy) * (1.0 - smoothstep(0.76, 0.90, fy)), 0.72, smoothstep(2200.0, 6500.0, vDistM));
      float wBright = 0.58 + 0.42 * fract(wHash * 37.3 + bTone * 13.1);
      float farFade = smoothstep(uFarCityFadeIn.x, uFarCityFadeIn.y, vDistM) * (1.0 - smoothstep(${F_BLD_OUT0}, ${F_BLD_OUT1}, vDistM));
      bldWinEmit = clamp(floorMask * wBright * uWinGlow * farFade, 0.0, 1.0);
    }
  }
  bldDist.a = bldWinEmit;
  pc_fragColor2 = bldDist;
}
`;

/**
 * 원거리(900 m ~ 30 km) 실루엣 건물 표면의 야간 층별 창문 가산 발광 패스:
 * 3D 건물의 windowMesh(farWinOut)와 동일하게 실루엣 메쉬(silGeo)를 재사용해,
 * 깊이 버퍼 가림을 100% 유지하면서 무아레 없는 안티앨리어싱 수평 층띠를 직접 그립니다.
 */
export const FAR_BLD_SIL_WINDOW_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${LIGHT_TINT_GLSL}
${GRAIN_JITTER_GLSL}
${LIGHT_HAZE_FRAG_GLSL}
${TERRAIN_DIST_OCCLUDE_GLSL}
varying float vDistM;
varying float vSlantM;
varying float vSide;
varying vec2 vBldPos;
varying float vLocalY;
uniform float uWinGlow;
uniform float uWinRate;
uniform float uEyeHeightM;
uniform float uBeta;
uniform float uFogExtKm;
uniform float uAngstrom;
uniform float uElevScale;
uniform float uFarCityInnerM;
uniform vec2 uFarCityFadeIn;

float farSilHash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

void main() {
  if (uWinGlow <= 0.001 || uWinRate <= 0.0 || vDistM < uFarCityInnerM || vDistM > ${F_BLD_MAX} || vLocalY < 1.5 || abs(vSide) > 0.92) discard;
  if (bf_isBehindTerrain(vSlantM, true)) discard;
  float eyeFade = 1.0 - smoothstep(1400.0, 1800.0, uEyeHeightM);
  if (eyeFade <= 0.001) discard;

  float dSideX = clamp(dFdx(vSide), -0.5, 0.5);
  float dSideY = clamp(dFdy(vSide), -0.5, 0.5);
  float sideSample = vSide;
  if (uGroundGrain > 0.5) {
    float silR = mix(0.15, 0.35, exp(-max(vDistM * 0.001 - 1.5, 0.0) / 4.5));
    vec2 dPx = bf_grainDeltaPx(silR, 1.0);
    sideSample = vSide + dSideX * dPx.x + dSideY * dPx.y;
  }
  if (abs(sideSample) > 0.74) discard;

  LightHazeAtten hz = lh_eval(vDistM * 0.001, 1.25, uBeta, uFogExtKm, uAngstrom, uElevScale);
  if (hz.alive <= 0.001) discard;

  vec2 bSeed = fract(vBldPos * 0.0173) * 97.0;
  float seedZ = bSeed.x * 1.31 + bSeed.y * 2.17;
  float bTempBias = (farSilHash13(vec3(bSeed, 79.3)) - 0.5) * 0.36;
  float bOcc = mix(0.38, 1.48, farSilHash13(vec3(bSeed, 11.3)));
  float effRate = clamp(uWinRate * bOcc, 0.0, 0.95);

  // 픽셀당 수직 미터(fwidth)에 맞춰 2단 밉 층띠를 보간해 모든 거리에서 무아레를 제거합니다.
  float pxVm = max(clamp(fwidth(vLocalY), 0.0, 64.0), 0.5);
  float bandLog = clamp(log2(max(1.0, pxVm * 0.65)), 0.0, 4.0);
  float bandLo = floor(bandLog);
  float bandFr = fract(bandLog);
  float h0 = 3.6 * exp2(bandLo);
  float h1 = h0 * 2.0;

  float idx0 = floor(vLocalY / h0);
  float fy0 = fract(vLocalY / h0);
  float prof0 = smoothstep(0.10, 0.28, fy0) * (1.0 - smoothstep(0.72, 0.90, fy0));
  prof0 = mix(prof0, 0.64, smoothstep(0.35, 0.85, pxVm / h0));
  float bRnd0 = farSilHash13(vec3(idx0 + 3.0, bSeed.x + bandLo * 13.7, bSeed.y * 1.13 + 7.0));
  float occ0 = step(bRnd0, effRate) * (0.55 + 0.45 * fract(bRnd0 * 23.7));

  float idx1 = floor(vLocalY / h1);
  float fy1 = fract(vLocalY / h1);
  float prof1 = smoothstep(0.10, 0.28, fy1) * (1.0 - smoothstep(0.72, 0.90, fy1));
  prof1 = mix(prof1, 0.64, smoothstep(0.35, 0.85, pxVm / h1));
  float bRnd1 = farSilHash13(vec3(idx1 + 3.0, bSeed.x + (bandLo + 1.0) * 13.7, bSeed.y * 1.13 + 7.0));
  float occ1 = step(bRnd1, effRate) * (0.55 + 0.45 * fract(bRnd1 * 23.7));

  // 가로 3열 창문 분할 + 실루엣 바깥 가장자리 부드러운 페이드
  float uNorm = (sideSample + 0.74) / 1.48;
  float colSpan = uNorm * 3.0;
  float colIdx = floor(colSpan);
  float colF = fract(colSpan);
  float colGap = mix(smoothstep(0.06, 0.18, colF) * (1.0 - smoothstep(0.82, 0.94, colF)), 0.82, smoothstep(2200.0, 7000.0, vDistM));
  float colRnd = farSilHash13(vec3(colIdx + 5.0, idx0 + 9.0, seedZ + 3.7));
  float colMod = mix(0.28, 1.35, colRnd) * colGap;
  float edgeMask = 1.0 - smoothstep(0.60, 0.74, abs(sideSample));

  float bandFill = mix(occ0 * prof0, occ1 * prof1, bandFr) * colMod * edgeMask * mix(1.0, 0.68, hz.hazeAmt);
  if (bandFill <= 0.001) discard;

  float tone0 = clamp(farSilHash13(vec3(idx0 + 19.0, colIdx * 3.1 + bSeed.x * 0.7, seedZ * 1.37 + 5.0)) * 0.68 + 0.16 + bTempBias, 0.0, 1.0);
  float tone1 = clamp(farSilHash13(vec3(idx1 + 19.0, colIdx * 3.1 + bSeed.x * 0.7, seedZ * 1.37 + 11.0)) * 0.68 + 0.16 + bTempBias, 0.0, 1.0);
  float farTone = mix(tone0, tone1, bandFr);

  vec3 winCol = lh_lightTint(farTone) * bandFill * (hz.Tdirect + hz.Tscatter * 0.34) * lh_toneLuminance(farTone);
  float farFade = smoothstep(uFarCityFadeIn.x, uFarCityFadeIn.y, vDistM) * (1.0 - smoothstep(${F_BLD_OUT0}, ${F_BLD_OUT1}, vDistM));
  float midMatch = mix(1.35, 1.05, smoothstep(1200.0, 6500.0, vDistM));
  float lum = uWinGlow * midMatch * 1.25 * eyeFade * farFade * lh_distFalloff(vDistM);
  float gLum = uGroundGrain > 0.5 ? clamp(1.0 + bf_grainCellNoise(0.7) * 0.05, 0.95, 1.05) : 1.0;
  gl_FragColor = vec4(winCol * lum * gLum, 1.0);
}
`;

/**
 * 원거리(900 m ~ 25 km) 직선 건물(silGeo) 재사용 그림자 투영 패스:
 * 새 지오메트리 없이 기존 실루엣 쿼드의 상단 정점(position.y)만 광원 반대 수평 방향으로
 * DEM 경사면 보정 투영(y / tan(alt))하고, LAYER_TERRAIN_LIT MRT 의 Attachment 0 알파(litDirect)만
 * CustomBlending(dstA *= 1 - shadow)으로 감쇠해 하늘 확산광·구름 그림자·Bruneton 공기원근이 지형과 1:1로 유지됩니다.
 */
export const FAR_BLD_SHADOW_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + SIL_SIDE_VERT_GLSL + BF_DETAIL_OCC_VERT_GLSL + /* glsl */ `
attribute float aSide;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform vec3  uSunRadiance;
uniform vec3  uSurfaceIrr;
uniform vec3  uMoonRadiance;
uniform float uOvercast;
uniform float uFarCityInnerM;
varying float vSide;
varying float vShLen;
varying float vShadowVis;
void main() {
  vec2 g0 = vec2(position.x, position.z) - uBldEyeOffset;
  float d0 = max(length(g0), 0.1);
  if (d0 < uFarCityInnerM || d0 > ${F_BLD_OUT0} || bf_hasDetailBuildingAt(vec2(position.x, position.z))) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vDistM = 0.0; vSide = 0.0; vShLen = 0.0; vShadowVis = 0.0;
    return;
  }

  // 태양/달 중 실제 물리 복사휘도가 우세한 직달 광원 선택 (문턱 분기 없이 연속 복사휘도 비율로 가중)
  float sunLum = dot(uSunRadiance, vec3(0.2126, 0.7152, 0.0722));
  float surfLum = dot(uSurfaceIrr, vec3(0.2126, 0.7152, 0.0722));
  float moonLum = dot(uMoonRadiance, vec3(0.2126, 0.7152, 0.0722));
  float moonShare = moonLum / max(max(sunLum, surfLum) + moonLum, 1e-6);
  bool useMoon = moonLum > sunLum;
  float lightAz = useMoon ? uMoonAzRad : uSunAzRad;
  float lightAlt = useMoon ? uMoonAltRad : uSunAltRad;
  float directShare = useMoon ? moonShare : (1.0 - moonShare);

  float altFade = smoothstep(0.002, 0.045, lightAlt);
  float shadowVis = altFade * smoothstep(0.05, 0.35, directShare);
  if (shadowVis <= 0.005) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vDistM = 0.0; vSide = 0.0; vShLen = 0.0; vShadowVis = 0.0;
    return;
  }

  // 광원 반대 수평 방향(동, 남) 및 수직 폭 축
  vec2 shDir = vec2(-sin(lightAz), cos(lightAz));
  vec2 shPerp = vec2(-shDir.y, shDir.x);

  float y = max(position.y, 0.0);
  float tanAlt = max(tan(clamp(lightAlt, 0.004, 1.54)), 0.045);
  float shLen = 0.0;
  if (y > 0.1) {
    float flatLen = min(y / tanAlt, 220.0);
    float h0 = bf_groundElev(g0);
    float hEst = bf_groundElev(g0 + shDir * flatLen);
    // 1-step DEM 경사면 보정: 오르막에서는 그림자가 짧아지고 내리막에서는 길어짐
    shLen = clamp((y - (hEst - h0)) / tanAlt, 0.0, 240.0);
  }

  float sideSign = aSide < 0.0 ? -1.0 : 1.0;
  float halfW = sil_halfWidthM(aSide);
  vec2 g = g0 + shDir * shLen + shPerp * (sideSign * halfW * 0.78);
  float d = max(length(g), 0.1);
  // 지형(r)보다 앞(-0.025), 원거리 건물 실루엣(-0.08)보다 뒤에 배치해 자기 건물이나 앞산을 덮지 않음
  float r = bf_ringRadius(d) - 0.025;
  float h = bf_groundElev(g) + 0.12;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);

  vDistM = d;
  vSide = sideSign;
  vShLen = shLen;
  vShadowVis = shadowVis;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const FAR_BLD_SHADOW_LIT_FRAG = /* glsl */ `
precision highp float;
varying float vDistM;
varying float vSide;
varying float vShLen;
varying float vShadowVis;
uniform float uFarCityInnerM;
uniform vec2 uFarCityFadeIn;

layout(location = 1) out highp vec4 pc_fragColor1;
layout(location = 2) out highp vec4 pc_fragColor2;

void main() {
  if (vDistM < uFarCityInnerM || vDistM > ${F_BLD_OUT0} || vShadowVis <= 0.005) discard;
  float edgeSoft = 1.0 - smoothstep(0.55, 1.0, abs(vSide));
  if (edgeSoft <= 0.005) discard;
  float distFade = smoothstep(uFarCityFadeIn.x, uFarCityFadeIn.y, vDistM) * (1.0 - smoothstep(18000.0, 25000.0, vDistM));
  float penumbraFade = exp(-vShLen / 190.0);
  float shadow = clamp(0.82 * vShadowVis * edgeSoft * distFade * penumbraFade, 0.0, 0.85);
  if (shadow <= 0.005) discard;
  // CustomBlending: RGB = dst (알베도·lit1·lit2 완전 보존), A = dstA * (1 - srcA) (직달광 litDirect 만 연속 감쇠)
  gl_FragColor = vec4(0.0, 0.0, 0.0, shadow);
  pc_fragColor1 = vec4(0.0);
  pc_fragColor2 = vec4(0.0);
}
`;

/**
 * 2026-12-04 먼 도시(24~330 km) 불빛 점 — 건물 자료가 닿지 않는 곳을 밤 불빛 지도(cityLightPoints.ts)로 채웁니다.
 * 고도는 모르므로 position.y(해수면 위 m)를 쓰고, 지구 곡률로 눈에 닿는 거리(√(2R·눈)+√(2R·점))를 넘으면 지웁니다.
 * 깊이 반경은 30 km 건물 반경(470)보다 살짝 뒤(471)라 가까운 땅·산이 가립니다. 지구 곡률 가림은 정점에서, 소광은 조각에서.
 * 밝기는 지역 빛지도 배율(uWinGlow)을 쓰지 않고 밤 정도(uCityGlow)만 씁니다 — 시골에서 멀리 보이는 도시가 어두워지면 안 됩니다.
 */
export const CITY_LIGHT_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + LIGHT_HAZE_VERT_GLSL + /* glsl */ `
attribute vec2 aLightSeed;
attribute float aAmp, aSize, aMid;
uniform float uLampPx, uWinRate, uCityGlow, uCityPatchValid, uBeta, uFogExtKm, uGroundGrain, uGroundGrainCell;
uniform vec2 uFarCityFadeIn;
varying float vTone, vAmp, vDistGain, vOrigPx, vDrawPx, vHazeSpread, vPxAreaScale;
void main() {
  vec2 g = vec2(position.x, position.z) - uBldEyeOffset;
  float d = max(length(g), 0.1);
  float keep = clamp(0.30 + 0.70 * uWinRate / 0.46, 0.0, 1.0);
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  bool hasDem = uDemValid > 0.5 || uDemFarValid > 0.5;
  float gElev = aMid > 0.5 ? bf_groundElev(g) : 0.0;
  float seaCut = (aMid > 0.5 && hasDem && gElev < 0.4 && d > 6000.0) ? 0.0 : 1.0;
  float mtn = 1.0;
  if (aMid > 0.5 && hasDem) {
    float st = clamp(d * 0.02, 120.0, 600.0);
    float e1 = bf_groundElev(g + vec2(st, 0.0)), e2 = bf_groundElev(g - vec2(st, 0.0));
    float e3 = bf_groundElev(g + vec2(0.0, st)), e4 = bf_groundElev(g - vec2(0.0, st));
    float slope = max(max(abs(e1 - gElev), abs(e2 - gElev)), max(abs(e3 - gElev), abs(e4 - gElev))) / st;
    float s3 = st * 3.0;
    float ring = 0.25 * (bf_groundElev(g + vec2(s3, 0.0)) + bf_groundElev(g - vec2(s3, 0.0)) + bf_groundElev(g + vec2(0.0, s3)) + bf_groundElev(g - vec2(0.0, s3)));
    float rise = gElev - ring;
    mtn = (1.0 - smoothstep(0.12, 0.3, slope)) * (1.0 - smoothstep(25.0, 80.0, rise));
  }
  float h = position.y + gElev;
  float dHor = sqrt(2.0 * GP_R_EARTH * max(eyeElevM, 0.0)) + sqrt(2.0 * GP_R_EARTH * max(h, 0.0));
  float vis = (1.0 - smoothstep(0.96 * dHor, 1.02 * dHor, d)) * seaCut * mtn;
  float nearIn = mix(smoothstep(48000.0, 56000.0, d),
                     smoothstep(uFarCityFadeIn.x, uFarCityFadeIn.y, d) * (1.0 - smoothstep(12000.0, 15500.0, d)), aMid);
  float patchActive = step(0.5, uCityPatchValid) * aMid * smoothstep(1400.0, 3200.0, d);
  if (uCityGlow <= 0.001 || aLightSeed.x >= keep || vis <= 0.002 || nearIn <= 0.002 || patchActive > 0.995) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vSlantM = 0.0;
    vOrigPx = 1.0; vDrawPx = 0.0; vHazeSpread = 1.0; vPxAreaScale = 1.0;
    return;
  }
  // 불빛 지도(땅)가 같은 구간을 고르게 그리므로 틈 메우기 점은 물러남 — 남기면 건물 자료가 끝나는 14 km 바로 바깥에만 큰 점이 한 줄로 섬.
  float midPatchAmp = 1.0 - patchActive;
  // 원거리(52km~) 불빛은 FarHorizonField 능선 밴드(474/476/478) 뒤(475/477/479)에 놓아 산맥에 정상 가려지게 합니다.
  float farR = d < 52000.0 ? 471.0 : (d < 115000.0 ? 475.0 : (d < 215000.0 ? 477.0 : 479.0));
  float r = aMid > 0.5 ? bf_ringRadius(d) - 0.10 : farR;
  vec3 p = gp_project(g, h, eyeElevM, r);
  vDistM = d; vTone = aLightSeed.y; vAmp = aAmp * vis * nearIn * midPatchAmp;
  float dzM = h - eyeElevM - gp_drop(d);
  vSlantM = sqrt(d * d + dzM * dzM);
  gl_Position = projectionMatrix * viewMatrix * (modelMatrix * vec4(p, 1.0));
  float zoomScale = clamp(projectionMatrix[1][1] / 1.73205, 0.28, 3.0);
  float zoomMaxBoost = clamp(sqrt(max(1.0, zoomScale)), 1.0, 1.85);
  float szRaw = uLampPx * aSize * zoomScale;
  float minPx = 1.4 * uLampPx;
  float maxPx = 9.0 * uLampPx * zoomMaxBoost;
  float basePx = clamp(szRaw, minPx, maxPx);
  float origPx = min(basePx * lh_hazeSpread(d * 0.001, 1.25, uBeta, uFogExtKm, 2.5), 18.0 * uLampPx * zoomMaxBoost);
  float padPx = uGroundGrain > 0.5 ? min(uGroundGrainCell * 0.5, origPx * 0.35 + uGroundGrainCell * 0.25) : 0.0;
  gl_PointSize = origPx + padPx;
  vOrigPx = origPx; vDrawPx = gl_PointSize;
  vHazeSpread = origPx / max(basePx, 0.001);
  vPxAreaScale = pow(max(1e-4, min(1.0, szRaw / max(basePx, 0.001))), 1.25);
  vDistGain = lh_distFalloff(d);
}
`;
export const CITY_LIGHT_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${LIGHT_TINT_GLSL}
${GRAIN_JITTER_GLSL}
${LIGHT_HAZE_FRAG_GLSL}
${TERRAIN_DIST_OCCLUDE_GLSL}
varying float vDistM, vSlantM, vTone, vAmp, vDistGain, vOrigPx, vDrawPx, vHazeSpread, vPxAreaScale;
uniform float uCityGlow, uBeta, uFogExtKm, uAngstrom, uElevScale;
void main() {
  if (uCityGlow <= 0.001 || vAmp <= 0.002) discard;
  if (bf_isBehindTerrain(vSlantM, false)) discard;
  vec2 q = (gl_PointCoord - 0.5) * (2.0 * vDrawPx / max(vOrigPx, 1.0));
  if (uGroundGrain > 0.5) {
    float distR = mix(0.32, 0.72, exp(-max(vDistM * 0.001 - 1.5, 0.0) / 8.0));
    float szR = distR * (0.40 + 0.60 * smoothstep(2.0, 7.0, vOrigPx));
    vec2 dPx = bf_grainDeltaPx(szR, 4.0);
    q += vec2(dPx.x, -dPx.y) * (2.0 / max(vOrigPx, 1.0));
  }
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  LightHazeAtten hz = lh_eval(vDistM * 0.001, 1.25, uBeta, uFogExtKm, uAngstrom, uElevScale);
  if (hz.alive <= 0.001) discard;
  float r2Core = r2 * vHazeSpread * vHazeSpread;
  float directI = exp(-r2Core * mix(14.0, 4.8, hz.hazeAmt)) * mix(1.0, 0.45, hz.hazeAmt) + exp(-r2Core * mix(4.0, 1.4, hz.hazeAmt)) * (0.38 + 0.32 * hz.hazeAmt);
  float scHalo = lh_scatterProfile(r2, vHazeSpread) * 0.32;
  vec3 Tsum = directI * hz.Tdirect + scHalo * hz.Tscatter;
  if (dot(Tsum, vec3(1.0)) <= 0.001) discard;
  float gLum = uGroundGrain > 0.5 ? clamp(1.0 + bf_grainCellNoise(4.7) * 0.16, 0.84, 1.16) : 1.0;
  gl_FragColor = vec4(lh_lightTint(vTone) * Tsum * lh_toneLuminance(vTone) * clamp(vAmp, 0.0, 2.0) * vDistGain * vPxAreaScale * uCityGlow * gLum, 1.0);
}
`;

/** 근·중거리(400 m 이내) 3D 가로등 · 교차로 신호등 · 가로수/공원나무 + 중·원거리(140 m ~ 3.45 km) 3면 별형 숲 군락 공용 정점 셰이더. */
export const LAMP_3D_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + /* glsl */ `
attribute vec2 aLampXZ;
attribute vec2 aLampDir;
attribute float aPart;
uniform float uSnowLineM;
varying float vPart;
varying float vLocalY;
varying float vPropSeed;
varying float vSigPhase;
varying vec2  vCardUV;
void main() {
  vec2 gCenter = aLampXZ - uUrbanEyeOffset;
  float dCenter = length(gCenter);
  bool isClump = aPart > 6.5;
  bool isNearTree = aPart > 1.5 && aPart < 3.9;
  float scaleFade = 1.0;
  if (isClump) {
    if (dCenter < 140.0 || dCenter > 3450.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    scaleFade = smoothstep(140.0, 250.0, dCenter) * (1.0 - smoothstep(2850.0, 3450.0, dCenter));
  } else {
    if (dCenter > 400.0 || dCenter < 0.4) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    scaleFade = 1.0 - smoothstep(300.0, 400.0, dCenter);
  }
  float propSeed = fract(sin(dot(aLampXZ, vec2(12.9898, 78.233))) * 43758.5453);
  float groundElevM = bf_groundElev(gCenter);

  // 고산 수목한계선(treelineM) 밀도 감쇠·왜성화(Krummholz) 및 급경사 암벽 자동 배제
  float alpineScale = 1.0;
  if (isClump || isNearTree) {
    float treelineM = clamp(uSnowLineM - 350.0, 950.0, 2600.0);
    float eX = bf_groundElev(gCenter + vec2(14.0, 0.0));
    float eZ = bf_groundElev(gCenter + vec2(0.0, 14.0));
    float localSlope = length(vec2(eX - groundElevM, eZ - groundElevM)) / 14.0;
    // 근거리 3D 나무는 평지 고산 도시 가로수를 보존하기 위해 산사면(slope > 0.14) 또는 수목한계선 이상에서만 솎아냄
    float applyAlpine = isClump ? 1.0 : max(smoothstep(0.12, 0.22, localSlope), step(treelineM, groundElevM));
    float alpineKeep = mix(1.0, 1.0 - smoothstep(treelineM - 320.0, treelineM + 80.0, groundElevM), applyAlpine);
    float cliffKeep = 1.0 - smoothstep(0.68, 1.05, localSlope);
    float keepProb = alpineKeep * cliffKeep;
    float cullRnd = fract(propSeed * 17.31 + 0.13);
    if (cullRnd > keepProb) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    alpineScale = mix(1.0, mix(1.0, 0.42, smoothstep(treelineM - 420.0, treelineM + 60.0, groundElevM)), applyAlpine);
  }

  float dirLen = length(aLampDir);
  float instScale = (dirLen > 0.1 ? dirLen : 1.0) * alpineScale;
  vec2 fDir = dirLen > 0.1 ? (aLampDir / dirLen) : vec2(1.0, 0.0);
  vec2 rDir = vec2(-fDir.y, fDir.x);
  vec3 localPos = position * (scaleFade * instScale);
  vec2 worldXZ = localPos.x * fDir + localPos.z * rDir;
  vec2 g = gCenter + worldXZ;
  float baseElevM = ${deckElev('gCenter', 'uUrbanEyeOffset')};
  float d = max(length(g), 0.1);
  float r = bf_ringRadius(d)${DECK_PULL};
  // 급경사 산사면에서도 카드 하단이 공중에 뜨지 않도록 스케일에 비례해 뿌리를 깊이 묻습니다.
  float sink = isClump ? 5.0 * instScale : 0.0;
  float h = baseElevM + localPos.y - sink;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  vDistM = d;
  float dzM = h - eyeElevM - gp_drop(d);
  vSlantM = sqrt(d * d + dzM * dzM);
  vPart = aPart;
  vLocalY = position.y;
  vPropSeed = propSeed;
  vSigPhase = abs(fDir.x) > abs(fDir.y) ? 1.0 : 0.0;
  vCardUV = isClump
    ? vec2(dot(position.xz, vec2(normal.z, -normal.x)) / 19.0, position.y / 24.0)
    : vec2(0.0);
  vNormalW = normalize(vec3(
    normal.x * fDir.x + normal.z * rDir.x,
    normal.y,
    normal.x * fDir.y + normal.z * rDir.y
  ));
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

/** 중·원거리 숲 군락 다수종(11종) 실루엣 · 잎무리 디테일 · 지형 톤 매칭 알베도 공용 GLSL 조각 */
const FOREST_CLUMP_SHAPE_GLSL = /* glsl */ `
float clumpPuff(vec2 uv, vec2 c, vec2 rad, float phase) {
  vec2 d = (uv - c) / rad;
  float ang = atan(d.y, d.x);
  float wobble = 1.0 + 0.085 * sin(ang * 7.0 + phase) + 0.055 * cos(ang * 13.0 - phase * 1.7);
  return length(d) / wobble;
}

float clumpDapple(vec2 uv, float ph) {
  float n1 = sin(uv.x * 16.0 + ph) * cos(uv.y * 15.0 - ph * 0.7);
  float n2 = sin((uv.x * 29.0 - uv.y * 23.0) + ph * 1.9);
  float n3 = cos((uv.x * 43.0 + uv.y * 37.0) - ph * 1.3);
  return clamp(0.5 + 0.24 * n1 + 0.16 * n2 + 0.10 * n3, 0.0, 1.0);
}

bool evalForestClumpShape(float part, float u, float v, float seed) {
  if (v < 0.0 || v > 1.0 || abs(u) > 1.0) return false;
  float ph = seed * 19.7;
  float variant = fract(seed * 13.73 + 0.31);
  // 하단 0~0.26 영역은 촘촘한 숲 바닥 스커트로 채워 경사면 틈새를 가립니다.
  float skirt = clumpPuff(vec2(u, v), vec2(0.0, 0.16), vec2(0.92, 0.24), ph + 6.1);

  if (part > 7.12 && part < 7.38) {
    // 7.25 상록 침엽·소나무 버킷 (3종 실루엣)
    if (variant < 0.44) {
      // ① 삼나무·전나무형: 5개의 뾰족한 톱니 침엽 첨탑
      float s0 = 1.0 + 0.11 * sin(v * 30.0 + ph);
      float s1 = 1.0 + 0.11 * sin(v * 26.0 + ph * 1.3 + 1.9);
      float s2 = 1.0 + 0.11 * sin(v * 28.0 + ph * 0.8 + 3.7);
      float s3 = 1.0 + 0.10 * sin(v * 24.0 + ph * 1.5 + 5.1);
      float s4 = 1.0 + 0.10 * sin(v * 25.0 + ph * 1.1 + 2.4);
      float w0 = max(0.0, (0.98 - v) * 0.50) * s0;
      float w1 = max(0.0, (0.86 - v) * 0.48) * s1;
      float w2 = max(0.0, (0.89 - v) * 0.48) * s2;
      float w3 = max(0.0, (0.72 - v) * 0.44) * s3;
      float w4 = max(0.0, (0.75 - v) * 0.44) * s4;
      return skirt < 1.0
        || (abs(u - 0.02 * sin(ph)) < w0)
        || (abs(u + 0.34) < w1)
        || (abs(u - 0.32) < w2)
        || (abs(u + 0.66) < w3)
        || (abs(u - 0.64) < w4);
    } else if (variant < 0.78) {
      // ② 해송·적송 소나무형: 납작하고 수평으로 층진 우산형 수관 패드
      float p0 = clumpPuff(vec2(u, v), vec2(0.04 * sin(ph), 0.78), vec2(0.56, 0.17), ph);
      float p1 = clumpPuff(vec2(u, v), vec2(-0.46, 0.58), vec2(0.46, 0.16), ph + 2.1);
      float p2 = clumpPuff(vec2(u, v), vec2(0.44, 0.62), vec2(0.48, 0.16), ph + 4.3);
      float p3 = clumpPuff(vec2(u, v), vec2(-0.18, 0.40), vec2(0.54, 0.18), ph + 1.4);
      float p4 = clumpPuff(vec2(u, v), vec2(0.32, 0.36), vec2(0.48, 0.18), ph + 3.6);
      bool trunks = (abs(u) < 0.045 && v < 0.74) || (abs(u + 0.42) < 0.038 && v < 0.54) || (abs(u - 0.40) < 0.038 && v < 0.58);
      return trunks || min(skirt, min(min(p0, p1), min(p2, min(p3, p4)))) < 1.0;
    } else {
      // ③ 편백·가문비 밀집 원뿔형: 굵고 낮게 겹친 4개의 둥근 원뿔
      float c0 = clumpPuff(vec2(u, v), vec2(0.0, 0.52), vec2(0.38, 0.42), ph + 0.7);
      float c1 = clumpPuff(vec2(u, v), vec2(-0.48, 0.42), vec2(0.34, 0.36), ph + 2.9);
      float c2 = clumpPuff(vec2(u, v), vec2(0.46, 0.45), vec2(0.35, 0.38), ph + 4.5);
      float c3 = clumpPuff(vec2(u, v), vec2(0.08 * cos(ph), 0.72), vec2(0.24, 0.24), ph + 1.8);
      return min(skirt, min(min(c0, c1), min(c2, c3))) < 1.0;
    }
  }

  if (part > 7.62) {
    // 7.75 지중해·건조 버킷 (3종 실루엣)
    if (variant < 0.45) {
      // ① 슬림 사이프러스 5그루
      float m0 = clumpPuff(vec2(u, v), vec2(0.0, 0.54), vec2(0.22, 0.44), ph);
      float m1 = clumpPuff(vec2(u, v), vec2(-0.38, 0.46), vec2(0.20, 0.38), ph + 2.3);
      float m2 = clumpPuff(vec2(u, v), vec2(0.36, 0.48), vec2(0.20, 0.40), ph + 4.7);
      float m3 = clumpPuff(vec2(u, v), vec2(-0.68, 0.34), vec2(0.18, 0.28), ph + 1.1);
      float m4 = clumpPuff(vec2(u, v), vec2(0.66, 0.36), vec2(0.18, 0.30), ph + 3.5);
      return min(skirt, min(min(m0, m1), min(m2, min(m3, m4)))) < 1.0;
    } else if (variant < 0.80) {
      // ② 올리브·코르크참나무: 낮고 넓은 은록 수관
      float m0 = clumpPuff(vec2(u, v), vec2(0.0, 0.48), vec2(0.56, 0.26), ph);
      float m1 = clumpPuff(vec2(u, v), vec2(-0.52, 0.38), vec2(0.42, 0.24), ph + 2.5);
      float m2 = clumpPuff(vec2(u, v), vec2(0.50, 0.40), vec2(0.42, 0.24), ph + 4.1);
      return min(skirt, min(m0, min(m1, m2))) < 1.0;
    } else {
      // ③ 건조지 관목·오아시스 수목
      float m0 = clumpPuff(vec2(u, v), vec2(0.0, 0.62), vec2(0.32, 0.24), ph);
      float m1 = clumpPuff(vec2(u, v), vec2(-0.44, 0.28), vec2(0.44, 0.20), ph + 1.7);
      float m2 = clumpPuff(vec2(u, v), vec2(0.46, 0.30), vec2(0.42, 0.20), ph + 3.9);
      return min(skirt, min(m0, min(m1, m2))) < 1.0;
    }
  }

  if (part > 7.38) {
    // 7.50 열대 버킷 (2종 실루엣)
    if (variant < 0.56) {
      // ① 열대 우림 우산 거목: 넓고 웅장한 상층 캐노피
      float m0 = clumpPuff(vec2(u, v), vec2(0.0, 0.72), vec2(0.68, 0.26), ph);
      float m1 = clumpPuff(vec2(u, v), vec2(-0.52, 0.50), vec2(0.46, 0.28), ph + 2.2);
      float m2 = clumpPuff(vec2(u, v), vec2(0.50, 0.52), vec2(0.46, 0.28), ph + 4.4);
      return min(skirt, min(m0, min(m1, m2))) < 1.0;
    } else {
      // ② 열대 야자수 군락: 부채꼴·아치형 잎줄기 실루엣
      vec2 p0 = vec2(u, v - 0.72);
      float a0 = atan(p0.y, p0.x);
      float r0 = length(p0);
      float frond0 = 0.34 + 0.14 * cos(a0 * 6.0 + ph) * smoothstep(-0.8, 0.6, sin(a0));
      vec2 p1 = vec2(u + 0.46, v - 0.58);
      float a1 = atan(p1.y, p1.x);
      float frond1 = 0.28 + 0.12 * cos(a1 * 6.0 + ph + 1.9);
      vec2 p2 = vec2(u - 0.44, v - 0.62);
      float a2 = atan(p2.y, p2.x);
      float frond2 = 0.28 + 0.12 * cos(a2 * 6.0 + ph + 3.7);
      bool stems = (abs(u - 0.03 * sin(v * 3.0)) < 0.036 && v < 0.74)
                || (abs(u + 0.46 + 0.03 * sin(v * 3.0)) < 0.032 && v < 0.60)
                || (abs(u - 0.44 - 0.03 * sin(v * 3.0)) < 0.032 && v < 0.64);
      return skirt < 1.0 || stems || r0 < frond0 || length(p1) < frond1 || length(p2) < frond2;
    }
  }

  // 7.00 온대 활엽·혼합 버킷 (3종 실루엣)
  if (variant < 0.36) {
    // ① 넓은 돔형 활엽수(느티·참나무)
    float m0 = clumpPuff(vec2(u, v), vec2(0.0, 0.64), vec2(0.46, 0.35), ph);
    float m1 = clumpPuff(vec2(u, v), vec2(-0.46, 0.52), vec2(0.42, 0.34), ph + 1.9);
    float m2 = clumpPuff(vec2(u, v), vec2(0.44, 0.54), vec2(0.42, 0.35), ph + 3.7);
    float m3 = clumpPuff(vec2(u, v), vec2(-0.70, 0.36), vec2(0.34, 0.28), ph + 5.1);
    float m4 = clumpPuff(vec2(u, v), vec2(0.68, 0.38), vec2(0.34, 0.29), ph + 2.8);
    return min(skirt, min(min(m0, m1), min(m2, min(m3, m4)))) < 1.0;
  } else if (variant < 0.72) {
    // ② 활엽+침엽 혼효림: 둥근 활엽 3덩어리 + 뾰족한 침엽 2첨탑이 한 카드에 공존
    float m0 = clumpPuff(vec2(u, v), vec2(-0.42, 0.54), vec2(0.42, 0.34), ph + 1.2);
    float m1 = clumpPuff(vec2(u, v), vec2(0.48, 0.48), vec2(0.40, 0.32), ph + 3.4);
    float m2 = clumpPuff(vec2(u, v), vec2(0.04, 0.38), vec2(0.48, 0.28), ph + 5.1);
    float s0 = 1.0 + 0.11 * sin(v * 28.0 + ph);
    float s1 = 1.0 + 0.11 * sin(v * 25.0 + ph * 1.2 + 2.3);
    float sp0 = max(0.0, (0.96 - v) * 0.40) * s0;
    float sp1 = max(0.0, (0.84 - v) * 0.36) * s1;
    return min(skirt, min(m0, min(m1, m2))) < 1.0 || abs(u - 0.12) < sp0 || abs(u + 0.62) < sp1;
  } else {
    // ③ 높게 퍼진 우산형 활엽/벚나무·단풍나무
    float m0 = clumpPuff(vec2(u, v), vec2(0.0, 0.70), vec2(0.62, 0.28), ph);
    float m1 = clumpPuff(vec2(u, v), vec2(-0.54, 0.56), vec2(0.38, 0.26), ph + 2.4);
    float m2 = clumpPuff(vec2(u, v), vec2(0.54, 0.58), vec2(0.38, 0.26), ph + 4.6);
    float m3 = clumpPuff(vec2(u, v), vec2(0.0, 0.42), vec2(0.46, 0.24), ph + 1.1);
    return min(skirt, min(min(m0, m1), min(m2, m3))) < 1.0;
  }
}

vec3 evalForestClumpAlbedo(float part, float u, float v, float ny, float seed, float seasonPhase, float tempFactor, float snowCover) {
  float ph = seed * 19.7;
  float dap = clumpDapple(vec2(u, v), ph);
  float seed2 = fract(seed * 7.31 + 0.17);
  // TerrainFieldFrag3.ts 산림 선형 알베도(0.022~0.048)와 1:1 톤을 맞추되 개체·잎무리 변주를 더해 단색 판 느낌 제거
  vec3 leafAlb;
  if (part < 7.12) {
    leafAlb = mix(vec3(0.024, 0.046, 0.019), vec3(0.042, 0.068, 0.024), seed);
    float tempW = clamp(tempFactor, 0.0, 1.0);
    float springW = sin(clamp((seasonPhase - 0.12) / 0.26, 0.0, 1.0) * 3.14159265) * tempW;
    float autumnW = sin(clamp((seasonPhase - 0.62) / 0.26, 0.0, 1.0) * 3.14159265) * tempW;
    float winterW = (1.0 - smoothstep(0.04, 0.20, seasonPhase) * (1.0 - smoothstep(0.84, 0.98, seasonPhase))) * tempW;
    vec3 springCol = seed > 0.88 ? vec3(0.16, 0.10, 0.11) : vec3(0.046, 0.072, 0.021);
    leafAlb = mix(leafAlb, springCol, springW * (seed > 0.88 ? 0.58 : 0.45));
    vec3 autumnCol = seed < 0.55 ? vec3(0.092, 0.062, 0.017) : vec3(0.082, 0.036, 0.015);
    leafAlb = mix(leafAlb, autumnCol, autumnW * (0.45 + 0.55 * seed2));
    // 겨울 휴면기: 회갈·마른 나뭇가지 톤으로 눌러 여름 녹색 잔류를 제거
    vec3 winterCol = mix(vec3(0.030, 0.027, 0.022), vec3(0.042, 0.036, 0.028), seed2);
    leafAlb = mix(leafAlb, winterCol, winterW * 0.88);
  } else if (part < 7.38) {
    leafAlb = mix(vec3(0.017, 0.034, 0.020), vec3(0.030, 0.050, 0.024), seed);
    float tempW = clamp(tempFactor, 0.0, 1.0);
    float winterW = (1.0 - smoothstep(0.04, 0.20, seasonPhase) * (1.0 - smoothstep(0.84, 0.98, seasonPhase))) * tempW;
    leafAlb = mix(leafAlb, vec3(0.022, 0.029, 0.022), winterW * 0.35);
  } else if (part < 7.62) {
    leafAlb = mix(vec3(0.016, 0.044, 0.017), vec3(0.032, 0.066, 0.022), seed);
  } else {
    leafAlb = mix(vec3(0.026, 0.040, 0.024), vec3(0.046, 0.056, 0.032), seed);
  }
  // 수관 윗부분(따뜻한 양지 잎) vs 아래·안쪽 틈새(차갑고 깊은 그늘) 색조·명암 변주
  float crownTop = smoothstep(0.18, 0.88, v);
  float crownAO = mix(0.56, 1.12, crownTop) * mix(0.76, 1.24, dap);
  vec3 tintGrad = mix(vec3(0.84, 0.94, 1.08), vec3(1.14, 1.06, 0.86), crownTop * 0.65 + dap * 0.35);
  leafAlb *= crownAO * tintGrad;
  if (snowCover > 0.01 && part < 7.45) {
    float snowW = smoothstep(0.28, 0.78, ny + (dap - 0.5) * 0.25) * clamp(snowCover, 0.0, 1.0) * 0.72;
    leafAlb = mix(leafAlb, vec3(0.36, 0.40, 0.46), snowW);
  }
  return leafAlb;
}
`;

/**
 * 중·원거리(140 m ~ 3.45 km) 숲 군락의 볼륨 MRT(LAYER_TERRAIN_LIT) 패스:
 * 지형(TerrainField)·원거리 건물(FAR_BLD_SIL_LIT_FRAG)과 완전히 동일한 Bruneton 하늘/태양/달 조도,
 * 3D 구름 그림자, 경계층 연무, ACESFilmic 톤매핑을 통과해 단색 회색 컷아웃 현상을 원천 제거합니다.
 */
export const FOREST_CLUMP_LIT_FRAG = /* glsl */ `
precision highp float;
${TERRAIN_DIST_GLSL}
${LIT2_ENCODE_GLSL}
${FOREST_CLUMP_SHAPE_GLSL}
varying vec3  vNormalW;
varying float vDistM;
varying float vSlantM;
varying float vPart;
varying float vPropSeed;
varying vec2  vCardUV;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform vec3  uSurfaceIrr;
uniform vec3  uSunRadiance;
uniform vec3  uMoonRadiance;
uniform float uSeasonPhase;
uniform float uTemperateFactor;
uniform float uSnowCover;
uniform float uSkyTFlat;

layout(location = 1) out highp vec4 pc_fragColor1;
layout(location = 2) out highp vec4 pc_fragColor2;

void main() {
  float u = vCardUV.x;
  float v = vCardUV.y;
  if (!evalForestClumpShape(vPart, u, v, vPropSeed)) discard;

  vec3 cardFwd = normalize(vec3(vNormalW.x, 0.0, vNormalW.z) + vec3(1e-5, 0.0, 0.0));
  if (!gl_FrontFacing) cardFwd = -cardFwd;
  vec3 cardRight = normalize(vec3(-cardFwd.z, 0.0, cardFwd.x));
  float ph = vPropSeed * 19.7;
  float dap = clumpDapple(vec2(u, v), ph);
  float nx = clamp(u * 0.68 + (dap - 0.5) * 0.42, -0.82, 0.82);
  float ny = clamp((v - 0.30) * 1.15 + (dap - 0.5) * 0.30, -0.18, 0.88);
  float nz = sqrt(max(0.06, 1.0 - nx * nx - ny * ny * 0.42));
  vec3 n = normalize(cardRight * nx + vec3(0.0, ny, 0.0) + cardFwd * nz);

  float sunLum = dot(uSunRadiance, vec3(0.2126, 0.7152, 0.0722));
  float surfLum = dot(uSurfaceIrr, vec3(0.2126, 0.7152, 0.0722));
  float moonLum = dot(uMoonRadiance, vec3(0.2126, 0.7152, 0.0722));
  float moonShare = moonLum / max(max(sunLum, surfLum) + moonLum, 1e-6);

  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
  float wrapSun = clamp((dot(n, sun) + 0.28) / 1.28, 0.0, 1.0);
  // 낮은 겨울 해에서도 수관 꼭대기 양지 면은 햇빛을 부드럽게 받고 그늘 쪽은 확실히 어둡게 대비
  float crownSunMask = mix(0.42, 1.05, smoothstep(0.12, 0.85, v));
  float ndl = clamp(wrapSun * crownSunMask, 0.0, 1.0);

  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad), sin(uMoonAltRad), -cos(uMoonAltRad) * cos(uMoonAzRad));
  float moonAltFade = smoothstep(-0.02, 0.02, uMoonAltRad);
  float ndlMoon = clamp((dot(n, moon) + 0.24) / 1.24, 0.0, 1.0) * moonAltFade * crownSunMask;
  float litDirect = clamp(mix(ndl, ndlMoon, moonShare), 0.0, 1.0);

  vec3 litAlb = evalForestClumpAlbedo(vPart, u, v, ny, vPropSeed, uSeasonPhase, uTemperateFactor, uSnowCover);

  // 지형 숲(ambTrapScale=0.72)과 일치하는 수관 하늘광 포획 계수
  float skyHemi = clamp(0.72 * mix(0.62, 1.08, smoothstep(0.10, 0.88, v)) * (0.86 + 0.14 * ny), 0.36, 1.05);
  float fillGeo = clamp((dot(n, sun) + 0.6) / 1.6, 0.0, 1.0);
  float fillFlat = clamp((sin(uSunAltRad) + 0.6) / 1.6, 0.05, 1.0);
  float fill = ${TERRAIN_LOOK.cloudFill.toFixed(3)} * 0.72 * clamp(fillGeo / fillFlat, 0.0, 2.0);
  float nightW = smoothstep(0.035, -0.105, uSunAltRad);
  fill = mix(fill, 0.16, nightW);

  gl_FragColor = vec4(sqrt(clamp(litAlb, 0.0, 1.0)), litDirect);
  pc_fragColor1 = lit2Encode(skyHemi, 0.0, fill);
  vec4 distOut = terrainDistEncode(vSlantM / 1000.0);
  distOut.a = uSkyTFlat;
  pc_fragColor2 = distOut;
}
`;

export const LAMP_3D_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${GROUND_DISPLAY_GLSL}
${GRAIN_JITTER_GLSL}
${FOREST_CLUMP_SHAPE_GLSL}
varying vec3  vNormalW;
varying float vDistM;
varying float vPart;
varying float vLocalY;
varying float vPropSeed;
varying float vSigPhase;
varying vec2  vCardUV;
uniform float uDepthOnly;
uniform float uLampGlow;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uSunAltDeg;
uniform vec3  uSurfaceIrr;
uniform vec3  uSunRadiance;
uniform vec3  uHazeRadiance;
uniform float uExposure;
uniform float uSaturation;
uniform float uBeta;
uniform float uFogExtKm;
uniform float uAngstrom;
uniform float uElevScale;
uniform float uSeasonPhase;
uniform float uTemperateFactor;
uniform float uSnowCover;

void main() {
  float dLYx = clamp(dFdx(vLocalY), -1.0, 1.0);
  float dLYy = clamp(dFdy(vLocalY), -1.0, 1.0);
  float gMod = uGroundGrain > 0.5 ? clamp(1.0 + bf_grainCellNoise(5.3) * 0.18, 0.82, 1.18) : 1.0;

  if (vPart > 6.5) {
    // 7.00 활엽/혼합 · 7.25 상록 침엽 · 7.50 열대 · 7.75 지중해/건조 — 중·원거리 3면 별형 숲 군락
    float u = vCardUV.x;
    float v = vCardUV.y;
    if (!evalForestClumpShape(vPart, u, v, vPropSeed)) discard;
    if (uDepthOnly > 0.5) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }

    vec3 cardFwd = normalize(vec3(vNormalW.x, 0.0, vNormalW.z) + vec3(1e-5, 0.0, 0.0));
    if (!gl_FrontFacing) cardFwd = -cardFwd;
    vec3 cardRight = normalize(vec3(-cardFwd.z, 0.0, cardFwd.x));
    float ph = vPropSeed * 19.7;
    float dap = clumpDapple(vec2(u, v), ph);
    float nx = clamp(u * 0.68 + (dap - 0.5) * 0.42, -0.82, 0.82);
    float ny = clamp((v - 0.30) * 1.15 + (dap - 0.5) * 0.30, -0.18, 0.88);
    float nz = sqrt(max(0.06, 1.0 - nx * nx - ny * ny * 0.42));
    vec3 n = normalize(cardRight * nx + vec3(0.0, ny, 0.0) + cardFwd * nz);

    vec3 leafAlb = evalForestClumpAlbedo(vPart, u, v, ny, vPropSeed, uSeasonPhase, uTemperateFactor, uSnowCover);

    vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
    float sunUp = max(0.0, sin(uSunAltRad));
    vec3 directFlat = (uSunRadiance * sunUp) / 3.14159265;
    vec3 skyIrr = max(vec3(0.0), uSurfaceIrr - directFlat);
    float wrapNdl = clamp((dot(n, sun) + 0.28) / 1.28, 0.0, 1.0);
    vec3 treeDirect = (uSunRadiance * wrapNdl) / 3.14159265;
    float backRim = pow(max(0.0, dot(-n, sun)), 2.2) * smoothstep(0.2, 0.9, v);
    vec3 sssLit = (uSunRadiance / 3.14159265) * vec3(1.24, 1.38, 0.58) * backRim * 0.14;
    vec3 hemiSky = skyIrr * 0.72 * mix(vec3(0.82, 0.88, 0.95), vec3(1.04, 1.02, 0.96), clamp(ny * 0.5 + 0.5, 0.0, 1.0));
    vec3 rad = leafAlb * (hemiSky + treeDirect) + leafAlb * sssLit;

    // 비볼륨 폴백 경로에서도 minGlow 청회색 클램프(atm_display_ground)를 피하고 atm_display 를 사용합니다.
    float dKm = vDistM / 1000.0;
    float fogExcess = max(0.0, uBeta - 0.026);
    float effKm = dKm * (1.1 + fogExcess * 6.0);
    vec3 T = atm_aerialTransmittance(effKm, 0.0, uBeta, uAngstrom, uElevScale) * exp(-uFogExtKm * 0.35 * dKm);
    float hazeMix = clamp(1.0 - T.g * 0.96 * smoothstep(0.005, 0.045, T.g), 0.0, 1.0);
    vec3 daySurfSrgb = atm_display(rad * uExposure, uSaturation, uSunAltDeg);
    vec3 hazeSrgb = atm_display(uHazeRadiance * 1.02, uSaturation, uSunAltDeg);
    vec3 daySrgb = mix(daySurfSrgb, hazeSrgb, hazeMix);
    float nightPhase = smoothstep(3.0, -4.5, uSunAltDeg);
    vec3 nightSrgb = mix(vec3(0.010, 0.015, 0.012), vec3(0.018, 0.020, 0.024), hazeMix * 0.7);
    gl_FragColor = vec4(mix(daySrgb, nightSrgb, nightPhase) * gMod, 1.0);
    return;
  }

  vec3 n = normalize(vNormalW);
  float dKm = vDistM / 1000.0;
  float fogExcess = max(0.0, uBeta - 0.026);
  vec3 T = atm_aerialTransmittance(dKm * (4.8 + fogExcess * 46.0), 0.0, uBeta, uAngstrom, uElevScale) * exp(-uFogExtKm * dKm);
  float fogAlpha = clamp(T.g, 0.0, 1.0);
  if (fogAlpha <= 0.01) discard;
  float localYSample = vLocalY;
  if (uGroundGrain > 0.5) {
    vec2 dPx = bf_grainDeltaPx(0.65, 5.0);
    localYSample = vLocalY + dLYx * dPx.x + dLYy * dPx.y;
  }
  if (vPart > 5.5) {
    // 6: 신호등 녹색 렌즈
    vec3 dayCol = vec3(0.04, 0.12, 0.07) * uSurfaceIrr;
    vec3 lensEmit = vec3(0.10, 1.00, 0.48) * vSigPhase * (0.55 + 0.95 * uLampGlow);
    gl_FragColor = vec4((atm_display_ground((dayCol + lensEmit) * uExposure, uSaturation, uSunAltDeg) + lensEmit * 0.50) * gMod, fogAlpha);
    return;
  }
  if (vPart > 4.5) {
    // 5: 신호등 적색 렌즈
    vec3 dayCol = vec3(0.14, 0.03, 0.03) * uSurfaceIrr;
    vec3 lensEmit = vec3(1.00, 0.14, 0.08) * (1.0 - vSigPhase) * (0.55 + 0.95 * uLampGlow);
    gl_FragColor = vec4((atm_display_ground((dayCol + lensEmit) * uExposure, uSaturation, uSunAltDeg) + lensEmit * 0.50) * gMod, fogAlpha);
    return;
  }
  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
  float ndl = max(0.0, dot(n, sun));
  float sunUp = max(0.0, sin(uSunAltRad));
  vec3 directFlat = (uSunRadiance * sunUp) / 3.14159265;
  vec3 skyIrr = max(vec3(0.0), uSurfaceIrr - directFlat);
  vec3 directLit = (uSunRadiance * ndl) / 3.14159265;
  if (vPart > 3.9) {
    // 4: 신호등 암회색 함체
    vec3 boxAlb = vec3(0.028, 0.030, 0.034) * (0.80 + 0.20 * n.y);
    vec3 col = boxAlb * (skyIrr + directLit);
    vec3 nightSil = vec3(0.014, 0.015, 0.018) * uLampGlow;
    gl_FragColor = vec4((atm_display_ground(col * uExposure, uSaturation, uSunAltDeg) + nightSil) * gMod, fogAlpha);
    return;
  }
  if (vPart > 2.5) {
    // 3.00 활엽수 / 3.25 소나무·침엽수 / 3.50 야자수 / 3.75 지중해·건조수
    vec3 leafAlb;
    if (vPart < 3.12) {
      // 온대 활엽수: 계절(봄 신록·벚꽃, 여름 녹음, 가을 단풍·은행, 겨울 갈변) 반영
      leafAlb = mix(vec3(0.048, 0.114, 0.036), vec3(0.090, 0.156, 0.048), vPropSeed);
      float tempW = clamp(uTemperateFactor, 0.0, 1.0);
      float springW = sin(clamp((uSeasonPhase - 0.12) / 0.26, 0.0, 1.0) * 3.14159265) * tempW;
      float autumnW = sin(clamp((uSeasonPhase - 0.62) / 0.26, 0.0, 1.0) * 3.14159265) * tempW;
      float winterW = (1.0 - smoothstep(0.04, 0.20, uSeasonPhase) * (1.0 - smoothstep(0.84, 0.98, uSeasonPhase))) * tempW;
      // 봄: 연두 신록 + 일부 개체(14%) 벚꽃 연분홍
      vec3 springCol = vPropSeed > 0.86 ? vec3(0.32, 0.21, 0.23) : vec3(0.108, 0.175, 0.046);
      leafAlb = mix(leafAlb, springCol, springW * (vPropSeed > 0.86 ? 0.78 : 0.42));
      // 가을: 은행 노랑 + 단풍 주황·적갈
      vec3 autumnCol = vPropSeed < 0.55 ? vec3(0.245, 0.165, 0.030) : vec3(0.210, 0.068, 0.026);
      leafAlb = mix(leafAlb, autumnCol, autumnW * (0.45 + 0.55 * fract(vPropSeed * 7.31)));
      // 겨울 휴면기: 채도 낮은 회갈색·마른 가지 톤
      leafAlb = mix(leafAlb, vec3(0.062, 0.054, 0.044), winterW * 0.88);
    } else if (vPart < 3.38) {
      // 상록 해송·침엽수: 연중 짙은 송록·전나무 톤 (겨울 채도 미세 감쇠)
      leafAlb = mix(vec3(0.026, 0.068, 0.032), vec3(0.048, 0.096, 0.044), vPropSeed);
      float tempW = clamp(uTemperateFactor, 0.0, 1.0);
      float winterW = (1.0 - smoothstep(0.04, 0.20, uSeasonPhase) * (1.0 - smoothstep(0.84, 0.98, uSeasonPhase))) * tempW;
      leafAlb = mix(leafAlb, vec3(0.034, 0.048, 0.034), winterW * 0.35);
    } else if (vPart < 3.62) {
      // 열대·아열대 야자수: 밝고 따뜻한 열대 잎 톤
      leafAlb = mix(vec3(0.064, 0.140, 0.036), vec3(0.112, 0.184, 0.048), vPropSeed);
    } else {
      // 지중해·건조 사이프러스/올리브: 은빛 도는 짙은 세이지·올리브 그린
      leafAlb = mix(vec3(0.042, 0.078, 0.042), vec3(0.082, 0.110, 0.062), vPropSeed);
    }
    // 적설: 야자수 제외, 위쪽을 향한 수관 표면에 눈 얹기
    if (uSnowCover > 0.01 && vPart < 3.45) {
      float snowW = smoothstep(0.22, 0.72, n.y) * clamp(uSnowCover, 0.0, 1.0) * 0.74;
      leafAlb = mix(leafAlb, vec3(0.42, 0.46, 0.52), snowW);
    }
    // 수관 높이·법선 기반 내부 AO + 부드러운 랩(wrap) 직달광 + 역광 투과 림
    float crownH = smoothstep(1.6, 6.8, localYSample);
    float crownAO = mix(0.56, 1.04, crownH) * (0.70 + 0.30 * clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
    float wrapNdl = clamp((dot(n, sun) + 0.32) / 1.32, 0.0, 1.0);
    vec3 treeDirect = (uSunRadiance * wrapNdl) / 3.14159265;
    float backRim = pow(max(0.0, dot(-n, sun)), 2.2) * (0.35 + 0.65 * crownH);
    vec3 sssLit = (uSunRadiance / 3.14159265) * vec3(1.28, 1.42, 0.62) * backRim * 0.16;
    vec3 hemiSky = skyIrr * mix(vec3(0.84, 0.90, 0.96), vec3(1.04, 1.02, 0.96), clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
    vec3 col = leafAlb * crownAO * (hemiSky + treeDirect) + leafAlb * sssLit;
    vec3 nightTint = vec3(0.010, 0.016, 0.010) * uLampGlow * 0.65;
    gl_FragColor = vec4((atm_display_ground(col * uExposure, uSaturation, uSunAltDeg) + nightTint) * gMod, fogAlpha);
    return;
  }
  if (vPart > 1.5) {
    // 2: 나무 줄기·가지 (뿌리쪽 어둡고 수관 아래쪽 은은한 음영)
    vec3 barkAlb = mix(vec3(0.088, 0.060, 0.038), vec3(0.132, 0.086, 0.056), vPropSeed);
    float trunkGrad = mix(0.68, 1.02, smoothstep(0.0, 3.2, localYSample));
    vec3 col = barkAlb * trunkGrad * (0.78 + 0.22 * n.y) * (skyIrr + directLit);
    gl_FragColor = vec4(atm_display_ground(col * uExposure, uSaturation, uSunAltDeg) * gMod, fogAlpha);
    return;
  }
  if (vPart > 0.5) {
    vec3 dayCol = vec3(0.42, 0.44, 0.48) * uSurfaceIrr;
    vec3 bulbEmit = vec3(1.00, 0.78, 0.42) * (0.65 + 1.35 * uLampGlow) * step(0.001, uLampGlow);
    vec3 col = dayCol + bulbEmit;
    gl_FragColor = vec4((atm_display_ground(col * uExposure, uSaturation, uSunAltDeg) + bulbEmit * 0.45) * gMod, fogAlpha);
    return;
  }
  vec3 metalAlb = vec3(0.055, 0.055, 0.058) * (0.78 + 0.22 * n.y);
  vec3 col = metalAlb * (skyIrr + directLit);
  float hoodUnder = smoothstep(8.30, 8.60, localYSample) * max(0.0, -n.y);
  vec3 hoodBounce = vec3(0.32, 0.23, 0.12) * uLampGlow * hoodUnder * 0.45;
  vec3 nightSilhouette = vec3(0.022, 0.023, 0.026) * uLampGlow * (0.75 + 0.25 * max(0.0, n.y));
  gl_FragColor = vec4((atm_display_ground(col * uExposure, uSaturation, uSunAltDeg) + nightSilhouette + hoodBounce) * gMod, fogAlpha);
}
`;
