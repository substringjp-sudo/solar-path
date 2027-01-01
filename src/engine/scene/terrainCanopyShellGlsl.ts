/**
 * terrainCanopyShellGlsl.ts — 숲 덮개(45 m ~ 8 km) 셰이더.
 *
 * 숲인 땅만 나무 높이만큼 들어 올린 **한 겹** 껍질을 씌우고, 화소마다 시선을 따라 껍질 안으로 걸어 들어가 부풀린 나무갓에
 * 닿는 자리를 찾습니다. 판(카드)도 수평 층도 없어 가까이서 납작해 보이거나 비탈에서 등고선 무늬가 지지 않습니다.
 * 능선에서는 갓 위로 빠져나간 화소를 버리므로 하늘금이 나무 모양이 됩니다.
 *
 * 화면 자리는 각도로 놓이지만(groundProjection) 시선은 늘 눈에서 방사형이라, 걸음은 "눈에서 멀어진 거리 u(m)" 한 줄로 충분합니다:
 *   땅 위 높이 y(u) = 들어선 높이 + 시선 기울기·u − (u 앞의 땅 높이 − 여기 땅 높이)
 * u 앞의 땅 높이는 정점에서 네 곳(20 · 50 · 110 · 240 m)을 읽어 이어 씁니다. 굽음 한 값으로 늘려 쓰면 능선에서 숲에 틈이 납니다.
 */
import { demGlsl } from '../../utils/terrain/demTiles';
import { COVER_HALF_FAR_M, COVER_HALF_NEAR_M, COVER_SIZE, CROWN_TILE_M, CROWN_TILE_SIZE } from '../../utils/terrain/canopyField';
import { NATURE_LEVELS, NATURE_SIZE } from '../../utils/terrain/landcoverTiles';
import { CLOUD_SHADOW_GLSL } from '../../utils/weather/cloudShadowMap';
import { TERRAIN_DIST_GLSL } from './SceneComposer';
import { LIT2_ENCODE_GLSL } from './terrainLook';
import { AMB_TILE_GLSL } from './terrainAmbient';
import { TERRAIN_SKY_DIR_GLSL } from './terrainSkyDir';
import { FOREST_PALETTE_GLSL } from './forestPaletteGlsl';
import { EARTH_RADIUS_EFFECTIVE_M_GLSL, GROUND_PROJECT_GLSL, RADIUS_FAR, RADIUS_NEAR, RADIUS_REF_FAR_M, RADIUS_REF_NEAR_M, TERRAIN_NOISE_GLSL } from './groundProjection';

const f = (v: number, n = 1): string => v.toFixed(n);
/** 껍질이 닿는 끝(m) — 나무갓 하나가 4배 줌에서도 두어 화소 */
export const CANOPY_FAR_M = 8000;
export const CANOPY_NEAR_M = 45;

/** 숲 덮개 지도 읽기(정점 · 화소 공용). ±3.2 km 밖은 위성 땅 종류 둘째 겹. */
const COVER_GLSL = /* glsl */ `
uniform sampler2D uCanopyCoverTex;
uniform sampler2D uLandcoverTex;
uniform vec2 uUrbanEyeOffset;
float cs_coverLevel(vec2 c, float lv, float halfM) {
  vec2 u = clamp((c + halfM) / (2.0 * halfM), ${f(0.5 / COVER_SIZE, 6)}, ${f(1 - 0.5 / COVER_SIZE, 6)});
  return textureLod(uCanopyCoverTex, vec2(u.x, (u.y + lv) * 0.5), 0.0).r;
}
float cs_cover(vec2 g) {
  vec2 c = g + uUrbanEyeOffset;
  float d = max(abs(c.x), abs(c.y));
  if (d < ${f(COVER_HALF_NEAR_M * 0.98)}) return cs_coverLevel(c, 0.0, ${f(COVER_HALF_NEAR_M)});
  if (d < ${f(COVER_HALF_FAR_M * 0.98)}) return cs_coverLevel(c, 1.0, ${f(COVER_HALF_FAR_M)});
#ifdef NATURE
  vec2 u = clamp((c + ${f(NATURE_LEVELS[1].halfM)}) / ${f(2 * NATURE_LEVELS[1].halfM)}, ${f(0.5 / NATURE_SIZE, 6)}, ${f(1 - 0.5 / NATURE_SIZE, 6)});
  return textureLod(uLandcoverTex, vec2(u.x, (u.y + 1.0) / 3.0), 0.0).r;
#else
  return 0.0;
#endif
}
`;

