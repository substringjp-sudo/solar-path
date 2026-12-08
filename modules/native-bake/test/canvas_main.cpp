// 맥북 네이티브 시험: canvas_bake.h 전체 7개 커널을 실행해 원시 바이너리(float32 / uint8)로 저장.
// tools/precompute/verify-canvas.js 가 이 바이너리를 컴파일·실행해 JS 참조 구현과 바이트 단위로 대조합니다.
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include "../android/src/main/cpp/canvas_bake.h"

static bool readFile(const char* path, std::vector<uint8_t>& out) {
  FILE* f = std::fopen(path, "rb");
  if (!f) return false;
  std::fseek(f, 0, SEEK_END);
  long sz = std::ftell(f);
  std::fseek(f, 0, SEEK_SET);
  if (sz < 0) { std::fclose(f); return false; }
  out.resize((size_t)sz);
  if (sz > 0 && std::fread(out.data(), 1, (size_t)sz, f) != (size_t)sz) {
    std::fclose(f);
    return false;
  }
  std::fclose(f);
  return true;
}

static bool writeFile(const char* path, const void* data, size_t bytes) {
  FILE* f = std::fopen(path, "wb");
  if (!f) return false;
  bool ok = bytes == 0 || std::fwrite(data, 1, bytes, f) == bytes;
  std::fclose(f);
  return ok;
}

