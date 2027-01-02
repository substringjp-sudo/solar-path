/**
 * modules/native-bake/index.ts — 날씨·파동장 굽기용 C++ 핵(멀티스레드·NEON)의 TypeScript 다리.
 * 네이티브 빌드가 없는 환경(Web · iOS · 미빌드 개발 클라이언트)에서는 unavailable — 그때는 지금의 JS 굽기를 씁니다.
 */
import { getWasmNativeBake, initNativeBakeWasm } from './wasm/wasmAdapter';
import { zipInWorker } from './zipWorker';
export { initNativeBakeWasm };

function loadExpoNative(): NativeBakeNative | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const expo = require('expo') as { requireOptionalNativeModule?: <T>(name: string) => T | null };
    return expo.requireOptionalNativeModule ? expo.requireOptionalNativeModule<NativeBakeNative>('NativeBake') : null;
  } catch {
    return null;
  }
}

export interface NativeBakeNative {
  info(): string;
  cancelGeneration?(channel: number, reqGen: number): number;
  getGeneration?(channel: number): number;
  /** [1스레드 ms, 여러 스레드 ms, 검산값] */
  bench(size: number): Promise<number[]>;
  stratiform(S: number, p: number[], gen?: number): Promise<unknown>;
  cirrus(S: number, p: number[], gen?: number): Promise<unknown>;
  bakeWeather(S: number, scalars: number[], layerSpecs: number[], gen?: number): Promise<unknown>;
  wave(ints: number[], scalars: number[], modes: number[], gen?: number): Promise<unknown>;
  waveBakeProfile?(ints: number[], scalars: number[], modes: number[], profile: number[], gen?: number): Promise<unknown>;
  barnesMacro?(ints: number[], scalars: number[], samples: number[]): unknown;
  barnesMacroAsync?(ints: number[], scalars: number[], samples: number[]): Promise<unknown>;
  farSunMap?(ints: number[], scalars: number[], ringPts: number[]): unknown;
  farSunMapAsync?(ints: number[], scalars: number[], ringPts: number[]): Promise<unknown>;
  gzipAsync?(srcBytes: Uint8Array): Promise<unknown>;
  gunzipAsync?(gzBytes: Uint8Array): Promise<unknown>;
  buildBuildings?(elemCount: number, scalars: number[], metaBytes: Uint8Array, coordBytes: Uint8Array, gen?: number): Promise<unknown>;
  buildDeckMesh?(inputBytes: Uint8Array): Promise<unknown>;
  buildBakedBuildings?(inputBytes: Uint8Array): Promise<unknown>;
  buildRoads?(inputBytes: Uint8Array): Promise<unknown>;
  /** Uint8Array, 또는 핵에 둔 결과의 [번호, 바이트 수] → takeHeld 로 한 번 꺼냄 */
  buildNearBuildings?(inputBytes: Uint8Array): Promise<unknown>;
  takeHeld?(id: number, out: Uint8Array): boolean;
  buildingHeightTex?(count: number, size: number, halfM: number, topHBytes: Uint8Array, ringStartBytes: Uint8Array, ringBytes: Uint8Array): unknown;
  buildingHeightTexAsync?(count: number, size: number, halfM: number, topHBytes: Uint8Array, ringStartBytes: Uint8Array, ringBytes: Uint8Array): Promise<unknown>;
  flattenDemPatch?(ints: number[], scalars: number[], rgbaBytes: Uint8Array, coverBytes: Uint8Array, waterBytes: Uint8Array, fpLensBytes: Uint8Array, fpCoordsBytes: Uint8Array, paveBytes: Uint8Array): Promise<unknown>;
  horizonProfile?(ints: number[], scalars: number[], fineRgba: Uint8Array, farRgba: Uint8Array): unknown;
  horizonProfileAsync?(ints: number[], scalars: number[], fineRgba: Uint8Array, farRgba: Uint8Array): Promise<unknown>;
  rasterizeUrbanMask?(ints: number[], scalars: number[], cmdMetaBytes: Uint8Array, cmdCoordsBytes: Uint8Array, gen?: number): Promise<unknown>;
  buildNightTexture?(ints: number[], srcBytes: Uint8Array): unknown;
  buildNightTextureAsync?(ints: number[], srcBytes: Uint8Array): Promise<unknown>;
  buildEarthTerrainMesh?(ints: number[], vertExag: number, demElevBytes: Uint8Array, lmRgbaBytes: Uint8Array, posBytes: Uint8Array, idxBytes: Uint8Array): unknown;
  buildEarthTerrainMeshAsync?(ints: number[], vertExag: number, demElevBytes: Uint8Array, lmRgbaBytes: Uint8Array, posBytes: Uint8Array, idxBytes: Uint8Array): Promise<unknown>;
  decodePngRgba?(pngBytes: Uint8Array): unknown;
  decodePngRgbaAsync?(pngBytes: Uint8Array): Promise<unknown>;
  stitchDemTilesFromPaths?(block: number, zoom: number, paths: string[]): Promise<unknown>;
  canvasCompositeFrame?(ints: number[], accumBytes: Uint8Array, srcRgbaBytes: Uint8Array, gen?: number): Promise<unknown>;
  canvasResolveAccum?(ints: number[], scalars: number[], accumBytes: Uint8Array, baseBytes: Uint8Array, gen?: number): Promise<unknown>;
  canvasSkyPost?(ints: number[], scalars: number[], sceneBytes: Uint8Array, rayBytes: Uint8Array, gen?: number): Promise<unknown>;
  canvasDownsample2x2?(size: number, rawRgbaBytes: Uint8Array): unknown;
  canvasDownsample2x2Async?(size: number, rawRgbaBytes: Uint8Array, gen?: number): Promise<unknown>;
  canvasCloudShadow?(ints: number[], scalars: number[], elevs: number[], covers: number[]): unknown;
  canvasCloudShadowAsync?(ints: number[], scalars: number[], elevs: number[], covers: number[], gen?: number): Promise<unknown>;
  canvasRgbaToLuma?(ints: number[], rgbaBytes: Uint8Array, gen?: number): Promise<unknown>;
  canvasPackOpticalMasks?(ints: number[], horizonBytes: Uint8Array, gridsBytes: Uint8Array, gen?: number): Promise<unknown>;
  buildFarLights?(inputBytes: Uint8Array): Promise<unknown>;
  selectFarBuildings?(inputBytes: Uint8Array): Promise<unknown>;
  selectLandmarks?(inputBytes: Uint8Array): Promise<unknown>;
  buildPontoons?(inputBytes: Uint8Array): Promise<unknown>;
  packBuildingMesh?(inputBytes: Uint8Array): Promise<unknown>;
  packBuildingVerts?(inputBytes: Uint8Array): Promise<unknown>;
  refineNearWalls?(inputBytes: Uint8Array): Promise<unknown>;
  decodeFarDem?(inputBytes: Uint8Array): Promise<unknown>;
  rasterNearGround?(inputBytes: Uint8Array): Promise<unknown>;
  raymarchFarHorizonRing?(inputBytes: Uint8Array): Promise<unknown>;
  photoCvOp?(inputBytes: Uint8Array): unknown;
  buildCityLightPoints?(ints: number[], scalars: number[], mapBytes: Uint8Array, occBytes: Uint8Array, gen?: number): Promise<unknown>;
  bakeGlobalCloudGrid?(ints: number[], scalars: number[], samples: number[]): unknown;
  bakeGlobalCloudGridAsync?(ints: number[], scalars: number[], samples: number[]): Promise<unknown>;
  buildRegionalTerrainMesh?(ints: number[], scalars: number[], demRgbaBytes: Uint8Array): unknown;
  buildRegionalTerrainMeshAsync?(ints: number[], scalars: number[], demRgbaBytes: Uint8Array): Promise<unknown>;
  cityRasterAsync?(ints: number[], polyBytes: Uint8Array, roadBytes: Uint8Array): Promise<unknown>;
  buildGlobalWindAtlas?(year: number): unknown;
  buildGlobalWindAtlasAsync?(year: number): Promise<unknown>;
  connectedSeaMask?(size: number, rgbaBytes: Uint8Array): unknown;
  connectedSeaMaskAsync?(size: number, rgbaBytes: Uint8Array): Promise<unknown>;
  arHorizonProfile?(ints: number[], scalars: number[], fineRgba: Uint8Array, coarseRgba: Uint8Array): unknown;
  arHorizonProfileAsync?(ints: number[], scalars: number[], fineRgba: Uint8Array, coarseRgba: Uint8Array): Promise<unknown>;
  rasterizeUrbanMaskFromPbf?(ints: number[], scalars: number[], tileMeta: number[], tileBytes: Uint8Array, gen?: number): Promise<unknown>;
  assimilateMacroRing?(ints: number[], scalars: number[], stations: number[], ring: number[]): unknown;
  assimilateMacroRingAsync?(ints: number[], scalars: number[], stations: number[], ring: number[]): Promise<unknown>;
}

const ExpoNative = loadExpoNative();
if (!ExpoNative) {
  void initNativeBakeWasm();
}
let testBackendOverride: NativeBakeNative | null = null;
function getBackend(): NativeBakeNative | null {
  if (testBackendOverride) return testBackendOverride;
  return ExpoNative ?? (getWasmNativeBake() as NativeBakeNative | null);
}
async function getBackendAsync(): Promise<NativeBakeNative | null> {
  if (testBackendOverride) return testBackendOverride;
  if (ExpoNative) return ExpoNative;
  const ready = getWasmNativeBake();
  if (ready) return ready as NativeBakeNative;
  return (await initNativeBakeWasm()) as NativeBakeNative | null;
}

// ── 세대 번호 기반 취소 토큰 (C++ std::atomic<uint64_t> / Kotlin latest-wins 동기화) ──
export const BAKE_CHANNEL = {
  weather: 0,
  wave: 1,
  canvas: 2,
  buildings: 3,
  dem: 4,
  urban: 5,
} as const;
export type BakeChannelName = keyof typeof BAKE_CHANNEL;
const ALL_BAKE_CHANNELS: readonly BakeChannelName[] = ['weather', 'wave', 'canvas', 'buildings', 'dem', 'urban'];

let globalGenSeq = 0;
const jsChannelGen: Record<BakeChannelName, number> = {
  weather: 0,
  wave: 0,
  canvas: 0,
  buildings: 0,
  dem: 0,
  urban: 0,
};

function syncBackendGen(ch: BakeChannelName, gen: number): number {
  const b = getBackend();
  if (typeof b?.cancelGeneration === 'function') {
    try {
      const nativeCur = b.cancelGeneration(BAKE_CHANNEL[ch], gen);
      if (Number.isFinite(nativeCur) && nativeCur > jsChannelGen[ch]) {
        jsChannelGen[ch] = nativeCur;
        if (nativeCur > globalGenSeq) globalGenSeq = nativeCur;
      }
      return jsChannelGen[ch];
    } catch {
      /* 네이티브 구버전 무시 */
    }
  }
  return jsChannelGen[ch];
}

/** 현재 채널의 최신 세대 번호를 돌려줍니다. */
export function getNativeBakeGen(ch: BakeChannelName): number {
  return jsChannelGen[ch];
}

/** 주어진 세대가 이미 더 새 세대에 의해 밀려났는지(구세대) 확인합니다. */
export function isNativeBakeGenStale(ch: BakeChannelName, gen?: number): boolean {
  return gen !== undefined && gen > 0 && jsChannelGen[ch] > gen;
}

/** 지정한 채널(들)의 세대를 1 올려 진행 중인 C++ 작업을 즉시 중단시키고 새 세대 번호를 돌려줍니다. */
export function nextNativeBakeGen(channels: BakeChannelName | readonly BakeChannelName[]): number {
  const list = typeof channels === 'string' ? [channels] : channels;
  const next = ++globalGenSeq;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (next > jsChannelGen[ch]) jsChannelGen[ch] = next;
    syncBackendGen(ch, next);
  }
  return next;
}

