package com.pplaner.nativebake

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.nio.ByteBuffer

/**
 * 날씨·파동장·지형·도시·지구본 굽기용 C++ 핵 모듈(안드로이드).
 * 계산은 JNI 로 C++(멀티스레드·NEON)에서 하고, AsyncFunction 은 Expo 가 JS 스레드 밖에서 돌립니다.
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
  private external fun nativeFlattenDemPatch(ints: IntArray, scalars: DoubleArray, rgbaBytes: ByteArray, coverBytes: ByteArray, waterBytes: ByteArray, fpLensBytes: ByteArray, fpCoordsBytes: ByteArray, paveBytes: ByteArray): ByteArray?
  private external fun nativeHorizonProfile(ints: IntArray, scalars: DoubleArray, fineRgba: ByteArray, farRgba: ByteArray): ByteArray?
  private external fun nativeRasterizeUrbanMask(ints: IntArray, scalars: DoubleArray, cmdMetaBytes: ByteArray, cmdCoordsBytes: ByteArray): ByteArray?
  private external fun nativeBuildNightTexture(ints: IntArray, srcBytes: ByteArray): ByteArray?
  private external fun nativeBuildEarthTerrainMesh(ints: IntArray, vertExag: Double, demElevBytes: ByteArray, lmRgbaBytes: ByteArray, posBytes: ByteArray, idxBytes: ByteArray): ByteArray?
  private external fun nativeCanvasCompositeFrame(ints: IntArray, accumBytes: ByteArray, srcRgbaBytes: ByteArray): ByteArray?
  private external fun nativeCanvasResolveAccum(ints: IntArray, scalars: DoubleArray, accumBytes: ByteArray, baseBytes: ByteArray): ByteArray?
  private external fun nativeCanvasSkyPost(ints: IntArray, scalars: DoubleArray, sceneBytes: ByteArray, rayBytes: ByteArray): ByteArray?
  private external fun nativeCanvasDownsample2x2(size: Int, rawRgbaBytes: ByteArray): ByteArray?
  private external fun nativeCanvasCloudShadow(ints: IntArray, scalars: DoubleArray, elevs: DoubleArray, covers: DoubleArray): ByteArray?
  private external fun nativeCanvasRgbaToLuma(ints: IntArray, rgbaBytes: ByteArray): ByteArray?
  private external fun nativeCanvasPackOpticalMasks(ints: IntArray, horizonBytes: ByteArray, gridsBytes: ByteArray): ByteArray?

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
    Function("horizonProfile") { ints: List<Int>, scalars: List<Double>, fineRgba: ByteArray, farRgba: ByteArray ->
      nativeHorizonProfile(ints.toIntArray(), scalars.toDoubleArray(), fineRgba, farRgba)
    }
    Function("buildNightTexture") { ints: List<Int>, srcBytes: ByteArray ->
      nativeBuildNightTexture(ints.toIntArray(), srcBytes)
    }
    Function("buildEarthTerrainMesh") { ints: List<Int>, vertExag: Double, demElevBytes: ByteArray, lmRgbaBytes: ByteArray, posBytes: ByteArray, idxBytes: ByteArray ->
      nativeBuildEarthTerrainMesh(ints.toIntArray(), vertExag, demElevBytes, lmRgbaBytes, posBytes, idxBytes)
    }
    Function("canvasDownsample2x2") { size: Int, rawRgbaBytes: ByteArray ->
      nativeCanvasDownsample2x2(size, rawRgbaBytes)
    }
    Function("canvasCloudShadow") { ints: List<Int>, scalars: List<Double>, elevs: List<Double>, covers: List<Double> ->
      nativeCanvasCloudShadow(ints.toIntArray(), scalars.toDoubleArray(), elevs.toDoubleArray(), covers.toDoubleArray())
    }
    Function("decodePngRgba") { pngBytes: ByteArray ->
      val opts = BitmapFactory.Options().apply {
        inPreferredConfig = Bitmap.Config.ARGB_8888
        inPremultiplied = false
        inScaled = false
      }
      val bmp = BitmapFactory.decodeByteArray(pngBytes, 0, pngBytes.size, opts) ?: return@Function null
      try {
        val w = bmp.width
        val h = bmp.height
        val out = ByteArray(8 + w * h * 4)
        out[0] = (w and 0xFF).toByte()
        out[1] = ((w ushr 8) and 0xFF).toByte()
        out[2] = ((w ushr 16) and 0xFF).toByte()
        out[3] = ((w ushr 24) and 0xFF).toByte()
        out[4] = (h and 0xFF).toByte()
        out[5] = ((h ushr 8) and 0xFF).toByte()
        out[6] = ((h ushr 16) and 0xFF).toByte()
        out[7] = ((h ushr 24) and 0xFF).toByte()
        val buf = ByteBuffer.wrap(out, 8, w * h * 4)
        bmp.copyPixelsToBuffer(buf)
        out
      } finally {
        bmp.recycle()
      }
    }
    AsyncFunction("bench") { s: Int -> nativeBench(s).toList() }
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
    AsyncFunction("flattenDemPatch") { ints: List<Int>, scalars: List<Double>, rgbaBytes: ByteArray, coverBytes: ByteArray, waterBytes: ByteArray, fpLensBytes: ByteArray, fpCoordsBytes: ByteArray, paveBytes: ByteArray ->
      nativeFlattenDemPatch(ints.toIntArray(), scalars.toDoubleArray(), rgbaBytes, coverBytes, waterBytes, fpLensBytes, fpCoordsBytes, paveBytes)
    }
    AsyncFunction("rasterizeUrbanMask") { ints: List<Int>, scalars: List<Double>, cmdMetaBytes: ByteArray, cmdCoordsBytes: ByteArray ->
      nativeRasterizeUrbanMask(ints.toIntArray(), scalars.toDoubleArray(), cmdMetaBytes, cmdCoordsBytes)
    }
    AsyncFunction("canvasCompositeFrame") { ints: List<Int>, accumBytes: ByteArray, srcRgbaBytes: ByteArray ->
      nativeCanvasCompositeFrame(ints.toIntArray(), accumBytes, srcRgbaBytes)
    }
    AsyncFunction("canvasResolveAccum") { ints: List<Int>, scalars: List<Double>, accumBytes: ByteArray, baseBytes: ByteArray ->
      nativeCanvasResolveAccum(ints.toIntArray(), scalars.toDoubleArray(), accumBytes, baseBytes)
    }
    AsyncFunction("canvasSkyPost") { ints: List<Int>, scalars: List<Double>, sceneBytes: ByteArray, rayBytes: ByteArray ->
      nativeCanvasSkyPost(ints.toIntArray(), scalars.toDoubleArray(), sceneBytes, rayBytes)
    }
    AsyncFunction("canvasDownsample2x2Async") { size: Int, rawRgbaBytes: ByteArray ->
      nativeCanvasDownsample2x2(size, rawRgbaBytes)
    }
    AsyncFunction("canvasCloudShadowAsync") { ints: List<Int>, scalars: List<Double>, elevs: List<Double>, covers: List<Double> ->
      nativeCanvasCloudShadow(ints.toIntArray(), scalars.toDoubleArray(), elevs.toDoubleArray(), covers.toDoubleArray())
    }
    AsyncFunction("canvasRgbaToLuma") { ints: List<Int>, rgbaBytes: ByteArray ->
      nativeCanvasRgbaToLuma(ints.toIntArray(), rgbaBytes)
    }
    AsyncFunction("canvasPackOpticalMasks") { ints: List<Int>, horizonBytes: ByteArray, gridsBytes: ByteArray ->
      nativeCanvasPackOpticalMasks(ints.toIntArray(), horizonBytes, gridsBytes)
    }
  }
}
