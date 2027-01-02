#pragma once
/**
 * far_synth_bake.h — 건물 타일이 없는 먼 도시를 같은 도시의 실제 분포로 채움. src/utils/buildings/farCitySynth.ts `syntheticSteps` 와 1:1(뜻 · 상수 설명은 그쪽).
 * 한쪽을 고치면 다른 쪽도 고치고 `node tools/precompute/verify-far-lights.js` 를 돌립니다.
 *
 * 입력(farLightsNative.ts packSynth — far_lights_bake.h 입력의 끝에 붙음):
 *   f64 24칸 [타일 수, 안쪽 · 바깥 거리 m, 한도, 눈 해발, 지을 수 있는 가장 높은 해발, 굴절 계수, 지구 반지름, 가까운 땅 [크기, 타일 폭 m, 자리 u, v], 먼 땅 [같음],
 *     불빛 격자 크기, 반폭 km, 도시 구조 크기, 반폭 km, 구조 몫 한도, 0, 0, 0], 타일마다 f64 6칸 [지도 줌, x, y, 열쇠 앞글자 번호(음수 = 열쇠 없음), 건물 수, 분포를 배울지]
 *   땅 RGBA 가까운 · 먼, 불빛 f32, 구조 몫 u8(4 로 맞춤). 타일의 건물은 앞의 건물 표에 타일 차례로 이어져 있음
 */
#include <array>
#include <set>
#include <tuple>
#include <unordered_set>
#include "far_select_bake.h"

