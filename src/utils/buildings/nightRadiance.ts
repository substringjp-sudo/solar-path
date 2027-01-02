/**
 * nightRadiance.ts — 관측점 둘레 ±60 km 의 밤 불빛 패치(`NightPatch`).
 *
 * 앱에 내장된 단일 고정 스파스 바이너리(`assets/nightlights/lights_v1.bin`, NLB1)에서
 * 네트워크 요청 없이 즉시 쌍선형 샘플링으로 ±60 km 패치를 생성합니다.
 * 기존 NASA GIBS 5일치 PNG 다운로드·중간값 연산 및 `cityStructure` 동기 대기를 제거해
 * 원거리 야간 불빛 준비 지연을 없앱니다.
 */
import { gunzipSync, gzipSync } from 'fflate';
import {
  CITY_REF_LOCAL,
  hasNightLightData,
  lightAt,
  sampleCityLightPatch,
  type CityLightField,
  type NightLights,
} from './cityLightMap';
import { getCachedNightLights, loadNightLights } from './nightLightsAsset';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';
import { geoDataStamp } from '../geo/geoTileRouter';
import { loadCityDetail, shareAt, type CityDetail } from './cityStructure';

const Z = 8;
const TILE = 256;
/** 색표의 가장 밝은 칸 = 땅 불빛 지도의 최댓값(`uCityPatchTex` 의 1.25). */
export const NIGHT_RADIANCE_MAX = 38.2;
export const NIGHT_PATCH_MAX = 1.25;

const GRAY = [7,13,19,24,29,33,37,41,45,48,52,55,58,61,64,67,69,72,74,77,79,81,83,85,87,89,91,93,95,96,98,100,101,103,105,106,108,109,111,112,113,115,116,117,118,120,121,122,123,125,126,127,128,129,130,131,132,133,134,135,136,137,138,139,140,141,142,143,144,145,146,147,148,149,150,151,152,153,154,155,156,157,158,159,160,161,162,163,164,165,166,167,168,169,170,171,172,173,174,175,176,177,178,179,180,181,182,183,184,185,186,187,188,189,190,191,192,193,194,195,196,197,198,199,200,201,202,203,204,205,206,207,208,209,210,211,212,213,214,215,216,217,218,219,220,221,222,223,224,225,226,227,228,229,230,231,232,233,234,235,236,237,238,239,240,241,242,243,244,245,246,247,248,249,250,251,252,253,254,255];
/** 위 회색 값의 복사량 × 10 */
const RAD10 = [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,70,71,72,73,74,76,77,78,79,81,82,83,85,86,88,89,90,92,93,95,96,98,100,101,103,104,106,108,110,111,113,115,117,118,120,122,124,126,128,130,132,134,136,139,141,143,145,147,150,152,154,157,159,162,164,167,169,172,175,177,180,183,186,188,191,194,197,200,203,207,210,213,216,219,223,226,230,233,237,240,244,248,251,255,259,263,267,271,275,279,283,288,292,296,301,305,310,315,319,324,329,334,339,344,349,355,360,365,371,376,382];
/** 회색 0~255 → 복사량. 색표에 없는 값(자료 없음)은 −1. */
export const RADIANCE_OF_GRAY: Float32Array = (() => {
  const t = new Float32Array(256).fill(-1);
  GRAY.forEach((g, i) => { t[g] = RAD10[i] / 10; });
  return t;
})();

/** `detail` 은 위성 칸 안을 도로 · 상업지로 나눈 구조(cityStructure.ts). 백그라운드로 보강되며 없어도 정상 동작. */
export type NightPatch = Pick<CityLightField, 'patch' | 'n' | 'halfKm'> & { detail?: CityDetail | null };
type GrayTile = Uint8Array;

const patchCache = new Map<string, NightPatch>();
const pending = new Map<string, Promise<NightPatch | null>>();
const detailPending = new Set<string>();

