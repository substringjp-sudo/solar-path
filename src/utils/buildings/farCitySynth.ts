/**
 * farCitySynth.ts — 건물 타일이 없는 먼 도시(~30 km)를 **같은 도시의 실제 건물 분포**로 채웁니다.
 *
 * 건물 타일은 가까운 것부터 정해진 장수만 받으므로 7~14 km 어디쯤에서 끝납니다. 그 너머 건물 하나하나의 자료는 없지만
 * 어디가 얼마나 빽빽한지는 밤 불빛 지도가 압니다. 그래서:
 *  1. 받은 타일(7~14 km)에서 "불빛 밝기 → 한 칸에 낮은 뭉치 · 높은 건물이 설 확률"과 그 밝기의 실제 것들(높이 · 폭 · 방향)을 모으고,
 *  2. 타일이 없는 칸마다 같은 밝기의 실제 것을 골라 세웁니다. 도심과 주택가의 차이는 대부분 높은 건물이 섞인 비율에서 납니다.
 * C++ `far_synth_bake.h` 와 1:1(한쪽을 고치면 다른 쪽도). 앱과 웹은 그쪽을 쓰고, 여기는 핵이 없을 때와 비교용입니다.
 * 그리는 길은 실제 먼 건물과 같아서(윤곽 · 그림자 · 창문) 경계에서 모양이 바뀌지 않습니다. 자리와 모양은 추정이고, 실제 건물이 아닙니다.
 */
import type { HeightSampler } from '../terrain/demPick';
import { buildHorizonProfile, buildHorizonProfileOffThread, normAz, type HorizonProfile } from '../terrain/horizon';
import { CITY_REF_LOCAL, lightAt, sampleCityLightPatch, type CityLightField, type NightLights } from './cityLightMap';
import { FAR_CLUSTER_MAX_DIST_M, FAR_CLUSTER_RINGS, lonLatToEastSouth, visibleAngleDeg, type FarPick } from './farBuildings';
import type { FarBuildingCandidate, FarTileData } from './farBuildingsLoad';
import { shareAt } from './cityStructure';
import { packTile, PICK_CLUSTER, PICK_COMPLEX, PICK_REC, unpackPick } from './farPickPack';
import { lonLatToTileXY } from './mvtTiles';
import type { NightPatch } from './nightRadiance';

export interface SyntheticFarCityOpts {
  sample: HeightSampler;
  eyeM: number;
  /** 관측자 지면 해발(m) — 고지대 도시(멕시코시티 등) 허용 + 저지대 인근 산꼭대기 빛번짐 차단용 */
  ground0?: number;
  /** 최소 30 km까지 스캔된 지평선 프로필(미지정·부족 시 내부에서 30 km 프로필 생성) */
  profile?: HorizonProfile | null;
  /** 3600×1800 거친 밤 불빛 지도 — `cityField` 가 없을 때만 */
  nightLights?: NightLights | null;
  /** 관측점 둘레 불빛 격자. 촘촘한 지도(`nightRadiance.ts`)면 도심 · 주택가가 갈립니다. */
  cityField?: NightPatch | Pick<CityLightField, 'patch' | 'n' | 'halfKm'> | null;
  innerM?: number;
  outerM?: number;
  maxBlocks?: number;
  /** true 인 동안 쉼(카메라를 돌리는 중) */
  shouldPause?: () => boolean;
}

