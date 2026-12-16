/**
 * TerrainFieldShaders.ts — 지형 높이장(정점 · 프래그먼트 · 산 능선 · 그림자 사전 굽기) GLSL 셰이더 모듈.
 */
import { DEM_GLSL, demGlsl } from '../../utils/terrain/demTiles';
import { ATMOSPHERE_GLSL, GROUND_DISPLAY_GLSL } from '../../utils/weather/atmosphere';
import { CLOUD_SHADOW_GLSL } from '../../utils/weather/cloudShadowMap';
import { TERRAIN_DIST_GLSL } from './SceneComposer';
import { LIT2_ENCODE_GLSL } from './terrainLook';
import { EARTH_RADIUS_EFFECTIVE_M_GLSL, GROUND_PROJECT_GLSL, TERRAIN_NOISE_GLSL } from './groundProjection';
import { LIGHT_HAZE_FRAG_GLSL } from './lightHazeGlsl';
import { GROUND_AERIAL_LUT_GLSL } from '../atmosphere/brunetonAerialGlsl';
/** 격자 정점을 실제로 보이는 각도에 놓는 버텍스 셰이더. */
export const FIELD_VERT = /* glsl */ `
precision highp float;
${DEM_GLSL}
${demGlsl('demEye')}
${demGlsl('demFar')}
${GROUND_PROJECT_GLSL}
uniform float uObsElevM;    // DEM 이 없을 때만 쓰는 발밑 고도 (m)
uniform float uEyeHeightM;  // 발밑에서 눈까지 (m)
varying float vDistM;
varying float vElevM;
varying vec3  vNormal;
varying vec2  vGround;   // 지상 좌표 (동, 남) m — 그림자 레이마치가 씁니다
varying vec3  vViewDir;  // 눈(메시 원점)에서 이 점으로 — 연무 색이 씁니다
varying float vSlantM;   // §117 눈에서 이 점까지 직선 거리(m) — 지형 거리 판이 씁니다

/**
 * 관측자 **발밑** 고도 — 반드시 DEM 자신이 정합니다.
 *
 * ⚠ 여기에 바깥에서 받은 고도(Open-Meteo 등)를 쓰면 안 됩니다. 자료가 서로
 * 몇 m 만 달라도 눈이 그려지는 면에서 떠오르거나 파묻히고, 가장 가까운
 * 고리(12m)에서는 5m 차이가 **22°** 로 벌어집니다. 실제로 판정을 처음
 * 돌렸을 때 바깥 고도 0m 를 믿었다가 DEM 이 말하는 42m 에 파묻혀 지평선각이
 * 72° 로 나왔습니다.
 *
 * ⚠ **해수면(SeaPlane)도 같은 값을 씁니다.** 눈높이가 어긋나면 해안선이
 * 두 면의 교선이 아니게 됩니다.
 */
float groundAtEye() {
  // ⚠ 먼 지형 격자는 **성긴** 패치로 그리는데, 발밑 고도까지 성긴 것으로
  // 읽으면 안 됩니다. 같은 자리가 줌 13 에서 70.7m, 줌 9 에서 59.8m —
  // 3km 이음매에서 10.9m 는 0.21° 의 층계입니다. 그래서 발밑만은 늘
  // **촘촘한** 패치(demEye)로 짚습니다. 근거리 격자는 이 자리에 자기
  // 패치를 그대로 넣으므로 예전과 같은 값입니다.
  if (uDemEyeValid > 0.5) return demEye_elevationAt(vec2(0.0));
  return uDemValid > 0.5 ? dem_elevationAt(vec2(0.0)) : uObsElevM;
}

/**
 * **촘촘한 패치와 성긴 패치를 하나의 높이장으로 잇습니다.**
 *
 * 예전에는 격자가 둘이었습니다 — 근거리(0.6m~3km, 줌 13)와 먼 지형
 * (3km~55km, 줌 9). 3km 에서 **두 메시가 딱 맞닿았고**, 그 자리가 서로 다른
 * 자료로 그려진 하드 이음매였습니다.
 *
 * 이제 한 격자가 거리에 따라 자료를 **섞어** 읽습니다. 촘촘한 패치가
 * 보장하는 반지름(dem_probeRadiusM, 줌 13 블록 3 에서 3,816m)의 안쪽
 * 4분의 3 까지는 촘촘한 것만 쓰고, 거기서 가장자리까지 부드럽게 넘깁니다.
 * 이음매가 선이 아니라 띠가 되므로 층계가 안 생깁니다.
 *
 * ⚠ 성긴 패치에만 despike 가 필요합니다 — 저줌 타일의 R 채널 결함이
 *   첨탑으로 서기 때문입니다. 촘촘한 쪽은 그대로 둡니다(진짜 능선이 깎임).
 *
 * ⚠ 성긴 패치가 없으면(uDemFarValid = 0) **예전 한 장짜리 경로 그대로**
 *   입니다. 근거리 격자와 먼 지형 격자를 따로 만들던 방식이 계속 돕니다.
 */
uniform float uBlendInner;   // 촘촘→성김 넘기기를 시작하는 반지름 비율
uniform float uDepthOnly;    // 1 이면 깊이만 기록(볼륨 하늘 시 LAYER_MID 용) — 정점 법선 생략
uniform float uAmbValid;     // 1 이면 프래그먼트가 uAmbTex 에서 B-spline 기울기를 읽음
uniform float uBicubicNormal;

float tf_fineWeight(vec2 g) {
  if (uDemValid < 0.5) return 0.0;
  float rp = dem_probeRadiusM();
  return 1.0 - smoothstep(rp * uBlendInner, rp * 0.98, length(g));
}

float fieldElev(vec2 g) {
  bool hasFine = uDemValid > 0.5;
  bool hasFar = uDemFarValid > 0.5;
  if (!hasFine && !hasFar) return uObsElevM;
  if (!hasFar) return dem_elevationDespiked(g);
  if (!hasFine) return demFar_elevationDespiked(g);
  float w = tf_fineWeight(g);
  if (w <= 0.001) return demFar_elevationDespiked(g);
  if (w >= 0.999) return dem_elevationDespiked(g);
  return mix(demFar_elevationDespiked(g), dem_elevationDespiked(g), w);
}

// 법선 차분용 빠른 고도 조회 (성긴 패치 despike 생략 — 정점 높이 h 자체는 fieldElev 로 despike 유지)
float fieldElevFast(vec2 g) {
  bool hasFine = uDemValid > 0.5;
  bool hasFar = uDemFarValid > 0.5;
  if (!hasFine && !hasFar) return uObsElevM;
  if (!hasFar) return dem_elevationAt(g);
  if (!hasFine) return demFar_elevationAt(g);
  float w = tf_fineWeight(g);
  if (w <= 0.001) return demFar_elevationAt(g);
  if (w >= 0.999) return dem_elevationAt(g);
  return mix(demFar_elevationAt(g), dem_elevationAt(g), w);
}

void main() {
  vec2  g = vec2(position.x, position.z);   // (동, 남) m
  float r = position.y;                     // 깊이 순서용 반경
  float d = max(length(g), 0.001);

  float h = fieldElev(g);
  vElevM = h;
  vDistM = d;
  vGround = g;

  // 법선은 실제 지상 간격으로 낸 유한차분입니다. 고리 간격에 비례해 떨어져야
  // 가까이서 너무 잘고 멀리서 너무 뭉개지는 것을 피합니다.
  // 거리 판(TERRAIN_DIST_OUT) 및 깊이 전용 패스(uDepthOnly), 그리고 프래그먼트가 구운 B-spline 법선을 덮어쓰는 구간은 DEM 4회 조회를 건너뜁니다.
#ifdef TERRAIN_DIST_OUT
  vNormal = vec3(0.0, 1.0, 0.0);
#else
#ifndef TERRAIN_LIT_OUT
  if (uDepthOnly > 0.5) {
    vNormal = vec3(0.0, 1.0, 0.0);
  } else
#endif
  if (uAmbValid > 0.5 && uBicubicNormal > 0.5 && uDemValid > 0.5 && uDemDespike < 0.5 && tf_fineWeight(g) > 0.65) {
    vNormal = vec3(0.0, 1.0, 0.0);
  } else
  {
    float e = max(8.0, d * 0.03);
    float hx = fieldElevFast(g + vec2(e, 0.0)) - fieldElevFast(g - vec2(e, 0.0));
    float hz = fieldElevFast(g + vec2(0.0, e)) - fieldElevFast(g - vec2(0.0, e));
    // (동, 남) 평면에서의 기울기 → 씬 좌표 법선 (+x 동, +z 남, +y 위)
    vNormal = normalize(vec3(-hx / (2.0 * e), 1.0, -hz / (2.0 * e)));
  }
#endif

  float eyeElevM = groundAtEye() + uEyeHeightM;
  vec3 p = gp_project(g, h, eyeElevM, r);
  // §117 — 화면 자리는 각도로 놓지만(p 는 미터가 아님) 구름과 견줄 거리는 미터로 따로 냅니다.
  // 곡률 강하를 빼 구름 슬랩의 구면 교차와 같은 기하로 둡니다.
  float dzM = h - eyeElevM - d * d / (2.0 * ${EARTH_RADIUS_EFFECTIVE_M_GLSL});
  vSlantM = sqrt(d * d + dzM * dzM);
  // ⚠ 눈은 메시 원점에 있으므로 p 자체가 "눈에서 이 점으로" 입니다
  //   (SeaPlane 과 같은 규약). 카메라의 world Y 를 여기서 읽으면 안 됩니다.
  vViewDir = normalize(p);

  // ⚠ 가장자리를 알파로 흐리지 **않습니다.** 예전에는 바깥 고리를 페이드로
  //   넘겼는데, 해수면(4단계)이 생긴 지금 그러면 물가의 땅이 하늘로 사라져
  //   구멍이 남습니다. 격자는 자기 끝까지 불투명하고, 그 너머는 바다가
  //   이어받습니다.
  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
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
/** 구운 능선 꼭대기 높이(눈 위 m)의 범위 ±. 16비트(R·G)에 담아 0.125m 간격입니다. */
export const SUN_SHADOW_RANGE_M = 4096;
/**
 * §129 해 쪽 능선 굽기(SUN_SHADOW_BAKE_FRAG 한 화소)를 다른 셰이더가 읽는 함수 — 지형 셰이더의 sunRidgeZD 와 같은 부호화.
 * 볼륨 하늘(takram 대기 원근)이 지형 그림자 속 공기의 길이를 구하는 데 씁니다. 반환: (눈 위 꼭대기 높이 m, 수평 거리 m).
 */
export const SUN_RIDGE_DECODE_GLSL = /* glsl */ `
vec2 sunRidgeZDFrom(sampler2D t0) {
  vec4 t = texture(t0, vec2(0.5, 0.5));
  float v = (floor(t.r * 255.0 + 0.5) * 256.0 + floor(t.g * 255.0 + 0.5)) / 65535.0;
  float d = floor(t.b * 255.0 + 0.5) * 256.0 + floor(t.a * 255.0 + 0.5);
  return vec2(v * ${SUN_SHADOW_RANGE_M.toFixed(1)} * 2.0 - ${SUN_SHADOW_RANGE_M.toFixed(1)}, d);
}
`;

// 36걸음 지평선 각도 계산 — FIELD_FRAG 와 256×256 그림자 사전 굽기(TERRAIN_SHADE_BAKE_FRAG)가 공유합니다.
const TERRAIN_HORIZON_GLSL = /* glsl */ `
float terrainHorizonAngle(vec2 g0, float h0, vec2 sunHoriz) {
  float best = -1.5;
  float spanFar = uDemFarValid > 0.5 ? uDemFarSpanM : uDemSpanM;
  float t = max(6.0, min(uDemSpanM, spanFar) / 256.0);
  for (int i = 0; i < 36; i++) {
    vec2 g = g0 + sunHoriz * t;
    float inFine = uDemValid > 0.5 ? dem_inside(g) : 0.0;
    float inFar = uDemFarValid > 0.5 ? demFar_inside(g) : 0.0;
    if (inFine < 0.5 && inFar < 0.5) break;
    float h = inFine > 0.5 ? dem_elevationAt(g) : demFar_elevationDespiked(g);
    best = max(best, atan(h - h0, t));
    t *= 1.2;
  }
  return best;
}
`;

export const FIELD_FRAG = /* glsl */ `
precision highp float;
const float SUN_RADIUS_RAD = 0.00463;   // 해 원반 각반경 0.265° — 아래 산 그림자의 반그림자와 같은 값
${ATMOSPHERE_GLSL}
${GROUND_DISPLAY_GLSL}
${DEM_GLSL}
${demGlsl('demFar')}
${CLOUD_SHADOW_GLSL}
${TERRAIN_NOISE_GLSL}
${LIGHT_HAZE_FRAG_GLSL}
// §대기통합2 — 하늘·구름과 같은 Bruneton LUT 로 공기원근(uUseLutAerial=1 일 때만 읽음)
${GROUND_AERIAL_LUT_GLSL}   // 구운 표 하나(지형은 샘플러 16/16) — terrainAerialLut.ts
uniform float uBlendInner;    // 촘촘→성김 넘기기를 시작하는 반지름 비율
uniform float uDepthOnly;     // 1 이면 깊이만 기록(볼륨 하늘 시 LAYER_MID 용) — 조명·노이즈 조기 종료
uniform float uShoreOverlapM; // 물가에서 겹쳐 그릴 폭 (m). 0 이면 예전처럼 딱 맞닿음
uniform float uShoreMode;     // §157 물가 근처 칠 — 0 정점 보간(예전) · 1 화소마다 자료에서 (SeaPlane 과 같은 값)
uniform float uBicubicNormal; // 1 이면 법선을 3차 B-스플라인으로 (①)
uniform float uDetail;        // 자료 아래 규모 결의 세기, 0 이면 끔 (②)
                              // 기본 0.10 — 세기를 훑어 **평균 밝기가 5% 넘게
                              // 안 움직이는** 가장 큰 값으로 잡았습니다. 법선을
                              // 세게 흔들면 ndl 이 0 에서 잘려 화면이 통째로
                              // 어두워집니다(0.6 이면 평균 109 → 77).
