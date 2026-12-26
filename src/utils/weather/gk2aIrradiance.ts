/**
 * gk2aIrradiance.ts — 천리안 2A 가 본 햇빛(기상청 API허브). 히마와리 일사가 비었을 때 한국에서만 대신 씀(satelliteIrradiance.ts).
 *
 * 인증키 때문에 앱이 직접 묻지 않고 중계 서버 `/api/gk2a`(functions/gk2a.js)에 물음. 서버가 주는 것은 낮 10분 간격 전천일사(W/m²).
 * 여기서 앱이 쓰는 모양(직전 한 시간 평균 전천 · 직달)으로 바꿈.
 */
import { sunPosition } from '../astronomy/solarPosition';
import { clearSkyGHI, clearSkyGHIMean } from './satelliteBias';
import { buildGk2aUrl } from '../../config/endpoints';

const KST_MS = 9 * 3600_000;

/** 기상청 지점 조회가 되는 범위 */
export const inGk2aBox = (lat: number, lon: number): boolean => lat >= 33 && lat <= 43 && lon >= 124 && lon <= 132;

/** 그 시각에 끝나는 한 시간의 sin(해 고도) 평균 */
export function sunHeightMean(endMs: number, lat: number, lon: number): number {
  let s = 0;
  for (let i = 0; i < 12; i++) s += Math.max(0, Math.sin(sunPosition(new Date(endMs - (i + 0.5) * 300_000), lat, lon).altitude)) / 12;
  return s;
}

/**
 * 전천일사 → 직달일사. 산란 몫 = 1/(1+e^x), x 는 맑음 지수 kt 와 해 높이 mu 의 식.
 * 계수: 히마와리 값(Open-Meteo 가 Razo · Müller · Witwer 로 나눈 직달)에 맞춤 — 한국 4곳 2026-06-01~11-18 낮 7,779시각,
 * 한 곳씩 빼고 맞춰 검증한 RMSE 23~30 W/m²(Erbs 식은 62). 그래서 두 위성을 오가도 구름 두께가 튀지 않음.
 */
export function directFromGlobal(ghi: number, mu: number, dateMs: number): number {
  if (!(ghi > 0) || !(mu > 0.02)) return 0;
  const doy = (dateMs - Date.UTC(new Date(dateMs).getUTCFullYear(), 0, 1)) / 86_400_000;
  const e0 = 1361 * (1 + 0.0334 * Math.cos((2 * Math.PI * (doy - 3)) / 365.25));
  const kt = Math.min(1, ghi / (e0 * mu));
  const x = -3.458 + 7.582 * kt - 0.706 * mu - 2.712 * kt * kt + 1.6 * kt * mu;
  return Math.min(e0, (ghi * (1 - 1 / (1 + Math.exp(x)))) / mu);
}

export interface Gk2aHourly { time: string[]; ghi: (number | null)[]; dni: (number | null)[] }

/** 하루(한국 날짜)의 10분 값 → 정시마다 직전 한 시간 평균. 반 넘게 비었거나 해가 낮으면 null. */
export function hourlyFromGk2a(points: readonly (readonly [number, number | null])[], dateStr: string, lat: number, lon: number): Gk2aHourly {
  const day = Date.parse(`${dateStr}T00:00:00Z`) - KST_MS, out: Gk2aHourly = { time: [], ghi: [], dni: [] };
  const at = new Map(points);
  const cosZ = (ms: number) => Math.sin(sunPosition(new Date(ms), lat, lon).altitude);
  for (let h = 0; h < 24; h++) {
    const end = day + h * 3600_000, mu = sunHeightMean(end, lat, lon);
    let n = 0, sum = 0, clear = 0;
    if (mu > 0.05) for (let ms = end - 50 * 60_000; ms <= end; ms += 600_000) {
      const v = at.get(ms);
      if (v == null) continue;
      n++; sum += v; clear += clearSkyGHI(cosZ(ms));
    }
    // 빠진 칸이 있어도 해 높이 차이가 섞이지 않게 맑은 하늘에 대한 비율로 평균
    const g = n >= 3 && clear > 0 ? (sum / clear) * clearSkyGHIMean(end, cosZ) : null;
    out.time.push(`${dateStr}T${String(h).padStart(2, '0')}:00`);
    out.ghi.push(g);
    out.dni.push(g == null ? null : directFromGlobal(g, mu, end));
  }
  return out;
}

/** 관측점의 하루 천리안 일사. 범위 밖 · 실패 · 자료 없음이면 null */
export async function fetchGk2aHourly(lat: number, lon: number, dateStr: string, get: (url: string) => Promise<Response>): Promise<Gk2aHourly | null> {
  if (!inGk2aBox(lat, lon) || dateStr < '2019-07-25') return null;
  try {
    const r = await get(buildGk2aUrl(lat, lon, dateStr));
    if (!r.ok) return null;
    const points = (await r.json())?.points;
    if (!Array.isArray(points)) return null;
    const out = hourlyFromGk2a(points, dateStr, lat, lon);
    return out.ghi.some((v) => v != null) ? out : null;
  } catch {
    return null;
  }
}
