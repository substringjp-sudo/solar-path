#pragma once
/**
 * water_pontoon_bake.h — 통째로 물 위인 건물을 받치는 콘크리트 판. src/utils/buildings/waterPontoons.ts `buildWaterPontoonMesh` 와 1:1(정점 순서까지).
 * 한쪽을 고치면 다른 쪽도 고치고 `node tools/audit/verify-pontoon.js` 를 돌립니다.
 *
 * 입력(waterPontoonsNative.ts): f64 10칸 [1 = 실수 · 2 = 정수 정점, 건물 수, 고리 실수 수, 넓은 물 지도 크기, 반폭 m, 촘촘한 것 크기, 반폭 m, 건물 → 지도 기준점 차이 동, 남, 0],
 *   f32 중심 동 · 남 · 바닥 높이 · 반지름(건물마다, 열로), u32 고리 시작(건물 수 + 1), f32 고리, 물 지도 바이트(저마다 4 로 맞춤)
 * 출력: deck_mesh_bake.h 와 같은 꼴(DKM1 · DKM2). 깨진 입력이면 빈 배열
 */
#include <cstring>
#include "deck_mesh_bake.h"
#include "footprint_ring.h"

namespace bake {
namespace pontoon {

using fring::Pt2;
using fring::Ring;
static constexpr double TOP = 0.82, CURB = 0.98, CURB_W = 0.65, BOT = 0.24, HULL = -6.5, HULL_INSET = 0.28, SHORE_STEP_M = 3, EDGE_M = 18, FACE_M = 26, DECK_CODE = -5, HULL_CODE = -6;

/** 둘레가 통째로 물 위인가(여유 5 %) */
static inline bool afloat(const Ring& p, const fring::Water& w, double dx, double dz) {
  double wet = 0, total = 0;
  for (size_t j = 0; j < p.size(); j++) {
    const Pt2 &a = p[j], &b = p[(j + 1) % p.size()];
    const double ex = b.x - a.x, ez = b.z - a.z, n = std::max(1.0, std::ceil(deck::hyp(ex, ez) / SHORE_STEP_M));
    for (double i = 0; i < n; i++) if (w.at(a.x + (ex * i) / n - dx, a.z + (ez * i) / n - dz)) wet++;
    total += n;
    if (total - wet > 3 && total > 2 * wet) return false;
  }
  return total > 0 && wet >= 0.95 * total;
}

template <class F> static void split(Pt2 a, Pt2 b, Pt2 c, const F& emit) {
  const double ab = fring::dist(a, b), bc = fring::dist(b, c), ca = fring::dist(c, a), m = std::max({ab, bc, ca});
  if (!(m > FACE_M)) { emit(a, b, c); return; }
  if (ab < m && bc == m) { split(b, c, a, emit); return; }
  if (ab < m) { split(c, a, b, emit); return; }
  const Pt2 mid{(a.x + b.x) / 2, (a.z + b.z) / 2};
  split(a, mid, c, emit);
  split(mid, b, c, emit);
}

}  // namespace pontoon

static inline std::vector<uint8_t> buildPontoons(const uint8_t* in, size_t len, const CancelToken& cancel = CancelToken()) {
  using namespace pontoon;
  constexpr size_t HEAD = 10;
  if (!in || len < HEAD * 8) return {};
  double h[HEAD];
  std::memcpy(h, in, sizeof h);
  const auto whole = [&](int i, double hi) { return h[i] >= 0 && h[i] <= hi && h[i] == std::floor(h[i]); };
  if ((h[0] != 1 && h[0] != 2) || !whole(1, 4e6) || !whole(2, 2e8) || !whole(3, 16384) || !whole(5, 16384) || !(std::fabs(h[7]) < 1e6) || !(std::fabs(h[8]) < 1e6)) return {};
  if ((h[3] > 0 && !(h[4] > 0)) || (h[5] > 0 && !(h[6] > 0))) return {};
  size_t at = HEAD * 8;
  const auto take = [&](size_t n) -> const uint8_t* { if (n > len - at) return nullptr; const uint8_t* p = in + at; at += std::min(len - at, (n + 3) & ~(size_t)3); return p; };
  const size_t n = (size_t)h[1], nRing = (size_t)h[2];
  const uint8_t *bC = take(n * 16), *bS = bC ? take((n + 1) * 4) : nullptr, *bR = bS ? take(nRing * 4) : nullptr;
  if (!bR) return {};
  fring::Water water;
  if (h[3] > 0) { if (!(water.wide.d = take((size_t)(h[3] * h[3])))) return {}; water.wide.size = (int)h[3]; water.wide.halfM = h[4]; }
  if (h[5] > 0) { if (!(water.hi.d = take((size_t)(h[5] * h[5])))) return {}; water.hi.size = (int)h[5]; water.hi.halfM = h[6]; }
  const auto f32 = [](const uint8_t* p, size_t i) { float v; std::memcpy(&v, p + i * 4, 4); return (double)v; };
  const auto u32 = [](const uint8_t* p, size_t i) { uint32_t v; std::memcpy(&v, p + i * 4, 4); return (size_t)v; };

  deck::Mesh M;
  Ring raw, base;
  std::vector<int> tris;
  for (size_t i = 0; i < n && water.any(); i++) {
    if ((i & 1023) == 0 && cancel.isCancelled()) return {};
    if (f32(bC, 2 * n + i) > 0.2) continue;   // 공중에 뜬 부분
    const double rad = f32(bC, 3 * n + i), cx = f32(bC, i), cz = f32(bC, n + i);
    if (!(rad >= 0.8 && rad <= 220)) continue;
    const size_t s0 = u32(bS, i), s1 = u32(bS, i + 1);
    if (s1 < s0 || s1 * 2 > nRing) return {};
    if (s1 - s0 < 3) continue;
    raw.clear();
    for (size_t j = s0; j < s1; j++) raw.push_back({f32(bR, 2 * j), f32(bR, 2 * j + 1)});
    for (const Pt2& p : raw) if (!(std::fabs(p.x - raw[0].x) < 2000 && std::fabs(p.z - raw[0].z) < 2000)) return {};
    if (!afloat(raw, water, h[7], h[8])) continue;
    Ring clean = fring::dropShort(raw, 0.55);
    if (clean.size() < 3) continue;
    const double area = bld_detail::signedAreaXZ(clean);
    if (std::fabs(area) < 4) continue;
    if (!(area >= 0)) std::reverse(clean.begin(), clean.end());
    bld_detail::subdivideFootprintXZ(clean, EDGE_M, base);
    const double margin = std::max(1.0, std::min({5.0, 2.8 + rad * 0.06, rad * 0.6})), mi = std::max(0.8, margin - CURB_W), mh = std::max(0.6, margin - HULL_INSET);
    Ring outer = fring::offset(base, margin, 2.2, 0.42), inner = fring::offset(base, mi, 2.2, 0.42), hull = fring::offset(base, mh, 2.2, 0.42);
    bld_detail::triangulatePolygonXZ(inner, tris);
    if (tris.size() < 3 || bld_detail::signedAreaXZ(outer) <= 1 || bld_detail::signedAreaXZ(inner) <= 1) {
      outer = fring::padBox(base, margin); inner = fring::padBox(base, mi); hull = fring::padBox(base, mh);
      bld_detail::triangulatePolygonXZ(inner, tris);
      if (tris.size() < 3) continue;
    }
    const auto tri = [&](const Pt2& a, double ya, const Pt2& b, double yb, const Pt2& c, double yc, deck::V3 nn, double wx, double code) {
      const Pt2* p[3] = {&a, &b, &c};
      const double y[3] = {ya, yb, yc};
      for (int k = 0; k < 3; k++) M.vert({p[k]->x, y[k], p[k]->z}, nn, cx, cz, deck::W4{{wx, y[k], code, 0}}, 0, 0, 0, 0, 0, 0, 0, 0);
    };
    for (size_t t = 0; t + 2 < tris.size(); t += 3)
      split(inner[tris[t]], inner[tris[t + 2]], inner[tris[t + 1]], [&](const Pt2& a, const Pt2& b, const Pt2& c) { tri(a, TOP, b, TOP, c, TOP, {0, 1, 0}, 0, DECK_CODE); });
    for (size_t k = 0; k < outer.size(); k++) {
      const size_t kn = (k + 1) % outer.size();
      const Pt2 &o0 = outer[k], &o1 = outer[kn], &i0 = inner[k], &i1 = inner[kn], &h0 = hull[k], &h1 = hull[kn];
      const double ex = o1.x - o0.x, ez = o1.z - o0.z, el = deck::hyp(ex, ez);
      if (el < 0.05) continue;
      const double nx = ez / el, nz = -ex / el;
      tri(i1, TOP, i1, CURB, i0, CURB, {-nx, 0, -nz}, 1, DECK_CODE);
      tri(i1, TOP, i0, CURB, i0, TOP, {-nx, 0, -nz}, 1, DECK_CODE);
      tri(o0, CURB, i1, CURB, o1, CURB, {0, 1, 0}, 1, DECK_CODE);
      tri(o0, CURB, i0, CURB, i1, CURB, {0, 1, 0}, 1, DECK_CODE);
      tri(o0, BOT, o0, CURB, o1, CURB, {nx, 0, nz}, 1, DECK_CODE);
      tri(o0, BOT, o1, CURB, o1, BOT, {nx, 0, nz}, 1, DECK_CODE);
      tri(o0, BOT, o1, BOT, h1, BOT, {0, -1, 0}, 0, HULL_CODE);
      tri(o0, BOT, h1, BOT, h0, BOT, {0, -1, 0}, 0, HULL_CODE);
      const double hx = h1.x - h0.x, hz = h1.z - h0.z, hl = deck::hyp(hx, hz);
      if (hl < 0.05) continue;
      const deck::V3 hn{hz / hl, 0, -hx / hl};
      tri(h0, HULL, h0, BOT, h1, BOT, hn, 0, HULL_CODE);
      tri(h0, HULL, h1, BOT, h1, HULL, hn, 0, HULL_CODE);
    }
  }
  return h[0] == 2 ? M.packInts() : M.pack();
}

}  // namespace bake
