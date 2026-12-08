/**
 * cloudGenusShaders.ts — 구름 종류별 GLSL 셰이더 패치 및 유니폼 계층.
 * cloudGenus.ts(CPU/네이티브 날씨 타일 생성)에서 분리되었으며, 하위 호환성을 위해 cloudGenus.ts에서도 re-export됩니다.
 */
import { Vector3, Vector4 } from 'three';
import { smoothstep } from '../../utils/math';
import { COLUMN_N, DIFFUSE_G, DIFFUSE_GLSL, DIFFUSE_K, ICE_DIFFUSE_SCALE, INV_2PI, MU0_MIN, SKY_SECANT } from './cloudDiffuse';
import { FLOW_DEFAULTS, FLOW_D_POW, type FlowLayerParams } from './cloudFlow';
import { applyLightingFixClouds, LIGHTING_FIX_OFF, type LightingFixFlags } from './lightingFix';
import { injectTsun, syncTsunUniforms, tsunUniformValues, type TsunShaderConfig, type TsunUniformValues } from './cloudTsun';
import { perfMark } from '../../utils/perf/appPerf';
import { GENUS, type GenusKey, type GenusLayer, type GenusParams } from './cloudGenus';

const fp = <K extends keyof FlowLayerParams>(L: GenusLayer, k: K): number | undefined =>
  (L.opts?.[k as keyof NonNullable<GenusLayer['opts']>] as number | undefined) ??
  (FLOW_DEFAULTS as unknown as Record<string, number | undefined>)[k];
const param = <K extends keyof GenusParams>(L: GenusLayer, k: K): GenusParams[K] => (L.opts?.[k] ?? GENUS[L.genus][k]) as GenusParams[K];

type PatchableMaterial = { fragmentShader: string; uniforms: Record<string, { value: unknown }>; needsUpdate: boolean };
/**
 * 위키 optimization-review A2 · A3(2026-11-26): takram 다중 산란 근사를 같은 값으로 싸게.
 *  - 위상(이중 HG, 옥타브마다 2 pow)은 cosθ(시선 · 해 각)에만 달림 — 한 화소 안에서 일정하므로 처음 한 번만 세어 두고 다시 씀.
 *  - 옥타브 감쇠 exp(−τ·0.5ⁱ) 8 번 → 가장 작은 것 exp 1 번 + 제곱 7 번(e^(−τ/2ⁱ) = (e^(−τ/2ⁱ⁺¹))²).
 * 합 순서만 바뀜(부동소수 반올림 수준 차이). 구름 패스에만 있음(그림자 패스엔 이 함수가 없음).
 */
export const MULTI_SCATTER_ORIG = [
  'float approximateMultipleScattering(const float opticalDepth, const float cosTheta) {',
  '  // Multiple scattering approximation',
  '  // See: https://fpsunflower.github.io/ckulla/data/oz_volumes.pdf',
  '  // a: attenuation, b: contribution, c: phase attenuation',
  '  vec3 coeffs = vec3(1.0); // [a, b, c]',
  '  const vec3 attenuation = vec3(0.5, 0.5, 0.5); // Should satisfy a <= b',
  '  float scattering = 0.0;',
  '  float beerLambert;',
  '  #pragma unroll_loop_start',
  '  for (int i = 0; i < 12; ++i) {',
  '    #if UNROLLED_LOOP_INDEX < MULTI_SCATTERING_OCTAVES',
  '    beerLambert = exp(-opticalDepth * coeffs.y);',
  '    scattering += coeffs.x * beerLambert * phaseFunction(cosTheta, coeffs.z);',
  '    coeffs *= attenuation;',
  '    #endif // UNROLLED_LOOP_INDEX < MULTI_SCATTERING_OCTAVES',
  '  }',
  '  #pragma unroll_loop_end',
  '  return scattering;',
  '}',
].join('\n');
export const MULTI_SCATTER_FAST = [
  'float gMsCos = 2.0;',
  'float gMsPhase[MULTI_SCATTERING_OCTAVES];',
  'float approximateMultipleScattering(const float opticalDepth, const float cosTheta) {',
  '  if (cosTheta != gMsCos) {',
  '    gMsCos = cosTheta;',
  '    float gC = 1.0;',
  '    for (int i = 0; i < MULTI_SCATTERING_OCTAVES; ++i) { gMsPhase[i] = phaseFunction(cosTheta, gC); gC *= 0.5; }',
  '  }',
  '  float gC1 = mix(1.25, 2.15, smoothstep(-0.45, 0.75, cosTheta));',
  '  float gC2 = mix(0.28, 0.62, smoothstep(-0.45, 0.75, cosTheta));',
  '  float gSimT = 1.0 / (1.0 + gC1 * opticalDepth + gC2 * opticalDepth * opticalDepth);',
  '  float gA = exp2(-float(MULTI_SCATTERING_OCTAVES - 1));',
  '  float gBl = exp(-opticalDepth * gA);',
  '  float scattering = 0.0;',
  '  for (int i = MULTI_SCATTERING_OCTAVES - 1; i >= 1; --i) { scattering += gA * min(gBl, gSimT) * gMsPhase[i]; gBl *= gBl; gA *= 2.0; }',
  '  scattering += gBl * gMsPhase[0];',
  '  return scattering;',
  '}',
].join('\n');
export function patchMultiScatterCache(mat: PatchableMaterial): void {
  const src = mat.fragmentShader;
  const head = 'float approximateMultipleScattering(const float opticalDepth, const float cosTheta) {';
  const i = src.indexOf(head);
  if (i < 0) return;   // 그림자 패스 — 함수 없음
  const tail = '  return scattering;\n}';
  const j = src.indexOf(tail, i);
  const body = j > i ? src.slice(i, j + tail.length) : '';
  // 원식의 핵심 줄이 그대로인지 확인(공백 · 주석 차이는 허용) — 바뀌었으면 손대지 않음.
  if (!body || !/exp\(-opticalDepth \* coeffs\.y\)/.test(body) || !/coeffs\.x \* beerLambert \* phaseFunction\(cosTheta, coeffs\.z\)/.test(body) || !/vec3\(0\.5, 0\.5, 0\.5\)/.test(body)) {
    throw new Error('cloudGenus: multiscatter anchor changed');
  }
  mat.fragmentShader = src.slice(0, i) + MULTI_SCATTER_FAST + src.slice(i + body.length);
  mat.needsUpdate = true;
}
/** §126.6 햇빛 확산 투과(thru) 블록 — patchGenusShader 가 넣고 §138 injectGenusDiffuse 가 같은 글자를 찾아 바꿉니다(한 상수). */
const THRU_BLOCK = [
  '',
  '      {',
  '        // §168 구름 역광 및 태양 반대편 자기 그늘 감쇠 (Two-stream Similarity + Anti-Solar Self-Shadow):',
  '        // 태양 반대편(opticalDepth 가 큰 구름 뒷면·아랫면)과 역광 코어에서 다중 산란 과포화를 억제해 입체 음영을 만듭니다.',
  '        {',
  '          // §168 구름 역광 및 태양 반대편 자기 그늘 감쇠 (Reflective Front vs Attenuated Backlit Core):',
  '          // 태양 정면/측면 반사(cosTheta <= 0)는 상대적으로 유지하고, 태양을 등진 역광(cosTheta > 0)은 가장자리(thin rim)만 은빛 투과를 허용하며 두꺼운 내부는 급격히 어둡게 감쇠합니다.',
  '          float gFwdW = smoothstep(0.05, 0.85, cosTheta);',
  '          float gViewTau = -log(max(transmittanceIntegral, 1e-4));',
  '          float gThinRim = exp(-0.55 * opticalDepth) * exp(-0.45 * gViewTau);',
  '          float gFrontShadow = 1.0 / (1.0 + 0.18 * opticalDepth + 0.020 * opticalDepth * opticalDepth);',
  '          float gBackShadow = mix(',
  '            1.0 / (1.0 + 0.55 * opticalDepth + 0.18 * opticalDepth * opticalDepth + 0.35 * gViewTau),',
  '            1.0 / (1.0 + 0.14 * opticalDepth),',
  '            gThinRim',
  '          );',
  '          float backlitDarken = mix(gFrontShadow, gBackShadow, gFwdW);',
  '          float gSunAtten = mix(1.0, backlitDarken, dot(genusOn, media.weight));',
  '          radiance -= gSunPart * (1.0 - gSunAtten);',
  '          gSunPart *= gSunAtten;',
  '        }',
  '        vec4 gLayerH = max(maxLayerHeights - minLayerHeights, vec4(1.0));',
  '        vec4 gTau = media.extinction * max(vec4(1.0) - weather.heightFraction, vec4(0.0)) * gLayerH;',
  '        // §168 다중 산란 투과: 두꺼운 구름 중심부는 자연스러운 그늘을 형성하고, 얇은 가장자리에서만 투과광 발현',
  '        vec4 gMultiScat = exp(-0.045 * gTau) * max(genusBeamTransmittance, vec4(0.0));',
  '        vec4 gThru = genusThru * genusOn * (vec4(1.0) - exp(-0.15 * gTau)) * (2.0 / (2.0 + 0.1 * gTau)) * gMultiScat;',
  '        radiance += sunIrradiance * RECIPROCAL_PI4 * dot(gThru, media.weight);',
  '      }',
].join('\n');
const VEC_UNIFORMS = ['genusOn', 'genusMode', 'genusBase', 'genusTop', 'genusEdge', 'genusAO', 'genusThru', 'genusBeamTransmittance', 'genusBeamTop'] as const;

/**
 * §25 물리 빛(계획 문서 §25) — 고도 문턱 · 하드코딩 없는 구름 빛.
 *  - genusSunTopN: 해 쪽 직선 추적을 구름층 꼭대기까지 N 걸음(0 = takram 짧은 행진 + 그림자 지도). 해가 낮으면 저절로 길게 걷습니다.
 *  - genusDeckOn · genusDeckW: 운량이 높은(옆으로 넓은) 층은 1차원 판 확산(두-흐름), 좁은 조각구름은 직선 추적 음영 — 운량 0.6→0.95 에서 섞음.
 *  - genusSkyPhys: 조각구름 그늘의 하늘빛 = 위쪽 기둥 두께의 두-흐름 확산 투과(경험식 "높이 × 가림 바닥 0.35" 대신).
 */
export const GENUS_LIGHT_DECL = 'uniform float genusSunMaxM;\nuniform float genusSunTopN;\nuniform float genusSkyPhys;\nuniform float genusDeckOn;\nuniform vec4 genusDeckW;\nuniform float genusDebugView;\nuniform float genusDiff3D;\nfloat gLastUpperSunOd = 0.0;\nfloat gLastUpperZenTau = 0.0;\nvoid genusEvalUpperLayers(const vec3 ro, const vec3 rd, const float mipLevel, out float outSunOd, out float outZenTau);\n#define GENUS_DIFFW max(genusThru, genusDeckW * genusDeckOn)';
/** 해 쪽 추적을 멈추는 두께(직사광 e^−24). */
export const SUN_MARCH_EARLY_TAU = 24;
/**
 * 경량 해 쪽 추적(injectTakramSunLite)의 일찍 멈추기 두께. 직사광만 보면 24 면 충분하지만, 3차원 확산광(setGenusDiff3D)은
 * T(τ) = 1/(1 + 0.11τ) 라 τ 24 → 80 사이(0.27 → 0.10)가 구름 속 계조 — 24 에서 자르면 깊은 곳이 모두 같은 회색(2026-12-02).
 * 걸음 수는 그대로(최대 4)라 비용은 남은 걸음 몇 번의 2D 날씨 읽기.
 */
export const TAKRAM_LITE_EARLY_TAU = 80;
/** 판 확산 비중: 전천 덮임이 닫히기 전(운량 0.82 이하)은 0, 0.95 이상 1(smoothstep) — 조각·구멍 뚫린 구름대의 3D 자기 그늘 보존. */
export function deckWeight(cover: number): number {
  const t = Math.max(0, Math.min(1, (cover - 0.82) / 0.13));
  return t * t * (3 - 2 * t);
}
/** 두-흐름 확산 투과 T(τ) = 1/(1 + 0.75(1−g)τ), g = 0.85 — 셰이더 genusDiffuseField 와 같은 식(판정용). */
export function diffuseTransmission(tau: number, g = 0.85): number {
  return 1 / (1 + 0.75 * (1 - g) * Math.max(0, tau));
}
/** §25.8 해 쪽 첫 걸음 상한(m) — 구름 표면에서 빛이 줄어드는 거리(τ 1 ≈ 수십~백 m)보다 짧게. */
export const SUN_MARCH_FIRST_MAX_M = 40;
/** 해 쪽 걸음 배율 — 기본 1.6, 꼭대기까지가 멀면(해가 낮으면) 첫 걸음이 상한을 넘지 않도록 키움. 셰이더와 같은 식(판정용). */
export function sunMarchGrowth(dTop: number, n: number): number {
  return Math.max(1.6, Math.pow(dTop / SUN_MARCH_FIRST_MAX_M, 1 / Math.max(n - 1, 1)));
}
/** 해 쪽 첫 걸음 — N 걸음 합이 꼭대기까지 거리 dTop 이 되게. 셰이더와 같은 식(판정용). */
export function sunMarchFirstStep(dTop: number, n: number, s = sunMarchGrowth(dTop, n)): number {
  return dTop * (s - 1) / (Math.pow(s, n) - 1);
}
function initGenusLightUniforms(mat: PatchableMaterial): void {
  mat.uniforms.genusSunTopN = { value: 0 };
  mat.uniforms.genusSunMaxM = { value: 40000 };
  mat.uniforms.genusSkyPhys = { value: 0 };
  mat.uniforms.genusDeckOn = { value: 0 };
  mat.uniforms.genusDeckW = { value: new Vector4() };
  mat.uniforms.genusDebugView = { value: 0 };
  mat.uniforms.genusDiff3D = { value: 0 };
}
export function setGenusLight(mat: PatchableMaterial, light: { sunTopN: number; skyPhys: boolean; deck: boolean } | null): void {
  if (!mat.uniforms.genusSunTopN) return;
  mat.uniforms.genusSunTopN.value = light ? light.sunTopN : 0;
  mat.uniforms.genusSkyPhys.value = light?.skyPhys ? 1 : 0;
  mat.uniforms.genusDeckOn.value = light?.deck ? 1 : 0;
}
/**
 * 구름 빛 진단 보기(2026-11-30, 기본 0 끔) — 폰 · 맥북을 같은 장면에서 단계별로 비교하려고 구름 빛(L4) 중간값만 화면에 냄.
 *  1 직사광 + 확산장(하늘빛 더하기 전) · 2 하늘빛 항만 · 3 지면 반사만 ·
 *  4 거짓색 R = 해 쪽 빔 투과, G = 위쪽 τ/30, B = 하늘빛 바닥 비(gSkyBr / 4·gSkyOld) ·
 *  5 이상값 표시: **최종** radiance 가 NaN · Inf · 음수 · 1e4 초과면 자홍, 아니면 0. · 6 구름 패스 출력 전체를 자홍(패스 결과가 화면까지 오는지) ·
 *  7 확산장 gJ 항만 · 8 나머지(최종 − 직사·하늘빛·지면·확산장 = 역광 감쇠 · 덱 아래 · 붉은빛 보정 · 도시 불빛).
 * 1~3 은 실제 단위라 같은 노출 · 톤매핑을 거침. 4 · 5 는 해 조도 × 1/4π 크기로 칠함.
 */
export const CLOUD_DEBUG_VIEW_COUNT = 11;
/**
 * 3차원 확산광 세기(2026-12-02, 0 = 끔). 조각구름(판 확산 비중 밖)에서 해 받는 면으로 들어간 빛이 구름 속으로 퍼지며 줄어드는 몫을
 * **해 쪽 경로 광학두께 τ_sun**(셰이더가 이미 걸은 3D 값)의 두-흐름 확산 투과로: J = E_sun · μ_eff · T(τ_sun) · (1 − e^(−τ_sun)) / π,
 * T(τ) = 1/(1 + 0.75(1−g)τ), g = 0.85, μ_eff = 0.5(울퉁불퉁한 해 받는 면의 평균 코사인). 이 값에 곱하는 배율.
 * 왜: 다중 산란 근사(gSimT)와 역광 감쇠가 겹쳐 τ_sun ≈ 5 를 넘으면 햇빛 몫이 0 → 구름 속은 기둥(수직) 확산장 · 하늘빛만 남아
 * 해 받는 가장자리만 밝고 안쪽은 고른 회색(사용자: "해에서 먼 덩어리를 어둡게 칠한 느낌", 2026-12-02).
 * 실제 적운: 그늘 면 휘도 ≈ 해 받는 면의 ~0.2(τ 40 지름 1 km: T ≈ 0.18) 이고 그 사이가 τ_sun 따라 서서히 바뀜.
 */
export function setGenusDiff3D(mat: PatchableMaterial, k: number): void {
  if (mat.uniforms.genusDiff3D) mat.uniforms.genusDiff3D.value = k;
}
export function setGenusDebugView(mat: PatchableMaterial, view: number): void {
  if (mat.uniforms.genusDebugView) mat.uniforms.genusDebugView.value = view;
}

