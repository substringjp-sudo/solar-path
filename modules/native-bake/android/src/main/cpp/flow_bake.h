// flow_bake.h — 날씨 굽기 전 단계(흐름 핵 · 흐름 무늬 템플릿 · 흐름 합성 · 분위수 · 순위정규화 · 번짐 · 기본잡음) C++ 이식.
// stratiform.h 와 동일하게 JS 와 0 칸 차이(비트 동일)를 목표로 모든 연산 순서 · double/float 경계 · RNG 호출 순서를 맞춥니다.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <list>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>
#include "stratiform.h"

namespace bake {

constexpr double TWO_PI = 2.0 * M_PI;

inline double gaussNext(Rng& r) {
  double u = std::max(1e-12, r.next());
  double v = r.next();
  return std::sqrt(-2.0 * std::log(u)) * std::cos(TWO_PI * v);
}

// ───── radix-2 복소 FFT (행·열 독립이라 2D 변환은 행별·열별 병렬) ─────
struct FftPlan1D {
  int n = 0;
  std::vector<int> bitRev;
  std::vector<double> wrFwd, wiFwd, wrInv, wiInv;
};

inline const FftPlan1D& getFftPlan(int n) {
  static std::mutex mtx;
  static std::unordered_map<int, FftPlan1D> cache;
  std::lock_guard<std::mutex> lk(mtx);
  auto it = cache.find(n);
  if (it != cache.end()) return it->second;
  FftPlan1D p;
  p.n = n;
  p.bitRev.assign(n, 0);
  for (int i = 1, j = 0; i < n; i++) {
    int bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    p.bitRev[i] = j;
  }
  int stages = (int)jsRound(std::log2((double)n));
  p.wrFwd.assign(stages + 1, 0.0);
  p.wiFwd.assign(stages + 1, 0.0);
  p.wrInv.assign(stages + 1, 0.0);
  p.wiInv.assign(stages + 1, 0.0);
  for (int s = 1, len = 2; len <= n; s++, len <<= 1) {
    double ang = TWO_PI / len;
    p.wrFwd[s] = std::cos(-ang);
    p.wiFwd[s] = std::sin(-ang);
    p.wrInv[s] = std::cos(ang);
    p.wiInv[s] = std::sin(ang);
  }
  return cache.emplace(n, std::move(p)).first->second;
}

inline void fft1WithPlan(const FftPlan1D& plan, double* re, double* im, int off, int stride, int n, bool inverse) {
  const int* bitRev = plan.bitRev.data();
  for (int i = 1; i < n; i++) {
    int j = bitRev[i];
    if (i < j) {
      int a = off + i * stride, b = off + j * stride;
      double t = re[a]; re[a] = re[b]; re[b] = t;
      t = im[a]; im[a] = im[b]; im[b] = t;
    }
  }
  const double* wrArr = (inverse ? plan.wrInv : plan.wrFwd).data();
  const double* wiArr = (inverse ? plan.wiInv : plan.wiFwd).data();
  for (int s = 1, len = 2; len <= n; s++, len <<= 1) {
    double wr = wrArr[s], wi = wiArr[s];
    int half = len >> 1;
    for (int i = 0; i < n; i += len) {
      double cr = 1.0, ci = 0.0;
      for (int j = 0; j < half; j++) {
        int a = off + (i + j) * stride, b = off + (i + j + half) * stride;
        double xr = re[b] * cr - im[b] * ci;
        double xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        double t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
  if (inverse) {
    double invN = 1.0 / n;
    for (int i = 0; i < n; i++) {
      re[off + i * stride] *= invN;
      im[off + i * stride] *= invN;
    }
  }
}

inline bool fft2(double* re, double* im, int n, bool inverse, const CancelToken& cancel = CancelToken::none()) {
  const FftPlan1D& plan = getFftPlan(n);
  if (!parallelFor(n, [&](int y) { fft1WithPlan(plan, re, im, y * n, 1, n, inverse); }, cancel)) return false;
  return parallelFor(n, [&](int x) { fft1WithPlan(plan, re, im, x, n, n, inverse); }, cancel);
}

inline double bilinearPeriodic(const float* F, int n, double u, double v) {
  double x = (u - std::floor(u)) * n - 0.5;
  double y = (v - std::floor(v)) * n - 0.5;
  int x0 = (int)std::floor(x), y0 = (int)std::floor(y);
  double fx = x - x0, fy = y - y0;
  x0 = ((x0 % n) + n) % n;
  y0 = ((y0 % n) + n) % n;
  int x1 = (x0 + 1) % n, y1 = (y0 + 1) % n;
  double a = F[y0 * n + x0], b = F[y0 * n + x1];
  double c = F[y1 * n + x0], d = F[y1 * n + x1];
  double ab = a + (b - a) * fx;
  return ab + (c + (d - c) * fx - ab) * fy;
}

inline void standardize(float* A, int n) {
  double m = 0.0;
  for (int i = 0; i < n; i++) m += (double)A[i];
  m /= n;
  double s = 0.0;
  for (int i = 0; i < n; i++) {
    double d = (double)A[i] - m;
    s += d * d;
  }
  s = std::sqrt(s / n);
  if (s == 0.0) s = 1.0;
  for (int i = 0; i < n; i++) A[i] = (float)(((double)A[i] - m) / s);
}

inline bool poissonInto(const float* zeta, int n, const double* KK, double* re, double* im, float* psi, const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return false;
  int n2 = n * n;
  for (int i = 0; i < n2; i++) { re[i] = zeta[i]; im[i] = 0.0; }
  if (!fft2(re, im, n, false, cancel)) return false;
  for (int i = 0; i < n2; i++) {
    double kk = KK[i];
    if (kk > 0.0) { re[i] /= -kk; im[i] /= -kk; }
    else { re[i] = 0.0; im[i] = 0.0; }
  }
  if (!fft2(re, im, n, true, cancel)) return false;
  for (int i = 0; i < n2; i++) psi[i] = (float)re[i];
  return !cancel.isCancelled();
}

inline bool velocityOf(const float* psi, int n, double dx, float* U, float* V, const CancelToken& cancel = CancelToken::none()) {
  double twoDx = 2.0 * dx;
  return parallelFor(n, [&](int j) {
    int jp = (j + 1) % n, jm = (j + n - 1) % n;
    for (int i = 0; i < n; i++) {
      int ip = (i + 1) % n, im = (i + n - 1) % n;
      U[j * n + i] = (float)(-((double)psi[jp * n + i] - (double)psi[jm * n + i]) / twoDx);
      V[j * n + i] = (float)(((double)psi[j * n + ip] - (double)psi[j * n + im]) / twoDx);
    }
  }, cancel);
}

inline bool distortionRatios(const float* DX, const float* DY, int n, float* out, const CancelToken& cancel = CancelToken::none()) {
  double h = (double)n / 2.0;
  return parallelFor(n, [&](int j) {
    int jp = ((j + 1) % n) * n, jm = ((j + n - 1) % n) * n, jr = j * n;
    for (int i = 0; i < n; i++) {
      int ip = (i + 1) % n, im = (i + n - 1) % n;
      double a = 1.0 - ((double)DX[jr + ip] - (double)DX[jr + im]) * h;
      double b = -((double)DX[jp + i] - (double)DX[jm + i]) * h;
      double c = -((double)DY[jr + ip] - (double)DY[jr + im]) * h;
      double d = 1.0 - ((double)DY[jp + i] - (double)DY[jm + i]) * h;
      double Q = 0.5 * std::sqrt((a + d) * (a + d) + (c - b) * (c - b));
      double R = 0.5 * std::sqrt((a - d) * (a - d) + (c + b) * (c + b));
      out[jr + i] = (float)((Q + R) / std::max(1e-6, std::abs(Q - R)));
    }
  }, cancel);
}

// ───── 정확한 순위 분위수 (quantileHist & quantileSort) ─────
inline double selectRank(const float* f, int len, int rank, int bins) {
  double lo = std::numeric_limits<double>::infinity();
  double hi = -std::numeric_limits<double>::infinity();
  int nanCount = 0;
  for (int i = 0; i < len; i++) {
    double v = f[i];
    if (v != v) { nanCount++; continue; }
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (rank >= len - nanCount) return std::numeric_limits<double>::quiet_NaN();
  if (!(hi > lo)) return lo;
  double scale = (double)bins / (hi - lo);
  std::vector<int32_t> counts(bins, 0);
  for (int i = 0; i < len; i++) {
    double v = f[i];
    if (v != v) continue;
    int b = (int)std::floor((v - lo) * scale);
    if (b >= bins) b = bins - 1;
    counts[b]++;
  }
  int cum = 0, b = 0;
  for (; b < bins - 1; b++) {
    if (cum + counts[b] > rank) break;
    cum += counts[b];
  }
  std::vector<float> sub(counts[b]);
  int k = 0;
  double smin = std::numeric_limits<double>::infinity();
  double smax = -std::numeric_limits<double>::infinity();
  for (int i = 0; i < len; i++) {
    double v = f[i];
    if (v != v) continue;
    int bb = (int)std::floor((v - lo) * scale);
    if (bb >= bins) bb = bins - 1;
    if (bb == b) {
      sub[k++] = (float)v;
      if (v < smin) smin = v;
      if (v > smax) smax = v;
    }
  }
  int r = rank - cum;
  if (!(smax > smin)) return smin;
  if ((int)sub.size() > 4096) return selectRank(sub.data(), (int)sub.size(), r, bins);
  std::sort(sub.begin(), sub.end());
  return (double)sub[r];
}

inline double quantileHist(const float* f, int len, double q, int bins = 4096) {
  if (len == 0) return std::numeric_limits<double>::quiet_NaN();
  int rank = std::min(len - 1, std::max(0, (int)std::floor(q * (len - 1))));
  return selectRank(f, len, rank, std::max(2, bins));
}

inline double quantileSort(const float* f, int len, double q) {
  if (len == 0) return std::numeric_limits<double>::quiet_NaN();
  std::vector<float> s(f, f + len);
  std::sort(s.begin(), s.end(), [](float a, float b) {
    bool na = std::isnan(a), nb = std::isnan(b);
    if (na != nb) return !na;
    return a < b;
  });
  int idx = std::min(len - 1, std::max(0, (int)std::floor(q * (len - 1))));
  return (double)s[idx];
}

// ───── 순위 정규화 ─────
inline bool rankNormalize(const float* f, int len, double th, double gamma, float* out, int bins = 4096, const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return false;
  double lo = std::numeric_limits<double>::infinity();
  double hi = -std::numeric_limits<double>::infinity();
  int n = 0;
  for (int i = 0; i < len; i++) {
    double v = f[i];
    if (v > th) { n++; if (v < lo) lo = v; if (v > hi) hi = v; }
  }
  if (n == 0) { std::fill(out, out + len, 0.0f); return !cancel.isCancelled(); }
  double span = std::max(hi - lo, 1e-12);
  std::vector<int32_t> cnt(bins, 0);
  for (int i = 0; i < len; i++) {
    double v = f[i];
    if (v > th) {
      int b = std::min(bins - 1, (int)std::floor(((v - lo) / span) * bins));
      cnt[b]++;
    }
  }
  std::vector<double> cum(bins + 1, 0.0);
  for (int b = 0; b < bins; b++) cum[b + 1] = cum[b] + cnt[b];
  const int* cntP = cnt.data();
  const double* cumP = cum.data();
  return parallelFor(len >= 4096 ? 64 : 1, [&](int blk) {
    int nBlk = len >= 4096 ? 64 : 1;
    int i0 = (int)((int64_t)blk * len / nBlk);
    int i1 = (int)((int64_t)(blk + 1) * len / nBlk);
    for (int i = i0; i < i1; i++) {
      double v = f[i];
      if (!(v > th)) { out[i] = 0.0f; }
      else {
        double x = ((v - lo) / span) * bins;
        int b = std::min(bins - 1, (int)std::floor(x));
        double fr = x - b;
        double u = (cumP[b] + fr * cntP[b] + 0.5) / n;
        out[i] = (float)std::pow(std::min(1.0, std::max(1e-6, u)), gamma);
      }
    }
  }, cancel);
}

// ───── 번짐(체임퍼 거리 + 잡음) ─────
inline bool growBeyondCapacity(float* f, int S, double cover, const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return false;
  int len = S * S;
  int nz = 0;
  for (int i = 0; i < len; i++) if (f[i] > 0.0f) nz++;
  if (nz == 0 || cover <= ((double)nz / len) * 0.98) return !cancel.isCancelled();
  const float INF = 1e9f;
  std::vector<float> d(len);
  for (int i = 0; i < len; i++) d[i] = f[i] > 0.0f ? 0.0f : INF;
  auto at = [S](int x, int y) -> int { return ((y + S) % S) * S + ((x + S) % S); };
  for (int pass = 0; pass < 2; pass++) {
    for (int y = 0; y < S; y++) {
      if (cancel.isCancelled()) return false;
      for (int x = 0; x < S; x++) {
        int i = y * S + x;
        double v = d[i];
        v = std::min({v, (double)d[at(x - 1, y)] + 3.0, (double)d[at(x, y - 1)] + 3.0,
                      (double)d[at(x - 1, y - 1)] + 4.0, (double)d[at(x + 1, y - 1)] + 4.0});
        d[i] = (float)v;
      }
    }
    for (int y = S - 1; y >= 0; y--) {
      if (cancel.isCancelled()) return false;
      for (int x = S - 1; x >= 0; x--) {
        int i = y * S + x;
        double v = d[i];
        v = std::min({v, (double)d[at(x + 1, y)] + 3.0, (double)d[at(x, y + 1)] + 3.0,
                      (double)d[at(x + 1, y + 1)] + 4.0, (double)d[at(x - 1, y + 1)] + 4.0});
        d[i] = (float)v;
      }
    }
  }
  double unit = 3.0 * S * 0.2;
  Fbm2Data jit = makeFbm2Data(16, 16, 2, 911.0, 101);
  return parallelFor(S, [&](int y) {
    double vy = (y + 0.5) / S;
    for (int x = 0; x < S; x++) {
      int i = y * S + x;
      if (!(f[i] > 0.0f)) {
        f[i] = (float)(-((double)d[i] + 2.9 * evalFbm2(jit, (x + 0.5) / S, vy)) / unit);
      }
    }
  }, cancel);
}

// ───── 흐름 핵 (FlowCore) ─────
struct FlowCoreParamsCpp {
  double seed = 7;
  int n = 64;
  int steps = 20;
  double hours = 0.5;
  double vrms = 2.0;
  double specPow = 2.5;
  double kmax = 8.0;
  int psiEvery = 2;
  double windDeg = 260.0;
  double aniso = 1.0;
  double rollDeg = 0.0;
  double qPow = 2.0;
  double kq = 12.0;
  double qCorr = 0.5;
  int qMode = 0;
  int qN = 128;
  double qH = 0.5;
  double qC1 = 0.1;
  double qA = 0.6;
  double qLog = 0.5;
  double s90 = 0.0;
  double hoursMin = 0.25;
  double hoursMax = 1.2;
  double spectralSigmaKm = 0.0;
};

struct FlowCoreCpp {
  int n = 64;
  int qn = 64;
  std::vector<float> dx, dy, z0n, q0;
  double s90 = 1.0, hoursUsed = 0.0, umax = 0.0, cfl = 0.0;
};

inline bool computeQField(const FlowCoreParamsCpp& p, int mode, int qn, const float* Z0n, int n, float* Q0, double tileKm, const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return false;
  int q2 = qn * qn;
  double H = p.qH;
  double kTop = qn / 2.0;
  double sigmaNorm = (p.spectralSigmaKm / std::max(1.0, tileKm)) * TWO_PI;
  double dampK2 = 0.5 * sigmaNorm * sigmaNorm;
  std::vector<double> re(q2, 0.0), im(q2, 0.0);
  std::vector<float> Zq(q2);
  if (!parallelFor(qn, [&](int j) {
    double v = (j + 0.5) / qn;
    for (int i = 0; i < qn; i++) Zq[j * qn + i] = (float)bilinearPeriodic(Z0n, n, (i + 0.5) / qn, v);
  }, cancel)) return false;
  Rng r2(p.seed * 104729.0 + 29.0 + mode * 7.0);
  if (mode == 1) {
    for (int j = 0; j < qn; j++) {
      if (cancel.isCancelled()) return false;
      for (int i = 0; i < qn; i++) {
        int kx = i <= qn / 2 ? i : i - qn;
        int ky = j <= qn / 2 ? j : j - qn;
        double k = std::sqrt((double)(kx * kx + ky * ky));
        if (k < 1.0 || k >= kTop) continue;
        if (ky < 0 || (ky == 0 && kx < 0)) continue;
        double lpFilter = dampK2 > 0.0 ? std::exp(-dampK2 * k * k) : 1.0;
        double gVal = gaussNext(r2);
        double ph = r2.next() * TWO_PI;
        double amp = std::pow(k, -(1.0 + H)) * lpFilter * gVal;
        int i2 = ((-kx % qn) + qn) % qn, j2 = ((-ky % qn) + qn) % qn;
        double ar = amp * std::cos(ph), ai = amp * std::sin(ph);
        re[j * qn + i] = ar; im[j * qn + i] = ai;
        re[j2 * qn + i2] = ar; im[j2 * qn + i2] = -ai;
      }
    }
    if (!fft2(re.data(), im.data(), qn, true, cancel)) return false;
    for (int i = 0; i < q2; i++) Q0[i] = (float)re[i];
    standardize(Q0, q2);
    double c = std::max(-1.0, std::min(1.0, p.qCorr)), cq = std::sqrt(1.0 - c * c);
    for (int i = 0; i < q2; i++) Q0[i] = (float)(c * (double)Zq[i] + cq * (double)Q0[i]);
    standardize(Q0, q2);
    return !cancel.isCancelled();
  }
  double C1 = std::max(0.0, p.qC1), a = p.qA, cLog = p.qLog;
  double sig2 = 2.0 * M_LN2 * C1;
  std::vector<double> G(q2, 0.0);
  int nOct = std::max(1, (int)std::floor(std::log2(kTop - 1e-9)) + 1);
  for (int l = 0; l < nOct; l++) {
    if (cancel.isCancelled()) return false;
    std::fill(re.begin(), re.end(), 0.0);
    std::fill(im.begin(), im.end(), 0.0);
    double lo = std::pow(2.0, (double)l);
    double hi = std::min(kTop, std::pow(2.0, (double)(l + 1)));
    for (int j = 0; j < qn; j++) {
      if (cancel.isCancelled()) return false;
      for (int i = 0; i < qn; i++) {
        int kx = i <= qn / 2 ? i : i - qn;
        int ky = j <= qn / 2 ? j : j - qn;
        double k = std::sqrt((double)(kx * kx + ky * ky));
        if (k < lo || k >= hi) continue;
        if (ky < 0 || (ky == 0 && kx < 0)) continue;
        double gVal = gaussNext(r2);
        double ph = r2.next() * TWO_PI;
        double amp = gVal / k;
        int i2 = ((-kx % qn) + qn) % qn, j2 = ((-ky % qn) + qn) % qn;
        double ar = amp * std::cos(ph), ai = amp * std::sin(ph);
        re[j * qn + i] = ar; im[j * qn + i] = ai;
        re[j2 * qn + i2] = ar; im[j2 * qn + i2] = -ai;
      }
    }
    if (!fft2(re.data(), im.data(), qn, true, cancel)) return false;
    double m = 0.0, v = 0.0;
    for (int i = 0; i < q2; i++) m += re[i];
    m /= q2;
    for (int i = 0; i < q2; i++) { double d = re[i] - m; v += d * d; }
    double target = sig2 * (l == 0 ? 0.25 : 1.0);
    double sc = v > 0.0 ? std::sqrt(target / (v / q2)) : 0.0;
    for (int i = 0; i < q2; i++) G[i] += (re[i] - m) * sc;
  }
  if (cancel.isCancelled()) return false;
  double mE = 0.0;
  for (int i = 0; i < q2; i++) { G[i] = std::exp(G[i] + cLog * (double)Zq[i]); mE += G[i]; }
  mE /= q2;
  for (int i = 0; i < q2; i++) { re[i] = std::pow(G[i] / mE, a); im[i] = 0.0; }
  if (!fft2(re.data(), im.data(), qn, false, cancel)) return false;
  for (int j = 0; j < qn; j++) {
    if (cancel.isCancelled()) return false;
    for (int i = 0; i < qn; i++) {
      int kx = i <= qn / 2 ? i : i - qn;
      int ky = j <= qn / 2 ? j : j - qn;
      double k = std::sqrt((double)(kx * kx + ky * ky));
      int idx = j * qn + i;
      if (k < 1.0) { re[idx] = 0.0; im[idx] = 0.0; continue; }
      double w = std::pow(k, -H) * (dampK2 > 0.0 ? std::exp(-dampK2 * k * k) : 1.0);
      re[idx] *= w; im[idx] *= w;
    }
  }
  if (!fft2(re.data(), im.data(), qn, true, cancel)) return false;
  for (int i = 0; i < q2; i++) Q0[i] = (float)re[i];
  standardize(Q0, q2);
  return !cancel.isCancelled();
}

inline FlowCoreCpp computeFlowCore(const FlowCoreParamsCpp& p, double tileKm, const CancelToken& cancel = CancelToken::none(), bool* outCancelled = nullptr) {
  int n = p.n;
  int qn = p.qMode == 0 ? n : p.qN;
  FlowCoreCpp out;
  if (cancel.isCancelled()) { if (outCancelled) *outCancelled = true; return out; }
  out.n = n; out.qn = qn;
  int n2 = n * n;
  out.dx.assign(n2, 0.0f);
  out.dy.assign(n2, 0.0f);
  out.z0n.assign(n2, 0.0f);
  out.q0.assign((size_t)qn * qn, 0.0f);

  double L = tileKm * 1000.0, dx = L / n;
  int rawSteps = std::max(1, p.steps);
  bool gate = p.s90 > 0.0;
  int steps = !gate && rawSteps > 6
      ? std::max(6, (int)jsRound(rawSteps * std::min(1.0, std::max(0.35, (p.vrms * p.hours) / 1.0))))
      : rawSteps;
  double dt = (p.hours * 3600.0) / steps, dtu = dt / L;
  int psiEvery = std::max(1, p.psiEvery);

  std::vector<double> KK(n2);
  for (int j = 0; j < n; j++) for (int i = 0; i < n; i++) {
    int kx = i <= n / 2 ? i : i - n;
    int ky = j <= n / 2 ? j : j - n;
    double k = std::sqrt((double)(kx * kx + ky * ky));
    double t = TWO_PI * k / L;
    KK[j * n + i] = t * t;
  }
  std::vector<double> re(n2, 0.0), im(n2, 0.0);

  // 1) ψ₀ → ζ₀
  Rng r(p.seed * 7919.0 + 13.0);
  double wang = ((p.windDeg + p.rollDeg) * M_PI) / 180.0;
  double wx = std::sin(wang), wy = std::cos(wang);
  double aniso = std::max(0.0, p.aniso), kmax = p.kmax, specPow = p.specPow;
  for (int j = 0; j < n; j++) for (int i = 0; i < n; i++) {
    int kx = i <= n / 2 ? i : i - n;
    int ky = j <= n / 2 ? j : j - n;
    double k = std::sqrt((double)(kx * kx + ky * ky));
    if (k < 1.0 || k > kmax) continue;
    if (ky < 0 || (ky == 0 && kx < 0)) continue;
    double khat = (kx * wx + ky * wy) / k;
    double gVal = gaussNext(r);
    double ph = r.next() * TWO_PI;
    double amp = std::pow(k, -specPow) * gVal / (1.0 + aniso * khat * khat);
    int i2 = ((-kx % n) + n) % n, j2 = ((-ky % n) + n) % n;
    double kk = KK[j * n + i];
    double zr = -kk * amp * std::cos(ph), zi = -kk * amp * std::sin(ph);
    re[j * n + i] = zr; im[j * n + i] = zi;
    re[j2 * n + i2] = zr; im[j2 * n + i2] = -zi;
  }
  if (!fft2(re.data(), im.data(), n, true, cancel)) { if (outCancelled) *outCancelled = true; return out; }
  std::vector<float> Z0(n2);
  for (int i = 0; i < n2; i++) Z0[i] = (float)re[i];

  // 2) ∇²ψ = ζ₀, u = -ψ_y, v = ψ_x, rms|u| = vrms 정규화
  std::vector<float> psi(n2), U(n2), V(n2);
  if (!poissonInto(Z0.data(), n, KK.data(), re.data(), im.data(), psi.data(), cancel)) { if (outCancelled) *outCancelled = true; return out; }
  if (!velocityOf(psi.data(), n, dx, U.data(), V.data(), cancel)) { if (outCancelled) *outCancelled = true; return out; }
  {
    double s = 0.0;
    for (int i = 0; i < n2; i++) s += (double)U[i] * (double)U[i] + (double)V[i] * (double)V[i];
    double rms = std::sqrt(s / n2), sc = p.vrms / std::max(1e-9, rms);
    for (int i = 0; i < n2; i++) {
      Z0[i] = (float)((double)Z0[i] * sc);
      U[i] = (float)((double)U[i] * sc);
      V[i] = (float)((double)V[i] * sc);
      psi[i] = (float)((double)psi[i] * sc);
    }
  }
  double umax = 0.0;
  for (int i = 0; i < n2; i++) {
    double m = std::sqrt((double)U[i] * (double)U[i] + (double)V[i] * (double)V[i]);
    if (m > umax) umax = m;
  }

  // 3) q₀
  for (int i = 0; i < n2; i++) out.z0n[i] = Z0[i];
  standardize(out.z0n.data(), n2);
  if (p.qMode == 0) {
    Rng r2(p.seed * 104729.0 + 29.0);
    double sigmaNorm = (p.spectralSigmaKm / std::max(1.0, tileKm)) * TWO_PI;
    double dampK2 = 0.5 * sigmaNorm * sigmaNorm;
    std::fill(re.begin(), re.end(), 0.0);
    std::fill(im.begin(), im.end(), 0.0);
    for (int j = 0; j < n; j++) for (int i = 0; i < n; i++) {
      int kx = i <= n / 2 ? i : i - n;
      int ky = j <= n / 2 ? j : j - n;
      double k = std::sqrt((double)(kx * kx + ky * ky));
      if (k < 1.0 || k > p.kq) continue;
      if (ky < 0 || (ky == 0 && kx < 0)) continue;
      double lpFilter = dampK2 > 0.0 ? std::exp(-dampK2 * k * k) : 1.0;
      double gVal = gaussNext(r2);
      double ph = r2.next() * TWO_PI;
      double amp = std::pow(k, -p.qPow) * lpFilter * gVal;
      int i2 = ((-kx % n) + n) % n, j2 = ((-ky % n) + n) % n;
      double qr = amp * std::cos(ph), qi = amp * std::sin(ph);
      re[j * n + i] = qr; im[j * n + i] = qi;
      re[j2 * n + i2] = qr; im[j2 * n + i2] = -qi;
    }
    if (!fft2(re.data(), im.data(), n, true, cancel)) { if (outCancelled) *outCancelled = true; return out; }
    for (int i = 0; i < n2; i++) out.q0[i] = (float)re[i];
    standardize(out.q0.data(), n2);
    double c = std::max(-1.0, std::min(1.0, p.qCorr)), cq = std::sqrt(1.0 - c * c);
    for (int i = 0; i < n2; i++) out.q0[i] = (float)(c * (double)out.z0n[i] + cq * (double)out.q0[i]);
    standardize(out.q0.data(), n2);
  } else {
    if (!computeQField(p, p.qMode, qn, out.z0n.data(), n, out.q0.data(), tileKm, cancel)) { if (outCancelled) *outCancelled = true; return out; }
  }

  // 4) 시간 루프
  std::vector<float> dxBufB(n2, 0.0f), dyBufB(n2, 0.0f), zeta(n2), sBuf(n2);
  float* dxA = out.dx.data();
  float* dyA = out.dy.data();
  float* dxB = dxBufB.data();
  float* dyB = dyBufB.data();

  double hoursMax = gate ? std::max(p.hours, p.hoursMax) : p.hours;
  int maxSteps = gate ? std::max(1, (int)std::ceil((hoursMax * 3600.0) / dt - 1e-9)) : steps;
  int minSteps = gate ? std::max(1, (int)std::ceil((p.hoursMin * 3600.0) / dt - 1e-9)) : steps;
  double sPrev = 1.0, hoursUsed = (steps * dt) / 3600.0;

  for (int st = 0; st < maxSteps; st++) {
    if (cancel.isCancelled()) { if (outCancelled) *outCancelled = true; return out; }
    if (st > 0 && st % psiEvery == 0) {
      if (!parallelFor(n, [&](int j) {
        for (int i = 0; i < n; i++) {
          int idx = j * n + i;
          zeta[idx] = (float)bilinearPeriodic(Z0.data(), n, (i + 0.5) / n - dxA[idx], (j + 0.5) / n - dyA[idx]);
        }
      }, cancel)) { if (outCancelled) *outCancelled = true; return out; }
      if (!poissonInto(zeta.data(), n, KK.data(), re.data(), im.data(), psi.data(), cancel)) { if (outCancelled) *outCancelled = true; return out; }
      if (!velocityOf(psi.data(), n, dx, U.data(), V.data(), cancel)) { if (outCancelled) *outCancelled = true; return out; }
      for (int i = 0; i < n2; i++) {
        double m = std::sqrt((double)U[i] * (double)U[i] + (double)V[i] * (double)V[i]);
        if (m > umax) umax = m;
      }
    }
    if (!parallelFor(n, [&](int j) {
      double v = (j + 0.5) / n;
      for (int i = 0; i < n; i++) {
        int idx = j * n + i;
        double u = (i + 0.5) / n;
        double um = u - 0.5 * dtu * (double)U[idx];
        double vm = v - 0.5 * dtu * (double)V[idx];
        double uu = bilinearPeriodic(U.data(), n, um, vm);
        double vv = bilinearPeriodic(V.data(), n, um, vm);
        double ud = u - dtu * uu, vd = v - dtu * vv;
        dxB[idx] = (float)(dtu * uu + bilinearPeriodic(dxA, n, ud, vd));
        dyB[idx] = (float)(dtu * vv + bilinearPeriodic(dyA, n, ud, vd));
      }
    }, cancel)) { if (outCancelled) *outCancelled = true; return out; }
    std::swap(dxA, dxB);
    std::swap(dyA, dyB);
    if (gate) {
      if (!distortionRatios(dxA, dyA, n, sBuf.data(), cancel)) { if (outCancelled) *outCancelled = true; return out; }
      double sCur = quantileHist(sBuf.data(), n2, 0.9);
      if (st + 1 >= minSteps && sCur >= p.s90) {
        double w = sCur > sPrev ? std::max(0.0, std::min(1.0, (p.s90 - sPrev) / (sCur - sPrev))) : 1.0;
        for (int i = 0; i < n2; i++) {
          dxA[i] = (float)((double)dxB[i] + w * ((double)dxA[i] - (double)dxB[i]));
          dyA[i] = (float)((double)dyB[i] + w * ((double)dyA[i] - (double)dyB[i]));
        }
        hoursUsed = ((st + w) * dt) / 3600.0;
        break;
      }
      sPrev = sCur;
      hoursUsed = ((st + 1) * dt) / 3600.0;
    }
  }
  if (cancel.isCancelled()) { if (outCancelled) *outCancelled = true; return out; }
  if (dxA != out.dx.data()) {
    std::memcpy(out.dx.data(), dxA, (size_t)n2 * sizeof(float));
    std::memcpy(out.dy.data(), dyA, (size_t)n2 * sizeof(float));
  }
  if (!distortionRatios(out.dx.data(), out.dy.data(), n, sBuf.data(), cancel)) { if (outCancelled) *outCancelled = true; return out; }
  out.s90 = quantileHist(sBuf.data(), n2, 0.9);
  out.hoursUsed = hoursUsed;
  out.umax = umax;
  out.cfl = (umax * dt) / dx;
  if (outCancelled) *outCancelled = false;
  return out;
}

// ───── 흐름 무늬 템플릿 (flowDetailField + normalizeTemplate) ─────
// genusIdx: 0:cu, 1:cg, 2:cb, 3:ci, 4:cs, 5:st, 6:as, 7:ns, 8:sc, 9:ac, 10:cbanvil
inline std::vector<float> computeFlowDetailTemplate(int TS, double tileKm, double seed, int tGenusIdx, double windDeg, const CancelToken& cancel = CancelToken::none(), bool* outCancelled = nullptr) {
  if (cancel.isCancelled()) { if (outCancelled) *outCancelled = true; return {}; }
  Fbm2Data warpU = makeFbm2Data(8, 8, 3, seed + 11, 101);
  Fbm2Data warpV = makeFbm2Data(8, 8, 3, seed + 13, 101);
  Fbm2Data fineWarpU = makeFbm2Data(20, 20, 2, seed + 17, 101);
  Fbm2Data fineWarpV = makeFbm2Data(20, 20, 2, seed + 19, 101);
  std::vector<float> T((size_t)TS * TS);

  bool ok = true;
  if (tGenusIdx == 3 /* ci */) {
    AlignedFbm band(windDeg, 12.0, 2.5, tileKm, 3, seed + 1);
    AlignedFbm fib(windDeg, 4.0, 0.25, tileKm, 2, seed + 7);
    ok = parallelFor(TS, [&](int y) {
      double v0 = (y + 0.5) / TS;
      for (int x = 0; x < TS; x++) {
        double u0 = (x + 0.5) / TS;
        double u = u0 + (evalFbm2(warpU, u0, v0) - 0.5) * 0.08;
        double v = v0 + (evalFbm2(warpV, u0, v0) - 0.5) * 0.08;
        double r = 1.0 - std::abs(2.0 * fib.eval(u, v) - 1.0);
        T[(size_t)y * TS + x] = (float)(band.eval(u, v) * (0.25 + 0.75 * r * r * r));
      }
    }, cancel);
  } else if (tGenusIdx == 8 /* sc */ || tGenusIdx == 9 /* ac */) {
    double cellKm = (tGenusIdx == 9) ? 0.8 : 2.0;
    AlignedFbm band(windDeg, cellKm * 3.5, cellKm * 0.9, tileKm, 3, seed + 3);
    int cN = (int)std::max(4.0, jsRound(tileKm / (cellKm * 1.3)));
    int fN = (int)std::max(10.0, jsRound(tileKm / (cellKm * 0.35)));
    Fbm2Data coarse = makeFbm2Data(cN, cN, 3, seed + 5, 101);
    Fbm2Data fine = makeFbm2Data(fN, fN, 3, seed + 7, 101);
    AlignedFbm shred(windDeg + 18.0, cellKm * 1.6, cellKm * 0.28, tileKm, 2, seed + 23);
    ok = parallelFor(TS, [&](int y) {
      double v0 = (y + 0.5) / TS;
      for (int x = 0; x < TS; x++) {
        double u0 = (x + 0.5) / TS;
        double u = u0 + (evalFbm2(warpU, u0, v0) - 0.5) * 0.11 + (evalFbm2(fineWarpU, u0, v0) - 0.5) * 0.04;
        double v = v0 + (evalFbm2(warpV, u0, v0) - 0.5) * 0.11 + (evalFbm2(fineWarpV, u0, v0) - 0.5) * 0.04;
        double ridge1 = std::pow(1.0 - std::abs(2.0 * evalFbm2(coarse, u, v) - 1.0), 1.35);
        double ridge2 = std::pow(1.0 - std::abs(2.0 * shred.eval(u, v) - 1.0), 1.5);
        T[(size_t)y * TS + x] = (float)(0.34 * band.eval(u, v) + 0.34 * ridge1 + 0.18 * ridge2 + 0.14 * evalFbm2(fine, u, v));
      }
    }, cancel);
  } else {
    double cellKm = (tGenusIdx == 2 /* cb */) ? 6.0 : (tGenusIdx == 1 /* cg */ ? 3.2 : 1.9);
    int mN = (int)std::max(2.0, jsRound(tileKm / (cellKm * 1.8)));
    int eN = (int)std::max(5.0, jsRound(tileKm / (cellKm * 0.7)));
    Fbm2Data macro = makeFbm2Data(mN, mN, 3, seed + 3, 101);
    Fbm2Data eddy = makeFbm2Data(eN, eN, 3, seed + 5, 101);
    AlignedFbm detail(windDeg, cellKm * 1.6, cellKm * 0.42, tileKm, 3, seed + 7);
    AlignedFbm filament(windDeg - 15.0, cellKm * 1.1, cellKm * 0.24, tileKm, 2, seed + 29);
    ok = parallelFor(TS, [&](int y) {
      double v0 = (y + 0.5) / TS;
      for (int x = 0; x < TS; x++) {
        double u0 = (x + 0.5) / TS;
        double u = u0 + (evalFbm2(warpU, u0, v0) - 0.5) * 0.11 + (evalFbm2(fineWarpU, u0, v0) - 0.5) * 0.045;
        double v = v0 + (evalFbm2(warpV, u0, v0) - 0.5) * 0.11 + (evalFbm2(fineWarpV, u0, v0) - 0.5) * 0.045;
        double ridge = std::pow(1.0 - std::abs(2.0 * evalFbm2(eddy, u, v) - 1.0), 1.4);
        double shred = std::pow(1.0 - std::abs(2.0 * filament.eval(u, v) - 1.0), 1.55);
        T[(size_t)y * TS + x] = (float)(0.34 * evalFbm2(macro, u, v) + 0.32 * ridge + 0.18 * detail.eval(u, v) + 0.16 * shred);
      }
    }, cancel);
  }
  if (!ok || cancel.isCancelled()) {
    if (outCancelled) *outCancelled = true;
    return {};
  }
  standardize(T.data(), TS * TS);
  if (outCancelled) *outCancelled = false;
  return T;
}

// ───── 흐름 합성 (flowComposeSteps) ─────
inline bool flowComposeRaw(
    const FlowCoreCpp& core, const float* T, int TS, int S,
    double wQ, double wZ, double wT, double wW, double lag, double disp,
    double kwx, double kwy, double ph, float* f, const CancelToken& cancel = CancelToken::none()) {
  int n = core.n, qn = core.qn;
  const float* DX = core.dx.data();
  const float* DY = core.dy.data();
  const float* Q0 = core.q0.data();
  const float* Z0n = core.z0n.data();
  return parallelFor(S, [&](int y) {
    double v = (y + 0.5) / S;
    for (int x = 0; x < S; x++) {
      double u = (x + 0.5) / S;
      double dX = disp * bilinearPeriodic(DX, n, u, v);
      double dY = disp * bilinearPeriodic(DY, n, u, v);
      double X = u - dX, Y = v - dY;
      double val = 0.0;
      if (wQ != 0.0) val += wQ * bilinearPeriodic(Q0, qn, X, Y);
      if (wZ != 0.0) val += wZ * bilinearPeriodic(Z0n, n, X, Y);
      if (wT != 0.0) val += wT * bilinearPeriodic(T, TS, u - lag * dX, v - lag * dY);
      if (wW != 0.0) val += wW * std::cos(TWO_PI * (kwx * X + kwy * Y) + ph);
      f[(size_t)y * S + x] = (float)val;
    }
  }, cancel);
}

// ───── 기본 잡음 (plainCover 채널) ─────
inline bool plainCoverChannel(uint8_t* rgba, int k, int S, double tileKm, double seed, double cover, const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return false;
  int fn = (int)std::max(2.0, jsRound(tileKm / 1.5));
  Fbm2Data f = makeFbm2Data(fn, fn, 4, seed + 77.0 + k, 101);
  int len = S * S;
  std::vector<float> v(len);
  if (!parallelFor(S, [&](int y) {
    double vy = (y + 0.5) / S;
    for (int x = 0; x < S; x++) v[(size_t)y * S + x] = (float)evalFbm2(f, (x + 0.5) / S, vy);
  }, cancel)) return false;
  double th = quantileSort(v.data(), len, 1.0 - cover);
  for (int i = 0; i < len; i++) {
    double d = std::min(1.0, std::max(0.0, 0.5 + ((double)v[i] - th) * 2.0));
    rgba[(size_t)i * 4 + k] = (uint8_t)jsRound(d * 255.0);
  }
  return !cancel.isCancelled();
}

// ───── LRU 캐시 (C++ 내부 재호출 가속: FlowCore 8 · Template 16) ─────
template <typename V>
struct LruMap {
  size_t maxEntries;
  std::list<std::pair<std::string, V>> items;
  std::unordered_map<std::string, typename std::list<std::pair<std::string, V>>::iterator> index;
  explicit LruMap(size_t maxN) : maxEntries(maxN) {}
  bool get(const std::string& k, V& out) {
    auto it = index.find(k);
    if (it == index.end()) return false;
    items.splice(items.begin(), items, it->second);
    out = it->second->second;
    return true;
  }
  void put(const std::string& k, V val) {
    auto it = index.find(k);
    if (it != index.end()) {
      it->second->second = std::move(val);
      items.splice(items.begin(), items, it->second);
      return;
    }
    items.emplace_front(k, std::move(val));
    index[k] = items.begin();
    while (items.size() > maxEntries) {
      index.erase(items.back().first);
      items.pop_back();
    }
  }
};

inline std::shared_ptr<FlowCoreCpp> getCachedOrComputeFlowCore(
    const FlowCoreParamsCpp& p, double tileKm, const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return nullptr;
  static std::mutex mtx;
  static LruMap<std::shared_ptr<FlowCoreCpp>> cache(8);
  char buf[512];
  std::snprintf(
      buf, sizeof(buf),
      "%.17g|%d|%d|%.17g|%.17g|%.17g|%.17g|%d|%.17g|%.17g|%.17g|%.17g|%.17g|%.17g|%d|%d|%.17g|%.17g|%.17g|%.17g|%.17g|%.17g|%.17g|%.17g|%.17g",
      p.seed, p.n, p.steps, p.hours, p.vrms, p.specPow, p.kmax, p.psiEvery,
      p.windDeg, p.aniso, p.rollDeg, p.qPow, p.kq, p.qCorr, p.qMode, p.qN,
      p.qH, p.qC1, p.qA, p.qLog, p.s90, p.hoursMin, p.hoursMax, p.spectralSigmaKm, tileKm);
  std::string key(buf);
  {
    std::lock_guard<std::mutex> lk(mtx);
    std::shared_ptr<FlowCoreCpp> hit;
    if (cache.get(key, hit)) return hit;
  }
  bool cancelled = false;
  auto computed = std::make_shared<FlowCoreCpp>(computeFlowCore(p, tileKm, cancel, &cancelled));
  if (cancelled || cancel.isCancelled()) return nullptr;
  {
    std::lock_guard<std::mutex> lk(mtx);
    cache.put(key, computed);
  }
  return computed;
}

inline std::shared_ptr<std::vector<float>> getCachedOrComputeTemplate(
    int TS, double tileKm, double seed, int tGenusIdx, double windDeg,
    const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return nullptr;
  static std::mutex mtx;
  static LruMap<std::shared_ptr<std::vector<float>>> cache(16);
  char buf[160];
  std::snprintf(buf, sizeof(buf), "%d|%d|%.17g|%.17g|%.17g", tGenusIdx, TS, tileKm, seed, windDeg);
  std::string key(buf);
  {
    std::lock_guard<std::mutex> lk(mtx);
    std::shared_ptr<std::vector<float>> hit;
    if (cache.get(key, hit)) return hit;
  }
  bool cancelled = false;
  auto computed = std::make_shared<std::vector<float>>(computeFlowDetailTemplate(TS, tileKm, seed, tGenusIdx, windDeg, cancel, &cancelled));
  if (cancelled || cancel.isCancelled()) return nullptr;
  {
    std::lock_guard<std::mutex> lk(mtx);
    cache.put(key, computed);
  }
  return computed;
}

// ───── 통합 날씨 RGBA 굽기 ─────
// scalars[0..25]: tileKm, seed, hasFlow, FlowCoreParamsCpp(24개: 0..23)
// layerSpecs: 층 k(0..3)마다 LAYER_SPEC_STRIDE(29) 개 double:
//   0:mode (0:none/plainOnly, 1:stratiform, 2:cirrus, 3:flow, 4:skipToJs)
//   1:tGenusIdx, 2:cover, 3:plainCover, 4:useFlow, 5:hasLayer,
//   6:layerSeed, 7:tSeed, 8:flowSeed,
//   9:su, 10:sv, 11:dzKm, 12:flowN, 13:wu, 14:wv, 15:fbDeg, 16:flowVeil,
//   17:TS, 18:wQ, 19:wZ, 20:wT, 21:wW, 22:lag, 23:disp, 24:kwx, 25:kwy, 26:wavePhase,
//   27:flowDPow, 28:domePow, 29:topQuantile, 30:isAbsolute, 31:isHighCloud
constexpr int LAYER_SPEC_STRIDE = 32;

struct WeatherBakeResult {
  int bakedMask = 0;
  double s90 = 1.0, hoursUsed = 0.0, umax = 0.0;
  bool cancelled = false;
};

inline WeatherBakeResult bakeWeatherRgba(
    int S, const double* scalars, const double* layerSpecs, uint8_t* rgbaOut,
    const CancelToken& cancel = CancelToken::none()) {
  WeatherBakeResult res;
  if (cancel.isCancelled()) { res.cancelled = true; return res; }
  int len = S * S;
  std::memset(rgbaOut, 0, (size_t)len * 4);
  double tileKm = scalars[0], seed = scalars[1];
  bool hasFlow = scalars[2] > 0.5;
  FlowCoreParamsCpp fp;
  if (hasFlow) {
    fp.seed = scalars[3];
    fp.n = (int)scalars[4];
    fp.steps = (int)scalars[5];
    fp.hours = scalars[6];
    fp.vrms = scalars[7];
    fp.specPow = scalars[8];
    fp.kmax = scalars[9];
    fp.psiEvery = (int)scalars[10];
    fp.windDeg = scalars[11];
    fp.aniso = scalars[12];
    fp.rollDeg = scalars[13];
    fp.qPow = scalars[14];
    fp.kq = scalars[15];
    fp.qCorr = scalars[16];
    fp.qMode = (int)scalars[17];
    fp.qN = (int)scalars[18];
    fp.qH = scalars[19];
    fp.qC1 = scalars[20];
    fp.qA = scalars[21];
    fp.qLog = scalars[22];
    fp.s90 = scalars[23];
    fp.hoursMin = scalars[24];
    fp.hoursMax = scalars[25];
    fp.spectralSigmaKm = scalars[26];
  }

  // plainCover 채널 먼저
  for (int k = 0; k < 4; k++) {
    if (cancel.isCancelled()) { res.cancelled = true; return res; }
    const double* sp = layerSpecs + (size_t)k * LAYER_SPEC_STRIDE;
    double plainC = sp[3];
    bool hasLayer = sp[5] > 0.5;
    if (!hasLayer) {
      if (plainC > 0.0) {
        if (!plainCoverChannel(rgbaOut, k, S, tileKm, seed, plainC, cancel)) { res.cancelled = true; return res; }
      }
      res.bakedMask |= (1 << k);
    }
  }

  std::shared_ptr<FlowCoreCpp> core;
  for (int k = 0; k < 4; k++) {
    if (cancel.isCancelled()) { res.cancelled = true; return res; }
    const double* sp = layerSpecs + (size_t)k * LAYER_SPEC_STRIDE;
    int mode = (int)sp[0];
    double cover = sp[2];
    bool hasLayer = sp[5] > 0.5;
    if (!hasLayer) continue;
    if (!(cover > 0.0)) {
      res.bakedMask |= (1 << k);
      continue;
    }
    if (mode == 4 /* skipToJs */) continue;

    int tGenusIdx = (int)sp[1];
    bool useFlow = sp[4] > 0.5;
    double flowSeed = sp[8];
    double su = sp[9], sv = sp[10], dzKm = sp[11], flowN = sp[12];
    double wu = sp[13], wv = sp[14], fbDeg = sp[15], veil = sp[16];

    std::vector<float> f(len);
    if (mode == 1) {
      if (!stratiformRaw(S, tileKm, flowSeed + k * 101.0, su, sv, dzKm, flowN, wu, wv, f.data(), cancel)) { res.cancelled = true; return res; }
    } else if (mode == 2) {
      if (!cirrusRaw(S, tileKm, flowSeed + k * 101.0, su, sv, dzKm, flowN, wu, wv, fbDeg, veil, f.data(), cancel)) { res.cancelled = true; return res; }
    } else if (mode == 3) {
      if (!core) {
        core = getCachedOrComputeFlowCore(fp, tileKm, cancel);
        if (!core) { res.cancelled = true; return res; }
        res.s90 = core->s90;
        res.hoursUsed = core->hoursUsed;
        res.umax = core->umax;
      }
      int TS = (int)sp[17];
      double tSeed = sp[7];
      auto T = getCachedOrComputeTemplate(TS, tileKm, tSeed, tGenusIdx, fp.windDeg, cancel);
      if (!T) { res.cancelled = true; return res; }
      if (!flowComposeRaw(*core, T->data(), TS, S, sp[18], sp[19], sp[20], sp[21], sp[22], sp[23], sp[24], sp[25], sp[26], f.data(), cancel)) { res.cancelled = true; return res; }
    } else {
      continue;
    }

    if (cancel.isCancelled()) { res.cancelled = true; return res; }
    double pw = sp[28], topQuantile = sp[29];
    bool isAbsolute = sp[30] > 0.5, isHighCloud = sp[31] > 0.5;
    if (isAbsolute) {
      for (int i = 0; i < len; i++) {
        rgbaOut[(size_t)i * 4 + k] = (uint8_t)jsRound(std::pow(std::min(1.0, std::max(0.0, (double)f[i])), pw) * 255.0);
      }
      res.bakedMask |= (1 << k);
      continue;
    }

    int nz = 0;
    for (int i = 0; i < len; i++) if (f[i] > 0.0f) nz++;
    if (!isHighCloud && cover < 0.999 && nz > 0 && cover > ((double)nz / len) * 0.98) {
      if (!growBeyondCapacity(f.data(), S, cover, cancel)) { res.cancelled = true; return res; }
    }
    if (cancel.isCancelled()) { res.cancelled = true; return res; }
    auto qf = [&](double q) -> double {
      return useFlow ? quantileHist(f.data(), len, q) : quantileSort(f.data(), len, q);
    };
    double th = cover >= 0.999 ? -std::numeric_limits<double>::infinity() : qf(1.0 - cover);
    if (useFlow) {
      std::vector<float> dd(len);
      if (!rankNormalize(f.data(), len, th, sp[27], dd.data(), 4096, cancel)) { res.cancelled = true; return res; }
      for (int i = 0; i < len; i++) {
        rgbaOut[(size_t)i * 4 + k] = dd[i] > 0.0f ? (uint8_t)std::max(1.0, jsRound((double)dd[i] * 255.0)) : 0;
      }
    } else {
      double top = qf(topQuantile);
      double minF = th;
      if (!std::isfinite(minF)) {
        double lo = std::numeric_limits<double>::infinity();
        for (int i = 0; i < len; i++) if ((double)f[i] < lo) lo = f[i];
        minF = lo - 1e-4;
      }
      double denom = std::max(1e-6, top - minF);
      for (int i = 0; i < len; i++) {
        double d = (double)f[i] > minF ? std::min(1.0, std::max(1.0 / 255.0, ((double)f[i] - minF) / denom)) : 0.0;
        rgbaOut[(size_t)i * 4 + k] = (uint8_t)jsRound(std::pow(d, pw) * 255.0);
      }
    }
    res.bakedMask |= (1 << k);
  }
  return res;
}

}  // namespace bake
