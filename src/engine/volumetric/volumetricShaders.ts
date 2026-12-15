/**
 * volumetricShaders.ts — 볼륨 구름(CloudsEffect) 및 대기 원근(AerialPerspectiveEffect) 인라인 GLSL 패치 모음.
 * volumetricScene.ts에서 GPU 셰이더 문자열과 패치 로직을 분리한 모듈입니다.
 */
import { SUN_HAZE_AND_CLOUD_SHELL_GLSL } from './volSurfaceHazeGlsl';
import { Matrix4, Uniform, Vector2, Vector3, Vector4 } from 'three';
import type { AerialPerspectiveEffect } from '@takram/three-atmosphere';
import type { CloudsEffect } from '@takram/three-clouds';
import { applyLightingFixAerial, type LightingFixFlags } from './lightingFix';
import { patchCloudsTemporalMotion } from './cloudTemporalPatch';
import { GENUS_LS_AMT, GENUS_SHEET_B_GLSL } from './cloudFlowShader';
import { macroLutGlsl, macroLutVectors, macroPairGlsl } from './macroShader';
import { TERRAIN_DIST_GLSL } from '../scene/SceneComposer';
import { SUN_RIDGE_DECODE_GLSL } from '../scene/TerrainField';
import { LIT2_AMB_RANGE } from '../scene/terrainLook'; import { VOL_SURFACE_CLOUD_SOFT_GLSL, VOL_WATER_BODY_GLINT_GLSL } from './volSurfaceCloudGlsl';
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
  'vec2 volGrainUv(vec2 uv, float radiusCells, float salt) {',
  '  if (groundGrain < 0.5) return uv;',
  '  vec2 tsz = vec2(textureSize(terrainDist, 0));',
  '  vec2 cell = floor(uv * tsz);',
  '  uvec2 h = vgPcg(uvec2(ivec2(cell) + ivec2(4096)) + uvec2(uint(salt) * 7919u, uint(salt) * 104729u));',
  '  vec2 r = vec2(h) / 4294967295.0 * 2.0 - 1.0;',
  '  vec2 c = cell + 0.5 + r * min(radiusCells, 0.90);',
  '  return clamp(c / tsz, vec2(0.0), vec2(1.0));',
  '}',
].join('\n');

export function patchShadowPassNan(clouds: CloudsEffect): void {
  const patch = (mat: { fragmentShader: string; needsUpdate: boolean }, pairs: [string, string][]) => {
    let src = mat.fragmentShader;
    for (const [from, to] of pairs) if (src.includes(from)) src = src.replace(from, to);
    if (src !== mat.fragmentShader) { mat.fragmentShader = src; mat.needsUpdate = true; }
  };
  const clean4 = (v: string) => `((any(isnan(${v})) || any(isinf(${v}))) ? vec4(0.0) : ${v})`;
  const finite4 = (v: string, fallback: string) => `((any(isnan(${v})) || any(isinf(${v}))) ? ${fallback} : ${v})`;
  patch(clouds.shadowPass.currentMaterial, [
    ['float frontDepth = min(weightedDistanceSum / transmittanceSum, maxRayDistance);',
      'float frontDepth = transmittanceSum > 0.0 ? min(weightedDistanceSum / transmittanceSum, maxRayDistance) : min(rayDistance, maxRayDistance);'],
    ['outputColor = color;', `outputColor = ${clean4('color')};`],
  ]);
  patch(clouds.shadowPass.resolveMaterial as unknown as { fragmentShader: string; needsUpdate: boolean }, [
    ['  outputColor = mix(clippedHistory, current, temporalAlpha);',
      `  outputColor = mix(clippedHistory, current, temporalAlpha);\n  outputColor = ${finite4('outputColor', clean4('current'))};`],
  ]);
}

export function patchCloudsNanAndAccum(clouds: CloudsEffect, skipShadow = false): void {
  // ⚠ takram 0.7.6 의 NaN (2026-10-03) — 해가 낮을 때(웹 하네스에서 해 7° 아래) 그림자 지도·구름 패스가 드물게
  //   NaN 을 내고, 시간 필터(그림자 TAA·구름 시간 업스케일)가 그것을 프레임마다 번지게 해 **화면 전체가 검어졌습니다.**
  //   하나는 찾았습니다: 그림자 광선이 구름층을 수백 km 지나 첫 표본에서 투과율이 0 이 되면 앞면 깊이가
  //   가중거리합 / 투과율합 = 0/0. 나머지까지 찾는 대신 두 패스의 출력에서 NaN·무한대를 0 으로 막습니다.
  //   이 그림자 지도를 끄면(처음 판) 구름의 큰 그늘이 통째로 사라져 노을 구름이 납작했습니다 — 해 쪽 2차 행진은
  //   300m 안쪽만 봅니다(사용자: "노을질 때 구름이 두께감이 전혀 없는데").
  {
    const patch = (mat: { fragmentShader: string; needsUpdate: boolean }, pairs: [string, string][]) => {
      let src = mat.fragmentShader;
      for (const [from, to] of pairs) if (src.includes(from)) src = src.replace(from, to);
      if (src !== mat.fragmentShader) { mat.fragmentShader = src; mat.needsUpdate = true; }
    };
    const clean4 = (v: string) => `((any(isnan(${v})) || any(isinf(${v}))) ? vec4(0.0) : ${v})`;
    const clean3 = (v: string) => `((any(isnan(${v})) || any(isinf(${v}))) ? vec3(0.0) : ${v})`;
    if (!skipShadow) patchShadowPassNan(clouds);
    patch(clouds.cloudsPass.currentMaterial, [
      ['outputColor = color;', `outputColor = ${clean4('color')};`],
      ['outputDepthVelocity = depthVelocity;', `outputDepthVelocity = ${clean3('depthVelocity')};`],
      ['outputShadowLength = shadowLength * METER_TO_LENGTH_UNIT;',
        'outputShadowLength = (isnan(shadowLength) || isinf(shadowLength)) ? 0.0 : shadowLength * METER_TO_LENGTH_UNIT;'],
    ]);
    // §127 시간 필터의 이력도 막습니다. 그림자 지도의 시간 필터(TAA)가 해 방향이 크게 바뀐 뒤(장면 전환·시간 막대를
    // 빠르게 넘김) 이력과 섞으며 NaN 을 냈고, 그것이 이력에 남아 **구름이 영구히 사라졌습니다**(웹 하네스: 해 30° → 50°
    // 장면 전환 두 번째 뒤 알파 0, 그림자 지도나 그 시간 필터 하나만 꺼도 사라지지 않음). 섞은 값이 유한하지 않으면 이번
    // 표본(이미 막은 값)으로 물러납니다 — 이력이 한 프레임에 깨끗해집니다.
    const finite4 = (v: string, fallback: string) => `((any(isnan(${v})) || any(isinf(${v}))) ? ${fallback} : ${v})`;
    patch(clouds.cloudsPass.resolveMaterial as unknown as { fragmentShader: string; needsUpdate: boolean }, [
      ['  outputColor = mix(clippedColor, currentColor, temporalAlpha);',
        `  outputColor = mix(clippedColor, currentColor, temporalAlpha);\n  outputColor = ${finite4('outputColor', clean4('currentColor'))};`],
    ]);
    // 2026-11-26 알갱이 잡음 — 시간 업스케일이 이번 프레임에 그린 화소를 이력 없이 그대로 씁니다(takram: "without any accumulation").
    // 1/16 업스케일 × 구름 배율 0.5 에서 화소마다 표본이 16 프레임에 하나라, 하늘 화면이 정착 후 그리기를 멈추면 표본 1 개의
    // 행진 지터 잡음이 그대로 굳습니다(기기 낮 10시 화면). 같은 화소의 재투영 이력(분산 자르기로 유령 막음)과 무게 cloudAccum 으로 섞습니다.
    {
      const rm = clouds.cloudsPass.resolveMaterial as unknown as { fragmentShader: string; uniforms: Record<string, { value: unknown }>; needsUpdate: boolean };
      const from = '    // Use the texel just rendered without any accumulation.\n    outputColor = currentColor;';
      const decl = 'uniform float temporalAlpha;';
      for (const a of [from, decl]) if (!rm.fragmentShader.includes(a)) throw new Error('volumetricScene: resolve accum anchor missing — ' + a.trim().slice(0, 40));
      rm.fragmentShader = rm.fragmentShader.replace(decl, decl + '\nuniform float cloudAccum;').replace(from, [
        '    outputColor = currentColor;',
        '    if (cloudAccum < 1.0) {',
        '      vec2 aPrevUv = vUv - getClosestFragment(lowResCoord).gb;',
        '      if (all(greaterThanEqual(aPrevUv, vec2(0.0))) && all(lessThanEqual(aPrevUv, vec2(1.0)))) {',
        '        vec4 aHist = varianceClipping(colorBuffer, vUv, currentColor, texture(colorHistoryBuffer, aPrevUv), varianceGamma);',
        '        vec4 aMix = mix(aHist, currentColor, cloudAccum);',
        `        outputColor = ${finite4('aMix', clean4('currentColor'))};`,
        '      }',
        '    }',
      ].join('\n'));
      rm.uniforms.cloudAccum = { value: 1 }; rm.needsUpdate = true;
    }
    patchCloudsTemporalMotion(clouds);
  }
}

export function patchCloudsDepthAndLod(clouds: CloudsEffect, genusTileKm: number): void {
  // §127 지형 거리 — 구름 패스가 장면 깊이 대신 하늘 화면의 지형 거리 판을 읽습니다. takram 의 RenderPass 장면은
  // 비어 있어 원래 깊이는 늘 "없음"이었으므로 바꿔도 지형이 없을 때는 같습니다.
  {
    const mat = clouds.cloudsPass.currentMaterial as unknown as { fragmentShader: string; uniforms: Record<string, { value: unknown }>; needsUpdate: boolean };
    const from = [
      'float getRayDistanceToScene(const vec3 rayDirection, out float viewZ) {',
      '  float depth = readDepthValue(depthBuffer, vUv * targetUvScale + temporalJitter);',
    ].join('\n');
    if (!mat.fragmentShader.includes(from)) throw new Error('volumetricScene: clouds depth anchor missing');
    mat.fragmentShader = mat.fragmentShader.replace(from, [
      'uniform sampler2D terrainDistBuffer;',
      'uniform float terrainDistOn;',
      TERRAIN_DIST_GLSL,
      'float getRayDistanceToScene(const vec3 rayDirection, out float viewZ) {',
      '  if (terrainDistOn > 0.5) {',
      '    float tkm = terrainDistDecodeKm(texture(terrainDistBuffer, vUv * targetUvScale + temporalJitter));',
      '    viewZ = 0.0;',
      '    if (tkm > 1e8) return 0.0;',
      '    viewZ = -tkm * 1000.0 * dot(rayDirection, vCameraDirection);',
      '    return tkm * 1000.0;',
      '  }',
      // 이 장면(`scene`)은 늘 비어 있어 깊이 판은 항상 "없음"(1)입니다 — 읽지 않아 구름 패스 텍스처 단위를 1 개 아낍니다(기기 한도 16).
      '  float depth = 1.0;',
    ].join('\n'));
    mat.uniforms.terrainDistBuffer = { value: null };
    mat.uniforms.terrainDistOn = { value: 0 };
    mat.needsUpdate = true;
  }
  // §127 C5 종류 날씨의 거리 밉(weatherLod). 구름 패스만 — 그림자 패스는 해 쪽에서 내려다보므로 takram 그대로.
  {
    const mat = clouds.cloudsPass.currentMaterial as unknown as { fragmentShader: string; uniforms: Record<string, { value: unknown }>; needsUpdate: boolean };
    const from = '    float mipLevel = log2(max(1.0, rayStartTexelsPerPixel + rayDistance * 1e-5));';
    if (!mat.fragmentShader.includes(from)) throw new Error('volumetricScene: clouds mip anchor missing');
    mat.fragmentShader = mat.fragmentShader.replace(from, [
      from,
      '    if (weatherLodOn > 0.5) {',
      '      // 화소 발자국(m) = 카메라에서 거리 × 화소 각 ÷ 층에 대한 시선 기울기(스치듯 볼수록 길어짐), 날씨 한 칸(m)으로 나눔.',
      '      float sinEl = max(abs(dot(rayDirection, normalize(position))), 0.05);',
      '      float footM = (rayNearFar.x + rayDistance) * weatherPixelAngle / sinEl;',
      '      mipLevel = max(0.0, log2(max(1e-3, footM / weatherTexelM)) + weatherLodBias);',
      '    }',
    ].join('\n'));
    const decl = 'uniform float mipLevelScale;';
    if (!mat.fragmentShader.includes(decl)) throw new Error('volumetricScene: clouds mipLevelScale anchor missing');
    mat.fragmentShader = mat.fragmentShader.replace(decl, decl + '\nuniform float weatherLodOn;\nuniform float weatherPixelAngle;\nuniform float weatherTexelM;\nuniform float weatherLodBias;');
    mat.uniforms.weatherLodOn = { value: 0 };
    mat.uniforms.weatherPixelAngle = { value: 0.003 };
    mat.uniforms.weatherTexelM = { value: (genusTileKm * 1000) / 512 };
    mat.uniforms.weatherLodBias = { value: 0 };
    mat.needsUpdate = true;
  }
}

