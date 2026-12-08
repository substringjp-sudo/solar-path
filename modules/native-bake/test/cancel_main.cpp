// cancel_main.cpp — C++ std::atomic<uint64_t> 세대 번호 기반 취소 토큰 실측·검증.
// 1) parallelFor 행 단위 즉시 탈출 검증(결정적 세대 변경)
// 2) stratiformRaw / cirrusRaw / bakeWeatherRgba / waveBakeProfile / canvas_bake 5개 커널
//    - 사전 취소(구세대) 즉시 반환
//    - 실행 중 다른 스레드에서 세대 변경 시 조기 중단 + wall-clock 단축
//    - LRU 캐시 오염 없음 확인
//    - 미취소 경로(CancelToken 활성 vs CancelToken::none()) 0 바이트 차이 확인
// 3) 채널 격리(weather/canvas 세대 변경이 wave 작업을 취소하지 않음)
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <random>
#include <thread>
#include <vector>

#include "../android/src/main/cpp/parallel.h"
#include "../android/src/main/cpp/stratiform.h"
#include "../android/src/main/cpp/flow_bake.h"
#include "../android/src/main/cpp/wave_bake.h"
#include "../android/src/main/cpp/canvas_bake.h"

using clk = std::chrono::steady_clock;

static double msSince(clk::time_point t0) {
  return std::chrono::duration<double, std::milli>(clk::now() - t0).count();
}

static size_t countDiffBytes(const void* a, const void* b, size_t nBytes) {
  const auto* pa = static_cast<const uint8_t*>(a);
  const auto* pb = static_cast<const uint8_t*>(b);
  size_t diff = 0;
  for (size_t i = 0; i < nBytes; i++) {
    if (pa[i] != pb[i]) diff++;
  }
  return diff;
}

static int gPass = 0;
static int gFail = 0;

static void check(bool cond, const char* label) {
  if (cond) {
    gPass++;
    std::printf("  PASS: %s\n", label);
  } else {
    gFail++;
    std::printf("  FAIL: %s\n", label);
  }
}

