/**
 * TerrainFieldShaders.ts — 지형 높이장(정점 · 프래그먼트 · 산 능선 · 그림자 사전 굽기) GLSL 셰이더 모듈.
 */
import { DEM_GLSL, demGlsl } from '../../utils/terrain/demTiles';
import { ATMOSPHERE_GLSL, GROUND_DISPLAY_GLSL } from '../../utils/weather/atmosphere';
import { CLOUD_SHADOW_GLSL } from '../../utils/weather/cloudShadowMap';
import { TERRAIN_DIST_GLSL } from './SceneComposer';
import { LIT2_ENCODE_GLSL } from './terrainLook';
import {
  EARTH_RADIUS_EFFECTIVE_M_GLSL, GROUND_PROJECT_GLSL, RADIUS_FAR, RADIUS_NEAR, RADIUS_REF_FAR_M, RADIUS_REF_NEAR_M, TERRAIN_NOISE_GLSL,
} from './groundProjection';
import { roads3dOn } from '../../utils/terrain/roadTrial';
import { SOLID_ROAD_LAYER } from '../../utils/terrain/solidRoads';
import { LIGHT_HAZE_FRAG_GLSL } from './lightHazeGlsl';
import { GROUND_AERIAL_LUT_GLSL } from '../atmosphere/brunetonAerialGlsl';
import { SUN_SHADOW_RANGE_M, TERRAIN_HORIZON_GLSL } from './TerrainFieldFragCommon';
import { FIELD_FRAG_1 } from './TerrainFieldFrag1';
import { AMB_TILE_GLSL } from './terrainAmbient';
import { FIELD_FRAG_2 } from './TerrainFieldFrag2';
import { FIELD_FRAG_3 } from './TerrainFieldFrag3';
import { FIELD_FRAG_4 } from './TerrainFieldFrag4';
export { SUN_SHADOW_RANGE_M };
/** 격자 정점을 실제로 보이는 각도에 놓는 버텍스 셰이더. */
/**
 * 입체 도로(시험판 `roadTrial.ts`) — 땅 격자 뒤에 붙는 정점(`solidRoads.ts`). 끄면 모두 빈 글자라 셰이더가 예전과 같습니다.
 * aRoad = (높이 m, 조각 크기 m + 층 × SOLID_ROAD_LAYER). 조각 크기가 0 이면 땅 격자입니다. 자리는 도시 지도 기준이라 눈 쪽으로 옮깁니다.
 */
const R3D = roads3dOn();
const ROAD3D_HEAD = R3D ? `attribute vec2 aRoad;
attribute vec4 aRoadAttr;
uniform vec2 uUrbanEyeOffset;
invariant gl_Position;
` : '';
const ROAD3D_MOVE = R3D ? '  if (aRoad.y > 0.0) g -= uUrbanEyeOffset;\n' : '';
// 깊이는 거리의 로그라, 큰 삼각형 가운데는 실제보다 멀게 잡힙니다. 그 오차 상한(반경 폭/8 · (크기/거리)²)만큼 앞으로 당깁니다.
const ROAD3D_PULL = R3D ? `  if (aRoad.y > 0.0) {
    float rk = ${((RADIUS_FAR - RADIUS_NEAR) / Math.log(RADIUS_REF_FAR_M / RADIUS_REF_NEAR_M)).toFixed(3)};
    r = clamp(${RADIUS_NEAR.toFixed(1)} + rk * log(max(d, ${RADIUS_REF_NEAR_M.toFixed(2)}) / ${RADIUS_REF_NEAR_M.toFixed(2)}), ${RADIUS_NEAR.toFixed(1)}, ${RADIUS_FAR.toFixed(1)});
    float rl = floor(aRoad.y / ${SOLID_ROAD_LAYER.toFixed(1)});   // 겹치는 도로끼리의 층
    float rs = (aRoad.y - rl * ${SOLID_ROAD_LAYER.toFixed(1)}) / d;
    r -= min(0.5 * r, 0.2 + 0.1 * rl + rk * 0.125 * rs * rs);
  }
` : '';
const ROAD3D_ELEV = R3D ? '(aRoad.y > 0.0 ? aRoad.x : fieldElev(g))' : 'fieldElev(g)';
const ROAD3D_FLAT = R3D ? 'aRoad.y > 0.0 || ' : '';
// 큰 삼각형에서도 자리(vGround)가 원근대로 이어지게 w 를 실제 거리로 — 화면 자리와 깊이는 그대로입니다.
const ROAD3D_PERSP = R3D ? '  if (aRoad.y > 0.0) gl_Position *= vSlantM / r;\n' : '';

