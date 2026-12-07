// 날씨·파동장 굽기용 C++ 핵(멀티스레드 + NEON). 지금은 뼈대: 환경 확인과 병렬 반복 시험만.
#include <jni.h>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>
#include "parallel.h"
#if defined(__ARM_NEON)
#include <arm_neon.h>
#define BAKE_NEON 1
#else
#define BAKE_NEON 0
#endif

extern "C" JNIEXPORT jstring JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeInfo(JNIEnv* env, jobject) {
  std::string s = "cores=" + std::to_string(bakeCores()) + " neon=" + std::to_string(BAKE_NEON);
  return env->NewStringUTF(s.c_str());
}

// 병렬 시험: S×S 칸에 sin 합 계산(스칼라) — 한 스레드 대 여러 스레드 시간을 ms 로 돌려줌 [1스레드, N스레드].
extern "C" JNIEXPORT jdoubleArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBench(JNIEnv* env, jobject, jint S) {
  std::vector<float> out((size_t)S * S);
  auto row = [&](int y) {
    for (int x = 0; x < S; x++) {
      double a = 0;
      for (int k = 1; k <= 24; k++) a += std::sin((x + 0.5) * 0.013 * k + (y + 0.5) * 0.007 * k) / k;
      out[(size_t)y * S + x] = (float)a;
    }
  };
  using clk = std::chrono::steady_clock;
  auto t0 = clk::now();
  parallelFor(S, row, 1);
  auto t1 = clk::now();
  parallelFor(S, row, 0);
  auto t2 = clk::now();
  jdouble r[3] = {
    std::chrono::duration<double, std::milli>(t1 - t0).count(),
    std::chrono::duration<double, std::milli>(t2 - t1).count(),
    (double)out[(size_t)S * S / 2],
  };
  jdoubleArray arr = env->NewDoubleArray(3);
  env->SetDoubleArrayRegion(arr, 0, 3, r);
  return arr;
}

#include "stratiform.h"
#include "flow_bake.h"
#include "wave_bake.h"
// 판구름 원시장 → float32 바이트(S*S*4, 리틀 엔디언).
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeStratiform(JNIEnv* env, jobject, jint S, jdouble tileKm, jdouble seed,
    jdouble su, jdouble sv, jdouble dzKm, jdouble flowN, jdouble wu, jdouble wv) {
  std::vector<float> out((size_t)S * S);
  bake::stratiformRaw(S, tileKm, seed, su, sv, dzKm, flowN, wu, wv, out.data());
  jbyteArray arr = env->NewByteArray((jsize)(out.size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(out.size() * sizeof(float)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 권운 원시장 → float32 바이트(S*S*4). params = [tileKm, seed, su, sv, dzKm, flowN, wu, wv, fbDeg, veil]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeCirrus(JNIEnv* env, jobject, jint S, jdoubleArray paramsArr) {
  if (!paramsArr || env->GetArrayLength(paramsArr) < 10) return nullptr;
  jdouble* p = env->GetDoubleArrayElements(paramsArr, nullptr);
  std::vector<float> out((size_t)S * S);
  bake::cirrusRaw(S, p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], out.data());
  env->ReleaseDoubleArrayElements(paramsArr, p, JNI_ABORT);
  jbyteArray arr = env->NewByteArray((jsize)(out.size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(out.size() * sizeof(float)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 통합 날씨 RGBA 굽기 → S*S*4 바이트 + 25바이트 꼬리(bakedMask 1B + s90/hoursUsed/umax double[3]).
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBakeWeather(JNIEnv* env, jobject, jint S, jdoubleArray scalarsArr, jdoubleArray layerSpecsArr) {
  if (!scalarsArr || !layerSpecsArr || env->GetArrayLength(scalarsArr) < 27 || env->GetArrayLength(layerSpecsArr) < 4 * bake::LAYER_SPEC_STRIDE) {
    return nullptr;
  }
  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  jdouble* ls = env->GetDoubleArrayElements(layerSpecsArr, nullptr);
  size_t rgbaLen = (size_t)S * S * 4;
  std::vector<uint8_t> out(rgbaLen + 25);
  auto res = bake::bakeWeatherRgba(S, sc, ls, out.data());
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  env->ReleaseDoubleArrayElements(layerSpecsArr, ls, JNI_ABORT);
  out[rgbaLen] = (uint8_t)res.bakedMask;
  double meta[3] = { res.s90, res.hoursUsed, res.umax };
  std::memcpy(out.data() + rgbaLen + 1, meta, 24);
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 3D 구름 파동장 원시 볼륨 → float32 바이트(n * n * (nz + 1) * 4).
// ints = [n, nz, nWarp, nAll], scalars = [half, zb, zMin, zMax].
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeWave(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jdoubleArray modesArr) {
  if (!intsArr || !scalarsArr || !modesArr) return nullptr;
  if (env->GetArrayLength(intsArr) < 4 || env->GetArrayLength(scalarsArr) < 4) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int n = iv[0], nz = iv[1], nWarp = iv[2], nAll = iv[3];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (n <= 0 || nz <= 0 || nWarp < 0 || nAll < nWarp) return nullptr;
  jsize needModes = (jsize)(nWarp * 9 + (nAll - nWarp) * 5);
  if (env->GetArrayLength(modesArr) < needModes) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  jdouble* md = env->GetDoubleArrayElements(modesArr, nullptr);
  std::vector<float> out((size_t)n * n * (nz + 1));
  bake::waveRaw(n, nz, sc[0], sc[1], sc[2], sc[3], nWarp, nAll, md, out.data());
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  env->ReleaseDoubleArrayElements(modesArr, md, JNI_ABORT);

  jbyteArray arr = env->NewByteArray((jsize)(out.size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(out.size() * sizeof(float)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}
