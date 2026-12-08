/**
 * modules/native-bake/index.ts — 날씨·파동장 굽기용 C++ 핵(멀티스레드·NEON)의 TypeScript 다리.
 * 네이티브 빌드가 없는 환경(Web · iOS · 미빌드 개발 클라이언트)에서는 unavailable — 그때는 지금의 JS 굽기를 씁니다.
 */
import { getWasmNativeBake, initNativeBakeWasm } from './wasm/wasmAdapter';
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

interface NativeBakeNative {
  info(): string;
  /** [1스레드 ms, 여러 스레드 ms, 검산값] */
  bench(size: number): Promise<number[]>;
  stratiform(S: number, p: number[]): Promise<unknown>;
  cirrus(S: number, p: number[]): Promise<unknown>;
  bakeWeather(S: number, scalars: number[], layerSpecs: number[]): Promise<unknown>;
  wave(ints: number[], scalars: number[], modes: number[]): Promise<unknown>;
  waveBakeProfile?(ints: number[], scalars: number[], modes: number[], profile: number[]): Promise<unknown>;
  barnesMacro?(ints: number[], scalars: number[], samples: number[]): unknown;
  farSunMap?(ints: number[], scalars: number[], ringPts: number[]): unknown;
  buildBuildings?(elemCount: number, scalars: number[], metaBytes: Uint8Array, coordBytes: Uint8Array): Promise<unknown>;
  buildingHeightTex?(count: number, size: number, halfM: number, topHBytes: Uint8Array, ringStartBytes: Uint8Array, ringBytes: Uint8Array): unknown;
  flattenDemPatch?(ints: number[], scalars: number[], rgbaBytes: Uint8Array, coverBytes: Uint8Array, waterBytes: Uint8Array, fpLensBytes: Uint8Array, fpCoordsBytes: Uint8Array, paveBytes: Uint8Array): Promise<unknown>;
  horizonProfile?(ints: number[], scalars: number[], fineRgba: Uint8Array, farRgba: Uint8Array): unknown;
  rasterizeUrbanMask?(ints: number[], scalars: number[], cmdMetaBytes: Uint8Array, cmdCoordsBytes: Uint8Array): Promise<unknown>;
  buildNightTexture?(ints: number[], srcBytes: Uint8Array): unknown;
  buildEarthTerrainMesh?(ints: number[], vertExag: number, demElevBytes: Uint8Array, lmRgbaBytes: Uint8Array, posBytes: Uint8Array, idxBytes: Uint8Array): unknown;
  decodePngRgba?(pngBytes: Uint8Array): unknown;
}

