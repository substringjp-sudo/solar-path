/** SLAB_FRAG 조각 1/3 — 이어 붙이면 원래 문자열(줄 단위 경계). 조립은 원본 파일. */
import { ATMOSPHERE_GLSL, SOLAR_BEAM_SCALE } from '../../utils/weather/atmosphere';
import { TERRAIN_DIST_GLSL } from './SceneComposer';
import { BEAM_LUT_N, BEAM_LUT_SPAN, HORIZON_BINS, CLOUD_SLAB_GLSL, SLAB_TERRAIN_GLSL, HORIZON_LO_DEG, HORIZON_SPAN_DEG } from './CloudSlabCommon';
export const SLAB_FRAG_1 = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${CLOUD_SLAB_GLSL}
${SLAB_TERRAIN_GLSL}
// ── 운해를 땅이 가리는가 (§83) ────────────────────────────────────────────
//
// 구름은 지형 **위에** 합성됩니다(깊이 없음, SceneComposer). 땅에서 올려다볼
// 때는 구름이 지평선 위라 문제가 드러나지 않았지만, 산 위에서 운해를 내려다보면
// 발밑 사면과 덱 위로 솟은 이웃 봉우리까지 **구름이 덮어 버립니다.**
//
// 그래서 운해 화소마다 시선을 덱에 닿을 때까지 따라가며 지형 높이장
// (TerrainField 와 **같은 패치**)과 견줍니다. 도중에 땅이 시선보다 높으면
// 그 화소는 땅이 앞에 있는 것이므로 운해를 그리지 않습니다.
//
// ⚠ 곡률: 직선 시선은 멀어질수록 지면에서 d²/2R 만큼 **떠오릅니다**
//   (TerrainField 의 낙차와 같은 식, 부호만 시선 쪽에서 본 것).
// ⚠ 패치 밖(약 60km 너머)은 모르는 곳 — 가리지 않습니다.
uniform float uTerrainOcclude;   // 1 이면 켬 (패치가 있을 때만 의미)

/**
 * 시선이 슬랜트 tEndKm 안에서 **처음 땅에 막히는** 슬랜트 거리(km). 안 막히면 1e9.
 *
 * 걸음 사이에서 막혔으면 그 걸음의 거리를 돌려줍니다(실제 교차보다 조금 멂) —
 * 그보다 먼 구름만 가리므로, 막힌 자리와 걸음 사이의 구름을 덜 가리는 쪽입니다.
 */
float slab_terrainHitSeg(vec3 dir, float sinE, float cosE, float t0Km, float tEndKm){
  if (uDemValid < 0.5 && uDemFarValid < 0.5) return 1e9;
  if (tEndKm <= t0Km) return 1e9;
  float eyeGround = slab_terrainM(vec2(0.0));
  float eyeKm = eyeGround > -1e3 ? (eyeGround + uEyeHeightM) / 1000.0 : uObserverAltKm;
  vec2 hz = cosE > 1e-4 ? dir.xz / cosE : vec2(0.0);
  float minGap = 1e9, tMin = 0.0;
  for (int i = 1; i <= 32; i++){
    // 가까운 쪽에 몰아 뜹니다 — 발밑 사면은 수십 m 안에서 시선을 막습니다.
    float f = float(i) / 32.0;
    float t = t0Km + (tEndKm - t0Km) * f * f;
    float dKm = t * cosE;
    float rayKm = eyeKm + t * sinE + dKm * dKm / (2.0 * SLAB_R_EARTH);
    float terr = slab_terrainM(hz * dKm * 1000.0);
    if (terr < -1e3) continue;
    float gap = rayKm - terr / 1000.0;
    if (gap < 0.0) return t;
    // 여유는 **각도**로 견줍니다(여유 ÷ 거리). 미터로 견주면 발밑 몇 m 앞
    // 땅(여유 0.1m)이 늘 이겨, 먼 능선을 다시 볼 기회를 발밑에 써 버립니다.
    float gapAng = gap / max(dKm, 1e-4);
    if (gapAng < minGap) { minGap = gapAng; tMin = f; }
  }
  // ⚠ 먼 쪽은 걸음이 tEnd/16 까지 벌어져, 능선 **꼭대기를 스치는** 시선이
  //   걸음 사이로 빠집니다(덕유산에서 3km 밖 능선 55화소 중 8개, 파고든 깊이
  //   18~121m). 시선이 땅에 각도로 가장 가까웠던 걸음 **양옆 1.5걸음**을
  //   16번 더 봅니다. (±1걸음 8번이던 때 구례 능선 누수 6/3,196 → 3/3,196.
  //   굽힌 지평선 아래 화소만 걸으므로 비용은 잡음 안입니다.)
  float fLo = max(tMin - 1.5 / 32.0, 0.0), fHi = min(tMin + 1.5 / 32.0, 1.0);
  for (int j = 0; j < 16; j++){
    float f = mix(fLo, fHi, (float(j) + 0.5) / 16.0);
    float t = t0Km + (tEndKm - t0Km) * f * f;
    float dKm = t * cosE;
    float rayKm = eyeKm + t * sinE + dKm * dKm / (2.0 * SLAB_R_EARTH);
    float terr = slab_terrainM(hz * dKm * 1000.0);
    if (terr > -1e3 && terr / 1000.0 > rayKm) return t;
  }
  return 1e9;
}

