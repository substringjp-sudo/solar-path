/**
 * gpuWeatherTile.ts — GPU FBO 기반 2D 날씨 타일(`tWeather`, 256×256 RGBA8) 실시간 합성기.
 *
 * ## 왜 GPU FBO 날씨 타일인가
 * 기존 CPU/C++(`makeGenusWeather` / `native-bake`) 경로는 구름 종류·운량 변경 시 256×256 4채널 타일을
 * CPU 에서 생성하고 `texImage2D` 로 GPU 에 업로드해야 하므로 장면 전환·타임라인 스크럽 시 수십~수백 ms 의
 * 지연과 프리워밍 캐시 부담이 생깁니다.
 *
 * 이 모듈은 `256×256` `WebGLRenderTarget`(`RepeatWrapping`, `LinearMipMapLinearFilter`, `generateMipmaps = true`)
 * 위에서 채널별 컴파일 타임 특화(`GENUS_TYPE` define) + `colorMask` 패스(< 0.5 ms)로 4개 RGBA 채널(저·중·상·모루 층)의
 * 주기적 타일 구름 밀도장을 GPU 에서 직접 합성합니다:
 * - **CPU→GPU 텍스처 업로드 0회**
 * - **`readPixels` 0회** (거시 운량 문턱표 `macroThresholdTable` 은 균등 순위 분포에서 해석적 역변환으로 `< 0.01 ms` 계산)
 * - **덮인 넓이 = 목표 운량(정확)**: 원시장을 64×64 로 먼저 그리고(raw 패스), 2패스(행 64 + 열 64) 축소로
 *   누적분포를 128칸 표로 GPU 에서 세어(CDF 패스) 순위로 바꿉니다.
 * - **ANGLE D3D11 FXC 안전**: 12종 × 4채널(48분기) 거대 인라인 셰이더 및 4096회 루프·삼항 `texture2D` 를 제거해
 *   Windows Direct3D11 셰이더 컴파일러(FXC) 크래시/타임아웃을 원천 차단합니다.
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
  Vector2,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { GENUS, type GenusKey, type GenusLayer } from './cloudGenus';
import { FLOW_D_POW } from './cloudFlow';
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

// 채널 1개 + 운종 1개(GENUS_TYPE 컴파일 타임 특화) 전용 초경량 프래그먼트 셰이더
export const WEATHER_TILE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform float uCover;
uniform float uSeed;
uniform vec2 uWindDir;
uniform float uScale;
uniform float uDPow;
uniform float uVeil;
uniform float uTurb;
uniform float uWaveCoh;
uniform vec4 uLane;

#ifndef RAW_PASS
uniform sampler2D uCdf;
uniform float uUseCdf;
#endif

const float TAU = 6.28318530718;

float fastTanh(float x) {
  float e = exp(2.0 * clamp(x, -6.0, 6.0));
  return (e - 1.0) / (e + 1.0);
}

float normalCdf(float z) {
  return 0.5 + 0.5 * fastTanh(0.79788456 * z * (1.0 + 0.044715 * z * z));
}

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

float fbm4P(vec2 uv, float baseP, float seed) {
  float p = max(2.0, floor(baseP + 0.5));
  float s = 0.0;
  s += 0.5333 * vnoiseP(uv, p, seed);
  s += 0.2667 * vnoiseP(uv, p * 2.0, seed + 17.3);
  s += 0.1333 * vnoiseP(uv, p * 4.0, seed + 39.1);
  s += 0.0667 * vnoiseP(uv, p * 8.0, seed + 71.7);
  return s;
}

vec2 domainWarpP(vec2 uv, float baseP, float seed, float amp) {
  float wx = fbm4P(uv, baseP, seed + 101.0) - 0.5;
  float wy = fbm4P(uv + vec2(0.37, 0.61), baseP, seed + 211.0) - 0.5;
  return vec2(wx, wy) * amp;
}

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
  float dome = 1.0 - smoothstep(0.05, 0.78, d1);
  float ridge = smoothstep(0.0, 0.35, d2 - d1);
  return mix(dome, dome * (0.65 + 0.35 * ridge), 0.35);
}

float directionalWaveP(vec2 uv, vec2 dir, float freq, float phase) {
  vec2 k = floor(dir * freq + 0.5);
  if (dot(k, k) < 0.5) k = vec2(1.0, 0.0);
  return 0.5 + 0.5 * sin(TAU * dot(uv, k) + phase);
}

void main() {
  if (uCover <= 0.001) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec2 uv = vUv;
  vec2 windDir = uWindDir;
  vec2 wPerp = vec2(-windDir.y, windDir.x);
  float seed = uSeed;
  float scale = uScale;
  float turbN = clamp(uTurb, 0.0, 1.0);
  float warpScale = mix(0.65, 2.20, turbN);
  float wavePatch = smoothstep(0.36, 0.72, fbm4P(uv + vec2(0.19, 0.43), 2.0, seed + 163.0));
  float effWave = clamp(uWaveCoh, 0.0, 1.0) * (0.18 + 0.82 * wavePatch);
  vec2 turbShift = domainWarpP(uv + vec2(0.53, 0.27), 5.0, seed + 191.0, 0.045 * turbN);

  float raw = 0.5;
  float meanV = 0.5;
  float stdV = 0.125;

#if GENUS_TYPE == 0
  raw = fbm4P(uv + turbShift * 0.6, scale, seed);
  meanV = 0.50;
  stdV = 0.120;
#elif GENUS_TYPE == 1
  vec2 wuv = uv + domainWarpP(uv, 3.0, seed + 5.0, 0.08 * warpScale) + turbShift;
  float dome = voronoiDomeP(wuv, scale, seed, mix(0.78, 0.96, turbN));
  float lobe = fbm4P(wuv, scale, seed + 31.0);
  float moist = fbm4P(uv, 2.0, seed + 67.0);
  raw = dome * 0.52 + lobe * 0.28 + moist * 0.20;
  meanV = 0.48;
  stdV = 0.145;
#elif GENUS_TYPE == 2
  vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 9.0, 0.10 * warpScale) + turbShift;
  float dome = voronoiDomeP(wuv, max(3.0, scale * 0.78), seed, mix(0.82, 0.98, turbN));
  float turret = voronoiDomeP(wuv, scale * 1.5, seed + 19.0, mix(0.78, 0.96, turbN));
  float lobe = fbm4P(wuv, scale, seed + 43.0);
  raw = dome * 0.48 + turret * 0.22 + lobe * 0.30;
  meanV = 0.49;
  stdV = 0.140;
#elif GENUS_TYPE == 3
  vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 13.0, 0.11 * warpScale) + turbShift;
  float core = voronoiDomeP(wuv, max(2.0, scale * 0.55), seed, mix(0.74, 0.94, turbN));
  float shelf = fbm4P(wuv, 3.0, seed + 53.0);
  raw = core * 0.62 + shelf * 0.38;
  meanV = 0.47;
  stdV = 0.165;
#elif GENUS_TYPE == 4
  vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 13.0, 0.09 * warpScale) + turbShift * 0.8;
  float core = voronoiDomeP(wuv, max(2.0, scale * 0.55), seed, mix(0.72, 0.92, turbN));
  float plume = directionalWaveP(wuv, wPerp, 3.0, seed * 1.7);
  float eddy = fbm4P(wuv + vec2(0.23, 0.17), 4.0, seed + 173.0);
  float wisp = fbm4P(wuv, 4.0, seed + 83.0);
  float wPlume = 0.20 * effWave;
  raw = core * 0.50 + plume * wPlume + eddy * (0.20 - wPlume) + wisp * 0.30;
  meanV = 0.49;
  stdV = 0.150;
#elif GENUS_TYPE == 5
  vec2 wuv = uv + domainWarpP(uv, 3.0, seed + 23.0, 0.075 * warpScale) + turbShift;
  float cell = voronoiDomeP(wuv, scale, seed, mix(0.68, 0.95, turbN));
  float roll = directionalWaveP(wuv, wPerp, max(4.0, scale * 0.85), seed * 2.1);
  float eddy = fbm4P(wuv + vec2(0.31, 0.19), max(4.0, scale * 0.85), seed + 149.0);
  float sheet = fbm4P(uv + turbShift * 0.5, 3.0, seed + 47.0);
  float wRoll = 0.20 * effWave;
  raw = cell * 0.45 + roll * wRoll + eddy * (0.20 - wRoll) + sheet * 0.35;
  meanV = 0.50;
  stdV = 0.135;
#elif GENUS_TYPE == 6
  vec2 wuv = uv + domainWarpP(uv, 4.0, seed + 29.0, 0.06 * warpScale) + turbShift;
  float cell = voronoiDomeP(wuv, scale, seed, mix(0.64, 0.95, turbN));
  float ripple = directionalWaveP(wuv, wPerp, max(6.0, scale * 1.1), seed * 1.3);
  float eddy = fbm4P(wuv + vec2(0.41, 0.29), max(5.0, scale * 0.9), seed + 157.0);
  float patchM = fbm4P(uv + turbShift * 0.5, 3.0, seed + 61.0);
  float wRip = 0.24 * effWave;
  raw = cell * 0.44 + ripple * wRip + eddy * (0.24 - wRip) + patchM * 0.32;
  meanV = 0.50;
  stdV = 0.132;
#elif GENUS_TYPE == 7
  vec2 swarp = domainWarpP(uv, 2.0, seed + 37.0, 0.14 * mix(0.85, 1.55, turbN));
  vec2 wuv = uv + swarp + turbShift * 0.7;
  float streak1 = directionalWaveP(wuv, wPerp, max(5.0, scale * 1.15), seed * 3.1);
  float streak2 = directionalWaveP(wuv + swarp * 0.5, wPerp, max(9.0, scale * 2.1), seed * 5.7);
  float along = directionalWaveP(wuv, windDir, 2.0, seed * 1.9);
  float fibrilIso = fbm4P(wuv, max(4.0, scale * 0.85), seed + 89.0);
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
  raw = mix(feather, veilSheet, clamp(uVeil, 0.0, 0.75));
  meanV = 0.46;
  stdV = 0.135;
#elif GENUS_TYPE == 8
  vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 41.0, 0.06 * warpScale) + turbShift * 0.6;
  float base = fbm4P(wuv, 2.0, seed);
  float fine = fbm4P(uv + turbShift * 0.4, 5.0, seed + 73.0);
  raw = base * 0.72 + fine * 0.28;
  meanV = 0.50;
  stdV = 0.115;
#elif GENUS_TYPE == 9
  vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 59.0, 0.07 * warpScale) + turbShift * 0.6;
  float base = fbm4P(wuv, 3.0, seed);
  float stria = directionalWaveP(wuv, wPerp, 4.0, seed * 2.3);
  float eddy = fbm4P(wuv + vec2(0.17, 0.39), 4.0, seed + 179.0);
  float wStria = 0.20 * effWave;
  raw = base * 0.80 + stria * wStria + eddy * (0.20 - wStria);
  meanV = 0.50;
  stdV = 0.118;
#elif GENUS_TYPE == 10
  vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 79.0, 0.08 * warpScale) + turbShift * 0.8;
  float base = fbm4P(wuv, 2.0, seed);
  float band = directionalWaveP(wuv, wPerp, 3.0, seed * 1.1);
  float eddy = fbm4P(wuv + vec2(0.29, 0.13), 4.0, seed + 181.0);
  float cell = voronoiDomeP(wuv, 4.0, seed + 97.0, mix(0.72, 0.94, turbN));
  float wBand = 0.22 * effWave;
  raw = base * 0.58 + band * wBand + eddy * (0.22 - wBand) + cell * 0.20;
  meanV = 0.50;
  stdV = 0.125;
#else
  vec2 wuv = uv + domainWarpP(uv, 2.0, seed + 109.0, 0.05 * warpScale) + turbShift * 0.5;
  float base = fbm4P(wuv, 2.0, seed);
  float sheen = directionalWaveP(wuv, wPerp, 3.0, seed * 2.9);
  float eddy = fbm4P(wuv + vec2(0.37, 0.11), 3.0, seed + 193.0);
  float wSheen = 0.15 * effWave;
  raw = base * 0.85 + sheen * wSheen + eddy * (0.15 - wSheen);
  meanV = 0.50;
  stdV = 0.112;
#endif

#ifdef RAW_PASS
  gl_FragColor = vec4(clamp(raw, 0.0, 1.0));
#else
  float cdfU = dot(texture2D(uCdf, vec2((clamp(raw, 0.0, 1.0) * 127.0 + 0.5) / 128.0, 0.5)), uLane);
  float approxU = clamp(normalCdf((raw - meanV) / max(stdV, 0.05)), 0.0, 1.0);
  float u = mix(approxU, cdfU, step(0.5, uUseCdf));
  float thr = 1.0 - clamp(uCover, 0.0, 1.0);
  float val = 0.0;
  if (u > thr) {
    float t = clamp((u - thr) / max(uCover, 1e-4), 0.0, 1.0);
    val = pow(t, max(0.15, uDPow));
  }
  gl_FragColor = vec4(val);
#endif
}
`;

// 누적분포 1패스 (128×64): 각 행(y)의 64개 raw 표본 중 v 이하 비율을 4채널 동시 집계 (64회 루프)
export const WEATHER_CDF_ROW_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uRaw;
void main() {
  float v = floor(vUv.x * 128.0) / 127.0 - 0.5 / 255.0;
  float y = (floor(vUv.y * 64.0) + 0.5) / 64.0;
  vec4 cnt = vec4(0.0);
  for (int x = 0; x < 64; x++) {
    cnt += step(texture2D(uRaw, vec2((float(x) + 0.5) / 64.0, y)), vec4(v));
  }
  gl_FragColor = cnt / 64.0;
}
`;

// 누적분포 2패스 (128×1): 64개 행의 비율을 평균내 최종 128칸 CDF 완성 (64회 루프)
export const WEATHER_CDF_COL_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uCdfRow;
void main() {
  vec4 sum = vec4(0.0);
  for (int y = 0; y < 64; y++) {
    sum += texture2D(uCdfRow, vec2(vUv.x, (float(y) + 0.5) / 64.0));
  }
  gl_FragColor = sum / 64.0;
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
    // genusSheetMix 는 dPow = 2.0(FLOW_D_POW) 을 가정하고 sqrt() 로 순위 복원하므로 densPow 대신 flowDPow 사용
    return Math.max(0.25, Math.min(2.2, flowParam(layer, 'flowDPow', FLOW_D_POW)));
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
  /** `plan` 의 4개 RGBA 채널 날씨 타일을 GPU FBO 에 합성합니다(동일 키는 즉시 재사용). */
  render(renderer: WebGLRenderer, plan: WeatherPlan, weatherPeriod?: number): Texture | null;
  /** GPU 리소스 해제 */
  dispose(): void;
}