type Block = FarPick<FarBuildingCandidate>;
/** 본보기 건물: 표 r 의 o 번째 칸부터(객체는 실제로 쓸 때만 만듦), 또는 기본 모양 */
type Sample = { r: Float64Array; o: number } | FarBuildingCandidate;
const RAD = Math.PI / 180;
export const INNER_M = 3000;
export const OUTER_M = 30000;
/** 정점 수 안전선 */
export const MAX_BLOCKS = 16000;
/** 실제 뭉치의 칸(7~14 km 링)과 같은 크기에서 시작해, 화면에서 한 칸이 비슷한 크기가 되도록 멀수록 키웁니다. */
const BASE_CELL_M = FAR_CLUSTER_RINGS[FAR_CLUSTER_RINGS.length - 1].cellSizeM;
const CELL_BANDS = [{ toM: 16000, scale: 1 }, { toM: 22000, scale: 1.4 }, { toM: OUTER_M, scale: 2 }] as const;
const LEARN_FROM_M = FAR_CLUSTER_RINGS[FAR_CLUSTER_RINGS.length - 2].maxDistM;
/** 불빛 밝기(위성 0~1.25 × 도시 구조 몫 0~3) 구간의 아래 끝 */
const LIGHT_BINS = [0.03, 0.1, 0.22, 0.4, 0.7, 1.2, 2] as const;
/** 자료가 모자랄 때의 낮은 뭉치 확률 — 고베 · 서울 · 도쿄 · 무로란 · 파리 · LA · 델리에서 잰 값의 가운데(2026-12-27) */
const DEFAULT_PROB = [0.12, 0.55, 0.95, 0.95, 0.95, 0.95, 0.95] as const;
/** 이 높이부터 둘레 뭉치 위로 솟는 건물로 따로 셉니다. */
const TALL_M = 30;
/**
 * 합성 원거리 시가지에 복제할 수 있는 고층 건물 상한(m).
 * 롯데월드타워(555m)·파크원(333m) 같은 초고층 랜드마크나 공중 부양 상부 파트가
 * 합성 시가지 전반에 수십 개씩 복제되어 바늘숲처럼 솟는 현상을 차단합니다.
 */
const MAX_SYNTH_TALL_HEIGHT_M = 120;
const MIN_CELLS_PER_BIN = 60;
const MIN_BLOCKS_PER_BIN = 12;

interface TileCoverage {
  /** 받은 타일의 열쇠 */
  keys: Set<string>;
  /** 열쇠 앞글자('14' · 'far1:12' · 'far2:12')와 그 지도 줌 */
  prefixes: Array<[string, number]>;
}

/** '14/x/y', 'far1:z/x/y', 'far2:z/x/y' — 앞글자와 지도 줌 */
const KEY_RE = /^(14|far\d+:(\d+))\/(\d+)\/(\d+)/;
export function tileKeyOf(key: string): { prefix: string; z: number; x: number; y: number } | null {
  const m = KEY_RE.exec(key);
  return m && { prefix: m[1], z: Number(m[2] ?? 14), x: Number(m[3]), y: Number(m[4]) };
}
/** 이보다 높은 땅에는 채우지 않음(m) */
export const maxBuildableM = (o: SyntheticFarCityOpts) => Math.max(320, (o.ground0 ?? o.sample(0, 0) ?? 0) + 220);
function buildTileCoverage(keyIter: Iterable<string>): TileCoverage {
  const keys = new Set<string>(), prefixes = new Map<string, number>();
  for (const key of keyIter) {
    const k = tileKeyOf(key);
    if (!k) continue;
    keys.add(key);
    prefixes.set(k.prefix, k.z);
  }
  return { keys, prefixes: Array.from(prefixes) };
}

function isLatLonCovered(cov: TileCoverage, lat: number, lon: number): boolean {
  for (const [prefix, z] of cov.prefixes) {
    const t = lonLatToTileXY(lat, lon, z);
    if (cov.keys.has(`${prefix}/${t.x}/${t.y}`)) return true;
  }
  return false;
}

function hash01(a: number, b: number, c: number): number {
  const x = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
  return x - Math.floor(x);
}

function binOf(l: number): number {
  let b = -1;
  for (let i = 0; i < LIGHT_BINS.length; i++) if (l >= LIGHT_BINS[i]) b = i;
  return b;
}

/** 건물이 설 만한 땅인지: 바다 · 물가 비탈 · 급경사 · 봉우리를 뺍니다. 맞으면 해발(m), 아니면 null. */
function buildableElevM(sample: HeightSampler, e: number, s: number, maxElevM: number): number | null {
  const ds = 150;
  const g = sample(e, s);
  if (g == null || !Number.isFinite(g) || g < 0.6 || g > maxElevM) return null;
  const gE = sample(e + ds, s), gW = sample(e - ds, s), gS = sample(e, s + ds), gN = sample(e, s - ds);
  if (gE == null || gW == null || gS == null || gN == null) return null;
  if (Math.hypot((gE - gW) / (2 * ds), (gS - gN) / (2 * ds)) > 0.11) return null;
  if (g - 0.25 * (gE + gW + gS + gN) > 6) return null;
  return g;
}

export interface LearnedCity {
  /** 밝기 구간마다 한 칸(140 m)에 낮은 뭉치가 설 확률 */
  prob: number[];
  /** 밝기 구간마다 실제 낮은 뭉치들 */
  pool: Sample[][];
  /** 밝기 구간마다 한 칸에 높은 건물이 설 확률과 실제 높은 건물들. 하나도 못 봤으면 0 · 빈 목록. */
  tallProb: number[];
  tall: Sample[][];
}

