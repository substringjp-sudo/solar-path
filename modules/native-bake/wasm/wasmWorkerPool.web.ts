/**
 * wasmWorkerPool.web.ts — 브라우저 전용 C++17 WASM(`native_bake_wasm.cjs`) Web Worker 멀티코어 병렬 풀.
 *
 * - `COOP`/`COEP` 헤더나 `SharedArrayBuffer` 없이 동작합니다 (Firebase Auth·외부 타일·CDN 충돌 없음).
 * - `/wasm/native_bake_wasm.js`를 각 워커에서 `importScripts`로 독립 로드해,
 *   건물 메시·도시 마스크(PBF)·지형 다듬기·구름 파동장·지평선 프로필 등의 C++ 커널을
 *   UI 메인 스레드 밖에서 최대 4개 코어로 병렬 실행합니다.
 * - 결과 `Uint8Array`는 `Transferable` `ArrayBuffer`로 제로카피 반환합니다.
 */

export type WasmWorkerOp =
  | 'stratiform'
  | 'cirrus'
  | 'bakeWeather'
  | 'wave'
  | 'waveBakeProfile'
  | 'barnesMacro'
  | 'farSunMap'
  | 'buildBuildings'
  | 'buildDeckMesh'
  | 'buildBakedBuildings'
  | 'buildRoads'
  | 'buildNearBuildings'
  | 'buildFarLights'
  | 'selectFarBuildings'
  | 'selectLandmarks'
  | 'buildPontoons'
  | 'packBuildingMesh'
  | 'packBuildingVerts'
  | 'refineNearWalls'
  | 'decodeFarDem'
  | 'buildingHeightTex'
  | 'flattenDemPatch'
  | 'horizonProfile'
  | 'rasterizeUrbanMask'
  | 'rasterizeUrbanMaskFromPbf'
  | 'buildNightTexture'
  | 'buildEarthTerrainMesh'
  | 'bakeGlobalCloudGrid'
  | 'buildRegionalTerrainMesh'
  | 'buildGlobalWindAtlas'
  | 'connectedSeaMask'
  | 'arHorizonProfile'
  | 'assimilateMacroRing'
  | 'canvasCompositeFrame'
  | 'canvasResolveAccum'
  | 'canvasSkyPost'
  | 'canvasDownsample2x2'
  | 'canvasCloudShadow'
  | 'canvasRgbaToLuma'
  | 'canvasPackOpticalMasks'
  | 'buildCityLightPoints'
  | 'cityRaster'
  | 'rasterNearGround'
  | 'raymarchFarHorizonRing';