/** 날씨 타일 한 채널(층)의 값 — 셰이더 균일변수 그대로. */
export interface WeatherTileChannel {
  cover: number;
  gType: number;
  seed: number;
  windCos: number;
  windSin: number;
  scale: number;
  dPow: number;
  veil: number;
  turb: number;
  waveCoh: number;
}

/** 층 계획 → 타일 네 채널의 값. WebGL2 · WebGPU 가 같이 씀. */
export function weatherTileChannels(plan: WeatherPlan, weatherPeriod = 16): WeatherTileChannel[] {
  const useFlow = !!plan.flow;
  const channels: WeatherTileChannel[] = [];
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
      channels.push({
        cover: Math.max(0, Math.min(1, g.cover)),
        gType: gId,
        seed,
        windCos: Math.cos(windRad),
        windSin: Math.sin(windRad),
        scale: defaultScaleForGenus(g.genus),
        dPow: gpuTileDPowOf(g, useFlow),
        veil: Math.max(0, Math.min(1, Number.isFinite(veil) ? veil : 0)),
        turb: Math.max(0, Math.min(1, Number.isFinite(turb) ? turb : 0.45)),
        waveCoh: Math.max(0, Math.min(1, Number.isFinite(waveCoh) ? waveCoh : 0.15)),
      });
    } else {
      const plainC = plan.plain[i] ?? 0;
      channels.push({
        cover: Math.max(0, Math.min(1, plainC)),
        gType: 0,
        seed: 1.7 + i * 13.1,
        windCos: 1,
        windSin: 0,
        scale: Math.max(2, Math.min(16, Math.round(weatherPeriod * 0.5))),
        dPow: 0.85,
        veil: 0,
        turb: 0.45,
        waveCoh: 0.15,
      });
    }
  }
  return channels;
}