/** 3차원 확산광 항(setGenusDiff3D) — 구름 패스의 "Finally multiply by scattering" 앞(하늘빛 · 확산장 다음)에 넣음. 균일변수 0 이면 건너뜀. */
const DIFF3D_GLSL = [
  '      if (genusDiff3D > 0.0) {',
  '        // 3차원 확산광: 자기 구름 내부의 해 쪽 경로 τ(gSelfSunOd)에만 비례해 발현하고, 상층 구름 차폐(gLastUpperSunOd·gLastUpperZenTau)·거시 빔 투과율(genusBeamTransmittance)·낮은 태양 입사각으로 감쇠합니다.',
  '        float gSelfSunOd = max(0.0, opticalDepth - gLastUpperSunOd);',
  `        float gT3 = 1.0 / (1.0 + ${(0.75 * (1 - 0.85)).toFixed(4)} * gSelfSunOd);`,
  '        float gW3 = dot(genusOn * (vec4(1.0) - GENUS_DIFFW), media.weight);',
  '        float gBeam3D = min(dot(max(genusBeamTransmittance, vec4(0.0)), media.weight), exp(-0.75 * gLastUpperSunOd)) * exp(-0.35 * gLastUpperZenTau);',
  '        float gMu3D = smoothstep(-0.015, 0.20, dot(normalize(position), sunDirection));',
  '        float gDiff3DBack = mix(1.0, 0.22 + 0.78 * exp(-0.45 * gSelfSunOd), smoothstep(0.10, 0.85, cosTheta));',
  '        radiance += sunIrradiance * (genusDiff3D * 0.159155) * gBeam3D * gMu3D * gDiff3DBack * gT3 * (1.0 - exp(-gSelfSunOd)) * gW3;',
  '      }',
  '',
].join('\n');
/**
 * 셰이더 패치 — 구름 패스와 그림자 패스 둘 다(같은 clouds.glsl). genusOn = 0 인 층은 takram 그대로입니다.
 * 기준 문자열이 없으면(takram 판이 바뀜) throw — 조용히 틀리지 않게.
 */
export function patchGenusShader(mat: PatchableMaterial): void {
  let src = mat.fragmentShader;
  const decl = 'uniform vec4 coverageFilterWidths;';
  const a = '  vec4 heightScale = shapeAlteringFunction(weather.heightFraction, shapeAlteringBiases);';
  const b = '    factor + coverageFilterWidths\n  );';
  const st = 'struct WeatherSample {\n  vec4 heightFraction; // Normalized height of each layer\n  vec4 density;\n};';
  const g = 'vec2 getGlobeUv(const vec3 position) {\n  return getCubeSphereUv(position);\n}';
  for (const anchor of [decl, a, b, st, g]) {
    if (!src.includes(anchor)) throw new Error('cloudGenus: shader anchor missing — ' + anchor.slice(0, 40));
  }
  src = src.replace(decl, decl + '\n' + GENUS_LIGHT_DECL + '\n' + VEC_UNIFORMS.map(u => 'uniform vec4 ' + u + ';').join('\n'));
  src = src.replace(a, a + [
    '',
    '  // 종류별 단면: d(날씨) 가 문턱 1 - hs 를 넘는 곳이 구름.',
    '  vec4 gHf = weather.heightFraction;',
    '  // §135 0단계: 세로 단면을 병합 전(§130) 것으로 되돌림 — 밑면은 평평하게(smoothstep 한 번) 시작해 위로 갈수록 좁아집니다.',
    '  // §134 의 가운데 팽창(sin)·밑면 굴곡은 마디마다 둥근 알을 만들어 소시지 모양을 낳았습니다.',
    '  vec4 gRamp = smoothstep(vec4(0.0), max(genusBase, vec4(1e-4)), gHf);',
    '  vec4 gDome = gRamp * pow(max(vec4(1.0) - gHf, vec4(1e-6)), genusTop);',
    '  vec4 gLens = vec4(1.0) - pow(max(abs(gHf * 2.0 - 1.0), vec4(1e-6)), max(genusTop, vec4(1e-3)));',
    '  vec4 gHs = mix(gDome, gLens, step(vec4(0.5), genusMode));',
    '  vec4 gDensity = clamp((localWeather - (vec4(1.0) - gHs)) * genusEdge, 0.0, 1.0);',
    '  gDensity *= step(vec4(1.0 / 512.0), localWeather);',
  ].join('\n'));
  src = src.replace(b, b + '\n  weather.density = mix(weather.density, gDensity, genusOn);\n  weather.depth = max(localWeather - (vec4(1.0) - gHs), vec4(0.0));');
  src = src.replace(st, 'struct WeatherSample {\n  vec4 heightFraction;\n  vec4 density;\n  vec4 depth;\n};');
  const sg = 'float skyGradient = dot(weather.heightFraction * 0.5 + 0.5, media.weight);';
  if (src.includes(sg)) {
    src = src.replace(sg, sg + '\n      skyGradient *= dot(mix(vec4(1.0), max(vec4(0.35), exp(-genusAO * weather.depth)), genusOn), media.weight);');
  }
  // 햇빛 확산 투과(GenusParams.thru): 위쪽 광학두께 ≈ 이 표본의 소광 × 꼭대기까지 거리.
  const amb = 'radiance += skyIrradiance * RECIPROCAL_PI4 * skyGradient * skyLightScale;';
  if (src.includes(amb)) {
    const sunLine = '      vec3 radiance = sunIrradiance * approximateMultipleScattering(opticalDepth, cosTheta);';
    if (!src.includes(sunLine)) throw new Error('cloudGenus: sun term anchor missing');
    src = src.replace(sunLine, [
      sunLine,
      '      float gUpperBeamT = min(dot(max(genusBeamTransmittance, vec4(0.0)), media.weight), exp(-0.72 * gLastUpperSunOd));',
      '      radiance *= mix(1.0, gUpperBeamT, dot(genusOn, media.weight));',
      '      vec3 gSunPart = radiance;',
    ].join('\n'));
    src = src.replace(amb, amb + THRU_BLOCK + [
      '',
      '      {',
      '        // 레일리 산란으로 붉어진 직사광일수록(적/청 휘도비 차이) ACES 탈색 보정 — **직사광 몫에만**(2026-11-25: 하늘빛까지 곱하면 그늘이 해 색으로 물듦).',
      '        // (예전의 "붉은 가장자리 빛" 0.14·rim 항은 뺌 — 해 쪽 두께로 거의 줄지 않아 그늘까지 고른 주황으로 칠함. 계획 문서 §25)',
      '        float gSunL = dot(sunIrradiance, vec3(0.2126, 0.7152, 0.0722));',
      '        vec3 gSunChroma = sunIrradiance / max(gSunL, 1e-6);',
      '        float gRedness = clamp((gSunChroma.r - gSunChroma.b - 0.25) * 0.75, 0.0, 1.0) * dot(genusOn, media.weight) * exp(-0.08 * gLastUpperSunOd);',
      '        vec3 gWarmRaw = clamp(vec3(gSunChroma.r * 0.85, gSunChroma.g * 0.90, max(gSunChroma.b, 0.80)), 0.70, 1.38);',
      '        float gWarmL = dot(gWarmRaw, vec3(0.2126, 0.7152, 0.0722));',
      '        vec3 gWarmNorm = gWarmRaw / max(gWarmL, 1.0);',
      '        float gWarmW = gRedness * mix(0.42, 0.22 * exp(-0.45 * opticalDepth), smoothstep(0.05, 0.85, cosTheta));',
      '        vec3 gWarmChroma = mix(vec3(1.0), gWarmNorm, gWarmW);',
      '        radiance += gSunPart * (gWarmChroma - vec3(1.0));',
      '      }',
    ].join('\n'));
    const powOrig = 'radiance *= 1.0 - powderScale * exp(-media.extinction * powderExponent);';
    if (src.includes(powOrig)) {
      src = src.replace(powOrig, 'radiance *= 1.0 - powderScale * (1.0 - smoothstep(0.90, 0.99, cosTheta) * exp(-1.2 * opticalDepth) * exp(-0.8 * max(-log(max(transmittanceIntegral, 1e-4)), 0.0))) * exp(-media.extinction * powderExponent);');
    }
  }
  {
    const fin = '      // Finally multiply by scattering.\n';
    if (src.includes(fin) && src.includes(amb)) src = src.replace(fin, DIFF3D_GLSL + fin);
  }
  // §25 해 쪽 직선 추적을 구름층 꼭대기까지(기하로 정한 거리, N 걸음, 기하급수 1.6배) — 고도 문턱 없는 자기 그늘. genusSunTopN 0 이면 takram 그대로.
  if (src.includes('vec4 marchClouds(')) src = src.replace('vec4 marchClouds(', [
    'void genusEvalUpperLayers(const vec3 ro, const vec3 rd, const float mipLevel, out float outSunOd, out float outZenTau) {',
    '  outSunOd = 0.0;',
    '  outZenTau = 0.0;',
    '  float h0 = length(ro) - bottomRadius;',
    '  vec4 gActL = genusOn * step(vec4(0.05), densityScales * max(maxLayerHeights - minLayerHeights, vec4(0.0)));',
    '  vec4 gInL = gActL * step(minLayerHeights - vec4(120.0), vec4(h0)) * step(vec4(h0), maxLayerHeights + vec4(60.0));',
    '  float gLocalTop = max(max(maxLayerHeights.x * gInL.x, maxLayerHeights.y * gInL.y), max(maxLayerHeights.z * gInL.z, maxLayerHeights.w * gInL.w));',
    '  float gRefTop = gLocalTop > h0 + 15.0 ? gLocalTop : h0 + 120.0;',
    '  vec4 gUpMask = gActL * step(vec4(gRefTop + 80.0), minLayerHeights);',
    '  if (dot(gUpMask, vec4(1.0)) < 0.5) return;',
    '  vec3 upDir = normalize(ro);',
    '  float muUp = max(dot(upDir, rd), 0.06);',
    '  vec4 profV = getLayerDensity(vec4(0.5));',
    '  float extUnit = absorptionCoefficient + scatteringCoefficient;',
    '  for (int k = 0; k < 4; ++k) {',
    '    float mK = k == 0 ? gUpMask.x : k == 1 ? gUpMask.y : k == 2 ? gUpMask.z : gUpMask.w;',
    '    if (mK > 0.5) {',
    '      float minH = k == 0 ? minLayerHeights.x : k == 1 ? minLayerHeights.y : k == 2 ? minLayerHeights.z : minLayerHeights.w;',
    '      float maxH = k == 0 ? maxLayerHeights.x : k == 1 ? maxLayerHeights.y : k == 2 ? maxLayerHeights.z : maxLayerHeights.w;',
    '      float hMid = 0.5 * (minH + maxH);',
    '      float thickK = max(maxH - minH, 1.0);',
    '      float dsK = k == 0 ? densityScales.x : k == 1 ? densityScales.y : k == 2 ? densityScales.z : densityScales.w;',
    '      float prK = k == 0 ? profV.x : k == 1 ? profV.y : k == 2 ? profV.z : profV.w;',
    '      vec3 pZen = ro + upDir * max(hMid - h0, 80.0);',
    '      WeatherSample wZen = sampleWeather(getGlobeUv(pZen), hMid, mipLevel + 0.75);',
    '      float dZen = k == 0 ? wZen.density.x : k == 1 ? wZen.density.y : k == 2 ? wZen.density.z : wZen.density.w;',
    '      float tauZenK = dZen * dsK * prK * extUnit * thickK * 0.85;',
    '      float dUp = clamp((hMid - h0) / muUp, 80.0, 48000.0);',
    '      vec3 pUp = ro + rd * dUp;',
    '      WeatherSample wUp = sampleWeather(getGlobeUv(pUp), hMid, mipLevel + 0.85);',
    '      float dSlant = k == 0 ? wUp.density.x : k == 1 ? wUp.density.y : k == 2 ? wUp.density.z : wUp.density.w;',
    '      float slantLen = min(thickK / max(muUp, 0.16), thickK * 4.5);',
    '      float tauSlantK = max(dSlant, dZen * 0.65) * dsK * prK * extUnit * slantLen * 0.82;',
    '      outZenTau += tauZenK;',
    '      outSunOd += tauSlantK;',
    '    }',
    '  }',
    '}',
    'float genusMarchSun(const vec3 ro, const vec3 rd, const int n, const float mipLevel, const float jitter, out float dist) {',
    '  float h0 = length(ro) - bottomRadius;',
    '  float mu = max(dot(normalize(ro), rd), 0.03);',
    '  float dTop = clamp((maxHeight - h0) / mu, 50.0, genusSunMaxM);',
    '  vec4 gActL = genusOn * step(vec4(0.05), densityScales * max(maxLayerHeights - minLayerHeights, vec4(0.0)));',
    '  vec4 gInL = gActL * step(minLayerHeights - vec4(120.0), vec4(h0)) * step(vec4(h0), maxLayerHeights + vec4(60.0));',
    '  float gLocalTop = max(max(maxLayerHeights.x * gInL.x, maxLayerHeights.y * gInL.y), max(maxLayerHeights.z * gInL.z, maxLayerHeights.w * gInL.w));',
    '  float gActTop = max(max(maxLayerHeights.x * gActL.x, maxLayerHeights.y * gActL.y), max(maxLayerHeights.z * gActL.z, maxLayerHeights.w * gActL.w));',
    '  float gTargetTop = gLocalTop > h0 + 15.0 ? gLocalTop : gActTop;',
    '  float dTopRaw = gTargetTop > h0 + 15.0 ? (gTargetTop - h0) / max(mu, 0.045) : dTop;',
    '  if (gTargetTop > h0 + 15.0) dTop = clamp((gTargetTop - h0) / max(mu, 0.16), 50.0, min(genusSunMaxM, 4200.0));',
    // §25.8 첫 걸음을 SUN_MARCH_FIRST_MAX_M 이하로 — 해가 낮아 꼭대기까지가 수십 km 여도 표면에서 빛이 줄어드는 첫 100~200 m 를 놓치지 않게.
    //   걸음 배율 s = max(1.6, (dTop / 첫걸음 상한)^(1/(N−1))), 첫 걸음은 합이 dTop 이 되게 다시 셈.
    `  float s = max(1.6, pow(dTop / ${SUN_MARCH_FIRST_MAX_M.toFixed(1)}, 1.0 / float(max(n - 1, 1))));`,
    '  float step0 = dTop * (s - 1.0) / (pow(s, float(n)) - 1.0);',
    '  float stepSize = step0;',
    '  float d = step0 * jitter;',
    '  float od = 0.0;',
    '  for (int i = 0; i < 64; ++i) {',
    '    if (i >= n) break;',
    '    dist = d;',
    '    vec3 p = d * rd + ro;',
    '    vec2 uv = getGlobeUv(p);',
    '    float h = length(p) - bottomRadius;',
    '    WeatherSample w = sampleWeather(uv, h, mipLevel);',
    '    MediaSample m = sampleMedia(w, p, uv, mipLevel, jitter);',
    '    od += m.extinction * stepSize;',
    '    d += stepSize;',
    '    stepSize *= s;',
    '  }',
    '  // 1) 같은 층 내 이웃 구름 그림자(해가 낮아 4.2 km 밖 이웃 구름 기둥이 옆 구름을 가릴 때): 4.2 km ~ min(dTopRaw, 18 km) 구간 2지점 경량 탐사',
    '  if (dTopRaw > 4350.0 && od < 18.0) {',
    '    float dFarMax = min(dTopRaw, min(genusSunMaxM, 18000.0));',
    '    if (dFarMax > 4400.0) {',
    '      float spanFar = (dFarMax - 4200.0) * 0.42;',
    '      for (int j = 0; j < 2; ++j) {',
    '        float dN = mix(4200.0, dFarMax, j == 0 ? 0.42 : 0.80);',
    '        vec3 pN = ro + rd * dN;',
    '        float hN = length(pN) - bottomRadius;',
    '        if (hN <= gTargetTop + 80.0) {',
    '          WeatherSample wN = sampleWeather(getGlobeUv(pN), hN, mipLevel + 0.75);',
    '          vec4 dlN = saturate(wN.density * densityScales * getLayerDensity(wN.heightFraction));',
    '          od += (dlN.x + dlN.y + dlN.z + dlN.w) * (absorptionCoefficient + scatteringCoefficient) * spanFar;',
    '        }',
    '      }',
    '    }',
    '  }',
    '  // 2) 구름 층간 그림자(Inter-Layer Cloud Shadow): 상층·중층 구름이 그 아래 하층·중층 구름 위에 드리우는 태양 방향 및 천정 방향 차폐',
    '  genusEvalUpperLayers(ro, rd, mipLevel, gLastUpperSunOd, gLastUpperZenTau);',
    '  od += gLastUpperSunOd;',
    '  return od;',
    '}',
    'vec4 marchClouds(',
  ].join('\n'));
  const BSM_A = '      if (height < shadowTopHeight) {\n        // Obtain the optical depth from BSM at the ray position.';
  if (src.includes(BSM_A)) src = src.replace(BSM_A, '      if (genusSunTopN > 0.5) opticalDepth = genusMarchSun(position, sunDirection, int(genusSunTopN), mipLevel, jitter, sunRayDistance);\n      if (height < shadowTopHeight && genusSunTopN < 0.5) {\n        // Obtain the optical depth from BSM at the ray position.');
  src = src.replace(g, [
    'uniform vec3 genusOrigin;', 'uniform vec3 genusEast;', 'uniform vec3 genusNorth;', 'uniform float genusTileM;',
    'uniform float genusPlanar;',
    'vec2 getGlobeUv(const vec3 position) {',
    '  vec3 d = position - genusOrigin;',
    '  return genusPlanar > 0.5 ? vec2(dot(d, genusEast), dot(d, genusNorth)) / genusTileM : getCubeSphereUv(position);',
    '}',
  ].join('\n'));
  // 진단 보기 6(2026-11-30): 구름 패스 출력을 무조건 자홍으로 — 이 패스의 결과가 화면까지 오는지(폰 Chrome 에서 진단 1~5 가 안 보였음).
  const OUT_LINE = '  outputColor = ((any(isnan(color)) || any(isinf(color))) ? vec4(0.0) : color);';
  const MARCH_A = '  vec4 color = vec4(0.0);\n', MARCH_B = '    // Front depth will be -1.0 when no samples are accumulated.';
  if (src.includes(OUT_LINE) && src.includes(MARCH_A) && src.includes(MARCH_B)) {
    src = src.replace(OUT_LINE, OUT_LINE + '\n  if (genusDebugView > 5.5 && genusDebugView < 6.5) outputColor = vec4(1.0, 0.0, 1.0, 1.0);\n  if (genusDebugView > 8.5 && genusDebugView < 9.5) outputColor = gDbgMarch;'
      + '\n  if (genusDebugView > 9.5) outputColor = vec4(gDbgFirst.x / 200.0, gDbgHits / 640.0, gDbgFirst.z * 0.05, 1.0);');
    // 진단 10: 첫 구름 표본의 해 쪽 두께 · 구름 표본 수 · 첫 표본 빛(해 조도 비) — 행진 안 값을 전역에 담아 main 끝에서 직접 냄(폰에서 radiance 를 바꿔도 안 보였음).
    { const at = src.includes('float genusMarchSun(') ? 'float genusMarchSun(' : 'vec4 marchClouds('; src = src.replace(at, 'vec4 gDbgFirst = vec4(0.0);\nfloat gDbgHits = 0.0;\n' + at); }
    // 진단 9: 행진(marchClouds) 결과를 대기 원근 · 연무 섞기 전에 그대로 — 폰에서 빛 계산 끝을 바꿔도 화면이 안 바뀐 것(2026-11-30)을 가름.
    src = src.replace('  vec4 color = vec4(0.0);\n', '  vec4 color = vec4(0.0);\n  vec4 gDbgMarch = vec4(0.0);\n');
    src = src.replace('    // Front depth will be -1.0 when no samples are accumulated.', '    gDbgMarch = color;\n    // Front depth will be -1.0 when no samples are accumulated.');
  }
  mat.fragmentShader = src;
  for (const u of VEC_UNIFORMS) mat.uniforms[u] = { value: new Vector4() };
  mat.uniforms.genusOrigin = { value: new Vector3() };
  mat.uniforms.genusEast = { value: new Vector3(1, 0, 0) };
  mat.uniforms.genusNorth = { value: new Vector3(0, 1, 0) };
  mat.uniforms.genusTileM = { value: 24000 };
  mat.uniforms.genusPlanar = { value: 0 };
  initGenusLightUniforms(mat);
  mat.needsUpdate = true;
}

