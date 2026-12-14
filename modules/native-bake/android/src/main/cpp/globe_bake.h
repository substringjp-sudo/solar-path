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

// 3. 전지구 대기 대순환 12개월 바람장 아틀라스 (1440×540 RGBA8, globalWindCirculation.ts 와 동일 수식)
static inline double windWrapLonDeg(double dlon) {
  double d = std::fmod(dlon + 180.0, 360.0);
  if (d < 0.0) d += 360.0;
  return d - 180.0;
}

static inline double windGauss(double x, double sigma) {
  double t = x / sigma;
  return std::exp(-0.5 * t * t);
}

static inline double windItczLatDeg(double lonDeg, double seasonNH) {
  double baseOceanItcz = 5.0 + 4.5 * seasonNH;
  double asiaMonsoonSector = windGauss(windWrapLonDeg(lonDeg - 95.0), 34.0);
  double africaSector = windGauss(windWrapLonDeg(lonDeg - 10.0), 22.0);
  double americaSector = windGauss(windWrapLonDeg(lonDeg + 82.0), 24.0);
  return baseOceanItcz +
         asiaMonsoonSector * (11.5 * seasonNH - 1.5) +
         africaSector * (6.5 * seasonNH + 2.0) +
         americaSector * (4.0 * seasonNH - 1.0);
}

struct WindActionCenter {
  double lat, lon, rxLon, ryLat, vMax, inflow;
};

static inline void buildMonthlyWindCenters(int monthIndex, double hadleyExpandDeg, WindActionCenter out[14]) {
  constexpr double PI = 3.14159265358979323846;
  double phase = ((monthIndex + 0.5 - 6.5) / 12.0) * 2.0 * PI;
  double seasonNH = std::cos(phase);
  double winterNH = std::max(0.0, -seasonNH);
  double summerNH = std::max(0.0, seasonNH);
  double winterSH = summerNH;
  double summerSH = winterNH;
  double nhSubtropShift = 4.5 * seasonNH + hadleyExpandDeg;
  double shSubtropShift = 4.0 * seasonNH - hadleyExpandDeg;

  out[0]  = { 31.0 + nhSubtropShift, -145.0 - 8.0 * seasonNH, 38.0 + 8.0 * summerNH, 16.0 + 3.0 * summerNH, -(7.5 + 4.5 * summerNH), -0.22 };
  out[1]  = { 32.0 + nhSubtropShift,  -36.0 - 6.0 * seasonNH, 30.0 + 6.0 * summerNH, 15.0 + 2.5 * summerNH, -(7.0 + 4.0 * summerNH), -0.22 };
  out[2]  = { 51.5 + 3.0 * seasonNH + hadleyExpandDeg * 0.7, 176.0 + 10.0 * seasonNH, 34.0, 14.5, 8.5 + 7.5 * winterNH, 0.28 };
  out[3]  = { 50.0 + 2.5 * seasonNH + hadleyExpandDeg * 0.7, -140.0, 24.0, 13.0, 7.5 + 4.5 * winterNH, 0.26 };
  out[4]  = { 61.0 + 2.0 * seasonNH + hadleyExpandDeg * 0.6,  -28.0, 28.0, 13.5, 8.5 + 6.8 * winterNH, 0.28 };
  out[5]  = { 49.0, 96.0, 28.0, 14.0, -8.5 * winterNH, -0.32 };
  out[6]  = { 24.0 + hadleyExpandDeg * 0.5, 82.0, 32.0, 12.5, 8.0 * summerNH, 0.35 };
  out[7]  = { -28.5 + shSubtropShift, -105.0, 36.0 + 5.0 * summerSH, 15.5, -(8.0 + 3.0 * summerSH), -0.22 };
  out[8]  = { -26.5 + shSubtropShift,  -14.0, 26.0, 14.5, -(7.5 + 2.5 * summerSH), -0.22 };
  out[9]  = { -30.0 + shSubtropShift,   74.0, 30.0, 14.5, -(8.5 + 3.5 * winterSH), -0.22 };
  out[10] = { -56.0 - hadleyExpandDeg * 0.6,   25.0 + monthIndex * 12.0, 28.0, 12.0,  9.5 + 3.5 * winterSH, 0.25 };
  out[11] = { -57.5 - hadleyExpandDeg * 0.6,  118.0 + monthIndex * 12.0, 28.0, 12.0,  9.5 + 3.5 * winterSH, 0.25 };
  out[12] = { -56.5 - hadleyExpandDeg * 0.6, -152.0 + monthIndex * 12.0, 30.0, 12.5, 10.0 + 3.5 * winterSH, 0.25 };
  out[13] = { -58.0 - hadleyExpandDeg * 0.6,  -58.0 + monthIndex * 12.0, 28.0, 12.0,  9.5 + 3.5 * winterSH, 0.25 };
}

