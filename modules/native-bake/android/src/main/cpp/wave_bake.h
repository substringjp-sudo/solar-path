// wave_bake.h — 3D 구름 파동장 원시 볼륨(packed float32 n*n*(nz+1)) C++ 멀티스레드 생성.
// skyWorklet.ts / cloudWave.ts createWaveRowEval 과 비트/바이트 동일.
#pragma once
#include <cmath>
#include <cstdint>
#include <vector>
#include "parallel.h"

namespace bake {

// modes 레이아웃:
//   [0 .. nWarp*9)                 : m=0..nWarp-1 의 [kx, ky, kz, ph, amp, phWarp, ex, ey, ez]
//   [nWarp*9 .. nWarp*9 + (nAll-nWarp)*5) : m=nWarp..nAll-1 의 [kx, ky, kz, ph, amp]
inline void waveRaw(
    int n, int nz, double half, double zb, double zMin, double zMax,
    int nWarp, int nAll, const double* modes, float* packed) {
  int n2 = n * n;
  double spanXY = 2.0 * half;
  double dx = spanXY / n;
  double x0 = -half + 0.5 * dx;
  double invN = 1.0 / n;
  double invNz = 1.0 / nz;
  double spanZ = zMax - zMin;

  std::vector<double> wKx(nAll), wKy(nAll), wKz(nAll), wPh(nAll), wAmp(nAll);
  std::vector<double> wPhWarp(nWarp), wEx(nWarp), wEy(nWarp), wEz(nWarp);
  const double* p = modes;
  for (int m = 0; m < nWarp; m++, p += 9) {
    wKx[m] = p[0]; wKy[m] = p[1]; wKz[m] = p[2]; wPh[m] = p[3]; wAmp[m] = p[4];
    wPhWarp[m] = p[5]; wEx[m] = p[6]; wEy[m] = p[7]; wEz[m] = p[8];
  }
  for (int m = nWarp; m < nAll; m++, p += 5) {
    wKx[m] = p[0]; wKy[m] = p[1]; wKz[m] = p[2]; wPh[m] = p[3]; wAmp[m] = p[4];
  }

  std::vector<double> warpCosD(nWarp), warpSinD(nWarp);
  for (int m = 0; m < nWarp; m++) {
    double d = wKx[m] * dx;
    warpCosD[m] = std::cos(d);
    warpSinD[m] = std::sin(d);
  }
  std::vector<double> bigCosD(nAll), bigSinD(nAll);
  for (int m = 0; m < nAll; m++) {
    double d = wKx[m] * dx;
    bigCosD[m] = std::cos(d);
    bigSinD[m] = std::sin(d);
  }

  int totalRows = (nz + 1) * n;
  parallelFor(totalRows, [&](int rowIdx) {
    double y, z;
    size_t dstOff;
    if (rowIdx < n) {
      int iy = rowIdx;
      y = -half + (iy + 0.5) * invN * spanXY;
      z = zb;
      dstOff = (size_t)iy * n;
    } else {
      int rem = rowIdx - n;
      int iz = rem / n;
      int iy = rem % n;
      y = -half + (iy + 0.5) * invN * spanXY;
      z = zMin + (iz + 0.5) * invNz * spanZ;
      dstOff = (size_t)n2 + (size_t)iz * n2 + (size_t)iy * n;
    }

    // 스레드 지역 행 버퍼 (n <= 256 규모라 스택/소형 vector 로 안전)
    double wxRow[512], wyRow[512], wzRow[512], fRow[512];
    std::vector<double> dynBuf;
    double *wx = wxRow, *wy = wyRow, *wz = wzRow, *fr = fRow;
    if (n > 512) {
      dynBuf.resize((size_t)n * 4);
      wx = dynBuf.data();
      wy = wx + n;
      wz = wy + n;
      fr = wz + n;
    }
    for (int ix = 0; ix < n; ix++) { wx[ix] = 0.0; wy[ix] = 0.0; wz[ix] = 0.0; }

    for (int m = 0; m < nWarp; m++) {
      double ang0 = wKx[m] * x0 + wKy[m] * y + wKz[m] * z + wPhWarp[m];
      double s = std::sin(ang0), c = std::cos(ang0);
      double cd = warpCosD[m], sd = warpSinD[m];
      double ex = wEx[m], ey = wEy[m], ez = wEz[m];
      for (int ix = 0; ix < n; ix++) {
        wx[ix] += s * ex;
        wy[ix] += s * ey;
        wz[ix] += s * ez;
        double ns = s * cd + c * sd;
        c = c * cd - s * sd;
        s = ns;
      }
    }
    for (int ix = 0; ix < n; ix++) fr[ix] = 0.0;
    for (int m = 0; m < nAll; m++) {
      double kx = wKx[m], ky = wKy[m], kz = wKz[m], amp = wAmp[m];
      double cd = bigCosD[m], sd = bigSinD[m];
      double p0 = kx * x0 + ky * y + kz * z + wPh[m];
      double c = std::cos(p0), s = std::sin(p0);
      for (int ix = 0; ix < n; ix++) {
        double eps = kx * wx[ix] + ky * wy[ix] + kz * wz[ix];
        double eps2 = eps * eps;
        fr[ix] += amp * ((1.0 - 0.5 * eps2) * c - eps * (1.0 - 0.16666667 * eps2) * s);
        double nc = c * cd - s * sd;
        s = s * cd + c * sd;
        c = nc;
      }
    }
    for (int ix = 0; ix < n; ix++) packed[dstOff + ix] = (float)fr[ix];
  });
}

}  // namespace bake
