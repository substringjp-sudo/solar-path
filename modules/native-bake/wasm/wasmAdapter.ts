/**
 * wasmAdapter.ts — Android JNI(NativeBake)가 없는 Node/Playwright/Web 환경에서
 * 동일한 C++17 헤더(modules/native-bake/android/src/main/cpp/*.h)를
 * Emscripten WASM 바이너리로 직접 실행하는 어댑터입니다.
 *
 * 사전 빌드: `bash modules/native-bake/wasm/build-wasm.sh`
 * (생성물: `modules/native-bake/wasm/native_bake_wasm.cjs`)
 */

import { WasmWorkerPool } from './wasmWorkerPool.web';

export interface WasmBakeNativeLike {
  info(): string;
  bench(size: number): Promise<number[]>;
  stratiform(S: number, p: number[]): Promise<Uint8Array | null>;
  cirrus(S: number, p: number[]): Promise<Uint8Array | null>;
  bakeWeather(S: number, scalars: number[], layerSpecs: number[]): Promise<Uint8Array | null>;
  wave(ints: number[], scalars: number[], modes: number[]): Promise<Uint8Array | null>;
  waveBakeProfile(ints: number[], scalars: number[], modes: number[], profile: number[]): Promise<Uint8Array | null>;
  barnesMacro(ints: number[], scalars: number[], samples: number[]): Uint8Array | null;
  barnesMacroAsync(ints: number[], scalars: number[], samples: number[]): Promise<Uint8Array | null>;
  farSunMap(ints: number[], scalars: number[], ringPts: number[]): Uint8Array | null;
  farSunMapAsync(ints: number[], scalars: number[], ringPts: number[]): Promise<Uint8Array | null>;
  buildDeckMesh(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  buildBakedBuildings(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  buildRoads(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  buildNearBuildings(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  buildFarLights(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  selectFarBuildings(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  selectLandmarks(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  buildPontoons(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  packBuildingMesh(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  packBuildingVerts(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  refineNearWalls(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  decodeFarDem(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  buildBuildings(elemCount: number, scalars: number[], metaBytes: Uint8Array, coordBytes: Uint8Array): Promise<Uint8Array | null>;
  buildingHeightTex(count: number, size: number, halfM: number, topHBytes: Uint8Array, ringStartBytes: Uint8Array, ringBytes: Uint8Array): Uint8Array | null;
  buildingHeightTexAsync(count: number, size: number, halfM: number, topHBytes: Uint8Array, ringStartBytes: Uint8Array, ringBytes: Uint8Array): Promise<Uint8Array | null>;
  flattenDemPatch(
    ints: number[], scalars: number[], rgbaBytes: Uint8Array, coverBytes: Uint8Array,
    waterBytes: Uint8Array, fpLensBytes: Uint8Array, fpCoordsBytes: Uint8Array, paveBytes: Uint8Array,
  ): Promise<Uint8Array | null>;
  horizonProfile(ints: number[], scalars: number[], fineRgba: Uint8Array, farRgba: Uint8Array): Uint8Array | null;
  horizonProfileAsync(ints: number[], scalars: number[], fineRgba: Uint8Array, farRgba: Uint8Array): Promise<Uint8Array | null>;
  rasterizeUrbanMask(ints: number[], scalars: number[], cmdMetaBytes: Uint8Array, cmdCoordsBytes: Uint8Array): Promise<Uint8Array | null>;
  buildNightTexture(ints: number[], srcBytes: Uint8Array): Uint8Array | null;
  buildNightTextureAsync(ints: number[], srcBytes: Uint8Array): Promise<Uint8Array | null>;
  buildEarthTerrainMesh(
    ints: number[], vertExag: number, demElevBytes: Uint8Array, lmRgbaBytes: Uint8Array,
    posBytes: Uint8Array, idxBytes: Uint8Array,
  ): Uint8Array | null;
  buildEarthTerrainMeshAsync(
    ints: number[], vertExag: number, demElevBytes: Uint8Array, lmRgbaBytes: Uint8Array,
    posBytes: Uint8Array, idxBytes: Uint8Array,
  ): Promise<Uint8Array | null>;
  bakeGlobalCloudGrid(ints: number[], scalars: number[], samples: number[]): Uint8Array | null;
  bakeGlobalCloudGridAsync(ints: number[], scalars: number[], samples: number[]): Promise<Uint8Array | null>;
  buildRegionalTerrainMesh(ints: number[], scalars: number[], demRgbaBytes: Uint8Array): Uint8Array | null;
  buildRegionalTerrainMeshAsync(ints: number[], scalars: number[], demRgbaBytes: Uint8Array): Promise<Uint8Array | null>;
  buildGlobalWindAtlas(year: number): Uint8Array | null;
  buildGlobalWindAtlasAsync(year: number): Promise<Uint8Array | null>;
  connectedSeaMask(size: number, rgbaBytes: Uint8Array): Uint8Array | null;
  connectedSeaMaskAsync(size: number, rgbaBytes: Uint8Array): Promise<Uint8Array | null>;
  arHorizonProfile(ints: number[], scalars: number[], fineRgba: Uint8Array, coarseRgba: Uint8Array): Uint8Array | null;
  arHorizonProfileAsync(ints: number[], scalars: number[], fineRgba: Uint8Array, coarseRgba: Uint8Array): Promise<Uint8Array | null>;
  rasterizeUrbanMaskFromPbf(ints: number[], scalars: number[], tileMeta: number[], tileBytes: Uint8Array): Promise<Uint8Array | null>;
  assimilateMacroRing(ints: number[], scalars: number[], stations: number[], ring: number[]): Uint8Array | null;
  assimilateMacroRingAsync(ints: number[], scalars: number[], stations: number[], ring: number[]): Promise<Uint8Array | null>;
  canvasCompositeFrame(ints: number[], accumBytes: Uint8Array, srcRgbaBytes: Uint8Array, gen?: number): Promise<Uint8Array | null>;
  canvasResolveAccum(ints: number[], scalars: number[], accumBytes: Uint8Array, baseBytes: Uint8Array, gen?: number): Promise<Uint8Array | null>;
  canvasSkyPost(ints: number[], scalars: number[], sceneBytes: Uint8Array, rayBytes: Uint8Array, gen?: number): Promise<Uint8Array | null>;
  canvasDownsample2x2(size: number, rawRgbaBytes: Uint8Array): Uint8Array | null;
  canvasDownsample2x2Async(size: number, rawRgbaBytes: Uint8Array, gen?: number): Promise<Uint8Array | null>;
  canvasCloudShadow(ints: number[], scalars: number[], elevs: number[], covers: number[]): Uint8Array | null;
  canvasCloudShadowAsync(ints: number[], scalars: number[], elevs: number[], covers: number[], gen?: number): Promise<Uint8Array | null>;
  canvasRgbaToLuma(ints: number[], rgbaBytes: Uint8Array, gen?: number): Promise<Uint8Array | null>;
  canvasPackOpticalMasks(ints: number[], horizonBytes: Uint8Array, gridsBytes: Uint8Array, gen?: number): Promise<Uint8Array | null>;
  buildCityLightPoints(ints: number[], scalars: number[], mapBytes: Uint8Array, occBytes: Uint8Array, gen?: number): Promise<Uint8Array | null>;
  cityRasterAsync(ints: number[], polyBytes: Uint8Array, roadBytes: Uint8Array): Promise<Uint8Array | null>;
  rasterNearGround(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  raymarchFarHorizonRing(inputBytes: Uint8Array): Promise<Uint8Array | null>;
  photoCvOp(inputBytes: Uint8Array): Uint8Array | null;
}

interface EmscriptenBakeModule {
  HEAPU8: Uint8Array;
  HEAP32: Int32Array;
  HEAPF64: Float64Array;
  UTF8ToString(ptr: number): string;
  _wasm_alloc(n: number): number;
  _wasm_free(ptr: number): void;
  _wasm_out_ptr(): number;
  _wasm_out_len(): number;
  _wasm_info(): number;
  _wasm_stratiform(S: number, pPtr: number): number;
  _wasm_cirrus(S: number, pPtr: number): number;
  _wasm_bake_weather(S: number, scPtr: number, lsPtr: number): number;
  _wasm_wave(ivPtr: number, scPtr: number, mdPtr: number): number;
  _wasm_wave_bake_profile(ivPtr: number, scPtr: number, mdPtr: number, prPtr: number): number;
  _wasm_barnes_macro(ivPtr: number, scPtr: number, smPtr: number): number;
  _wasm_far_sun_map(ivPtr: number, scPtr: number, rpPtr: number): number;
  _wasm_build_deck_mesh(inPtr: number, inLen: number): number;
  _wasm_build_baked_buildings(inPtr: number, inLen: number): number;
  _wasm_build_roads(inPtr: number, inLen: number): number;
  _wasm_build_near_buildings(inPtr: number, inLen: number): number;
  _wasm_build_far_lights(inPtr: number, inLen: number): number;
  _wasm_select_far_buildings(inPtr: number, inLen: number): number;
  _wasm_select_landmarks(inPtr: number, inLen: number): number;
  _wasm_build_pontoons(inPtr: number, inLen: number): number;
  _wasm_pack_building_mesh(inPtr: number, inLen: number): number;
  _wasm_pack_building_verts(inPtr: number, inLen: number): number;
  _wasm_refine_near_walls(inPtr: number, inLen: number): number;
  _wasm_decode_far_dem(inPtr: number, inLen: number): number;
  _wasm_build_buildings(elemCount: number, scPtr: number, metaPtr: number, metaLen: number, coordPtr: number, coordLen: number): number;
  _wasm_building_height_tex(count: number, size: number, halfM: number, topHPtr: number, rsPtr: number, ringPtr: number, ringLen: number): number;
  _wasm_flatten_dem_patch(
    ivPtr: number, scPtr: number, rgbaPtr: number, coverPtr: number,
    waterPtr: number, waterLen: number, fpLensPtr: number, fpCoordsPtr: number, fpCoordsLen: number, pavePtr: number,
  ): number;
  _wasm_horizon_profile(ivPtr: number, scPtr: number, finePtr: number, farPtr: number): number;
  _wasm_rasterize_urban_mask(ivPtr: number, scPtr: number, metaPtr: number, coordPtr: number, coordLen: number): number;
  _wasm_build_night_texture(ivPtr: number, srcPtr: number): number;
  _wasm_build_earth_terrain_mesh(
    ivPtr: number, vertExag: number, demPtr: number, lmPtr: number, posPtr: number, idxPtr: number,
  ): number;
  _wasm_bake_global_cloud_grid(ivPtr: number, scPtr: number, smPtr: number): number;
  _wasm_build_regional_terrain_mesh(ivPtr: number, scPtr: number, demPtr: number): number;
  _wasm_build_global_wind_atlas(year: number): number;
  _wasm_connected_sea_mask(size: number, rgbaPtr: number): number;
  _wasm_ar_horizon_profile(ivPtr: number, scPtr: number, finePtr: number, coarsePtr: number): number;
  _wasm_rasterize_urban_mask_from_pbf(ivPtr: number, scPtr: number, metaPtr: number, tilePtr: number, totalLen: number): number;
  _wasm_assimilate_macro_ring(ivPtr: number, scPtr: number, stPtr: number, rgPtr: number): number;
  _wasm_canvas_composite_frame(ivPtr: number, acPtr: number, acLen: number, srPtr: number, srLen: number): number;
  _wasm_canvas_resolve_accum(ivPtr: number, scPtr: number, acPtr: number, acLen: number, bsPtr: number, bsLen: number): number;
  _wasm_canvas_sky_post(ivPtr: number, scPtr: number, snPtr: number, snLen: number, ryPtr: number, ryLen: number): number;
  _wasm_canvas_downsample_2x2(size: number, rwPtr: number, rwLen: number): number;
  _wasm_canvas_cloud_shadow(ivPtr: number, scPtr: number, elPtr: number, cvPtr: number): number;
  _wasm_canvas_rgba_to_luma(pixelCount: number, rgPtr: number, rgLen: number): number;
  _wasm_canvas_pack_optical_masks(ivPtr: number, hzPtr: number, hzLen: number, grPtr: number, grLen: number): number;
  _wasm_build_city_light_points(ivPtr: number, scPtr: number, mpPtr: number, mpLen: number, ocPtr: number, ocLen: number): number;
  _wasm_city_raster(px: number, pPtr: number, pLen: number, rPtr: number, rLen: number): number;
  _wasm_raster_near_ground(inPtr: number, inLen: number): number;
  _wasm_raymarch_far_horizon_ring(inPtr: number, inLen: number): number;
  _wasm_photo_cv_op(inPtr: number, inLen: number): number;
}

let cachedAdapter: WasmBakeNativeLike | null = null;
let initPromise: Promise<WasmBakeNativeLike | null> | null = null;

function createAdapter(mod: EmscriptenBakeModule): WasmBakeNativeLike {
  const allocF64 = (arr: readonly number[]): number => {
    if (arr.length === 0) return 0;
    const ptr = mod._wasm_alloc(arr.length * 8);
    mod.HEAPF64.set(arr, ptr >> 3);
    return ptr;
  };
  const allocI32 = (arr: readonly number[]): number => {
    if (arr.length === 0) return 0;
    const ptr = mod._wasm_alloc(arr.length * 4);
    mod.HEAP32.set(arr, ptr >> 2);
    return ptr;
  };
  const allocU8 = (bytes: Uint8Array): number => {
    if (bytes.byteLength === 0) return 0;
    const ptr = mod._wasm_alloc(bytes.byteLength);
    mod.HEAPU8.set(bytes, ptr);
    return ptr;
  };
  const freeAll = (...ptrs: number[]) => {
    for (const p of ptrs) if (p !== 0) mod._wasm_free(p);
  };
  const readOut = (len: number): Uint8Array | null => {
    if (len <= 0) return null;
    const ptr = mod._wasm_out_ptr();
    const out = new Uint8Array(len);
    out.set(mod.HEAPU8.subarray(ptr, ptr + len));
    return out;
  };

  const adapter: WasmBakeNativeLike = {
    info: () => mod.UTF8ToString(mod._wasm_info()),
    bench: async () => [0, 0, 0],
    stratiform: async (S, p) => {
      const pPtr = allocF64(p);
      try { return readOut(mod._wasm_stratiform(S, pPtr)); }
      finally { freeAll(pPtr); }
    },
    cirrus: async (S, p) => {
      const pPtr = allocF64(p);
      try { return readOut(mod._wasm_cirrus(S, pPtr)); }
      finally { freeAll(pPtr); }
    },
    bakeWeather: async (S, scalars, layerSpecs) => {
      const scPtr = allocF64(scalars);
      const lsPtr = allocF64(layerSpecs);
      try { return readOut(mod._wasm_bake_weather(S, scPtr, lsPtr)); }
      finally { freeAll(scPtr, lsPtr); }
    },
    wave: async (ints, scalars, modes) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const mdPtr = allocF64(modes);
      try { return readOut(mod._wasm_wave(ivPtr, scPtr, mdPtr)); }
      finally { freeAll(ivPtr, scPtr, mdPtr); }
    },
    waveBakeProfile: async (ints, scalars, modes, profile) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const mdPtr = allocF64(modes);
      const prPtr = allocF64(profile);
      try { return readOut(mod._wasm_wave_bake_profile(ivPtr, scPtr, mdPtr, prPtr)); }
      finally { freeAll(ivPtr, scPtr, mdPtr, prPtr); }
    },
    barnesMacro: (ints, scalars, samples) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const smPtr = allocF64(samples);
      try { return readOut(mod._wasm_barnes_macro(ivPtr, scPtr, smPtr)); }
      finally { freeAll(ivPtr, scPtr, smPtr); }
    },
    barnesMacroAsync: async (ints, scalars, samples) => adapter.barnesMacro(ints, scalars, samples),
    farSunMap: (ints, scalars, ringPts) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const rpPtr = allocF64(ringPts);
      try { return readOut(mod._wasm_far_sun_map(ivPtr, scPtr, rpPtr)); }
      finally { freeAll(ivPtr, scPtr, rpPtr); }
    },
    farSunMapAsync: async (ints, scalars, ringPts) => adapter.farSunMap(ints, scalars, ringPts),
    buildDeckMesh: async (inputBytes) => {
      const p = allocU8(inputBytes);
      try { return readOut(mod._wasm_build_deck_mesh(p, inputBytes.byteLength)); }
      finally { freeAll(p); }
    },
    buildBakedBuildings: async (inputBytes) => {
      const p = allocU8(inputBytes);
      try { return readOut(mod._wasm_build_baked_buildings(p, inputBytes.byteLength)); }
      finally { freeAll(p); }
    },
    buildRoads: async (inputBytes) => {
      const p = allocU8(inputBytes);
      try { return readOut(mod._wasm_build_roads(p, inputBytes.byteLength)); }
      finally { freeAll(p); }
    },
    buildNearBuildings: async (inputBytes) => {
      const p = allocU8(inputBytes);
      try { return readOut(mod._wasm_build_near_buildings(p, inputBytes.byteLength)); }
      finally { freeAll(p); }
    },
    packBuildingMesh: async (inputBytes) => {
      const p = allocU8(inputBytes);
      try { return readOut(mod._wasm_pack_building_mesh(p, inputBytes.byteLength)); }
      finally { freeAll(p); }
    },
    packBuildingVerts: async (inputBytes) => {
      const p = allocU8(inputBytes);
      try { return readOut(mod._wasm_pack_building_verts(p, inputBytes.byteLength)); }
      finally { freeAll(p); }
    },
    refineNearWalls: async (inputBytes) => {
      const p = allocU8(inputBytes);
      try { return readOut(mod._wasm_refine_near_walls(p, inputBytes.byteLength)); }
      finally { freeAll(p); }
    },
    decodeFarDem: async (inputBytes) => {
      const p = allocU8(inputBytes);
      try { return readOut(mod._wasm_decode_far_dem(p, inputBytes.byteLength)); }
      finally { freeAll(p); }
    },
    buildFarLights: async (inputBytes) => {
      const p = allocU8(inputBytes);
      try { return readOut(mod._wasm_build_far_lights(p, inputBytes.byteLength)); }
      finally { freeAll(p); }
    },
    selectFarBuildings: async (inputBytes) => {
      const p = allocU8(inputBytes);
      try { return readOut(mod._wasm_select_far_buildings(p, inputBytes.byteLength)); }
      finally { freeAll(p); }
    },
    selectLandmarks: async (inputBytes) => {
      const p = allocU8(inputBytes);
      try { return readOut(mod._wasm_select_landmarks(p, inputBytes.byteLength)); }
      finally { freeAll(p); }
    },
    buildPontoons: async (inputBytes) => {
      const p = allocU8(inputBytes);
      try { return readOut(mod._wasm_build_pontoons(p, inputBytes.byteLength)); }
      finally { freeAll(p); }
    },
    buildBuildings: async (elemCount, scalars, metaBytes, coordBytes) => {
      const scPtr = allocF64(scalars);
      const mPtr = allocU8(metaBytes);
      const cPtr = allocU8(coordBytes);
      try { return readOut(mod._wasm_build_buildings(elemCount, scPtr, mPtr, metaBytes.byteLength, cPtr, coordBytes.byteLength)); }
      finally { freeAll(scPtr, mPtr, cPtr); }
    },
    buildingHeightTex: (count, size, halfM, topHBytes, ringStartBytes, ringBytes) => {
      const tPtr = allocU8(topHBytes);
      const rsPtr = allocU8(ringStartBytes);
      const rPtr = allocU8(ringBytes);
      try { return readOut(mod._wasm_building_height_tex(count, size, halfM, tPtr, rsPtr, rPtr, ringBytes.byteLength)); }
      finally { freeAll(tPtr, rsPtr, rPtr); }
    },
    buildingHeightTexAsync: async (count, size, halfM, topHBytes, ringStartBytes, ringBytes) => {
      const tPtr = allocU8(topHBytes);
      const rsPtr = allocU8(ringStartBytes);
      const rPtr = allocU8(ringBytes);
      try { return readOut(mod._wasm_building_height_tex(count, size, halfM, tPtr, rsPtr, rPtr, ringBytes.byteLength)); }
      finally { freeAll(tPtr, rsPtr, rPtr); }
    },
    flattenDemPatch: async (ints, scalars, rgbaBytes, coverBytes, waterBytes, fpLensBytes, fpCoordsBytes, paveBytes) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const rPtr = allocU8(rgbaBytes);
      const cPtr = allocU8(coverBytes);
      const wPtr = allocU8(waterBytes);
      const flPtr = allocU8(fpLensBytes);
      const fcPtr = allocU8(fpCoordsBytes);
      const pPtr = allocU8(paveBytes);
      try {
        return readOut(mod._wasm_flatten_dem_patch(
          ivPtr, scPtr, rPtr, cPtr, wPtr, waterBytes.byteLength, flPtr, fcPtr, fpCoordsBytes.byteLength, pPtr,
        ));
      } finally {
        freeAll(ivPtr, scPtr, rPtr, cPtr, wPtr, flPtr, fcPtr, pPtr);
      }
    },
    horizonProfile: (ints, scalars, fineRgba, farRgba) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const fiPtr = allocU8(fineRgba);
      const faPtr = allocU8(farRgba);
      try { return readOut(mod._wasm_horizon_profile(ivPtr, scPtr, fiPtr, faPtr)); }
      finally { freeAll(ivPtr, scPtr, fiPtr, faPtr); }
    },
    horizonProfileAsync: async (ints, scalars, fineRgba, farRgba) => adapter.horizonProfile(ints, scalars, fineRgba, farRgba),
    rasterizeUrbanMask: async (ints, scalars, cmdMetaBytes, cmdCoordsBytes) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const mPtr = allocU8(cmdMetaBytes);
      const cPtr = allocU8(cmdCoordsBytes);
      try { return readOut(mod._wasm_rasterize_urban_mask(ivPtr, scPtr, mPtr, cPtr, cmdCoordsBytes.byteLength)); }
      finally { freeAll(ivPtr, scPtr, mPtr, cPtr); }
    },
    buildNightTexture: (ints, srcBytes) => {
      const ivPtr = allocI32(ints);
      const sPtr = allocU8(srcBytes);
      try { return readOut(mod._wasm_build_night_texture(ivPtr, sPtr)); }
      finally { freeAll(ivPtr, sPtr); }
    },
    buildNightTextureAsync: async (ints, srcBytes) => adapter.buildNightTexture(ints, srcBytes),
    buildEarthTerrainMesh: (ints, vertExag, demElevBytes, lmRgbaBytes, posBytes, idxBytes) => {
      const ivPtr = allocI32(ints);
      const dPtr = allocU8(demElevBytes);
      const lPtr = allocU8(lmRgbaBytes);
      const pPtr = allocU8(posBytes);
      const iPtr = allocU8(idxBytes);
      try { return readOut(mod._wasm_build_earth_terrain_mesh(ivPtr, vertExag, dPtr, lPtr, pPtr, iPtr)); }
      finally { freeAll(ivPtr, dPtr, lPtr, pPtr, iPtr); }
    },
    buildEarthTerrainMeshAsync: async (ints, vertExag, demElevBytes, lmRgbaBytes, posBytes, idxBytes) =>
      adapter.buildEarthTerrainMesh(ints, vertExag, demElevBytes, lmRgbaBytes, posBytes, idxBytes),
    bakeGlobalCloudGrid: (ints, scalars, samples) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const smPtr = allocF64(samples);
      try { return readOut(mod._wasm_bake_global_cloud_grid(ivPtr, scPtr, smPtr)); }
      finally { freeAll(ivPtr, scPtr, smPtr); }
    },
    bakeGlobalCloudGridAsync: async (ints, scalars, samples) => adapter.bakeGlobalCloudGrid(ints, scalars, samples),
    buildRegionalTerrainMesh: (ints, scalars, demRgbaBytes) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const dPtr = allocU8(demRgbaBytes);
      try { return readOut(mod._wasm_build_regional_terrain_mesh(ivPtr, scPtr, dPtr)); }
      finally { freeAll(ivPtr, scPtr, dPtr); }
    },
    buildRegionalTerrainMeshAsync: async (ints, scalars, demRgbaBytes) =>
      adapter.buildRegionalTerrainMesh(ints, scalars, demRgbaBytes),
    buildGlobalWindAtlas: (year) => {
      return readOut(mod._wasm_build_global_wind_atlas(year));
    },
    buildGlobalWindAtlasAsync: async (year) => adapter.buildGlobalWindAtlas(year),
    connectedSeaMask: (size, rgbaBytes) => {
      const rPtr = allocU8(rgbaBytes);
      try { return readOut(mod._wasm_connected_sea_mask(size, rPtr)); }
      finally { freeAll(rPtr); }
    },
    connectedSeaMaskAsync: async (size, rgbaBytes) => adapter.connectedSeaMask(size, rgbaBytes),
    arHorizonProfile: (ints, scalars, fineRgba, coarseRgba) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const fiPtr = allocU8(fineRgba);
      const coPtr = allocU8(coarseRgba);
      try { return readOut(mod._wasm_ar_horizon_profile(ivPtr, scPtr, fiPtr, coPtr)); }
      finally { freeAll(ivPtr, scPtr, fiPtr, coPtr); }
    },
    arHorizonProfileAsync: async (ints, scalars, fineRgba, coarseRgba) =>
      adapter.arHorizonProfile(ints, scalars, fineRgba, coarseRgba),
    rasterizeUrbanMaskFromPbf: async (ints, scalars, tileMeta, tileBytes) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const mPtr = allocI32(tileMeta);
      const bPtr = allocU8(tileBytes);
      try { return readOut(mod._wasm_rasterize_urban_mask_from_pbf(ivPtr, scPtr, mPtr, bPtr, tileBytes.byteLength)); }
      finally { freeAll(ivPtr, scPtr, mPtr, bPtr); }
    },
    assimilateMacroRing: (ints, scalars, stations, ring) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const stPtr = allocF64(stations);
      const rgPtr = allocF64(ring);
      try { return readOut(mod._wasm_assimilate_macro_ring(ivPtr, scPtr, stPtr, rgPtr)); }
      finally { freeAll(ivPtr, scPtr, stPtr, rgPtr); }
    },
    assimilateMacroRingAsync: async (ints, scalars, stations, ring) =>
      adapter.assimilateMacroRing(ints, scalars, stations, ring),
    canvasCompositeFrame: async (ints, accumBytes, srcRgbaBytes) => {
      const ivPtr = allocI32(ints);
      const acPtr = allocU8(accumBytes);
      const srPtr = allocU8(srcRgbaBytes);
      try { return readOut(mod._wasm_canvas_composite_frame(ivPtr, acPtr, accumBytes.byteLength, srPtr, srcRgbaBytes.byteLength)); }
      finally { freeAll(ivPtr, acPtr, srPtr); }
    },
    canvasResolveAccum: async (ints, scalars, accumBytes, baseBytes) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const acPtr = allocU8(accumBytes);
      const bsPtr = allocU8(baseBytes);
      try { return readOut(mod._wasm_canvas_resolve_accum(ivPtr, scPtr, acPtr, accumBytes.byteLength, bsPtr, baseBytes.byteLength)); }
      finally { freeAll(ivPtr, scPtr, acPtr, bsPtr); }
    },
    canvasSkyPost: async (ints, scalars, sceneBytes, rayBytes) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const snPtr = allocU8(sceneBytes);
      const ryPtr = allocU8(rayBytes);
      try { return readOut(mod._wasm_canvas_sky_post(ivPtr, scPtr, snPtr, sceneBytes.byteLength, ryPtr, rayBytes.byteLength)); }
      finally { freeAll(ivPtr, scPtr, snPtr, ryPtr); }
    },
    canvasDownsample2x2: (size, rawRgbaBytes) => {
      const rwPtr = allocU8(rawRgbaBytes);
      try { return readOut(mod._wasm_canvas_downsample_2x2(size, rwPtr, rawRgbaBytes.byteLength)); }
      finally { freeAll(rwPtr); }
    },
    canvasDownsample2x2Async: async (size, rawRgbaBytes) => adapter.canvasDownsample2x2(size, rawRgbaBytes),
    canvasCloudShadow: (ints, scalars, elevs, covers) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const elPtr = allocF64(elevs);
      const cvPtr = allocF64(covers);
      try { return readOut(mod._wasm_canvas_cloud_shadow(ivPtr, scPtr, elPtr, cvPtr)); }
      finally { freeAll(ivPtr, scPtr, elPtr, cvPtr); }
    },
    canvasCloudShadowAsync: async (ints, scalars, elevs, covers) => adapter.canvasCloudShadow(ints, scalars, elevs, covers),
    canvasRgbaToLuma: async (ints, rgbaBytes) => {
      const rgPtr = allocU8(rgbaBytes);
      try { return readOut(mod._wasm_canvas_rgba_to_luma(ints[0] ?? 0, rgPtr, rgbaBytes.byteLength)); }
      finally { freeAll(rgPtr); }
    },
    canvasPackOpticalMasks: async (ints, horizonBytes, gridsBytes) => {
      const ivPtr = allocI32(ints);
      const hzPtr = allocU8(horizonBytes);
      const grPtr = allocU8(gridsBytes);
      try { return readOut(mod._wasm_canvas_pack_optical_masks(ivPtr, hzPtr, horizonBytes.byteLength, grPtr, gridsBytes.byteLength)); }
      finally { freeAll(ivPtr, hzPtr, grPtr); }
    },
    buildCityLightPoints: async (ints, scalars, mapBytes, occBytes) => {
      const ivPtr = allocI32(ints);
      const scPtr = allocF64(scalars);
      const mpPtr = allocU8(mapBytes);
      const ocPtr = allocU8(occBytes);
      try { return readOut(mod._wasm_build_city_light_points(ivPtr, scPtr, mpPtr, mapBytes.byteLength, ocPtr, occBytes.byteLength)); }
      finally { freeAll(ivPtr, scPtr, mpPtr, ocPtr); }
    },
    cityRasterAsync: async (ints, polyBytes, roadBytes) => {
      const pPtr = allocU8(polyBytes);
      const rPtr = allocU8(roadBytes);
      try { return readOut(mod._wasm_city_raster(ints[0] ?? 0, pPtr, polyBytes.byteLength, rPtr, roadBytes.byteLength)); }
      finally { freeAll(pPtr, rPtr); }
    },
    rasterNearGround: async (inputBytes) => {
      const inPtr = allocU8(inputBytes);
      try { return readOut(mod._wasm_raster_near_ground(inPtr, inputBytes.byteLength)); }
      finally { freeAll(inPtr); }
    },
    raymarchFarHorizonRing: async (inputBytes) => {
      const inPtr = allocU8(inputBytes);
      try { return readOut(mod._wasm_raymarch_far_horizon_ring(inPtr, inputBytes.byteLength)); }
      finally { freeAll(inPtr); }
    },
    photoCvOp: (inputBytes) => {
      const inPtr = allocU8(inputBytes);
      try { return readOut(mod._wasm_photo_cv_op(inPtr, inputBytes.byteLength)); }
      finally { freeAll(inPtr); }
    },
  };
  return adapter;
}