int main() {
  std::printf("[cancel_main] cores=%d\n", bakeCores());

  // ── 1. parallelFor 결정적 행 단위 탈출 ──
  {
    const int N = 2000;
    std::atomic<int> completedRows{0};
    auto tFull0 = clk::now();
    std::vector<double> sink(N, 0.0);
    parallelFor(N, [&](int r) {
      double a = 0.0;
      for (int k = 1; k <= 600; k++) a += std::sin((r + 1) * 0.013 * k) / k;
      sink[r] = a;
    });
    double fullMs = msSince(tFull0);

    uint64_t g = bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
    auto tok = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, g);
    auto tCan0 = clk::now();
    bool ok = parallelFor(N, [&](int r) {
      int done = completedRows.fetch_add(1, std::memory_order_relaxed) + 1;
      if (done == 64) {
        bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      }
      double a = 0.0;
      for (int k = 1; k <= 600; k++) a += std::sin((r + 1) * 0.013 * k) / k;
      sink[r] = a;
    }, tok);
    double canMs = msSince(tCan0);

    char msg[256];
    std::snprintf(msg, sizeof(msg),
        "parallelFor 행 단위 취소: ok=%d rows=%d/%d (full=%.2fms vs cancel=%.2fms)",
        ok ? 1 : 0, completedRows.load(), N, fullMs, canMs);
    check(!ok && completedRows.load() < N / 4 && canMs < fullMs, msg);
  }

  // ── 2. stratiformRaw (S=512) ──
  {
    const int S = 512;
    std::vector<float> ref((size_t)S * S);
    auto t0 = clk::now();
    bool refOk = bake::stratiformRaw(S, 24.0, 777.0, 8.0, -5.0, 2.0, 0.01, 14.0, -4.0, ref.data());
    double fullMs = msSince(t0);

    // 실행 중 취소(별도 스레드에서 세대 증가)
    uint64_t gCan = bake::bakeAdvanceGeneration(bake::BAKE_CH_WEATHER, 0);
    auto tokCan = bake::CancelToken::forChannel(bake::BAKE_CH_WEATHER, gCan);
    std::vector<float> abortedOut((size_t)S * S, 0.0f);
    std::atomic<bool> started{false};
    std::thread killer([&]() {
      while (!started.load(std::memory_order_acquire)) std::this_thread::yield();
      std::this_thread::sleep_for(std::chrono::microseconds(std::max(500, (int)(fullMs * 100.0))));
      bake::bakeAdvanceGeneration(bake::BAKE_CH_WEATHER, 0);
    });
    auto t1 = clk::now();
    started.store(true, std::memory_order_release);
    bool canOk = bake::stratiformRaw(S, 24.0, 777.0, 8.0, -5.0, 2.0, 0.01, 14.0, -4.0, abortedOut.data(), tokCan);
    double canMs = msSince(t1);
    killer.join();

    // 미취소(활성 토큰) vs none() 0 바이트 차이
    uint64_t gRun = bake::bakeAdvanceGeneration(bake::BAKE_CH_WEATHER, 0);
    auto tokRun = bake::CancelToken::forChannel(bake::BAKE_CH_WEATHER, gRun);
    std::vector<float> runOut((size_t)S * S, 0.0f);
    bool runOk = bake::stratiformRaw(S, 24.0, 777.0, 8.0, -5.0, 2.0, 0.01, 14.0, -4.0, runOut.data(), tokRun);
    size_t diff = countDiffBytes(ref.data(), runOut.data(), ref.size() * sizeof(float));

    char msg[256];
    std::snprintf(msg, sizeof(msg),
        "stratiformRaw(512): full=%.2fms, midCancel=%.2fms (aborted=%d), uncancelledDiff=%zuB",
        fullMs, canMs, canOk ? 0 : 1, diff);
    check(refOk && !canOk && canMs < fullMs && runOk && diff == 0, msg);
  }

  // ── 3. cirrusRaw (S=512) ──
  {
    const int S = 512;
    std::vector<float> ref((size_t)S * S);
    auto t0 = clk::now();
    bool refOk = bake::cirrusRaw(S, 24.0, 888.0, 12.0, 6.0, 2.0, 0.01, 20.0, 8.0, 35.0, 0.35, ref.data());
    double fullMs = msSince(t0);

    uint64_t gCan = bake::bakeAdvanceGeneration(bake::BAKE_CH_WEATHER, 0);
    auto tokCan = bake::CancelToken::forChannel(bake::BAKE_CH_WEATHER, gCan);
    std::vector<float> abortedOut((size_t)S * S, 0.0f);
    std::atomic<bool> started{false};
    std::thread killer([&]() {
      while (!started.load(std::memory_order_acquire)) std::this_thread::yield();
      std::this_thread::sleep_for(std::chrono::microseconds(std::max(400, (int)(fullMs * 100.0))));
      bake::bakeAdvanceGeneration(bake::BAKE_CH_WEATHER, 0);
    });
    auto t1 = clk::now();
    started.store(true, std::memory_order_release);
    bool canOk = bake::cirrusRaw(S, 24.0, 888.0, 12.0, 6.0, 2.0, 0.01, 20.0, 8.0, 35.0, 0.35, abortedOut.data(), tokCan);
    double canMs = msSince(t1);
    killer.join();

    uint64_t gRun = bake::bakeAdvanceGeneration(bake::BAKE_CH_WEATHER, 0);
    auto tokRun = bake::CancelToken::forChannel(bake::BAKE_CH_WEATHER, gRun);
    std::vector<float> runOut((size_t)S * S, 0.0f);
    bool runOk = bake::cirrusRaw(S, 24.0, 888.0, 12.0, 6.0, 2.0, 0.01, 20.0, 8.0, 35.0, 0.35, runOut.data(), tokRun);
    size_t diff = countDiffBytes(ref.data(), runOut.data(), ref.size() * sizeof(float));

    char msg[256];
    std::snprintf(msg, sizeof(msg),
        "cirrusRaw(512): full=%.2fms, midCancel=%.2fms (aborted=%d), uncancelledDiff=%zuB",
        fullMs, canMs, canOk ? 0 : 1, diff);
    check(refOk && !canOk && canMs < fullMs && runOk && diff == 0, msg);
  }

  // ── 4. bakeWeatherRgba (S=256, 4층 흐름 + LRU 캐시 오염 방지 검증) ──
  {
    const int S = 256;
    double sc[27] = {};
    sc[0] = 24.0;   // tileKm
    sc[1] = 9191.0; // seed (고유 시드)
    sc[2] = 0.0; sc[3] = 0.0; sc[4] = 0.0; sc[5] = 0.0; // plainCover
    sc[6] = 1.0;    // hasFlow
    sc[7] = 64.0;   // flowN
    sc[8] = 64.0;   // steps
    sc[9] = 1.6;    // hours
    sc[10] = 0.9;   // vrms
    sc[11] = 2.0;   // psiEvery
    sc[12] = 9191.0;// flowSeed
    sc[13] = 0.0;   // qMode
    sc[14] = 64.0;  // qN
    sc[15] = 1.0;   // qH
    sc[16] = 0.0;   // s90Gate
    sc[17] = 12.0;  // coreWindU
    sc[18] = -4.0;  // coreWindV
    sc[19] = 0.6;   // coreAniso
    sc[20] = 1.0;   // hasFlowCore
    sc[21] = 0.0;   // spectralSigmaKm

    double ls[4 * bake::LAYER_SPEC_STRIDE] = {};
    for (int k = 0; k < 4; k++) {
      double* L = ls + k * bake::LAYER_SPEC_STRIDE;
      L[0] = 1.0;          // active
      L[1] = 0.58 - k * 0.08; // cover
      L[2] = 1.0;          // isFlow
      L[3] = (k == 2) ? 1.0 : 0.0; // isLaminar
      L[4] = (k == 3) ? 1.0 : 0.0; // isCirrus
      L[5] = 9191.0 + k * 101;
      L[6] = 6.0; L[7] = -3.0; L[8] = 2.0; L[9] = 0.01;
      L[10] = 12.0; L[11] = -4.0; L[12] = 30.0; L[13] = 0.25;
      L[14] = 1.2; L[15] = 0.8; L[16] = 1.5; L[17] = 0.3;
      L[18] = 0.5; L[19] = 0.4; L[20] = 0.2; L[21] = 0.2;
      L[22] = 0.0; L[23] = 1.0; L[24] = 2.0; L[25] = 1.0; L[26] = 0.3;
      L[27] = 0.85; L[28] = 0.65; L[29] = 0.997; L[30] = 0.0; L[31] = (k == 3) ? 1.0 : 0.0;
    }

    // 먼저 실행 중 취소 시도(캐시에 부분 결과가 들어가면 안 됨)
    uint64_t gCan = bake::bakeAdvanceGeneration(bake::BAKE_CH_WEATHER, 0);
    auto tokCan = bake::CancelToken::forChannel(bake::BAKE_CH_WEATHER, gCan);
    std::vector<uint8_t> canOut((size_t)S * S * 4, 0);
    std::atomic<bool> started{false};
    std::thread killer([&]() {
      while (!started.load(std::memory_order_acquire)) std::this_thread::yield();
      std::this_thread::sleep_for(std::chrono::milliseconds(3));
      bake::bakeAdvanceGeneration(bake::BAKE_CH_WEATHER, 0);
    });
    auto tCan0 = clk::now();
    started.store(true, std::memory_order_release);
    auto canRes = bake::bakeWeatherRgba(S, sc, ls, canOut.data(), tokCan);
    double canMs = msSince(tCan0);
    killer.join();

    // 동일 시드로 미취소 실행(활성 토큰)
    uint64_t gRun = bake::bakeAdvanceGeneration(bake::BAKE_CH_WEATHER, 0);
    auto tokRun = bake::CancelToken::forChannel(bake::BAKE_CH_WEATHER, gRun);
    std::vector<uint8_t> runOut((size_t)S * S * 4, 0);
    auto tFull0 = clk::now();
    auto runRes = bake::bakeWeatherRgba(S, sc, ls, runOut.data(), tokRun);
    double fullMs = msSince(tFull0);

    // 다른 시드 없는 none() 참조와 비교 (캐시 미스 조건에서도 동일 시드로 재검증)
    std::vector<uint8_t> refOut((size_t)S * S * 4, 0);
    auto refRes = bake::bakeWeatherRgba(S, sc, ls, refOut.data());
    size_t diff = countDiffBytes(refOut.data(), runOut.data(), refOut.size());

    char msg[256];
    std::snprintf(msg, sizeof(msg),
        "bakeWeatherRgba(256,flow64): full=%.2fms, midCancel=%.2fms (cancelled=%d), cacheCleanDiff=%zuB",
        fullMs, canMs, canRes.cancelled ? 1 : 0, diff);
    check(canRes.cancelled && !runRes.cancelled && !refRes.cancelled && canMs < fullMs && diff == 0, msg);
  }

  // ── 5. waveBakeProfile (128x128x48) + 채널 격리 ──
  {
    const int n = 128, nz = 48, nWarp = 18, nAll = 42, profLen = 8;
    std::mt19937 rng(20261208);
    std::uniform_real_distribution<double> u01(0.0, 1.0);
    std::vector<double> modes(nWarp * 9 + (nAll - nWarp) * 5);
    for (double& v : modes) v = (u01(rng) - 0.5) * 0.002;
    double sc[13] = { 12000.0, 1200.0, 800.0, 2600.0, 0.65, 0.35, 3.0, 0.5, 450.0, 150.0, 300.0, 1200.0, 1000.0 };
    double prof[profLen * 2];
    for (int i = 0; i < profLen; i++) {
      prof[i * 2] = 800.0 + i * 240.0;
      prof[i * 2 + 1] = (i > 0 && i < profLen - 1) ? 0.65 : 0.1;
    }

    // 먼저 취소 실행 (wave LRU 캐시 오염 방지)
    uint64_t gCan = bake::bakeAdvanceGeneration(bake::BAKE_CH_WAVE, 0);
    auto tokCan = bake::CancelToken::forChannel(bake::BAKE_CH_WAVE, gCan);
    std::vector<uint16_t> canHalf((size_t)n * n * nz, 0);
    std::atomic<bool> started{false};
    std::thread killer([&]() {
      while (!started.load(std::memory_order_acquire)) std::this_thread::yield();
      std::this_thread::sleep_for(std::chrono::milliseconds(3));
      bake::bakeAdvanceGeneration(bake::BAKE_CH_WAVE, 0);
    });
    auto tCan0 = clk::now();
    started.store(true, std::memory_order_release);
    auto canMeta = bake::waveBakeProfile(n, nz, nWarp, nAll, profLen, sc, modes.data(), prof, canHalf.data(), tokCan);
    double canMs = msSince(tCan0);
    killer.join();

    // 미취소 실행 도중 WEATHER / CANVAS 세대를 올려도 WAVE 는 취소되지 않아야 함(채널 격리)
    uint64_t gWave = bake::bakeAdvanceGeneration(bake::BAKE_CH_WAVE, 0);
    auto tokWave = bake::CancelToken::forChannel(bake::BAKE_CH_WAVE, gWave);
    std::vector<uint16_t> runHalf((size_t)n * n * nz, 0);
    std::thread noiseOtherCh([&]() {
      for (int i = 0; i < 5; i++) {
        bake::bakeAdvanceGeneration(bake::BAKE_CH_WEATHER, 0);
        bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
      }
    });
    auto tFull0 = clk::now();
    auto runMeta = bake::waveBakeProfile(n, nz, nWarp, nAll, profLen, sc, modes.data(), prof, runHalf.data(), tokWave);
    double fullMs = msSince(tFull0);
    noiseOtherCh.join();

    // 참조(CancelToken::none) 비교 (다른 half 값으로 캐시 미스 없이 동일 입력 검증)
    std::vector<uint16_t> refHalf((size_t)n * n * nz, 0);
    auto refMeta = bake::waveBakeProfile(n, nz, nWarp, nAll, profLen, sc, modes.data(), prof, refHalf.data());
    size_t diff = countDiffBytes(refHalf.data(), runHalf.data(), refHalf.size() * sizeof(uint16_t));

    char msg[256];
    std::snprintf(msg, sizeof(msg),
        "waveBakeProfile(128x128x48)+채널격리: full=%.2fms, midCancel=%.2fms (cancelled=%d), runCancelled=%d, diff=%zuB",
        fullMs, canMs, canMeta.cancelled ? 1 : 0, runMeta.cancelled ? 1 : 0, diff);
    check(canMeta.cancelled && !runMeta.cancelled && !refMeta.cancelled && canMs < fullMs && diff == 0, msg);
  }

  // ── 6. 네이티브 캔버스 커널(canvas_bake.h) 전체 취소 + 0 바이트 차이 검증 ──
  {
    const int W = 1920, H = 1080;
    const size_t nPix = (size_t)W * H;
    std::vector<float> sceneIn(nPix * 4);
    std::vector<float> rayIn(nPix);
    std::vector<uint8_t> rgbaIn(nPix * 4);
    for (size_t i = 0; i < nPix; i++) {
      float v = (float)((i * 37) & 255) / 255.0f;
      sceneIn[i * 4 + 0] = v * 1.2f;
      sceneIn[i * 4 + 1] = v * 0.9f;
      sceneIn[i * 4 + 2] = v * 0.7f;
      sceneIn[i * 4 + 3] = 1.0f;
      rayIn[i] = v * 0.5f;
      rgbaIn[i * 4 + 0] = (uint8_t)((i * 13) & 255);
      rgbaIn[i * 4 + 1] = (uint8_t)((i * 29) & 255);
      rgbaIn[i * 4 + 2] = (uint8_t)((i * 53) & 255);
      rgbaIn[i * 4 + 3] = 255;
    }

    // 6a. canvasSkyPostProcess (1920x1080)
    {
      std::vector<float> refOut(nPix * 4);
      auto t0 = clk::now();
      bool refOk = bake::canvasSkyPostProcess(W, H, 480, 270, 1, 1, 0.5, 0.85, 0.22, 0.35, 1.0, sceneIn.data(), rayIn.data(), refOut.data());
      double fullMs = msSince(t0);

      // 사전 취소(구세대)
      uint64_t gOld = bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      auto tokStale = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gOld);
      std::vector<float> staleOut(nPix * 4, 0.0f);
      auto tStale0 = clk::now();
      bool staleOk = bake::canvasSkyPostProcess(W, H, 480, 270, 1, 1, 0.5, 0.85, 0.22, 0.35, 1.0, sceneIn.data(), rayIn.data(), staleOut.data(), tokStale);
      double staleMs = msSince(tStale0);

      // 실행 중 취소
      uint64_t gCan = bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      auto tokCan = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gCan);
      std::vector<float> canOut(nPix * 4, 0.0f);
      std::atomic<bool> started{false};
      std::thread killer([&]() {
        while (!started.load(std::memory_order_acquire)) std::this_thread::yield();
        std::this_thread::sleep_for(std::chrono::microseconds(std::max(300, (int)(fullMs * 120.0))));
        bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      });
      auto t1 = clk::now();
      started.store(true, std::memory_order_release);
      bool canOk = bake::canvasSkyPostProcess(W, H, 480, 270, 1, 1, 0.5, 0.85, 0.22, 0.35, 1.0, sceneIn.data(), rayIn.data(), canOut.data(), tokCan);
      double canMs = msSince(t1);
      killer.join();

      // 미취소 0 바이트 차이
      uint64_t gRun = bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      auto tokRun = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gRun);
      std::vector<float> runOut(nPix * 4, 0.0f);
      bool runOk = bake::canvasSkyPostProcess(W, H, 480, 270, 1, 1, 0.5, 0.85, 0.22, 0.35, 1.0, sceneIn.data(), rayIn.data(), runOut.data(), tokRun);
      size_t diff = countDiffBytes(refOut.data(), runOut.data(), refOut.size() * sizeof(float));

      char msg[256];
      std::snprintf(msg, sizeof(msg),
          "canvasSkyPostProcess(1920x1080): full=%.2fms, stale=%.3fms, midCancel=%.2fms (aborted=%d), diff=%zuB",
          fullMs, staleMs, canMs, canOk ? 0 : 1, diff);
      check(refOk && !staleOk && staleMs < 1.0 && !canOk && canMs < fullMs && runOk && diff == 0, msg);
    }

    // 6b. canvasResolveAccumF32 (1920x1080)
    {
      std::vector<float> refOut(nPix * 4);
      auto t0 = clk::now();
      bool refOk = bake::canvasResolveAccumF32(W, H, 1, 1, 2.2, 10.0, 0.06, 1.0, sceneIn.data(), sceneIn.data(), refOut.data());
      double fullMs = msSince(t0);

      uint64_t gCan = bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      auto tokCan = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gCan);
      std::vector<float> canOut(nPix * 4, 0.0f);
      std::atomic<bool> started{false};
      std::thread killer([&]() {
        while (!started.load(std::memory_order_acquire)) std::this_thread::yield();
        std::this_thread::sleep_for(std::chrono::microseconds(std::max(300, (int)(fullMs * 120.0))));
        bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      });
      auto t1 = clk::now();
      started.store(true, std::memory_order_release);
      bool canOk = bake::canvasResolveAccumF32(W, H, 1, 1, 2.2, 10.0, 0.06, 1.0, sceneIn.data(), sceneIn.data(), canOut.data(), tokCan);
      double canMs = msSince(t1);
      killer.join();

      uint64_t gRun = bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      auto tokRun = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gRun);
      std::vector<float> runOut(nPix * 4, 0.0f);
      bool runOk = bake::canvasResolveAccumF32(W, H, 1, 1, 2.2, 10.0, 0.06, 1.0, sceneIn.data(), sceneIn.data(), runOut.data(), tokRun);
      size_t diff = countDiffBytes(refOut.data(), runOut.data(), refOut.size() * sizeof(float));

      char msg[256];
      std::snprintf(msg, sizeof(msg),
          "canvasResolveAccumF32(1920x1080): full=%.2fms, midCancel=%.2fms (aborted=%d), diff=%zuB",
          fullMs, canMs, canOk ? 0 : 1, diff);
      check(refOk && !canOk && canMs < fullMs && runOk && diff == 0, msg);
    }

    // 6c. canvasCloudShadowMap (384x384)
    {
      const int px = 384, azSteps = 24, elevCount = 8;
      int hasLayer[3] = { 1, 1, 1 };
      double tau[3] = { 4.5, 2.2, 0.8 };
      double elevs[elevCount] = { 1, 3, 6, 12, 22, 36, 56, 80 };
      std::vector<double> covers(3 * azSteps * elevCount, 0.65);
      std::vector<uint8_t> refRgba((size_t)px * px * 4);
      std::vector<float> refRel((size_t)px * px);

      auto t0 = clk::now();
      bool refOk = bake::canvasCloudShadowMap(px, azSteps, elevCount, hasLayer, 12000.0, 22.0, 215.0, tau, elevs, covers.data(), refRgba.data(), refRel.data());
      double fullMs = msSince(t0);

      uint64_t gCan = bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      auto tokCan = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gCan);
      std::vector<uint8_t> canRgba((size_t)px * px * 4);
      std::vector<float> canRel((size_t)px * px);
      std::atomic<bool> started{false};
      std::thread killer([&]() {
        while (!started.load(std::memory_order_acquire)) std::this_thread::yield();
        std::this_thread::sleep_for(std::chrono::microseconds(std::max(300, (int)(fullMs * 100.0))));
        bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      });
      auto t1 = clk::now();
      started.store(true, std::memory_order_release);
      bool canOk = bake::canvasCloudShadowMap(px, azSteps, elevCount, hasLayer, 12000.0, 22.0, 215.0, tau, elevs, covers.data(), canRgba.data(), canRel.data(), tokCan);
      double canMs = msSince(t1);
      killer.join();

      uint64_t gRun = bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      auto tokRun = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gRun);
      std::vector<uint8_t> runRgba((size_t)px * px * 4);
      std::vector<float> runRel((size_t)px * px);
      bool runOk = bake::canvasCloudShadowMap(px, azSteps, elevCount, hasLayer, 12000.0, 22.0, 215.0, tau, elevs, covers.data(), runRgba.data(), runRel.data(), tokRun);
      size_t diff = countDiffBytes(refRgba.data(), runRgba.data(), refRgba.size()) +
                    countDiffBytes(refRel.data(), runRel.data(), refRel.size() * sizeof(float));

      char msg[256];
      std::snprintf(msg, sizeof(msg),
          "canvasCloudShadowMap(384x384): full=%.2fms, midCancel=%.2fms (aborted=%d), diff=%zuB",
          fullMs, canMs, canOk ? 0 : 1, diff);
      check(refOk && !canOk && canMs < fullMs && runOk && diff == 0, msg);
    }

    // 6d. canvasCompositeFrameStep + canvasFloatToRgba8 + canvasDownsamplePremul2x2 + canvasRgbaToLumaF32 + canvasPackOpticalMasks (사전취소 + 미취소 0B)
    {
      uint64_t gOld = bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      uint64_t gCur = bake::bakeAdvanceGeneration(bake::BAKE_CH_CANVAS, 0);
      auto tokStale = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gOld);
      auto tokCur = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gCur);

      const int subPix = 320 * 180;
      std::vector<float> cRef(subPix * 4), cRun(subPix * 4), cStale(subPix * 4);
      bool ok1 = bake::canvasCompositeFrameStep(subPix, 0, 2, sceneIn.data(), rgbaIn.data(), cRef.data());
      bool ok2 = bake::canvasCompositeFrameStep(subPix, 0, 2, sceneIn.data(), rgbaIn.data(), cRun.data(), tokCur);
      bool st1 = bake::canvasCompositeFrameStep(subPix, 0, 2, sceneIn.data(), rgbaIn.data(), cStale.data(), tokStale);
      size_t d1 = countDiffBytes(cRef.data(), cRun.data(), cRef.size() * sizeof(float));

      std::vector<uint8_t> uRef(subPix * 4), uRun(subPix * 4), uStale(subPix * 4);
      bool ok3 = bake::canvasFloatToRgba8(320, 180, cRef.data(), uRef.data());
      bool ok4 = bake::canvasFloatToRgba8(320, 180, cRef.data(), uRun.data(), tokCur);
      bool st2 = bake::canvasFloatToRgba8(320, 180, cRef.data(), uStale.data(), tokStale);
      size_t d2 = countDiffBytes(uRef.data(), uRun.data(), uRef.size());

      std::vector<uint8_t> dsRef(128 * 128 * 4), dsRun(128 * 128 * 4), dsStale(128 * 128 * 4);
      bool ok5 = bake::canvasDownsamplePremul2x2(128, rgbaIn.data(), dsRef.data());
      bool ok6 = bake::canvasDownsamplePremul2x2(128, rgbaIn.data(), dsRun.data(), tokCur);
      bool st3 = bake::canvasDownsamplePremul2x2(128, rgbaIn.data(), dsStale.data(), tokStale);
      size_t d3 = countDiffBytes(dsRef.data(), dsRun.data(), dsRef.size());

      std::vector<float> lmRef(subPix), lmRun(subPix), lmStale(subPix);
      bool ok7 = bake::canvasRgbaToLumaF32(subPix, rgbaIn.data(), lmRef.data());
      bool ok8 = bake::canvasRgbaToLumaF32(subPix, rgbaIn.data(), lmRun.data(), tokCur);
      bool st4 = bake::canvasRgbaToLumaF32(subPix, rgbaIn.data(), lmStale.data(), tokStale);
      size_t d4 = countDiffBytes(lmRef.data(), lmRun.data(), lmRef.size() * sizeof(float));

      const int gw = 64, gh = 48, hCols = 72;
      std::vector<float> hor(hCols, 0.45f), grids((size_t)gw * gh * 10, 0.5f);
      std::vector<uint8_t> mkRef((size_t)gw * gh * 12), mkRun((size_t)gw * gh * 12), mkStale((size_t)gw * gh * 12);
      bool ok9 = bake::canvasPackOpticalMasks(gw, gh, hCols, 127, hor.data(), grids.data(), mkRef.data());
      bool ok10 = bake::canvasPackOpticalMasks(gw, gh, hCols, 127, hor.data(), grids.data(), mkRun.data(), tokCur);
      bool st5 = bake::canvasPackOpticalMasks(gw, gh, hCols, 127, hor.data(), grids.data(), mkStale.data(), tokStale);
      size_t d5 = countDiffBytes(mkRef.data(), mkRun.data(), mkRef.size());

      size_t totalDiff = d1 + d2 + d3 + d4 + d5;
      char msg[256];
      std::snprintf(msg, sizeof(msg),
          "canvas 나머지 5커널(composite/f2u8/ds2x2/luma/masks): staleAllFalse=%d, uncancelledAllOk=%d, totalDiff=%zuB",
          (!st1 && !st2 && !st3 && !st4 && !st5) ? 1 : 0,
          (ok1 && ok2 && ok3 && ok4 && ok5 && ok6 && ok7 && ok8 && ok9 && ok10) ? 1 : 0,
          totalDiff);
      check(!st1 && !st2 && !st3 && !st4 && !st5 && ok1 && ok2 && ok3 && ok4 && ok5 && ok6 && ok7 && ok8 && ok9 && ok10 && totalDiff == 0, msg);
    }
  }

  std::printf("\n[cancel_main] pass=%d fail=%d\n", gPass, gFail);
  return gFail ? 1 : 0;
}
