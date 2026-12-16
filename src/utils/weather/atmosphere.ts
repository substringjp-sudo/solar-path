/**
 * atmosphere.ts
 *
 * 하늘 · 태양 · 구름의 색을 하나의 물리 모델에서 일관되게 계산합니다.
 *
 * Why: 기존 3D는 하늘을 회귀 근사(getApproximatedSkyColor)로, 태양을 별도 halo 원판으로,
 * 구름을 단색으로 칠했습니다. 세 가지가 서로 다른 근거로 계산되니 색이 따로 놀고 과포화됐습니다.
 * 여기서는 셋 다 같은 대기 상태(광학 두께 · 습도 · 미세먼지)에서 유도합니다.
 *
 * 구성
 *  1) 대기 파라미터: 가시거리/습도/PM 농도 → Mie 혼탁도(β)와 Ångström 지수
 *  2) 하늘: 단일산란 + 다중산란 근사 (Rayleigh λ⁻⁴ + Mie HG 위상함수 + 오존 Chappuis)
 *  3) 태양: 같은 광학 두께로 감쇠한 직달광 (sunsetPhysics.directBeamRGB 재사용)
 *  4) 구름: 광학 두께 τ 기반 2-stream 근사 — 얇으면 투과·전방산란으로 빛나고,
 *     두꺼우면 다중산란이 포화되어 윗면은 희고 아랫면은 회색으로 어두워짐
 *
 * TS 구현과 GLSL 구현이 **같은 상수**를 공유하도록, 상수를 TS에서 정의하고
 * GLSL 문자열에 주입합니다. 두 구현이 갈라지는 것을 구조적으로 막습니다.
 */
import { type RGB } from './sunsetPhysics';
import { EARTH_RADIUS_KM_GLSL } from '../earth';
import { getTuning } from './skyTuning';
import { CLOUD_G, GROUND_DARKEN, GROUND_FADE_DEG, LAMBDA_RGB, MIE_G, MIE_GAIN, MS_OZONE_TWILIGHT_FRACTION, NIGHT_SKY, OZONE_TAU, OZONE_TWILIGHT_MAX, RAYLEIGH_GAIN, SCATTER_HEIGHT_HORIZON, SKY_EXPOSURE, TAU_R_550, TAU_R_EXP, TRANSMITTANCE_MIN_SUN_ALT, TWILIGHT_END_DEG, TWILIGHT_WARM_MIX } from './atmosphereParams';
import { skyRadiance } from './atmosphereSky';
import { SCALE_HEIGHT_KM } from './atmosphereParams';
import { AERIAL_STRENGTH, CLOUD_DIM_DESAT, CLOUD_DIM_FLOOR, TWILIGHT_TINT_HORIZON, TWILIGHT_TINT_ZENITH } from './atmosphereLight';
export * from './atmosphereParams';
export * from './atmosphereSky';
export * from './atmosphereLight';

// ── 5) GLSL — 위 TS 구현과 같은 상수를 주입해 생성 ─────────────────────────

const f = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

/**
 * 하늘/구름 셰이더가 공유하는 GLSL 함수 모음.
 * 상수는 위 TS 정의에서 주입되므로 두 구현이 갈라지지 않습니다.
 */
export const WB_SUN_MIN_DEG = -12;
export const WB_STEP_DEG = 3;
/** §89 광원 이득표(r,g,b) — 태양 −12°~30°. `verify-white-balance.js` 가 다시 뽑아 견줍니다. */
export const WB_GAINS: ReadonlyArray<readonly [number, number, number]> = [[1.2818, 0.9696, 0.4718], [1.575, 0.8872, 0.4238], [1.5626, 0.8899, 0.4336], [1.4682, 0.9026, 0.5858], [1.0897, 0.9627, 1.1052], [1.1221, 0.9647, 0.9902], [1.0895, 0.9772, 0.9622], [1.0631, 0.9852, 0.9611], [1.0456, 0.9899, 0.9658], [1.0332, 0.9929, 0.9721], [1.0236, 0.9951, 0.9787], [1.016, 0.9968, 0.9848], [1.0098, 0.9981, 0.9904], [1.0045, 0.9991, 0.9954], [1, 1, 1]] as const;
const WB_LAST = WB_GAINS.length - 1;
const WB_GLSL_ROWS = WB_GAINS.map((g, i) =>
  `if (i == ${i}) return vec3(${g.map(v => v.toFixed(4)).join(', ')});`).join('\n  ') + '\n  return vec3(1.0);';

