#pragma once
// 건물(Buildings) 도메인 지형 처리 — docs/TERRAIN_ENGINE_PLAN.md 2단계.
// - Pass 1: 건물 밀도 구역 SRTM 레이더 솟음 제거(열기→닫기 형태학 필터)
// - Pass 4: 개별 건물 발자국 바닥 평탄화(주변 마른 땅 고리 기준, 수면 보호)

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <vector>
#include "terrain_ops.h"

namespace bake {

// Pass 1: 건물 밀도 가중 형태학 평탄화 (원본 SRTM DSM → 맨땅 기준선).
static bool flattenBuildingDensityPass(
    const std::vector<float>& rawHeights,
    std::vector<float>& heights,
    int n,
    double tileSpanM,
    double texelM,
    double observerU,
    double observerV,
    int coverSize,
    double coverHalfM,
    const uint8_t* coverData,
    const std::vector<WaterGridRef>& waterGrids,
    std::vector<float>& scratchA,
    std::vector<float>& scratchB,
    std::vector<float>& scratchC,
    DemFlattenStats& stats,
    const CancelToken& cancel = CancelToken::none()) {
  if (coverSize <= 0 || !coverData) return true;
  if (cancel.isCancelled()) return false;

  constexpr double FLATTEN_WINDOW_HALF_M = 70.0;
  constexpr double FLATTEN_DENSITY_HALF_M = 100.0;
  constexpr float FLATTEN_DENSITY_R0 = 0.06f;
  constexpr float FLATTEN_DENSITY_R1 = 0.20f;

  const size_t N2 = (size_t)n * n;
  double cScale = (double)coverSize / (2.0 * coverHalfM);
  std::vector<int> cxTable(n), cyTable(n);
  for (int i = 0; i < n; i++) {
    double gx = ((i + 0.5) / DEM_TILE_SIZE_PX_D - observerU) * tileSpanM;
    double gz = ((i + 0.5) / DEM_TILE_SIZE_PX_D - observerV) * tileSpanM;
    cxTable[i] = (int)std::floor((gx + coverHalfM) * cScale);
    cyTable[i] = (int)std::floor((gz + coverHalfM) * cScale);
  }

  std::vector<float> coverArr(N2, 0.0f);
  bool anyCover = false;
  for (int j = 0; j < n; j++) {
    int cy = cyTable[j];
    if (cy < 0 || cy >= coverSize) continue;
    size_t cRow = (size_t)cy * coverSize;
    size_t row = (size_t)j * n;
    for (int i = 0; i < n; i++) {
      int cx = cxTable[i];
      if (cx >= 0 && cx < coverSize && coverData[cRow + cx] >= 128) {
        coverArr[row + i] = 1.0f;
        anyCover = true;
      }
    }
  }
  if (!anyCover) return true;

  int rDens = std::max(1, (int)std::llround(FLATTEN_DENSITY_HALF_M / texelM));
  std::vector<float> density(N2);
  if (!boxBlurParallel(coverArr.data(), density.data(), scratchA.data(), n, rDens, cancel)) return false;

  std::vector<float> w(N2, 0.0f);
  int x0 = n, x1 = -1, y0 = n, y1 = -1;
  for (int j = 0; j < n; j++) {
    size_t row = (size_t)j * n;
    for (int i = 0; i < n; i++) {
      float v = smoothstepF(FLATTEN_DENSITY_R0, FLATTEN_DENSITY_R1, density[row + i]);
      w[row + i] = v;
      if (v > 0.001f) {
        if (i < x0) x0 = i;
        if (i > x1) x1 = i;
        if (j < y0) y0 = j;
        if (j > y1) y1 = j;
      }
    }
  }
  if (x1 < 0) return true;

  int r = std::max(1, (int)std::llround(FLATTEN_WINDOW_HALF_M / texelM));
  int m = 4 * r;
  int bx0 = std::max(0, x0 - m), bx1 = std::min(n - 1, x1 + m);
  int by0 = std::max(0, y0 - m), by1 = std::min(n - 1, y1 + m);
  // 물 칸은 땅이 아니므로 창의 최솟값에서 뺍니다. 넣으면 강 가운데 섬이나 둑이 건물 몇 채만으로 강바닥까지 깎입니다.
  // 고도 자료의 원래 한 칸(약 30 m)만큼 물가도 뺍니다 — 지도로는 땅인데 자료에는 강 높이로 적힌 칸이 있습니다.
  constexpr float NO_LAND = 1e9f;
  constexpr double SHORE_BLUR_M = 30.0;
  std::vector<float> land(rawHeights);
  if (!waterGrids.empty()) {
    for (int j = by0; j <= by1; j++) {
      double gz = ((j + 0.5) / DEM_TILE_SIZE_PX_D - observerV) * tileSpanM;
      size_t row = (size_t)j * n;
      for (int i = bx0; i <= bx1; i++) {
        double gx = ((i + 0.5) / DEM_TILE_SIZE_PX_D - observerU) * tileSpanM;
        if (waterAtGround(waterGrids, gx, gz)) land[row + i] = NO_LAND;
      }
    }
    int rs = std::max(1, (int)std::llround(SHORE_BLUR_M / texelM));
    if (!rankFilterParallel(land.data(), scratchB.data(), scratchA.data(), n, rs, false, by0, by1, bx0, bx1, cancel)) return false;
    for (size_t k = 0; k < N2; k++) if (scratchB[k] >= NO_LAND) land[k] = NO_LAND;
  }
  if (!rankFilterParallel(land.data(), scratchB.data(), scratchA.data(), n, r, true, by0, by1, bx0, bx1, cancel)) return false;
  for (size_t k = 0; k < N2; k++) if (scratchB[k] >= NO_LAND) scratchB[k] = -NO_LAND;   // 둘레에 땅이 없던 칸: 최댓값에서 빠지게
  if (!rankFilterParallel(scratchB.data(), scratchC.data(), scratchA.data(), n, r, false, by0, by1, bx0, bx1, cancel)) return false;
  if (!rankFilterParallel(scratchC.data(), scratchB.data(), scratchA.data(), n, r, false, by0, by1, bx0, bx1, cancel)) return false;
  for (size_t k = 0; k < N2; k++) if (scratchB[k] <= -NO_LAND) scratchB[k] = NO_LAND;
  if (!rankFilterParallel(scratchB.data(), scratchC.data(), scratchA.data(), n, r, true, by0, by1, bx0, bx1, cancel)) return false;
  for (size_t k = 0; k < N2; k++) if (scratchC[k] >= NO_LAND) scratchC[k] = rawHeights[k];
  if (!boxBlurParallel(scratchC.data(), scratchB.data(), scratchA.data(), n, 1, cancel)) return false;

  double sumDrop = 0.0;
  for (size_t k = 0; k < N2; k++) {
    float wk = w[k];
    if (wk <= 0.001f || land[k] >= NO_LAND) continue;
    float v = rawHeights[k] + wk * (scratchB[k] - rawHeights[k]);
    // 해수면(<= 0.05 m) 항구 내항·운하 화소가 주변 건물 형태학 닫기(closing)로 메워져 육지로 솟는 현상을 차단합니다.
    if (rawHeights[k] <= 0.05f && coverArr[k] < 0.5f && v > rawHeights[k]) {
      v = rawHeights[k];
    }
    float d = rawHeights[k] - v;
    heights[k] = v;
    if (wk > 0.01f) {
      stats.touched++;
      sumDrop += d;
      if (d > stats.maxDropM) stats.maxDropM = d;
      if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
    }
  }
  stats.meanDropM = stats.touched ? (float)(sumDrop / stats.touched) : 0.0f;
  return true;
}

// Pass 4: 건물 발자국 바닥 맞추기 (주변 마른 땅 고리 기준, 수면 영역 보호).
static bool flattenBuildingFootprintsPass(
    std::vector<float>& heights,
    int n,
    double tileSpanM,
    double texelM,
    double observerU,
    double observerV,
    int fpCount,
    const uint32_t* fpLens,
    const float* fpCoords,
    const std::vector<uint8_t>& waterMask,
    const ShoreDry& shore,             // 물가 칸은 마른 땅 높이로 재어 바닥이 물 밑으로 꺼지지 않게
    const std::vector<uint8_t>& bed,   // 이미 다듬은 노면 — 고치지 않음(비어 있으면 없음)
    DemFlattenStats& stats,
    const CancelToken& cancel = CancelToken::none()) {
  if (fpCount <= 0 || !fpLens || !fpCoords) return true;
  if (cancel.isCancelled()) return false;

  constexpr double FOOTPRINT_RING_M = 10.0;
  constexpr double FOOTPRINT_LOW_Q = 0.25;

  const size_t N2 = (size_t)n * n;
  double pxScale = DEM_TILE_SIZE_PX_D / tileSpanM;
  double offU = observerU * DEM_TILE_SIZE_PX_D;
  double offV = observerV * DEM_TILE_SIZE_PX_D;
  std::vector<int32_t> own(N2, 0);
  std::vector<int32_t> bb((size_t)fpCount * 4);
  std::vector<float> xs;
  xs.reserve(64);
  size_t fpCursor = 0;

  for (int k = 0; k < fpCount; k++) {
    uint32_t flen = fpLens[k];
    int m = (int)(flen / 2);
    const float* fp = fpCoords + fpCursor;
    fpCursor += flen;
    if (m < 3) {
      bb[4 * k] = n; bb[4 * k + 1] = -1; bb[4 * k + 2] = n; bb[4 * k + 3] = -1;
      continue;
    }
    double minY = 1e30, maxY = -1e30;
    for (int q = 0; q < m; q++) {
      double y = fp[2 * q + 1] * pxScale + offV;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    int j0 = std::max(0, (int)std::ceil(minY - 0.5));
    int j1 = std::min(n - 1, (int)std::floor(maxY - 0.5));
    int bx0 = n, bx1 = -1, by0 = n, by1 = -1;
    for (int j = j0; j <= j1; j++) {
      double yc = j + 0.5;
      xs.clear();
      for (int q = 0; q < m; q++) {
        int r = (q + 1) % m;
        double ax = fp[2 * q] * pxScale + offU;
        double ay = fp[2 * q + 1] * pxScale + offV;
        double bx = fp[2 * r] * pxScale + offU;
        double by = fp[2 * r + 1] * pxScale + offV;
        if ((ay <= yc && by > yc) || (by <= yc && ay > yc)) {
          xs.push_back((float)(ax + ((yc - ay) / (by - ay)) * (bx - ax)));
        }
      }
      std::sort(xs.begin(), xs.end());
      for (size_t q = 0; q + 1 < xs.size(); q += 2) {
        int i0 = std::max(0, (int)std::ceil(xs[q] - 0.5f));
        int i1 = std::min(n - 1, (int)std::floor(xs[q + 1] - 0.5f));
        size_t row = (size_t)j * n;
        for (int i = i0; i <= i1; i++) {
          own[row + i] = k + 1;
          if (i < bx0) bx0 = i;
          if (i > bx1) bx1 = i;
          if (j < by0) by0 = j;
          if (j > by1) by1 = j;
        }
      }
    }
    bb[4 * k] = bx0; bb[4 * k + 1] = bx1; bb[4 * k + 2] = by0; bb[4 * k + 3] = by1;
  }

  int R = std::max(2, (int)std::llround(FOOTPRINT_RING_M / texelM));
  std::vector<float> pads(fpCount, std::numeric_limits<float>::quiet_NaN());
  if (!parallelFor(fpCount, [&](int k) {
    int x0 = bb[4 * k], x1 = bb[4 * k + 1], y0 = bb[4 * k + 2], y1 = bb[4 * k + 3];
    if (x1 < x0) return;
    std::vector<float> ring;
    ring.reserve(64);
    float inMax = -1e30f;
    float adjWaterMax = -1e30f;
    int jy0 = std::max(0, y0 - R), jy1 = std::min(n - 1, y1 + R);
    int ix0 = std::max(0, x0 - R), ix1 = std::min(n - 1, x1 + R);
    for (int j = jy0; j <= jy1; j++) {
      size_t row = (size_t)j * n;
      for (int i = ix0; i <= ix1; i++) {
        size_t idx = row + i;
        bool isW = !waterMask.empty() && waterMask[idx] != 0;
        int32_t o = own[idx];
        if (o == k + 1) {
          inMax = std::max(inMax, shore.at(idx, heights[idx]));
        } else if (o == 0) {
          if (isW) {
            if (heights[idx] > adjWaterMax) adjWaterMax = heights[idx];
          } else {
            ring.push_back(shore.at(idx, heights[idx]));
          }
        }
      }
    }
    if (ring.size() < 6) return;
    size_t qIdx = std::min(ring.size() - 1, (size_t)std::floor(ring.size() * FOOTPRINT_LOW_Q));
    std::nth_element(ring.begin(), ring.begin() + qIdx, ring.end());
    float pad = ring[qIdx];
    if (adjWaterMax > -1e20f && pad < adjWaterMax + 0.3f) {
      pad = adjWaterMax + 0.3f;
    }
    pads[k] = pad < inMax ? pad : inMax;
  }, cancel)) return false;

  for (int k = 0; k < fpCount; k++) {
    float pad = pads[k];
    if (!std::isfinite(pad)) continue;
    for (int j = bb[4 * k + 2]; j <= bb[4 * k + 3]; j++) {
      size_t row = (size_t)j * n;
      for (int i = bb[4 * k]; i <= bb[4 * k + 1]; i++) {
        size_t idx = row + i;
        if (own[idx] != k + 1) continue;
        if ((!waterMask.empty() && waterMask[idx]) || (!bed.empty() && bed[idx])) continue;
        float d = heights[idx] - pad;
        heights[idx] = pad;
        stats.touched++;
        if (d > stats.maxDropM) stats.maxDropM = d;
        if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
      }
    }
  }
  return true;
}

} // namespace bake
