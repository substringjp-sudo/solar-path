// 맥북 네이티브 시험: stratiformRaw / cirrusRaw 를 돌려 float32 원시 파일로 저장.
// 사용: stratiform_main out.bin S tileKm seed su sv dzKm flowN wu wv
//       stratiform_main ci out.bin S tileKm seed su sv dzKm flowN wu wv fbDeg veil
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include "../android/src/main/cpp/stratiform.h"
int main(int argc, char** argv) {
  if (argc >= 13 && std::strcmp(argv[1], "ci") == 0) {
    int S = atoi(argv[3]);
    std::vector<float> out((size_t)S * S);
    auto t0 = std::chrono::steady_clock::now();
    bake::cirrusRaw(S, atof(argv[4]), atof(argv[5]), atof(argv[6]), atof(argv[7]), atof(argv[8]), atof(argv[9]), atof(argv[10]), atof(argv[11]), atof(argv[12]), atof(argv[13]), out.data());
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    FILE* f = fopen(argv[2], "wb"); fwrite(out.data(), 4, out.size(), f); fclose(f);
    fprintf(stderr, "C++ ci %.1f ms, %d threads\n", ms, bakeCores());
    return 0;
  }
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
