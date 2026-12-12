// 전지구 성긴 기상 관측/예보 격자(예: 84개 지점)를 구면 대원거리 Barnes 2-pass 보간으로
// 정방도법(Equirectangular) RGBA8 운량 텍스처(R=하층, G=중층, B=상층, A=전운량)로 굽는 C++17 커널.
// 단위 구면 내적 기반 대원거리(great-circle angle)를 사용하므로 ±180° 날짜변경선과 극지방 이음매가 전혀 없습니다.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>
#include "parallel.h"

namespace bake {

inline bool bakeGlobalCloudGridRgba(
    int dstW,
    int dstH,
    int sampleCount,
    double sigmaDeg,
    double gamma,
    const double* samples,
    uint8_t* rgbaOut,
    const CancelToken& cancel = CancelToken::none()) {
  if (dstW <= 0 || dstH <= 0 || !rgbaOut) return false;
  const size_t outBytes = (size_t)dstW * (size_t)dstH * 4;
  if (sampleCount <= 0 || !samples) {
    std::memset(rgbaOut, 0, outBytes);
    return !cancel.isCancelled();
  }
  if (cancel.isCancelled()) return false;

  constexpr double kPi = 3.14159265358979323846;
  constexpr double kDeg2Rad = kPi / 180.0;

  const double sigRad = std::max(1.0, sigmaDeg) * kDeg2Rad;
  const double gam = std::max(0.05, std::min(1.0, gamma));
  const double inv2s1 = 0.5 / (sigRad * sigRad);
  const double inv2s2 = 0.5 / (gam * sigRad * sigRad);

  auto clamp01 = [](double v) noexcept {
    return v < 0.0 ? 0.0 : (v > 1.0 ? 1.0 : v);
  };

  // 1) 샘플 좌표 → 단위 구면 3D 벡터 및 4채널 운량 정규화
  std::vector<double> sx((size_t)sampleCount);
  std::vector<double> sy((size_t)sampleCount);
  std::vector<double> sz((size_t)sampleCount);
  std::vector<double> vals((size_t)sampleCount * 4);

  for (int i = 0; i < sampleCount; i++) {
    const double latRad = std::max(-90.0, std::min(90.0, samples[i * 6 + 0])) * kDeg2Rad;
    const double lonRad = samples[i * 6 + 1] * kDeg2Rad;
    const double cLat = std::cos(latRad);
    sx[i] = cLat * std::cos(lonRad);
    sy[i] = std::sin(latRad);
    sz[i] = cLat * std::sin(lonRad);

    vals[i * 4 + 0] = clamp01(samples[i * 6 + 2]); // low
    vals[i * 4 + 1] = clamp01(samples[i * 6 + 3]); // mid
    vals[i * 4 + 2] = clamp01(samples[i * 6 + 4]); // high
    vals[i * 4 + 3] = clamp01(samples[i * 6 + 5]); // total
  }

  // 2) Pass-1 잔차(residual) 계산 (샘플 지점에서의 1차 추정치와 관측값의 차이)
  std::vector<double> res((size_t)sampleCount * 4, 0.0);
  for (int i = 0; i < sampleCount; i++) {
    double n0 = 0.0, n1 = 0.0, n2 = 0.0, n3 = 0.0, den = 0.0;
    const double ix = sx[i], iy = sy[i], iz = sz[i];
    for (int j = 0; j < sampleCount; j++) {
      double dot = ix * sx[j] + iy * sy[j] + iz * sz[j];
      if (dot > 1.0) dot = 1.0;
      else if (dot < -1.0) dot = -1.0;
      const double ang = std::acos(dot);
      const double w = std::exp(-ang * ang * inv2s1);
      n0 += w * vals[j * 4 + 0];
      n1 += w * vals[j * 4 + 1];
      n2 += w * vals[j * 4 + 2];
      n3 += w * vals[j * 4 + 3];
      den += w;
    }
    const double invDen = den > 1e-12 ? (1.0 / den) : 0.0;
    res[i * 4 + 0] = vals[i * 4 + 0] - n0 * invDen;
    res[i * 4 + 1] = vals[i * 4 + 1] - n1 * invDen;
    res[i * 4 + 2] = vals[i * 4 + 2] - n2 * invDen;
    res[i * 4 + 3] = vals[i * 4 + 3] - n3 * invDen;
  }

  // 경도 cos/sin 사전 계산 (행마다 재사용)
  std::vector<double> cosLon((size_t)dstW);
  std::vector<double> sinLon((size_t)dstW);
  for (int ix = 0; ix < dstW; ix++) {
    const double lonRad = (-180.0 + ((ix + 0.5) / (double)dstW) * 360.0) * kDeg2Rad;
    cosLon[ix] = std::cos(lonRad);
    sinLon[ix] = std::sin(lonRad);
  }

  // 3) 행 단위 멀티스레드 구면 Barnes 2-pass 보간 → RGBA8
  const double* sxP = sx.data();
  const double* syP = sy.data();
  const double* szP = sz.data();
  const double* valP = vals.data();
  const double* resP = res.data();
  const double* cLonP = cosLon.data();
  const double* sLonP = sinLon.data();

  return parallelFor(dstH, [&](int iy) {
    // v = 0 (+90°N) .. v = 1 (-90°S), flipY = false 규약
    const double latRad = (90.0 - ((iy + 0.5) / (double)dstH) * 180.0) * kDeg2Rad;
    const double cLat = std::cos(latRad);
    const double py = std::sin(latRad);
    uint8_t* rowOut = rgbaOut + (size_t)iy * (size_t)dstW * 4;

    for (int ix = 0; ix < dstW; ix++) {
      const double px = cLat * cLonP[ix];
      const double pz = cLat * sLonP[ix];

      double a0 = 0.0, a1 = 0.0, a2 = 0.0, a3 = 0.0, d1 = 0.0;
      double b0 = 0.0, b1 = 0.0, b2 = 0.0, b3 = 0.0, d2 = 0.0;

      for (int i = 0; i < sampleCount; i++) {
        double dot = px * sxP[i] + py * syP[i] + pz * szP[i];
        if (dot > 1.0) dot = 1.0;
        else if (dot < -1.0) dot = -1.0;
        const double ang = std::acos(dot);
        const double ang2 = ang * ang;
        const double w1 = std::exp(-ang2 * inv2s1);
        const double w2 = std::exp(-ang2 * inv2s2);
        const int idx4 = i * 4;

        a0 += w1 * valP[idx4 + 0];
        a1 += w1 * valP[idx4 + 1];
        a2 += w1 * valP[idx4 + 2];
        a3 += w1 * valP[idx4 + 3];
        d1 += w1;

        b0 += w2 * resP[idx4 + 0];
        b1 += w2 * resP[idx4 + 1];
        b2 += w2 * resP[idx4 + 2];
        b3 += w2 * resP[idx4 + 3];
        d2 += w2;
      }

      const double invD1 = d1 > 1e-12 ? (1.0 / d1) : 0.0;
      const double invD2 = d2 > 1e-12 ? (1.0 / d2) : 0.0;
      const double c0 = clamp01(a0 * invD1 + b0 * invD2);
      const double c1 = clamp01(a1 * invD1 + b1 * invD2);
      const double c2 = clamp01(a2 * invD1 + b2 * invD2);
      const double c3 = clamp01(a3 * invD1 + b3 * invD2);

      uint8_t* dst = rowOut + (size_t)ix * 4;
      dst[0] = (uint8_t)std::lround(c0 * 255.0);
      dst[1] = (uint8_t)std::lround(c1 * 255.0);
      dst[2] = (uint8_t)std::lround(c2 * 255.0);
      dst[3] = (uint8_t)std::lround(c3 * 255.0);
    }
  }, cancel);
}

} // namespace bake
