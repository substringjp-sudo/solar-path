/**
 * 화면 전체 휘도 측광(시뮬레이션 모드 자동 노출).
 *
 * (2026-12-09: 기본 노출 `autoExposure` 는 이제 대기 표의 하늘 확산 조도를 이 파일의 `hdrAutoExposure` 에 넣은 값 — 아래는 옛 표 시절 기록.)
 * 해 고도만으로 정한 노출 표(`autoExposure`)는 맑은 하늘을 위로 20° 보는 사진으로 맞춘 값이라, 땅을 내려다보는 시선처럼
 * 하늘보다 어두운 화면에서는 해가 지평선에 닿을수록 화면이 도리어 밝아졌다(2026-11-27 맥북 실측: 해 4° → 0° 에서 평균 0.04 → 0.16).
 * 카메라처럼 **지금 그린 화면의 평균 휘도(평균)** 를 재서 표 노출을 보정한다.
 *
 *  - 그린 결과 텍스처(톤맵 뒤 · 선형)를 16×16 으로 줄이며 칸마다 8×8 점의 선형 휘도(1 로 묶음)를 평균해 sqrt 로 부호화 → 8 비트 값 → 다음 프레임에 읽기.
 *  - 평균 휘도 m 이 목표 범위 [LO, HI] 밖이면 가장자리 T 로 노출 보정 g = (T/m)^STRENGTH 를 [GAIN_MIN, GAIN_MAX] 로 묶는다(표가 기준, 측광은 ±2 EV 안 보정).
 *  - 읽을 때마다 보정을 시정수 TAU_SEC 로 부드럽게 따라가게 한다(카메라 순응).
 */
import {
  ClampToEdgeWrapping, FloatType, HalfFloatType, Mesh, NearestFilter, OrthographicCamera, PlaneGeometry, RGBAFormat, Scene, ShaderMaterial,
  UnsignedByteType, WebGLRenderTarget,
  type Texture, type Uniform, type WebGLRenderer,
} from 'three';

export const METER_N = 16;
export const METER_TAPS = 8;
/**
 * 목표 평균 휘도 범위(선형, 0..1). 범위 안이면 표 노출 그대로, 밖이면 범위 가장자리로 끌어옴.
 * 맥북 실측(table 노출, 선형 평균): 한낮 맑은 하늘 시선 0.29 · 해 20° 쯤 0.13 · 해 4° 0.10 · 땅 내려다보기 해 4° 0.04 → 지평선 0.16 → 해 −3° 0.01.
 * 아래쪽(0.1)은 오후 땅 시선이 어두워지다 해 지평선에서 갑자기 튀는 걸 막음. 위쪽은 1(= 깎지 않음): 처음엔 0.25 로 뒀다가 해 쪽을 보는 한낮 장면(평균 0.48~0.50)을 ×0.52 로 깎아
 * 어둡고 누렇게 만들어(2026-11-28 기기) 풀었음 — 밝은 쪽은 표 노출 그대로, 측광은 어두운 쪽만 올림.
 * 2026-12-02: 상한을 0.4 로 · 최소 배율 0.125 로. 표가 해에서 벗어난 시선 기준이라 해 쪽 시선은 일출 직전 하늘이 0.7~0.86 로 날아감(맥북 하네스, 해 −0.5° 하늘 평균 0.86 ·
 * 포화 5 %). 0.4 는 한낮 맑은 하늘(0.29)은 안 건드리고 날아간 화면만 깎는 값(해 쪽 시선은 노출 ×0.12~0.25 에서 평균 0.33~0.5, 지평선은 주황 · 위는 연보라).
 */