static void buildGlobalWindAtlasRgba(int year, uint8_t* rgbaOut) {
  if (!rgbaOut) return;
  constexpr int CELL_W = 360;
  constexpr int CELL_H = 180;
  constexpr int COLS = 4;
  constexpr int ATLAS_W = CELL_W * COLS; // 1440
  constexpr double PI = 3.14159265358979323846;
  constexpr double DEG2RAD = PI / 180.0;

  double clampedYear = std::max(1960.0, std::min(2100.0, (double)year));
  double decadesSince1980 = (clampedYear - 1980.0) / 10.0;
  double hadleyExpandDeg = decadesSince1980 * 0.55;
  double monsoonBoost = 1.0 + std::max(-0.08, std::min(0.35, decadesSince1980 * 0.045));
  double rossbyAmpBoost = 1.0 + std::max(-0.05, std::min(0.30, decadesSince1980 * 0.038));

  WindActionCenter allCenters[12][14];
  double seasonNHArr[12], winterNHArr[12], summerNHArr[12];
  for (int m = 0; m < 12; m++) {
    double phase = ((m + 0.5 - 6.5) / 12.0) * 2.0 * PI;
    seasonNHArr[m] = std::cos(phase);
    winterNHArr[m] = std::max(0.0, -seasonNHArr[m]);
    summerNHArr[m] = std::max(0.0, seasonNHArr[m]);
    buildMonthlyWindCenters(m, hadleyExpandDeg, allCenters[m]);
  }

  parallelFor(12 * CELL_H, [&](int taskIdx) {
    int m = taskIdx / CELL_H;
    int iy = taskIdx % CELL_H;
    int cellCol = m % COLS;
    int cellRow = m / COLS;
    int xOffset = cellCol * CELL_W;
    int yOffset = cellRow * CELL_H;
    double seasonNH = seasonNHArr[m];
    double winterNH = winterNHArr[m];
    double summerNH = summerNHArr[m];
    const WindActionCenter* centers = allCenters[m];

    double latDeg = 90.0 - (iy + 0.5);
    double nhSubtropLat = 29.0 + 4.5 * seasonNH + hadleyExpandDeg;
    double shSubtropLat = -28.5 + 3.8 * seasonNH - hadleyExpandDeg;
    double nhJetLat = 45.5 + 5.5 * seasonNH + hadleyExpandDeg;
    double shJetLat = -48.5 + 3.0 * seasonNH - hadleyExpandDeg;
    double nhJetEnv = windGauss(latDeg - nhJetLat, 13.5);
    double shJetEnv = windGauss(latDeg - shJetLat, 13.5);
    double uWesterly = (13.2 + 4.8 * winterNH) * nhJetEnv + (15.8 + 2.8 * summerNH) * shJetEnv;
    double vFerrel = 1.6 * nhJetEnv - 1.6 * shJetEnv;
    double nhPolarEnv = windGauss(latDeg - 74.0, 9.5);
    double shPolarEnv = windGauss(latDeg + 73.0, 9.5);
    double uPolar = -5.2 * (nhPolarEnv + shPolarEnv);
    double vPolar = -1.2 * nhPolarEnv + 1.2 * shPolarEnv;
    double hemiSign = latDeg >= 0.0 ? 1.0 : -1.0;

    size_t rowBase = (size_t)(yOffset + iy) * ATLAS_W;
    for (int ix = 0; ix < CELL_W; ix++) {
      double lonDeg = -180.0 + (ix + 0.5);
      double itczLat = windItczLatDeg(lonDeg, seasonNH);
      double dLatItcz = latDeg - itczLat;

      double tradeEnvNH = latDeg >= itczLat - 4.0
          ? windGauss(latDeg - 0.5 * (itczLat + nhSubtropLat), 0.55 * (nhSubtropLat - itczLat))
          : 0.0;
      double tradeEnvSH = latDeg <= itczLat + 4.0
          ? windGauss(latDeg - 0.5 * (itczLat + shSubtropLat), 0.55 * (itczLat - shSubtropLat))
          : 0.0;
      double uTrade = -(8.8 + 1.8 * winterNH) * tradeEnvNH - (9.4 + 1.8 * summerNH) * tradeEnvSH;
      double dItczNorm = dLatItcz / 24.0;
      double vHadley = -3.8 * std::tanh(dLatItcz / 7.5) * std::exp(-(dItczNorm * dItczNorm));

      double u = uTrade + uWesterly + uPolar;
      double v = vHadley + vFerrel + vPolar;

      double lonRad = lonDeg * DEG2RAD;
      double nhWave = (std::sin(2.0 * lonRad - 0.8 + seasonNH * 0.35) * 0.55 +
                       std::cos(3.0 * lonRad + 1.15 - seasonNH * 0.4) * 0.65 +
                       std::sin(4.0 * lonRad - 0.45) * 0.32) *
                      (3.8 + 2.4 * winterNH) * rossbyAmpBoost * nhJetEnv;
      double shWave = (std::sin(3.0 * lonRad + 0.6 - seasonNH * 0.3) * 0.55 +
                       std::cos(4.0 * lonRad - 1.1 + seasonNH * 0.4) * 0.62) *
                      4.6 * rossbyAmpBoost * shJetEnv;
      v += nhWave + shWave;

      for (int i = 0; i < 14; i++) {
        const auto& c = centers[i];
        if (std::abs(c.vMax) < 0.05) continue;
        double dx = windWrapLonDeg(lonDeg - c.lon) / c.rxLon;
        double dy = (latDeg - c.lat) / c.ryLat;
        double r2 = dx * dx + dy * dy;
        if (r2 > 5.5) continue;
        double r = std::sqrt(r2 + 0.08);
        double env = (r / 0.85) * std::exp(-0.55 * r2);
        double tx = -dy / r;
        double ty = dx / r;
        double rot = c.vMax * hemiSign * env;
        double radIn = -c.inflow * std::abs(c.vMax) * env;
        u += rot * tx + radIn * (dx / r);
        v += rot * ty + radIn * (dy / r);
      }

      if (summerNH > 0.05) {
        double somaliJet = windGauss(windWrapLonDeg(lonDeg - 56.0), 12.0) * windGauss(latDeg - 6.0, 11.0) * summerNH * monsoonBoost;
        u += 7.5 * somaliJet;
        v += 9.5 * somaliJet;
        double southAsiaSw = windGauss(windWrapLonDeg(lonDeg - 82.0), 24.0) * windGauss(latDeg - 15.0, 10.0) * summerNH * monsoonBoost;
        u += 9.2 * southAsiaSw;
        v += 4.8 * southAsiaSw;
        double eastAsiaSw = windGauss(windWrapLonDeg(lonDeg - 122.0), 18.0) * windGauss(latDeg - 26.0, 12.0) * summerNH * monsoonBoost;
        u += 5.2 * eastAsiaSw;
        v += 6.4 * eastAsiaSw;
      }

      if (winterNH > 0.05) {
        double eastAsiaWinter = windGauss(windWrapLonDeg(lonDeg - 124.0), 18.0) * windGauss(latDeg - 34.0, 12.0) * winterNH * monsoonBoost;
        u += 5.5 * eastAsiaWinter;
        v -= 6.8 * eastAsiaWinter;
        double scsNeMonsoon = windGauss(windWrapLonDeg(lonDeg - 114.0), 16.0) * windGauss(latDeg - 12.0, 10.0) * winterNH * monsoonBoost;
        u -= 6.5 * scsNeMonsoon;
        v -= 5.8 * scsNeMonsoon;
        double ausNwMonsoon = windGauss(windWrapLonDeg(lonDeg - 128.0), 22.0) * windGauss(latDeg + 11.0, 8.0) * winterNH * monsoonBoost;
        u += 6.8 * ausNwMonsoon;
        v -= 4.2 * ausNwMonsoon;
      }

      double spd = std::hypot(u, v);
      int rByte = (int)std::floor((spd / 25.0) * 255.0 + 0.5);
      int gByte = (int)std::floor((0.5 + u / 50.0) * 255.0 + 0.5);
      int bByte = (int)std::floor((0.5 + v / 50.0) * 255.0 + 0.5);
      rByte = std::max(0, std::min(255, rByte));
      gByte = std::max(0, std::min(255, gByte));
      bByte = std::max(0, std::min(255, bByte));

      size_t dst = (rowBase + (size_t)(xOffset + ix)) * 4;
      rgbaOut[dst] = (uint8_t)rByte;
      rgbaOut[dst + 1] = (uint8_t)gByte;
      rgbaOut[dst + 2] = (uint8_t)bByte;
      rgbaOut[dst + 3] = 255;
    }
  });
}

} // namespace bake
