/**
 * TerrainRingShaders.ts — 거리대별 산 능선 링(BAND) 및 지면/수면 원반(GROUND) GLSL 셰이더.
 * TerrainRing.ts 에서 GPU 셰이더 코드를 분리했습니다.
 */
import { ATMOSPHERE_GLSL, GROUND_DISPLAY_GLSL } from '../../utils/weather/atmosphere';

export const BAND_VERT = `
precision highp float;
attribute float aElevDeg;
attribute vec3  aHaze;      // 이 방위 지평선 하늘색 (연무)
varying float vElevDeg;
varying vec3 vDir;
varying vec3 vHaze;
void main() {
  vElevDeg = aElevDeg;
  vHaze = aHaze;
  vDir = normalize(position);
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
}
`;

export const BAND_FRAG = `
precision highp float;

${ATMOSPHERE_GLSL}

uniform vec3  uTerrainRadiance;  // 이 능선이 되쏘는 복사휘도 (선형)
uniform float uDistanceKm;       // 이 거리대까지의 거리
uniform float uBeta;
uniform float uAngstrom;
uniform float uElevScale;
uniform float uSunAltDeg;
uniform float uSaturation;
uniform float uExposure;

varying float vElevDeg;
varying vec3  vDir;
varying vec3  vHaze;

/**
 * 지형/대지 전용 표시 파이프라인.
 * 하늘 전용 하단 절단(DISP_CONTR)으로 인한 블랙 크러시를 방지하고
 * 황혼/야간에도 산과 대지의 입체적 실루엣과 계조를 보존합니다.
 */
${GROUND_DISPLAY_GLSL}

void main() {
  // ── 거리별 대기 투시 ────────────────────────────────────────────────────
  vec3 T = atm_aerialTransmittance(uDistanceKm, 0.0, uBeta, uAngstrom, uElevScale);
  // 능선 위쪽(하늘에 가까운 쪽)이 조금 밝습니다 — 사면이 하늘을 더 봅니다. 이 기울기는 **사면 몫**에만 겁니다.
  // ⚠ (2026-10-02) 연무(vHaze, 그 방향 하늘빛)는 땅용 눈 순응을 미리 나눠 하늘과 같은 노출로 둡니다 — 예전에는
  //   섞은 뒤 통째로 순응(해 1° 에서 ×2.8)과 위 기울기(최대 ×1.12)를 먹어, 해 쪽 먼 능선이 제 뒤 하늘보다
  //   밝았습니다(TerrainField 공기원근 주석).
  vec3 surf = uTerrainRadiance * uExposure * (0.82 + 0.30 * smoothstep(-2.0, 6.0, vElevDeg));
  vec3 col = surf * T + vHaze * (1.0 - T) / max(1e-4, atm_groundEyeAdaptEff(uSunAltDeg));

  gl_FragColor = vec4(atm_display_ground(col, uSaturation, uSunAltDeg), 1.0);
}
`;

export const GROUND_VERT = `
precision highp float;
varying vec3 vWorld;
void main() {
  // ⚠ 원반은 rotation.x = -PI/2 와 position.y = -8 을 갖습니다. 스카이돔처럼
  // 변환이 없는 메시의 VERT를 흉내 내어 gl_Position 에서 modelMatrix를
  // 빼먹으면, 원반이 회전 전(수직면) 자리에 그려져 지평선 아래가 통째로
  // 비어 버립니다. 둘 다 같은 월드 좌표를 써야 합니다.
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

export const GROUND_FRAG = `
precision highp float;

${ATMOSPHERE_GLSL}

// 물 알베도(0.06) 나누기 지표 알베도(약 0.19). uGroundRadiance 가 이미 지표
// 알베도를 먹었으므로, 물의 몸체색은 이 비율만 더 곱하면 됩니다.
#define WATER_ALBEDO_REL 0.32

uniform vec3  uGroundRadiance;  // 지면이 되쏘는 복사휘도 (선형, 하늘과 같은 단위)
uniform float uSunAzRad;
uniform float uSunAltDeg;
uniform float uSaturation;
uniform float uSheen;           // 태양 쪽 전방산란 광택 세기
uniform float uExposure;        // 국소 순응 보정 (아래 주석)