export function createGpuWeatherTile(_renderer: WebGLRenderer, size = 256): GpuWeatherTile {
  const tileSize = Math.max(128, Math.min(512, Math.round(size)));
  let active = false;
  let lastKey: string | null = null;

  let rt: WebGLRenderTarget | null = null;
  let tileScene: Scene | null = null;
  let tileCam: OrthographicCamera | null = null;
  let tileQuad: Mesh | null = null;
  let rawRt: WebGLRenderTarget | null = null;
  let cdfRowRt: WebGLRenderTarget | null = null;
  let cdfRt: WebGLRenderTarget | null = null;
  let cdfRowMat: ShaderMaterial | null = null;
  let cdfColMat: ShaderMaterial | null = null;
  const rawMats = new Map<number, ShaderMaterial>();
  const tileMats = new Map<number, ShaderMaterial>();
  const uUseCdf = { value: 0 };

  const sharedUniforms = {
    uCover: { value: 0 },
    uSeed: { value: 0 },
    uWindDir: { value: new Vector2(1, 0) },
    uScale: { value: 6 },
    uDPow: { value: 0.7 },
    uVeil: { value: 0 },
    uTurb: { value: 0.45 },
    uWaveCoh: { value: 0.15 },
    uLane: { value: new Vector4(1, 0, 0, 0) },
    uCdf: { value: null as Texture | null },
    uUseCdf,
  };

  const getRawMat = (gType: number): ShaderMaterial => {
    let m = rawMats.get(gType);
    if (!m) {
      m = new ShaderMaterial({
        vertexShader: WEATHER_TILE_VERT,
        fragmentShader: WEATHER_TILE_FRAG,
        defines: { RAW_PASS: 1, GENUS_TYPE: gType },
        depthTest: false,
        depthWrite: false,
        uniforms: sharedUniforms,
      });
      rawMats.set(gType, m);
    }
    return m;
  };

  const getTileMat = (gType: number): ShaderMaterial => {
    let m = tileMats.get(gType);
    if (!m) {
      m = new ShaderMaterial({
        vertexShader: WEATHER_TILE_VERT,
        fragmentShader: WEATHER_TILE_FRAG,
        defines: { GENUS_TYPE: gType },
        depthTest: false,
        depthWrite: false,
        uniforms: sharedUniforms,
      });
      tileMats.set(gType, m);
    }
    return m;
  };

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
    try {
      const small = { format: RGBAFormat, type: UnsignedByteType, depthBuffer: false, stencilBuffer: false, generateMipmaps: false, wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping };
      rawRt = new WebGLRenderTarget(64, 64, { ...small, minFilter: NearestFilter, magFilter: NearestFilter });
      cdfRowRt = new WebGLRenderTarget(128, 64, { ...small, minFilter: NearestFilter, magFilter: NearestFilter });
      cdfRt = new WebGLRenderTarget(128, 1, { ...small, minFilter: LinearFilter, magFilter: LinearFilter });
      rawRt.texture.colorSpace = cdfRowRt.texture.colorSpace = cdfRt.texture.colorSpace = NoColorSpace;
      cdfRowMat = new ShaderMaterial({
        vertexShader: WEATHER_TILE_VERT,
        fragmentShader: WEATHER_CDF_ROW_FRAG,
        depthTest: false,
        depthWrite: false,
        uniforms: { uRaw: { value: rawRt.texture } },
      });
      cdfColMat = new ShaderMaterial({
        vertexShader: WEATHER_TILE_VERT,
        fragmentShader: WEATHER_CDF_COL_FRAG,
        depthTest: false,
        depthWrite: false,
        uniforms: { uCdfRow: { value: cdfRowRt.texture } },
      });
      sharedUniforms.uCdf.value = cdfRt.texture;
      uUseCdf.value = 1;
    } catch {
      uUseCdf.value = 0;
    }
    tileQuad = new Mesh(new PlaneGeometry(2, 2), getTileMat(0));
    tileQuad.frustumCulled = false;
    tileScene.add(tileQuad);
    active = true;
  } catch {
    active = false;
    rt?.dispose();
    rt = null;
  }

  const applyChannelUniforms = (ch: WeatherTileChannel, laneIdx: number) => {
    sharedUniforms.uCover.value = ch.cover;
    sharedUniforms.uSeed.value = ch.seed;
    sharedUniforms.uWindDir.value.set(ch.windCos, ch.windSin);
    sharedUniforms.uScale.value = ch.scale;
    sharedUniforms.uDPow.value = ch.dPow;
    sharedUniforms.uVeil.value = ch.veil;
    sharedUniforms.uTurb.value = ch.turb;
    sharedUniforms.uWaveCoh.value = ch.waveCoh;
    sharedUniforms.uLane.value.set(
      laneIdx === 0 ? 1 : 0,
      laneIdx === 1 ? 1 : 0,
      laneIdx === 2 ? 1 : 0,
      laneIdx === 3 ? 1 : 0,
    );
  };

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
      if (!active || !rt || !tileScene || !tileCam || !tileQuad) return null;
      if (lastKey === plan.key) return rt.texture;

      const channels = weatherTileChannels(plan, weatherPeriod);

      const gl = renderer.getContext();
      const prevTarget = renderer.getRenderTarget();
      const prevAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.state.buffers.color.setMask(true);

      const renderChannels = (target: WebGLRenderTarget, isRaw: boolean) => {
        renderer.setRenderTarget(target);
        gl.colorMask(true, true, true, true);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        for (let i = 0; i < 4; i++) {
          const ch = channels[i];
          if (ch.cover <= 0.001) continue;
          applyChannelUniforms(ch, i);
          tileQuad!.material = isRaw ? getRawMat(ch.gType) : getTileMat(ch.gType);
          gl.colorMask(i === 0, i === 1, i === 2, i === 3);
          renderer.render(tileScene!, tileCam!);
        }
        gl.colorMask(true, true, true, true);
      };

      try {
        if (uUseCdf.value > 0.5 && rawRt && cdfRowRt && cdfRt && cdfRowMat && cdfColMat) {
          renderChannels(rawRt, true);
          tileQuad.material = cdfRowMat;
          renderer.setRenderTarget(cdfRowRt);
          renderer.render(tileScene, tileCam);
          tileQuad.material = cdfColMat;
          renderer.setRenderTarget(cdfRt);
          renderer.render(tileScene, tileCam);
        }
        renderChannels(rt, false);
      } finally {
        gl.colorMask(true, true, true, true);
        renderer.setRenderTarget(prevTarget);
        renderer.autoClear = prevAutoClear;
      }

      lastKey = plan.key;
      return rt.texture;
    },
    dispose() {
      active = false;
      lastKey = null;
      rt?.dispose();
      rawRt?.dispose();
      cdfRowRt?.dispose();
      cdfRt?.dispose();
      cdfRowMat?.dispose();
      cdfColMat?.dispose();
      rawMats.forEach((m) => m.dispose());
      tileMats.forEach((m) => m.dispose());
      rawMats.clear();
      tileMats.clear();
      tileQuad?.geometry.dispose();
      rt = null;
      rawRt = null;
      cdfRowRt = null;
      cdfRt = null;
      cdfRowMat = null;
      cdfColMat = null;
      tileQuad = null;
      tileScene = null;
      tileCam = null;
    },
  };
}
