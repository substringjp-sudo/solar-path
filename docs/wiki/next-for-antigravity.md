# 다음 작업 — Antigravity 인수인계 (2026-12-07 작성)

이 문서는 Claude 세션이 토큰 부족으로 넘기는 **로딩 속도 작업 목록**입니다. 작업은 `CLAUDE.md` 규칙대로 **main 에서 직접** 하고, 끝날 때마다 커밋하고 `log.md` 맨 위에 한 줄을 넣습니다. push 와 Firebase 배포는 **사용자가 말할 때만**.

## 0. 원칙 (어기면 안 되는 것)
- **기능을 끄거나 생략하지 않습니다.** 줄이는 것은 계산 위치(네이티브·스레드)와 순서, 캐시뿐입니다. 품질이 하한입니다.
- **네이티브 결과는 JS 와 바이트가 같아야 합니다.** 새 커널마다 `tools/precompute/verify-*.js` 비교 도구를 만들고 다른 칸 0 을 확인합니다(예: `verify-stratiform.js`).
- 시작 흐름은 `src/components/VolumetricProbe/volumetricScene.ts` 의 `ckpt(...)` · `perfMark(...)` 로 계측합니다. 로딩 로그는 개발 패널 **로딩 로그 복사**.
- 기준 점검: `npx tsc --noEmit -p .` 는 **17 오류가 기존 기준**(늘리지 말 것). `node tools/shader-preview/verify-cloud-light.js` 는 **25/26 통과**가 기준.
- 빌드: `cd android && ./gradlew :app:packageRelease --rerun-tasks -q` (맥북). APK: `android/app/build/outputs/apk/release/app-release.apk`.

## 1. 지금 상태 (코드)
- 노이즈 3D · 대기 LUT: 디스크 캐시 적중 시 복원(장면생성 노이즈 ~1.0s, LUT ~0.4s).
- 셰이더 프로그램 바이너리 캐시(expo-gl 패치): 적중 0.2~7ms.
- 세포·가장자리 잡음 타일: `cellTileData.ts` 에 맥북에서 미리 구운 값(폰 1.4s → 3ms). 생성기 바뀌면 `tools/precompute/gen-cell-tile.js` 재실행 + `verify-cell-tile.js`.
- 판구름 원시장(stratiform) · 권운(cirrus) · 날씨 굽기 전 단계(흐름핵·템플릿·합성·번짐·순위) · 3D 파동장 원시 볼륨(wave) · 캔버스 2D 후처리/하늘 합성(`canvas_bake.h`): C++ 멀티스레드 + ARM NEON(`stratiform.h`, `flow_bake.h`, `wave_bake.h`, `canvas_bake.h`), JNI `bake_jni.cpp`, Expo 모듈 `NativeBakeModule.kt`, TS 다리 `modules/native-bake/index.ts`. **맥북 검증 0칸·0바이트 차이**(`verify-canvas.js` 27/27 포함). 상세 계획은 [캔버스 네이티브 분리 계획](canvas-native-plan.md).
- GL 프로그램 바이너리 + 리플렉션 디스크/메모리 캐시(`patches/expo-gl@16.0.10.patch` `EXGLProgramCache.h` · `EXGLContextManager.cpp` · `EXWebGLMethods.cpp`): `ctxId` 키 전환·컨텍스트 파괴 정리(`onContextDestroy`), `linkProgram` 진입 `ensureEnabled` 보장, 결정적 셰이더 정렬 해시, 배열 유니폼 확장 + 음수 조회 캐시, 바이너리 히트/미스 누적 링크 시간 텔레메트리.
- 분할 셰이더 컴파일(`src/utils/perf/staggeredShaderCompiler.ts` · `SceneComposer.ts` · `volumetricScene.ts` · `SkyScene3D.tsx` · `EarthGlobeGL.tsx` · `useCloudTopView.ts`) + 다중 GL 컨텍스트 셰이더 링크 계측(`glCallStats.ts` `[GL셰이더링크]` · `perfMark`): 프레임당 1개 링크·완료 전 직전 프레임/텍스처 유지(WebGL2 실측 11종 프레임당 최대 링크 11→1, 피크 프레임 9.90→3.80ms).
- C++ `std::atomic<uint64_t>` 6채널 세대 취소 토큰(`parallel.h` · `stratiform.h` · `flow_bake.h` · `wave_bake.h` · `canvas_bake.h` · `building_bake.h` · `terrain_bake.h` · `urban_bake.h` · `bake_jni.cpp`) + Kotlin latest-wins(`NativeBakeModule.kt`, 8인자 제한 준수) + JS 세대 동기화(`modules/native-bake/index.ts` · `SkyScene3D.tsx` · `volumetricScene.ts` · `cloudGenus.ts` · `cloudWave.ts` · `SceneComposer.ts` · `frameComposite.ts`).
- 날씨·파동장 고정 슬롯 디스크 캐시 및 공용 CPU LRU 캐시(`volumetricScene.ts` `bake_slots_v1.bin` + `prewarmVolumetricBake`) · 시작 장면 생성 중첩(`SkyScene3D.tsx`).
- 날씨 굽기 단계별 계측 `날씨굽기:단계별 계산ms`, GL 막힘 호출자 기록 `[GL막힘호출:50ms 넘게 막은 곳]`, 셰이더 패치별 ms `장면생성:셰이더 패치별 ms`.

