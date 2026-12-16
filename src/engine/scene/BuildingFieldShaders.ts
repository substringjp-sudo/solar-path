/**
 * BuildingFieldShaders.ts — 근·원거리 건물 매스 · 야간 창문 · 가로등 · 원거리 도시 불빛 GLSL 셰이더 모음.
 * BuildingField.ts 에서 GPU 셰이더 문자열을 분리해 관리합니다.
 */
import { DEM_GLSL, demGlsl } from '../../utils/terrain/demTiles';
import { ATMOSPHERE_GLSL, GROUND_DISPLAY_GLSL } from '../../utils/weather/atmosphere';
import {
  GROUND_PROJECT_GLSL,
  RADIUS_FAR,
  RADIUS_NEAR,
  RADIUS_REF_FAR_M,
  RADIUS_REF_NEAR_M,
} from './groundProjection';
import { TERRAIN_DIST_GLSL } from './SceneComposer';
import { LIT2_ENCODE_GLSL } from './terrainLook';
import { GROUND_AERIAL_LUT_GLSL } from '../atmosphere/brunetonAerialGlsl';
import { WINDOW_CELL_M } from '../../utils/buildings/buildingTiles';
import { LIGHT_HAZE_FRAG_GLSL, LIGHT_HAZE_VERT_GLSL } from './lightHazeGlsl';

export const BUILDING_VERT = /* glsl */ `
precision highp float;
${DEM_GLSL}
${demGlsl('demEye')}
${demGlsl('demFar')}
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
varying float vStyle;
varying vec2  vGroundRel;
varying float vLocalH;
varying vec2  vWeatherUv;
varying float vWeatherIn;

float bf_groundAtEye() {
  if (uDemEyeValid > 0.5) return demEye_elevationAt(vec2(0.0));
  return uDemValid > 0.5 ? dem_elevationAt(vec2(0.0)) : uObsElevM;
}

float bf_fineWeight(vec2 g) {
  if (uDemValid < 0.5) return 0.0;
  float rp = dem_probeRadiusM();
  return 1.0 - smoothstep(rp * uBlendInner, rp * 0.98, length(g));
}

float bf_groundElev(vec2 g) {
  bool hasFine = uDemValid > 0.5;
  bool hasFar = uDemFarValid > 0.5;
  if (!hasFine && !hasFar) return uObsElevM;
  if (!hasFar) return dem_elevationAt(g);
  if (!hasFine) return demFar_elevationDespiked(g);
  float w = bf_fineWeight(g);
  if (w <= 0.001) return demFar_elevationDespiked(g);
  if (w >= 0.999) return dem_elevationAt(g);
  return mix(demFar_elevationDespiked(g), dem_elevationAt(g), w);
}

float bf_ringRadius(float distM) {
  float t = log(max(distM, ${RADIUS_REF_NEAR_M.toFixed(1)}) / ${RADIUS_REF_NEAR_M.toFixed(1)})
          / log(${RADIUS_REF_FAR_M.toFixed(1)} / ${RADIUS_REF_NEAR_M.toFixed(1)});
  return ${RADIUS_NEAR.toFixed(1)} + ${(RADIUS_FAR - RADIUS_NEAR).toFixed(1)} * clamp(t, 0.0, 1.0);
}

void main() {
  #ifdef TERRAIN_WINDOW_OUT
  if (abs(normal.y) > 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  #endif
  vec2 g = vec2(position.x, position.z) - uBldEyeOffset;
  float d = max(length(g), 0.1);
  float r = bf_ringRadius(d);

  // 건물 중심 지반 고도에 상대 높이(position.y)를 더해 경사지 위에서도 옥상이 수평을 유지
  vec2 gCenter = aGroundPos - uBldEyeOffset;
  float baseElevM = bf_groundElev(gCenter);
  float h = baseElevM + position.y;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;

  vec3 p = gp_project(g, h, eyeElevM, r);
  float dzM = h - eyeElevM - gp_drop(d);
  vSlantM = sqrt(d * d + dzM * dzM);
  vDistM = d;
  vNormalW = normalize(normal);
  vViewDir = normalize(p);
  vBuildPos = aGroundPos;
  vWallCoord = aWallCoord;
  vStyle = aStyle;
  vGroundRel = g;
  vLocalH = position.y;
  vWeatherUv = dem_uv(gCenter);
  vWeatherIn = uDemValid > 0.5 ? dem_inside(gCenter) : 0.0;

  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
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
  if (uLampGlow <= 0.005 || d < 240.0 || d > 30500.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vOrigPx = 1.0; vDrawPx = 0.0; vHazeSpread = 1.0; vPxAreaScale = 1.0;
    return;
  }
  float r = bf_ringRadius(d) - 0.02;
  float h = bf_groundElev(g) + position.y;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  vDistM = d;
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
varying float vDistM, vElevSin, vDistGain, vOrigPx, vDrawPx, vHazeSpread, vPxAreaScale;
uniform float uLampGlow, uBeta, uFogExtKm, uAngstrom, uElevScale;
void main() {
  if (uLampGlow <= 0.005 || vDistM < 240.0 || vDistM > 30500.0) discard;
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
  float fade = (1.0 - smoothstep(26000.0, 30500.0, vDistM)) * smoothstep(240.0, 330.0, vDistM);
  float gLum = uGroundGrain > 0.5 ? clamp(1.0 + bf_grainCellNoise(2.7) * 0.16, 0.84, 1.16) : 1.0;
  gl_FragColor = vec4(col * uLampGlow * fade * skyGuard * vDistGain * vPxAreaScale * gLum, 1.0);
}
`;

/**
 * 주간 중·원거리(820 m ~ 26 km) 연속 도로 리본 셰이더 — 지형 위(+0.35 m, r - 0.04)에 깔리고
 * 원거리 건물 실루엣(r - 0.08)보다 먼저 그려져 건물 사이로 도로망이 자연스럽게 이어집니다.
 */