/** 접평면 날씨 좌표 켜기(관측점 ECEF, 동·북 단위벡터, 텍스처 한 장의 길이 m). null 이면 takram 원래 좌표. */
export function setGenusFrame(mat: PatchableMaterial, frame: { origin: Vector3; east: Vector3; north: Vector3; tileM: number } | null): void {
  mat.uniforms.genusPlanar.value = frame ? 1 : 0;
  if (!frame) return;
  (mat.uniforms.genusOrigin.value as Vector3).copy(frame.origin);
  (mat.uniforms.genusEast.value as Vector3).copy(frame.east).normalize();
  (mat.uniforms.genusNorth.value as Vector3).copy(frame.north).normalize();
  mat.uniforms.genusTileM.value = frame.tileM;
}

/** 층별 종류 손잡이를 셰이더에 넣습니다. 종류가 없는 층은 genusOn = 0(takram 그대로). */
/** 층별 판 확산 가중치는 운량(deckWeight) 0→1을 그대로 따릅니다(조각구름은 cloudDiffuse3d가 담당). */
/** 마지막으로 셰이더에 넣은 층별 판 확산 가중치(개발 패널 요약용). */
export let lastGenusDeckW: number[] = [];

export function setGenusUniforms(mat: PatchableMaterial, layers: (GenusLayer | null)[]): void {
  const lane = (fn: (L: GenusLayer) => number) => [0, 1, 2, 3].map(i => (layers[i] ? fn(layers[i] as GenusLayer) : 0));
  const set = (u: (typeof VEC_UNIFORMS)[number], v: number[]) => (mat.uniforms[u].value as Vector4).set(v[0], v[1], v[2], v[3]);
  set('genusOn', lane(() => 1));
  set('genusMode', lane(L => param(L, 'mode')));
  set('genusBase', lane(L => param(L, 'base')));
  set('genusTop', lane(L => param(L, 'top')));
  set('genusEdge', lane(L => param(L, 'edge')));
  set('genusAO', lane(L => param(L, 'ao')));
  set('genusThru', lane(L => param(L, 'thru') ?? 1));
  set('genusBeamTransmittance', lane(L => (L?.opts as any)?.beamTransmittance ?? 1));
  // 덱 꼭대기에 닿는 해 빔(위 층만 가림). 덱 확산장의 광원 — 덱 아래 직달(beamTransmittance, 일사 T 이하로 자름)을 쓰면 덱 투과를 두 번 셈(2026-12-03).
  set('genusBeamTop', lane(L => (L?.opts as any)?.beamTop ?? (L?.opts as any)?.beamTransmittance ?? 1));
  // 넓게 이어진 구름층(운량 높음)은 1차원 판 확산(두-흐름)이 맞고, 좁은 조각구름은 빛이 옆으로 새어 직선 추적 음영이 맞음 — 운량으로 섞음.
  {
    const dw = [0, 1, 2, 3].map(i => (layers[i] ? deckWeight(layers[i]!.visCover ?? layers[i]!.cover) : 0)) as [number, number, number, number];
    lastGenusDeckW = dw;
    if (mat.uniforms.genusDeckW) (mat.uniforms.genusDeckW.value as Vector4).set(...dw);
  }
}

/**
 * §136 P2 셰이더 — 22°·46° 무리(구름 패스 첫 산란 차수)와 얇은 층 가루 효과 끔. **켤 때만** 구름 패스 셰이더에 삽입하고, 끄면 삽입 전 원문으로
 * 되돌립니다 — 끈 상태의 셰이더 글자가 §136 이전과 같아야 "끄면 그대로"가 컴파일 결과의 부동소수점 반올림까지 지켜집니다
 * (삽입 코드가 죽은 가지로 남아 있어도 cu_200·tw1734 의 화소가 몇백 개 달라졌음 — RULER-physics G3). 삽입 전 원문은 재질별로 처음 부를 때 기억합니다.
 */
const ICE_RAD = 'vec3 radiance = sunIrradiance * approximateMultipleScattering(opticalDepth, cosTheta);';
const ICE_POW = 'radiance *= 1.0 - powderScale * (1.0 - smoothstep(0.82, 0.97, cosTheta) * exp(-0.6 * opticalDepth)) * exp(-media.extinction * powderExponent);';
const ICE_MARCH = 'vec4 marchClouds(';
const ICE_DECL = 'uniform vec4 coverageFilterWidths;';
/** 삽입 전 원문 → 무리·가루 코드를 넣은 원문. 구름 패스가 아니면(앵커 없음) 그대로. */
export function injectGenusIce(base: string): string {
  if (!base.includes(ICE_RAD) || !base.includes(ICE_MARCH) || !base.includes(ICE_DECL)) return base;
  let src = base.replace(ICE_DECL, ICE_DECL + '\nuniform vec4 genusHalo;\nuniform vec4 genusPowderW;\nuniform float genusPhysOn;');
  src = src.replace(ICE_MARCH, [
    '// §136 22°·46° 무리(무작위 방향 육각 기둥): 최소 편향각에서 날카롭게 오르고 바깥으로 지수 감쇠. 파장마다 중심이 달라 안쪽이 붉음.',
    'vec3 genusHaloRing(const float th, const vec3 c, const float rise, const float w) {',
    '  return smoothstep(c - rise, c, vec3(th)) * exp(-max(vec3(th) - c, vec3(0.0)) / w);',
    '}',
    'vec3 genusHaloPhase(const float cosTheta) {',
    '  float th = degrees(acos(clamp(cosTheta, -1.0, 1.0)));',
    '  return 0.25 * (genusHaloRing(th, vec3(21.6, 21.9, 22.3), 0.4, 1.2) + 0.15 * genusHaloRing(th, vec3(45.6, 46.0, 46.6), 0.6, 2.0));',
    '}',
    ICE_MARCH,
  ].join('\n'));
  src = src.replace(ICE_RAD, [
    ICE_RAD,
    '      if (genusPhysOn > 0.5) {',
    '        // 첫 산란 차수(해에서 곧장 온 빛, e^(−τ))에만 얼음 무리 위상을 더합니다 — 여러 번 산란한 빛은 무리를 지웁니다.',
    '        float gHaloW = dot(genusHalo, media.weight);',
    '        if (gHaloW > 0.0) radiance += sunIrradiance * (gHaloW * exp(-opticalDepth)) * genusHaloPhase(cosTheta);',
    '      }',
  ].join('\n'));
  if (src.includes(ICE_POW)) {
    src = src.replace(ICE_POW, 'radiance *= 1.0 - powderScale * (1.0 - smoothstep(0.82, 0.97, cosTheta) * exp(-0.6 * opticalDepth)) * (genusPhysOn > 0.5 ? dot(genusPowderW, media.weight) : 1.0) * exp(-media.extinction * powderExponent);');
  }
  return src;
}
/** 조명 바닥값(§134 의 다중 산란 최저광) 두 곳의 글자 — 구름 패스에만 있음(그림자 패스엔 skyGradient 줄이 없음). 진단(§137 D1)에서만 치환합니다. */
const FLOOR_SKY = 'max(vec4(0.35), exp(-genusAO * weather.depth))';
const FLOOR_MS = 'max(vec4(0.28), exp(-0.035 * gTau))';
/** 바닥값 [하늘빛 가림, 다중 산란]을 치환한 원문. floors 가 null 이거나 앵커가 없으면(그림자 패스) 그대로. */
export function applyGenusFloors(base: string, floors: [number, number] | null): string {
  if (!floors || !base.includes(FLOOR_SKY) || !base.includes(FLOOR_MS)) return base;
  const lit = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
  return base
    .replace(FLOOR_SKY, `max(vec4(${lit(floors[0])}), exp(-genusAO * weather.depth))`)
    .replace(FLOOR_MS, `max(vec4(${lit(floors[1])}), exp(-0.035 * gTau))`);
}

/**
 * 셰이더 변형 상태 — 재질마다 삽입 전 원문(base)과 지금 켠 변형(얼음 무리·가루, 바닥값 치환)을 기억합니다. 변형을 모두 끄면 글자가 base 와 같고
 * 변형이 쓰던 균일변수도 지웁니다(끈 장면의 상태 해시가 처음 만든 장면과 같도록 — 같은 페이지에서 얼음 장면 뒤 물 장면이 균일변수를 물려받던 결함).
 */
interface ShaderVariant extends GrainKnobs {
  base: string; ice: boolean; floors: [number, number] | null; diffuse: 0 | 1 | 2 | 3 | 4 | 9; skeleton: boolean; lighting: LightingFixFlags;
  /** Adreno takramSun 경량화: marchOpticalDepth 에서 sampleMedia 대신 날씨 밀도만 읽고 gLite · 조기 종료 적용. */
  takramSunLite: boolean;
  /** §179 T_sun 글자 설정(null = 넣지 않음 — tsun 0 이거나 해 > shadowMinSunDeg)과 균일변수 값(cloudTsun.ts). */
  tsun: TsunShaderConfig | null; tsunValues: TsunUniformValues | null;   // §179 검토 반영(회귀 6): 값은 처음 켤 때 만듦(끈 재질에 JS 객체도 없음)
  deferCount: number; dirty: boolean;
}
const VARIANT = new WeakMap<object, ShaderVariant>();
function variantOf(mat: PatchableMaterial): ShaderVariant {
  let v = VARIANT.get(mat);
  if (!v) { v = { base: mat.fragmentShader, ice: false, floors: null, diffuse: 0, skeleton: false, ...GRAIN_KNOBS_OFF, lighting: LIGHTING_FIX_OFF, takramSunLite: false, tsun: null, tsunValues: null, deferCount: 0, dirty: false }; VARIANT.set(mat, v); }
  return v;
}
export function withDeferredVariantRefresh(mats: Iterable<PatchableMaterial>, fn: () => void): void {
  const list = Array.from(mats);
  for (const m of list) variantOf(m).deferCount++;
  try {
    fn();
  } finally {
    for (const m of list) {
      const v = variantOf(m);
      v.deferCount = Math.max(0, v.deferCount - 1);
      if (v.deferCount === 0 && v.dirty) refreshVariant(m);
    }
  }
}
function refreshVariant(mat: PatchableMaterial): void {
  const v = variantOf(mat);
  if (v.deferCount > 0) { v.dirty = true; return; }
  v.dirty = false;
  // 구름 패스 판별은 삽입 전 원문으로(확산 L2 가 판별 줄을 바꾸므로 지금 글자로 보면 안 됨).
  const isClouds = v.base.includes(IS_CLOUDS);
  // RULER-grain §8.2: 판별 줄이 사라진(takram 판이 바뀐) 구름 패스에서 구름 패스 전용 손잡이가 조용히 C0 이 되지 않게 throw.
  // 증인 = 해 쪽 행진 marchOpticalDepth(구름 패스에만 있음 — 그림자 패스 0 번; marchClouds 는 두 패스 모두에 있어 증인이 못 됨).
  if (!isClouds && v.base.includes(GRAIN_CLOUD_WITNESS) && (v.refine || v.sunLowpass || v.jitter || v.erode === 2)) {
    throw new Error('cloudGenus: grain knob needs the cloud-pass marker, which is missing from a shader that has ' + GRAIN_CLOUD_WITNESS);
  }
  // §138 확산광은 thru 블록·하늘빛 줄을 통째로 바꾸므로 **먼저** 넣고, 바닥값 치환은 그 뒤(L2·L3 에서는 앵커가 사라져 바닥값 치환이 조용히 비활성 — 둘은 함께 쓰지 않음).
  if (v.diffuse >= 2 && v.floors && isClouds) throw new Error('cloudGenus: debugLightFloors 는 diffuse 2·3 과 함께 쓸 수 없습니다(바닥값 앵커가 교체됨)');
  // §179 T_sun 의 I-T 앵커(thru 줄)를 확산 L2·L3·9 가 지움 — 옵션 점검(validateTsunOptions)과 같은 규칙을 여기서도.
  if (v.tsun && isClouds && v.diffuse >= 2) throw new Error('cloudGenus: T_sun 은 diffuse 2·3·9 와 함께 쓸 수 없습니다(thru 줄 앵커가 교체됨)');
  // §139 뼈대 레인은 날씨 단계(sampleWeather)만 바꾸므로 확산·바닥값·얼음 앵커와 겹치지 않음 — 가장 먼저.
  // RULER-grain §8.2 주입 순서: 뼈대 → erode(sampleMedia) → diffuse → floors → ice → refine(marchClouds) → sunLowpass(marchOpticalDepth) → jitter(main).
  // §179 T_sun(구름 패스만)은 ice 뒤 · refine 앞(설계 v2 §4.4 순서) — 앵커(MS 줄·thru 줄·2차 행진 호출·출력 선언·marchClouds 머리·main 의 rayOrigin)가 grain 앵커와 겹치지 않음.
  let want = v.skeleton ? injectGenusSkeleton(v.base) : v.base;
  want = injectGrainErode(want, v.erode, isClouds);
  want = injectGenusDiffuse(want, v.diffuse);
  want = applyGenusFloors(want, v.floors);
  if (v.ice) want = injectGenusIce(want);
  // 구름 패스 전용 손잡이 — 구름 패스 표지가 없는 재질(그림자 패스)은 그대로.
  if (isClouds) {
    if (v.tsun) want = injectTsun(want, v.tsun);
    want = injectGrainRefine(want, v.refine);
    want = v.takramSunLite ? injectTakramSunLite(want) : injectGrainSunLowpass(want, v.sunLowpass);
    want = injectGrainJitter(want, v.jitter);
    // §178 조명 결함 고침(산란 자르기 · 조도 μs 로그 보간) — 앵커가 대기 함수(applyAerialPerspective·GetIrradiance)라 위 주입과 겹치지 않음. 맨 끝.
    want = applyLightingFixClouds(want, v.lighting);
  }
  if (mat.fragmentShader !== want) {
    perfMark('셰이더 변형 바뀜(재컴파일)', { 구름패스: isClouds, 뼈대: v.skeleton, 얼음: v.ice, 확산: v.diffuse, 바닥값: !!v.floors, 해경량: v.takramSunLite, tsun: !!v.tsun, 글자수: want.length, 이전: mat.fragmentShader.length });
    mat.fragmentShader = want; mat.needsUpdate = true;
  }
  // E3b 화소 발자국 각(°) — 구름 패스에 erode 2 일 때만 균일변수가 있음(끄면 목록이 base 와 같음).
  const epOn = v.erode === 2 && isClouds;
  if (epOn && !mat.uniforms.erodePixelAngle) mat.uniforms.erodePixelAngle = { value: GRAIN_KNOB.devicePixelAngleDeg };
  if (!epOn && mat.uniforms.erodePixelAngle) { delete mat.uniforms.erodePixelAngle; mat.needsUpdate = true; }
  const injected = v.ice && want.includes('genusPhysOn');
  if (injected && !mat.uniforms.genusPhysOn) {
    mat.uniforms.genusHalo = { value: new Vector4() };
    mat.uniforms.genusPowderW = { value: new Vector4(1, 1, 1, 1) };
    mat.uniforms.genusPhysOn = { value: 0 };
  }
  if (!injected && mat.uniforms.genusPhysOn) {
    delete mat.uniforms.genusHalo; delete mat.uniforms.genusPowderW; delete mat.uniforms.genusPhysOn;
    mat.needsUpdate = true;
  }
  const skOn = v.skeleton && want.includes('uniform vec4 genusSkel;');
  if (skOn && !mat.uniforms.genusSkel) mat.uniforms.genusSkel = { value: new Vector4() };
  if (!skOn && mat.uniforms.genusSkel) { delete mat.uniforms.genusSkel; mat.needsUpdate = true; }
  // §179 T_sun 균일변수 — 글자를 넣었을 때만 있음(끄면 목록이 이 기능이 없던 트리와 같음).
  if (isClouds && v.tsun && !v.tsunValues) v.tsunValues = tsunUniformValues(null, 0, 0);
  syncTsunUniforms(mat, isClouds ? v.tsun : null, v.tsunValues ?? {});
}

