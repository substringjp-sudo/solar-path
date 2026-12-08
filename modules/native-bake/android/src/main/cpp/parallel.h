// 간단한 병렬 반복 + 세대 번호 기반 취소 토큰 — 행(또는 덩어리) 단위로 코어 수만큼 스레드에 나눠 돕니다.
// 결과는 스레드 수와 무관해야 하므로, 각 반복은 서로 다른 출력 칸만 쓰고 순서에 의존하지 않아야 합니다.
// 취소 토큰(std::atomic<uint64_t>)의 세대가 바뀌면 각 워커는 즉시 다음 행을 포기하고 빠져나옵니다.
#pragma once
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <functional>
#include <thread>
#include <vector>

namespace bake {

enum BakeChannel : int {
  BAKE_CH_WEATHER = 0,   // stratiform, cirrus, bakeWeather
  BAKE_CH_WAVE = 1,      // wave, waveBakeProfile
  BAKE_CH_CANVAS = 2,    // canvasCompositeFrame, canvasResolveAccum, canvasSkyPost, canvasDownsample2x2, canvasCloudShadow, canvasRgbaToLuma, canvasPackOpticalMasks
  BAKE_CH_BUILDINGS = 3, // buildBuildings
  BAKE_CH_DEM = 4,       // flattenDemPatch
  BAKE_CH_URBAN = 5,     // rasterizeUrbanMask
  BAKE_CH_COUNT = 6
};

inline std::atomic<uint64_t>* bakeGenSlots() {
  static std::atomic<uint64_t> slots[BAKE_CH_COUNT] = { {0}, {0}, {0}, {0}, {0}, {0} };
  return slots;
}

inline uint64_t bakeGetGeneration(int channel) noexcept {
  if (channel < 0 || channel >= BAKE_CH_COUNT) return 0;
  return bakeGenSlots()[channel].load(std::memory_order_acquire);
}

// 세대 번호를 단조 증가시킵니다.
// - reqGen > 0: atomic max(cur, reqGen) 후 현재 값을 반환 (반환값 > reqGen 이면 이미 구세대).
// - reqGen == 0: 현재 값을 +1 증가시켜 새 세대를 반환.
// - channel < 0: 모든 채널에 적용하고 채널 0 세대를 반환.
inline uint64_t bakeAdvanceGeneration(int channel, uint64_t reqGen = 0) noexcept {
  auto advanceOne = [reqGen](std::atomic<uint64_t>& slot) -> uint64_t {
    if (reqGen == 0) {
      return slot.fetch_add(1, std::memory_order_acq_rel) + 1;
    }
    uint64_t cur = slot.load(std::memory_order_acquire);
    while (cur < reqGen) {
      if (slot.compare_exchange_weak(cur, reqGen, std::memory_order_acq_rel, std::memory_order_acquire)) {
        return reqGen;
      }
    }
    return cur;
  };
  if (channel < 0) {
    uint64_t first = 0;
    for (int ch = 0; ch < BAKE_CH_COUNT; ch++) {
      uint64_t g = advanceOne(bakeGenSlots()[ch]);
      if (ch == 0) first = g;
    }
    return first;
  }
  if (channel >= BAKE_CH_COUNT) return 0;
  return advanceOne(bakeGenSlots()[channel]);
}

inline uint64_t bakeCancelChannel(int channel) noexcept {
  return bakeAdvanceGeneration(channel, 0);
}

struct CancelToken {
  const std::atomic<uint64_t>* counter = nullptr;
  uint64_t expected = 0;

  inline bool isCancelled() const noexcept {
    return counter != nullptr && counter->load(std::memory_order_relaxed) != expected;
  }

  static inline CancelToken none() noexcept { return { nullptr, 0 }; }

  static inline CancelToken fromAtomic(const std::atomic<uint64_t>* counterPtr, uint64_t expectedGen) noexcept {
    if (!counterPtr || expectedGen == 0) return none();
    return { counterPtr, expectedGen };
  }

  static inline CancelToken forChannel(int channel, uint64_t expectedGen) noexcept {
    if (channel < 0 || channel >= BAKE_CH_COUNT || expectedGen == 0) return none();
    return { &bakeGenSlots()[channel], expectedGen };
  }
};

} // namespace bake

inline int bakeCores() {
#if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)
  return 1;
#else
  unsigned n = std::thread::hardware_concurrency();
  return n == 0 ? 4 : (int)std::min(n, 8u);
#endif
}

// 취소 토큰을 지원하는 병렬 행 루프. 모든 행을 완료하면 true, 세대 변경으로 조기 종료하면 false.
inline bool parallelFor(
    int n,
    const std::function<void(int)>& body,
    const bake::CancelToken& cancel,
    int threads = 0) {
  if (n <= 0) return !cancel.isCancelled();
  if (cancel.isCancelled()) return false;
#if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)
  (void)threads;
  for (int i = 0; i < n; i++) {
    if (cancel.isCancelled()) return false;
    body(i);
  }
  return !cancel.isCancelled();
#else
  if (threads <= 0) threads = bakeCores();
  threads = std::min(threads, n);
  if (threads <= 1) {
    for (int i = 0; i < n; i++) {
      if (cancel.isCancelled()) return false;
      body(i);
    }
    return !cancel.isCancelled();
  }
  std::atomic<int> next{0};
  auto worker = [&]() {
    for (;;) {
      if (cancel.isCancelled()) break;
      int i = next.fetch_add(1, std::memory_order_relaxed);
      if (i >= n) break;
      if (cancel.isCancelled()) break;
      body(i);
    }
  };
  std::vector<std::thread> pool;
  pool.reserve(threads - 1);
  for (int t = 1; t < threads; t++) pool.emplace_back(worker);
  worker();
  for (auto& th : pool) th.join();
  return !cancel.isCancelled();
#endif
}

inline void parallelFor(int n, const std::function<void(int)>& body, int threads = 0) {
  (void)parallelFor(n, body, bake::CancelToken::none(), threads);
}
