/**
 * satelliteCloudFetch.ts — 기상청 누리집 Himawari 적외(B13) 타일을 받아 관측점 둘레 위성 구름 격자를 만듭니다(satelliteCloud.ts).
 *
 * - 최신 시각: `targetTimes_fd.json` 의 마지막 항목(10 분 간격, 지연 약 6 분). 타일: z5 전구, 관측점 768 km 상자를 덮는 2~4 장(각 약 10 KB).
 * - 시작을 붙잡지 않습니다: 하늘 화면이 백그라운드로 부르고, 받으면 satelliteCloudStore 에 넣고 다시 그리게만 합니다.
 * - 디스크 캐시: 마지막 격자(128², 1 바이트/칸)를 3 시간 둡니다 — 다음 실행에서 받기 전에도 바로 씁니다.
 * - 출처 표기: 기상청(気象庁) 누리집 위성 영상(정부 표준 이용 규약, 출처 표시).
 */
import { buildSatCloudGrid, satCoversLocation, satTilesFor, SAT_TILE_Z, type SatCloudGrid } from './satelliteCloud';
import { decodeTileGray } from './satelliteTileDecode';
import { readJsonDiskCache, writeJsonDiskCache } from '../cache/jsonDiskCache';
import { fromBase64, toBase64 } from '../base64';
import { getHimawariBaseUrl } from '../../config/endpoints';

const BASE = getHimawariBaseUrl();
const CACHE_TTL_MS = 3 * 3600_000;

interface CachedGrid { lat: number; lon: number; timeMs: number; n: number; cellKm: number; q: string }

const cacheKey = (lat: number, lon: number) => `satc_v1_${(Math.round(lat * 2) / 2).toFixed(1)}_${(Math.round(lon * 2) / 2).toFixed(1)}`;

/** 밝기온도(°C) ↔ 1 바이트(0 = 없음, 1~255 = −100 ~ +27 °C, 0.5 °C 눈금) */
const encT = (t: number) => (Number.isFinite(t) ? Math.max(1, Math.min(255, Math.round((t + 100.5) * 2))) : 0);
const decT = (b: number) => (b === 0 ? Number.NaN : b / 2 - 100.5);

function packGrid(g: SatCloudGrid): CachedGrid {
  const q = new Uint8Array(g.tbb.length);
  for (let i = 0; i < q.length; i++) q[i] = encT(g.tbb[i]);
  return { lat: g.lat, lon: g.lon, timeMs: g.timeMs, n: g.n, cellKm: g.cellKm, q: toBase64(q) };
}

function unpackGrid(c: CachedGrid): SatCloudGrid | null {
  const q = fromBase64(c.q);
  if (q.length !== c.n * c.n) return null;
  const tbb = new Float32Array(q.length);
  for (let i = 0; i < q.length; i++) tbb[i] = decT(q[i]);
  return { lat: c.lat, lon: c.lon, timeMs: c.timeMs, n: c.n, cellKm: c.cellKm, tbb };
}

/** 디스크에 남은 마지막 격자(같은 0.5° 칸, 3 시간 안). */
export async function loadCachedSatCloudGrid(lat: number, lon: number): Promise<SatCloudGrid | null> {
  const c = await readJsonDiskCache<CachedGrid>(cacheKey(lat, lon));
  return c ? unpackGrid(c) : null;
}

const parseJmaTime = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14));

async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * 위성 구름 격자. 기본은 가장 최근 영상, `atMs` 를 주면 그 시각에 가장 가까운 영상(기상청이 약 36 시간치를 둠 — 지난 시각 되돌려 보기·하네스).
 * Himawari 밖이거나 실패하면 null. 같은 시각 격자가 이미 있으면 그것(`prev`)을 돌려줍니다.
 */
export async function fetchSatCloudGrid(lat: number, lon: number, signal?: AbortSignal, prev?: SatCloudGrid | null, atMs?: number): Promise<SatCloudGrid | null> {
  if (!satCoversLocation(lat, lon)) return null;
  const times = await fetchJson(`${BASE}/targetTimes_fd.json`, signal) as { basetime: string; validtime: string }[];
  const list = Array.isArray(times) ? times.filter(t => t?.basetime && t?.validtime) : [];
  const last = atMs == null ? list[list.length - 1] : list.reduce<typeof list[number] | undefined>((b, t) => (!b || Math.abs(parseJmaTime(t.validtime) - atMs) < Math.abs(parseJmaTime(b.validtime) - atMs) ? t : b), undefined);
  if (!last?.basetime || !last?.validtime) return null;
  const timeMs = parseJmaTime(last.validtime);
  const near = (g?: SatCloudGrid | null) => g && g.timeMs === timeMs && Math.abs(g.lat - lat) < 0.25 && Math.abs(g.lon - lon) < 0.25;
  if (near(prev)) return prev!;
  const tiles = satTilesFor(lat, lon);
  const gray = new Map<string, Uint8Array | null>();
  await Promise.all(tiles.map(async ([tx, ty]) => {
    const url = `${BASE}/${last.basetime}/fd/${last.validtime}/B13/TBB/${SAT_TILE_Z}/${tx}/${ty}.jpg`;
    gray.set(`${tx},${ty}`, await decodeTileGray(url, signal).catch(() => null));
  }));
  if (![...gray.values()].some(Boolean)) return null;
  const grid = buildSatCloudGrid(lat, lon, timeMs, (tx, ty) => gray.get(`${tx},${ty}`) ?? null);
  writeJsonDiskCache(cacheKey(lat, lon), packGrid(grid), CACHE_TTL_MS);
  return grid;
}