/** 실제 자료가 모자란 구간의 기본값: 시가지 정면 면적비 0.1~0.4 가 되는 저층 뭉치. */
function defaultBlock(bin: number, h: number): FarBuildingCandidate {
  const t = bin / (LIGHT_BINS.length - 1);
  const halfWidthM = 20 + 26 * t, majorHalfM = halfWidthM * (1 + 0.5 * h);
  return {
    lat: 0, lon: 0, ring: [], minHeightM: 0, isCluster: true, clusterCover: 0.25 + 0.4 * t,
    heightM: 7 + 5 * h + 22 * t * t * (0.4 + h), halfWidthM, majorHalfM,
    axisE: Math.cos(h * Math.PI), axisS: Math.sin(h * Math.PI), areaM2: 4 * halfWidthM * majorHalfM * (0.25 + 0.4 * t),
  };
}

/** 받은 타일에서 밝기별 밀도와 실제 뭉치를 모읍니다. */
function* learnCity(tiles: ReadonlyArray<FarTileData>, cov: TileCoverage, lightOf: (lat: number, lon: number, e: number, s: number) => number,
  land: (e: number, s: number) => number | null, lat0: number, lon0: number): Generator<void, LearnedCity> {
  const nB = LIGHT_BINS.length;
  const cells = new Array<number>(nB).fill(0), pool: Sample[][] = Array.from({ length: nB }, () => []), tall: Sample[][] = Array.from({ length: nB }, () => []);
  const lowCells = Array.from({ length: nB }, () => new Set<number>());
  const seen = new Set<number>();
  const mE = 111320 * Math.cos(lat0 * RAD), near2 = LEARN_FROM_M ** 2, far2 = FAR_CLUSTER_MAX_DIST_M ** 2;
  for (const t of tiles) {
    if (!cov.keys.has(t.key)) continue;
    const r = packTile(t);
    for (let o = 0; o < r.length; o += PICK_REC) {
      if (o % (512 * PICK_REC) === 0) yield;
      const lat = r[o], lon = r[o + 1], h = r[o + 2], flags = r[o + 12], e = (lon - lon0) * mE, s = (lat0 - lat) * 111320, d2 = e * e + s * s;
      if (d2 < near2 || d2 > far2) continue;
      // 공중 부양 상부 파트(바닥 > 1m), 특수 랜드마크 형상, 초고층(>120m)은 일반 시가지 분포 학습에서 제외
      if (r[o + 3] > 1.0 || (flags & PICK_COMPLEX) || !(h > 0) || h > MAX_SYNTH_TALL_HEIGHT_M) continue;
      const k = flags & PICK_CLUSTER ? r[o + 13] : -(Math.round((lat + 90) * 1e5) * 67108864 + Math.round((lon + 180) * 1e5)) - 1;
      if (seen.has(k)) continue;
      seen.add(k);
      const b = binOf(lightOf(lat, lon, e, s));
      if (b < 0) continue;
      if (h >= TALL_M) tall[b].push({ r, o });
      else { pool[b].push({ r, o }); lowCells[b].add(Math.floor(e / BASE_CELL_M) * 65536 + Math.floor(s / BASE_CELL_M)); }
    }
  }
  // 확률의 분모: 같은 범위에서 받은 타일 안의 지을 만한 칸. 네 칸에 하나만 세어도 충분합니다.
  const step = BASE_CELL_M * 2, mLat = 111320, mLon = 111320 * Math.max(0.05, Math.cos(lat0 * RAD));
  for (let s = -FAR_CLUSTER_MAX_DIST_M; s <= FAR_CLUSTER_MAX_DIST_M; s += step) { yield; for (let e = -FAR_CLUSTER_MAX_DIST_M; e <= FAR_CLUSTER_MAX_DIST_M; e += step) {
    const d2 = e * e + s * s;
    if (d2 < LEARN_FROM_M ** 2 || d2 > FAR_CLUSTER_MAX_DIST_M ** 2) continue;
    const lat = lat0 - s / mLat, lon = lon0 + e / mLon;
    if (!isLatLonCovered(cov, lat, lon)) continue;
    const b = binOf(lightOf(lat, lon, e, s));
    if (b >= 0 && land(e, s) != null) cells[b] += 4;
  } }
  const known = (b: number) => cells[b] >= MIN_CELLS_PER_BIN && pool[b].length >= MIN_BLOCKS_PER_BIN;
  const prob = pool.map((_, b) => (known(b) ? Math.min(0.95, lowCells[b].size / cells[b]) : DEFAULT_PROB[b]));
  const tallProb = tall.map((list, b) => (known(b) ? Math.min(0.6, list.length / cells[b]) : 0));
  for (let b = 0; b < nB; b++) {
    if (pool[b].length >= MIN_BLOCKS_PER_BIN) continue;
    // 이 도시에 없던 밝기: 바로 옆 구간의 실제 뭉치를 빌리고, 그것도 없으면 기본 모양
    const near = pool[b - 1]?.length >= MIN_BLOCKS_PER_BIN ? pool[b - 1] : pool[b + 1]?.length >= MIN_BLOCKS_PER_BIN ? pool[b + 1] : null;
    pool[b] = near ? near.slice() : Array.from({ length: 16 }, (_, i) => defaultBlock(b, hash01(i, b, 3.7)));
  }
  return { prob, pool, tallProb, tall };
}