const WORKER_SCRIPT = /* js */ `
'use strict';
let mod = null;

function allocF64(arr) {
  if (!arr || arr.length === 0) return 0;
  const ptr = mod._wasm_alloc(arr.length * 8);
  mod.HEAPF64.set(arr, ptr >> 3);
  return ptr;
}
function allocI32(arr) {
  if (!arr || arr.length === 0) return 0;
  const ptr = mod._wasm_alloc(arr.length * 4);
  mod.HEAP32.set(arr, ptr >> 2);
  return ptr;
}
function allocU8(bytes) {
  if (!bytes || bytes.byteLength === 0) return 0;
  const ptr = mod._wasm_alloc(bytes.byteLength);
  mod.HEAPU8.set(bytes, ptr);
  return ptr;
}
function freeAll() {
  for (let i = 0; i < arguments.length; i++) {
    const p = arguments[i];
    if (p) mod._wasm_free(p);
  }
}
function readOut(len) {
  if (len <= 0) return null;
  const ptr = mod._wasm_out_ptr();
  const out = new Uint8Array(len);
  out.set(mod.HEAPU8.subarray(ptr, ptr + len));
  return out;
}

function runOp(op, a) {
  switch (op) {
    case 'stratiform': {
      const pPtr = allocF64(a[1]);
      try { return readOut(mod._wasm_stratiform(a[0], pPtr)); }
      finally { freeAll(pPtr); }
    }
    case 'cirrus': {
      const pPtr = allocF64(a[1]);
      try { return readOut(mod._wasm_cirrus(a[0], pPtr)); }
      finally { freeAll(pPtr); }
    }
    case 'bakeWeather': {
      const scPtr = allocF64(a[1]);
      const lsPtr = allocF64(a[2]);
      try { return readOut(mod._wasm_bake_weather(a[0], scPtr, lsPtr)); }
      finally { freeAll(scPtr, lsPtr); }
    }
    case 'wave': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const mdPtr = allocF64(a[2]);
      try { return readOut(mod._wasm_wave(ivPtr, scPtr, mdPtr)); }
      finally { freeAll(ivPtr, scPtr, mdPtr); }
    }
    case 'waveBakeProfile': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const mdPtr = allocF64(a[2]);
      const prPtr = allocF64(a[3]);
      try { return readOut(mod._wasm_wave_bake_profile(ivPtr, scPtr, mdPtr, prPtr)); }
      finally { freeAll(ivPtr, scPtr, mdPtr, prPtr); }
    }
    case 'barnesMacro': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const smPtr = allocF64(a[2]);
      try { return readOut(mod._wasm_barnes_macro(ivPtr, scPtr, smPtr)); }
      finally { freeAll(ivPtr, scPtr, smPtr); }
    }
    case 'farSunMap': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const rpPtr = allocF64(a[2]);
      try { return readOut(mod._wasm_far_sun_map(ivPtr, scPtr, rpPtr)); }
      finally { freeAll(ivPtr, scPtr, rpPtr); }
    }
    case 'buildDeckMesh': {
      const p = allocU8(a[0]);
      try { return readOut(mod._wasm_build_deck_mesh(p, a[0].byteLength)); }
      finally { freeAll(p); }
    }
    case 'buildBakedBuildings': {
      const p = allocU8(a[0]);
      try { return readOut(mod._wasm_build_baked_buildings(p, a[0].byteLength)); }
      finally { freeAll(p); }
    }
    case 'buildNearBuildings': {
      const p = allocU8(a[0]);
      try { return readOut(mod._wasm_build_near_buildings(p, a[0].byteLength)); }
      finally { freeAll(p); }
    }
    case 'buildRoads': {
      const p = allocU8(a[0]);
      try { return readOut(mod._wasm_build_roads(p, a[0].byteLength)); }
      finally { freeAll(p); }
    }
    case 'buildingHeightTex': {
      const tPtr = allocU8(a[3]);
      const rsPtr = allocU8(a[4]);
      const rPtr = allocU8(a[5]);
      try { return readOut(mod._wasm_building_height_tex(a[0], a[1], a[2], tPtr, rsPtr, rPtr, a[5].byteLength)); }
      finally { freeAll(tPtr, rsPtr, rPtr); }
    }
    case 'buildFarLights': {
      const p = allocU8(a[0]);
      try { return readOut(mod._wasm_build_far_lights(p, a[0].byteLength)); }
      finally { freeAll(p); }
    }
    case 'selectFarBuildings': {
      const p = allocU8(a[0]);
      try { return readOut(mod._wasm_select_far_buildings(p, a[0].byteLength)); }
      finally { freeAll(p); }
    }
    case 'selectLandmarks': {
      const p = allocU8(a[0]);
      try { return readOut(mod._wasm_select_landmarks(p, a[0].byteLength)); }
      finally { freeAll(p); }
    }
    case 'buildPontoons': {
      const p = allocU8(a[0]);
      try { return readOut(mod._wasm_build_pontoons(p, a[0].byteLength)); }
      finally { freeAll(p); }
    }
    case 'packBuildingMesh': {
      const p = allocU8(a[0]);
      try { return readOut(mod._wasm_pack_building_mesh(p, a[0].byteLength)); }
      finally { freeAll(p); }
    }
    case 'packBuildingVerts': {
      const p = allocU8(a[0]);
      try { return readOut(mod._wasm_pack_building_verts(p, a[0].byteLength)); }
      finally { freeAll(p); }
    }
    case 'refineNearWalls': {
      const p = allocU8(a[0]);
      try { return readOut(mod._wasm_refine_near_walls(p, a[0].byteLength)); }
      finally { freeAll(p); }
    }
    case 'decodeFarDem': {
      const p = allocU8(a[0]);
      try { return readOut(mod._wasm_decode_far_dem(p, a[0].byteLength)); }
      finally { freeAll(p); }
    }
    case 'buildBuildings': {
      const scPtr = allocF64(a[1]);
      const mPtr = allocU8(a[2]);
      const cPtr = allocU8(a[3]);
      try { return readOut(mod._wasm_build_buildings(a[0], scPtr, mPtr, a[2].byteLength, cPtr, a[3].byteLength)); }
      finally { freeAll(scPtr, mPtr, cPtr); }
    }
    case 'flattenDemPatch': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const rPtr = allocU8(a[2]);
      const cPtr = allocU8(a[3]);
      const wPtr = allocU8(a[4]);
      const flPtr = allocU8(a[5]);
      const fcPtr = allocU8(a[6]);
      const pPtr = allocU8(a[7]);
      try {
        return readOut(mod._wasm_flatten_dem_patch(
          ivPtr, scPtr, rPtr, cPtr, wPtr, a[4].byteLength, flPtr, fcPtr, a[6].byteLength, pPtr,
        ));
      } finally { freeAll(ivPtr, scPtr, rPtr, cPtr, wPtr, flPtr, fcPtr, pPtr); }
    }
    case 'horizonProfile': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const fiPtr = allocU8(a[2]);
      const faPtr = allocU8(a[3]);
      try { return readOut(mod._wasm_horizon_profile(ivPtr, scPtr, fiPtr, faPtr)); }
      finally { freeAll(ivPtr, scPtr, fiPtr, faPtr); }
    }
    case 'rasterizeUrbanMask': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const mPtr = allocU8(a[2]);
      const cPtr = allocU8(a[3]);
      try { return readOut(mod._wasm_rasterize_urban_mask(ivPtr, scPtr, mPtr, cPtr, a[3].byteLength)); }
      finally { freeAll(ivPtr, scPtr, mPtr, cPtr); }
    }
    case 'rasterizeUrbanMaskFromPbf': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const mPtr = allocI32(a[2]);
      const bPtr = allocU8(a[3]);
      try { return readOut(mod._wasm_rasterize_urban_mask_from_pbf(ivPtr, scPtr, mPtr, bPtr, a[3].byteLength)); }
      finally { freeAll(ivPtr, scPtr, mPtr, bPtr); }
    }
    case 'buildNightTexture': {
      const ivPtr = allocI32(a[0]);
      const sPtr = allocU8(a[1]);
      try { return readOut(mod._wasm_build_night_texture(ivPtr, sPtr)); }
      finally { freeAll(ivPtr, sPtr); }
    }
    case 'buildEarthTerrainMesh': {
      const ivPtr = allocI32(a[0]);
      const dPtr = allocU8(a[2]);
      const lPtr = allocU8(a[3]);
      const pPtr = allocU8(a[4]);
      const iPtr = allocU8(a[5]);
      try { return readOut(mod._wasm_build_earth_terrain_mesh(ivPtr, a[1], dPtr, lPtr, pPtr, iPtr)); }
      finally { freeAll(ivPtr, dPtr, lPtr, pPtr, iPtr); }
    }
    case 'bakeGlobalCloudGrid': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const smPtr = allocF64(a[2]);
      try { return readOut(mod._wasm_bake_global_cloud_grid(ivPtr, scPtr, smPtr)); }
      finally { freeAll(ivPtr, scPtr, smPtr); }
    }
    case 'buildRegionalTerrainMesh': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const dPtr = allocU8(a[2]);
      try { return readOut(mod._wasm_build_regional_terrain_mesh(ivPtr, scPtr, dPtr)); }
      finally { freeAll(ivPtr, scPtr, dPtr); }
    }
    case 'buildGlobalWindAtlas': {
      return readOut(mod._wasm_build_global_wind_atlas(a[0]));
    }
    case 'connectedSeaMask': {
      const rPtr = allocU8(a[1]);
      try { return readOut(mod._wasm_connected_sea_mask(a[0], rPtr)); }
      finally { freeAll(rPtr); }
    }
    case 'arHorizonProfile': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const fiPtr = allocU8(a[2]);
      const coPtr = allocU8(a[3]);
      try { return readOut(mod._wasm_ar_horizon_profile(ivPtr, scPtr, fiPtr, coPtr)); }
      finally { freeAll(ivPtr, scPtr, fiPtr, coPtr); }
    }
    case 'assimilateMacroRing': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const stPtr = allocF64(a[2]);
      const rgPtr = allocF64(a[3]);
      try { return readOut(mod._wasm_assimilate_macro_ring(ivPtr, scPtr, stPtr, rgPtr)); }
      finally { freeAll(ivPtr, scPtr, stPtr, rgPtr); }
    }
    case 'canvasCompositeFrame': {
      const ivPtr = allocI32(a[0]);
      const acPtr = allocU8(a[1]);
      const srPtr = allocU8(a[2]);
      try { return readOut(mod._wasm_canvas_composite_frame(ivPtr, acPtr, a[1] ? a[1].byteLength : 0, srPtr, a[2] ? a[2].byteLength : 0)); }
      finally { freeAll(ivPtr, acPtr, srPtr); }
    }
    case 'canvasResolveAccum': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const acPtr = allocU8(a[2]);
      const bsPtr = allocU8(a[3]);
      try { return readOut(mod._wasm_canvas_resolve_accum(ivPtr, scPtr, acPtr, a[2] ? a[2].byteLength : 0, bsPtr, a[3] ? a[3].byteLength : 0)); }
      finally { freeAll(ivPtr, scPtr, acPtr, bsPtr); }
    }
    case 'canvasSkyPost': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const snPtr = allocU8(a[2]);
      const ryPtr = allocU8(a[3]);
      try { return readOut(mod._wasm_canvas_sky_post(ivPtr, scPtr, snPtr, a[2] ? a[2].byteLength : 0, ryPtr, a[3] ? a[3].byteLength : 0)); }
      finally { freeAll(ivPtr, scPtr, snPtr, ryPtr); }
    }
    case 'canvasDownsample2x2': {
      const rwPtr = allocU8(a[1]);
      try { return readOut(mod._wasm_canvas_downsample_2x2(a[0], rwPtr, a[1] ? a[1].byteLength : 0)); }
      finally { freeAll(rwPtr); }
    }
    case 'canvasCloudShadow': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const elPtr = allocF64(a[2]);
      const cvPtr = allocF64(a[3]);
      try { return readOut(mod._wasm_canvas_cloud_shadow(ivPtr, scPtr, elPtr, cvPtr)); }
      finally { freeAll(ivPtr, scPtr, elPtr, cvPtr); }
    }
    case 'canvasRgbaToLuma': {
      const rgPtr = allocU8(a[1]);
      try { return readOut(mod._wasm_canvas_rgba_to_luma(a[0][0], rgPtr, a[1] ? a[1].byteLength : 0)); }
      finally { freeAll(rgPtr); }
    }
    case 'canvasPackOpticalMasks': {
      const ivPtr = allocI32(a[0]);
      const hzPtr = allocU8(a[1]);
      const grPtr = allocU8(a[2]);
      try { return readOut(mod._wasm_canvas_pack_optical_masks(ivPtr, hzPtr, a[1] ? a[1].byteLength : 0, grPtr, a[2] ? a[2].byteLength : 0)); }
      finally { freeAll(ivPtr, hzPtr, grPtr); }
    }
    case 'buildCityLightPoints': {
      const ivPtr = allocI32(a[0]);
      const scPtr = allocF64(a[1]);
      const mpPtr = allocU8(a[2]);
      const ocPtr = allocU8(a[3]);
      try { return readOut(mod._wasm_build_city_light_points(ivPtr, scPtr, mpPtr, a[2] ? a[2].byteLength : 0, ocPtr, a[3] ? a[3].byteLength : 0)); }
      finally { freeAll(ivPtr, scPtr, mpPtr, ocPtr); }
    }
    case 'cityRaster': {
      const pPtr = allocU8(a[1]);
      const rPtr = allocU8(a[2]);
      try { return readOut(mod._wasm_city_raster(a[0][0], pPtr, a[1] ? a[1].byteLength : 0, rPtr, a[2] ? a[2].byteLength : 0)); }
      finally { freeAll(pPtr, rPtr); }
    }
    case 'rasterNearGround': {
      const inPtr = allocU8(a[0]);
      try { return readOut(mod._wasm_raster_near_ground(inPtr, a[0] ? a[0].byteLength : 0)); }
      finally { freeAll(inPtr); }
    }
    case 'raymarchFarHorizonRing': {
      const inPtr = allocU8(a[0]);
      try { return readOut(mod._wasm_raymarch_far_horizon_ring(inPtr, a[0] ? a[0].byteLength : 0)); }
      finally { freeAll(inPtr); }
    }
    default:
      return null;
  }
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (!msg) return;
  if (msg.type === 'init') {
    try {
      importScripts(msg.wasmUrl);
      if (typeof self.createNativeBakeWasm !== 'function') {
        throw new Error('createNativeBakeWasm missing');
      }
      mod = await self.createNativeBakeWasm();
      const info = mod.UTF8ToString(mod._wasm_info());
      self.postMessage({ type: 'ready', info });
    } catch (err) {
      self.postMessage({ type: 'init-error', error: String(err && err.message || err) });
    }
    return;
  }
  if (msg.type === 'call') {
    try {
      const out = runOp(msg.op, msg.args);
      if (out) {
        self.postMessage({ type: 'res', id: msg.id, ok: true, buf: out.buffer }, [out.buffer]);
      } else {
        self.postMessage({ type: 'res', id: msg.id, ok: true, buf: null });
      }
    } catch (err) {
      self.postMessage({ type: 'res', id: msg.id, ok: false, error: String(err && err.message || err) });
    }
  }
};
`;

