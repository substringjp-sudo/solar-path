/**
 * BuildingFieldShaders.ts — 근·원거리 건물 매스 · 야간 창문 · 가로등 · 원거리 도시 불빛 GLSL 셰이더 모음.
 * BuildingField.ts 에서 GPU 셰이더 문자열을 분리해 관리합니다.
 */
/** BuildingFieldShaders 분할 조각 — 셰이더 문자열 그대로. */
import { DEM_GLSL, demGlsl } from '../../utils/terrain/demTiles';
import { ATMOSPHERE_GLSL, GROUND_DISPLAY_GLSL } from '../../utils/weather/atmosphere';
import { GROUND_PROJECT_GLSL, RADIUS_FAR, RADIUS_NEAR, RADIUS_REF_FAR_M, RADIUS_REF_NEAR_M } from './groundProjection';
import { TERRAIN_DIST_GLSL } from './SceneComposerShaders';
import { LIGHT_HAZE_FRAG_GLSL, LIGHT_HAZE_VERT_GLSL } from './lightHazeGlsl';
import { PIPELINE_THRESHOLDS } from '../volumetric/pipelineThresholds';

const LOD = PIPELINE_THRESHOLDS.lod;
const F_BLD_MIN = LOD.farCityBuildingDiscardM[0].toFixed(1);
const F_BLD_MAX = LOD.farCityBuildingDiscardM[1].toFixed(1);
const F_BLD_IN0 = LOD.farCityBuildingFadeInM[0].toFixed(1);
const F_BLD_IN1 = LOD.farCityBuildingFadeInM[1].toFixed(1);
const F_BLD_OUT0 = LOD.farCityBuildingFadeOutM[0].toFixed(1);
const F_BLD_OUT1 = LOD.farCityBuildingFadeOutM[1].toFixed(1);
const F_RD_MIN = LOD.farCityRoadDiscardM[0].toFixed(1);
const F_RD_MAX = LOD.farCityRoadDiscardM[1].toFixed(1);
const F_RD_IN0 = LOD.farCityRoadFadeInM[0].toFixed(1);
const F_RD_IN1 = LOD.farCityRoadFadeInM[1].toFixed(1);
const F_RD_OUT0 = LOD.farCityRoadFadeOutM[0].toFixed(1);
const F_RD_OUT1 = LOD.farCityRoadFadeOutM[1].toFixed(1);

/** 16비트 log2 지형 거리 판(rtLit.textures[2]) 기반 픽셀 단위 가림: GL_POINTS 스프라이트 반경 번짐·r 오프셋과 무관하게 앞 능선 뒤 불빛을 즉시 폐기. */
export const TERRAIN_DIST_OCCLUDE_GLSL = /* glsl */ `
${TERRAIN_DIST_GLSL}
uniform sampler2D uTerrainDistTex;
uniform float uTerrainDistOn;
uniform vec2 uTerrainDistRes;
uniform float uTerrainDistTimewarpOn;
uniform mat3 uTerrainDistTimewarpH;
bool bf_isBehindTerrain(float slantM, bool isBldLight) {
  if (uTerrainDistOn < 0.5) return false;
  vec2 uv = clamp(gl_FragCoord.xy / max(uTerrainDistRes, vec2(1.0)), vec2(0.0), vec2(1.0));
  if (uTerrainDistTimewarpOn > 0.5) {
    vec3 h = uTerrainDistTimewarpH * vec3(uv * 2.0 - 1.0, 1.0);
    if (h.z <= 1e-4) return true;
    vec2 twUv = (h.xy / h.z) * 0.5 + 0.5;
    if (twUv.x < 0.002 || twUv.x > 0.998 || twUv.y < 0.002 || twUv.y > 0.998) return true;
    uv = twUv;
  }
  vec4 td = texture2D(uTerrainDistTex, uv);
  float terKm = terrainDistDecodeKm(td);
  if (terKm > 1e8) return false;
  float dKm = slantM * 0.001;
  bool isBld = td.b > 0.25 && td.b < 0.55;
  float tol = (isBldLight && isBld) ? 1.03 : 1.015;
  float pad = (isBldLight && isBld) ? 0.04 : 0.015;
  return dKm > terKm * tol + pad;
}
`;
import { DECK_ABS_T_THRESHOLD, DECK_ELEV_GLSL } from '../../utils/buildings/bridgeDecks';
/** 상판 정점의 깊이만 앞으로(셰이더의 `d` 를 씁니다). */
export const DECK_PULL = ' - bf_deckPull(d)';
/** 다리·고가 상판 및 터널 포탈 높이. */
export const deckElev = (g: string, eyeOffset: string): string => `bf_deckElev(${g}, g, ${eyeOffset})`;