/** 지정한 채널의 세대를 최소 gen 이상으로 맞춥니다(같은 세대 재호출 시 자가 취소 없음). */
export function syncNativeBakeGen(ch: BakeChannelName, gen: number): number {
  if (gen > globalGenSeq) globalGenSeq = gen;
  if (gen > jsChannelGen[ch]) jsChannelGen[ch] = gen;
  return syncBackendGen(ch, gen);
}

/** 지정한 채널(들)의 진행 중 네이티브 작업을 즉시 취소합니다. */
export function cancelNativeBake(channels: BakeChannelName | readonly BakeChannelName[]): number {
  return nextNativeBakeGen(channels);
}

/** 모든 네이티브 굽기·캔버스 채널의 진행 중 작업을 취소합니다. */
export function cancelAllNativeBakes(): number {
  return nextNativeBakeGen(ALL_BAKE_CHANNELS);
}

/** 호출 시점의 유효 세대를 결정합니다. 이미 구세대이면 null(즉시 폐기), gen<=0 이면 -1(비보호). */
function resolveActiveGen(ch: BakeChannelName, gen?: number): number | null {
  if (gen !== undefined && gen <= 0) return -1;
  if (gen !== undefined && gen > 0) {
    if (gen < jsChannelGen[ch]) return null;
    const latest = syncNativeBakeGen(ch, gen);
    if (latest > gen) return null;
    return gen;
  }
  return nextNativeBakeGen(ch);
}

function packGenLoHi(gen: number): [number, number] {
  if (gen < 0) return [-1, -1];
  const g = Math.floor(gen);
  const lo = g | 0;
  const hi = Math.floor(g / 4294967296) | 0;
  return [lo, hi];
}

/** 단위 검증 전용: 테스트용 모의 백엔드를 주입하고 세대 카운터를 초기화합니다. */
export function __setNativeBakeBackendForTest(mock: NativeBakeNative | null): void {
  testBackendOverride = mock;
  globalGenSeq = 0;
  for (const ch of ALL_BAKE_CHANNELS) jsChannelGen[ch] = 0;
}

export function isNativeBakeAvailable(): boolean { return getBackend() !== null; }
export function hasNativeWaveBakeProfile(): boolean { return typeof getBackend()?.waveBakeProfile === 'function'; }
export function hasNativeFarSunMap(): boolean { return typeof getBackend()?.farSunMap === 'function'; }
export function nativeBakeInfo(): string { const b = getBackend(); return b ? b.info() : 'unavailable'; }
export async function nativeBakeBench(size = 512): Promise<{ oneMs: number; manyMs: number; check: number } | null> {
  const b = await getBackendAsync();
  if (!b) return null;
  const r = await b.bench(size);
  return { oneMs: r[0], manyMs: r[1], check: r[2] };
}

function toBytes(res: unknown, expectedByteLen: number): Uint8Array | null {
  let bytes: Uint8Array | null = null;
  if (res instanceof Uint8Array) bytes = res;
  else if (res instanceof ArrayBuffer) bytes = new Uint8Array(res);
  else if (ArrayBuffer.isView(res)) bytes = new Uint8Array((res as ArrayBufferView).buffer, (res as ArrayBufferView).byteOffset, (res as ArrayBufferView).byteLength);
  else if (Array.isArray(res)) bytes = Uint8Array.from(res as number[]);
  if (!bytes || bytes.length !== expectedByteLen) return null;
  return bytes;
}

/** 받은 바이트를 정렬된 float32 n 칸으로. 모양이 틀리면 null. */
function toFloat32(res: unknown, n: number): Float32Array | null {
  const bytes = toBytes(res, n * 4);
  if (!bytes) return null;
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

/** 판구름 원시장 S×S(float32). 모듈이 없거나 취소/실패하면 null — 호출한 쪽이 JS 로 계산합니다. */
export async function nativeStratiformRaw(
  S: number, tileKm: number, seed: number, su: number, sv: number, dzKm: number, flowN: number, wu: number, wv: number,
  gen?: number,
): Promise<Float32Array | null> {
  const b = await getBackendAsync();
  if (!b) return null;
  const activeGen = resolveActiveGen('weather', gen);
  if (activeGen === null) return null;
  try {
    const raw = await b.stratiform(S, [tileKm, seed, su, sv, dzKm, flowN, wu, wv], activeGen);
    if (activeGen > 0 && jsChannelGen.weather !== activeGen) return null;
    return toFloat32(raw, S * S);
  } catch {
    return null;
  }
}

/** 권운 원시장 S×S(float32). 모듈이 없거나 취소/실패하면 null. */
export async function nativeCirrusRaw(
  S: number, tileKm: number, seed: number, su: number, sv: number, dzKm: number, flowN: number, wu: number, wv: number, fbDeg: number, veil: number,
  gen?: number,
): Promise<Float32Array | null> {
  const b = await getBackendAsync();
  if (!b?.cirrus) return null;
  const activeGen = resolveActiveGen('weather', gen);
  if (activeGen === null) return null;
  try {
    const raw = await b.cirrus(S, [tileKm, seed, su, sv, dzKm, flowN, wu, wv, fbDeg, veil], activeGen);
    if (activeGen > 0 && jsChannelGen.weather !== activeGen) return null;
    return toFloat32(raw, S * S);
  } catch {
    return null;
  }
}

export interface NativeWeatherBakeOut {
  rgba: Uint8Array;
  bakedMask: number;
  s90: number;
  hoursUsed: number;
  umax: number;
}

/** 통합 날씨 RGBA 굽기 (S×S×4 + 메타 25바이트). 실패/취소/미지원 시 null. */
export async function nativeBakeWeatherRaw(
  S: number, scalars: number[], layerSpecs: number[], gen?: number,
): Promise<NativeWeatherBakeOut | null> {
  const b = await getBackendAsync();
  if (!b?.bakeWeather) return null;
  const activeGen = resolveActiveGen('weather', gen);
  if (activeGen === null) return null;
  try {
    const rgbaLen = S * S * 4;
    const res = await b.bakeWeather(S, scalars, layerSpecs, activeGen);
    if (activeGen > 0 && jsChannelGen.weather !== activeGen) return null;
    const raw = toBytes(res, rgbaLen + 25);
    if (!raw) return null;
    const rgba = new Uint8Array(rgbaLen);
    rgba.set(raw.subarray(0, rgbaLen));
    const bakedMask = raw[rgbaLen];
    const metaCopy = new Uint8Array(24);
    metaCopy.set(raw.subarray(rgbaLen + 1, rgbaLen + 25));
    const meta = new Float64Array(metaCopy.buffer);
    return { rgba, bakedMask, s90: meta[0], hoursUsed: meta[1], umax: meta[2] };
  } catch {
    return null;
  }
}

export interface NativeWaveSetup {
  n: number;
  nz: number;
  half: number;
  zb: number;
  zMin: number;
  zMax: number;
  nWarp: number;
  nAll: number;
  wKx: Float64Array;
  wKy: Float64Array;
  wKz: Float64Array;
  wPh: Float64Array;
  wPhWarp: Float64Array;
  wEx: Float64Array;
  wEy: Float64Array;
  wEz: Float64Array;
  wAmp: Float64Array;
}

function packWaveModes(setup: NativeWaveSetup): number[] {
  const { nWarp, nAll, wKx, wKy, wKz, wPh, wPhWarp, wEx, wEy, wEz, wAmp } = setup;
  const modes: number[] = new Array(nWarp * 9 + (nAll - nWarp) * 5);
  let idx = 0;
  for (let m = 0; m < nWarp; m++) {
    modes[idx++] = wKx[m]; modes[idx++] = wKy[m]; modes[idx++] = wKz[m];
    modes[idx++] = wPh[m]; modes[idx++] = wAmp[m];
    modes[idx++] = wPhWarp[m]; modes[idx++] = wEx[m]; modes[idx++] = wEy[m]; modes[idx++] = wEz[m];
  }
  for (let m = nWarp; m < nAll; m++) {
    modes[idx++] = wKx[m]; modes[idx++] = wKy[m]; modes[idx++] = wKz[m];
    modes[idx++] = wPh[m]; modes[idx++] = wAmp[m];
  }
  return modes;
}

/** 3D 구름 파동장 원시 볼륨(packed float32 n*n*(nz+1)). 실패/취소/미지원 시 null. */
export async function nativeWaveRaw(setup: NativeWaveSetup, gen?: number): Promise<Float32Array | null> {
  const b = await getBackendAsync();
  if (!b?.wave) return null;
  const activeGen = resolveActiveGen('wave', gen);
  if (activeGen === null) return null;
  try {
    const { n, nz, half, zb, zMin, zMax, nWarp, nAll } = setup;
    const res = await b.wave([n, nz, nWarp, nAll], [half, zb, zMin, zMax], packWaveModes(setup), activeGen);
    if (activeGen > 0 && jsChannelGen.wave !== activeGen) return null;
    return toFloat32(res, n * n * (nz + 1));
  } catch {
    return null;
  }
}

export interface NativeWaveProfileOut {
  half16: Uint16Array;
  vMin: number;
  vMax: number;
  coverMeasured: number;
  colMean: number;
}

/**
 * 3D 구름 파동장 프로파일 모드 전체 굽기(원시파동 + mix3d·skew + 문턱 + 3D흐림 + 구멍메우기 + half16 + colMean).
 * JS 메인 스레드 보켈 루프 없이 최종 Data3DTexture 용 Uint16Array 와 통계만 반환합니다.
 */
export async function nativeWaveBakeProfile(
  setup: NativeWaveSetup,
  params: {
    cover: number; chi: number; edge: number; mix3d: number;
    smoothM: number; smoothZ: number; fillM: number; baseM: number; thickM: number;
    profile: { zM: number; cover: number }[];
  },
  gen?: number,
): Promise<NativeWaveProfileOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.waveBakeProfile !== 'function') return null;
  const profLen = params.profile.length;
  if (profLen <= 0) return null;
  const activeGen = resolveActiveGen('wave', gen);
  if (activeGen === null) return null;
  try {
    const { n, nz, half, zb, zMin, zMax, nWarp, nAll } = setup;
    const scalars = [
      half, zb, zMin, zMax,
      params.cover, params.chi, params.edge, params.mix3d,
      params.smoothM, params.smoothZ, params.fillM, params.baseM, params.thickM,
    ];
    const profArr: number[] = new Array(profLen * 2);
    for (let i = 0; i < profLen; i++) {
      profArr[i * 2] = params.profile[i].zM;
      profArr[i * 2 + 1] = params.profile[i].cover;
    }
    const halfBytes = n * n * nz * 2;
    const res = await b.waveBakeProfile([n, nz, nWarp, nAll, profLen], scalars, packWaveModes(setup), profArr, activeGen);
    if (activeGen > 0 && jsChannelGen.wave !== activeGen) return null;
    const raw = toBytes(res, halfBytes + 32);
    if (!raw) return null;
    const halfCopy = new Uint8Array(halfBytes);
    halfCopy.set(raw.subarray(0, halfBytes));
    const half16 = new Uint16Array(halfCopy.buffer);
    const metaCopy = new Uint8Array(32);
    metaCopy.set(raw.subarray(halfBytes, halfBytes + 32));
    const meta = new Float64Array(metaCopy.buffer);
    return {
      half16,
      vMin: meta[0],
      vMax: meta[1],
      coverMeasured: meta[2],
      colMean: meta[3],
    };
  } catch {
    return null;
  }
}