namespace bake {
namespace synth {

static constexpr int REC = 14, NB = 7;
static constexpr double PI_ = farsel::PI_, RAD_ = farsel::RAD_, CELL_M = 140, LEARN_M = 7000, LEARN_MAX_M = 14000, TALL_M = 30, MAX_H = 120;
static constexpr double BINS[NB] = {0.03, 0.1, 0.22, 0.4, 0.7, 1.2, 2}, PROB[NB] = {0.12, 0.55, 0.95, 0.95, 0.95, 0.95, 0.95};
static constexpr size_t MIN_CELLS = 60, MIN_BLOCKS = 12;
using Rec = std::array<double, REC>;

static inline double hash01(double a, double b, double c) { const double x = std::sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453; return x - std::floor(x); }
static inline int binOf(double l) { int b = -1; for (int i = 0; i < NB; i++) if (l >= BINS[i]) b = i; return b; }

struct TileRow { int z, prefix; double x, y; size_t from, count; bool learn; };

struct Field {
  const uint8_t *patch = nullptr, *share = nullptr;   // f32 · u8
  int n = 0, m = 0;
  double halfM = 0, shareHalfKm = 0, shareMax = 3;
  double f(int x, int y) const { float v; std::memcpy(&v, patch + ((size_t)y * n + x) * 4, 4); return v; }
  double at(double e, double s) const {
    const double u = (e + halfM) / (2 * halfM), v = (-s + halfM) / (2 * halfM);
    if (u <= 0 || u >= 1 || v <= 0 || v >= 1) return 0;
    const double fx = u * n - 0.5, fy = v * n - 0.5;
    const int x0 = std::max(0, std::min(n - 1, (int)std::floor(fx))), y0 = std::max(0, std::min(n - 1, (int)std::floor(fy))), x1 = std::min(n - 1, x0 + 1), y1 = std::min(n - 1, y0 + 1);
    const double tx = std::max(0.0, std::min(1.0, fx - x0)), ty = std::max(0.0, std::min(1.0, fy - y0));
    const double a = f(x0, y0) * (1 - tx) + f(x1, y0) * tx, b = f(x0, y1) * (1 - tx) + f(x1, y1) * tx;
    return (a * (1 - ty) + b * ty) * shareAt(e, s);
  }
  double shareAt(double e, double s) const {
    if (!share) return 1;
    const double i = std::floor((e / (2000 * shareHalfKm) + 0.5) * m), j = std::floor((-s / (2000 * shareHalfKm) + 0.5) * m);
    return i < 0 || j < 0 || i >= m || j >= m ? 1 : (share[(size_t)j * m + (size_t)i] / 255.0) * shareMax;
  }
};

/** 받은 타일이 덮는 곳인가 */
struct Cover {
  std::set<std::tuple<int, double, double>> keys;
  std::vector<std::pair<int, int>> prefixes;   // 앞글자 번호 · 줌
  bool has(double lat, double lon) const {
    for (const auto& [p, z] : prefixes) {
      const double n = std::ldexp(1.0, z), r = (std::max(-85.0511, std::min(85.0511, lat)) * PI_) / 180;
      const double x = std::max(0.0, std::min(n - 1, std::floor(((lon + 180) / 360) * n)));
      const double y = std::max(0.0, std::min(n - 1, std::floor(((1 - std::log(std::tan(r) + 1 / std::cos(r)) / PI_) / 2) * n)));
      if (keys.count({p, x, y})) return true;
    }
    return false;
  }
};

struct In { farsel::Ctx c; Field light; std::vector<TileRow> tiles; double innerM, outerM, maxBlocks, maxElevM; std::vector<float> cum; };

static inline bool read(const uint8_t* in, size_t len, double lat0, double lon0, size_t nRec, In& s) {
  constexpr size_t HEAD = 24;
  double h[HEAD];
  if (len < sizeof h) return false;
  std::memcpy(h, in, sizeof h);
  for (const double v : h) if (!std::isfinite(v)) return false;
  const auto whole = [&](int i, double hi) { return h[i] >= 0 && h[i] <= hi && h[i] == std::floor(h[i]); };
  if (!whole(0, 65536) || !whole(8, 8192) || !whole(12, 8192) || !whole(16, 4096) || !whole(18, 4096) || h[16] < 1 || !(h[17] > 0) || (h[18] > 0 && !(h[19] > 0))) return false;
  if (!(h[1] >= 500) || !(h[2] >= h[1] && h[2] <= 60000) || !(h[3] >= 0 && h[3] <= 1e6) || !(h[6] >= 0 && h[6] < 0.9) || !(h[7] > 1e6) || !(h[9] > 0) || !(h[13] > 0) || !(std::fabs(lat0) < 84)) return false;
  size_t o = sizeof h;
  const auto take = [&](size_t n) -> const uint8_t* { if (n > len - o) return nullptr; const uint8_t* p = in + o; o += std::min(len - o, (n + 3) & ~(size_t)3); return p; };
  const uint8_t* rows = take((size_t)h[0] * 48);
  if (!rows) return false;
  size_t from = 0;
  for (size_t i = 0; i < (size_t)h[0]; i++) {
    double t[6];
    std::memcpy(t, rows + i * 48, 48);
    if (!(t[0] >= 0 && t[0] <= 22) || !(std::fabs(t[3]) <= 65536) || !(t[4] >= 0 && t[4] <= (double)(nRec - from))) return false;
    s.tiles.push_back({(int)t[0], (int)t[3], t[1], t[2], from, (size_t)t[4], t[5] != 0});
    from += (size_t)t[4];
  }
  s.innerM = h[1]; s.outerM = h[2]; s.maxBlocks = h[3]; s.maxElevM = h[5];
  farsel::Ctx& c = s.c;
  c.lat0 = lat0; c.lon0 = lon0; c.eyeM = h[4]; c.effR = h[7]; c.mLon = 111320.0 * std::cos((lat0 * PI_) / 180);
  c.fine = {nullptr, (int)h[8], h[9], h[10], h[11]};
  c.far = {nullptr, (int)h[12], h[13], h[14], h[15]};
  for (farsel::Ctx::Dem* d : {&c.fine, &c.far}) if (d->n && !(d->rgba = take((size_t)d->n * d->n * 4))) return false;
  s.light.n = (int)h[16]; s.light.halfM = h[17] * 1000; s.light.m = (int)h[18]; s.light.shareHalfKm = h[19]; s.light.shareMax = h[20];
  if (!(s.light.patch = take((size_t)s.light.n * s.light.n * 4))) return false;
  if (s.light.m && !(s.light.share = take((size_t)s.light.m * s.light.m))) return false;
  c.nAz = 360; c.azStep = 1; c.distStep = 250; c.nDist = (int)std::ceil(s.outerM / c.distStep);
  s.cum.resize((size_t)c.nAz * c.nDist);
  buildHorizonProfileCpp(c.fine.rgba, c.fine.n, c.fine.span, c.fine.u, c.fine.v, c.far.rgba, c.far.n, c.far.span, c.far.u, c.far.v, c.eyeM, c.nAz, c.azStep, c.nDist, c.distStep, s.outerM, h[6], s.cum.data());
  c.cum = s.cum.data();
  return true;
}

/** rec(건물 표) 끝에 채운 것을 붙임 */
static inline void fill(const In& in, std::vector<double>& rec) {
  const farsel::Ctx& c = in.c;
  const double NaN = std::nan("");
  Cover cov;
  std::set<int> seenP;
  for (const TileRow& t : in.tiles) if (t.learn && t.prefix >= 0) { cov.keys.insert({t.prefix, t.x, t.y}); if (seenP.insert(t.prefix).second) cov.prefixes.push_back({t.prefix, t.z}); }
  const auto land = [&](double e, double s, double& g) {
    constexpr double D = 150;
    double gE, gW, gS, gN;
    if (!c.ground(e, s, g) || !std::isfinite(g) || g < 0.6 || g > in.maxElevM) return false;
    if (!c.ground(e + D, s, gE) || !c.ground(e - D, s, gW) || !c.ground(e, s + D, gS) || !c.ground(e, s - D, gN)) return false;
    return deck::hyp((gE - gW) / (2 * D), (gS - gN) / (2 * D)) <= 0.11 && g - 0.25 * (gE + gW + gS + gN) <= 6;
  };

  // 밝기마다 실제 분포 배우기
  std::vector<Rec> shapes[NB], tall[NB];
  std::unordered_set<int64_t> lowCells[NB];
  std::unordered_set<double> seen;
  double cells[NB] = {0};
  for (const TileRow& t : in.tiles) {
    if (!t.learn || t.prefix < 0) continue;
    for (size_t i = t.from; i < t.from + t.count; i++) {
      const double* r = &rec[i * REC];
      const double lat = r[0], lon = r[1], h = r[2], e = (lon - c.lon0) * c.mLon, s = (c.lat0 - lat) * 111320, d2 = e * e + s * s;
      const int flags = (int)r[12];
      if (!(d2 >= LEARN_M * LEARN_M && d2 <= LEARN_MAX_M * LEARN_MAX_M) || r[3] > 1.0 || (flags & 4096) || !(h > 0) || h > MAX_H) continue;
      if (!seen.insert(flags & 1 ? r[13] : -(deck::roundJs((lat + 90) * 1e5) * 67108864 + deck::roundJs((lon + 180) * 1e5)) - 1).second) continue;
      const int b = binOf(in.light.at(e, s));
      if (b < 0) continue;
      Rec q;
      std::copy(r, r + REC, q.begin());
      if (h >= TALL_M) { tall[b].push_back(q); continue; }
      shapes[b].push_back(q);
      lowCells[b].insert((int64_t)std::floor(e / CELL_M) * 65536 + (int64_t)std::floor(s / CELL_M));
    }
  }
  const double mLonWide = 111320 * std::max(0.05, std::cos(c.lat0 * RAD_));
  double g;
  for (double s = -LEARN_MAX_M; s <= LEARN_MAX_M; s += CELL_M * 2) for (double e = -LEARN_MAX_M; e <= LEARN_MAX_M; e += CELL_M * 2) {
    const double d2 = e * e + s * s;
    if (d2 < LEARN_M * LEARN_M || d2 > LEARN_MAX_M * LEARN_MAX_M || !cov.has(c.lat0 - s / 111320, c.lon0 + e / mLonWide)) continue;
    const int b = binOf(in.light.at(e, s));
    if (b >= 0 && land(e, s, g)) cells[b] += 4;
  }
  double prob[NB], tallProb[NB];
  for (int b = 0; b < NB; b++) {
    const bool known = cells[b] >= MIN_CELLS && shapes[b].size() >= MIN_BLOCKS;
    prob[b] = known ? std::min(0.95, (double)lowCells[b].size() / cells[b]) : PROB[b];
    tallProb[b] = known ? std::min(0.6, (double)tall[b].size() / cells[b]) : 0;
  }
  for (int b = 0; b < NB; b++) {   // 없던 밝기는 옆 구간에서 빌리고, 그것도 없으면 기본 모양
    if (shapes[b].size() >= MIN_BLOCKS) continue;
    const int near = b > 0 && shapes[b - 1].size() >= MIN_BLOCKS ? b - 1 : b + 1 < NB && shapes[b + 1].size() >= MIN_BLOCKS ? b + 1 : -1;
    if (near >= 0) { shapes[b] = std::vector<Rec>(shapes[near]); continue; }
    shapes[b].clear();
    for (int i = 0; i < 16; i++) {
      const double h = hash01(i, b, 3.7), t = (double)b / (NB - 1), half = 20 + 26 * t, major = half * (1 + 0.5 * h), cover = 0.25 + 0.4 * t;
      shapes[b].push_back({0, 0, 7 + 5 * h + 22 * t * t * (0.4 + h), 0, 0, half, major, std::cos(h * PI_), std::sin(h * PI_), cover, 4 * half * major * cover, NaN, 1, 0});
    }
  }

  struct Out { Rec r; double keep; };
  std::vector<Out> out;
  static constexpr double BANDS[3][2] = {{16000, 1}, {22000, 1.4}, {30000, 2}};
  double fromM = in.innerM;
  for (const auto& band : BANDS) {
    const double toM = std::min(band[0], in.outerM), scale = band[1];
    if (toM <= fromM) continue;
    const double cellM = CELL_M * scale, stepLat = cellM / 111320, stepLon = cellM / (111320 * std::max(0.05, std::cos(deck::roundJs(c.lat0) * RAD_)));
    const double iy0 = std::floor((c.lat0 - toM / 111320) / stepLat), iy1 = std::ceil((c.lat0 + toM / 111320) / stepLat), dLon = toM / mLonWide;
    const double ix0 = std::floor((c.lon0 - dLon) / stepLon), ix1 = std::ceil((c.lon0 + dLon) / stepLon);
    for (double iy = iy0; iy <= iy1; iy++) for (double ix = ix0; ix <= ix1; ix++) {
      const double hx = std::fmod(std::fmod(ix, 4099) + 4099, 4099), hy = std::fmod(std::fmod(iy, 4093) + 4093, 4093);
      const double lat = deck::roundJs((iy + 0.25 + 0.5 * hash01(hx, hy, 11.3)) * stepLat * 1e7) / 1e7, lon = deck::roundJs((ix + 0.25 + 0.5 * hash01(hx, hy, 29.7)) * stepLon * 1e7) / 1e7;
      const double e = (lon - c.lon0) * c.mLon, s = -(lat - c.lat0) * 111320, d = deck::hyp(e, s);
      if (d < fromM || d >= toM || (d <= LEARN_MAX_M && cov.has(lat, lon))) continue;
      const double light = in.light.at(e, s);
      const int b = binOf(light);
      if (b < 0) continue;
      const bool isTall = !tall[b].empty() && hash01(hx, hy, 131.7) < 1 - std::pow(1 - tallProb[b], scale * scale);
      if (!isTall && hash01(hx, hy, 53.1) >= 1 - std::pow(1 - prob[b], scale * scale)) continue;
      if (!land(e, s, g)) continue;
      const std::vector<Rec>& from = isTall ? tall[b] : shapes[b];
      const Rec& p = from[(size_t)std::floor(hash01(hx, hy, 79.9) * (double)from.size())];
      const double h = std::min(p[2], MAX_H), vis = c.visible(e, s, d, g, h), wide = isTall ? 1 : scale;
      if (vis < 0.02) continue;
      const int flags = (int)p[12];
      const auto orElse = [](double v, double o) { return std::isnan(v) ? o : v; };
      out.push_back({{lat, lon, h, 0, vis, std::min(68.0, orElse(p[5], 20) * wide), std::min(90.0, orElse(p[6], 24) * wide), p[7], p[8], flags & 1 ? orElse(p[9], 0.5) : 0.5, p[10], p[11], (double)(1 | 4 | (flags & 24)), 0},
                     hash01(hx, hy, 107.3) / (0.25 + std::min(2.0, light))});
    }
    fromM = toM;
  }
  if ((double)out.size() > in.maxBlocks) {
    std::stable_sort(out.begin(), out.end(), [](const Out& a, const Out& b) { return a.keep < b.keep; });
    out.resize((size_t)in.maxBlocks);
  }
  for (const Out& o : out) rec.insert(rec.end(), o.r.begin(), o.r.end());
}

}  // namespace synth
}  // namespace bake