/** 회색 여러 장의 화소별 중간값(자료 없는 화소 제외). (오프라인 도구·감사 스크립트 호환용 유지) */
export function medianGray(days: ReadonlyArray<Uint8Array>): Uint8Array {
  const n = days[0]?.length ?? 0, out = new Uint8Array(n), v: number[] = [];
  for (let i = 0; i < n; i++) {
    v.length = 0;
    for (const d of days) if (RADIANCE_OF_GRAY[d[i]] >= 0) v.push(d[i]);
    if (v.length === 0) continue;
    v.sort((a, b) => a - b);
    out[i] = v[(v.length - 1) >> 1];
  }
  return out;
}

const mercX = (lon: number) => ((lon + 180) / 360) * (1 << Z) * TILE;
const mercY = (lat: number) => {
  const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * (1 << Z) * TILE;
};

/** 타일들 → 관측점 중심 정사각 격자(행 남→북, 열 서→동, 0~1.25 = 복사량 0~38.2). */
export function buildNightPatch(tileAt: (x: number, y: number) => GrayTile | null, lat: number, lon: number, n = 240, halfKm = 60): NightPatch {
  const kmLat = 111.195, kmLon = kmLat * Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  const world = (1 << Z) * TILE;
  const at = (px: number, py: number): number => {
    const x = ((px % world) + world) % world, y = Math.max(0, Math.min(world - 1, py));
    const t = tileAt(x >> 8, y >> 8);
    return t ? Math.max(0, RADIANCE_OF_GRAY[t[(y & 255) * TILE + (x & 255)]]) : 0;
  };
  const patch = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    const fy = mercY(lat + (-halfKm + ((j + 0.5) / n) * 2 * halfKm) / kmLat) - 0.5, y0 = Math.floor(fy), v = fy - y0;
    for (let i = 0; i < n; i++) {
      const fx = mercX(lon + (-halfKm + ((i + 0.5) / n) * 2 * halfKm) / kmLon) - 0.5, x0 = Math.floor(fx), u = fx - x0;
      const r = (at(x0, y0) * (1 - u) + at(x0 + 1, y0) * u) * (1 - v) + (at(x0, y0 + 1) * (1 - u) + at(x0 + 1, y0 + 1) * u) * v;
      patch[j * n + i] = Math.min(1, r / NIGHT_RADIANCE_MAX) * NIGHT_PATCH_MAX;
    }
  }
  return { patch, n, halfKm };
}

/** 내장 고정 스파스 밤 불빛 지도(`lights_v1.bin`)에서 관측점 ±halfKm 격자를 즉시 추출합니다. */
export function buildNightPatchFromGlobal(nl: NightLights, lat: number, lon: number, n = 128, halfKm = 60): NightPatch {
  const kmLat = 111.195;
  const kmLon = kmLat * Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  const patch = new Float32Array(n * n);
  const invRef = 1 / CITY_REF_LOCAL;
  for (let j = 0; j < n; j++) {
    const pLat = lat + (-halfKm + ((j + 0.5) / n) * 2 * halfKm) / kmLat;
    const row = j * n;
    for (let i = 0; i < n; i++) {
      const pLon = lon + (-halfKm + ((i + 0.5) / n) * 2 * halfKm) / kmLon;
      const L = lightAt(nl, pLat, pLon);
      patch[row + i] = Math.min(NIGHT_PATCH_MAX, Math.max(0, L * invRef));
    }
  }
  return { patch, n, halfKm };
}

/** 디스크에 이미 저장된 도시 구조(`cityStructure`)가 있으면 즉시 읽고, 없으면 백그라운드에서 보강합니다. */
async function readCachedCityDetail(lat: number, lon: number, halfKm: number): Promise<CityDetail | null> {
  const key = `citydetail_v1_${lat.toFixed(3)}_${lon.toFixed(3)}`;
  const saved = await readAuxBinaryCache(`${await geoDataStamp(lat, lon)}${key}`);
  if (saved && saved.byteLength > 0) {
    try {
      const raw = gunzipSync(saved), n = Math.sqrt(raw.length / 2);
      if (n > 0 && Number.isInteger(n)) return { n, halfKm, share: raw.subarray(0, n * n), road: raw.subarray(n * n) };
    } catch { /* ignore */ }
  }
  return null;
}

