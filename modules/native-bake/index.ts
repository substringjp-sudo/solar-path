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
}

const Native = requireOptionalNativeModule<NativeBakeNative>('NativeBake');

export function isNativeBakeAvailable(): boolean { return Native !== null; }
export function nativeBakeInfo(): string { return Native ? Native.info() : 'unavailable'; }
export async function nativeBakeBench(size = 512): Promise<{ oneMs: number; manyMs: number; check: number } | null> {
  if (!Native) return null;
  const r = await Native.bench(size);
  return { oneMs: r[0], manyMs: r[1], check: r[2] };
}

/** 받은 값(Uint8Array · ArrayBuffer · 숫자 배열 중 무엇이든)을 float32 S×S 로. 모양이 틀리면 null. */
function toFloat32(res: unknown, n: number): Float32Array | null {
  let bytes: Uint8Array | null = null;
  if (res instanceof Uint8Array) bytes = res;
  else if (res instanceof ArrayBuffer) bytes = new Uint8Array(res);
  else if (ArrayBuffer.isView(res)) bytes = new Uint8Array((res as ArrayBufferView).buffer, (res as ArrayBufferView).byteOffset, (res as ArrayBufferView).byteLength);
  else if (Array.isArray(res)) bytes = Uint8Array.from(res as number[]);
  if (!bytes || bytes.length !== n * 4) return null;
  const copy = new Uint8Array(bytes.length);   // 정렬을 보장하려고 복사(256KB)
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
