/**
 * weatherSummary.ts — 관측점 예보 한 칸(시간 보간값)을 사람 말 한 단어(맑음·흐림·비·눈·안개)와
 * 미세먼지 등급으로 줄입니다. 받지 못한 값은 지어내지 않고 null.
 */
export type WeatherKind = 'clear' | 'partly' | 'cloudy' | 'rain' | 'snow' | 'fog';
export type DustGrade = 'good' | 'normal' | 'bad' | 'veryBad';

export interface WeatherObs {
  low?: number; mid?: number; high?: number; total?: number;
  precipitation?: number; t2mC?: number; visibility?: number; humidity?: number;
  pm25?: number; pm10?: number;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function weatherKind(o: WeatherObs | null | undefined): WeatherKind | null {
  if (!o) return null;
  const cover = fin(o.total) ? o.total : Math.max(o.low ?? 0, o.mid ?? 0, o.high ?? 0);
  const hasCover = fin(o.total) || fin(o.low) || fin(o.mid) || fin(o.high);
  const precip = fin(o.precipitation) ? o.precipitation : 0;
  if (precip >= 0.1) return fin(o.t2mC) && o.t2mC <= 0.5 ? 'snow' : 'rain';
  if (fin(o.visibility) && o.visibility < 1000) return 'fog';
  if (!hasCover) return null;
  return cover >= 70 ? 'cloudy' : cover >= 30 ? 'partly' : 'clear';
}

/** 단일 미세먼지 항목 등급 판정 (PM2.5: 15/35/75, PM10: 30/80/150 µg/m³). */
export function dustGradeOf(value: number | undefined, cuts: [number, number, number]): DustGrade | null {
  if (!fin(value)) return null;
  const idx = value <= cuts[0] ? 0 : value <= cuts[1] ? 1 : value <= cuts[2] ? 2 : 3;
  return (['good', 'normal', 'bad', 'veryBad'] as const)[idx];
}

/** 한국 환경부 기준(PM2.5 15/35/75 · PM10 30/80/150 µg/m³)의 더 나쁜 쪽. */
export function dustGrade(pm25?: number, pm10?: number): DustGrade | null {
  const g = (v: number | undefined, c: [number, number, number]): number =>
    !fin(v) ? -1 : v <= c[0] ? 0 : v <= c[1] ? 1 : v <= c[2] ? 2 : 3;
  const w = Math.max(g(pm25, [15, 35, 75]), g(pm10, [30, 80, 150]));
  return w < 0 ? null : (['good', 'normal', 'bad', 'veryBad'] as const)[w];
}

/** 상단 헤더용 짧은 기온·습도 문자열 (예: "4° 62%"). 값이 없으면 null. */
export function formatTempHumidity(obs: WeatherObs | null | undefined): string | null {
  const tC = fin(obs?.t2mC) ? `${Math.round(obs.t2mC)}°` : null;
  const hum = fin(obs?.humidity) ? `${Math.round(obs.humidity)}%` : null;
  if (tC && hum) return `${tC} ${hum}`;
  return tC ?? hum;
}
