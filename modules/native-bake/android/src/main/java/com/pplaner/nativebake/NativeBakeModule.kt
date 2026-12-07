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

  override fun definition() = ModuleDefinition {
    Name("NativeBake")
    Function("info") { nativeInfo() }
    AsyncFunction("bench") { s: Int -> nativeBench(s).toList() }
  }
}
