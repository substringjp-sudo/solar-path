/**
 * groundBounce.ts — 구름 아랫면을 비추는 땅의 반사율을 그 구름 아래 땅의 실제 값으로. 앱 · 웹 · WebGPU 가 같은 표를 읽음.
 * 땅 = 위성 지도(groundAlbedo.ts: 땅 종류 · 계절) + 자리마다의 적설(관측점 · 둘레 16곳 예보) + 물(해 고도에 따라 달라지는 수면 반사).
 */
import { computeSeasonalSnowState } from '../terrain/seasonalSnow';
import { GROUND_SPOTS, groundSpotsAt } from '../../utils/terrain/groundAlbedo';
import type { CloudData } from '../../utils/weather/weatherTypes';

/** 지도를 못 읽었을 때의 값 = 대기 표(atmosphereParameters.groundAlbedo)가 쓰는 세계 평균 */
const FALLBACK = 0.1;
/** 구름에 가린 하늘빛에 대한 수면 반사율 */
const WATER_DIFFUSE = 0.06;

export interface GroundInput {
  lat: number; lon: number; dateMs: number;
  /** 눈 덮인 비율: 관측점, 그리고 둘레 16곳(방위 × 50 · 140 km) */
  snow: number[];
}

export function groundInputOf(a: { lat: number; lon: number; heightM: number; date: Date }, obs: CloudData | null | undefined, metar?: { snowing?: boolean; wx?: string | null } | null): GroundInput {
  const here = computeSeasonalSnowState({ date: a.date, latitude: a.lat, longitude: a.lon, obsElevM: a.heightM, obs, metar }).snowCover;
  const snow = new Array<number>(17).fill(here);
  for (const p of obs?.regionalAir ?? []) {
    // 적설 자료가 없는 지점은 관측점 값
    if (!(p.index >= 0 && p.index < 16) || !Number.isFinite(p.v.snowDepthCm)) continue;
    snow[p.index + 1] = computeSeasonalSnowState({ date: a.date, latitude: p.lat, longitude: p.lon, obsElevM: p.elevationM, obs: { t2mC: p.v.t2mC, precipitation: p.v.precipitation, snowDepthCm: p.v.snowDepthCm } }).snowCover;
  }
  return { lat: a.lat, lon: a.lon, dateMs: a.date.getTime(), snow };
}

/** 직사광에 대한 수면 반사율(Briegleb 외 1986): 해가 낮을수록 커짐 */
const waterBeam = (mu: number) => 0.026 / (Math.pow(mu, 1.7) + 0.065) + 0.15 * (mu - 0.1) * (mu - 0.5) * (mu - 1);

export interface GroundBounce {
  /** 관측점 아래 땅 */
  a0: number;
  /** 방위 k 마다 6 · 20 · 50 · 140 km 의 값(32칸) */
  q: number[];
}
export const newGroundBounce = (): GroundBounce => ({ a0: FALLBACK, q: new Array<number>(32).fill(FALLBACK) });

/** shade = 관측점의 구름 그늘, region = 둘레 16곳의 그늘(airRegionOf 의 q). out 에 씁니다. */
export function groundBounceOf(g: GroundInput | null | undefined, sunAltRad: number, shade: number, region: readonly number[] | null | undefined, out: GroundBounce): GroundBounce {
  const m = g ? groundSpotsAt(g.lat, g.lon) : null;
  if (!g || !m) { out.a0 = FALLBACK; out.q.fill(FALLBACK); return out; }
  const beam = waterBeam(Math.max(0.02, Math.sin(sunAltRad)));
  const yearW = 0.5 - 0.5 * Math.cos((2 * Math.PI * (g.dateMs - Date.UTC(new Date(g.dateMs).getUTCFullYear(), 0, 15))) / (365.25 * 86_400_000));
  for (let s = 0; s < GROUND_SPOTS; s++) {
    const k = (s - 1) >> 2, i = (s - 1) % 4, far = s > 0 && i > 1;
    const cloud = far && region ? region[4 * k + i - 2] : shade, snow = g.snow[far ? 1 + 2 * k + i - 2 : 0];
    const bare = m.jan[s] + (m.jul[s] - m.jan[s]) * yearW, land = bare + (Math.max(m.snow[s], bare) - bare) * snow;
    const water = WATER_DIFFUSE + (beam - WATER_DIFFUSE) * (1 - cloud);
    const v = Math.min(0.95, land + (water - land) * m.water[s]);
    if (s) out.q[s - 1] = v; else out.a0 = v;
  }
  return out;
}
