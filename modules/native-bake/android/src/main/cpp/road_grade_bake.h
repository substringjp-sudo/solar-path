#pragma once
// 도로 자리의 땅을 도로 공사처럼 깎고 메우는 Pass (2026-12-27). 앱(JNI)과 웹(WASM)이 같은 이 코드를 씁니다.
//
// 왜: 고도 자료는 약 15 m 칸의 표면 모델이라 나무 · 고가 · 건물 높이가 섞여, 그 위에 칠한 도로가 봉우리처럼 솟거나 옆으로 기웁니다.
//
//  1. 앞뒤: 중심선을 10 m 마다 점으로 나눠 그물로 잇습니다. 점 높이는 둘레 노면 칸의 가운데쯤 값(솟은 칸은 무시).
//     이웃 점의 높이 차가 `기울기 한계 × 거리` 를 넘는 만큼만 둘이 반씩 나눠 고칩니다 — 한계 안인 도로는 그대로.
//  2. 좌우: 노면 폭 + 고도 칸 한 칸 몫은 평평하게. 겹치거나 고도 칸을 나눠 쓰는 도로끼리는 높이를 맞춥니다.
//  3. 옆 땅: 노면 끝에서 깎기 1:1 · 쌓기 1:1.5 비탈 안으로만 고칩니다.
// 강을 건너는 다리는 재지도 새기지도 않습니다. 다리가 아닌데 물에 걸친 도로와, 다리라도 뭍에서 SHORE_M 안에만 있는 구간(강변 고가 · 개울)은
// 이웃 높이로 이은 둑길이 됩니다 — 물 칸의 땅은 그대로 두고 노면 줄만 그 높이로 지나갑니다(도로 메시가 벽을 세움).
//
// 도로 면: roads 맨 앞에 [0, 깎는 깊이, 거리, 인도 폭](m)이 오면, 푼 높이를 그대로 가진 노면 줄(RoadSolid)도 돌려주고 그 밑의 땅은
// 노면보다 낮춥니다(cutUnderRoads) — 고도 칸을 나눠 쓰는 도로도 저마다 제 높이로 서게. 이 기록을 모르는 옛 코드는 점이 0개인 도로로 보고 건너뜁니다.
//
// roads(float32) = 도로마다 [점 수, 폭(m), 기울기 한계, 플래그] 뒤에 (동, 남) m 쌍.
// 플래그 4 = 점이 (동, 남, 높이): 굽기가 정한 노면 높이라 다시 풀지 않습니다. 8 = 땅만 맞추고 노면 줄은 돌려주지 않음, 16 = 노면보다 높은 땅만 깎음, 32 · 64 = 첫 · 끝 점이 제 높이 상판과 만남. 시험: tools/audit/verify-road-grade.js

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <functional>
#include <limits>
#include <queue>
#include <utility>
#include <vector>
#include "parallel.h"
#include "terrain_ops.h"

