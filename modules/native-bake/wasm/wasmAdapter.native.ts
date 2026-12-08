/**
 * wasmAdapter.native.ts — Android/iOS 네이티브 번들 전용 스텁.
 * 네이티브 환경에서는 Expo C++ 모듈(NativeBake)만 사용하며,
 * node:fs를 참조하는 Emscripten WASM 산출물(native_bake_wasm.cjs)이
 * Metro 번들 그래프에 포함되지 않도록 플랫폼 분기로 차단합니다.
 */

export function getWasmNativeBake(): null {
  return null;
}

export function initNativeBakeWasm(_factoryOverride?: unknown): Promise<null> {
  return Promise.resolve(null);
}
