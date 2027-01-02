#pragma once
/**
 * far_lights_bake.h — 원거리 건물 야간 불빛·실루엣·가로등(FRL3) 및 원거리/틈메우기 도시 불빛 점(CLP1)
 * 백그라운드 C++ 빌더. JS 메인 스레드 정지를 없애기 위해 정렬·좌표 변환·해시·패킹을 통째로 워커에서 수행합니다.
 */
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <unordered_map>
#include <vector>
#include "deck_ribbon_bake.h"
#include "far_synth_bake.h"
#include "parallel.h"

namespace bake {

static constexpr double FL_PI = 3.14159265358979323846;
static constexpr uint32_t FAR_LIGHT_MAGIC = 0x334c5246U; // 'FRL3'
static constexpr uint32_t CITY_LIGHT_MAGIC = 0x31504c43U; // 'CLP1'

static inline double flHash01(double a, double b, double c) {
  double x = std::sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
  return x - std::floor(x);
}

static inline double flLightAt(const uint8_t* data, int w, int h, double lat, double lon) {
  double fx = ((lon + 180.0) / 360.0) * (double)w - 0.5;
  double fy = ((90.0 - lat) / 180.0) * (double)h - 0.5;
  int x0 = (int)std::floor(fx);
  int y0 = (int)std::floor(fy);
  if (y0 < 0) y0 = 0;
  if (y0 > h - 2) y0 = h - 2;
  double u = fx - (double)x0;
  double v = fy - (double)y0;
  if (v < 0.0) v = 0.0;
  if (v > 1.0) v = 1.0;
  auto g = [&](int x, int y) -> double {
    int xm = x % w;
    if (xm < 0) xm += w;
    double q = (double)data[(size_t)y * (size_t)w + (size_t)xm] / 255.0;
    return q * q;
  };
  return (g(x0, y0) * (1.0 - u) + g(x0 + 1, y0) * u) * (1.0 - v) +
         (g(x0, y0 + 1) * (1.0 - u) + g(x0 + 1, y0 + 1) * u) * v;
}

/**
 * 먼 건물을 채운 수로 다음 단계에 넘깁니다 — JS 와 1:1: farStage.ts stageFarPicks(뜻 · 상수 설명은 그쪽).
 * singles · clusters 에서 묶인 것을 빼고, 새 뭉치를 rec 끝에 붙여 그 번호를 돌려줍니다.
 */
static inline std::vector<uint32_t> stageFar(std::vector<double>& rec, std::vector<uint32_t>& singles, std::vector<uint32_t>& clusters,
                                             double lat0, double lon0, double maxSingles, double maxCells, double maxTall, double near, double nearM) {
  constexpr int REC = 14;
  constexpr double BLEND = 0.15, CELL_RAD = 0.0114, CELL_MIN_M = 40, CELL_MAX_M = 320;
  if (!(maxSingles >= 1) || !(maxCells >= 1) || !(maxTall >= 0) || (double)singles.size() <= maxSingles) return {};
  const double mLat = 111320.0, mLon = 111320.0 * std::cos((lat0 * FL_PI) / 180);
  const double stepLon0 = 111320.0 * std::max(0.05, std::cos(deck::roundJs(lat0) * (FL_PI / 180)));
  double tallM = 30;
  for (;; tallM *= 1.25) {
    size_t n = 0;
    for (uint32_t i : singles) if (rec[(size_t)i * REC + 2] >= tallM) n++;
    if ((double)n <= maxTall || !std::isfinite(tallM)) break;
  }
  const auto stays = [&](const double* b) { return ((int)b[12] & 2) || b[2] >= tallM; };
  const auto distOf = [&](const double* b, double& e, double& s) { e = (b[1] - lon0) * mLon; s = -(b[0] - lat0) * mLat; return std::sqrt(e * e + s * s); };
  std::vector<double> dist;
  double e, s;
  for (uint32_t i : singles) {
    const double* b = &rec[(size_t)i * REC];
    if (stays(b)) continue;
    const double d = distOf(b, e, s);
    if (!(d < 1e6)) return {};   // 깨진 좌표
    dist.push_back(d);
  }
  const auto within = [&](double m) { return (double)std::count_if(dist.begin(), dist.end(), [m](double d) { return d < m; }); };
  const double full = within(nearM), skip = near > 0 ? std::max(0.0, std::min(full, near - std::floor(within(2000) / 3))) : full;
  if (!(skip + maxSingles < (double)dist.size())) return {};
  const size_t cut = (size_t)(skip + maxSingles);
  std::nth_element(dist.begin(), dist.begin() + (ptrdiff_t)cut, dist.end());
  const double edgeM = dist[cut], from = edgeM * (1 - BLEND), span = edgeM * 2 * BLEND;

  struct Cell { double ce, cs, size, area = 0, h = 0, top = 0, minH = 0, e = 0, s = 0, ee = 0, ss = 0, es = 0; };
  std::vector<uint32_t> keep, keepCells;
  std::vector<Cell> cells;
  std::unordered_map<double, size_t> at;
  for (double rad = CELL_RAD;; rad *= 1.15) {
    keep.clear(); keepCells.clear(); cells.clear(); at.clear();
    for (int pass = 0; pass < 2; pass++) for (uint32_t i : pass ? clusters : singles) {
      const double* b = &rec[(size_t)i * REC];
      std::vector<uint32_t>& out = pass ? keepCells : keep;
      const double d = distOf(b, e, s);
      if (!(d >= from * 0.9 && d < 1e6) || (!pass && stays(b))) { out.push_back(i); continue; }
      int level = 0;
      double size = CELL_MIN_M;
      while (size < rad * d && size < CELL_MAX_M) { size *= 1.4142135623730951; level++; }
      const double stepLat = size / mLat, stepLon = size / stepLon0, iy = std::floor(b[0] / stepLat), ix = std::floor(b[1] / stepLon);
      const double ce = ((ix + 0.5) * stepLon - lon0) * mLon, cs = -((iy + 0.5) * stepLat - lat0) * mLat;
      const double share = (std::sqrt(ce * ce + cs * cs) - from) / span;
      if (share < 1 && flHash01(std::fmod(std::fmod(ix, 4099) + 4099, 4099), std::fmod(std::fmod(iy, 4093) + 4093, 4093), 17.9 + level) >= share) { out.push_back(i); continue; }
      const auto [it, fresh] = at.emplace((level * 4194304.0 + iy + 2097152) * 4194304 + ix + 2097152, cells.size());
      if (fresh) { Cell c; c.ce = ce; c.cs = cs; c.size = size; cells.push_back(c); }
      Cell& a = cells[it->second];
      const double area = std::max(1.0, b[10]), de = e - a.ce, ds = s - a.cs, half = std::isnan(b[5]) ? 0 : b[5], major = std::isnan(b[6]) ? half : b[6];
      const double ae = b[7], as = b[8], u = (major * major) / 3, v = (half * half) / 3;
      a.area += area; a.h += b[2] * area; a.top = std::max(a.top, b[2]); a.minH += b[3] * area;
      a.e += de * area; a.s += ds * area;
      a.ee += (de * de + u * ae * ae + v * as * as) * area; a.ss += (ds * ds + u * as * as + v * ae * ae) * area; a.es += (de * ds + (u - v) * ae * as) * area;
    }
    if (!((double)cells.size() > maxCells && rad * edgeM < CELL_MAX_M)) break;
  }

  std::vector<uint32_t> merged;
  for (const Cell& a : cells) {
    const double de = a.e / a.area, ds = a.s / a.area, mh = a.h / a.area, half = std::min(a.size * 0.48, std::sqrt(a.area) * 0.56);
    const double cxx = std::max(0.0, a.ee / a.area - de * de), cyy = std::max(0.0, a.ss / a.area - ds * ds), cxy = a.es / a.area - de * ds;
    const double tr = cxx + cyy, diff = cxx - cyy, disc = std::sqrt(diff * diff + 4 * cxy * cxy), l1 = 0.5 * (tr + disc), l2 = std::max(0.0, 0.5 * (tr - disc));
    double axisE = 1, axisS = 0, major = half;
    if (l1 / std::max(l2, 1e-4) > 1.4) {
      const double t = 0.5 * std::atan2(2 * cxy, diff);
      axisE = std::cos(t); axisS = std::sin(t); major = std::max(half, std::min(a.size * 0.72, std::sqrt(l1) * 1.65));
    }
    merged.push_back((uint32_t)(rec.size() / REC));
    rec.insert(rec.end(), { lat0 - (a.cs + ds) / mLat, lon0 + (a.ce + de) / mLon, std::min({ 0.85 * mh + 0.15 * a.top, mh * 1.45, a.top }), a.minH / a.area, 0.0,
      half, major, axisE, axisS, std::max(0.12, std::min(1.0, a.area / (a.size * a.size))), a.area, std::nan(""), 1.0, 0.0 });
  }
  singles.swap(keep);
  clusters.swap(keepCells);
  return merged;
}

/**
 * 입체로 세우는 건물(표시 PROMOTED)과 같은 건물을 낱채에서 뺍니다 — JS 와 1:1: farSame.ts dropSameBuildings(뜻은 그쪽).
 */
static inline void dropSameFar(const std::vector<double>& rec, std::vector<uint32_t>& singles, double lat0, double lon0) {
  constexpr int REC = 14;
  constexpr double SAME_M = 4;
  struct Body { double e, s, area, h; };
  const double mLat = 111320.0, mLon = 111320.0 * std::cos((lat0 * FL_PI) / 180);
  std::unordered_map<double, std::vector<Body>> at;
  const auto key = [](double ix, double iy) { return (iy + 2097152) * 4194304 + ix + 2097152; };
  for (uint32_t i : singles) {
    const double* b = &rec[(size_t)i * REC];
    if (!((int)b[12] & 2)) continue;
    const double e = (b[1] - lon0) * mLon, s = -(b[0] - lat0) * mLat;
    at[key(std::floor(e / SAME_M), std::floor(s / SAME_M))].push_back({ e, s, b[10], b[2] });
  }
  if (at.empty()) return;
  const auto same = [&](uint32_t i) {
    const double* b = &rec[(size_t)i * REC];
    if ((int)b[12] & 2) return false;
    const double e = (b[1] - lon0) * mLon, s = -(b[0] - lat0) * mLat, ix = std::floor(e / SAME_M), iy = std::floor(s / SAME_M);
    for (int dy = -1; dy <= 1; dy++) for (int dx = -1; dx <= 1; dx++) {
      const auto it = at.find(key(ix + dx, iy + dy));
      if (it == at.end()) continue;
      for (const Body& k : it->second)
        if ((e - k.e) * (e - k.e) + (s - k.s) * (s - k.s) <= SAME_M * SAME_M && b[10] >= k.area * 0.7 && b[10] <= k.area * 1.4 && std::abs(b[2] - k.h) <= k.h * 0.1 + 2) return true;
    }
    return false;
  };
  singles.erase(std::remove_if(singles.begin(), singles.end(), same), singles.end());
}

/**
 * 먼 건물 불빛 · 윤곽 · 도로 가로등 → FRL3(farBuildingsLoad.ts unpackFarLightBundle 이 읽음).
 * JS 와 1:1: farBuildingsLoad.ts buildFarBuildingLights · buildFarRoadLamps. 한쪽을 고치면 다른 쪽도 고치고 `far-lights` 비교(npm run verify)를 돌립니다.
 * 입력(farLightsNative.ts packFarLights · farPickPack.ts packPicks, 전부 f64 · 가로등만 f32):
 *   머리 18칸 [판, lat0, lon0, 가로등 안 · 밖 거리, 가로등 한도, 건물 수, 가로등 실수 수, 뭉치 링 수, 링마다 한도(최대 4)…, 13: 낱채 · 묶음 · 높은 건물 한도 · 가까운 입체 건물 수 · 그 가장 먼 거리]
 *   건물마다 14칸 [lat, lon, 높이, 바닥 높이, 보이는 각, 반폭, 장축 반경, 축 동, 축 남, 점유율, 면적, 지붕 높이, 표시, 뭉치 열쇠] — 없는 값은 NaN
 *   가로등 [lat, lon]…(실수 수는 짝수), 그 뒤에 더 있으면 타일이 없는 먼 도시를 채울 재료(far_synth_bake.h)
 */
static inline std::vector<uint8_t> buildFarLights(const uint8_t* in, size_t len) {
  constexpr int HEAD = 18, REC = 14;
  constexpr double FLOOR_M = 3.2, MAX_FLOORS = 28;
  enum { CLUSTER = 1, PROMOTED = 2, SYNTH = 4 };
  if (!in || len < HEAD * 8) return {};
  double h[HEAD];
  std::memcpy(h, in, sizeof h);
  const double nB = h[6], nL = h[7];
  if (h[0] != 4 || !(nB >= 0 && nB <= 4e6) || !(nL >= 0 && nL <= 4e7) || !(h[8] >= 0 && h[8] <= 4)) return {};
  size_t n = (size_t)nB;
  const size_t lampFloatsIn = (size_t)nL, rings = (size_t)h[8];
  const size_t tail = HEAD * 8 + n * REC * 8 + lampFloatsIn * 4;
  if (len < tail || (lampFloatsIn & 1)) return {};
  std::vector<double> rec(n * REC);
  if (n) std::memcpy(rec.data(), in + HEAD * 8, n * REC * 8);
  const uint8_t* lampIn = in + HEAD * 8 + n * REC * 8;
  if (len > tail) {
    synth::In city;
    for (size_t i = 0; i < n; i++) if (!(std::abs(rec[i * REC + 12]) < 1e6)) return {};
    if (!synth::read(in + tail, len - tail, h[1], h[2], n, city)) return {};
    synth::fill(city, rec);
    n = rec.size() / REC;
  }
  const double lat0 = h[1], lon0 = h[2], mLat = 111320.0, mLon = 111320.0 * std::cos((lat0 * FL_PI) / 180);
  const auto clampD = [](double v, double lo, double hi) { return std::max(lo, std::min(hi, v)); };
  const auto orElse = [](double v, double d) { return std::isnan(v) ? d : v; };

  // 차례: 낱채(보이는 각 큰 것부터) → 뭉치(링마다 넓은 것부터 한도까지, 같은 칸은 넓은 쪽 하나) → 지어낸 시가지
  std::vector<uint32_t> order, synth, clusters;
  std::unordered_map<double, size_t> at;
  for (uint32_t i = 0; i < n; i++) {
    const double* b = &rec[i * REC];
    if (!(std::abs(b[12]) < 1e6)) return {};
    const int flags = (int)b[12];
    if (flags & SYNTH) synth.push_back(i);
    else if (flags & CLUSTER) {
      const auto [it, fresh] = at.emplace(b[13], clusters.size());
      if (fresh) clusters.push_back(i);
      else if (b[10] > rec[(size_t)clusters[it->second] * REC + 10]) clusters[it->second] = i;
    } else order.push_back(i);
  }
  const auto byDesc = [&](int f) { return [&rec, f](uint32_t a, uint32_t b) { return rec[(size_t)a * REC + f] > rec[(size_t)b * REC + f]; }; };
  dropSameFar(rec, order, lat0, lon0);
  const std::vector<uint32_t> merged = stageFar(rec, order, clusters, lat0, lon0, h[13], h[14], h[15], h[16], h[17]);
  std::stable_sort(order.begin(), order.end(), byDesc(4));
  for (size_t r = 0; r < rings; r++) {
    std::vector<uint32_t> list;
    for (uint32_t i : clusters) if (((int)rec[(size_t)i * REC + 12] >> 5) == (int)r) list.push_back(i);
    std::stable_sort(list.begin(), list.end(), byDesc(10));
    if ((double)list.size() > h[9 + r]) list.resize((size_t)std::max(0.0, h[9 + r]));
    order.insert(order.end(), list.begin(), list.end());
  }
  order.insert(order.end(), merged.begin(), merged.end());
  order.insert(order.end(), synth.begin(), synth.end());

  std::vector<float> pos, seed, silPos, silSide;
  std::vector<uint32_t> silIdx;
  uint32_t count = 0, silCount = 0;
  for (uint32_t oi : order) {
    const double* b = &rec[(size_t)oi * REC];
    const int flags = (int)b[12], roof = (flags >> 3) & 3;   // 지붕 1 뾰족 · 2 둥근 · 3 비탈
    const bool isCluster = flags & CLUSTER, promoted = flags & PROMOTED;
    const double minH = b[3], cover = isCluster ? clampD(orElse(b[9], 0.5), 0.12, 1.0) : 1.0;
    const double eastM = (b[1] - lon0) * mLon, southM = -(b[0] - lat0) * mLat;
    const double usableH = std::max(FLOOR_M, b[2] - minH), dM = deck::hyp(eastM, southM);
    if (promoted && dM < 30500) continue;
    const double floors = std::max(1.0, std::min(isCluster ? 18.0 : MAX_FLOORS, deck::roundJs((usableH / FLOOR_M) * std::min(1.0, 4500 / std::max(dM, 1.0)))));
    if (!std::isfinite(floors) || !std::isfinite(eastM) || !std::isfinite(southM)) continue;
    const double stepY = usableH / floors;
    const double baseHalfW = isCluster
      ? clampD(orElse(b[5], clampD(8.0 + usableH * 0.16, 9.5, 34.0)), 5.0, 68.0)
      : clampD(orElse(b[5], clampD(8.0 + usableH * 0.16, 9.5, 22.0)), 6.0, 46.0);
    const double major = orElse(b[6], baseHalfW), axisE = b[7], axisS = b[8];

    double cols[4] = { 0, 0, 0, 0 };
    int numCols = 1;
    const auto two = [&](double k) { const double s = clampD(major * k, 7.5, 40.0); cols[0] = -s; cols[1] = s; numCols = 2; };
    const auto three = [&](double s) { cols[0] = -s; cols[1] = 0; cols[2] = s; numCols = 3; };
    if (isCluster) {
      if (major >= 42) three(std::min(54.0, major * 0.58));
      else if (major >= 22) two(0.54);
    } else if (major >= 65) {
      const double s = std::min(60.0, major * 0.64);
      cols[0] = -s; cols[1] = -s * 0.34; cols[2] = s * 0.34; cols[3] = s; numCols = 4;
    } else if (major >= 40 || (usableH >= 95 && major >= 24)) three(std::min(52.0, major * 0.62));
    else if (usableH >= 48 || major >= 22) two(0.56);
    const double ribHalfW = numCols == 1 ? baseHalfW : std::max(5.2, std::min(isCluster ? 28.0 : 18.0, (baseHalfW / numCols) * 1.18));
    const double rawRoofH = b[11] > 0.5 ? b[11] : roof ? std::max(3.0, std::min(usableH * 0.28, baseHalfW * 0.65)) : 0;
    const double roofH = std::min(usableH * 0.45, rawRoofH);

    const double q = FL_PI / 2, turn = std::fmod(std::fmod(std::atan2(axisS, axisE), q) + q, q) / q;
    const auto side = [&](double sign, double w) { return (float)(sign * (std::max(1.0, deck::roundJs(w * 10)) + 0.98 * std::min(0.9999, turn))); };
    const auto segment = [&](double cx, double cz, double y0, double y1, double w0, double w1) {
      if (y1 - y0 < 0.5) return;
      const uint32_t v = silCount++ * 4;
      for (const double y : { y0, y0, y1, y1 }) { silPos.push_back((float)cx); silPos.push_back((float)y); silPos.push_back((float)cz); }
      silSide.insert(silSide.end(), { side(-1, w0), side(1, w0), side(1, w1), side(-1, w1) });
      silIdx.insert(silIdx.end(), { v, v + 1, v + 2, v, v + 2, v + 3 });
    };

    for (int ci = 0; ci < numCols; ci++) {
      const double colE = eastM + axisE * cols[ci], colS = southM + axisS * cols[ci];
      const bool wing = numCols >= 3 && (ci == 0 || ci == numCols - 1);
      const double scale = wing && usableH >= 75 ? 0.80 : 1.0, topY = minH + usableH * scale, colH = std::max(FLOOR_M, topY - minH);
      const int colFloors = (int)(wing ? std::max(1.0, deck::roundJs(floors * scale)) : floors);
      const double w = wing ? ribHalfW * 0.88 : ribHalfW;
      int sub = 1;
      if (isCluster) {
        const double dw = w * std::sqrt(cover);
        sub = dM < 4500 ? (dw >= 16 ? 4 : dw >= 9.5 ? 3 : dw >= 5.0 ? 2 : 1) : dM < 9000 ? (dw >= 14 ? 3 : dw >= 7.0 ? 2 : 1) : (dw >= 12 ? 2 : 1);
      } else if (dM < 2800) sub = w >= 14 ? 4 : w >= 8.5 ? 3 : w >= 5.2 ? 2 : 1;
      else if (dM < 5500) sub = w >= 12 ? 3 : w >= 6.5 ? 2 : 1;
      const double jitter = isCluster ? std::min(12.0, w * 0.45) : 0.7;
      const double sure0 = std::floor(flHash01(colE + 3.1, colS + 7.7, 99 + ci) * colFloors);
      const double viewE = dM > 1 ? eastM / dM : 1, viewS = dM > 1 ? southM / dM : 0;
      const bool across = std::abs(axisE * viewE + axisS * viewS) > 0.72;
      const double spreadE = across ? -axisS : axisE, spreadS = across ? axisE : axisS;

      const uint32_t before = count;
      for (int si = 0; si < sub; si++) {
        const double off = (sub == 1 ? 0 : (-0.66 + (1.32 * si) / (sub - 1))) * w;
        const double e = colE + spreadE * off, s = colS + spreadS * off;
        const double sure = si == 0 ? sure0 : std::floor(flHash01(e + 5.3, s - 4.1, 71 + si) * colFloors);
        for (int f = 0; f < colFloors; f++) {
          const double h1 = flHash01(e, s, f + 1 + si * 37), h2 = flHash01(e + 17.3, s - 11.7, f + 5 + si * 53), h3 = flHash01(e - 9.1, s + 23.4, f + 13 + si * 79);
          const double jy = (flHash01(e + 31.7, s + 19.3, f + 29 + si * 61) - 0.5) * stepY * 0.7;
          const double y = std::max(minH + 0.5, std::min(topY, minH + (f + 0.5) * stepY + jy));
          if (y > topY) break;
          const double off01 = isCluster ? std::min(1.0, h3 * (0.45 + 0.55 / std::sqrt(cover)) + (1 - cover) * 0.30) : (f == sure && si < 2 ? h3 * 0.14 : h3);
          pos.push_back((float)(e + (h1 - 0.5) * jitter)); pos.push_back((float)y); pos.push_back((float)(s + (h2 - 0.5) * jitter));
          seed.push_back((float)off01); seed.push_back((float)h2);
          count++;
        }
      }
      if ((count == before && !isCluster) || promoted) continue;
      const bool stepped = !wing && roofH >= 2.5 && colH > (roof == 3 ? 22 : 18);
      const double eave = topY - roofH;
      if (roof && stepped) {
        const double ew = w * (roof == 1 ? 0.90 : roof == 2 ? 0.92 : 0.96);
        segment(colE, colS, minH, eave, w, ew);
        segment(colE, colS, eave, topY, ew, roof == 1 ? 0.12 : roof == 2 ? w * 0.28 : w * 0.48);
      } else if (roof) segment(colE, colS, minH, topY, w, roof == 1 ? 0.12 : roof == 2 ? w * 0.34 : w * 0.55);
      else if (colH >= 80 && !wing) {
        const double mid = minH + colH * 0.68;
        segment(colE, colS, minH, mid, w, w * 0.94);
        segment(colE, colS, mid, topY, w * 0.78, w * 0.68);
      } else segment(colE, colS, minH, topY, w, colH >= 40 ? w * 0.88 : w);
    }
  }
  if (count == 0) { silCount = 0; silPos.clear(); silSide.clear(); silIdx.clear(); }

  std::vector<float> lamps;
  for (size_t i = 0; i + 1 < lampFloatsIn && (double)lamps.size() < h[5] * 2; i += 2) {
    float ll[2];
    std::memcpy(ll, lampIn + i * 4, 8);
    const double e = ((double)ll[1] - lon0) * mLon, s = -((double)ll[0] - lat0) * mLat, d = deck::hyp(e, s);
    if (d < h[3] || d > h[4]) continue;
    lamps.push_back((float)e); lamps.push_back((float)s);
  }

  const uint32_t head[4] = { FAR_LIGHT_MAGIC, count, silCount, (uint32_t)lamps.size() };
  std::vector<uint8_t> out(16 + ((size_t)count * 5 + (size_t)silCount * 22 + lamps.size()) * 4);
  size_t o = 0;
  const auto put = [&](const void* src, size_t bytes) { if (bytes) std::memcpy(out.data() + o, src, bytes); o += bytes; };
  put(head, 16);
  put(pos.data(), pos.size() * 4); put(seed.data(), seed.size() * 4); put(silPos.data(), silPos.size() * 4);
  put(silSide.data(), silSide.size() * 4); put(silIdx.data(), silIdx.size() * 4); put(lamps.data(), lamps.size() * 4);
  return out;
}

/**
 * 원거리(24~330km) + 틈메우기(1.2~36km) 도시 불빛 점을 CLP1 바이너리 번들로 생성합니다.
 * occPts: float32[occPtCount * 2] = [eastM, southM] (실제 건물 불빛 위치 → 600m 칸 2개 이상이면 틈메우기 제외)
 * scalars: [lat0, lon0, minDistKm, maxDistKm, minL]
 */
static inline std::vector<uint8_t> buildCityLightPointsPacked(
    int mapW,
    int mapH,
    int maxPoints,
    int occPtCount,
    const double* scalars,
    const uint8_t* mapData,
    const float* occPts,
    const CancelToken& cancel) {
  if (mapW <= 0 || mapH <= 0 || !mapData) return {};
  const double lat0 = scalars[0];
  const double lon0 = scalars[1];
  const double minDistKm = scalars[2];
  const double maxDistKm = scalars[3];
  const double minL = scalars[4];
  const double CELL_DEG = 0.1;

  const double cosLat = std::max(0.05, std::cos(lat0 * FL_PI / 180.0));
  const double mPerDegLat = 111320.0;
  const double mPerDegLon = 111320.0 * std::cos(lat0 * FL_PI / 180.0);
  const double dLat = maxDistKm / 111.2;
  const double dLon = maxDistKm / (111.2 * cosLat);
  const int row0 = std::max(0, (int)std::floor(((90.0 - (lat0 + dLat)) / 180.0) * (double)mapH));
  const int row1 = std::min(mapH - 1, (int)std::ceil(((90.0 - (lat0 - dLat)) / 180.0) * (double)mapH));
  const int col0 = (int)std::floor(((lon0 - dLon + 180.0) / 360.0) * (double)mapW);
  const int col1 = (int)std::ceil(((lon0 + dLon + 180.0) / 360.0) * (double)mapW);

  struct Cell {
    double amp, size, lat, lon;
    int k, ix, iy;
  };
  std::vector<Cell> cells;
  for (int y = row0; y <= row1; y++) {
    if ((y & 31) == 0 && cancel.isCancelled()) return {};
    const double lat = 90.0 - (((double)y + 0.5) / (double)mapH) * 180.0;
    const double areaF = std::cos(lat * FL_PI / 180.0) / cosLat;
    for (int x = col0; x <= col1; x++) {
      int xm = x % mapW;
      if (xm < 0) xm += mapW;
      const double v = (double)mapData[(size_t)y * (size_t)mapW + (size_t)xm] / 255.0;
      const double L = v * v;
      if (L < minL) continue;
      const double lon = (((double)x + 0.5) / (double)mapW) * 360.0 - 180.0;
      const double eKm = ((lon - lon0) * mPerDegLon) * 0.001;
      const double sKm = (-(lat - lat0) * mPerDegLat) * 0.001;
      const double dKm = std::hypot(eKm, sKm);
      if (dKm < minDistKm || dKm > maxDistKm) continue;
      const double rel = L * areaF;
      const double amp = 0.45 + 0.95 * std::sqrt(rel);
      if (amp < 0.04) continue;
      const double size = std::min(8.0, 2.4 + 3.6 * std::sqrt(rel)) * std::pow(30.0 / dKm, 0.25);
      int k = (int)std::llround(3.0 + std::sqrt(L) * 32.0);
      if (k < 2) k = 2;
      if (k > 36) k = 36;
      cells.push_back({ amp, size, lat, lon, k, xm, y });
    }
  }
  if (cells.empty() || cancel.isCancelled()) return {};

  std::stable_sort(cells.begin(), cells.end(), [](const Cell& a, const Cell& b) {
    return (a.amp * (double)a.k) > (b.amp * (double)b.k);
  });

  std::vector<float> pos;
  std::vector<float> seed;
  std::vector<float> amps;
  std::vector<float> sizes;
  std::vector<float> mids;
  pos.reserve((size_t)(maxPoints + 9000) * 3);
  seed.reserve((size_t)(maxPoints + 9000) * 2);
  amps.reserve((size_t)(maxPoints + 9000));
  sizes.reserve((size_t)(maxPoints + 9000));
  mids.reserve((size_t)(maxPoints + 9000));

  int count = 0;
  for (const auto& c : cells) {
    if (count >= maxPoints) break;
    const double ampEach = c.amp / std::pow((double)c.k, 0.15);
    for (int i = 0; i < c.k && count < maxPoints; i++) {
      const double h1 = flHash01((double)c.ix, (double)c.iy, (double)(i + 1));
      const double h2 = flHash01((double)c.ix + 3.1, (double)c.iy - 7.7, (double)(i + 5));
      const double h3 = flHash01((double)c.ix - 9.3, (double)c.iy + 2.9, (double)(i + 13));
      const double h4 = flHash01((double)c.ix + 5.5, (double)c.iy + 8.1, (double)(i + 29));
      const double jx = (h1 - 0.5) * (0.35 + 0.65 * h3 * h3);
      const double jy = (h2 - 0.5) * (0.35 + 0.65 * h3 * h3);
      const double lat = c.lat + jy * CELL_DEG;
      const double lon = c.lon + jx * CELL_DEG;
      const double eastM = (lon - lon0) * mPerDegLon;
      const double southM = -(lat - lat0) * mPerDegLat;
      pos.push_back((float)eastM);
      pos.push_back((float)(12.0 + h4 * 120.0));
      pos.push_back((float)southM);
      seed.push_back((float)h3);
      seed.push_back((float)h4);
      amps.push_back((float)(ampEach * (0.7 + 0.6 * h1)));
      sizes.push_back((float)(c.size * (0.85 + 0.3 * h2)));
      mids.push_back(0.0f);
      count++;
    }
  }

  // 600m 격자 점유 테이블 빌드 (실제 건물 불빛 위치 기반)
  std::unordered_map<int64_t, int> occ;
  if (occPtCount > 0 && occPts != nullptr) {
    occ.reserve((size_t)std::min(occPtCount, 65536));
    for (int i = 0; i < occPtCount; i++) {
      if ((i & 8191) == 0 && cancel.isCancelled()) return {};
      const int64_t gx = (int64_t)std::floor((double)occPts[(size_t)i * 2] / 600.0);
      const int64_t gz = (int64_t)std::floor((double)occPts[(size_t)i * 2 + 1] / 600.0);
      occ[gx * 100003LL + gz] += 1;
    }
  }
  const bool hasOcc = !occ.empty();

  // 틈 메우기 (1.2 ~ 36 km)
  const int midMax = 14000 + 9000;
  int midCount = 0;
  for (double r = 1200.0, ring = 0.0; r < 36000.0 && count < midMax; ring += 1.0) {
    if (cancel.isCancelled()) return {};
    const double stepM = std::max(250.0, r * 0.03);
    const int n = std::max(6, (int)std::llround((2.0 * FL_PI * r) / stepM));
    for (int j = 0; j < n && midCount < 9000 && count < midMax; j++) {
      const double h1 = flHash01(ring, (double)j, 71.0);
      const double h2 = flHash01(ring + 3.3, (double)j - 5.1, 83.0);
      const double h3 = flHash01(ring - 7.7, (double)j + 2.2, 97.0);
      const double h4 = flHash01(ring + 1.9, (double)j + 8.4, 101.0);
      const double az = (((double)j + h1) / (double)n) * 2.0 * FL_PI;
      const double rr = r + (h2 - 0.5) * stepM;
      const double eastM = std::sin(az) * rr;
      const double southM = -std::cos(az) * rr;
      const double lat = lat0 - southM / 111200.0;
      const double lon = lon0 + eastM / (111200.0 * cosLat);
      const double L = flLightAt(mapData, mapW, mapH, lat, lon);
      if (L < 0.02 || h3 > std::min(1.0, L * 2.5)) continue;
      if (hasOcc) {
        const int64_t kk = (int64_t)std::floor(eastM / 600.0) * 100003LL + (int64_t)std::floor(southM / 600.0);
        auto it = occ.find(kk);
        if (it != occ.end() && it->second >= 2) continue;
      }
      const double w = L * (stepM / 250.0);
      pos.push_back((float)eastM);
      pos.push_back((float)(6.0 + h4 * 40.0));
      pos.push_back((float)southM);
      seed.push_back((float)(h3 * 0.999));
      seed.push_back((float)h4);
      amps.push_back((float)(std::min(1.7, 0.35 + 1.0 * std::sqrt(w)) * (0.75 + 0.5 * h1)));
      sizes.push_back((float)(std::min(6.5, 1.9 + 1.2 * std::sqrt(w)) * (0.9 + 0.2 * h2)));
      mids.push_back(1.0f);
      count++;
      midCount++;
    }
    r += stepM;
  }

  if (count == 0 || cancel.isCancelled()) return {};

  const size_t totalBytes = 8 + (size_t)count * 8 * sizeof(float);
  std::vector<uint8_t> out(totalBytes);
  uint32_t hdr[2] = { CITY_LIGHT_MAGIC, (uint32_t)count };
  std::memcpy(out.data(), hdr, 8);
  size_t off = 8;
  auto putF = [&](const float* src, size_t nFloats) {
    if (nFloats > 0) std::memcpy(out.data() + off, src, nFloats * sizeof(float));
    off += nFloats * sizeof(float);
  };
  putF(pos.data(), (size_t)count * 3);
  putF(seed.data(), (size_t)count * 2);
  putF(amps.data(), (size_t)count);
  putF(sizes.data(), (size_t)count);
  putF(mids.data(), (size_t)count);
  return out;
}

} // namespace bake
