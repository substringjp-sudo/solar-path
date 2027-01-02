#pragma once
/**
 * road_mesh_bake.h — 땅 위 도로 메시(가까운 교차로 · 보도, 먼 리본)와 도로 지도. 화면 스레드가 아닌 곳에서 돕니다.
 * JS 와 1:1(이름 · 차례 · 상수): roadGraph.ts buildRoadGraph · roadSurfaceMesh.ts · farRoads.ts buildFarRoadMesh · viewCells.ts sortTrianglesByCell · roadMask.ts rasterRoadMask.
 * 한쪽을 고치면 다른 쪽도 고치고 `road-mesh` 비교(npm run verify)를 돌립니다. 입력은 roadMeshNative.ts packRoads*, 먼 도로 타일은 roadTilePack.ts(RDC1)와 짝입니다.
 */
#include <cstring>
#include <map>
#include <set>
#include <string>
#include <tuple>
#include "deck_ribbon_bake.h"
#include "footprint_ring.h"
#include "gunzip.h"
#include "mesh_verts_bake.h"

namespace bake {
namespace road {
using deck::XZ; using deck::hyp; using deck::mix; using deck::roundJs; using deck::INF;
using Ids = std::vector<int>;
static inline double clamp(double v, double lo, double hi) { return v < lo ? lo : v > hi ? hi : v; }
static inline double len2(XZ a, XZ b) { return hyp(b.x - a.x, b.z - a.z); }

static constexpr int FLOATS = 8;
static constexpr double LAYER = 1024, DRAPE_T = -5000, DRAPE_BASE = -10000, NEAR_M = 1060;
static constexpr double RAISE_M = 0.12, RAISE_IN_M = 280, RAISE_OUT_M = 400, FINE_M = 6, STEP_M = 10, WALL_M = 12, MAX_TRIM_M = 32, DRAPE_LIFT_M = 0.18;
enum { C_TOP = 1, C_WALK = 2, C_JUNCTION = 4, C_LANES = 8, C_ONEWAY = 64, C_YELLOW = 128, C_APP_POS = 256, C_APP_NEG = 512, C_CROSS = 1024, C_STOP = 2048, C_OPEN_POS = 4096, C_OPEN_NEG = 8192, C_FAR = 16384, C_RAIL = 32768 };

struct Edge {
  const double* p; int n;
  double widthM, walk, snapM;
  int lanes, cls, rank;
  bool oneway, ramp, noSidewalk, rail, motorway;
  XZ at(int i) const { return {p[2 * i], p[2 * i + 1]}; }
};
struct Blocker { const double* p; const double* lifts; int n; double halfM; };
struct FarLine { std::vector<XZ> pts; std::vector<double> lifts, elev; double widthM; int rank; bool rail, deck; };

// ── 정점 · 색인 그릇(RoadMeshWriter) ──
static inline double cellAt(double x, double z) { return clamp(6 + (hyp(x, z) - 150) / 60, 6, 14); }
struct Writer {
  std::vector<float> v;
  std::vector<uint32_t> idx;
  int put(double x, double z, double h, double size, double a, double b, double c, double code) {
    const int id = (int)(v.size() / FLOATS);
    const float f[FLOATS] = {(float)x, (float)z, (float)h, (float)size, (float)a, (float)b, (float)c, (float)code};
    v.insert(v.end(), f, f + FLOATS);
    return id;
  }
  void tri(int a, int b, int c) { idx.push_back((uint32_t)a); idx.push_back((uint32_t)b); idx.push_back((uint32_t)c); }
  void quad(int a, int b, int c, int d) { tri(a, b, c); tri(b, d, c); }