export const METER_LUM_LO = 0.1;
export const METER_LUM_HI = 0.4;
/** 읽은 값이 없을 때의 기본값(범위 중간 근처). */
export const METER_TARGET_LUM = 0.15;
/** 보정 세기(0 = 표 그대로, 1 = 목표에 완전히 맞춤). */
export const METER_STRENGTH = 0.8;
export const METER_GAIN_MIN = 0.125;
export const METER_GAIN_MAX = 4;
/** 순응 시정수(초). */
export const METER_TAU_SEC = 0.9;
/** HDR 물리 로그 측광 범위 (28 EV: 2^-22 ≈ 2.4e-7 ~ 2^6 = 64 — 박명·야간 극저휘도 클리핑 방지). */
export const HDR_LOG2_MIN = -22;
export const HDR_LOG2_MAX = 6;
/** 낮 기준 ACES 입력 키값(출력 ~18% 회색) 및 인간 시각 명순응·암순응 연속 곡선 상수.
 *  실제 물리 야간 휘도(별빛 ~1.4e-9 · 도심 ~2e-8 · 보름달 ~4e-8)에서 간상체 암순응이 자연스럽게 유지되도록
 *  중간시→암소시 전이점(HDR_SCOTOPIC_LUM)을 박명 하단(1.5e-7)에 두고, 극암부에서는 노출 이득이 무한 발산하지 않도록
 *  감마(0.62)와 최소 바닥(HDR_KEY_DARK = 0.0018)으로 부드럽게 수렴시킵니다. */
export const HDR_KEY_DAY = 0.175;
export const HDR_KEY_SCOTOPIC = 0.036;
export const HDR_KEY_DARK = 0.0018;
export const HDR_ADAPT_LUM = 0.0012;
export const HDR_ADAPT_GAMMA = 0.38;
export const HDR_SCOTOPIC_LUM = 1.5e-7;
export const HDR_SCOTOPIC_GAMMA = 0.62;

/** 순수 함수 — 16×16 로그-HDR 8비트 코드 → 장면 기하평균 물리 휘도(L_hdr). */
export function hdrLumOf(codes: ArrayLike<number>, stride = 4): number {
  if (codes.length === 0) return 0.02;
  if (codes.length === METER_N * METER_N * stride) {
    let s = 0, wSum = 0;
    for (let j = 0; j < METER_N; j++) {
      const wy = 0.55 + 0.90 * ((j + 0.5) / METER_N);
      for (let i = 0; i < METER_N; i++) {
        s += (codes[(j * METER_N + i) * stride] / 255) * wy;
        wSum += wy;
      }
    }
    const norm = s / wSum;
    return Math.pow(2, HDR_LOG2_MIN + norm * (HDR_LOG2_MAX - HDR_LOG2_MIN));
  }
  let s = 0, n = 0;
  for (let i = 0; i < codes.length; i += stride) { s += codes[i] / 255; n++; }
  if (n === 0) return 0.02;
  const norm = s / n;
  return Math.pow(2, HDR_LOG2_MIN + norm * (HDR_LOG2_MAX - HDR_LOG2_MIN));
}

/** 순수 함수 — HDR 버퍼 평균 휘도(hdrLum)와 물리 휘도 환산 배율(physScale) → 낮·박명·달밤·무월야 단일 연속 시각 순응 곡선 기반 목표 노출(E). */
export function hdrAutoExposure(hdrLum: number, physScale = 1): number {
  const l = Math.max(1e-7, hdrLum);
  const lPhys = Math.max(1e-12, l * Math.max(1e-10, physScale));
  const scotopic = HDR_KEY_DARK + (HDR_KEY_SCOTOPIC - HDR_KEY_DARK) * Math.pow(lPhys / (lPhys + HDR_SCOTOPIC_LUM), HDR_SCOTOPIC_GAMMA);
  const photopic = (HDR_KEY_DAY - HDR_KEY_SCOTOPIC) * Math.pow(lPhys / (lPhys + HDR_ADAPT_LUM), HDR_ADAPT_GAMMA);
  const key = scotopic + photopic;
  return Math.max(0.08, Math.min(3500, key / l));
}


/** 순수 함수 — 칸마다 sqrt(평균 선형 휘도) 로 부호화된 8 비트 값 → 화면 평균 선형 휘도(0..1). */
export function meterLumOf(codes: ArrayLike<number>, stride = 4): number {
  let s = 0, n = 0;
  for (let i = 0; i < codes.length; i += stride) { const v = codes[i] / 255; s += v * v; n++; }   // 칸 값은 sqrt(평균 휘도)
  return n === 0 ? METER_TARGET_LUM : s / n;
}