/** 거시 운량 격자(Barnes 2-pass, 3밴드 동시 → RGBA8 n*n*4, 동기 JSI). 미지원/실패 시 null. */
export function nativeBarnesMacroSync(
  n: number,
  cellKm: number,
  bands: {
    low?: Array<{ xKm: number; yKm: number; cover: number }>;
    mid?: Array<{ xKm: number; yKm: number; cover: number }>;
    high?: Array<{ xKm: number; yKm: number; cover: number }>;
  },
  gamma = 0.35,
  sigmaMinKm = 6,
  sigmaFactor = 0.6,
): Uint8Array | null {
  const b = getBackend();
  if (typeof b?.barnesMacro !== 'function') return null;
  try {
    const low = bands.low ?? [];
    const mid = bands.mid ?? [];
    const high = bands.high ?? [];
    const samples: number[] = new Array((low.length + mid.length + high.length) * 3);
    let idx = 0;
    for (const arr of [low, mid, high]) {
      for (let i = 0; i < arr.length; i++) {
        const s = arr[i];
        samples[idx++] = s.xKm;
        samples[idx++] = s.yKm;
        samples[idx++] = s.cover;
      }
    }
    const raw = toBytes(b.barnesMacro([n, low.length, mid.length, high.length], [cellKm, gamma, sigmaMinKm, sigmaFactor], samples), n * n * 4);
    if (!raw) return null;
    const rgba = new Uint8Array(raw.length);
    rgba.set(raw);
    return rgba;
  } catch {
    return null;
  }
}

/** 거시 운량 격자(Barnes 2-pass, 3밴드 동시 → RGBA8 n*n*4, 비동기 워커 스레드). 미지원 시 동기 폴백. */
export async function nativeBarnesMacroAsync(
  n: number,
  cellKm: number,
  bands: {
    low?: Array<{ xKm: number; yKm: number; cover: number }>;
    mid?: Array<{ xKm: number; yKm: number; cover: number }>;
    high?: Array<{ xKm: number; yKm: number; cover: number }>;
  },
  gamma = 0.35,
  sigmaMinKm = 6,
  sigmaFactor = 0.6,
): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.barnesMacroAsync !== 'function') {
    return nativeBarnesMacroSync(n, cellKm, bands, gamma, sigmaMinKm, sigmaFactor);
  }
  try {
    const low = bands.low ?? [];
    const mid = bands.mid ?? [];
    const high = bands.high ?? [];
    const samples: number[] = new Array((low.length + mid.length + high.length) * 3);
    let idx = 0;
    for (const arr of [low, mid, high]) {
      for (let i = 0; i < arr.length; i++) {
        const s = arr[i];
        samples[idx++] = s.xKm;
        samples[idx++] = s.yKm;
        samples[idx++] = s.cover;
      }
    }
    const raw = toBytes(await b.barnesMacroAsync([n, low.length, mid.length, high.length], [cellKm, gamma, sigmaMinKm, sigmaFactor], samples), n * n * 4);
    if (!raw) return null;
    const rgba = new Uint8Array(raw.length);
    rgba.set(raw);
    return rgba;
  } catch {
    return null;
  }
}

export interface NativeFarSunOut {
  half16: Uint16Array;
  meanT: [number, number, number, number];
  centerT: [number, number, number, number];
}

/** 먼 거리 햇빛 가림 지도(FarSunMap, 동기 JSI → half16 RGBA + meanT/centerT). 미지원/실패 시 null. */
export function nativeFarSunMapSync(
  n: number,
  gn: number,
  extentKm: number,
  nearKm: number,
  maxKm: number,
  stepKm: number,
  sunAzDeg: number,
  sunAltDeg: number,
  bands: Record<'low' | 'mid' | 'high', [number, number]>,
  ring: Partial<Record<'low' | 'mid' | 'high', Array<{ distance: number; azimuthOffset: number; cover: number }>>>,
  obsCover?: Partial<Record<'low' | 'mid' | 'high', number>>,
): NativeFarSunOut | null {
  const b = getBackend();
  if (typeof b?.farSunMap !== 'function') return null;
  try {
    const low = ring.low ?? [];
    const mid = ring.mid ?? [];
    const high = ring.high ?? [];
    const pts: number[] = new Array((low.length + mid.length + high.length) * 3);
    let idx = 0;
    for (const arr of [low, mid, high]) {
      for (let i = 0; i < arr.length; i++) {
        const p = arr[i];
        pts[idx++] = p.distance;
        pts[idx++] = p.azimuthOffset;
        pts[idx++] = p.cover;
      }
    }
    const scalars = [
      extentKm, nearKm, maxKm, stepKm, sunAzDeg, sunAltDeg,
      bands.low[0], bands.low[1], bands.mid[0], bands.mid[1], bands.high[0], bands.high[1],
      obsCover?.low ?? 0, obsCover?.mid ?? 0, obsCover?.high ?? 0,
    ];
    const halfBytes = n * n * 4 * 2;
    const raw = toBytes(b.farSunMap([n, gn, low.length, mid.length, high.length], scalars, pts), halfBytes + 64);
    if (!raw) return null;
    const halfCopy = new Uint8Array(halfBytes);
    halfCopy.set(raw.subarray(0, halfBytes));
    const half16 = new Uint16Array(halfCopy.buffer);
    const metaCopy = new Uint8Array(64);
    metaCopy.set(raw.subarray(halfBytes, halfBytes + 64));
    const meta = new Float64Array(metaCopy.buffer);
    return {
      half16,
      meanT: [meta[0], meta[1], meta[2], meta[3]],
      centerT: [meta[4], meta[5], meta[6], meta[7]],
    };
  } catch {
    return null;
  }
}

/** 먼 거리 햇빛 가림 지도(FarSunMap, 비동기 워커 스레드 → half16 RGBA + meanT/centerT). 미지원 시 동기 폴백. */
export async function nativeFarSunMapAsync(
  n: number,
  gn: number,
  extentKm: number,
  nearKm: number,
  maxKm: number,
  stepKm: number,
  sunAzDeg: number,
  sunAltDeg: number,
  bands: Record<'low' | 'mid' | 'high', [number, number]>,
  ring: Partial<Record<'low' | 'mid' | 'high', Array<{ distance: number; azimuthOffset: number; cover: number }>>>,
  obsCover?: Partial<Record<'low' | 'mid' | 'high', number>>,
): Promise<NativeFarSunOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.farSunMapAsync !== 'function') {
    return nativeFarSunMapSync(n, gn, extentKm, nearKm, maxKm, stepKm, sunAzDeg, sunAltDeg, bands, ring, obsCover);
  }
  try {
    const low = ring.low ?? [];
    const mid = ring.mid ?? [];
    const high = ring.high ?? [];
    const pts: number[] = new Array((low.length + mid.length + high.length) * 3);
    let idx = 0;
    for (const arr of [low, mid, high]) {
      for (let i = 0; i < arr.length; i++) {
        const p = arr[i];
        pts[idx++] = p.distance;
        pts[idx++] = p.azimuthOffset;
        pts[idx++] = p.cover;
      }
    }
    const scalars = [
      extentKm, nearKm, maxKm, stepKm, sunAzDeg, sunAltDeg,
      bands.low[0], bands.low[1], bands.mid[0], bands.mid[1], bands.high[0], bands.high[1],
      obsCover?.low ?? 0, obsCover?.mid ?? 0, obsCover?.high ?? 0,
    ];
    const halfBytes = n * n * 4 * 2;
    const raw = toBytes(await b.farSunMapAsync([n, gn, low.length, mid.length, high.length], scalars, pts), halfBytes + 64);
    if (!raw) return null;
    const halfCopy = new Uint8Array(halfBytes);
    halfCopy.set(raw.subarray(0, halfBytes));
    const half16 = new Uint16Array(halfCopy.buffer);
    const metaCopy = new Uint8Array(64);
    metaCopy.set(raw.subarray(halfBytes, halfBytes + 64));
    const meta = new Float64Array(metaCopy.buffer);
    return {
      half16,
      meanT: [meta[0], meta[1], meta[2], meta[3]],
      centerT: [meta[4], meta[5], meta[6], meta[7]],
    };
  } catch {
    return null;
  }
}

/** 워커에 보낼 만큼 큰 것(이보다 작으면 오가는 값이 더 듦) */
const ZIP_WORKER_MIN_BYTES = 64 * 1024;

/**
 * 웹 압축 · 풀기. 브라우저 내장 압축은 부른 스레드에서 돌므로 큰 것은 전용 워커에 맡기고(zipWorker.ts), 작은 것 · 워커를 못 쓰는 곳만 여기서 합니다.
 * 없는 환경(RN Hermes)이나 실패는 null.
 */
async function pipeThroughStream(kind: 'gzip' | 'gunzip', bytes: Uint8Array, give = false): Promise<Uint8Array | null> {
  if (bytes.byteLength >= ZIP_WORKER_MIN_BYTES) {
    const done = await zipInWorker(kind, bytes, give);
    if (done || bytes.byteLength === 0) return done;
  }
  const g = globalThis as { CompressionStream?: typeof CompressionStream; DecompressionStream?: typeof DecompressionStream };
  const Ctor = kind === 'gzip' ? g.CompressionStream : g.DecompressionStream;
  if (typeof Ctor !== 'function' || typeof Blob === 'undefined' || typeof Response === 'undefined') return null;
  try {
    const out = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new Ctor('gzip'));
    return new Uint8Array(await new Response(out).arrayBuffer());
  } catch {
    return null;
  }
}

/** 별도 스레드 GZIP 압축(Android java.util.zip · 웹 전용 워커). `give` 면 웹에서 버퍼를 복사 없이 넘겨 srcBytes 가 비게 됨(큰 것 · 다시 안 쓸 것만). 미지원/실패 시 null — 호출 측에서 fflate 폴백. */
export async function nativeGzipAsync(srcBytes: Uint8Array, give = false): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.gzipAsync !== 'function') return pipeThroughStream('gzip', srcBytes, give);
  try {
    const raw = toRawBytes(await b.gzipAsync(srcBytes));
    if (!raw) return null;
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    return copy;
  } catch {
    return null;
  }
}

/** 별도 스레드 GZIP 해제(Android java.util.zip · 웹 전용 워커). 미지원/실패 시 null — 호출 측에서 fflate 폴백. */
export async function nativeGunzipAsync(gzBytes: Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.gunzipAsync !== 'function') return pipeThroughStream('gunzip', gzBytes);
  try {
    const raw = toRawBytes(await b.gunzipAsync(gzBytes));
    if (!raw) return null;
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    return copy;
  } catch {
    return null;
  }
}

export interface NativeBuildingMeshOut {
  positions: Float32Array;
  normals: Float32Array;
  groundPos: Float32Array;
  wallCoords: Float32Array;
  styles: Float32Array;
  pick: {
    count: number;
    cx: Float32Array;
    cz: Float32Array;
    topH: Float32Array;
    botH: Float32Array;
    rad: Float32Array;
    ringStart: Uint32Array;
    ring: Float32Array;
  };
  buildingCount: number;
  vertexCount: number;
}

async function bytesFrom(call: (b: Uint8Array) => Promise<unknown>, input: Uint8Array): Promise<Uint8Array | null> {
  try {
    const res = await call(input);
    if (res instanceof Uint8Array) return res;
    if (res instanceof ArrayBuffer) return new Uint8Array(res);
    return ArrayBuffer.isView(res) ? new Uint8Array(res.buffer, res.byteOffset, res.byteLength) : null;
  } catch {
    return null;
  }
}

/** 고가 · 다리 · 램프 메시(deck_mesh_bake.h). 입력 만들기도 비싸므로 핵이 있을 때만 pack 을 부름. 미지원 · 실패 시 null */
export async function nativeBuildDeckMesh(pack: () => Float64Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildDeckMesh !== 'function') return null;
  const input = pack();
  return bytesFrom((v) => b.buildDeckMesh!(v), new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
}

/** 미리 만든 건물 타일들 → 그래픽카드용 정점(baked_buildings.h). 미지원 · 실패 시 null */
export async function nativeBuildBakedBuildings(input: Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  return typeof b?.buildBakedBuildings === 'function' ? bytesFrom((v) => b.buildBakedBuildings!(v), input) : null;
}

