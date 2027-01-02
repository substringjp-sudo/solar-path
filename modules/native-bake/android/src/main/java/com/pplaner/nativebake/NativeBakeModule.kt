package com.pplaner.nativebake

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.typedarray.TypedArray
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream

/**
 * 날씨·파동장·지형·도시·지구본 굽기용 C++ 핵 모듈(안드로이드).
 * 계산은 JNI 로 C++(멀티스레드·NEON)에서 하고, AsyncFunction 은 Expo 가 JS 스레드 밖에서 돌립니다.
 */
class NativeBakeModule : Module() {
  companion object {
    init { System.loadLibrary("nativebake") }
    private const val CH_WEATHER = 0
    private const val CH_WAVE = 1
    private const val CH_CANVAS = 2
    private const val CH_BUILDINGS = 3
    private const val CH_DEM = 4
    private const val CH_URBAN = 5
  }

  private external fun nativeInfo(): String
  private external fun nativeAdvanceGeneration(channel: Int, reqGen: Long): Long
  private external fun nativeGetGeneration(channel: Int): Long
  private external fun nativeBench(s: Int): DoubleArray
  private external fun nativeStratiform(s: Int, tileKm: Double, seed: Double, su: Double, sv: Double, dzKm: Double, flowN: Double, wu: Double, wv: Double, gen: Long): ByteArray?
  private external fun nativeCirrus(s: Int, params: DoubleArray, gen: Long): ByteArray?
  private external fun nativeBakeWeather(s: Int, scalars: DoubleArray, layerSpecs: DoubleArray, gen: Long): ByteArray?
  private external fun nativeWave(ints: IntArray, scalars: DoubleArray, modes: DoubleArray, gen: Long): ByteArray?
  private external fun nativeWaveBakeProfile(ints: IntArray, scalars: DoubleArray, modes: DoubleArray, profile: DoubleArray, gen: Long): ByteArray?
  private external fun nativeBarnesMacro(ints: IntArray, scalars: DoubleArray, samples: DoubleArray): ByteArray?
  private external fun nativeFarSunMap(ints: IntArray, scalars: DoubleArray, ringPts: DoubleArray): ByteArray?
  private external fun nativeBuildDeckMesh(inputBytes: ByteArray): ByteArray?
  private external fun nativeBuildBakedBuildings(inputBytes: ByteArray): ByteArray?
  private external fun nativeBuildNearBuildings(inputBytes: ByteArray): DoubleArray?
  private external fun nativeTakeHeld(id: Double, out: ByteBuffer): Boolean
  private external fun nativeBuildRoads(inputBytes: ByteArray): ByteArray?
  private external fun nativeBuildBuildings(elemCount: Int, scalars: DoubleArray, metaBytes: ByteArray, coordBytes: ByteArray, gen: Long): ByteArray?
  private external fun nativeBuildingHeightTex(count: Int, size: Int, halfM: Double, topHBytes: ByteArray, ringStartBytes: ByteArray, ringBytes: ByteArray): ByteArray?
  private external fun nativeFlattenDemPatch(ints: IntArray, scalars: DoubleArray, rgbaBytes: ByteArray, coverBytes: ByteArray, waterBytes: ByteArray, fpLensBytes: ByteArray, fpCoordsBytes: ByteArray, paveBytes: ByteArray, gen: Long): ByteArray?
  private external fun nativeHorizonProfile(ints: IntArray, scalars: DoubleArray, fineRgba: ByteArray, farRgba: ByteArray): ByteArray?
  private external fun nativeRasterizeUrbanMask(ints: IntArray, scalars: DoubleArray, cmdMetaBytes: ByteArray, cmdCoordsBytes: ByteArray, gen: Long): ByteArray?
  private external fun nativeBuildNightTexture(ints: IntArray, srcBytes: ByteArray): ByteArray?
  private external fun nativeBuildEarthTerrainMesh(ints: IntArray, vertExag: Double, demElevBytes: ByteArray, lmRgbaBytes: ByteArray, posBytes: ByteArray, idxBytes: ByteArray): ByteArray?
  private external fun nativeCanvasCompositeFrame(ints: IntArray, accumBytes: ByteArray, srcRgbaBytes: ByteArray, gen: Long): ByteArray?
  private external fun nativeCanvasResolveAccum(ints: IntArray, scalars: DoubleArray, accumBytes: ByteArray, baseBytes: ByteArray, gen: Long): ByteArray?
  private external fun nativeCanvasSkyPost(ints: IntArray, scalars: DoubleArray, sceneBytes: ByteArray, rayBytes: ByteArray, gen: Long): ByteArray?
  private external fun nativeCanvasDownsample2x2(size: Int, rawRgbaBytes: ByteArray, gen: Long): ByteArray?
  private external fun nativeCanvasCloudShadow(ints: IntArray, scalars: DoubleArray, elevs: DoubleArray, covers: DoubleArray, gen: Long): ByteArray?
  private external fun nativeCanvasRgbaToLuma(ints: IntArray, rgbaBytes: ByteArray, gen: Long): ByteArray?
  private external fun nativeCanvasPackOpticalMasks(ints: IntArray, horizonBytes: ByteArray, gridsBytes: ByteArray, gen: Long): ByteArray?
  private external fun nativeBuildFarLights(inputBytes: ByteArray): ByteArray?
  private external fun nativeSelectFarBuildings(inputBytes: ByteArray): ByteArray?
  private external fun nativeSelectLandmarks(inputBytes: ByteArray): ByteArray?
  private external fun nativeBuildPontoons(inputBytes: ByteArray): ByteArray?
  private external fun nativePackBuildingMesh(inputBytes: ByteArray): ByteArray?
  private external fun nativePackBuildingVerts(inputBytes: ByteArray): ByteArray?
  private external fun nativeRefineNearWalls(inputBytes: ByteArray): ByteArray?
  private external fun nativeDecodeFarDem(inputBytes: ByteArray): ByteArray?
  private external fun nativeRasterNearGround(inputBytes: ByteArray): ByteArray?
  private external fun nativeRaymarchFarHorizonRing(inputBytes: ByteArray): ByteArray?
  private external fun nativePhotoCvOp(inputBytes: ByteArray): ByteArray?
  private external fun nativeBuildCityLightPoints(ints: IntArray, scalars: DoubleArray, mapBytes: ByteArray, occBytes: ByteArray, gen: Long): ByteArray?
  private external fun nativeBakeGlobalCloudGrid(ints: IntArray, scalars: DoubleArray, samples: DoubleArray): ByteArray?
  private external fun nativeBuildRegionalTerrainMesh(ints: IntArray, scalars: DoubleArray, demRgbaBytes: ByteArray): ByteArray?
  private external fun nativeCityRaster(ints: IntArray, polyBytes: ByteArray, roadBytes: ByteArray): ByteArray?
  private external fun nativeBuildGlobalWindAtlas(year: Int): ByteArray?
  private external fun nativeConnectedSeaMask(size: Int, rgbaBytes: ByteArray): ByteArray?
  private external fun nativeArHorizonProfile(ints: IntArray, scalars: DoubleArray, fineRgba: ByteArray, coarseRgba: ByteArray): ByteArray?
  private external fun nativeRasterizeUrbanMaskFromPbf(ints: IntArray, scalars: DoubleArray, tileMeta: IntArray, tileBytes: ByteArray, gen: Long): ByteArray?
  private external fun nativeAssimilateMacroRing(ints: IntArray, scalars: DoubleArray, stations: DoubleArray, ring: DoubleArray): ByteArray?