int main(int argc, char** argv) {
  if (argc < 2) {
    std::fprintf(stderr, "usage: canvas_main <cmd> ...\n");
    return 2;
  }
  const char* cmd = argv[1];

  if (std::strcmp(cmd, "info") == 0) {
    std::printf("cores=%d neon=%d a64=%d\n", bakeCores(), BAKE_NEON, CANVAS_NEON_A64);
    return 0;
  }

  // composite <out.bin> <pixelCount> <mode> <count> <accum.bin|none> <srcRgba.bin>
  if (std::strcmp(cmd, "composite") == 0 && argc >= 8) {
    int pixelCount = std::atoi(argv[3]);
    int mode = std::atoi(argv[4]);
    int count = std::atoi(argv[5]);
    std::vector<uint8_t> accBytes, srcBytes;
    if (std::strcmp(argv[6], "none") != 0 && !readFile(argv[6], accBytes)) return 3;
    if (!readFile(argv[7], srcBytes)) return 4;
    std::vector<float> out((size_t)pixelCount * 4);
    auto t0 = std::chrono::steady_clock::now();
    bake::canvasCompositeFrameStep(
        pixelCount, mode, count,
        accBytes.empty() ? nullptr : reinterpret_cast<const float*>(accBytes.data()),
        srcBytes.data(), out.data());
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    if (!writeFile(argv[2], out.data(), out.size() * sizeof(float))) return 5;
    std::fprintf(stderr, "C++ composite %.2f ms (neon=%d a64=%d threads=%d)\n", ms, BAKE_NEON, CANVAS_NEON_A64, bakeCores());
    return 0;
  }

  // f2u8 <out.bin> <w> <h> <accum.bin>
  if (std::strcmp(cmd, "f2u8") == 0 && argc >= 6) {
    int w = std::atoi(argv[3]), h = std::atoi(argv[4]);
    std::vector<uint8_t> accBytes;
    if (!readFile(argv[5], accBytes)) return 3;
    std::vector<uint8_t> out((size_t)w * h * 4);
    auto t0 = std::chrono::steady_clock::now();
    bake::canvasFloatToRgba8(w, h, reinterpret_cast<const float*>(accBytes.data()), out.data());
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    if (!writeFile(argv[2], out.data(), out.size())) return 5;
    std::fprintf(stderr, "C++ f2u8 %.2f ms\n", ms);
    return 0;
  }

  // resolve <out.bin> <w> <h> <enc> <fixGnd> <gain> <asinhK> <lift> <dither> <accum.bin> <base.bin|none>
  if (std::strcmp(cmd, "resolve") == 0 && argc >= 13) {
    int w = std::atoi(argv[3]), h = std::atoi(argv[4]);
    int enc = std::atoi(argv[5]), fixGnd = std::atoi(argv[6]);
    double gain = std::atof(argv[7]), asinhK = std::atof(argv[8]);
    double lift = std::atof(argv[9]), dither = std::atof(argv[10]);
    std::vector<uint8_t> accBytes, baseBytes;
    if (!readFile(argv[11], accBytes)) return 3;
    if (std::strcmp(argv[12], "none") != 0 && !readFile(argv[12], baseBytes)) return 4;
    std::vector<float> out((size_t)w * h * 4);
    auto t0 = std::chrono::steady_clock::now();
    bake::canvasResolveAccumF32(
        w, h, enc, fixGnd, gain, asinhK, lift, dither,
        reinterpret_cast<const float*>(accBytes.data()),
        baseBytes.empty() ? nullptr : reinterpret_cast<const float*>(baseBytes.data()),
        out.data());
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    if (!writeFile(argv[2], out.data(), out.size() * sizeof(float))) return 5;
    std::fprintf(stderr, "C++ resolve %.2f ms\n", ms);
    return 0;
  }

  // skypost <out.bin> <w> <h> <bw> <bh> <srgb> <hasRay> <bStr> <thr> <knee> <rStr> <dither> <scene.bin> <ray.bin|none>
  if (std::strcmp(cmd, "skypost") == 0 && argc >= 16) {
    int w = std::atoi(argv[3]), h = std::atoi(argv[4]);
    int bw = std::atoi(argv[5]), bh = std::atoi(argv[6]);
    int srgb = std::atoi(argv[7]), hasRay = std::atoi(argv[8]);
    double bStr = std::atof(argv[9]), thr = std::atof(argv[10]), knee = std::atof(argv[11]);
    double rStr = std::atof(argv[12]), dither = std::atof(argv[13]);
    std::vector<uint8_t> sceneBytes, rayBytes;
    if (!readFile(argv[14], sceneBytes)) return 3;
    if (std::strcmp(argv[15], "none") != 0 && !readFile(argv[15], rayBytes)) return 4;
    std::vector<float> out((size_t)w * h * 4);
    auto t0 = std::chrono::steady_clock::now();
    bake::canvasSkyPostProcess(
        w, h, bw, bh, srgb, hasRay, bStr, thr, knee, rStr, dither,
        reinterpret_cast<const float*>(sceneBytes.data()),
        rayBytes.empty() ? nullptr : reinterpret_cast<const float*>(rayBytes.data()),
        out.data());
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    if (!writeFile(argv[2], out.data(), out.size() * sizeof(float))) return 5;
    std::fprintf(stderr, "C++ skypost %.2f ms\n", ms);
    return 0;
  }

  // ds2x2 <out.bin> <size> <rawRgba.bin>
  if (std::strcmp(cmd, "ds2x2") == 0 && argc >= 5) {
    int size = std::atoi(argv[3]);
    std::vector<uint8_t> rawBytes;
    if (!readFile(argv[4], rawBytes)) return 3;
    std::vector<uint8_t> out((size_t)size * size * 4);
    auto t0 = std::chrono::steady_clock::now();
    bake::canvasDownsamplePremul2x2(size, rawBytes.data(), out.data());
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    if (!writeFile(argv[2], out.data(), out.size())) return 5;
    std::fprintf(stderr, "C++ ds2x2 %.2f ms\n", ms);
    return 0;
  }

  // shadow <out.bin> <px> <azSteps> <elevCount> <h0> <h1> <h2> <halfM> <sunAlt> <sunAz> <t0> <t1> <t2> <elevs.bin> <covers.bin>
  if (std::strcmp(cmd, "shadow") == 0 && argc >= 17) {
    int px = std::atoi(argv[3]), azSteps = std::atoi(argv[4]), elevCount = std::atoi(argv[5]);
    int hasLayer[3] = { std::atoi(argv[6]), std::atoi(argv[7]), std::atoi(argv[8]) };
    double halfM = std::atof(argv[9]), sunAlt = std::atof(argv[10]), sunAz = std::atof(argv[11]);
    double tau[3] = { std::atof(argv[12]), std::atof(argv[13]), std::atof(argv[14]) };
    std::vector<uint8_t> elevBytes, coverBytes;
    if (!readFile(argv[15], elevBytes) || !readFile(argv[16], coverBytes)) return 3;
    size_t rgbaLen = (size_t)px * px * 4;
    size_t floatLen = (size_t)px * px * sizeof(float);
    std::vector<uint8_t> out(rgbaLen + floatLen);
    std::vector<float> relF32((size_t)px * px);
    auto t0 = std::chrono::steady_clock::now();
    bake::canvasCloudShadowMap(
        px, azSteps, elevCount, hasLayer, halfM, sunAlt, sunAz, tau,
        reinterpret_cast<const double*>(elevBytes.data()),
        reinterpret_cast<const double*>(coverBytes.data()),
        out.data(), relF32.data());
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    std::memcpy(out.data() + rgbaLen, relF32.data(), floatLen);
    if (!writeFile(argv[2], out.data(), out.size())) return 5;
    std::fprintf(stderr, "C++ shadow %.2f ms\n", ms);
    return 0;
  }

  // luma <out.bin> <pixelCount> <rgba.bin>
  if (std::strcmp(cmd, "luma") == 0 && argc >= 5) {
    int pixelCount = std::atoi(argv[3]);
    std::vector<uint8_t> rgbaBytes;
    if (!readFile(argv[4], rgbaBytes)) return 3;
    std::vector<float> out((size_t)pixelCount);
    auto t0 = std::chrono::steady_clock::now();
    bake::canvasRgbaToLumaF32(pixelCount, rgbaBytes.data(), out.data());
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    if (!writeFile(argv[2], out.data(), out.size() * sizeof(float))) return 5;
    std::fprintf(stderr, "C++ luma %.2f ms\n", ms);
    return 0;
  }

  // masks <out.bin> <gw> <gh> <hCols> <flags> <horizon.bin> <grids.bin>
  if (std::strcmp(cmd, "masks") == 0 && argc >= 9) {
    int gw = std::atoi(argv[3]), gh = std::atoi(argv[4]);
    int hCols = std::atoi(argv[5]), flags = std::atoi(argv[6]);
    std::vector<uint8_t> hBytes, gBytes;
    if (!readFile(argv[7], hBytes) || !readFile(argv[8], gBytes)) return 3;
    std::vector<uint8_t> out((size_t)gw * gh * 12);
    auto t0 = std::chrono::steady_clock::now();
    bake::canvasPackOpticalMasks(
        gw, gh, hCols, flags,
        reinterpret_cast<const float*>(hBytes.data()),
        reinterpret_cast<const float*>(gBytes.data()),
        out.data());
    double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    if (!writeFile(argv[2], out.data(), out.size())) return 5;
    std::fprintf(stderr, "C++ masks %.2f ms\n", ms);
    return 0;
  }

  std::fprintf(stderr, "unknown cmd or args: %s\n", cmd);
  return 2;
}
