#pragma once
/**
 * far_dem_bake.h — 먼 땅 고도 타일(`FDM1`)들을 풀어 한 장으로 잇고, 바다까지 가름. JS 짝 · 규격: src/utils/terrain/farDemTiles.ts
 *
 * 입력(LE): u32 × 4 = 한 변의 타일 수 block, 바다도 가를지, 0, 0 → block² 장: u32 길이 · 타일 바이트(4 의 배수로 채움)
 * 출력: Terrarium RGBA (256·block)² × 4 → [바다 가림판 (256·block)²]. 한 장이라도 깨졌으면 빈 벡터. JS 와 바이트까지 같습니다.
 */
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <vector>
#include "hydrology_bake.h"

namespace bake {
namespace fardem {

static constexpr uint32_t MAGIC = 0x314D4446;  // 'FDM1'
static constexpr int PX = 256;

/** 타일 한 장을 dst(한 줄 stride 바이트)에 풉니다 */
static bool decodeTile(const uint8_t* p, size_t len, uint8_t* dst, size_t stride) {
  uint32_t h[4];
  if (len < sizeof h) return false;
  std::memcpy(h, p, sizeof h);
  if (h[0] != MAGIC || h[2] > PX * PX || len != sizeof h + PX * PX + 2 * (size_t)h[2]) return false;
  const int64_t step = h[1];
  const uint8_t *low = p + sizeof h, *esc = low + PX * PX;
  uint32_t used = 0;
  std::vector<int32_t> prev(PX, 0), row(PX, 0);
  for (int y = 0; y < PX; y++) {
    for (int x = 0; x < PX; x++) {
      uint32_t u = low[y * PX + x];
      if (u == 255) {
        if (used >= h[2]) return false;
        u = esc[2 * used] | (uint32_t)esc[2 * used + 1] << 8;
        used++;
      }
      int32_t pred;
      if (y == 0) pred = x ? row[x - 1] : 0;
      else if (x == 0) pred = prev[0];
      else {
        const int32_t a = row[x - 1], b = prev[x], c = prev[x - 1];
        pred = c >= std::max(a, b) ? std::min(a, b) : c <= std::min(a, b) ? std::max(a, b) : a + b - c;
      }
      row[x] = pred + ((u & 1) ? -(int32_t)((u + 1) >> 1) : (int32_t)(u >> 1));
      const int64_t v = (int64_t)row[x] * step + (32768 << 8);
      if (v < 0 || v > 0xFFFFFF) return false;
      uint8_t* o = dst + y * stride + x * 4;
      o[0] = (uint8_t)(v >> 16); o[1] = (uint8_t)(v >> 8); o[2] = (uint8_t)v; o[3] = 255;
    }
    std::swap(prev, row);
  }
  return used == h[2];
}

}  // namespace fardem

static std::vector<uint8_t> decodeFarDem(const uint8_t* in, size_t len) {
  uint32_t head[4];
  if (!in || len < sizeof head) return {};
  std::memcpy(head, in, sizeof head);
  const size_t block = head[0];
  if (block < 1 || block > 9) return {};
  const size_t size = block * fardem::PX, rgba = size * size * 4;
  std::vector<uint8_t> out(rgba + (head[1] ? size * size : 0));
  size_t at = sizeof head;
  for (size_t i = 0; i < block * block; i++) {
    uint32_t n;
    if (at + 4 > len) return {};
    std::memcpy(&n, in + at, 4);
    at += 4;
    if (n > len - at || !fardem::decodeTile(in + at, n, out.data() + ((i / block) * size + i % block) * fardem::PX * 4, size * 4)) return {};
    at += ((size_t)n + 3) & ~(size_t)3;
    if (at > len) at = len;
  }
  if (head[1] && !computeConnectedSeaMaskCpp(out.data(), (int)size, out.data() + rgba)) return {};
  return out;
}

}  // namespace bake
