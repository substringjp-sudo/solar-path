// 전지구 구면 Barnes 2-pass 운량 굽기(global_cloud_bake.h) 단위 테스트 및 벤치마크.
// 빌드·실행: clang++ -O3 -std=c++17 -pthread modules/native-bake/test/global_cloud_main.cpp -o /tmp/test_global_cloud && /tmp/test_global_cloud
#include <cassert>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <vector>
#include "../android/src/main/cpp/global_cloud_bake.h"

int main() {
  constexpr int W = 128;
  constexpr int H = 64;
  constexpr double kLat[7] = { -75, -50, -25, 0, 25, 50, 75 };
  constexpr double kLon[12] = { -165, -135, -105, -75, -45, -15, 15, 45, 75, 105, 135, 165 };

  // 1) 상수장 보존 검증
  std::vector<double> constSamples;
  for (double lat : kLat) {
    for (double lon : kLon) {
      constSamples.push_back(lat);
      constSamples.push_back(lon);
      constSamples.push_back(0.2);
      constSamples.push_back(0.5);
      constSamples.push_back(0.8);
      constSamples.push_back(0.9);
    }
  }
  std::vector<uint8_t> out((size_t)W * H * 4);
  bool ok = bake::bakeGlobalCloudGridRgba(W, H, 84, 22.0, 0.35, constSamples.data(), out.data());
  assert(ok);
  const int expRgba[4] = { 51, 128, 204, 230 };
  for (int i = 0; i < W * H; i++) {
    for (int c = 0; c < 4; c++) {
      int diff = std::abs((int)out[i * 4 + c] - expRgba[c]);
      assert(diff <= 1);
    }
  }

  // 2) ±180° 날짜변경선 연속성 검증 (경도 +179° 적도 임펄스)
  std::vector<double> wrapSamples = constSamples;
  for (int i = 0; i < 84; i++) {
    wrapSamples[i * 6 + 2] = 0.0;
    wrapSamples[i * 6 + 3] = 0.0;
    wrapSamples[i * 6 + 4] = 0.0;
    wrapSamples[i * 6 + 5] = 0.0;
  }
  // +165° 및 -165° 적도(lat=0) 근처에 고운량 배치
  wrapSamples.push_back(0.0); wrapSamples.push_back(179.0);
  wrapSamples.push_back(1.0); wrapSamples.push_back(1.0);
  wrapSamples.push_back(1.0); wrapSamples.push_back(1.0);
  ok = bake::bakeGlobalCloudGridRgba(W, H, 85, 22.0, 0.35, wrapSamples.data(), out.data());
  assert(ok);
  int eqRow = H / 2;
  uint8_t leftEdge = out[(eqRow * W + 0) * 4 + 3];
  uint8_t rightEdge = out[(eqRow * W + (W - 1)) * 4 + 3];
  assert(leftEdge > 100 && rightEdge > 100);
  assert(std::abs((int)leftEdge - (int)rightEdge) <= 12);

  // 3) 극지방 연속성 검증 (북위 85° 임펄스 → 최상단 행 전체가 균일하게 반응)
  std::vector<double> poleSamples(84 * 6, 0.0);
  int idx = 0;
  for (double lat : kLat) {
    for (double lon : kLon) {
      poleSamples[idx * 6 + 0] = lat;
      poleSamples[idx * 6 + 1] = lon;
      idx++;
    }
  }
  poleSamples.push_back(90.0); poleSamples.push_back(0.0);
  poleSamples.push_back(0.9); poleSamples.push_back(0.9);
  poleSamples.push_back(0.9); poleSamples.push_back(0.9);
  ok = bake::bakeGlobalCloudGridRgba(W, H, 85, 22.0, 0.35, poleSamples.data(), out.data());
  assert(ok);
  int minPole = 255, maxPole = 0;
  for (int ix = 0; ix < W; ix++) {
    int v = out[ix * 4 + 3];
    if (v < minPole) minPole = v;
    if (v > maxPole) maxPole = v;
  }
  assert(minPole > 30 && (maxPole - minPole) <= 2);

  // 4) 합성 기상장 84점 정확도 + 벤치마크
  std::vector<double> synSamples;
  synSamples.reserve(84 * 6);
  for (double lat : kLat) {
    for (double lon : kLon) {
      double f = 0.5 + 0.45 * std::sin(lat * 0.05) * std::cos(lon * 0.03);
      synSamples.push_back(lat);
      synSamples.push_back(lon);
      synSamples.push_back(f * 0.7);
      synSamples.push_back(f * 0.85);
      synSamples.push_back(f * 0.6);
      synSamples.push_back(f);
    }
  }
  auto t0 = std::chrono::steady_clock::now();
  constexpr int kRuns = 20;
  for (int r = 0; r < kRuns; r++) {
    ok = bake::bakeGlobalCloudGridRgba(W, H, 84, 18.0, 0.25, synSamples.data(), out.data());
    assert(ok);
  }
  auto t1 = std::chrono::steady_clock::now();
  double avgMs = std::chrono::duration<double, std::milli>(t1 - t0).count() / kRuns;

  // 샘플 지점 근방 복원 오차 확인
  double maxErr = 0.0, sqSum = 0.0;
  for (int i = 0; i < 84; i++) {
    double lat = synSamples[i * 6 + 0];
    double lon = synSamples[i * 6 + 1];
    double expected = synSamples[i * 6 + 5];
    int ix = std::max(0, std::min(W - 1, (int)std::floor(((lon + 180.0) / 360.0) * W)));
    int iy = std::max(0, std::min(H - 1, (int)std::floor(((90.0 - lat) / 180.0) * H)));
    double got = out[(iy * W + ix) * 4 + 3] / 255.0;
    double err = std::abs(got - expected);
    if (err > maxErr) maxErr = err;
    sqSum += err * err;
  }
  double rmsErr = std::sqrt(sqSum / 84.0);
  std::printf("PASS global_cloud_bake: 128x64x84 avg=%.2f ms, rmsErr=%.4f, maxSampleErr=%.4f, wrapEdge=(%u,%u), poleRange=[%d,%d]\n",
      avgMs, rmsErr, maxErr, (unsigned)leftEdge, (unsigned)rightEdge, minPole, maxPole);
  assert(rmsErr < 0.05 && maxErr < 0.14);
  return 0;
}