export const FAR_ROAD_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + /* glsl */ `
attribute vec3 aRoadOffset;
uniform float uSunAltDeg;
varying float vRoadSide;
void main() {
  vec2 gCenter = vec2(position.x, position.z) - uBldEyeOffset;
  float d = max(length(gCenter), 0.1);
  if (d < 820.0 || d > 26500.0 || uSunAltDeg < -5.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vDistM = 0.0;
    vRoadSide = 0.0;
    return;
  }
  float sideSign = aRoadOffset.z < 0.0 ? -1.0 : 1.0;
  float effHalfW = max(abs(aRoadOffset.z), d * 0.00145);
  vec2 g = gCenter + aRoadOffset.xy * (sideSign * effHalfW);
  float dV = max(length(g), 0.1);
  float r = bf_ringRadius(dV) - 0.04;
  float h = bf_groundElev(g) + 0.35;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  vDistM = dV;
  vRoadSide = sideSign;
  gl_Position = projectionMatrix * viewMatrix * (modelMatrix * vec4(p, 1.0));
}
`;
export const FAR_ROAD_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${GROUND_DISPLAY_GLSL}
varying float vDistM;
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
  float dayVis = smoothstep(-5.0, 1.5, uSunAltDeg);
  if (dayVis <= 0.005 || vDistM < 820.0 || vDistM > 26500.0) discard;
  float absS = abs(vRoadSide);
  float edgeA = 1.0 - smoothstep(0.82, 1.0, absS);
  if (edgeA <= 0.01) discard;
  float dKm = vDistM / 1000.0;
  float effKm = dKm * (1.1 + max(0.0, uBeta - 0.026) * 6.0);
  vec3 T = atm_aerialTransmittance(effKm, 0.0, uBeta, uAngstrom, uElevScale) * exp(-uFogExtKm * 0.35 * dKm);
  if (T.g <= 0.015) discard;
  float curbBand = smoothstep(0.68, 0.84, absS);
  vec3 roadAlb = mix(vec3(0.020, 0.022, 0.027), vec3(0.052, 0.053, 0.056), curbBand);
  vec3 roadSurf = atm_display_ground(roadAlb * uSurfaceIrr * uExposure, uSaturation, uSunAltDeg);
  vec3 roadHaze = atm_display(uHazeRadiance * 1.05, uSaturation, uSunAltDeg);
  float hazeMix = clamp(1.0 - T.g * 0.90, 0.0, 1.0);
  vec3 col = mix(roadSurf, roadHaze, hazeMix);
  float distFade = smoothstep(820.0, 1280.0, vDistM) * (1.0 - smoothstep(19500.0, 26000.0, vDistM));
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
  if (uWinGlow <= 0.001 || uWinRate <= 0.0 || aLightSeed.x >= uWinRate || d < 900.0 || d > 30500.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vOrigPx = 1.0; vDrawPx = 0.0; vHazeSpread = 1.0; vPxAreaScale = 1.0;
    return;
  }
  float r = bf_ringRadius(d) - 0.14;
  float h = bf_groundElev(g) + position.y;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  vDistM = d; vTone = aLightSeed.y;
  gl_Position = projectionMatrix * viewMatrix * (modelMatrix * vec4(p, 1.0));
  float zoomScale = clamp(projectionMatrix[1][1] / 1.73205, 0.28, 3.0);
  float zoomMaxBoost = clamp(sqrt(max(1.0, zoomScale)), 1.0, 1.85);
  float szRaw = uLampPx * (4000.0 / max(d, 900.0)) * zoomScale;
  float minPx = 1.65 * uLampPx;
  float maxPx = 5.8 * uLampPx * zoomMaxBoost;
  float basePx = clamp(szRaw, minPx, maxPx);
  float origPx = min(basePx * lh_hazeSpread(d * 0.001, 1.25, uBeta, uFogExtKm, 2.6), 13.5 * uLampPx * zoomMaxBoost);
  float padPx = uGroundGrain > 0.5 ? min(uGroundGrainCell * 0.5, origPx * 0.35 + uGroundGrainCell * 0.25) : 0.0;
  gl_PointSize = origPx + padPx;
  vOrigPx = origPx; vDrawPx = gl_PointSize;
  vHazeSpread = origPx / max(basePx, 0.001);
  // 줌 배율(0.5x~3x) 및 원거리에서 최소 픽셀 하한에 걸린 스프라이트의 가산 에너지 밀도 보존
  vPxAreaScale = pow(min(1.0, szRaw / max(basePx, 0.001)), 1.30);
  vDistGain = lh_distFalloff(d);
}
`;
export const FAR_BLD_LIGHT_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${LIGHT_TINT_GLSL}
${GRAIN_JITTER_GLSL}
${LIGHT_HAZE_FRAG_GLSL}
varying float vDistM, vTone, vDistGain, vOrigPx, vDrawPx, vHazeSpread, vPxAreaScale;
uniform float uWinGlow, uBeta, uFogExtKm, uAngstrom, uElevScale;
void main() {
  if (uWinGlow <= 0.001 || vDistM < 900.0) discard;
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
  float core = exp(-r2Core * mix(10.5, 4.2, hz.hazeAmt)) * mix(1.0, 0.48, hz.hazeAmt);
  float halo = exp(-r2Core * mix(3.6, 1.35, hz.hazeAmt)) * (0.50 + 0.38 * hz.hazeAmt);
  float scHalo = lh_scatterProfile(r2, vHazeSpread) * 0.34;
  vec3 Tsum = (core + halo) * hz.Tdirect + scHalo * hz.Tscatter;
  if (dot(Tsum, vec3(1.0)) <= 0.001) discard;
  float fade = smoothstep(900.0, 1020.0, vDistM) * (1.0 - smoothstep(26000.0, 30500.0, vDistM));
  float midBoost = mix(1.45, 1.15, smoothstep(1200.0, 6500.0, vDistM));
  float gLum = uGroundGrain > 0.5 ? clamp(1.0 + bf_grainCellNoise(3.7) * 0.06, 0.94, 1.06) : 1.0;
  gl_FragColor = vec4(lh_lightTint(vTone) * Tsum * lh_toneLuminance(vTone) * uWinGlow * midBoost * fade * vDistGain * vPxAreaScale * gLum, 1.0);
}
`;

/**
 * 원거리(900 m ~ 30 km) 건물의 세로 실루엣 띠 — 낮에는 밝은 대기광·연무에 자연스럽게 묻히고, 밤에는 아주 어두운 암회색/검은색으로 어둠에 묻히며 불빛 점 뒤 배경을 가립니다.
 */
export const FAR_BLD_SIL_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + /* glsl */ `
attribute float aSide;
uniform float uWinGlow;
varying float vSide;
varying vec2 vBldPos;
varying float vLocalY;
void main() {
  vec2 g = vec2(position.x, position.z) - uBldEyeOffset;
  float d = max(length(g), 0.1);
  if (d < 900.0 || d > 30500.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // 지형(bf_ringRadius)보다 앞(-0.08), 원거리 도로(-0.04)보다 앞, 자기 불빛 점(-0.14)보다는 뒤에 배치합니다.
  float r = bf_ringRadius(d) - 0.08;
  float h = bf_groundElev(g) + position.y;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  float sideSign = aSide < 0.0 ? -1.0 : 1.0;
  float halfWidthM = abs(aSide) > 0.01 ? abs(aSide) : 12.0;
  float pxDiam = clamp(3400.0 / max(d, 900.0), 2.0, 5.4);
  float minPxScale = smoothstep(0.0, 4.0, halfWidthM);
  float zoomInv = 1.0 / max(1.0, projectionMatrix[1][1] / 1.73205);
  float halfRad = max(halfWidthM / max(d, 900.0), pxDiam * 0.00058 * minPxScale * zoomInv);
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
void main() {
  float dSideX = clamp(dFdx(vSide), -0.5, 0.5);
  float dSideY = clamp(dFdy(vSide), -0.5, 0.5);
  if (vDistM < 900.0 || abs(vSide) > 0.92) discard;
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
  float fade = smoothstep(900.0, 1020.0, vDistM) * (1.0 - smoothstep(25000.0, 30500.0, vDistM));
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
  float sideAngle = clamp(sideSample, -0.72, 0.72) * 0.78;
  vec2 nHoriz = normalize(faceFwd * cos(sideAngle) + faceRight * sin(sideAngle));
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
${TERRAIN_DIST_GLSL}
${LIT2_ENCODE_GLSL}
${GRAIN_JITTER_GLSL}
varying float vDistM;
varying float vSlantM;
varying float vSide;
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

layout(location = 1) out highp vec4 pc_fragColor1;
layout(location = 2) out highp vec4 pc_fragColor2;

void main() {
  float dSideX = clamp(dFdx(vSide), -0.5, 0.5);
  float dSideY = clamp(dFdy(vSide), -0.5, 0.5);
  if (vDistM < 900.0 || vDistM > 30500.0 || abs(vSide) > 0.92) discard;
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
  float sideAngle = clamp(sideSample, -0.72, 0.72) * 0.78;
  vec2 nXZ = normalize(faceFwd * cos(sideAngle) + faceRight * sin(sideAngle));
  vec3 n = vec3(nXZ.x, 0.0, nXZ.y);

  float sunLum = dot(uSunRadiance, vec3(0.2126, 0.7152, 0.0722));
  float surfLum = dot(uSurfaceIrr, vec3(0.2126, 0.7152, 0.0722));
  float moonLum = dot(uMoonRadiance, vec3(0.2126, 0.7152, 0.0722));
  float moonShare = moonLum / max(max(sunLum, surfLum) + moonLum, 1e-6);

  float cloudT = clamp(1.0 - uOvercast, 0.05, 1.0);
  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
  float ndl = max(0.0, dot(n, sun));
  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad), sin(uMoonAltRad), -cos(uMoonAltRad) * cos(uMoonAzRad));
  float moonAltFade = smoothstep(-0.02, 0.02, uMoonAltRad);
  float ndlMoon = max(0.0, dot(n, moon)) * moonAltFade;
  float litDirect = clamp(mix(ndl, ndlMoon, moonShare), 0.0, 1.0);

  vec2 bSeed = fract(vBldPos * 0.0173) * 97.0;
  float bTone = fract(sin(dot(bSeed, vec2(127.1, 311.7))) * 43758.5453);
  float bWarm = fract(sin(dot(bSeed, vec2(269.5, 183.3))) * 43758.5453);
  vec3 bldAlb = mix(vec3(0.148, 0.145, 0.140), vec3(0.122, 0.128, 0.138), bWarm) * (0.88 + 0.24 * bTone);
  float hGrad = 0.74 + 0.30 * smoothstep(0.0, 32.0, vLocalY);
  vec3 litAlb = bldAlb * hGrad;

  vec2 cDir = normalize(uCityDirXZ + vec2(1e-5));
  vec2 cPerp = vec2(-cDir.y, cDir.x);
  float wallAz = 0.80 + 0.44 * dot(nXZ, cDir) + 0.18 * dot(nXZ, cPerp);
  float rawWallHemi = clamp(0.62 * wallAz * hGrad, 0.36, 1.12);
  float skyHemi = mix(rawWallHemi, max(rawWallHemi, 0.68), clamp(uOvercast, 0.0, 1.0) * 0.70);
  float bldHeightCode = clamp(0.02 + 0.88 * clamp(vLocalY / 36.0, 0.0, 1.0), 0.02, 0.90);

  float fillGeo = clamp((dot(n, sun) + 0.6) / 1.6, 0.0, 1.0);
  float fillFlat = clamp((sin(uSunAltRad) + 0.6) / 1.6, 0.05, 1.0);
  float fill = (1.0 - cloudT) * 0.45 * clamp(fillGeo / fillFlat, 0.0, 2.0);
  float nightW = smoothstep(0.035, -0.105, uSunAltRad);
  float bldSpatial = clamp(0.42 + 0.24 * clamp(wallAz - 0.5, 0.0, 0.9), 0.0, 1.0);
  fill = mix(fill, bldSpatial, nightW);

  gl_FragColor = vec4(sqrt(clamp(litAlb, 0.0, 1.0)), litDirect);
  pc_fragColor1 = lit2Encode(skyHemi, bldHeightCode, fill, 1.0 - cloudT);
  vec4 bldDist = terrainDistEncode(vSlantM / 1000.0);
  bldDist.b = 0.4;
  pc_fragColor2 = bldDist;
}
`;

