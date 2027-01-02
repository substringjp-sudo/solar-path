#pragma once
/**
 * far_landmark_bake.h — 초고층이 선 지도 타일(MVT)을 풀고, 입체로 세울 먼 건물만 고릅니다.
 * 타일에는 낮은 집도 수천 채 들어 있습니다. 낮은 집은 둘레 타일과 똑같이 윤곽(far_lights_bake.h)이 그리고, 여기서는 둘레보다 솟거나 모양이 복잡한 것만 남깁니다.
 * JS 와 1:1: farBuildingsLoad.ts candidatesFromLayer · farBuildings.ts selectVisibleFar · farLandmarks.ts standsOut.
 * 한쪽을 고치면 다른 쪽도 고치고 `node tools/precompute/verify-far-landmarks.js` 를 돌립니다.
 *
 * 입력(farLandmarks.ts packLandmarkSelect):
 *   머리 f64 28칸 [판 1, 1~19: far_select_bake.h readView, 20: 타일 수, 21: 높이 상한, 22: 부피 높이 문턱, 23: 랜드마크 부피, 24: 높은 건물 문턱 m, 25: 복잡한 건물을 세우는 거리 m]
 *   지평선 f32, 땅 높이 RGBA 가까운 · 먼, 타일마다 [u32 z, x, y, 길이, 바이트(4 바이트 맞춤)]
 * 출력: u32 [표식 'LMK1', 타일 수], 타일마다 u32 [읽힘, 고른 수], f64 고른 것 × 16칸(끝 칸 = 고리 점 수), f64 고리 [lat, lon]…,
 *   글자(고른 것마다 지붕 꼴 · 지붕 높이 · 지붕 방향 · 지붕 결 · 종류를 0x1f 로, 끝에 0x1e)
 */
#include "far_select_bake.h"
#include "near_buildings_bake.h"