  /**
   * 세대 번호 기반 latest-wins 실행기:
   * - reqGen > 0: atomic max(slot, reqGen). 이미 더 새 세대(> reqGen)가 들어왔으면 즉시 null 반환.
   * - reqGen == 0: 새 세대를 자동 발급(+1)해 이전 진행 작업을 취소.
   * - reqGen < 0: 취소 토큰 없이 실행(자가 점검 등).
   * 완료 직후에도 세대가 바뀌었으면 결과를 버리고 null 반환.
   */
  private inline fun runLatestWins(channel: Int, reqGenDouble: Double, crossinline work: (Long) -> ByteArray?): ByteArray? {
    val reqGen = reqGenDouble.toLong()
    if (reqGen < 0L) return work(0L)
    val myGen = if (reqGen == 0L) {
      nativeAdvanceGeneration(channel, 0L)
    } else {
      val latest = nativeAdvanceGeneration(channel, reqGen)
      if (latest > reqGen) return null
      reqGen
    }
    val res = work(myGen) ?: return null
    if (nativeGetGeneration(channel) != myGen) return null
    return res
  }

  private fun unpackGenFromInts(ints: List<Int>, offset: Int): Double {
    if (ints.size < offset + 2) return 0.0
    val lo = ints[offset].toLong() and 0xFFFFFFFFL
    val hi = ints[offset + 1].toLong()
    return (lo or (hi shl 32)).toDouble()
  }