export const BUILDING_VERT = /* glsl */ `
precision highp float;
${demGlsl('dem', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demEye', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demFar', { sea: false, bicubic: false, shore: false, extended: false })}
${GROUND_PROJECT_GLSL}

attribute vec2 aGroundPos;
attribute vec4 aWallCoord;
attribute float aStyle;

uniform float uObsElevM;
uniform float uEyeHeightM;
uniform float uBlendInner;
uniform vec2  uBldEyeOffset;
uniform vec2  uUrbanEyeOffset;

varying vec3  vNormalW;
varying float vDistM;
varying float vSlantM;
varying vec3  vViewDir;
varying vec2  vBuildPos;
varying vec4  vWallCoord;
varying vec3  vWallPlane;
varying float vStyle;
varying float vWallMode;
varying vec2  vGroundRel;
varying float vLocalH;
varying float vDeckElev;   // 해발을 아는 상판의 높이(m), 아니면 -9999
varying vec2  vWeatherUv;
varying float vWeatherIn;

float bf_groundAtEye() {
  float res = uObsElevM;
  if (uDemEyeValid > 0.5 && demEye_inside(vec2(0.0)) > 0.5) {
    res = demEye_elevationAt(vec2(0.0));
  } else if (uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5) {
    res = dem_elevationAt(vec2(0.0));
  }
  return res;
}

float bf_fineWeight(vec2 g) {
  if (uDemValid < 0.5 || dem_inside(vec2(0.0)) < 0.5) return 0.0;
  float rp = dem_probeRadiusM();
  return 1.0 - smoothstep(rp * uBlendInner, rp * 0.98, length(g));
}

float bf_groundElev(vec2 g) {
  bool hasFine = uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5;
  bool hasFar = uDemFarValid > 0.5 && demFar_inside(vec2(0.0)) > 0.5;
  if (!hasFine && !hasFar) return uObsElevM;
  float w = hasFine ? (hasFar ? bf_fineWeight(g) : 1.0) : 0.0;
  float hFine = 0.0;
  if (w > 0.001) {
    vec2 gf = dem_inside(g) > 0.5 ? g : dem_clampGround(g);
    hFine = dem_elevation(dem_uv(gf));
  }
  if (w >= 0.999) return hFine;
  bool inFar = demFar_inside(g) > 0.5;
  vec2 uvFar = demFar_uv(inFar ? g : demFar_clampGround(g));
  float hFar = demFar_elevation(uvFar);
  if (inFar && uDemFarDespike > 0.5) hFar = demFar_despikeApply(uvFar, hFar);
  if (w <= 0.001) return hFar;
  return mix(hFar, hFine, w);
}
${DECK_ELEV_GLSL}
float bf_ringRadius(float distM) {
  float t = log(max(distM, ${RADIUS_REF_NEAR_M.toFixed(1)}) / ${RADIUS_REF_NEAR_M.toFixed(1)})
          / log(${RADIUS_REF_FAR_M.toFixed(1)} / ${RADIUS_REF_NEAR_M.toFixed(1)});
  return ${RADIUS_NEAR.toFixed(1)} + ${(RADIUS_FAR - RADIUS_NEAR).toFixed(1)} * clamp(t, 0.0, 1.0);
}

void main() {
  #ifdef TERRAIN_WINDOW_OUT
  if (abs(normal.y) > 0.5 && aStyle < 3.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  #endif
  vec2 g = vec2(position.x, position.z) - uBldEyeOffset;
  float d = max(length(g), 0.1);
  float r = bf_ringRadius(d)${DECK_PULL};
  #ifdef TERRAIN_WINDOW_OUT
  // Windows ANGLE D3D11 24비트 depth buffer에서 polygonOffset(-1,-1)만으로는 벽과 Z-fighting이 생기므로
  // 창문 패스만 반경 r을 카메라 쪽으로 미세하게(0.008) 당겨 벽면 앞에 안정적으로 안착시킴
  r -= 0.008;
  #endif

  // 건물 중심 지반 고도에 상대 높이(position.y)를 더해 경사지 위에서도 옥상이 수평을 유지
  vec2 gCenter = aGroundPos - uBldEyeOffset;
  float baseElevM = ${deckElev('gCenter', 'uBldEyeOffset')};
  float h = baseElevM + position.y;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;

  vec3 p = gp_project(g, h, eyeElevM, r);
  float dzM = h - eyeElevM - gp_drop(d);
  vSlantM = sqrt(d * d + dzM * dzM);
  vDistM = d;
  vNormalW = normalize(normal);
  vViewDir = p;
  vBuildPos = aGroundPos;
  vWallCoord = aWallCoord;
  vec2 nXZ = vec2(normal.x, normal.z);
  float nXZLen = length(nXZ);
  if (abs(normal.y) <= 0.5 && nXZLen > 1e-4) {
    nXZ /= nXZLen;
    vec2 tXZ = vec2(-nXZ.y, nXZ.x);
    vWallPlane = vec3(
      dot(g, nXZ),
      aWallCoord.x - dot(g, tXZ),
      (baseElevM + position.y - aWallCoord.y) - eyeElevM
    );
  } else {
    vWallPlane = vec3(0.0);
  }
  vStyle = floor(aStyle + 0.001);
  vWallMode = max(0.0, aStyle - vStyle);
  vGroundRel = g;
  vLocalH = aDeckT >= 0.5 ? bf_deckLocalH(h, bf_groundElev(g), position.y) : position.y;
  vDeckElev = aDeckT >= ${DECK_ABS_T_THRESHOLD.toFixed(1)} && aDeckEnd.x > 0.0 ? h : -9999.0;
  vWeatherUv = dem_uv(gCenter);
  vWeatherIn = uDemValid > 0.5 ? dem_inside(gCenter) : 0.0;

  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  // 긴 상판 조각 안에서도 차선 · 그림자 자리가 원근대로 이어지게 w 를 실제 거리로(화면 자리와 깊이는 그대로, 땅의 입체 도로와 같음)
  if (aDeckT >= 0.5) gl_Position *= vSlantM / r;
}
`;