export const ATMOSPHERE_GLSL = `
const vec3  LAMBDA      = vec3(${f(LAMBDA_RGB[0])}, ${f(LAMBDA_RGB[1])}, ${f(LAMBDA_RGB[2])});
const float TAU_R_550   = ${f(TAU_R_550)};
const float TAU_R_EXP   = ${f(TAU_R_EXP)};
const vec3  OZONE_TAU   = vec3(${f(OZONE_TAU[0])}, ${f(OZONE_TAU[1])}, ${f(OZONE_TAU[2])});
const float MIE_G       = ${f(MIE_G)};
const float CLOUD_G     = ${f(CLOUD_G)};
const float RAY_GAIN    = ${f(RAYLEIGH_GAIN)};
const float MIE_GAIN    = ${f(MIE_GAIN)};
uniform float MS_GAIN;
const float TW_WARM_MIX = ${f(TWILIGHT_WARM_MIX)};
uniform float SKY_EXPOSURE;
const float TWILIGHT_END= ${f(TWILIGHT_END_DEG)};
const vec3  NIGHT_SKY   = vec3(${f(NIGHT_SKY.r)}, ${f(NIGHT_SKY.g)}, ${f(NIGHT_SKY.b)});
uniform float CLOUD_DIM_DESAT;
uniform float CLOUD_DIM_FLOOR;
uniform float MS_AM_CAP;
uniform float MS_AZIM_WASH;
uniform float MS_AM_FRAC;
const float SH_HORIZON  = ${f(SCATTER_HEIGHT_HORIZON)};
uniform float SH_ZENITH;
uniform float SH_KNEE;
const float T_MIN_SUNALT= ${f(TRANSMITTANCE_MIN_SUN_ALT)};
const float TW_TINT_H   = ${f(TWILIGHT_TINT_HORIZON)};
const float TW_TINT_Z   = ${f(TWILIGHT_TINT_ZENITH)};
uniform float TW_TINT;
const float SCALE_H_KM  = ${f(SCALE_HEIGHT_KM)};
uniform float TW_SCALE_H;
uniform float TW_MS_SCALE;
const float AERIAL_STR  = ${f(AERIAL_STRENGTH)};
uniform float OZ_TW_GAIN;
const float OZ_TW_MAX   = ${f(OZONE_TWILIGHT_MAX)};
const float OZ_TW_MSFRAC= ${f(MS_OZONE_TWILIGHT_FRACTION)};
uniform float DISP_EXPO;
uniform float ADAPT_MAX;
uniform float ADAPT_HI;
uniform float ADAPT_LO;
uniform float ADAPT_ROD;   // §95 간상체 암순응 배율
uniform float ROD_DESAT;   // §95 밤의 색 빠짐
uniform float DISP_SAT;
uniform float DISP_CONTR;
uniform float DISP_BLUE;
uniform float DISP_WB;   // §89 카메라 화이트밸런스 정도
uniform float DISP_BLUE_CAP;
uniform float AIR_WASH;
uniform float TONEMAP;
const vec3  GROUND_DARK = vec3(${f(GROUND_DARKEN.r)}, ${f(GROUND_DARKEN.g)}, ${f(GROUND_DARKEN.b)});
const float GROUND_FADE = ${f(GROUND_FADE_DEG)};
const float PI_         = 3.14159265359;

// Kasten-Young 대기 질량 — 지평선으로 갈수록 대기가 두꺼워지는 정도
float atm_airMass(float altDeg) {
  float h = max(altDeg, -1.5);
  if (h >= 89.0) return 1.0;
  return 1.0 / (sin(radians(h)) + 0.50572 * pow(6.07995 + h, -1.6364));
}

// 지구 그림자 높이 (km) — 태양 복각 δ에서 아직 햇빛이 닿는 최저 고도.
// TS의 earthShadowHeightKm과 같은 식이어야 합니다.
float atm_earthShadowHeightKm(float depressionDeg) {
  return ${EARTH_RADIUS_KM_GLSL} * (1.0 / cos(radians(max(0.0, depressionDeg))) - 1.0);
}

// 아직 햇빛을 받는 산란 대기 비율. 지평선 아래 어두워짐을 전부 담당합니다.
// TS의 earthShadowLit과 같은 식이어야 합니다.
float atm_earthShadowLit(float sunAltDeg) {
  if (sunAltDeg >= 0.0) return 1.0;
  if (sunAltDeg <= TWILIGHT_END) return 0.0;
  return exp(-atm_earthShadowHeightKm(-sunAltDeg) / TW_SCALE_H);
}

// 다중산란 성분용 — 훨씬 완만합니다. TS의 earthShadowLitMS와 같은 식.
float atm_earthShadowLitMS(float sunAltDeg) {
  if (sunAltDeg >= 0.0) return 1.0;
  if (sunAltDeg <= TWILIGHT_END) return 0.0;
  return exp(-atm_earthShadowHeightKm(-sunAltDeg) / TW_MS_SCALE);
}

float atm_rayleighPhase(float cosG) {
  return (3.0 / (16.0 * PI_)) * (1.0 + cosG * cosG);
}

float atm_hgPhase(float cosG, float g) {
  float gg = g * g;
  float d = 1.0 + gg - 2.0 * g * cosG;
  return (1.0 - gg) / (4.0 * PI_ * pow(max(1e-4, d), 1.5));
}

vec3 atm_tauRayleigh(float elevScale) {
  return TAU_R_550 * pow(vec3(550.0) / LAMBDA, vec3(TAU_R_EXP)) * elevScale;
}

vec3 atm_tauMie(float beta, float angstrom, float elevScale) {
  return beta * pow(vec3(550.0) / LAMBDA, vec3(angstrom)) * elevScale;
}

// x = 단일산란용 경로, y = 다중산란용 경로 (TS ozoneAirMass와 같아야 합니다)
vec2 atm_ozoneAirMass(float altDeg, float trueSunAlt) {
  float s = sin(radians(altDeg));
  float rO = 22.0 / ${EARTH_RADIUS_KM_GLSL};
  float base = (1.0 + rO) / sqrt(max(0.001, s * s + 2.0 * rO));
  // 박명에는 오존층을 접선 방향으로 길게 통과 → 주황이 걷히고 파랑이 남음
  float tw = trueSunAlt < 0.0 ? 1.0 + min(OZ_TW_MAX, -trueSunAlt * OZ_TW_GAIN) : 1.0;
  return vec2(base * tw, base * (1.0 + (tw - 1.0) * OZ_TW_MSFRAC));
}

/**
 * **두꺼운 시선 경로에서 색이 씻기는 것** — 단일산란 근사의 보정입니다.
 *
 * 우리 식은 airlight 를 "한 번 산란된 햇빛"으로 칩니다. 그래서 광로가
 * 길어져도 색은 태양 투과색 그대로 짙게 남습니다. 실제로는 광로가 길수록
 * 광자가 **여러 번** 산란되고, 산란마다 파장이 섞여 emergent radiance 가
 * 중성 쪽으로 끌려갑니다. 지평선 근처 하늘이 늘 뿌연 이유입니다.
 *
 * 실제 하늘 사진 9장에서 **예외 없이** 아래쪽 채도가 위쪽보다 낮았는데
 * (0.25~0.97배), 우리 노을은 1.36배로 **거꾸로** 였습니다 (계획 20절).
 *
 * 휘도는 그대로 두고 색만 중성으로 끕니다 — vec3(luma) 로 섞으면 휘도가
 * 정확히 보존되므로, 애써 맞춰 둔 박명 밝기 곡선을 건드리지 않습니다.
 *
 * K = 0.35 는 모양만 정합니다: 맑은 날 천정(τ≈0.1)에서 3%, 지평선(τ≈5)에서
 * 83% 가 되도록. 세기는 AIR_WASH 로 조절합니다.
 */
vec3 atm_pathWash(vec3 col, vec3 tauView) {
  vec3 LW = vec3(0.2126, 0.7152, 0.0722);
  float tau = dot(LW, tauView);
  float wash = (1.0 - exp(-tau * 0.35)) * AIR_WASH;
  return mix(col, vec3(dot(LW, col)), wash);
}

/**
 * 시선 방향의 하늘 복사휘도.
 * viewElevDeg: 시선 고도, cosGamma: 시선·태양 코사인, sunAltDeg: 태양 고도
 *
 * singleLit: **해에서 곧장 와 한 번 산란된 몫**(단일산란) 가운데 햇빛을 받는 공기의 몫(채널별 0~1).
 * 하늘은 늘 1 입니다(아래 atm_skyRadiance). 지형 공기원근만 1 보다 작게 넣습니다 — 해가 능선 뒤로
 * 넘어가면 눈과 그 능선 사이의 공기가 통째로 **산 그림자** 안에 들어, 해 둘레를 밝히는 앞방향 산란을
 * 못 받습니다(TerrainField 의 hazeLitWeight). 여러 번 산란된 몫(multi)은 하늘 전체에서 오므로 그대로 둡니다.
 */
vec3 atm_skyRadianceLit(
  float viewElevDeg, float cosGamma, float sunAltDeg,
  float beta, float angstrom, float elevScale, float ozoneDU, vec3 singleLit
) {
  float mView = atm_airMass(max(viewElevDeg, -0.8));
  // 지평선 아래에서는 상층 대기가 조명되므로 색은 하한에서 고정
  float sunAltForT = max(sunAltDeg, T_MIN_SUNALT);
  // 시선 고도가 높을수록 산란점이 높아 → 햇빛이 통과하는 대기가 얇아짐 (박명 아치)
  float hFrac = mix(SH_HORIZON, SH_ZENITH, smoothstep(0.0, SH_KNEE, viewElevDeg));
  float mSun   = atm_airMass(sunAltForT) * exp(-hFrac);
  float mSunMS = min(mSun, max(MS_AM_CAP, mSun * MS_AM_FRAC));
  // 박명 조명이 지나는 공기의 얇기 — 오존층(22km)은 그림자 위에 남습니다.
  // TS skyRadiance의 litAirFrac과 같은 식이어야 합니다.
  float litAirFrac = sunAltDeg >= 0.0
    ? 1.0
    : exp(-atm_earthShadowHeightKm(-sunAltDeg) / SCALE_H_KM);

  vec3 tR = atm_tauRayleigh(elevScale);
  vec3 tM = atm_tauMie(beta, angstrom, elevScale);
  vec2 ozAM = atm_ozoneAirMass(max(sunAltForT, 0.5), sunAltDeg);
  // 시선 방향 오존 경로 — 지평선에서 배수 10을 넘습니다. TS와 같은 식.
  float ozAMView = max(0.0,
    atm_ozoneAirMass(viewElevDeg, 0.0).x - atm_ozoneAirMass(90.0, 0.0).x);
  float ozScale = ozoneDU / 300.0;

  float pR = atm_rayleighPhase(cosGamma) * RAY_GAIN;
  float pM = atm_hgPhase(cosGamma, MIE_G) * MIE_GAIN;

  // 태양이 지평선 아래면 하층 대기가 지구 그림자에 들어감
  float sunLit   = atm_earthShadowLit(sunAltDeg);
  float sunLitMS = atm_earthShadowLitMS(sunAltDeg);

  vec3 tauZenith = tR + tM;
  vec3 ozone   = OZONE_TAU * ozScale * ozAM.x;
  vec3 ozoneMS = OZONE_TAU * ozScale * ozAM.y;

  // 조명 투과율 — 색은 얇은 공기 경로에서, 밝기는 옛 경로에서.
  // 둘을 그냥 곱하면 고도를 두 번 세어 해가 진 뒤 오히려 밝아집니다.
  // TS skyRadiance의 normS/normMS와 같은 식이어야 합니다.
  vec3 tSunThin   = exp(-tauZenith * mSun   * litAirFrac - ozone);
  vec3 tSunThick  = exp(-tauZenith * mSun   - ozone);
  vec3 tSunMsThin = exp(-tauZenith * mSunMS * litAirFrac - ozoneMS);
  vec3 tSunMsThick= exp(-tauZenith * mSunMS - ozoneMS);
  vec3 LUM_W = vec3(0.2126, 0.7152, 0.0722);
  vec3 tSun     = tSunThin   * (dot(LUM_W, tSunThick)  / max(1e-12, dot(LUM_W, tSunThin)));
  vec3 tSunMSCold = tSunMsThin * (dot(LUM_W, tSunMsThick)/ max(1e-12, dot(LUM_W, tSunMsThin)));
  // 박명 지평선(태양 방향)의 잔광. TS skyRadiance의 twilightWarmMix/tSunMSWarm
  // 과 같은 식이어야 합니다 — 근거는 그쪽 주석 참고.
  float twilightWarmMix =
    clamp(-sunAltDeg - 1.0, 0.0, 5.0) / 5.0 *
    clamp(1.0 - viewElevDeg / 12.0, 0.0, 1.0) * TW_WARM_MIX;
  vec3 tSunMSWarm = tSunThick * (dot(LUM_W, tSunMsThick) / max(1e-12, dot(LUM_W, tSunThick)));
  vec3 tSunMS = mix(tSunMSCold, tSunMSWarm, twilightWarmMix);

  // 방위각 감쇠 — 다중산란은 산란을 거듭할수록 태양 방향의 기억을 잃습니다.
  // 태양에서 멀어질수록 그 색이 중성으로 돌아가야, 노을이 반대편 지평선까지
  // 번지지 않습니다. 휘도는 보존합니다.
  // TS skyRadiance 와 같은 식이어야 합니다.
  {
    float away = 0.5 * (1.0 - cosGamma);            // 0 태양쪽 ~ 1 반대편
    tSunMS = mix(tSunMS, vec3(dot(LUM_W, tSunMS)), away * MS_AZIM_WASH);
  }

  // 시선 경로 — 산란(공기+에어로졸)과 흡수(오존)를 나눕니다.
  vec3 tauViewScat = tauZenith * mView;
  vec3 tauViewAbs  = OZONE_TAU * ozScale * ozAMView;
  vec3 scatterFrac = 1.0 - exp(-(tauViewScat + tauViewAbs));
  // 단일산란 알베도 — 두꺼운 대기의 airlight는 τ가 아니라 여기에 수렴합니다.
  vec3 w0 = tauViewScat / max(vec3(1e-6), tauViewScat + tauViewAbs);

  vec3 rW = (tR * mView) / max(vec3(1e-6), tauViewScat);
  vec3 mW = 1.0 - rW;

  vec3 single = tSun   * (pR * rW + pM * mW) * w0 * scatterFrac;
  vec3 multi  = tSunMS * w0 * scatterFrac * MS_GAIN * (1.0 / (4.0 * PI_));

  // 지구 그림자를 두 성분에 다르게 적용 — TS skyRadiance와 같아야 합니다.
  vec3 col = (single * singleLit * sunLit + multi * sunLitMS) * SKY_EXPOSURE;

  // 두꺼운 시선 경로에서 색이 씻깁니다 — TS skyRadiance 와 같은 식이어야 합니다.
  col = atm_pathWash(col, tauViewScat + tauViewAbs);

  // 지평선 아래는 지면 쪽 — 어둡고 채도 낮게 깔아 형광 벽이 되지 않게 합니다.
  float below = smoothstep(0.0, -GROUND_FADE, viewElevDeg);
  col *= mix(vec3(1.0), GROUND_DARK, below);

  return max(NIGHT_SKY, col);
}

/** 하늘 — 단일산란을 다 받습니다. TS skyRadiance 와 같은 식입니다. */
vec3 atm_skyRadiance(
  float viewElevDeg, float cosGamma, float sunAltDeg,
  float beta, float angstrom, float elevScale, float ozoneDU
) {
  return atm_skyRadianceLit(viewElevDeg, cosGamma, sunAltDeg,
    beta, angstrom, elevScale, ozoneDU, vec3(1.0));
}

/**
 * 구름 2-stream 반사/투과. 보존 산란이므로 색이 아니라 밝기만 갈립니다.
 * x = R(반사율), y = T(투과율)
 */
vec2 atm_cloudRT(float tau) {
  float tauEff = tau * (1.0 - CLOUD_G);
  return vec2(tauEff / (tauEff + 2.0), 2.0 / (tauEff + 2.0));
}

/** 얇은 구름의 역광 실버라이닝 */
float atm_cloudSilver(float tau, float cosView) {
  float direct = exp(-tau);
  float forward = atm_hgPhase(cosView, CLOUD_G) * 4.0 * PI_;
  return direct * clamp(forward * 0.25, 0.0, 1.0);
}

/**
 * 그늘진 구름의 황혼 환경광 합성 (docs/CLOUD_PHYSICS.md §5, docs/TWILIGHT.md §5-C).
 * 차폐도가 클수록 지평선 붉은빛(R,G)과 천공 푸른빛(B)을 받아 자주색을 띱니다.
 */
/**
 * 구름층 아래로 들어간 하늘빛 (TS의 applyCloudDimming과 같은 식).
 * 상수는 TS에서 주입되므로 두 구현이 어긋날 수 없습니다.
 */
vec3 atm_cloudDim(vec3 c, float diffuseFactor) {
  float blocked = clamp(1.0 - diffuseFactor, 0.0, 1.0);
  float grey = dot(c, vec3(0.2126, 0.7152, 0.0722));
  vec3 d = mix(c, vec3(grey), blocked * CLOUD_DIM_DESAT);
  return d * mix(1.0, CLOUD_DIM_FLOOR, blocked);
}

vec3 atm_twilightTint(vec3 shadowBase, vec3 horizonGlow, vec3 zenithSky, float T, float sunAltDeg) {
  // **황혼에만** 작동해야 합니다.
  //
  // 이 항은 해가 진 뒤 그늘진 구름이 검게 죽지 않고 지평선 노을빛과 천공
  // 푸른빛을 함께 받는 현상을 만듭니다. 그런데 고도 게이트가 없으면 한낮에도
  // 걸립니다. 태양 45°에서 horizonGlow는 (25.2, 19.1, 12.3) — 태양 옆 5°의
  // 눈부신 연무라, 그 색이 그늘 면의 72%를 덮어써서 한낮 구름이 노랗게 탔습니다.
  //
  // 두 광원의 RGB 전체를 더합니다. 예전에는 지평선빛의 R·G와 천공빛의 B만
  // 채널별 가중치로 뽑아 섞었는데, 그 가중치(0.28/0.15/0.45)가 녹색을 눌러
  // **없는 자홍색을 만들어 냈습니다**. 색은 광원이 정하고 상수는 세기만 정합니다.
  float twilight = 1.0 - smoothstep(-2.0, 8.0, sunAltDeg);
  float influence = clamp(1.0 - T, 0.0, 1.0) * twilight * TW_TINT;
  if (influence <= 0.0) return shadowBase;
  vec3 target = horizonGlow * TW_TINT_H + zenithSky * TW_TINT_Z;
  return mix(shadowBase, target, influence);
}

/**
 * 원경 대기 투시 — 관측자와 구름 사이 대기의 투과율.
 * 멀리 있는 구름일수록 하늘색에 잠겨 실루엣만 남습니다.
 */
vec3 atm_aerialTransmittance(
  float distanceKm, float targetAltKm,
  float beta, float angstrom, float elevScale
) {
  vec3 tau = atm_tauRayleigh(elevScale) + atm_tauMie(beta, angstrom, elevScale);
  float h = max(0.01, targetAltKm);
  float avgDensity = (SCALE_H_KM / h) * (1.0 - exp(-h / SCALE_H_KM));
  float pathScale = (distanceKm / SCALE_H_KM) * avgDensity * AERIAL_STR;
  return exp(-tau * pathScale);
}

// linear → sRGB
vec3 atm_toSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

/**
 * ACES 필름 톤매핑 (Narkowicz 2015 근사).
 * 1-exp(-x) 대비 하이라이트 롤오프가 완만해 밝은 하늘에도 색이 남습니다.
 */
vec3 atm_tonemapACES(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

/**
 * **AgX 톤매핑** (Blender 4.0 / three.js r160+ 가 ACES 를 대신해 쓰는 것).
 *
 * 왜 바꾸는가 — ACES 는 밝고 채도 높은 색의 **색상을 밉니다**(빨강→주황,
 * 파랑→보라). 노을은 정확히 "밝고 채도 높은 빨강·주황"이라 그 약점을
 * 정면으로 맞습니다. Blender 가 4.0 에서 ACES 를 버린 이유가 그것입니다.
 *
 * 그리고 실측하면 어깨에서 **계조가 통째로 사라집니다.** 태양 10도·이격
 * 15도에서 고도 1~12도의 선형 휘도는 3.39 → 2.44 로 1.4배 차이인데,
 * ACES 를 지나면 0.93 → 0.88 로 거의 같아집니다. 채도도 0.06~0.08 —
 * 사용자 화면의 "회백색으로 뭉갠 지평선"이 이것입니다.
 *
 * AgX 는 로그 공간에서 훨씬 긴 구간(-12.5 ~ +4.0 EV)을 편 뒤 시그모이드를
 * 걸어, 밝은 쪽에서도 계조와 색상이 남습니다. 대신 중간 채도가 낮아지므로
 * 뒤의 채도 복원(DISP_SAT)이 그만큼 더 일합니다.
 *
 * 행렬은 Benjamin Wrensch 의 최소 구현(선형 sRGB 직접)입니다.
 */
// ⚠ 이 행렬은 **중성색을 보존해야** 합니다 — 행 합이 1 이어야 (1,1,1) 이
// (1,1,1) 로 갑니다. 처음에 다른 변종의 값을 적었다가 행 합이 1.106 / 0.845
// 가 되어, 아무리 밝아도 흰색이 **0.68 에서 천장**을 쳤습니다. 태양 원반이
// 회색이 되고 블룸이 아예 안 걸렸습니다(verify-bloom 포화 0%).
// 아래는 Benjamin Wrensch 의 표준값이고 두 행렬 모두 행 합이 1.0000 입니다.
const mat3 AGX_IN = mat3(
  0.842479062253094,  0.0423282422610123, 0.0423756549057051,
  0.0784335999999992, 0.878468636469772,  0.0784336,
  0.0792237451477643, 0.0791661274605434, 0.879142973793104
);
const mat3 AGX_OUT = mat3(
   1.19687900512017,   -0.0528968517574562, -0.0529716355144438,
  -0.0980208811401368,  1.15190312990417,   -0.0980434501171241,
  -0.0990297440797205, -0.0989611768448433,  1.15107367264116
);
const float AGX_MIN_EV = -12.47393;
const float AGX_MAX_EV = 4.026069;

vec3 atm_agxContrast(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return 15.5 * x4 * x2
       - 40.14 * x4 * x
       + 31.96 * x4
       - 6.868 * x2 * x
       + 0.4298 * x2
       + 0.1191 * x
       - 0.00232;
}

vec3 atm_tonemapAgX(vec3 x) {
  vec3 c = AGX_IN * max(x, vec3(0.0));
  c = clamp(log2(max(c, vec3(1e-10))), AGX_MIN_EV, AGX_MAX_EV);
  c = (c - AGX_MIN_EV) / (AGX_MAX_EV - AGX_MIN_EV);
  c = atm_agxContrast(c);
  c = AGX_OUT * c;
  // AgX 는 2.2 감마가 실린 표시 공간으로 나옵니다. 뒤에 sRGB OETF 가
  // 한 번 더 걸리므로 여기서 선형으로 되돌립니다.
  return clamp(pow(max(c, vec3(0.0)), vec3(2.2)), 0.0, 1.0);
}

/**
 * **카메라 화이트밸런스** (§89) — 광원 색을 DISP_WB 만큼 지웁니다.
 *
 * 표는 태양 −12°~30°, 3° 간격. 광원 = 수평면에 내리는 직달 + 하늘 반구,
 * 휘도 보존 이득, 태양 30° 기준(그 위는 1). 값은 WB_GAINS(아래 TS)와 같고
 * verify-white-balance.js 가 대기 모형에서 다시 뽑아 어긋나면 깨집니다.
 */
vec3 atm_wbTable(int i) {
  ${WB_GLSL_ROWS}
}
vec3 atm_whiteBalance(float sunAltDeg) {
  if (DISP_WB <= 0.0) return vec3(1.0);
  float x = clamp((sunAltDeg + 12.0) / 3.0, 0.0, ${WB_LAST}.0);
  int i0 = int(floor(x));
  int i1 = i0 + 1 > ${WB_LAST} ? ${WB_LAST} : i0 + 1;
  vec3 g = mix(atm_wbTable(i0), atm_wbTable(i1), x - float(i0));
  // ⚠ 표는 **박명까지**입니다. 밤의 광원은 달·도시광이지 하늘이 아니므로 −12° 에서
  //   −18°(천문박명 끝)까지 보정을 걷습니다. 처음엔 −12° 값을 밤까지 끌고 가서
  //   청정한 밤하늘의 파랑까지 걷었습니다(verify-device-repro R/B 0.83, 기준 < 0.55).
  float k = DISP_WB * smoothstep(-18.0, -12.0, sunAltDeg);
  return pow(g, vec3(k));
}

/** 태양이 낮아질수록 노출을 올립니다 (눈의 순응) */
float atm_adaptation(float sunAltDeg) {
  // §95 — 원추체 순응(위) 다음 간상체 암순응이 해 −12° → −18° 에 들어옵니다.
  float rod = 1.0 - smoothstep(-18.0, -12.0, sunAltDeg);
  return (1.0 + (ADAPT_MAX - 1.0) * smoothstep(ADAPT_HI, ADAPT_LO, sunAltDeg))
    * mix(1.0, ADAPT_ROD, rod);
}

/**
 * **밤의 색 빠짐** (§95) — 간상체는 색을 못 보고 507nm 근처에 가장 예민합니다(푸르키녜).
 * 달빛·도시광 밤에는 색이 흐려지고 약간 푸르스름해집니다. 휘도는 그대로 두고 색만
 * 그쪽으로 옮깁니다. 간상체 암순응과 같은 구간(해 −12° → −18°)에서 들어옵니다.
 */
vec3 atm_rodVision(vec3 c, float sunAltDeg) {
  float k = ROD_DESAT * (1.0 - smoothstep(-18.0, -12.0, sunAltDeg));
  if (k <= 0.0) return c;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // 휘도 1 로 맞춘 푸르스름한 회색 (0.88, 0.98, 1.20) / 0.9748
  vec3 rodCol = l * vec3(0.9028, 1.0053, 1.2310);
  return mix(c, rodCol, k);
}

// ── 화면 채도는 물리 색의 채도 아래로 내려가지 않습니다 (2026-10-02) ───────────────
//
// 톤매핑은 밝을수록 색을 흰색으로 데려갑니다(AgX 의 하이라이트 탈색). 그 결과 해 둘레가 넓고 하얀
// 덩어리가 됐습니다. 해가 화면에 찍힌 사진 6장(EXIF 화각으로 화소마다 해와의 각을 냄,
// tools/photo-ref/measure-sun-angle.js)과 견주면 — 노을 해 곁(3–8°) 채도: 물리(감마) 0.55 · 사진 0.43·0.34
// · 화면 0.26, 맑은 낮 해 곁: 물리 0.18 · 사진 0.29 · 화면 0.03. 물리값의 각도 모양은 사진과 같았고
// (verify-sun-angle-sat), 탈색은 표시 단계에서 생겼습니다.
//
// 그래서 **바닥**을 둡니다: 표시 채도가 그 화소 물리 색(밝기를 뺀 색도, 감마 2.2)의 채도보다 낮으면, 가장 밝은
// 채널은 그대로 두고 물리 색도 쪽으로 섞습니다 — 옅어진 만큼(1 − 표시/물리) 섞습니다. 새 조정 상수는 없고,
// 더 진한 쪽(AgX·DISP_SAT 이 이미 올린 중간 밝기)은 그대로입니다.
// ⚠ 처음 두 판:
//   1. "같은 색을 중간 밝기(0.18)로 톤매핑했을 때의 채도" 까지 — AgX 가 중간 밝기의 주황을 물리값(0.35)보다
//      훨씬 진하게(0.9) 만들어 해에서 14–20° 에 형광 주황 고리가 생겼습니다.
//   2. 휘도를 지키며 채도만 — 해 곁은 톤매핑 뒤 휘도가 거의 1 이라 더할 자리가 없어(화면 범위) 노을 해 곁이
//      0.30 그대로였습니다. 사진의 해 곁 노을은 밝은 **주황**입니다 — 가장 밝은 채널을 지키면 휘도가 조금
//      내려가며 색이 섭니다.
// ⚠ **꺼 두었습니다(2026-10-02).** 하늘·구름에만 걸면 해 근처에서 같은 빛을 다른 길로 그리는 것들과 어긋납니다
//   — 지형·물은 atm_display_ground(눈 순응 배수·다른 곡선), 해 원반은 따로. 전체 판정에서 셋이 새로 걸렸습니다:
//   verify-haze(해 쪽 먼 산이 뒤 하늘색과 어긋남 0.27 > 0.05), verify-glitter(해 곁 물이 제가 비추는 하늘보다
//   1.12배 밝음), verify-bloom(센 블룸에서도 하얗게 안 탐). 지면 경로에도 걸어 보니 산 어긋남 0.198 · 윤슬 띠
//   폭 측정이 무너졌습니다. 하늘·지면·물의 표시 경로를 하나로 묶은 뒤에 켜야 합니다. 그때까지 해 각도별
//   채도는 verify-sun-angle-sat 의 노을 항목(0.58배 > 0.5)이 알려진 차이로 남깁니다.
// D4: 상수 → 유니폼(기본 0 = 꺼짐, 동작 동일). 지면 · 물(atm_display_ground)에도 같은 바닥을 걸 수 있게 함.
uniform float DISP_CHROMA_FLOOR;
vec3 atm_chromaFloor(vec3 hdr, vec3 c) {
  vec3 LW = vec3(0.2126, 0.7152, 0.0722);
  vec3 nS = max(hdr, vec3(0.0)) / max(1e-6, max(hdr.r, max(hdr.g, hdr.b)));
  vec3 gS = pow(nS, vec3(1.0 / 2.2));
  float sScene = 1.0 - min(gS.r, min(gS.g, gS.b));
  vec3 gN = pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
  float mxN = max(gN.r, max(gN.g, gN.b));
  float sNow = (mxN - min(gN.r, min(gN.g, gN.b))) / max(1e-4, mxN);
  // 밝은 곳에서만 — 하이라이트 탈색이 문제였습니다. 물리 휘도가 중간 회색(0.18)부터 한 단(0.36)에 걸쳐
  // 켜집니다. 어두운 박명·밤은 손대지 않습니다(처음에 전 구간에 걸었더니 박명 지평선의 어두운 주황까지 진해져
  // verify-photo-match 의 박명 세로 채도비가 1.007 → 1.068 로 나빠졌습니다).
  float wHi = clamp((dot(hdr, LW) - 0.18) / 0.18, 0.0, 1.0);
  if (sScene > sNow && wHi > 0.0) {
    float M = max(c.r, max(c.g, c.b));
    c = mix(c, nS * M, wHi * (1.0 - sNow / max(1e-4, sScene)));
  }
  return c;
}

/**
 * 물리 복사휘도 → 화면 색. 순응 노출 → ACES → 채도 복원 → 대비 순서입니다.
 * 채도를 톤매핑 뒤에 거는 것이 핵심입니다(압축으로 깎인 색을 되살림).
 *
 * chromaFloor: 밝은 곳의 채도 바닥(atm_chromaFloor). 하늘·구름은 켜고(atm_display), 태양 원반은 끕니다.
 */
/**
 * 표시 경로의 **공유 톤 단계**(display-path-design.md D2): 노출이 곱해진 HDR → 톤맵 → 채도 복원.
 * 하늘(atm_displayCore)과 지면·수면(atm_display_ground)이 같은 함수를 부른다 — 톤 곡선 · 채도 계수가 갈라질 자리를 없앰.
 * 이 뒤(대비 곡선 · 파랑 보정 · 바닥 · 간상체)는 아직 두 길이 다르다(D2 남은 일).
 */
// 컴포저(볼륨 하늘)의 톤맵 = three ACESFilmic(Hill 근사 + 입출력 행렬 + 입력 ÷0.6). 위 atm_tonemapACES(Narkowicz)와 곡선 · 채도가 다르다
// (tools/audit/aces-compare.js). DISP_TONE_COMPOSER>0 이면 지면이 컴포저와 **같은 곡선**을 쓴다. 중간 회색 등가 배율 ≈0.83 이라 입력에 ×1.2 를 곱해
// 중간 밝기는 옛 Narkowicz 와 맞추고 모양(어깨 · 어두운 쪽 · 노을 채도)만 컴포저와 같아지게 한다.
uniform float DISP_TONE_COMPOSER;
vec3 atm_tonemapACESComposer(vec3 color) {
  const mat3 IN_M = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 OUT_M = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  color = IN_M * (color * 1.2 / 0.6);
  color = (color * (color + 0.0245786) - 0.000090537) / (color * (0.983729 * color + 0.4329510) + 0.238081);
  return clamp(OUT_M * color, 0.0, 1.0);
}
// D4 채도 보존형 톤(기본 0): 톤맵이 밝은 곳에서 색을 흰색으로 데려가는(하이라이트 탈색) 만큼을 되돌린다 — 톤맵된 **휘도는 그대로**,
// 색도(RGB 비율)는 입력 그대로인 색 cP = hdr × (Y_out / Y_in) 를 강도 DISP_TONE_CHROMA(0~1)로 섞는다. 입력(hdr)만의 함수라 하늘 · 지면이
// 같은 변환을 쓰고(이음 안전), 바닥(atm_chromaFloor)처럼 표시 채도와 물리 채도의 차이로 증폭하지 않는다. 채널이 1 을 넘으면 색상을 지키며 내림.
uniform float DISP_TONE_CHROMA;
vec3 atm_toneSat(vec3 hdr, float saturation, float sunAltDeg) {
  vec3 LW = vec3(0.2126, 0.7152, 0.0722);
  // TONEMAP 0 = ACES(예전) · 1 = AgX (계획 42절 0단계)
  vec3 c = TONEMAP > 0.5 ? atm_tonemapAgX(hdr) : (DISP_TONE_COMPOSER > 0.5 ? atm_tonemapACESComposer(hdr) : atm_tonemapACES(hdr));
  if (DISP_TONE_CHROMA > 0.0) {
    float yIn = dot(max(hdr, vec3(0.0)), LW);
    vec3 cP = max(hdr, vec3(0.0)) * (dot(c, LW) / max(yIn, 1e-6));
    cP /= max(1.0, max(cP.r, max(cP.g, cP.b)));
    // 해가 높으면(15→35°) 서서히 끔 — 높은 해에서는 면의 지표 성분 색도 차가 그대로 드러나 먼 산이 하늘과 어긋남(§20)
    c = mix(c, cP, min(DISP_TONE_CHROMA, 1.0) * (1.0 - smoothstep(15.0, 35.0, sunAltDeg)));
  }
  float luma = dot(c, LW);
  return mix(vec3(luma), c, DISP_SAT * saturation);
}

vec3 atm_displayCore(vec3 radiance, float saturation, float sunAltDeg, bool chromaFloor) {
  vec3 LW = vec3(0.2126, 0.7152, 0.0722);
  vec3 hdr = radiance * DISP_EXPO * atm_adaptation(sunAltDeg) * atm_whiteBalance(sunAltDeg);
  vec3 c = atm_toneSat(hdr, saturation, sunAltDeg);
  float luma = dot(c, LW);

  // 밝은 곳의 채도 바닥(위 atm_chromaFloor) — **꺼 둡니다(DISP_CHROMA_FLOOR 0).** 아래 머리말 참고.
  if (chromaFloor && DISP_CHROMA_FLOOR > 0.5) c = atm_chromaFloor(hdr, c);
  luma = dot(c, LW);

  // **푸른 하늘에만** 채도를 더 밉니다.
  //
  // 사진의 하늘 색도 [1, 1.65, 4.07] 은 에어로졸을 0 으로 둔 순수 Rayleigh
  // [1, 1.92, 3.55] 보다도 파랗습니다 — 물리로는 닿지 않는 값이고, 사진이
  // 휴대폰에서 이미 채도가 올라간 JPEG 이기 때문입니다. 그래서 물리를
  // 비틀지 않고 여기 표시 단계에서 카메라 응답으로 따로 겁니다.
  //
  // 전역 채도를 올리면 노을이 원색으로 뜹니다(20절에서 한 번 고친 결함).
  // 파랑 우세도로 가중하면 노을·구름·태양은 B<=R 이라 가중치가 정확히 0 이고,
  // 낮 하늘만 움직입니다.
  //
  // ⚠ 그리고 **천장이 필요합니다.** 파랑 우세도만 쓰면 이미 짙푸른 곳
  // — 천정, 그리고 박명 — 이 가장 세게 밀립니다. 재 보니 천정의 HSV 채도
  // 0.60 초과 화소가 0.2%(사진) 대 17.3%(우리)까지 갔습니다. 사진에 아예
  // 없는 색 영역이라 형광 파랑으로 보입니다.
  //
  // 그래서 결과 채도를 DISP_BLUE_CAP 아래로 묶습니다. mix 는 luma 로부터의
  // 편차를 배율만큼 늘리므로 채도도 대략 그 배율로 늘어납니다 — 배율을
  // CAP/현재채도 로 깎으면 넘지 않습니다(선형 근사라 보수적입니다).
  // 태양에서 먼 낮 하늘은 보정 전 채도가 0.35 라 천장에 안 닿고 그대로
  // 다 받습니다. 깎이는 것은 천정과 박명뿐입니다.
  // ⚠ 채도는 **sRGB 로 인코딩한 뒤**의 값으로 재야 합니다. 판정이 보는
  // 화소는 감마가 실린 값이고, 인코딩은 어두운 쪽을 더 들어올려 min/max
  // 비를 바꿉니다 — 같은 색이 선형에서 0.59, sRGB 에서 0.35 입니다. 처음에
  // 선형 채도로 재고 sRGB 문턱과 비교했더니 낮 하늘에서도 천장이 걸려
  // 보정이 통째로 꺼졌습니다(선형 B/R 3.4 → 2.46). 2.2 감마로 근사합니다.
  float blueness = clamp((c.b - c.r) / max(1e-4, c.b), 0.0, 1.0);
  vec3 g = pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
  float mxg = max(g.r, max(g.g, g.b));
  float chroma = (mxg - min(g.r, min(g.g, g.b))) / max(1e-4, mxg);
  float want = 1.0 + blueness * (DISP_BLUE - 1.0);
  float cap = chroma > 1e-4 ? DISP_BLUE_CAP / chroma : want;
  // ⚠ (2026-10-01) 천장은 **줄이기도** 합니다 — 파란 만큼만. 예전 max(1, cap) 은 밀기만 막고, 위
  //   DISP_SAT 단계에서 이미 천장을 넘은 천정 하늘은 그대로 두었습니다. 구름 없는 낮 천정(해 30°, 고도 72°)
  //   의 맑은 하늘 채도가 중앙값 0.57 · 0.6 초과 39% 로, 사진(0.31 · 9%)에 없는 형광 파랑이었습니다 —
  //   예전에는 한 자리에 맞춘 운량 사상이 천정을 중층운으로 덮어 가려져 있었습니다(CloudSlab SHAPE_MEAN).
  //   파랗지 않은 화소(노을·구름·태양, blueness 0)는 예전과 같습니다.
  c = mix(vec3(luma), c, min(want, mix(max(1.0, cap), cap, blueness)));

  // 대비는 **휘도에만** 겁니다.
  //
  // 예전에는 clamp((c - 0.5) * DISP_CONTR + 0.5) 를 채널마다 따로 걸었습니다.
  // 0.5 를 중심으로 채널을 각각 벌리면 밝은 채널은 더 밝아지고 어두운 채널은
  // 더 어두워지므로 **채도가 같이 올라갑니다** — 톤 커브가 색까지 건드린
  // 것입니다. 노을이 원색으로 뜨던 원인의 절반이 여기였습니다(계획 20절).
  //
  // 휘도만 옮기고 그 비율로 세 채널을 같이 곱하면 색상·채도는 정확히
  // 그대로고 밝기 관계만 바뀝니다. 사용자가 꼽은 "지평선쪽만 빛나면서"
  // (명암폭)와 깊은 황혼에 저층이 꺼지는 것은 둘 다 **휘도** 현상이라
  // 그대로 남습니다.
  //
  // ⚠ **대비 곡선은 0 과 1 을 지나는 S 자입니다.** 예전 직선 (l0 − 0.5)·C + 0.5 는 C = 1.06 에서
  //   l0 < 0.028(sRGB 약 46/255)을 **전부 0 으로 잘랐습니다.** 해 −8° 박명(7.9)은 문턱 바로 위라
  //   살고 −9° 는 0.4 로 새카맣게 떨어졌습니다 — 선형 밝기는 1.5배밖에 안 줄었는데(3.9e−3 → 2.6e−3).
  //   흐린 보름밤·항해박명의 하늘과 별이 통째로 검던 것이 이것입니다(마쓰모토 2026-09-26,
  //   verify-night-cloudy). 가운데(0.5) 기울기는 그대로 C 라 낮 화면은 거의 같고, 어두운 쪽만
  //   잘리지 않고 0 으로 내려갑니다.
  float l0 = dot(c, LW);
  float l1 = l0 < 0.5
    ? 0.5 * pow(max(2.0 * l0, 0.0), DISP_CONTR)
    : 1.0 - 0.5 * pow(max(2.0 * (1.0 - l0), 0.0), DISP_CONTR);
  l1 = clamp(l1, 0.0, 1.0);
  // 배율이 채널을 천장 위로 밀면 그 채널만 잘려 색이 밀립니다 — 방금 없앤
  // 것과 같은 종류의 결함입니다. 밝은 화소에서는 배율을 천장에 맞춰 깎아
  // 잘림 자체를 만들지 않습니다(하이라이트 롤오프).
  float maxc = max(c.r, max(c.g, c.b));
  float k = min(l1 / max(1e-4, l0), 1.0 / max(1e-4, maxc));
  c = clamp(c * k, 0.0, 1.0);
  return atm_toSrgb(atm_rodVision(c, sunAltDeg));
}
vec3 atm_display(vec3 radiance, float saturation, float sunAltDeg) {
  return atm_displayCore(radiance, saturation, sunAltDeg, true);
}
`;

