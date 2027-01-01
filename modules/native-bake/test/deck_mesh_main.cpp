// verify-deck-mesh.js 용: packDeckInput 의 f64 파일 → deck_mesh_bake.h 결과. 걸린 시간(ms)을 찍음
#include <chrono>
#include <cstdio>
#include <vector>
#include "../android/src/main/cpp/deck_mesh_bake.h"
int main(int argc, char** argv) {
  if (argc < 3) return 2;
  FILE* f = std::fopen(argv[1], "rb");
  if (!f) return 2;
  std::fseek(f, 0, SEEK_END);
  std::vector<double> in((size_t)std::ftell(f) / 8);
  std::rewind(f);
  if (std::fread(in.data(), 8, in.size(), f) != in.size()) return 2;
  std::fclose(f);
  const auto t = std::chrono::steady_clock::now();
  const auto out = bake::buildDeckMeshPacked(in.data(), in.size());
  std::printf("%.1f", std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count());
  f = std::fopen(argv[2], "wb");
  std::fwrite(out.data(), 1, out.size(), f);
  std::fclose(f);
}
