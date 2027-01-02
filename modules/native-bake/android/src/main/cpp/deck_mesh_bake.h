#pragma once
/**
 * deck_mesh_bake.h — 고가 · 다리 · 램프 · 지하차도 · 터널 입구 · 도로 부속물 메시.
 * src/utils/buildings/roadGraphMesh.ts `buildRoadGraphDeckMesh` 와 1:1(정점 순서까지). 한쪽을 고치면 다른 쪽도 고칩니다.
 *
 * 결과: 머리 16 B [magic 'DKM1' u32, 정점 수 u32, 0, 0] + float32 로 이어서
 *   positions×3 · normals×3 · groundPos×2 · wallCoords×4 · deckAB×4 · deckT×1 · deckEnd×3
 */
#include <cstring>
#include "deck_ribbon_bake.h"
#include "mesh_verts_bake.h"

namespace bake {
namespace deck {

static constexpr double ABS_T_BASE = 10000, UNDERPASS_CURB_H_M = 0.85, DECK_LAND_M = 4, DECK_LIFT_M = 0.15;
static constexpr double PIER_STEP_M = 40, PIER_THICK_M = 2, ABUT_M = 30, FOOT_M = 30, LIFT_FULL_M = 25.4, FOOT_MAX_M = 300, EMBANKMENT_SKIRT_M = 3.5, PARAPET_H_M = 0.95, PARAPET_W_M = 0.35;
static constexpr double PORTAL_OPEN_H_M = 5.4, PORTAL_HEAD_EXTRA_H_M = 1.6, PORTAL_WING_W_M = 1.4, PORTAL_DEPTH_M = 3.2;
static constexpr double UNDERPASS_INSIDE_M = 18, UNDERPASS_MIN_M = 1.9, UNDERPASS_WALL_W_M = 0.55, GORE_TUCK_M = 0.04;

struct W4 { double v[4]; };
struct V3 { double x, y, z; };
static constexpr W4 PLAIN{{-1, -1, 0, 0}}, DARK{{-1, -1, -2, 0}}, STEEL{{-1, -1, -4, 0}}, GLASS{{-1, -1, -3, 0}};
static constexpr int FAN[6] = {0, 1, 2, 0, 2, 3}, FLIP[6] = {0, 2, 1, 0, 3, 2};

static inline double smoothstep(double e0, double e1, double x) { const double t = clampD((x - e0) / std::max(1e-6, e1 - e0), 0, 1); return t * t * (3 - 2 * t); }
static inline double laneField(double lanes) { return lanes >= 8 ? 1 : lanes >= 2 ? lanes : 0; }
/** 감긴 방향이 법선과 같으면 FAN, 아니면 FLIP */
static inline const int* facing(V3 a, V3 b, V3 c, V3 n) {
  const double e1x = b.x - a.x, e1y = b.y - a.y, e1z = b.z - a.z, e2x = c.x - a.x, e2y = c.y - a.y, e2z = c.z - a.z;
  return (e1y * e2z - e1z * e2y) * n.x + (e1z * e2x - e1x * e2z) * n.y + (e1x * e2y - e1y * e2x) * n.z >= 0 ? FAN : FLIP;
}

/** 정점 하나 = float 20개. 끝에서 성분별로 갈라 씀 */
struct Mesh {
  std::vector<float> v;
  void vert(V3 p, V3 n, double gx, double gz, const W4& w, double ax, double az, double bx, double bz, double t, double e0, double e1, double e2) {
    const float a[20] = {(float)p.x, (float)p.y, (float)p.z, (float)n.x, (float)n.y, (float)n.z, (float)gx, (float)gz,
                         (float)w.v[0], (float)w.v[1], (float)w.v[2], (float)w.v[3], (float)ax, (float)az, (float)bx, (float)bz, (float)t, (float)e0, (float)e1, (float)e2};
    v.insert(v.end(), a, a + 20);
  }
  static constexpr size_t CHUNK = 3000;
  /** 그리는 정점(mesh_verts_bake.h): 머리 16 B ['DKM2', 정점 수, 칸 수, 0] + i16 × 16 전부 + i8 × 4 전부 + 칸(정점 CHUNK 개)마다 범위 f32 × 4(viewCells.ts chunkCells) */
  std::vector<uint8_t> packInts() const {
    const size_t n = v.size() / 20, nc = (n + CHUNK - 1) / CHUNK;
    std::vector<uint8_t> out(16 + n * 36 + nc * 16);
    const uint32_t head[4] = {0x324d4b44U, (uint32_t)n, (uint32_t)nc, 0};
    std::memcpy(out.data(), head, 16);
    int16_t* o = reinterpret_cast<int16_t*>(out.data() + 16);
    int8_t* b = reinterpret_cast<int8_t*>(o + n * mverts::DECK_INTS);
    for (size_t i = 0; i < n; i++) mverts::packDeck(&v[i * 20], o + i * mverts::DECK_INTS, b + i * 4);
    float* box = reinterpret_cast<float*>(b + n * 4);
    for (size_t c = 0; c < nc; c++, box += 4) {
      double x0 = INF, x1 = -INF, z0 = INF, z1 = -INF;
      for (size_t i = c * CHUNK; i < std::min(n, (c + 1) * CHUNK); i++) {
        const int16_t* q = o + i * mverts::DECK_INTS;
        const double s = (double)(1 << (2 * ((q[7] >> 1) & 3))) / mverts::XZ, x = q[0] * s, z = q[2] * s;
        x0 = std::min(x0, x); x1 = std::max(x1, x); z0 = std::min(z0, z); z1 = std::max(z1, z);
      }
      const float f[4] = {(float)x0, (float)z0, (float)x1, (float)z1};
      std::copy(f, f + 4, box);
    }
    return out;
  }
  std::vector<uint8_t> pack() const {
    const size_t n = v.size() / 20;
    std::vector<uint8_t> out(16 + n * 80);
    const uint32_t head[4] = {0x314d4b44U, (uint32_t)n, 0, 0};
    std::memcpy(out.data(), head, 16);
    float* o = reinterpret_cast<float*>(out.data() + 16);
    static constexpr int part[7][2] = {{0, 3}, {3, 3}, {6, 2}, {8, 4}, {12, 4}, {16, 1}, {17, 3}};
    for (const auto& s : part) for (size_t i = 0; i < n; i++) for (int c = 0; c < s[1]; c++) *o++ = v[i * 20 + s[0] + c];
    return out;
  }
};

/**
 * 긴 삼각형을 변 길이 한도 아래로 나눔(roadGraphMesh.ts refineDeckVerts). 앱 엔진의 깊이는 거리의 로그라, 긴 변의 가운데는 실제보다 가깝게 나와
 * 앞 건물을 뚫고 보임. 한도 0.85·√거리 = 가운데가 어긋나는 몫을 거리와 상관없이 1 m 안팎으로.
 * 나눌지는 변의 두 끝만 보고 정하므로 이웃 삼각형과 맞닿은 변도 똑같이 나뉘어 틈이 없음.
 */
static inline void refineVerts(std::vector<float>& v) {
  static constexpr int F = 20;
  static constexpr double FAR2 = 6e4 * 6e4;
  using A = std::array<float, F>;
  auto kind = [](float t) { return t < 0.5 ? 0 : t >= 5000 ? 1 : t >= 2.5 ? 2 : 3; };
  auto plainEnd = [](float e) { return e == 0 || (e > 0.05 && e < 0.15) || e > 0.5; };   // 뜸 · 땅 옆 · 내려앉음(지하차도 · 옹벽 윗변은 아님)
  // 변의 길이²(한도를 안 넘거나, 높이를 매기는 방식이 달라 가운데 값이 뜻이 없으면 0)
  auto over = [&](const A& a, const A& b) -> double {
    const double dx = (double)a[0] - b[0], dz = (double)a[2] - b[2], l2 = dx * dx + dz * dz;
    if (l2 <= 36) return 0;
    const double mx = ((double)a[0] + b[0]) / 2, mz = ((double)a[2] + b[2]) / 2, d2 = mx * mx + mz * mz;
    if (!(d2 < FAR2) || !(l2 < FAR2)) return 0;
    const double lim = clampD(0.85 * std::sqrt(std::sqrt(d2)), 6, 40);
    if (l2 <= lim * lim) return 0;
    const int k = kind(a[16]);
    if (k != kind(b[16]) || a[11] != b[11]) return 0;
    if (k == 3) {   // 두 둑 사이: 같은 둑 · 같은 끝이라야 사잇값이 뜻이 있음(끝은 19 가 0 이면 안 쓰임)
      for (int i = 12; i < 16; i++) if (a[i] != b[i]) return 0;
      if (a[19] != 0 && b[19] != 0 && (a[17] != b[17] || a[18] != b[18])) return 0;
    } else if (a[19] != b[19] && !(plainEnd(a[19]) && plainEnd(b[19]))) return 0;
    return l2;
  };
  std::vector<float> out;
  out.reserve(v.size() + v.size() / 2);
  struct T { A a, b, c; };
  std::vector<T> todo;
  for (size_t o = 0; o + 3 * F <= v.size(); o += 3 * F) {
    T t;
    std::copy_n(&v[o], F, t.a.begin()); std::copy_n(&v[o + F], F, t.b.begin()); std::copy_n(&v[o + 2 * F], F, t.c.begin());
    todo.push_back(t);
    while (!todo.empty()) {
      const T q = todo.back();
      todo.pop_back();
      const double ab = over(q.a, q.b), bc = over(q.b, q.c), ca = over(q.c, q.a), top = std::max(ab, std::max(bc, ca));
      if (top == 0) { for (const A* p : {&q.a, &q.b, &q.c}) out.insert(out.end(), p->begin(), p->end()); continue; }
      const A &p0 = top == ab ? q.a : top == bc ? q.b : q.c, &p1 = top == ab ? q.b : top == bc ? q.c : q.a, &p2 = top == ab ? q.c : top == bc ? q.a : q.b;
      A m;
      for (int i = 0; i < F; i++) m[i] = (float)(((double)p0[i] + p1[i]) / 2);
      if (p0[19] != p1[19]) {
        if (kind(p0[16]) != 3) m[19] = std::max(p0[19], p1[19]);   // 내려앉는 식은 높이 뜬 곳에서 제 높이와 같아 이어짐
        else if (p0[19] == 0 || p1[19] == 0) { const A& e = p0[19] != 0 ? p0 : p1; m[17] = e[17]; m[18] = e[18]; }
      }
      todo.push_back({m, p1, p2});
      todo.push_back({p0, m, p2});
    }
  }
  v.swap(out);
}

// 터널 시설과 그 위 노면 사이 · 바닥에서 이만큼은 위여야 "위를 지나는 길"(입구 · 옹벽)
static constexpr double ROOF_GAP_M = 0.05, ROOF_MIN_M = 1.5, ROOF_WALL_MIN_M = 0.4;
struct RoofRoad { const std::vector<XZ>* pts; const Vec* z; double half, x0, x1, z0, z1; };
using Roofs = std::vector<RoofRoad>;

/** 터널 시설 위를 지날 수 있는 길: 높이를 아는 땅 도로와 상판 */
static inline Roofs roofRoads(const Input& in) {
  Roofs out;
  auto add = [&](const std::vector<XZ>& pts, const Vec& z, double widthM) {
    if (z.size() != pts.size() || pts.size() < 2) return;
    RoofRoad o{&pts, &z, widthM * 0.5, INF, -INF, INF, -INF};
    for (const XZ& p : pts) { o.x0 = std::min(o.x0, p.x - o.half); o.x1 = std::max(o.x1, p.x + o.half); o.z0 = std::min(o.z0, p.z - o.half); o.z1 = std::max(o.z1, p.z + o.half); }
    out.push_back(o);
  };
  for (const Ground& g : in.ground) if (g.hasElev) add(g.pts, g.elev, g.widthM);
  for (const Deck& d : in.decks) if (usable(d) && d.viaduct && d.hasAbs) add(d.pts, d.abs, d.widthM);
  return out;
}
static inline Roofs roofNear(const Roofs& roads, double x, double z, double r) {
  Roofs out;
  for (const RoofRoad& o : roads) if (o.x0 < x + r && o.x1 > x - r && o.z0 < z + r && o.z1 > z - r) out.push_back(o);
  return out;
}
/** (x, z) 위를 지나는 가장 낮은 노면까지의 높이(바닥 floorZ 에서, m). 없으면 무한 */
static inline double roofOver(const Roofs& roads, double x, double z, double floorZ, double minM = ROOF_MIN_M) {
  double best = INF;
  for (const RoofRoad& o : roads) {
    if (x < o.x0 || x > o.x1 || z < o.z0 || z > o.z1) continue;
    for (size_t k = 1; k < o.pts->size(); k++) {
      const XZ a = (*o.pts)[k - 1], b = (*o.pts)[k];
      const double dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
      if (l2 < 1e-6) continue;
      const double t = ((x - a.x) * dx + (z - a.z) * dz) / l2;
      if (t < 0 || t > 1) continue;
      const double ex = x - a.x - dx * t, ez = z - a.z - dz * t;
      if (ex * ex + ez * ez > o.half * o.half) continue;
      const double h = (*o.z)[k - 1] + ((*o.z)[k] - (*o.z)[k - 1]) * t - floorZ;
      if (h > minM && h < best) best = h;
    }
  }
  return best - ROOF_GAP_M;
}

static inline void emitUnderpass(Mesh& M, const std::vector<Deck>& decks, size_t di, const Roofs& roofs) {
  const Deck& d = decks[di];
  const auto& pts = d.pts;
  const Vec& depths = d.depths;
  const int n = (int)pts.size();
  if (!d.hasDepths) return;
  Vec along{0};
  for (int k = 1; k < n; k++) along.push_back(along[k - 1] + dist(pts[k - 1], pts[k]));
  if (along[n - 1] < 1.0) return;
  const double hw = d.widthM * 0.5;
  std::vector<XZ> side(n);
  for (int k = 0; k < n; k++) {
    const XZ p = pts[std::max(0, k - 1)], q = pts[std::min(n - 1, k + 1)];
    double l = dist(p, q);
    if (l == 0) l = 1;
    side[k] = {-(q.z - p.z) / l, (q.x - p.x) / l};
  }
  const double code = laneField(d.lanes) + 8 + 16 + (d.oneway ? 32 : 0) + (d.yellow ? 64 : 0);
  const bool ownFloor = d.ownZ && d.hasAbs;
  auto putU = [&](V3 p, V3 nn, const W4& w, XZ c, double depth, int kk, bool wallTop) {
    if (ownFloor) M.vert(p, nn, c.x, c.z, w, c.x, c.z, c.x, c.z, ABS_T_BASE + (d.abs[kk] - DECK_LIFT_M), 0.01, wallTop ? p.y : 0, wallTop ? 0.3 : 0.1);
    else M.vert(p, nn, c.x, c.z, w, c.x, c.z, c.x, c.z, ABS_T_BASE + 0, -depth, 0, -1.0);
  };
  const Roofs over = ownFloor ? roofNear(roofs, (pts[0].x + pts[n - 1].x) / 2, (pts[0].z + pts[n - 1].z) / 2, along[n - 1] / 2 + hw + 6) : Roofs{};
  // 옹벽 머리 높이(바닥에서). 위로 도로가 지나는 자리는 그 노면 밑까지만
  Vec wallTops[2];
  for (int s = 0; s < 2; s++) for (int k = 0; k < n; k++) {
    double h = depths[k] + UNDERPASS_CURB_H_M * smoothstep(0.1, 0.9, depths[k]);
    if (!over.empty() && depths[k] > 0.1) for (double q : {-0.5, -0.25, 0.0, 0.25, 0.5}) {
      const XZ p = pts[k], o = pts[std::min(n - 1, std::max(0, k + (q > 0) - (q < 0)))];
      const double f = std::fabs(q), w = (s ? 1 : -1) * (hw + UNDERPASS_WALL_W_M * 0.5);
      h = std::min(h, roofOver(over, p.x + (o.x - p.x) * f + side[k].x * w, p.z + (o.z - p.z) * f + side[k].z * w, d.abs[k], ROOF_WALL_MIN_M));
    }
    wallTops[s].push_back(h);
  }
  struct C { int k; double w, y; };
  auto quadU = [&](const C (&c)[4], V3 nn, bool top = false) {
    for (int i : FAN) {
      const C& q = c[i];
      const XZ p = pts[q.k], m = side[q.k];
      putU({p.x + m.x * q.w, q.y, p.z + m.z * q.w}, nn, top ? W4{{q.w, along[q.k], hw, code}} : PLAIN, p, depths[q.k], q.k, q.y > 0);
    }
  };
  const V3 up{0, 1, 0};
  for (int k = 1; k < n; k++) {
    const XZ m = side[k];
    const V3 out{m.x, 0, m.z}, in{-m.x, 0, -m.z};
    quadU({{k - 1, -hw, 0}, {k - 1, hw, 0}, {k, hw, 0}, {k, -hw, 0}}, up, true);
    const double lt0 = wallTops[0][k - 1], lt1 = wallTops[0][k], wt0 = wallTops[1][k - 1], wt1 = wallTops[1][k], outW = hw + UNDERPASS_WALL_W_M;
    if (std::max({wt0, wt1, lt0, lt1}) > 0.05) {
      quadU({{k - 1, hw, 0}, {k - 1, hw, wt0}, {k, hw, wt1}, {k, hw, 0}}, in);
      quadU({{k - 1, hw, wt0}, {k - 1, outW, wt0}, {k, outW, wt1}, {k, hw, wt1}}, up);
      quadU({{k - 1, outW, wt0}, {k - 1, outW, -1.5}, {k, outW, -1.5}, {k, outW, wt1}}, out);
      quadU({{k - 1, -hw, lt0}, {k - 1, -hw, 0}, {k, -hw, 0}, {k, -hw, lt1}}, out);
      quadU({{k - 1, -outW, lt0}, {k - 1, -hw, lt0}, {k, -hw, lt1}, {k, -outW, lt1}}, up);
      quadU({{k - 1, -outW, -1.5}, {k - 1, -outW, lt0}, {k, -outW, lt1}, {k, -outW, -1.5}}, in);
    }
  }
  double deepest = -INF;
  for (double v : depths) deepest = std::max(deepest, v);
  for (int pIdx : {0, n - 1}) {
    if (depths[pIdx] < std::max(UNDERPASS_MIN_M, deepest - 0.1)) continue;
    const XZ pEnd = pts[pIdx], pNext = pts[pIdx == 0 ? 1 : n - 2];
    bool linked = false;
    for (size_t oi = 0; oi < decks.size() && !linked; oi++) {
      const Deck& o = decks[oi];
      linked = oi != di && o.depressed && !o.pts.empty() && (dist(o.pts.front(), pEnd) < 1.5 || dist(o.pts.back(), pEnd) < 1.5);
    }
    if (linked) continue;
    double pl = dist(pEnd, pNext);
    if (pl == 0) pl = 1;
    const double fx = (pNext.x - pEnd.x) / pl, fz = (pNext.z - pEnd.z) / pl, rx = fz, rz = -fx;
    const double pDepth = depths[pIdx], ow = hw + UNDERPASS_WALL_W_M + 0.35;
    double hTop = pDepth + UNDERPASS_CURB_H_M;
    if (!over.empty()) for (double u : {-ow, -hw / 2, 0.0, hw / 2, ow}) for (double f : {0.25, -1.0, -2.5}) {
      hTop = std::min(hTop, roofOver(over, pEnd.x + rx * u + fx * f, pEnd.z + rz * u + fz * f, d.abs[pIdx]));
    }
    const double hOpen = std::min(pDepth - 0.4, hTop - 0.25);
    const double D = -UNDERPASS_INSIDE_M;
    // bright < 0: 재질 w 그대로, 아니면 들어갈수록 어두워짐
    auto quadSP = [&](const V3 (&c)[4], V3 nn, const W4& w, double bright = -1) {
      auto toW = [&](V3 v) -> V3 { return {pEnd.x + rx * v.x + fx * v.z, v.y, pEnd.z + rz * v.x + fz * v.z}; };
      const int* ord = facing(toW(c[0]), toW(c[1]), toW(c[2]), nn);
      for (int oi = 0; oi < 6; oi++) {
        const V3 q = c[ord[oi]];
        const double left = std::max(0.0, 1 - q.z / D);
        putU(toW(q), nn, bright < 0 ? w : W4{{-1, -1, -2, bright * (left * left)}},
             q.z < -2.5 ? XZ{pEnd.x + fx * q.z, pEnd.z + fz * q.z} : pEnd, pDepth, pIdx, false);
      }
    };
    const V3 F{fx, 0, fz}, B{-fx, 0, -fz}, R{rx, 0, rz}, L{-rx, 0, -rz}, down{0, -1, 0};
    quadSP({{-ow, hOpen, 0.25}, {ow, hOpen, 0.25}, {ow, hTop, 0.25}, {-ow, hTop, 0.25}}, F, PLAIN);
    quadSP({{-ow, hTop, 0.25}, {ow, hTop, 0.25}, {ow, hTop, -2.5}, {-ow, hTop, -2.5}}, up, PLAIN);
    quadSP({{ow, hOpen, -2.5}, {-ow, hOpen, -2.5}, {-ow, hTop, -2.5}, {ow, hTop, -2.5}}, B, PLAIN);
    const double hIn = std::max(hOpen - 1, hOpen * 0.7);
    const double span[3][2] = {{0, -2.5}, {-2.5, D * 0.5}, {D * 0.5, D}};
    for (const auto& s : span) {
      const double f0 = s[0], f1 = s[1], h = f0 < 0 ? hIn : hOpen;
      quadSP({{-hw, 0, f0}, {hw, 0, f0}, {hw, 0, f1}, {-hw, 0, f1}}, up, PLAIN, 0.30);
      quadSP({{-hw, 0, f0}, {-hw, h, f0}, {-hw, h, f1}, {-hw, 0, f1}}, R, PLAIN, 0.60);
      quadSP({{hw, 0, f0}, {hw, h, f0}, {hw, h, f1}, {hw, 0, f1}}, L, PLAIN, 0.60);
      quadSP({{-hw, h, f0}, {hw, h, f0}, {hw, h, f1}, {-hw, h, f1}}, down, PLAIN, 0.45);
    }
    quadSP({{-hw, 0, D}, {hw, 0, D}, {hw, hIn, D}, {-hw, hIn, D}}, F, DARK);
  }
}

// 케이블 · 트러스 · 아치가 받치는 구간(굽기가 적음)에는 교각을 세우지 않음. 그 아래를 지나는 다른 고가(15 m 넘게 낮음)는 그대로
static inline bool spanned(const std::vector<PropLine>& lines, XZ p, bool hasAbs, double deckZ) {
  for (const PropLine& l : lines) {
    if (l.kind != LK_SPAN) continue;
    for (size_t k = 1; k < l.pts.size(); k++) {
      const XZ a = l.pts[k - 1], b = l.pts[k];
      const double dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
      if (l2 < 1e-6) continue;
      const double f = ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2;
      if (f < 0 || f > 1) continue;
      const double ex = p.x - a.x - dx * f, ez = p.z - a.z - dz * f, za = l.abs[k - 1];
      if (ex * ex + ez * ez <= l.heightM * l.heightM && (!hasAbs || std::isnan(za) || deckZ > za - 15)) return true;
    }
  }
  return false;
}

static inline void emitDeck(Mesh& M, const Deck& d, const Ribbon& rb, const std::vector<PropLine>& lines) {
  const int n = rb.n;
  const auto &pts = rb.pts, &side = rb.side;
  const Vec &along = rb.along, &tArr = rb.t;
  const bool isViaduct = d.viaduct, hasLift = rb.hasLifts, hasAbs = rb.hasAbs;
  const double len = along[n - 1], thick = isViaduct ? 1.4 : std::min(2.4, std::max(0.8, len / 120)), h = d.widthM * 0.5;
  const double lane = laneField(d.lanes);
  const bool join0 = rb.half[0].joined || d.noSidewalk, join1 = rb.half[1].joined || d.noSidewalk;
  const double code = lane + (join0 ? 8 : 0) + (join1 ? 16 : 0) + (d.oneway ? 32 : 0) + (d.yellow ? 64 : 0) + (d.isRail ? 512 : 0);
  const int64_t bits = (int64_t)code;
  auto codeAt = [&](int k) { return code + (rb.open[0][k] ? 128 + (bits & 8 ? 0 : 8) : 0) + (rb.open[1][k] ? 256 + (bits & 16 ? 0 : 16) : 0); };
  auto fixAt = [&](int k, double w0) {
    const double c = rb.fix[k * 3 + 1], e = rb.fix[k * 3 + (w0 < 0 ? 0 : 2)], w = rb.half[w0 < 0 ? 0 : 1].w[k];
    return c + (e - c) * clampD(std::fabs(w0) / std::max(0.1, w), 0, 1);
  };
  auto liftAt = [&](int k) { return hasLift ? rb.lifts[k] : 0; };
  auto put = [&](V3 p, V3 nn, const W4& w, double t, double s, XZ c, double lift, double absZ) {
    if (isViaduct) {
      M.vert(p, nn, c.x, c.z, w, c.x, c.z, c.x, c.z, hasAbs ? ABS_T_BASE + absZ - (d.ownZ ? DECK_LIFT_M : 0) : 3 + lift,
             std::max(0.01, lift), 0, hasAbs && lift < DECK_LAND_M ? (d.ownZ ? 0.1 : 1) : 0);
    } else {
      const bool head = s < len / 2;
      const XZ lp = head ? pts[0] : pts[n - 1];
      M.vert(p, nn, d.a.x, d.a.z, w, d.a.x, d.a.z, d.b.x, d.b.z, 1 + t, lp.x, lp.z, d.landM > 0 ? std::max(0.0, 1 - (head ? s : len - s) / d.landM) : 0);
    }
  };
  auto parapetH = [&](int k) { return isViaduct ? PARAPET_H_M * clampD(liftAt(k) / 1.5, 0, 1) : 0; };
  const bool special = d.bridge != BS_NONE;
  const V3 up{0, 1, 0};
  struct C { int k; double w, y; };

  for (int k = 1; k < n; k++) {
    if (rb.buried[k]) continue;
    const double topCode = codeAt(k);
    auto quadW = [&](const C (&c)[4], V3 nn, bool top = false, const W4& mat = PLAIN) {
      for (int i : FAN) {
        const C& q = c[i];
        const XZ p = pts[q.k], m = side[q.k];
        const double yy = q.y + q.w * std::sin(rb.hasBanks ? rb.banks[q.k] : 0) + fixAt(q.k, q.w);
        put({p.x + m.x * q.w, yy, p.z + m.z * q.w}, nn, top ? W4{{q.w, along[q.k], rb.road[q.k], topCode}} : mat, tArr[q.k], along[q.k], p, liftAt(q.k), hasAbs ? rb.abs[q.k] : 0);
      }
    };
    const int j = k - 1;
    const double wP0 = rb.half[1].w[j], wP1 = rb.half[1].w[k], wM0 = -rb.half[0].w[j], wM1 = -rb.half[0].w[k];
    const double segLift = isViaduct ? std::min(liftAt(j), liftAt(k)) : 0;
    double sl = hyp(side[k].x, side[k].z);
    if (sl == 0) sl = 1;
    const V3 out{side[k].x / sl, 0, side[k].z / sl}, in{-out.x, 0, -out.z};
    const double low = !isViaduct && std::min(along[j], len - along[k]) < ABUT_M ? -FOOT_M
      : (isViaduct && segLift < skirtLiftM(d.isRail) ? -EMBANKMENT_SKIRT_M : -thick);
    quadW({{j, wM0, 0}, {j, 0, 0}, {k, 0, 0}, {k, wM1, 0}}, up, true);
    quadW({{j, 0, 0}, {j, wP0, 0}, {k, wP1, 0}, {k, 0, 0}}, up, true);
    quadW({{j, wP0, -thick}, {j, wM0, -thick}, {k, wM1, -thick}, {k, wP1, -thick}}, {0, -1, 0});
    const double ph0 = parapetH(j), ph1 = parapetH(k), girderH = !isViaduct ? 1.35 : 1.2;
    const bool rail = ph0 > 0.01 || ph1 > 0.01, girder = d.isRail && !special && (!isViaduct || segLift >= skirtLiftM(true));
    if (!rb.half[1].joined && !rb.open[1][k]) {
      if (girder) {
        if (low < -thick) quadW({{j, wP0, -thick}, {j, wP0, low}, {k, wP1, low}, {k, wP1, -thick}}, out);
        const double fo0 = wP0 + 0.18, fo1 = wP1 + 0.18, wo0 = wP0 + 0.06, wo1 = wP1 + 0.06, fi0 = wP0 - 0.22, fi1 = wP1 - 0.22;
        quadW({{j, fo0, -thick + 0.22}, {j, fo0, -thick}, {k, fo1, -thick}, {k, fo1, -thick + 0.22}}, out, false, STEEL);
        quadW({{j, wo0, -thick + 0.22}, {j, fo0, -thick + 0.22}, {k, fo1, -thick + 0.22}, {k, wo1, -thick + 0.22}}, up, false, STEEL);
        quadW({{j, wo0, girderH - 0.18}, {j, wo0, -thick + 0.22}, {k, wo1, -thick + 0.22}, {k, wo1, girderH - 0.18}}, out, false, STEEL);
        quadW({{j, fo0, girderH}, {j, fo0, girderH - 0.18}, {k, fo1, girderH - 0.18}, {k, fo1, girderH}}, out, false, STEEL);
        quadW({{j, fi0, girderH}, {j, fo0, girderH}, {k, fo1, girderH}, {k, fi1, girderH}}, up, false, STEEL);
        quadW({{j, fi0, 0}, {j, fi0, girderH}, {k, fi1, girderH}, {k, fi1, 0}}, in, false, STEEL);
      } else {
        quadW({{j, wP0, 0}, {j, wP0, low}, {k, wP1, low}, {k, wP1, 0}}, out);
        if (rail) {
          const double i0 = wP0 - PARAPET_W_M, i1 = wP1 - PARAPET_W_M;
          quadW({{j, wP0, ph0}, {j, wP0, 0}, {k, wP1, 0}, {k, wP1, ph1}}, out);
          quadW({{j, i0, ph0}, {j, wP0, ph0}, {k, wP1, ph1}, {k, i1, ph1}}, up);
          quadW({{j, i0, 0}, {j, i0, ph0}, {k, i1, ph1}, {k, i1, 0}}, in);
        }
      }
    }
    if (!rb.half[0].joined && !rb.open[0][k]) {
      if (girder) {
        if (low < -thick) quadW({{j, wM0, low}, {j, wM0, -thick}, {k, wM1, -thick}, {k, wM1, low}}, in);
        const double fo0 = wM0 - 0.18, fo1 = wM1 - 0.18, wo0 = wM0 - 0.06, wo1 = wM1 - 0.06, fi0 = wM0 + 0.22, fi1 = wM1 + 0.22;
        quadW({{j, fo0, -thick}, {j, fo0, -thick + 0.22}, {k, fo1, -thick + 0.22}, {k, fo1, -thick}}, in, false, STEEL);
        quadW({{j, fo0, -thick + 0.22}, {j, wo0, -thick + 0.22}, {k, wo1, -thick + 0.22}, {k, fo1, -thick + 0.22}}, up, false, STEEL);
        quadW({{j, wo0, -thick + 0.22}, {j, wo0, girderH - 0.18}, {k, wo1, girderH - 0.18}, {k, wo1, -thick + 0.22}}, in, false, STEEL);
        quadW({{j, fo0, girderH - 0.18}, {j, fo0, girderH}, {k, fo1, girderH}, {k, fo1, girderH - 0.18}}, in, false, STEEL);
        quadW({{j, fo0, girderH}, {j, fi0, girderH}, {k, fi1, girderH}, {k, fo1, girderH}}, up, false, STEEL);
        quadW({{j, fi0, girderH}, {j, fi0, 0}, {k, fi1, 0}, {k, fi1, girderH}}, out, false, STEEL);
      } else {
        quadW({{j, wM0, low}, {j, wM0, 0}, {k, wM1, 0}, {k, wM1, low}}, in);
        if (rail) {
          const double i0 = wM0 + PARAPET_W_M, i1 = wM1 + PARAPET_W_M;
          quadW({{j, wM0, 0}, {j, wM0, ph0}, {k, wM1, ph1}, {k, wM1, 0}}, in);
          quadW({{j, wM0, ph0}, {j, i0, ph0}, {k, i1, ph1}, {k, wM1, ph1}}, up);
          quadW({{j, i0, ph0}, {j, i0, 0}, {k, i1, 0}, {k, i1, ph1}}, out);
        }
      }
    }
  }

  struct Sample { double x, z, mx, mz, t, s, lift, abs, wPlus, wMinus; bool buried; };
  auto sampleAt = [&](double sPos) -> Sample {
    const double sc = clampD(sPos, 0, len);
    int k = 1;
    while (k < n - 1 && along[k] < sc) k++;
    const double f = (sc - along[k - 1]) / std::max(1e-3, along[k] - along[k - 1]);
    auto L = [&](const Vec& a) { return a[k - 1] + (a[k] - a[k - 1]) * f; };
    const XZ p0 = pts[k - 1], p1 = pts[k];
    double sl = hyp(side[k].x, side[k].z);
    if (sl == 0) sl = 1;
    return {p0.x + (p1.x - p0.x) * f, p0.z + (p1.z - p0.z) * f, side[k].x / sl, side[k].z / sl, L(tArr), sc,
            hasLift ? L(rb.lifts) : 0, hasAbs ? L(rb.abs) : 0, L(rb.half[1].w), L(rb.half[0].w), rb.buried[k] != 0};
  };
  auto putS = [&](V3 p, V3 nn, const W4& w, const Sample& s) { put(p, nn, w, s.t, s.s, {s.x, s.z}, s.lift, s.abs); };
  auto beam = [&](V3 a, V3 b, double rad, const W4& w, const Sample& sa, const Sample& sb) {
    const double ex = b.x - a.x, ey = b.y - a.y, ez = b.z - a.z, el = hyp(ex, ey, ez);
    if (el < 0.2) return;
    const double ux = ex / el, uy = ey / el, uz = ez / el;
    double vx = -uz, vz = ux, vl = hyp(vx, vz);
    const double vy = 0;
    if (vl < 0.05) { vx = 1; vz = 0; vl = 1; }
    vx /= vl; vz /= vl;
    const double wx = uy * vz - uz * vy, wy = uz * vx - ux * vz, wz = ux * vy - uy * vx;
    const double offs[4][2] = {{-rad, -rad}, {rad, -rad}, {rad, rad}, {-rad, rad}};
    V3 pA[4], pB[4];
    for (int i = 0; i < 4; i++) {
      const double o1 = offs[i][0], o2 = offs[i][1];
      pA[i] = {a.x + vx * o1 + wx * o2, a.y + vy * o1 + wy * o2, a.z + vz * o1 + wz * o2};
      pB[i] = {b.x + vx * o1 + wx * o2, b.y + vy * o1 + wy * o2, b.z + vz * o1 + wz * o2};
    }
    const V3 nn[4] = {{-wx, -wy, -wz}, {vx, vy, vz}, {wx, wy, wz}, {-vx, -vy, -vz}};
    for (int i = 0; i < 4; i++) {
      const int j = (i + 1) % 4;
      const V3 c[4] = {pA[i], pA[j], pB[j], pB[i]};
      const int* ord = facing(c[0], c[1], c[2], nn[i]);
      for (int q = 0; q < 6; q++) putS(c[ord[q]], nn[i], w, ord[q] < 2 ? sa : sb);
    }
  };

  // 전철주 · 전차선
  if (d.isRail && len >= 30) {
    const bool skipPoles = d.bridge == BS_TRUSS || d.bridge == BS_ARCH;
    const double poleH = 6.2, beamH = 5.65, wireH = 5.15, msgH = 5.75, pw = 0.20;
    Vec sList;
    if (len < 60) sList = {len * 0.2, len * 0.8}; else for (double s = 20; s < len - 10; s += 40) sList.push_back(s);
    bool havePrev = false;
    Sample prev{};
    for (double s : sList) {
      const Sample sm = sampleAt(s);
      if (sm.buried) { havePrev = false; continue; }
      const double mx = sm.mx, mz = sm.mz, wL = -sm.wMinus + 0.32, wR = sm.wPlus - 0.32;
      if (!skipPoles) {
        const double tx = -mz, tz = mx;
        auto box = [&](double u0, double u1, double y0, double y1, double f0, double f1) {
          auto v = [&](double u, double y, double f) -> V3 { return {sm.x + mx * u + tx * f, y, sm.z + mz * u + tz * f}; };
          auto quad = [&](const V3 (&c)[4], V3 nn) { for (int i : FAN) putS(c[i], nn, STEEL, sm); };
          quad({v(u0, y0, f1), v(u1, y0, f1), v(u1, y1, f1), v(u0, y1, f1)}, {tx, 0, tz});
          quad({v(u1, y0, f0), v(u0, y0, f0), v(u0, y1, f0), v(u1, y1, f0)}, {-tx, 0, -tz});
          quad({v(u1, y0, f1), v(u1, y0, f0), v(u1, y1, f0), v(u1, y1, f1)}, {mx, 0, mz});
          quad({v(u0, y0, f0), v(u0, y0, f1), v(u0, y1, f1), v(u0, y1, f0)}, {-mx, 0, -mz});
          quad({v(u0, y1, f1), v(u1, y1, f1), v(u1, y1, f0), v(u0, y1, f0)}, up);
        };
        box(wL - pw, wL + pw, 0, poleH, -pw, pw);
        box(wR - pw, wR + pw, 0, poleH, -pw, pw);
        box(wL, wR, beamH - 0.15, beamH + 0.15, -0.13, 0.13);
      }
      if (havePrev && sm.s - prev.s <= 48) {
        double us[2][2];
        int nu = 0;
        if (sm.wPlus + sm.wMinus > 6.5) {
          us[0][0] = -prev.wMinus * 0.45; us[0][1] = -sm.wMinus * 0.45; us[1][0] = prev.wPlus * 0.45; us[1][1] = sm.wPlus * 0.45; nu = 2;
        } else { us[0][0] = (prev.wPlus - prev.wMinus) * 0.5; us[0][1] = (sm.wPlus - sm.wMinus) * 0.5; nu = 1; }
        for (int i = 0; i < nu; i++) {
          const double ax = prev.x + prev.mx * us[i][0], az = prev.z + prev.mz * us[i][0], bx = sm.x + mx * us[i][1], bz = sm.z + mz * us[i][1];
          beam({ax, wireH, az}, {bx, wireH, bz}, 0.05, STEEL, prev, sm);
          beam({ax, msgH, az}, {bx, msgH, bz}, 0.04, STEEL, prev, sm);
        }
      }
      prev = sm;
      havePrev = true;
    }
  }

  // 교량 상부 구조물
  if (special && len >= 25) {
    std::vector<int> sides;
    if (!rb.half[1].joined) sides.push_back(1);
    if (!rb.half[0].joined) sides.push_back(-1);
    if (sides.empty()) sides = {1, -1};
    const bool both = sides.size() == 2;
    auto edge = [](const Sample& s, int sg) { return sg > 0 ? s.wPlus : -s.wMinus; };
    auto on = [](const Sample& s, double w, double y) -> V3 { return {s.x + s.mx * w, y, s.z + s.mz * w}; };
    if (d.bridge == BS_ARCH) {
      const double archH = std::min(26.0, std::max(8.0, len * 0.16));
      const int segs = (int)std::max(8.0, std::min(24.0, roundJs(len / 12)));
      for (int i = 0; i < segs; i++) {
        const double u0 = (double)i / segs, u1 = (double)(i + 1) / segs;
        const Sample s0 = sampleAt(u0 * len), s1 = sampleAt(u1 * len);
        const double y0 = 4 * archH * u0 * (1 - u0), y1 = 4 * archH * u1 * (1 - u1);
        for (int sg : sides) {
          const double w0 = edge(s0, sg), w1 = edge(s1, sg);
          beam(on(s0, w0, y0), on(s1, w1, y1), 0.42, STEEL, s0, s1);
          if (i > 0 && y0 > 1.2) beam(on(s0, w0, 0), on(s0, w0, y0), 0.14, STEEL, s0, s0);
        }
        if (i > 0 && y0 > 6.5 && both) beam(on(s0, edge(s0, -1), y0), on(s0, edge(s0, 1), y0), 0.24, STEEL, s0, s0);
      }
    } else if (d.bridge == BS_TRUSS) {
      const double H = 7.5;
      const int segs = (int)std::max(4.0, std::min(36.0, roundJs(len / 12)));
      for (int i = 0; i < segs; i++) {
        const Sample s0 = sampleAt(((double)i / segs) * len), s1 = sampleAt(((double)(i + 1) / segs) * len);
        for (int sg : sides) {
          const double w0 = edge(s0, sg), w1 = edge(s1, sg);
          beam(on(s0, w0, H), on(s1, w1, H), 0.32, STEEL, s0, s1);
          beam(on(s0, w0, 0), on(s0, w0, H), 0.24, STEEL, s0, s0);
          if (i == segs - 1) beam(on(s1, w1, 0), on(s1, w1, H), 0.24, STEEL, s1, s1);
          if (i % 2 == 0) beam(on(s0, w0, 0), on(s1, w1, H), 0.20, STEEL, s0, s1);
          else beam(on(s0, w0, H), on(s1, w1, 0), 0.20, STEEL, s0, s1);
        }
        if (both) beam(on(s0, edge(s0, -1), H), on(s0, edge(s0, 1), H), 0.24, STEEL, s0, s0);
      }
    } else {
      const double pylonH = std::min(48.0, std::max(18.0, len * 0.22));
      const Vec us = len >= 180 ? Vec{0.3, 0.7} : Vec{0.5};
      for (double pu : us) {
        const Sample sp = sampleAt(pu * len);
        for (int sg : sides) { const double w = edge(sp, sg); beam(on(sp, w, -thick), on(sp, w, pylonH), 0.95, PLAIN, sp, sp); }
        if (both) {
          const double wp = edge(sp, 1), wm = edge(sp, -1);
          beam(on(sp, wm, pylonH - 1.2), on(sp, wp, pylonH - 1.2), 0.75, PLAIN, sp, sp);
          beam(on(sp, wm, pylonH * 0.55), on(sp, wp, pylonH * 0.55), 0.55, PLAIN, sp, sp);
        }
        const double reach = len >= 180 ? len * 0.28 : len * 0.45;
        const int nCables = (int)std::max(3.0, std::min(8.0, roundJs(reach / 14)));
        for (int ci = 1; ci <= nCables; ci++) {
          const double frac = ci / (nCables + 0.5), anchorY = pylonH * (0.62 + 0.34 * (1 - frac));
          for (int dir : {-1, 1}) {
            const double sc = pu * len + dir * frac * reach;
            if (sc < 4 || sc > len - 4) continue;
            const Sample sa = sampleAt(sc);
            for (int sg : sides) beam(on(sp, edge(sp, sg), anchorY), on(sa, edge(sa, sg), 0.5), 0.11, STEEL, sp, sa);
          }
        }
      }
    }
  }

  // 교각
  if (isViaduct && !d.hasPiers) return;
  const double free = len - 2 * ABUT_M;
  const int piers = free < 20 ? 0 : (int)std::max(1.0, roundJs(free / PIER_STEP_M) - 1);
  auto segOf = [&](double s) { int i = 1; while (i < n - 1 && along[i] < s) i++; return i; };
  const double nb = (double)d.pierBlocked.size();
  auto blockedAt = [&](double s) { return d.pierBlocked[(size_t)std::min(nb - 1, std::max(0.0, roundJs((s / std::max(1.0, len)) * (nb - 1))))] != 0; };
  for (int q = 1; q <= piers; q++) {
    double s = ABUT_M + (free * q) / (piers + 1);
    int k = segOf(s);
    if (d.hasPierBlocked && nb > 0 && blockedAt(s)) {
      bool resolved = false;
      for (double shift : {10.0, -10.0}) {
        const double cand = s + shift;
        if (cand < ABUT_M || cand > len - ABUT_M) continue;
        if (!blockedAt(cand)) { s = cand; k = segOf(cand); resolved = true; break; }
      }
      if (!resolved) continue;
    }
    const double f = (s - along[k - 1]) / std::max(1e-3, along[k] - along[k - 1]);
    auto L = [&](const Vec& a) { return a[k - 1] + (a[k] - a[k - 1]) * f; };
    const double lift = hasLift ? L(rb.lifts) : 0;
    if (isViaduct && lift < 5.5) continue;
    const double absZ = hasAbs ? L(rb.abs) : 0, t = L(tArr);
    const XZ p0 = pts[k - 1], p1 = pts[k], c{p0.x + (p1.x - p0.x) * f, p0.z + (p1.z - p0.z) * f}, m = side[k], ax{m.z, -m.x};
    if (spanned(lines, c, hasAbs, absZ)) continue;
    const double foot = lift >= LIFT_FULL_M && hasAbs ? std::min(FOOT_MAX_M, std::max(FOOT_M, absZ + 4)) : FOOT_M;
    const double hw = h * 0.7, ht = PIER_THICK_M * 0.5;
    const double uv[4][2] = {{-hw, -ht}, {hw, -ht}, {hw, ht}, {-hw, ht}};
    XZ corner[4];
    for (int i = 0; i < 4; i++) corner[i] = {c.x + m.x * uv[i][0] + ax.x * uv[i][1], c.z + m.z * uv[i][0] + ax.z * uv[i][1]};
    for (int i = 0; i < 4; i++) {
      const XZ a = corner[i], b = corner[(i + 1) % 4];
      const double l = dist(a, b);
      double nx = (b.z - a.z) / l, nz = -(b.x - a.x) / l;
      if (nx * ((a.x + b.x) / 2 - c.x) + nz * ((a.z + b.z) / 2 - c.z) < 0) { nx = -nx; nz = -nz; }
      const V3 v[4] = {{a.x, -thick, a.z}, {a.x, -foot, a.z}, {b.x, -foot, b.z}, {b.x, -thick, b.z}};
      const int* ord = -(b.z - a.z) * nx + (b.x - a.x) * nz > 0 ? FAN : FLIP;
      for (int o = 0; o < 6; o++) put(v[ord[o]], {nx, 0, nz}, PLAIN, t, s, c, lift, absZ);
    }
  }
}

static inline void emitPortal(Mesh& M, const Portal& p, const Roofs& roofs) {
  const double APPROACH = 18, END_H = 0.5, SK = -1.5;
  const double fx = p.dx, fz = p.dz, rx = fz, rz = -fx, hw = p.widthM * 0.5 + 0.4, ow = hw + PORTAL_WING_W_M;
  const double f = 0.4, D = -PORTAL_DEPTH_M, wallW = 0.65;
  // 위로 도로가 지나면 그 노면 밑까지만
  const Roofs over = std::isnan(p.abs) ? Roofs{} : roofNear(roofs, p.x, p.z, ow + APPROACH);
  auto under = [&](double h, std::initializer_list<double> us, std::initializer_list<double> fs) {
    if (!over.empty()) for (double u : us) for (double g : fs) h = std::min(h, roofOver(over, p.x + rx * u + fx * g, p.z + rz * u + fz * g, p.abs));
    return h;
  };
  const double hT = under(PORTAL_OPEN_H_M + PORTAL_HEAD_EXTRA_H_M, {-ow, -hw / 2, 0, hw / 2, ow}, {f, D / 2, D}), hO = std::min(PORTAL_OPEN_H_M, hT - 0.4);
  const double hL = under(hO, {-(hw + wallW / 2)}, {f, 3, 6, 9, 12, 15, APPROACH}), hR = under(hO, {hw + wallW / 2}, {f, 3, 6, 9, 12, 15, APPROACH});
  const double T = std::isnan(p.abs) ? 3.0 : ABS_T_BASE + p.abs;
  auto toW = [&](V3 v) -> V3 { return {p.x + rx * v.x + fx * v.z, v.y, p.z + rz * v.x + fz * v.z}; };
  auto quad = [&](const V3 (&c)[4], V3 nn, const W4& w = PLAIN) {
    const int* ord = facing(toW(c[0]), toW(c[1]), toW(c[2]), nn);
    for (int i = 0; i < 6; i++) M.vert(toW(c[ord[i]]), nn, p.x, p.z, w, p.x, p.z, p.x, p.z, T, 0, 0, 0);
  };
  const V3 F{fx, 0, fz}, B{-fx, 0, -fz}, R{rx, 0, rz}, L{-rx, 0, -rz}, up{0, 1, 0};
  quad({{-ow, hO, f}, {ow, hO, f}, {ow, hT, f}, {-ow, hT, f}}, F);
  quad({{-ow, hT, f}, {ow, hT, f}, {ow, hT, D}, {-ow, hT, D}}, up);
  quad({{ow, hO, D}, {-ow, hO, D}, {-ow, hT, D}, {ow, hT, D}}, B);
  quad({{-ow, SK, f}, {-hw, SK, f}, {-hw, hO, f}, {-ow, hO, f}}, F);
  quad({{hw, SK, f}, {ow, SK, f}, {ow, hO, f}, {hw, hO, f}}, F);
  quad({{-ow, SK, D}, {-ow, SK, f}, {-ow, hT, f}, {-ow, hT, D}}, L);
  quad({{ow, SK, f}, {ow, SK, D}, {ow, hT, D}, {ow, hT, f}}, R);
  const double lo = -hw - wallW, ro = hw + wallW, A = APPROACH;
  quad({{lo, SK, f}, {lo, SK, A}, {lo, END_H, A}, {lo, hL, f}}, L);
  quad({{lo, hL, f}, {lo, END_H, A}, {-hw, END_H, A}, {-hw, hL, f}}, up);
  quad({{-hw, SK, A}, {-hw, SK, f}, {-hw, hL, f}, {-hw, END_H, A}}, R);
  quad({{ro, SK, A}, {ro, SK, f}, {ro, hR, f}, {ro, END_H, A}}, R);
  quad({{hw, hR, f}, {hw, END_H, A}, {ro, END_H, A}, {ro, hR, f}}, up);
  quad({{hw, SK, f}, {hw, SK, A}, {hw, END_H, A}, {hw, hR, f}}, L);
  quad({{-hw, 0, f - 0.15}, {hw, 0, f - 0.15}, {hw, hO, f - 0.15}, {-hw, hO, f - 0.15}}, F, DARK);
}

// ── 도로 부속 구조물 ──
static inline void putProp(Mesh& M, V3 p, V3 n, const W4& w, double cx, double cz, double z) {
  M.vert(p, n, cx, cz, w, cx, cz, cx, cz, std::isnan(z) ? 3.0 : ABS_T_BASE + z, 0, 0, 0);
}
static inline void wallBand(Mesh& M, XZ p0, XZ p1, double z0, double z1, double nx, double nz, double t, double yb, double yt, const W4& w) {
  struct C { XZ p; double z, off, y; };
  auto qv = [&](const C (&c)[4], V3 nn) { for (int i : FAN) putProp(M, {c[i].p.x + nx * c[i].off, c[i].y, c[i].p.z + nz * c[i].off}, nn, w, c[i].p.x, c[i].p.z, c[i].z); };
  qv({{p0, z0, t, yb}, {p1, z1, t, yb}, {p1, z1, t, yt}, {p0, z0, t, yt}}, {nx, 0, nz});
  qv({{p1, z1, -t, yb}, {p0, z0, -t, yb}, {p0, z0, -t, yt}, {p1, z1, -t, yt}}, {-nx, 0, -nz});
  qv({{p0, z0, -t, yt}, {p0, z0, t, yt}, {p1, z1, t, yt}, {p1, z1, -t, yt}}, {0, 1, 0});
}

struct Canopy { double cx, cz, ux, uz, vx, vz, hw, z; };
static inline void emitCanopy(Mesh& M, const std::vector<Canopy>& sl, double h) {
  if (sl.size() < 2) return;
  const double yEdge = h + 3.45, yPeak = h + 3.72;
  struct C { V3 p; double gx, gz, z; };
  auto quad = [&](const C (&c)[4], V3 nn, const W4& w) {
    const int* ord = facing(c[0].p, c[1].p, c[2].p, nn);
    for (int i = 0; i < 6; i++) { const C& q = c[ord[i]]; putProp(M, q.p, nn, w, q.gx, q.gz, q.z); }
  };
  auto box = [&](const Canopy& s, double u0, double u1, double v0, double v1, double y0, double y1) {
    auto pt = [&](double u, double v, double y) -> C { return {{s.cx + s.ux * u + s.vx * v, y, s.cz + s.uz * u + s.vz * v}, s.cx, s.cz, s.z}; };
    quad({pt(u1, v0, y0), pt(u1, v1, y0), pt(u1, v1, y1), pt(u1, v0, y1)}, {s.ux, 0, s.uz}, STEEL);
    quad({pt(u0, v1, y0), pt(u0, v0, y0), pt(u0, v0, y1), pt(u0, v1, y1)}, {-s.ux, 0, -s.uz}, STEEL);
    quad({pt(u0, v1, y0), pt(u1, v1, y0), pt(u1, v1, y1), pt(u0, v1, y1)}, {s.vx, 0, s.vz}, STEEL);
    quad({pt(u1, v0, y0), pt(u0, v0, y0), pt(u0, v0, y1), pt(u1, v0, y1)}, {-s.vx, 0, -s.vz}, STEEL);
    quad({pt(u0, v0, y1), pt(u1, v0, y1), pt(u1, v1, y1), pt(u0, v1, y1)}, {0, 1, 0}, STEEL);
  };
  for (const Canopy& s : sl) {
    box(s, -0.14, 0.14, -0.14, 0.14, h, yPeak - 0.12);
    box(s, -0.10, 0.10, -s.hw, s.hw, yEdge - 0.14, yEdge);
  }
  for (size_t i = 1; i < sl.size(); i++) {
    const Canopy &a = sl[i - 1], &b = sl[i];
    if (hyp(b.cx - a.cx, b.cz - a.cz) > 24) continue;
    auto on = [](const Canopy& s, double v, double y) -> C { return {{s.cx + s.vx * v, y, s.cz + s.vz * v}, s.cx, s.cz, s.z}; };
    const V3 up{0, 1, 0}, dn{0, -1, 0};
    quad({on(a, -a.hw, yEdge), on(a, 0, yPeak), on(b, 0, yPeak), on(b, -b.hw, yEdge)}, up, GLASS);
    quad({on(a, 0, yPeak), on(a, a.hw, yEdge), on(b, b.hw, yEdge), on(b, 0, yPeak)}, up, GLASS);
    quad({on(a, -a.hw, yEdge - 0.10), on(a, 0, yPeak - 0.10), on(b, 0, yPeak - 0.10), on(b, -b.hw, yEdge - 0.10)}, dn, STEEL);
    quad({on(a, 0, yPeak - 0.10), on(a, a.hw, yEdge - 0.10), on(b, b.hw, yEdge - 0.10), on(b, 0, yPeak - 0.10)}, dn, STEEL);
    quad({on(a, a.hw, yEdge - 0.14), on(b, b.hw, yEdge - 0.14), on(b, b.hw, yEdge + 0.08), on(a, a.hw, yEdge + 0.08)}, {a.vx, 0, a.vz}, STEEL);
    quad({on(b, -b.hw, yEdge - 0.14), on(a, -a.hw, yEdge - 0.14), on(a, -a.hw, yEdge + 0.08), on(b, -b.hw, yEdge + 0.08)}, {-a.vx, 0, -a.vz}, STEEL);
  }
}

static inline void emitPlatform(Mesh& M, const PropLine& pl) {
  const int nPts = (int)pl.pts.size();
  const double h = pl.heightM;
  const V3 up{0, 1, 0};
  if (nPts >= 4 && dist(pl.pts[0], pl.pts[nPts - 1]) < 0.8) {
    std::vector<XZ> P(pl.pts.begin(), pl.pts.end() - 1);
    Vec Z(pl.abs.begin(), pl.abs.end() - 1);
    const int m = (int)P.size();
    double area2 = 0;
    for (int i = 0; i < m; i++) { const XZ a = P[i], b = P[(i + 1) % m]; area2 += a.x * b.z - b.x * a.z; }
    if (!(area2 >= 0)) { std::reverse(P.begin(), P.end()); std::reverse(Z.begin(), Z.end()); }
    auto top = [&](int i) { putProp(M, {P[i].x, h, P[i].z}, up, PLAIN, P[i].x, P[i].z, Z[i]); };
    for (int i = 0; i < m; i++) {
      const int j = (i + 1) % m;
      const XZ a = P[i], b = P[j];
      const double sl = dist(a, b);
      if (sl < 0.2) continue;
      const V3 nn{(b.z - a.z) / sl, 0, -(b.x - a.x) / sl};
      const int who[4] = {i, j, j, i};
      const double ys[4] = {-0.8, -0.8, h, h};
      for (int q : FAN) { const XZ p = P[who[q]]; putProp(M, {p.x, ys[q], p.z}, nn, PLAIN, p.x, p.z, Z[who[q]]); }
    }
    if (m >= 3 && m <= 160) {
      std::vector<int> rem(m);
      for (int i = 0; i < m; i++) rem[i] = i;
      auto cross2 = [](XZ o, XZ a, XZ b) { return (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x); };
      // 잇는 선이 가장 짧은 귀부터 잘라, 긴 승강장이 끝에서 끝까지 가는 바늘 모양 삼각형이 되지 않게
      while (rem.size() > 2) {
        const int R = (int)rem.size();
        int best = -1;
        double bestL = INF;
        for (int i = 0; i < R; i++) {
          const int i0 = rem[(i + R - 1) % R], i1 = rem[i], i2 = rem[(i + 1) % R];
          const XZ a = P[i0], b = P[i1], c = P[i2];
          const double l = (c.x - a.x) * (c.x - a.x) + (c.z - a.z) * (c.z - a.z);
          if (l >= bestL || cross2(a, b, c) <= 1e-4) continue;
          bool anyIn = false;
          for (int ik : rem) {
            if (ik == i0 || ik == i1 || ik == i2) continue;
            const XZ p = P[ik];
            if (cross2(a, b, p) >= 0 && cross2(b, c, p) >= 0 && cross2(c, a, p) >= 0) { anyIn = true; break; }
          }
          if (!anyIn) { best = i; bestL = l; }
        }
        if (best < 0) break;
        top(rem[(best + R - 1) % R]); top(rem[(best + 1) % R]); top(rem[best]);
        rem.erase(rem.begin() + best);
      }
    } else if (m >= 3) {
      double cx = 0, cz = 0, zs = 0;
      int zc = 0;
      for (int i = 0; i < m; i++) { cx += P[i].x; cz += P[i].z; if (!std::isnan(Z[i])) { zs += Z[i]; zc++; } }
      cx /= m; cz /= m;
      const double czm = zc > 0 ? zs / zc : NAN;
      for (int i = 0; i < m; i++) { putProp(M, {cx, h, cz}, up, PLAIN, cx, cz, czm); top((i + 1) % m); top(i); }
    }
    if (m < 3) return;
    double cx = 0, cz = 0;
    for (const XZ& p : P) { cx += p.x; cz += p.z; }
    cx /= m; cz /= m;
    double cxx = 0, cxz = 0, czz = 0;
    for (const XZ& p : P) { const double dx = p.x - cx, dz = p.z - cz; cxx += dx * dx; cxz += dx * dz; czz += dz * dz; }
    const double ang = 0.5 * std::atan2(2 * cxz, cxx - czz), ux = std::cos(ang), uz = std::sin(ang), vx = -uz, vz = ux;
    Vec U(m), V(m);
    double uMin = INF, uMax = -INF, vMin = INF, vMax = -INF;
    for (int i = 0; i < m; i++) {
      const double dx = P[i].x - cx, dz = P[i].z - cz;
      U[i] = dx * ux + dz * uz; V[i] = dx * vx + dz * vz;
      uMin = std::min(uMin, U[i]); uMax = std::max(uMax, U[i]); vMin = std::min(vMin, V[i]); vMax = std::max(vMax, V[i]);
    }
    const double pLen = uMax - uMin;
    if (pLen < 20 || vMax - vMin < 2.2) return;
    const double u0 = uMin + pLen * 0.10, u1 = uMax - pLen * 0.10;
    const int nSegs = (int)std::max(1.0, roundJs((u1 - u0) / 14));
    std::vector<Canopy> slices;
    for (int si = 0; si <= nSegs; si++) {
      const double u = u0 + ((u1 - u0) * si) / nSegs;
      double lo = INF, hi = -INF, zSum = 0;
      int zCnt = 0, hits = 0;
      for (int i = 0; i < m; i++) {
        const int j = (i + 1) % m;
        const double ua = U[i], ub = U[j];
        if (!((ua <= u && ub > u) || (ub <= u && ua > u))) continue;
        const double f = (u - ua) / (ub - ua), vv = V[i] + (V[j] - V[i]) * f, za = Z[i], zb = Z[j];
        lo = std::min(lo, vv); hi = std::max(hi, vv); hits++;
        if (!std::isnan(za) && !std::isnan(zb)) { zSum += za + (zb - za) * f; zCnt++; }
        else if (!std::isnan(za)) { zSum += za; zCnt++; }
        else if (!std::isnan(zb)) { zSum += zb; zCnt++; }
      }
      if (hits < 2) continue;
      const double hw = std::min((hi - lo) * 0.44, 4.2);
      if (hw < 0.9) continue;
      const double vMid = (lo + hi) * 0.5;
      slices.push_back({cx + ux * u + vx * vMid, cz + uz * u + vz * vMid, ux, uz, vx, vz, hw, zCnt > 0 ? zSum / zCnt : NAN});
    }
    emitCanopy(M, slices, h);
    return;
  }
  Vec al{0};
  for (int k = 1; k < nPts; k++) {
    const XZ p0 = pl.pts[k - 1], p1 = pl.pts[k];
    const double l = dist(p0, p1);
    al.push_back(al[k - 1] + l);
    if (l < 0.3) continue;
    wallBand(M, p0, p1, pl.abs[k - 1], pl.abs[k], -(p1.z - p0.z) / l, (p1.x - p0.x) / l, 1.6, -0.8, h, PLAIN);
  }
  const double pLen = al[nPts - 1];
  if (pLen < 20) return;
  const double s0 = pLen * 0.10, s1 = pLen * 0.90;
  const int nSegs = (int)std::max(1.0, roundJs((s1 - s0) / 14));
  std::vector<Canopy> slices;
  for (int si = 0; si <= nSegs; si++) {
    const double s = s0 + ((s1 - s0) * si) / nSegs;
    int k = 1;
    while (k < nPts - 1 && al[k] < s) k++;
    const XZ p0 = pl.pts[k - 1], p1 = pl.pts[k];
    const double L = std::max(1e-3, al[k] - al[k - 1]), f = clampD((s - al[k - 1]) / L, 0, 1), ux = (p1.x - p0.x) / L, uz = (p1.z - p0.z) / L;
    const double z0 = pl.abs[k - 1], z1 = pl.abs[k], z = !std::isnan(z0) && !std::isnan(z1) ? z0 + (z1 - z0) * f : std::isnan(z0) ? z1 : z0;
    slices.push_back({p0.x + (p1.x - p0.x) * f, p0.z + (p1.z - p0.z) * f, ux, uz, -uz, ux, 1.45, z});
  }
  emitCanopy(M, slices, h);
}

/** 두 점(절대 고도) 사이의 네모 부재(roadGraphMesh.ts addMember) */
static inline void emitMember(Mesh& M, XZ p0, XZ p1, double z0, double z1, double rad, const W4& w) {
  const double ex = p1.x - p0.x, ey = z1 - z0, ez = p1.z - p0.z, el = hyp(ex, ey, ez);
  if (el < 0.2) return;
  const double ux = ex / el, uy = ey / el, uz = ez / el;
  double vx = -uz, vz = ux, vl = hyp(vx, vz);
  if (vl < 0.05) { vx = 1; vz = 0; vl = 1; }
  vx /= vl; vz /= vl;
  const double wx = uy * vz, wy = uz * vx - ux * vz, wz = -uy * vx;
  const double offs[4][2] = {{-rad, -rad}, {rad, -rad}, {rad, rad}, {-rad, rad}};
  const V3 norm[4] = {{-wx, -wy, -wz}, {vx, 0, vz}, {wx, wy, wz}, {-vx, 0, -vz}};
  for (int i = 0; i < 4; i++) {
    const double* o[2] = {offs[i], offs[(i + 1) % 4]};
    V3 c[4];
    for (int q = 0; q < 4; q++) {
      const double o1 = o[q == 0 || q == 3 ? 0 : 1][0], o2 = o[q == 0 || q == 3 ? 0 : 1][1];
      const XZ p = q < 2 ? p0 : p1;
      c[q] = {p.x + vx * o1 + wx * o2, wy * o2, p.z + vz * o1 + wz * o2};
    }
    const int* ord = facing(c[0], c[1], {c[2].x, c[2].y + ey, c[2].z}, norm[i]);
    for (int k = 0; k < 6; k++) { const int q = ord[k]; const XZ p = q < 2 ? p0 : p1; putProp(M, c[q], norm[i], w, p.x, p.z, q < 2 ? z0 : z1); }
  }
}

static inline void emitPropLine(Mesh& M, const PropLine& pl) {
  const size_t nPts = pl.pts.size();
  if (nPts < 2 || pl.kind == LK_SPAN) return;
  if (pl.kind == LK_MEMBER || pl.kind == LK_TOWER) {
    for (size_t k = 1; k < nPts; k++)
      if (!std::isnan(pl.abs[k - 1]) && !std::isnan(pl.abs[k])) emitMember(M, pl.pts[k - 1], pl.pts[k], pl.abs[k - 1], pl.abs[k], pl.heightM * 0.5, pl.kind == LK_TOWER ? PLAIN : STEEL);
    return;
  }
  if (pl.kind == LK_PLATFORM) { emitPlatform(M, pl); return; }
  const double h = pl.heightM;
  for (size_t k = 1; k < nPts; k++) {
    const XZ p0 = pl.pts[k - 1], p1 = pl.pts[k];
    const double l = dist(p0, p1);
    if (l < 0.3) continue;
    const double nx = -(p1.z - p0.z) / l, nz = (p1.x - p0.x) / l, z0 = pl.abs[k - 1], z1 = pl.abs[k];
    auto band = [&](double t, double yb, double yt, const W4& w) { wallBand(M, p0, p1, z0, z1, nx, nz, t, yb, yt, w); };
    switch (pl.kind) {
      case LK_NOISE_BARRIER: {
        const double baseH = std::min(1.2, h * 0.35);
        band(0.16, -0.3, baseH, PLAIN);
        if (h > baseH + 0.1) { band(0.11, baseH, h, GLASS); band(0.14, h, h + 0.14, STEEL); }
        break;
      }
      case LK_NOISE_TUNNEL: {
        const double span = 7.0, wallH = std::max(4.8, h);
        for (double sg : {-1.0, 1.0}) {
          const XZ q0{p0.x + nx * sg * span, p0.z + nz * sg * span}, q1{p1.x + nx * sg * span, p1.z + nz * sg * span};
          wallBand(M, q0, q1, z0, z1, nx, nz, 0.2, -0.3, 1.4, PLAIN);
          wallBand(M, q0, q1, z0, z1, nx, nz, 0.14, 1.4, wallH, GLASS);
        }
        const XZ P[4] = {p0, p0, p1, p1};
        const double Z[4] = {z0, z0, z1, z1}, off[4] = {-span, span, span, -span};
        for (int i : FAN) putProp(M, {P[i].x + nx * off[i], wallH, P[i].z + nz * off[i]}, {0, 1, 0}, GLASS, P[i].x, P[i].z, Z[i]);
        for (int i : FLIP) putProp(M, {P[i].x + nx * off[i], wallH - 0.18, P[i].z + nz * off[i]}, {0, -1, 0}, STEEL, P[i].x, P[i].z, Z[i]);
        break;
      }
      case LK_RETAINING: band(0.30, -1.5, h, PLAIN); break;
      case LK_GUARD: band(0.08, 0.42, std::max(0.75, h), STEEL); break;
      case LK_JERSEY: band(0.24, -0.2, std::max(0.85, h), PLAIN); break;
      default: break;
    }
  }
}

static inline void emitPropPoint(Mesh& M, const PropPoint& pp) {
  const double fx = std::cos(pp.yaw), fz = std::sin(pp.yaw), rx = fz, rz = -fx, hw = std::max(3.0, pp.widthM * 0.5), h = std::max(4.5, pp.heightM);
  auto box = [&](double u0, double u1, double y0, double y1, double f0, double f1, const W4& w) {
    auto v = [&](double u, double y, double f) -> V3 { return {pp.x + rx * u + fx * f, y, pp.z + rz * u + fz * f}; };
    auto face = [&](const V3 (&c)[4], V3 nn) { const int* ord = facing(c[0], c[1], c[2], nn); for (int i = 0; i < 6; i++) putProp(M, c[ord[i]], nn, w, pp.x, pp.z, pp.abs); };
    face({v(u0, y0, f1), v(u1, y0, f1), v(u1, y1, f1), v(u0, y1, f1)}, {fx, 0, fz});
    face({v(u1, y0, f0), v(u0, y0, f0), v(u0, y1, f0), v(u1, y1, f0)}, {-fx, 0, -fz});
    face({v(u1, y0, f1), v(u1, y0, f0), v(u1, y1, f0), v(u1, y1, f1)}, {rx, 0, rz});
    face({v(u0, y0, f0), v(u0, y0, f1), v(u0, y1, f1), v(u0, y1, f0)}, {-rx, 0, -rz});
    face({v(u0, y1, f1), v(u1, y1, f1), v(u1, y1, f0), v(u0, y1, f0)}, {0, 1, 0});
    face({v(u0, y0, f0), v(u1, y0, f0), v(u1, y0, f1), v(u0, y0, f1)}, {0, -1, 0});
  };
  if (pp.kind == PK_GANTRY) {
    box(-hw - 0.55, -hw - 0.05, -0.5, h, -0.28, 0.28, STEEL);
    box(hw + 0.05, hw + 0.55, -0.5, h, -0.28, 0.28, STEEL);
    box(-hw - 0.55, hw + 0.55, h - 1.1, h, -0.35, 0.35, STEEL);
    box(-hw * 0.75, hw * 0.75, h - 1.4, h + 0.35, 0.35, 0.45, GLASS);
  } else if (pp.kind == PK_TOLL) {
    const double cw = hw + 1.4;
    box(-cw, cw, h - 0.9, h, -4.0, 4.0, PLAIN);
    box(-cw - 0.08, cw + 0.08, h - 1.05, h + 0.08, -4.08, -3.92, STEEL);
    box(-cw - 0.08, cw + 0.08, h - 1.05, h + 0.08, 3.92, 4.08, STEEL);
    box(-cw + 0.3, -cw + 1.0, -0.5, h - 0.9, -0.45, 0.45, PLAIN);
    box(cw - 1.0, cw - 0.3, -0.5, h - 0.9, -0.45, 0.45, PLAIN);
    const int n = (int)std::max(1.0, std::min(6.0, roundJs(pp.widthM / 6.5)));
    for (int i = 0; i < n; i++) { const double u = n == 1 ? 0 : -hw * 0.7 + ((double)i / (n - 1)) * (hw * 1.4); box(u - 0.65, u + 0.65, -0.3, 2.7, -2.2, 2.2, PLAIN); }
  }
}

}  // namespace deck

/** 입력(packDeckInput)에서 상판 메시. 입력이 깨졌거나 취소되면 빈 배열, 그릴 것이 없으면 정점 0 */
static inline std::vector<uint8_t> buildDeckMeshPacked(const double* data, size_t len, const CancelToken& cancel = CancelToken()) {
  using namespace deck;
  Input in;
  if (!data || !readDeckInput(data, len, in)) return {};
  Ribbons ribbons;
  if (!buildDeckRibbons(in, ribbons, cancel)) return {};
  Mesh M;
  for (const GoreQuad& q : fillDeckHoles(ribbons, in)) for (int i : FAN) {
    const Corner& c = q[i];
    M.vert({c.x, -GORE_TUCK_M, c.z}, {0, 1, 0}, c.x, c.z, W4{{0, 0, 50, 8 + 16 + 128 + 256}}, c.x, c.z, c.x, c.z,
           ABS_T_BASE + c.y - DECK_LIFT_M, std::max(0.01, c.lift), 0, c.lift < DECK_LAND_M ? 0.1 : 0);
  }
  const Roofs roofs = roofRoads(in);
  for (size_t di = 0; di < in.decks.size(); di++) {
    if ((di & 31) == 0 && cancel.isCancelled()) return {};
    const Deck& d = in.decks[di];
    if (d.pts.size() < 2) continue;
    if (!usable(d)) { emitUnderpass(M, in.decks, di, roofs); continue; }
    if (!ribbons[di]) continue;
    thinRibbon(*ribbons[di], d, DECK_LAND_M);
    emitDeck(M, d, *ribbons[di], in.lines);
    ribbons[di].reset();
  }
  for (const Portal& p : in.portals) emitPortal(M, p, roofs);
  for (const PropLine& l : in.lines) emitPropLine(M, l);
  for (const PropPoint& p : in.points) emitPropPoint(M, p);
  if (cancel.isCancelled()) return {};
  refineVerts(M.v);
  return in.packed ? M.packInts() : M.pack();
}

}  // namespace bake