float slab_terrainHitKm(vec3 dir, float sinE, float cosE, float tEndKm){
  return slab_terrainHitSeg(dir, sinE, cosE, 0.0, tEndKm);
}

/** 운해(§83): 시선이 tEndKm 에서 덱에 닿기 **전에** 땅에 부딪히는가. */
bool slab_terrainBlocks(vec3 dir, float sinE, float cosE, float tEndKm){
  if (uTerrainOcclude < 0.5) return false;
  return slab_terrainHitKm(dir, sinE, cosE, tEndKm) < 1e8;
}

/**
 * §84 — **올려다보는** 하늘도 땅이 가립니다. 능선 뒤의 저층운이 능선 앞에
 * 그려지던 것(구름이 깊이 없이 지형 위에 얹힘)을 막습니다.
 *
 * 한 화소에 한 번만 걷고 세 층이 같이 씁니다. 70km 까지만 봅니다 — 성긴
 * 패치가 60km 까지라 그 너머는 모르는 곳입니다.
 */
uniform float uTerrainOccludeSky;
const float SLAB_SKY_OCCLUDE_KM = 70.0;

/** 굽힌 지평선(없으면 uHorizonValid 0 — 그때는 다 걷습니다). */
uniform sampler2D uHorizonTex;
uniform float uHorizonValid;
/** 이 방위에서 땅이 올라오는 가장 높은 고도각(도). 이웃 두 칸까지의 최댓값. */
float slab_horizonDeg(vec3 dir){
  float az = atan(dir.x, -dir.z);             // 북 0, 동 +
  if (az < 0.0) az += 6.2831853;
  float u = az / 6.2831853 * ${HORIZON_BINS}.0;
  float m = 0.0;
  for (int k = -1; k <= 1; k++){
    float c = mod(floor(u) + float(k) + ${HORIZON_BINS}.0, ${HORIZON_BINS}.0);
    vec4 t = texture2D(uHorizonTex, vec2((c + 0.5) / ${HORIZON_BINS}.0, 0.5));
    m = max(m, (t.r * 255.0 * 256.0 + t.g * 255.0) / 65535.0);
  }
  return ${HORIZON_LO_DEG} + m * ${HORIZON_SPAN_DEG};
}

/** 그려진 지형 격자의 능선(°) — 굽기의 B·A. 칸 사이는 곧게 잇습니다(격자처럼). */
float slab_meshHorizonDeg(vec3 dir){
  float az = atan(dir.x, -dir.z);
  if (az < 0.0) az += 6.2831853;
  float u = az / 6.2831853 * ${HORIZON_BINS}.0 - 0.5;
  float c0 = mod(floor(u) + ${HORIZON_BINS}.0, ${HORIZON_BINS}.0);
  float c1 = mod(c0 + 1.0, ${HORIZON_BINS}.0);
  vec4 t0 = texture2D(uHorizonTex, vec2((c0 + 0.5) / ${HORIZON_BINS}.0, 0.5));
  vec4 t1 = texture2D(uHorizonTex, vec2((c1 + 0.5) / ${HORIZON_BINS}.0, 0.5));
  float m0 = (t0.b * 255.0 * 256.0 + t0.a * 255.0) / 65535.0;
  float m1 = (t1.b * 255.0 * 256.0 + t1.a * 255.0) / 65535.0;
  return ${HORIZON_LO_DEG} + mix(m0, m1, fract(u)) * ${HORIZON_SPAN_DEG};
}

/**
 * **DEM 이 없을 때의 대체** (§87) — 옛 능선 밴드(방위 31점 × 거리 5·15·40km).
 *
 * 타일을 못 받으면 지형은 그 밴드로 그려지고, 구름은 예전처럼 산 **앞**에
 * 칠해졌습니다. 밴드마다 능선 고도각과 **거리**를 한 줄씩 구워 두고, 화소가
 * 그 능선 아래이면서 구름이 그 거리보다 멀 때만 가립니다 — 능선 앞의 구름은
 * 남습니다. 방위 보간은 밴드 메시(TerrainRing, 72분할 선형)와 같게 굽습니다.
 */
