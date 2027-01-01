#pragma once
/**
 * far_horizon_bake.h — 초원거리 지평선(15~150 km) 로그 간격 DEM 레이마칭 커널.
 * `src/utils/terrain/farHorizonScanner.ts` 의 `raymarchRing`을 C++17(Android JNI / Web WASM)로 이관.
 *
 * 입력 바이너리 (LE, 8B 정렬 헤더):
 *   int32[6]   : z, azBins, activeCount, tileCount, bandCount, recordBands(0/1)
 *   float64[8] : latDeg, lonDeg, minDistM, maxDistM, stepRatio, hCamMaxM, hCamRefM, earthRadiusEffM
 *   int32[activeCount]          : activeIndices
 *   float32[bandCount * 2]      : [minDistKm, maxDistKm] * bandCount
 *   float32[azBins]             : occluderAngleRad (in)
 *   float32[bandCount * azBins] : bandBestAngles (in)
 *   tileCount × (int32 tx, int32 ty, uint8[256*256*4] rgba)
 *
 * 출력 바이너리 (LE):
 *   float32[azBins]                  : occluderAngleRad (out)
 *   float32[bandCount * azBins]      : bandBestAngles (out)
 *   bandCount × 4 × float32[azBins]  : elevM, distM, gradE, gradS (미갱신 칸은 elevM = -9999)
 */
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <unordered_map>
#include <vector>
#include "parallel.h"