// ── 개발자 튜닝 uniform ─────────────────────────────────────────────────────
//
// 위 GLSL에서 `uniform float`로 선언한 값들입니다. ATMOSPHERE_GLSL을 포함하는
// 머티리얼은 전부 이 선언을 함께 받으므로, 여기 한 곳에서 만들고 밀어 넣으면
// 스카이돔·태양·구름·덱이 같은 값을 씁니다.
//
// 셰이더가 안 쓰는 uniform은 GLSL 컴파일러가 지우고 three가 조용히 건너뜁니다.

/** 머티리얼 생성 시 uniforms에 펼쳐 넣습니다. */
/**
 * **지면·수면용 표시 변환.**
 *
 * 하늘의 `atm_display` 와 같은 톤매핑·순응을 쓰되, 지면에만 필요한 두 가지가
 * 더 있습니다:
 *
 * - `eyeAdapt` — 해가 지면 눈이 어두운 지면 쪽으로 더 순응합니다. 이게 없으면
 *   노을에 지면이 검은 띠가 됩니다.
 * - `minGlow` — 노을·야간에 지면이 완전히 뭉개지지 않게 하는 최소 밝기.
 *
 * ⚠ 이 함수는 `TerrainRing` 의 두 셰이더에 **복사되어** 있었습니다. 값은 같고
 * 주석 한 줄만 달랐는데, 그대로 뒀으면 언젠가 갈라졌을 자리입니다 (44절이
 * 정확히 그렇게 났습니다). 지면·수면·높이장이 전부 여기 하나를 씁니다.
 *
 * `ATMOSPHERE_GLSL` 이 먼저 들어가 있어야 합니다.
 */
