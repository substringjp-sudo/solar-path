#pragma once
// 해안(Coast) 도메인 지형 처리 — 바닷가 고도를 지도의 물 경계(벡터 해안선)에 맞춥니다.
//
// 고도 자료는 한 칸이 약 15 m 라 항구의 수직 안벽이 15~30 m 비탈로 뭉개집니다. 지도의 물 경계와 어긋난 만큼
// 물이 비탈을 타고 오르거나(지도는 바다, 고도 > 0) 땅이 잠깁니다(지도는 땅, 고도 <= 0).
// 물 덮개(waterHi)는 경계까지의 거리를 담은 SDF 라, 칸마다 "경계에서 몇 m"를 그대로 압니다.
// 경계 양쪽 칸을 h = -s·d (d > 0 이 바다)로 두면 두 칸 사이 0 m 지점이 경계선 위에 놓입니다.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <queue>
#include <utility>
#include <vector>
#include "terrain_ops.h"

namespace bake {

/** waterHi SDF 의 반폭(px) — urban_bake.h PAVE_SDF_HALF_PX_CPP 와 같은 값. */
static constexpr double COAST_SDF_HALF_PX = 2.75;

// 고도 0.25 m 이하로 이어진 외해 연결 성분을 찾아 약 45 m 넓힙니다. 외해가 없으면 모두 0.
static std::vector<uint8_t> buildOceanZone(const std::vector<float>& heights, int n, double texelM) {
  const size_t N2 = (size_t)n * n;
  std::vector<uint8_t> zone(N2, 0), vis(N2, 0), sea(N2, 0);
  auto passable = [&](size_t k) { return std::isfinite(heights[k]) && heights[k] <= 0.25f; };
  std::vector<int32_t> q;
  q.reserve(4096);
  bool hasOcean = false;
  for (size_t start = 0; start < N2; start++) {
    if (vis[start] || !passable(start)) continue;
    vis[start] = 1;
    q.clear();
    q.push_back((int32_t)start);
    bool touchesBorder = false;
    float minElev = std::numeric_limits<float>::infinity();
    for (size_t hd = 0; hd < q.size(); hd++) {
      const int32_t c = q[hd];
      if (heights[c] < minElev) minElev = heights[c];
      const int cx = c % n, cy = c / n;
      if (cx == 0 || cx == n - 1 || cy == 0 || cy == n - 1) touchesBorder = true;
      auto push = [&](int32_t m) { if (!vis[m] && passable(m)) { vis[m] = 1; q.push_back(m); } };
      if (cx > 0) push(c - 1);
      if (cx + 1 < n) push(c + 1);
      if (cy > 0) push(c - n);
      if (cy + 1 < n) push(c + n);
    }
    const bool isOcean =
        (touchesBorder && (minElev <= -1.5f || (minElev <= 0.05f && q.size() >= 300))) ||
        (q.size() >= 400 && minElev <= -2.0f);
    if (!isOcean) continue;
    hasOcean = true;
    for (int32_t idx : q) sea[(size_t)idx] = 1;
  }
  if (!hasOcean) return zone;
  const int r = std::max(2, std::min(4, (int)std::llround(45.0 / std::max(1.0, texelM))));
  std::vector<uint8_t> tmp(N2, 0);
  for (int y = 0; y < n; y++) {
    const size_t row = (size_t)y * n;
    int cnt = 0;
    for (int x = 0; x <= std::min(n - 1, r); x++) cnt += sea[row + x];
    for (int x = 0; x < n; x++) {
      if (cnt > 0) tmp[row + x] = 1;
      if (x - r >= 0) cnt -= sea[row + x - r];
      if (x + r + 1 < n) cnt += sea[row + x + r + 1];
    }
  }
  for (int x = 0; x < n; x++) {
    int cnt = 0;
    for (int y = 0; y <= std::min(n - 1, r); y++) cnt += tmp[(size_t)y * n + x];
    for (int y = 0; y < n; y++) {
      if (cnt > 0) zone[(size_t)y * n + x] = 1;
      if (y - r >= 0) cnt -= tmp[(size_t)(y - r) * n + x];
      if (y + r + 1 < n) cnt += tmp[(size_t)(y + r + 1) * n + x];
    }
  }
  return zone;
}

// 바닷가 고도를 지도의 물 경계에 맞춥니다. ocean(buildOceanZone)은 지도로 이어진 바다까지 넓혀 돌려주고,
// sea 에는 바다 칸(셰이더가 읽는 알파 표시), dist 에는 물 경계까지의 거리, raised 에는 잠긴 땅을 들어 올린 칸(뒤에서 해수면으로 되돌리지 않게), shore 에는 물가의 마른 땅 높이를 적습니다.
static bool conformCoastPass(
    std::vector<float>& heights, int n, double tileSpanM, double texelM, double observerU, double observerV,
    const std::vector<WaterGridRef>& waterGrids,
    std::vector<float>& scratchA, std::vector<float>& scratchB, std::vector<float>& scratchC,
    std::vector<uint8_t>& ocean, std::vector<uint8_t>& sea, std::vector<float>& dist, std::vector<uint8_t>& raised, ShoreDry& shore, DemFlattenStats& stats,
    const CancelToken& cancel = CancelToken::none()) {
  const size_t N2 = (size_t)n * n;
  raised.assign(N2, 0);
  sea.assign(N2, 0);
  dist.clear();
  for (size_t k = 0; k < N2; k++) if (ocean[k] && heights[k] <= 0.25f) sea[k] = 1;   // 지도에 바다가 빠진 칸도 바다로
  if (waterGrids.empty() || waterGrids[0].size < 2) return true;
  if (std::find(ocean.begin(), ocean.end(), (uint8_t)1) == ocean.end()) return true;

  constexpr float DRY_M = 0.3f;        // 이보다 낮은 땅 칸은 바다 높이로 봄
  constexpr float LOW_WATER_M = 1.2f;  // 1 m 눈금 고도 자료가 바다를 +1 m 로 적는 몫
  constexpr double REACH_M = 300.0;    // 그런 바다를 지도의 물을 따라 이어 찾는 거리
  constexpr float MAX_DEPTH_M = 8.0f;
  constexpr float QUAY_M = 3.0f;       // 잠긴 땅을 올리는 한계: 안벽 높이 + 45° 비탈(절벽 밑 터가 벽이 되지 않게)

  // 1) 경계까지의 거리 d(m, 바다 +, 땅 −). 물 덮개 밖은 NaN.
  const WaterGridRef& g = waterGrids[0];
  const double sc = (double)g.size / (2.0 * g.halfM);
  const float dScale = (float)(2.0 * COAST_SDF_HALF_PX / sc / 255.0);
  dist.assign(N2, std::numeric_limits<float>::quiet_NaN());
  if (!parallelFor(n, [&](int j) {
    const double v = (((j + 0.5) / DEM_TILE_SIZE_PX_D - observerV) * tileSpanM + g.halfM) * sc - 0.5;
    const int vi = (int)std::floor(v);
    if (vi < 0 || vi + 1 >= g.size) return;
    const float fv = (float)(v - vi);
    for (int i = 0; i < n; i++) {
      const double u = (((i + 0.5) / DEM_TILE_SIZE_PX_D - observerU) * tileSpanM + g.halfM) * sc - 0.5;
      const int ui = (int)std::floor(u);
      if (ui < 0 || ui + 1 >= g.size) continue;
      const size_t k = (size_t)j * n + i;
      if (!std::isfinite(heights[k])) continue;
      const float fu = (float)(u - ui);
      const uint8_t* p = g.data + (size_t)vi * g.size + ui;
      const float a = p[0] + (p[1] - p[0]) * fu, b = p[g.size] + (p[g.size + 1] - p[g.size]) * fu;
      dist[k] = (a + (b - a) * fv - 127.5f) * dScale;
    }
  }, cancel)) return false;

  // 2) 바다 칸: 외해 띠 안의 지도 물 → 낮은 물을 따라 잇기 → 안벽 비탈이 섞인 칸 몇 개 더.
  std::vector<int32_t> cur, next;
  for (size_t k = 0; k < N2; k++) {
    if (!std::isfinite(dist[k])) continue;      // 물 덮개 밖은 위 표시 그대로
    sea[k] = ocean[k] && dist[k] > 0.0f;
    if (sea[k]) cur.push_back((int32_t)k);
  }
  if (cur.empty()) return true;
  const int lowSteps = (int)std::ceil(REACH_M / texelM), wallSteps = std::max(1, (int)std::llround(45.0 / texelM));
  auto grow = [&](int steps, float maxH) {
    for (int s = 0; s < steps && !cur.empty(); s++) {
      next.clear();
      for (int32_t c : cur) {
        const int cx = c % n, cy = c / n;
        auto push = [&](int32_t m) { if (!sea[m] && dist[m] > 0.0f && heights[m] <= maxH) { sea[m] = 1; next.push_back(m); } };
        if (cx > 0) push(c - 1);
        if (cx + 1 < n) push(c + 1);
        if (cy > 0) push(c - n);
        if (cy + 1 < n) push(c + n);
      }
      cur.swap(next);
    }
  };
  // 좁은 항구 입구는 칸이 안벽과 섞여 높게 읽히므로, 몇 칸 건너 다시 낮은 물을 찾습니다.
  for (const auto& [steps, maxH] : {std::pair<int, float>{lowSteps, LOW_WATER_M}, {wallSteps, 1e9f}, {lowSteps, LOW_WATER_M}, {wallSteps, 1e9f}}) {
    cur.clear();
    for (size_t k = 0; k < N2; k++) if (sea[k] && dist[k] > 0.0f) cur.push_back((int32_t)k);
    grow(steps, maxH);
  }
  if (cancel.isCancelled()) return false;

  // 3) 안벽 높이 Q = 경계에서 반 칸 넘게 들어간 마른 땅의 평균(가까운 창, 없으면 넓은 창).
  const float T = (float)texelM;
  std::vector<float> landW(N2, 0.0f), landH(N2, 0.0f), quay(N2, 0.0f);
  for (size_t k = 0; k < N2; k++) {
    if (dist[k] < -0.5f * T && heights[k] > DRY_M) { landW[k] = 1.0f; landH[k] = heights[k]; }
  }
  for (const double halfM : {30.0, 120.0}) {
    const int r = std::max(1, (int)std::llround(halfM / texelM));
    if (!boxBlurParallel(landW.data(), scratchB.data(), scratchA.data(), n, r, cancel)) return false;
    if (!boxBlurParallel(landH.data(), scratchC.data(), scratchA.data(), n, r, cancel)) return false;
    for (size_t k = 0; k < N2; k++) if (quay[k] <= 0.0f && scratchB[k] > 1e-4f) quay[k] = scratchC[k] / scratchB[k];
  }

  // 들어 올릴 높이는 둘레 마른 땅의 가장 낮은 값 — 절벽 밑의 낮은 터가 절벽 높이로 솟지 않게.
  // 물로 내려가는 비탈 끝(이웃에 낮은 칸이 있는 칸)은 빼고 셉니다.
  constexpr float BIG = 1e9f;
  std::vector<float> base(N2, BIG);
  if (!rankFilterParallel(heights.data(), scratchB.data(), scratchA.data(), n, 1, true, 0, n - 1, 0, n - 1, cancel)) return false;
  for (size_t k = 0; k < N2; k++) landH[k] = landW[k] > 0.0f && scratchB[k] > DRY_M ? heights[k] : BIG;
  for (const double halfM : {30.0, 120.0}) {
    const int r = std::max(1, (int)std::llround(halfM / texelM));
    if (!rankFilterParallel(landH.data(), scratchB.data(), scratchA.data(), n, r, true, 0, n - 1, 0, n - 1, cancel)) return false;
    for (size_t k = 0; k < N2; k++) if (base[k] >= BIG) base[k] = scratchB[k];
  }

  // 4) 잠긴 땅: 바다에 닿고 폭이 좁은(안쪽으로 45 m 이내) 낮은 칸 덩어리만. 넓은 덩어리는 해수면 아래 평지이거나
  //    지도에 바다가 빠진 곳이라 그대로 둡니다.
  {
    auto low = [&](size_t k) { return dist[k] <= 0.0f && heights[k] <= DRY_M; };
    const int maxIn = std::max(2, (int)std::llround(45.0 / texelM));
    std::vector<uint8_t> depth(N2, 0), vis(N2, 0);   // depth = 덩어리 밖까지 칸 수(maxIn + 1 에서 멈춤)
    for (size_t k = 0; k < N2; k++) if (low(k)) depth[k] = (uint8_t)(maxIn + 1);
    for (int s = 1; s <= maxIn; s++) {
      for (int j = 0; j < n; j++) for (int i = 0; i < n; i++) {
        const size_t k = (size_t)j * n + i;
        if (depth[k] <= s) continue;
        if ((i > 0 && depth[k - 1] == s - 1) || (i + 1 < n && depth[k + 1] == s - 1) ||
            (j > 0 && depth[k - n] == s - 1) || (j + 1 < n && depth[k + n] == s - 1)) depth[k] = (uint8_t)s;
      }
    }
    std::vector<int32_t> q;
    for (size_t start = 0; start < N2; start++) {
      if (vis[start] || depth[start] == 0) continue;
      vis[start] = 1;
      q.assign(1, (int32_t)start);
      bool touchesSea = false, wide = false;
      for (size_t hd = 0; hd < q.size(); hd++) {
        const int32_t c = q[hd];
        const int cx = c % n, cy = c / n;
        if (depth[c] > maxIn) wide = true;
        auto push = [&](int32_t m) {
          if (sea[m]) touchesSea = true;
          if (!vis[m] && depth[m] > 0) { vis[m] = 1; q.push_back(m); }
        };
        if (cx > 0) push(c - 1);
        if (cx + 1 < n) push(c + 1);
        if (cy > 0) push(c - n);
        if (cy + 1 < n) push(c + n);
      }
      if (wide || !touchesSea) continue;
      for (int32_t c : q) if (base[c] < BIG) raised[(size_t)c] = 1;
    }
  }

  // 도로 · 건물이 쓸 물가의 마른 땅 높이. 칸마다 계단이 지지 않게 고르고, 바다에서 60 m 까지 옅어집니다.
  {
    constexpr float FULL_M = 25.0f, NONE_M = 60.0f;
    std::vector<float> far(N2, BIG);
    for (size_t k = 0; k < N2; k++) if (sea[k]) far[k] = 0.0f;
    const float D = 1.41421356f * T;
    for (int pass = 0; pass < 2; pass++) for (int q = 0; q < n * n; q++) {
      const int c = pass ? n * n - 1 - q : q, i = c % n, j = c / n, e = pass ? 1 : -1;
      const bool x = i + e >= 0 && i + e < n, xb = i - e >= 0 && i - e < n, y = j + e >= 0 && j + e < n;
      if (x) far[c] = std::min(far[c], far[c + e] + T);
      if (y) far[c] = std::min(far[c], far[c + e * n] + T);
      if (x && y) far[c] = std::min(far[c], far[c + e * n + e] + D);
      if (xb && y) far[c] = std::min(far[c], far[c + e * n - e] + D);
    }
    for (size_t k = 0; k < N2; k++) { landW[k] = base[k] < BIG ? 1.0f : 0.0f; landH[k] = base[k] < BIG ? std::min(base[k], QUAY_M) : 0.0f; }
    const int r = std::max(1, (int)std::llround(30.0 / texelM));
    if (!boxBlurParallel(landW.data(), scratchB.data(), scratchA.data(), n, r, cancel)) return false;
    if (!boxBlurParallel(landH.data(), scratchC.data(), scratchA.data(), n, r, cancel)) return false;
    shore.h.assign(N2, 0.0f);
    shore.w.assign(N2, 0.0f);
    for (size_t k = 0; k < N2; k++) {
      if (scratchB[k] <= 1e-4f || far[k] >= NONE_M) continue;
      shore.h[k] = scratchC[k] / scratchB[k];
      shore.w[k] = std::min(1.0f, (NONE_M - far[k]) / (NONE_M - FULL_M));
    }
  }

  // 5) 경계 양쪽 칸을 h = −s·d 에 맞춥니다(s = Q / 0.35 칸 — 안벽은 가파르게, 낮은 모래밭은 완만하게).
  auto put = [&](size_t k, float v) {
    const float d = heights[k] - v;
    if (d == 0.0f) return;
    heights[k] = v;
    stats.touched++;
    if (d > stats.maxDropM) stats.maxDropM = d;
    if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
  };
  auto slope = [&](size_t k) { return std::max(quay[k], DRY_M) / (0.35f * T); };
  for (int j = 0; j < n; j++) {
    for (int i = 0; i < n; i++) {
      const size_t k = (size_t)j * n + i;
      const float d = dist[k];
      if (!std::isfinite(d) || sea[k]) continue;
      if (raised[k]) { put(k, std::max(0.05f, std::min(std::min(base[k], QUAY_M - d), slope(k) * -d))); continue; }
      if (d > 0.0f || d < -0.35f * T || heights[k] <= 0.0f) continue;
      const bool bySea = (i > 0 && sea[k - 1]) || (i + 1 < n && sea[k + 1]) || (j > 0 && sea[k - n]) || (j + 1 < n && sea[k + n]);
      const float lip = std::max(0.05f, slope(k) * -d);
      if (bySea && heights[k] > lip) put(k, lip);
    }
  }
  // 바다 칸: 물가의 비탈(s)을 바다 쪽으로 이어 내립니다. 맞닿은 땅 칸과는 높이 비 = 거리 비라 그 사이 0 m 가 경계선에 놓이고,
  // 수심 자료가 없어 0 m 로 평평한 바다도 같은 비탈로 깊어집니다(0 m 로 두면 물가마다 얕은 모래톱 · 포말이 생김).
  std::vector<float> away(N2, BIG), grade(N2, 0.0f);
  for (int j = 0; j < n; j++) {
    for (int i = 0; i < n; i++) {
      const size_t k = (size_t)j * n + i;
      if (!sea[k] || !std::isfinite(dist[k])) continue;
      float s = BIG;
      for (int b = std::max(0, j - 1); b <= std::min(n - 1, j + 1); b++) {
        for (int a = std::max(0, i - 1); a <= std::min(n - 1, i + 1); a++) {
          const size_t m = (size_t)b * n + a;
          if (!sea[m] && dist[m] < 0.0f && heights[m] > 0.0f) s = std::min(s, heights[m] / std::max(0.5f, -dist[m]));
        }
      }
      if (s < BIG) { away[k] = dist[k]; grade[k] = s; put(k, -std::min(MAX_DEPTH_M, std::max(0.05f, s * dist[k]))); }
    }
  }
  const std::vector<float> edge(away);
  auto relax = [&](size_t k, size_t m, float step) {
    if (edge[k] >= BIG && away[m] + step < away[k]) { away[k] = away[m] + step; grade[k] = grade[m]; }
  };
  const float D = 1.41421356f * T;
  for (int pass = 0; pass < 2; pass++) {
    for (int q = 0; q < n * n; q++) {
      const int c = pass ? n * n - 1 - q : q, i = c % n, j = c / n, e = pass ? 1 : -1;
      const size_t k = (size_t)c;
      if (!sea[k] || !std::isfinite(dist[k])) continue;
      const bool x = i + e >= 0 && i + e < n, xb = i - e >= 0 && i - e < n, y = j + e >= 0 && j + e < n;
      if (x) relax(k, k + e, T);
      if (y) relax(k, k + e * n, T);
      if (x && y) relax(k, k + e * n + e, D);
      if (xb && y) relax(k, k + e * n - e, D);
    }
  }
  for (size_t k = 0; k < N2; k++) {
    if (!sea[k] || !std::isfinite(dist[k]) || edge[k] < BIG) continue;
    const float bed = away[k] < BIG ? -std::min(MAX_DEPTH_M, std::max(0.05f, grade[k] * away[k])) : -MAX_DEPTH_M;
    if (heights[k] > bed) put(k, bed);
  }
  for (size_t k = 0; k < N2; k++) if (sea[k]) ocean[k] = 1;
  return true;
}

// 도로 · 건물 바닥이 물가 땅을 올린 뒤, 맞닿은 바다 칸을 그만큼 깊게 해 0 m 자리를 지도의 경계선에 되돌립니다.
// (그대로 두면 물가가 바다 쪽으로 10 m 안팎 밀리고, 지도로는 물인 그 평평한 땅이 물빛으로 칠해져 건물 · 도로 밑까지 물이 찬 듯 보임)
static void seatShoreline(std::vector<float>& heights, const std::vector<uint8_t>& sea, const std::vector<float>& dist, const std::vector<uint8_t>& marine, int n, DemFlattenStats& stats) {
  if (dist.empty()) return;
  constexpr float MAX_DEPTH_M = 8.0f;
  for (int j = 0; j < n; j++) for (int i = 0; i < n; i++) {
    const size_t k = (size_t)j * n + i;
    if (!sea[k] || !(dist[k] > 0.0f) || marine[k] < 255) continue;   // 강어귀의 얕은 바닥은 그대로
    float up = 0.0f, in = 0.0f;                                      // 둘레 땅 칸의 높이 · 경계까지 거리의 합(비 = 비탈)
    for (int b = std::max(0, j - 1); b <= std::min(n - 1, j + 1); b++) for (int a = std::max(0, i - 1); a <= std::min(n - 1, i + 1); a++) {
      const size_t m = (size_t)b * n + a;
      if (!sea[m] && dist[m] < 0.0f && heights[m] > 0.0f) { up += heights[m]; in -= dist[m]; }
    }
    const float bed = -std::min(MAX_DEPTH_M, up / std::max(0.5f, in) * dist[k]), d = heights[k] - bed;
    if (!(d > 0.02f)) continue;
    heights[k] = bed;
    stats.touched++;
    if (d > stats.maxDropM) stats.maxDropM = d;
  }
}

// 바다 칸의 맑기(0 = 강물, 255 = 바닷물). 강 · 개천이 바다 칸과 맞닿는 자리에서 0 으로 시작해 바다로 나갈수록 맑아집니다.
// 섞이는 거리는 물길 폭에 비례하고(분류가 흩어지는 거리 ≈ 폭의 몇 배), 둘레에 물이 적은 좁은 물길 안에서는 거의 섞이지 않습니다.
// 높이도 같이 잇습니다: 강 수면은 어귀로 오며 0 m 로 내려오고, 바다 바닥은 어귀에서부터 깊어집니다(한 줄로 계단이 지면 그 자리에 땅 띠가 드러남).
static bool joinRiversToSea(
    std::vector<float>& heights, const std::vector<uint8_t>& sea, const std::vector<float>& dist, int n, double texelM,
    std::vector<float>& scratchA, std::vector<float>& scratchB, std::vector<float>& scratchC,
    std::vector<uint8_t>& marine, DemFlattenStats& stats, const CancelToken& cancel) {
  if (dist.empty()) return true;
  constexpr double OPEN_M = 200.0;                         // 트인 정도를 재는 창의 반폭
  constexpr float MIX_WIDTHS = 5.0f, MIX_MIN_M = 60.0f, MIX_MAX_M = 800.0f;
  constexpr float SHUT_RATE = 0.1f;                        // 좁은 물길 안에서 섞이는 빠르기(트인 바다 = 1)
  constexpr float RIVER_FALL = 0.015f, RIVER_JOIN_M = 300.0f;   // 강 수면을 0 m 까지 내리는 기울기 · 가장 먼 거리
  constexpr float BED_FALL = 0.02f, BED_JOIN_M = 400.0f;       // 바다 바닥이 깊어지는 기울기 · 거리
  constexpr float EDGE_FALL = 0.05f;                           // 물가 칸은 더 빨리 해안선 비탈로 돌아감(셰이더가 땅 비탈로 보는 6% 아래)
  const size_t N2 = (size_t)n * n;
  const float T = (float)texelM;
  std::vector<uint8_t> mouth(N2, 0);                       // 강물과 맞닿은 바다 칸(1 = 아직 안 묶음)
  std::vector<int32_t> ends;
  for (int j = 0; j < n; j++) for (int i = 0; i < n; i++) {
    const size_t k = (size_t)j * n + i;
    if (!sea[k]) continue;
    auto fresh = [&](size_t m) { return !sea[m] && dist[m] > 0.0f; };      // 물 덮개 밖(NaN)은 아님
    if ((i > 0 && fresh(k - 1)) || (i + 1 < n && fresh(k + 1)) || (j > 0 && fresh(k - n)) || (j + 1 < n && fresh(k + n))) {
      mouth[k] = 1;
      ends.push_back((int32_t)k);
    }
  }
  if (ends.empty()) return true;
  for (size_t k = 0; k < N2; k++) scratchB[k] = sea[k] ? 1.0f : 0.0f;
  if (!boxBlurParallel(scratchB.data(), scratchC.data(), scratchA.data(), n, std::max(1, (int)std::llround(OPEN_M / texelM)), cancel)) return false;

  using Node = std::pair<float, int32_t>;                  // (섞인 몫 0..1, 칸)
  std::priority_queue<Node, std::vector<Node>, std::greater<Node>> pq;
  std::vector<float> mixed(N2, 1.0f), reach(N2, MIX_MIN_M);
  std::vector<int32_t> q;
  for (int32_t start : ends) {
    if (mouth[start] != 1) continue;
    mouth[start] = 2;
    q.assign(1, start);
    for (size_t hd = 0; hd < q.size(); hd++) {
      const int cx = q[hd] % n, cy = q[hd] / n;
      for (int b = std::max(0, cy - 1); b <= std::min(n - 1, cy + 1); b++) for (int a = std::max(0, cx - 1); a <= std::min(n - 1, cx + 1); a++) {
        const int32_t m = b * n + a;
        if (mouth[m] == 1) { mouth[m] = 2; q.push_back(m); }
      }
    }
    const float len = std::min(MIX_MAX_M, std::max(MIX_MIN_M, MIX_WIDTHS * T * (float)q.size()));
    for (int32_t c : q) { mixed[c] = 0.0f; reach[c] = len; pq.emplace(0.0f, c); }
  }
  while (!pq.empty()) {
    const auto [v, c] = pq.top();
    pq.pop();
    if (v > mixed[c]) continue;
    const int cx = c % n, cy = c / n;
    for (int b = std::max(0, cy - 1); b <= std::min(n - 1, cy + 1); b++) for (int a = std::max(0, cx - 1); a <= std::min(n - 1, cx + 1); a++) {
      const int32_t m = b * n + a;
      if (m == c || !sea[m]) continue;
      const float o = std::min(1.0f, std::max(0.0f, (scratchC[m] - 0.35f) / 0.4f));
      const float rate = SHUT_RATE + (1.0f - SHUT_RATE) * o * o * (3.0f - 2.0f * o);
      const float w = v + (a != cx && b != cy ? 1.41421356f : 1.0f) * T * rate / reach[c];
      if (w < mixed[m]) { mixed[m] = w; reach[m] = reach[c]; pq.emplace(w, m); }
    }
  }
  for (size_t k = 0; k < N2; k++) if (sea[k]) marine[k] = (uint8_t)std::lround(255.0f * mixed[k] * mixed[k] * (3.0f - 2.0f * mixed[k]));

  // 어귀에서 물을 따라간 거리(m)마다 높이를 고칩니다. inSea = 바다 쪽, 아니면 강 쪽.
  auto walk = [&](bool inSea, float reachM, auto&& apply) {
    std::vector<float> geo(N2, std::numeric_limits<float>::infinity());
    for (int32_t c : ends) { geo[c] = 0.0f; pq.emplace(0.0f, c); }
    while (!pq.empty()) {
      const auto [v, c] = pq.top();
      pq.pop();
      if (v > geo[c]) continue;
      if (inSea == (sea[c] != 0)) apply((size_t)c, v);
      const int cx = c % n, cy = c / n;
      for (int b = std::max(0, cy - 1); b <= std::min(n - 1, cy + 1); b++) for (int a = std::max(0, cx - 1); a <= std::min(n - 1, cx + 1); a++) {
        const int32_t m = b * n + a;
        if (m == c || !(dist[m] > 0.0f) || inSea != (sea[m] != 0)) continue;
        const float w = v + (a != cx && b != cy ? 1.41421356f : 1.0f) * T;
        if (w <= reachM && w < geo[m]) { geo[m] = w; pq.emplace(w, m); }
      }
    }
  };
  auto put = [&](size_t k, float v) {
    const float d = heights[k] - v;
    if (d == 0.0f) return;
    heights[k] = v;
    stats.touched++;
    if (d > stats.maxDropM) stats.maxDropM = d;
    if (-d > stats.maxRaiseM) stats.maxRaiseM = -d;
  };
  walk(false, RIVER_JOIN_M, [&](size_t k, float g) {
    if (!(heights[k] > 0.05f)) return;
    const float t = std::min(1.0f, g / std::min(RIVER_JOIN_M, std::max(2.0f * T, heights[k] / RIVER_FALL)));
    put(k, std::max(0.05f, heights[k] * t * t * (3.0f - 2.0f * t)));
  });
  walk(true, BED_JOIN_M, [&](size_t k, float g) {
    put(k, std::max(heights[k], -(0.05f + (dist[k] > T ? BED_FALL : EDGE_FALL) * g)));
  });
  return true;
}

} // namespace bake