/** 도로 메시 · 도로 지도(road_mesh_bake.h). 핵이 있을 때만 pack 을 부름. 미지원 · 실패 시 null */
export async function nativeBuildRoads(pack: () => Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildRoads !== 'function') return null;
  const res = await bytesFrom((v) => b.buildRoads!(v), pack());
  return res?.byteLength ? res : null;
}

export function nativeCanRefineNearWalls(): boolean {
  return typeof getBackend()?.refineNearWalls === 'function';
}
/** 가까운 벽 다듬기(near_walls_bake.h). 핵이 준비되지 않았으면 곧바로 null(부른 쪽이 그 자리에서 JS 로). 입력 버퍼는 넘겨 버림. 실패하면 null 로 풀림 */
export function nativeRefineNearWalls(pack: () => Uint8Array): Promise<Uint8Array | null> | null {
  const b = nativeCanRefineNearWalls() ? getBackend() : null;
  return b ? bytesFrom((v) => b.refineNearWalls!(v), pack()) : null;
}

/** 먼 땅 고도 타일 풀기 · 잇기 · 바다 가르기(far_dem_bake.h). 입력 버퍼는 넘겨 버림(다시 쓰지 말 것). 미지원 · 실패 시 null */
export async function nativeDecodeFarDem(pack: () => Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.decodeFarDem !== 'function') return null;
  const res = await bytesFrom((v) => b.decodeFarDem!(v), pack());
  return res?.byteLength ? res : null;
}

/** 근경 정밀 지면(건물거리·광장SDF·보행로SDF) C++/WASM 래스터화(near_ground_bake.h). 미지원·실패 시 null */
export async function nativeRasterNearGround(pack: () => Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.rasterNearGround !== 'function') return null;
  const res = await bytesFrom((v) => b.rasterNearGround!(v), pack());
  return res?.byteLength ? res : null;
}

/** 초원거리 지평선(15~150 km) DEM 레이마칭 C++/WASM 커널(far_horizon_bake.h). 미지원·실패 시 null */
export async function nativeRaymarchFarHorizonRing(pack: () => Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.raymarchFarHorizonRing !== 'function') return null;
  const res = await bytesFrom((v) => b.raymarchFarHorizonRing!(v), pack());
  return res?.byteLength ? res : null;
}

/** 사진/AR 컴퓨터비전 핫루프 동기 C++/WASM 커널(photo_cv_bake.h). 미준비·실패 시 null(JS 폴백) */
export function nativePhotoCvOpSync(pack: () => Uint8Array): Uint8Array | null {
  const b = getBackend();
  if (typeof b?.photoCvOp !== 'function') return null;
  try {
    const res = b.photoCvOp(pack());
    if (res instanceof Uint8Array) return res.byteLength ? res : null;
    if (res instanceof ArrayBuffer) return res.byteLength ? new Uint8Array(res) : null;
    if (ArrayBuffer.isView(res)) return res.byteLength ? new Uint8Array(res.buffer, res.byteOffset, res.byteLength) : null;
    return null;
  } catch {
    return null;
  }
}

/** 건물 메시를 저장용(BLM2)으로 싸는 조각 하나(building_pack_bake.h). 핵이 있을 때만 pack 을 부르고 그 버퍼는 넘겨 버림(다시 쓰지 말 것). 미지원 · 실패 시 null */
export async function nativePackBuildingMesh(pack: () => Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.packBuildingMesh !== 'function') return null;
  const res = await bytesFrom((v) => b.packBuildingMesh!(v), pack());
  return res?.byteLength ? res : null;
}

/** buildMergedBuildingsPacked 의 결과를 배열들로. 버퍼는 복사해 정렬을 맞춤. 깨졌거나 비면 null */
function unpackBuildings(bytes: Uint8Array | null): NativeBuildingMeshOut | null {
  if (!bytes || bytes.length < 16) return null;
  const aligned = new Uint8Array(bytes.length);
  aligned.set(bytes);
  const buf = aligned.buffer;
  const hdr = new Uint32Array(buf, 0, 4);
  const buildingCount = hdr[0];
  const vertexCount = hdr[1];
  const totalRingPts = hdr[2];
  if (buildingCount === 0 || vertexCount === 0) return null;
  const expected = 16 + vertexCount * 13 * 4 + buildingCount * 5 * 4 + (buildingCount + 1) * 4 + totalRingPts * 2 * 4;
  if (bytes.length !== expected) return null;
  let off = 16;
  const f32 = (len: number) => { const a = new Float32Array(buf, off, len); off += len * 4; return a; };
  const u32 = (len: number) => { const a = new Uint32Array(buf, off, len); off += len * 4; return a; };
  const positions = f32(vertexCount * 3);
  const normals = f32(vertexCount * 3);
  const groundPos = f32(vertexCount * 2);
  const wallCoords = f32(vertexCount * 4);
  const styles = f32(vertexCount);
  const cx = f32(buildingCount);
  const cz = f32(buildingCount);
  const topH = f32(buildingCount);
  const botH = f32(buildingCount);
  const rad = f32(buildingCount);
  const ringStart = u32(buildingCount + 1);
  const ring = f32(totalRingPts * 2);
  return {
    positions,
    normals,
    groundPos,
    wallCoords,
    styles,
    pick: { count: buildingCount, cx, cz, topH, botH, rad, ringStart, ring },
    buildingCount,
    vertexCount,
  };
}

/**
 * 받은 타일 바이트 → 가까운 건물의 메시 · 정수 정점 · 다듬은 벽(near_buildings_bake.h 의 출력 그대로, 4바이트 정렬).
 * 핵이 있을 때만 pack 을 부르고 그 버퍼는 넘겨 버림(다시 쓰지 말 것). 안드로이드는 결과가 커서(100 MB 안팎) 자바 메모리를 거치지 않고
 * 핵에 둔 채 크기만 돌려받아, 여기서 잡은 버퍼에 바로 옮겨 적습니다. 미지원 · 실패 시 null
 */
export async function nativeBuildNearBuildings(pack: () => Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildNearBuildings !== 'function') return null;
  try {
    const res = await b.buildNearBuildings(pack());
    if (Array.isArray(res) && b.takeHeld) {
      const out = new Uint8Array(res[1]);
      return b.takeHeld(res[0], out) ? out : null;
    }
    return res instanceof Uint8Array ? (res.byteOffset % 4 ? res.slice() : res) : null;
  } catch {
    return null;
  }
}

/** 주변 건물 3D 병합 기하 + PickIndex 생성(백그라운드 C++ 멀티스레드). 미지원/취소/실패 시 null. */
export async function nativeBuildBuildings(
  elemCount: number,
  centerLat: number,
  centerLon: number,
  maxRadiusM: number,
  elemMeta: Float64Array,
  elemCoords: Float64Array,
  gen?: number,
): Promise<NativeBuildingMeshOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildBuildings !== 'function' || elemCount <= 0) return null;
  const activeGen = resolveActiveGen('buildings', gen);
  if (activeGen === null) return null;
  try {
    const metaBytes = new Uint8Array(elemMeta.buffer, elemMeta.byteOffset, elemMeta.byteLength);
    const coordBytes = new Uint8Array(elemCoords.buffer, elemCoords.byteOffset, elemCoords.byteLength);
    const res = await b.buildBuildings(elemCount, [centerLat, centerLon, maxRadiusM], metaBytes, coordBytes, activeGen);
    if (activeGen > 0 && jsChannelGen.buildings !== activeGen) return null;
    let bytes: Uint8Array | null = null;
    if (res instanceof Uint8Array) bytes = res;
    else if (res instanceof ArrayBuffer) bytes = new Uint8Array(res);
    else if (ArrayBuffer.isView(res)) bytes = new Uint8Array((res as ArrayBufferView).buffer, (res as ArrayBufferView).byteOffset, (res as ArrayBufferView).byteLength);
    return unpackBuildings(bytes);
  } catch {
    return null;
  }
}

/** 512x512 건물 높이장 텍스처 스캔라인 래스터화(동기 JSI, 제로-박싱). 미지원/실패 시 null. */
export function nativeBuildingHeightTexSync(
  count: number,
  size: number,
  halfM: number,
  topH: Float32Array,
  ringStart: Uint32Array,
  ring: Float32Array,
): Uint8Array | null {
  const b = getBackend();
  if (typeof b?.buildingHeightTex !== 'function' || count <= 0) return null;
  try {
    const topHB = new Uint8Array(topH.buffer, topH.byteOffset, topH.byteLength);
    const rsB = new Uint8Array(ringStart.buffer, ringStart.byteOffset, ringStart.byteLength);
    const ringB = new Uint8Array(ring.buffer, ring.byteOffset, ring.byteLength);
    const raw = toBytes(b.buildingHeightTex(count, size, halfM, topHB, rsB, ringB), size * size * 4);
    if (!raw) return null;
    const rgba = new Uint8Array(raw.length);
    rgba.set(raw);
    return rgba;
  } catch {
    return null;
  }
}

/** nativeBuildingHeightTexSync 와 같은 결과를 별도 스레드에서. 미지원/실패 시 null. */
export async function nativeBuildingHeightTexAsync(
  count: number, size: number, halfM: number, topH: Float32Array, ringStart: Uint32Array, ring: Float32Array,
): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildingHeightTexAsync !== 'function' || count <= 0) return null;
  const u8 = (a: Float32Array | Uint32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  try {
    return toBytes(await b.buildingHeightTexAsync(count, size, halfM, u8(topH), u8(ringStart), u8(ring)), size * size * 4);
  } catch {
    return null;
  }
}

function toRawBytes(res: unknown): Uint8Array | null {
  if (res instanceof Uint8Array) return res;
  if (res instanceof ArrayBuffer) return new Uint8Array(res);
  if (ArrayBuffer.isView(res)) return new Uint8Array((res as ArrayBufferView).buffer, (res as ArrayBufferView).byteOffset, (res as ArrayBufferView).byteLength);
  if (Array.isArray(res)) return Uint8Array.from(res as number[]);
  return null;
}

const EMPTY_U8 = new Uint8Array(0);

export interface NativeDemFlattenOut {
  rgba: Uint8Array;
  stats: { touched: number; meanDropM: number; maxDropM: number; maxRaiseM: number };
  /** 도로 노면 줄(`roadSurfaceMesh.ts`) — roads 앞에 요청 기록을 붙였을 때만. 옛 네이티브면 없음. */
  solidRoads?: Float32Array;
}