  std::vector<uint64_t> key;   // 나눈 변 → 가운데 정점(열린 주소 해시)
  std::vector<int> val;
  size_t used = 0;
  size_t slot(uint64_t k) const {
    size_t i = (size_t)((k * 0x9E3779B97F4A7C15ull) >> 20) & (key.size() - 1);
    while (key[i] && key[i] != k) i = (i + 1) & (key.size() - 1);
    return i;
  }
  int split(int a, int b) {
    if (used * 2 >= key.size()) {
      std::vector<uint64_t> k0(std::max<size_t>(1 << 14, key.size() * 2), 0); std::vector<int> v0(k0.size(), 0);
      k0.swap(key); v0.swap(val);
      for (size_t i = 0; i < k0.size(); i++) if (k0[i]) { const size_t s = slot(k0[i]); key[s] = k0[i]; val[s] = v0[i]; }
    }
    const uint64_t k = ((uint64_t)std::min(a, b) << 32) | (uint32_t)std::max(a, b);
    const size_t s = slot(k);
    if (key[s]) return val[s];
    double m[FLOATS];
    const float *p = &v[(size_t)a * FLOATS], *q = &v[(size_t)b * FLOATS];
    for (int i = 0; i < FLOATS; i++) m[i] = ((double)p[i] + q[i]) / 2;
    if ((p[2] < DRAPE_T) != (q[2] < DRAPE_T)) m[2] = std::min(p[2], q[2]);
    const int id = put(m[0], m[1], m[2], std::min(p[3], q[3]), m[4], m[5], m[6], p[7]);
    key[s] = k; val[s] = id; used++;
    return id;
  }
  double d2(int i, int j) const {
    const double x = (double)v[(size_t)i * FLOATS] - v[(size_t)j * FLOATS], z = (double)v[(size_t)i * FLOATS + 1] - v[(size_t)j * FLOATS + 1];
    return x * x + z * z;
  }
  void cut(int a, int b, int c, int depth) {
    const double ab = d2(a, b), bc = d2(b, c), ca = d2(c, a), top = std::max(ab, std::max(bc, ca));
    int p = c, q = a, r = b;
    if (top == ab) { p = a; q = b; r = c; } else if (top == bc) { p = b; q = c; r = a; }
    const double lim = cellAt(((double)v[(size_t)p * FLOATS] + v[(size_t)q * FLOATS]) / 2, ((double)v[(size_t)p * FLOATS + 1] + v[(size_t)q * FLOATS + 1]) / 2);
    if (!(top > lim * lim) || depth > 60) { tri(a, b, c); return; }
    const int m = split(p, q);
    cut(p, m, r, depth + 1); cut(m, q, r, depth + 1);
  }
  void refine() {
    const std::vector<uint32_t> old = std::move(idx);
    idx.clear(); idx.reserve(old.size() + old.size() / 4);
    key.clear(); val.clear(); used = 0;
    for (size_t i = 0; i + 2 < old.size(); i += 3) cut((int)old[i], (int)old[i + 1], (int)old[i + 2], 0);
    for (size_t o = 0; o < v.size(); o += FLOATS) {
      const double l = std::floor(v[o + 3] / LAYER) * LAYER;
      v[o + 3] = (float)(l + std::min(v[o + 3] - l, cellAt(v[o], v[o + 1])));
    }
  }
};

static inline int64_t cellOf(double x, double z, double m) { return ((int64_t)std::floor(x / m) + 32768) * 65536 + (int64_t)std::floor(z / m) + 32768; }

// ── 그래프(buildRoadGraph) ──
struct Arm { int chain; bool start; double dx, dz; };
struct Node { double x, z; std::vector<Arm> arms; int through = -1; };
struct Chain { std::vector<XZ> pts; double half, walk; int lanes, cls, rank; bool oneway, ramp, rail, motorway; int n0, n1; Ids visits; };
struct Graph { std::vector<Node> nodes; std::vector<Chain> chains; };

template <class At> static XZ outDir(int n, At at) {
  const XZ p = at(0);
  for (int i = 1; i < n; i++) {
    const XZ q = at(i);
    const double l = len2(p, q);
    if (l > 4 || i == n - 1) return l > 1e-6 ? XZ{(q.x - p.x) / l, (q.z - p.z) / l} : XZ{1, 0};
  }
  return {1, 0};
}

static Graph buildGraph(const std::vector<Edge>& edges) {
  const double CELL = 4;
  std::vector<XZ> pos;
  std::vector<uint8_t> posRail;
  std::unordered_map<int64_t, Ids> grid;
  auto nodeAt = [&](XZ p, double tol, bool rail) {
    int best = -1; double bd = tol;
    for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) {
      const auto it = grid.find(cellOf(p.x + i * CELL, p.z + j * CELL, CELL));
      if (it == grid.end()) continue;
      for (const int k : it->second) {
        if ((posRail[k] != 0) != rail) continue;
        const double d = len2(pos[k], p);
        if (d <= bd) { bd = d; best = k; }
      }
    }
    if (best >= 0) return best;
    pos.push_back(p); posRail.push_back(rail);
    grid[cellOf(p.x, p.z, CELL)].push_back((int)pos.size() - 1);
    return (int)pos.size() - 1;
  };
  struct Use { const Edge* e; int u, v; };
  std::vector<Use> use;
  std::set<std::array<double, 6>> dup;
  for (const Edge& e : edges) {
    if (e.n < 2) continue;
    const int u = nodeAt(e.at(0), e.snapM, e.rail), v = nodeAt(e.at(e.n - 1), e.snapM, e.rail);
    double l = 0;
    for (int k = 1; k < e.n; k++) l += len2(e.at(k - 1), e.at(k));
    if (l < 0.5 || (u == v && l < 8)) continue;
    const XZ m = e.at(e.n >> 1);
    const bool mid = e.n > 2;
    if (!dup.insert({(double)std::min(u, v), (double)std::max(u, v), roundJs(l), mid ? 1.0 : 0.0, mid ? roundJs(m.x / 2) : 0, mid ? roundJs(m.z / 2) : 0}).second) continue;
    use.push_back({&e, u, v});
  }
  struct End { int i; bool start; double dx, dz; };
  std::vector<std::vector<End>> adj(pos.size());
  for (int i = 0; i < (int)use.size(); i++) {
    const Edge& e = *use[i].e;
    const XZ a = outDir(e.n, [&](int k) { return e.at(k); }), b = outDir(e.n, [&](int k) { return e.at(e.n - 1 - k); });
    adj[use[i].u].push_back({i, true, a.x, a.z});
    adj[use[i].v].push_back({i, false, b.x, b.z});
  }
  auto same = [](const Edge& a, const Edge& b) { return a.cls == b.cls && a.ramp == b.ramp && a.oneway == b.oneway && a.lanes == b.lanes && std::fabs(a.widthM - b.widthM) < 0.6 && a.noSidewalk == b.noSidewalk; };
  Ids mate(use.size() * 2, -1);
  std::vector<uint8_t> isThrough(pos.size(), 0);
  for (size_t n = 0; n < adj.size(); n++) {
    const auto& arms = adj[n];
    int ba = -1, bb = -1;
    double bd = arms.size() == 2 ? -0.5 : -0.93;
    for (int a = 0; a < (int)arms.size(); a++) for (int b = a + 1; b < (int)arms.size(); b++) {
      const End &A = arms[a], &B = arms[b];
      const Edge &ea = *use[A.i].e, &eb = *use[B.i].e;
      const double dot = A.dx * B.dx + A.dz * B.dz;
      if (A.i == B.i || !same(ea, eb) || dot >= bd || (ea.oneway && A.start == B.start)) continue;
      bool wide = false;
      if (arms.size() > 2) for (int k = 0; k < (int)arms.size(); k++) if (k != a && k != b && (use[arms[k].i].e->widthM >= 9.5 || use[arms[k].i].e->widthM > ea.widthM - 1)) wide = true;
      if (wide) continue;
      ba = a; bb = b; bd = dot;
    }
    if (ba < 0) continue;
    const int A = 2 * arms[ba].i + (arms[ba].start ? 0 : 1), B = 2 * arms[bb].i + (arms[bb].start ? 0 : 1);
    mate[A] = B; mate[B] = A;
    if (arms.size() > 2) isThrough[n] = 1;
  }
  Graph g;
  g.nodes.resize(pos.size());
  for (size_t i = 0; i < pos.size(); i++) { g.nodes[i].x = pos[i].x; g.nodes[i].z = pos[i].z; }
  std::vector<uint8_t> done(use.size(), 0);
  for (int i0 = 0; i0 < (int)use.size(); i0++) {
    if (done[i0]) continue;
    int head = i0; bool headStart = true;
    for (size_t guard = 0; guard < use.size(); guard++) {
      const int m = mate[2 * head + (headStart ? 0 : 1)];
      if (m < 0 || (m >> 1) == i0) break;
      head = m >> 1; headStart = (m & 1) == 1;
    }
    const Edge& e0 = *use[head].e;
    std::vector<XZ> pts;
    Ids visits;
    int cur = head, first = headStart ? use[head].u : use[head].v, last = first;
    bool fwd = headStart;
    for (;;) {
      if (done[cur]) break;
      done[cur] = 1;
      const Edge& e = *use[cur].e;
      for (int k = 0; k < e.n; k++) {
        const XZ p = k == 0 ? pos[fwd ? use[cur].u : use[cur].v] : k == e.n - 1 ? pos[fwd ? use[cur].v : use[cur].u] : e.at(fwd ? k : e.n - 1 - k);
        if (!pts.empty() && len2(pts.back(), p) < 0.05) continue;
        pts.push_back(p);
      }
      last = fwd ? use[cur].v : use[cur].u;
      const int m = mate[2 * cur + (fwd ? 1 : 0)];
      if (m < 0 || done[m >> 1]) break;
      if (isThrough[last]) visits.push_back(last);
      cur = m >> 1; fwd = (m & 1) == 0;
    }
    if (pts.size() < 2) continue;
    if (e0.oneway && !headStart) { std::reverse(pts.begin(), pts.end()); std::swap(first, last); std::reverse(visits.begin(), visits.end()); }
    const int id = (int)g.chains.size(), n = (int)pts.size();
    for (const int v : visits) g.nodes[v].through = id;
    const XZ a = outDir(n, [&](int k) { return pts[k]; }), b = outDir(n, [&](int k) { return pts[n - 1 - k]; });
    g.chains.push_back({std::move(pts), e0.widthM * 0.5, e0.walk, e0.lanes, e0.cls, e0.rank, e0.oneway, e0.ramp, e0.rail, e0.motorway, first, last, std::move(visits)});
    g.nodes[first].arms.push_back({id, true, a.x, a.z});
    g.nodes[last].arms.push_back({id, false, b.x, b.z});
  }
  return g;
}

// ── 선분 칸(SegmentGrid) ──
struct SegGrid {
  struct Seg { double ax, az, bx, bz, p, q; int tag; };
  double cellM;
  std::vector<Seg> seg;
  std::unordered_map<int64_t, Ids> cells;
  explicit SegGrid(double m) : cellM(m) {}
  void add(const Seg& s, double pad) {
    const int id = (int)seg.size();
    seg.push_back(s);
    const int64_t i1 = (int64_t)std::floor((std::max(s.ax, s.bx) + pad) / cellM), j0 = (int64_t)std::floor((std::min(s.az, s.bz) - pad) / cellM), j1 = (int64_t)std::floor((std::max(s.az, s.bz) + pad) / cellM);
    for (int64_t i = (int64_t)std::floor((std::min(s.ax, s.bx) - pad) / cellM); i <= i1; i++) for (int64_t j = j0; j <= j1; j++) cells[(i + 32768) * 65536 + j + 32768].push_back(id);
  }
  const Ids& at(double x, double z) const {
    static const Ids none;
    const auto it = cells.find(cellOf(x, z, cellM));
    return it == cells.end() ? none : it->second;
  }
  double near(int id, double x, double z, double& t) const {
    const Seg& s = seg[id];
    const double ex = s.bx - s.ax, ez = s.bz - s.az, l2 = ex * ex + ez * ez;
    t = l2 > 1e-9 ? clamp(((x - s.ax) * ex + (z - s.az) * ez) / l2, 0, 1) : 0;
    return hyp(x - s.ax - ex * t, z - s.az - ez * t);
  }
};

// ── 길(Path) ──
struct Path { std::vector<XZ> pts; std::vector<double> along; double len; };
struct Samp { double x, z, nx, nz; };
static std::vector<XZ> roundBends(const std::vector<XZ>& pts) {
  if (pts.size() < 3) return pts;
  std::vector<XZ> out{pts[0]};
  for (size_t k = 1; k + 1 < pts.size(); k++) {
    const XZ a = pts[k - 1], b = pts[k], c = pts[k + 1];
    const double l0 = hyp(b.x - a.x, b.z - a.z), l1 = hyp(c.x - b.x, c.z - b.z);
    if (l0 < 1e-3 || l1 < 1e-3) continue;
    const double dot = ((b.x - a.x) * (c.x - b.x) + (b.z - a.z) * (c.z - b.z)) / (l0 * l1);
    if (dot > 0.985) { out.push_back(b); continue; }
    const double cut = std::min(std::min(0.42 * l0, 0.42 * l1), 14.0);
    const int m = dot < 0.75 ? 4 : 2;
    const XZ p{b.x - ((b.x - a.x) * cut) / l0, b.z - ((b.z - a.z) * cut) / l0}, q{b.x + ((c.x - b.x) * cut) / l1, b.z + ((c.z - b.z) * cut) / l1};
    for (int i = 0; i <= m; i++) {
      const double t = (double)i / m, u = 1 - t;
      out.push_back({u * u * p.x + 2 * u * t * b.x + t * t * q.x, u * u * p.z + 2 * u * t * b.z + t * t * q.z});
    }
  }
  out.push_back(pts.back());
  return out;
}
static Path pathOf(const Chain& c) {
  Path p{roundBends(c.pts), {0}, 0};
  for (size_t k = 1; k < p.pts.size(); k++) p.along.push_back(p.along[k - 1] + hyp(p.pts[k].x - p.pts[k - 1].x, p.pts[k].z - p.pts[k - 1].z));
  p.len = p.along.back();
  return p;
}
static Samp sample(const Path& p, double s) {
  const int n = (int)p.pts.size();
  int k = 1;
  while (k < n - 1 && p.along[k] < s) k++;
  const XZ a = p.pts[k - 1], b = p.pts[k];
  double l = p.along[k] - p.along[k - 1];
  if (l == 0) l = 1;
  const double f = clamp((s - p.along[k - 1]) / l, 0, 1), tx = (b.x - a.x) / l, tz = (b.z - a.z) / l;
  const int nb = f > 0.999 && k + 1 < n ? k + 1 : f < 0.001 && k > 1 ? k - 1 : k;
  double ux = tx, uz = tz, m = 1;
  if (nb != k) {
    const XZ c = p.pts[nb - 1], d = p.pts[nb];
    double q = hyp(d.x - c.x, d.z - c.z);
    if (q == 0) q = 1;
    const double vx = tx + (d.x - c.x) / q, vz = tz + (d.z - c.z) / q, vl = hyp(vx, vz);
    if (vl > 1e-3) { ux = vx / vl; uz = vz / vl; m = 1 / std::max(0.6, vl * 0.5); }
  }
  return {a.x + (b.x - a.x) * f, a.z + (b.z - a.z) * f, -uz * m, ux * m};
}
static double nearestS(const Path& p, XZ q) {
  double best = 0, bd = INF;
  for (size_t k = 1; k < p.pts.size(); k++) {
    const XZ a = p.pts[k - 1], b = p.pts[k];
    const double ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez, t = l2 > 1e-9 ? clamp(((q.x - a.x) * ex + (q.z - a.z) * ez) / l2, 0, 1) : 0, d = hyp(q.x - a.x - ex * t, q.z - a.z - ez * t);
    if (d < bd) { bd = d; best = p.along[k - 1] + (p.along[k] - p.along[k - 1]) * t; }
  }
  return best;
}
static double segDist0(XZ a, XZ b) {
  const double ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez, t = l2 > 1e-9 ? clamp(-(a.x * ex + a.z * ez) / l2, 0, 1) : 0;
  return hyp(a.x + ex * t, a.z + ez * t);
}
static int circleCuts(XZ a, XZ b, double r, double out[2]) {
  const double ex = b.x - a.x, ez = b.z - a.z, A = ex * ex + ez * ez, B = a.x * ex + a.z * ez, D = B * B - A * (a.x * a.x + a.z * a.z - r * r);
  if (A < 1e-9 || D <= 0) return 0;
  const double q = std::sqrt(D);
  int n = 0;
  for (const double t : {(-B - q) / A, (-B + q) / A}) if (t > 1e-4 && t < 1 - 1e-4) out[n++] = t;
  return n;
}

struct Around { int chain; bool start; double dx, dz; bool mid; };
template <class A, class B> static inline double cosBetween(const A& a, const B& b) { return a.dx * b.dx + a.dz * b.dz; }
static std::vector<Around> armsAround(const Graph& g, int n, const std::vector<Path>& paths) {
  const Node& node = g.nodes[n];
  std::vector<Around> out;
  for (const Arm& a : node.arms) out.push_back({a.chain, a.start, a.dx, a.dz, false});
  if (node.through >= 0) {
    const Path& p = paths[node.through];
    const double s = nearestS(p, {node.x, node.z});
    for (const int sg : {1, -1}) {
      const Samp q = sample(p, clamp(s + sg * 6, 0, p.len));
      double l = hyp(q.x - node.x, q.z - node.z);
      if (l == 0) l = 1;
      out.push_back({node.through, sg > 0, (q.x - node.x) / l, (q.z - node.z) / l, true});
    }
  }
  std::stable_sort(out.begin(), out.end(), [](const Around& a, const Around& b) { return std::atan2(a.dz, a.dx) < std::atan2(b.dz, b.dx); });
  return out;
}
struct Mouth { double trim; bool cross, stop; };
/** (노드, 체인, 앞뒤, 지나가는 길의 한쪽) → 한 수 */
static inline int64_t mouthKey(int n, int chain, bool start, bool mid) { return ((int64_t)n << 32) | ((int64_t)chain << 2) | (start ? 0 : 2) | (mid ? 1 : 0); }
using Mouths = std::unordered_map<int64_t, Mouth>;
static Mouths solveMouths(const Graph& g, const std::vector<Path>& paths) {
  Mouths out;
  for (int n = 0; n < (int)g.nodes.size(); n++) {
    const auto arms = armsAround(g, n, paths);
    const int m = (int)arms.size();
    if (m < 2) continue;
    Ids wide;
    bool motor = false;
    for (int i = 0; i < m; i++) { const Chain& c = g.chains[arms[i].chain]; if (c.half >= 3.4 && !c.ramp) { wide.push_back(i); motor |= c.motorway; } }
    const bool signal = m > 2 && !motor;
    for (int i = 0; i < m; i++) {
      const Around& a = arms[i];
      const Chain& c = g.chains[a.chain];
      const double outer = c.half + c.walk;
      double trim = 0;
      if (m > 2 || cosBetween(arms[0], arms[1]) > -0.5) {
        for (const int oi : {(i + 1) % m, (i + m - 1) % m}) {
          if (oi == i) continue;
          const Chain& oc = g.chains[arms[oi].chain];
          const double cs = cosBetween(a, arms[oi]), sn = std::sqrt(std::max(0.0, 1 - cs * cs));
          if (sn < 0.2) continue;
          trim = std::max(trim, (oc.half + oc.walk + outer * cs) / sn + 0.8);
        }
        trim = clamp(trim, 0.5, MAX_TRIM_M);
      }
      bool crossing = false, acute = false;
      if (signal && !c.ramp) for (const int o : wide) if (o != i && g.chains[arms[o].chain].half >= 5 && std::fabs(cosBetween(a, arms[o])) < 0.85) crossing = true;
      const bool lng = paths[a.chain].len > trim + 24;
      for (int o = 0; o < m; o++) if (o != i && cosBetween(a, arms[o]) > 0.82) acute = true;
      out[mouthKey(n, a.chain, a.start, a.mid)] = {trim, crossing && lng && !acute && c.half >= 3.4 && c.half < 10 && c.rank < 5, crossing && lng && c.half >= 3.4};
    }
  }
  return out;
}

static inline double raiseAt(double x, double z) { return RAISE_M * (1 - clamp((hyp(x, z) - RAISE_IN_M) / (RAISE_OUT_M - RAISE_IN_M), 0, 1)); }
/** NaN = 노면 줄이 없음(땅에 붙임) */
static inline double enc(double h, double add) { return (std::isnan(h) ? DRAPE_BASE + DRAPE_LIFT_M : h) + add; }
struct Row { double x, z, nx, nz, s, h, half, wPos, wNeg; };

struct NearInput { std::vector<Edge> edges; std::vector<Blocker> decks; const float* heights = nullptr; size_t nHeights = 0; bool yellow = false, leftDrive = false; };

struct NearBuilder {
  const NearInput& in;
  Writer& w;
  Graph g;
  std::vector<Path> paths;
  Mouths mouths;
  SegGrid lanes{30}, rows{24};
  std::unordered_map<int64_t, Row> sections;
  NearBuilder(const NearInput& i, Writer& o) : in(i), w(o) {}

