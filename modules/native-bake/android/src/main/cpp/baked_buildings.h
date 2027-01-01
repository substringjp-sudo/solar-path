#pragma once
/**
 * baked_buildings.h — 미리 만든 건물 타일(`BLT1`)들을 그래픽카드가 바로 읽는 정점(24 B) 한 덩어리로 펼칩니다.
 * 타일 규격 · 정점 규격은 src/utils/buildings/bakedTileCodec.ts, 결과를 읽는 쪽은 bakedBuildings.ts — 고치면 함께 고칩니다.
 *
 * 입력: f64 × 8 [위도, 경도, 안쪽 반경, 바깥 반경, 최대 건물 수(0 = 제한 없음), 정밀 건물을 놓은 거리(0 = 없음), 타일 수, 발자국 수] · 타일마다 f64 길이 · 타일 바이트(4 의 배수로 채움)
 *   · 놓은 정밀 건물의 발자국마다 f32 × 3 [중심 x, z, 점 수] · f32 × 2 점 — 거리 경계(± FINE_BAND_M) 것만. 이 안의 가려짐 건물은 거리가 아니라 실제로 겹치는지로 뺌
 * 출력: u32 × 6 [표식, 건물 수, 정점 수, 고리 점 수, 칸 수, 0] · f32 끝 거리 · f32 타일 원점 64 × 3
 *   · 칸마다 u32 시작 · u32 정점 수 · f32 × 4 범위 · 건물마다 f32 중심 x · z · 지붕 · 밑 높이 · 반지름 · u32 고리 시작(+1) · f32 고리 · i16 ints · i8 bytes
 */
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <vector>

#include "fine_buildings_bake.h"
#include "parallel.h"

