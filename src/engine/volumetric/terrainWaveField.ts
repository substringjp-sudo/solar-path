/**
 * terrainWaveField.ts — 지형 산악파(Smith 1980 선형 이론, `utils/weather/terrainWave`)를 GPU 기상 · 구름 성장 PDE 가 읽는
 * **강제 상승장(cause → response)** 텍스처로 굽습니다. 실험(기본 끔: 설정 `terrainWaveLift`).
 *
 * - 원인: 광역 DEM 패치 → 관측점 중심 128² 높이장(평균 뺌 · 가장자리 테이퍼) → 2D FFT 스펙트럼(DEM 바뀔 때 1회).
 * - 응답: 저층 바람(U, V) · 부력 진동수 N 으로 높이 4개(평균 지형 위 0.3 · 1.5 · 3.5 · 7 km)의 공기 변위 η(m) →
 *   RGBA 반정밀 텍스처(채널 = 높이). 바람 · N 이 양자 단위 넘게 바뀔 때만 다시 계산(≈ 8 ms, 매 프레임 비용 0).
 * - 셰이더: `TERRAIN_WAVE_GLSL` 의 `waveEta(relKm, zKm)` 는 구름이 서는 자리(파 마루), `waveW(...)` 는 w = (U·∇)η.
 *   z → 0 이면 옛 항 U·∇h 와 같아 지형파 항은 그 항의 높이 일반화입니다.
 * - 막힘(Nh/U > 1): 선형 이론 밖이라 산 위로 넘는 높이만(나눔 유선, h_eff = U/N) 반영 — 바람이 잦아들면 파도 0.
 */
import { ClampToEdgeWrapping, DataTexture, DataUtils, HalfFloatType, LinearFilter, RGBAFormat, Vector2, Vector4, type Texture, type WebGLRenderer } from 'three';
import { buoyancyFrequency, terrainSpectrum, waveEtaAtHeights, type TerrainSpectrum } from '../../utils/weather/terrainWave';
import type { DemPatch } from '../../utils/terrain/demTiles';
import type { ThermoInput } from './cloudPhysics';

export const WAVE_N = 128;
/** 채널 높이(평균 지형 위 m). */
export const WAVE_Z_M = [300, 1500, 3500, 7000] as const;

/** 두 PDE 가 같은 객체를 나눠 쓰는 uniform 묶음(값을 바꾸면 양쪽에 바로 반영). */
export interface TerrainWaveUniforms {
  uWaveOn: { value: number };
  uWaveTex: { value: Texture | null };
  uWaveSpanKm: { value: number };
  /** 4 채널 높이(해발 km) */
  uWaveZKm: { value: Vector4 };
  /** 기상 PDE 저층 · 중층 대표 높이(해발 km) */
  uWaveLayerKm: { value: Vector2 };
  /** 구름 성장 PDE 레인별 높이(해발 km) */
  uWaveLaneZKm: { value: Vector4 };
}
export const makeTerrainWaveUniforms = (): TerrainWaveUniforms => ({
  uWaveOn: { value: 0 }, uWaveTex: { value: null }, uWaveSpanKm: { value: 128 },
  uWaveZKm: { value: new Vector4(0.3, 1.5, 3.5, 7.0) }, uWaveLayerKm: { value: new Vector2(1.5, 4.0) }, uWaveLaneZKm: { value: new Vector4(1.5, 1.5, 4, 8) },
});

/** 관측점 상대 km(+x 동, +y 북) — 영역 밖 · 테이퍼 띠에선 inW → 0 이라 옛 항으로 이어집니다. */
export const TERRAIN_WAVE_GLSL = /* glsl */ `
uniform float uWaveOn;
uniform sampler2D uWaveTex;
uniform float uWaveSpanKm;
uniform vec4 uWaveZKm;
uniform vec2 uWaveLayerKm;
uniform vec4 uWaveLaneZKm;
float waveEta(vec2 relKm, float zKm, out float inW) {
  vec2 uv = relKm / max(uWaveSpanKm, 1.0) + 0.5;
  vec2 e = min(uv, 1.0 - uv);
  inW = smoothstep(0.10, 0.16, min(e.x, e.y));
  if (inW <= 1e-4) return 0.0;
  vec4 t = texture2D(uWaveTex, uv);
  float z = clamp(zKm, uWaveZKm.x, uWaveZKm.w);
  if (z < uWaveZKm.y) return mix(t.x, t.y, (z - uWaveZKm.x) / max(uWaveZKm.y - uWaveZKm.x, 1e-3));
  if (z < uWaveZKm.z) return mix(t.y, t.z, (z - uWaveZKm.y) / max(uWaveZKm.z - uWaveZKm.y, 1e-3));
  return mix(t.z, t.w, (z - uWaveZKm.z) / max(uWaveZKm.w - uWaveZKm.z, 1e-3));
}
// 정상 파: w = (U·∇)η — 바람 방향 중앙 차분(한 칸).
float waveW(vec2 relKm, float zKm, vec2 windMs, out float inW) {
  float sp = length(windMs);
  inW = 0.0;
  if (sp < 0.05) return 0.0;
  float dKm = uWaveSpanKm / ${WAVE_N}.0;
  vec2 d = windMs / sp * dKm;
  float i1 = 0.0, i0 = 0.0;
  float e1 = waveEta(relKm + d, zKm, i1);
  float e0 = waveEta(relKm - d, zKm, i0);
  inW = min(i1, i0);
  return sp * (e1 - e0) / (2.0 * dKm * 1000.0);
}
`;

