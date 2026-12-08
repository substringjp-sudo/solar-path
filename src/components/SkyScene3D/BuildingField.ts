/**
 * BuildingField.ts — 반경 1 km LOD1 건물 고도 매스 메시 (구면 투영 + 지형 3패스 호환).
 *
 * TerrainField / SeaPlane 과 동일한 `GROUND_PROJECT_GLSL` 및 `ringRadius` 깊이 규약을 쓰므로,
 * 산·언덕·지평선·구름·해·달과의 앞뒤 가림(depth)이 정확히 일치하며
 * 볼륨 하늘의 `LAYER_TERRAIN_DIST`(구름 차단) · `LAYER_TERRAIN_LIT`(하늘/태양/연무 조도)에도 함께 들어갑니다.
 */
import * as THREE from 'three';
import { DEM_GLSL, demGlsl, makeDemUniforms, setDemObserver, type DemPatch } from '../../utils/demTiles';
import { ATMOSPHERE_GLSL, GROUND_DISPLAY_GLSL, makeTuningUniforms } from '../../utils/atmosphere';
import {
  GROUND_PROJECT_GLSL,
  RADIUS_FAR,
  RADIUS_NEAR,
  RADIUS_REF_FAR_M,
  RADIUS_REF_NEAR_M,
} from './groundProjection';
import { LAYER_TERRAIN_DIST, LAYER_TERRAIN_LIT, TERRAIN_DIST_GLSL } from './SceneComposer';
import { LIT2_ENCODE_GLSL } from './terrainLook';
import {
  BUILDING_HEIGHT_HALF_M,
  buildBuildingHeightTexture,
  createBuildingThreeGeometry,
  createEmptyBuildingHeightTexture,
  WINDOW_CELL_M,
  type BuildingMeshData,
} from '../../utils/buildingTiles';
import { clamp01, smoothstep01 as smooth01 } from '../../utils/math';
import { markCameraEvent } from '../../utils/cameraPerfTrace';
import type { FarBuildingLightData } from '../../utils/farBuildingsLoad';
import type { CityLightPointData } from '../../utils/cityLightPoints';

/**
 * 현지 시각(0~24h)에 따른 야간 창문 점등 비율 (0~1).
 * - 저녁(16:00~21:30): 약 46% 점등
 * - 늦은 밤~자정(21:30~24:00): 46% -> 22% 점진 감소
 * - 심야(00:00~02:00): 22% -> 1% 감소
 * - 새벽 2시 이후(02:00~05:30): 1%(0.01) 유지 (건물당 floor 내림으로 소형 시골 건물은 완전 소등)
 */
export function computeNightWindowRate(localHour: number): number {
  const h = ((localHour % 24) + 24) % 24;
  if (h >= 2 && h < 5.5) return 0.01;
  if (h < 2) return 0.22 - (0.22 - 0.01) * smooth01(h / 2.0);
  if (h >= 21.5) return 0.46 - (0.46 - 0.22) * smooth01((h - 21.5) / 2.5);
  if (h >= 16) return 0.46;
  if (h < 8.5) return 0.01 + (0.24 - 0.01) * smooth01((h - 5.5) / 3.0);
  return 0.24 + (0.46 - 0.24) * smooth01((h - 8.5) / 7.5);
}

/** 태양 고도(°), 도시 불빛 옵션 및 지역 빛지도 밝기(localNorm)에 따른 창문 발광 세기. */
export function computeNightWindowGlow(sunAltDeg: number, cityLightsEnabled: boolean = true, localNorm: number = 1): number {
  if (!cityLightsEnabled || !Number.isFinite(sunAltDeg)) return 0;
  const regionScale = 0.25 + 0.75 * Math.max(0, Math.min(1, localNorm));
  return smooth01((6.0 - sunAltDeg) / 10.0) * regionScale;
}

