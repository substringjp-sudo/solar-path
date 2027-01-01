// fine_buildings_bake.h — PLATEAU 정밀 건물(P3D1 타일): 풀기 → 가까운 LOD3 먼저, 그 밖 LOD2 는 높은 것부터 겹치지 않게 고르기 → 화면용 정점.
// 규칙은 plateauMeshTiles.ts(JS 예비 경로)와 같습니다. 고치면 양쪽을 함께. 부르는 쪽: near_buildings_bake.h
#pragma once
#include <unordered_map>
#include <unordered_set>
#include "building_bake.h"
#include "deck_ribbon_bake.h"
#include "gunzip.h"
#include "road_mesh_bake.h"

namespace bake {
namespace near_bld {

struct Xz { double x, z; };
struct Foot { double cx, cz, x0, x1, z0, z1; const Xz* ring; size_t n; };

inline bool inRing(double x, double z, const Xz* r, size_t n) {
  bool in = false;
  for (size_t i = 0, j = n - 1; i < n; j = i++)
    if ((r[i].z > z) != (r[j].z > z) && x < ((r[j].x - r[i].x) * (z - r[i].z)) / (r[j].z - r[i].z) + r[i].x) in = !in;
  return in;
}

inline bool anyPointIn(const Xz* a, size_t na, const Xz* b, size_t nb) {
  for (size_t i = 0; i < na; i++) {
    const Xz &p = a[i], &q = a[(i + 1) % na];
    if (inRing(p.x, p.z, b, nb) || inRing((p.x + q.x) * 0.5, (p.z + q.z) * 0.5, b, nb)) return true;
  }
  return false;
}

inline bool ringsOverlap(const Xz* a, size_t na, double ax, double az, const Foot& f) {
  const Xz* b = f.ring;
  if (inRing(ax, az, b, f.n) || inRing(f.cx, f.cz, a, na) || anyPointIn(a, na, b, f.n) || anyPointIn(b, f.n, a, na)) return true;
  auto side = [](const Xz& p, const Xz& q, const Xz& r) { return (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x); };
  auto split = [](double u, double v) { return (u > 1e-4 && v < -1e-4) || (u < -1e-4 && v > 1e-4); };
  for (size_t i = 0; i < na; i++) for (size_t j = 0; j < f.n; j++) {
    const Xz &p = a[i], &q = a[(i + 1) % na], &r = b[j], &s = b[(j + 1) % f.n];
    if (split(side(p, q, r), side(p, q, s)) && split(side(r, s, p), side(r, s, q))) return true;
  }
  return false;
}

/** 64 m 칸마다의 발자국 번호 */
struct FootGrid {
  std::unordered_map<uint64_t, std::vector<int>> cells;
  static int cell(double v) { return (int)std::floor(v / 64); }
  static uint64_t key(int x, int z) { return ((uint64_t)(uint32_t)x << 32) | (uint32_t)z; }
  void add(const Foot& f, int id) {
    for (int x = cell(f.x0); x <= cell(f.x1); x++) for (int z = cell(f.z0); z <= cell(f.z1); z++) cells[key(x, z)].push_back(id);
  }
  /** 걸치는 칸의 번호마다 fn. true 를 돌려주면 멈추고 true (같은 번호가 두 번 올 수 있음) */
  template <class F> bool any(const Foot& f, F&& fn) const {
    for (int x = cell(f.x0); x <= cell(f.x1); x++) for (int z = cell(f.z0); z <= cell(f.z1); z++) {
      const auto it = cells.find(key(x, z));
      if (it != cells.end()) for (int id : it->second) if (fn(id)) return true;
    }
    return false;
  }
};

struct FineTile {
  std::vector<uint8_t> raw;
  double lat = 0, lon = 0;
  float minE = 0, maxE = 0, minS = 0, maxS = 0, minH = 0, maxH = 0;
  uint32_t nB = 0, nV = 0, nF = 0;
  const float *cx, *cz, *topH, *botH, *fp;
  const uint32_t *hash, *vStart, *fStart;
  const uint8_t *style, *grid;
  const uint16_t* pos;
  const int8_t* nor;
  const int16_t* uv;
};

/** plateauMeshTiles.ts decodeP3d1Tile 과 같은 배치. 깨졌으면 false */
inline bool readFine(const uint8_t* in, size_t len, FineTile& t) {
  t.raw = gunzipOrCopy(in, len);
  const std::vector<uint8_t>& r = t.raw;
  if (r.size() < 60 || std::memcmp(r.data(), "P3D1\1", 5) != 0) return false;
  std::memcpy(&t.lat, &r[8], 8); std::memcpy(&t.lon, &r[16], 8); std::memcpy(&t.minE, &r[24], 24);
  std::memcpy(&t.nB, &r[48], 4); std::memcpy(&t.nV, &r[52], 4); std::memcpy(&t.nF, &r[56], 4);
  if (!t.nB || !t.nV || t.nB > r.size() || t.nV > r.size() || t.nF > r.size()) return false;
  size_t at = 60;
  const auto take = [&](size_t bytes) { const uint8_t* p = r.data() + at; at += (bytes + 3) & ~(size_t)3; return p; };
  const size_t b = t.nB, v = t.nV;
  if (60 + b * 28 + 8 + (size_t)t.nF * 8 + ((b + 3) & ~(size_t)3) + ((v * 6 + 3) & ~(size_t)3) + ((v * 3 + 3) & ~(size_t)3) + v * 4 + ((v * 2 + 3) & ~(size_t)3) > r.size()) return false;
  t.cx = (const float*)take(b * 4); t.cz = (const float*)take(b * 4); t.topH = (const float*)take(b * 4); t.botH = (const float*)take(b * 4);
  t.hash = (const uint32_t*)take(b * 4); t.vStart = (const uint32_t*)take(b * 4 + 4); t.fStart = (const uint32_t*)take(b * 4 + 4);
  t.fp = (const float*)take((size_t)t.nF * 8);
  t.style = take(b);
  t.pos = (const uint16_t*)take(v * 6); t.nor = (const int8_t*)take(v * 3); t.uv = (const int16_t*)take(v * 4); t.grid = take(v * 2);
  for (size_t i = 0; i < b; i++) if (t.vStart[i] > t.vStart[i + 1] || t.fStart[i] > t.fStart[i + 1]) return false;
  return t.vStart[b] <= t.nV && t.fStart[b] <= t.nF;
}

/** 고른 건물 하나. foot.ring 은 `Fine::rings` 를 가리킴 */
struct FinePick {
  const FineTile* t; uint32_t b; double dx, dz, area; Foot foot;
  size_t verts() const { const size_t n = t->vStart[b + 1] - t->vStart[b]; return n - n % 3; }
};

struct Fine {
  std::vector<FineTile> tiles;
  std::vector<FinePick> picks;          // 놓을 건물(LOD3 먼저)
  std::vector<std::vector<Xz>> rings;   // 타일마다 모든 발자국 점(관측자 기준 m)
  size_t lod3 = 0, verts = 0, ringPts = 0;
};

/** 겹친 넓이가 작은 쪽의 30 % 이상인가(7 × 7 표본) */
inline bool areaOverlap(const Foot& a, double areaA, const Foot& b, double areaB) {
  const double x0 = std::max(a.x0, b.x0), x1 = std::min(a.x1, b.x1), z0 = std::max(a.z0, b.z0), z1 = std::min(a.z1, b.z1);
  if (x1 <= x0 || z1 <= z0) return false;
  const double least = std::min(areaA, areaB), box = (x1 - x0) * (z1 - z0);
  if (least <= 1e-4 || box < least * 0.3) return false;
  const double need = std::ceil((least * 0.3) / (box / 49));
  if (need > 49) return false;
  const double dx = (x1 - x0) / 7, dz = (z1 - z0) / 7;
  int both = 0;
  for (int i = 0; i < 7; i++) for (int j = 0; j < 7; j++) {
    const double px = x0 + (i + 0.5) * dx, pz = z0 + (j + 0.5) * dz;
    if (inRing(px, pz, a.ring, a.n) && inRing(px, pz, b.ring, b.n) && ++both >= need) return true;
  }
  return false;
}

/** tiles 앞의 n3 장이 LOD3, 나머지가 LOD2 */
inline void pickFine(Fine& f, size_t n3, double lat, double lon, double kx, double kz, double r3, double r2) {
  std::unordered_set<uint32_t> taken;
  FootGrid near3, grid2;
  std::vector<FinePick> want;
  f.rings.resize(f.tiles.size());
  for (size_t k = 0; k < f.tiles.size(); k++) {
    const FineTile& t = f.tiles[k];
    if (!t.nB) continue;
    const bool lod3 = k < n3;
    const double dx = (t.lon - lon) * kx, dz = -(t.lat - lat) * kz, reach = lod3 ? r3 : r2;
    std::vector<Xz>& ring = f.rings[k];
    ring.resize(t.nF);
    for (size_t i = 0; i < t.nF; i++) ring[i] = { dx + t.fp[i * 2], dz + t.fp[i * 2 + 1] };
    for (uint32_t b = 0; b < t.nB; b++) {
      if (taken.count(t.hash[b])) continue;
      const double gx = dx + t.cx[b], gz = dz + t.cz[b], d2 = gx * gx + gz * gz;
      const size_t n = t.fStart[b + 1] - t.fStart[b];
      if (!(d2 <= reach * reach) || n < 3) continue;
      Foot o{ gx, gz, 1e300, -1e300, 1e300, -1e300, ring.data() + t.fStart[b], n };
      double area = 0;
      for (size_t i = 0, j = n - 1; i < n; j = i++) {
        const Xz &p = o.ring[i], &q = o.ring[j];
        o.x0 = std::min(o.x0, p.x); o.x1 = std::max(o.x1, p.x); o.z0 = std::min(o.z0, p.z); o.z1 = std::max(o.z1, p.z);
        area += q.x * p.z - p.x * q.z;
      }
      if (d2 < 9 || (o.x0 <= 2.5 && o.x1 >= -2.5 && o.z0 <= 2.5 && o.z1 >= -2.5)) continue;   // 관측자가 선 건물
      if (t.vStart[b + 1] <= t.vStart[b]) continue;
      const FinePick p{ &t, b, dx, dz, std::fabs(area) * 0.5, o };
      if (lod3) { near3.add(o, (int)f.picks.size()); f.picks.push_back(p); taken.insert(t.hash[b]); continue; }
      const bool hit = near3.any(o, [&](int id) {
        const Foot& q = f.picks[(size_t)id].foot;
        return !(o.x1 < q.x0 || o.x0 > q.x1 || o.z1 < q.z0 || o.z0 > q.z1) && ringsOverlap(o.ring, n, gx, gz, q);
      });
      if (!hit) want.push_back(p);
    }
  }
  f.lod3 = f.picks.size();
  std::stable_sort(want.begin(), want.end(), [&](const FinePick& a, const FinePick& b) {
    const float ha = a.t->topH[a.b], hb = b.t->topH[b.b];
    return ha != hb ? ha > hb : a.verts() > b.verts();
  });
  for (const FinePick& p : want) {
    const uint32_t h = p.t->hash[p.b];
    if (taken.count(h)) continue;
    if (p.area > 1e-4 && grid2.any(p.foot, [&](int id) { const FinePick& q = f.picks[(size_t)id]; return areaOverlap(p.foot, p.area, q.foot, q.area); })) continue;
    grid2.add(p.foot, (int)f.picks.size());
    f.picks.push_back(p);
    taken.insert(h);
  }
  // 높이 순으로 골랐으니, 그릴 때 덩어리로 이어지게 땅 칸 순으로 다시 놓음
  std::stable_sort(f.picks.begin() + (std::ptrdiff_t)f.lod3, f.picks.end(), [](const FinePick& a, const FinePick& b) { return road::cellKey(a.foot.cx, a.foot.cz) < road::cellKey(b.foot.cx, b.foot.cz); });
  for (const FinePick& p : f.picks) { f.verts += p.verts(); f.ringPts += p.foot.n; }
}

/** 건물 하나의 정점을 씁니다. 창 줄 수는 그 벽이 실제로 닿는 높이까지로 줄임(저층부 · 단차 벽에서 맨 윗줄이 잘리지 않게) */
inline void emitFine(const FinePick& f, float* pos, float* nor, float* gnd, float* wal, float* sty) {
  struct Span { size_t v; int32_t plane; double u0, u1, v0, v1; int rows; };
  const FineTile& t = *f.t;
  const size_t from = t.vStart[f.b], n = f.verts();
  const double sE = ((double)t.maxE - t.minE) / 65535, sS = ((double)t.maxS - t.minS) / 65535, sH = ((double)t.maxH - t.minH) / 65535;
  const float style = (float)(t.style[f.b] & 3);
  std::vector<Span> spans;
  for (size_t v = 0; v + 2 < n; v += 3) {
    Span s{ v, 0, 1e300, -1e300, 1e300, -1e300, 0 };
    bool win = true;
    double n0[3] = {}, e0 = 0, s0 = 0;
    for (size_t k = v; k < v + 3; k++) {
      const uint16_t* q = t.pos + (from + k) * 3;
      const int8_t* m = t.nor + (from + k) * 3;
      const double x = f.dx + t.minE + q[0] * sE, z = f.dz + t.minS + q[2] * sS;
      pos[3 * k] = (float)x; pos[3 * k + 1] = (float)(t.minH + q[1] * sH); pos[3 * k + 2] = (float)z;
      double d[3] = { m[0] / 127.0, m[1] / 127.0, m[2] / 127.0 };
      const double l = deck::hyp(d[0], d[1], d[2]);
      if (l > 1e-4) for (double& c : d) c /= l; else { d[0] = 0; d[1] = 1; d[2] = 0; }
      for (int e = 0; e < 3; e++) nor[3 * k + e] = (float)d[e];
      if (k == v) { std::memcpy(n0, d, sizeof d); e0 = x; s0 = z; }
      gnd[2 * k] = (float)f.foot.cx; gnd[2 * k + 1] = (float)f.foot.cz;
      sty[k] = style;
      const int16_t* uv = t.uv + (from + k) * 2;
      const uint8_t* g = t.grid + (from + k) * 2;
      float* w = wal + 4 * k;
      if (uv[0] < 0 || uv[1] < 0 || !g[0] || !g[1]) { w[0] = w[1] = -1; w[2] = w[3] = 0; win = false; continue; }
      const double u = uv[0] * 0.1, h = uv[1] * 0.1;
      w[0] = (float)u; w[1] = (float)h; w[2] = g[0]; w[3] = g[1];
      s.u0 = std::min(s.u0, u); s.u1 = std::max(s.u1, u); s.v0 = std::min(s.v0, h); s.v1 = std::max(s.v1, h); s.rows = g[1];
    }
    if (!win || std::fabs(n0[1]) > 0.5 || !s.rows) continue;
    const auto r = [](double c) { return (int32_t)std::floor(c + 0.5); };
    s.plane = (int32_t)(((uint32_t)(r(n0[0] * 16) + 32) << 20) ^ ((uint32_t)(r(n0[2] * 16) + 32) << 12) ^ ((uint32_t)r((e0 * n0[0] + s0 * n0[2]) * 2) & 0xfff));
    spans.push_back(s);
  }
  // 같은 벽면 · 가로 4 m 칸끼리 모아 아래에서 위로 이어 붙음
  std::unordered_map<uint64_t, std::vector<uint32_t>> bins;
  const auto key = [](int32_t plane, int bin) { return ((uint64_t)(uint32_t)plane << 32) | (uint32_t)bin; };
  const auto bin = [](double u) { return (int)std::floor(u / 4.0); };
  for (uint32_t i = 0; i < spans.size(); i++) for (int b = bin(spans[i].u0); b <= bin(spans[i].u1); b++) bins[key(spans[i].plane, b)].push_back(i);
  for (auto& b : bins) std::stable_sort(b.second.begin(), b.second.end(), [&](uint32_t a, uint32_t c) { return spans[a].v0 < spans[c].v0; });
  for (uint32_t i = 0; i < spans.size(); i++) {
    const Span& s = spans[i];
    double top = s.v1;
    for (int b = bin(s.u0); b <= bin(s.u1); b++) for (uint32_t k : bins[key(s.plane, b)]) {
      const Span& o = spans[k];
      if (o.v0 > top + 0.45) break;
      if (k != i && o.u1 > s.u0 + 0.15 && o.u0 < s.u1 - 0.15 && o.v1 > top) top = o.v1;
    }
    const double rows = std::min((double)s.rows, std::floor(std::max(0.0, top - 0.18) / 3.2));
    if (rows != s.rows) for (size_t k = s.v; k < s.v + 3; k++) wal[4 * k + 3] = (float)rows;
  }
}

/** 지도 건물 메시(buildMergedBuildingsPacked 결과, 비어도 됨) 뒤에 정밀 건물을 이은 같은 모양의 바이트 */
inline std::vector<uint8_t> appendFine(const std::vector<uint8_t>& a, const Fine& f) {
  uint32_t h[4] = {};
  if (a.size() >= 16) std::memcpy(h, a.data(), 16);
  const size_t nB0 = h[0], nV0 = h[1], nR0 = h[2], n = f.picks.size(), nB = nB0 + n, nV = nV0 + f.verts, nR = nR0 + f.ringPts;
  const auto bytes = [](size_t b, size_t v, size_t r) { return 16 + v * 52 + b * 20 + (b + 1) * 4 + r * 8; };
  if (nB0 && a.size() != bytes(nB0, nV0, nR0)) return {};
  std::vector<uint8_t> out(bytes(nB, nV, nR));
  const uint32_t H[4] = { (uint32_t)nB, (uint32_t)nV, (uint32_t)nR, 0 };
  std::memcpy(out.data(), H, 16);
  const float* from = (const float*)(a.data() + 16);
  float *to = (float*)(out.data() + 16), *at[11];
  int i = 0;
  const auto field = [&](size_t old, size_t all) { if (old) std::memcpy(to, from, old * 4); from += old; at[i++] = to + old; to += all; };
  for (size_t k : { 3, 3, 2, 4, 1 }) field(nV0 * k, nV * k);
  for (int k = 0; k < 5; k++) field(nB0, nB);
  uint32_t* start = (uint32_t*)to + nB0;
  if (nB0) std::memcpy(to, from, (nB0 + 1) * 4); else *start = 0;
  from += nB0 + 1; to += nB + 1;
  field(nR0 * 2, nR * 2);
  std::vector<size_t> v0(n), r0(n);
  for (size_t k = 0, v = 0, r = 0; k < n; k++) { const FinePick& p = f.picks[k]; v0[k] = v; r0[k] = r; v += p.verts(); r += p.foot.n; start[k + 1] = (uint32_t)(nR0 + r); }
  const int parts = (int)std::min<size_t>(256, n);
  parallelFor(parts, [&](int part) {
    for (size_t k = n * part / parts; k < n * (part + 1) / parts; k++) {
      const FinePick& p = f.picks[k];
      emitFine(p, at[0] + v0[k] * 3, at[1] + v0[k] * 3, at[2] + v0[k] * 2, at[3] + v0[k] * 4, at[4] + v0[k]);
      at[5][k] = (float)p.foot.cx; at[6][k] = (float)p.foot.cz; at[7][k] = p.t->topH[p.b]; at[8][k] = p.t->botH[p.b];
      double far = 0;
      for (size_t q = 0; q < p.foot.n; q++) {
        const Xz& c = p.foot.ring[q];
        at[10][(r0[k] + q) * 2] = (float)c.x; at[10][(r0[k] + q) * 2 + 1] = (float)c.z;
        far = std::max(far, (c.x - p.foot.cx) * (c.x - p.foot.cx) + (c.z - p.foot.cz) * (c.z - p.foot.cz));
      }
      at[9][k] = (float)std::sqrt(far);
    }
  }, CancelToken::none());
  return out;
}

}  // namespace near_bld
}  // namespace bake
