/**
 * gpuCloudGrowthSim.ts — 모바일 GPU 핑퐁 FBO 기반 4층 근거리 구름 생성·성장 연속 열역학 PDE 솔버.
 *
 * ## 물리 모형 (단일 연속 방정식 — 운종별 `if/step` 레짐 분기 없음)
 * 단일 `256×256` RGBA HalfFloat 핑퐁 `WebGLRenderTarget` 을 **2×2 사분면 아틀라스(층당 `128×128`)** 로 분할해
 * 근거리 도메인(`tileKm`, 기본 24 km) 위 4개 구름층의 생성·성장을 매 프레임 0.1~0.25 ms 내에 병렬 계산합니다.
 *
 * 각 텍셀의 RGBA 상태 벡터:
 * - `R = q_v` : 가용 수증기량 `[0..1]`
 * - `G = q_c` : 응결된 구름 물방울/빙정 질량 `[0..1]`
 * - `B = w`   : 연직 상승기류 / 부력 (`0.5` 중립, `> 0.5` 상승, `< 0.5` 하강)
 * - `A = m`   : 구름 성장 성숙도 / 연직 탑 발달 지수 `[0..1]`
 *
 * 모든 운형(적운·적란운·층적운·층운·권운)은 별도 분기 없이 **연속 물리량**만으로 자연 분화합니다:
 * - `uStability` `[0..1]`: 정적 불안정도(CAPE + 기온감률). 낮으면 역전층 아래 층상 확산, 높으면 잠열 부력·대류 탑 성장.
 * - `uIceFrac`   `[0..1]`: 온도 기반 빙정 분율($0^\circ\text{C} \to -38^\circ\text{C}$ 연속 전이). 높을수록 빙정 승화·전단 연신 우세.
 * - `uShearU/V`  `(km/h)`: 연직 바람 시어 $\Delta\mathbf{u}$. 성숙한 상단(`m`)과 빙정층(`iceFrac`)을 풍하측으로 자연스럽게 뻗어 모루·권운결 형성.
 * - Kessler형 연속 자동변환($q_c^2 \to$ 강수 소모 + 하강기류): 과밀 응결핵이 자연스럽게 강수와 하강기류 생애주기를 형성.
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
  Vector2,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import type { GpuWeatherDemConfig } from './gpuWeatherSim';
import { addSolarSlopeUniforms, writeSolarSlope } from './gpuCloudGrowthSolar';
import { TERRAIN_WAVE_GLSL, makeTerrainWaveUniforms, type TerrainWaveUniforms } from './terrainWaveField';

const ZERO4 = new Vector4();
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
uniform vec4 uSeedDriftU, uSeedDriftV; // 레인별 무늬 이동(타일 단위) — 화면 구름이 읽는 uDriftU/V 와 같은 값
uniform vec4 uSeedLife;           // 무늬 생애 자리(A xy, B zw) · uSeedLifeW 로 섞음 — uLife 와 같은 값
uniform float uSeedLifeW;
uniform float uSeedLagH;          // 이 걸음이 끝난 뒤 지금까지 남은 시간(h) — 작은 걸음마다 그때 자리의 씨앗을 읽음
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
uniform sampler2D uThermoTex;     // 공간 2D 열역학 장 (R=q_surf, G=rh_mid, B=instab, A=t_diff)
uniform float uThermoOn;          // 1.0이면 공간 열역학 장 사용

// 4개 레인별 연속 물리 파라미터 (x=lane0, y=lane1, z=lane2, w=lane3)
uniform vec4 uWindU;              // 동쪽 바람 (km/h)
uniform vec4 uWindV;              // 북쪽 바람 (km/h)
uniform vec4 uShearU;             // 상-하층 동쪽 바람 시어 (km/h)
uniform vec4 uShearV;             // 상-하층 북쪽 바람 시어 (km/h)
uniform vec4 uStability;          // 레인별 연속 대류 불안정도 [0=안정 층운 .. 1=강한 대류]
uniform vec4 uIceFrac;            // 레인별 온도 기반 빙정 분율 [0=액상 물방울 .. 1=빙정]
uniform vec4 uTargetCover;        // 레인별 예보 목표 운량 [0..1]
uniform vec4 uActive;             // 레인별 활성 (0/1)

// 선택적 DEM 지형 강제 상승
uniform float uDemOn;
uniform sampler2D uDemTex;
uniform float uDemScaleM;
uniform float uOroStrength;
uniform float uSolarSlope;       // 실험: 햇빛 받는 사면 가열 → 상승 강도(0=끔)
uniform vec3 uSunENU;            // 해 방향(동·북·위)
uniform vec2 uDemObs;
uniform float uDemSpanKm;
uniform float uDemBlock;
${TERRAIN_WAVE_GLSL}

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
  vec4 res;
  if (uMacroIsPair < 0.5) {
    res = texture2D(uMacroTex, muv);
  } else {
    vec4 a = texture2D(uMacroTex, vec2(muv.x * 0.5, muv.y));
    vec4 b = texture2D(uMacroTex, vec2(muv.x * 0.5 + 0.5, muv.y));
    res = mix(a, b, clamp(uMacroMix, 0.0, 1.0));
  }
  return res;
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

// 근거리 미세 비발산 와도 섭동 (km/h) — 시간 진행 시 2D PDE 패스에서만 1회 계산 (카메라 회전 시 비용 0)
vec2 microCurlKmH(vec2 loc, float phase, float seedOff, float instab) {
  vec2 p = loc * 6.2831853 * 2.0 + vec2(seedOff * 1.37, -seedOff * 0.91);
  float c1 = cos(p.y + phase * 0.45);
  float s1 = sin(p.x - phase * 0.38);
  vec2 q = loc * 6.2831853 * 5.0 + vec2(seedOff * 2.1, seedOff * 1.7);
  float c2 = cos(q.y - phase * 0.72) * 0.45;
  float s2 = sin(q.x + phase * 0.63) * 0.45;
  return vec2(c1 + c2, -(s1 + s2)) * (2.6 * (0.55 + 1.45 * instab));
}

// 영평균 구름 구멍 호흡 섭동 (-1..1) — 시간 진행 시에만 2D 수증기장 변조
float microHoleBreath(vec2 loc, float phase, float seedOff) {
  float a = sin(dot(loc, vec2(0.5878, 0.8090)) * 6.2831853 * 2.0 + phase * 0.35 + seedOff * 1.91);
  float b = sin(dot(loc, vec2(-0.8660, 0.5000)) * 6.2831853 * 4.0 - phase * 0.58 + seedOff * 3.73);
  return 0.62 * a + 0.38 * b;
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

  // 연속 물리 파라미터 (이산 운종 분기 없음)
  float instab = clamp(pickLane(uStability, laneIdx), 0.0, 1.0);
  float iceF = clamp(pickLane(uIceFrac, laneIdx), 0.0, 1.0);
  float liqF = 1.0 - iceF;
  float targetCov = pickLane(uTargetCover, laneIdx);
  vec2 windKmH = vec2(pickLane(uWindU, laneIdx), pickLane(uWindV, laneIdx));
  vec2 shearKmH = vec2(pickLane(uShearU, laneIdx), pickLane(uShearV, laneIdx));

  // 구름씨(응결핵) 분포: 4층 날씨 타일의 해당 채널
  // 장은 땅에 고정(지형 · 수증기장과 같은 좌표), 씨앗 무늬는 화면 구름과 같이 바람 · 생애 자리만큼 옮겨 읽음(2026-12-23 — 예전엔 땅에 고정돼 흐르는 구름과 어긋났음)
  vec2 seedUv = localUv - 0.5 + vec2(pickLane(uSeedDriftU, laneIdx), pickLane(uSeedDriftV, laneIdx)) + windKmH * (uSeedLagH / max(uTileKm, 1.0));
  float seedVal = pickLane(mix(texture2D(uSeedTex, seedUv + uSeedLife.xy), texture2D(uSeedTex, seedUv + uSeedLife.zw), uSeedLifeW), laneIdx);

  // 관측점 중심 상대 좌표 (km) 및 공간 열역학·중규모 수증기장 연동
  vec2 relKm = (localUv - 0.5) * uTileKm;
  vec2 thUv = clamp(relKm / max(uMacroExtentKm, 64.0) + 0.5, vec2(0.008), vec2(0.992));
  vec4 th = uThermoOn > 0.5 ? texture2D(uThermoTex, thUv) : vec4(uBaseMoisture, 0.5, uInstability, 0.5);
  float localMoist = mix(uBaseMoisture, th.r, uThermoOn);
  float localInstab = mix(uInstability, th.b, uThermoOn);
  float qMeso = localMoist;
  if (uMacroOn > 0.5) {
    vec4 mac = sampleMacroAt(relKm);
    // gpuWeatherSim A 채널이 중규모 수증기 잠재량; NWP 원본이면 A=1 이므로 기저 습도와 혼합
    float macQ = mac.a < 0.995 ? mac.a : mix(localMoist, max(mac.r, mac.g * 0.85), 0.4);
    qMeso = clamp(mix(localMoist, macQ, 0.65), 0.0, 1.0);
  }

  // 연속 열역학 확산·포화 계수: 안정/빙정일수록 수평 확산이 크고, 불안정 액상일수록 국소 집중
  float convW = instab * liqF;
  float diffQv = mix(0.22, 0.13, convW);
  float diffQc = mix(0.18, 0.06, convW);
  float diffW  = mix(0.16, 0.09, convW);
  float qSatBase = mix(0.48, 0.41, convW) + 0.05 * iceF;

  if (uInitMode > 0.5) {
    float qc0 = clamp(seedVal * (0.65 + 0.35 * qMeso), 0.0, 1.0);
    float qv0 = clamp(mix(qMeso, 0.35 + 0.65 * seedVal, 0.35) - qc0 * 0.18, 0.0, 1.0);
    float w0 = clamp(0.5 + (qc0 - 0.35) * (0.18 * convW + 0.04 * (1.0 - convW)) * (0.5 + 0.5 * localInstab), 0.35, 0.72);
    float m0 = clamp(qc0 * mix(0.18, 0.58, convW), 0.0, 1.0);
    gl_FragColor = vec4(qv0, qc0, w0, m0);
    return;
  }

  // 1. Semi-Lagrangian RK2 이류 (기본 바람 + 연직 바람 시어 + 근거리 미세 와도)
  //    성숙한 상단(m)과 빙정층(iceF)이 상층 시어(shearKmH)에 밀려 모루와 권운결이 자연스럽게 뻗음
  float dtH = clamp(uDtSec, 0.0, 180.0) / 3600.0; // 이류는 실제 흐른 시간 전부(반라그랑주라 안정), 물리 · 확산만 걸음당 3초 상한
  float dtS = clamp(uDtSec, 0.0, 3.0);
  float dtPhys = clamp(dtS * 0.35, 0.0, 0.35);
  float dtDiff = clamp(dtS / 2.5, 0.0, 1.0);

  vec4 sC = texture2D(uStateTex, toAtlasUv(localUv, quadOrigin));
  float shearWeight = clamp(0.55 * sC.a + 0.45 * iceF, 0.0, 1.0);
  vec2 effWind = windKmH + shearKmH * shearWeight;

  vec2 v0 = effWind + microCurlKmH(localUv, uSimPhase, laneIdx, instab);
  vec2 locMid = localUv - (v0 * (0.5 * dtH)) / max(uTileKm, 1.0);
  vec2 vMid = effWind + microCurlKmH(locMid, uSimPhase, laneIdx, instab);
  vec2 locBack = localUv - (vMid * dtH) / max(uTileKm, 1.0);

  vec4 adv = texture2D(uStateTex, toAtlasUv(locBack, quadOrigin));

  // 2. 사분면 내부 5점 라플라시안 확산 및 주변 수증기 수렴 (dt 비례)
  vec2 dLocX = vec2(1.0 / LANE_N, 0.0);
  vec2 dLocY = vec2(0.0, 1.0 / LANE_N);
  vec4 sN = texture2D(uStateTex, toAtlasUv(localUv + dLocY, quadOrigin));
  vec4 sS = texture2D(uStateTex, toAtlasUv(localUv - dLocY, quadOrigin));
  vec4 sE = texture2D(uStateTex, toAtlasUv(localUv + dLocX, quadOrigin));
  vec4 sW = texture2D(uStateTex, toAtlasUv(localUv - dLocX, quadOrigin));
  vec4 lap = 0.25 * (sN + sS + sE + sW) - sC;

  float qv = adv.r + diffQv * dtDiff * lap.r;
  float qc = adv.g + diffQc * dtDiff * lap.g;
  float w  = adv.b + diffW  * dtDiff * lap.b;
  float m  = adv.a + 0.08   * dtDiff * lap.a;

  // 3. 선택적 지형 강제 상승(DEM) → 고도(빙정 분율)에 따라 연속 감쇠
  float wOro = 0.0;
  float wSun = 0.0, etaLift = 0.0;
  float oroCoupling = liqF;
  if (uDemOn > 0.5 && uOroStrength > 1e-4 && oroCoupling > 0.02) {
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
      // 실험: 지형 산악파 — 레인 높이의 w=(U·∇)η 가 지면 기울기 항을 대신하고, 변위 η 만큼 단열 냉각(포화 낮춤) → 구름이 η 마루에 제자리로(렌즈 · 모자구름, 풍하 틈).
      if (uWaveOn > 0.5) {
        float zL = pickLane(uWaveLaneZKm, laneIdx), iW = 0.0, iE = 0.0;
        rawOro = mix(rawOro, waveW(relKm, zL, windKmH / 3.6, iW), iW);
        float xe = clamp(waveEta(relKm, zL, iE) / 350.0, -4.0, 4.0);
        etaLift = xe / sqrt(1.0 + xe * xe) * iE * inW * oroCoupling * (uOroStrength / 0.18);
      }
      float xO = clamp(rawOro * 3.0, -5.0, 5.0);
      wOro = (xO / sqrt(1.0 + xO * xO)) * inW * uOroStrength * oroCoupling;
      // 햇빛 받는 사면(평지 대비 더 받는 쪽)이 데워져 상승(오후 산 적운) — 사면 법선 · 해 방향 내적의 평지 대비 초과분
      if (uSolarSlope > 1e-4) {
        vec3 nrm = normalize(vec3(-gradH, 1.0));
        float lit = max(dot(nrm, uSunENU), 0.0);
        float flatLit = max(uSunENU.z, 0.0);
        wSun = clamp((lit - flatLit) * 2.0, -1.0, 1.0) * inW * uSolarSlope * smoothstep(0.05, 0.35, uSunENU.z) * convW * oroCoupling;
      }
    }
  }

  // 4. 연속 응결 · 잠열 부력 · 주변 수증기 결집 · Kessler 연속 강수 소모/하강기류
  float wSigned = (w - 0.5) * 2.0; // [-1..1]
  // 포화비습 근사: 응결핵(seedVal)·단열 팽창 냉각(wSigned, wOro)·영평균 구멍 호흡 섭동 반영
  float breath = microHoleBreath(localUv, uSimPhase, laneIdx) * (0.025 + 0.035 * instab);
  float qSat = clamp(qSatBase - 0.22 * seedVal - 0.14 * max(wSigned, 0.0) - 0.08 * wOro - 0.12 * etaLift + breath, 0.12, 0.78);
  float excess = qv - qSat;

  float condCoeff = mix(0.32, 0.60, convW) * (1.0 - 0.28 * iceF) * (0.45 + 0.55 * seedVal);
  float cond = max(excess, 0.0) * condCoeff * dtPhys;
  float evapCoeff = mix(0.20, 0.42, convW) * (1.0 - 0.22 * iceF);
  float evap = max(-excess, 0.0) * qc * evapCoeff * dtPhys;

  // 대류 핵심부의 주변 수증기 수렴 (불안정도에 비례해 연속 작동)
  float neighborQv = 0.25 * (sN.r + sS.r + sE.r + sW.r);
  float gather = max(neighborQv - qv, 0.0) * (qc * qc) * (0.34 * convW) * dtPhys;

  // Kessler형 연속 자동변환(Autoconversion): 과밀 액상 구름(qc^2)이 강수로 소모되며 하강기류 유도
  float autoConv = (qc * qc) * (0.30 + 0.70 * m) * (0.14 * liqF) * dtPhys;

  qc = clamp(qc + cond + gather * 0.65 - evap - autoConv, 0.0, 1.0);
  qv = clamp(qv - cond * 0.72 + evap * 0.55 - gather * 0.45, 0.0, 1.0);

  // 잠열 방출 → 부력 상승기류(w), 강수 질량 하중 → 연속 하강기류(rainDrag)
  float diurnalBoost = 0.55 + 0.75 * uConvectionPhase;
  float latentLift = cond * mix(0.35, 2.7, convW) * (1.0 - 0.55 * iceF)
                   * (0.45 + 0.85 * localInstab) * diurnalBoost;
  float rainDrag = autoConv * mix(0.45, 1.85, convW);
  float wDamp = (0.5 - w) * mix(0.72, 0.34, convW) * dtPhys;
  w = clamp(w + latentLift + (wOro + wSun) * 0.32 * dtPhys - rainDrag + wDamp, 0.05, 0.98);

  // 성장 성숙도(m): 상승기류 지속 시 연직 탑/모루 발달, 하강·증발 시 연속 감쇠
  float mGrow = max(w - 0.5, 0.0) * 2.0 * qc * mix(0.22, 0.98, convW) * dtPhys;
  float mDecay = (0.14 + 0.32 * max(0.5 - w, 0.0) * 2.0) * m * dtPhys;
  m = clamp(m + mGrow - mDecay, 0.0, 1.0);

  // 5. 중규모 수증기 보급 및 예보 구름장 완만 너징 (장기 발산 방지 + 예보 정합 유지)
  float qSupplyTarget = clamp(mix(qMeso, 0.32 + 0.68 * seedVal, 0.30) + wOro * 0.20, 0.0, 1.0);
  qv = mix(qv, qSupplyTarget, clamp(0.18 * dtPhys, 0.0, 0.15));

  float qcAnchor = clamp(seedVal * (0.55 + 0.45 * max(targetCov, 0.15)) * (0.72 + 0.42 * qMeso), 0.0, 1.0);
  float anchorRate = mix(0.24, 0.12, convW) * dtPhys;
  qc = mix(qc, qcAnchor, clamp(anchorRate, 0.0, 0.18));

  gl_FragColor = vec4(clamp(qv, 0.0, 1.0), clamp(qc, 0.0, 1.0), clamp(w, 0.0, 1.0), clamp(m, 0.0, 1.0));
}
`;

export interface GpuCloudGrowthStepParams {
  /** 4층 근거리 날씨 타일 (구름씨/응결핵 소스) */
  seedTex: Texture;
  /** 화면 구름이 날씨 타일을 읽는 이동(레인별, 타일 단위) · 생애 자리 · 생애 섞기 — 씨앗을 같은 자리에서 읽음 */
  seedDriftU?: Vector4; seedDriftV?: Vector4; seedLife?: Vector4; seedLifeW?: number;
  /** 중규모 기상 PDE 텍스처 (A 채널에 q_meso 수증기 포함) */
  macroTex: Texture | null;
  macroMix: number;
  macroExtentKm: number;
  /** 근거리 도메인 폭 (km, 기본 24) */
  tileKm: number;
  /** 스텝 시간 간격 (초, simTimeSec 미지정 시 폴백) */
  dtSec: number;
  /** 앱 시뮬레이션 절대 시각 (초). 지정 시 렌더 dt 대신 시뮬레이션 시간 Δ로 진행 */
  simTimeSec?: number;
  /** 열역학 기저 수증기 [0..1] */
  baseMoisture: number;
  /** 대기 불안정도 (CAPE 기반) [0..1] */
  instability: number;
  /** 공간 2D 열역학 텍스처 (64×64 RGBA: R=q_surf, G=rh_mid, B=instab, A=t_diff) */
  thermoTex?: Texture | null;
  /** 일중 대류 위상 [0..1] */
  convectionPhase: number;
  /** 4개 레인별 동/북 바람 (km/h) */
  windU: readonly [number, number, number, number];
  windV: readonly [number, number, number, number];
  /** 4개 레인별 연직 바람 시어 (상층-하층, km/h) */
  shearU: readonly [number, number, number, number];
  shearV: readonly [number, number, number, number];
  /** 4개 레인별 연속 대류 불안정도 [0=안정 .. 1=강한 대류] */
  stability: readonly [number, number, number, number];
  /** 4개 레인별 온도 기반 연속 빙정 분율 [0=물방울 .. 1=빙정] */
  iceFrac: readonly [number, number, number, number];
  /** 4개 레인별 목표 운량 [0..1] */
  targetCover: readonly [number, number, number, number];
  /** 4개 레인별 활성 플래그 (0/1) */
  activeLanes: readonly [number, number, number, number];
  /** 강제 초기화 여부 (장면 전환/위치 점프 시) */
  forceReset?: boolean;
  /** 초기화 직후 즉시 성숙 상태로 워밍업할 스텝 수 (기본 8) */
  prewarmSteps?: number;
}