/** DEM 건물/수면/발자국/도로 평탄화(백그라운드 C++ 멀티스레드). 미지원/취소/실패 시 null. */
export async function nativeFlattenDemPatch(args: {
  rgba: Uint8Array;
  n: number;
  tileSpanM: number;
  observerU: number;
  observerV: number;
  coverSize: number;
  coverHalfM: number;
  coverData: Uint8Array;
  water?: Array<{ size: number; halfM: number; data: Uint8Array }>;
  footprints?: Float32Array[];
  pave?: { size: number; halfM: number; data: Uint8Array };
  /** 도로 중심선 묶음(`roadGrade.ts` packRoads). 있으면 pave 대신 씀. 이걸 모르는 옛 네이티브면 pave 로 다시 부름. */
  roads?: Float32Array | null;
  gen?: number;
}): Promise<NativeDemFlattenOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.flattenDemPatch !== 'function') return null;
  const activeGen = resolveActiveGen('dem', args.gen);
  if (activeGen === null) return null;
  try {
    const { rgba, n, tileSpanM, observerU, observerV, coverSize, coverHalfM, coverData, water, footprints, pave } = args;
    const roads = args.roads?.length ? args.roads : null;
    const wList = water ?? [];
    const fpList = footprints ?? [];
    const scalars: number[] = [tileSpanM, observerU, observerV, coverHalfM, pave?.halfM ?? 0];
    let wTotalBytes = 0;
    for (let i = 0; i < wList.length; i++) {
      scalars.push(wList[i].size, wList[i].halfM);
      wTotalBytes += wList[i].size * wList[i].size;
    }
    const waterBytes = wTotalBytes > 0 ? new Uint8Array(wTotalBytes) : EMPTY_U8;
    let wOff = 0;
    for (let i = 0; i < wList.length; i++) {
      const len = wList[i].size * wList[i].size;
      waterBytes.set(wList[i].data.subarray(0, len), wOff);
      wOff += len;
    }
    let fpTotalFloats = 0;
    for (let i = 0; i < fpList.length; i++) fpTotalFloats += fpList[i].length;
    const fpLens = new Uint32Array(fpList.length);
    const fpCoords = new Float32Array(fpTotalFloats);
    let fpOff = 0;
    for (let i = 0; i < fpList.length; i++) {
      fpLens[i] = fpList[i].length;
      fpCoords.set(fpList[i], fpOff);
      fpOff += fpList[i].length;
    }
    const [genLo, genHi] = packGenLoHi(activeGen);
    const ints = [n, coverSize, wList.length, fpList.length, roads ? -roads.length : pave?.size ?? 0, genLo, genHi];
    const res = await b.flattenDemPatch(
      ints, scalars, rgba, coverData, waterBytes,
      new Uint8Array(fpLens.buffer, fpLens.byteOffset, fpLens.byteLength),
      new Uint8Array(fpCoords.buffer, fpCoords.byteOffset, fpCoords.byteLength),
      roads ? new Uint8Array(roads.buffer, roads.byteOffset, roads.byteLength) : pave?.data ?? EMPTY_U8,
    );
    if (activeGen > 0 && jsChannelGen.dem !== activeGen) return null;
    const base = n * n * 4 + (roads ? 20 : 16);
    const extra = roads && roads[0] === 0 ? Math.max(0, ((res as Uint8Array | null)?.byteLength ?? 0) - base) : 0;
    const raw = toBytes(res, base + extra);
    if (!raw && roads && toBytes(res, n * n * 4 + 16)) return nativeFlattenDemPatch({ ...args, roads: null });
    if (!raw) return null;
    const rgbaLen = n * n * 4;
    const outRgba = new Uint8Array(rgbaLen);
    outRgba.set(raw.subarray(0, rgbaLen));
    const metaCopy = new Uint8Array(16);
    metaCopy.set(raw.subarray(rgbaLen, rgbaLen + 16));
    const u32 = new Uint32Array(metaCopy.buffer);
    const f32 = new Float32Array(metaCopy.buffer);
    return {
      rgba: outRgba,
      stats: { touched: u32[0], meanDropM: f32[1], maxDropM: f32[2], maxRaiseM: f32[3] },
      ...(extra > 0 && extra % 16 === 0 ? { solidRoads: new Float32Array(raw.slice(base).buffer) } : null),
    };
  } catch {
    return null;
  }
}

/** 360° 지평선 프로필 병렬 계산(동기 JSI). 미지원/실패 시 null. */
export function nativeHorizonProfileSync(args: {
  fine?: { rgba: Uint8Array; n: number; spanM: number; obsU: number; obsV: number } | null;
  far?: { rgba: Uint8Array; n: number; spanM: number; obsU: number; obsV: number } | null;
  eyeM: number;
  nAz: number;
  azStepDeg: number;
  nDist: number;
  distStepM: number;
  maxDistM: number;
  refrK: number;
}): Float32Array | null {
  const b = getBackend();
  if (typeof b?.horizonProfile !== 'function') return null;
  if (!args.fine && !args.far) return null;
  try {
    const fi = args.fine;
    const fa = args.far;
    const ints = [fi?.n ?? 0, fa?.n ?? 0, args.nAz, args.nDist];
    const scalars = [
      fi?.spanM ?? 1, fi?.obsU ?? 0, fi?.obsV ?? 0,
      fa?.spanM ?? 1, fa?.obsU ?? 0, fa?.obsV ?? 0,
      args.eyeM, args.azStepDeg, args.distStepM, args.maxDistM, args.refrK,
    ];
    return toFloat32(
      b.horizonProfile(ints, scalars, fi?.rgba ?? EMPTY_U8, fa?.rgba ?? EMPTY_U8),
      args.nAz * args.nDist,
    );
  } catch {
    return null;
  }
}

/** 360° 지평선 프로필 병렬 계산(비동기 Web Worker WASM / 네이티브). 미지원/실패 시 null. */
export async function nativeHorizonProfileAsync(args: {
  fine?: { rgba: Uint8Array; n: number; spanM: number; obsU: number; obsV: number } | null;
  far?: { rgba: Uint8Array; n: number; spanM: number; obsU: number; obsV: number } | null;
  eyeM: number;
  nAz: number;
  azStepDeg: number;
  nDist: number;
  distStepM: number;
  maxDistM: number;
  refrK: number;
}): Promise<Float32Array | null> {
  const b = await getBackendAsync();
  if (!b || (!args.fine && !args.far)) return null;
  try {
    const fi = args.fine;
    const fa = args.far;
    const ints = [fi?.n ?? 0, fa?.n ?? 0, args.nAz, args.nDist];
    const scalars = [
      fi?.spanM ?? 1, fi?.obsU ?? 0, fi?.obsV ?? 0,
      fa?.spanM ?? 1, fa?.obsU ?? 0, fa?.obsV ?? 0,
      args.eyeM, args.azStepDeg, args.distStepM, args.maxDistM, args.refrK,
    ];
    if (typeof b.horizonProfileAsync === 'function') {
      return toFloat32(
        await b.horizonProfileAsync(ints, scalars, fi?.rgba ?? EMPTY_U8, fa?.rgba ?? EMPTY_U8),
        args.nAz * args.nDist,
      );
    }
    if (typeof b.horizonProfile === 'function') {
      return toFloat32(
        b.horizonProfile(ints, scalars, fi?.rgba ?? EMPTY_U8, fa?.rgba ?? EMPTY_U8),
        args.nAz * args.nDist,
      );
    }
    return null;
  } catch {
    return null;
  }
}

/** 도시 마스크 + 포장 SDF(1024²) + 가로등 빛 웅덩이 래스터화(백그라운드 C++ → 비압축 UMK2 바이트). 미지원/취소/실패 시 null. */
export async function nativeRasterizeUrbanMask(args: {
  size: number;
  pSize: number;
  bldSize: number;
  halfM: number;
  pHalf: number;
  cmdCount: number;
  cmdMeta: Float32Array;
  cmdCoords: Float32Array;
  gen?: number;
}): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.rasterizeUrbanMask !== 'function') return null;
  const activeGen = resolveActiveGen('urban', args.gen);
  if (activeGen === null) return null;
  try {
    const metaBytes = new Uint8Array(args.cmdMeta.buffer, args.cmdMeta.byteOffset, args.cmdMeta.byteLength);
    const coordBytes = new Uint8Array(args.cmdCoords.buffer, args.cmdCoords.byteOffset, args.cmdCoords.byteLength);
    const res = await b.rasterizeUrbanMask(
      [args.size, args.pSize, args.bldSize, args.cmdCount],
      [args.halfM, args.pHalf],
      metaBytes,
      coordBytes,
      activeGen,
    );
    if (activeGen > 0 && jsChannelGen.urban !== activeGen) return null;
    const raw = toRawBytes(res);
    if (!raw || raw.byteLength < 32) return null;
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    return copy;
  } catch {
    return null;
  }
}

/** 지구본 야경 텍스처 다운샘플링(2048×1024 RGBA8, 동기 JSI). 미지원/실패 시 null. */
export function nativeBuildNightTextureSync(
  srcW: number, srcH: number, dstW: number, dstH: number, srcData: Uint8Array,
): Uint8Array | null {
  const b = getBackend();
  if (typeof b?.buildNightTexture !== 'function') return null;
  try {
    const raw = toBytes(b.buildNightTexture([srcW, srcH, dstW, dstH], srcData), dstW * dstH * 4);
    if (!raw) return null;
    const rgba = new Uint8Array(raw.length);
    rgba.set(raw);
    return rgba;
  } catch {
    return null;
  }
}

/** 지구본 야경 텍스처 다운샘플링(2048×1024 RGBA8, 비동기 C++). 미지원 시 동기 폴백. */
export async function nativeBuildNightTextureAsync(
  srcW: number, srcH: number, dstW: number, dstH: number, srcData: Uint8Array,
): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildNightTextureAsync !== 'function') {
    return nativeBuildNightTextureSync(srcW, srcH, dstW, dstH, srcData);
  }
  try {
    const raw = toBytes(await b.buildNightTextureAsync([srcW, srcH, dstW, dstH], srcData), dstW * dstH * 4);
    if (!raw) return null;
    const rgba = new Uint8Array(raw.length);
    rgba.set(raw);
    return rgba;
  } catch {
    return null;
  }
}

export interface NativeEarthTerrainOut {
  positions: Float32Array;
  normals: Float32Array;
  sphereNormals: Float32Array;
  elevAttr: Float32Array;
}

function unpackEarthTerrainOut(rawRes: unknown, vertCount: number): NativeEarthTerrainOut | null {
  const raw = toFloat32(rawRes, vertCount * 10);
  if (!raw) return null;
  const v3 = vertCount * 3;
  return {
    positions: raw.subarray(0, v3),
    normals: raw.subarray(v3, v3 * 2),
    sphereNormals: raw.subarray(v3 * 2, v3 * 3),
    elevAttr: raw.subarray(v3 * 3, v3 * 3 + vertCount),
  };
}

/** 지구본 3D 지형 메시 정점 변위 + 법선 계산(동기 JSI). 미지원/실패 시 null. */
export function nativeBuildEarthTerrainMeshSync(args: {
  vertCount: number;
  indexCount: number;
  vertExag: number;
  demW: number;
  demH: number;
  demElev: Float32Array;
  lmW: number;
  lmH: number;
  lmRgba: Uint8Array | null;
  posIn: Float32Array;
  idxIn: Uint32Array;
}): NativeEarthTerrainOut | null {
  const b = getBackend();
  if (typeof b?.buildEarthTerrainMesh !== 'function') return null;
  try {
    const { vertCount, indexCount, vertExag, demW, demH, demElev, lmW, lmH, lmRgba, posIn, idxIn } = args;
    return unpackEarthTerrainOut(
      b.buildEarthTerrainMesh(
        [vertCount, indexCount, demW, demH, lmRgba ? lmW : 0, lmRgba ? lmH : 0],
        vertExag,
        new Uint8Array(demElev.buffer, demElev.byteOffset, demElev.byteLength),
        lmRgba ?? EMPTY_U8,
        new Uint8Array(posIn.buffer, posIn.byteOffset, posIn.byteLength),
        new Uint8Array(idxIn.buffer, idxIn.byteOffset, idxIn.byteLength),
      ),
      vertCount,
    );
  } catch {
    return null;
  }
}

/** 지구본 3D 지형 메시 정점 변위 + 법선 계산(비동기 C++). 미지원 시 동기 폴백. */
export async function nativeBuildEarthTerrainMeshAsync(args: {
  vertCount: number;
  indexCount: number;
  vertExag: number;
  demW: number;
  demH: number;
  demElev: Float32Array;
  lmW: number;
  lmH: number;
  lmRgba: Uint8Array | null;
  posIn: Float32Array;
  idxIn: Uint32Array;
}): Promise<NativeEarthTerrainOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildEarthTerrainMeshAsync !== 'function') {
    return nativeBuildEarthTerrainMeshSync(args);
  }
  try {
    const { vertCount, indexCount, vertExag, demW, demH, demElev, lmW, lmH, lmRgba, posIn, idxIn } = args;
    return unpackEarthTerrainOut(
      await b.buildEarthTerrainMeshAsync(
        [vertCount, indexCount, demW, demH, lmRgba ? lmW : 0, lmRgba ? lmH : 0],
        vertExag,
        new Uint8Array(demElev.buffer, demElev.byteOffset, demElev.byteLength),
        lmRgba ?? EMPTY_U8,
        new Uint8Array(posIn.buffer, posIn.byteOffset, posIn.byteLength),
        new Uint8Array(idxIn.buffer, idxIn.byteOffset, idxIn.byteLength),
      ),
      vertCount,
    );
  } catch {
    return null;
  }
}