namespace bake {

namespace far_horizon_detail {

constexpr int kTilePx = 256;
constexpr double kDeg2Rad = 3.14159265358979323846 / 180.0;
constexpr double kEarthRadiusM = 6371000.0;
constexpr double kEverestUpperM = 8900.0;
constexpr double kMinLandElevM = 1.5;

inline uint64_t tileKey(int tx, int ty) {
  return (static_cast<uint64_t>(static_cast<uint32_t>(tx)) << 32) | static_cast<uint32_t>(ty);
}

inline bool samplePixelRaw(
    const std::unordered_map<uint64_t, const uint8_t*>& tiles,
    int nTiles, int gx, int gy, double& outM) {
  const int ty = (gy >= 0) ? (gy / kTilePx) : ((gy - kTilePx + 1) / kTilePx);
  if (ty < 0 || ty >= nTiles) return false;
  int tx = (gx >= 0) ? (gx / kTilePx) : ((gx - kTilePx + 1) / kTilePx);
  tx = ((tx % nTiles) + nTiles) % nTiles;
  auto it = tiles.find(tileKey(tx, ty));
  if (it == tiles.end()) return false;
  const uint8_t* d = it->second;
  const int lx = ((gx % kTilePx) + kTilePx) % kTilePx;
  const int ly = gy - ty * kTilePx;
  const size_t o = (static_cast<size_t>(ly) * kTilePx + static_cast<size_t>(lx)) * 4;
  outM = static_cast<double>(d[o]) * 256.0 + static_cast<double>(d[o + 1]) + static_cast<double>(d[o + 2]) / 256.0 - 32768.0;
  return true;
}

inline bool sampleDespiked(
    const std::unordered_map<uint64_t, const uint8_t*>& tiles,
    int nTiles, double lonDeg, double latDeg,
    double& outElev, float& outGradE, float& outGradS) {
  const double clampedLat = std::max(-85.05112878, std::min(85.05112878, latDeg));
  const double latRad = clampedLat * kDeg2Rad;
  const double tfx = ((lonDeg + 180.0) / 360.0) * nTiles;
  const double tfy = (1.0 - std::log(std::tan(latRad) + 1.0 / std::cos(latRad)) / 3.14159265358979323846) * 0.5 * nTiles;
  const double pxF = tfx * kTilePx - 0.5;
  const double pyF = tfy * kTilePx - 0.5;
  const int x0 = static_cast<int>(std::floor(pxF));
  const int y0 = static_cast<int>(std::floor(pyF));
  const double ax = pxF - x0;
  const double ay = pyF - y0;

  double p00, p10, p01, p11;
  if (!samplePixelRaw(tiles, nTiles, x0, y0, p00)) return false;
  if (!samplePixelRaw(tiles, nTiles, x0 + 1, y0, p10)) return false;
  if (!samplePixelRaw(tiles, nTiles, x0, y0 + 1, p01)) return false;
  if (!samplePixelRaw(tiles, nTiles, x0 + 1, y0 + 1, p11)) return false;

  auto max3 = [](double a, double b, double c) { return std::max(a, std::max(b, c)); };
  const double m00 = max3(p10, p01, p11);
  const double m10 = max3(p00, p01, p11);
  const double m01 = max3(p00, p10, p11);
  const double m11 = max3(p00, p10, p01);
  const double c00 = (p00 - m00 > 180.0) ? m00 : p00;
  const double c10 = (p10 - m10 > 180.0) ? m10 : p10;
  const double c01 = (p01 - m01 > 180.0) ? m01 : p01;
  const double c11 = (p11 - m11 > 180.0) ? m11 : p11;

  outElev = c00 * (1.0 - ax) * (1.0 - ay) + c10 * ax * (1.0 - ay) + c01 * (1.0 - ax) * ay + c11 * ax * ay;
  const double pxMeters = std::max(10.0, (40075016.686 * std::cos(latDeg * kDeg2Rad)) / (static_cast<double>(nTiles) * kTilePx));
  outGradE = static_cast<float>(((c10 - c00) * (1.0 - ay) + (c11 - c01) * ay) / pxMeters);
  outGradS = static_cast<float>(((c01 - c00) * (1.0 - ax) + (c11 - c10) * ax) / pxMeters);
  return true;
}

}  // namespace far_horizon_detail

static inline std::vector<uint8_t> raymarchFarHorizonRingCpp(const uint8_t* in, size_t len) {
  using namespace far_horizon_detail;
  constexpr size_t kHeadBytes = 6 * 4 + 8 * 8;
  if (!in || len < kHeadBytes) return {};

  int32_t iv[6];
  double sc[8];
  std::memcpy(iv, in, 24);
  std::memcpy(sc, in + 24, 64);

  const int z = iv[0];
  const int azBins = iv[1];
  const int activeCount = iv[2];
  const int tileCount = iv[3];
  const int bandCount = iv[4];
  const bool recordBands = iv[5] != 0;

  if (z < 1 || z > 15 || azBins <= 0 || azBins > 16384 || activeCount <= 0 || activeCount > azBins ||
      tileCount <= 0 || bandCount < 0 || bandCount > 8) {
    return {};
  }

  const double latDeg = sc[0], lonDeg = sc[1], minDistM = sc[2], maxDistM = sc[3];
  const double stepRatio = sc[4], hCamMaxM = sc[5], hCamRefM = sc[6], earthRadiusEffM = sc[7];
  if (stepRatio <= 1.0001 || maxDistM <= minDistM || earthRadiusEffM <= 1e5) return {};

  size_t off = kHeadBytes;
  const size_t activeBytes = static_cast<size_t>(activeCount) * 4;
  const size_t bandRangeBytes = static_cast<size_t>(bandCount) * 8;
  const size_t occBytes = static_cast<size_t>(azBins) * 4;
  const size_t bestBytes = static_cast<size_t>(bandCount) * static_cast<size_t>(azBins) * 4;
  constexpr size_t kTileBytes = static_cast<size_t>(kTilePx) * kTilePx * 4;
  const size_t tilesTotalBytes = static_cast<size_t>(tileCount) * (8 + kTileBytes);
  if (off + activeBytes + bandRangeBytes + occBytes + bestBytes + tilesTotalBytes > len) return {};

  std::vector<int32_t> activeIndices(activeCount);
  std::memcpy(activeIndices.data(), in + off, activeBytes);
  off += activeBytes;

  std::vector<float> bandRanges(static_cast<size_t>(bandCount) * 2);
  if (bandRangeBytes > 0) std::memcpy(bandRanges.data(), in + off, bandRangeBytes);
  off += bandRangeBytes;

  std::vector<float> occOut(azBins);
  std::memcpy(occOut.data(), in + off, occBytes);
  off += occBytes;

  std::vector<float> bestOut(static_cast<size_t>(bandCount) * static_cast<size_t>(azBins));
  if (bestBytes > 0) std::memcpy(bestOut.data(), in + off, bestBytes);
  off += bestBytes;

  std::unordered_map<uint64_t, const uint8_t*> tiles;
  tiles.reserve(static_cast<size_t>(tileCount) * 2);
  for (int t = 0; t < tileCount; t++) {
    int32_t tx = 0, ty = 0;
    std::memcpy(&tx, in + off, 4);
    std::memcpy(&ty, in + off + 4, 4);
    off += 8;
    tiles[tileKey(tx, ty)] = in + off;
    off += kTileBytes;
  }

  std::vector<double> dists;
  for (double d = minDistM; d < maxDistM; d *= stepRatio) dists.push_back(d);
  dists.push_back(maxDistM);

  std::vector<int8_t> distBandIdx(dists.size(), -1);
  if (recordBands && bandCount > 0) {
    for (size_t s = 0; s < dists.size(); s++) {
      const double km = dists[s] * 0.001;
      for (int b = 0; b < bandCount; b++) {
        if (km >= bandRanges[b * 2] && km <= bandRanges[b * 2 + 1] + 0.01) {
          distBandIdx[s] = static_cast<int8_t>(b);
          break;
        }
      }
    }
  }

  const size_t bandStride = static_cast<size_t>(azBins);
  const size_t outFloats = bandStride + static_cast<size_t>(bandCount) * bandStride * 5;
  std::vector<uint8_t> out(outFloats * sizeof(float));
  float* outF = reinterpret_cast<float*>(out.data());
  float* outOcc = outF;
  float* outBest = outOcc + bandStride;
  float* outBands = outBest + static_cast<size_t>(bandCount) * bandStride;

  std::memcpy(outOcc, occOut.data(), occBytes);
  if (bestBytes > 0) std::memcpy(outBest, bestOut.data(), bestBytes);
  for (int b = 0; b < bandCount; b++) {
    float* bBase = outBands + static_cast<size_t>(b) * 4 * bandStride;
    std::fill(bBase, bBase + bandStride, -9999.0f);
    std::memset(bBase + bandStride, 0, 3 * bandStride * sizeof(float));
  }

  const double lat1Rad = latDeg * kDeg2Rad;
  const double lon1Rad = lonDeg * kDeg2Rad;
  const double sinLat1 = std::sin(lat1Rad);
  const double cosLat1 = std::cos(lat1Rad);
  const double invTwoR = 1.0 / (2.0 * earthRadiusEffM);
  const int nTiles = 1 << z;
  const double twoPiOverBins = (2.0 * 3.14159265358979323846) / static_cast<double>(azBins);

  parallelFor(activeCount, [&](int a) {
    const int i = activeIndices[a];
    if (i < 0 || i >= azBins) return;
    const double rad = static_cast<double>(i) * twoPiOverBins;
    const double sAz = std::sin(rad);
    const double cAz = std::cos(rad);
    double occ = static_cast<double>(outOcc[i]);

    for (size_t s = 0; s < dists.size(); s++) {
      const double d = dists[s];
      const double dropM = d * d * invTwoR;
      const double upperRad = std::atan2(kEverestUpperM - hCamMaxM - dropM, d);
      if (occ >= upperRad) break;

      const double ang = d / kEarthRadiusM;
      const double sinAng = std::sin(ang);
      const double cosAng = std::cos(ang);
      const double sinLat2 = sinLat1 * cosAng + cosLat1 * sinAng * cAz;
      const double lat2 = std::asin(std::max(-1.0, std::min(1.0, sinLat2)));
      const double lon2 = lon1Rad + std::atan2(sAz * sinAng * cosLat1, cosAng - sinLat1 * sinLat2);
      double lonD = lon2 / kDeg2Rad;
      if (lonD > 180.0) lonD -= 360.0;
      else if (lonD < -180.0) lonD += 360.0;
      const double latD = lat2 / kDeg2Rad;

      double h = 0.0;
      float gE = 0.0f, gS = 0.0f;
      if (!sampleDespiked(tiles, nTiles, lonD, latD, h, gE, gS)) continue;

      const double angMaxCam = std::atan2(h - hCamMaxM - dropM, d);
      if (angMaxCam > occ) occ = angMaxCam;

      if (recordBands && h > kMinLandElevM) {
        const int bIdx = distBandIdx[s];
        if (bIdx >= 0) {
          const double angRef = std::atan2(h - hCamRefM - dropM, d);
          float& bestA = outBest[static_cast<size_t>(bIdx) * bandStride + static_cast<size_t>(i)];
          if (static_cast<float>(angRef) > bestA) {
            bestA = static_cast<float>(angRef);
            float* bBase = outBands + static_cast<size_t>(bIdx) * 4 * bandStride;
            bBase[i] = static_cast<float>(h);
            bBase[bandStride + i] = static_cast<float>(d);
            bBase[2 * bandStride + i] = gE;
            bBase[3 * bandStride + i] = gS;
          }
        }
      }
    }
    outOcc[i] = static_cast<float>(occ);
  });

  return out;
}

}  // namespace bake
