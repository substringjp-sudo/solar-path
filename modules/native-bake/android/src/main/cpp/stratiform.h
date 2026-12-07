// 판구름(층운형) 원시장 — cloudGenus.ts 의 stratiformField(권운 제외)를 그대로 옮긴 것.
// JS 와 바이트가 같아야 하므로: 모든 계산은 double, 곱셈·덧셈 순서를 JS 원문과 같게, FMA 합치기 끔(-ffp-contract=off),
// 격자 값만 float32 로 저장(JS 의 Float32Array 와 같음). 화소는 서로 독립이라 행 단위로 스레드에 나눕니다.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>
#include "parallel.h"

namespace bake {

// JS Math.round: .5 는 위로.
inline double jsRound(double x) { return std::floor(x + 0.5); }
inline double smoothstep(double e0, double e1, double x) {
  double t = std::min(1.0, std::max(0.0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// utils/math.ts mulberry32 — seed 는 JS 의 `seed | 0`(ToInt32).
struct Rng {
  uint32_t s;
  explicit Rng(double seed) { s = (uint32_t)(int64_t)seed; }
  double next() {
    s += 0x6D2B79F5u;
    uint32_t t = (s ^ (s >> 15)) * (1u | s);
    t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
    return (double)(t ^ (t >> 14)) / 4294967296.0;
  }
};

struct Fbm2Data {
  int n = 0;
  std::vector<int> nx, ny;
  std::vector<double> amp;
  std::vector<std::vector<float>> grids;
};

inline Fbm2Data makeFbm2Data(int nx0, int ny0, int oct, double seed, int seedStep) {
  Fbm2Data d; d.n = oct;
  d.nx.resize(oct); d.ny.resize(oct); d.amp.resize(oct); d.grids.resize(oct);
  double w = 0, a0 = 0.5;
  for (int k = 0; k < oct; k++) { w += a0; a0 *= 0.5; }
  double invW = 1 / w;
  a0 = 0.5;
  for (int k = 0; k < oct; k++) {
    int gx = nx0 << k, gy = ny0 << k;
    d.nx[k] = gx; d.ny[k] = gy;
    d.amp[k] = a0 * invW;
    a0 *= 0.5;
    Rng r(seed + (double)k * seedStep);
    d.grids[k].resize((size_t)gx * gy);
    for (size_t i = 0; i < d.grids[k].size(); i++) d.grids[k][i] = (float)r.next();
  }
  return d;
}

inline double evalFbm2(const Fbm2Data& d, double u, double v) {
  u -= std::floor(u); if (u >= 1) u = 0;
  v -= std::floor(v); if (v >= 1) v = 0;
  double s = 0;
  for (int k = 0; k < d.n; k++) {
    int nx = d.nx[k], ny = d.ny[k];
    const float* g = d.grids[k].data();
    double x = u * nx, y = v * ny;
    int i0 = (int)x, j0 = (int)y;
    double fx = x - i0, fy = y - j0;
    double sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    int i1 = i0 + 1 == nx ? 0 : i0 + 1;
    int j1 = j0 + 1 == ny ? 0 : j0 + 1;
    int r0 = j0 * nx, r1 = j1 * nx;
    double a = g[r0 + i0], ab = a + ((double)g[r0 + i1] - a) * sx;
    double c = g[r1 + i0], cd = c + ((double)g[r1 + i1] - c) * sx;
    s += d.amp[k] * (ab + (cd - ab) * sy);
  }
  return s;
}

inline double bilinearPow2(const std::vector<float>& grid, int size, int mask, double u, double v) {
  double x = u * size, y = v * size, x0 = std::floor(x), y0 = std::floor(y);
  double fx = x - x0, fy = y - y0;
  int i0 = (int)x0 & mask, i1 = (i0 + 1) & mask;
  int j0 = (int)y0 & mask, j1 = (j0 + 1) & mask;
  int r0 = j0 * size, r1 = j1 * size;
  double a = grid[r0 + i0], ab = a + ((double)grid[r0 + i1] - a) * fx;
  double c = grid[r1 + i0], cd = c + ((double)grid[r1 + i1] - c) * fx;
  return ab + (cd - ab) * fy;
}

inline void intDir(double deg, int& oa, int& ob) {
  double r = (deg * M_PI) / 180, ex = std::sin(r), ey = std::cos(r);
  int ba = 1, bb = 0; double bestCos = -2, bestLen = 9;
  for (int b = -3; b <= 3; b++) for (int a = -3; a <= 3; a++) {
    if (!a && !b) continue;
    double L = std::hypot((double)a, (double)b), c = (a * ex + b * ey) / L;
    if (c > bestCos + 1e-6 || (std::fabs(c - bestCos) <= 1e-6 && L < bestLen)) { ba = a; bb = b; bestCos = c; bestLen = L; }
  }
  oa = ba; ob = bb;
}

struct AlignedFbm {
  Fbm2Data d; int a = 1, b = 0;
  AlignedFbm(double deg, double lenKm, double widKm, double tileKm, int oct, double seed) {
    intDir(deg, a, b);
    double L = std::hypot((double)a, (double)b);
    d = makeFbm2Data((int)std::max(1.0, jsRound(tileKm / (lenKm * L))), (int)std::max(1.0, jsRound(tileKm / (widKm * L))), oct, seed, 131);
  }
  double eval(double u, double v) const { return evalFbm2(d, a * u + b * v, -b * u + a * v); }
};

struct SpectralNoise {
  std::vector<double> kx, ky, a, ph;
  SpectralNoise(double kPeak, double aniso, bool hasDir, double dirDeg, double seed) {
    Rng r(seed);
    int kmax = (int)std::max(2.0, std::ceil(kPeak * 3));
    double ang = hasDir ? (dirDeg * M_PI) / 180 : 0, ex = std::sin(ang), ey = std::cos(ang);
    double s2 = 0;
    std::vector<double> mkx, mky, ma, mph;
    for (int iky = -kmax; iky <= kmax; iky++) for (int ikx = 0; ikx <= kmax; ikx++) {
      if (ikx == 0 && iky <= 0) continue;
      double px = ikx, py = iky;
      if (hasDir) { double along = px * ex + py * ey; px -= along * ex * (1 - 1 / aniso); py -= along * ey * (1 - 1 / aniso); }
      double k = std::hypot(px, py);
      double q = std::log(std::max(1e-6, k) / kPeak) / 0.5;
      double am = std::exp(-0.5 * std::pow(q, 2));
      if (am < 0.02) continue;
      mkx.push_back(ikx); mky.push_back(iky); ma.push_back(am); mph.push_back(r.next() * 6.2832); s2 += 0.5 * am * am;
    }
    double norm = 0.25 / std::sqrt(std::max(1e-9, s2));
    size_t n = ma.size();
    kx.resize(n); ky.resize(n); a.resize(n); ph.resize(n);
    for (size_t i = 0; i < n; i++) { kx[i] = 6.2831853 * mkx[i]; ky[i] = 6.2831853 * mky[i]; a[i] = ma[i] * norm; ph[i] = mph[i]; }
  }
  double eval(double u, double v) const {
    double s = 0;
    for (size_t i = 0; i < a.size(); i++) s += a[i] * std::cos(kx[i] * u + ky[i] * v + ph[i]);
    return std::min(1.0, std::max(0.0, 0.5 + s));
  }
};

// out: S*S float. su/sv/dzKm/flowN/wu/wv 는 JS 가 `?? 기본값` 까지 풀어 넘김(클램프는 여기서 JS 와 같게).
inline void stratiformRaw(int S, double tileKm, double seed, double su, double sv, double shearDzKm, double flowN, double wu, double wv, float* out) {
  double dzKm = std::max(0.3, shearDzKm);
  double dU = std::hypot(su, sv) / 3.6;
  double N = std::min(0.03, std::max(0.003, flowN));
  double sh = dU / (dzKm * 1000);
  double Ri = (N * N) / std::max(sh * sh, 1e-10);
  double wSpd = std::hypot(wu, wv) / 3.6;
  double dirDeg = dU > 1 ? std::fmod((std::atan2(su, sv) * 180) / M_PI + 360, 360.0) : std::fmod((std::atan2(wu, wv) * 180) / M_PI + 360, 360.0);
  double A = std::min(8.0, std::max(2.0, 2 + dU / 3));
  double jetW = std::min(1.0, std::max(0.0, (std::max(dU, wSpd * 0.45) - 3.5) / 13));
  SpectralNoise moist(std::max(2.0, tileKm / 12), 1, false, 0, seed + 1);
  Fbm2Data macroWarpU = makeFbm2Data(2, 2, 2, seed + 11, 101), macroWarpV = makeFbm2Data(2, 2, 2, seed + 13, 101);
  Fbm2Data swirlU = makeFbm2Data(4, 2, 2, seed + 19, 101), swirlV = makeFbm2Data(4, 2, 2, seed + 23, 101);
  const int WG = 64, WM = 63;
  std::vector<float> warpDu((size_t)WG * WG), warpDv((size_t)WG * WG);
  double waM = 0.14 + 0.05 * jetW, waS = 0.05 * jetW;
  for (int gy = 0; gy < WG; gy++) {
    double v0 = (double)gy / WG;
    for (int gx = 0; gx < WG; gx++) {
      double u0 = (double)gx / WG; int idx = gy * WG + gx;
      warpDu[idx] = (float)((evalFbm2(macroWarpU, u0, v0) - 0.5) * waM + (evalFbm2(swirlU, u0, v0) - 0.5) * waS);
      warpDv[idx] = (float)((evalFbm2(macroWarpV, u0, v0) - 0.5) * waM + (evalFbm2(swirlV, u0, v0) - 0.5) * waS);
    }
  }
  int pn = (int)std::max(3.0, jsRound(tileKm / 6)), fnn = (int)std::max(5.0, jsRound(tileKm / 3.0));
  Fbm2Data patch = makeFbm2Data(pn, pn, 3, seed + 17, 101);
  Fbm2Data fine = makeFbm2Data(fnn, fnn, 2, seed + 29, 101);
  AlignedFbm stria(dirDeg, std::min(24.0, 4.5 * A), 4.2, tileKm, 3, seed + 3);
  AlignedFbm wingFbm(std::fmod(dirDeg + 18, 360.0), std::min(24.0, 3.8 * A), 2.6, tileKm, 2, seed + 37);
  double lamKm = std::min(15.0, std::max(3.5, (2 * M_PI * std::max(dU, 3.0)) / N / 1000));
  int a, b; intDir(dirDeg, a, b);
  double kk = std::max(1.0, jsRound(tileKm / lamKm / std::hypot((double)a, (double)b)));
  double wA = 0.12 * smoothstep(3, 0.5, Ri);
  double ph = Rng(seed + 5).next() * 6.2832;
  parallelFor(S, [&](int y) {
    for (int x = 0; x < S; x++) {
      double u0 = (x + 0.5) / S, v0 = (y + 0.5) / S;
      double u = u0 + bilinearPow2(warpDu, WG, WM, u0, v0);
      double v = v0 + bilinearPow2(warpDv, WG, WM, u0, v0);
      double m = moist.eval(u, v);
      double p = evalFbm2(patch, u, v);
      double fn = evalFbm2(fine, u, v);
      double st = stria.eval(u, v);
      double baseSheet = 0.46 * m + 0.24 * p + 0.16 * fn + 0.14 * st;
      double o = baseSheet;
      if (jetW > 1e-3) {
        double tailShift = std::pow(std::max(0.0, 1 - p), 1.35) * 0.14 * jetW;
        double wg = wingFbm.eval(u - tailShift * 0.6, v + tailShift);
        double wingPeak = std::pow(smoothstep(0.26, 0.80, st), 1.30);
        double streakPeak = std::pow(smoothstep(0.30, 0.82, wg), 1.40);
        double shearedWing = (0.32 + 0.68 * m) * (0.50 * wingPeak + 0.34 * streakPeak + 0.16 * fn);
        o += (shearedWing - baseSheet) * (0.60 * jetW);
      }
      double w = wA > 0 ? wA * (0.5 + 0.5 * std::cos(6.2831853 * kk * (a * u + b * v) + ph)) : 0;
      out[(size_t)y * S + x] = (float)(o + w * (0.35 + 0.65 * m));
    }
  });
}

}  // namespace bake