/**
 * §139 뼈대 레인 셰이더(RULER-shape 검토 구현 1·2·3·6) — 구름·그림자 패스 모두(sampleWeather 안). genusSkel = 1 인 층만:
 *  - 뚜껑 단면 genusMode 3: hs = hf (꼭대기 평평·밑면 = 1 − d), hf = 1(층 위 표본) 에서 0 가드 — 위층 띠로 새지 않게.
 *  - 밀도 = **봉투까지의 hf 거리**(d·edge 가 아님): 돔 (d − hf)·8, 뚜껑 (hf − (1 − d))·8, 밑면 램프 0.03 — d 가 작은 기둥도 속이 꽉 참.
 *  - weather.depth(하늘빛 가림·thru 의 깊이) = 꼭대기에서 내려온 거리: 돔 d − hf, 뚜껑 1 − hf.
 * 앵커는 patchFlowShader 가 만든 문장(흐름 패치 직후의 글자). 끄면(refreshVariant) 삽입 전 원문이라 글자·균일변수가 K0 과 같음(G3).
 */
const SK_DECL = 'uniform vec4 coverageFilterWidths;';
const SK_HS = '  vec4 gHs = mix(mix(gDome, gLens, clamp(genusMode, 0.0, 1.0)), gDomeL, clamp(genusMode - vec4(1.0), 0.0, 1.0));';
const SK_STEP = '  gDensity *= mix(step(vec4(1.0 / 512.0), localWeather), smoothstep(vec4(0.0), vec4(2.0 / 255.0), localWeather), genusFlow);';
const SK_DEPTH = '  weather.depth = mix(max(localWeather - (vec4(1.0) - gHs), vec4(0.0)), gDepthTau, genusFlow);';
export function injectGenusSkeleton(base: string): string {
  for (const a of [SK_DECL, SK_HS, SK_STEP, SK_DEPTH]) if (!base.includes(a)) throw new Error('cloudGenus: skeleton anchor missing — ' + a.trim().slice(0, 40));
  let src = base.replace(SK_DECL, SK_DECL + '\nuniform vec4 genusSkel;');
  src = src.replace(SK_HS, [
    SK_HS,
    '  // §139 뚜껑 단면(mode 3): 꼭대기 평평, 밑면 = 1 − d. 층 위(hf = 1) 에서 0.',
    '  vec4 gCapGuard = step(gHf, vec4(1.0 - 1e-4));',
    '  vec4 gIsCap = step(vec4(2.5), genusMode);',
    '  gHs = mix(gHs, gHf * gCapGuard, gIsCap);',
  ].join('\n'));
  src = src.replace(SK_STEP, [
    SK_STEP,
    '  // §139 뼈대 레인: 밀도 = 봉투까지의 높이 거리(돔 d − hf, 뚜껑 hf − (1 − d)) × 밑면 램프 0.03.',
    '  vec4 gSkDome = clamp((localWeather - gHf) * 8.0, 0.0, 1.0);',
    '  vec4 gSkCap = clamp((gHf - (vec4(1.0) - localWeather)) * 8.0, 0.0, 1.0) * gCapGuard;',
    '  vec4 gSkDens = mix(gSkDome, gSkCap, gIsCap) * smoothstep(vec4(0.0), vec4(0.03), gHf) * step(vec4(1.0 / 512.0), localWeather);',
    '  gDensity = mix(gDensity, gSkDens, genusSkel);',
  ].join('\n'));
  src = src.replace(SK_DEPTH, [
    SK_DEPTH,
    '  weather.depth = mix(weather.depth, mix(max(localWeather - gHf, vec4(0.0)), (vec4(1.0) - gHf) * gCapGuard, gIsCap), genusSkel);',
  ].join('\n'));
  return src;
}
/** 뼈대 레인 켜기 — on 이면 삽입하고 층별 genusSkel(opts.skeleton 이 있는 층 1). 꺼지면 원문·균일변수 복귀. */
export function setGenusSkeleton(mat: PatchableMaterial, layers: (GenusLayer | null)[], on: boolean): void {
  const v = variantOf(mat);
  v.skeleton = on && layers.some(L => !!L?.opts?.skeleton);
  refreshVariant(mat);
  if (mat.uniforms.genusSkel) {
    const lane = [0, 1, 2, 3].map(i => (layers[i]?.opts?.skeleton ? 1 : 0));
    (mat.uniforms.genusSkel.value as Vector4).set(lane[0], lane[1], lane[2], lane[3]);
  }
}

/**
 * §136·§137 얼음 레인(층별 무리 세기·가루 효과 무게). 얼음 코드는 **레인이 실제로 쓰일 때만**(어느 층이든 halo > 0 또는 powder < 1) 구름 패스 셰이더에 삽입하고,
 * 아니면 삽입 전 원문으로 되돌립니다. 물 구름만 있는 장면은 켜 두어도 셰이더·균일변수가 끈 장면과 같습니다. 그림자 패스처럼 앵커가 없는 재질은 아무것도 하지 않습니다.
 * 물리 값이 없는 층은 무리 0 · 가루 1.
 */
export function setGenusPhysics(
  mat: PatchableMaterial,
  lanes: ({ halo: number; powder: number } | null)[],
  on: boolean,
  keepShader = false,
): void {
  const active = on && lanes.some(l => !!l && (l.halo > 0 || l.powder < 1));
  variantOf(mat).ice = keepShader || active;
  refreshVariant(mat);
  if (!mat.uniforms.genusPhysOn) return;
  if (!active) {
    mat.uniforms.genusPhysOn.value = 0;
    return;
  }
  const v = (fn: (l: { halo: number; powder: number }) => number, dflt: number) => [0, 1, 2, 3].map(i => (lanes[i] ? fn(lanes[i] as { halo: number; powder: number }) : dflt));
  const h = v(l => l.halo, 0), w = v(l => l.powder, 1);
  (mat.uniforms.genusHalo.value as Vector4).set(h[0], h[1], h[2], h[3]);
  (mat.uniforms.genusPowderW.value as Vector4).set(w[0], w[1], w[2], w[3]);
  mat.uniforms.genusPhysOn.value = 1;
}

/** §137 D1 진단 — 조명 바닥값 치환(null 이면 끔 = 원문). 기본값을 바꾸는 것이 아니라 켜 보기만 합니다. */
export function setGenusLightFloors(mat: PatchableMaterial, floors: [number, number] | null): void {
  variantOf(mat).floors = floors;
  refreshVariant(mat);
}

/**
 * §138 구름 속 확산광(RULER-physics3). 구름 패스의 하늘빛 줄 + thru 블록(patchGenusShader 가 넣은 글자)을 후보별로 바꿉니다 — **켤 때만**, 끄면 원문.
 * 기둥 광학두께는 그림자 지도가 아니라(행진 minTransmittance 에서 τ ≈ 72 로 포화) 층 단면의 **해석적 적분**: τ(hf 구간) = densityScale(층 공칭) × H × ∫ gDensity(hf)·profile(hf) dhf — 모양 잡음은 넣지 않음(상한, §8)
 * — gDensity 는 patchGenusShader 와 같은 식(날씨 d 는 weather.depth 에서 되찾음: d = depth + 1 − hs(hf_표본)), 중점 8 개. 표본의 모양 잡음 배율이 기둥 전체에 걸리는 것은 한계(§8).
 *   1 (L1): thru 식·바닥값은 그대로, τ_up 만 해석적 기둥(표본 위)으로.
 *   2 (L2): 하늘빛 항 = 충돌 전 하늘빛만(E_h = skyIrradiance/2π, 반구 평균 ½, e^(−2τ'_above); ao·0.35 바닥값 은퇴), thru 블록 = 두-흐름 확산장
 *           J = [E_sun·μ0·K(μ0)·D_sun + E_h·D_sky] / 2π (0.28·0.25 바닥값·genusThru 없음).
 *   3 (L3): L2 의 확산장만 넣고 takram 하늘빛 항·ao 바닥값은 **그대로**(하늘빛 이중 계산 대조 — 검토 4 의 예측 "RC 통과 불가" 를 재는 후보).
 * 그림자 패스(구름 패스 판별 줄 없음)는 그대로; 구름 패스인데 앵커가 없으면 throw(조용히 L0 이 되지 않게). debugLightFloors 는 L2·L3 와 함께 못 씀(throw).
 * 균일변수는 새로 두지 않습니다(상수를 글자로).
 */
const DIFF_TAU_LINE = '        vec4 gTau = media.extinction * max(vec4(1.0) - weather.heightFraction, vec4(0.0)) * gLayerH;';
const DIFF_SKY_FLOOR = '      skyGradient *= dot(mix(vec4(1.0), max(vec4(0.35), exp(-genusAO * weather.depth)), genusOn), media.weight);';
/** 구름 패스 판별자(= takram 하늘빛 항) — 이 줄이 있으면 구름 패스. */
const IS_CLOUDS = 'radiance += skyIrradiance * RECIPROCAL_PI4 * skyGradient * skyLightScale;';
/**
 * 확산장의 해 입사 코사인 μ0. 평면평행 판이면 해가 낮을 때 윗면에 닿는 빛이 μ0 배로 줄어 구름 아래가 지나치게 어두움(해 1° 에서 2~5 %).
 * 실제 구름 윗면은 수백 m 울퉁불퉁해 솟은 곳의 옆면이 낮은 해를 정면으로 받음(해가 낮을수록 평면평행 근사가 투과·반사를 크게 과소평가하는
 * 3차원 효과). 윗면 기울기 약 15° 를 μ_r = 0.25 로 두고 μ_eff = √(μ0² + μ_r²) (2026-11-13; 해가 높으면 거의 그대로).
 */
