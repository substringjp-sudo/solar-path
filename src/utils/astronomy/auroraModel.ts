/**
 * auroraModel.ts — 오로라가 "언제 · 얼마나" 생기는지의 근거(2026-12-02).
 *
 * 오로라는 태양풍이 지구 자기장에 에너지를 넣을 때(특히 행성간 자기장 Bz 가 남쪽일 때) 입자가 극지방 위 대기로 쏟아지며 생김.
 * 그 세기를 한 숫자로 줄인 것이 **Kp 지수(0~9, 3 시간마다)**. 오로라 타원의 위치 · 폭 · 밝기를 Kp 로 정하는 것이 표준 방식.
 *  - 위치: 지자기 위도 ~65–70° 의 고리(타원). Kp 가 오르면 적도 쪽으로 내려옴(Kp 5 ≈ 60°, Kp 8–9 ≈ 50° 이하).
 *  - 자기 지방시(MLT): 한밤(MLT 0) 쪽이 낮은 위도 · 가장 밝음, 한낮 쪽은 높은 위도 · 약함(어차피 햇빛에 묻힘).
 *  - 어둠: 땅에서 보이려면 해가 −12° 이하(우주에서는 낮 쪽 구름 · 땅 빛에 묻히지 않는 밤 쪽에서만).
 *  - 계절: 춘 · 추분 무렵에 활동이 큼(Russell–McPherron 효과 — 자기장 기울기가 행성간 자기장과 잘 맞음). 지구 자료 평균 Kp 는 분점 ~2.1, 지점 ~1.5.
 *  - 색: 고도 · 입자 에너지 · 햇빛이 정함(오로라 셰이더 주석 참고) — 초록 557.7 nm(산소, 100–150 km, 기본) · 빨강 630 nm(산소, 200 km 위 · 낮은 에너지,
 *    폭풍 때 넓게) · 분홍 아랫단(질소, 100 km 아래 · 높은 에너지 = 강한 폭풍) · 청보라(질소 이온, 햇빛 받는 높은 대기 = 박명 때).
 * 자료: NOAA SWPC `noaa-planetary-k-index-forecast.json`(최근 7 일 관측 + 앞 ~3 일 예측, 3 시간 간격, 공개). 그 범위 밖 날짜는 계절 평균(조용한 기본 타원).
 */
export type KpSource = 'observed' | 'estimated' | 'predicted' | 'climatology';
export interface KpInfo { kp: number; source: KpSource }

import { readJsonDiskCache, writeJsonDiskCache } from '../cache/jsonDiskCache';

const URL = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json';
const TTL_MS = 30 * 60_000;

/** 계절 평균 Kp — 분점(3 · 9 월) 2.1, 지점 1.5. 자료가 없는 날짜의 조용한 기본값. */
export function climatologicalKp(date: Date): number {
  const doy = (Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(date.getUTCFullYear(), 0, 0)) / 864e5;
  const phase = (2 * Math.PI * (doy - 80)) / 182.6;   // 춘분(~3/21 = 80 일)에서 0, 반년 주기
  return 1.8 + 0.3 * Math.cos(phase);
}

interface Row { t: number; kp: number; source: KpSource }
let cache: { at: number; rows: Row[] } | null = null;
let inflight: Promise<Row[]> | null = null;

export function parseKpForecast(json: unknown): Row[] {
  if (!Array.isArray(json)) return [];
  const rows: Row[] = [];
  for (const r of json as Array<Record<string, unknown>>) {
    if (!r || typeof r !== 'object') continue;
    const t = Date.parse(String(r.time_tag ?? '') + 'Z');
    const kp = Number(r.kp ?? r.Kp);
    if (!Number.isFinite(t) || !Number.isFinite(kp)) continue;
    const o = String(r.observed ?? 'observed');
    rows.push({ t, kp, source: o === 'predicted' ? 'predicted' : o === 'estimated' ? 'estimated' : 'observed' });
  }
  return rows.sort((a, b) => a.t - b.t);
}

async function loadRows(): Promise<Row[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.rows;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const diskRows = await readJsonDiskCache<Row[]>('aurora_kp_v1');
      if (diskRows && diskRows.length > 0) {
        cache = { at: Date.now(), rows: diskRows };
        return diskRows;
      }
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const to = setTimeout(() => ctl?.abort(), 8000);
      const res = await fetch(URL, ctl ? { signal: ctl.signal } : undefined);
      clearTimeout(to);
      const rows = parseKpForecast(await res.json());
      if (rows.length) {
        cache = { at: Date.now(), rows };
        writeJsonDiskCache('aurora_kp_v1', rows, TTL_MS);
      }
      return rows;
    } catch {
      return cache?.rows ?? [];
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** 자료가 덮는 구간이면 그 3 시간 칸의 Kp(선형 보간), 아니면 계절 평균. */
export function kpFromRows(rows: readonly Row[], date: Date): KpInfo {
  const t = date.getTime();
  if (rows.length >= 2 && t >= rows[0].t && t <= rows[rows.length - 1].t + 3 * 3600_000) {
    let i = rows.findIndex((r) => r.t > t);
    if (i < 0) i = rows.length - 1;
    const a = rows[Math.max(0, i - 1)], b = rows[i];
    const w = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
    return { kp: a.kp + (b.kp - a.kp) * w, source: (w < 0.5 ? a : b).source };
  }
  return { kp: climatologicalKp(date), source: 'climatology' };
}

/** 그 시각의 Kp. 네트워크가 안 되면 계절 평균. */
export async function kpAt(date: Date): Promise<KpInfo> {
  return kpFromRows(await loadRows(), date);
}
