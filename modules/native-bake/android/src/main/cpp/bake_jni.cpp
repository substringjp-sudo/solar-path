// 날씨·파동장 굽기용 C++ 핵(멀티스레드 + NEON).
#include <jni.h>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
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
#include "macro_farsun_bake.h"
#include "building_bake.h"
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
  auto packed = bake::getCachedOrComputeWaveRaw(n, nz, sc[0], sc[1], sc[2], sc[3], nWarp, nAll, md);
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  env->ReleaseDoubleArrayElements(modesArr, md, JNI_ABORT);

  jbyteArray arr = env->NewByteArray((jsize)(packed->size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(packed->size() * sizeof(float)), reinterpret_cast<const jbyte*>(packed->data()));
  return arr;
}

// 3D 구름 파동장 프로파일 모드 전체 굽기 → half16 바이트(n*n*nz*2) + 32바이트 메타(double[4]: vMin, vMax, coverMeasured, colMean).
// ints = [n, nz, nWarp, nAll, profLen]
// scalars = [half, zb, zMin, zMax, cover, chi, edge, mix3d, smoothM, smoothZ, fillM, baseM, thickM] (13개)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeWaveBakeProfile(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jdoubleArray modesArr, jdoubleArray profileArr) {
  if (!intsArr || !scalarsArr || !modesArr || !profileArr) return nullptr;
  if (env->GetArrayLength(intsArr) < 5 || env->GetArrayLength(scalarsArr) < 13) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int n = iv[0], nz = iv[1], nWarp = iv[2], nAll = iv[3], profLen = iv[4];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (n <= 0 || nz <= 0 || nWarp < 0 || nAll < nWarp || profLen <= 0) return nullptr;
  jsize needModes = (jsize)(nWarp * 9 + (nAll - nWarp) * 5);
  if (env->GetArrayLength(modesArr) < needModes || env->GetArrayLength(profileArr) < profLen * 2) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  jdouble* md = env->GetDoubleArrayElements(modesArr, nullptr);
  jdouble* pr = env->GetDoubleArrayElements(profileArr, nullptr);

  size_t halfBytes = (size_t)n * n * nz * sizeof(uint16_t);
  std::vector<uint8_t> out(halfBytes + 32);
  auto meta = bake::waveBakeProfile(
      n, nz, nWarp, nAll, profLen, sc, md, pr,
      reinterpret_cast<uint16_t*>(out.data()));

  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  env->ReleaseDoubleArrayElements(modesArr, md, JNI_ABORT);
  env->ReleaseDoubleArrayElements(profileArr, pr, JNI_ABORT);

  double metaVals[4] = { meta.vMin, meta.vMax, meta.coverMeasured, meta.colMean };
  std::memcpy(out.data() + halfBytes, metaVals, 32);

  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 거시 운량 격자(Barnes 2-pass, 3개 밴드 동시) → RGBA8 바이트(n*n*4).