export function patchAerialAtmosphereEffect(
  aerial: AerialPerspectiveEffect,
  params: {
    genusTileKm: number;
    hazeScaleHeightKm: number;
    initFarCutKm: number;
    lightingFlags: LightingFixFlags;
  },
): string {
  const { genusTileKm, hazeScaleHeightKm, initFarCutKm, lightingFlags } = params;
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
      // 그늘 구간으로 둡니다. high(HAS_SHADOW_LENGTH)는 takram 빛줄기가 맡으므로 건너뜀. 흐린 날 해 둘레의 밝은 원 원인(2026-11-12 진단).
      + '\n  #ifndef HAS_SHADOW_LENGTH\n  shadowLength = max(shadowLength, volCloudAirKm(normalize(vRayDirection), uv));\n  #endif');
    src = src.replace(head, [
      'uniform sampler2D terrainDist;', 'uniform float terrainDistOn;', 'uniform float cloudAlphaOut;',
      'uniform sampler2D terrainLit;', 'uniform sampler2D terrainLit2;', 'uniform float terrainLitOn;',
      'uniform sampler2D sunRidgeTex;', 'uniform float sunRidgeOn;', 'uniform float seaSlopeVar;', 'uniform vec4 waterWind;',
      'uniform mat4 ssrViewProjKm;', 'uniform float ssrOn;',
      'float volTerrainLitHit = 0.0;',
      'float volSurfaceT = 1.0;',
      GROUND_GRAIN_GLSL,
      TERRAIN_DIST_GLSL, SUN_RIDGE_DECODE_GLSL,
      // 구름 아래 공기 그늘 길이(km): 지형·지평선 시선만 — 지형까지(앱 지형 거리 텍스처) 또는 100 km 상한 × 그늘 비율.
      'uniform float cloudAirShade;', 'uniform float cloudAirTopKm;', 'uniform float farAirShade;', 'uniform float farSoftShadow;', 'uniform float cloudSkyT;',
      'uniform float hazeOn;', 'uniform float moonLightW;', 'uniform float cloudAirBaseKm;', 'uniform float cloudAirBaseRelKm;', 'uniform vec4 hazeP;   // aod, alpha, g, omega',
      ...SUN_HAZE_AND_CLOUD_SHELL_GLSL,
      'uniform sampler2D farWeatherTex;', 'uniform float farWeatherOn;', 'uniform float farHorizonOn;',
      'uniform sampler2D farMacroTexAB;', macroPairGlsl('farMacroTexAB', 'farMacroPairAt'), 'uniform float farMacroMix;', macroLutGlsl('farMacroLutU', 'farMacroLutVec'), 'uniform float farMacroOn;', 'uniform float farMacroExtentKm;',
      'uniform sampler2D farGrowthTex;', 'uniform float farGrowthOn;', 'uniform float farGrowthExtentKm;', 'uniform float farGrowthStrength;', 'uniform vec4 farGrowthLane;',
      'uniform mat4 farWeatherMask;', 'uniform mat4 farMacroMask;',
      'uniform vec3 farOriginKm;', 'uniform vec3 farEast;', 'uniform vec3 farNorth;', 'uniform float farTileKm;',
      'uniform vec4 farBaseKm;', 'uniform vec4 farThickKm;', 'uniform vec4 farTauV;', 'uniform vec4 farDensPow;', 'uniform vec4 farIce;', 'uniform vec4 farCoverFb;',
      'uniform vec4 farDriftU;', 'uniform vec4 farDriftV;', 'uniform vec4 farDriftKmU;', 'uniform vec4 farDriftKmV;', 'uniform float farLsAmt;', 'uniform vec4 farLife;', 'uniform float farLifeW;', 'uniform vec4 farMacroDriftU;', 'uniform vec4 farMacroDriftV;', 'uniform vec4 farLutCol;',
      'uniform vec3 farCityUp;', 'uniform float farCutKm;',
      // 100km 너머 단일 구름 층 2D 평면 투영 + 원고리 격자 적층 (높은 층→낮은 층 순)
      // 2026-11-18 큰 무늬(비주기): 파장 55·89·144 km 사인 셋을 서로 다른 방향으로 — 24 km 타일 반복을 깹니다. 0..1.
      ...GENUS_SHEET_B_GLSL,
      'float farLsField(const vec2 pKm) {',
      '  float a = sin(dot(pKm, vec2(0.8090, 0.5878)) * (6.2831853 / 55.0) + 1.3);',
      '  float b = sin(dot(pKm, vec2(-0.3420, 0.9397)) * (6.2831853 / 89.0) + 4.1);',
      '  float c = sin(dot(pKm, vec2(0.9945, -0.1045)) * (6.2831853 / 144.0) + 2.7);',
      '  float d = sin(dot(pKm, vec2(0.4695, -0.8829)) * (6.2831853 / 37.0) + 0.6);',
      '  return 0.5 + 0.5 * (0.38 * a + 0.28 * b + 0.18 * c + 0.16 * d);',
      '}',
      'float volEvalSurfaceCloudTrans(vec3 worldPosKm, vec3 upDir, vec3 lightDir);',
      'void volEvalFarLayer(',
      '  const vec3 camPosKm, const vec3 rayDir, const float rCam,',
      '  const float baseKm, const float thickKm, const float tauV, const float densPow, const float isIce, const float coverFb,',
      '  const vec4 wMask, const vec4 mMask, const vec2 wDrift, const vec2 mDrift, const vec2 dKm, const float lutCol,',
      '  const vec2 screenUv,',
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
      '  float dCut = max(50.0, farCutKm);',
      '  float cutFade = smoothstep(dCut - 8.0, dCut + 12.0, d) * (1.0 - smoothstep(325.0, 385.0, d));',
      '  if (cutFade <= 0.005) return;',
      '  vec3 hit = camPosKm + rayDir * d;',
      '  vec3 hitUp = normalize(hit);',
      '  float dens = coverFb;',
      '  float covRef = coverFb;',
      '  vec2 wUv = vec2(0.0);',
      '  if (farWeatherOn > 0.5) {',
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
      '    float fA = dot(texture(farWeatherTex, wUv + farLife.xy), wMask);',
      '    float fB = farLifeW > 0.0 ? dot(texture(farWeatherTex, wUv + farLife.zw), wMask) : fA;',
      // 100 km 너머 원거리에서도 포화 보존 혼합(genusSheetMix), 둘째 비주기 무늬판(genusSheetB), 고운량 테두리 감마 완화·과포화 바닥을 동일하게 적용합니다.
      '    dens = farLifeW > 0.0 ? genusSheetMix(vec4(fA), vec4(fB), vec4(farLifeW)).x : fA;',
      '    vec2 wUvB = genusSheetB(fWarpedKm / max(farTileKm, 0.5) + dKm / max(farTileKm, 0.5));',
      '    float fBA = dot(texture(farWeatherTex, wUvB + farLife.xy), wMask);',
      '    float fBB = farLifeW > 0.0 ? dot(texture(farWeatherTex, wUvB + farLife.zw), wMask) : fBA;',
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
      '    // 100 km 너머 원거리 2D 구름 껍질: 내부는 차분하게 누르고, 외곽 실루엣(0.05..0.48)에만 거리 감쇠된 점묘 디더링을 집중해 원근감을 살립니다.',
      '    float fEdgeN = sin(dot(planeKm + dKm, vec2(1.73, 1.11))) * 0.5 + sin(dot(planeKm + dKm, vec2(-2.91, 2.37))) * 0.3 + sin(dot(planeKm + dKm, vec2(5.13, -4.19))) * 0.2;',
      '    vec2 fP0 = floor(screenUv * jitterGrid);',
      '    float fIgn = fract(52.9829189 * fract(0.06711056 * fP0.x + 0.00583715 * fP0.y)) * 2.0 - 1.0;',
      '    float fEdgeBand = 1.0 - smoothstep(0.05, 0.48, dens);',
      '    float fDistDamp = exp(-max(d - 100.0, 0.0) / 140.0);',
      '    dens = clamp(dens + (0.12 * fEdgeN + 0.07 * fIgn) * (0.04 + 0.85 * fEdgeBand) * fDistDamp * step(1e-4, dens), 0.0, 1.0);',
      '  }',
      '  if (dens <= 0.005) return;',
      '  float fErode = mix(0.26, 0.02, smoothstep(0.60, 0.94, covRef));',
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
      '  // 상층·중층 구름이 아래쪽 원거리 2D 지평선 구름 덱(hit) 위에 드리우는 구름 간 그림자',
      '  float fUpperCloudT = volEvalSurfaceCloudTrans(hit, hitUp, sunDirection);',
      '  float sunLit = smoothstep(-0.062, 0.045, dot(hitUp, sunDirection)) * fUpperCloudT;',
      '  float cosS = dot(rayDir, sunDirection);',
      '  float gP = isIce > 0.5 ? 0.65 : 0.45;',
      '  gP = mix(gP, min(gP, 0.36), moonLightW);',
      '  float phF = (1.0 - gP * gP) / (12.5663706 * pow(max(1.0 + gP * gP - 2.0 * gP * cosS, 1e-2), 1.5));',
      '  float fAirShade = clamp(max(cloudAirShade, farAirShade), 0.0, 1.0);',
      '  float fOvercastIso = smoothstep(0.55, 0.95, fAirShade) * smoothstep(0.65, 0.25, cloudSkyT);',
      '  float ph = mix(mix(0.0795775, phF, 0.55 * (1.0 - 0.55 * moonLightW)), 0.0795775, fOvercastIso);',
      '  float fFwdW = smoothstep(0.10, 0.85, cosS);',
      '  float ms = exp(-min(tauRay * 0.25, 2.5));',
      '  float fBackT = mix(1.0, exp(-min(tauRay * 0.45, 5.0)), fFwdW);',
      '  float backlit = exp(-min(tauRay * 0.28, 3.2)) * mix(1.0, 0.25 + 0.75 * exp(-0.4 * tauRay), fFwdW);',
      '  float underAtten = mix(0.30, 0.88, exp(-min(tauV * dens * 0.45, 3.0)));',
      '  vec3 sunTerm = sunE * sunLit * mix(0.008, ph, clamp(ms * backlit * fBackT, 0.0, 1.0)) * (1.0 - fAirShade) * mix(1.0, 0.65, moonLightW);',
      '  vec3 skyTerm = skyE * (1.0 / 12.5663706) * mix(0.25, 1.0, fUpperCloudT) * underAtten;',
      '  float farCityFade = exp(-max(d - 60.0, 0.0) / 75.0) * exp(-max(baseKm - 1.0, 0.0) / 9.5);',
      '  vec3 cloudLit = (sunTerm + skyTerm) * (0.55 + 0.45 * ms) + farCityUp * (0.28 * farCityFade);',
      '  accRgb = mix(accRgb, cloudLit, alpha);',
      '  accAlpha = 1.0 - (1.0 - accAlpha) * (1.0 - alpha);',
      '  firstHitKm = firstHitKm <= 0.0 ? d : min(firstHitKm, d);',
      '}',
      'void volHazeIrradiance(vec3 pos, vec3 upDir, vec3 sunDir, out vec3 outSunE, out vec3 outSkyE) {',
      '  vec3 unusedSky;',
      '  vec3 sunUpE = GetSunAndSkyIrradiance(pos, upDir, sunDir, outSkyE);',
      '  outSunE = GetSunAndSkyIrradiance(pos, sunDir, sunDir, unusedSky);',
      // volEvalHaze 의 적분(e0 * intG)이 이미 각 고도 u = exp(-h/H) 에서의 태양 연무 투과율 exp(-tau0 * u / muS) 와 다중산란 바닥을 포함하므로,
      // 여기서 volSunHazeT(지상 전체 경로 감쇠)를 중복 곱하면 일출 직후(muS~0.1) 태양 산란이 exp(-2*tau0/muS) 로 제곱 소멸해 하늘이 검게 죽습니다.
      '  float shade = clamp(max(cloudAirShade, farAirShade), 0.0, 1.0);',
      // 2026-12-03: 그늘만큼 그대로 뺌(옛 1 − 0.85·shade 는 τ90 흐린 판 아래에서도 해빛 15 % 를 남겨, 짙은 연무(AOD 1.5)가 해 쪽으로 번졌음 — 기기 12-03 08:48 강남).
      //   구름 틈 · 능선 너머 빛줄기는 아래 빛커튼(hCurtainLit · hAvgUnshade)이 되살림. shade 는 층마다 운량 × 불투명도(applyCloudAir)라 조각구름은 원래 작음.
      '  outSunE *= 1.0 - shade;',
      // 2026-12-03 구름 아래 확산광: 덱은 꼭대기에 닿은 해빛(수평면 조도 sunUpE)과 하늘빛을 모두 받아 여러 번 산란한 뒤 사방으로 고르게 내보냄 →
      //   덱 아래 공기의 광원 = T · (해 + 하늘) 수평 조도(등방). 구름 물방울은 색을 가리지 않아 색은 해+하늘 그대로(거의 흰색).
      //   옛 식은 하늘빛(파랑) × T 만 남겨 해 몫이 빠졌고 → 연무가 덱 앞을 파란 회색으로 덮었음(하네스: 연무 끄면 덱 [158,150,149], 켜면 [118,131,161]).
      //   조각구름: cloudSkyT = 1 − 그늘 · (1 − T_구름) 는 틈(직달, 위 outSunE 가 셈)까지 포함하므로 구름 자체 투과 T_구름 = 1 − (1 − cloudSkyT)/그늘 만 확산 광원으로.
      '  float tdCloud = clamp(1.0 - (1.0 - cloudSkyT) / max(shade, 1e-3), 0.0, 1.0);',
      // Lee & Hernández-Andrés (Applied Optics, 2005): 구름 광학두께(-ln tdCloud)가 깊어질수록 다중산란 경로의 물방울이
      // 가시광 장파장(적색·주황)을 비어-람베르트 법칙으로 연속 흡수해 투과 확산광이 자연스럽게 차가운 청회색으로 이동합니다.
      '  float cloudOptPath = -log(max(tdCloud, 0.05));',
      '  vec3 cloudWaterSpecT = exp(-vec3(0.085, 0.032, 0.0) * cloudOptPath);',
      '  outSkyE = (1.0 - shade) * outSkyE + shade * tdCloud * (sunUpE + outSkyE) * cloudWaterSpecT;',
      '}',
      'void volEvalHaze(vec3 dir, vec3 upDir, vec3 sunDir, vec3 sunE, vec3 skyE, float endU, out vec3 outT, out vec3 outL) {',
      '  float sinV = max(dot(dir, upDir), 0.02);',
      '  float cosS = dot(dir, sunDir);',
      '  float thickW = smoothstep(0.03, 0.28, hazeP.x);',
      '  float g = mix(min(0.84, hazeP.z + 0.14), hazeP.z, thickW);',
      '  g = mix(g, min(g, 0.52), moonLightW);',
      '  float phBody = (1.0 - g * g) / (12.5663706 * pow(max(1.0 + g * g - 2.0 * g * cosS, 1e-3), 1.5));',
      '  float gFwd = min(0.96, g + 0.25);',
      '  float phFwd = (1.0 - gFwd * gFwd) / (12.5663706 * pow(max(1.0 + gFwd * gFwd - 2.0 * gFwd * cosS, 1e-3), 1.5));',
      '  float hOvercastIso = smoothstep(0.55, 0.95, clamp(max(cloudAirShade, farAirShade), 0.0, 1.0)) * smoothstep(0.65, 0.25, cloudSkyT);',
      '  float fwdMix = mix(0.28, 0.12, thickW) * (1.0 - hOvercastIso) * (1.0 - 0.78 * moonLightW);',
      '  float isoMix = mix(mix(0.04, 0.22, thickW), 1.0, hOvercastIso);',
      '  float ph = mix((1.0 - fwdMix) * phBody + fwdMix * phFwd, 0.0795775, isoMix);',
      '  vec3 tau0 = hazeP.x * pow(vec3(640.0, 550.0, 460.0) / 550.0, vec3(-hazeP.y));',
      '  float muS = max(dot(sunDir, upDir), 0.05);',
      // Eddington delta-scaling (1 - w0*g^2 ≈ 0.52): 에어로졸 전방 산란광은 소멸되지 않고 태양 빔과 함께 하부 연무층까지 침투합니다.
      '  vec3 tauSunEff = tau0 * (1.0 - 0.52 * hazeP.w * g * g);',
      '  vec3 a = tauSunEff / muS - tau0 / sinV;',
      '  vec3 e0 = tau0 / sinV * exp(-tau0 / sinV);',
      '  vec3 safeA = mix(a, vec3(1e-4), step(abs(a), vec3(1e-4)));',
      '  vec3 intG = mix((exp(-a * endU) - exp(-a)) / safeA, vec3(1.0 - endU) * exp(-a * 0.5 * (1.0 + endU)), step(abs(a), vec3(1e-4)));',
      '  outT = exp(-tau0 / sinV * (1.0 - endU));',
      // 반구 하늘 조도(skyE)의 물리적 등방 산란 휘도는 skyE / PI (≈ 0.3183 * skyE)이며, 연무 다중산란과 지표 반사가 더해집니다.
      // 기존 0.115~0.175 는 배경 레일리 하늘보다 연무 자체 휘도가 절반 이하로 어두워 지평선 위(EL 2°~15°)에 탁하고 어두운 띠를 만들었습니다.
      '  float msBoost = mix(0.28, 0.36, 1.0 - exp(-hazeP.x * 2.2));',
      // 2026-12-03: 해 방향 지평선 연무 강조는 직사광이 공기에 닿는 비율만큼만 적용.
      '  float sunHorGlow = max(0.0, cosS) * exp(-sinV / 0.22) * 0.10 * (1.0 - clamp(max(cloudAirShade, farAirShade), 0.0, 1.0)) * (1.0 - 0.75 * moonLightW);',
      // 2026-12-03 덱 아래: 빛장이 위(밑면 휘도 E/π)와 아래(땅, 알베도 ~0.1)로 갈려 공 평균 휘도가 E·(1 + 0.1)/(2π) ≈ 0.175·E — 연무의 평형 휘도는 그 평균.
      //   맑은 날 계수(0.28~0.36, 하늘 + 다중 산란)를 그대로 쓰면 지평선 연무가 밑면보다 두 배 밝은 흰 띠가 됐음(CIE 흐린 하늘: 지평선은 천정의 1/3).
      '  float skyMs = mix(msBoost, 0.175, clamp(max(cloudAirShade, farAirShade), 0.0, 1.0));',
      '  vec3 skyL = skyE * (skyMs + sunHorGlow);',
      '  outL = hazeP.w * (sunE * ph * e0 * intG + skyL * (vec3(1.0) - outT));',
      '}',
      'float volCloudAirKm(vec3 rayDir, vec2 uv) {',
      '  if (cloudAirShade <= 0.0 && farAirShade <= 0.0) return 0.0;',
      '  float sinT = dot(rayDir, normalize(vCameraPosition));',
      '  float effShade = max(cloudAirShade, farAirShade);',
      '  float k = terrainDistOn > 0.5 ? terrainDistDecodeKm(texture(terrainDist, uv)) : 1e9;',
      '  if (k < 1e8) return effShade * min(k, 350.0);',
      // 광역 두꺼운 구름 덮개가 사방을 닫을 때(effShade > 0.72 이고 투과율 cloudSkyT < 0.45)만 구름 꼭대기 아래 대류권 하부 공기 기둥도 그늘에 들어갑니다.
      // 기존 sinT > 0.02(EL 1.15°) 계단 조건은 지평선(0°~1.15°)에만 그림자 길이 0km 를 주고 1.15° 위부터 갑자기 80km 그림자를 걸어 지평선 위 암흑 띠를 만들었습니다.
      '  float canopy = smoothstep(0.72, 0.95, effShade) * smoothstep(0.52, 0.22, cloudSkyT);',
      '  if (canopy <= 0.001) return 0.0;',
      '  float horEase = smoothstep(-0.005, 0.08, sinT);',
      '  return canopy * canopy * effShade * horEase * min(max(cloudAirTopKm, 1.5) / max(sinT, 0.08), 65.0);',
      '}',
      // §129 해 쪽 능선 그림자 속 공기의 길이(km) — 눈에서 시작하는 그늘 구간(Bruneton shadow_length 의 뜻과 같음).
      // 능선 하나(눈 위 높이 z, 해 방위로 거리 D)가 해 방향과 직각으로 길게 놓였다고 보고(지형 셰이더 hazeLitWeight 와 같은 모형),
      // 시선 위 점(거리 s)이 능선 꼭대기 너머로 해를 보는 조건 tanα·(D − u) > z − h 를 s 에 대해 풉니다(u = s·cosθ·cosΔφ, h = s·sinθ).
      'float volTerrainShadowKm(vec3 rayDir, float maxKm) {',
      '  if (sunRidgeOn < 0.5) return 0.0;',
      '  vec2 zd = sunRidgeZDFrom(sunRidgeTex) * 1e-3;',
      // 능선이 눈보다 낮으면(바다 지평선 — 곡률 낙차뿐) 지형 그림자는 없습니다. 지구 그림자는 takram 이 이미 셉니다.
      '  if (zd.x <= 0.0 || zd.y <= 0.0) return 0.0;',
      '  vec3 up = normalize(vCameraPosition);',
      '  float sinT = dot(rayDir, up), cosT = sqrt(max(0.0, 1.0 - sinT * sinT));',
      '  float sinA = dot(sunDirection, up), tanA = sinA / sqrt(max(1e-6, 1.0 - sinA * sinA));',
      '  vec3 hr = rayDir - up * sinT, hs = sunDirection - up * sinA;',
      '  float cosP = (length(hr) > 1e-5 && length(hs) > 1e-5) ? dot(normalize(hr), normalize(hs)) : 0.0;',
      '  float K = tanA * zd.y - zd.x;',
      '  if (K > 0.0) return 0.0;',
      '  float c = tanA * cosT * cosP - sinT;',
      '  float sLit = c < -1e-6 ? K / c : 1e9;',
      '  float sBeyond = cosP * cosT > 1e-4 ? zd.y / (cosT * cosP) : 1e9;',
      // 해가 지평선 아래 2° 로 내려가면 지구 그림자에 맡깁니다(그 아래는 능선 너머 공기도 이미 그늘 — 두 번 빼지 않게).
      '  return clamp(min(sLit, sBeyond), 0.0, maxKm) * smoothstep(-0.035, 0.0, sinA);',
      '}',
      // 대기 중 경계층 에어로졸에 의한 3D 빛커튼(내림빛 / 박명광선 / Aerosol Crepuscular Light Curtain):
      // 시선 위 경계층 에어로졸 구간(0 .. spanKm)을 6 스텝으로 적분하며 각 지점 P(s)에서 태양(또는 밤의 달) 방향(sunDir)으로 광선을 쏘아
      // 구름 슬랩 밑면(farBaseKm / cloudAirBaseKm)과의 3D 교차점 구름 투과율 및 산 능선 그림자(terShKm)를 평가합니다.
      // 구름 틈새로 쏟아지는 직사광 빔과 구름 그림자 사이의 공간 명암비(outContrast)를 함께 산출해 에어로졸 전방 산란 장막을 형성합니다.
      'vec4 volSampleGrowthSlot(vec2 planeKm, int slot) {',
      '  float laneF = slot == 0 ? farGrowthLane.x : slot == 1 ? farGrowthLane.y : slot == 2 ? farGrowthLane.z : farGrowthLane.w;',
      '  if (laneF < -0.5) return vec4(0.5, 0.0, 0.5, 0.0);',
      '  int lane = int(laneF + 0.5);',
      '  float col = (lane == 1 || lane == 3) ? 1.0 : 0.0;',
      '  float row = (lane >= 2) ? 1.0 : 0.0;',
      '  vec2 localUv = fract(planeKm / max(farGrowthExtentKm, 1.0) + 0.5);',
      '  vec2 atlasUv = vec2(col, row) * 0.5 + (vec2(0.5 / 128.0) + localUv * (127.0 / 128.0)) * 0.5;',
      '  return texture(farGrowthTex, atlasUv);',
      '}',
      'float volSampleCurtainSlot(vec2 planeKm, int slot) {',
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
      '  vec4 mM = farMacroMask[slot];',
      '  vec2 wUv = planeKm / max(farTileKm, 0.5) + wDr;',
      '  float fA = dot(texture(farWeatherTex, wUv + farLife.xy), wM);',
      '  float fB = farLifeW > 0.0 ? dot(texture(farWeatherTex, wUv + farLife.zw), wM) : fA;',
      '  float dens = farLifeW > 0.0 ? genusSheetMix(vec4(fA), vec4(fB), vec4(farLifeW)).x : fA;',
      '  vec2 wUvB = genusSheetB((planeKm + dKm) / max(farTileKm, 0.5));',
      '  float fBA = dot(texture(farWeatherTex, wUvB + farLife.xy), wM);',
      '  float fBB = farLifeW > 0.0 ? dot(texture(farWeatherTex, wUvB + farLife.zw), wM) : fBA;',
      '  float densB = farLifeW > 0.0 ? genusSheetMix(vec4(fBA), vec4(fBB), vec4(farLifeW)).x : fBA;',
      '  dens = genusSheetMix(vec4(dens), vec4(densB), vec4(genusSheetW(planeKm + dKm))).x;',
      '  if (farLsAmt > 0.0) dens = pow(clamp(dens, 0.0, 1.0), exp(-farLsAmt * 0.85 * (2.0 * farLsField(planeKm + dKm) - 1.0)));',
      '  if (farMacroOn > 0.5) {',
      '    vec2 mUv = (planeKm + mDr) / max(farMacroExtentKm, 1.0) + 0.5;',
      '    float mCov = (mUv.x < 0.0 || mUv.x > 1.0 || mUv.y < 0.0 || mUv.y > 1.0) ? cFb : dot(farMacroPairAt(mUv, farMacroMix), mM);',
      '    if (lCol >= -0.5) {',
      '      vec4 sVec = farMacroLutVec(mCov);',
      '      float gMS = lCol < 0.5 ? sVec.x : lCol < 1.5 ? sVec.y : lCol < 2.5 ? sVec.z : sVec.w;',
      '      dens = clamp((dens - gMS) / max(1.0 - gMS, 1e-3), 0.0, 1.0);',
      '    } else {',
      '      dens *= mCov;',
      '    }',
      '  }',
      '  float growTauMul = 1.0;',
      '  if (farGrowthOn > 0.5 && farGrowthStrength > 0.001) {',
      '    float gEnv = 1.0 - smoothstep(0.65 * farGrowthExtentKm, 1.35 * farGrowthExtentKm, length(planeKm));',
      '    float gMix = clamp(farGrowthStrength * gEnv, 0.0, 0.85);',
      '    if (gMix > 0.001) {',
      '      vec4 gr = volSampleGrowthSlot(planeKm, slot);',
      '      float dryCut = mix(0.84, 1.08, smoothstep(0.22, 0.78, gr.r));',
      '      dens = clamp(mix(dens, mix(dens, gr.g, 0.58) * dryCut, gMix), 0.0, 1.0);',
      '      float wLift = max(0.0, (gr.b - 0.5) * 2.0);',
      '      growTauMul = 1.0 + (0.20 * wLift + 0.32 * gr.a) * gMix;',
      '    }',
      '  }',
      '  if (dens <= 0.005) return 1.0;',
      '  dens = pow(dens, clamp(dp, 0.4, 2.0));',
      '  return exp(-min(tauV * growTauMul * dens * 1.35, 6.0));',
      '}',
      // 지표면(땅·물·건물 옥상/외벽) 3D 위치 worldPosKm에서 광원(sunDirection) 또는 반사 방향(reflDir)으로 광선을 쏘아
      // 실제 3D 구름 슬랩(슬롯 0..3)을 통과하는 국소 구름 투과율(0..1)을 계산합니다.
      'float volEvalSurfaceCloudTrans(vec3 worldPosKm, vec3 upDir, vec3 lightDir) {',
      '  if (farWeatherOn < 0.5) return 1.0;',
      '  float sinL = dot(lightDir, upDir);',
      '  float globalTr = clamp(1.0 - max(cloudAirShade, farAirShade), 0.0, 1.0);',
      '  float slabW = smoothstep(0.005, 0.045, sinL);',
      '  if (slabW <= 0.001) return globalTr;',
      '  float hSurfKm = max(0.0, length(worldPosKm) - 6360.0);',
      '  float muL = max(sinL, 0.045);',
      '  float tr = 1.0;',
      '  for (int sl = 0; sl < 4; sl++) {',
      '    float bKm = sl == 0 ? farBaseKm.x : sl == 1 ? farBaseKm.y : sl == 2 ? farBaseKm.z : farBaseKm.w;',
      '    float thKm = sl == 0 ? farThickKm.x : sl == 1 ? farThickKm.y : sl == 2 ? farThickKm.z : farThickKm.w;',
      '    float tv = sl == 0 ? farTauV.x : sl == 1 ? farTauV.y : sl == 2 ? farTauV.z : farTauV.w;',
      '    float hCloudKm = bKm + 0.35 * max(thKm, 0.2);',
      '    if (bKm >= -0.2 && tv > 1e-4 && hCloudKm > hSurfKm + 0.03) {',
      '      float tKm = clamp((hCloudKm - hSurfKm) / muL, 0.0, 65.0);',
      '      vec3 dRel = (worldPosKm + lightDir * tKm) - farOriginKm;',
      '      vec2 planeKm = vec2(dot(dRel, farEast), dot(dRel, farNorth));',
      '      tr *= volSampleCurtainSlot(planeKm, sl);',
      '    }',
      '  }',
      '  return mix(globalTr, tr, slabW);',
      '}', ...VOL_SURFACE_CLOUD_SOFT_GLSL,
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
      'void volEvalAerosolCurtain(vec3 camPosKm, vec3 rayDir, vec3 upDir, vec3 sunDir, float maxDistKm, float terShKm, vec2 screenUv, out float outLit, out float outContrast) {',
      '  float effShade = clamp(max(cloudAirShade, farAirShade), 0.0, 1.0);',
      '  float meanT = clamp(1.0 - 0.78 * effShade, 0.08, 0.95);',
      '  outLit = meanT; outContrast = 0.0;',
      '  float sinSun = dot(sunDir, upDir);',
      // 인위적인 계단 조건문 대신, 태양 고도 광량 × 구름 틈새 대비(brokenW) × 연무 가시성(aerosolW)으로 연속적인 빛커튼 유효 세기(curtainStrength)를 구하고,
      // 이 세기에 비례해 샘플링 걸음 수(stepsF = 4.0 * curtainStrength, 4 → 3 → 2 → 1 → 0) 자체가 연속적으로 줄어들어 빛이 사라지면 루프 연산도 저절로 0회가 되게 합니다.
      '  float sunW = smoothstep(-0.015, 0.14, sinSun);',
      '  float brokenW = farWeatherOn > 0.5 ? smoothstep(0.02, 0.18, effShade) * smoothstep(0.95, 0.68, effShade) * (1.0 - smoothstep(10.0, 12.0, cloudAirBaseKm)) : 0.0;',
      '  float ridgeW = clamp(terShKm / 0.35, 0.0, 1.0) * (1.0 - effShade * 0.85);',
      '  float aerosolW = smoothstep(0.012, 0.18, hazeP.x);',
      '  float curtainStrength = sunW * max(brokenW, ridgeW) * aerosolW;',
      '  float stepsF = 4.0 * curtainStrength;',
      '  int nSteps = int(ceil(stepsF));',
      '  int pSlot = -1;',
      '  float pBaseKm = clamp(cloudAirBaseKm, 0.25, 4.5);',
      '  if (nSteps > 0 && brokenW > 0.001) {',
      '    for (int sl = 3; sl >= 0; sl--) {',
      '      float b = sl == 0 ? farBaseKm.x : sl == 1 ? farBaseKm.y : sl == 2 ? farBaseKm.z : farBaseKm.w;',
      '      float tv = sl == 0 ? farTauV.x : sl == 1 ? farTauV.y : sl == 2 ? farTauV.z : farTauV.w;',
      '      if (b >= 0.05 && b <= 6.5 && tv > 0.08) { pSlot = sl; pBaseKm = b; break; }',
      '    }',
      '  }',
      '  float zCam = max(0.0, length(camPosKm) - 6360.0);',
      '  float sinV = dot(rayDir, upDir);',
      '  float spanKm = clamp(min(maxDistKm, 16.0), 0.35, 16.0);',
      '  float muS = max(sinSun, 0.035);',
      '  vec2 p0 = floor(screenUv * jitterGrid);',
      '  float jitter = fract(52.9829189 * fract(0.06711056 * p0.x + 0.00583715 * p0.y));',
      '  float wSum = 0.0, litSum = 0.0, litSqSum = 0.0;',
      '  float denom = max(1.0, stepsF);',
      '  for (int k = 0; k < 4; k++) {',
      '    if (k >= nSteps) break;',
      '    float stepWeight = clamp(stepsF - float(k), 0.0, 1.0);',
      '    float uStep = (float(k) + 0.15 + 0.70 * jitter) / denom;',
      '    float sKm = spanKm * (uStep * uStep * 0.65 + uStep * 0.35);',
      '    float hKm = max(0.0, zCam + sKm * sinV + (sKm * sKm) / 12720.0);',
      '    float w = exp(-hKm / 1.35) * (0.45 + 0.90 * uStep) * stepWeight;',
      '    float stepVis = sKm >= terShKm ? 1.0 : smoothstep(max(0.0, terShKm - 0.35), terShKm + 0.05, sKm);',
      '    if (stepVis > 0.01 && pSlot >= 0) {',
      '      float dh = pBaseKm - hKm;',
      '      if (dh > -0.35) {',
      '        float tSunKm = clamp(max(0.0, dh) / muS, 0.0, 48.0);',
      '        vec3 hit = camPosKm + rayDir * sKm + sunDir * tSunKm;',
      '        vec3 dRel = hit - farOriginKm;',
      '        vec2 planeKm = vec2(dot(dRel, farEast), dot(dRel, farNorth));',
      '        float tr = volSampleCurtainSlot(planeKm, pSlot);',
      '        if (pSlot > 0) {',
      '          float bUpper = pSlot == 3 ? farBaseKm.z : pSlot == 2 ? farBaseKm.y : farBaseKm.x;',
      '          if (bUpper > pBaseKm + 0.3 && bUpper <= 6.8) {',
      '            float tSun2 = clamp(max(0.0, bUpper - hKm) / muS, 0.0, 55.0);',
      '            vec3 dRel2 = (camPosKm + rayDir * sKm + sunDir * tSun2) - farOriginKm;',
      '            tr *= volSampleCurtainSlot(vec2(dot(dRel2, farEast), dot(dRel2, farNorth)), pSlot - 1);',
      '          }',
      '        }',
      '        stepVis *= tr;',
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
      'uniform float cityAz[36];',
      'uniform float cityAzOn;',
      'uniform vec3 cityNorth;',
      'uniform vec3 cityEast;',
      'float volCityAzGain(vec3 rd) {',
      '  if (cityAzOn < 0.5) return 1.0;',
      '  float cSin = dot(rd, normalize(vCameraPosition));',
      '  vec2 cHoriz = vec2(dot(rd, cityEast), dot(rd, cityNorth));',
      '  float horizLen = length(cHoriz);',
      '  float horizW = (1.0 - smoothstep(0.04, 0.36, abs(cSin))) * smoothstep(0.35, 0.75, horizLen);',
      '  if (horizW <= 1e-4) return 1.0;',
      '  float cA = mod(degrees(atan(cHoriz.x, cHoriz.y)) + 360.0, 360.0) / 10.0 - 0.5;',
      '  int cI = int(floor(cA)); float cU = cA - floor(cA);',
      '  float cS = cU * cU * (3.0 - 2.0 * cU);',
      '  float cAz = mix(cityAz[(cI + 36) % 36], cityAz[(cI + 37) % 36], cS);',
      '  return mix(1.0, cAz, horizW);',
      '}',
      head.replace('void mainImage(', 'void volBaseImage('),
    ].join('\n'));
    src = src.replace(skyA, [
      // 구름이 없으면(겹칠 층이 아직 없음) 불투명도 0 — 아래 HAS_OVERLAY 가 있으면 그 알파로 바뀝니다.
      'outputColor.a = cloudAlphaOut > 0.5 ? 0.0 : 1.0;',
      '    if (terrainDistOn > 0.5) {',
      // 땅 알갱이(groundGrain): 전경(<2km)과 능선·건물 실루엣은 1.0 반경으로 흩뿌리고, 먼 산·건물 내부는 거리에 비례해 반경(1.0→0.25)을 줄여 원근감을 유지합니다.
      '      vec4 vtDist0 = texture(terrainDist, uv);',
      '      float vtKm0 = terrainDistDecodeKm(vtDist0);',
      '      float vtIsBld0 = (vtDist0.b > 0.25 && vtDist0.b <= 0.5) ? 1.0 : 0.0;',
      '      float vtGrainR = vtKm0 >= 1e8 ? 0.75 : mix(0.24, 0.75, exp(-max(vtKm0 - 1.5, 0.0) / 4.5));',
      '      vtGrainR *= mix(1.0, 0.55, vtIsBld0);',
      '      vec2 vtUv = volGrainUv(uv, vtGrainR, 0.0);',
      '      vec4 vtDistRaw = texture(terrainDist, vtUv);',
      // 건물 · 땅 · 바다 화소인데 흩어진 표본이 하늘이거나 다른 표면 종류이면 원래 화소를 씁니다 — 윤곽 번짐 및 하늘 비침 방지.
      '      if (groundGrain > 0.5 && vtKm0 < 1e8 && (terrainDistDecodeKm(vtDistRaw) >= 1e8 || abs(vtDistRaw.b - vtDist0.b) > 0.15)) {',
      '        vtDistRaw = vtDist0; vtUv = uv;',
      '      }',
      '      float vtKm = terrainDistDecodeKm(vtDistRaw);',
      '      if (vtKm < 1e8) {',
      '        outputColor.rgb = vec3(0.0);',
      // §129 지형 빛 판: 알베도(rgb)·햇빛 몫(a) 위에 takram 의 해·하늘 조도와 대기 원근을 하늘과 같은 값으로 입힙니다.
      // 하늘 조도는 수평면(위를 봄) 몫, 해는 원반을 마주한 조도 × 지형 셰이더의 ndl·그림자. 지형은 불투명(알파 1).
      '        if (terrainLitOn > 0.5) {',
      '          vec4 vtLit = texture(terrainLit, vtUv);',
      // §157 지형 빛 판은 출력이 둘: 0 = sqrt(알베도)·해 몫, 1 = 하늘빛 몫(AO·반구)·젖음·구름을 뚫은 햇빛(terrainLook.ts).
      '          vec3 vtAlb = vtLit.rgb * vtLit.rgb;',
      '          vec4 vtL2 = texture(terrainLit2, vtUv);',
      `          float vtAmb = vtL2.r * ${LIT2_AMB_RANGE.toFixed(2)}, vtWet = vtL2.g, vtFill = vtL2.b;`,
      '          vec3 vtP = vCameraPosition + rayDirection * vtKm;',
      // 땅 알갱이: 이웃 표본의 거리를 이 화소 시선에 대면 먼 표본이 대기 바닥(6360 km) 아래로 갈 수 있음 — 바닥 위로 올립니다.
      '          if (groundGrain > 0.5) vtP = normalize(vtP) * max(length(vtP), 6360.002);',
      '          vec3 vtUp = normalize(vtP);',
      '          vec3 vtSky, vtSkyUnused;',
      '          GetSunAndSkyIrradiance(vtP, vtUp, sunDirection, vtSky);',
      '          vec3 vtSun = GetSunAndSkyIrradiance(vtP, sunDirection, sunDirection, vtSkyUnused);',
      // 3D 볼륨 구름 그림자(땅·물·건물): 표면 3D 위치 vtP에서 태양(또는 달) 방향 sunDirection으로 구름층을 투사한 실제 국소 구름 투과율(vtCloudT)을 평가합니다.
      // 지형/건물/바다 패스에 일괄 반영되어 있던 광역 평균 구름 투과율(avgMeanT) 대비 국소 비율(vtCloudRel)로 복원·변조해,
      // 구름 덩어리 그림자가 산 능선, 들판, 바다 수면과 윤슬, 도심 건물 옥상과 외벽 위를 구름 이동과 1:1로 동기화되어 흘러가게 합니다.
      '          float vtCloudT = volEvalSurfaceCloudTransSoft(vtP, vtUp, sunDirection);',
      '          float vtCloudEffT = farWeatherOn > 0.5 ? vtCloudT : clamp(1.0 - max(cloudAirShade, farAirShade), 0.0, 1.0);',
      '          float vtLocalCloudy = farWeatherOn > 0.5 ? clamp(1.0 - vtCloudT, 0.0, 1.0) : max(vtL2.a, cloudAirShade);',
      '          vtSky = mix(vtSky, vec3(dot(vtSky, vec3(0.2126, 0.7152, 0.0722))), 0.75 * max(vtLocalCloudy, cloudAirShade * 0.65));',
      '          vec3 vtRad;',
      '          if (vtDistRaw.b > 0.5) {',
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
      '            vec3 refl = GetSkyRadiance(vtP, reflDir, 0.0, sunDirection, tRefl);',
      '            float seaSunBlock = clamp(1.0 - vtCloudEffT, 0.0, 1.0);',
      '            bool seaFullRefl = farSoftShadow > 0.5 && vtKm <= 12.0;',
      '            float reflCloudA = (farWeatherOn > 0.5 && seaFullRefl) ? clamp(1.0 - volEvalSurfaceCloudTrans(vtP, vtUp, reflDir), 0.0, 1.0) : clamp(max(vtLocalCloudy, max(cloudAirShade, farAirShade)), 0.0, 1.0);',
      '            float seaOvercast = reflCloudA;',
      '            if (seaFullRefl && seaSunBlock > 0.01) {',
      '              vec3 sunHor = sunDirection - vtUp * dot(sunDirection, vtUp);',
      '              float sunHorL = length(sunHor);',
      '              if (sunHorL > 1e-3) {',
      '                vec3 perpDir = normalize(cross(vtUp, sunHor / sunHorL));',
      '                vec3 reflHor = reflDir - vtUp * dot(reflDir, vtUp);',
      '                vec3 sideDir = normalize(perpDir * length(reflHor) + vtUp * dot(reflDir, vtUp));',
      '                vec3 tSide;',
      '                vec3 sideRefl = GetSkyRadiance(vtP, sideDir, 0.0, sunDirection, tSide);',
      '                float glareMask = smoothstep(0.35, 0.96, dot(reflDir, nSun));',
      '                refl = mix(refl, sideRefl, seaSunBlock * glareMask);',
      '              }',
      '            }',
      '            float sunElevSin = dot(vtUp, nSun);',
      '            vec3 clearRefl = mix(refl, vec3(dot(refl, vec3(0.2126, 0.7152, 0.0722))), 0.75 * seaOvercast);',
      '            clearRefl *= mix(1.0, clamp(cloudSkyT, 0.05, 1.0), seaOvercast);',
      '            float dRefl = 1e4;',
      '            float hasCloudBase = 1.0 - smoothstep(20.0, 45.0, cloudAirBaseKm);',
      '            float seaCloudReflW = seaOvercast * hasCloudBase;',
      '            if (seaCloudReflW > 0.005) {',
      '              float zCamV = max(0.0, length(vCameraPosition) - 6360.0);',
      '              float zVt = max(0.0, length(vtP) - 6360.0);',
      '              float reflBaseKm = clamp(cloudAirBaseKm + zCamV - zVt, 0.2, 20.0);',
      '              dRefl = clamp((sqrt(cosV * cosV + 2.0 * reflBaseKm / 6360.0) - cosV) * 6360.0, 0.2, 250.0);',
      '              vec3 reflStart = length(vtP) < 6360.002 ? vtUp * 6360.002 : vtP;',
      '              vec3 cloudRefl = volEvalWaterCloudRefl(reflStart, reflDir, vtUp, dRefl, reflCloudA, seaSunBlock);',
      '              refl = mix(clearRefl, cloudRefl, seaCloudReflW);',
      '            } else {',
      '              refl = clearRefl;',
      '            }',
      '            if (hazeOn > 0.5) {',
      '              vec3 rSunE, rSkyE, rT, rL;',
      '              volHazeIrradiance(vtP, vtUp, nSun, rSunE, rSkyE);',
      `              float uClR = exp(-min(dRefl, 1e4) * max(cosV, 0.03) / ${hazeScaleHeightKm.toFixed(2)});`,
      '              float uRefl = mix(0.0, uClR, seaCloudReflW);',
      '              volEvalHaze(reflDir, vtUp, nSun, rSunE, rSkyE, uRefl, rT, rL);',
      '              refl = refl * rT + rL;',
      '            }',
      '            float ssrMaxDistKm = farSoftShadow > 0.5 ? 18.0 : 10.0;',
      '            if (ssrOn > 0.5 && terrainLitOn > 0.5 && vtKm <= ssrMaxDistKm) {',
      '              vec3 nSsr = normalize(mix(vtUp, nWave, 0.45));',
      '              vec3 ssrDir = reflect(rayDirection, nSsr);',
      '              float ssrUp = dot(ssrDir, vtUp); if (ssrUp < 0.015) ssrDir = normalize(ssrDir + vtUp * (0.015 - ssrUp));',
      '              vec3 surfRelKm = rayDirection * vtKm;',
      '              float ssrRangeKm = farSoftShadow > 0.5 ? 24.0 : 14.0;',
      '              int ssrSteps = farSoftShadow > 0.5 ? 10 : 6;',
      '              float ssrTPrev = 0.02;',
      '              bool ssrHit = false;',
      '              float ssrHitT = 0.0;',
      '              vec2 ssrHitUv = vec2(0.0);',
      '              vec4 ssrHitDistRaw = vec4(0.0);',
      '              for (int si = 1; si <= 10; si++) {',
      '                if (si > ssrSteps) break;',
      '                float uS = float(si) / float(ssrSteps);',
      '                float ssrT = 0.02 + ssrRangeKm * (uS * uS);',
      '                vec3 pRel = surfRelKm + ssrDir * ssrT;',
      '                vec4 clip = ssrViewProjKm * vec4(pRel, 1.0);',
      '                if (clip.w <= 0.0) break;',
      '                vec2 hUv = (clip.xy / clip.w) * 0.5 + 0.5;',
      '                if (hUv.x < 0.002 || hUv.x > 0.998 || hUv.y < 0.002 || hUv.y > 0.998) break;',
      '                vec4 hDRaw = texture(terrainDist, hUv);',
      '                float sceneKm = terrainDistDecodeKm(hDRaw);',
      '                if (sceneKm < 1e8 && hDRaw.b <= 0.5) {',
      '                  float dDiff = length(pRel) - sceneKm;',
      '                  float thickKm = max(0.08, ssrT * 0.30);',
      '                  if (dDiff > 0.0 && dDiff < thickKm) { ssrHit = true; ssrHitT = ssrT; ssrHitUv = hUv; ssrHitDistRaw = hDRaw; break; }',
      '                }',
      '                ssrTPrev = ssrT;',
      '              }',
      '              if (ssrHit) {',
      '                float tLo = ssrTPrev, tHi = ssrHitT;',
      '                for (int bi = 0; bi < 2; bi++) {',
      '                  float tMid = 0.5 * (tLo + tHi);',
      '                  vec3 pMid = surfRelKm + ssrDir * tMid;',
      '                  vec4 clipM = ssrViewProjKm * vec4(pMid, 1.0);',
      '                  if (clipM.w > 0.0) {',
      '                    vec2 uvM = (clipM.xy / clipM.w) * 0.5 + 0.5;',
      '                    if (uvM.x >= 0.002 && uvM.x <= 0.998 && uvM.y >= 0.002 && uvM.y <= 0.998) {',
      '                      vec4 dRawM = texture(terrainDist, uvM);',
      '                      float scKmM = terrainDistDecodeKm(dRawM);',
      '                      if (scKmM < 1e8 && dRawM.b <= 0.5 && length(pMid) > scKmM) { tHi = tMid; ssrHitT = tMid; ssrHitUv = uvM; ssrHitDistRaw = dRawM; }',
      '                      else { tLo = tMid; }',
      '                    }',
      '                  }',
      '                }',
      '                vec4 hLit = texture(terrainLit, ssrHitUv);',
      '                vec3 hAlb = hLit.rgb * hLit.rgb;',
      '                vec4 hL2 = texture(terrainLit2, ssrHitUv);',
      `                float hAmb = hL2.r * ${LIT2_AMB_RANGE.toFixed(2)};`,
      '                float hFill = hL2.b;',
      '                float hIsBld = (ssrHitDistRaw.b > 0.25 && ssrHitDistRaw.b <= 0.5) ? 1.0 : 0.0;',
      '                float hNight = clamp(nightDark, 0.0, 1.0);',
      '                float hSpatialCity = mix(1.0, hFill, hNight);',
      '                float hAmbCurve = 0.08 + 0.92 * pow(clamp(hAmb, 0.0, 1.5), 1.25);',
      '                float hSunH = max(0.0, sunElevSin);',
      '                vec3 hitRad = hAlb * albedoScale * (1.0 / 3.14159265) * (vtSun * (hLit.a * vtCloudEffT) + (vtSky * mix(0.74, 1.0, vtCloudEffT) + vtSun * (hSunH * hFill * (1.0 - hNight))) * hAmb);',
      '                hitRad += (hAlb * albedoScale * mix(0.24, 1.65, hSpatialCity) + vec3(0.052, 0.038, 0.020) * pow(hSpatialCity, 1.25) * hNight * (1.0 - hIsBld)) * cityTerrainIrr * hAmbCurve;',
      '                hitRad += hAlb * albedoScale * nightAmbientIrr * hAmbCurve;',
      '                if (hIsBld > 0.5) hitRad += hAlb * albedoScale * cityUplightIrr * mix(0.30, 1.0, hSpatialCity) * 0.65;',
      '                float ssrHazeA = hazeOn > 0.5 ? clamp(1.0 - exp(-ssrHitT * (0.025 + 0.14 * hazeP.x)), 0.0, 0.85) : clamp(1.0 - exp(-ssrHitT * 0.02), 0.0, 0.55);',
      '                hitRad = mix(hitRad, refl, ssrHazeA);',
      '                float edgeFade = smoothstep(0.0, 0.08, ssrHitUv.x) * smoothstep(1.0, 0.92, ssrHitUv.x) * smoothstep(0.0, 0.10, ssrHitUv.y) * smoothstep(1.0, 0.86, ssrHitUv.y);',
      '                float distFade = (1.0 - smoothstep(ssrRangeKm * 0.55, ssrRangeKm, ssrHitT)) * (1.0 - smoothstep(ssrMaxDistKm * 0.65, ssrMaxDistKm, vtKm));',
      '                refl = mix(refl, hitRad, clamp(edgeFade * distFade * 0.86, 0.0, 0.86));',
      '              }',
      '            }',
      ...VOL_WATER_BODY_GLINT_GLSL,
      '            float seaStippleFade = 1.0 - smoothstep(2.5, 10.0, vtKm);',
      '            vtRad *= 1.0 + volCrossStipple(uv * jitterGrid) * 0.036 * seaStippleFade;',
      '          } else {',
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
      '            float ambCurve = 0.08 + 0.92 * pow(clamp(vtAmb, 0.0, 1.5), 1.25);',
      '            float contactAo = mix(1.0, mix(0.70, 1.0, smoothstep(0.0, 0.42, wallH)), isWall);',
      '            float vtSkyCloudMod = mix(0.74, 1.0, vtCloudEffT);',
      '            float vtFillCloudMod = mix(0.45, 1.0, vtCloudEffT);',
      '            vec3 groundBounce = (vtSky * vtSkyCloudMod + vtSun * vtSunH * vtCloudEffT) * 0.12 * (1.0 - 0.50 * wallH) * isWall;',
      '            vtRad = vtAlb * albedoScale * (1.0 / 3.14159265) * (vtSun * vtDirectLit + ((vtSky * vtSkyCloudMod + vtSun * vtSunH * vtFillLocal * vtFillCloudMod) * vtAmb + groundBounce) * contactAo);',
      // 야간 스카이글로우 간접광과 자연 야간광(별빛·달·박명 전환)을 중복 없이 적용
      '            vtRad += (vtAlb * albedoScale * mix(0.24, 1.65, spatialCity) + vec3(0.052, 0.038, 0.020) * pow(spatialCity, 1.25) * nightMask * (1.0 - isBld)) * cityTerrainIrr * ambCurve * contactAo;',
      '            vtRad += vtAlb * albedoScale * nightAmbientIrr * ambCurve * contactAo;',
      '            if (isBld > 0.5) {',
      '              float wallUplight = mix(1.0, 0.35, wallH);',
      '              vtRad += vtAlb * albedoScale * cityUplightIrr * mix(0.30, 1.0, spatialCity) * wallUplight * isWall;',
      '            }',
      // 젖은 갯벌·모래·내륙 수면(강·호수): 건물이 아닌 실제 지형(isBld < 0.5)에서만 스치는 각 하늘·구름 되비침 및 3D 구름 그림자 윤슬 적용
      '            if (isBld < 0.5 && vtWet > 0.004) {',
      '              float wCosV = max(0.02, -dot(rayDirection, vtUp));',
      '              float wF = 0.02 + 0.98 * pow(1.0 - wCosV, 5.0);',
      '              vec3 wReflDir = vtKm < 4.0 ? volWaterRippleReflDir(vtP, vtUp, rayDirection, 0.014, vtKm) : reflect(rayDirection, vtUp);',
      '              if (vtKm >= 4.0) { float wrUp = dot(wReflDir, vtUp); if (wrUp < 0.015) wReflDir = normalize(wReflDir + vtUp * (0.015 - wrUp)); }',
      '              vec3 wT;',
      '              vec3 wRefl = GetSkyRadiance(vtP, wReflDir, 0.0, sunDirection, wT);',
      '              bool wetFullRefl = farSoftShadow > 0.5 && vtKm <= 8.0;',
      '              float wReflCloudA = (farWeatherOn > 0.5 && wetFullRefl) ? clamp(1.0 - volEvalSurfaceCloudTrans(vtP, vtUp, wReflDir), 0.0, 1.0) : clamp(max(vtLocalCloudy, cloudAirShade), 0.0, 1.0);',
      '              if (wetFullRefl && wReflCloudA > 0.01 && cloudAirBaseKm < 45.0) {',
      '                float zCamW = max(0.0, length(vCameraPosition) - 6360.0);',
      '                float zVtW = max(0.0, length(vtP) - 6360.0);',
      '                float wReflBaseKm = clamp(cloudAirBaseKm + zCamW - zVtW, 0.2, 20.0);',
      '                float wDRefl = clamp((sqrt(wCosV * wCosV + 2.0 * wReflBaseKm / 6360.0) - wCosV) * 6360.0, 0.2, 250.0);',
      '                vec3 wReflStart = length(vtP) < 6360.002 ? vtUp * 6360.002 : vtP;',
      '                vec3 wCloudRefl = volEvalWaterCloudRefl(wReflStart, wReflDir, vtUp, wDRefl, wReflCloudA, clamp(1.0 - vtCloudT, 0.0, 1.0));',
      '                wRefl = mix(wRefl, wCloudRefl, wReflCloudA);',
      '              }',
      '              vtRad = mix(vtRad, wRefl, clamp(wF * vtWet, 0.0, 1.0));',
      // 해의 되비침(윤슬): 젖은 갯벌·내륙 수면에서도 3D 구름 투과율(vtCloudT)로 윤슬을 마스킹해 구름 그늘에서는 윤슬이 사라지고 구름 틈새에서만 반짝입니다.
      '              vec3 wV = -rayDirection;',
      '              vec3 wH = normalize(wV + sunDirection);',
      '              float wCosN = max(dot(wH, vtUp), 1e-3);',
      '              float wTan2 = max(0.0, 1.0 - wCosN * wCosN) / (wCosN * wCosN);',
      '              float wPg = min(exp(-min(wTan2 / 0.035, 50.0)) / (3.14159265 * 0.035 * pow(wCosN, 4.0)), 220.0);',
      '              float wFg = 0.02 + 0.98 * pow(1.0 - clamp(dot(wV, wH), 0.0, 1.0), 5.0);',
      '              float wetSunT = vtDirectLit;',
      '              vtRad += vtSun * min(wetSunT / max(vtSunH, 0.05), 1.0) * wFg * wPg / (4.0 * wCosV) * vtWet * 0.5;',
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
      '          #if defined(TRANSMITTANCE) || defined(INSCATTER)',
      '          vec3 vtT;',
      '          vec3 vtIn = max(GetSkyRadianceToPoint(vCameraPosition, vtP, min(shadowLength, vtKm), sunDirection, vtT), vec3(0.0));',
      // 구름층이 지평선 빛을 가릴 때 지형 앞 공기 원근의 푸른 채도는 줄이되, 투과 감쇠(vtT)와 흐린 날 확산 안개(vtIn)는 유지해 먼 산이 검게 죽지 않고 서서히 희미해지게 합니다.
      '          float vtAirBlock = max(cloudAirShade, farAirShade);',
      '          if (vtAirBlock > 0.01) {',
      '            float vtInL = dot(vtIn, vec3(0.2126, 0.7152, 0.0722));',
      '            float vtShFrac = clamp(min(shadowLength, vtKm) / max(vtKm, 0.01), 0.0, 1.0);',
      // 2026-12-03: 지형 앞 대기원근 확산 바닥(0.50) 제거 — cloudSkyT 투과율 그대로 반영.
      '            float vtDiffFloor = mix(cloudSkyT, 1.0, vtShFrac);',
      '            vtIn = mix(vtIn, mix(vec3(vtInL), vtIn, 0.35), vtAirBlock) * mix(1.0, vtDiffFloor, vtAirBlock);',
      '          }',
      '          #ifdef TRANSMITTANCE',
      '          vtRad *= vtT;',
      '          volSurfaceT = clamp(dot(vtT, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);',
      '          #endif',
      '          #ifdef INSCATTER',
      '          vtRad += vtIn;',
      '          vtRad += cityTerrainIrr * (0.025 * volCityAzGain(rayDirection) * (1.0 - exp(-vtKm * 0.14))) + nightAmbientIrr * (0.008 * (1.0 - exp(-vtKm * 0.10)));',
      '          #endif',
      '          #endif',
      '          outputColor.rgb = vtRad;',
      '          outputColor.a = 1.0;',
      '          volTerrainLitHit = 1.0;',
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
      '  {',
      '    vec3 fRd = normalize(vRayDirection);',
      '    vec3 fUp = normalize(vCameraPosition);',
      '    float fSin = dot(fRd, fUp);',
      '    float rCam = length(vCameraPosition);',
      '    vec4 fOv = vec4(0.0);',
      '    #ifdef HAS_OVERLAY',
      '    fOv = texture(overlayBuffer, uv);',
      '    #endif',
      '    float fTer = 0.0;',
      '    if (terrainDistOn > 0.5) { float k = terrainDistDecodeKm(texture(terrainDist, uv)); if (k < 1e8) fTer = 1.0; }',
      // 광역 두꺼운 구름 덮개(비구름·전천 흐림) 아래에서는 구름이 실제로 덮인 픽셀(fOv.a) 주변과 짙은 전천 흐림(cloudSkyT < 0.45)에서만 배경 대기를 상층 확산 투과광으로 중성화합니다.
      // 얇은 박무나 구름이 비어 있는 지평선 하늘까지 일괄 탈채도·감쇠시키면 지평선 위 하늘이 탁한 회갈색/먹색으로 죽는 현상이 생깁니다.
      '    float skyCanopy = smoothstep(0.75, 0.96, max(cloudAirShade, farAirShade)) * smoothstep(0.48, 0.18, cloudSkyT) * mix(0.25, 1.0, smoothstep(0.05, 0.65, fOv.a));',
      '    if (skyCanopy > 0.005 && fTer < 0.5 && fOv.a < 0.999) {',
      '      vec3 bgOnly = max(outputColor.rgb - fOv.rgb, vec3(0.0));',
      '      float bgL = dot(bgOnly, vec3(0.2126, 0.7152, 0.0722));',
      '      float bgBlue = clamp((bgOnly.b - bgOnly.r) / max(bgL, 1e-5), 0.0, 1.0);',
      '      vec3 greyBg = mix(bgOnly, vec3(bgL) * vec3(0.96, 0.98, 1.02), clamp(skyCanopy * (0.50 + 0.50 * bgBlue), 0.0, 1.0));',
      '      greyBg *= mix(1.0, clamp(cloudSkyT, 0.08, 1.0), skyCanopy);',
      '      outputColor.rgb = fOv.rgb + greyBg;',
      '    }',
      '    if (farHorizonOn > 0.5 && fTer < 0.5 && fOv.a < 0.995 && farBaseKm.x >= -0.5) {',
      '      vec3 accRgb = vec3(0.0);',
      '      float accA = 0.0;',
      '      float firstHit = 0.0;',
      '      volEvalFarLayer(vCameraPosition, fRd, rCam, farBaseKm.x, farThickKm.x, farTauV.x, farDensPow.x, farIce.x, farCoverFb.x, farWeatherMask[0], farMacroMask[0], vec2(farDriftU.x, farDriftV.x), vec2(farMacroDriftU.x, farMacroDriftV.x), vec2(farDriftKmU.x, farDriftKmV.x), farLutCol.x, uv, accRgb, accA, firstHit);',
      '      volEvalFarLayer(vCameraPosition, fRd, rCam, farBaseKm.y, farThickKm.y, farTauV.y, farDensPow.y, farIce.y, farCoverFb.y, farWeatherMask[1], farMacroMask[1], vec2(farDriftU.y, farDriftV.y), vec2(farMacroDriftU.y, farMacroDriftV.y), vec2(farDriftKmU.y, farDriftKmV.y), farLutCol.y, uv, accRgb, accA, firstHit);',
      '      volEvalFarLayer(vCameraPosition, fRd, rCam, farBaseKm.z, farThickKm.z, farTauV.z, farDensPow.z, farIce.z, farCoverFb.z, farWeatherMask[2], farMacroMask[2], vec2(farDriftU.z, farDriftV.z), vec2(farMacroDriftU.z, farMacroDriftV.z), vec2(farDriftKmU.z, farDriftKmV.z), farLutCol.z, uv, accRgb, accA, firstHit);',
      '      volEvalFarLayer(vCameraPosition, fRd, rCam, farBaseKm.w, farThickKm.w, farTauV.w, farDensPow.w, farIce.w, farCoverFb.w, farWeatherMask[3], farMacroMask[3], vec2(farDriftU.w, farDriftV.w), vec2(farMacroDriftU.w, farMacroDriftV.w), vec2(farDriftKmU.w, farDriftKmV.w), farLutCol.w, uv, accRgb, accA, firstHit);',
      '      float visA = accA * (1.0 - fOv.a);',
      '      if (visA > 0.004) {',
      // 4개 층을 먼저 알파 합성한 뒤 대표 적중 거리(firstHit)에서 대기 원근(GetSkyRadianceToPoint)을 딱 1번만 계산합니다(4회 → 1회).
      '        float effAirShade = clamp(max(cloudAirShade, farAirShade), 0.0, 1.0);',
      '        float shKm = effAirShade * min(firstHit, 350.0);',
      '        vec3 tAtm;',
      '        vec3 inAtm = max(GetSkyRadianceToPoint(vCameraPosition, vCameraPosition + fRd * firstHit, shKm, sunDirection, tAtm), vec3(0.0));',
      '        if (effAirShade > 0.01) {',
      '          float inL = dot(inAtm, vec3(0.2126, 0.7152, 0.0722));',
      '          float inBlue = clamp((inAtm.b - inAtm.r) / max(inL, 1e-5), 0.0, 1.0);',
      '          inAtm = mix(inAtm, vec3(inL), 0.55 * effAirShade * (0.4 + 0.6 * inBlue)) * mix(1.0, max(0.35, cloudSkyT), 0.50 * effAirShade);',
      '        }',
      '        accRgb = accRgb * tAtm + inAtm * accA;',
      '        vec3 skyVis = max(outputColor.rgb - fOv.rgb, vec3(0.0));',
      '        outputColor.rgb = fOv.rgb + skyVis * (1.0 - accA) + accRgb * (1.0 - fOv.a);',
      '        fCloudAlpha = visA;',
      '        fCloudRgb = accRgb * (1.0 - fOv.a);',
      '        fCloudDist = firstHit;',
      '        if (cloudAlphaOut > 0.5) outputColor.a = max(outputColor.a, clamp(fOv.a + visA, 0.0, 1.0));',
      '      }',
      '    }',
      // 일몰 직후 시민박명(해 고도 +1.5° ~ -7.0°) 지평선 황금·살구빛 여명 아치(Twilight Horizon Arch):
      // 구면 기하 그림자에서 굴절(~0.57°)과 성층권·상부 대류권 전방 다중 산란이 빠져 지평선(EL 0°~10°)이 일찍 어두워지는 현상을 보정합니다.
      '    float twSinSun = dot(fUp, sunDirection);',
      '    float twWindow = smoothstep(-0.122, -0.015, twSinSun) * smoothstep(0.032, -0.006, twSinSun);',
      '    if (twWindow > 0.001 && fTer < 0.5 && fSin > -0.025 && fSin < 0.34) {',
      '      vec3 twSunH = normalize(sunDirection - fUp * twSinSun + fUp * 1e-6);',
      '      vec3 twViewH = normalize(fRd - fUp * fSin + fUp * 1e-6);',
      '      float twCosAz = dot(twViewH, twSunH);',
      '      float twH = clamp(3.5 + (-twSinSun) * 95.0, 3.5, 14.0);',
      '      vec3 twSkyE;',
      '      vec3 twSunE = GetSunAndSkyIrradiance(vCameraPosition + fUp * twH, twSunH, sunDirection, twSkyE);',
      '      float twElBand = exp(-max(fSin, 0.0) / 0.072) * smoothstep(-0.02, 0.008, fSin);',
      '      float twMidBand = exp(-max(fSin, 0.0) / 0.19) * smoothstep(-0.02, 0.025, fSin);',
      '      float twAzCore = pow(max(0.0, 0.32 + 0.68 * twCosAz), 2.1);',
      '      float twAzWide = 0.24 + 0.76 * pow(max(0.0, 0.5 + 0.5 * twCosAz), 1.25);',
      '      vec3 twWarm = (twSunE * 0.035 + twSkyE * 0.24) * (twElBand * twAzCore * vec3(1.08, 0.98, 0.84) + twMidBand * twAzWide * vec3(0.58, 0.56, 0.54));',
      '      float twOvercast = clamp(max(cloudAirShade, farAirShade), 0.0, 1.0);',
      '      float twClear = (1.0 - fOv.a) * (1.0 - fCloudAlpha) * (1.0 - skyCanopy) * smoothstep(0.85, 0.25, twOvercast) * clamp(cloudSkyT, 0.0, 1.0);',
      '      outputColor.rgb += twWarm * twWindow * twClear;',
      '    }',
      '  }',
      // 도시 불빛 하늘(2026-11-13): 맑은 하늘 화소에 지평선 쪽이 밝은 인공 하늘빛. 구름·지형 화소는 뺌(구름 밑면은 구름 패스가 비춤).
      '  if (cityAirOn > 0.5) {',
      '    vec3 cRd = normalize(vRayDirection);',
      '    float cSin = dot(cRd, normalize(vCameraPosition));',
      '    vec4 cOv = vec4(0.0);',
      '    #ifdef HAS_OVERLAY',
      '    cOv = texture(overlayBuffer, uv);',
      '    #endif',
      '    float cTer = 0.0;',
      '    if (terrainDistOn > 0.5) { float k = terrainDistDecodeKm(texture(terrainDist, uv)); if (k < 1e8) cTer = 1.0; }',
      '    float cG = min(1.35, pow(0.85 / (max(cSin, 0.0) + 0.16), 0.65)) * (1.0 - 0.72 * smoothstep(0.12, 0.72, max(0.0, cSin)));',
      '    cG *= volCityAzGain(cRd);',
      '    outputColor.rgb += cityAir * cG * (1.0 - cOv.a) * (1.0 - fCloudAlpha) * (1.0 - cTer) * step(-0.02, cSin);',
      '  }',
      '  if (moonLightW > 0.001) {',
      '    vec3 mRd = normalize(vRayDirection);',
      '    vec3 mNSun = normalize(sunDirection);',
      '    float mTer = 0.0;',
      '    if (terrainDistOn > 0.5) { float mk = terrainDistDecodeKm(texture(terrainDist, uv)); if (mk < 1e8) mTer = 1.0; }',
      '    if (mTer < 0.5) {',
      '      vec4 mOv = vec4(0.0);',
      '      #ifdef HAS_OVERLAY',
      '      mOv = texture(overlayBuffer, uv);',
      '      #endif',
      '      float mCos = max(0.0, dot(mRd, mNSun));',
      '      float mGlare = pow(mCos, 14.0);',
      '      float mDamp = 1.0 / (1.0 + moonLightW * 5.0 * mGlare);',
      '      vec3 mBg = max(outputColor.rgb - mOv.rgb, vec3(0.0));',
      '      outputColor.rgb = mOv.rgb + mBg * mDamp;',
      '      fCloudRgb *= mDamp;',
      '    }',
      '  }',
      '  if (hazeOn < 0.5) {',
      '    if (cloudAlphaOut > 0.5) {',
      '      float baseCloudA = clamp(outputColor.a, 0.0, 1.0);',
      '      float keep0 = clamp(volSurfaceT * (1.0 - baseCloudA), 0.0, 1.0);',
      '      outputColor.a = clamp(1.0 - keep0, 0.0, 1.0);',
      '    }',
      '    return;',
      '  }',
      '  vec3 hRd = normalize(vRayDirection);',
      '  vec3 hUp = normalize(vCameraPosition);',
      '  vec3 hNSun = normalize(sunDirection);',
      '  float hS = dot(hRd, hUp);',
      '  float hSin = max(hS, 0.02);',
      '  float hKm = 1e9;',
      '  if (terrainDistOn > 0.5) {',
      '    float k0 = terrainDistDecodeKm(texture(terrainDist, uv));',
      '    float hGrainR = k0 >= 1e8 ? 1.0 : mix(0.25, 1.0, exp(-max(k0 - 1.5, 0.0) / 4.5));',
      '    vec2 hUv = volGrainUv(uv, hGrainR, 0.0);',
      '    float kG = terrainDistDecodeKm(texture(terrainDist, hUv));',
      '    float k = (groundGrain > 0.5 && kG >= 1e8 && k0 < 1e8) ? k0 : kG;',
      '    if (k < 1e8) hKm = k;',
      '  }',
      '  float hStipple = volCrossStipple(uv * jitterGrid);',
      '  float hGrainMod = clamp(1.0 + hStipple * 0.11, 0.82, 1.18);',
      `  float hH = ${hazeScaleHeightKm.toFixed(2)};`,
      // 2026-11-13 단일 산란을 지수 분포 연무층에서 직접 적분: 햇빛도 그 점까지 연무에 깎임(e^(−τ0·u/μs), u = e^(−h/H)).
      // 하강 시선(고산→바다, 혹은 높은 시점→도시 건물/지면)은 hSin = max(hS, 0.02) 및 지표 경계층 안개 농축 계수(hSurfFog)로
      // 먼 거리 건물과 지면이 거리에 비례해 충분히 안개에 잠기도록 적분합니다(기존 abs(hS)는 하강 시선을 상승 시선으로 오인해 광학 깊이가 1/abs(hS)에서 멈췄음).
      '  float zCam = max(0.0, length(vCameraPosition) - 6360.0);',
      '  float zTgt = hKm < 1e8 ? max(0.0, length(vCameraPosition + hRd * hKm) - 6360.0) : zCam;',
      '  float downScale = hKm < 1e8 ? exp(-0.5 * (zCam + zTgt) / hH) : 1.0;',
      '  float hTerPathScale = hKm < 1e8 ? mix(0.42, 1.0, smoothstep(0.25, 0.85, hazeP.x)) : 1.0;',
      '  float hSurfFog = 1.0;',
      // 2026-12-03 구름 밑면을 판(껍질)으로 보는 근사는 눈이 밑면 아래일 때만 맞음 — 눈이 밑면 위나 구름 속이면 껍질이 아래에 깔려 지상을 통째로 가리는 어두운 판이 됐음(수원 눈높이 260 m).
      // 분기 대신 연속: 눈 높이가 밑면 ±100 m 안에서 껍질 비중을 부드럽게 줄임(거리는 로그 공간에서 섞음).
      '  float dBaseShell = cloudAirBaseKm < 45.0 ? (sqrt(max(0.0, hS * hS + 2.0 * max(cloudAirBaseKm, 0.05) / 6360.0)) - hS) * 6360.0 : 1e4;',
      '  float dBaseCl = exp(mix(log(1e4), log(max(dBaseShell, 1e-3)), smoothstep(-0.10, 0.10, cloudAirBaseRelKm)));',
      '  float dClHorizon = max(dBaseCl, smoothstep(0.04, -0.01, hS) * 100.0);',
      // 2026-12-03 덱 아래 하늘 픽셀의 연무는 밑면까지만: 부피 구름(덱)은 배경(hBgPart)에 섞여 들어오므로, 대기 전체 기둥으로 연무를 깔면
      //   600 m 앞 밑면이 짙은 연무에 묻혀 덱이 안 보였음(하네스: 연무 끄면 덱 무늬, 켜면 한 가지 색). 그늘(운량 × 불투명도)만큼 끝 거리를 밑면 껍질로 연속 이동(로그 공간).
      '  float hBgEndKm = exp(mix(log(max(min(hKm, 1e4), 1e-3)), log(max(min(hKm, dBaseCl), 1e-3)), clamp(max(cloudAirShade, farAirShade), 0.0, 1.0)));',
      '  float hUBg = exp(-min(hBgEndKm * downScale * hTerPathScale * hSurfFog * hGrainMod, 1e4) * hSin / hH);',
      '  float hClKm = mix(dClHorizon, max(dClHorizon, fCloudDist), fCloudAlpha);',
      '  float hUCl = exp(-min(hClKm * hGrainMod, 1e4) * hSin / hH);',
      // 지형·건물·산 능선 앞의 공기 구간(0 .. hKm)이 실제로 태양/달 직사광을 받는 비율을 계산합니다.
      // 해나 달이 산 능선·건물 뒤에 가려져 있을 때(volTerrainShadowKm)나 지형/건물이 그늘(terrainLit.a = 0)일 때 지형·사물 앞에 밝은 전방 산란 헤일로가 뜨지 않게 차폐합니다.
      '  float hCosS = dot(hRd, hNSun);',
      '  float hSinSunRaw = dot(hUp, hNSun);',
      '  float hTerShKm = volTerrainShadowKm(hRd, min(hKm, 120.0));',
      '  float hSpanBgKm = min(hKm, hH / hSin * 2.5);',
      '  float hTerSunVis = clamp(1.0 - hTerShKm / max(hSpanBgKm, 0.05), 0.0, 1.0);',
      '  if (hKm < 1e8 && terrainLitOn > 0.5 && hCosS > 0.35) {',
      '    vec3 hTgtP = vCameraPosition + hRd * hKm;',
      '    float hTgtCloudT = volEvalSurfaceCloudTrans(hTgtP, normalize(hTgtP), hNSun);',
      '    float hTargetSunLit = clamp(texture(terrainLit, uv).a / max(0.04, hSinSunRaw), 0.0, 1.0) * hTgtCloudT;',
      '    float hFwdCone = smoothstep(0.35, 0.96, hCosS) * exp(-hKm / 18.0);',
      '    hTerSunVis *= mix(1.0, hTargetSunLit, hFwdCone);',
      '  }',
      '  vec4 hOv = vec4(0.0);',
      '  #ifdef HAS_OVERLAY',
      '  hOv = texture(overlayBuffer, uv);',
      '  #endif',
      '  vec3 hClPart = hOv.rgb + fCloudRgb;',
      '  float hClCov = clamp(hOv.a + fCloudAlpha, 0.0, 1.0);',
      // 에어로졸 3D 빛커튼(Aerosol Light Curtain): 시선 위 경계층 공기 기둥이 구름 틈새와 산 능선 너머로 받는 직사광 비율(hCurtainLit)과
      // 공간 명암 대비(hCurtainContrast)를 구해 에어로졸의 직사 Mie 전방 산란에 결합합니다.
      '  float hCurtainLit = 1.0, hCurtainContrast = 0.0;',
      '  volEvalAerosolCurtain(vCameraPosition, hRd, hUp, hNSun, min(hKm, max(hClKm, 4.0)), hTerShKm, uv, hCurtainLit, hCurtainContrast);',
      '  #ifdef HAS_SHADOW_LENGTH',
      '  float hExactShKm = texture(shadowLengthBuffer, uv).r;',
      '  float hExactLit = clamp(1.0 - hExactShKm / max(min(hKm, 12.0), 0.2), 0.0, 1.0);',
      '  hCurtainLit = mix(hCurtainLit, hExactLit, 0.55);',
      '  #endif',
      '  vec3 hSunE, hSkyE, hTBg, hLBg, hTCl, hLCl;',
      '  volHazeIrradiance(vCameraPosition, hUp, hNSun, hSunE, hSkyE);',
      '  float hCityGain = volCityAzGain(hRd);',
      '  float hElevFade = 1.0 - 0.72 * smoothstep(0.06, 0.62, abs(hS));',
      '  float hNightAerosol = mix(1.8, 4.4, smoothstep(0.10, 0.70, hazeP.x));',
      '  vec3 hNightSkyE = cityAir * hNightAerosol * hCityGain * hElevFade + nightAmbientIrr * 0.55;',
      '  hSkyE += hNightSkyE;',
      // 구름에 의해 일괄 감쇠된 평균 직사광(hSunE)을 이 시선 공기 기둥의 실제 3D 빛커튼 투과율(hCurtainLit)로 복원·변조합니다.
      '  float hEffShade = clamp(max(cloudAirShade, farAirShade), 0.0, 1.0);',
      '  float hAvgUnshade = 1.0 / max(1.0 - hEffShade, 0.35);',
      '  float hAerosolVis = smoothstep(0.015, 0.22, hazeP.x);',
      '  float hFwdBeam = smoothstep(-0.15, 0.92, hCosS);',
      '  float hBrokenGate = smoothstep(0.95, 0.68, hEffShade);',
      '  float hCurtainGain = mix(1.0, hCurtainLit * hAvgUnshade, 0.65 * hAerosolVis * hBrokenGate) * (1.0 + max(0.0, hCurtainContrast) * (0.50 + 0.65 * hFwdBeam) * hAerosolVis);',
      // 태양 방향(hCosS→1) 시선이 불투명 구름(hClCov→1)에 막히면 카메라~구름 사이 공기 기둥도 그 구름의 본영(umbra) 안에 들어가므로
      // 구름 조금(전역 shade 낮음) 상태에서도 구름 중심 위로 거짓 하얀 태양 글로우(gFwd=0.96)가 덮이지 않도록 국소 차폐합니다.
      '  float hSelfSunOcc = smoothstep(0.68, 0.985, hCosS) * smoothstep(0.28, 0.86, hClCov);',
      '  vec3 hSunEBg = hSunE * hTerSunVis * clamp(hCurtainGain, 0.10, 1.8) * (1.0 - 0.88 * hSelfSunOcc);',
      '  volEvalHaze(hRd, hUp, hNSun, hSunEBg, hSkyE, hUBg, hTBg, hLBg);',
      // 구름 앞 연무: 구름 덮개(hClCov), 3D 빛커튼 투과율(hCurtainLit), 국소 구름 본영(hSelfSunOcc)을 반영해 물리적 단일산란·확산산란을 계산합니다.
      '  float hCloudTopEff = min(max(cloudAirTopKm, 1.2), 2.6);',
      '  float hOwnFrac = clamp((hCloudTopEff / max(hClKm, 0.4)) * hClCov * (1.0 - 0.85 * hCurtainLit), 0.0, 0.42);',
      '  float hFwdBlock = max(smoothstep(0.25, 0.92, hCosS) * smoothstep(0.30, 0.88, hClCov) * (1.0 - smoothstep(0.15, 0.65, hCurtainLit)), hSelfSunOcc);',
      '  vec3 hSkyECl = hSkyE * mix(1.0, cloudSkyT, 0.45 * hOwnFrac);',
      '  vec3 hSunECl = hSunEBg * (1.0 - 0.35 * hOwnFrac) * (1.0 - 0.95 * hFwdBlock);',
      '  volEvalHaze(hRd, hUp, hNSun, hSunECl, hSkyECl, hUCl, hTCl, hLCl);',
      // 빛커튼 쉬머: 구름 틈새가 있을 때(hBrokenGate)만 에어로졸 농도와 전방 산란각에 비례해 가산합니다.
      '  float hCurtainShaft = max(0.0, hCurtainLit - 0.25 * hClCov) * smoothstep(0.02, 0.28, hEffShade) * hBrokenGate;',
      '  float hVeilPhase = (0.22 + 0.78 * pow(max(0.0, hCosS), 2.2)) * smoothstep(-0.08, 0.38, hS) * (1.0 - smoothstep(0.45, 0.92, hS));',
      '  vec3 hCurtainGlow = hSunE * hAvgUnshade * hTerSunVis * (hCurtainShaft * (0.45 + 0.75 * max(0.0, hCurtainContrast))) * hVeilPhase * (1.0 - hTBg) * (0.035 * hAerosolVis);',
      '  hLBg += hCurtainGlow * (1.0 - 0.85 * hSelfSunOcc);',
      '  hLCl += hCurtainGlow * (1.0 - 0.55 * hOwnFrac) * (1.0 - 0.92 * hFwdBlock);',
      '  vec3 hBgPart = max(outputColor.rgb - hClPart, vec3(0.0));',
      '  float hClMix = clamp(hClCov + (1.0 - hClCov) * 0.45 * hOwnFrac, 0.0, 1.0);',
      '  vec3 hFogPart = ((1.0 - hClMix) * hLBg + hClMix * hLCl) * (1.0 + hStipple * 0.025);',
      '  outputColor.rgb = hBgPart * hTBg + hClPart * hTCl + hFogPart;',
      '  if (hKm < 1e8 && terrainLitOn > 0.5) {',
      '    float hCityT = clamp(dot(hTBg, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);',
      '    outputColor.rgb += cityTerrainIrr * (0.055 * hCityGain * (1.0 - exp(-hKm * 0.08)) * (0.35 + 0.65 * hCityT));',
      '  }',
      // 2026-12-03 구름 · 안개 속: 내가 있는 곳은 하얗게 뿌옇고 멀어질수록 회색(구름 두께가 쌓임). 눈이 실제 구름 밑면 안쪽(+15 m 이하)으로 들어왔거나 낮은 층운/난층운 덱 아래일 때 연속 적용.
      //   색 = 구름 그늘로 줄기 전 하늘 조도의 등방 휘도(≈E/π), 거리 d 에 따라 근거리 흰색 → 원거리 회색(0.5). 가시거리 약 2.5 km.
      '  float vShade = clamp(max(cloudAirShade, farAirShade), 0.0, 1.0);',
      '  float vInCloud = max(1.0 - smoothstep(-0.08, 0.015, cloudAirBaseRelKm), (1.0 - smoothstep(0.015, 0.38, cloudAirBaseRelKm)) * smoothstep(0.45, 0.88, vShade) * 0.78) * vShade;',
      '  float vAmt = 0.0;',
      '  if (vInCloud > 0.001) {',
      '    float vD = (hKm < 1e8 ? hKm : 60.0) * hGrainMod;',
      '    float vNear = hKm < 1e8 ? smoothstep(0.03, 0.28, vD) : 1.0;',
      '    vAmt = clamp(vInCloud * (1.0 - exp(-vD / 2.2)) * vNear, 0.0, 1.0);',
      // 구름 밑면 근처 등방 휘도 ≈ 덱 아래 확산 조도 / π(hSkyE 가 이미 T·(해+하늘) + 야간 도시광).
      '    vec3 vFog = hSkyE * 0.318 * mix(1.0, 0.5, 1.0 - exp(-vD / 6.0)) * (1.0 + hStipple * 0.05);',
      '    outputColor.rgb = mix(outputColor.rgb, vFog, vAmt);',
      '  }',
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
      '      float uSkyFront = exp(-1.5 * hSurfFog * hSin / hH);',
      '      effHazeT = exp(-hazeP.x * (1.0 - uSkyFront) / hSin);',
      '      float vAmtSkyFront = vInCloud > 0.001 ? vInCloud * (1.0 - exp(-1.5 / 2.2)) : 0.0;',
      '      effCloudFogT = clamp((1.0 - clamp(hOv.a + fCloudAlpha, 0.0, 1.0)) * (1.0 - vAmtSkyFront), 0.0, 1.0);',
      '    }',
      '    float hazeKeep = mix(1.0, clamp(volSurfaceT * effHazeT, 0.0, 1.0), mix(0.22, 0.48, smoothstep(0.10, 0.65, hazeP.x)));',
      '    float lightKeep = clamp(effCloudFogT * hazeKeep, 0.0, 1.0);',
      '    outputColor.a = clamp(1.0 - lightKeep, 0.0, 1.0);',
      '  }',
      '}',
    ].join('\n');
    fx.uniforms.set('hazeOn', new Uniform(0));
    fx.uniforms.set('moonLightW', new Uniform(0));
    fx.uniforms.set('hazeP', new Uniform(new Vector4(0, 1, 0.7, 0.95)));
    fx.uniforms.set('terrainDist', new Uniform(null));
    fx.uniforms.set('terrainDistOn', new Uniform(0));
    fx.uniforms.set('cloudAlphaOut', new Uniform(0));
    fx.uniforms.set('terrainLit', new Uniform(null));
    fx.uniforms.set('terrainLit2', new Uniform(null));
    fx.uniforms.set('terrainLitOn', new Uniform(0));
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
    fx.uniforms.set('cityAz', new Uniform(new Array(36).fill(1)));
    fx.uniforms.set('cityAzOn', new Uniform(0));
    fx.uniforms.set('cityNorth', new Uniform(new Vector3(1, 0, 0)));
    fx.uniforms.set('cityEast', new Uniform(new Vector3(0, 0, 1)));
    fx.uniforms.set('seaSlopeVar', new Uniform(0.03));
    fx.uniforms.set('waterWind', new Uniform(new Vector4(0.866, 0.5, 3.0, 0.0)));
    fx.uniforms.set('ssrViewProjKm', new Uniform(new Matrix4()));
    fx.uniforms.set('ssrOn', new Uniform(1));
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
    const aerialBase = src;
    fx.setFragmentShader(applyLightingFixAerial(src, lightingFlags));
    return aerialBase;
  }
}

