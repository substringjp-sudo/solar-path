// building_bake.h — 주변 건물 3D 병합 기하 생성(Ear-clipping + 9종 지붕 + 처마 + 외벽 + PickIndex) 및
// 512x512 건물 높이장 텍스처 스캔라인 래스터화 C++ 멀티스레드 구현.
// src/utils/buildingTiles.ts 와 수학적·기하학적으로 동일.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <vector>
#include "parallel.h"

namespace bake {

namespace bld_detail {

constexpr double WALL_SUBDIV_M = 18.0;
constexpr double SKIRT_DEPTH_M = 5.0;
constexpr double WINDOW_CELL_M = 3.2;

struct Pt2 {
  double x, z;
};

inline double signedAreaXZ(const std::vector<Pt2>& pts) {
  double a = 0.0;
  size_t n = pts.size();
  for (size_t i = 0; i < n; i++) {
    const Pt2& p = pts[i];
    const Pt2& q = pts[(i + 1) % n];
    a += p.x * q.z - q.x * p.z;
  }
  return a * 0.5;
}

inline bool pointInTriXZ(
    double px, double pz,
    double ax, double az, double bx, double bz, double cx, double cz) {
  double c1 = (bx - ax) * (pz - az) - (bz - az) * (px - ax);
  double c2 = (cx - bx) * (pz - bz) - (cz - bz) * (px - bx);
  double c3 = (ax - cx) * (pz - cz) - (az - cz) * (px - cx);
  return (c1 >= -1e-7 && c2 >= -1e-7 && c3 >= -1e-7) || (c1 <= 1e-7 && c2 <= 1e-7 && c3 <= 1e-7);
}

inline void triangulatePolygonXZ(const std::vector<Pt2>& pts, std::vector<int>& tris) {
  tris.clear();
  int n = (int)pts.size();
  if (n < 3) return;
  if (n == 3) { tris.push_back(0); tris.push_back(1); tris.push_back(2); return; }

  bool ccw = signedAreaXZ(pts) >= 0.0;
  std::vector<int> idx(n);
  for (int i = 0; i < n; i++) idx[i] = ccw ? i : (n - 1 - i);
  int guard = n * n;

  while ((int)idx.size() > 3 && guard-- > 0) {
    bool clipped = false;
    int m = (int)idx.size();
    for (int k = 0; k < m; k++) {
      int iPrev = idx[(k - 1 + m) % m];
      int iCur = idx[k];
      int iNext = idx[(k + 1) % m];
      const Pt2& a = pts[iPrev];
      const Pt2& b = pts[iCur];
      const Pt2& c = pts[iNext];
      double cross = (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
      if (cross <= 1e-8) continue;

      bool inside = false;
      for (int t = 0; t < m; t++) {
        int vi = idx[t];
        if (vi == iPrev || vi == iCur || vi == iNext) continue;
        const Pt2& p = pts[vi];
        if (pointInTriXZ(p.x, p.z, a.x, a.z, b.x, b.z, c.x, c.z)) { inside = true; break; }
      }
      if (inside) continue;

      tris.push_back(iPrev);
      tris.push_back(iCur);
      tris.push_back(iNext);
      idx.erase(idx.begin() + k);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if ((int)idx.size() == 3) {
    tris.push_back(idx[0]);
    tris.push_back(idx[1]);
    tris.push_back(idx[2]);
  }
}

inline void subdivideFootprintXZ(const std::vector<Pt2>& pts, double maxSegM, std::vector<Pt2>& out) {
  out.clear();
  size_t n = pts.size();
  for (size_t i = 0; i < n; i++) {
    const Pt2& a = pts[i];
    const Pt2& b = pts[(i + 1) % n];
    double len = std::hypot(b.x - a.x, b.z - a.z);
    int steps = len > maxSegM ? std::min(8, (int)std::ceil(len / maxSegM)) : 1;
    for (int s = 0; s < steps; s++) {
      double t = (double)s / (double)steps;
      out.push_back({ a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t });
    }
  }
}

inline bool isStarShapedCCW(const std::vector<Pt2>& pts, double cx, double cz) {
  size_t n = pts.size();
  for (size_t i = 0; i < n; i++) {
    const Pt2& a = pts[i];
    const Pt2& b = pts[(i + 1) % n];
    double cross = (b.x - a.x) * (cz - a.z) - (b.z - a.z) * (cx - a.x);
    if (cross <= 0.01) return false;
  }
  return true;
}

inline double jsMod1Abs(double x) {
  double a = std::fabs(x);
  return a - std::floor(a);
}

inline int classifyStyleAuto(double topH, double areaM2, double cx, double cz) {
  double h = jsMod1Abs(std::sin(cx * 0.137 + cz * 0.293) * 43758.5453);
  if (topH <= 11.5 && areaM2 >= 900.0) return 3;
  if (topH >= 38.0) return h < 0.62 ? 1 : 0;
  if (topH >= 22.0) return h < 0.34 ? 1 : 0;
  if (topH >= 12.0) return h < 0.72 ? 0 : (h < 0.88 ? 2 : 1);
  if (areaM2 < 140.0) return h < 0.65 ? 0 : 2;
  return h < 0.48 ? 2 : 0;
}

inline int roofRegionCode(double lat, double lon) {
  if (lat >= 33.0 && lat <= 39.2 && lon >= 124.4 && lon <= 129.5) return 1; // Korea
  if (lat >= 24.0 && lat <= 46.0 && lon > 129.5 && lon <= 146.5) return 2;  // Japan
  if (lat >= 35.0 && lat <= 71.0 && lon >= -11.0 && lon <= 40.0) return 3; // Europe
  return 0; // North America / Global
}

// roofShape: 0=flat, 1=gabled, 2=hipped, 3=pyramidal, 4=dome, 5=skillion, 6=mansard, 7=half-hipped, 8=sawtooth
inline int classifyRoofAuto(int styleId, double topH, double areaM2, double cx, double cz, int region) {
  double h = jsMod1Abs(std::sin(cx * 0.271 + cz * 0.193 + 1.7) * 43758.5453);
  if (region == 1) { // Korea
    if (styleId == 0 && topH <= 9.5 && areaM2 < 240.0) {
      if (h < 0.38) return 1;
      if (h < 0.52) return 2;
      if (h < 0.58) return 7;
      return 0;
    }
    if (styleId == 2 && topH <= 12.5 && areaM2 < 450.0) {
      if (h < 0.16) return 1;
      if (h < 0.24) return 2;
      return 0;
    }
    if (styleId == 3 && topH <= 11.5 && areaM2 >= 220.0) {
      if (h < 0.42) return 1;
      if (h < 0.60) return 8;
      return 0;
    }
    return 0;
  }
  if (region == 2) { // Japan
    if (styleId == 0 && topH <= 10.5 && areaM2 < 280.0) {
      if (h < 0.54) return 1;
      if (h < 0.82) return 2;
      if (h < 0.92) return 7;
      return 0;
    }
    if (styleId == 2 && topH <= 12.5 && areaM2 < 450.0) {
      if (h < 0.28) return 1;
      if (h < 0.46) return 2;
      return 0;
    }
    if (styleId == 3 && topH <= 11.5 && areaM2 >= 220.0) {
      if (h < 0.48) return 1;
      if (h < 0.64) return 8;
      return 0;
    }
    return 0;
  }
  if (region == 3) { // Europe
    if (styleId == 0 && topH <= 12.5 && areaM2 < 320.0) {
      if (h < 0.52) return 1;
      if (h < 0.76) return 2;
      if (h < 0.90) return 6;
      return 0;
    }
    if ((styleId == 0 || styleId == 2) && topH > 12.5 && topH <= 24.0 && areaM2 < 750.0) {
      if (h < 0.36) return 6;
      if (h < 0.60) return 2;
      return 0;
    }
    if (styleId == 2 && topH <= 12.5 && areaM2 < 450.0) {
      if (h < 0.36) return 1;
      if (h < 0.58) return 2;
      if (h < 0.72) return 6;
      return 0;
    }
    if (styleId == 3 && topH <= 11.5 && areaM2 >= 220.0) {
      if (h < 0.40) return 1;
      if (h < 0.62) return 8;
      return 0;
    }
    return 0;
  }
  // North America / Global
  if (styleId == 0 && topH <= 9.5 && areaM2 < 260.0) {
    if (h < 0.58) return 1;
    if (h < 0.84) return 2;
    return 0;
  }
  if (styleId == 2 && topH <= 12.5 && areaM2 < 450.0) {
    if (h < 0.22) return 1;
    if (h < 0.36) return 2;
    return 0;
  }
  if (styleId == 3 && topH <= 11.5 && areaM2 >= 220.0) {
    if (h < 0.42) return 1;
    if (h < 0.56) return 8;
    return 0;
  }
  return 0;
}

struct ObbFrame {
  double ax, az;       // 주축(장축) 단위벡터
  double rx, rz;       // 직교(단축) 단위벡터
  double ox, oz;       // OBB 중심
  double lenU, lenV;   // 장축/단축 길이
  double uMin, uMax, vMin, vMax;
};

inline ObbFrame computeObbFrame(const std::vector<Pt2>& pts, double cx, double cz, bool across) {
  double ax = 1.0, az = 0.0, bestL = 0.0;
  size_t n = pts.size();
  for (size_t i = 0; i < n; i++) {
    const Pt2& a = pts[i];
    const Pt2& b = pts[(i + 1) % n];
    double l = std::hypot(b.x - a.x, b.z - a.z);
    if (l > bestL) { bestL = l; ax = (b.x - a.x) / l; az = (b.z - a.z) / l; }
  }
  double rx = -az, rz = ax;
  auto projRange = [&](double ux, double uz, double& lo, double& hi) {
    lo = std::numeric_limits<double>::infinity();
    hi = -std::numeric_limits<double>::infinity();
    for (const auto& p : pts) {
      double d = (p.x - cx) * ux + (p.z - cz) * uz;
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    }
  };
  double uMin, uMax, vMin, vMax;
  projRange(ax, az, uMin, uMax);
  projRange(rx, rz, vMin, vMax);
  double lenU = uMax - uMin, lenV = vMax - vMin;
  bool swapAxes = (lenV > lenU) != across;
  if (swapAxes) {
    std::swap(ax, rx); std::swap(az, rz);
    std::swap(uMin, vMin); std::swap(uMax, vMax);
    std::swap(lenU, lenV);
  }
  double uMid = 0.5 * (uMin + uMax);
  double vMid = 0.5 * (vMin + vMax);
  double ox = cx + ax * uMid + rx * vMid;
  double oz = cz + az * uMid + rz * vMid;
  return { ax, az, rx, rz, ox, oz, std::max(0.5, lenU), std::max(0.5, lenV), uMin, uMax, vMin, vMax };
}

// 단순 다각형을 반평면 (sideSign * ((p - O)·R) >= 0)으로 Sutherland-Hodgman 클리핑
inline void clipPolyByLine(
    const std::vector<Pt2>& poly,
    double ox, double oz, double rx, double rz, double sideSign,
    std::vector<Pt2>& out) {
  out.clear();
  size_t n = poly.size();
  if (n < 3) return;
  auto eval = [&](const Pt2& p) {
    return sideSign * ((p.x - ox) * rx + (p.z - oz) * rz);
  };
  for (size_t i = 0; i < n; i++) {
    const Pt2& a = poly[i];
    const Pt2& b = poly[(i + 1) % n];
    double da = eval(a);
    double db = eval(b);
    bool inA = da >= -1e-6;
    bool inB = db >= -1e-6;
    if (inA) out.push_back(a);
    if ((inA && !inB) || (!inA && inB)) {
      double denom = da - db;
      if (std::fabs(denom) > 1e-9) {
        double t = std::max(0.0, std::min(1.0, da / denom));
        Pt2 ip{ a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t };
        if (out.empty() || std::hypot(ip.x - out.back().x, ip.z - out.back().z) > 1e-4) {
          out.push_back(ip);
        }
      }
    }
  }
  if (out.size() >= 2 && std::hypot(out.back().x - out.front().x, out.back().z - out.front().z) < 1e-4) {
    out.pop_back();
  }
}

// 별형 폴리곤 외곽을 바깥으로 처마(eaves)만큼 확장
inline void makeEaveRing(const std::vector<Pt2>& pts, double cx, double cz, double outM, std::vector<Pt2>& out) {
  out.resize(pts.size());
  for (size_t i = 0; i < pts.size(); i++) {
    double dx = pts[i].x - cx, dz = pts[i].z - cz;
    double d = std::hypot(dx, dz);
    double sc = d > 1e-3 ? (d + outM) / d : 1.0;
    out[i] = { cx + dx * sc, cz + dz * sc };
  }
}

struct ChunkBuffers {
  std::vector<float> pos, norm, gnd, win, style;
  std::vector<float> pCx, pCz, pTopH, pBotH, pRad, pRing;
  std::vector<uint32_t> pRingLen;
  uint32_t buildingCount = 0;

  void pushTri(
      double ax, double ay, double az,
      double bx, double by, double bz,
      double cx, double cy, double cz,
      double nx, double ny, double nz,
      double gx, double gz,
      double ua, double va,
      double ub, double vb,
      double uc, double vc,
      double cols, double rows,
      double styleId) {
    pos.push_back((float)ax); pos.push_back((float)ay); pos.push_back((float)az);
    pos.push_back((float)bx); pos.push_back((float)by); pos.push_back((float)bz);
    pos.push_back((float)cx); pos.push_back((float)cy); pos.push_back((float)cz);

    float fnx = (float)nx, fny = (float)ny, fnz = (float)nz;
    norm.push_back(fnx); norm.push_back(fny); norm.push_back(fnz);
    norm.push_back(fnx); norm.push_back(fny); norm.push_back(fnz);
    norm.push_back(fnx); norm.push_back(fny); norm.push_back(fnz);

    float fgx = (float)gx, fgz = (float)gz;
    gnd.push_back(fgx); gnd.push_back(fgz);
    gnd.push_back(fgx); gnd.push_back(fgz);
    gnd.push_back(fgx); gnd.push_back(fgz);

    float fc = (float)cols, fr = (float)rows;
    win.push_back((float)ua); win.push_back((float)va); win.push_back(fc); win.push_back(fr);
    win.push_back((float)ub); win.push_back((float)vb); win.push_back(fc); win.push_back(fr);
    win.push_back((float)uc); win.push_back((float)vc); win.push_back(fc); win.push_back(fr);

    float fs = (float)styleId;
    style.push_back(fs); style.push_back(fs); style.push_back(fs);
  }

  void pushRoofTri(
      double ax, double ay, double az,
      double bx, double by, double bz,
      double cxP, double cyP, double czP,
      double gx, double gz,
      double styleId) {
    double ux = bx - ax, uy = by - ay, uz = bz - az;
    double vx = cxP - ax, vy = cyP - ay, vz = czP - az;
    double nx = uy * vz - uz * vy;
    double ny = uz * vx - ux * vz;
    double nz = ux * vy - uy * vx;
    double len = std::sqrt(nx * nx + ny * ny + nz * nz);
    if (len < 1e-6) return;
    nx /= len; ny /= len; nz /= len;
    double yMin = std::min(ay, std::min(by, cyP));
    double rise = std::max(ay, std::max(by, cyP)) - yMin;
    bool isSloped = rise > 0.15;
    double wcZ = isSloped ? -1.0 : 0.0;
    double wcW = isSloped ? -std::max(1.0, std::round(rise * 10.0)) : 0.0;
    double va = isSloped ? (ay - yMin) : -1.0;
    double vb = isSloped ? (by - yMin) : -1.0;
    double vc = isSloped ? (cyP - yMin) : -1.0;
    if (ny < 0.0) {
      pushTri(ax, ay, az, cxP, cyP, czP, bx, by, bz, -nx, -ny, -nz, gx, gz, 0.0, vc, 0.0, vb, 0.0, va, wcZ, wcW, styleId);
    } else {
      pushTri(ax, ay, az, bx, by, bz, cxP, cyP, czP, nx, ny, nz, gx, gz, 0.0, va, 0.0, vb, 0.0, vc, wcZ, wcW, styleId);
    }
  }
};

}  // namespace bld_detail

// elemMeta: elemCount * 7 doubles:
//   [ptCount, topH, minH, styleHint(-1 or 0..3), roofHint(-1 or 0..8), explicitRoofH(-1 or >0), roofOrientDir]
//   roofOrientDir: 0=along, 1=across, 1000+deg=along+roof:direction, 2000+deg=across+roof:direction
// elemCoords: sum(ptCount) * 2 doubles: [lat, lon, ...]
// 반환: 직렬화 바이너리 버퍼 (헤더 16B + float32/uint32 배열들)
inline std::vector<uint8_t> buildMergedBuildingsPacked(
    int elemCount,
    double centerLat, double centerLon, double maxRadiusM,
    const double* elemMeta, const double* elemCoords, size_t totalCoordDoubles,
    const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return {};
  if (elemCount <= 0) {
    std::vector<uint8_t> empty(16, 0);
    return empty;
  }

  // 각 요소의 좌표 시작 오프셋 선계산
  std::vector<size_t> coordStart(elemCount + 1, 0);
  for (int i = 0; i < elemCount; i++) {
    int cnt = std::max(0, (int)elemMeta[(size_t)i * 7]);
    coordStart[i + 1] = coordStart[i] + (size_t)cnt * 2;
  }
  if (coordStart[elemCount] > totalCoordDoubles) {
    std::vector<uint8_t> empty(16, 0);
    return empty;
  }

  double mPerDegLat = 111320.0;
  double mPerDegLon = 111320.0 * std::cos((centerLat * M_PI) / 180.0);
  // 음수 반경 = 타일 미리 굽기: 보는 자리가 없으므로 모든 건물을 -maxRadiusM 만큼 떨어진 것으로 보고 만듦(거리로 버리지 않음)
  const bool tileBake = maxRadiusM < 0.0;
  double maxR2 = maxRadiusM * maxRadiusM;
  int region = bld_detail::roofRegionCode(centerLat, centerLon);

  int nChunks = std::min(bakeCores(), std::max(1, elemCount / 64));
  std::vector<bld_detail::ChunkBuffers> chunks(nChunks);

  bool ok = parallelFor(nChunks, [&](int cid) {
    int e0 = (int)((int64_t)cid * elemCount / nChunks);
    int e1 = (int)((int64_t)(cid + 1) * elemCount / nChunks);
    auto& out = chunks[cid];
    std::vector<bld_detail::Pt2> rawPts, oriented, ring, ring55, eaveRing, halfA, halfB;
    std::vector<int> roofTris, trisA, trisB;

    for (int ei = e0; ei < e1; ei++) {
      if ((ei & 15) == 0 && cancel.isCancelled()) return;
      const double* meta = elemMeta + (size_t)ei * 7;
      int ptCount = (int)meta[0];
      if (ptCount < 3) continue;
      double topH = meta[1];
      double minH = meta[2];
      int styleHint = (int)meta[3];
      int roofHint = (int)meta[4];
      double explicitRoofH = meta[5];
      double m6 = meta[6];
      bool hasRoofDir = m6 >= 1000.0;
      bool roofAcross = hasRoofDir ? (m6 >= 2000.0) : (m6 > 0.5);
      double roofDirDeg = hasRoofDir ? (m6 - (roofAcross ? 2000.0 : 1000.0)) : -1.0;

      const double* coords = elemCoords + coordStart[ei];
      rawPts.clear();
      rawPts.reserve(ptCount);
      for (int i = 0; i < ptCount; i++) {
        double lat = coords[i * 2];
        double lon = coords[i * 2 + 1];
        if (!std::isfinite(lat) || !std::isfinite(lon)) continue;
        double x = (lon - centerLon) * mPerDegLon;
        double z = -(lat - centerLat) * mPerDegLat;
        if (!rawPts.empty()) {
          const auto& prev = rawPts.back();
          if (std::hypot(x - prev.x, z - prev.z) < 0.4) continue;
        }
        rawPts.push_back({ x, z });
      }
      if (rawPts.size() >= 3) {
        if (std::hypot(rawPts.back().x - rawPts.front().x, rawPts.back().z - rawPts.front().z) < 0.4) {
          rawPts.pop_back();
        }
      }
      if (rawPts.size() < 3) continue;

      double cx = 0.0, cz = 0.0;
      double minX = std::numeric_limits<double>::infinity();
      double maxX = -std::numeric_limits<double>::infinity();
      double minZ = std::numeric_limits<double>::infinity();
      double maxZ = -std::numeric_limits<double>::infinity();
      for (const auto& p : rawPts) {
        cx += p.x; cz += p.z;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
      }
      cx /= (double)rawPts.size();
      cz /= (double)rawPts.size();
      double distSq = tileBake ? maxR2 : cx * cx + cz * cz;
      if (distSq > maxR2) continue;
      if (!tileBake && (distSq < 9.0 || (minX <= 2.5 && maxX >= -2.5 && minZ <= 2.5 && maxZ >= -2.5))) continue;
      if (topH <= minH + 0.5) continue;

      double baseH = minH > 0.2 ? minH : -bld_detail::SKIRT_DEPTH_M;
      double rawArea = bld_detail::signedAreaXZ(rawPts);
      bool ccw = rawArea >= 0.0;
      double areaM2 = std::fabs(rawArea);
      if (distSq > 550.0 * 550.0 && areaM2 < 26.0 && topH < 6.0) continue;

      // 겉모습 씨앗은 건물 첫 점의 경위도(약 1 m 단위) — 어디서 보든, 미리 구워도 같은 건물은 같은 모습
      const double seedX = coords[1] * 1e5, seedZ = -coords[0] * 1e5;
      int styleId = styleHint >= 0 ? styleHint : bld_detail::classifyStyleAuto(topH, areaM2, seedX, seedZ);
      oriented.assign(rawPts.begin(), rawPts.end());
      if (!ccw) std::reverse(oriented.begin(), oriented.end());

      if (distSq <= 320.0 * 320.0) {
        bld_detail::subdivideFootprintXZ(oriented, bld_detail::WALL_SUBDIV_M, ring);
      } else if (distSq <= 550.0 * 550.0) {
        bld_detail::subdivideFootprintXZ(oriented, bld_detail::WALL_SUBDIV_M * 2.0, ring);
      } else {
        ring = oriented;
      }

      bld_detail::triangulatePolygonXZ(oriented, roofTris);
      if (roofTris.size() < 3) continue;

      int roofShape = ((distSq > 420.0 * 420.0 || minH > 0.2) && roofHint < 0)
          ? 0
          : (roofHint >= 0 ? roofHint : bld_detail::classifyRoofAuto(styleId, topH, areaM2, seedX, seedZ, region));

      double span = std::min(maxX - minX, maxZ - minZ);
      double maxRoofH = std::max(0.4, topH - minH - 0.1);
      double ridgeH = explicitRoofH > 0.0 ? std::min(explicitRoofH, maxRoofH) : (
          roofShape == 4 ? std::min(5.2, std::max(1.8, span * 0.30))
          : roofShape == 5 ? std::min(2.6, std::max(1.0, span * 0.16))
          : roofShape == 6 ? std::min(3.4, std::max(1.8, span * 0.18))
          : roofShape == 8 ? std::min(2.2, std::max(1.1, span * 0.12))
          : styleId == 3 ? std::min(2.2, std::max(1.1, span * 0.11))
          : std::min(3.6, std::max(1.3, span * 0.24)));
      if (topH - minH < 2.2) roofShape = 0;
      double eaveH = roofShape == 0 ? topH
          : (explicitRoofH > 0.0 ? std::max(minH, topH - ridgeH) : std::max(minH + 0.6, topH - ridgeH * 0.40));
      double peakH = roofShape == 0 ? topH : (explicitRoofH > 0.0 ? topH : eaveH + ridgeH);

      bool starOk = (roofShape != 0 && roofShape != 5) ? bld_detail::isStarShapedCCW(oriented, cx, cz) : false;
      bld_detail::ObbFrame obb{ 1, 0, 0, 1, cx, cz, 1, 1, 0, 1, 0, 1 };
      if (roofShape != 0) {
        obb = bld_detail::computeObbFrame(oriented, cx, cz, roofAcross);
      }

      if (roofShape == 8 && (oriented.size() != 4 || obb.lenU < 14.0)) {
        roofShape = 1;
      }
      if (roofShape == 7 && oriented.size() != 4) {
        roofShape = starOk ? 2 : 0;
      }
      if (roofShape == 6 && !starOk) {
        roofShape = 0;
      }
      if ((roofShape == 2 || roofShape == 3 || roofShape == 4) && !starOk) {
        roofShape = 0;
      }

      // 다각형 박공(L자 등 5..12각형)은 클리핑 성공 여부를 사전 검증
      bool hasMultiGable = false;
      if (roofShape == 1 && oriented.size() != 4) {
        if (oriented.size() <= 12) {
          bld_detail::clipPolyByLine(oriented, obb.ox, obb.oz, obb.rx, obb.rz, -1.0, halfA);
          bld_detail::clipPolyByLine(oriented, obb.ox, obb.oz, obb.rx, obb.rz, +1.0, halfB);
          bld_detail::triangulatePolygonXZ(halfA, trisA);
          bld_detail::triangulatePolygonXZ(halfB, trisB);
          if (halfA.size() >= 3 && halfB.size() >= 3 && trisA.size() >= 3 && trisB.size() >= 3) {
            hasMultiGable = true;
          } else {
            roofShape = starOk ? 2 : 0;
          }
        } else {
          roofShape = starOk ? 2 : 0;
        }
      }

      double eaveOut = (distSq <= 420.0 * 420.0 && span >= 4.0) ? std::min(0.38, span * 0.08) : 0.0;
      double eaveTipH = eaveOut > 0.0
          ? std::max(minH + 0.3, eaveH - eaveOut * (ridgeH / std::max(1.5, obb.lenV * 0.5)))
          : eaveH;

      auto emitSoffitEdge = [&](const bld_detail::Pt2& a, const bld_detail::Pt2& b,
                                const bld_detail::Pt2& ae, const bld_detail::Pt2& be, double tipY) {
        out.pushTri(a.x, eaveH, a.z, ae.x, tipY, ae.z, b.x, eaveH, b.z, 0, -1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
        out.pushTri(b.x, eaveH, b.z, ae.x, tipY, ae.z, be.x, tipY, be.z, 0, -1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
      };

      bool hasSkillion = false;
      double skVx = 0.0, skVz = 0.0, skVMin = 0.0, skVSpan = 1.0;
      auto skillionAt = [&](double x, double z) -> double {
        return eaveH + ridgeH * (((x - cx) * skVx + (z - cz) * skVz - skVMin) / skVSpan);
      };
      auto multiGableAt = [&](double x, double z) -> double {
        double v = std::fabs((x - obb.ox) * obb.rx + (z - obb.oz) * obb.rz);
        double f = 1.0 - std::min(1.0, v / std::max(0.5, obb.lenV * 0.5));
        return eaveH + ridgeH * f;
      };

      if (roofShape == 5) {
        hasSkillion = true;
        if (roofDirDeg >= 0.0) {
          double rad = roofDirDeg * M_PI / 180.0;
          skVx = -std::sin(rad);
          skVz = std::cos(rad);
        } else {
          double cxx = 0.0, czz = 0.0, cxz = 0.0;
          for (const auto& p : oriented) {
            double dx = p.x - cx, dz = p.z - cz;
            cxx += dx * dx; czz += dz * dz; cxz += dx * dz;
          }
          double theta = 0.5 * std::atan2(2.0 * cxz, cxx - czz);
          skVx = -std::sin(theta); skVz = std::cos(theta);
        }
        double vMin = std::numeric_limits<double>::infinity();
        double vMax = -std::numeric_limits<double>::infinity();
        for (const auto& p : oriented) {
          double pv = (p.x - cx) * skVx + (p.z - cz) * skVz;
          if (pv < vMin) vMin = pv;
          if (pv > vMax) vMax = pv;
        }
        skVMin = vMin;
        skVSpan = std::max(0.5, vMax - vMin);
        for (size_t t = 0; t < roofTris.size(); t += 3) {
          const auto& a = oriented[roofTris[t]];
          const auto& b = oriented[roofTris[t + 1]];
          const auto& c = oriented[roofTris[t + 2]];
          out.pushRoofTri(a.x, skillionAt(a.x, a.z), a.z, c.x, skillionAt(c.x, c.z), c.z, b.x, skillionAt(b.x, b.z), b.z, cx, cz, styleId);
        }
      } else if (roofShape == 1 && oriented.size() == 4) {
        double e01 = std::hypot(oriented[1].x - oriented[0].x, oriented[1].z - oriented[0].z)
                   + std::hypot(oriented[3].x - oriented[2].x, oriented[3].z - oriented[2].z);
        double e12 = std::hypot(oriented[2].x - oriented[1].x, oriented[2].z - oriented[1].z)
                   + std::hypot(oriented[0].x - oriented[3].x, oriented[0].z - oriented[3].z);
        int shift = e12 < e01 ? 1 : 0;
        if (roofAcross) shift = 1 - shift;
        const auto& wp0 = oriented[shift % 4];
        const auto& wp1 = oriented[(shift + 1) % 4];
        const auto& wp2 = oriented[(shift + 2) % 4];
        const auto& wp3 = oriented[(shift + 3) % 4];
        if (eaveOut > 0.0) {
          bld_detail::makeEaveRing(oriented, cx, cz, eaveOut, eaveRing);
          const auto& p0 = eaveRing[shift % 4];
          const auto& p1 = eaveRing[(shift + 1) % 4];
          const auto& p2 = eaveRing[(shift + 2) % 4];
          const auto& p3 = eaveRing[(shift + 3) % 4];
          bld_detail::Pt2 m0{ (p0.x + p1.x) * 0.5, (p0.z + p1.z) * 0.5 };
          bld_detail::Pt2 m1{ (p2.x + p3.x) * 0.5, (p2.z + p3.z) * 0.5 };
          out.pushRoofTri(p1.x, eaveTipH, p1.z, p2.x, eaveTipH, p2.z, m1.x, peakH, m1.z, cx, cz, styleId);
          out.pushRoofTri(p1.x, eaveTipH, p1.z, m1.x, peakH, m1.z, m0.x, peakH, m0.z, cx, cz, styleId);
          out.pushRoofTri(p3.x, eaveTipH, p3.z, p0.x, eaveTipH, p0.z, m0.x, peakH, m0.z, cx, cz, styleId);
          out.pushRoofTri(p3.x, eaveTipH, p3.z, m0.x, peakH, m0.z, m1.x, peakH, m1.z, cx, cz, styleId);
          emitSoffitEdge(wp1, wp2, p1, p2, eaveTipH);
          emitSoffitEdge(wp3, wp0, p3, p0, eaveTipH);
        } else {
          bld_detail::Pt2 m0{ (wp0.x + wp1.x) * 0.5, (wp0.z + wp1.z) * 0.5 };
          bld_detail::Pt2 m1{ (wp2.x + wp3.x) * 0.5, (wp2.z + wp3.z) * 0.5 };
          out.pushRoofTri(wp1.x, eaveH, wp1.z, wp2.x, eaveH, wp2.z, m1.x, peakH, m1.z, cx, cz, styleId);
          out.pushRoofTri(wp1.x, eaveH, wp1.z, m1.x, peakH, m1.z, m0.x, peakH, m0.z, cx, cz, styleId);
          out.pushRoofTri(wp3.x, eaveH, wp3.z, wp0.x, eaveH, wp0.z, m0.x, peakH, m0.z, cx, cz, styleId);
          out.pushRoofTri(wp3.x, eaveH, wp3.z, m0.x, peakH, m0.z, m1.x, peakH, m1.z, cx, cz, styleId);
        }
      } else if (roofShape == 1 && hasMultiGable) {
        for (size_t t = 0; t < trisA.size(); t += 3) {
          const auto& a = halfA[trisA[t]];
          const auto& b = halfA[trisA[t + 1]];
          const auto& c = halfA[trisA[t + 2]];
          out.pushRoofTri(a.x, multiGableAt(a.x, a.z), a.z, c.x, multiGableAt(c.x, c.z), c.z, b.x, multiGableAt(b.x, b.z), b.z, cx, cz, styleId);
        }
        for (size_t t = 0; t < trisB.size(); t += 3) {
          const auto& a = halfB[trisB[t]];
          const auto& b = halfB[trisB[t + 1]];
          const auto& c = halfB[trisB[t + 2]];
          out.pushRoofTri(a.x, multiGableAt(a.x, a.z), a.z, c.x, multiGableAt(c.x, c.z), c.z, b.x, multiGableAt(b.x, b.z), b.z, cx, cz, styleId);
        }
      } else if (roofShape == 4) {
        double midH = eaveH + ridgeH * 0.78;
        ring55.resize(oriented.size());
        for (size_t i = 0; i < oriented.size(); i++) {
          ring55[i] = { cx + (oriented[i].x - cx) * 0.55, cz + (oriented[i].z - cz) * 0.55 };
        }
        for (size_t i = 0; i < oriented.size(); i++) {
          size_t j = (i + 1) % oriented.size();
          const auto& a = oriented[i]; const auto& b = oriented[j];
          const auto& a2 = ring55[i]; const auto& b2 = ring55[j];
          out.pushRoofTri(a.x, eaveH, a.z, b2.x, midH, b2.z, b.x, eaveH, b.z, cx, cz, styleId);
          out.pushRoofTri(a.x, eaveH, a.z, a2.x, midH, a2.z, b2.x, midH, b2.z, cx, cz, styleId);
          out.pushRoofTri(a2.x, midH, a2.z, cx, peakH, cz, b2.x, midH, b2.z, cx, cz, styleId);
        }
      } else if (roofShape == 6) {
        // 만사드(mansard): 급경사 스커트 + 상단 평지붕 캡
        double insetF = std::min(0.22, std::max(0.12, 1.4 / std::max(2.0, span * 0.5)));
        ring55.resize(oriented.size());
        for (size_t i = 0; i < oriented.size(); i++) {
          ring55[i] = {
            oriented[i].x + (cx - oriented[i].x) * insetF,
            oriented[i].z + (cz - oriented[i].z) * insetF
          };
        }
        for (size_t i = 0; i < oriented.size(); i++) {
          size_t j = (i + 1) % oriented.size();
          const auto& a = oriented[i]; const auto& b = oriented[j];
          const auto& ai = ring55[i]; const auto& bi = ring55[j];
          out.pushRoofTri(a.x, eaveH, a.z, bi.x, peakH, bi.z, b.x, eaveH, b.z, cx, cz, styleId);
          out.pushRoofTri(a.x, eaveH, a.z, ai.x, peakH, ai.z, bi.x, peakH, bi.z, cx, cz, styleId);
        }
        for (size_t t = 0; t < roofTris.size(); t += 3) {
          const auto& a = ring55[roofTris[t]];
          const auto& b = ring55[roofTris[t + 1]];
          const auto& c = ring55[roofTris[t + 2]];
          out.pushTri(a.x, peakH, a.z, c.x, peakH, c.z, b.x, peakH, b.z, 0, 1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
        }
      } else if (roofShape == 7 && oriented.size() == 4) {
        // 팔작지붕(half-hipped / irimoya): 하부 4면 모임 스커트 + 상부 박공 삼각면
        double e01 = std::hypot(oriented[1].x - oriented[0].x, oriented[1].z - oriented[0].z)
                   + std::hypot(oriented[3].x - oriented[2].x, oriented[3].z - oriented[2].z);
        double e12 = std::hypot(oriented[2].x - oriented[1].x, oriented[2].z - oriented[1].z)
                   + std::hypot(oriented[0].x - oriented[3].x, oriented[0].z - oriented[3].z);
        int shift = e12 < e01 ? 1 : 0;
        if (roofAcross) shift = 1 - shift;
        const auto* baseRing = &oriented;
        double baseY = eaveH;
        if (eaveOut > 0.0) {
          bld_detail::makeEaveRing(oriented, cx, cz, eaveOut, eaveRing);
          baseRing = &eaveRing;
          baseY = eaveTipH;
          for (int k = 0; k < 4; k++) {
            int kn = (k + 1) % 4;
            emitSoffitEdge(oriented[k], oriented[kn], eaveRing[k], eaveRing[kn], eaveTipH);
          }
        }
        const auto& p0 = (*baseRing)[shift % 4];
        const auto& p1 = (*baseRing)[(shift + 1) % 4];
        const auto& p2 = (*baseRing)[(shift + 2) % 4];
        const auto& p3 = (*baseRing)[(shift + 3) % 4];
        double midH = eaveH + ridgeH * 0.56;
        double uF = 0.18, vF = 0.24;
        bld_detail::Pt2 q0{ p0.x + (p3.x - p0.x) * uF + (p1.x - p0.x) * vF, p0.z + (p3.z - p0.z) * uF + (p1.z - p0.z) * vF };
        bld_detail::Pt2 q1{ p1.x + (p2.x - p1.x) * uF + (p0.x - p1.x) * vF, p1.z + (p2.z - p1.z) * uF + (p0.z - p1.z) * vF };
        bld_detail::Pt2 q2{ p2.x + (p1.x - p2.x) * uF + (p3.x - p2.x) * vF, p2.z + (p1.z - p2.z) * uF + (p3.z - p2.z) * vF };
        bld_detail::Pt2 q3{ p3.x + (p0.x - p3.x) * uF + (p2.x - p3.x) * vF, p3.z + (p0.z - p3.z) * uF + (p2.z - p3.z) * vF };
        bld_detail::Pt2 r0{ (q0.x + q1.x) * 0.5, (q0.z + q1.z) * 0.5 };
        bld_detail::Pt2 r1{ (q2.x + q3.x) * 0.5, (q2.z + q3.z) * 0.5 };
        out.pushRoofTri(p0.x, baseY, p0.z, q1.x, midH, q1.z, p1.x, baseY, p1.z, cx, cz, styleId);
        out.pushRoofTri(p0.x, baseY, p0.z, q0.x, midH, q0.z, q1.x, midH, q1.z, cx, cz, styleId);
        out.pushRoofTri(p2.x, baseY, p2.z, q3.x, midH, q3.z, p3.x, baseY, p3.z, cx, cz, styleId);
        out.pushRoofTri(p2.x, baseY, p2.z, q2.x, midH, q2.z, q3.x, midH, q3.z, cx, cz, styleId);
        out.pushRoofTri(p1.x, baseY, p1.z, q2.x, midH, q2.z, p2.x, baseY, p2.z, cx, cz, styleId);
        out.pushRoofTri(p1.x, baseY, p1.z, q1.x, midH, q1.z, q2.x, midH, q2.z, cx, cz, styleId);
        out.pushRoofTri(p3.x, baseY, p3.z, q0.x, midH, q0.z, p0.x, baseY, p0.z, cx, cz, styleId);
        out.pushRoofTri(p3.x, baseY, p3.z, q3.x, midH, q3.z, q0.x, midH, q0.z, cx, cz, styleId);
        out.pushRoofTri(q1.x, midH, q1.z, r1.x, peakH, r1.z, q2.x, midH, q2.z, cx, cz, styleId);
        out.pushRoofTri(q1.x, midH, q1.z, r0.x, peakH, r0.z, r1.x, peakH, r1.z, cx, cz, styleId);
        out.pushRoofTri(q3.x, midH, q3.z, r0.x, peakH, r0.z, q0.x, midH, q0.z, cx, cz, styleId);
        out.pushRoofTri(q3.x, midH, q3.z, r1.x, peakH, r1.z, r0.x, peakH, r0.z, cx, cz, styleId);
        auto emitUpperGable = [&](const bld_detail::Pt2& ga, const bld_detail::Pt2& gb, const bld_detail::Pt2& apex) {
          double gex = gb.x - ga.x, gez = gb.z - ga.z;
          double gLen = std::hypot(gex, gez);
          if (gLen < 0.15) return;
          double gnx = gez / gLen, gnz = -gex / gLen;
          out.pushTri(ga.x, midH, ga.z, apex.x, peakH, apex.z, gb.x, midH, gb.z, gnx, 0, gnz, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
        };
        emitUpperGable(q0, q1, r0);
        emitUpperGable(q2, q3, r1);
      } else if (roofShape == 8 && oriented.size() == 4) {
        // 톱니지붕(sawtooth): 공장·물류 창고용 비대칭 연속 경사
        double e01 = std::hypot(oriented[1].x - oriented[0].x, oriented[1].z - oriented[0].z)
                   + std::hypot(oriented[3].x - oriented[2].x, oriented[3].z - oriented[2].z);
        double e12 = std::hypot(oriented[2].x - oriented[1].x, oriented[2].z - oriented[1].z)
                   + std::hypot(oriented[0].x - oriented[3].x, oriented[0].z - oriented[3].z);
        int shift = e12 < e01 ? 1 : 0;
        if (roofAcross) shift = 1 - shift;
        const auto& p0 = oriented[shift % 4];
        const auto& p1 = oriented[(shift + 1) % 4];
        const auto& p2 = oriented[(shift + 2) % 4];
        const auto& p3 = oriented[(shift + 3) % 4];
        int nTeeth = std::max(2, std::min(4, (int)std::round(obb.lenU / 9.0)));
        double nxA = p0.z - p3.z, nzA = -(p0.x - p3.x);
        double lA = std::hypot(nxA, nzA); if (lA > 1e-4) { nxA /= lA; nzA /= lA; }
        double nxB = p2.z - p1.z, nzB = -(p2.x - p1.x);
        double lB = std::hypot(nxB, nzB); if (lB > 1e-4) { nxB /= lB; nzB /= lB; }
        for (int k = 0; k < nTeeth; k++) {
          double t0 = (double)k / (double)nTeeth;
          double t1 = (double)(k + 1) / (double)nTeeth;
          double tP = t0 + (t1 - t0) * 0.25;
          bld_detail::Pt2 a0{ p0.x + (p3.x - p0.x) * t0, p0.z + (p3.z - p0.z) * t0 };
          bld_detail::Pt2 b0{ p1.x + (p2.x - p1.x) * t0, p1.z + (p2.z - p1.z) * t0 };
          bld_detail::Pt2 aP{ p0.x + (p3.x - p0.x) * tP, p0.z + (p3.z - p0.z) * tP };
          bld_detail::Pt2 bP{ p1.x + (p2.x - p1.x) * tP, p1.z + (p2.z - p1.z) * tP };
          bld_detail::Pt2 a1{ p0.x + (p3.x - p0.x) * t1, p0.z + (p3.z - p0.z) * t1 };
          bld_detail::Pt2 b1{ p1.x + (p2.x - p1.x) * t1, p1.z + (p2.z - p1.z) * t1 };
          out.pushRoofTri(a0.x, eaveH, a0.z, b0.x, eaveH, b0.z, bP.x, peakH, bP.z, cx, cz, styleId);
          out.pushRoofTri(a0.x, eaveH, a0.z, bP.x, peakH, bP.z, aP.x, peakH, aP.z, cx, cz, styleId);
          out.pushRoofTri(aP.x, peakH, aP.z, bP.x, peakH, bP.z, b1.x, eaveH, b1.z, cx, cz, styleId);
          out.pushRoofTri(aP.x, peakH, aP.z, b1.x, eaveH, b1.z, a1.x, eaveH, a1.z, cx, cz, styleId);
          out.pushTri(a1.x, eaveH, a1.z, aP.x, peakH, aP.z, a0.x, eaveH, a0.z, nxA, 0, nzA, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
          out.pushTri(b0.x, eaveH, b0.z, bP.x, peakH, bP.z, b1.x, eaveH, b1.z, nxB, 0, nzB, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
        }
      } else if (roofShape == 2 || roofShape == 3) {
        const auto* roofPts = &oriented;
        double baseY = eaveH;
        if (eaveOut > 0.0) {
          bld_detail::makeEaveRing(oriented, cx, cz, eaveOut, eaveRing);
          roofPts = &eaveRing;
          baseY = eaveTipH;
          for (size_t i = 0; i < oriented.size(); i++) {
            size_t j = (i + 1) % oriented.size();
            emitSoffitEdge(oriented[i], oriented[j], eaveRing[i], eaveRing[j], eaveTipH);
          }
        }
        bool useRidge = false;
        bld_detail::Pt2 r0{ cx, cz }, r1{ cx, cz };
        if (roofShape == 2 && obb.lenU > obb.lenV * 1.12) {
          double inset = std::min(obb.lenU * 0.48, obb.lenV * 0.45);
          double ridgeHalf = std::max(0.0, obb.lenU * 0.5 - inset);
          if (ridgeHalf >= 0.35) {
            r0 = { obb.ox - obb.ax * ridgeHalf, obb.oz - obb.az * ridgeHalf };
            r1 = { obb.ox + obb.ax * ridgeHalf, obb.oz + obb.az * ridgeHalf };
            if (bld_detail::isStarShapedCCW(oriented, r0.x, r0.z) && bld_detail::isStarShapedCCW(oriented, r1.x, r1.z)) {
              useRidge = true;
            } else {
              ridgeHalf *= 0.5;
              if (ridgeHalf >= 0.35) {
                r0 = { obb.ox - obb.ax * ridgeHalf, obb.oz - obb.az * ridgeHalf };
                r1 = { obb.ox + obb.ax * ridgeHalf, obb.oz + obb.az * ridgeHalf };
                useRidge = bld_detail::isStarShapedCCW(oriented, r0.x, r0.z) && bld_detail::isStarShapedCCW(oriented, r1.x, r1.z);
              }
            }
          }
        }
        if (useRidge) {
          size_t n = roofPts->size();
          for (size_t i = 0; i < n; i++) {
            const auto& a = (*roofPts)[i];
            const auto& b = (*roofPts)[(i + 1) % n];
            double ua = (a.x - obb.ox) * obb.ax + (a.z - obb.oz) * obb.az;
            double ub = (b.x - obb.ox) * obb.ax + (b.z - obb.oz) * obb.az;
            int sa = ua >= 0.0 ? 1 : 0;
            int sb = ub >= 0.0 ? 1 : 0;
            if (sa == sb) {
              const auto& r = sa == 1 ? r1 : r0;
              out.pushRoofTri(a.x, baseY, a.z, r.x, peakH, r.z, b.x, baseY, b.z, cx, cz, styleId);
            } else {
              const auto& ra = sa == 1 ? r1 : r0;
              const auto& rb = sb == 1 ? r1 : r0;
              out.pushRoofTri(a.x, baseY, a.z, ra.x, peakH, ra.z, b.x, baseY, b.z, cx, cz, styleId);
              out.pushRoofTri(b.x, baseY, b.z, ra.x, peakH, ra.z, rb.x, peakH, rb.z, cx, cz, styleId);
            }
          }
        } else {
          for (size_t i = 0; i < roofPts->size(); i++) {
            const auto& a = (*roofPts)[i];
            const auto& b = (*roofPts)[(i + 1) % roofPts->size()];
            out.pushRoofTri(a.x, baseY, a.z, cx, peakH, cz, b.x, baseY, b.z, cx, cz, styleId);
          }
        }
      } else {
        for (size_t t = 0; t < roofTris.size(); t += 3) {
          const auto& a = oriented[roofTris[t]];
          const auto& b = oriented[roofTris[t + 1]];
          const auto& c = oriented[roofTris[t + 2]];
          out.pushTri(a.x, eaveH, a.z, c.x, eaveH, c.z, b.x, eaveH, b.z, 0, 1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
        }
        // 근·중거리 평지붕 건물에 옥상 난간(파라펫) + 옥탑 기계실/실외기 박스를 절차적으로 추가
        bool nearRoof = distSq <= 480.0 * 480.0 && topH >= 8.5 && areaM2 >= 75.0 && minH <= 0.2;
        bool midRoof = !nearRoof && distSq <= 900.0 * 900.0 && topH >= 12.0 && areaM2 >= 140.0 && minH <= 0.2;
        if (nearRoof || midRoof) {
          double paraH = styleId == 3 ? 0.72 : (topH >= 30.0 ? 1.35 : 1.05);
          double paraTop = eaveH + paraH;
          bool flatStar = bld_detail::isStarShapedCCW(oriented, cx, cz);
          std::vector<bld_detail::Pt2> pIn;
          if (nearRoof && flatStar) {
            pIn.resize(oriented.size());
            for (size_t i = 0; i < oriented.size(); i++) {
              double d = std::hypot(cx - oriented[i].x, cz - oriented[i].z);
              double f = d > 1e-3 ? std::min(0.16, 0.38 / d) : 0.0;
              pIn[i] = { oriented[i].x + (cx - oriented[i].x) * f, oriented[i].z + (cz - oriented[i].z) * f };
            }
          }
          for (size_t i = 0; i < oriented.size(); i++) {
            size_t j = (i + 1) % oriented.size();
            const auto& a = oriented[i];
            const auto& b = oriented[j];
            double ex = b.x - a.x, ez = b.z - a.z;
            double eLen = std::hypot(ex, ez);
            if (eLen < 0.3) continue;
            double nx = ez / eLen, nz = -ex / eLen;
            double pw = -std::max(1.0, std::round(eLen * 10.0));
            double ph = -std::max(1.0, std::round(paraH * 10.0));
            out.pushTri(a.x, eaveH, a.z, a.x, paraTop, a.z, b.x, paraTop, b.z, nx, 0, nz, cx, cz, 0, 0, 0, paraH, eLen, paraH, pw, ph, styleId);
            out.pushTri(a.x, eaveH, a.z, b.x, paraTop, b.z, b.x, eaveH, b.z, nx, 0, nz, cx, cz, 0, 0, eLen, paraH, eLen, 0, pw, ph, styleId);
            if (nearRoof && flatStar) {
              const auto& ai = pIn[i];
              const auto& bi = pIn[j];
              double capThick = std::max(0.25, std::hypot(ai.x - a.x, ai.z - a.z));
              double capD = -std::max(1.0, std::round(capThick * 10.0));
              out.pushTri(a.x, paraTop, a.z, bi.x, paraTop, bi.z, b.x, paraTop, b.z, 0, 1, 0, cx, cz, 0, 0, eLen, capThick, eLen, 0, pw, capD, styleId);
              out.pushTri(a.x, paraTop, a.z, ai.x, paraTop, ai.z, bi.x, paraTop, bi.z, 0, 1, 0, cx, cz, 0, 0, 0, capThick, eLen, capThick, pw, capD, styleId);
              double inLen = std::max(0.3, std::hypot(bi.x - ai.x, bi.z - ai.z));
              double inW = -std::max(1.0, std::round(inLen * 10.0));
              out.pushTri(bi.x, eaveH, bi.z, bi.x, paraTop, bi.z, ai.x, paraTop, ai.z, -nx, 0, -nz, cx, cz, 0, 0, 0, paraH, inLen, paraH, inW, ph, styleId);
              out.pushTri(bi.x, eaveH, bi.z, ai.x, paraTop, ai.z, ai.x, eaveH, ai.z, -nx, 0, -nz, cx, cz, 0, 0, inLen, paraH, inLen, 0, inW, ph, styleId);
            }
          }
          if (flatStar && areaM2 >= 110.0 && span >= 8.5) {
            double ax = 1.0, az = 0.0, bestL = 0.0;
            for (size_t i = 0; i < oriented.size(); i++) {
              const auto& a = oriented[i];
              const auto& b = oriented[(i + 1) % oriented.size()];
              double l = std::hypot(b.x - a.x, b.z - a.z);
              if (l > bestL) { bestL = l; ax = (b.x - a.x) / l; az = (b.z - a.z) / l; }
            }
            double rx = -az, rz = ax;
            auto emitRoofBox = [&](double bx, double bz, double y0, double y1, double hx, double hz) {
              bld_detail::Pt2 pts[4] = {
                { bx - ax * hx - rx * hz, bz - az * hx - rz * hz },
                { bx + ax * hx - rx * hz, bz + az * hx - rz * hz },
                { bx + ax * hx + rx * hz, bz + az * hx + rz * hz },
                { bx - ax * hx + rx * hz, bz - az * hx + rz * hz },
              };
              double bh = std::max(0.2, y1 - y0);
              double bhDm = -std::max(1.0, std::round(bh * 10.0));
              for (int k = 0; k < 4; k++) {
                const auto& pa = pts[k];
                const auto& pb = pts[(k + 1) % 4];
                double l = std::hypot(pb.x - pa.x, pb.z - pa.z);
                if (l < 0.1) continue;
                double nx = (pb.z - pa.z) / l, nz = -(pb.x - pa.x) / l;
                double bwDm = -std::max(1.0, std::round(l * 10.0));
                out.pushTri(pa.x, y0, pa.z, pa.x, y1, pa.z, pb.x, y1, pb.z, nx, 0, nz, cx, cz, 0, 0, 0, bh, l, bh, bwDm, bhDm, styleId);
                out.pushTri(pa.x, y0, pa.z, pb.x, y1, pb.z, pb.x, y0, pb.z, nx, 0, nz, cx, cz, 0, 0, l, bh, l, 0, bwDm, bhDm, styleId);
              }
              double topW = 2.0 * hx, topD = 2.0 * hz;
              double topWDm = -std::max(1.0, std::round(topW * 10.0));
              double topDDm = -std::max(1.0, std::round(topD * 10.0));
              out.pushTri(pts[0].x, y1, pts[0].z, pts[2].x, y1, pts[2].z, pts[1].x, y1, pts[1].z, 0, 1, 0, cx, cz, 0, 0, topW, topD, topW, 0, topWDm, topDDm, styleId);
              out.pushTri(pts[0].x, y1, pts[0].z, pts[3].x, y1, pts[3].z, pts[2].x, y1, pts[2].z, 0, 1, 0, cx, cz, 0, 0, 0, topD, topW, topD, topWDm, topDDm, styleId);
            };
            double rh = bld_detail::jsMod1Abs(std::sin(seedX * 0.419 + seedZ * 0.317) * 43758.5453);
            double hx = std::min(span * 0.20, 5.2);
            double hz = std::min(span * 0.16, 4.0);
            if (rh < 0.88) {
              double ph = topH >= 28.0 ? (3.5 + rh * 2.4) : (2.4 + rh * 1.2);
              emitRoofBox(cx, cz, eaveH, eaveH + ph, hx, hz);
            }
            if (nearRoof && areaM2 >= 220.0 && span >= 12.5) {
              double hx2 = std::min(2.2, span * 0.08);
              double hz2 = std::min(1.5, span * 0.06);
              double shift = hx + hx2 + 1.0;
              if (shift + hx2 < span * 0.42) {
                double sgn = rh < 0.5 ? 1.0 : -1.0;
                emitRoofBox(cx + ax * shift * sgn, cz + az * shift * sgn, eaveH, eaveH + 1.4 + rh * 0.6, hx2, hz2);
              }
            }
          }
        }
      }

      // 외벽 쿼드
      double wallPerimM = 0.0;
      for (size_t i = 0; i < ring.size(); i++) {
        const auto& a = ring[i];
        const auto& b = ring[(i + 1) % ring.size()];
        double eLen = std::hypot(b.x - a.x, b.z - a.z);
        if (eLen >= 0.2) wallPerimM += eLen;
      }
      double winBaseH = minH > 0.2 ? minH : 0.0;
      double winCols = std::floor(wallPerimM / bld_detail::WINDOW_CELL_M);
      double winRows = std::floor(std::max(0.0, eaveH - winBaseH - 0.15) / bld_detail::WINDOW_CELL_M);
      double vBot = baseH - winBaseH;
      double vEave = eaveH - winBaseH;
      double uAcc = 0.0;

      for (size_t i = 0; i < ring.size(); i++) {
        const auto& a = ring[i];
        const auto& b = ring[(i + 1) % ring.size()];
        double ex = b.x - a.x, ez = b.z - a.z;
        double eLen = std::hypot(ex, ez);
        if (eLen < 0.2) continue;
        double nx = ez / eLen, nz = -ex / eLen;
        double u0 = uAcc, u1 = uAcc + eLen;
        uAcc = u1;
        if (hasMultiGable) {
          double va = (a.x - obb.ox) * obb.rx + (a.z - obb.oz) * obb.rz;
          double vb = (b.x - obb.ox) * obb.rx + (b.z - obb.oz) * obb.rz;
          double hA = multiGableAt(a.x, a.z);
          double hB = multiGableAt(b.x, b.z);
          if ((va < -1e-4 && vb > 1e-4) || (va > 1e-4 && vb < -1e-4)) {
            double t = va / (va - vb);
            double mx = a.x + ex * t, mz = a.z + ez * t;
            double um = u0 + eLen * t;
            double vTopA = hA - winBaseH, vTopM = peakH - winBaseH, vTopB = hB - winBaseH;
            out.pushTri(a.x, baseH, a.z, a.x, hA, a.z, mx, peakH, mz, nx, 0, nz, cx, cz, u0, vBot, u0, vTopA, um, vTopM, winCols, winRows, styleId);
            out.pushTri(a.x, baseH, a.z, mx, peakH, mz, mx, baseH, mz, nx, 0, nz, cx, cz, u0, vBot, um, vTopM, um, vBot, winCols, winRows, styleId);
            out.pushTri(mx, baseH, mz, mx, peakH, mz, b.x, hB, b.z, nx, 0, nz, cx, cz, um, vBot, um, vTopM, u1, vTopB, winCols, winRows, styleId);
            out.pushTri(mx, baseH, mz, b.x, hB, b.z, b.x, baseH, b.z, nx, 0, nz, cx, cz, um, vBot, u1, vTopB, u1, vBot, winCols, winRows, styleId);
          } else {
            double vTopA = hA - winBaseH, vTopB = hB - winBaseH;
            out.pushTri(a.x, baseH, a.z, a.x, hA, a.z, b.x, hB, b.z, nx, 0, nz, cx, cz, u0, vBot, u0, vTopA, u1, vTopB, winCols, winRows, styleId);
            out.pushTri(a.x, baseH, a.z, b.x, hB, b.z, b.x, baseH, b.z, nx, 0, nz, cx, cz, u0, vBot, u1, vTopB, u1, vBot, winCols, winRows, styleId);
          }
        } else {
          double hA = hasSkillion ? skillionAt(a.x, a.z) : eaveH;
          double hB = hasSkillion ? skillionAt(b.x, b.z) : eaveH;
          double vTopA = hA - winBaseH, vTopB = hB - winBaseH;
          out.pushTri(a.x, baseH, a.z, a.x, hA, a.z, b.x, hB, b.z, nx, 0, nz, cx, cz, u0, vBot, u0, vTopA, u1, vTopB, winCols, winRows, styleId);
          out.pushTri(a.x, baseH, a.z, b.x, hB, b.z, b.x, baseH, b.z, nx, 0, nz, cx, cz, u0, vBot, u1, vTopB, u1, vBot, winCols, winRows, styleId);
        }
      }

      // 박공 양 끝 벽면 삼각형 마감 (4각형 박공만; 다각형 박공은 외벽 루프에서 자동 마감)
      if (roofShape == 1 && oriented.size() == 4) {
        double e01 = std::hypot(oriented[1].x - oriented[0].x, oriented[1].z - oriented[0].z)
                   + std::hypot(oriented[3].x - oriented[2].x, oriented[3].z - oriented[2].z);
        double e12 = std::hypot(oriented[2].x - oriented[1].x, oriented[2].z - oriented[1].z)
                   + std::hypot(oriented[0].x - oriented[3].x, oriented[0].z - oriented[3].z);
        int shift = e12 < e01 ? 1 : 0;
        if (roofAcross) shift = 1 - shift;
        const auto& p0 = oriented[shift % 4];
        const auto& p1 = oriented[(shift + 1) % 4];
        const auto& p2 = oriented[(shift + 2) % 4];
        const auto& p3 = oriented[(shift + 3) % 4];
        auto emitCap = [&](const bld_detail::Pt2& ga, const bld_detail::Pt2& gb) {
          double gex = gb.x - ga.x, gez = gb.z - ga.z;
          double gLen = std::hypot(gex, gez);
          if (gLen < 0.2) return;
          double gnx = gez / gLen, gnz = -gex / gLen;
          double mx = (ga.x + gb.x) * 0.5, mz = (ga.z + gb.z) * 0.5;
          out.pushTri(ga.x, eaveH, ga.z, mx, peakH, mz, gb.x, eaveH, gb.z, gnx, 0, gnz, cx, cz, 0, vEave, gLen * 0.5, peakH - winBaseH, gLen, vEave, winCols, winRows, styleId);
        };
        emitCap(p0, p1);
        emitCap(p2, p3);
      }

      // 공중 적층/캔틸레버 building:part(minH > 0.2) 밑면 소피트 캡 마감 (법선 -Y)
      if (minH > 0.2) {
        for (size_t t = 0; t < roofTris.size(); t += 3) {
          const auto& a = oriented[roofTris[t]];
          const auto& b = oriented[roofTris[t + 1]];
          const auto& c = oriented[roofTris[t + 2]];
          out.pushTri(a.x, minH, a.z, b.x, minH, b.z, c.x, minH, c.z, 0, -1, 0, cx, cz, -1, -1, -1, -1, -1, -1, 0, 0, styleId);
        }
      }

      // PickIndex 기록
      double r2 = 0.0;
      for (const auto& p : oriented) {
        out.pRing.push_back((float)p.x);
        out.pRing.push_back((float)p.z);
        double d2 = (p.x - cx) * (p.x - cx) + (p.z - cz) * (p.z - cz);
        if (d2 > r2) r2 = d2;
      }
      out.pCx.push_back((float)cx);
      out.pCz.push_back((float)cz);
      out.pTopH.push_back((float)topH);
      out.pBotH.push_back((float)baseH);
      out.pRad.push_back((float)std::sqrt(r2));
      out.pRingLen.push_back((uint32_t)oriented.size());
      out.buildingCount++;
    }
  }, cancel);
  if (!ok || cancel.isCancelled()) return {};

  uint32_t totalBld = 0, totalVert = 0, totalRingPts = 0;
  for (const auto& c : chunks) {
    totalBld += c.buildingCount;
    totalVert += (uint32_t)(c.pos.size() / 3);
    totalRingPts += (uint32_t)(c.pRing.size() / 2);
  }

  size_t totalBytes = 16
      + (size_t)totalVert * (3 + 3 + 2 + 4 + 1) * sizeof(float)
      + (size_t)totalBld * 5 * sizeof(float)
      + (size_t)(totalBld + 1) * sizeof(uint32_t)
      + (size_t)totalRingPts * 2 * sizeof(float);

  std::vector<uint8_t> packed(totalBytes);
  uint32_t hdr[4] = { totalBld, totalVert, totalRingPts, 0 };
  std::memcpy(packed.data(), hdr, 16);
  uint8_t* dst = packed.data() + 16;

  auto copyFloatField = [&](auto getter) {
    for (const auto& c : chunks) {
      const auto& v = getter(c);
      if (!v.empty()) {
        size_t nb = v.size() * sizeof(float);
        std::memcpy(dst, v.data(), nb);
        dst += nb;
      }
    }
  };
  copyFloatField([](const bld_detail::ChunkBuffers& c) -> const std::vector<float>& { return c.pos; });
  copyFloatField([](const bld_detail::ChunkBuffers& c) -> const std::vector<float>& { return c.norm; });
  copyFloatField([](const bld_detail::ChunkBuffers& c) -> const std::vector<float>& { return c.gnd; });
  copyFloatField([](const bld_detail::ChunkBuffers& c) -> const std::vector<float>& { return c.win; });
  copyFloatField([](const bld_detail::ChunkBuffers& c) -> const std::vector<float>& { return c.style; });
  copyFloatField([](const bld_detail::ChunkBuffers& c) -> const std::vector<float>& { return c.pCx; });
  copyFloatField([](const bld_detail::ChunkBuffers& c) -> const std::vector<float>& { return c.pCz; });
  copyFloatField([](const bld_detail::ChunkBuffers& c) -> const std::vector<float>& { return c.pTopH; });
  copyFloatField([](const bld_detail::ChunkBuffers& c) -> const std::vector<float>& { return c.pBotH; });
  copyFloatField([](const bld_detail::ChunkBuffers& c) -> const std::vector<float>& { return c.pRad; });

  // ringStart 누적합
  uint32_t* rsDst = reinterpret_cast<uint32_t*>(dst);
  uint32_t acc = 0;
  *rsDst++ = 0;
  for (const auto& c : chunks) {
    for (uint32_t len : c.pRingLen) {
      acc += len;
      *rsDst++ = acc;
    }
  }
  dst += (size_t)(totalBld + 1) * sizeof(uint32_t);
  copyFloatField([](const bld_detail::ChunkBuffers& c) -> const std::vector<float>& { return c.pRing; });

  return packed;
}

// ──────────────────────────────────────────────────────────────────────────
// 512x512 건물 높이장 텍스처 스캔라인 래스터화 (행 대역별 완전 병렬)
// ──────────────────────────────────────────────────────────────────────────
inline void rasterizeBuildingHeightRgba(
    int count, int size, double halfM,
    const float* topH, const uint32_t* ringStart, const float* ring,
    uint8_t* rgbaOut) {
  double scale = (double)size / (2.0 * halfM);

  // 각 건물의 행 범위(r0..r1)와 유효 높이를 1회 선계산해 스레드별 불필요한 폴리곤을 즉시 건너뜀
  struct BldSpan { int idx; int r0; int r1; float h; };
  std::vector<BldSpan> active;
  active.reserve(count);
  for (int i = 0; i < count; i++) {
    uint32_t s0 = ringStart[i], s1 = ringStart[i + 1];
    if (s1 - s0 < 3) continue;
    float h = std::max(0.0f, std::min(510.0f, topH[i]));
    if (h < 1.5f) continue;
    float minX = 1e30f, maxX = -1e30f, minZ = 1e30f, maxZ = -1e30f;
    for (uint32_t j = s0; j < s1; j++) {
      float x = ring[2 * j], z = ring[2 * j + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    if (maxX < -halfM || minX > halfM || maxZ < -halfM || minZ > halfM) continue;
    int r0 = std::max(0, std::min(size - 1, (int)std::floor((minZ + halfM) * scale)));
    int r1 = std::max(0, std::min(size - 1, (int)std::ceil((maxZ + halfM) * scale)));
    active.push_back({ i, r0, r1, h });
  }

  int nThreads = std::min(bakeCores(), std::max(1, size / 32));
  parallelFor(nThreads, [&](int tid) {
    int yStart = (int)((int64_t)tid * size / nThreads);
    int yEnd = (int)((int64_t)(tid + 1) * size / nThreads);
    int bandH = yEnd - yStart;
    if (bandH <= 0) return;

    std::vector<float> bandGrid((size_t)bandH * size, 0.0f);
    std::vector<double> xs;
    xs.reserve(16);

    for (const auto& b : active) {
      if (b.r1 < yStart || b.r0 >= yEnd) continue;
      int r0 = std::max(b.r0, yStart);
      int r1 = std::min(b.r1, yEnd - 1);
      uint32_t s0 = ringStart[b.idx], s1 = ringStart[b.idx + 1];
      for (int r = r0; r <= r1; r++) {
        double z = (r + 0.5) / scale - halfM;
        xs.clear();
        for (uint32_t j = s0, k = s1 - 1; j < s1; k = j++) {
          double xj = ring[2 * j], zj = ring[2 * j + 1];
          double xk = ring[2 * k], zk = ring[2 * k + 1];
          if ((zj <= z && zk > z) || (zk <= z && zj > z)) {
            xs.push_back(xj + ((z - zj) * (xk - xj)) / (zk - zj));
          }
        }
        if (xs.size() < 2) continue;
        std::sort(xs.begin(), xs.end());
        size_t rowOff = (size_t)(r - yStart) * size;
        for (size_t p = 0; p + 1 < xs.size(); p += 2) {
          int c0 = std::max(0, std::min(size - 1, (int)std::floor((xs[p] + halfM) * scale)));
          int c1 = std::max(0, std::min(size - 1, (int)std::ceil((xs[p + 1] + halfM) * scale)));
          for (int c = c0; c <= c1; c++) {
            if (b.h > bandGrid[rowOff + c]) bandGrid[rowOff + c] = b.h;
          }
        }
      }
    }

    for (int r = yStart; r < yEnd; r++) {
      size_t srcRow = (size_t)(r - yStart) * size;
      size_t dstRow = (size_t)r * size;
      for (int c = 0; c < size; c++) {
        float h = bandGrid[srcRow + c];
        size_t o = (dstRow + c) * 4;
        if (h > 0.0f) {
          int hf = (int)std::floor(h);
          rgbaOut[o] = (uint8_t)std::min(255, hf);
          rgbaOut[o + 1] = (uint8_t)std::min(255, std::max(0, hf - 255));
          rgbaOut[o + 2] = (uint8_t)std::min(255, (int)std::floor((h - hf) * 255.0f + 0.5f));
          rgbaOut[o + 3] = 255;
        } else {
          rgbaOut[o] = 0;
          rgbaOut[o + 1] = 0;
          rgbaOut[o + 2] = 0;
          rgbaOut[o + 3] = 255;
        }
      }
    }
  });
}

}  // namespace bake