uniform float uHurst;         // 그 결의 허스트 지수 — 자료에서 잰 값
uniform vec3  uSurfaceIrr;    // 수평면이 받는 조도 (하늘 + 직달)
uniform vec3  uSunRadiance;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uSunAltDeg;
uniform vec3  uMoonRadiance;
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform vec3  uAlbedo;
uniform vec3  uLitAlbedo;     // §129 볼륨 하늘(지형 빛 판)에서 쓰는 알베도 — 흙·암반·물가 비율은 uAlbedo 대비로 그대로
uniform float uExposure;
// 진단(개발용 칩 '지형 대기 진단'): 대기 안 입힌 원래 지형 화소를 분홍으로 — 볼륨 하늘이 덮지 못한 자리가 드러남.
uniform float uDiagRaw;
uniform float uSaturation;
uniform vec3  uHazeRadiance;  // 방위 평균 지평선 하늘빛 — 대비책일 뿐입니다
uniform float uOzoneDU;
uniform float uHazeDirectional;  // 0 이면 옛 평균 한 값 (A/B 판정용)
uniform float uHazeSkyScale;     // 1 = 연무를 하늘과 같은 노출로(아래 공기원근 주석) · 0 = 예전 (A/B 판정용)
uniform sampler2D uSunShadowTex; // 해 방위의 지평선 능선(꼭대기 높이·거리) — bakeSunShadow 가 굽습니다
uniform float uSunShadowValid;   // 1 = 위 텍스처를 지금 해·지형으로 구웠음
uniform float uHazeShadow;       // 1 = 연무 단일산란에 산 그림자 · 0 = 예전 (A/B 판정용)
uniform float uAerial;        // 0 이면 공기원근 끔 (기하 판정용)
uniform float uWetBandM;      // 조간대 폭 (m 단위 **고도**)
uniform float uBeta;
uniform float uFogExtKm;
uniform float uAngstrom;
uniform float uElevScale;
uniform float uOvercast;
uniform float uShadow;        // 0 이면 드리운 그림자를 끕니다 (대조 판정용)
// §157 볼륨 하늘 경로의 땅 보임새(terrainLook.ts) — 지형 빛 판의 둘째 출력에만 쓰입니다.
uniform sampler2D uAmbTex;    // terrainAmbient.ts 가 DEM 에서 구운 하늘 보임(R)·볼록도(G)·기울기(B,A) — dem_uv 좌표
uniform float uAmbValid;
uniform sampler2D uBakedShadeTex; // TERRAIN_SHADE_BAKE_FRAG 가 구운 해(R)·달(G) 산 그림자 — dem_uv 좌표
uniform float uBakedShadeValid;
uniform float uLookAo;
uniform float uLookHemi;
uniform float uLookAmbGain;
uniform float uLookFill;
uniform float uLookSheen;
uniform float uLookMottle;
uniform float uLookMicro;
uniform sampler2D uTerrainAttrTex; // R: 해안선 근접도, G: 모래사장 적합도, B: 해안절벽/암반, A: 광역 계곡 습윤도
uniform float uTerrainAttrValid;
uniform sampler2D uUrbanTex;
uniform float uUrbanValid;
uniform float uUrbanHalfM;
uniform sampler2D uLandcoverTex;   // R: 숲, G: 초원/공원, B: 논밭, A: 모래/해변
uniform float uLandcoverValid;
uniform sampler2D uPaveTex;
uniform float uPaveValid;
uniform float uPaveHalfM;
uniform vec2  uUrbanEyeOffset;
uniform vec2  uNoiseEyeOffset;
// 포장 지도(R 시멘트, G 아스팔트, B 고해상도 물)를 읽습니다. 범위 밖과 가장자리는 0 으로 줄입니다.
vec2 paveRaw(vec2 g) {
  // (켜짐 값 없이 읽습니다. 지도가 없을 때 묶인 빈 텍스처는 0 입니다.)
  vec2 pUv = (g + uUrbanEyeOffset + uPaveHalfM) / max(1.0, 2.0 * uPaveHalfM);
  if (pUv.x <= 0.0 || pUv.x >= 1.0 || pUv.y <= 0.0 || pUv.y >= 1.0) return vec2(0.0);
  float edge = 1.0 - smoothstep(0.85, 0.99, max(abs(pUv.x * 2.0 - 1.0), abs(pUv.y * 2.0 - 1.0)));
  return texture2D(uPaveTex, pUv).rg * edge;
}
// 2026-11-18 가로등 빛 웅덩이(포장 텍스처 A — R 시멘트, G 아스팔트, B 고해상도 물). 0..1.
float paveLamp(vec2 g) {
  if (uPaveValid < 0.5) return 0.0;
  vec2 pUv = (g + uUrbanEyeOffset + uPaveHalfM) / max(1.0, 2.0 * uPaveHalfM);
  if (pUv.x <= 0.0 || pUv.x >= 1.0 || pUv.y <= 0.0 || pUv.y >= 1.0) return 0.0;
  return texture2D(uPaveTex, pUv).a;
}
uniform float uLampGlow;
uniform vec3  uLampColor;
vec2 waterHiSample(vec2 g) {
  if (uPaveValid < 0.5) return vec2(0.0);
  vec2 pUv = (g + uUrbanEyeOffset + uPaveHalfM) / max(1.0, 2.0 * uPaveHalfM);
  if (pUv.x <= 0.0 || pUv.x >= 1.0 || pUv.y <= 0.0 || pUv.y >= 1.0) return vec2(0.0);
  float edge = 1.0 - smoothstep(0.85, 0.99, max(abs(pUv.x * 2.0 - 1.0), abs(pUv.y * 2.0 - 1.0)));
  return vec2(texture2D(uPaveTex, pUv).b, edge);
}
uniform float uFarUrban;
uniform float uCityTerrainGain;
uniform vec2  uCityDirXZ;
uniform sampler2D uCityPatchTex;
uniform float uCityPatchValid;
uniform float uCityPatchHalfM;
uniform float uCityPatchScale;
uniform float uCityTimeScale;
uniform sampler2D uBldShadeTex;
uniform float uBldShadeValid;
uniform float uBldHeightValid;
uniform float uBldHeightHalfM;
uniform vec2  uBldEyeOffset;
uniform float uSnowCover;
uniform float uFlatGround;   // 1 = 십자 점묘 얼룩 없이 매끈한 땅(땅 알갱이 켬·도트 모드) — 건물 uFlatFacade 와 같은 조건
uniform float uGroundGrain;
uniform float uGroundGrainCell;
uniform float uSnowLineM;
uniform float uSnowBeltM;
uniform float uSnowLatSign;
uniform sampler2D uSurfaceWeatherTex;
uniform float uSurfaceWeatherValid;
uniform float uRainWetness;
uniform float uSeasonPhase;      // 0..1 연중 계절 위상 (0=겨울, 0.25=봄, 0.5=여름, 0.75=가을; 남반구 +0.5 보정)
uniform float uTemperateFactor;  // 0=열대, 1=온대(사계절 뚜렷)
uniform vec4  uBiomeParams;      // x: 건조/사막, y: 화산/현무암, z: 열대, w: 아한대/타이가
varying float vDistM;
varying float vElevM;
varying vec3  vNormal;
varying vec2  vGround;
varying vec3  vViewDir;
varying float vSlantM;
${TERRAIN_DIST_GLSL}
#ifdef TERRAIN_LIT_OUT
// 지형 빛 판은 출력이 셋입니다(MRT×3) — 0: sqrt(알베도) · 해 몫, 1: 하늘빛 몫 · 젖음 · 구름 투과 (LIT2_ENCODE_GLSL), 2: 지형 거리(terrainDistEncode).
layout(location = 1) out highp vec4 pc_fragColor1;
layout(location = 2) out highp vec4 pc_fragColor2;
${LIT2_ENCODE_GLSL}
#endif

/**
 * 이 점에서 **태양 쪽 지평선각** (rad).
 *
 * 램버트(ndl)만으로는 **제 사면이 해를 등졌는가**밖에 못 봅니다. 산이 그
 * 뒤 땅에 드리우는 그림자는 다른 질문입니다 — "여기서 해를 보면 뭔가가
 * 가리고 있는가". 그건 태양 쪽으로 지형을 훑어야 답이 나옵니다.
 *
 * 간격은 로그입니다. 가까운 둔덕도 놓치지 않으면서(6m 부터) DEM 패치
 * 끝(약 3.5km)까지 닿아야 하는데, 등간격으로 그러려면 표본이 수백 개
 * 필요합니다. 낮은 해의 그림자는 길어서(300m 봉우리 · 해 5° → 3.4km)
 * 이 거리가 그냥 여유가 아니라 필요한 값입니다.
 *
 * ⚠ 자료 밖으로 나가면 **거기서 멈춥니다.** 가장자리 값이 늘어난 것을
 * 지형으로 읽으면 패치 경계에 가짜 그림자 벽이 생깁니다.
 */
${TERRAIN_HORIZON_GLSL}

/** 구운 해 쪽 능선 — x = 꼭대기의 눈 위 높이(m), y = 수평 거리(m). 인코딩은 SUN_SHADOW_BAKE_FRAG. */
vec2 sunRidgeZD() {
  vec4 t = texture2D(uSunShadowTex, vec2(0.5, 0.5));
  float v = (floor(t.r * 255.0 + 0.5) * 256.0 + floor(t.g * 255.0 + 0.5)) / 65535.0;
  float d = floor(t.b * 255.0 + 0.5) * 256.0 + floor(t.a * 255.0 + 0.5);
  return vec2(v * ${SUN_SHADOW_RANGE_M.toFixed(1)} * 2.0 - ${SUN_SHADOW_RANGE_M.toFixed(1)}, d);
}

/** 해 원반 가운데보다 m(rad) 높은 수평선 위로 보이는 원반의 몫 — 원의 활꼴 넓이. */
float sunDiscAbove(float m) {
  float x = clamp(m / SUN_RADIUS_RAD, -1.0, 1.0);
  return (acos(x) - x * sqrt(1.0 - x * x)) / 3.14159265;
}

/**
 * **눈에서 이 점까지의 공기 가운데 햇빛을 받는 몫** — 연무의 단일산란에 곱합니다.
 *
 * 해가 능선 뒤로 넘어가면 눈과 그 능선 사이의 공기가 통째로 산 그림자에 듭니다. 그러면 해 쪽 하늘을
 * 밝히는 앞방향 산란(해 둘레의 밝은 무리)을 그 공기는 못 받고, 능선은 제 뒤 하늘보다 확실히 어둡게
 * 섭니다 — 후쿠이 2026-10-02 17:31 사진에서 능선 아래/위 밝기 비 0.52~0.56, 능선 색조(파랑/빨강)
 * 1.06 대 하늘 0.58 (그늘 속 공기는 파란 하늘빛만 받습니다).
 *
 * 모형: 해 방위의 지평선을 만드는 능선(sunRidgeZD — 높이 z, 거리 D) 하나가 해 방향과 직각으로 길게
 * 놓여 있다고 봅니다. 시선 위의 점(수평 거리 s, 높이 s·tan(시선 고도), 해 쪽 성분 u = s·cos(방위차))에서
 * 그 꼭대기를 올려다본 각과 해 원반을 견줘 보이는 원반의 몫을 냅니다(u ≥ D 면 능선 너머라 1).
 * 시선을 **연무에 같은 몫씩 보태는** 여덟 토막으로 나눠 그 가운데서 잰 몫을 평균합니다.
 */
vec3 hazeLitWeight(vec3 dir, float distM) {
  if (uHazeShadow < 0.5 || uSunShadowValid < 0.5) return vec3(1.0);
  float hl = length(dir.xz);
  if (hl < 1e-4) return vec3(1.0);
  vec2 sunH = vec2(sin(uSunAzRad), -cos(uSunAzRad));
  float cosDphi = dot(dir.xz / hl, sunH);
  float te = dir.y / hl;
  vec2 zd = sunRidgeZD();
  // 투과율은 거리에 지수로 줄므로 T(s) = T(d)^(s/d) — 같은 몫 토막의 경계를 바로 풉니다.
  float Td = dot(vec3(0.2126, 0.7152, 0.0722),
    atm_aerialTransmittance(distM / 1000.0, 0.0, uBeta, uAngstrom, uElevScale));
  float lnTd = log(clamp(Td, 1e-4, 0.9999));
  float w = 0.0;
  for (int i = 0; i < 8; i++) {
    float q = (float(i) + 0.5) / 8.0;
    float sM = distM * log(1.0 - q * (1.0 - exp(lnTd))) / lnTd;
    float u = sM * cosDphi;
    float f = 1.0;
    if (u < zd.y) {
      float crest = atan(zd.x - sM * te, max(1.0, zd.y - u));
      f = sunDiscAbove(crest - uSunAltRad);
    }
    w += f;
  }
  return vec3(w / 8.0);
}

/**
 * Oren-Nayar 거친 확산 반사 계수(Lambert 대비 배율) — 산 표면 유형별 거칠기(σ, rad) 반영.
 * 숲(σ≈0.85)은 역광·사광에서 수관 내부 그림자로 반사가 크게 줄고, 바위(σ≈0.52)는 선명한 광물 대비,
 * 눈(σ≈0.20)은 다중산란으로 부드럽게 퍼집니다.
 */
float mountainOrenNayarRatio(vec3 N, vec3 L, vec3 V, float sigma) {
  float s2 = sigma * sigma;
  float A = 1.0 - 0.5 * s2 / (s2 + 0.33);
  float B = 0.45 * s2 / (s2 + 0.09);
  float ndl = max(0.0, dot(N, L));
  float ndv = max(0.001, dot(N, V));
  vec3 Lp = L - N * ndl;
  vec3 Vp = V - N * ndv;
  float lpLen = length(Lp);
  float vpLen = length(Vp);
  float cosPhi = (lpLen > 1e-4 && vpLen > 1e-4) ? max(0.0, dot(Lp, Vp) / (lpLen * vpLen)) : 0.0;
  float sinAlpha = sqrt(max(0.0, 1.0 - min(ndl, ndv) * min(ndl, ndv)));
  float tanBeta = sqrt(max(0.0, 1.0 - max(ndl, ndv) * max(ndl, ndv))) / max(max(ndl, ndv), 0.05);
  return clamp(A + B * cosPhi * sinAlpha * min(tanBeta, 2.0), 0.25, 1.25);
}

/**
 * 높이 기반 스플랫 블렌딩(Height-based Splat Blending):
 * 단순 선형 보간 대신 두 재질의 높이장(hA, hB)을 비교해 바위 틈·계곡·모래 물결을 따라 유기적으로 경계가 섞입니다.
 */
float splatHeightBlend(float mask, float hA, float hB, float sharpness) {
  if (mask <= 0.001) return 0.0;
  if (mask >= 0.999) return 1.0;
  float a = (1.0 - mask) + hA * 0.28;
  float b = mask + hB * 0.28;
  float w = max(0.32, sharpness);
  float ma = max(a, b) - w;
  float wa = max(a - ma, 0.0);
  float wb = max(b - ma, 0.0);
  float blended = wb / max(wa + wb, 1e-4);
  return mix(mask, blended, 0.72);
}

/** 원형 연중 계절 위상(0..1)에서 center 주변의 부드러운 종형 가중치(0..1). */
float seasonBell(float phase, float center, float width) {
  float d = abs(fract(phase - center + 0.5) - 0.5);
  return 1.0 - smoothstep(width * 0.35, width, d);
}