  const Mouth* mouthOf(int n, int chain, bool start, bool mid = false) const { const auto it = mouths.find(mouthKey(n, chain, start, mid)); return it == mouths.end() ? nullptr : &it->second; }
  double heightAt(double x, double z) const {
    double sw = 0, sh = 0, t;
    for (const int id : rows.at(x, z)) {
      const double d = rows.near(id, x, z, t);
      if (d > 4) continue;
      const double q = 1 / (d * d + 0.02), k = q * q;
      sw += k; sh += k * mix(rows.seg[id].p, rows.seg[id].q, t);
    }
    return sw > 0 ? sh / sw : NAN;
  }
  double shareOf(int ci, const Samp& q, int sg) const {
    const Chain& c = g.chains[ci];
    const double l = hyp(q.nx, q.nz), sx = (sg * q.nx) / l, sz = (sg * q.nz) / l;
    double best = c.half, t;
    for (const int id : lanes.at(q.x + sx * c.half, q.z + sz * c.half)) {
      const auto& s = lanes.seg[id];
      if (s.tag < 0 || s.tag == ci || !g.chains[s.tag].oneway) continue;
      const double ex = s.bx - s.ax, ez = s.bz - s.az;
      double el = hyp(ex, ez);
      if (el == 0) el = 1;
      if ((ex * sz - ez * sx) * sg / el > -0.95) continue;
      const double d = lanes.near(id, q.x, q.z, t);
      if (t <= 0 || t >= 1 || (s.ax + ex * t - q.x) * sx + (s.az + ez * t - q.z) * sz < 0.9 * d || d >= c.half + s.p) continue;
      best = std::min(best, std::max(0.55 * c.half, (d * c.half) / (c.half + s.p)));
    }
    return best;
  }
  template <class Skip> bool inLane(double x, double z, Skip skip) const {
    double t;
    for (const int id : lanes.at(x, z)) if (!skip(lanes.seg[id].tag) && lanes.near(id, x, z, t) < lanes.seg[id].p) return true;
    return false;
  }

