# 캔버스 2D 후처리 · 하늘 합성 C++ 네이티브 분리 계획

한 줄: CPU 쪽 2D 캔버스 합성 · 후처리 · 하늘 그림자/마스크 계산을 `modules/native-bake` 의 멀티스레드 + ARM NEON C++ 커널(`canvas_bake.h`)로 분리하고 JS 구현과 float32/바이트 0 차이를 검증한다. 작성 2026-12-08.

## 1. 범위와 원칙

- **GPU 실시간 경로는 유지**: `src/engine/scene/SceneComposer.ts` 의 매 프레임 WebGL FBO 블릿(`rtSky` · `rtCloud` · `rtScene` · `rtBloomA/B` · `rtRay` · `rtAccumA/B`)은 GPU 안에서 FBO→FBO로 돈다. 이를 매 프레임 `glReadPixels` 로 끌어내 CPU로 옮기면 프레임당 수십~수백 ms 스톨이 발생하므로 실시간 WebGL 패스는 유지한다(`CATMULL_GLSL` · `DENOISE_GLSL` 원문 보존 → `capture-test.mjs` 호환).
- **CPU 캔버스 합성 · 2D 후처리 계산을 네이티브로 분리**: 실제로 CPU에서 화소/격자 단위로 도는 2D 캔버스 합성 · 후처리 · 하늘 합성 단계를 `canvas_bake.h` 로 옮기고, `SceneComposerShaders.ts` 의 2D 후처리·누적 해소 파이프라인(`BRIGHT_FRAG` · `BLUR_FRAG` · `BLOOM_COMPOSITE_FRAG` · `SRGB_ENCODE_GLSL` · `DITHER_GLSL` · `ACCUM_RESOLVE_FRAG`)도 CPU/오프라인 캔버스용 네이티브 커널 + JS 동치 구현으로 제공한다.
- **품질·기능 무손실**: 샘플 수 축소 · 기능 끄기 · 근사 금지. 모든 커널은 JS 참조 구현과 **float32 / uint8 바이트 완전 일치(0 칸 차이)** 를 유지한다.
- **NEON + 결정성**: 기존 `parallel.h`(`parallelFor`)와 `bake_jni.cpp` 의 NEON 감지(`#if defined(__ARM_NEON)` / `BAKE_NEON`)를 재사용한다. `-fno-fast-math -ffp-contract=off` 를 유지하며, **FMA(`vfmaq_*` / `vmlaq_*`)를 쓰지 않고** `vmulq_*` + `vaddq_*` 분리 연산을 사용한다.
  - AArch64(`__ARM_NEON && __aarch64__`, `arm64-v8a` · 맥북 Apple Silicon): IEEE-754 준수 `float32x4_t` · `float64x2_t` 및 정수 `uint8x8x4_t` / `uint16x8_t` / `uint32x4_t` 사용.
  - ARMv7(`__ARM_NEON && !__aarch64__`, `armeabi-v7a`): 정수 NEON(`uint8x8x4_t` 등) 사용, 부동소수점은 ARMv7 NEON의 비정규화 수(subnormal) 0 플러시를 피하기 위해 exact IEEE-754 스칼라로 폴백.
  - 초월함수(`pow`, `exp`, `log`, `tan`, `sin`, `cos`, `atan2`)는 JS `Math.*` 와 동일하게 `double` 로 계산한 뒤 `(float)` 변환.

## 2. 대상 함수 목록 및 입출력 계약

