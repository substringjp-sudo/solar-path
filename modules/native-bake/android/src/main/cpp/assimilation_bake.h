#pragma once
// 변분 자료동화(3D-Var + 2D 이류-확산-OU SPDE + Huber-IRLS) C++17 멀티스레드 핵.
// src/utils/weather/dataAssimilation.ts 의 assimilateMacroRing 과 수식·상수가 완전히 일치합니다.
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <vector>
#include "parallel.h"

namespace bake {

namespace assim_detail {

constexpr double kPi = 3.14159265358979323846;
constexpr double kLogitEps = 0.005;
constexpr double kHuberDelta = 1.5;
constexpr int kIrlsIters = 5;
constexpr double kMaxMetarDtH = 6.5;
constexpr double kMaxAdvectionDtH = 4.0;

struct BandKernelParams {
  double L0Km;
  double diffKm2PerH;
  double tauH;
  double baseObsSigma;
};

constexpr BandKernelParams kLowParams  = { 26.0, 160.0, 3.5, 0.16 };
constexpr BandKernelParams kMidParams  = { 45.0, 280.0, 5.0, 0.18 };

inline double clampD(double v, double lo, double hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

inline double pctToLogit(double pct) {
  const double c = clampD(pct * 0.01, 0.0, 1.0);
  const double p = kLogitEps + (1.0 - 2.0 * kLogitEps) * c;
  return std::log(p / (1.0 - p));
}

inline double logitToPct(double u) {
  const double uc = clampD(u, -12.0, 12.0);
  const double s = 1.0 / (1.0 + std::exp(-uc));
  const double c = clampD((s - kLogitEps) / (1.0 - 2.0 * kLogitEps), 0.0, 1.0);
  return c * 100.0;
}

inline double sigmaPctToLogit(double sigmaFrac) {
  const double v = sigmaFrac / 0.25;
  return v > 0.2 ? v : 0.2;
}

inline double spdeSpaceTimeKernel(
    double dxKm, double dyKm, double dtHours,
    double windU, double windV, const BandKernelParams& kp) {
  const double absDt = std::fabs(dtHours);
  if (!std::isfinite(absDt) || absDt > kMaxMetarDtH) return 0.0;

  const double dtAdv = clampD(dtHours, -kMaxAdvectionDtH, kMaxAdvectionDtH);
  const double effX = dxKm + windU * dtAdv;
  const double effY = dyKm + windV * dtAdv;

  const double L02 = kp.L0Km * kp.L0Km;
  const double L2 = L02 + 2.0 * kp.diffKm2PerH * absDt;
  const double L = std::sqrt(L2);
  const double speed = std::hypot(windU, windV);

  double dAniso2 = 0.0;
  if (speed > 5.0) {
    const double ux = windU / speed;
    const double uy = windV / speed;
    const double dPar = effX * ux + effY * uy;
    const double dPerp = -effX * uy + effY * ux;
    const double lPar = L * 1.35;
    const double lPerp = L * 0.85;
    dAniso2 = (dPar * dPar) / (lPar * lPar) + (dPerp * dPerp) / (lPerp * lPerp);
  } else {
    dAniso2 = (effX * effX + effY * effY) / L2;
  }

  const double diffDilution = std::sqrt(L02 / L2);
  const double timeDecay = std::exp(-absDt / kp.tauH);
  const double spatialDecay = std::exp(-0.5 * dAniso2);
  const double k = diffDilution * timeDecay * spatialDecay;
  return k > 1e-4 ? k : 0.0;
}

struct ObsTerm {
  double yLogit;
  double precision;
  double sigmaU;
};

inline double solveHuberVariationalPct(
    double bgPct, double bgSigmaFrac, const ObsTerm* terms, int nTerms) {
  if (nTerms <= 0) return clampD(bgPct, 0.0, 100.0);
  const double uBg = pctToLogit(bgPct);
  const double sigUb = sigmaPctToLogit(bgSigmaFrac);
  const double pBg = 1.0 / (sigUb * sigUb);

  double u = uBg;
  for (int iter = 0; iter < kIrlsIters; ++iter) {
    double num = pBg * uBg;
    double den = pBg;
    for (int i = 0; i < nTerms; ++i) {
      const double denomSig = terms[i].sigmaU > 0.2 ? terms[i].sigmaU : 0.2;
      const double resid = std::fabs(u - terms[i].yLogit) / denomSig;
      const double psi = resid <= kHuberDelta ? 1.0 : (kHuberDelta / resid);
      const double effP = terms[i].precision * psi;
      num += effP * terms[i].yLogit;
      den += effP;
    }
    u = num / (den > 1e-9 ? den : 1e-9);
  }
  return clampD(logitToPct(u), 0.0, 100.0);
}

} // namespace assim_detail

/**
 * 거시 운량 고리(저층 nLow 점 + 중층 nMid 점)에 대해 C++ 멀티스레드 변분 동화를 수행합니다.
 *
 * @param nLow       저층 고리 표본 개수
 * @param nMid       중층 고리 표본 개수
 * @param nStations  유효 관측소 개수
 * @param scalars    [windLowU, windLowV, windMidU, windMidV, bgSigLow, bgSigMid] (6개)
 * @param stations   관측소당 7개 double: [sxKm, syKm, dtH, lowPct(<0이면 결측), lowObsH, midPct(<0이면 결측), midObsH]
 * @param ringIn     고리 점당 3개 double: [distanceKm, azimuthDeg, cover01] (저층 nLow 개 후 중층 nMid 개)
 * @param outCover   출력 배열 double[nLow + nMid] (동화된 운량 0..1)
 * @return           실제로 1개 이상 고리 점에 기여한 고유 관측소 개수
 */
inline int assimilateMacroRingCpp(
    int nLow,
    int nMid,
    int nStations,
    const double* scalars,
    const double* stations,
    const double* ringIn,
    double* outCover) {
  using namespace assim_detail;
  const int totalPts = nLow + nMid;
  if (totalPts <= 0) return 0;

  if (nStations <= 0 || !scalars || !stations || !ringIn) {
    for (int i = 0; i < totalPts; ++i) {
      outCover[i] = ringIn ? clampD(ringIn[i * 3 + 2], 0.0, 1.0) : 0.0;
    }
    return 0;
  }

  const double windLowU = std::isfinite(scalars[0]) ? scalars[0] : 0.0;
  const double windLowV = std::isfinite(scalars[1]) ? scalars[1] : 0.0;
  const double windMidU = std::isfinite(scalars[2]) ? scalars[2] : 0.0;
  const double windMidV = std::isfinite(scalars[3]) ? scalars[3] : 0.0;
  const double bgSigLow = clampD(std::isfinite(scalars[4]) ? scalars[4] : 0.25, 0.15, 0.60);
  const double bgSigMid = clampD(std::isfinite(scalars[5]) ? scalars[5] : 0.25, 0.15, 0.60);

  const double sigULow = sigmaPctToLogit(kLowParams.baseObsSigma);
  const double invSigULow2 = 1.0 / (sigULow * sigULow);
  const double sigUMid = sigmaPctToLogit(kMidParams.baseObsSigma);
  const double invSigUMid2 = 1.0 / (sigUMid * sigUMid);

  // 관측소별 로짓 값을 미리 계산해 스레드 반복 비용 절감
  std::vector<double> stLowLogit((size_t)nStations, 0.0);
  std::vector<double> stMidLogit((size_t)nStations, 0.0);
  for (int s = 0; s < nStations; ++s) {
    const double lp = stations[s * 7 + 3];
    const double mp = stations[s * 7 + 5];
    if (lp >= 0.0) stLowLogit[s] = pctToLogit(lp);
    if (mp >= 0.0) stMidLogit[s] = pctToLogit(mp);
  }

  std::vector<std::atomic<uint8_t>> usedFlags((size_t)nStations);
  for (int s = 0; s < nStations; ++s) usedFlags[s].store(0, std::memory_order_relaxed);

  parallelFor(totalPts, [&](int idx) {
    const bool isLow = idx < nLow;
    const double distKm = ringIn[idx * 3 + 0];
    const double azRad = ringIn[idx * 3 + 1] * (kPi / 180.0);
    const double bgCover = clampD(ringIn[idx * 3 + 2], 0.0, 1.0);
    const double px = distKm * std::sin(azRad);
    const double py = distKm * std::cos(azRad);

    const BandKernelParams& kp = isLow ? kLowParams : kMidParams;
    const double wu = isLow ? windLowU : windMidU;
    const double wv = isLow ? windLowV : windMidV;
    const double bgSig = isLow ? bgSigLow : bgSigMid;
    const double sigU = isLow ? sigULow : sigUMid;
    const double invSigU2 = isLow ? invSigULow2 : invSigUMid2;

    std::vector<ObsTerm> terms;
    terms.reserve((size_t)nStations);

    for (int s = 0; s < nStations; ++s) {
      const double* st = stations + (size_t)s * 7;
      const double val = isLow ? st[3] : st[5];
      const double obsH = isLow ? st[4] : st[6];
      if (val < 0.0 || obsH <= 0.02) continue;

      const double k = spdeSpaceTimeKernel(st[0] - px, st[1] - py, st[2], wu, wv, kp);
      if (k <= 1e-4) continue;

      terms.push_back({
        isLow ? stLowLogit[s] : stMidLogit[s],
        (obsH * obsH * k) * invSigU2,
        sigU,
      });
      usedFlags[s].store(1, std::memory_order_relaxed);
    }

    if (terms.empty()) {
      outCover[idx] = bgCover;
    } else {
      const double solvedPct = solveHuberVariationalPct(bgCover * 100.0, bgSig, terms.data(), (int)terms.size());
      outCover[idx] = clampD(solvedPct * 0.01, 0.0, 1.0);
    }
  });

  int usedCount = 0;
  for (int s = 0; s < nStations; ++s) {
    if (usedFlags[s].load(std::memory_order_relaxed) != 0) ++usedCount;
  }
  return usedCount;
}

} // namespace bake
