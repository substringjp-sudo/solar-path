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
  ClampToEdgeWrapping, Mesh, NearestFilter, OrthographicCamera, PlaneGeometry, RGBAFormat, Scene, ShaderMaterial,
  UnsignedByteType, WebGLRenderTarget,
  type Texture, type WebGLRenderer,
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
/** HDR 물리 로그 측광 범위 (24 EV: 2^-18 ≈ 3.8e-6 ~ 2^6 = 64). */
export const HDR_LOG2_MIN = -18;
export const HDR_LOG2_MAX = 6;
/** 낮 기준 ACES 입력 키값(출력 ~18% 회색) 및 인간 시각 암순응 반치 휘도. */
export const HDR_KEY_DAY = 0.24;
export const HDR_ADAPT_LUM = 0.0012;
export const HDR_ADAPT_GAMMA = 0.38;

/** 순수 함수 — 16×16 로그-HDR 8비트 코드 → 장면 기하평균 물리 휘도(L_hdr). */
export function hdrLumOf(codes: ArrayLike<number>, stride = 4): number {
  let s = 0, n = 0;
  for (let i = 0; i < codes.length; i += stride) { s += codes[i] / 255; n++; }
  if (n === 0) return 0.02;
  const norm = s / n;
  return Math.pow(2, HDR_LOG2_MIN + norm * (HDR_LOG2_MAX - HDR_LOG2_MIN));
}

/** 순수 함수 — 물리 HDR 평균 휘도(L_hdr) → 단일 시각 순응 곡선 기반 목표 노출(E). */
export function hdrAutoExposure(hdrLum: number): number {
  const l = Math.max(1e-6, hdrLum);
  const key = HDR_KEY_DAY * Math.pow(l / (l + HDR_ADAPT_LUM), HDR_ADAPT_GAMMA);
  return Math.max(0.25, Math.min(3500, key / l));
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

const FRAG_HDR = [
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
  '      float l = clamp(dot(c, vec3(0.2126, 0.7152, 0.0722)), 1e-6, 64.0);',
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
let adaptiveRead = false;
export function setExposureMeterAdaptive(on: boolean): void { adaptiveRead = on; }
const SLOW_READ_MS = 40, HOLD_K = 4, MAX_HOLD_MS = 2000;

export interface ExposureMeter {
  /** 지난 프레임에 그려 둔 16×16 줄이기 결과만 읽습니다(`composer.render` 앞에 호출해 현재 프레임 GPU 패스 대기를 피함). */
  readPending(renderer: WebGLRenderer): void;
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
    capture,
    measure(renderer, src) {
      readPending(renderer);
      capture(renderer, src);
    },
    lastLum: () => lum,
    takeFresh: () => { const f = fresh; fresh = false; return f; },
    reset() { lum = null; fresh = false; drawn = false; holdUntil = 0; },
    dispose() { rt.dispose(); mat.dispose(); (quad.geometry as PlaneGeometry).dispose(); },
  };
}