interface PendingJob {
  id: number;
  op: WasmWorkerOp;
  args: unknown[];
  /** 복사 없이 넘길 버퍼(부른 쪽이 다시 안 쓰는 것만) */
  give?: ArrayBuffer[];
  resolve: (value: Uint8Array | null) => void;
}

interface WorkerSlot {
  worker: Worker;
  ready: boolean;
  busy: boolean;
  current: PendingJob | null;
}

/** 큰 버퍼의 한 토막을 그대로 보내면 브라우저가 버퍼 전체를 복사함(시부야 건물 높이 지도 약 250 ms) — 토막만 떼어 보냄 */
const ownBytes = (a: unknown): unknown => (a instanceof Uint8Array && a.byteLength < a.buffer.byteLength ? a.slice() : a);

export class WasmWorkerPool {
  readonly maxWorkers: number;
  private readonly wasmUrl: string;
  private readonly blobUrl: string;
  private readonly slots: WorkerSlot[] = [];
  private readonly queue: PendingJob[] = [];
  private nextId = 1;
  private baseInfo = 'wasm simd128=1';
  private disposed = false;

  private constructor(wasmUrl: string, blobUrl: string, maxWorkers: number) {
    this.wasmUrl = wasmUrl;
    this.blobUrl = blobUrl;
    this.maxWorkers = maxWorkers;
  }

