/**
 * terrainCanopyShellGlsl.ts — 근·중거리 산림(55 m ~ 5.6 km) 3겹 인스턴스 캐노피 쉘(Volumetric Canopy Shell) GLSL 셰이더.
 *
 * 지형 높이장 위에 3개 높이 층(layerT = 0.33, 0.67, 1.00)을 InstancedMesh로 겹쳐 띄우고,
 * 각 층의 수관 돔(tc_crownLayer) + 잎사귀 클러스터를 알파 테스트(discard)로 깎아
 * 산 능선과 사면에 진짜 3D 숲 두께·입체 수관 실루엣·층간 자기 음영(AO)을 만듭니다.
 *
 * - 도시·도로·수역·해변·급경사 절벽·고산 수목한계선 위에서는 정점 리프트와 프래그먼트 마스크를
 *   동시에 차단해 떠 있는 조각이 생기지 않게 합니다.
 * - 프래그먼트 샘플러는 7개만 사용해 WebGL2 16-샘플러 한도 내에서 가볍게 동작합니다.
 */
import { demGlsl } from '../../utils/terrain/demTiles';
import { CLOUD_SHADOW_GLSL } from '../../utils/weather/cloudShadowMap';
import { TERRAIN_DIST_GLSL } from './SceneComposer';
import { LIT2_ENCODE_GLSL } from './terrainLook';
import { NEAR_GROUND_READ_GLSL } from './nearDetailGlsl';
import { NATURE_READ_GLSL } from './natureGlsl';
import { EARTH_RADIUS_EFFECTIVE_M_GLSL, GROUND_PROJECT_GLSL, TERRAIN_NOISE_GLSL } from './groundProjection';
import { TERRAIN_CANOPY_GLSL } from './terrainCanopyGlsl';

