#pragma once
/**
 * building_verts_bake.h — 그 자리에서 만든 건물 메시(float 52 B)를 그래픽카드용 정수 정점(24 B)으로 바꾸는 조각 하나.
 * 정점 모양은 미리 만든 타일과 같습니다(src/utils/buildings/bakedTileCodec.ts). 부르는 쪽: src/utils/buildings/farVerts.ts.
 *
 * 입력(LE): u32 × 4 = 정점 수 n, 0, 0, 0 → f32 × 256 = 자리 표(자리마다 원점 동 m, 원점 남 m, 동서 배율, 남북 배율. 배율 0 = 빈 자리)
 *   → f32 positions 3n · normals 3n · groundPos 2n · wallCoords 4n · styles n. 조각은 건물 경계에서 끊습니다.
 * 출력: int16 × 10n → int8 × 4n. 맞는 자리가 표에 없거나 값이 범위를 넘으면 빈 벡터(부른 쪽은 float 그대로 그림).
 *
 * 자리는 거리로 정합니다: 5 km 안은 2 km 칸에 4 cm 단위, 그 밖은 칸과 단위를 네 배씩(12 km · 48 km · 192 km). 어느 단계든 화면 한 점보다 훨씬 작습니다.
 */
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>

namespace bake {
namespace bldverts {

constexpr double kXZ = 25.0, kY = 32.0, kU = 16.0, kStyle = 10.0;
constexpr int kSlots = 64;
/** 단계 0 의 칸 크기(m), 단계 0 · 1 의 바깥 끝(m). 표를 만드는 farVerts.ts 와 짝 */
constexpr double kCell = 2000.0, kReach0 = 5000.0, kReach1 = 12000.0;
constexpr int kLevels = 5;

static inline double rnd(double v) { return std::floor(v + 0.5); }

/** 지반 자리: 건물마다의 무늬 씨앗이 floor(지반 / 2 m) 라서, 반올림으로 옆 칸에 넘어가지 않게 합니다. */
static inline double groundQ(double g, double origin, double unit) {
  double q = rnd((g - origin) / unit);
  if (unit >= 1.0) return q;
  const double lo = std::floor(g * 0.5) * 2.0;
  if (origin + q * unit < lo + unit * 0.25) q += 1.0;
  else if (origin + q * unit > lo + 2.0 - unit * 0.25) q -= 1.0;
  return q;
}

}  // namespace bldverts

/** 조각 하나. ints = int16 × 10n, bytes = int8 × 4n. 맞는 자리가 없거나 범위를 넘으면 false */
static inline bool packVerts(const float* table, size_t n, const float* pos, const float* nor, const float* gnd, const float* wal, const float* sty, int16_t* ints, int8_t* bytes) {
  using namespace bldverts;
  bool ok = true;
  const auto i16 = [&](double v) -> int16_t {
    if (!(v >= -32768.0 && v <= 32767.0)) { ok = false; return 0; }
    return (int16_t)v;
  };
  const auto i8 = [](double v) { return (int8_t)(v < -127.0 ? -127.0 : v > 127.0 ? 127.0 : v); };

  for (size_t a = 0; a < n;) {
    const float gx = gnd[2 * a], gz = gnd[2 * a + 1];
    size_t b = a + 1;
    while (b < n && gnd[2 * b] == gx && gnd[2 * b + 1] == gz) b++;
    double x0 = gx, x1 = gx, z0 = gz, z1 = gz;
    for (size_t v = a; v < b; v++) {
      x0 = std::min(x0, (double)pos[3 * v]); x1 = std::max(x1, (double)pos[3 * v]);
      z0 = std::min(z0, (double)pos[3 * v + 2]); z1 = std::max(z1, (double)pos[3 * v + 2]);
    }
    const double far = std::max(std::fabs((double)gx), std::fabs((double)gz));
    int level = 0;
    for (double reach = kReach0; level < kLevels && far >= reach; level++) reach = kReach1 * std::pow(4.0, level);
    // 칸 가장자리의 아주 긴 건물이나 표에 없는 칸은 한 단계 거칠게
    double s = 1, ox = 0, oz = 0;
    int slot = -1;
    for (; level < kLevels && slot < 0; level++) {
      s = std::pow(4.0, level);
      ox = rnd(gx / (kCell * s)) * kCell * s;
      oz = rnd(gz / (kCell * s)) * kCell * s;
      const double lim = 32766.0 / kXZ * s;
      if (!(x0 - ox > -lim && x1 - ox < lim && z0 - oz > -lim && z1 - oz < lim)) continue;
      for (int k = 0; k < kSlots && slot < 0; k++) if (table[4 * k] == (float)ox && table[4 * k + 1] == (float)oz && table[4 * k + 2] == (float)s && table[4 * k + 3] == (float)s) slot = k;
    }
    if (slot < 0) return false;
    const double unit = s / kXZ;
    const int16_t qx = i16(groundQ(gx, ox, unit)), qz = i16(groundQ(gz, oz, unit));
    for (size_t v = a; v < b; v++) {
      int16_t* o = ints + v * 10;
      o[0] = i16(rnd((pos[3 * v] - ox) / unit));
      o[1] = i16(rnd(pos[3 * v + 1] * kY));
      o[2] = i16(rnd((pos[3 * v + 2] - oz) / unit));
      o[3] = (int16_t)(slot + 1);
      o[4] = qx; o[5] = qz;
      // 둘레가 2 km 를 넘는 건물의 벽 무늬 자리만 끝값에서 멈춤
      o[6] = i16(std::min(32767.0, rnd(wal[4 * v] * kU)));
      o[7] = i16(rnd(wal[4 * v + 1] * kY));
      o[8] = i16(rnd(wal[4 * v + 2]));
      o[9] = i16(rnd(wal[4 * v + 3]));
      int8_t* q = bytes + v * 4;
      for (int e = 0; e < 3; e++) q[e] = i8(rnd(nor[3 * v + e] * 127.0));
      q[3] = i8(rnd(sty[v] * kStyle));
    }
    if (!ok) return false;
    a = b;
  }
  return true;
}

static inline std::vector<uint8_t> packBuildingVerts(const uint8_t* in, size_t len) {
  constexpr size_t head = 16 + bldverts::kSlots * 4 * sizeof(float);
  if (!in || len < head || (reinterpret_cast<uintptr_t>(in) & 3)) return {};
  uint32_t n;
  std::memcpy(&n, in, 4);
  if (n == 0 || (uint64_t)len < head + (uint64_t)n * 52) return {};
  const float* pos = reinterpret_cast<const float*>(in + head);
  const float *nor = pos + (size_t)n * 3, *gnd = nor + (size_t)n * 3, *wal = gnd + (size_t)n * 2, *sty = wal + (size_t)n * 4;
  std::vector<uint8_t> out((size_t)n * 24);
  if (!packVerts(reinterpret_cast<const float*>(in + 16), n, pos, nor, gnd, wal, sty, reinterpret_cast<int16_t*>(out.data()), reinterpret_cast<int8_t*>(out.data() + (size_t)n * 20))) return {};
  return out;
}

}  // namespace bake
