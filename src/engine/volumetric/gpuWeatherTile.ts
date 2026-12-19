/**
 * gpuWeatherTile.ts — GPU FBO 기반 2D 날씨 타일(`tWeather`, 256×256 RGBA8) 실시간 합성기.
 *
 * ## 왜 GPU FBO 날씨 타일인가
 * 기존 CPU/C++(`makeGenusWeather` / `native-bake`) 경로는 구름 종류·운량 변경 시 256×256 4채널 타일을
 * CPU 에서 생성하고 `texImage2D` 로 GPU 에 업로드해야 하므로 장면 전환·타임라인 스크럽 시 수십~수백 ms 의
 * 지연과 프리워밍 캐시 부담이 생깁니다.
 *
 * 이 모듈은 `256×256` `WebGLRenderTarget`(`RepeatWrapping`, `LinearMipMapLinearFilter`, `generateMipmaps = true`)
 * 위에서 단 1회의 fullscreen pass(< 0.5 ms)로 4개 RGBA 채널(저·중·상·모루 층)의 주기적 타일 구름 밀도장을
 * GPU 에서 직접 합성합니다:
 * - **CPU→GPU 텍스처 업로드 0회**
 * - **`readPixels` 0회** (거시 운량 문턱표 `macroThresholdTable` 은 균등 순위 분포에서 해석적 역변환으로 `< 0.01 ms` 계산)
 * - **덮인 넓이 = 목표 운량(정확)**: 원시장을 64×64 로 먼저 그리고(raw 패스), 그 타일 자신의 누적분포를
 *   128칸 표로 GPU 에서 세어(CDF 패스) 순위로 바꿉니다. 예전의 종별 추정 평균·표준편차 정규화는
 *   권운 운량 0.5 → 실제 11%, 0.7 → 44% 처럼 크게 어긋났습니다(2026-12-19 측정). 표가 없으면 예전 근사로 대체.
 * - **구름 패스 추가 샘플러 0개** (기존 `tWeather` / `localWeatherTexture` 슬롯 그대로 바인딩)
 * - **모든 11종 구름(cu·cg·cb·cbanvil·sc·ac·ci·st·as·ns·cs) + 기본 fBm** 의 엄밀한 1-주기 무이음매(tileable) 합성
 */
