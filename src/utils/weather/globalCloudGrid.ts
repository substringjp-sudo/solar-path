/**
 * globalCloudGrid.ts — 전지구 84개 고정 격자점의 실시간 운량(하층·중층·상층·전운량)을
 * Open-Meteo 단일 배치 요청으로 수집하고, C++ 구면 Barnes 2-pass 커널(`nativeBakeGlobalCloudGridAsync`)로
 * 128×64 정방도법(Equirectangular) RGBA8 텍스처를 생성·캐싱합니다.
 *
 * - R: 하층운 (cloud_cover_low, 0..1)
 * - G: 중층운 (cloud_cover_mid, 0..1)
 * - B: 상층운 (cloud_cover_high, 0..1)
 * - A: 전운량 (cloud_cover, 0..1)
 *
 * EarthGlobeGL 및 3D SatelliteBridge GPU 셰이더에서 공통으로 바인딩하여
 * ±24시간 동안 대기 대순환 바람장을 따라 추가 API 호출 없이 실시간 구름을 이류시킵니다.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as THREE from 'three';
import { nativeBakeGlobalCloudGridAsync } from '../../../modules/native-bake';
import { FORECAST_URL } from './weatherSource';

export const GLOBAL_CLOUD_TEX_W = 128;
export const GLOBAL_CLOUD_TEX_H = 64;
const GLOBAL_CLOUD_SIGMA_DEG = 18.0;
const GLOBAL_CLOUD_GAMMA = 0.25;
const GLOBAL_CLOUD_CACHE_KEY = 'global_cloud_grid_v1';
const GLOBAL_CLOUD_TTL_MS = 6 * 3600 * 1000; // 6시간 캐시
const FETCH_TIMEOUT_MS = 12_000;

const LAT_STEPS = [-75, -50, -25, 0, 25, 50, 75] as const;
const LON_STEPS = [-165, -135, -105, -75, -45, -15, 15, 45, 75, 105, 135, 165] as const;

export interface GlobalCloudGridPoint {
  readonly lat: number;
  readonly lon: number;
}

/** 12경도 × 7위도 = 84개 고정 전지구 기상 샘플 좌표 */
export const GLOBAL_CLOUD_GRID_POINTS: readonly GlobalCloudGridPoint[] = (() => {
  const pts: GlobalCloudGridPoint[] = [];
  for (let i = 0; i < LAT_STEPS.length; i++) {
    for (let j = 0; j < LON_STEPS.length; j++) {
      pts.push({ lat: LAT_STEPS[i], lon: LON_STEPS[j] });
    }
  }
  return pts;
})();

export interface GlobalCloudGridSnapshot {
  texture: THREE.DataTexture;
  baseTimeMs: number;
  sampleCount: number;
  source: 'native' | 'js';
}

interface PersistedGlobalCloudPayload {
  baseTimeMs: number;
  samples: number[];
}

let cachedSnapshot: GlobalCloudGridSnapshot | null = null;
let inflightPromise: Promise<GlobalCloudGridSnapshot | null> | null = null;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * 네이티브/WASM 미지원 환경용 동일 수식 JS 구면 Barnes 2-pass 폴백.
 */