const BUILDING_VERT = /* glsl */ `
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

varying vec3  vNormalW;
varying float vDistM;
varying float vSlantM;
varying vec3  vViewDir;
varying vec2  vBuildPos;
varying vec4  vWallCoord;
varying float vStyle;
varying vec2  vGroundRel;
varying float vLocalH;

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

  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

/**
 * 2026-11-18 가로등 머리(사용자 제안: 큰 도로에 가로등). 건물과 같은 지반 고도·투영 규약(BUILDING_VERT 머리)을 쓰고,
 * 땅 위 position.y(9 m) 자리에 화면 크기 점으로 그립니다. 멀수록 작아지고(1.5~9 px) 대기에 잠깁니다.
 */
const LAMP_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + /* glsl */ `
uniform float uLampPx;
varying float vElevSin;
varying float vDistGain;
void main() {
  vec2 g = vec2(position.x, position.z) - uBldEyeOffset;
  float d = max(length(g), 0.1);
  // 240 m 이내의 가까운 가로등은 3D 가로등 형태(lampMesh3D)가 전담하고, 30 km 밖은 생략합니다.
  if (d < 240.0 || d > 30500.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  // 가로등 점 스프라이트(최대 8.5px)가 바로 앞의 3D 건물 외벽이나 원거리 건물 실루엣 앞으로 삐져나오지 않도록 깊이 반경을 살짝 뒤(+0.32)로 둡니다.
  float r = bf_ringRadius(d) + 0.32;
  float h = bf_groundElev(g) + position.y;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  vDistM = d;
  vElevSin = p.y / max(length(p), 0.001);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  float szRaw = uLampPx * 2400.0 / max(d, 260.0);
  gl_PointSize = clamp(szRaw, 1.85 * uLampPx, 8.5 * uLampPx);
  vDistGain = clamp(pow(szRaw / gl_PointSize, 0.35), 0.38, 1.0);
}
`;
const LAMP_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
varying float vDistM;
varying float vElevSin;
varying float vDistGain;
uniform float uLampGlow;
uniform float uBeta;
uniform float uFogExtKm;
uniform float uAngstrom;
uniform float uElevScale;
void main() {
  if (vDistM < 240.0 || vDistM > 30500.0 || uLampGlow <= 0.001) discard;
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2Center = dot(q, q);
  if (r2Center > 1.0) discard;
  // 지형 깊이 버퍼가 산 뒤를 가리지만, 높은 하늘 영역과 겹치는 예외를 막는 완만한 상단 가드
  float skyGuard = 1.0 - smoothstep(0.18, 0.28, vElevSin);
  if (skyGuard <= 0.002) discard;
  // 근거리(240~1400 m)는 갓 아래 전구 비대칭 모양을 유지하고, 원거리(1.4~30 km)는 대칭 점광으로 전환해 일렬 도로 선이 끊기거나 깜빡이지 않게 함
  float hoodW = 1.0 - smoothstep(1100.0, 2400.0, vDistM);
  vec2 bulb = mix(q, vec2(q.x * 0.85, (q.y + 0.42) * 1.35), hoodW);
  float r2 = dot(bulb, bulb);
  float hood = mix(1.0, smoothstep(-0.22, 0.04, q.y + 0.42), hoodW);
  // 경계층 연무·안개 및 볼륨 저층 구름/비안개(uFogExtKm) 수평 소광을 지형·3D 건물과 정확히 동기화합니다.
  float dKm = vDistM / 1000.0;
  float fogExcess = max(0.0, uBeta - 0.026);
  float effKm = dKm * (4.8 + fogExcess * 46.0);
  vec3 T = atm_aerialTransmittance(effKm, 0.0, uBeta, uAngstrom, uElevScale) * exp(-uFogExtKm * dKm);
  float koschGate = smoothstep(0.018, 0.11, T.g);
  if (koschGate <= 0.001) discard;
  float hazeAmt = clamp(1.0 - T.g, 0.0, 1.0);
  float core = exp(-r2 * mix(18.0, 22.0, hoodW) * mix(1.0, 0.35, hazeAmt)) * hood * mix(1.0, 0.22, hazeAmt);
  float halo = exp(-r2 * mix(mix(4.4, 1.6, hazeAmt), 5.2, hoodW)) * mix(0.2, 1.0, hood) * (1.0 + 0.35 * hazeAmt);
  float intensity = core + halo * 0.72;
  if (intensity <= 0.003) discard;
  float nearIn = smoothstep(240.0, 330.0, vDistM);
  float fade = (1.0 - smoothstep(26000.0, 30500.0, vDistM)) * nearIn;
  vec3 Teff = T * mix(vec3(1.0), T, hazeAmt * 0.85) * koschGate;
  vec3 col = vec3(1.00, 0.93, 0.78) * core + vec3(1.00, 0.56, 0.16) * halo * 0.72;
  gl_FragColor = vec4(col * uLampGlow * Teff * fade * skyGuard * vDistGain, 1.0);
}
`;

/**
 * 2026-12-04 불빛 색: 따뜻한 색(호박~연노랑~살짝 차가운 흰색)이 대부분이고, 약 8% 는 다른 색(파랑·초록·빨강·분홍·보라)이
 * 섞입니다(사용자). tone(0..1 난수)에서 두 해시를 더 뽑아 쓰므로 근·중·원거리·먼 도시 점이 같은 규칙입니다.
 */
const LIGHT_TINT_GLSL = /* glsl */ `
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
const FAR_BLD_LIGHT_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + /* glsl */ `
attribute vec2 aLightSeed;
uniform float uLampPx;
uniform float uWinRate;
uniform float uWinGlow;
varying float vTone;
varying float vDistGain;
void main() {
  vec2 g = vec2(position.x, position.z) - uBldEyeOffset;
  float d = max(length(g), 0.1);
  if (uWinGlow <= 0.001 || uWinRate <= 0.0 || aLightSeed.x >= uWinRate || d < 900.0 || d > 30500.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  float r = bf_ringRadius(d);
  float h = bf_groundElev(g) + position.y;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  vDistM = d;
  vTone = aLightSeed.y;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  float szRaw = uLampPx * 3400.0 / max(d, 900.0);
  gl_PointSize = clamp(szRaw, 2.0 * uLampPx, 5.4 * uLampPx);
  // 점광원의 겉보기 광속은 거리² 에 반비례 — 크기를 2px 로 막은 만큼 밝기를 (실제 크기/표시 크기)^1.2 로 줄입니다(눈의 어둠 적응 보정으로 제곱보다 완만).
  vDistGain = clamp(pow(szRaw / gl_PointSize, 0.35), 0.42, 1.0);
}
`;
const FAR_BLD_LIGHT_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${LIGHT_TINT_GLSL}
varying float vDistM;
varying float vTone;
varying float vDistGain;
uniform float uWinGlow;
uniform float uBeta;
uniform float uFogExtKm;
uniform float uAngstrom;
uniform float uElevScale;
void main() {
  if (uWinGlow <= 0.001 || vDistM < 900.0) discard;
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  float dKm = vDistM / 1000.0;
  float fogExcess = max(0.0, uBeta - 0.026);
  float effKm = dKm * (4.8 + fogExcess * 46.0);
  vec3 T = atm_aerialTransmittance(effKm, 0.0, uBeta, uAngstrom, uElevScale) * exp(-uFogExtKm * dKm);
  float koschGate = smoothstep(0.018, 0.11, T.g);
  if (koschGate <= 0.001) discard;
  float hazeAmt = clamp(1.0 - T.g, 0.0, 1.0);
  float core = exp(-r2 * mix(18.0, 5.2, hazeAmt)) * mix(1.0, 0.16, hazeAmt);
  float halo = exp(-r2 * mix(4.5, 1.45, hazeAmt)) * (0.42 + 0.40 * hazeAmt);
  float intensity = core + halo;
  if (intensity <= 0.003) discard;
  vec3 winTint = bf_lightTint(vTone);
  float fade = smoothstep(900.0, 1250.0, vDistM) * (1.0 - smoothstep(26000.0, 30500.0, vDistM));
  // 가시거리 한계(Koschmieder 문턱 T.g <= 0.018) 너머에서는 수천 개의 가산 합성(AdditiveBlending) 점들이 겹쳐 안개를 뚫고 나오지 않도록 완전 소거합니다.
  vec3 Tfog = T * mix(vec3(1.0), T, hazeAmt * 0.85) * koschGate;
  gl_FragColor = vec4(winTint * intensity * (0.55 + 0.35 * vTone) * 2.4 * uWinGlow * Tfog * fade * vDistGain, 1.0);
}
`;

/**
 * 원거리(900 m ~ 30 km) 건물의 세로 실루엣 띠 — 낮에는 밝은 대기광·연무에 자연스럽게 묻히고, 밤에는 아주 어두운 암회색/검은색으로 어둠에 묻히며 불빛 점 뒤 배경을 가립니다.
 */
const FAR_BLD_SIL_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + /* glsl */ `
attribute float aSide;
uniform float uWinGlow;
varying float vSide;
void main() {
  vec2 g = vec2(position.x, position.z) - uBldEyeOffset;
  float d = max(length(g), 0.1);
  if (d < 900.0 || d > 30500.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // 자기 건물 불빛 점(bf_ringRadius)보다는 미세하게 뒤(+0.08)에 두고, 건물 뒤 도로 가로등(+0.32 및 더 먼 거리)은 확실히 가리도록 깊이를 기록합니다.
  float r = bf_ringRadius(d) + 0.08;
  float h = bf_groundElev(g) + position.y;
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  float sideSign = aSide < 0.0 ? -1.0 : 1.0;
  float halfWidthM = abs(aSide) > 1.5 ? abs(aSide) : 12.0;
  float pxDiam = clamp(3400.0 / max(d, 900.0), 2.0, 5.4);
  float halfRad = max(halfWidthM / max(d, 900.0), pxDiam * 0.00058);
  vec3 right = normalize(vec3(-p.z, 0.0, p.x) + vec3(0.0, 0.0, 1e-5));
  p += right * (sideSign * length(p) * halfRad);
  vDistM = d;
  vSide = sideSign;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;
const FAR_BLD_SIL_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${GROUND_DISPLAY_GLSL}
varying float vDistM;
varying float vSide;
uniform float uWinGlow;
uniform vec3 uHazeRadiance;
uniform float uBeta;
uniform float uFogExtKm;
uniform float uAngstrom;
uniform float uElevScale;
uniform float uExposure;
uniform float uSaturation;
uniform float uSunAltDeg;
uniform vec3 uSurfaceIrr;
void main() {
  if (vDistM < 900.0 || abs(vSide) > 0.92) discard;
  float fade = smoothstep(900.0, 1300.0, vDistM) * (1.0 - smoothstep(25000.0, 30500.0, vDistM));
  // 시각적 실루엣 색상은 불빛 점 열이 놓이는 중앙 코어(|vSide| <= 0.42)에만 부드럽게 남기고,
  // 바깥 날개(|vSide| 0.42..0.92)는 alpha = 0 으로 색상 변화 없이 깊이 버퍼(depthWrite: true)만 기록해 뒤쪽 먼 도로 가로등을 가립니다.
  float coreEdge = 1.0 - smoothstep(0.14, 0.42, abs(vSide));
  float dKm = vDistM / 1000.0;
  float fogExcess = max(0.0, uBeta - 0.026);
  float effKm = dKm * (4.8 + fogExcess * 46.0);
  vec3 T = atm_aerialTransmittance(effKm, 0.0, uBeta, uAngstrom, uElevScale) * exp(-uFogExtKm * dKm);
  float koschGate = smoothstep(0.018, 0.11, T.g);
  float hazeAmt = clamp(1.0 - T.g, 0.0, 1.0);
  float fogTrans = T.g * T.g * mix(1.0, 0.12, hazeAmt) * (1.0 - hazeAmt) * koschGate;
  float nightPhase = smoothstep(3.0, -4.5, uSunAltDeg);
  vec3 daySurfRad = (uSurfaceIrr * 0.85 + uHazeRadiance * 0.65) * uExposure;
  vec3 daySurfSrgb = atm_display_ground(daySurfRad, uSaturation, uSunAltDeg);
  vec3 dayHazeSrgb = atm_display(uHazeRadiance * 1.18, uSaturation, uSunAltDeg);
  vec3 daySrgb = mix(max(daySurfSrgb, dayHazeSrgb * 0.92), dayHazeSrgb, clamp(1.0 - T.g * 0.45, 0.0, 1.0));
  // 볼륨 구름·땅 알갱이와 동일한 반해상도 도트 디더(stipple)를 실어 낮이나 안개 속에서 매끈한 회색 판으로 튀지 않게 합니다.
  vec2 cP = floor(gl_FragCoord.xy * 0.5);
  float dNoise = fract(52.9829189 * fract(0.06711056 * cP.x + 0.00583715 * cP.y)) - 0.5;
  float stippleW = clamp(1.0 + dNoise * 0.42, 0.65, 1.35);
  float dayAlpha = 0.12 * fogTrans * stippleW;
  vec3 nightSrgb = vec3(0.010, 0.012, 0.016);
  float nightVis = max(clamp(uWinGlow * 1.6, 0.0, 1.0), nightPhase * 0.75);
  float nightAlpha = nightVis * 0.76 * fogTrans * clamp(1.0 + dNoise * 0.24, 0.78, 1.22);
  vec3 finalSrgb = mix(daySrgb, nightSrgb, nightPhase) * clamp(1.0 + dNoise * 0.12, 0.88, 1.12);
  float alpha = mix(dayAlpha, nightAlpha, nightPhase) * coreEdge * fade;
  gl_FragColor = vec4(finalSrgb, alpha);
}
`;

/**
 * 2026-12-04 먼 도시(24~330 km) 불빛 점 — 건물 자료가 닿지 않는 곳을 밤 불빛 지도(cityLightPoints.ts)로 채웁니다.
 * 고도는 모르므로 position.y(해수면 위 m)를 쓰고, 지구 곡률로 눈에 닿는 거리(√(2R·눈)+√(2R·점))를 넘으면 지웁니다.
 * 깊이 반경은 30 km 건물 반경(470)보다 살짝 뒤(471)라 가까운 땅·산이 가립니다. 지구 곡률 가림은 정점에서, 소광은 조각에서.
 * 밝기는 지역 빛지도 배율(uWinGlow)을 쓰지 않고 밤 정도(uCityGlow)만 씁니다 — 시골에서 멀리 보이는 도시가 어두워지면 안 됩니다.
 */
const CITY_LIGHT_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + /* glsl */ `
attribute vec2 aLightSeed;
attribute float aAmp;
attribute float aSize;
attribute float aMid;
uniform float uLampPx;
uniform float uWinRate;
uniform float uCityGlow;
varying float vTone;
varying float vAmp;
void main() {
  vec2 g = vec2(position.x, position.z) - uBldEyeOffset;
  float d = max(length(g), 0.1);
  // 밤이 깊어 창문 점등률이 낮아져도 큰 도시는 대부분 켜져 있음(0.30~1.0)
  float keep = clamp(0.30 + 0.70 * uWinRate / 0.46, 0.0, 1.0);
  float eyeElevM = bf_groundAtEye() + uEyeHeightM;
  // 틈 메우기 점(aMid=1)은 지형 고도를 따라가고, 6 km 밖에서 바다 위(고도 0.4 m 미만)는 지웁니다. 먼 도시 점은 해수면 기준.
  bool hasDem = uDemValid > 0.5 || uDemFarValid > 0.5;
  float gElev = aMid > 0.5 ? bf_groundElev(g) : 0.0;
  // 바다 컷은 6 km 밖에서만: 거친 DEM 은 하코다테 지협 같은 낮은 땅을 0 m(바다)로 읽어 도심이 통째로 지워졌습니다(사용자 폰).
  // 가까운 곳의 빛지도 번짐은 바다 위 항구 불빛처럼 보이는 정도라 두고, 먼 곳(번짐 폭 11 km)만 고도로 거릅니다.
  float seaCut = (aMid > 0.5 && hasDem && gElev < 0.4 && d > 6000.0) ? 0.0 : 1.0;
  // 산 능선 · 비탈에는 점을 놓지 않습니다(사용자 폰): 빛지도 칸은 거칠어 산 위에도 불빛이 번져 있으므로,
  // 이웃 지형과 비교해 가파르거나(경사) 주변보다 솟은 곳(봉우리·능선)은 지웁니다. 도시는 대개 낮고 평평한 곳에 있습니다.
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
  float nearIn = mix(smoothstep(24000.0, 34000.0, d),
                     smoothstep(900.0, 1500.0, d) * (1.0 - smoothstep(26000.0, 38000.0, d)), aMid);
  if (uCityGlow <= 0.001 || aLightSeed.x >= keep || vis <= 0.002 || nearIn <= 0.002) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  vec3 p = gp_project(g, h, eyeElevM, 471.0);
  vDistM = d;
  vTone = aLightSeed.y;
  vAmp = aAmp * vis * nearIn;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
  gl_PointSize = clamp(uLampPx * aSize, 2.0 * uLampPx, 9.0 * uLampPx);
}
`;
const CITY_LIGHT_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${LIGHT_TINT_GLSL}
varying float vDistM;
varying float vTone;
varying float vAmp;
uniform float uCityGlow;
uniform float uBeta;
uniform float uFogExtKm;
uniform float uAngstrom;
uniform float uElevScale;
void main() {
  if (uCityGlow <= 0.001 || vAmp <= 0.002) discard;
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  float dKm = vDistM / 1000.0;
  float fogExcess = max(0.0, uBeta - 0.026);
  float effKm = dKm * (4.5 + fogExcess * 46.0);
  vec3 T = atm_aerialTransmittance(effKm, 0.0, uBeta, uAngstrom, uElevScale) * exp(-uFogExtKm * dKm);
  float koschGate = smoothstep(0.018, 0.11, T.g);
  if (koschGate <= 0.001) discard;
  float hazeAmt = clamp(1.0 - T.g, 0.0, 1.0);
  float intensity = exp(-r2 * mix(14.0, 4.8, hazeAmt)) * mix(1.0, 0.18, hazeAmt) + exp(-r2 * mix(4.0, 1.4, hazeAmt)) * (0.38 + 0.32 * hazeAmt);
  vec3 Tfog = T * mix(vec3(1.0), T, hazeAmt * 0.85) * koschGate;
  gl_FragColor = vec4(bf_lightTint(vTone) * intensity * vAmp * 2.4 * (0.55 + 0.35 * vTone) * uCityGlow * Tfog, 1.0);
}
`;

/**
 * 2026-11-23 근·중거리(400 m 이내, 300 m 까지 원형 유지)의 3D 가로등(기둥·팔·갓·전구) 셰이더.
 * 밤하늘 배경과 겹쳐도 기둥과 갓 실루엣이 뚜렷이 보여 별과 혼동되지 않으며,
 * 먼 거리(300~400 m)에서 서서히 자라나 근거리에서는 바닥에서 자라나는 느낌이 보이지 않습니다.
 */
const LAMP_3D_VERT = BUILDING_VERT.slice(0, BUILDING_VERT.indexOf('void main() {')) + /* glsl */ `
attribute vec2 aLampXZ;
attribute vec2 aLampDir;
attribute float aPart;
varying float vPart;
varying float vLocalY;
void main() {
  vec2 gCenter = aLampXZ - uBldEyeOffset;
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
const LAMP_3D_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${GROUND_DISPLAY_GLSL}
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
  vec3 n = normalize(vNormalW);
  float dKm = vDistM / 1000.0;
  float fogExcess = max(0.0, uBeta - 0.026);
  vec3 T = atm_aerialTransmittance(dKm * (4.8 + fogExcess * 46.0), 0.0, uBeta, uAngstrom, uElevScale) * exp(-uFogExtKm * dKm);
  float fogAlpha = clamp(T.g, 0.0, 1.0);
  if (fogAlpha <= 0.01) discard;
  if (vPart > 0.5) {
    vec3 dayCol = vec3(0.42, 0.44, 0.48) * uSurfaceIrr;
    vec3 bulbEmit = vec3(1.00, 0.78, 0.42) * (0.65 + 1.35 * uLampGlow) * step(0.001, uLampGlow);
    vec3 col = dayCol + bulbEmit;
    gl_FragColor = vec4(atm_display_ground(col * uExposure, uSaturation, uSunAltDeg) + bulbEmit * 0.45, fogAlpha);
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
  float hoodUnder = smoothstep(8.30, 8.60, vLocalY) * max(0.0, -n.y);
  vec3 hoodBounce = vec3(0.32, 0.23, 0.12) * uLampGlow * hoodUnder * 0.45;
  vec3 nightSilhouette = vec3(0.022, 0.023, 0.026) * uLampGlow * (0.75 + 0.25 * max(0.0, n.y));
  gl_FragColor = vec4(atm_display_ground(col * uExposure, uSaturation, uSunAltDeg) + nightSilhouette + hoodBounce, fogAlpha);
}
`;

const BUILDING_FRAG = /* glsl */ `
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

  float massFade = (1.0 - smoothstep(950.0, 2400.0, vDistM)) * mix(1.0, 0.55, uFlatFacade);
  float seedVal = bSeed.x * 1.31 + bSeed.y * 2.17;
  float elevSnowBld = smoothstep(uSnowLineM - uSnowBeltM, uSnowLineM + uSnowBeltM, uObsElevM) * 0.65;
  float rawBldSnow = clamp(max(uSnowCover, elevSnowBld), 0.0, 0.95);
  float bldSnowPatch = smoothstep(1.0 - rawBldSnow * 1.15, 1.0 - rawBldSnow * 0.35 + 0.08, bTone);
  float bldSnow = rawBldSnow * mix(bldSnowPatch, 1.0, smoothstep(0.45, 0.85, rawBldSnow));

  if (abs(n.y) > 0.5) {
    // 옥상/지붕면: 십자(+) 중첩 스티플이 은은하게 얹힌 슬레이트/테라코타 지붕 톤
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
    float roofCross = bf_crossWeave(vBuildPos + max(vec2(0.0), vWallCoord.xy), vDistM, seedVal + 7.1);
    outMatAlb = mix(flatRoofTone, slopedRoofTone, isSloped) * (0.93 + 0.14 * bTone);
    outMatAlb *= 1.0 + roofCross * 0.11 * massFade;
    if (bldSnow > 0.001 && n.y > 0.25) {
      float roofHold = mix(0.92, 0.74, isSloped) * smoothstep(0.25, 0.72, n.y);
      float roofSnowMask = clamp(bldSnow * roofHold * (0.88 + 0.14 * bTone), 0.0, 0.94);
      vec3 roofSnowAlb = vec3(0.42, 0.45, 0.50) * (0.96 + 0.06 * roofCross * massFade);
      outMatAlb = mix(outMatAlb, roofSnowAlb, roofSnowMask);
    }
    return;
  }

  vec2 rawWall = max(vec2(0.0), vWallCoord.xy);
  float crossStipple = bf_crossWeave(rawWall, vDistM, seedVal);

  // 지면 접지 음영(1~4층 가로 협곡 그늘) + 상단 파라펫·처마 매스 음영에 십자(+) 디더링이 자연스럽게 스며듦
  float wallY = max(0.0, rawWall.y + crossStipple * 0.85 * massFade);
  outGroundAo = 0.62 + 0.38 * smoothstep(0.0, 15.0, wallY);   // (0.46 → 0.62: 거리 협곡 아래쪽도 지면 · 이웃 벽 반사가 들어와 그렇게까지 검지 않음)
  float wallHAll = max(${WINDOW_CELL_M.toFixed(1)}, vWallCoord.w * ${WINDOW_CELL_M.toFixed(1)});
  float topDistAll = max(0.0, wallHAll - max(0.0, vWallCoord.y));
  float parapetRim = (1.0 - smoothstep(0.0, 0.55, topDistAll)) * massFade;
  float corniceShadow = smoothstep(0.45, 0.78, topDistAll) * (1.0 - smoothstep(0.88, 1.75, topDistAll)) * massFade;
  float verticalLift = 0.74 + 0.30 * smoothstep(0.0, min(32.0, wallHAll), wallY);

  if (vStyle < 0.5) {
    // 0: 아파트·주거 — 따뜻한 아이보리/스톤 매스
    outMatAlb = mix(vec3(0.248, 0.238, 0.222), vec3(0.202, 0.208, 0.218), bWarm) * (0.92 + 0.16 * bTone);
  } else if (vStyle < 1.5) {
    // 1: 오피스·타워 — 차분한 슬레이트 블루/실버 매스
    outMatAlb = mix(vec3(0.125, 0.148, 0.178), vec3(0.138, 0.158, 0.172), bWarm) * (0.92 + 0.16 * bTone);
  } else if (vStyle < 2.5) {
    // 2: 저층 상가·석재 — 따뜻한 샌드스톤/테라코타 매스
    outMatAlb = mix(vec3(0.232, 0.162, 0.128), vec3(0.242, 0.205, 0.168), bWarm) * (0.90 + 0.20 * bTone);
  } else {
    // 3: 산업·창고 — 그래파이트 매스
    outMatAlb = vec3(0.135, 0.140, 0.150) * (0.92 + 0.16 * bTone);
  }

  outMatAlb *= 1.0 + crossStipple * 0.135 * massFade;
  outMatAlb *= verticalLift * (1.0 + 0.18 * parapetRim - 0.16 * corniceShadow);
  if (bldSnow > 0.001) {
    float rimSnow = parapetRim * bldSnow * 0.55;
    outMatAlb = mix(outMatAlb, vec3(0.38, 0.41, 0.46), rimSnow);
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

uniform float uWinRate;
uniform float uWinGlow;
uniform float uBeta;
uniform float uFogExtKm;
uniform float uAngstrom;
uniform float uElevScale;

void main() {
  if (uWinGlow <= 0.001 || uWinRate <= 0.0 || vDistM > 8500.0 || uEyeHeightM > 900.0) discard;
  if (vWallCoord.x < 0.0 || vWallCoord.y < 0.0 || abs(vNormalW.y) > 0.5) discard;
  // 창고/산업 시설(style 3)은 야간 창문 점등 대폭 축소
  float styleRate = vStyle > 2.5 ? uWinRate * 0.15 : uWinRate;

  float cellU = vWallCoord.x / ${WINDOW_CELL_M.toFixed(1)};
  float cellV = vWallCoord.y / ${WINDOW_CELL_M.toFixed(1)};
  float colIdx = floor(cellU);
  float rowIdx = floor(cellV);
  if (colIdx < 0.0 || colIdx >= vWallCoord.z || rowIdx < 0.0 || rowIdx >= vWallCoord.w) discard;

  // 건물 전체 창문 개수에 내림(floor) 적용 → 2시 이후 1%일 때 소형 시골 건물(<100칸)은 0개로 완전 소등
  float totalWin = vWallCoord.z * vWallCoord.w;
  float litQuota = floor(totalWin * clamp(styleRate, 0.0, 1.0));
  if (litQuota < 0.5) discard;

  vec2 bSeed = fract(vBuildPos * 0.0173) * 97.0;
  float seedZ = bSeed.x * 1.31 + bSeed.y * 2.17;
  float rLit = bf_hash13(vec3(colIdx + 1.0, rowIdx + 1.0, seedZ));
  if (rLit >= litQuota / max(1.0, totalWin)) discard;

  // 경계층 안개·연무 및 볼륨 저층 구름/비안개(uFogExtKm) 수평 투과율(T)을 3D 건물 외벽과 정확히 동기화합니다.
  float dKm = vDistM / 1000.0;
  float fogExcess = max(0.0, uBeta - 0.026);
  float effKm = dKm * (4.8 + fogExcess * 46.0);
  vec3 T = atm_aerialTransmittance(effKm, 0.0, uBeta, uAngstrom, uElevScale) * exp(-uFogExtKm * dKm);
  float koschGate = smoothstep(0.018, 0.11, T.g);
  if (koschGate <= 0.001) discard;
  float hazeAmt = clamp(1.0 - T.g, 0.0, 1.0);

  float uF = fract(cellU);
  float vF = fract(cellV);
  float farPad = smoothstep(500.0, 2600.0, vDistM) * 0.16;
  float aa = clamp(vDistM * 0.00065 + hazeAmt * 0.30, 0.02, 0.46);
  float xLo = 0.25 - farPad, xHi = 0.75 + farPad;
  float yLo = 0.30 - farPad, yHi = 0.74 + farPad;
  float wx = smoothstep(xLo - aa, xLo + aa, uF) * (1.0 - smoothstep(xHi - aa, xHi + aa, uF));
  float wy = smoothstep(yLo - aa, yLo + aa, vF) * (1.0 - smoothstep(yHi - aa, yHi + aa, vF));
  float paneCore = mix(wx * wy, 0.72, smoothstep(1200.0, 3200.0, vDistM)) * mix(1.0, 0.18, hazeAmt);

  // Tiny Glade 스타일: 켜진 유리창 바깥 창틀·하단 창턱(Sill)·주변 외벽 및 안개 입자에 번지는 따뜻한 간접광(320m 이내 근거리 및 안개 시에만 계산)
  float wallBleed = 0.0;
  float sillBounce = 0.0;
  float bleedFade = max(1.0 - smoothstep(180.0, 320.0, vDistM), hazeAmt * 0.90);
  if (bleedFade > 0.005) {
    float dxOut = max(0.0, max(xLo - uF, uF - xHi));
    float dyOut = max(0.0, max(yLo - vF, vF - yHi));
    float dPane = length(vec2(dxOut, dyOut * 1.15));
    wallBleed = exp(-dPane * mix(8.5, 2.8, hazeAmt)) * (1.0 - smoothstep(0.0, mix(0.34, 0.49, hazeAmt), dPane)) * mix(0.26, 0.52, hazeAmt) * bleedFade;
    sillBounce = smoothstep(xLo - 0.06, xLo + 0.02, uF) * (1.0 - smoothstep(xHi - 0.02, xHi + 0.06, uF))
      * smoothstep(yLo - 0.14, yLo - 0.01, vF) * (1.0 - smoothstep(yLo - 0.01, yLo + 0.03, vF)) * 0.34 * bleedFade;
  }
  float totalEmit = max(paneCore, wallBleed + sillBounce);
  if (totalEmit < 0.006) discard;

  float rTone = bf_hash13(vec3(colIdx + 19.0, rowIdx + 7.0, seedZ * 1.37 + 5.0));
  vec3 winTint = bf_lightTint(rTone);
  // 실내 천장→바닥 음영 그라데이션 + 외벽·안개 번짐은 유리창보다 한 톤 더 따뜻한 호박색 반사광으로 분리
  float interiorGrad = 0.78 + 0.30 * clamp((vF - yLo) / max(0.05, yHi - yLo), 0.0, 1.0);
  vec3 bleedTint = winTint * vec3(1.08, 0.82, 0.58);
  vec3 finalWinCol = winTint * (paneCore * interiorGrad) + bleedTint * ((wallBleed + sillBounce) * (1.0 - 0.65 * paneCore));

  // 2026-12-03: 먼 건물 불빛(×2.4)과 가까운 창문의 밝기를 일치시키되, 안개 시에는 Tfog로 거리에 따라 빠르게 흐려지며 감쇠합니다.
  float lum = (0.48 + 0.34 * rTone) * 2.6 * uWinGlow;
  float distFade = 1.0 - smoothstep(4500.0, 8500.0, vDistM);
  vec3 Tfog = T * mix(vec3(1.0), T, hazeAmt * 0.85) * koschGate;
  gl_FragColor = vec4(finalWinCol * lum * Tfog * distFade, 1.0);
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
  if (ndl > 0.0 && shadowVis > 0.001 && uSunAltRad > 0.002 && moonShare < 0.995) {
    ndl *= 1.0 - bf_neighborBuildingShadow(vGroundRel, vLocalH, vec2(sin(uSunAzRad), -cos(uSunAzRad)), uSunAltRad, shadowVis);
  }
  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad),
                   sin(uMoonAltRad),
                  -cos(uMoonAltRad) * cos(uMoonAzRad));
  float ndlMoon = uMoonAltRad > -0.02 ? max(0.0, dot(n, moon)) : 0.0;
  if (ndlMoon > 0.0 && shadowVis > 0.001 && uMoonAltRad > 0.002 && moonShare > 0.005) {
    ndlMoon *= 1.0 - bf_neighborBuildingShadow(vGroundRel, vLocalH, vec2(sin(uMoonAzRad), -cos(uMoonAzRad)), uMoonAltRad, shadowVis);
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
  float litDirect = clamp(mix(ndl, ndlMoon, moonShare) * cloudT, 0.0, 1.0);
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
    float hazeScale = 1.0 / max(1e-4, uExposure * atm_groundEyeAdapt(uSunAltDeg));
    col = col * T + haze * (1.0 - T) * hazeScale;
  }

  gl_FragColor = vec4(atm_display_ground(col * uExposure, uSaturation, uSunAltDeg), 1.0);
  if (uDiagRaw > 0.5) gl_FragColor = vec4(0.85, 0.85, 0.90, 1.0);
}
#endif
`;

/**
 * 2026-11-23 근·중거리(400 m 이내, 300 m 까지 원형 유지)의 가로등을 실제 3D 형태(기둥 · 팔 · 갓 · 전구)로 그리는 프로토타입 기하.
 * +X 방향을 도로 안쪽으로 두고(셰이더에서 aLampDir 로 회전), part=0 은 기둥·팔·갓, part=1 은 아래쪽 전구 발광면.
 */
function createLampPrototypeGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const parts: number[] = [];

  const pushQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    n: [number, number, number],
    part: number,
  ) => {
    for (const p of [a, b, c, a, c, d]) {
      positions.push(p[0], p[1], p[2]);
      normals.push(n[0], n[1], n[2]);
      parts.push(part);
    }
  };

  const addTaperBox = (
    x0: number, x1: number,
    y0: number, y1: number,
    z0: number, z1: number,
    topScaleXZ: number,
    part: number,
  ) => {
    const cx = (x0 + x1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    const tx0 = cx + (x0 - cx) * topScaleXZ;
    const tx1 = cx + (x1 - cx) * topScaleXZ;
    const tz0 = cz + (z0 - cz) * topScaleXZ;
    const tz1 = cz + (z1 - cz) * topScaleXZ;

    pushQuad([tx0, y1, tz1], [tx1, y1, tz1], [tx1, y1, tz0], [tx0, y1, tz0], [0, 1, 0], part);
    pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], part);
    pushQuad([x0, y0, z1], [x1, y0, z1], [tx1, y1, tz1], [tx0, y1, tz1], [0, 0, 1], part);
    pushQuad([x1, y0, z0], [x0, y0, z0], [tx0, y1, tz0], [tx1, y1, tz0], [0, 0, -1], part);
    pushQuad([x1, y0, z1], [x1, y0, z0], [tx1, y1, tz0], [tx1, y1, tz1], [1, 0, 0], part);
    pushQuad([x0, y0, z0], [x0, y0, z1], [tx0, y1, tz1], [tx0, y1, tz0], [-1, 0, 0], part);
  };

  // 1) 기둥 (0 ~ 8.6m, 아래 0.26m → 위 0.16m)
  addTaperBox(-0.13, 0.13, 0.0, 8.60, -0.13, 0.13, 0.62, 0.0);
  // 2) 수평 암 / 브래킷 (기둥 꼭대기에서 도로 안쪽 +X 로 1.45m 뻗음)
  addTaperBox(0.02, 1.45, 8.38, 8.54, -0.06, 0.06, 1.0, 0.0);
  // 3) 등기구 갓 (위쪽과 옆쪽을 덮는 갓 — 밤하늘 위에서도 가로등 윤곽이 뚜렷함)
  addTaperBox(1.12, 1.80, 8.50, 8.68, -0.22, 0.22, 0.88, 0.0);
  // 4) 아래쪽 발광 전구판 (갓 아래에만 위치해 위쪽 별과 섞이지 않음)
  addTaperBox(1.18, 1.72, 8.43, 8.50, -0.16, 0.16, 1.0, 1.0);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('aPart', new THREE.Float32BufferAttribute(parts, 1));
  return geo;
}

export interface BuildingFieldHandle {
  mesh: THREE.Mesh;
  distMesh: THREE.Mesh;
  litMesh: THREE.Mesh;
  windowMesh: THREE.Mesh;
  /** 2026-11-18 중·원거리 가로등 점(지평선 아래 도로용). 부르는 쪽이 씬의 LAYER_MID 에 넣습니다. */
  lampPoints: THREE.Points;
  /** 원거리 건물 층별 야간 불빛 점(3D 메시 없이 밤에만 표시). */
  farLightPoints: THREE.Points;
  /** 원거리 건물 세로 실루엣 띠(불빛 점 사이가 투명해 보이지 않게 가림). */
  farLightSilhouettes: THREE.Mesh;
  setFarBuildingLights: (data: FarBuildingLightData | null) => void;
  /** 먼 도시(24~330 km) 불빛 점(밤 불빛 지도에서). 부르는 쪽이 씬의 LAYER_MID 에 넣습니다. */
  cityLightPoints: THREE.Points;
  setCityLights: (data: CityLightPointData | null) => void;
  /** 먼 도시 불빛의 밤 정도(0~1). 지역 빛지도 배율은 곱하지 않습니다. */
  setCityLightGlow: (glow: number) => void;
  /** 2026-11-23 근·중거리(400 m 이내, 300 m 까지 원형 유지)의 실제 3D 가로등 형태(기둥·팔·갓·전구). */
  lampMesh3D: THREE.Mesh;
  /** 가로등 자리(동 x, 남 z, m) 쌍과 선택적 도로 방향 벡터(dx, dz). null 이면 지웁니다. */
  setLamps: (xz: Float32Array | null | undefined, dirs?: Float32Array | null | undefined) => void;
  /** 원거리(1~30 km) 도로 중심선 일렬 가로등 자리(동 x, 남 z, m) 쌍. */
  setFarLamps: (xz: Float32Array | null | undefined) => void;
  /** 가로등 밝기(0 = 끔)와 화면 배율(점 크기). */
  setLampGlow: (glow: number, pixelRatio?: number) => void;
  material: THREE.ShaderMaterial;
  setBuildings: (data: BuildingMeshData | null) => void;
  setPatch: (patch: DemPatch | null, eyePatch?: DemPatch | null, farPatch?: DemPatch | null) => void;
  /** 눈이 (lat, lon) 으로 옮겨 갔다고 알립니다(`TerrainFieldHandle.setObserver` 와 같음). */
  setObserver: (lat: number, lon: number) => void;
  /** 건물 기준점 대비 현재 눈의 오프셋(동쪽 m, 남쪽 m)을 셰이더에 전달해 이동 중에도 건물이 부드럽게 지나가게 합니다. */
  setEyeOffset: (eastM: number, southM: number) => void;
  setVisible: (v: boolean) => void;
  setWindowLighting: (rate: number, glow: number) => void;
  hasGeometry: () => boolean;
  geomSerial: () => number;
  /** 건물 높이장 텍스처(지형 및 이웃 건물 그림자 캐스팅용). */
  heightMap: () => { texture: THREE.Texture | null; halfM: number };
  dispose: () => void;
}

export function createBuildingField(opts: { observerElevM?: number; eyeHeightM?: number } = {}): BuildingFieldHandle {
  const emptyBldHeightTex = createEmptyBuildingHeightTexture();
  let activeBldHeightTex: THREE.DataTexture | null = null;
  let activeBldHeightHalfM = BUILDING_HEIGHT_HALF_M;

  const uniforms: Record<string, THREE.IUniform> = {
    ...makeTuningUniforms(),
    ...makeDemUniforms(null),
    ...makeDemUniforms(null, 'demEye'),
    ...makeDemUniforms(null, 'demFar'),
    uObsElevM: { value: opts.observerElevM ?? 0 },
    uEyeHeightM: { value: opts.eyeHeightM ?? 1.6 },
    uBlendInner: { value: 0.30 },
    uBldEyeOffset: { value: new THREE.Vector2(0, 0) },
    uBldHeightTex: { value: emptyBldHeightTex },
    uBldHeightValid: { value: 0 },
    uBldHeightHalfM: { value: BUILDING_HEIGHT_HALF_M },
    uDepthOnly: { value: 0 },
    uSunAzRad: { value: 0 },
    uSunAltRad: { value: 0.5 },
    uSunAltDeg: { value: 30 },
    uMoonAzRad: { value: 0 },
    uMoonAltRad: { value: -0.5 },
    uSurfaceIrr: { value: new THREE.Vector3(0.3, 0.3, 0.3) },
    uSunRadiance: { value: new THREE.Vector3(1.5, 1.4, 1.2) },
    uMoonRadiance: { value: new THREE.Vector3(0, 0, 0) },
    uExposure: { value: 1 },
    uSaturation: { value: 1 },
    uHazeRadiance: { value: new THREE.Vector3(0.3, 0.4, 0.6) },
    uAerial: { value: 1 },
    uBeta: { value: 0.08 },
    uFogExtKm: { value: 0.0 },
    uAngstrom: { value: 1.3 },
    uElevScale: { value: 1 },
    uOzoneDU: { value: 300 },
    uOvercast: { value: 0 },
    uDiagRaw: { value: 0 },
    uCityWallGain: { value: 0 },
    uFlatFacade: { value: 0 },
    uCityDirXZ: { value: new THREE.Vector2(0, -1) },
    uWinRate: { value: 0.46 },
    uWinGlow: { value: 0 },
    uCityGlow: { value: 0 },
    uLampGlow: { value: 0 },
    uLampPx: { value: 1 },
    uSnowCover: { value: 0 },
    uSnowLineM: { value: 6000 },
    uSnowBeltM: { value: 180 },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: BUILDING_VERT,
    fragmentShader: BUILDING_FRAG,
    side: THREE.FrontSide,
    depthWrite: true,
    depthTest: true,
  });

  const distMaterial = material.clone();
  distMaterial.uniforms = material.uniforms;
  distMaterial.defines = { TERRAIN_DIST_OUT: 1 };
  distMaterial.transparent = false;
  distMaterial.blending = THREE.NoBlending;

  const litMaterial = material.clone();
  litMaterial.uniforms = material.uniforms;
  litMaterial.defines = { TERRAIN_LIT_OUT: 1 };
  litMaterial.transparent = false;
  litMaterial.blending = THREE.NoBlending;

  const windowMaterial = material.clone();
  windowMaterial.uniforms = material.uniforms;
  windowMaterial.defines = { TERRAIN_WINDOW_OUT: 1 };
  windowMaterial.transparent = true;
  windowMaterial.blending = THREE.AdditiveBlending;
  windowMaterial.depthWrite = false;
  windowMaterial.depthTest = true;
  windowMaterial.depthFunc = THREE.LessEqualDepth;
  windowMaterial.polygonOffset = true;
  windowMaterial.polygonOffsetFactor = -1;
  windowMaterial.polygonOffsetUnits = -1;

  const emptyGeo = new THREE.BufferGeometry();
  const mesh = new THREE.Mesh(emptyGeo, material);
  mesh.name = 'buildingField';
  mesh.frustumCulled = false;
  mesh.visible = false;

  const distMesh = new THREE.Mesh(emptyGeo, distMaterial);
  distMesh.name = 'buildingFieldDist';
  distMesh.frustumCulled = false;
  distMesh.visible = false;
  distMesh.layers.set(LAYER_TERRAIN_DIST);

  const litMesh = new THREE.Mesh(emptyGeo, litMaterial);
  litMesh.name = 'buildingFieldLit';
  litMesh.frustumCulled = false;
  litMesh.visible = false;
  litMesh.layers.set(LAYER_TERRAIN_LIT);

  const windowMesh = new THREE.Mesh(emptyGeo, windowMaterial);
  windowMesh.name = 'buildingFieldWindows';
  windowMesh.frustumCulled = false;
  windowMesh.visible = false;

  // 2026-11-18 중·원거리 가로등 점(밤에 지평선 아래 도로만 보임).
  const lampMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: LAMP_VERT,
    fragmentShader: LAMP_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
  });
  const lampPoints = new THREE.Points(new THREE.BufferGeometry(), lampMaterial);
  lampPoints.name = 'streetLamps';
  lampPoints.frustumCulled = false;
  lampPoints.visible = false;

  const farLightMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: FAR_BLD_LIGHT_VERT,
    fragmentShader: FAR_BLD_LIGHT_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
  });
  const farLightPoints = new THREE.Points(new THREE.BufferGeometry(), farLightMaterial);
  farLightPoints.name = 'farBuildingLights';
  farLightPoints.frustumCulled = false;
  farLightPoints.visible = false;

  const farSilMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: FAR_BLD_SIL_VERT,
    fragmentShader: FAR_BLD_SIL_FRAG,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: true,
    depthTest: true,
  });
  const farLightSilhouettes = new THREE.Mesh(new THREE.BufferGeometry(), farSilMaterial);
  farLightSilhouettes.name = 'farBuildingSilhouettes';
  farLightSilhouettes.frustumCulled = false;
  farLightSilhouettes.visible = false;

  const cityLightMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: CITY_LIGHT_VERT,
    fragmentShader: CITY_LIGHT_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
  });
  const cityLightPoints = new THREE.Points(new THREE.BufferGeometry(), cityLightMaterial);
  cityLightPoints.name = 'farCityLights';
  cityLightPoints.frustumCulled = false;
  cityLightPoints.visible = false;

  // 2026-11-23 아주 가까운 가로등 3D 형태(기둥·팔·갓·전구). 불투명 메시라 밤하늘 별을 가리고 형태가 구분됨.
  const lampProto = createLampPrototypeGeometry();
  const lamp3DMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: LAMP_3D_VERT,
    fragmentShader: LAMP_3D_FRAG,
    side: THREE.FrontSide,
    transparent: true,
    depthWrite: true,
    depthTest: true,
  });
  const emptyInstGeo = new THREE.InstancedBufferGeometry();
  emptyInstGeo.attributes.position = lampProto.attributes.position;
  emptyInstGeo.attributes.normal = lampProto.attributes.normal;
  emptyInstGeo.attributes.aPart = lampProto.attributes.aPart;
  emptyInstGeo.instanceCount = 0;
  const lampMesh3D = new THREE.Mesh(emptyInstGeo, lamp3DMaterial);
  lampMesh3D.name = 'streetLamps3D';
  lampMesh3D.frustumCulled = false;
  lampMesh3D.visible = false;

  let hasLamps = false;
  let hasFarLights = false;
  let hasCityLights = false;
  let nearLampCount = 0;
  let rawLampXZ: Float32Array | null = null;
  let rawLampDirs: Float32Array | null = null;
  let rawFarLampXZ: Float32Array | null = null;
  let lastLampFilterEastM = Number.NaN;
  let lastLampFilterSouthM = Number.NaN;
  const NEAR_LAMP_RADIUS_M = 435;

  let currentGeo = emptyGeo;
  let hasData = false;
  let enabled = false;
  let serial = 0;

  const rebuildNearLamps3D = (eastM: number, southM: number, force = false) => {
    if (!force && Number.isFinite(lastLampFilterEastM) && Math.hypot(eastM - lastLampFilterEastM, southM - lastLampFilterSouthM) < 25) {
      return;
    }
    markCameraEvent('lamp3DRebuild');
    lastLampFilterEastM = eastM;
    lastLampFilterSouthM = southM;

    const old3D = lampMesh3D.geometry;
    const instGeo = new THREE.InstancedBufferGeometry();
    instGeo.attributes.position = lampProto.attributes.position;
    instGeo.attributes.normal = lampProto.attributes.normal;
    instGeo.attributes.aPart = lampProto.attributes.aPart;

    const xz = rawLampXZ;
    const dirs = rawLampDirs;
    const n = xz ? Math.floor(xz.length / 2) : 0;
    if (n > 0) {
      const r2 = NEAR_LAMP_RADIUS_M * NEAR_LAMP_RADIUS_M;
      const keepIdx: number[] = [];
      for (let i = 0; i < n; i++) {
        const dx = xz![i * 2] - eastM;
        const dz = xz![i * 2 + 1] - southM;
        if (dx * dx + dz * dz <= r2) keepIdx.push(i);
      }
      const m = keepIdx.length;
      nearLampCount = m;
      if (m > 0) {
        const xzAttr = new Float32Array(m * 2);
        const dirAttr = new Float32Array(m * 2);
        for (let k = 0; k < m; k++) {
          const i = keepIdx[k];
          xzAttr[k * 2] = xz![i * 2];
          xzAttr[k * 2 + 1] = xz![i * 2 + 1];
          if (dirs && dirs.length >= (i + 1) * 2) {
            dirAttr[k * 2] = dirs[i * 2];
            dirAttr[k * 2 + 1] = dirs[i * 2 + 1];
          } else {
            dirAttr[k * 2] = 1;
            dirAttr[k * 2 + 1] = 0;
          }
        }
        instGeo.setAttribute('aLampXZ', new THREE.InstancedBufferAttribute(xzAttr, 2));
        instGeo.setAttribute('aLampDir', new THREE.InstancedBufferAttribute(dirAttr, 2));
        instGeo.instanceCount = m;
      } else {
        instGeo.instanceCount = 0;
      }
    } else {
      nearLampCount = 0;
      instGeo.instanceCount = 0;
    }
    lampMesh3D.geometry = instGeo;
    old3D.dispose();
  };

  const rebuildLampPointsGeometry = () => {
    const old = lampPoints.geometry;
    const geo = new THREE.BufferGeometry();
    const nNear = rawLampXZ ? Math.floor(rawLampXZ.length / 2) : 0;
    const nFar = rawFarLampXZ ? Math.floor(rawFarLampXZ.length / 2) : 0;
    if (nNear + nFar > 0) {
      const coords: number[] = [];
      // 근거리(urbanMask ±3.2 km)와 원거리(farTiles 1~30 km) 겹침 구간에서 같은 도로 가로등이 두 번 찍히지 않게 22 m 격자로 중복 제거
      const CELL = 22;
      const seen = nNear > 0 && nFar > 0 ? new Set<number>() : null;
      if (rawLampXZ) {
        for (let i = 0; i < nNear; i++) {
          const x = rawLampXZ[i * 2];
          const z = rawLampXZ[i * 2 + 1];
          coords.push(x, 8.6, z);
          if (seen) {
            const gx = Math.floor(x / CELL);
            const gz = Math.floor(z / CELL);
            seen.add(gx * 100003 + gz);
          }
        }
      }
      if (rawFarLampXZ) {
        for (let i = 0; i < nFar; i++) {
          const x = rawFarLampXZ[i * 2];
          const z = rawFarLampXZ[i * 2 + 1];
          if (seen) {
            const gx = Math.floor(x / CELL);
            const gz = Math.floor(z / CELL);
            if (
              seen.has(gx * 100003 + gz) ||
              seen.has((gx - 1) * 100003 + gz) ||
              seen.has((gx + 1) * 100003 + gz) ||
              seen.has(gx * 100003 + (gz - 1)) ||
              seen.has(gx * 100003 + (gz + 1))
            ) {
              continue;
            }
          }
          coords.push(x, 8.6, z);
        }
      }
      if (coords.length > 0) {
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(coords), 3));
      }
      hasLamps = coords.length > 0;
    } else {
      hasLamps = false;
    }
    lampPoints.geometry = geo;
    old.dispose();
    serial++;
  };

  const syncVisibility = () => {
    const eyeH = Number(uniforms.uEyeHeightM?.value ?? 1.6);
    const show = enabled && hasData;
    mesh.visible = show;
    distMesh.visible = show;
    litMesh.visible = show;
    uniforms.uBldHeightValid.value = show && activeBldHeightTex ? 1 : 0;
    windowMesh.visible = show && eyeH <= 650 && Number(uniforms.uWinGlow.value) > 0.001 && Number(uniforms.uWinRate.value) > 0;
    lampPoints.visible = hasLamps && eyeH <= 1800 && Number(uniforms.uLampGlow.value) > 0.001;
    farLightPoints.visible = hasFarLights && eyeH <= 1800 && Number(uniforms.uWinGlow.value) > 0.001 && Number(uniforms.uWinRate.value) > 0;
    farLightSilhouettes.visible = hasFarLights && eyeH <= 1800;
    cityLightPoints.visible = hasCityLights && eyeH <= 6000 && Number(uniforms.uCityGlow.value) > 0.001;
    lampMesh3D.visible = hasLamps && nearLampCount > 0 && eyeH <= 220;
  };

  return {
    mesh,
    distMesh,
    litMesh,
    windowMesh,
    lampPoints,
    farLightPoints,
    farLightSilhouettes,
    cityLightPoints,
    setCityLights: (data) => {
      const old = cityLightPoints.geometry;
      const geo = new THREE.BufferGeometry();
      if (data && data.count > 0) {
        geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
        geo.setAttribute('aLightSeed', new THREE.BufferAttribute(data.seeds, 2));
        geo.setAttribute('aAmp', new THREE.BufferAttribute(data.amps, 1));
        geo.setAttribute('aSize', new THREE.BufferAttribute(data.sizes, 1));
        geo.setAttribute('aMid', new THREE.BufferAttribute(data.mids, 1));
        hasCityLights = true;
      } else {
        hasCityLights = false;
      }
      cityLightPoints.geometry = geo;
      old.dispose();
      syncVisibility();
    },
    setCityLightGlow: (glow) => {
      uniforms.uCityGlow.value = clamp01(glow);
      syncVisibility();
    },
    lampMesh3D,
    material,
    setFarBuildingLights: (data) => {
      const old = farLightPoints.geometry;
      const oldSil = farLightSilhouettes.geometry;
      const geo = new THREE.BufferGeometry();
      const silGeo = new THREE.BufferGeometry();
      if (data && data.count > 0) {
        geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
        geo.setAttribute('aLightSeed', new THREE.BufferAttribute(data.seeds, 2));
        if (data.silCount > 0) {
          silGeo.setAttribute('position', new THREE.BufferAttribute(data.silPositions, 3));
          silGeo.setAttribute('aSide', new THREE.BufferAttribute(data.silSides, 1));
          silGeo.setIndex(new THREE.BufferAttribute(data.silIndices, 1));
        }
        hasFarLights = true;
      } else {
        hasFarLights = false;
      }
      farLightPoints.geometry = geo;
      farLightSilhouettes.geometry = silGeo;
      old.dispose();
      oldSil.dispose();
      syncVisibility();
    },
    setLamps: (xz, dirs) => {
      const n = xz ? Math.floor(xz.length / 2) : 0;
      rawLampXZ = n > 0 && xz ? xz : null;
      rawLampDirs = n > 0 && dirs ? dirs : null;
      rebuildLampPointsGeometry();
      const curOff = material.uniforms.uBldEyeOffset?.value as THREE.Vector2 | undefined;
      rebuildNearLamps3D(curOff?.x ?? 0, curOff?.y ?? 0, true);
      syncVisibility();
    },
    setFarLamps: (xz) => {
      const n = xz ? Math.floor(xz.length / 2) : 0;
      rawFarLampXZ = n > 0 && xz ? xz : null;
      rebuildLampPointsGeometry();
      syncVisibility();
    },
    setLampGlow: (glow, pixelRatio) => {
      uniforms.uLampGlow.value = Math.max(0, Math.min(1.5, Number.isFinite(glow) ? glow : 0));
      if (pixelRatio != null && Number.isFinite(pixelRatio)) uniforms.uLampPx.value = Math.max(1, pixelRatio);
      syncVisibility();
    },
    setBuildings: (data) => {
      serial++;
      const nextGeo = data ? createBuildingThreeGeometry(data) : new THREE.BufferGeometry();
      mesh.geometry = nextGeo;
      distMesh.geometry = nextGeo;
      litMesh.geometry = nextGeo;
      windowMesh.geometry = nextGeo;
      if (currentGeo !== nextGeo) currentGeo.dispose();
      currentGeo = nextGeo;
      hasData = !!data && data.vertexCount > 0;
      if (activeBldHeightTex) {
        activeBldHeightTex.dispose();
        activeBldHeightTex = null;
      }
      if (hasData && data?.pick) {
        const hm = buildBuildingHeightTexture(data.pick);
        if (hm) {
          activeBldHeightTex = hm.texture;
          activeBldHeightHalfM = hm.halfM;
        }
      }
      uniforms.uBldHeightTex.value = activeBldHeightTex ?? emptyBldHeightTex;
      uniforms.uBldHeightHalfM.value = activeBldHeightHalfM;
      syncVisibility();
    },
    setObserver: (lat, lon) => {
      const dp = material.userData.demPatches as Record<string, DemPatch | null | undefined> | undefined;
      if (!dp) return;
      for (const k of ['dem', 'demEye', 'demFar']) setDemObserver(material.uniforms, k, dp[k], lat, lon);
    },
    setEyeOffset: (eastM, southM) => {
      const ex = Number.isFinite(eastM) ? eastM : 0;
      const sz = Number.isFinite(southM) ? southM : 0;
      const v = material.uniforms.uBldEyeOffset?.value as THREE.Vector2 | undefined;
      if (v) v.set(ex, sz);
      if (hasLamps) {
        rebuildNearLamps3D(ex, sz, false);
        syncVisibility();
      }
    },
    setPatch: (patch, eyePatch, farPatch) => {
      const dp = (material.userData.demPatches ??= {}) as Record<string, DemPatch | null | undefined>;
      dp.dem = patch;
      if (eyePatch !== undefined) dp.demEye = eyePatch;
      if (farPatch !== undefined) dp.demFar = farPatch;
      const put = (u: Record<string, { value: unknown }>) => {
        Object.entries(u).forEach(([k, v]) => {
          if (material.uniforms[k]) material.uniforms[k].value = v.value;
        });
      };
      put(makeDemUniforms(patch));
      if (eyePatch !== undefined) put(makeDemUniforms(eyePatch, 'demEye'));
      if (farPatch !== undefined) {
        put(makeDemUniforms(farPatch, 'demFar'));
        if (material.uniforms.uDemFarDespike) material.uniforms.uDemFarDespike.value = 1;
      }
    },
    setVisible: (v) => {
      enabled = v;
      syncVisibility();
    },
    setWindowLighting: (rate, glow) => {
      uniforms.uWinRate.value = clamp01(rate);
      uniforms.uWinGlow.value = clamp01(glow);
      syncVisibility();
    },
    hasGeometry: () => hasData,
    geomSerial: () => serial,
    heightMap: () => ({
      texture: enabled && hasData ? activeBldHeightTex : null,
      halfM: activeBldHeightHalfM,
    }),
    dispose: () => {
      currentGeo.dispose();
      activeBldHeightTex?.dispose();
      activeBldHeightTex = null;
      emptyBldHeightTex.dispose();
      material.dispose();
      distMaterial.dispose();
      litMaterial.dispose();
      windowMaterial.dispose();
      lampPoints.geometry.dispose();
      lampMaterial.dispose();
      farLightPoints.geometry.dispose();
      farLightMaterial.dispose();
      farLightSilhouettes.geometry.dispose();
      farSilMaterial.dispose();
      cityLightPoints.geometry.dispose();
      cityLightMaterial.dispose();
      lampMesh3D.geometry.dispose();
      lampProto.dispose();
      lamp3DMaterial.dispose();
    },
  };
}

/**
 * `TerrainField.updateTerrainFieldEye` 와 동일하게 카메라 원점 맞추기.
 */
export function updateBuildingFieldEye(handle: BuildingFieldHandle, camera: THREE.Camera): void {
  handle.mesh.position.copy(camera.position);
  handle.distMesh.position.copy(camera.position);
  handle.litMesh.position.copy(camera.position);
  handle.windowMesh.position.copy(camera.position);
  handle.lampPoints.position.copy(camera.position);
  handle.farLightSilhouettes.position.copy(camera.position);
  handle.farLightPoints.position.copy(camera.position);
  handle.cityLightPoints.position.copy(camera.position);
  handle.lampMesh3D.position.copy(camera.position);
  handle.distMesh.visible = handle.mesh.visible;
  handle.litMesh.visible = handle.mesh.visible;
}