/** 순수 함수 — 측정 휘도 → 목표 보정 배율(제한 포함). */
export function meterTargetGain(lum: number, lo = METER_LUM_LO, hi = METER_LUM_HI, strength = METER_STRENGTH): number {
  const want = Math.max(lo, Math.min(hi, lum));
  const g = Math.pow(want / Math.max(1e-5, lum), strength);
  return Math.max(METER_GAIN_MIN, Math.min(METER_GAIN_MAX, g));
}

/** 순수 함수 — 로그 영역에서 시정수로 따라가기(배율이라 로그가 자연스러움). */
export function meterSmooth(cur: number, tgt: number, dtSec: number, tau = METER_TAU_SEC): number {
  const a = 1 - Math.exp(-Math.max(0, dtSec) / Math.max(1e-3, tau));
  return Math.exp(Math.log(cur) + (Math.log(tgt) - Math.log(cur)) * a);
}

const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const FRAG = [
  'precision highp float;',
  'varying vec2 vUv;',
  'uniform sampler2D tSrc;',
  `const float N = ${METER_N}.0;`,
  `const float TAPS = ${METER_TAPS}.0;`,
  'void main(){',
  '  vec2 cell = floor(vUv * N);',
  '  float acc = 0.0;',
  `  for (int j = 0; j < ${METER_TAPS}; j++) {`,
  `    for (int i = 0; i < ${METER_TAPS}; i++) {`,
  '      vec2 uv = (cell + (vec2(float(i), float(j)) + 0.5) / TAPS) / N;',
  '      vec3 c = max(texture2D(tSrc, uv).rgb, vec3(0.0));',
  // 하늘 합성 텍스처는 톤맵까지 끝난 선형 값(부호화는 합성기가 마지막에). 해 원반 같은 아주 밝은 점이 평균을 끌지 않게 1 로 묶음.
  '      vec3 lin = c;',
  '      acc += clamp(dot(lin, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);',
  '    }',
  '  }',
  '  float v = sqrt(acc / (TAPS * TAPS));',
  '  gl_FragColor = vec4(v, v, v, 1.0);',
  '}',
].join('\n');

/** 화면 → 16×16 로그 휘도. WebGPU 엔진도 이 원문을 옮겨 씀(tools/webgpu/gen-cloud-wgsl.js). */
export const FRAG_HDR = [
  'precision highp float;',
  'varying vec2 vUv;',
  'uniform sampler2D tSrc;',
  `const float N = ${METER_N}.0;`,
  `const float TAPS = ${METER_TAPS}.0;`,
  `const float LOG2_MIN = ${HDR_LOG2_MIN}.0;`,
  `const float LOG2_SPAN = ${(HDR_LOG2_MAX - HDR_LOG2_MIN)}.0;`,
  'void main(){',
  '  vec2 cell = floor(vUv * N);',
  '  float acc = 0.0;',
  `  for (int j = 0; j < ${METER_TAPS}; j++) {`,
  `    for (int i = 0; i < ${METER_TAPS}; i++) {`,
  '      vec2 uv = (cell + (vec2(float(i), float(j)) + 0.5) / TAPS) / N;',
  '      vec3 c = max(texture2D(tSrc, uv).rgb, vec3(0.0));',
  '      float l = clamp(dot(c, vec3(0.2126, 0.7152, 0.0722)), 1e-7, 64.0);',
  '      acc += clamp((log2(l) - LOG2_MIN) / LOG2_SPAN, 0.0, 1.0);',
  '    }',
  '  }',
  '  float v = acc / (TAPS * TAPS);',
  '  gl_FragColor = vec4(v, v, v, 1.0);',
  '}',
].join('\n');