/** `syntheticSteps` 를 한 번에 끝까지 */
export function buildSyntheticFarCityBlocks(tiles: Iterable<FarTileData>, lat0: number, lon0: number, opts: SyntheticFarCityOpts): Block[] {
  const steps = syntheticSteps(tiles, lat0, lon0, opts);
  for (;;) { const r = steps.next(); if (r.done) return r.value; }
}

/** 땅 높이를 화면 스레드에서 읽어야 해서, 짧게 나눠 하며 사이사이 화면에 차례를 넘깁니다. 결과는 한 번에 한 것과 같습니다. */
export async function buildSyntheticFarCityBlocksAsync(tiles: Iterable<FarTileData>, lat0: number, lon0: number, opts: SyntheticFarCityOpts): Promise<Block[]> {
  const outerM = opts.outerM ?? OUTER_M, ready = opts.profile && opts.profile.nDist * opts.profile.distStepM >= outerM;
  const steps = syntheticSteps(tiles, lat0, lon0, ready ? opts : { ...opts, profile: await buildHorizonProfileOffThread(opts.sample, opts.eyeM, { maxDistM: outerM }) });
  let rested = 0;
  for (let t = Date.now(); ;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (Date.now() - t < SLICE_MS) continue;
    do { await new Promise((go) => setTimeout(go, 0)); } while (opts.shouldPause?.() && rested < REST_MAX_MS && (await new Promise((go) => setTimeout(go, 50)), rested += 50));
    t = Date.now();
  }
}
const SLICE_MS = 6;
/** 카메라를 돌리는 동안 쉬는 시간의 합. 계속 돌려도 끝은 나게 */
const REST_MAX_MS = 6000;