export const GROUND_DISPLAY_GLSL = /* glsl */ `
uniform float GROUND_MIN_GLOW;   // 최소 밝기 바닥의 배율 (0 이면 바닥 없음)
// 표시 경로 D1(display-path-design.md): 0 = 꺼짐(옛 순응 · 눈 순응 곱). >0 이면 하늘 표 노출 비 autoExposure(해)/autoExposure(45°) —
// 하늘과 같은 노출 곡선을 지면이 읽는다. 해 4°→−1° 에서 옛 곱으로 서서히 되돌려(박명 · 밤 · 간상체 경로는 그대로) 이음매가 없다.
uniform float DISP_SHARED_GAIN;

/**
 * 지면용 **눈 순응** 배수 (1 ~ 3).
 *
 * 해가 지면 눈이 어두운 지면 쪽으로 순응합니다 — 이게 없으면 노을에
 * 지면이 검은 띠가 됩니다. 하늘 표시(atm_display)에는 없는 항입니다.
 *
 * ⚠ 지면이 **아닌** 것을 이 함수로 표시할 때는 이 배수를 미리 나눠야
 * 합니다. 수면의 하늘 되비침이 그렇습니다 — 거울인데 지면용 순응을
 * 그대로 먹어 **제가 비추는 하늘보다 1.20배 밝아졌습니다**(측정).
 */
float atm_groundEyeAdapt(float sunAltDeg) {
  return 1.0 + 2.0 * smoothstep(18.0, -3.0, sunAltDeg);
}

/**
 * 연무 · 거울 되비침이 미리 나눌 눈 순응 배수 — atm_display_ground 의 눈 순응 곱을 **상쇄**하는 쪽.
 * 꺼져 있으면(DISP_SHARED_GAIN=0) 옛 atm_groundEyeAdapt 그대로. 공유 노출이 켜지면 표시 곱이 순응 × 눈 순응에서
 * 공유 값으로 로그 혼합(가중 w)되므로, 나눌 배수도 눈 순응^(1−w) 이어야 연무가 하늘(= 공유 노출)과 같은 배수로 표시된다.
 * (바다 · 지형 · 먼 수평선 · 건물 · 링의 1/(uExposure·eyeAdapt) 가 전부 이 함수를 쓴다 — display-path-design.md §11.)
 */
float atm_groundEyeAdaptEff(float sunAltDeg) {
  float e = atm_groundEyeAdapt(sunAltDeg);
  if (DISP_SHARED_GAIN > 0.0) e = pow(e, 1.0 - smoothstep(-1.0, 4.0, sunAltDeg));
  return e;
}

vec3 atm_display_ground(vec3 radiance, float saturation, float sunAltDeg) {
  vec3 LW = vec3(0.2126, 0.7152, 0.0722);
  float adapt = atm_adaptation(sunAltDeg);
  float eyeAdapt = atm_groundEyeAdapt(sunAltDeg);
  float gAdapt = adapt * eyeAdapt;
  if (DISP_SHARED_GAIN > 0.0) {
    float wSh = smoothstep(-1.0, 4.0, sunAltDeg);   // 해 −1° 아래는 옛 곱(박명은 두 대기 모형 차이가 노출 비로 설명 안 됨 — display-path-design §6)
    gAdapt = exp(mix(log(max(gAdapt, 1e-4)), log(max(DISP_SHARED_GAIN, 1e-4)), wSh));
  }
  vec3 hdr = radiance * DISP_EXPO * gAdapt * atm_whiteBalance(sunAltDeg);
  vec3 c = atm_toneSat(hdr, saturation, sunAltDeg);
  // D4: 하늘과 같은 채도 바닥(DISP_CHROMA_FLOOR>0.5 일 때만, 기본 꺼짐).
  // 지면은 0~1 연속 강도. 바닥이 고치려는 것은 해가 낮을 때 해 곁 하이라이트 탈색이라, 해가 높아지면(15→35°) 서서히 끈다
  // — 높은 해에서는 면의 지표 성분 차이를 바닥이 증폭해 먼 산이 하늘과 어긋났다(display-path-design §17-b).
  if (DISP_CHROMA_FLOOR > 0.0) c = mix(c, atm_chromaFloor(hdr, c), min(DISP_CHROMA_FLOOR, 1.0) * (1.0 - smoothstep(15.0, 35.0, sunAltDeg)));

  float l0 = dot(c, LW);
  float l1 = pow(max(1e-4, l0), 0.92);
  float maxc = max(c.r, max(c.g, c.b));
  float k = min(l1 / max(1e-4, l0), 1.0 / max(1e-4, maxc));
  c = clamp(c * k, 0.0, 1.0);

  // ── 노을·야간 최소 가시성 ────────────────────────────────────────────────
  //
  // ⚠ 이건 **바닥**입니다. 이보다 어두운 것은 전부 한 색으로 뭉갭니다.
  // 어두운 장면에서 지형 음영을 지우는 게 아닌지 의심해 들어 올려 봤지만, 앱이 실제로 쓰는 조도(해 1° 에서 하늘 0.18, 눈 순응
  // ×16)로 재 보니 지형 밝기가 155 라 **바닥(54)이 애초에 안 물립니다.**
  // 근거 없이 튜닝된 상수를 건드리지 않으려고 원래대로 두고, 껐다 켜는
  // 유니폼만 남깁니다(판정이 씁니다).
  vec3 minGlow = mix(vec3(0.048, 0.035, 0.028), vec3(0.028, 0.038, 0.058), clamp((sunAltDeg + 6.0) / 16.0, 0.0, 1.0));
  // ⚠ 밤에는 이 바닥을 걷습니다(해 −4° → −10°). 하늘이 대비 곡선에 잘려 새카맣던 동안에는 이 바닥
  //   덕에 지형이 보였지만, 하늘이 제대로 나오자 반사율 0.2 인 땅이 박명·달빛 하늘보다 두 배 밝게
  //   떴습니다(마쓰모토 18:11, verify-night-cloudy). 밤의 땅은 위의 물리값(대기광·달빛)이 맡습니다.
  float glowFade = smoothstep(-10.0, -4.0, sunAltDeg);
  c = max(c, minGlow * GROUND_MIN_GLOW * glowFade);

  return atm_toSrgb(atm_rodVision(c, sunAltDeg));
}
`;

