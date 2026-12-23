/**
 * 연무 · 안개의 지역 분포 — 16곳(8방위 × 2고리) 값을 균일변수로 넘겨 시선마다 그 방향 · 그 거리의 평균을 닫힌 식으로 구합니다(텍스처 없음, Android 16개 한도).
 * 고리 사이는 직선, 방위 사이는 부드럽게, 바깥 고리 너머는 그대로 둡니다. 연직 모양은 관측점 것을 같이 씁니다.
 */
import type { CloudData } from '../../utils/weather/weatherTypes';
import type { MetarObs } from '../../utils/weather/metar';
import { REGION_RINGS_KM, regionalObsOf } from '../../utils/weather/regionalAir';
import type { HazeInput } from './volumetricSceneCore';
import { hazeFromObs } from './liveSceneHaze';

/** q: 방위마다 (연무 50 km, 140 km, 안개 50 km, 140 km). 연무는 관측점 AOD 에 대한 배율, 안개는 fogRefKm 에 대한 배율. fogC = 관측점 안개 배율. */
export interface HazeRegion { q: number[]; fogRefKm: number; fogTopKm: number; fogDepthKm: number; fogC: number }
const AOD_FLOOR = 0.01, Q_MAX = 30;

/** 관측점 연무(haze)에 지역 분포를 붙입니다. 지점이 8곳보다 적으면 그대로. fade = 습한 막이 연무를 대신하는 만큼 줄인 비율. */
export function withHazeRegion(haze: HazeInput | undefined, obs: CloudData, groundM: number, sceneMs: number, metars: readonly MetarObs[] | undefined, fade = 1): HazeInput | undefined {
  const pts = obs.regionalAir;
  if (!pts || pts.length < 8) return haze;
  const near = pts.filter(p => p.index % 2 === 0);
  const aod = new Array<number>(16).fill(NaN), ext = new Array<number>(16).fill(NaN);
  let tw = 0, top = 0, dep = 0;
  for (const p of pts) {
    const h = hazeFromObs(regionalObsOf(p, obs, metars, sceneMs), 0, p.elevationM);
    aod[p.index] = (h?.aod ?? 0) * fade; const e = h?.fogExtKm ?? 0; ext[p.index] = e;
    if (e > 0) { tw += e; top += e * (h?.fogTopKm ?? 0); dep += e * (h?.fogDepthKm ?? 0); }
  }
  // 빠진 지점은 같은 방위 다른 고리 → 관측점 값.
  const c = Math.max(AOD_FLOOR, haze?.aod ?? 0), fogObs = haze?.fogExtKm ?? 0;
  for (let i = 0; i < 16; i++) { if (Number.isNaN(aod[i])) { const j = i ^ 1; aod[i] = Number.isNaN(aod[j]) ? c : aod[j]; ext[i] = Number.isNaN(ext[j]) ? fogObs : ext[j]; } }
  const fogRefKm = Math.max(fogObs, ...ext);
  if (!haze && !(fogRefKm > 0) && !aod.some(v => v > 2 * AOD_FLOOR)) return undefined;
  const q: number[] = [];
  for (let k = 0; k < 8; k++) q.push(Math.min(Q_MAX, aod[2 * k] / c), Math.min(Q_MAX, aod[2 * k + 1] / c), fogRefKm > 0 ? ext[2 * k] / fogRefKm : 0, fogRefKm > 0 ? ext[2 * k + 1] / fogRefKm : 0);
  // 연무 기둥이 서는 땅: 산꼭대기에서는 둘레 땅(50 km 고리 평균)이 더 낮음 — 먼지는 그 땅부터 쌓임.
  const around = near.reduce((s, p) => s + p.elevationM, 0) / Math.max(1, near.length);
  const groundKm = Math.min(groundM, Math.max(around, 0)) / 1000;
  const base: HazeInput = haze ?? { aod: 0, alpha: 1.2, g: 0.68, omega: 0.95 };
  return {
    ...base, aod: c, groundKm,
    region: { q, fogRefKm, fogC: fogRefKm > 0 ? fogObs / fogRefKm : 0, fogTopKm: haze?.fogTopKm ?? (tw > 0 ? top / tw : 0), fogDepthKm: haze?.fogDepthKm ?? (tw > 0 ? dep / tw : 0) },
  };
}

const [R1, R2] = REGION_RINGS_KM.map(r => r.toFixed(1));
/** hazeR0 = (켜짐, 관측점 안개 배율). en = 시선의 (동, 북) 성분(길이 = 수평 비율), d0~d1 = 층 안 구간(km). 돌려주는 값 (연무 배율, 안개 배율). */
export const HAZE_REGION_GLSL = `
uniform vec4 hazeR[8];
uniform vec2 hazeR0;
vec2 volRegInt(vec4 q, float r) {
  vec2 c = vec2(1.0, hazeR0.y);
  float a = min(r, ${R1}), b = clamp(r - ${R1}, 0.0, ${R2} - ${R1});
  return c * a + (q.xz - c) * (a * a / (2.0 * ${R1})) + q.xz * b + (q.yw - q.xz) * (b * b / (2.0 * (${R2} - ${R1}))) + q.yw * max(r - ${R2}, 0.0);
}
vec2 volRegMean(vec2 en, float d0, float d1) {
  if (hazeR0.x < 0.5) return vec2(1.0, hazeR0.y);
  float L = length(en), az = (L > 1e-4 ? atan(en.x, en.y) : 0.0) * 1.2732395 + 8.0;
  int i = int(floor(az)); float f = smoothstep(0.0, 1.0, az - floor(az));
  vec4 q = mix(hazeR[i % 8], hazeR[(i + 1) % 8], f);
  float r0 = d0 * L, r1 = max(d1 * L, r0 + 0.05);
  return (volRegInt(q, r1) - volRegInt(q, r0)) / (r1 - r0);
}
vec2 volRegEN(vec3 v) { return vec2(dot(v, cityEast), dot(v, cityNorth)); }
/** 시선이 땅 붙은 층(꼭대기 zT) 안에 있는 구간. */
vec2 volRegSpan(float zE, float s, float d, float zT, float up) {
  float q = max(abs(s), 0.005);
  vec2 dn = vec2(clamp(max(zE - zT, 0.0) / q, 0.0, min(0.8 * d, 250.0)), min(d, max(100.0, q * 6360.0)));
  return mix(dn, vec2(0.0, min(d, up / max(s, 0.02))), smoothstep(-0.02, 0.02, s));
}
`;