namespace bake {
namespace landmark {

static constexpr int REC = 16;
struct Pick { double score, v[REC]; std::vector<near_bld::LL> ring; std::string text; };

static inline bool lowVolumeClass(const std::string& k) {
  static const char* const LOW[] = { "warehouse", "industrial", "factory", "shed", "greenhouse", "hangar", "barn", "farm_auxiliary", "garages", "garage" };
  return !k.empty() && near_bld::oneOf(k, LOW);
}

static inline void selectTile(const farsel::Ctx& c, const near_bld::TileIn& t, double tallM, double promoteM, std::vector<Pick>& out) {
  using namespace near_bld;
  using Rings = std::vector<std::vector<mvt::RingPt>>;
  const double NaN = std::numeric_limits<double>::quiet_NaN();
  const LL nw = tileLL(t, 0, 0, 1), se = tileLL(t, 1, 1, 1);
  const double midLat = ((nw.lat + se.lat) * 0.5 * farsel::PI_) / 180;
  const double spanX = std::fabs(se.lon - nw.lon) * 111320 * std::cos(midLat), spanY = std::fabs(nw.lat - se.lat) * 111320;
  const auto hidden = [](const Val& h) { return (h.kind == 3 && h.num != 0) || (h.kind == 2 && h.num == 1) || (h.kind == 1 && h.str == "true"); };
  const auto outers = [](const Rings& rings, const auto& fn) {
    if (rings.size() <= 1) { for (const auto& r : rings) fn(r); return; }
    bool any = false;
    for (const auto& r : rings) if (mvt::ringSignedArea(r) > 0) { any = true; fn(r); }
    if (!any) fn(rings[0]);
  };
  const auto noRoad = [](double, const Rings&) {};
  // 여러 부분으로 나뉜 건물(hide_3d)의 자리
  struct Box { double x0, x1, y0, y1; };
  std::vector<Box> parts;
  walkTile(t, [&](double, const Val* p, const Rings& rings) {
    if (!hidden(p[K_HIDE])) return;
    outers(rings, [&](const std::vector<mvt::RingPt>& r) {
      if (r.size() < 3) return;
      Box b{ 1e18, -1e18, 1e18, -1e18 };
      for (const auto& q : r) { b.x0 = std::min(b.x0, (double)q.x); b.x1 = std::max(b.x1, (double)q.x); b.y0 = std::min(b.y0, (double)q.y); b.y1 = std::max(b.y1, (double)q.y); }
      if (b.x1 > b.x0 && b.y1 > b.y0) parts.push_back({ b.x0 - 2, b.x1 + 2, b.y0 - 2, b.y1 + 2 });
    });
  }, noRoad);
  walkTile(t, [&](double ext, const Val* p, const Rings& rings) {
    if (hidden(p[K_HIDE])) return;
    const double mx = spanX / ext, my = spanY / ext, rawH = p[K_H].num, minH = p[K_MINH].kind == 2 ? std::max(0.0, p[K_MINH].num) : 0.0;
    const bool hasH = p[K_H].kind == 2;
    std::string_view raw;
    for (int k : { K_BLD, K_PART, K_CLASS }) if (p[k].kind == 1) { raw = p[k].str; break; }
    const std::string cls = normText(raw);
    const bool infer = minH <= 0.2 && untaggedLow(hasH ? rawH : -1, cls);
    const double baseH = std::max(3.5, std::min(c.maxH, hasH ? rawH : 9.0));
    const auto str = [&](int a, int b) { return p[a].kind == 1 ? p[a].str : p[b].kind == 1 ? p[b].str : std::string_view{}; };
    const std::string_view shape = str(K_RSHAPE, K_RSHAPE2), orient = str(K_ROR, K_ROR2);
    double roofH = NaN, roofD = NaN;
    std::string_view roofHs, roofDs;
    if (p[K_RH].kind == 2) roofH = p[K_RH].num; else if (p[K_RH].kind == 1) roofHs = p[K_RH].str; else if (p[K_RH2].kind == 2) roofH = p[K_RH2].num;
    for (int k : { K_RDIR, K_RDIR2 }) { if (p[k].kind == 2) { roofD = p[k].num; break; } if (p[k].kind == 1) { roofDs = p[k].str; break; } }
    const std::string shapeN = normText(shape);
    const bool roofed = !shapeN.empty() && shapeN != "flat", lowVol = lowVolumeClass(cls);
    outers(rings, [&](const std::vector<mvt::RingPt>& r) {
      const double ra = std::fabs(mvt::ringSignedArea(r));
      if (r.size() < 3 || ra < 1) return;
      double cx = 0, cy = 0;
      for (const auto& q : r) { cx += q.x; cy += q.y; }
      cx /= (double)r.size(); cy /= (double)r.size();
      if (cx < 0 || cx >= ext || cy < 0 || cy >= ext) return;
      const double area = ra * (mx * my);
      const double h = infer ? inferLowRise(area, 0.45, NaN, cls, std::fmod(std::fmod(cx * 0.013 + cy * 0.037, 1.0) + 1, 1.0)) : baseH;
      bool complex = minH > 0.2 || roofed || (r.size() >= 16 && area >= 600);
      for (size_t i = 0; !complex && i < parts.size(); i++) complex = cx >= parts[i].x0 && cx <= parts[i].x1 && cy >= parts[i].y0 && cy <= parts[i].y1;
      const bool big = h >= c.volH && !lowVol && area * h >= c.landmark;
      if (!(h >= tallM) && !complex && !big) return;
      const LL at = tileLL(t, cx, cy, ext);
      const double e = c.east(at.lon), s = c.south(at.lat), d = deck::hyp(e, s);
      double g;
      if (d < c.innerM || d > c.outerM || !(h >= tallM || d <= promoteM) || !c.ground(e, s, g)) return;
      double cxx = 0, cyy = 0, cxy = 0;
      for (const auto& q : r) { const double dx = (q.x - cx) * mx, dy = (q.y - cy) * my; cxx += dx * dx; cyy += dy * dy; cxy += dx * dy; }
      const double th = 0.5 * std::atan2(2 * cxy, cxx - cyy), ae = std::cos(th), as = std::sin(th);
      double lo = 1e18, hi = -1e18;
      for (const auto& q : r) { const double v = (q.x - cx) * mx * ae + (q.y - cy) * my * as; lo = std::min(lo, v); hi = std::max(hi, v); }
      const double major = std::max(3.0, std::min(120.0, (hi - lo) * 0.5)), half = std::max(4.5, std::min(60.0, std::sqrt(area) * 0.52));
      const double v = c.visible(e, s, d, g, h), sc = c.score(v, d, h, lowVol ? 0 : area, major, complex);
      if (!std::isfinite(sc)) return;
      Pick k{ sc, { at.lat, at.lon, h, minH, v, d, farsel::Ctx::normAz(std::atan2(e, -s) / farsel::RAD_), half, major, ae, as, area, complex ? 1.0 : 0.0, roofH, roofD, (double)r.size() }, {}, {} };
      k.ring.reserve(r.size());
      for (const auto& q : r) k.ring.push_back(tileLL(t, q.x, q.y, ext));
      const std::string_view words[5] = { shape, roofHs, roofDs, orient, raw };
      for (int w = 0; w < 5; w++) { for (const char ch : words[w]) if ((unsigned char)ch >= 0x20) k.text.push_back(ch); k.text.push_back(w < 4 ? '\x1f' : '\x1e'); }
      out.push_back(std::move(k));
    });
  }, noRoad);
  std::stable_sort(out.begin(), out.end(), [](const Pick& a, const Pick& b) { return a.score > b.score; });
}

}  // namespace landmark

static inline std::vector<uint8_t> selectLandmarks(const uint8_t* in, size_t len) {
  constexpr size_t HEAD = 28;
  if (!in || len < HEAD * 8) return {};
  double h[HEAD];
  std::memcpy(h, in, sizeof h);
  for (const double v : h) if (std::isnan(v)) return {};
  if (h[0] != 1 || !(h[20] >= 0 && h[20] <= 256)) return {};
  farsel::Ctx c;
  std::vector<float> cum;
  size_t o = HEAD * 8;
  if (!farsel::readView(h, in, len, o, c, cum)) return {};
  c.maxH = h[21]; c.volH = h[22]; c.landmark = h[23];
  const uint32_t nT = (uint32_t)h[20];
  std::vector<uint32_t> head = { 0x314b4d4cu, nT };   // 'LMK1'
  std::vector<double> recs, ring;
  std::string text;
  for (uint32_t i = 0; i < nT; i++) {
    if (len - o < 16) return {};
    const uint32_t z = farsel::u32At(in + o), x = farsel::u32At(in + o + 4), y = farsel::u32At(in + o + 8), n = farsel::u32At(in + o + 12);
    o += 16;
    const size_t padded = ((size_t)n + 3) & ~(size_t)3;
    if (padded > len - o || z > 22) return {};
    std::vector<landmark::Pick> picks;
    landmark::selectTile(c, { (int)z, (int)x, (int)y, false, 0, in + o, n }, h[24], h[25], picks);
    o += padded;
    head.push_back(n ? 1 : 0); head.push_back((uint32_t)picks.size());
    for (const auto& k : picks) {
      recs.insert(recs.end(), k.v, k.v + landmark::REC);
      for (const auto& q : k.ring) { ring.push_back(q.lat); ring.push_back(q.lon); }
      text += k.text;
    }
  }
  std::vector<uint8_t> out(head.size() * 4 + (recs.size() + ring.size()) * 8 + text.size());
  size_t at = 0;
  const auto put = [&](const void* src, size_t n) { if (n) std::memcpy(out.data() + at, src, n); at += n; };
  put(head.data(), head.size() * 4); put(recs.data(), recs.size() * 8); put(ring.data(), ring.size() * 8); put(text.data(), text.size());
  return out;
}

}  // namespace bake