| # | 커널 (`bake::*` / Kotlin / TS) | 대상 JS 파일 · 호출부 | 입력 계약 | 출력 계약 | NEON · 병렬 |
|---|---|---|---|---|---|
| 1 | `canvasCompositeFrameStep` / `AsyncFunction("canvasCompositeFrame")` / `nativeCanvasCompositeFrame` | `src/utils/photo/frameComposite.ts` (`FrameAccumulator.add`, JS 참조 `compositeFrameStepJs`) | `ints: [pixelCount, mode(0=average,1=lighten), count]`, `accumBytes: Float32Array` 바이트(`pixelCount*16`, `count=0` 이면 빈 버퍼 허용), `srcRgbaBytes: Uint8Array` (`pixelCount*4`) | `Float32Array` (`pixelCount*4`, 리틀엔디언, 0..255 스케일, A=255). 실패 시 `null` → 기존 Skia/JS 경로 폴백 | `parallelFor` 행/블록 분할 + AArch64 `float32x4_t` (`vmovl_u8`→`vcvtq_f32_u32`, `vmulq_f32`+`vaddq_f32`, `vmaxq_f32`) |
| 2 | `canvasResolveAccum` / `AsyncFunction("canvasResolveAccum")` / `nativeCanvasResolveAccum` | **(2026-12-09 확인: 앱 미연결 — `frameComposite.ts` 는 이 커널을 부르지 않고, 앱은 GPU `resolveAccumulation` 사용. 검증용 참조 구현)** `src/utils/photo/frameComposite.ts` (`saveToFile` mode 0 RGBA8 변환, 계획만) · `src/engine/scene/SceneComposer.ts` (`resolveAccumCanvasAsync`, `ACCUM_RESOLVE_FRAG` 동치 mode 1) | `ints: [w, h, mode(0=clampRoundRgba8, 1=accumResolveF32), encodeAccum, useFixedGround]`, `scalars: [gain, asinhK, shadowLift, dither]`, `accumBytes: Float32Array(w*h*4)`, `baseBytes: Float32Array(w*h*4)`(선택) | mode 0: `Uint8Array(w*h*4)`, mode 1: `Float32Array(w*h*4)` (sRGB + Jimenez 디더). 실패 시 JS 폴백 | `parallelFor(h)` + AArch64 `float32x4_t` / `float64x2_t` (ACES · 반올림 · 디더 벡터화) |
| 3 | `canvasSkyPostProcess` / `AsyncFunction("canvasSkyPost")` / `nativeCanvasSkyPost` | `src/engine/scene/SceneComposer.ts` (`composeSkyPostCanvasAsync`, `SceneComposerShaders.ts` `BRIGHT_FRAG` → 5탭 가우시안 `BLUR_FRAG` H+V → `BLOOM_COMPOSITE_FRAG` → `SRGB_ENCODE_GLSL` + `DITHER_GLSL` 동치) | `ints: [w, h, bloomW, bloomH, encodeSrgb, hasRay]`, `scalars: [bloomStrength, threshold, knee, rayStrength, dither]`, `sceneBytes: Float32Array(w*h*4)`, `rayBytes: Float32Array(w*h)`(선택) | `Float32Array(w*h*4)` (후처리·합성 결과 RGBA float32). 실패 시 JS 폴백 | `parallelFor` 행 분할 + AArch64 `float32x4_t` (soft-knee · 5탭 가우시안 · 블룸/광선 합성) + `float64x2_t` (디더) |
| 4 | `canvasDownsamplePremul2x2` / `Function("canvasDownsample2x2")` · `AsyncFunction("canvasDownsample2x2Async")` / `nativeCanvasDownsample2x2Sync` | `src/engine/scene/CloudTopView.ts` (`CloudTopView.render` 2×2 미리곱 알파 축소, JS 참조 `downsamplePremulRgba2x2Js`) | `size: Int`, `rawRgba: Uint8Array((2*size)*(2*size)*4)` | `Uint8Array(size*size*4)` (곧은 알파 RGBA8). 실패 시 JS 폴백 | `parallelFor(size)` + ARM NEON `vld4_u8` · `vmull_u8` · `vaddl_u16` (arm64/armv7 공용) + AArch64 `float64x2_t` 나눗셈·반올림 |
| 5 | `canvasCloudShadowMap` / `Function("canvasCloudShadow")` · `AsyncFunction("canvasCloudShadowAsync")` / `nativeCanvasCloudShadowSync` | `src/utils/weather/cloudShadowMap.ts` (`buildCloudShadowTexture`, JS 참조 `computeCloudShadowMapJs`, `SkyScene3D.tsx:4184` 호출 — 기존 15.9M회 `.filter()` 병목 제거) | `ints: [px, azSteps, elevCount]`, `scalars: [halfM, sunAltDeg, sunAzDeg, tauLow, tauMid, tauHigh]`, `elevs: List<Double>`, `covers: List<Double>` (`3 * azSteps * elevCount`, 층별 평탄화) | `Uint8Array(px*px*4)` + 꼬리 `Float32Array(px*px)` (총 `px*px*8` 바이트, RGBA8 텍스처 + 상대 투과율 float32). 실패 시 JS 폴백 | `parallelFor(px)` + AArch64 `float64x2_t` 쌍선형 보간 · 투과율 누적 · 0..4 양자화 |
| 6 | `canvasRgbaToLumaF32` & `canvasPackOpticalMasks` / `AsyncFunction("canvasRgbaToLuma")` · `AsyncFunction("canvasPackOpticalMasks")` / `nativeCanvasRgbaToLuma` · `nativeCanvasPackOpticalMasks` | `src/utils/photo/photoPipeline.ts` (`sampleZoneHistogram` · `mergeLuckyDrizzleBurst` · `applyOpticalGearToPhoto` 3장 RGBA 마스크 패킹, JS 참조 `rgbaToLumaFloat32Js` · `packOpticalMasksJs`) | (a) `ints: [pixelCount]`, `rgbaBytes: Uint8Array(pixelCount*4)` → `Float32Array(pixelCount)`<br>(b) `ints: [gridW, gridH, horizonCols, flagsMask]`, `horizonBytes: Float32Array(horizonCols)`, `gridsBytes: Float32Array(8 * gridW * gridH)` (`gnd, cpl, dehaze, lp, ridgeEdge, bandIdx, dollyDu, dollyDv, coc, depth` → 10채널) → `Uint8Array(3 * gridW * gridH * 4)` (`maskA`, `maskB`, `geom`) | 각각 `Float32Array(pixelCount)` 및 `Uint8Array(3*n*4)`. 실패 시 JS 폴백 | `parallelFor` + ARM NEON `vld4_u8` + AArch64 `float64x2_t` Rec.709 휘도 및 마스크 클램프·패킹 |