/**
 * 느린 읽기 뒤로 미루기(앱 전용, 기본 꺼짐 — 하네스 · 판정은 프레임 간격이 결정적이어야 해서 켜지 않음).
 * expo-gl 의 동기 읽기는 GL 스레드에 쌓인 일이 끝나길 기다려서(비동기 읽기 · fenceSync 미지원), 두 번째 GL 문맥(지구본)이나
 * 첫 프레임 컴파일이 GPU 를 잡고 있으면 한 번에 100~350 ms 씩 JS 를 막습니다. 읽는 값은 느리게 변하는 화면 평균이라,
 * 한 번 느렸으면(`SLOW_READ_MS` 넘게) 걸린 시간의 `HOLD_K` 배(최대 `MAX_HOLD_MS`)만큼 다음 측광을 미룹니다 — GPU 가 한가하면 늘 하던 대로.
 */
/** GPU 안 노출 결정을 허용할지(기본 true). 하네스가 CPU 경로와 그림을 견줄 때만 끕니다. */
let gpuAllowed = true;
export function setExposureMeterGpu(on: boolean): void { gpuAllowed = on; }
/** 마지막으로 만든 측광기가 GPU 결정을 켰는지(시험용). */
let gpuActiveFlag = false;
export function isExposureMeterGpuActive(): boolean { return gpuActiveFlag; }
let adaptiveRead = false;
export function setExposureMeterAdaptive(on: boolean): void { adaptiveRead = on; }
/** 거울(배율 4바이트 읽기) 최소 간격 — 개발 패널·해 원반 밝기에만 쓰이므로 드물어도 됩니다. */
const MIRROR_MIN_MS = 2000;
const SLOW_READ_MS = 40, HOLD_K = 4, MAX_HOLD_MS = 2000;


