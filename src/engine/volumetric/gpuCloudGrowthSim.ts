/**
 * gpuCloudGrowthSim.ts — 모바일 GPU 핑퐁 FBO 기반 4층 근거리 구름 생성·성장 PDE 솔버.
 *
 * ## 물리 모형 (구름씨 → 수증기 결집 → 잠열 부력·상승기류 → 구름 성장·소멸)
 * 단일 `256×256` RGBA HalfFloat 핑퐁 `WebGLRenderTarget` 을 **2×2 사분면 아틀라스(층당 `128×128`)** 로 분할해
 * 근거리 도메인(`tileKm`, 기본 24 km) 위 4개 구름층의 생성·성장을 매 프레임 0.1~0.25 ms 내에 병렬 계산합니다.
 *
 * 각 텍셀의 RGBA 상태 벡터:
 * - `R = q_v` : 가용 수증기량 `[0..1]`
 * - `G = q_c` : 응결된 구름 물방울/빙정 질량 `[0..1]`
 * - `B = w`   : 연직 상승기류 / 부력 (`0.5` 중립, `> 0.5` 상승, `< 0.5` 하강)
 * - `A = m`   : 구름 성장 성숙도 / 연직 탑 발달 지수 `[0..1]`
 *
 * 운종 레짐(`uRegime[0..3]`)별로 동일한 수증기·응결·확산 방정식의 계수만 달라집니다:
 * - `0 = convective` (`cu/cg/cb/cbanvil`): 강한 수증기 수렴, 잠열 부력 상승, 탑/모루 성장, 측면 유입·증발
 * - `1 = cellular`   (`sc/ac`)           : 중간 부력, 세포 간 수증기 경쟁·정렬
 * - `2 = stratiform` (`st/as/ns`)        : 높은 수평 확산, 완만한 층상 응결·지형 강제 상승 반응
 * - `3 = cirrus`     (`ci/cs`)           : 약한 부력, 바람 방향 전단 연신과 완만한 빙정 승화/응결
 *
 * **Zero `readPixels`**, **Zero per-frame GC allocation**, `customCloudPass.ts` 에 단일 `tGrowth` 샘플러로 직결됩니다.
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
  UnsignedByteType,
  Vector2,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import type { GpuWeatherDemConfig } from './gpuWeatherSim';

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const CLOUD_GROWTH_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform sampler2D uStateTex;      // 직전 2x2 아틀라스 상태 (R=qv, G=qc, B=w, A=m)
uniform sampler2D uSeedTex;       // 4층 근거리 날씨 타일 (구름씨/응결핵 분포, RGBA)
uniform sampler2D uMacroTex;      // 256x256 GPU 중규모 기상 PDE (RGB=구름, A=q_meso 수증기)
uniform float uMacroOn;           // 1.0이면 중규모 수증기/구름장 연동
uniform float uMacroIsPair;       // 1.0이면 2N×N A|B 쌍 텍스처
uniform float uMacroMix;          // A→B 보간 계수
uniform float uMacroExtentKm;     // 중규모 도메인 폭 (기본 768 km)

uniform float uInitMode;          // 1.0이면 초기 평형 상태로 즉시 리셋
uniform float uTileKm;            // 근거리 타일 폭 (기본 24 km)
uniform float uDtSec;             // 이번 스텝 시간 증분 (초)
uniform float uSimPhase;          // 누적 위상 (난류/대류 섭동용)
uniform float uBaseMoisture;      // 동화된 열역학 기저 수증기 [0..1]
uniform float uInstability;       // 대기 불안정도 (CAPE 기반) [0..1]
uniform float uConvectionPhase;   // 일중 대류 위상 [0..1]

// 4개 레인별 파라미터 (x=lane0, y=lane1, z=lane2, w=lane3)
uniform vec4 uWindU;              // 동쪽 바람 (km/h)
uniform vec4 uWindV;              // 북쪽 바람 (km/h)
uniform vec4 uRegime;             // 0=convective, 1=cellular, 2=stratiform, 3=cirrus
uniform vec4 uBuoyancy;           // 레인별 대류 부력 가중치 [0..1]
uniform vec4 uTargetCover;        // 레인별 예보 목표 운량 [0..1]
uniform vec4 uActive;             // 레인별 활성 (0/1)

// 선택적 DEM 지형 강제 상승
uniform float uDemOn;
uniform sampler2D uDemTex;
uniform float uDemScaleM;
uniform float uOroStrength;
uniform vec2 uDemObs;
uniform float uDemSpanKm;
uniform float uDemBlock;

const float LANE_N = 128.0;
const float HALF_TEX = 0.5 / 128.0;
const float INNER_SPAN = 127.0 / 128.0;

// 주기적 로컬 UV [0..1) → 해당 사분면 아틀라스 내부 텍셀 중심 좌표 (사분면 간 블리드 차단)
vec2 toAtlasUv(vec2 localUv, vec2 quadOrigin) {
  vec2 w = fract(localUv);
  return quadOrigin + (HALF_TEX + w * INNER_SPAN) * 0.5;
}

float pickLane(vec4 v, float idx) {
  if (idx < 0.5) return v.x;
  if (idx < 1.5) return v.y;
  if (idx < 2.5) return v.z;
  return v.w;
}

vec4 sampleMacroAt(vec2 relKm) {
  vec2 muv = clamp(relKm / max(uMacroExtentKm, 64.0) + 0.5, vec2(0.004), vec2(0.996));
  if (uMacroIsPair < 0.5) {
    return texture2D(uMacroTex, muv);
  }
  vec4 a = texture2D(uMacroTex, vec2(muv.x * 0.5, muv.y));
  vec4 b = texture2D(uMacroTex, vec2(muv.x * 0.5 + 0.5, muv.y));
  return mix(a, b, clamp(uMacroMix, 0.0, 1.0));
}

float sampleDemMeters(vec2 relKm, out float insideW) {
  insideW = 1.0;
  vec2 demUv = relKm / max(uTileKm, 1.0) + 0.5;
  if (uDemSpanKm > 0.01 && uDemBlock > 0.5) {
    demUv = (uDemObs + vec2(relKm.x, -relKm.y) / uDemSpanKm) / uDemBlock;
    vec2 e = min(demUv, 1.0 - demUv);
    insideW = smoothstep(0.01, 0.08, min(e.x, e.y));
    if (insideW <= 1e-4) return 0.0;
  }
  vec4 d = texture2D(uDemTex, clamp(demUv, vec2(0.002), vec2(0.998)));
  if (uDemScaleM > 0.0) return max(0.0, d.r * uDemScaleM);
  vec3 c = floor(d.rgb * 255.0 + 0.5);
  float h = c.r * 256.0 + c.g + c.b / 256.0 - 32768.0;
  return max(0.0, h);
}

// 근거리 미세 비발산 와도 섭동 (km/h)
vec2 microCurlKmH(vec2 loc, float phase, float seedOff) {
  vec2 p = loc * 6.2831853 * 2.0 + vec2(seedOff * 1.37, -seedOff * 0.91);
  float c1 = cos(p.y + phase * 0.45);
  float s1 = sin(p.x - phase * 0.38);
  vec2 q = loc * 6.2831853 * 5.0 + vec2(seedOff * 2.1, seedOff * 1.7);
  float c2 = cos(q.y - phase * 0.72) * 0.45;
  float s2 = sin(q.x + phase * 0.63) * 0.45;
  return vec2(c1 + c2, -(s1 + s2)) * 2.4;
}

void main() {
  float col = vUv.x < 0.5 ? 0.0 : 1.0;
  float row = vUv.y < 0.5 ? 0.0 : 1.0;
  float laneIdx = col + row * 2.0;
  vec2 quadOrigin = vec2(col, row) * 0.5;
  vec2 localUv = fract(vUv * 2.0);

  float isActive = pickLane(uActive, laneIdx);
  if (isActive < 0.5) {
    gl_FragColor = vec4(uBaseMoisture, 0.0, 0.5, 0.0);
    return;
  }

  float regime = pickLane(uRegime, laneIdx);
  float buoyGain = pickLane(uBuoyancy, laneIdx);
  float targetCov = pickLane(uTargetCover, laneIdx);
  vec2 windKmH = vec2(pickLane(uWindU, laneIdx), pickLane(uWindV, laneIdx));

  // 구름씨(응결핵) 분포: 4층 날씨 타일의 해당 채널
  vec4 seedAll = texture2D(uSeedTex, localUv);
  float seedVal = pickLane(seedAll, laneIdx);

  // 관측점 중심 상대 좌표 (km) 및 중규모 수증기장 연동
  vec2 relKm = (localUv - 0.5) * uTileKm;
  float qMeso = uBaseMoisture;
  if (uMacroOn > 0.5) {
    vec4 mac = sampleMacroAt(relKm);
    // gpuWeatherSim A 채널이 중규모 수증기 잠재량; NWP 원본이면 A=1 이므로 기저 습도와 혼합
    float macQ = mac.a < 0.995 ? mac.a : mix(uBaseMoisture, max(mac.r, mac.g * 0.85), 0.4);
    qMeso = clamp(mix(uBaseMoisture, macQ, 0.65), 0.0, 1.0);
  }

  // 레짐별 물리 계수 설정
  // 0=convective, 1=cellular, 2=stratiform, 3=cirrus
  float isConv = 1.0 - step(0.5, regime);
  float isCell = step(0.5, regime) * (1.0 - step(1.5, regime));
  float isStrat = step(1.5, regime) * (1.0 - step(2.5, regime));
  float isCirr = step(2.5, regime);

  float diffQv = isConv * 0.14 + isCell * 0.16 + isStrat * 0.22 + isCirr * 0.18;
  float diffQc = isConv * 0.06 + isCell * 0.10 + isStrat * 0.18 + isCirr * 0.14;
  float diffW  = isConv * 0.10 + isCell * 0.12 + isStrat * 0.16 + isCirr * 0.14;
  float qSatBase = isConv * 0.42 + isCell * 0.46 + isStrat * 0.48 + isCirr * 0.52;

  if (uInitMode > 0.5) {
    float qc0 = clamp(seedVal * (0.65 + 0.35 * qMeso), 0.0, 1.0);
    float qv0 = clamp(mix(qMeso, 0.35 + 0.65 * seedVal, 0.35) - qc0 * 0.18, 0.0, 1.0);
    float w0 = clamp(0.5 + (qc0 - 0.35) * (0.18 * isConv + 0.08 * isCell) * (0.5 + 0.5 * uInstability), 0.35, 0.72);
    float m0 = clamp(qc0 * (0.55 * isConv + 0.35 * isCell + 0.20 * isStrat + 0.15 * isCirr), 0.0, 1.0);
    gl_FragColor = vec4(qv0, qc0, w0, m0);
    return;
  }

  // 1. Semi-Lagrangian RK2 이류 (바람 + 근거리 미세 와도, 타일 주기 경계)
  float dtH = clamp(uDtSec, 0.0, 12.0) / 3600.0;
  float dtS = clamp(uDtSec, 0.0, 2.0);
  // 구름 성장 시뮬레이션은 시각적으로 자연스러운 호흡 속도로 스케일
  float dtPhys = clamp(dtS * 0.35, 0.002, 0.25);

  vec2 v0 = windKmH + microCurlKmH(localUv, uSimPhase, laneIdx);
  vec2 locMid = localUv - (v0 * (0.5 * dtH)) / max(uTileKm, 1.0);
  vec2 vMid = windKmH + microCurlKmH(locMid, uSimPhase, laneIdx);
  vec2 locBack = localUv - (vMid * dtH) / max(uTileKm, 1.0);

  vec4 adv = texture2D(uStateTex, toAtlasUv(locBack, quadOrigin));

  // 2. 사분면 내부 5점 라플라시안 확산 및 주변 수증기 수렴
  vec2 dLocX = vec2(1.0 / LANE_N, 0.0);
  vec2 dLocY = vec2(0.0, 1.0 / LANE_N);
  vec4 sC = texture2D(uStateTex, toAtlasUv(localUv, quadOrigin));
  vec4 sN = texture2D(uStateTex, toAtlasUv(localUv + dLocY, quadOrigin));
  vec4 sS = texture2D(uStateTex, toAtlasUv(localUv - dLocY, quadOrigin));
  vec4 sE = texture2D(uStateTex, toAtlasUv(localUv + dLocX, quadOrigin));
  vec4 sW = texture2D(uStateTex, toAtlasUv(localUv - dLocX, quadOrigin));
  vec4 lap = 0.25 * (sN + sS + sE + sW) - sC;

  float qv = adv.r + diffQv * lap.r;
  float qc = adv.g + diffQc * lap.g;
  float w  = adv.b + diffW  * lap.b;
  float m  = adv.a + 0.08   * lap.a;

  // 3. 선택적 지형 강제 상승(DEM) → 국소 상승기류 및 수증기 공급
  float wOro = 0.0;
  if (uDemOn > 0.5 && uOroStrength > 1e-4 && (isConv + isCell + isStrat) > 0.5) {
    float cellM = max(100.0, (uTileKm * 1000.0) / LANE_N);
    float fE = 0.0, fW = 0.0, fN = 0.0, fS = 0.0;
    float dKm = uTileKm / LANE_N;
    float hE = sampleDemMeters(relKm + vec2(dKm, 0.0), fE);
    float hW = sampleDemMeters(relKm - vec2(dKm, 0.0), fW);
    float hN = sampleDemMeters(relKm + vec2(0.0, dKm), fN);
    float hS = sampleDemMeters(relKm - vec2(0.0, dKm), fS);
    float inW = min(min(fE, fW), min(fN, fS));
    if (inW > 1e-4) {
      vec2 gradH = vec2(hE - hW, hN - hS) / (2.0 * cellM);
      float rawOro = dot(windKmH / 3.6, gradH);
      float xO = clamp(rawOro * 3.0, -5.0, 5.0);
      wOro = (xO / sqrt(1.0 + xO * xO)) * inW * uOroStrength;
    }
  }

  // 4. 구름씨 응결 · 잠열 부력 · 주변 수증기 결집(Coalescence) · 유입/증발
  float wSigned = (w - 0.5) * 2.0; // [-1..1]
  // 포화 문턱: 구름씨(seedVal)가 높고 상승기류가 강할수록 낮은 수증기에서도 응결 개시
  float qSat = clamp(qSatBase - 0.22 * seedVal - 0.14 * max(wSigned, 0.0) - 0.08 * wOro, 0.12, 0.78);
  float excess = qv - qSat;

  // 응결(condensation): 과포화 시 수증기가 구름 질량으로 전환
  float condCoeff = (0.58 * isConv + 0.44 * isCell + 0.36 * isStrat + 0.26 * isCirr) * (0.45 + 0.55 * seedVal);
  float cond = max(excess, 0.0) * condCoeff * dtPhys;
  // 증발(evaporation/entrainment): 미포화 영역에서 가장자리 소멸
  float evapCoeff = 0.42 * isConv + 0.32 * isCell + 0.22 * isStrat + 0.18 * isCirr;
  float evap = max(-excess, 0.0) * qc * evapCoeff * dtPhys;

  // 대류/세포 핵심부의 주변 수증기 끌어모으기 (국소 수렴)
  float neighborQv = 0.25 * (sN.r + sS.r + sE.r + sW.r);
  float gather = max(neighborQv - qv, 0.0) * smoothstep(0.18, 0.65, qc) * (0.28 * isConv + 0.14 * isCell) * dtPhys;

  qc = clamp(qc + cond + gather * 0.65 - evap, 0.0, 1.0);
  qv = clamp(qv - cond * 0.72 + evap * 0.55 - gather * 0.45, 0.0, 1.0);

  // 잠열 방출 → 부력 상승기류(w), 일중 대류 위상 + CAPE 불안정도 + 지형 상승 반영
  float diurnalBoost = 0.55 + 0.75 * uConvectionPhase;
  float latentLift = cond * (2.6 * isConv + 1.2 * isCell + 0.45 * isStrat + 0.15 * isCirr)
                   * (0.45 + 0.85 * uInstability) * buoyGain * diurnalBoost;
  // 과도하게 성숙한 탑(m > 0.78)은 강수 하강기류(downdraft)로 전환해 자연스러운 생애주기 형성
  float rainDrag = smoothstep(0.76, 0.98, m) * qc * (0.26 * isConv + 0.08 * isCell) * dtPhys;
  float wDamp = (0.5 - w) * (0.35 * isConv + 0.45 * isCell + 0.65 * isStrat + 0.75 * isCirr) * dtPhys;
  w = clamp(w + latentLift + wOro * 0.32 * dtPhys - rainDrag + wDamp, 0.05, 0.98);

  // 성장 성숙도(m): 상승기류가 지속되면 연직 탑/모루 발달, 하강·증발 시 서서히 감쇠
  float mGrow = max(w - 0.5, 0.0) * 2.0 * qc * (0.95 * isConv + 0.55 * isCell + 0.25 * isStrat + 0.18 * isCirr) * dtPhys;
  float mDecay = (0.14 + 0.32 * max(0.5 - w, 0.0) * 2.0) * m * dtPhys;
  m = clamp(m + mGrow - mDecay, 0.0, 1.0);

  // 5. 중규모 수증기 보급 및 예보 구름장 완만 너징 (장기 발산 방지 + 예보 정합 유지)
  float qSupplyTarget = clamp(mix(qMeso, 0.32 + 0.68 * seedVal, 0.30) + wOro * 0.20, 0.0, 1.0);
  qv = mix(qv, qSupplyTarget, clamp(0.18 * dtPhys, 0.0, 0.15));

  float qcAnchor = clamp(seedVal * (0.55 + 0.45 * max(targetCov, 0.15)) * (0.72 + 0.42 * qMeso), 0.0, 1.0);
  float anchorRate = (0.12 * isConv + 0.16 * isCell + 0.22 * isStrat + 0.24 * isCirr) * dtPhys;
  qc = mix(qc, qcAnchor, clamp(anchorRate, 0.0, 0.18));

  gl_FragColor = vec4(clamp(qv, 0.0, 1.0), clamp(qc, 0.0, 1.0), clamp(w, 0.0, 1.0), clamp(m, 0.0, 1.0));
}
`;

export interface GpuCloudGrowthStepParams {
  /** 4층 근거리 날씨 타일 (구름씨/응결핵 소스) */
  seedTex: Texture;
  /** 중규모 기상 PDE 텍스처 (A 채널에 q_meso 수증기 포함) */
  macroTex: Texture | null;
  macroMix: number;
  macroExtentKm: number;
  /** 근거리 도메인 폭 (km, 기본 24) */
  tileKm: number;
  /** 스텝 시간 간격 (초) */
  dtSec: number;
  /** 열역학 기저 수증기 [0..1] */
  baseMoisture: number;
  /** 대기 불안정도 (CAPE 기반) [0..1] */
  instability: number;
  /** 일중 대류 위상 [0..1] */
  convectionPhase: number;
  /** 4개 레인별 동/북 바람 (km/h) */
  windU: readonly [number, number, number, number];
  windV: readonly [number, number, number, number];
  /** 4개 레인별 운종 레짐 (0=convective, 1=cellular, 2=stratiform, 3=cirrus) */
  regime: readonly [number, number, number, number];
  /** 4개 레인별 부력 가중치 [0..1] */
  buoyancy: readonly [number, number, number, number];
  /** 4개 레인별 목표 운량 [0..1] */
  targetCover: readonly [number, number, number, number];
  /** 4개 레인별 활성 플래그 (0/1) */
  activeLanes: readonly [number, number, number, number];
  /** 강제 초기화 여부 (장면 전환/위치 점프 시) */
  forceReset?: boolean;
}

