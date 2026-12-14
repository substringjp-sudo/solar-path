#pragma once
// 지형 DEM 건물/수면/도로 평탄화 + 360° 지평선 프로필(horizonProfile) C++ 멀티스레드 구현.
// demBuildingFlatten.ts, horizon.ts, demSampler.ts 와 동일한 수학식·경계 조건을 유지합니다.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <vector>
#include "parallel.h"

namespace bake {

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
  bool cancelled = false;
};

struct WaterGridRef {
  int size;
  double halfM;
  const uint8_t* data;
};

// DEM 패치 전체 평탄화(건물 밀도 열기/닫기 + 수면 평탄화 + 발자국 바닥 + 도로 다림질 + Terrarium 인코딩).
static DemFlattenStats flattenDemPatchRgba(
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
    uint8_t* rgbaOut,
    const CancelToken& cancel = CancelToken::none()) {
  DemFlattenStats stats{};
  auto aborted = [&]() -> DemFlattenStats {
    stats.cancelled = true;
    return stats;
  };
  if (cancel.isCancelled()) return aborted();
  constexpr double DEM_TILE_SIZE_PX = 256.0;
  constexpr double FLATTEN_WINDOW_HALF_M = 70.0;
  constexpr double FLATTEN_DENSITY_HALF_M = 100.0;
  constexpr float FLATTEN_DENSITY_R0 = 0.06f;
  constexpr float FLATTEN_DENSITY_R1 = 0.20f;
  constexpr double FOOTPRINT_RING_M = 10.0;
  constexpr double FOOTPRINT_LOW_Q = 0.25;
  constexpr double WATER_MIN_HALF_M = 60.0;
  constexpr double WATER_MEAN_HALF_M = 250.0;
  constexpr double WATER_WIDE_HALF_M = 12.0;

  const size_t N2 = (size_t)n * n;
  const double texelM = tileSpanM / DEM_TILE_SIZE_PX;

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

  // 1) 건물 밀도 가중 형태학 평탄화
  if (coverSize > 0 && coverData) {
    double cScale = (double)coverSize / (2.0 * coverHalfM);
    std::vector<int> cxTable(n), cyTable(n);
    for (int i = 0; i < n; i++) {
      double gx = ((i + 0.5) / DEM_TILE_SIZE_PX - observerU) * tileSpanM;
      double gz = ((i + 0.5) / DEM_TILE_SIZE_PX - observerV) * tileSpanM;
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
    if (anyCover) {
      int rDens = std::max(1, (int)std::llround(FLATTEN_DENSITY_HALF_M / texelM));
      std::vector<float> density(N2);
      if (!boxBlurParallel(coverArr.data(), density.data(), scratchA.data(), n, rDens, cancel)) return aborted();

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
      if (x1 >= 0) {
        int r = std::max(1, (int)std::llround(FLATTEN_WINDOW_HALF_M / texelM));
        int m = 4 * r;
        int bx0 = std::max(0, x0 - m), bx1 = std::min(n - 1, x1 + m);
        int by0 = std::max(0, y0 - m), by1 = std::min(n - 1, y1 + m);
        if (!rankFilterParallel(h.data(), scratchB.data(), scratchA.data(), n, r, true, by0, by1, bx0, bx1, cancel)) return aborted();
        if (!rankFilterParallel(scratchB.data(), scratchC.data(), scratchA.data(), n, r, false, by0, by1, bx0, bx1, cancel)) return aborted();
        if (!rankFilterParallel(scratchC.data(), scratchB.data(), scratchA.data(), n, r, false, by0, by1, bx0, bx1, cancel)) return aborted();
        if (!rankFilterParallel(scratchB.data(), scratchC.data(), scratchA.data(), n, r, true, by0, by1, bx0, bx1, cancel)) return aborted();
        if (!boxBlurParallel(scratchC.data(), scratchB.data(), scratchA.data(), n, 1, cancel)) return aborted();

        double sumDrop = 0.0;
        for (size_t k = 0; k < N2; k++) {
          float wk = w[k];
          if (wk <= 0.001f) continue;
          float v = h[k] + wk * (scratchB[k] - h[k]);
          float d = h[k] - v;
          heights[k] = v;
          if (wk > 0.01f) {
            stats.touched++;
            sumDrop += d;
            if (d > stats.maxDropM) stats.maxDropM = d;
            if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
          }
        }
        stats.meanDropM = stats.touched ? (float)(sumDrop / stats.touched) : 0.0f;
      }
    }
  }

  // 2) 수면 고도 평탄화
  if (cancel.isCancelled()) return aborted();
  if (!waterGrids.empty()) {
    std::vector<float> frac(N2, 0.0f);
    std::vector<float> wm(N2, 0.0f);
    int x0 = n, x1 = -1, y0 = n, y1 = -1;
    for (int j = 0; j < n; j++) {
      double gz = ((j + 0.5) / DEM_TILE_SIZE_PX - observerV) * tileSpanM;
      size_t row = (size_t)j * n;
      for (int i = 0; i < n; i++) {
        double gx = ((i + 0.5) / DEM_TILE_SIZE_PX - observerU) * tileSpanM;
        float f = 0.0f;
        for (const auto& g : waterGrids) {
          double sc = (double)g.size / (2.0 * g.halfM);
          int cx = (int)std::floor((gx + g.halfM) * sc);
          int cy = (int)std::floor((gz + g.halfM) * sc);
          if (cx < 0 || cy < 0 || cx >= g.size || cy >= g.size) continue;
          f = g.data[(size_t)cy * g.size + cx] >= 128 ? 1.0f : 0.0f;
          break;
        }
        frac[row + i] = f;
        if (f >= 0.5f && std::isfinite(heights[row + i])) {
          wm[row + i] = 1.0f;
          if (i < x0) x0 = i;
          if (i > x1) x1 = i;
          if (j < y0) y0 = j;
          if (j > y1) y1 = j;
        }
      }
    }
    if (x1 >= 0) {
      int rw = std::max(1, (int)std::llround(WATER_WIDE_HALF_M / texelM));
      if (!boxBlurParallel(wm.data(), scratchB.data(), scratchA.data(), n, rw, cancel)) return aborted();
      for (size_t k = 0; k < N2; k++) scratchB[k] = scratchB[k] >= 0.44f ? 1.0f : 0.0f;
      if (!rankFilterParallel(scratchB.data(), scratchC.data(), scratchA.data(), n, rw + 1, false, 0, n - 1, 0, n - 1, cancel)) return aborted();
      x0 = n; x1 = -1; y0 = n; y1 = -1;
      for (int j = 0; j < n; j++) {
        size_t row = (size_t)j * n;
        for (int i = 0; i < n; i++) {
          size_t k = row + i;
          if (wm[k] > 0.0f && scratchC[k] <= 0.0f) wm[k] = 0.0f;
          if (wm[k] > 0.0f) {
            if (i < x0) x0 = i;
            if (i > x1) x1 = i;
            if (j < y0) y0 = j;
            if (j > y1) y1 = j;
          }
        }
      }
      if (x1 >= 0) {
        const float BIG = 1e9f;
        std::vector<float> wSrc(N2, BIG);
        for (size_t k = 0; k < N2; k++) if (wm[k] > 0.0f) wSrc[k] = heights[k];
        int rMin = std::max(1, (int)std::llround(WATER_MIN_HALF_M / texelM));
        if (!rankFilterParallel(
            wSrc.data(), scratchB.data(), scratchA.data(), n, rMin, true,
            std::max(0, y0 - 1), std::min(n - 1, y1 + 1),
            std::max(0, x0 - 1), std::min(n - 1, x1 + 1), cancel)) return aborted();
        int rMean = std::max(1, (int)std::llround(WATER_MEAN_HALF_M / texelM));
        std::vector<float> level(N2, 0.0f), wb(N2, 0.0f);
        for (size_t k = 0; k < N2; k++) level[k] = wm[k] > 0.0f ? scratchB[k] : 0.0f;
        if (!boxBlurParallel(wm.data(), wb.data(), scratchA.data(), n, rMean, cancel)) return aborted();
        for (int pass = 0; pass < 3; pass++) {
          if (!boxBlurParallel(level.data(), scratchC.data(), scratchA.data(), n, rMean, cancel)) return aborted();
          for (size_t k = 0; k < N2; k++) {
            level[k] = (wm[k] > 0.0f && wb[k] > 1e-6f) ? (scratchC[k] / wb[k]) : 0.0f;
          }
        }
        // 닫힌 호수·저수지 연결 성분 단일 수위(20분위수) 고정
        std::vector<uint8_t> vis(N2, 0);
        std::vector<int32_t> q;
        q.reserve(2048);
        std::vector<float> vals;
        vals.reserve(2048);
        for (int j = y0; j <= y1; j++) {
          for (int i = x0; i <= x1; i++) {
            size_t s = (size_t)j * n + i;
            if (wm[s] <= 0.0f || vis[s]) continue;
            q.clear();
            q.push_back((int32_t)s);
            vis[s] = 1;
            size_t hd = 0;
            int bx0 = i, bx1 = i, by0 = j, by1 = j;
            bool border = false;
            while (hd < q.size()) {
              int32_t c = q[hd++];
              int cx = c % n, cy = c / n;
              if (cx == 0 || cx == n - 1 || cy == 0 || cy == n - 1) border = true;
              if (cx < bx0) bx0 = cx; if (cx > bx1) bx1 = cx;
              if (cy < by0) by0 = cy; if (cy > by1) by1 = cy;
              if (cx > 0 && wm[c - 1] > 0.0f && !vis[c - 1]) { vis[c - 1] = 1; q.push_back(c - 1); }
              if (cx + 1 < n && wm[c + 1] > 0.0f && !vis[c + 1]) { vis[c + 1] = 1; q.push_back(c + 1); }
              if (cy > 0 && wm[c - n] > 0.0f && !vis[c - n]) { vis[c - n] = 1; q.push_back(c - n); }
              if (cy + 1 < n && wm[c + n] > 0.0f && !vis[c + n]) { vis[c + n] = 1; q.push_back(c + n); }
            }
            double bw = (bx1 - bx0 + 1) * texelM, bh = (by1 - by0 + 1) * texelM;
            double longM = std::max(bw, bh), shortM = std::min(bw, bh);
            double fill = ((double)q.size() * texelM * texelM) / std::max(1.0, bw * bh);
            if (!border && longM <= 2500.0 && (longM / std::max(texelM, shortM) <= 3.5 || fill >= 0.35)) {
              vals.clear();
              vals.reserve(q.size());
              for (int32_t idx : q) vals.push_back(scratchB[idx]);
              size_t qIdx = std::min(vals.size() - 1, (size_t)std::floor(vals.size() * 0.2));
              std::nth_element(vals.begin(), vals.begin() + qIdx, vals.end());
              float flatH = vals[qIdx];
              for (int32_t idx : q) level[idx] = flatH;
            }
          }
        }
        for (size_t k = 0; k < N2; k++) {
          if (wm[k] <= 0.0f) continue;
          float wk = smoothstepF(0.5f, 0.8f, frac[k]);
          float v = heights[k] + wk * (level[k] - heights[k]);
          float d = heights[k] - v;
          heights[k] = v;
          stats.touched++;
          if (d > stats.maxDropM) stats.maxDropM = d;
          if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
        }
      }
    }
  }

  // 3) 건물 발자국 바닥 맞추기
  if (cancel.isCancelled()) return aborted();
  if (fpCount > 0 && fpLens && fpCoords) {
    double pxScale = DEM_TILE_SIZE_PX / tileSpanM;
    double offU = observerU * DEM_TILE_SIZE_PX;
    double offV = observerV * DEM_TILE_SIZE_PX;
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
      int jy0 = std::max(0, y0 - R), jy1 = std::min(n - 1, y1 + R);
      int ix0 = std::max(0, x0 - R), ix1 = std::min(n - 1, x1 + R);
      for (int j = jy0; j <= jy1; j++) {
        size_t row = (size_t)j * n;
        for (int i = ix0; i <= ix1; i++) {
          int32_t o = own[row + i];
          if (o == k + 1) {
            if (heights[row + i] > inMax) inMax = heights[row + i];
          } else if (o == 0) {
            ring.push_back(heights[row + i]);
          }
        }
      }
      if (ring.size() < 6) return;
      size_t qIdx = std::min(ring.size() - 1, (size_t)std::floor(ring.size() * FOOTPRINT_LOW_Q));
      std::nth_element(ring.begin(), ring.begin() + qIdx, ring.end());
      float pad = ring[qIdx];
      pads[k] = pad < inMax ? pad : inMax;
    }, cancel)) return aborted();

    for (int k = 0; k < fpCount; k++) {
      float pad = pads[k];
      if (!std::isfinite(pad)) continue;
      for (int j = bb[4 * k + 2]; j <= bb[4 * k + 3]; j++) {
        size_t row = (size_t)j * n;
        for (int i = bb[4 * k]; i <= bb[4 * k + 1]; i++) {
          size_t idx = row + i;
          if (own[idx] != k + 1) continue;
          float d = heights[idx] - pad;
          heights[idx] = pad;
          stats.touched++;
          if (d > stats.maxDropM) stats.maxDropM = d;
          if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
        }
      }
    }
  }

  // 4) 도로·인도 노면 고도 다림질
  if (cancel.isCancelled()) return aborted();
  if (paveSize > 0 && paveData) {
    double pScale = (double)paveSize / (2.0 * paveHalfM);
    std::vector<int> pxTable(n), pyTable(n);
    for (int i = 0; i < n; i++) {
      double gx = ((i + 0.5) / DEM_TILE_SIZE_PX - observerU) * tileSpanM;
      double gz = ((i + 0.5) / DEM_TILE_SIZE_PX - observerV) * tileSpanM;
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
    if (rx1 >= 0) {
      int rRoad = std::max(2, (int)std::llround(45.0 / texelM));
      int rMin = std::max(1, (int)std::llround(25.0 / texelM));
      int by0 = std::max(0, ry0 - rRoad), by1 = std::min(n - 1, ry1 + rRoad);
      int bx0 = std::max(0, rx0 - rRoad), bx1 = std::min(n - 1, rx1 + rRoad);
      if (!rankFilterParallel(heights.data(), scratchB.data(), scratchA.data(), n, rMin, true, by0, by1, bx0, bx1, cancel)) return aborted();
      if (!rankFilterParallel(scratchB.data(), scratchC.data(), scratchA.data(), n, rMin, false, by0, by1, bx0, bx1, cancel)) return aborted();
      if (!boxBlurParallel(scratchC.data(), scratchB.data(), scratchA.data(), n, rRoad, cancel)) return aborted();
      if (!boxBlurParallel(scratchB.data(), scratchC.data(), scratchA.data(), n, std::max(1, (int)std::llround(rRoad * 0.6)), cancel)) return aborted();
      std::vector<float> rwBlur(N2);
      if (!boxBlurParallel(roadW.data(), rwBlur.data(), scratchA.data(), n, 1, cancel)) return aborted();
      for (size_t k = 0; k < N2; k++) {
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
  }

  // 5) Terrarium RGBA 재인코딩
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
        rgbaOut[o + 3] = 255;
      }
    }, cancel)) return aborted();
  } else {
    std::memcpy(rgbaOut, rgbaIn, N2 * 4);
  }
  return stats;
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