// ── GPU 안에서 노출 결정(2026-12-09) ───────────────────────────────────────────────────────────────────
// 위 16×16 로그 휘도 코드(8비트)를 CPU 로 읽지 않고, 같은 계산(hdrLumOf → hdrAutoExposure → 표 대비 비 → 해 고도 가중 → meterSmooth)을
// 1×1 부동소수 텍스처에서 셰이더로 돌립니다. 톤맵 셰이더는 그 텍스처의 값을 색에 곱합니다(`toneMapping` 효과, volumetricSceneBake).
// 입력은 CPU 가 이미 아는 값(표 노출 · 가중 w · 프레임 dt · 시정수 τ)과 이전 배율 텍스처뿐입니다. 읽기가 없어 expo-gl 의 동기 readPixels 가 사라집니다.
/** 셰이더 상수 — 위 TS 상수와 같은 값(한 곳에서 문자열로 만들어 어긋나지 않게). */
const GPU_CONSTS = [
  `const float LOG2_MIN = ${HDR_LOG2_MIN}.0;`,
  `const float LOG2_SPAN = ${(HDR_LOG2_MAX - HDR_LOG2_MIN)}.0;`,
  `const float KEY_DAY = ${HDR_KEY_DAY};`,
  `const float KEY_SCOTOPIC = ${HDR_KEY_SCOTOPIC};`,
  `const float KEY_DARK = ${HDR_KEY_DARK};`,
  `const float ADAPT_LUM = ${HDR_ADAPT_LUM};`,
  `const float ADAPT_GAMMA = ${HDR_ADAPT_GAMMA};`,
  `const float SCOTOPIC_LUM = ${HDR_SCOTOPIC_LUM};`,
  `const float SCOTOPIC_GAMMA = ${HDR_SCOTOPIC_GAMMA};`,
  `const float N = ${METER_N}.0;`,
].join('\n');
export const GPU_STEP_FRAG = [
  'precision highp float;',
  'varying vec2 vUv;',
  'uniform sampler2D tCodes;   // 16×16 로그 휘도 코드(8비트, 빨강)',
  'uniform sampler2D tPrev;    // 1×1 이전 배율(빨강) · 평균 코드(초록)',
  'uniform float uMode;        // 0 = 측광+부드럽게 · 1 = 감쇠 · 2 = 1 로 되돌림',
  'uniform float uTable;       // 표 노출(CPU)',
  'uniform float uPhysScale;   // 버퍼 휘도 → 물리 태양 단위 휘도 환산 배율(낮=1, 밤=달빛/야간 배율)',
  'uniform float uW;           // 측광 가중(0..1, CPU)',
  'uniform float uDt;          // max(dt, 0.08) 초',
  'uniform float uTau;         // 시정수(초)',
  'uniform float uK;           // 감쇠 지수',
  GPU_CONSTS,
  'void main(){',
  '  vec4 prev = texture2D(tPrev, vec2(0.5));',
  '  float cur = max(prev.r, 1e-6);',
  '  if (uMode > 1.5) { gl_FragColor = vec4(1.0, prev.g, 0.0, 1.0); return; }',
  '  if (uMode > 0.5) { gl_FragColor = vec4(exp(log(cur) * uK), prev.g, 0.0, 1.0); return; }',
  '  float acc = 0.0;',
  '  float wSum = 0.0;',
  `  for (int j = 0; j < ${METER_N}; j++) {`,
  '    float wy = mix(0.55, 1.45, (float(j) + 0.5) / N);',
  `    for (int i = 0; i < ${METER_N}; i++) {`,
  '      acc += texture2D(tCodes, (vec2(float(i), float(j)) + 0.5) / N).r * wy;',
  '      wSum += wy;',
  '    }',
  '  }',
  '  float norm = acc / wSum;',
  '  float l = max(1e-7, exp2(LOG2_MIN + norm * LOG2_SPAN));',
  '  float lPhys = max(1e-12, l * max(uPhysScale, 1e-10));',
  '  float scotopic = KEY_DARK + (KEY_SCOTOPIC - KEY_DARK) * pow(lPhys / (lPhys + SCOTOPIC_LUM), SCOTOPIC_GAMMA);',
  '  float photopic = (KEY_DAY - KEY_SCOTOPIC) * pow(lPhys / (lPhys + ADAPT_LUM), ADAPT_GAMMA);',
  '  float key = scotopic + photopic;',
  '  float phys = clamp(key / l, 0.08, 3500.0);',
  '  float ratio = clamp(phys / max(1e-4, uTable), 0.15, 2.0);',
  '  float goal = pow(ratio, uW);',
  '  float a = 1.0 - exp(-max(0.0, uDt) / max(1e-3, uTau));',
  '  float g = exp(log(cur) + (log(goal) - log(cur)) * a);',
  '  gl_FragColor = vec4(g, norm, 0.0, 1.0);',
  '}',
].join('\n');
/** CPU 가 가끔 읽는 거울(해 원반 밝기 · 개발 패널 · 내보내기용)을 위한 8비트 포장: 로그2(배율) ∈ [-4,4] 와 평균 코드 ∈ [0,1] 를 각각 16비트로. */
const GPU_PACK_FRAG = [
  'precision highp float;',
  'varying vec2 vUv;',
  'uniform sampler2D tGain;',
  'void main(){',
  '  vec4 s = texture2D(tGain, vec2(0.5));',
  '  float a = clamp((log2(max(s.r, 1e-6)) + 4.0) / 8.0, 0.0, 1.0) * 65535.0;',
  '  float b = clamp(s.g, 0.0, 1.0) * 65535.0;',
  '  a = floor(a + 0.5); b = floor(b + 0.5);',
  '  gl_FragColor = vec4(floor(a / 256.0), mod(a, 256.0), floor(b / 256.0), mod(b, 256.0)) / 255.0;',
  '}',
].join('\n');
/** 포장된 4바이트 → { gain, hdrLum } (순수 함수 — 시험에서도 씀). */
export function unpackMeterMirror(b: ArrayLike<number>): { gain: number; norm: number; hdrLum: number } {
  const a = (b[0] * 256 + b[1]) / 65535, n = (b[2] * 256 + b[3]) / 65535;
  return { gain: Math.pow(2, a * 8 - 4), norm: n, hdrLum: Math.pow(2, HDR_LOG2_MIN + n * (HDR_LOG2_MAX - HDR_LOG2_MIN)) };
}

export interface GpuMeterStep { tableExp: number; physScale?: number; w: number; dt: number; tau: number }