  private fun decodePngToRgbaBytes(pngBytes: ByteArray): ByteArray? {
    val opts = BitmapFactory.Options().apply {
      inPreferredConfig = Bitmap.Config.ARGB_8888
      inPremultiplied = false
      inScaled = false
    }
    val bmp = BitmapFactory.decodeByteArray(pngBytes, 0, pngBytes.size, opts) ?: return null
    return try {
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

  /**
   * 로컬 PNG 파일 경로(block*block)를 백그라운드 스레드에서 BitmapFactory 로 직접 디코드·스티칭하고,
   * 저줌(zoom <= 10)이면 C++ 외해 연결 바다 마스크까지 한 번에 계산해 돌려줍니다.
   * GPU WebGLRenderTarget 합성 + readRenderTargetPixels 왕복 스톨을 완전히 제거합니다.
   * 반환 포맷: [int32 LE gotCount | int32 LE hasSea | rgba (size*size*4) | optional seaMask (size*size)].
   */
  private fun stitchDemTilesFromPathsImpl(block: Int, zoom: Int, paths: List<String>): ByteArray? {
    if (block <= 0 || block > 9 || paths.size != block * block) return null
    val tilePx = 256
    val size = block * tilePx
    val rgbaLen = size * size * 4
    val rgba = ByteArray(rgbaLen)
    val tileRowBytes = tilePx * 4
    val tileBuf = ByteArray(tilePx * tilePx * 4)
    val opts = BitmapFactory.Options().apply {
      inPreferredConfig = Bitmap.Config.ARGB_8888
      inPremultiplied = false
      inScaled = false
    }
    var gotCount = 0
    for (i in paths.indices) {
      val rawPath = paths[i]
      if (rawPath.isEmpty()) continue
      val filePath = if (rawPath.startsWith("file://")) rawPath.removePrefix("file://") else rawPath
      val bmp = try {
        BitmapFactory.decodeFile(filePath, opts)
      } catch (_: Throwable) {
        null
      } ?: continue
      try {
        if (bmp.width != tilePx || bmp.height != tilePx) continue
        val buf = ByteBuffer.wrap(tileBuf)
        bmp.copyPixelsToBuffer(buf)
        val dx = i % block
        val dy = i / block
        val dstColOff = dx * tilePx
        val dstRowBase = dy * tilePx
        for (row in 0 until tilePx) {
          val srcOff = row * tileRowBytes
          val dstOff = ((dstRowBase + row) * size + dstColOff) * 4
          System.arraycopy(tileBuf, srcOff, rgba, dstOff, tileRowBytes)
        }
        gotCount++
      } finally {
        bmp.recycle()
      }
    }
    if (gotCount == 0) return null
    val seaMask: ByteArray? = if (zoom <= 10) nativeConnectedSeaMask(size, rgba) else null
    val hasSea = if (seaMask != null && seaMask.size == size * size) 1 else 0
    val out = ByteArray(8 + rgbaLen + (if (hasSea == 1) seaMask!!.size else 0))
    out[0] = (gotCount and 0xFF).toByte()
    out[1] = ((gotCount ushr 8) and 0xFF).toByte()
    out[2] = ((gotCount ushr 16) and 0xFF).toByte()
    out[3] = ((gotCount ushr 24) and 0xFF).toByte()
    out[4] = (hasSea and 0xFF).toByte()
    out[5] = ((hasSea ushr 8) and 0xFF).toByte()
    out[6] = ((hasSea ushr 16) and 0xFF).toByte()
    out[7] = ((hasSea ushr 24) and 0xFF).toByte()
    System.arraycopy(rgba, 0, out, 8, rgbaLen)
    if (hasSea == 1) {
      System.arraycopy(seaMask!!, 0, out, 8 + rgbaLen, seaMask.size)
    }
    return out
  }

  override fun definition() = ModuleDefinition {
    Name("NativeBake")
    Function("info") { nativeInfo() }
    Function("cancelGeneration") { channel: Int, reqGen: Double ->
      nativeAdvanceGeneration(channel, reqGen.toLong()).toDouble()
    }
    Function("getGeneration") { channel: Int ->
      nativeGetGeneration(channel).toDouble()
    }
    Function("barnesMacro") { ints: List<Int>, scalars: List<Double>, samples: List<Double> ->
      nativeBarnesMacro(ints.toIntArray(), scalars.toDoubleArray(), samples.toDoubleArray())
    }
    AsyncFunction("barnesMacroAsync") { ints: List<Int>, scalars: List<Double>, samples: List<Double> ->
      nativeBarnesMacro(ints.toIntArray(), scalars.toDoubleArray(), samples.toDoubleArray())
    }
    Function("farSunMap") { ints: List<Int>, scalars: List<Double>, ringPts: List<Double> ->
      nativeFarSunMap(ints.toIntArray(), scalars.toDoubleArray(), ringPts.toDoubleArray())
    }
    AsyncFunction("farSunMapAsync") { ints: List<Int>, scalars: List<Double>, ringPts: List<Double> ->
      nativeFarSunMap(ints.toIntArray(), scalars.toDoubleArray(), ringPts.toDoubleArray())
    }
    AsyncFunction("gzipAsync") { srcBytes: ByteArray ->
      val bos = ByteArrayOutputStream(srcBytes.size / 2 + 64)
      GZIPOutputStream(bos).use { it.write(srcBytes) }
      bos.toByteArray()
    }
    AsyncFunction("gunzipAsync") { gzBytes: ByteArray ->
      GZIPInputStream(ByteArrayInputStream(gzBytes)).use { it.readBytes() }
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
      nativeCanvasDownsample2x2(size, rawRgbaBytes, 0L)
    }
    Function("canvasCloudShadow") { ints: List<Int>, scalars: List<Double>, elevs: List<Double>, covers: List<Double> ->
      nativeCanvasCloudShadow(ints.toIntArray(), scalars.toDoubleArray(), elevs.toDoubleArray(), covers.toDoubleArray(), 0L)
    }
    Function("decodePngRgba") { pngBytes: ByteArray ->
      decodePngToRgbaBytes(pngBytes)
    }
    AsyncFunction("decodePngRgbaAsync") { pngBytes: ByteArray ->
      decodePngToRgbaBytes(pngBytes)
    }
    AsyncFunction("stitchDemTilesFromPaths") { block: Int, zoom: Int, paths: List<String> ->
      stitchDemTilesFromPathsImpl(block, zoom, paths)
    }
    AsyncFunction("buildNightTextureAsync") { ints: List<Int>, srcBytes: ByteArray ->
      nativeBuildNightTexture(ints.toIntArray(), srcBytes)
    }
    AsyncFunction("buildEarthTerrainMeshAsync") { ints: List<Int>, vertExag: Double, demElevBytes: ByteArray, lmRgbaBytes: ByteArray, posBytes: ByteArray, idxBytes: ByteArray ->
      nativeBuildEarthTerrainMesh(ints.toIntArray(), vertExag, demElevBytes, lmRgbaBytes, posBytes, idxBytes)
    }
    AsyncFunction("bench") { s: Int -> nativeBench(s).toList() }
    AsyncFunction("stratiform") { s: Int, p: List<Double>, gen: Double ->
      if (p.size < 8) return@AsyncFunction null
      runLatestWins(CH_WEATHER, gen) { activeGen ->
        nativeStratiform(s, p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], activeGen)
      }
    }
    AsyncFunction("cirrus") { s: Int, p: List<Double>, gen: Double ->
      runLatestWins(CH_WEATHER, gen) { activeGen ->
        nativeCirrus(s, p.toDoubleArray(), activeGen)
      }
    }
    AsyncFunction("bakeWeather") { s: Int, scalars: List<Double>, layerSpecs: List<Double>, gen: Double ->
      runLatestWins(CH_WEATHER, gen) { activeGen ->
        nativeBakeWeather(s, scalars.toDoubleArray(), layerSpecs.toDoubleArray(), activeGen)
      }
    }
    AsyncFunction("wave") { ints: List<Int>, scalars: List<Double>, modes: List<Double>, gen: Double ->
      runLatestWins(CH_WAVE, gen) { activeGen ->
        nativeWave(ints.toIntArray(), scalars.toDoubleArray(), modes.toDoubleArray(), activeGen)
      }
    }
    AsyncFunction("waveBakeProfile") { ints: List<Int>, scalars: List<Double>, modes: List<Double>, profile: List<Double>, gen: Double ->
      runLatestWins(CH_WAVE, gen) { activeGen ->
        nativeWaveBakeProfile(ints.toIntArray(), scalars.toDoubleArray(), modes.toDoubleArray(), profile.toDoubleArray(), activeGen)
      }
    }
    // 상판 묶음이 바뀔 때만 부르고, 지난 결과는 JS 쪽이 버림 — 건물 굽기와 채널을 나눠 쓰면 서로 취소하므로 세대 번호는 쓰지 않음
    AsyncFunction("buildDeckMesh") { inputBytes: ByteArray -> nativeBuildDeckMesh(inputBytes) }
    AsyncFunction("buildBakedBuildings") { inputBytes: ByteArray -> nativeBuildBakedBuildings(inputBytes) }
    // 결과가 100 MB 안팎이라 자바 힙에 올리지 않고 핵에 둔 채 [번호, 바이트 수]만 돌려줌. JS 가 버퍼를 잡아 바로 꺼냄
    AsyncFunction("buildNearBuildings") { inputBytes: ByteArray -> nativeBuildNearBuildings(inputBytes)?.toList() }
    Function("takeHeld") { id: Double, out: TypedArray -> nativeTakeHeld(id, out.toDirectBuffer()) }
    AsyncFunction("buildRoads") { inputBytes: ByteArray -> nativeBuildRoads(inputBytes) }
    AsyncFunction("buildBuildings") { elemCount: Int, scalars: List<Double>, metaBytes: ByteArray, coordBytes: ByteArray, gen: Double ->
      runLatestWins(CH_BUILDINGS, gen) { activeGen ->
        nativeBuildBuildings(elemCount, scalars.toDoubleArray(), metaBytes, coordBytes, activeGen)
      }
    }
    // Expo AsyncFunction 8인자 제한 준수: 세대 번호는 ints[5..6](lo32, hi32)에 실어 전달합니다.
    AsyncFunction("flattenDemPatch") { ints: List<Int>, scalars: List<Double>, rgbaBytes: ByteArray, coverBytes: ByteArray, waterBytes: ByteArray, fpLensBytes: ByteArray, fpCoordsBytes: ByteArray, paveBytes: ByteArray ->
      val reqGen = unpackGenFromInts(ints, 5)
      runLatestWins(CH_DEM, reqGen) { activeGen ->
        nativeFlattenDemPatch(ints.toIntArray(), scalars.toDoubleArray(), rgbaBytes, coverBytes, waterBytes, fpLensBytes, fpCoordsBytes, paveBytes, activeGen)
      }
    }
    AsyncFunction("rasterizeUrbanMask") { ints: List<Int>, scalars: List<Double>, cmdMetaBytes: ByteArray, cmdCoordsBytes: ByteArray, gen: Double ->
      runLatestWins(CH_URBAN, gen) { activeGen ->
        nativeRasterizeUrbanMask(ints.toIntArray(), scalars.toDoubleArray(), cmdMetaBytes, cmdCoordsBytes, activeGen)
      }
    }
    AsyncFunction("canvasCompositeFrame") { ints: List<Int>, accumBytes: ByteArray, srcRgbaBytes: ByteArray, gen: Double ->
      runLatestWins(CH_CANVAS, gen) { activeGen ->
        nativeCanvasCompositeFrame(ints.toIntArray(), accumBytes, srcRgbaBytes, activeGen)
      }
    }
    AsyncFunction("canvasResolveAccum") { ints: List<Int>, scalars: List<Double>, accumBytes: ByteArray, baseBytes: ByteArray, gen: Double ->
      runLatestWins(CH_CANVAS, gen) { activeGen ->
        nativeCanvasResolveAccum(ints.toIntArray(), scalars.toDoubleArray(), accumBytes, baseBytes, activeGen)
      }
    }
    AsyncFunction("canvasSkyPost") { ints: List<Int>, scalars: List<Double>, sceneBytes: ByteArray, rayBytes: ByteArray, gen: Double ->
      runLatestWins(CH_CANVAS, gen) { activeGen ->
        nativeCanvasSkyPost(ints.toIntArray(), scalars.toDoubleArray(), sceneBytes, rayBytes, activeGen)
      }
    }
    AsyncFunction("canvasDownsample2x2Async") { size: Int, rawRgbaBytes: ByteArray, gen: Double ->
      runLatestWins(CH_CANVAS, gen) { activeGen ->
        nativeCanvasDownsample2x2(size, rawRgbaBytes, activeGen)
      }
    }
    AsyncFunction("canvasCloudShadowAsync") { ints: List<Int>, scalars: List<Double>, elevs: List<Double>, covers: List<Double>, gen: Double ->
      runLatestWins(CH_CANVAS, gen) { activeGen ->
        nativeCanvasCloudShadow(ints.toIntArray(), scalars.toDoubleArray(), elevs.toDoubleArray(), covers.toDoubleArray(), activeGen)
      }
    }
    AsyncFunction("canvasRgbaToLuma") { ints: List<Int>, rgbaBytes: ByteArray, gen: Double ->
      runLatestWins(CH_CANVAS, gen) { activeGen ->
        nativeCanvasRgbaToLuma(ints.toIntArray(), rgbaBytes, activeGen)
      }
    }
    AsyncFunction("canvasPackOpticalMasks") { ints: List<Int>, horizonBytes: ByteArray, gridsBytes: ByteArray, gen: Double ->
      runLatestWins(CH_CANVAS, gen) { activeGen ->
        nativeCanvasPackOpticalMasks(ints.toIntArray(), horizonBytes, gridsBytes, activeGen)
      }
    }
    AsyncFunction("buildingHeightTexAsync") { count: Int, size: Int, halfM: Double, topHBytes: ByteArray, ringStartBytes: ByteArray, ringBytes: ByteArray ->
      nativeBuildingHeightTex(count, size, halfM, topHBytes, ringStartBytes, ringBytes)
    }
    AsyncFunction("horizonProfileAsync") { ints: List<Int>, scalars: List<Double>, fineRgba: ByteArray, farRgba: ByteArray ->
      nativeHorizonProfile(ints.toIntArray(), scalars.toDoubleArray(), fineRgba, farRgba)
    }
    AsyncFunction("buildFarLights") { inputBytes: ByteArray -> nativeBuildFarLights(inputBytes) }
    AsyncFunction("selectFarBuildings") { inputBytes: ByteArray -> nativeSelectFarBuildings(inputBytes) }
    AsyncFunction("selectLandmarks") { inputBytes: ByteArray -> nativeSelectLandmarks(inputBytes) }
    AsyncFunction("buildPontoons") { inputBytes: ByteArray -> nativeBuildPontoons(inputBytes) }
    AsyncFunction("packBuildingMesh") { inputBytes: ByteArray -> nativePackBuildingMesh(inputBytes) }
    AsyncFunction("packBuildingVerts") { inputBytes: ByteArray -> nativePackBuildingVerts(inputBytes) }
    AsyncFunction("refineNearWalls") { inputBytes: ByteArray -> nativeRefineNearWalls(inputBytes) }
    AsyncFunction("decodeFarDem") { inputBytes: ByteArray -> nativeDecodeFarDem(inputBytes) }
    AsyncFunction("rasterNearGround") { inputBytes: ByteArray -> nativeRasterNearGround(inputBytes) }
    AsyncFunction("raymarchFarHorizonRing") { inputBytes: ByteArray -> nativeRaymarchFarHorizonRing(inputBytes) }
    Function("photoCvOp") { inputBytes: ByteArray -> nativePhotoCvOp(inputBytes) }
    AsyncFunction("buildCityLightPoints") { ints: List<Int>, scalars: List<Double>, mapBytes: ByteArray, occBytes: ByteArray, gen: Double ->
      runLatestWins(CH_BUILDINGS, gen) { activeGen ->
        nativeBuildCityLightPoints(ints.toIntArray(), scalars.toDoubleArray(), mapBytes, occBytes, activeGen)
      }
    }
    Function("bakeGlobalCloudGrid") { ints: List<Int>, scalars: List<Double>, samples: List<Double> ->
      nativeBakeGlobalCloudGrid(ints.toIntArray(), scalars.toDoubleArray(), samples.toDoubleArray())
    }
    AsyncFunction("bakeGlobalCloudGridAsync") { ints: List<Int>, scalars: List<Double>, samples: List<Double> ->
      nativeBakeGlobalCloudGrid(ints.toIntArray(), scalars.toDoubleArray(), samples.toDoubleArray())
    }
    Function("buildRegionalTerrainMesh") { ints: List<Int>, scalars: List<Double>, demRgbaBytes: ByteArray ->
      nativeBuildRegionalTerrainMesh(ints.toIntArray(), scalars.toDoubleArray(), demRgbaBytes)
    }
    AsyncFunction("buildRegionalTerrainMeshAsync") { ints: List<Int>, scalars: List<Double>, demRgbaBytes: ByteArray ->
      nativeBuildRegionalTerrainMesh(ints.toIntArray(), scalars.toDoubleArray(), demRgbaBytes)
    }
    AsyncFunction("cityRasterAsync") { ints: List<Int>, polyBytes: ByteArray, roadBytes: ByteArray ->
      nativeCityRaster(ints.toIntArray(), polyBytes, roadBytes)
    }
    Function("buildGlobalWindAtlas") { year: Int ->
      nativeBuildGlobalWindAtlas(year)
    }
    AsyncFunction("buildGlobalWindAtlasAsync") { year: Int ->
      nativeBuildGlobalWindAtlas(year)
    }
    Function("connectedSeaMask") { size: Int, rgbaBytes: ByteArray ->
      nativeConnectedSeaMask(size, rgbaBytes)
    }
    AsyncFunction("connectedSeaMaskAsync") { size: Int, rgbaBytes: ByteArray ->
      nativeConnectedSeaMask(size, rgbaBytes)
    }
    Function("arHorizonProfile") { ints: List<Int>, scalars: List<Double>, fineRgba: ByteArray, coarseRgba: ByteArray ->
      nativeArHorizonProfile(ints.toIntArray(), scalars.toDoubleArray(), fineRgba, coarseRgba)
    }
    AsyncFunction("arHorizonProfileAsync") { ints: List<Int>, scalars: List<Double>, fineRgba: ByteArray, coarseRgba: ByteArray ->
      nativeArHorizonProfile(ints.toIntArray(), scalars.toDoubleArray(), fineRgba, coarseRgba)
    }
    AsyncFunction("rasterizeUrbanMaskFromPbf") { ints: List<Int>, scalars: List<Double>, tileMeta: List<Int>, tileBytes: ByteArray, gen: Double ->
      runLatestWins(CH_URBAN, gen) { activeGen ->
        nativeRasterizeUrbanMaskFromPbf(ints.toIntArray(), scalars.toDoubleArray(), tileMeta.toIntArray(), tileBytes, activeGen)
      }
    }
    Function("assimilateMacroRing") { ints: List<Int>, scalars: List<Double>, stations: List<Double>, ring: List<Double> ->
      nativeAssimilateMacroRing(ints.toIntArray(), scalars.toDoubleArray(), stations.toDoubleArray(), ring.toDoubleArray())
    }
    AsyncFunction("assimilateMacroRingAsync") { ints: List<Int>, scalars: List<Double>, stations: List<Double>, ring: List<Double> ->
      nativeAssimilateMacroRing(ints.toIntArray(), scalars.toDoubleArray(), stations.toDoubleArray(), ring.toDoubleArray())
    }
  }
}
