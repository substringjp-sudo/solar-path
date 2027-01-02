// 날씨·파동장 굽기용 C++ 핵(멀티스레드 + NEON).
#include <jni.h>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <string>
#include <map>
#include <mutex>
#include <vector>

static jbyteArray safeNewByteArray(JNIEnv* env, const void* data, size_t size) {
  if (!data || size == 0 || size > (size_t)std::numeric_limits<jsize>::max()) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)size);
  if (!arr || env->ExceptionCheck()) {
    env->ExceptionClear();
    return nullptr;
  }
  env->SetByteArrayRegion(arr, 0, (jsize)size, reinterpret_cast<const jbyte*>(data));
  return arr;
}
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

// 세대 번호 취소 토큰 제어: channel < 0 이면 모든 채널에 적용.
extern "C" JNIEXPORT jlong JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeAdvanceGeneration(
    JNIEnv*, jobject, jint channel, jlong reqGen) {
  uint64_t r = reqGen > 0 ? (uint64_t)reqGen : 0ULL;
  return (jlong)bake::bakeAdvanceGeneration((int)channel, r);
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeGetGeneration(
    JNIEnv*, jobject, jint channel) {
  return (jlong)bake::bakeGetGeneration((int)channel);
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
#include "deck_mesh_bake.h"
#include "baked_buildings.h"
#include "road_mesh_bake.h"
#include "water_pontoon_bake.h"
#include "near_buildings_bake.h"
#include "terrain_bake.h"
#include "urban_bake.h"
#include "globe_bake.h"
#include "global_cloud_bake.h"
#include "regional_terrain_bake.h"
#include "city_raster_bake.h"
#include "canvas_bake.h"
#include "far_lights_bake.h"
#include "far_select_bake.h"
#include "far_landmark_bake.h"
#include "building_pack_bake.h"
#include "building_verts_bake.h"
#include "near_walls_bake.h"
#include "far_dem_bake.h"
#include "near_ground_bake.h"
#include "far_horizon_bake.h"
#include "photo_cv_bake.h"
#include "assimilation_bake.h"
// 판구름 원시장 → float32 바이트(S*S*4, 리틀 엔디언). 취소 시 nullptr.
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeStratiform(JNIEnv* env, jobject, jint S, jdouble tileKm, jdouble seed,
    jdouble su, jdouble sv, jdouble dzKm, jdouble flowN, jdouble wu, jdouble wv, jlong gen) {
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_WEATHER, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  std::vector<float> out((size_t)S * S);
  if (!bake::stratiformRaw(S, tileKm, seed, su, sv, dzKm, flowN, wu, wv, out.data(), cancel)) return nullptr;
  if (cancel.isCancelled()) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)(out.size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(out.size() * sizeof(float)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 권운 원시장 → float32 바이트(S*S*4). params = [tileKm, seed, su, sv, dzKm, flowN, wu, wv, fbDeg, veil]. 취소 시 nullptr.
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeCirrus(JNIEnv* env, jobject, jint S, jdoubleArray paramsArr, jlong gen) {
  if (!paramsArr || env->GetArrayLength(paramsArr) < 10) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_WEATHER, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  jdouble* p = env->GetDoubleArrayElements(paramsArr, nullptr);
  std::vector<float> out((size_t)S * S);
  bool ok = bake::cirrusRaw(S, p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], out.data(), cancel);
  env->ReleaseDoubleArrayElements(paramsArr, p, JNI_ABORT);
  if (!ok || cancel.isCancelled()) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)(out.size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(out.size() * sizeof(float)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 통합 날씨 RGBA 굽기 → S*S*4 바이트 + 25바이트 꼬리(bakedMask 1B + s90/hoursUsed/umax double[3]). 취소 시 nullptr.
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBakeWeather(JNIEnv* env, jobject, jint S, jdoubleArray scalarsArr, jdoubleArray layerSpecsArr, jlong gen) {
  if (!scalarsArr || !layerSpecsArr || env->GetArrayLength(scalarsArr) < 27 || env->GetArrayLength(layerSpecsArr) < 4 * bake::LAYER_SPEC_STRIDE) {
    return nullptr;
  }
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_WEATHER, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  jdouble* ls = env->GetDoubleArrayElements(layerSpecsArr, nullptr);
  size_t rgbaLen = (size_t)S * S * 4;
  std::vector<uint8_t> out(rgbaLen + 25);
  auto res = bake::bakeWeatherRgba(S, sc, ls, out.data(), cancel);
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  env->ReleaseDoubleArrayElements(layerSpecsArr, ls, JNI_ABORT);
  if (res.cancelled || cancel.isCancelled()) return nullptr;
  out[rgbaLen] = (uint8_t)res.bakedMask;
  double meta[3] = { res.s90, res.hoursUsed, res.umax };
  std::memcpy(out.data() + rgbaLen + 1, meta, 24);
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 3D 구름 파동장 원시 볼륨 → float32 바이트(n * n * (nz + 1) * 4). 취소 시 nullptr.
// ints = [n, nz, nWarp, nAll], scalars = [half, zb, zMin, zMax].
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeWave(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jdoubleArray modesArr, jlong gen) {
  if (!intsArr || !scalarsArr || !modesArr) return nullptr;
  if (env->GetArrayLength(intsArr) < 4 || env->GetArrayLength(scalarsArr) < 4) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_WAVE, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int n = iv[0], nz = iv[1], nWarp = iv[2], nAll = iv[3];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (n <= 0 || nz <= 0 || nWarp < 0 || nAll < nWarp) return nullptr;
  jsize needModes = (jsize)(nWarp * 9 + (nAll - nWarp) * 5);
  if (env->GetArrayLength(modesArr) < needModes) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  jdouble* md = env->GetDoubleArrayElements(modesArr, nullptr);
  auto packed = bake::getCachedOrComputeWaveRaw(n, nz, sc[0], sc[1], sc[2], sc[3], nWarp, nAll, md, cancel);
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  env->ReleaseDoubleArrayElements(modesArr, md, JNI_ABORT);
  if (!packed || cancel.isCancelled()) return nullptr;

  jbyteArray arr = env->NewByteArray((jsize)(packed->size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(packed->size() * sizeof(float)), reinterpret_cast<const jbyte*>(packed->data()));
  return arr;
}

// 3D 구름 파동장 프로파일 모드 전체 굽기 → half16 바이트(n*n*nz*2) + 32바이트 메타(double[4]: vMin, vMax, coverMeasured, colMean). 취소 시 nullptr.
// ints = [n, nz, nWarp, nAll, profLen]
// scalars = [half, zb, zMin, zMax, cover, chi, edge, mix3d, smoothM, smoothZ, fillM, baseM, thickM] (13개)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeWaveBakeProfile(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jdoubleArray modesArr, jdoubleArray profileArr, jlong gen) {
  if (!intsArr || !scalarsArr || !modesArr || !profileArr) return nullptr;
  if (env->GetArrayLength(intsArr) < 5 || env->GetArrayLength(scalarsArr) < 13) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_WAVE, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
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
      reinterpret_cast<uint16_t*>(out.data()), cancel);

  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  env->ReleaseDoubleArrayElements(modesArr, md, JNI_ABORT);
  env->ReleaseDoubleArrayElements(profileArr, pr, JNI_ABORT);
  if (meta.cancelled || cancel.isCancelled()) return nullptr;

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

// 고가 · 다리 · 램프 메시(deck_mesh_bake.h). 입력 = packDeckInput 의 double 줄
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildDeckMesh(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  const jsize len = env->GetArrayLength(inBytes);
  if (len <= 0 || len % (jsize)sizeof(double) != 0) return nullptr;
  std::vector<double> in((size_t)len / sizeof(double));
  env->GetByteArrayRegion(inBytes, 0, len, reinterpret_cast<jbyte*>(in.data()));
  const auto packed = bake::buildDeckMeshPacked(in.data(), in.size());
  if (packed.empty() || packed.size() > (size_t)96 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 미리 만든 건물 타일(baked_buildings.h) → 그래픽카드용 정점. 입력 = bakedBuildings.ts 가 이은 타일들
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildBakedBuildings(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto packed = bake::buildBakedBuildings(in.data(), in.size());
  if (packed.empty() || packed.size() > (size_t)96 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 큰 결과를 JS 가 꺼낼 때까지 들고 있는 곳. 안 꺼낸 것이 쌓이지 않게 셋까지만
static std::mutex g_heldLock;
static std::map<int64_t, std::vector<uint8_t>> g_held;
static int64_t g_heldNext = 1;

// 가까운 건물: 받은 타일 → 메시 · 정수 정점 · 벽(near_buildings_bake.h). 입력 = nearBuildingsNative.ts. [번호, 바이트 수]를 돌려줌
extern "C" JNIEXPORT jdoubleArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildNearBuildings(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  auto packed = bake::buildNearBuildings(in.data(), in.size());
  if (packed.empty() || packed.size() > (size_t)512 * 1024 * 1024) return nullptr;
  jdouble r[2] = {0, (jdouble)packed.size()};
  {
    std::lock_guard<std::mutex> lock(g_heldLock);
    r[0] = (jdouble)g_heldNext;
    g_held.emplace(g_heldNext++, std::move(packed));
    while (g_held.size() > 3) g_held.erase(g_held.begin());
  }
  jdoubleArray out = env->NewDoubleArray(2);
  if (out) env->SetDoubleArrayRegion(out, 0, 2, r);
  return out;
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeTakeHeld(JNIEnv* env, jobject, jdouble id, jobject out) {
  std::vector<uint8_t> bytes;
  {
    std::lock_guard<std::mutex> lock(g_heldLock);
    const auto it = g_held.find((int64_t)id);
    if (it == g_held.end()) return JNI_FALSE;
    bytes = std::move(it->second);
    g_held.erase(it);
  }
  void* to = out ? env->GetDirectBufferAddress(out) : nullptr;
  if (!to || env->GetDirectBufferCapacity(out) < (jlong)bytes.size()) return JNI_FALSE;
  std::memcpy(to, bytes.data(), bytes.size());
  return JNI_TRUE;
}

// 도로 메시 · 도로 지도(road_mesh_bake.h). 입력 = roadMeshNative.ts
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildRoads(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto packed = bake::buildRoads(in.data(), in.size());
  if (packed.empty() || packed.size() > (size_t)96 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 주변 건물 3D 병합 기하 + PickIndex 생성 (제로-박싱 ByteArray 입력 → 직렬화 바이너리 출력). 취소 시 nullptr.
// scalars = [centerLat, centerLon, maxRadiusM]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildBuildings(
    JNIEnv* env, jobject, jint elemCount, jdoubleArray scalarsArr, jbyteArray metaBytes, jbyteArray coordBytes, jlong gen) {
  if (!scalarsArr || !metaBytes || !coordBytes || elemCount <= 0) return nullptr;
  if (env->GetArrayLength(scalarsArr) < 3) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_BUILDINGS, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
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

  auto packed = bake::buildMergedBuildingsPacked(elemCount, cLat, cLon, maxR, metaAligned.data(), coordAligned.data(), nCoordD, cancel);
  if (packed.empty() || cancel.isCancelled()) return nullptr;
  if (packed.size() > (size_t)96 * 1024 * 1024) return nullptr;
  return safeNewByteArray(env, packed.data(), packed.size());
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

// DEM 건물/수면/발자국/도로 평탄화 → RGBA8(n*n*4) + 16바이트 메타(uint32 touched, float meanDropM, maxDropM, maxRaiseM). 취소 시 nullptr.
// ints = [n, coverSize, waterCount, fpCount, paveSize, (선택) genLo, genHi]
// paveSize < 0: pave 자리에 도로 중심선 float32 |paveSize| 개(road_grade_bake.h) — 이때 메타는 20바이트(뒤 4 = 도로 점 수)
// scalars = [tileSpanM, observerU, observerV, coverHalfM, paveHalfM, ...waterMeta(size, halfM pairs)]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeFlattenDemPatch(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr,
    jbyteArray rgbaBytes, jbyteArray coverBytes, jbyteArray waterBytes,
    jbyteArray fpLensBytes, jbyteArray fpCoordsBytes, jbyteArray paveBytes, jlong gen) {
  if (!intsArr || !scalarsArr || !rgbaBytes) return nullptr;
  if (env->GetArrayLength(intsArr) < 5) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_DEM, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int n = iv[0], coverSize = iv[1], waterCount = iv[2], fpCount = iv[3], paveSize = iv[4];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (n <= 0 || env->GetArrayLength(scalarsArr) < 5 + waterCount * 2) return nullptr;
  if (env->GetArrayLength(rgbaBytes) < (jsize)((size_t)n * n * 4)) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  double tileSpanM = sc[0], obsU = sc[1], obsV = sc[2], coverHalfM = sc[3], paveHalfM = sc[4];
  std::vector<int> wSizes(waterCount);
  std::vector<double> wHalves(waterCount);
  for (int i = 0; i < waterCount; i++) {
    wSizes[i] = (int)sc[5 + i * 2];
    wHalves[i] = sc[5 + i * 2 + 1];
  }
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);

  std::vector<uint8_t> rgbaIn((size_t)n * n * 4);
  env->GetByteArrayRegion(rgbaBytes, 0, (jsize)rgbaIn.size(), reinterpret_cast<jbyte*>(rgbaIn.data()));

  std::vector<uint8_t> coverIn;
  if (coverSize > 0 && coverBytes && env->GetArrayLength(coverBytes) >= (jsize)((size_t)coverSize * coverSize)) {
    coverIn.resize((size_t)coverSize * coverSize);
    env->GetByteArrayRegion(coverBytes, 0, (jsize)coverIn.size(), reinterpret_cast<jbyte*>(coverIn.data()));
  }

  std::vector<uint8_t> waterAll;
  std::vector<bake::WaterGridRef> waterRefs;
  if (waterCount > 0 && waterBytes) {
    jsize wLen = env->GetArrayLength(waterBytes);
    waterAll.resize((size_t)wLen);
    if (wLen > 0) env->GetByteArrayRegion(waterBytes, 0, wLen, reinterpret_cast<jbyte*>(waterAll.data()));
    size_t wOff = 0;
    for (int i = 0; i < waterCount; i++) {
      size_t bytesNeed = (size_t)wSizes[i] * wSizes[i];
      if (wSizes[i] > 0 && wOff + bytesNeed <= waterAll.size()) {
        waterRefs.push_back({ wSizes[i], wHalves[i], waterAll.data() + wOff });
        wOff += bytesNeed;
      }
    }
  }

  std::vector<uint32_t> fpLens;
  std::vector<float> fpCoords;
  if (fpCount > 0 && fpLensBytes && fpCoordsBytes && env->GetArrayLength(fpLensBytes) >= (jsize)((size_t)fpCount * 4)) {
    fpLens.resize((size_t)fpCount);
    env->GetByteArrayRegion(fpLensBytes, 0, (jsize)(fpCount * 4), reinterpret_cast<jbyte*>(fpLens.data()));
    jsize fcLen = env->GetArrayLength(fpCoordsBytes);
    fpCoords.resize((size_t)fcLen / 4);
    if (fcLen > 0) env->GetByteArrayRegion(fpCoordsBytes, 0, fcLen, reinterpret_cast<jbyte*>(fpCoords.data()));
  }

  std::vector<uint8_t> paveIn;
  if (paveSize > 0 && paveBytes && env->GetArrayLength(paveBytes) >= (jsize)((size_t)paveSize * paveSize * 2)) {
    paveIn.resize((size_t)paveSize * paveSize * 2);
    env->GetByteArrayRegion(paveBytes, 0, (jsize)paveIn.size(), reinterpret_cast<jbyte*>(paveIn.data()));
  }

  std::vector<float> roads;
  if (paveSize < 0 && paveBytes && (size_t)env->GetArrayLength(paveBytes) >= (size_t)-paveSize * 4) {
    roads.resize((size_t)-paveSize);
    env->GetByteArrayRegion(paveBytes, 0, (jsize)(roads.size() * 4), reinterpret_cast<jbyte*>(roads.data()));
  }

  size_t rgbaBytesLen = (size_t)n * n * 4;
  std::vector<uint8_t> out(rgbaBytesLen + (roads.empty() ? 16 : 20));
  std::vector<float> solid;   // 입체 도로 노면 줄 — 달라고 했을 때만 채워져 메타 뒤에 붙음
  auto stats = bake::flattenDemPatchRgba(
      rgbaIn.data(), n, tileSpanM, obsU, obsV,
      coverIn.empty() ? 0 : coverSize, coverHalfM, coverIn.empty() ? nullptr : coverIn.data(),
      waterRefs,
      fpLens.empty() ? 0 : fpCount, fpLens.empty() ? nullptr : fpLens.data(), fpCoords.empty() ? nullptr : fpCoords.data(),
      paveIn.empty() ? 0 : paveSize, paveHalfM, paveIn.empty() ? nullptr : paveIn.data(),
      roads.data(), roads.size(),
      out.data(), cancel, &solid);
  if (stats.cancelled || cancel.isCancelled()) return nullptr;
  std::memcpy(out.data() + rgbaBytesLen + 0, &stats.touched, 4);
  std::memcpy(out.data() + rgbaBytesLen + 4, &stats.meanDropM, 4);
  std::memcpy(out.data() + rgbaBytesLen + 8, &stats.maxDropM, 4);
  std::memcpy(out.data() + rgbaBytesLen + 12, &stats.maxRaiseM, 4);
  if (!roads.empty()) std::memcpy(out.data() + rgbaBytesLen + 16, &stats.roadNodes, 4);
  if (!solid.empty()) {
    const auto* p = reinterpret_cast<const uint8_t*>(solid.data());
    out.insert(out.end(), p, p + solid.size() * 4);
  }

  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 360° 지평선 프로필 병렬 계산 → float32[nAz * nDist].
// ints = [nFine, nFar, nAz, nDist]
// scalars = [fineSpanM, fineObsU, fineObsV, farSpanM, farObsU, farObsV, eyeM, azStepDeg, distStepM, maxDistM, refrK]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeHorizonProfile(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jbyteArray fineRgba, jbyteArray farRgba) {
  if (!intsArr || !scalarsArr) return nullptr;
  if (env->GetArrayLength(intsArr) < 4 || env->GetArrayLength(scalarsArr) < 11) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int nFine = iv[0], nFar = iv[1], nAz = iv[2], nDist = iv[3];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (nAz <= 0 || nDist <= 0) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  double fineSpan = sc[0], fineU = sc[1], fineV = sc[2];
  double farSpan = sc[3], farU = sc[4], farV = sc[5];
  double eyeM = sc[6], azStep = sc[7], distStep = sc[8], maxDist = sc[9], refrK = sc[10];
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);

  std::vector<uint8_t> fineBuf;
  if (nFine > 0 && fineRgba && env->GetArrayLength(fineRgba) >= (jsize)((size_t)nFine * nFine * 4)) {
    fineBuf.resize((size_t)nFine * nFine * 4);
    env->GetByteArrayRegion(fineRgba, 0, (jsize)fineBuf.size(), reinterpret_cast<jbyte*>(fineBuf.data()));
  }
  std::vector<uint8_t> farBuf;
  if (nFar > 0 && farRgba && env->GetArrayLength(farRgba) >= (jsize)((size_t)nFar * nFar * 4)) {
    farBuf.resize((size_t)nFar * nFar * 4);
    env->GetByteArrayRegion(farRgba, 0, (jsize)farBuf.size(), reinterpret_cast<jbyte*>(farBuf.data()));
  }
  if (fineBuf.empty() && farBuf.empty()) return nullptr;

  std::vector<float> cum((size_t)nAz * nDist);
  bake::buildHorizonProfileCpp(
      fineBuf.empty() ? nullptr : fineBuf.data(), fineBuf.empty() ? 0 : nFine, fineSpan, fineU, fineV,
      farBuf.empty() ? nullptr : farBuf.data(), farBuf.empty() ? 0 : nFar, farSpan, farU, farV,
      eyeM, nAz, azStep, nDist, distStep, maxDist, refrK, cum.data());
  jbyteArray arr = env->NewByteArray((jsize)(cum.size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(cum.size() * sizeof(float)), reinterpret_cast<const jbyte*>(cum.data()));
  return arr;
}

// 도시 마스크 + 포장 SDF(1024²) + 가로등 빛 웅덩이 + 고해상도 수면 래스터화 → UMK2 바이너리. 취소 시 nullptr.
// ints = [size, pSize, bldSize, cmdCount], scalars = [halfM, pHalf]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeRasterizeUrbanMask(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jbyteArray cmdMetaBytes, jbyteArray cmdCoordsBytes, jlong gen) {
  if (!intsArr || !scalarsArr || !cmdMetaBytes || !cmdCoordsBytes) return nullptr;
  if (env->GetArrayLength(intsArr) < 4 || env->GetArrayLength(scalarsArr) < 2) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_URBAN, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int size = iv[0], pSize = iv[1], bldSize = iv[2], cmdCount = iv[3];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (size <= 0 || pSize <= 0 || bldSize <= 0 || cmdCount < 0) return nullptr;
  if (env->GetArrayLength(cmdMetaBytes) < (jsize)((size_t)cmdCount * 4 * sizeof(float))) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  double halfM = sc[0], pHalf = sc[1];
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);

  std::vector<float> meta((size_t)cmdCount * 4);
  if (cmdCount > 0) env->GetByteArrayRegion(cmdMetaBytes, 0, (jsize)(meta.size() * 4), reinterpret_cast<jbyte*>(meta.data()));
  jsize coordLen = env->GetArrayLength(cmdCoordsBytes);
  std::vector<float> coords((size_t)coordLen / 4);
  if (coordLen > 0) env->GetByteArrayRegion(cmdCoordsBytes, 0, coordLen, reinterpret_cast<jbyte*>(coords.data()));

  auto packed = bake::rasterizeUrbanMaskPacked(size, pSize, bldSize, halfM, pHalf, cmdCount, meta.data(), coords.data(), coords.size(), cancel);
  if (packed.empty() || cancel.isCancelled()) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 지구본 야경 텍스처 다운샘플링(2048×1024 RGBA8, 동기 JSI).
// ints = [srcW, srcH, dstW, dstH]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildNightTexture(
    JNIEnv* env, jobject, jintArray intsArr, jbyteArray srcBytes) {
  if (!intsArr || !srcBytes || env->GetArrayLength(intsArr) < 4) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int srcW = iv[0], srcH = iv[1], dstW = iv[2], dstH = iv[3];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) return nullptr;
  if (env->GetArrayLength(srcBytes) < (jsize)((size_t)srcW * srcH)) return nullptr;

  std::vector<uint8_t> src((size_t)srcW * srcH);
  env->GetByteArrayRegion(srcBytes, 0, (jsize)src.size(), reinterpret_cast<jbyte*>(src.data()));
  std::vector<uint8_t> out((size_t)dstW * dstH * 4);
  bake::buildNightTextureRgba(srcW, srcH, dstW, dstH, src.data(), out.data());
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 지구본 3D 지형 메시 정점 변위 + 법선 + 고도 속성 일괄 계산 → packed float32[vertCount * 10] (pos3, norm3, sphereNorm3, elev1).
// ints = [vertCount, indexCount, demW, demH, lmW, lmH]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildEarthTerrainMesh(
    JNIEnv* env, jobject, jintArray intsArr, jdouble vertExag,
    jbyteArray demElevBytes, jbyteArray lmRgbaBytes, jbyteArray posBytes, jbyteArray idxBytes) {
  if (!intsArr || !demElevBytes || !posBytes || !idxBytes || env->GetArrayLength(intsArr) < 6) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int vertCount = iv[0], indexCount = iv[1], demW = iv[2], demH = iv[3], lmW = iv[4], lmH = iv[5];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (vertCount <= 0 || indexCount <= 0 || demW <= 0 || demH <= 0) return nullptr;
  if (env->GetArrayLength(demElevBytes) < (jsize)((size_t)demW * demH * 4)) return nullptr;
  if (env->GetArrayLength(posBytes) < (jsize)((size_t)vertCount * 3 * 4)) return nullptr;
  if (env->GetArrayLength(idxBytes) < (jsize)((size_t)indexCount * 4)) return nullptr;

  std::vector<float> demElev((size_t)demW * demH);
  env->GetByteArrayRegion(demElevBytes, 0, (jsize)(demElev.size() * 4), reinterpret_cast<jbyte*>(demElev.data()));
  std::vector<uint8_t> lmRgba;
  if (lmW > 0 && lmH > 0 && lmRgbaBytes && env->GetArrayLength(lmRgbaBytes) >= (jsize)((size_t)lmW * lmH * 4)) {
    lmRgba.resize((size_t)lmW * lmH * 4);
    env->GetByteArrayRegion(lmRgbaBytes, 0, (jsize)lmRgba.size(), reinterpret_cast<jbyte*>(lmRgba.data()));
  }
  std::vector<float> posIn((size_t)vertCount * 3);
  env->GetByteArrayRegion(posBytes, 0, (jsize)(posIn.size() * 4), reinterpret_cast<jbyte*>(posIn.data()));
  std::vector<uint32_t> idxIn((size_t)indexCount);
  env->GetByteArrayRegion(idxBytes, 0, (jsize)(idxIn.size() * 4), reinterpret_cast<jbyte*>(idxIn.data()));

  std::vector<float> out((size_t)vertCount * 10);
  float* posOut = out.data();
  float* normOut = posOut + (size_t)vertCount * 3;
  float* sphereNormOut = normOut + (size_t)vertCount * 3;
  float* elevOut = sphereNormOut + (size_t)vertCount * 3;
  bake::buildEarthTerrainMeshCpp(
      vertCount, indexCount, vertExag, demW, demH, demElev.data(),
      lmRgba.empty() ? 0 : lmW, lmRgba.empty() ? 0 : lmH, lmRgba.empty() ? nullptr : lmRgba.data(),
      posIn.data(), idxIn.data(), posOut, normOut, sphereNormOut, elevOut);

  jbyteArray arr = env->NewByteArray((jsize)(out.size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(out.size() * sizeof(float)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// ── 캔버스 2D 후처리 · 하늘 합성 커널 (canvas_bake.h) ──

// 1) 프레임 캔버스 누적 합성 (average / lighten) → float32[pixelCount * 4]. 취소 시 nullptr.
// ints = [pixelCount, mode(0=average,1=lighten), count]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeCanvasCompositeFrame(
    JNIEnv* env, jobject, jintArray intsArr, jbyteArray accumBytes, jbyteArray srcRgbaBytes, jlong gen) {
  if (!intsArr || !srcRgbaBytes || env->GetArrayLength(intsArr) < 3) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int pixelCount = iv[0], mode = iv[1], count = iv[2];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (pixelCount <= 0) return nullptr;
  if (env->GetArrayLength(srcRgbaBytes) < (jsize)((size_t)pixelCount * 4)) return nullptr;

  std::vector<uint8_t> srcRgba((size_t)pixelCount * 4);
  env->GetByteArrayRegion(srcRgbaBytes, 0, (jsize)srcRgba.size(), reinterpret_cast<jbyte*>(srcRgba.data()));

  std::vector<float> accumIn;
  if (count > 0) {
    if (!accumBytes || env->GetArrayLength(accumBytes) < (jsize)((size_t)pixelCount * 4 * sizeof(float))) return nullptr;
    accumIn.resize((size_t)pixelCount * 4);
    env->GetByteArrayRegion(accumBytes, 0, (jsize)(accumIn.size() * sizeof(float)), reinterpret_cast<jbyte*>(accumIn.data()));
  }

  std::vector<float> out((size_t)pixelCount * 4);
  if (!bake::canvasCompositeFrameStep(
      pixelCount, mode, count,
      accumIn.empty() ? nullptr : accumIn.data(),
      srcRgba.data(), out.data(), cancel)) return nullptr;
  if (cancel.isCancelled()) return nullptr;

  jbyteArray arr = env->NewByteArray((jsize)(out.size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(out.size() * sizeof(float)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 2) 누적 캔버스 해소: mode 0 = float32(0..255) → RGBA8, mode 1 = ACCUM_RESOLVE_FRAG → float32 RGBA. 취소 시 nullptr.
// ints = [w, h, mode, encodeAccum, useFixedGround]
// scalars = [gain, asinhK, shadowLift, dither]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeCanvasResolveAccum(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jbyteArray accumBytes, jbyteArray baseBytes, jlong gen) {
  if (!intsArr || !accumBytes || env->GetArrayLength(intsArr) < 5) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int w = iv[0], h = iv[1], mode = iv[2], encodeAccum = iv[3], useFixedGround = iv[4];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (w <= 0 || h <= 0) return nullptr;
  const size_t nFloats = (size_t)w * h * 4;
  if (env->GetArrayLength(accumBytes) < (jsize)(nFloats * sizeof(float))) return nullptr;

  std::vector<float> accumIn(nFloats);
  env->GetByteArrayRegion(accumBytes, 0, (jsize)(nFloats * sizeof(float)), reinterpret_cast<jbyte*>(accumIn.data()));

  if (mode == 0) {
    std::vector<uint8_t> out((size_t)w * h * 4);
    if (!bake::canvasFloatToRgba8(w, h, accumIn.data(), out.data(), cancel)) return nullptr;
    if (cancel.isCancelled()) return nullptr;
    jbyteArray arr = env->NewByteArray((jsize)out.size());
    env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
    return arr;
  }

  if (!scalarsArr || env->GetArrayLength(scalarsArr) < 4) return nullptr;
  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  double gain = sc[0], asinhK = sc[1], shadowLift = sc[2], dither = sc[3];
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);

  std::vector<float> baseIn;
  if (useFixedGround != 0 && baseBytes && env->GetArrayLength(baseBytes) >= (jsize)(nFloats * sizeof(float))) {
    baseIn.resize(nFloats);
    env->GetByteArrayRegion(baseBytes, 0, (jsize)(nFloats * sizeof(float)), reinterpret_cast<jbyte*>(baseIn.data()));
  }

  std::vector<float> out(nFloats);
  if (!bake::canvasResolveAccumF32(
      w, h, encodeAccum, useFixedGround, gain, asinhK, shadowLift, dither,
      accumIn.data(), baseIn.empty() ? nullptr : baseIn.data(), out.data(), cancel)) return nullptr;
  if (cancel.isCancelled()) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)(nFloats * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(nFloats * sizeof(float)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 3) SceneComposer 2D 후처리 합성 파이프라인 → float32[w * h * 4]. 취소 시 nullptr.
// ints = [w, h, bloomW, bloomH, encodeSrgb, hasRay]
// scalars = [bloomStrength, threshold, knee, rayStrength, dither]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeCanvasSkyPost(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jbyteArray sceneBytes, jbyteArray rayBytes, jlong gen) {
  if (!intsArr || !scalarsArr || !sceneBytes) return nullptr;
  if (env->GetArrayLength(intsArr) < 6 || env->GetArrayLength(scalarsArr) < 5) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int w = iv[0], h = iv[1], bloomW = iv[2], bloomH = iv[3], encodeSrgb = iv[4], hasRay = iv[5];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (w <= 0 || h <= 0) return nullptr;
  const size_t nFloats = (size_t)w * h * 4;
  if (env->GetArrayLength(sceneBytes) < (jsize)(nFloats * sizeof(float))) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  double bloomStr = sc[0], thr = sc[1], knee = sc[2], rayStr = sc[3], dither = sc[4];
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);

  std::vector<float> sceneIn(nFloats);
  env->GetByteArrayRegion(sceneBytes, 0, (jsize)(nFloats * sizeof(float)), reinterpret_cast<jbyte*>(sceneIn.data()));

  std::vector<float> rayIn;
  if (hasRay != 0 && rayBytes && env->GetArrayLength(rayBytes) >= (jsize)((size_t)w * h * sizeof(float))) {
    rayIn.resize((size_t)w * h);
    env->GetByteArrayRegion(rayBytes, 0, (jsize)(rayIn.size() * sizeof(float)), reinterpret_cast<jbyte*>(rayIn.data()));
  }

  std::vector<float> out(nFloats);
  if (!bake::canvasSkyPostProcess(
      w, h, bloomW, bloomH, encodeSrgb, hasRay,
      bloomStr, thr, knee, rayStr, dither,
      sceneIn.data(), rayIn.empty() ? nullptr : rayIn.data(), out.data(), cancel)) return nullptr;
  if (cancel.isCancelled()) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)(nFloats * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(nFloats * sizeof(float)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 4) CloudTopView 2×2 미리곱 알파 다운샘플링 → RGBA8[size * size * 4]. 취소 시 nullptr.
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeCanvasDownsample2x2(
    JNIEnv* env, jobject, jint size, jbyteArray rawRgbaBytes, jlong gen) {
  if (size <= 0 || !rawRgbaBytes) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  const size_t inBytes = (size_t)(size * 2) * (size * 2) * 4;
  if (env->GetArrayLength(rawRgbaBytes) < (jsize)inBytes) return nullptr;

  std::vector<uint8_t> rawIn(inBytes);
  env->GetByteArrayRegion(rawRgbaBytes, 0, (jsize)inBytes, reinterpret_cast<jbyte*>(rawIn.data()));
  std::vector<uint8_t> out((size_t)size * size * 4);
  if (!bake::canvasDownsamplePremul2x2(size, rawIn.data(), out.data(), cancel)) return nullptr;
  if (cancel.isCancelled()) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 5) 지상 구름 그림자 투과율 캔버스 → RGBA8[px*px*4] + float32[px*px] (총 px*px*8 바이트). 취소 시 nullptr.
// ints = [px, azSteps, elevCount, hasLow, hasMid, hasHigh]
// scalars = [halfM, sunAltDeg, sunAzDeg, tauLow, tauMid, tauHigh]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeCanvasCloudShadow(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jdoubleArray elevsArr, jdoubleArray coversArr, jlong gen) {
  if (!intsArr || !scalarsArr || !elevsArr || !coversArr) return nullptr;
  if (env->GetArrayLength(intsArr) < 6 || env->GetArrayLength(scalarsArr) < 6) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int px = iv[0], azSteps = iv[1], elevCount = iv[2];
  int hasLayer[3] = { iv[3], iv[4], iv[5] };
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (px <= 0 || azSteps <= 0 || elevCount <= 0) return nullptr;
  if (env->GetArrayLength(elevsArr) < elevCount) return nullptr;
  if (env->GetArrayLength(coversArr) < 3 * azSteps * elevCount) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  double halfM = sc[0], sunAlt = sc[1], sunAz = sc[2];
  double tau[3] = { sc[3], sc[4], sc[5] };
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);

  jdouble* el = env->GetDoubleArrayElements(elevsArr, nullptr);
  jdouble* cv = env->GetDoubleArrayElements(coversArr, nullptr);

  const size_t rgbaLen = (size_t)px * px * 4;
  const size_t floatLen = (size_t)px * px * sizeof(float);
  std::vector<uint8_t> out(rgbaLen + floatLen);
  std::vector<float> relF32((size_t)px * px);
  bool ok = bake::canvasCloudShadowMap(px, azSteps, elevCount, hasLayer, halfM, sunAlt, sunAz, tau, el, cv, out.data(), relF32.data(), cancel);

  env->ReleaseDoubleArrayElements(elevsArr, el, JNI_ABORT);
  env->ReleaseDoubleArrayElements(coversArr, cv, JNI_ABORT);
  if (!ok || cancel.isCancelled()) return nullptr;

  std::memcpy(out.data() + rgbaLen, relF32.data(), floatLen);
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 6a) RGBA8 → Rec.709 휘도 float32[pixelCount]. 취소 시 nullptr.
// ints = [pixelCount]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeCanvasRgbaToLuma(
    JNIEnv* env, jobject, jintArray intsArr, jbyteArray rgbaBytes, jlong gen) {
  if (!intsArr || !rgbaBytes || env->GetArrayLength(intsArr) < 1) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int pixelCount = iv[0];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (pixelCount <= 0 || env->GetArrayLength(rgbaBytes) < (jsize)((size_t)pixelCount * 4)) return nullptr;

  std::vector<uint8_t> rgba((size_t)pixelCount * 4);
  env->GetByteArrayRegion(rgbaBytes, 0, (jsize)rgba.size(), reinterpret_cast<jbyte*>(rgba.data()));
  std::vector<float> out((size_t)pixelCount);
  if (!bake::canvasRgbaToLumaF32(pixelCount, rgba.data(), out.data(), cancel)) return nullptr;
  if (cancel.isCancelled()) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)(out.size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(out.size() * sizeof(float)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 6b) 광학 후처리 2D 마스크 3장(maskA, maskB, geom) RGBA8 패킹 → 3 * gridW * gridH * 4 바이트. 취소 시 nullptr.
// ints = [gridW, gridH, horizonCols, flagsMask]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeCanvasPackOpticalMasks(
    JNIEnv* env, jobject, jintArray intsArr, jbyteArray horizonBytes, jbyteArray gridsBytes, jlong gen) {
  if (!intsArr || !horizonBytes || !gridsBytes || env->GetArrayLength(intsArr) < 4) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_CANVAS, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int gridW = iv[0], gridH = iv[1], horizonCols = iv[2], flagsMask = iv[3];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (gridW <= 0 || gridH <= 0 || horizonCols <= 0) return nullptr;
  const size_t nCells = (size_t)gridW * gridH;
  if (env->GetArrayLength(horizonBytes) < (jsize)((size_t)horizonCols * sizeof(float))) return nullptr;
  if (env->GetArrayLength(gridsBytes) < (jsize)(nCells * 10 * sizeof(float))) return nullptr;

  std::vector<float> horizon((size_t)horizonCols);
  env->GetByteArrayRegion(horizonBytes, 0, (jsize)(horizon.size() * sizeof(float)), reinterpret_cast<jbyte*>(horizon.data()));
  std::vector<float> grids(nCells * 10);
  env->GetByteArrayRegion(gridsBytes, 0, (jsize)(grids.size() * sizeof(float)), reinterpret_cast<jbyte*>(grids.data()));

  std::vector<uint8_t> out(nCells * 12);
  if (!bake::canvasPackOpticalMasks(gridW, gridH, horizonCols, flagsMask, horizon.data(), grids.data(), out.data(), cancel)) return nullptr;
  if (cancel.isCancelled()) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 먼 건물 불빛 · 윤곽 · 가로등 → FRL3 (far_lights_bake.h)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildFarLights(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto packed = bake::buildFarLights(in.data(), in.size());
  if (packed.empty() || packed.size() > (size_t)96 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 먼 건물 타일 풀기 + 보이는 것 고르기 (far_select_bake.h)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeSelectFarBuildings(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto packed = bake::selectFarBuildings(in.data(), in.size());
  if (packed.empty() || packed.size() > (size_t)192 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 물 위 건물을 받치는 판 (water_pontoon_bake.h)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildPontoons(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto packed = bake::buildPontoons(in.data(), in.size());
  if (packed.empty() || packed.size() > (size_t)96 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 초고층 타일에서 입체로 세울 먼 건물 고르기 (far_landmark_bake.h)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeSelectLandmarks(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto packed = bake::selectLandmarks(in.data(), in.size());
  if (packed.empty() || packed.size() > (size_t)192 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 건물 메시를 저장용(BLM2)으로 싸는 정점 조각 하나 (building_pack_bake.h)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativePackBuildingMesh(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto packed = bake::packBuildingMesh(in.data(), in.size());
  if (packed.empty() || packed.size() > (size_t)96 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 건물 메시 → 그래픽카드용 정수 정점 (building_verts_bake.h)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativePackBuildingVerts(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto packed = bake::packBuildingVerts(in.data(), in.size());
  if (packed.empty() || packed.size() > (size_t)96 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 가까운 건물의 벽 · 지붕을 잘게 나눔 (near_walls_bake.h)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeRefineNearWalls(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto refined = bake::refineNearWalls(in.data(), in.size());
  if (refined.empty() || refined.size() > (size_t)96 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)refined.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)refined.size(), reinterpret_cast<const jbyte*>(refined.data()));
  return arr;
}

// 먼 땅 고도 타일 풀기 · 잇기 · 바다 가르기 (far_dem_bake.h)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeDecodeFarDem(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto decoded = bake::decodeFarDem(in.data(), in.size());
  if (decoded.empty() || decoded.size() > (size_t)96 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)decoded.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)decoded.size(), reinterpret_cast<const jbyte*>(decoded.data()));
  return arr;
}

// 근경 정밀 지면(건물거리·광장SDF·보행로SDF) 래스터화 (near_ground_bake.h)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeRasterNearGround(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto out = bake::rasterNearGroundCpp(in.data(), in.size());
  if (out.empty() || out.size() > (size_t)32 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 초원거리 지평선(15~150 km) DEM 레이마칭 (far_horizon_bake.h)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeRaymarchFarHorizonRing(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto out = bake::raymarchFarHorizonRingCpp(in.data(), in.size());
  if (out.empty() || out.size() > (size_t)32 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 사진/AR 컴퓨터비전 핫루프 동기 커널 (photo_cv_bake.h)
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativePhotoCvOp(JNIEnv* env, jobject, jbyteArray inBytes) {
  if (!inBytes) return nullptr;
  std::vector<uint8_t> in((size_t)env->GetArrayLength(inBytes));
  env->GetByteArrayRegion(inBytes, 0, (jsize)in.size(), reinterpret_cast<jbyte*>(in.data()));
  const auto out = bake::photoCvOpCpp(in.data(), in.size());
  if (out.empty() || out.size() > (size_t)32 * 1024 * 1024) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  if (!arr) return nullptr;
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 원거리 + 틈메우기 도시 불빛 점 → CLP1 바이너리 번들.
// ints = [mapW, mapH, maxPoints, occPtCount]
// scalars = [lat0, lon0, minDistKm, maxDistKm, minL]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildCityLightPoints(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jbyteArray mapBytes, jbyteArray occBytes, jlong gen) {
  if (!intsArr || !scalarsArr || !mapBytes || env->GetArrayLength(intsArr) < 4 || env->GetArrayLength(scalarsArr) < 5) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_BUILDINGS, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int mapW = iv[0], mapH = iv[1], maxPoints = iv[2], occPtCount = iv[3];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (mapW <= 0 || mapH <= 0 || maxPoints <= 0 || occPtCount < 0) return nullptr;
  if (env->GetArrayLength(mapBytes) < (jsize)((size_t)mapW * mapH)) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  double scalars[5];
  std::memcpy(scalars, sc, sizeof(scalars));
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);

  std::vector<uint8_t> mapData((size_t)mapW * mapH);
  env->GetByteArrayRegion(mapBytes, 0, (jsize)mapData.size(), reinterpret_cast<jbyte*>(mapData.data()));
  std::vector<float> occPts;
  if (occPtCount > 0 && occBytes && env->GetArrayLength(occBytes) >= (jsize)((size_t)occPtCount * 2 * sizeof(float))) {
    occPts.resize((size_t)occPtCount * 2);
    env->GetByteArrayRegion(occBytes, 0, (jsize)(occPts.size() * sizeof(float)), reinterpret_cast<jbyte*>(occPts.data()));
  }

  auto packed = bake::buildCityLightPointsPacked(
      mapW, mapH, maxPoints, occPts.empty() ? 0 : occPtCount,
      scalars, mapData.data(), occPts.empty() ? nullptr : occPts.data(), cancel);
  if (packed.empty() || cancel.isCancelled()) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 전지구 성긴 기상 격자(구면 Barnes 2-pass) → RGBA8(dstW*dstH*4). ints=[dstW,dstH,sampleCount], scalars=[sigmaDeg,gamma].
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBakeGlobalCloudGrid(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jdoubleArray samplesArr) {
  if (!intsArr || !scalarsArr || !samplesArr) return nullptr;
  if (env->GetArrayLength(intsArr) < 3 || env->GetArrayLength(scalarsArr) < 2) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int dstW = iv[0], dstH = iv[1], sampleCount = iv[2];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (dstW <= 0 || dstH <= 0 || sampleCount < 0) return nullptr;
  if (sampleCount > 0 && env->GetArrayLength(samplesArr) < sampleCount * 6) return nullptr;
  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  double sigmaDeg = sc[0], gamma = sc[1];
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  jdouble* sm = sampleCount > 0 ? env->GetDoubleArrayElements(samplesArr, nullptr) : nullptr;
  std::vector<uint8_t> out((size_t)dstW * dstH * 4);
  bool ok = bake::bakeGlobalCloudGridRgba(dstW, dstH, sampleCount, sigmaDeg, gamma, sm, out.data());
  if (sm) env->ReleaseDoubleArrayElements(samplesArr, sm, JNI_ABORT);
  if (!ok) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 광역 3D 과장 지형 메시 생성 → packed float32[gridW*gridH*9] (pos3, norm3, uv2, elev1).
// ints=[gridW, gridH, demW, demH], scalars=[spanKm, vertExag, curvatureStrength].
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildRegionalTerrainMesh(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jbyteArray demRgbaBytes) {
  if (!intsArr || !scalarsArr || env->GetArrayLength(intsArr) < 4 || env->GetArrayLength(scalarsArr) < 3) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int gridW = iv[0], gridH = iv[1], demW = iv[2], demH = iv[3];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (gridW < 2 || gridH < 2) return nullptr;
  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  double spanKm = sc[0], vertExag = sc[1], curvStr = sc[2];
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  std::vector<uint8_t> demBuf;
  if (demW > 0 && demH > 0 && demRgbaBytes && env->GetArrayLength(demRgbaBytes) >= (jsize)((size_t)demW * demH * 4)) {
    demBuf.resize((size_t)demW * demH * 4);
    env->GetByteArrayRegion(demRgbaBytes, 0, (jsize)demBuf.size(), reinterpret_cast<jbyte*>(demBuf.data()));
  }
  std::vector<float> out((size_t)gridW * gridH * 9);
  bool ok = bake::buildRegionalTerrainMeshCpp(
      gridW, gridH, spanKm, vertExag, curvStr,
      demBuf.empty() ? 0 : demW, demBuf.empty() ? 0 : demH, demBuf.empty() ? nullptr : demBuf.data(),
      out.data());
  if (!ok) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)(out.size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(out.size() * sizeof(float)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 위성 브릿지 도시 높이 격자 채우기 → RGBA8(px*px*4). ints=[px], polyBytes/roadBytes = float32 LE 배열(city_raster_bake.h).
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeCityRaster(
    JNIEnv* env, jobject, jintArray intsArr, jbyteArray polyBytes, jbyteArray roadBytes) {
  if (!intsArr || !polyBytes || !roadBytes || env->GetArrayLength(intsArr) < 1) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  const int px = iv[0];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (px <= 0 || px > 4096) return nullptr;
  std::vector<float> polys((size_t)env->GetArrayLength(polyBytes) / sizeof(float));
  std::vector<float> roads((size_t)env->GetArrayLength(roadBytes) / sizeof(float));
  if (!polys.empty()) env->GetByteArrayRegion(polyBytes, 0, (jsize)(polys.size() * sizeof(float)), reinterpret_cast<jbyte*>(polys.data()));
  if (!roads.empty()) env->GetByteArrayRegion(roadBytes, 0, (jsize)(roads.size() * sizeof(float)), reinterpret_cast<jbyte*>(roads.data()));
  std::vector<uint8_t> out((size_t)px * px * 4, 0);
  bake::fillCityShapesCpp(px, polys.data(), polys.size(), roads.data(), roads.size(), out.data());
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 전지구 대기 대순환 12개월 바람장 아틀라스 → 1440×540×4 RGBA8.
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeBuildGlobalWindAtlas(
    JNIEnv* env, jobject, jint year) {
  constexpr size_t bytes = 1440ULL * 540ULL * 4ULL;
  std::vector<uint8_t> out(bytes);
  bake::buildGlobalWindAtlasRgba((int)year, out.data());
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 외해 연결 바다 마스크 BFS + 3×3 팽창 → size*size uint8(0/255).
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeConnectedSeaMask(
    JNIEnv* env, jobject, jint size, jbyteArray rgbaBytes) {
  if (size <= 0 || !rgbaBytes) return nullptr;
  const size_t needIn = (size_t)size * (size_t)size * 4;
  if ((size_t)env->GetArrayLength(rgbaBytes) < needIn) return nullptr;
  std::vector<uint8_t> rgba(needIn);
  env->GetByteArrayRegion(rgbaBytes, 0, (jsize)needIn, reinterpret_cast<jbyte*>(rgba.data()));
  std::vector<uint8_t> out((size_t)size * (size_t)size, 0);
  if (!bake::computeConnectedSeaMaskCpp(rgba.data(), (int)size, out.data())) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)out.size());
  env->SetByteArrayRegion(arr, 0, (jsize)out.size(), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// AR/Photo 360° 지평선 프로필 병렬 계산 → float32[n].
// ints = [nFine, nCoarse]
// scalars = [fineSpanM, fineObsU, fineObsV, coarseSpanM, coarseObsU, coarseObsV, eyeElevM, stepDeg, nearM, farM, growth]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeArHorizonProfile(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jbyteArray fineRgba, jbyteArray coarseRgba) {
  if (!intsArr || !scalarsArr) return nullptr;
  if (env->GetArrayLength(intsArr) < 2 || env->GetArrayLength(scalarsArr) < 11) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int nFine = iv[0], nCoarse = iv[1];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  double fineSpan = sc[0], fineU = sc[1], fineV = sc[2];
  double coarseSpan = sc[3], coarseU = sc[4], coarseV = sc[5];
  double eyeElevM = sc[6], stepDeg = sc[7], nearM = sc[8], farM = sc[9], growth = sc[10];
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  if (stepDeg <= 0.0) return nullptr;
  int n = (int)std::llround(360.0 / stepDeg);
  if (n <= 0 || n > 14400) return nullptr;

  std::vector<uint8_t> fineBuf;
  if (nFine > 0 && fineRgba && (size_t)env->GetArrayLength(fineRgba) >= (size_t)nFine * nFine * 4) {
    fineBuf.resize((size_t)nFine * nFine * 4);
    env->GetByteArrayRegion(fineRgba, 0, (jsize)fineBuf.size(), reinterpret_cast<jbyte*>(fineBuf.data()));
  }
  std::vector<uint8_t> coarseBuf;
  if (nCoarse > 0 && coarseRgba && (size_t)env->GetArrayLength(coarseRgba) >= (size_t)nCoarse * nCoarse * 4) {
    coarseBuf.resize((size_t)nCoarse * nCoarse * 4);
    env->GetByteArrayRegion(coarseRgba, 0, (jsize)coarseBuf.size(), reinterpret_cast<jbyte*>(coarseBuf.data()));
  }
  if (fineBuf.empty() && coarseBuf.empty()) return nullptr;

  std::vector<float> out((size_t)n);
  int written = bake::arHorizonProfileCpp(
      fineBuf.empty() ? nullptr : fineBuf.data(), fineBuf.empty() ? 0 : nFine, fineSpan, fineU, fineV,
      coarseBuf.empty() ? nullptr : coarseBuf.data(), coarseBuf.empty() ? 0 : nCoarse, coarseSpan, coarseU, coarseV,
      eyeElevM, stepDeg, nearM, farM, growth, out.data());
  if (written != n) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)(out.size() * sizeof(float)));
  env->SetByteArrayRegion(arr, 0, (jsize)(out.size() * sizeof(float)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}

// 비압축 MVT(.pbf) 타일 묶음에서 직접 Protobuf 디코드 + 도시 마스크 UMK2 원스톱 래스터화. 취소 시 nullptr.
// ints = [size, pSize, bldSize, tileCount]
// scalars = [centerLat, centerLon, halfM, pHalf]
// tileMeta = [z0, x0, y0, len0, ...]
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeRasterizeUrbanMaskFromPbf(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jintArray tileMetaArr, jbyteArray tileBytes, jlong gen) {
  if (!intsArr || !scalarsArr || !tileMetaArr || !tileBytes) return nullptr;
  if (env->GetArrayLength(intsArr) < 4 || env->GetArrayLength(scalarsArr) < 4) return nullptr;
  auto cancel = bake::CancelToken::forChannel(bake::BAKE_CH_URBAN, gen > 0 ? (uint64_t)gen : 0ULL);
  if (cancel.isCancelled()) return nullptr;

  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  int size = iv[0], pSize = iv[1], bldSize = iv[2], tileCount = iv[3];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  if (size <= 0 || pSize <= 0 || bldSize <= 0 || tileCount <= 0) return nullptr;
  if (env->GetArrayLength(tileMetaArr) < tileCount * 4) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  double centerLat = sc[0], centerLon = sc[1], halfM = sc[2], pHalf = sc[3];
  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);

  std::vector<int32_t> meta((size_t)tileCount * 4);
  env->GetIntArrayRegion(tileMetaArr, 0, tileCount * 4, reinterpret_cast<jint*>(meta.data()));
  jsize totalLen = env->GetArrayLength(tileBytes);
  if (totalLen <= 0) return nullptr;
  std::vector<uint8_t> raw((size_t)totalLen);
  env->GetByteArrayRegion(tileBytes, 0, totalLen, reinterpret_cast<jbyte*>(raw.data()));

  auto packed = bake::rasterizeUrbanMaskFromPbfPacked(
      size, pSize, bldSize, centerLat, centerLon, halfM, pHalf,
      tileCount, meta.data(), raw.data(), raw.size(), cancel);
  if (packed.empty() || cancel.isCancelled()) return nullptr;
  jbyteArray arr = env->NewByteArray((jsize)packed.size());
  env->SetByteArrayRegion(arr, 0, (jsize)packed.size(), reinterpret_cast<const jbyte*>(packed.data()));
  return arr;
}

// 거시 운량 고리 변분 자료동화(3D-Var + Advection-Diffusion-OU + Huber-IRLS) → double[nLow + nMid + 1] (마지막 원소 = 기여 관측소 수).
// ints = [nLow, nMid, nStations], scalars = [windLowU, windLowV, windMidU, windMidV, bgSigLow, bgSigMid].
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_pplaner_nativebake_NativeBakeModule_nativeAssimilateMacroRing(
    JNIEnv* env, jobject, jintArray intsArr, jdoubleArray scalarsArr, jdoubleArray stationsArr, jdoubleArray ringArr) {
  if (!intsArr || !scalarsArr || !ringArr) return nullptr;
  if (env->GetArrayLength(intsArr) < 3 || env->GetArrayLength(scalarsArr) < 6) return nullptr;
  jint* iv = env->GetIntArrayElements(intsArr, nullptr);
  const int nLow = iv[0], nMid = iv[1], nStations = iv[2];
  env->ReleaseIntArrayElements(intsArr, iv, JNI_ABORT);
  const int totalPts = nLow + nMid;
  if (nLow < 0 || nMid < 0 || nStations < 0 || totalPts <= 0) return nullptr;
  if (env->GetArrayLength(ringArr) < totalPts * 3) return nullptr;
  if (nStations > 0 && (!stationsArr || env->GetArrayLength(stationsArr) < nStations * 7)) return nullptr;

  jdouble* sc = env->GetDoubleArrayElements(scalarsArr, nullptr);
  jdouble* st = (nStations > 0 && stationsArr) ? env->GetDoubleArrayElements(stationsArr, nullptr) : nullptr;
  jdouble* rg = env->GetDoubleArrayElements(ringArr, nullptr);

  std::vector<double> out((size_t)totalPts + 1, 0.0);
  const int used = bake::assimilateMacroRingCpp(nLow, nMid, nStations, sc, st, rg, out.data());
  out[(size_t)totalPts] = (double)used;

  env->ReleaseDoubleArrayElements(scalarsArr, sc, JNI_ABORT);
  if (st) env->ReleaseDoubleArrayElements(stationsArr, st, JNI_ABORT);
  env->ReleaseDoubleArrayElements(ringArr, rg, JNI_ABORT);

  jbyteArray arr = env->NewByteArray((jsize)(out.size() * sizeof(double)));
  env->SetByteArrayRegion(arr, 0, (jsize)(out.size() * sizeof(double)), reinterpret_cast<const jbyte*>(out.data()));
  return arr;
}
