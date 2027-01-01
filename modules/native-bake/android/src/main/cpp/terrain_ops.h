#pragma once
// 지형 높이 합성 공용 연산자(형태학 Van Herk 슬라이딩 필터, 상자 평균, 통계 구조체).
// hydrology_bake.h, transport_bake.h, building_pad_bake.h, terrain_compose.h 가 공유합니다.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>
#include "parallel.h"

namespace bake {

// 바닷가 땅이 안벽 위에서 가지는 높이. 물가 고도 칸은 바다와 섞여 낮게 읽히므로, 그 칸을 재서 정하는 도로 · 건물 바닥은 이 높이로 받칩니다.
struct ShoreDry {
  std::vector<float> h, w;      // 둘레 마른 땅의 낮은 쪽 높이(m), 몫(바다 옆 1 → 60 m 밖 0). 바다가 없으면 비어 있음
  float at(size_t k, float z) const { return w.empty() || !(w[k] > 0.0f) ? z : z + w[k] * std::max(0.0f, h[k] - z); }
  bool near(size_t k) const { return !w.empty() && w[k] > 0.0f; }
};

static constexpr double DEM_TILE_SIZE_PX_D = 256.0;

static inline float smoothstepF(float e0, float e1, float x) {
  float t = (x - e0) / (e1 - e0);
  if (t < 0.0f) t = 0.0f;
  else if (t > 1.0f) t = 1.0f;
  return t * t * (3.0f - 2.0f * t);
}

// 1D Van Herk / Gil-Werman 정확 슬라이딩 min/max (화소당 O(1)).
static inline void vanHerk1D(
    const float* line, float* out, int n, int r, bool useMin,
    int i0, int i1, float* prefix, float* suffix) {
  if (r <= 0 || n <= 1) {
    for (int i = i0; i <= i1; i++) out[i] = line[i];
    return;
  }
  const int W = 2 * r + 1;
  const int bFirst = std::max(0, i0 - r) / W;
  const int bLast = std::min(n - 1, i1 + r) / W;
  if (useMin) {
    for (int b = bFirst; b <= bLast; b++) {
      int s = b * W;
      int e = std::min(n - 1, s + W - 1);
      float acc = line[s];
      prefix[s] = acc;
      for (int k = s + 1; k <= e; k++) {
        float v = line[k];
        if (v < acc) acc = v;
        prefix[k] = acc;
      }
      acc = line[e];
      suffix[e] = acc;
      for (int k = e - 1; k >= s; k--) {
        float v = line[k];
        if (v < acc) acc = v;
        suffix[k] = acc;
      }
    }
    for (int i = i0; i <= i1; i++) {
      int left = i > r ? i - r : 0;
      int right = i + r < n - 1 ? i + r : n - 1;
      int bL = left / W;
      int bR = right / W;
      if (bL != bR) {
        float a = suffix[left], b = prefix[right];
        out[i] = a < b ? a : b;
      } else {
        out[i] = left == bL * W ? prefix[right] : suffix[left];
      }
    }
  } else {
    for (int b = bFirst; b <= bLast; b++) {
      int s = b * W;
      int e = std::min(n - 1, s + W - 1);
      float acc = line[s];
      prefix[s] = acc;
      for (int k = s + 1; k <= e; k++) {
        float v = line[k];
        if (v > acc) acc = v;
        prefix[k] = acc;
      }
      acc = line[e];
      suffix[e] = acc;
      for (int k = e - 1; k >= s; k--) {
        float v = line[k];
        if (v > acc) acc = v;
        suffix[k] = acc;
      }
    }
    for (int i = i0; i <= i1; i++) {
      int left = i > r ? i - r : 0;
      int right = i + r < n - 1 ? i + r : n - 1;
      int bL = left / W;
      int bR = right / W;
      if (bL != bR) {
        float a = suffix[left], b = prefix[right];
        out[i] = a > b ? a : b;
      } else {
        out[i] = left == bL * W ? prefix[right] : suffix[left];
      }
    }
  }
}

static bool rankFilterParallel(
    const float* src, float* out, float* tmp, int n, int r, bool useMin,
    int y0, int y1, int x0, int x1,
    const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return false;
  std::memcpy(tmp, src, (size_t)n * n * sizeof(float));
  std::memcpy(out, src, (size_t)n * n * sizeof(float));
  if (x0 > x1 || y0 > y1) return true;

  int hRows = y1 - y0 + 1;
  if (!parallelFor(hRows, [&](int dy) {
    int y = y0 + dy;
    std::vector<float> line(n), lineOut(n), prefix(n), suffix(n);
    const float* rowPtr = src + (size_t)y * n;
    int k0 = std::max(0, x0 - r), k1 = std::min(n - 1, x1 + r);
    for (int x = k0; x <= k1; x++) line[x] = rowPtr[x];
    vanHerk1D(line.data(), lineOut.data(), n, r, useMin, x0, x1, prefix.data(), suffix.data());
    float* dstRow = tmp + (size_t)y * n;
    for (int x = x0; x <= x1; x++) dstRow[x] = lineOut[x];
  }, cancel)) return false;

  int vCols = x1 - x0 + 1;
  int ky0 = std::max(0, y0 - r), ky1 = std::min(n - 1, y1 + r);
  return parallelFor(vCols, [&](int dx) {
    int x = x0 + dx;
    std::vector<float> line(n), lineOut(n), prefix(n), suffix(n);
    for (int y = ky0; y <= ky1; y++) line[y] = tmp[(size_t)y * n + x];
    vanHerk1D(line.data(), lineOut.data(), n, r, useMin, y0, y1, prefix.data(), suffix.data());
    for (int y = y0; y <= y1; y++) out[(size_t)y * n + x] = lineOut[y];
  }, cancel);
}

static bool boxBlurParallel(
    const float* src, float* out, float* tmp, int n, int r,
    const CancelToken& cancel = CancelToken::none()) {
  if (!parallelFor(n, [&](int y) {
    double acc = 0.0;
    int cnt = 0;
    size_t row = (size_t)y * n;
    for (int x = -r; x < n + r; x++) {
      if (x + r < n && x + r >= 0) { acc += src[row + x + r]; cnt++; }
      if (x - r - 1 >= 0 && x - r - 1 < n) { acc -= src[row + x - r - 1]; cnt--; }
      if (x >= 0 && x < n) tmp[row + x] = cnt > 0 ? (float)(acc / cnt) : 0.0f;
    }
  }, cancel)) return false;
  return parallelFor(n, [&](int x) {
    double acc = 0.0;
    int cnt = 0;
    for (int y = -r; y < n + r; y++) {
      if (y + r < n && y + r >= 0) { acc += tmp[(size_t)(y + r) * n + x]; cnt++; }
      if (y - r - 1 >= 0 && y - r - 1 < n) { acc -= tmp[(size_t)(y - r - 1) * n + x]; cnt--; }
      if (y >= 0 && y < n) out[(size_t)y * n + x] = cnt > 0 ? (float)(acc / cnt) : 0.0f;
    }
  }, cancel);
}

struct DemFlattenStats {
  uint32_t touched = 0;
  float meanDropM = 0.0f;
  float maxDropM = 0.0f;
  float maxRaiseM = 0.0f;
  uint32_t roadNodes = 0;   // 도로 다듬기(road_grade_bake.h)가 쓴 점 수
  bool cancelled = false;
};

struct WaterGridRef {
  int size;
  double halfM;
  const uint8_t* data;
};

// 관찰자 기준 (동, 남) m 자리가 물인가 — 촘촘한 격자가 앞. 흐름은 hydrology_bake.h 의 물 읽기와 같습니다.
static inline bool waterAtGround(const std::vector<WaterGridRef>& grids, double gx, double gz) {
  for (const auto& g : grids) {
    const double sc = (double)g.size / (2.0 * g.halfM);
    const int cx = (int)std::floor((gx + g.halfM) * sc), cy = (int)std::floor((gz + g.halfM) * sc);
    if (cx < 0 || cy < 0 || cx >= g.size || cy >= g.size) continue;
    return g.data[(size_t)cy * g.size + cx] >= 128;
  }
  return false;
}

} // namespace bake