import {
  ClampToEdgeWrapping,
  LinearFilter,
  LinearMipMapLinearFilter,
  Mesh,
  NearestFilter,
  NoColorSpace,
  OrthographicCamera,
  PlaneGeometry,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Texture,
  UnsignedByteType,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { GENUS, type GenusKey, type GenusLayer } from './cloudGenus';
import { flowParam } from './cloudFlowShader';
import { MACRO_LUT_N } from './macroShader';
import type { WeatherPlan } from './volumetricSceneCore';

const GENUS_TYPE_ID: Record<GenusKey, number> = {
  cu: 1,
  cg: 2,
  cb: 3,
  cbanvil: 4,
  sc: 5,
  ac: 6,
  ci: 7,
  st: 8,
  as: 9,
  ns: 10,
  cs: 11,
};

const WEATHER_TILE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const WEATHER_TILE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

// 4개 RGBA 채널(레인 0..3) 파라미터 패킹 (샘플러 0개)
uniform vec4 uCover;      // 채널별 목표 운량 [0..1]
uniform vec4 uGenusType;  // 0=plain, 1=cu, 2=cg, 3=cb, 4=cbanvil, 5=sc, 6=ac, 7=ci, 8=st, 9=as, 10=ns, 11=cs
uniform vec4 uSeed;       // 채널별 씨앗
uniform vec4 uWindCos;    // 바람 방향 cos(rad)
uniform vec4 uWindSin;    // 바람 방향 sin(rad)
uniform vec4 uScale;      // 기본 공간 주기(정수 근사, 타일당 반복 횟수)
uniform vec4 uDPow;       // 활성 밀도 지수 (domePow / densPow)
uniform vec4 uVeil;       // 권운/층운 베일 혼합 비중 [0..1]
uniform vec4 uTurb;       // 대기 불안정·시어 기반 난류 강도 [0..1]
uniform vec4 uWaveCoh;    // 안정·적정 시어 기반 국지 파상운 정렬도 [0..1]

#ifndef RAW_PASS
uniform sampler2D uCdf;   // 채널별 원시장 누적분포표(128칸, x = 원시값)
uniform float uUseCdf;    // 1 = 타일 실측 누적분포, 0 = 예전 정규 근사
#endif

const float TAU = 6.28318530718;

float fastTanh(float x) {
  float e = exp(2.0 * clamp(x, -6.0, 6.0));
  return (e - 1.0) / (e + 1.0);
}

// 표준정규 CDF 근사 (최대 오차 < 0.0004): fBm/보로노이 원시장을 Uniform(0,1) 순위로 변환
float normalCdf(float z) {
  return 0.5 + 0.5 * fastTanh(0.79788456 * z * (1.0 + 0.044715 * z * z));
}

// 엄밀한 정수 주기 해시 (음수 좌표 포함 무이음매 래핑)
vec2 wrapCell(vec2 p, float period) {
  return mod(mod(p, period) + period, period);
}

float hash21p(vec2 p, float period, float seed) {
  vec2 w = wrapCell(p, period);
  vec3 p3 = fract(vec3(w.xyx) * vec3(0.1031, 0.1030, 0.0973) + seed * 0.137);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22p(vec2 p, float period, float seed) {
  vec2 w = wrapCell(p, period);
  vec3 p3 = fract(vec3(w.xyx) * vec3(0.1031, 0.1030, 0.0973) + seed * 0.173);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

// 1-주기 값 잡음 (period 는 양의 정수)
float vnoiseP(vec2 uv, float period, float seed) {
  vec2 p = uv * period;
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21p(i, period, seed);
  float b = hash21p(i + vec2(1.0, 0.0), period, seed);
  float c = hash21p(i + vec2(0.0, 1.0), period, seed);
  float d = hash21p(i + vec2(1.0, 1.0), period, seed);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// 4-옥타브 1-주기 fBm
float fbm4P(vec2 uv, float baseP, float seed) {
  float p = max(2.0, floor(baseP + 0.5));
  float s = 0.0;
  s += 0.5333 * vnoiseP(uv, p, seed);
  s += 0.2667 * vnoiseP(uv, p * 2.0, seed + 17.3);
  s += 0.1333 * vnoiseP(uv, p * 4.0, seed + 39.1);
  s += 0.0667 * vnoiseP(uv, p * 8.0, seed + 71.7);
  return s;
}

// 1-주기 도메인 워프 벡터 (비발산 흐름 섭동 근사)
vec2 domainWarpP(vec2 uv, float baseP, float seed, float amp) {
  float wx = fbm4P(uv, baseP, seed + 101.0) - 0.5;
  float wy = fbm4P(uv + vec2(0.37, 0.61), baseP, seed + 211.0) - 0.5;
  return vec2(wx, wy) * amp;
}

// 1-주기 보로노이 돔 (적운·적란운·층적운 덩어리 핵)
float voronoiDomeP(vec2 uv, float baseP, float seed, float jitter) {
  float period = max(2.0, floor(baseP + 0.5));
  vec2 p = uv * period;
  vec2 i0 = floor(p);
  vec2 f0 = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 nb = vec2(float(dx), float(dy));
      vec2 rnd = hash22p(i0 + nb, period, seed);
      vec2 pt = nb + 0.5 + (rnd - 0.5) * jitter;
      float dist = length(pt - f0);
      if (dist < d1) {
        d2 = d1;
        d1 = dist;
      } else if (dist < d2) {
        d2 = dist;
      }
    }
  }
  // 돔 중심 = 1, 셀 경계 = 0 (부드러운 뭉게구름 실루엣)
  float dome = 1.0 - smoothstep(0.05, 0.78, d1);
  float ridge = smoothstep(0.0, 0.35, d2 - d1);
  return mix(dome, dome * (0.65 + 0.35 * ridge), 0.35);
}

// 엄밀한 1-주기 방향성 파동 (정수 파수 투영으로 임의 바람 각도에서도 경계 이음매 0)
float directionalWaveP(vec2 uv, vec2 dir, float freq, float phase) {
  vec2 k = floor(dir * freq + 0.5);
  if (dot(k, k) < 0.5) k = vec2(1.0, 0.0);
  return 0.5 + 0.5 * sin(TAU * dot(uv, k) + phase);
}

float evalChannel(vec2 uv, float cover, int gType, float seed, vec2 windDir, float scale, float dPow, float veil, float turb, float waveCoh, vec4 lane) {
  if (cover <= 0.001) return 0.0;

  vec2 wPerp = vec2(-windDir.y, windDir.x);
  float turbN = clamp(turb, 0.0, 1.0);
  float warpScale = mix(0.65, 2.20, turbN);
  // 국지 중력파 패킷 봉투: 파상운 조건이 맞아도 하늘 전체에 평행 줄무늬를 깔지 않고 국지 패치에서만 발현
  float wavePatch = smoothstep(0.36, 0.72, fbm4P(uv + vec2(0.19, 0.43), 2.0, seed + 163.0));
  float effWave = clamp(waveCoh, 0.0, 1.0) * (0.18 + 0.82 * wavePatch);
  vec2 turbShift = domainWarpP(uv + vec2(0.53, 0.27), 5.0, seed + 191.0, 0.045 * turbN);

  float raw = 0.5;
  float meanV = 0.5;
  float stdV = 0.125;

  if (gType == 0) {
    // Plain fBm
    raw = fbm4P(uv + turbShift * 0.6, scale, seed);
    meanV = 0.50;
    stdV = 0.120;
  } else if (gType == 1) {
    // cu: 적운 — 중규모 보로노이 돔 + 난류 비례 도메인 워프된 뭉게 로브 + 수분장 변조
    vec2 wuv = uv + domainWarpP(uv, 3.0, seed + 5.0, 0.08 * warpScale) + turbShift;
    float dome = voronoiDomeP(wuv, scale, seed, mix(0.78, 0.96, turbN));
    float lobe = fbm4P(wuv, scale, seed + 31.0);
    float moist = fbm4P(uv, 2.0, seed + 67.0);
    raw = dome * 0.52 + lobe * 0.28 + moist * 0.20;
    meanV = 0.48;
    stdV = 0.145;
  } else if (gType == 2) {
    // cg: 웅대적운 — 더 굵은 대류 탑 + 강한 다중 로브 워프
    vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 9.0, 0.10 * warpScale) + turbShift;
    float dome = voronoiDomeP(wuv, max(3.0, scale * 0.78), seed, mix(0.82, 0.98, turbN));
    float turret = voronoiDomeP(wuv, scale * 1.5, seed + 19.0, mix(0.78, 0.96, turbN));
    float lobe = fbm4P(wuv, scale, seed + 43.0);
    raw = dome * 0.48 + turret * 0.22 + lobe * 0.30;
    meanV = 0.49;
    stdV = 0.140;
  } else if (gType == 3) {
    // cb: 적란운 — 거대 대류 코어 + 광역 유입 수분 띠
    vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 13.0, 0.11 * warpScale) + turbShift;
    float core = voronoiDomeP(wuv, max(2.0, scale * 0.55), seed, mix(0.74, 0.94, turbN));
    float shelf = fbm4P(wuv, 3.0, seed + 53.0);
    raw = core * 0.62 + shelf * 0.38;
    meanV = 0.47;
    stdV = 0.165;
  } else if (gType == 4) {
    // cbanvil: 적란운 모루 — 안정·시어 조건에서만 상층 플룸 줄무늬가 살아나고, 평소엔 등방성 난류 에디로 대체
    vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 13.0, 0.09 * warpScale) + turbShift * 0.8;
    float core = voronoiDomeP(wuv, max(2.0, scale * 0.55), seed, mix(0.72, 0.92, turbN));
    float plume = directionalWaveP(wuv, wPerp, 3.0, seed * 1.7);
    float eddy = fbm4P(wuv + vec2(0.23, 0.17), 4.0, seed + 173.0);
    float wisp = fbm4P(wuv, 4.0, seed + 83.0);
    float wPlume = 0.20 * effWave;
    raw = core * 0.50 + plume * wPlume + eddy * (0.20 - wPlume) + wisp * 0.30;
    meanV = 0.49;
    stdV = 0.150;
  } else if (gType == 5) {
    // sc: 층적운 — 기본은 난류로 뒤섞인 등방성 세포, 안정·적정 시어 패치에서만 파상 롤 발현
    vec2 wuv = uv + domainWarpP(uv, 3.0, seed + 23.0, 0.075 * warpScale) + turbShift;
    float cell = voronoiDomeP(wuv, scale, seed, mix(0.68, 0.95, turbN));
    float roll = directionalWaveP(wuv, wPerp, max(4.0, scale * 0.85), seed * 2.1);
    float eddy = fbm4P(wuv + vec2(0.31, 0.19), max(4.0, scale * 0.85), seed + 149.0);
    float sheet = fbm4P(uv + turbShift * 0.5, 3.0, seed + 47.0);
    float wRoll = 0.20 * effWave;
    raw = cell * 0.45 + roll * wRoll + eddy * (0.20 - wRoll) + sheet * 0.35;
    meanV = 0.50;
    stdV = 0.135;
  } else if (gType == 6) {
    // ac: 고적운 — 평소엔 불규칙한 양떼구름 패치, 정적 안정+적정 시어 패치에서만 잔물결(undulatus) 발현
    vec2 wuv = uv + domainWarpP(uv, 4.0, seed + 29.0, 0.06 * warpScale) + turbShift;
    float cell = voronoiDomeP(wuv, scale, seed, mix(0.64, 0.95, turbN));
    float ripple = directionalWaveP(wuv, wPerp, max(6.0, scale * 1.1), seed * 1.3);
    float eddy = fbm4P(wuv + vec2(0.41, 0.29), max(5.0, scale * 0.9), seed + 157.0);
    float patchM = fbm4P(uv + turbShift * 0.5, 3.0, seed + 61.0);
    float wRip = 0.24 * effWave;
    raw = cell * 0.44 + ripple * wRip + eddy * (0.24 - wRip) + patchM * 0.32;
    meanV = 0.50;
    stdV = 0.132;
  } else if (gType == 7) {
    // ci: 권운 — S자 곡선 도메인 워프 + 난류·파동 정렬도에 따라 깃털 줄무늬 강도 조절 + 베일 혼합
    vec2 swarp = domainWarpP(uv, 2.0, seed + 37.0, 0.14 * mix(0.85, 1.55, turbN));
    vec2 wuv = uv + swarp + turbShift * 0.7;
    float streak1 = directionalWaveP(wuv, wPerp, max(5.0, scale * 1.15), seed * 3.1);
    float streak2 = directionalWaveP(wuv + swarp * 0.5, wPerp, max(9.0, scale * 2.1), seed * 5.7);
    float along = directionalWaveP(wuv, windDir, 2.0, seed * 1.9);
    float fibrilIso = fbm4P(wuv, max(4.0, scale * 0.85), seed + 89.0);
    // 낙하 줄(fallstreak) 섬유: 얼음 결정이 떨어지며 시어에 끌려 바람 방향으로 가늘게 늘어남.
    // 정수 격자 사상(바람 가로 6배 · 세로 1배)이라 1-주기 그대로, S자 워프(wuv)가 갈고리를 굽힘
    vec2 aI = floor(wPerp * 6.0 + 0.5);
    vec2 bI = floor(windDir + 0.5);
    if (abs(aI.x * bI.y - aI.y * bI.x) < 0.5) bI = abs(aI.x) > abs(aI.y) ? vec2(0.0, 1.0) : vec2(1.0, 0.0);
    float fiber = fbm4P(vec2(dot(wuv, aI), dot(wuv, bI)), 2.0, seed + 97.0);
    float fibril = mix(fibrilIso, fiber, 0.75);
    float ciCoh = mix(0.38, 0.92, clamp(0.32 + 0.68 * effWave - 0.32 * turbN, 0.0, 1.0));
    float wS1 = 0.40 * ciCoh;
    float wS2 = 0.22 * ciCoh;
    float feather = (streak1 * wS1 + streak2 * wS2 + fibril * (1.0 - wS1 - wS2)) * (0.72 + 0.28 * mix(0.5, along, ciCoh));
    float veilSheet = fbm4P(uv, 2.0, seed + 131.0);
    raw = mix(feather, veilSheet, clamp(veil, 0.0, 0.75));
    meanV = 0.46;
    stdV = 0.135;
  } else if (gType == 8) {
    // st: 층운 — 부드러운 광역 수분 시트 + 완만한 저주파 기복
    vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 41.0, 0.06 * warpScale) + turbShift * 0.6;
    float base = fbm4P(wuv, 2.0, seed);
    float fine = fbm4P(uv + turbShift * 0.4, 5.0, seed + 73.0);
    raw = base * 0.72 + fine * 0.28;
    meanV = 0.50;
    stdV = 0.115;
  } else if (gType == 9) {
    // as: 고층운 — 매끈한 광역 시트 + 안정 조건에서만 은은한 바람 결 줄무늬
    vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 59.0, 0.07 * warpScale) + turbShift * 0.6;
    float base = fbm4P(wuv, 3.0, seed);
    float stria = directionalWaveP(wuv, wPerp, 4.0, seed * 2.3);
    float eddy = fbm4P(wuv + vec2(0.17, 0.39), 4.0, seed + 179.0);
    float wStria = 0.20 * effWave;
    raw = base * 0.80 + stria * wStria + eddy * (0.20 - wStria);
    meanV = 0.50;
    stdV = 0.118;
  } else if (gType == 10) {
    // ns: 난층운 — 두꺼운 광역 비구름 시트 + 국지 강수 띠 / 등방성 난류 변조
    vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 79.0, 0.08 * warpScale) + turbShift * 0.8;
    float base = fbm4P(wuv, 2.0, seed);
    float band = directionalWaveP(wuv, wPerp, 3.0, seed * 1.1);
    float eddy = fbm4P(wuv + vec2(0.29, 0.13), 4.0, seed + 181.0);
    float cell = voronoiDomeP(wuv, 4.0, seed + 97.0, mix(0.72, 0.94, turbN));
    float wBand = 0.22 * effWave;
    raw = base * 0.58 + band * wBand + eddy * (0.22 - wBand) + cell * 0.20;
    meanV = 0.50;
    stdV = 0.125;
  } else {
    // cs (11): 권층운 — 극도로 부드러운 상층 막 + 미세 바람 결
    vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 109.0, 0.05 * warpScale) + turbShift * 0.5;
    float base = fbm4P(wuv, 2.0, seed);
    float sheen = directionalWaveP(wuv, wPerp, 3.0, seed * 2.9);
    float eddy = fbm4P(wuv + vec2(0.37, 0.11), 3.0, seed + 193.0);
    float wSheen = 0.15 * effWave;
    raw = base * 0.85 + sheen * wSheen + eddy * (0.15 - wSheen);
    meanV = 0.50;
    stdV = 0.112;
  }