// ints = [n, nLow, nMid, nHigh], scalars = [cellKm, gamma, sigmaMinKm, sigmaFactor].
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBarnesMacro(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jdoubleArray samplesArr) {
  if (!intsArr || !scalarsArr || !samplesArr) return nullptr;
  if (env->GetArrayLength(intsArr) < 4 || env->GetArrayLength(scalarsArr) < 4) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int n = iv[0], nLow = iv[1], nMid = iv[2], nHigh = iv[3];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (n <= 0 || nLow < 0 || nMid < 0 || nHigh < 0) return nullptr;
  jsize needSamples = (jsize)((nLow + nMid + nHigh) * 3);
  if (env->GetArrayLength(samplesArr) < needSamples) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  jdouble* sm = needSamples > 0 ? env->GetDoubleArrayElements(samplesArr, nullptr) : nullptr;
  std::vector<uint8_t> out((size_t)n * n * 4);
  bake::barnesMacroRgba(n, nLow, nMid, nHigh, sc[0], sc[1], sc[2], sc[3], sm, out.data());
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  if (sm) env->ReleaseDoubleArrayElements(samplesArr, sm, JNI_ABORT);

  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 먼 거리 햇빛 가림 지도(FarSunMap) → half16 RGBA 바이트(n*n*4*2) + 64바이트 메타(meanT[4], centerT[4]).
// ints = [n, gn, nLow, nMid, nHigh], scalars = 15개.
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeFarSunMap(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jdoubleArray ringPtsArr) {
  if (!intsArr || !scalarsArr || !ringPtsArr) return nullptr;
  if (env->GetArrayLength(intsArr) < 5 || env->GetArrayLength(scalarsArr) < 15) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int n = iv[0], gn = iv[1];
  int counts[3] = { iv[2], iv[3], iv[4] };
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (n <= 0 || gn <= 1 || counts[0] < 0 || counts[1] < 0 || counts[2] < 0) return nullptr;
  jsize needPts = (jsize)((counts[0] + counts[1] + counts[2]) * 3);
  if (env->GetArrayLength(ringPtsArr) < needPts) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  jdouble* rp = needPts > 0 ? env->GetDoubleArrayElements(ringPtsArr, nullptr) : nullptr;
  size_t halfBytes = (size_t)n * n * 4 * sizeof(uint16_t);
  std::vector<uint8_t> out(halfBytes + 64);
  auto meta = bake::farSunMapBake(n, gn, counts, sc, rp, reinterpret_cast<uint16_t*>(out.data()));
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  if (rp) env->ReleaseDoubleArrayElements(ringPtsArr, rp, JNI_ABORT);

  double metaVals[8] = {
    meta.meanT[0], meta.meanT[1], meta.meanT[2], meta.meanT[3],
    meta.centerT[0], meta.centerT[1], meta.centerT[2], meta.centerT[3],
  };
  std::memcpy(out.data() + halfBytes, metaVals, 64);

  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 주변 건물 3D 병합 기하 + PickIndex 생성 (제로-박싱 ByteArray 입력 → 직렬화 바이너리 출력).
// scalars = [centerLat, centerLon, maxRadiusM]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildBuildings(
    JNIEnv* env, jobject, jint elemCount, jdoubleArray scalarsArr, jbyteArray metaBytes, jbyteArray coordBytes) {
  if (!scalarsArr || !metaBytes || !coordBytes || elemCount <= 0) return nullptr;
  if (env->GetArrayLength(scalarsArr) < 3) return nullptr;
  jsize metaLen = env->GetArrayLength(metaBytes);
  jsize coordLen = env->GetArrayLength(coordBytes);
  if (metaLen < (jsize)((size_t)elemCount * 7 * sizeof(double)) || (coordLen % sizeof(double)) != 0) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  jbyte* mb = env->GetByteArrayElements(metaBytes, nullptr);
  jbyte* cb = env->GetByteArrayElements(coordBytes, nullptr);
  std::vector<double> metaAligned((size_t)elemCount * 7);
  std::memcpy(metaAligned.data(), mb, metaAligned.size() * sizeof(double));
  size_t nCoordD = (size_t)coordLen / sizeof(double);
  std::vector<double> coordAligned(nCoordD);
  if (coordLen > 0) std::memcpy(coordAligned.data(), cb, (size_t)coordLen);
  env->ReleaseByteArrayElements(metaBytes, mb, JNI_ABORT);
  env->ReleaseByteArrayElements(coordBytes, cb, JNI_ABORT);
  double cLat = sc[0], cLon = sc[1], maxR = sc[2];
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);

  auto packed = bake::buildMergedBuildingsPacked(elemCount, cLat, cLon, maxR, metaAligned.data(), coordAligned.data(), nCoordD);
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 512x512 건물 높이장 텍스처 스캔라인 래스터화 (제로-박싱 ByteArray 입력 → RGBA8 size*size*4).
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildingHeightTex(
    JNIEnv* env, jobject, jint count, jint size, jdouble halfM,
    jbyteArray topHBytes, jbyteArray ringStartBytes, jbyteArray ringBytes) {
  if (count <= 0 || size <= 0 || !topHBytes || !ringStartBytes || !ringBytes) return nullptr;
  if (env->GetArrayLength(topHBytes) < (jsize)((size_t)count * sizeof(float))) return nullptr;
  if (env->GetArrayLength(ringStartBytes) < (jsize)((size_t)(count + 1) * sizeof(uint32_t))) return nullptr;
  jsize ringLen = env->GetArrayLength(ringBytes);

  jbyte* tb = env->GetByteArrayElements(topHBytes, nullptr);
  jbyte* rsb = env->GetByteArrayElements(ringStartBytes, nullptr);
  jbyte* rb = env->GetByteArrayElements(ringBytes, nullptr);
  std::vector<float> topH(count);
  std::memcpy(topH.data(), tb, (size_t)count * sizeof(float));
  std::vector<uint32_t> ringStart((size_t)count + 1);
  std::memcpy(ringStart.data(), rsb, ((size_t)count + 1) * sizeof(uint32_t));
  std::vector<float> ring((size_t)ringLen / sizeof(float));
  if (ringLen > 0) std::memcpy(ring.data(), rb, (size_t)ringLen);
  env->ReleaseByteArrayElements(topHBytes, tb, JNI_ABORT);
  env->ReleaseByteArrayElements(ringStartBytes, rsb, JNI_ABORT);
  env->ReleaseByteArrayElements(ringBytes, rb, JNI_ABORT);

  if (ringStart[count] * 2 > ring.size()) return nullptr;
  std::vector<uint8_t> out((size_t)size * size * 4);
  bake::rasterizeBuildingHeightRgba(count, size, halfM, topH.data(), ringStart.data(), ring.data(), out.data());
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}
