/**
 * gpuWeatherSim.ts — 모바일 GPU 핑퐁 FBO 기반 2D 중규모 기상 편미분방정식(PDE) 다운스케일러.
 *
 * ## 왜 GPU PDE 인가
 * 슈퍼컴퓨터(ECMWF/ICON)가 만든 성긴 격자(25~80 km, 1시간 간격) 사이를 단순 선형 보간하면
 * 전선(front)이나 구름 띠가 제자리에서 페이드인·아웃될 뿐 물리적으로 흐르거나 지형에 반응하지 않습니다.
 * 이 모듈은 `256×256` 핑퐁 `WebGLRenderTarget`(RGBA: R=저층, G=중층, B=상층, A=1) 위에서
 * 매 프레임(또는 시뮬레이션 시간 이동 시) 0.1~0.3 ms 이내에 다음 중규모 PDE 를 풉니다:
 *
 *   ∂C_b/∂t + v_b · ∇C_b = D_b ∇²C_b + λ_nudge (C_NWP,b(t) − C_b) + S_oro(x, v_low)
 *
 * 1. **Semi-Lagrangian RK2 이류(Advection)**: 무조건 안정(unconditionally stable)한 2단계 중점 역추적 +
 *    비발산 중규모 와도(curl) 섭동으로 전선과 구름 띠가 평면 PNG 처럼 미끄러지지 않고 자연스럽게 굽이칩니다.
 * 2. **CFL-안전 5점 라플라시안 확산(Diffusion)**: 성긴 격자 이음매와 수치 진동을 매끄럽게 메웁니다.
 * 3. **동화 NWP 배경장 너징(Nudging)**: CPU/C++ 가 자료동화한 매크로 쌍(`texA ↔ texB`, `mix`)으로
 *    부드럽게 완화(`1 - exp(-dt / tau)`)되어 물리적 발산 없이 예보와 관측을 충실히 따릅니다.
 * 4. **지형 강제 상승 / 푄 효과(Orographic Lift & Föhn)**: 광역 DEM 텍스처가 연결되어 있으면
 *    지형 기울기 `∇h` 와 저층 바람의 내적 `w_oro = v_low · ∇h` 로 풍상 사면 응결(+)·풍하 사면 건조(−)를 반영합니다.
 *
 * 출력은 정사각 `256×256` `WebGLRenderTarget.texture` 로, `macroPairGlsl` 의 정사각 분기(`sz.x <= sz.y`)를 통해
 * 기존 `genusMacroTexAB` / `farMacroTexAB` 샘플러에 **추가 텍스처 유닛 0개**로 바로 바인딩됩니다.
 */
import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NoColorSpace,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Texture,
  Vector2,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { TERRAIN_WAVE_GLSL, makeTerrainWaveUniforms, type TerrainWaveUniforms } from './terrainWaveField';

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const PDE_STEP_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform sampler2D uStateTex;    // 직전 스텝 상태 (R=low, G=mid, B=high, A=q_meso 수증기 잠재량)
uniform sampler2D uNwpPairTex;  // 동화된 NWP 거시 격자 (2n×n A|B 쌍 또는 n×n)
uniform float uNwpMix;          // A→B 시간 보간 계수 [0..1]
uniform float uInitMode;        // 1.0이면 NWP 배경장으로 즉시 초기화

uniform vec2 uTexelSize;        // 1.0 / simSize
uniform float uExtentKm;        // 도메인 폭 (기본 768 km)
uniform float uDtHours;         // 이번 스텝의 시간 증분 (hours)
uniform float uSimPhase;        // 누적 시간 (와도 섭동 위상용)

// 층별 수평 바람 (km/h, +x=동, +y=북)
uniform vec2 uWindLow;
uniform vec2 uWindMid;
uniform vec2 uWindHigh;

// 물리 파라미터
uniform vec3 uDiffK;            // CFL-안전 확산 가중치 (low, mid, high)
uniform float uNudgeAlpha;      // 배경장 완화 계수 1 - exp(-dt / tau)
uniform float uCurlAmpKmH;      // 중규모 비발산 와도 섭동 진폭 (km/h)
uniform float uBaseMoisture;    // 동화된 열역학 기저 수증기 잠재량 [0..1]
uniform float uInstability;     // 대기 불안정도 (CAPE 기반) [0..1]
uniform sampler2D uThermoTex;   // 공간 2D 열역학 장 (R=q_surf, G=rh_mid, B=instab, A=t_diff)
uniform float uThermoOn;        // 1.0이면 공간 열역학 장 사용