const DIFF_MU0 = `(sqrt(pow(max(0.0, dot(surfaceNormal, sunDirection)), 2.0) + 0.0625 * smoothstep(-0.015, 0.14, dot(surfaceNormal, sunDirection))) * smoothstep(-0.018, 0.035, dot(surfaceNormal, sunDirection)))`;
/** 해석적 기둥 τ(표본 위·전체, vec4 층별) — L1·L2·L3 공통. gTauA(위), gTauT(전체) 를 둡니다. */
const COLUMN_GLSL = [
  '        vec4 gLayerH = max(maxLayerHeights - minLayerHeights, vec4(1.0));',
  '        vec4 gHf0 = weather.heightFraction;',
  '        vec4 gLW = weather.depth + vec4(1.0) - genusHsD(gHf0);   // 날씨 d 되찾기(구름 안 표본: depth > 0)',
  '        vec4 gIntA = vec4(0.0), gIntT = vec4(0.0);',
  `        for (int gi = 0; gi < ${COLUMN_N}; ++gi) {`,
  `          float gHfi = (float(gi) + 0.5) / ${COLUMN_N}.0;`,
  '          // 층 공칭 밀도(모양 잡음 없음) × takram 층 단면 — 표본의 소광/밀도 비를 쓰면 모양 잡음에 깎인 표면 표본이 기둥 전체를 과소평가함(진단 렌더: sc τ 19).',
  '          vec4 gDi = clamp((gLW - (vec4(1.0) - genusHsD(vec4(gHfi)))) * genusEdge, 0.0, 1.0) * getLayerDensity(vec4(gHfi));',
  '          gIntT += gDi;',
  '          gIntA += gDi * step(gHf0, vec4(gHfi));',
  '        }',
  `        vec4 gTauA = densityScales * gLayerH * gIntA / ${COLUMN_N}.0;`,
  `        vec4 gTauT = max(gTauA, densityScales * gLayerH * gIntT / ${COLUMN_N}.0);`,
].join('\n');
const HS_GLSL = [
  '// §138 종류 단면 hs(hf) — patchGenusShader 의 식과 같음(기둥 적분용).',
  'vec4 genusHsD(const vec4 hf) {',
  '  vec4 ramp = smoothstep(vec4(0.0), max(genusBase, vec4(1e-4)), hf);',
  '  vec4 dome = ramp * pow(max(vec4(1.0) - hf, vec4(1e-6)), genusTop);',
  '  vec4 lens = vec4(1.0) - pow(max(abs(hf * 2.0 - 1.0), vec4(1e-6)), max(genusTop, vec4(1e-3)));',
  '  return mix(dome, lens, step(vec4(0.5), genusMode));',
  '}',
].join('\n');
const DIFFUSE_FIELD_GLSL = [
  '      {',
  '        // §138 두-흐름 확산장(해석적 기둥 τ, 수직). J = [E_sun·μ0·K(μ0)·D_sun + E_h·D_sky] / 2π.',
  COLUMN_GLSL,
  `        float gMu0 = ${DIFF_MU0};`,
  '        float gTa = dot(gTauA, media.weight) + gLastUpperZenTau;',
  '        float gTt = dot(gTauT, media.weight) + gLastUpperZenTau;',
  '        float gDsun = genusDiffuseField(gTa, gTt, 1.0 / max(gMu0, 0.03));',
  `        float gDsky = genusDiffuseField(gTa, gTt, ${SKY_SECANT.toFixed(1)});`,
  '        float gBeam = min(dot(max(genusBeamTop, vec4(0.0)), media.weight), exp(-0.65 * gLastUpperSunOd));',
  '        float gExtShadow = exp(-min(max(0.0, opticalDepth - gTa * 0.85) * 0.50, 10.0));',
  '        float gDiffBacklit = mix(1.0, 0.25 + 0.75 * exp(-0.22 * max(0.0, gTt - 1.5)), smoothstep(0.15, 0.88, cosTheta));',
  '        float gSunLumJ = dot(sunIrradiance, vec3(0.2126, 0.7152, 0.0722));',
  '        float gThickCool = smoothstep(5.0, 28.0, gTt);',
  '        vec3 gSunDiffSpec = mix(sunIrradiance, vec3(gSunLumJ) * vec3(0.94, 0.98, 1.04), 0.85 * gThickCool);',
  `        vec3 gJ = (gSunDiffSpec * gBeam * gExtShadow * gDiffBacklit * gMu0 * genusSunWeight(gMu0) * gDsun + skyIrradiance * ${INV_2PI.toFixed(6)} * gDsky) * ${INV_2PI.toFixed(6)};`,
  '        radiance += gJ * dot(genusOn, media.weight);',
  '      }',
].join('\n');
export function injectGenusDiffuse(base: string, mode: 0 | 1 | 2 | 3 | 4 | 9): string {
  if (!mode) return base;
  if (!base.includes(IS_CLOUDS)) return base;   // 그림자 패스
  if (!base.includes(THRU_BLOCK) || !base.includes(DIFF_TAU_LINE) || !base.includes(ICE_MARCH) || !base.includes(DIFF_SKY_FLOOR)) throw new Error('cloudGenus: diffuse anchor missing');
  let src = base.replace(ICE_MARCH, HS_GLSL + '\n' + DIFFUSE_GLSL + '\n' + ICE_MARCH);
  if (mode === 1) {
    // L1: 기둥 τ(표본 위)만 바꿈 — thru 식·바닥값 그대로.
    return src.replace(DIFF_TAU_LINE, [
      '        // §138 L1: 위쪽 광학두께를 표본 국소 소광 × 거리 대신 해석적 기둥(표본 위)으로.',
      COLUMN_GLSL.split('\n').slice(1).join('\n'),   // gLayerH 는 이미 위 줄에 있음
      '        vec4 gTau = gTauA;',
    ].join('\n'));
  }
  if ((mode as number) === 9) {
    // 진단 전용(후보 아님): 표본의 해석적 기둥 τ 를 색으로 — R = τ_total/200, G = τ_above/200, B = D_sun. 산란 광원 대신 그대로 씁니다.
    return src.replace(THRU_BLOCK, '\n' + DIFFUSE_FIELD_GLSL.replace('        radiance += gJ * dot(genusOn, media.weight);', '        radiance = vec3(gTt / 200.0, gTa / 200.0, gDsun);'));
  }
  if (mode === 4) {
    // 파동 장 레인(흐린 날 채우기)은 기둥 τ 를 그 장에서 셈(cloudWave.ts waveColumn) — 레인 0 만.
    const WAVE_COL = [
      '#ifdef WAVE_FIELD',
      '        if (waveOn > 0.5) {',
      '          vec2 gWc = waveColumn(position, gHf0.x);',
      '          gTauA.x = densityScales.x * gLayerH.x * gWc.x;',
      '          gTauT.x = max(gTauA.x, densityScales.x * gLayerH.x * gWc.y);',
      '        }',
      '#endif',
    ].join('\n');
    const ICE_COL_SCALE = [
      `        vec4 gIceMul = mix(vec4(1.0), vec4(${ICE_DIFFUSE_SCALE.toFixed(4)}), step(vec4(6500.0), minLayerHeights));`,
      '        gTauA *= gIceMul;',
      '        gTauT *= gIceMul;',
    ].join('\n');
    const COLW = COLUMN_GLSL + '\n' + WAVE_COL + '\n' + ICE_COL_SCALE;
    // L4(2026-11-12): L2 두-흐름 확산장·하늘빛 처리를 thru 레인(판 구름 st·as·ns·흐린 날 채우기, GenusParams.thru 1)에만.
    // 흩어진 구름(cu·cg·cb·sc·ac, thru 0)은 원래 식 그대로 — §138 판정에서 L2 가 조각 구름 밑면을 2~3 배 밝힌 것을 피함.
    // 흐린 날 덱이 거의 검던 것(11월 8일 13:43 재현 덱 평균 20/255, 파랑/빨강 1.96)이 L2 에서 113/255·1.06(중성 회색).
    const backlit = THRU_BLOCK.slice(0, THRU_BLOCK.indexOf('        vec4 gLayerH'));
    // 덱 아래 확산광(gUnderJ)은 역광 감쇠(직사광 실루엣용) 뒤에 더함 — 해를 마주볼 때 덱 τ 로 편운이 검게 되던 것.
    // 위키 optimization-review A4(2026-11-26): 확산장의 기둥 τ 는 하늘빛 블록(DIFF_SKY_FLOOR, 앞서 실행)이 같은 입력 · 같은 식(COLW)으로
    //   이미 구해 gTauAo · gTauTo 에 둔 값 — 다시 돌리지 않고 씀(8 걸음 × 4 레인 루프 한 번 절약, 값 동일).
    src = src.replace(THRU_BLOCK, backlit + '\n      {\n        float gDeckFwd = smoothstep(0.05, 0.85, cosTheta) * dot(genusOn * GENUS_DIFFW, media.weight);\n        float gDeckTau = dot(gTauTo, media.weight) + gLastUpperZenTau;\n        float gDeckDiffAtten = exp(-0.12 * max(0.0, gDeckTau - 5.0) * gDeckFwd);\n        radiance -= gSunPart * (1.0 - gDeckDiffAtten);\n        gSunPart *= gDeckDiffAtten;\n      }\n      }\n      radiance += gUnderJ;\n' + DIFFUSE_FIELD_GLSL.replace(COLUMN_GLSL, '        vec4 gTauA = gTauAo;\n        vec4 gTauT = gTauTo;').replace('radiance += gJ * dot(genusOn, media.weight);', [
      // 2026-11-12 방향 보정: J 는 4π 평균 휘도라 등방 산란원으로 쓰면 덱 밑에서 올려다볼 때(아래로 가는 빛을 봄) 절반쯤 어두움.
      // 두-흐름의 순 흐름 비 f = F_net/(F↓+F↑) ≈ T/D 로 L ≈ J·(1 + f·μ), μ = 빛 진행(아래)과 눈으로 오는 방향의 코사인 = dot(시선, 위).
      // 밑면(f≈1)을 올려다보면 2J = F↓/π, 위에서 내려다보면 0 쪽(아래로 빠져나간 빛은 안 보임).
      `        float gTn = 1.0 / (1.0 + ${DIFFUSE_K.toFixed(4)} * ${(1 - DIFFUSE_G).toFixed(4)} * gTt);`,
      '        float gF = clamp(gTn / max(gDsun, 1e-3), 0.0, 1.0);',
      '        float gDir = max(0.0, 1.0 + gF * dot(rayDirection, surfaceNormal));',
      '        gDbgJ = gJ * gDir * dot(genusOn * GENUS_DIFFW, media.weight);',
      '        radiance += gDbgJ;',
    ].join('\n')));
    src = src.replace(DIFF_SKY_FLOOR, [
      '      // §L4: ao·0.35 바닥값은 thru 레인만 은퇴(그 밖 레인은 원래 식).',
      '      float gDeckA = 0.0, gDeckT = 0.0;',
      DIFF_SKY_FLOOR.replace('genusOn), media.weight);', 'genusOn * (vec4(1.0) - GENUS_DIFFW)), media.weight);'),
      '      float gSkyUncol = 1.0;',
      '      vec4 gTauAo = vec4(0.0), gTauTo = vec4(0.0);',
      '      {',
      COLW,
      '        gTauAo = gTauA; gTauTo = gTauT;',
      `        gSkyUncol = exp(-${SKY_SECANT.toFixed(1)} * ${(1 - DIFFUSE_G).toFixed(4)} * dot(gTauA, media.weight));`,
      '#ifdef WAVE_FIELD',
      '        if (waveOn > 0.5) { gDeckA = gTauA.x; gDeckT = gTauT.x; }',
      '#endif',
      '      }',
      // 2026-11-12 덱 아래 하늘빛: 흐린 날 채우기(레인 0) 밑·속의 다른 레인 표본(편운 sc 등)은 맑은 하늘빛 대신
      // 덱을 지나온 빛 = 충돌 전 하늘빛 e^(−sec·(1−g)·τ)(takram 식) + 덱 확산장 J(τ_위, τ_전체)를 휘도로 직접.
      // 덱이 없으면(τ = 0) 맑은 하늘빛 그대로. 첫 그림에서 편운이 남색(그늘 속 파란 하늘빛만)으로 나오던 것.
      '      vec3 gSkyIrr = skyIrradiance;',
      '      vec3 gUnderJ = vec3(0.0);',
      '      if (gDeckT > 0.0) {',
      `        float gMu0d = ${DIFF_MU0};`,
      '        float gDs = genusDiffuseField(gDeckA, gDeckT, 1.0 / max(gMu0d, 0.03));',
      `        float gDk = genusDiffuseField(gDeckA, gDeckT, ${SKY_SECANT.toFixed(1)});`,
      '        float gSunLumJd = dot(sunIrradiance, vec3(0.2126, 0.7152, 0.0722));',
      '        float gThickCoolD = smoothstep(5.0, 28.0, gDeckT);',
      '        vec3 gSunDiffSpecD = mix(sunIrradiance, vec3(gSunLumJd) * vec3(0.94, 0.98, 1.04), 0.85 * gThickCoolD);',
      `        vec3 gJd = (gSunDiffSpecD * max(genusBeamTop.x, 0.0) * gMu0d * genusSunWeight(gMu0d) * gDs + skyIrradiance * ${INV_2PI.toFixed(6)} * gDk) * ${INV_2PI.toFixed(6)};`,
      '        float gUw = dot(vec4(1.0) - genusOn * GENUS_DIFFW, media.weight);',
      `        gSkyIrr = mix(skyIrradiance, skyIrradiance * exp(-${SKY_SECANT.toFixed(1)} * ${(1 - DIFFUSE_G).toFixed(4)} * gDeckA), gUw);`,
      // 고른 확산 빛 속의 두꺼운 구름은 다중 산란으로 그 빛의 평균 휘도에 가까워짐(takram 하늘빛 항은 단일 산란 E/4π·기울기·ao 라 너무 어두움).
      // 아래 반구는 지면 반사(알베도 ~0.1) → L ≈ J·(1 + a)/2.
      '        gUnderJ = 0.55 * gJd * gUw;',
      '      }',
    ].join('\n'));
    src = src.replace(IS_CLOUDS, [
      // §25 조각구름(두-흐름 비중 밖) 하늘빛을 위쪽 기둥 두께 τ_up 의 두-흐름 확산 투과로(추가 텍스처 읽기 없음 — 기둥 적분은 이미 위에서 계산).
      //   J_sky = E_h · [D(τ_up, τ_tot; 2) + e^(−2(1−g)τ_up)] / 2π  — 경험식(높이 × 가림 바닥 0.35) 대신.
      //   E_h(평면 조도) = skyIrradiance / 2π — takram 의 skyIrradiance 는 평면 조도 × 2π("구 적분", GetSunAndSkyScalarIrradiance).
      //   위 §138 확산장(gJ)과 같은 단위. 2026-11-25 까지 이 1/2π 를 빠뜨려 하늘빛이 2π 배 → 역광 구름이 하늘처럼 밝았음(§25.6).
      // 흐름 모형(genusFlow 1)에서는 weather.depth 가 날씨 세기가 아니라 '위쪽 광학두께 ÷ genusTauRef'(cloudFlowShader S6) — 그 값을 그대로 씀.
      //   (위 기둥 적분은 depth 를 날씨 세기로 보고 되찾아 흐름 층에서 위쪽 두께를 크게 과소평가 → 역광 구름이 하늘처럼 밝았음, 2026-11-25 기기 서울 08:23)
      '      vec3 gDbgPre = radiance;',
      '      if (gDbgHits < 0.5) gDbgFirst = vec4(opticalDepth, media.extinction, dot(gDbgPre, vec3(0.2126, 0.7152, 0.0722)) / max(dot(sunIrradiance, vec3(0.2126, 0.7152, 0.0722)), 1e-6), 0.0);',
      '      gDbgHits += 1.0;',
      '      vec3 gDbgJ = vec3(0.0), gDbgGnd = vec3(0.0), gDbgBack = vec3(0.0), gDbgWarm = vec3(0.0), gDbgFalse = vec3(0.0);',
      '      vec4 gTauUpS = max(gTauAo * 0.75, mix(gTauAo, weather.depth * genusTauRef, genusFlow));',
      '      float gTaS = dot(gTauUpS, media.weight) + gLastUpperZenTau;',
      '      float gTtS = max(gTaS, dot(gTauTo, media.weight) + gLastUpperZenTau);',
      `      float gSkyPhys = (genusDiffuseField(gTaS, gTtS, ${SKY_SECANT.toFixed(1)}) + exp(-${SKY_SECANT.toFixed(1)} * ${(1 - DIFFUSE_G).toFixed(4)} * gTaS)) * ${(INV_2PI * INV_2PI).toFixed(6)};`,
      '      float gHfMean = clamp(dot(weather.heightFraction, media.weight), 0.0, 0.96);',
      '      float gAoTerm = dot(max(vec4(0.32), exp(-0.42 * genusAO * weather.depth)), media.weight);',
      '      float gVertAmb = mix(0.48, 1.08, smoothstep(0.05, 0.85, gHfMean)) * mix(0.55, 1.0, gAoTerm);',
      '      float gAntiSolarAmb = mix(0.36, 1.0, exp(-0.24 * opticalDepth));',
      '      gSkyPhys *= gVertAmb * gAntiSolarAmb;',
      `      float gSkyOld = mix(RECIPROCAL_PI4, ${(0.5 * INV_2PI).toFixed(6)} * gSkyUncol, dot(genusOn * GENUS_DIFFW, media.weight)) * skyGradient * gAntiSolarAmb;`,
      '      float gBrokenW = genusSkyPhys * dot(genusOn * (vec4(1.0) - GENUS_DIFFW), media.weight);',
      // 조각구름 하늘빛 바닥: 상층에 두꺼운 구름(gLastUpperZenTau·gLastUpperSunOd)이 있거나 거시 빔이 낮을 때는 위쪽 맑은 하늘에서 들어오는 주변광 바닥(gSkyOld)도 상층 투과율 제곱으로 감쇠합니다.
      '      float gOverSkyT = (1.0 / (1.0 + 0.14 * (gLastUpperZenTau + 0.45 * gLastUpperSunOd))) * mix(0.28, 1.0, dot(max(genusBeamTransmittance, vec4(0.0)), media.weight));',
      '      float gSkyBr = max(gSkyPhys, gSkyOld * gOverSkyT * gOverSkyT);',
      '      if (gLastUpperZenTau > 0.15) {',
      '        float gSkyLuma = dot(gSkyIrr, vec3(0.2126, 0.7152, 0.0722));',
      '        gSkyIrr = mix(gSkyIrr, vec3(gSkyLuma), clamp(gLastUpperZenTau / 14.0, 0.0, 0.65));',
      '      }',
      '      vec3 gDbgSky = gSkyIrr * mix(gSkyOld, gSkyBr, gBrokenW) * skyLightScale;',
      '      radiance += gDbgSky;   // §L4',
      // 지표면 반사 상향광(Lambertian ground albedo ≈ 0.055): 태양 반대편(opticalDepth 큰 영역)과 두꺼운 코어에서는 지면 반사광도 함께 감쇠해 밑면 음영 대비를 유지
      '      float gTbS = gTaS * (gHfMean / max(1.0 - gHfMean, 0.12));',
      `      float gGndTrans = (genusDiffuseField(gTbS, max(gTbS, gTtS), ${SKY_SECANT.toFixed(1)}) + exp(-${SKY_SECANT.toFixed(1)} * ${(1 - DIFFUSE_G).toFixed(4)} * gTbS)) * 0.5 * exp(-0.22 * gTaS) * gAntiSolarAmb;`,
      '      float gMu0Gnd = max(0.0, dot(surfaceNormal, sunDirection));',
      '      float gGndBeam = dot(max(genusBeamTransmittance, vec4(0.0)), media.weight) * 0.50;',
      `      vec3 gGndIrr = 0.055 * (sunIrradiance * gMu0Gnd * gGndBeam + skyIrradiance * ${INV_2PI.toFixed(6)}) * ${INV_2PI.toFixed(6)};`,
      '      radiance += gGndIrr * gGndTrans * gBrokenW * skyLightScale;',
      // 진단 보기 값 붙잡기(출력 바꾸기는 산란 곱 직전 — 아래 DEBUG_FINAL).
      '      gDbgGnd = gGndIrr * gGndTrans * gBrokenW * skyLightScale;',
      `      gDbgFalse = vec3(dot(max(genusBeamTransmittance, vec4(0.0)), media.weight), clamp(gTaS / 30.0, 0.0, 1.0), clamp(gSkyBr / max(4.0 * gSkyOld, 1e-6), 0.0, 1.0));`,
      // 모바일(Adreno 등)은 빠른 수학 최적화로 isnan() 을 지우고 NaN·Inf 를 그대로 흘림 → 반정밀 버퍼에 번져 검은 점 · 음영 소실. 지수부 비트(255)로 직접 거름(2026-11-30).
      '      { uvec3 gNb = (floatBitsToUint(radiance) >> 23u) & 255u; if (gNb.x == 255u || gNb.y == 255u || gNb.z == 255u) radiance = vec3(0.0); }',
    ].join('\n'));
    // 진단 보기 출력(genusDebugView 1~5 · 7 · 8, 기본 0 끔): 빛 계산 **끝**(뒤쪽 항 — 역광 감쇠 · 확산장 · 붉은빛 보정 · 도시 불빛 — 까지 더한 뒤, 산란 곱 직전)에서 바꿈.
    // (2026-11-30 첫 판은 중간에서 바꿔, 폰에서 뒤쪽 항이 포화시키면 진단이 안 보였음.)
    const DEBUG_FINAL = '      radiance *= media.scattering;';
    if (!src.includes(DEBUG_FINAL)) throw new Error('cloudGenus: debug-final anchor missing');
    return src.replace(DEBUG_FINAL, [
      '      if (genusDebugView > 0.5 && genusDebugView < 5.5 || genusDebugView > 6.5) {',
      '        float gDbgK = dot(sunIrradiance, vec3(0.2126, 0.7152, 0.0722)) * RECIPROCAL_PI4;',
      '        vec3 gFin = radiance;',
      '        if (genusDebugView < 1.5) radiance = gDbgPre;',
      '        else if (genusDebugView < 2.5) radiance = gDbgSky;',
      '        else if (genusDebugView < 3.5) radiance = gDbgGnd;',
      '        else if (genusDebugView < 4.5) radiance = gDbgK * gDbgFalse;',
      '        else if (genusDebugView < 5.5) {',
      '          uvec3 gDb = (floatBitsToUint(gFin) >> 23u) & 255u;',
      '          bool gBad = gDb.x == 255u || gDb.y == 255u || gDb.z == 255u || min(gFin.x, min(gFin.y, gFin.z)) < 0.0 || max(gFin.x, max(gFin.y, gFin.z)) > 1e4;',
      '          radiance = gBad ? gDbgK * vec3(4.0, 0.0, 4.0) : vec3(0.0);',
      '        }',
      '        else if (genusDebugView < 7.5) radiance = gDbgJ;',
      '        else if (genusDebugView < 8.5) radiance = gFin - gDbgPre - gDbgSky - gDbgGnd - gDbgJ;',
      '        else radiance = gDbgK * gDbgFalse;   // 9: 거짓색 + main 에서 행진 결과를 바로 냄',
      '      }',
      DEBUG_FINAL,
    ].join('\n'));
  }
  src = src.replace(THRU_BLOCK, '\n' + DIFFUSE_FIELD_GLSL);
  if (mode === 2) {
    // L2: 하늘빛 항 = 충돌 전 하늘빛만(E_h·½·e^(−2τ'_above)·skyGradient), ao·0.35 바닥값 은퇴.
    src = src.replace(DIFF_SKY_FLOOR, [
      '      // §138 L2: ao·0.35 바닥값 은퇴 — 산란된 하늘빛은 아래 확산장(D_sky)이, 여기는 충돌 전 하늘빛만.',
      '      float gSkyUncol = 1.0;',
      '      {',
      COLUMN_GLSL,
      `        gSkyUncol = exp(-${SKY_SECANT.toFixed(1)} * ${(1 - DIFFUSE_G).toFixed(4)} * dot(gTauA, media.weight));`,
      '      }',
    ].join('\n'));
    src = src.replace(IS_CLOUDS, `radiance += skyIrradiance * mix(RECIPROCAL_PI4, ${(0.5 * INV_2PI).toFixed(6)} * gSkyUncol, dot(genusOn, media.weight)) * skyGradient * skyLightScale;   // §138 L2`);
  }
  return src;
}
export function setGenusDiffuse(mat: PatchableMaterial, mode: 0 | 1 | 2 | 3 | 4 | 9): void {
  variantOf(mat).diffuse = mode;
  refreshVariant(mat);
}

