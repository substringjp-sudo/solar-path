#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="$DIR/native_bake_wasm.cjs"

if ! command -v emcc >/dev/null 2>&1; then
  echo "ERROR: emcc (Emscripten) not found in PATH."
  echo "Install on macOS: brew install emscripten"
  exit 1
fi

echo "[native-bake/wasm] Compiling bake_wasm.cpp -> $OUT ..."
emcc "$DIR/bake_wasm.cpp" \
  -O3 \
  -sDEFAULT_TO_CXX=1 \
  -std=c++17 \
  -msimd128 \
  -sWASM=1 \
  -sMODULARIZE=1 \
  -sEXPORT_NAME=createNativeBakeWasm \
  -sSINGLE_FILE=1 \
  -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=33554432 \
  -sSTACK_SIZE=2097152 \
  -sENVIRONMENT=web,worker,node \
  -sEXPORTED_FUNCTIONS='[
    "_wasm_alloc","_wasm_free","_wasm_out_ptr","_wasm_out_len",
    "_wasm_info","_wasm_stratiform","_wasm_cirrus","_wasm_bake_weather",
    "_wasm_wave","_wasm_wave_bake_profile","_wasm_barnes_macro","_wasm_far_sun_map",
    "_wasm_build_buildings","_wasm_build_deck_mesh","_wasm_build_baked_buildings","_wasm_build_roads","_wasm_build_pontoons","_wasm_build_near_buildings","_wasm_build_far_lights","_wasm_select_far_buildings","_wasm_select_landmarks","_wasm_pack_building_mesh","_wasm_pack_building_verts","_wasm_refine_near_walls","_wasm_decode_far_dem","_wasm_building_height_tex","_wasm_flatten_dem_patch",
    "_wasm_horizon_profile","_wasm_rasterize_urban_mask","_wasm_build_night_texture",
    "_wasm_build_earth_terrain_mesh","_wasm_bake_global_cloud_grid",
    "_wasm_build_regional_terrain_mesh","_wasm_build_global_wind_atlas",
    "_wasm_connected_sea_mask","_wasm_ar_horizon_profile",
    "_wasm_rasterize_urban_mask_from_pbf","_wasm_assimilate_macro_ring",
    "_wasm_canvas_composite_frame","_wasm_canvas_resolve_accum","_wasm_canvas_sky_post",
    "_wasm_canvas_downsample_2x2","_wasm_canvas_cloud_shadow","_wasm_canvas_rgba_to_luma",
    "_wasm_canvas_pack_optical_masks","_wasm_build_city_light_points","_wasm_city_raster",
    "_wasm_raster_near_ground","_wasm_raymarch_far_horizon_ring","_wasm_photo_cv_op"
  ]' \
  -sEXPORTED_RUNTIME_METHODS='["UTF8ToString","HEAPU8","HEAP32","HEAPF64"]' \
  -o "$OUT"

echo "[native-bake/wasm] Done: $(ls -lh "$OUT" | awk '{print $5}') ($OUT)"