export const CANOPY_SHELL_VERT = /* glsl */ `
precision highp float;
${demGlsl('dem', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demFar', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${GROUND_PROJECT_GLSL}
uniform float uEyeGroundElevM;
uniform float uEyeGroundValid;
uniform float uObsElevM;
uniform float uEyeHeightM;
uniform float uBlendInner;
uniform float uSnowLineM;
uniform vec4  uBiomeParams;
uniform vec2  uNoiseEyeOffset;

varying float vDistM;
varying float vElevM;
varying vec3  vNormal;
varying vec2  vGround;
varying vec3  vViewDir;
varying float vSlantM;
varying float vLayerT;
varying float vLiftM;
varying float vSlope;
varying float vLayerIdx;

float cs_vHash21(vec2 p) {
  vec2 q = fract(p * vec2(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

float cs_vNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = cs_vHash21(i);
  float b = cs_vHash21(i + vec2(1.0, 0.0));
  float c = cs_vHash21(i + vec2(0.0, 1.0));
  float d = cs_vHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float cs_fineWeight(vec2 g) {
  float valid = (uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5) ? 1.0 : 0.0;
  float rp = dem_probeRadiusM();
  return valid * (1.0 - smoothstep(rp * uBlendInner, rp * 0.98, length(g)));
}

float cs_fieldElev(vec2 g) {
  bool hasFine = uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5;
  bool hasFar = uDemFarValid > 0.5 && demFar_inside(vec2(0.0)) > 0.5;
  if (!hasFine && !hasFar) return uObsElevM;
  float w = hasFine ? (hasFar ? cs_fineWeight(g) : 1.0) : 0.0;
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
  return mix(hFar, hFine, w);
}

float cs_groundAtEye() {
  if (uEyeGroundValid > 0.5) return uEyeGroundElevM;
  if (uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5) return dem_elevationAt(vec2(0.0));
  return uObsElevM;
}

void main() {
  vec2  g = vec2(position.x, position.z);
  float r = position.y;
  float d = max(length(g), 0.001);
  float h = cs_fieldElev(g);

  float e = max(8.0, d * 0.03);
  float hx = cs_fieldElev(g + vec2(e, 0.0)) - h;
  float hz = cs_fieldElev(g + vec2(0.0, e)) - h;
  vec3 nMacro = normalize(vec3(-hx / e, 1.0, -hz / e));
  float ny = max(nMacro.y, 1e-3);
  float slope = sqrt(max(0.0, 1.0 - ny * ny)) / ny;

#ifdef USE_INSTANCING
  float baseLayerT = clamp(instanceMatrix[3].y, 0.1, 1.0);
#else
  float baseLayerT = 0.5;
#endif
  float layerIdx = floor(baseLayerT * 5.0 + 0.5) - 1.0;

  // 월드 좌표 기반 수고 난수화(군락 48 m + 개체 클러스터 17 m, 대비 확장으로 0.42~1.65배 분포) + 층별 잎 간격 난수화(±0.092)
  vec2 wGround = g + uNoiseEyeOffset;
  float hStand = cs_vNoise2(wGround / 48.0 + vec2(11.7, 23.4));
  float hTree  = cs_vNoise2(wGround / 17.0 + vec2(37.2, 8.9));
  float hMix = smoothstep(0.20, 0.80, hStand * 0.55 + hTree * 0.45);
  float heightVar = mix(0.42, 1.65, hMix);

  vec2 layerSeed = vec2(layerIdx * 17.31 + 3.7, layerIdx * 29.17 + 9.1);
  float spLo = cs_vNoise2(wGround / 34.0 + layerSeed);
  float spHi = cs_vNoise2(wGround / 13.0 + layerSeed * 1.63);
  float spVal = smoothstep(0.22, 0.78, spLo * 0.55 + spHi * 0.45);
  float layerJitter = (spVal - 0.5) * 0.184;
  float layerT = clamp(baseLayerT + layerJitter, 0.06, 1.09);

  // 고산 수목한계선 왜소화(Krummholz) · 급경사 절벽 차단 · 해안 저지대 차단 · 거리 게이트(48 m ~ 8.6 km)
  float treelineM = clamp(uSnowLineM - 350.0, 950.0, 2600.0);
  float alpineScale = mix(1.0, 0.40, smoothstep(treelineM - 350.0, treelineM + 260.0, h));
  float cliffKeep = 1.0 - smoothstep(0.68, 1.18, slope);
  float shoreKeep = smoothstep(2.0, 8.0, h);
  float distGate = smoothstep(45.0, 125.0, d) * (1.0 - smoothstep(6600.0, 8550.0, d));

  float biomeArid = clamp(uBiomeParams.x, 0.0, 1.0);
  float biomeTrop = clamp(uBiomeParams.z, 0.0, 1.0);
  float biomeBor  = clamp(uBiomeParams.w, 0.0, 1.0);
  // 기후별 실제 산림 수고: 열대 ~27.4 m, 온대 18.5 m, 아한대(타이가) ~13.3 m, 건조 관목 ~6.7 m + 고산 왜소화 + 개체/군락 수고 난수화
  float biomeHeightMul = clamp((1.0 + biomeTrop * 0.48) * (1.0 - biomeBor * 0.28) * (1.0 - biomeArid * 0.64), 0.34, 1.50);
  float maxCanopyH = 18.5 * biomeHeightMul * alpineScale * heightVar;
  float shellLiftM = maxCanopyH * layerT * cliffKeep * shoreKeep * distGate;
  float hShell = h + shellLiftM;

  float eyeElevM = cs_groundAtEye() + uEyeHeightM;
  // 지형 및 하위 쉘과 스침각 Z-fighting을 막기 위해 층별 반경을 아주 미세하게 앞으로 당깁니다.
  float rShell = max(1.0, r - layerT * 0.022);
  vec3 p = gp_project(g, hShell, eyeElevM, rShell);
  float dzM = hShell - eyeElevM - d * d / (2.0 * ${EARTH_RADIUS_EFFECTIVE_M_GLSL});

  vElevM = h;
  vDistM = d;
  vGround = g;
  vNormal = nMacro;
  vViewDir = normalize(p);
  vSlantM = sqrt(d * d + dzM * dzM);
  vLayerT = layerT;
  vLiftM = shellLiftM;
  vSlope = slope;
  vLayerIdx = layerIdx;

  gl_Position = projectionMatrix * viewMatrix * (modelMatrix * vec4(p, 1.0));
}
`;