  void chainMesh(const Chain& c, int ci) {
    const Path& p = paths[ci];
    const Mouth *m0 = mouthOf(c.n0, ci, true), *m1 = mouthOf(c.n1, ci, false);
    double t0 = m0 ? m0->trim : 0, t1 = m1 ? m1->trim : 0;
    const double over = (t0 + t1) / std::max(1e-3, 0.92 * p.len);
    if (over > 1) { t0 /= over; t1 /= over; }
    const double s0 = t0, s1 = p.len - t1;
    Ids kin{ci};
    for (const int n : {c.n0, c.n1}) if (g.nodes[n].arms.size() == 2 && g.nodes[n].through < 0) for (const Arm& a : g.nodes[n].arms) kin.push_back(a.chain);
    auto isKin = [&](int t) { return std::find(kin.begin(), kin.end(), t) != kin.end(); };
    struct Gap { int n; double s, t0, t1; };
    std::vector<Gap> gaps;
    for (const int n : c.visits) {
      const Mouth *a = mouthOf(n, ci, false, true), *b = mouthOf(n, ci, true, true);
      gaps.push_back({n, nearestS(p, {g.nodes[n].x, g.nodes[n].z}), a ? a->trim : 4, b ? b->trim : 4});
    }
    std::set<double> cuts{s0, s1, (s0 + s1) / 2};
    for (const double a : p.along) if (a > s0 + 0.4 && a < s1 - 0.4) cuts.insert(a);
    for (const Gap& q : gaps) for (const double v : {q.s - q.t0, q.s + q.t1}) if (v > s0 && v < s1) cuts.insert(v);
    for (size_t k = 1; k < p.pts.size(); k++) {
      double f[2];
      const int m = circleCuts(p.pts[k - 1], p.pts[k], NEAR_M, f);
      for (int i = 0; i < m; i++) { const double v = mix(p.along[k - 1], p.along[k], f[i]); if (v > s0 && v < s1) cuts.insert(v); }
    }
    const std::vector<double> base(cuts.begin(), cuts.end());
    std::vector<double> at;
    for (size_t k = 0; k < base.size(); k++) {
      at.push_back(base[k]);
      if (k + 1 == base.size()) break;
      const Samp mid = sample(p, (base[k] + base[k + 1]) / 2);
      const double step = hyp(mid.x, mid.z) < RAISE_OUT_M ? FINE_M : STEP_M, m = std::ceil((base[k + 1] - base[k]) / step - 0.05);
      for (int i = 1; i < m; i++) at.push_back(mix(base[k], base[k + 1], i / m));
    }
    std::vector<Row> rs;
    rs.reserve(at.size());
    for (const double s : at) {
      const Samp q0 = sample(p, s);
      const double l = hyp(q0.nx, q0.nz), right = c.oneway ? shareOf(ci, q0, 1) : c.half, left = c.oneway ? shareOf(ci, q0, -1) : c.half, off = (right - left) / 2, hw = (right + left) / 2;
      const double qx = q0.x + (q0.nx / l) * off, qz = q0.z + (q0.nz / l) * off;
      auto free = [&](int sg) {
        double r = 0;
        for (double d = 0.5; d <= c.walk; d += 0.75) {
          if (inLane(qx + (sg * q0.nx * (hw + d)) / l, qz + (sg * q0.nz * (hw + d)) / l, isKin)) return r;
          r = d;
        }
        return c.walk;
      };
      const double h = heightAt(q0.x, q0.z), wp = c.walk > 0 ? free(1) : 0, wn = c.walk > 0 ? free(-1) : 0;
      rs.push_back({qx, qz, q0.nx, q0.nz, s, h, hw, wp, wn});
    }
    if (rs.size() < 2) return;
    double endHalf[2] = {c.half, c.half};
    for (int e = 0; e < 2; e++) {
      const Node& node = g.nodes[e == 0 ? c.n0 : c.n1];
      Row& row = e == 0 ? rs.front() : rs.back();
      if (node.arms.size() != 2 || node.through >= 0 || (e == 0 ? t0 : t1) > 0.01) continue;
      const Arm *me = nullptr, *ot = nullptr;
      for (const Arm& a : node.arms) if (!me && a.chain == ci && a.start == (e == 0)) me = &a;
      for (const Arm& a : node.arms) if (!ot && &a != me) ot = &a;
      if (!me || !ot || ot->chain == ci) continue;
      const int sg = e == 0 ? 1 : -1;
      double ux = sg * (me->dx - ot->dx), uz = sg * (me->dz - ot->dz);
      const double ul = hyp(ux, uz);
      if (ul < 0.5) continue;
      ux /= ul; uz /= ul;
      const double m = 1 / std::max(0.6, ul / 2);
      row.nx = -uz * m; row.nz = ux * m;
      endHalf[e] = (c.half + g.chains[ot->chain].half) / 2;
    }
    sections[mouthKey(c.n0, ci, true, false)] = rs.front();
    sections[mouthKey(c.n1, ci, false, false)] = rs.back();
    for (const Gap& q : gaps) {
      auto pick = [&](double v) { const Row* b = &rs[0]; for (const Row& r : rs) if (std::fabs(r.s - v) < std::fabs(b->s - v)) b = &r; return *b; };
      sections[mouthKey(q.n, ci, false, true)] = pick(q.s - q.t0);
      sections[mouthKey(q.n, ci, true, true)] = pick(q.s + q.t1);
    }
    auto half = [&](const Row& r) { const double a = clamp((r.s - s0) / 12, 0, 1), b = clamp((s1 - r.s) / 12, 0, 1); return r.half + (endHalf[0] - c.half) * (1 - a) + (endHalf[1] - c.half) * (1 - b); };
    const int laneField = c.lanes >= 8 ? 1 : c.lanes >= 2 ? c.lanes : 0, flip = in.leftDrive ? -1 : 1;
    const int base0 = c.rail ? C_TOP + C_RAIL : C_TOP + C_LANES * laneField + (c.oneway ? C_ONEWAY : 0) + (in.yellow ? C_YELLOW : 0);
    const bool far1 = m1 && (m1->stop || m1->cross), far0 = m0 && (m0->stop || m0->cross);
    const double midS = far0 && far1 ? (s0 + s1) / 2 : far0 ? s1 + 1 : s0 - 1;
    int lastCode = -1, lastM = 0;
    Ids lastAsph;
    struct WalkRow { bool ok = false; int id[5]; };
    WalkRow lastWalk[2];
    bool lastFine = true;
    for (size_t k = 0; k + 1 < rs.size(); k++) {
      const Row &a = rs[k], &b = rs[k + 1];
      const double mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, r = hyp(mx, mz), sm = (a.s + b.s) / 2;
      if (r > NEAR_M) { lastCode = -1; lastWalk[0].ok = lastWalk[1].ok = false; continue; }
      bool gap = false;
      for (const Gap& q : gaps) if (sm > q.s - q.t0 && sm < q.s + q.t1) gap = true;
      const bool toEnd = sm > midS;
      const Mouth* mouth = toEnd ? m1 : m0;
      const bool painted = mouth && (mouth->stop || mouth->cross);
      auto dOf = [&](const Row& q) { return painted ? (toEnd ? s1 - q.s : q.s - s0) : q.s - s0 + 512; };
      int code = base0;
      if (mouth && mouth->cross) code += C_CROSS;
      if (mouth && mouth->stop) {
        code += C_STOP;
        if (!c.oneway) code += (toEnd ? flip > 0 : flip < 0) ? C_APP_POS : C_APP_NEG;
        else if (toEnd) code += C_APP_POS + C_APP_NEG;
      }
      const bool split = std::min(a.half, b.half) < c.half - 0.05;
      if (!split && c.walk > 0 && std::min(a.wPos, b.wPos) <= 0) code += C_OPEN_POS;
      if (!split && c.walk > 0 && std::min(a.wNeg, b.wNeg) <= 0) code += C_OPEN_NEG;
      const bool fine = r < RAISE_OUT_M;
      const int m = fine ? std::max(1, (int)std::ceil((2 * c.half) / FINE_M)) : 1;
      const double cell = hyp(fine ? FINE_M : STEP_M, (2 * c.half) / m), size = cell + (1 + c.rank) * LAYER;
      if (fine != lastFine) { lastWalk[0].ok = lastWalk[1].ok = false; lastFine = fine; }
      auto rowA = [&](const Row& q) {
        Ids ids;
        const double hh = half(q), y = enc(q.h, 0);
        for (int i = 0; i <= m; i++) { const double f = (2.0 * i) / m - 1; ids.push_back(w.put(q.x + q.nx * hh * f, q.z + q.nz * hh * f, y, size, f * hh, dOf(q), hh, code)); }
        return ids;
      };
      const Ids pa = code == lastCode && m == lastM ? lastAsph : rowA(a), pb = rowA(b);
      for (int i = 0; i < m; i++) w.quad(pa[i], pa[i + 1], pb[i], pb[i + 1]);
      lastCode = code; lastM = m; lastAsph = pb;
      for (int side = 0; side < 2; side++) {
        const int sg = side == 0 ? 1 : -1;
        const double wa = gap ? 0 : side == 0 ? a.wPos : a.wNeg, wb = gap ? 0 : side == 0 ? b.wPos : b.wNeg;
        const bool want = c.walk > 0 && !gap && (wa > 0 || wb > 0);
        if (c.walk > 0 && !want) { lastWalk[side].ok = false; continue; }
        auto rowW = [&](const Row& q, double wd) {
          WalkRow o; o.ok = true;
          const double hh = half(q), up = c.walk > 0 ? raiseAt(q.x, q.z) : 0, od = hh + wd;
          const double ix = q.x + sg * q.nx * hh, iz = q.z + sg * q.nz * hh, ox = q.x + sg * q.nx * od, oz = q.z + sg * q.nz * od;
          const int tag = C_TOP + C_WALK;
          const int inn = w.put(ix, iz, enc(q.h, up), cell, sg * hh, q.s, hh, tag), out = w.put(ox, oz, enc(q.h, up), cell, sg * od, q.s, hh, tag);
          if (!fine) {
            o.id[0] = o.id[1] = inn; o.id[2] = o.id[3] = out;
            o.id[4] = w.put(ox, oz, enc(q.h, up - WALL_M), cell, sg * od, q.s, hh, tag);
          } else {
            o.id[0] = w.put(ix, iz, enc(q.h, 0), cell, sg * hh, q.s, hh, tag); o.id[1] = inn; o.id[2] = out;
            o.id[3] = w.put(ox, oz, enc(q.h, up), cell, 0, q.s, hh, 0);
            o.id[4] = w.put(ox, oz, enc(q.h, up - WALL_M), cell, 0, q.s, hh, 0);
          }
          return o;
        };
        const WalkRow qa = lastWalk[side].ok ? lastWalk[side] : rowW(a, wa), qb = rowW(b, wb);
        if (c.walk > 0) { if (fine) w.quad(qa.id[0], qa.id[1], qb.id[0], qb.id[1]); w.quad(qa.id[1], qa.id[2], qb.id[1], qb.id[2]); }
        if (!inLane(mx + sg * a.nx * (a.half + wa + 0.6), mz + sg * a.nz * (a.half + wa + 0.6), isKin)) w.quad(qa.id[3], qa.id[4], qb.id[3], qb.id[4]);
        lastWalk[side] = qb;
      }
    }
  }