namespace bake {
namespace road_detail {

constexpr double STEP_M = 10.0;
constexpr double OBS_HALF_M = 60.0;    // 점 높이를 잴 때 보는 둘레 노면 반폭
constexpr double OBS_Q = 0.4;          // 표면 모델은 위로만 틀리므로 가운데보다 조금 낮게
constexpr double CROSS_GRADE = 0.02;   // 겹치는 노면끼리(배수 경사 수준)
constexpr double NEAR_SLOPE = 0.25;    // 고도 칸을 나눠 쓰는 가까운 도로 사이 땅의 비탈
constexpr double REACH_M = 60.0;       // 비탈이 닿는 가장 먼 거리
constexpr double CUT_SLOPE = 1.0;
constexpr double FILL_SLOPE = 1.0 / 1.5;
constexpr double SHORE_M = 45.0;       // 물 위 구간이 뭍에서 이보다 멀어지면 강을 건너는 다리
constexpr double PIN_GRADE = 0.05;      // 상판과 만나는 끝에서 물가 도로를 올려 가는 기울기
constexpr int SMOOTH_PASSES = 24;      // 꺾임 풀기
constexpr int RELAX_PASSES = 400;
constexpr float RELAX_EPS_M = 0.05f;
constexpr double MIN_VALID_M = -12000.0;   // 이보다 낮으면 자료 없음

struct Net {
  std::vector<int> head, to;
  std::vector<float> rise;   // 그 변에서 허락되는 높이 차(m)
  int n = 0;
};

// 그물 거리로 한계 안에서 z 를 넘지 않는 가장 높은 면(sign +1) / z 보다 낮지 않은 가장 낮은 면(-1).
static std::vector<float> envelope(const Net& net, const std::vector<float>& z, float sign) {
  using Item = std::pair<float, int>;
  std::vector<float> out(net.n, std::numeric_limits<float>::infinity());
  std::priority_queue<Item, std::vector<Item>, std::greater<Item>> heap;
  for (int i = 0; i < net.n; i++) if (std::isfinite(z[i])) { out[i] = sign * z[i]; heap.push({ out[i], i }); }
  while (!heap.empty()) {
    const auto [key, i] = heap.top();
    heap.pop();
    if (key > out[i]) continue;
    for (int e = net.head[i]; e < net.head[i + 1]; e++) {
      const float v = key + net.rise[e];
      if (v < out[net.to[e]]) { out[net.to[e]] = v; heap.push({ v, net.to[e] }); }
    }
  }
  if (sign < 0) for (auto& v : out) v = -v;
  return out;
}

// 두 면 다 한계를 지키므로 가운데도 지킵니다.
static std::vector<float> midEnvelope(const Net& net, const std::vector<float>& z) {
  auto hi = envelope(net, z, 1.0f), lo = envelope(net, z, -1.0f);
  for (int i = 0; i < net.n; i++) hi[i] = 0.5f * (hi[i] + lo[i]);
  return hi;
}

static bool relax(const Net& net, std::vector<float>& z, const CancelToken& cancel) {
  std::vector<uint8_t> dirty(net.n, 1);   // 지난번에 움직인 점만 다시 봅니다
  for (int p = 0; p < RELAX_PASSES; p++) {
    if (cancel.isCancelled()) return false;
    float worst = 0.0f;
    for (int q = 0; q < net.n; q++) {
      const int i = (p & 1) ? net.n - 1 - q : q;
      if (!dirty[i]) continue;
      dirty[i] = 0;
      for (int e = net.head[i]; e < net.head[i + 1]; e++) {
        const int j = net.to[e];
        const float d = z[i] - z[j], over = std::fabs(d) - net.rise[e];
        if (!(over > 0.0f)) continue;
        if (over > worst) worst = over;
        const float m = d > 0.0f ? 0.5f * over : -0.5f * over;
        z[i] -= m; z[j] += m;
        if (over > 0.2f * RELAX_EPS_M) dirty[i] = dirty[j] = 1;
      }
    }
    if (worst < RELAX_EPS_M) break;
  }
  return true;
}

// 노면이 마른 땅 높이까지 올라갈 몫(쌍선형이라 칸 경계에서 계단이 지지 않음).
static float shoreLift(const ShoreDry& s, int n, double x, double y, float z) {
  const int i = std::min(n - 2, std::max(0, (int)std::floor(x - 0.5))), j = std::min(n - 2, std::max(0, (int)std::floor(y - 0.5)));
  const float u = (float)(x - 0.5 - i), v = (float)(y - 0.5 - j);
  const size_t k = (size_t)j * n + i;
  const float a = s.at(k, z), b = s.at(k + 1, z), c = s.at(k + n, z), d = s.at(k + n + 1, z);
  return std::max(0.0f, (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v - z);
}

} // namespace road_detail

// 노면 줄: 점마다 [동, 남, 높이, 반폭(인도까지)] m. 반폭이 음수면 다음 점과 이어지지 않는 끝점.
struct RoadSolid {
  float cutM = 0.0f, reachM = 0.0f, walkM = 0.0f;
  std::vector<float> pts;
  std::vector<float> cuts;   // 땅만 깎는 줄(낮은 상판 밑). 꼴은 pts 와 같음
};

// 노면 밑의 땅을 노면보다 cutM 낮게. 건물 바닥 맞추기 뒤에 부릅니다.
// 노면 위 표본점마다 "그 자리의 땅(쌍선형) <= 노면 - cutM" 을 두고, 어기는 만큼을 섞이는 네 칸에 섞이는 비율대로 나눠 내립니다(어기는 점이 없어질 때까지).
// 칸마다 통째로 내리면 아랫길 때문에 윗길 옆이 꺼지므로 꼭 필요한 만큼만. 이미 낮은 땅은 그대로라 거기서는 도로 옆벽이 옹벽처럼 드러납니다.
static bool cutUnderRoads(std::vector<float>& heights, int n, double texelM, double obsCol, double obsRow, const RoadSolid& solid, const std::vector<uint8_t>& sea, const ShoreDry& shore, DemFlattenStats& stats, const CancelToken& cancel) {
  constexpr double SAMPLE_M = 5.0;
  constexpr int PASSES = 40;
  constexpr float EPS_M = 0.02f;
  struct Sample { uint32_t k; float fx, fy, z; };
  std::vector<Sample> ps;
  ps.reserve((solid.pts.size() + solid.cuts.size()) * 3);
  auto add = [&](double e, double s, double z) {
    const double x = e / texelM + obsCol - 0.5, y = s / texelM + obsRow - 0.5;
    const int i = (int)std::floor(x), j = (int)std::floor(y);
    if (i < 0 || j < 0 || i + 1 >= n || j + 1 >= n) return;
    ps.push_back({ (uint32_t)((size_t)j * n + i), (float)(x - i), (float)(y - j), (float)z - solid.cutM });
  };
  for (const auto* rows : { &solid.pts, &solid.cuts }) for (size_t o = 0; o + 8 <= rows->size(); o += 4) {
    const auto& v = *rows;
    if (v[o + 3] < 0.0f) continue;
    const double w = v[o + 3], ex = v[o + 4] - v[o], ey = v[o + 5] - v[o + 1], l = std::hypot(ex, ey);
    if (l < 1e-3) continue;
    const double ux = ex / l, uy = ey / l;
    const int na = std::max(1, (int)std::ceil(l / SAMPLE_M)), nc = std::max(1, (int)std::ceil(2 * w / SAMPLE_M));
    // 막다른 끝은 노면이 반원만큼 더 나감(roadSurfaceMesh.ts)
    const double head = o == 0 || v[o - 1] < 0.0f ? w : 0.0, tail = v[o + 7] < 0.0f ? w : 0.0;
    for (int a = (int)-std::ceil(head / SAMPLE_M); a <= na + (int)std::ceil(tail / SAMPLE_M); a++) {
      const double d = a < 0 ? std::max(-head, a * SAMPLE_M) : a > na ? l + std::min(tail, (a - na) * SAMPLE_M) : l * a / na;
      const double over = std::max(0.0, std::max(-d, d - l)), half = std::sqrt(std::max(0.0, w * w - over * over));
      const double z = v[o + 2] + (v[o + 6] - v[o + 2]) * std::min(1.0, std::max(0.0, d / l));
      for (int c = 0; c <= nc; c++) { const double q = half * (2.0 * c / nc - 1.0); add(v[o] + ux * d - uy * q, v[o + 1] + uy * d + ux * q, z); }
    }
  }
  std::vector<float> before = heights;
  // 물가 땅은 해수면 밑으로 깎지 않습니다(바다 면이 그 자리를 덮음). 노면 자체가 더 낮은 지하차도는 그 높이까지.
  constexpr float DRY_M = 0.05f;
  std::vector<float> least(heights.size(), -std::numeric_limits<float>::infinity());
  for (size_t k = 0; k < least.size(); k++) if (shore.near(k) && !sea[k] && heights[k] > DRY_M) least[k] = DRY_M;
  for (const auto& q : ps) for (size_t k : { (size_t)q.k, (size_t)q.k + 1, (size_t)q.k + n, (size_t)q.k + n + 1 }) least[k] = std::min(least[k], q.z);
  for (int p = 0; p < PASSES; p++) {
    if (cancel.isCancelled()) return false;
    float worst = 0.0f;
    for (const auto& q : ps) {
      float* h[4] = { &heights[q.k], &heights[q.k + 1], &heights[q.k + n], &heights[q.k + n + 1] };
      const float g[4] = { (1 - q.fx) * (1 - q.fy), q.fx * (1 - q.fy), (1 - q.fx) * q.fy, q.fx * q.fy };
      const float over = *h[0] * g[0] + *h[1] * g[1] + *h[2] * g[2] + *h[3] * g[3] - q.z;
      if (!(over > EPS_M)) continue;
      const float* lo[4] = { &least[q.k], &least[q.k + 1], &least[q.k + n], &least[q.k + n + 1] };
      float gg = 0.0f;
      for (int c = 0; c < 4; c++) if (*h[c] > *lo[c]) gg += g[c] * g[c];
      if (!(gg > 1e-6f)) continue;
      if (over > worst) worst = over;
      const float m = over / gg;
      for (int c = 0; c < 4; c++) if (*h[c] > *lo[c]) *h[c] = std::max(*lo[c], *h[c] - m * g[c]);
    }
    if (worst <= EPS_M) break;
  }
  for (size_t k = 0; k < heights.size(); k++) {
    const float d = before[k] - heights[k];
    if (d <= 0.0f) continue;
    if (before[k] <= road_detail::MIN_VALID_M) { heights[k] = before[k]; continue; }
    stats.touched++;
    if (d > stats.maxDropM) stats.maxDropM = d;
  }
  return true;
}

// heights 를 고치고, 노면으로 고른 칸을 bed 에 1 로 남깁니다(건물 바닥 맞추기가 다시 기울이지 않게).
static bool gradeRoadsPass(
    std::vector<float>& heights, int n, double texelM, double obsCol, double obsRow,
    const float* roads, size_t roadFloats, const std::vector<uint8_t>& waterMask, const ShoreDry& shore,
    std::vector<uint8_t>& bed, DemFlattenStats& stats, const CancelToken& cancel = CancelToken::none(), RoadSolid* solid = nullptr) {
  using namespace road_detail;
  const size_t N2 = (size_t)n * n;
  bed.assign(N2, 0);
  if (!roads || roadFloats < 8 || n < 4) return true;
  if (cancel.isCancelled()) return false;
  const double px = 1.0 / texelM;
  const double pad = 1.05 * texelM;   // 노면 끝을 쌍선형으로 읽을 때 섞이는 칸까지 평평하게
  auto isWater = [&](size_t k) { return !waterMask.empty() && waterMask[k] != 0; };
  auto valid = [&](size_t k) { return heights[k] > MIN_VALID_M; };

  // 1) 중심선을 점으로. 격자 밖에서 끊음.
  std::vector<double> X, Y, HW, G;
  std::vector<int> line, seg;   // seg: 이어진 점 쌍(i, i+1)의 앞 점
  std::vector<uint8_t> bridge, noSidewalk, hidden;
  std::vector<float> givenZ;                     // 정해진 노면 높이(없으면 NaN)
  bool allGiven = true;
  std::vector<double> pins;                      // 제 높이를 가진 상판과 만나는 끝(x, y 칸) — 그 높이를 지킴
  struct Bend { int after; double x, y, s; };   // 점 after 에서 s(m) 간 자리의 꺾임 — 노면 줄이 모퉁이를 가로지르지 않게
  std::vector<Bend> bends;
  std::vector<double> arc;                       // 다음 점까지의 길이
  int lineId = 0;
  for (size_t o = 0; o + 4 <= roadFloats;) {
    const int m = (int)roads[o];
    const double hw = roads[o + 1] * 0.5, g = roads[o + 2];
    const int rFlags = (int)std::llround(roads[o + 3]);
    const uint8_t br = (rFlags & 1) != 0;
    const uint8_t noWalk = (rFlags & 2) != 0, hide = (rFlags & 8) != 0;
    const bool pinA = (rFlags & 32) != 0, pinB = (rFlags & 64) != 0;
    const bool hasZ = (rFlags & 4) != 0;
    const int st = hasZ ? 3 : 2;
    const float* p = roads + o + 4;
    if (m < 0 || o + 4 + (size_t)m * st > roadFloats) break;
    o += 4 + (size_t)m * st;
    if (m < 2) continue;
    if (rFlags & 16) {
      if (solid && hasZ) for (int q = 0; q < m; q++) for (double v : { (double)p[3 * q], (double)p[3 * q + 1], (double)p[3 * q + 2], q + 1 < m ? hw : -hw }) solid->cuts.push_back((float)v);
      continue;
    }
    if (!hasZ) allGiven = false;
    if (pinA) { pins.push_back(p[0] * px + obsCol); pins.push_back(p[1] * px + obsRow); }
    if (pinB) { pins.push_back(p[(m - 1) * st] * px + obsCol); pins.push_back(p[(m - 1) * st + 1] * px + obsRow); }
    int prev = -1;
    double carry = 0.0;
    auto add = [&](double e, double s, double gz) {
      const double x = e * px + obsCol, y = s * px + obsRow;
      if (!(x > 1 && y > 1 && x < n - 1 && y < n - 1)) { prev = -1; lineId++; return; }
      const int i = (int)X.size();
      X.push_back(x); Y.push_back(y); HW.push_back(hw); G.push_back(g); arc.push_back(STEP_M); line.push_back(lineId); bridge.push_back(br); noSidewalk.push_back(noWalk); hidden.push_back(hide); givenZ.push_back(hasZ ? (float)gz : std::numeric_limits<float>::quiet_NaN());
      if (prev >= 0) seg.push_back(prev);
      prev = i;
    };
    auto pz = [&](int q) { return hasZ ? (double)p[st * q + 2] : 0.0; };
    add(p[0], p[1], pz(0));
    for (int q = 1; q < m; q++) {
      const double ax = p[st * (q - 1)], ay = p[st * (q - 1) + 1], az = pz(q - 1), dx = p[st * q] - ax, dy = p[st * q + 1] - ay, dz = pz(q) - az, len = std::hypot(dx, dy);
      if (len >= 1e-3) {
        for (double d = STEP_M - carry; d < len; d += STEP_M) add(ax + dx * d / len, ay + dy * d / len, az + dz * d / len);
        carry = std::fmod(carry + len, STEP_M);
      }
      if (q == m - 1) {
        if (carry <= 0.5) continue;
        if (prev >= 0) arc[prev] = carry;
        add(p[st * q], p[st * q + 1], pz(q));
      } else if (solid && prev >= 0 && carry > 0.5 && carry < STEP_M - 0.5) {
        bends.push_back({ prev, p[st * q], p[st * q + 1], carry });
      }
    }
    lineId++;
  }
  const int N = (int)X.size();
  stats.roadNodes = (uint32_t)N;
  if (N < 2) return true;

  std::vector<uint8_t> wet(N, 0);
  std::vector<float> z;
  // 모든 도로의 높이가 정해져 있으면 재고 푸는 일(1~3)이 필요 없음
  if (allGiven) z = givenZ; else {
  std::vector<uint8_t> road(N2, 0);
  for (int i = 0; i < N; i++) {
    const double r = HW[i] * px + 0.5;
    const int y0 = std::max(0, (int)std::ceil(Y[i] - r - 0.5)), y1 = std::min(n - 1, (int)std::floor(Y[i] + r - 0.5));
    const int x0 = std::max(0, (int)std::ceil(X[i] - r - 0.5)), x1 = std::min(n - 1, (int)std::floor(X[i] + r - 0.5));
    for (int y = y0; y <= y1; y++) for (int x = x0; x <= x1; x++) {
      const size_t k = (size_t)y * n + x;
      if (!isWater(k) && valid(k)) road[k] = 1;
    }
  }

  std::vector<uint8_t> open(N, 0);   // 뭍에서 먼 물 위
  std::vector<float> z0(N, std::numeric_limits<float>::quiet_NaN());
  const int rShore = std::max(1, (int)std::llround(SHORE_M * px));
  const int rObs = std::max(1, (int)std::llround(OBS_HALF_M * px));
  if (!parallelFor(N, [&](int i) {
    const int cx = (int)X[i], cy = (int)Y[i];
    const size_t c = (size_t)cy * n + cx;
    if (!valid(c)) { wet[i] = 1; return; }
    if (bridge[i] && (isWater(c) || heights[c] <= 0.0f)) {
      wet[i] = 1;
      open[i] = 1;
      for (int y = std::max(0, cy - rShore); y <= std::min(n - 1, cy + rShore) && open[i]; y++) for (int x = std::max(0, cx - rShore); x <= std::min(n - 1, cx + rShore); x++) {
        const size_t k = (size_t)y * n + x;
        if (std::hypot(x - cx, y - cy) <= rShore && valid(k) && !isWater(k) && heights[k] > 0.0f) { open[i] = 0; break; }
      }
      return;
    }
    if (isWater(c)) return;
    // 비탈에서 한쪽만 있는 칸이 값을 끌지 않게, 마주 보는 두 칸이 다 노면일 때만 함께 봅니다.
    float vals[256];
    int nv = 0;
    vals[nv++] = shore.at(c, heights[c]);
    for (int y = 0; y <= rObs; y++) for (int x = (y == 0 ? 1 : -rObs); x <= rObs; x++) {
      const int x1 = cx + x, y1 = cy + y, x2 = cx - x, y2 = cy - y;
      if (x1 < 0 || x2 < 0 || x1 >= n || x2 >= n || y1 >= n || y2 < 0 || nv > 253) continue;
      const size_t a = (size_t)y1 * n + x1, b = (size_t)y2 * n + x2;
      if (road[a] && road[b]) { vals[nv++] = shore.at(a, heights[a]); vals[nv++] = shore.at(b, heights[b]); }
    }
    const int q = (int)((nv - 1) * OBS_Q);
    std::nth_element(vals, vals + q, vals + nv);
    z0[i] = vals[q];
  }, cancel)) return false;

  // 이어진 물 위 구간이 한 번도 뭍에서 멀어지지 않으면 둑길로
  for (int i = 0; i < N;) {
    if (!wet[i] || !valid((size_t)(int)Y[i] * n + (int)X[i])) { i++; continue; }
    int e = i;
    bool far = false;
    for (; e < N && line[e] == line[i] && wet[e]; e++) if (open[e]) far = true;
    if (!far) std::fill(wet.begin() + i, wet.begin() + e, 0);
    i = e;
  }

  // 2) 그물: 이어진 점 + 겹치거나 고도 칸을 나눠 쓰는 노면
  struct Edge { int a, b; float rise; };
  std::vector<Edge> edges;
  edges.reserve((size_t)N * 3);
  for (int a : seg) {
    const double d = std::hypot(X[a] - X[a + 1], Y[a] - Y[a + 1]) * texelM;
    edges.push_back({ a, a + 1, (float)std::max(0.01, d * std::min(G[a], G[a + 1])) });
  }
  double maxHw = 0;
  for (double v : HW) maxHw = std::max(maxHw, v);
  const double cell = (2 * maxHw + 2 * pad) * px;
  const int nc = (int)std::ceil(n / cell) + 1;
  std::vector<std::vector<int>> bucket((size_t)nc * nc);
  for (int i = 0; i < N; i++) bucket[(size_t)(Y[i] / cell) * nc + (size_t)(X[i] / cell)].push_back(i);
  for (int i = 0; i < N; i++) {
    if ((i & 1023) == 0 && cancel.isCancelled()) return false;
    const int bx = (int)(X[i] / cell), by = (int)(Y[i] / cell);
    for (int q = std::max(0, by - 1); q <= std::min(nc - 1, by + 1); q++) for (int p = std::max(0, bx - 1); p <= std::min(nc - 1, bx + 1); p++) {
      for (int j : bucket[(size_t)q * nc + p]) {
        if (j <= i || line[i] == line[j] || wet[i] != wet[j]) continue;
        const double d = std::hypot(X[i] - X[j], Y[i] - Y[j]) * texelM, gap = std::max(0.0, d - HW[i] - HW[j]);
        if (gap > 2 * pad) continue;
        edges.push_back({ i, j, (float)std::max(0.01, (d - gap) * CROSS_GRADE + gap * NEAR_SLOPE) });
      }
    }
  }
  Net net;
  net.n = N;
  net.head.assign((size_t)N + 1, 0);
  for (const auto& e : edges) { net.head[e.a + 1]++; net.head[e.b + 1]++; }
  for (int i = 0; i < N; i++) net.head[i + 1] += net.head[i];
  net.to.resize(edges.size() * 2);
  net.rise.resize(edges.size() * 2);
  {
    std::vector<int> at(net.head.begin(), net.head.end() - 1);
    for (const auto& e : edges) {
      net.to[at[e.a]] = e.b; net.rise[at[e.a]++] = e.rise;
      net.to[at[e.b]] = e.a; net.rise[at[e.b]++] = e.rise;
    }
  }

  // 3) 못 잰 점은 이웃에서 이어 받고 → 한계 넘는 만큼만 나눠 고침 → 꺾임 풀기 → 한계 한 번 더(마지막 가운데 면이 한계를 보장)
  z = z0;
  if (std::any_of(z0.begin(), z0.end(), [](float v) { return !std::isfinite(v); })) {
    const auto m = midEnvelope(net, z0);
    for (int i = 0; i < N; i++) if (!std::isfinite(z[i])) z[i] = m[i];
  }
  if (!relax(net, z, cancel)) return false;
  std::vector<float> zq(N);
  for (int p = 0; p < SMOOTH_PASSES; p++) {
    for (int i = 0; i < N; i++) {
      double s = 0;
      int c = 0;
      for (int e = net.head[i]; e < net.head[i + 1]; e++) if (std::isfinite(z[net.to[e]])) { s += z[net.to[e]]; c++; }
      zq[i] = c ? (float)(0.5 * z[i] + 0.5 * s / c) : z[i];
    }
    z.swap(zq);
  }
  if (!relax(net, z, cancel)) return false;
  z = midEnvelope(net, z);
  for (int i = 0; i < N; i++) if (std::isfinite(givenZ[i])) { z[i] = givenZ[i]; wet[i] = 0; }
  }
  if (cancel.isCancelled()) return false;

  // 물가에서 너무 낮게 정해진 노면(구운 높이도 물과 섞인 칸을 잰 것)을 마른 땅 높이로. 상판과 만나는 끝에서는 완만하게 0 으로.
  for (int i = 0; i < N; i++) {
    const size_t k = (size_t)(int)Y[i] * n + (int)X[i];
    if (hidden[i] || bridge[i] || wet[i] || !std::isfinite(z[i]) || !shore.near(k)) continue;
    float up = shoreLift(shore, n, X[i], Y[i], z[i]);
    for (size_t q = 0; q < pins.size() && up > 0.0f; q += 2) up = std::min(up, (float)(std::hypot(X[i] - pins[q], Y[i] - pins[q + 1]) * texelM * PIN_GRADE));
    z[i] += up;
  }

  // 4) 새기기
  std::vector<float> sumW(N2, 0.0f), sumZ(N2, 0.0f);
  std::vector<float> hi(N2, std::numeric_limits<float>::infinity()), lo(N2, -std::numeric_limits<float>::infinity());
  const int bands = std::max(1, bakeCores()), bandH = (n + bands - 1) / bands;
  if (!parallelFor(bands, [&](int band) {
    const int by0 = band * bandH, by1 = std::min(n - 1, by0 + bandH - 1);
    for (int a : seg) {
      const int b = a + 1;
      if ((wet[a] && wet[b]) || !std::isfinite(z[a]) || !std::isfinite(z[b])) continue;
      const double flat = HW[a] + pad, R = (flat + REACH_M) * px;
      const int y0 = std::max(by0, (int)std::ceil(std::min(Y[a], Y[b]) - R - 0.5)), y1 = std::min(by1, (int)std::floor(std::max(Y[a], Y[b]) + R - 0.5));
      if (y0 > y1) continue;
      const int x0 = std::max(0, (int)std::ceil(std::min(X[a], X[b]) - R - 0.5)), x1 = std::min(n - 1, (int)std::floor(std::max(X[a], X[b]) + R - 0.5));
      const double ex = X[b] - X[a], ey = Y[b] - Y[a], l2 = std::max(1e-9, ex * ex + ey * ey);
      for (int y = y0; y <= y1; y++) for (int x = x0; x <= x1; x++) {
        const double rx = x + 0.5 - X[a], ry = y + 0.5 - Y[a];
        const double t = std::min(1.0, std::max(0.0, (rx * ex + ry * ey) / l2));
        const double d = std::hypot(rx - ex * t, ry - ey * t) * texelM;
        if (d > flat + REACH_M) continue;
        const size_t k = (size_t)y * n + x;
        const double v = z[a] + (z[b] - z[a]) * t;
        if (d < flat) {
          const double q = 1.0 - d / flat, w = (q * q + 1e-4) * HW[a] * HW[a];   // 칸을 나눠 쓰면 가깝고 넓은 도로가 먼저
          sumW[k] += (float)w; sumZ[k] += (float)(w * v);
        } else {
          hi[k] = std::min(hi[k], (float)(v + (d - flat) * CUT_SLOPE));
          lo[k] = std::max(lo[k], (float)(v - (d - flat) * FILL_SLOPE));
        }
      }
    }
  }, cancel)) return false;

  for (size_t k = 0; k < N2; k++) {
    if (!valid(k)) continue;
    if (isWater(k) || heights[k] <= 0.0f) continue;   // 물(바다 포함)은 노면·비탈로 끌어올리지 않음
    float v = heights[k];
    if (sumW[k] > 0.0f) { v = sumZ[k] / sumW[k]; bed[k] = 1; }
    else if (lo[k] > hi[k]) v = 0.5f * (lo[k] + hi[k]);
    else v = std::min(hi[k], std::max(lo[k], v));
    const float d = v - heights[k];
    if (std::fabs(d) < 0.02f) continue;
    heights[k] = v;
    stats.touched++;
    if (d > stats.maxRaiseM) stats.maxRaiseM = d;
    if (-d > stats.maxDropM) stats.maxDropM = -d;
  }

  if (solid) {
    std::vector<uint8_t> drawn(N, 0);
    auto near = [&](int i) { return std::hypot(X[i] - obsCol, Y[i] - obsRow) * texelM < solid->reachM; };
    for (int a : seg) drawn[a] = !hidden[a] && !(wet[a] && wet[a + 1]) && std::isfinite(z[a]) && std::isfinite(z[a + 1]) && (near(a) || near(a + 1));
    size_t b = 0;
    for (int i = 0; i < N; i++) {
      while (b < bends.size() && bends[b].after < i) b++;
      if (!drawn[i] && !(i > 0 && drawn[i - 1])) continue;
      const float w = (float)(HW[i] + (noSidewalk[i] ? 0.0 : solid->walkM));
      auto put = [&](double e, double s, double h, float hw) { for (double q : { e, s, h, (double)hw }) solid->pts.push_back((float)q); };
      put((X[i] - obsCol) * texelM, (Y[i] - obsRow) * texelM, z[i], drawn[i] ? w : -w);
      if (drawn[i]) for (; b < bends.size() && bends[b].after == i; b++) put(bends[b].x, bends[b].y, z[i] + (z[i + 1] - z[i]) * std::min(1.0, bends[b].s / arc[i]), w);
    }
  }
  return true;
}

} // namespace bake