function bakeGlobalCloudGridJs(
  dstW: number,
  dstH: number,
  samples: readonly number[],
  sigmaDeg = GLOBAL_CLOUD_SIGMA_DEG,
  gamma = GLOBAL_CLOUD_GAMMA,
): Uint8Array {
  const out = new Uint8Array(dstW * dstH * 4);
  const n = Math.floor(samples.length / 6);
  if (n <= 0) return out;

  const deg2Rad = Math.PI / 180;
  const sigRad = Math.max(1.0, sigmaDeg) * deg2Rad;
  const gam = Math.max(0.05, Math.min(1.0, gamma));
  const inv2s1 = 0.5 / (sigRad * sigRad);
  const inv2s2 = 0.5 / (gam * sigRad * sigRad);

  const sx = new Float64Array(n);
  const sy = new Float64Array(n);
  const sz = new Float64Array(n);
  const vals = new Float64Array(n * 4);

  for (let i = 0; i < n; i++) {
    const latRad = Math.max(-90, Math.min(90, samples[i * 6])) * deg2Rad;
    const lonRad = samples[i * 6 + 1] * deg2Rad;
    const cLat = Math.cos(latRad);
    sx[i] = cLat * Math.cos(lonRad);
    sy[i] = Math.sin(latRad);
    sz[i] = cLat * Math.sin(lonRad);
    vals[i * 4 + 0] = clamp01(samples[i * 6 + 2]);
    vals[i * 4 + 1] = clamp01(samples[i * 6 + 3]);
    vals[i * 4 + 2] = clamp01(samples[i * 6 + 4]);
    vals[i * 4 + 3] = clamp01(samples[i * 6 + 5]);
  }

  const res = new Float64Array(n * 4);
  for (let i = 0; i < n; i++) {
    let n0 = 0, n1 = 0, n2 = 0, n3 = 0, den = 0;
    const ix = sx[i], iy = sy[i], iz = sz[i];
    for (let j = 0; j < n; j++) {
      let dot = ix * sx[j] + iy * sy[j] + iz * sz[j];
      if (dot > 1) dot = 1;
      else if (dot < -1) dot = -1;
      const ang = Math.acos(dot);
      const w = Math.exp(-ang * ang * inv2s1);
      n0 += w * vals[j * 4 + 0];
      n1 += w * vals[j * 4 + 1];
      n2 += w * vals[j * 4 + 2];
      n3 += w * vals[j * 4 + 3];
      den += w;
    }
    const invDen = den > 1e-12 ? 1 / den : 0;
    res[i * 4 + 0] = vals[i * 4 + 0] - n0 * invDen;
    res[i * 4 + 1] = vals[i * 4 + 1] - n1 * invDen;
    res[i * 4 + 2] = vals[i * 4 + 2] - n2 * invDen;
    res[i * 4 + 3] = vals[i * 4 + 3] - n3 * invDen;
  }

  const cosLon = new Float64Array(dstW);
  const sinLon = new Float64Array(dstW);
  for (let ix = 0; ix < dstW; ix++) {
    const lonRad = (-180 + ((ix + 0.5) / dstW) * 360) * deg2Rad;
    cosLon[ix] = Math.cos(lonRad);
    sinLon[ix] = Math.sin(lonRad);
  }

  for (let iy = 0; iy < dstH; iy++) {
    const latRad = (90 - ((iy + 0.5) / dstH) * 180) * deg2Rad;
    const cLat = Math.cos(latRad);
    const py = Math.sin(latRad);
    const rowOff = iy * dstW * 4;
    for (let ix = 0; ix < dstW; ix++) {
      const px = cLat * cosLon[ix];
      const pz = cLat * sinLon[ix];
      let a0 = 0, a1 = 0, a2 = 0, a3 = 0, d1 = 0;
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, d2 = 0;
      for (let i = 0; i < n; i++) {
        let dot = px * sx[i] + py * sy[i] + pz * sz[i];
        if (dot > 1) dot = 1;
        else if (dot < -1) dot = -1;
        const ang = Math.acos(dot);
        const ang2 = ang * ang;
        const w1 = Math.exp(-ang2 * inv2s1);
        const w2 = Math.exp(-ang2 * inv2s2);
        const k = i * 4;
        a0 += w1 * vals[k];
        a1 += w1 * vals[k + 1];
        a2 += w1 * vals[k + 2];
        a3 += w1 * vals[k + 3];
        d1 += w1;
        b0 += w2 * res[k];
        b1 += w2 * res[k + 1];
        b2 += w2 * res[k + 2];
        b3 += w2 * res[k + 3];
        d2 += w2;
      }
      const invD1 = d1 > 1e-12 ? 1 / d1 : 0;
      const invD2 = d2 > 1e-12 ? 1 / d2 : 0;
      const dst = rowOff + ix * 4;
      out[dst + 0] = Math.round(clamp01(a0 * invD1 + b0 * invD2) * 255);
      out[dst + 1] = Math.round(clamp01(a1 * invD1 + b1 * invD2) * 255);
      out[dst + 2] = Math.round(clamp01(a2 * invD1 + b2 * invD2) * 255);
      out[dst + 3] = Math.round(clamp01(a3 * invD1 + b3 * invD2) * 255);
    }
  }
  return out;
}