export interface GpuCloudGrowthSim {
  readonly active: boolean;
  readonly size: number;
  /** 최신 2×2 아틀라스 구름 성장 상태 텍스처 (`256×256` RGBA: R=qv, G=qc, B=w, A=m) */
  readonly texture: Texture | null;
  setDemTexture(tex: Texture | null, config?: number | GpuWeatherDemConfig, strength?: number): void;
  reset(): void;
  step(renderer: WebGLRenderer, params: GpuCloudGrowthStepParams): Texture | null;
  dispose(): void;
}

/**
 * `256×256` (2×2 아틀라스, 층당 `128×128`) GPU 핑퐁 FBO 근거리 구름 성장 PDE 솔버를 생성합니다.
 * readPixels 0회, 프레임당 GC 할당 0회.
 */
export function createGpuCloudGrowthSim(renderer: WebGLRenderer, size = 256): GpuCloudGrowthSim {
  const simSize = Math.max(128, Math.min(512, Math.round(size / 2) * 2));
  let active = false;
  let initialized = false;
  let ping = 0;
  let simPhase = 0;

  let rtA: WebGLRenderTarget | null = null;
  let rtB: WebGLRenderTarget | null = null;
  let simScene: Scene | null = null;
  let simCam: OrthographicCamera | null = null;
  let simMat: ShaderMaterial | null = null;
  let simQuad: Mesh | null = null;

  try {
    const hasHalfFloat = renderer.extensions.has('EXT_color_buffer_half_float') || renderer.extensions.has('EXT_color_buffer_float');
    const texType = hasHalfFloat ? HalfFloatType : UnsignedByteType;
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
      fragmentShader: CLOUD_GROWTH_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uStateTex: { value: rtA.texture },
        uSeedTex: { value: null },
        uMacroTex: { value: null },
        uMacroOn: { value: 0 },
        uMacroIsPair: { value: 0 },
        uMacroMix: { value: 0 },
        uMacroExtentKm: { value: 768 },
        uInitMode: { value: 1 },
        uTileKm: { value: 24 },
        uDtSec: { value: 0 },
        uSimPhase: { value: 0 },
        uBaseMoisture: { value: 0.55 },
        uInstability: { value: 0.25 },
        uConvectionPhase: { value: 0.5 },
        uWindU: { value: new Vector4() },
        uWindV: { value: new Vector4() },
        uRegime: { value: new Vector4() },
        uBuoyancy: { value: new Vector4(0.5, 0.5, 0.5, 0.5) },
        uTargetCover: { value: new Vector4() },
        uActive: { value: new Vector4() },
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
    setDemTexture(tex, config = 0, strength = 0.16) {
      if (!simMat) return;
      const u = simMat.uniforms;
      u.uDemTex.value = tex;
      u.uDemOn.value = tex ? 1 : 0;
      if (typeof config === 'object' && config !== null) {
        u.uDemScaleM.value = config.scaleM ?? 0;
        u.uOroStrength.value = Math.max(0, Math.min(0.4, config.strength ?? 0.16));
        (u.uDemObs.value as Vector2).set(config.observerU ?? 1.5, config.observerV ?? 1.5);
        u.uDemSpanKm.value = Math.max(0, config.tileSpanKm ?? 0);
        u.uDemBlock.value = Math.max(0, config.blockTiles ?? 0);
      } else {
        u.uDemScaleM.value = config ?? 0;
        u.uOroStrength.value = Math.max(0, Math.min(0.4, strength));
        u.uDemSpanKm.value = 0;
        u.uDemBlock.value = 0;
      }
    },
    reset() {
      initialized = false;
    },
    step(r, params) {
      if (!active || !rtA || !rtB || !simScene || !simCam || !simMat) return null;

      const doInit = !initialized || !!params.forceReset;
      const src = ping === 0 ? rtA : rtB;
      const dst = ping === 0 ? rtB : rtA;

      const dtSec = Math.max(0, Math.min(12, Number.isFinite(params.dtSec) ? params.dtSec : 0));
      simPhase = (simPhase + dtSec * 0.06) % 628.3185;

      const u = simMat.uniforms;
      u.uStateTex.value = src.texture;
      u.uSeedTex.value = params.seedTex;
      u.uMacroTex.value = params.macroTex;
      u.uMacroOn.value = params.macroTex ? 1 : 0;
      const mImg = params.macroTex?.image as { width?: number; height?: number } | undefined;
      u.uMacroIsPair.value = mImg && (mImg.width ?? 0) > (mImg.height ?? 0) ? 1 : 0;
      u.uMacroMix.value = Math.max(0, Math.min(1, params.macroMix));
      u.uMacroExtentKm.value = Math.max(64, params.macroExtentKm);

      u.uInitMode.value = doInit ? 1.0 : 0.0;
      u.uTileKm.value = Math.max(4, params.tileKm);
      u.uDtSec.value = dtSec;
      u.uSimPhase.value = simPhase;
      u.uBaseMoisture.value = Math.max(0, Math.min(1, params.baseMoisture));
      u.uInstability.value = Math.max(0, Math.min(1, params.instability));
      u.uConvectionPhase.value = Math.max(0, Math.min(1, params.convectionPhase));

      (u.uWindU.value as Vector4).set(params.windU[0], params.windU[1], params.windU[2], params.windU[3]);
      (u.uWindV.value as Vector4).set(params.windV[0], params.windV[1], params.windV[2], params.windV[3]);
      (u.uRegime.value as Vector4).set(params.regime[0], params.regime[1], params.regime[2], params.regime[3]);
      (u.uBuoyancy.value as Vector4).set(params.buoyancy[0], params.buoyancy[1], params.buoyancy[2], params.buoyancy[3]);
      (u.uTargetCover.value as Vector4).set(params.targetCover[0], params.targetCover[1], params.targetCover[2], params.targetCover[3]);
      (u.uActive.value as Vector4).set(params.activeLanes[0], params.activeLanes[1], params.activeLanes[2], params.activeLanes[3]);

      const prevTarget = r.getRenderTarget();
      const prevAutoClear = r.autoClear;
      r.autoClear = false;
      r.setRenderTarget(dst);
      r.render(simScene, simCam);
      r.setRenderTarget(prevTarget);
      r.autoClear = prevAutoClear;

      ping = 1 - ping;
      initialized = true;
      return dst.texture;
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