/**
 * 그 자리의 광공해(0 청정 ~ 1 대도시) — §95. 도시 불빛이 밝은 곳에서는 눈이 간상체
 * 순응까지 가지 못하므로, 밤 암순응 배율을 이만큼 1 쪽으로 되돌립니다. 앱은 구름 슬랩에
 * 넘기는 `cityLight` 와 같은 값을 매 프레임 넣습니다.
 */
let sceneCityLight = 0;
export function setSceneCityLight(v: number): void {
  sceneCityLight = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}
const rodGainOf = (t: { rodAdaptGain: number }) =>
  t.rodAdaptGain + (1 - t.rodAdaptGain) * sceneCityLight;

export function makeTuningUniforms(): Record<string, { value: number }> {
  const t = getTuning();
  return {
    SKY_EXPOSURE: { value: t.skyExposure },
    CLOUD_DIM_DESAT: { value: t.cloudDimDesat },
    CLOUD_DIM_FLOOR: { value: t.cloudDimFloor },
    DISP_EXPO: { value: t.displayExposure },
    ADAPT_MAX: { value: t.adaptMax },
    ADAPT_HI: { value: t.adaptStartAlt },
    ADAPT_LO: { value: t.adaptEndAlt },
    ADAPT_ROD: { value: rodGainOf(t) },
    ROD_DESAT: { value: t.rodDesat },
    DISP_SAT: { value: t.displaySaturation },
    DISP_CONTR: { value: t.displayContrast },
    AIR_WASH: { value: t.airWash },
    SLAB_FBM_GAIN: { value: t.fbmGain },
    SLAB_RELIEF_EPS: { value: t.reliefEps },
    SH_ZENITH: { value: t.scatterHeightZenith },
    SH_KNEE: { value: t.scatterHeightKneeDeg },
    MS_AM_FRAC: { value: t.msAirmassFrac },
    MS_AM_CAP: { value: t.msAirmassCap },
    MS_AZIM_WASH: { value: t.msAzimWash },
    MS_GAIN: { value: t.msGain },
    TW_SCALE_H: { value: t.twilightScaleKm },
    TW_MS_SCALE: { value: t.twilightMsScaleKm },
    TW_TINT: { value: t.twilightTint },
    OZ_TW_GAIN: { value: t.ozoneTwilightGain },
    DISP_BLUE: { value: t.skyBlueBoost },
    DISP_BLUE_CAP: { value: t.skyBlueCap },
    DISP_WB: { value: t.whiteBalanceDegree },
    TONEMAP: { value: t.tonemap === 'agx' ? 1 : 0 },
    // 지면 표시의 최소 밝기 바닥 배율. 판정이 0 으로 껐다 켭니다.
    GROUND_MIN_GLOW: { value: 1 },
    DISP_SHARED_GAIN: { value: 0 },
    DISP_TONE_COMPOSER: { value: 0 },
    DISP_CHROMA_FLOOR: { value: 0 },
    DISP_TONE_CHROMA: { value: 0 },
  };
}