export interface ExposureMeter {
  /** 지난 프레임에 그려 둔 16×16 줄이기 결과만 읽습니다(`composer.render` 앞에 호출해 현재 프레임 GPU 패스 대기를 피함). */
  readPending(renderer: WebGLRenderer): void;
  /** 이번 프레임에 `capture()` 가 실제 16×16 HDR 축소 패스를 실행할지 미리 조회합니다(상태 변경 없음). */
  willCapture(everyOverride?: number): boolean;
  /** 매 `every` 프레임마다 16×16 줄이기 그리기만 큐에 넣습니다(`composer.render` 뒤에 호출). */
  capture(renderer: WebGLRenderer, src: Texture, everyOverride?: number): void;
  /** 지난 프레임에 그린 줄이기 결과를 읽고, 매 `every` 프레임마다 새로 그림. 결과는 `lastLum()`. */
  measure(renderer: WebGLRenderer, src: Texture): void;
  /** 가장 최근 읽은 화면 평균 휘도(선형 또는 HDR 기하평균). 아직 없으면 null. */
  lastLum(): number | null;
  /** 읽기가 새로 들어왔는지(호출하면 표시를 지움). */
  takeFresh(): boolean;
  reset(): void;
  dispose(): void;
  /** GPU 안 결정이 켜졌는지(`attachGpu` 가 true 를 돌려준 뒤). 꺼져 있으면 위의 CPU 읽기 경로를 그대로 씁니다. */
  readonly gpu: boolean;
  /** GPU 결정을 켭니다 — 톤맵 효과의 배율 텍스처 · 켬/끔 균일변수를 이 측광기가 갱신하게 연결. 부동소수 렌더 타깃이 없으면 false(CPU 경로 유지). */
  attachGpu(renderer: WebGLRenderer, gainTex: Uniform, gainOn: Uniform): boolean;
  /** 지난 프레임에 그려 둔 16×16 이 있으면 GPU 에서 측광 + 부드럽게 한 번(읽기 없음). 했으면 true. */
  gpuStep(renderer: WebGLRenderer, p: GpuMeterStep): boolean;
  /** 배율을 로그 공간에서 `k` 제곱으로 1 쪽으로 감쇠(시간 이동으로 해 고도가 바뀔 때). */
  gpuDecay(renderer: WebGLRenderer, k: number): void;
  /** 배율을 1 로(수동 · 표 노출로 바꿀 때). */
  gpuReset(renderer: WebGLRenderer): void;
  /** 1×1 배율을 4바이트로 읽어 거울을 돌려줌(동기 읽기 1회 — 드물게만, `gpuMirrorDue` 로 시기를 정함). */
  gpuMirror(renderer: WebGLRenderer): { gain: number; norm: number; hdrLum: number } | null;
  /** 거울을 읽을 때가 됐는지: 마지막 읽기 뒤 `steps` 번 이상 측광했고, 느린 읽기 뒤 미루기(adaptive) 시간이 지났을 때. */
  gpuMirrorDue(steps?: number): boolean;
}