export const FIELD_VERT = /* glsl */ `
precision highp float;
#ifdef WEB_LIGHT_VERT
${demGlsl('dem', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demFar', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
uniform float uEyeGroundElevM;
uniform float uEyeGroundValid;
#else
${demGlsl('dem', { sea: false, bicubic: false, shore: false, extended: false })}
${demGlsl('demEye', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demFar', { sea: false, bicubic: false, shore: false, extended: false })}
#endif
${GROUND_PROJECT_GLSL}
uniform float uObsElevM;    // DEM 이 없을 때만 쓰는 발밑 고도 (m)
uniform float uEyeHeightM;  // 발밑에서 눈까지 (m)
varying float vDistM;
varying float vElevM;
varying vec3  vNormal;
varying vec2  vGround;   // 지상 좌표 (동, 남) m — 그림자 레이마치가 씁니다
varying vec3  vViewDir;  // 눈(메시 원점)에서 이 점으로 — 연무 색이 씁니다
varying float vSlantM;   // §117 눈에서 이 점까지 직선 거리(m) — 지형 거리 판이 씁니다
varying float vSeaDeep;  // 1 = 광역 해저 DEM 수심 3m 이상 심해 (SeaPlane과 동일 기준)
varying float vIsRoad;   // 1 = 입체 도로(solidRoads) 정점
varying vec4  vRoadAttr; // (uAcross, sAlong, carriageHalfW, flags)

/**
 * 관측자 **발밑** 고도 — 반드시 DEM 자신이 정합니다.
 */
float groundAtEye() {
#ifdef WEB_LIGHT_VERT
  return uEyeGroundValid > 0.5 ? uEyeGroundElevM : uObsElevM;
#else
  if (uDemEyeValid > 0.5 && demEye_inside(vec2(0.0)) > 0.5) return demEye_elevationAt(vec2(0.0));
  if (uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5) return dem_elevationAt(vec2(0.0));
  return uObsElevM;
#endif
}

uniform float uBlendInner;   // 촘촘→성김 넘기기를 시작하는 반지름 비율
uniform float uDepthOnly;    // 1 이면 깊이만 기록(볼륨 하늘 시 LAYER_MID 용) — 정점 법선 생략
uniform float uAmbValid;     // 1 이면 프래그먼트가 uAmbTex 에서 B-spline 기울기를 읽음
uniform float uBicubicNormal;

float tf_fineWeight(vec2 g) {
  float valid = (uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5) ? 1.0 : 0.0;
  float rp = dem_probeRadiusM();
  return valid * (1.0 - smoothstep(rp * uBlendInner, rp * 0.98, length(g)));
}

#ifdef WEB_LIGHT_VERT
float fieldElev(vec2 g) {
  bool hasFine = uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5;
  bool hasFar = uDemFarValid > 0.5 && demFar_inside(vec2(0.0)) > 0.5;
  float res = uObsElevM;
  if (hasFine || hasFar) {
    float w = hasFine ? (hasFar ? tf_fineWeight(g) : 1.0) : 0.0;
    float hFine = 0.0;
    float hFar = 0.0;
    if (w > 0.001) {
      vec2 gf = dem_inside(g) > 0.5 ? g : dem_clampGround(g);
      hFine = dem_elevation(dem_uv(gf));
    }
    if (w < 0.999) {
      vec2 gFar = demFar_inside(g) > 0.5 ? g : demFar_clampGround(g);
      hFar = demFar_elevation(demFar_uv(gFar));
    }
    res = mix(hFar, hFine, w);
  }
  return res;
}
#else
float fieldElev(vec2 g) {
  bool hasFine = uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5;
  bool hasFar = uDemFarValid > 0.5 && demFar_inside(vec2(0.0)) > 0.5;
  if (!hasFine && !hasFar) return uObsElevM;
  float w = hasFine ? (hasFar ? tf_fineWeight(g) : 1.0) : 0.0;
  float hFine = 0.0;
  if (w > 0.001) {
    bool inFine = dem_inside(g) > 0.5;
    vec2 uvFine = dem_uv(inFine ? g : dem_clampGround(g));
    hFine = dem_elevation(uvFine);
    if (inFine && uDemDespike > 0.5) hFine = dem_despikeApply(uvFine, hFine);
  }
  if (w >= 0.999) return hFine;
  bool inFar = demFar_inside(g) > 0.5;
  vec2 uvFar = demFar_uv(inFar ? g : demFar_clampGround(g));
  float hFar = demFar_elevation(uvFar);
  if (inFar && uDemFarDespike > 0.5) hFar = demFar_despikeApply(uvFar, hFar);
  if (w <= 0.001) return hFar;
  return mix(hFar, hFine, w);
}
#endif

#ifndef TERRAIN_DIST_OUT
#ifndef WEB_LIGHT_VERT
// 법선 차분용 빠른 고도 조회 (성긴 패치 despike 생략 — 정점 높이 h 자체는 fieldElev 로 despike 유지)
float fieldElevFast(vec2 g) {
  bool hasFine = uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5;
  bool hasFar = uDemFarValid > 0.5 && demFar_inside(vec2(0.0)) > 0.5;
  if (!hasFine && !hasFar) return uObsElevM;
  float w = hasFine ? (hasFar ? tf_fineWeight(g) : 1.0) : 0.0;
  float hFine = 0.0;
  if (w > 0.001) {
    vec2 gf = dem_inside(g) > 0.5 ? g : dem_clampGround(g);
    hFine = dem_elevation(dem_uv(gf));
  }
  if (w >= 0.999) return hFine;
  vec2 gFar = demFar_inside(g) > 0.5 ? g : demFar_clampGround(g);
  float hFar = demFar_elevation(demFar_uv(gFar));
  if (w <= 0.001) return hFar;
  return mix(hFar, hFine, w);
}
#endif
#endif

${ROAD3D_HEAD}void main() {
  vec2  g = vec2(position.x, position.z);   // (동, 남) m
  float r = position.y;                     // 깊이 순서용 반경
${ROAD3D_MOVE}  float d = max(length(g), 0.001);

${ROAD3D_PULL}  float h = ${ROAD3D_ELEV};
  vElevM = h;
  vDistM = d;
  vGround = g;
  vIsRoad = ${R3D ? '(aRoad.y > 0.0 ? 1.0 : 0.0)' : '0.0'};
${R3D ? '  vRoadAttr = aRoadAttr;\n' : '  vRoadAttr = vec4(0.0);\n'}

  // 법선은 실제 지상 간격으로 낸 유한차분입니다.
  // 거리 판(TERRAIN_DIST_OUT) 및 깊이 전용 패스(uDepthOnly), 그리고 프래그먼트가 구운 B-spline 법선을 덮어쓰는 구간은 DEM 조회를 건너뜁니다.
#ifdef TERRAIN_DIST_OUT
  vNormal = vec3(0.0, 1.0, 0.0);
#else
#if !defined(TERRAIN_LIT_OUT) && !defined(TERRAIN_LAMP_OUT)
  if (uDepthOnly > 0.5) {
    vNormal = vec3(0.0, 1.0, 0.0);
  } else
#endif
#ifndef TERRAIN_LAMP_OUT
  if (${ROAD3D_FLAT}uAmbValid > 0.5 && uBicubicNormal > 0.5 && uDemValid > 0.5 && uDemDespike < 0.5 && tf_fineWeight(g) > 0.65) {
    vNormal = vec3(0.0, 1.0, 0.0);
  } else
#endif
  {
    float e = max(8.0, d * 0.03);
#ifdef WEB_LIGHT_VERT
    float hx = fieldElev(g + vec2(e, 0.0)) - h;
    float hz = fieldElev(g + vec2(0.0, e)) - h;
#else
    float hx = fieldElevFast(g + vec2(e, 0.0)) - h;
    float hz = fieldElevFast(g + vec2(0.0, e)) - h;
#endif
    // (동, 남) 평면에서의 기울기 → 씬 좌표 법선 (+x 동, +z 남, +y 위)
    vNormal = normalize(vec3(-hx / e, 1.0, -hz / e));
  }
#endif

  float eyeElevM = groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  // §117 — 화면 자리는 각도로 놓지만(p 는 미터가 아님) 구름과 견줄 거리는 미터로 따로 냅니다.
  // 곡률 강하를 빼 구름 슬랩의 구면 교차와 같은 기하로 둡니다.
  float dzM = h - eyeElevM - d * d / (2.0 * ${EARTH_RADIUS_EFFECTIVE_M_GLSL});
  vSlantM = sqrt(d * d + dzM * dzM);
  vSeaDeep = (uDemFarValid > 0.5 && demFar_elevation(demFar_uv(demFar_inside(g) > 0.5 ? g : demFar_clampGround(g))) <= -3.0) ? 1.0 : 0.0;
  vViewDir = normalize(p);

  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
${ROAD3D_PERSP}}
`;

