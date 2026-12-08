package com.pplaner.nativebake

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * 날씨·파동장 굽기용 C++ 핵 모듈(안드로이드). 계산은 JNI 로 C++(멀티스레드·NEON)에서 하고,
 * AsyncFunction 은 Expo 가 JS 스레드 밖에서 돌립니다 — 굽는 동안 JS 가 막히지 않습니다.
 */
class NativeBakeModule : Module() {
  companion object {
    init { System.loadLibrary("nativebake") }
  }

  private external fun nativeInfo(): String
  private external fun nativeBench(s: Int): DoubleArray
  private external fun nativeStratiform(s: Int, tileKm: Double, seed: Double, su: Double, sv: Double, dzKm: Double, flowN: Double, wu: Double, wv: Double): ByteArray
  private external fun nativeCirrus(s: Int, params: DoubleArray): ByteArray?
  private external fun nativeBakeWeather(s: Int, scalars: DoubleArray, layerSpecs: DoubleArray): ByteArray?
  private external fun nativeWave(ints: IntArray, scalars: DoubleArray, modes: DoubleArray): ByteArray?
  private external fun nativeWaveBakeProfile(ints: IntArray, scalars: DoubleArray, modes: DoubleArray, profile: DoubleArray): ByteArray?
  private external fun nativeBarnesMacro(ints: IntArray, scalars: DoubleArray, samples: DoubleArray): ByteArray?
  private external fun nativeFarSunMap(ints: IntArray, scalars: DoubleArray, ringPts: DoubleArray): ByteArray?
  private external fun nativeBuildBuildings(elemCount: Int, scalars: DoubleArray, metaBytes: ByteArray, coordBytes: ByteArray): ByteArray?
  private external fun nativeBuildingHeightTex(count: Int, size: Int, halfM: Double, topHBytes: ByteArray, ringStartBytes: ByteArray, ringBytes: ByteArray): ByteArray?

  override fun definition() = ModuleDefinition {
    Name("NativeBake")
    Function("info") { nativeInfo() }
    Function("barnesMacro") { ints: List<Int>, scalars: List<Double>, samples: List<Double> ->
      nativeBarnesMacro(ints.toIntArray(), scalars.toDoubleArray(), samples.toDoubleArray())
    }
    Function("farSunMap") { ints: List<Int>, scalars: List<Double>, ringPts: List<Double> ->
      nativeFarSunMap(ints.toIntArray(), scalars.toDoubleArray(), ringPts.toDoubleArray())
    }
    Function("buildingHeightTex") { count: Int, size: Int, halfM: Double, topHBytes: ByteArray, ringStartBytes: ByteArray, ringBytes: ByteArray ->
      nativeBuildingHeightTex(count, size, halfM, topHBytes, ringStartBytes, ringBytes)
    }
    AsyncFunction("bench") { s: Int -> nativeBench(s).toList() }
    // 판구름 원시장(float32 S*S, 리틀 엔디언 바이트) — JS stratiformField 와 같은 값.
    // p = [tileKm, seed, su, sv, dzKm, flowN, wu, wv] (Expo 함수 인자는 8개까지라 묶어서 받음)
    AsyncFunction("stratiform") { s: Int, p: List<Double> ->
      nativeStratiform(s, p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7])
    }
    AsyncFunction("cirrus") { s: Int, p: List<Double> ->
      nativeCirrus(s, p.toDoubleArray())
    }
    AsyncFunction("bakeWeather") { s: Int, scalars: List<Double>, layerSpecs: List<Double> ->
      nativeBakeWeather(s, scalars.toDoubleArray(), layerSpecs.toDoubleArray())
    }
    AsyncFunction("wave") { ints: List<Int>, scalars: List<Double>, modes: List<Double> ->
      nativeWave(ints.toIntArray(), scalars.toDoubleArray(), modes.toDoubleArray())
    }
    AsyncFunction("waveBakeProfile") { ints: List<Int>, scalars: List<Double>, modes: List<Double>, profile: List<Double> ->
      nativeWaveBakeProfile(ints.toIntArray(), scalars.toDoubleArray(), modes.toDoubleArray(), profile.toDoubleArray())
    }
    AsyncFunction("buildBuildings") { elemCount: Int, scalars: List<Double>, metaBytes: ByteArray, coordBytes: ByteArray ->
      nativeBuildBuildings(elemCount, scalars.toDoubleArray(), metaBytes, coordBytes)
    }
  }
}