#ifdef RAW_PASS
  return clamp(raw, 0.0, 1.0);
#else
  // 순위 변환: 이 타일 원시장의 실측 누적분포로 덮인 넓이가 정확히 cover 가 되게 한다
  float u = uUseCdf > 0.5
    ? dot(texture2D(uCdf, vec2((clamp(raw, 0.0, 1.0) * 127.0 + 0.5) / 128.0, 0.5)), lane)
    : clamp(normalCdf((raw - meanV) / max(stdV, 0.05)), 0.0, 1.0);
  float thr = 1.0 - clamp(cover, 0.0, 1.0);
  if (u <= thr) return 0.0;
  float t = clamp((u - thr) / max(cover, 1e-4), 0.0, 1.0);
  return pow(t, max(0.15, dPow));
#endif
}

void main() {
  float r = evalChannel(vUv, uCover.x, int(uGenusType.x + 0.5), uSeed.x, vec2(uWindCos.x, uWindSin.x), uScale.x, uDPow.x, uVeil.x, uTurb.x, uWaveCoh.x, vec4(1.0, 0.0, 0.0, 0.0));
  float g = evalChannel(vUv, uCover.y, int(uGenusType.y + 0.5), uSeed.y, vec2(uWindCos.y, uWindSin.y), uScale.y, uDPow.y, uVeil.y, uTurb.y, uWaveCoh.y, vec4(0.0, 1.0, 0.0, 0.0));
  float b = evalChannel(vUv, uCover.z, int(uGenusType.z + 0.5), uSeed.z, vec2(uWindCos.z, uWindSin.z), uScale.z, uDPow.z, uVeil.z, uTurb.z, uWaveCoh.z, vec4(0.0, 0.0, 1.0, 0.0));
  float a = evalChannel(vUv, uCover.w, int(uGenusType.w + 0.5), uSeed.w, vec2(uWindCos.w, uWindSin.w), uScale.w, uDPow.w, uVeil.w, uTurb.w, uWaveCoh.w, vec4(0.0, 0.0, 0.0, 1.0));
  gl_FragColor = vec4(r, g, b, a);
}
`;

// 누적분포 패스: 칸 i(원시값 i/127) 이하인 raw 표본(64×64)의 비율을 4채널 동시에 센다
const WEATHER_CDF_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uRaw;
void main() {
  // raw 는 8비트로 반올림돼 저장되므로 반 칸 내려 비교해야 치우침이 없다
  float v = floor(vUv.x * 128.0) / 127.0 - 0.5 / 255.0;
  vec4 cnt = vec4(0.0);
  for (int i = 0; i < 4096; i++) {
    vec2 xy = vec2(mod(float(i), 64.0), floor(float(i) / 64.0));
    cnt += step(texture2D(uRaw, (xy + 0.5) / 64.0), vec4(v));
  }
  gl_FragColor = cnt / 4096.0;
}
`;