const decodeTerrarium = (d: Uint8Array, i4: number) => Math.max(0, d[i4] * 256 + d[i4 + 1] + d[i4 + 2] / 256 - 32768);

/**
 * Terrarium 블록(행 0 = 북쪽, `size`² 화소) → 관측점 중심 n² 높이장(행 = 북쪽으로, m). 영역 폭은 블록 안에 들도록
 * (block − 1)·tileSpan(48~256 km). 칸마다 2×2 부분 표본 평균(앨리어싱 방지). 순수 함수(검증용).
 */
export function demHeightsForWave(rgba: Uint8Array, size: number, p: Pick<DemPatch, 'observerU' | 'observerV' | 'tileSpanM' | 'blockTiles'>, n = WAVE_N) {
  const tileKm = p.tileSpanM / 1000, block = Math.max(1, p.blockTiles);
  const spanKm = Math.max(48, Math.min(256, (block - 1) * tileKm));
  const h = new Float64Array(n * n);
  const px = (u: number) => Math.max(0, Math.min(size - 1, Math.floor(u * size)));
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let s = 0;
    for (let q = 0; q < 4; q++) {
      const rx = ((i + 0.25 + 0.5 * (q & 1)) / n - 0.5) * spanKm, ry = ((j + 0.25 + 0.5 * (q >> 1)) / n - 0.5) * spanKm;
      const u = (p.observerU + rx / tileKm) / block, v = (p.observerV - ry / tileKm) / block;
      s += decodeTerrarium(rgba, (px(v) * size + px(u)) * 4);
    }
    h[j * n + i] = s / 4;
  }
  return { h, spanKm };
}

/** 평균을 빼고 가장자리 12% 를 코사인으로 0 에 붙임(FFT 주기 경계의 가짜 절벽 방지). 평균 · 최대 높이(평균 위) 반환. */
export function taperHeights(h: Float64Array, n: number) {
  let mean = 0;
  for (let i = 0; i < h.length; i++) mean += h[i];
  mean /= h.length;
  const edge = Math.max(1, Math.round(n * 0.12));
  const win = (i: number) => { const d = Math.min(i, n - 1 - i); return d >= edge ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * d / edge); };
  let peak = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i;
    h[k] = (h[k] - mean) * win(i) * win(j);
    peak = Math.max(peak, h[k]);
  }
  return { mean, peak };
}

function readDemRgba(patch: DemPatch, renderer: WebGLRenderer): { rgba: Uint8Array; size: number } | null {
  if (patch.rawRgba && patch.rawRgba.length >= 16) return { rgba: patch.rawRgba, size: Math.round(Math.sqrt(patch.rawRgba.length / 4)) };
  const img = (patch.texture as DataTexture).image as { data?: unknown; width?: number } | undefined;
  if (img?.data instanceof Uint8Array && img.width && !patch.flattenedTexture) return { rgba: img.data, size: img.width };
  if (patch.target) {
    const size = patch.target.width, buf = new Uint8Array(size * size * 4);
    try { renderer.readRenderTargetPixels(patch.target, 0, 0, size, size, buf); return { rgba: buf, size }; } catch { return null; }
  }
  return null;
}

export interface TerrainWaveField {
  readonly uniforms: TerrainWaveUniforms;
  setEnabled(on: boolean): void;
  /** DEM 패치가 바뀌었을 때(volumetricScene.setTerrainDemPatch). 꺼져 있으면 기억만. */
  setDem(patch: DemPatch | null, renderer: WebGLRenderer): void;
  /** 저층 바람(km/h, 동 · 북) · 열역학 단면으로 η 갱신 — 양자 단위 안이면 아무것도 안 함.
   *  켜짐 ↔ 꺼짐이 바뀐 틱이면 true(부르는 쪽이 PDE 를 다시 초기화 — 시각이 멈춰 있으면 PDE 가 안 돌아 늦게 온 DEM 이 안 닿음). */
  tick(windLowKmH: readonly number[], windMidKmH: readonly number[], thermo: ThermoInput | undefined): boolean;
  dispose(): void;
}

