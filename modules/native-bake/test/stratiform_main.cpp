// 맥북 네이티브 시험: stratiformRaw 를 돌려 float32 원시 파일로 저장. 사용: stratiform_main out.bin S tileKm seed su sv dzKm flowN wu wv
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include "../android/src/main/cpp/stratiform.h"
int main(int argc, char** argv) {
  if (argc < 11) { fprintf(stderr, "args\n"); return 2; }
  int S = atoi(argv[2]);
  std::vector<float> out((size_t)S * S);
  auto t0 = std::chrono::steady_clock::now();
  bake::stratiformRaw(S, atof(argv[3]), atof(argv[4]), atof(argv[5]), atof(argv[6]), atof(argv[7]), atof(argv[8]), atof(argv[9]), atof(argv[10]), out.data());
  double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  FILE* f = fopen(argv[1], "wb"); fwrite(out.data(), 4, out.size(), f); fclose(f);
  fprintf(stderr, "C++ %.1f ms, %d threads\n", ms, bakeCores());
  return 0;
}
