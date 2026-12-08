// 간단한 병렬 반복 — 행(또는 덩어리) 단위로 코어 수만큼 스레드에 나눠 돕니다.
// 결과는 스레드 수와 무관해야 하므로, 각 반복은 서로 다른 출력 칸만 쓰고 순서에 의존하지 않아야 합니다.
#pragma once
#include <algorithm>
#include <atomic>
#include <functional>
#include <thread>
#include <vector>

inline int bakeCores() {
#if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)
  return 1;
#else
  unsigned n = std::thread::hardware_concurrency();
  return n == 0 ? 4 : (int)std::min(n, 8u);
#endif
}

inline void parallelFor(int n, const std::function<void(int)>& body, int threads = 0) {
#if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)
  (void)threads;
  for (int i = 0; i < n; i++) body(i);
#else
  if (threads <= 0) threads = bakeCores();
  threads = std::min(threads, n);
  if (threads <= 1) { for (int i = 0; i < n; i++) body(i); return; }
  std::atomic<int> next{0};
  auto worker = [&]() { for (;;) { int i = next.fetch_add(1); if (i >= n) break; body(i); } };
  std::vector<std::thread> pool;
  pool.reserve(threads - 1);
  for (int t = 1; t < threads; t++) pool.emplace_back(worker);
  worker();
  for (auto& th : pool) th.join();
#endif
}