  void nodeMesh(int n) {
    const Node& node = g.nodes[n];
    if (hyp(node.x, node.z) > NEAR_M) return;
    const auto arms = armsAround(g, n, paths);
    const int na = (int)arms.size();
    if (na < 2 || (na == 2 && cosBetween(arms[0], arms[1]) <= -0.5)) return;
    const double h0 = heightAt(node.x, node.z), nodeUp = raiseAt(node.x, node.z);
    struct Side { bool ok = false; XZ curb, outer; double wd, h; };
    auto edgeOf = [&](const Around& a, int right) {
      Side o;
      const auto it = sections.find(mouthKey(n, a.chain, a.start, a.mid));
      if (it == sections.end()) return o;
      const Row& r = it->second;
      const int sg = a.start ? right : -right;
      const double wd = sg > 0 ? r.wPos : r.wNeg;
      auto p = [&](double d) { return XZ{r.x + sg * r.nx * d, r.z + sg * r.nz * d}; };
      o.ok = true; o.curb = p(r.half); o.outer = p(r.half + wd); o.wd = wd; o.h = r.h;
      return o;
    };
    struct RP { double x, z, h; };
    std::vector<RP> ring;
    const int JR = 5, code = C_TOP + C_JUNCTION;
    const double size = 10 + LAYER, wsz = 6;
    for (int i = 0; i < na; i++) {
      const Around &A = arms[i], &B = arms[(i + 1) % na];
      const Side al = edgeOf(A, -1), ar = edgeOf(A, 1), bl = edgeOf(B, -1);
      if (!al.ok || !ar.ok || !bl.ok) continue;
      ring.push_back({al.curb.x, al.curb.z, al.h}); ring.push_back({ar.curb.x, ar.curb.z, ar.h});
      auto ctrl = [&](XZ p, XZ q) {
        const double den = A.dx * B.dz - A.dz * B.dx;
        const XZ mid{(p.x + q.x) / 2, (p.z + q.z) / 2};
        if (std::fabs(den) < 0.25) return mid;
        const double t = ((q.x - p.x) * B.dz - (q.z - p.z) * B.dx) / den;
        const XZ c{p.x + A.dx * t, p.z + A.dz * t};
        return hyp(c.x - mid.x, c.z - mid.z) > 1.2 * hyp(q.x - p.x, q.z - p.z) ? mid : c;
      };
      const XZ c0 = ctrl(ar.curb, bl.curb), c1 = ctrl(ar.outer, bl.outer);
      auto bez = [](XZ p, XZ c, XZ q, double t) { return XZ{(1 - t) * (1 - t) * p.x + 2 * (1 - t) * t * c.x + t * t * q.x, (1 - t) * (1 - t) * p.z + 2 * (1 - t) * t * c.z + t * t * q.z}; };
      const bool band = ar.wd > 0.3 || bl.wd > 0.3;
      int prev[5]; bool has = false, moved = false;
      double run = 0;
      XZ lastIn{};
      for (int k = 0; k <= JR; k++) {
        const double t = (double)k / JR;
        const XZ q = bez(ar.curb, c0, bl.curb, t), o = bez(ar.outer, c1, bl.outer, t);
        const double h = mix(ar.h, bl.h, t), wd = hyp(o.x - q.x, o.z - q.z);   // 한쪽이라도 NaN 이면 NaN
        if (k > 0 && k < JR) ring.push_back({q.x, q.z, h});
        if (moved) run += hyp(q.x - lastIn.x, q.z - lastIn.z);
        lastIn = q; moved = true;
        const bool blocked = inLane((q.x + o.x) / 2, (q.z + o.z) / 2, [&](int tag) { return tag == A.chain || tag == B.chain; });
        if (!band || blocked) { has = false; continue; }
        const int tag = C_TOP + C_WALK;
        const int cur[5] = {w.put(q.x, q.z, enc(h, 0), wsz, 0, run, 0, tag), w.put(q.x, q.z, enc(h, nodeUp), wsz, 0, run, 0, tag), w.put(o.x, o.z, enc(h, nodeUp), wsz, wd, run, 0, tag),
                            w.put(o.x, o.z, enc(h, nodeUp), wsz, 0, run, 0, 0), w.put(o.x, o.z, enc(h, nodeUp - WALL_M), wsz, 0, run, 0, 0)};
        if (has) { w.quad(prev[0], prev[1], cur[0], cur[1]); w.quad(prev[1], prev[2], cur[1], cur[2]); w.quad(prev[3], prev[4], cur[3], cur[4]); }
        std::copy(cur, cur + 5, prev); has = true;
      }
    }
    if (ring.size() < 3) return;
    auto put = [&](double x, double z, double h) { return w.put(x, z, enc(h, 0), size, 0, 512, 60, code); };
    const int center = put(node.x, node.z, h0);
    Ids inner, outer;
    for (const RP& q : ring) inner.push_back(put((q.x + node.x) / 2, (q.z + node.z) / 2, (h0 + q.h) / 2));
    for (const RP& q : ring) outer.push_back(put(q.x, q.z, q.h));
    for (size_t i = 0; i < ring.size(); i++) {
      const size_t j = (i + 1) % ring.size();
      w.tri(center, inner[i], inner[j]);
      w.quad(inner[i], outer[i], inner[j], outer[j]);
    }
  }