/**
 * 2단계에서는 **실루엣이 맞는가**가 판정입니다. 그래서 칠은 자료를 읽을 수
 * 있을 만큼만 합니다 — 조도 × 알베도에 램버트, 그리고 물은 해수면 아래로
 * 표시만 해 둡니다(진짜 물은 4단계에서 별도의 면으로 옵니다).
 */
/**
 * 땅색 — **조도 × 알베도**, 그 위에 경사·조간대·공기원근.
 *
 * ## 왜 한 가지 색으로는 안 되나
 *
 * 지금까지 지면은 알베도 하나(0.22, 0.17, 0.13)로 통째로 칠했습니다. 그러면
 * 실루엣이 아무리 정확해도 **판지 오려 붙인 것**처럼 보입니다. 자료에서
 * 공짜로 나오는 단서가 둘 있습니다.
 *
 * ### 1. 경사
 *
 * 지형 채색의 표준 수법입니다 — 완만한 곳은 흙이 남고 풀이 자라며, 급한
 * 사면은 씻겨 **암반이 드러납니다.** 법선의 y 하나로 나옵니다.
 *
 * 실측 알베도: 숲 0.12 · 마른 풀 0.23 · 흙 0.17 · 암반 0.20~0.25 ·
 * 마른 모래 0.35~0.40. 그래서 급사면은 **밝고 덜 붉게**, 완사면은 **어둡고
 * 따뜻하게** 기울입니다.
 *
 * ### 2. 조간대 (젖은 모래)
 *
 * 젖은 모래는 마른 모래보다 알베도가 **절반쯤**입니다. 물이 알갱이 사이를
 * 채우면 밖으로 산란돼 나올 빛이 내부 전반사로 되돌아가기 때문입니다.
 * 색만 바꾸면 안 되고 **어두워져야** 맞습니다.
 *
 * 폭은 거리가 아니라 **고도**로 잽니다. 그러면 완만한 모래밭은 띠가 넓고
 * 절벽은 좁은 것이 저절로 나옵니다 — 4·5단계 판정이 그걸 확인합니다.
 *
 * ## 공기원근
 *
 * 노을에는 지면을 **수 km 의 대기를 통해** 봅니다. 먼 곶이 납작한 청회색
 * 실루엣이 되는 것이 사진에서 가장 눈에 띄는 특징이고, 이게 없으면 원경이
 * 앞과 똑같은 색으로 서서 깊이가 죽습니다.
 *
 *     보이는 색 = 지면색 · T(d) + 그쪽 하늘빛 · (1 − T(d))
 *
 * 예전 능선 띠는 거리대 **세 개**에만 이걸 걸었습니다. 높이장은 화소마다
 * 진짜 거리가 있으므로 **연속으로** 겁니다.
 */
/**
 * §129 해 쪽 능선 굽기(SUN_SHADOW_BAKE_FRAG 한 화소)를 다른 셰이더가 읽는 함수 — 지형 셰이더의 sunRidgeZD 와 같은 부호화.
 * 볼륨 하늘(legacy 대기 원근)이 지형 그림자 속 공기의 길이를 구하는 데 씁니다. 반환: (눈 위 꼭대기 높이 m, 수평 거리 m).
 */
export const SUN_RIDGE_DECODE_GLSL = /* glsl */ `
vec2 sunRidgeZDFrom(sampler2D t0) {
  vec4 t = textureLod(t0, vec2(0.5, 0.5), 0.0);
  float v = (floor(t.r * 255.0 + 0.5) * 256.0 + floor(t.g * 255.0 + 0.5)) / 65535.0;
  float d = floor(t.b * 255.0 + 0.5) * 256.0 + floor(t.a * 255.0 + 0.5);
  return vec2(v * ${SUN_SHADOW_RANGE_M.toFixed(1)} * 2.0 - ${SUN_SHADOW_RANGE_M.toFixed(1)}, d);
}
`;


export const FIELD_FRAG = FIELD_FRAG_1 + FIELD_FRAG_2 + FIELD_FRAG_3 + FIELD_FRAG_4;

/**
 * 웹(Windows ANGLE D3D11) 전용 경량 정점 셰이더 — 거리 판(terrainField:dist)용.
 * #ifdef 죽은 분기·demEye·despike·법선 차분을 완전히 제거해 ~95줄·8탭으로 유지합니다.
 */
export const FIELD_VERT_WEB_DIST = /* glsl */ `
precision highp float;
${demGlsl('dem', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demFar', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${GROUND_PROJECT_GLSL}
uniform float uEyeGroundElevM;
uniform float uEyeGroundValid;
uniform float uObsElevM;
uniform float uEyeHeightM;
uniform float uBlendInner;
varying float vDistM;
varying float vElevM;
varying vec2  vGround;
varying float vSlantM;
varying float vSeaDeep;

float tf_fineWeight(vec2 g) {
  float valid = (uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5) ? 1.0 : 0.0;
  float rp = dem_probeRadiusM();
  return valid * (1.0 - smoothstep(rp * uBlendInner, rp * 0.98, length(g)));
}

float fieldElev(vec2 g) {
  bool hasFine = uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5;
  bool hasFar = uDemFarValid > 0.5 && demFar_inside(vec2(0.0)) > 0.5;
  float res = uObsElevM;
  if (hasFine || hasFar) {
    float w = hasFine ? (hasFar ? tf_fineWeight(g) : 1.0) : 0.0;
    float hFine = 0.0;
    float hFar = 0.0;
    if (w > 0.001) {
      vec2 gf = dem_inside(g) > 0.5 ? g : dem_clampGround(g);
      hFine = dem_elevation(dem_uv(gf));
    }
    if (w < 0.999) {
      vec2 gFar = demFar_inside(g) > 0.5 ? g : demFar_clampGround(g);
      hFar = demFar_elevation(demFar_uv(gFar));
    }
    res = mix(hFar, hFine, w);
  }
  return res;
}

${ROAD3D_HEAD}void main() {
  vec2  g = vec2(position.x, position.z);
  float r = position.y;
${ROAD3D_MOVE}  float d = max(length(g), 0.001);
${ROAD3D_PULL}  float h = ${ROAD3D_ELEV};
  vElevM = h;
  vDistM = d;
  vGround = g;
  float eyeElevM = (uEyeGroundValid > 0.5 ? uEyeGroundElevM : uObsElevM) + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  float dzM = h - eyeElevM - d * d / (2.0 * ${EARTH_RADIUS_EFFECTIVE_M_GLSL});
  vSlantM = sqrt(d * d + dzM * dzM);
  vSeaDeep = (uDemFarValid > 0.5 && demFar_elevation(demFar_uv(demFar_inside(g) > 0.5 ? g : demFar_clampGround(g))) <= -3.0) ? 1.0 : 0.0;
  gl_Position = projectionMatrix * viewMatrix * (modelMatrix * vec4(p, 1.0));
${ROAD3D_PERSP}}
`;