  static async create(): Promise<WasmWorkerPool | null> {
    if (
      typeof window === 'undefined' ||
      typeof Worker === 'undefined' ||
      typeof Blob === 'undefined' ||
      typeof URL === 'undefined' ||
      !window.location?.origin ||
      window.location.protocol === 'file:'
    ) {
      return null;
    }

    const wasmUrl = new URL('/wasm/native_bake_wasm.js', window.location.origin).href;
    const hw = typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency)
      ? navigator.hardwareConcurrency
      : 4;
    const maxWorkers = Math.max(2, Math.min(4, hw - 1));
    const blob = new Blob([WORKER_SCRIPT], { type: 'application/javascript' });
    const blobUrl = URL.createObjectURL(blob);
    const pool = new WasmWorkerPool(wasmUrl, blobUrl, maxWorkers);

    try {
      await pool.spawnWorker();
      console.log(`[NativeBake] Web Worker WASM pool ready: ${pool.info()}`);
      return pool;
    } catch (err) {
      console.warn('[NativeBake] Web Worker WASM pool init failed, falling back to main thread:', err);
      pool.dispose();
      return null;
    }
  }

  private spawnWorker(): Promise<WorkerSlot> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(this.blobUrl);
      const slot: WorkerSlot = { worker, ready: false, busy: false, current: null };
      let settled = false;

      const failInit = (reason: unknown) => {
        if (settled) return;
        settled = true;
        try { worker.terminate(); } catch { /* ignore */ }
        const idx = this.slots.indexOf(slot);
        if (idx >= 0) this.slots.splice(idx, 1);
        reject(reason instanceof Error ? reason : new Error(String(reason)));
      };

      const timeout = setTimeout(() => failInit('worker-init-timeout'), 8000);

      worker.onerror = (ev) => {
        clearTimeout(timeout);
        if (!settled) {
          failInit(ev?.message || 'worker-error');
          return;
        }
        const job = slot.current;
        slot.current = null;
        slot.busy = false;
        const idx = this.slots.indexOf(slot);
        if (idx >= 0) this.slots.splice(idx, 1);
        try { worker.terminate(); } catch { /* ignore */ }
        if (job) job.resolve(null);
        this.pump();
      };

      worker.onmessage = (ev: MessageEvent) => {
        const msg = ev.data;
        if (!msg) return;
        if (msg.type === 'ready') {
          clearTimeout(timeout);
          if (typeof msg.info === 'string') this.baseInfo = msg.info;
          slot.ready = true;
          if (!settled) {
            settled = true;
            resolve(slot);
          }
          this.pump();
          return;
        }
        if (msg.type === 'init-error') {
          clearTimeout(timeout);
          failInit(msg.error || 'worker-init-error');
          return;
        }
        if (msg.type === 'res') {
          const job = slot.current;
          slot.current = null;
          slot.busy = false;
          if (job && job.id === msg.id) {
            if (msg.ok && msg.buf instanceof ArrayBuffer) {
              job.resolve(new Uint8Array(msg.buf));
            } else {
              job.resolve(null);
            }
          }
          this.pump();
        }
      };

      this.slots.push(slot);
      worker.postMessage({ type: 'init', wasmUrl: this.wasmUrl });
    });
  }

  info(): string {
    return `wasm-worker-pool(${this.slots.length}/${this.maxWorkers}) ${this.baseInfo}`;
  }

  call(op: WasmWorkerOp, args: unknown[], give?: ArrayBuffer[]): Promise<Uint8Array | null> {
    if (this.disposed) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.queue.push({ id: this.nextId++, op, args, give, resolve });
      this.pump();
    });
  }

  private pump(): void {
    if (this.disposed || this.queue.length === 0) return;

    for (const slot of this.slots) {
      if (this.queue.length === 0) return;
      if (slot.ready && !slot.busy) {
        const job = this.queue.shift()!;
        slot.busy = true;
        slot.current = job;
        slot.worker.postMessage({ type: 'call', id: job.id, op: job.op, args: job.args.map(ownBytes) }, job.give ?? []);
      }
    }

    // 대기 중인 작업이 남아 있고 풀 상한 미만이면 새 워커를 지연 증설
    if (this.queue.length > 0 && this.slots.length < this.maxWorkers) {
      void this.spawnWorker().catch(() => {
        /* 기존 워커가 대기열 처리 */
      });
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const slot of this.slots) {
      try { slot.worker.terminate(); } catch { /* ignore */ }
      if (slot.current) slot.current.resolve(null);
    }
    this.slots.length = 0;
    while (this.queue.length > 0) {
      this.queue.shift()!.resolve(null);
    }
    try { URL.revokeObjectURL(this.blobUrl); } catch { /* ignore */ }
  }
}