/** 매 프레임(또는 튜닝 변경 시) 값을 갱신합니다. */
export function applyTuningUniforms(uniforms: Record<string, any> | undefined | null): void {
  if (!uniforms) return;
  const t = getTuning();
  const set = (k: string, v: number) => { if (uniforms[k]) uniforms[k].value = v; };
  set('SKY_EXPOSURE', t.skyExposure);
  set('CLOUD_DIM_DESAT', t.cloudDimDesat);
  set('CLOUD_DIM_FLOOR', t.cloudDimFloor);
  set('DISP_EXPO', t.displayExposure);
  set('ADAPT_MAX', t.adaptMax);
  set('ADAPT_HI', t.adaptStartAlt);
  set('ADAPT_LO', t.adaptEndAlt);
  set('ADAPT_ROD', rodGainOf(t));
  set('ROD_DESAT', t.rodDesat);
  set('DISP_SAT', t.displaySaturation);
  set('DISP_CONTR', t.displayContrast);
  set('DISP_BLUE', t.skyBlueBoost);
  set('DISP_BLUE_CAP', t.skyBlueCap);
  set('DISP_WB', t.whiteBalanceDegree);
  set('AIR_WASH', t.airWash);
  set('SLAB_FBM_GAIN', t.fbmGain);
  set('SLAB_RELIEF_EPS', t.reliefEps);
  set('SH_ZENITH', t.scatterHeightZenith);
  set('SH_KNEE', t.scatterHeightKneeDeg);
  set('MS_AM_FRAC', t.msAirmassFrac);
  set('MS_AM_CAP', t.msAirmassCap);
  set('MS_AZIM_WASH', t.msAzimWash);
  set('MS_GAIN', t.msGain);
  set('TW_SCALE_H', t.twilightScaleKm);
  set('TW_MS_SCALE', t.twilightMsScaleKm);
  set('TW_TINT', t.twilightTint);
  set('OZ_TW_GAIN', t.ozoneTwilightGain);
  set('TONEMAP', t.tonemap === 'agx' ? 1 : 0);
}
