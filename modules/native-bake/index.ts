/**
 * modules/native-bake/index.ts — 날씨·파동장 굽기용 C++ 핵(멀티스레드·NEON)의 TypeScript 다리.
 * 네이티브 빌드가 없는 환경(Web · iOS · 미빌드 개발 클라이언트)에서는 unavailable — 그때는 지금의 JS 굽기를 씁니다.
 */
import { requireOptionalNativeModule } from 'expo';

interface NativeBakeNative {
  info(): string;
  /** [1스레드 ms, 여러 스레드 ms, 검산값] */
  bench(size: number): Promise<number[]>;
  stratiform(S: number, p: number[]): Promise<unknown>;
  cirrus(S: number, p: number[]): Promise<unknown>;
  bakeWeather(S: number, scalars: number[], layerSpecs: number[]): Promise<unknown>;
  wave(ints: number[], scalars: number[], modes: number[]): Promise<unknown>;
}

const Native = requireOptionalNativeModule<NativeBakeNative>('NativeBake');

export function isNativeBakeAvailable(): boolean { return Native !== null; }
export function nativeBakeInfo(): string { return Native ? Native.info() : 'unavailable'; }
export async function nativeBakeBench(size = 512): Promise<{ oneMs: number; manyMs: number; check: number } | null> {
  if (!Native) return null;
  const r = await Native.bench(size);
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
  if (!Native) return null;
  try {
    return toFloat32(await Native.stratiform(S, [tileKm, seed, su, sv, dzKm, flowN, wu, wv]), S * S);
  } catch {
    return null;
  }
}

/** 권운 원시장 S×S(float32). 모듈이 없거나 실패하면 null. */
export async function nativeCirrusRaw(
  S: number, tileKm: number, seed: number, su: number, sv: number, dzKm: number, flowN: number, wu: number, wv: number, fbDeg: number, veil: number,
): Promise<Float32Array | null> {
  if (!Native?.cirrus) return null;
  try {
    return toFloat32(await Native.cirrus(S, [tileKm, seed, su, sv, dzKm, flowN, wu, wv, fbDeg, veil]), S * S);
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
  if (!Native?.bakeWeather) return null;
  try {
    const rgbaLen = S * S * 4;
    const raw = toBytes(await Native.bakeWeather(S, scalars, layerSpecs), rgbaLen + 25);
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

/** 3D 구름 파동장 원시 볼륨(packed float32 n*n*(nz+1)). 실패/미지원 시 null. */
export async function nativeWaveRaw(setup: NativeWaveSetup): Promise<Float32Array | null> {
  if (!Native?.wave) return null;
  try {
    const { n, nz, half, zb, zMin, zMax, nWarp, nAll, wKx, wKy, wKz, wPh, wPhWarp, wEx, wEy, wEz, wAmp } = setup;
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
    return toFloat32(await Native.wave([n, nz, nWarp, nAll], [half, zb, zMin, zMax], modes), n * n * (nz + 1));
  } catch {
    return null;
  }
}
