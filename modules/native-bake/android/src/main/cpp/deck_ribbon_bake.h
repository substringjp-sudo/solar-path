#pragma once
/**
 * deck_ribbon_bake.h — 고가 · 다리 · 램프 단면(리본) 계산과 도로에 갇힌 구멍 메우기.
 * src/utils/buildings/deckRibbons.ts · deckGores.ts 와 1:1(이름 · 순서 · 상수). 한쪽을 고치면 다른 쪽도 고치고 `deck-mesh` 비교(npm run verify)를 돌립니다.
 * 표면 자료 구조와 읽기(readDeckInput)는 deckMeshNative.ts 의 packDeckInput 과 짝입니다.
 */
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <limits>
#include <memory>
#include <unordered_map>
#include <unordered_set>
#include <vector>
#include "parallel.h"

namespace bake {
namespace deck {

struct XZ { double x, z; };
using Vec = std::vector<double>;
using Bytes = std::vector<uint8_t>;
static constexpr double INF = std::numeric_limits<double>::infinity();

/** V8 Math.hypot 과 같은 식(가장 큰 값으로 나눠 Kahan 합) — JS 결과와 끝자리까지 맞추려고 */
static inline double hypotN(const double* v, int n) {
  double m = 0;
  for (int i = 0; i < n; i++) m = std::max(m, std::fabs(v[i]));
  if (m == 0) return 0;
  double sum = 0, comp = 0;
  for (int i = 0; i < n; i++) {
    const double q = std::fabs(v[i]) / m, add = q * q - comp, pre = sum + add;
    comp = (pre - sum) - add;
    sum = pre;
  }
  return std::sqrt(sum) * m;
}
static inline double hyp(double a, double b) { const double v[2] = {a, b}; return hypotN(v, 2); }
static inline double hyp(double a, double b, double c) { const double v[3] = {a, b, c}; return hypotN(v, 3); }
static inline double dist(XZ p, XZ q) { return hyp(p.x - q.x, p.z - q.z); }
static inline double clampD(double v, double lo, double hi) { return v < lo ? lo : v > hi ? hi : v; }
static inline double mix(double a, double b, double t) { return a + (b - a) * t; }
static inline double smooth(double t) { const double c = clampD(t, 0, 1); return c * c * (3 - 2 * c); }
static inline double roundJs(double v) { return std::floor(v + 0.5); }
static inline int64_t fl(double v) { return (int64_t)std::floor(v); }
static inline double sgn(double v) { return v > 0 ? 1 : v < 0 ? -1 : 0; }

enum { BS_NONE = 0, BS_ARCH, BS_TRUSS, BS_CABLE, BS_SUSPENSION };
enum { LK_OTHER = 0, LK_PLATFORM, LK_NOISE_BARRIER, LK_NOISE_TUNNEL, LK_RETAINING, LK_GUARD, LK_JERSEY, LK_MEMBER, LK_TOWER, LK_SPAN };
enum { PK_OTHER = 0, PK_GANTRY, PK_TOLL };

struct Deck {
  std::vector<XZ> pts;
  Vec t, lifts, abs, banks, depths;
  Bytes pierBlocked;
  XZ a{}, b{};
  double widthM = 0, lanes = 0, layer = 0, landM = 0;
  int bridge = BS_NONE;
  bool viaduct = false, hasLifts = false, hasAbs = false, hasBanks = false, hasDepths = false, hasPierBlocked = false;
  bool oneway = false, yellow = false, ownZ = false, noSidewalk = false, hasPiers = false, depressed = false, isRamp = false, isRail = false;
};
struct Portal { double x, z, dx, dz, widthM, abs; };                                   // abs NaN = 모름
struct PropLine { int kind; double heightM; std::vector<XZ> pts; Vec abs; };             // abs NaN = null
struct PropPoint { double x, z, abs; int kind; double heightM, widthM, yaw; };
struct Ground { std::vector<XZ> pts; Vec elev; double widthM = 0; bool hasElev = false; };
struct Input {
  std::vector<Deck> decks;
  std::vector<Portal> portals;
  std::vector<PropLine> lines;
  std::vector<PropPoint> points;
  std::vector<Ground> ground;
  bool packed = true;
};

/** packDeckInput(deckMeshNative.ts)이 쓴 double 줄을 읽습니다. 길이가 맞지 않으면 false */
static inline bool readDeckInput(const double* d, size_t len, Input& in) {
  size_t i = 0;
  bool ok = true;
  auto next = [&]() -> double { if (i >= len) { ok = false; return 0; } return d[i++]; };
  auto count = [&]() -> size_t { const double v = next(); if (!(v >= 0) || v > (double)len) { ok = false; return 0; } return (size_t)v; };
  auto nums = [&](size_t n, Vec& out) { if (!ok || i + n > len) { ok = false; return; } out.assign(d + i, d + i + n); i += n; };
  auto points = [&](size_t n, std::vector<XZ>& out) {
    if (!ok || i + n * 2 > len) { ok = false; return; }
    out.resize(n);
    for (size_t k = 0; k < n; k++) { out[k] = {d[i], d[i + 1]}; i += 2; }
  };
  const double format = next();   // 1 = 실수 메시(점검용), 2 = 그리는 정수 정점
  if (format != 1 && format != 2) return false;
  in.packed = format == 2;
  const size_t nDeck = count(), nPortal = count(), nLine = count(), nPoint = count(), nGround = count();
  if (!ok) return false;
  in.decks.resize(nDeck);
  for (Deck& k : in.decks) {
    const size_t n = count();
    const int f = (int)next();
    k.widthM = next(); k.lanes = next(); k.layer = next(); k.landM = next();
    k.a.x = next(); k.a.z = next(); k.b.x = next(); k.b.z = next();
    k.bridge = (int)next();
    const size_t nb = count();
    k.viaduct = f & 1; k.oneway = f & 2; k.yellow = f & 4; k.ownZ = f & 8; k.noSidewalk = f & 16; k.hasPiers = f & 32;
    k.depressed = f & 64; k.isRamp = f & 128; k.isRail = f & 256;
    k.hasLifts = f & 512; k.hasAbs = f & 1024; k.hasBanks = f & 2048; k.hasDepths = f & 4096; k.hasPierBlocked = f & 8192;
    points(n, k.pts); nums(n, k.t);
    if (k.hasLifts) nums(n, k.lifts);
    if (k.hasAbs) nums(n, k.abs);
    if (k.hasBanks) nums(n, k.banks);
    if (k.hasDepths) nums(n, k.depths);
    k.pierBlocked.resize(nb);
    for (size_t q = 0; q < nb; q++) k.pierBlocked[q] = next() != 0;
    if (!ok) return false;
  }
  in.portals.resize(nPortal);
  for (Portal& p : in.portals) { p.x = next(); p.z = next(); p.dx = next(); p.dz = next(); p.widthM = next(); p.abs = next(); }
  in.lines.resize(nLine);
  for (PropLine& l : in.lines) { l.kind = (int)next(); l.heightM = next(); const size_t n = count(); points(n, l.pts); nums(n, l.abs); if (!ok) return false; }
  in.points.resize(nPoint);
  for (PropPoint& p : in.points) { p.x = next(); p.z = next(); p.abs = next(); p.kind = (int)next(); p.heightM = next(); p.widthM = next(); p.yaw = next(); }
  in.ground.resize(nGround);
  for (Ground& g : in.ground) { const size_t n = count(); g.widthM = next(); g.hasElev = next() != 0; points(n, g.pts); if (g.hasElev) nums(n, g.elev); if (!ok) return false; }
  return ok && i == len;
}

// ─────────────────────────── deckRibbons.ts ───────────────────────────
static constexpr double ROAD_SIDEWALK_M = 3.5;
static constexpr double NODE_XZ_M = 2.5, NODE_Z_M = 2.2, PAIR_DOT = -0.7, FINE_REACH_M = 60, FINE_M = 3, COARSE_M = 12, TAPER_M = 18;
static constexpr double LEVEL_M = 1, CONFORM_M = 6, TUCK_M = 0.05, EASE_GRADE = 0.08, CROSS_GRADE = 0.05, GORE_M = 2.5, BESIDE_M = 7, NOSE_M = 1;

struct Half { bool joined = false; Vec w; };
struct Ribbon {
  int n = 0;
  std::vector<XZ> pts, side;
  Vec t, lifts, abs, banks, along, road;
  bool hasLifts = false, hasAbs = false, hasBanks = false;
  Half half[2];
  Bytes open[2], buried, near, beside[2];
  std::vector<float> fix;
  void clearMarks() {
    for (int q = 0; q < 2; q++) { open[q].assign(n, 0); beside[q].assign(n, 0); }
    buried.assign(n, 0); near.assign(n, 0); fix.assign((size_t)n * 3, 0.f);
  }
};
using Ribbons = std::vector<std::unique_ptr<Ribbon>>;

struct End { int deck = -1; bool start = false; double tx = 0, tz = 0; End* mate = nullptr; };
struct Ends {
  std::vector<std::array<std::unique_ptr<End>, 2>> of;
  std::vector<std::vector<End*>> nodes;
};

static inline XZ bisector(double ax, double az, double bx, double bz) {
  double tx = ax + bx, tz = az + bz;
  const double l = hyp(tx, tz);
  if (l < 1e-3) { tx = ax; tz = az; } else { tx /= l; tz /= l; }
  const double k = 1 / std::max(0.6, l * 0.5);
  return {-tz * k, tx * k};
}
static inline int64_t cell2(int64_t x, int64_t z) { return (x + 1048576) * 2097152 + z + 1048576; }
static inline bool usable(const Deck& d) { return !d.depressed && d.layer >= 0; }

static inline void pairEnds(const std::vector<Deck>& decks, Ends& out) {
  out.of.resize(decks.size());
  struct Node { double x, z, e; std::vector<End*> list; };
  std::vector<Node> nodes;
  std::unordered_map<int64_t, std::vector<int>> grid;
  for (size_t di = 0; di < decks.size(); di++) {
    const Deck& d = decks[di];
    const int n = (int)d.pts.size();
    if (n < 2 || !usable(d)) continue;
    for (int si = 0; si < 2; si++) {
      const bool start = si == 0;
      const XZ p = d.pts[start ? 0 : n - 1], q = d.pts[start ? 1 : n - 2];
      const double l = hyp(q.x - p.x, q.z - p.z);
      if (l < 1e-3) continue;
      auto end = std::make_unique<End>();
      end->deck = (int)di; end->start = start; end->tx = (q.x - p.x) / l; end->tz = (q.z - p.z) / l;
      End* ep = end.get();
      out.of[di][start ? 0 : 1] = std::move(end);
      const double e = d.hasAbs ? d.abs[start ? 0 : n - 1] : d.hasLifts ? d.lifts[start ? 0 : n - 1] : 0;
      const int64_t cx = fl(p.x / 4), cz = fl(p.z / 4);
      int hit = -1;
      for (int i = -1; i <= 1 && hit < 0; i++) for (int j = -1; j <= 1 && hit < 0; j++) {
        auto it = grid.find(cell2(cx + i, cz + j));
        if (it == grid.end()) continue;
        for (int k : it->second) {
          const Node& o = nodes[k];
          if (hyp(o.x - p.x, o.z - p.z) <= NODE_XZ_M && std::fabs(o.e - e) <= NODE_Z_M) { hit = k; break; }
        }
      }
      if (hit < 0) { hit = (int)nodes.size(); nodes.push_back({p.x, p.z, e, {}}); grid[cell2(cx, cz)].push_back(hit); }
      nodes[hit].list.push_back(ep);
    }
  }
  for (Node& nd : nodes) {
    std::vector<End*> free = nd.list;
    while (free.size() >= 2) {
      End *ba = nullptr, *bb = nullptr;
      double score = INF;
      for (size_t i = 0; i < free.size(); i++) for (size_t j = i + 1; j < free.size(); j++) {
        End *a = free[i], *b = free[j];
        if (a->deck == b->deck) continue;
        const double dot = a->tx * b->tx + a->tz * b->tz;
        if (dot > (nd.list.size() == 2 ? 0 : PAIR_DOT)) continue;
        const double wa = decks[a->deck].widthM, wb = decks[b->deck].widthM;
        const double s = dot + 0.4 * std::fabs(wa - wb) / std::max(wa, wb) - 0.004 * std::min(wa, wb);
        if (s < score) { score = s; ba = a; bb = b; }
      }
      if (!ba) break;
      ba->mate = bb; bb->mate = ba;
      free.erase(std::remove_if(free.begin(), free.end(), [&](End* e) { return e == ba || e == bb; }), free.end());
    }
    out.nodes.push_back(std::move(nd.list));
  }
}

struct AABB { double x0, x1, z0, z1; };
static constexpr double TWIN_LEVEL_M = 1.2;

/** 점 p 에서 옆으로 나란한 다른 상판의 중심선까지 거리(+ · − 쪽). 없으면 0 */
static inline void sideGap(const std::vector<Deck>& decks, const std::vector<AABB>& boxes, int self, XZ p, XZ m, bool hasY, double y, double& plus, double& minus) {
  plus = minus = 0;
  const Deck& me = decks[self];
  if (me.isRamp) return;
  for (size_t idx = 0; idx < decks.size(); idx++) {
    const Deck& o = decks[idx];
    if ((int)idx == self || o.depressed || o.isRamp) continue;
    const double reach = (me.widthM + o.widthM) * 0.5 + 8;
    const AABB& b = boxes[idx];
    if (p.x < b.x0 - reach || p.x > b.x1 + reach || p.z < b.z0 - reach || p.z > b.z1 + reach) continue;
    for (size_t k = 1; k < o.pts.size(); k++) {
      const XZ a = o.pts[k - 1];
      const double ex = o.pts[k].x - a.x, ez = o.pts[k].z - a.z, l = hyp(ex, ez);
      if (l < 1e-3) continue;
      const double det = m.z * ex - m.x * ez;
      if (std::fabs(det) < 0.94 * l) continue;
      const double ax = a.x - p.x, az = a.z - p.z, u = (az * ex - ax * ez) / det, v = (m.x * az - m.z * ax) / det;
      if (v < 0 || v > 1 || std::fabs(u) > reach || std::fabs(u) < 2) continue;
      if (hasY && o.hasAbs && std::fabs(o.abs[k - 1] + (o.abs[k] - o.abs[k - 1]) * v - y) > TWIN_LEVEL_M) continue;
      if (u > 0) plus = plus == 0 ? u : std::min(plus, u); else minus = minus == 0 ? -u : std::min(minus, -u);
    }
  }
}

/** 겹침을 볼 도로 한 줄: 상판 리본, 또는 높이를 아는 땅 도로 */
struct Strip {
  bool live = false, ground = false;
  int n = 0;
  const XZ* pts = nullptr;
  const double *abs = nullptr, *lifts = nullptr, *banks = nullptr;
  Vec cover[2];
  double widthM = 0;
  double height(int k) const { return abs ? abs[k] : lifts ? lifts[k] : 0; }
};
static inline Strip stripOf(const Ribbon& r, double widthM) {
  Strip s;
  s.live = true; s.n = r.n; s.pts = r.pts.data(); s.widthM = widthM;
  s.abs = r.hasAbs ? r.abs.data() : nullptr; s.lifts = r.hasLifts ? r.lifts.data() : nullptr; s.banks = r.hasBanks ? r.banks.data() : nullptr;
  s.cover[0] = r.road; s.cover[1] = r.road;
  return s;
}

/** cut 이 선 마디를 NOSE_M 간격으로 나눈 새 리본. 폭은 틈을 메우기 전(base)에서 다시 시작 */
static inline std::unique_ptr<Ribbon> refine(const Ribbon& r, const std::array<Vec, 2>& base, const Bytes& cut) {
  std::vector<int> from{0};
  Vec f{0};
  for (int k = 1; k < r.n; k++) {
    const int c = cut[k] ? (int)std::max(1.0, std::ceil((r.along[k] - r.along[k - 1]) / NOSE_M - 0.01)) : 1;
    for (int i = 1; i <= c; i++) { from.push_back(i == c ? k : k - 1); f.push_back(i == c ? 0 : (double)i / c); }
  }
  const int n = (int)from.size();
  auto num = [&](const Vec& a) { Vec o(n); for (int i = 0; i < n; i++) o[i] = f[i] != 0 ? mix(a[from[i]], a[from[i] + 1], f[i]) : a[from[i]]; return o; };
  auto xz = [&](const std::vector<XZ>& a) {
    std::vector<XZ> o(n);
    for (int i = 0; i < n; i++) { const int k = from[i]; o[i] = f[i] != 0 ? XZ{mix(a[k].x, a[k + 1].x, f[i]), mix(a[k].z, a[k + 1].z, f[i])} : a[k]; }
    return o;
  };
  auto out = std::make_unique<Ribbon>();
  out->n = n; out->pts = xz(r.pts); out->t = num(r.t); out->along = num(r.along); out->side = xz(r.side); out->road = num(r.road);
  out->hasLifts = r.hasLifts; out->hasAbs = r.hasAbs; out->hasBanks = r.hasBanks;
  if (r.hasLifts) out->lifts = num(r.lifts);
  if (r.hasAbs) out->abs = num(r.abs);
  if (r.hasBanks) out->banks = num(r.banks);
  for (int q = 0; q < 2; q++) { out->half[q].joined = r.half[q].joined; out->half[q].w = num(base[q]); }
  out->clearMarks();
  return out;
}

/** 높이 맞춤(fix)을 가로로는 CROSS_GRADE, 길을 따라서는 EASE_GRADE 보다 가파르지 않게 폄 */
static inline void ease(Ribbons& ribbons, const Ends& ends, const std::vector<Bytes>& under) {
  std::vector<std::array<std::vector<float>, 2>> parts(ribbons.size());
  std::vector<int> todo;
  for (size_t di = 0; di < ribbons.size(); di++) if (Ribbon* r = ribbons[di].get()) {
    bool any = false;
    for (int s = 0; s < 2; s++) {
      parts[di][s].resize(r->fix.size());
      for (size_t i = 0; i < r->fix.size(); i++) { parts[di][s][i] = (float)std::max(0.0, (s ? -1.0 : 1.0) * (double)r->fix[i]); any |= r->fix[i] != 0; }
    }
    if (any) todo.push_back((int)di);
  }
  auto across = [](const Ribbon& r, std::vector<float>& v) {
    for (int k = 0; k < r.n; k++) {
      const int a = k * 3;
      const double l = r.half[0].w[k] * CROSS_GRADE, h = r.half[1].w[k] * CROSS_GRADE;
      v[a + 1] = (float)std::max({(double)v[a + 1], (double)v[a] - l, (double)v[a + 2] - h});
      v[a] = (float)std::max((double)v[a], (double)v[a + 1] - l);
      v[a + 2] = (float)std::max((double)v[a + 2], (double)v[a + 1] - h);
    }
  };
  auto spread = [](const Ribbon& r, std::vector<float>& v, int q) {
    for (int k = 1; k < r.n; k++) v[k * 3 + q] = (float)std::max((double)v[k * 3 + q], (double)v[(k - 1) * 3 + q] - EASE_GRADE * (r.along[k] - r.along[k - 1]));
    for (int k = r.n - 2; k >= 0; k--) v[k * 3 + q] = (float)std::max((double)v[k * 3 + q], (double)v[(k + 1) * 3 + q] - EASE_GRADE * (r.along[k + 1] - r.along[k]));
  };
  Bytes queued(ribbons.size(), 0);
  while (!todo.empty()) {
    std::vector<int> next;
    std::fill(queued.begin(), queued.end(), 0);
    for (int di : todo) for (auto& v : parts[di]) { across(*ribbons[di], v); for (int q = 0; q < 3; q++) spread(*ribbons[di], v, q); }
    for (int di : todo) for (const auto& ep : ends.of[di]) {
      const End* e = ep.get();
      const End* m = e ? e->mate : nullptr;
      const Ribbon* o = m ? ribbons[m->deck].get() : nullptr;
      if (!o) continue;
      const Ribbon& r = *ribbons[di];
      const int a = e->start ? 0 : r.n - 1, b = m->start ? 0 : o->n - 1;
      for (int s = 0; s < 2; s++) for (int q = 0; q < 3; q++) {
        const int p = b * 3 + (e->start == m->start ? 2 - q : q);
        const float v = parts[di][s][a * 3 + q];
        if ((double)v > (double)parts[m->deck][s][p] + 0.01) { parts[m->deck][s][p] = v; if (!queued[m->deck]) { queued[m->deck] = 1; next.push_back(m->deck); } }
      }
    }
    todo.swap(next);
  }
  for (size_t di = 0; di < ribbons.size(); di++) if (Ribbon* r = ribbons[di].get()) for (size_t i = 0; i < r->fix.size(); i++) {
    const double v = (double)parts[di][0][i] - (double)parts[di][1][i];
    r->fix[i] = (float)(under[di][i] ? std::min(v, (double)r->fix[i]) : v);
  }
}

static inline bool resolveOverlaps(Ribbons& ribbons, const std::vector<Deck>& decks, const Ends& ends, const std::vector<Ground>& ground, const CancelToken& cancel) {
  static constexpr double CELL = 12;
  const size_t nd = ribbons.size();
  std::vector<std::array<Vec, 2>> base(nd);
  std::vector<Strip> strips(nd);
  AABB box{INF, -INF, INF, -INF};
  double deckHalf = 0;
  for (size_t i = 0; i < nd; i++) {
    deckHalf = std::max(deckHalf, decks[i].widthM * 0.5);
    const Ribbon* r = ribbons[i].get();
    if (!r) continue;
    base[i] = {r->half[0].w, r->half[1].w};
    strips[i] = stripOf(*r, decks[i].widthM);
    for (const XZ& p : r->pts) { box.x0 = std::min(box.x0, p.x); box.x1 = std::max(box.x1, p.x); box.z0 = std::min(box.z0, p.z); box.z1 = std::max(box.z1, p.z); }
  }
  for (const Ground& g : ground) {
    if (!g.hasElev) continue;
    const double m = deckHalf + g.widthM * 0.5 + ROAD_SIDEWALK_M + BESIDE_M;
    bool in = false;
    for (size_t k = 1; k < g.pts.size() && !in; k++) {
      const XZ a = g.pts[k - 1], b = g.pts[k];
      in = std::max(a.x, b.x) > box.x0 - m && std::min(a.x, b.x) < box.x1 + m && std::max(a.z, b.z) > box.z0 - m && std::min(a.z, b.z) < box.z1 + m;
    }
    if (!in) continue;
    Strip s;
    s.live = s.ground = true; s.n = (int)g.pts.size(); s.pts = g.pts.data(); s.abs = g.elev.data(); s.widthM = g.widthM;
    s.cover[0].assign(g.pts.size(), g.widthM * 0.5); s.cover[1] = s.cover[0];
    strips.push_back(std::move(s));
  }

  std::unordered_map<int64_t, std::vector<int>> grid;
  auto key = [](double x, double z) { return (fl(x / CELL) + 4096) * 8192 + fl(z / CELL) + 4096; };
  struct Seg { int di, k; double x, z, tx, tz, l; };
  std::vector<Seg> segs;
  auto enter = [&](int di) {
    const Strip& r = strips[di];
    if (!r.live) return;
    for (int k = 1; k < r.n; k++) {
      const XZ a = r.pts[k - 1], b = r.pts[k];
      const double w = r.widthM * 0.5 + CONFORM_M, l = hyp(b.x - a.x, b.z - a.z);
      const int id = (int)segs.size();
      segs.push_back({di, k, a.x, a.z, l != 0 ? (b.x - a.x) / l : 0, l != 0 ? (b.z - a.z) / l : 0, l});
      const int64_t x1 = fl((std::max(a.x, b.x) + w) / CELL), z0 = fl((std::min(a.z, b.z) - w) / CELL), z1 = fl((std::max(a.z, b.z) + w) / CELL);
      for (int64_t x = fl((std::min(a.x, b.x) - w) / CELL); x <= x1; x++) for (int64_t z = z0; z <= z1; z++) {
        const int64_t q = (x + 4096) * 8192 + z + 4096;
        if (r.ground) { auto it = grid.find(q); if (it != grid.end()) it->second.push_back(id); } else grid[q].push_back(id);
      }
    }
  };
  for (size_t di = 0; di < strips.size(); di++) enter((int)di);
  if (cancel.isCancelled()) return false;
  double farM = 0;
  for (const Strip& s : strips) farM = std::max(farM, s.live ? s.widthM * 0.5 : 0);
  farM = farM + 2 * GORE_M + BESIDE_M;
  auto wins = [&](int a, int b) {
    const double d = strips[a].widthM - strips[b].widthM;
    return std::fabs(d) > 0.1 ? d > 0 : strips[a].ground != strips[b].ground ? strips[a].ground : a < b;
  };

  // 상판마다 못 본 척할 도로: 짝 + 그 끝에서 곧게 이어지는 땅 도로
  std::vector<std::vector<int>> mates(nd);
  {
    struct Near { int i; XZ c, q; };
    std::unordered_map<int64_t, std::vector<Near>> near;
    for (size_t i = nd; i < strips.size(); i++) {
      const Strip& g = strips[i];
      for (int s = 0; s < 2; s++) { const XZ c = g.pts[s ? g.n - 1 : 0], q = g.pts[s ? g.n - 2 : 1]; near[cell2(fl(c.x / 2), fl(c.z / 2))].push_back({(int)i, c, q}); }
    }
    for (size_t di = 0; di < nd; di++) if (const Ribbon* r = ribbons[di].get()) {
      for (const auto& e : ends.of[di]) if (e && e->mate) mates[di].push_back(e->mate->deck);
      for (const auto& e : ends.of[di]) {
        if (!e) continue;
        const XZ p = r->pts[e->start ? 0 : r->n - 1];
        const int64_t cx = fl(p.x / 2), cz = fl(p.z / 2);
        for (int64_t x = cx - 1; x <= cx + 1; x++) for (int64_t z = cz - 1; z <= cz + 1; z++) {
          auto it = near.find(cell2(x, z));
          if (it == near.end()) continue;
          for (const Near& g : it->second) {
            const double l = hyp(g.q.x - g.c.x, g.q.z - g.c.z);
            if (hyp(g.c.x - p.x, g.c.z - p.z) < 1 && l > 1e-3 && ((g.q.x - g.c.x) * e->tx + (g.q.z - g.c.z) * e->tz) / l < PAIR_DOT) mates[di].push_back(g.i);
          }
        }
      }
    }
  }
  auto isMate = [&](int di, int oi) { const auto& m = mates[di]; return std::find(m.begin(), m.end(), oi) != m.end(); };

  struct Hit { double depth, top; };
  auto over = [&](double x, double z, double y, int self, bool onlyWinner, double reach) -> Hit {
    double depth = -INF, top = 0;
    auto it = grid.find(key(x, z));
    if (it != grid.end()) for (int id : it->second) {
      const Seg& c = segs[id];
      const double dx = x - c.x, dz = z - c.z, s = dx * c.tx + dz * c.tz;
      if (c.l < 1e-3 || s < -farM || s > c.l + farM) continue;
      double cross = dz * c.tx - dx * c.tz, u = s / c.l;
      if (std::fabs(cross) > farM) continue;
      const int oi = c.di, k = c.k;
      if (oi == self || isMate(self, oi) || (onlyWinner && !wins(oi, self))) continue;
      const Strip& o = strips[oi];
      if (u < 0 || u > 1) {
        if (u < 0 ? k > 1 : k < o.n - 1) cross = sgn(cross) * hyp(cross, u < 0 ? s : s - c.l); else if (u < -0.01 || u > 1.01) continue;
        u = u < 0 ? 0 : 1;
      }
      const Vec& cover = o.cover[cross > 0 ? 1 : 0];
      const double inside = mix(cover[k - 1], cover[k], u) - std::fabs(cross);
      if (inside < reach || inside <= depth) continue;
      const double bank = o.banks ? mix(o.banks[k - 1], o.banks[k], u) : 0;
      const double h = mix(o.height(k - 1), o.height(k), u) + cross * std::sin(bank);
      if (std::fabs(h - y) > LEVEL_M) continue;
      depth = inside; top = h;
    }
    return {depth, top};
  };
  struct P3 { double x, z, y; };
  auto at = [&](const Ribbon& r, int k, double off) -> P3 {
    const double h = r.hasAbs ? r.abs[k] : r.hasLifts ? r.lifts[k] : 0;
    return {r.pts[k].x + r.side[k].x * off, r.pts[k].z + r.side[k].z * off, h + off * std::sin(r.hasBanks ? r.banks[k] : 0)};
  };
  auto markNear = [&](int di) {
    Ribbon& r = *ribbons[di];
    std::unordered_map<int64_t, uint8_t> seen;
    for (int k = 0; k < r.n; k++) for (double off : {-r.half[0].w[k] - 0.2, 0.0, r.half[1].w[k] + 0.2}) {
      const int64_t c = key(r.pts[k].x + r.side[k].x * off, r.pts[k].z + r.side[k].z * off);
      auto ins = seen.emplace(c, 0);
      if (ins.second) {
        auto it = grid.find(c);
        if (it != grid.end()) for (int id : it->second) if (segs[id].di != di && !isMate(di, segs[id].di)) { ins.first->second = 1; break; }
      }
      r.near[k] |= ins.first->second;
    }
  };
  std::vector<std::array<Bytes, 2>> gore(nd);
  auto widen = [&](int di) {
    Ribbon& r = *ribbons[di];
    gore[di] = {Bytes(r.n, 0), Bytes(r.n, 0)};
    for (int q = 0; q < 2; q++) {
      if (r.half[q].joined) continue;
      const double sg = q ? 1 : -1;
      for (int k = 0; k < r.n; k++) {
        if (!r.near[k]) continue;
        const P3 e = at(r, k, sg * r.road[k]);
        if (r.half[q].w[k] > r.road[k] && over(e.x, e.z, e.y, di, true, 0).depth > 0) { r.half[q].w[k] = r.road[k]; continue; }
        const double w0 = r.half[q].w[k];
        double w = w0;
        for (int i = 0; i < 3; i++) {
          const P3 p = at(r, k, sg * w);
          const Hit hit = over(p.x, p.z, p.y, di, true, -GORE_M);
          if (hit.depth <= -GORE_M || hit.depth >= 0 || std::fabs(hit.top - p.y) > LEVEL_M) break;
          const P3 o = at(r, k, sg * (w + 0.2));
          if (over(o.x, o.z, o.y, di, true, -GORE_M).depth <= hit.depth) break;
          w += 0.1 - hit.depth;
        }
        if (w == w0) continue;
        gore[di][q][k] = 1;
        r.half[q].w[k] = w;
        strips[di].cover[q][k] = w;
      }
    }
  };
  std::vector<Bytes> under(nd);
  auto settle = [&](int di) {
    Ribbon& r = *ribbons[di];
    under[di].assign((size_t)r.n * 3, 0);
    Bytes inside(r.n, 0);
    for (int k = 0; k < r.n; k++) {
      if (!r.near[k]) continue;
      const double offs[3] = {-r.half[0].w[k], 0, r.half[1].w[k]};
      bool all = true;
      for (int q = 0; q < 3; q++) {
        const P3 p = at(r, k, offs[q]);
        const Hit hit = over(p.x, p.z, p.y, di, true, -CONFORM_M);
        if (hit.depth <= -CONFORM_M) { all = false; continue; }
        r.fix[k * 3 + q] = (float)((hit.top - TUCK_M - p.y) * smooth((hit.depth + CONFORM_M) / CONFORM_M));
        if (hit.depth >= 0) under[di][k * 3 + q] = 1;
        if (hit.depth < 0.15) all = false;
      }
      inside[k] = all ? 1 : 0;
    }
    for (int k = 1; k < r.n; k++) {
      r.buried[k] = inside[k - 1] & inside[k];
      for (int q = 0; q < 2; q++) {
        if (r.half[q].joined || (!r.near[k - 1] && !r.near[k])) continue;
        const double sg = q ? 1 : -1;
        const P3 a = at(r, k - 1, sg * r.half[q].w[k - 1]), b = at(r, k, sg * r.half[q].w[k]);
        const Hit hit = over((a.x + b.x) / 2, (a.z + b.z) / 2, (a.y + b.y) / 2, di, false, -BESIDE_M);
        if (hit.depth > 0) r.open[q][k] = 1;
        if (hit.depth > -BESIDE_M) r.beside[q][k] = 1;
      }
    }
  };
  std::vector<int> live;
  for (size_t i = 0; i < nd; i++) if (ribbons[i]) live.push_back((int)i);
  for (int di : live) markNear(di);
  for (int di : live) widen(di);
  if (cancel.isCancelled()) return false;
  for (int di : live) settle(di);
  if (cancel.isCancelled()) return false;

  std::vector<int> again;
  for (int di : live) {
    const Ribbon& r = *ribbons[di];
    Bytes cut(r.n + 1, 0);
    bool any = false;
    for (int q = 0; q < 2; q++) for (int k = 1; k < r.n; k++) {
      if (gore[di][q][k] != gore[di][q][k - 1]) { cut[k] = 1; any = true; }
      if (k + 1 < r.n && r.open[q][k] != r.open[q][k + 1]) { cut[k] = cut[k + 1] = 1; any = true; }
    }
    if (!any) continue;
    auto next = refine(r, base[di], cut);
    if (next->n == r.n) continue;
    ribbons[di] = std::move(next);
    strips[di] = stripOf(*ribbons[di], decks[di].widthM);
    again.push_back(di);
  }
  if (!again.empty()) {
    grid.clear(); segs.clear();
    for (size_t di = 0; di < strips.size(); di++) enter((int)di);
    for (int di : again) markNear(di);
    for (int di : again) widen(di);
    for (int di : again) settle(di);
  }
  if (cancel.isCancelled()) return false;
  ease(ribbons, ends, under);
  return true;
}

/** 상판마다 한 줄기 리본. 못 만드는 상판은 null. 취소되면 false */
static inline bool buildDeckRibbons(const Input& in, Ribbons& ribbons, const CancelToken& cancel) {
  const auto& decks = in.decks;
  Ends ends;
  pairEnds(decks, ends);
  std::unordered_set<const End*> crowded;
  for (const auto& list : ends.nodes) if (list.size() > 2) for (const End* e : list) crowded.insert(e);
  std::vector<AABB> boxes(decks.size());
  for (size_t i = 0; i < decks.size(); i++) {
    AABB b{INF, -INF, INF, -INF};
    for (const XZ& p : decks[i].pts) { b.x0 = std::min(b.x0, p.x); b.x1 = std::max(b.x1, p.x); b.z0 = std::min(b.z0, p.z); b.z1 = std::max(b.z1, p.z); }
    boxes[i] = b;
  }
  ribbons.clear();
  ribbons.resize(decks.size());
  for (size_t di = 0; di < decks.size(); di++) {
    if ((di & 31) == 0 && cancel.isCancelled()) return false;
    const Deck& d = decks[di];
    if (d.pts.size() < 2 || !usable(d)) continue;
    Vec raw{0};
    for (size_t k = 1; k < d.pts.size(); k++) raw.push_back(raw[k - 1] + hyp(d.pts[k].x - d.pts[k - 1].x, d.pts[k].z - d.pts[k - 1].z));
    const double len = raw.back();
    if (len < 0.2) continue;
    const bool head = ends.of[di][0] && crowded.count(ends.of[di][0].get()), tail = ends.of[di][1] && crowded.count(ends.of[di][1].get());
    auto rp = std::make_unique<Ribbon>();
    Ribbon& r = *rp;
    r.hasLifts = d.hasLifts; r.hasAbs = d.hasAbs; r.hasBanks = d.hasBanks;
    auto add = [&](size_t k, double f) {
      auto L = [&](const Vec& a) { return f <= 0 ? a[k - 1] : f >= 1 ? a[k] : mix(a[k - 1], a[k], f); };
      r.pts.push_back({mix(d.pts[k - 1].x, d.pts[k].x, f), mix(d.pts[k - 1].z, d.pts[k].z, f)});
      r.t.push_back(L(d.t)); r.along.push_back(L(raw));
      if (d.hasLifts) r.lifts.push_back(L(d.lifts));
      if (d.hasAbs) r.abs.push_back(L(d.abs));
      if (d.hasBanks) r.banks.push_back(L(d.banks));
    };
    add(1, 0);
    for (size_t k = 1; k < d.pts.size(); k++) {
      const double l = raw[k] - raw[k - 1];
      if (l < 1e-3) continue;
      const bool near = (head && raw[k - 1] < FINE_REACH_M) || (tail && len - raw[k] < FINE_REACH_M);
      const int m = (int)std::max(1.0, std::ceil(l / (near ? FINE_M : COARSE_M) - 0.01));
      for (int q = 1; q <= m; q++) add(k, (double)q / m);
    }
    const int n = r.n = (int)r.pts.size();
    r.side.resize(n);
    for (int k = 0; k < n; k++) {
      const XZ p = r.pts[std::max(0, k - 1)], c = r.pts[k], q = r.pts[std::min(n - 1, k + 1)];
      double ax = c.x - p.x, az = c.z - p.z, bx = q.x - c.x, bz = q.z - c.z;
      const double la = hyp(ax, az), lb = hyp(bx, bz);
      if (la > 1e-6) { ax /= la; az /= la; } else { ax = bx / lb; az = bz / lb; }
      if (lb > 1e-6) { bx /= lb; bz /= lb; } else { bx = ax; bz = az; }
      r.side[k] = bisector(ax, az, bx, bz);
    }
    const double walk = d.noSidewalk ? 0 : ROAD_SIDEWALK_M, h = d.widthM * 0.5;
    Vec gaps[2] = {Vec(n), Vec(n)};   // [− 쪽, + 쪽]
    for (int k = 0; k < n; k++) sideGap(decks, boxes, (int)di, r.pts[k], r.side[k], r.hasAbs, r.hasAbs ? r.abs[k] : 0, gaps[1][k], gaps[0][k]);
    for (int q = 0; q < 2; q++) {
      const Vec& g = gaps[q];
      const auto cnt = std::count_if(g.begin(), g.end(), [](double v) { return v > 0; });
      Half& H = r.half[q];
      H.joined = (double)cnt > n * 0.5;
      if (!H.joined) { H.w.assign(n, h + walk); continue; }
      double last = *std::find_if(g.begin(), g.end(), [](double v) { return v > 0; });
      H.w.resize(n);
      for (int k = 0; k < n; k++) { if (g[k] > 0) last = g[k]; H.w[k] = last * 0.5; }
    }
    r.road.assign(n, h);
    r.clearMarks();
    ribbons[di] = std::move(rp);
  }

  struct Taper { Ribbon* r; bool start; double T, roadT, sideT[2]; };
  std::vector<Taper> tapers;
  for (const auto& pair : ends.of) for (const auto& ap : pair) {
    const End* a = ap.get();
    const End* b = a ? a->mate : nullptr;
    if (!a || !b || a->deck > b->deck) continue;
    Ribbon *ra = ribbons[a->deck].get(), *rb = ribbons[b->deck].get();
    if (!ra || !rb) continue;
    const int ia = a->start ? 0 : ra->n - 1, ib = b->start ? 0 : rb->n - 1;
    const XZ s = a->start ? bisector(-b->tx, -b->tz, a->tx, a->tz) : bisector(-a->tx, -a->tz, b->tx, b->tz);
    const double flip = a->start == b->start ? -1 : 1;
    ra->side[ia] = s;
    rb->side[ib] = {s.x * flip, s.z * flip};
    const XZ c{(ra->pts[ia].x + rb->pts[ib].x) / 2, (ra->pts[ia].z + rb->pts[ib].z) / 2};
    ra->pts[ia] = c; rb->pts[ib] = c;
    auto share = [&](Vec& xa, Vec& xb, bool have, double sign) {
      if (!have) return;
      const double v = (xa[ia] + sign * xb[ib]) / 2;
      xa[ia] = v; xb[ib] = sign * v;
    };
    share(ra->abs, rb->abs, ra->hasAbs && rb->hasAbs, 1);
    share(ra->lifts, rb->lifts, ra->hasLifts && rb->hasLifts, 1);
    share(ra->banks, rb->banks, ra->hasBanks && rb->hasBanks, flip);
    for (int w = 0; w < 2; w++) {
      Ribbon *r = w ? rb : ra, *o = w ? ra : rb;
      const int i = w ? ib : ia, io = w ? ia : ib;
      Taper t;
      t.r = r; t.start = w ? b->start : a->start;
      t.T = std::min(TAPER_M, r->along[r->n - 1] * 0.5);
      t.roadT = (decks[a->deck].widthM + decks[b->deck].widthM) * 0.25;
      for (int q = 0; q < 2; q++) t.sideT[q] = (r->half[q].w[i] + o->half[flip < 0 ? 1 - q : q].w[io]) / 2;
      tapers.push_back(t);
    }
  }
  for (const Taper& t : tapers) {
    Ribbon& r = *t.r;
    const double L = r.along[r.n - 1];
    for (int k = 0; k < r.n; k++) {
      const double at = t.start ? r.along[k] : L - r.along[k];
      if (at >= t.T) continue;
      const double w = smooth(at / t.T);
      r.road[k] = mix(t.roadT, r.road[k], w);
      for (int q = 0; q < 2; q++) r.half[q].w[k] = mix(t.sideT[q], r.half[q].w[k], w);
    }
  }
  return resolveOverlaps(ribbons, decks, ends, in.ground, cancel);
}

// ─────────────────────────── deckGores.ts ───────────────────────────
static constexpr double CELL_M = 0.5, HOLE_AREA_M2 = 120, HOLE_WIDTH_M = 4, HOLE_LEVEL_M = 2.5, STUB_M = 4;
static constexpr int TUCK_CELLS = 2, RUN_CELLS = 8;
enum : uint8_t { K_EMPTY = 0, K_GROUND = 1, K_DECK = 2, K_OUTSIDE = 3, K_SEEN = 4, K_FILLED = 5 };
struct Corner { double x, z, y, lift; };
using GoreQuad = std::array<Corner, 4>;
struct IJ { int i, j; };

struct Block { float y[1024] = {}, lift[1024] = {}; uint8_t kind[1024] = {}; };
struct Paint {
  std::unordered_map<int64_t, std::unique_ptr<Block>> blocks;
  int64_t lastKey = INT64_MIN;
  Block* last = nullptr;
  Block* block(int i, int j, bool make = false) {
    const int64_t key = ((int64_t)(i >> 5) + 32768) * 65536 + (j >> 5) + 32768;
    if (key != lastKey) { lastKey = key; auto it = blocks.find(key); last = it == blocks.end() ? nullptr : it->second.get(); }
    if (!last && make) { auto b = std::make_unique<Block>(); last = b.get(); blocks[key] = std::move(b); }
    return last;
  }
  static int at(int i, int j) { return ((j & 31) << 5) | (i & 31); }
  void quad(const XZ (&q)[4], double y, double lift, uint8_t kind) {
    double x0 = INF, x1 = -INF, z0 = INF, z1 = -INF, area = 0;
    for (int k = 0; k < 4; k++) {
      const XZ p = q[k], n = q[(k + 1) & 3];
      x0 = std::min(x0, p.x); x1 = std::max(x1, p.x); z0 = std::min(z0, p.z); z1 = std::max(z1, p.z);
      area += p.x * n.z - n.x * p.z;
    }
    const double sg = area < 0 ? -1 : 1;
    const int i1 = (int)std::floor(x1 / CELL_M), j1 = (int)std::floor(z1 / CELL_M);
    for (int j = (int)std::floor(z0 / CELL_M); j <= j1; j++) {
      const double z = (j + 0.5) * CELL_M;
      double lo = x0, hi = x1;
      bool out = false;
      for (int k = 0; k < 4 && !out; k++) {
        const XZ p = q[k], n = q[(k + 1) & 3];
        const double ex = (n.x - p.x) * sg, ez = (n.z - p.z) * sg, c = ex * (z - p.z) + ez * p.x;
        if (ez > 1e-9) hi = std::min(hi, c / ez); else if (ez < -1e-9) lo = std::max(lo, c / ez); else if (c < -1e-9) out = true;
      }
      if (out) continue;
      for (int i = std::max((int)std::floor(x0 / CELL_M), (int)std::ceil(lo / CELL_M - 0.5)); i <= i1 && (i + 0.5) * CELL_M <= hi; i++) {
        Block* b = block(i, j);
        if (!b) continue;
        const int s = at(i, j);
        if (b->kind[s] != K_EMPTY && (kind == K_OUTSIDE || (double)b->y[s] >= y)) continue;
        b->kind[s] = kind; b->y[s] = (float)y; b->lift[s] = (float)lift;
      }
    }
  }
};
static constexpr int AROUND[4][2] = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};

/** 앞뒤가 열린 짧은 난간 토막은 차도 위에 홀로 남으므로 엶 */
static inline void dropStubs(const std::vector<Ribbon*>& roads) {
  for (Ribbon* r : roads) for (int q = 0; q < 2; q++) {
    if (r->half[q].joined) continue;
    int from = -1;
    for (int k = 1; k < r->n; k++) {
      if (!r->open[q][k] && !r->buried[k]) continue;
      if (from > 0 && k - from > 1 && r->along[k - 1] - r->along[from] < STUB_M) std::fill(r->open[q].begin() + from + 1, r->open[q].begin() + k, 1);
      from = k;
    }
  }
}

/** 빈 칸 덩어리를 둘레 노면 높이로 고르게 이어 조각으로 */
static inline void patchHole(Paint& paint, const std::vector<IJ>& cells, std::vector<GoreQuad>& out) {
  struct V { double y, lift; };
  std::unordered_map<int64_t, V> at;
  std::unordered_set<int64_t> hole;
  auto id = [](int i, int j) { return cell2(i, j); };
  for (const IJ& c : cells) hole.insert(id(c.i, c.j));
  std::vector<IJ> all = cells, ring = cells;
  double sy = 0, sl = 0;
  size_t rim = 0;
  for (int t = 0; t < TUCK_CELLS; t++) {
    std::vector<IJ> next;
    for (const IJ& c : ring) for (int a = -1; a <= 1; a++) for (int b = -1; b <= 1; b++) {
      const int i = c.i + a, j = c.j + b;
      const int64_t k = id(i, j);
      Block* g = paint.block(i, j);
      const int s = Paint::at(i, j);
      if (!g || hole.count(k) || at.count(k) || (g->kind[s] != K_DECK && g->kind[s] != K_GROUND)) continue;
      at[k] = {(double)g->y[s], (double)g->lift[s]};
      sy += (double)g->y[s]; sl += (double)g->lift[s]; rim++;
      next.push_back({i, j});
    }
    all.insert(all.end(), next.begin(), next.end());
    ring.swap(next);
  }
  const double cnt = (double)std::max<size_t>(1, rim), y0 = sy / cnt, l0 = sl / cnt;
  for (const IJ& c : cells) at[id(c.i, c.j)] = {y0, l0};
  for (int pass = 0; pass < 16; pass++) for (const IJ& c : cells) {
    double y = 0, l = 0;
    int n = 0;
    for (const auto& d : AROUND) { auto it = at.find(id(c.i + d[0], c.j + d[1])); if (it != at.end()) { y += it->second.y; l += it->second.lift; n++; } }
    if (n) at[id(c.i, c.j)] = {y / n, l / n};
  }
  auto corner = [&](int i, int j) -> Corner {
    double y = 0, l = 0;
    int n = 0;
    for (int a = -1; a <= 0; a++) for (int b = -1; b <= 0; b++) { auto it = at.find(id(i + a, j + b)); if (it != at.end()) { y += it->second.y; l += it->second.lift; n++; } }
    return {i * CELL_M, j * CELL_M, y / n, l / n};
  };
  std::vector<std::pair<int, std::vector<int>>> rows;
  std::unordered_map<int, size_t> rowAt;
  for (const IJ& c : all) {
    auto ins = rowAt.emplace(c.j, rows.size());
    if (ins.second) rows.push_back({c.j, {}});
    rows[ins.first->second].second.push_back(c.i);
  }
  for (auto& row : rows) {
    const int j = row.first;
    auto& is = row.second;
    std::sort(is.begin(), is.end());
    for (size_t a = 0; a < is.size();) {
      size_t b = a;
      while (b + 1 < is.size() && is[b + 1] == is[b] + 1 && is[b + 1] % RUN_CELLS != 0) b++;
      out.push_back({corner(is[a], j), corner(is[a], j + 1), corner(is[b] + 1, j + 1), corner(is[b] + 1, j)});
      a = b + 1;
    }
  }
}

/** 갇힌 구멍을 찾아 메울 조각을 돌려주고, 그 둘레의 가장자리를 엽니다 */
static inline std::vector<GoreQuad> fillDeckHoles(Ribbons& ribbons, const Input& in) {
  static constexpr int BLOCK = 32;
  std::vector<GoreQuad> out;
  Paint paint;
  std::vector<Ribbon*> roads, rails;
  for (size_t di = 0; di < ribbons.size(); di++) if (ribbons[di]) (in.decks[di].isRail ? rails : roads).push_back(ribbons[di].get());
  auto edge = [](const Ribbon& r, int k, double off) -> XZ { return {r.pts[k].x + r.side[k].x * off, r.pts[k].z + r.side[k].z * off}; };
  auto midY = [](const Ribbon& r, int k) { return r.abs[k] + (double)r.fix[k * 3 + 1]; };
  auto cell = [](double v) { return (int)std::floor(v / CELL_M); };
  struct Seed { Ribbon* r; int q, k, i, j; };
  std::vector<Seed> seeds;
  for (Ribbon* r : roads) if (r->hasAbs) for (int q = 0; q < 2; q++) for (int k = 1; k < r->n; k++) {
    if (!r->beside[q][k] || r->buried[k]) continue;
    const double sg = q ? 1 : -1;
    const XZ a = edge(*r, k - 1, sg * (r->half[q].w[k - 1] + CELL_M)), b = edge(*r, k, sg * (r->half[q].w[k] + CELL_M));
    const int i = (int)std::floor((a.x + b.x) / 2 / CELL_M), j = (int)std::floor((a.z + b.z) / 2 / CELL_M);
    seeds.push_back({r, q, k, i, j});
    if (r->open[q][k]) continue;
    for (int di = -1; di <= 1; di++) for (int dj = -1; dj <= 1; dj++) paint.block(i + di * BLOCK, j + dj * BLOCK, true);
  }
  if (seeds.empty()) { dropStubs(roads); return out; }
  for (int pass = 0; pass < 2; pass++) for (Ribbon* rp : pass ? rails : roads) {
    const Ribbon& r = *rp;
    if (r.hasAbs) for (int k = 1; k < r.n; k++) {
      if (r.buried[k] || (!paint.block(cell(r.pts[k].x), cell(r.pts[k].z)) && !paint.block(cell(r.pts[k - 1].x), cell(r.pts[k - 1].z)))) continue;
      const XZ q[4] = {edge(r, k - 1, -r.half[0].w[k - 1]), edge(r, k - 1, r.half[1].w[k - 1]), edge(r, k, r.half[1].w[k]), edge(r, k, -r.half[0].w[k])};
      paint.quad(q, (midY(r, k - 1) + midY(r, k)) / 2, ((r.hasLifts ? r.lifts[k - 1] : 0) + (r.hasLifts ? r.lifts[k] : 0)) / 2, pass ? K_OUTSIDE : K_DECK);
    }
  }
  for (const Ground& g : in.ground) if (g.hasElev) for (size_t k = 1; k < g.pts.size(); k++) {
    const XZ a = g.pts[k - 1], b = g.pts[k];
    const double l = hyp(b.x - a.x, b.z - a.z);
    if (l < 1e-3) continue;
    const int m = (int)std::ceil(l / 12);
    const double nx = (-(b.z - a.z) / l) * g.widthM * 0.5, nz = ((b.x - a.x) / l) * g.widthM * 0.5;
    for (int q = 0; q < m; q++) {
      const double f0 = (double)q / m, f1 = (double)(q + 1) / m, px = a.x + (b.x - a.x) * f0, pz = a.z + (b.z - a.z) * f0, qx = a.x + (b.x - a.x) * f1, qz = a.z + (b.z - a.z) * f1;
      if (!paint.block(cell(px), cell(pz)) && !paint.block(cell(qx), cell(qz))) continue;
      const XZ c[4] = {{px - nx, pz - nz}, {px + nx, pz + nz}, {qx + nx, qz + nz}, {qx - nx, qz - nz}};
      paint.quad(c, g.elev[k - 1] + (g.elev[k] - g.elev[k - 1]) * (f0 + f1) * 0.5, 0, K_GROUND);
    }
  }
  const size_t limit = (size_t)std::ceil(HOLE_AREA_M2 / (CELL_M * CELL_M));
  auto flood = [&](int si, int sj) {
    std::vector<IJ> cells{{si, sj}};
    paint.block(si, sj)->kind[Paint::at(si, sj)] = K_SEEN;
    bool closed = true;
    int rim = 0;
    double lo = INF, hi = -INF;
    for (size_t c = 0; c < cells.size() && closed; c++) for (const auto& d : AROUND) {
      const int i = cells[c].i + d[0], j = cells[c].j + d[1], s = Paint::at(i, j);
      Block* b = paint.block(i, j);
      if (!b || b->kind[s] == K_OUTSIDE || cells.size() > limit) { closed = false; break; }
      if (b->kind[s] == K_EMPTY) { b->kind[s] = K_SEEN; cells.push_back({i, j}); }
      else if (b->kind[s] != K_SEEN) { rim++; lo = std::min(lo, (double)b->y[s]); hi = std::max(hi, (double)b->y[s]); }
    }
    const bool fill = closed && hi - lo <= HOLE_LEVEL_M && (2 * (double)cells.size() * CELL_M) / rim <= HOLE_WIDTH_M;
    if (fill) patchHole(paint, cells, out);
    for (const IJ& c : cells) paint.block(c.i, c.j)->kind[Paint::at(c.i, c.j)] = fill ? K_FILLED : K_OUTSIDE;
  };
  for (const Seed& s : seeds) {
    Block* b = paint.block(s.i, s.j);
    const int at = Paint::at(s.i, s.j);
    if (!b) continue;
    if (b->kind[at] == K_EMPTY) flood(s.i, s.j);
    if (b->kind[at] == K_FILLED) s.r->open[s.q][s.k] = 1;
  }
  dropStubs(roads);
  return out;
}

/** 앞뒤와 곧게 이어지는 단면을 뺌(deckRibbons.ts thinRibbon) */
static constexpr double THIN_TOL_M = 0.01;
static inline double skirtLiftM(bool isRail) { return isRail ? 3.6 : 2.2; }
static inline void thinRibbon(Ribbon& r, const Deck& d, double landLiftM) {
  const int n = r.n;
  if (n < 3 || !d.viaduct || !r.hasLifts || !r.hasAbs) return;
  if (!d.ownZ) for (double v : r.lifts) if (v < landLiftM) return;
  static constexpr int C = 15;
  const double skirt = skirtLiftM(d.isRail);
  Vec vals((size_t)n * C);
  Bytes flag(n, 0);
  for (int k = 0; k < n; k++) {
    const double v[C] = {
      r.pts[k].x, r.pts[k].z, r.side[k].x * r.half[1].w[k], r.side[k].z * r.half[1].w[k], r.side[k].x * r.half[0].w[k], r.side[k].z * r.half[0].w[k],
      r.road[k], r.half[0].w[k], r.half[1].w[k], r.abs[k] + (double)r.fix[k * 3 + 1], r.abs[k] + (double)r.fix[k * 3], r.abs[k] + (double)r.fix[k * 3 + 2],
      std::min(r.lifts[k], 1.5), r.lifts[k] * 0.05, (r.hasBanks ? r.banks[k] : 0) * r.half[1].w[k]};
    std::copy(v, v + C, vals.begin() + (size_t)k * C);
    if (k) flag[k] = (uint8_t)(r.open[0][k] | (r.open[1][k] << 1) | (r.buried[k] << 2) | (std::min(r.lifts[k - 1], r.lifts[k]) < skirt ? 8 : 0));
  }
  std::vector<int> keep{0};
  for (int a = 0; a < n - 1;) {
    int b = a + 1;
    for (; b + 1 < n && flag[b + 1] == flag[a + 1]; b++) {
      const double L = r.along[b + 1] - r.along[a];
      bool ok = true;
      for (int k = a + 1; k <= b && ok; k++) {
        const double u = (r.along[k] - r.along[a]) / L;
        for (int i = 0; i < C && ok; i++) ok = std::fabs(vals[(size_t)k * C + i] - mix(vals[(size_t)a * C + i], vals[(size_t)(b + 1) * C + i], u)) <= THIN_TOL_M;
      }
      if (!ok) break;
    }
    keep.push_back(b);
    a = b;
  }
  if ((int)keep.size() == n) return;
  auto at = [&](auto& v) { for (size_t i = 0; i < keep.size(); i++) v[i] = v[keep[i]]; v.resize(keep.size()); };
  at(r.pts); at(r.t); at(r.along); at(r.side); at(r.road); at(r.lifts); at(r.abs); at(r.buried); at(r.near);
  if (r.hasBanks) at(r.banks);
  for (int q = 0; q < 2; q++) { at(r.half[q].w); at(r.open[q]); at(r.beside[q]); }
  for (size_t i = 0; i < keep.size(); i++) for (int q = 0; q < 3; q++) r.fix[i * 3 + q] = r.fix[(size_t)keep[i] * 3 + q];
  r.fix.resize(keep.size() * 3);
  r.n = (int)keep.size();
}

}  // namespace deck
}  // namespace bake