// 선택적 DEM 지형 강제 상승/푄 효과
uniform float uDemOn;
uniform sampler2D uDemTex;      // R/G/B Terrarium 또는 R 정규화 고도
uniform float uDemScaleM;       // <= 0 이면 Terrarium RGB, > 0 이면 R * uDemScaleM
uniform float uOroStrength;     // 지형 응결/건조 강도
uniform vec2 uDemObs;           // 관측자의 DEM 블록 내 소수 타일 좌표 (0..uDemBlock)
uniform float uDemSpanKm;       // DEM 타일 1장의 지상 폭 (km). <= 0 이면 전체 도메인 매핑
uniform float uDemBlock;        // DEM 블록 한 변의 타일 수 (예: 3)
${TERRAIN_WAVE_GLSL}

vec3 sampleNwp(vec2 uv) {
  ivec2 sz = textureSize(uNwpPairTex, 0);
  float n = max(1.0, float(sz.y));
  vec2 c = clamp(uv, vec2(0.5 / n), vec2(1.0 - 0.5 / n));
  bool isSingle = sz.x <= sz.y;
  vec2 uvA = isSingle ? c : vec2(c.x * 0.5, c.y);
  vec2 uvB = isSingle ? c : vec2(c.x * 0.5 + 0.5, c.y);
  vec3 a = texture2D(uNwpPairTex, uvA).rgb;
  vec3 b = texture2D(uNwpPairTex, uvB).rgb;
  return isSingle ? a : mix(a, b, clamp(uNwpMix, 0.0, 1.0));
}

// 비발산 2D 스트림함수 ψ(x,y) 의 회전(curl = ∂ψ/∂y, -∂ψ/∂x)으로 중규모 에디 생성
vec2 mesoscaleCurlKmH(vec2 uv, float phase) {
  vec2 p = uv * 6.2831853 * 3.0;
  float s1 = sin(p.x + phase * 0.35);
  float c1 = cos(p.x + phase * 0.35);
  float s2 = sin(p.y * 1.15 - phase * 0.27);
  float c2 = cos(p.y * 1.15 - phase * 0.27);
  vec2 curl1 = vec2(s1 * c2 * 1.15, -c1 * s2);

  vec2 q = uv * 6.2831853 * 7.0 + vec2(1.7, -2.3);
  vec2 curl2 = vec2(cos(q.y + phase * 0.6), -sin(q.x - phase * 0.5)) * 0.45;
  return (curl1 + curl2) * uCurlAmpKmH;
}

// Sundqvist(1989) 격자 운량: 임계 상대습도 0.75 위에서 1 − √((1 − RH)/(1 − RHc)).
float sundqvistCover(float rh) { return 1.0 - sqrt(clamp((1.0 - rh) / 0.25, 0.0, 1.0)); }

// Semi-Lagrangian RK2 중점 역추적
vec2 backtraceUv(vec2 uv, vec2 windKmH, float dtH) {
  vec2 v0 = windKmH + mesoscaleCurlKmH(uv, uSimPhase);
  vec2 uvMid = clamp(uv - (v0 * (0.5 * dtH)) / max(1.0, uExtentKm), vec2(0.002), vec2(0.998));
  vec2 vMid = windKmH + mesoscaleCurlKmH(uvMid, uSimPhase);
  return clamp(uv - (vMid * dtH) / max(1.0, uExtentKm), vec2(0.002), vec2(0.998));
}

