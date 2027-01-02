#pragma once
/** footprint_ring.h — 건물 발자국을 넓히고 물 지도와 견주는 공통 셈. JS 쪽은 waterPontoons.ts · buildingAprons.ts(한쪽을 고치면 다른 쪽도). */
#include <cmath>
#include <cstdint>
#include <utility>
#include <vector>
#include "building_bake.h"
#include "deck_ribbon_bake.h"

namespace bake {
namespace fring {

using bld_detail::Pt2;
using Ring = std::vector<Pt2>;
static inline double dist(const Pt2& a, const Pt2& b) { return deck::hyp(a.x - b.x, a.z - b.z); }

/** 물 지도 두 장(촘촘한 것 먼저, 범위 밖이면 넓은 것). size 0 = 없음 */
struct Water {
  struct Map { const uint8_t* d = nullptr; int size = 0; double halfM = 0; } hi, wide;
  bool any() const { return hi.d || wide.d; }
  bool at(double x, double z) const {
    for (const Map* m : {&hi, &wide}) {
      if (!m->d || !(std::fabs(x) < m->halfM && std::fabs(z) < m->halfM)) continue;
      const int c = (int)std::floor(((x + m->halfM) / (2 * m->halfM)) * m->size), r = (int)std::floor(((z + m->halfM) / (2 * m->halfM)) * m->size);
      if (c >= 0 && c < m->size && r >= 0 && r < m->size) return m->d[(size_t)r * m->size + c] > 60;
    }
    return false;
  }
};

/** 짧은 변을 정리 */
static inline Ring dropShort(const Ring& p, double minM) {
  Ring out;
  for (const Pt2& q : p) if (out.empty() || dist(q, out.back()) >= minM) out.push_back(q);
  if (out.size() >= 3 && dist(out.back(), out[0]) < minM) out.pop_back();
  return out;
}

/** 반시계 다각형을 각지게 넓힘. 뾰족한 모서리는 miter 배까지 */
static inline Ring offset(const Ring& p, double m, double miter, double minCos) {
  const size_t n = p.size();
  Ring nrm(n, Pt2{0, 0}), out(n);
  for (size_t i = 0; i < n; i++) {
    const Pt2 &a = p[i], &b = p[(i + 1) % n];
    const double ex = b.x - a.x, ez = b.z - a.z, l = deck::hyp(ex, ez);
    if (l > 1e-5) nrm[i] = {ez / l, -ex / l};
  }
  for (size_t i = 0; i < n; i++) {
    const Pt2 &a = nrm[(i + n - 1) % n], &b = nrm[i];
    const double bx = a.x + b.x, bz = a.z + b.z, l = deck::hyp(bx, bz);
    if (l < 1e-4) { out[i] = {p[i].x + b.x * m, p[i].z + b.z * m}; continue; }
    const double ux = bx / l, uz = bz / l, d = std::min(m * miter, m / std::max(minCos, ux * b.x + uz * b.z));
    out[i] = {p[i].x + ux * d, p[i].z + uz * d};
  }
  return out;
}

/** 넓힌 모양이 꼬였을 때 쓰는 바깥 네모 */
static inline Ring padBox(const Ring& p, double m) {
  double x0 = INFINITY, x1 = -INFINITY, z0 = INFINITY, z1 = -INFINITY;
  for (const Pt2& q : p) { x0 = std::min(x0, q.x); x1 = std::max(x1, q.x); z0 = std::min(z0, q.z); z1 = std::max(z1, q.z); }
  x0 -= m; x1 += m; z0 -= m; z1 += m;
  return {{x0, z0}, {x1, z0}, {x1, z1}, {x0, z1}};
}

}  // namespace fring
}  // namespace bake