export const CANOPY_SHELL_FRAG = /* glsl */ `
precision highp float;
${CLOUD_SHADOW_GLSL}
${TERRAIN_NOISE_GLSL}
${TERRAIN_CANOPY_GLSL}
${TERRAIN_DIST_GLSL}
#ifdef TERRAIN_LIT_OUT
layout(location = 1) out highp vec4 pc_fragColor1;
layout(location = 2) out highp vec4 pc_fragColor2;
${LIT2_ENCODE_GLSL}
#endif

uniform float uDemValid;
uniform vec2  uDemObs;
uniform float uDemSpanM;
uniform float uDemBlock;
uniform float uDepthOnly;
uniform vec3  uSurfaceIrr;
uniform vec3  uSunRadiance;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform vec3  uMoonRadiance;
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform vec3  uHazeRadiance;
uniform float uAerial;
uniform float uExposure;
uniform float uShadow;
uniform float uSkyTFlat;
uniform float uLookAmbGain;
uniform float uLookFill;
uniform float uSnowCover;
uniform float uSnowLineM;
uniform float uSnowBeltM;
uniform float uSeasonPhase;
uniform float uTemperateFactor;
uniform vec4  uBiomeParams;
uniform vec2  uUrbanEyeOffset;
uniform vec2  uNoiseEyeOffset;
uniform float uUrbanHalfM;
uniform float uUrbanValid;
uniform float uMvtWaterValid;
uniform sampler2D uUrbanTex;
uniform sampler2D uLandcoverTex;
uniform float uLandcoverValid;
${NATURE_READ_GLSL}
uniform sampler2D uPaveTex;
uniform float uPaveValid;
uniform float uPaveHalfM;
${NEAR_GROUND_READ_GLSL}
uniform sampler2D uBakedShadeTex;
uniform float uBakedShadeValid;
uniform sampler2D uTerrainAttrTex;
uniform float uTerrainAttrValid;
uniform sampler2D uSurfaceWeatherTex;
uniform float uSurfaceWeatherValid;

varying float vDistM;
varying float vElevM;
varying vec3  vNormal;
varying vec2  vGround;
varying vec3  vViewDir;
varying float vSlantM;
varying float vLayerT;
varying float vLiftM;
varying float vSlope;
varying float vLayerIdx;

float cs_seasonBell(float phase, float center, float width) {
  float d = abs(fract(phase - center + 0.5) - 0.5);
  return 1.0 - smoothstep(width * 0.35, width, d);
}

void main() {
  if (vLiftM < 0.35 || vDistM < 46.0 || vDistM > 8600.0 || vElevM < 2.0) discard;

  vec2 wGround = vGround + uNoiseEyeOffset;
  vec3 nMacro = normalize(vNormal);
  float slope = vSlope;

  // 1) 도시 · 도로 · 수역 엄격 차단 (도심·아스팔트·호수 위로 캐노피가 뜨지 않게 보호)
  float urbanMask = 0.0;
  float waterMask = 0.0;
  vec2 uUv = (vGround + uUrbanEyeOffset + uUrbanHalfM) / max(1.0, 2.0 * uUrbanHalfM);
  bool inUrban = uUrbanValid > 0.5 && uUv.x > 0.01 && uUv.x < 0.99 && uUv.y > 0.01 && uUv.y < 0.99;
  if (inUrban) {
    float uEdge = 1.0 - smoothstep(0.84, 0.98, max(abs(uUv.x * 2.0 - 1.0), abs(uUv.y * 2.0 - 1.0)));
    vec4 uS = texture2D(uUrbanTex, uUv);
    urbanMask = clamp(max(uS.r, uS.b * 0.92) * uEdge, 0.0, 1.0);
    if (uMvtWaterValid > 0.5) waterMask = max(waterMask, uS.g * uEdge);
  }
  float paveAny = inUrban ? smoothstep(0.42, 0.50, texture2D(uUrbanTex, uUv).a) : 0.0;
  if (uPaveValid > 0.5) {
    vec2 pUv = (vGround + uUrbanEyeOffset + uPaveHalfM) / max(1.0, 2.0 * uPaveHalfM);
    if (pUv.x > 0.01 && pUv.x < 0.99 && pUv.y > 0.01 && pUv.y < 0.99) {
      float pEdge = 1.0 - smoothstep(0.85, 0.99, max(abs(pUv.x * 2.0 - 1.0), abs(pUv.y * 2.0 - 1.0)));
#ifdef NEAR_DETAIL
      pUv = ND_PAVE_V(pUv);
#endif
      vec3 pS = texture2D(uPaveTex, pUv).rgb;
      paveAny = max(paveAny, max(smoothstep(0.32, 0.50, pS.r), smoothstep(0.32, 0.50, pS.g)) * pEdge);
      waterMask = max(waterMask, smoothstep(0.35, 0.55, pS.b) * pEdge);
    }
  }
  if (paveAny > 0.25 || waterMask > 0.20) discard;

  // 2) 토지피복 + 산지 기복 기반 숲 마스크 (TerrainFieldFrag3와 정합, 중거리 demFar 완만한 경사 보정)
  vec4 lcWeights = vec4(0.0);
  float natK = 0.0;
#ifdef NATURE
  lcWeights = nat_at(vGround, wGround, natK);
  urbanMask *= 1.0 - 0.90 * clamp(dot(lcWeights, vec4(1.0)), 0.0, 1.0);
#else
  if (uLandcoverValid > 0.5 && uUv.x > 0.01 && uUv.x < 0.99 && uUv.y > 0.01 && uUv.y < 0.99) {
    float lcEdge = 1.0 - smoothstep(0.84, 0.98, max(abs(uUv.x * 2.0 - 1.0), abs(uUv.y * 2.0 - 1.0)));
    lcWeights = texture2D(uLandcoverTex, uUv) * lcEdge;
  }
#endif
  if (urbanMask > 0.45 && lcWeights.r < 0.35) discard;

  float biomeArid = clamp(uBiomeParams.x, 0.0, 1.0);
  float biomeVolc = clamp(uBiomeParams.y, 0.0, 1.0);
  float biomeTrop = clamp(uBiomeParams.z, 0.0, 1.0);
  float biomeBor  = clamp(uBiomeParams.w, 0.0, 1.0);
  float aridSuppress = 1.0 - biomeArid * 0.88;

  // 고산 수목한계선 밀도 감쇠 + 급경사 암벽 제외
  float treelineM = clamp(uSnowLineM - 350.0, 950.0, 2600.0);
  float alpineDensity = 1.0 - smoothstep(treelineM - 240.0, treelineM + 260.0, vElevM);
  float rockCut = smoothstep(0.66, 1.15, slope);
  if (biomeVolc > 0.1) {
    rockCut = max(rockCut, biomeVolc * smoothstep(treelineM - 120.0, treelineM + 350.0, vElevM) * smoothstep(0.40, 0.82, slope) * 0.85);
  }
  vec2 dUv = (uDemObs + vGround / max(uDemSpanM, 1.0)) / max(uDemBlock, 1.0);
  bool inDem = uDemValid > 0.5 && dUv.x > 0.01 && dUv.x < 0.99 && dUv.y > 0.01 && dUv.y < 0.99;
  float valleyMoist = 0.5;
  if (inDem && uTerrainAttrValid > 0.5) {
    vec4 attr = texture2D(uTerrainAttrTex, dUv);
    rockCut = max(rockCut, attr.b * 0.85);
    valleyMoist = attr.a;
  }

  // 2.0~3.6 km 밖 demFar 구간은 DEM 해상도 평활화로 경사가 완만해지므로 산지 판정 기준을 부드럽게 완화합니다.
  float farDemW = smoothstep(2000.0, 3600.0, vDistM);
  float mountainRelief = clamp(max(
    smoothstep(mix(0.15, 0.06, farDemW), mix(0.30, 0.15, farDemW), slope),
    max(smoothstep(mix(160.0, 68.0, farDemW), mix(300.0, 165.0, farDemW), vElevM)
          * smoothstep(mix(0.05, 0.025, farDemW), mix(0.14, 0.085, farDemW), slope),
        smoothstep(mix(260.0, 135.0, farDemW), mix(420.0, 245.0, farDemW), vElevM))
  ), 0.0, 1.0);
  float shoreClear = smoothstep(2.5, 9.0, vElevM);
  float mtnForest = mountainRelief * shoreClear * (1.0 - clamp(lcWeights.a + lcWeights.b + lcWeights.g * 0.35, 0.0, 1.0)) * aridSuppress;
#ifdef NATURE
  mtnForest *= 1.0 - natK;
#endif
  float forestBase = max(mtnForest, lcWeights.r * (1.0 - lcWeights.a));
  float forestMask = clamp(forestBase * (1.0 - rockCut) * (1.0 - urbanMask) * (1.0 - paveAny) * (1.0 - waterMask) * alpineDensity, 0.0, 1.0);
  if (forestMask < 0.24) discard;

  // 3) 5겹 캐노피 쉘 — 도메인 워핑 + 층별 수관 기울기 + 중심 줄기/가지 골격 + 다엽 잎사귀 클러스터
  float tempW = clamp(uTemperateFactor * (1.0 - biomeArid * 0.45), 0.0, 1.0);
  float springW = cs_seasonBell(uSeasonPhase, 0.26, 0.16) * tempW;
  float autumnW = cs_seasonBell(uSeasonPhase, 0.78, 0.17) * tempW;
  float winterW = cs_seasonBell(uSeasonPhase, 0.02, 0.17) * tempW;

  float standN = 0.55 * tn_noise(wGround / 68.0 + vec2(19.3, 7.1)) + 0.45 * tn_noise(wGround / 16.0 + vec2(5.2, 13.8));
  float decidBase = mix(0.32, 0.68, smoothstep(0.20, 0.80, standN))
                  * (1.0 - smoothstep(1100.0, 1700.0, vElevM) * 0.65)
                  * (1.0 - biomeBor * 0.72) * (1.0 - biomeTrop * 0.85);
  float coniferW = clamp(max(biomeBor * 0.88, smoothstep(850.0, 1650.0, vElevM) * 0.72) + (1.0 - decidBase) * 0.38 * (1.0 - biomeTrop), 0.0, 1.0);
  float winterBare = clamp(winterW * decidBase, 0.0, 1.0);

  // 도메인 워핑(±2.4 m) + 높이에 비례하는 수관 기울기(±1.3 m)로 수직 원반 적층 정렬을 깨뜨립니다.
  vec2 warpOff = (vec2(
    tn_gnoise(wGround / 19.0 + vec2(4.7, 11.3)),
    tn_gnoise(wGround / 19.0 + vec2(17.9, 2.4))
  ) - 0.5) * 4.8;
  vec2 leanOff = (vec2(
    tn_gnoise(wGround / 27.0 + vec2(23.1, 5.8)),
    tn_gnoise(wGround / 27.0 + vec2(8.4, 31.6))
  ) - 0.5) * (2.6 * vLayerT);
  vec2 wWarp = wGround + warpOff + leanOff;
  vec2 wRot = TN_ROT * wWarp;

  // 중거리(3~8.5 km)에서는 앨리어싱 방지를 위해 수관 셀 스케일을 부드럽게 키워 울창한 산림 덩어리를 유지합니다.
  float distScale = mix(1.0, 1.55, smoothstep(2200.0, 7500.0, vDistM));
  float scaleM = mix(11.4, 8.2, coniferW) * distScale;
  scaleM = mix(scaleM, 13.2 * distScale, biomeTrop * 0.75);
  float peakPow = mix(0.76, 1.42, coniferW);
  float radSq = mix(0.54, 0.40, coniferW) * mix(1.0, 1.12, biomeTrop * 0.7);

  vec2 g1 = vec2(0.0);
  vec2 c1 = tc_crownLayer(wWarp / scaleM + vec2(3.1, 8.7), radSq, peakPow, g1);
  vec2 g2 = vec2(0.0);
  vec2 c2 = tc_crownLayer(wRot / (scaleM * 0.56) + vec2(14.3, 6.2), radSq * 0.92, peakPow, g2);
  vec2 g2w = vec2(dot(TN_ROT[0], g2), dot(TN_ROT[1], g2));

  float h1 = c1.x;
  float h2 = c2.x * 0.86;
  float crownH = clamp(max(h1, h2) + 0.14 * min(h1, h2), 0.0, 1.0);
  float pick2 = smoothstep(-0.08, 0.08, h2 - h1);
  float crownId = mix(c1.y, c2.y, pick2 * 0.5);

  // 성긴 숲 가장자리는 개체 단위 확률로 통째로 솎아내어 먼지처럼 떠다니는 반토막 조각을 방지합니다.
  float treeProb = fract(crownId * 5.31 + 0.17);
  if (forestMask < 0.24 + treeProb * 0.42) discard;
  float treeFullness = mix(0.76, 1.0, smoothstep(0.28, 0.72, forestMask));

  // 2옥타브 잎사귀 클러스터(2.8 m 큰 가지뭉치 + 1.15 m 잔잎 요철) + 층별 위상 오프셋으로 겹친 층의 수평 정렬 윤곽을 제거
  float fineLeafVis = 1.0 - smoothstep(450.0, 1800.0, vDistM);
  vec2 layerLeafOff = vec2(vLayerIdx * 13.7, vLayerIdx * 29.3);
  vec2 pLeaf1 = wRot / (2.8 * distScale) + vec2(7.4, 21.3) + layerLeafOff;
  vec2 pLeaf2 = wWarp / (1.15 * distScale) + vec2(31.2, 13.7) + layerLeafOff * 1.41;
  float leafC = tn_gnoise(pLeaf1);
  float leafF = fineLeafVis > 0.01 ? tn_gnoise(pLeaf2) : 0.5;
  float tuftN = mix(leafC, leafC * 0.62 + leafF * 0.38, fineLeafVis);
  float groveN = tn_gnoise(wGround / (scaleM * 3.4) + vec2(27.3, 9.4));

  // 개체별 수고 난수화(0.38~1.68×) + 넓은 잎 층 간격·위상 난수화로 수평 띠 제거 및 돌출 수관(emergent) 생성
  float hRand = fract(crownId * 4.37 + groveN * 0.45);
  float treeHScale = mix(0.38, 1.68, hRand * (0.42 + 0.58 * hRand));
  float tierFreq = mix(6.5, 26.0, fract(crownId * 9.73 + 0.31));
  float tierPhase = fract(crownId * 6.19 + groveN * 1.73) * 6.2831;
  float treeLayerJit = (fract(sin(crownId * 91.7 + vLayerIdx * 37.3) * 43758.5453) - 0.5) * 0.28;
  float effLayerT = clamp(vLayerT + treeLayerJit, 0.04, 1.08);
  float shadeLayerT = clamp(effLayerT, 0.0, 1.0);
  float tierWave = sin(effLayerT * tierFreq + tierPhase);
  float branchTier = mix(0.86 + 0.24 * tierWave, 0.78 + 0.34 * tierWave, coniferW);
  float silhouetteRagged = mix(0.54, 1.32, tuftN) * branchTier;

  // 중심 줄기(trunkCore) + 5갈래 방사형 주가지(limbCore) 골격으로 공중 부유감을 없애고 내부 수관 구조를 연결
  vec2 cGrad = mix(g1, g2w, pick2);
  float trunkCore = smoothstep(mix(0.56, 0.70, shadeLayerT), mix(0.70, 0.82, shadeLayerT), crownH)
                  * (1.0 - smoothstep(0.62, 0.86, shadeLayerT));
  float limbAng = atan(cGrad.y, cGrad.x);
  float limbSeed = crownId * 19.7 + floor(shadeLayerT * 3.5) * 2.1;
  float limbWave = abs(sin(limbAng * 2.5 + limbSeed));
  float limbCore = smoothstep(0.84, 0.95, limbWave)
                 * smoothstep(0.30, 0.52, crownH)
                 * (1.0 - smoothstep(0.66, 0.84, crownH))
                 * (1.0 - smoothstep(0.50, 0.82, shadeLayerT));
  float woodMask = clamp(max(trunkCore, limbCore * 0.90), 0.0, 1.0);

  float distFade = smoothstep(46.0, 125.0, vDistM) * (1.0 - smoothstep(6200.0, 8500.0, vDistM));
  float density = crownH * treeHScale * silhouetteRagged * treeFullness * mix(1.0, 0.76, winterBare) * distFade;
  // 5겹(난수화된 effLayerT): 하층은 촘촘한 기저 잎덩어리, 중층은 불규칙한 가지, 최상층은 키 큰 돌출 나무 꼭대기만 남김
  float layerThresh = mix(0.15, 0.66, pow(shadeLayerT, 1.08)) + (0.5 - tuftN) * 0.14;
  if (density < layerThresh && woodMask * distFade < 0.30) discard;
  float isWood = clamp(woodMask * max(1.0 - smoothstep(layerThresh - 0.04, layerThresh + 0.20, density), trunkCore * (1.0 - shadeLayerT * 0.65)), 0.0, 1.0);

#ifndef TERRAIN_LIT_OUT
  if (uDepthOnly > 0.5) {
    gl_FragColor = vec4(0.0);
    return;
  }
#endif

  // 4) 거친 잎사귀 클러스터 법선 섭동 + 그림자 + 적설 + 계절/바이옴 색감
  float leafEx = tn_gnoise(pLeaf1 + vec2(0.24, 0.0)) - leafC;
  float leafEz = tn_gnoise(pLeaf1 + vec2(0.0, 0.24)) - leafC;
  vec2 leafGrad = vec2(dot(TN_ROT[0], vec2(leafEx, leafEz)), dot(TN_ROT[1], vec2(leafEx, leafEz))) * 2.2;
  if (fineLeafVis > 0.01) {
    float fEx = tn_gnoise(pLeaf2 + vec2(0.28, 0.0)) - leafF;
    float fEz = tn_gnoise(pLeaf2 + vec2(0.0, 0.28)) - leafF;
    leafGrad += vec2(fEx, fEz) * (1.65 * fineLeafVis);
  }
  vec2 crownGrad = mix(g1, g2w, pick2) * (0.34 * mix(0.75, 1.18, shadeLayerT)) + leafGrad * 0.42;
  vec3 n = normalize(nMacro + vec3(-crownGrad.x, 0.0, -crownGrad.y));

  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad), sin(uMoonAltRad), -cos(uMoonAltRad) * cos(uMoonAzRad));

  float shade = 0.0;
  float moonShade = 0.0;
  if (uShadow > 0.5 && inDem && uBakedShadeValid > 0.5) {
    vec4 bHz = texture2D(uBakedShadeTex, dUv);
    float hzSun = -0.10 + (bHz.r + bHz.g) * 0.60;
    float hzMoon = -0.10 + (bHz.b + bHz.a) * 0.60;
    shade = smoothstep(uSunAltRad - 0.00463, uSunAltRad + 0.00463, hzSun) * smoothstep(-0.02, 0.015, uSunAltRad);
    moonShade = smoothstep(uMoonAltRad - 0.00463, uMoonAltRad + 0.00463, hzMoon) * smoothstep(-0.02, 0.015, uMoonAltRad);
  }

  float snowMask = 0.0;
  if (inDem && uSurfaceWeatherValid > 0.5) {
    snowMask = texture2D(uSurfaceWeatherTex, dUv).r;
  } else if (uSnowCover > 0.001 || vElevM > uSnowLineM - uSnowBeltM * 2.0) {
    float elevSnow = smoothstep(uSnowLineM - uSnowBeltM, uSnowLineM + uSnowBeltM, vElevM);
    snowMask = clamp(max(uSnowCover, elevSnow) * (1.0 - smoothstep(0.45, 0.85, slope) * 0.8), 0.0, 0.9);
  }
  // 상층 수관 끝에만 눈이 더 잘 얹히고 하층 그늘은 짙은 침엽수 색을 유지합니다.
  float crownSnow = clamp(snowMask * mix(0.28, 0.92, shadeLayerT) * (0.70 + 0.40 * tuftN), 0.0, 0.88);

  float crownTint = clamp(crownId * 0.58 + groveN * 0.42, 0.0, 1.0);
  float decidShare = clamp(decidBase * mix(0.75, 1.25, crownTint), 0.0, 1.0);
  float layerAo = mix(0.64, 1.12, shadeLayerT) * mix(0.92, 1.08, groveN);
  float crownTop = clamp(shadeLayerT * 0.65 + crownH * 0.35, 0.0, 1.0);

  vec3 forestCol = vec3(0.022, 0.036, 0.020);
  forestCol = mix(forestCol, vec3(0.014, 0.038, 0.016), biomeTrop * 0.85);
  forestCol = mix(forestCol, vec3(0.016, 0.030, 0.022), biomeBor * 0.80);
  forestCol *= mix(vec3(0.86, 0.95, 1.06), vec3(1.10, 1.05, 0.88), crownTop);
  vec3 forestSpring = vec3(0.030, 0.048, 0.020);
  vec3 forestAutumn = mix(vec3(0.064, 0.036, 0.015), vec3(0.078, 0.054, 0.016), crownTint);
  vec3 forestWinter = vec3(0.029, 0.026, 0.022);
  forestCol = mix(forestCol, forestSpring, springW * decidShare * 0.65);
  forestCol = mix(forestCol, forestAutumn, autumnW * decidShare * 0.85);
  forestCol = mix(forestCol, forestWinter, winterW * decidShare * 0.82);

  float elevTint = clamp(vElevM / 650.0, 0.0, 1.0);
  vec3 outAlb = forestCol * (0.90 + 0.20 * crownTint) * layerAo * mix(1.04, 0.94, valleyMoist)
              * mix(vec3(1.0), vec3(0.90, 0.96, 1.04), elevTint);
  vec3 barkAlb = vec3(0.032, 0.022, 0.015) * mix(0.72, 1.08, shadeLayerT) * (0.88 + 0.24 * crownTint);
  outAlb = mix(outAlb, barkAlb, isWood);
  outAlb = mix(outAlb, vec3(0.44, 0.48, 0.55) * mix(0.88, 1.08, shadeLayerT), crownSnow * (1.0 - isWood * 0.65));

  vec3 viewToEye = -normalize(vViewDir);
  float vDotSun = dot(viewToEye, sun);
  float phaseSun = mix(0.58, 1.08, smoothstep(-0.85, 0.85, vDotSun));
  float ndlSun = max(0.0, dot(n, sun));
  float lowSunW = smoothstep(0.38, 0.03, max(0.0, sin(uSunAltRad)));
  float ndlSunEff = mix(ndlSun, max(ndlSun, pow(ndlSun, 0.54) * smoothstep(0.0, 0.14, ndlSun)), lowSunW * 0.80);
  // 층간 직달 자기 차폐: 상층은 직달을 온전히 받고 하층은 수관 내부 그늘이 생깁니다.
  float layerSunVis = mix(0.58, 1.04, shadeLayerT);

  float ndlMoon = max(0.0, dot(n, moon));
  float sunLum = dot(uSunRadiance, vec3(0.2126, 0.7152, 0.0722));
  float surfLum = dot(uSurfaceIrr, vec3(0.2126, 0.7152, 0.0722));
  float moonLum = dot(uMoonRadiance, vec3(0.2126, 0.7152, 0.0722));
  float moonShare = moonLum / max(max(sunLum, surfLum) + moonLum, 1e-6);

#ifdef TERRAIN_LIT_OUT
  float directSun = clamp(ndlSunEff * (1.0 - shade) * phaseSun * layerSunVis, 0.0, 1.0);
  float directMoon = clamp(ndlMoon * (1.0 - moonShade) * layerSunVis, 0.0, 1.0);
  float litOut = clamp(mix(directSun, directMoon, moonShare), 0.0, 1.0);
  float amb = clamp((0.55 + 0.45 * n.y) * uLookAmbGain * mix(0.68, 1.08, shadeLayerT) * mix(0.74, 1.10, crownSnow), 0.0, 1.6);
  float fillGeo = clamp((dot(n, sun) + 0.6) / 1.6, 0.0, 1.0);
  float fillFlat = clamp((sin(uSunAltRad) + 0.6) / 1.6, 0.05, 1.0);
  float fill = uLookFill * clamp(fillGeo / fillFlat, 0.0, 2.0) * 0.72 * mix(0.75, 1.0, shadeLayerT);

  gl_FragColor = vec4(sqrt(clamp(outAlb, 0.0, 1.0)), litOut);
  pc_fragColor1 = lit2Encode(amb, 0.0, fill);
  vec4 distOut = terrainDistEncode(vSlantM / 1000.0);
  distOut.a = uSkyTFlat;
  pc_fragColor2 = distOut;
#else
  float cloudT = cloudShadowAt(vGround);
  float sunUp = max(0.0, sin(uSunAltRad));
  float moonUp = max(0.0, sin(uMoonAltRad));
  vec3 directFlat = (uSunRadiance * sunUp + uMoonRadiance * moonUp) / 3.14159265;
  vec3 skyIrr = max(vec3(0.0), uSurfaceIrr - directFlat) * mix(0.72, 1.10, crownSnow) * mix(0.70, 1.06, shadeLayerT);
  vec3 directLit = (uSunRadiance * ndlSunEff * (1.0 - shade) * cloudT * phaseSun * layerSunVis
                  + uMoonRadiance * ndlMoon * (1.0 - moonShade) * cloudT * layerSunVis) / 3.14159265;
  vec3 col = outAlb * (skyIrr + directLit);
  float hazeT = 1.0 - exp(-vDistM * 0.000045);
  col = mix(col, uHazeRadiance, clamp(hazeT * uAerial, 0.0, 0.85));
  gl_FragColor = vec4(pow(max(col * uExposure, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);
#endif
}
`;