function createPoolBackedAdapter(
  pool: WasmWorkerPool,
  getSync: () => WasmBakeNativeLike | null,
): WasmBakeNativeLike {
  return {
    info: () => pool.info(),
    bench: async () => [0, 0, 0],
    stratiform: (S, p) => pool.call('stratiform', [S, p]),
    cirrus: (S, p) => pool.call('cirrus', [S, p]),
    bakeWeather: (S, scalars, layerSpecs) => pool.call('bakeWeather', [S, scalars, layerSpecs]),
    wave: (ints, scalars, modes) => pool.call('wave', [ints, scalars, modes]),
    waveBakeProfile: (ints, scalars, modes, profile) => pool.call('waveBakeProfile', [ints, scalars, modes, profile]),
    barnesMacro: (ints, scalars, samples) => getSync()?.barnesMacro(ints, scalars, samples) ?? null,
    barnesMacroAsync: (ints, scalars, samples) => pool.call('barnesMacro', [ints, scalars, samples]),
    farSunMap: (ints, scalars, ringPts) => getSync()?.farSunMap(ints, scalars, ringPts) ?? null,
    farSunMapAsync: (ints, scalars, ringPts) => pool.call('farSunMap', [ints, scalars, ringPts]),
    buildDeckMesh: (inputBytes) => pool.call('buildDeckMesh', [inputBytes]),
    buildBakedBuildings: (inputBytes) => pool.call('buildBakedBuildings', [inputBytes]),
    buildRoads: (inputBytes) => pool.call('buildRoads', [inputBytes]),
    buildNearBuildings: (inputBytes) => pool.call('buildNearBuildings', [inputBytes], [inputBytes.buffer as ArrayBuffer]),
    buildFarLights: (inputBytes) => pool.call('buildFarLights', [inputBytes], [inputBytes.buffer as ArrayBuffer]),
    selectFarBuildings: (inputBytes) => pool.call('selectFarBuildings', [inputBytes], [inputBytes.buffer as ArrayBuffer]),
    buildPontoons: (inputBytes) => pool.call('buildPontoons', [inputBytes], [inputBytes.buffer as ArrayBuffer]),
    selectLandmarks: (inputBytes) => pool.call('selectLandmarks', [inputBytes], [inputBytes.buffer as ArrayBuffer]),
    packBuildingMesh: (inputBytes) => pool.call('packBuildingMesh', [inputBytes], [inputBytes.buffer as ArrayBuffer]),
    packBuildingVerts: (inputBytes) => pool.call('packBuildingVerts', [inputBytes], [inputBytes.buffer as ArrayBuffer]),
    refineNearWalls: (inputBytes) => pool.call('refineNearWalls', [inputBytes], [inputBytes.buffer as ArrayBuffer]),
    decodeFarDem: (inputBytes) => pool.call('decodeFarDem', [inputBytes], [inputBytes.buffer as ArrayBuffer]),
    buildBuildings: (elemCount, scalars, metaBytes, coordBytes) =>
      pool.call('buildBuildings', [elemCount, scalars, metaBytes, coordBytes]),
    buildingHeightTex: (count, size, halfM, topHBytes, ringStartBytes, ringBytes) =>
      getSync()?.buildingHeightTex(count, size, halfM, topHBytes, ringStartBytes, ringBytes) ?? null,
    buildingHeightTexAsync: (count, size, halfM, topHBytes, ringStartBytes, ringBytes) =>
      pool.call('buildingHeightTex', [count, size, halfM, topHBytes, ringStartBytes, ringBytes]),
    flattenDemPatch: (ints, scalars, rgbaBytes, coverBytes, waterBytes, fpLensBytes, fpCoordsBytes, paveBytes) =>
      pool.call('flattenDemPatch', [ints, scalars, rgbaBytes, coverBytes, waterBytes, fpLensBytes, fpCoordsBytes, paveBytes]),
    horizonProfile: (ints, scalars, fineRgba, farRgba) =>
      getSync()?.horizonProfile(ints, scalars, fineRgba, farRgba) ?? null,
    horizonProfileAsync: (ints, scalars, fineRgba, farRgba) =>
      pool.call('horizonProfile', [ints, scalars, fineRgba, farRgba]),
    rasterizeUrbanMask: (ints, scalars, cmdMetaBytes, cmdCoordsBytes) =>
      pool.call('rasterizeUrbanMask', [ints, scalars, cmdMetaBytes, cmdCoordsBytes]),
    buildNightTexture: (ints, srcBytes) => getSync()?.buildNightTexture(ints, srcBytes) ?? null,
    buildNightTextureAsync: (ints, srcBytes) => pool.call('buildNightTexture', [ints, srcBytes]),
    buildEarthTerrainMesh: (ints, vertExag, demElevBytes, lmRgbaBytes, posBytes, idxBytes) =>
      getSync()?.buildEarthTerrainMesh(ints, vertExag, demElevBytes, lmRgbaBytes, posBytes, idxBytes) ?? null,
    buildEarthTerrainMeshAsync: (ints, vertExag, demElevBytes, lmRgbaBytes, posBytes, idxBytes) =>
      pool.call('buildEarthTerrainMesh', [ints, vertExag, demElevBytes, lmRgbaBytes, posBytes, idxBytes]),
    bakeGlobalCloudGrid: (ints, scalars, samples) => getSync()?.bakeGlobalCloudGrid(ints, scalars, samples) ?? null,
    bakeGlobalCloudGridAsync: (ints, scalars, samples) => pool.call('bakeGlobalCloudGrid', [ints, scalars, samples]),
    buildRegionalTerrainMesh: (ints, scalars, demRgbaBytes) =>
      getSync()?.buildRegionalTerrainMesh(ints, scalars, demRgbaBytes) ?? null,
    buildRegionalTerrainMeshAsync: (ints, scalars, demRgbaBytes) =>
      pool.call('buildRegionalTerrainMesh', [ints, scalars, demRgbaBytes]),
    buildGlobalWindAtlas: (year) => getSync()?.buildGlobalWindAtlas(year) ?? null,
    buildGlobalWindAtlasAsync: (year) => pool.call('buildGlobalWindAtlas', [year]),
    connectedSeaMask: (size, rgbaBytes) => getSync()?.connectedSeaMask(size, rgbaBytes) ?? null,
    connectedSeaMaskAsync: (size, rgbaBytes) => pool.call('connectedSeaMask', [size, rgbaBytes]),
    arHorizonProfile: (ints, scalars, fineRgba, coarseRgba) =>
      getSync()?.arHorizonProfile(ints, scalars, fineRgba, coarseRgba) ?? null,
    arHorizonProfileAsync: (ints, scalars, fineRgba, coarseRgba) =>
      pool.call('arHorizonProfile', [ints, scalars, fineRgba, coarseRgba]),
    rasterizeUrbanMaskFromPbf: (ints, scalars, tileMeta, tileBytes) =>
      pool.call('rasterizeUrbanMaskFromPbf', [ints, scalars, tileMeta, tileBytes]),
    assimilateMacroRing: (ints, scalars, stations, ring) =>
      getSync()?.assimilateMacroRing(ints, scalars, stations, ring) ?? null,
    assimilateMacroRingAsync: (ints, scalars, stations, ring) =>
      pool.call('assimilateMacroRing', [ints, scalars, stations, ring]),
    canvasCompositeFrame: (ints, accumBytes, srcRgbaBytes) =>
      pool.call('canvasCompositeFrame', [ints, accumBytes, srcRgbaBytes]),
    canvasResolveAccum: (ints, scalars, accumBytes, baseBytes) =>
      pool.call('canvasResolveAccum', [ints, scalars, accumBytes, baseBytes]),
    canvasSkyPost: (ints, scalars, sceneBytes, rayBytes) =>
      pool.call('canvasSkyPost', [ints, scalars, sceneBytes, rayBytes]),
    canvasDownsample2x2: (size, rawRgbaBytes) =>
      getSync()?.canvasDownsample2x2(size, rawRgbaBytes) ?? null,
    canvasDownsample2x2Async: (size, rawRgbaBytes) =>
      pool.call('canvasDownsample2x2', [size, rawRgbaBytes]),
    canvasCloudShadow: (ints, scalars, elevs, covers) =>
      getSync()?.canvasCloudShadow(ints, scalars, elevs, covers) ?? null,
    canvasCloudShadowAsync: (ints, scalars, elevs, covers) =>
      pool.call('canvasCloudShadow', [ints, scalars, elevs, covers]),
    canvasRgbaToLuma: (ints, rgbaBytes) =>
      pool.call('canvasRgbaToLuma', [ints, rgbaBytes]),
    canvasPackOpticalMasks: (ints, horizonBytes, gridsBytes) =>
      pool.call('canvasPackOpticalMasks', [ints, horizonBytes, gridsBytes]),
    buildCityLightPoints: (ints, scalars, mapBytes, occBytes) =>
      pool.call('buildCityLightPoints', [ints, scalars, mapBytes, occBytes]),
    cityRasterAsync: (ints, polyBytes, roadBytes) =>
      pool.call('cityRaster', [ints, polyBytes, roadBytes]),
    rasterNearGround: (inputBytes) => pool.call('rasterNearGround', [inputBytes], [inputBytes.buffer as ArrayBuffer]),
    raymarchFarHorizonRing: (inputBytes) => pool.call('raymarchFarHorizonRing', [inputBytes], [inputBytes.buffer as ArrayBuffer]),
    photoCvOp: (inputBytes) => getSync()?.photoCvOp(inputBytes) ?? null,
  };
}