/** 웹 전용 거리 판(terrainField:dist) 경량 프래그먼트 셰이더 (~35줄). */
export const FIELD_FRAG_DIST = /* glsl */ `
precision highp float;
${demGlsl('dem', { seaOnly: true })}
${demGlsl('demFar', { seaOnly: true })}
${TERRAIN_DIST_GLSL}
uniform sampler2D uUrbanTex;
uniform float uUrbanValid;
uniform float uMvtWaterValid;
uniform float uUrbanHalfM;
uniform vec2  uUrbanEyeOffset;
varying float vDistM;
varying float vElevM;
varying vec2  vGround;
varying float vSlantM;
varying float vSeaDeep;

void main() {
  float seaFar = demFar_seaAt(vGround);
  float seaNear = dem_seaAt(vGround);
  float seaVal = uDemFarSeaValid > 0.5 ? seaFar : (uDemSeaValid > 0.5 ? seaNear : 1.0);
  vec2 wUv = (vGround + uUrbanEyeOffset + uUrbanHalfM) / max(1.0, 2.0 * uUrbanHalfM);
  float inW = step(0.02, wUv.x) * step(wUv.x, 0.98) * step(0.02, wUv.y) * step(wUv.y, 0.98) * step(0.5, uMvtWaterValid);
  float wEdge = 1.0 - smoothstep(0.82, 0.96, max(abs(wUv.x * 2.0 - 1.0), abs(wUv.y * 2.0 - 1.0)));
  vec4 uSample = texture2D(uUrbanTex, clamp(wUv, 0.0, 1.0));
  bool mvtDryLand = inW > 0.5 && vSeaDeep < 0.5 && uSample.g < 0.25 && (uSample.r * wEdge) >= 0.45 && vElevM >= -0.5;
  if (uDemValid > 0.5 && seaVal > 0.5 && !mvtDryLand && vElevM <= 0.0) discard;
  gl_FragColor = terrainDistEncode(vSlantM / 1000.0);
}
`;

/** 웹 전용 경량 정점 셰이더 — main / lit / lamp 공용 (~120줄, demEye·despike·죽은 분기 제거). */
export const FIELD_VERT_WEB = /* glsl */ `
precision highp float;
${demGlsl('dem', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demFar', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${GROUND_PROJECT_GLSL}
uniform float uEyeGroundElevM;
uniform float uEyeGroundValid;
uniform float uObsElevM;
uniform float uEyeHeightM;
uniform float uBlendInner;
uniform float uDepthOnly;
uniform float uAmbValid;
uniform float uBicubicNormal;
varying float vDistM;
varying float vElevM;
varying vec3  vNormal;
varying vec2  vGround;
varying vec3  vViewDir;
varying float vSlantM;
varying float vSeaDeep;
varying float vIsRoad;
varying vec4  vRoadAttr;

float tf_fineWeight(vec2 g) {
  float valid = (uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5) ? 1.0 : 0.0;
  float rp = dem_probeRadiusM();
  return valid * (1.0 - smoothstep(rp * uBlendInner, rp * 0.98, length(g)));
}

float fieldElev(vec2 g) {
  bool hasFine = uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5;
  bool hasFar = uDemFarValid > 0.5 && demFar_inside(vec2(0.0)) > 0.5;
  float res = uObsElevM;
  if (hasFine || hasFar) {
    float w = hasFine ? (hasFar ? tf_fineWeight(g) : 1.0) : 0.0;
    float hFine = 0.0;
    float hFar = 0.0;
    if (w > 0.001) {
      vec2 gf = dem_inside(g) > 0.5 ? g : dem_clampGround(g);
      hFine = dem_elevation(dem_uv(gf));
    }
    if (w < 0.999) {
      vec2 gFar = demFar_inside(g) > 0.5 ? g : demFar_clampGround(g);
      hFar = demFar_elevation(demFar_uv(gFar));
    }
    res = mix(hFar, hFine, w);
  }
  return res;
}

${ROAD3D_HEAD}void main() {
  vec2  g = vec2(position.x, position.z);
  float r = position.y;
${ROAD3D_MOVE}  float d = max(length(g), 0.001);
${ROAD3D_PULL}  float h = ${ROAD3D_ELEV};
  vElevM = h;
  vDistM = d;
  vGround = g;
  vIsRoad = ${R3D ? '(aRoad.y > 0.0 ? 1.0 : 0.0)' : '0.0'};
${R3D ? '  vRoadAttr = aRoadAttr;\n' : '  vRoadAttr = vec4(0.0);\n'}

#if !defined(TERRAIN_LIT_OUT) && !defined(TERRAIN_LAMP_OUT)
  if (uDepthOnly > 0.5) {
    vNormal = vec3(0.0, 1.0, 0.0);
  } else
#endif
#ifndef TERRAIN_LAMP_OUT
  if (${ROAD3D_FLAT}uAmbValid > 0.5 && uBicubicNormal > 0.5 && uDemValid > 0.5 && uDemDespike < 0.5 && tf_fineWeight(g) > 0.65) {
    vNormal = vec3(0.0, 1.0, 0.0);
  } else
#endif
  {
    float e = max(8.0, d * 0.03);
    float hx = fieldElev(g + vec2(e, 0.0)) - h;
    float hz = fieldElev(g + vec2(0.0, e)) - h;
    vNormal = normalize(vec3(-hx / e, 1.0, -hz / e));
  }

  float eyeElevM = (uEyeGroundValid > 0.5 ? uEyeGroundElevM : uObsElevM) + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  float dzM = h - eyeElevM - d * d / (2.0 * ${EARTH_RADIUS_EFFECTIVE_M_GLSL});
  vSlantM = sqrt(d * d + dzM * dzM);
  vSeaDeep = (uDemFarValid > 0.5 && demFar_elevation(demFar_uv(demFar_inside(g) > 0.5 ? g : demFar_clampGround(g))) <= -3.0) ? 1.0 : 0.0;
  vViewDir = normalize(p);
  gl_Position = projectionMatrix * viewMatrix * (modelMatrix * vec4(p, 1.0));
${ROAD3D_PERSP}}
`;

