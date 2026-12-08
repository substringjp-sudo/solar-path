#pragma once
// 우주/지구본 모드(EarthGlobeGL.tsx) 무거운 CPU 연산 C++ 멀티스레드 구현:
// 1. buildNightTextureRgba: NASA 야경 지도 → 2048×1024 RGBA8 다운샘플링(0.6*max + 0.4*avg)
// 2. buildEarthTerrainMesh: 65,341 정점 구면 DEM 쌍선형 변위 + 정점 법선 계산

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>
#include "parallel.h"

namespace bake {

static void buildNightTextureRgba(
    int srcW, int srcH, int dstW, int dstH,
    const uint8_t* srcData, uint8_t* rgbaOut) {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0 || !srcData || !rgbaOut) return;
  const double sx = (double)srcW / (double)dstW;
  const double sy = (double)srcH / (double)dstH;
  parallelFor(dstH, [&](int y) {
    int y0 = std::min(srcH - 1, (int)std::floor(y * sy));
    int y1 = std::min(srcH - 1, std::max(y0, (int)std::ceil((y + 1) * sy) - 1));
    uint8_t* outRow = rgbaOut + (size_t)y * dstW * 4;
    for (int x = 0; x < dstW; x++) {
      int x0 = std::min(srcW - 1, (int)std::floor(x * sx));
      int x1 = std::min(srcW - 1, std::max(x0, (int)std::ceil((x + 1) * sx) - 1));
      int mx = 0, sum = 0, n = 0;
      for (int yy = y0; yy <= y1; yy++) {
        const uint8_t* row = srcData + (size_t)yy * srcW;
        for (int xx = x0; xx <= x1; xx++) {
          int v = row[xx];
          if (v > mx) mx = v;
          sum += v;
          n++;
        }
      }
      int v = (int)std::llround(0.6 * mx + 0.4 * ((double)sum / std::max(1, n)));
      if (v < 0) v = 0;
      else if (v > 255) v = 255;
      size_t dst = (size_t)x * 4;
      outRow[dst] = (uint8_t)v;
      outRow[dst + 1] = (uint8_t)v;
      outRow[dst + 2] = (uint8_t)v;
      outRow[dst + 3] = 255;
    }
  });
}

static inline double sampleLandSdfCpp(
    const uint8_t* lmRgba, int lmW, int lmH, double lonRad, double latRad) {
  constexpr double PI = 3.14159265358979323846;
  constexpr double TWO_PI = PI * 2.0;
  double u = std::fmod(lonRad / TWO_PI + 0.5, 1.0);
  if (u < 0.0) u += 1.0;
  double v = std::max(0.0, std::min(1.0, 0.5 - latRad / PI));
  int x = std::min(lmW - 1, std::max(0, (int)std::floor(u * lmW)));
  int y = std::min(lmH - 1, std::max(0, (int)std::floor(v * lmH)));
  return lmRgba[((size_t)y * lmW + x) * 4] / 255.0;
}

static inline double sampleEarthElevCpp(
    const float* demElev, int demW, int demH,
    const uint8_t* lmRgba, int lmW, int lmH,
    double lonRad, double latRad) {
  constexpr double PI = 3.14159265358979323846;
  constexpr double TWO_PI = PI * 2.0;
  double u = std::fmod(lonRad / TWO_PI + 0.5, 1.0);
  if (u < 0.0) u += 1.0;
  double latC = std::max(-1.48442, std::min(1.48442, latRad));
  double v = std::max(0.0, std::min(0.996, 0.5 - std::log(std::tan(PI * 0.25 + latC * 0.5)) / TWO_PI));

  double stX = u * demW - 0.5;
  double stY = v * demH - 0.5;
  int i0x = (int)std::floor(stX);
  int i0y = (int)std::floor(stY);
  double fx = stX - i0x;
  double fy = stY - i0y;

  int x0 = ((i0x % demW) + demW) % demW;
  int x1 = (x0 + 1) % demW;
  int y0 = std::max(0, std::min(demH - 1, i0y));
  int y1 = std::max(0, std::min(demH - 1, i0y + 1));

  double h00 = demElev[(size_t)y0 * demW + x0];
  double h10 = demElev[(size_t)y0 * demW + x1];
  double h01 = demElev[(size_t)y1 * demW + x0];
  double h11 = demElev[(size_t)y1 * demW + x1];
  double h = (h00 * (1.0 - fx) + h10 * fx) * (1.0 - fy) + (h01 * (1.0 - fx) + h11 * fx) * fy;

  if (latRad < -1.36) {
    double t = std::max(0.0, std::min(1.0, (-1.36 - latRad) / 0.10));
    double st = t * t * (3.0 - 2.0 * t);
    h = h * (1.0 - st) + 2200.0 * st;
  }

  if (lmRgba && lmW > 0 && lmH > 0) {
    double sdf = sampleLandSdfCpp(lmRgba, lmW, lmH, lonRad, latRad);
    h = sdf >= 0.5 ? std::max(h, 25.0) : std::min(h, -25.0);
  }
  return h;
}