namespace bake {
namespace baked_detail {

constexpr uint32_t TILE_MAGIC = 0x31544c42;   // 'BLT1'
constexpr uint32_t OUT_MAGIC = 0x31504c42;    // 'BLP1'
constexpr double XZ = 25.0, Y = 32.0, U = 16.0, MIN_WALL_M = 0.2, CELL_M = 250.0, FINE_BAND_M = 300.0;
constexpr int SLOTS = 64, INTS = 10, BYTES = 4;
enum Kind : uint8_t { RAW = 0, FLAT = 1, FLOATING = 2, KIND_MASK = 3, COVERED = 4 };

struct Tile {
  uint32_t n = 0, nRing = 0, nTri = 0, nRaw = 0;
  int slot = 0;
  double ox = 0, oz = 0, sx = 1;
  const uint16_t *ringLen, *triLen, *rawLen;
  const int16_t *cx, *cz, *top, *bot, *cols, *rows, *rx, *rz, *ints;
  const int8_t *bytes;
  const uint8_t *style, *kind, *tri;
};

inline bool readTile(const uint8_t* p, size_t len, Tile& t) {
  uint32_t h[8];
  if (len < sizeof h) return false;
  std::memcpy(h, p, sizeof h);
  if (h[0] != TILE_MAGIC) return false;
  t.n = h[4]; t.nRing = h[5]; t.nTri = h[6]; t.nRaw = h[7];
  const uint64_t words = 9ull * t.n + 2ull * t.nRing + 10ull * t.nRaw, small = 4ull * t.nRaw + 2ull * t.n + 3ull * t.nTri;
  if (sizeof h + words * 2 + small != len) return false;
  const int16_t* w = reinterpret_cast<const int16_t*>(p + sizeof h);
  auto take = [&](size_t k) { const int16_t* o = w; w += k; return o; };
  t.ringLen = reinterpret_cast<const uint16_t*>(take(t.n)); t.triLen = reinterpret_cast<const uint16_t*>(take(t.n)); t.rawLen = reinterpret_cast<const uint16_t*>(take(t.n));
  t.cx = take(t.n); t.cz = take(t.n); t.top = take(t.n); t.bot = take(t.n); t.cols = take(t.n); t.rows = take(t.n);
  t.rx = take(t.nRing); t.rz = take(t.nRing); t.ints = take(10 * (size_t)t.nRaw);
  t.bytes = reinterpret_cast<const int8_t*>(w);
  t.style = reinterpret_cast<const uint8_t*>(t.bytes + 4 * (size_t)t.nRaw); t.kind = t.style + t.n; t.tri = t.kind + t.n;
  uint64_t r = 0, tr = 0, raw = 0;
  for (uint32_t i = 0; i < t.n; i++) { r += t.ringLen[i]; tr += t.triLen[i]; raw += 3ull * t.rawLen[i]; }
  if (r != t.nRing || tr != t.nTri || raw != t.nRaw) return false;
  for (uint32_t i = 0, k = 0; i < t.n; i++) for (uint32_t e = k + 3u * t.triLen[i]; k < e; k++) if (t.tri[k] >= t.ringLen[i]) return false;
  // 타일 원점: 타일 중심 기준으로 구운 자리를 보는 자리 기준으로
  const double tiles = std::pow(2.0, h[1]);
  t.slot = (int)(h[2] & 7) + 8 * (int)(h[3] & 7) + 1;
  t.oz = std::atan(std::sinh(M_PI * (1.0 - 2.0 * (h[3] + 0.5) / tiles))) * 180.0 / M_PI;   // 우선 위경도
  t.ox = (h[2] + 0.5) / tiles * 360.0 - 180.0;
  return true;
}

struct Pick { uint32_t tile, i, ring, tri, raw, verts; double x, z, d2; int64_t cell; };

/** 정밀 건물의 발자국들. 지도 건물과는 중심이 달라 거리로 자르면 경계에서 둘 다 놓이거나 둘 다 빠짐 */
struct FineFeet {
  std::vector<near_bld::Xz> pts;
  std::vector<near_bld::Foot> feet;
  near_bld::FootGrid grid;
  bool read(const uint8_t* p, size_t len, size_t n) {
    std::vector<float> v(len / 4);
    if (!v.empty()) std::memcpy(v.data(), p, v.size() * 4);
    if (n > v.size() / 3) return false;
    pts.reserve(v.size() / 2);
    for (size_t i = 0, at = 0; i < n; i++) {
      if (at + 3 > v.size() || !(v[at + 2] >= 3) || v[at + 2] > (v.size() - at - 3) / 2) return false;
      near_bld::Foot f{ v[at], v[at + 1], 1e300, -1e300, 1e300, -1e300, pts.data() + pts.size(), (size_t)v[at + 2] };
      at += 3;
      for (size_t k = 0; k < f.n; k++, at += 2) { pts.push_back({ v[at], v[at + 1] }); widen(f, v[at], v[at + 1]); }
      feet.push_back(f);
      grid.add(f, (int)i);
    }
    return true;
  }
  static void widen(near_bld::Foot& f, double x, double z) { f.x0 = std::min(f.x0, x); f.x1 = std::max(f.x1, x); f.z0 = std::min(f.z0, z); f.z1 = std::max(f.z1, z); }
  bool hits(const Tile& t, uint32_t i, uint32_t ringAt, double x, double z) const {
    std::vector<near_bld::Xz> r(t.ringLen[i]);
    near_bld::Foot o{ x, z, 1e300, -1e300, 1e300, -1e300, r.data(), r.size() };
    int px = t.cx[i], pz = t.cz[i];
    for (size_t k = 0; k < r.size(); k++) {
      px += t.rx[ringAt + k]; pz += t.rz[ringAt + k];
      r[k] = { t.ox + px / XZ * t.sx, t.oz + pz / XZ };
      widen(o, r[k].x, r[k].z);
    }
    return r.size() >= 3 && grid.any(o, [&](int id) {
      const near_bld::Foot& f = feet[(size_t)id];
      return !(o.x1 < f.x0 || o.x0 > f.x1 || o.z1 < f.z0 || o.z0 > f.z1) && near_bld::ringsOverlap(r.data(), r.size(), x, z, f);
    });
  }
};

struct Writer {
  int16_t* v; int8_t* b; int slot, gx, gz, cols, rows, style;
  static int16_t i16(double a) { return (int16_t)std::max(-32768.0, std::min(32767.0, std::floor(a + 0.5))); }
  static int8_t i8(double a) { return (int8_t)std::floor(a * 127.0 + 0.5); }
  void put(int x, int y, int z, int16_t u, int16_t w, int c, int r, int8_t nx, int8_t ny, int8_t nz) {
    const int16_t a[INTS] = { (int16_t)x, (int16_t)y, (int16_t)z, (int16_t)slot, (int16_t)gx, (int16_t)gz, u, w, (int16_t)c, (int16_t)r };
    const int8_t n[BYTES] = { nx, ny, nz, (int8_t)style };
    std::memcpy(v, a, sizeof a); std::memcpy(b, n, sizeof n);
    v += INTS; b += BYTES;
  }
};

}  // namespace baked_detail

inline std::vector<uint8_t> buildBakedBuildings(const uint8_t* in, size_t inLen) {
  using namespace baked_detail;
  double h[8];
  if (inLen < sizeof h) return {};
  std::memcpy(h, in, sizeof h);
  const double lat = h[0], lon = h[1], from2 = h[2] * h[2], radius = h[3], kx = 111320.0 * std::cos(lat * M_PI / 180.0);
  const double fineIn = h[5] > 0 ? std::max(0.0, h[5] - FINE_BAND_M) : 0, fineOut = h[5] > 0 ? h[5] + FINE_BAND_M : 0;
  const size_t cap = h[4] > 0 ? (size_t)h[4] : 0, nT = (size_t)h[6];
  if (nT > 4096 || inLen < sizeof h + nT * 8) return {};
  std::vector<Tile> tiles(nT);
  std::vector<float> org(SLOTS * 3, 0.0f);
  size_t at = sizeof h + nT * 8;
  for (size_t i = 0; i < nT; i++) {
    double len; std::memcpy(&len, in + sizeof h + i * 8, 8);
    if (!(len >= 0) || at + (size_t)len > inLen || !readTile(in + at, (size_t)len, tiles[i])) return {};
    at += ((size_t)len + 3) & ~(size_t)3;
    Tile& t = tiles[i];
    const double tLat = t.oz, tLon = t.ox;
    t.ox = (tLon - lon) * kx; t.oz = -(tLat - lat) * 111320.0; t.sx = std::cos(lat * M_PI / 180.0) / std::cos(tLat * M_PI / 180.0);
    float* o = &org[(size_t)(t.slot - 1) * 3];
    o[0] = (float)t.ox; o[1] = (float)t.oz; o[2] = (float)t.sx;
  }
  FineFeet fine;
  if (!(h[7] >= 0) || h[7] > 1e7 || (h[7] > 0 && !fine.read(in + std::min(at, inLen), inLen - std::min(at, inLen), (size_t)h[7]))) return {};

  // 1) 거리로 고르기
  std::vector<Pick> picks;
  for (size_t k = 0; k < nT; k++) {
    const Tile& t = tiles[k];
    uint32_t ring = 0, tri = 0, raw = 0;
    for (uint32_t i = 0; i < t.n; i++) {
      const double bx = t.cx[i] / XZ, bz = t.cz[i] / XZ, x = t.ox + bx * t.sx, z = t.oz + bz, d2 = x * x + z * z;
      const bool hidden = (t.kind[i] & COVERED) && d2 < fineOut * fineOut && (d2 < fineIn * fineIn || fine.hits(t, i, ring, x, z));
      if (d2 > from2 && d2 <= radius * radius && !hidden)
        picks.push_back({ (uint32_t)k, i, ring, tri, raw, 0, x, z, d2, ((int64_t)k << 32) + (int64_t)std::floor(bz / CELL_M) * 64 + (int64_t)std::floor(bx / CELL_M) });
      ring += t.ringLen[i]; tri += 3u * t.triLen[i]; raw += 3u * t.rawLen[i];
    }
  }
  double endM = radius;
  if (cap && picks.size() > cap) {
    std::vector<double> d(picks.size());
    for (size_t i = 0; i < d.size(); i++) d[i] = picks[i].d2;
    std::nth_element(d.begin(), d.begin() + (cap - 1), d.end());
    const double far2 = d[cap - 1];
    picks.erase(std::remove_if(picks.begin(), picks.end(), [&](const Pick& p) { return p.d2 > far2; }), picks.end());
    endM = std::sqrt(far2);
  }

  // 2) 셈: 건물마다 정점 수 · 칸
  const size_t nB = picks.size();
  std::vector<uint32_t> vAt(nB + 1, 0), rAt(nB + 1, 0), cStart;
  for (size_t b = 0; b < nB; b++) {
    Pick& p = picks[b];
    const Tile& t = tiles[p.tile];
    const uint32_t m = t.ringLen[p.i];
    if ((t.kind[p.i] & KIND_MASK) == RAW) p.verts = 3u * t.rawLen[p.i];
    else {
      uint32_t walls = 0;
      int x = 0, z = 0;
      for (uint32_t k = 1; k <= m; k++) {
        const int dx = k < m ? t.rx[p.ring + k] : -x, dz = k < m ? t.rz[p.ring + k] : -z;
        if (std::hypot((double)dx, (double)dz) / XZ >= MIN_WALL_M) walls++;
        x += dx; z += dz;
      }
      p.verts = walls * 6 + 3u * t.triLen[p.i] * ((t.kind[p.i] & KIND_MASK) == FLOATING ? 2 : 1);
    }
    if (b == 0 || p.cell != picks[b - 1].cell) cStart.push_back((uint32_t)b);
    vAt[b + 1] = vAt[b] + p.verts; rAt[b + 1] = rAt[b] + m;
  }
  const size_t nV = vAt[nB], nR = rAt[nB], nC = cStart.size();

  // 3) 펼치기
  std::vector<uint8_t> out(24 + 4 + SLOTS * 12 + nC * 24 + nB * 20 + (nB + 1) * 4 + nR * 8 + nV * (INTS * 2 + BYTES));
  const uint32_t head[6] = { OUT_MAGIC, (uint32_t)nB, (uint32_t)nV, (uint32_t)nR, (uint32_t)nC, 0 };
  std::memcpy(out.data(), head, sizeof head);
  float* f = reinterpret_cast<float*>(out.data() + sizeof head);
  *f++ = (float)endM;
  std::memcpy(f, org.data(), org.size() * 4); f += org.size();
  uint32_t* cellStart = reinterpret_cast<uint32_t*>(f);
  uint32_t* cellCount = cellStart + nC;
  float* box = reinterpret_cast<float*>(cellCount + nC);
  float *pcx = box + nC * 4, *pcz = pcx + nB, *ptop = pcz + nB, *pbot = ptop + nB, *prad = pbot + nB;
  std::memcpy(prad + nB, rAt.data(), (nB + 1) * 4);
  float* ring = prad + nB + nB + 1;
  int16_t* ints = reinterpret_cast<int16_t*>(ring + nR * 2);
  int8_t* bytes = reinterpret_cast<int8_t*>(ints + nV * INTS);

  const int jobs = (int)std::min<size_t>(nC, (size_t)std::max(1, bakeCores()) * 4);
  parallelFor(jobs, [&](int job) {
    std::vector<int> px, pz;
    for (size_t c = nC * job / jobs; c < nC * (job + 1) / jobs; c++) {
      const size_t b0 = cStart[c], b1 = c + 1 < nC ? cStart[c + 1] : nB;
      cellStart[c] = vAt[b0]; cellCount[c] = vAt[b1] - vAt[b0];
      const float inf = std::numeric_limits<float>::infinity();
      float bx[4] = { inf, inf, -inf, -inf };
      for (size_t b = b0; b < b1; b++) {
        const Pick& p = picks[b];
        const Tile& t = tiles[p.tile];
        const int m = t.ringLen[p.i], top = t.top[p.i], bot = t.bot[p.i];
        px.resize(m); pz.resize(m);
        int x = t.cx[p.i], z = t.cz[p.i];
        double far2 = 0;
        for (int k = 0; k < m; k++) {
          x += t.rx[p.ring + k]; z += t.rz[p.ring + k]; px[k] = x; pz[k] = z;
          const double wx = t.ox + x / XZ * t.sx, wz = t.oz + z / XZ;
          ring[2 * (rAt[b] + k)] = (float)wx; ring[2 * (rAt[b] + k) + 1] = (float)wz;
          far2 = std::max(far2, (wx - p.x) * (wx - p.x) + (wz - p.z) * (wz - p.z));
        }
        const float rad = (float)std::sqrt(far2), cx = (float)p.x, cz = (float)p.z;
        pcx[b] = cx; pcz[b] = cz; ptop[b] = (float)(top / Y); pbot[b] = (float)(bot / Y); prad[b] = rad;
        bx[0] = std::min(bx[0], cx - rad); bx[1] = std::min(bx[1], cz - rad); bx[2] = std::max(bx[2], cx + rad); bx[3] = std::max(bx[3], cz + rad);

        Writer w{ ints + (size_t)vAt[b] * INTS, bytes + (size_t)vAt[b] * BYTES, t.slot, t.cx[p.i], t.cz[p.i], t.cols[p.i], t.rows[p.i], t.style[p.i] };
        if ((t.kind[p.i] & KIND_MASK) == RAW) {
          std::memcpy(w.v, t.ints + (size_t)p.raw * INTS, (size_t)p.verts * INTS * 2);
          std::memcpy(w.b, t.bytes + (size_t)p.raw * BYTES, (size_t)p.verts * BYTES);
          continue;
        }
        const uint8_t* tri = t.tri + p.tri;
        const int nTri = 3 * t.triLen[p.i];
        auto flat = [&](int k, int y, int8_t ny) { w.put(px[k], y, pz[k], -(int16_t)U, -(int16_t)Y, 0, 0, 0, ny, 0); };
        for (int k = 0; k < nTri; k++) flat(tri[k], top, 127);
        const int win = std::max(0, bot);
        double u0 = 0;
        for (int i = 0; i < m; i++) {
          const int j = i + 1 < m ? i + 1 : 0, ax = px[i], az = pz[i], qx = px[j], qz = pz[j];
          const double len = std::hypot((double)(qx - ax), (double)(qz - az)) / XZ;
          if (len < MIN_WALL_M) continue;
          const double u1 = u0 + len;
          const int8_t nx = Writer::i8((qz - az) / XZ / len), nz = Writer::i8(-(qx - ax) / XZ / len);
          const int16_t ua = Writer::i16(u0 * U), ub = Writer::i16(u1 * U), v0 = Writer::i16(bot - win), v1 = Writer::i16(top - win);
          w.put(ax, bot, az, ua, v0, w.cols, w.rows, nx, 0, nz); w.put(ax, top, az, ua, v1, w.cols, w.rows, nx, 0, nz); w.put(qx, top, qz, ub, v1, w.cols, w.rows, nx, 0, nz);
          w.put(ax, bot, az, ua, v0, w.cols, w.rows, nx, 0, nz); w.put(qx, top, qz, ub, v1, w.cols, w.rows, nx, 0, nz); w.put(qx, bot, qz, ub, v0, w.cols, w.rows, nx, 0, nz);
          u0 = u1;
        }
        if ((t.kind[p.i] & KIND_MASK) == FLOATING) for (int k = 0; k < nTri; k += 3) { flat(tri[k], bot, -127); flat(tri[k + 2], bot, -127); flat(tri[k + 1], bot, -127); }
      }
      std::memcpy(box + c * 4, bx, sizeof bx);
    }
  });
  return out;
}

}  // namespace bake