/**
 * 땅 알갱이(groundGrain): 화면 공간 셀 양자화 + 셀별 위치 지터(순수 float 해시로 GLSL1/GLSL3 모두 지원).
 */
export const GRAIN_JITTER_GLSL = /* glsl */ `
uniform float uGroundGrain;
uniform float uGroundGrainCell;
vec2 bf_grainHash2(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
vec2 bf_grainDeltaPx(float radiusCells, float salt) {
  if (uGroundGrain < 0.5) return vec2(0.0);
  float cs = max(1.0, uGroundGrainCell);
  vec2 cell = floor(gl_FragCoord.xy / cs);
  vec2 r = bf_grainHash2(cell + vec2(salt * 17.3, salt * 31.7)) * 2.0 - 1.0;
  vec2 samplePx = (cell + 0.5 + r * radiusCells) * cs;
  return samplePx - gl_FragCoord.xy;
}
float bf_grainCellNoise(float salt) {
  float cs = uGroundGrain > 0.5 ? max(1.0, uGroundGrainCell) : 2.0;
  vec2 cell = floor(gl_FragCoord.xy / cs);
  return bf_grainHash2(cell + vec2(salt * 11.1, salt * 23.7)).x - 0.5;
}
`;

/**
 * 2026-11-18 가로등 머리(사용자 제안: 큰 도로에 가로등). 건물과 같은 지반 고도·투영 규약(BUILDING_VERT 머리)을 쓰고,
 * 땅 위 position.y(9 m) 자리에 화면 크기 점으로 그립니다. 멀수록 작아지고(1.5~9 px) 대기에 잠깁니다.
 */