export const CANOPY_SHELL_VERT = /* glsl */ `
precision highp float;
${demGlsl('dem', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demFar', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${GROUND_PROJECT_GLSL}
${COVER_GLSL}
uniform float uEyeGroundElevM;
uniform float uEyeGroundValid;
uniform float uObsElevM;
uniform float uEyeHeightM;
uniform float uBlendInner;
uniform float uSnowLineM;
uniform vec4  uBiomeParams;

varying vec2 vGround;
varying vec3 vP;
varying vec2 vShell;   // x 들어 올린 높이 · y 그 자리 나무 키
varying vec3 vSlopeElev;   // xy 땅 기울기(동 · 남) · z 고도

float cs_fineWeight(vec2 g) {
  float valid = (uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5) ? 1.0 : 0.0;
  float rp = dem_probeRadiusM();
  return valid * (1.0 - smoothstep(rp * uBlendInner, rp * 0.98, length(g)));
}
float cs_elev(vec2 g) {
  bool hasFine = uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5;
  bool hasFar = uDemFarValid > 0.5 && demFar_inside(vec2(0.0)) > 0.5;
  if (!hasFine && !hasFar) return uObsElevM;
  float w = hasFine ? (hasFar ? cs_fineWeight(g) : 1.0) : 0.0;
  float a = 0.0, b = 0.0;
  if (w > 0.001) a = dem_elevation(dem_uv(dem_inside(g) > 0.5 ? g : dem_clampGround(g)));
  if (w < 0.999) b = demFar_elevation(demFar_uv(demFar_inside(g) > 0.5 ? g : demFar_clampGround(g)));
  return mix(b, a, w);
}

void main() {
  vec2  g = position.xz;
  float d = max(length(g), 0.001);
  float reach = max(9.0, d * 0.018);
  float cover = cs_cover(g);
  cover = max(cover, max(max(cs_cover(g + vec2(reach, 0.0)), cs_cover(g - vec2(reach, 0.0))), max(cs_cover(g + vec2(0.0, reach)), cs_cover(g - vec2(0.0, reach)))));
  if (cover < 0.12 || d > ${f(CANOPY_FAR_M)}) {   // 숲이 아니면 땅 높이만(껍질이 땅에 붙어 화소에서 버려짐)
    vShell = vec2(0.0); vGround = g; vSlopeElev = vec3(0.0);
  }
  float h = cs_elev(g);
  float e = max(10.0, d * 0.02);
  vec2 dir = g / d, side = vec2(-dir.y, dir.x);
  float sR = (cs_elev(g + dir * 20.0) - cs_elev(g - dir * 20.0)) / 40.0, sS = (cs_elev(g + side * e) - cs_elev(g - side * e)) / (2.0 * e);
  vec2 grad = dir * sR + side * sS;

  // 나무 키: 온대 숲 16 m, 기후 · 수목한계선에 따라. 바위 절벽과 물가 모래에는 없음.
  float treeline = clamp(uSnowLineM - 350.0, 950.0, 2600.0);
  vec4 bio = clamp(uBiomeParams, 0.0, 1.0);
  float tall = 16.0 * clamp((1.0 + bio.z * 0.6) * (1.0 - bio.w * 0.2) * (1.0 - bio.x * 0.65), 0.3, 1.6)
             * mix(1.0, 0.25, smoothstep(treeline - 350.0, treeline + 150.0, h))
             * (1.0 - smoothstep(1.1, 1.8, length(grad))) * smoothstep(1.5, 5.0, h);
  float eyeElevM = (uEyeGroundValid > 0.5 ? uEyeGroundElevM : uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5 ? dem_elevationAt(vec2(0.0)) : uObsElevM) + uEyeHeightM;
  // 눈 바로 앞은 비움(시야를 막지 않게), 먼 끝에서는 땅으로 가라앉음
  float slant = length(vec2(d, eyeElevM - h));
  tall *= smoothstep(${f(CANOPY_NEAR_M)}, ${f(CANOPY_NEAR_M * 2.6)}, slant) * (1.0 - smoothstep(${f(CANOPY_FAR_M * 0.7)}, ${f(CANOPY_FAR_M * 0.97)}, d));
  float lift = tall * smoothstep(0.12, 0.30, cover);

  vGround = g;
  vShell = vec2(lift, tall);
  vSlopeElev = vec3(grad, h);
  vP = gp_project(g, h + lift, eyeElevM, position.y);
  gl_Position = projectionMatrix * viewMatrix * (modelMatrix * vec4(vP, 1.0));
}
`;