/** §136 층의 렌더 봉투 손잡이(patchGenusShader 단면) — cloudPhysics.layerPhysics 가 렌더 기둥 광학두께(tauRendered)를 셀 때 씁니다. */
export function genusEnvelope(L: GenusLayer): { mode: number; base: number; top: number; edge: number } {
  return { mode: param(L, 'mode'), base: param(L, 'base'), top: param(L, 'top'), edge: param(L, 'edge') };
}

/** 종류별 층 기본값(두께·밀도·모양 양) — CloudLayer 생성에 씁니다. */
/**
 * 표면 깎기(takram 모양 잡음 remap) 세기의 종류별 하한(2026-11-12). 솜털·덩어리 두 가지로 갈리던 것은 이 세기 차이(1.0 대 0.1~0.35)였음.
 * 뭉게 계열은 1 근처, 판 구름은 0.4(구멍 대신 흐릿한 결). 상층 얇은 막(ci·cs)·모루는 손대지 않음(0).
 */
export const SHAPE_FLOOR: Partial<Record<GenusKey, number>> = { cu: 1, cg: 1, cb: 1, sc: 0.8, ac: 0.6, ns: 0.6, as: 0.4, st: 0.4 };
export function genusLayerShape(L: GenusLayer, flowDensity = false) {
  // §130 C2 흐름 밀도가 켜진 층은 소광·모양 잡음 양을 흐름값(GENUS_FLOW 의 flowDensityScale 등)으로 — 꺼진 층은 GENUS 그대로.
  const fd = flowDensity && (fp(L, 'flow') ?? 0) > 0;
  return {
    height: param(L, 'height'),
    densityScale: (fd ? fp(L, 'flowDensityScale') : undefined) ?? param(L, 'densityScale'),
    // 2026-11-12 표면 깎기 하한: 경로(흐름·연속 형태·판 종류)마다 0.1~0.35 로 내려가 매끈한 덩어리가 되던 것 — 종류별 하한 아래로 못 내려감.
    shapeAmount: Math.max(SHAPE_FLOOR[L.genus] ?? 0, (fd ? fp(L, 'flowShapeAmount') : undefined) ?? param(L, 'shapeAmount')),
    shapeDetailAmount: (fd ? fp(L, 'flowShapeDetailAmount') : undefined) ?? param(L, 'shapeDetailAmount'),
  };
}

// ───── RULER-grain §8.2 알갱이 손잡이(기본 끔) ─────
/**
 * 셰이더 손잡이 4 개(E1b refineOnHit · E2b sunLowpass · E3/E3b erodeCentered · E4 jitterMode) — `refreshVariant` 가 정해진 순서로 주입합니다
 * (뼈대 → erode → diffuse → floors → ice → refine → sunLowpass → jitter). **켤 때만** 글자를 넣고, 끄면 삽입 전 원문(base) 그대로 —
 * 셰이더 글자·균일변수 목록이 측정 번들과 같습니다(RULER-grain G0a). 새 균일변수는 E3b 의 `erodePixelAngle`(구름 패스) 하나뿐이고,
 * 나머지 상수는 글자로 넣습니다(G0e: E1b·E2b·E4 는 구름 셰이더 글자만, E3 은 두 패스 글자만 달라야 함).
 * 앵커가 정확히 한 번 나오지 않으면 throw(조용히 C0 이 되지 않게). E3c(debugDensityMul)는 셰이더가 아니라 setScene 의 층 값(volumetricScene.ts).
 */
export interface GrainKnobs {
  /** E1b: 1차 행진에서 광선당 한 번, 첫 적중 표본을 직전 증분만큼 되감아 h = max(50 m, Δ/8) 로 다시 걷기(구름 패스) */
  refine: 0 | 1;
  /** E2b: 해 쪽 행진(marchOpticalDepth)의 i ≥ 1 표본은 모양 텍스처 대신 shape = 0.797(구름 패스) */
  sunLowpass: 0 | 1;
  /** E3(1): 모양 침식을 평균 보존 곱으로(두 패스) · E3b(2): E3 + 구름 패스 화소 발자국 페이드 */
  erode: 0 | 1 | 2;
  /** E4: 1차 행진 지터 = IGN + 황금비 × (frame % 64)(구름 패스) */
  jitter: 0 | 1;
}
export const GRAIN_KNOBS_OFF: GrainKnobs = { refine: 0, sunLowpass: 0, erode: 0, jitter: 0 };
/** 구름 패스 증인 — 해 쪽 행진 함수는 구름 패스 글자에만 있음(refreshVariant 의 판별 줄 점검). */
export const GRAIN_CLOUD_WITNESS = 'marchOpticalDepth(';
/** RULER-grain §1 의 수치 — GLSL 에 이 값이 글자로 들어갑니다(grain-shader-test 가 대조). */
export const GRAIN_KNOB = {
  /** E3: 모양 텍스처 실측 평균·표준편차, 변조 세기 k */
  erodeMean: 0.7906, erodeSd: 0.0785, erodeK: 0.35,
  /** E3b: 발자국 페이드 구간(m)과 기본 화소 각(°, 기기 가운데 텍셀 — 모든 틀 같음) */
  erodeFadeM: [150, 600] as [number, number], devicePixelAngleDeg: 0.0566,
  /** E2b: 해 행진 i ≥ 1 표본의 모양 값(실측 중앙값) */
  sunLowpassShape: 0.797,
  /** E1b: 정제 보폭 하한(m)·최대 표본 수 */
  refineMinStepM: 50, refineMaxSamples: 8,
  /** E4: 황금비 오프셋 · 주기(프레임) */
  jitterGolden: 0.61803398875, jitterPeriod: 64,
};
/** GLSL float 글자(정수는 .0 을 붙임). */
const gf = (x: number) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const countOf = (s: string, a: string) => s.split(a).length - 1;
function grainReplace(src: string, anchor: string, to: string, tag: string): string {
  const n = countOf(src, anchor);
  if (n !== 1) throw new Error('cloudGenus: grain ' + tag + ' anchor count ' + n + ' — ' + anchor.trim().slice(0, 48));
  return src.replace(anchor, () => to);
}

// E3·E3b — patchFlowShader 가 만든 S7 mix 의 첫 인자(takram 문턱 remap)만 바꿈.
export const GRAIN_ERODE_ANCHOR = '  density = mix(remapClamped(density, vec4(1.0 - shape) * shapeAmounts, vec4(1.0)),';
const GRAIN_DECL = 'uniform vec4 coverageFilterWidths;';
const GRAIN_PRIMARY_MEDIA = '    MediaSample media = sampleMedia(weather, position, uv, mipLevel, jitter, sampleCount);';
/** E3(1)·E3b(2). isClouds 가 아니면(그림자 패스) E3b 도 E3 과 같음(화소 발자국은 카메라 광선에만 있음). */
export function injectGrainErode(base: string, mode: 0 | 1 | 2, isClouds: boolean): string {
  if (!mode) return base;
  const K = GRAIN_KNOB;
  const fade = mode === 2 && isClouds;
  const mod = `((shape - ${gf(K.erodeMean)}) / ${gf(K.erodeSd)})`;
  let src = grainReplace(base, GRAIN_ERODE_ANCHOR, [
    `  // RULER-grain E3 erodeCentered: 문턱 remap 대신 d·clamp(1 + e·k·(s − 평균)/SD, 0, 2)(e = 층 shapeAmount — 자르기 전 기댓값 1)${fade ? ', E3b 발자국 페이드' : ''}`,
    fade
      ? `  float gErodeK = ${gf(K.erodeK)} * (1.0 - smoothstep(${gf(K.erodeFadeM[0])}, ${gf(K.erodeFadeM[1])}, gErodeFootM));`
      : null,
    `  density = mix(density * clamp(vec4(1.0) + ${fade ? 'gErodeK' : gf(K.erodeK)} * shapeAmounts * ${mod}, vec4(0.0), vec4(2.0)),`,
  ].filter((l): l is string => l != null).join('\n'), 'erode');
  if (fade) {
    src = grainReplace(src, GRAIN_DECL, GRAIN_DECL + '\nuniform float erodePixelAngle;   // RULER-grain E3b 화소 각(°)\nfloat gErodeFootM = 0.0;', 'erode decl');
    // footM = (rayNearFar.x + rayDistance)·pixelAngle / max(|sinEl|, 0.05) — 1차 표본에서만 갱신(해 행진 동안은 1차 표본 것).
    src = grainReplace(src, GRAIN_PRIMARY_MEDIA, [
      '    gErodeFootM = (rayNearFar.x + rayDistance) * radians(erodePixelAngle) / max(abs(dot(rayDirection, normalize(position))), 0.05);   // RULER-grain E3b',
      GRAIN_PRIMARY_MEDIA,
    ].join('\n'), 'erode footM');
  }
  return src;
}

// E1b — marchClouds 의 세 `rayDistance +=` 자리(층 사이·빈 날씨·구름 안)와 첫 적중.
export const GRAIN_REFINE_INIT = '  float rayDistance = stepSize * jitter * 2.0;';
export const GRAIN_REFINE_GAP = [
  '    if (insideLayerIntervals(height)) {',
  '      stepSize *= perspectiveStepScale;',
  '      rayDistance += mix(stepSize, maxStepSize, min(1.0, mipLevel));',
  '      continue;',
  '    }',
].join('\n');
export const GRAIN_REFINE_EMPTY = [
  '      // Possible improvement: Binary search refinement',
  '      stepSize *= perspectiveStepScale;',
  '      rayDistance += mix(stepSize, maxStepSize, min(1.0, mipLevel));',
  '      continue;',
  '    }',
].join('\n');
export const GRAIN_REFINE_HIT = '    if (media.extinction > minExtinction) {';
export const GRAIN_REFINE_CLOUD = [
  "    // Take a shorter step because we've already hit the clouds.",
  '    stepSize *= perspectiveStepScale;',
  '    rayDistance += stepSize;',
  '  }',
].join('\n');
export function injectGrainRefine(base: string, on: 0 | 1): string {
  if (!on) return base;
  const K = GRAIN_KNOB;
  // 정제 중 한 걸음: h 만큼, 최대 표본 수에 닿거나 적중 표본 자리(되감은 구간 끝)에 닿으면 저장한 stepSize 로 복귀.
  const step = (ind: string, cont: boolean) => [
    `${ind}if (gRefState == 1) {`,
    `${ind}  gRefCount++;`,
    `${ind}  rayDistance += gRefH;`,
    `${ind}  if (gRefCount >= ${K.refineMaxSamples} || rayDistance >= gRefEnd) { gRefState = 2; stepSize = gRefStep; }`,
    cont ? `${ind}  continue;` : null,
    `${ind}}`,
  ].filter((l): l is string => l != null);
  let src = grainReplace(base, GRAIN_REFINE_INIT, [
    GRAIN_REFINE_INIT,
    '  // RULER-grain E1b refineOnHit: 직전 증분 Δ(층 사이·빈 날씨·구름 안 세 증분 자리에서 저장, 첫 표본이면 rayNearFar.x 에서 그 표본까지)·정제 상태(0 아직, 1 정제 중, 2 끝 — 광선당 한 번).',
    '  float gRefInc = rayDistance;',
    '  int gRefState = 0;',
    '  int gRefCount = 0;',
    '  float gRefH = 0.0;',
    '  float gRefEnd = 0.0;',
    '  float gRefStep = 0.0;',
  ].join('\n'), 'refine init');
  src = grainReplace(src, GRAIN_REFINE_GAP, [
    '    if (insideLayerIntervals(height)) {',
    ...step('      ', true),
    '      stepSize *= perspectiveStepScale;',
    '      gRefInc = mix(stepSize, maxStepSize, min(1.0, mipLevel));',
    '      rayDistance += gRefInc;',
    '      continue;',
    '    }',
  ].join('\n'), 'refine gap');
  src = grainReplace(src, GRAIN_REFINE_EMPTY, [
    '      // Possible improvement: Binary search refinement',
    ...step('      ', true),
    '      stepSize *= perspectiveStepScale;',
    '      gRefInc = mix(stepSize, maxStepSize, min(1.0, mipLevel));',
    '      rayDistance += gRefInc;',
    '      continue;',
    '    }',
  ].join('\n'), 'refine empty');
  src = grainReplace(src, GRAIN_REFINE_HIT, [
    '    if (gRefState == 0 && media.extinction > minExtinction) {',
    '      // RULER-grain E1b: 첫 적중 표본은 적분하지 않고 Δ 만큼 되감아 h = max(50 m, Δ/8) 로 다시 걸음(첫 표본 h·jitter, 정제 표본은 반복 상한에 셈).',
    '      gRefState = 1;',
    '      gRefCount = 0;',
    `      gRefH = max(${gf(K.refineMinStepM)}, gRefInc / ${gf(K.refineMaxSamples)});`,
    '      gRefEnd = rayDistance;',
    '      gRefStep = stepSize;',
    '      stepSize = gRefH;',
    '      rayDistance = rayDistance - gRefInc + gRefH * jitter;',
    '      if (rayDistance >= gRefEnd) { gRefState = 2; stepSize = gRefStep; }',
    '      continue;',
    '    }',
    GRAIN_REFINE_HIT,
  ].join('\n'), 'refine hit');
  src = grainReplace(src, GRAIN_REFINE_CLOUD, [
    "    // Take a shorter step because we've already hit the clouds.",
    ...step('    ', false).slice(0, -1),
    '    } else {',
    '      stepSize *= perspectiveStepScale;',
    '      gRefInc = stepSize;',
    '      rayDistance += gRefInc;',
    '    }',
    '  }',
  ].join('\n'), 'refine cloud');
  return src;
}

