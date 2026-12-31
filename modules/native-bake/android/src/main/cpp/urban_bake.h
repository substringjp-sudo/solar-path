#pragma once
// 도시 마스크 · 포장 지도(1024² SDF) · 건물 마당 팽창 · 가로등 빛 웅덩이 · 고해상도 수면 C++ 구현.
// mvtTiles.ts fetchUrbanMask 의 래스터화 및 후처리 전체를 백그라운드 멀티스레드 C++ 로 대체합니다.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>
#include "parallel.h"
#include "mvt_decode.h"

namespace bake {

static constexpr uint32_t URBAN_MASK_MAGIC_CPP = 0x344b4d55u; // 'UMK4' (UMK3 + 1ch zoneGrid)
static constexpr double PAVE_BUILDING_APRON_M_CPP = 3.5;
static constexpr double ROAD_SIDEWALK_M_CPP = 3.5;
static constexpr double LAMP_CURB_OFFSET_M_CPP = 0.65;
static constexpr double LAMP_ARM_REACH_M_CPP = 1.45;
static constexpr double PAVE_SDF_HALF_PX_CPP = 2.75;
static constexpr double LAMP_SPACING_M_CPP = 34.0;
static constexpr double LAMP_POOL_R_M_CPP = 13.0;
static constexpr size_t LAMP_MAX_CPP = 18000;
static constexpr double FOOTPRINT_MAX_M_CPP = 1700.0;
static constexpr double FOOTPRINT_MIN_AREA_M2_CPP = 12.0;

static void fillPolygonXZCpp(
    uint8_t* buf, int size, double halfM,
    const float* pts, int n, uint8_t value,
    std::vector<double>& xs) {
  if (n < 3) return;
  double minZ = 1e30, maxZ = -1e30;
  for (int i = 0; i < n; i++) {
    double z = pts[i * 2 + 1];
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  double scale = (double)size / (2.0 * halfM);
  int row0 = std::max(0, (int)std::floor((minZ + halfM) * scale));
  int row1 = std::min(size - 1, (int)std::ceil((maxZ + halfM) * scale));
  if (row0 > row1) return;

  for (int row = row0; row <= row1; row++) {
    double z = -halfM + ((row + 0.5) / size) * 2.0 * halfM;
    xs.clear();
    for (int i = 0, j = n - 1; i < n; j = i++) {
      double zi = pts[i * 2 + 1];
      double zj = pts[j * 2 + 1];
      if ((zi > z) != (zj > z)) {
        double xi = pts[i * 2], xj = pts[j * 2];
        xs.push_back(xi + ((z - zi) / (zj - zi)) * (xj - xi));
      }
    }
    if (xs.size() < 2) continue;
    std::sort(xs.begin(), xs.end());
    size_t base = (size_t)row * size;
    for (size_t k = 0; k + 1 < xs.size(); k += 2) {
      if (xs[k + 1] - xs[k] < 1e-6) continue;  // 구멍을 잇는 오간 선(폭 0)
      int col0 = std::max(0, (int)std::floor((xs[k] + halfM) * scale));
      int col1 = std::min(size - 1, (int)std::floor((xs[k + 1] + halfM) * scale));
      for (int col = col0; col <= col1; col++) buf[base + col] = value;
    }
  }
}

static void fillPolygonRgbaChannelCpp(
    uint8_t* buf, int size, double halfM, int ch,
    const float* pts, int n, uint8_t value,
    std::vector<double>& xs) {
  if (n < 3 || ch < 0 || ch > 3) return;
  double minZ = 1e30, maxZ = -1e30;
  for (int i = 0; i < n; i++) {
    double z = pts[i * 2 + 1];
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  double scale = (double)size / (2.0 * halfM);
  int row0 = std::max(0, (int)std::floor((minZ + halfM) * scale));
  int row1 = std::min(size - 1, (int)std::ceil((maxZ + halfM) * scale));
  if (row0 > row1) return;

  for (int row = row0; row <= row1; row++) {
    double z = -halfM + ((row + 0.5) / size) * 2.0 * halfM;
    xs.clear();
    for (int i = 0, j = n - 1; i < n; j = i++) {
      double zi = pts[i * 2 + 1];
      double zj = pts[j * 2 + 1];
      if ((zi > z) != (zj > z)) {
        double xi = pts[i * 2], xj = pts[j * 2];
        xs.push_back(xi + ((z - zi) / (zj - zi)) * (xj - xi));
      }
    }
    if (xs.size() < 2) continue;
    std::sort(xs.begin(), xs.end());
    size_t base = (size_t)row * size;
    for (size_t k = 0; k + 1 < xs.size(); k += 2) {
      int col0 = std::max(0, (int)std::floor((xs[k] + halfM) * scale));
      int col1 = std::min(size - 1, (int)std::floor((xs[k + 1] + halfM) * scale));
      for (int col = col0; col <= col1; col++) {
        size_t o = (base + col) * 4;
        buf[o + 0] = (ch == 0) ? value : 0;
        buf[o + 1] = (ch == 1) ? value : 0;
        buf[o + 2] = (ch == 2) ? value : 0;
        buf[o + 3] = (ch == 3) ? value : 0;
      }
    }
  }
}

static void fillPolygonMaxStride2Cpp(
    uint8_t* buf, int size, double halfM, int ch,
    const float* pts, int n, uint8_t value,
    std::vector<double>& xs) {
  if (n < 3) return;
  double minZ = 1e30, maxZ = -1e30;
  for (int i = 0; i < n; i++) {
    double z = pts[i * 2 + 1];
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  double scale = (double)size / (2.0 * halfM);
  int row0 = std::max(0, (int)std::floor((minZ + halfM) * scale));
  int row1 = std::min(size - 1, (int)std::ceil((maxZ + halfM) * scale));
  if (row0 > row1) return;

  for (int row = row0; row <= row1; row++) {
    double z = -halfM + ((row + 0.5) / size) * 2.0 * halfM;
    xs.clear();
    for (int i = 0, j = n - 1; i < n; j = i++) {
      double zi = pts[i * 2 + 1];
      double zj = pts[j * 2 + 1];
      if ((zi > z) != (zj > z)) {
        double xi = pts[i * 2], xj = pts[j * 2];
        xs.push_back(xi + ((z - zi) / (zj - zi)) * (xj - xi));
      }
    }
    if (xs.size() < 2) continue;
    std::sort(xs.begin(), xs.end());
    size_t base = (size_t)row * size;
    for (size_t k = 0; k + 1 < xs.size(); k += 2) {
      int col0 = std::max(0, (int)std::floor((xs[k] + halfM) * scale));
      int col1 = std::min(size - 1, (int)std::floor((xs[k + 1] + halfM) * scale));
      for (int col = col0; col <= col1; col++) {
        size_t o = (base + col) * 2 + ch;
        if (value > buf[o]) buf[o] = value;
      }
    }
  }
}

static void stampSegmentCpp(
    uint8_t* buf, int size, double halfM, int ch,
    double axM, double azM, double bxM, double bzM, double rM, uint8_t value) {
  double scale = (double)size / (2.0 * halfM);
  double ax = (axM + halfM) * scale, az = (azM + halfM) * scale;
  double bx = (bxM + halfM) * scale, bz = (bzM + halfM) * scale;
  double r = rM * scale;
  double sdfW = PAVE_SDF_HALF_PX_CPP;
  double rOut = r + sdfW;
  double rOut2 = rOut * rOut;
  bool hasInner = r >= sdfW;
  double rIn2 = hasInner ? (r - sdfW) * (r - sdfW) : -1.0;
  double invSpan = 1.0 / (2.0 * sdfW);
  int x0 = std::max(0, (int)std::floor(std::min(ax, bx) - rOut - 1.0));
  int x1 = std::min(size - 1, (int)std::ceil(std::max(ax, bx) + rOut + 1.0));
  int z0 = std::max(0, (int)std::floor(std::min(az, bz) - rOut - 1.0));
  int z1 = std::min(size - 1, (int)std::ceil(std::max(az, bz) + rOut + 1.0));
  if (x0 > x1 || z0 > z1) return;

  double dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
  double absDz = std::abs(dz);
  bool useScanSpan = absDz > 1e-3 && L2 > 1e-6;
  double invDz = useScanSpan ? dx / dz : 0.0;
  double rowHalfSpan = useScanSpan ? (rOut * std::sqrt(L2)) / absDz + 1.0 : 0.0;
  double invL2 = L2 > 1e-9 ? 1.0 / L2 : 0.0;

  for (int zz = z0; zz <= z1; zz++) {
    double pz = zz + 0.5;
    int rx0 = x0, rx1 = x1;
    if (useScanSpan) {
      double xc = ax + (pz - az) * invDz;
      int sx0 = (int)std::floor(xc - rowHalfSpan);
      int sx1 = (int)std::ceil(xc + rowHalfSpan);
      if (sx0 > rx0) rx0 = sx0;
      if (sx1 < rx1) rx1 = sx1;
      if (rx0 > rx1) continue;
    }
    size_t rowBase = (size_t)zz * size;
    for (int xx = rx0; xx <= rx1; xx++) {
      double px = xx + 0.5;
      double t = L2 > 1e-9 ? ((px - ax) * dx + (pz - az) * dz) * invL2 : 0.0;
      if (t < 0.0) t = 0.0;
      else if (t > 1.0) t = 1.0;
      double ex = px - (ax + t * dx), ez = pz - (az + t * dz);
      double d2 = ex * ex + ez * ez;
      if (d2 >= rOut2) continue;
      size_t o = (rowBase + xx) * 2 + ch;
      if (hasInner && d2 <= rIn2) {
        if (value > buf[o]) buf[o] = value;
        continue;
      }
      double cov = 0.5 + (r - std::sqrt(d2)) * invSpan;
      if (cov <= 0.0) continue;
      int vi = (int)std::llround(value * cov);
      if (vi > 255) vi = 255;
      if ((uint8_t)vi > buf[o]) buf[o] = (uint8_t)vi;
    }
  }
}

static void stampSegmentMonoCpp(
    uint8_t* buf, int size, double halfM,
    double axM, double azM, double bxM, double bzM, double rM, uint8_t value,
    double sdfHalfPx = PAVE_SDF_HALF_PX_CPP) {
  double scale = (double)size / (2.0 * halfM);
  double ax = (axM + halfM) * scale, az = (azM + halfM) * scale;
  double bx = (bxM + halfM) * scale, bz = (bzM + halfM) * scale;
  double r = rM * scale;
  double sdfW = value > 0 ? sdfHalfPx : 0.5;
  double rOut = value == 0 ? r : r + sdfW;
  double rOut2 = rOut * rOut;
  double r2 = r * r;
  bool hasInner = value > 0 && r >= sdfW;
  double rIn2 = hasInner ? (r - sdfW) * (r - sdfW) : -1.0;
  double invSpan = 1.0 / (2.0 * sdfW);
  int x0 = std::max(0, (int)std::floor(std::min(ax, bx) - (r + sdfW) - 1.0));
  int x1 = std::min(size - 1, (int)std::ceil(std::max(ax, bx) + (r + sdfW) + 1.0));
  int z0 = std::max(0, (int)std::floor(std::min(az, bz) - (r + sdfW) - 1.0));
  int z1 = std::min(size - 1, (int)std::ceil(std::max(az, bz) + (r + sdfW) + 1.0));
  if (x0 > x1 || z0 > z1) return;

  double dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
  double absDz = std::abs(dz);
  bool useScanSpan = absDz > 1e-3 && L2 > 1e-6;
  double invDz = useScanSpan ? dx / dz : 0.0;
  double rowHalfSpan = useScanSpan ? (rOut * std::sqrt(L2)) / absDz + 1.0 : 0.0;
  double invL2 = L2 > 1e-9 ? 1.0 / L2 : 0.0;

  for (int zz = z0; zz <= z1; zz++) {
    double pz = zz + 0.5;
    int rx0 = x0, rx1 = x1;
    if (useScanSpan) {
      double xc = ax + (pz - az) * invDz;
      int sx0 = (int)std::floor(xc - rowHalfSpan);
      int sx1 = (int)std::ceil(xc + rowHalfSpan);
      if (sx0 > rx0) rx0 = sx0;
      if (sx1 < rx1) rx1 = sx1;
      if (rx0 > rx1) continue;
    }
    size_t rowBase = (size_t)zz * size;
    for (int xx = rx0; xx <= rx1; xx++) {
      double px = xx + 0.5;
      double t = L2 > 1e-9 ? ((px - ax) * dx + (pz - az) * dz) * invL2 : 0.0;
      if (t < 0.0) t = 0.0;
      else if (t > 1.0) t = 1.0;
      double ex = px - (ax + t * dx), ez = pz - (az + t * dz);
      double d2 = ex * ex + ez * ez;
      if (value == 0) {
        if (d2 <= r2) buf[rowBase + xx] = 0;
        continue;
      }
      if (d2 >= rOut2) continue;
      size_t o = rowBase + xx;
      if (hasInner && d2 <= rIn2) {
        if (value > buf[o]) buf[o] = value;
        continue;
      }
      double cov = 0.5 + (r - std::sqrt(d2)) * invSpan;
      if (cov <= 0.0) continue;
      int vi = (int)std::llround(value * cov);
      if (vi > 255) vi = 255;
      if ((uint8_t)vi > buf[o]) buf[o] = (uint8_t)vi;
    }
  }
}

/** 물·공항 폴리곤의 실제 해안선 변까지의 정확한 유클리드 거리²(px²)를 기록합니다(타일 절단선·구멍 연결선은 제외). */
static void stampWaterEdgeSdfCpp(
    float* minDist2, const uint8_t* waterMask, int size, double halfM,
    const float* pts, int n, double sdfW) {
  if (n < 2) return;
  double scale = (double)size / (2.0 * halfM);
  double rOut = sdfW + 0.5;
  double rOut2 = rOut * rOut;
  auto maskAt = [&](double px, double pz) -> uint8_t {
    int ix = std::max(0, std::min(size - 1, (int)std::floor(px)));
    int iz = std::max(0, std::min(size - 1, (int)std::floor(pz)));
    return waterMask[(size_t)iz * size + ix];
  };
  for (int i = 0; i < n; i++) {
    int j = (i + 1) % n;
    double ax = (pts[i * 2] + halfM) * scale;
    double az = (pts[i * 2 + 1] + halfM) * scale;
    double bx = (pts[j * 2] + halfM) * scale;
    double bz = (pts[j * 2 + 1] + halfM) * scale;
    double dx = bx - ax, dz = bz - az;
    double L2 = dx * dx + dz * dz;
    if (L2 < 1e-6) continue;
    int x0 = std::max(0, (int)std::floor(std::min(ax, bx) - rOut - 1.0));
    int x1 = std::min(size - 1, (int)std::ceil(std::max(ax, bx) + rOut + 1.0));
    int z0 = std::max(0, (int)std::floor(std::min(az, bz) - rOut - 1.0));
    int z1 = std::min(size - 1, (int)std::ceil(std::max(az, bz) + rOut + 1.0));
    if (x0 > x1 || z0 > z1) continue;

    double L = std::sqrt(L2);
    double nx = -dz / L, nz = dx / L;
    double invL2 = 1.0 / L2;
    double absDz = std::abs(dz);
    bool useScanSpan = absDz > 1e-3;
    double invDz = useScanSpan ? dx / dz : 0.0;
    double rowHalfSpan = useScanSpan ? (rOut * L) / absDz + 1.0 : 0.0;

    for (int zz = z0; zz <= z1; zz++) {
      double pz = zz + 0.5;
      int rx0 = x0, rx1 = x1;
      if (useScanSpan) {
        double xc = ax + (pz - az) * invDz;
        int sx0 = (int)std::floor(xc - rowHalfSpan);
        int sx1 = (int)std::ceil(xc + rowHalfSpan);
        if (sx0 > rx0) rx0 = sx0;
        if (sx1 < rx1) rx1 = sx1;
        if (rx0 > rx1) continue;
      }
      size_t rowBase = (size_t)zz * size;
      for (int xx = rx0; xx <= rx1; xx++) {
        double px = xx + 0.5;
        double t = ((px - ax) * dx + (pz - az) * dz) * invL2;
        if (t < 0.0) t = 0.0;
        else if (t > 1.0) t = 1.0;
        double qx = ax + t * dx, qz = az + t * dz;
        double ex = px - qx, ez = pz - qz;
        double d2 = ex * ex + ez * ez;
        size_t o = rowBase + xx;
        if (d2 >= (double)minDist2[o] || d2 >= rOut2) continue;
        // 양쪽이 모두 물(타일 절단선·구멍 연결선)이거나 모두 육지인 내부 변은 건너뜁니다.
        double tc = L > 1.0 ? std::max(0.05, std::min(0.95, t)) : 0.5;
        double cx = ax + tc * dx, cz = az + tc * dz;
        bool isBoundary = (maskAt(cx + nx * 0.75, cz + nz * 0.75) != maskAt(cx - nx * 0.75, cz - nz * 0.75))
            || (maskAt(cx + nx * 0.45, cz + nz * 0.45) != maskAt(cx - nx * 0.45, cz - nz * 0.45));
        if (!isBoundary) continue;
        minDist2[o] = (float)d2;
      }
    }
  }
}

// 도시 마스크 전체 래스터화 → 비압축 UMK2 바이너리 패킹 반환.
// cmdMeta: stride 4 floats [op, param0, param1, ptCount]
//   op 0: urban landuse poly
//   op 1: natural poly (landcover/landuse/park)
//   op 2: building poly
//   op 3: water poly
//   op 4: aeroway poly (param0: 1=runway ch1, 2=taxiway/apron ch0, 0=other)
//   op 5: road polyline (param0: widthM, param1: lit 0/1)
//   op 6: waterway polyline (param0: rM)
//   op 7: aeroway polyline (param0: rM, param1: ch)
static std::vector<uint8_t> rasterizeUrbanMaskPacked(
    int size, int pSize, int bldSize,
    double halfM, double pHalf,
    int cmdCount, const float* cmdMeta, const float* cmdCoords, size_t coordFloatCount,
    const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return {};
  std::vector<uint8_t> grid((size_t)size * size, 0);
  std::vector<uint8_t> zoneGrid((size_t)size * size, 0);
  std::vector<uint8_t> landcover((size_t)size * size * 4, 0);
  std::vector<uint8_t> bldCover((size_t)bldSize * bldSize, 0);
  std::vector<uint8_t> bGrid((size_t)pSize * pSize, 0);
  std::vector<uint8_t> pave((size_t)pSize * pSize * 2, 0);
  std::vector<uint8_t> lampPool((size_t)pSize * pSize, 0);
  std::vector<uint8_t> waterGrid((size_t)size * size, 0);
  std::vector<uint8_t> waterHi((size_t)pSize * pSize, 0);

  std::vector<uint32_t> fpLens;
  std::vector<float> fpData;
  fpLens.reserve(2048);
  fpData.reserve(32768);

  std::vector<float> lampXZ;
  std::vector<float> lampDirXZ;
  lampXZ.reserve(8192);
  lampDirXZ.reserve(8192);

  // 각 명령의 좌표 시작 오프셋 미리 계산
  std::vector<size_t> cmdOff(cmdCount);
  size_t cur = 0;
  for (int c = 0; c < cmdCount; c++) {
    cmdOff[c] = cur;
    int ptCount = (int)cmdMeta[c * 4 + 3];
    if (ptCount > 0) cur += (size_t)ptCount * 2;
  }

  std::vector<double> xs;
  xs.reserve(64);

  // Pass 1: 토지이용(0), 자연(1), 건물(2)
  for (int c = 0; c < cmdCount; c++) {
    if ((c & 31) == 0 && cancel.isCancelled()) return {};
    int op = (int)cmdMeta[c * 4];
    if (op > 2 && op != 9) continue;
    int n = (int)cmdMeta[c * 4 + 3];
    if (n < 3 || cmdOff[c] + (size_t)n * 2 > coordFloatCount) continue;
    const float* pts = cmdCoords + cmdOff[c];
    if (op == 0) {
      int zc = (int)cmdMeta[c * 4 + 1];
      // 운동장(11)·비닐하우스(12)는 시골에도 단독으로 많으므로 콘크리트 도시 마스크(grid)를 덮지 않고 zoneGrid 만 기록
      if (zc != 11 && zc != 12) {
        fillPolygonXZCpp(grid.data(), size, halfM, pts, n, 235, xs);
      }
      if (zc >= 1 && zc <= 12) {
        fillPolygonXZCpp(zoneGrid.data(), size, halfM, pts, n, (uint8_t)(zc * 20), xs);
      }
    } else if (op == 1) {
      fillPolygonXZCpp(grid.data(), size, halfM, pts, n, 0, xs);
      fillPolygonXZCpp(zoneGrid.data(), size, halfM, pts, n, 0, xs);
      int lc = (int)cmdMeta[c * 4 + 1];
      if (lc >= 1 && lc <= 4) {
        fillPolygonRgbaChannelCpp(landcover.data(), size, halfM, lc - 1, pts, n, 255, xs);
      }
    } else if (op == 9) {
      fillPolygonXZCpp(grid.data(), size, halfM, pts, n, 255, xs);
      fillPolygonXZCpp(bldCover.data(), bldSize, halfM, pts, n, 255, xs);
      fillPolygonXZCpp(bGrid.data(), pSize, pHalf, pts, n, 255, xs);
    } else if (op == 2) {
      fillPolygonXZCpp(grid.data(), size, halfM, pts, n, 255, xs);
      fillPolygonXZCpp(bldCover.data(), bldSize, halfM, pts, n, 255, xs);
      fillPolygonXZCpp(bGrid.data(), pSize, pHalf, pts, n, 255, xs);
      double sx = 0.0, sz = 0.0, area2 = 0.0;
      for (int k = 0; k < n; k++) {
        int nk = (k + 1) % n;
        double ax = pts[k * 2], az = pts[k * 2 + 1];
        double bx = pts[nk * 2], bz = pts[nk * 2 + 1];
        sx += ax; sz += az;
        area2 += ax * bz - bx * az;
      }
      double cx = sx / n, cz = sz / n;
      if (std::abs(area2) * 0.5 >= FOOTPRINT_MIN_AREA_M2_CPP &&
          std::abs(cx) <= FOOTPRINT_MAX_M_CPP && std::abs(cz) <= FOOTPRINT_MAX_M_CPP) {
        fpLens.push_back((uint32_t)(n * 2));
        fpData.insert(fpData.end(), pts, pts + n * 2);
      }
    }
  }

  // 건물 둘레 시멘트 마당(Apron) SDF 팽창 — 출력 행 단위 병렬 처리(경쟁 없음).
  {
    double rA = PAVE_BUILDING_APRON_M_CPP * pSize / (2.0 * pHalf);
    double sdfW = PAVE_SDF_HALF_PX_CPP;
    int R = (int)std::ceil(rA + sdfW);
    struct Off { int dx, dy; uint8_t v; };
    std::vector<Off> offs;
    for (int dy = -R; dy <= R; dy++) {
      for (int dx = -R; dx <= R; dx++) {
        // 원형 디스크(hypot) 대신 사각 체비쇼프(max) 거리로 확장해 원거리 래스터 마당도 각진 윤곽을 유지합니다.
        double d = std::max(std::abs((double)dx), std::abs((double)dy));
        if (d < rA + sdfW) {
          double cov = d <= rA - sdfW ? 1.0 : 0.5 + (rA - d) / (2.0 * sdfW);
          int vi = (int)std::llround(255.0 * cov);
          if (vi > 255) vi = 255;
          if (vi > 0) offs.push_back({ dx, dy, (uint8_t)vi });
        }
      }
    }
    // 외곽 경계 픽셀만 추린 뒤, 행 구간별 병렬 스탬핑
    std::vector<uint8_t> isEdge((size_t)pSize * pSize, 0);
    if (!parallelFor(pSize, [&](int y) {
      size_t row = (size_t)y * pSize;
      for (int x = 0; x < pSize; x++) {
        size_t idx = row + x;
        if (bGrid[idx] < 128) continue;
        pave[idx * 2] = 255;
        bool interior = x > 0 && x < pSize - 1 && y > 0 && y < pSize - 1 &&
            bGrid[idx - 1] >= 128 && bGrid[idx + 1] >= 128 &&
            bGrid[idx - pSize] >= 128 && bGrid[idx + pSize] >= 128;
        if (!interior) isEdge[idx] = 1;
      }
    }, cancel)) return {};
    int nThreads = std::max(1, bakeCores());
    int bandH = (pSize + nThreads - 1) / nThreads;
    if (!parallelFor(nThreads, [&](int t) {
      int outY0 = t * bandH;
      int outY1 = std::min(pSize - 1, outY0 + bandH - 1);
      if (outY0 > outY1) return;
      int srcY0 = std::max(0, outY0 - R);
      int srcY1 = std::min(pSize - 1, outY1 + R);
      for (int y = srcY0; y <= srcY1; y++) {
        if ((y & 15) == 0 && cancel.isCancelled()) return;
        size_t row = (size_t)y * pSize;
        for (int x = 0; x < pSize; x++) {
          if (!isEdge[row + x]) continue;
          for (const auto& of : offs) {
            int yy = y + of.dy;
            if (yy < outY0 || yy > outY1) continue;
            int xx = x + of.dx;
            if (xx < 0 || xx >= pSize) continue;
            size_t o = ((size_t)yy * pSize + xx) * 2;
            if (of.v > pave[o]) pave[o] = of.v;
          }
        }
      }
    }, cancel)) return {};
  }

  // Pass 2: 도로(5) — 시가지 넓이 + 가로등 추출
  for (int c = 0; c < cmdCount; c++) {
    if ((c & 31) == 0 && cancel.isCancelled()) return {};
    if ((int)cmdMeta[c * 4] != 5) continue;
    int n = (int)cmdMeta[c * 4 + 3];
    if (n < 2 || cmdOff[c] + (size_t)n * 2 > coordFloatCount) continue;
    double w = (double)cmdMeta[c * 4 + 1];
    int rFlags = (int)std::llround(cmdMeta[c * 4 + 2]);
    bool lit = (rFlags & 1) != 0;
    bool isCement = (rFlags & 2) != 0;
    bool noSidewalk = (rFlags & 4) != 0;
    const float* pts = cmdCoords + cmdOff[c];
    double carry = LAMP_SPACING_M_CPP * 0.5;
    for (int i = 1; i < n; i++) {
      double ax = pts[(i - 1) * 2], az = pts[(i - 1) * 2 + 1];
      double bx = pts[i * 2], bz = pts[i * 2 + 1];
      // 도로는 메시가 그리므로 칠하지 않습니다 — 여기서는 시가지 넓이와 가로등 자리만 냅니다.
      double walkPad = isCement || noSidewalk ? 0.0 : ROAD_SIDEWALK_M_CPP;
      stampSegmentMonoCpp(bldCover.data(), bldSize, halfM, ax, az, bx, bz, w * 0.5 + walkPad + 10.0, 255);
      if (!lit) continue;
      double dx = bx - ax, dz = bz - az;
      double len = std::hypot(dx, dz);
      if (len < 1e-3) continue;
      double nx = -dz / len, nz = dx / len;
      double curbOff = std::max(0.5, w * 0.5) + LAMP_CURB_OFFSET_M_CPP;
      for (double t = LAMP_SPACING_M_CPP - carry; t <= len; t += LAMP_SPACING_M_CPP) {
        double cx = ax + (dx * t) / len;
        double cz = az + (dz * t) / len;
        double lx = cx + nx * curbOff, lz = cz + nz * curbOff;
        if (std::abs(lx) < halfM && std::abs(lz) < halfM && lampXZ.size() < LAMP_MAX_CPP * 2) {
          lampXZ.push_back((float)lx);
          lampXZ.push_back((float)lz);
          lampDirXZ.push_back((float)(-nx));
          lampDirXZ.push_back((float)(-nz));
        }
      }
      carry = std::fmod(carry + len, LAMP_SPACING_M_CPP);
    }
  }

  // 가로등 빛 웅덩이(1024²) — 전구 돌출 중심(pole + dir * LAMP_ARM_REACH_M_CPP) 기준으로 출력 행 구간별 병렬 처리
  if (!lampXZ.empty()) {
    double sc = (double)pSize / (2.0 * pHalf);
    double rPx = LAMP_POOL_R_M_CPP * sc;
    int R = (int)std::ceil(rPx);
    double invR2 = 1.0 / (rPx * rPx);
    int nThreads = std::max(1, bakeCores());
    int bandH = (pSize + nThreads - 1) / nThreads;
    if (!parallelFor(nThreads, [&](int t) {
      int outY0 = t * bandH;
      int outY1 = std::min(pSize - 1, outY0 + bandH - 1);
      if (outY0 > outY1) return;
      for (size_t k = 0; k < lampXZ.size(); k += 2) {
        if ((k & 254) == 0 && cancel.isCancelled()) return;
        double lx = lampXZ[k] + lampDirXZ[k] * LAMP_ARM_REACH_M_CPP;
        double lz = lampXZ[k + 1] + lampDirXZ[k + 1] * LAMP_ARM_REACH_M_CPP;
        if (std::abs(lx) >= pHalf + LAMP_POOL_R_M_CPP || std::abs(lz) >= pHalf + LAMP_POOL_R_M_CPP) continue;
        double cx = (lx + pHalf) * sc, cy = (lz + pHalf) * sc;
        int y0 = std::max(outY0, (int)std::floor(cy - R));
        int y1 = std::min(outY1, (int)std::ceil(cy + R));
        if (y0 > y1) continue;
        int x0 = std::max(0, (int)std::floor(cx - R));
        int x1 = std::min(pSize - 1, (int)std::ceil(cx + R));
        for (int y = y0; y <= y1; y++) {
          double dy = y + 0.5 - cy;
          double dy2 = dy * dy;
          size_t rowOff = (size_t)y * pSize;
          for (int x = x0; x <= x1; x++) {
            double dx = x + 0.5 - cx;
            double d2 = (dx * dx + dy2) * invR2;
            if (d2 >= 1.0) continue;
            double om = 1.0 - d2;
            int vi = (int)std::llround(255.0 * om * om);
            if (vi > 255) vi = 255;
            size_t o = rowOff + x;
            if ((uint8_t)vi > lampPool[o]) lampPool[o] = (uint8_t)vi;
          }
        }
      }
    }, cancel)) return {};
  }

  // Pass 3a: 물(3) · 공항 폴리곤(4) 이진 채우기 → 해안선 벡터 변 기반 선형 SDF(±2.75 px) 변환
  std::vector<uint8_t> waterMask((size_t)pSize * pSize, 0);
  for (int c = 0; c < cmdCount; c++) {
    if ((c & 31) == 0 && cancel.isCancelled()) return {};
    int op = (int)cmdMeta[c * 4];
    if (op != 3 && op != 4) continue;
    int n = (int)cmdMeta[c * 4 + 3];
    if (n < 3 || cmdOff[c] + (size_t)n * 2 > coordFloatCount) continue;
    const float* pts = cmdCoords + cmdOff[c];
    if (op == 3) {
      fillPolygonXZCpp(waterGrid.data(), size, halfM, pts, n, 255, xs);
      fillPolygonXZCpp(waterMask.data(), pSize, pHalf, pts, n, 255, xs);
    } else if (op == 4) {
      int sub = (int)cmdMeta[c * 4 + 1];
      fillPolygonXZCpp(grid.data(), size, halfM, pts, n, 235, xs);
      fillPolygonXZCpp(zoneGrid.data(), size, halfM, pts, n, 7 * 20, xs);
      fillPolygonXZCpp(waterGrid.data(), size, halfM, pts, n, 0, xs);
      fillPolygonXZCpp(waterMask.data(), pSize, pHalf, pts, n, 0, xs);
      if (sub == 1 || sub == 2) {
        int ch = sub == 1 ? 1 : 0;
        fillPolygonMaxStride2Cpp(pave.data(), pSize, pHalf, ch, pts, n, 255, xs);
      }
    }
  }
  {
    const double sdfW = PAVE_SDF_HALF_PX_CPP;
    const float sdfW2 = (float)(sdfW * sdfW);
    const double inv2SdfW = 1.0 / (2.0 * sdfW);
    std::vector<float> waterMinDist2((size_t)pSize * pSize, (float)((sdfW + 0.5) * (sdfW + 0.5)));
    for (int c = 0; c < cmdCount; c++) {
      if ((c & 31) == 0 && cancel.isCancelled()) return {};
      int op = (int)cmdMeta[c * 4];
      if (op != 3 && op != 4) continue;
      int n = (int)cmdMeta[c * 4 + 3];
      if (n < 3 || cmdOff[c] + (size_t)n * 2 > coordFloatCount) continue;
      stampWaterEdgeSdfCpp(waterMinDist2.data(), waterMask.data(), pSize, pHalf, cmdCoords + cmdOff[c], n, sdfW);
    }
    if (!parallelFor(pSize, [&](int y) {
      size_t row = (size_t)y * pSize;
      for (int x = 0; x < pSize; x++) {
        size_t idx = row + x;
        float d2 = waterMinDist2[idx];
        bool isWater = waterMask[idx] >= 128;
        if (d2 >= sdfW2) {
          waterHi[idx] = isWater ? 255 : 0;
          continue;
        }
        double d = std::sqrt((double)d2);
        double cov = isWater ? (0.5 + d * inv2SdfW) : (0.5 - d * inv2SdfW);
        int vi = (int)std::llround(cov * 255.0);
        waterHi[idx] = (uint8_t)std::max(0, std::min(255, vi));
      }
    }, cancel)) return {};
  }

  // Pass 3b: 선형 하천(6), 공항 선(7), 비포장 농로/임도(8) — SDF waterHi 및 zoneGrid 에 기록
  auto stampZoneHardLine = [&](double axM, double azM, double bxM, double bzM, double rM, uint8_t zVal) {
    double sc = (double)size / (2.0 * halfM);
    double ax = (axM + halfM) * sc, az = (azM + halfM) * sc;
    double bx = (bxM + halfM) * sc, bz = (bzM + halfM) * sc;
    double r = std::max(0.55, rM * sc);
    double r2 = r * r;
    int x0 = std::max(0, (int)std::floor(std::min(ax, bx) - r - 1.0));
    int x1 = std::min(size - 1, (int)std::ceil(std::max(ax, bx) + r + 1.0));
    int z0 = std::max(0, (int)std::floor(std::min(az, bz) - r - 1.0));
    int z1 = std::min(size - 1, (int)std::ceil(std::max(az, bz) + r + 1.0));
    double dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
    double invL2 = L2 > 1e-9 ? 1.0 / L2 : 0.0;
    for (int zz = z0; zz <= z1; zz++) {
      double pz = zz + 0.5;
      size_t row = (size_t)zz * size;
      for (int xx = x0; xx <= x1; xx++) {
        double px = xx + 0.5;
        double t = L2 > 1e-9 ? std::max(0.0, std::min(1.0, ((px - ax) * dx + (pz - az) * dz) * invL2)) : 0.0;
        double ex = px - (ax + t * dx), ez = pz - (az + t * dz);
        if (ex * ex + ez * ez <= r2) zoneGrid[row + xx] = zVal;
      }
    }
  };
  for (int c = 0; c < cmdCount; c++) {
    if ((c & 31) == 0 && cancel.isCancelled()) return {};
    int op = (int)cmdMeta[c * 4];
    if (op != 6 && op != 7 && op != 8) continue;
    int n = (int)cmdMeta[c * 4 + 3];
    if (n < 2 || cmdOff[c] + (size_t)n * 2 > coordFloatCount) continue;
    const float* pts = cmdCoords + cmdOff[c];
    if (op == 6) {
      // 선형 하천(개울·상류 하천)은 고해상도 waterHi(3.125 m/px) + 실개천/농수로(rM<=2.6)는 zoneGrid(9) 에도 기록
      double rM = (double)cmdMeta[c * 4 + 1];
      for (int i = 1; i < n; i++) {
        double ax = pts[(i - 1) * 2], az = pts[(i - 1) * 2 + 1];
        double bx = pts[i * 2], bz = pts[i * 2 + 1];
        stampSegmentMonoCpp(waterHi.data(), pSize, pHalf, ax, az, bx, bz, rM, 255, 1.5);
        if (rM <= 2.6) stampZoneHardLine(ax, az, bx, bz, 10.0, 9 * 20);
      }
    } else if (op == 7) {
      double rM = (double)cmdMeta[c * 4 + 1];
      int ch = (int)cmdMeta[c * 4 + 2];
      for (int i = 1; i < n; i++) {
        double ax = pts[(i - 1) * 2], az = pts[(i - 1) * 2 + 1];
        double bx = pts[i * 2], bz = pts[i * 2 + 1];
        stampSegmentCpp(pave.data(), pSize, pHalf, ch, ax, az, bx, bz, rM, 255);
        stampSegmentMonoCpp(waterHi.data(), pSize, pHalf, ax, az, bx, bz, rM, 0);
        stampZoneHardLine(ax, az, bx, bz, std::max(12.0, rM), 7 * 20);
      }
    } else if (op == 8) {
      double rM = (double)cmdMeta[c * 4 + 1];
      for (int i = 1; i < n; i++) {
        double ax = pts[(i - 1) * 2], az = pts[(i - 1) * 2 + 1];
        double bx = pts[i * 2], bz = pts[i * 2 + 1];
        stampZoneHardLine(ax, az, bx, bz, rM, 8 * 20);
      }
    }
  }

  // 경계 부드럽게 (256×256 도시 + 4채널 토지피복 3×3 가중 블러 1회 — 병렬)
  std::vector<uint8_t> smooth((size_t)size * size, 0);
  std::vector<uint8_t> landcoverSmooth((size_t)size * size * 4, 0);
  if (!parallelFor(size, [&](int y) {
    for (int x = 0; x < size; x++) {
      int acc = 0, w = 0;
      int lcAcc[4] = { 0, 0, 0, 0 };
      for (int dy = -1; dy <= 1; dy++) {
        int yy = std::max(0, std::min(size - 1, y + dy));
        for (int dx = -1; dx <= 1; dx++) {
          int xx = std::max(0, std::min(size - 1, x + dx));
          int wt = (dx == 0 && dy == 0) ? 4 : (dx == 0 || dy == 0) ? 2 : 1;
          size_t idx = (size_t)yy * size + xx;
          acc += grid[idx] * wt;
          size_t lcO = idx * 4;
          lcAcc[0] += landcover[lcO + 0] * wt;
          lcAcc[1] += landcover[lcO + 1] * wt;
          lcAcc[2] += landcover[lcO + 2] * wt;
          lcAcc[3] += landcover[lcO + 3] * wt;
          w += wt;
        }
      }
      size_t outIdx = (size_t)y * size + x;
      smooth[outIdx] = (uint8_t)std::llround((double)acc / w);
      size_t outLcO = outIdx * 4;
      landcoverSmooth[outLcO + 0] = (uint8_t)std::llround((double)lcAcc[0] / w);
      landcoverSmooth[outLcO + 1] = (uint8_t)std::llround((double)lcAcc[1] / w);
      landcoverSmooth[outLcO + 2] = (uint8_t)std::llround((double)lcAcc[2] / w);
      landcoverSmooth[outLcO + 3] = (uint8_t)std::llround((double)lcAcc[3] / w);
    }
  }, cancel)) return {};

  // UMK4 포맷으로 단일 바이트 버퍼 패킹 (UMK3 + 1채널 비블러 zoneGrid 추가)
  uint32_t lampsLen = (uint32_t)lampXZ.size();
  uint32_t fpCount = (uint32_t)fpLens.size();
  size_t totalFpFloats = fpData.size();
  size_t headerBytes = 32;
  size_t u8Bytes = smooth.size() + pave.size() + lampPool.size() + bldCover.size() + waterGrid.size() + waterHi.size() + landcoverSmooth.size() + zoneGrid.size();
  size_t alignedFloatOff = (headerBytes + u8Bytes + 3) & ~size_t(3);
  size_t floatBytes = ((size_t)lampsLen * 2 + fpCount + totalFpFloats) * 4;
  std::vector<uint8_t> packed(alignedFloatOff + floatBytes, 0);

  uint32_t u32H[8];
  float f32H[8];
  std::memset(u32H, 0, sizeof(u32H));
  std::memset(f32H, 0, sizeof(f32H));
  u32H[0] = URBAN_MASK_MAGIC_CPP;
  u32H[1] = (uint32_t)size;
  f32H[2] = (float)halfM;
  u32H[3] = (uint32_t)pSize;
  f32H[4] = (float)pHalf;
  u32H[5] = (uint32_t)bldSize;
  u32H[6] = lampsLen;
  u32H[7] = fpCount;
  // 헤더에 u32/f32 혼합 복사
  std::memcpy(packed.data() + 0, &u32H[0], 4);
  std::memcpy(packed.data() + 4, &u32H[1], 4);
  std::memcpy(packed.data() + 8, &f32H[2], 4);
  std::memcpy(packed.data() + 12, &u32H[3], 4);
  std::memcpy(packed.data() + 16, &f32H[4], 4);
  std::memcpy(packed.data() + 20, &u32H[5], 4);
  std::memcpy(packed.data() + 24, &u32H[6], 4);
  std::memcpy(packed.data() + 28, &u32H[7], 4);

  size_t off = headerBytes;
  auto putBytes = [&](const std::vector<uint8_t>& v) {
    if (!v.empty()) std::memcpy(packed.data() + off, v.data(), v.size());
    off += v.size();
  };
  putBytes(smooth);
  putBytes(pave);
  putBytes(lampPool);
  putBytes(bldCover);
  putBytes(waterGrid);
  putBytes(waterHi);
  putBytes(landcoverSmooth);
  putBytes(zoneGrid);

  size_t fOff = alignedFloatOff;
  if (!lampXZ.empty()) {
    std::memcpy(packed.data() + fOff, lampXZ.data(), lampXZ.size() * 4);
    fOff += lampXZ.size() * 4;
    std::memcpy(packed.data() + fOff, lampDirXZ.data(), lampDirXZ.size() * 4);
    fOff += lampDirXZ.size() * 4;
  }
  if (!fpLens.empty()) {
    std::memcpy(packed.data() + fOff, fpLens.data(), fpLens.size() * 4);
    fOff += fpLens.size() * 4;
  }
  if (!fpData.empty()) {
    std::memcpy(packed.data() + fOff, fpData.data(), fpData.size() * 4);
  }
  return packed;
}

// 비압축 MVT(.pbf) 타일 묶음에서 직접 Protobuf 디코드 + 도시 마스크 UMK2 래스터화까지 원스톱 처리.
// tileMeta: tileCount * 4 int32 [z, x, y, byteLen]
static std::vector<uint8_t> rasterizeUrbanMaskFromPbfPacked(
    int size, int pSize, int bldSize,
    double centerLat, double centerLon, double halfM, double pHalf,
    int tileCount, const int32_t* tileMeta, const uint8_t* tileBytes, size_t totalBytes,
    const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled() || tileCount <= 0 || !tileMeta || !tileBytes) return {};
  constexpr double PI = 3.14159265358979323846;
  const double mPerDegLat = 111320.0;
  const double mPerDegLon = 111320.0 * std::max(0.2, std::cos(centerLat * PI / 180.0));

  std::vector<size_t> tileOff((size_t)tileCount, 0);
  size_t cur = 0;
  for (int t = 0; t < tileCount; t++) {
    tileOff[t] = cur;
    int len = tileMeta[t * 4 + 3];
    if (len > 0) cur += (size_t)len;
  }
  if (cur > totalBytes) return {};

  // 타일별 병렬 Protobuf 디코드 → 결정적 순서로 병합
  std::vector<mvt::UrbanCmdBuffer> perTile((size_t)tileCount);
  if (!parallelFor(tileCount, [&](int t) {
    int z = tileMeta[t * 4 + 0];
    int tx = tileMeta[t * 4 + 1];
    int ty = tileMeta[t * 4 + 2];
    int len = tileMeta[t * 4 + 3];
    if (len <= 0) return;
    // 줌 13 과 14 가 섞여 오면(가벼운 타일) 14 는 건물 윤곽만, 13 의 점지도는 14 가 덮는 사분면을 뺌
    bool inner = false;
    int skip = 0;
    for (int o = 0; o < tileCount; o++) {
      const int *m = tileMeta + o * 4;
      if (m[3] <= 0) continue;
      if (m[0] == z - 1 && m[1] == tx >> 1 && m[2] == ty >> 1) inner = true;
      if (m[0] == z + 1 && m[1] >> 1 == tx && m[2] >> 1 == ty) skip |= 1 << ((m[2] & 1) * 2 + (m[1] & 1));
    }
    mvt::extractUrbanCommandsFromPbfTile(
        tileBytes + tileOff[t], (size_t)len,
        z, tx, ty, centerLat, centerLon, mPerDegLat, mPerDegLon, perTile[t], inner, skip);
  }, cancel)) return {};
  if (cancel.isCancelled()) return {};

  size_t totalMeta = 0, totalCoords = 0;
  for (int t = 0; t < tileCount; t++) {
    totalMeta += perTile[t].meta.size();
    totalCoords += perTile[t].coords.size();
  }
  std::vector<float> allMeta;
  std::vector<float> allCoords;
  allMeta.reserve(totalMeta);
  allCoords.reserve(totalCoords);
  for (int t = 0; t < tileCount; t++) {
    allMeta.insert(allMeta.end(), perTile[t].meta.begin(), perTile[t].meta.end());
    allCoords.insert(allCoords.end(), perTile[t].coords.begin(), perTile[t].coords.end());
  }

  int cmdCount = (int)(allMeta.size() / 4);
  return rasterizeUrbanMaskPacked(
      size, pSize, bldSize, halfM, pHalf,
      cmdCount, allMeta.data(), allCoords.data(), allCoords.size(), cancel);
}

} // namespace bake