export const LAMP_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + LIGHT_HAZE_VERT_GLSL + /* glsl */ `
attribute float aLampFrame;
uniform float uLampPx, uLampGlow, uBeta, uFogExtKm, uGroundGrain, uGroundGrainCell;
varying float vElevSin, vDistGain, vOrigPx, vDrawPx, vHazeSpread, vPxAreaScale;
void main() {
  vec2 g = vec2(position.x, position.z) - mix(uUrbanEyeOffset, uBldEyeOffset, aLampFrame);
  float d = max(length(g), 0.1);
  if (uLampGlow <= 0.005 || d < 240.0 || d > ${F_BLD_MAX}) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vSlantM = 0.0;
    vOrigPx = 1.0; vDrawPx = 0.0; vHazeSpread = 1.0; vPxAreaScale = 1.0;
    return;
  }
  float r = bf_ringRadius(d) - 0.12${DECK_PULL};
  float h = ${deckElev('g', 'mix(uUrbanEyeOffset, uBldEyeOffset, aLampFrame)')} + position.y;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  vDistM = d;
  float dzM = h - eyeElevM - gp_drop(d);
  vSlantM = sqrt(d * d + dzM * dzM);
  vElevSin = p.y / max(length(p), 0.001);
  gl_Position = projectionMatrix * viewMatrix * (modelMatrix * vec4(p, 1.0));
  float zoomScale = clamp(projectionMatrix[1][1] / 1.73205, 0.28, 3.0);
  float zoomMaxBoost = clamp(sqrt(max(1.0, zoomScale)), 1.0, 1.85);
  float szRaw = uLampPx * (2600.0 / max(d, 260.0)) * zoomScale;
  float minPx = 1.5 * uLampPx;
  float maxPx = 8.5 * uLampPx * zoomMaxBoost;
  float basePx = clamp(szRaw, minPx, maxPx);
  float origPx = min(basePx * lh_hazeSpread(d * 0.001, 1.25, uBeta, uFogExtKm, 2.4), 16.0 * uLampPx * zoomMaxBoost);
  float padPx = uGroundGrain > 0.5 ? min(uGroundGrainCell * 0.5, origPx * 0.35 + uGroundGrainCell * 0.25) : 0.0;
  gl_PointSize = origPx + padPx;
  vOrigPx = origPx; vDrawPx = gl_PointSize;
  vHazeSpread = origPx / max(basePx, 0.001);
  vPxAreaScale = pow(min(1.0, szRaw / max(basePx, 0.001)), 1.75);
  vDistGain = lh_distFalloff(d);
}
`;
export const LAMP_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${GRAIN_JITTER_GLSL}
${LIGHT_HAZE_FRAG_GLSL}
${TERRAIN_DIST_OCCLUDE_GLSL}
varying float vDistM, vSlantM, vElevSin, vDistGain, vOrigPx, vDrawPx, vHazeSpread, vPxAreaScale;
uniform float uLampGlow, uBeta, uFogExtKm, uAngstrom, uElevScale;
void main() {
  if (uLampGlow <= 0.005 || vDistM < 240.0 || vDistM > ${F_BLD_MAX}) discard;
  if (bf_isBehindTerrain(vSlantM, false)) discard;
  vec2 q = (gl_PointCoord - 0.5) * (2.0 * vDrawPx / max(vOrigPx, 1.0));
  if (uGroundGrain > 0.5) {
    float distR = mix(0.32, 0.72, exp(-max(vDistM * 0.001 - 1.5, 0.0) / 8.0));
    float szR = distR * (0.40 + 0.60 * smoothstep(2.0, 7.0, vOrigPx));
    vec2 dPx = bf_grainDeltaPx(szR, 2.0);
    q += vec2(dPx.x, -dPx.y) * (2.0 / max(vOrigPx, 1.0));
  }
  float r2Center = dot(q, q);
  if (r2Center > 1.0) discard;
  float skyGuard = 1.0 - smoothstep(0.18, 0.28, vElevSin);
  if (skyGuard <= 0.002) discard;
  LightHazeAtten hz = lh_eval(vDistM * 0.001, 1.25, uBeta, uFogExtKm, uAngstrom, uElevScale);
  if (hz.alive <= 0.001) discard;
  float hoodW = 1.0 - smoothstep(1100.0, 2400.0, vDistM);
  vec2 qCore = q * vHazeSpread;
  vec2 bulb = mix(qCore, vec2(qCore.x * 0.85, (qCore.y + 0.42) * 1.35), hoodW);
  float r2 = dot(bulb, bulb);
  float hood = mix(1.0, smoothstep(-0.22, 0.04, qCore.y + 0.42), hoodW);
  float core = exp(-r2 * mix(18.0, 22.0, hoodW) * mix(1.0, 0.35, hz.hazeAmt)) * hood * mix(1.0, 0.48, hz.hazeAmt);
  float halo = exp(-r2 * mix(mix(4.4, 1.6, hz.hazeAmt), 5.2, hoodW)) * mix(0.2, 1.0, hood) * (1.0 + 0.35 * hz.hazeAmt);
  float scHalo = lh_scatterProfile(r2Center, vHazeSpread) * 0.40;
  vec3 col = (vec3(1.00, 0.93, 0.78) * core + vec3(1.00, 0.56, 0.16) * halo * 0.72) * hz.Tdirect
           + vec3(1.00, 0.68, 0.32) * scHalo * hz.Tscatter;
  if (dot(col, vec3(1.0)) <= 0.001) discard;
  float fade = (1.0 - smoothstep(${F_BLD_OUT0}, ${F_BLD_OUT1}, vDistM)) * smoothstep(240.0, 330.0, vDistM);
  float gLum = uGroundGrain > 0.5 ? clamp(1.0 + bf_grainCellNoise(2.7) * 0.16, 0.84, 1.16) : 1.0;
  gl_FragColor = vec4(col * uLampGlow * fade * skyGuard * vDistGain * vPxAreaScale * gLum, 1.0);
}
`;

/**
 * 주간 중·원거리(820 m ~ 26 km) 연속 도로 리본 셰이더 — 지형 위(+0.35 m, r - 0.04)에 깔리고
 * 원거리 건물 실루엣(depthWrite: true, r - 0.08) 뒤에 그려져 깊이 테스트로 건물 사이·뒤로 자연스럽게 가려집니다.
 */
export const FAR_ROAD_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + /* glsl */ `
attribute vec3 aRoadOffset;
varying float vRoadSide;
void main() {
  vec2 gCenter = vec2(position.x, position.z) - uBldEyeOffset;
  float d = max(length(gCenter), 0.1);
  if (d < ${F_RD_MIN} || d > ${F_RD_MAX}) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vDistM = 0.0;
    vSlantM = 0.0;
    vRoadSide = 0.0;
    return;
  }
  float sideSign = aRoadOffset.z < 0.0 ? -1.0 : 1.0;
  float effHalfW = max(abs(aRoadOffset.z), d * 0.00185);
  vec2 g = gCenter + aRoadOffset.xy * (sideSign * effHalfW);
  float dV = max(length(g), 0.1);
  // 지형 삼각형 보간 오차에 파묻히지 않도록 +0.85 m, r - 0.05 로 미세하게 띄우되 능선 관통을 막고 건물 실루엣(r - 0.24) 뒤 순서는 유지
  float r = bf_ringRadius(dV) - 0.05;
  float h = bf_groundElev(g) + 0.85;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  float dzM = h - eyeElevM - gp_drop(dV);
  vDistM = dV;
  vSlantM = sqrt(dV * dV + dzM * dzM);
  vRoadSide = sideSign;
  gl_Position = projectionMatrix * viewMatrix * (modelMatrix * vec4(p, 1.0));
}
`;
export const FAR_ROAD_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${GROUND_DISPLAY_GLSL}
${TERRAIN_DIST_OCCLUDE_GLSL}
varying float vDistM;
varying float vSlantM;
varying float vRoadSide;
uniform vec3 uSurfaceIrr;
uniform vec3 uHazeRadiance;
uniform float uBeta;
uniform float uFogExtKm;
uniform float uAngstrom;
uniform float uElevScale;
uniform float uExposure;
uniform float uSaturation;
uniform float uSunAltDeg;
void main() {
  float surfLum = dot(uSurfaceIrr * uExposure, vec3(0.2126, 0.7152, 0.0722));
  float dayVis = smoothstep(0.015, 0.14, surfLum);
  if (dayVis <= 0.005 || vDistM < ${F_RD_MIN} || vDistM > ${F_RD_MAX}) discard;
  if (bf_isBehindTerrain(vSlantM, false)) discard;
  float absS = abs(vRoadSide);
  float edgeA = 1.0 - smoothstep(0.88, 1.0, absS);
  if (edgeA <= 0.01) discard;
  float dKm = vDistM / 1000.0;
  float effKm = dKm * (1.1 + max(0.0, uBeta - 0.026) * 6.0);
  vec3 T = atm_aerialTransmittance(effKm, 0.0, uBeta, uAngstrom, uElevScale) * exp(-uFogExtKm * dKm); // 2026-12-17 안개 1배: 볼륨 합성 뒤에 칠해지므로 지형·건물과 같은 소광(0.35배면 안개 속 도로만 남음)
  if (T.g <= 0.015) discard;
  float curbBand = smoothstep(0.64, 0.76, absS);
  vec3 roadAlb = mix(vec3(0.020, 0.022, 0.027), vec3(0.220, 0.225, 0.235), curbBand);
  vec3 roadSurf = atm_display_ground(roadAlb * uSurfaceIrr * uExposure, uSaturation, uSunAltDeg);
  vec3 roadHaze = atm_display(uHazeRadiance * 1.05, uSaturation, uSunAltDeg);
  float hazeMix = clamp(1.0 - T.g * 0.90, 0.0, 1.0);
  vec3 col = mix(roadSurf, roadHaze, hazeMix);
  float distFade = smoothstep(${F_RD_IN0}, ${F_RD_IN1}, vDistM) * (1.0 - smoothstep(${F_RD_OUT0}, ${F_RD_OUT1}, vDistM));
  gl_FragColor = vec4(col, edgeA * distFade * dayVis * 0.92);
}
`;

