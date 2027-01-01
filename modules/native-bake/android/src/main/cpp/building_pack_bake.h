#pragma once
/**
 * building_pack_bake.h — 건물 메시를 저장용(BLM2)으로 싸는 정점 조각 하나. JS 짝: src/utils/buildings/buildingMeshCodec.ts packBuildingMeshDataAsync.
 *
 * 메시는 수백만 정점(시부야 730만)이라 통째로 넘기지 않고 조각으로 두 번 돕니다.
 * 입력(LE): u32 × 4 = 정점 수 n, 모양 있음(0 · 1), 단계(0 폭 재기 · 1 싸기), 0
 *   → 단계 1 만: f64 × 14 = (min, span) × (x, y, z, 벽 좌표 4) → f32 positions 3n · normals 3n · groundPos 2n · wallCoords 4n · [styles n]
 * 출력: 단계 0 = f64 × 18 = (min, max) × (positions 3, groundPos 2, wallCoords 4)
 *       단계 1 = 바이트 면 21(+1) 장 × n — BLM2 본문과 같은 순서(u16 은 위 · 아래 바이트 면). 전체를 한 번에 싼 JS 와 바이트까지 같습니다.
 * 입력이 모자라면 빈 벡터.
 */
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <vector>

namespace bake {
namespace blm2 {

static inline uint8_t* writeU16(uint8_t* dst, const float* a, int stride, int ch, size_t n, const double* r) {
  const double inv = r[1] > 1e-9 ? 65535.0 / r[1] : 0.0;
  for (size_t i = 0; i < n; i++) {
    uint32_t q = 0;
    if (inv != 0.0) {
      const double x = ((double)a[i * stride + ch] - r[0]) * inv;
      const double f = std::floor(x + 0.5);   // Math.round
      q = !(f > 0.0) ? 0u : f > 65535.0 ? 65535u : (uint32_t)f;   // NaN → 0
    }
    dst[i] = (uint8_t)(q >> 8);
    dst[n + i] = (uint8_t)q;
  }
  return dst + n * 2;
}

}  // namespace blm2

static inline std::vector<uint8_t> packBuildingMesh(const uint8_t* in, size_t len) {
  if (!in || len < 16) return {};
  uint32_t h[4];
  std::memcpy(h, in, 16);
  const size_t n = h[0];
  const bool styles = h[1] != 0, write = h[2] != 0;
  const size_t at = write ? 16 + 14 * 8 : 16;
  if (n == 0 || (reinterpret_cast<uintptr_t>(in) & 3) || (uint64_t)len < at + (uint64_t)n * (styles ? 13 : 12) * 4) return {};
  const float* pos = reinterpret_cast<const float*>(in + at);
  const float *nor = pos + n * 3, *gnd = nor + n * 3, *wal = gnd + n * 2, *sty = wal + n * 4;

  if (!write) {
    double r[18];
    int k = 0;
    const auto range = [&](const float* a, int stride) {
      for (int c = 0; c < stride; c++) {
        double mn = std::numeric_limits<double>::infinity(), mx = -mn;
        for (size_t i = 0; i < n; i++) {
          const double v = a[i * stride + c];
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
        r[k++] = mn;
        r[k++] = mx;
      }
    };
    range(pos, 3); range(gnd, 2); range(wal, 4);
    std::vector<uint8_t> out(sizeof r);
    std::memcpy(out.data(), r, sizeof r);
    return out;
  }

  double R[14];
  std::memcpy(R, in + 16, sizeof R);
  std::vector<uint8_t> out(n * (styles ? 22 : 21));
  uint8_t* o = out.data();
  for (int c = 0; c < 3; c++) o = blm2::writeU16(o, pos, 3, c, n, R + c * 2);
  for (int c = 0; c < 3; c++, o += n) {
    for (size_t i = 0; i < n; i++) {
      const double a = nor[i * 3 + c];
      o[i] = std::isnan(a) ? 0 : (uint8_t)(int32_t)std::floor((a < -1 ? -1.0 : a > 1 ? 1.0 : a) * 127.0 + 0.5);
    }
  }
  o = blm2::writeU16(o, gnd, 2, 0, n, R);
  o = blm2::writeU16(o, gnd, 2, 1, n, R + 4);
  for (int c = 0; c < 4; c++) o = blm2::writeU16(o, wal, 4, c, n, R + 6 + c * 2);
  if (styles) {
    for (size_t i = 0; i < n; i++) {
      const double f = std::floor((double)sty[i] + 0.5);
      o[i] = !(f > 0) ? 0 : f > 255 ? 255 : (uint8_t)f;
    }
  }
  return out;
}

}  // namespace bake