/**
 * 이미 초기화된 WASM 어댑터를 동기적으로 반환합니다.
 * `initNativeBakeWasm()` 완료 전에는 null입니다.
 */
export function getWasmNativeBake(): WasmBakeNativeLike | null {
  return cachedAdapter;
}

/**
 * Emscripten WASM 모듈(`native_bake_wasm.cjs`)을 비동기로 로드해 활성화합니다.
 * 빌드되지 않았거나 React Native 네이티브 환경이면 null을 반환합니다.
 */
async function loadMainThreadAdapter(
  factoryOverride?: () => Promise<EmscriptenBakeModule>,
): Promise<WasmBakeNativeLike | null> {
  try {
    let factory = factoryOverride;
    if (!factory) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const loaded = require('./native_bake_wasm.cjs');
      factory = typeof loaded === 'function' ? loaded : loaded?.default;
    }
    if (typeof factory !== 'function') return null;
    const mod = await factory();
    return createAdapter(mod);
  } catch {
    return null;
  }
}

export function initNativeBakeWasm(
  factoryOverride?: () => Promise<EmscriptenBakeModule>,
): Promise<WasmBakeNativeLike | null> {
  if (cachedAdapter) return Promise.resolve(cachedAdapter);
  if (initPromise) return initPromise;
  initPromise = (async () => {
    // 브라우저 환경에서는 Web Worker WASM 풀을 우선 기동해 모든 비동기 C++ 커널을 메인 스레드 밖에서 병렬 실행
    if (!factoryOverride) {
      const pool = await WasmWorkerPool.create();
      if (pool) {
        let syncFallback: WasmBakeNativeLike | null = null;
        // 동기 호출자(connectedSeaMask·barnesMacro 등) 호환을 위해 메인 스레드 인스턴스는 백그라운드 지연 로드
        void loadMainThreadAdapter().then((a) => { syncFallback = a; });
        cachedAdapter = createPoolBackedAdapter(pool, () => syncFallback);
        return cachedAdapter;
      }
    }
    cachedAdapter = await loadMainThreadAdapter(factoryOverride);
    return cachedAdapter;
  })();
  return initPromise;
}
