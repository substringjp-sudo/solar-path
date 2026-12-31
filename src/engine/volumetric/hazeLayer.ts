/**
 * 연무(미세먼지) 연직 분포 — 혼합층 안에 고르게 섞인 몫 + 그 위로 옅어지는 지수 몫(잔류층 · 자유대기).
 *
 * 두 몫의 비율은 자료 셋이 정합니다(`aerosolOpticsFromObs().mix`): 땅 농도(PM → 지표 소광), 기둥 총량(CAMS AOD), 혼합층 높이(예보).
 * A(z) = 높이 z 위로 남은 기둥의 비율(땅에서 1). 시선 · 햇빛의 광학두께가 모두 A 의 차로 닫힌 식이라 표본 · 텍스처가 없습니다.
 */
import type { HazeInput } from './hazeTypes';
import { OPTICS_RATIOS } from './opticsRatios';
import { HAZE_SCALE_HEIGHT_KM } from '../../utils/weather/sunVisibility';

const H = OPTICS_RATIOS.haze;

export interface HazeLayerParams {
  /** 혼합층 몫 ÷ 층 두께(km⁻¹) · 꼭대기(해발 km) · 꼭대기 번짐(km) · 위쪽 지수 높이(km) */
  l: [number, number, number, number];
  /** 지수 몫 · 땅 높이(해발 km) · 지표 소광 × 1.5 km(기둥 AOD 와 같은 눈금) */
  g: [number, number, number];
}
const softplus = (x: number) => Math.max(x, 0) + Math.log(1 + Math.exp(-Math.abs(x)));

export function hazeLayerParams(h: HazeInput | undefined, fallbackGroundKm = 0): HazeLayerParams {
  const zG = h?.groundKm ?? fallbackGroundKm, H2 = h?.upperHKm ?? HAZE_SCALE_HEIGHT_KM, aod = h?.aod ?? 0;
  const f = aod > 0 && h?.mixKm ? Math.max(0, Math.min(1, (h.mixTau ?? 0) / aod)) : 0;
  const top = zG + (h?.mixKm ?? 1), soft = Math.max(0.03, H.layerSoftFrac * (h?.mixKm ?? 1));
  const per = f / (soft * softplus((top - zG) / soft));
  const surf = per / (1 + Math.exp((zG - top) / soft)) + (1 - f) / H2;
  return { l: [per, top, soft, H2], g: [1 - f, zG, aod * surf * HAZE_SCALE_HEIGHT_KM] };
}
/** 높이 z(해발 km) 위로 남은 기둥 비율. */
export const hazeColumnAbove = (p: HazeLayerParams, z: number) =>
  p.l[0] * p.l[2] * softplus((p.l[1] - z) / p.l[2]) + p.g[0] * Math.exp(-(z - p.g[1]) / p.l[3]);
/** 땅에서 눈까지의 평균 소광(km⁻¹) — 등불 · 건물 안개용. 눈이 땅 가까이면 지표 소광. */
export function hazeMeanExtKm(p: HazeLayerParams, aod: number, eyeAglKm: number): number {
  const surf = p.g[2] / HAZE_SCALE_HEIGHT_KM;
  return eyeAglKm < 0.02 ? surf : Math.min(surf, (aod * (hazeColumnAbove(p, p.g[1]) - hazeColumnAbove(p, p.g[1] + eyeAglKm))) / eyeAglKm);
}

