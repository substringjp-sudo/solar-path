#pragma once
/**
 * far_select_bake.h — 거리별 3단계 먼 건물 타일(FAR2)을 풀고, 눈에서 보이는 낱채와 묶음 칸을 고릅니다.
 * 도심에서 건물 30만 채를 살펴 13만~17만 채를 남기는 일이라 화면 스레드에서 하면 몇 초 끊깁니다.
 * JS 와 1:1: far2TileCodec.ts decodeFar2Tile · farLodLoad.ts selectFar2 · farBuildings.ts finalizeClusterCells · farPickPack.ts packPicks.
 * 한쪽을 고치면 다른 쪽도 고치고 `node tools/precompute/verify-far-select.js` 를 돌립니다.
 *
 * 입력(farLodLoad.ts packFar2Select):
 *   머리 f64 48칸 [판 1, lat0, lon0, 안쪽 m, 바깥 m, 낱채 문턱°, 눈 해발, 방위 칸 수, 방위 폭°, 거리 칸 수, 거리 폭 m, 지구 유효 반지름 m,
 *     12: 가까운 땅 [n, 한 장 폭 m, u, v], 16: 먼 땅 [n, 폭, u, v], 20: 묶음 수, 21: 높이 상한, 22: 부피 높이 문턱, 23: 랜드마크 부피,
 *     24: z13 · z12 타일이 낱채로 두는 낮은 끝(m), 26: 링마다 [끝 m, 칸 m, 최소 면적, 최소 채 수, 한도] × 3, 41: 링마다 [지도 z, 한 변 칸 수] × 3]
 *   지평선 f32 방위 × 거리, 땅 높이 RGBA 가까운 · 먼, 묶음마다 [u32 장 수, 장마다 (u32 길이, 바이트, 4 바이트 맞춤)] — 첫 장이 z12 바탕
 * 출력: u32 [표식 'FSL1', 묶음 수], 묶음마다 u32 [바탕 읽힘, 못 읽은 장 수, 고른 수, 가로등 실수 수], 이어서 묶음마다 f64 고른 것 × 14칸, f32 가로등 위경도
 */
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <string>
#include <unordered_map>
#include <vector>
#include "deck_ribbon_bake.h"
#include "gunzip.h"
#include "terrain_bake.h"