// E2b — 해 쪽 행진 i ≥ 1 표본의 모양 fetch 를 상수로(첫 표본은 그대로). 비용 변형 앵커(모양 fetch 줄)는 글자 그대로 한 번 남김.
export const GRAIN_SUN_SHAPE = '  float shape = texture(shapeTexture, shapePosition).r;';
export const GRAIN_SUN_SAMPLE = [
  '    WeatherSample weather = sampleWeather(uv, height, mipLevel);',
  '    MediaSample media = sampleMedia(weather, position, uv, mipLevel, jitter);',
  '    opticalDepth += media.extinction * stepSize;',
].join('\n');
export const GRAIN_SUN_END = '    stepSize *= secondaryStepScale;\n  }\n  return opticalDepth;';
const TAKRAM_SUN_ZERO_ANCHOR = [
  '  if (iterationCount == 0) {',
  '    // Fudge factor to approximate the mean optical depth.',
  '    // TODO: Remove it.',
  '    return 0.5;',
  '  }',
  '  float stepSize = minSecondaryStepSize / float(iterationCount);',
  '  float nextDistance = stepSize * jitter;',
].join('\n');
const TAKRAM_SUN_LOOP = '  for (int i = 0; i < iterationCount; ++i) {';
/**
 * Adreno takramSun 경량화(2026-12-01): marchOpticalDepth 안에서 무거운 sampleMedia(3D 모양·결·카빙·billow) 대신
 * 날씨 밀도 × 층 단면만 읽고, gLite 로 sampleWeather 의 결 비틀기·세포·가장자리 fBm 도 건너뛰며, τ > 80 조기 종료.
 * 2026-12-08: mipLevel >= 1 에서 iterationCount==0 -> return 0.5 로 빠지던 구멍을 막고, 지평선 사선 거리(최대 8km + 18km 이웃 탐사)까지 행진합니다.
 */
export function injectTakramSunLite(base: string): string {
  const hasLite = base.includes('float gLite = 0.0;');
  let src = grainReplace(base, TAKRAM_SUN_ZERO_ANCHOR, [
    '  iterationCount = maxIterationCount <= 0 ? 0 : max(iterationCount, min(maxIterationCount, 2));',
    '  float gLiteH0 = length(rayOrigin) - bottomRadius;',
    '  float gLiteMu = max(dot(normalize(rayOrigin), rayDirection), 0.03);',
    '  vec4 gLiteActL = genusOn * step(vec4(0.05), densityScales * max(maxLayerHeights - minLayerHeights, vec4(0.0)));',
    '  vec4 gLiteInL = gLiteActL * step(minLayerHeights - vec4(120.0), vec4(gLiteH0)) * step(vec4(gLiteH0), maxLayerHeights + vec4(60.0));',
    '  float gLiteLocalTop = max(max(maxLayerHeights.x * gLiteInL.x, maxLayerHeights.y * gLiteInL.y), max(maxLayerHeights.z * gLiteInL.z, maxLayerHeights.w * gLiteInL.w));',
    '  float gLiteActTop = max(max(maxLayerHeights.x * gLiteActL.x, maxLayerHeights.y * gLiteActL.y), max(maxLayerHeights.z * gLiteActL.z, maxLayerHeights.w * gLiteActL.w));',
    '  float gLiteTargetTop = gLiteLocalTop > gLiteH0 + 15.0 ? gLiteLocalTop : gLiteActTop;',
    '  float gLiteDTopRaw = gLiteTargetTop > gLiteH0 + 15.0 ? (gLiteTargetTop - gLiteH0) / max(gLiteMu, 0.045) : max(minSecondaryStepSize * 3.5, 600.0);',
    '  float gLiteDTop = clamp(gLiteDTopRaw, max(minSecondaryStepSize * 3.5, 600.0), min(genusSunMaxM, 8000.0));',
    '  float gLiteScale = max(secondaryStepScale, pow(gLiteDTop / 65.0, 1.0 / float(max(iterationCount - 1, 1))));',
    '  float stepSize = gLiteDTop * (gLiteScale - 1.0) / max(pow(gLiteScale, float(max(iterationCount, 1))) - 1.0, 1e-4);',
    '  float nextDistance = stepSize * jitter;',
  ].join('\n'), 'takramSunLite stepRange');
  src = grainReplace(src, TAKRAM_SUN_LOOP, [
    ...(hasLite ? ['  gLite = 1.0;'] : []),
    '  genusEvalUpperLayers(rayOrigin, sunDirection, mipLevel, gLastUpperSunOd, gLastUpperZenTau);',
    '  opticalDepth += gLastUpperSunOd;',
    TAKRAM_SUN_LOOP,
    `    if (opticalDepth > ${TAKRAM_LITE_EARLY_TAU.toFixed(1)}) break;`,
  ].join('\n'), 'takramSunLite loop');
  src = grainReplace(src, GRAIN_SUN_SAMPLE, [
    '    WeatherSample weather = sampleWeather(uv, height, mipLevel);',
    '    vec4 gSunLd = getLayerDensity(weather.heightFraction);',
    // 2026-12-03 파동 덱(레인 0): 정식 sampleMedia 는 density.x = wq / getLayerDensity 로 층 단면을 지우고 파동 단면(wprof)을 씀.
    //   가벼운 길이 층 단면을 그대로 곱하면 물리 밀도(단열 단면 — 밑에서 거의 0)일 때 해 쪽 τ 를 크게 줄여 흐린 덱 속이 해빛을 받아 해 쪽 하늘이 번졌음(폰 수원 12-03).
    //   속(wc ≈ 1)의 파동 단면으로 같은 모형을 씀(텍스처 읽기 없음).
    '#ifdef WAVE_FIELD',
    '    if (waveOn > 0.5) {',
    '      float gWz = mix(minLayerHeights.x, maxLayerHeights.x, clamp(weather.heightFraction.x, 0.0, 1.0));',
    '      float gWfb = clamp((gWz - waveBox.y) / max(waveBox.z, 1.0), 0.0, 1.0);',
    '      gSunLd.x = 0.25 + 0.75 * pow(gWfb, 0.6667);',
    '    }',
    '#endif',
    '    vec4 gSunDl = saturate(weather.density * densityScales * gSunLd);',
    '    opticalDepth += (gSunDl.x + gSunDl.y + gSunDl.z + gSunDl.w) * (absorptionCoefficient + scatteringCoefficient) * stepSize;',
  ].join('\n'), 'takramSunLite sample');
  src = grainReplace(src, GRAIN_SUN_END, [
    '    stepSize *= gLiteScale;',
    '  }',
    '  if (iterationCount > 0 && gLiteDTopRaw > gLiteDTop + 400.0 && opticalDepth < 16.0) {',
    '    float dFarMax = min(gLiteDTopRaw, min(genusSunMaxM, 18000.0));',
    '    if (dFarMax > gLiteDTop + 400.0) {',
    '      float dN = mix(gLiteDTop, dFarMax, 0.55);',
    '      vec3 pN = rayOrigin + rayDirection * dN;',
    '      float hN = length(pN) - bottomRadius;',
    '      if (hN <= gLiteTargetTop + 80.0) {',
    '        WeatherSample wN = sampleWeather(getGlobeUv(pN), hN, mipLevel + 0.85);',
    '        vec4 dlN = saturate(wN.density * densityScales * getLayerDensity(wN.heightFraction));',
    '        opticalDepth += (dlN.x + dlN.y + dlN.z + dlN.w) * (absorptionCoefficient + scatteringCoefficient) * ((dFarMax - gLiteDTop) * 0.55);',
    '      }',
    '    }',
    '  }',
    ...(hasLite ? ['  gLite = 0.0;'] : []),
    '  return opticalDepth;',
  ].join('\n'), 'takramSunLite end');
  return src;
}
export function setTakramSunLite(mat: PatchableMaterial, on: boolean): void {
  const v = variantOf(mat);
  if (v.takramSunLite === on) return;
  v.takramSunLite = on;
  refreshVariant(mat);
}
export function injectGrainSunLowpass(base: string, on: 0 | 1): string {
  if (!on) return base;
  let src = grainReplace(base, GRAIN_DECL, GRAIN_DECL + '\nint gSunLowpass = 0;   // RULER-grain E2b 표지(marchOpticalDepth i ≥ 1)', 'sunLowpass decl');
  src = grainReplace(src, GRAIN_SUN_SHAPE, [
    `  float gShapeLp = ${gf(GRAIN_KNOB.sunLowpassShape)};   // RULER-grain E2b: 해 행진 i ≥ 1 표본은 모양 텍스처를 읽지 않음`,
    '  if (gSunLowpass == 0) {',
    GRAIN_SUN_SHAPE,
    '  gShapeLp = shape;',
    '  }',
    '  float shape = gShapeLp;',
  ].join('\n'), 'sunLowpass shape');
  src = grainReplace(src, GRAIN_SUN_SAMPLE, [
    '    WeatherSample weather = sampleWeather(uv, height, mipLevel);',
    '    gSunLowpass = i >= 1 ? 1 : 0;   // RULER-grain E2b',
    '    MediaSample media = sampleMedia(weather, position, uv, mipLevel, jitter);',
    '    opticalDepth += media.extinction * stepSize;',
  ].join('\n'), 'sunLowpass sample');
  src = grainReplace(src, GRAIN_SUN_END, '    stepSize *= secondaryStepScale;\n  }\n  gSunLowpass = 0;   // RULER-grain E2b 표지 되돌림\n  return opticalDepth;', 'sunLowpass end');
  return src;
}

// E4 — 1차 행진 지터만(그림자 패스 getSTBN 은 백색 그대로).
export const GRAIN_JITTER_ANCHOR = '  float stbn = getSTBN();';
export function injectGrainJitter(base: string, on: 0 | 1): string {
  if (!on) return base;
  return grainReplace(base, GRAIN_JITTER_ANCHOR,
    `  float stbn = fract(interleavedGradientNoise(gl_FragCoord.xy) + ${GRAIN_KNOB.jitterGolden} * float(frame % ${GRAIN_KNOB.jitterPeriod}));   // RULER-grain E4`, 'jitter');
}

/**
 * §179 T_sun 글자를 넣고 뺍니다(구름 패스 재질만 — 그림자 패스에는 아무것도 하지 않음). cfg null = 원문 그대로·균일변수 지움.
 * 해 고도 조건(해 ≤ shadowMinSunDeg)·옵션 점검은 부르는 쪽(volumetricScene.ts applyTsun) 몫.
 */
export function setTsunShader(mat: PatchableMaterial, cfg: TsunShaderConfig | null): void {
  const v = variantOf(mat);
  // §179 WP6·WP8: REF(ref 1·2)·D-1 진단(debug 1)도 글자 설정 — 셋 중 하나라도 바뀌면 다시 넣음.
  const same = (v.tsun === null && cfg === null) || (!!v.tsun && !!cfg && v.tsun.arch === cfg.arch && (v.tsun.ref ?? 0) === (cfg.ref ?? 0) && (v.tsun.debug ?? 0) === (cfg.debug ?? 0));
  if (same) return;
  v.tsun = cfg ? { arch: !!cfg.arch, ...(cfg.ref ? { ref: cfg.ref } : {}), ...(cfg.debug ? { debug: cfg.debug } : {}) } : null;
  refreshVariant(mat);
}
/** §179 T_sun 균일변수 값(아틀라스·아치 무게)을 바꿉니다 — 글자가 들어가 있으면 곧바로, 아니면 다음에 넣을 때 씀. 글자는 바꾸지 않음. */
export function setTsunUniforms(mat: PatchableMaterial, values: TsunUniformValues): void {
  const v = variantOf(mat);
  v.tsunValues = values;
  for (const k of Object.keys(values)) if (mat.uniforms[k]) mat.uniforms[k].value = values[k];
}

/**
 * §178 조명 결함 고침(lightingFix.ts)을 켜고 끕니다(재질마다, 구름 패스만 — 그림자 패스는 대기 함수가 없어 아무것도 안 함).
 * 끄면 삽입 전 원문(base) 그대로.
 */
export function setLightingFix(mat: PatchableMaterial, flags: LightingFixFlags): void {
  const v = variantOf(mat);
  v.lighting = { clampInscatter: !!flags.clampInscatter, irradianceLogMu: !!flags.irradianceLogMu };
  refreshVariant(mat);
}

/**
 * 손잡이 켜기·끄기(재질마다). 구름 패스 전용 손잡이는 그림자 패스에서 아무것도 하지 않습니다. erodePixelAngleDeg 는 E3b 균일변수 값(°, null = 기기 0.0566°).
 * 끄면(GRAIN_KNOBS_OFF) 삽입 전 원문·균일변수 목록으로 되돌립니다.
 */
export function setGrainKnobs(mat: PatchableMaterial, knobs: GrainKnobs, erodePixelAngleDeg: number | null = null): void {
  // 화소 각은 null(기기 0.0566°) 또는 유한한 양수만 — NaN·음수가 균일변수로 조용히 들어가지 않게.
  if (erodePixelAngleDeg != null && !(typeof erodePixelAngleDeg === 'number' && Number.isFinite(erodePixelAngleDeg) && erodePixelAngleDeg > 0)) {
    throw new Error('cloudGenus: erodePixelAngleDeg must be null or a finite number > 0, got ' + erodePixelAngleDeg);
  }
  const v = variantOf(mat);
  v.refine = knobs.refine; v.sunLowpass = knobs.sunLowpass; v.erode = knobs.erode; v.jitter = knobs.jitter;
  refreshVariant(mat);
  if (mat.uniforms.erodePixelAngle) mat.uniforms.erodePixelAngle.value = erodePixelAngleDeg ?? GRAIN_KNOB.devicePixelAngleDeg;
}

/**
 * §25 해 쪽 추적(genusMarchSun) 전용 가벼운 날씨 읽기와 일찍 멈추기. 모든 셰이더 패치 **뒤**에 겁니다.
 * 해 쪽 두께가 SUN_MARCH_EARLY_TAU 를 넘으면 남은 걸음을 건너뜀(직사광 e^−24 ≈ 0, 다중 산란 고차 항도 0.5^4·e^−1.5 아래).
 * genusMarchSun 이 걸음마다 부르는 sampleWeather 에서 보이는 모양용 장치(찢긴 결 비틀기 · 생애 두 장 섞기 · 둘째 무늬판 · 세포)를
 * (생애 섞기·둘째 무늬판은 모양 자체를 정하므로 그대로 — 빼면 보이는 구름과 그림자 구름이 달라져 하얀 얼룩이 생김) 전역 플래그 gLite 로 건너뜁니다 — 해까지의 대략적 두께만 필요하기 때문. 1차 행진(보이는 모양)은 그대로.
 */
/**
 * 해 쪽 광학두께 미리 굽기(2026-12-02, "굽기") — 해 쪽 걸음은 해 · 시간이 같으면 카메라가 어디를 보든 같은 값인데 화소 · 표본마다 매 프레임 다시 걸었음
 * (물리 빛 + 맥북 측정: 해 쪽 걸음 8 → 0 이면 구름 렌더 시간이 절반 아래로).
 *
 * 굽는 것: 관측점 둘레 접평면 ±SUN_BAKE_HALF_M 의 (x, y, 높이) 격자마다 해 쪽 광학두께 중 **가까운 SUN_BAKE_LOCAL 걸음을 뺀 나머지**(먼 걸음 + 같은 층 먼 이웃 + 층 간 그림자).
 *   2D 배열 텍스처(층 = 레인 4, 가로 N, 세로 N × S 높이 조각, RGBA16F 의 R) — 구름 셰이더의 `shadowBuffer` 샘플러 자리를 빌려 씀(샘플러 16/16).
 *   그림자 지도 패스가 도는 구성(빛줄기 켬)에서는 쓰지 않음.
 * 읽는 것: 행진 표본마다 **가까운 걸음만 정확히**(자기 그늘의 세부) + 굽은 값 쌍선형 읽기(주 레인의 두 높이 조각 사이 보간).
 * 굽는 법: 같은 구름 패스 재질을 풀스크린으로 한 번 더 그림(genusBakeMode 1) — 날씨 · 밀도 코드가 한 벌이라 어긋나지 않음.
 * 가운데 걸음 위치는 `genusBakeMarch` 가 정함(원래 genusMarchSun 과 같은 기하급수 배치 · 같은 먼 이웃 · 층 간 항).
 */
export const SUN_BAKE_N = 256;
export const SUN_BAKE_S = 3;
export const SUN_BAKE_HALF_M = 64000;
export const SUN_BAKE_STEPS = 8;
export const SUN_BAKE_LOCAL = 2;