// PDE 도메인 UV (+x=동, +y=북) → Web Mercator DEM 패치 UV (+x=동, +y=남) 변환 및 해발 고도(m) 디코드
float sampleDemMeters(vec2 simUv, out float insideW) {
  vec2 demUv = simUv;
  insideW = 1.0;
  if (uDemSpanKm > 0.01 && uDemBlock > 0.5) {
    vec2 relKm = (simUv - 0.5) * uExtentKm;
    demUv = (uDemObs + vec2(relKm.x, -relKm.y) / uDemSpanKm) / uDemBlock;
    vec2 e = min(demUv, 1.0 - demUv);
    insideW = smoothstep(0.01, 0.08, min(e.x, e.y));
  }
  vec4 d = texture2D(uDemTex, clamp(demUv, vec2(0.002), vec2(0.998)));
  if (insideW <= 1e-4) return 0.0;
  if (uDemScaleM > 0.0) return max(0.0, d.r * uDemScaleM);
  // Terrarium 정수 반올림 복원 (fp16 오차 방지) + 해저 수심(음수)은 해수면 0m 로 클램프
  vec3 c = floor(d.rgb * 255.0 + 0.5);
  float h = c.r * 256.0 + c.g + c.b / 256.0 - 32768.0;
  return max(0.0, h);
}