export const CANOPY_SHELL_FRAG = /* glsl */ `
precision highp float;
#ifdef TERRAIN_LIT_OUT
layout(location = 1) out highp vec4 pc_fragColor1;
layout(location = 2) out highp vec4 pc_fragColor2;
${LIT2_ENCODE_GLSL}
#endif
${TERRAIN_DIST_GLSL}
#ifndef TERRAIN_DIST_OUT
${CLOUD_SHADOW_GLSL}
uniform sampler2D uAmbTex;
uniform float uAmbValid;
${AMB_TILE_GLSL}
${TERRAIN_SKY_DIR_GLSL}
#endif
${TERRAIN_NOISE_GLSL}
${demGlsl('dem', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${demGlsl('demFar', { sea: false, bicubic: false, despike: false, shore: false, extended: false })}
${COVER_GLSL}
${FOREST_PALETTE_GLSL}
uniform sampler2D uCrownTex;
uniform mat4  projectionMatrix;
uniform float uCanopyPixRad;
uniform vec2  uNoiseEyeOffset;
uniform float uDepthOnly;
uniform float uObsElevM;
uniform float uBlendInner;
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
uniform float uLookAmbGain;
uniform float uLookHemi;
uniform float uLookFill;
uniform float uFarUrban;
uniform float uSnowCover;
uniform float uSnowLineM;
uniform float uSnowBeltM;
uniform float uSeasonPhase;
uniform float uTemperateFactor;
uniform vec4  uBiomeParams;
uniform sampler2D uBakedShadeTex;
uniform float uBakedShadeValid;
uniform sampler2D uSurfaceWeatherTex;
uniform float uSurfaceWeatherValid;

varying vec2 vGround;
varying vec3 vP;
varying vec2 vShell;
varying vec3 vSlopeElev;

float gLod, gLeaf;   // gLeaf = 가까운 나무에만 잎 뭉치 결(0..1)
float gRay;
float gRayY0;
vec2  gDirE;
float gH0, gH20, gH50, gH110, gH240;
bool  gHas20, gHas50, gHas110, gHas240;   // 필요한 거리 구간만 지연 조회(대부분 화소는 20 m 안에서 끝남)

float cs_fineWeightF(vec2 g) {
  float valid = (uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5) ? 1.0 : 0.0;
  float rp = dem_probeRadiusM();
  return valid * (1.0 - smoothstep(rp * uBlendInner, rp * 0.98, length(g)));
}
float cs_elevF(vec2 g) {
  bool hasFine = uDemValid > 0.5 && dem_inside(vec2(0.0)) > 0.5;
  bool hasFar = uDemFarValid > 0.5 && demFar_inside(vec2(0.0)) > 0.5;
  if (!hasFine && !hasFar) return uObsElevM;
  float w = hasFine ? (hasFar ? cs_fineWeightF(g) : 1.0) : 0.0;
  float a = 0.0, b = 0.0;
  if (w > 0.001) a = dem_elevation(dem_uv(dem_inside(g) > 0.5 ? g : dem_clampGround(g)));
  if (w < 0.999) b = demFar_elevation(demFar_uv(demFar_inside(g) > 0.5 ? g : demFar_clampGround(g)));
  return mix(b, a, w);
}
/** 시선이 u 만큼 더 갔을 때 실제 DEM 기준 땅 위 높이(m) — 능선 삼각형 보간 오차 제거 */
float cs_over(float u) {
  float h;
  if (u <= 0.001) {
    h = gH0;
  } else if (u < 20.0) {
    if (!gHas20) { gH20 = cs_elevF(vGround + gDirE * 20.0); gHas20 = true; }
    h = mix(gH0, gH20, u / 20.0);
  } else if (u < 50.0) {
    if (!gHas20) { gH20 = cs_elevF(vGround + gDirE * 20.0); gHas20 = true; }
    if (!gHas50) { gH50 = cs_elevF(vGround + gDirE * 50.0); gHas50 = true; }
    h = mix(gH20, gH50, (u - 20.0) / 30.0);
  } else if (u < 110.0) {
    if (!gHas50) { gH50 = cs_elevF(vGround + gDirE * 50.0); gHas50 = true; }
    if (!gHas110) { gH110 = cs_elevF(vGround + gDirE * 110.0); gHas110 = true; }
    h = mix(gH50, gH110, (u - 50.0) / 60.0);
  } else {
    if (!gHas110) { gH110 = cs_elevF(vGround + gDirE * 110.0); gHas110 = true; }
    if (!gHas240) { gH240 = cs_elevF(vGround + gDirE * 240.0); gHas240 = true; }
    h = mix(gH110, gH240, min((u - 110.0) / 130.0, 1.5));
  }
  return gRayY0 + gRay * u - h;
}
/** x = 나무갓 높이(m, 숲이 아니면 0), y = 나무마다 다른 값, z = 겨울 가지 골격 밀도 */
vec3 cs_crown(vec2 g) {
  vec2 w = g + uNoiseEyeOffset;
  vec4 t = textureLod(uCrownTex, w / ${f(CROWN_TILE_M)}, gLod);
  // 숲 가장자리는 나무 한 그루씩 통째로 빠짐
  float on = smoothstep(-0.05, 0.05, cs_cover(g) - 0.20 - 0.28 * t.g);
  float h = t.r * vShell.y;
  if (gLeaf > 0.01) h += (textureLod(uCrownTex, (TN_ROT * w) / 74.0, max(0.0, gLod + 1.8)).b - 0.5) * 2.2 * gLeaf * smoothstep(0.15, 0.4, t.r);
  return vec3(h * on, t.g, t.a);
}
/** 겨울 낙엽수 가지 통과 판정: 가지 골격(c.z) + 3D 잔가지 결에 걸릴 때만 hit */
bool cs_twigHit(vec2 g, float y, vec3 c, float bare, float bareFade) {
  float bf = bare * bareFade;
  if (bf < 0.05) return true;
  float hEff = c.x * mix(1.0, 0.88, bare);
  if (y > hEff) return false;
  vec2 w = g + uNoiseEyeOffset;
  float rel = clamp(y / max(hEff, 0.5), 0.0, 1.0);
  float tw = textureLod(uCrownTex, vec2(w.x + y * 0.65, w.y - y * 0.55) / 28.0, max(0.0, gLod + 1.2)).b;
  float density = c.z * (0.68 + 0.58 * tw) + 0.22 * tw - 0.26 * rel;
  return density >= mix(0.0, 0.60, bf);
}

void main() {
  float tall = vShell.y;
  if (vShell.x < 0.25) discard;
  float d = length(vGround);
  vec3  dir = normalize(vP);
  float flat_ = max(length(dir.xz), 1e-4);
  vec2  e = dir.xz / flat_;
  gDirE = e;
  gRay = dir.y / flat_ + d / ${EARTH_RADIUS_EFFECTIVE_M_GLSL};
  gRayY0 = vSlopeElev.z + vShell.x;
  gH0 = cs_elevF(vGround);
  gHas20 = false; gHas50 = false; gHas110 = false; gHas240 = false;
  float pix = max(0.05, d * uCanopyPixRad / flat_);
  gLod = max(0.0, log2(pix * ${f(CROWN_TILE_SIZE / CROWN_TILE_M)}));

  gLeaf = 1.0 - smoothstep(0.18, 0.55, pix);
  // 먼 거리에서 화소보다 가는 잔가지가 반짝이지 않게 통과 강도를 부드럽게 감쇠
  float bareFade = mix(1.0, 0.35, smoothstep(0.4, 1.6, pix));

  // 껍질 안으로 걷기: 갓 위로 뜬 높이만큼 크게, 닿을 듯하면 잘게
  float u = 0.0, prev = 0.0, y = gRayY0 - gH0;
  float lip = 1.0 / (abs(gRay - dot(vSlopeElev.xy, e)) + 1.1), minStep = max(0.45, pix * 0.7), maxStep = 6.0 + pix * 2.0;
  bool hit = false;
  bool hitGround = false;
  bool seenForest = cs_cover(vGround) >= 0.20;
  vec3 c = vec3(0.0);
  float lastBare = 0.0;
  for (int i = 0; i < CANOPY_STEPS; i++) {
    float was = y;
    y = cs_over(u);
    if (y <= 0.05) { hit = true; hitGround = true; break; }
    // 숲 바깥 경계 삼각형에서 안쪽 숲까지 닿기 전에 조기 버림되는 것을 방지
    if (y > tall && y > was && (seenForest || u > 24.0)) discard;   // 갓 위로 빠져나감
    vec2 pg = vGround + e * u;
    c = cs_crown(pg);
    if (c.x > 0.01) seenForest = true;
    if (y <= c.x) {
      float bare = forestBareFactor(pg + uNoiseEyeOffset, vSlopeElev.z, c.y, uSeasonPhase, uTemperateFactor, uBiomeParams);
      lastBare = bare;
      if (cs_twigHit(pg, y, c, bare, bareFade)) { hit = true; break; }
      prev = u;
      u += max(minStep * 1.35, 1.0);
      continue;
    }
    prev = u;
    u += clamp((y - c.x) * lip, minStep * (1.0 + 0.16 * float(i)), maxStep * (1.0 + 0.10 * float(i)));
  }
  if (!hit && y > tall * 0.72) discard;   // 갓 끝을 스치기만 함. 그보다 낮으면 숲 속이라 그 자리를 칠함
  if (hit && !hitGround && u > prev && lastBare * bareFade < 0.05) {
    float a = prev, b = u;
    for (int i = 0; i < 4; i++) {
      float m = 0.5 * (a + b);
      float ym = cs_over(m);
      if (ym <= max(0.05, cs_crown(vGround + e * m).x)) b = m; else a = m;
    }
    u = b;
  }
  vec2 g = vGround + e * u;
  y = cs_over(u);
  c = cs_crown(g);
  if (y <= 0.3 && cs_cover(g) < 0.20) discard;   // 숲 밖 맨땅에 닿음 — 아래 지형이 그림
  float hitBare = forestBareFactor(g + uNoiseEyeOffset, vSlopeElev.z, c.y, uSeasonPhase, uTemperateFactor, uBiomeParams);
  // 겨울 낙엽수 가지 틈을 뚫고 산바닥까지 내려온 화소는 아래 지형(낙엽 · 적설)을 그대로 노출
  if (hitGround && hitBare * bareFade > 0.32) discard;

  float dHit = d + u;
  float rHit = ${f(RADIUS_NEAR)} + ${f(RADIUS_FAR - RADIUS_NEAR)} * clamp(log(max(dHit, ${f(RADIUS_REF_NEAR_M)}) / ${f(RADIUS_REF_NEAR_M)}) / ${f(Math.log(RADIUS_REF_FAR_M / RADIUS_REF_NEAR_M), 6)}, 0.0, 1.0);
  vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * dir * (rHit - 0.02), 1.0);
  gl_FragDepth = clamp(0.5 * clip.z / clip.w + 0.5, 0.0, 1.0);
  float slantM = dHit / flat_;
#ifdef TERRAIN_DIST_OUT
  gl_FragColor = terrainDistEncode(slantM / 1000.0);
#else
#ifndef TERRAIN_LIT_OUT
  if (uDepthOnly > 0.5) { gl_FragColor = vec4(0.0); return; }
#endif
  // 갓 면의 방향 (겨울 낙엽수는 둥근 돔 음영을 낮춰 앙상한 가지 결로 전환)
  float q = max(mix(0.6, 0.3, gLeaf), pix);
  float hE = cs_crown(g + vec2(q, 0.0)).x - cs_crown(g - vec2(q, 0.0)).x;
  float hS = cs_crown(g + vec2(0.0, q)).x - cs_crown(g - vec2(0.0, q)).x;
  vec2 crownG = clamp(vec2(hE, hS) / (2.0 * q), -2.4, 2.4) * mix(1.0, 0.25, hitBare);
  vec3 n = normalize(vec3(-vSlopeElev.x - crownG.x, 1.0, -vSlopeElev.y - crownG.y));
  float rel = clamp(max(y, 0.0) / max(tall, 0.5), 0.0, 1.0);
  float open = mix(0.30, 1.0, smoothstep(0.12, 0.82, rel));   // 갓 사이 깊은 틈은 하늘이 덜 보임
  open = mix(open, mix(0.58, 1.0, rel), hitBare * 0.80);

  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad), sin(uSunAltRad), -cos(uSunAltRad) * cos(uSunAzRad));
  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad), sin(uMoonAltRad), -cos(uMoonAltRad) * cos(uMoonAzRad));
  // 이웃 나무의 그림자: 해 쪽으로 네 걸음 (겨울 낙엽수는 가지 사이로 빛이 통과)
  float self = 1.0;
  {
    vec3 L = uSunAltRad > -0.01 ? sun : moon;
    float lf = max(length(L.xz), 1e-3), up = max(L.y, 0.02) / lf - dot(vSlopeElev.xy, L.xz / lf);
    float s = 1.2;
    for (int i = 0; i < 4; i++) {
      float over = cs_crown(g + L.xz / lf * s).x - (y + up * s);
      self = min(self, 1.0 - smoothstep(0.0, 1.6, over));
      s *= 1.9;
    }
  }
  self = mix(self, 0.55 + 0.45 * self, hitBare * 0.65);

  vec2 dUv = (uDemObs + g / max(uDemSpanM, 1.0)) / max(uDemBlock, 1.0);
  bool inDem = uDemValid > 0.5 && dUv.x > 0.01 && dUv.x < 0.99 && dUv.y > 0.01 && dUv.y < 0.99;
  float shade = 0.0, moonShade = 0.0;
  if (uShadow > 0.5 && inDem && uBakedShadeValid > 0.5) {
    vec4 b = texture2D(uBakedShadeTex, dUv);
    shade = smoothstep(uSunAltRad - 0.00463, uSunAltRad + 0.00463, -0.10 + (b.r + b.g) * 0.60);
    moonShade = smoothstep(uMoonAltRad - 0.00463, uMoonAltRad + 0.00463, -0.10 + (b.b + b.a) * 0.60);
  }
  shade = max(shade, 1.0 - smoothstep(-0.00463, 0.00463, uSunAltRad));
  float snow = 0.0;
  if (inDem && uSurfaceWeatherValid > 0.5) snow = texture2D(uSurfaceWeatherTex, dUv).r;
  else snow = clamp(max(uSnowCover, smoothstep(uSnowLineM - uSnowBeltM, uSnowLineM + uSnowBeltM, vSlopeElev.z)), 0.0, 0.9);

  vec2 wGround = g + uNoiseEyeOffset;
  vec3 alb = forestCrownColor(wGround, vSlopeElev.z, c.y, uSeasonPhase, uTemperateFactor, uBiomeParams);
  if (gLeaf > 0.01) {   // 옆면에도 결이 서도록 높이를 섞어 읽음
    float lf = textureLod(uCrownTex, vec2(wGround.x + y * 0.8, wGround.y - y * 0.6) / 41.0, max(0.0, gLod + 2.6)).b;
    alb *= mix(1.0, mix(0.62, 1.42, smoothstep(0.25, 0.75, lf)), gLeaf);
  }
  if (hitBare > 0.05) {
    // 굵은 줄기·주가지(어두운 수피) vs 가는 잔가지 끝(밝은 회갈색) 대비
    float bark = mix(1.16, 0.72, smoothstep(0.25, 0.85, c.z));
    alb *= mix(1.0, bark, hitBare * 0.75);
  }
  alb *= mix(0.55, 1.12, smoothstep(0.1, 0.95, rel));
  alb = mix(alb, vec3(0.44, 0.48, 0.55), clamp(snow * smoothstep(0.25, 0.85, n.y) * smoothstep(0.35, 0.8, rel) * mix(1.0, 0.55, hitBare), 0.0, 0.88));

  vec3 toEye = -dir;
  float phase = mix(0.62, 1.06, smoothstep(-0.85, 0.85, dot(toEye, sun))) + pow(max(0.0, dot(dir, sun)), 3.0) * 0.24 * hitBare;
  float ndlSun = max(0.0, dot(n, sun)), ndlMoon = max(0.0, dot(n, moon));
  vec3 lumW = vec3(0.2126, 0.7152, 0.0722);
  float moonLum = dot(uMoonRadiance, lumW);
  float moonShare = moonLum / max(max(dot(uSunRadiance, lumW), dot(uSurfaceIrr, lumW)) + moonLum, 1e-6);
  float skyR, gndB, skyT;
  terrainSkyDir(dUv, n, inDem && uAmbValid > 0.5 ? 1.0 : 0.0, skyR, gndB, skyT);
#ifdef TERRAIN_LIT_OUT
  float direct = mix(ndlSun * (1.0 - shade) * phase, ndlMoon * (1.0 - moonShade), moonShare) * self;
  float amb = (skyR + (1.0 - uLookHemi) * gndB) * uLookAmbGain * 0.86 * open;
  float fill = uLookFill * clamp(clamp((dot(n, sun) + 0.6) / 1.6, 0.0, 1.0) / clamp((sin(uSunAltRad) + 0.6) / 1.6, 0.05, 1.0), 0.0, 2.0) * 0.78 * open;
  fill = mix(fill, clamp(uFarUrban * 0.55 * open, 0.0, 1.0), smoothstep(0.035, -0.105, uSunAltRad));
  gl_FragColor = vec4(sqrt(clamp(alb, 0.0, 1.0)), clamp(direct, 0.0, 1.0));
  pc_fragColor1 = lit2Encode(amb, 0.0, fill);
  pc_fragColor2 = vec4(terrainDistEncode(slantM / 1000.0).rgb, terrainSkyTint(skyR, skyT, (1.0 - uLookHemi) * gndB));
#else
  float cloudT = cloudShadowAt(g);
  vec3 flatIrr = (uSunRadiance * max(0.0, sin(uSunAltRad)) + uMoonRadiance * max(0.0, sin(uMoonAltRad))) / 3.14159265;
  vec3 col = alb * (max(vec3(0.0), uSurfaceIrr - flatIrr) * skyR * 0.86 * open
           + (uSunRadiance * ndlSun * (1.0 - shade) * phase + uMoonRadiance * ndlMoon * (1.0 - moonShade)) * self * cloudT / 3.14159265);
  col = mix(col, uHazeRadiance, clamp((1.0 - exp(-dHit * 0.000045)) * uAerial, 0.0, 0.85));
  gl_FragColor = vec4(pow(max(col * uExposure, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);
#endif
#endif
}
`;
