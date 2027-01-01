#pragma once
/**
 * gunzip.h — gzip 풀기(RFC 1951 · 1952). 안드로이드와 WASM 이 같은 코드로 받은 타일을 바로 풀기 위한 것. 체크섬은 보지 않고 길이만 봅니다.
 */
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <vector>

namespace bake {
namespace gz {

constexpr int kFast = 10;

struct Huff {
  uint16_t fast[1 << kFast];   // (부호 << 4) | 길이. 0 = 표보다 긴 부호
  uint16_t count[16], sym[288];
  bool make(const uint8_t* len, int n) {
    std::memset(fast, 0, sizeof fast);
    std::memset(count, 0, sizeof count);
    for (int i = 0; i < n; i++) count[len[i]]++;
    count[0] = 0;
    uint16_t at[16] = {}, code[16] = {};
    int left = 1;
    for (int l = 1; l < 16; l++) {
      left = left * 2 - count[l];
      if (left < 0) return false;
      at[l] = (uint16_t)(at[l - 1] + count[l - 1]);
      code[l] = (uint16_t)((code[l - 1] + count[l - 1]) << 1);
    }
    for (int i = 0; i < n; i++) {
      const int l = len[i];
      if (!l) continue;
      sym[at[l]++] = (uint16_t)i;
      uint32_t c = code[l]++, r = 0;
      if (l > kFast) continue;
      for (int b = 0; b < l; b++) r |= ((c >> b) & 1) << (l - 1 - b);
      for (; r < (1u << kFast); r += 1u << l) fast[r] = (uint16_t)((i << 4) | l);
    }
    return true;
  }
};

struct Bits {
  const uint8_t *p, *end;
  uint64_t buf = 0;
  int n = 0, over = 0;   // over = 끝을 지나 채운 0 바이트 수
  void fill() {
    while (n <= 56) { if (p < end) buf |= (uint64_t)*p++ << n; else over++; n += 8; }
  }
  uint32_t take(int k) { const uint32_t v = (uint32_t)(buf & ((1ull << k) - 1)); buf >>= k; n -= k; return v; }
  bool past() const { return over * 8 > n; }
  int decode(const Huff& h) {
    const uint16_t f = h.fast[buf & ((1 << kFast) - 1)];
    if (f) { take(f & 15); return f >> 4; }
    int code = 0, first = 0, index = 0;
    for (int l = 1; l < 16; l++) {
      code |= (int)((buf >> (l - 1)) & 1);
      const int c = h.count[l];
      if (code - c < first) { take(l); return h.sym[index + (code - first)]; }
      index += c; first = (first + c) << 1; code <<= 1;
    }
    return -1;
  }
};

/** `out` 은 예상 크기로 잡아 둔 것(모자라면 늘림). 실패하면 false */
inline bool inflate(const uint8_t* in, size_t len, size_t limit, std::vector<uint8_t>& out) {
  static const uint16_t LB[29] = { 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258 };
  static const uint8_t LX[29] = { 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0 };
  static const uint16_t DB[30] = { 1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577 };
  static const uint8_t ORDER[19] = { 16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15 };
  Bits b{ in, in + len };
  Huff lit, dist;
  size_t o = 0;
  const auto room = [&](size_t need) {
    if (o + need <= out.size()) return true;
    if (o + need > limit) return false;
    out.resize(std::min(limit, std::max(out.size() * 2, o + need + 65536)));
    return true;
  };
  for (bool last = false; !last;) {
    b.fill();
    last = b.take(1);
    const uint32_t type = b.take(2);
    if (type == 3 || b.past()) return false;
    if (type == 0) {
      b.take(b.n & 7);
      b.fill();
      const uint32_t n = b.take(16), inv = b.take(16);
      if ((n ^ inv) != 0xFFFF || !room(n)) return false;
      for (uint32_t i = 0; i < n; i++) { if (b.n < 8) b.fill(); out[o++] = (uint8_t)b.take(8); }
      if (b.past()) return false;
      continue;
    }
    uint8_t l[320] = {};
    if (type == 1) {
      for (int i = 0; i < 288; i++) l[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
      lit.make(l, 288);
      for (int i = 0; i < 30; i++) l[i] = 5;
      dist.make(l, 30);
    } else {
      const int nl = (int)b.take(5) + 257, nd = (int)b.take(5) + 1, nc = (int)b.take(4) + 4;
      if (nl > 286 || nd > 30) return false;
      b.fill();
      for (int i = 0; i < nc; i++) { if (b.n < 3) b.fill(); l[ORDER[i]] = (uint8_t)b.take(3); }
      if (!lit.make(l, 19)) return false;
      std::memset(l, 0, sizeof l);
      for (int i = 0; i < nl + nd;) {
        b.fill();
        const int s = b.decode(lit);
        if (s < 0 || b.past()) return false;
        if (s < 16) { l[i++] = (uint8_t)s; continue; }
        if (s == 16 && i == 0) return false;
        const uint8_t v = s == 16 ? l[i - 1] : 0;
        int r = s == 16 ? 3 + (int)b.take(2) : s == 17 ? 3 + (int)b.take(3) : 11 + (int)b.take(7);
        if (i + r > nl + nd) return false;
        while (r--) l[i++] = v;
      }
      if (!lit.make(l, nl) || !dist.make(l + nl, nd)) return false;
    }
    for (;;) {
      b.fill();   // 길이 · 거리 한 쌍이 48비트 이하
      int s = b.decode(lit);
      if (s < 0) return false;
      if (s < 256) { if (o == out.size() && (b.past() || !room(1))) return false; out[o++] = (uint8_t)s; continue; }
      if (s == 256) break;
      s -= 257;
      if (s > 28) return false;
      const size_t n = LB[s] + b.take(LX[s]);
      const int d = b.decode(dist);
      if (d < 0 || d > 29 || b.past()) return false;
      const size_t back = DB[d] + b.take(d < 4 ? 0 : (d >> 1) - 1);
      if (back > o || !room(n)) return false;
      uint8_t* to = out.data() + o;
      if (back >= n) std::memcpy(to, to - back, n); else for (size_t i = 0; i < n; i++) to[i] = to[i - back];
      o += n;
    }
    if (b.past()) return false;
  }
  out.resize(o);
  return true;
}

}  // namespace gz

/** gzip 이면 풀고, 아니면 그대로 복사. 깨졌으면 빈 벡터 */
inline std::vector<uint8_t> gunzipOrCopy(const uint8_t* in, size_t len, size_t limit = (size_t)256 << 20) {
  if (len < 2 || in[0] != 0x1f || in[1] != 0x8b) return std::vector<uint8_t>(in, in + len);
  if (len < 18 || in[2] != 8) return {};
  size_t at = 10;
  const uint8_t f = in[3];
  if (f & 4) { if (at + 2 > len) return {}; at += 2 + (size_t)(in[at] | (in[at + 1] << 8)); }
  for (int bit : { 8, 16 }) if (f & bit) { while (at < len && in[at]) at++; at++; }
  if (f & 2) at += 2;
  if (at + 8 > len) return {};
  uint32_t size;
  std::memcpy(&size, in + len - 4, 4);
  if (size > limit || size > (uint64_t)len * 1100) return {};
  std::vector<uint8_t> out(size);
  if (!gz::inflate(in + at, len - 8 - at, limit, out) || out.size() != size) return {};
  return out;
}

}  // namespace bake
