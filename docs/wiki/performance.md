# 성능 — 시간 스크롤 · 카메라 회전 때 도는 일

한 줄: 매 프레임 비용은 GPU 구름 행진(특히 해 쪽 추적)이 가장 크고, 회전 때는 지형 빛 패스를 원해상도로 다시 그리며, 시간 스크롤 때는 새 시간대마다 날씨 텍스처를 굽는다. 갱신: 2026-12-23

## 프레임 흐름(`SkyScene3D.tsx` 렌더 함수 → `volumetricScene.ts`)
매 프레임: 장면 키 검사 → (시간대가 바뀌면) 장면 다시 만들기 → `setDate` → 지형 거리 · 빛 패스 → (시선이 바뀌면) `setView` → `renderToTexture`(구름 행진) → 합성.

## 시간 스크롤(isSliding)에서 하는 일
| 단계 | 언제 | 비용(측정 · 어림) |
|---|---|---|
| 날씨 텍스처 굽기 `setSceneAsync`(흐름 · 거시 격자 · 세포 등) | 한 시간 칸이 바뀔 때(같은 시간 캐시면 건너뜀) | 하네스 V8 첫 구움 196 ms, 캐시 뒤 28 ms. **기기 상태 줄 "날씨 1.2s"**. 스크롤 중엔 프레임마다 4 ms 씩 나눠 구움 → 수 초 늦게 바뀜 |
| 하루 미리 굽기(prewarm) | PR #169 부터 **끄는 중에도**(조각 4 ms, 막대 위치에 가까운 칸부터) | 예전엔 끄는 중 멈춰 미리 안 구운 시간으로 가면 위 비용 |
| `buildLiveScene` + 예보 보간 | 분이 바뀔 때(끌기 중 150 ms 간격) | 0.9 ms + 0.2 ms(V8) — 작음 |
| `updateContinuousScene` | 위와 같이 | 균일변수 갱신, 시간 칸이 바뀌면 거시 격자 텍스처 다시 |
| `setDate`: 해 빛 · 드리프트 · 연무 · 도시 불빛 | 거의 매 프레임 | 가벼움 |
| 먼 거리 가림 지도 farSun | 해 고도 10° 아래, 끌기 중 해 1.5° · 방위 3° 마다 | V8: 운량 격자 4.8~6.5 ms, 지도 2.1~2.4 ms(기기는 몇 배) |
| 지형 빛 패스(아래) | 끌기 중 해 1.5° 마다 | 지형 · 건물 한 번 더 그림 |

## 카메라 회전에서 하는 일
| 단계 | 비용 |
|---|---|
| **구름 행진 `renderToTexture`** — 매 프레임 | 가장 큼. 기기 30~35 fps 에서 해상도 자동 ×0.25 까지 내려감 |
| **지형 빛 · 거리 패스 `prepareTerrainDistance`** — 시선 키가 바뀔 때마다 | 지형 · 건물 전체를 **원해상도 MRT×3** 으로 다시 그림 + 본 패스에서 또 그림(깊이만) → 지오메트리 두 번 |
| 시간 누적(TAA) 끊김 · 정착 18 프레임 | 회전 · 시각이 바뀌면 누적이 처음부터 → 정착 동안 쉬지 않고 그림 |

