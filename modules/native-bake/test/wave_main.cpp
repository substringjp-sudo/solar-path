// 맥북 네이티브 시험: waveRaw 를 돌려 packed float32 파일을 저장.
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <vector>
#include "../android/src/main/cpp/wave_bake.h"

int main(int argc, char** argv) {
  if (argc < 7) { fprintf(stderr, "args\n"); return 2; }
  const char* inPath = argv[1];
  const char* outPath = argv[2];
  int n = atoi(argv[3]);
  int nz = atoi(argv[4]);
  int nWarp = atoi(argv[5]);
  int nAll = atoi(argv[6]);

  double hdr[4] = {0, 0, 0, 0};
  size_t modeDoubles = (size_t)nWarp * 9 + (size_t)(nAll - nWarp) * 5;
  std::vector<double> modes(modeDoubles);
  FILE* fi = fopen(inPath, "rb");
  if (!fi) return 3;
  if (fread(hdr, sizeof(double), 4, fi) != 4) { fclose(fi); return 4; }
  if (fread(modes.data(), sizeof(double), modeDoubles, fi) != modeDoubles) { fclose(fi); return 5; }
  fclose(fi);

  std::vector<float> packed((size_t)n * n * (nz + 1));
  auto t0 = std::chrono::steady_clock::now();
  bake::waveRaw(n, nz, hdr[0], hdr[1], hdr[2], hdr[3], nWarp, nAll, modes.data(), packed.data());
  double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  fprintf(stderr, "C++ waveRaw(%dx%dx%d) %.2f ms, %d threads\n", n, n, nz, ms, bakeCores());

  FILE* fo = fopen(outPath, "wb");
  fwrite(packed.data(), sizeof(float), packed.size(), fo);
  fclose(fo);
  return 0;
}