  void run() {
    std::vector<Edge> near;
    for (const Edge& e : in.edges) for (int k = 0; k < e.n; k++) {
      const XZ p = e.at(k);
      if (hyp(p.x, p.z) < NEAR_M || (k > 0 && segDist0(e.at(k - 1), p) < NEAR_M)) { near.push_back(e); break; }
    }
    if (!near.empty()) {
      g = buildGraph(near);
      for (const Chain& c : g.chains) paths.push_back(pathOf(c));
      mouths = solveMouths(g, paths);
      const float* R = in.heights;
      const size_t n = in.nHeights / 4;
      if (n >= 2) for (size_t i = 0; i + 1 < n; i++) if (!(R[4 * i + 3] < 0)) rows.add({R[4 * i], R[4 * i + 1], R[4 * i + 4], R[4 * i + 5], R[4 * i + 2], R[4 * i + 6], 0}, 4);
      for (int ci = 0; ci < (int)g.chains.size(); ci++) {
        const auto& p = paths[ci].pts;
        const double h = g.chains[ci].half;
        for (size_t k = 1; k < p.size(); k++) lanes.add({p[k - 1].x, p[k - 1].z, p[k].x, p[k].z, h, h, ci}, h + 4);
      }
      for (const Blocker& d : in.decks) for (int k = 1; k < d.n; k++) {
        if (d.lifts[k - 1] > 1.5 && d.lifts[k] > 1.5) continue;
        const double ax = d.p[2 * k - 2], az = d.p[2 * k - 1];
        if (hyp(ax, az) < NEAR_M + 100) lanes.add({ax, az, d.p[2 * k], d.p[2 * k + 1], d.halfM, d.halfM, -1}, d.halfM + 4);
      }
      for (int ci = 0; ci < (int)g.chains.size(); ci++) chainMesh(g.chains[ci], ci);
      for (int n2 = 0; n2 < (int)g.nodes.size(); n2++) nodeMesh(n2);
    }
    w.refine();
  }
};

// ── 먼 리본(farRoads.ts) ──
static constexpr double RING_Z13_M = 3000, RING_Z11_M = 12000, RING_Z9_M = 30000, FAR_LIFT_M = 0.6;
static constexpr double RANK_FAR_M[7] = {1800, 3000, 8000, 12000, 20000, 30000, 30000};

static std::vector<FarLine> clipRing(const FarLine& l, double r0, double r1) {
  std::vector<FarLine> out;
  FarLine cur{{}, {}, {}, l.widthM, l.rank, l.rail, l.deck};
  auto flush = [&]() { if (cur.pts.size() > 1) out.push_back(cur); cur.pts.clear(); cur.lifts.clear(); cur.elev.clear(); };
  for (size_t k = 1; k < l.pts.size(); k++) {
    const XZ a = l.pts[k - 1], b = l.pts[k];
    double at[6] = {0};
    int n = 1;
    n += circleCuts(a, b, r0, at + n);
    n += circleCuts(a, b, r1, at + n);
    at[n++] = 1;
    std::sort(at, at + n);
    auto put = [&](double t) {
      cur.pts.push_back({a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t});
      if (l.deck) { cur.lifts.push_back(l.lifts[k - 1] + (l.lifts[k] - l.lifts[k - 1]) * t); cur.elev.push_back(l.elev[k - 1] + (l.elev[k] - l.elev[k - 1]) * t); }
    };
    for (int i = 0; i + 1 < n; i++) {
      const double m = (at[i] + at[i + 1]) / 2, r = hyp(a.x + (b.x - a.x) * m, a.z + (b.z - a.z) * m);
      if (r < r0 || r > r1) { flush(); continue; }
      if (cur.pts.empty()) put(at[i]);
      put(at[i + 1]);
    }
  }
  flush();
  return out;
}

static void ribbon(Writer& w, const FarLine& l, double walkM) {
  const int n = (int)l.pts.size();
  const double half = l.widthM * 0.5, far = RANK_FAR_M[l.rank];
  auto dir = [&](int k) { const XZ a = l.pts[k - 1], b = l.pts[k]; double q = hyp(b.x - a.x, b.z - a.z); if (q == 0) q = 1; return XZ{(b.x - a.x) / q, (b.z - a.z) / q}; };
  struct R { double x, z, ang, m, y, fade; };
  std::vector<R> rows;
  auto row = [&](double x, double z, double tx, double tz, double m, double lift, double elev) {
    const double r = hyp(x, z), fade = std::min(1.0, std::max(0.0, (far - r) / (0.3 * far)));
    rows.push_back({x, z, std::atan2(tx, -tz), m, l.deck && lift >= 2 ? elev : DRAPE_BASE + FAR_LIFT_M + lift, fade});
  };
  for (int k = 0; k < n; k++) {
    const XZ p = l.pts[k], a = k > 0 ? dir(k) : dir(1), b = k + 1 < n ? dir(k + 1) : a;
    double tx = a.x + b.x, tz = a.z + b.z;
    const double t = hyp(tx, tz);
    if (t < 1e-3) { tx = b.x; tz = b.z; } else { tx /= t; tz /= t; }
    row(p.x, p.z, tx, tz, 1 / std::max(0.6, t / 2), l.deck ? l.lifts[k] : 0, l.deck ? l.elev[k] : 0);
    if (k + 1 == n) break;
    const XZ q = l.pts[k + 1];
    const double len = hyp(q.x - p.x, q.z - p.z), step = std::max(40.0, 0.02 * hyp((p.x + q.x) / 2, (p.z + q.z) / 2)), m = std::ceil(len / step);
    for (int i = 1; i < m; i++) {
      const double f = i / m;
      row(p.x + (q.x - p.x) * f, p.z + (q.z - p.z) * f, b.x, b.z, 1, l.deck ? l.lifts[k] + (l.lifts[k + 1] - l.lifts[k]) * f : 0, l.deck ? l.elev[k] + (l.elev[k + 1] - l.elev[k]) * f : 0);
    }
  }
  auto pass = [&](double hw, int layer, int bits) {
    int prev = -1;
    for (size_t i = 0; i < rows.size(); i++) {
      const R& r = rows[i];
      const double code = C_FAR + C_TOP + bits + 64 * roundJs(r.fade * 63), size = std::min(500.0, std::max(20.0, 0.02 * hyp(r.x, r.z))) + layer * LAYER;
      const int v = w.put(r.x, r.z, r.y, size, -hw * r.m, r.ang, half, code);
      w.put(r.x, r.z, r.y, size, hw * r.m, r.ang, half, code);
      if (prev >= 0 && (r.fade > 0 || rows[i - 1].fade > 0)) w.quad(prev, prev + 1, v, v + 1);
      prev = v;
    }
  };
  if (walkM > 0) pass(half + walkM, 0, C_WALK);
  pass(half, 1 + l.rank, l.rail ? C_RAIL : 0);
}

static std::vector<XZ> thin(const Edge& e, double tol) {
  std::vector<XZ> out;
  std::vector<uint8_t> keep(e.n, e.n < 3 ? 1 : 0);
  if (e.n >= 3) {
    keep[0] = keep[e.n - 1] = 1;
    std::vector<std::pair<int, int>> stack{{0, e.n - 1}};
    while (!stack.empty()) {
      const auto [a, b] = stack.back(); stack.pop_back();
      const XZ p = e.at(a), q = e.at(b);
      const double ex = q.x - p.x, ez = q.z - p.z, l2 = ex * ex + ez * ez;
      double worst = tol; int at = -1;
      for (int k = a + 1; k < b; k++) {
        const XZ c = e.at(k);
        const double t = l2 > 1e-9 ? std::min(1.0, std::max(0.0, ((c.x - p.x) * ex + (c.z - p.z) * ez) / l2)) : 0, d = hyp(c.x - p.x - ex * t, c.z - p.z - ez * t);
        if (d > worst) { worst = d; at = k; }
      }
      if (at > 0) { keep[at] = 1; stack.push_back({a, at}); stack.push_back({at, b}); }
    }
  }
  for (int k = 0; k < e.n; k++) if (keep[k]) out.push_back(e.at(k));
  return out;
}

/** 작게 싼 도로 타일(RDC1, roadTilePack.ts)에서 먼 리본에 쓰는 것만. 깨졌으면 false */
static bool readFarTile(const uint8_t* d, size_t len, double lat, double lon, int minRank, std::vector<FarLine>& out) {
  static constexpr int RANK[12] = {6, 5, 4, 3, 2, 1, 0, 4, 3, 3, 2, 2};   // RDN1_CLASS_NAMES 차례
  if (len < 56) return false;
  uint32_t h[10]; double origin[2];
  std::memcpy(h, d, 40); std::memcpy(origin, d + 40, 16);
  if (h[0] != 0x31434452 || h[2] == 0 || !(std::fabs(origin[0]) <= 86) || !(std::fabs(origin[1]) <= 180)) return false;
  const size_t nE = h[3], nP = h[4], nD = h[5];
  size_t at = 56;
  auto col = [&](size_t n, std::vector<int32_t>& o) {
    if (at >= len) return false;
    const int planes = d[at++];
    if (planes > 4 || n > len || at + n * planes > len) return false;
    o.assign(n, 0);
    for (size_t k = 0; k < n; k++) { uint32_t v = 0; for (int b = 0; b < planes; b++) v |= (uint32_t)d[at + b * n + k] << (8 * b); o[k] = (int32_t)(v >> 1) ^ -(int32_t)(v & 1); }
    at += n * planes;
    return true;
  };
  std::vector<int32_t> kind, width, lanes, layer, count, x, y, z, lift;
  if (!col(nE, kind) || !col(nE, width) || !col(nE, lanes) || !col(nE, layer) || !col(nE, count) || !col(nP, x) || !col(nP, y) || !col(nP, z) || !col(nD, lift)) return false;
  const double q = h[2], kx = 111320 * std::cos((origin[0] * 3.14159265358979323846) / 180), mLon = 111320 * std::max(0.2, std::cos((lat * 3.14159265358979323846) / 180));
  int64_t px = 0, py = 0;
  size_t p = 0, dp = 0;
  for (size_t e = 0; e < nE; e++) {
    const int cls = kind[e] & 15, flags = kind[e] >> 8;
    const bool baked = (flags & 128) != 0;
    const size_t n = (size_t)count[e];
    if (p + n > nP || (baked && dp + n > nD)) return false;
    const int rank = cls < 12 ? RANK[cls] : 1;
    const bool use = !(flags & 2) && rank >= minRank && !(baked && layer[e] < 0);
    FarLine l{{}, {}, {}, width[e] * 0.1, rank, cls >= 7 && cls < 12, baked};
    int32_t zz = 0;
    for (size_t k = 0; k < n; k++, p++) {
      px += x[p]; py += y[p]; zz += z[p];
      if (!use) continue;
      l.pts.push_back({(origin[1] + px / (q * kx) - lon) * mLon, -(origin[0] + py / (q * 111320) - lat) * 111320});
      if (zz == -32768) l.deck = false;
      if (baked) { l.lifts.push_back(lift[dp + k] * 0.1); l.elev.push_back(zz * 0.1); }
    }
    if (baked) dp += n;
    if (use) out.push_back(std::move(l));
  }
  return p == nP;
}

// ── 칸 정렬(viewCells.ts) ──
static inline int spread(int v) { int x = v & 0xff; x = (x | (x << 4)) & 0x0f0f; x = (x | (x << 2)) & 0x3333; return (x | (x << 1)) & 0x5555; }
static inline int cellKey(double x, double z) {
  const bool fine = std::fabs(x) < 5000 && std::fabs(z) < 5000;
  const double m = fine ? 250 : 4000;
  const int i = (int)clamp(std::floor(x / m) + 128, 0, 255), j = (int)clamp(std::floor(z / m) + 128, 0, 255);
  return (fine ? 0 : 65536) + (spread(i) | (spread(j) << 1));
}
/** [정점 수, 색인 수, 칸 수, 0] 정점 i16 × 8(mesh_verts_bake.h) · 칸 순서 색인 u32 · 칸마다 start, count u32 · 범위 f32 × 4 */
static std::vector<uint8_t> packMesh(const Writer& w) {
  const size_t nT = w.idx.size() / 3;
  std::vector<int> slotOf(131072, -1), slot(nT), keys;
  std::vector<uint32_t> cnt;
  std::vector<std::array<float, 4>> box;
  for (size_t t = 0; t < nT; t++) {
    const float *a = &w.v[(size_t)w.idx[3 * t] * FLOATS], *b = &w.v[(size_t)w.idx[3 * t + 1] * FLOATS], *c = &w.v[(size_t)w.idx[3 * t + 2] * FLOATS];
    int& s = slotOf[cellKey(((double)a[0] + b[0] + c[0]) / 3, ((double)a[1] + b[1] + c[1]) / 3)];
    if (s < 0) { s = (int)keys.size(); keys.push_back((int)(&s - slotOf.data())); cnt.push_back(0); box.push_back({INFINITY, INFINITY, -INFINITY, -INFINITY}); }
    slot[t] = s; cnt[s]++;
    auto& o = box[s];
    for (const float* p : {a, b, c}) { o[0] = std::min(o[0], p[0]); o[1] = std::min(o[1], p[1]); o[2] = std::max(o[2], p[0]); o[3] = std::max(o[3], p[1]); }
  }
  const size_t n = keys.size(), nVert = w.v.size() / FLOATS, nV = nVert * mverts::ROAD_INTS * 2, nI = w.idx.size() * 4;
  Ids order(n);
  for (size_t i = 0; i < n; i++) order[i] = (int)i;
  std::sort(order.begin(), order.end(), [&](int a, int b) { return keys[a] < keys[b]; });
  std::vector<uint8_t> out(16 + nV + nI + n * 24);
  const uint32_t head[4] = {(uint32_t)nVert, (uint32_t)w.idx.size(), (uint32_t)n, 0};
  std::memcpy(out.data(), head, 16);
  int16_t* vert = reinterpret_cast<int16_t*>(out.data() + 16);
  for (size_t i = 0; i < nVert; i++) mverts::packRoad(&w.v[i * FLOATS], vert + i * mverts::ROAD_INTS);
  uint32_t* idx = reinterpret_cast<uint32_t*>(out.data() + 16 + nV);
  uint32_t *start = idx + w.idx.size(), *count = start + n;
  float* bx = reinterpret_cast<float*>(count + n);
  std::vector<uint32_t> at(n);
  uint32_t o = 0;
  for (size_t c = 0; c < n; c++) {
    const int k = order[c];
    start[c] = o; count[c] = cnt[k] * 3; at[k] = o; o += cnt[k] * 3;
    std::copy(box[k].begin(), box[k].end(), bx + 4 * c);
  }
  for (size_t t = 0; t < nT; t++) { uint32_t& p = at[slot[t]]; idx[p] = w.idx[3 * t]; idx[p + 1] = w.idx[3 * t + 1]; idx[p + 2] = w.idx[3 * t + 2]; p += 3; }
  return out;
}

/** 차도까지의 거리 지도(rasterRoadMask) */
static void rasterMask(const std::vector<Edge>& edges, int size, double halfM, double sdfHalfPx, uint8_t* data) {
  const double span = (4 * sdfHalfPx * halfM) / size, cell = (2 * halfM) / size;
  for (const Edge& e : edges) {
    const double half = e.widthM * 0.5, r = half + span / 2, r2 = r * r;
    for (int k = 1; k < e.n; k++) {
      const XZ a = e.at(k - 1), b = e.at(k);
      const double ex = b.x - a.x, ez = b.z - a.z, l2 = ex * ex + ez * ez;
      auto lo = [&](double v) { return std::max(0.0, std::floor((v - r + halfM) / cell)); };
      auto hi = [&](double v) { return std::min(size - 1.0, std::floor((v + r + halfM) / cell)); };
      const double i0 = lo(std::min(a.x, b.x)), i1 = hi(std::max(a.x, b.x)), j1 = hi(std::max(a.z, b.z));
      for (double j = lo(std::min(a.z, b.z)); j <= j1; j++) {
        const double z = (j + 0.5) * cell - halfM - a.z;
        for (double i = i0; i <= i1; i++) {
          uint8_t& o = data[(size_t)j * size + (size_t)i];
          if (o == 255) continue;
          const double x = (i + 0.5) * cell - halfM - a.x, t = l2 > 1e-6 ? std::min(1.0, std::max(0.0, (x * ex + z * ez) / l2)) : 0, dx = x - ex * t, dz = z - ez * t, d2 = dx * dx + dz * dz;
          if (d2 > r2) continue;
          const double v = std::max(0.0, std::min(255.0, roundJs((0.5 + (half - std::sqrt(d2)) / span) * 255)));
          if (v > o) o = (uint8_t)v;
        }
      }
    }
  }
}

// ── 건물 마당(buildingAprons.ts buildBuildingApronMesh) ──
/** 거의 일직선인 꼭짓점까지 정리 */
static fring::Ring cleanYard(const fring::Ring& p) {
  const fring::Ring d = fring::dropShort(p, 0.35);
  const size_t n = d.size();
  if (n < 4) return d;
  fring::Ring out;
  for (size_t i = 0; i < n; i++) {
    const auto &a = d[(i + n - 1) % n], &b = d[i], &c = d[(i + 1) % n];
    const double ax = b.x - a.x, az = b.z - a.z, bx = c.x - b.x, bz = c.z - b.z, la = hyp(ax, az), lb = hyp(bx, bz);
    if (la < 1e-4 || lb < 1e-4 || (ax * bx + az * bz) / (la * lb) > 0.996) continue;
    out.push_back(b);
  }
  return out.size() >= 3 ? out : d;
}
/** 발자국 하나의 마당: 바깥 연석 띠와 안쪽 면. 멀거나 물에 걸치면 깔지 않음 */
static void emitYard(Writer& w, const fring::Ring& fp, const fring::Water& water, std::vector<int>& tris) {
  static constexpr double H = -10000 + 0.04, BAND = 0.45, EDGE = 0.12, CODE = 1 + 2 + 4;   // 차례: 땅 위 4 cm, 연석 띠 폭, 바깥 가로, TOP + WALK + JUNCTION
  const size_t n0 = fp.size();
  double sx = 0, sz = 0;
  for (const auto& p : fp) { sx += p.x; sz += p.z; }
  const double cx = sx / (double)n0, cz = sz / (double)n0, d = hyp(cx, cz);
  if (!(d <= NEAR_M + 16)) return;
  if (water.any()) {
    if (water.at(cx, cz)) return;
    double wet = 0, total = 0;
    for (size_t i = 0, step = n0 > 16 ? (n0 + 15) / 16 : 1; i < n0; i += step, total++) if (water.at(fp[i].x, fp[i].z)) wet++;
    if (wet / total >= 0.30) return;
  }
  fring::Ring base = cleanYard(fp);
  if (base.size() < 3) return;
  const double signedA = bld_detail::signedAreaXZ(base), area = std::fabs(signedA);
  if (!(area >= 4)) return;
  if (signedA < 0) std::reverse(base.begin(), base.end());
  const double yard = std::max(2.2, std::min(3.5, 2.0 + std::sqrt(area) * 0.045)), pad = std::max(0.4, yard - BAND);
  fring::Ring outer = fring::offset(base, yard, 1.9, 0.45), inner = fring::offset(base, pad, 1.9, 0.45);
  const double oA = bld_detail::signedAreaXZ(outer), iA = bld_detail::signedAreaXZ(inner);
  tris.clear();
  if (oA > iA && iA > area * 0.5) bld_detail::triangulatePolygonXZ(inner, tris);
  if (tris.size() < 3) {
    outer = fring::padBox(base, yard); inner = fring::padBox(base, pad);
    bld_detail::triangulatePolygonXZ(inner, tris);
    if (tris.size() < 3) return;
  }
  const double size = clamp(6 + (d - 150) / 60, 6, 14);
  const int n = (int)outer.size(), at = (int)(w.v.size() / FLOATS);   // 꼭짓점마다 [바깥, 안쪽 띠, 안쪽 면]
  for (int i = 0; i < n; i++) {
    w.put(outer[i].x, outer[i].z, H, size, EDGE, 0, 0, CODE);
    w.put(inner[i].x, inner[i].z, H, size, EDGE + BAND, 0, 0, CODE);
    w.put(inner[i].x, inner[i].z, H, size, 2, 0, 0, CODE);
  }
  for (int i = 0; i < n; i++) { const int a = at + 3 * i, b = at + 3 * ((i + 1) % n); w.quad(a, b, a + 1, b + 1); }
  for (size_t t = 0; t + 2 < tris.size(); t += 3) w.tri(at + 3 * tris[t] + 2, at + 3 * tris[t + 2] + 2, at + 3 * tris[t + 1] + 2);
}

/**
 * 가까운 도로 타일(RDC1, gzip 도 됨)을 관측점 기준 m 로 풀어 숫자 열로. 읽는 쪽: roadTileLocal.ts
 * 출력: u32 8칸 ['RDL1', 깃발, 엣지, 점, 상판 점, 선 구조물, 그 점, 점 구조물], i32 엣지 × 5 [종류, 폭 0.1 m, 차로, 층, 점 수], i32 선 × 4 [종류, 높이 0.1 m, 상판 위, 점 수] (8 바이트로 맞춤),
 *   f64 점 [동, 남]…, 점 높이(없으면 NaN), 상판 띄움, 상판 기울기(라디안), 선 점 [동, 남]…, 선 점 높이, 점 구조물 × 8 [동, 남, 높이, 종류, 키, 폭, 방향(라디안), 상판 위]
 * only: 1 = 땅속으로 내려가는 상판만, 2 = 도로 없이 시설물 선만(먼 다리의 주탑 · 케이블). 다른 꼴(RDN1)이거나 깨졌으면 빈 배열
 */
static std::vector<uint8_t> localTile(const std::vector<uint8_t>& b, double lat, double lon, int only) {
  const uint8_t* d = b.data();
  const size_t len = b.size();
  if (len < 56) return {};
  uint32_t h[10]; double org[2];
  std::memcpy(h, d, 40); std::memcpy(org, d + 40, 16);
  if (h[0] != 0x31434452 || h[2] == 0 || !(std::fabs(org[0]) <= 86) || !(std::fabs(org[1]) <= 180)) return {};
  const size_t nE = h[3], nP = h[4], nD = h[5], nL = h[6], nQ = h[7], nK = h[8];
  size_t at = 56;
  std::vector<int32_t> c[23];
  const size_t rows[23] = {nE, nE, nE, nE, nE, nP, nP, nP, nD, nD, nL, nL, nL, nL, nQ, nQ, nQ, nK, nK, nK, nK, nK, nK};
  const auto col = [&](size_t n, std::vector<int32_t>& o) {
    if (at >= len) return false;
    const size_t planes = d[at++];
    if (planes > 4 || n > ((size_t)1 << 26) || at + n * planes > len || (!planes && n > len * 64)) return false;
    o.assign(n, 0);
    for (size_t p = 0; p < planes; p++) { const uint8_t* q = d + at + p * n; for (size_t k = 0; k < n; k++) o[k] |= (int32_t)((uint32_t)q[k] << (8 * p)); }
    for (size_t k = 0; k < n; k++) { const uint32_t v = (uint32_t)o[k]; o[k] = (int32_t)(v >> 1) ^ -(int32_t)(v & 1); }
    at += n * planes;
    return true;
  };
  for (int i = 0; i < 23; i++) if (!col(rows[i], c[i])) return {};
  std::vector<int32_t> yaw, onDeck;
  if (!col(nK, yaw) || !col(nK, onDeck)) return {};
  constexpr double PI = 3.14159265358979323846, M = 111320;
  const double q = h[2], kx = 1 / (M * std::cos((org[0] * PI) / 180) * q), ky = 1 / (M * q), mLon = M * std::max(0.2, std::cos((lat * PI) / 180)), NaN = std::nan("");
  const auto sums = [](const std::vector<int32_t>& v, size_t want) { uint64_t s = 0; for (const int32_t n : v) { if (n < 0) return false; s += (uint32_t)n; } return s == want; };
  if (!sums(c[4], nP) || !sums(c[13], nQ)) return {};
  const auto east = [&](double px) { return (org[1] + px * kx - lon) * mLon; };
  const auto south = [&](double py) { return -(org[0] + py * ky - lat) * M; };
  const auto keep = [&](size_t i) { const int f = c[0][i] >> 8; return !only || (only == 1 && !(f & 2) && (f & 128) && c[3][i] < 0 && c[4][i] >= 2); };
  uint32_t head[8] = {0x314c4452, h[1] >> 8, 0, 0, 0, 0, 0, 0};
  for (size_t i = 0; i < nE; i++) if (keep(i)) { head[2]++; head[3] += (uint32_t)c[4][i]; if ((c[0][i] >> 8) & 128) head[4] += (uint32_t)c[4][i]; }
  if (only != 1) { head[5] = (uint32_t)nL; head[6] = (uint32_t)nQ; }
  if (!only) head[7] = (uint32_t)nK;
  const size_t ints = ((size_t)head[2] * 5 + (size_t)head[5] * 4 + 1) & ~(size_t)1, nF = (size_t)head[3] * 3 + (size_t)head[4] * 2 + (size_t)head[6] * 3 + (size_t)head[7] * 8;
  std::vector<uint8_t> out(32 + ints * 4 + nF * 8);
  std::memcpy(out.data(), head, 32);
  int32_t* oi = reinterpret_cast<int32_t*>(out.data() + 32);
  double *xz = reinterpret_cast<double*>(out.data() + 32 + ints * 4), *z = xz + (size_t)head[3] * 2, *lift = z + head[3], *bank = lift + head[4];
  double *lxz = bank + head[4], *lz = lxz + (size_t)head[6] * 2, *prop = lz + head[6];
  int64_t px = 0, py = 0;
  for (size_t i = 0, k = 0, dk = 0; i < nE; i++) {
    const bool use = keep(i), deck = (c[0][i] >> 8) & 128;
    const size_t n = (size_t)c[4][i];
    if (deck && dk + n > nD) return {};
    int64_t pz = 0;
    for (size_t e = k + n; k < e; k++) {
      px += c[5][k]; py += c[6][k]; pz += c[7][k];
      if (!use) continue;
      *xz++ = east((double)px); *xz++ = south((double)py); *z++ = pz == -32768 ? NaN : (double)pz * 0.1;
    }
    if (use) for (int j = 0; j < 5; j++) *oi++ = c[j][i];
    if (!deck) continue;
    if (use) for (size_t j = dk; j < dk + n; j++) { *lift++ = c[8][j] * 0.1; *bank++ = (c[9][j] * 0.25 * PI) / 180; }
    dk += n;
  }
  if (only == 1) return out;
  px = py = 0;
  for (size_t i = 0, k = 0; i < nL; i++) {
    for (int j = 10; j < 14; j++) *oi++ = c[j][i];
    int64_t pz = 0;
    for (size_t e = k + (size_t)c[13][i]; k < e; k++) { px += c[14][k]; py += c[15][k]; pz += c[16][k]; *lxz++ = east((double)px); *lxz++ = south((double)py); *lz++ = pz == -32768 ? NaN : (double)pz * 0.1; }
  }
  if (only) return out;
  px = py = 0;
  for (size_t i = 0; i < nK; i++) {
    px += c[17][i]; py += c[18][i];
    const double r[8] = {east((double)px), south((double)py), c[19][i] == -32768 ? NaN : c[19][i] * 0.1, (double)c[20][i], c[21][i] * 0.1, c[22][i] * 0.2, (yaw[i] * 0.01 * PI) / 180, (double)(onDeck[i] == 1)};
    std::copy(r, r + 8, prop); prop += 8;
  }
  return out;
}
}  // namespace road