uniform sampler2D uBandTex;     // HORIZON_BINS × 3, RG 고도각(16비트) · B 거리 · A 산 있음
uniform float uBandValid;
float slab_bandBlockKm(vec3 dir, float sinE, float cosE){
  float az = atan(dir.x, -dir.z);
  if (az < 0.0) az += 6.2831853;
  float u = (floor(az / 6.2831853 * ${HORIZON_BINS}.0) + 0.5) / ${HORIZON_BINS}.0;
  float best = 1e9;
  for (int j = 0; j < 3; j++){
    vec4 t = texture2D(uBandTex, vec2(u, (float(j) + 0.5) / 3.0));
    if (t.a < 0.5) continue;
    float deg = ${HORIZON_LO_DEG} + (t.r * 255.0 * 256.0 + t.g * 255.0) / 65535.0 * ${HORIZON_SPAN_DEG};
    if (sinE >= sin(radians(deg))) continue;
    best = min(best, (t.b * 255.0 / 2.5) / max(cosE, 1e-3));   // 슬랜트 km
  }
  return best;
}

// ── 층 사이의 빛 (§88) ────────────────────────────────────────────────────
// 층 번호: 0 상층 · 1 중층 · 2 저층. 운량 채널: 상층 b · 중층 g · 저층 r.
uniform float uInterLayer;   // 1 = 층 사이의 빛 켬(기본). 판정의 대조용 스위치.
// 층별 광학두께 배율 (상 x · 중 y · 저 z). 얇은 중층을 얇게 — cloudProfile.layerTauScale. 기본 1.
uniform vec3 uTauScale;
float slab_covOf(vec4 c, int K){ return K == 0 ? c.b : (K == 1 ? c.g : c.r); }
/** 층의 명목 광학두께 — 두께(hThick) × tauK. 셰이더가 이미 쓰는 두 상수의 곱. */
float slab_nomTau(int K){ return K == 0 ? TAUK_HIGH * 0.6 * uTauScale.x : (K == 1 ? TAUK_MID * 1.0 * uTauScale.y : TAUK_LOW * 1.6 * uTauScale.z); }
/** 2-stream 반사율 R = tp/(tp+2), tp = (1−g)τ. */
float slab_nomR(int K, float g){ float tp = (1.0 - g) * slab_nomTau(K); return tp / (tp + 2.0); }

uniform vec2  uRes;
/**
 * §117 지형 거리 판(합성기가 구름과 같은 해상도로 그린 것). 켜져 있으면 층마다 "구름까지 거리 > 지형까지
 * 거리" 인 층을 건너뛰어 **스스로** 산 뒤로 숨습니다 — 그리는 순서(§94·§96·§116)도 DEM 행진도 필요 없습니다.
 */
uniform sampler2D uTerrainDist;
uniform float uTerrainDistValid;
${TERRAIN_DIST_GLSL}
uniform mat4  uInvViewProj;
uniform vec3  uCamPos;
// 관측 고도에서 지평선이 내려앉은 만큼의 sin (음수). 지면과 구름이
// **정확히 같은 선에서** 만나게 하는 값입니다.
uniform float uHorizonSinE;
// ⚠ uSunDir·uSunAltDeg 는 **구름을 비추는 광원**입니다. 밤에 달이 박명보다 하늘을
//   더 밝히면 여기에 달이 들어옵니다(§92). 화면 순응·밤 여부는 진짜 해 고도
//   uDispSunAltDeg 로 봅니다.
uniform vec3  uSunDir;
uniform float uSunAltDeg, uSunAzDeg;
uniform float uDispSunAltDeg;
// 광원이 달이면 하늘빛에 곱하는 이득과 더하는 밤하늘 바닥. 해면 1 과 0 이라
// 식이 그대로입니다(x·1 + 0 = x — 낮 화면은 한 바이트도 안 바뀝니다).
uniform float uLightGain;
uniform vec3  uSkyAdd;
// 구름 속(§93) — 관측자를 감싼 구름의 소광(1/km, 0 이면 끔)·밑면·윗면(km)과
// 관측 고도의 직달광(광원이 달이면 이득까지 곱한 값).
uniform float uFogBeta, uFogBaseKm, uFogTopKm;
// 두 번에 나눠 그리기(§96): 0 = 한 번에 다, 1 = 관측자 **위** 층만(산보다 먼저),
// 2 = 관측자 **아래** 층(운해)과 구름 속 안개만(산보다 나중에).
uniform float uPassMode;
/**
 * §116 — 산 앞의 구름을 산 **다음**(두 번째 판)에 그리는가. 1 이면 시선이 산에 막히고 구름이 그보다
 * 가까운 화소를 첫 판에서 빼고 두 번째 판에서 그립니다. 그래야 구름 밑면보다 높은 산등성이가 구름에
 * 덮입니다(스와 호숫가 2026-09-27: 산허리를 덮은 먹구름). CPU 가 지형이 있고 관측자 위 층의 밑면이
 * 산 높이 안(2.5km 안)에 있을 때만 켭니다 — 두 번째 판이 화면 전체를 한 번 더 걷기 때문입니다.
 */
