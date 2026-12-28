#pragma once
// 수계(Hydrology) 도메인 지형 처리 — docs/TERRAIN_ENGINE_PLAN.md 2단계.
// 1) 넓은 강·호수 수면 평탄화 + 닫힌 호수 단일 수위 고정(좁은 개울은 제외)
// 2) 적응형 제방 경사(Bank Bevel): 완만 호안·제방은 수면 테두리 올라탐 방지, 급경사 절벽은 직각 보존
// 3) 외해 연결 바다 마스크 BFS (computeConnectedSeaMaskCpp)

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <vector>
#include "terrain_ops.h"

namespace bake {

// 수계 Pass: 넓은 물(호수·강)의 수면을 수평/단조 하강으로 고정하고,
// 경계 외곽 1~2 텍셀에 적응형 제방 경사(완만 제방 vs 급경사 절벽)를 적용합니다.
// waterMaskOut(크기 n*n) 에 1 로 표시된 수면 화소는 이후 도로·건물 Pass 가 침범하지 않습니다.
static bool flattenHydrologyPass(
    std::vector<float>& heights,
    int n,
    double tileSpanM,
    double texelM,
    double observerU,
    double observerV,
    const std::vector<WaterGridRef>& waterGrids,
    std::vector<float>& scratchA,
    std::vector<float>& scratchB,
    std::vector<float>& scratchC,
    std::vector<uint8_t>& waterMaskOut,
    DemFlattenStats& stats,
    const CancelToken& cancel = CancelToken::none()) {
  const size_t N2 = (size_t)n * n;
  waterMaskOut.assign(N2, 0);
  if (waterGrids.empty()) return true;
  if (cancel.isCancelled()) return false;

  constexpr double WATER_MIN_HALF_M = 60.0;
  constexpr double WATER_MEAN_HALF_M = 250.0;
  constexpr double WATER_WIDE_HALF_M = 12.0;

  // 외해(바다) 연결 성분은 수계 평탄화 및 제방 베벨에서 제외해 해안가 침수·해저 경사 파괴를 방지합니다.
  std::vector<uint8_t> oceanDilated(N2, 0);
  {
    std::vector<uint8_t> passable(N2, 0);
    for (size_t k = 0; k < N2; k++) {
      if (std::isfinite(heights[k]) && heights[k] <= 0.25f) passable[k] = 1;
    }
    std::vector<uint8_t> visSea(N2, 0);
    std::vector<uint8_t> sea(N2, 0);
    std::vector<int32_t> sq;
    sq.reserve(4096);
    bool hasOcean = false;
    for (size_t start = 0; start < N2; start++) {
      if (!passable[start] || visSea[start]) continue;
      visSea[start] = 1;
      sq.clear();
      sq.push_back((int32_t)start);
      size_t hd = 0;
      bool touchesBorder = false;
      float minElev = std::numeric_limits<float>::infinity();
      while (hd < sq.size()) {
        int32_t c = sq[hd++];
        if (heights[c] < minElev) minElev = heights[c];
        int cx = c % n, cy = c / n;
        if (cx == 0 || cx == n - 1 || cy == 0 || cy == n - 1) touchesBorder = true;
        if (cx > 0 && passable[c - 1] && !visSea[c - 1]) { visSea[c - 1] = 1; sq.push_back(c - 1); }
        if (cx + 1 < n && passable[c + 1] && !visSea[c + 1]) { visSea[c + 1] = 1; sq.push_back(c + 1); }
        if (cy > 0 && passable[c - n] && !visSea[c - n]) { visSea[c - n] = 1; sq.push_back(c - n); }
        if (cy + 1 < n && passable[c + n] && !visSea[c + n]) { visSea[c + n] = 1; sq.push_back(c + n); }
      }
      bool isOcean =
          (touchesBorder && (minElev <= -1.5f || (minElev <= 0.05f && sq.size() >= 300))) ||
          (sq.size() >= 400 && minElev <= -2.0f);
      if (!isOcean) continue;
      hasOcean = true;
      for (int32_t idx : sq) sea[(size_t)idx] = 1;
    }
    if (hasOcean) {
      int rBuf = std::max(2, std::min(4, (int)std::llround(45.0 / std::max(1.0, texelM))));
      std::vector<uint8_t> tmp(N2, 0);
      for (int y = 0; y < n; y++) {
        size_t row = (size_t)y * n;
        int cnt = 0;
        for (int x = 0; x <= std::min(n - 1, rBuf); x++) cnt += sea[row + x];
        for (int x = 0; x < n; x++) {
          if (cnt > 0) tmp[row + x] = 1;
          if (x - rBuf >= 0) cnt -= sea[row + x - rBuf];
          if (x + rBuf + 1 < n) cnt += sea[row + x + rBuf + 1];
        }
      }
      for (int x = 0; x < n; x++) {
        int cnt = 0;
        for (int y = 0; y <= std::min(n - 1, rBuf); y++) cnt += tmp[(size_t)y * n + x];
        for (int y = 0; y < n; y++) {
          if (cnt > 0) oceanDilated[(size_t)y * n + x] = 1;
          if (y - rBuf >= 0) cnt -= tmp[(size_t)(y - rBuf) * n + x];
          if (y + rBuf + 1 < n) cnt += tmp[(size_t)(y + rBuf + 1) * n + x];
        }
      }
    }
  }

  std::vector<float> frac(N2, 0.0f);
  std::vector<float> wm(N2, 0.0f);
  int x0 = n, x1 = -1, y0 = n, y1 = -1;
  for (int j = 0; j < n; j++) {
    double gz = ((j + 0.5) / DEM_TILE_SIZE_PX_D - observerV) * tileSpanM;
    size_t row = (size_t)j * n;
    for (int i = 0; i < n; i++) {
      if (oceanDilated[row + i]) {
        // 외해·내항의 해수면(<= 0.05 m) 화소는 수계 레벨링은 건너뛰되, 후속 도로·발자국 패스가 메우지 못하도록 보호 마스크에 기록합니다.
        if (std::isfinite(heights[row + i]) && heights[row + i] <= 0.05f) {
          waterMaskOut[row + i] = 1;
        }
        continue;
      }
      double gx = ((i + 0.5) / DEM_TILE_SIZE_PX_D - observerU) * tileSpanM;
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
  if (x1 < 0) return true;

  // 넓은 물만 유지(반폭 12 m 의 44% 이상이 물) — 좁은 산간 개울·상류 실개천은 자연 사면을 유지.
  int rw = std::max(1, (int)std::llround(WATER_WIDE_HALF_M / texelM));
  if (!boxBlurParallel(wm.data(), scratchB.data(), scratchA.data(), n, rw, cancel)) return false;
  for (size_t k = 0; k < N2; k++) scratchB[k] = scratchB[k] >= 0.44f ? 1.0f : 0.0f;
  if (!rankFilterParallel(scratchB.data(), scratchC.data(), scratchA.data(), n, rw + 1, false, 0, n - 1, 0, n - 1, cancel)) return false;

  x0 = n; x1 = -1; y0 = n; y1 = -1;
  for (int j = 0; j < n; j++) {
    size_t row = (size_t)j * n;
    for (int i = 0; i < n; i++) {
      size_t k = row + i;
      if (wm[k] > 0.0f && scratchC[k] <= 0.0f) wm[k] = 0.0f;
      if (wm[k] > 0.0f) {
        waterMaskOut[k] = 1;
        if (i < x0) x0 = i;
        if (i > x1) x1 = i;
        if (j < y0) y0 = j;
        if (j > y1) y1 = j;
      }
    }
  }
  if (x1 < 0) return true;

  // 물 칸만의 최솟값(다리·배·둑 잡음 제거) → 250 m 물 칸 평균 3패스(하류 완만 하강)
  const float BIG = 1e9f;
  std::vector<float> wSrc(N2, BIG);
  for (size_t k = 0; k < N2; k++) if (wm[k] > 0.0f) wSrc[k] = heights[k];
  int rMin = std::max(1, (int)std::llround(WATER_MIN_HALF_M / texelM));
  if (!rankFilterParallel(
      wSrc.data(), scratchB.data(), scratchA.data(), n, rMin, true,
      std::max(0, y0 - 1), std::min(n - 1, y1 + 1),
      std::max(0, x0 - 1), std::min(n - 1, x1 + 1), cancel)) return false;

  int rMean = std::max(1, (int)std::llround(WATER_MEAN_HALF_M / texelM));
  std::vector<float> level(N2, 0.0f), wb(N2, 0.0f);
  for (size_t k = 0; k < N2; k++) level[k] = wm[k] > 0.0f ? scratchB[k] : 0.0f;
  if (!boxBlurParallel(wm.data(), wb.data(), scratchA.data(), n, rMean, cancel)) return false;
  for (int pass = 0; pass < 3; pass++) {
    if (!boxBlurParallel(level.data(), scratchC.data(), scratchA.data(), n, rMean, cancel)) return false;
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

  // 수면 화소 평탄화: 물 안쪽 화소는 수위로 완전히 고정(가장자리 frac 0.5~0.8 구간도 최소 0.90 이상 반영해
  // 호수·강 테두리가 사면을 따라 올라타는 현상을 제거)
  for (size_t k = 0; k < N2; k++) {
    if (wm[k] <= 0.0f) continue;
    float wk = 0.90f + 0.10f * smoothstepF(0.5f, 0.8f, frac[k]);
    float v = heights[k] + wk * (level[k] - heights[k]);
    float d = heights[k] - v;
    heights[k] = v;
    stats.touched++;
    if (d > stats.maxDropM) stats.maxDropM = d;
    if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
  }

  // 적응형 제방 경사(Adaptive Bank Bevel):
  // - 1텍셀 외곽 림(호안 바로 옆 ~15 m):
  //   · 완만 호안(dh <= 4 m): 수면 쪽으로 부드럽게 베벨(45%)
  //   · 일반 제방·둔덕(4 m < dh <= 18 m): 최대 제방 경사(0.55*texelM)로 상한 완화해 수면 테두리 올라탐 방지
  //   · 절벽·협곡(dh > 18 m): 손대지 않아 직각 절벽이 수면으로 깔끔하게 떨어지도록 유지
  // - 2텍셀 외곽 림(~30 m): 완만/보통 제방(0 < dh <= 12 m)만 미세 이징(18%)으로 단차 제거
  int by0 = std::max(0, y0 - 2), by1 = std::min(n - 1, y1 + 2);
  int bx0 = std::max(0, x0 - 2), bx1 = std::min(n - 1, x1 + 2);
  std::vector<float> ring1Target(N2, std::numeric_limits<float>::quiet_NaN());
  std::vector<uint8_t> ring1Mask(N2, 0);
  const float maxBankRise1 = std::max(4.0f, (float)(0.55 * texelM));

  for (int j = by0; j <= by1; j++) {
    for (int i = bx0; i <= bx1; i++) {
      size_t k = (size_t)j * n + i;
      if (wm[k] > 0.0f) continue;
      double sumL = 0.0;
      int cntL = 0;
      for (int dj = -1; dj <= 1; dj++) {
        int nj = j + dj;
        if (nj < 0 || nj >= n) continue;
        size_t nRow = (size_t)nj * n;
        for (int di = -1; di <= 1; di++) {
          int ni = i + di;
          if (ni < 0 || ni >= n) continue;
          if (wm[nRow + ni] > 0.0f) {
            sumL += level[nRow + ni];
            cntL++;
          }
        }
      }
      if (cntL == 0) continue;
      float wLevel = (float)(sumL / cntL);
      float dh = heights[k] - wLevel;
      ring1Mask[k] = 1;
      if (dh > 0.0f && dh <= 4.0f) {
        ring1Target[k] = wLevel + dh * 0.55f;
      } else if (dh > 4.0f && dh <= 18.0f) {
        float capped = std::min(dh, maxBankRise1);
        float blendT = 1.0f - smoothstepF(12.0f, 18.0f, dh);
        ring1Target[k] = heights[k] + (wLevel + capped - heights[k]) * (0.65f * blendT);
      }
    }
  }

  for (int j = by0; j <= by1; j++) {
    size_t row = (size_t)j * n;
    for (int i = bx0; i <= bx1; i++) {
      size_t k = row + i;
      float target = ring1Target[k];
      if (!std::isfinite(target)) continue;
      float d = heights[k] - target;
      heights[k] = target;
      stats.touched++;
      if (d > stats.maxDropM) stats.maxDropM = d;
      if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
    }
  }

  // 2텍셀 외곽 미세 이징 (완만·보통 제방만)
  std::vector<float> ring2Target(N2, std::numeric_limits<float>::quiet_NaN());
  for (int j = by0; j <= by1; j++) {
    for (int i = bx0; i <= bx1; i++) {
      size_t k = (size_t)j * n + i;
      if (wm[k] > 0.0f || ring1Mask[k]) continue;
      double sumR = 0.0;
      int cntR = 0;
      if (i > 0 && ring1Mask[k - 1]) { sumR += heights[k - 1]; cntR++; }
      if (i + 1 < n && ring1Mask[k + 1]) { sumR += heights[k + 1]; cntR++; }
      if (j > 0 && ring1Mask[k - n]) { sumR += heights[k - n]; cntR++; }
      if (j + 1 < n && ring1Mask[k + n]) { sumR += heights[k + n]; cntR++; }
      if (cntR == 0) continue;
      float r1H = (float)(sumR / cntR);
      float dh = heights[k] - r1H;
      if (dh > 0.0f && dh <= 12.0f) {
        ring2Target[k] = heights[k] - dh * 0.18f;
      }
    }
  }
  for (int j = by0; j <= by1; j++) {
    size_t row = (size_t)j * n;
    for (int i = bx0; i <= bx1; i++) {
      size_t k = row + i;
      float target = ring2Target[k];
      if (!std::isfinite(target)) continue;
      float d = heights[k] - target;
      heights[k] = target;
      stats.touched++;
      if (d > stats.maxDropM) stats.maxDropM = d;
      if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
    }
  }

  return true;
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