/** 공용: 남은 기둥 A(z) · 밀도 · 시선 대기질량. hazeL = l, hazeG = g. */
const COLUMN_GLSL = (L: string, G: string, fn: string) => `
uniform highp vec4 ${L};
uniform highp vec4 ${G};
highp float ${fn}Mix(highp float z) { highp float x = (${L}.y - z) / ${L}.z; return ${L}.x * ${L}.z * (max(x, 0.0) + log(1.0 + exp(-abs(x)))); }
`;
/** 해 쪽 경로: 지수 몫은 옛 두 높이(72 % · 28 %) Chapman 식을 땅 기준 · H2 비율로, 혼합층 몫은 남은 기둥 × Chapman. */
const SUN_GLSL = (G: string, L: string, fn: string, sun: string) => `
vec3 ${sun}(float hKm, float sinA, vec2 hp) {
  if (hp.x <= 0.005) return vec3(1.0);
  highp float h = max(0.0, hKm), hk = 1.5 / ${L}.w;
  highp float hr = max(0.0, h - ${G}.y) * hk;
  float sa = abs(sinA);
  float ch1 = 1.0 / (sa + 0.0114 * exp(-2440.0 * sa * sa));
  float ch2 = 1.0 / (sa + 0.0165 * exp(-1145.0 * sa * sa));
  float m1 = exp(-hr / 1.5) * ch1, m2 = exp(-hr / 3.2) * ch2, m3 = ${fn}Mix(max(h, ${G}.y)) * ch1;
  float discVis = smoothstep(-0.00463, 0.00463, asin(clamp(sinA, -1.0, 1.0)) + sqrt(2.0 * h / 7320.0));
  if (discVis <= 0.0) return vec3(0.0);
  if (sinA < 0.0) {
    highp float hMin = max(h - 0.5 * 7320.0 * sinA * sinA, 0.02);
    highp float hs = max(hMin - ${G}.y, 0.0) * hk;
    m1 = max(0.0, 2.0 * exp(-hs / 1.5) * 87.7 - m1);
    m2 = max(0.0, 2.0 * exp(-hs / 3.2) * 60.6 - m2);
    m3 = max(0.0, 2.0 * ${fn}Mix(max(hMin, ${G}.y)) * 87.7 - m3);
  }
  vec3 tau0 = hp.x * pow(vec3(640.0, 550.0, 460.0) / 550.0, vec3(-hp.y));
  return exp(-min(tau0 * (${G}.x * (0.72 * m1 + 0.28 * m2) + m3), vec3(40.0))) * discVis;
}
`;

/** 하늘 합성 · 지표 패스 공용. volHazePath = (이 시선이 지나는 대기질량, 끝점 위로 남은 기둥).
 * 오르는 시선: (A눈 − A끝) × 완화 대기질량(지평선에서 22). 내려가는 시선: 평균 밀도 × 거리(지평선 감쇠 κ · 포화 50 은 오르는 쪽과 같은 눈금).
 * 지형 자료 밖에서 땅(해수면)에 닿는 시선은 거기까지, 안 닿고 스치는 시선은 최저점까지의 두 배. 두 식은 |sin| 0.02 안에서 이어 붙임. */
export const HAZE_LAYER_GLSL = `${COLUMN_GLSL('hazeL', 'hazeG', 'volHaze')}
float volHazeA(float z) { return volHazeMix(z) + hazeG.x * exp(-(z - hazeG.y) / hazeL.w); }
float volHazeN(float z) { return hazeL.x / (1.0 + exp(clamp((z - hazeL.y) / hazeL.z, -40.0, 40.0))) + hazeG.x / hazeL.w * exp(-(z - hazeG.y) / hazeL.w); }
vec2 volHazePath(float zE, float s, float d, float k) {
  float a0 = volHazeA(zE), sp = max(s, 0.0), w = smoothstep(-0.02, 0.02, s);
  float aU = volHazeA(zE + min(d * k, 1e4) * max(s, 0.02));
  vec2 up = vec2((a0 - aU) / (sp + 0.045 * exp(-18.0 * sp)), aU);
  if (w >= 1.0) return up;
  float q = abs(s), dT = max(-s, 1e-4) * 6360.0, disc = s * s - max(zE - min(hazeG.y, 0.0), 0.0) / 3180.0;
  bool hit = s < 0.0 && disc > 0.0;
  float d1 = min(d, hit ? (q - sqrt(disc)) * 6360.0 : dT);
  float dz = s * d1 + d1 * d1 / 12720.0, aD = volHazeA(zE + dz);
  float X = (abs(dz) < 0.002 ? volHazeN(zE) : (a0 - aD) / dz) * d1 * (hit ? 1.0 : 1.0 + clamp((d - dT) / dT, 0.0, 1.0));
  vec2 dn = vec2(max(q, 0.02) / (q + 0.045 * exp(-18.0 * q)) * 50.0 * (1.0 - exp(-X * k / 50.0)), aD);
  return mix(dn, up, w);
}
`;
export const VOL_SUN_HAZE_GLSL = SUN_GLSL('hazeG', 'hazeL', 'volHaze', 'volSunHazeT');
export const CLOUD_SUN_HAZE_GLSL = `${COLUMN_GLSL('uHazeL', 'uHazeG', 'cloudHaze')}${SUN_GLSL('uHazeG', 'uHazeL', 'cloudHaze', 'cloudSunHazeT')}`;

