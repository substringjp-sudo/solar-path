#include <cassert>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <vector>
#include "../android/src/main/cpp/regional_terrain_bake.h"

static void encodeTerrarium(double elevM, uint8_t* px) {
  double v = elevM + 32768.0;
  if (v < 0.0) v = 0.0;
  if (v > 65535.996) v = 65535.996;
  int r = (int)std::floor(v / 256.0);
  double rem = v - r * 256.0;
  int g = (int)std::floor(rem);
  int b = (int)std::round((rem - g) * 256.0);
  if (b >= 256) { b = 0; g++; }
  if (g >= 256) { g = 0; r++; }
  px[0] = (uint8_t)r;
  px[1] = (uint8_t)g;
  px[2] = (uint8_t)b;
  px[3] = 255;
}

int main() {
  const int demW = 256, demH = 256;
  std::vector<uint8_t> dem((size_t)demW * demH * 4, 0);

  // 합성 지형: 중앙에 높이 2000m 원추형 산 + 서쪽 바다(-100m)
  for (int y = 0; y < demH; y++) {
    double v = (double)y / (demH - 1);
    for (int x = 0; x < demW; x++) {
      double u = (double)x / (demW - 1);
      double dx = u - 0.5, dy = v - 0.5;
      double r = std::sqrt(dx * dx + dy * dy);
      double elevM = u < 0.2 ? -100.0 : 2000.0 * std::exp(-r * r * 35.0);
      encodeTerrarium(elevM, &dem[((size_t)y * demW + x) * 4]);
    }
  }

  const int gridW = 96, gridH = 96;
  const size_t vertCount = (size_t)gridW * gridH;
  std::vector<float> out(vertCount * 9, 0.0f);

  // Warmup + timing
  bool ok = bake::buildRegionalTerrainMeshCpp(gridW, gridH, 300.0, 8.0, 1.0, demW, demH, dem.data(), out.data());
  assert(ok);

  using clk = std::chrono::steady_clock;
  const int runs = 10;
  auto t0 = clk::now();
  for (int i = 0; i < runs; i++) {
    ok = bake::buildRegionalTerrainMeshCpp(gridW, gridH, 300.0, 8.0, 1.0, demW, demH, dem.data(), out.data());
    assert(ok);
  }
  auto t1 = clk::now();
  double avgMs = std::chrono::duration<double, std::milli>(t1 - t0).count() / runs;

  const float* pos = out.data();
  const float* norm = pos + vertCount * 3;
  const float* uv = norm + vertCount * 3;
  const float* elev = uv + vertCount * 2;

  // 1) 중앙 산 정상 고도 및 과장 Y 검증
  size_t cIdx = (size_t)(gridH / 2) * gridW + (gridW / 2);
  assert(elev[cIdx] > 1950.0f && elev[cIdx] < 2010.0f);
  double expectedPeakY = elev[cIdx] * 0.001 * 8.0; // 중앙은 곡률 낙차 ~0
  assert(std::fabs(pos[cIdx * 3 + 1] - expectedPeakY) < 0.15);
  assert(norm[cIdx * 3 + 1] > 0.90f); // 정상 법선 +Y

  // 2) 서쪽 바다 영역 음수 고도 보존 및 평탄화 검증
  size_t seaIdx = (size_t)(gridH / 2) * gridW + 4;
  assert(elev[seaIdx] < -95.0f && elev[seaIdx] > -105.0f);

  // 3) 모서리 지구 곡률 낙차 검증 (x=±150km, z=±150km → r²=45000 → drop ≈ 3.53km)
  size_t cornerIdx = 0;
  assert(pos[cornerIdx * 3 + 1] < -3.0f);

  // 4) 모든 법선이 단위 벡터이고 +Y 성분 > 0 검증
  for (size_t i = 0; i < vertCount; i++) {
    double nx = norm[i * 3 + 0], ny = norm[i * 3 + 1], nz = norm[i * 3 + 2];
    double len = std::sqrt(nx * nx + ny * ny + nz * nz);
    assert(std::fabs(len - 1.0) < 1e-4);
    assert(ny > 0.0);
  }

  std::printf("PASS regional_terrain_bake: %dx%d avg=%.2f ms, peakElev=%.1fm, peakY=%.2fkm, cornerY=%.2fkm\n",
      gridW, gridH, avgMs, elev[cIdx], pos[cIdx * 3 + 1], pos[cornerIdx * 3 + 1]);
  return 0;
}