// ── 밤 대지 조명 & 달빛 산란 ───────────────────────────────────────────────
uniform vec3  uMoonRadiance;    // 달빛 조도 (밤에 달이 비출 때)
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform float uNightFactor;     // 밤 비율 (0: 낮, 1: 밤)

// ── 2D 수역 마스크 (해안선, 만, 반도, 강, 호수) ────────────────────────────
uniform sampler2D uWaterTex2D;  // 2D 수역 마스크 (0=육지, 1=수면)
uniform vec3 uSurfaceIrr;       // 수면에 닿는 조도 (하늘+직달, E/pi. 알베도 곱하기 전)
uniform float uHasWater;        // 0이면 물 경로를 통째로 건너뜁니다
uniform vec3  uSunRadiance;     // 지면 고도에서의 직달광 (선형)
uniform float uSunAltRad;
uniform float uSlopeVar;        // Cox-Munk 파면 경사 분산 σ²
// 물이 되비출 하늘을 셰이더 안에서 직접 계산합니다 (atm_skyRadiance).
uniform float uBeta;
uniform float uAngstrom;
uniform float uElevScale;
uniform float uOzoneDU;

varying vec3 vWorld;

// ── 대지 및 바다 전용 표시 파이프라인 (Anti-Black-Crush & Scotopic Adaptation) ──
${GROUND_DISPLAY_GLSL}

/**
 * 프레넬 반사율 (Schlick, 물 n=1.33 → F0 = 0.02).
 */
// 수체 알베도 (JS 의 WATER_BODY_ALBEDO 와 같은 값). 가시광 0.02~0.06.
const vec3 WATER_BODY_ALB = vec3(0.005, 0.038, 0.055);
// 거품(흰 물)의 알베도. 공기를 머금어 높습니다.
const float FOAM_ALB = 0.70;

float waterFresnel(float cosTheta) {
  float f = pow(1.0 - clamp(cosTheta, 0.0, 1.0), 5.0);
  return 0.02 + 0.98 * f;
}

