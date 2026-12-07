/**
 * modules/native-bake/index.ts — 날씨·파동장 굽기용 C++ 핵(멀티스레드·NEON)의 TypeScript 다리.
 * 네이티브 빌드가 없는 환경(Web · iOS · 미빌드 개발 클라이언트)에서는 unavailable — 그때는 지금의 JS 굽기를 씁니다.
 */
import { requireOptionalNativeModule } from 'expo';

interface NativeBakeNative {
  info(): string;
  /** [1스레드 ms, 여러 스레드 ms, 검산값] */
  bench(size: number): Promise<number[]>;
}

const Native = requireOptionalNativeModule<NativeBakeNative>('NativeBake');

export function isNativeBakeAvailable(): boolean { return Native !== null; }
export function nativeBakeInfo(): string { return Native ? Native.info() : 'unavailable'; }
export async function nativeBakeBench(size = 512): Promise<{ oneMs: number; manyMs: number; check: number } | null> {
  if (!Native) return null;
  const r = await Native.bench(size);
  return { oneMs: r[0], manyMs: r[1], check: r[2] };
}