/**
 * 2026-12-04 불빛 색: 따뜻한 색(호박~연노랑~살짝 차가운 흰색)이 대부분이고, 약 8% 는 다른 색(파랑·초록·빨강·분홍·보라)이
 * 섞입니다(사용자). tone(0..1 난수)에서 두 해시를 더 뽑아 쓰므로 근·중·원거리·먼 도시 점이 같은 규칙입니다.
 */
export const LIGHT_TINT_GLSL = /* glsl */ `
vec3 bf_lightTint(float tone) {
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
`;

/**
 * 원거리(900 m ~ 30 km) 건물들의 층별 야간 불빛 점 스프라이트(낮에는 정점 셰이더에서 즉시 폐기).
 */
export const FAR_BLD_LIGHT_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + LIGHT_HAZE_VERT_GLSL + /* glsl */ `
attribute vec2 aLightSeed;
uniform float uLampPx, uWinRate, uWinGlow, uBeta, uFogExtKm, uGroundGrain, uGroundGrainCell;
varying float vTone, vDistGain, vOrigPx, vDrawPx, vHazeSpread, vPxAreaScale;
void main() {
  vec2 g = vec2(position.x, position.z) - uBldEyeOffset;
  float d = max(length(g), 0.1);
  if (uWinGlow <= 0.001 || uWinRate <= 0.0 || aLightSeed.x >= uWinRate || d < ${F_BLD_MIN} || d > ${F_BLD_MAX}) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vSlantM = 0.0;
    vOrigPx = 1.0; vDrawPx = 0.0; vHazeSpread = 1.0; vPxAreaScale = 1.0;
    return;
  }
  float r = bf_ringRadius(d) - 0.38;
  float h = bf_groundElev(g) + position.y;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  vDistM = d; vTone = aLightSeed.y;
  float dzM = h - eyeElevM - gp_drop(d);
  vSlantM = sqrt(d * d + dzM * dzM);
  gl_Position = projectionMatrix * viewMatrix * (modelMatrix * vec4(p, 1.0));
  float zoomScale = clamp(projectionMatrix[1][1] / 1.73205, 0.28, 3.0);
  float zoomMaxBoost = clamp(sqrt(max(1.0, zoomScale)), 1.0, 1.85);
  float szRaw = uLampPx * (4000.0 / max(d, ${F_BLD_MIN})) * zoomScale;
  float minPx = 1.25 * uLampPx;
  float maxPx = 5.8 * uLampPx * zoomMaxBoost;
  float basePx = clamp(szRaw, minPx, maxPx);
  float origPx = min(basePx * lh_hazeSpread(d * 0.001, 1.25, uBeta, uFogExtKm, 2.6), 13.5 * uLampPx * zoomMaxBoost);
  float padPx = uGroundGrain > 0.5 ? min(uGroundGrainCell * 0.5, origPx * 0.35 + uGroundGrainCell * 0.25) : 0.0;
  gl_PointSize = origPx + padPx;
  vOrigPx = origPx; vDrawPx = gl_PointSize;
  vHazeSpread = origPx / max(basePx, 0.001);
  // 줌 배율(0.5x~3x) 및 원거리에서 최소 픽셀 하한에 걸린 스프라이트의 가산 에너지 밀도 보존
  vPxAreaScale = pow(max(1e-4, min(1.0, szRaw / max(basePx, 0.001))), 1.05);
  vDistGain = lh_distFalloff(d);
}
`;
export const FAR_BLD_LIGHT_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${LIGHT_TINT_GLSL}
${GRAIN_JITTER_GLSL}
${LIGHT_HAZE_FRAG_GLSL}
${TERRAIN_DIST_OCCLUDE_GLSL}
varying float vDistM, vSlantM, vTone, vDistGain, vOrigPx, vDrawPx, vHazeSpread, vPxAreaScale;
uniform float uWinGlow, uBeta, uFogExtKm, uAngstrom, uElevScale;
void main() {
  if (uWinGlow <= 0.001 || vDistM < ${F_BLD_MIN}) discard;
  if (bf_isBehindTerrain(vSlantM, true)) discard;
  vec2 q = (gl_PointCoord - 0.5) * (2.0 * vDrawPx / max(vOrigPx, 1.0));
  if (uGroundGrain > 0.5) {
    float distR = mix(0.14, 0.30, exp(-max(vDistM * 0.001 - 1.5, 0.0) / 8.0));
    float szR = distR * (0.40 + 0.60 * smoothstep(2.0, 7.0, vOrigPx));
    vec2 dPx = bf_grainDeltaPx(szR, 3.0);
    q += vec2(dPx.x, -dPx.y) * (2.0 / max(vOrigPx, 1.0));
  }
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  LightHazeAtten hz = lh_eval(vDistM * 0.001, 1.25, uBeta, uFogExtKm, uAngstrom, uElevScale);
  if (hz.alive <= 0.001) discard;
  float r2Core = r2 * vHazeSpread * vHazeSpread;
  float edgeBlur = smoothstep(10000.0, 14500.0, vDistM);
  float coreExp = mix(mix(10.5, 4.2, hz.hazeAmt), mix(7.8, 3.6, hz.hazeAmt), edgeBlur);
  float core = exp(-r2Core * coreExp) * mix(1.0, 0.48, hz.hazeAmt);
  float halo = exp(-r2Core * mix(3.6, 1.35, hz.hazeAmt)) * (0.50 + 0.38 * hz.hazeAmt);
  float scHalo = lh_scatterProfile(r2, vHazeSpread) * 0.34;
  vec3 Tsum = (core + halo) * hz.Tdirect + scHalo * hz.Tscatter;
  if (dot(Tsum, vec3(1.0)) <= 0.001) discard;
  float fade = smoothstep(${F_BLD_IN0}, ${F_BLD_IN1}, vDistM) * (1.0 - smoothstep(${F_BLD_OUT0}, ${F_BLD_OUT1}, vDistM));
  float midBoost = mix(1.45, 1.15, smoothstep(1200.0, 6500.0, vDistM));
  float gLum = uGroundGrain > 0.5 ? clamp(1.0 + bf_grainCellNoise(3.7) * 0.06, 0.94, 1.06) : 1.0;
  gl_FragColor = vec4(lh_lightTint(vTone) * Tsum * lh_toneLuminance(vTone) * uWinGlow * midBoost * fade * vDistGain * vPxAreaScale * gLum, 1.0);
}
`;