## 구름 행진 한 표본의 일(정적 셈, 물리 빛 · 흐름 · 세포 · 가장자리 켬)
- 날씨 읽기: 흐름 무늬 4 + 거시 격자 2 + 세포 ≤4(레인당) + 가장자리 fBm ≤4(레인당, PR #167) — 구름 있는 레인만.
- 모양: 3D 모양 잡음 1 + 흐름 결 · 찢기 잡음 ≤4.
- **해 쪽 추적 8 걸음(끌기 중 6) × (가벼운 날씨 + 모양)** — 표본 비용의 절반 이상.
- 확산 · 하늘빛: 기둥 적분 루프 8 × 4 레인을 **두 번**(확산장 · 하늘빛) — 텍스처는 없고 연산만.
- 먼 거리 지도 1, 대기 표 몇 번.

## 방향(사용자 결정 2026-11-26)
걸음 · 계산을 줄이는 근사는 손을 뗐을 때 차이가 커서 피함. **같은 계산을 미리 · 덜 자주 하고 재사용**하는 쪽으로: ② 미리 굽기(#169) → ③ 지형 패스 나누기 → ① 해 쪽 두께 빛 부피(deep opacity map, 평소에도 같은 것을 씀).
날씨 텍스처 A/B 섞기는 표본당 읽기가 16 → 32 번이라 버림.

## 개선 후보(효과 큰 순)
1. ~~해 쪽 추적 줄이기~~ — 먼 구간 굽기로 함(2026-12-23, 아래 절). 남은 것: 구름 분포(운량 · 무늬) 굽기.
2. 지형 패스 — 회전 중엔 거리 · 빛 판을 구름 해상도로 줄이거나, 빛 판은 해가 바뀔 때만 다시.
3. 가장자리 fBm 을 해 쪽 추적(gLite)에서 건너뛰기 — 걸음마다 ≤4 번 읽기 절약(그늘 경계 차이는 작음).
4. 기둥 적분을 한 번만(확산장 · 하늘빛 공유).
5. 스크롤 중에도 앞뒤 시간대부터 미리 굽기, 날씨 굽기를 워커로.

## 측정 한계
V8(데스크톱 Node · 크롬) 수치. 기기(Hermes · 모바일 GPU)는 측정 안 함 — SwiftShader 시간은 믿을 수 없음. 기기에서 단계별 ms 를 개발 패널에 찍는 계측이 다음 단계.

## 기기 로그 실측(2026-12-01, Adreno 840)
- **GPU 과부하 크래시(`signal 9 (Killed)`):** 핀치 줌 중 한 프레임 **3.4초**(`Davey! duration=3394ms`, 세션 최대 **6.1초**, GPU `waitForever` 기록) → `Adreno-GSL: log_gpu_snapshot` 3회 · 동기화 객체 생성 실패 직후 앱 강제 종료. 시스템 lmkd는 다른 앱을 종료했고, 우리 앱의 직접 사인은 GPU 감시 장치 타임아웃.
- **드래그·핀치 버벅임(같은 원인):** `volTex` 1~3초 프레임에 `volCompile`(셰이더 재컴파일) 없음 → 순수 GPU 대기.
  - 주범 1: `takramSun` 우회(3edb213)가 Adreno에서 `marchOpticalDepth`를 활성화하며 표본마다 무거운 `sampleMedia`(3D 텍스처 7~8회 + `billowField` cos 24회)와 비경량 `sampleWeather`(결 비틀기·세포·가장자리 fBm)를 6걸음 반복(조기 종료 없음).
  - 주범 2: 건물 그림자(511581b)가 지면·건물 화소마다 14~16걸음 × 해 + 달 추적.
- **시간 변경 버벅임(CPU, 별개):** 손을 뗄 때 `updateContinuousScene`이 한 프레임에서 **485~857ms** 점유, 시간 변경마다 볼륨 텍스처 2장 재할당(`volTexAlloc:2`). `cldRebuild`는 9~18ms로 원인이 아님.
- **최적화 진행 현황(2026-12-02 갱신):**
  1. **완료 — `takramSunLite` + 4걸음 기본값 확정:** 폰 Chrome(Adreno 840, 390×844, res 0.5, 컴파일 제외 순수 GPU steady): 기존 6걸음(`sampleMedia`) **175.1ms/f** → 경량 6걸음 **21.8ms/f**(8.0배) → 경량 4걸음(`[4, 160, 2.0]`, 600m) **16.1ms/f**(10.9배, 62fps) · 경량 3걸음(`[3, 210, 2.3]`, 601m) **15.9ms/f**. 음영 정상 확인 → Adreno 기본값 `[4, 160, 2.0]`(드래그/가드 중 `[3, 210, 2.3]`) 확정.
  2. **완료 — GPU 안전장치(`volumetricGovernor.ts` · `volumetricScene.ts` · `SkyScene3D.tsx`):** 기존 governor는 `intervalMs >= 250`을 idle로 무시해 GPU 스톨 때 해상도가 안 내려갔음. `reportRenderMs(volRenderMs)` 추가(셰이더 컴파일 프레임 제외): 250ms 이상 1회 즉시 1계단 하강 + level 1(걸음 ×0.72, 해 3걸음), 700ms 이상 1회 즉시 최소 해상도(0.25) + level 2(걸음 ×0.50, 보폭 ×1.5, billow off — 유니폼만 변경해 재컴파일 0회). 정상 80ms 이하 90프레임 연속 시 단계 복구(`governor-check.js` 15/15).
  3. **완료 — 시간 변경 CPU 분산 + 텍스처 재사용(`macroField.ts` · `macroShader.ts` · `farSun.ts` · `volumetricScene.ts`):**
     - 주범 확정: `getOrBuildCachedMacroTex`가 `noise: false`로 `buildMacroField`를 부를 때도 128×128 다중 대역 2D FFT(`fitBeta`·`newState`·`synthesizeLatent`)를 매번 돌리고 결과를 버리고 있었음.
     - 고속 경로 `buildMacroCoverOnly` 추가(V8 128×128 3밴드 **55.97ms → 0.68ms, 82.7배 향상, `maxDiff=0`**; `buildMacroField`는 그대로 두어 `g1-md5` 호환 유지).
     - `updateMacroPairTexture`(고정 `256×128` 1장 제자리 덮어쓰기) · `buildFarSunMap(..., reuseTex)`(`farSunTexPool` 제자리 덮어쓰기)로 시간 변경 시 `volTexAlloc:2` → 0화.
     - `updateContinuousScene` · `setInteracting(false)`의 64→128 거시 격자 및 `farSun` 정밀 승격을 취소 가능한 `setTimeout(0)` 조각으로 분산.
  4. **완료 — 건물 그림자 GPU 최적화 + 기존 베이크 결함 수정(`TerrainFieldShaders.ts` · `TerrainField.ts` · `BuildingField.ts` · `cameraPerfTrace.ts`):**
     - 지형 건물 그림자: 512×512 RGBA8 `bldShadeRT` (`TERRAIN_BLD_SHADE_BAKE_FRAG`)에 태양(RG)·달(BA) 지평선각(`-0.05..1.55 rad`)을 사전 베이크하고, `FIELD_FRAG`의 16걸음 `buildingShadowAt` + DEM 재샘플링을 `uBldShadeTex` 1회 읽기로 대체(샘플러 총 12개 유지 ≤ 16).
     - 기존 `shadeMapRT` 결함 수정: 시간 슬라이더 조작 중(`skipShadeBake`) 통째로 건너뛰어 산 그림자가 멈추던 문제 → `~2°`(`0.035 rad`) 양자화로 부드럽게 갱신 후 정지 시 `0.57°`(`0.01 rad`) 정밀 베이크. 낮(`uSunAltRad >= 0.08`)에 불필요하게 돌던 달 그림자 베이크·마치 차단.
     - 건물 간 그림자(`BuildingField.ts`): `moonShare`/`uSunAltRad` 가드로 낮 달그림자·밤 해그림자 상호 배제, `bf_neighborBuildingShadow` 750m 컷 + `tan(lightAlt)` 비교(`atan` 제거) + 고도 기반 탐색 거리 단축 + 14→8걸음 및 완전 차폐 `break`.

## 출처
`src/components/SkyScene3D/skyScene3DGlFrame.tsx`(렌더 함수), `src/components/SkyScene3D/skyScene3DGlVolPrep.tsx`(startDayPrewarmIfNeeded), `src/engine/scene/SceneComposer.ts`(prepareTerrainDistance · drawTerrainDistance), `src/engine/volumetric/volumetricScene.ts`(setDate · updateContinuousScene · applyFarSun · applyInteractionLod), `src/engine/volumetric/cloudGenus.ts`(COLUMN_GLSL · genusMarchSun), `src/engine/volumetric/farSun.ts`. 측정 스크립트는 `.harness/bench/`(저장소 밖 작업물).

## 앱 전체 계측(2026-12-05)
- 코드: `src/utils/appPerf.ts`(구간 · 표식 · 프레임 · JS 정지), `src/utils/perfWatch.ts`(볼륨 하늘 상태 → 로딩 에피소드). 기존 `perfTrace.ts`(__DEV__ 전용) · `cameraPerfTrace.ts`(카메라 프레임 단계) · `ascentTrace.ts`(상승)와 별개로 **릴리스에서도** 켜짐.
- 로그 한 줄 형식: `[성능] 이름 1234ms | 41fps 느림7/50 최대210ms 끊김1 | 메타`. 표식은 `[성능] ◆ 이름 @경과ms`, JS 정지는 `[성능] ⚠ JS정지 Nms | 진행중=… 직전동작=…`.
- 잡는 것: 앱 시작(`앱:JS번들시작` → 마운트 → 스플래시 닫음 → startupDone → 첫 화면), `로딩:날짜/시각/장소`(하늘이 바빠졌다 한가해질 때까지), `하늘:장면생성/구름굽기/프리워밍/날씨수신`, `화면:탭·카메라·지도·설정·날짜창`, `카메라:이동방식·촬영모드·우주 진입/복귀`, `기능:촬영`, 상시 JS 정지(≥150ms).
- 읽기: `adb logcat -d -s ReactNativeJS | grep 성능`. 요약표는 개발 콘솔에서 `__perfReport()`(느린 순).
- 남은 일: 기기 실측 → 가장 느린 구간부터 원인 추적. 프레임은 JS 스레드 rAF 기준(GPU 프레임은 `cameraPerfTrace` 가 담당).
- **기기 실측(2026-12-05, 시작 약 26~28초)**: 장면생성 10~13s(3D 노이즈 2.2s · 대기 LUT 1.1s · 합성기 쪽 4~6s 정지) → 날씨 굽기 · 파동장 → 구름 셰이더 컴파일 3회(첫 렌더 6개 5.3s · 1개 1.7s · 얼음 변형 4.3s). 큰 정지의 정체는 `animate` 한 프레임(`볼륨렌더`) 안의 셰이더 컴파일. 얼음 변형 컴파일은 제거(위). 남은 후보: 두 번째 1.7s 컴파일의 정체 확인, 첫 컴파일을 로딩 뒤로 미루기/쪼개기, 노이즈 굽기 · LUT 캐시.
- **얼음 변형 고정 확인(2026-12-05)**: 스플래시 뒤 4.3s 재컴파일 사라짐. 시작은 여전히 27.5s(상한 25s 초과, stage=cloud). 구간: 장면생성 15.6s → 첫 렌더 컴파일 5.6s(6개) · 두 번째 1.7s(1개) → 날씨 텍스처 + 파동장 ≈ 15s(구름굽기) → 프리워밍 10s. 우선순위 후보: ① 시작에 첫 장면을 낮은 해상도(S 작게)로 먼저 보이고 뒤에서 승격 ② 노이즈 · LUT · 컴파일 쪼개기/캐시 ③ 천체(astro) 모드 장노출 합성 상시 정지(1s×반복) ④ 시각 변경 로딩 4~5s(날씨 굽기 반복).

### 셰이더 프로그램 바이너리 캐시(2026-12-06)
- 원인: 기기 시작의 큰 멈춤 대부분이 three 프로그램 컴파일·링크(구름 셰이더 원문 15만 자). Android EGL blob 캐시가 이 크기를 담지 않아 매 실행 다시 컴파일.
- 해법: expo-gl 네이티브 패치(`patches/expo-gl@16.0.10.patch` → `node_modules/expo-gl/common/EXGLProgramCache.h`, `EXWebGLMethods.cpp` 의 shaderSource/compileShader/attach/bindAttrib/link/getShader* 가 거침). 키 = FNV-1a64(GL_RENDERER·GL_VERSION·셰이더 종류+원문·attrib 바인딩), 파일 머리에 두 번째 해시로 확인. 적중이면 셰이더는 컴파일하지 않고 COMPILE_STATUS=참·로그 빈 문자열로 답함.
- 확인: `adb logcat -s EXGLProgCache` — 첫 실행 `miss … compile+link Nms, stored`, 두 번째 `hit … Nms`. 드라이버 갱신 시 키가 바뀌어 자동 재생성, 깨진 파일은 지우고 재컴파일.


## 노출 결정 GPU 이전(2026-12-09)
- 측광 → 순응 곡선 → 평활을 GLSL 1×1 텍스처로 옮겨 노출 때문의 동기 `readPixels` 를 없앰. 코드: `src/engine/volumetric/exposureMeter.ts`(`attachGpu` 등) · `volumetricSceneBake.ts`(톤맵 패치) · `volumetricScene.ts`(렌더 단계). 시험 `tools/audit/verify-gpu-meter.js`. 폰에서 `측광읽기` ms 확인 필요. 끄기: `setExposureMeterGpu(false)`.

## 12-17 ~ 12-19 프레임 느려짐 구간 찾기(2026-12-19, 맥북 M4 GPU 하네스)
같은 장면 · 같은 옵션(앱 기본 · 흐름 · 세포 · 매크로 켬), 390×584, 프레임당 ms(warm, GPU 동기 포함). 잡은 `jobs-device-1611` 3개 + 서울 12-19 09:04 · 03:17.

| 시점 | L 0.5 | L 0.25 | M 0.5 | 서울 09:04 | 서울 03:17(흐림) |
|---|---|---|---|---|---|
| d71a0f63(생애 이전) | 9.1 | 7.6 | 8.1 | 9.7 | 16.1 |
| 4e612873 덩어리 생애 ~ f3a16fee | ~11 | 8.8 | 9.7 | 8.8 | 17.0 |
| bf1b41fc 번짐 진단 칩 ~ 36c207d6 | 14.3 | 12.0 | 13.0 | 10.4 | 18.0 |
| **a2607351 날씨 UV 왜곡 · 뭉침** ~ 지금 | 29.6 | 24.9 | 29.6 | 16.4 | 34.7 |

- **원인 분리(같은 HEAD 에서 하나씩 되돌려 잼, ms)**: 지금 29.6 → 진단 스위치 끔 27.1 → +무늬 왜곡 끔 24.9 · 뭉침 끔 25.7 · 둘 다 끔 23.8. **보폭 기준만 예전으로**(`customCloudRaymarch3` `spanForStep = max(activeSpan, min(raySpan, 4000))` → `raySpan * 0.55`, `longRayW` 기준 activeSpan → raySpan, 최대 보폭 220/640 → 240/720 m; 빈 공간 1.45 배는 그대로) **14.9** — a2607351 증가분 대부분(≈12 ms)이 광선 보폭이 잘아진 것. 흐린 서울 03:17 은 보폭 되돌려도 27.7(이전 17.2) — 단면 하한(gFloorMask) · 먼 길 변경 몫 남음. 보폭 변경 목적은 '수평 층 줄무늬 제거'라 되돌릴 때 줄무늬 비교 필요(같은 커밋의 입구 지터 1.45 배가 줄무늬를 따로 막는지 확인).
- 진단 스위치(bf1b41fc `hdKeep` · `hazeDiag > 6.5` 블록): 끄면 2.5~3.3 ms 줄어듦 — 확인됨.
- **a2607351 이 ×2.1**: `warpWeatherUv`(층마다 tNoiseTile 2번) + `clumpCloudCov`(층마다 2번)를 밀도 표본마다 · 층마다 부름 — 켜진 층 3개면 표본당 텍스처 읽기 +12. 둘 다 "매크로 컷 직후 빈 공간 조기 탈출" **앞**에 있어 구름 없는 표본도 냄. customCloudRaymarch4(먼 길) · volSurfaceCloud 에도 같은 것 추가.
- bf1b41fc +3 ms: 셰이더 진단 스위치 `hdKeep`(꺼짐에도 곱셈 · 분기 남음) 외 바뀐 것이 없어 보이나 원인 분리 실험은 아직(자동 모드가 임시 워크트리 셰이더 수정을 막음).
- 4e612873 덩어리 생애 +1~1.5 ms(층마다 해시 4번 + sin 4번).
- JS 쪽(하네스로 안 잡힘): 상단 연산 LED(21957b89)가 무거운 프레임마다 setTimeout 재설정 + 0.11 s 다시 그리기, DotSpinner(a2607351, ActivityIndicator 대체)가 백그라운드 알림 pill 이 떠 있는 동안 0.09 s 마다 JS 다시 그리기 — expo-gl 은 JS 스레드에서 그리므로 직접 경쟁. 프리워밍은 조작 중 멈춤(문제 아님).
- 재현: 워크트리 + `node tools/genus-ruler/volsky/run-desktop.js /tmp/perf-jobs.json outDir 390 584`, 요약 `/tmp/perfsum.js`.
- **고침(2026-12-19)**: ① 보폭 기준을 예전으로(raySpan × 0.55 · 최대 240/720 m · longRayW 는 raySpan; 빈 공간 1.45 배 · 입구 지터는 그대로) ② 진단 스위치를 `#ifdef HAZE_DIAG` 로 — 진단 칩을 켤 때만 셰이더에 들어감(setHazeDiag 가 define 넣고 재컴파일) ③ 연산 LED 타이머를 하나로(무거운 프레임마다 clear/set 하지 않음). 결과(ms, 지금 → 고침): L 0.5 29.6 → 15.0 · L 0.25 24.9 → 12.3 · M 0.5 29.6 → 13.9 · 서울 09:04 16.4 → 13.4 · 흐림 03:17 34.7 → 28.4. 지평선 줄무늬 차이 없음 `docs/evidence/2026-12-19-step-revert.jpg`. 남은 것: 흐린 장면 +11 ms(a2607351 단면 하한 · 먼 길), 무늬 왜곡 · 뭉침 ≈3 ms, DotSpinner 0.09 s JS 다시 그리기, 폰 실측.
- **흐린 장면 나머지 분리(2026-12-19, 같은 하네스, 서울 03:17 · 같은 구름 낮 13:00 · 해 진 뒤 08:28/08:40 추가)**: 지금 03:17 27.7 · 낮 흐림 31.4 ms. 판 바닥 밀도(a2607351 `gSheetFloorW` · `gFloorMask`) 끄면 20.6 / 25.4 — 판이 구멍 없이 차서 '구름 안' 표본이 늘어난 몫(의도한 그림, 되돌리지 않음). 고층운 값 · 먼 길 · 상층 투영 그늘은 ±0.7 ms 이내. **구름 안 표본마다 도는 햇빛 행진(`marchSunOpticalDepth`, evalSunDensity 4번)이 본체**: 끄면 12.4 / 13.4, 2걸음이면 21.6 / 24.9, 1걸음 17.2 / 20.9. evalSunDensity 안은 판 섞기 · 거시 · 성장 각 ≈2.5 ms 로 고르게 나뉨(한 곳에 몰리지 않음). 투과율에 따른 걸음 줄이기는 얇은 판이라 −1.7 ms 뿐(넣지 않음).
- **고침(2026-12-19)**: 표본 점에서 해가 지평선 아래면(`sunAltVis ≤ 0.001` — 직달 · DIFF3D 가 이미 0) 햇빛 행진 대신 기존 권운용 해석 근사로 sunTau. 결과: 밤 흐림 03:17 27.7 → 15.2(그림 8비트 픽셀 동일), 해 진 뒤 흐림 08:28 20.2 → 10.9 · 08:40 19.2 → 9.1 · 08:40 위 30.3 → 15.2, 조각구름 08:28 11.6 → 11.4, 낮 장면 변화 없음. 해 진 뒤는 sunTau 가 하늘 확산광 반태양 감쇠 · 위상 등방화에도 쓰여 평균 1.3~2.3(최대 16)/255 차이 — 눈으로는 구분 어려움 `docs/evidence/2026-12-19-sun-march-night-skip.jpg`. 남은 것: **낮 흐린 장면 31 ms**(햇빛 행진이 18 ms — 행진 걸음 사이 2D 운량 재사용 등은 화질 영향 검토 필요), 무늬 왜곡 · 뭉침 ≈3 ms, DotSpinner, 폰 실측.

## 웹 시작 · 셰이더 낭비 제거(2026-12-23)
맥북 Chrome(M4) 실측. **실제 Windows PC 와 폰에서는 재지 않음.**

| 낭비 | 원인 | 고침 | 수치 |
|---|---|---|---|
| 같은 재질을 두 색공간으로 링크 | 화면(sRGB)과 렌더 타깃(선형)이 달라 three 가 따로 컴파일. 미리 컴파일한 표면 · 대기 · 톤 패스는 안 쓰이고 첫 장면에서 다시 동기 링크 | 웹 `renderer.outputColorSpace` = 선형(`skyScene3DGlSetup.tsx`) | 링크 98 → 83, GL 호출 동기 대기 88 → 41 ms. 남은 미사용 링크는 아직 안 켠 상태용 예열(다른 define) |
| 8초가 지나면 컴파일 완료로 침 | 안 끝난 프로그램으로 그려 화면이 멈추고(FXC 구름 행진 약 50초, 컨테이너 Wine+ANGLE 실측) 다음 큰 셰이더도 동시에 걸림 | `staggeredShaderCompiler` 가 `isReady()` 를 직접 폴링. 폐기 · 컨텍스트 유실에도 안 멈춤. 로딩 화면은 App.tsx 상한(25초 · 6초)으로 넘어감 | 단위 검사 2건(`verify-shader-stagger` [2b]) |
| 표면 · 대기 타깃이 화면보다 큼 | 볼륨 장면을 만드는 몇 초 사이 캔버스가 DPR 2 → 1.5 로 줄었는데 끝난 시점 크기를 적어 `setSize` 를 건너뜀 | 만든 크기를 적음(`skyScene3DGlVolPrep.tsx`) | DPR 2 첫 화면 2560×1600 → 1920×1200(화소 −44 %). 대신 우연한 초과 표본이 없어져 건물 가장자리 계단이 조금 더 보임(`docs/evidence/2026-12-23-web-surface-1to1.jpg`) |
| 웹은 노이즈 · 대기 표를 매번 새로 구움 | 저장이 동기 `readPixels` 라 웹에서 꺼 둠(읽기는 연결돼 있었음) | PBO + fenceSync 비동기 읽기 → IndexedDB(`volBakeBackend.web.ts`, 저장 형식 `volumetricBakeSave.ts`) | 두 번째 실행부터 굽기 약 4.6초 없음, 첫 실행 저장 약 0.1초. 옛 코드 · 앱 동기 읽기 · 웹 PBO 가 노이즈 3 MB · 표 25 MB 바이트 같음 |

## 해 쪽 먼 광학두께 굽기(2단계, 2026-12-23) — `customCloudSunBake.ts`
해 쪽 걸음은 세계 좌표 · 해 방향만의 함수라 미리 구워 재사용. 표본마다 첫 1걸음만 정확히 걷고 나머지(8걸음 배치의 2~8번째 + 상층 투영 그늘)는 읽음.
- 저장: 관측점 둘레 ±48 km, 384×384×12높이, RGBA16F(채널 = 레인) 아틀라스 1536×1152 두 장(약 28 MB). 가로는 √ 간격. 샘플러 15/16.
- 켜짐: 앱 `sunBake` 'auto'(웹 켬 · **Adreno 폰 끔**). 웹은 첫 화면 뒤 비동기 컴파일, 네이티브는 시작 분할 컴파일.
- 다시 굽기: 층 · 날씨가 바뀌면 200 ms 안정 뒤 프레임당 한 조각(12프레임), 그동안 정확 행진. 바람 · 해의 느린 변화는 프레임당 조각의 1/4. **해가 빠르게 움직이면(시간 재생 · 스크럽) 굽지도 읽지도 않음** — 그대로 두면 굽기 8.9 ms/프레임이 아낀 3~4 ms 보다 컸음.

| 측정(맥북 M4, 폰 · Windows 미측정) | 끔 | 켬 |
|---|---|---|
| 하네스 960×640 · res 0.5 · high, 10장면 구름 프레임 | 11.9~25.0 ms | 10.8~23.2 ms(장면별 −7~18 %) |
| 웹 앱 Chrome 2560×1600, 흐린 3층 올려다보기, 구름 행진 | 112 ms | 95 ms(−15 %) |

화질(해 24걸음 기준과의 평균 차 /255, 끔 → 켬): 정오 적운 0.40 → 0.35 · 위 0.69 → 0.46 · 섞임 0.10 → 0.14 · 아침 0.59 → 0.55 · 아침 해 반대 1.49 → 0.73 · 해질녘 ac 1.34 → 0.52 · 정오 sc 0.36 → 0.19 · 저녁 cb 0.84 → 0.75 · 겨울 흐림 0.11 → 0.09 · **새벽 해 3~4° 0.75 → 1.61(여기만 나빠짐)**. 비교 그림 `docs/evidence/2026-12-23-sun-bake.jpg`(열: 끔 · 켬 · 기준 / 행: 정오 적운 · 아침 해 반대 · 새벽).
고른 값의 근거: 범위 96 → 48 km · 256 → 384 · 높이 8 → 12 · 배치 4 → 8걸음이 차이를 줄였고 속도는 거의 같음. 가까운 정확 걸음 1 → 2 는 이득이 작고 느려짐.
