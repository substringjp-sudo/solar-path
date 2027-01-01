/** BuildingFieldShaders 분할 조각 — 셰이더 문자열 그대로. */
import { ATMOSPHERE_GLSL, GROUND_DISPLAY_GLSL } from '../../utils/weather/atmosphere';
import { TERRAIN_DIST_GLSL } from './SceneComposer';
import { LIT2_ENCODE_GLSL, TERRAIN_LOOK } from './terrainLook';
import { GROUND_AERIAL_LUT_GLSL } from '../atmosphere/brunetonAerialGlsl';
import { WINDOW_CELL_M } from '../../utils/buildings/buildingTiles';
import { EARTH_RADIUS_EFFECTIVE_M_GLSL } from './groundProjection';
import { LIGHT_HAZE_FRAG_GLSL } from './lightHazeGlsl';
import { DECK_CITY_GLSL, DECK_LAMP_GLSL, DECK_MATERIAL_GLSL } from '../../utils/buildings/bridgeDecks';
import { BUILDING_SEED_GLSL, GRAIN_JITTER_GLSL, LIGHT_TINT_GLSL, TERRAIN_DIST_OCCLUDE_GLSL } from './BuildingFieldShaders';
import { NEAR_WINDOW_GLSL, NEAR_WINDOW_LIGHT_GLSL, NEAR_WINDOW_LIT_GLSL } from './nearDetailGlsl'; import { getDefaultEngineProfile } from '../volumetric/engineProfile';

const BLD_BUDGET = getDefaultEngineProfile().budget;
const BLD_SH_STEPS = BLD_BUDGET.bldShadowSteps;
const BLD_SH_MAX_DIST = BLD_BUDGET.bldShadowMaxDistM.toFixed(1);
const BLD_SH_FADE_START = BLD_BUDGET.bldShadowFadeStartM.toFixed(1);