// ── 거친 흙땅 및 자갈 질감 해시 노이즈 ──────────────────────────────────
float groundHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float groundNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(groundHash(i + vec2(0.0, 0.0)), groundHash(i + vec2(1.0, 0.0)), u.x),
    mix(groundHash(i + vec2(0.0, 1.0)), groundHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

void main() {
  // 관측자 눈높이는 지면 위 160cm에 있습니다.
  vec3 eyePos = vec3(0.0, vWorld.y + 1.6, 0.0);
  vec3 dir = normalize(vWorld - eyePos);
  float sinDown = clamp(-dir.y, 0.0, 1.0);   // 아래를 볼수록 1에 가까움
  float grazing = clamp(1.0 - sinDown, 0.0, 1.0);

  // ── 거친 흙땅/모래사장 고밀도 마이크로 재질 (Micro-Detail Soil & Sand) ────────
  float groundDist = length(vWorld.xz);
  float distFade = smoothstep(80.0, 4.0, groundDist); // 근거리일수록 마이크로 디테일 선명화

  // 4단계 멀티스케일 프랙탈 노이즈 (매크로 흙무늬 + 중간 자갈 + 미세 모래알)
  float n1 = groundNoise(vWorld.xz * 0.20);
  float n2 = groundNoise(vWorld.xz * 1.25);
  float n3 = groundNoise(vWorld.xz * 4.8);
  float n4 = groundNoise(vWorld.xz * 16.0) * distFade; // 발밑 5cm급 초미세 모래알

  // 입체적 요철 법선 범프 (Normal Bump)
  float eps = 0.08;
  float nH1 = groundNoise(vWorld.xz * 1.25 + vec2(eps, 0.0));
  float nH2 = groundNoise(vWorld.xz * 1.25 + vec2(0.0, eps));
  float nH3 = groundNoise(vWorld.xz * 4.8 + vec2(eps, 0.0));
  float nH4 = groundNoise(vWorld.xz * 4.8 + vec2(0.0, eps));
  vec2 soilGrad = (vec2(nH1, nH2) - n2) * 0.65 + (vec2(nH3, nH4) - n3) * 0.45 * distFade;
  vec3 soilNormal = normalize(vec3(-soilGrad.x, 1.0, -soilGrad.y));

  // 태양 직달광 방향 벡터
  vec3 L = vec3(cos(uSunAltRad) * sin(uSunAzRad),
                sin(uSunAltRad),
                -cos(uSunAltRad) * cos(uSunAzRad));
  float soilSunDiff = max(0.45, dot(soilNormal, L));

  // 모래·자갈·황토 유기적 색상 블렌딩 (풍부하고 입체적인 대지 색감)
  vec3 sandBright = vec3(1.18, 1.08, 0.90);
  vec3 gravelTone = vec3(0.90, 0.82, 0.70);
  vec3 darkSoil   = vec3(0.68, 0.58, 0.46);
  vec3 soilBlend  = mix(sandBright, gravelTone, n1 * 0.65 + n2 * 0.35);
  soilBlend       = mix(soilBlend, darkSoil, n3 * 0.45);
  float soilRoughness = mix(0.82, 1.28, n3 * 0.6 + n4 * 0.4);

  // ── 방위별 전방산란 광택 ────────────────────────────────────────────────
  float az = atan(dir.x, -dir.z);
  float dAz = cos(az - uSunAzRad);            // 태양 쪽 +1, 반대쪽 -1
  float sheen = uSheen * 0.32 * max(0.0, dAz) * pow(grazing, 2.2);

  // ── 밤 대지 조명 (달빛 전방산란 + 밤하늘 대기광 산란) ─────────────────────
  // ⚠ 밤빛 상수는 **표시 단계의 순응을 지납니다.**
  //
  // 밤에는 DISP_EXPO 0.62 × adapt(최대 16) × eyeAdapt(최대 3) ×
  // GROUND_EXPOSURE 2.2 = 약 65배가 걸립니다. 그래서 이 상수 0.02~0.035
  // 하나만으로 화면이 1.1 이 되어 **지평선 아래가 통째로 하얘졌습니다**
  // (실측: 태양 -14°에서 육지도 바다도 흰색).
  //
  // 이 값은 "밤에 이 정도로 보였으면" 하는 **표시 밝기**로 고른 것이므로,
  // 순응이 곱해질 몫만큼 미리 나눠 둡니다. 그러면 의도한 밝기는 그대로고
  // 날아가지만 않습니다. (달빛 uMoonRadiance 는 진짜 물리값이라 그대로
  // 두고 순응이 올리게 둡니다 — 그게 순응의 존재 이유입니다.)
  //
  // ⚠ **그 표시 밝기 상수(대기광 0.020~0.035 ÷ 순응)는 뺐습니다.** 하늘이 대비 곡선에 잘려 새카맣던
  //   동안에는 이것 덕에 밤 지면이 보였지만, 지면은 이미 uGroundRadiance(하늘 평균 × 반사율, 밤하늘
  //   바닥 포함)로 물리 조도를 받습니다 — 이중으로 더해 반사율 0.2 인 땅이 박명·밤하늘보다 두 배
  //   밝게 떴습니다(마쓰모토 2026-09-26, verify-night-cloudy). 산 격자(TerrainField)는 원래 이런
  //   상수 없이 물리값만 씁니다. 달빛도 다른 빛과 같은 반사율을 받습니다 — 예전 (0.28,0.25,0.20)×2.8
  //   은 반사율의 3.6배였습니다.
  float dMoonAz = cos(az - uMoonAzRad);
  float moonSheen = max(0.0, dMoonAz) * pow(grazing, 2.0) * 0.75;
  vec3 moonScatter = uMoonRadiance * (1.0 + moonSheen);
  vec3 nightGround = moonScatter * vec3(0.22, 0.17, 0.13);

  // ⚠ **절대 복사휘도 바닥을 깔면 안 됩니다.**
  //
  // 예전에는 max(vec3(0.035, 0.040, 0.050), uGroundRadiance) 였습니다.
  // "지면이 새까매지지 않게" 하려는 것이었는데, 밤에는 순응이 통째로
  // 65배(DISP_EXPO 0.62 × adapt 16 × eyeAdapt 3 × GROUND_EXPOSURE 2.2)라
  // 그 바닥 하나만으로 0.04 × 65 = 2.6 이 되어 **화면이 하얗게 날아갑니다.**
  // 실측: 태양 -14°에서 지평선 아래가 육지도 바다도 전부 흰색이었습니다.
  //
  // 검게 죽는 것을 막는 일은 표시 단계의 minGlow 가 이미 합니다 — 그쪽은
  // 순응을 **지난 뒤** 걸리므로 밤이든 낮이든 같은 밝기로 바닥을 깝니다.
  // 여기서는 물리값을 그대로 쓰고, 밤빛은 아래 nightGround 가 맡습니다.
  vec3 groundLight = max(vec3(0.0), uGroundRadiance);
  vec3 col = (groundLight * soilSunDiff * soilBlend * (1.0 + sheen) + nightGround) * uExposure * soilRoughness;

  // ── 2D 수면 (청명한 에메랄드-사파이어 수체광, 4-옥타브 파도, 찬란한 황금빛 윤슬) ───────
  if (uHasWater > 0.5) {
    vec2 waterUV = clamp((vWorld.xz / (475.0 * 2.0)) + 0.5, 0.0, 1.0);
    float rawWaterMask = texture2D(uWaterTex2D, waterUV).r;
    float waterMask = smoothstep(0.005, 0.12, rawWaterMask);

    if (waterMask > 0.001) {
      vec3 V = -dir;

      // ── 4-옥타브 프랙탈 해양 파도 (밭고랑 줄무늬 제거) ───────────────────
      vec2 pW = vWorld.xz * 0.14;
      // 1. 주 파도 (바람 방향 25도, 파장 약 7m)
      float w1 = sin(dot(pW, vec2(0.906, 0.423)) * 2.4 + groundNoise(pW * 0.6) * 1.8) * 0.5 + 0.5;
      // 2. 보조 파도 (방향 -35도, 파장 약 4.5m)
      float w2 = sin(dot(pW, vec2(0.819, -0.573)) * 3.8) * 0.5 + 0.5;
      // 3. 횡방향 잔물결 (방향 75도, 파장 약 2.2m)
      float w3 = sin(dot(pW, vec2(0.258, 0.965)) * 6.5) * 0.5 + 0.5;
      // 4. 고주파 마이크로 리플 (근거리 잔물결)
      float w4 = groundNoise(vWorld.xz * 1.6);

      // Trochoidal 피크 (골은 넓고 둥글며, 봉우리는 뾰족한 비대칭 해양 파형)
      float waveElev = pow(max(0.0, w1 * 0.44 + w2 * 0.32 + w3 * 0.16 + w4 * 0.08), 1.35);

      // 거리 기반 파도 세기 감쇠
      float waveStrength = mix(0.25, 0.06, smoothstep(4.0, 300.0, groundDist));
      vec2 waveGrad = vec2(
        (cos(dot(pW, vec2(0.906, 0.423)) * 2.4) * 0.906 * 0.44 +
         cos(dot(pW, vec2(0.819, -0.573)) * 3.8) * 0.819 * 0.32 +
         cos(dot(pW, vec2(0.258, 0.965)) * 6.5) * 0.258 * 0.16) * waveStrength * 2.2,
        (cos(dot(pW, vec2(0.906, 0.423)) * 2.4) * 0.423 * 0.44 -
         cos(dot(pW, vec2(0.819, -0.573)) * 3.8) * 0.573 * 0.32 +
         cos(dot(pW, vec2(0.258, 0.965)) * 6.5) * 0.965 * 0.16) * waveStrength * 2.2
      );
      vec3 waveNormal = normalize(vec3(waveGrad.x, 1.0, waveGrad.y));

      // ── 면적형 파도 윤슬 (Wave Glitter Carpet) ────────────────────────
      vec3 H = normalize(V + L + vec3(1e-5, 1e-4, 1e-5));
      // ⚠ Cox-Munk 의 p 는 경사의 **확률분포**입니다 — 그러니 이미 흔들린
      // waveNormal 이 아니라 **평균면(수직)** 기준으로 재야 합니다. 흔들린
      // 법선에 대고 재면 같은 파도를 두 번 세는 셈이고, 실제로 그래서
      // 반사각을 맞추는 화소가 거의 없어 윤슬이 안 섰습니다(봉우리 +4.6).
      //
      // H 는 시선과 태양의 반각 벡터이므로, 그 화소가 태양을 눈으로 보내려면
      // 수면 조각이 얼마나 기울어야 하는지를 H.y 가 그대로 말해 줍니다.
      float cosN = max(H.y, 1e-3);
      float tan2 = max(0.0, 1.0 - cosN * cosN) / (cosN * cosN);
      float slopeVarClamped = max(1e-3, uSlopeVar);
      float p = exp(-clamp(tan2 / slopeVarClamped, 0.0, 50.0))
              / (3.14159265 * slopeVarClamped * pow(cosN, 4.0));
      p = clamp(p, 0.0, 220.0);

      vec3 waveRefl = reflect(-L, waveNormal);
      float waveGlint = pow(max(0.0, dot(waveRefl, V)), 24.0);

      float cosV = max(0.02, dot(V, waveNormal));
      float F = waterFresnel(clamp(dot(V, H), 0.0, 1.0));

      // ── 찬란한 태양 윤슬 카펫 (Sunlight Glitter Path - 안정화 수식) ──────────────────
      vec3 sunReflIdeal = reflect(-L, vec3(0.0, 1.0, 0.0));
      float sunAlign = max(0.0, dot(V, sunReflIdeal));
      float specDenom = max(1.0, 4.0 * cosV);
      // ── 윤슬의 폭은 **Cox-Munk 가 정합니다** ──────────────────────────
      //
      // ⚠ 예전에는 여기에 풍속과 무관한 고정 로브가 둘 얹혀 있었습니다:
      // pow(sunAlign, 6.0)*1.8 (반각 27°) 과 waveGlint = pow(...,24)*2.5.
      // 그 둘이 물리항 p 를 덮어, 풍속을 2 → 8 m/s 로 올려도 윤슬 폭이
      // 29.8° 에서 꿈쩍하지 않았습니다 — 27° 는 정확히 sunAlign^6 의 반각
      // 입니다. 이 모형에서 관측 가능한 유일한 결과가 풍속 의존인데 그것을
      // 가리고 있었던 것입니다.
      //
      // p 는 경사 확률밀도라 폭이 σ = sqrt(0.003 + 0.00512·U) 로 정해집니다
      // (2m/s 0.115, 8m/s 0.210 rad). 그것만 남기고, 잔물결 반짝임은 결을
      // 주는 정도로만 조금 섞습니다.
      //
      // ⚠ clamp 상한도 올렸습니다. 30 에서 자르면 약풍의 뾰족한 봉우리가
      // 평평한 고원이 되어 오히려 **넓어 보입니다** — 폭 차이를 지우는
      // 또 하나의 길입니다.
      float microSpec = (p + waveGlint * 0.30) / specDenom;
      vec3 glitter = uSunRadiance * F * microSpec * 3.0;
      glitter = clamp(glitter, vec3(0.0), vec3(8.0));

      // ── 수체 고유광 = **조도 × 물 알베도** ────────────────────────────
      //
      // 예전에는 여기가 상수 발광이었습니다(에메랄드 0.70 / 코발트 0.72 를
      // 1.5배). 조도와 무관하니 한밤에도 바다가 빛났고, 이미 톤 곡선
      // 꼭대기라 윤슬이 얹힐 자리가 없었습니다. 땅과 같은 식으로 바꿉니다 —
      // uWaterBody 는 JS 에서 하늘·직달 조도에 WATER_BODY_ALBEDO 를 곱해
      // 넘긴 값이라, 낮·노을·밤이 저절로 따라옵니다.
      //
      // 남은 두 색은 **색조 배수**입니다(밝기가 아니라 색만). 얕은 물은
      // 바닥이 되쏘아 초록끼가 돌고, 깊은 물은 붉은빛이 더 먹혀 파랗습니다.
      vec3 shallowTint = vec3(0.75, 1.20, 1.05);
      vec3 deepTint    = vec3(0.35, 0.85, 1.35);
      float depthMix   = smoothstep(3.0, 100.0, groundDist);
      float sunWarmth  = smoothstep(-2.0, 12.0, uSunAltDeg);
      vec3 body = uSurfaceIrr * WATER_BODY_ALB * mix(shallowTint, deepTint, depthMix);

      // ── 파도 법선 기반 하늘 되비침 ─────────────────────────────────────
      vec3 mirrorDir = normalize(reflect(dir, waveNormal) + vec3(0.0, 1e-4, 0.0));
      float mirrorElev = max(1.0, degrees(asin(clamp(mirrorDir.y, 0.0, 1.0))));
      float cosG = clamp(dot(mirrorDir, L), -1.0, 1.0);
      vec3 skyRefl = atm_skyRadiance(mirrorElev, cosG, uSunAltDeg,
                                     max(0.001, uBeta), max(0.1, uAngstrom), max(0.1, uElevScale), max(50.0, uOzoneDU));
      // ⚠ 바닥값도 **조도에 비례**해야 합니다. 상수 0.2 를 깔면 한밤에도
      // 수면이 그만큼 빛납니다. 하늘 복사휘도가 이상할 때를 막는 것이
      // 목적이므로, 그 자리의 조도에 맞춘 값으로 깝니다.
      // 바닥은 **가드**이지 기여가 아닙니다. 조도의 0.8배를 깔았더니 반사가
      // 어디서나 그만큼 밝아져, 태양 반대쪽 수면이 육지보다 밝아졌습니다
      // (실측 125.1 대 119). 하늘 복사휘도가 이상할 때 검게 죽는 것만
      // 막으면 되므로 아주 작게 깝니다.
      vec3 skyFallback = uSurfaceIrr * 0.05 * mix(vec3(1.2, 0.8, 0.6), vec3(0.7, 0.95, 1.4), sunWarmth);
      skyRefl = clamp(max(skyFallback, skyRefl), vec3(0.0), vec3(12.0));

      // ── 반사와 수체의 몫은 **프레넬이 정합니다** ──────────────────────
      //
      // ⚠ 예전에는 mix(0.10, 0.35, Fv) 로 반사를 0.35 에서 잘랐습니다
      // ("에메랄드 색이 65% 이상 주도하도록"). 그런데 물이 하늘을 비추는
      // 정도는 취향이 아니라 **보는 각도**가 정합니다. 지평선 쪽 수면은
      // 스침각이라 Fv → 1 이고, 그래서 먼 바다가 하늘색으로 빛납니다.
      // 발밑을 내려다보면 Fv → 0.02 라 어두운 청록이 보입니다. 그 대비가
      // 물을 물로 보이게 하는 전부인데, 0.35 로 자르면 둘 다 잃습니다.
      float Fv = waterFresnel(cosV);
      vec3 waterCol = mix(body, skyRefl, Fv);

      // ── 파도 피크 하얀 포말 ────────────────────────────────────────────
      //
      // ⚠ 거품도 **조도 × 알베도**입니다. 예전에는 상수 0.35 를 그냥 더했고,
      // 수체가 상수 발광이던 시절에는 그 안에 묻혀 안 보였습니다. 수체를
      // 물리로 되돌리자 이 항이 근거리 수면을 통째로 덮었습니다 — 발밑이
      // 가장 밝고 수평선 아래가 어두운, 뒤집힌 그림이 됐습니다.
      //
      // 거품은 공기를 머금은 흰 물이라 알베도가 0.6~0.8 로 높습니다. 그
      // 대비가 곧 파도의 결이므로 항은 남기되, 밝기는 조도가 정합니다.
      float foam = smoothstep(0.70, 0.95, waveElev) * (0.6 + 0.4 * groundNoise(vWorld.xz * 6.0)) * 0.35;
      waterCol += uSurfaceIrr * FOAM_ALB * vec3(0.98, 0.99, 1.0) * foam;

      // 밤바다 달빛 반사 보조
      if (uNightFactor > 0.01) {
        vec3 moonL = vec3(cos(uMoonAltRad) * sin(uMoonAzRad),
                          sin(uMoonAltRad),
                          -cos(uMoonAltRad) * cos(uMoonAzRad));
        vec3 moonRefl = reflect(-moonL, waveNormal);
        float moonGlint = pow(max(0.0, dot(moonRefl, V)), 20.0);
        waterCol += uMoonRadiance * moonGlint * 1.2;
      }

      // ── 해변 젖은 모래(Wet Sand) 및 부드러운 해안선 블렌딩 ─────────────────
      vec3 wetSand = col * 0.45;
      col = mix(col, wetSand, smoothstep(0.001, 0.40, waterMask));

      vec3 wet = clamp(waterCol + glitter, vec3(0.0), vec3(40.0));
      col = mix(col, wet, waterMask);
    }
  }

  // ── 대지와 바다의 로컬 표시 파이프라인 (Anti-Black-Crush & Scotopic Adaptation) ──
  vec3 dispCol = atm_display_ground(col, uSaturation, uSunAltDeg);

  gl_FragColor = vec4(dispCol, 1.0);
}
`;