/**
 * 원거리(900 m ~ 25 km) 직선 건물(silGeo) 재사용 그림자 투영 패스:
 * 새 지오메트리 없이 기존 실루엣 쿼드의 상단 정점(position.y)만 광원 반대 수평 방향으로
 * DEM 경사면 보정 투영(y / tan(alt))하고, LAYER_TERRAIN_LIT MRT 의 Attachment 0 알파(litDirect)만
 * CustomBlending(dstA *= 1 - shadow)으로 감쇠해 하늘 확산광·구름 그림자·Bruneton 공기원근이 지형과 1:1로 유지됩니다.
 */
export const FAR_BLD_SHADOW_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + /* glsl */ `
attribute float aSide;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform vec3  uSunRadiance;
uniform vec3  uSurfaceIrr;
uniform vec3  uMoonRadiance;
uniform float uOvercast;
varying float vSide;
varying float vShLen;
varying float vShadowVis;
void main() {
  vec2 g0 = vec2(position.x, position.z) - uBldEyeOffset;
  float d0 = max(length(g0), 0.1);
  if (d0 < 900.0 || d0 > 26000.0) {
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

  float cloudT = clamp(1.0 - uOvercast, 0.05, 1.0);
  float altFade = smoothstep(0.002, 0.045, lightAlt);
  float shadowVis = altFade * smoothstep(0.06, 0.85, cloudT) * smoothstep(0.05, 0.35, directShare);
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
  float halfW = abs(aSide) > 0.01 ? abs(aSide) : 10.0;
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

layout(location = 1) out highp vec4 pc_fragColor1;
layout(location = 2) out highp vec4 pc_fragColor2;

void main() {
  if (vDistM < 900.0 || vDistM > 26000.0 || vShadowVis <= 0.005) discard;
  float edgeSoft = 1.0 - smoothstep(0.55, 1.0, abs(vSide));
  if (edgeSoft <= 0.005) discard;
  float distFade = smoothstep(900.0, 1020.0, vDistM) * (1.0 - smoothstep(18000.0, 25000.0, vDistM));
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
uniform float uLampPx, uWinRate, uCityGlow, uBeta, uFogExtKm, uGroundGrain, uGroundGrainCell;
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
                     smoothstep(900.0, 1500.0, d) * (1.0 - smoothstep(12000.0, 15500.0, d)), aMid);
  if (uCityGlow <= 0.001 || aLightSeed.x >= keep || vis <= 0.002 || nearIn <= 0.002) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    vOrigPx = 1.0; vDrawPx = 0.0; vHazeSpread = 1.0; vPxAreaScale = 1.0;
    return;
  }
  float r = aMid > 0.5 ? bf_ringRadius(d) - 0.06 : 471.0;
  vec3 p = gp_project(g, h, eyeElevM, r);
  vDistM = d; vTone = aLightSeed.y; vAmp = aAmp * vis * nearIn;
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
  vPxAreaScale = pow(min(1.0, szRaw / max(basePx, 0.001)), 1.80);
  vDistGain = lh_distFalloff(d);
}
`;
export const CITY_LIGHT_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${LIGHT_TINT_GLSL}
${GRAIN_JITTER_GLSL}
${LIGHT_HAZE_FRAG_GLSL}
varying float vDistM, vTone, vAmp, vDistGain, vOrigPx, vDrawPx, vHazeSpread, vPxAreaScale;
uniform float uCityGlow, uBeta, uFogExtKm, uAngstrom, uElevScale;
void main() {
  if (uCityGlow <= 0.001 || vAmp <= 0.002) discard;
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

/** 근·중거리(400 m 이내) 3D 가로등(기둥·팔·갓·전구) 셰이더 — urbanMask 도로와 동일한 uUrbanEyeOffset 기준. */
export const LAMP_3D_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + /* glsl */ `
attribute vec2 aLampXZ;
attribute vec2 aLampDir;
attribute float aPart;
varying float vPart;
varying float vLocalY;
void main() {
  vec2 gCenter = aLampXZ - uUrbanEyeOffset;
  float dCenter = length(gCenter);
  if (dCenter > 400.0 || dCenter < 0.4) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float scaleFade = 1.0 - smoothstep(300.0, 400.0, dCenter);
  vec2 fDir = length(aLampDir) > 0.1 ? normalize(aLampDir) : vec2(1.0, 0.0);
  vec2 rDir = vec2(-fDir.y, fDir.x);
  vec3 localPos = position * scaleFade;
  vec2 worldXZ = localPos.x * fDir + localPos.z * rDir;
  vec2 g = gCenter + worldXZ;
  float d = max(length(g), 0.1);
  float r = bf_ringRadius(d);
  float baseElevM = bf_groundElev(gCenter);
  float h = baseElevM + localPos.y;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  vDistM = d;
  vPart = aPart;
  vLocalY = position.y;
  vNormalW = normalize(vec3(
    normal.x * fDir.x + normal.z * rDir.x,
    normal.y,
    normal.x * fDir.y + normal.z * rDir.y
  ));
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;
export const LAMP_3D_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${GROUND_DISPLAY_GLSL}
${GRAIN_JITTER_GLSL}
varying vec3  vNormalW;
varying float vDistM;
varying float vPart;
varying float vLocalY;
uniform float uLampGlow;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uSunAltDeg;
uniform vec3  uSurfaceIrr;
uniform vec3  uSunRadiance;
uniform float uExposure;
uniform float uSaturation;
uniform float uBeta;
uniform float uFogExtKm;
uniform float uAngstrom;
uniform float uElevScale;
void main() {
  float dLYx = clamp(dFdx(vLocalY), -1.0, 1.0);
  float dLYy = clamp(dFdy(vLocalY), -1.0, 1.0);
  vec3 n = normalize(vNormalW);
  float dKm = vDistM / 1000.0;
  float fogExcess = max(0.0, uBeta - 0.026);
  vec3 T = atm_aerialTransmittance(dKm * (4.8 + fogExcess * 46.0), 0.0, uBeta, uAngstrom, uElevScale) * exp(-uFogExtKm * dKm);
  float fogAlpha = clamp(T.g, 0.0, 1.0);
  if (fogAlpha <= 0.01) discard;
  float localYSample = vLocalY;
  float gMod = 1.0;
  if (uGroundGrain > 0.5) {
    vec2 dPx = bf_grainDeltaPx(0.65, 5.0);
    localYSample = vLocalY + dLYx * dPx.x + dLYy * dPx.y;
    gMod = clamp(1.0 + bf_grainCellNoise(5.3) * 0.18, 0.82, 1.18);
  }
  if (vPart > 0.5) {
    vec3 dayCol = vec3(0.42, 0.44, 0.48) * uSurfaceIrr;
    vec3 bulbEmit = vec3(1.00, 0.78, 0.42) * (0.65 + 1.35 * uLampGlow) * step(0.001, uLampGlow);
    vec3 col = dayCol + bulbEmit;
    gl_FragColor = vec4((atm_display_ground(col * uExposure, uSaturation, uSunAltDeg) + bulbEmit * 0.45) * gMod, fogAlpha);
    return;
  }
  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
  float ndl = max(0.0, dot(n, sun));
  float sunUp = max(0.0, sin(uSunAltRad));
  vec3 directFlat = (uSunRadiance * sunUp) / 3.14159265;
  vec3 skyIrr = max(vec3(0.0), uSurfaceIrr - directFlat);
  vec3 directLit = (uSunRadiance * ndl) / 3.14159265;
  vec3 metalAlb = vec3(0.055, 0.055, 0.058) * (0.78 + 0.22 * n.y);
  vec3 col = metalAlb * (skyIrr + directLit);
  float hoodUnder = smoothstep(8.30, 8.60, localYSample) * max(0.0, -n.y);
  vec3 hoodBounce = vec3(0.32, 0.23, 0.12) * uLampGlow * hoodUnder * 0.45;
  vec3 nightSilhouette = vec3(0.022, 0.023, 0.026) * uLampGlow * (0.75 + 0.25 * max(0.0, n.y));
  gl_FragColor = vec4((atm_display_ground(col * uExposure, uSaturation, uSunAltDeg) + nightSilhouette + hoodBounce) * gMod, fogAlpha);
}
`;

export const BUILDING_FRAG = /* glsl */ `
precision highp float;

uniform float uEyeHeightM;
uniform float uFlatFacade;   // 1 = 십자 점묘 얼룩 없이 매끈한 면(땅 알갱이 켬)
uniform vec2  uBldEyeOffset;
uniform sampler2D uBldHeightTex;
uniform float uBldHeightValid;
uniform float uBldHeightHalfM;
uniform float uSnowCover;
uniform float uSnowLineM;
uniform float uSnowBeltM;
uniform float uObsElevM;
uniform sampler2D uSurfaceWeatherTex;
uniform float uSurfaceWeatherValid;

varying vec3  vNormalW;
varying float vDistM;
varying float vSlantM;
varying vec3  vViewDir;
// 건물 자리(건물마다 다른 씨앗). 창문·빛 판·기본 세 갈래가 모두 씁니다 — 2026-11-18 전에는 창문 갈래에만 선언돼
// 빛 판·기본 갈래 셰이더가 컴파일되지 않아(bSeed 미선언) 외벽이 통째로 안 그려졌습니다.
varying vec2  vBuildPos;
varying vec4  vWallCoord;
varying float vStyle;
varying vec2  vGroundRel;
varying float vLocalH;
varying vec2  vWeatherUv;
varying float vWeatherIn;

float bf_sampleBldHeight(vec2 g) {
  if (uBldHeightValid < 0.5) return 0.0;
  vec2 bUv = (g + uBldEyeOffset + uBldHeightHalfM) / max(1.0, 2.0 * uBldHeightHalfM);
  if (bUv.x <= 0.002 || bUv.x >= 0.998 || bUv.y <= 0.002 || bUv.y >= 0.998) return 0.0;
  vec4 t = texture2D(uBldHeightTex, bUv);
  return (t.r + t.g) * 255.0 + t.b;
}

float bf_neighborBuildingShadow(vec2 g0, float hLocal0, vec2 lightHoriz, float lightAltRad, float directVis) {
  float vis = clamp(directVis, 0.0, 1.0);
  int nSteps = int(ceil(8.0 * vis));
  if (nSteps <= 0 || uBldHeightValid < 0.5 || lightAltRad <= 0.002 || vDistM > 750.0) return 0.0;
  float distFade = 1.0 - smoothstep(550.0, 750.0, vDistM);
  float tanAlt = tan(clamp(lightAltRad, 0.002, 1.54));
  float sec2 = 1.0 + tanAlt * tanAlt;
  float maxSpan = clamp((240.0 - hLocal0) / max(tanAlt, 0.12), 36.0, 336.0);
  float bestShade = 0.0;
  float invN = 1.0 / float(nSteps);
  for (int i = 0; i < 8; i++) {
    if (i >= nSteps) break;
    float u = (float(i) + 0.4) * invN;
    float t = 10.0 + maxSpan * (0.08 * u + 0.92 * u * u);
    vec2 g = g0 + lightHoriz * t;
    if (length((g + uBldEyeOffset) - vBuildPos) < 8.0) continue;
    float bh = bf_sampleBldHeight(g);
    if (bh > hLocal0 + 1.5) {
      float slopeDiff = (bh - hLocal0) / t - tanAlt;
      float penTan = (0.006 + 0.000035 * t) * sec2;
      float sh = smoothstep(-penTan, penTan, slopeDiff);
      if (sh > bestShade) {
        bestShade = sh;
        if (bestShade >= 0.995) break;
      }
    }
  }
  return bestShade * distFade * vis;
}

float bf_hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float bf_crossImpulse(vec2 q, float seed) {
  vec3 p3 = fract(vec3(q.xy, seed) * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  float h = fract((p3.x + p3.y) * p3.z);
  return smoothstep(0.68, 0.96, h) - smoothstep(0.68, 0.96, 1.0 - h);
}

/**
 * 9-tap 십자(+) 커널 컨볼루션: 대각선(±1, ±1) 가중치는 0으로 두고 중심(0,0)과 상하좌우 팔(±1, ±2)만 합산해
 * 각 시드마다 뚜렷한 십자(+) 무늬가 찍히고 이웃한 십자 무늬들이 서로 겹쳐지는 구름 특유의 직조 질감을 만듭니다.
 */
float bf_crossLayer(vec2 coord, float seed) {
  vec2 p = floor(coord);
  float c  = bf_crossImpulse(p, seed);
  float arm1 = bf_crossImpulse(p + vec2(1.0, 0.0), seed)
             + bf_crossImpulse(p - vec2(1.0, 0.0), seed)
             + bf_crossImpulse(p + vec2(0.0, 1.0), seed)
             + bf_crossImpulse(p - vec2(0.0, 1.0), seed);
  float arm2 = bf_crossImpulse(p + vec2(2.0, 0.0), seed)
             + bf_crossImpulse(p - vec2(2.0, 0.0), seed)
             + bf_crossImpulse(p + vec2(0.0, 2.0), seed)
             + bf_crossImpulse(p - vec2(0.0, 2.0), seed);
  return clamp(c * 0.95 + arm1 * 0.62 + arm2 * 0.30, -1.35, 1.35);
}

float bf_crossWeave(vec2 wallXY, float distM, float seed) {
  float cellM = clamp(0.28 + distM * 0.00055, 0.28, 1.15);
  vec2 uv0 = wallXY / cellM;
  vec2 uv1 = wallXY / (cellM * 1.75) + vec2(17.3, 29.7);
  return (bf_crossLayer(uv0, seed) * 0.64 + bf_crossLayer(uv1, seed + 13.7) * 0.36);
}

/**
 * 2026-11-27 볼륨 구름 특유의 십자(+) 무늬가 겹쳐진 거친 스티플 질감을 입힌 미니멀 건축 매스 재질 계산.
 * 인위적인 주간 검은 창문 격자나 계단식 포스터라이징 단차 없이 깔끔한 건축 매스를 유지하면서,
 * 상하좌우 십자(+) 커널이 2겹의 스케일로 겹쳐지는 표면 직조감으로 구름과 이질감 없이 어우러지게 합니다.
 */
void bf_facadeMaterial(
  vec3 n,
  vec2 bSeed,
  float bTone,
  float bWarm,
  float detailFade,
  out vec3 outMatAlb,
  out float outGlassMask,
  out float outGroundAo
) {
  outMatAlb = vec3(0.20, 0.205, 0.215);
  outGlassMask = 0.0;
  outGroundAo = 1.0;

  float distFadeM = 1.0 - smoothstep(950.0, 2400.0, vDistM);
  float massFade = distFadeM;
  float crossFade = distFadeM * mix(1.0, 0.35, uFlatFacade);
  float seedVal = bSeed.x * 1.31 + bSeed.y * 2.17;
  float rawBldSnow = 0.0;
  float bldRainWet = 0.0;
  if (uSurfaceWeatherValid > 0.5 && vWeatherIn > 0.5) {
    vec4 swBld = texture2D(uSurfaceWeatherTex, vWeatherUv);
    rawBldSnow = clamp(swBld.a, 0.0, 0.95);
    bldRainWet = swBld.g;
  } else {
    float elevSnowBld = smoothstep(uSnowLineM - uSnowBeltM, uSnowLineM + uSnowBeltM, uObsElevM) * 0.65;
    rawBldSnow = clamp(max(uSnowCover, elevSnowBld), 0.0, 0.95);
  }
  float bldSnowPatch = smoothstep(1.0 - rawBldSnow * 1.15, 1.0 - rawBldSnow * 0.35 + 0.08, bTone);
  float bldSnow = rawBldSnow * mix(bldSnowPatch, 1.0, smoothstep(0.45, 0.85, rawBldSnow));

  if (abs(n.y) > 0.5) {
    float isSloped = step(n.y, 0.99);
    vec3 flatRoofTone = vStyle < 0.5
      ? mix(vec3(0.115, 0.122, 0.130), vec3(0.108, 0.128, 0.120), bWarm)
      : (vStyle < 1.5
        ? vec3(0.110, 0.118, 0.132)
        : (vStyle < 2.5 ? vec3(0.125, 0.115, 0.105) : vec3(0.100, 0.106, 0.116)));
    vec3 slopedRoofTone = vStyle < 0.5
      ? mix(vec3(0.185, 0.112, 0.088), vec3(0.122, 0.128, 0.138), bWarm)
      : (vStyle < 2.5
        ? mix(vec3(0.172, 0.105, 0.085), vec3(0.132, 0.145, 0.132), bWarm)
        : vec3(0.135, 0.145, 0.160));
    float roofCross = crossFade > 0.001 ? bf_crossWeave(vBuildPos + max(vec2(0.0), vWallCoord.xy), vDistM, seedVal + 7.1) : 0.0;
    outMatAlb = mix(flatRoofTone, slopedRoofTone, isSloped) * (0.93 + 0.14 * bTone);
    outMatAlb *= 1.0 + roofCross * 0.055 * crossFade;
    float roofSnowMask = 0.0;
    if (bldSnow > 0.001 && n.y > 0.25) {
      float roofHold = mix(0.92, 0.74, isSloped) * smoothstep(0.25, 0.72, n.y);
      roofSnowMask = clamp(bldSnow * roofHold * (0.88 + 0.14 * bTone), 0.0, 0.94);
      vec3 roofSnowAlb = vec3(0.42, 0.45, 0.50) * (0.96 + 0.03 * roofCross * crossFade);
      outMatAlb = mix(outMatAlb, roofSnowAlb, roofSnowMask);
    }
    if (bldRainWet > 0.001) {
      outMatAlb *= mix(1.0, 0.76, bldRainWet * (1.0 - roofSnowMask));
    }
    return;
  }

  vec2 rawWall = max(vec2(0.0), vWallCoord.xy);
  float crossStipple = crossFade > 0.001 ? bf_crossWeave(rawWall, vDistM, seedVal) : 0.0;

  float wallY = max(0.0, rawWall.y + crossStipple * 0.35 * crossFade);
  outGroundAo = 0.62 + 0.38 * smoothstep(0.0, 15.0, wallY);
  float wallHAll = max(${WINDOW_CELL_M.toFixed(1)}, vWallCoord.w * ${WINDOW_CELL_M.toFixed(1)});
  float topDistAll = max(0.0, wallHAll - max(0.0, vWallCoord.y));
  float parapetRim = (1.0 - smoothstep(0.0, 0.55, topDistAll)) * massFade;
  float corniceShadow = smoothstep(0.45, 0.78, topDistAll) * (1.0 - smoothstep(0.88, 1.75, topDistAll)) * massFade;
  float verticalLift = 0.74 + 0.30 * smoothstep(0.0, min(32.0, wallHAll), wallY);

  if (vStyle < 0.5) {
    outMatAlb = mix(vec3(0.248, 0.238, 0.222), vec3(0.202, 0.208, 0.218), bWarm) * (0.92 + 0.16 * bTone);
  } else if (vStyle < 1.5) {
    outMatAlb = mix(vec3(0.125, 0.148, 0.178), vec3(0.138, 0.158, 0.172), bWarm) * (0.92 + 0.16 * bTone);
  } else if (vStyle < 2.5) {
    outMatAlb = mix(vec3(0.232, 0.162, 0.128), vec3(0.242, 0.205, 0.168), bWarm) * (0.90 + 0.20 * bTone);
  } else {
    outMatAlb = vec3(0.135, 0.140, 0.150) * (0.92 + 0.16 * bTone);
  }

  outMatAlb *= 1.0 + crossStipple * 0.065 * crossFade;
  outMatAlb *= verticalLift * (1.0 + 0.18 * parapetRim - 0.16 * corniceShadow);
  if (bldSnow > 0.001) {
    float rimSnow = parapetRim * bldSnow * 0.55;
    outMatAlb = mix(outMatAlb, vec3(0.38, 0.41, 0.46), rimSnow);
  }
  if (bldRainWet > 0.001) {
    outMatAlb *= mix(1.0, 0.88, bldRainWet);
  }
}

#ifdef TERRAIN_DIST_OUT
${TERRAIN_DIST_GLSL}
void main() {
  gl_FragColor = terrainDistEncode(vSlantM / 1000.0);
}
#elif defined(TERRAIN_WINDOW_OUT)
${ATMOSPHERE_GLSL}
${LIGHT_TINT_GLSL}
${GRAIN_JITTER_GLSL}
${LIGHT_HAZE_FRAG_GLSL}
uniform float uWinRate, uWinGlow, uBeta, uFogExtKm, uAngstrom, uElevScale;
void main() {
  vec2 dwx = clamp(dFdx(vWallCoord.xy), vec2(-6.0), vec2(6.0));
  vec2 dwy = clamp(dFdy(vWallCoord.xy), vec2(-6.0), vec2(6.0));
  float eyeWinFade = 1.0 - smoothstep(650.0, 950.0, uEyeHeightM);
  if (uWinGlow <= 0.001 || uWinRate <= 0.0 || vDistM > 8500.0 || eyeWinFade <= 0.001) discard;
  if (vWallCoord.x < 0.0 || vWallCoord.y < 0.0 || abs(vNormalW.y) > 0.5) discard;
  float styleRate = vStyle > 2.5 ? uWinRate * 0.15 : uWinRate;
  vec2 wallXY = vWallCoord.xy;
  if (uGroundGrain > 0.5) {
    float grainR = mix(0.10, 0.25, exp(-max(vDistM * 0.001 - 1.5, 0.0) / 4.5));
    vec2 dPx = bf_grainDeltaPx(grainR, 0.0);
    wallXY += dwx * dPx.x + dwy * dPx.y;
  }
  float cellU = wallXY.x / ${WINDOW_CELL_M.toFixed(1)};
  float cellV = wallXY.y / ${WINDOW_CELL_M.toFixed(1)};
  float colIdx = floor(cellU), rowIdx = floor(cellV);
  if (colIdx < 0.0 || colIdx >= vWallCoord.z || rowIdx < 0.0 || rowIdx >= vWallCoord.w) discard;
  float totalWin = vWallCoord.z * vWallCoord.w;
  float rawQuota = totalWin * clamp(styleRate, 0.0, 1.0);
  // 저녁~초야간에는 소형 3D 벽면도 원거리 불빛과 마찬가지로 최소 점등 확률을 보장하고, 심야에는 자연 소등을 유지합니다.
  float litQuota = mix(floor(rawQuota), max(rawQuota, min(totalWin, 1.0) * step(0.15, styleRate)), smoothstep(0.02, 0.08, styleRate));
  if (litQuota < 0.05) discard;
  vec2 bSeed = fract(vBuildPos * 0.0173) * 97.0;
  float seedZ = bSeed.x * 1.31 + bSeed.y * 2.17;
  if (bf_hash13(vec3(colIdx + 1.0, rowIdx + 1.0, seedZ)) >= litQuota / max(1.0, totalWin)) discard;
  LightHazeAtten hz = lh_eval(vDistM * 0.001, 1.25, uBeta, uFogExtKm, uAngstrom, uElevScale);
  if (hz.alive <= 0.001) discard;
  float hazeAmt = hz.hazeAmt;
  float uF = fract(cellU), vF = fract(cellV);
  vec2 cellFw = clamp(vec2(length(dwx), length(dwy)) / ${WINDOW_CELL_M.toFixed(1)}, vec2(0.02), vec2(0.85));
  float fwMax = max(cellFw.x, cellFw.y);
  float farPad = clamp(smoothstep(600.0, 2600.0, vDistM) * 0.06 + fwMax * 0.10, 0.0, 0.10);
  float aaX = clamp(max(vDistM * 0.00055, cellFw.x * 0.60) + hazeAmt * 0.26, 0.02, 0.44);
  float aaY = clamp(max(vDistM * 0.00055, cellFw.y * 0.60) + hazeAmt * 0.26, 0.02, 0.44);
  float xLo = 0.20 - farPad, xHi = 0.80 + farPad, yLo = 0.26 - farPad, yHi = 0.78 + farPad;
  float wx = smoothstep(xLo - aaX, xLo + aaX, uF) * (1.0 - smoothstep(xHi - aaX, xHi + aaX, uF));
  float wy = smoothstep(yLo - aaY, yLo + aaY, vF) * (1.0 - smoothstep(yHi - aaY, yHi + aaY, vF));
  // 실제 창문 면적비(0.60 × 0.52 ≈ 0.31)를 보존해 400~1200 m에서 건물 전체가 흰 덩어리로 과노출되지 않게 합니다.
  float subPxFill = max(smoothstep(1400.0, 3400.0, vDistM), smoothstep(0.38, 0.88, fwMax));
  float paneCore = mix(wx * wy, 0.34, subPxFill) * mix(1.0, 0.45, hazeAmt);
  float wallBleed = 0.0, sillBounce = 0.0;
  float bleedFade = max(1.0 - smoothstep(320.0, 900.0, vDistM), hazeAmt * 0.85);
  if (bleedFade > 0.005) {
    float dPane = length(vec2(max(0.0, max(xLo - uF, uF - xHi)), max(0.0, max(yLo - vF, vF - yHi)) * 1.15));
    wallBleed = exp(-dPane * mix(9.0, 3.0, hazeAmt)) * (1.0 - smoothstep(0.0, mix(0.30, 0.46, hazeAmt), dPane)) * mix(0.16, 0.36, hazeAmt) * bleedFade;
    sillBounce = smoothstep(xLo - 0.06, xLo + 0.02, uF) * (1.0 - smoothstep(xHi - 0.02, xHi + 0.06, uF))
      * smoothstep(yLo - 0.14, yLo - 0.01, vF) * (1.0 - smoothstep(yLo - 0.01, yLo + 0.03, vF)) * 0.20 * bleedFade;
  }
  if (max(paneCore, wallBleed + sillBounce) < 0.006) discard;
  float rTone = bf_hash13(vec3(colIdx + 19.0, rowIdx + 7.0, seedZ * 1.37 + 5.0));
  vec3 winTint = lh_lightTint(rTone);
  float interiorGrad = 0.78 + 0.30 * clamp((vF - yLo) / max(0.05, yHi - yLo), 0.0, 1.0);
  vec3 bleedTint = winTint * vec3(1.08, 0.82, 0.58);
  vec3 finalWinCol = winTint * (paneCore * interiorGrad) * (hz.Tdirect + hz.Tscatter * 0.25)
    + bleedTint * ((wallBleed + sillBounce) * (1.0 - 0.65 * paneCore)) * (hz.Tdirect + hz.Tscatter * 0.55);
  float far3dBalance = mix(0.88, 0.62, smoothstep(900.0, 2600.0, vDistM));
  float lum = lh_toneLuminance(rTone) * uWinGlow * far3dBalance * eyeWinFade * lh_distFalloff(vDistM);
  float distFade = 1.0 - smoothstep(4500.0, 8500.0, vDistM);
  float winCellMod = uGroundGrain > 0.5 ? clamp(1.0 + bf_grainCellNoise(0.7) * 0.05, 0.95, 1.05) : 1.0;
  gl_FragColor = vec4(finalWinCol * lum * distFade * winCellMod, 1.0);
}
#elif defined(TERRAIN_LIT_OUT)
${TERRAIN_DIST_GLSL}
${LIT2_ENCODE_GLSL}

uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform vec3  uSurfaceIrr;
uniform vec3  uSunRadiance;
uniform vec3  uMoonRadiance;
uniform float uOvercast;
uniform vec2  uCityDirXZ;

layout(location = 1) out highp vec4 pc_fragColor1;
layout(location = 2) out highp vec4 pc_fragColor2;

void main() {
  vec3 n = normalize(vNormalW);
  // 존재 여부 스위치가 아니라 태양/하늘 조도 대비 달빛 복사휘도의 실제 물리 비율로 음영·그림자 기여도를 결정
  float sunLum = dot(uSunRadiance, vec3(0.2126, 0.7152, 0.0722));
  float surfLum = dot(uSurfaceIrr, vec3(0.2126, 0.7152, 0.0722));
  float moonLum = dot(uMoonRadiance, vec3(0.2126, 0.7152, 0.0722));
  float moonShare = moonLum / max(max(sunLum, surfLum) + moonLum, 1e-6);

  float cloudT = clamp(1.0 - uOvercast, 0.05, 1.0);
  float shadowVis = smoothstep(0.06, 0.85, cloudT);
  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad),
                  sin(uSunAltRad),
                 -cos(uSunAltRad) * cos(uSunAzRad));
  float ndl = max(0.0, dot(n, sun));
  float sunShadowFade = smoothstep(-0.005, 0.025, uSunAltRad);
  if (ndl > 0.0 && shadowVis > 0.001 && sunShadowFade > 0.001 && moonShare < 0.995) {
    ndl *= 1.0 - sunShadowFade * bf_neighborBuildingShadow(vGroundRel, vLocalH, vec2(sin(uSunAzRad), -cos(uSunAzRad)), max(0.002, uSunAltRad), shadowVis);
  }
  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad),
                   sin(uMoonAltRad),
                  -cos(uMoonAltRad) * cos(uMoonAzRad));
  float moonAltFade = smoothstep(-0.02, 0.02, uMoonAltRad);
  float ndlMoon = max(0.0, dot(n, moon)) * moonAltFade;
  float moonShadowFade = smoothstep(-0.005, 0.025, uMoonAltRad);
  if (ndlMoon > 0.0 && shadowVis > 0.001 && moonShadowFade > 0.001 && moonShare > 0.005) {
    ndlMoon *= 1.0 - moonShadowFade * bf_neighborBuildingShadow(vGroundRel, vLocalH, vec2(sin(uMoonAzRad), -cos(uMoonAzRad)), max(0.002, uMoonAltRad), shadowVis);
  }

  vec2 bSeed = fract(vBuildPos * 0.0173) * 97.0;
  float bTone = fract(sin(dot(bSeed, vec2(127.1, 311.7))) * 43758.5453);
  float bWarm = fract(sin(dot(bSeed, vec2(269.5, 183.3))) * 43758.5453);
  float detailFade = (1.0 - smoothstep(320.0, 680.0, vDistM)) * (1.0 - smoothstep(140.0, 340.0, uEyeHeightM));

  vec3 facadeAlb;
  float glassMask;
  float groundAo;
  bf_facadeMaterial(n, bSeed, bTone, bWarm, detailFade, facadeAlb, glassMask, groundAo);

  // 수직 벽면도 방위(도시광 주 방향 + 직교 보조축)와 높이에 따라 밝기가 달라져 꺾인 건물 면과 앞·뒤 건물 실루엣이 분리됩니다.
  vec2 cDir = normalize(uCityDirXZ + vec2(1e-5));
  vec2 cPerp = vec2(-cDir.y, cDir.x);
  vec2 nXZ = normalize(vec2(n.x, n.z) + vec2(1e-5));
  float wallAz = 0.80 + 0.44 * dot(nXZ, cDir) + 0.18 * dot(nXZ, cPerp);
  float wallTotalH = max(${WINDOW_CELL_M.toFixed(1)}, vWallCoord.w * ${WINDOW_CELL_M.toFixed(1)});
  float wallYCur = max(0.0, vWallCoord.y);
  float topEdgeDist = max(0.0, wallTotalH - wallYCur);
  float parapetBoost = (1.0 - smoothstep(0.0, 0.65, topEdgeDist)) * 0.12;
  float heightGrad = abs(n.y) > 0.5 ? 1.0 : (0.78 + 0.30 * smoothstep(0.0, 28.0, wallYCur));
  float rawWallHemi = clamp(0.62 * wallAz * groundAo * heightGrad + parapetBoost, 0.36, 1.18);
  float skyHemi = abs(n.y) > 0.5
    ? (0.96 + 0.14 * n.y)
    : mix(rawWallHemi, max(rawWallHemi, 0.68), clamp(uOvercast, 0.0, 1.0) * 0.70);
  // 건물 전용: lit2.g(vtWet) 채널에 실제 정규화 벽면 높이(벽면: 0.02..0.90, 옥상: 0.98)를 인코딩해 볼륨 패스에 전달
  float bldHeightCode = abs(n.y) > 0.5
    ? 0.98
    : clamp(0.02 + 0.88 * clamp(wallYCur / max(9.6, min(wallTotalH, 45.0)), 0.0, 1.0), 0.02, 0.90);

  float fillGeo = clamp((dot(n, sun) + 0.6) / 1.6, 0.0, 1.0);
  float fillFlat = clamp((sin(uSunAltRad) + 0.6) / 1.6, 0.05, 1.0);
  float fill = (1.0 - cloudT) * 0.45 * clamp(fillGeo / fillFlat, 0.0, 2.0);
  // 야간(해 +2°→-6°): lit2.b(fill)에 uBldHeightTex 이웃 건물 협곡 밀도 + 도시 방향 간접광 계수를 인코딩
  float nightW = smoothstep(0.035, -0.105, uSunAltRad);
  if (nightW > 0.001) {
    float canyonDensity = 0.45;
    if (uBldHeightValid > 0.5) {
      vec2 sideXZ = vec2(-nXZ.y, nXZ.x);
      float isRoof = step(0.5, abs(n.y));
      float h1 = bf_sampleBldHeight(vGroundRel + mix(nXZ * 24.0, vec2(40.0, 0.0), isRoof));
      float h2 = bf_sampleBldHeight(vGroundRel + mix(nXZ * 52.0, vec2(-40.0, 0.0), isRoof));
      float h3 = bf_sampleBldHeight(vGroundRel + mix(sideXZ * 34.0, vec2(0.0, 40.0), isRoof));
      float h4 = bf_sampleBldHeight(vGroundRel + mix(-sideXZ * 34.0, vec2(0.0, -40.0), isRoof));
      canyonDensity = 0.25 * (
        smoothstep(2.0, 26.0, h1) +
        smoothstep(2.0, 26.0, h2) +
        smoothstep(2.0, 26.0, h3) +
        smoothstep(2.0, 26.0, h4)
      );
    }
    float bldSpatial = clamp(0.28 + 0.52 * canyonDensity + 0.24 * clamp(wallAz - 0.5, 0.0, 0.9), 0.0, 1.0);
    bldSpatial = mix(bldSpatial, 0.45 + 0.35 * canyonDensity, step(0.5, abs(n.y)));
    fill = mix(fill, bldSpatial, nightW);
  }
  vec3 grayShift = vec3(0.92 + 0.16 * bTone) * vec3(1.0 + (bWarm - 0.5) * 0.05, 1.0, 1.0 - (bWarm - 0.5) * 0.05);
  vec3 litAlb = facadeAlb * 0.65 * grayShift;
  if (abs(n.y) > 0.5) {
    litAlb *= 0.84;
  }
  float litDirect = clamp(mix(ndl, ndlMoon, moonShare), 0.0, 1.0);
  gl_FragColor = vec4(sqrt(clamp(litAlb, 0.0, 1.0)), litDirect);
  pc_fragColor1 = lit2Encode(skyHemi, bldHeightCode, fill, 1.0 - cloudT);
  vec4 bldDist = terrainDistEncode(vSlantM / 1000.0);
  bldDist.b = 0.4;
  pc_fragColor2 = bldDist;
}
#else

${ATMOSPHERE_GLSL}
${GROUND_DISPLAY_GLSL}

uniform float uDepthOnly;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uSunAltDeg;
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform vec3  uSurfaceIrr;
uniform vec3  uSunRadiance;
uniform vec3  uMoonRadiance;
uniform float uExposure;
uniform float uSaturation;
uniform vec3  uHazeRadiance;
uniform float uAerial;
${GROUND_AERIAL_LUT_GLSL}
uniform float uBeta;
uniform float uAngstrom;
uniform float uElevScale;
uniform float uOzoneDU;
uniform float uOvercast;
uniform float uDiagRaw;
uniform float uCityWallGain;
uniform vec2  uCityDirXZ;

void main() {
  if (uDepthOnly > 0.5) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  vec3 n = normalize(vNormalW);
  float cloudT = clamp(1.0 - uOvercast, 0.05, 1.0);
  float shadowVis = smoothstep(0.06, 0.85, cloudT);
  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad),
                  sin(uSunAltRad),
                 -cos(uSunAltRad) * cos(uSunAzRad));
  float ndl = max(0.0, dot(n, sun));
  if (ndl > 0.0 && shadowVis > 0.001 && uSunAltRad > 0.002 && dot(uSunRadiance, vec3(1.0)) > 1e-4) {
    ndl *= 1.0 - bf_neighborBuildingShadow(vGroundRel, vLocalH, vec2(sin(uSunAzRad), -cos(uSunAzRad)), uSunAltRad, shadowVis);
  }

  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad),
                   sin(uMoonAltRad),
                  -cos(uMoonAltRad) * cos(uMoonAzRad));
  float ndlMoon = max(0.0, dot(n, moon)) * cloudT;
  if (ndlMoon > 0.0 && shadowVis > 0.001 && uMoonAltRad > 0.002 && uSunAltRad < 0.08 && dot(uMoonRadiance, vec3(1.0)) > 1e-4) {
    ndlMoon *= 1.0 - bf_neighborBuildingShadow(vGroundRel, vLocalH, vec2(sin(uMoonAzRad), -cos(uMoonAzRad)), uMoonAltRad, shadowVis);
  }
  float sunUp = max(0.0, sin(uSunAltRad));
  float moonUp = max(0.0, sin(uMoonAltRad));
  vec3 directFlat = (uSunRadiance * sunUp + uMoonRadiance * moonUp) / 3.14159265;
  vec3 skyIrr = max(vec3(0.0), uSurfaceIrr - directFlat);
  vec3 directLit = (uSunRadiance * ndl * cloudT + uMoonRadiance * ndlMoon) / 3.14159265;

  // 건물 씨앗 + 타입별 외장 스타일 (0=아파트/주거, 1=오피스/커튼월, 2=상가/벽돌·석재, 3=창고/산업)
  vec2 bSeed = fract(vBuildPos * 0.0173) * 97.0;
  float bTone = fract(sin(dot(bSeed, vec2(127.1, 311.7))) * 43758.5453);
  float bWarm = fract(sin(dot(bSeed, vec2(269.5, 183.3))) * 43758.5453);
  float detailFade = (1.0 - smoothstep(320.0, 680.0, vDistM)) * (1.0 - smoothstep(140.0, 340.0, uEyeHeightM));

  vec3 alb;
  float glassMask;
  float groundAo;
  bf_facadeMaterial(n, bSeed, bTone, bWarm, detailFade, alb, glassMask, groundAo);

  vec2 cDir = normalize(uCityDirXZ + vec2(1e-5));
  vec2 cPerp = vec2(-cDir.y, cDir.x);
  vec2 nXZ = normalize(vec2(n.x, n.z) + vec2(1e-5));
  float isWall = 1.0 - step(0.5, abs(n.y));
  float wallHFrac = clamp(max(0.0, vWallCoord.y) / 28.0, 0.0, 1.0);
  float wallAz = isWall < 0.5 ? 1.0 : (0.92 + 0.30 * dot(nXZ, cDir) + 0.14 * dot(nXZ, cPerp));
  float heightGrad = isWall < 0.5 ? 1.0 : (0.82 + 0.26 * smoothstep(0.0, 26.0, max(0.0, vWallCoord.y)));
  float hemi = max((0.72 + 0.28 * n.y) * wallAz * heightGrad, 0.55);

  // Townscaper 스타일: 상부 차가운 하늘 반구광 + 하부 따뜻한 지면 반사광 분리
  vec3 coolSkyIrr = skyIrr * mix(vec3(1.0), vec3(0.92, 0.97, 1.08), isWall * wallHFrac);
  // 그늘면이 받는 간접광(2026-12-02, 사용자: 그늘도 하늘 · 대기 반사 · 산란광이 들어와 어둡되 안 보일 정도는 아님):
  //   ① 지면 반사 — 지면(반사율 ~0.2)이 받은 하늘 + 직달이 벽을 향해 되비춤(벽이 지면을 보는 시야 계수 ~0.5 → 0.1 × (하늘 + 직달)). 높이에 따라 줄되 꼭대기에서도 절반은 남김.
  //   ② 이웃 건물 벽 · 지붕이 서로 되비추는 다중 반사 — 협곡에선 하늘빛의 ~12 % 가 더 들어옴(상수로).
  vec3 warmBounceIrr = (skyIrr * 0.30 + directFlat * 0.20) * vec3(1.16, 0.98, 0.78) * (1.0 - 0.45 * wallHFrac) * isWall;
  vec3 interRefl = (skyIrr * 0.12 + directFlat * 0.04) * vec3(1.04, 1.0, 0.94) * isWall;
  vec3 col = alb * groundAo * ((coolSkyIrr + directLit) * hemi + warmBounceIrr + interRefl);

  // Sky·Firewatch 스타일: 역광·박명 스치는 프레넬 림라이트
  vec3 viewRay = normalize(vViewDir);
  float cosVS = clamp(dot(viewRay, sun), 0.0, 1.0);
  float rimEdge = clamp(1.0 - max(0.0, dot(n, -viewRay)), 0.0, 1.0);
  col += alb * (uSunRadiance * 0.03 + skyIrr * 0.25) * pow(cosVS, 2.4) * pow(rimEdge, 2.2) * (0.4 + 0.6 * wallHFrac);

  // 낮 창문 유리 프레넬 하늘·태양 반사 (유리창만 유광 반사)
  if (glassMask > 0.01) {
    vec3 V = normalize(-vViewDir);
    float ndv = max(0.0, dot(n, V));
    float fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 4.0);
    vec3 H = normalize(sun + V);
    float spec = pow(max(0.0, dot(n, H)), 48.0) * cloudT;
    float glassGain = vStyle > 0.5 && vStyle < 1.5 ? 1.15 : 0.75;
    vec3 skyBounce = skyIrr * vec3(0.65, 0.80, 1.0) * 0.32 * fresnel;
    vec3 sunGlint = uSunRadiance * spec * 0.12 * fresnel;
    col += (skyBounce + sunGlint) * glassMask * glassGain;
  }

  // 지역 빛지도 기반 야간 건물 외벽 방향성 반사 + 하단 가로등·거리광 쿠션(streetCushion)
  if (uCityWallGain > 1e-5) {
    float cDirDot = 0.16 + 0.70 * max(0.0, dot(nXZ, cDir)) + 0.18 * max(0.0, dot(nXZ, cPerp));
    float wallSlope = 0.35 + 0.65 * (1.0 - abs(n.y));
    float streetCushion = exp(-wallHFrac * 2.8) * 0.65 * isWall;
    col += alb * vec3(1.00, 0.787, 0.573) * (uCityWallGain * cDirDot * wallSlope * (groundAo * heightGrad + streetCushion));
  }

  if (uAerial > 0.5) {
    vec3 T = atm_aerialTransmittance(vDistM / 1000.0, 0.0, uBeta, uAngstrom, uElevScale);
    vec3 dir = normalize(vViewDir);
    float elevDeg = degrees(asin(clamp(dir.y, -1.0, 1.0)));
    float cosG = clamp(dot(dir, sun), -1.0, 1.0);
    vec3 haze = max(atm_skyRadianceLit(max(0.5, elevDeg), cosG, uSunAltDeg,
      max(0.001, uBeta), max(0.1, uAngstrom), max(0.1, uElevScale), max(50.0, uOzoneDU), vec3(1.0)), vec3(0.0));
    float hazeScale = 1.0 / max(1e-4, uExposure * atm_groundEyeAdaptEff(uSunAltDeg));
    if (uUseLutAerial > 0.5) {
      vec3 tL, fracL;
      terrainAerialFetchW(dir, vDistM / 1000.0, sun, max(0.001, uBeta), max(0.1, uAngstrom), max(0.1, uElevScale), tL, fracL);
      if (uLutSkyGain > 0.0) haze = max(terrainAerialSkyEnd(dir, sun) * uLutSkyGain, vec3(0.0));
      col = col * tL + haze * fracL * hazeScale;
    } else {
      col = col * T + haze * (1.0 - T) * hazeScale;
    }
  }

  gl_FragColor = vec4(atm_display_ground(col * uExposure, uSaturation, uSunAltDeg), 1.0);
  if (uDiagRaw > 0.5) gl_FragColor = vec4(0.85, 0.85, 0.90, 1.0);
}
#endif
`;