function unpackDecodedPng(res: unknown): { w: number; h: number; rgba: Uint8Array } | null {
  const raw = toRawBytes(res);
  if (!raw || raw.byteLength < 8) return null;
  const hdrCopy = new Uint8Array(8);
  hdrCopy.set(raw.subarray(0, 8));
  const hdr = new Int32Array(hdrCopy.buffer);
  const w = hdr[0], h = hdr[1];
  if (w <= 0 || h <= 0 || raw.byteLength !== 8 + w * h * 4) return null;
  const rgba = new Uint8Array(w * h * 4);
  rgba.set(raw.subarray(8));
  return { w, h, rgba };
}

/** Android BitmapFactory 기반 네이티브 PNG 디코딩(동기 JSI). 미지원/실패 시 null. */
export function nativeDecodePngRgbaSync(pngBytes: Uint8Array): { w: number; h: number; rgba: Uint8Array } | null {
  const b = getBackend();
  if (typeof b?.decodePngRgba !== 'function') return null;
  try {
    return unpackDecodedPng(b.decodePngRgba(pngBytes));
  } catch {
    return null;
  }
}

/** Android BitmapFactory 기반 네이티브 PNG 디코딩(비동기 워커 스레드). 미지원 시 동기 폴백. */
export async function nativeDecodePngRgbaAsync(pngBytes: Uint8Array): Promise<{ w: number; h: number; rgba: Uint8Array } | null> {
  const b = await getBackendAsync();
  if (typeof b?.decodePngRgbaAsync !== 'function') {
    return nativeDecodePngRgbaSync(pngBytes);
  }
  try {
    return unpackDecodedPng(await b.decodePngRgbaAsync(pngBytes));
  } catch {
    return null;
  }
}

export interface NativeStitchDemTilesOut {
  got: number;
  rgba: Uint8Array;
  seaMask: Uint8Array | null;
}

/** 네이티브 DEM 로컬 PNG 일괄 디코드·스티칭 지원 여부. */
export function hasNativeStitchDemTiles(): boolean {
  return typeof getBackend()?.stitchDemTilesFromPaths === 'function';
}

/**
 * 로컬 file:// DEM PNG 타일(block×block)을 네이티브 워커 스레드에서 BitmapFactory 로 디코드·스티칭하고,
 * 저줌(zoom <= 10)이면 외해 연결 바다 마스크까지 한 번에 반환합니다(GPU FBO·readPixels 왕복 제거).
 */
export async function nativeStitchDemTilesFromPathsAsync(
  block: number,
  zoom: number,
  paths: string[],
): Promise<NativeStitchDemTilesOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.stitchDemTilesFromPaths !== 'function' || block <= 0 || paths.length !== block * block) {
    return null;
  }
  try {
    const raw = toRawBytes(await b.stitchDemTilesFromPaths(block, zoom, paths));
    const size = block * 256;
    const rgbaLen = size * size * 4;
    if (!raw || raw.byteLength < 8 + rgbaLen) return null;
    const hdrCopy = new Uint8Array(8);
    hdrCopy.set(raw.subarray(0, 8));
    const hdr = new Int32Array(hdrCopy.buffer);
    const got = hdr[0];
    const hasSea = hdr[1];
    if (got <= 0) return null;
    const rgba = new Uint8Array(rgbaLen);
    rgba.set(raw.subarray(8, 8 + rgbaLen));
    let seaMask: Uint8Array | null = null;
    if (hasSea === 1 && raw.byteLength >= 8 + rgbaLen + size * size) {
      seaMask = new Uint8Array(size * size);
      seaMask.set(raw.subarray(8 + rgbaLen, 8 + rgbaLen + size * size));
    }
    return { got, rgba, seaMask };
  } catch {
    return null;
  }
}

// ── 캔버스 2D 후처리 · 하늘 합성 네이티브 브리지 (canvas_bake.h) ──

/** 프레임 캔버스 누적 합성 (average=0 / lighten=1) → float32[pixelCount * 4]. 미지원/취소/실패 시 null. */
export async function nativeCanvasCompositeFrame(
  pixelCount: number,
  mode: 0 | 1,
  count: number,
  accumIn: Float32Array | null,
  srcRgba: Uint8Array,
  gen?: number,
): Promise<Float32Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.canvasCompositeFrame !== 'function' || pixelCount <= 0) return null;
  const activeGen = resolveActiveGen('canvas', gen);
  if (activeGen === null) return null;
  try {
    const accBytes =
      count > 0 && accumIn
        ? new Uint8Array(accumIn.buffer, accumIn.byteOffset, pixelCount * 16)
        : EMPTY_U8;
    const srcSlice =
      srcRgba.byteOffset === 0 && srcRgba.byteLength === pixelCount * 4
        ? srcRgba
        : srcRgba.subarray(0, pixelCount * 4);
    const res = await b.canvasCompositeFrame([pixelCount, mode, count], accBytes, srcSlice, activeGen);
    if (activeGen > 0 && jsChannelGen.canvas !== activeGen) return null;
    return toFloat32(res, pixelCount * 4);
  } catch {
    return null;
  }
}

/** float32(0..255) 누적 캔버스 → RGBA8 변환. 미지원/취소/실패 시 null. */
export async function nativeCanvasFloatToRgba8(
  w: number,
  h: number,
  accumIn: Float32Array,
  gen?: number,
): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.canvasResolveAccum !== 'function' || w <= 0 || h <= 0) return null;
  const activeGen = resolveActiveGen('canvas', gen);
  if (activeGen === null) return null;
  try {
    const accBytes = new Uint8Array(accumIn.buffer, accumIn.byteOffset, w * h * 16);
    const res = await b.canvasResolveAccum([w, h, 0, 0, 0], [1, 0, 0, 0], accBytes, EMPTY_U8, activeGen);
    if (activeGen > 0 && jsChannelGen.canvas !== activeGen) return null;
    const raw = toBytes(res, w * h * 4);
    if (!raw) return null;
    const out = new Uint8Array(raw.length);
    out.set(raw);
    return out;
  } catch {
    return null;
  }
}

/** SceneComposer ACCUM_RESOLVE_FRAG CPU/네이티브 동치 → float32[w * h * 4]. 미지원/취소/실패 시 null. */
export async function nativeCanvasResolveAccum(args: {
  w: number;
  h: number;
  encodeAccum: boolean;
  useFixedGround: boolean;
  gain: number;
  asinhK: number;
  shadowLift: number;
  dither: number;
  accumIn: Float32Array;
  baseIn?: Float32Array | null;
  gen?: number;
}): Promise<Float32Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.canvasResolveAccum !== 'function' || args.w <= 0 || args.h <= 0) return null;
  const activeGen = resolveActiveGen('canvas', args.gen);
  if (activeGen === null) return null;
  try {
    const nBytes = args.w * args.h * 16;
    const accBytes = new Uint8Array(args.accumIn.buffer, args.accumIn.byteOffset, nBytes);
    const baseBytes =
      args.useFixedGround && args.baseIn
        ? new Uint8Array(args.baseIn.buffer, args.baseIn.byteOffset, nBytes)
        : EMPTY_U8;
    const res = await b.canvasResolveAccum(
      [args.w, args.h, 1, args.encodeAccum ? 1 : 0, args.useFixedGround && args.baseIn ? 1 : 0],
      [args.gain, args.asinhK, args.shadowLift, args.dither],
      accBytes,
      baseBytes,
      activeGen,
    );
    if (activeGen > 0 && jsChannelGen.canvas !== activeGen) return null;
    return toFloat32(res, args.w * args.h * 4);
  } catch {
    return null;
  }
}

/** SceneComposer 2D 후처리 합성 파이프라인(밝기 추출 → 5탭 가우시안 H+V → 블룸/광선 → sRGB+디더) → float32[w*h*4]. */
export async function nativeCanvasSkyPost(args: {
  w: number;
  h: number;
  bloomW: number;
  bloomH: number;
  encodeSrgb: boolean;
  bloomStrength: number;
  threshold: number;
  knee: number;
  rayStrength: number;
  dither: number;
  sceneIn: Float32Array;
  rayIn?: Float32Array | null;
  gen?: number;
}): Promise<Float32Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.canvasSkyPost !== 'function' || args.w <= 0 || args.h <= 0) return null;
  const activeGen = resolveActiveGen('canvas', args.gen);
  if (activeGen === null) return null;
  try {
    const sceneBytes = new Uint8Array(args.sceneIn.buffer, args.sceneIn.byteOffset, args.w * args.h * 16);
    const hasRay = !!args.rayIn && args.rayIn.length >= args.w * args.h;
    const rayBytes = hasRay
      ? new Uint8Array(args.rayIn!.buffer, args.rayIn!.byteOffset, args.w * args.h * 4)
      : EMPTY_U8;
    const res = await b.canvasSkyPost(
      [args.w, args.h, args.bloomW, args.bloomH, args.encodeSrgb ? 1 : 0, hasRay ? 1 : 0],
      [args.bloomStrength, args.threshold, args.knee, args.rayStrength, args.dither],
      sceneBytes,
      rayBytes,
      activeGen,
    );
    if (activeGen > 0 && jsChannelGen.canvas !== activeGen) return null;
    return toFloat32(res, args.w * args.h * 4);
  } catch {
    return null;
  }
}

/** CloudTopView 2×2 미리곱 알파 다운샘플링(동기 JSI). 미지원/실패 시 null. */
export function nativeCanvasDownsample2x2Sync(size: number, rawRgba: Uint8Array): Uint8Array | null {
  const b = getBackend();
  if (typeof b?.canvasDownsample2x2 !== 'function' || size <= 0) return null;
  try {
    const raw = toBytes(b.canvasDownsample2x2(size, rawRgba), size * size * 4);
    if (!raw) return null;
    const out = new Uint8Array(raw.length);
    out.set(raw);
    return out;
  } catch {
    return null;
  }
}

/** CloudTopView 2×2 미리곱 알파 다운샘플링(비동기 세대 취소 지원). 미지원/취소/실패 시 null. */
export async function nativeCanvasDownsample2x2Async(
  size: number,
  rawRgba: Uint8Array,
  gen?: number,
): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.canvasDownsample2x2Async !== 'function' || size <= 0) return null;
  const activeGen = resolveActiveGen('canvas', gen);
  if (activeGen === null) return null;
  try {
    const res = await b.canvasDownsample2x2Async(size, rawRgba, activeGen);
    if (activeGen > 0 && jsChannelGen.canvas !== activeGen) return null;
    const raw = toBytes(res, size * size * 4);
    if (!raw) return null;
    const out = new Uint8Array(raw.length);
    out.set(raw);
    return out;
  } catch {
    return null;
  }
}

export interface NativeCloudShadowOut {
  rgba: Uint8Array;
  relTrans: Float32Array;
}

/** 지상 구름 그림자 투과율 캔버스(동기 JSI → RGBA8 + 상대 투과율 float32). 미지원/실패 시 null. */
export function nativeCanvasCloudShadowSync(args: {
  px: number;
  azSteps: number;
  elevs: readonly number[];
  hasLayer: readonly [boolean, boolean, boolean];
  halfM: number;
  sunAltDeg: number;
  sunAzDeg: number;
  tau: readonly [number, number, number];
  covers: readonly number[];
}): NativeCloudShadowOut | null {
  const b = getBackend();
  if (typeof b?.canvasCloudShadow !== 'function' || args.px <= 0) return null;
  try {
    const rgbaLen = args.px * args.px * 4;
    const floatLen = args.px * args.px * 4;
    const raw = toBytes(
      b.canvasCloudShadow(
        [
          args.px,
          args.azSteps,
          args.elevs.length,
          args.hasLayer[0] ? 1 : 0,
          args.hasLayer[1] ? 1 : 0,
          args.hasLayer[2] ? 1 : 0,
        ],
        [args.halfM, args.sunAltDeg, args.sunAzDeg, args.tau[0], args.tau[1], args.tau[2]],
        Array.from(args.elevs),
        Array.from(args.covers),
      ),
      rgbaLen + floatLen,
    );
    if (!raw) return null;
    const rgba = new Uint8Array(rgbaLen);
    rgba.set(raw.subarray(0, rgbaLen));
    const fCopy = new Uint8Array(floatLen);
    fCopy.set(raw.subarray(rgbaLen, rgbaLen + floatLen));
    return { rgba, relTrans: new Float32Array(fCopy.buffer) };
  } catch {
    return null;
  }
}