namespace bake {
namespace farsel {

static constexpr double PI_ = 3.14159265358979323846, RAD_ = PI_ / 180.0;
static constexpr int REC = 14;

struct Places { std::vector<float> fx, fy; };
struct Tile {
  uint32_t z = 0, x = 0, y = 0, count = 0, gridN = 0, cellCount = 0;
  Places at, lamps;
  std::vector<float> h, minH, half, major, axis, area;
  const uint8_t* flags = nullptr;
  std::vector<uint32_t> cell;
  const uint8_t* cellBuildings = nullptr;
  std::vector<float> cArea, cH, cTop, cx, cy, sx, sy, r;
};

static inline uint32_t u32At(const uint8_t* p) { uint32_t v; std::memcpy(&v, p, 4); return v; }
static inline uint32_t u16At(const uint8_t* p) { return (uint32_t)p[0] | ((uint32_t)p[1] << 8); }

/** 압축을 푼 바이트 → 타일. raw 는 t 보다 오래 살아 있어야 함 */
static inline bool decodeTile(const std::vector<uint8_t>& raw, double maxH, Tile& t) {
  constexpr size_t HEAD = 40;
  if (raw.size() < HEAD || std::memcmp(raw.data(), "FAR2", 4) != 0 || raw[4] != 1) return false;
  const uint8_t* d = raw.data();
  const bool hasMin = u16At(d + 6) & 1;
  t.z = d[5]; t.x = u32At(d + 8); t.y = u32At(d + 12);
  t.count = u32At(d + 16);
  const uint32_t lampN = u32At(d + 20), bits = u16At(d + 34);
  t.cellCount = u32At(d + 24); t.gridN = u16At(d + 32);
  if (bits < 7 || bits > 16 || t.z > 22) return false;
  const size_t n = t.count, nc = t.cellCount, side = (size_t)1 << (bits - 7), buckets = side * side, onBytes = ((size_t)t.gridN * t.gridN + 7) / 8;
  const uint64_t size = HEAD + (n ? buckets * 2 + (uint64_t)n * (hasMin ? 12 : 10) : 0) + (lampN ? buckets * 2 + (uint64_t)lampN * 2 : 0) + (nc ? onBytes + (uint64_t)nc * 10 : 0);
  if (size != raw.size()) return false;
  const double unit = 1.0 / (double)((uint64_t)1 << bits);
  size_t off = HEAD;
  const auto plane = [&](size_t k) { const uint8_t* p = d + off; off += k; return p; };
  const auto wide = [&](size_t k, double scale) {
    const uint8_t *lo = plane(k), *hi = plane(k);
    std::vector<float> out(k);
    for (size_t i = 0; i < k; i++) out[i] = (float)((lo[i] + hi[i] * 256) * scale);
    return out;
  };
  const auto scaled = [&](size_t k, double scale) {
    const uint8_t* a = plane(k);
    std::vector<float> out(k);
    for (size_t i = 0; i < k; i++) out[i] = (float)(a[i] * scale);
    return out;
  };
  const auto places = [&](size_t k, Places& p) {
    p.fx.resize(k); p.fy.resize(k);
    if (!k) return true;
    const uint8_t *cnt = plane(buckets * 2), *lx = plane(k), *ly = plane(k);
    size_t i = 0;
    for (size_t b = 0; b < buckets; b++) {
      const size_t end = i + u16At(cnt + b * 2);
      if (end == i) continue;
      if (end > k) return false;
      const double bx = (double)(b % side) * 128 + 0.5, by = (double)(b / side) * 128 + 0.5;
      for (; i < end; i++) { p.fx[i] = (float)((bx + lx[i]) * unit); p.fy[i] = (float)((by + ly[i]) * unit); }
    }
    return i == k;
  };
  if (!places(n, t.at)) return false;
  t.h = wide(n, 0.1); t.half = wide(n, 0.25);
  const uint8_t *maj = plane(n), *ang = plane(n), *root = plane(n);
  t.flags = plane(n);
  if (hasMin && n) t.minH = wide(n, 0.1);
  t.major.resize(n); t.axis.resize(n); t.area.resize(n);
  for (size_t i = 0; i < n; i++) {
    if (t.h[i] > maxH) t.h[i] = (float)maxH;
    if (!t.minH.empty() && t.minH[i] > t.h[i]) t.minH[i] = t.h[i];
    t.major[i] = (float)(((double)t.half[i] * maj[i]) / 31);
    t.axis[i] = (float)((ang[i] * PI_) / 256);
    t.area[i] = (float)(root[i] * root[i]);
  }
  if (!places(lampN, t.lamps)) return false;
  if (!nc) return true;
  const uint8_t* on = plane(onBytes);
  t.cell.reserve(nc);
  for (uint32_t c = 0; c < t.gridN * t.gridN; c++) if ((on[c >> 3] >> (c & 7)) & 1) t.cell.push_back(c);
  if (t.cell.size() != nc) return false;
  t.cellBuildings = plane(nc);
  t.cArea = wide(nc, 1); t.cH = scaled(nc, 0.05); t.cTop = scaled(nc, 0.05);
  t.cx = scaled(nc, 1.0 / 255); t.cy = scaled(nc, 1.0 / 255); t.sx = scaled(nc, 1.0 / 510); t.sy = scaled(nc, 1.0 / 510); t.r = scaled(nc, 1);
  for (float& v : t.r) v = (float)(((double)v - 128) / 127);
  return true;
}

struct Ring { double endM, cellM, minArea, minCount, cap; int z, n; };
struct Cell { int ring; double gx, gy, ox, oz, count, area, h, maxH, minH, dE, dS, dE2, dS2, dEdS, maxVis; };

struct Ctx {
  double lat0, lon0, innerM, outerM, minVis, eyeM, azStep, distStep, effR, maxH, volH, landmark, cut[2];
  int nAz, nDist;
  const float* cum;
  struct Dem { const uint8_t* rgba; int n; double span, u, v; } fine, far;
  Ring ring[3];
  double mLat = 111320.0, mLon;

