#pragma once
/** mesh_verts_bake.h — 도로 · 다리 정점을 작은 정수로. 짜임과 식은 src/utils/buildings/meshVerts.ts 와 1:1(한쪽을 고치면 다른 쪽도). */
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>

namespace bake {
namespace mverts {

static constexpr double XZ = 32, CM = 100, ELEV0 = 20000;
static constexpr int ROAD_INTS = 8, DECK_INTS = 16;

static inline double rnd(double v) { return std::floor(v + 0.5); }
static inline double cl(double v, double lo, double hi) { return v < lo ? lo : v > hi ? hi : v; }
static inline int16_t i16(double v) { return (int16_t)cl(rnd(v), -32768, 32767); }
static inline int levelOf(double m) { return m * XZ <= 32767 ? 0 : m * XZ <= 4 * 32767.0 ? 1 : m * XZ <= 16 * 32767.0 ? 2 : 3; }

/** v = [동, 남, 높이, 크기 + 층 × 1024, 가로, 거리 또는 각, 반폭, 코드] */
static inline void packRoad(const float* v, int16_t* o) {
  const double h = v[2];
  const int lv = levelOf(std::max(std::fabs((double)v[0]), std::fabs((double)v[1]))), code = (int)rnd(v[7]);
  const double k = XZ / (1 << (2 * lv)), layer = std::floor((double)v[3] / 1024);
  const int size = (int)cl(rnd((v[3] - layer * 1024) * 4), 1, 2047);
  const bool drape = h < -5000, far = (code & 32767) >= 16384;
  const int e = drape ? 0 : (int)cl(rnd(h * CM) + ELEV0, 0, 7 * 65536 - 1), along = far ? 0 : (int)cl(rnd((double)v[5] * 16), 0, 131071);
  o[0] = i16(v[0] * k); o[1] = drape ? i16((h + 10000) * CM) : (int16_t)((e & 65535) - 32768); o[2] = i16(v[1] * k);
  o[3] = (int16_t)(uint16_t)(size | (lv << 11) | ((int)std::min(7.0, layer) << 13));
  o[4] = i16((double)v[4] * 256); o[5] = far ? i16((double)v[5] * 10000) : (int16_t)((along & 65535) - 32768);
  o[6] = (int16_t)(uint16_t)((int)cl(rnd((double)v[6] * 64), 0, 4095) | ((drape ? 7 : e >> 16) << 12) | ((along >> 16) << 15));
  o[7] = (int16_t)(uint16_t)code;
}

/** v = 자리 3 · 법선 3 · 중심 2 · 겉칠 4 · 두 둑 4 · 높이 1 · 끝 3 */
static inline void packDeck(const float* v, int16_t* o, int8_t* b) {
  const double t = v[16];
  const int kind = t < 0.5 ? 0 : t >= 5000 ? 1 : t >= 2.5 ? 2 : 3;
  const bool mix = kind == 3;
  const double e0 = kind ? v[17] : 0, e1 = kind ? v[18] : 0, ez = kind ? v[19] : 0, bx = mix ? v[14] : 0, bz = mix ? v[15] : 0;
  double far = 0;
  for (int i : {0, 2, 6, 7}) far = std::max(far, std::fabs((double)v[i]));
  if (mix) for (double a : {e0, e1, bx, bz}) far = std::max(far, std::fabs(a));
  const int lv = levelOf(far), elev = kind == 1 ? (int)cl(rnd((t - 10000) * CM) + ELEV0, 0, 8 * 65536 - 1) : 0, wy = (int)cl(rnd((v[9] + 100.0) * 64), 0, 128 * 65536 - 1);
  const double k = XZ / (1 << (2 * lv));
  o[0] = i16(v[0] * k); o[1] = i16(v[1] * CM); o[2] = i16(v[2] * k);
  o[3] = kind == 1 ? (int16_t)((elev & 65535) - 32768) : kind == 2 ? i16((t - 3) * CM) : mix ? i16(t * 16000) : (int16_t)0;
  o[4] = i16(v[6] * k); o[5] = i16(v[7] * k); o[6] = i16(ez * 1000);
  o[7] = (int16_t)(1 + 2 * lv + 8 * kind + 32 * (elev >> 16) + 256 * (wy >> 16));
  o[8] = i16((double)v[8] * 512); o[9] = (int16_t)((wy & 65535) - 32768); o[10] = i16((double)v[10] * 512); o[11] = i16((double)v[11] * 32);
  o[12] = i16(e0 * (mix ? k : 200)); o[13] = i16(e1 * (mix ? k : 200)); o[14] = i16(bx * k); o[15] = i16(bz * k);
  for (int c = 0; c < 3; c++) b[c] = (int8_t)rnd((double)v[3 + c] * 127);
  b[3] = 40;
}

}  // namespace mverts
}  // namespace bake
