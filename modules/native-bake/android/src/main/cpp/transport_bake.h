#pragma once
// 도로·교통(Transport) 도메인 지형 처리 — docs/TERRAIN_ENGINE_PLAN.md 2단계.
// 도로·인도 노면 아래 국소 고도 요철을 다림질하되, 수계 Pass 에서 평탄화된 수면(교량 구간 포함)은
// 절대 침범하지 않아 교량이 강 위에 가짜 둑/언덕을 만드는 문제를 원천 차단합니다.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>
#include "terrain_ops.h"

namespace bake {

static inline bool isWaterProtected(const std::vector<uint8_t>& waterMask, int n, int i, int j) {
  if (waterMask.empty()) return false;
  size_t k = (size_t)j * n + i;
  if (waterMask[k]) return true;
  if (i > 0 && waterMask[k - 1]) return true;
  if (i + 1 < n && waterMask[k + 1]) return true;
  if (j > 0 && waterMask[k - n]) return true;
  if (j + 1 < n && waterMask[k + n]) return true;
  return false;
}

// 도로·인도 노면 다림질 Pass (수계 보호 마스크 준수).
static bool flattenTransportPass(
    std::vector<float>& heights,
    int n,
    double tileSpanM,
    double texelM,
    double observerU,
    double observerV,
    int paveSize,
    double paveHalfM,
    const uint8_t* paveData,
    const std::vector<uint8_t>& waterMask,
    std::vector<float>& scratchA,
    std::vector<float>& scratchB,
    std::vector<float>& scratchC,
    DemFlattenStats& stats,
    const CancelToken& cancel = CancelToken::none()) {
  if (paveSize <= 0 || !paveData) return true;
  if (cancel.isCancelled()) return false;

  const size_t N2 = (size_t)n * n;
  double pScale = (double)paveSize / (2.0 * paveHalfM);
  std::vector<int> pxTable(n), pyTable(n);
  for (int i = 0; i < n; i++) {
    double gx = ((i + 0.5) / DEM_TILE_SIZE_PX_D - observerU) * tileSpanM;
    double gz = ((i + 0.5) / DEM_TILE_SIZE_PX_D - observerV) * tileSpanM;
    pxTable[i] = (int)std::floor((gx + paveHalfM) * pScale);
    pyTable[i] = (int)std::floor((gz + paveHalfM) * pScale);
  }

  std::vector<float> roadW(N2, 0.0f);
  int rx0 = n, rx1 = -1, ry0 = n, ry1 = -1;
  for (int j = 0; j < n; j++) {
    int cy = pyTable[j];
    if (cy < 0 || cy >= paveSize) continue;
    size_t pvRow = (size_t)cy * paveSize;
    size_t rRow = (size_t)j * n;
    for (int i = 0; i < n; i++) {
      // 수면 위 교량 및 호안 1텍셀 경계는 도로 지형 깎기에서 제외
      if (isWaterProtected(waterMask, n, i, j)) continue;
      int cx = pxTable[i];
      if (cx < 0 || cx >= paveSize) continue;
      size_t o = (pvRow + cx) * 2;
      float maxP = (float)std::max(paveData[o], paveData[o + 1]) / 255.0f;
      float w = smoothstepF(0.25f, 0.55f, maxP);
      roadW[rRow + i] = w;
      if (w > 0.01f) {
        if (i < rx0) rx0 = i;
        if (i > rx1) rx1 = i;
        if (j < ry0) ry0 = j;
        if (j > ry1) ry1 = j;
      }
    }
  }
  if (rx1 < 0) return true;

  int rRoad = std::max(2, (int)std::llround(45.0 / texelM));
  int rMin = std::max(1, (int)std::llround(25.0 / texelM));
  int by0 = std::max(0, ry0 - rRoad), by1 = std::min(n - 1, ry1 + rRoad);
  int bx0 = std::max(0, rx0 - rRoad), bx1 = std::min(n - 1, rx1 + rRoad);

  if (!rankFilterParallel(heights.data(), scratchB.data(), scratchA.data(), n, rMin, true, by0, by1, bx0, bx1, cancel)) return false;
  if (!rankFilterParallel(scratchB.data(), scratchC.data(), scratchA.data(), n, rMin, false, by0, by1, bx0, bx1, cancel)) return false;
  if (!boxBlurParallel(scratchC.data(), scratchB.data(), scratchA.data(), n, rRoad, cancel)) return false;
  if (!boxBlurParallel(scratchB.data(), scratchC.data(), scratchA.data(), n, std::max(1, (int)std::llround(rRoad * 0.6)), cancel)) return false;

  std::vector<float> rwBlur(N2);
  if (!boxBlurParallel(roadW.data(), rwBlur.data(), scratchA.data(), n, 1, cancel)) return false;

  for (int j = 0; j < n; j++) {
    size_t row = (size_t)j * n;
    for (int i = 0; i < n; i++) {
      size_t k = row + i;
      if (!waterMask.empty() && waterMask[k]) continue;
      float wk = std::max(roadW[k], rwBlur[k] * 0.75f);
      if (wk <= 0.01f) continue;
      float v = heights[k] + wk * (scratchC[k] - heights[k]);
      float d = heights[k] - v;
      heights[k] = v;
      stats.touched++;
      if (d > stats.maxDropM) stats.maxDropM = d;
      if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
    }
  }
  return true;
}

} // namespace bake