void main() {
  vec3 nwp = sampleNwp(vUv);
  vec4 thTex = texture2D(uThermoTex, vUv);
  vec4 th = mix(vec4(uBaseMoisture, 0.5, uInstability, 0.5), thTex, step(0.5, uThermoOn));
  float localMoist = mix(uBaseMoisture, th.r, uThermoOn);
  float localInstab = mix(uInstability, th.b, uThermoOn);
  float qTarget = clamp(mix(localMoist, max(nwp.r, nwp.g * 0.8), 0.45), 0.0, 1.0);

  if (uInitMode > 0.5) {
    gl_FragColor = vec4(clamp(nwp, 0.0, 1.0), qTarget);
    return;
  }

  // 1. 층별 Semi-Lagrangian RK2 이류 (저층 바람으로 중규모 수증기장 A 도 함께 이류)
  vec2 uvL = backtraceUv(vUv, uWindLow, uDtHours);
  vec2 uvM = backtraceUv(vUv, uWindMid, uDtHours);
  vec2 uvH = backtraceUv(vUv, uWindHigh, uDtHours);

  vec4 sLow = texture2D(uStateTex, uvL);
  float cL = sLow.r;
  float qAdv = sLow.a;
  float cM = texture2D(uStateTex, uvM).g;
  float cH = texture2D(uStateTex, uvH).b;
  vec3 adv = vec3(cL, cM, cH);

  // 2. CFL-안전 5점 라플라시안 확산 (격자 빈틈 및 수증기장 평활화)
  vec2 dx = vec2(uTexelSize.x, 0.0);
  vec2 dy = vec2(0.0, uTexelSize.y);
  vec4 sCenter = texture2D(uStateTex, vUv);
  vec4 sLap = 0.25 * (
    texture2D(uStateTex, clamp(vUv + dx, vec2(0.002), vec2(0.998))) +
    texture2D(uStateTex, clamp(vUv - dx, vec2(0.002), vec2(0.998))) +
    texture2D(uStateTex, clamp(vUv + dy, vec2(0.002), vec2(0.998))) +
    texture2D(uStateTex, clamp(vUv - dy, vec2(0.002), vec2(0.998)))
  ) - sCenter;
  float dtDiff = clamp(uDtHours * 12.0, 0.0, 1.0);
  vec3 nextC = adv + (uDiffK * dtDiff) * sLap.rgb;
  float nextQ = qAdv + (0.16 * dtDiff) * sLap.a;

  // 3. 동화된 NWP 배경장 및 열역학 수증기장으로의 연속 너징 (경계/장기 발산 방지)
  vec2 edgeDist = min(vUv, 1.0 - vUv);
  float edgeBlend = 1.0 - smoothstep(0.015, 0.08, min(edgeDist.x, edgeDist.y));
  float alpha = clamp(max(uNudgeAlpha, edgeBlend * 0.65 * dtDiff), 0.0, 1.0);
  vec3 nudgeT = nwp;
  // 실험: 지형 산악파 — 층 높이에서 η 만큼 들어 올려진 공기는 건조단열로 식어 상대습도가 RH·e^(0.67η[km])
  // (9.8 K/km × 6.8 %/K). Sundqvist 운량 C(RH) 의 차이만큼 목표 운량을 옮김: 파 마루에 제자리 구름, 골 · 풍하 사면은 맑은 틈(푄).
  if (uWaveOn > 0.5) {
    vec2 relW = (vUv - 0.5) * uExtentKm;
    float iL = 0.0, iM = 0.0;
    float eL = waveEta(relW, uWaveLayerKm.x, iL) * 0.001, eM = waveEta(relW, uWaveLayerKm.y, iM) * 0.001;
    float rh = clamp(nextQ, 0.0, 1.0);
    nudgeT.r += iL * (sundqvistCover(rh * exp(0.67 * eL)) - sundqvistCover(rh));
    nudgeT.g += iM * (sundqvistCover(rh * exp(0.67 * eM)) - sundqvistCover(rh));
    nudgeT = clamp(nudgeT, 0.0, 1.0);
  }
  nextC = mix(nextC, nudgeT, alpha);
  nextQ = mix(nextQ, qTarget, alpha);

  // 4. 선택적 지형 강제 상승(풍상 수증기 수렴·응결) 및 푄(풍하 건조) 항
  if (uDemOn > 0.5 && uOroStrength > 1e-4) {
    float cellM = max(500.0, (uExtentKm * 1000.0) * uTexelSize.x);
    float wE = 0.0, wW = 0.0, wN = 0.0, wS = 0.0;
    float hE = sampleDemMeters(vUv + dx, wE);
    float hW = sampleDemMeters(vUv - dx, wW);
    float hN = sampleDemMeters(vUv + dy, wN);
    float hS = sampleDemMeters(vUv - dy, wS);
    float insideW = min(min(wE, wW), min(wN, wS));
    if (insideW > 1e-4) {
      vec2 gradH = vec2(hE - hW, hN - hS) / (2.0 * cellM);
      vec2 windLowMs = uWindLow / 3.6;
      float wOro = dot(windLowMs, gradH);
      float stepOro = insideW * uOroStrength * clamp(uDtHours * 4.0, 0.0, 1.0);
      float xOro = clamp(wOro * 3.5, -6.0, 6.0);
      float oroDelta = xOro / sqrt(1.0 + xOro * xOro) * stepOro;
      float midDelta = 0.45 * oroDelta;
      // 실험: 지형 산악파 — 지면 기울기 대신 층 높이의 w = (U·∇)η (z→0 이면 같은 항). 중층은 제 높이 · 제 바람으로.
      if (uWaveOn > 0.5) {
        vec2 relW = (vUv - 0.5) * uExtentKm;
        float iL = 0.0, iM = 0.0;
        float xl = clamp(waveW(relW, uWaveLayerKm.x, windLowMs, iL) * 3.5, -6.0, 6.0);
        float xm = clamp(waveW(relW, uWaveLayerKm.y, uWindMid / 3.6, iM) * 3.5, -6.0, 6.0);
        oroDelta = mix(oroDelta, xl / sqrt(1.0 + xl * xl) * stepOro, iL);
        midDelta = mix(midDelta, xm / sqrt(1.0 + xm * xm) * stepOro, iM);
      }
      nextQ = clamp(nextQ + oroDelta * (0.45 + 0.55 * nextQ), 0.0, 1.0);
      float moistBoost = 0.55 + 0.65 * nextQ;
      nextC.r += oroDelta * moistBoost * (0.35 + 0.65 * nextC.r);
      nextC.g += midDelta * moistBoost * (0.25 + 0.75 * nextC.g);
    }
  }

  // 5. 과포화 수증기 → 저·중층 응결 피드백 (불안정도가 높을수록 완만하게 강화)
  float stepW = clamp(uDtHours * 4.0, 0.0, 1.0);
  float condFb = clamp((nextQ - 0.62) * (0.04 + 0.06 * localInstab) * stepW, -0.02, 0.03);
  nextC.r += condFb;
  nextC.g += condFb * 0.45;

  gl_FragColor = vec4(clamp(nextC, 0.0, 1.0), clamp(nextQ, 0.0, 1.0));
}
`;

export interface GpuWeatherDemConfig {
  /** <= 0 이면 Terrarium RGB, > 0 이면 R 채널 정규화 고도(m) */
  scaleM?: number;
  /** 지형 응결/푄 강도 (기본 0.16, 범위 0..0.4) */
  strength?: number;
  /** 관측자의 DEM 블록 내 소수 타일 좌표 (0..blockTiles) */
  observerU?: number;
  observerV?: number;
  /** DEM 타일 1장의 지상 폭 (km) */
  tileSpanKm?: number;
  /** DEM 블록 한 변의 타일 수 */
  blockTiles?: number;
}

export interface GpuWeatherStepParams {
  /** 동화된 NWP 거시 쌍 텍스처 (`2n×n` 또는 `n×n`) */
  nwpPairTex: Texture;
  /** `texA → texB` 시간 보간 계수 `[0..1]` */
  nwpMix: number;
  /** 도메인 폭 (km, 기본 768) */
  extentKm: number;
  /** 스텝 시간 간격 (초, simTimeSec 미지정 시 폴백) */
  dtSec: number;
  /** 앱 시뮬레이션 절대 시각 (초). 지정 시 렌더 dt 대신 시뮬레이션 시간 Δ로 진행 */
  simTimeSec?: number;
  /** 층별 바람 (km/h, [+동, +북]) */
  windLow: [number, number];
  windMid: [number, number];
  windHigh: [number, number];
  /** 배경장 완화 시정수(초, 기본 900s = 15분) */
  nudgeTauSec?: number;
  /** 중규모 와도 섭동 진폭(km/h, 기본 6 km/h) */
  curlAmpKmH?: number;
  /** 동화된 열역학 기저 수증기 잠재량 [0..1] */
  baseMoisture?: number;
  /** 대기 불안정도 (CAPE 기반) [0..1] */
  instability?: number;
  /** 공간 2D 열역학 텍스처 (64×64 RGBA: R=q_surf, G=rh_mid, B=instab, A=t_diff) */
  thermoTex?: Texture | null;
  /** 강제 초기화 여부 (위치·날짜 점프 시) */
  forceReset?: boolean;
}

export interface GpuWeatherSim {
  /** 현재 활성 여부 (FBO 생성 성공 시 true) */
  readonly active: boolean;
  /** 시뮬레이션 격자 크기 (기본 256) */
  readonly size: number;
  /** 최신 시뮬레이션 결과 텍스처 (`256×256` RGBA, `genusMacroTexAB` 에 직접 바인딩 가능) */
  readonly texture: Texture | null;
  /** 선택적 광역 DEM 텍스처 연결 (null 이면 지형 항 비활성) */
  setDemTexture(tex: Texture | null, scaleMOrConfig?: number | GpuWeatherDemConfig, strength?: number): void;
  /** NWP 배경장으로 즉시 초기화 예약 */
  reset(): void;
  /** GPU 핑퐁 FBO 에서 1 스텝(또는 초기화 패스) 실행. readPixels 0회. */
  step(renderer: WebGLRenderer, params: GpuWeatherStepParams): Texture | null;
  /** GPU 리소스 해제 */
  dispose(): void;
}

/** 한 걸음의 셰이더 값. */
export interface WeatherSimPass { init: boolean; dtHours: number; phase: number; nudge: number }
export interface WeatherSimClock {
  /** 이번에 돌릴 걸음들. 시간이 멈춰 있으면 빈 배열. */
  advance(p: { dtSec: number; simTimeSec?: number; nudgeTauSec?: number; forceReset?: boolean }): WeatherSimPass[];
  reset(): void;
}

/** 운량 장의 시간 걸음 — 처음 · 되감기 · 건너뛰기면 예보로 다시 시작해 20분 풀고, 아니면 3분 이하로 나눠 감. WebGL2 · WebGPU 가 같이 씀. */
export function createWeatherSimClock(): WeatherSimClock {
  let started = false;
  let last: number | null = null;
  let phase = 0;
  return {
    reset() { started = false; last = null; },
    advance(p) {
      const hasSimTime = typeof p.simTimeSec === 'number' && Number.isFinite(p.simTimeSec);
      const rawDelta = hasSimTime && last !== null ? p.simTimeSec! - last : 0;
      const init = !started || !!p.forceReset || (hasSimTime && (rawDelta < -1e-3 || rawDelta > 7200));
      const deltaSec = hasSimTime
        ? (init ? 0 : Math.max(0, rawDelta))
        : Math.max(0, Math.min(180, Number.isFinite(p.dtSec) ? p.dtSec : 0));
      if (hasSimTime) last = p.simTimeSec!;
      // 시뮬레이션 시간이 정지해 있으면 GPU 패스를 건너뛰어 프레임레이트 의존 드리프트·블러를 원천 차단
      if (!init && deltaSec <= 1e-4) return [];
      started = true;
      const tauSec = Math.max(60, p.nudgeTauSec ?? 900);
      const step = (sec: number): WeatherSimPass => {
        phase = (phase + (sec / 3600) * 2.5) % 628.3185;
        return { init: false, dtHours: sec / 3600, phase, nudge: Math.min(0.85, 1 - Math.exp(-sec / tauSec)) };
      };
      if (init) {
        phase = hasSimTime ? (((p.simTimeSec! / 3600) * 2.5) % 628.3185 + 628.3185) % 628.3185 : 0;
        // 시간 되감기·점프·초기화 시 결정론적 워밍업(4스텝 × 300초 = 20분 물리 평형)
        return [{ init: true, dtHours: 0, phase, nudge: 1 }, step(300), step(300), step(300), step(300)];
      }
      const steps = Math.max(1, Math.min(12, Math.ceil(deltaSec / 180)));
      const sub = Math.min(180, deltaSec / steps);
      return Array.from({ length: steps }, () => step(sub));
    },
  };
}

/**
 * `256×256` GPU 핑퐁 FBO 중규모 기상 PDE 솔버를 생성합니다.
 * `EXT_color_buffer_half_float` 또는 `EXT_color_buffer_float` 미지원 기기에서는
 * 8비트 양자화로 PDE 증분이 소실되므로 시뮬레이션을 안전하게 비활성화(`active = false`)합니다.
 */
export function createGpuWeatherSim(renderer: WebGLRenderer, size = 256, wave?: TerrainWaveUniforms): GpuWeatherSim {
  const simSize = Math.max(64, Math.min(512, Math.round(size)));
  let active = false;
  let initialized = false;
  let ping = 0;
  const clock = createWeatherSimClock();

  let rtA: WebGLRenderTarget | null = null;
  let rtB: WebGLRenderTarget | null = null;
  let simScene: Scene | null = null;
  let simCam: OrthographicCamera | null = null;
  let simMat: ShaderMaterial | null = null;
  let simQuad: Mesh | null = null;

  try {
    const hasHalfFloat = renderer.extensions.has('EXT_color_buffer_half_float') || renderer.extensions.has('EXT_color_buffer_float');
    if (!hasHalfFloat) {
      throw new Error('HalfFloat render target unsupported');
    }
    const texType = HalfFloatType;
    const mkTarget = () => {
      const rt = new WebGLRenderTarget(simSize, simSize, {
        format: RGBAFormat,
        type: texType,
        minFilter: LinearFilter,
        magFilter: LinearFilter,
        wrapS: ClampToEdgeWrapping,
        wrapT: ClampToEdgeWrapping,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false,
      });
      rt.texture.colorSpace = NoColorSpace;
      return rt;
    };
    rtA = mkTarget();
    rtB = mkTarget();
    simCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    simScene = new Scene();
    simMat = new ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: PDE_STEP_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: { ...(wave ?? makeTerrainWaveUniforms()),
        uStateTex: { value: rtA.texture },
        uNwpPairTex: { value: null },
        uNwpMix: { value: 0 },
        uInitMode: { value: 1 },
        uTexelSize: { value: new Vector2(1 / simSize, 1 / simSize) },
        uExtentKm: { value: 768 },
        uDtHours: { value: 0 },
        uSimPhase: { value: 0 },
        uWindLow: { value: new Vector2(0, 0) },
        uWindMid: { value: new Vector2(0, 0) },
        uWindHigh: { value: new Vector2(0, 0) },
        uDiffK: { value: { x: 0.14, y: 0.12, z: 0.10 } },
        uNudgeAlpha: { value: 0.15 },
        uCurlAmpKmH: { value: 6.0 },
        uBaseMoisture: { value: 0.55 },
        uInstability: { value: 0.25 },
        uThermoTex: { value: null },
        uThermoOn: { value: 0 },
        uDemOn: { value: 0 },
        uDemTex: { value: null },
        uDemScaleM: { value: 0 },
        uOroStrength: { value: 0.16 },
        uDemObs: { value: new Vector2(1.5, 1.5) },
        uDemSpanKm: { value: 0 },
        uDemBlock: { value: 0 },
      },
    });
    simQuad = new Mesh(new PlaneGeometry(2, 2), simMat);
    simQuad.frustumCulled = false;
    simScene.add(simQuad);
    active = true;
  } catch {
    active = false;
    rtA?.dispose();
    rtB?.dispose();
    rtA = null;
    rtB = null;
  }

  const currentOutTarget = () => (ping === 0 ? rtA : rtB);

  return {
    get active() {
      return active;
    },
    get size() {
      return simSize;
    },
    get texture() {
      return active && initialized ? (currentOutTarget()?.texture ?? null) : null;
    },
    setDemTexture(tex, scaleMOrConfig = 0, strength = 0.16) {
      if (!simMat) return;
      const u = simMat.uniforms;
      u.uDemTex.value = tex;
      u.uDemOn.value = tex ? 1 : 0;
      if (typeof scaleMOrConfig === 'object' && scaleMOrConfig !== null) {
        u.uDemScaleM.value = scaleMOrConfig.scaleM ?? 0;
        u.uOroStrength.value = Math.max(0, Math.min(0.4, scaleMOrConfig.strength ?? 0.16));
        (u.uDemObs.value as Vector2).set(scaleMOrConfig.observerU ?? 1.5, scaleMOrConfig.observerV ?? 1.5);
        u.uDemSpanKm.value = Math.max(0, scaleMOrConfig.tileSpanKm ?? 0);
        u.uDemBlock.value = Math.max(0, scaleMOrConfig.blockTiles ?? 0);
      } else {
        u.uDemScaleM.value = scaleMOrConfig ?? 0;
        u.uOroStrength.value = Math.max(0, Math.min(0.4, strength));
        u.uDemSpanKm.value = 0;
        u.uDemBlock.value = 0;
      }
    },
    reset() {
      initialized = false;
      clock.reset();
    },
    step(r, params) {
      if (!active || !rtA || !rtB || !simScene || !simCam || !simMat) return null;

      const passes = clock.advance({ ...params, forceReset: params.forceReset || !initialized });
      if (passes.length === 0) return currentOutTarget()?.texture ?? null;

      const u = simMat.uniforms;
      u.uNwpPairTex.value = params.nwpPairTex;
      u.uNwpMix.value = Math.max(0, Math.min(1, params.nwpMix));
      u.uExtentKm.value = Math.max(64, params.extentKm);
      (u.uWindLow.value as Vector2).set(params.windLow[0], params.windLow[1]);
      (u.uWindMid.value as Vector2).set(params.windMid[0], params.windMid[1]);
      (u.uWindHigh.value as Vector2).set(params.windHigh[0], params.windHigh[1]);
      u.uCurlAmpKmH.value = params.curlAmpKmH ?? 6.0;
      u.uBaseMoisture.value = Math.max(0, Math.min(1, params.baseMoisture ?? 0.55));
      u.uInstability.value = Math.max(0, Math.min(1, params.instability ?? 0.25));
      u.uThermoTex.value = params.thermoTex ?? null;
      u.uThermoOn.value = params.thermoTex ? 1 : 0;

      const prevTarget = r.getRenderTarget();
      const prevAutoClear = r.autoClear;
      r.autoClear = false;

      try {
        for (const pass of passes) {
          u.uStateTex.value = (ping === 0 ? rtA : rtB).texture;
          u.uInitMode.value = pass.init ? 1 : 0;
          u.uDtHours.value = pass.dtHours;
          u.uSimPhase.value = pass.phase;
          u.uNudgeAlpha.value = pass.nudge;
          r.setRenderTarget(ping === 0 ? rtB : rtA);
          r.render(simScene, simCam);
          ping = 1 - ping;
        }
        initialized = true;
      } finally {
        r.setRenderTarget(prevTarget);
        r.autoClear = prevAutoClear;
      }
      return currentOutTarget()?.texture ?? null;
    },
    dispose() {
      active = false;
      initialized = false;
      rtA?.dispose();
      rtB?.dispose();
      simQuad?.geometry.dispose();
      simMat?.dispose();
      rtA = null;
      rtB = null;
      simQuad = null;
      simMat = null;
      simScene = null;
      simCam = null;
    },
  };
}