const ExpoNative = loadExpoNative();
if (!ExpoNative) {
  void initNativeBakeWasm();
}
function getBackend(): NativeBakeNative | null {
  return ExpoNative ?? (getWasmNativeBake() as NativeBakeNative | null);
}
async function getBackendAsync(): Promise<NativeBakeNative | null> {
  if (ExpoNative) return ExpoNative;
  const ready = getWasmNativeBake();
  if (ready) return ready as NativeBakeNative;
  return (await initNativeBakeWasm()) as NativeBakeNative | null;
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

/** 판구름 원시장 S×S(float32). 모듈이 없거나 실패하면 null — 호출한 쪽이 JS 로 계산합니다. */
export async function nativeStratiformRaw(
  S: number, tileKm: number, seed: number, su: number, sv: number, dzKm: number, flowN: number, wu: number, wv: number,
): Promise<Float32Array | null> {
  const b = await getBackendAsync();
  if (!b) return null;
  try {
    return toFloat32(await b.stratiform(S, [tileKm, seed, su, sv, dzKm, flowN, wu, wv]), S * S);
  } catch {
    return null;
  }
}

/** 권운 원시장 S×S(float32). 모듈이 없거나 실패하면 null. */
export async function nativeCirrusRaw(
  S: number, tileKm: number, seed: number, su: number, sv: number, dzKm: number, flowN: number, wu: number, wv: number, fbDeg: number, veil: number,
): Promise<Float32Array | null> {
  const b = await getBackendAsync();
  if (!b?.cirrus) return null;
  try {
    return toFloat32(await b.cirrus(S, [tileKm, seed, su, sv, dzKm, flowN, wu, wv, fbDeg, veil]), S * S);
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

/** 통합 날씨 RGBA 굽기 (S×S×4 + 메타 25바이트). 실패/미지원 시 null. */
export async function nativeBakeWeatherRaw(
  S: number, scalars: number[], layerSpecs: number[],
): Promise<NativeWeatherBakeOut | null> {
  const b = await getBackendAsync();
  if (!b?.bakeWeather) return null;
  try {
    const rgbaLen = S * S * 4;
    const raw = toBytes(await b.bakeWeather(S, scalars, layerSpecs), rgbaLen + 25);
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

/** 3D 구름 파동장 원시 볼륨(packed float32 n*n*(nz+1)). 실패/미지원 시 null. */
export async function nativeWaveRaw(setup: NativeWaveSetup): Promise<Float32Array | null> {
  const b = await getBackendAsync();
  if (!b?.wave) return null;
  try {
    const { n, nz, half, zb, zMin, zMax, nWarp, nAll } = setup;
    return toFloat32(await b.wave([n, nz, nWarp, nAll], [half, zb, zMin, zMax], packWaveModes(setup)), n * n * (nz + 1));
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
): Promise<NativeWaveProfileOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.waveBakeProfile !== 'function') return null;
  const profLen = params.profile.length;
  if (profLen <= 0) return null;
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
    const raw = toBytes(
      await b.waveBakeProfile([n, nz, nWarp, nAll, profLen], scalars, packWaveModes(setup), profArr),
      halfBytes + 32,
    );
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

/** 주변 건물 3D 병합 기하 + PickIndex 생성(백그라운드 C++ 멀티스레드). 미지원/실패 시 null. */
export async function nativeBuildBuildings(
  elemCount: number,
  centerLat: number,
  centerLon: number,
  maxRadiusM: number,
  elemMeta: Float64Array,
  elemCoords: Float64Array,
): Promise<NativeBuildingMeshOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.buildBuildings !== 'function' || elemCount <= 0) return null;
  try {
    const metaBytes = new Uint8Array(elemMeta.buffer, elemMeta.byteOffset, elemMeta.byteLength);
    const coordBytes = new Uint8Array(elemCoords.buffer, elemCoords.byteOffset, elemCoords.byteLength);
    const res = await b.buildBuildings(elemCount, [centerLat, centerLon, maxRadiusM], metaBytes, coordBytes);
    let bytes: Uint8Array | null = null;
    if (res instanceof Uint8Array) bytes = res;
    else if (res instanceof ArrayBuffer) bytes = new Uint8Array(res);
    else if (ArrayBuffer.isView(res)) bytes = new Uint8Array((res as ArrayBufferView).buffer, (res as ArrayBufferView).byteOffset, (res as ArrayBufferView).byteLength);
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
}

/** DEM 건물/수면/발자국/도로 평탄화(백그라운드 C++ 멀티스레드). 미지원/실패 시 null. */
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
}): Promise<NativeDemFlattenOut | null> {
  const b = await getBackendAsync();
  if (typeof b?.flattenDemPatch !== 'function') return null;
  try {
    const { rgba, n, tileSpanM, observerU, observerV, coverSize, coverHalfM, coverData, water, footprints, pave } = args;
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
    const ints = [n, coverSize, wList.length, fpList.length, pave?.size ?? 0];
    const raw = toBytes(
      await b.flattenDemPatch(
        ints, scalars, rgba, coverData, waterBytes,
        new Uint8Array(fpLens.buffer, fpLens.byteOffset, fpLens.byteLength),
        new Uint8Array(fpCoords.buffer, fpCoords.byteOffset, fpCoords.byteLength),
        pave?.data ?? EMPTY_U8,
      ),
      n * n * 4 + 16,
    );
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

/** 도시 마스크 + 포장 SDF(1024²) + 가로등 빛 웅덩이 래스터화(백그라운드 C++ → 비압축 UMK2 바이트). 미지원/실패 시 null. */
export async function nativeRasterizeUrbanMask(args: {
  size: number;
  pSize: number;
  bldSize: number;
  halfM: number;
  pHalf: number;
  cmdCount: number;
  cmdMeta: Float32Array;
  cmdCoords: Float32Array;
}): Promise<Uint8Array | null> {
  const b = await getBackendAsync();
  if (typeof b?.rasterizeUrbanMask !== 'function') return null;
  try {
    const metaBytes = new Uint8Array(args.cmdMeta.buffer, args.cmdMeta.byteOffset, args.cmdMeta.byteLength);
    const coordBytes = new Uint8Array(args.cmdCoords.buffer, args.cmdCoords.byteOffset, args.cmdCoords.byteLength);
    const raw = toRawBytes(
      await b.rasterizeUrbanMask(
        [args.size, args.pSize, args.bldSize, args.cmdCount],
        [args.halfM, args.pHalf],
        metaBytes,
        coordBytes,
      ),
    );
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

export interface NativeEarthTerrainOut {
  positions: Float32Array;
  normals: Float32Array;
  sphereNormals: Float32Array;
  elevAttr: Float32Array;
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
    const raw = toFloat32(
      b.buildEarthTerrainMesh(
        [vertCount, indexCount, demW, demH, lmRgba ? lmW : 0, lmRgba ? lmH : 0],
        vertExag,
        new Uint8Array(demElev.buffer, demElev.byteOffset, demElev.byteLength),
        lmRgba ?? EMPTY_U8,
        new Uint8Array(posIn.buffer, posIn.byteOffset, posIn.byteLength),
        new Uint8Array(idxIn.buffer, idxIn.byteOffset, idxIn.byteLength),
      ),
      vertCount * 10,
    );
    if (!raw) return null;
    const v3 = vertCount * 3;
    return {
      positions: raw.subarray(0, v3),
      normals: raw.subarray(v3, v3 * 2),
      sphereNormals: raw.subarray(v3 * 2, v3 * 3),
      elevAttr: raw.subarray(v3 * 3, v3 * 3 + vertCount),
    };
  } catch {
    return null;
  }
}

/** Android BitmapFactory 기반 네이티브 PNG 디코딩(동기 JSI). 미지원/실패 시 null. */
export function nativeDecodePngRgbaSync(pngBytes: Uint8Array): { w: number; h: number; rgba: Uint8Array } | null {
  const b = getBackend();
  if (typeof b?.decodePngRgba !== 'function') return null;
  try {
    const raw = toRawBytes(b.decodePngRgba(pngBytes));
    if (!raw || raw.byteLength < 8) return null;
    const hdrCopy = new Uint8Array(8);
    hdrCopy.set(raw.subarray(0, 8));
    const hdr = new Int32Array(hdrCopy.buffer);
    const w = hdr[0], h = hdr[1];
    if (w <= 0 || h <= 0 || raw.byteLength !== 8 + w * h * 4) return null;
    const rgba = new Uint8Array(w * h * 4);
    rgba.set(raw.subarray(8));
    return { w, h, rgba };
  } catch {
    return null;
  }
}