> Expo Kotlin `AsyncFunction` / `Function` 인자 제한(최대 8개): 모든 바인딩은 2~4개 인자로 묶어 제한을 준수한다(`ints: List<Int>`, `scalars: List<Double>`, `ByteArray`).

## 3. 검증 방법

`tools/precompute/verify-stratiform.js` 패턴을 그대로 따른다.

1. **네이티브 시험 바이너리**: `modules/native-bake/test/canvas_main.cpp` 를 맥북에서 `clang++ -std=c++17 -O3 -fno-fast-math -ffp-contract=off -pthread` 로 컴파일(Apple Silicon ARM64 → 실제 `__ARM_NEON && __aarch64__` 경로 실행).
2. **자동 대조 스크립트**: `tools/precompute/verify-canvas.js` 가 각 커널의 JS 참조 함수와 C++ 바이너리 출력을 다양한 입력(경계값·비정방형·큰 버퍼·모드별)으로 대조해:
   - `Float32Array` 칸별 값 및 raw 4바이트(`Uint8Array`) 비교: **다른 칸 0 / 최대 차이 0** (NaN/±0 포함 비트 일치 확인).
   - `Uint8Array` RGBA8 바이트 비교: **다른 바이트 0**.
3. **프로젝트 기준 점검**:
   - `npx tsc --noEmit -p .` (기준 17 오류 이하 유지; 현재 0 오류).
   - `node tools/shader-preview/verify-cloud-light.js` (기존 상태 유지 및 회귀 없음 확인).
   - `node tools/shader-preview/verify-timelapse-ui.js` (기존 `frameComposite.ts` 계약 유지).
   - `npx expo export:embed --platform android --dev false --entry-file index.js --bundle-output /tmp/bundle-check.js --bundle-encoding utf8` 성공.
   - `cd android && ./gradlew :app:packageRelease` 성공 및 `libnativebake.so` 심볼 포함 확인.