uniform float uRidgeClouds;
uniform vec3  uFogBeam;
uniform float uCityLight;
uniform vec3  uBeamLow, uBeamMid, uBeamHigh;
uniform sampler2D uCoverTex;
uniform float uRangeKm;
uniform float uBeta, uAngstrom, uElevScale, uOzoneDU;
uniform float uDriftHours;
uniform float uPixelAngleRad;
uniform float uAerialScale;
uniform float uMultiScatter;
uniform float uVolSteps;
/** 가린 덩이를 흩어져 지나온 햇빛 배율 (1 = 켬, 2026-10-03). 판정의 대조용 스위치. */
uniform float uCloudDiffThru;
uniform float uSaturation;
uniform sampler2D uGenusTex;
uniform float uNfEnable, uNfCapKm, uNfViewSteps, uNfShadowSteps;
uniform float uCloudLitFloor, uCloudAmbFloor, uCloudPhaseFloor;
uniform float uClusterAmt, uClusterMul;
uniform float uAmbDownDeg;
// 43절 — 스타일 보드용 자료 출력. 0 = 보통(색), 1 = 표시색+알파(미합성),
// 2 = (광학두께/40, 층, 태양비, 알파). 스타일화 패스가 구름 **자료**를
// 받아 제 방식으로 그리게 하려는 것입니다.
uniform float uDataOut;
uniform float uCloudModel, uCloudAsym, uCloudAniso, uCloudAnisoW,
              uCloudGroundAlb, uCloudSideLit, uCloudFaceUp;

// 광원(해 또는 달)이 밝히는 하늘. 달이면 이득을 곱하고 밤하늘 바닥을 더합니다(§92).
vec3 slab_sky(float elevDeg, float cosGamma){
  return atm_skyRadiance(elevDeg, cosGamma, uSunAltDeg, uBeta, uAngstrom, uElevScale, uOzoneDU)
    * uLightGain + uSkyAdd;
}

/**
 * **노출 맞춤 (§104)** — 직달을 하늘빛과 같은 눈금(×SOLAR_BEAM_SCALE)으로 올린 뒤에도, 구름 전체
 * 밝기는 예전 눈금에서 사진에 맞춰 둔 값을 지킵니다. 지형의 groundLighting 과 같은 방식입니다:
 * 수평면이 받는 빛을 예전 눈금 ÷ 새 눈금으로 나눈 값을 곱합니다.
 *
 *   한낮: 직달이 스무 배가 되어 이 값이 0.14 안팎 → 평균 밝기는 그대로, 해를 등진 면(하늘빛만)은
 *         어두워져 대비가 삽니다(사진 대비가 렌더의 1.6~2배였습니다).
 *   노을: 수평면 직달이 거의 0(sin h)이라 이 값이 1 가까이 → 해를 향한 옆면(cos)의 붉은 직달이
 *         그대로 살아 구름이 타오릅니다.
 *
 * beamS 는 이미 눈금을 곱한 직달, ambRef 는 수평면 하늘빛(복사휘도 평균 = 조도/π).
 */
float slab_expoNorm(vec3 beamS, float sinS, vec3 ambRef){
  const vec3 LWn = vec3(0.2126, 0.7152, 0.0722);
  // 이 셰이더의 약속: 하늘빛은 복사휘도(= 조도/π), 직달 항은 beam·cos. 그래서 수평면 직달은
  // beam·sin 이고, 예전 눈금의 beam 은 지금 것 ÷ (SOLAR_BEAM_SCALE/π) 입니다.
  float amb = dot(ambRef, LWn);
  float b = dot(beamS, LWn) * max(sinS, 0.0);
  return (amb + b / ${(SOLAR_BEAM_SCALE / Math.PI).toFixed(4)}) / max(amb + b, 1e-6);
}

/**
 * **자리마다 다른 직달 (§105·§106)** — 해쪽으로 d km 떨어진 구름에게 해는 d/R 만큼(111km 에 1°) 높습니다.
 * 표는 CPU 의 광선 적분(grazingRay.ts — 둥근 대기·표준대기 밀도·에어로졸 1.2km·오존층·굴절)으로 굽습니다.
 * 해가 진 뒤 머리 위 구름은 이미 지구 그림자인데 서쪽 먼 구름은 아직 햇빛을 받는 까닭이고,
 * "지평선 쪽만 타는" 노을의 물리입니다. 층마다 해 고도 −4~+4° 의 직달을 CPU(beamAtAltitude)
 * 에서 구워 두고 여기서 읽습니다. 8비트 텍스처에 log2 로 담습니다(0~1 → 2^-16~1, 한 칸 1/16 조리개)
 * — 노을 무렵의 어둡고 붉은 직달까지 담으려고. 0 은 "빛 없음".
 */
