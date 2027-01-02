/** FIELD_FRAG 조각 1/4 — 이어 붙이면 원래 문자열(줄 단위 경계). 조립은 원본 파일. */
import { demGlsl } from '../../utils/terrain/demTiles';
import { ATMOSPHERE_GLSL, GROUND_DISPLAY_GLSL } from '../../utils/weather/atmosphere';
import { CLOUD_SHADOW_GLSL } from '../../utils/weather/cloudShadowMap';
import { TERRAIN_DIST_GLSL } from './SceneComposer';
import { LIT2_ENCODE_GLSL } from './terrainLook'; import { NEAR_GROUND_READ_GLSL } from './nearDetailGlsl'; import { NATURE_READ_GLSL } from './natureGlsl';
import { TERRAIN_NOISE_GLSL } from './groundProjection';
import { TERRAIN_CANOPY_GLSL } from './terrainCanopyGlsl';
import { LIGHT_HAZE_FRAG_GLSL } from './lightHazeGlsl';
import { GROUND_AERIAL_LUT_GLSL } from '../atmosphere/brunetonAerialGlsl';
import { SUN_SHADOW_RANGE_M, TERRAIN_HORIZON_GLSL, WATER_HI_CUT_GLSL } from './TerrainFieldFragCommon';
import { AMB_TILE_GLSL } from './terrainAmbient';
import { TERRAIN_SKY_DIR_GLSL } from './terrainSkyDir';
import { ROAD_FRAG_GLSL } from './roadSurfaceGlsl';
import { PIT_GLSL, PIT_VEC4S } from '../../utils/buildings/roadPits';
import { PIPELINE_THRESHOLDS } from '../volumetric/pipelineThresholds';