void main() {
#ifdef TERRAIN_LAMP_OUT
  // 근거리(~1.58km) 가로등 빛 웅덩이 + 원거리(12.5~55km) 빛지도 기반 고밀도 도시 빛알갱이
  {
    vec2 dgx = clamp(dFdx(vGround), vec2(-8.0), vec2(8.0));
    vec2 dgy = clamp(dFdy(vGround), vec2(-8.0), vec2(8.0));
    float pixFar = max(1.0, 0.5 * length(fwidth(vGround)));
    if (uLampGlow < 0.001) discard;

    if (vDistM <= 1580.0) {
      vec2 gSample = vGround;
      float poolGrainMod = 1.0;
      if (uGroundGrain > 0.5) {
        float cs = max(1.0, uGroundGrainCell);
        vec2 cell = floor(gl_FragCoord.xy / cs);
        vec3 p3 = fract(vec3(cell.xyx) * vec3(0.1031, 0.1030, 0.0973));
        p3 += dot(p3, p3.yzx + 33.33);
        vec2 h2 = fract((p3.xx + p3.yz) * p3.zy);
        vec2 r = h2 * 2.0 - 1.0;
        vec2 dPx = (cell + 0.5 + r * 0.85) * cs - gl_FragCoord.xy;
        gSample += dgx * dPx.x + dgy * dPx.y;
        poolGrainMod = clamp(1.0 + (h2.x - 0.5) * 0.18, 0.82, 1.18);
      }
      float pool = paveLamp(gSample);
      if (pool < 0.004) discard;
      LightHazeAtten hzNear = lh_eval(vDistM * 0.001, 1.25, uBeta, uFogExtKm, uAngstrom, uElevScale);
      if (hzNear.alive <= 0.001) discard;
      float fade = 1.0 - smoothstep(1350.0, 1580.0, vDistM);
      float nearDistGain = lh_distFalloff(vDistM);
      gl_FragColor = vec4(uLampColor * ((pool * pool) * hzNear.Tdirect + pool * 0.28 * hzNear.Tscatter) * uLampGlow * nearDistGain * fade * poolGrainMod, 1.0);
      return;
    }

    // 원거리 건물 타일(~14km) 너머 지형(12.5~55km): uCityPatchTex 빛지도 기반 고밀도 도시 빛알갱이
    if (vDistM < 12000.0 || uCityPatchValid < 0.5) discard;
    bool isSeaFar =
        uDemFarSeaValid > 0.5 ? (demFar_seaAt(vGround) > 0.5)
      : uDemSeaValid > 0.5    ? (dem_seaAt(vGround) > 0.5)
      :                         true;
    if (uDemValid > 0.5 && isSeaFar && vElevM <= 0.4) discard;

    vec2 cUv = vec2(vGround.x, -vGround.y) / max(1.0, 2.0 * uCityPatchHalfM) + 0.5;
    if (cUv.x <= 0.005 || cUv.x >= 0.995 || cUv.y <= 0.005 || cUv.y >= 0.995) discard;
    float cityL = texture2D(uCityPatchTex, cUv).r * 1.25;
    if (cityL < 0.014) discard;

    // 급경사 산 사면과 고산 봉우리는 어둡게 비워두고 평지·분지·계곡에 빛알갱이를 집중 배치
    vec3 nF = normalize(vNormal);
    float nyF = max(nF.y, 1e-3);
    float slopeF = sqrt(max(0.0, 1.0 - nyF * nyF)) / nyF;
    float flatMask = (1.0 - smoothstep(0.10, 0.28, slopeF)) * (1.0 - smoothstep(260.0, 620.0, vElevM) * 0.82);
    if (flatMask <= 0.01) discard;

    LightHazeAtten hz = lh_eval(vDistM * 0.001, 1.25, uBeta, uFogExtKm, uAngstrom, uElevScale);
    if (hz.alive <= 0.001) discard;

    // 연속 2옥타브 LOD 격자(96m~): 거리가 멀어져도 픽셀 에일리어싱 없이 촘촘한 빛알갱이를 유지
    vec2 wG = vGround + uNoiseEyeOffset;
    float lodC = clamp(log2(max(96.0, pixFar * 1.55)), 6.5, 9.2);
    float lodLo = floor(lodC);
    float lodFr = fract(lodC);
    float cell0 = exp2(lodLo);
    float cell1 = cell0 * 2.0;

    // Layer 0 (주 도시 알갱이)
    vec2 p0 = wG / cell0;
    vec2 id0 = floor(p0);
    vec2 fr0 = fract(p0);
    vec2 h0 = tn_hash2(id0);
    float r0 = tn_hash(id0 + vec2(37.1, 17.9));
    float t0 = tn_hash(id0 + vec2(91.3, 53.7));
    vec2 pt0 = 0.18 + 0.64 * h0;
    vec2 d0 = (fr0 - pt0) / 0.22;
    float d0Sq = dot(d0, d0);
    float prob0 = clamp(pow(cityL, 0.62) * 1.18, 0.0, 0.96);
    float on0 = step(r0, prob0);
    float core0 = exp(-d0Sq * mix(8.5, 3.2, hz.hazeAmt)) * on0 * (0.55 + 0.65 * h0.x);
    float halo0 = exp(-d0Sq * mix(2.2, 0.95, hz.hazeAmt)) * on0 * 0.40;

    // Layer 1 (회전된 2차 성단·간선 알갱이 — 격자감 완전 제거)
    vec2 p1 = (TN_ROT * wG) / cell1 + vec2(19.7, 43.1);
    vec2 id1 = floor(p1);
    vec2 fr1 = fract(p1);
    vec2 h1 = tn_hash2(id1 + vec2(11.3, 29.7));
    float r1 = tn_hash(id1 + vec2(61.9, 83.1));
    float t1 = tn_hash(id1 + vec2(13.7, 71.3));
    vec2 pt1 = 0.18 + 0.64 * h1;
    vec2 d1 = (fr1 - pt1) / 0.24;
    float d1Sq = dot(d1, d1);
    float prob1 = clamp(pow(cityL, 0.72) * 0.95, 0.0, 0.90);
    float on1 = step(r1, prob1);
    float core1 = exp(-d1Sq * mix(7.5, 2.8, hz.hazeAmt)) * on1 * (0.65 + 0.65 * h1.y);
    float halo1 = exp(-d1Sq * mix(2.0, 0.90, hz.hazeAmt)) * on1 * 0.45;

    float w0 = 1.0 - lodFr * 0.45;
    float w1 = 0.55 + lodFr * 0.45;
    float core = core0 * w0 + core1 * w1;
    float halo = halo0 * w0 + halo1 * w1;

    // 도심 밀집 구역의 은은한 바닥 빛 웅덩이 (알갱이 사이를 자연스럽게 연결)
    float bedNoise = 0.65 + 0.55 * tn_noise(wG / 620.0 + vec2(3.1, 7.4));
    float softBed = pow(cityL, 1.15) * 0.11 * bedNoise;

    float tone = mix(t0, t1, step(core0 * w0, core1 * w1));
    vec3 grainTint = lh_lightTint(tone);

    vec3 directCol = grainTint * (core * mix(1.0, 0.52, hz.hazeAmt) + halo * 0.55) * hz.Tdirect
                   + vec3(1.00, 0.74, 0.42) * softBed * (0.45 * hz.Tdirect + 0.85 * hz.Tscatter);
    vec3 scatterCol = grainTint * (halo * 0.65 + core * 0.25) * hz.Tscatter;
    vec3 finalCol = directCol + scatterCol;
    if (dot(finalCol, vec3(1.0)) <= 0.0008) discard;

    float farFade = smoothstep(12500.0, 15500.0, vDistM) * (1.0 - smoothstep(49000.0, 55000.0, vDistM));
    float distGain = lh_distFalloff(vDistM);
    float cityLightsOn = step(0.0001, uLampGlow);
    float ct = clamp((6.0 - uSunAltDeg) / 10.0, 0.0, 1.0);
    float cityNight = smoothstep(0.0, 1.0, ct) * (0.65 + 0.35 * uCityTimeScale) * cityLightsOn;
    float gLum = 1.0;
    if (uGroundGrain > 0.5) {
      float cs = max(1.0, uGroundGrainCell);
      gLum = clamp(1.0 + (tn_hash(floor(gl_FragCoord.xy / cs) + vec2(17.3, 41.9)) - 0.5) * 0.16, 0.90, 1.10);
    }
    float cityScale = clamp(pow(cityL, 0.55) * 1.15, 0.05, 1.25);
    float intensity = lh_toneLuminance(tone) * cityScale * farFade * distGain * flatMask * cityNight * gLum;
    gl_FragColor = vec4(finalCol * intensity, 1.0);
    return;
  }
#endif
  // ⚠ **해수면 아래는 그리지 않습니다.** 거기서 보이는 것은 땅이 아니라
  //    물이고, 물은 SeaPlane 이 그립니다.
  //
  //    이걸 안 하면 Terrarium 이 **먼바다를 정확히 0 으로 자른다**는 성질에
  //    걸립니다 (조사 때 표본 1024개 중 406개가 정확히 0). 그러면 지면
  //    메시가 해수면과 **똑같은 높이**에 면을 깔고, 깊이 동률에서 지면이
  //    이겨서 먼바다가 통째로 뭍으로 그려집니다. 실측: 맨 위 물이 이론
  //    −0.053° 대신 평균 −0.48° (약 320m 앞)에서 잘렸습니다.
  //
  //    알려진 한계: 고도가 정확히 0m 인 **간척지·갯벌**도 물로 읽힙니다.
  //    자료가 그 둘을 구분해 주지 않습니다.
  //
  // ⚠ **자료가 있을 때만** 자릅니다. DEM 을 못 받으면 대비책 지면이 고도 0 인
  //    평평한 판인데, 조건 없이 자르면 그 판이 통째로 사라져 지면이 아예 안
  //    그려집니다 (판정의 평판 대조가 0/1536 으로 잡았습니다).
  // ⚠ 물가를 **매끄럽게 한 고도**(중앙+대각선 다섯 점 평균)로 가르는 것도
  //   해 봤습니다. 실기의 "상자 모양으로 각진 경계"를 노린 것이었는데, 재 보니
  //   경계의 각짐(2차 차분)이 **오히려 나빠졌습니다** (그때 잰 값으로
  //   1.774 → 1.945; 해수면 겹침 뒤로 눈금이 내려가 지금은 1.349 → 1.551
  //   이지만 방향은 같습니다 — COASTLINE_PLAN 10.5절).
  //   (예전엔 2.286 → 2.571 로 적혀 있었습니다. 그 값을 낸 자가 줄마다
  //   경계를 하나만 세어 표본이 29~37줄뿐이었고, 지금은 모든 경계를 세어
  //   176~254줄입니다 — tools/shader-preview/verify-shore-sdf.js.)
  //   섞어도 등고선이 다른 화소 모서리로 옮겨갈 뿐이었습니다. 그래서 뺐습니다.
  // ⚠ 물가의 겹침은 **해수면 쪽에만** 줍니다. 여기는 0 그대로입니다.
  //
  //   지형은 정점에서 보간한 vElevM 로, 해수면은 **자기 격자의** 정점에서 읽은 고도(vWater)로
  //   같은 0 등고선을 각자 계산합니다. 두 격자의 정점이 다르니
  //   어긋나고, 어긋난 화소는 양쪽 다 버려 **구멍**이 됩니다(바닷가에서
  //   4,821화소 — 지금은 옛 원반이 메우고 있었습니다).
  //
  //   그래서 해수면을 뭍 쪽으로 조금 넘겨 그립니다(SeaPlane 의
  //   uShoreOverlapM). 반대로 **지형을 물 쪽으로 넘기면 안 됩니다** —
  //   Terrarium 이 먼바다를 정확히 0 으로 자르므로, 문턱을 조금만 내려도
  //   그 고원(근거리 패치의 38~41%)이 통째로 뭍으로 그려집니다. 실제로
  //   −3m 로 해 봤다가 물 맨위가 −0.05° 에서 −0.48° 로 잘렸고
  //   verify-coastline 6개 · verify-inland 1개가 걸렸습니다.
  //
  // 화면 화소 발자국(m): 2x2 쿼드 미분이 discard 경계에서 깨지지 않게 먼저 잽니다. 발밑(3mm)까지 풀리도록 하한을 낮춤.
  // ⚠ 두 경로 모두에서 선언합니다 — 포장 경계 샤프닝(pvSharp)이 원래 경로에서도 씁니다(볼륨 전용으로 두면 원래 경로 셰이더가 컴파일되지 않음).
  float pixG = max(0.003, 0.5 * length(fwidth(vGround)));
  vec2 wGround = vGround + uNoiseEyeOffset;
  // 광역 외해 연결 마스크가 있으면 바다와 단절된 내륙 0m 이하 저지대는 잘라내지 않고 육지로 남깁니다.
  bool isSeaZone =
      uDemFarSeaValid > 0.5 ? (demFar_seaAt(vGround) > 0.5)
    : uDemSeaValid > 0.5    ? (dem_seaAt(vGround) > 0.5)
    :                         true;
  float mvtWaterHere = -1.0;
  if (uUrbanValid > 0.5) {
    vec2 wUv = (vGround + uUrbanEyeOffset + uUrbanHalfM) / max(1.0, 2.0 * uUrbanHalfM);
    if (wUv.x > 0.02 && wUv.x < 0.98 && wUv.y > 0.02 && wUv.y < 0.98) {
      mvtWaterHere = texture2D(uUrbanTex, wUv).g;
    }
  }
  bool mvtDryLand = mvtWaterHere >= 0.0 && mvtWaterHere < 0.25;
  if (uDemValid > 0.5 && isSeaZone && !mvtDryLand && vElevM <= 0.0) discard;
#ifdef TERRAIN_DIST_OUT
  // §117 지형 거리 판 — 색 대신 눈에서 이 점까지 거리(km)를 적습니다.
  gl_FragColor = terrainDistEncode(vSlantM / 1000.0);
  return;
#endif
#ifndef TERRAIN_LIT_OUT
  if (uDepthOnly > 0.5) {
    gl_FragColor = vec4(0.0);
    return;
  }
#endif
  //
  // §157 **물가 근처의 고도는 화소마다 자료에서 다시 읽습니다 — 어디를 버릴지(위)는 그대로 두고, 칠하는 값만.**
  //   젖은 띠·마른 띠·물가의 하늘 되비침·산 그림자의 출발 높이가 정점 고도(격자 살 간격 25~74m)를 삼각형 안에서 보간한
  //   값이라 경계가 삼각형 모양 얼룩이 됐습니다. dem_shoreField 의 B-스플라인으로 흐린 고도(C2)를 쓰면 15m 자료 그대로,
  //   화소 계단 없이 이어집니다. 버리는 자리를 화소마다 가르는 것은 **해 봤다가 접었습니다** — 정점 고도(지오메트리)와
  //   버리는 규칙이 어긋나, 낮은 눈높이의 스치는 시선에서 지형이 버린 자리를 해수면이 못 덮는 가는 구멍이 납니다
  //   (disc-horizon 바닷가 0 → 134~184화소, 방위 225° 한 줄. COASTLINE_PLAN 13절).
  //   정점 고도가 높은 곳(12m 넘게 올라간 삼각형)은 읽지 않습니다 — 젖은·마른 띠는 해발 5m 아래에만 있으므로 읽기를 아낍니다.
  //   despike 를 켠 패치는 성긴 자료(243m)라 흐리지 않습니다.
  float elevF = vElevM;   // 물가 근처의 칠에 쓰는 고도
  if (uShoreMode > 0.5 && uDemValid > 0.5 && uDemDespike < 0.5 && vElevM < 12.0 && dem_inside(vGround) > 0.5) {
    float hbS; vec2 grS;
    elevF = dem_shoreField(vGround, hbS, grS);
  }

  // ── 법선 ────────────────────────────────────────────────────────────────
  //
  // ① 텍셀 규모의 법선을 **프래그먼트에서** 3차 B-스플라인으로 다시 냅니다.
  //    정점에서 낸 것을 보간하면 살 간격(2km 에서 49m, 3km 에서 74m)이
  //    자료(15.14m)보다 성겨 법선이 모자라고, 이중선형은 C0 라 텍셀마다
  //    꺾입니다. 자세한 것은 demTiles.ts 의 dem_gradientBicubic 주석.
  //
  // ⚠ 높이는 안 건드립니다 — 실루엣은 정점이 정한 그대로입니다.
  //
  // ⚠ 먼 지형(despike 켬)에는 안 겁니다. 튀는 화소를 걷어내는 일이 표본
  //   열여섯 개마다 붙으면 너무 비싸고, 3km 밖은 연무에 잠겨 면의 결이
  //   보이지도 않습니다.
  vec3 n = normalize(vNormal);
  vec2 texGrad = vec2(0.0);
  vec4 ambSample = vec4(0.93, 0.5, 0.5, 0.5);
  bool hasAmbSample = uAmbValid > 0.5;
  if (hasAmbSample) {
    ambSample = texture2D(uAmbTex, dem_uv(vGround));
  }
  // 세배 법선은 **촘촘한 패치가 맡는 자리**에만 겁니다. uAmbTex 가 유효하면 B, A 에 구운
  // 16-tap B-스플라인 기울기를 읽어 화소당 16회 DEM 텍셀 읽기를 생략합니다.
  float fineW = uDemValid > 0.5 ? 1.0 - smoothstep(dem_probeRadiusM() * uBlendInner,
                                                   dem_probeRadiusM() * 0.98,
                                                   length(vGround)) : 0.0;
  if (uBicubicNormal > 0.5 && uDemValid > 0.5 && uDemDespike < 0.5 && fineW > 0.5) {
    if (hasAmbSample) {
      vec2 encG = ambSample.ba * 2.0 - 1.0;
      texGrad = sign(encG) * encG * encG * 4.0;
    } else {
      texGrad = dem_gradientBicubic(vGround);
    }
    n = normalize(vec3(-texGrad.x, 1.0, -texGrad.y));
  } else {
    // 정점 법선에서 기울기를 되찾습니다 (아래 ② 의 세기가 이것에 비례).
    float ny0 = max(n.y, 1e-3);
    texGrad = vec2(-n.x, -n.z) / ny0;
  }

  // ② **자료 아래 규모의 결** — 있는 것을 흉내내는 것이 아니라, 자료가
  //    말해 준 법칙을 이어 씁니다.
  //
  //    거리별 RMS 고도차를 재 보니 15m~485m 다섯 옥타브에서 거듭제곱
  //    법칙이 R² = 0.996 으로 깨끗합니다 — 허스트 지수 H = 0.84(마니산) ·
  //    0.80(도곡동). 그러면 파장 L 에서의 기울기는
  //
  //        slope(L) = slope(L0) · (L / L0)^(H − 1)
  //
  //    이고, L0 는 자료가 아는 가장 작은 규모(텍셀 두 칸)입니다. 진폭을
  //    취향으로 고르지 않고 **그 자리의 기울기에 비례**시키므로, 갯벌은
  //    거의 0 이고 산은 제 값을 받습니다.
  //
  // ⚠ 법선만 흔듭니다. 높이에 더하면 진짜 능선 자리에 허구가 섞이고
  //   실루엣이 바뀝니다.
  //
  // ⚠ 화면 화소보다 잔 옥타브는 결이 아니라 **에일리어싱**입니다. 거리에
  //   따라 잔 옥타브를 끕니다 — 밉맵과 같은 이치.
#ifndef TERRAIN_LIT_OUT
  if (uDetail > 0.0 && uDemValid > 0.5) {
    float texelM = max(1.0, uDemSpanM / 256.0);
    float L0 = 2.0 * texelM;                 // 자료가 아는 가장 짧은 파장
    float s0 = length(texGrad);              // 그 자리의 텍셀 규모 기울기
    float pixM = max(0.05, vDistM * 0.0015); // 화면 한 화소가 덮는 지상 거리
    vec2 g = wGround;
    vec2 add = vec2(0.0);
    float L = L0;
    for (int o = 0; o < 4; o++) {
      L *= 0.5;
      // 화소보다 잔 옥타브는 매끄럽게 꺼집니다 (딱 끊으면 띠가 집니다).
      float vis = smoothstep(1.0, 3.0, L / pixM);
      if (vis > 0.001) {
        float amp = s0 * pow(L / L0, uHurst - 1.0) * vis;
        float e = L * 0.25;
        float c = tn_noise(g / L);
        add += amp * vec2(tn_noise((g + vec2(e, 0.0)) / L) - c,
                          tn_noise((g + vec2(0.0, e)) / L) - c) * 2.0;
      }
    }
    vec2 gd = texGrad + add * uDetail;
    n = normalize(vec3(-gd.x, 1.0, -gd.y));
  }
#endif
  // 알베도·젖음을 가르는 경사는 **자료의 기울기**여야 합니다 — 아래 미세 기복이 섞인 법선으로 재면 평평한 벌판에
  // 암반 색이 얼룩지고 젖은 갯벌의 되비침이 꺼집니다. (미세 기복을 안 쓰는 경로에서는 n 과 같은 값입니다.)
  vec3 nMacro = n;
  float ny = max(nMacro.y, 1e-3);
  float slope = sqrt(max(0.0, 1.0 - ny * ny)) / ny;   // = tanθ
  // 2026-11-18 포장된 곳(±1.6 km, 광폭 선형 SDF): 0.5 등고선이 정확한 도로·인도 경계입니다.
  // 쌍선형 보간된 선형 SDF 에 화면 미분(fwidth / pixG) 폭만큼만 안티에일리어싱을 걸어
  // 3.125 m 텍셀 격자의 물결(Scalloping) 없이 대각선 도로 경계를 칼날처럼 곧은 직선으로 복원합니다.
  vec2 pvN = paveRaw(vGround);
  float paveSlopeW = (1.0 - smoothstep(2.5, 4.0, slope)) * (1.0 - ((uDemValid > 0.5 && isSeaZone) ? 1.0 - smoothstep(0.0, max(0.05, uWetBandM), elevF) : 0.0));
  // SDF 1단위 = 2 * PAVE_SDF_HALF_PX(2.75) * 3.125m ≈ 17.19m. 고도 시점에서도 도로 경계가 뭉개지지 않게 AA 폭을 조임.
  float pvAa = clamp(pixG * 0.055, 0.008, 0.075);
  float paveC = smoothstep(0.5 - pvAa, 0.5 + pvAa, pvN.r) * paveSlopeW;
  float paveA = smoothstep(0.5 - pvAa, 0.5 + pvAa, pvN.g) * paveSlopeW;
  float paveAny = max(paveC, paveA);
  // 차도(paveA)와 인도(paveC) 경계(pvN.g ≈ 0.5)에 얇은 연석(curb) 음영선을 넣어 도로 경계 품질을 높입니다.
  float curbW = max(pvAa * 1.35, 0.018);
  float curbLine = paveC * (1.0 - smoothstep(0.0, curbW, abs(pvN.g - 0.5)));
  float paveN = paveAny;
  // 도심 고도 자료(SRTM 계열)에는 건물 높이가 섞여 평지가 기울어 나오지만 도로·인도 노면은 수평에 가깝습니다.
  n = normalize(mix(n, vec3(0.0, 1.0, 0.0), 0.95 * paveAny));
#ifdef TERRAIN_LIT_OUT
  // §157 **미세 기복 + 초근접(cm~dm) 지표 디테일** — 자료(15m)가 모르는 요철과 발밑(0.6~95m)의 풀·자갈·암반 질감.
  //
  // 95m 밖 원거리 산에서는 nearW = 0 이 되어 기존과 동일한 법선·색감을 유지하고, 발밑 구간에서만 회전/워핑된
  // C2 Gradient Noise + 3x3 Cellular 자갈/풀 뭉치 노이즈를 pixG 발자국에 맞춰 안티에일리어싱 페이드 인 합니다.
  float nearW = (uLookMicro > 0.001 || uLookMottle > 0.001) ? (1.0 - smoothstep(25.0, 95.0, vDistM)) : 0.0;
  float wetM = (uDemValid > 0.5 && isSeaZone) ? 1.0 - smoothstep(0.0, max(0.05, uWetBandM), elevF) : 0.0;
  float detailH = 0.5;
  float detailRockH = 0.5;
  float detailGrain = 0.5;
  float detailCellId = 0.5;
  float rockCrack = 0.0;
  vec2 nearWarp = vec2(0.0);
  if (uLookMicro > 0.001) {
    float pmm = max(0.05, vDistM * 0.0015);
    vec2 wp = wGround;
    if (nearW > 0.001) {
      nearWarp = vec2(tn_gnoise(wGround / 11.0 + 1.3), tn_gnoise(wGround / 11.0 + 7.9)) - 0.5;
      wp += nearWarp * (1.2 * nearW);
    }
    vec2 gm = vec2(0.0);
    float Lm = 4.0;
    mat2 rot = mat2(1.0, 0.0, 0.0, 1.0);
    for (int o = 0; o < 4; o++) {
      float vis = smoothstep(1.0, 3.0, Lm / pmm);
      if (vis > 0.001) {
        float A = uLookMicro * 0.12 * (1.0 - 0.7 * wetM) * vis;
        float e = Lm * 0.25;
        vec2 oOff = vec2(3.7 + float(o) * 5.3, 1.9 + float(o) * 2.7);
        vec2 baseP = (rot * wp) / Lm + oOff;
        float c = tn_gnoise(baseP);
        vec2 gradL = vec2(tn_gnoise(baseP + rot[0] * (e / Lm)) - c,
                          tn_gnoise(baseP + rot[1] * (e / Lm)) - c);
        gm += A * 4.0 * gradL;
      }
      Lm *= 0.5;
      rot = TN_ROT * rot;
    }
    if (nearW > 0.001) {
      vec2 nq = wGround + nearWarp * 0.55;
      vec2 nq1 = TN_ROT * nq;
      vec2 nq2 = TN_ROT * nq1;
      float vis30 = smoothstep(1.0, 3.0, 0.30 / pixG);
      float vis11 = smoothstep(1.0, 3.0, 0.11 / pixG);
      float vis04 = smoothstep(1.0, 3.0, 0.04 / pixG);
      float raw30 = vis30 > 0.001 ? tn_gnoise(nq / 0.30 + vec2(4.2, 8.7)) : 0.5;
      float raw11 = vis11 > 0.001 ? tn_gnoise(nq1 / 0.11 + vec2(12.1, 3.4)) : 0.5;
      float raw04 = vis04 > 0.001 ? tn_gnoise(nq2 / 0.04 + vec2(19.5, 6.2)) : 0.5;
      float n30 = mix(0.5, raw30, vis30);
      float n11 = mix(0.5, raw11, vis11);
      float n04 = mix(0.5, raw04, vis04);
      vec2 cvC = vec2(0.0);
      vec2 cvF = vec2(0.0);
      vec3 cC = vis30 > 0.001 ? tn_cell(nq / 0.38 + vec2(2.7, 5.1), cvC) : vec3(0.5, 0.25, 0.5);
      vec3 cF = vis11 > 0.001 ? tn_cell(nq1 / 0.11 + vec2(9.3, 1.8), cvF) : vec3(0.5, 0.25, 0.5);
      float clumpH = mix(0.5, smoothstep(0.0, 0.22, cC.y) * mix(0.68, 1.0, cC.z), vis30);
      float pebbleH = mix(0.5, smoothstep(0.0, 0.24, cF.y) * mix(0.62, 1.0, cF.z), vis11);
      float fbmFine = 0.5 + (n30 - 0.5) * 0.45 + (n11 - 0.5) * 0.35 + (n04 - 0.5) * 0.25;
      detailGrain = clamp(fbmFine, 0.0, 1.0);
      detailH = clamp(mix(fbmFine, 0.55 * fbmFine + 0.25 * clumpH + 0.20 * pebbleH - 0.05, 0.85), 0.0, 1.0);
      detailRockH = clamp(0.45 * fbmFine + 0.55 * mix(0.5, smoothstep(0.02, 0.26, cC.y) * mix(0.7, 1.0, cC.z), vis30) - 0.05, 0.0, 1.0);
      rockCrack = mix(0.0, 1.0 - smoothstep(0.0, 0.11, cC.y), vis30) + 0.45 * mix(0.0, 1.0 - smoothstep(0.0, 0.10, cF.y), vis11);
      detailCellId = mix(0.5, cF.z, vis11);
      float microWet = nearW * uLookMicro * (1.0 - 0.8 * wetM);
      if (microWet > 0.001) {
        gm += cvC * (0.42 * vis30 * microWet);
        vec2 cvFw = vec2(dot(TN_ROT[0], cvF), dot(TN_ROT[1], cvF));
        gm += cvFw * (0.55 * vis11 * microWet);
        if (vis11 > 0.001) {
          float e1 = 0.025;
          vec2 o1 = vec2(12.1, 3.4);
          vec2 g1 = vec2(
            tn_gnoise((nq1 + TN_ROT[0] * e1) / 0.11 + o1) - raw11,
            tn_gnoise((nq1 + TN_ROT[1] * e1) / 0.11 + o1) - raw11
          ) * (0.11 / e1);
          gm += g1 * (0.28 * vis11 * microWet);
        }
        if (vis04 > 0.001) {
          float e2 = 0.010;
          vec2 o2 = vec2(19.5, 6.2);
          vec2 rot20 = TN_ROT * TN_ROT[0];
          vec2 rot21 = TN_ROT * TN_ROT[1];
          vec2 g2 = vec2(
            tn_gnoise((nq2 + rot20 * e2) / 0.04 + o2) - raw04,
            tn_gnoise((nq2 + rot21 * e2) / 0.04 + o2) - raw04
          ) * (0.04 / e2);
          gm += g2 * (0.22 * vis04 * microWet);
        }
      }
    }
    // 포장 도로·인도 위는 38cm/11cm 풀·자갈 세포 법선 요철(gm)을 완전히 제거해 매끄러운 아스팔트 노면이 되게 합니다.
    vec2 g0 = vec2(-n.x, -n.z) / max(n.y, 1e-3) + gm * (1.0 - paveAny);
    n = normalize(vec3(-g0.x, 1.0, -g0.y));
  }
#endif

  // ── 급경사 절벽 Triplanar 노멀 & 지층 릴리프 (수직 UV 늘어짐 제거) ─────────
  float cliffStrataRelief = 0.5;
  { float wetTri = (uDemValid > 0.5 && isSeaZone) ? (1.0 - smoothstep(0.0, max(0.05, uWetBandM), elevF)) : 0.0;
    float cliffTriVis = smoothstep(1.0, 3.0, 26.0 / pixG) * (1.0 - smoothstep(1800.0, 6500.0, vDistM));
    float cliffTriW = smoothstep(0.58, 1.15, slope) * (1.0 - paveAny) * (1.0 - wetTri) * cliffTriVis;
    if (cliffTriW > 0.001) {
      vec2 wXZ = abs(nMacro.xz);
      wXZ /= max(wXZ.x + wXZ.y, 1e-4);
      // 수평 퇴적 지층(14m) + 수직 절리/균열(4.5m)을 XY(남북면) · ZY(동서면) 양 평면에서 투영
      vec2 pXY = vec2(wGround.x, elevF);
      vec2 pZY = vec2(wGround.y, elevF);
      vec2 sXY = pXY * vec2(0.055, 0.24);
      vec2 sZY = pZY * vec2(0.055, 0.24);
      float eH = 0.14;
      float stXY = tn_gnoise(sXY + vec2(3.1, 7.4));
      float stXY_x = tn_gnoise(sXY + vec2(eH, 0.0) + vec2(3.1, 7.4));
      float stXY_y = tn_gnoise(sXY + vec2(0.0, eH) + vec2(3.1, 7.4));
      float stZY = tn_gnoise(sZY + vec2(11.7, 2.9));
      float stZY_z = tn_gnoise(sZY + vec2(eH, 0.0) + vec2(11.7, 2.9));
      float stZY_y = tn_gnoise(sZY + vec2(0.0, eH) + vec2(11.7, 2.9));
      float fracVis = smoothstep(1.0, 3.0, 6.5 / pixG);
      float frXY = fracVis > 0.001 ? tn_gnoise(pXY * vec2(0.26, 0.09) + vec2(19.3, 5.2)) : 0.5;
      float frZY = fracVis > 0.001 ? tn_gnoise(pZY * vec2(0.26, 0.09) + vec2(8.6, 14.1)) : 0.5;
      float frXY_x = fracVis > 0.001 ? tn_gnoise(pXY * vec2(0.26, 0.09) + vec2(0.20, 0.0) + vec2(19.3, 5.2)) : 0.5;
      float frZY_z = fracVis > 0.001 ? tn_gnoise(pZY * vec2(0.26, 0.09) + vec2(0.20, 0.0) + vec2(8.6, 14.1)) : 0.5;
      cliffStrataRelief = mix(0.5, (stXY * wXZ.y + stZY * wXZ.x) * 0.68 + (frXY * wXZ.y + frZY * wXZ.x) * 0.32, cliffTriW);
      float dHx = ((stXY_x - stXY) / eH * 0.55 + (frXY_x - frXY) * 1.6 * fracVis) * wXZ.y;
      float dHz = ((stZY_z - stZY) / eH * 0.55 + (frZY_z - frZY) * 1.6 * fracVis) * wXZ.x;
      float dHy = ((stXY_y - stXY) * wXZ.y + (stZY_y - stZY) * wXZ.x) / eH * 0.72;
      vec3 triPerturb = vec3(dHx, dHy, dHz);
      triPerturb -= n * dot(triPerturb, n);
      n = normalize(n - triPerturb * (0.34 * cliffTriW));
    }
  }

  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad),
                  sin(uSunAltRad),
                 -cos(uSunAltRad) * cos(uSunAzRad));
  float ndlSunDot = dot(n, sun);
  float ndlSunRaw = max(0.0, ndlSunDot);
  float ndl = ndlSunRaw;

  // ── 산이 드리우는 그림자 ────────────────────────────────────────────────
  //
  // 태양 쪽 지평선각이 태양 고도보다 높으면 이 점은 그늘입니다. 경계는
  // **태양 원반**만큼 흐립니다 — 각반경 0.265° 라 그만큼이 반그림자입니다.
  //
  // ⚠ 깎는 것은 **직달 몫뿐**입니다. 그늘진 사면도 하늘은 그대로 봅니다.
  // 조도에서 통째로 빼면 그늘이 새까매지는데, 실제 그늘은 하늘빛을 받아
  // 푸르스름합니다.
  float shadowDirectVis = smoothstep(0.06, 0.85, clamp(1.0 - uOvercast, 0.0, 1.0));
  float shade = 0.0;
  float moonShade = 0.0;
  bool useBakedShade = uBakedShadeValid > 0.5 && uShadow > 0.5 && uDemValid > 0.5 && dem_inside(vGround) > 0.5;
  vec4 bakedHzSample = vec4(0.0);
  float sunShadowFade = smoothstep(-0.02, 0.015, uSunAltRad);
  if (useBakedShade && shadowDirectVis > 0.001) {
    bakedHzSample = texture2D(uBakedShadeTex, dem_uv(vGround));
    if (sunShadowFade > 0.001) {
      float hzSun = -0.10 + (bakedHzSample.r + bakedHzSample.g) * 0.60;
      shade = smoothstep(uSunAltRad - 0.00463, uSunAltRad + 0.00463, hzSun) * sunShadowFade;
    }
  } else if (uShadow > 0.5 && uDemValid > 0.5 && sunShadowFade > 0.001 && shadowDirectVis > 0.001) {
    vec2 sunHoriz = vec2(sun.x, sun.z);
    float sl = length(sunHoriz);
    if (sl > 1e-4) {
      float hz = terrainHorizonAngle(vGround, elevF, sunHoriz / sl);
      shade = smoothstep(uSunAltRad - 0.00463, uSunAltRad + 0.00463, hz) * sunShadowFade;
    }
  }
  // 도심 DEM의 미세 고도 둔덕이 평평한 도로 한가운데에 구불구불한 가짜 언덕 그림자를 드리우지 않도록 억제합니다.
  shade *= 1.0 - 0.85 * paveAny;
  // 실제 3D 건물이 지면·도로·인도·광장에 드리우는 건물 그림자는 도로 위에서도 100% 선명하게 표현됩니다.
  vec2 bUv = (vGround + uBldEyeOffset + uBldHeightHalfM) / max(1.0, 2.0 * uBldHeightHalfM);
  bool hasBldShade = uBldShadeValid > 0.5 && uShadow > 0.5 && shadowDirectVis > 0.001
    && bUv.x > 0.002 && bUv.x < 0.998 && bUv.y > 0.002 && bUv.y < 0.998;
  vec4 bldHzSample = vec4(0.0);
  float bldEdgeFade = 0.0;
  if (hasBldShade) {
    bldHzSample = texture2D(uBldShadeTex, bUv);
    bldEdgeFade = 1.0 - smoothstep(0.92, 0.998, max(abs(bUv.x * 2.0 - 1.0), abs(bUv.y * 2.0 - 1.0)));
  }
  if (hasBldShade && uSunAltRad > 0.002) {
    float hzBldSun = -0.05 + (bldHzSample.r + bldHzSample.g) * 0.80;
    float bldShade = smoothstep(uSunAltRad - 0.008, uSunAltRad + 0.008, hzBldSun) * bldEdgeFade;
    shade = max(shade, bldShade);
  }
  shade *= shadowDirectVis;
  // ── 구름이 드리우는 그림자 ──────────────────────────────────────────────
  // 지상 좌표별 직달 투과율을 구운 지도에서 읽습니다 (utils/cloudShadowMap).
  // 여기서도 깎는 것은 직달뿐입니다 — 구름 그늘도 하늘은 봅니다.
  float cloudT = cloudShadowAt(vGround);   // 직달 투과율 — 구름 그늘이면 0 쪽
  float sunVis = (1.0 - shade) * cloudT;
  ndl = ndlSunRaw * sunVis;

  // ── 달빛 입체 음영 및 산 그림자 ──────────────────────────────────────────
  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad),
                   sin(uMoonAltRad),
                  -cos(uMoonAltRad) * cos(uMoonAzRad));
  float moonUp = max(0.0, sin(uMoonAltRad));
  float ndlMoonDot = dot(n, moon);
  float ndlMoonRaw = max(0.0, ndlMoonDot);
  if (useBakedShade) {
    if (shadowDirectVis > 0.001 && uSunAltRad < 0.08 && moonUp > 0.0 && length(uMoonRadiance) > 1e-4) {
      float hzMoon = -0.10 + (bakedHzSample.b + bakedHzSample.a) * 0.60;
      moonShade = smoothstep(uMoonAltRad - 0.00463, uMoonAltRad + 0.00463, hzMoon);
    }
  } else if (shadowDirectVis > 0.001 && uShadow > 0.5 && uDemValid > 0.5 && uSunAltRad < 0.08 && moonUp > 0.0 && length(uMoonRadiance) > 1e-4) {
    vec2 moonHoriz = vec2(moon.x, moon.z);
    float ml = length(moonHoriz);
    if (ml > 1e-4) {
      float hzMoon = terrainHorizonAngle(vGround, elevF, moonHoriz / ml);
      moonShade = smoothstep(uMoonAltRad - 0.00463, uMoonAltRad + 0.00463, hzMoon);
    }
  }
  moonShade *= 1.0 - 0.85 * paveAny;
  if (hasBldShade && uSunAltRad < 0.08 && moonUp > 0.0 && length(uMoonRadiance) > 1e-4) {
    float hzBldMoon = -0.05 + (bldHzSample.b + bldHzSample.a) * 0.80;
    float bldMoonShade = smoothstep(uMoonAltRad - 0.008, uMoonAltRad + 0.008, hzBldMoon) * bldEdgeFade;
    moonShade = max(moonShade, bldMoonShade);
  }
  moonShade *= shadowDirectVis;
  float moonVis = (1.0 - moonShade) * cloudT;
  float ndlMoon = ndlMoonRaw * moonVis;

  // 지형 하늘 보임(AO)·볼록도(능선>0.5, 골짜기<0.5): 암반·숲 분류 및 양 경로 조명에서 공유
  float convex = 0.5, aoV = 1.0;
  if (hasAmbSample) {
    float rp = dem_probeRadiusM();
    float fadeAmb = 1.0 - smoothstep(rp * 0.6, rp * 0.97, length(vGround));
    aoV = mix(0.93, ambSample.r, fadeAmb);
    convex = mix(0.5, ambSample.g, fadeAmb);
  }

  // ── 산 표면 분류: 숲(나무 산) · 돌산(급경사/능선/수목한계선 위 암반) · 저지대 흙/초지 ──
  //
  // 기존 rockMask = smoothstep(0.10, 0.50, slope) 은 6°~26° 일반 숲 사면까지 모두 밝은 암반으로
  // 처리해 나무로 덮인 산이 햇빛을 과도하게 반사했습니다. 실제 산림은 ~32°~38°(tanθ≈0.62~0.78)까지
  // 수관이 덮이며, 돌산/암벽은 급경사·볼록한 암릉·수목한계선(treelineM) 이상에서 드러납니다.
  float treelineM = min(1750.0, max(950.0, uSnowLineM - 350.0));
  float alpineRock = smoothstep(treelineM - 250.0, treelineM + 350.0, vElevM);
  float steepRock = smoothstep(0.68, 1.32, slope);
  float ridgeRock = smoothstep(0.60, 0.78, convex) * smoothstep(0.54, 0.95, slope) * 0.55;
  float outcropRock = smoothstep(0.64, 0.84, tn_noise(wGround / 280.0 + vec2(13.7, 29.1))) * smoothstep(0.56, 0.96, slope) * 0.35;
  float rockMask = clamp(max(max(steepRock, ridgeRock), max(outcropRock, alpineRock * 0.85)), 0.0, 1.0);
  vec3 albRock = uAlbedo * vec3(1.12, 1.18, 1.28);
  vec3 albSoil = uAlbedo * vec3(0.95, 0.90, 0.76);
  vec3 albForest = uAlbedo * vec3(0.42, 0.62, 0.40);
  vec3 alb = mix(albSoil, albRock, rockMask);

  // ── 조간대: 젖은 모래는 마른 것의 절반쯤 밝기 ────────────────────────────
  // 폭을 **고도**로 재므로 완만한 모래밭은 넓고 절벽은 좁습니다.
  float wet = (uDemValid > 0.5 && isSeaZone)
    ? 1.0 - smoothstep(0.0, max(0.05, uWetBandM), elevF) : 0.0;
  alb = mix(alb, alb * 0.52, wet);

  // ── 정적 지형 속성맵(해안선 SDF·모래사장·절벽·계곡 습윤도) + MVT 4채널 토지피복 ──
  vec4 terrainAttr = vec4(0.0, 0.0, 0.0, 0.5);
  if (uTerrainAttrValid > 0.5 && fineW > 0.5 && dem_inside(vGround) > 0.5) {
    float rpAttr = dem_probeRadiusM();
    float fadeAttr = 1.0 - smoothstep(rpAttr * 0.6, rpAttr * 0.97, length(vGround));
    terrainAttr = mix(vec4(0.0, 0.0, 0.0, 0.5), texture2D(uTerrainAttrTex, dem_uv(vGround)), fadeAttr);
  }
  vec4 lcWeights = vec4(0.0); // R: 숲, G: 초원/공원, B: 논밭, A: 모래/해변

  // ── 도시·거주지 포장 지반(회색 콘크리트/아스팔트) ────────────────────────
  // MVT 토지이용 마스크(±3km)가 있으면 구역별로, 밖이나 로드 전엔 불빛 지도(uFarUrban)로 보조합니다.
  float urbanRaw = clamp(uFarUrban * 0.65, 0.0, 1.0);
  float urbanMapW = 0.0;   // 토지이용 지도가 이 자리를 덮는 정도
  if (uUrbanValid > 0.5) {
    vec2 uUv = (vGround + uUrbanEyeOffset + uUrbanHalfM) / max(1.0, 2.0 * uUrbanHalfM);
    float inBox = step(0.0, uUv.x) * step(uUv.x, 1.0) * step(0.0, uUv.y) * step(uUv.y, 1.0);
    if (inBox > 0.5) {
      float edgeFade = 1.0 - smoothstep(0.82, 0.99, max(abs(uUv.x * 2.0 - 1.0), abs(uUv.y * 2.0 - 1.0)));
      float mapUrban = texture2D(uUrbanTex, uUv).r;
      urbanRaw = mix(urbanRaw, mapUrban, edgeFade);
      urbanMapW = edgeFade;
      if (uLandcoverValid > 0.5) {
        lcWeights = texture2D(uLandcoverTex, uUv) * edgeFade;
      }
    }
  }
  // 해안 급경사 절벽(terrainAttr.b)은 모래사장이 아닌 한 암반 노출을 보강합니다.
  rockMask = clamp(max(rockMask, terrainAttr.b * 0.85 * (1.0 - lcWeights.a)), 0.0, 1.0);
  // 경사로 도시 지반을 끄는 제한은 불빛 지도로 짐작할 때만 빡빡하게 씁니다. 토지이용 지도가 도시라고 하면
  // 도심 고도 자료의 건물 요철(tan 1~2)에 지지 않게 절벽 수준까지 둡니다.
  float urbanSlopeGuard = 1.0 - smoothstep(mix(0.16, 1.5, urbanMapW), mix(0.38, 3.0, urbanMapW), slope);
  float urbanMask = clamp(urbanRaw * urbanSlopeGuard * (1.0 - wet), 0.0, 1.0);
  vec3 albUrban = vec3(dot(uAlbedo, vec3(0.30, 0.59, 0.11)));
  alb = mix(alb, albUrban, urbanMask);
  // 건물 둘레·도로 인도는 밝은 시멘트, 차도는 차가운 암회색 아스팔트, 그 사이에는 연석(curbLine) 음영을 둡니다.
  vec3 albConcrete = albUrban * vec3(1.75, 1.72, 1.66) * (1.0 - 0.25 * curbLine);
  vec3 albAsphalt = albUrban * vec3(0.46, 0.48, 0.54);
  alb = mix(mix(alb, albConcrete, paveC), albAsphalt, paveA);
  vec2 wHi = waterHiSample(vGround);
  float waterRaw = mix(max(0.0, mvtWaterHere), wHi.x, wHi.y);
  // 호수·강은 평탄한 수면(tanθ < 0.16, 오목/평지)에만 제한해 MVT 수면 폴리곤이 주변 산비탈 위로 기어오르는 현상을 차단합니다.
  float flatWaterGuard = (1.0 - smoothstep(0.06, 0.16, slope)) * (1.0 - smoothstep(0.54, 0.68, convex));
  float waterRawFlat = waterRaw * (1.0 - smoothstep(0.45, 0.75, paveAny)) * flatWaterGuard;
  float waterMix = smoothstep(0.30, 0.68, waterRawFlat);
  float lakeShoreWet = smoothstep(0.08, 0.45, waterRaw * (1.0 - smoothstep(0.45, 0.75, paveAny))) * (1.0 - waterMix) * (1.0 - smoothstep(0.14, 0.34, slope));

  // ── 구름 특유의 십자(+) 무늬가 겹쳐진 지면 스티플 직조 질감 (0.6 m ~ 4.5 km 전 구간) ──
  // 대각선 이웃은 배제하고 중심(0,0)과 상하좌우 팔(±1, ±2)만 합산하는 십자(+) 임펄스 컨볼루션을 2겹으로 중첩합니다.
  float lodCont = clamp(log2(max(0.20, pixG * 1.85)), -1.0, 5.0);
  float lodLo = floor(lodCont);
  float lodFrac = fract(lodCont);
  float dotCell0 = exp2(lodLo);
  float dotCell1 = dotCell0 * 2.0;
  vec2 gP0 = floor(wGround / dotCell0);
  vec2 gP1 = floor(wGround / dotCell1 + vec2(19.3, 41.7));
  float cImp0 = (smoothstep(0.66, 0.96, tn_hash(gP0)) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP0))) * 0.95
    + ((smoothstep(0.66, 0.96, tn_hash(gP0 + vec2(1.0, 0.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP0 + vec2(1.0, 0.0))))
     + (smoothstep(0.66, 0.96, tn_hash(gP0 - vec2(1.0, 0.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP0 - vec2(1.0, 0.0))))
     + (smoothstep(0.66, 0.96, tn_hash(gP0 + vec2(0.0, 1.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP0 + vec2(0.0, 1.0))))
     + (smoothstep(0.66, 0.96, tn_hash(gP0 - vec2(0.0, 1.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP0 - vec2(0.0, 1.0))))) * 0.62;
  float cImp1 = (smoothstep(0.66, 0.96, tn_hash(gP1)) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP1))) * 0.95
    + ((smoothstep(0.66, 0.96, tn_hash(gP1 + vec2(1.0, 0.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP1 + vec2(1.0, 0.0))))
     + (smoothstep(0.66, 0.96, tn_hash(gP1 - vec2(1.0, 0.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP1 - vec2(1.0, 0.0))))
     + (smoothstep(0.66, 0.96, tn_hash(gP1 + vec2(0.0, 1.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP1 + vec2(0.0, 1.0))))
     + (smoothstep(0.66, 0.96, tn_hash(gP1 - vec2(0.0, 1.0))) - smoothstep(0.66, 0.96, 1.0 - tn_hash(gP1 - vec2(0.0, 1.0))))) * 0.62;
  float crossWeave = clamp(mix(cImp0, cImp1, lodFrac) * 0.65 + cImp1 * 0.35, -1.25, 1.25);
  // ⚠ 칸 크기는 0.5 m 밑으로 내려가지 않습니다(lodCont 하한). 눈높이가 낮고 땅이 가까우면(화소 ≈ 0.4 cm) 칸 하나가 화면 100 화소 넘게 커져
  //   밝고 어두운 네모 바둑판으로 보였습니다(2026-12-05 기기 확인, 눈높이 8.2 m 에서 아래를 볼 때). 칸이 화소의 8 배를 넘으면 사라지게 합니다.
  float grainNear = 1.0 - smoothstep(8.0, 24.0, dotCell0 / pixG);
  float dotDistFade = (1.0 - smoothstep(2200.0, 5500.0, vDistM)) * (1.0 - 0.85 * waterMix) * grainNear * (1.0 - uFlatGround);
  float voxelGrain = crossWeave * dotDistFade;
  float voxelPaveScale = mix(1.0, 0.25, paveAny);
  alb *= 1.0 + voxelGrain * 0.055 * voxelPaveScale;

  // ── 계절·고도별 설선(Snow line) 및 겨울철 적설 알베도 ─────────────────────────
  // 겨울철(또는 한파·강설 기상, 고산 설선 위)에는 산능선·평지·인도에 밝은 눈이 쌓이고,
  // 급경사 암벽이나 바닷물·제설된 간선 차도는 원래 색을 더 많이 유지합니다. 여름에는 snowMask = 0 으로 100% 원래 색입니다.
  float snowMask = 0.0;
  float snowDrift = 0.0;
  float rainWet = 0.0;
  if (uSurfaceWeatherValid > 0.5 && fineW > 0.5 && dem_inside(vGround) > 0.5) {
    vec4 sw = texture2D(uSurfaceWeatherTex, dem_uv(vGround));
    // 도로 제설(paveA/paveC)과 수면 제외는 고해상도 프래그먼트에서 선명하게 유지합니다.
    float roadClear = mix(1.0, 0.22, paveA) * mix(1.0, 0.78, paveC);
    snowMask = clamp(sw.r * roadClear * (1.0 - waterMix), 0.0, 0.96);
    snowDrift = clamp(0.72 + sw.b * 0.43 + 0.08 * voxelGrain, 0.72, 1.15);
    rainWet = sw.g * (1.0 - waterMix) * (1.0 - snowMask);
  } else {
    if (uSnowCover > 0.001 || vElevM > uSnowLineM - uSnowBeltM * 2.8) {
      // 지형 오목도(골짜기·계곡 > 0, 바람 맞는 볼록 능선 < 0): 골짜기를 따라 눈줄기(snow tongue)가 아래로 길게 뻗어 내려오고 능선 마루는 바람에 쓸려 암반이 드러남
      float localConcavity = hasAmbSample ? clamp((0.52 - ambSample.g) * 2.5, -0.75, 1.0) : 0.0;
      // 원경 산악에서도 골짜기·능선 굴곡이 살아나도록 법선 방향과 다중 스케일 공간 파동을 결합
      float aspectAngle = atan(n.x, n.z);
      float ridgeChuteWave = sin(aspectAngle * 3.0 + tn_noise(wGround / 320.0 + vec2(4.2, 7.8)) * 4.5);
      float gullyPull = (localConcavity * 0.65 + ridgeChuteWave * 0.35 * smoothstep(0.08, 0.45, slope)) * uSnowBeltM * 0.95;

      // 산맥·봉우리 단위의 거시적 설선 너울(1.85km / 420m)과 중·소규모 적설 굴곡(95m / 22m)을 중첩해 수평선처럼 칼같이 잘리는 현상을 제거
      float macroSnowWave = (tn_noise(wGround / 1850.0 + vec2(1.7, 4.3)) - 0.5) * uSnowBeltM * 1.45
                          + (tn_noise(wGround / 420.0 + vec2(8.1, 2.9)) - 0.5) * uSnowBeltM * 0.95;
      float mesoSnowNoise = (tn_noise(wGround / 95.0 + vec2(3.7, 9.2)) - 0.5) * uSnowBeltM * 0.58
                          + (tn_noise(wGround / 22.0 + vec2(19.1, 4.3)) - 0.5) * uSnowBeltM * 0.26;

      // 응달(북반구 북사면/남반구 남사면)과 지형 그림자(shade)가 진 곳은 설선이 훨씬 낮게 내려오고, 양지바른 남사면은 높게 후퇴
      float leeBias = -n.z * uSnowLatSign * (uSnowBeltM * 0.62) + shade * (uSnowBeltM * 0.38);

      float effectiveElevM = vElevM + leeBias + gullyPull + macroSnowWave + mesoSnowNoise;
      float elevSnow = smoothstep(
        uSnowLineM - uSnowBeltM * 1.25,
        uSnowLineM + uSnowBeltM * 1.15,
        effectiveElevM
      );
      float rawSnow = max(uSnowCover, elevSnow);

      // 설선 전이대(0 < rawSnow < 0.88)에서는 다중 스케일 패치(160m / 38m / 11m)와 오목지 가중치가 맞물려 계곡·응달부터 자연스러운 잔설 군락이 맺힘
      float patchN = 0.50 * tn_noise(wGround / 160.0 + vec2(12.3, 4.7))
                   + 0.32 * tn_noise(wGround / 38.0 + vec2(5.1, 13.7))
                   + 0.18 * tn_noise(wGround / 11.0 + vec2(21.4, 8.9))
                   + localConcavity * 0.14;
      float patchLow = 0.92 - rawSnow * 1.12;
      float patchHigh = patchLow + 0.24 + rawSnow * 0.18;
      float patchMask = smoothstep(patchLow, patchHigh, patchN);
      float baseSnow = rawSnow * mix(patchMask, 1.0, smoothstep(0.48, 0.90, rawSnow));

      // 급경사 암벽(slope > 0.44)과 바람이 강한 볼록 능선은 눈이 미끄러져 암반·식생이 드러나고, 완만한 사면과 골짜기에는 눈이 두껍게 남음
      float ridgeScour = clamp(-localConcavity, 0.0, 0.75) * smoothstep(0.25, 0.65, slope) * 0.35;
      float slopeHold = (1.0 - smoothstep(0.44, 0.84, slope) * 0.80) * (1.0 - ridgeScour);
      // 도심 간선 차도(paveA)는 제설·차량 통행으로 눈이 덜 쌓이고, 인도(paveC)·공원·지붕·산지는 하얗게 덮임
      float roadClear = mix(1.0, 0.22, paveA) * mix(1.0, 0.78, paveC);
      float shoreMelt = smoothstep(0.4, 2.4, elevF);
      snowDrift = clamp(0.88 + 0.24 * tn_noise(wGround / 24.0 + 11.4) + 0.08 * voxelGrain, 0.72, 1.15);
      snowMask = clamp(baseSnow * slopeHold * roadClear * shoreMelt * (1.0 - waterMix), 0.0, 0.96);
    }
    rainWet = uRainWetness * (1.0 - smoothstep(0.65, 1.35, slope)) * (1.0 - waterMix) * (1.0 - snowMask);
  }
  // ── 전역 경량 바이옴(사막·화산·열대·아한대) · 계절 위상 · 높이 기반 스플랫 블렌딩 ──
  float biomeArid = clamp(uBiomeParams.x, 0.0, 1.0);
  float biomeVolc = clamp(uBiomeParams.y, 0.0, 1.0);
  float biomeTrop = clamp(uBiomeParams.z, 0.0, 1.0);
  float biomeBor  = clamp(uBiomeParams.w, 0.0, 1.0);
  float tempW = clamp(uTemperateFactor * (1.0 - biomeArid * 0.45), 0.0, 1.0);
  float springW = seasonBell(uSeasonPhase, 0.26, 0.16) * tempW;
  float autumnW = seasonBell(uSeasonPhase, 0.78, 0.17) * tempW;
  float winterW = seasonBell(uSeasonPhase, 0.02, 0.17) * tempW;

  // 화산대 고지대 화산쇄설물/현무암 원뿔 노출 보강 (수목한계선 이상 + 급경사에서만)
  float volcConeRock = biomeVolc * smoothstep(treelineM - 100.0, treelineM + 450.0, vElevM) * smoothstep(0.42, 0.85, slope) * 0.75;
  rockMask = clamp(max(rockMask, volcConeRock), 0.0, 1.0);

  // 재질별 절차적 높이장(Height-based Splat Blending 용 — 거시 옥타브 포함해 경계가 부드럽게 번짐)
  float macroBlendN = tn_noise(wGround / 140.0 + vec2(3.7, 11.9));
  float strataWarp = tn_noise(wGround / 65.0 + vec2(4.1, 8.3)) * 5.2 + tn_noise(wGround / 22.0 + vec2(13.2, 5.7)) * 2.4;
  float strataWave = sin(elevF * 0.34 + strataWarp);
  float hRock = 0.40 * macroBlendN
              + 0.35 * tn_noise(wGround / 28.0 + vec2(11.2, 3.7))
              + 0.25 * tn_noise(wGround / 7.5 + vec2(6.4, 15.8));
  float hForest = 0.45 * macroBlendN
                + 0.35 * tn_noise(wGround / 36.0 + vec2(2.9, 17.4))
                + 0.20 * tn_noise(wGround / 9.5 + vec2(14.1, 5.2));
  float sandRippleVis = smoothstep(1.0, 3.0, 4.0 / pixG);
  float sandRipple = mix(0.5, 0.5 + 0.5 * sin(dot(wGround, vec2(0.76, 0.65)) * 1.45 + tn_noise(wGround / 12.0) * 3.2), sandRippleVis);
  float hSand = 0.45 * tn_noise(wGround / 22.0 + vec2(18.4, 9.1))
              + 0.30 * macroBlendN
              + 0.25 * sandRipple;
  float hGrass = 0.45 * macroBlendN
               + 0.35 * tn_noise(wGround / 18.0 + vec2(8.7, 21.3))
               + 0.20 * tn_noise(wGround / 5.5 + vec2(3.3, 12.6));

  // 암반·적설 높이 기반 스플랫 경계 보정 (넓은 전이폭으로 얼룩/칼자국 방지)
  rockMask = splatHeightBlend(rockMask, hForest, hRock, 0.46);
  if (snowMask > 0.001) {
    float hSnow = clamp(((snowDrift - 0.72) / 0.43) * 0.50 + 0.30 * macroBlendN + 0.20 * tn_noise(wGround / 16.0 + vec2(9.1, 2.7)), 0.0, 1.0);
    snowMask = splatHeightBlend(snowMask, mix(hForest, hRock, rockMask), hSnow, 0.48);
  }

  float hillOrUpland = clamp(max(smoothstep(0.035, 0.14, slope), smoothstep(10.0, 45.0, elevF)), 0.0, 1.0);
  float shoreClear = smoothstep(1.8, 7.0, elevF);
  float nonNat = clamp(max(max(urbanMask, paveAny), max(wet, waterMix)), 0.0, 1.0);
  float natClear = (1.0 - snowMask) * (1.0 - nonNat);

  // 모래사장 + 사막 사구: MVT 모래/해변(lcWeights.a) + 해안선 SDF(terrainAttr.g) + 건조 사막 완경사(biomeArid)
  float desertDune = biomeArid * (1.0 - smoothstep(0.18, 0.48, slope)) * (0.68 + 0.32 * tn_noise(wGround / 340.0 + vec2(5.1, 12.8)));
  float sandMaskRaw = clamp(max(max(lcWeights.a, terrainAttr.g * 0.85), desertDune) * natClear * (1.0 - rockMask * 0.80), 0.0, 1.0);
  float sandMask = splatHeightBlend(sandMaskRaw, mix(hGrass, hForest, hillOrUpland), hSand, 0.42);
  // 논밭 · 초원/공원: MVT 토지피복 채널(B=논밭, G=초원/공원)
  float farmMask = clamp(lcWeights.b * natClear * (1.0 - rockMask) * (1.0 - sandMask), 0.0, 1.0);
  float grassMaskRaw = clamp(lcWeights.g * natClear * (1.0 - rockMask) * (1.0 - sandMask) * (1.0 - farmMask), 0.0, 1.0);
  float grassMask = splatHeightBlend(grassMaskRaw, hForest, hGrass, 0.46);
  // 숲: MVT 숲(R)은 평지 공원림도 살리고, 건조 사막에서는 자연 산림이 희박해집니다.
  float openLandMask = clamp(sandMask + farmMask + grassMask, 0.0, 1.0);
  float aridForestSuppress = 1.0 - biomeArid * 0.88;
  float forestBase = max(hillOrUpland * shoreClear * (1.0 - openLandMask) * aridForestSuppress, lcWeights.r * (1.0 - sandMask));
  float forestMask = clamp(splatHeightBlend(forestBase, hGrass, hForest, 0.46) * (1.0 - rockMask) * natClear, 0.0, 1.0);
  float rockNatMask = clamp(rockMask * natClear, 0.0, 1.0);
  float valleyMoist = terrainAttr.a; // >0.5 계곡 습윤, <0.5 능선 건조

  // 해안 3단 모래(젖은 띠→습윤 띠→마른 모래) 및 해안 절벽 파도 물보라 젖은 암반 띠 + Triplanar 지층 음영
  float dampBeach = (uDemValid > 0.5 && isSeaZone)
    ? smoothstep(0.0, max(0.05, uWetBandM * 0.7), elevF)
      * (1.0 - smoothstep(max(0.15, uWetBandM * 0.9), max(0.6, uWetBandM * 2.4), elevF)) * sandMask * (1.0 - desertDune * 0.8)
    : 0.0;
  float coastCliffWet = (uDemValid > 0.5 && isSeaZone)
    ? terrainAttr.r * smoothstep(0.46, 0.88, slope)
      * (1.0 - smoothstep(0.0, max(1.2, uWetBandM * 2.6), elevF)) * rockNatMask
    : 0.0;
  float strataCombined = mix(0.5 + 0.5 * strataWave, cliffStrataRelief, smoothstep(0.52, 1.05, slope));
  float rockStrataShade = mix(1.0, 0.93 + 0.14 * strataCombined, smoothstep(0.58, 1.15, slope) * smoothstep(1.0, 3.0, 12.0 / pixG));

  // 논밭 절차적 필지 구획(52×34m) · 논두렁 경계 · 이랑(furrow) · 봄철 담수 논 반사
  float farmBorder = 0.0;
  float farmFurrow = 0.5;
  float farmPaddyWet = 0.0;
  vec3 farmPlotColor = vec3(0.058, 0.072, 0.032);
  if (farmMask > 0.001) {
    vec2 farmP = mat2(0.96, -0.28, 0.28, 0.96) * wGround;
    vec2 plotUv = farmP / vec2(52.0, 34.0);
    vec2 plotId = floor(plotUv);
    vec2 plotF = fract(plotUv);
    float plotR1 = tn_hash(plotId + vec2(5.7, 2.3));
    float plotR2 = tn_hash(plotId + vec2(17.1, 31.9));
    float edgeDist = min(min(plotF.x, 1.0 - plotF.x) * 52.0, min(plotF.y, 1.0 - plotF.y) * 34.0);
    float borderVis = smoothstep(1.0, 3.0, 3.5 / pixG);
    farmBorder = (1.0 - smoothstep(0.55, 1.65, edgeDist)) * borderVis;
    float furrowAxis = plotR2 > 0.5 ? (plotF.x * 52.0) : (plotF.y * 34.0);
    float furrowVis = smoothstep(1.0, 3.0, 2.2 / pixG);
    farmFurrow = mix(0.5, 0.5 + 0.5 * sin(furrowAxis * 2.85), furrowVis);
    // 계절별 논밭 선형 알베도: 여름(녹색 작물), 봄(담수 논 + 갈아엎은 흙), 가을(황금 벼 + 추수 밭), 겨울(휴경지 갈색 흙)
    vec3 farmSummer = mix(vec3(0.042, 0.074, 0.026), vec3(0.068, 0.078, 0.034), plotR1);
    vec3 farmSpringDry = mix(vec3(0.064, 0.056, 0.038), vec3(0.056, 0.072, 0.034), plotR2);
    vec3 farmSpringWet = vec3(0.026, 0.036, 0.038);
    float isPaddy = smoothstep(0.62, 0.42, plotR1);
    farmPaddyWet = farmMask * springW * isPaddy * (1.0 - farmBorder);
    vec3 farmAutumn = mix(vec3(0.118, 0.094, 0.036), vec3(0.084, 0.064, 0.036), smoothstep(0.58, 0.78, plotR1));
    vec3 farmWinter = mix(vec3(0.068, 0.056, 0.040), vec3(0.052, 0.046, 0.036), plotR1);
    farmPlotColor = mix(farmSummer, mix(farmSpringDry, farmSpringWet, isPaddy), springW);
    farmPlotColor = mix(farmPlotColor, farmAutumn, autumnW);
    farmPlotColor = mix(farmPlotColor, farmWinter, winterW);
    farmPlotColor *= mix(0.92, 1.08, farmFurrow);
    farmPlotColor = mix(farmPlotColor, vec3(0.046, 0.044, 0.032), farmBorder * 0.72);
  }

  // ── 거시 숲 캐노피 디테일 (수관 돔 법선 + 수관 틈새 자체 차폐 + 개체별 색 변주) ──
  float canopyCreviceAo = 1.0;
  float canopyCrownTint = 0.5;
  { float canopyDetailW = forestMask * (1.0 - snowMask * 0.75) * smoothstep(1.0, 3.0, 10.0 / pixG) * (1.0 - smoothstep(1200.0, 4200.0, vDistM));
    if (canopyDetailW > 0.001) {
      vec2 cv1 = vec2(0.0);
      vec2 cv2 = vec2(0.0);
      vec3 c1 = tn_cell(wGround / 11.0 + vec2(3.1, 8.7), cv1);
      float subVis = smoothstep(1.0, 3.0, 5.2 / pixG);
      vec3 c2 = subVis > 0.001 ? tn_cell((TN_ROT * wGround) / 5.5 + vec2(14.3, 6.2), cv2) : vec3(0.4, 0.25, 0.5);
      vec2 cv2w = vec2(dot(TN_ROT[0], cv2), dot(TN_ROT[1], cv2));
      vec2 crownGrad = cv1 * 0.52 + cv2w * (0.34 * subVis);
      float crownDome = smoothstep(0.0, 0.34, c1.y) * mix(1.0, 0.72 + 0.28 * smoothstep(0.0, 0.30, c2.y), subVis);
      canopyCreviceAo = mix(1.0, 0.68 + 0.44 * crownDome, canopyDetailW);
      canopyCrownTint = mix(0.5, mix(c1.z, c2.z, 0.35 * subVis), canopyDetailW);
      // 반구형 수관 돔 법선 요철을 적용해 나무 꼭대기 양지와 수관 뒤 그늘의 입체감을 살립니다.
      vec2 gCan = vec2(-n.x, -n.z) / max(n.y, 1e-3) + crownGrad * (0.58 * canopyDetailW);
      n = normalize(vec3(-gCan.x, 1.0, -gCan.y));
      ndlSunDot = dot(n, sun);
      ndlSunRaw = max(0.0, ndlSunDot);
      ndl = ndlSunRaw * sunVis;
      ndlMoonDot = dot(n, moon);
      ndlMoonRaw = max(0.0, ndlMoonDot);
      ndlMoon = ndlMoonRaw * moonVis;
    }
  }

  // 계절 + 전역 바이옴별 숲·초원·모래·암반 선형 기준 알베도
  float canopyStandN = tn_noise(wGround / 68.0 + vec2(19.3, 7.1));
  float decidShare = smoothstep(0.28, 0.72, canopyStandN)
                   * (1.0 - smoothstep(1100.0, 1700.0, vElevM) * 0.65)
                   * (1.0 - biomeBor * 0.72) * (1.0 - biomeTrop * 0.85);
  float canopyVar = (0.86 + 0.28 * tn_noise(wGround / 180.0 + vec2(7.3, 19.1)))
                  * mix(1.06, 0.90, valleyMoist)
                  * (0.90 + 0.22 * canopyCrownTint) * canopyCreviceAo;
  vec3 forestBaseCol = vec3(0.022, 0.036, 0.020);
  forestBaseCol = mix(forestBaseCol, vec3(0.014, 0.038, 0.016), biomeTrop * 0.85);
  forestBaseCol = mix(forestBaseCol, vec3(0.016, 0.030, 0.022), biomeBor * 0.80);
  vec3 forestSpring = vec3(0.030, 0.048, 0.020);
  vec3 forestAutumn = mix(vec3(0.064, 0.036, 0.015), vec3(0.078, 0.054, 0.016), clamp(tn_noise(wGround / 140.0 + vec2(4.4, 13.2)) * 0.65 + canopyCrownTint * 0.35, 0.0, 1.0));
  vec3 forestWinter = vec3(0.028, 0.030, 0.024);
  vec3 forestSeasonCol = mix(forestBaseCol, forestSpring, springW * decidShare * 0.65);
  forestSeasonCol = mix(forestSeasonCol, forestAutumn, autumnW * decidShare * 0.85);
  forestSeasonCol = mix(forestSeasonCol, forestWinter, winterW * decidShare * 0.75);

  vec3 grassSeasonCol = vec3(0.044, 0.068, 0.030);
  grassSeasonCol = mix(grassSeasonCol, vec3(0.034, 0.066, 0.024), biomeTrop * 0.75);
  grassSeasonCol = mix(grassSeasonCol, vec3(0.056, 0.058, 0.030), biomeBor * 0.65);
  grassSeasonCol = mix(grassSeasonCol, vec3(0.098, 0.084, 0.048), biomeArid * 0.75);
  grassSeasonCol = mix(grassSeasonCol, vec3(0.054, 0.080, 0.032), springW * 0.65);
  grassSeasonCol = mix(grassSeasonCol, vec3(0.072, 0.066, 0.032), autumnW * 0.70);
  grassSeasonCol = mix(grassSeasonCol, vec3(0.064, 0.058, 0.038), winterW * 0.80);

  // 모래·암반 기준 색 (화산대 현무암/검은 모래, 사막 적황토 사구/사암 반영)
  vec3 sandBaseCol = vec3(0.165, 0.145, 0.110);
  sandBaseCol = mix(sandBaseCol, vec3(0.205, 0.148, 0.092), biomeArid * 0.85);
  sandBaseCol = mix(sandBaseCol, vec3(0.042, 0.040, 0.042), biomeVolc * 0.78 * (1.0 - biomeArid * 0.6));
  vec3 rockBaseCol = vec3(0.072, 0.076, 0.082);
  rockBaseCol = mix(rockBaseCol, vec3(0.118, 0.082, 0.056), biomeArid * 0.85);
  vec3 volcBasalt = mix(vec3(0.028, 0.028, 0.032), vec3(0.052, 0.036, 0.030), smoothstep(0.55, 0.85, strataCombined));
  rockBaseCol = mix(rockBaseCol, volcBasalt, biomeVolc * 0.88);

  // 비볼륨(폴백) 경로용 알베도에 바이옴·계절·토지피복·해안 질감 반영
  vec3 albForestSeason = uAlbedo * (forestSeasonCol / vec3(0.022, 0.036, 0.020)) * vec3(0.42, 0.62, 0.40);
  vec3 albGrass = uAlbedo * (grassSeasonCol / vec3(0.044, 0.068, 0.030)) * vec3(0.62, 0.88, 0.50);
  vec3 albFarm = uAlbedo * (farmPlotColor / vec3(0.058, 0.072, 0.032)) * vec3(0.90, 0.88, 0.56);
  vec3 albSand = uAlbedo * (sandBaseCol / vec3(0.165, 0.145, 0.110)) * vec3(1.42, 1.32, 1.08) * mix(0.95, 1.05, sandRipple) * mix(1.0, 0.72, dampBeach);
  vec3 albRockBiome = uAlbedo * (rockBaseCol / vec3(0.072, 0.076, 0.082)) * vec3(1.12, 1.18, 1.28);
  alb = mix(alb, albRockBiome, rockNatMask);
  alb = mix(alb, albForestSeason * canopyVar, forestMask);
  alb = mix(alb, albGrass * mix(1.04, 0.92, valleyMoist), grassMask);
  alb = mix(alb, albFarm, farmMask);
  alb = mix(alb, albSand, sandMask);
  alb *= mix(1.0, rockStrataShade * mix(1.0, 0.54, coastCliffWet), rockNatMask);
  vec3 albSnow = vec3(0.28, 0.31, 0.36) * snowDrift;
  alb = mix(alb, albSnow, snowMask);
  if (rainWet > 0.001) {
    alb *= mix(1.0, mix(0.72, 0.58, paveAny), rainWet);
  }

  // 표면별 물리 산란 거칠기(Oren-Nayar σ) 및 수관 자기그림자/다중산란 계수:
  //   - 숲(나무 산): σ=0.85, 역광 시 나무 수관 뒤쪽 그림자가 보여 반사 급감(0.54×), 정광 시 핫스팟(1.06×), 하늘빛 수관 내부 포획(0.72×)
  //   - 돌산(암반): σ=0.52, 거친 광물 확산(역광 0.88× ~ 정광 1.04×), 하늘빛 개방(0.96×)
  //   - 눈 덮인 산: σ=0.20, 적설 내부 다중산란(wrap) + 역광 전방산란(1.08×), 높은 하늘빛 되반사(1.15×)
  vec3 viewToEye = -normalize(vViewDir);
  float surfSigma = mix(0.45, 0.52, rockNatMask);
  surfSigma = mix(surfSigma, 0.85, forestMask);
  surfSigma = mix(surfSigma, 0.20, snowMask);
  surfSigma = mix(surfSigma, 0.30, nonNat);

  float vDotSun = dot(viewToEye, sun);
  float onSun = mountainOrenNayarRatio(n, sun, viewToEye, surfSigma);
  float forestPhaseSun = mix(0.54, 1.06, smoothstep(-0.85, 0.85, vDotSun)) * mix(0.70, 1.0, smoothstep(0.05, 0.55, ndlSunRaw));
  float rockPhaseSun = mix(0.88, 1.04, smoothstep(-0.85, 0.85, vDotSun));
  float snowPhaseSun = mix(1.08, 0.96, smoothstep(-0.85, 0.85, vDotSun));
  float phaseSun = mix(1.0, rockPhaseSun, rockNatMask);
  phaseSun = mix(phaseSun, forestPhaseSun, forestMask);
  phaseSun = mix(phaseSun, snowPhaseSun, snowMask);
  phaseSun = mix(phaseSun, 1.0, nonNat);
  float snowWrapSun = clamp((ndlSunDot + 0.16) / 1.16, 0.0, 1.0) * sunVis;
  float ndlScatSun = mix(ndl * onSun * phaseSun, max(ndl * onSun * phaseSun, snowWrapSun * 0.92), snowMask * 0.34);

  float vDotMoon = dot(viewToEye, moon);
  float onMoon = mountainOrenNayarRatio(n, moon, viewToEye, surfSigma);
  float forestPhaseMoon = mix(0.56, 1.05, smoothstep(-0.85, 0.85, vDotMoon)) * mix(0.72, 1.0, smoothstep(0.05, 0.55, ndlMoonRaw));
  float rockPhaseMoon = mix(0.88, 1.04, smoothstep(-0.85, 0.85, vDotMoon));
  float snowPhaseMoon = mix(1.08, 0.96, smoothstep(-0.85, 0.85, vDotMoon));
  float phaseMoon = mix(1.0, rockPhaseMoon, rockNatMask);
  phaseMoon = mix(phaseMoon, forestPhaseMoon, forestMask);
  phaseMoon = mix(phaseMoon, snowPhaseMoon, snowMask);
  phaseMoon = mix(phaseMoon, 1.0, nonNat);
  float snowWrapMoon = clamp((ndlMoonDot + 0.16) / 1.16, 0.0, 1.0) * moonVis;
  float ndlScatMoon = mix(ndlMoon * onMoon * phaseMoon, max(ndlMoon * onMoon * phaseMoon, snowWrapMoon * 0.92), snowMask * 0.34);

  // 확산 하늘빛에 대한 표면별 흡수/다중산란 배율 (숲 수관 내부 포획 vs 암반 vs 적설)
  float ambTrapScale = mix(1.0, 0.96, rockNatMask);
  ambTrapScale = mix(ambTrapScale, 0.72, forestMask);
  ambTrapScale = mix(ambTrapScale, 1.15, snowMask);

#ifdef TERRAIN_LIT_OUT
  // §129 볼륨 하늘 — 색 대신 **알베도(선형)와 햇빛 몫**을 적습니다. §157 부터 둘째 출력에 하늘빛 몫·젖음·구름 투과를 더합니다.
  //
  // ⚠ 알베도는 **sqrt 로 적습니다.** 땅 알베도가 0.05 안팎이라 8비트에 선형으로 담으면 단계가 값의 8% 입니다 —
  //   어두운 땅이 층지고 흙·암반·젖은 물가의 비율 차이(×0.52~×1.3)가 정수 몇 칸으로 뭉개졌습니다. 볼륨 하늘의 대기 효과가
  //   제곱해서 읽습니다(volumetricScene.ts 의 vtAlb).
  float sunLum = dot(uSunRadiance, vec3(0.2126, 0.7152, 0.0722));
  float surfLum = dot(uSurfaceIrr, vec3(0.2126, 0.7152, 0.0722));
  float moonLum = dot(uMoonRadiance, vec3(0.2126, 0.7152, 0.0722));
  float moonShare = moonLum / max(max(sunLum, surfLum) + moonLum, 1e-6);
  float litFactor = clamp(mix(ndlScatSun, ndlScatMoon, moonShare), 0.0, 1.0);
  float rockMaskHi = nearW > 0.001 ? mix(rockMask, tn_hblend(rockMask, detailH, detailRockH), nearW) : rockMask;
  float forestMaskHi = clamp(splatHeightBlend(forestBase, hGrass, hForest, 0.24) * (1.0 - rockMaskHi) * (1.0 - snowMask) * (1.0 - nonNat), 0.0, 1.0);
  if (nearW > 0.001) {
    alb = mix(albSoil, albRock, rockMaskHi);
    alb = mix(alb, albForest * canopyVar, forestMaskHi);
    alb = mix(alb, alb * 0.52, wet);
    alb = mix(alb, albUrban, urbanMask);
    alb = mix(mix(alb, albConcrete, paveC), albAsphalt, paveA);
    alb *= 1.0 + voxelGrain * 0.055 * voxelPaveScale;
    alb = mix(alb, albSnow, snowMask);
  }

  // ── 알베도 얼룩 + 초근접 입자감 ─────────────────────────────────────────
  // 원거리 3겹은 기존과 같이 유지해 산 풍경을 보존하고, 중간·근거리 옥타브는 회전/Gradient Noise + 0.13m/0.04m
  // 2겹을 추가해 발밑(0.6~95m)의 흐린 얼룩을 자갈·풀·토양 알갱이로 쪼갭니다.
  float mot = 0.0;
  if (uLookMottle > 0.001) {
    float Lc = 120.0, ampC = 0.35;
    vec2 mg = wGround;
    for (int o = 0; o < 8; o++) {
      float vis = smoothstep(1.0, 3.0, Lc / pixG);
      if (o >= 6) vis *= nearW;
      if (vis > 0.001) {
        float nVal = o < 3 ? tn_noise(wGround / Lc + 17.3 * float(o))
                           : tn_gnoise(mg / Lc + vec2(17.3, 11.7) * float(o));
        mot += (nVal - 0.5) * ampC * vis;
      }
      Lc *= 0.32;
      ampC = min(0.5, ampC * 1.16);
      mg = TN_ROT * mg;
    }
  }
  float slopeFlat = 1.0 - smoothstep(0.03, 0.18, slope);
  float slopeFlat0 = 1.0 - smoothstep(0.35, 0.8, slope);   // 군락은 급사면(암반)만 아니면 어디서나
  // 지형 고도·볼록도(능선/계곡)에 따른 깨끗한 그라데이션만 부여하고 노이즈 얼룩은 배제
  float elevTint = clamp(vElevM / 650.0, 0.0, 1.0);
  vec3 albL = mix(alb, alb * vec3(0.92, 0.98, 1.06), elevTint * (1.0 - urbanMask) * (1.0 - paveAny));
  albL *= 1.0 + 0.18 * (convex - 0.5) * (1.0 - 0.85 * paveAny);
  if (uLookMottle > 0.001) {
    albL *= 1.0 + uLookMottle * mix(mix(vec3(0.50, 0.34, -0.12), vec3(0.15, 0.15, 0.15), urbanMask), vec3(0.03), paveAny) * mot;
    vec2 patchG = wGround + nearWarp * (1.2 * nearW);
    float shrub = clamp(smoothstep(0.58, 0.64, tn_noise(patchG / 46.0 + 9.1)) * smoothstep(1.0, 3.0, 46.0 / pixG)
                      + smoothstep(0.62, 0.68, tn_noise(patchG / 9.5 + 23.7)) * smoothstep(1.0, 3.0, 9.5 / pixG) * 0.7, 0.0, 1.0);
    float bare = smoothstep(0.62, 0.68, tn_noise(patchG / 23.0 + 51.3)) * smoothstep(1.0, 3.0, 23.0 / pixG);
    if (nearW > 0.001) {
      shrub = mix(shrub, tn_hblend(shrub, detailH * 0.85, detailGrain), nearW);
      bare = mix(bare, tn_hblend(bare, detailH, detailRockH), nearW);
    }
    float natVeg = slopeFlat0 * (1.0 - urbanMask * 0.85) * (1.0 - paveAny);
    albL = mix(albL, albL * vec3(0.70, 0.80, 0.62), shrub * 0.8 * uLookMottle * natVeg);
    albL = mix(albL, albL * vec3(1.38, 1.20, 0.95), bare * 0.7 * uLookMottle * natVeg);
    if (nearW > 0.001) {
      float dryNear = nearW * (1.0 - wet);
      float soilMicro = (detailCellId - 0.5) * 0.06 + (detailGrain - 0.5) * 0.28;
      float tuftTip = mix(0.86, 1.14, detailH);
      float rockFissure = 1.0 - 0.10 * clamp(rockCrack, 0.0, 1.0);
      float rockSpeck = 1.0 + 0.16 * (detailCellId - 0.5);
      float grassMod = mix(mix(1.0 + soilMicro, tuftTip, shrub * 0.75), 1.0 + soilMicro * 0.65, urbanMask);
      grassMod = mix(grassMod, 1.0 + (detailGrain - 0.5) * 0.05, paveAny);
      float grainFactor = mix(grassMod, rockFissure * rockSpeck, rockMaskHi * (1.0 - paveAny));
      albL *= mix(1.0, grainFactor, dryNear * clamp(uLookMottle, 0.0, 1.2));
    }
  }
  // 갯벌 윗자락·방조제 밑은 마르고 밝습니다 — 젖은 아랫자락(×0.52, 위)과 이어져 물가에서 땅으로 가는 깨끗한 그라데이션이 생깁니다.
  float dryBand = smoothstep(0.9, 1.8, elevF) * (1.0 - smoothstep(2.5, 5.0, elevF)) * slopeFlat * (1.0 - paveAny);
  albL = mix(albL, albL * vec3(1.32, 1.26, 1.14), dryBand * 0.45);

  float microStrength = nearW * (1.0 - wet) * uLookMicro * (1.0 - paveAny);
  float crackOcc = clamp(rockCrack * 0.55 * mix(0.4, 1.0, rockMaskHi), 0.0, 0.45);
  float microAo = mix(1.0, clamp(mix(0.76, 1.16, detailH) - crackOcc * 0.20, 0.60, 1.14), microStrength);
  float microDirect = mix(1.0, clamp(mix(0.80, 1.16, detailH) - crackOcc * 0.16, 0.64, 1.14), microStrength);
  float litOut = clamp(litFactor * microDirect * (1.0 + voxelGrain * 0.03 * voxelPaveScale), 0.0, 1.0);

  // ── 하늘빛 몫: 지평선 가림(AO) × 사면 방향(반구) × Micro Cavity AO × 수관/암반/설원 포획률 ──
  // 수평면이 받는 하늘 조도(takram) 에 곱합니다. 직달이 구름에 가려진 날 땅의 형태를 보여 주는 것은 이것뿐입니다.
  // 야간에는 사면 방위(uCityDirXZ 기준)와 능선 볼록도(convex) 차이를 더해 달이 없는 밤에도 산 능선·계곡 음영이 살도록 합니다.
  float nightAzW = smoothstep(2.0, -6.0, uSunAltDeg) * smoothstep(0.05, 0.35, slope) * (1.0 - paveAny);
  vec2 cDirT = normalize(uCityDirXZ + vec2(1e-5));
  vec2 cPerpT = vec2(-cDirT.y, cDirT.x);
  vec2 nHorizT = normalize(vec2(n.x, n.z) + vec2(1e-5));
  float terrainAzWrap = 1.0 + nightAzW * (0.34 * dot(nHorizT, cDirT) + 0.12 * dot(nHorizT, cPerpT));
  float ridgeOcc = 1.0 + 0.28 * (convex - 0.5) * (1.0 - paveAny);
  float amb = mix(1.0, aoV, uLookAo) * mix(1.0, 0.5 + 0.5 * n.y, uLookHemi) * uLookAmbGain * microAo * ridgeOcc * terrainAzWrap * ambTrapScale;
  amb *= 1.0 + voxelGrain * 0.045 * voxelPaveScale;
  // 구름 그늘의 땅에 닿는 **구름을 뚫은 햇빛**(확산) — 직달 투과가 막힌 만큼.
  // 구름을 뚫은 햇빛은 **해 쪽이 밝은 넓은 빛**입니다(해 둘레가 가장 밝은 구름 밑면) — 랩 램버트로 사면의 향을 보여 줍니다.
  // 평지의 값으로 나눠 평평한 벌판의 밝기는 그대로 둡니다.
  float fillGeo = clamp((dot(n, sun) + 0.6) / 1.6, 0.0, 1.0);
  float fillFlat = clamp((sin(uSunAltRad) + 0.6) / 1.6, 0.05, 1.0);
  float fill = (1.0 - cloudT) * uLookFill * clamp(fillGeo / fillFlat, 0.0, 2.0) * mix(1.0, 0.72, forestMask);
  // 야간(해 +2°→-6°): lit2.b(fill)에 실제 광원 지도 3종(±60 km 도시 분포 + 가로등 빛 웅덩이 + 도시 방향 산 사면)의 공간별 간접광 계수를 인코딩
  float nightW = smoothstep(0.035, -0.105, uSunAltRad);
  if (nightW > 0.001) {
    vec2 cUv = vec2(vGround.x, -vGround.y) / max(1.0, 2.0 * uCityPatchHalfM) + 0.5;
    float localCity = uFarUrban;
    vec2 citySlopeDir = normalize(uCityDirXZ + vec2(1e-5));
    if (uCityPatchValid > 0.5 && cUv.x > 0.01 && cUv.x < 0.99 && cUv.y > 0.01 && cUv.y < 0.99) {
      float du = 1.0 / 48.0;
      float cC = texture2D(uCityPatchTex, cUv).r * 1.25;
      float cE = texture2D(uCityPatchTex, clamp(cUv + vec2(du, 0.0), 0.005, 0.995)).r * 1.25;
      float cW = texture2D(uCityPatchTex, clamp(cUv - vec2(du, 0.0), 0.005, 0.995)).r * 1.25;
      float cN = texture2D(uCityPatchTex, clamp(cUv + vec2(0.0, du), 0.005, 0.995)).r * 1.25;
      float cS = texture2D(uCityPatchTex, clamp(cUv - vec2(0.0, du), 0.005, 0.995)).r * 1.25;
      float cEdge = 1.0 - smoothstep(0.85, 0.99, max(abs(cUv.x * 2.0 - 1.0), abs(cUv.y * 2.0 - 1.0)));
      float cNbr = 0.25 * (cE + cW + cN + cS);
      localCity = mix(uFarUrban, max(cC, cNbr * 0.95), cEdge);
      vec2 cGrad = vec2(cE - cW, -(cN - cS));
      float cGradLen = length(cGrad);
      if (cGradLen > 0.015) {
        citySlopeDir = normalize(mix(citySlopeDir, cGrad / cGradLen, clamp(cGradLen * 4.0, 0.0, 0.85)));
      }
    }
    vec2 nHorizC = normalize(vec2(n.x, n.z) + vec2(1e-5));
    float slopeW = smoothstep(0.04, 0.30, slope) * (1.0 - paveAny);
    float cityFacing = mix(1.0, 0.45 + 0.75 * max(0.0, dot(nHorizC, citySlopeDir)) + 0.18 * (convex - 0.5), slopeW);
    float mtnCity = clamp(localCity, 0.0, 1.2) * cityFacing;
    float lampPool = paveLamp(vGround);
    float cityPresence = smoothstep(0.02, 0.25, max(localCity, uFarUrban));
    float streetBounce = clamp(lampPool * 0.70 + paveAny * 0.38 + urbanMask * 0.22, 0.0, 1.0) * cityPresence * (1.0 - waterMix);
    float spatialCity = clamp(mtnCity * 0.90 + streetBounce * 0.48, 0.0, 1.0) * (1.0 - 0.55 * waterMix);
    fill = mix(fill, spatialCity, nightW);
  }
  // 젖은 면의 하늘 되비침: 갯벌(wet), 습윤 모래(dampBeach), 해안절벽 파도 젖음(coastCliffWet), 봄철 담수 논(farmPaddyWet).
  float sheen = wet * slopeFlat * uLookSheen * (1.0 - forestMask);
  sheen = max(sheen, dampBeach * 0.28 * slopeFlat * uLookSheen);
  sheen = max(sheen, coastCliffWet * 0.34 * uLookSheen);
  sheen = max(sheen, farmPaddyWet * slopeFlat * 0.62 * max(0.35, uLookSheen));

  // 볼륨 경로 선형 가시광 알베도 (계절·지층·모래결·논밭 필지 반영):
  vec3 natLitAlb = albL * (uLitAlbedo / max(uAlbedo, vec3(1e-4)));
  float ridgeShade = 1.0 + 0.16 * (convex - 0.5) + voxelGrain * 0.04 * voxelPaveScale;
  vec3 forestLitAlb = forestSeasonCol * canopyVar * ridgeShade * mix(vec3(1.0), vec3(0.90, 0.96, 1.04), elevTint);
  vec3 grassLitAlb = grassSeasonCol * (0.92 + 0.16 * tn_noise(wGround / 65.0 + vec2(3.1, 11.4))) * mix(1.05, 0.91, valleyMoist);
  vec3 farmLitAlb = farmPlotColor * (0.94 + 0.12 * tn_noise(wGround / 120.0 + vec2(5.7, 2.3)));
  vec3 sandLitAlb = sandBaseCol * (0.94 + 0.12 * tn_noise(wGround / 26.0 + vec2(14.2, 6.8))) * mix(0.95, 1.05, sandRipple) * mix(1.0, 0.68, dampBeach);
  vec3 rockLitAlb = rockBaseCol * (0.92 + 0.18 * (convex - 0.5) + 0.08 * smoothstep(0.45, 1.1, slope)) * rockStrataShade * mix(1.0, 0.50, coastCliffWet) * (1.0 + voxelGrain * 0.05 * voxelPaveScale);
  natLitAlb = mix(natLitAlb, forestLitAlb, clamp(forestMaskHi, 0.0, 1.0));
  natLitAlb = mix(natLitAlb, grassLitAlb, grassMask);
  natLitAlb = mix(natLitAlb, farmLitAlb, farmMask);
  natLitAlb = mix(natLitAlb, sandLitAlb, sandMask);
  natLitAlb = mix(natLitAlb, rockLitAlb, clamp(rockMaskHi * (1.0 - snowMask) * (1.0 - nonNat) * (1.0 - sandMask * 0.8), 0.0, 1.0));
  float urbLumaScale = clamp(dot(albL, vec3(0.30, 0.59, 0.11)) / max(dot(uAlbedo, vec3(0.30, 0.59, 0.11)), 1e-4), 0.70, 1.30);
  vec3 urbLitAlb = vec3(0.056, 0.058, 0.062) * urbLumaScale;
  // 포장은 도시 평균 회색(urbLitAlb, 밝기 ±30% 로 묶임)을 거치지 않고 제 색을 씁니다.
  // 풀밭 0.05 안팎에 견줘 인도(시멘트)는 밝은 회백색, 차도(아스팔트)는 차가운 암회색이며 연석(curbLine)으로 경계를 또렷이 가릅니다.
  float paveGrain = 1.0 + 0.018 * mot + voxelGrain * 0.025 + (nearW > 0.001 ? (detailGrain - 0.5) * 0.02 * nearW : 0.0);
  vec3 concreteLit = vec3(0.110, 0.108, 0.104) * paveGrain * (1.0 - 0.28 * curbLine);
  vec3 asphaltLit = vec3(0.017, 0.019, 0.024) * paveGrain;
  vec3 outLitAlb = mix(natLitAlb, urbLitAlb, urbanMask);
  outLitAlb = mix(mix(outLitAlb, concreteLit, paveC), asphaltLit, paveA);
  if (snowMask > 0.001) {
    vec3 snowLit = vec3(0.46, 0.50, 0.57) * snowDrift * (0.94 + 0.12 * (convex - 0.5));
    outLitAlb = mix(outLitAlb, snowLit, snowMask);
    sheen = mix(sheen, max(sheen, 0.16 * slopeFlat), snowMask * 0.45);
  }
  if (rainWet > 0.001) {
    outLitAlb *= mix(1.0, mix(0.68, 0.54, paveAny), rainWet);
    sheen = max(sheen, rainWet * mix(0.22, 0.58, paveAny) * slopeFlat * (1.0 - forestMask));
  }
  // 호수·강 가장자리 젖은 물가 띠(lakeShoreWet)로 수면과 육지 경계를 부드럽게 이어줍니다.
  outLitAlb *= mix(1.0, 0.68, lakeShoreWet);
  sheen = max(sheen, lakeShoreWet * 0.25 * slopeFlat * uLookSheen);
  vec3 inlandWaterAlb = mix(vec3(0.024, 0.056, 0.058), vec3(0.010, 0.036, 0.054), smoothstep(0.35, 0.92, waterRawFlat));
  outLitAlb = mix(outLitAlb, inlandWaterAlb, waterMix);
  amb = mix(amb, 1.0, waterMix);
  sheen = mix(sheen, 0.0, waterMix);
  gl_FragColor = vec4(sqrt(clamp(outLitAlb, 0.0, 1.0)), litOut);
  pc_fragColor1 = lit2Encode(amb, sheen, fill, 1.0 - cloudT);
  vec4 distOut = terrainDistEncode(vSlantM / 1000.0);
  if (waterMix > 0.55 && slope < 0.13) distOut.b = 1.0;
  pc_fragColor2 = distOut;
  return;
#endif

  // ── 조도 × 알베도 ────────────────────────────────────────────────────────
  //
  // ⚠ 여기에 천공률(그 점이 보는 하늘의 몫)을 넣어 봤습니다. 물리로는 맞지만
  // 재 보니 **음영이 오히려 줄었습니다**(σ 1.192 → 0.618) — 급한 사면을
  // 밝게 하는 위의 암반 알베도와 정확히 반대로 작용해 서로를 지웁니다.
  // 근거 없이 남기지 않고 뺐습니다. 자세한 것은 tools/shader-preview/
  // build-relief.js 주석에 있습니다.
  // ⚠ **직달을 두 번 세고 있었습니다.** uSurfaceIrr 에는 이미 수평면이 받는
  // 직달 몫(beam·sin(고도)/π)이 들어 있는데, 거기에 uSunRadiance·ndl 을 또
  // 더했습니다. 그러면 사면의 향과 **무관한** 직달 받침이 깔려, 해를 등진
  // 면도 마주한 면과 같은 몫을 먼저 받습니다. 산에 입체감이 없던 두 원인
  // 가운데 하나가 이것입니다 (다른 하나는 직달 눈금 자체였습니다 —
  // atmosphere.ts 의 SOLAR_BEAM_SCALE 주석).
  //
  // 받침을 빼고 그 자리에 **제 각도의 몫**을 넣습니다. 평평하고 위를 보는
  // 면은 ndl = sin(고도) 라 값이 정확히 같고, 기울어진 곳만 달라집니다.
  float sunUp = max(0.0, sin(uSunAltRad));
  vec3 directFlat = (uSunRadiance * sunUp + uMoonRadiance * moonUp) / 3.14159265;
  vec3 skyIrr = max(vec3(0.0), uSurfaceIrr - directFlat) * ambTrapScale;
  vec3 directLit = (uSunRadiance * ndlScatSun + uMoonRadiance * ndlScatMoon) / 3.14159265;
  vec3 col = alb * (skyIrr + directLit);
  if (waterMix > 0.01) {
    vec3 wV = normalize(vViewDir);
    float fres = 0.02 + 0.98 * pow(1.0 - clamp(abs(wV.y), 0.0, 1.0), 5.0);
    vec3 wBody = vec3(0.012, 0.042, 0.056) * uSurfaceIrr;
    vec3 wRefl = uHazeRadiance * fres;
    col = mix(col, wBody + wRefl, waterMix);
  }

  // ── 달빛 반사광 (Moon Specular Sheen) ──────────────────────────────────
  // 달을 향한 사면 및 젖은 모래/암반/설원의 스펙큘러 하이라이트 (숲은 수관 흡수로 감쇠)
  if (moonUp > 0.0 && length(uMoonRadiance) > 1e-4) {
    vec3 V = -normalize(vViewDir);
    vec3 H = normalize(V + moon);
    float ndh = max(0.0, dot(n, H));
    float specPower = mix(16.0, 48.0, wet + 0.5 * rockNatMask + 0.35 * snowMask);
    float spec = pow(ndh, specPower) * (1.0 - moonShade) * cloudShadowAt(vGround);
    float f0 = mix(0.03, 0.15, wet) * (1.0 - forestMask * 0.88) + snowMask * 0.05;
    col += uMoonRadiance * spec * f0 * 1.5;
  }

  // ── 지역 빛지도 기반 야간 지형 스카이글로우 간접 반사 ──────────────────
  if (uCityTerrainGain > 1e-5) {
    float cSlope = 0.12 + 0.88 * max(0.0, dot(normalize(vec2(n.x, n.z) + vec2(1e-5)), normalize(uCityDirXZ + vec2(1e-5))));
    col += alb * vec3(1.00, 0.787, 0.573) * (uCityTerrainGain * cSlope * (0.40 + 0.60 * clamp(n.y, 0.0, 1.0)));
  }

  // ── 공기원근 ─────────────────────────────────────────────────────────────
  //
  // ⚠ 연무의 끝색은 **그 방향의 하늘**이어야 합니다. 예전에는 방위 여섯 곳의
  // 평균 한 값(uHazeRadiance)을 하늘 전체에 썼습니다. 그러면 새벽에 해 쪽
  // 산이 **반대쪽 하늘색**을 뒤집어씁니다 — 뒤의 하늘은 주황인데 산만
  // 푸르스름해지는 것이고, 실기에서 "앞산이 원인불명으로 파랗다"고 한
  // 자리가 그쪽이었습니다. 옛 능선 띠는 이미 방향별 하늘색(hazeAt)을
  // 쓰고 있었으니, 새 지형만 뒤처져 있었던 셈입니다.
  if (uAerial > 0.5) {
    vec3 T = atm_aerialTransmittance(vDistM / 1000.0, 0.0,
                                     uBeta, uAngstrom, uElevScale);
    vec3 haze = uHazeRadiance;
    if (uHazeDirectional > 0.5) {
      vec3 dir = normalize(vViewDir);
      vec3 L = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad),
                   -cos(uSunAltRad) * cos(uSunAzRad));
      float elevDeg = degrees(asin(clamp(dir.y, -1.0, 1.0)));
      float cosG = clamp(dot(dir, L), -1.0, 1.0);
      // 지평선 아래를 보는 화소도 있으므로 하늘 모형에는 0.5° 를 하한으로
      // 넣습니다 — 그 아래로는 하늘이 정의되지 않습니다.
      // 산 그림자 속 공기는 해에서 곧장 오는 단일산란을 못 받습니다(hazeLitWeight).
      haze = atm_skyRadianceLit(max(0.5, elevDeg), cosG, uSunAltDeg,
        max(0.001, uBeta), max(0.1, uAngstrom), max(0.1, uElevScale), max(50.0, uOzoneDU),
        hazeLitWeight(dir, vDistM));
      haze = max(haze, vec3(0.0));
    }
    // ⚠ (2026-10-02) 연무는 **하늘빛**이라 하늘과 같은 노출로 보여야 합니다. 예전에는 섞은 뒤 통째로
    //   지면 노출(uExposure)과 땅용 눈 순응(atm_groundEyeAdapt, 해 1° 에서 ×2.8)을 먹어, 해 쪽 먼 산이
    //   **제 뒤 하늘보다 밝게** 빛났습니다 — 후쿠이 2026-10-02 17:31, 능선 아래/위 밝기 비 1.0 대 사진 0.52~0.56.
    //   멀리 있는 산은 하늘에 잦아들 뿐 하늘보다 밝아질 수 없습니다. 물의 되비침(SeaPlane)이 같은 까닭으로
    //   이 배수를 미리 나누고 있습니다. 표면 몫(조도 × 알베도)은 예전 그대로 노출·순응을 받습니다.
    float hazeScale = uHazeSkyScale > 0.5 ? 1.0 / max(1e-4, uExposure * atm_groundEyeAdaptEff(uSunAltDeg)) : 1.0;
    if (uUseLutAerial > 0.5) {
      // LUT: 투과율·산란 비율(채널별)은 Bruneton, 끝색·노출은 위의 지면 하늘(haze). 날씨 연무 초과분은 옛 식 비율로 얹음.
      vec3 tL, fracL;
      vec3 dirL = normalize(vViewDir);
      vec3 sunL = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
      terrainAerialFetchW(dirL, vDistM * 0.001, sunL, max(0.001, uBeta), max(0.1, uAngstrom), max(0.1, uElevScale), tL, fracL);
      // A안: 끝색도 같은 LUT 하늘(해 고도별 환산 배율 곱). 0 이면 위의 지면 하늘(atm) 그대로.
      if (uLutSkyGain > 0.0) haze = max(terrainAerialSkyEnd(dirL, sunL) * uLutSkyGain, vec3(0.0));
      col = col * tL + haze * fracL * hazeScale;
    } else {
      col = col * T + haze * (1.0 - T) * hazeScale;
    }
  }

  gl_FragColor = vec4(atm_display_ground(col * uExposure, uSaturation, uSunAltDeg), 1.0);
  if (uDiagRaw > 0.5) gl_FragColor = vec4(1.0, 0.0, 1.0, 1.0);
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
${DEM_GLSL}
${demGlsl('demEye')}
${demGlsl('demFar')}
uniform float uObsElevM;
uniform float uEyeHeightM;
uniform float uSunAzRad;

float bakeGroundAtEye() {
  if (uDemEyeValid > 0.5) return demEye_elevationAt(vec2(0.0));
  return uDemValid > 0.5 ? dem_elevationAt(vec2(0.0)) : uObsElevM;
}

void main() {
  float eye = bakeGroundAtEye() + uEyeHeightM;
  vec2 sunH = vec2(sin(uSunAzRad), -cos(uSunAzRad));
  float bestTan = -1.0e9;
  float zc = -${SUN_SHADOW_RANGE_M.toFixed(1)};
  float dOcc = 0.0;
  float t = 20.0;
  for (int i = 0; i < 800; i++) {
    vec2 g = sunH * t;
    float inFine = uDemValid > 0.5 ? dem_inside(g) : 0.0;
    float inFar = uDemFarValid > 0.5 ? demFar_inside(g) : 0.0;
    if (inFine < 0.5 && inFar < 0.5) break;
    float h = inFine > 0.5 ? dem_elevationAt(g) : demFar_elevationDespiked(g);
    float z = h - eye - t * t / (2.0 * ${EARTH_RADIUS_EFFECTIVE_M_GLSL});
    if (z / t > bestTan) { bestTan = z / t; zc = z; dOcc = t; }
    t += clamp(t * 0.006, 20.0, 150.0);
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
${DEM_GLSL}
${demGlsl('demFar')}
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
  if (uSunAltRad < 0.08 && uMoonAltRad > 0.0 && length(uMoonRadiance) > 1e-4) {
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
${DEM_GLSL}
uniform sampler2D uBldHeightTex;
uniform float uBldHeightValid;
uniform float uBldHeightHalfM;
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

float bakeBldHorizon(vec2 uv0, vec2 g0, float hGround0, bool hasDem0, vec2 lightHoriz) {
  float invSpan = 1.0 / max(1.0, 2.0 * uBldHeightHalfM);
  float best = -0.05;
  for (int i = 0; i < 16; i++) {
    float u = (float(i) + 0.35) / 16.0;
    float t = 3.0 + 28.0 * u + 330.0 * u * u;
    vec2 uv = uv0 + lightHoriz * (t * invSpan);
    if (uv.x <= 0.002 || uv.x >= 0.998 || uv.y <= 0.002 || uv.y >= 0.998) continue;
    vec4 tx = texture2D(uBldHeightTex, uv);
    float bh = (tx.r + tx.g) * 255.0 + tx.b;
    if (bh > 1.0) {
      vec2 g = g0 + lightHoriz * t;
      float dh = (hasDem0 && dem_inside(g) > 0.5) ? (dem_elevationAt(g) - hGround0) : 0.0;
      best = max(best, atan(bh + dh, t));
    }
  }
  return best;
}

void main() {
  if (uShadow < 0.5 || uBldHeightValid < 0.5) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec2 p0 = (vUv * 2.0 - 1.0) * uBldHeightHalfM;
  vec2 g0 = p0 - uBldEyeOffset;
  bool hasDem0 = uDemValid > 0.5 && dem_inside(g0) > 0.5;
  float hGround0 = hasDem0 ? dem_elevationAt(g0) : 0.0;

  float hzSun = -0.05;
  if (uSunAltRad > -0.02) {
    vec2 sunDir2D = vec2(sin(uSunAzRad), -cos(uSunAzRad));
    hzSun = bakeBldHorizon(vUv, g0, hGround0, hasDem0, sunDir2D);
  }
  float hzMoon = -0.05;
  if (uSunAltRad < 0.08 && uMoonAltRad > 0.002 && length(uMoonRadiance) > 1e-4) {
    vec2 moonDir2D = vec2(sin(uMoonAzRad), -cos(uMoonAzRad));
    hzMoon = bakeBldHorizon(vUv, g0, hGround0, hasDem0, moonDir2D);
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
${DEM_GLSL}
${TERRAIN_NOISE_GLSL}
uniform sampler2D uAmbTex;
uniform float uAmbValid;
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
    vec4 ambSample = texture2D(uAmbTex, vUv);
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
    float shadowDirectVis = smoothstep(0.06, 0.85, clamp(1.0 - uOvercast, 0.0, 1.0));
    float sunShadowFade = smoothstep(-0.02, 0.015, uSunAltRad);
    if (uBakedShadeValid > 0.5 && shadowDirectVis > 0.001 && sunShadowFade > 0.001) {
      vec4 bHz = texture2D(uBakedShadeTex, vUv);
      float hzSun = -0.10 + (bHz.r + bHz.g) * 0.60;
      shade = smoothstep(uSunAltRad - 0.00463, uSunAltRad + 0.00463, hzSun) * sunShadowFade * shadowDirectVis;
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
${DEM_GLSL}
${demGlsl('demFar')}
uniform sampler2D uAmbTex;
uniform float uAmbValid;

bool isSeaPoint(vec2 g) {
  bool seaZone =
      uDemFarSeaValid > 0.5 ? (demFar_seaAt(g) > 0.5)
    : uDemSeaValid > 0.5    ? (dem_seaAt(g) > 0.5)
    :                         false;
  if (!seaZone) return false;
  float h = dem_inside(g) > 0.5 ? dem_elevationAt(g)
          : (uDemFarValid > 0.5 ? demFar_elevationAt(g) : 10.0);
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
    vec4 ambSample = texture2D(uAmbTex, vUv);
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
 * §129 볼륨 하늘에서 지형 빛 판이 쓰는 알베도(선형). takram 의 물리 조명(해·하늘 조도 × 같은 노출 · ACES)을 받으므로
 * 이전 대기 모형의 표시 곡선에 맞춘 값(흙 0.22, 0.17, 0.13)이 아니라 실제 땅의 가시광 알베도여야 합니다 —
 * tools/genus-ruler/genus/RULER-terrain-lit.md(Commons 사진 260장의 땅/하늘 밝기·색) 2회차 A4 — 두 낮 장면 땅/하늘 0.52·0.32
 * (사진 사분위 0.10~0.53), G/R 1.06, B/R 0.74. 이전 값은 낮 땅이 하늘의 1.8배로 마른 흙처럼 빛났습니다. 하네스가 고르려고 바꿀 수 있게 객체로 둡니다.
 */
