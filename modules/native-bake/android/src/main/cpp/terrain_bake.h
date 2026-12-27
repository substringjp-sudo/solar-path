#pragma once
// 지형 DEM 도메인 합성 파사드 + 360° 지평선 프로필(horizonProfile / arHorizonProfile) C++ 구현.
// 높이 평탄화·수계·도로·건물 도메인 로직은 terrain_compose.h 및 각 도메인 헤더로 분리되었습니다:
//   - terrain_ops.h       : Van Herk 슬라이딩 필터, 상자 평균, 공용 구조체
//   - building_pad_bake.h : 건물 밀도 형태학 필터 + 개별 발자국 바닥 평탄화
//   - hydrology_bake.h    : 수면 평탄화 + 닫힌 호수 수위 고정 + 적응형 제방 경사 + 외해 BFS
//   - transport_bake.h    : 도로 노면 다림질 (교량·수면 보호)
//   - terrain_compose.h   : 고정 우선순위 4-Pass 높이 합성기

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>
#include "terrain_compose.h"

namespace bake {

// 기존 JNI / WASM 호환 진입점: 고정 우선순위 Height Composer 로 위임합니다.
static inline DemFlattenStats flattenDemPatchRgba(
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
    std::vector<float>* solidOut = nullptr) {
  return composeTerrainHeightsRgba(
      rgbaIn, n, tileSpanM, observerU, observerV,
      coverSize, coverHalfM, coverData,
      waterGrids, fpCount, fpLens, fpCoords,
      paveSize, paveHalfM, paveData, roads, roadFloats,
      rgbaOut, cancel, solidOut);
}

// Terrarium DEM 쌍선형 샘플러 (demSampler.ts 와 동일).
static inline bool sampleTerrariumPatch(
    const uint8_t* rgba, int n, double spanM, double obsU, double obsV,
    double eastM, double southM, double& outH) {
  if (!rgba || n <= 0) return false;
  auto cell = [&](int i, int j, double& val) -> bool {
    if (i < 0 || j < 0 || i >= n || j >= n) return false;
    size_t o = ((size_t)j * n + i) * 4;
    if (rgba[o + 3] == 0) return false;
    val = rgba[o] * 256.0 + rgba[o + 1] + rgba[o + 2] / 256.0 - 32768.0;
    return true;
  };
  double fi = (eastM / spanM + obsU) * 256.0 - 0.5;
  double fj = (southM / spanM + obsV) * 256.0 - 0.5;
  int i0 = (int)std::floor(fi);
  int j0 = (int)std::floor(fj);
  double a = 0, b = 0, c = 0, d = 0;
  bool ha = cell(i0, j0, a);
  bool hb = cell(i0 + 1, j0, b);
  bool hc = cell(i0, j0 + 1, c);
  bool hd = cell(i0 + 1, j0 + 1, d);
  if (!ha || !hb || !hc || !hd) {
    if (ha) { outH = a; return true; }
    if (hb) { outH = b; return true; }
    if (hc) { outH = c; return true; }
    if (hd) { outH = d; return true; }
    return false;
  }
  double tx = fi - i0;
  double ty = fj - j0;
  outH = (a * (1.0 - tx) + b * tx) * (1.0 - ty) + (c * (1.0 - tx) + d * tx) * ty;
  return true;
}

// 360° 지평선 프로필 병렬 계산 (horizon.ts buildHorizonProfile 와 동일).
static void buildHorizonProfileCpp(
    const uint8_t* fineRgba, int nFine, double fineSpanM, double fineObsU, double fineObsV,
    const uint8_t* farRgba, int nFar, double farSpanM, double farObsU, double farObsV,
    double eyeM, int nAz, double azStepDeg, int nDist, double distStepM, double maxDistM,
    double refrK, float* cumOut) {
  constexpr double PI = 3.14159265358979323846;
  constexpr double RAD = PI / 180.0;
  constexpr float NO_TERRAIN = -90.0f;
  const double effR = 6371000.0 / (1.0 - refrK);
  const double inv2EffR = 1.0 / (2.0 * effR);
  const double maxStep = distStepM * 0.5;

  parallelFor(nAz, [&](int a) {
    double azRad = (a * azStepDeg) * RAD;
    double sinAz = std::sin(azRad);
    double cosAz = std::cos(azRad);
    float m = NO_TERRAIN;
    int k = 0;
    float* row = cumOut + (size_t)a * nDist;
    for (double d = 6.0; d <= maxDistM + 1e-6;) {
      int kk = std::min(nDist - 1, (int)std::floor((d - 1e-9) / distStepM));
      while (k < kk) { row[k] = m; k++; }
      double e = sinAz * d;
      double s = -cosAz * d;
      double h = 0.0;
      bool ok = sampleTerrariumPatch(fineRgba, nFine, fineSpanM, fineObsU, fineObsV, e, s, h);
      if (!ok && farRgba && nFar > 0) {
        ok = sampleTerrariumPatch(farRgba, nFar, farSpanM, farObsU, farObsV, e, s, h);
      }
      if (ok) {
        double drop = d * d * inv2EffR;
        float ang = (float)(std::atan2(h - eyeM - drop, d) / RAD);
        if (ang > m) m = ang;
      }
      double step = d * 0.012;
      if (step < 6.0) step = 6.0;
      if (step > maxStep) step = maxStep;
      d += step;
    }
    while (k < nDist) { row[k] = m; k++; }
  });
}

// Terrarium DEM 엄격 4코너 쌍선형 샘플러 (demCpu.ts makeTerrariumSampler 와 동일: 하나라도 결측이면 false).
static inline bool sampleTerrariumPatchStrict(
    const uint8_t* rgba, int n, double spanM, double obsU, double obsV,
    double eastM, double southM, double& outH) {
  if (!rgba || n <= 0) return false;
  auto cell = [&](int i, int j, double& val) -> bool {
    if (i < 0 || j < 0 || i >= n || j >= n) return false;
    size_t o = ((size_t)j * n + i) * 4;
    if (rgba[o + 3] < 128) return false;
    val = rgba[o] * 256.0 + rgba[o + 1] + rgba[o + 2] / 256.0 - 32768.0;
    return true;
  };
  double fi = (eastM / spanM + obsU) * 256.0 - 0.5;
  double fj = (southM / spanM + obsV) * 256.0 - 0.5;
  int i0 = (int)std::floor(fi);
  int j0 = (int)std::floor(fj);
  double a = 0, b = 0, c = 0, d = 0;
  if (!cell(i0, j0, a) || !cell(i0 + 1, j0, b) || !cell(i0, j0 + 1, c) || !cell(i0 + 1, j0 + 1, d)) {
    return false;
  }
  double tx = fi - i0;
  double ty = fj - j0;
  outH = (a * (1.0 - tx) + b * tx) * (1.0 - ty) + (c * (1.0 - tx) + d * tx) * ty;
  return true;
}

// AR/Photo 360° 지평선 프로필 병렬 계산 (arVision.ts horizonProfile 와 동일 수식·거리 격자).
static int arHorizonProfileCpp(
    const uint8_t* fineRgba, int nFine, double fineSpanM, double fineObsU, double fineObsV,
    const uint8_t* coarseRgba, int nCoarse, double coarseSpanM, double coarseObsU, double coarseObsV,
    double eyeElevM, double stepDeg, double nearM, double farM, double growth,
    float* elevDegOut) {
  if ((!fineRgba || nFine <= 0) && (!coarseRgba || nCoarse <= 0)) return 0;
  if (stepDeg <= 0.0 || farM < nearM || !elevDegOut) return 0;
  constexpr double PI = 3.14159265358979323846;
  constexpr double D2R = PI / 180.0;
  constexpr double R2D = 180.0 / PI;
  constexpr double EARTH_R_M = 6371008.8;
  constexpr double REFRACTION_K = 0.13;

  int n = (int)std::llround(360.0 / stepDeg);
  if (n <= 0) return 0;

  std::vector<double> dists;
  dists.reserve(512);
  for (double d = nearM; d <= farM; d = std::max(d * growth, d + 15.0)) {
    dists.push_back(d);
  }
  std::vector<double> drop(dists.size());
  const double curvFactor = (1.0 - REFRACTION_K) / (2.0 * EARTH_R_M);
  for (size_t j = 0; j < dists.size(); j++) {
    drop[j] = dists[j] * dists[j] * curvFactor;
  }

  parallelFor(n, [&](int i) {
    double az = i * stepDeg * D2R;
    double se = std::sin(az);
    double ce = std::cos(az);
    double best = -90.0;
    for (size_t j = 0; j < dists.size(); j++) {
      double d = dists[j];
      double eastM = d * se;
      double southM = -d * ce;
      double h = 0.0;
      bool ok = false;
      if (fineRgba && nFine > 0) {
        ok = sampleTerrariumPatchStrict(fineRgba, nFine, fineSpanM, fineObsU, fineObsV, eastM, southM, h);
      }
      if (!ok && coarseRgba && nCoarse > 0) {
        ok = sampleTerrariumPatchStrict(coarseRgba, nCoarse, coarseSpanM, coarseObsU, coarseObsV, eastM, southM, h);
      }
      if (!ok) continue;
      double e = std::atan2(h - drop[j] - eyeElevM, d) * R2D;
      if (e > best) best = e;
    }
    elevDegOut[i] = (float)best;
  });
  return n;
}

} // namespace bake