function warmCityDetailBackground(p: NightPatch, lat: number, lon: number): void {
  const key = `citydetail_v1_${lat.toFixed(3)}_${lon.toFixed(3)}`;
  if (detailPending.has(key)) return;
  detailPending.add(key);
  void (async () => {
    try {
      const d = await loadCityDetail(lat, lon, p.halfKm, (u, v) => {
        const t = (p.patch[Math.min(p.n - 1, Math.floor(v * p.n)) * p.n + Math.min(p.n - 1, Math.floor(u * p.n))] / NIGHT_PATCH_MAX - 0.6) / 0.35;
        return Math.max(0, Math.min(1, t));
      }).catch(() => null);
      if (d) {
        p.detail = d;
        const raw = new Uint8Array(d.n * d.n * 2);
        raw.set(d.share);
        raw.set(d.road, d.n * d.n);
        writeAuxBinaryCache(`${await geoDataStamp(lat, lon)}${key}`, gzipSync(raw));
      }
    } finally {
      detailPending.delete(key);
    }
  })();
}

const patchKey = (lat: number, lon: number) => `${lat.toFixed(3)},${lon.toFixed(3)}`;

/** 이미 만든 패치(없으면 null). 그리는 쪽이 매 프레임 불러도 됩니다. */
export function getNightPatch(lat: number, lon: number): NightPatch | null {
  return patchCache.get(patchKey(lat, lon)) ?? null;
}

/** 내장 고정 스파스 바이너리(`lights_v1.bin`)에서 ±60 km 밤 불빛 패치를 네트워크 없이 즉시 생성합니다. */
export function ensureNightPatch(lat: number, lon: number, _nowMs = Date.now()): Promise<NightPatch | null> {
  const key = patchKey(lat, lon);
  const done = patchCache.get(key);
  if (done) return Promise.resolve(done);
  const running = pending.get(key);
  if (running) return running;
  const job = (async () => {
    const cached = getCachedNightLights();
    const nl = hasNightLightData(cached) ? cached : await loadNightLights();
    if (!hasNightLightData(nl)) return null;
    const p = buildNightPatchFromGlobal(nl, lat, lon, 128, 60);
    const cachedDetail = await readCachedCityDetail(lat, lon, p.halfKm);
    if (cachedDetail) {
      p.detail = cachedDetail;
    } else {
      warmCityDetailBackground(p, lat, lon);
    }
    patchCache.set(key, p);
    while (patchCache.size > 4) patchCache.delete(patchCache.keys().next().value as string);
    return p;
  })().catch(() => null).finally(() => { pending.delete(key); });
  pending.set(key, job);
  return job;
}

/**
 * 옛 거친 지도 ÷ 촘촘한 지도(관측점 둘레 2.5 km 평균). 건물 벽 · 노출 · 하늘빛은 거친 지도의 눈금을 쓰므로,
 * 땅의 간접광도 관측점에서 같은 값이 되게 이 배율을 곱합니다. 먼 곳의 상대 밝기는 촘촘한 지도 그대로.
 */
export function patchScaleTo(coarse: Pick<CityLightField, 'patch' | 'n' | 'halfKm'> | null, fine: NightPatch | null): number {
  if (!coarse || !fine || coarse.patch === fine.patch) return 1;
  let sum = 0;
  for (const [e, s] of [[2500, 0], [-2500, 0], [0, 2500], [0, -2500]] as const) sum += 0.2 * sampleCityLightPatch(fine, e, s) * shareAt(fine.detail, e, s);
  sum += 0.2 * sampleCityLightPatch(fine, 0, 0) * shareAt(fine.detail, 0, 0);   // 셰이더의 둘레 평균(TerrainFieldFrag3 localCity)과 같은 다섯 점
  return sum > 0.01 ? Math.max(0.3, Math.min(1, sampleCityLightPatch(coarse, 0, 0) / sum)) : 1;
}