/** 지상 구름 그림자 투과율 캔버스(비동기 세대 취소 지원). 미지원/취소/실패 시 null. */
export async function nativeCanvasCloudShadowAsync(args: {
  px: number;
  azSteps: number;
  elevs: readonly number[];
  hasLayer: readonly [boolean, boolean, boolean];
  halfM: number;
  sunAltDeg: number;
  sunAzDeg: number;
  tau: readonly [number, number, number];
  covers: readonly number[];
  gen?: number;
}): Promise<NativeCloudShadowOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.canvasCloudShadowAsync !== 'function' || args.px <= 0) return null;
  const activeGen = resolveActiveGen('canvas', args.gen);
  if (activeGen === null) return null;
  try {
    const rgbaLen = args.px * args.px * 4;
    const floatLen = args.px * args.px * 4;
    const res = await b.canvasCloudShadowAsync(
      [
        args.px,
        args.azSteps,
        args.elevs.length,
        args.hasLayer[0] ? 1 : 0,
        args.hasLayer[1] ? 1 : 0,
        args.hasLayer[2] ? 1 : 0,
      ],
      [args.halfM, args.sunAltDeg, args.sunAzDeg, args.tau[0], args.tau[1], args.tau[2]],
      Array.from(args.elevs),
      Array.from(args.covers),
      activeGen,
    );
    if (activeGen > 0 && jsChannelGen.canvas !== activeGen) return null;
    const raw = toBytes(res, rgbaLen + floatLen);
    if (!raw) return null;
    const rgba = new Uint8Array(rgbaLen);
    rgba.set(raw.subarray(0, rgbaLen));
    const fCopy = new Uint8Array(floatLen);
    fCopy.set(raw.subarray(rgbaLen, rgbaLen + floatLen));
    return { rgba, relTrans: new Float32Array(fCopy.buffer) };
  } catch {
    return null;
  }
}

/** RGBA8 → Rec.709 휘도 float32[pixelCount]. 미지원/취소/실패 시 null. */
export async function nativeCanvasRgbaToLuma(
  pixelCount: number,
  rgba: Uint8Array,
  gen?: number,
): Promise<Float32Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.canvasRgbaToLuma !== 'function' || pixelCount <= 0) return null;
  const activeGen = resolveActiveGen('canvas', gen);
  if (activeGen === null) return null;
  try {
    const src = rgba.byteOffset === 0 && rgba.byteLength === pixelCount * 4 ? rgba : rgba.subarray(0, pixelCount * 4);
    const res = await b.canvasRgbaToLuma([pixelCount], src, activeGen);
    if (activeGen > 0 && jsChannelGen.canvas !== activeGen) return null;
    return toFloat32(res, pixelCount);
  } catch {
    return null;
  }
}

export interface NativeOpticalMasksOut {
  maskA: Uint8Array;
  maskB: Uint8Array;
  geom: Uint8Array;
}

/** 광학 후처리 2D 마스크 3장(maskA, maskB, geom) RGBA8 패킹. 미지원/취소/실패 시 null. */
export async function nativeCanvasPackOpticalMasks(args: {
  gridW: number;
  gridH: number;
  horizonYNorm: Float32Array;
  flagsMask: number;
  grids: Float32Array;
  gen?: number;
}): Promise<NativeOpticalMasksOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.canvasPackOpticalMasks !== 'function' || args.gridW <= 0 || args.gridH <= 0) return null;
  const activeGen = resolveActiveGen('canvas', args.gen);
  if (activeGen === null) return null;
  try {
    const nCells = args.gridW * args.gridH;
    const hBytes = new Uint8Array(args.horizonYNorm.buffer, args.horizonYNorm.byteOffset, args.horizonYNorm.byteLength);
    const gBytes = new Uint8Array(args.grids.buffer, args.grids.byteOffset, nCells * 10 * 4);
    const res = await b.canvasPackOpticalMasks(
      [args.gridW, args.gridH, args.horizonYNorm.length, args.flagsMask],
      hBytes,
      gBytes,
      activeGen,
    );
    if (activeGen > 0 && jsChannelGen.canvas !== activeGen) return null;
    const raw = toBytes(res, nCells * 12);
    if (!raw) return null;
    const maskA = new Uint8Array(nCells * 4);
    const maskB = new Uint8Array(nCells * 4);
    const geom = new Uint8Array(nCells * 4);
    maskA.set(raw.subarray(0, nCells * 4));
    maskB.set(raw.subarray(nCells * 4, nCells * 8));
    geom.set(raw.subarray(nCells * 8, nCells * 12));
    return { maskA, maskB, geom };
  } catch {
    return null;
  }
}

/** 먼 건물 불빛 · 윤곽 · 가로등(far_lights_bake.h). 핵이 있을 때만 pack 을 부름. 미지원 · 실패 시 null */
export async function nativeBuildFarLights(pack: () => Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildFarLights !== 'function') return null;
  const res = await bytesFrom((v) => b.buildFarLights!(v), pack());
  return res?.byteLength ? res : null;
}

/** 먼 건물 타일(FAR2) 풀기 + 보이는 것 고르기(far_select_bake.h). 핵이 있을 때만 pack 을 부름. 미지원 · 실패 시 null */
export async function nativeSelectFarBuildings(pack: () => Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.selectFarBuildings !== 'function') return null;
  const res = await bytesFrom((v) => b.selectFarBuildings!(v), pack());
  return res?.byteLength ? res : null;
}

/** 물 위 건물을 받치는 판(water_pontoon_bake.h). 핵이 있을 때만 pack 을 부름. 미지원 · 실패 시 null */
export async function nativeBuildPontoons(pack: () => Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildPontoons !== 'function') return null;
  const res = await bytesFrom((v) => b.buildPontoons!(v), pack());
  return res?.byteLength ? res : null;
}

/** 초고층 타일에서 입체로 세울 먼 건물 고르기(far_landmark_bake.h). 핵이 있을 때만 pack 을 부름. 미지원 · 실패 시 null */
export async function nativeSelectLandmarks(pack: () => Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.selectLandmarks !== 'function') return null;
  const res = await bytesFrom((v) => b.selectLandmarks!(v), pack());
  return res?.byteLength ? res : null;
}

export interface NativeCityLightPointsOut {
  positions: Float32Array;
  seeds: Float32Array;
  amps: Float32Array;
  sizes: Float32Array;
  mids: Float32Array;
  count: number;
}

/** 원거리 + 틈메우기 도시 불빛 점(비동기 C++ 워커). 미지원/취소/실패 시 null. */
export async function nativeBuildCityLightPointsAsync(args: {
  mapW: number;
  mapH: number;
  mapData: Uint8Array;
  lat0: number;
  lon0: number;
  minDistKm?: number;
  maxDistKm?: number;
  maxPoints?: number;
  minL?: number;
  occPts?: Float32Array | null;
  gen?: number;
}): Promise<NativeCityLightPointsOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildCityLightPoints !== 'function') return null;
  const activeGen = resolveActiveGen('buildings', args.gen ?? -1);
  if (activeGen === null) return null;
  try {
    const occPtCount = args.occPts ? Math.floor(args.occPts.length / 2) : 0;
    const occBytes = occPtCount > 0 && args.occPts
      ? new Uint8Array(args.occPts.buffer, args.occPts.byteOffset, occPtCount * 2 * 4)
      : EMPTY_U8;
    const mapSlice = args.mapData.byteOffset === 0 && args.mapData.byteLength === args.mapW * args.mapH
      ? args.mapData
      : args.mapData.subarray(0, args.mapW * args.mapH);
    const res = await b.buildCityLightPoints(
      [args.mapW, args.mapH, args.maxPoints ?? 14000, occPtCount],
      [args.lat0, args.lon0, args.minDistKm ?? 24, args.maxDistKm ?? 330, args.minL ?? 0.012],
      mapSlice,
      occBytes,
      activeGen,
    );
    if (activeGen > 0 && jsChannelGen.buildings !== activeGen) return null;
    const raw = toRawBytes(res);
    if (!raw || raw.byteLength < 8) return null;
    const aligned = new Uint8Array(raw.byteLength);
    aligned.set(raw);
    const buf = aligned.buffer;
    const hdr = new Uint32Array(buf, 0, 2);
    if (hdr[0] !== 0x31504c43) return null;
    const count = hdr[1];
    if (count === 0 || aligned.byteLength !== 8 + count * 8 * 4) return null;
    let off = 8;
    const take = (n: number) => { const v = new Float32Array(buf, off, n); off += n * 4; return v; };
    return {
      positions: take(count * 3),
      seeds: take(count * 2),
      amps: take(count),
      sizes: take(count),
      mids: take(count),
      count,
    };
  } catch {
    return null;
  }
}

/** 전지구 성긴 기상 격자 → 정방도법 RGBA8(dstW*dstH*4, 동기 JSI). samples=[lat,lon,low,mid,high,total,...]. */
export function nativeBakeGlobalCloudGridSync(
  dstW: number, dstH: number, samples: readonly number[], sigmaDeg = 22.0, gamma = 0.35,
): Uint8Array | null {
  const b = getBackend();
  if (typeof b?.bakeGlobalCloudGrid !== 'function' || dstW <= 0 || dstH <= 0) return null;
  const n = Math.floor(samples.length / 6);
  try {
    const raw = toBytes(b.bakeGlobalCloudGrid([dstW, dstH, n], [sigmaDeg, gamma], Array.from(samples)), dstW * dstH * 4);
    if (!raw) return null;
    const out = new Uint8Array(raw.length); out.set(raw); return out;
  } catch { return null; }
}

/** 전지구 성긴 기상 격자 → 정방도법 RGBA8(dstW*dstH*4, 비동기 C++ 워커). 미지원 시 동기 폴백. */
export async function nativeBakeGlobalCloudGridAsync(
  dstW: number, dstH: number, samples: readonly number[], sigmaDeg = 22.0, gamma = 0.35,
): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.bakeGlobalCloudGridAsync !== 'function') {
    return nativeBakeGlobalCloudGridSync(dstW, dstH, samples, sigmaDeg, gamma);
  }
  const n = Math.floor(samples.length / 6);
  try {
    const raw = toBytes(await b.bakeGlobalCloudGridAsync([dstW, dstH, n], [sigmaDeg, gamma], Array.from(samples)), dstW * dstH * 4);
    if (!raw) return null;
    const out = new Uint8Array(raw.length); out.set(raw); return out;
  } catch { return null; }
}

export interface NativeRegionalTerrainOut {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  elevs: Float32Array;
}

function unpackRegionalTerrainOut(rawRes: unknown, vertCount: number): NativeRegionalTerrainOut | null {
  const raw = toFloat32(rawRes, vertCount * 9);
  if (!raw) return null;
  const v3 = vertCount * 3;
  return {
    positions: raw.subarray(0, v3),
    normals: raw.subarray(v3, v3 * 2),
    uvs: raw.subarray(v3 * 2, v3 * 2 + vertCount * 2),
    elevs: raw.subarray(v3 * 2 + vertCount * 2, v3 * 2 + vertCount * 3),
  };
}