function defaultScaleForGenus(g: GenusKey | null): number {
  switch (g) {
    case 'cu': return 6;
    case 'cg': return 5;
    case 'cb': return 3;
    case 'cbanvil': return 3;
    case 'sc': return 7;
    case 'ac': return 10;
    case 'ci': return 5;
    case 'st': return 3;
    case 'as': return 3;
    case 'ns': return 3;
    case 'cs': return 2;
    default: return 6;
  }
}

export function gpuTileDPowOf(layer: GenusLayer | null, useFlow: boolean): number {
  if (!layer) return 0.85;
  if (useFlow && flowParam(layer, 'flow', 0) > 0) {
    return Math.max(0.25, Math.min(2.2, flowParam(layer, 'densPow', 0.7)));
  }
  const gp = GENUS[layer.genus];
  return Math.max(0.25, Math.min(2.2, layer.opts?.domePow ?? gp?.domePow ?? 0.7));
}

/**
 * GPU 합성 타일(정규 CDF → `pow(t, dPow)`)의 해석적 거시 운량 문턱표(`macroThresholdTable` 동치).
 * `P(d > s) = C * (1 - s^(1/dPow)) = target` 의 정확한 역함수 `s = (1 - target / C)^dPow` 를
 * CPU 에서 `< 0.01 ms` 로 계산해 `readPixels` 를 완전히 제거합니다.
 */