export function createTerrainWaveField(): TerrainWaveField {
  const uniforms = makeTerrainWaveUniforms();
  const n = WAVE_N;
  let enabled = false, pendingDem: DemPatch | null = null, demDirty = false;
  let spec: TerrainSpectrum | null = null, meanM = 0, peakM = 0, lastKey = '';
  const half = new Uint16Array(n * n * 4);
  const tex = new DataTexture(half, n, n, RGBAFormat, HalfFloatType);
  tex.minFilter = tex.magFilter = LinearFilter; tex.wrapS = tex.wrapT = ClampToEdgeWrapping; tex.generateMipmaps = false;
  let renderer: WebGLRenderer | null = null, reportedOn = 0;
  const build = () => {
    demDirty = false; spec = null; lastKey = ''; uniforms.uWaveOn.value = 0;
    const src = pendingDem && renderer ? readDemRgba(pendingDem, renderer) : null;
    if (!pendingDem || !src || src.size < 8) return;
    const { h, spanKm } = demHeightsForWave(src.rgba, src.size, pendingDem, n);
    ({ mean: meanM, peak: peakM } = taperHeights(h, n));
    spec = terrainSpectrum(h, n, (spanKm * 1000) / n);
    uniforms.uWaveSpanKm.value = spanKm;
    uniforms.uWaveZKm.value.set(...(WAVE_Z_M.map(z => (meanM + z) / 1000) as [number, number, number, number]));
    uniforms.uWaveLayerKm.value.set((meanM + 1200) / 1000, (meanM + 3500) / 1000);
  };
  return {
    uniforms,
    setEnabled(on) { if (on === enabled) return; enabled = on; lastKey = ''; if (!on) uniforms.uWaveOn.value = 0; },
    setDem(patch, r) { pendingDem = patch; renderer = r; demDirty = true; if (!patch) { spec = null; uniforms.uWaveOn.value = 0; } },
    tick(windLow, windMid, thermo) {
      update(windLow, windMid, thermo);
      const ch = uniforms.uWaveOn.value !== reportedOn;
      reportedOn = uniforms.uWaveOn.value;
      return ch;
    },
    dispose() { tex.dispose(); spec = null; pendingDem = null; },
  };
  function update(lo: readonly number[], mid: readonly number[], thermo: ThermoInput | undefined) {
    if (!enabled) return;
    if (demDirty) build();
    if (!spec) return;
    // 산을 넘는 바람: 산 높이 절반(평균 지형 + 꼭대기/2) 고도에서 850(≈1.5 km) → 600 hPa(≈4.2 km) 사이 보간.
    const t = Math.max(0, Math.min(1, ((meanM + peakM / 2) / 1000 - 1.5) / 2.7));
    const U = ((lo[0] ?? 0) + ((mid[0] ?? 0) - (lo[0] ?? 0)) * t) / 3.6, V = ((lo[1] ?? 0) + ((mid[1] ?? 0) - (lo[1] ?? 0)) * t) / 3.6;
    const lv = thermo?.levels ?? [];
    const N = buoyancyFrequency(lv.map(l => l.zM), lv.map(l => l.tC), thermo?.groundM ?? meanM);
    const key = `${Math.round(U / 0.7)},${Math.round(V / 0.7)},${Math.round(N * 2000)}`;
    if (key === lastKey) return;
    lastKey = key;
    // 막힘: 산 꼭대기 쪽 h_eff = U/N 만 넘어감(나눔 유선) — 선형 η 를 그 비율로 줄임.
    const sp = Math.hypot(U, V), block = peakM > 1 ? Math.min(1, sp / N / peakM) : 1;
    const eta = waveEtaAtHeights(spec, U, V, N, WAVE_Z_M);
    for (let i = 0; i < n * n; i++) for (let c = 0; c < 4; c++) half[i * 4 + c] = DataUtils.toHalfFloat(Math.max(-4000, Math.min(4000, eta[c][i] * block)));
    tex.needsUpdate = true;
    (globalThis as { __twave?: unknown }).__twave = { U, V, N, spanKm: uniforms.uWaveSpanKm.value, meanM, peakM, block, etaMaxM: eta.map(e => Math.round(e.reduce((m, x) => Math.max(m, Math.abs(x)), 0) * block)) };   // 하네스 진단
    uniforms.uWaveTex.value = tex;
    uniforms.uWaveOn.value = 1;
  }
}