/** 연무 한 번 산란 + 확산광. path = volHazePath, a0 = 눈 위로 남은 기둥(volHazeA(눈높이)).
 * 해 쪽 광학두께가 시선 광학두께에 대해 곧은 선이라 두고 적분(지수층에서는 정확). */
export const HAZE_EVAL_GLSL = `
void volEvalHaze(vec3 dir, vec3 upDir, vec3 sunDir, vec3 sunE, vec3 skyE, vec2 path, float a0, float dirScatterScale, out vec3 outT, out vec3 outL) {
  float rawSinV = max(dot(dir, upDir), 0.0);
  float cosS = dot(dir, sunDir);
  float thickW = smoothstep(0.08, 0.75, hazeP.x);
  float g = mix(min(0.86, hazeP.z + 0.14), min(0.78, hazeP.z + 0.06), thickW);
  float phBody = (1.0 - g * g) / (12.5663706 * pow(max(1.0 + g * g - 2.0 * g * cosS, 1e-3), 1.5));
  float gFwd = min(0.965, g + 0.22);
  float phFwd = (1.0 - gFwd * gFwd) / (12.5663706 * pow(max(1.0 + gFwd * gFwd - 2.0 * gFwd * cosS, 1e-3), 1.5));
  float shade = clamp(max(cloudAirShade, farAirShade), 0.0, 1.0);
  float hHazeIso = smoothstep(0.42, 0.85, shade) * smoothstep(0.14, 0.42, hazeP.x) * 0.85;
  float hOvercastIso = clamp(max(smoothstep(0.55, 0.95, shade) * smoothstep(0.65, 0.25, cloudSkyT), hHazeIso), 0.0, 1.0);
  float fwdMix = mix(0.32, 0.16, thickW) * (1.0 - hOvercastIso);
  float isoMix = mix(mix(0.02, 0.16, thickW), 1.0, hOvercastIso);
  float dirScale = clamp(dirScatterScale, 0.0, 1.0);
  float phDir = mix((1.0 - fwdMix) * phBody + fwdMix * phFwd, 0.0795775, isoMix);
  float ph = mix(min(0.0795775, phDir), phDir, dirScale);
  float alphaEff = min(hazeP.y * ${H.alphaScale.toFixed(2)}, ${H.alphaMax.toFixed(2)});
  vec3 tau0 = hazeP.x * pow(vec3(640.0, 550.0, 460.0) / 550.0, vec3(-alphaEff));
  float rawSinS = max(dot(sunDir, upDir), 0.0);
  float mSun = 1.0 / (rawSinS + 0.055 * exp(-16.0 * rawSinS));
  vec3 tauSun = tau0 * ((1.0 - ${H.deltaEddingtonK.toFixed(2)} * hazeP.w * g * g) * mSun);
  vec3 tauV = tau0 * path.x, s0 = tauSun * a0, x = tauV + tauSun * (path.y - a0);
  vec3 safeX = mix(x, vec3(1e-4), step(abs(x), vec3(1e-4)));
  vec3 direct = tauV * mix((exp(-s0) - exp(-s0 - x)) / safeX, exp(-s0 - 0.5 * x), step(abs(x), vec3(1e-4)));
  outT = exp(-tauV);
  float msBoost = mix(${H.msBoostLo.toFixed(2)}, ${H.msBoostHi.toFixed(2)}, 1.0 - exp(-hazeP.x * 2.2));
  float glowAz = pow(max(0.0, cosS), 3.0);
  float glowW = glowAz * dirScale * (1.0 - shade) * hdKeep(3.0);
  float shadeMs = mix(${H.msBoostShade.toFixed(3)}, ${H.msBoostShadeHi.toFixed(3)}, thickW);
  vec3 skyL = skyE * (mix(msBoost, shadeMs, shade) + exp(-rawSinV / 0.18) * 0.08 * glowW) + sunE * exp(-s0) * (exp(-rawSinV / 0.095) * 0.016 * glowW);
  outL = hazeP.w * (sunE * ph * direct + skyL * (vec3(1.0) - outT));
}
`;