## 4. 롤백 방법

1. **즉시 런타임 우회**: JS 호출부(`frameComposite.ts`, `SceneComposer.ts`, `CloudTopView.ts`, `cloudShadowMap.ts`, `photoPipeline.ts`)는 네이티브 모듈이 없거나 `null` 을 돌려주면 예외 없이 기존 JS/Skia 경로로 자동 폴백한다.
2. **코드 단위 롤백**: `git revert <commit-hash>` 한 번으로 `canvas_bake.h` · JNI/Kotlin/TS 바인딩 · JS 호출 분기를 원래 상태로 되돌릴 수 있으며, 기존 커널(`stratiform`, `flow_bake`, `wave_bake`, `macro_farsun_bake`, `building_bake`, `terrain_bake`, `urban_bake`, `globe_bake`)이나 WebGL 셰이더 문자열에는 영향이 없다.

## 5. 상태 · 남은 일

- [x] `canvas_bake.h` 구현 (7개 C++ 커널, ARM NEON `float32x4_t` · `float64x2_t` · `uint8x8x4_t` + `parallelFor`, `-fno-fast-math -ffp-contract=off`)
- [x] `bake_jni.cpp` · `NativeBakeModule.kt` · `modules/native-bake/index.ts` 연결 (모든 Kotlin 함수 인자 8개 제한 준수; `flattenDemPatch` 세대 번호는 `ints[5..6]` 패킹)
- [x] 세대 번호 취소 토큰(`std::atomic<uint64_t>` `BAKE_CH_CANVAS` 행 단위 조기 종료 + Kotlin `runLatestWins` + JS `nextNativeBakeGen`/`cancelNativeBake`) 전 캔버스·날씨·파동장·지형 경로 적용 (`verify-cancel.js` C++ 9/9 · JS 5/5 통과, 미취소 0바이트 차이)
- [x] 네이티브 캔버스 셰이더 컴파일 스터터 대응 (`EXGLProgramCache.h` `ctxId`·`ensureEnabled`·정렬 해시·배열 유니폼 확장/음수 조회 캐시·텔레메트리 보강 + `staggeredShaderCompiler.ts` · `SceneComposer` · `volumetricScene` · `SkyScene3D` · `EarthGlobeGL` 프레임당 1개 분할 컴파일 + `glCallStats` 계측, `verify-shader-stagger.js` 17/17, WebGL2 피크 프레임 9.90→3.80ms −61.6%, 프레임당 최대 링크 11→1)
- [x] JS 호출부 분기 및 폴백 연결 (`frameComposite.ts` · `SceneComposer.ts` · `CloudTopView.ts` · `cloudShadowMap.ts` · `photoPipeline.ts`)
- [x] `canvas_main.cpp` + `verify-canvas.js` 바이트 0 차이 검증 (`cores=8 neon=1 a64=1`, 27/27 통과, 0칸·0바이트 차이; `a64=0` · `neon=0` 폴백 컴파일 확인)
- [x] `tsc` 0 오류(기준 17 이하), `verify-cloud-light.js` 25/26 복구, `expo export:embed` 성공(4020 모듈), `./gradlew :app:packageRelease` 성공(`arm64-v8a` · `armeabi-v7a` · `x86_64` `libnativebake.so` · `libexpo-gl.so` 신규 심볼 확인)
- [ ] 실기기(Android release APK)에서 타임랩스 합성 · 구름 그림자 · 광학 후처리 · 셰이더 바이너리 캐시 히트/분할 컴파일 · 고속 날짜/장소 전환 취소 실측 기록
- [ ] (선택) Web/Node 환경용 `modules/native-bake/wasm/bake_wasm.cpp` 확장 및 재빌드(현재 Web은 JS 참조 구현으로 자동 폴백)
