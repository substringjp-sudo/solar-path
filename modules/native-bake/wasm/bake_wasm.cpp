// WebAssembly(Emscripten) C ABI wrapper for the shared C++17 bake kernels.
// Shares the exact same headers as Android JNI (bake_jni.cpp) with zero code duplication.
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#if defined(__EMSCRIPTEN__)
#include <emscripten/emscripten.h>
#define WASM_EXPORT extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define WASM_EXPORT extern "C"
#endif

#include "../android/src/main/cpp/parallel.h"
#include "../android/src/main/cpp/stratiform.h"
#include "../android/src/main/cpp/flow_bake.h"
#include "../android/src/main/cpp/wave_bake.h"
#include "../android/src/main/cpp/macro_farsun_bake.h"
#include "../android/src/main/cpp/building_bake.h"
#include "../android/src/main/cpp/deck_mesh_bake.h"
#include "../android/src/main/cpp/baked_buildings.h"
#include "../android/src/main/cpp/far_lights_bake.h"
#include "../android/src/main/cpp/far_select_bake.h"
#include "../android/src/main/cpp/far_landmark_bake.h"
#include "../android/src/main/cpp/building_pack_bake.h"
#include "../android/src/main/cpp/building_verts_bake.h"
#include "../android/src/main/cpp/near_walls_bake.h"
#include "../android/src/main/cpp/far_dem_bake.h"
#include "../android/src/main/cpp/near_ground_bake.h"
#include "../android/src/main/cpp/far_horizon_bake.h"
#include "../android/src/main/cpp/photo_cv_bake.h"
#include "../android/src/main/cpp/road_mesh_bake.h"
#include "../android/src/main/cpp/water_pontoon_bake.h"
#include "../android/src/main/cpp/near_buildings_bake.h"
#include "../android/src/main/cpp/terrain_bake.h"
#include "../android/src/main/cpp/urban_bake.h"
#include "../android/src/main/cpp/globe_bake.h"
#include "../android/src/main/cpp/global_cloud_bake.h"
#include "../android/src/main/cpp/regional_terrain_bake.h"
#include "../android/src/main/cpp/assimilation_bake.h"
#include "../android/src/main/cpp/canvas_bake.h"
#include "../android/src/main/cpp/city_raster_bake.h"

namespace {
std::vector<uint8_t> g_out;
std::string g_info;
} // namespace

WASM_EXPORT void* wasm_alloc(size_t n) {
  return std::malloc(n == 0 ? 1 : n);
}

WASM_EXPORT void wasm_free(void* p) {
  std::free(p);
}

WASM_EXPORT const uint8_t* wasm_out_ptr() {
  return g_out.data();
}

WASM_EXPORT uint32_t wasm_out_len() {
  return (uint32_t)g_out.size();
}

WASM_EXPORT const char* wasm_info() {
  g_info = "wasm cores=" + std::to_string(bakeCores())
#if defined(__wasm_simd128__)
    + " simd128=1";
#else
    + " simd128=0";
#endif
  return g_info.c_str();
}

