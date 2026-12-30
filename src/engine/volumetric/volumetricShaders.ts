/**
 * volumetricShaders.ts — 볼륨 구름(CloudsEffect) 및 대기 원근(AerialPerspectiveEffect) 인라인 GLSL 패치 모음.
 * volumetricScene.ts에서 GPU 셰이더 문자열과 패치 로직을 분리한 모듈입니다.
 */
import { CLOUD_GROUND_GLSL } from './customCloudLight';
import { HAZE_REGION_GLSL } from './hazeRegion'; import { AIR_REGION_GLSL, HAZE_EVAL_REGION_GLSL } from './airRegion'; import { HAZE_LAYER_GLSL, VOL_SUN_HAZE_GLSL } from './hazeLayer'; import { GROUND_FOG_APPLY_GLSL, GROUND_FOG_GLSL } from './groundFog';
import { getDefaultEngineProfile } from './engineProfile';
const PROFILE = getDefaultEngineProfile();
const IS_WEB = PROFILE.capabilities.useTwoPassSurface;
const USE_CITY_AZ_TEX = PROFILE.capabilities.useCityAzTexture;
import { ClampToEdgeWrapping, DataTexture, DataUtils, HalfFloatType, LinearFilter, Matrix4, RedFormat, RepeatWrapping, Uniform, Vector2, Vector3, Vector4 } from 'three';
import type { NativeAerialPerspectiveEffect, NativeCloudState } from '../atmosphere';
import { applyLightingFixAerial, type LightingFixFlags } from './lightingFix';
import { GENUS_LS_AMT, GENUS_SHEET_B_GLSL } from './cloudFlowShader';
import { macroLutGlsl, macroLutVectors, macroPairGlsl } from './macroShader';
import { TERRAIN_DIST_GLSL } from '../scene/SceneComposer';
import { SUN_RIDGE_DECODE_GLSL } from '../scene/TerrainField';
import { LIT2_AMB_RANGE, nearDetailOn } from '../scene/terrainLook'; import { applyNearDetailSurface } from '../scene/nearDetailGlsl'; import { SKY_TINT } from '../scene/terrainSkyDir'; import { VOL_SURFACE_CLOUD_SOFT_GLSL, VOL_WATER_BODY_GLINT_GLSL, VOL_WATER_SSR_BLD_LIGHT_GLSL } from './volSurfaceCloudGlsl';
export const GROUND_GRAIN_GLSL = [
  'uniform float groundGrain;', 'uniform float groundGrainCell;', 'uniform vec2 jitterGrid;',
  'uvec2 vgPcg(uvec2 v) {',
  '  v = v * 1664525u + 1013904223u;',
  '  v.x += v.y * 1664525u; v.y += v.x * 1664525u;',
  '  v ^= v >> 16u;',
  '  v.x += v.y * 1664525u; v.y += v.x * 1664525u;',
  '  v ^= v >> 16u;',
  '  return v;',
  '}',
  // groundGrain 검사는 호출부에 둡니다. 호출부(> 0.5)와 함수 안(< 0.5)에 겹쳐 두면 Windows 셰이더 컴파일러(FXC)가 무한 재귀로 멈춰 하늘이 검게 나왔습니다(2026-12-23).
  'vec2 volGrainUv(vec2 uv, float radiusCells, float salt) {',
  '  vec2 tsz = vec2(textureSize(terrainDist, 0));',
  '  vec2 cell = floor(uv * tsz);',
  '  uvec2 h = vgPcg(uvec2(ivec2(cell) + ivec2(4096)) + uvec2(uint(salt) * 7919u, uint(salt) * 104729u));',
  '  vec2 r = vec2(h) / 4294967295.0 * 2.0 - 1.0;',
  '  vec2 c = cell + 0.5 + r * min(radiusCells, 0.90);',
  '  return clamp(c / tsz, vec2(0.0), vec2(1.0));',
  '}',
].join('\n');

export function patchShadowPassNan(_clouds: NativeCloudState): void {
  // 자체 2패스 엔진(customCloudPass)은 ShadowPass를 사용하지 않음.
}

export function patchCloudsNanAndAccum(_clouds: NativeCloudState, _skipShadow = false): void {
  // 자체 2패스 엔진(customCloudPass)이 네이티브 NaN 방어 및 TAA 누적을 처리함.
}

export function patchCloudsDepthAndLod(clouds: NativeCloudState, genusTileKm: number): void {
  const mat = clouds.cloudsPass.currentMaterial as unknown as { uniforms?: Record<string, { value: unknown }> };
  if (mat.uniforms?.weatherTexelM) {
    mat.uniforms.weatherTexelM.value = (genusTileKm * 1000) / 512;
  }
}