export const BUILDING_FRAG = /* glsl */ `
precision highp float;

uniform float uEyeHeightM;
uniform float uFlatFacade;   // 1 = 십자 점묘 얼룩 없이 매끈한 면(땅 알갱이 켬)
uniform vec2  uBldEyeOffset;
uniform sampler2D uBldHeightTex;
uniform float uBldHeightValid;
uniform float uBldHeightHalfM;
uniform sampler2D uDeckHeightTex;
uniform float uDeckHeightValid;
uniform float uSnowCover;
uniform float uSnowLineM;
uniform float uSnowBeltM;
uniform float uObsElevM;
uniform vec4  uRoofRegion;   // (한국, 일본, 유럽, 북미/기타) 권역 가중치 합=1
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
varying vec3  vWallPlane;
varying float vStyle;
varying float vWallMode;
varying vec2  vGroundRel;
varying float vLocalH;
varying float vDeckElev;
varying vec2  vWeatherUv;
varying float vWeatherIn;

// 구면 투영(gp_project) 현 보간으로 근거리 고층 외벽의 창문 격자가 대각선·세로 경계에서 휘어지는 문제를
// 카메라 시선과 실제 수직 벽면 평면의 교점으로 복원해 픽셀 단위 수직·수평을 정확히 맞춥니다.
vec2 bf_exactWallXY() {
  if (abs(vNormalW.y) > 0.5 || vWallPlane.x >= -1e-4) return vWallCoord.xy;
  vec2 nXZ = vNormalW.xz;
  float nLen = length(nXZ);
  if (nLen < 1e-4) return vWallCoord.xy;
  nXZ /= nLen;
  vec3 ray = normalize(vViewDir);
  float denom = dot(ray.xz, nXZ);
  if (denom >= -1e-4) return vWallCoord.xy;
  float tRay = vWallPlane.x / denom;
  if (tRay <= 0.1 || tRay > 15000.0) return vWallCoord.xy;
  vec2 gHit = ray.xz * tRay;
  float dHit = length(gHit);
  float hRel = ray.y * tRay + (dHit * dHit) / (2.0 * ${EARTH_RADIUS_EFFECTIVE_M_GLSL});
  vec2 tXZ = vec2(-nXZ.y, nXZ.x);
  return vec2(dot(gHit, tXZ) + vWallPlane.y, hRel - vWallPlane.z);
}

float bf_sampleBldHeight(vec2 g) {
  if (uBldHeightValid < 0.5) return 0.0;
  vec2 bUv = (g + uBldEyeOffset + uBldHeightHalfM) / max(1.0, 2.0 * uBldHeightHalfM);
  if (bUv.x <= 0.002 || bUv.x >= 0.998 || bUv.y <= 0.002 || bUv.y >= 0.998) return 0.0;
  vec4 t = texture2D(uBldHeightTex, bUv);
  return (t.r + t.g) * 255.0 + t.b;
}

vec4 bf_sampleDeckHeight(vec2 g) {
  if (uDeckHeightValid < 0.5) return vec4(0.0);
  vec2 bUv = (g + uBldEyeOffset + uBldHeightHalfM) / max(1.0, 2.0 * uBldHeightHalfM);
  if (bUv.x <= 0.002 || bUv.x >= 0.998 || bUv.y <= 0.002 || bUv.y >= 0.998) return vec4(0.0);
  return texture2D(uDeckHeightTex, bUv) * 127.5;
}

float bf_evalDeckShadow(vec2 g, float t, float hLocal0, float tanAlt, float sec2) {
  vec4 dk = bf_sampleDeckHeight(g);
  float sh = 0.0;
  bool byElev = vDeckElev > -9000.0 && dk.a < 127.25;
  if (!byElev && dk.b > hLocal0 + 0.75 && t >= 3.0) {
    float slopeDiff = (dk.b - hLocal0) / t - tanAlt;
    float penTan = (0.006 + 0.000035 * t) * sec2;
    sh = max(sh, smoothstep(-penTan, penTan, slopeDiff));
  }
  if (byElev) {
    // 상판이 받는 상판 그림자: 해발로 견줌. 127.5 m 마다 되풀이되는 값은 이 상판 높이에 가장 가까운 쪽으로 풂
    // (광선 높이로 풀면 광선이 64 m 넘게 오른 먼 칸의 같은 높이 다리가 127 m 위에 뜬 것으로 읽혀 네모 그늘이 짐)
    float rise = mod(dk.a - vDeckElev + 63.75, 127.5) - 63.75 - 0.6;   // 이 상판에서 잰 윗면. 0.6 m = 지도 칸 안의 경사 · 기울임 여유
    float top = rise - t * tanAlt;   // 광선에서 잰 윗면
    float bot = top + 0.6 - (dk.r - dk.g), pm = max(0.35, (0.006 + 0.000035 * t) * t * sec2);
    if (rise < 2.0) return 0.0;   // 같은 높이의 상판(제 상판 포함)은 가리지 않음 — 지도 칸(4.7 m)이 난간 밖까지 번져 있음
    if (dk.r > dk.g + 0.25) sh = smoothstep(-pm, pm * 0.4, -bot) * smoothstep(-pm, pm * 0.4, top);
    if (dk.b > 0.4 && t >= 3.0 && top > 2.5) sh = max(sh, smoothstep(-pm, pm * 0.4, top - (dk.r - dk.b)));   // 윗길의 교각(제 교각은 상판 밑이라 제외)
    return sh;
  }
  if (dk.r > dk.g + 0.25 && dk.r > hLocal0 + 0.75) {
    float rayZ = hLocal0 + t * tanAlt;
    float penM = max(0.35, (0.006 + 0.000035 * t) * t * sec2);
    if (rayZ >= dk.g - penM && rayZ <= dk.r + penM) {
      float sBot = smoothstep(dk.g - penM, dk.g + penM * 0.4, rayZ);
      float sTop = 1.0 - smoothstep(dk.r - penM * 0.4, dk.r + penM, rayZ);
      sh = max(sh, sBot * sTop);
    }
  }
  return sh;
}

float bf_neighborBuildingShadow(vec2 g0, float hLocal0, vec2 lightHoriz, float lightAltRad) {
  const int nSteps = ${BLD_SH_STEPS};
  if ((uBldHeightValid < 0.5 && uDeckHeightValid < 0.5) || lightAltRad <= 0.002 || vDistM > ${BLD_SH_MAX_DIST}) return 0.0;
  float distFade = 1.0 - smoothstep(${BLD_SH_FADE_START}, ${BLD_SH_MAX_DIST}, vDistM);
  float tanAlt = tan(clamp(lightAltRad, 0.002, 1.54));
  float sec2 = 1.0 + tanAlt * tanAlt;
  float maxSpan = clamp((240.0 - hLocal0) / max(tanAlt, 0.12), 36.0, 336.0);
  float bestShade = 0.0;
  if (uDeckHeightValid > 0.5) {
    for (int k = 0; k < 4; k++) {
      float tk = k == 0 ? 1.2 : (k == 1 ? 3.2 : (k == 2 ? 6.0 : 9.2));
      float dsh = bf_evalDeckShadow(g0 + lightHoriz * tk, tk, hLocal0, tanAlt, sec2);
      if (dsh > bestShade) {
        bestShade = dsh;
        if (bestShade >= 0.995) return bestShade * distFade;
      }
    }
  }
  float invN = 1.0 / float(nSteps);
  for (int i = 0; i < ${BLD_SH_STEPS}; i++) {
    if (i >= nSteps) break;
    float u = (float(i) + 0.4) * invN;
    float t = 10.0 + maxSpan * (0.08 * u + 0.92 * u * u);
    vec2 g = g0 + lightHoriz * t;
    if (uBldHeightValid > 0.5 && (vStyle > 3.5 || length((g + uBldEyeOffset) - vBuildPos) >= 8.0)) {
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
    if (uDeckHeightValid > 0.5) {
      float dsh = bf_evalDeckShadow(g, t, hLocal0, tanAlt, sec2);
      if (dsh > bestShade) {
        bestShade = dsh;
        if (bestShade >= 0.995) break;
      }
    }
  }
  return bestShade * distFade;
}

// 정점 추가 없이 모서리(일반 벽 · 옥상 난간 · 옥탑 기계실 · 지붕 테두리) 법선을 부드럽게 굴려 칼날 같은 직각 CG 느낌을 완화합니다.
vec3 bf_bevelNormal(vec3 n) {
  vec2 dp1 = dFdx(vGroundRel);
  vec2 dp2 = dFdy(vGroundRel);
  vec2 duv1 = dFdx(vWallCoord.xy);
  vec2 duv2 = dFdy(vWallCoord.xy);

  if (vStyle > 3.5 || vDistM > 1600.0) return n;
  float bevelFade = 1.0 - smoothstep(950.0, 1600.0, vDistM);

  // 1) 옥상·지붕 상판(파라펫 상판 · 옥탑/기계실 상판 · 경사지붕): 음수 wallCoord.zw 인코딩 사용
  if (abs(n.y) > 0.5) {
    if (vWallCoord.z > -0.5 || vWallCoord.w > -0.5) return n;
    if (n.y < 0.98 && vWallCoord.z > -1.5) {
      float rise = max(0.3, -vWallCoord.w * 0.1);
      float h = clamp(vWallCoord.y, 0.0, rise);
      float bw = min(rise * 0.28, clamp(0.18 + vDistM * 0.00045, 0.18, 0.45));
      float eaveB = 1.0 - smoothstep(0.0, bw, h);
      float ridgeB = 1.0 - smoothstep(0.0, bw, max(0.0, rise - h));
      float nXZLen = length(n.xz);
      if (nXZLen < 1e-4) return n;
      vec2 nXZ = n.xz / nXZLen;
      vec3 tilt = vec3(nXZ.x * eaveB * 0.36, ridgeB * 0.42, nXZ.y * eaveB * 0.36) * bevelFade;
      return normalize(n + tilt);
    }
    float boxW = max(0.25, -vWallCoord.z * 0.1);
    float boxD = max(0.25, -vWallCoord.w * 0.1);
    vec2 xy = clamp(vWallCoord.xy, vec2(0.0), vec2(boxW, boxD));
    float bw = min(max(0.08, min(boxW, boxD) * 0.32), clamp(0.18 + vDistM * 0.00045, 0.18, 0.45));
    float eX = (1.0 - smoothstep(0.0, bw, max(0.0, boxW - xy.x))) - (1.0 - smoothstep(0.0, bw, xy.x));
    float eY = (1.0 - smoothstep(0.0, bw, max(0.0, boxD - xy.y))) - (1.0 - smoothstep(0.0, bw, xy.y));
    float det = duv1.x * duv2.y - duv1.y * duv2.x;
    if (abs(det) < 1e-6 || (abs(eX) < 1e-4 && abs(eY) < 1e-4)) return n;
    vec2 rawU = (dp1 * duv2.y - dp2 * duv1.y) / det;
    vec2 rawV = (dp2 * duv1.x - dp1 * duv2.x) / det;
    float uLen = length(rawU);
    float vLen = length(rawV);
    if (uLen < 1e-5 || vLen < 1e-5) return n;
    vec2 outDir = (rawU / uLen) * eX + (rawV / vLen) * eY;
    return normalize(n + vec3(outDir.x, 0.0, outDir.y) * 0.44 * bevelFade);
  }

  // 2) 일반 외벽(양수 wallCoord.zw) 및 옥상 난간·옥탑 벽면(음수 wallCoord.zw)
  bool isRooftopWall = (vWallCoord.z <= -0.5 && vWallCoord.w <= -0.5);
  if (!isRooftopWall && (vWallCoord.z < 0.5 || vWallCoord.w < 0.5)) return n;
  vec2 nXZ = n.xz;
  float nLen = length(nXZ);
  if (nLen < 1e-4) return n;
  nXZ /= nLen;
  vec2 tXZ = vec2(-nXZ.y, nXZ.x);
  vec2 xy = max(vec2(0.0), vWallCoord.xy);
  float wallW = isRooftopWall ? max(0.3, -vWallCoord.z * 0.1) : max(${WINDOW_CELL_M.toFixed(1)}, vWallCoord.z * ${WINDOW_CELL_M.toFixed(1)});
  float wallH = isRooftopWall ? max(0.3, -vWallCoord.w * 0.1) : max(${WINDOW_CELL_M.toFixed(1)}, vWallCoord.w * ${WINDOW_CELL_M.toFixed(1)});
  float bevelCap = isRooftopWall ? max(0.10, min(wallW, wallH) * 0.28) : max(0.16, min(wallW, wallH) * 0.22);
  float bevelW = min(bevelCap, isRooftopWall ? clamp(0.18 + vDistM * 0.00045, 0.18, 0.48) : clamp(0.22 + vDistM * 0.00055, 0.22, 0.62));
  float sideL = 1.0 - smoothstep(0.0, bevelW, xy.x);
  float sideR = 1.0 - smoothstep(0.0, bevelW, max(0.0, wallW - xy.x));
  float topB  = 1.0 - smoothstep(0.0, bevelW * 1.25, max(0.0, wallH - xy.y));
  vec3 nb = n + vec3(tXZ.x * (sideR - sideL) * 0.44, topB * 0.50, tXZ.y * (sideR - sideL) * 0.44) * bevelFade;
  return normalize(nb);
}

// 낮 시간 도시 협곡 하늘 열림(Sky-View AO): 이웃 건물 높이장으로 좁은 골목·저층부 하늘빛을 자연스럽게 가라앉힙니다.
float bf_canyonSkyOpen(vec2 g0, float hLocal0, vec2 nXZ) {
  if (uBldHeightValid < 0.5 || vDistM > 1200.0) return 1.0;
  vec2 sideXZ = vec2(-nXZ.y, nXZ.x);
  float o1 = smoothstep(0.0, 1.0, (bf_sampleBldHeight(g0 + nXZ * 18.0) - hLocal0) / 24.0);
  float o2 = smoothstep(0.0, 1.0, (bf_sampleBldHeight(g0 + nXZ * 42.0) - hLocal0) / 48.0);
  float o3 = smoothstep(0.0, 1.0, (bf_sampleBldHeight(g0 + nXZ * 14.0 + sideXZ * 22.0) - hLocal0) / 32.0);
  float o4 = smoothstep(0.0, 1.0, (bf_sampleBldHeight(g0 + nXZ * 14.0 - sideXZ * 22.0) - hLocal0) / 32.0);
  float avgOcc = 0.25 * (o1 + o2 + o3 + o4);
  float distFade = 1.0 - smoothstep(650.0, 1200.0, vDistM);
  return mix(1.0, clamp(1.0 - 0.54 * avgOcc, 0.46, 1.0), distFade);
}

float bf_hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

// 건물별 점등률·가로 구획별 층/세대 군집·다중 계단실 공백을 반영해 넓은 건물에서도 패턴 반복이 보이지 않게 합니다.
bool bf_windowIsLit(float colIdx, float rowIdx, vec2 bSeed, float baseRate) {
  float seedZ = bSeed.x * 1.31 + bSeed.y * 2.17;
  float bOcc = mix(0.32, 1.55, bf_hash13(vec3(bSeed, 11.3)));
  float effRate = clamp(baseRate * bOcc, 0.0, 0.96);
  if (effRate <= 0.002) return false;
  // 폭이 넓은 건물은 구획(wing)마다 어두운 계단/엘리베이터 코어를 불규칙하게 배치해 가로 리듬을 끊습니다.
  float wingSpan = floor(mix(5.0, 9.0, bf_hash13(vec3(bSeed, 19.3))));
  float wingShift = floor(bf_hash13(vec3(bSeed, 21.7)) * wingSpan);
  float wingIdx = floor((colIdx + wingShift) / wingSpan);
  if (vWallCoord.z >= 5.0 && bf_hash13(vec3(bSeed, wingIdx * 3.1 + 23.7)) < 0.52) {
    float coreLocal = floor(bf_hash13(vec3(bSeed, wingIdx * 5.7 + 29.1)) * max(1.0, wingSpan - 2.0)) + 1.0;
    float coreCol = wingIdx * wingSpan - wingShift + coreLocal;
    if (abs(colIdx - coreCol) < 0.5 && bf_hash13(vec3(colIdx, rowIdx, seedZ + 17.0)) > 0.14) return false;
  }
  // 같은 층이라도 가로 구획(wingIdx)마다 다른 점등 밀도를 써서 넓은 건물 가로 전체가 똑같이 켜지지 않게 합니다.
  float floorH = bf_hash13(vec3(rowIdx + 3.0, bSeed.x + wingIdx * 7.3, bSeed.y * 1.13 + wingIdx * 11.9 + 7.0));
  float wingOcc = mix(0.55, 1.45, bf_hash13(vec3(wingIdx + 5.0, bSeed.x * 1.7, bSeed.y * 0.9)));
  float floorBias = (vStyle > 0.5 && vStyle < 1.5
    ? mix(0.18, 1.85, step(0.42, floorH))
    : mix(0.52, 1.48, floorH)) * wingOcc;
  float unitSpan = vStyle > 0.5 && vStyle < 1.5
    ? (bf_hash13(vec3(bSeed, wingIdx + 37.3)) < 0.45 ? 3.0 : 4.0)
    : (2.0 + floor(bf_hash13(vec3(bSeed, wingIdx + 41.9)) * 2.5));
  float colShift = floor(bf_hash13(vec3(bSeed, wingIdx + 53.1)) * unitSpan);
  float unitIdx = floor((colIdx + colShift) / unitSpan);
  float unitH = bf_hash13(vec3(unitIdx + 1.0, rowIdx + 1.0, seedZ + wingIdx * 1.9 + 3.7));
  float cellH = bf_hash13(vec3(colIdx + 1.0, rowIdx + 1.0, seedZ));
  float clusterW = vStyle > 0.5 && vStyle < 1.5 ? 0.64 : 0.44;
  float combinedH = mix(cellH, unitH, clusterW);
  return combinedH < clamp(effRate * floorBias, 0.0, 0.96);
}

// 건축 아키타입(0~7) · 모서리 기둥(Corner Pier) · 설비층(Mechanical Floor) 공용 판별
// 0=밝은 콘크리트 주거, 1=다크 네이비 풀 커튼월, 2=에메랄드/청록 유리+밝은 스팬드럴,
// 3=밝은 아이보리/베이지 화강석+깊은 펀치창, 4=수평 띠창 오피스/상가,
// 5=석재 코너 피어+중앙 유리 코어 하이브리드, 6=테라코타/적갈 벽돌, 7=산업/창고 패널
float bf_archId(vec2 bSeed) {
  float h = bf_hash13(vec3(bSeed, 13.7));
  if (vStyle < 0.5) return h < 0.82 ? 0.0 : 6.0;
  if (vStyle < 1.5) {
    if (h < 0.26) return 1.0;
    if (h < 0.50) return 2.0;
    if (h < 0.72) return 3.0;
    if (h < 0.88) return 4.0;
    return 5.0;
  }
  if (vStyle < 2.5) {
    if (h < 0.34) return 3.0;
    if (h < 0.60) return 6.0;
    if (h < 0.78) return 2.0;
    return 4.0;
  }
  return 7.0;
}
float bf_cornerPierW(float arch, float cols) {
  if (cols < 2.6 || vWallMode >= 0.30) return 0.0;
  if (abs(arch - 1.0) < 0.5) return 0.0;
  if (abs(arch - 5.0) < 0.5) return cols >= 4.0 ? 2.1 : 1.35;
  if (abs(arch - 2.0) < 0.5) return cols >= 3.5 ? 0.65 : 0.0;
  return cols >= 3.5 ? 1.25 : 0.95;
}
float bf_mechRow(vec2 bSeed, float rows) {
  if (rows < 14.0 || vStyle > 2.5) return -1.0;
  float h = bf_hash13(vec3(bSeed, 83.1));
  return floor(rows * mix(0.56, 0.72, h));
}
bool bf_isSolidZone(vec2 wallXY, vec2 bSeed, float arch) {
  float wallTotalW = max(${WINDOW_CELL_M.toFixed(1)}, vWallCoord.z * ${WINDOW_CELL_M.toFixed(1)});
  float pierW = bf_cornerPierW(arch, vWallCoord.z);
  if (pierW > 0.05 && (wallXY.x < pierW || wallXY.x > wallTotalW - pierW)) return true;
  float mechR = bf_mechRow(bSeed, vWallCoord.w);
  float rowIdx = floor(wallXY.y / ${WINDOW_CELL_M.toFixed(1)});
  if (mechR > 0.5 && abs(rowIdx - mechR) < 0.5) return true;
  return false;
}
${NEAR_WINDOW_GLSL}float bf_crossImpulse(vec2 q, float seed) {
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
${DECK_MATERIAL_GLSL}
  vec2 roofWorldPos = vGroundRel + uBldEyeOffset;
  float roofPixM = clamp(max(length(dFdx(roofWorldPos)), length(dFdy(roofWorldPos))), 0.015, 8.0);
  if (abs(n.y) > 0.5) {
    if (n.y < 0.0) {
      outMatAlb = vec3(0.082, 0.085, 0.092) * (0.94 + 0.12 * bTone);
      return;
    }
    float isSloped = step(n.y, 0.99);
    float bRoofPick = bf_hash13(vec3(bSeed, 43.7));
    float bRoofSub  = bf_hash13(vec3(bSeed, 61.3));
    vec2 rPos = roofWorldPos - vBuildPos;
    float rDetFade = (1.0 - smoothstep(260.0, 680.0, vDistM)) * (1.0 - smoothstep(0.16, 0.62, roofPixM));
    float roofCross = crossFade > 0.001 ? bf_crossWeave(vBuildPos + max(vec2(0.0), vWallCoord.xy), vDistM, seedVal + 7.1) : 0.0;

    // ── ① 권역별 평지붕 기본 색감 (한국 중저층 녹색·회색 우레탄 / 고층·오피스 밝은 콘크리트·자갈 / 일본·유럽·북미) ──
    bool isLowResOrCom = (vStyle < 0.5 || (vStyle > 1.5 && vStyle < 2.5)) && vLocalH < 22.0;
    vec3 krFlat = isLowResOrCom
      ? (bRoofPick < 0.40
          ? mix(vec3(0.080, 0.138, 0.102), vec3(0.096, 0.154, 0.116), bWarm)
          : (bRoofPick < 0.84
              ? mix(vec3(0.155, 0.156, 0.158), vec3(0.196, 0.192, 0.184), bWarm)
              : vec3(0.168, 0.118, 0.104)))
      : (vStyle < 1.5
          ? (bRoofPick < 0.65
              ? mix(vec3(0.162, 0.166, 0.172), vec3(0.212, 0.208, 0.200), bWarm)
              : mix(vec3(0.122, 0.128, 0.138), vec3(0.145, 0.148, 0.152), bWarm))
          : (vStyle < 2.5
              ? (bRoofPick < 0.12
                  ? vec3(0.086, 0.140, 0.106)
                  : mix(vec3(0.158, 0.160, 0.162), vec3(0.208, 0.200, 0.188), bWarm))
              : mix(vec3(0.132, 0.142, 0.156), vec3(0.156, 0.162, 0.170), bWarm)));
    vec3 jpFlat = vStyle < 1.5
      ? mix(vec3(0.126, 0.132, 0.140), vec3(0.114, 0.130, 0.124), step(0.76, bRoofPick) * 0.85)
      : (vStyle < 2.5
          ? mix(vec3(0.132, 0.136, 0.142), vec3(0.120, 0.124, 0.128), bWarm)
          : vec3(0.115, 0.124, 0.134));
    vec3 euFlat = mix(vec3(0.116, 0.114, 0.110), vec3(0.124, 0.128, 0.135), bRoofPick);
    vec3 naFlat = (vStyle > 0.5 && vStyle < 1.5) || vStyle > 2.5
      ? mix(vec3(0.102, 0.105, 0.110), vec3(0.156, 0.160, 0.166), step(0.55, bRoofPick))
      : mix(vec3(0.100, 0.103, 0.108), vec3(0.122, 0.120, 0.116), bWarm);
    vec3 flatRoofTone = krFlat * uRoofRegion.x + jpFlat * uRoofRegion.y + euFlat * uRoofRegion.z + naFlat * uRoofRegion.w;

    // ── ② 권역별 경사지붕 기본 색감 (한국 슬레이트·적갈·청강판 / 일본 이부시 기와 / 유럽 테라코타 / 북미 아스팔트 슁글) ──
    vec3 krSlope = vStyle > 2.5
      ? mix(vec3(0.088, 0.118, 0.148), vec3(0.086, 0.122, 0.102), bWarm)
      : (bRoofPick < 0.42
          ? mix(vec3(0.100, 0.106, 0.118), vec3(0.118, 0.122, 0.130), bWarm)
          : (bRoofPick < 0.76
              ? mix(vec3(0.168, 0.100, 0.080), vec3(0.146, 0.094, 0.078), bWarm)
              : mix(vec3(0.086, 0.116, 0.144), vec3(0.086, 0.122, 0.104), bWarm)));
    vec3 jpSlope = bRoofPick < 0.62
      ? mix(vec3(0.090, 0.098, 0.112), vec3(0.108, 0.114, 0.124), bWarm)
      : (bRoofPick < 0.84
          ? mix(vec3(0.078, 0.082, 0.088), vec3(0.095, 0.098, 0.104), bWarm)
          : mix(vec3(0.152, 0.106, 0.082), vec3(0.136, 0.110, 0.090), bWarm));
    vec3 euSlope = bRoofPick < 0.68
      ? mix(vec3(0.192, 0.104, 0.074), vec3(0.164, 0.094, 0.072), bWarm)
      : mix(vec3(0.096, 0.102, 0.114), vec3(0.116, 0.120, 0.128), bWarm);
    vec3 naSlope = bRoofPick < 0.55
      ? mix(vec3(0.092, 0.096, 0.102), vec3(0.114, 0.118, 0.124), bWarm)
      : mix(vec3(0.130, 0.114, 0.100), vec3(0.118, 0.106, 0.096), bWarm);
    vec3 slopedRoofTone = krSlope * uRoofRegion.x + jpSlope * uRoofRegion.y + euSlope * uRoofRegion.z + naSlope * uRoofRegion.w;

    vec3 roofAlb = mix(flatRoofTone, slopedRoofTone, isSloped) * (0.93 + 0.14 * bTone);
    float roofSolarMask = 0.0;

    if (isSloped > 0.5) {
      // 경사지붕 표면 패턴: 법선 수평 성분(n.xz)이 정확히 경사 하강 방향, 직교축이 용마루 방향
      vec2 slopeDir = normalize(n.xz + vec2(1e-5));
      vec2 ridgeDir = vec2(-slopeDir.y, slopeDir.x);
      float uAlong = dot(rPos, ridgeDir);
      float vSlope = dot(rPos, slopeDir) / max(0.35, n.y);

      // 기와(0) / 징크·강판(1) / 아스팔트 슁글·슬레이트(2) 자동 선택
      float useMetal = step(2.5, vStyle) + (1.0 - step(2.5, vStyle)) * uRoofRegion.x * step(0.76, bRoofPick);
      float useTile  = (1.0 - clamp(useMetal, 0.0, 1.0)) * clamp(uRoofRegion.y * 0.90 + uRoofRegion.z * 0.72 + uRoofRegion.x * 0.38, 0.0, 1.0);
      if (rDetFade > 0.005) {
        if (useMetal > 0.5) {
          // 징크·골판 강판 세로 이음매 (0.58 m 간격)
          float seamP = abs(fract(uAlong / 0.58 + 0.5) - 0.5) * 0.58;
          float seamLine = 1.0 - smoothstep(0.025, max(0.045, roofPixM * 0.65), seamP);
          float panelTone = (bf_hash13(vec3(floor(uAlong / 0.58), bSeed)) - 0.5) * 0.07;
          roofAlb *= 1.0 + (panelTone - seamLine * 0.18) * rDetFade;
        } else if (bRoofSub < useTile) {
          // 기와(기와골 + 수평 겹침 단차 그림자)
          float courseIdx = floor(vSlope / 0.38);
          float courseF = fract(vSlope / 0.38);
          float lipShade = (1.0 - smoothstep(0.0, max(0.14, roofPixM / 0.38), courseF)) * 0.22;
          float courseGrad = (courseF - 0.5) * 0.08;
          float flute = cos(uAlong * 19.63495) * 0.075 * (1.0 - smoothstep(0.10, 0.28, roofPixM));
          float tileVar = (bf_hash13(vec3(floor(uAlong / 0.32), courseIdx, seedVal)) - 0.5) * 0.09;
          roofAlb *= 1.0 + (courseGrad + flute + tileVar - lipShade) * rDetFade;
        } else {
          // 엇갈림 아스팔트 슁글 / 슬레이트 타일
          float rowIdx = floor(vSlope / 0.30);
          float rowF = fract(vSlope / 0.30);
          float tabU = uAlong / 0.52 + mod(rowIdx, 2.0) * 0.5;
          float tabF = fract(tabU);
          float rowSeam = (1.0 - smoothstep(0.0, max(0.14, roofPixM / 0.30), rowF)) * 0.20;
          float tabSeam = (1.0 - smoothstep(0.0, max(0.08, roofPixM / 0.52), min(tabF, 1.0 - tabF))) * 0.10;
          float tabVar = (bf_hash13(vec3(floor(tabU), rowIdx, seedVal + 5.3)) - 0.5) * 0.11;
          roofAlb *= 1.0 + (tabVar - rowSeam - tabSeam) * rDetFade;
        }
      }
      // 용마루·처마 높이 차에 따른 은은한 풍화 그라데이션
      float slopeWeath = sin(uAlong * 0.37 + seedVal) * cos(vSlope * 0.41 + seedVal * 0.7) * 0.045;
      roofAlb *= 1.0 + slopeWeath * distFadeM;
    } else {
      // 평지붕 디테일: 건물별 회전된 로컬 좌표로 방수 줄눈·공장 골판·옥상 태양광 패널 배치
      float rAng = floor(bRoofSub * 4.0) * 0.392699;
      float rc = cos(rAng), rs = sin(rAng);
      vec2 rp = vec2(rc * rPos.x - rs * rPos.y, rs * rPos.x + rc * rPos.y);

      if (rDetFade > 0.005) {
        if (vStyle > 2.5) {
          // 공장·창고 금속 지붕 골판 리브
          float rib = cos(rp.x * 10.47198) * 0.055 * (1.0 - smoothstep(0.14, 0.42, roofPixM));
          float jointY = 1.0 - smoothstep(0.03, max(0.06, roofPixM * 0.7), abs(fract(rp.y / 4.2 + 0.5) - 0.5) * 4.2);
          roofAlb *= 1.0 + (rib - jointY * 0.14) * rDetFade;
        } else {
          // 옥상 방수·콘크리트 신축 줄눈 (3.8 m 격자) + 미세 얼룩
          vec2 gCell = abs(fract(rp / 3.8 + 0.5) - 0.5) * 3.8;
          float gSeam = 1.0 - smoothstep(0.035, max(0.065, roofPixM * 0.75), min(gCell.x, gCell.y));
          float slabVar = (bf_hash13(vec3(floor(rp / 3.8), seedVal + 11.1)) - 0.5) * 0.055;
          roofAlb *= 1.0 + (slabVar - gSeam * 0.11) * rDetFade;
        }

        // 옥상 태양광 패널 어레이 (중·저층 평지붕의 ~26%, 건물 중심부 영역에만 제한)
        if (bRoofSub < 0.26 && vStyle < 2.5 && vLocalH >= 6.5) {
          float patchMask = (1.0 - smoothstep(4.2, 4.7, abs(rp.x))) * (1.0 - smoothstep(3.0, 3.5, abs(rp.y)));
          if (patchMask > 0.01) {
            vec2 sp = fract(rp / vec2(1.65, 1.35));
            float rowBand = step(0.22, sp.y); // 줄 사이 점검 통로(22%)
            float frameX = 1.0 - smoothstep(0.025, max(0.05, roofPixM / 1.65), min(sp.x, 1.0 - sp.x));
            float frameY = 1.0 - smoothstep(0.030, max(0.06, roofPixM / 1.35), min(abs(sp.y - 0.22), 1.0 - sp.y));
            float frameLine = max(frameX, frameY) * rowBand;
            vec3 pvCol = mix(vec3(0.028, 0.042, 0.068), vec3(0.155, 0.162, 0.172), frameLine * 0.80);
            roofSolarMask = patchMask * rowBand * rDetFade;
            roofAlb = mix(roofAlb, pvCol, roofSolarMask * 0.92);
          }
        }
      }
      // 넓은 옥상의 저주파 풍화 얼룩(배수구·빗물 자국)
      float grime = sin(rp.x * 0.29 + seedVal) * sin(rp.y * 0.31 - seedVal * 1.3) * 0.05;
      roofAlb *= 1.0 + grime * distFadeM * (1.0 - roofSolarMask);
    }

    outMatAlb = roofAlb * (1.0 + roofCross * 0.045 * crossFade);
    float roofSnowMask = 0.0;
    if (bldSnow > 0.001 && n.y > 0.25) {
      float roofHold = mix(0.92, 0.74, isSloped) * smoothstep(0.25, 0.72, n.y) * (1.0 - 0.35 * roofSolarMask);
      roofSnowMask = clamp(bldSnow * roofHold * (0.88 + 0.14 * bTone), 0.0, 0.94);
      vec3 roofSnowAlb = vec3(0.42, 0.45, 0.50) * (0.96 + 0.03 * roofCross * crossFade);
      outMatAlb = mix(outMatAlb, roofSnowAlb, roofSnowMask);
    }
    if (bldRainWet > 0.001) {
      outMatAlb *= mix(1.0, 0.74, bldRainWet * (1.0 - roofSnowMask));
    }
    return;
  }

  vec2 rawWall = max(vec2(0.0), vWallCoord.xy);
  float crossStipple = crossFade > 0.001 ? bf_crossWeave(rawWall, vDistM, seedVal) : 0.0;

  float wallY = max(0.0, rawWall.y + crossStipple * 0.35 * crossFade);
  float contactAo = 0.56 + 0.44 * smoothstep(0.0, 2.2, rawWall.y);
  float streetAo = 0.78 + 0.22 * smoothstep(0.0, 14.0, wallY);
  outGroundAo = contactAo * streetAo;
  float wallHAll = max(${WINDOW_CELL_M.toFixed(1)}, vWallCoord.w * ${WINDOW_CELL_M.toFixed(1)});
  float topDistAll = max(0.0, wallHAll - max(0.0, vWallCoord.y));
  float parapetRim = (1.0 - smoothstep(0.0, 0.55, topDistAll)) * massFade;
  float corniceShadow = smoothstep(0.45, 0.78, topDistAll) * (1.0 - smoothstep(0.88, 1.75, topDistAll)) * massFade;
  float verticalLift = 0.74 + 0.30 * smoothstep(0.0, min(32.0, wallHAll), wallY);

  // 구식 카메라 사진 질감을 위한 미세 풍화: 옥상 난간 빗물 흘림 자국 + 층간/패널 줄눈 + 저주파 얼룩
  float dripNoise = bf_hash13(vec3(floor(rawWall.x * 0.55), floor(seedVal * 3.0), seedVal));
  float dripNoise2 = bf_hash13(vec3(floor(rawWall.x * 1.35 + 11.7), floor(seedVal * 5.0), seedVal + 3.1));
  float dripMask = mix(dripNoise, dripNoise2, 0.42);
  float dripLen = mix(1.4, 7.5, dripMask);
  float topDrip = (1.0 - smoothstep(0.0, dripLen, topDistAll)) * smoothstep(0.30, 0.90, dripMask) * massFade;
  float floorBandY = fract(rawWall.y / ${WINDOW_CELL_M.toFixed(1)});
  float slabSeam = (1.0 - smoothstep(0.0, 0.09, floorBandY)) * massFade * (1.0 - smoothstep(140.0, 420.0, vDistM));
  float panelTone = (bf_hash13(vec3(floor(rawWall.x / 6.4), floor(rawWall.y / (${WINDOW_CELL_M.toFixed(1)} * 2.0)), seedVal + 7.3)) - 0.5) * 0.065 * massFade;

  float arch = bf_archId(bSeed);
  float wallTotalW = max(${WINDOW_CELL_M.toFixed(1)}, vWallCoord.z * ${WINDOW_CELL_M.toFixed(1)});
  float pierW = bf_cornerPierW(arch, vWallCoord.z);
  bool inCornerPier = pierW > 0.05 && (rawWall.x < pierW || rawWall.x > wallTotalW - pierW);

  if (abs(arch - 0.0) < 0.5) {
    // 밝은 콘크리트·페인트 주거 (따뜻한 아이보리 / 쿨 라이트그레이)
    outMatAlb = bTone < 0.58
      ? mix(vec3(0.335, 0.324, 0.302), vec3(0.405, 0.390, 0.362), bWarm)
      : mix(vec3(0.275, 0.286, 0.302), vec3(0.332, 0.340, 0.352), bWarm);
  } else if (abs(arch - 1.0) < 0.5) {
    // 다크 네이비·차콜 풀 커튼월 타워
    outMatAlb = mix(vec3(0.068, 0.084, 0.112), vec3(0.082, 0.092, 0.106), bWarm) * (0.90 + 0.20 * bTone);
  } else if (abs(arch - 2.0) < 0.5) {
    // 에메랄드/청록 유리 커튼월 + 밝은 실버/스톤 스팬드럴 띠
    outMatAlb = mix(vec3(0.245, 0.275, 0.282), vec3(0.305, 0.318, 0.318), bWarm) * (0.92 + 0.16 * bTone);
  } else if (abs(arch - 3.0) < 0.5) {
    // 밝은 아이보리·웜베이지 화강석 석재 빌딩
    outMatAlb = mix(vec3(0.382, 0.350, 0.304), vec3(0.448, 0.422, 0.380), bWarm) * (0.92 + 0.16 * bTone);
  } else if (abs(arch - 4.0) < 0.5) {
    // 수평 띠창(Ribbon) 오피스/상가 — 밝은 석재·알루미늄 수평 밴드
    outMatAlb = mix(vec3(0.310, 0.318, 0.328), vec3(0.378, 0.370, 0.354), bWarm) * (0.92 + 0.16 * bTone);
  } else if (abs(arch - 5.0) < 0.5) {
    // 석재 코너 피어 + 중앙 유리 코어 하이브리드
    vec3 pierStone = mix(vec3(0.365, 0.336, 0.294), vec3(0.315, 0.320, 0.328), bWarm) * (0.92 + 0.16 * bTone);
    vec3 coreFrame = vec3(0.095, 0.112, 0.130) * (0.90 + 0.20 * bTone);
    outMatAlb = inCornerPier ? pierStone : coreFrame;
  } else if (abs(arch - 6.0) < 0.5) {
    // 테라코타·적갈 벽돌 상가/주거
    outMatAlb = mix(vec3(0.305, 0.178, 0.134), vec3(0.268, 0.198, 0.154), bWarm) * (0.90 + 0.20 * bTone);
  } else {
    // 산업·창고 패널
    outMatAlb = vec3(0.198, 0.208, 0.220) * (0.92 + 0.16 * bTone);
  }
  if (vWallMode >= 0.30) {
    outMatAlb = mix(outMatAlb, vec3(0.225, 0.228, 0.234), 0.50);
  }

  outMatAlb *= 1.0 + crossStipple * 0.065 * crossFade + panelTone;
  outMatAlb *= 1.0 - topDrip * 0.17 - slabSeam * 0.085;
  outMatAlb *= verticalLift * (1.0 + 0.18 * parapetRim - 0.16 * corniceShadow);

  // 고층 타워(>=14층) 설비층(Mechanical Floor) 어두운 수평 루버 띠
  float mechR = bf_mechRow(bSeed, vWallCoord.w);
  if (mechR > 0.5 && massFade > 0.01) {
    float curRowF = floor(rawWall.y / ${WINDOW_CELL_M.toFixed(1)});
    if (abs(curRowF - mechR) < 0.5) {
      float louverVis = 1.0 - smoothstep(220.0, 620.0, vDistM);
      float louverSlat = 0.84 + 0.16 * sin(rawWall.y * 22.0) * louverVis;
      vec3 mechCol = vec3(0.072, 0.078, 0.088) * louverSlat;
      outMatAlb = mix(outMatAlb, mechCol, 0.86 * massFade);
    }
  }

  // 1층 하단 기단부(Plinth: 0~2.8 m) + 상가/도로면 1~2층 경계 간판·파사드 프리즈 띠
  float plinthFade = 1.0 - smoothstep(450.0, 1250.0, vDistM);
  float plinthH = vStyle > 2.5 ? 1.8 : 2.8;
  if (rawWall.y < plinthH + 0.30 && plinthFade > 0.005 && abs(arch - 1.0) > 0.5) {
    float inPlinth = 1.0 - smoothstep(plinthH - 0.14, plinthH + 0.04, rawWall.y);
    float capLip = smoothstep(plinthH - 0.20, plinthH - 0.08, rawWall.y) * (1.0 - smoothstep(plinthH - 0.04, plinthH + 0.08, rawWall.y));
    float capGroove = smoothstep(plinthH - 0.34, plinthH - 0.22, rawWall.y) * (1.0 - smoothstep(plinthH - 0.18, plinthH - 0.08, rawWall.y));
    float stoneSeam = (1.0 - smoothstep(0.02, 0.08, abs(fract(rawWall.x / 1.8 + 0.5) - 0.5) * 1.8)) * (1.0 - smoothstep(120.0, 320.0, vDistM));
    vec3 plinthCol = vec3(0.112, 0.115, 0.122) * (0.90 + 0.18 * bTone) * (1.0 - 0.16 * stoneSeam);
    outMatAlb = mix(outMatAlb, plinthCol, inPlinth * 0.76 * plinthFade);
    outMatAlb *= 1.0 + (0.10 * capLip - 0.20 * capGroove) * plinthFade;
  }
  // 도로면·상가 저층 간판/프리즈 띠 (1~2층 경계 2.9~3.45 m, 절제된 건축 파시아 색감)
  if (vWallMode < 0.30 && (vStyle > 0.5 && vStyle < 2.5 || vWallMode > 0.12) && plinthFade > 0.01 && !inCornerPier) {
    float signPick = bf_hash13(vec3(bSeed, 91.3));
    if (signPick < 0.58 && rawWall.y > 2.82 && rawWall.y < 3.48) {
      float bandM = smoothstep(2.82, 2.92, rawWall.y) * (1.0 - smoothstep(3.38, 3.48, rawWall.y));
      float bayId = floor(rawWall.x / 4.2);
      float bayH = bf_hash13(vec3(bSeed, bayId + 101.7));
      vec3 fasciaCol = bayH < 0.32 ? vec3(0.075, 0.095, 0.125)
        : (bayH < 0.62 ? vec3(0.135, 0.118, 0.102)
        : (bayH < 0.82 ? vec3(0.175, 0.092, 0.088) : vec3(0.265, 0.258, 0.242)));
      outMatAlb = mix(outMatAlb, fasciaCol, bandM * 0.72 * plinthFade);
    }
  }
  float baseContact = 1.0 - smoothstep(0.0, 0.65, rawWall.y);
  outMatAlb *= 1.0 - 0.34 * baseContact;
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
${TERRAIN_DIST_OCCLUDE_GLSL}
uniform float uWinRate, uWinGlow, uBeta, uFogExtKm, uAngstrom, uElevScale;
${DECK_LAMP_GLSL}uniform float uLampGlow; uniform vec3 uLampColor;
void main() {
  if (vStyle > 3.5) {   // 다리·고가 상판 윗면(아스팔트)의 가로등 빛 웅덩이(TERRAIN_LAMP_OUT 과 같은 식)
    float dkPool = vNormalW.y > 0.5 && vWallCoord.z > 0.1 && uLampGlow > 0.001 ? bf_deckPool(vGroundRel + uBldEyeOffset) : 0.0;
    if (dkPool < 0.004) discard;
    LightHazeAtten dkHz = lh_eval(vDistM * 0.001, 1.25, uBeta, uFogExtKm, uAngstrom, uElevScale);
    gl_FragColor = vec4(uLampColor * (dkPool * dkPool * dkHz.Tdirect + dkPool * 0.28 * dkHz.Tscatter) * uLampGlow * lh_distFalloff(vDistM) * (1.0 - smoothstep(1350.0, 1580.0, vDistM)), 1.0);
    return;
  }
  vec2 wallXY = bf_exactWallXY();
  vec2 rawFw = clamp(fwidth(vWallCoord.xy), vec2(0.0), vec2(64.0));
  vec2 dwx = clamp(dFdx(wallXY), vec2(-6.0), vec2(6.0));
  vec2 dwy = clamp(dFdy(wallXY), vec2(-6.0), vec2(6.0));
  float eyeWinFade = 1.0 - smoothstep(650.0, 950.0, uEyeHeightM);
  if (uWinGlow <= 0.001 || uWinRate <= 0.0 || vDistM > 30500.0 || eyeWinFade <= 0.001) discard;
  if (bf_isBehindTerrain(vSlantM, true)) discard;
  if (wallXY.x < 0.0 || wallXY.y < 0.0 || abs(vNormalW.y) > 0.5) discard;
  float faceRateMul = vWallMode >= 0.30 ? 0.35 : (vWallMode > 0.12 ? 1.25 : 1.0);
  float styleRate = (vStyle > 2.5 ? uWinRate * 0.15 : uWinRate) * faceRateMul;
  float totalWin = vWallCoord.z * vWallCoord.w;
  float rawQuota = totalWin * clamp(styleRate, 0.0, 1.0);
  // 저녁~초야간에는 소형 3D 벽면도 원거리 불빛과 마찬가지로 최소 점등 확률을 보장하고, 심야에는 자연 소등을 유지합니다.
  float litQuota = mix(floor(rawQuota), max(rawQuota, min(totalWin, 1.0) * step(0.15, styleRate)), smoothstep(0.02, 0.08, styleRate));
  if (litQuota < 0.05) discard;

  LightHazeAtten hz = lh_eval(vDistM * 0.001, 1.25, uBeta, uFogExtKm, uAngstrom, uElevScale);
  if (hz.alive <= 0.001) discard;
  float hazeAmt = hz.hazeAmt;

  vec2 bSeed = ${BUILDING_SEED_GLSL('vBuildPos')};
  float seedZ = bSeed.x * 1.31 + bSeed.y * 2.17;
  float bTempBias = (bf_hash13(vec3(bSeed, 79.3)) - 0.5) * 0.38 + (vStyle > 0.5 && vStyle < 1.5 ? 0.18 : 0.0);

  float pxCells = max(rawFw.x, rawFw.y) / ${WINDOW_CELL_M.toFixed(1)};
  float combinedLod = max(pxCells * 0.45, smoothstep(1800.0, 5500.0, vDistM));
  float lodBlend = smoothstep(0.25, 0.65, combinedLod);

  // 1) 근·중거리 개별 창문 (0 ~ ~4.5 km)
  vec3 nearWinOut = vec3(0.0);
  if (lodBlend < 0.999) {
    vec2 nearWallXY = wallXY;
    if (uGroundGrain > 0.5) {
      float grainR = mix(0.10, 0.25, exp(-max(vDistM * 0.001 - 1.5, 0.0) / 4.5));
      vec2 dPx = bf_grainDeltaPx(grainR, 0.0);
      nearWallXY += dwx * dPx.x + dwy * dPx.y;
    }
    float cellU = nearWallXY.x / ${WINDOW_CELL_M.toFixed(1)};
    float cellV = nearWallXY.y / ${WINDOW_CELL_M.toFixed(1)};
    float colIdx = floor(cellU), rowIdx = floor(cellV);
    float archWin = bf_archId(bSeed);
    bool nearInBounds = colIdx >= 0.0 && colIdx < vWallCoord.z && rowIdx >= 0.0 && rowIdx < vWallCoord.w && !bf_isSolidZone(nearWallXY, bSeed, archWin);
    if (nearInBounds && bf_windowIsLit(colIdx, rowIdx, bSeed, litQuota / max(1.0, totalWin))) {
      float uF = fract(cellU), vF = fract(cellV);
      vec2 cellFw = clamp(vec2(length(dwx), length(dwy)) / ${WINDOW_CELL_M.toFixed(1)}, vec2(0.02), vec2(0.85));
      float fwMax = max(cellFw.x, cellFw.y);
      float farPad = clamp(smoothstep(600.0, 2600.0, vDistM) * 0.06 + fwMax * 0.10, 0.0, 0.10);
      float aaX = clamp(max(vDistM * 0.00055, cellFw.x * 0.60) + hazeAmt * 0.26, 0.02, 0.44);
      float aaY = clamp(max(vDistM * 0.00055, cellFw.y * 0.60) + hazeAmt * 0.26, 0.02, 0.44);
      float bWinWBase = mix(0.12, 0.28, bf_hash13(vec3(bSeed, 61.3)));
      float bWinY0Base = mix(0.20, 0.34, bf_hash13(vec3(bSeed, 67.1)));
      float bWinY1Base = mix(0.74, 0.86, bf_hash13(vec3(bSeed, 71.9)));
      float bWinW = vWallMode >= 0.30 ? max(bWinWBase, 0.30) : (vWallMode > 0.12 ? min(bWinWBase, 0.08) : bWinWBase);
      float bWinY0 = vWallMode >= 0.30 ? max(bWinY0Base, 0.36) : (vWallMode > 0.12 ? min(bWinY0Base, 0.14) : bWinY0Base);
      float bWinY1 = vWallMode >= 0.30 ? min(bWinY1Base, 0.70) : (vWallMode > 0.12 ? max(bWinY1Base, 0.90) : bWinY1Base);
      float xLo = bWinW - farPad, xHi = (1.0 - bWinW) + farPad, yLo = bWinY0 - farPad, yHi = bWinY1 + farPad;
      float wx = smoothstep(xLo - aaX, xLo + aaX, uF) * (1.0 - smoothstep(xHi - aaX, xHi + aaX, uF));
      float wy = smoothstep(yLo - aaY, yLo + aaY, vF) * (1.0 - smoothstep(yHi - aaY, yHi + aaY, vF));
      float subPxFill = max(smoothstep(1400.0, 3400.0, vDistM), smoothstep(0.38, 0.88, fwMax));
      float paneCore = mix(wx * wy, 0.52, subPxFill) * mix(1.0, 0.68, hazeAmt);
      float wallBleed = 0.0, sillBounce = 0.0;
      float bleedFade = max(1.0 - smoothstep(320.0, 900.0, vDistM), hazeAmt * 0.85);
      if (bleedFade > 0.005) {
        float dPane = length(vec2(max(0.0, max(xLo - uF, uF - xHi)), max(0.0, max(yLo - vF, vF - yHi)) * 1.15));
        wallBleed = exp(-dPane * mix(9.0, 3.0, hazeAmt)) * (1.0 - smoothstep(0.0, mix(0.30, 0.46, hazeAmt), dPane)) * mix(0.16, 0.36, hazeAmt) * bleedFade;
        sillBounce = smoothstep(xLo - 0.06, xLo + 0.02, uF) * (1.0 - smoothstep(xHi - 0.02, xHi + 0.06, uF))
          * smoothstep(yLo - 0.14, yLo - 0.01, vF) * (1.0 - smoothstep(yLo - 0.01, yLo + 0.03, vF)) * 0.20 * bleedFade;
      }
      wallXY = nearWallXY;
${NEAR_WINDOW_LIGHT_GLSL}      if (max(paneCore, wallBleed + sillBounce) >= 0.006) {
        float rTone = clamp(bf_hash13(vec3(colIdx + 19.0, rowIdx + 7.0, seedZ * 1.37 + 5.0)) * 0.72 + 0.14 + bTempBias, 0.0, 1.0);
        vec3 winTint = lh_lightTint(rTone);
        float interiorGrad = 0.78 + 0.30 * clamp((vF - yLo) / max(0.05, yHi - yLo), 0.0, 1.0);
        vec3 bleedTint = winTint * vec3(1.08, 0.82, 0.58);
        vec3 finalWinCol = winTint * (paneCore * interiorGrad) * (hz.Tdirect + hz.Tscatter * 0.34)
          + bleedTint * ((wallBleed + sillBounce) * (1.0 - 0.65 * paneCore)) * (hz.Tdirect + hz.Tscatter * 0.55);
        nearWinOut = finalWinCol * lh_toneLuminance(rTone);
      }
    }
  }

  // 2) 원거리 초고층 안티앨리어싱 수평 층띠 + 상단 크라운 포인트 (~2.5 ~ 30.5 km, 무아레 0)
  vec3 farWinOut = vec3(0.0);
  float wallTotalH = max(${WINDOW_CELL_M.toFixed(1)}, vWallCoord.w * ${WINDOW_CELL_M.toFixed(1)});
  if (lodBlend > 0.001 && vWallCoord.z >= 1.0 && vWallCoord.w >= 1.0 && wallXY.y >= 0.0 && wallXY.y < wallTotalH) {
    float wallY = wallXY.y;
    float pxVm = max(rawFw.y, 0.5);
    float pxUm = max(rawFw.x, 0.5);
    float bOcc = mix(0.32, 1.55, bf_hash13(vec3(bSeed, 11.3)));
    float effRate = clamp((litQuota / max(1.0, totalWin)) * bOcc, 0.0, 0.96);

    float bandLog = clamp(log2(max(1.0, pxVm * 0.65)), 0.0, 4.0);
    float bandLo = floor(bandLog);
    float bandFr = fract(bandLog);
    float h0 = ${WINDOW_CELL_M.toFixed(1)} * exp2(bandLo);
    float h1 = h0 * 2.0;

    float idx0 = floor(wallY / h0);
    float fy0 = fract(wallY / h0);
    float prof0 = smoothstep(0.08, 0.28, fy0) * (1.0 - smoothstep(0.72, 0.92, fy0));
    prof0 = mix(prof0, 0.64, smoothstep(0.35, 0.85, pxVm / h0));
    float bRnd0 = bf_hash13(vec3(idx0 + 3.0, bSeed.x + bandLo * 13.7, bSeed.y * 1.13 + 7.0));
    float occ0 = clamp(effRate * (0.45 + 1.10 * bRnd0), 0.0, 1.0);

    float idx1 = floor(wallY / h1);
    float fy1 = fract(wallY / h1);
    float prof1 = smoothstep(0.08, 0.28, fy1) * (1.0 - smoothstep(0.72, 0.92, fy1));
    prof1 = mix(prof1, 0.64, smoothstep(0.35, 0.85, pxVm / h1));
    float bRnd1 = bf_hash13(vec3(idx1 + 3.0, bSeed.x + (bandLo + 1.0) * 13.7, bSeed.y * 1.13 + 7.0));
    float occ1 = clamp(effRate * (0.45 + 1.10 * bRnd1), 0.0, 1.0);

    float uSpan = wallXY.x / max(14.0, pxUm * 2.4);
    float uC0 = floor(uSpan);
    float hVar0 = bf_hash13(vec3(uC0 + 1.0, idx0 + 5.0, seedZ + 9.3));
    float hVar1 = bf_hash13(vec3(uC0 + 2.0, idx0 + 5.0, seedZ + 9.3));
    float horizMod = mix(0.65, 1.35, mix(hVar0, hVar1, smoothstep(0.0, 1.0, fract(uSpan))));

    float bandFill = mix(occ0 * prof0, occ1 * prof1, bandFr) * 0.78 * horizMod * mix(1.0, 0.68, hazeAmt);
    float tone0 = clamp(bf_hash13(vec3(idx0 + 19.0, bSeed.x * 0.7 + 7.0, seedZ * 1.37 + 5.0)) * 0.68 + 0.16 + bTempBias, 0.0, 1.0);
    float tone1 = clamp(bf_hash13(vec3(idx1 + 19.0, bSeed.x * 0.7 + 11.0, seedZ * 1.37 + 5.0)) * 0.68 + 0.16 + bTempBias, 0.0, 1.0);
    float farTone = mix(tone0, tone1, bandFr);
    farWinOut = lh_lightTint(farTone) * bandFill * (hz.Tdirect + hz.Tscatter * 0.34) * lh_toneLuminance(farTone);

    // 초고층(>= 55 m) 상단 건축 크라운 은은한 악센트
    float tallMask = smoothstep(55.0, 110.0, wallTotalH);
    if (tallMask > 0.001) {
      float topBandH = max(4.5, pxVm * 1.4);
      float crownEnv = smoothstep(wallTotalH - topBandH, wallTotalH - topBandH * 0.15, wallY);
      float crownEnergy = pow(min(1.0, 5.0 / topBandH), 0.55);
      float crownAmt = tallMask * crownEnv * crownEnergy * smoothstep(0.08, 0.25, styleRate) * 0.32 * mix(1.0, 0.55, hazeAmt);
      vec3 crownTint = mix(vec3(1.00, 0.88, 0.68), vec3(0.84, 0.92, 1.00), step(0.45, bf_hash13(vec3(bSeed, 89.7))));
      farWinOut += crownTint * crownAmt * (hz.Tdirect + hz.Tscatter * 0.42) * 1.74;
    }
  }

  vec3 blendedWin = mix(nearWinOut, farWinOut, lodBlend);
  if (dot(blendedWin, vec3(1.0)) <= 0.0006) discard;
  float midMatch = mix(1.45, 1.15, smoothstep(1200.0, 6500.0, vDistM));
  float paneGain = 1.40;
  float lum = uWinGlow * midMatch * paneGain * eyeWinFade * lh_distFalloff(vDistM);
  float distFade = 1.0 - smoothstep(22000.0, 30500.0, vDistM);
  float winCellMod = uGroundGrain > 0.5 ? clamp(1.0 + bf_grainCellNoise(0.7) * 0.05, 0.95, 1.05) : 1.0;
  gl_FragColor = vec4(blendedWin * lum * distFade * winCellMod, 1.0);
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
uniform float uWinRate;
uniform float uWinGlow;

layout(location = 1) out highp vec4 pc_fragColor1;
layout(location = 2) out highp vec4 pc_fragColor2;
${DECK_LAMP_GLSL + DECK_CITY_GLSL}
void main() {
  vec3 n = normalize(vNormalW);
  vec3 nLit = bf_bevelNormal(n);
  // 존재 여부 스위치가 아니라 태양/하늘 조도 대비 달빛 복사휘도의 실제 물리 비율로 음영·그림자 기여도를 결정
  float sunLum = dot(uSunRadiance, vec3(0.2126, 0.7152, 0.0722));
  float surfLum = dot(uSurfaceIrr, vec3(0.2126, 0.7152, 0.0722));
  float moonLum = dot(uMoonRadiance, vec3(0.2126, 0.7152, 0.0722));
  float moonShare = moonLum / max(max(sunLum, surfLum) + moonLum, 1e-6);

  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad),
                  sin(uSunAltRad),
                 -cos(uSunAltRad) * cos(uSunAzRad));
  float ndl = max(0.0, dot(nLit, sun));
  // 옛 그림자 흐림(-0.3°→+1.4°)은 해가 떠 있는데 이웃 건물 그림자를 지워 해질녘 아래층 벽이 "해 받음"이 됐음 → 앞 공기 번짐(지형 Frag2 와 같은 원인).
  // 그림자는 해가 떠 있는 내내 그대로, 원반(각반경 0.265°)이 지평선 아래로 가면 직달 0.
  float sunDiscUp = smoothstep(-0.00463, 0.00463, uSunAltRad);
  if (ndl > 0.0 && sunDiscUp > 0.001 && moonShare < 0.995) {
    ndl *= 1.0 - bf_neighborBuildingShadow(vGroundRel, vLocalH, vec2(sin(uSunAzRad), -cos(uSunAzRad)), max(0.002, uSunAltRad));
  }
  ndl *= sunDiscUp;
  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad),
                   sin(uMoonAltRad),
                  -cos(uMoonAltRad) * cos(uMoonAzRad));
  float moonAltFade = smoothstep(-0.02, 0.02, uMoonAltRad);
  float ndlMoon = max(0.0, dot(nLit, moon)) * moonAltFade;
  float moonShadowFade = smoothstep(-0.005, 0.025, uMoonAltRad);
  if (ndlMoon > 0.0 && moonShadowFade > 0.001 && moonShare > 0.005) {
    ndlMoon *= 1.0 - moonShadowFade * bf_neighborBuildingShadow(vGroundRel, vLocalH, vec2(sin(uMoonAzRad), -cos(uMoonAzRad)), max(0.002, uMoonAltRad));
  }

  vec2 bSeed = ${BUILDING_SEED_GLSL('vBuildPos')};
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
  vec2 nXZ = normalize(vec2(nLit.x, nLit.z) + vec2(1e-5));
  float bevelSkyLift = abs(n.y) > 0.5 ? 1.0 : (1.0 + 0.24 * max(0.0, nLit.y));
  float wallAz = 0.80 + 0.44 * dot(nXZ, cDir) + 0.18 * dot(nXZ, cPerp);
  float wallTotalH = max(${WINDOW_CELL_M.toFixed(1)}, vWallCoord.w * ${WINDOW_CELL_M.toFixed(1)});
  float wallYCur = max(0.0, vWallCoord.y);
  float topEdgeDist = max(0.0, wallTotalH - wallYCur);
  float parapetBoost = (1.0 - smoothstep(0.0, 0.65, topEdgeDist)) * 0.12;
  float heightGrad = abs(n.y) > 0.5 ? 1.0 : (0.78 + 0.30 * smoothstep(0.0, 28.0, wallYCur));
  float canyonOpen = (abs(n.y) <= 0.5 && vStyle <= 3.5) ? bf_canyonSkyOpen(vGroundRel, vLocalH, normalize(vec2(n.x, n.z) + vec2(1e-5))) : 1.0;
  float rawWallHemi = clamp((0.62 * wallAz * groundAo * heightGrad + parapetBoost) * bevelSkyLift * canyonOpen, 0.28, 1.24);
  float skyHemi = abs(n.y) > 0.5
    ? (0.96 + 0.14 * n.y)
    : rawWallHemi;   // 흐린 날 고르게 밝아지는 몫은 합성이 그 자리 구름으로(cloudGroundWallAmb)
  // 건물 전용: lit2.g(vtWet) 채널에 실제 정규화 벽면 높이(벽면: 0.02..0.90, 옥상: 0.98)를 인코딩해 볼륨 패스에 전달
  float bldHeightCode = abs(n.y) > 0.5
    ? 0.98
    : clamp(0.02 + 0.88 * clamp(wallYCur / max(9.6, min(wallTotalH, 45.0)), 0.0, 1.0), 0.02, 0.90);

  float fillGeo = clamp((dot(n, sun) + 0.6) / 1.6, 0.0, 1.0);
  float fillFlat = clamp((sin(uSunAltRad) + 0.6) / 1.6, 0.05, 1.0);
  float fill = ${TERRAIN_LOOK.cloudFill.toFixed(3)} * clamp(fillGeo / fillFlat, 0.0, 2.0);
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
  vec3 litAlb = facadeAlb * 0.78 * grayShift;
  if (abs(n.y) > 0.5) {
    litAlb *= 0.90;
  }
  if (vStyle > 3.5) litAlb = facadeAlb;   // 다리·고가 상판 및 터널 포탈
  float litDirect = clamp(mix(ndl, ndlMoon, moonShare), 0.0, 1.0);
  bool dkTop = vStyle > 3.5 && n.y > 0.5 && vWallCoord.z > 0.1;
  if (dkTop) {   // 상판 윗면은 합성에서 땅으로 다룸(밤 도시빛 · 하늘빛 색이 이어지는 도로와 같게)
    skyHemi = 1.0;
    bldHeightCode = uSurfaceWeatherValid > 0.5 && vWeatherIn > 0.5 ? clamp(texture2D(uSurfaceWeatherTex, vWeatherUv).g, 0.0, 1.0) * 0.58 : 0.0;
    if (nightW > 0.001) fill = mix(${TERRAIN_LOOK.cloudFill.toFixed(3)}, bf_deckCity(vGroundRel, bf_deckPool(vGroundRel + uBldEyeOffset)), nightW);
  }
  gl_FragColor = vec4(sqrt(clamp(litAlb, 0.0, 1.0)), litDirect);
  pc_fragColor1 = lit2Encode(skyHemi, bldHeightCode, fill);
  vec4 bldDist = terrainDistEncode(vSlantM / 1000.0);
  bldDist.b = 0.4;
  float bldWinEmit = 0.0;
  float eyeWinFade = 1.0 - smoothstep(650.0, 950.0, uEyeHeightM);
  vec2 litWallXY = bf_exactWallXY();
  vec2 litRawFw = clamp(fwidth(vWallCoord.xy), vec2(0.0), vec2(64.0));
  if (uWinGlow > 0.001 && uWinRate > 0.0 && eyeWinFade > 0.001 && abs(n.y) <= 0.5 && litWallXY.x >= 0.0 && litWallXY.y >= 0.0 && vDistM <= 30500.0) {
    float faceRateMul = vWallMode >= 0.30 ? 0.35 : (vWallMode > 0.12 ? 1.25 : 1.0);
  float styleRate = (vStyle > 2.5 ? uWinRate * 0.15 : uWinRate) * faceRateMul;
    float totalWin = vWallCoord.z * vWallCoord.w, rawQuota = totalWin * clamp(styleRate, 0.0, 1.0);
    float litQuota = mix(floor(rawQuota), max(rawQuota, min(totalWin, 1.0) * step(0.15, styleRate)), smoothstep(0.02, 0.08, styleRate));
    if (litQuota >= 0.05) {
      float litPxCells = max(litRawFw.x, litRawFw.y) / ${WINDOW_CELL_M.toFixed(1)};
      float litLod = smoothstep(0.25, 0.65, max(litPxCells * 0.45, smoothstep(1800.0, 5500.0, vDistM)));
      float nearEmit = 0.0;
      if (litLod < 0.999) {
        float cellU = litWallXY.x / ${WINDOW_CELL_M.toFixed(1)}, cellV = litWallXY.y / ${WINDOW_CELL_M.toFixed(1)};
        float colIdx = floor(cellU), rowIdx = floor(cellV);
        float archLit = bf_archId(bSeed);
        if (colIdx >= 0.0 && colIdx < vWallCoord.z && rowIdx >= 0.0 && rowIdx < vWallCoord.w && !bf_isSolidZone(litWallXY, bSeed, archLit)) {
          float seedZ = bSeed.x * 1.31 + bSeed.y * 2.17;
          if (bf_windowIsLit(colIdx, rowIdx, bSeed, litQuota / max(1.0, totalWin))) {
            float uF = fract(cellU), vF = fract(cellV);
            float wx = smoothstep(0.14, 0.24, uF) * (1.0 - smoothstep(0.76, 0.86, uF)), wy = smoothstep(0.20, 0.30, vF) * (1.0 - smoothstep(0.74, 0.84, vF));
            float paneVal = mix(wx * wy, 0.62, smoothstep(1000.0, 2800.0, vDistM)), rTone = bf_hash13(vec3(colIdx + 19.0, rowIdx + 7.0, seedZ * 1.37 + 5.0));
            nearEmit = paneVal * (0.62 + 0.38 * rTone);
          }
        }
      }
      float farEmit = 0.0;
      if (litLod > 0.001 && vWallCoord.z >= 1.0 && vWallCoord.w >= 1.0 && litWallXY.y < wallTotalH) {
        float pxVm = max(litRawFw.y, 0.5);
        float bOcc = mix(0.32, 1.55, bf_hash13(vec3(bSeed, 11.3)));
        float effRate = clamp((litQuota / max(1.0, totalWin)) * bOcc, 0.0, 0.96);
        float bandH = ${WINDOW_CELL_M.toFixed(1)} * exp2(floor(clamp(log2(max(1.0, pxVm * 0.65)), 0.0, 4.0)));
        float bIdx = floor(litWallXY.y / bandH);
        float fy = fract(litWallXY.y / bandH);
        float prof = mix(smoothstep(0.10, 0.28, fy) * (1.0 - smoothstep(0.72, 0.90, fy)), 0.66, smoothstep(0.35, 0.85, pxVm / bandH));
        float bRnd = bf_hash13(vec3(bIdx + 3.0, bSeed.x, bSeed.y * 1.13 + 7.0));
        farEmit = clamp(effRate * (0.45 + 1.10 * bRnd), 0.0, 1.0) * prof * 0.82;
      }
      bldWinEmit = clamp(mix(nearEmit, farEmit, litLod) * uWinGlow * eyeWinFade * (1.0 - smoothstep(22000.0, 30500.0, vDistM)), 0.0, 1.0);
    }
  }
  bldDist.a = bldWinEmit;${NEAR_WINDOW_LIT_GLSL}  if (dkTop) { bldDist.b = 0.0; bldDist.a = uSkyTFlat; }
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

// 연무 단일산란을 받는 시선 공기 몫(지형 hazeLitWeight 의 건물판, 2026-12-18): 그늘진 벽 · 지붕 앞의 공기는 그 표면을 가린
// 건물의 그늘을 같이 받습니다. 예전엔 몫을 늘 1 로 둬 가려진 해 둘레의 밝은 무리(전방 산란)가 그늘 건물 위에 그대로
// 얹혔음(강남 12-18 해질녘). 시선을 연무에 같은 몫씩 보태는 네 토막으로 나눠 토막 가운데 점 P 에서 해 쪽으로 쏜 빛이
// 표적 줄(표적 바로 뒤 · 그 30 m 뒤)에서 건물 높이 지도보다 낮은지 해 원반 몫으로 잽니다 — 건물 폭은 지도가 그대로 셈.
float bf_sunDiscVis(float m) {
  float x = clamp(m / 0.00463, -1.0, 1.0);
  return (acos(x) - x * sqrt(1.0 - x * x)) / 3.14159265;
}
float bf_hazeLitWeight(vec3 dir, float distM, float tgtShaded) {
  if (tgtShaded < 0.01 || uBldHeightValid < 0.5 || uSunAltRad < -0.02) return 1.0;
  float hl = length(dir.xz);
  if (hl < 1e-4) return 1.0;
  vec2 vH = dir.xz / hl;
  vec2 sH = vec2(sin(uSunAzRad), -cos(uSunAzRad));
  float cosDphi = dot(vH, sH);
  float te = dir.y / hl;
  float tanA = tan(clamp(uSunAltRad, 0.0, 1.5));
  float Td = dot(vec3(0.2126, 0.7152, 0.0722), atm_aerialTransmittance(distM / 1000.0, 0.0, uBeta, uAngstrom, uElevScale));
  float lnTd = log(clamp(Td, 1e-4, 0.9999));
  float w = 0.0;
  for (int i = 0; i < 4; i++) {
    float q = (float(i) + 0.5) / 4.0;
    float sM = distM * log(1.0 - q * (1.0 - exp(lnTd))) / lnTd;
    float dh = max(0.0, distM - sM) * hl;
    vec2 gP = vGroundRel - vH * dh;
    float zP = vLocalH - dh * te;                      // P 의 높이(표적 바닥 기준)
    float t1 = max(0.0, dh * cosDphi) + 4.0;
    float t2 = t1 + 30.0;
    float m1 = atan(bf_sampleBldHeight(gP + sH * t1) - zP, t1);
    float m2 = atan(bf_sampleBldHeight(gP + sH * t2) - zP, t2);
    w += bf_sunDiscVis(max(m1, m2) - uSunAltRad);
  }
  return mix(1.0, w / 4.0, clamp(tgtShaded, 0.0, 1.0));
}

void main() {
  if (uDepthOnly > 0.5) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  vec3 n = normalize(vNormalW);
  vec3 nLit = bf_bevelNormal(n);
  float cloudT = clamp(1.0 - uOvercast, 0.05, 1.0);
  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad),
                  sin(uSunAltRad),
                 -cos(uSunAltRad) * cos(uSunAzRad));
  float ndlSunRaw = max(0.0, dot(nLit, sun));
  float ndl = ndlSunRaw;
  if (ndl > 0.0 && uSunAltRad > 0.002 && dot(uSunRadiance, vec3(1.0)) > 1e-4) {
    ndl *= 1.0 - bf_neighborBuildingShadow(vGroundRel, vLocalH, vec2(sin(uSunAzRad), -cos(uSunAzRad)), uSunAltRad);
  }
  // 표적이 해를 못 받는 정도(등진 면 · 이웃 건물 그늘) — 아래 공기원근의 연무 단일산란 몫(bf_hazeLitWeight)에 씀
  float bldTgtShaded = (ndlSunRaw > 1e-4 ? 1.0 - ndl / ndlSunRaw : 1.0);

  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad),
                   sin(uMoonAltRad),
                  -cos(uMoonAltRad) * cos(uMoonAzRad));
  float ndlMoon = max(0.0, dot(nLit, moon)) * cloudT;
  float moonLum = dot(uMoonRadiance, vec3(0.2126, 0.7152, 0.0722));
  float moonShare = moonLum / max(max(dot(uSunRadiance, vec3(0.2126, 0.7152, 0.0722)), dot(uSurfaceIrr, vec3(0.2126, 0.7152, 0.0722))) + moonLum, 1e-6);
  if (ndlMoon > 0.0 && uMoonAltRad > 0.002 && moonShare > 0.005) {
    ndlMoon *= 1.0 - bf_neighborBuildingShadow(vGroundRel, vLocalH, vec2(sin(uMoonAzRad), -cos(uMoonAzRad)), uMoonAltRad);
  }
  float sunUp = max(0.0, sin(uSunAltRad));
  float moonUp = max(0.0, sin(uMoonAltRad));
  vec3 directFlat = (uSunRadiance * sunUp + uMoonRadiance * moonUp) / 3.14159265;
  vec3 skyIrr = max(vec3(0.0), uSurfaceIrr - directFlat);
  vec3 directLit = (uSunRadiance * ndl * cloudT + uMoonRadiance * ndlMoon) / 3.14159265;

  // 건물 씨앗 + 타입별 외장 스타일 (0=아파트/주거, 1=오피스/커튼월, 2=상가/벽돌·석재, 3=창고/산업)
  vec2 bSeed = ${BUILDING_SEED_GLSL('vBuildPos')};
  float bTone = fract(sin(dot(bSeed, vec2(127.1, 311.7))) * 43758.5453);
  float bWarm = fract(sin(dot(bSeed, vec2(269.5, 183.3))) * 43758.5453);
  float detailFade = (1.0 - smoothstep(320.0, 680.0, vDistM)) * (1.0 - smoothstep(140.0, 340.0, uEyeHeightM));

  vec3 alb;
  float glassMask;
  float groundAo;
  bf_facadeMaterial(n, bSeed, bTone, bWarm, detailFade, alb, glassMask, groundAo);

  vec2 cDir = normalize(uCityDirXZ + vec2(1e-5));
  vec2 cPerp = vec2(-cDir.y, cDir.x);
  vec2 nXZ = normalize(vec2(nLit.x, nLit.z) + vec2(1e-5));
  float isWall = 1.0 - step(0.5, abs(n.y));
  float wallHFrac = clamp(max(0.0, vWallCoord.y) / 28.0, 0.0, 1.0);
  float wallAz = isWall < 0.5 ? 1.0 : (0.92 + 0.30 * dot(nXZ, cDir) + 0.14 * dot(nXZ, cPerp));
  float heightGrad = isWall < 0.5 ? 1.0 : (0.82 + 0.26 * smoothstep(0.0, 26.0, max(0.0, vWallCoord.y)));
  float canyonOpen = (isWall > 0.5 && vStyle <= 3.5) ? bf_canyonSkyOpen(vGroundRel, vLocalH, normalize(vec2(n.x, n.z) + vec2(1e-5))) : 1.0;
  float hemi = max((0.72 + 0.28 * nLit.y) * wallAz * heightGrad * canyonOpen, 0.40);

  // Townscaper 스타일: 상부 차가운 하늘 반구광 + 하부 따뜻한 지면 반사광 분리
  vec3 coolSkyIrr = skyIrr * mix(vec3(1.0), vec3(0.92, 0.97, 1.08), isWall * wallHFrac);
  // 그늘면이 받는 간접광(2026-12-02, 사용자: 그늘도 하늘 · 대기 반사 · 산란광이 들어와 어둡되 안 보일 정도는 아님):
  //   ① 지면 반사 — 지면(반사율 ~0.2)이 받은 하늘 + 직달이 벽을 향해 되비춤(벽이 지면을 보는 시야 계수 ~0.5 → 0.1 × (하늘 + 직달)). 높이에 따라 줄되 꼭대기에서도 절반은 남김.
  //   ② 이웃 건물 벽 · 지붕이 서로 되비추는 다중 반사 — 협곡에선 하늘빛의 ~12 % 가 더 들어옴(상수로).
  vec3 warmBounceIrr = (skyIrr * 0.30 + directFlat * 0.20) * vec3(1.16, 0.98, 0.78) * (1.0 - 0.45 * wallHFrac) * isWall;
  vec3 interRefl = (skyIrr * 0.12 + directFlat * 0.04) * vec3(1.04, 1.0, 0.94) * isWall;
  vec3 col = alb * groundAo * ((coolSkyIrr + directLit) * hemi + (warmBounceIrr + interRefl) * mix(0.65, 1.0, canyonOpen));

  // Sky·Firewatch 스타일: 역광·박명 스치는 프레넬 림라이트
  vec3 viewRay = normalize(vViewDir);
  float cosVS = clamp(dot(viewRay, sun), 0.0, 1.0);
  float rimEdge = clamp(1.0 - max(0.0, dot(nLit, -viewRay)), 0.0, 1.0);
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
      max(0.001, uBeta), max(0.1, uAngstrom), max(0.1, uElevScale), max(50.0, uOzoneDU), vec3(bf_hazeLitWeight(dir, vDistM, bldTgtShaded))), vec3(0.0));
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

