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
