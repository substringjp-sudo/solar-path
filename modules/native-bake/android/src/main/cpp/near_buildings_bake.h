// near_buildings_bake.h — 가까운 건물: 지도 타일(.pbf 바이트)에서 화면용 메시까지 한 번에.
// 건물 · 큰길 풀기 → 낮은 건물 높이 추정 → PLATEAU 와 겹치는 것 빼기 → 가까운 것부터 상한 → 땅 칸 순서 → 메시(building_bake.h) → 벽 태그.
// 규칙은 buildingTiles.ts · buildingHeightInfer.ts · plateauMeshTiles.ts(JS 예비 경로)와 같습니다. 고치면 양쪽을 함께.
// 입력 만들기 = nearBuildingsNative.ts
#pragma once
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <string_view>
#include <unordered_map>
#include "building_bake.h"
#include "building_verts_bake.h"
#include "fine_buildings_bake.h"
#include "mvt_decode.h"
#include "near_walls_bake.h"
#include "road_mesh_bake.h"

namespace bake {
namespace near_bld {

constexpr double MAX_HEIGHT_M = 900.0, LANDMARK_M = 75.0, TAG_R = 650.0;

struct LL { double lat, lon; };
struct Seg { double ax, az, bx, bz; };

/** 값 하나. kind: 0 없음 · 1 글자 · 2 수 · 3 참거짓 */
struct Val { int kind = 0; std::string_view str{}; double num = 0; };

struct Elem {
  std::vector<LL> ring;
  std::vector<std::vector<LL>> holes;   // 안뜰. 기하는 메워 그리고, 안에 선 건물을 파묻힌 것으로 보지 않게 할 때만 씀
  double h = 9, minH = 0;          // toFixed(2) 를 거친 값
  bool infer = false;
  std::string cls;                 // 다듬은 소문자 종류. 없거나 yes 면 빈 글자
  int styleHint = -1, roofHint = -1;
  double roofH = -1, roofDir = 0;
};

struct TileIn { int z, x, y; bool roads; double minDist; const uint8_t* data; size_t len; };
struct TileOut { std::vector<Elem> els; std::vector<Seg> roads; bool ok = true; };

/** JS Number.toFixed(2) 를 다시 수로 읽은 값(딱 절반은 올림) */
inline double fixed2(double v) {
  const double e = v * 8.0;
  if (e == std::floor(e)) return std::floor(v * 100.0 + 0.5) / 100.0;
  char buf[64];
  std::snprintf(buf, sizeof buf, "%.2f", v);
  return std::strtod(buf, nullptr);
}

inline std::string normText(std::string_view s) {
  size_t a = 0, b = s.size();
  while (a < b && (unsigned char)s[a] <= ' ') a++;
  while (b > a && (unsigned char)s[b - 1] <= ' ') b--;
  std::string o(s.substr(a, b - a));
  for (char& c : o) if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
  return o;
}

/** JS parseFloat: 앞에서부터 읽히는 수. 없으면 NaN */
inline double parseFloatJs(const std::string& s) {
  size_t i = 0;
  const size_t n = s.size();
  auto digit = [&](size_t k) { return k < n && s[k] >= '0' && s[k] <= '9'; };
  while (i < n && (unsigned char)s[i] <= ' ') i++;
  const size_t from = i;
  if (i < n && (s[i] == '+' || s[i] == '-')) i++;
  size_t digits = 0;
  while (digit(i)) { i++; digits++; }
  if (i < n && s[i] == '.') { i++; while (digit(i)) { i++; digits++; } }
  if (!digits) return std::nan("");
  if (i < n && (s[i] == 'e' || s[i] == 'E')) {
    size_t k = i + 1;
    if (k < n && (s[k] == '+' || s[k] == '-')) k++;
    if (digit(k)) { while (digit(k)) k++; i = k; }
  }
  return std::strtod(s.substr(from, i - from).c_str(), nullptr);
}

inline double clampLength(double v) { return std::min(MAX_HEIGHT_M, std::max(0.2, v)); }

/** "12", "3.5 m", "20 ft" → 미터. 못 읽거나 0 이하면 -1 */
inline double parseLengthM(std::string_view raw) {
  std::string s = normText(raw);
  const size_t comma = s.find(',');
  if (comma != std::string::npos) s[comma] = '.';
  size_t i = 0, n = s.size();
  auto digits = [&]() { const size_t a = i; while (i < n && s[i] >= '0' && s[i] <= '9') i++; return i > a; };
  if (!digits()) return -1;
  if (i < n && s[i] == '.') { i++; if (!digits()) return -1; }
  const double v = std::strtod(s.substr(0, i).c_str(), nullptr);
  while (i < n && (unsigned char)s[i] <= ' ') i++;
  const std::string unit = s.substr(i);
  const bool feet = unit == "ft" || unit == "feet" || unit == "'";
  if (!(unit.empty() || feet || unit == "m" || unit == "meter" || unit == "meters")) return -1;
  if (!std::isfinite(v) || v <= 0) return -1;
  return clampLength(feet ? v * 0.3048 : v);
}

/** 지붕 방향(글자 또는 도) → 0..360. 없으면 -1 */
inline double parseRoofDir(const Val& v) {
  double d;
  if (v.kind == 2) d = v.num;
  else if (v.kind == 1) {
    static const char* const NAMES[16] = { "n", "nne", "ne", "ene", "e", "ese", "se", "sse", "s", "ssw", "sw", "wsw", "w", "wnw", "nw", "nnw" };
    const std::string s = normText(v.str);
    for (int i = 0; i < 16; i++) if (s == NAMES[i]) return i * 22.5;
    d = parseFloatJs(s);
  } else return -1;
  return std::isfinite(d) ? std::fmod(std::fmod(d, 360.0) + 360.0, 360.0) : -1;
}

template <size_t N> inline bool oneOf(const std::string& s, const char* const (&list)[N]) {
  for (const char* k : list) if (s == k) return true;
  return false;
}

inline int styleHintOf(const std::string& k) {
  static const char* const HOME[] = { "apartments", "residential", "dormitory", "house", "detached", "semidetached_house", "terrace", "bungalow", "cabin", "hut" };
  static const char* const OFFICE[] = { "office", "commercial", "hotel", "hospital", "university", "government", "tower", "train_station", "transportation" };
  static const char* const SHOP[] = { "retail", "supermarket", "school", "public", "civic", "church", "cathedral", "temple", "shrine", "stadium" };
  static const char* const WORKS[] = { "industrial", "warehouse", "garage", "garages", "carport", "shed", "farm", "greenhouse", "kiosk", "roof" };
  if (k.empty()) return -1;
  return oneOf(k, HOME) ? 0 : oneOf(k, OFFICE) ? 1 : oneOf(k, SHOP) ? 2 : oneOf(k, WORKS) ? 3 : -1;
}

inline int roofHintOf(const std::string& rs, const std::string& kind) {
  if (rs == "flat") return 0;
  if (rs == "gabled") return 1;
  if (rs == "hipped") return 2;
  if (rs == "pyramidal" || rs == "cone" || rs == "onion") return 3;
  if (rs == "dome" || rs == "round") return 4;
  if (rs == "skillion") return 5;
  if (rs == "mansard") return 6;
  if (rs == "half-hipped" || rs == "gambrel") return 7;
  if (rs == "sawtooth") return 8;
  if (kind == "church" || kind == "cathedral") return 3;
  if (kind == "temple" || kind == "shrine") return 7;
  return -1;
}

inline bool isLowAccessory(const std::string& k) {
  static const char* const LOW[] = {
    "garage", "garages", "carport", "shed", "greenhouse", "kiosk", "hut", "cabin", "roof", "bungalow", "service", "utility", "toilets", "substation",
    "transformer_tower", "storage", "storage_tank", "silo", "outbuilding", "container", "guardhouse", "gatehouse", "booth", "stand", "shelter", "canopy",
    "pavilion", "ruins", "construction", "entrance", "subway_entrance", "bridge", "barn", "stable", "sty", "cowshed", "chicken_coop", "farm_auxiliary",
    "digester", "hangar", "boathouse", "static_caravan", "tree_house", "annex", "annexe" };
  return !k.empty() && oneOf(k, LOW);
}

/** 높이가 빠졌거나 지도 기본값 5 m 인가(buildingHeightInfer.ts isUntaggedLowHeight) */
inline bool untaggedLow(double h, const std::string& cls) {
  if (isLowAccessory(cls)) return false;
  if (!std::isfinite(h) || h <= 0) return true;
  return h < LANDMARK_M && std::fabs(h - 5.0) <= 0.05;
}

inline double anchorHeight(const std::string& k) {
  struct A { const char* k; double h; };
  static const A T[] = { { "apartments", 22 }, { "residential", 14 }, { "dormitory", 16 }, { "hotel", 20 }, { "office", 16 }, { "commercial", 13 }, { "hospital", 18 },
    { "university", 14 }, { "school", 12 }, { "public", 11 }, { "civic", 11 }, { "government", 14 }, { "industrial", 9.5 }, { "warehouse", 9.5 }, { "retail", 8.5 },
    { "supermarket", 8 }, { "church", 13 }, { "temple", 10 }, { "shrine", 8 }, { "house", 6.8 }, { "detached", 6.8 }, { "semidetached_house", 7.2 }, { "terrace", 8.2 }, { "farm", 6.5 } };
  for (const A& a : T) if (k == a.k) return a.h;
  return -1;
}

/** medianH 가 없으면 NaN */
inline double inferLowRise(double areaM2, double density, double medianH, const std::string& cls, double seed) {
  const double area = std::max(8.0, areaM2), jitter = (seed - 0.5) * 2.2;
  const double areaH = area < 45 ? 4.8 + (area / 45) * 1.4 : area < 120 ? 6.2 + ((area - 45) / 75) * 3.4 : area < 350 ? 9.6 + ((area - 120) / 230) * 4.8
    : area < 900 ? 14.4 + ((area - 350) / 550) * 5.6 : 13.5 + std::min(5.5, std::log2(area / 900) * 2.2);
  const double anchor = anchorHeight(cls);
  double base = anchor > 0 ? anchor * 0.65 + areaH * 0.35 : areaH;
  const double damp = area < 60 ? 0.12 : area < 120 ? 0.35 : area < 220 ? 0.65 : 1.0;
  base += density * 2.4 * damp;
  if (medianH > 8 && area >= 60) {
    const double ctx = std::min(20.0, std::max(6.0, medianH * 0.72)), blend = 0.28 * damp * (0.4 + 0.6 * density);
    base = base * (1 - blend) + ctx * blend;
  }
  const double top = area < 45 ? 6.2 : area < 90 ? 9.5 : area < 180 ? 16.0 : 32.0;
  return std::max(4.0, std::min(top, base + jitter * (area < 60 ? 0.4 : 0.8)));
}

inline LL tileLL(const TileIn& t, double u, double v, double ext) {
  const double n = (double)(1 << t.z), merc = M_PI - (2 * M_PI * (t.y + v / ext)) / n;
  return { (180 / M_PI) * std::atan(0.5 * (std::exp(merc) - std::exp(-merc))), ((t.x + u / ext) / n) * 360 - 180 };
}

inline Val parseVal(const uint8_t* d, size_t a, size_t b) {
  mvt::Cursor c{ d, b, a };
  Val out;
  while (c.pos < c.len) {
    const uint64_t tag = mvt::readVarint(c);
    const uint32_t fn = (uint32_t)(tag >> 3), wt = (uint32_t)(tag & 7);
    if (fn == 1 && wt == 2) {
      const uint64_t n = mvt::readVarint(c);
      const size_t l = (size_t)std::min<uint64_t>(n, c.len - c.pos);
      out = { 1, std::string_view((const char*)d + c.pos, l), 0 };
      c.pos += l;
    } else if (fn == 2 && wt == 5 && c.len - c.pos >= 4) {
      float v; std::memcpy(&v, d + c.pos, 4); c.pos += 4; out = { 2, {}, (double)v };
    } else if (fn == 3 && wt == 1 && c.len - c.pos >= 8) {
      double v; std::memcpy(&v, d + c.pos, 8); c.pos += 8; out = { 2, {}, v };
    } else if ((fn == 4 || fn == 5) && wt == 0) out = { 2, {}, (double)mvt::readVarint(c) };
    else if (fn == 6 && wt == 0) out = { 2, {}, (double)mvt::zigzagDecode(mvt::readVarint(c)) };
    else if (fn == 7 && wt == 0) out = { 3, {}, mvt::readVarint(c) ? 1.0 : 0.0 };
    else mvt::skipField(c, wt);
  }
  return out;
}

/** 건물 조각에서 보는 이름표. 순서 = KEYS */
enum Key { K_HIDE, K_H, K_MINH, K_BLD, K_PART, K_CLASS, K_TYPE, K_RSHAPE, K_RSHAPE2, K_ROR, K_ROR2, K_RDIR, K_RDIR2, K_RLEV, K_RLEV2, K_RH, K_RH2, K_COUNT };
static constexpr std::string_view KEYS[K_COUNT] = { "hide_3d", "render_height", "render_min_height", "building", "building:part", "class", "type", "roof:shape", "roof_shape",
  "roof:orientation", "roof_orientation", "roof:direction", "roof_direction", "roof:levels", "roof_levels", "roof:height", "roof_height" };

/** pushMvtBuilding + 메시 빌더가 읽는 힌트까지 */
inline void pushBuilding(const TileIn& t, double ext, const Val* p, const std::vector<std::vector<mvt::RingPt>>& rings, std::vector<Elem>& out) {
  const Val& hide = p[K_HIDE];
  if ((hide.kind == 3 && hide.num != 0) || (hide.kind == 2 && hide.num == 1) || (hide.kind == 1 && hide.str == "true")) return;
  auto text = [&](int a, int b) -> const Val* { return p[a].kind == 1 ? &p[a] : p[b].kind == 1 ? &p[b] : nullptr; };
  auto any = [&](int a, int b) -> const Val* { return p[a].kind == 1 || p[a].kind == 2 ? &p[a] : p[b].kind == 1 || p[b].kind == 2 ? &p[b] : nullptr; };
  const bool hasH = p[K_H].kind == 2;
  const double rawH = p[K_H].num, rawMin = p[K_MINH].kind == 2 ? std::max(0.0, p[K_MINH].num) : 0.0;
  Elem e;
  for (int k : { K_BLD, K_PART, K_CLASS, K_TYPE }) if (p[k].kind == 1) { e.cls = normText(p[k].str); break; }
  if (e.cls == "yes") e.cls.clear();
  const bool flagged = rawMin <= 0.2 && untaggedLow(hasH ? rawH : -1, e.cls);
  const double h = std::max(3.5, std::min(MAX_HEIGHT_M, hasH ? rawH : 9.0));
  e.h = std::isfinite(h) ? fixed2(h) : 9.0;
  e.minH = rawMin > 0.2 ? clampLength(fixed2(rawMin)) : 0.0;
  e.infer = e.minH <= 0.2 && (flagged || untaggedLow(e.h, e.cls));

  const Val* shape = text(K_RSHAPE, K_RSHAPE2);
  e.styleHint = styleHintOf(e.cls == "part" ? std::string() : e.cls);
  e.roofHint = roofHintOf(shape ? normText(shape->str) : std::string(), e.cls);
  if (const Val* rh = any(K_RH, K_RH2)) e.roofH = rh->kind == 2 ? (std::isfinite(rh->num) && rh->num > 0 ? clampLength(rh->num) : -1) : parseLengthM(rh->str);
  else if (const Val* lv = any(K_RLEV, K_RLEV2)) {
    const double n = lv->kind == 2 ? lv->num : parseFloatJs(std::string(lv->str));
    if (std::isfinite(n) && n > 0) { const double v = fixed2(n * 2.2); e.roofH = v > 0 ? clampLength(v) : -1; }
  }
  const Val* orient = text(K_ROR, K_ROR2);
  const bool across = orient && normText(orient->str) == "across";
  const Val* dir = any(K_RDIR, K_RDIR2);
  const double deg = dir ? parseRoofDir(*dir) : -1;
  e.roofDir = deg >= 0 ? (across ? 2000 : 1000) + deg : (across ? 1 : 0);

  auto add = [&](const std::vector<mvt::RingPt>& r) {
    if (r.size() < 3 || std::fabs(mvt::ringSignedArea(r)) < 1) return;
    double sx = 0, sy = 0;
    for (const auto& q : r) { sx += q.x; sy += q.y; }
    const double cx = sx / (double)r.size(), cy = sy / (double)r.size();
    if (cx < 0 || cx >= ext || cy < 0 || cy >= ext) return;   // 이웃 타일의 몫
    out.push_back(e);
    auto& g = out.back().ring;
    g.reserve(r.size());
    for (const auto& q : r) g.push_back(tileLL(t, q.x, q.y, ext));
  };
  if (rings.size() == 1) { add(rings[0]); return; }
  bool outer = false, last = false;   // last = 바로 앞 바깥 고리를 넣었음(안뜰은 그 건물의 것)
  for (const auto& r : rings) {
    if (mvt::ringSignedArea(r) > 0) { const size_t n = out.size(); add(r); outer = true; last = out.size() > n; }
    else if (last) {
      auto& h = out.back().holes.emplace_back();
      for (const auto& q : r) h.push_back(tileLL(t, q.x, q.y, ext));
    }
  }
  if (!outer) add(rings[0]);
}

/** 타일의 건물마다 building(ext, 이름표, 고리들), 큰길마다 road(ext, 고리들). 이름표의 글자는 t.data 를 가리킴 */
template <class B, class R> inline void walkTile(const TileIn& t, B&& building, R&& road) {
  const uint8_t* d = t.data;
  size_t sl[2][2] = { { 0, 0 }, { 0, 0 } };   // 건물 · 도로 층의 [시작, 끝)
  mvt::Cursor tc{ d, t.len, 0 };
  auto span = [&](mvt::Cursor& c) { const uint64_t n = mvt::readVarint(c); const size_t a = c.pos; c.pos += (size_t)std::min<uint64_t>(n, c.len - c.pos); return a; };
  while (tc.pos < tc.len) {
    const uint64_t tag = mvt::readVarint(tc);
    if (tag != ((3u << 3) | 2u)) { mvt::skipField(tc, (uint32_t)(tag & 7)); continue; }
    const size_t a = span(tc), b = tc.pos;
    mvt::Cursor lc{ d, b, a };
    while (lc.pos < lc.len) {
      const uint64_t lt = mvt::readVarint(lc);
      if (lt != ((1u << 3) | 2u)) { mvt::skipField(lc, (uint32_t)(lt & 7)); continue; }
      const size_t s = span(lc);
      const std::string_view name((const char*)d + s, lc.pos - s);
      if (name == "building") { sl[0][0] = a; sl[0][1] = b; }
      else if (t.roads && name == "transportation") { sl[1][0] = a; sl[1][1] = b; }
      break;
    }
  }
  std::vector<int> keyOf;
  std::vector<Val> values;
  std::vector<std::pair<size_t, size_t>> feats;
  std::vector<uint32_t> tags, geom;
  std::vector<std::vector<mvt::RingPt>> rings;
  for (int layer = 0; layer < 2; layer++) {
    if (!sl[layer][1]) continue;
    keyOf.clear(); values.clear(); feats.clear();
    double ext = 4096;
    mvt::Cursor lc{ d, sl[layer][1], sl[layer][0] };
    while (lc.pos < lc.len) {
      const uint64_t tag = mvt::readVarint(lc);
      const uint32_t fn = (uint32_t)(tag >> 3), wt = (uint32_t)(tag & 7);
      if (wt == 2 && fn >= 2 && fn <= 4) {
        const size_t a = span(lc);
        if (fn == 2) feats.push_back({ a, lc.pos });
        else if (fn == 4) values.push_back(parseVal(d, a, lc.pos));
        else {
          const std::string_view k((const char*)d + a, lc.pos - a);
          int id = -1;
          for (int i = 0; i < K_COUNT; i++) if (KEYS[i] == k) { id = i; break; }
          keyOf.push_back(id);
        }
      } else if (fn == 5 && wt == 0) { const uint64_t e = mvt::readVarint(lc); ext = e ? (double)e : 4096; }
      else mvt::skipField(lc, wt);
    }
    for (const auto& f : feats) {
      mvt::Cursor fc{ d, f.second, f.first };
      uint32_t type = 0;
      tags.clear(); geom.clear();
      while (fc.pos < fc.len) {
        const uint64_t tag = mvt::readVarint(fc);
        const uint32_t fn = (uint32_t)(tag >> 3), wt = (uint32_t)(tag & 7);
        if (wt == 2 && (fn == 2 || fn == 4)) {
          const size_t a = span(fc);
          mvt::Cursor pc{ d, fc.pos, a };
          auto& into = fn == 2 ? tags : geom;
          while (pc.pos < pc.len) into.push_back((uint32_t)mvt::readVarint(pc));
        } else if (fn == 3 && wt == 0) type = (uint32_t)mvt::readVarint(fc);
        else mvt::skipField(fc, wt);
      }
      if (type != (layer == 0 ? 3u : 2u)) continue;
      Val props[K_COUNT];
      for (size_t i = 0; i + 1 < tags.size(); i += 2) {
        if (tags[i] >= keyOf.size() || tags[i + 1] >= values.size()) continue;
        const int id = keyOf[tags[i]];
        if (id >= 0) props[id] = values[tags[i + 1]];
      }
      if (layer == 1) {
        const std::string_view c = props[K_CLASS].kind == 1 ? props[K_CLASS].str : std::string_view{};
        if (!(c == "motorway" || c == "trunk" || c == "primary" || c == "secondary")) continue;
      }
      mvt::decodeGeometryRings(geom, rings);
      if (rings.empty()) continue;
      if (layer == 0) building(ext, props, rings); else road(ext, rings);
    }
  }
}

inline void decodeTile(const TileIn& t, double lat, double lon, double kx, double kz, TileOut& out) {
  using Rings = std::vector<std::vector<mvt::RingPt>>;
  walkTile(t, [&](double ext, const Val* props, const Rings& rings) { pushBuilding(t, ext, props, rings, out.els); }, [&](double ext, const Rings& rings) {
    for (const auto& r : rings) for (size_t i = 0; i + 1 < r.size(); i++) {
      const LL a = tileLL(t, r[i].x, r[i].y, ext), b = tileLL(t, r[i + 1].x, r[i + 1].y, ext);
      out.roads.push_back({ (a.lon - lon) * kx, -(a.lat - lat) * kz, (b.lon - lon) * kx, -(b.lat - lat) * kz });
    }
  });
}

/** 둘레 밀도 · 이웃 높이로 낮은 건물 높이를 채움(buildingHeightInfer.ts applyLowRiseHeightInference) */
inline void inferHeights(std::vector<Elem>& els) {
  struct Cell { int n = 0; std::vector<double> h; };
  struct Around { double density, median; };
  struct M { int64_t gx, gz; double area; };
  auto key = [](int64_t x, int64_t z) { return ((uint64_t)(uint32_t)(int32_t)x << 32) | (uint32_t)(int32_t)z; };
  std::unordered_map<uint64_t, Cell> cells;
  std::unordered_map<uint64_t, Around> around;
  std::vector<M> ms(els.size());
  for (size_t i = 0; i < els.size(); i++) {
    const auto& g = els[i].ring;
    const double lat0 = g[0].lat, lon0 = g[0].lon, kx = 111320 * std::max(0.2, std::cos((lat0 * M_PI) / 180));
    const size_t n = g.size();
    double sLon = 0, sLat = 0, a2 = 0;
    for (size_t k = 0; k < n; k++) {
      const LL &a = g[k], &b = g[(k + 1) % n];
      sLon += a.lon - lon0; sLat += a.lat - lat0;
      a2 += (a.lon - lon0) * (b.lat - lat0) - (b.lon - lon0) * (a.lat - lat0);
    }
    const double la = lat0 + sLat / (double)n, lo = lon0 + sLon / (double)n, band = std::floor(la / 0.1 + 0.5) * 0.1;
    ms[i] = { (int64_t)std::floor(lo * 111320 * std::max(0.2, std::cos((band * M_PI) / 180)) / 100), (int64_t)std::floor(-la * 111320 / 100), std::fabs(a2) * 0.5 * 111320 * kx };
    Cell& c = cells[key(ms[i].gx, ms[i].gz)];
    c.n++;
    if (!els[i].infer && els[i].h > 5.05 && els[i].h < LANDMARK_M) c.h.push_back(els[i].h);
  }
  std::vector<double> near;
  for (size_t i = 0; i < els.size(); i++) {
    if (!els[i].infer) continue;
    const uint64_t k = key(ms[i].gx, ms[i].gz);
    auto it = around.find(k);
    if (it == around.end()) {
      int sum = 0;
      near.clear();
      for (int dz = -1; dz <= 1; dz++) for (int dx = -1; dx <= 1; dx++) {
        const auto c = cells.find(key(ms[i].gx + dx, ms[i].gz + dz));
        if (c == cells.end()) continue;
        sum += c->second.n;
        near.insert(near.end(), c->second.h.begin(), c->second.h.end());
      }
      double median = std::nan("");
      if (near.size() >= 3) { std::nth_element(near.begin(), near.begin() + (near.size() >> 1), near.end()); median = near[near.size() >> 1]; }
      it = around.emplace(k, Around{ std::min(1.0, sum / (9.0 * 14.0)), median }).first;
    }
    const double s = std::sin(els[i].ring[0].lon * 1e5 * 12.9898 + els[i].ring[0].lat * 1e5 * 78.233) * 43758.5453;
    els[i].h = clampLength(fixed2(inferLowRise(ms[i].area, it->second.density, it->second.median, els[i].cls, s - std::floor(s))));
  }
}

/** PLATEAU 발자국과 겹치는 지도 건물을 뺍니다(plateauMeshTiles.ts suppressOverlappingOsmElements) */
inline void dropOverlapping(std::vector<Elem>& els, const std::vector<Foot>& feet, double lat, double lon, double kx, double kz) {
  if (feet.empty() || els.empty()) return;
  constexpr double PAD = 1.5, CELL = 64;
  auto cell = [](double v) { return (int)std::floor(v / CELL); };
  auto key = [](int x, int z) { return ((uint64_t)(uint32_t)x << 32) | (uint32_t)z; };
  std::unordered_map<uint64_t, std::vector<int>> grid;
  for (size_t f = 0; f < feet.size(); f++)
    for (int x = cell(feet[f].x0 - PAD); x <= cell(feet[f].x1 + PAD); x++)
      for (int z = cell(feet[f].z0 - PAD); z <= cell(feet[f].z1 + PAD); z++) grid[key(x, z)].push_back((int)f);
  std::vector<uint8_t> drop(els.size(), 0);
  const int parts = (int)std::min<size_t>(64, els.size());
  parallelFor(parts, [&](int part) {
    std::vector<Xz> ring;
    for (size_t i = els.size() * part / parts; i < els.size() * (part + 1) / parts; i++) {
      double sx = 0, sz = 0, x0 = 1e300, x1 = -1e300, z0 = 1e300, z1 = -1e300;
      ring.clear();
      for (const LL& p : els[i].ring) {
        const double x = (p.lon - lon) * kx, z = -(p.lat - lat) * kz;
        sx += x; sz += z;
        x0 = std::min(x0, x); x1 = std::max(x1, x); z0 = std::min(z0, z); z1 = std::max(z1, z);
        ring.push_back({ x, z });
      }
      const double cx = sx / (double)ring.size(), cz = sz / (double)ring.size();
      for (int gx = cell(x0 - PAD); gx <= cell(x1 + PAD) && !drop[i]; gx++) for (int gz = cell(z0 - PAD); gz <= cell(z1 + PAD) && !drop[i]; gz++) {
        const auto it = grid.find(key(gx, gz));
        if (it == grid.end()) continue;
        for (int f : it->second) {
          const Foot& b = feet[f];
          if (x1 < b.x0 - PAD || x0 > b.x1 + PAD || z1 < b.z0 - PAD || z0 > b.z1 + PAD) continue;
          if (ringsOverlap(ring.data(), ring.size(), cx, cz, b)) { drop[i] = 1; break; }
        }
      }
    }
  }, CancelToken::none());
  size_t w = 0;
  for (size_t i = 0; i < els.size(); i++) if (!drop[i]) { if (w != i) els[w] = std::move(els[i]); w++; }
  els.resize(w);
}

/** 다른 건물 속에 완전히 파묻힌 건물을 뺍니다. 규칙 · 이유는 buriedBuildings.ts(JS 짝) */
inline void dropBuried(std::vector<Elem>& els, double lat, double lon, double kx, double kz) {
  constexpr double EDGE = 0.1, EDGE_MAX = 1, HIGH = 0.3;
  struct Body { Foot f; double area = 0; };
  std::vector<std::vector<Xz>> rings(els.size());
  std::vector<Body> bodies(els.size());
  FootGrid grid;
  auto local = [&](const std::vector<LL>& g, std::vector<Xz>& r) { r.clear(); for (const LL& p : g) r.push_back({ (p.lon - lon) * kx, -(p.lat - lat) * kz }); };
  for (size_t i = 0; i < els.size(); i++) {
    auto& r = rings[i];
    local(els[i].ring, r);
    Foot f{ 0, 0, 1e300, -1e300, 1e300, -1e300, r.data(), r.size() };
    double a = 0;
    for (size_t k = 0, j = r.size() - 1; k < r.size(); j = k++) {
      const Xz &p = r[k], &q = r[j];
      f.cx += p.x; f.cz += p.z; a += (q.x - r[0].x) * (p.z - r[0].z) - (p.x - r[0].x) * (q.z - r[0].z);
      f.x0 = std::min(f.x0, p.x); f.x1 = std::max(f.x1, p.x); f.z0 = std::min(f.z0, p.z); f.z1 = std::max(f.z1, p.z);
    }
    f.cx /= (double)r.size(); f.cz /= (double)r.size();
    bodies[i] = { f, std::fabs(a) / 2 };
    grid.add(f, (int)i);
  }
  auto nearEdge = [](double x, double z, const Foot& f, double tol) {
    for (size_t i = 0, j = f.n - 1; i < f.n; j = i++) {
      const Xz &p = f.ring[i], &q = f.ring[j];
      const double dx = p.x - q.x, dz = p.z - q.z, L2 = dx * dx + dz * dz;
      const double t = L2 > 0 ? std::max(0.0, std::min(1.0, ((x - q.x) * dx + (z - q.z) * dz) / L2)) : 0;
      const double ex = q.x + dx * t - x, ez = q.z + dz * t - z;
      if (ex * ex + ez * ez <= tol * tol) return true;
    }
    return false;
  };
  auto buriedIn = [&](size_t i, size_t j) {
    const Foot &a = bodies[i].f, &b = bodies[j].f;
    const double tol = std::min(EDGE_MAX, EDGE * std::sqrt(bodies[i].area));
    if (a.x0 < b.x0 - tol || a.x1 > b.x1 + tol || a.z0 < b.z0 - tol || a.z1 > b.z1 + tol) return false;
    // 지붕 높이가 적힌 뾰족지붕은 처마까지만 가려 줌. 거의 같은 발자국이면 같은 건물
    const bool twin = bodies[i].area >= bodies[j].area * 0.9;
    const double roof = els[j].roofHint > 0 ? std::max(0.0, els[j].roofH) : 0, solid = twin ? els[j].h : els[j].h - roof;
    if (els[i].h > solid + HIGH || els[i].minH < els[j].minH - HIGH) return false;
    if (inRing(a.cx, a.cz, a.ring, a.n) && !inRing(a.cx, a.cz, b.ring, b.n)) return false;   // ㄱ · ㅁ 자는 중심이 제 몸 밖일 수 있음
    std::vector<Xz> hole;
    if (!twin) for (const auto& h : els[j].holes) { local(h, hole); if (!hole.empty() && inRing(a.cx, a.cz, hole.data(), hole.size())) return false; }
    auto covered = [&](double x, double z) { return inRing(x, z, b.ring, b.n) || nearEdge(x, z, b, tol); };
    for (size_t k = 0, m = a.n - 1; k < a.n; m = k++) {
      const Xz &p = a.ring[k], &q = a.ring[m];
      if (!covered(p.x, p.z) || !covered((p.x + q.x) / 2, (p.z + q.z) / 2)) return false;
    }
    for (size_t k = 0; k < b.n; k++) if (inRing(b.ring[k].x, b.ring[k].z, a.ring, a.n) && !nearEdge(b.ring[k].x, b.ring[k].z, a, tol)) return false;
    return true;
  };
  std::vector<uint8_t> gone(els.size(), 0);
  for (size_t i = 0; i < els.size(); i++) {
    const auto it = grid.cells.find(FootGrid::key(FootGrid::cell(bodies[i].f.cx), FootGrid::cell(bodies[i].f.cz)));
    if (it == grid.cells.end()) continue;
    for (int id : it->second) {
      const size_t j = (size_t)id;
      if (j == i || bodies[j].area < bodies[i].area || (bodies[j].area == bodies[i].area && j > i)) continue;   // 늘 더 큰 쪽(같으면 먼저 온 쪽)이 남음
      if (buriedIn(i, j)) { gone[i] = 1; break; }
    }
  }
  size_t w = 0;
  for (size_t i = 0; i < els.size(); i++) if (!gone[i]) { if (w != i) els[w] = std::move(els[i]); w++; }
  els.resize(w);
}

/** 가까운 벽에 큰길을 봄(+0.2) · 이웃에 막힘(+0.4)을 답니다(buildingTiles.ts tagNearWallExposure). mesh = buildMergedBuildingsPacked 결과 */
inline void tagWalls(uint8_t* mesh, size_t len, const std::vector<Elem>& els, const std::vector<Seg>& roads, double lat, double lon, double kx, double kz) {
  constexpr double B = 32, R = 40, IDX = TAG_R + 60;
  if (len < 16) return;
  uint32_t hdr[4];
  std::memcpy(hdr, mesh, 16);
  const size_t nv = hdr[1];
  if (nv < 3 || len < 16 + nv * 52) return;
  const float* pos = (const float*)(mesh + 16), *nor = pos + nv * 3, *gnd = nor + nv * 3;
  float* sty = (float*)(mesh + 16) + nv * 12;
  struct Box { double x0, x1, z0, z1, top; };
  std::vector<Box> boxes;
  std::unordered_map<uint64_t, std::vector<int>> bg, rg;
  auto key = [](int x, int z) { return ((uint64_t)(uint32_t)x << 32) | (uint32_t)z; };
  auto cell = [](double v, double s) { return (int)std::floor(v / s); };
  for (const Elem& e : els) {
    if (std::fabs((e.ring[0].lon - lon) * kx) > IDX + 80 || std::fabs((e.ring[0].lat - lat) * kz) > IDX + 80) continue;
    Box b{ 1e300, -1e300, 1e300, -1e300, e.h };
    for (const LL& p : e.ring) {
      const double x = (p.lon - lon) * kx, z = -(p.lat - lat) * kz;
      b.x0 = std::min(b.x0, x); b.x1 = std::max(b.x1, x); b.z0 = std::min(b.z0, z); b.z1 = std::max(b.z1, z);
    }
    if (b.x1 < -IDX || b.x0 > IDX || b.z1 < -IDX || b.z0 > IDX) continue;
    for (int x = cell(b.x0, B); x <= cell(b.x1, B); x++) for (int z = cell(b.z0, B); z <= cell(b.z1, B); z++) bg[key(x, z)].push_back((int)boxes.size());
    boxes.push_back(b);
  }
  for (size_t i = 0; i < roads.size(); i++) {
    const Seg& s = roads[i];
    if (std::min(std::fabs(s.ax), std::fabs(s.bx)) > IDX + 50 || std::min(std::fabs(s.az), std::fabs(s.bz)) > IDX + 50) continue;
    for (int x = cell(std::min(s.ax, s.bx), R); x <= cell(std::max(s.ax, s.bx), R); x++)
      for (int z = cell(std::min(s.az, s.bz), R); z <= cell(std::max(s.az, s.bz), R); z++) rg[key(x, z)].push_back((int)i);
  }
  auto mode = [&](double mx, double mz, double nx, double nz, double eave, double gx, double gz) -> double {
    if (mx * mx + mz * mz > TAG_R * TAG_R) return 0;
    if (!rg.empty()) for (int x = cell(mx - 35, R); x <= cell(mx + 35, R); x++) for (int z = cell(mz - 35, R); z <= cell(mz + 35, R); z++) {
      const auto it = rg.find(key(x, z));
      if (it == rg.end()) continue;
      for (int i : it->second) {
        const Seg& s = roads[i];
        const double dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz;
        const double t = l2 > 1e-4 ? std::max(0.0, std::min(1.0, ((mx - s.ax) * dx + (mz - s.az) * dz) / l2)) : 0;
        const double vx = s.ax + dx * t - mx, vz = s.az + dz * t - mz, d2 = vx * vx + vz * vz;
        if (d2 <= 35 * 35 && d2 > 1e-4 && (nx * vx + nz * vz) / std::sqrt(d2) > 0.3) return 0.2;
      }
    }
    const double need = std::min(eave * 0.85, 18.0);
    int blocked = 0;
    for (double ang : { -0.698, -0.349, 0.0, 0.349, 0.698 }) {
      const double c = std::cos(ang), s = std::sin(ang), dx = nx * c - nz * s, dz = nx * s + nz * c;
      bool hit = false;
      for (double dist : { 10.0, 20.0, 30.0 }) {
        const double px = mx + dx * dist, pz = mz + dz * dist;
        const auto it = bg.find(key(cell(px, B), cell(pz, B)));
        if (it == bg.end()) continue;
        for (int i : it->second) {
          const Box& b = boxes[i];
          if (gx >= b.x0 && gx <= b.x1 && gz >= b.z0 && gz <= b.z1) continue;
          if (b.top >= need && px >= b.x0 && px <= b.x1 && pz >= b.z0 && pz <= b.z1) { hit = true; break; }
        }
        if (hit) break;
      }
      blocked += hit;
    }
    return blocked / 5.0 >= 0.30 ? 0.4 : 0;
  };
  const int parts = 64;
  const size_t tris = nv / 3;
  parallelFor(parts, [&](int part) {
    for (size_t t = tris * part / parts; t < tris * (part + 1) / parts; t++) {
      const size_t v = t * 3;
      const float* n = nor + v * 3;
      if (n[1] > 0.5f || n[1] < -0.5f) continue;
      const double gx = gnd[v * 2], gz = gnd[v * 2 + 1];
      if (gx * gx + gz * gz > TAG_R * TAG_R) continue;
      const double base = std::floor((double)sty[v] + 0.001);
      if (base >= 4) continue;
      const float* q = pos + v * 3;
      const double m = mode(((double)q[0] + q[3] + q[6]) / 3, ((double)q[2] + q[5] + q[8]) / 3, n[0], n[2], std::max(6.0, (double)std::max(q[1], std::max(q[4], q[7]))), gx, gz);
      if (m > 0) sty[v] = sty[v + 1] = sty[v + 2] = (float)(base + m);
    }
  }, CancelToken::none());
}

/** 이어진 정점을 땅 칸마다 끊은 것(viewCells.ts buildingCells) */
struct Cells { std::vector<uint32_t> start, count; std::vector<float> box; };
inline Cells cellsOf(const float* P, const float* G, size_t nV, const float* cx, const float* cz, const float* rad, size_t nB) {
  Cells c;
  std::vector<double> box;
  nV -= nV % 3;
  int key = -1;
  size_t p = 0;
  for (size_t i = 0; i < nV;) {
    const double gx = G[2 * i], gz = G[2 * i + 1];
    size_t k = i + 3;
    while (k < nV && G[2 * k] == gx && G[2 * k + 1] == gz) k += 3;
    const int own = road::cellKey(gx, gz);
    if (c.start.empty() || (own != key && i - c.start.back() >= 300)) { key = own; c.start.push_back((uint32_t)i); for (double v : { 1e300, 1e300, -1e300, -1e300 }) box.push_back(v); }
    double x0 = gx, x1 = gx, z0 = gz, z1 = gz;
    if (p < nB && cx[p] == gx && cz[p] == gz) {
      double r = 0;
      for (; p < nB && cx[p] == gx && cz[p] == gz; p++) r = std::max(r, (double)rad[p]);
      x0 -= r; x1 += r; z0 -= r; z1 += r;
    } else for (size_t v = i; v < k; v++) { x0 = std::min(x0, (double)P[3 * v]); x1 = std::max(x1, (double)P[3 * v]); z0 = std::min(z0, (double)P[3 * v + 2]); z1 = std::max(z1, (double)P[3 * v + 2]); }
    double* o = &box[box.size() - 4];
    o[0] = std::min(o[0], x0); o[1] = std::min(o[1], z0); o[2] = std::max(o[2], x1); o[3] = std::max(o[3], z1);
    i = k;
  }
  for (size_t k = 0; k < c.start.size(); k++) c.count.push_back((uint32_t)((k + 1 < c.start.size() ? c.start[k + 1] : nV) - c.start[k]));
  c.box.assign(box.begin(), box.end());
  return c;
}

} // namespace near_bld

enum { NEAR_VERTS = 1, NEAR_WALLS = 2, NEAR_DETAIL = 4 };

// 입력(8바이트 정렬): u32 'NBB2', 타일 수, 정밀 타일 수, 그 가운데 LOD3 수, 건물 상한(0 = 없음), 할 일(NEAR_*) · f64 lat, lon, 반경, LOD3 거리, LOD2 거리, 벽을 다듬을 거리
//   · f32 × 256 자리 표(building_verts_bake.h)
//   타일마다 i32 z, x, y, 큰길도(0/1) · f64 가장자리 거리 · u32 바이트 수, 0  → 정밀 타일마다 u32 바이트 수 → (8바이트 맞춤) 모든 타일 바이트를 이어서. 타일은 gzip 그대로도 됨
// 출력(4바이트 정렬): u32 × 12 = 푼 건물, 큰길, 남긴 건물, 정밀 건물(전체), 그 가운데 LOD3, 지도 건물 정점, 메시 바이트, 칸 수, 정수 정점 수(0 = 없음), 다듬은 구간 수, 다듬은 정점 수, 0
//   · f64 detailEndM · 메시(buildMergedBuildingsPacked 모양, 정밀 건물까지) · 칸 u32 start, count, f32 × 4 범위 · 정수 정점 i16 × 10, i8 × 4
//   · 다듬은 구간마다 u32 원래 start, count · 다듬은 뒤의 첫 정점 u32 · f32 정점 3, 3, 2, 4, 1. 잘못된 입력은 빈 결과
inline std::vector<uint8_t> buildNearBuildings(const uint8_t* in, size_t len) {
  using namespace near_bld;
  constexpr size_t HEAD = 24 + 48 + 1024;
  uint32_t head[6];
  double at[6];
  if (len < HEAD) return {};
  std::memcpy(head, in, 24);
  std::memcpy(at, in + 24, 48);
  if (head[0] != 0x3242424eu) return {};
  const size_t nT = head[1], nP = head[2], n3 = head[3], cap = head[4];
  const uint32_t todo = head[5];
  std::vector<float> table(256);
  std::memcpy(table.data(), in + 72, 1024);
  const double lat = at[0], lon = at[1], radius = at[2], kz = 111320.0, kx = 111320.0 * std::cos((lat * M_PI) / 180);
  if (!nT || nT > 4096 || nP > 4096 || n3 > nP || len < HEAD + nT * 32 + nP * 4) return {};
  std::vector<TileIn> tiles(nT);
  std::vector<std::pair<const uint8_t*, size_t>> fineIn(nP);
  size_t at0 = HEAD, bytes = 0;
  for (auto& t : tiles) {
    int32_t a[4]; uint32_t n;
    std::memcpy(a, in + at0, 16); std::memcpy(&t.minDist, in + at0 + 16, 8); std::memcpy(&n, in + at0 + 24, 4);
    t.z = a[0]; t.x = a[1]; t.y = a[2]; t.roads = a[3] != 0; t.len = n;
    if (t.z < 0 || t.z > 22) return {};
    bytes += n; at0 += 32;
  }
  for (auto& f : fineIn) { uint32_t n; std::memcpy(&n, in + at0, 4); f.second = n; bytes += n; at0 += 4; }
  at0 = (at0 + 7) & ~(size_t)7;
  if (len < at0 + bytes) return {};
  for (auto& t : tiles) { t.data = in + at0; at0 += t.len; }
  for (auto& f : fineIn) { f.first = in + at0; at0 += f.second; }

  Fine fine;
  fine.tiles.resize(nP);
  // 정밀 타일이 크므로 먼저, 지도 타일과 한 줄로 나눠 함
  std::vector<TileOut> got(nT);
  parallelFor((int)(nP + nT), [&](int i) {
    if (i < (int)nP) { if (!readFine(fineIn[i].first, fineIn[i].second, fine.tiles[i])) fine.tiles[i].nB = 0; return; }
    TileIn& t = tiles[(size_t)i - nP];
    std::vector<uint8_t> raw;
    if (t.len > 2 && t.data[0] == 0x1f && t.data[1] == 0x8b) { raw = gunzipOrCopy(t.data, t.len); t.data = raw.data(); t.len = raw.size(); }
    decodeTile(t, lat, lon, kx, kz, got[(size_t)i - nP]);
  }, CancelToken::none());
  pickFine(fine, n3, lat, lon, kx, kz, at[3], at[4]);
  std::vector<Foot> feet;
  for (const FinePick& p : fine.picks) feet.push_back(p.foot);
  std::vector<Elem> els;
  std::vector<Seg> roads;
  double stopped = -1;
  for (size_t i = 0; i < nT; i++) {
    if (cap && els.size() >= cap) { stopped = tiles[i].minDist; break; }   // 가까운 타일부터 채우고 상한에서 멈춤
    els.insert(els.end(), std::make_move_iterator(got[i].els.begin()), std::make_move_iterator(got[i].els.end()));
    roads.insert(roads.end(), got[i].roads.begin(), got[i].roads.end());
  }
  got.clear();
  const uint32_t decoded = (uint32_t)els.size();
  inferHeights(els);
  dropOverlapping(els, feet, lat, lon, kx, kz);
  dropBuried(els, lat, lon, kx, kz);   // 정밀 건물에 빠진 것은 가려 주지 못하므로 그 다음에

  double end = radius;
  auto clampEnd = [&](double d) { return std::max(1000.0, std::min(radius, d)); };
  if (cap && els.size() > cap) {
    const double kc = 111320.0 * std::max(0.2, std::cos((lat * M_PI) / 180));
    std::vector<std::pair<double, uint32_t>> by(els.size());
    for (size_t i = 0; i < els.size(); i++) by[i] = { std::hypot((els[i].ring[0].lon - lon) * kc, (els[i].ring[0].lat - lat) * kz), (uint32_t)i };
    std::sort(by.begin(), by.end());
    std::vector<Elem> kept;
    kept.reserve(cap);
    for (size_t i = 0; i < cap; i++) kept.push_back(std::move(els[by[i].second]));
    els.swap(kept);
    const double last = by[cap - 1].first;
    end = clampEnd(stopped >= 0 ? std::min(last, stopped) : last);
  } else if (stopped >= 0) end = clampEnd(stopped);

  {   // 땅 칸 순서 — 보이는 쪽만 이어 그리게
    std::vector<std::pair<int, uint32_t>> by(els.size());
    for (size_t i = 0; i < els.size(); i++) {
      double x = 0, z = 0;
      for (const LL& p : els[i].ring) { x += p.lon - lon; z += lat - p.lat; }
      const double n = (double)els[i].ring.size();
      by[i] = { road::cellKey((x / n) * kx, (z / n) * kz), (uint32_t)i };
    }
    std::sort(by.begin(), by.end());
    std::vector<Elem> sorted;
    sorted.reserve(els.size());
    for (const auto& b : by) sorted.push_back(std::move(els[b.second]));
    els.swap(sorted);
  }

  std::vector<double> meta, coords;
  meta.reserve(els.size() * 7);
  for (const Elem& e : els) {
    for (double v : { (double)e.ring.size(), e.h, e.minH, (double)e.styleHint, (double)e.roofHint, e.roofH, e.roofDir }) meta.push_back(v);
    for (const LL& p : e.ring) { coords.push_back(p.lat); coords.push_back(p.lon); }
  }
  std::vector<uint8_t> mesh = buildMergedBuildingsPacked((int)els.size(), lat, lon, radius, meta.data(), coords.data(), coords.size());
  if (mesh.size() >= 16) tagWalls(mesh.data(), mesh.size(), els, roads, lat, lon, kx, kz);
  uint32_t h[4] = {};
  if (mesh.size() >= 16) std::memcpy(h, mesh.data(), 16);
  const uint32_t mapVerts = h[1];
  if (!fine.picks.empty()) { mesh = appendFine(mesh, fine); if (mesh.size() < 16) return {}; std::memcpy(h, mesh.data(), 16); }
  for (auto& t : fine.tiles) std::vector<uint8_t>().swap(t.raw);

  const size_t nB = h[0], nV = h[1];
  Cells cells;
  std::vector<uint8_t> ints, walls;
  std::vector<uint32_t> runs;
  if (nV >= 3) {
    const float *P = (const float*)(mesh.data() + 16), *N = P + nV * 3, *G = N + nV * 3, *W = G + nV * 2, *S = W + nV * 4, *cx = S + nV;
    cells = cellsOf(P, G, nV, cx, cx + nB, cx + nB * 4, nB);
    if (todo & NEAR_VERTS) {
      ints.resize(nV * 24);
      std::vector<size_t> cut{ 0 };
      while (cut.back() < nV) { size_t e = std::min(nV, cut.back() + 32768); while (e < nV && G[2 * e] == G[2 * e - 2] && G[2 * e + 1] == G[2 * e - 1]) e++; cut.push_back(e); }
      std::atomic<bool> ok{ true };
      parallelFor((int)cut.size() - 1, [&](int i) {
        const size_t a = cut[i], n = cut[i + 1] - a;
        if (!packVerts(table.data(), n, P + a * 3, N + a * 3, G + a * 2, W + a * 4, S + a, (int16_t*)ints.data() + a * 10, (int8_t*)ints.data() + nV * 20 + a * 4)) ok = false;
      }, CancelToken::none());
      if (!ok) ints.clear();
    }
    if (todo & NEAR_WALLS) {   // 눈이 가운데(0, 0)일 때의 벽 다듬기 — buildingLayers.ts 와 같은 칸을 같은 순서로
      size_t n = 0;
      for (size_t c = 0; c < cells.start.size(); c++) {
        const float* b = &cells.box[c * 4];
        const double dx = std::max({ (double)b[0], 0.0, -(double)b[2] }), dz = std::max({ (double)b[1], 0.0, -(double)b[3] });
        if (dx * dx + dz * dz < at[5] * at[5]) { runs.push_back(cells.start[c]); runs.push_back(cells.count[c]); n += cells.count[c]; }
      }
      if (n >= 3) {
        const size_t m = runs.size() / 2;
        std::vector<float> src(n * 13);
        std::vector<uint32_t> marks(m), to(m, 0);
        float *p = src.data(), *q = p + n * 3, *g = q + n * 3, *w = g + n * 2, *s = w + n * 4;
        for (size_t k = 0, v = 0; k < m; k++) {
          const size_t a = runs[2 * k], c = runs[2 * k + 1];
          marks[k] = (uint32_t)v;
          std::memcpy(p + v * 3, P + a * 3, c * 12); std::memcpy(q + v * 3, N + a * 3, c * 12); std::memcpy(g + v * 2, G + a * 2, c * 8);
          std::memcpy(w + v * 4, W + a * 4, c * 16); std::memcpy(s + v, S + a, c * 4);
          v += c;
        }
        nearwalls::Refiner r{ p, q, g, w, s, n, 0, 0, (todo & NEAR_DETAIL) != 0, {}, {}, {}, {}, {} };
        r.run(marks, to);
        walls.resize(m * 4 + r.sty.size() * 52);
        uint8_t* o = walls.data();
        const auto put = [&](const void* d, size_t b) { if (b) std::memcpy(o, d, b); o += b; };
        put(to.data(), m * 4);
        for (const auto* a : { &r.pos, &r.nor, &r.gnd, &r.wall, &r.sty }) put(a->data(), a->size() * 4);
      } else runs.clear();
    }
  }
  const size_t nC = cells.start.size(), nR = runs.size() / 2;
  const uint32_t o[12] = { decoded, (uint32_t)roads.size(), (uint32_t)els.size(), (uint32_t)fine.picks.size(), (uint32_t)fine.lod3, mapVerts,
    (uint32_t)mesh.size(), (uint32_t)nC, (uint32_t)(ints.size() / 24), (uint32_t)nR, (uint32_t)((walls.size() - nR * 4) / 52), 0 };
  std::vector<uint8_t> out(56 + mesh.size() + nC * 24 + ints.size() + nR * 8 + walls.size());
  uint8_t* to = out.data();
  const auto put = [&](const void* d, size_t b) { if (b) std::memcpy(to, d, b); to += b; };
  put(o, 48); put(&end, 8); put(mesh.data(), mesh.size());
  put(cells.start.data(), nC * 4); put(cells.count.data(), nC * 4); put(cells.box.data(), nC * 16);
  put(ints.data(), ints.size()); put(runs.data(), nR * 8); put(walls.data(), walls.size());
  return out;
}

} // namespace bake