export function analyticalMacroThresholdTable(
  tileCover: number,
  dPow = 0.7,
  out: Float32Array = new Float32Array(MACRO_LUT_N),
): Float32Array {
  const c = Math.max(0, Math.min(1, tileCover));
  const p = Math.max(0.15, Math.min(3.0, dPow));
  for (let i = 0; i < MACRO_LUT_N; i++) {
    const target = i / (MACRO_LUT_N - 1);
    if (c <= 1e-6) { out[i] = 1; continue; }
    if (target >= c - 1e-9) { out[i] = 0; continue; }
    if (target <= 0) { out[i] = 1; continue; }
    out[i] = Math.pow(Math.max(0, 1 - target / c), p);
  }
  return out;
}

export interface GpuWeatherTile {
  readonly active: boolean;
  readonly size: number;
  readonly texture: Texture | null;
  readonly lastKey: string | null;
  /** `plan` 의 4개 RGBA 채널 날씨 타일을 GPU FBO 에 1패스로 합성합니다(동일 키는 즉시 재사용). */
  render(renderer: WebGLRenderer, plan: WeatherPlan, weatherPeriod?: number): Texture | null;
  /** GPU 리소스 해제 */
  dispose(): void;
}

export function createGpuWeatherTile(_renderer: WebGLRenderer, size = 256): GpuWeatherTile {
  const tileSize = Math.max(128, Math.min(512, Math.round(size)));
  let active = false;
  let lastKey: string | null = null;

  let rt: WebGLRenderTarget | null = null;
  let tileScene: Scene | null = null;
  let tileCam: OrthographicCamera | null = null;
  let tileMat: ShaderMaterial | null = null;
  let tileQuad: Mesh | null = null;
  let rawRt: WebGLRenderTarget | null = null;
  let cdfRt: WebGLRenderTarget | null = null;
  let rawMat: ShaderMaterial | null = null;
  let cdfMat: ShaderMaterial | null = null;
  const uUseCdf = { value: 0 };

  const uCover = new Vector4();
  const uGenusType = new Vector4();
  const uSeed = new Vector4();
  const uWindCos = new Vector4(1, 1, 1, 1);
  const uWindSin = new Vector4(0, 0, 0, 0);
  const uScale = new Vector4(6, 6, 6, 6);
  const uDPow = new Vector4(0.7, 0.7, 0.7, 0.7);
  const uVeil = new Vector4(0, 0, 0, 0);
  const uTurb = new Vector4(0.45, 0.45, 0.45, 0.45);
  const uWaveCoh = new Vector4(0.15, 0.15, 0.15, 0.15);

  try {
    rt = new WebGLRenderTarget(tileSize, tileSize, {
      format: RGBAFormat,
      type: UnsignedByteType,
      minFilter: LinearMipMapLinearFilter,
      magFilter: LinearFilter,
      wrapS: RepeatWrapping,
      wrapT: RepeatWrapping,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: true,
    });
    rt.texture.colorSpace = NoColorSpace;

    tileCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    tileScene = new Scene();
    tileMat = new ShaderMaterial({
      vertexShader: WEATHER_TILE_VERT,
      fragmentShader: WEATHER_TILE_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uCover: { value: uCover },
        uGenusType: { value: uGenusType },
        uSeed: { value: uSeed },
        uWindCos: { value: uWindCos },
        uWindSin: { value: uWindSin },
        uScale: { value: uScale },
        uDPow: { value: uDPow },
        uVeil: { value: uVeil },
        uTurb: { value: uTurb },
        uWaveCoh: { value: uWaveCoh },
        uCdf: { value: null },
        uUseCdf,
      },
    });
    try {
      const small = { format: RGBAFormat, type: UnsignedByteType, depthBuffer: false, stencilBuffer: false, generateMipmaps: false, wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping };
      rawRt = new WebGLRenderTarget(64, 64, { ...small, minFilter: NearestFilter, magFilter: NearestFilter });
      cdfRt = new WebGLRenderTarget(128, 1, { ...small, minFilter: LinearFilter, magFilter: LinearFilter });
      rawRt.texture.colorSpace = cdfRt.texture.colorSpace = NoColorSpace;
      rawMat = new ShaderMaterial({
        vertexShader: WEATHER_TILE_VERT, fragmentShader: WEATHER_TILE_FRAG, defines: { RAW_PASS: 1 },
        depthTest: false, depthWrite: false, uniforms: tileMat.uniforms,
      });
      cdfMat = new ShaderMaterial({
        vertexShader: WEATHER_TILE_VERT, fragmentShader: WEATHER_CDF_FRAG,
        depthTest: false, depthWrite: false, uniforms: { uRaw: { value: rawRt.texture } },
      });
      tileMat.uniforms.uCdf.value = cdfRt.texture;
      uUseCdf.value = 1;
    } catch {
      uUseCdf.value = 0;
    }
    tileQuad = new Mesh(new PlaneGeometry(2, 2), tileMat);
    tileQuad.frustumCulled = false;
    tileScene.add(tileQuad);
    active = true;
  } catch {
    active = false;
    rt?.dispose();
    rt = null;
  }

  return {
    get active() {
      return active;
    },
    get size() {
      return tileSize;
    },
    get texture() {
      return active && rt ? rt.texture : null;
    },
    get lastKey() {
      return lastKey;
    },
    render(renderer, plan, weatherPeriod = 16) {
      if (!active || !rt || !tileScene || !tileCam || !tileMat) return null;
      if (lastKey === plan.key) return rt.texture;

      const useFlow = !!plan.flow;
      for (let i = 0; i < 4; i++) {
        const g = plan.useGenus ? plan.gl[i] : null;
        if (g && g.cover > 0) {
          const gId = GENUS_TYPE_ID[g.genus] ?? 0;
          const seed = g.opts?.seed ?? (7 + i * 1000);
          const windDeg = g.opts?.windDeg ?? 270;
          const windRad = (windDeg * Math.PI) / 180;
          const veil = Number((g.opts as { flowVeil?: number } | undefined)?.flowVeil ?? (g.genus === 'ci' ? 0.15 : 0));
          const turb = Number(g.opts?.turbulence ?? 0.45);
          const waveCoh = Number(g.opts?.waveCoherence ?? 0.15);
          uCover.setComponent(i, Math.max(0, Math.min(1, g.cover)));
          uGenusType.setComponent(i, gId);
          uSeed.setComponent(i, seed);
          uWindCos.setComponent(i, Math.cos(windRad));
          uWindSin.setComponent(i, Math.sin(windRad));
          uScale.setComponent(i, defaultScaleForGenus(g.genus));
          uDPow.setComponent(i, gpuTileDPowOf(g, useFlow));
          uVeil.setComponent(i, Math.max(0, Math.min(1, Number.isFinite(veil) ? veil : 0)));
          uTurb.setComponent(i, Math.max(0, Math.min(1, Number.isFinite(turb) ? turb : 0.45)));
          uWaveCoh.setComponent(i, Math.max(0, Math.min(1, Number.isFinite(waveCoh) ? waveCoh : 0.15)));
        } else {
          const plainC = plan.plain[i] ?? 0;
          uCover.setComponent(i, Math.max(0, Math.min(1, plainC)));
          uGenusType.setComponent(i, 0);
          uSeed.setComponent(i, 1.7 + i * 13.1);
          uWindCos.setComponent(i, 1);
          uWindSin.setComponent(i, 0);
          uScale.setComponent(i, Math.max(2, Math.min(16, Math.round(weatherPeriod * 0.5))));
          uDPow.setComponent(i, 0.85);
          uVeil.setComponent(i, 0);
          uTurb.setComponent(i, 0.45);
          uWaveCoh.setComponent(i, 0.15);
        }
      }

      const prevTarget = renderer.getRenderTarget();
      const prevAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      if (uUseCdf.value > 0.5 && rawRt && cdfRt && rawMat && cdfMat && tileQuad) {
        tileQuad.material = rawMat;
        renderer.setRenderTarget(rawRt);
        renderer.render(tileScene, tileCam);
        tileQuad.material = cdfMat;
        renderer.setRenderTarget(cdfRt);
        renderer.render(tileScene, tileCam);
        tileQuad.material = tileMat;
      }
      renderer.setRenderTarget(rt);
      renderer.render(tileScene, tileCam);
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;

      lastKey = plan.key;
      return rt.texture;
    },
    dispose() {
      active = false;
      lastKey = null;
      rt?.dispose();
      rawRt?.dispose(); cdfRt?.dispose(); rawMat?.dispose(); cdfMat?.dispose();
      tileQuad?.geometry.dispose();
      tileMat?.dispose();
      rt = null;
      tileQuad = null;
      tileMat = null;
      tileScene = null;
      tileCam = null;
    },
  };
}