## 2. 해야 할 일 (우선순위 순)
1. **완료 — 폰 실측 확인.** USB `adb logcat` 확인(`날씨굽기:네이티브 판구름` 17~19ms, `판구름무늬` 337~486ms 원인은 `ci` 권운 미이식, `프리워밍` 5.2~7.4s 정지 원인은 `overlayPrewarm` 6s 타이머 `EarthGlobeGL` 마운트).
2. **완료 — 날씨 굽기 나머지 C++ 이식.** `cirrusRaw` · `flow_bake.h` (`flowCore` `qMode 0·1·2` · `s90` · 템플릿 · 흐름합성 · 분위수 · 순위정규화 · 번짐 · `plainCover`) `nativeBakeWeather`로 이식 (`verify-stratiform.js` 9/9, `verify-flow-bake.js` 0차이).
3. **완료 — 3D 파동장 C++ 이식.** `wave_bake.h` (`nativeWaveRaw`) `cloudWave.ts` `startRawWave` 연결 (`verify-wave.js` 3/3 0칸 차이).
4. **완료 — 구름 셰이더 재컴파일 4→1회 축소.** `withDeferredVariantRefresh` (`cloudGenus.ts` · `volumetricScene.ts`).
5. **완료 — 프리워밍 JS 정지 5.2~7.4s 해결.** `overlayPrewarm`을 `!isStartupPrewarmBoost() && prewarmDone` 이후로 연기 + `ensureVolumetricInstance` 초기 옵션 전달 (`SkyScene3D.tsx`).
6. **완료 — 합성기 생성 GL 막힘 호출 축소.** `expo-gl` `EXGLProgramCache.h` / `EXWebGLMethods.cpp`에 프로그램/셰이더 리플렉션 캐시 추가 + `volumetricScene.ts` 불필요한 `yieldGpuFrame` 제거.
7. **완료 — 노출 측광 `readPixels` 2.3s**(`exposureMeter.ts` · `volumetricScene.ts`). `readPending(renderer)`를 `composer.render(dt)` 앞에서 실행해 직전 프레임 16×16 타깃만 읽고, `capture(renderer, outTex)`는 `composer.render(dt)` 뒤에서 다운샘플 그리기만 큐에 넣도록 순서 변경(기능·반응 주기 유지).
8. **완료 — 날씨·파동장 디스크 캐시.** `noiseDiskCacheAdapter` 기반 고정 슬롯 캐시(`wx_slot_0..31`, `wv_slot_0..11`, `bake_slots_v1.bin`).
9. **완료 — 네이티브 굽기·장면 생성 중첩.** `SkyScene3D.tsx` `ensureVolumetricInstance`에서 `prewarmVolumetricBake` 동시 시작.
10. **완료 — 캔버스 2D 후처리 · 하늘 합성 CPU 커널 C++(NEON) 분리.** `canvas_bake.h` 7개 진입점(`canvasCompositeFrameStep` · `canvasFloatToRgba8` · `canvasResolveAccumF32` · `canvasSkyPostProcess` · `canvasDownsamplePremul2x2` · `canvasCloudShadowMap` · `canvasRgbaToLumaF32` · `canvasPackOpticalMasks`) 구현 및 `frameComposite.ts` · `SceneComposer.ts` · `CloudTopView.ts` · `cloudShadowMap.ts` · `photoPipeline.ts` 폴백 연결(`verify-canvas.js` 27/27 0바이트 차이, `./gradlew :app:packageRelease` 3 ABI 심볼 포함 확인).
11. **완료 — 셰이더 컴파일 스터터 개선(바이너리 캐시 보강 + 분할 컴파일 + 링크 계측).** `EXGLProgramCache.h` `ctxId` 키·`onContextDestroy`·`ensureEnabled`·정렬 해시·배열 유니폼 확장/음수 캐시·히트/미스 링크 텔레메트리 보강 및 `staggeredShaderCompiler.ts` + `SceneComposer`/`volumetricScene`/`SkyScene3D`/`EarthGlobeGL` 프레임당 1개 분할 링크 + 직전 프레임 유지(`verify-shader-stagger.js` 17/17, WebGL2 피크 프레임 9.90→3.80ms −61.6%, 최대 링크/프레임 11→1).
12. **완료 — 이전 굽기 작업 미취소 해결(C++ atomic 세대 토큰 + Kotlin latest-wins + JS 세대 전달).** `parallel.h` 6채널 `std::atomic<uint64_t>` 행 단위 조기 탈출, `NativeBakeModule.kt` `runLatestWins`(8인자 제한 준수, `flattenDemPatch` `ints[5..6]` 패킹), `modules/native-bake/index.ts` 및 호출부(200ms 디바운스·`cancelled()` 유지) 세대 동기화(`verify-cancel.js` C++ 9/9 + JS 5/5, 미취소 0바이트 차이).
13. **완료 — `verify-cloud-light.js` 분리 파일 경로 정합.** `cloudGenusShaders.ts` · `SkyScene3DTypes.ts`를 함께 읽도록 반영해 **25/26** 기준선 복구.
14. **남은 일 — 실기기(Android release APK) 프로파일링.** `EXGLProgCache` 콜드/웜 바이너리 링크 시간, 분할 컴파일 첫 진입 프레임 스파이크, 날짜/장소 고속 전환 시 C++ 조기 취소 및 캔버스 네이티브 경로 실기기 로그 계측 대기.