function* syntheticSteps(existingTiles: Iterable<FarTileData>, lat0: number, lon0: number, opts: SyntheticFarCityOpts): Generator<void, Block[]> {
  const cf = opts.cityField && opts.cityField.patch.length > 0 ? opts.cityField : null;
  const nl = !cf && opts.nightLights && opts.nightLights.data.length > 0 ? opts.nightLights : null;
  if (!cf && !nl) return [];
  const innerM = opts.innerM ?? INNER_M, outerM = opts.outerM ?? OUTER_M, maxBlocks = opts.maxBlocks ?? MAX_BLOCKS;
  const { sample } = opts;
  const maxElevM = maxBuildableM(opts);
  const lightOf = (lat: number, lon: number, e: number, s: number) => (cf ? sampleCityLightPatch(cf, e, s) * shareAt((cf as NightPatch).detail, e, s) : lightAt(nl!, lat, lon) / CITY_REF_LOCAL);
  const land = (e: number, s: number) => buildableElevM(sample, e, s, maxElevM);
  const tiles = Array.isArray(existingTiles) ? (existingTiles as FarTileData[]) : Array.from(existingTiles);
  const cov = buildTileCoverage(tiles.map((t) => t.key));
  const { prob, pool, tallProb, tall } = yield* learnCity(tiles, cov, lightOf, land, lat0, lon0);
  const profile = opts.profile && opts.profile.nDist * opts.profile.distStepM >= outerM
    ? opts.profile : buildHorizonProfile(sample, opts.eyeM, { maxDistM: outerM });

  const out: Array<Block & { keep: number }> = [];
  let fromM = innerM;
  for (const band of CELL_BANDS) {
    const toM = Math.min(band.toM, outerM);
    if (toM <= fromM) continue;
    // 칸은 위경도에 고정 — 관측점을 조금 옮겨도 같은 건물이 같은 자리에 섭니다.
    const cellM = BASE_CELL_M * band.scale, stepLat = cellM / 111320;
    const stepLon = cellM / (111320 * Math.max(0.05, Math.cos(Math.round(lat0) * RAD)));
    const iy0 = Math.floor((lat0 - toM / 111320) / stepLat), iy1 = Math.ceil((lat0 + toM / 111320) / stepLat);
    const dLon = toM / (111320 * Math.max(0.05, Math.cos(lat0 * RAD)));
    const ix0 = Math.floor((lon0 - dLon) / stepLon), ix1 = Math.ceil((lon0 + dLon) / stepLon);
    for (let iy = iy0; iy <= iy1; iy++) { yield; for (let ix = ix0; ix <= ix1; ix++) {
      // 해시 씨앗은 작은 정수로(위경도 칸 번호가 커서 sin 해시가 뭉개짐)
      const hx = ((ix % 4099) + 4099) % 4099, hy = ((iy % 4093) + 4093) % 4093;
      // 1 cm 로 맞춤: 창문 난수의 씨앗이라 끝자리만 달라도(기기마다 sin 이 다름) 불빛 무늬가 바뀜
      const lat = Math.round((iy + 0.25 + 0.5 * hash01(hx, hy, 11.3)) * stepLat * 1e7) / 1e7, lon = Math.round((ix + 0.25 + 0.5 * hash01(hx, hy, 29.7)) * stepLon * 1e7) / 1e7;
      const [e, s] = lonLatToEastSouth(lat0, lon0, lat, lon);
      const distM = Math.hypot(e, s);
      if (distM < fromM || distM >= toM) continue;
      if (distM <= FAR_CLUSTER_MAX_DIST_M && isLatLonCovered(cov, lat, lon)) continue; // 실제 건물이 있는 자리(14/ 또는 far1:)
      const light = lightOf(lat, lon, e, s), b = binOf(light);
      if (b < 0) continue;
      const area = band.scale * band.scale;
      const isTall = tall[b].length > 0 && hash01(hx, hy, 131.7) < 1 - (1 - tallProb[b]) ** area;
      if (!isTall && hash01(hx, hy, 53.1) >= 1 - (1 - prob[b]) ** area) continue;
      const g = land(e, s);
      if (g == null) continue;
      const from = isTall ? tall[b] : pool[b];
      if (from.length === 0) continue;
      const pick = from[Math.floor(hash01(hx, hy, 79.9) * from.length)], src = 'r' in pick ? unpackPick(pick.r, pick.o) : pick;
      const clampedH = Math.min(src.heightM, MAX_SYNTH_TALL_HEIGHT_M);
      const azDeg = normAz(Math.atan2(e, -s) / RAD);
      const visibleDeg = visibleAngleDeg(profile, azDeg, distM, g, clampedH);
      if (visibleDeg < 0.02) continue;
      out.push({
        item: {
          ...src, lat, lon, ring: [], heightM: clampedH, minHeightM: 0, isComplexShape: false,
          isCluster: true, clusterKey: undefined, clusterRing: undefined,
          clusterCover: src.clusterCover ?? 0.5,
          // 칸이 커진 만큼 낮은 뭉치는 넓히고, 높은 건물은 제 폭 그대로
          halfWidthM: Math.min(68, (src.halfWidthM ?? 20) * (isTall ? 1 : band.scale)), majorHalfM: Math.min(90, (src.majorHalfM ?? 24) * (isTall ? 1 : band.scale)),
        },
        distM, azDeg, visibleDeg, keep: hash01(hx, hy, 107.3) / (0.25 + Math.min(2, light)),
      });
    } }
    fromM = toM;
  }
  // 한도를 넘으면 밝은 곳을 우선 남기며 솎습니다(주택가가 먼저 성겨짐).
  if (out.length > maxBlocks) out.sort((a, b) => a.keep - b.keep).length = maxBlocks;
  return out.map(({ item, distM, azDeg, visibleDeg }) => ({ item, distM, azDeg, visibleDeg }));
}
