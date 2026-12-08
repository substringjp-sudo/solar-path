// macro_farsun_bake.h — 거시 운량 격자(Barnes 2-pass) 및 먼 거리 햇빛 가림 지도(FarSunMap) C++ 멀티스레드 구현.
// src/utils/macroField.ts (buildMacroCoverOnly) 및 src/components/VolumetricProbe/farSun.ts 와 수학적으로 동일.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <list>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>
#include "parallel.h"
#include "wave_bake.h"  // float32ToHalf

namespace bake {

// ──────────────────────────────────────────────────────────────────────────
// 1. 거시 운량 격자 (Barnes 2-pass 객관분석 → RGBA8 n*n*4)
// ──────────────────────────────────────────────────────────────────────────
namespace macro_detail {

struct SamplePt {
  double xKm;
  double yKm;
  double cover;
};

struct WeightPatch {
  int x0, x1, y0, y1;
  std::vector<float> weights;
};

struct BarnesPlan {
  std::vector<WeightPatch> patches1;
  std::vector<float> wsum1;
  std::vector<WeightPatch> patches2;
  std::vector<float> wsum2;
};

inline std::vector<double> sampleSpacingKm(const std::vector<SamplePt>& samples) {
  int m = (int)samples.size();
  std::map<int, std::vector<int>> rings;
  for (int i = 0; i < m; i++) {
    int key = (int)std::floor(std::hypot(samples[i].xKm, samples[i].yKm) + 0.5);
    rings[key].push_back(i);
  }
  std::vector<int> radii;
  radii.reserve(rings.size());
  for (const auto& kv : rings) radii.push_back(kv.first);

  std::vector<double> out(m, 2.5);
  for (size_t j = 0; j < radii.size(); j++) {
    int rk = radii[j];
    const auto& idx = rings[rk];
    double az = rk > 0.5 ? (2.0 * M_PI * rk) / (double)idx.size() : 0.0;
    double prev = j > 0 ? (double)radii[j - 1] : 0.0;
    double next = j + 1 < radii.size() ? (double)radii[j + 1] : (double)rk + ((double)rk - prev);
    double rad = std::max((double)rk - prev, next - (double)rk) * 0.5;
    double s = std::max({ az, rad, 2.5 });
    for (int i : idx) out[i] = s;
  }
  return out;
}

inline void buildWeightPatches(
    const std::vector<SamplePt>& samples, const std::vector<double>& sigma,
    int n, double cellKm,
    std::vector<WeightPatch>& patches, std::vector<float>& wsum) {
  int m = (int)samples.size();
  double half = (n * cellKm) * 0.5;
  patches.resize(m);
  wsum.assign((size_t)n * n, 0.0f);

  // 각 표본의 가우시안 패치는 독립적으로 병렬 계산
  parallelFor(m, [&](int i) {
    const auto& s = samples[i];
    double sg = sigma[i];
    double reach = 3.0 * sg;
    int x0 = std::max(0, (int)std::floor((s.xKm - reach + half) / cellKm));
    int x1 = std::min(n - 1, (int)std::ceil((s.xKm + reach + half) / cellKm));
    int y0 = std::max(0, (int)std::floor((s.yKm - reach + half) / cellKm));
    int y1 = std::min(n - 1, (int)std::ceil((s.yKm + reach + half) / cellKm));
    int wLen = std::max(0, (x1 - x0 + 1) * (y1 - y0 + 1));
    WeightPatch wp{ x0, x1, y0, y1, std::vector<float>(wLen) };
    double inv = -0.5 / (sg * sg);
    int idx = 0;
    for (int y = y0; y <= y1; y++) {
      double dy = (y + 0.5) * cellKm - half - s.yKm;
      for (int x = x0; x <= x1; x++) {
        double dx = (x + 0.5) * cellKm - half - s.xKm;
        wp.weights[idx++] = (float)std::exp((dx * dx + dy * dy) * inv);
      }
    }
    patches[i] = std::move(wp);
  });

  for (int i = 0; i < m; i++) {
    const auto& p = patches[i];
    int idx = 0;
    for (int y = p.y0; y <= p.y1; y++) {
      size_t k = (size_t)y * n + p.x0;
      for (int x = p.x0; x <= p.x1; x++) {
        wsum[k++] += p.weights[idx++];
      }
    }
  }
}

inline std::shared_ptr<BarnesPlan> getOrBuildBarnesPlan(
    const std::vector<SamplePt>& samples, int n, double cellKm,
    double gamma, double sigmaMinKm, double sigmaFactor) {
  static std::mutex mtx;
  static std::list<std::pair<std::string, std::shared_ptr<BarnesPlan>>> items;
  static std::unordered_map<std::string, decltype(items)::iterator> index;
  constexpr size_t MAX_PLANS = 12;

  std::string key;
  key.reserve(64 + samples.size() * 12);
  char hdr[128];
  std::snprintf(hdr, sizeof(hdr), "%d|%.6g|%.6g|%.6g|%.6g|%zu:", n, cellKm, gamma, sigmaMinKm, sigmaFactor, samples.size());
  key.append(hdr);
  for (const auto& s : samples) {
    int rx = (int)std::floor(s.xKm * 10.0 + 0.5);
    int ry = (int)std::floor(s.yKm * 10.0 + 0.5);
    char pt[32];
    std::snprintf(pt, sizeof(pt), "%d,%d;", rx, ry);
    key.append(pt);
  }

  {
    std::lock_guard<std::mutex> lk(mtx);
    auto it = index.find(key);
    if (it != index.end()) {
      items.splice(items.begin(), items, it->second);
      return it->second->second;
    }
  }

  auto plan = std::make_shared<BarnesPlan>();
  auto spacing = sampleSpacingKm(samples);
  int m = (int)samples.size();
  std::vector<double> sigma(m), sig2(m);
  double sqrtGamma = std::sqrt(std::max(0.0, gamma));
  for (int i = 0; i < m; i++) {
    sigma[i] = std::max(sigmaMinKm, sigmaFactor * spacing[i]);
    sig2[i] = std::max(3.0, sigma[i] * sqrtGamma);
  }
  buildWeightPatches(samples, sigma, n, cellKm, plan->patches1, plan->wsum1);
  if (gamma > 0.0) {
    buildWeightPatches(samples, sig2, n, cellKm, plan->patches2, plan->wsum2);
  }

  {
    std::lock_guard<std::mutex> lk(mtx);
    auto it = index.find(key);
    if (it != index.end()) {
      items.splice(items.begin(), items, it->second);
      return it->second->second;
    }
    items.emplace_front(key, plan);
    index[key] = items.begin();
    while (items.size() > MAX_PLANS) {
      index.erase(items.back().first);
      items.pop_back();
    }
  }
  return plan;
}

inline void applyWeightPatches(
    const std::vector<WeightPatch>& patches, const std::vector<double>& values,
    int n, std::vector<float>& out) {
  std::fill(out.begin(), out.end(), 0.0f);
  for (size_t i = 0; i < patches.size(); i++) {
    double v = values[i];
    if (v == 0.0) continue;
    const auto& p = patches[i];
    int idx = 0;
    for (int y = p.y0; y <= p.y1; y++) {
      size_t k = (size_t)y * n + p.x0;
      for (int x = p.x0; x <= p.x1; x++) {
        out[k++] += (float)((double)p.weights[idx++] * v);
      }
    }
  }
}

inline double sampleGridBilinear(const std::vector<float>& F, int n, double cellKm, double xKm, double yKm) {
  double half = (n * cellKm) * 0.5;
  double fx = std::min((double)(n - 1), std::max(0.0, (xKm + half) / cellKm - 0.5));
  double fy = std::min((double)(n - 1), std::max(0.0, (yKm + half) / cellKm - 0.5));
  int x0 = (int)std::floor(fx), y0 = (int)std::floor(fy);
  int x1 = std::min(n - 1, x0 + 1), y1 = std::min(n - 1, y0 + 1);
  double tx = fx - x0, ty = fy - y0;
  double a = F[(size_t)y0 * n + x0], b = F[(size_t)y0 * n + x1];
  double c = F[(size_t)y1 * n + x0], d = F[(size_t)y1 * n + x1];
  return (a + (b - a) * tx) * (1.0 - ty) + (c + (d - c) * tx) * ty;
}

inline void computeBarnesBand(
    const std::vector<SamplePt>& samples, int n, double cellKm,
    double gamma, double sigmaMinKm, double sigmaFactor,
    uint8_t* rgbaOut, int ch) {
  size_t n2 = (size_t)n * n;
  if (samples.empty()) {
    for (size_t k = 0; k < n2; k++) rgbaOut[k * 4 + ch] = 255;
    return;
  }
  auto plan = getOrBuildBarnesPlan(samples, n, cellKm, gamma, sigmaMinKm, sigmaFactor);
  int m = (int)samples.size();
  std::vector<double> vals(m);
  double mean = 0.0;
  for (int i = 0; i < m; i++) {
    vals[i] = std::min(1.0, std::max(0.0, samples[i].cover));
    mean += vals[i];
  }
  mean /= (double)std::max(1, m);

  std::vector<float> grid(n2);
  applyWeightPatches(plan->patches1, vals, n, grid);
  for (size_t k = 0; k < n2; k++) {
    float ws = plan->wsum1[k];
    grid[k] = ws > 1e-6f ? grid[k] / ws : (float)mean;
  }

  if (gamma > 0.0) {
    std::vector<double> resid(m);
    for (int i = 0; i < m; i++) {
      resid[i] = vals[i] - sampleGridBilinear(grid, n, cellKm, samples[i].xKm, samples[i].yKm);
    }
    std::vector<float> g2(n2);
    applyWeightPatches(plan->patches2, resid, n, g2);
    for (size_t k = 0; k < n2; k++) {
      float w2 = plan->wsum2[k];
      if (w2 > 1e-6f) {
        double v = (double)grid[k] + (double)g2[k] / (double)w2;
        grid[k] = (float)std::min(1.0, std::max(0.0, v));
      }
    }
  }

  for (size_t k = 0; k < n2; k++) {
    double v = std::min(1.0, std::max(0.0, (double)grid[k]));
    rgbaOut[k * 4 + ch] = (uint8_t)std::floor(v * 255.0 + 0.5);
  }
}

}  // namespace macro_detail

// ints = [n, nLow, nMid, nHigh]
// scalars = [cellKm, gamma, sigmaMinKm, sigmaFactor]
// samplesArr = [low(x,y,c)*nLow, mid(x,y,c)*nMid, high(x,y,c)*nHigh]
inline void barnesMacroRgba(
    int n, int nLow, int nMid, int nHigh,
    double cellKm, double gamma, double sigmaMinKm, double sigmaFactor,
    const double* samplesArr, uint8_t* rgbaOut) {
  size_t n2 = (size_t)n * n;
  // Alpha 채널 = 255
  for (size_t k = 0; k < n2; k++) rgbaOut[k * 4 + 3] = 255;

  int counts[3] = { nLow, nMid, nHigh };
  std::vector<macro_detail::SamplePt> bandSamples[3];
  const double* p = samplesArr;
  for (int b = 0; b < 3; b++) {
    bandSamples[b].resize(counts[b]);
    for (int i = 0; i < counts[b]; i++, p += 3) {
      bandSamples[b][i] = { p[0], p[1], p[2] };
    }
  }

  // 저·중·상 3개 밴드를 병렬 처리 (각 밴드는 서로 다른 RGBA 채널에 기록)
  parallelFor(3, [&](int b) {
    macro_detail::computeBarnesBand(bandSamples[b], n, cellKm, gamma, sigmaMinKm, sigmaFactor, rgbaOut, b);
  });
}

// ──────────────────────────────────────────────────────────────────────────
// 2. 먼 거리 햇빛 가림 지도 (FarSunMap → half16 RGBA n*n*4 + meanT/centerT)
// ──────────────────────────────────────────────────────────────────────────
struct FarSunMeta {
  double meanT[4] = { 1.0, 1.0, 1.0, 1.0 };
  double centerT[4] = { 1.0, 1.0, 1.0, 1.0 };
};

namespace farsun_detail {

struct FarCoverGridsCpp {
  int gn = 96;
  double gHalf = 570.0;
  double gCell = 11.875;
  std::vector<float> grids[3];  // 0:low, 1:mid, 2:high
};

inline std::shared_ptr<FarCoverGridsCpp> getOrBuildFarCoverGrids(
    int gn, double extentKm, double maxKm,
    const int counts[3], const double obsCover[3], const double* ringPts) {
  static std::mutex mtx;
  static std::list<std::pair<std::string, std::shared_ptr<FarCoverGridsCpp>>> items;
  static std::unordered_map<std::string, decltype(items)::iterator> index;
  constexpr size_t MAX_GRIDS = 8;

  int totalPts = counts[0] + counts[1] + counts[2];
  std::string key;
  key.resize(sizeof(int) * 4 + sizeof(double) * 5 + (size_t)totalPts * 3 * sizeof(double));
  char* dst = &key[0];
  int hdrI[4] = { gn, counts[0], counts[1], counts[2] };
  double hdrD[5] = { extentKm, maxKm, obsCover[0], obsCover[1], obsCover[2] };
  std::memcpy(dst, hdrI, sizeof(hdrI)); dst += sizeof(hdrI);
  std::memcpy(dst, hdrD, sizeof(hdrD)); dst += sizeof(hdrD);
  if (totalPts > 0) std::memcpy(dst, ringPts, (size_t)totalPts * 3 * sizeof(double));

  {
    std::lock_guard<std::mutex> lk(mtx);
    auto it = index.find(key);
    if (it != index.end()) {
      items.splice(items.begin(), items, it->second);
      return it->second->second;
    }
  }

  auto res = std::make_shared<FarCoverGridsCpp>();
  res->gn = gn;
  res->gHalf = extentKm * 0.5 + maxKm;
  res->gCell = (2.0 * res->gHalf) / (double)gn;
  size_t g2 = (size_t)gn * gn;

  struct PtXYC { double x, y, c; };
  std::vector<PtXYC> bandPts[3];
  const double* p = ringPts;
  for (int b = 0; b < 3; b++) {
    bandPts[b].resize(counts[b]);
    for (int i = 0; i < counts[b]; i++, p += 3) {
      double dist = p[0];
      double ang = (p[1] * M_PI) / 180.0;
      double cov = std::min(1.0, std::max(0.0, p[2]));
      bandPts[b][i] = { dist * std::sin(ang), dist * std::cos(ang), cov };
    }
    res->grids[b].resize(g2);
  }

  // 3개 밴드 × gn 행을 통합 병렬 처리
  parallelFor(3 * gn, [&](int rowIdx) {
    int b = rowIdx / gn;
    int j = rowIdx % gn;
    float* g = res->grids[b].data();
    const auto& pts = bandPts[b];
    if (pts.empty()) {
      float fb = (float)obsCover[b];
      for (int i = 0; i < gn; i++) g[(size_t)j * gn + i] = fb;
      return;
    }
    double y = -res->gHalf + (j + 0.5) * res->gCell;
    int np = (int)pts.size();
    for (int i = 0; i < gn; i++) {
      double x = -res->gHalf + (i + 0.5) * res->gCell;
      double sw = 0.0, sc = 0.0;
      for (int pi = 0; pi < np; pi++) {
        double ddx = pts[pi].x - x;
        double ddy = pts[pi].y - y;
        double w = 1.0 / (ddx * ddx + ddy * ddy + 400.0);
        sw += w;
        sc += w * pts[pi].c;
      }
      g[(size_t)j * gn + i] = (float)(sc / sw);
    }
  });

  {
    std::lock_guard<std::mutex> lk(mtx);
    auto it = index.find(key);
    if (it != index.end()) {
      items.splice(items.begin(), items, it->second);
      return it->second->second;
    }
    items.emplace_front(key, res);
    index[key] = items.begin();
    while (items.size() > MAX_GRIDS) {
      index.erase(items.back().first);
      items.pop_back();
    }
  }
  return res;
}

}  // namespace farsun_detail

// ints = [n, gn, nLow, nMid, nHigh]
// scalars = [extentKm, nearKm, maxKm, stepKm, sunAzDeg, sunAltDeg, loL, hiL, loM, hiM, loH, hiH, obsL, obsM, obsH] (15개)
inline FarSunMeta farSunMapBake(
    int n, int gn, const int counts[3], const double* sc, const double* ringPts,
    uint16_t* halfOut) {
  double extentKm = sc[0], nearKm = sc[1], maxKm = sc[2], stepKm = sc[3];
  double sunAzDeg = sc[4], sunAltDeg = sc[5];
  double loL = sc[6], hiL = sc[7], loM = sc[8], hiM = sc[9], loH = sc[10], hiH = sc[11];
  double obsCover[3] = { sc[12], sc[13], sc[14] };

  auto cg = farsun_detail::getOrBuildFarCoverGrids(gn, extentKm, maxKm, counts, obsCover, ringPts);
  double gHalf = cg->gHalf, invGCell = 1.0 / cg->gCell;
  double maxIdx = (double)gn - 1.001;
  const float* gridLow = cg->grids[0].data();
  const float* gridMid = cg->grids[1].data();
  const float* gridHigh = cg->grids[2].data();

  auto sampleGrid = [&](const float* g, double x, double y) -> double {
    double fx = (x + gHalf) * invGCell - 0.5;
    double fy = (y + gHalf) * invGCell - 0.5;
    if (fx < 0.0) fx = 0.0; else if (fx > maxIdx) fx = maxIdx;
    if (fy < 0.0) fy = 0.0; else if (fy > maxIdx) fy = maxIdx;
    int i = (int)fx, j = (int)fy;
    double u = fx - i, v = fy - j;
    size_t row0 = (size_t)j * gn + i;
    size_t row1 = row0 + gn;
    return ((double)g[row0] * (1.0 - u) + (double)g[row0 + 1] * u) * (1.0 - v)
         + ((double)g[row1] * (1.0 - u) + (double)g[row1 + 1] * u) * v;
  };

  constexpr double R = 6371.0;
  double az = (sunAzDeg * M_PI) / 180.0;
  double dx = std::sin(az), dy = std::cos(az);
  double te = std::tan((sunAltDeg * M_PI) / 180.0);
  double hs[4] = { 0.5 * (loL + hiL), 0.5 * (loM + hiM), 0.5 * (loH + hiH), 0.3 };
  double kL = 0.1 * stepKm, kM = 0.075 * stepKm, kH = 0.01 * stepKm;

  struct RayStep { double sx, sy, wL, wM, wH; };
  struct Schedule { std::vector<RayStep> steps; bool blocked = false; };
  Schedule schedules[4];
  double sStart = te < 0.0 ? std::min(nearKm, stepKm) : nearKm;
  double nearScale = te < 0.0 ? 0.5 : 1.0;
  for (int k = 0; k < 4; k++) {
    for (double s = sStart; s <= maxKm; s += stepKm) {
      double z = hs[k] + s * te + (s * s) / (2.0 * R);
      if (z < 0.2) { schedules[k].blocked = true; break; }
      if (z > 12.0) break;
      double wScale = s < nearKm ? nearScale : 1.0;
      double wL = (z >= loL && z <= hiL) ? kL * wScale : 0.0;
      double wM = (z >= loM && z <= hiM) ? kM * wScale : 0.0;
      double wH = (z >= loH && z <= hiH) ? kH * wScale : 0.0;
      if (wL > 0.0 || wM > 0.0 || wH > 0.0) {
        schedules[k].steps.push_back({ s * dx, s * dy, wL, wM, wH });
      }
    }
  }

  double half = extentKm * 0.5;
  double cell = extentKm / (double)n;
  int ci = n / 2;
  std::vector<double> rowSum((size_t)n * 4, 0.0);
  FarSunMeta meta;

  parallelFor(n, [&](int j) {
    double y0 = -half + (j + 0.5) * cell;
    double rs[4] = { 0.0, 0.0, 0.0, 0.0 };
    for (int i = 0; i < n; i++) {
      double x0 = -half + (i + 0.5) * cell;
      size_t baseIdx = ((size_t)j * n + i) * 4;
      for (int k = 0; k < 4; k++) {
        const auto& sch = schedules[k];
        double T;
        if (sch.blocked && sch.steps.empty()) {
          T = 0.0;
        } else {
          double tau = 0.0;
          const auto& steps = sch.steps;
          for (size_t si = 0; si < steps.size() && tau < 12.0; si++) {
            const auto& st = steps[si];
            double x = x0 + st.sx, y = y0 + st.sy;
            if (st.wL > 0.0) tau += st.wL * sampleGrid(gridLow, x, y);
            if (st.wM > 0.0) tau += st.wM * sampleGrid(gridMid, x, y);
            if (st.wH > 0.0) tau += st.wH * sampleGrid(gridHigh, x, y);
          }
          T = (sch.blocked && tau < 12.0) ? 0.0 : std::exp(-tau);
        }
        halfOut[baseIdx + k] = float32ToHalf((float)T);
        rs[k] += T;
        if (i == ci && j == ci) meta.centerT[k] = T;
      }
    }
    for (int k = 0; k < 4; k++) rowSum[(size_t)j * 4 + k] = rs[k];
  });

  double invM = 1.0 / (double)((size_t)n * n);
  for (int k = 0; k < 4; k++) {
    double s = 0.0;
    for (int j = 0; j < n; j++) s += rowSum[(size_t)j * 4 + k];
    meta.meanT[k] = s * invM;
  }
  return meta;
}

}  // namespace bake
