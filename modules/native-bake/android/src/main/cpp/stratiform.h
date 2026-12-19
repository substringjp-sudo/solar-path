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

// JS Math.round: .5 는 위로. 양수 모듈로 helper.
inline double jsRound(double x) { return std::floor(x + 0.5); }
inline double posMod(double a, double b) { double m = std::fmod(a, b); return m < 0 ? m + b : m; }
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
// 완료하면 true, 세대 변경으로 조기 취소되면 false.
inline bool stratiformRaw(
    int S, double tileKm, double seed, double su, double sv, double shearDzKm, double flowN,
    double wu, double wv, float* out, const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return false;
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
    if (cancel.isCancelled()) return false;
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
  return parallelFor(S, [&](int y) {
    if (cancel.isCancelled()) return;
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
  }, cancel);
}

// 권운(ci) 원시장 — cloudGenus.ts 의 cirrusField 를 그대로 이식.
// 완료하면 true, 세대 변경으로 조기 취소되면 false.
inline bool cirrusRaw(
    int S, double tileKm, double seed, double su, double sv,
    double shearDzKm, double flowN, double wu, double wv,
    double fbDeg, double veilIn, float* out, const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return false;
  double dzKm = std::max(0.3, shearDzKm);
  double dU = std::hypot(su, sv) / 3.6;
  double wSpd = std::hypot(wu, wv) / 3.6;
  double windDeg = wSpd > 0.5 ? posMod((std::atan2(wu, wv) * 180.0) / M_PI + 360.0, 360.0) : fbDeg;
  double shearDeg = dU > 1 ? posMod((std::atan2(su, sv) * 180.0) / M_PI + 360.0, 360.0) : windDeg;
  double N = std::min(0.03, std::max(0.003, flowN));
  double sh = dU / (dzKm * 1000.0);
  double Ri = (N * N) / std::max(sh * sh, 1e-10);
  double veil = std::min(1.0, std::max(0.0, veilIn));
  double jetDrive = std::max(dU, wSpd * 0.45);
  double shearFib = std::min(1.0, std::max(0.35, (jetDrive - 1.5) / 9.0));

  int sa, sb; intDir(shearDeg, sa, sb);
  double sL = std::hypot((double)sa, (double)sb);
  int ta, tb; intDir(windDeg, ta, tb);
  double tL = std::hypot((double)ta, (double)tb);
  double dirNorm = 1.0 / std::max(1.0, sL * 0.65);

  Fbm2Data macroWarpU = makeFbm2Data(2, 2, 2, seed + 11, 101), macroWarpV = makeFbm2Data(2, 2, 2, seed + 13, 101);
  Fbm2Data swirlU = makeFbm2Data(3, 2, 2, seed + 19, 101), swirlV = makeFbm2Data(3, 2, 2, seed + 23, 101);
  double waMacro = (0.068 - 0.020 * veil) * dirNorm;
  double waSwirl = (0.014 - 0.005 * veil) * dirNorm;

  SpectralNoise moist(std::max(1.0, tileKm / 28.0), 1, false, 0, seed + 1);
  const int WG = 64, WM = 63;
  std::vector<float> warpDu((size_t)WG * WG), warpDv((size_t)WG * WG), moistG((size_t)WG * WG);
  for (int gy = 0; gy < WG; gy++) {
    if (cancel.isCancelled()) return false;
    double v0 = (double)gy / WG;
    for (int gx = 0; gx < WG; gx++) {
      double u0 = (double)gx / WG; int p = gy * WG + gx;
      warpDu[p] = (float)((evalFbm2(macroWarpU, u0, v0) - 0.5) * waMacro + (evalFbm2(swirlU, u0, v0) - 0.5) * waSwirl);
      warpDv[p] = (float)((evalFbm2(macroWarpV, u0, v0) - 0.5) * waMacro + (evalFbm2(swirlV, u0, v0) - 0.5) * waSwirl);
      moistG[p] = (float)moist.eval(u0, v0);
    }
  }

  Fbm2Data cellEnv = makeFbm2Data(2, 2, 3, seed + 29, 101);
  Fbm2Data microMottle = makeFbm2Data(4, 3, 2, seed + 31, 101);
  Fbm2Data streakD = makeFbm2Data((int)std::max(1.0, jsRound(tileKm / (22.0 * sL))), (int)std::max(2.0, jsRound(tileKm / (3.4 * sL))), 3, seed + 3, 131);
  Fbm2Data tuftD = makeFbm2Data((int)std::max(1.0, jsRound(tileKm / (24.0 * tL))), (int)std::max(2.0, jsRound(tileKm / (3.8 * tL))), 3, seed + 7, 131);
  Fbm2Data wispD = makeFbm2Data((int)std::max(1.0, jsRound(tileKm / (18.0 * sL))), (int)std::max(3.0, jsRound(tileKm / (2.0 * sL))), 2, seed + 17, 131);
  Fbm2Data ribD = makeFbm2Data((int)std::max(2.0, jsRound(tileKm / (9.0 * sL))), (int)std::max(2.0, jsRound(tileKm / (9.0 * sL))), 2, seed + 27, 131);
  int b1a, b1b; intDir(posMod(shearDeg + 14.0, 360.0), b1a, b1b);
  double b1L = std::hypot((double)b1a, (double)b1b);
  Fbm2Data branchPosD = makeFbm2Data((int)std::max(1.0, jsRound(tileKm / (16.0 * b1L))), (int)std::max(3.0, jsRound(tileKm / (2.3 * b1L))), 2, seed + 37, 131);
  int b2a, b2b; intDir(posMod(windDeg + 346.0, 360.0), b2a, b2b);
  double b2L = std::hypot((double)b2a, (double)b2b);
  Fbm2Data branchNegD = makeFbm2Data((int)std::max(1.0, jsRound(tileKm / (16.0 * b2L))), (int)std::max(3.0, jsRound(tileKm / (2.3 * b2L))), 2, seed + 43, 131);

  auto peak = [](double val, double lo, double hi, double p) {
    return std::pow(smoothstep(lo, hi, val), p);
  };

  double lamKm = std::min(16.0, std::max(4.5, (2.0 * M_PI * std::max(dU, 3.0)) / N / 1000.0));
  double kk = std::max(1.0, jsRound(tileKm / lamKm / sL));
  double wA = 0.04 * (1.0 - 0.5 * veil) * smoothstep(3.0, 0.5, Ri);
  double ph = Rng(seed + 5).next() * 6.2832;
  bool needSheet = veil > 1e-4;
  bool needFilament = veil < 0.9999 || shearFib > 0.15;

  return parallelFor(S, [&](int y) {
    if (cancel.isCancelled()) return;
    for (int x = 0; x < S; x++) {
      double u0 = (x + 0.5) / S, v0 = (y + 0.5) / S;
      double u = u0 + bilinearPow2(warpDu, WG, WM, u0, v0);
      double v = v0 + bilinearPow2(warpDv, WG, WM, u0, v0);

      double m = bilinearPow2(moistG, WG, WM, u0, v0);
      double ce = evalFbm2(cellEnv, u, v);
      double cellMask = smoothstep(0.14, 0.72, ce);
      double splay = (ce - 0.5) * 0.045 + (m - 0.5) * 0.025;

      double mm = 0, brush = 0, streamer = 0;
      if (needSheet || (needFilament && cellMask > 0)) {
        double suu = sa * u + sb * v, svv = -sb * u + sa * v + splay;
        double tu = ta * u + tb * v, tv = -tb * u + ta * v - splay * 0.85;
        mm = evalFbm2(microMottle, u, v);
        double stVal = evalFbm2(streakD, suu, svv);
        double tfVal = evalFbm2(tuftD, tu, tv);
        brush = 0.52 * tfVal + 0.48 * stVal;
        double pStreak = peak(stVal, 0.22, 0.86, 1.18);
        double pTuft = peak(tfVal, 0.22, 0.86, 1.18);
        streamer = 0.56 * pStreak + 0.44 * pTuft;
      }

      double filament = 0;
      if (needFilament) {
        if (cellMask > 0) {
          double patchyMix = 0.26 * ce + 0.14 * mm + 0.60 * (0.50 * brush + 0.50 * streamer);
          double filCell = patchyMix;
          if (shearFib > 1e-4) {
            double suBase = sa * u + sb * v, svBase = -sb * u + sa * v + splay * 0.75;
            double tailFrac = std::pow(std::max(0.0, 1.0 - ce), 1.6);
            double ribMod = evalFbm2(ribD, suBase, svBase) - 0.5;
            double suHook = suBase - 0.045 * shearFib * tailFrac;
            double svHook = svBase + (0.055 * tailFrac + 0.024 * ribMod) * shearFib;
            double b1u = b1a * u + b1b * v, b1v = -b1b * u + b1a * v + splay * 0.65 + 0.040 * shearFib * tailFrac;
            double b2u = b2a * u + b2b * v, b2v = -b2b * u + b2a * v - splay * 0.65 - 0.036 * shearFib * tailFrac;
            double pMain = peak(evalFbm2(wispD, suHook, svHook), 0.22, 0.86, 1.22);
            double pPos = peak(evalFbm2(branchPosD, b1u, b1v), 0.24, 0.88, 1.25);
            double pNeg = peak(evalFbm2(branchNegD, b2u, b2v), 0.24, 0.88, 1.25);
            double ribEnv = 0.80 + 0.20 * smoothstep(0.25, 0.75, ribMod + 0.5);
            double branchPlume = std::max({pMain, 0.86 * pPos * ribEnv, 0.84 * pNeg * ribEnv});
            double feathery = (0.28 + 0.72 * (0.54 * streamer + 0.46 * brush)) * (0.42 * pMain + 0.40 * branchPlume + 0.18 * (0.5 * pPos + 0.5 * pNeg));
            filCell += (feathery - patchyMix) * shearFib;
          }
          filament = cellMask * filCell + (1.0 - cellMask) * (0.18 * m + 0.10 * streamer);
        } else {
          filament = 0.18 * m + 0.08 * ce;
        }
      }

      double sheet = needSheet ? (0.56 * m + 0.24 * ce + 0.12 * mm + 0.08 * brush) : 0.0;
      double baseMix = filament + (sheet - filament) * veil;
      double featherPatch = smoothstep(0.32, 0.78, ce) * smoothstep(0.28, 0.72, 0.55 * m + 0.45 * brush);
      double coexistBoost = veil * (1.0 - 0.35 * veil) * shearFib * featherPatch * std::max(0.0, filament - sheet * 0.62) * 0.95;
      double w = wA > 0 ? wA * (0.5 + 0.5 * std::cos(6.2831853 * kk * (sa * u + sb * v) + ph)) : 0.0;
      out[(size_t)y * S + x] = (float)(baseMix + coexistBoost + w * (0.35 + 0.65 * m));
    }
  }, cancel);
}

}  // namespace bake