// 지구본 지형 정점 변위 + 구면 법선 + 고도 속성 + 메시 정점 법선 일괄 계산.
static void buildEarthTerrainMeshCpp(
    int vertCount, int indexCount, double vertExag,
    int demW, int demH, const float* demElev,
    int lmW, int lmH, const uint8_t* lmRgba,
    const float* posIn, const uint32_t* idxIn,
    float* posOut, float* normOut, float* sphereNormOut, float* elevOut) {
  parallelFor(vertCount, [&](int i) {
    double x = posIn[i * 3];
    double y = posIn[i * 3 + 1];
    double z = posIn[i * 3 + 2];
    double len = std::sqrt(x * x + y * y + z * z);
    if (len == 0.0) len = 1.0;
    double nx = x / len, ny = y / len, nz = z / len;
    sphereNormOut[i * 3] = (float)nx;
    sphereNormOut[i * 3 + 1] = (float)ny;
    sphereNormOut[i * 3 + 2] = (float)nz;

    double latRad = std::asin(std::max(-1.0, std::min(1.0, ny)));
    double lonRad = std::atan2(nx, nz);
    double h = sampleEarthElevCpp(demElev, demW, demH, lmRgba, lmW, lmH, lonRad, latRad);
    elevOut[i] = (float)h;
    double disp = h > 0.0 ? (h / 6371000.0) * vertExag : 0.0;
    double r = 1.0 + disp;
    posOut[i * 3] = (float)(nx * r);
    posOut[i * 3 + 1] = (float)(ny * r);
    posOut[i * 3 + 2] = (float)(nz * r);
  });

  // Three.js BufferGeometry.computeVertexNormals() 와 동일(면 법선 누적 → 정규화)
  std::memset(normOut, 0, (size_t)vertCount * 3 * sizeof(float));
  for (int i = 0; i + 2 < indexCount; i += 3) {
    uint32_t a = idxIn[i], b = idxIn[i + 1], c = idxIn[i + 2];
    if (a >= (uint32_t)vertCount || b >= (uint32_t)vertCount || c >= (uint32_t)vertCount) continue;
    float ax = posOut[a * 3], ay = posOut[a * 3 + 1], az = posOut[a * 3 + 2];
    float bx = posOut[b * 3], by = posOut[b * 3 + 1], bz = posOut[b * 3 + 2];
    float cx = posOut[c * 3], cy = posOut[c * 3 + 1], cz = posOut[c * 3 + 2];
    float cbX = cx - bx, cbY = cy - by, cbZ = cz - bz;
    float abX = ax - bx, abY = ay - by, abZ = az - bz;
    float nx = cbY * abZ - cbZ * abY;
    float ny = cbZ * abX - cbX * abZ;
    float nz = cbX * abY - cbY * abX;
    normOut[a * 3] += nx; normOut[a * 3 + 1] += ny; normOut[a * 3 + 2] += nz;
    normOut[b * 3] += nx; normOut[b * 3 + 1] += ny; normOut[b * 3 + 2] += nz;
    normOut[c * 3] += nx; normOut[c * 3 + 1] += ny; normOut[c * 3 + 2] += nz;
  }
  parallelFor(vertCount, [&](int i) {
    float nx = normOut[i * 3], ny = normOut[i * 3 + 1], nz = normOut[i * 3 + 2];
    float len = std::sqrt(nx * nx + ny * ny + nz * nz);
    if (len > 1e-12f) {
      float inv = 1.0f / len;
      normOut[i * 3] = nx * inv;
      normOut[i * 3 + 1] = ny * inv;
      normOut[i * 3 + 2] = nz * inv;
    } else {
      normOut[i * 3] = sphereNormOut[i * 3];
      normOut[i * 3 + 1] = sphereNormOut[i * 3 + 1];
      normOut[i * 3 + 2] = sphereNormOut[i * 3 + 2];
    }
  });
}

} // namespace bake