// 외해 연결 바다 마스크 BFS + 3×3 팽창 (demTiles.ts computeConnectedSeaMask 와 동일).
static bool computeConnectedSeaMaskCpp(const uint8_t* rgba, int size, uint8_t* outMask) {
  if (!rgba || !outMask || size <= 0) return false;
  constexpr double SEA_FLOOD_MAX_ELEV_M = 0.05;
  constexpr double SEA_BORDER_MIN_DEPTH_M = -2.0;
  constexpr double SEA_ENCLOSED_MIN_DEPTH_M = -15.0;
  constexpr int SEA_ENCLOSED_MIN_PIXELS = 400;

  const size_t total = (size_t)size * (size_t)size;
  std::vector<uint8_t> passable(total, 0);
  size_t validCount = 0;
  for (size_t i = 0; i < total; i++) {
    size_t o = i * 4;
    uint8_t a = rgba[o + 3];
    uint8_t r = rgba[o];
    uint8_t g = rgba[o + 1];
    uint8_t b = rgba[o + 2];
    if (a < 128 || (r == 0 && g == 0 && b == 0)) continue;
    validCount++;
    double elev = r * 256.0 + g + b / 256.0 - 32768.0;
    if (elev <= SEA_FLOOD_MAX_ELEV_M) passable[i] = 1;
  }
  if (validCount == 0) return false;

  std::vector<uint8_t> visited(total, 0);
  std::vector<uint8_t> sea(total, 0);
  std::vector<int32_t> queue(total);
  std::vector<int32_t> component(total);
  bool hasAnySea = false;

  for (size_t start = 0; start < total; start++) {
    if (!passable[start] || visited[start]) continue;
    visited[start] = 1;
    size_t head = 0, tail = 0, compLen = 0;
    bool touchesBorder = false;
    double minElev = std::numeric_limits<double>::infinity();
    queue[tail++] = (int32_t)start;

    while (head < tail) {
      int32_t curr = queue[head++];
      component[compLen++] = curr;
      size_t o = (size_t)curr * 4;
      double elev = rgba[o] * 256.0 + rgba[o + 1] + rgba[o + 2] / 256.0 - 32768.0;
      if (elev < minElev) minElev = elev;

      int x = curr % size;
      int y = curr / size;
      if (x == 0 || x == size - 1 || y == 0 || y == size - 1) touchesBorder = true;

      if (x > 0) {
        int32_t nIdx = curr - 1;
        if (passable[nIdx] && !visited[nIdx]) { visited[nIdx] = 1; queue[tail++] = nIdx; }
      }
      if (x + 1 < size) {
        int32_t nIdx = curr + 1;
        if (passable[nIdx] && !visited[nIdx]) { visited[nIdx] = 1; queue[tail++] = nIdx; }
      }
      if (y > 0) {
        int32_t nIdx = curr - size;
        if (passable[nIdx] && !visited[nIdx]) { visited[nIdx] = 1; queue[tail++] = nIdx; }
      }
      if (y + 1 < size) {
        int32_t nIdx = curr + size;
        if (passable[nIdx] && !visited[nIdx]) { visited[nIdx] = 1; queue[tail++] = nIdx; }
      }
    }

    bool isOcean =
        (touchesBorder && minElev <= SEA_BORDER_MIN_DEPTH_M) ||
        ((int)compLen >= SEA_ENCLOSED_MIN_PIXELS && minElev <= SEA_ENCLOSED_MIN_DEPTH_M);
    if (!isOcean) continue;

    hasAnySea = true;
    for (size_t k = 0; k < compLen; k++) sea[(size_t)component[k]] = 255;
  }

  if (!hasAnySea) {
    std::memset(outMask, 0, total);
    return true;
  }

  // 3×3 팽창 병렬 처리
  parallelFor(size, [&](int y) {
    int y0 = std::max(0, y - 1);
    int y1 = std::min(size - 1, y + 1);
    size_t outRow = (size_t)y * size;
    for (int x = 0; x < size; x++) {
      if (sea[outRow + x] > 0) {
        outMask[outRow + x] = 255;
        continue;
      }
      int x0 = std::max(0, x - 1);
      int x1 = std::min(size - 1, x + 1);
      bool hit = false;
      for (int ny = y0; ny <= y1 && !hit; ny++) {
        size_t rOff = (size_t)ny * size;
        for (int nx = x0; nx <= x1; nx++) {
          if (sea[rOff + nx] > 0) { hit = true; break; }
        }
      }
      outMask[outRow + x] = hit ? 255 : 0;
    }
  });
  return true;
}

} // namespace bake