uniform sampler2D uBeamLUT;     // ${BEAM_LUT_N} × 3 (행 0 상층 · 1 중층 · 2 저층)
uniform float uBeamLUTGain;     // 눈금(SOLAR_BEAM_SCALE/π) × 달빛 이득
vec4 slab_beamLUT(int L, float dDeg){
  float u = (0.5 + clamp((dDeg + ${BEAM_LUT_SPAN.toFixed(1)}) / ${(2 * BEAM_LUT_SPAN).toFixed(1)}, 0.0, 1.0) * ${(BEAM_LUT_N - 1).toFixed(1)}) / ${BEAM_LUT_N.toFixed(1)};
  return texture2D(uBeamLUT, vec2(u, (float(L) + 0.5) / 3.0));
}
vec3 slab_beamDecode(vec4 t){
  return exp2(t.rgb * 16.0 - 16.0) * step(vec3(0.5 / 255.0), t.rgb) * uBeamLUTGain;
}
/** A 채널: 굴절(겉보기 − 진짜, 0~2°) — 빛이 들어오는 방향(§106). */
float slab_refrDecode(vec4 t){ return t.a * 2.0; }

void main(){
  // 화면 → 광선. 카메라 기저를 역행렬로 복원합니다.
  vec2 ndc = (gl_FragCoord.xy / uRes) * 2.0 - 1.0;
  vec4 far = uInvViewProj * vec4(ndc, 1.0, 1.0);
  vec3 dir = normalize(far.xyz / far.w - uCamPos);

  float sinE = dir.y;
  // ⚠ 예전에는 여기서 **+0.17°** 에서 잘랐습니다(sinE 0.003). 그런데 지면은
  // 관측 고도의 내려앉음(24m 면 -0.157°)에 놓입니다. 그래서 구름 밑과 지면
  // 위 사이에 하늘이 그대로 비치는 띠가 남았습니다 — 아래 horizonFade 가
  // 0.63° 에서야 다 차는 것까지 합치면 **0.79°** 입니다. 사용자가 말한
  // "지구곡면으로 구름이 지평선 아래로 흘러야 하는데 중간에 생기는 공백"이
  // 이것입니다.
  //
  // 껍질 교점은 sinE 가 음수여도 발산하지 않습니다 — 분모가
  // R·sinE + sqrt(R²sin²E + chord) 라 sinE<0 이면 커질 뿐입니다
  // (고도 -0.155° 에서 저층까지 152km, 0° 의 132km 보다 조금 멉니다).
  // ⚠ 관측자보다 **아래** 층이 하나라도 있으면 지평선 아래를 버리면 안 됩니다
  //   — 그게 운해입니다(발밑 −90° 부터 구름 껍질의 가장자리까지). 층별
  //   판정은 아래 반복문에서 합니다.
  float lowestLayerKm = min(slab_lowSurfKm(), min(uLayerAltKm.y, uLayerAltKm.z));
  bool anyLayerBelow = uObserverAltKm > lowestLayerKm;
  if (sinE <= uHorizonSinE && !anyLayerBelow && uFogBeta <= 0.0) discard;   // 그 아래는 지형과 지면이 담당
  float cosE = max(sqrt(max(0.0, 1.0 - sinE*sinE)), 1e-4);
  // §84 — 이 시선이 땅에 막히는 거리. 그보다 먼 (관측자보다 위) 층은 안 그립니다.
  //
  // ⚠ 두 토막으로 걷습니다. 처음엔 70km 를 한 번에 걸었는데, 가까운 쪽 걸음이
  //   0.07 → 0.27 → 0.62km 로 벌어져 **300~500m 앞 작은 언덕**을 건너뛰었습니다
  //   (구례에서 능선 3,196화소 중 85개가 샘, 대부분 여기). 가장 가까운 층(저층)
  //   까지를 먼저 촘촘히 걷고, 안 막혔을 때만 그 너머를 걷습니다.
  float tBlockSky = 1e9;
  // §116 — 위 §94 보정(그려진 능선 1.5화소 아래까지 안 자름) **전**의 자료상 가림 거리. 산 앞 구름을
  // 두 번째 판으로 넘길지는 이것으로 가릅니다 — 보정 후 값으로 가르면 능선 밑 1.5화소 띠의 산 앞 구름을
  // 두 번째 판이 안 그려, 능선 윤곽이 구름 위로 드러났습니다(verify-ridge-clouds).
  float tHitData = 1e9;
  // §117 — 지형 거리 판이 있으면 이 화소의 지형까지 거리를 그대로 읽습니다(그려진 지형 그 자체라 §94 의
  // 능선 어긋남도 없음). 없으면(하네스·옛 경로) 아래의 DEM 행진이 대신합니다.
  float tTerr = 1e9;
  bool distOn = uTerrainDistValid > 0.5 && uTerrainOccludeSky > 0.5;
  if (distOn) {
    tTerr = terrainDistDecodeKm(texture2D(uTerrainDist, gl_FragCoord.xy / uRes));
    tBlockSky = tTerr;
    tHitData = tTerr;
  }
  // 굽힌 지평선보다 0.3° 넘게 위면 걸어 봐야 안 막힙니다 — 건너뜁니다.
  bool belowRidge = uHorizonValid < 0.5
    || sinE < sin(radians(slab_horizonDeg(dir) + 0.3));
  if (!distOn && uTerrainOccludeSky > 0.5 && sinE > uHorizonSinE && belowRidge) {
    float tLow = min(slab_sphereIntersect(sinE, cosE,
      max(uLayerAltKm.x, uObserverAltKm + 0.01)).sDistKm, SLAB_SKY_OCCLUDE_KM);
    tBlockSky = slab_terrainHitSeg(dir, sinE, cosE, 0.0, tLow);
    if (tBlockSky > 1e8)
      tBlockSky = slab_terrainHitSeg(dir, sinE, cosE, tLow, SLAB_SKY_OCCLUDE_KM);
    // §94 — 그려진 격자의 능선보다 위라면 자료가 막아도 자르지 않습니다. 거기엔
    // 산이 **그려지지 않으므로** 자르면 구름도 산도 없는 하늘 띠가 생깁니다.
    // 구름 버퍼는 절반 해상도로 그려 늘리므로 가장자리가 1~2 화소 흐립니다. 능선 **바로
    // 위**에서 그 흐린 알파 틈으로 구름 아래의 해가 샜습니다(요네자와 재현 42화소).
    // 그래서 구름을 그려진 능선보다 이 버퍼 1.5 화소 아래까지 그립니다 — 산이 구름 뒤에
    // 그려지는 경로(배율 > 1)에서는 산이 그 몫을 덮습니다.
    tHitData = tBlockSky;
    if (uHorizonValid > 0.5
        && sinE > sin(radians(slab_meshHorizonDeg(dir)) - 1.5 * uPixelAngleRad)) tBlockSky = 1e9;
  }
  // §87 — DEM 이 **아예 없을 때만** 밴드로 대신합니다. DEM 경로는 그대로.
  if (uTerrainOccludeSky > 0.5 && uBandValid > 0.5 && uDemValid < 0.5 && uDemFarValid < 0.5
      && sinE > uHorizonSinE)
    tBlockSky = min(tBlockSky, slab_bandBlockKm(dir, sinE, cosE));
  float cosG = clamp(dot(dir, uSunDir), -1.0, 1.0);

  vec2 sunXZ = length(uSunDir.xz) > 1e-4 ? normalize(uSunDir.xz) : vec2(0.0, 1.0);

  // 층 주변광 — 그 층 고도에서 본 하늘
  //
  // ⚠ cosG(시선-태양 각)를 빼고 **하늘 전체 평균**으로 바꿔 봤다가
  // 되돌렸습니다. 물리로는 그쪽이 옳습니다 — 구름을 비추는 하늘빛은 내가
  // 어디서 보느냐로 바뀌지 않으니까요. 그런데 (1) 고치려던 문제(태양쪽
  // 그늘까지 따뜻한 것)를 **못 고쳤고**, (2) verify-sunset-gap 이 일곱 개
  // 깨졌습니다 — 세로기울기 0.667 → 0.948 로 천정이 지평선만큼 밝아지고
  // 명암폭이 80 → 59 로 무너졌습니다. 사용자가 첫 번째로 꼽은
  // "지평선쪽만 빛나면서"가 바로 그 지표입니다.
  //
  // 즉 이 시선 의존이 지금은 지평선 집중을 만드는 일을 겸하고 있습니다.
  // 걷어 내려면 그 집중을 다른 곳에서 만들어 줘야 합니다(계획 22절).
  vec3 ambUp   = slab_sky(72.0, cosG);
  // ⚠ 아래쪽 주변광을 **12°에서 뜨면 노을빛을 통째로 놓칩니다.**
  //
  // 해가 지평선 아래로 내려가면 따뜻한 띠가 고도 0~6°로 얇게 내려앉습니다.
  // 태양 -3°·이격 20°에서 재면 고도 1°가 따뜻함 +0.485 인데 12°는 이미
  // **-0.325(파랑)** 입니다. 그런데 저층 구름은 그 시각에 직달광이
  // 0.0006 까지 죽어 사실상 이 주변광만으로 칠해집니다 — 그래서 노을에
  // 구름이 분홍이 아니라 남색이 됩니다(계획 38절).
  //
  // 태양 0°에서는 12°도 +0.756 이라 멀쩡합니다. 결함은 해가 진 뒤에만
  // 나타나고, 사용자가 준 19:01(따뜻) → 19:11·19:16(남색) 화면이 그 전이
  // 그대로입니다.
  vec3 ambDown = slab_sky(uAmbDownDeg, cosG);
  vec3 ambBase = mix(ambDown, ambUp, 0.35);

  // ── 구름을 비추는 하늘: 시선과 무관한 **반구 조도** (계획 40절) ──────
  //
  // ambBase 는 cosG(시선-태양 각)를 물고 있습니다. 그건 구름이 받는 빛이
  // 카메라를 어디로 돌리느냐에 따라 바뀐다는 뜻이라 물리로 틀렸고, 크기도
  // 틀렸습니다 — 태양 쪽을 볼 때(감마 0) 진짜 반구 적분의 **4~20배**입니다:
  //
  //   태양 30도 18.4배 · 12도 20.6배 · 0도 14.6배 · -3도 8.5배
  //
  // 광환(aureole) 한 점을 반구 전체인 양 쓴 탓입니다. 그래서 노을에 태양
  // 쪽 구름이 전부 밝게 떠 버립니다.
  //
  // 대신 진짜 조도 적분을 6점 구적으로 칩니다. 가중치는 수평면 조도의
  // sin(e)cos(e) 이고, 마디는 고도 22·56도 × 태양기준 방위 28·70·145도
  // 입니다. 태양고도 -6~60도, 구름고도 0.6~8km 전 범위에서 진짜 적분의
  // **0.91~1.01배**로 들어옵니다(tools 의 quad3 탐색).
  float qSinS = uSunDir.y;
  float qCosS = sqrt(max(0.0, 1.0 - qSinS * qSinS));
  vec3 ambHemi = vec3(0.0);
  vec3 ambVertSun = vec3(0.0), ambVertAnti = vec3(0.0);
  // 구적 열두 번은 legacy 경로에서 쓰이지 않으므로 켤 때만 칩니다.
  if (uCloudModel > 0.5) {
  for (int qe = 0; qe < 2; qe++){
    float qElev = qe == 0 ? 22.0 : 56.0;
    float qSe = sin(qElev * 0.017453293), qCe = cos(qElev * 0.017453293);
    for (int qa = 0; qa < 3; qa++){
      float qAz = qa == 0 ? 28.0 : (qa == 1 ? 70.0 : 145.0);
      float qCg = qSe * qSinS + qCe * qCosS * cos(qAz * 0.017453293);
      ambHemi += slab_sky(qElev, qCg);
    }
  }
  ambHemi *= (1.0 / 6.0);

  // ── 수직면이 받는 하늘 — 노을 구름이 분홍인 진짜 이유 ────────────────
  //
  // 위 적분은 **수평 윗면**의 것입니다(가중치 sin(e)cos(e)). 그런데 노을에
  // 타오르는 것은 구름의 **옆면**이고, 수직면의 가중치는 cos^2(e)cos(phi)
  // 라 무게가 지평선에 쏠립니다 — 곧 박명 아치를 정면으로 봅니다.
  // 같은 태양·같은 고도에서 잰 차이가 이만큼입니다:
  //
  //   태양  0도: 수평 L 1.13e-1 따뜻 -0.387  |  태양쪽 수직 L 2.24e-1 따뜻 +0.342
  //   태양 -3도: 수평 L 6.07e-2 따뜻 -0.524  |  태양쪽 수직 L 7.48e-2 따뜻 -0.027
  //
  // 밝기는 2배, 색은 파랑에서 주황으로 뒤집힙니다. 수평면만 쓰면 노을
  // 구름이 남색이 되는 것이 당연합니다.
  //
  // 마디는 고도 8·34도 × 면 기준 방위 -25·+15·+40도. 태양을 향한 면과
  // 등진 면 양쪽에서 진짜 적분의 0.92~1.11배입니다(quad4 탐색).
  // 면의 방위는 화소마다 다르므로 여기서는 **태양쪽**과 **반대쪽** 둘만
  // 굽고, 실제 면은 그 사이를 코사인으로 잇습니다.
  for (int ve = 0; ve < 2; ve++){
    float vElev = ve == 0 ? 8.0 : 34.0;
    float vSe = sin(vElev * 0.017453293), vCe = cos(vElev * 0.017453293);
    for (int va = 0; va < 3; va++){
      float vAz = va == 0 ? -25.0 : (va == 1 ? 15.0 : 40.0);
      float cS0 = vSe * qSinS + vCe * qCosS * cos(vAz * 0.017453293);
      float cS1 = vSe * qSinS + vCe * qCosS * cos((180.0 + vAz) * 0.017453293);
      ambVertSun  += slab_sky(vElev, cS0);
      ambVertAnti += slab_sky(vElev, cS1);
    }
  }
  ambVertSun *= (1.0 / 6.0);
  ambVertAnti *= (1.0 / 6.0);
  }

  // 지평선 부근 대기 색상 (먼 구름이 지평선과 융합될 때 쓸 안개 빛)
  vec3 horizonHaze = slab_sky(1.0, cosG);
  // 시선 방향 뒤의 하늘빛 — 얇은 구름 뒤로 비쳐 오는 몫(아래 합성 직전)에 씁니다.
  vec3 skyBehind = slab_sky(degrees(asin(clamp(sinE, 0.0, 1.0))), cosG);

  // 밤 환경 계수 (달빛과 도시 불빛 반사율 상향)
  // 진짜 해로 봅니다 — 광원이 달이어도 밤은 밤입니다.
  float nightFactor = clamp((-uDispSunAltDeg - 2.0) / 10.0, 0.0, 1.0);
  // 달빛은 따로 더하지 않습니다(§92). 예전의 상수 달빛
  // vec3(0.045, 0.068, 0.098) × 조도 × 2.5 는 보름에 대낮 하늘과 맞먹어 밤 구름이
  // 하늘색으로 빛났습니다. 이제 달이 광원 자리(uSunDir)에 들어와 햇빛과 같은
  // 식으로 비춥니다.
  // 도시 스카이글로. 예전 값 vec3(0.14,0.082,0.032)*2.5 는 두 가지가
  // 틀렸습니다: (1) 세기가 커서 한밤중(태양 -42°) 화면 평균 휘도가 124로
  // 대낮(145)에 육박했고, (2) R:B 가 4.4:1 이라 순금색이었습니다.
  // 실제 도시광은 대기 산란을 거치면서 **채도가 낮은 호박빛 회색**으로
  // 사진에 찍히고, 요즘 가로등은 나트륨등보다 훨씬 하얗습니다.
  // ⚠ 비스듬 경로 항이 들어오면서 한 번 더 낮췄습니다. 그 항이 지평선
  // 쪽 광학두께를 키워 주변광(ambBase * (0.26 + 0.30*T))을 어둡게 만드는데,
  // 도시광은 그대로라 상대적으로 세집니다 — 한밤중 R/B 가 0.99 에서 1.20
  // 으로 다시 금색 쪽으로 갔습니다. 톤 곡선이 이 구간에서 압축이 심해
  // 0.75배로는 1.15 까지밖에 안 내려갔고, 0.54배로 눌렀습니다.
  vec3 cityGlowColor = vec3(0.015, 0.0118, 0.0086) * uCityLight * 2.5;

  // 먼 층(고층 11km)부터 가까운 층(저층 1.4km) 순으로 over 합성
  vec3 lin = vec3(0.0);
  float acc = 0.0;
  // 43절 자료 출력용 — 시선 광학두께 합, 층·태양비의 알파 가중 합성
  float tauAcc = 0.0, layerAcc = 0.0, sunAcc = 0.0;

  for (int L = 0; L < 3; L++){
    float hBase  = L == 0 ? uLayerAltKm.z : (L == 1 ? uLayerAltKm.y : uLayerAltKm.x);
    // 구름 고도에서 본 태양. 지평선이 dip 만큼 내려가므로 관측자에게
    // 진 해도 구름에는 아직 떠 있습니다 — 저층 2km 는 1.44도, 중층 6km 는
    // 2.49도. beamAtAltitude 가 이미 같은 보정을 씁니다.
    float dipDeg = degrees(acos(SLAB_R_EARTH / (SLAB_R_EARTH + hBase)));
    float sunElevC = radians(uSunAltDeg + dipDeg);
    float sinSunC = sin(sunElevC), cosSunC = cos(sunElevC);
    // 구름 국소좌표(수평 xy · 위 z)에서 본 태양 방향.
    //
    // ⚠ 예전 sunLightDir 은 세로 성분에 **sinE(시선 고도)** 를 넣고 있었습니다.
    // 태양의 높이 자리에 카메라의 높이가 들어간 셈이라, 위를 보면 태양이
    // 머리 위로 올라오고 지평선을 보면 옆으로 눕습니다. 조명이 시선을
    // 따라다니면 안 됩니다(40절).
    vec3 sunDirLocal = normalize(vec3(sunXZ * cosSunC, sinSunC));
    float hThick = L == 0 ? 0.6 : (L == 1 ? 1.0 : 1.6); // 층의 수직 두께 (km)
    int nSteps   = L == 0 ? 1 : (L == 1 ? 2 : 3);       // 체적 샘플링 스텝 수
    // 주의: 스텝마다 h 가 달라 slab_sphereIntersect 를 다시 풀므로, 세 스텝은
    // 같은 구름의 위아래가 아니라 **지상 위치가 다른 세 겹**입니다. 틈이
    // 겹칠 확률이 p^3 으로 줄어 대비가 사라집니다. 얼마나 먹는지 재려고
    // 스텝 수를 밖에서 누를 수 있게 했습니다.
    nSteps = int(min(float(nSteps), uVolSteps));
`;