/** 웹 전용 Frame 0 폴백(terrainField:main) 경량 프래그먼트 셰이더 (~45줄). */
export const FIELD_FRAG_MAIN_LITE = /* glsl */ `
precision highp float;
${demGlsl('dem', { seaOnly: true })}
${demGlsl('demFar', { seaOnly: true })}
uniform float uDepthOnly;
uniform sampler2D uUrbanTex;
uniform float uUrbanValid;
uniform float uMvtWaterValid;
uniform float uUrbanHalfM;
uniform vec2  uUrbanEyeOffset;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform vec3  uAlbedo;
uniform vec3  uSurfaceIrr;
uniform vec3  uSunRadiance;
uniform vec3  uHazeRadiance;
uniform float uAerial;
uniform float uExposure;
varying float vDistM;
varying float vElevM;
varying vec3  vNormal;
varying vec2  vGround;
varying float vSeaDeep;

void main() {
  float seaFar = demFar_seaAt(vGround);
  float seaNear = dem_seaAt(vGround);
  float seaVal = uDemFarSeaValid > 0.5 ? seaFar : (uDemSeaValid > 0.5 ? seaNear : 1.0);
  vec2 wUv = (vGround + uUrbanEyeOffset + uUrbanHalfM) / max(1.0, 2.0 * uUrbanHalfM);
  float inW = step(0.02, wUv.x) * step(wUv.x, 0.98) * step(0.02, wUv.y) * step(wUv.y, 0.98) * step(0.5, uMvtWaterValid);
  float wEdge = 1.0 - smoothstep(0.82, 0.96, max(abs(wUv.x * 2.0 - 1.0), abs(wUv.y * 2.0 - 1.0)));
  vec4 uSample = texture2D(uUrbanTex, clamp(wUv, 0.0, 1.0));
  bool mvtDryLand = inW > 0.5 && vSeaDeep < 0.5 && uSample.g < 0.25 && (uSample.r * wEdge) >= 0.45 && vElevM >= -0.5;
  if (uDemValid > 0.5 && seaVal > 0.5 && !mvtDryLand && vElevM <= 0.0) discard;
  if (uDepthOnly > 0.5) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec3 nLite = normalize(vNormal);
  vec3 sunL = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
  float ndlLite = max(0.0, dot(nLite, sunL));
  vec3 litLite = uAlbedo * (uSurfaceIrr * 0.45 + uSunRadiance * ndlLite * 0.55);
  float hazeT = 1.0 - exp(-vDistM * 0.000045);
  vec3 colLite = mix(litLite, uHazeRadiance, clamp(hazeT * uAerial, 0.0, 0.85));
  gl_FragColor = vec4(pow(max(colLite * uExposure, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);
}
`;

/**
 * **해 쪽 지평선을 만드는 능선** — 한 화소짜리 굽기 (2026-10-02).
 *
 * 눈에서 해 방위로 지형을 훑어 고도각이 가장 큰 점(곡률 낙차 포함)을 찾고, 그 꼭대기의 **눈 위 높이
 * z** 와 **수평 거리 D** 를 굽습니다. 지형 셰이더의 hazeLitWeight 가 시선 위의 점마다 이 꼭대기를
 * 올려다본 각과 해 원반을 견줘, 그 점의 공기가 햇빛을 얼마나 받는지 냅니다.
 *
 * ⚠ 가림물은 **각도**로 고릅니다. 처음엔 "능선 꼭대기에서 해 고도각으로 내려온 그림자 경계가 눈 자리에서
 *   지나는 높이(z − D·tan(해 고도))"가 가장 큰 점을 골랐는데, 해가 능선들보다 넉넉히 높으면 그 값을
 *   **눈 바로 옆 땅**(눈높이만큼 아래, 수십 m)이 차지해 시선이 그 너머 전부 그늘로 계산됐습니다(도곡동 해 3°).
 *   반대로 먼 능선이 해를 반쯤 가려도 옆 땅이 이겨 그 능선을 놓칩니다. 해가 보이느냐는 각의 문제입니다.
 *
 * 눈 하나에 값 하나라 화소마다 훑으면 낭비입니다(휴대폰에서 화소당 수십 번 더 DEM 을 읽게 됩니다).
 * 그래서 해 방위·지형·눈높이가 바뀔 때만 이 패스를 한 번 그립니다 — 해 고도와는 무관합니다.
 * 걸음은 가까이 20m 에서 멀리 150m(성긴 패치 화소의 절반쯤)까지 — 24km 능선 꼭대기를 놓치지 않을 만큼.
 *
 * 인코딩: (z + 범위) / (2·범위) 를 16비트로 R(윗바이트)·G(아랫바이트), D(m)를 16비트로 B·A.
 */