export function patchSunBake(mat: PatchableMaterial): void {
  let src = mat.fragmentShader;
  const decl = 'uniform vec4 coverageFilterWidths;';
  const sunLine = '      vec3 radiance = sunIrradiance * approximateMultipleScattering(opticalDepth, cosTheta);';
  const mc = 'vec4 marchClouds(';
  const mainA = 'void main() {';
  const genusCall = '      if (genusSunTopN > 0.5) opticalDepth = genusMarchSun(position, sunDirection, int(genusSunTopN), mipLevel, jitter, sunRayDistance);\n';
  const bsmIf = '      if (height < shadowTopHeight && genusSunTopN < 0.5) {';
  const takramCall = [
    '      float opticalDepth = marchOpticalDepth(',
    '        position,',
    '        sunDirection,',
    '        maxIterationCountToSun,',
    '        mipLevel,',
    '        jitter,',
    '        sunRayDistance',
    '      );',
  ].join('\n');
  for (const a of [decl, sunLine, mc, mainA, 'float gLite = 0.0;', 'vec2 getGlobeUv(const vec3 position) {', genusCall, bsmIf, takramCall]) {
    if (!src.includes(a)) throw new Error('sunBake: anchor missing — ' + a.slice(0, 50));
  }
  src = src.replace(decl, decl + '\n' + [
    'uniform float genusBakeMode;', 'uniform float genusBakeOn;', 'uniform float genusBakeLane;',
    'uniform vec4 genusBakeGeom;   // x 반폭(m), y N, z S, w 걸음 수 n',
    'uniform vec4 genusBakeCfg;    // x 가까운 정확 걸음 수',
  ].join('\n'));
  // 같은 배치(첫 걸음 ≤ 40 m, 기하급수)의 걸음 설정 — 두 함수가 같은 앞부분을 씀(출력 매개변수 없이 복사: 폰 컴파일러 안전).
  const prelude = (extraTop: boolean) => [
    '  float h0 = length(ro) - bottomRadius;',
    '  float mu = max(dot(normalize(ro), rd), 0.03);',
    '  float dTop = clamp((maxHeight - h0) / mu, 50.0, genusSunMaxM);',
    '  vec4 gActL = genusOn * step(vec4(0.05), densityScales * max(maxLayerHeights - minLayerHeights, vec4(0.0)));',
    '  vec4 gInL = gActL * step(minLayerHeights - vec4(120.0), vec4(h0)) * step(vec4(h0), maxLayerHeights + vec4(60.0));',
    '  float gLocalTop = max(max(maxLayerHeights.x * gInL.x, maxLayerHeights.y * gInL.y), max(maxLayerHeights.z * gInL.z, maxLayerHeights.w * gInL.w));',
    '  float gActTop = max(max(maxLayerHeights.x * gActL.x, maxLayerHeights.y * gActL.y), max(maxLayerHeights.z * gActL.z, maxLayerHeights.w * gActL.w));',
    '  float gTargetTop = gLocalTop > h0 + 15.0 ? gLocalTop : gActTop;',
    ...(extraTop ? ['  float dTopRaw = gTargetTop > h0 + 15.0 ? (gTargetTop - h0) / max(mu, 0.045) : dTop;'] : []),
    '  if (gTargetTop > h0 + 15.0) dTop = clamp((gTargetTop - h0) / max(mu, 0.16), 50.0, min(genusSunMaxM, 4200.0));',
    `  float s = max(1.6, pow(dTop / ${SUN_MARCH_FIRST_MAX_M.toFixed(1)}, 1.0 / float(max(n - 1, 1))));`,
    '  float step0 = dTop * (s - 1.0) / (pow(s, float(n)) - 1.0);',
    '  float stepSize = step0;',
    '  float d = step0 * jitter;',
    '  float od = 0.0;',
    '  gLite = 1.0;',
  ];
  const loop = (cond: string) => [
    '  for (int i = 0; i < 24; ++i) {',
    '    if (i >= n) break;',
    `    if (${cond}) {`,
    '      vec3 p = d * rd + ro;',
    '      vec2 uv = getGlobeUv(p);',
    '      float h = length(p) - bottomRadius;',
    '      WeatherSample w = sampleWeather(uv, h, mipLevel);',
    '      MediaSample m = sampleMedia(w, p, uv, mipLevel, jitter);',
    '      od += m.extinction * stepSize;',
    '    }',
    '    d += stepSize;',
    '    stepSize *= s;',
    '  }',
  ];
  const fns = [
    // 가까운 kTo 걸음(표본마다, 정확).
    'float genusBakeNear(const vec3 ro, const vec3 rd, const int n, const int kTo, const float mipLevel, const float jitter) {',
    ...prelude(false),
    ...loop('i < kTo'),
    '  gLite = 0.0;',
    '  return od;',
    '}',
    // 나머지 걸음(kFrom 부터) + 같은 층 먼 이웃 + 층 간 그림자(굽기 패스에서만).
    'float genusBakeFar(const vec3 ro, const vec3 rd, const int n, const int kFrom, const float mipLevel, const float jitter) {',
    ...prelude(true),
    ...loop('i >= kFrom'),
    '  if (dTopRaw > 4350.0 && od < 18.0) {',
    '    float dFarMax = min(dTopRaw, min(genusSunMaxM, 18000.0));',
    '    if (dFarMax > 4400.0) {',
    '      float spanFar = (dFarMax - 4200.0) * 0.42;',
    '      for (int j = 0; j < 2; ++j) {',
    '        float dN = mix(4200.0, dFarMax, j == 0 ? 0.42 : 0.80);',
    '        vec3 pN = ro + rd * dN;',
    '        float hN = length(pN) - bottomRadius;',
    '        if (hN <= gTargetTop + 80.0) {',
    '          WeatherSample wN = sampleWeather(getGlobeUv(pN), hN, mipLevel + 0.75);',
    '          vec4 dlN = saturate(wN.density * densityScales * getLayerDensity(wN.heightFraction));',
    '          od += (dlN.x + dlN.y + dlN.z + dlN.w) * (absorptionCoefficient + scatteringCoefficient) * spanFar;',
    '        }',
    '      }',
    '    }',
    '  }',
    '  float gRefTop = gLocalTop > h0 + 15.0 ? gLocalTop : h0 + 120.0;',
    '  vec4 gUpMask = gActL * step(vec4(gRefTop + 80.0), minLayerHeights);',
    '  if (dot(gUpMask, vec4(1.0)) > 0.5 && od < 22.0) {',
    '    float muUp = max(mu, 0.045);',
    '    for (int k = 0; k < 4; ++k) {',
    '      float mK = k == 0 ? gUpMask.x : k == 1 ? gUpMask.y : k == 2 ? gUpMask.z : gUpMask.w;',
    '      if (mK > 0.5) {',
    '        float minH = k == 0 ? minLayerHeights.x : k == 1 ? minLayerHeights.y : k == 2 ? minLayerHeights.z : minLayerHeights.w;',
    '        float maxH = k == 0 ? maxLayerHeights.x : k == 1 ? maxLayerHeights.y : k == 2 ? maxLayerHeights.z : maxLayerHeights.w;',
    '        float hMid = 0.5 * (minH + maxH);',
    '        float dUp = clamp((hMid - h0) / muUp, 80.0, 55000.0);',
    '        vec3 pUp = ro + rd * dUp;',
    '        WeatherSample wUp = sampleWeather(getGlobeUv(pUp), hMid, mipLevel + 0.85);',
    '        float dK = k == 0 ? wUp.density.x : k == 1 ? wUp.density.y : k == 2 ? wUp.density.z : wUp.density.w;',
    '        if (dK > 0.005) {',
    '          float dsK = k == 0 ? densityScales.x : k == 1 ? densityScales.y : k == 2 ? densityScales.z : densityScales.w;',
    '          vec4 profV = getLayerDensity(vec4(0.5));',
    '          float prK = k == 0 ? profV.x : k == 1 ? profV.y : k == 2 ? profV.z : profV.w;',
    '          float slantLen = min((maxH - minH) / max(muUp, 0.14), (maxH - minH) * 5.0);',
    '          od += dK * dsK * prK * (absorptionCoefficient + scatteringCoefficient) * slantLen * 0.82;',
    '        }',
    '      }',
    '    }',
    '  }',
    '  gLite = 0.0;',
    '  return od;',
    '}',
    'float genusBakePick(const vec4 v, const float lane) {',
    '  return lane < 0.5 ? v.x : lane < 1.5 ? v.y : lane < 2.5 ? v.z : v.w;',
    '}',
    // 굽기 패스의 main: 화소 = (x 텍셀, 높이 조각 × N + y 텍셀), 층(레이어) = 레인(genusBakeLane).
    'void genusBakeMain() {',
    '  float W = genusBakeGeom.y;',
    '  float S = genusBakeGeom.z;',
    '  float ix = floor(gl_FragCoord.x);',
    '  float iy = floor(gl_FragCoord.y);',
    '  float kk = floor(iy / W);',
    '  float yIn = iy - kk * W;',
    '  float lane = genusBakeLane;',
    '  float hf = (kk + 0.5) / S;',
    '  float minH = genusBakePick(minLayerHeights, lane);',
    '  float maxH = genusBakePick(maxLayerHeights, lane);',
    '  float ds = genusBakePick(densityScales, lane);',
    '  float on = genusBakePick(genusOn, lane) * step(0.05, ds * max(maxH - minH, 0.0)) * step(0.5, genusPlanar);',
    '  float od = 0.0;',
    '  if (on > 0.5) {',
    '    float h = minH + hf * (maxH - minH);',
    '    vec2 xy = ((vec2(ix, yIn) + 0.5) / W * 2.0 - 1.0) * genusBakeGeom.x;',
    '    vec3 p0 = genusOrigin + genusEast * xy.x + genusNorth * xy.y;',
    '    vec3 p = normalize(p0) * (bottomRadius + h);',
    '    od = genusBakeFar(p, sunDirection, int(genusBakeGeom.w), int(genusBakeCfg.x), 1.0, 0.5);',
    '  }',
    '  outputColor = vec4(od, 0.0, 0.0, 1.0);',
    '  outputDepthVelocity = vec3(0.0);',
    '  #ifdef SHADOW_LENGTH',
    '  outputShadowLength = 0.0;',
    '  #endif',
    '}',
    // 표본: 가까운 정확 걸음 + (굽기가 있으면) 굽은 값. 굽은 값은 shadowBuffer 샘플러를 빌려 읽음(구름 셰이더 샘플러 16/16).
    'float genusBakedOD(const vec3 p, const WeatherSample weather, const MediaSample media, const float mipLevel, const float jitter) {',
    '  float od = genusBakeNear(p, sunDirection, int(genusBakeGeom.w), int(genusBakeCfg.x), mipLevel, jitter);',
    '  genusEvalUpperLayers(p, sunDirection, mipLevel, gLastUpperSunOd, gLastUpperZenTau);',
    '  if (genusBakeOn < 0.5) return od + gLastUpperSunOd;',
    '  vec4 wt = media.weight;',
    '  float lane = 0.0;',
    '  float wBest = wt.x;',
    '  if (wt.y > wBest) { lane = 1.0; wBest = wt.y; }',
    '  if (wt.z > wBest) { lane = 2.0; wBest = wt.z; }',
    '  if (wt.w > wBest) { lane = 3.0; wBest = wt.w; }',
    '  float hf = genusBakePick(weather.heightFraction, lane);',
    '  float W = genusBakeGeom.y;',
    '  float S = genusBakeGeom.z;',
    '  vec3 dd = p - genusOrigin;',
    '  vec2 uvB = vec2(dot(dd, genusEast), dot(dd, genusNorth)) / (2.0 * genusBakeGeom.x) + 0.5;',
    '  uvB = clamp(uvB, vec2(0.5 / W), vec2(1.0 - 0.5 / W));',
    '  float kf = clamp(hf * S - 0.5, 0.0, S - 1.0);',
    '  float k0 = floor(kf);',
    '  float k1 = min(k0 + 1.0, S - 1.0);',
    '  float tk = kf - k0;',
    '  float r0 = texture(shadowBuffer, vec3(uvB.x, (k0 + uvB.y) / S, lane)).r;',
    '  float r1 = texture(shadowBuffer, vec3(uvB.x, (k1 + uvB.y) / S, lane)).r;',
    '  return max(od + mix(r0, r1, tk), od + gLastUpperSunOd);',
    '}',
  ].join('\n');
  src = src.replace(mc, fns + '\n' + mc);
  // 옛 해 쪽 걸음(genusMarchSun · takram marchOpticalDepth)과 그림자 지도 읽기를 셰이더에서 뺌 — 컴파일 크기 · 레지스터 절약(굽기를 켠 셰이더는 이 길만 씀).
  src = src.replace(genusCall, '');
  src = src.replace(takramCall, '      float opticalDepth = 0.0;');
  src = src.replace(bsmIf, '      if (false) {');
  src = src.replace(sunLine, '      opticalDepth = genusBakedOD(position, weather, media, mipLevel, jitter);\n' + sunLine);
  src = src.replace(mainA, 'void main() {\n  if (genusBakeMode > 0.5) { genusBakeMain(); return; }');
  mat.fragmentShader = src;
  mat.uniforms.genusBakeMode = { value: 0 };
  mat.uniforms.genusBakeOn = { value: 0 };
  mat.uniforms.genusBakeLane = { value: 0 };
  mat.uniforms.genusBakeGeom = { value: new Vector4(SUN_BAKE_HALF_M, SUN_BAKE_N, SUN_BAKE_S, SUN_BAKE_STEPS) };
  mat.uniforms.genusBakeCfg = { value: new Vector4(SUN_BAKE_LOCAL, 0, 0, 0) };
  mat.needsUpdate = true;
}

/**
 * 진단(2026-11-30): 폰 Adreno 840 에서 genusMarchSun 이 해 쪽 두께를 거의 0 으로 돌려줌(맥북에서 걸음 0 과 같은 하얀 구름).
 *  0 지금 판 · 1 루프 상한을 n 으로(`for (i < n)`, break 는 두께 조건만) · 2 전역 gLite 안 씀(가벼운 읽기 끔) ·
 *  3 해 쪽 걸음마다 sampleMedia(모양 · 잔무늬 잡음 전체) 대신 날씨 밀도 × 층 단면만 — 중첩 루프 안에 큰 함수를 다시 펼치지 않음(Adreno 한계 의심).
 */
export type SunMarchVariant = 0 | 1 | 2 | 3 | 4;
export function patchSunMarchLite(mat: PatchableMaterial, variant: SunMarchVariant = 0): void {
  let src = mat.fragmentShader;
  const rep = (a: string, b: string, all = false) => {
    if (!src.includes(a)) throw new Error('sunMarchLite: anchor missing — ' + a.slice(0, 60));
    src = all ? src.split(a).join(b) : src.replace(a, b);
  };
  rep('uniform vec4 coverageFilterWidths;', 'uniform vec4 coverageFilterWidths;\nfloat gLite = 0.0;');
  rep('  float gWispFade0 = 1.0 - smoothstep(3500.0, 15000.0, gFoot0);', '  float gWispFade0 = (1.0 - smoothstep(3500.0, 15000.0, gFoot0)) * (1.0 - gLite);');
  if (src.includes('  if (dot(cellAmp, vec4(1.0)) > 0.0) {')) rep('  if (dot(cellAmp, vec4(1.0)) > 0.0) {', '  if (dot(cellAmp, vec4(1.0)) > 0.0 && gLite < 0.5) {');
  // 해 쪽 추적(gLite)에서는 가장자리 fBm(걸음당 최대 8회 fetch)도 건너뜀 — 보이는 외곽(1차 행진)은 그대로.
  if (src.includes('  if (edgeRough > 0.0 && dot(localWeather, vec4(1.0)) > 0.0) {')) rep('  if (edgeRough > 0.0 && dot(localWeather, vec4(1.0)) > 0.0) {', '  if (edgeRough > 0.0 && gLite < 0.5 && dot(localWeather, vec4(1.0)) > 0.0) {');
  if (src.includes('float genusMarchSun(')) {
    if (variant === 1) rep('  for (int i = 0; i < 64; ++i) {\n    if (i >= n) break;', `  gLite = 1.0;\n  for (int i = 0; i < n; ++i) {\n    if (od > ${SUN_MARCH_EARLY_TAU.toFixed(1)}) break;`);
    else if (variant === 2) rep('  for (int i = 0; i < 64; ++i) {\n    if (i >= n) break;', `  for (int i = 0; i < 64; ++i) {\n    if (i >= n || od > ${SUN_MARCH_EARLY_TAU.toFixed(1)}) break;`);
    else rep('  for (int i = 0; i < 64; ++i) {\n    if (i >= n) break;', `  gLite = 1.0;\n  for (int i = 0; i < 64; ++i) {\n    if (i >= n || od > ${SUN_MARCH_EARLY_TAU.toFixed(1)}) break;`);
    if (variant === 3) rep('    MediaSample m = sampleMedia(w, p, uv, mipLevel, jitter);\n    od += m.extinction * stepSize;',
      '    vec4 gDl = saturate(w.density * densityScales * getLayerDensity(w.heightFraction));\n    od += (gDl.x + gDl.y + gDl.z + gDl.w) * (absorptionCoefficient + scatteringCoefficient) * stepSize;');
    // 4: 기하급수 걸음(pow) 대신 고른 걸음 dTop / n.
    if (variant === 4) { rep('  float s = max(1.6, pow(', '  float s = 1.0; float gUnusedS = max(1.6, pow('); rep('  float step0 = dTop * (s - 1.0) / (pow(s, float(n)) - 1.0);', '  float step0 = dTop / float(max(n, 1));'); }
    if (variant !== 2) rep('  return od;\n}\nvec4 marchClouds(', '  gLite = 0.0;\n  return od;\n}\nvec4 marchClouds(');
  }
  mat.fragmentShader = src;
  mat.needsUpdate = true;
}