function buildGlobalCloudTexture(rgba: Uint8Array): THREE.DataTexture {
  const tex = new THREE.DataTexture(rgba, GLOBAL_CLOUD_TEX_W, GLOBAL_CLOUD_TEX_H, THREE.RGBAFormat);
  tex.flipY = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

async function bakeSnapshot(baseTimeMs: number, samples: number[]): Promise<GlobalCloudGridSnapshot> {
  const nativeRgba = await nativeBakeGlobalCloudGridAsync(
    GLOBAL_CLOUD_TEX_W,
    GLOBAL_CLOUD_TEX_H,
    samples,
    GLOBAL_CLOUD_SIGMA_DEG,
    GLOBAL_CLOUD_GAMMA,
  );
  const rgba = nativeRgba ?? bakeGlobalCloudGridJs(GLOBAL_CLOUD_TEX_W, GLOBAL_CLOUD_TEX_H, samples);
  const texture = buildGlobalCloudTexture(rgba);
  if (cachedSnapshot && cachedSnapshot.texture !== texture) {
    cachedSnapshot.texture.dispose();
  }
  const snap: GlobalCloudGridSnapshot = {
    texture,
    baseTimeMs,
    sampleCount: Math.floor(samples.length / 6),
    source: nativeRgba ? 'native' : 'js',
  };
  cachedSnapshot = snap;
  return snap;
}

async function fetchOpenMeteoGlobalSamples(): Promise<PersistedGlobalCloudPayload | null> {
  const lats = GLOBAL_CLOUD_GRID_POINTS.map((p) => p.lat).join(',');
  const lons = GLOBAL_CLOUD_GRID_POINTS.map((p) => p.lon).join(',');
  const url =
    `${FORECAST_URL}?latitude=${lats}&longitude=${lons}` +
    '&current=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high&timezone=UTC';

  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
  try {
    const resp = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
    if (!resp.ok) return null;
    const raw = (await resp.json()) as unknown;
    const list = Array.isArray(raw) ? raw : [raw];
    if (list.length < GLOBAL_CLOUD_GRID_POINTS.length) return null;

    const samples: number[] = new Array(GLOBAL_CLOUD_GRID_POINTS.length * 6);
    let baseTimeMs = Date.now();
    for (let i = 0; i < GLOBAL_CLOUD_GRID_POINTS.length; i++) {
      const pt = GLOBAL_CLOUD_GRID_POINTS[i];
      const item = list[i] as {
        current?: {
          time?: string;
          cloud_cover?: number;
          cloud_cover_low?: number;
          cloud_cover_mid?: number;
          cloud_cover_high?: number;
        };
      } | null;
      const cur = item?.current;
      if (i === 0 && typeof cur?.time === 'string') {
        const parsed = Date.parse(cur.time.endsWith('Z') ? cur.time : `${cur.time}Z`);
        if (Number.isFinite(parsed)) baseTimeMs = parsed;
      }
      const total = clamp01((Number(cur?.cloud_cover) || 0) / 100);
      const low = clamp01((Number(cur?.cloud_cover_low) || 0) / 100);
      const mid = clamp01((Number(cur?.cloud_cover_mid) || 0) / 100);
      const high = clamp01((Number(cur?.cloud_cover_high) || 0) / 100);
      const off = i * 6;
      samples[off + 0] = pt.lat;
      samples[off + 1] = pt.lon;
      samples[off + 2] = low;
      samples[off + 3] = mid;
      samples[off + 4] = high;
      samples[off + 5] = total;
    }
    return { baseTimeMs, samples };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function readPersistedCache(): Promise<PersistedGlobalCloudPayload | null> {
  try {
    const raw = await AsyncStorage.getItem(GLOBAL_CLOUD_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedGlobalCloudPayload>;
    if (
      typeof parsed.baseTimeMs !== 'number' ||
      !Array.isArray(parsed.samples) ||
      parsed.samples.length < 6
    ) {
      return null;
    }
    return { baseTimeMs: parsed.baseTimeMs, samples: parsed.samples };
  } catch {
    return null;
  }
}

/** 이미 메모리에 준비된 전지구 실시간 운량 스냅샷을 동기적으로 반환합니다(렌더 루프용). */
export function peekGlobalCloudGrid(): GlobalCloudGridSnapshot | null {
  return cachedSnapshot;
}

/**
 * 전지구 84점 실시간 운량 텍스처를 비동기로 로드합니다.
 * 6시간 이내 캐시가 있으면 네트워크 없이 C++로 즉시 굽고, 만료/미존재 시 단일 배치 요청으로 갱신합니다.
 */
export function loadGlobalCloudGrid(forceRefresh = false): Promise<GlobalCloudGridSnapshot | null> {
  const now = Date.now();
  if (!forceRefresh && cachedSnapshot && now - cachedSnapshot.baseTimeMs < GLOBAL_CLOUD_TTL_MS) {
    return Promise.resolve(cachedSnapshot);
  }
  if (inflightPromise) return inflightPromise;

  inflightPromise = (async () => {
    try {
      if (!forceRefresh) {
        const persisted = await readPersistedCache();
        if (persisted && now - persisted.baseTimeMs < GLOBAL_CLOUD_TTL_MS) {
          return await bakeSnapshot(persisted.baseTimeMs, persisted.samples);
        }
      }
      const fresh = await fetchOpenMeteoGlobalSamples();
      if (fresh) {
        void AsyncStorage.setItem(GLOBAL_CLOUD_CACHE_KEY, JSON.stringify(fresh)).catch(() => {});
        return await bakeSnapshot(fresh.baseTimeMs, fresh.samples);
      }
      // 네트워크 실패 시 만료된 캐시라도 폴백 사용
      const stale = await readPersistedCache();
      if (stale) {
        return await bakeSnapshot(stale.baseTimeMs, stale.samples);
      }
      return cachedSnapshot;
    } finally {
      inflightPromise = null;
    }
  })();
  return inflightPromise;
}

/**
 * 선택된 시각(`selectedDateMs`)과 스냅샷 기준 시각(`baseTimeMs`)의 차이를 바탕으로
 * 실시간 전지구 구름 혼합 가중치(`weight: 0..1`)와 GPU 이류 시간(`ageHours: -28..+28h`)을 계산합니다.
 * - ±24시간 이내: 가중치 1.0 (실시간 스냅샷 + 대기 대순환 이류)
 * - ±24~36시간: 부드럽게 월별 기후 구름장으로 감쇠
 * - ±36시간 초과: 가중치 0.0 (월별 기후 구름장 사용)
 */
export function computeGlobalCloudBlend(
  selectedDateMs: number,
  baseTimeMs: number,
): { weight: number; ageHours: number } {
  const diffH = (selectedDateMs - baseTimeMs) / 3_600_000;
  const absH = Math.abs(diffH);
  let weight = 0;
  if (absH <= 24) {
    weight = 1;
  } else if (absH < 36) {
    const t = (absH - 24) / 12;
    weight = 1 - t * t * (3 - 2 * t);
  }
  const ageHours = Math.max(-28, Math.min(28, diffH));
  return { weight, ageHours };
}

/** EarthGlobeShaders · 3D SatelliteBridge 공용 실시간 전지구 운량 GLSL 유니폼 및 날짜변경선 래핑 샘플러 */
export const GLOBAL_CLOUD_GLSL = /* glsl */ `
uniform sampler2D uGlobalCloudTex;
uniform float uGlobalCloudValid;
uniform float uGlobalCloudWeight;
uniform float uGlobalCloudAgeH;
vec4 sampleGlobalCloudRgbaAt(vec2 uv) {
  vec2 pT = uv * vec2(128.0, 64.0) - 0.5;
  vec2 i0 = floor(pT);
  vec2 fr = pT - i0;
  float xa = mod(i0.x, 128.0), xb = mod(i0.x + 1.0, 128.0);
  float ya = clamp(i0.y, 0.0, 63.0), yb = clamp(i0.y + 1.0, 0.0, 63.0);
  vec2 inv = vec2(1.0 / 128.0, 1.0 / 64.0);
  vec4 v00 = texture2D(uGlobalCloudTex, (vec2(xa, ya) + 0.5) * inv);
  vec4 v10 = texture2D(uGlobalCloudTex, (vec2(xb, ya) + 0.5) * inv);
  vec4 v01 = texture2D(uGlobalCloudTex, (vec2(xa, yb) + 0.5) * inv);
  vec4 v11 = texture2D(uGlobalCloudTex, (vec2(xb, yb) + 0.5) * inv);
  return mix(mix(v00, v10, fr.x), mix(v01, v11, fr.x), fr.y);
}
`;

export function createGlobalCloudUniforms(): Record<string, THREE.IUniform> {
  const snap = peekGlobalCloudGrid();
  return {
    uGlobalCloudTex: { value: snap?.texture ?? null },
    uGlobalCloudValid: { value: snap ? 1 : 0 },
    uGlobalCloudWeight: { value: 0 },
    uGlobalCloudAgeH: { value: 0 },
  };
}

export function syncGlobalCloudUniforms(
  uniforms: Record<string, THREE.IUniform>,
  selectedDateMs: number,
  onLoaded?: () => void,
): void {
  const snap = peekGlobalCloudGrid();
  if (!snap) {
    uniforms.uGlobalCloudValid.value = 0;
    uniforms.uGlobalCloudWeight.value = 0;
    uniforms.uGlobalCloudAgeH.value = 0;
    void loadGlobalCloudGrid().then((loaded) => {
      if (loaded && onLoaded) onLoaded();
    });
    return;
  }
  if (uniforms.uGlobalCloudTex.value !== snap.texture) {
    uniforms.uGlobalCloudTex.value = snap.texture;
  }
  const { weight, ageHours } = computeGlobalCloudBlend(selectedDateMs, snap.baseTimeMs);
  uniforms.uGlobalCloudValid.value = 1;
  uniforms.uGlobalCloudWeight.value = weight;
  uniforms.uGlobalCloudAgeH.value = ageHours;
}