export function patchAerialAtmosphereEffect(
  aerial: NativeAerialPerspectiveEffect,
  params: {
    genusTileKm: number;
    initFarCutKm: number;
    lightingFlags: LightingFixFlags;
  },
): string {
  const { genusTileKm, initFarCutKm, lightingFlags } = params;
  // §127 하늘 텍스처의 알파 = 구름 불투명도, 지형 화소의 하늘은 검게. (aerial 은 아래 EffectPass 를 만들기 전에 고쳐야
  // 합니다 — EffectPass 가 효과 셰이더를 합쳐 컴파일합니다. 균일변수 이름은 EffectPass 가 접두어를 붙여 맞춥니다.)
  {
    const fx = aerial as unknown as { getFragmentShader(): string; setFragmentShader(s: string): void; uniforms: Map<string, Uniform> };
    let src = fx.getFragmentShader();
    const skyA = 'outputColor.a = 1.0;\n    #else // SKY';
    const ovl = '    #ifdef HAS_OVERLAY\n    outputColor.rgb = outputColor.rgb * (1.0 - overlay.a) + overlay.rgb;\n    #endif // HAS_OVERLAY\n    return;';
    const head = 'void mainImage(const vec4 inputColor, const vec2 uv, out vec4 outputColor) {';
    const shLen = '  #ifdef HAS_SHADOW_LENGTH\n  shadowLength = texture(shadowLengthBuffer, uv).r;\n  #endif // HAS_SHADOW_LENGTH';
    for (const a of [skyA, ovl, head, shLen]) if (!src.includes(a)) throw new Error('volumetricScene: aerial anchor missing — ' + a.slice(0, 30));
    // §129 해가 능선 뒤로 넘어가면 눈 쪽 공기는 산 그림자 속 — 하늘·지형 화소 모두 그 구간의 산란을 뺍니다(능선 위 하늘도 같은 그늘을 지남).
    src = src.replace(shLen, shLen + '\n  shadowLength = max(shadowLength, volTerrainShadowKm(normalize(vRayDirection), 1e9));'
      // 구름 아래 공기 그늘(빛줄기 계산이 없는 low·medium 의 싼 근사): 눈에서 구름 꼭대기 높이까지의 시선 길이 × 운량 가림 비율만큼을
      // 그늘 구간으로 둡니다. high(HAS_SHADOW_LENGTH)는 legacy 빛줄기가 맡으므로 건너뜀. 흐린 날 해 둘레의 밝은 원 원인(2026-11-12 진단).
      + '\n  volAirSetRay(normalize(vRayDirection), terrainDistOn > 0.5 ? terrainDistDecodeKm(textureLod(terrainDist, uv, 0.0)) : 1e9);\n  #ifndef HAS_SHADOW_LENGTH\n  shadowLength = max(shadowLength, volCloudAirKm(normalize(vRayDirection), uv));\n  #endif');
    src = src.replace(head, [
      'uniform float hazeDiag;\n#ifdef HAZE_DIAG\nfloat hdKeep(float m) { return (abs(hazeDiag - m) < 0.5 || (abs(hazeDiag - 5.0) < 0.5 && m < 4.5)) ? 0.0 : 1.0; }\n#else\n#define hdKeep(m) 1.0\n#endif', 'uniform sampler2D terrainDist;', 'uniform float terrainDistOn;', 'uniform float cloudAlphaOut;', // 번짐 진단(개발 패널, 기본 0): 1 연무 직사 · 2 지형 앞 Bruneton · 3 지평선 강조 · 4 구름 밑 안개·빛커튼 · 5 1~4 · 6 밤 지면광 끔 · 7 NaN/과대값 자홍 · 8 지형 판정
      'uniform sampler2D terrainLit;', 'uniform sampler2D terrainLit2;', 'uniform float terrainLitOn; uniform vec3 skyTintA; uniform vec3 skyTintB; uniform float skyTintFlat;',
      ...(IS_WEB ? ['uniform sampler2D surfaceShadingTex;', 'uniform sampler2D surfaceLitTex;', 'uniform float surfaceShadingOn;'] : []),
      'uniform sampler2D sunRidgeTex;', 'uniform float sunRidgeOn;', 'uniform float seaSlopeVar;', 'uniform vec4 waterWind;',
      'uniform mat4 ssrViewProjKm;', 'uniform float ssrOn;', 'uniform float toneExpNow;',
      'float volTerrainLitHit = 0.0;',
      'float volSurfaceT = 1.0;',
      'float volTerrainCloudT = 1.0;',
      GROUND_GRAIN_GLSL, CLOUD_GROUND_GLSL,
      TERRAIN_DIST_GLSL, SUN_RIDGE_DECODE_GLSL,
      // 구름 아래 공기 그늘 길이(km): 지형·지평선 시선만 — 지형까지(앱 지형 거리 텍스처) 또는 100 km 상한 × 그늘 비율.
      'uniform float cloudAirShade;', 'uniform float cloudAirTopKm;', 'uniform float farAirShade;', 'uniform float farSoftShadow;', 'uniform float cloudSkyT;',
      'uniform vec3 cityNorth;', 'uniform vec3 cityEast;', HAZE_REGION_GLSL, AIR_REGION_GLSL,
      'uniform float hazeOn;', 'uniform float moonLightW;', 'uniform float moonIrrRatio;', 'uniform float hdrBufGain;', 'uniform float cloudAirBaseKm;', 'uniform float cloudAirBaseRelKm;', 'uniform vec4 hazeP;   // aod, alpha, g, omega', GROUND_FOG_GLSL, HAZE_LAYER_GLSL,
      ...(IS_WEB ? [] : [VOL_SUN_HAZE_GLSL]),
      'uniform sampler2D farWeatherTex;', 'uniform float farWeatherOn;', 'uniform float farHorizonOn;',
      'uniform sampler2D farMacroTexAB;', macroPairGlsl('farMacroTexAB', 'farMacroPairAt'), 'uniform float farMacroMix;', ...(IS_WEB ? [] : [macroLutGlsl('farMacroLutU', 'farMacroLutVec')]), 'uniform float farMacroOn;', 'uniform float farMacroExtentKm;',
      'uniform sampler2D farGrowthTex;', 'uniform float farGrowthOn;', 'uniform float farGrowthExtentKm;', 'uniform float farGrowthStrength;', 'uniform vec4 farGrowthLane;',
      'uniform mat4 farWeatherMask;', 'uniform mat4 farMacroMask;',
      'uniform vec3 farOriginKm;', 'uniform vec3 farEast;', 'uniform vec3 farNorth;', 'uniform float farTileKm;',
      'uniform vec4 farBaseKm;', 'uniform vec4 farThickKm;', 'uniform vec4 farTauV;', 'uniform vec4 farDensPow;', 'uniform vec4 farIce;', 'uniform vec4 farCoverFb;',
      'uniform vec4 farDriftU;', 'uniform vec4 farDriftV;', 'uniform vec4 farDriftKmU;', 'uniform vec4 farDriftKmV;', 'uniform float farLsAmt;', 'uniform vec4 farLife;', 'uniform float farLifeW;', 'uniform vec4 farMacroDriftU;', 'uniform vec4 farMacroDriftV;', 'uniform vec4 farLutCol;',
      'uniform vec3 farCityUp;', 'uniform float farCutKm;',
      ...(IS_WEB ? [] : [
        ...GENUS_SHEET_B_GLSL,
        'float farLsField(const vec2 pKm) {',
        '  float a = sin(dot(pKm, vec2(0.8090, 0.5878)) * (6.2831853 / 55.0) + 1.3);',
        '  float b = sin(dot(pKm, vec2(-0.3420, 0.9397)) * (6.2831853 / 89.0) + 4.1);',
        '  float c = sin(dot(pKm, vec2(0.9945, -0.1045)) * (6.2831853 / 144.0) + 2.7);',
        '  float d = sin(dot(pKm, vec2(0.4695, -0.8829)) * (6.2831853 / 37.0) + 0.6);',
        '  return 0.5 + 0.5 * (0.38 * a + 0.28 * b + 0.18 * c + 0.16 * d);',
        '}',
      ]),
      ...(IS_WEB ? [] : ['float volEvalSurfaceCloudTrans(vec3 worldPosKm, vec3 upDir, vec3 lightDir);']),
      ...(IS_WEB ? [] : [
        '#ifdef VOL_FAR_HORIZON',
        'void volEvalFarLayer(',
        '  const vec3 camPosKm, const vec3 rayDir, const float rCam,',
        '  const float baseKm, const float thickKm, const float tauV, const float densPow, const float isIce, const float coverFb,',
        '  const vec4 wMask, const vec4 mMask, const vec2 wDrift, const vec2 mDrift, const vec2 dKm, const float lutCol,',
        '  inout vec3 accRgb, inout float accAlpha, inout float firstHitKm',
        ') {',
        '  if (baseKm < -0.5 || tauV <= 1e-4) return;',
        '  float fRe = 6360.0;',
        '  float rMid = fRe + baseKm + 0.5 * thickKm;',
        '  float b = dot(camPosKm, rayDir);',
        '  float c = (rCam - rMid) * (rCam + rMid);',
        '  float disc = b * b - c;',
        '  if (disc <= 0.0) return;',
        '  float d = -b + sqrt(disc);',
        '  bool hasWeatherTile = farWeatherOn > 0.5 && dot(wMask, vec4(1.0)) > 0.5;',
        '  float dCut = hasWeatherTile ? max(50.0, farCutKm) : 40.0;',
        '  float cutFade = smoothstep(dCut - 8.0, dCut + 14.0, d) * (1.0 - smoothstep(345.0, 420.0, d));',
        '  if (cutFade <= 0.005) return;',
        '  vec3 hit = camPosKm + rayDir * d;',
        '  vec3 hitUp = normalize(hit);',
        '  float dens = coverFb;',
        '  float covRef = coverFb;',
        '  vec2 wUv = vec2(0.0);',
        '  if (hasWeatherTile) {',
        '    vec3 dRel = hit - farOriginKm;',
        '    vec2 planeKm = vec2(dot(dRel, farEast), dot(dRel, farNorth));',
        '    float fHighW = smoothstep(4.2, 7.5, baseKm);',
        '    vec2 fWDir = length(dKm) > 1e-2 ? normalize(-dKm) : vec2(0.8660, 0.5000);',
        '    vec2 fWNorm = vec2(-fWDir.y, fWDir.x);',
        '    float fAlongKm = dot(planeKm, fWDir), fAcrossKm = dot(planeKm, fWNorm);',
        '    float fMeanderKm = (sin(fAlongKm * (6.2831853 / 53.0) + fAcrossKm * (6.2831853 / 97.0) + 1.1) * 0.64',
        '                      + sin(fAlongKm * (6.2831853 / 89.0) - fAcrossKm * (6.2831853 / 67.0) + 2.8) * 0.36) * fHighW * 5.2;',
        '    vec2 fWarpedKm = fWDir * (fAlongKm * mix(1.0, 0.45, fHighW)) + fWNorm * (fAcrossKm * mix(1.0, 0.60, fHighW) + fMeanderKm);',
        '    wUv = fWarpedKm / max(farTileKm, 0.5) + wDrift;',
        '    float fA = dot(textureLod(farWeatherTex, wUv + farLife.xy, 0.0), wMask);',
        '    float fB = fA;',
        '    if (farLifeW > 0.0) fB = dot(textureLod(farWeatherTex, wUv + farLife.zw, 0.0), wMask);',
        '    dens = farLifeW > 0.0 ? genusSheetMix(vec4(fA), vec4(fB), vec4(farLifeW)).x : fA;',
        '    vec2 wUvB = genusSheetB(fWarpedKm / max(farTileKm, 0.5) + dKm / max(farTileKm, 0.5));',
        '    float fBA = dot(textureLod(farWeatherTex, wUvB + farLife.xy, 0.0), wMask);',
        '    float fBB = fBA;',
        '    if (farLifeW > 0.0) fBB = dot(textureLod(farWeatherTex, wUvB + farLife.zw, 0.0), wMask);',
        '    float densB = farLifeW > 0.0 ? genusSheetMix(vec4(fBA), vec4(fBB), vec4(farLifeW)).x : fBA;',
        '    dens = genusSheetMix(vec4(dens), vec4(densB), vec4(genusSheetW(planeKm + dKm))).x;',
        '    float farFl = 0.0;',
        '    if (farLsAmt > 0.0) dens = pow(clamp(dens, 0.0, 1.0), exp(-farLsAmt * (1.0 - 0.65 * farFl) * 0.85 * (2.0 * farLsField(planeKm + dKm) - 1.0)));',
        '    if (farMacroOn > 0.5) {',
        '      vec2 mUv = clamp((planeKm + mDrift) / max(farMacroExtentKm, 1.0) + 0.5, vec2(0.0), vec2(1.0));',
        '      float mCov = dot(farMacroPairAt(mUv, farMacroMix), mMask);',
        '      covRef = mCov;',
        '      if (lutCol >= -0.5) {',
        '        vec4 sVec = farMacroLutVec(mCov);',
        '        float gMS = lutCol < 0.5 ? sVec.x : lutCol < 1.5 ? sVec.y : lutCol < 2.5 ? sVec.z : sVec.w;',
        '        dens = clamp((dens - gMS) / max(1.0 - gMS, 1e-3), 0.0, 1.0);',
        '        dens = pow(dens, mix(1.0, 1.85, clamp(gMS * 1.25, 0.0, 1.0) * (1.0 - smoothstep(0.72, 0.96, mCov))));',
        '      } else {',
        '        dens *= mCov;',
        '      }',
        '    }',
        '    if (dens > 0.005) dens = mix(farFl, 1.0, dens);',
        '    float fEdgeN = sin(dot(planeKm + dKm, vec2(1.73, 1.11))) * 0.5 + sin(dot(planeKm + dKm, vec2(-2.91, 2.37))) * 0.3 + sin(dot(planeKm + dKm, vec2(5.13, -4.19))) * 0.2;',
        '    float fEdgeBand = 1.0 - smoothstep(0.05, 0.48, dens);',
        '    float fDistDamp = exp(-max(d - 100.0, 0.0) / 140.0);',
        '    dens = clamp(dens + (0.12 * fEdgeN) * (0.04 + 0.85 * fEdgeBand) * fDistDamp * step(1e-4, dens), 0.0, 1.0);',
        '  } else if (farMacroOn > 0.5) {',
        '    vec3 dRel = hit - farOriginKm;',
        '    vec2 planeKm = vec2(dot(dRel, farEast), dot(dRel, farNorth));',
        '    vec2 mUv = clamp((planeKm + mDrift) / max(farMacroExtentKm, 1.0) + 0.5, vec2(0.0), vec2(1.0));',
        '    float mCov = dot(farMacroPairAt(mUv, farMacroMix), mMask);',
        '    covRef = mCov;',
        '    float ls = farLsField(planeKm + dKm);',
        '    dens = clamp(mCov * (0.62 + 0.58 * ls), 0.0, 1.0);',
        '  }',
        '  if (dens <= 0.005) return;',
        '  float fErode = mix(0.10, 0.02, smoothstep(0.60, 0.94, covRef));',
        '  dens = smoothstep(fErode, 1.0, dens);',
        '  if (dens <= 0.005) return;',
        '  float effDensPow = mix(max(1.15, clamp(densPow, 0.35, 2.2)), clamp(densPow, 0.65, 2.2), smoothstep(0.55, 0.94, dens));',
        '  dens = pow(dens, effDensPow);',
        '  float sinEl = max(abs(dot(rayDir, hitUp)), 0.16);',
        '  float tauRay = tauV * dens * min(3.2, 0.65 / sinEl);',
        '  float alpha = (1.0 - exp(-tauRay)) * cutFade;',
        '  if (alpha <= 0.005) return;',
        '  vec3 skyE;',
        '  vec3 sunE = GetSunAndSkyIrradiance(hit, hitUp, sunDirection, skyE);',
        '  if (hazeOn > 0.5) sunE *= volSunHazeT(length(hit) - 6360.0, dot(hitUp, sunDirection), hazeP.xy);',
        '  float fUpperCloudT = clamp(1.0 - accAlpha * 0.55, 0.30, 1.0);',
        '  float cloudHorMu = -sqrt(2.0 * max(0.0, length(hit) - 6360.0) / 6360.0);',
        '  float sunLit = smoothstep(cloudHorMu - 0.00468, cloudHorMu + 0.00468, dot(hitUp, sunDirection)) * fUpperCloudT;',
        '  float cosS = dot(rayDir, sunDirection);',
        '  float gP = isIce > 0.5 ? 0.65 : 0.45;',
        '  float phF = (1.0 - gP * gP) / (12.5663706 * pow(max(1.0 + gP * gP - 2.0 * gP * cosS, 1e-2), 1.5));',
        '  vec3 fAir = volAirAt(rayDir * d); float fAirShade = max(fAir.x, fAir.z);',
        '  float fOvercastIso = smoothstep(0.55, 0.95, fAirShade) * smoothstep(0.65, 0.25, fAir.y);',
        '  float ph = mix(mix(0.0795775, phF, 0.55), 0.0795775, fOvercastIso);',
        '  float fFwdW = smoothstep(0.10, 0.85, cosS);',
        '  float ms = exp(-min(tauRay * 0.25, 2.5));',
        '  float fBackT = mix(1.0, exp(-min(tauRay * 0.45, 5.0)), fFwdW);',
        '  float backlit = exp(-min(tauRay * 0.28, 3.2)) * mix(1.0, 0.25 + 0.75 * exp(-0.4 * tauRay), fFwdW);',
        '  float underAtten = mix(0.30, 0.88, exp(-min(tauV * dens * 0.45, 3.0)));',
        '  vec3 sunTerm = sunE * sunLit * mix(0.008, ph, clamp(ms * backlit * fBackT, 0.0, 1.0)) * (1.0 - fAirShade);',
        '  vec3 skyTerm = skyE * (1.0 / 12.5663706) * mix(0.25, 1.0, fUpperCloudT) * underAtten; if (moonIrrRatio > 1e-10) { vec3 mSkyE; vec3 mSpec = vec3(1.10, 0.98, 0.84); vec3 mSunE = GetSunAndSkyIrradiance(hit, hitUp, moonDirection, mSkyE) * mSpec; float mLit = smoothstep(cloudHorMu - 0.00468, cloudHorMu + 0.00468, dot(hitUp, moonDirection)); float mCos = dot(rayDir, normalize(moonDirection)); float mPhF = (1.0 - gP * gP) / (12.5663706 * pow(max(1.0 + gP * gP - 2.0 * gP * mCos, 1e-2), 1.5)); float mPh = mix(mix(0.0795775, mPhF, 0.52), 0.0795775, fOvercastIso); sunTerm += mSunE * (moonIrrRatio * mLit * mix(0.008, mPh, ms) * (1.0 - fAirShade)); skyTerm += mSkyE * (mSpec * moonIrrRatio * (1.0 / 12.5663706) * underAtten); }',
        '  float farCityFade = exp(-max(d - 60.0, 0.0) / 75.0) * exp(-max(baseKm - 1.0, 0.0) / 9.5);',
        '  vec3 cloudLit = (sunTerm + skyTerm) * ((0.55 + 0.45 * ms) * hdrBufGain) + farCityUp * (0.28 * farCityFade);',
        '  accRgb = mix(accRgb, cloudLit, alpha);',
        '  accAlpha = 1.0 - (1.0 - accAlpha) * (1.0 - alpha);',
        '  firstHitKm = firstHitKm <= 0.0 ? d : min(firstHitKm, d);',
        '}',
        '#endif',
      ]),
      'void volHazeIrradiance(vec3 pos, vec3 upDir, vec3 sunDir, out vec3 outSunE, out vec3 outSkyE) {',
      '  vec3 unusedSky;',
      '  vec3 sunUpE = GetSunAndSkyIrradiance(pos, upDir, sunDir, outSkyE);',
      '  outSunE = GetSunAndSkyIrradiance(pos, sunDir, sunDir, unusedSky);',
      // volEvalHaze 의 적분(e0 * intG)이 이미 각 고도 u = exp(-h/H) 에서의 태양 연무 투과율 exp(-tau0 * u / muS) 와 다중산란 바닥을 포함하므로,
      // 여기서 volSunHazeT(지상 전체 경로 감쇠)를 중복 곱하면 일출 직후(muS~0.1) 태양 산란이 exp(-2*tau0/muS) 로 제곱 소멸해 하늘이 검게 죽습니다.
      '  float shade = airShadeR;',
      // 2026-12-03: 그늘만큼 그대로 뺌(옛 1 − 0.85·shade 는 τ90 흐린 판 아래에서도 해빛 15 % 를 남겨, 짙은 연무(AOD 1.5)가 해 쪽으로 번졌음 — 기기 12-03 08:48 강남).
      //   구름 틈 · 능선 너머 빛줄기는 아래 빛커튼(hCurtainLit · hAvgUnshade)이 되살림. shade 는 층마다 운량 × 불투명도(applyCloudAir)라 조각구름은 원래 작음.
      '  outSunE *= 1.0 - shade;',
      // 2026-12-03 구름 아래 확산광은 cloudUnderSky(customCloudLight).
      '  outSkyE = cloudUnderSky(sunUpE, outSkyE, shade, airSkyTR); if (moonIrrRatio > 1e-10) { vec3 mSkyE; vec3 mSunUp = GetSunAndSkyIrradiance(pos, upDir, moonDirection, mSkyE); outSkyE += cloudUnderSky(mSunUp, mSkyE, shade, airSkyTR) * (moonIrrRatio * vec3(1.10, 0.98, 0.84)); } outSunE *= hdrBufGain; outSkyE *= hdrBufGain;',
      '}',
      HAZE_EVAL_REGION_GLSL,
      'float volCloudAirKm(vec3 rayDir, vec2 uv) {',
      '  if (airShadeR <= 0.0) return 0.0;',
      '  float sinT = dot(rayDir, normalize(vCameraPosition));',
      '  float effShade = airShadeR;',
      '  float k = 1e9;',
      '  if (terrainDistOn > 0.5) k = terrainDistDecodeKm(textureLod(terrainDist, uv, 0.0));',
      '  if (k < 1e8) return effShade * min(k, 350.0);',
      // 광역 두꺼운 구름 덮개가 사방을 닫을 때(effShade > 0.72 이고 투과율 cloudSkyT < 0.45)만 구름 밑면 아래 공기 기둥도 그늘에 들어갑니다.
      // 기존 sinT > 0.02(EL 1.15°) 계단 조건은 지평선(0°~1.15°)에만 그림자 길이 0km 를 주고 1.15° 위부터 갑자기 80km 그림자를 걸어 지평선 위 암흑 띠를 만들었습니다.
      '  float canopy = smoothstep(0.72, 0.95, effShade) * smoothstep(0.52, 0.22, airSkyTR);',
      '  if (canopy <= 0.001) return 0.0;',
      '  float horEase = smoothstep(-0.005, 0.08, sinT);',
      // 2026-12-25 그늘 구간은 눈 → 구름 밑면(껍질)까지만. 옛 식은 가장 높은 구름 꼭대기(최대 65 km)까지라 틈 너머 햇빛 받는 하늘까지 어두워졌음.
      '  float airBaseKm = clamp(airR0.y, 0.0, 20.0);',
      '  float airKm = (sqrt(sinT * sinT + 2.0 * airBaseKm / 6360.0) - sinT) * 6360.0;',
      '  return canopy * canopy * effShade * horEase * min(airKm, 65.0);',
      '}',
      // §129 해 쪽 능선 그림자 속 공기의 길이(km) — 눈에서 시작하는 그늘 구간(Bruneton shadow_length 의 뜻과 같음).
      // 구면 지구 곡률(a = 1/(2·R))을 포함해 시선 높이 h(s) = s·sinθ + a·s² 가 능선 그림자 면 z − tanα·(D − s·cosθ·cosΔφ) 를 벗어나는
      // 거리를 이차방정식으로 풉니다. 해 원반이 지구 지평선 아래로 완전히 지면(−0.27°) Bruneton 구면 지구 그림자가 이어받습니다.
      'float volTerrainShadowKm(vec3 rayDir, float maxKm) {',
      '  if (sunRidgeOn < 0.5) return 0.0;',
      '  vec2 zd = sunRidgeZDFrom(sunRidgeTex) * 1e-3;',
      // 능선이 눈보다 낮으면(바다 지평선 — 곡률 낙차뿐) 지형 그림자는 없습니다. 지구 그림자는 legacy 이 이미 셉니다.
      '  if (zd.x <= 0.0 || zd.y <= 0.0) return 0.0;',
      '  vec3 up = normalize(vCameraPosition);',
      '  float sinT = dot(rayDir, up), cosT = sqrt(max(0.0, 1.0 - sinT * sinT));',
      '  float sinA = dot(sunDirection, up);',
      '  float horizonSunVis = smoothstep(-0.00468, 0.00468, sinA);',
      '  if (horizonSunVis <= 1e-4) return 0.0;',
      '  float tanA = max(sinA, 0.0) / sqrt(max(1e-6, 1.0 - sinA * sinA));',
      '  vec3 hr = rayDir - up * sinT, hs = sunDirection - up * sinA;',
      '  float cosP = (length(hr) > 1e-5 && length(hs) > 1e-5) ? dot(normalize(hr), normalize(hs)) : 0.0;',
      // 해 원반 반경(0.27°)과 능선 반음영을 반영해 능선 고도각 전후(±0.7°)에서 스위칭 없이 연속 전환합니다.
      '  float ridgeEl = atan(zd.x, zd.y);',
      '  float sunEl = asin(clamp(sinA, -1.0, 1.0));',
      '  float ridgeOcc = 1.0 - smoothstep(-0.012, 0.012, sunEl - ridgeEl);',
      '  if (ridgeOcc <= 1e-4) return 0.0;',
      '  float K = min(tanA * zd.y - zd.x, -0.012 * zd.y);',
      '  float b = sinT - tanA * cosT * cosP;',
      '  float a = 1.0 / 12720.0;',
      '  float sLit = (-b + sqrt(max(0.0, b * b - 4.0 * a * K))) / (2.0 * a);',
      '  float sBeyond = cosP * cosT > 1e-4 ? zd.y / (cosT * cosP) : 120.0;',
      '  return clamp(min(sLit, sBeyond), 0.0, min(maxKm, 120.0)) * ridgeOcc * horizonSunVis;',
      '}',
      // 대기 중 경계층 에어로졸에 의한 3D 빛커튼(내림빛 / 박명광선 / Aerosol Crepuscular Light Curtain):
      // 시선 위 경계층 에어로졸 구간(0 .. spanKm)을 최대 8 스텝으로 적분하며 각 지점 P(s)에서 태양(또는 밤의 달) 방향(sunDir)으로 광선을 쏘아
      // 구름 슬랩 밑면(farBaseKm / cloudAirBaseKm)과의 3D 교차점 구름 투과율 및 산 능선 그림자(terShKm)를 평가합니다.
      // 구름 틈새로 쏟아지는 직사광 빔과 구름 그림자 사이의 공간 명암비(outContrast)를 함께 산출해 에어로졸 전방 산란 장막을 형성합니다.
      ...(IS_WEB ? [] : [
        'vec4 volSampleGrowthSlot(vec2 planeKm, int slot) {',
        '  float laneF = slot == 0 ? farGrowthLane.x : slot == 1 ? farGrowthLane.y : slot == 2 ? farGrowthLane.z : farGrowthLane.w;',
        '  if (laneF < -0.5) return vec4(0.5, 0.0, 0.5, 0.0);',
        '  int lane = int(laneF + 0.5);',
        '  float col = (lane == 1 || lane == 3) ? 1.0 : 0.0;',
        '  float row = (lane >= 2) ? 1.0 : 0.0;',
        '  vec2 localUv = fract(planeKm / max(farGrowthExtentKm, 1.0) + 0.5);',
        '  vec2 atlasUv = vec2(col, row) * 0.5 + (vec2(0.5 / 128.0) + localUv * (127.0 / 128.0)) * 0.5;',
        '  return textureLod(farGrowthTex, atlasUv, 0.0);',
        '}',
        'float volSampleCurtainSlotLod(vec2 planeKm, int slot, float lod, float sinL) {',
        '  float bKm = slot == 0 ? farBaseKm.x : slot == 1 ? farBaseKm.y : slot == 2 ? farBaseKm.z : farBaseKm.w;',
        '  float tauV = slot == 0 ? farTauV.x : slot == 1 ? farTauV.y : slot == 2 ? farTauV.z : farTauV.w;',
        '  if (bKm < -0.5 || tauV <= 1e-4) return 1.0;',
        '  float dp = slot == 0 ? farDensPow.x : slot == 1 ? farDensPow.y : slot == 2 ? farDensPow.z : farDensPow.w;',
        '  float cFb = slot == 0 ? farCoverFb.x : slot == 1 ? farCoverFb.y : slot == 2 ? farCoverFb.z : farCoverFb.w;',
        '  float lCol = slot == 0 ? farLutCol.x : slot == 1 ? farLutCol.y : slot == 2 ? farLutCol.z : farLutCol.w;',
        '  vec2 wDr = slot == 0 ? vec2(farDriftU.x, farDriftV.x) : slot == 1 ? vec2(farDriftU.y, farDriftV.y) : slot == 2 ? vec2(farDriftU.z, farDriftV.z) : vec2(farDriftU.w, farDriftV.w);',
        '  vec2 dKm = slot == 0 ? vec2(farDriftKmU.x, farDriftKmV.x) : slot == 1 ? vec2(farDriftKmU.y, farDriftKmV.y) : slot == 2 ? vec2(farDriftKmU.z, farDriftKmV.z) : vec2(farDriftKmU.w, farDriftKmV.w);',
        '  vec2 mDr = slot == 0 ? vec2(farMacroDriftU.x, farMacroDriftV.x) : slot == 1 ? vec2(farMacroDriftU.y, farMacroDriftV.y) : slot == 2 ? vec2(farMacroDriftU.z, farMacroDriftV.z) : vec2(farMacroDriftU.w, farMacroDriftV.w);',
        '  vec4 wM = farWeatherMask[slot];',
        '  if (dot(wM, vec4(1.0)) <= 0.5) return 1.0;',
        '  vec4 mM = farMacroMask[slot];',
        '  vec2 wUv = planeKm / max(farTileKm, 0.5) + wDr;',
        '  float fA = dot(textureLod(farWeatherTex, wUv + farLife.xy, lod), wM);',
        '  float fB = fA;',
        '  if (farLifeW > 0.0) fB = dot(textureLod(farWeatherTex, wUv + farLife.zw, lod), wM);',
        '  float dens = farLifeW > 0.0 ? genusSheetMix(vec4(fA), vec4(fB), vec4(farLifeW)).x : fA;',
        '  vec2 wUvB = genusSheetB((planeKm + dKm) / max(farTileKm, 0.5));',
        '  float fBA = dot(textureLod(farWeatherTex, wUvB + farLife.xy, lod), wM);',
        '  float fBB = fBA;',
        '  if (farLifeW > 0.0) fBB = dot(textureLod(farWeatherTex, wUvB + farLife.zw, lod), wM);',
        '  float densB = farLifeW > 0.0 ? genusSheetMix(vec4(fBA), vec4(fBB), vec4(farLifeW)).x : fBA;',
        '  dens = genusSheetMix(vec4(dens), vec4(densB), vec4(genusSheetW(planeKm + dKm))).x;',
        '  if (farLsAmt > 0.0) dens = pow(clamp(dens, 0.0, 1.0), exp(-farLsAmt * 0.85 * (2.0 * farLsField(planeKm + dKm) - 1.0)));',
        '  if (farMacroOn > 0.5) {',
        '    vec2 mUv = (planeKm + mDr) / max(farMacroExtentKm, 1.0) + 0.5;',
        '    float mCov = cFb;',
        '    if (mUv.x >= 0.0 && mUv.x <= 1.0 && mUv.y >= 0.0 && mUv.y <= 1.0) mCov = dot(farMacroPairAt(mUv, farMacroMix), mM);',
        '    if (lCol >= -0.5) {',
        '      vec4 sVec = farMacroLutVec(mCov);',
        '      float gMS = lCol < 0.5 ? sVec.x : lCol < 1.5 ? sVec.y : lCol < 2.5 ? sVec.z : sVec.w;',
        '      dens = clamp((dens - gMS) / max(1.0 - gMS, 1e-3), 0.0, 1.0);',
        '    } else {',
        '      dens *= mCov;',
        '    }',
        '  }',
        '  float isIce = slot == 0 ? farIce.x : slot == 1 ? farIce.y : slot == 2 ? farIce.z : farIce.w;',
        '  float growTauMul = 1.0;',
        '  if (farGrowthOn > 0.5 && farGrowthStrength > 0.001 && isIce < 0.5 && dens > 0.002) {',
        '    float gEnv = 1.0 - smoothstep(0.65 * farGrowthExtentKm, 1.35 * farGrowthExtentKm, length(planeKm));',
        '    float gMix = clamp(farGrowthStrength * gEnv * smoothstep(0.0, 0.08, dens), 0.0, 0.85);',
        '    if (gMix > 0.001) {',
        '      vec4 gr = volSampleGrowthSlot(planeKm, slot);',
        '      float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r));',
        '      dens = clamp(mix(dens, mix(dens, gr.g, 0.58) * dryCut, gMix), 0.0, 1.0);',
        '      float wLift = max(0.0, (gr.b - 0.5) * 2.0);',
        '      growTauMul = 1.0 + (0.20 * wLift + 0.32 * gr.a) * gMix;',
        '    }',
        '  }',
        '  if (dens <= 0.005) return 1.0;',
        '  return cloudGroundTrans(dens, tauV * growTauMul, dp, isIce, sinL);',
        '}',
        'float volSampleCurtainSlot(vec2 planeKm, int slot, float sinL) { return volSampleCurtainSlotLod(planeKm, slot, 0.0, sinL); }',
      ]),
      ...(IS_WEB ? [] : [
      // 지표면(땅·물·건물 옥상/외벽) 3D 위치 worldPosKm에서 광원(sunDirection) 또는 반사 방향(reflDir)으로 광선을 쏘아
      // 실제 3D 구름 슬랩(슬롯 0..3)을 통과하는 국소 구름 투과율(0..1)을 계산합니다.
      'float volEvalSurfaceCloudTrans(vec3 worldPosKm, vec3 upDir, vec3 lightDir) {',
      '  if (farWeatherOn < 0.5) return 1.0;',
      '  float sinL = dot(lightDir, upDir);',
      '  float slabW = smoothstep(-0.00468, 0.00468, sinL);',
      '  float globalTr = 1.0; if (slabW < 0.999) { vec3 gA = volAirAt(worldPosKm - vCameraPosition); globalTr = 1.0 - max(gA.x, gA.z); }',
      '  if (slabW <= 0.001) return globalTr;',
      '  float hSurfKm = max(0.0, length(worldPosKm) - 6360.0);',
      '  float muL = max(sinL, 0.02);',
      '  float tr = 1.0;',
      '  for (int sl = 0; sl < 4; sl++) {',
      '    float bKm = sl == 0 ? farBaseKm.x : sl == 1 ? farBaseKm.y : sl == 2 ? farBaseKm.z : farBaseKm.w;',
      '    float thKm = sl == 0 ? farThickKm.x : sl == 1 ? farThickKm.y : sl == 2 ? farThickKm.z : farThickKm.w;',
      '    float tv = sl == 0 ? farTauV.x : sl == 1 ? farTauV.y : sl == 2 ? farTauV.z : farTauV.w;',
      '    float hCloudKm = bKm + 0.35 * max(thKm, 0.2);',
      '    if (bKm >= -0.2 && tv > 1e-4 && hCloudKm > hSurfKm + 0.03) {',
      '      float dh = hCloudKm - hSurfKm;',
      '      float tKm = min((sqrt(max(0.0, sinL * sinL + 2.0 * dh / 6360.0)) - max(sinL, 0.0)) * 6360.0, 65.0);',
      '      vec3 dRel = (worldPosKm + lightDir * tKm) - farOriginKm;',
      '      vec2 planeKm = vec2(dot(dRel, farEast), dot(dRel, farNorth));',
      '      tr *= volSampleCurtainSlot(planeKm, sl, muL);',
      '    }',
      '  }',
      '  return mix(globalTr, tr, slabW);',
      '}', ...VOL_SURFACE_CLOUD_SOFT_GLSL,
      ]),
      // 구름·지형·건물·안개 공통 단일 격자(groundGrainCell) 십자(+) 도트 스티플 질감 함수: 원거리 구름·3D 구름·건물·지형의 도트 크기를 1:1로 통일합니다.
      'float volCrossStipple(vec2 fragXY) {',
      '  float cellDiv = 1.0;',
      '  vec2 cP0 = floor(fragXY / cellDiv);',
      '  float hC0 = fract(52.9829189 * fract(0.06711056 * cP0.x + 0.00583715 * cP0.y));',
      '  float hL0 = fract(52.9829189 * fract(0.06711056 * (cP0.x - 1.0) + 0.00583715 * cP0.y));',
      '  float hR0 = fract(52.9829189 * fract(0.06711056 * (cP0.x + 1.0) + 0.00583715 * cP0.y));',
      '  float hD0 = fract(52.9829189 * fract(0.06711056 * cP0.x + 0.00583715 * (cP0.y - 1.0)));',
      '  float hU0 = fract(52.9829189 * fract(0.06711056 * cP0.x + 0.00583715 * (cP0.y + 1.0)));',
      '  float impC0 = smoothstep(0.68, 0.96, hC0) - smoothstep(0.68, 0.96, 1.0 - hC0);',
      '  float impArm0 = (smoothstep(0.68, 0.96, hL0) - smoothstep(0.68, 0.96, 1.0 - hL0))',
      '                + (smoothstep(0.68, 0.96, hR0) - smoothstep(0.68, 0.96, 1.0 - hR0))',
      '                + (smoothstep(0.68, 0.96, hD0) - smoothstep(0.68, 0.96, 1.0 - hD0))',
      '                + (smoothstep(0.68, 0.96, hU0) - smoothstep(0.68, 0.96, 1.0 - hU0));',
      '  return clamp(impC0 * 0.95 + impArm0 * 0.65, -1.35, 1.35);',
      '}',
      'void volEvalAerosolCurtain(vec3 camPosKm, vec3 rayDir, vec3 upDir, vec3 sunDir, float maxDistKm, float terShKm, out float outLit, out float outContrast) {',
      '  float effShade = airShadeR;',
      '  float meanT = clamp(1.0 - 0.78 * effShade, 0.08, 0.95);',
      '  outLit = meanT; outContrast = 0.0;',
      '  float sinSun = dot(sunDir, upDir);',
      // 인위적인 계단 조건문 대신, 태양 고도 광량 × 구름 틈새 대비(brokenW) × 연무 가시성(aerosolW)으로 연속적인 빛커튼 유효 세기(curtainStrength)를 구하고,
      // 이 세기에 비례해 샘플링 걸음 수(stepsF = 8.0 * curtainStrength, 8 → … → 0) 자체가 연속적으로 줄어들어 빛이 사라지면 루프 연산도 저절로 0회가 되게 합니다.
      '  float sunW = smoothstep(-0.00468, 0.00468, sinSun);',
      '  float brokenW = farWeatherOn > 0.5 ? smoothstep(0.02, 0.18, effShade) * smoothstep(0.95, 0.68, effShade) * (1.0 - smoothstep(10.0, 12.0, cloudAirBaseKm)) : 0.0;',
      '  float ridgeW = clamp(terShKm / 0.35, 0.0, 1.0) * (1.0 - effShade * 0.85);',
      '  float aerosolW = smoothstep(0.012, 0.18, hazeP.x);',
      '  float curtainStrength = sunW * max(brokenW, ridgeW) * aerosolW;',
      '  float stepsF = 8.0 * curtainStrength;',
      '  int nSteps = int(ceil(stepsF));',
      '  if (nSteps <= 0) return;',
      '  int pSlot = -1;',
      '  float pBaseKm = clamp(cloudAirBaseKm, 0.25, 4.5);',
      ...(IS_WEB ? [
        '  float pTauV = 0.0, pDp = 1.0;',
        '  vec2 pWDr = vec2(0.0);',
        '  vec4 pWM = vec4(0.0);',
        '  if (nSteps > 0 && brokenW > 0.001) {',
        '    if (farBaseKm.w >= 0.05 && farBaseKm.w <= 6.5 && farTauV.w > 0.08) { pSlot = 3; pBaseKm = farBaseKm.w; pTauV = farTauV.w; pDp = farDensPow.w; pWDr = vec2(farDriftU.w, farDriftV.w); pWM = farWeatherMask[3]; }',
        '    else if (farBaseKm.z >= 0.05 && farBaseKm.z <= 6.5 && farTauV.z > 0.08) { pSlot = 2; pBaseKm = farBaseKm.z; pTauV = farTauV.z; pDp = farDensPow.z; pWDr = vec2(farDriftU.z, farDriftV.z); pWM = farWeatherMask[2]; }',
        '    else if (farBaseKm.y >= 0.05 && farBaseKm.y <= 6.5 && farTauV.y > 0.08) { pSlot = 1; pBaseKm = farBaseKm.y; pTauV = farTauV.y; pDp = farDensPow.y; pWDr = vec2(farDriftU.y, farDriftV.y); pWM = farWeatherMask[1]; }',
        '    else if (farBaseKm.x >= 0.05 && farBaseKm.x <= 6.5 && farTauV.x > 0.08) { pSlot = 0; pBaseKm = farBaseKm.x; pTauV = farTauV.x; pDp = farDensPow.x; pWDr = vec2(farDriftU.x, farDriftV.x); pWM = farWeatherMask[0]; }',
        '  }',
      ] : [
        '  if (nSteps > 0 && brokenW > 0.001) {',
        '    for (int sl = 3; sl >= 0; sl--) {',
        '      float b = sl == 0 ? farBaseKm.x : sl == 1 ? farBaseKm.y : sl == 2 ? farBaseKm.z : farBaseKm.w;',
        '      float tv = sl == 0 ? farTauV.x : sl == 1 ? farTauV.y : sl == 2 ? farTauV.z : farTauV.w;',
        '      if (b >= 0.05 && b <= 6.5 && tv > 0.08) { pSlot = sl; pBaseKm = b; break; }',
        '    }',
        '  }',
      ]),
      '  float zCam = max(0.0, length(camPosKm) - 6360.0);',
      '  float sinV = dot(rayDir, upDir);',
      '  float spanKm = clamp(min(maxDistKm, 16.0), 0.35, 16.0);',
      '  float muS = max(sinSun, 0.035);',
      // 표본 거리는 모든 화소가 같음(구간 가운데). 화면 칸마다 난수로 흔들면 이력 버퍼가 없는 이 단계에서는 평균되지 않고
      // 구름 밑면을 넘는 칸 · 안 넘는 칸이 갈려 하늘에 고정된 점무늬가 됐음(2026-12-26, 싱가포르 비 하늘).
      '  float wSum = 0.0, litSum = 0.0, litSqSum = 0.0;',
      '  float denom = max(1.0, stepsF);',
      '  for (int k = 0; k < 8; k++) {',
      '    if (k >= nSteps) break;',
      '    float stepWeight = clamp(stepsF - float(k), 0.0, 1.0);',
      '    float uStep = (float(k) + 0.5) / denom;',
      '    float sKm = spanKm * (uStep * uStep * 0.65 + uStep * 0.35);',
      '    float hKm = max(0.0, zCam + sKm * sinV + (sKm * sKm) / 12720.0);',
      '    float w = exp(-hKm / 1.35) * (0.45 + 0.90 * uStep) * stepWeight;',
      '    float stepVis = sKm >= terShKm ? 1.0 : smoothstep(max(0.0, terShKm - 0.35), terShKm + 0.05, sKm);',
      '    if (stepVis > 0.01 && pSlot >= 0) {',
      '      float dh = pBaseKm - hKm;',
      '      if (dh > -0.35) {',
      '        float tSunKm = clamp(max(0.0, dh) / muS, 0.0, 48.0);',
      // 한 걸음이 구름 평면에서 지나가는 거리(footD × 걸음 길이)의 1/8 만큼만 미리 흐린 밉을 읽음 — 구름 그림자 경계가 걸음마다 줄로 서지 않게.
      // 32 걸음 기준과 비교(맥북, 4장면): 상위 1 % 화소 차 ≤ 3/255. 걸음 전체 폭으로 흐리면 운량으로 자르기 전에 뭉개져 13/255 까지 어긋남.
      '        vec3 footD = (rayDir - upDir * sinV) - (sunDir - upDir * sinSun) * (sinV / muS);',
      '        float stepKm = spanKm * (1.3 * uStep + 0.35) / denom;',
      '        float stepLod = clamp(log2(max(length(footD) * stepKm * 0.125, 1e-4) * 256.0 / max(farTileKm, 0.5)), 0.0, 6.0);',
      '        vec3 hit = camPosKm + rayDir * sKm + sunDir * tSunKm;',
      '        vec3 dRel = hit - farOriginKm;',
      '        vec2 planeKm = vec2(dot(dRel, farEast), dot(dRel, farNorth));',
      ...(IS_WEB ? [
        '        float tr = 1.0;',
        '        if (dot(pWM, vec4(1.0)) > 0.5) {',
        '          float cDens = dot(textureLod(farWeatherTex, planeKm / max(farTileKm, 0.5) + pWDr + farLife.xy, stepLod), pWM);',
        '          if (cDens > 0.005) tr = cloudGroundTrans(cDens, pTauV, pDp, 0.0, muS);',
        '        }',
      ] : [
        '        float tr = volSampleCurtainSlotLod(planeKm, pSlot, stepLod, muS);',
        '        if (pSlot > 0) {',
        '          float bUpper = pSlot == 3 ? farBaseKm.z : pSlot == 2 ? farBaseKm.y : farBaseKm.x;',
        '          if (bUpper > pBaseKm + 0.3 && bUpper <= 6.8) {',
        '            float tSun2 = clamp(max(0.0, bUpper - hKm) / muS, 0.0, 55.0);',
        '            vec3 dRel2 = (camPosKm + rayDir * sKm + sunDir * tSun2) - farOriginKm;',
        '            tr *= volSampleCurtainSlotLod(vec2(dot(dRel2, farEast), dot(dRel2, farNorth)), pSlot - 1, stepLod, muS);',
        '          }',
        '        }',
      ]),
      '        stepVis *= mix(1.0, tr, smoothstep(-0.35, 0.0, dh));',   // 표본이 밑면을 지나는 자리에서 뚝 끊기지 않게
      '      }',
      '    }',
      '    wSum += w;',
      '    litSum += w * stepVis;',
      '    litSqSum += w * stepVis * stepVis;',
      '  }',
      '  float rawLit = wSum > 1e-5 ? litSum / wSum : meanT;',
      '  float blendW = clamp(stepsF, 0.0, 1.0);',
      '  outLit = mix(meanT, rawLit, blendW);',
      '  float varLit = max(0.0, (wSum > 1e-5 ? litSqSum / wSum : meanT * meanT) - rawLit * rawLit);',
      '  outContrast = ((outLit - meanT) + sqrt(varLit) * 0.45) * curtainStrength;',
      '}',
      'uniform vec3 cityTerrainIrr;',
      'uniform vec3 cityUplightIrr;',
      'uniform vec3 nightAmbientIrr;',
      'uniform vec3 cityAir;',
      'uniform float cityAirOn;',
      'uniform float nightDark;',
      USE_CITY_AZ_TEX ? 'uniform sampler2D cityAzTex;' : 'uniform float cityAz[36];',
      'uniform float cityAzOn;',
      'float volCityAzGain(vec3 rd) {',
      '  if (cityAzOn < 0.5) return 1.0;',
      '  float cSin = dot(rd, normalize(vCameraPosition));',
      '  vec2 cHoriz = vec2(dot(rd, cityEast), dot(rd, cityNorth));',
      '  float horizLen = length(cHoriz);',
      '  float horizW = (1.0 - smoothstep(0.04, 0.36, abs(cSin))) * smoothstep(0.35, 0.75, horizLen);',
      '  if (horizW <= 1e-4) return 1.0;',
      ...(USE_CITY_AZ_TEX ? [
        '  float cU = mod(degrees(atan(cHoriz.x, cHoriz.y)) + 360.0, 360.0) / 360.0;',
        '  float cAz = textureLod(cityAzTex, vec2(cU, 0.5), 0.0).r;',
      ] : [
        '  float cA = mod(degrees(atan(cHoriz.x, cHoriz.y)) + 360.0, 360.0) / 10.0 - 0.5;',
        '  int cI = int(floor(cA)); float cU = cA - floor(cA);',
        '  float cS = cU * cU * (3.0 - 2.0 * cU);',
        '  int cI0 = cI < 0 ? cI + 36 : (cI >= 36 ? cI - 36 : cI);',
        '  int cI1 = cI0 + 1 >= 36 ? 0 : cI0 + 1;',
        '  float cAz = mix(cityAz[cI0], cityAz[cI1], cS);',
      ]),
      '  return mix(1.0, cAz, horizW);',
      '}',
      head.replace('void mainImage(', 'void volBaseImage('),
    ].join('\n'));
    src = src.replace(skyA, [
      // 구름이 없으면(겹칠 층이 아직 없음) 불투명도 0 — 아래 HAS_OVERLAY 가 있으면 그 알파로 바뀝니다.
      '    if (moonIrrRatio > 1e-10) { vec3 mSkyT; outputColor.rgb += max(GetSkyRadiance(vCameraPosition, rayDirection, 0.0, moonDirection, mSkyT), vec3(0.0)) * (moonIrrRatio * vec3(1.10, 0.98, 0.84)); } outputColor.rgb *= hdrBufGain; outputColor.a = cloudAlphaOut > 0.5 ? 0.0 : 1.0;',
      '    if (terrainDistOn > 0.5) {',
      // 땅 알갱이(groundGrain): 전경(<2km)과 능선·건물 실루엣은 1.0 반경으로 흩뿌리고, 먼 산·건물 내부는 거리에 비례해 반경(1.0→0.25)을 줄여 원근감을 유지합니다.
      '      vec4 vtDist0 = textureLod(terrainDist, uv, 0.0);',
      '      float vtKm0 = terrainDistDecodeKm(vtDist0);',
      '      float vtIsBld0 = (vtDist0.b > 0.25 && vtDist0.b <= 0.5) ? 1.0 : 0.0;',
      '      float vtGrainR = vtKm0 >= 1e8 ? 0.75 : mix(0.24, 0.75, exp(-max(vtKm0 - 1.5, 0.0) / 4.5));',
      '      vtGrainR *= mix(1.0, 0.55, vtIsBld0);',
      '      vec2 vtUv = groundGrain > 0.5 ? volGrainUv(uv, vtGrainR, 0.0) : uv;',
      '      vec4 vtDistRaw = textureLod(terrainDist, vtUv, 0.0);',
      // 건물 · 땅 · 바다 화소인데 흩어진 표본이 하늘이거나 다른 표면 종류이면 원래 화소를 씁니다 — 윤곽 번짐 및 하늘 비침 방지.
      '      if (groundGrain > 0.5 && vtKm0 < 1e8 && (terrainDistDecodeKm(vtDistRaw) >= 1e8 || abs(vtDistRaw.b - vtDist0.b) > 0.15)) {',
      '        vtDistRaw = vtDist0; vtUv = uv;',
      '      }',
      '      float vtKm = terrainDistDecodeKm(vtDistRaw);',
      '      if (vtKm < 1e8) {',
      '        outputColor.rgb = vec3(0.0);',
      // §129 지형 빛 판: 알베도(rgb)·햇빛 몫(a) 위에 legacy 의 해·하늘 조도와 대기 원근을 하늘과 같은 값으로 입힙니다.
      // 하늘 조도는 수평면(위를 봄) 몫, 해는 원반을 마주한 조도 × 지형 셰이더의 ndl·그림자. 지형은 불투명(알파 1).
      '        if (terrainLitOn > 0.5) {',
      ...(IS_WEB ? [
      '          if (surfaceShadingOn > 0.5) {',
      '            vec4 vs = textureLod(surfaceShadingTex, uv, 0.0);',
      '            outputColor.rgb = vs.rgb;',
      '            outputColor.a = 1.0;',
      '            volSurfaceT = clamp(vs.a, 0.0, 1.0);',
      '            volTerrainLitHit = 1.0;',
      '          }',
      ] : [
      '          vec4 vtLit = textureLod(terrainLit, vtUv, 0.0);',
      // §157 지형 빛 판은 출력이 둘: 0 = sqrt(알베도)·해 몫, 1 = 하늘빛 몫(AO·반구)·젖음·구름을 뚫은 햇빛(terrainLook.ts).
      '          vec3 vtAlb = vtLit.rgb * vtLit.rgb;',
      '          vec4 vtL2 = textureLod(terrainLit2, vtUv, 0.0);',
      `          float vtAmb = vtL2.r * ${LIT2_AMB_RANGE.toFixed(2)}, vtWet = vtL2.g, vtFill = vtL2.b;`,
      '          vec3 vtP = vCameraPosition + rayDirection * vtKm;',
      // 땅 알갱이: 이웃 표본의 거리를 이 화소 시선에 대면 먼 표본이 대기 바닥(6360 km) 아래로 갈 수 있음 — 바닥 위로 올립니다.
      '          if (groundGrain > 0.5) vtP = normalize(vtP) * max(length(vtP), 6360.002);',
      '          vec3 vtUp = normalize(vtP);',
      '          vec3 vtSky, vtSkyUnused;',
      '          GetSunAndSkyIrradiance(vtP, vtUp, sunDirection, vtSky);',
      '          vec3 vtSun = GetSunAndSkyIrradiance(vtP, sunDirection, sunDirection, vtSkyUnused); if (moonIrrRatio > 1e-10) { vec3 mVtSky, mVtUnused; GetSunAndSkyIrradiance(vtP, vtUp, moonDirection, mVtSky); vec3 mVtSun = GetSunAndSkyIrradiance(vtP, moonDirection, moonDirection, mVtUnused); vtSky += (mVtSky + mVtSun * max(0.0, dot(vtUp, moonDirection)) * 0.65) * (moonIrrRatio * vec3(1.10, 0.98, 0.84)); } vtSky *= hdrBufGain; vtSun *= hdrBufGain;',
      // 3D 볼륨 구름 그림자(땅·물·건물): 표면 3D 위치 vtP에서 태양(또는 달) 방향 sunDirection으로 구름층을 투사한 실제 국소 구름 투과율(vtCloudT)을 평가합니다.
      // 지형/건물/바다 패스에 일괄 반영되어 있던 광역 평균 구름 투과율(avgMeanT) 대비 국소 비율(vtCloudRel)로 복원·변조해,
      // 구름 덩어리 그림자가 산 능선, 들판, 바다 수면과 윤슬, 도심 건물 옥상과 외벽 위를 구름 이동과 1:1로 동기화되어 흘러가게 합니다.
      '          vec3 vtAir = volAirAt(rayDirection * vtKm);',
      '          float vtCloudT = volEvalSurfaceCloudTransSoft(vtP, vtUp, sunDirection);',
      '          volTerrainCloudT = vtCloudT;',
      '          float vtCloudEffT = farWeatherOn > 0.5 ? vtCloudT : 1.0 - max(vtAir.x, vtAir.z);',
      '          float vtLocalCloudy = clamp(1.0 - vtCloudEffT, 0.0, 1.0);',
      '          if (vtDistRaw.b < 0.25) { vec3 vtTc = mix(skyTintA, skyTintB, vtDistRaw.a), vtTf = mix(skyTintA, skyTintB, skyTintFlat); vec3 vtL = vec3(0.2126, 0.7152, 0.0722); vtSky *= (vtTc / max(dot(vtTc, vtL), 1e-4)) / max(vtTf / max(dot(vtTf, vtL), 1e-4), vec3(1e-4)); }', '          vtSky = cloudGroundSky(vtSky, vtLocalCloudy, vtAir.x);', // 2026-12-18 방위별 하늘 색(terrainSkyDir.ts): 지형 · 먼 지형(B<0.25)은 거리 판 A 의 색 위치로 하늘 조도 색을 기울임 — 평지 · 막힘 없음 = 1, 밝기는 그대로(휘도 1 로 맞춘 색 비).
      '          float vtWaterW = vtDistRaw.b > 0.5 ? clamp((vtDistRaw.b - 0.505) / 0.495, 0.0, 1.0) : 0.0;',
      '          vec3 vtRad = vec3(0.0);',
      '          vec3 vtWaterRad = vec3(0.0);',
      '          if (vtWaterW > 0.005) {',
      // 바다·강·호수(B=1): 바람 연동 다중 옥타브 파도 법선(nWave)·프레넬·하늘/구름 반사·윤슬·강풍 포말
      '            float cosV = max(0.02, -dot(rayDirection, vtUp));',
      '            vec3 nWave; float waveCrest;',
      '            volWaterWaveSurface(vtP, vtUp, seaSlopeVar, vtKm, waterWind, nWave, waveCrest);',
      '            float cosVWave = max(0.02, -dot(rayDirection, nWave));',
      '            float F = 0.02 + 0.98 * pow(1.0 - mix(cosV, cosVWave, 0.65), 5.0);',
      '            vec3 reflDir = reflect(rayDirection, nWave);',
      '            float rUpW = dot(reflDir, vtUp); if (rUpW < 0.015) reflDir = normalize(reflDir + vtUp * (0.015 - rUpW));',
      '            vec3 nSun = normalize(sunDirection);',
      '            vec3 tRefl;',
      '            vec3 refl = GetSkyRadiance(vtP, reflDir, 0.0, sunDirection, tRefl); if (moonIrrRatio > 1e-10) { vec3 mReflT; refl += max(GetSkyRadiance(vtP, reflDir, 0.0, moonDirection, mReflT), vec3(0.0)) * (moonIrrRatio * vec3(1.10, 0.98, 0.84)); } refl *= hdrBufGain;',
      '            float seaSunBlock = clamp(1.0 - vtCloudEffT, 0.0, 1.0);',
      `            bool seaFullRefl = farSoftShadow > 0.5 && vtKm <= ${IS_WEB ? '28.0' : '12.0'};`,
      '            float reflCloudA = clamp(max(vtLocalCloudy, max(vtAir.x, vtAir.z)), 0.0, 1.0);',
      `            if (farWeatherOn > 0.5 && vtKm <= ${IS_WEB ? '28.0' : '12.0'}) reflCloudA = clamp(1.0 - volEvalSurfaceCloudTrans(vtP, vtUp, reflDir), 0.0, 1.0);`,
      '            float seaOvercast = reflCloudA;',
      '            if (seaFullRefl && seaSunBlock > 0.01) {',
      '              vec3 sunHor = sunDirection - vtUp * dot(sunDirection, vtUp);',
      '              float sunHorL = length(sunHor);',
      '              if (sunHorL > 1e-3) {',
      '                vec3 perpDir = normalize(cross(vtUp, sunHor / sunHorL));',
      '                vec3 reflHor = reflDir - vtUp * dot(reflDir, vtUp);',
      '                vec3 sideDir = normalize(perpDir * length(reflHor) + vtUp * dot(reflDir, vtUp));',
      '                vec3 tSide;',
      '                vec3 sideRefl = GetSkyRadiance(vtP, sideDir, 0.0, sunDirection, tSide) * hdrBufGain;',
      '                float glareMask = smoothstep(0.35, 0.96, dot(reflDir, nSun));',
      '                refl = mix(refl, sideRefl, seaSunBlock * glareMask);',
      '              }',
      '            }',
      '            float sunElevSin = dot(vtUp, nSun);',
      '            vec3 clearRefl = mix(refl, vec3(dot(refl, vec3(0.2126, 0.7152, 0.0722))), 0.75 * seaOvercast);',
      '            clearRefl *= mix(1.0, clamp(vtAir.y, 0.05, 1.0), seaOvercast);',
      '            float dRefl = 1e4;',
      '            float hasCloudBase = 1.0 - smoothstep(20.0, 45.0, cloudAirBaseKm);',
      '            float seaCloudReflW = seaOvercast * hasCloudBase;',
      '            if (seaCloudReflW > 0.005) {',
      '              float zCamV = max(0.0, length(vCameraPosition) - 6360.0);',
      '              float zVt = max(0.0, length(vtP) - 6360.0);',
      '              float reflBaseKm = clamp(cloudAirBaseKm + zCamV - zVt, 0.2, 20.0);',
      '              dRefl = clamp((sqrt(cosV * cosV + 2.0 * reflBaseKm / 6360.0) - cosV) * 6360.0, 0.2, 250.0);',
      '              vec3 reflStart = length(vtP) < 6360.002 ? vtUp * 6360.002 : vtP;',
      '              vec3 cloudRefl = volEvalWaterCloudRefl(reflStart, reflDir, vtUp, dRefl, reflCloudA, seaSunBlock) * hdrBufGain;',
      '              refl = mix(clearRefl, cloudRefl, seaCloudReflW);',
      '            } else {',
      '              refl = clearRefl;',
      '            }',
      '            if (hazeOn > 0.5) {',
      '              vec3 rSunE, rSkyE, rT, rL;',
      '              vec2 airRay = vec2(airShadeR, airSkyTR); airShadeR = max(vtAir.x, vtAir.z); airSkyTR = vtAir.y;   // 되비친 하늘은 물 자리의 공기를 지남',
      '              volHazeIrradiance(vtP, vtUp, nSun, rSunE, rSkyE);',
      '              float rZ = max(length(vtP) - 6360.0, 0.0);',
      '              vec2 rPath = mix(volHazePath(rZ, cosV, 1e4, 1.0), volHazePath(rZ, cosV, dRefl, 1.0), seaCloudReflW);',
      '              volEvalHaze(reflDir, vtUp, nSun, rSunE, rSkyE, rPath, volHazeA(rZ), 1.0, rT, rL); airShadeR = airRay.x; airSkyTR = airRay.y;',
      '              refl = refl * rT + rL;',
      '            }',
      `            float ssrMaxDistKm = farSoftShadow > 0.5 ? ${IS_WEB ? '32.0 : 18.0' : '16.0 : 10.0'};`,
      '            float ssrOcc = 0.0;',
      '            float vtSeaTerShKm = volTerrainShadowKm(rayDirection, vtKm + 0.25);',
      '            float seaRidgeSunVis = 1.0 - smoothstep(vtKm - 0.15, vtKm + 0.05, vtSeaTerShKm);',
      '            float seaSunOcc = 0.0;',
      '            if (ssrOn > 0.5 && terrainLitOn > 0.5 && vtKm <= ssrMaxDistKm) {',
      '              vec3 nSsr = normalize(mix(vtUp, nWave, 0.45));',
      '              vec3 ssrDir = reflect(rayDirection, nSsr);',
      '              float ssrFloor = max(-dot(rayDirection, vtUp), 2e-4), ssrUp = dot(ssrDir, vtUp); if (ssrUp < ssrFloor) ssrDir = normalize(ssrDir + vtUp * (ssrFloor - ssrUp));',
      '              vec3 surfRelKm = rayDirection * vtKm;',
      `              float ssrRangeKm = farSoftShadow > 0.5 ? ${IS_WEB ? '36.0 : 22.0' : '20.0 : 14.0'};`,
      `              int ssrSteps = farSoftShadow > 0.5 ? ${IS_WEB ? '20 : 14' : '18 : 14'};`,
      '              float ssrVt = max(vtKm, 0.01);',
      '              float ssrUMax = ssrRangeKm / (ssrRangeKm + ssrVt);',
      '              float ssrTPrev = 0.001;',
      '              bool ssrHit = false;',
      '              float ssrHitT = 0.0;',
      '              vec2 ssrHitUv = vec2(0.0);',
      '              float ssrHitRawX = 0.5;',
      '              vec4 ssrHitDistRaw = vec4(0.0);',
      `              for (int si = 1; si <= ${IS_WEB ? '20' : '18'}; si++) {`,
      '                if (si > ssrSteps) break;',
      '                float uS = float(si) / float(ssrSteps);',
      '                float ssrU = ssrUMax * (uS * uS);',
      '                float ssrT = ssrVt * ssrU / max(1.0 - ssrU, 1e-4);',
      '                vec3 pRel = surfRelKm + ssrDir * ssrT;',
      '                vec4 clip = ssrViewProjKm * vec4(pRel, 1.0);',
      '                if (clip.w <= 0.0) break;',
      '                vec2 hUv = (clip.xy / clip.w) * 0.5 + 0.5;',
      '                if (hUv.x < -0.04 || hUv.x > 1.04 || hUv.y < 0.001 || hUv.y > 0.999) break;',
      '                vec2 sUv = vec2(clamp(hUv.x, 0.001, 0.999), hUv.y);',
      '                vec4 hDRaw = textureLod(terrainDist, sUv, 0.0);',
      '                float sceneKm = terrainDistDecodeKm(hDRaw);',
      '                if (sceneKm < 1e8 && hDRaw.b <= 0.5 && sceneKm >= vtKm - 0.06) {',
      '                  float dDiff = length(pRel) - sceneKm;',
      '                  float stepLen = max(0.008, ssrT - ssrTPrev);',
      '                  float thickKm = max(stepLen * 1.35, max(0.06, ssrT * 0.45));',
      '                  if (hDRaw.b <= 0.25) thickKm = max(thickKm, ssrT * 0.85 + 0.5);',
      '                  if (dDiff > 0.0 && dDiff < thickKm) { ssrHit = true; ssrHitT = ssrT; ssrHitUv = sUv; ssrHitRawX = hUv.x; ssrHitDistRaw = hDRaw; break; }',
      '                  if (dDiff <= 0.0 && -dDiff < thickKm * 0.6) {',
      '                    float tm1 = mix(ssrTPrev, ssrT, 0.65);',
      '                    vec3 pM1 = surfRelKm + ssrDir * tm1;',
      '                    vec4 cM1 = ssrViewProjKm * vec4(pM1, 1.0);',
      '                    if (cM1.w > 0.0) {',
      '                      vec2 uM1 = (cM1.xy / cM1.w) * 0.5 + 0.5;',
      '                      if (uM1.x >= -0.04 && uM1.x <= 1.04 && uM1.y >= 0.001 && uM1.y <= 0.999) {',
      '                        vec2 sM1 = vec2(clamp(uM1.x, 0.001, 0.999), uM1.y);',
      '                        vec4 dM1 = textureLod(terrainDist, sM1, 0.0);',
      '                        float kM1 = terrainDistDecodeKm(dM1);',
      '                        float dd1 = length(pM1) - kM1;',
      '                        if (kM1 < 1e8 && dM1.b <= 0.5 && kM1 >= vtKm - 0.06 && dd1 > 0.0 && dd1 < thickKm) { ssrHit = true; ssrHitT = tm1; ssrHitUv = sM1; ssrHitRawX = uM1.x; ssrHitDistRaw = dM1; break; }',
      '                      }',
      '                    }',
      '                    float tm2 = mix(ssrTPrev, ssrT, 0.35);',
      '                    vec3 pM2 = surfRelKm + ssrDir * tm2;',
      '                    vec4 cM2 = ssrViewProjKm * vec4(pM2, 1.0);',
      '                    if (cM2.w > 0.0) {',
      '                      vec2 uM2 = (cM2.xy / cM2.w) * 0.5 + 0.5;',
      '                      if (uM2.x >= -0.04 && uM2.x <= 1.04 && uM2.y >= 0.001 && uM2.y <= 0.999) {',
      '                        vec2 sM2 = vec2(clamp(uM2.x, 0.001, 0.999), uM2.y);',
      '                        vec4 dM2 = textureLod(terrainDist, sM2, 0.0);',
      '                        float kM2 = terrainDistDecodeKm(dM2);',
      '                        float dd2 = length(pM2) - kM2;',
      '                        if (kM2 < 1e8 && dM2.b <= 0.5 && kM2 >= vtKm - 0.06 && dd2 > 0.0 && dd2 < thickKm) { ssrHit = true; ssrHitT = tm2; ssrHitUv = sM2; ssrHitRawX = uM2.x; ssrHitDistRaw = dM2; break; }',
      '                      }',
      '                    }',
      '                  }',
      '                }',
      '                ssrTPrev = ssrT;',
      '              }',
      '              if (ssrHit) {',
      '                float tLo = ssrTPrev, tHi = ssrHitT;',
      '                for (int bi = 0; bi < 3; bi++) {',
      '                  float tMid = 0.5 * (tLo + tHi);',
      '                  vec3 pMid = surfRelKm + ssrDir * tMid;',
      '                  vec4 clipM = ssrViewProjKm * vec4(pMid, 1.0);',
      '                  if (clipM.w > 0.0) {',
      '                    vec2 uvM = (clipM.xy / clipM.w) * 0.5 + 0.5;',
      '                    if (uvM.x >= -0.04 && uvM.x <= 1.04 && uvM.y >= 0.001 && uvM.y <= 0.999) {',
      '                      vec2 sUvM = vec2(clamp(uvM.x, 0.001, 0.999), uvM.y);',
      '                      vec4 dRawM = textureLod(terrainDist, sUvM, 0.0);',
      '                      float scKmM = terrainDistDecodeKm(dRawM);',
      '                      if (scKmM < 1e8 && dRawM.b <= 0.5 && scKmM >= vtKm - 0.06 && length(pMid) > scKmM) { tHi = tMid; ssrHitT = tMid; ssrHitUv = sUvM; ssrHitRawX = uvM.x; ssrHitDistRaw = dRawM; }',
      '                      else { tLo = tMid; }',
      '                    }',
      '                  }',
      '                }',
      '                vec4 hLit = textureLod(terrainLit, ssrHitUv, 0.0);',
      '                float edgeFadeX = 1.0 - smoothstep(0.015, 0.04, max(-ssrHitRawX, ssrHitRawX - 1.0));',
      '                float edgeFadeY = smoothstep(0.0, 0.015, ssrHitUv.y) * smoothstep(1.0, 0.94, ssrHitUv.y);',
      '                float edgeFade = edgeFadeX * edgeFadeY;',
      '                float distFade = (1.0 - smoothstep(ssrRangeKm * 0.45, ssrRangeKm, ssrHitT)) * (1.0 - smoothstep(ssrMaxDistKm * 0.60, ssrMaxDistKm, vtKm));',
      '                float ssrFade = edgeFade * distFade;',
      '                if (ssrFade < 0.92) {',
      '                  float invH = 1.0 / max(1.0, float(textureSize(terrainLit, 0).y));',
      '                  float blurDy = invH * mix(1.0, 4.5, 1.0 - ssrFade);',
      '                  vec4 hUp = textureLod(terrainLit, clamp(ssrHitUv + vec2(0.0, blurDy), vec2(0.002), vec2(0.998)), 0.0);',
      '                  vec4 hDn = textureLod(terrainLit, clamp(ssrHitUv - vec2(0.0, blurDy), vec2(0.002), vec2(0.998)), 0.0);',
      '                  hLit = mix(hLit, hLit * 0.5 + (hUp + hDn) * 0.25, clamp((1.0 - ssrFade) * 1.15, 0.0, 0.9));',
      '                }',
      '                vec3 hAlb = hLit.rgb * hLit.rgb;',
      '                vec4 hL2 = textureLod(terrainLit2, ssrHitUv, 0.0);',
      `                float hAmb = hL2.r * ${LIT2_AMB_RANGE.toFixed(2)};`,
      '                float hFill = hL2.b;',
      '                float hIsBld = (ssrHitDistRaw.b > 0.25 && ssrHitDistRaw.b <= 0.5) ? 1.0 : 0.0;',
      '                float hCloudT = farWeatherOn > 0.5 ? volEvalSurfaceCloudTrans(vCameraPosition + surfRelKm + ssrDir * ssrHitT, vtUp, sunDirection) : vtCloudEffT;',
      '                hAmb = mix(hAmb, cloudGroundWallAmb(hAmb, hCloudT), hIsBld);',
      '                float hNight = clamp(nightDark, 0.0, 1.0);',
      '                float hSpatialCity = mix(1.0, hFill, hNight);',
      '                float hAmbCurve = 0.08 + 0.92 * pow(clamp(hAmb, 0.0, 1.5), 1.25);',
      '                float hSunH = max(0.0, sunElevSin);',
      '                vec3 hitRad = hAlb * albedoScale * (1.0 / 3.14159265) * (vtSun * (hLit.a * hCloudT) + (vtSky * cloudGroundSkyMul(hCloudT) + vtSun * (hSunH * hFill * cloudGroundFillMul(hCloudT) * (1.0 - hNight))) * hAmb);',
      '                hitRad += (hAlb * albedoScale * mix(0.24, 1.65, hSpatialCity) + vec3(0.052, 0.038, 0.020) * pow(hSpatialCity, 1.25) * hNight * (1.0 - hIsBld)) * cityTerrainIrr * hAmbCurve;',
      '                hitRad += hAlb * albedoScale * nightAmbientIrr * hAmbCurve;',
      ...VOL_WATER_SSR_BLD_LIGHT_GLSL,
      '                float ssrHazeA = hazeOn > 0.5 ? clamp(1.0 - exp(-ssrHitT * (0.025 + 0.14 * hazeP.x)), 0.0, 0.85) : clamp(1.0 - exp(-ssrHitT * 0.02), 0.0, 0.55);',
      '                hitRad = mix(hitRad, refl, ssrHazeA);',
      '                refl = mix(refl, hitRad, clamp(ssrFade * 0.96, 0.0, 0.96));',
      '                ssrOcc = clamp(ssrFade * 0.98, 0.0, 1.0);',
      '              }',
      '              if (seaRidgeSunVis > 0.01 && sunElevSin > -0.00468 && dot(rayDirection, nSun) > 0.10) {',
      '                float sunRangeKm = min(ssrRangeKm, 24.0);',
      '                for (int li = 1; li <= 6; li++) {',
      '                  float uL = float(li) / 6.0;',
      '                  float sunT = 0.02 + sunRangeKm * (uL * uL * uL);',
      '                  vec3 pSun = surfRelKm + nSun * sunT;',
      '                  vec4 clipL = ssrViewProjKm * vec4(pSun, 1.0);',
      '                  if (clipL.w <= 0.0) break;',
      '                  vec2 uvL = (clipL.xy / clipL.w) * 0.5 + 0.5;',
      '                  if (uvL.x < 0.002 || uvL.x > 0.998 || uvL.y < 0.002 || uvL.y > 0.998) break;',
      '                  vec4 dRawL = textureLod(terrainDist, uvL, 0.0);',
      '                  float scKmL = terrainDistDecodeKm(dRawL);',
      '                  if (scKmL < 1e8 && dRawL.b <= 0.5 && scKmL >= vtKm - 0.06 && length(pSun) > scKmL) {',
      '                    float eL = smoothstep(0.0, 0.04, uvL.x) * smoothstep(1.0, 0.96, uvL.x) * smoothstep(0.0, 0.04, uvL.y) * smoothstep(1.0, 0.96, uvL.y);',
      '                    seaSunOcc = max(seaSunOcc, eL);',
      '                    break;',
      '                  }',
      '                }',
      '              }',
      '            }',
      '            float seaSunTerrainVis = seaRidgeSunVis * (1.0 - seaSunOcc);',
      ...VOL_WATER_BODY_GLINT_GLSL,
      '            float seaStippleFade = 1.0 - smoothstep(2.5, 10.0, vtKm);',
      '            vtRad *= 1.0 + volCrossStipple(uv * jitterGrid) * 0.036 * seaStippleFade;',
      '            vtWaterRad = vtRad;',
      '          }',
      '          if (vtWaterW < 0.995) {',
      '            // 해 직달(Lambert × 산 능선 그림자 × 3D 볼륨 구름 그림자 vtCloudRel) + 하늘빛과 구름을 뚫은 확산 햇빛(수평면 몫) × 하늘 보임·사면 방향.',
      '            float vtSunH = max(0.0, dot(vtUp, sunDirection));',
      '            float isBld = (vtDistRaw.b > 0.25 && vtDistRaw.b <= 0.5) ? 1.0 : 0.0;',
      '            // 건물은 vtWet(lit2.g)에 실제 벽면 정규화 높이(0.02..0.90, 옥상 0.98)를 담아 전달합니다.',
      '            float isWall = isBld * (1.0 - step(0.94, vtWet));',
      '            float wallH = isBld > 0.5 ? clamp((vtWet - 0.02) / 0.88, 0.0, 1.0) : 0.0;',
      '            float vtDirectLit = vtLit.a * vtCloudEffT;',
      '            float nightMask = clamp(nightDark, 0.0, 1.0);',
      '            float vtFillLocal = vtFill * (1.0 - nightMask);',
      '            float spatialCity = mix(1.0, vtFill, nightMask);',
      '            vtAmb = mix(vtAmb, cloudGroundWallAmb(vtAmb, vtCloudEffT), isWall);',
      '            float ambCurve = 0.08 + 0.92 * pow(clamp(vtAmb, 0.0, 1.5), 1.25);',
      '            float contactAo = mix(1.0, mix(0.70, 1.0, smoothstep(0.0, 0.42, wallH)), isWall);',
      '            float vtSkyCloudMod = cloudGroundSkyMul(vtCloudEffT);',
      '            float vtFillCloudMod = cloudGroundFillMul(vtCloudEffT);',
      '            vec3 groundBounce = (vtSky * vtSkyCloudMod + vtSun * vtSunH * vtCloudEffT) * 0.12 * (1.0 - 0.50 * wallH) * isWall;',
      '            vtRad = vtAlb * albedoScale * (1.0 / 3.14159265) * (vtSun * vtDirectLit + ((vtSky * vtSkyCloudMod + vtSun * vtSunH * vtFillLocal * vtFillCloudMod) * vtAmb + groundBounce) * contactAo);',
      // 야간 스카이글로우 간접광과 자연 야간광(별빛·달·박명 전환)을 중복 없이 적용
      '            vtRad += (vtAlb * albedoScale * mix(0.24, 1.65, spatialCity) + vec3(0.052, 0.038, 0.020) * pow(spatialCity, 1.25) * nightMask * (1.0 - isBld)) * cityTerrainIrr * ambCurve * contactAo * hdKeep(6.0);',
      '            vtRad += vtAlb * albedoScale * nightAmbientIrr * ambCurve * contactAo * hdKeep(6.0);',
      '            if (isBld > 0.5) {',
      '              float wallUplight = mix(1.0, 0.35, wallH);',
      '              vtRad += vtAlb * albedoScale * cityUplightIrr * mix(0.30, 1.0, spatialCity) * wallUplight * isWall * hdKeep(6.0);',
      '            }',
      // 젖은 갯벌·모래·내륙 수면(강·호수): 건물이 아닌 실제 지형(isBld < 0.5)에서만 스치는 각 하늘·구름 되비침 및 3D 구름 그림자 윤슬 적용
      '            if (isBld < 0.5 && vtWet > 0.004) {',
      '              float wCosV = max(0.02, -dot(rayDirection, vtUp));',
      '              float wF = 0.02 + 0.98 * pow(1.0 - wCosV, 5.0);',
      `              vec3 wReflDir = vtKm < ${IS_WEB ? '10.0' : '4.0'} ? volWaterRippleReflDir(vtP, vtUp, rayDirection, 0.014, vtKm) : reflect(rayDirection, vtUp);`,
      `              if (vtKm >= ${IS_WEB ? '10.0' : '4.0'}) { float wrUp = dot(wReflDir, vtUp); if (wrUp < 0.015) wReflDir = normalize(wReflDir + vtUp * (0.015 - wrUp)); }`,
      '              vec3 wT;',
      '              vec3 wRefl = GetSkyRadiance(vtP, wReflDir, 0.0, sunDirection, wT); if (moonIrrRatio > 1e-10) { vec3 mWT; wRefl += max(GetSkyRadiance(vtP, wReflDir, 0.0, moonDirection, mWT), vec3(0.0)) * (moonIrrRatio * vec3(1.10, 0.98, 0.84)); } wRefl *= hdrBufGain;',
      // 반사 방향의 구름(지도 한 점)과 그 자리 둘레 평균 중 큰 값: 낮게 볼 때 지도 한 점의 틈만 믿으면 온통 흐린 날 파란 웅덩이가 생김
      '              float wReflCloudA = clamp(max(vtLocalCloudy, vtAir.x), 0.0, 1.0);',
      ...(IS_WEB ? [] : [
        '              if (farWeatherOn > 0.5 && vtKm <= 8.0) wReflCloudA = clamp(max(1.0 - volEvalSurfaceCloudTrans(vtP, vtUp, wReflDir), vtAir.x), 0.0, 1.0);',
      ]),
      `              if (vtKm <= ${IS_WEB ? '20.0' : '8.0'} && wReflCloudA > 0.01 && cloudAirBaseKm < 45.0) {`, // 조작 중에도 구름 되비침(한 번 평가) — 꺼지면 흐린 날 맑은 하늘이 비쳤음
      '                float zCamW = max(0.0, length(vCameraPosition) - 6360.0);',
      '                float zVtW = max(0.0, length(vtP) - 6360.0);',
      '                float wReflBaseKm = clamp(cloudAirBaseKm + zCamW - zVtW, 0.2, 20.0);',
      '                float wDRefl = clamp((sqrt(wCosV * wCosV + 2.0 * wReflBaseKm / 6360.0) - wCosV) * 6360.0, 0.2, 250.0);',
      '                vec3 wReflStart = length(vtP) < 6360.002 ? vtUp * 6360.002 : vtP;',
      '                vec3 wCloudRefl = volEvalWaterCloudRefl(wReflStart, wReflDir, vtUp, wDRefl, wReflCloudA, clamp(1.0 - vtCloudT, 0.0, 1.0)) * hdrBufGain;',
      '                wRefl = mix(wRefl, wCloudRefl, wReflCloudA);',
      '              } else if (wReflCloudA > 0.01) { wRefl = mix(wRefl, (vtSky * vtSkyCloudMod + vtSun * vtSunH * vtFillLocal * vtFillCloudMod) * (1.0 / 3.14159265), wReflCloudA); }', // 8km 밖: 땅 확산광을 주는 고른 흐린 하늘 휘도(÷π)
      '              vtRad = mix(vtRad, wRefl, clamp(wF * vtWet, 0.0, 1.0));',
      // 해의 되비침(윤슬): 젖은 갯벌·내륙 수면에서도 3D 구름 투과율(vtCloudT)로 윤슬을 마스킹해 구름 그늘에서는 윤슬이 사라지고 구름 틈새에서만 반짝입니다.
      '              vec3 wV = -rayDirection;',
      '              vec3 wH = normalize(wV + sunDirection);',
      '              float wCosN = max(dot(wH, vtUp), 1e-3);',
      '              float wTan2 = max(0.0, 1.0 - wCosN * wCosN) / (wCosN * wCosN);',
      '              float wPg = min(exp(-min(wTan2 / 0.035, 50.0)) / (3.14159265 * 0.035 * pow(wCosN, 4.0)), 220.0);',
      '              float wFg = 0.02 + 0.98 * pow(1.0 - clamp(dot(wV, wH), 0.0, 1.0), 5.0);',
      '              float wetSunT = vtDirectLit;',
      '              vtRad += vtSun * min(wetSunT / max(vtSunH, 0.05), 1.0) * wFg * wPg / (4.0 * wCosV) * vtWet * 0.5; if (moonIrrRatio > 1e-10) { vec3 wmD = normalize(moonDirection); float wmEl = dot(vtUp, wmD); if (wmEl > -0.00468) { vec3 wmU; vec3 wmE = GetSunAndSkyIrradiance(vtP, wmD, wmD, wmU) * (moonIrrRatio * hdrBufGain) * vec3(1.10, 0.98, 0.84); vec3 wmH = normalize(wV + wmD); float wmCN = max(dot(wmH, vtUp), 1e-3); float wmT2 = max(0.0, 1.0 - wmCN * wmCN) / (wmCN * wmCN); float wmPg = min(exp(-min(wmT2 / 0.035, 50.0)) / (3.14159265 * 0.035 * pow(wmCN, 4.0)), 220.0); float wmFg = 0.02 + 0.98 * pow(1.0 - clamp(dot(wV, wmH), 0.0, 1.0), 5.0); vtRad += wmE * wmFg * wmPg / (4.0 * wCosV) * vtWet * 0.5 * smoothstep(-0.00468, 0.00468, wmEl); } }',
      '            }',
      '            // 5) 볼륨 구름의 0.5x/0.28x 반해상도 십자(+) 중첩 스티플 질감을 땅 알갱이 켜짐 여부와 무관하게 넓은 건물 벽면·지형 표면에 함께 입혀 매끈한 사각형으로 튀지 않게 합니다.',
      '            float stippleFade = 1.0 - smoothstep(2.4, 8.0, vtKm);',
      '            float crossStipple = volCrossStipple(uv * jitterGrid) * stippleFade;',
      '            float bldCellGrain = 0.0;',
      '            if (groundGrain > 0.5 && isBld > 0.5) {',
      '              vec2 bCell = floor(uv * jitterGrid);',
      '              uvec2 bH = vgPcg(uvec2(ivec2(bCell) + ivec2(8192)));',
      '              float bN = float(bH.x) / 4294967295.0 * 2.0 - 1.0;',
      '              bldCellGrain = bN * (1.0 - smoothstep(1.8, 7.0, vtKm));',
      '            }',
      '            vtRad *= 1.0 + crossStipple * mix(0.042, 0.028, isBld) + bldCellGrain * 0.022;',
      '          }',
      '          if (vtWaterW > 0.005) {',
      '            vtRad = vtWaterW >= 0.995 ? vtWaterRad : mix(vtRad, vtWaterRad, vtWaterW);',
      '          }',
      '          #if defined(TRANSMITTANCE) || defined(INSCATTER)',
      '          vec3 vtT;',
      '          vec3 vtNSun = normalize(sunDirection);',
      '          float vtSunEl = dot(vtUp, vtNSun);',
      '          float vtCosS = dot(rayDirection, vtNSun);',
      '          float vtSunAbove = smoothstep(-0.00468, 0.00468, vtSunEl);',
      '          float vtFwdMask = smoothstep(0.20, 0.85, vtCosS);',
      '          float vtLitFrac = clamp(vtLit.a / max(0.05, vtSunEl), 0.0, 1.0);',
      // 지평선 아래(일출 전/일몰 후) 또는 태양 방향 시선의 지형 앞 공기에서는 Bruneton 단일-Mie 전방 산란 피크를 차폐해 산 앞면이 스포트라이트처럼 빛나지 않게 합니다.
      '          float vtBacklitSh = max(1.0 - vtSunAbove, vtFwdMask);',
      '          float vtShLen = max(min(shadowLength, vtKm), vtKm * clamp(vtBacklitSh, 0.0, 1.0));',
      '          vec3 vtIn = max(GetSkyRadianceToPoint(vCameraPosition, vtP, vtShLen, sunDirection, vtT), vec3(0.0)); if (moonIrrRatio > 1e-10) { vec3 mInT; vtIn += max(GetSkyRadianceToPoint(vCameraPosition, vtP, 0.0, moonDirection, mInT), vec3(0.0)) * (moonIrrRatio * vec3(1.10, 0.98, 0.84)); } vtIn *= hdrBufGain;',
      // 구름층이 지평선 빛을 가릴 때 지형 앞 공기 원근의 푸른 채도는 줄이되, 투과 감쇠(vtT)와 흐린 날 확산 안개(vtIn)는 유지해 먼 산이 검게 죽지 않고 서서히 희미해지게 합니다.
      '          float vtAirBlock = airShadeR;',
      '          if (vtAirBlock > 0.01) {',
      '            float vtInL = dot(vtIn, vec3(0.2126, 0.7152, 0.0722));',
      // 구름 그늘 아래에서는 맑은 하늘 다중산란(vtIn)을 구름 투과율(cloudSkyT)로 직접 눌러 흐린 지평선 하늘 밝기와 맞춥니다.
      '            float vtDiffFloor = clamp(airSkyTR, 0.08, 1.0);',
      '            vtIn = mix(vtIn, mix(vec3(vtInL), vtIn, 0.35), vtAirBlock) * mix(1.0, vtDiffFloor, vtAirBlock);',
      '          }',
      '          #ifdef TRANSMITTANCE',
      '          vtRad *= vtT;',
      '          volSurfaceT = clamp(dot(vtT, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);',
      '          #endif',
      '          #ifdef INSCATTER',
      '          vtRad += vtIn * hdKeep(2.0);',
      '          vtRad += cityTerrainIrr * (0.006 * clamp(nightDark, 0.0, 1.0) * volCityAzGain(rayDirection) * (1.0 - exp(-vtKm * 0.14))) + nightAmbientIrr * (0.006 * (1.0 - exp(-vtKm * 0.10)));',
      '          #endif',
      '          #endif',
      '          outputColor.rgb = vtRad;',
      '          outputColor.a = 1.0;',
      '          volTerrainLitHit = 1.0;',
      ]),
      '        }',
      '      }',
      '    }',
      '    #else // SKY',
    ].join('\n'));
    src = src.replace(ovl, [
      '    #ifdef HAS_OVERLAY',
      '    outputColor.rgb = outputColor.rgb * (1.0 - overlay.a) + overlay.rgb;',
      '    if (cloudAlphaOut > 0.5) outputColor.a = overlay.a;',
      '    #endif // HAS_OVERLAY',
      '    return;',
    ].join('\n'));
    // §146 연무: 원래 mainImage 를 volBaseImage 로 바꿔 두고, 끝에 감싸는 mainImage 를 붙입니다(원본 함수가 셰이더의 마지막이어야 함).
    if (!src.trimEnd().endsWith('}')) throw new Error('volumetricScene: aerial 끝 모양이 달라 연무를 붙일 수 없음');
    src += [
      '',
      'void mainImage(const vec4 inputColor, const vec2 uv, out vec4 outputColor) {',
      '  volBaseImage(inputColor, uv, outputColor);',
      // 100km 너머 2D 평면·원고리 덱 원근 투영: 3D 레이마칭이 100km에서 끊긴 뒤 지평선까지 이어지는 층을 높은 층→낮은 층 순으로 적층합니다.
      '  float fCloudAlpha = 0.0;',
      '  vec3 fCloudRgb = vec3(0.0);',
      '  float fCloudDist = 0.0;',
      '  vec3 mRdShared = normalize(vRayDirection);',
      '  vec3 mUpShared = normalize(vCameraPosition);',
      '  float mSinShared = dot(mRdShared, mUpShared);',
      '  vec4 mOvShared = vec4(0.0);',
      '  #ifdef HAS_OVERLAY',
      '  mOvShared = textureLod(overlayBuffer, uv, 0.0);',
      '  #endif',
      '  float mTerKm0 = 1e9;',
      '  if (terrainDistOn > 0.5) mTerKm0 = terrainDistDecodeKm(textureLod(terrainDist, uv, 0.0));',
      '  float mTerFlag = mTerKm0 < 1e8 ? 1.0 : 0.0;',
      '  {',
      '    vec3 fRd = mRdShared;',
      '    vec3 fUp = mUpShared;',
      '    float fSin = mSinShared;',
      '    float rCam = length(vCameraPosition);',
      '    vec4 fOv = mOvShared;',
      '    float fTer = mTerFlag;',
      // 2026-12-25 흐린 날 하늘(구름 뒤 배경)을 어둡게 · 회색으로 낮추던 규칙(skyCanopy) 삭제: 흐림은 구름의 투과율(fOv.a)만으로 나타냄.
      //   옛 규칙은 구름이 없는 틈에도 최대 95 % 걸려, 낮에도 틈의 하늘이 먹색이 됐음. 파란빛이 새면 구름 불투명도 쪽을 고칠 것.
      ...(IS_WEB ? [] : [
        '    #ifdef VOL_FAR_HORIZON',
        '    float maxFarSin = (farBaseKm.x + farThickKm.x + 1.0) / max(42.0, max(50.0, farCutKm) - 8.0) + 0.02;',
        '    float farTerMerge = fTer > 0.5 ? smoothstep(30.0, 145.0, mTerKm0) : 0.0;',
        '    if (farHorizonOn > 0.5 && (fTer < 0.5 || farTerMerge > 0.002) && fOv.a < 0.995 && farBaseKm.x >= -0.5 && fSin < maxFarSin) {',
        '      vec3 fEvalRd = fRd;',
        '      if (fTer > 0.5) {',
        '        float fHorSin = max(fSin, 0.008);',
        '        vec3 fHorH = fRd - fUp * fSin;',
        '        if (length(fHorH) > 1e-5) fEvalRd = normalize(normalize(fHorH) * sqrt(max(1.0 - fHorSin * fHorSin, 0.0)) + fUp * fHorSin);',
        '      }',
        '      vec3 accRgb = vec3(0.0);',
        '      float accA = 0.0;',
        '      float firstHit = 0.0;',
        '      volEvalFarLayer(vCameraPosition, fEvalRd, rCam, farBaseKm.x, farThickKm.x, farTauV.x, farDensPow.x, farIce.x, farCoverFb.x, farWeatherMask[0], farMacroMask[0], vec2(farDriftU.x, farDriftV.x), vec2(farMacroDriftU.x, farMacroDriftV.x), vec2(farDriftKmU.x, farDriftKmV.x), farLutCol.x, accRgb, accA, firstHit);',
        '      volEvalFarLayer(vCameraPosition, fEvalRd, rCam, farBaseKm.y, farThickKm.y, farTauV.y, farDensPow.y, farIce.y, farCoverFb.y, farWeatherMask[1], farMacroMask[1], vec2(farDriftU.y, farDriftV.y), vec2(farMacroDriftU.y, farMacroDriftV.y), vec2(farDriftKmU.y, farDriftKmV.y), farLutCol.y, accRgb, accA, firstHit);',
        '      volEvalFarLayer(vCameraPosition, fEvalRd, rCam, farBaseKm.z, farThickKm.z, farTauV.z, farDensPow.z, farIce.z, farCoverFb.z, farWeatherMask[2], farMacroMask[2], vec2(farDriftU.z, farDriftV.z), vec2(farMacroDriftU.z, farMacroDriftV.z), vec2(farDriftKmU.z, farDriftKmV.z), farLutCol.z, accRgb, accA, firstHit);',
        '      volEvalFarLayer(vCameraPosition, fEvalRd, rCam, farBaseKm.w, farThickKm.w, farTauV.w, farDensPow.w, farIce.w, farCoverFb.w, farWeatherMask[3], farMacroMask[3], vec2(farDriftU.w, farDriftV.w), vec2(farMacroDriftU.w, farMacroDriftV.w), vec2(farDriftKmU.w, farDriftKmV.w), farLutCol.w, accRgb, accA, firstHit);',
        '      float visA = accA * (1.0 - fOv.a);',
        '      if (visA > 0.004) {',
        '        vec3 effAir = volAirMean(volRegEN(fEvalRd), 0.0, min(firstHit, 350.0)); float effAirShade = max(effAir.x, effAir.z);',
        '        float shKm = effAirShade * min(firstHit, 350.0);',
        '        vec3 tAtm;',
        '        vec3 inAtm = max(GetSkyRadianceToPoint(vCameraPosition, vCameraPosition + fEvalRd * firstHit, shKm, sunDirection, tAtm), vec3(0.0)); if (moonIrrRatio > 1e-10) { vec3 mAtmT; inAtm += max(GetSkyRadianceToPoint(vCameraPosition, vCameraPosition + fEvalRd * firstHit, 0.0, moonDirection, mAtmT), vec3(0.0)) * (moonIrrRatio * vec3(1.10, 0.98, 0.84)); } inAtm *= hdrBufGain;',
        '        if (effAirShade > 0.01) {',
        '          float inL = dot(inAtm, vec3(0.2126, 0.7152, 0.0722));',
        '          float inBlue = clamp((inAtm.b - inAtm.r) / max(inL, 1e-5), 0.0, 1.0);',
        '          inAtm = mix(inAtm, vec3(inL), 0.55 * effAirShade * (0.4 + 0.6 * inBlue)) * mix(1.0, max(0.35, effAir.y), 0.50 * effAirShade);',
        '        }',
        '        accRgb = accRgb * tAtm + inAtm * accA;',
        '        vec3 skyVis = max(outputColor.rgb - fOv.rgb, vec3(0.0));',
        '        vec3 farMerged = fOv.rgb + skyVis * (1.0 - accA) + accRgb * (1.0 - fOv.a);',
        '        if (fTer < 0.5) {',
        '          outputColor.rgb = farMerged;',
        '          fCloudAlpha = visA;',
        '          fCloudRgb = accRgb * (1.0 - fOv.a);',
        '          fCloudDist = firstHit;',
        '          if (cloudAlphaOut > 0.5) outputColor.a = max(outputColor.a, clamp(fOv.a + visA, 0.0, 1.0));',
        '        } else {',
        '          outputColor.rgb = mix(outputColor.rgb, farMerged, farTerMerge);',
        '        }',
        '      }',
        '    }',
        '    #endif',
      ]),
      // 임의 각도 창(+1.8°..-7.0°) 기반 가산 박명 오버레이 제거: Bruneton 구면 다중산란 및 대기 굴절이 박명을 연속 계산합니다.
      '  }',
      // 도시 불빛 하늘(2026-11-13): 맑은 하늘 화소에 지평선 쪽이 밝은 인공 하늘빛. 구름·지형 화소는 뺌(구름 밑면은 구름 패스가 비춤).
      '  if (cityAirOn > 0.5 && mTerFlag < 0.5) {',
      '    float cG = min(1.35, pow(0.85 / (max(mSinShared, 0.0) + 0.16), 0.65)) * (1.0 - 0.72 * smoothstep(0.12, 0.72, max(0.0, mSinShared)));',
      '    cG *= volCityAzGain(mRdShared);',
      '    outputColor.rgb += cityAir * cG * (1.0 - mOvShared.a) * (1.0 - fCloudAlpha) * step(-0.02, mSinShared);',
      '  }',
      // 달 주변 물리 대기 산란을 억지로 깎던 mDamp 제거: 월출 직후 급감광 및 고고도 달 주변 암흑화 원인.
      '  if (hazeOn < 0.5) {',
      '    if (cloudAlphaOut > 0.5) {',
      '      float baseCloudA = clamp(outputColor.a, 0.0, 1.0);',
      '      float keep0 = clamp(volSurfaceT * (1.0 - baseCloudA), 0.0, 1.0);',
      '      outputColor.a = clamp(1.0 - keep0, 0.0, 1.0);',
      '    }',
      '    return;',
      '  }',
      '  vec3 hRd = mRdShared;',
      '  vec3 hUp = mUpShared;',
      '  vec3 hNSun = normalize(sunDirection);',
      '  float hS = mSinShared;',
      '  float hKm = 1e9;',
      '  if (terrainDistOn > 0.5) {',
      '    float k0 = mTerKm0;',
      '    if (groundGrain > 0.5) {',
      '      float hGrainR = k0 >= 1e8 ? 1.0 : mix(0.25, 1.0, exp(-max(k0 - 1.5, 0.0) / 4.5));',
      '      vec2 hUv = volGrainUv(uv, hGrainR, 0.0);',
      '      float kG = terrainDistDecodeKm(textureLod(terrainDist, hUv, 0.0));',
      '      float k = (kG >= 1e8 && k0 < 1e8) ? k0 : kG;',
      '      if (k < 1e8) hKm = k;',
      '    } else if (k0 < 1e8) {',
      '      hKm = k0;',
      '    }',
      '  }',
      // 도트 질감은 땅 · 건물 앞 공기에만. 하늘 · 구름에 곱하면 화면에 고정된 점무늬로 보임(2026-12-26).
      '  float hStipple = hKm < 1e8 ? volCrossStipple(uv * jitterGrid) : 0.0;',
      '  float hGrainMod = clamp(1.0 + hStipple * 0.11, 0.82, 1.18);',
      '  float hSin = max(hS, 0.02);',
      '  float hH = 1.5 * hazeP.x / max(hazeG.z, 1e-4);', // 지표 소광으로 본 등가 두께(km)
      // 2026-11-13 단일 산란을 지수 분포 연무층에서 직접 적분: 햇빛도 그 점까지 연무에 깎임(e^(−τ0·u/μs), u = e^(−h/H)).
      // 하강 시선(고산→바다, 혹은 높은 시점→도시 건물/지면)은 hSin = max(hS, 0.02) 및 지표 경계층 안개 농축 계수(hSurfFog)로
      // 먼 거리 건물과 지면이 거리에 비례해 충분히 안개에 잠기도록 적분합니다(기존 abs(hS)는 하강 시선을 상승 시선으로 오인해 광학 깊이가 1/abs(hS)에서 멈췄음).
      '  float zCam = max(0.0, length(vCameraPosition) - 6360.0);',
      '  float hA0 = volHazeA(zCam);',
      // 맑은 날 가까운 지형을 살리는 감쇠(0.42)는 지표 소광 기준 — 눈이 연무층 위로 오를수록(발아래 기둥 비율) 풀어, 위에서 보면 깔린 먼지가 제 두께로 보임.
      '  float hNearTerPathScale = mix(0.42, 1.0, max(smoothstep(0.25, 0.85, hazeG.z), clamp(1.0 - hA0, 0.0, 1.0)));',
      '  float hTerPathScale = hKm < 1e8 ? mix(hNearTerPathScale, 1.0, smoothstep(20.0, 75.0, hKm)) : 1.0;',
      // 2026-12-03 구름 밑면을 판(껍질)으로 보는 근사는 눈이 밑면 아래일 때만 맞음 — 눈이 밑면 위나 구름 속이면 껍질이 아래에 깔려 지상을 통째로 가리는 어두운 판이 됐음(수원 눈높이 260 m).
      // 분기 대신 연속: 눈 높이가 밑면 ±100 m 안에서 껍질 비중을 부드럽게 줄임(거리는 로그 공간에서 섞음).
      '  float dBaseShell = cloudAirBaseKm < 45.0 ? (sqrt(max(0.0, hS * hS + 2.0 * max(cloudAirBaseKm, 0.05) / 6360.0)) - hS) * 6360.0 : 1e4;',
      '  float dBaseCl = exp(mix(log(1e4), log(max(dBaseShell, 1e-3)), smoothstep(-0.10, 0.10, cloudAirBaseRelKm)));',
      '  float dClHorizon = max(dBaseCl, smoothstep(0.04, -0.01, hS) * 100.0);',
      // 2026-12-03 덱 아래 하늘 픽셀의 연무는 밑면까지만: 부피 구름(덱)은 배경(hBgPart)에 섞여 들어오므로, 대기 전체 기둥으로 연무를 깔면
      //   600 m 앞 밑면이 짙은 연무에 묻혀 덱이 안 보였음(하네스: 연무 끄면 덱 무늬, 켜면 한 가지 색). 그늘(운량 × 불투명도)만큼 끝 거리를 밑면 껍질로 연속 이동(로그 공간).
      '  float hShadeW = airShadeR;',
      '  float hBgEndKm = exp(mix(log(max(min(hKm, 1e4), 1e-3)), log(max(min(hKm, dBaseCl), 1e-3)), hShadeW));',
      '  vec2 hPBg = volHazePath(zCam, hS, hBgEndKm, hTerPathScale * hGrainMod);',
      '  if (hKm < 1e8) {',
      '    float hSkyEndKm = exp(mix(log(1e4), log(max(min(1e4, dBaseCl), 1e-3)), hShadeW));',
      '    vec2 hPSky = volHazePath(zCam, hS, hSkyEndKm, hGrainMod);',
      '    hPBg = mix(hPBg, vec2(max(hPBg.x, hPSky.x), min(hPBg.y, hPSky.y)), smoothstep(35.0, 125.0, hKm));',
      '  }',
      // 지역 분포: 시선이 연무층 안에 있는 구간(위로는 등가 두께의 두 배, 아래로는 층 꼭대기 ~ 땅)의 평균 배율.
      '  vec2 hEN = volRegEN(hRd), hSpan = volRegSpan(zCam, hS, hKm, hazeG.y + 1.5 * hH, 2.0 * hH);',
      '  float hRegQ = volRegMean(hEN, hSpan.x, hSpan.y).x;',
      '  hPBg.x *= hRegQ;',
      '  float hClKm = mix(dClHorizon, max(dClHorizon, fCloudDist), fCloudAlpha);',
      '  vec2 hPCl = volHazePath(zCam, hS, hClKm, hGrainMod);',
      '  hPCl.x *= volRegMean(hEN, min(hSpan.x, 0.8 * hClKm), min(hSpan.y, hClKm)).x;',
      // 지형·건물·산 능선 앞의 공기 구간(0 .. hKm)이 실제로 태양/달 직사광을 받는 비율을 계산합니다.
      // 해나 달이 산 능선·건물 뒤에 가려져 있을 때(volTerrainShadowKm)나 지형/건물이 그늘(terrainLit.a = 0)일 때 지형·사물 앞에 밝은 전방 산란 헤일로가 뜨지 않게 차폐합니다.
      '  float hCosS = dot(hRd, hNSun);',
      '  float hSinSunRaw = dot(hUp, hNSun);',
      '  float hSunAbove = smoothstep(-0.00468, 0.00468, hSinSunRaw);',
      '  float hTerShKm = volTerrainShadowKm(hRd, min(hKm, 120.0));',
      '  float hSpanBgKm = min(hKm, hH / hSin * 2.5);',
      '  float hTerSunVis = clamp(1.0 - hTerShKm / max(hSpanBgKm, 0.05), 0.0, 1.0);',
      '  if (hKm < 1e8) {',
      // 해가 지평선 아래일 때는 지형 앞 공기의 직사 태양 산란을 차단하고, 해가 떴더라도 역광/그늘 지형 앞면에는 태양 방향 전방 산란을 싣지 않습니다.
      '    hTerSunVis *= hSunAbove;',
      '    if (terrainLitOn > 0.5 && hCosS > 0.20) {',
      IS_WEB ? '      float hTgtLit = textureLod(surfaceLitTex, uv, 0.0).r;' : '      float hTgtLit = textureLod(terrainLit, uv, 0.0).a * volTerrainCloudT;',
      '      float hTargetSunLit = clamp(hTgtLit / max(0.04, hSinSunRaw), 0.0, 1.0);',
      '      float hFwdCone = smoothstep(0.20, 0.85, hCosS);',
      '      hTerSunVis *= mix(1.0, hTargetSunLit, hFwdCone);',
      '    }',
      '  }',
      '  vec4 hOv = mOvShared;',
      '  vec3 hClPart = hOv.rgb + fCloudRgb;',
      '  float hClCov = clamp(hOv.a + fCloudAlpha, 0.0, 1.0);',
      // 에어로졸 3D 빛커튼(Aerosol Light Curtain): 시선 위 경계층 공기 기둥이 구름 틈새와 산 능선 너머로 받는 직사광 비율(hCurtainLit)과
      // 공간 명암 대비(hCurtainContrast)를 구해 에어로졸의 직사 Mie 전방 산란에 결합합니다.
      '  float hCurtainLit = 1.0, hCurtainContrast = 0.0;',
      '  volEvalAerosolCurtain(vCameraPosition, hRd, hUp, hNSun, min(hKm, max(hClKm, 4.0)), hTerShKm, hCurtainLit, hCurtainContrast);',
      '  #ifdef HAS_SHADOW_LENGTH',
      '  float hExactShKm = texture(shadowLengthBuffer, uv).r;',
      '  float hExactLit = clamp(1.0 - hExactShKm / max(min(hKm, 12.0), 0.2), 0.0, 1.0);',
      '  hCurtainLit = mix(hCurtainLit, hExactLit, 0.55);',
      '  #endif',
      '  vec3 hSunE, hSkyE, hTBg, hLBg, hTCl, hLCl;',
      '  volHazeIrradiance(vCameraPosition, hUp, hNSun, hSunE, hSkyE);',
      '  float hCityGain = volCityAzGain(hRd);',
      '  float hElevFade = 1.0 - 0.72 * smoothstep(0.06, 0.62, abs(hS));',
      '  float hNightAerosol = mix(0.45, 1.05, smoothstep(0.10, 0.70, hazeP.x));',
      '  float hNightTerScale = hKm < 1e8 ? 0.28 : 1.0;',
      '  vec3 hNightSkyE = cityAir * (hNightAerosol * hNightTerScale * hCityGain * hElevFade) + nightAmbientIrr * 0.45;',
      '  hSkyE += hNightSkyE; vec3 hNightFogE = cityAir * (hNightAerosol * hCityGain) + nightAmbientIrr * 0.45;',
      // 구름에 의해 일괄 감쇠된 평균 직사광(hSunE)을 이 시선 공기 기둥의 실제 3D 빛커튼 투과율(hCurtainLit)로 복원·변조합니다.
      '  float hEffShade = airShadeR;',
      '  float hAvgUnshade = 1.0 / max(1.0 - hEffShade, 0.35);',
      '  float hAerosolVis = smoothstep(0.015, 0.22, hazeP.x);',
      '  float hFwdBeam = smoothstep(-0.15, 0.92, hCosS);',
      '  float hBrokenGate = smoothstep(0.95, 0.68, hEffShade);',
      '  float hCurtainGain = mix(1.0, hCurtainLit * hAvgUnshade, 0.65 * hAerosolVis * hBrokenGate) * (1.0 + max(0.0, hCurtainContrast) * (0.50 + 0.65 * hFwdBeam) * hAerosolVis);',
      // 태양 방향 구름 차폐: 근거리 본영(hNearUmbra)과 원거리 고층구름의 전방 눈부심 확산(hCloudGlareOcc)을 거리 단절 없이 연속 반영합니다.
      '  float hNearUmbra = 1.0 - smoothstep(3.5, 16.0, hClKm);',
      '  float hCloudGlareOcc = smoothstep(0.86, 0.995, hCosS) * smoothstep(0.18, 0.85, hClCov);',
      '  float hSelfSunOcc = hCloudGlareOcc * mix(0.45, 1.0, hNearUmbra);',
      '  vec3 hSunEBg = hSunE * hTerSunVis * clamp(hCurtainGain, 0.10, 1.8) * (1.0 - 0.35 * hSelfSunOcc);',
      '  float hDirScaleBg = hKm < 1e8 ? 0.0 : (1.0 - 0.55 * hCloudGlareOcc);',
      '  volEvalHaze(hRd, hUp, hNSun, hSunEBg * hdKeep(1.0), hSkyE, hPBg, hA0, hDirScaleBg, hTBg, hLBg);',
      '  float hOwnFrac = 0.0;',
      '  float hFwdBlock = hSelfSunOcc;',
      '  if (hClCov > 0.002) {',
      '    float hCloudTopEff = min(max(cloudAirTopKm, 1.2), 2.6);',
      '    hOwnFrac = clamp((hCloudTopEff / max(hClKm, 0.4)) * hClCov * (1.0 - 0.85 * hCurtainLit), 0.0, 0.42);',
      '    hFwdBlock = max(smoothstep(0.90, 0.99, hCosS) * smoothstep(0.45, 0.92, hClCov) * (1.0 - smoothstep(0.15, 0.65, hCurtainLit)) * mix(0.45, 1.0, hNearUmbra), hSelfSunOcc);',
      '    vec3 hSkyECl = hSkyE * mix(1.0, airSkyTR, 0.45 * hOwnFrac);',
      '    vec3 hSunECl = hSunEBg * (1.0 - 0.25 * hOwnFrac) * (1.0 - 0.55 * hFwdBlock);',
      '    float hDirScaleCl = 1.0 - 0.72 * hCloudGlareOcc;',
      '    volEvalHaze(hRd, hUp, hNSun, hSunECl * hdKeep(1.0), hSkyECl, hPCl, hA0, hDirScaleCl, hTCl, hLCl);',
      '  } else {',
      '    hTCl = hTBg;',
      '    hLCl = hLBg;',
      '  }',
      // 달빛 방향성 Mie 전방 산란(연무 무리): 달이 하늘로 올라갈 때 지평선에만 머물지 않고 달 주변 대기가 함께 밝아지도록 합니다.
      '  if (moonIrrRatio > 1e-10) {',
      '    vec3 hNMoon = normalize(moonDirection);',
      '    float hCosM = dot(hRd, hNMoon);',
      '    vec3 mUnusedSky;',
      '    vec3 hMoonE = GetSunAndSkyIrradiance(vCameraPosition, hNMoon, hNMoon, mUnusedSky) * ((1.0 - hEffShade) * moonIrrRatio * hdrBufGain * vec3(1.10, 0.98, 0.84));',
      '    float hMoonGlareOcc = smoothstep(0.86, 0.995, hCosM) * smoothstep(0.18, 0.85, hClCov);',
      '    float hMoonDirBg = hKm < 1e8 ? 0.0 : (1.0 - 0.55 * hMoonGlareOcc);',
      '    vec3 mTBgUnused, mLBg;',
      '    volEvalHaze(hRd, hUp, hNMoon, hMoonE * hdKeep(1.0), vec3(0.0), hPBg, hA0, hMoonDirBg, mTBgUnused, mLBg);',
      '    hLBg += mLBg;',
      '    if (hClCov > 0.002) {',
      '      vec3 mTClUnused, mLCl;',
      '      float hMoonDirCl = 1.0 - 0.72 * hMoonGlareOcc;',
      '      volEvalHaze(hRd, hUp, hNMoon, hMoonE * (1.0 - 0.25 * hOwnFrac) * hdKeep(1.0), vec3(0.0), hPCl, hA0, hMoonDirCl, mTClUnused, mLCl);',
      '      hLCl += mLCl;',
      '    } else {',
      '      hLCl += mLBg;',
      '    }',
      '  }',
      '  float hCurtainShaft = max(0.0, hCurtainLit - 0.25 * hClCov) * smoothstep(0.02, 0.28, hEffShade) * hBrokenGate;',
      '  float hVeilPhase = (0.22 + 0.78 * pow(max(0.0, hCosS), 2.2)) * smoothstep(-0.08, 0.38, hS) * (1.0 - smoothstep(0.45, 0.92, hS));',
      '  vec3 hCurtainGlow = hSunE * hAvgUnshade * hTerSunVis * (hCurtainShaft * (0.45 + 0.75 * max(0.0, hCurtainContrast))) * hVeilPhase * (1.0 - hTBg) * (0.035 * hAerosolVis);',
      '  hCurtainGlow *= hdKeep(4.0); hLBg += hCurtainGlow * (1.0 - 0.45 * hSelfSunOcc);',
      '  hLCl += hCurtainGlow * (1.0 - 0.35 * hOwnFrac) * (1.0 - 0.55 * hFwdBlock);',
      '  vec3 hBgPart = max(outputColor.rgb - hClPart, vec3(0.0));',
      '  float hClMix = clamp(hClCov + (1.0 - hClCov) * 0.45 * hOwnFrac, 0.0, 1.0);',
      '  vec3 hFogPart = ((1.0 - hClMix) * hLBg + hClMix * hLCl) * (1.0 + hStipple * 0.025);',
      '  outputColor.rgb = hBgPart * hTBg + hClPart * hTCl + hFogPart;',
      // 2026-12-03 구름 · 안개 속: 내가 있는 곳은 하얗게 뿌옇고 멀어질수록 회색(구름 두께가 쌓임). 눈이 실제 구름 밑면 안쪽(+15 m 이하)으로 들어왔거나 낮은 층운/난층운 덱 아래일 때 연속 적용.
      //   색 = 구름 그늘로 줄기 전 하늘 조도의 등방 휘도(≈E/π), 거리 d 에 따라 근거리 흰색 → 원거리 회색(0.5). 가시거리 약 2.5 km.
      '  float vShade = clamp(max(cloudAirShade, farAirShade), 0.0, 1.0);',
      '  float vInCloud = max(1.0 - smoothstep(-0.08, 0.015, cloudAirBaseRelKm), (1.0 - smoothstep(0.015, 0.38, cloudAirBaseRelKm)) * smoothstep(0.45, 0.88, vShade) * 0.78) * vShade;',
      '  float vAmt = 0.0;',
      '  if (vInCloud > 0.001) {',
      '    float vD = (hKm < 1e8 ? hKm : 60.0) * hGrainMod;',
      '    float vNear = hKm < 1e8 ? smoothstep(0.03, 0.28, vD) : 1.0;',
      '    vAmt = clamp(vInCloud * (1.0 - exp(-vD / 2.2)) * vNear, 0.0, 1.0) * hdKeep(4.0);',
      // 구름 밑면 근처 등방 휘도 ≈ 덱 아래 확산 조도 / π(hSkyE 가 이미 T·(해+하늘) + 야간 도시광).
      '    vec3 vFog = hSkyE * 0.318 * mix(1.0, 0.5, 1.0 - exp(-vD / 6.0)) * (1.0 + hStipple * 0.05);',
      '    outputColor.rgb = mix(outputColor.rgb, vFog, vAmt);',
      '  }', GROUND_FOG_APPLY_GLSL,
      // §127 LAYER_MID(원거리 건물 반투명 실루엣·가로등·창문·도시 불빛) 위를 덮을 볼륨 구름·안개 통합 차폐율(outputColor.a):
      // 지형·3D 건물이 있는 화소(hKm < 1e8)는 해당 거리까지의 대기원근(volSurfaceT) × 3D 구름 투과율(1 - hOv.a) × 경계층 연무 투과율(hTBg) × 안개 속 투과율(1 - vAmt)을 결합하고,
      // 지평선 바로 위 하늘 화소(hKm >= 1e8)에 솟은 고층 건물 상단(~1.5km)은 근거리(1.5km) 안개·구름 투과율을 적용해 맑은 밤에는 선명하고 안개 낀 밤에는 안개에 덮이게 합니다.
      '  if (cloudAlphaOut > 0.5) {',
      '    float effHazeT;',
      '    float effCloudFogT;',
      '    if (hKm < 1e8) {',
      '      effHazeT = clamp(dot(hTBg, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);',
      '      effCloudFogT = clamp((1.0 - hOv.a) * (1.0 - vAmt), 0.0, 1.0);',
      '    } else {',
      '      effHazeT = exp(-hazeP.x * hRegQ * (hA0 - volHazeA(zCam + 1.5 * hSin)) / hSin);',
      '      float vAmtSkyFront = vInCloud > 0.001 ? vInCloud * (1.0 - exp(-1.5 / 2.2)) : 0.0;',
      '      effCloudFogT = clamp((1.0 - clamp(hOv.a + fCloudAlpha, 0.0, 1.0)) * (1.0 - vAmtSkyFront), 0.0, 1.0);',
      '    }',
      '    float hazeKeep = (hKm < 1e8 ? mix(1.0, gFogT, 0.5) : gFogTNear) * mix(1.0, clamp(volSurfaceT * effHazeT, 0.0, 1.0), mix(0.22, 0.48, smoothstep(0.10, 0.65, hazeP.x)));',
      '    float lightKeep = clamp(effCloudFogT * hazeKeep, 0.0, 1.0);',
      '    outputColor.a = clamp(1.0 - lightKeep, 0.0, 1.0);',
      '  }', '#ifdef HAZE_DIAG\n  if (hazeDiag > 6.5) { vec3 dc = outputColor.rgb; bool bad = any(isnan(dc)) || any(isinf(dc)) || !(dc.r < 50.0 && dc.g < 50.0 && dc.b < 50.0) || dc.r != dc.r; if (hazeDiag > 7.5) outputColor = vec4(hKm < 1e8 ? vec3(0.0, 0.25, 0.0) : vec3(0.25, 0.0, 0.0), 1.0); else if (bad) outputColor = vec4(1.0, 0.0, 1.0, 1.0); }\n#endif',
      '}',
    ].join('\n');
    fx.uniforms.set('hazeOn', new Uniform(0)); fx.uniforms.set('hazeDiag', new Uniform(0));
    fx.uniforms.set('moonLightW', new Uniform(0)); fx.uniforms.set('moonIrrRatio', new Uniform(0)); fx.uniforms.set('hdrBufGain', new Uniform(1));
    fx.uniforms.set('hazeP', new Uniform(new Vector4(0, 1, 0.7, 0.95))); fx.uniforms.set('fogP', new Uniform(new Vector4(0, 0, 0.02, 0))); fx.uniforms.set('hazeL', new Uniform(new Vector4(0, 1, 0.1, 1.5))); fx.uniforms.set('hazeG', new Uniform(new Vector4(1, 0, 0, 0))); fx.uniforms.set('hazeR0', new Uniform(new Vector2(0, 1))); fx.uniforms.set('hazeR', new Uniform(Array.from({ length: 8 }, () => new Vector4(1, 1, 1, 1))));
    fx.uniforms.set('terrainDist', new Uniform(null));
    fx.uniforms.set('terrainDistOn', new Uniform(0));
    fx.uniforms.set('cloudAlphaOut', new Uniform(0));
    fx.uniforms.set('terrainLit', new Uniform(null));
    if (IS_WEB) {
      fx.uniforms.set('surfaceShadingTex', new Uniform(null)); fx.uniforms.set('surfaceLitTex', new Uniform(null));
      fx.uniforms.set('surfaceShadingOn', new Uniform(0));
    }
    fx.uniforms.set('terrainLit2', new Uniform(null));
    fx.uniforms.set('terrainLitOn', new Uniform(0)); fx.uniforms.set('skyTintA', new Uniform(SKY_TINT.a)); fx.uniforms.set('skyTintB', new Uniform(SKY_TINT.b)); fx.uniforms.set('skyTintFlat', SKY_TINT.flat as Uniform<number>);
    fx.uniforms.set('groundGrain', new Uniform(0));
    fx.uniforms.set('groundGrainCell', new Uniform(2));
    fx.uniforms.set('jitterGrid', new Uniform(new Vector2(480, 480)));
    fx.uniforms.set('sunRidgeTex', new Uniform(null));
    fx.uniforms.set('sunRidgeOn', new Uniform(0));
    fx.uniforms.set('cloudAirShade', new Uniform(0));
    fx.uniforms.set('cloudAirTopKm', new Uniform(2));
    fx.uniforms.set('farAirShade', new Uniform(0)); fx.uniforms.set('farSoftShadow', new Uniform(1));
    fx.uniforms.set('cloudAirBaseKm', new Uniform(50));
    fx.uniforms.set('cloudAirBaseRelKm', new Uniform(50));
    fx.uniforms.set('cityAir', new Uniform(new Vector3()));
    fx.uniforms.set('cityTerrainIrr', new Uniform(new Vector3()));
    fx.uniforms.set('cityUplightIrr', new Uniform(new Vector3()));
    fx.uniforms.set('nightAmbientIrr', new Uniform(new Vector3()));
    fx.uniforms.set('cityAirOn', new Uniform(0));
    fx.uniforms.set('nightDark', new Uniform(0));
    fx.uniforms.set('cloudSkyT', new Uniform(1));
    // 구름 아래 공기 그늘의 지역 분포(airRegion.ts)
    fx.uniforms.set('airR', new Uniform(Array.from({ length: 8 }, () => new Vector4()))); fx.uniforms.set('airF', new Uniform(Array.from({ length: 8 }, () => new Vector4()))); fx.uniforms.set('airR0', new Uniform(new Vector2(0, 50)));
    if (USE_CITY_AZ_TEX) {
      const cityAzHalf = new Uint16Array(36);
      cityAzHalf.fill(DataUtils.toHalfFloat(1));
      const cityAzTex = new DataTexture(cityAzHalf, 36, 1, RedFormat, HalfFloatType);
      cityAzTex.minFilter = LinearFilter;
      cityAzTex.magFilter = LinearFilter;
      cityAzTex.wrapS = RepeatWrapping;
      cityAzTex.wrapT = ClampToEdgeWrapping;
      cityAzTex.needsUpdate = true;
      fx.uniforms.set('cityAzTex', new Uniform(cityAzTex));
    } else {
      fx.uniforms.set('cityAz', new Uniform(new Array(36).fill(1)));
    }
    fx.uniforms.set('cityAzOn', new Uniform(0));
    fx.uniforms.set('cityNorth', new Uniform(new Vector3(1, 0, 0)));
    fx.uniforms.set('cityEast', new Uniform(new Vector3(0, 0, 1)));
    fx.uniforms.set('seaSlopeVar', new Uniform(0.03));
    fx.uniforms.set('waterWind', new Uniform(new Vector4(0.866, 0.5, 3.0, 0.0)));
    fx.uniforms.set('ssrViewProjKm', new Uniform(new Matrix4()));
    fx.uniforms.set('ssrOn', new Uniform(1)); fx.uniforms.set('toneExpNow', new Uniform(1));
    fx.uniforms.set('farWeatherTex', new Uniform(null));
    fx.uniforms.set('farWeatherOn', new Uniform(0));
    fx.uniforms.set('farHorizonOn', new Uniform(1));
    fx.uniforms.set('farMacroTexAB', new Uniform(null));
    fx.uniforms.set('farMacroMix', new Uniform(0));
    fx.uniforms.set('farMacroLutU', new Uniform(macroLutVectors(null)));
    fx.uniforms.set('farMacroOn', new Uniform(0));
    fx.uniforms.set('farMacroExtentKm', new Uniform(768));
    fx.uniforms.set('farGrowthTex', new Uniform(null));
    fx.uniforms.set('farGrowthOn', new Uniform(0));
    fx.uniforms.set('farGrowthExtentKm', new Uniform(genusTileKm));
    fx.uniforms.set('farGrowthStrength', new Uniform(0.55));
    fx.uniforms.set('farGrowthLane', new Uniform(new Vector4(-1, -1, -1, -1)));
    fx.uniforms.set('farWeatherMask', new Uniform(new Matrix4()));
    fx.uniforms.set('farMacroMask', new Uniform(new Matrix4()));
    fx.uniforms.set('farOriginKm', new Uniform(new Vector3()));
    fx.uniforms.set('farEast', new Uniform(new Vector3(1, 0, 0)));
    fx.uniforms.set('farNorth', new Uniform(new Vector3(0, 1, 0)));
    fx.uniforms.set('farTileKm', new Uniform(genusTileKm));
    fx.uniforms.set('farBaseKm', new Uniform(new Vector4(-1, -1, -1, -1)));
    fx.uniforms.set('farThickKm', new Uniform(new Vector4()));
    fx.uniforms.set('farTauV', new Uniform(new Vector4()));
    fx.uniforms.set('farDensPow', new Uniform(new Vector4(0.7, 0.7, 0.7, 0.7)));
    fx.uniforms.set('farIce', new Uniform(new Vector4()));
    fx.uniforms.set('farCoverFb', new Uniform(new Vector4()));
    fx.uniforms.set('farDriftU', new Uniform(new Vector4()));
    fx.uniforms.set('farDriftKmU', new Uniform(new Vector4()));
    fx.uniforms.set('farDriftKmV', new Uniform(new Vector4()));
    fx.uniforms.set('farLsAmt', new Uniform(GENUS_LS_AMT));
    fx.uniforms.set('farLife', new Uniform(new Vector4()));
    fx.uniforms.set('farLifeW', new Uniform(0));
    fx.uniforms.set('farDriftV', new Uniform(new Vector4()));
    fx.uniforms.set('farMacroDriftU', new Uniform(new Vector4()));
    fx.uniforms.set('farMacroDriftV', new Uniform(new Vector4()));
    fx.uniforms.set('farLutCol', new Uniform(new Vector4(-1, -1, -1, -1)));
    fx.uniforms.set('farCityUp', new Uniform(new Vector3()));
    fx.uniforms.set('farCutKm', new Uniform(initFarCutKm));
    if (!IS_WEB && nearDetailOn()) src = applyNearDetailSurface(src);   // 웹은 volSurfacePass 가 맡음
    const aerialBase = src;
    fx.setFragmentShader(applyLightingFixAerial(src, lightingFlags));
    return aerialBase;
  }
}

