"use strict";
/**
 * wasmAdapter.ts — Android JNI(NativeBake)가 없는 Node/Playwright/Web 환경에서
 * 동일한 C++17 헤더(modules/native-bake/android/src/main/cpp/*.h)를
 * Emscripten WASM 바이너리로 직접 실행하는 어댑터입니다.
 *
 * 사전 빌드: `bash modules/native-bake/wasm/build-wasm.sh`
 * (생성물: `modules/native-bake/wasm/native_bake_wasm.cjs`)
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.getWasmNativeBake = getWasmNativeBake;
exports.initNativeBakeWasm = initNativeBakeWasm;
let cachedAdapter = null;
let initPromise = null;
function createAdapter(mod) {
    const allocF64 = (arr) => {
        if (arr.length === 0)
            return 0;
        const ptr = mod._wasm_alloc(arr.length * 8);
        mod.HEAPF64.set(arr, ptr >> 3);
        return ptr;
    };
    const allocI32 = (arr) => {
        if (arr.length === 0)
            return 0;
        const ptr = mod._wasm_alloc(arr.length * 4);
        mod.HEAP32.set(arr, ptr >> 2);
        return ptr;
    };
    const allocU8 = (bytes) => {
        if (bytes.byteLength === 0)
            return 0;
        const ptr = mod._wasm_alloc(bytes.byteLength);
        mod.HEAPU8.set(bytes, ptr);
        return ptr;
    };
    const freeAll = (...ptrs) => {
        for (const p of ptrs)
            if (p !== 0)
                mod._wasm_free(p);
    };
    const readOut = (len) => {
        if (len <= 0)
            return null;
        const ptr = mod._wasm_out_ptr();
        const out = new Uint8Array(len);
        out.set(mod.HEAPU8.subarray(ptr, ptr + len));
        return out;
    };
    return {
        info: () => mod.UTF8ToString(mod._wasm_info()),
        bench: async () => [0, 0, 0],
        stratiform: async (S, p) => {
            const pPtr = allocF64(p);
            try {
                return readOut(mod._wasm_stratiform(S, pPtr));
            }
            finally {
                freeAll(pPtr);
            }
        },
        cirrus: async (S, p) => {
            const pPtr = allocF64(p);
            try {
                return readOut(mod._wasm_cirrus(S, pPtr));
            }
            finally {
                freeAll(pPtr);
            }
        },
        bakeWeather: async (S, scalars, layerSpecs) => {
            const scPtr = allocF64(scalars);
            const lsPtr = allocF64(layerSpecs);
            try {
                return readOut(mod._wasm_bake_weather(S, scPtr, lsPtr));
            }
            finally {
                freeAll(scPtr, lsPtr);
            }
        },
        wave: async (ints, scalars, modes) => {
            const ivPtr = allocI32(ints);
            const scPtr = allocF64(scalars);
            const mdPtr = allocF64(modes);
            try {
                return readOut(mod._wasm_wave(ivPtr, scPtr, mdPtr));
            }
            finally {
                freeAll(ivPtr, scPtr, mdPtr);
            }
        },
        waveBakeProfile: async (ints, scalars, modes, profile) => {
            const ivPtr = allocI32(ints);
            const scPtr = allocF64(scalars);
            const mdPtr = allocF64(modes);
            const prPtr = allocF64(profile);
            try {
                return readOut(mod._wasm_wave_bake_profile(ivPtr, scPtr, mdPtr, prPtr));
            }
            finally {
                freeAll(ivPtr, scPtr, mdPtr, prPtr);
            }
        },
        barnesMacro: (ints, scalars, samples) => {
            const ivPtr = allocI32(ints);
            const scPtr = allocF64(scalars);
            const smPtr = allocF64(samples);
            try {
                return readOut(mod._wasm_barnes_macro(ivPtr, scPtr, smPtr));
            }
            finally {
                freeAll(ivPtr, scPtr, smPtr);
            }
        },
        farSunMap: (ints, scalars, ringPts) => {
            const ivPtr = allocI32(ints);
            const scPtr = allocF64(scalars);
            const rpPtr = allocF64(ringPts);
            try {
                return readOut(mod._wasm_far_sun_map(ivPtr, scPtr, rpPtr));
            }
            finally {
                freeAll(ivPtr, scPtr, rpPtr);
            }
        },
        buildDeckMesh: async (inputBytes) => {
            const p = allocU8(inputBytes);
            try {
                return readOut(mod._wasm_build_deck_mesh(p, inputBytes.byteLength));
            }
            finally {
                freeAll(p);
            }
        },
        buildBakedBuildings: async (inputBytes) => {
            const p = allocU8(inputBytes);
            try {
                return readOut(mod._wasm_build_baked_buildings(p, inputBytes.byteLength));
            }
            finally {
                freeAll(p);
            }
        },
        buildRoads: async (inputBytes) => {
            const p = allocU8(inputBytes);
            try {
                return readOut(mod._wasm_build_roads(p, inputBytes.byteLength));
            }
            finally {
                freeAll(p);
            }
        },
        buildNearBuildings: async (inputBytes) => {
            const p = allocU8(inputBytes);
            try {
                return readOut(mod._wasm_build_near_buildings(p, inputBytes.byteLength));
            }
            finally {
                freeAll(p);
            }
        },
        packBuildingMesh: async (inputBytes) => {
            const p = allocU8(inputBytes);
            try {
                return readOut(mod._wasm_pack_building_mesh(p, inputBytes.byteLength));
            }
            finally {
                freeAll(p);
            }
        },
        packBuildingVerts: async (inputBytes) => {
            const p = allocU8(inputBytes);
            try {
                return readOut(mod._wasm_pack_building_verts(p, inputBytes.byteLength));
            }
            finally {
                freeAll(p);
            }
        },
        refineNearWalls: async (inputBytes) => {
            const p = allocU8(inputBytes);
            try {
                return readOut(mod._wasm_refine_near_walls(p, inputBytes.byteLength));
            }
            finally {
                freeAll(p);
            }
        },
        decodeFarDem: async (inputBytes) => {
            const p = allocU8(inputBytes);
            try {
                return readOut(mod._wasm_decode_far_dem(p, inputBytes.byteLength));
            }
            finally {
                freeAll(p);
            }
        },
        buildFarLights: async (inputBytes) => {
            const p = allocU8(inputBytes);
            try {
                return readOut(mod._wasm_build_far_lights(p, inputBytes.byteLength));
            }
            finally {
                freeAll(p);
            }
        },
        buildBuildings: async (elemCount, scalars, metaBytes, coordBytes) => {
            const scPtr = allocF64(scalars);
            const mPtr = allocU8(metaBytes);
            const cPtr = allocU8(coordBytes);
            try {
                return readOut(mod._wasm_build_buildings(elemCount, scPtr, mPtr, metaBytes.byteLength, cPtr, coordBytes.byteLength));
            }
            finally {
                freeAll(scPtr, mPtr, cPtr);
            }
        },
        buildingHeightTex: (count, size, halfM, topHBytes, ringStartBytes, ringBytes) => {
            const tPtr = allocU8(topHBytes);
            const rsPtr = allocU8(ringStartBytes);
            const rPtr = allocU8(ringBytes);
            try {
                return readOut(mod._wasm_building_height_tex(count, size, halfM, tPtr, rsPtr, rPtr, ringBytes.byteLength));
            }
            finally {
                freeAll(tPtr, rsPtr, rPtr);
            }
        },
        buildingHeightTexAsync: async (count, size, halfM, topHBytes, ringStartBytes, ringBytes) => {
            const tPtr = allocU8(topHBytes);
            const rsPtr = allocU8(ringStartBytes);
            const rPtr = allocU8(ringBytes);
            try {
                return readOut(mod._wasm_building_height_tex(count, size, halfM, tPtr, rsPtr, rPtr, ringBytes.byteLength));
            }
            finally {
                freeAll(tPtr, rsPtr, rPtr);
            }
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
                return readOut(mod._wasm_flatten_dem_patch(ivPtr, scPtr, rPtr, cPtr, wPtr, waterBytes.byteLength, flPtr, fcPtr, fpCoordsBytes.byteLength, pPtr));
            }
            finally {
                freeAll(ivPtr, scPtr, rPtr, cPtr, wPtr, flPtr, fcPtr, pPtr);
            }
        },
        horizonProfile: (ints, scalars, fineRgba, farRgba) => {
            const ivPtr = allocI32(ints);
            const scPtr = allocF64(scalars);
            const fiPtr = allocU8(fineRgba);
            const faPtr = allocU8(farRgba);
            try {
                return readOut(mod._wasm_horizon_profile(ivPtr, scPtr, fiPtr, faPtr));
            }
            finally {
                freeAll(ivPtr, scPtr, fiPtr, faPtr);
            }
        },
        rasterizeUrbanMask: async (ints, scalars, cmdMetaBytes, cmdCoordsBytes) => {
            const ivPtr = allocI32(ints);
            const scPtr = allocF64(scalars);
            const mPtr = allocU8(cmdMetaBytes);
            const cPtr = allocU8(cmdCoordsBytes);
            try {
                return readOut(mod._wasm_rasterize_urban_mask(ivPtr, scPtr, mPtr, cPtr, cmdCoordsBytes.byteLength));
            }
            finally {
                freeAll(ivPtr, scPtr, mPtr, cPtr);
            }
        },
        buildNightTexture: (ints, srcBytes) => {
            const ivPtr = allocI32(ints);
            const sPtr = allocU8(srcBytes);
            try {
                return readOut(mod._wasm_build_night_texture(ivPtr, sPtr));
            }
            finally {
                freeAll(ivPtr, sPtr);
            }
        },
        buildEarthTerrainMesh: (ints, vertExag, demElevBytes, lmRgbaBytes, posBytes, idxBytes) => {
            const ivPtr = allocI32(ints);
            const dPtr = allocU8(demElevBytes);
            const lPtr = allocU8(lmRgbaBytes);
            const pPtr = allocU8(posBytes);
            const iPtr = allocU8(idxBytes);
            try {
                return readOut(mod._wasm_build_earth_terrain_mesh(ivPtr, vertExag, dPtr, lPtr, pPtr, iPtr));
            }
            finally {
                freeAll(ivPtr, dPtr, lPtr, pPtr, iPtr);
            }
        },
        bakeGlobalCloudGrid: (ints, scalars, samples) => {
            const ivPtr = allocI32(ints);
            const scPtr = allocF64(scalars);
            const smPtr = allocF64(samples);
            try {
                return readOut(mod._wasm_bake_global_cloud_grid(ivPtr, scPtr, smPtr));
            }
            finally {
                freeAll(ivPtr, scPtr, smPtr);
            }
        },
        buildRegionalTerrainMesh: (ints, scalars, demRgbaBytes) => {
            const ivPtr = allocI32(ints);
            const scPtr = allocF64(scalars);
            const dPtr = allocU8(demRgbaBytes);
            try {
                return readOut(mod._wasm_build_regional_terrain_mesh(ivPtr, scPtr, dPtr));
            }
            finally {
                freeAll(ivPtr, scPtr, dPtr);
            }
        },
        buildGlobalWindAtlas: (year) => {
            return readOut(mod._wasm_build_global_wind_atlas(year));
        },
        connectedSeaMask: (size, rgbaBytes) => {
            const rPtr = allocU8(rgbaBytes);
            try {
                return readOut(mod._wasm_connected_sea_mask(size, rPtr));
            }
            finally {
                freeAll(rPtr);
            }
        },
        arHorizonProfile: (ints, scalars, fineRgba, coarseRgba) => {
            const ivPtr = allocI32(ints);
            const scPtr = allocF64(scalars);
            const fiPtr = allocU8(fineRgba);
            const coPtr = allocU8(coarseRgba);
            try {
                return readOut(mod._wasm_ar_horizon_profile(ivPtr, scPtr, fiPtr, coPtr));
            }
            finally {
                freeAll(ivPtr, scPtr, fiPtr, coPtr);
            }
        },
        rasterizeUrbanMaskFromPbf: async (ints, scalars, tileMeta, tileBytes) => {
            const ivPtr = allocI32(ints);
            const scPtr = allocF64(scalars);
            const mPtr = allocI32(tileMeta);
            const bPtr = allocU8(tileBytes);
            try {
                return readOut(mod._wasm_rasterize_urban_mask_from_pbf(ivPtr, scPtr, mPtr, bPtr, tileBytes.byteLength));
            }
            finally {
                freeAll(ivPtr, scPtr, mPtr, bPtr);
            }
        },
        assimilateMacroRing: (ints, scalars, stations, ring) => {
            const ivPtr = allocI32(ints);
            const scPtr = allocF64(scalars);
            const stPtr = allocF64(stations);
            const rgPtr = allocF64(ring);
            try {
                return readOut(mod._wasm_assimilate_macro_ring(ivPtr, scPtr, stPtr, rgPtr));
            }
            finally {
                freeAll(ivPtr, scPtr, stPtr, rgPtr);
            }
        },
    };
}
/**
 * 이미 초기화된 WASM 어댑터를 동기적으로 반환합니다.
 * `initNativeBakeWasm()` 완료 전에는 null입니다.
 */
function getWasmNativeBake() {
    return cachedAdapter;
}
/**
 * Emscripten WASM 모듈(`native_bake_wasm.cjs`)을 비동기로 로드해 활성화합니다.
 * 빌드되지 않았거나 React Native 네이티브 환경이면 null을 반환합니다.
 */
function initNativeBakeWasm(factoryOverride) {
    if (cachedAdapter)
        return Promise.resolve(cachedAdapter);
    if (initPromise)
        return initPromise;
    initPromise = (async () => {
        try {
            let factory = factoryOverride;
            if (!factory) {
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                const loaded = require('./native_bake_wasm.cjs');
                factory = typeof loaded === 'function' ? loaded : loaded?.default;
            }
            if (typeof factory !== 'function')
                return null;
            const mod = await factory();
            cachedAdapter = createAdapter(mod);
            return cachedAdapter;
        }
        catch {
            return null;
        }
    })();
    return initPromise;
}