WASM_EXPORT uint32_t wasm_stratiform(int S, const double* p) {
  if (S <= 0 || !p) { g_out.clear(); return 0; }
  g_out.resize((size_t)S * S * sizeof(float));
  bake::stratiformRaw(S, p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], reinterpret_cast<float*>(g_out.data()));
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_cirrus(int S, const double* p) {
  if (S <= 0 || !p) { g_out.clear(); return 0; }
  g_out.resize((size_t)S * S * sizeof(float));
  bake::cirrusRaw(S, p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], reinterpret_cast<float*>(g_out.data()));
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_bake_weather(int S, const double* sc, const double* ls) {
  if (S <= 0 || !sc || !ls) { g_out.clear(); return 0; }
  size_t rgbaLen = (size_t)S * S * 4;
  g_out.resize(rgbaLen + 25);
  auto res = bake::bakeWeatherRgba(S, sc, ls, g_out.data());
  g_out[rgbaLen] = (uint8_t)res.bakedMask;
  double meta[3] = { res.s90, res.hoursUsed, res.umax };
  std::memcpy(g_out.data() + rgbaLen + 1, meta, 24);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_wave(const int32_t* iv, const double* sc, const double* md) {
  if (!iv || !sc || !md) { g_out.clear(); return 0; }
  int n = iv[0], nz = iv[1], nWarp = iv[2], nAll = iv[3];
  if (n <= 0 || nz <= 0 || nWarp < 0 || nAll < nWarp) { g_out.clear(); return 0; }
  auto packed = bake::getCachedOrComputeWaveRaw(n, nz, sc[0], sc[1], sc[2], sc[3], nWarp, nAll, md);
  g_out.resize(packed->size() * sizeof(float));
  std::memcpy(g_out.data(), packed->data(), g_out.size());
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_wave_bake_profile(const int32_t* iv, const double* sc, const double* md, const double* pr) {
  if (!iv || !sc || !md || !pr) { g_out.clear(); return 0; }
  int n = iv[0], nz = iv[1], nWarp = iv[2], nAll = iv[3], profLen = iv[4];
  if (n <= 0 || nz <= 0 || nWarp < 0 || nAll < nWarp || profLen <= 0) { g_out.clear(); return 0; }
  size_t halfBytes = (size_t)n * n * nz * sizeof(uint16_t);
  g_out.resize(halfBytes + 32);
  auto meta = bake::waveBakeProfile(n, nz, nWarp, nAll, profLen, sc, md, pr, reinterpret_cast<uint16_t*>(g_out.data()));
  double metaVals[4] = { meta.vMin, meta.vMax, meta.coverMeasured, meta.colMean };
  std::memcpy(g_out.data() + halfBytes, metaVals, 32);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_barnes_macro(const int32_t* iv, const double* sc, const double* sm) {
  if (!iv || !sc) { g_out.clear(); return 0; }
  int n = iv[0], nLow = iv[1], nMid = iv[2], nHigh = iv[3];
  if (n <= 0 || nLow < 0 || nMid < 0 || nHigh < 0) { g_out.clear(); return 0; }
  g_out.resize((size_t)n * n * 4);
  bake::barnesMacroRgba(n, nLow, nMid, nHigh, sc[0], sc[1], sc[2], sc[3], sm, g_out.data());
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_far_sun_map(const int32_t* iv, const double* sc, const double* rp) {
  if (!iv || !sc) { g_out.clear(); return 0; }
  int n = iv[0], gn = iv[1];
  int counts[3] = { iv[2], iv[3], iv[4] };
  if (n <= 0 || gn <= 1 || counts[0] < 0 || counts[1] < 0 || counts[2] < 0) { g_out.clear(); return 0; }
  size_t halfBytes = (size_t)n * n * 4 * sizeof(uint16_t);
  g_out.resize(halfBytes + 64);
  auto meta = bake::farSunMapBake(n, gn, counts, sc, rp, reinterpret_cast<uint16_t*>(g_out.data()));
  double metaVals[8] = {
    meta.meanT[0], meta.meanT[1], meta.meanT[2], meta.meanT[3],
    meta.centerT[0], meta.centerT[1], meta.centerT[2], meta.centerT[3],
  };
  std::memcpy(g_out.data() + halfBytes, metaVals, 64);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_build_buildings(
    int elemCount, const double* sc, const uint8_t* metaBytes, uint32_t metaLen,
    const uint8_t* coordBytes, uint32_t coordLen) {
  if (elemCount <= 0 || !sc || !metaBytes || !coordBytes) { g_out.clear(); return 0; }
  if (metaLen < (uint32_t)((size_t)elemCount * 7 * sizeof(double)) || (coordLen % sizeof(double)) != 0) {
    g_out.clear();
    return 0;
  }
  std::vector<double> metaAligned((size_t)elemCount * 7);
  std::memcpy(metaAligned.data(), metaBytes, metaAligned.size() * sizeof(double));
  size_t nCoordD = (size_t)coordLen / sizeof(double);
  std::vector<double> coordAligned(nCoordD);
  if (coordLen > 0) std::memcpy(coordAligned.data(), coordBytes, coordLen);
  g_out = bake::buildMergedBuildingsPacked(elemCount, sc[0], sc[1], sc[2], metaAligned.data(), coordAligned.data(), nCoordD);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_build_deck_mesh(const uint8_t* inBytes, uint32_t inLen) {
  g_out.clear();
  if (!inBytes || inLen == 0 || inLen % sizeof(double) != 0) return 0;
  std::vector<double> in(inLen / sizeof(double));
  std::memcpy(in.data(), inBytes, inLen);
  g_out = bake::buildDeckMeshPacked(in.data(), in.size());
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_build_baked_buildings(const uint8_t* inBytes, uint32_t inLen) {
  g_out = bake::buildBakedBuildings(inBytes, inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_build_near_buildings(const uint8_t* inBytes, uint32_t inLen) {
  g_out = bake::buildNearBuildings(inBytes, inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_build_roads(const uint8_t* inBytes, uint32_t inLen) {
  g_out = bake::buildRoads(inBytes, inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_build_far_lights(const uint8_t* inBytes, uint32_t inLen) {
  g_out = bake::buildFarLights(inBytes, inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_select_far_buildings(const uint8_t* inBytes, uint32_t inLen) {
  g_out = bake::selectFarBuildings(inBytes, inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_build_pontoons(const uint8_t* inBytes, uint32_t inLen) {
  g_out = bake::buildPontoons(inBytes, inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_select_landmarks(const uint8_t* inBytes, uint32_t inLen) {
  g_out = bake::selectLandmarks(inBytes, inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_pack_building_mesh(const uint8_t* inBytes, uint32_t inLen) {
  g_out = bake::packBuildingMesh(inBytes, inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_pack_building_verts(const uint8_t* inBytes, uint32_t inLen) {
  g_out = bake::packBuildingVerts(inBytes, inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_refine_near_walls(const uint8_t* inBytes, uint32_t inLen) {
  g_out = bake::refineNearWalls(inBytes, inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_decode_far_dem(const uint8_t* inBytes, uint32_t inLen) {
  g_out = bake::decodeFarDem(inBytes, inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_building_height_tex(
    int count, int size, double halfM,
    const uint8_t* topHBytes, const uint8_t* ringStartBytes, const uint8_t* ringBytes, uint32_t ringLen) {
  if (count <= 0 || size <= 0 || !topHBytes || !ringStartBytes || !ringBytes) { g_out.clear(); return 0; }
  std::vector<float> topH(count);
  std::memcpy(topH.data(), topHBytes, (size_t)count * sizeof(float));
  std::vector<uint32_t> ringStart((size_t)count + 1);
  std::memcpy(ringStart.data(), ringStartBytes, ((size_t)count + 1) * sizeof(uint32_t));
  std::vector<float> ring((size_t)ringLen / sizeof(float));
  if (ringLen > 0) std::memcpy(ring.data(), ringBytes, ringLen);
  if (ringStart[count] * 2 > ring.size()) { g_out.clear(); return 0; }
  g_out.resize((size_t)size * size * 4);
  bake::rasterizeBuildingHeightRgba(count, size, halfM, topH.data(), ringStart.data(), ring.data(), g_out.data());
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_flatten_dem_patch(
    const int32_t* iv, const double* sc,
    const uint8_t* rgbaIn, const uint8_t* coverIn,
    const uint8_t* waterBytes, uint32_t waterLen,
    const uint8_t* fpLensBytes, const uint8_t* fpCoordsBytes, uint32_t fpCoordsLen,
    const uint8_t* paveIn) {
  if (!iv || !sc || !rgbaIn) { g_out.clear(); return 0; }
  int n = iv[0], coverSize = iv[1], waterCount = iv[2], fpCount = iv[3], paveSize = iv[4];
  if (n <= 0) { g_out.clear(); return 0; }

  double tileSpanM = sc[0], obsU = sc[1], obsV = sc[2], coverHalfM = sc[3], paveHalfM = sc[4];
  std::vector<bake::WaterGridRef> waterRefs;
  if (waterCount > 0 && waterBytes) {
    size_t wOff = 0;
    for (int i = 0; i < waterCount; i++) {
      int ws = (int)sc[5 + i * 2];
      double wh = sc[5 + i * 2 + 1];
      size_t bytesNeed = (size_t)ws * ws;
      if (ws > 0 && wOff + bytesNeed <= waterLen) {
        waterRefs.push_back({ ws, wh, waterBytes + wOff });
        wOff += bytesNeed;
      }
    }
  }

  std::vector<uint32_t> fpLens;
  std::vector<float> fpCoords;
  if (fpCount > 0 && fpLensBytes && fpCoordsBytes) {
    fpLens.resize((size_t)fpCount);
    std::memcpy(fpLens.data(), fpLensBytes, (size_t)fpCount * 4);
    fpCoords.resize((size_t)fpCoordsLen / 4);
    if (fpCoordsLen > 0) std::memcpy(fpCoords.data(), fpCoordsBytes, fpCoordsLen);
  }

  // paveSize < 0: pave 자리에 도로 중심선 float32 |paveSize| 개
  std::vector<float> roads(paveSize < 0 && paveIn ? (size_t)-paveSize : 0);
  if (!roads.empty()) std::memcpy(roads.data(), paveIn, roads.size() * 4);

  size_t rgbaBytesLen = (size_t)n * n * 4;
  g_out.resize(rgbaBytesLen + (roads.empty() ? 16 : 20));
  std::vector<float> solid;   // 입체 도로 노면 줄 — 달라고 했을 때만 채워져 메타 뒤에 붙음
  auto stats = bake::flattenDemPatchRgba(
      rgbaIn, n, tileSpanM, obsU, obsV,
      (coverSize > 0 && coverIn) ? coverSize : 0, coverHalfM, (coverSize > 0 && coverIn) ? coverIn : nullptr,
      waterRefs,
      fpLens.empty() ? 0 : fpCount, fpLens.empty() ? nullptr : fpLens.data(), fpCoords.empty() ? nullptr : fpCoords.data(),
      (paveSize > 0 && paveIn) ? paveSize : 0, paveHalfM, (paveSize > 0 && paveIn) ? paveIn : nullptr,
      roads.data(), roads.size(),
      g_out.data(), bake::CancelToken::none(), &solid);
  std::memcpy(g_out.data() + rgbaBytesLen + 0, &stats.touched, 4);
  std::memcpy(g_out.data() + rgbaBytesLen + 4, &stats.meanDropM, 4);
  std::memcpy(g_out.data() + rgbaBytesLen + 8, &stats.maxDropM, 4);
  std::memcpy(g_out.data() + rgbaBytesLen + 12, &stats.maxRaiseM, 4);
  if (!roads.empty()) std::memcpy(g_out.data() + rgbaBytesLen + 16, &stats.roadNodes, 4);
  if (!solid.empty()) {
    const auto* p = reinterpret_cast<const uint8_t*>(solid.data());
    g_out.insert(g_out.end(), p, p + solid.size() * 4);
  }
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_horizon_profile(
    const int32_t* iv, const double* sc, const uint8_t* fineRgba, const uint8_t* farRgba) {
  if (!iv || !sc) { g_out.clear(); return 0; }
  int nFine = iv[0], nFar = iv[1], nAz = iv[2], nDist = iv[3];
  if (nAz <= 0 || nDist <= 0 || (!fineRgba && !farRgba)) { g_out.clear(); return 0; }
  g_out.resize((size_t)nAz * nDist * sizeof(float));
  bake::buildHorizonProfileCpp(
      nFine > 0 ? fineRgba : nullptr, nFine, sc[0], sc[1], sc[2],
      nFar > 0 ? farRgba : nullptr, nFar, sc[3], sc[4], sc[5],
      sc[6], nAz, sc[7], nDist, sc[8], sc[9], sc[10],
      reinterpret_cast<float*>(g_out.data()));
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_rasterize_urban_mask(
    const int32_t* iv, const double* sc,
    const uint8_t* cmdMetaBytes, const uint8_t* cmdCoordsBytes, uint32_t coordLen) {
  if (!iv || !sc) { g_out.clear(); return 0; }
  int size = iv[0], pSize = iv[1], bldSize = iv[2], cmdCount = iv[3];
  if (size <= 0 || pSize <= 0 || bldSize <= 0 || cmdCount < 0) { g_out.clear(); return 0; }
  std::vector<float> meta((size_t)cmdCount * 4);
  if (cmdCount > 0 && cmdMetaBytes) std::memcpy(meta.data(), cmdMetaBytes, meta.size() * 4);
  std::vector<float> coords((size_t)coordLen / 4);
  if (coordLen > 0 && cmdCoordsBytes) std::memcpy(coords.data(), cmdCoordsBytes, coordLen);
  g_out = bake::rasterizeUrbanMaskPacked(size, pSize, bldSize, sc[0], sc[1], cmdCount, meta.data(), coords.data(), coords.size());
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_build_night_texture(const int32_t* iv, const uint8_t* srcBytes) {
  if (!iv || !srcBytes) { g_out.clear(); return 0; }
  int srcW = iv[0], srcH = iv[1], dstW = iv[2], dstH = iv[3];
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) { g_out.clear(); return 0; }
  g_out.resize((size_t)dstW * dstH * 4);
  bake::buildNightTextureRgba(srcW, srcH, dstW, dstH, srcBytes, g_out.data());
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_build_earth_terrain_mesh(
    const int32_t* iv, double vertExag,
    const uint8_t* demElevBytes, const uint8_t* lmRgbaBytes,
    const uint8_t* posBytes, const uint8_t* idxBytes) {
  if (!iv || !demElevBytes || !posBytes || !idxBytes) { g_out.clear(); return 0; }
  int vertCount = iv[0], indexCount = iv[1], demW = iv[2], demH = iv[3], lmW = iv[4], lmH = iv[5];
  if (vertCount <= 0 || indexCount <= 0 || demW <= 0 || demH <= 0) { g_out.clear(); return 0; }

  std::vector<float> demElev((size_t)demW * demH);
  std::memcpy(demElev.data(), demElevBytes, demElev.size() * 4);
  std::vector<float> posIn((size_t)vertCount * 3);
  std::memcpy(posIn.data(), posBytes, posIn.size() * 4);
  std::vector<uint32_t> idxIn((size_t)indexCount);
  std::memcpy(idxIn.data(), idxBytes, idxIn.size() * 4);

  g_out.resize((size_t)vertCount * 10 * sizeof(float));
  float* posOut = reinterpret_cast<float*>(g_out.data());
  float* normOut = posOut + (size_t)vertCount * 3;
  float* sphereNormOut = normOut + (size_t)vertCount * 3;
  float* elevOut = sphereNormOut + (size_t)vertCount * 3;
  bake::buildEarthTerrainMeshCpp(
      vertCount, indexCount, vertExag, demW, demH, demElev.data(),
      (lmW > 0 && lmH > 0 && lmRgbaBytes) ? lmW : 0,
      (lmW > 0 && lmH > 0 && lmRgbaBytes) ? lmH : 0,
      (lmW > 0 && lmH > 0 && lmRgbaBytes) ? lmRgbaBytes : nullptr,
      posIn.data(), idxIn.data(), posOut, normOut, sphereNormOut, elevOut);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_bake_global_cloud_grid(const int32_t* iv, const double* sc, const double* sm) {
  if (!iv || !sc) { g_out.clear(); return 0; }
  int dstW = iv[0], dstH = iv[1], sampleCount = iv[2];
  if (dstW <= 0 || dstH <= 0 || sampleCount < 0) { g_out.clear(); return 0; }
  g_out.resize((size_t)dstW * dstH * 4);
  if (!bake::bakeGlobalCloudGridRgba(dstW, dstH, sampleCount, sc[0], sc[1], sm, g_out.data())) { g_out.clear(); return 0; }
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_build_regional_terrain_mesh(const int32_t* iv, const double* sc, const uint8_t* demRgba) {
  if (!iv || !sc) { g_out.clear(); return 0; }
  int gridW = iv[0], gridH = iv[1], demW = iv[2], demH = iv[3];
  if (gridW < 2 || gridH < 2) { g_out.clear(); return 0; }
  g_out.resize((size_t)gridW * gridH * 9 * sizeof(float));
  if (!bake::buildRegionalTerrainMeshCpp(gridW, gridH, sc[0], sc[1], sc[2], demW, demH, (demW > 0 && demH > 0) ? demRgba : nullptr, reinterpret_cast<float*>(g_out.data()))) {
    g_out.clear(); return 0;
  }
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_build_global_wind_atlas(int year) {
  g_out.resize(1440ULL * 540ULL * 4ULL);
  bake::buildGlobalWindAtlasRgba(year, g_out.data());
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_connected_sea_mask(int size, const uint8_t* rgba) {
  if (size <= 0 || !rgba) { g_out.clear(); return 0; }
  g_out.resize((size_t)size * (size_t)size);
  if (!bake::computeConnectedSeaMaskCpp(rgba, size, g_out.data())) {
    g_out.clear(); return 0;
  }
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_ar_horizon_profile(
    const int32_t* iv, const double* sc, const uint8_t* fineRgba, const uint8_t* coarseRgba) {
  if (!iv || !sc) { g_out.clear(); return 0; }
  int nFine = iv[0], nCoarse = iv[1];
  double stepDeg = sc[7];
  if (stepDeg <= 0.0 || ((!fineRgba || nFine <= 0) && (!coarseRgba || nCoarse <= 0))) { g_out.clear(); return 0; }
  int n = (int)std::llround(360.0 / stepDeg);
  if (n <= 0 || n > 14400) { g_out.clear(); return 0; }
  g_out.resize((size_t)n * sizeof(float));
  int written = bake::arHorizonProfileCpp(
      nFine > 0 ? fineRgba : nullptr, nFine, sc[0], sc[1], sc[2],
      nCoarse > 0 ? coarseRgba : nullptr, nCoarse, sc[3], sc[4], sc[5],
      sc[6], stepDeg, sc[8], sc[9], sc[10],
      reinterpret_cast<float*>(g_out.data()));
  if (written != n) { g_out.clear(); return 0; }
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_rasterize_urban_mask_from_pbf(
    const int32_t* iv, const double* sc, const int32_t* tileMeta, const uint8_t* tileBytes, uint32_t totalLen) {
  if (!iv || !sc || !tileMeta || !tileBytes) { g_out.clear(); return 0; }
  int size = iv[0], pSize = iv[1], bldSize = iv[2], tileCount = iv[3];
  if (size <= 0 || pSize <= 0 || bldSize <= 0 || tileCount <= 0) { g_out.clear(); return 0; }
  g_out = bake::rasterizeUrbanMaskFromPbfPacked(
      size, pSize, bldSize, sc[0], sc[1], sc[2], sc[3],
      tileCount, tileMeta, tileBytes, (size_t)totalLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_assimilate_macro_ring(
    const int32_t* iv, const double* sc, const double* st, const double* rg) {
  if (!iv || !sc || !rg) { g_out.clear(); return 0; }
  int nLow = iv[0], nMid = iv[1], nStations = iv[2];
  int totalPts = nLow + nMid;
  if (nLow < 0 || nMid < 0 || nStations < 0 || totalPts <= 0) { g_out.clear(); return 0; }
  g_out.resize(((size_t)totalPts + 1) * sizeof(double));
  double* outD = reinterpret_cast<double*>(g_out.data());
  int used = bake::assimilateMacroRingCpp(nLow, nMid, nStations, sc, nStations > 0 ? st : nullptr, rg, outD);
  outD[(size_t)totalPts] = (double)used;
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_canvas_composite_frame(
    const int32_t* iv, const uint8_t* accumBytes, uint32_t accumLen, const uint8_t* srcRgba, uint32_t srcLen) {
  if (!iv || !srcRgba) { g_out.clear(); return 0; }
  int pixelCount = iv[0], mode = iv[1], count = iv[2];
  if (pixelCount <= 0 || srcLen < (uint32_t)((size_t)pixelCount * 4)) { g_out.clear(); return 0; }
  const float* accumPtr = nullptr;
  if (count > 0) {
    if (!accumBytes || accumLen < (uint32_t)((size_t)pixelCount * 4 * sizeof(float))) { g_out.clear(); return 0; }
    accumPtr = reinterpret_cast<const float*>(accumBytes);
  }
  g_out.resize((size_t)pixelCount * 4 * sizeof(float));
  bake::CancelToken none;
  if (!bake::canvasCompositeFrameStep(pixelCount, mode, count, accumPtr, srcRgba, reinterpret_cast<float*>(g_out.data()), none)) {
    g_out.clear(); return 0;
  }
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_canvas_resolve_accum(
    const int32_t* iv, const double* sc, const uint8_t* accumBytes, uint32_t accumLen, const uint8_t* baseBytes, uint32_t baseLen) {
  if (!iv || !accumBytes) { g_out.clear(); return 0; }
  int w = iv[0], h = iv[1], mode = iv[2], encodeAccum = iv[3], useFixedGround = iv[4];
  if (w <= 0 || h <= 0) { g_out.clear(); return 0; }
  const size_t nFloats = (size_t)w * (size_t)h * 4;
  if (accumLen < (uint32_t)(nFloats * sizeof(float))) { g_out.clear(); return 0; }
  const float* accumPtr = reinterpret_cast<const float*>(accumBytes);
  bake::CancelToken none;
  if (mode == 0) {
    g_out.resize((size_t)w * (size_t)h * 4);
    if (!bake::canvasFloatToRgba8(w, h, accumPtr, g_out.data(), none)) { g_out.clear(); return 0; }
    return (uint32_t)g_out.size();
  }
  if (!sc) { g_out.clear(); return 0; }
  const float* basePtr = (useFixedGround != 0 && baseBytes && baseLen >= (uint32_t)(nFloats * sizeof(float)))
      ? reinterpret_cast<const float*>(baseBytes) : nullptr;
  g_out.resize(nFloats * sizeof(float));
  if (!bake::canvasResolveAccumF32(w, h, encodeAccum, useFixedGround, sc[0], sc[1], sc[2], sc[3],
                                   accumPtr, basePtr, reinterpret_cast<float*>(g_out.data()), none)) {
    g_out.clear(); return 0;
  }
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_canvas_sky_post(
    const int32_t* iv, const double* sc, const uint8_t* sceneBytes, uint32_t sceneLen, const uint8_t* rayBytes, uint32_t rayLen) {
  if (!iv || !sc || !sceneBytes) { g_out.clear(); return 0; }
  int w = iv[0], h = iv[1], bloomW = iv[2], bloomH = iv[3], encodeSrgb = iv[4], hasRay = iv[5];
  if (w <= 0 || h <= 0) { g_out.clear(); return 0; }
  const size_t nFloats = (size_t)w * (size_t)h * 4;
  if (sceneLen < (uint32_t)(nFloats * sizeof(float))) { g_out.clear(); return 0; }
  const float* rayPtr = (hasRay != 0 && rayBytes && rayLen >= (uint32_t)((size_t)w * (size_t)h * sizeof(float)))
      ? reinterpret_cast<const float*>(rayBytes) : nullptr;
  g_out.resize(nFloats * sizeof(float));
  bake::CancelToken none;
  if (!bake::canvasSkyPostProcess(w, h, bloomW, bloomH, encodeSrgb, hasRay, sc[0], sc[1], sc[2], sc[3], sc[4],
                                  reinterpret_cast<const float*>(sceneBytes), rayPtr, reinterpret_cast<float*>(g_out.data()), none)) {
    g_out.clear(); return 0;
  }
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_canvas_downsample_2x2(int size, const uint8_t* rawRgba, uint32_t rawLen) {
  if (size <= 0 || !rawRgba) { g_out.clear(); return 0; }
  const size_t inBytes = (size_t)(size * 2) * (size_t)(size * 2) * 4;
  if (rawLen < (uint32_t)inBytes) { g_out.clear(); return 0; }
  g_out.resize((size_t)size * (size_t)size * 4);
  bake::CancelToken none;
  if (!bake::canvasDownsamplePremul2x2(size, rawRgba, g_out.data(), none)) { g_out.clear(); return 0; }
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_canvas_cloud_shadow(
    const int32_t* iv, const double* sc, const double* elevs, const double* covers) {
  if (!iv || !sc || !elevs || !covers) { g_out.clear(); return 0; }
  int px = iv[0], azSteps = iv[1], elevCount = iv[2];
  int hasLayer[3] = { iv[3], iv[4], iv[5] };
  if (px <= 0 || azSteps <= 0 || elevCount <= 0) { g_out.clear(); return 0; }
  double tau[3] = { sc[3], sc[4], sc[5] };
  const size_t rgbaLen = (size_t)px * (size_t)px * 4;
  const size_t floatLen = (size_t)px * (size_t)px * sizeof(float);
  g_out.resize(rgbaLen + floatLen);
  std::vector<float> relF32((size_t)px * (size_t)px);
  bake::CancelToken none;
  if (!bake::canvasCloudShadowMap(px, azSteps, elevCount, hasLayer, sc[0], sc[1], sc[2], tau, elevs, covers,
                                  g_out.data(), relF32.data(), none)) {
    g_out.clear(); return 0;
  }
  std::memcpy(g_out.data() + rgbaLen, relF32.data(), floatLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_canvas_rgba_to_luma(int pixelCount, const uint8_t* rgba, uint32_t rgbaLen) {
  if (pixelCount <= 0 || !rgba || rgbaLen < (uint32_t)((size_t)pixelCount * 4)) { g_out.clear(); return 0; }
  g_out.resize((size_t)pixelCount * sizeof(float));
  bake::CancelToken none;
  if (!bake::canvasRgbaToLumaF32(pixelCount, rgba, reinterpret_cast<float*>(g_out.data()), none)) { g_out.clear(); return 0; }
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_canvas_pack_optical_masks(
    const int32_t* iv, const uint8_t* horizonBytes, uint32_t horizonLen, const uint8_t* gridsBytes, uint32_t gridsLen) {
  if (!iv || !horizonBytes || !gridsBytes) { g_out.clear(); return 0; }
  int gridW = iv[0], gridH = iv[1], horizonCols = iv[2], flagsMask = iv[3];
  if (gridW <= 0 || gridH <= 0 || horizonCols <= 0) { g_out.clear(); return 0; }
  const size_t nCells = (size_t)gridW * (size_t)gridH;
  if (horizonLen < (uint32_t)((size_t)horizonCols * sizeof(float)) ||
      gridsLen < (uint32_t)(nCells * 10 * sizeof(float))) { g_out.clear(); return 0; }
  g_out.resize(nCells * 12);
  bake::CancelToken none;
  if (!bake::canvasPackOpticalMasks(gridW, gridH, horizonCols, flagsMask,
                                    reinterpret_cast<const float*>(horizonBytes),
                                    reinterpret_cast<const float*>(gridsBytes), g_out.data(), none)) {
    g_out.clear(); return 0;
  }
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_build_city_light_points(
    const int32_t* iv, const double* sc, const uint8_t* mapBytes, uint32_t mapLen, const uint8_t* occBytes, uint32_t occLen) {
  if (!iv || !sc || !mapBytes) { g_out.clear(); return 0; }
  int mapW = iv[0], mapH = iv[1], maxPoints = iv[2], occPtCount = iv[3];
  if (mapW <= 0 || mapH <= 0 || maxPoints <= 0 || occPtCount < 0) { g_out.clear(); return 0; }
  if (mapLen < (uint32_t)((size_t)mapW * (size_t)mapH)) { g_out.clear(); return 0; }
  const float* occPtr = (occPtCount > 0 && occBytes && occLen >= (uint32_t)((size_t)occPtCount * 2 * sizeof(float)))
      ? reinterpret_cast<const float*>(occBytes) : nullptr;
  bake::CancelToken none;
  g_out = bake::buildCityLightPointsPacked(mapW, mapH, maxPoints, occPtr ? occPtCount : 0, sc, mapBytes, occPtr, none);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_city_raster(int px, const uint8_t* polyBytes, uint32_t polyLen, const uint8_t* roadBytes, uint32_t roadLen) {
  if (px <= 0 || px > 4096) { g_out.clear(); return 0; }
  g_out.assign((size_t)px * (size_t)px * 4, 0);
  const float* polys = (polyBytes && polyLen >= sizeof(float)) ? reinterpret_cast<const float*>(polyBytes) : nullptr;
  const float* roads = (roadBytes && roadLen >= sizeof(float)) ? reinterpret_cast<const float*>(roadBytes) : nullptr;
  bake::fillCityShapesCpp(px, polys, polyLen / sizeof(float), roads, roadLen / sizeof(float), g_out.data());
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_raster_near_ground(const uint8_t* inBytes, uint32_t inLen) {
  if (!inBytes || inLen < 36) { g_out.clear(); return 0; }
  g_out = bake::rasterNearGroundCpp(inBytes, (size_t)inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_raymarch_far_horizon_ring(const uint8_t* inBytes, uint32_t inLen) {
  if (!inBytes || inLen < 88) { g_out.clear(); return 0; }
  g_out = bake::raymarchFarHorizonRingCpp(inBytes, (size_t)inLen);
  return (uint32_t)g_out.size();
}

WASM_EXPORT uint32_t wasm_photo_cv_op(const uint8_t* inBytes, uint32_t inLen) {
  if (!inBytes || inLen < 4) { g_out.clear(); return 0; }
  g_out = bake::photoCvOpCpp(inBytes, (size_t)inLen);
  return (uint32_t)g_out.size();
}