const LOD = PIPELINE_THRESHOLDS.lod;
const DETAIL_IN = LOD.detailFadeM[0].toFixed(1);
const DETAIL_END = LOD.detailFadeM[1].toFixed(1);
const FAR_BLD_IN0 = LOD.farCityBuildingFadeInM[0].toFixed(1);
export const FIELD_FRAG_1 = /* glsl */ `
precision highp float;
#if defined(WEB_LIGHT_VERT) && !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LIT_OUT) && !defined(TERRAIN_LAMP_OUT)
#define TERRAIN_MAIN_LITE 1
#endif
const float SUN_RADIUS_RAD = 0.00463;   // 해 원반 각반경 0.265° — 아래 산 그림자의 반그림자와 같은 값
#if !defined(TERRAIN_LIT_OUT) && !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_MAIN_LITE)
${ATMOSPHERE_GLSL}
#endif
#if !defined(TERRAIN_LIT_OUT) && !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
${GROUND_DISPLAY_GLSL}
#endif
#if defined(TERRAIN_DIST_OUT) || defined(TERRAIN_LAMP_OUT) || defined(TERRAIN_MAIN_LITE)
${demGlsl('dem', { bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demFar', { seaOnly: true })}
#else
${demGlsl('dem', { despike: false, extended: false })}
${demGlsl('demFar', { bicubic: false, despike: false, shore: false, extended: false })}
#endif
#if !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
${CLOUD_SHADOW_GLSL}
#endif
#if !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_MAIN_LITE)
${TERRAIN_NOISE_GLSL}
#endif
#if !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
${TERRAIN_CANOPY_GLSL}
#endif
#ifdef TERRAIN_LAMP_OUT
${LIGHT_HAZE_FRAG_GLSL}
#endif
#if !defined(TERRAIN_LIT_OUT) && !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
// §대기통합2 — 하늘·구름과 같은 Bruneton LUT 로 공기원근(uUseLutAerial=1 일 때만 읽음)
${GROUND_AERIAL_LUT_GLSL}   // 구운 표 하나(지형은 샘플러 16/16) — terrainAerialLut.ts
#endif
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
#if !defined(TERRAIN_LIT_OUT) && !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
uniform sampler2D uSunShadowTex; // 해 방위의 지평선 능선(꼭대기 높이·거리) — bakeSunShadow 가 굽습니다
#endif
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
#if !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
// §157 볼륨 하늘 경로의 땅 보임새(terrainLook.ts) — 지형 빛 판의 둘째 출력에만 쓰입니다.
uniform sampler2D uAmbTex;    // terrainAmbient.ts 가 DEM 에서 구운 하늘 보임(R)·볼록도(G)·기울기(B,A) — dem_uv 좌표
uniform float uAmbValid;
${AMB_TILE_GLSL}${TERRAIN_SKY_DIR_GLSL}
uniform sampler2D uBakedShadeTex; // TERRAIN_SHADE_BAKE_FRAG 가 구운 해(R)·달(G) 산 그림자 — dem_uv 좌표
uniform float uBakedShadeValid;
uniform float uLookAo;
uniform float uLookHemi;
uniform float uLookAmbGain;
uniform float uLookFill;
uniform float uLookSheen;
uniform float uLookMottle;
uniform float uLookMicro;
uniform float uLookStylized;
#endif
uniform sampler2D uUrbanTex;
uniform float uUrbanValid;
uniform float uMvtWaterValid;
uniform float uUrbanHalfM;
// 가로등 빛 패스(TERRAIN_LAMP_OUT)도 숲을 가리려고 읽으므로 패스 조건 밖에 선언합니다. 안 쓰는 패스에서는 컴파일러가 버립니다.
uniform sampler2D uLandcoverTex;   // R: 숲, G: 초원/공원, B: 논밭, A: 모래/해변
uniform float uLandcoverValid;
uniform vec2  uUrbanEyeOffset;
uniform vec2  uNoiseEyeOffset;
${WATER_HI_CUT_GLSL}${NATURE_READ_GLSL}#if !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_MAIN_LITE)
uniform vec4 uPits[${PIT_VEC4S}];
uniform float uPitReach;
${PIT_GLSL}
// 포장 지도(R 시멘트, G 아스팔트, B 고해상도 물)를 읽습니다. 범위 밖과 가장자리는 0 으로 줄입니다.
${NEAR_GROUND_READ_GLSL}
${ROAD_FRAG_GLSL}
vec2 paveRaw(vec2 g) {
  // (켜짐 값 없이 읽습니다. 지도가 없을 때 묶인 빈 텍스처는 0 입니다.)
  vec2 pUv = (g + uUrbanEyeOffset + uPaveHalfM) / max(1.0, 2.0 * uPaveHalfM);
  if (pUv.x <= 0.0 || pUv.x >= 1.0 || pUv.y <= 0.0 || pUv.y >= 1.0) return vec2(0.0);
  float edge = 1.0 - smoothstep(0.85, 0.99, max(abs(pUv.x * 2.0 - 1.0), abs(pUv.y * 2.0 - 1.0)));
#ifdef NEAR_DETAIL
  pUv = ND_PAVE_V(pUv);
#endif
  return texture2D(uPaveTex, pUv).rg * edge;
}
// 2026-11-18 가로등 빛 웅덩이(포장 텍스처 A — R 시멘트, G 아스팔트, B 고해상도 물). 0..1.
float paveLamp(vec2 g) {
  if (uPaveValid < 0.5) return 0.0;
  vec2 pUv = (g + uUrbanEyeOffset + uPaveHalfM) / max(1.0, 2.0 * uPaveHalfM);
  if (pUv.x <= 0.0 || pUv.x >= 1.0 || pUv.y <= 0.0 || pUv.y >= 1.0) return 0.0;
#ifdef NEAR_DETAIL
  pUv = ND_PAVE_V(pUv);
#endif
  return texture2D(uPaveTex, pUv).a;
}
uniform float uLampGlow;
uniform vec3  uLampColor;
vec2 waterHiSample(vec2 g) {
  if (uPaveValid < 0.5) return vec2(0.0);
  vec2 pUv = (g + uUrbanEyeOffset + uPaveHalfM) / max(1.0, 2.0 * uPaveHalfM);
  if (pUv.x <= 0.0 || pUv.x >= 1.0 || pUv.y <= 0.0 || pUv.y >= 1.0) return vec2(0.0);
  float edge = 1.0 - smoothstep(0.85, 0.99, max(abs(pUv.x * 2.0 - 1.0), abs(pUv.y * 2.0 - 1.0)));
#ifdef NEAR_DETAIL
  pUv = ND_PAVE_V(pUv);
#endif
  return vec2(texture2D(uPaveTex, pUv).b, edge);
}
#endif
uniform float uFarUrban;
uniform float uCityTerrainGain;
uniform vec2  uCityDirXZ;
uniform sampler2D uCityPatchTex;   // 아래 tf_cityLight 가 읽으므로 모든 변형에 선언(안 쓰는 변형에서는 컴파일러가 버림)
uniform float uCityPatchValid;
uniform float uCityPatchHalfM;
uniform float uCityPatchScale;   // 옛 지도(건물 벽 · 노출 · 하늘빛)와 눈금 맞춤
// 땅이 받는 도시 불빛: 위성 불빛 × 그 안의 몫(cityStructure.ts)
float tf_cityLight(vec2 uv) { vec2 t = texture2D(uCityPatchTex, uv).rg; return t.r * t.g * 3.75 * uCityPatchScale; }
uniform float uCityTimeScale;
#if !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
uniform sampler2D uBldShadeTex;
uniform float uBldShadeValid;
uniform float uBldHeightValid;
uniform float uBldHeightHalfM;
uniform vec2  uBldEyeOffset;
#endif
uniform float uSnowCover;
uniform float uFlatGround;   // 1 = 십자 점묘 얼룩 없이 매끈한 땅(땅 알갱이 켬·도트 모드) — 건물 uFlatFacade 와 같은 조건
uniform float uGroundGrain;
uniform float uGroundGrainCell;
uniform float uSnowLineM;
uniform float uSnowBeltM;
uniform float uSnowLatSign;
#if !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
uniform sampler2D uSurfaceWeatherTex;
uniform float uSurfaceWeatherValid;
#endif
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
varying float vSeaDeep;
// 빛 웅덩이는 위에서 본 지도라 벽(도로 옆 둑 · 옹벽)에서는 같은 자리 값이 세로로 늘어집니다. 벽이면 0, 바닥이면 1.
float lampFlat() {
  vec3 a = vec3(dFdx(vGround), dFdx(vElevM)), b = vec3(dFdy(vGround), dFdy(vElevM));
  vec3 c = cross(a, b);
  return smoothstep(0.35, 0.75, abs(c.z) / max(length(c), 1e-9));
}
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
#if !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
${TERRAIN_HORIZON_GLSL}
#endif

#if !defined(TERRAIN_LIT_OUT) && !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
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

const float HAZE_OCC_RELIEF_M = 150.0;   // 지형 가림막 꼭대기의 표적 위 높이 — 굽힌 지평선 지도엔 각만 있어 대표 기복으로 거리를 잡음
const float HAZE_OCC_BLD_M = 20.0;       // 건물이 드리운 그림자: 대표 건물 높이
float hazeTgtOccVis(float dh, float te, float cosDphi, float hz, float hc) {
  if (hz <= uSunAltRad - SUN_RADIUS_RAD) return 1.0;   // 표적이 해를 봄 — 그 쪽 가림막 없음
  float lc = hc / max(tan(hz), 0.004);                  // 표적 → 꼭대기 수평 거리(해 방위)
  float run = lc + dh * cosDphi;                        // 점 P → 꼭대기(P 는 표적에서 눈 쪽으로 dh)
  if (run <= 1.0) return 1.0;                           // 꼭대기 너머(해 쪽) 공기
  return sunDiscAbove(atan(hc + dh * te, run) - uSunAltRad);
}
vec3 hazeLitWeight(vec3 dir, float distM, vec4 tgt) {
  if (uHazeShadow < 0.5) return vec3(1.0);
  bool eyeOn = uSunShadowValid > 0.5;
  bool tgtOn = tgt.y > 0.001 || tgt.w > 0.001;
  if (!eyeOn && !tgtOn) return vec3(1.0);
  float hl = length(dir.xz);
  if (hl < 1e-4) return vec3(1.0);
  vec2 sunH = vec2(sin(uSunAzRad), -cos(uSunAzRad));
  float cosDphi = dot(dir.xz / hl, sunH);
  float te = dir.y / hl;
  vec2 zd = eyeOn ? sunRidgeZD() : vec2(0.0, -1.0);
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
    if (eyeOn && u < zd.y) {
      float crest = atan(zd.x - sM * te, max(1.0, zd.y - u));
      f = sunDiscAbove(crest - uSunAltRad);
    }
    if (tgtOn) {
      float dh = max(0.0, distM - sM) * hl;
      f *= mix(1.0, hazeTgtOccVis(dh, te, cosDphi, tgt.x, HAZE_OCC_RELIEF_M), tgt.y)
         * mix(1.0, hazeTgtOccVis(dh, te, cosDphi, tgt.z, HAZE_OCC_BLD_M), tgt.w);
    }
    w += f;
  }
  return vec3(w / 8.0);
}
#endif

#if !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_LAMP_OUT) && !defined(TERRAIN_MAIN_LITE)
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

/** 하늘/구름(SceneComposerShaders)과 동일한 비주기 Interleaved Gradient Noise 디더. */
float tf_ditherNoise(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

/** 넓은 블러 대신 화면 픽셀 디더로 경계를 흩어 줌·근접에서도 깨지지 않는 지형 경계 컷. */
float tf_ditherCut(float mask, float dither, float lo, float hi) {
  float t = clamp((mask - lo) / max(hi - lo, 1e-4), 0.0, 1.0);
  return step(dither, t);
}

/** 연속 음영을 N단 계조 + 화면 공간 디더 그라데이션으로 변환 (젤다식 단색 음영 지터링). */
float tf_celDither(float v, float bands, float dither, float softWidth) {
  float scaled = clamp(v, 0.0, 1.0) * bands;
  float lo = floor(scaled);
  float f = fract(scaled);
  float stepUp = step(dither, smoothstep(0.5 - softWidth, 0.5 + softWidth, f));
  return clamp((lo + stepUp) / bands, 0.0, 1.0);
}
#endif

void main() {
#ifdef TERRAIN_LAMP_OUT
  // 근거리(~1.58km) 가로등 빛 웅덩이 + 중·원거리(1.4~55km) 빛지도 기반 고밀도 도시 빛알갱이
  {
    vec2 gdxFar = dFdx(vGround);
    vec2 gdyFar = dFdy(vGround);
    vec2 dgx = clamp(gdxFar, vec2(-8.0), vec2(8.0));
    vec2 dgy = clamp(gdyFar, vec2(-8.0), vec2(8.0));
    float flatPool = lampFlat();
    if (uLampGlow < 0.001) discard;

    vec3 nearCol = vec3(0.0);
    if (vDistM <= ${DETAIL_END}) {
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
      float pool = paveLamp(gSample) * flatPool;
      if (pool >= 0.004) {
        LightHazeAtten hzNear = lh_eval(vDistM * 0.001, 1.25, uBeta, uFogExtKm, uAngstrom, uElevScale);
        if (hzNear.alive > 0.001) {
          float fade = 1.0 - smoothstep(${DETAIL_IN}, ${DETAIL_END}, vDistM);
          float nearDistGain = lh_distFalloff(vDistM);
          nearCol = uLampColor * ((pool * pool) * hzNear.Tdirect + pool * 0.28 * hzNear.Tscatter) * uLampGlow * nearDistGain * fade * poolGrainMod;
        }
      }
    }

    // 중·원거리(3.8~55km): uCityPatchTex 빛지도 기반 고밀도 도시 빛알갱이
    if (vDistM < ${FAR_BLD_IN0} || uCityPatchValid < 0.5) {
      if (dot(nearCol, vec3(1.0)) <= 0.0001) discard;
      gl_FragColor = vec4(nearCol, 1.0);
      return;
    }
    float seaFarL = demFar_seaAt(vGround);
    float seaNearL = dem_seaAt(vGround);
    bool isSeaFar = (uDemFarSeaValid > 0.5 ? seaFarL : (uDemSeaValid > 0.5 ? seaNearL : 1.0)) > 0.5;
    if (uDemValid > 0.5 && isSeaFar && vElevM <= 0.4) {
      if (dot(nearCol, vec3(1.0)) <= 0.0001) discard;
      gl_FragColor = vec4(nearCol, 1.0);
      return;
    }

    vec2 cUv = vec2(vGround.x, -vGround.y) / max(1.0, 2.0 * uCityPatchHalfM) + 0.5;
    if (cUv.x <= 0.005 || cUv.x >= 0.995 || cUv.y <= 0.005 || cUv.y >= 0.995) {
      if (dot(nearCol, vec3(1.0)) <= 0.0001) discard;
      gl_FragColor = vec4(nearCol, 1.0);
      return;
    }
    // R 위성 불빛, G 그 안의 몫(도심 ↑ · 주택가 ↓), B 간선도로 빛줄기 (cityStructure.ts)
    vec3 cityTx = texture2D(uCityPatchTex, cUv).rgb;
    float cityR = cityTx.r * 1.25;
    float roadL = cityTx.b * smoothstep(0.02, 0.30, cityR);
    float cityL = cityR * cityTx.g * 3.0;
    if (cityL < 0.014) {
      if (dot(nearCol, vec3(1.0)) <= 0.0001) discard;
      gl_FragColor = vec4(nearCol, 1.0);
      return;
    }

    // 급경사 산 사면·고산 봉우리·산림(uLandcoverTex.r)은 어둡게 비워두고 평지·분지·도시에 빛알갱이를 집중 배치
    vec3 nF = normalize(vNormal);
    float nyF = max(nF.y, 1e-3);
    float slopeF = sqrt(max(0.0, 1.0 - nyF * nyF)) / nyF;
    float flatMask = (1.0 - smoothstep(0.08, 0.20, slopeF)) * (1.0 - smoothstep(180.0, 480.0, vElevM) * 0.90);
    if (uLandcoverValid > 0.5) {
      vec2 lcUv = (vGround + uUrbanEyeOffset + uUrbanHalfM) / max(1.0, 2.0 * uUrbanHalfM);
      if (lcUv.x > 0.02 && lcUv.x < 0.98 && lcUv.y > 0.02 && lcUv.y < 0.98) {
        float lcForest = texture2D(uLandcoverTex, lcUv).r;
        flatMask *= 1.0 - smoothstep(0.15, 0.55, lcForest);
      }
    }
    if (flatMask <= 0.01) {
      if (dot(nearCol, vec3(1.0)) <= 0.0001) discard;
      gl_FragColor = vec4(nearCol, 1.0);
      return;
    }

    LightHazeAtten hz = lh_eval(vDistM * 0.001, 1.25, uBeta, uFogExtKm, uAngstrom, uElevScale);
    if (hz.alive <= 0.001) {
      if (dot(nearCol, vec3(1.0)) <= 0.0001) discard;
      gl_FragColor = vec4(nearCol, 1.0);
      return;
    }

    // 스침각 비등방(pxV >> pxH) 보정 + 회전·도메인 워프 연속 2옥타브 LOD:
    // 축 정렬 격자와 깊이 방향 압축으로 원거리 빛이 지평선 평행 가로줄로 정렬되는 현상을 차단합니다.
    float pxH = max(1.0, length(gdxFar));
    float pxV = max(1.0, length(gdyFar));
    float aniso = clamp(pxV / pxH, 1.0, 24.0);
    float pixEff = sqrt(pxH * min(pxV, pxH * 4.0));

    vec2 wG = vGround + uNoiseEyeOffset;
    float warpScale = mix(40.0, 240.0, smoothstep(1400.0, 14000.0, vDistM));
    vec2 warp = (vec2(
      tn_noise(wG / 1150.0 + vec2(4.7, 9.2)),
      tn_noise(wG / 1150.0 + vec2(27.3, 15.8))
    ) - 0.5) * warpScale;
    vec2 wCity = wG + warp;

    float lodJitter = (tn_noise(wG / 2200.0 + vec2(11.4, 5.9)) - 0.5) * 0.45;
    float lodC = clamp(log2(max(18.0, pixEff * 1.45)) + lodJitter, 4.2, 8.8);
    float lodLo = floor(lodC);
    float lodFr = fract(lodC);
    float cell0 = exp2(lodLo);
    float cell1 = cell0 * 2.0;

    // 두 레이어 모두 비축정렬 각도(30°·72°)로 회전 + 시선 방사/접선 비등방 점 반경
    const mat2 ROT_L0 = mat2(0.866025, -0.5, 0.5, 0.866025);
    const mat2 ROT_L1 = mat2(0.309017, 0.951057, -0.951057, 0.309017);
    vec2 rHat = vGround / max(vDistM, 1.0);
    vec2 tHat = vec2(-rHat.y, rHat.x);
    float radAniso = clamp(sqrt(aniso), 1.0, 3.0);

    // Layer 0 (30° 회전 주 도시 알갱이)
    vec2 p0 = (ROT_L0 * wCity) / cell0;
    vec2 id0 = floor(p0);
    vec2 fr0 = fract(p0);
    vec2 h0 = tn_hash2(id0);
    float r0 = tn_hash(id0 + vec2(37.1, 17.9));
    float t0 = tn_hash(id0 + vec2(91.3, 53.7));
    vec2 pt0 = 0.16 + 0.68 * h0;
    vec2 dCell0 = fr0 - pt0;
    float uT0 = dot(dCell0, ROT_L0 * tHat) / 0.20;
    float uR0 = dot(dCell0, ROT_L0 * rHat) / (0.20 * radAniso);
    float d0Sq = uT0 * uT0 + uR0 * uR0;
    float prob0 = 1.0 - exp(-0.9 * cityL - 0.9 * roadL);
    float on0 = step(r0, prob0);
    float core0 = exp(-d0Sq * mix(9.5, 3.0, hz.hazeAmt)) * on0 * (0.55 + 0.65 * h0.x);
    float halo0 = exp(-d0Sq * mix(2.1, 0.95, hz.hazeAmt)) * on0 * 0.40;

    // Layer 1 (72° 회전 2차 성단·간선 알갱이)
    vec2 p1 = (ROT_L1 * wCity) / cell1 + vec2(19.7, 43.1);
    vec2 id1 = floor(p1);
    vec2 fr1 = fract(p1);
    vec2 h1 = tn_hash2(id1 + vec2(11.3, 29.7));
    float r1 = tn_hash(id1 + vec2(61.9, 83.1));
    float t1 = tn_hash(id1 + vec2(13.7, 71.3));
    vec2 pt1 = 0.16 + 0.68 * h1;
    vec2 dCell1 = fr1 - pt1;
    float uT1 = dot(dCell1, ROT_L1 * tHat) / 0.22;
    float uR1 = dot(dCell1, ROT_L1 * rHat) / (0.22 * radAniso);
    float d1Sq = uT1 * uT1 + uR1 * uR1;
    float prob1 = 1.0 - exp(-0.75 * cityL - 0.9 * roadL);
    float on1 = step(r1, prob1);
    float core1 = exp(-d1Sq * mix(8.6, 2.7, hz.hazeAmt)) * on1 * (0.65 + 0.65 * h1.y);
    float halo1 = exp(-d1Sq * mix(1.9, 0.90, hz.hazeAmt)) * on1 * 0.45;

    // 완전 연속 크로스페이드(정수 경계 튐 제거) + 극단적 스침각에서 개별 점 에너지를 유기적 빛 웅덩이로 전환
    float w0 = 1.0 - lodFr;
    float w1 = lodFr;
    float sparkleVis = 1.0 / (1.0 + max(0.0, aniso - 2.5) * 0.14);
    float core = (core0 * w0 + core1 * w1) * 1.35 * sparkleVis;
    float halo = (halo0 * w0 + halo1 * w1) * 1.30 * mix(0.45, 1.0, sparkleVis);

    // 도심 밀집 구역의 2옥타브 유기적 바닥 빛 웅덩이 (원거리 성단 결 유지)
    float bedN0 = tn_noise((ROT_L0 * wCity) / 560.0 + vec2(3.1, 7.4));
    float bedN1 = tn_noise((ROT_L1 * wCity) / 1450.0 + vec2(17.2, 23.6));
    float bedNoise = 0.45 + 0.55 * bedN0 + 0.35 * bedN1;
    float anisoGlow = mix(1.0, 1.0 + 1.35 * hz.hazeAmt, 1.0 - sparkleVis);
    float softBed = (pow(cityL, 1.05) * 0.030 + roadL * 0.055) * bedNoise * anisoGlow * mix(0.38, 1.0, hz.hazeAmt);

    float tone = mix(t0, t1, step(core0 * w0, core1 * w1));
    vec3 grainTint = lh_lightTint(tone);
    vec3 bedTint = mix(vec3(1.00, 0.72, 0.40), vec3(1.00, 0.84, 0.58), bedN1);

    vec3 sparkCol = grainTint * (
      (core * mix(1.0, 0.52, hz.hazeAmt) + halo * 0.55) * hz.Tdirect
      + (halo * 0.65 + core * 0.25) * hz.Tscatter
    );
    vec3 bedCol = bedTint * softBed * (0.45 * hz.Tdirect + 0.85 * hz.Tscatter);
    if (dot(sparkCol + bedCol, vec3(1.0)) <= 0.0008) {
      if (dot(nearCol, vec3(1.0)) <= 0.0001) discard;
      gl_FragColor = vec4(nearCol, 1.0);
      return;
    }

    float midGain = mix(0.68, 1.0, smoothstep(${FAR_BLD_IN0}, 5500.0, vDistM));
    float farFade = smoothstep(${FAR_BLD_IN0}, ${(LOD.farCityBuildingFadeInM[1] + 2100).toFixed(1)}, vDistM) * midGain * (1.0 - smoothstep(49000.0, 55000.0, vDistM));
    float distGain = lh_distFalloff(vDistM);
    float cityLightsOn = step(0.0001, uLampGlow);
    float ct = clamp((6.0 - uSunAltDeg) / 10.0, 0.0, 1.0);
    float cityNight = smoothstep(0.0, 1.0, ct) * (0.65 + 0.35 * uCityTimeScale) * cityLightsOn;
    float gLum = 1.0;
    if (uGroundGrain > 0.5) {
      float cs = max(1.0, uGroundGrainCell);
      gLum = clamp(1.0 + (tn_hash(floor(gl_FragCoord.xy / cs) + vec2(17.3, 41.9)) - 0.5) * 0.16, 0.90, 1.10);
    }
    // 점 개수(위 확률)와 밝기를 합치면 실제 복사량에 거의 비례: 도심은 촘촘하고 밝게, 주택가는 성기고 어둡게
    float cityScale = clamp(sqrt(cityL + 0.6 * roadL), 0.05, 1.7);
    float baseIntensity = cityScale * farFade * distGain * flatMask * cityNight * gLum;
    vec3 outCol = nearCol + (sparkCol * lh_toneLuminance(tone) + bedCol * 1.74) * baseIntensity;
    if (dot(outCol, vec3(1.0)) <= 0.0001) discard;
    gl_FragColor = vec4(outCol, 1.0);
    return;
  }
#else
  // 화면 화소 발자국(m): 2x2 쿼드 미분이 discard 경계에서 깨지지 않게 먼저 잽니다. 발밑(3mm)까지 풀리도록 하한을 낮춤.
  // ⚠ 두 경로 모두에서 선언합니다 — 포장 경계 샤프닝(pvSharp)이 원래 경로에서도 씁니다(볼륨 전용으로 두면 원래 경로 셰이더가 컴파일되지 않음).
#if !defined(TERRAIN_DIST_OUT) && !defined(TERRAIN_MAIN_LITE)
  float pixG = max(0.003, 0.5 * length(fwidth(vGround)));
  vec2 wGround = vGround + uNoiseEyeOffset;
#endif
  // 광역 외해 연결 마스크가 있으면 바다와 단절된 내륙 0m 이하 저지대는 잘라내지 않고 육지로 남깁니다.
  float seaFarZ = demFar_seaAt(vGround);
  float seaNearZ = dem_seaAt(vGround);
  bool isSeaZone = (uDemFarSeaValid > 0.5 ? seaFarZ : (uDemSeaValid > 0.5 ? seaNearZ : 1.0)) > 0.5;
  float mvtWaterHere = -1.0;
  float mvtUrbanHere = 0.0;
  if (uMvtWaterValid > 0.5 && vSeaDeep < 0.5) {
    vec2 wUv = (vGround + uUrbanEyeOffset + uUrbanHalfM) / max(1.0, 2.0 * uUrbanHalfM);
    if (wUv.x > 0.02 && wUv.x < 0.98 && wUv.y > 0.02 && wUv.y < 0.98) {
      float wEdge = 1.0 - smoothstep(0.82, 0.96, max(abs(wUv.x * 2.0 - 1.0), abs(wUv.y * 2.0 - 1.0)));
      vec4 uSample = texture2D(uUrbanTex, wUv);
      mvtWaterHere = uSample.g;
      mvtUrbanHere = uSample.r * wEdge;
    }
    vec2 wHiCut = waterHiCut(vGround);
    if (wHiCut.y > 0.001) {
      mvtWaterHere = mvtWaterHere >= 0.0 ? mix(mvtWaterHere, wHiCut.x, wHiCut.y) : wHiCut.x;
    }
  }
  // 광역 마스크가 못 푸는 좁은 내항: 지도의 물이고 땅 다듬기가 바다로 적은 칸이면 바다입니다(해수면 아래 평지의 수로는 빠짐).
  if (mvtWaterHere >= 0.5 && vElevM <= 0.0 && dem_seaFlag(vGround) > 0.5) isSeaZone = true;
  // 바다 폴리곤이 빠진 MVT 타일이 만/연안 0m 해역을 가짜 육지로 뒤덮지 않도록, 실제 도시·건물·공항 육지 근거(mvtUrbanHere)와 고도 하한을 함께 확인합니다.
  // waterHi 는 0.5 가 정확한 벡터 해안선(±2.75 px SDF)이므로 0.50 에서 육지 경계를 자릅니다.
  // 바다면은 화소 고도로 이 자리를 비우므로(SeaPlaneShaders) 여기서도 화소 고도까지 봅니다 — 성긴 정점이 바다 쪽으로 처진 안벽에서 둘 다 버려 검은 점이 남지 않게.
  bool mvtDryLand = mvtWaterHere >= 0.0 && mvtWaterHere < 0.50 && mvtUrbanHere >= 0.45 && (vElevM >= -0.5 || (dem_inside(vGround) > 0.5 && dem_elevationAt(vGround) >= -0.5));
  if (uDemValid > 0.5 && isSeaZone && !mvtDryLand && vElevM <= 0.0) discard;
#ifdef TERRAIN_DIST_OUT
  // §117 지형 거리 판 — 색 대신 눈에서 이 점까지 거리(km)를 적습니다.
  gl_FragColor = terrainDistEncode(vSlantM / 1000.0);
  return;
#elif defined(TERRAIN_MAIN_LITE)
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
  return;
#else
#ifndef TERRAIN_LIT_OUT
  if (uDepthOnly > 0.5) {
    gl_FragColor = vec4(0.0);
    return;
  }
#endif
  float elevF = vElevM;   // 물가 근처의 칠에 쓰는 고도
  if (uShoreMode > 0.5 && uDemValid > 0.5 && uDemDespike < 0.5 && vElevM < 12.0 && dem_inside(vGround) > 0.5) {
    float hbS; vec2 grS;
    elevF = dem_shoreField(vGround, hbS, grS);
  }
`;