/** 광역 3D 과장 지형 메시(동기 JSI). 미지원/실패 시 null. */
export function nativeBuildRegionalTerrainMeshSync(args: {
  gridW: number; gridH: number; spanKm: number; vertExag: number; curvatureStrength?: number;
  demW: number; demH: number; demRgba: Uint8Array | null;
}): NativeRegionalTerrainOut | null {
  const b = getBackend();
  if (typeof b?.buildRegionalTerrainMesh !== 'function' || args.gridW < 2 || args.gridH < 2) return null;
  try {
    const hasDem = !!args.demRgba && args.demW > 0 && args.demH > 0;
    return unpackRegionalTerrainOut(
      b.buildRegionalTerrainMesh(
        [args.gridW, args.gridH, hasDem ? args.demW : 0, hasDem ? args.demH : 0],
        [args.spanKm, args.vertExag, args.curvatureStrength ?? 1.0],
        hasDem ? args.demRgba! : EMPTY_U8,
      ),
      args.gridW * args.gridH,
    );
  } catch { return null; }
}

/** 광역 3D 과장 지형 메시(비동기 C++ 워커). 미지원 시 동기 폴백. */
export async function nativeBuildRegionalTerrainMeshAsync(args: {
  gridW: number; gridH: number; spanKm: number; vertExag: number; curvatureStrength?: number;
  demW: number; demH: number; demRgba: Uint8Array | null;
}): Promise<NativeRegionalTerrainOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildRegionalTerrainMeshAsync !== 'function') return nativeBuildRegionalTerrainMeshSync(args);
  try {
    const hasDem = !!args.demRgba && args.demW > 0 && args.demH > 0;
    return unpackRegionalTerrainOut(
      await b.buildRegionalTerrainMeshAsync(
        [args.gridW, args.gridH, hasDem ? args.demW : 0, hasDem ? args.demH : 0],
        [args.spanKm, args.vertExag, args.curvatureStrength ?? 1.0],
        hasDem ? args.demRgba! : EMPTY_U8,
      ),
      args.gridW * args.gridH,
    );
  } catch { return null; }
}

/**
 * 위성 브릿지 도시 높이 격자 채우기(C++, JS 스레드 밖). 백엔드에 없으면 null → JS `fillCityShapes` 로 대신.
 * polys/roads 형식은 src/utils/buildings/cityHeightRaster.ts 의 `CityShapes`.
 */
export async function nativeCityRasterAsync(px: number, polys: Float32Array, roads: Float32Array): Promise<Uint8Array | null> {
  const b = getBackend();
  if (typeof b?.cityRasterAsync !== 'function') return null;
  try {
    const raw = toRawBytes(await b.cityRasterAsync(
      [px],
      new Uint8Array(polys.buffer, polys.byteOffset, polys.byteLength),
      new Uint8Array(roads.buffer, roads.byteOffset, roads.byteLength),
    ));
    return raw && raw.byteLength === px * px * 4 ? new Uint8Array(raw) : null;
  } catch {
    return null;
  }
}

const WIND_ATLAS_BYTES = 1440 * 540 * 4;

/** 전지구 대기 대순환 12개월 바람장 아틀라스(1440×540 RGBA8, 동기 JSI/WASM). 미지원/실패 시 null. */
export function nativeBuildGlobalWindAtlasSync(year = 2026): Uint8Array | null {
  const b = getBackend();
  if (typeof b?.buildGlobalWindAtlas !== 'function') return null;
  try {
    const raw = toBytes(b.buildGlobalWindAtlas(Math.round(year)), WIND_ATLAS_BYTES);
    if (!raw) return null;
    const out = new Uint8Array(raw.length);
    out.set(raw);
    return out;
  } catch {
    return null;
  }
}

/** 전지구 대기 대순환 12개월 바람장 아틀라스(1440×540 RGBA8, 비동기 C++ 멀티스레드). 미지원 시 동기 폴백. */
export async function nativeBuildGlobalWindAtlasAsync(year = 2026): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildGlobalWindAtlasAsync !== 'function') {
    return nativeBuildGlobalWindAtlasSync(year);
  }
  try {
    const raw = toBytes(await b.buildGlobalWindAtlasAsync(Math.round(year)), WIND_ATLAS_BYTES);
    if (!raw) return null;
    const out = new Uint8Array(raw.length);
    out.set(raw);
    return out;
  } catch {
    return null;
  }
}

/** 외해 연결 바다 마스크 BFS + 3×3 팽창(동기 JSI/WASM). 미지원/실패 시 null. */
export function nativeConnectedSeaMaskSync(rgba: Uint8Array, size: number): Uint8Array | null {
  const b = getBackend();
  if (typeof b?.connectedSeaMask !== 'function' || size <= 0 || rgba.byteLength < size * size * 4) return null;
  try {
    const slice = rgba.byteOffset === 0 && rgba.byteLength === size * size * 4
      ? rgba
      : rgba.subarray(0, size * size * 4);
    const raw = toBytes(b.connectedSeaMask(size, slice), size * size);
    if (!raw) return null;
    const out = new Uint8Array(raw.length);
    out.set(raw);
    return out;
  } catch {
    return null;
  }
}

/** AR/Photo 360° 지평선 프로필 병렬 계산(비동기 C++ 워커). 미지원/실패 시 null. */
export async function nativeArHorizonProfileAsync(args: {
  fine?: { rgba: Uint8Array; n: number; spanM: number; obsU: number; obsV: number } | null;
  coarse?: { rgba: Uint8Array; n: number; spanM: number; obsU: number; obsV: number } | null;
  eyeElevM: number;
  stepDeg?: number;
  nearM?: number;
  farM?: number;
  growth?: number;
}): Promise<Float32Array | null> {
  const b = await getBackendAsync();
  const fn = b?.arHorizonProfileAsync ?? b?.arHorizonProfile;
  if (typeof fn !== 'function') return null;
  if (!args.fine && !args.coarse) return null;
  const stepDeg = args.stepDeg ?? 0.25;
  const nearM = args.nearM ?? 30;
  const farM = args.farM ?? 55000;
  const growth = args.growth ?? 1.015;
  const n = Math.round(360 / stepDeg);
  if (n <= 0) return null;
  try {
    const fi = args.fine;
    const co = args.coarse;
    const ints = [fi?.n ?? 0, co?.n ?? 0];
    const scalars = [
      fi?.spanM ?? 1, fi?.obsU ?? 0, fi?.obsV ?? 0,
      co?.spanM ?? 1, co?.obsU ?? 0, co?.obsV ?? 0,
      args.eyeElevM, stepDeg, nearM, farM, growth,
    ];
    const res = await fn.call(b, ints, scalars, fi?.rgba ?? EMPTY_U8, co?.rgba ?? EMPTY_U8);
    return toFloat32(res, n);
  } catch {
    return null;
  }
}

/** 비압축 MVT(.pbf) 타일 묶음에서 직접 Protobuf 디코드 + 도시 마스크 UMK2 원스톱 래스터화(비동기 C++). 미지원/취소/실패 시 null. */
export async function nativeRasterizeUrbanMaskFromPbf(args: {
  size: number;
  pSize: number;
  bldSize: number;
  centerLat: number;
  centerLon: number;
  halfM: number;
  pHalf: number;
  tiles: Array<{ z: number; x: number; y: number; bytes: Uint8Array }>;
  gen?: number;
}): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.rasterizeUrbanMaskFromPbf !== 'function' || args.tiles.length === 0) return null;
  const activeGen = resolveActiveGen('urban', args.gen);
  if (activeGen === null) return null;
  try {
    let totalBytes = 0;
    const tileMeta: number[] = new Array(args.tiles.length * 4);
    for (let i = 0; i < args.tiles.length; i++) {
      const t = args.tiles[i];
      tileMeta[i * 4] = t.z;
      tileMeta[i * 4 + 1] = t.x;
      tileMeta[i * 4 + 2] = t.y;
      tileMeta[i * 4 + 3] = t.bytes.byteLength;
      totalBytes += t.bytes.byteLength;
    }
    if (totalBytes === 0) return null;
    const packedTiles = new Uint8Array(totalBytes);
    let off = 0;
    for (let i = 0; i < args.tiles.length; i++) {
      const tb = args.tiles[i].bytes;
      packedTiles.set(tb, off);
      off += tb.byteLength;
    }
    const res = await b.rasterizeUrbanMaskFromPbf(
      [args.size, args.pSize, args.bldSize, args.tiles.length],
      [args.centerLat, args.centerLon, args.halfM, args.pHalf],
      tileMeta,
      packedTiles,
      activeGen,
    );
    if (activeGen > 0 && jsChannelGen.urban !== activeGen) return null;
    const raw = toRawBytes(res);
    if (!raw || raw.byteLength < 32) return null;
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    return copy;
  } catch {
    return null;
  }
}

export interface NativeAssimilateMacroRingOut {
  lowCovers: Float64Array;
  midCovers: Float64Array;
  used: number;
}

/**
 * 거시 운량 고리 변분 자료동화(3D-Var + Advection-Diffusion-OU + Huber-IRLS, 동기 C++/WASM).
 * 미지원/실패 시 null — 호출 측(dataAssimilation.ts)이 동일 수식의 JS 경로로 자동 폴백합니다.
 */
export function nativeAssimilateMacroRingSync(args: {
  nLow: number;
  nMid: number;
  nStations: number;
  scalars: readonly number[];
  stations: readonly number[];
  ring: readonly number[];
}): NativeAssimilateMacroRingOut | null {
  const b = getBackend();
  if (typeof b?.assimilateMacroRing !== 'function') return null;
  const totalPts = args.nLow + args.nMid;
  if (totalPts <= 0) return null;
  try {
    const raw = toBytes(
      b.assimilateMacroRing(
        [args.nLow, args.nMid, args.nStations],
        Array.from(args.scalars),
        Array.from(args.stations),
        Array.from(args.ring),
      ),
      (totalPts + 1) * 8,
    );
    if (!raw) return null;
    const aligned = new Uint8Array(raw.length);
    aligned.set(raw);
    const f64 = new Float64Array(aligned.buffer);
    return {
      lowCovers: f64.subarray(0, args.nLow),
      midCovers: f64.subarray(args.nLow, totalPts),
      used: Math.round(f64[totalPts]),
    };
  } catch {
    return null;
  }
}

/** 거시 운량 고리 변분 자료동화(비동기 C++ 워커 스레드). 미지원 시 동기 폴백. */
export async function nativeAssimilateMacroRingAsync(args: {
  nLow: number;
  nMid: number;
  nStations: number;
  scalars: readonly number[];
  stations: readonly number[];
  ring: readonly number[];
}): Promise<NativeAssimilateMacroRingOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.assimilateMacroRingAsync !== 'function') {
    return nativeAssimilateMacroRingSync(args);
  }
  const totalPts = args.nLow + args.nMid;
  if (totalPts <= 0) return null;
  try {
    const raw = toBytes(
      await b.assimilateMacroRingAsync(
        [args.nLow, args.nMid, args.nStations],
        Array.from(args.scalars),
        Array.from(args.stations),
        Array.from(args.ring),
      ),
      (totalPts + 1) * 8,
    );
    if (!raw) return null;
    const aligned = new Uint8Array(raw.length);
    aligned.set(raw);
    const f64 = new Float64Array(aligned.buffer);
    return {
      lowCovers: f64.subarray(0, args.nLow),
      midCovers: f64.subarray(args.nLow, totalPts),
      used: Math.round(f64[totalPts]),
    };
  } catch {
    return null;
  }
}

/** 건물 메시 → 그래픽카드용 정수 정점(building_verts_bake.h). 핵이 있을 때만 pack 을 부름. 미지원 · 실패 시 null */
export async function nativePackBuildingVerts(pack: () => Uint8Array): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  return typeof b?.packBuildingVerts === 'function' ? bytesFrom((v) => b.packBuildingVerts!(v), pack()) : null;
}