## 3. 완료 확인 체크리스트 (각 항목마다)
- [x] 취소 동작 및 분할 컴파일 검증 (`tools/precompute/verify-cancel.js` C++ 9/9 · JS 5/5, `tools/precompute/verify-shader-stagger.js` 17/17)
- [x] 맥북 바이트 비교 0 칸 차이 (`tools/precompute/verify-stratiform.js`, `verify-flow-bake.js`, `verify-wave.js`, `verify-canvas.js`, `modules/native-bake/wasm/verify-wasm.mjs`)
- [x] `tsc` 0 오류(기준 17 이하 유지), `verify-cloud-light` **25/26** 유지, `expo export:embed` 성공(4020 모듈)
- [x] `./gradlew :app:packageRelease` 성공 (`libexpo-gl.so` `onContextDestroy`/텔레메트리 · `libnativebake.so` `nativeAdvanceGeneration`/`nativeGetGeneration`/`nativeCanvas*` 3 ABI 심볼 포함 확인)
- [x] `log.md` 맨 위 한 줄, 관련 위키 쪽 갱신
- [x] main 에 커밋 (1~13번 모두 완료)
- [ ] Firebase 배포는 **사용자가 "배포해줘"라고 할 때만** (`firebase appdistribution:distribute … --testers <사용자 이메일>`, 이메일은 외부 요청에 쓰는 것이 허용된 유일한 경우)

## 4. 알려진 함정
- Expo Kotlin 비동기 함수 인자는 8개까지. 더 필요하면 리스트로 묶는다.
- `modules/native-bake/android/.cxx/` 는 빌드 캐시라 추적하지 않는다(.gitignore 확인).
- 폰에서는 `release` 빌드로만 판단한다(개발 번들은 느리고 `Maximum update depth` 경고가 있음).
- 같은 장소·날짜의 첫 진입은 계산이 필요하다. 그래서 계산 자체를 빠르게 하는 것이 목표다.
