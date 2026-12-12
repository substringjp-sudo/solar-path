#pragma once
// 광역 3D 과장 지형(SatelliteBridge) 메시 굽기 커널 (C++17 멀티스레드).
// Terrarium RGBA8 DEM 버퍼(R*256 + G + B/256 - 32768)를 4점 개별 디코드 후 쌍선형 보간하여
// 과장 고도 + 지구 곡률 낙차 + 중심차분 법선을 한 번에 생성합니다.
// 출력: packed float32[vertCount * 9] = pos(3) | norm(3) | uv(2) | elevM(1).

#include <algorithm>
#include <cmath>
#include <cstdint>
#include "parallel.h"

namespace bake {

inline double decodeTerrariumTexel(const uint8_t* rgba, int w, int h, int x, int y) {
  int cx = x < 0 ? 0 : (x >= w ? w - 1 : x);
  int cy = y < 0 ? 0 : (y >= h ? h - 1 : y);
  size_t off = ((size_t)cy * w + cx) * 4;
  uint8_t a = rgba[off + 3];
  uint8_t r = rgba[off + 0];
  uint8_t g = rgba[off + 1];
  uint8_t b = rgba[off + 2];
  if (a < 128 || (r == 0 && g == 0 && b == 0)) return 0.0;
  return (double)r * 256.0 + (double)g + (double)b / 256.0 - 32768.0;
}

inline double sampleTerrariumBilinear(const uint8_t* rgba, int w, int h, double u, double v) {
  if (!rgba || w <= 0 || h <= 0) return 0.0;
  double uc = u < 0.0 ? 0.0 : (u > 1.0 ? 1.0 : u);
  double vc = v < 0.0 ? 0.0 : (v > 1.0 ? 1.0 : v);
  double fx = uc * (double)(w - 1);
  double fy = vc * (double)(h - 1);
  int x0 = (int)std::floor(fx);
  int y0 = (int)std::floor(fy);
  int x1 = std::min(x0 + 1, w - 1);
  int y1 = std::min(y0 + 1, h - 1);
  double tx = fx - (double)x0;
  double ty = fy - (double)y0;
  double h00 = decodeTerrariumTexel(rgba, w, h, x0, y0);
  double h10 = decodeTerrariumTexel(rgba, w, h, x1, y0);
  double h01 = decodeTerrariumTexel(rgba, w, h, x0, y1);
  double h11 = decodeTerrariumTexel(rgba, w, h, x1, y1);
  double top = h00 + (h10 - h00) * tx;
  double bot = h01 + (h11 - h01) * tx;
  return top + (bot - top) * ty;
}

/**
 * 광역 3D 지형 메시 생성:
 * - gridW × gridH 정점 격자 (+X 동, +Z 남, +Y 상공; 단위 km)
 * - spanKm: 격자 전체 가로·세로 지상 폭(km)
 * - vertExag: 고도 과장 배율 (예: 6.0 ~ 12.0)
 * - curvatureStrength: 지구 곡률 낙차 강도 (1.0 = 실제 지구 반지름 6371km)
 * - demW, demH, demRgba: Terrarium RGBA8 버퍼 (없으면 0m 평면)
 * - outPacked: float32[vertCount * 9] (pos3, norm3, uv2, elev1)
 */
inline bool buildRegionalTerrainMeshCpp(
    int gridW, int gridH,
    double spanKm, double vertExag, double curvatureStrength,
    int demW, int demH, const uint8_t* demRgba,
    float* outPacked) {
  if (gridW < 2 || gridH < 2 || !outPacked || spanKm <= 0.0) return false;
  const size_t vertCount = (size_t)gridW * gridH;
  float* posOut = outPacked;
  float* normOut = posOut + vertCount * 3;
  float* uvOut = normOut + vertCount * 3;
  float* elevOut = uvOut + vertCount * 2;

  const double invW = 1.0 / (double)(gridW - 1);
  const double invH = 1.0 / (double)(gridH - 1);
  const double inv2R = curvatureStrength / (2.0 * 6371.0);
  const double exagKmPerM = vertExag * 0.001;
  const bool hasDem = (demRgba != nullptr && demW > 0 && demH > 0);

  // Pass 1: 정점 좌표·UV·고도 병렬 계산
  parallelFor(gridH, [&](int iy) {
    const double v = (double)iy * invH;
    const double zKm = (v - 0.5) * spanKm;
    const double z2 = zKm * zKm;
    const size_t rowBase = (size_t)iy * gridW;
    for (int ix = 0; ix < gridW; ix++) {
      const double u = (double)ix * invW;
      const double xKm = (u - 0.5) * spanKm;
      const double rawElevM = hasDem ? sampleTerrariumBilinear(demRgba, demW, demH, u, v) : 0.0;
      // 해저 수심은 지형 과장을 4%로 눌러 해수면이 깔끔하게 평탄하도록 유지
      const double effElevM = rawElevM >= 0.0 ? rawElevM : rawElevM * 0.04;
      const double curvDropKm = (xKm * xKm + z2) * inv2R;
      const double yKm = effElevM * exagKmPerM - curvDropKm;

      const size_t idx = rowBase + (size_t)ix;
      posOut[idx * 3 + 0] = (float)xKm;
      posOut[idx * 3 + 1] = (float)yKm;
      posOut[idx * 3 + 2] = (float)zKm;
      uvOut[idx * 2 + 0] = (float)u;
      uvOut[idx * 2 + 1] = (float)v;
      elevOut[idx] = (float)rawElevM;
    }
  });

  // Pass 2: 중심차분 표면 법선 병렬 계산 (cross(dP/dz, dP/dx) → +Y 위쪽)
  parallelFor(gridH, [&](int iy) {
    const int ym = iy > 0 ? iy - 1 : 0;
    const int yp = iy < gridH - 1 ? iy + 1 : gridH - 1;
    const size_t rowBase = (size_t)iy * gridW;
    const size_t rowM = (size_t)ym * gridW;
    const size_t rowP = (size_t)yp * gridW;
    for (int ix = 0; ix < gridW; ix++) {
      const int xm = ix > 0 ? ix - 1 : 0;
      const int xp = ix < gridW - 1 ? ix + 1 : gridW - 1;

      const size_t iL = rowBase + (size_t)xm;
      const size_t iR = rowBase + (size_t)xp;
      const size_t iU = rowM + (size_t)ix;
      const size_t iD = rowP + (size_t)ix;

      const double dxX = (double)posOut[iR * 3 + 0] - (double)posOut[iL * 3 + 0];
      const double dxY = (double)posOut[iR * 3 + 1] - (double)posOut[iL * 3 + 1];
      const double dxZ = (double)posOut[iR * 3 + 2] - (double)posOut[iL * 3 + 2];

      const double dzX = (double)posOut[iD * 3 + 0] - (double)posOut[iU * 3 + 0];
      const double dzY = (double)posOut[iD * 3 + 1] - (double)posOut[iU * 3 + 1];
      const double dzZ = (double)posOut[iD * 3 + 2] - (double)posOut[iU * 3 + 2];

      // cross(dZ, dX)
      double nx = dzY * dxZ - dzZ * dxY;
      double ny = dzZ * dxX - dzX * dxZ;
      double nz = dzX * dxY - dzY * dxX;
      double len = std::sqrt(nx * nx + ny * ny + nz * nz);
      if (len > 1e-12) {
        double invL = 1.0 / len;
        nx *= invL;
        ny *= invL;
        nz *= invL;
      } else {
        nx = 0.0; ny = 1.0; nz = 0.0;
      }

      const size_t idx = rowBase + (size_t)ix;
      normOut[idx * 3 + 0] = (float)nx;
      normOut[idx * 3 + 1] = (float)ny;
      normOut[idx * 3 + 2] = (float)nz;
    }
  });

  return true;
}

} // namespace bake
