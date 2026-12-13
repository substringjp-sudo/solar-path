// city_raster_bake.h — 위성 브릿지 도시 높이 격자 채우기(2026-12-13).
// JS `fillCityShapes`(src/utils/buildings/cityHeightRaster.ts)와 같은 식 — 결과는 바이트 단위로 같아야 한다(tools/precompute/verify-city-raster.js).
// polys: [고리 수, 값, (점 수, x, y, …) × 고리 수] 반복, roads: [점 수, 반폭, x, y, …] 반복(모두 float32, 격자 화소 좌표).
// out: px*px*4 RGBA(R=높이/2 m, G=도로 255, A=255). JS 스레드 밖에서 돌려 폰에서 도시 격자 때문에 화면이 멈추지 않게 한다.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

namespace bake {

inline void fillCityShapesCpp(int px, const float* polys, size_t nPolys, const float* roads, size_t nRoads, uint8_t* out) {
  for (size_t i = 3; i < (size_t)px * px * 4; i += 4) out[i] = 255;
  size_t i = 0;
  std::vector<size_t> ringStart, ringLen;
  std::vector<std::vector<double>> rows;
  while (i < nPolys) {
    const int nRings = (int)polys[i++];
    const double val = polys[i++];
    ringStart.clear(); ringLen.clear();
    double ymin = INFINITY, ymax = -INFINITY, xmin = INFINITY, xmax = -INFINITY;
    for (int r = 0; r < nRings; r++) {
      const size_t n = (size_t)polys[i++];
      ringStart.push_back(i); ringLen.push_back(n);
      for (size_t k = 0; k < n; k++) {
        const double x = polys[i + k * 2], y = polys[i + k * 2 + 1];
        if (y < ymin) ymin = y; if (y > ymax) ymax = y; if (x < xmin) xmin = x; if (x > xmax) xmax = x;
      }
      i += n * 2;
    }
    if (ymax < 0 || ymin > px || xmax < 0 || xmin > px) continue;
    const int y0 = (int)std::max(0.0, std::ceil(ymin - 0.5)), y1 = (int)std::min((double)(px - 1), std::floor(ymax - 0.5));
    if (y1 < y0) continue;
    rows.assign((size_t)(y1 - y0 + 1), std::vector<double>());
    for (int r = 0; r < nRings; r++) {
      const size_t st = ringStart[r], n = ringLen[r];
      for (size_t k = 0; k < n; k++) {
        const double ax = polys[st + k * 2], ay = polys[st + k * 2 + 1];
        const size_t k2 = (k + 1) % n;
        const double bx = polys[st + k2 * 2], by = polys[st + k2 * 2 + 1];
        if (ay == by) continue;
        const double lox = ay < by ? ax : bx, loy = ay < by ? ay : by, hix = ay < by ? bx : ax, hiy = ay < by ? by : ay;
        const int ys = (int)std::max((double)y0, std::ceil(loy - 0.5)), ye = (int)std::min((double)y1, std::ceil(hiy - 0.5) - 1);
        const double sl = (hix - lox) / (hiy - loy);
        for (int y = ys; y <= ye; y++) rows[(size_t)(y - y0)].push_back(lox + (y + 0.5 - loy) * sl);
      }
    }
    for (int y = y0; y <= y1; y++) {
      auto& xs = rows[(size_t)(y - y0)];
      if (xs.empty()) continue;
      std::sort(xs.begin(), xs.end());
      for (size_t k = 0; k + 1 < xs.size(); k += 2) {
        const int xa = (int)std::max(0.0, std::ceil(xs[k] - 0.5)), xb = (int)std::min((double)(px - 1), std::floor(xs[k + 1] - 0.5));
        for (int x = xa; x <= xb; x++) {
          uint8_t& o = out[((size_t)y * px + x) * 4];
          if (o < val) o = (uint8_t)val;
        }
      }
    }
  }
  size_t j = 0;
  while (j < nRoads) {
    const size_t n = (size_t)roads[j++];
    const double half = roads[j++];
    for (size_t k = 1; k < n; k++) {
      const double ax = roads[j + (k - 1) * 2], ay = roads[j + (k - 1) * 2 + 1], bx = roads[j + k * 2], by = roads[j + k * 2 + 1];
      const int xa = (int)std::max(0.0, std::floor(std::min(ax, bx) - half)), xb = (int)std::min((double)(px - 1), std::ceil(std::max(ax, bx) + half));
      const int ya = (int)std::max(0.0, std::floor(std::min(ay, by) - half)), yb = (int)std::min((double)(px - 1), std::ceil(std::max(ay, by) + half));
      const double dx = bx - ax, dy = by - ay;
      double l2 = dx * dx + dy * dy; if (l2 == 0) l2 = 1e-6;
      for (int y = ya; y <= yb; y++) {
        for (int x = xa; x <= xb; x++) {
          const double t = std::max(0.0, std::min(1.0, ((x + 0.5 - ax) * dx + (y + 0.5 - ay) * dy) / l2));
          const double ex = ax + dx * t - (x + 0.5), ey = ay + dy * t - (y + 0.5);
          if (ex * ex + ey * ey <= half * half) out[((size_t)y * px + x) * 4 + 1] = 255;
        }
      }
    }
    j += n * 2;
  }
}

}  // namespace bake