/**
 * 입력(roadMeshNative.ts): u32 [f64 수, 노면 줄 f32 수, 마당을 깔 발자국 f32 수, 발자국 수, 타일 수, 물 지도 바이트 수] + 타일마다 u32 [길이, 줌] (8 바이트로 맞춤) + f64 · f32 노면 줄 · f32 발자국 · u32 발자국마다 점 수 · 물 지도 · 타일 바이트(저마다 4 로 맞춤).
 * f64: [일(3 = 메시, 2 = 지도, 4 = 타일 풀기), lat, lon, 노란 중앙선, 좌측통행, 엣지 수, 상판 수, 먼 선 수, 지도 수] 뒤에 차례로, 메시면 그 뒤에 [넓은 물 지도 크기, 반폭, 촘촘한 것 크기, 반폭]. 결과가 비면 깨진 입력.
 * 타일 풀기는 [4, lat, lon, 고르기(localTile 의 only), 0…] 과 타일 한 장만 받아 localTile 꼴로 돌려줌.
 */
static std::vector<uint8_t> buildRoads(const uint8_t* in, size_t len) {
  using namespace road;
  if (len < 24 || len % 4) return {};
  uint32_t h[6];
  std::memcpy(h, in, 24);
  size_t at = 24 + (size_t)h[4] * 8;
  if (h[4] > 4096 || at > len) return {};
  auto take = [&](size_t bytes) -> const uint8_t* { if (bytes > len || at + bytes > len) return nullptr; const uint8_t* p = in + at; at += (bytes + 3) & ~(size_t)3; return p; };
  const uint8_t *bN = take((size_t)h[0] * 8), *bH = bN ? take((size_t)h[1] * 4) : nullptr, *bV = bH ? take((size_t)h[2] * 4) : nullptr, *bI = bV ? take((size_t)h[3] * 4) : nullptr, *bW = bI ? take(h[5]) : nullptr;
  if (!bW || h[0] < 9) return {};
  std::vector<double> num(h[0]);
  std::memcpy(num.data(), bN, num.size() * 8);
  std::vector<float> heights(h[1]);
  if (h[1]) std::memcpy(heights.data(), bH, (size_t)h[1] * 4);
  // 깨진 좌표가 끝없이 잘게 나뉘지 않게: 먼 도로까지 1000 km, 가까운 도로 · 상판은 60 km, 폭 500 m 안
  auto within = [](const double* v, size_t n, double lim) { for (size_t k = 0; k < n; k++) if (!(std::fabs(v[k]) <= lim)) return false; return true; };
  if (!within(num.data(), num.size(), 1e6)) return {};
  for (const float v : heights) if (!(std::fabs(v) <= 1e6f)) return {};
  if (num[0] == 4) {
    uint32_t n;
    if (h[4] != 1 || !(std::fabs(num[1]) <= 90)) return {};
    std::memcpy(&n, in + 24, 4);
    const uint8_t* p = take(n);
    return p ? localTile(gunzipOrCopy(p, n, (size_t)64 << 20), num[1], num[2], num[3] == 2 ? 2 : num[3] != 0) : std::vector<uint8_t>();
  }
  if (num[0] != 2 && num[0] != 3) return {};
  const double *d = num.data() + 9, *end = num.data() + num.size();
  bool ok = true;
  auto need = [&](double n) { if (!(n >= 0) || n > (double)(end - d)) ok = false; return ok; };
  NearInput near;
  near.yellow = num[3] != 0; near.leftDrive = num[4] != 0;
  for (double i = 0; ok && i < num[5]; i++) {   // [점 수, 폭, 보도, 묶는 거리, 차로, 등급 이름, 순위, 표시] + 점
    if (!need(8) || !need(8 + d[0] * 2)) break;
    if (!within(d + 8, (size_t)d[0] * 2, 6e4) || !within(d + 1, 3, 500)) return {};
    const int bits = (int)d[7];
    near.edges.push_back({d + 8, (int)d[0], d[1], d[2], d[3], (int)d[4], (int)d[5], (int)clamp(d[6], 0, 6), (bits & 1) != 0, (bits & 2) != 0, (bits & 4) != 0, (bits & 8) != 0, (bits & 16) != 0});
    d += 8 + near.edges.back().n * 2;
  }
  for (double i = 0; ok && i < num[6]; i++) {   // [점 수, 반폭] + 점 + 띄움
    if (!need(2) || !need(2 + d[0] * 3)) break;
    if (!within(d + 2, (size_t)d[0] * 3, 6e4) || !within(d + 1, 1, 500)) return {};
    const int n = (int)d[0];
    near.decks.push_back({d + 2, d + 2 + 2 * n, n, d[1]});
    d += 2 + 3 * n;
  }
  std::vector<FarLine> far[2];
  for (double i = 0; ok && i < num[7]; i++) {   // [점 수, 폭, 순위, 철도, 상판, 고리] + 점 + (띄움 + 고도)
    if (!need(6) || !need(6 + d[0] * (d[4] != 0 ? 4 : 2))) break;
    const int n = (int)d[0];
    FarLine l{{}, {}, {}, d[1], (int)clamp(d[2], 0, 6), d[3] != 0, d[4] != 0};
    auto& to = far[d[5] != 0 ? 1 : 0];
    d += 6;
    for (int k = 0; k < n; k++) l.pts.push_back({d[2 * k], d[2 * k + 1]});
    d += 2 * n;
    if (l.deck) { l.lifts.assign(d, d + n); l.elev.assign(d + n, d + 2 * n); d += 2 * n; }
    to.push_back(std::move(l));
  }
  if (!ok) return {};
  if (num[0] == 2) {   // [크기, 반폭 m, 경계 칸]
    if (!need(num[8] * 3)) return {};
    std::vector<uint8_t> out;
    for (double i = 0; i < num[8]; i++, d += 3) {
      if (!(d[0] >= 1 && d[0] <= 4096 && d[1] > 0)) return {};
      const size_t from = out.size();
      out.resize(from + (size_t)d[0] * (size_t)d[0], 0);
      rasterMask(near.edges, (int)d[0], d[1], d[2], out.data() + from);
    }
    return out;
  }
  for (uint32_t t = 0; t < h[4]; t++) {
    uint32_t e[2];
    std::memcpy(e, in + 24 + (size_t)t * 8, 8);
    const uint8_t* p = take(e[0]);
    const bool wide = e[1] < 11;
    if (!p || !readFarTile(p, e[0], num[1], num[2], wide ? 4 : 2, far[wide ? 1 : 0])) return {};
  }
  if (!need(4)) return {};
  fring::Water water;
  const size_t wide = d[0] >= 1 && d[0] <= 16384 ? (size_t)d[0] : 0, hi = d[2] >= 1 && d[2] <= 16384 ? (size_t)d[2] : 0;
  if (wide * wide + hi * hi != h[5] || (wide && !(d[1] > 0)) || (hi && !(d[3] > 0))) return {};
  if (wide) water.wide = {bW, (int)wide, d[1]};
  if (hi) water.hi = {bW + wide * wide, (int)hi, d[3]};
  Writer w;
  {
    fring::Ring fp;
    std::vector<int> tris;
    size_t o = 0;
    for (size_t i = 0; i < h[3]; i++) {
      uint32_t n;
      std::memcpy(&n, bI + i * 4, 4);
      if ((uint64_t)n * 2 > h[2] - o) return {};
      if (n < 3) { o += (size_t)n * 2; continue; }
      fp.resize(n);
      for (auto& p : fp) { float v[2]; std::memcpy(v, bV + o * 4, 8); p = {v[0], v[1]}; o += 2; if (!(std::fabs(p.x) <= 6e4 && std::fabs(p.z) <= 6e4)) return {}; }
      emitYard(w, fp, water, tris);
    }
  }
  w.v.reserve(w.v.size() + ((size_t)3 << 20));
  near.heights = heights.data(); near.nHeights = heights.size();
  NearBuilder(near, w).run();
  for (const Edge& e : near.edges) {
    const FarLine l{thin(e, 1.2), {}, {}, e.widthM, e.rank, e.rail, false};
    for (const FarLine& c : clipRing(l, NEAR_M, std::min(RING_Z13_M, RANK_FAR_M[e.rank]))) ribbon(w, c, e.walk);
  }
  for (int r = 0; r < 2; r++) for (const FarLine& l : far[r]) {
    const double limit = std::min(r ? RING_Z9_M : RING_Z11_M, RANK_FAR_M[l.rank]), inner = r ? RING_Z11_M : RING_Z13_M;
    if (limit > inner) for (const FarLine& c : clipRing(l, inner, limit)) ribbon(w, c, 0);
  }
  return packMesh(w);
}
}  // namespace bake
