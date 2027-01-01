#pragma once
// 지형 높이 고정 우선순위 합성기(Height Composer) — docs/TERRAIN_ENGINE_PLAN.md 2단계.
//
// 합성 순서:
//   RawHeight
//     ├─ Pass 1: Buildings 밀도 형태학 필터 (SRTM 레이더 솟음 제거 → 맨땅 기준선)
//     ├─ Pass 2a: Coast — 바닷가 고도를 지도의 물 경계에 맞춤(coast_bake.h)
//     ├─ Pass 2b: Hydrology 레벨링 (닫힌 호수·넓은 강 + 적응형 제방 경사, 수면 보호 마스크 생성)
//     ├─ Pass 3: 도로 다듬기 — 중심선이 있으면 기울기 한계(road_grade_bake.h), 없으면 포장 덮개 다림질(transport_bake.h)
//     └─ Pass 4: Buildings 발자국 바닥 평탄화 (주변 마른 땅 고리 기준, 수면 침하 방지)

#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>
#include "terrain_ops.h"
#include "building_pad_bake.h"
#include "coast_bake.h"
#include "hydrology_bake.h"
#include "transport_bake.h"
#include "road_grade_bake.h"

namespace bake {

static DemFlattenStats composeTerrainHeightsRgba(
    const uint8_t* rgbaIn,
    int n,
    double tileSpanM,
    double observerU,
    double observerV,
    int coverSize,
    double coverHalfM,
    const uint8_t* coverData,
    const std::vector<WaterGridRef>& waterGrids,
    int fpCount,
    const uint32_t* fpLens,
    const float* fpCoords,
    int paveSize,
    double paveHalfM,
    const uint8_t* paveData,
    const float* roads,
    size_t roadFloats,
    uint8_t* rgbaOut,
    const CancelToken& cancel = CancelToken::none(),
    std::vector<float>* solidOut = nullptr) {   // 입체 도로를 달라고 했을 때의 노면 줄(road_grade_bake.h)
  DemFlattenStats stats{};
  auto aborted = [&]() -> DemFlattenStats {
    stats.cancelled = true;
    return stats;
  };
  if (cancel.isCancelled()) return aborted();

  const size_t N2 = (size_t)n * n;
  const double texelM = tileSpanM / DEM_TILE_SIZE_PX_D;

  std::vector<float> h(N2);
  if (!parallelFor(n, [&](int j) {
    size_t row = (size_t)j * n;
    for (int i = 0; i < n; i++) {
      size_t o = (row + i) * 4;
      h[row + i] = (float)(rgbaIn[o] * 256.0 + rgbaIn[o + 1] + rgbaIn[o + 2] / 256.0 - 32768.0);
    }
  }, cancel)) return aborted();

  std::vector<float> scratchA(N2), scratchB(N2), scratchC(N2);
  std::vector<float> heights = h;
  std::vector<uint8_t> waterMask;

  // Pass 1: 건물 밀도 형태학 필터
  if (!flattenBuildingDensityPass(
      h, heights, n, tileSpanM, texelM, observerU, observerV,
      coverSize, coverHalfM, coverData, waterGrids,
      scratchA, scratchB, scratchC, stats, cancel)) return aborted();

  // Pass 2a: 해안
  std::vector<uint8_t> ocean = buildOceanZone(heights, n, texelM), sea, raised, marine(N2, 255);
  std::vector<float> waterDist;
  ShoreDry shore;
  if (!conformCoastPass(
      heights, n, tileSpanM, texelM, observerU, observerV, waterGrids,
      scratchA, scratchB, scratchC, ocean, sea, waterDist, raised, shore, stats, cancel)) return aborted();

  // Pass 2b: 수계 레벨링 + 적응형 제방 경사
  if (!flattenHydrologyPass(
      heights, n, tileSpanM, texelM, observerU, observerV,
      waterGrids, ocean, scratchA, scratchB, scratchC, waterMask, stats, cancel)) return aborted();

  // 해수면(<= 0.05 m) 비건물 칸이 건물 높이 지우기나 물 고르기로 솟았으면 되돌립니다(해안선에 맞춰 올린 땅은 그대로).
  if (stats.touched > 0) {
    const double cSc = coverSize > 0 && coverHalfM > 0 ? coverSize / (2.0 * coverHalfM) : 0.0;
    for (int j = 0; j < n; j++) {
      const int cy = (int)std::floor((((j + 0.5) / DEM_TILE_SIZE_PX_D - observerV) * tileSpanM + coverHalfM) * cSc);
      for (int i = 0; i < n; i++) {
        const size_t k = (size_t)j * n + i;
        if (h[k] > 0.05f || heights[k] <= 0.05f || raised[k]) continue;
        if (cSc > 0.0 && coverData && cy >= 0 && cy < coverSize) {
          const int cx = (int)std::floor((((i + 0.5) / DEM_TILE_SIZE_PX_D - observerU) * tileSpanM + coverHalfM) * cSc);
          if (cx >= 0 && cx < coverSize && coverData[(size_t)cy * coverSize + cx] >= 128) continue;
        }
        heights[k] = h[k];
      }
    }
  }

  // Pass 2c: 강어귀 — 강과 바다의 수면 · 바닥 · 물빛을 잇기
  if (!joinRiversToSea(heights, sea, waterDist, n, texelM, scratchA, scratchB, scratchC, marine, stats, cancel)) return aborted();

  // Pass 3: 도로
  std::vector<uint8_t> bed;
  RoadSolid solid;
  const bool wantSolid = solidOut && roads && roadFloats > 4 && roads[0] == 0.0f && roads[1] > 0.0f;
  if (wantSolid) { solid.cutM = roads[1]; solid.reachM = roads[2]; solid.walkM = roads[3]; }
  if (roads && roadFloats > 0) {
    if (!gradeRoadsPass(heights, n, texelM, observerU * DEM_TILE_SIZE_PX_D, observerV * DEM_TILE_SIZE_PX_D,
                        roads, roadFloats, waterMask, shore, bed, stats, cancel, wantSolid ? &solid : nullptr)) return aborted();
  } else if (!flattenTransportPass(
      heights, n, tileSpanM, texelM, observerU, observerV,
      paveSize, paveHalfM, paveData, waterMask,
      scratchA, scratchB, scratchC, stats, cancel)) return aborted();

  // Pass 4: 건물 발자국 바닥 평탄화 (수면 보호 + 마른 땅 고리 기준)
  if (!flattenBuildingFootprintsPass(
      heights, n, tileSpanM, texelM, observerU, observerV,
      fpCount, fpLens, fpCoords, waterMask, shore, bed, stats, cancel)) return aborted();

  if (wantSolid) {
    if (!cutUnderRoads(heights, n, texelM, observerU * DEM_TILE_SIZE_PX_D, observerV * DEM_TILE_SIZE_PX_D, solid, sea, shore, stats, cancel)) return aborted();
    solidOut->swap(solid.pts);
  }
  seatShoreline(heights, sea, waterDist, marine, n, stats);

  // Terrarium RGBA 재인코딩
  if (cancel.isCancelled()) return aborted();
  if (stats.touched > 0) {
    if (!parallelFor(n, [&](int j) {
      size_t row = (size_t)j * n;
      for (int i = 0; i < n; i++) {
        size_t o = (row + i) * 4;
        if (rgbaIn[o + 3] == 0) {
          rgbaOut[o] = 0; rgbaOut[o + 1] = 0; rgbaOut[o + 2] = 0; rgbaOut[o + 3] = 0;
          continue;
        }
        long long v = std::llround(((double)heights[row + i] + 32768.0) * 256.0);
        if (v < 0) v = 0;
        else if (v > 16777215) v = 16777215;
        rgbaOut[o] = (uint8_t)((v >> 16) & 255);
        rgbaOut[o + 1] = (uint8_t)((v >> 8) & 255);
        rgbaOut[o + 2] = (uint8_t)(v & 255);
        // 바다 칸 표시(demTiles.ts 의 외해 마스크와 같은 약속): 160 땅 · 강, 208(강물) ~ 255(바닷물) 바다
        rgbaOut[o + 3] = waterGrids.empty() ? 255 : sea[row + i] ? (uint8_t)(208 + (marine[row + i] * 47 + 127) / 255) : 160;
      }
    }, cancel)) return aborted();
  } else {
    std::memcpy(rgbaOut, rgbaIn, N2 * 4);
  }
  return stats;
}

} // namespace bake