export interface GpuCloudGrowthSim {
  readonly active: boolean;
  readonly size: number;
  /** 최신 2×2 아틀라스 구름 성장 상태 텍스처 (`256×256` RGBA: R=qv, G=qc, B=w, A=m) */
  readonly texture: Texture | null;
  setDemTexture(tex: Texture | null, config?: number | GpuWeatherDemConfig, strength?: number): void;
  /** 실험: 햇빛 받는 사면 가열 상승(강도 0=끔, 해 고도·방위 °). */
  setSolarSlope(strength: number, sunAltDeg: number, sunAzDeg: number): void;
  reset(): void;
  step(renderer: WebGLRenderer, params: GpuCloudGrowthStepParams): Texture | null;
  dispose(): void;
}

/**
 * `256×256` (2×2 아틀라스, 층당 `128×128`) GPU 핑퐁 FBO 근거리 구름 성장 PDE 솔버를 생성합니다.
 * readPixels 0회, 프레임당 GC 할당 0회.
 */
export function createGpuCloudGrowthSim(renderer: WebGLRenderer, size = 256, wave?: TerrainWaveUniforms): GpuCloudGrowthSim {
  const simSize = Math.max(128, Math.min(512, Math.round(size / 2) * 2));
  let active = false;
  let initialized = false;
  let ping = 0;
  let simPhase = 0;
  let lastSimTimeSec: number | null = null;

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
      fragmentShader: CLOUD_GROWTH_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: { ...(wave ?? makeTerrainWaveUniforms()),
        uStateTex: { value: rtA.texture },
        uSeedTex: { value: null }, uSeedDriftU: { value: new Vector4() }, uSeedDriftV: { value: new Vector4() }, uSeedLife: { value: new Vector4() }, uSeedLifeW: { value: 0 }, uSeedLagH: { value: 0 },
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
        uThermoTex: { value: null },
        uThermoOn: { value: 0 },
        uWindU: { value: new Vector4() },
        uWindV: { value: new Vector4() },
        uShearU: { value: new Vector4() },
        uShearV: { value: new Vector4() },
        uStability: { value: new Vector4(0.5, 0.5, 0.5, 0.5) },
        uIceFrac: { value: new Vector4() },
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
    }); addSolarSlopeUniforms(simMat.uniforms);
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

  return { setSolarSlope(strength, sunAltDeg, sunAzDeg) { if (simMat) writeSolarSlope(simMat.uniforms, strength, sunAltDeg, sunAzDeg); },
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
      lastSimTimeSec = null;
    },
    step(r, params) {
      if (!active || !rtA || !rtB || !simScene || !simCam || !simMat) return null;

      const hasSimTime = typeof params.simTimeSec === 'number' && Number.isFinite(params.simTimeSec);
      const rawDelta = hasSimTime && lastSimTimeSec !== null ? params.simTimeSec! - lastSimTimeSec : 0;
      const doInit = !initialized || !!params.forceReset || (hasSimTime && (rawDelta < -1e-3 || rawDelta > 1800));
      const dtSec = hasSimTime
        ? (doInit ? 0 : Math.max(0, rawDelta))
        : Math.max(0, Math.min(12, Number.isFinite(params.dtSec) ? params.dtSec : 0));

      // 시뮬레이션 시간이 정지해 있으면 GPU 스텝을 생략해 프레임레이트 의존 드리프트 방지
      if (!doInit && dtSec <= 1e-4) {
        if (hasSimTime) lastSimTimeSec = params.simTimeSec!;
        return currentOutTarget()?.texture ?? null;
      }

      const u = simMat.uniforms;
      u.uSeedTex.value = params.seedTex; (u.uSeedDriftU.value as Vector4).copy(params.seedDriftU ?? ZERO4); (u.uSeedDriftV.value as Vector4).copy(params.seedDriftV ?? ZERO4); (u.uSeedLife.value as Vector4).copy(params.seedLife ?? ZERO4); u.uSeedLifeW.value = params.seedLifeW ?? 0;
      u.uMacroTex.value = params.macroTex;
      u.uMacroOn.value = params.macroTex ? 1 : 0;
      const mImg = params.macroTex?.image as { width?: number; height?: number } | undefined;
      u.uMacroIsPair.value = mImg && (mImg.width ?? 0) > (mImg.height ?? 0) ? 1 : 0;
      u.uMacroMix.value = Math.max(0, Math.min(1, params.macroMix));
      u.uMacroExtentKm.value = Math.max(64, params.macroExtentKm);

      u.uTileKm.value = Math.max(4, params.tileKm);
      u.uBaseMoisture.value = Math.max(0, Math.min(1, params.baseMoisture));
      u.uInstability.value = Math.max(0, Math.min(1, params.instability));
      u.uConvectionPhase.value = Math.max(0, Math.min(1, params.convectionPhase));
      u.uThermoTex.value = params.thermoTex ?? null;
      u.uThermoOn.value = params.thermoTex ? 1 : 0;

      (u.uWindU.value as Vector4).set(params.windU[0], params.windU[1], params.windU[2], params.windU[3]);
      (u.uWindV.value as Vector4).set(params.windV[0], params.windV[1], params.windV[2], params.windV[3]);
      (u.uShearU.value as Vector4).set(params.shearU[0], params.shearU[1], params.shearU[2], params.shearU[3]);
      (u.uShearV.value as Vector4).set(params.shearV[0], params.shearV[1], params.shearV[2], params.shearV[3]);
      (u.uStability.value as Vector4).set(params.stability[0], params.stability[1], params.stability[2], params.stability[3]);
      (u.uIceFrac.value as Vector4).set(params.iceFrac[0], params.iceFrac[1], params.iceFrac[2], params.iceFrac[3]);
      (u.uTargetCover.value as Vector4).set(params.targetCover[0], params.targetCover[1], params.targetCover[2], params.targetCover[3]);
      (u.uActive.value as Vector4).set(params.activeLanes[0], params.activeLanes[1], params.activeLanes[2], params.activeLanes[3]);

      const prevTarget = r.getRenderTarget();
      const prevAutoClear = r.autoClear;
      r.autoClear = false;

      const runPass = (initFlag: boolean, stepDt: number, lagSec: number) => {
        const src = ping === 0 ? rtA! : rtB!;
        const dst = ping === 0 ? rtB! : rtA!;
        if (!initFlag) {
          simPhase = (simPhase + stepDt * 0.06) % 628.3185;
        }
        u.uStateTex.value = src.texture;
        u.uInitMode.value = initFlag ? 1.0 : 0.0;
        u.uDtSec.value = stepDt; u.uSeedLagH.value = lagSec / 3600;
        u.uSimPhase.value = simPhase;
        r.setRenderTarget(dst);
        r.render(simScene!, simCam!);
        ping = 1 - ping;
        return dst.texture;
      };

      let outTex: Texture;
      try {
        if (doInit) {
          simPhase = hasSimTime ? (((params.simTimeSec! * 0.06) % 628.3185) + 628.3185) % 628.3185 : 0;
          // 시간 스크럽·되감기·장면 전환 시 결정론적 12스텝 워밍업(Zero-GC)
          const prewarm = Math.max(0, Math.min(16, params.prewarmSteps ?? 12));
          outTex = runPass(true, 0, prewarm * 2.5);
          for (let k = 0; k < prewarm; k++) {
            outTex = runPass(false, 2.5, (prewarm - 1 - k) * 2.5);
          }
        } else {
          const maxSub = 12;
          const steps = Math.max(1, Math.min(maxSub, Math.ceil(dtSec / 3.0)));
          const subDt = dtSec / steps;
          outTex = currentOutTarget()!.texture;
          for (let k = 0; k < steps; k++) {
            outTex = runPass(false, subDt, (steps - 1 - k) * subDt);
          }
        }
        initialized = true;
        if (hasSimTime) lastSimTimeSec = params.simTimeSec!;
      } finally {
        r.setRenderTarget(prevTarget);
        r.autoClear = prevAutoClear;
      }
      return outTex;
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
