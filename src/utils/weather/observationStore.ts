/**
 * observationStore.ts — 주변 공항 관측(METAR)을 앱 전체가 **한 벌**로 들고 있는 곳(플랫폼 의존 없음).
 *
 * 예전에는 3D 하늘 부품만 METAR 를 받아 자기 안에 두어, 노을 점수 · 02 예보 · 카메라 · Windows(WebGPU) 화면은 예보 그대로였습니다(2026-12-25).
 * 받는 일은 `hooks/useObservedPath.ts`(자리마다 바로 + 10 분마다), 쓰는 일은 `observedWeather.ts`(예보에 붙이는 보정)입니다.
 */
import { fetchMetarReports, type MetarObs } from './metar';
import { gridBucket } from './weatherCacheKey';

const EMPTY: readonly MetarObs[] = [];
const MAX_SITES = 6;
const sites = new Map<string, { reports: readonly MetarObs[]; sig: string }>();
const inflight = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let version = 0;

/** 보고 묶음의 내용 서명 — 공항마다 시각과 원문을 모두 봄(2026-12-27: 개수와 가장 늦은 시각만 봐서 한 공항만 바뀐 보고를 버리던 것). */
const sigOf = (r: readonly MetarObs[]) => {
  let h = 2166136261;
  for (const line of r.map((m) => `${m.icao}@${m.timeMs}:${m.raw ?? JSON.stringify(m.layers)}`).sort()) {
    for (let i = 0; i < line.length; i++) h = Math.imul(h ^ line.charCodeAt(i), 16777619);
  }
  return `${r.length}|${(h >>> 0).toString(36)}`;
};

/** 관측이 바뀔 때마다 1 씩 커집니다(화면이 다시 계산할지 보는 값). */
export const observationVersion = (): number => version;

export function subscribeObservations(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** 관측이 바뀌었다고 알림 — 위성 구름 격자(`satelliteCloudStore`)도 바뀌면 이것을 부릅니다. */
export function notifyObservationsChanged(): void {
  version++;
  for (const cb of [...listeners]) cb();
}

/** 이 자리에서 받아 둔 공항 보고(없으면 빈 배열). 네트워크를 타지 않습니다. */
export const observationsFor = (lat: number, lon: number): readonly MetarObs[] => sites.get(gridBucket(lat, lon))?.reports ?? EMPTY;
export const observationSigFor = (lat: number, lon: number): string => sites.get(gridBucket(lat, lon))?.sig ?? '';

/** 받은 보고를 넣습니다. 빈 답(실패 포함)은 앞서 받은 보고를 지우지 않습니다 — 낡은 보고의 무게는 시간에 따라 스스로 0 이 됩니다. */
export function putObservations(lat: number, lon: number, reports: readonly MetarObs[]): void {
  const key = gridBucket(lat, lon);
  const cur = sites.get(key);
  if (!reports.length && cur) return;
  const sig = sigOf(reports);
  if (cur?.sig === sig) return;
  sites.delete(key);
  sites.set(key, { reports, sig });
  if (sites.size > MAX_SITES) sites.delete(sites.keys().next().value as string);
  if (reports.length) notifyObservationsChanged();
}

/** 이 자리의 공항 보고를 받아 넣습니다. 여러 화면이 동시에 불러도 요청은 하나입니다(10 분 캐시는 `fetchMetarReports`). */
export function pullObservations(lat: number, lon: number): Promise<void> {
  const key = gridBucket(lat, lon);
  const busy = inflight.get(key);
  if (busy) return busy;
  const p = fetchMetarReports(lat, lon)
    .then((r) => putObservations(lat, lon, r))
    .catch(() => {})
    .finally(() => { inflight.delete(key); });
  inflight.set(key, p);
  return p;
}