  double lonOf(double x, int z) const { return (x / std::ldexp(1.0, z)) * 360 - 180; }
  double latOf(double y, int z) const { return std::atan(std::sinh(PI_ * (1 - (2 * y) / std::ldexp(1.0, z)))) / RAD_; }
  double east(double lon) const { return (lon - lon0) * mLon; }
  double south(double lat) const { return -(lat - lat0) * mLat; }
  bool ground(double e, double s, double& h) const {
    return sampleTerrariumPatch(fine.rgba, fine.n, fine.span, fine.u, fine.v, e, s, h) || sampleTerrariumPatch(far.rgba, far.n, far.span, far.u, far.v, e, s, h);
  }
  static double normAz(double a) { return std::fmod(std::fmod(a, 360.0) + 360.0, 360.0); }
  /** 땅에 가리지 않고 보이는 각높이(°) */
  double visible(double e, double s, double d, double g, double h) const {
    const double dr = (d * d) / (2 * effR), top = std::atan2(g + h - eyeM - dr, d) / RAD_, base = std::atan2(g - eyeM - dr, d) / RAD_;
    double occ = -90;
    const int k = std::min((int)std::floor(d / distStep) - 1, nDist - 1);
    if (k >= 0) {
      const int a0 = (int)deck::roundJs(normAz(normAz(std::atan2(e, -s) / RAD_)) / azStep) % nAz;
      occ = std::numeric_limits<double>::infinity();
      for (int da = -1; da <= 1; da++) occ = std::min(occ, (double)cum[(size_t)((a0 + da + nAz) % nAz) * nDist + k]);
    }
    return top - std::max(base, occ);
  }
  /** farPickScore: 낱채로 뽑을지와 순위. −∞ = 묶음으로 */
  double score(double v, double d, double h, double area, double major, bool complex) const {
    bool pass = v >= minVis;
    double sc = v;
    if (minVis > 0 && v > 0) {
      if (complex) { if (!pass && v >= std::min(minVis, 0.03)) pass = true; sc += 0.16; }
      if (area > 0 && h >= volH) {
        const double app = v * (((2 * major) / std::max(d, 1.0)) / RAD_);
        if (!pass && ((app >= minVis * minVis * 2.5 && v >= minVis * 0.35) || (area * h >= landmark && v >= minVis * 0.30))) pass = true;
        if (pass) sc += std::min(0.25, std::sqrt(std::max(0.0, app)) * 0.35);
      }
    }
    return pass ? sc : -std::numeric_limits<double>::infinity();
  }
};

/** 타일 안 자리(0~1) → 동 · 남(m). 세로는 64 토막 */
struct Proj {
  static constexpr int STEPS = 64;
  double e0, e1, s[STEPS + 2];
  Proj(const Ctx& c, const Tile& t) {
    e0 = c.east(c.lonOf(t.x, t.z)); e1 = c.east(c.lonOf((double)t.x + 1, t.z));
    for (int i = 0; i <= STEPS + 1; i++) s[i] = c.south(c.latOf(t.y + (double)i / STEPS, t.z));
  }
  double e(double fx) const { return e0 + (e1 - e0) * fx; }
  double so(double fy) const { const double v = fy * STEPS; const int k = std::min(STEPS, std::max(0, (int)std::floor(v))); return s[k] + (s[k + 1] - s[k]) * (v - k); }
};

/** 글자 열쇠 → 53비트 수(farPickPack.ts keyNumber) */
static inline double keyNumber(const std::string& s) {
  uint32_t a = 0x811c9dc5u, b = 0x9e3779b9u;
  for (const char ch : s) { const uint32_t c = (uint8_t)ch; a = (a ^ c) * 0x01000193u; b = (b ^ c) * 0x5bd1e995u; b ^= b >> 15; }
  return (double)a * 0x200000 + (double)(b >> 11);
}

/** 바탕 한 장(tiles[0])과 그 안의 자세한 타일에서 고른 것을 out 끝에 붙임 */
static inline void select(const Ctx& c, const std::vector<Tile>& tiles, std::vector<double>& out) {
  const double NaN = std::numeric_limits<double>::quiet_NaN();
  const auto key2 = [](double gx, double gy) { return ((uint64_t)gx << 32) | (uint64_t)gy; };
  std::unordered_map<uint64_t, bool> have[2], coarse[3];   // have: z13 · z14
  for (size_t i = 1; i < tiles.size(); i++) if (tiles[i].z == 13 || tiles[i].z == 14) have[tiles[i].z - 13][key2(tiles[i].x, tiles[i].y)] = true;
  std::vector<Cell> cells;
  std::unordered_map<uint64_t, uint32_t> cellIdx[3];
  const auto cellAt = [&](int r, double gx, double gy) -> Cell& {
    const auto [it, fresh] = cellIdx[r].emplace(key2(gx, gy), (uint32_t)cells.size());
    if (fresh) {
      const Ring& g = c.ring[r];
      cells.push_back({ r, gx, gy, c.east(c.lonOf(gx / g.n, g.z)), c.south(c.latOf(gy / g.n, g.z)), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -std::numeric_limits<double>::infinity() });
    }
    return cells[it->second];
  };
  const auto add = [](Cell& k, double e, double s, double area, double n, double h, double top, double minH, double v, double vee, double vss, double ves) {
    const double de = e - k.ox, ds = s - k.oz;
    k.count += n; k.area += area; k.h += h * area; k.minH += minH * area;
    if (top > k.maxH) k.maxH = top;
    k.dE += de * area; k.dS += ds * area;
    k.dE2 += (de * de + vee) * area; k.dS2 += (ds * ds + vss) * area; k.dEdS += (de * ds + ves) * area;
    if (v > k.maxVis) k.maxVis = v;
  };
  const auto reachM = [&](double cut, double ringEnd) { return std::max(ringEnd, cut / std::tan(std::max(0.02, c.minVis) * RAD_)); };
  const double reach[3] = { 0, reachM(c.cut[0], c.ring[0].endM), reachM(c.cut[1], c.ring[1].endM) };
  const auto usesCell = [&](int r, double gx, double gy) -> bool {
    const auto [it, fresh] = coarse[r].emplace(key2(gx, gy), false);
    if (fresh) {
      const Ring& g = c.ring[r];
      const double X = (gx + 0.5) / g.n, Y = (gy + 0.5) / g.n, e = c.east(c.lonOf(X, g.z)), s = c.south(c.latOf(Y, g.z));
      const int up = g.z + 1 - 13;
      it->second = e * e + s * s > reach[r] * reach[r] || up < 0 || up > 1 || !have[up].count(key2(std::floor(X * 2), std::floor(Y * 2)));
    }
    return it->second;
  };
  const double g1 = std::ldexp(1.0, c.ring[1].z) * c.ring[1].n, g2 = std::ldexp(1.0, c.ring[2].z) * c.ring[2].n;

  std::vector<std::array<double, REC>> picks;
  std::vector<std::pair<double, uint32_t>> order;
  for (const Tile& t : tiles) {
    const Proj at(c, t);
    const double size = 1 / std::ldexp(1.0, (int)t.z);
    for (uint32_t i = 0; i < t.count; i++) {
      const double fx = t.at.fx[i], fy = t.at.fy[i], X = (t.x + fx) * size, Y = (t.y + fy) * size;
      const bool far = usesCell(2, std::floor(X * g2), std::floor(Y * g2));
      if (t.z > 12 && (far || (t.z == 14 && usesCell(1, std::floor(X * g1), std::floor(Y * g1))))) continue;
      const double e = at.e(fx), s = at.so(fy), d = std::sqrt(e * e + s * s);
      double g;
      if (d < c.innerM || d > c.outerM || !c.ground(e, s, g)) continue;
      const double h = t.h[i], minH = t.minH.empty() ? 0 : t.minH[i], area = t.area[i], major = t.major[i], v = c.visible(e, s, d, g, h);
      const bool complex = t.flags[i] & 1;
      const double sc = c.score(v, d, h, area, major, complex);
      if (std::isfinite(sc)) {
        order.emplace_back(sc, (uint32_t)picks.size());
        picks.push_back({ c.lat0 - s / c.mLat, c.lon0 + e / c.mLon, h, minH, v, (double)t.half[i], major, std::cos((double)t.axis[i]), std::sin((double)t.axis[i]), NaN, area, NaN, complex ? 4096.0 : 0.0, 0 });
      } else if (v > 0) {
        const int r = d <= c.ring[0].endM ? 0 : far ? 2 : 1;
        const double m = std::ldexp(1.0, c.ring[r].z) * c.ring[r].n;
        add(cellAt(r, std::floor(X * m), std::floor(Y * m)), e, s, std::max(1.0, area), 1, h, h, minH, v, 0, 0, 0);
      }
    }
    if (!t.cellCount) continue;
    const double n = t.gridN, wE = at.e(1 / n) - at.e(0), wS = at.so(1 / n) - at.so(0);
    const int r = t.z == 12 ? 2 : 1;
    for (uint32_t k = 0; k < t.cellCount; k++) {
      const double ix = t.cell[k] % t.gridN, iy = t.cell[k] / t.gridN;
      if (!usesCell(r, t.x * n + ix, t.y * n + iy)) continue;
      if (r == 1 && usesCell(2, std::floor((t.x + (ix + 0.5) / n) * size * g2), std::floor((t.y + (iy + 0.5) / n) * size * g2))) continue;
      const double e = at.e((ix + t.cx[k]) / n), s = at.so((iy + t.cy[k]) / n), d = std::sqrt(e * e + s * s);
      double g;
      if (d < c.innerM || d > c.outerM || !c.ground(e, s, g)) continue;
      const double v = c.visible(e, s, d, g, t.cTop[k]);
      if (!(v > 0)) continue;
      const double se = t.sx[k] * wE, ss = t.sy[k] * wS;
      add(cellAt(r, t.x * n + ix, t.y * n + iy), e, s, t.cArea[k], t.cellBuildings[k], t.cH[k], t.cTop[k], 0, v, se * se, ss * ss, t.r[k] * se * ss);
    }
  }
  std::stable_sort(order.begin(), order.end(), [](const auto& a, const auto& b) { return a.first > b.first; });
  out.reserve(out.size() + (picks.size() + cells.size()) * REC);
  for (const auto& o : order) out.insert(out.end(), picks[o.second].begin(), picks[o.second].end());

  // 묶음 칸 → 뭉치(finalizeClusterCells)
  for (int r = 0; r < 3; r++) {
    const Ring& g = c.ring[r];
    std::vector<const Cell*> list;
    for (const Cell& k : cells) if (k.ring == r && k.area > 0 && !(k.area < g.minArea && k.count < g.minCount)) list.push_back(&k);
    std::stable_sort(list.begin(), list.end(), [](const Cell* a, const Cell* b) { return a->area > b->area; });
    if ((double)list.size() > g.cap) list.resize((size_t)g.cap);
    for (const Cell* k : list) {
      const double de = k->dE / k->area, ds = k->dS / k->area, mean = k->h / k->area;
      const double half = std::min(g.cellM * 0.48, std::sqrt(k->area) * 0.56);
      double ae = 1, as = 0, major = half;
      if (k->count >= 2) {
        const double cxx = std::max(0.0, k->dE2 / k->area - de * de), cyy = std::max(0.0, k->dS2 / k->area - ds * ds), cxy = k->dEdS / k->area - de * ds;
        const double tr = cxx + cyy, diff = cxx - cyy, disc = std::sqrt(diff * diff + 4 * cxy * cxy), l1 = 0.5 * (tr + disc), l2 = std::max(0.0, 0.5 * (tr - disc));
        if (l1 / std::max(l2, 1e-4) > 1.4) {
          const double th = 0.5 * std::atan2(2 * cxy, diff);
          ae = std::cos(th); as = std::sin(th);
          major = std::max(half, std::min(g.cellM * 0.72, std::sqrt(l1) * 1.65));
        }
      }
      const std::string key = std::to_string(r) + ":" + std::to_string((int64_t)k->gx) + ":" + std::to_string((int64_t)k->gy);
      const double rec[REC] = {
        c.lat0 - (k->oz + ds) / c.mLat, c.lon0 + (k->ox + de) / c.mLon, std::min(std::min(0.85 * mean + 0.15 * k->maxH, mean * 1.45), k->maxH), std::max(0.0, k->minH / k->area),
        k->maxVis, half, major, ae, as, std::max(0.12, std::min(1.0, k->area / (g.cellM * g.cellM))), k->area, NaN, (double)(1 | (r << 5)), keyNumber(key),
      };
      out.insert(out.end(), rec, rec + REC);
    }
  }
}

/** 입력 머리 1~19번 칸과 이어지는 지평선 · 땅 높이(far_landmark_bake.h 도 같은 꼴). cum 은 c 보다 오래 살아 있어야 함 */
static inline bool readView(const double* h, const uint8_t* in, size_t len, size_t& o, Ctx& c, std::vector<float>& cum) {
  const auto whole = [&](int i, double hi) { return h[i] >= 0 && h[i] <= hi && h[i] == std::floor(h[i]); };
  if (!whole(7, 7200) || !whole(9, 4000) || h[7] < 1 || h[9] < 1 || !whole(12, 8192) || !whole(16, 8192)) return false;
  if (!(h[8] > 0) || !(h[10] > 0) || !(h[11] > 0) || !(h[13] > 0) || !(h[17] > 0)) return false;
  c.lat0 = h[1]; c.lon0 = h[2]; c.innerM = h[3]; c.outerM = h[4]; c.minVis = h[5]; c.eyeM = h[6];
  c.nAz = (int)h[7]; c.azStep = h[8]; c.nDist = (int)h[9]; c.distStep = h[10]; c.effR = h[11];
  if (!(std::abs(c.lat0) < 89) || !(std::abs(c.lon0) <= 360) || !(c.outerM <= 1e5) || !(c.azStep * c.nAz <= 361)) return false;
  c.fine = { nullptr, (int)h[12], h[13], h[14], h[15] };
  c.far = { nullptr, (int)h[16], h[17], h[18], h[19] };
  c.mLon = 111320.0 * std::cos((c.lat0 * PI_) / 180);
  const auto take = [&](size_t n) -> const uint8_t* { if (n > len - o) return nullptr; const uint8_t* p = in + o; o += n; return p; };
  const uint8_t* cumIn = take((size_t)c.nAz * c.nDist * 4);
  if (!cumIn) return false;
  cum.resize((size_t)c.nAz * c.nDist);
  std::memcpy(cum.data(), cumIn, cum.size() * 4);
  c.cum = cum.data();
  for (Ctx::Dem* d : { &c.fine, &c.far }) if (d->n && !(d->rgba = take((size_t)d->n * d->n * 4))) return false;
  return true;
}

}  // namespace farsel

static inline std::vector<uint8_t> selectFarBuildings(const uint8_t* in, size_t len) {
  using namespace farsel;
  constexpr size_t HEAD = 48;
  if (!in || len < HEAD * 8) return {};
  double h[HEAD];
  std::memcpy(h, in, sizeof h);
  for (const double v : h) if (std::isnan(v)) return {};
  const auto whole = [&](int i, double hi) { return h[i] >= 0 && h[i] <= hi && h[i] == std::floor(h[i]); };
  if (h[0] != 1 || !whole(20, 4096)) return {};
  Ctx c;
  c.maxH = h[21]; c.volH = h[22]; c.landmark = h[23]; c.cut[0] = h[24]; c.cut[1] = h[25];
  for (int r = 0; r < 3; r++) {
    const double* q = h + 26 + r * 5;
    if (!whole(41 + r * 2, 22) || !whole(42 + r * 2, 4096) || h[42 + r * 2] < 1 || !(q[4] >= 0)) return {};
    c.ring[r] = { q[0], q[1], q[2], q[3], std::min(q[4], 4e6), (int)h[41 + r * 2], (int)h[42 + r * 2] };
  }
  size_t o = HEAD * 8;
  std::vector<float> cum;
  if (!readView(h, in, len, o, c, cum)) return {};
  const auto take = [&](size_t n) -> const uint8_t* { if (n > len - o) return nullptr; const uint8_t* p = in + o; o += n; return p; };

  const uint32_t nFam = (uint32_t)h[20];
  std::vector<uint32_t> head = { 0x314c5346u, nFam };   // 'FSL1'
  std::vector<std::vector<double>> recs(nFam);
  std::vector<std::vector<float>> lamps(nFam);
  for (uint32_t f = 0; f < nFam; f++) {
    const uint8_t* p = take(4);
    if (!p) return {};
    const uint32_t nT = u32At(p);
    if (nT > 64) return {};
    std::vector<std::vector<uint8_t>> raw;
    std::vector<Tile> tiles;
    raw.reserve(nT); tiles.reserve(nT);   // 타일이 raw 안을 가리키므로 자리를 옮기지 않게
    bool base = false;
    uint32_t bad = 0;
    for (uint32_t k = 0; k < nT; k++) {
      if (!(p = take(4))) return {};
      const uint32_t n = u32At(p);
      if (!(p = take(((size_t)n + 3) & ~(size_t)3))) return {};
      raw.push_back(gunzipOrCopy(p, n, (size_t)64 << 20));
      Tile t;
      const bool ok = decodeTile(raw.back(), c.maxH, t) && (k == 0) == (t.z == 12);
      if (k == 0) base = ok;
      if (ok) tiles.push_back(std::move(t)); else bad++;
    }
    if (base) {
      select(c, tiles, recs[f]);
      const Tile& t = tiles[0];
      for (size_t i = 0; i < t.lamps.fx.size(); i++) { lamps[f].push_back((float)c.latOf(t.y + (double)t.lamps.fy[i], t.z)); lamps[f].push_back((float)c.lonOf(t.x + (double)t.lamps.fx[i], t.z)); }
    }
    head.insert(head.end(), { base ? 1u : 0u, bad, (uint32_t)(recs[f].size() / REC), (uint32_t)lamps[f].size() });
  }
  size_t total = head.size() * 4;
  for (uint32_t f = 0; f < nFam; f++) total += recs[f].size() * 8 + lamps[f].size() * 4;
  std::vector<uint8_t> out(total);
  size_t at = 0;
  const auto put = [&](const void* src, size_t n) { if (n) std::memcpy(out.data() + at, src, n); at += n; };
  put(head.data(), head.size() * 4);
  for (uint32_t f = 0; f < nFam; f++) { put(recs[f].data(), recs[f].size() * 8); put(lamps[f].data(), lamps[f].size() * 4); }
  return out;
}

}  // namespace bake
