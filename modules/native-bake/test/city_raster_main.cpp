// city_raster_bake.h 단독 실행: <px> <polys.f32> <roads.f32> <out.rgba> (tools/precompute/verify-city-raster.js 가 JS 와 비교)
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <vector>
#include "../android/src/main/cpp/city_raster_bake.h"

static std::vector<float> readF32(const char* p) {
  std::ifstream f(p, std::ios::binary);
  std::vector<char> b((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
  std::vector<float> v(b.size() / sizeof(float));
  if (!v.empty()) std::memcpy(v.data(), b.data(), v.size() * sizeof(float));
  return v;
}

int main(int argc, char** argv) {
  if (argc < 5) return 2;
  const int px = std::atoi(argv[1]);
  auto polys = readF32(argv[2]), roads = readF32(argv[3]);
  std::vector<uint8_t> out((size_t)px * px * 4, 0);
  auto t0 = std::chrono::steady_clock::now();
  bake::fillCityShapesCpp(px, polys.data(), polys.size(), roads.data(), roads.size(), out.data());
  double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  std::ofstream(argv[4], std::ios::binary).write(reinterpret_cast<const char*>(out.data()), (std::streamsize)out.size());
  std::printf("%.2f\n", ms);
  return 0;
}
