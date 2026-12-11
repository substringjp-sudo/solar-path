#pragma once
/**
 * far_lights_bake.h — 원거리 건물 야간 불빛·실루엣·가로등(FRL1) 및 원거리/틈메우기 도시 불빛 점(CLP1)
 * 백그라운드 C++ 빌더. JS 메인 스레드 정지를 없애기 위해 정렬·좌표 변환·해시·패킹을 통째로 워커에서 수행합니다.
 */
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <numeric>
#include <unordered_map>
#include <vector>
#include "parallel.h"

namespace bake {

static constexpr double FL_PI = 3.14159265358979323846;
static constexpr uint32_t FAR_LIGHT_MAGIC = 0x314c5246U; // 'FRL1'
static constexpr uint32_t CITY_LIGHT_MAGIC = 0x31504c43U; // 'CLP1'

static inline double flHash01(double a, double b, double c) {
  double x = std::sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
  return x - std::floor(x);
}

static inline double flLightAt(const uint8_t* data, int w, int h, double lat, double lon) {
  double fx = ((lon + 180.0) / 360.0) * (double)w - 0.5;
  double fy = ((90.0 - lat) / 180.0) * (double)h - 0.5;
  int x0 = (int)std::floor(fx);
  int y0 = (int)std::floor(fy);
  if (y0 < 0) y0 = 0;
  if (y0 > h - 2) y0 = h - 2;
  double u = fx - (double)x0;
  double v = fy - (double)y0;
  if (v < 0.0) v = 0.0;
  if (v > 1.0) v = 1.0;
  auto g = [&](int x, int y) -> double {
    int xm = x % w;
    if (xm < 0) xm += w;
    double q = (double)data[(size_t)y * (size_t)w + (size_t)xm] / 255.0;
    return q * q;
  };
  return (g(x0, y0) * (1.0 - u) + g(x0 + 1, y0) * u) * (1.0 - v) +
         (g(x0, y0 + 1) * (1.0 - u) + g(x0 + 1, y0 + 1) * u) * v;
}

/**
 * 원거리 건물 불빛 + 실루엣 + 원거리 도로 가로등을 FRL1 바이너리 번들로 직렬화합니다.
 * bldgData: float32[bldgCount * 5] = [lat, lon, heightM, minHeightM, visibleDeg]
 * lampData: float32[lampPairCount * 2] = [lat, lon]
 * scalars: [lat0, lon0, floorHeightM, maxFloorsPerBldg, maxPoints(<=0이면 무제한), innerM, outerM, maxLamps]
 */
static inline std::vector<uint8_t> buildFarLightsAndLampsPacked(
    int bldgCount,
    int lampPairCount,
    const double* scalars,
    const float* bldgData,
    const float* lampData,
    const CancelToken& cancel) {
  const double lat0 = scalars[0];
  const double lon0 = scalars[1];
  const double floorHeightM = scalars[2] > 0.1 ? scalars[2] : 3.2;
  const int maxFloorsPerBldg = scalars[3] >= 1.0 ? (int)scalars[3] : 24;
  const bool hasMaxPoints = scalars[4] > 0.0;
  const uint32_t maxPoints = hasMaxPoints ? (uint32_t)scalars[4] : 0xFFFFFFFFU;
  const double innerM = scalars[5];
  const double outerM = scalars[6];
  const uint32_t maxLamps = scalars[7] > 0.0 ? (uint32_t)scalars[7] : 120000U;

  const double mPerDegLat = 110574.0;
  const double mPerDegLon = 111320.0 * std::cos(lat0 * FL_PI / 180.0);

  std::vector<float> positions;
  std::vector<float> seeds;
  std::vector<float> silPositions;
  std::vector<float> silSides;
  std::vector<uint32_t> silIndices;
  uint32_t count = 0;
  uint32_t silCount = 0;

  if (bldgCount > 0 && bldgData != nullptr) {
    std::vector<int> order((size_t)bldgCount);
    std::iota(order.begin(), order.end(), 0);
    std::stable_sort(order.begin(), order.end(), [&](int a, int b) {
      return bldgData[(size_t)a * 5 + 4] > bldgData[(size_t)b * 5 + 4];
    });
    if (cancel.isCancelled()) return {};

    positions.reserve((size_t)bldgCount * 6);
    seeds.reserve((size_t)bldgCount * 4);
    silPositions.reserve((size_t)bldgCount * 12);
    silSides.reserve((size_t)bldgCount * 4);
    silIndices.reserve((size_t)bldgCount * 6);

    for (int oi = 0; oi < bldgCount; oi++) {
      if ((oi & 4095) == 0 && cancel.isCancelled()) return {};
      if (hasMaxPoints && count >= maxPoints) break;
      const float* b = bldgData + (size_t)order[(size_t)oi] * 5;
      const double bLat = (double)b[0];
      const double bLon = (double)b[1];
      const double heightM = (double)b[2];
      const double minHeightM = (double)b[3];

      const double eastM = (bLon - lon0) * mPerDegLon;
      const double southM = -(bLat - lat0) * mPerDegLat;
      const double usableH = std::max(floorHeightM, heightM - minHeightM);
      const double dM = std::hypot(eastM, southM);
      const double scaledFloors = (usableH / floorHeightM) * std::min(1.0, 3500.0 / std::max(dM, 1.0));
      int floors = (int)std::llround(scaledFloors);
      if (floors < 1) floors = 1;
      if (floors > maxFloorsPerBldg) floors = maxFloorsPerBldg;
      const double stepY = usableH / (double)floors;
      const uint32_t countBefore = count;

      for (int f = 0; f < floors && (!hasMaxPoints || count < maxPoints); f++) {
        const double h1 = flHash01(eastM, southM, (double)(f + 1));
        const double h2 = flHash01(eastM + 17.3, southM - 11.7, (double)(f + 5));
        const double h3 = flHash01(eastM - 9.1, southM + 23.4, (double)(f + 13));
        const double jx = (h1 - 0.5) * 0.8;
        const double jz = (h2 - 0.5) * 0.8;
        const double localY = minHeightM + ((double)f + 0.5) * stepY;
        positions.push_back((float)(eastM + jx));
        positions.push_back((float)localY);
        positions.push_back((float)(southM + jz));
        seeds.push_back((float)h3);
        seeds.push_back((float)h2);
        count++;
      }

      if (count > countBefore) {
        const uint32_t base = silCount * 4;
        double hw = 8.0 + usableH * 0.16;
        if (hw < 9.5) hw = 9.5;
        if (hw > 22.0) hw = 22.0;
        const float ef = (float)eastM;
        const float sf = (float)southM;
        const float minHf = (float)minHeightM;
        const float maxHf = (float)heightM;
        const float hwf = (float)hw;
        silPositions.push_back(ef); silPositions.push_back(minHf); silPositions.push_back(sf);
        silPositions.push_back(ef); silPositions.push_back(minHf); silPositions.push_back(sf);
        silPositions.push_back(ef); silPositions.push_back(maxHf); silPositions.push_back(sf);
        silPositions.push_back(ef); silPositions.push_back(maxHf); silPositions.push_back(sf);
        silSides.push_back(-hwf); silSides.push_back(hwf); silSides.push_back(hwf); silSides.push_back(-hwf);
        silIndices.push_back(base); silIndices.push_back(base + 1); silIndices.push_back(base + 2);
        silIndices.push_back(base); silIndices.push_back(base + 2); silIndices.push_back(base + 3);
        silCount++;
      }
    }
  }

  std::vector<float> lamps;
  if (lampPairCount > 0 && lampData != nullptr) {
    lamps.reserve((size_t)std::min<uint32_t>((uint32_t)lampPairCount, maxLamps) * 2);
    uint32_t lCount = 0;
    for (int i = 0; i < lampPairCount; i++) {
      if ((i & 8191) == 0 && cancel.isCancelled()) return {};
      const double lLat = (double)lampData[(size_t)i * 2];
      const double lLon = (double)lampData[(size_t)i * 2 + 1];
      const double eastM = (lLon - lon0) * mPerDegLon;
      const double southM = -(lLat - lat0) * mPerDegLat;
      const double d = std::hypot(eastM, southM);
      if (d < innerM || d > outerM) continue;
      lamps.push_back((float)eastM);
      lamps.push_back((float)southM);
      lCount++;
      if (lCount >= maxLamps) break;
    }
  }

  if (cancel.isCancelled()) return {};

  const uint32_t lampFloats = (uint32_t)lamps.size();
  const size_t totalBytes =
      16 + ((size_t)count * 5 + (size_t)silCount * 22 + (size_t)lampFloats) * 4;
  std::vector<uint8_t> out(totalBytes);
  uint32_t hdr[4] = { FAR_LIGHT_MAGIC, count, silCount, lampFloats };
  std::memcpy(out.data(), hdr, 16);
  size_t off = 16;
  auto putBytes = [&](const void* src, size_t nBytes) {
    if (nBytes > 0 && src != nullptr) std::memcpy(out.data() + off, src, nBytes);
    off += nBytes;
  };
  putBytes(positions.data(), (size_t)count * 3 * sizeof(float));
  putBytes(seeds.data(), (size_t)count * 2 * sizeof(float));
  putBytes(silPositions.data(), (size_t)silCount * 12 * sizeof(float));
  putBytes(silSides.data(), (size_t)silCount * 4 * sizeof(float));
  putBytes(silIndices.data(), (size_t)silCount * 6 * sizeof(uint32_t));
  putBytes(lamps.data(), (size_t)lampFloats * sizeof(float));
  return out;
}

/**
 * 원거리(24~330km) + 틈메우기(1.2~36km) 도시 불빛 점을 CLP1 바이너리 번들로 생성합니다.
 * occPts: float32[occPtCount * 2] = [eastM, southM] (실제 건물 불빛 위치 → 600m 칸 2개 이상이면 틈메우기 제외)
 * scalars: [lat0, lon0, minDistKm, maxDistKm, minL]
 */
static inline std::vector<uint8_t> buildCityLightPointsPacked(
    int mapW,
    int mapH,
    int maxPoints,
    int occPtCount,
    const double* scalars,
    const uint8_t* mapData,
    const float* occPts,
    const CancelToken& cancel) {
  if (mapW <= 0 || mapH <= 0 || !mapData) return {};
  const double lat0 = scalars[0];
  const double lon0 = scalars[1];
  const double minDistKm = scalars[2];
  const double maxDistKm = scalars[3];
  const double minL = scalars[4];
  const double CELL_DEG = 0.1;

  const double cosLat = std::max(0.05, std::cos(lat0 * FL_PI / 180.0));
  const double mPerDegLat = 110574.0;
  const double mPerDegLon = 111320.0 * std::cos(lat0 * FL_PI / 180.0);
  const double dLat = maxDistKm / 111.2;
  const double dLon = maxDistKm / (111.2 * cosLat);
  const int row0 = std::max(0, (int)std::floor(((90.0 - (lat0 + dLat)) / 180.0) * (double)mapH));
  const int row1 = std::min(mapH - 1, (int)std::ceil(((90.0 - (lat0 - dLat)) / 180.0) * (double)mapH));
  const int col0 = (int)std::floor(((lon0 - dLon + 180.0) / 360.0) * (double)mapW);
  const int col1 = (int)std::ceil(((lon0 + dLon + 180.0) / 360.0) * (double)mapW);

  struct Cell {
    double amp, size, lat, lon;
    int k, ix, iy;
  };
  std::vector<Cell> cells;
  for (int y = row0; y <= row1; y++) {
    if ((y & 31) == 0 && cancel.isCancelled()) return {};
    const double lat = 90.0 - (((double)y + 0.5) / (double)mapH) * 180.0;
    const double areaF = std::cos(lat * FL_PI / 180.0) / cosLat;
    for (int x = col0; x <= col1; x++) {
      int xm = x % mapW;
      if (xm < 0) xm += mapW;
      const double v = (double)mapData[(size_t)y * (size_t)mapW + (size_t)xm] / 255.0;
      const double L = v * v;
      if (L < minL) continue;
      const double lon = (((double)x + 0.5) / (double)mapW) * 360.0 - 180.0;
      const double eKm = ((lon - lon0) * mPerDegLon) * 0.001;
      const double sKm = (-(lat - lat0) * mPerDegLat) * 0.001;
      const double dKm = std::hypot(eKm, sKm);
      if (dKm < minDistKm || dKm > maxDistKm) continue;
      const double rel = L * areaF;
      const double df = std::pow(30.0 / dKm, 0.7);
      const double amp = (0.6 + 2.6 * std::sqrt(rel)) * df;
      if (amp < 0.04) continue;
      const double size = std::min(8.0, 2.4 + 3.6 * std::sqrt(rel)) * std::pow(30.0 / dKm, 0.25);
      int k = (int)std::llround(1.5 + std::sqrt(L) * 14.0);
      if (k < 1) k = 1;
      if (k > 14) k = 14;
      cells.push_back({ amp, size, lat, lon, k, xm, y });
    }
  }
  if (cells.empty() || cancel.isCancelled()) return {};

  std::stable_sort(cells.begin(), cells.end(), [](const Cell& a, const Cell& b) {
    return (a.amp * (double)a.k) > (b.amp * (double)b.k);
  });

  std::vector<float> pos;
  std::vector<float> seed;
  std::vector<float> amps;
  std::vector<float> sizes;
  std::vector<float> mids;
  pos.reserve((size_t)(maxPoints + 9000) * 3);
  seed.reserve((size_t)(maxPoints + 9000) * 2);
  amps.reserve((size_t)(maxPoints + 9000));
  sizes.reserve((size_t)(maxPoints + 9000));
  mids.reserve((size_t)(maxPoints + 9000));

  int count = 0;
  for (const auto& c : cells) {
    if (count >= maxPoints) break;
    const double ampEach = c.amp / std::pow((double)c.k, 0.15);
    for (int i = 0; i < c.k && count < maxPoints; i++) {
      const double h1 = flHash01((double)c.ix, (double)c.iy, (double)(i + 1));
      const double h2 = flHash01((double)c.ix + 3.1, (double)c.iy - 7.7, (double)(i + 5));
      const double h3 = flHash01((double)c.ix - 9.3, (double)c.iy + 2.9, (double)(i + 13));
      const double h4 = flHash01((double)c.ix + 5.5, (double)c.iy + 8.1, (double)(i + 29));
      const double jx = (h1 - 0.5) * (0.35 + 0.65 * h3 * h3);
      const double jy = (h2 - 0.5) * (0.35 + 0.65 * h3 * h3);
      const double lat = c.lat + jy * CELL_DEG;
      const double lon = c.lon + jx * CELL_DEG;
      const double eastM = (lon - lon0) * mPerDegLon;
      const double southM = -(lat - lat0) * mPerDegLat;
      pos.push_back((float)eastM);
      pos.push_back((float)(12.0 + h4 * 120.0));
      pos.push_back((float)southM);
      seed.push_back((float)h3);
      seed.push_back((float)h4);
      amps.push_back((float)(ampEach * (0.7 + 0.6 * h1)));
      sizes.push_back((float)(c.size * (0.85 + 0.3 * h2)));
      mids.push_back(0.0f);
      count++;
    }
  }

  // 600m 격자 점유 테이블 빌드 (실제 건물 불빛 위치 기반)
  std::unordered_map<int64_t, int> occ;
  if (occPtCount > 0 && occPts != nullptr) {
    occ.reserve((size_t)std::min(occPtCount, 65536));
    for (int i = 0; i < occPtCount; i++) {
      if ((i & 8191) == 0 && cancel.isCancelled()) return {};
      const int64_t gx = (int64_t)std::floor((double)occPts[(size_t)i * 2] / 600.0);
      const int64_t gz = (int64_t)std::floor((double)occPts[(size_t)i * 2 + 1] / 600.0);
      occ[gx * 100003LL + gz] += 1;
    }
  }
  const bool hasOcc = !occ.empty();

  // 틈 메우기 (1.2 ~ 36 km)
  const int midMax = 14000 + 9000;
  int midCount = 0;
  for (double r = 1200.0, ring = 0.0; r < 36000.0 && count < midMax; ring += 1.0) {
    if (cancel.isCancelled()) return {};
    const double stepM = std::max(250.0, r * 0.03);
    const int n = std::max(6, (int)std::llround((2.0 * FL_PI * r) / stepM));
    for (int j = 0; j < n && midCount < 9000 && count < midMax; j++) {
      const double h1 = flHash01(ring, (double)j, 71.0);
      const double h2 = flHash01(ring + 3.3, (double)j - 5.1, 83.0);
      const double h3 = flHash01(ring - 7.7, (double)j + 2.2, 97.0);
      const double h4 = flHash01(ring + 1.9, (double)j + 8.4, 101.0);
      const double az = (((double)j + h1) / (double)n) * 2.0 * FL_PI;
      const double rr = r + (h2 - 0.5) * stepM;
      const double eastM = std::sin(az) * rr;
      const double southM = -std::cos(az) * rr;
      const double lat = lat0 - southM / 111200.0;
      const double lon = lon0 + eastM / (111200.0 * cosLat);
      const double L = flLightAt(mapData, mapW, mapH, lat, lon);
      if (L < 0.02 || h3 > std::min(1.0, L * 2.5)) continue;
      if (hasOcc) {
        const int64_t kk = (int64_t)std::floor(eastM / 600.0) * 100003LL + (int64_t)std::floor(southM / 600.0);
        auto it = occ.find(kk);
        if (it != occ.end() && it->second >= 2) continue;
      }
      const double w = L * (stepM / 250.0);
      pos.push_back((float)eastM);
      pos.push_back((float)(6.0 + h4 * 40.0));
      pos.push_back((float)southM);
      seed.push_back((float)(h3 * 0.999));
      seed.push_back((float)h4);
      amps.push_back((float)(std::min(1.7, 0.35 + 1.0 * std::sqrt(w)) * (0.75 + 0.5 * h1)));
      sizes.push_back((float)(std::min(6.5, 1.9 + 1.2 * std::sqrt(w)) * (0.9 + 0.2 * h2)));
      mids.push_back(1.0f);
      count++;
      midCount++;
    }
    r += stepM;
  }

  if (count == 0 || cancel.isCancelled()) return {};

  const size_t totalBytes = 8 + (size_t)count * 8 * sizeof(float);
  std::vector<uint8_t> out(totalBytes);
  uint32_t hdr[2] = { CITY_LIGHT_MAGIC, (uint32_t)count };
  std::memcpy(out.data(), hdr, 8);
  size_t off = 8;
  auto putF = [&](const float* src, size_t nFloats) {
    if (nFloats > 0) std::memcpy(out.data() + off, src, nFloats * sizeof(float));
    off += nFloats * sizeof(float);
  };
  putF(pos.data(), (size_t)count * 3);
  putF(seed.data(), (size_t)count * 2);
  putF(amps.data(), (size_t)count);
  putF(sizes.data(), (size_t)count);
  putF(mids.data(), (size_t)count);
  return out;
}

} // namespace bake