export function createExposureMeter(every = 8, mode: 'ldr' | 'hdr' = 'ldr'): ExposureMeter {
  const rt = new WebGLRenderTarget(METER_N, METER_N, {
    type: UnsignedByteType, format: RGBAFormat, minFilter: NearestFilter, magFilter: NearestFilter,
    depthBuffer: false, stencilBuffer: false, wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping,
  });
  const mat = new ShaderMaterial({ vertexShader: VERT, fragmentShader: mode === 'hdr' ? FRAG_HDR : FRAG, uniforms: { tSrc: { value: null } }, depthTest: false, depthWrite: false });
  const quad = new Mesh(new PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const scene = new Scene(); scene.add(quad);
  const cam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const buf = new Uint8Array(METER_N * METER_N * 4);
  let frame = 0, drawn = false, lum: number | null = null, fresh = false, holdUntil = 0;
  // GPU 결정용(attachGpu 뒤에만 만들어짐)
  let gpuOn = false, stepMat: ShaderMaterial | null = null, packMat: ShaderMaterial | null = null, stepQuad: Mesh | null = null, packQuad: Mesh | null = null;
  let lastMirrorAt = 0;
  let gainRts: WebGLRenderTarget[] = [], packRt: WebGLRenderTarget | null = null, cur = 0, stepsSinceMirror = 0, mirrorHold = 0;
  let gainU: Uniform | null = null, onU: Uniform | null = null;
  const stepScene = new Scene(), packScene = new Scene();
  const drawTo = (renderer: WebGLRenderer, target: WebGLRenderTarget, sc: Scene) => {
    const prevT = renderer.getRenderTarget(), prevAuto = renderer.autoClear;
    renderer.setRenderTarget(target); renderer.autoClear = false;
    renderer.render(sc, cam);
    renderer.setRenderTarget(prevT); renderer.autoClear = prevAuto;
  };
  const runStep = (renderer: WebGLRenderer, mode: number, p?: Partial<GpuMeterStep> & { k?: number }) => {
    if (!stepMat) return;
    const u = stepMat.uniforms;
    u.uMode.value = mode; u.tCodes.value = rt.texture; u.tPrev.value = gainRts[cur].texture;
    if (p) {
      if (p.tableExp !== undefined) u.uTable.value = p.tableExp;
      if (p.physScale !== undefined) u.uPhysScale.value = p.physScale;
      if (p.w !== undefined) u.uW.value = p.w;
      if (p.dt !== undefined) u.uDt.value = p.dt;
      if (p.tau !== undefined) u.uTau.value = p.tau;
      if (p.k !== undefined) u.uK.value = p.k;
    }
    const nxt = 1 - cur;
    drawTo(renderer, gainRts[nxt], stepScene);
    cur = nxt;
    if (gainU) gainU.value = gainRts[cur].texture;
  };
  const readPending = (renderer: WebGLRenderer) => {
    // 지난 프레임에 그려 둔 16×16 을 이번 프레임 처음에 읽습니다(동기 읽기이지만 GPU 가 이미 끝낸 뒤라 멈춤이 거의 없음).
    // 비동기 읽기(readRenderTargetPixelsAsync)는 맥북 Chrome(ANGLE Metal)에서 0 만 돌려줘 쓰지 않습니다.
    if (!drawn) return;
    const t0 = adaptiveRead ? Date.now() : 0;
    renderer.readRenderTargetPixels(rt, 0, 0, METER_N, METER_N, buf);
    if (adaptiveRead) {
      const cost = Date.now() - t0;
      if (cost > SLOW_READ_MS) holdUntil = t0 + cost + Math.min(MAX_HOLD_MS, cost * HOLD_K);
    }
    drawn = false;
    lum = mode === 'hdr' ? hdrLumOf(buf) : meterLumOf(buf);
    fresh = true;
  };
  const willCapture = (everyOverride?: number): boolean => {
    if (adaptiveRead && holdUntil && Date.now() < holdUntil) return false;
    const step = Math.max(1, everyOverride ?? every);
    return (frame % step) === 0;
  };
  const capture = (renderer: WebGLRenderer, src: Texture, everyOverride?: number) => {
    if (adaptiveRead && holdUntil && Date.now() < holdUntil) return;
    const step = Math.max(1, everyOverride ?? every);
    if ((frame++ % step) !== 0) return;
    const prevT = renderer.getRenderTarget(), prevAuto = renderer.autoClear;
    mat.uniforms.tSrc.value = src;
    renderer.setRenderTarget(rt); renderer.autoClear = false;
    renderer.render(scene, cam);
    renderer.setRenderTarget(prevT); renderer.autoClear = prevAuto;
    drawn = true;
  };
  return {
    readPending,
    willCapture,
    capture,
    measure(renderer, src) {
      readPending(renderer);
      capture(renderer, src);
    },
    lastLum: () => lum,
    takeFresh: () => { const f = fresh; fresh = false; return f; },
    reset() { lum = null; fresh = false; drawn = false; holdUntil = 0; },
    dispose() {
      rt.dispose(); mat.dispose(); (quad.geometry as PlaneGeometry).dispose();
      for (const r of gainRts) r.dispose();
      packRt?.dispose(); stepMat?.dispose(); packMat?.dispose();
      (stepQuad?.geometry as PlaneGeometry | undefined)?.dispose(); (packQuad?.geometry as PlaneGeometry | undefined)?.dispose();
    },
    get gpu() { return gpuOn; },
    attachGpu(renderer, gainTex, gainOn) {
      if (gpuOn) return true;
      if (mode !== 'hdr' || !gpuAllowed) return false;
      const ext = renderer.extensions;
      const type = ext.has('EXT_color_buffer_float') ? FloatType : ext.has('EXT_color_buffer_half_float') ? HalfFloatType : null;
      if (type === null) return false;
      const mk = () => new WebGLRenderTarget(1, 1, { type, format: RGBAFormat, minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: false, stencilBuffer: false });
      gainRts = [mk(), mk()];
      packRt = new WebGLRenderTarget(1, 1, { type: UnsignedByteType, format: RGBAFormat, minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: false, stencilBuffer: false });
      stepMat = new ShaderMaterial({ vertexShader: VERT, fragmentShader: GPU_STEP_FRAG, depthTest: false, depthWrite: false, uniforms: {
        tCodes: { value: rt.texture }, tPrev: { value: null }, uMode: { value: 0 }, uTable: { value: 1 }, uPhysScale: { value: 1 }, uW: { value: 0 }, uDt: { value: 0.08 }, uTau: { value: METER_TAU_SEC }, uK: { value: 1 },
      } });
      packMat = new ShaderMaterial({ vertexShader: VERT, fragmentShader: GPU_PACK_FRAG, depthTest: false, depthWrite: false, uniforms: { tGain: { value: null } } });
      stepQuad = new Mesh(new PlaneGeometry(2, 2), stepMat); stepQuad.frustumCulled = false; stepScene.add(stepQuad);
      packQuad = new Mesh(new PlaneGeometry(2, 2), packMat); packQuad.frustumCulled = false; packScene.add(packQuad);
      gainU = gainTex; onU = gainOn;
      cur = 0;
      // 두 장 모두 배율 1 로 시작
      runStep(renderer, 2); runStep(renderer, 2);
      gpuOn = true; gpuActiveFlag = true;
      return true;
    },
    gpuStep(renderer, p) {
      if (!gpuOn || !drawn) return false;
      runStep(renderer, 0, p);
      drawn = false; fresh = true; stepsSinceMirror++;
      return true;
    },
    gpuDecay(renderer, k) { if (gpuOn) runStep(renderer, 1, { k }); },
    gpuReset(renderer) { if (gpuOn) { runStep(renderer, 2); drawn = false; stepsSinceMirror = 0; } },
    gpuMirrorDue(steps = 8) {
      if (!gpuOn || stepsSinceMirror < steps) return false;
      if (!adaptiveRead) return true;   // 하네스: 시계에 기대지 않고 프레임 수로만(그림 · 통계가 매번 같게)
      const now = Date.now();
      return now >= mirrorHold && now - lastMirrorAt >= MIRROR_MIN_MS;
    },
    gpuMirror(renderer) {
      if (!gpuOn || !packMat || !packRt) return null;
      packMat.uniforms.tGain.value = gainRts[cur].texture;
      drawTo(renderer, packRt, packScene);
      const t0 = Date.now();
      const b = new Uint8Array(4);
      renderer.readRenderTargetPixels(packRt, 0, 0, 1, 1, b);
      const cost = Date.now() - t0;
      stepsSinceMirror = 0; lastMirrorAt = Date.now();
      // 거울 읽기는 GPU 가 밀려 있으면 그만큼 JS 를 세웁니다(폰 실측 200 ms) — 느리면 훨씬 오래 미룹니다.
      mirrorHold = adaptiveRead && cost > SLOW_READ_MS ? t0 + cost + Math.min(8000, cost * 12) : 0;
      return unpackMeterMirror(b);
    },
  };
}
