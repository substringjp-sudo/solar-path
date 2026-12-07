// 맥북 네이티브 비교용 테스트 바이너리: flow_bake.h 각 커널 및 통합 weather RGBA 를 stdin/argv 로 받아 파일로 출력.
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include "../android/src/main/cpp/flow_bake.h"

int main(int argc, char** argv) {
  if (argc < 3) { fprintf(stderr, "usage: flow_bake_main <mode> <out.bin> ...\n"); return 2; }
  const char* mode = argv[1];
  const char* outPath = argv[2];

  auto writeBin = [&](const void* ptr, size_t bytes) {
    FILE* f = fopen(outPath, "wb");
    if (!f) { perror("fopen"); exit(3); }
    fwrite(ptr, 1, bytes, f);
    fclose(f);
  };

  if (std::strcmp(mode, "core") == 0) {
    // argv: out S? -> n steps hours vrms specPow kmax psiEvery windDeg aniso rollDeg qPow kq qCorr qMode qN qH qC1 qA qLog s90 hoursMin hoursMax spectralSigmaKm tileKm seed
    if (argc < 28) return 2;
    bake::FlowCoreParamsCpp p;
    int a = 3;
    p.seed = atof(argv[a++]);
    p.n = atoi(argv[a++]);
    p.steps = atoi(argv[a++]);
    p.hours = atof(argv[a++]);
    p.vrms = atof(argv[a++]);
    p.specPow = atof(argv[a++]);
    p.kmax = atof(argv[a++]);
    p.psiEvery = atoi(argv[a++]);
    p.windDeg = atof(argv[a++]);
    p.aniso = atof(argv[a++]);
    p.rollDeg = atof(argv[a++]);
    p.qPow = atof(argv[a++]);
    p.kq = atof(argv[a++]);
    p.qCorr = atof(argv[a++]);
    p.qMode = atoi(argv[a++]);
    p.qN = atoi(argv[a++]);
    p.qH = atof(argv[a++]);
    p.qC1 = atof(argv[a++]);
    p.qA = atof(argv[a++]);
    p.qLog = atof(argv[a++]);
    p.s90 = atof(argv[a++]);
    p.hoursMin = atof(argv[a++]);
    p.hoursMax = atof(argv[a++]);
    p.spectralSigmaKm = atof(argv[a++]);
    double tileKm = atof(argv[a++]);

    auto t0 = std::chrono::steady_clock::now();
    auto core = bake::computeFlowCore(p, tileKm);
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    fprintf(stderr, "C++ flowCore(n=%d,qMode=%d) %.2f ms\n", p.n, p.qMode, ms);

    // pack: dx(n2), dy(n2), z0n(n2), q0(qn2), meta(4 floats: s90, hoursUsed, umax, cfl)
    std::vector<float> buf;
    buf.insert(buf.end(), core.dx.begin(), core.dx.end());
    buf.insert(buf.end(), core.dy.begin(), core.dy.end());
    buf.insert(buf.end(), core.z0n.begin(), core.z0n.end());
    buf.insert(buf.end(), core.q0.begin(), core.q0.end());
    buf.push_back((float)core.s90);
    buf.push_back((float)core.hoursUsed);
    buf.push_back((float)core.umax);
    buf.push_back((float)core.cfl);
    writeBin(buf.data(), buf.size() * sizeof(float));
    return 0;
  }

  if (std::strcmp(mode, "tmpl") == 0) {
    // argv: out TS tileKm seed tGenusIdx windDeg
    if (argc < 8) return 2;
    int TS = atoi(argv[3]);
    double tileKm = atof(argv[4]);
    double seed = atof(argv[5]);
    int tGenusIdx = atoi(argv[6]);
    double windDeg = atof(argv[7]);
    auto T = bake::computeFlowDetailTemplate(TS, tileKm, seed, tGenusIdx, windDeg);
    writeBin(T.data(), T.size() * sizeof(float));
    return 0;
  }

  if (std::strcmp(mode, "weather") == 0) {
    // argv: out in.bin S  (in.bin contains 27 scalars + 4*32 layerSpecs as float64)
    if (argc < 5) return 2;
    const char* inPath = argv[3];
    int S = atoi(argv[4]);
    FILE* f = fopen(inPath, "rb");
    if (!f) return 3;
    std::vector<double> params(27 + 4 * bake::LAYER_SPEC_STRIDE);
    if (fread(params.data(), sizeof(double), params.size(), f) != params.size()) { fclose(f); return 4; }
    fclose(f);
    std::vector<uint8_t> rgba((size_t)S * S * 4);
    auto t0 = std::chrono::steady_clock::now();
    auto res = bake::bakeWeatherRgba(S, params.data(), params.data() + 27, rgba.data());
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    fprintf(stderr, "C++ weather(S=%d, mask=%d) %.2f ms\n", S, res.bakedMask, ms);
    // Append 25 bytes footer: uint8 bakedMask + 3 float64 (s90, hoursUsed, umax)
    std::vector<uint8_t> out(rgba.size() + 25);
    std::memcpy(out.data(), rgba.data(), rgba.size());
    out[rgba.size()] = (uint8_t)res.bakedMask;
    double meta[3] = { res.s90, res.hoursUsed, res.umax };
    std::memcpy(out.data() + rgba.size() + 1, meta, 24);
    writeBin(out.data(), out.size());
    return 0;
  }

  return 2;
}
