#!/usr/bin/env node
/**
 * verify-wasm.mjs — 빌드된 native_bake_wasm.cjs 의 핵심 C++ 커널 동작 검증 스크립트.
 * 실행: node modules/native-bake/wasm/verify-wasm.mjs
 */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(__dirname, 'native_bake_wasm.cjs');

if (!existsSync(wasmPath)) {
  console.error('native_bake_wasm.cjs가 없습니다. 먼저 `bash modules/native-bake/wasm/build-wasm.sh` 를 실행하세요.');
  process.exit(1);
}

const require = createRequire(import.meta.url);
const createNativeBakeWasm = require(wasmPath);
const mod = await createNativeBakeWasm();

const allocF64 = (arr) => {
  const ptr = mod._wasm_alloc(arr.length * 8);
  mod.HEAPF64.set(arr, ptr >> 3);
  return ptr;
};
const allocI32 = (arr) => {
  const ptr = mod._wasm_alloc(arr.length * 4);
  mod.HEAP32.set(arr, ptr >> 2);
  return ptr;
};
const allocU8 = (u8) => {
  const ptr = mod._wasm_alloc(u8.byteLength);
  mod.HEAPU8.set(u8, ptr);
  return ptr;
};

console.log('info:', mod.UTF8ToString(mod._wasm_info()));

// 1. stratiform 32x32
{
  const p = allocF64([40, 1234, 0, 0, 0.8, 2, 1, 0]);
  const len = mod._wasm_stratiform(32, p);
  mod._wasm_free(p);
  if (len !== 32 * 32 * 4) throw new Error(`stratiform len mismatch: ${len}`);
  const ptr = mod._wasm_out_ptr();
  const f32 = new Float32Array(mod.HEAPU8.buffer.slice(ptr, ptr + len));
  if (!Number.isFinite(f32[0])) throw new Error('stratiform non-finite');
  console.log('PASS stratiform (32x32):', f32[0].toFixed(4));
}

// 2. barnesMacro 16x16
{
  const iv = allocI32([16, 1, 1, 1]);
  const sc = allocF64([10, 0.35, 6, 0.6]);
  const sm = allocF64([0, 0, 0.5, 0, 0, 0.25, 0, 0, 0.75]);
  const len = mod._wasm_barnes_macro(iv, sc, sm);
  mod._wasm_free(iv); mod._wasm_free(sc); mod._wasm_free(sm);
  if (len !== 16 * 16 * 4) throw new Error(`barnesMacro len mismatch: ${len}`);
  console.log('PASS barnesMacro (16x16):', len, 'bytes');
}

// 3. buildNightTexture 8x4 -> 4x2
{
  const iv = allocI32([8, 4, 4, 2]);
  const src = allocU8(new Uint8Array(8 * 4).fill(180));
  const len = mod._wasm_build_night_texture(iv, src);
  mod._wasm_free(iv); mod._wasm_free(src);
  if (len !== 4 * 2 * 4) throw new Error(`nightTexture len mismatch: ${len}`);
  console.log('PASS buildNightTexture (4x2):', len, 'bytes');
}

console.log('ALL WASM KERNEL CHECKS PASSED');