export const SUN_SHADOW_BAKE_VERT = /* glsl */ `
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
export const SUN_SHADOW_BAKE_FRAG = /* glsl */ `
precision highp float;
${demGlsl('dem', { bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demEye', { bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demFar', { bicubic: false, despike: false, shore: false, extended: false })}
uniform float uObsElevM;
uniform float uEyeHeightM;
uniform float uSunAzRad;

float bakeGroundAtEye() {
  if (uDemEyeValid > 0.5 && demEye_inside(vec2(0.0)) > 0.5) return demEye_elevationAt(vec2(0.0));
  if (uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5) return dem_elevationAt(vec2(0.0));
  return uObsElevM;
}

void main() {
  float eye = bakeGroundAtEye() + uEyeHeightM;
  vec2 sunH = vec2(sin(uSunAzRad), -cos(uSunAzRad));
  float bestTan = -1.0e9;
  float zc = -${SUN_SHADOW_RANGE_M.toFixed(1)};
  float dOcc = 0.0;
  float t = 20.0;
  for (int i = 0; i < 320; i++) {
    vec2 g = sunH * t;
    float inFine = uDemValid > 0.5 ? dem_inside(g) : 0.0;
    float inFar = uDemFarValid > 0.5 ? demFar_inside(g) : 0.0;
    if (inFine < 0.5 && inFar < 0.5) break;
    float h = 0.0;
    if (inFine > 0.5) h = dem_elevationAt(g);
    else h = demFar_elevationAt(g);
    float z = h - eye - t * t / (2.0 * ${EARTH_RADIUS_EFFECTIVE_M_GLSL});
    if (z / t > bestTan) { bestTan = z / t; zc = z; dOcc = t; }
    t += clamp(t * 0.015, 25.0, 220.0);
  }
  float v = floor(clamp((zc + ${SUN_SHADOW_RANGE_M.toFixed(1)}) / ${(2 * SUN_SHADOW_RANGE_M).toFixed(1)}, 0.0, 1.0) * 65535.0 + 0.5);
  float hi = floor(v / 256.0);
  float w = floor(clamp(dOcc, 0.0, 65535.0) + 0.5);    // 능선까지 m (1m 간격)
  float whi = floor(w / 256.0);
  gl_FragColor = vec4(hi / 255.0, (v - hi * 256.0) / 255.0, whi / 255.0, (w - whi * 256.0) / 255.0);
}
`;

// 256×256 산 그림자 사전 굽기(해: R, 달: G) — dem_uv 좌표계로 굽고, uBakedShadeTex 는 선언하지 않아 되먹임을 피합니다.
export const SHADE_MAP_SIZE = 256;
export const TERRAIN_SHADE_BAKE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;
export const TERRAIN_SHADE_BAKE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
${demGlsl('dem', { bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demFar', { bicubic: false, despike: false, shore: false, extended: false })}
${TERRAIN_HORIZON_GLSL}
uniform float uShadow;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform vec3  uMoonRadiance;

vec2 encodeHz(float hz) {
  return vec2(
    clamp((hz + 0.10) / 0.60, 0.0, 1.0),
    clamp((hz - 0.50) / 0.60, 0.0, 1.0)
  );
}

void main() {
  if (uShadow < 0.5 || uDemValid < 0.5) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec2 g0 = (vUv * uDemBlock - uDemObs) * uDemSpanM;
  float h0 = dem_elevationAt(g0);
  float hzSun = -0.10;
  if (uSunAltRad > -0.02) {
    vec2 sunDir2D = vec2(sin(uSunAzRad), -cos(uSunAzRad));
    hzSun = terrainHorizonAngle(g0, h0, sunDir2D);
  }
  float hzMoon = -0.10;
  if (uMoonAltRad > 0.0 && length(uMoonRadiance) > 1e-4) {
    vec2 moonDir2D = vec2(sin(uMoonAzRad), -cos(uMoonAzRad));
    hzMoon = terrainHorizonAngle(g0, h0, moonDir2D);
  }
  gl_FragColor = vec4(encodeHz(hzSun), encodeHz(hzMoon));
}
`;

// 512×512 건물 그림자 사전 굽기(해: RG, 달: BA) — uBldHeightTex(bUv) 좌표계로 굽고, uBldShadeTex 는 선언하지 않아 되먹임을 피합니다.
export const BLD_SHADE_MAP_SIZE = 512;
export const TERRAIN_BLD_SHADE_BAKE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
${demGlsl('dem', { bicubic: false, despike: false, shore: false, extended: false })}
uniform sampler2D uBldHeightTex;
uniform float uBldHeightValid;
uniform float uBldHeightHalfM;
uniform sampler2D uDeckHeightTex;
uniform float uDeckHeightValid;
uniform vec2  uBldEyeOffset;
uniform float uShadow;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform vec3  uMoonRadiance;

vec2 encodeBldHz(float hz) {
  return vec2(
    clamp((hz + 0.05) / 0.80, 0.0, 1.0),
    clamp((hz - 0.75) / 0.80, 0.0, 1.0)
  );
}

float evalDeckGroundHz(vec2 uv, vec2 g, float t, float hGround0, bool hasDem0, float lightAltRad, float tanAlt) {
  vec3 dk = texture2D(uDeckHeightTex, uv).rgb * 127.5;
  if (dk.r < 0.25 && dk.b < 0.5) return -0.05;
  float dh = 0.0;
  if (hasDem0 && dem_inside(g) > 0.5) dh = dem_elevationAt(g) - hGround0;
  float hz = -0.05;
  if (dk.b > 0.5) {
    hz = max(hz, atan(dk.b + dh, max(t, 0.5)));
  }
  if (dk.r > dk.g + 0.25 && lightAltRad > 0.002) {
    float rayZ = t * tanAlt - dh;
    if (rayZ >= dk.g - 0.35 && rayZ <= dk.r + 0.35) {
      hz = max(hz, lightAltRad + 0.03);
    }
  }
  return hz;
}

float bakeBldHorizon(vec2 uv0, vec2 g0, float hGround0, bool hasDem0, vec2 lightHoriz, float lightAltRad) {
  float invSpan = 1.0 / max(1.0, 2.0 * uBldHeightHalfM);
  float tanAlt = tan(clamp(lightAltRad, 0.002, 1.54));
  float best = -0.05;
  if (uDeckHeightValid > 0.5) {
    for (int k = 0; k < 3; k++) {
      float tk = k == 0 ? 1.5 : (k == 1 ? 3.5 : 6.5);
      vec2 uv = uv0 + lightHoriz * (tk * invSpan);
      if (uv.x <= 0.002 || uv.x >= 0.998 || uv.y <= 0.002 || uv.y >= 0.998) continue;
      best = max(best, evalDeckGroundHz(uv, g0 + lightHoriz * tk, tk, hGround0, hasDem0, lightAltRad, tanAlt));
    }
  }
  for (int i = 0; i < 16; i++) {
    float u = (float(i) + 0.35) / 16.0;
    float t = 3.0 + 28.0 * u + 330.0 * u * u;
    vec2 uv = uv0 + lightHoriz * (t * invSpan);
    if (uv.x <= 0.002 || uv.x >= 0.998 || uv.y <= 0.002 || uv.y >= 0.998) continue;
    vec2 g = g0 + lightHoriz * t;
    if (uBldHeightValid > 0.5) {
      vec4 tx = texture2D(uBldHeightTex, uv);
      float bh = (tx.r + tx.g) * 255.0 + tx.b;
      if (bh > 1.0) {
        float dh = 0.0;
        if (hasDem0 && dem_inside(g) > 0.5) dh = dem_elevationAt(g) - hGround0;
        best = max(best, atan(bh + dh, t));
      }
    }
    if (uDeckHeightValid > 0.5) {
      best = max(best, evalDeckGroundHz(uv, g, t, hGround0, hasDem0, lightAltRad, tanAlt));
    }
  }
  return best;
}

void main() {
  if (uShadow < 0.5 || (uBldHeightValid < 0.5 && uDeckHeightValid < 0.5)) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec2 p0 = (vUv * 2.0 - 1.0) * uBldHeightHalfM;
  vec2 g0 = p0 - uBldEyeOffset;
  bool hasDem0 = uDemValid > 0.5 && dem_inside(g0) > 0.5;
  float hGround0 = 0.0;
  if (hasDem0) hGround0 = dem_elevationAt(g0);

  float hzSun = -0.05;
  if (uSunAltRad > -0.02) {
    vec2 sunDir2D = vec2(sin(uSunAzRad), -cos(uSunAzRad));
    hzSun = bakeBldHorizon(vUv, g0, hGround0, hasDem0, sunDir2D, uSunAltRad);
  }
  float hzMoon = -0.05;
  if (uMoonAltRad > 0.002 && length(uMoonRadiance) > 1e-4) {
    vec2 moonDir2D = vec2(sin(uMoonAzRad), -cos(uMoonAzRad));
    hzMoon = bakeBldHorizon(vUv, g0, hGround0, hasDem0, moonDir2D, uMoonAltRad);
  }
  gl_FragColor = vec4(encodeBldHz(hzSun), encodeBldHz(hzMoon));
}
`;

// 512×512 지표 기상 사전 굽기(R: 지형 적설, G: 비 젖음, B: 눈드리프트, A: 건물 지붕 적설)
// dem_uv 좌표계로 굽고, uSurfaceWeatherTex 는 선언하지 않아 WebGL 되먹임을 피합니다.
export const WEATHER_MAP_SIZE = 512;
export const TERRAIN_WEATHER_BAKE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
${demGlsl('dem', { despike: false, shore: false, extended: false })}
${TERRAIN_NOISE_GLSL}
uniform sampler2D uAmbTex;
uniform float uAmbValid;${AMB_TILE_GLSL}
uniform sampler2D uTerrainAttrTex;
uniform float uTerrainAttrValid;
uniform sampler2D uBakedShadeTex;
uniform float uBakedShadeValid;
uniform float uSunAltRad;
uniform float uOvercast;
uniform vec2  uNoiseEyeOffset;
uniform float uSnowCover;
uniform float uSnowLineM;
uniform float uSnowBeltM;
uniform float uSnowLatSign;
uniform float uRainWetness;

void main() {
  if (uDemValid < 0.5) {
    gl_FragColor = vec4(0.0, 0.0, 0.372, 0.0);
    return;
  }
  vec2 g0 = (vUv * uDemBlock - uDemObs) * uDemSpanM;
  vec2 wGround = g0 + uNoiseEyeOffset;
  float h0 = dem_elevationAt(g0);

  vec2 grad = vec2(0.0);
  float localConcavity = 0.0;
  if (uAmbValid > 0.5) {
    vec4 ambSample = texture2D(uAmbTex, ambTileUv(vUv, 0.0));
    vec2 encG = ambSample.ba * 2.0 - 1.0;
    grad = sign(encG) * encG * encG * 4.0;
    localConcavity = clamp((0.52 - ambSample.g) * 2.5, -0.75, 1.0);
  } else {
    grad = dem_gradientBicubic(g0);
  }
  vec4 attrS = uTerrainAttrValid > 0.5 ? texture2D(uTerrainAttrTex, vUv) : vec4(0.0, 0.0, 0.0, 0.5);
  float macroValley = (attrS.a - 0.5) * 2.0; // >0 깊은 계곡, <0 바람 맞는 능선
  vec3 n = normalize(vec3(-grad.x, 1.0, -grad.y));
  float ny = max(n.y, 1e-3);
  float slope = sqrt(max(0.0, 1.0 - ny * ny)) / ny;

  float terrainSnow = 0.0;
  float roofSnow = 0.0;
  float driftBase = 0.88;
  if (uSnowCover > 0.001 || h0 > uSnowLineM - uSnowBeltM * 2.8) {
    float shade = 0.0;
    float sunShadowFade = smoothstep(-0.02, 0.015, uSunAltRad);
    if (uBakedShadeValid > 0.5 && sunShadowFade > 0.001) {
      vec4 bHz = texture2D(uBakedShadeTex, vUv);
      float hzSun = -0.10 + (bHz.r + bHz.g) * 0.60;
      shade = smoothstep(uSunAltRad - 0.00463, uSunAltRad + 0.00463, hzSun) * sunShadowFade;
    }

    float aspectAngle = atan(n.x, n.z);
    float ridgeChuteWave = sin(aspectAngle * 3.0 + tn_noise(wGround / 320.0 + vec2(4.2, 7.8)) * 4.5);
    float gullyPull = (localConcavity * 0.65 + ridgeChuteWave * 0.35 * smoothstep(0.08, 0.45, slope) + macroValley * 0.45) * uSnowBeltM * 0.95;
    float macroSnowWave = (tn_noise(wGround / 1850.0 + vec2(1.7, 4.3)) - 0.5) * uSnowBeltM * 1.45
                        + (tn_noise(wGround / 420.0 + vec2(8.1, 2.9)) - 0.5) * uSnowBeltM * 0.95;
    float mesoSnowNoise = (tn_noise(wGround / 95.0 + vec2(3.7, 9.2)) - 0.5) * uSnowBeltM * 0.58
                        + (tn_noise(wGround / 22.0 + vec2(19.1, 4.3)) - 0.5) * uSnowBeltM * 0.26;
    float leeBias = -n.z * uSnowLatSign * (uSnowBeltM * 0.62) + shade * (uSnowBeltM * 0.38);
    float effectiveElevM = h0 + leeBias + gullyPull + macroSnowWave + mesoSnowNoise;
    float elevSnow = smoothstep(
      uSnowLineM - uSnowBeltM * 1.25,
      uSnowLineM + uSnowBeltM * 1.15,
      effectiveElevM
    );
    float rawSnow = max(uSnowCover, elevSnow);

    float patchN = 0.50 * tn_noise(wGround / 160.0 + vec2(12.3, 4.7))
                 + 0.32 * tn_noise(wGround / 38.0 + vec2(5.1, 13.7))
                 + 0.18 * tn_noise(wGround / 11.0 + vec2(21.4, 8.9))
                 + localConcavity * 0.14 + macroValley * 0.10;
    float patchLow = 0.92 - rawSnow * 1.12;
    float patchHigh = patchLow + 0.24 + rawSnow * 0.18;
    float patchMask = smoothstep(patchLow, patchHigh, patchN);
    float baseSnow = rawSnow * mix(patchMask, 1.0, smoothstep(0.48, 0.90, rawSnow));

    float ridgeScour = clamp(-localConcavity, 0.0, 0.75) * smoothstep(0.25, 0.65, slope) * 0.35
                     + clamp(-macroValley, 0.0, 1.0) * smoothstep(0.18, 0.55, slope) * 0.22;
    float slopeHold = (1.0 - smoothstep(0.44, 0.84, slope) * 0.80) * (1.0 - clamp(ridgeScour, 0.0, 0.75));
    float coastCliffSpray = attrS.r * smoothstep(0.28, 0.65, slope) * (1.0 - smoothstep(3.0, 24.0, h0));
    float shoreMelt = smoothstep(0.4, 2.4, h0) * (1.0 - coastCliffSpray * 0.75);
    terrainSnow = clamp(baseSnow * slopeHold * shoreMelt, 0.0, 1.0);
    roofSnow = clamp(baseSnow * shoreMelt, 0.0, 1.0);
    driftBase = 0.88 + 0.24 * tn_noise(wGround / 24.0 + 11.4);
  }

  float slopePool = 1.0 - smoothstep(0.65, 1.35, slope);
  float rainWet = clamp(uRainWetness * slopePool * (1.0 - terrainSnow), 0.0, 1.0);
  float driftEnc = clamp((driftBase - 0.72) / 0.43, 0.0, 1.0);
  gl_FragColor = vec4(terrainSnow, rainWet, driftEnc, roofSnow);
}
`;

// 384×384 정적 지형 속성맵 사전 굽기 (DEM 변경 시 1회):
//   R: 해안선 근접도(Coastline SDF, 0=내륙 >240m, 1=해안선 인접)
//   G: 모래사장 적합도(해안선 인접 + 저고도 + 완경사)
//   B: 해안 절벽 / 급경사 암반 노출도
//   A: 광역 계곡 습윤도(240m 스케일: >0.5 계곡/습윤, <0.5 능선/건조)
// uTerrainAttrTex 는 선언하지 않아 WebGL 되먹임을 피합니다.
export const TERRAIN_ATTR_MAP_SIZE = 384;
export const TERRAIN_ATTR_BAKE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
${demGlsl('dem', { despike: false, shore: false, extended: false })}
${demGlsl('demFar', { bicubic: false, despike: false, shore: false, extended: false })}
uniform sampler2D uAmbTex;
uniform float uAmbValid;${AMB_TILE_GLSL}

bool isSeaPoint(vec2 g) {
  float sFar = demFar_seaAt(g);
  float sNear = dem_seaAt(g);
  bool seaZone = (uDemFarSeaValid > 0.5 ? sFar : (uDemSeaValid > 0.5 ? sNear : 0.0)) > 0.5;
  if (!seaZone) return false;
  float h = 10.0;
  if (dem_inside(g) > 0.5) h = dem_elevationAt(g);
  else if (uDemFarValid > 0.5) h = demFar_elevationAt(g);
  return h <= 0.55;
}

void main() {
  if (uDemValid < 0.5) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 0.5);
    return;
  }
  vec2 g0 = (vUv * uDemBlock - uDemObs) * uDemSpanM;
  float h0 = dem_elevationAt(g0);

  vec2 grad = vec2(0.0);
  float convex = 0.5;
  if (uAmbValid > 0.5) {
    vec4 ambSample = texture2D(uAmbTex, ambTileUv(vUv, 0.0));
    vec2 encG = ambSample.ba * 2.0 - 1.0;
    grad = sign(encG) * encG * encG * 4.0;
    convex = ambSample.g;
  } else {
    grad = dem_gradientBicubic(g0);
  }
  float slope = length(grad);

  // 1) 8방위 × 5거리(14~240m) 해안선 근접도(Coastline SDF)
  float minSeaD = 260.0;
  if (isSeaPoint(g0)) {
    minSeaD = 0.0;
  } else if (h0 < 85.0 && (uDemSeaValid > 0.5 || uDemFarSeaValid > 0.5)) {
    for (int i = 0; i < 8; i++) {
      float a = (float(i) + 0.25) * 0.7853982;
      vec2 dir = vec2(cos(a), sin(a));
      for (int s = 0; s < 5; s++) {
        float d = s == 0 ? 14.0 : (s == 1 ? 34.0 : (s == 2 ? 72.0 : (s == 3 ? 135.0 : 240.0)));
        if (d >= minSeaD) break;
        if (isSeaPoint(g0 + dir * d)) {
          minSeaD = d;
          break;
        }
      }
    }
  }
  float coastProx = 1.0 - smoothstep(0.0, 240.0, minSeaD);

  // 2) 모래사장 적합도: 해안선 가까이 + 저고도(0~13m) + 완만한 경사(<0.22)
  float beachSuit = coastProx * smoothstep(14.0, 1.5, h0) * smoothstep(-0.5, 0.3, h0) * (1.0 - smoothstep(0.07, 0.22, slope));

  // 3) 해안 절벽 + 내륙 급경사 암반 노출도 (완만한 구릉은 숲/초원으로 유지하고 실제 급경사만 절벽 처리)
  float coastCliff = coastProx * smoothstep(0.46, 0.88, slope);
  float ridgeCliff = smoothstep(0.60, 0.78, convex) * smoothstep(0.52, 0.92, slope) * 0.55;
  float cliffSuit = clamp(max(coastCliff, max(smoothstep(0.68, 1.32, slope), ridgeCliff)), 0.0, 1.0);

  // 4) 광역 계곡 습윤도 (240m 둘레 평균과의 차)
  float mMacro = 0.25 * (
    dem_elevationAt(g0 + vec2(240.0, 0.0)) + dem_elevationAt(g0 - vec2(240.0, 0.0)) +
    dem_elevationAt(g0 + vec2(0.0, 240.0)) + dem_elevationAt(g0 - vec2(0.0, 240.0))
  );
  float valleyMoisture = clamp(0.5 + 0.5 * (mMacro - h0) / 18.0, 0.0, 1.0);

  gl_FragColor = vec4(coastProx, beachSuit, cliffSuit, valleyMoisture);
}
`;

/**
 * §129 볼륨 하늘에서 지형 빛 판이 쓰는 알베도(선형). legacy 의 물리 조명(해·하늘 조도 × 같은 노출 · ACES)을 받으므로
 * 이전 대기 모형의 표시 곡선에 맞춘 값(흙 0.22, 0.17, 0.13)이 아니라 실제 땅의 가시광 알베도여야 합니다 —
 * tools/genus-ruler/genus/RULER-terrain-lit.md(Commons 사진 260장의 땅/하늘 밝기·색) 2회차 A4 — 두 낮 장면 땅/하늘 0.52·0.32
 * (사진 사분위 0.10~0.53), G/R 1.06, B/R 0.74. 이전 값은 낮 땅이 하늘의 1.8배로 마른 흙처럼 빛났습니다. 하네스가 고르려고 바꿀 수 있게 객체로 둡니다.
 */