export function patchCloudsHazeAndCity(clouds: CloudsEffect): void {
  // 구름 패스 연무(takram HAZE)도 빛줄기가 없으면 구름 아래 공기를 햇빛 받는 것으로 셉니다 — 같은 그늘 비율을 곱함(흐린 날 해 둘레 밝은 원, 2026-11-12).
  {
    const cm = clouds.cloudsPass.currentMaterial as unknown as { fragmentShader: string; uniforms: Record<string, { value: unknown }>; needsUpdate: boolean };
    const hz = '  vec3 inscatter = sunIrradiance * phaseFunction(cosTheta) * shadowTransmittance;';
    const hd = '#ifdef HAZE\n\nvec4 approximateHaze(';
    if (!cm.fragmentShader.includes(hz) || !cm.fragmentShader.includes(hd)) throw new Error('volumetricScene: cloud haze anchor missing');
    const ap = '      applyAerialPerspective(cameraPosition, frontPosition, shadowLength, color);';
    if (!cm.fragmentShader.includes(ap)) throw new Error('volumetricScene: cloud aerial anchor missing');
    const sunHazeAnchor = '      vec3 sunIrradiance = getCloudsSunSkyIrradiance(position, height, skyIrradiance);';
    if (!cm.fragmentShader.includes(sunHazeAnchor)) throw new Error('volumetricScene: cloud sunIrradiance anchor missing');
    cm.fragmentShader = cm.fragmentShader.replace('vec4 getLayerDensity', [
      'uniform vec2 cloudHazeP;',
      'vec3 cloudSunHazeT(float hKm, float sinA, vec2 hp) {',
      '  if (hp.x <= 0.005) return vec3(1.0);',
      '  float h = max(0.0, hKm);',
      '  float sa = abs(sinA);',
      '  float ch1 = 1.0 / (sa + 0.0114 * exp(-2440.0 * sa * sa));',
      '  float ch2 = 1.0 / (sa + 0.0165 * exp(-1145.0 * sa * sa));',
      '  float m1 = exp(-h / 1.5) * ch1;',
      '  float m2 = exp(-h / 3.2) * ch2;',
      '  if (sinA < 0.0) {',
      '    float hMin = h - 0.5 * 7320.0 * sinA * sinA;',
      '    float hPenumbra = smoothstep(0.0, 0.18, hMin);',
      '    if (hPenumbra <= 0.0) return vec3(0.0);',
      '    float hSafe = max(hMin, 0.02);',
      '    m1 = max(0.0, 2.0 * exp(-hSafe / 1.5) * 87.7 - m1);',
      '    m2 = max(0.0, 2.0 * exp(-hSafe / 3.2) * 60.6 - m2);',
      '    vec3 tau0 = hp.x * pow(vec3(640.0, 550.0, 460.0) / 550.0, vec3(-hp.y));',
      '    return exp(-min(tau0 * (0.72 * m1 + 0.28 * m2), vec3(40.0))) * hPenumbra;',
      '  }',
      '  vec3 tau0 = hp.x * pow(vec3(640.0, 550.0, 460.0) / 550.0, vec3(-hp.y));',
      '  return exp(-min(tau0 * (0.72 * m1 + 0.28 * m2), vec3(40.0)));',
      '}',
      'vec4 getLayerDensity',
    ].join('\n'))
      .replace(hd, 'uniform float cloudAirShadeC;\nuniform float cloudSkyTC;\n' + hd)
      .replace(sunHazeAnchor, sunHazeAnchor + '\n      if (cloudHazeP.x > 0.005) sunIrradiance *= cloudSunHazeT(height * 0.001, dot(normalize(position), sunDirection), cloudHazeP);')
      .replace(hz, [
        '  vec3 inscatter = sunIrradiance * (1.0 - cloudAirShadeC) * phaseFunction(cosTheta) * shadowTransmittance;',
      ].join('\n'))
      // 불투명 구름 화소의 공기 원근은 구름 패스가 직접 더함(대기 효과는 겹쳐 그리지 않음).
      // 카메라~구름 앞면(frontPosition) 실제 거리 × 광역 구름 그늘(cEffShade)을 shadow_length 로 전달해
      // 두꺼운 흐림 아래 공기의 직사 Mie 전방 산란(태양 방향 하얀 원형 글로우)을 특이점 없이 물리적으로 제거합니다.
      .replace(ap, [
        '      {',
        '        vec3 cT;',
        '        float cEffShade = clamp(cloudAirShadeC, 0.0, 1.0);',
        '        float cDistM = length(frontPosition - cameraPosition);',
        '        float cShM = max(shadowLength, cDistM * cEffShade);',
        '        vec3 cIn = GetSkyRadianceToPoint(cameraPosition * METER_TO_LENGTH_UNIT, frontPosition * METER_TO_LENGTH_UNIT, cShM * METER_TO_LENGTH_UNIT, sunDirection, cT);',
        '        float cL = dot(cIn, vec3(0.2126, 0.7152, 0.0722));',
        '        cIn = mix(cIn, vec3(cL), 0.75 * cEffShade) * mix(1.0, cloudSkyTC, cEffShade);',
        '        color.rgb = color.rgb * cT + cIn * color.a;',
        '      }',
      ].join('\n'));
    cm.uniforms.cloudAirShadeC = { value: 0 };
    cm.uniforms.cloudSkyTC = { value: 1 };
    cm.uniforms.cloudHazeP = { value: new Vector2(0, 1) };
    // 도시 불빛 구름 밑면(2026-11-13): 땅에서 올라온 빛이 구름 밑면을 비춤 — 밑면에서 가장 밝고 구름 속으로 e^(−(1−g)·τ_밑에서) 로 줄어듦,
    // 높을수록 퍼져 약해짐 e^(−(h − 1 km)/4 km). cityUp 은 1 km 두꺼운 밑면이 보일 휘도(렌더 단위).
    const fin = '      // Finally multiply by scattering.';
    if (!cm.fragmentShader.includes(fin)) throw new Error('volumetricScene: cloud city anchor missing');
    cm.fragmentShader = cm.fragmentShader.replace('vec4 getLayerDensity', [
      'uniform vec3 cityUp;', 'uniform sampler2D cityTex;', 'uniform float cityTexOn;', 'uniform float cityExtentM;', 'uniform vec2 cityShiftM;',
      '// 밤 불빛 지도의 구름 밑면 배율(관측점 = 1)',
      'float cityF(vec3 position) {',
      '  if (cityTexOn < 0.5) return 1.0;',
      '  vec3 d = position - genusOrigin;',
      '  // genusOrigin 은 날씨 어긋남(ox, oy)만큼 관측점에서 옮겨져 있음 → 되돌려 관측점 중심으로',
      '  return texture(cityTex, (vec2(dot(d, genusEast), dot(d, genusNorth)) - cityShiftM) / cityExtentM + 0.5).r;',
      '}',
      'vec4 getLayerDensity',
    ].join('\n'))
      .replace(fin, '      radiance += cityUp * cityF(position) * exp(-0.15 * media.extinction * dot(weather.heightFraction * max(maxLayerHeights - minLayerHeights, vec4(1.0)), media.weight)) * exp(-(max(height, 0.0) - 1000.0) / 9500.0);\n' + fin);
    cm.uniforms.cityUp = { value: new Vector3() };
    cm.uniforms.cityTex = { value: null };
    cm.uniforms.cityTexOn = { value: 0 };
    cm.uniforms.cityExtentM = { value: 120000 };
    cm.uniforms.cityShiftM = { value: new Vector2() };
    cm.needsUpdate = true;
  }
}
