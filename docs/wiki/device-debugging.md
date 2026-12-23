# 기기 디버깅 — 개발 패널 · 상태 줄 · 설정

한 줄: 기기 화면만으로 원인을 가르려면 개발 패널의 상태 줄과 칩을 본다. 갱신: 2026-11-26

## 개발 패널 여는 법
⚠ **릴리스 빌드에서는 막혀 있습니다**(`__DEV__` 전용). 릴리스에서 패널·카메라 성능 기록을 쓰려면 `EXPO_PUBLIC_DEV_PANEL=1 ./build-and-install.sh --force` 로 빌드(`src/utils/devPanelFlag.ts`, 기본 꺼짐 · 테스터 배포본에는 넣지 않음).
전문가 모드에서 머리줄의 **슬라이더 모양 단추(레이어)를 길게 누름**(짧게 누르면 레이어 창). `AppHeader.tsx` hdr-layers → `SkyScreen` openDev → `DevTuningPanel`.

## 상태 줄 읽기
- `볼륨: 동작 중 · 저 sc 27% · 중 — · 상 ci 69% · 해 24.8° · 빔 100% · τ 0.0 · METAR …` — liveScene 요약(예보 종류 · 운량 · 해 고도 · 저 · 중층 빔 투과 · DNI τ · METAR 운저).
- (PR #167) 끝에 `층 sc 300m τ10 / …` — 층별 렌더 두께와 미세물리 tauRendered. **τ 가 한 자리 수면 해 둘레 구름은 하얗게 빛남**(얇음).
- `33fps(30ms) · 구름 ×0.25 · 날씨 1.2s · 대기 10s(15파장)` — 구름 해상도 배율. **'자동' 칩이 켜져 있으면 고른 해상도(.5 · 1)보다 자동이 우선**.

## 칩(기본값)
L/M/H 품질(기기 low) · 해상도 · 뭉게 혹(billow) · 흐린 날 채우기(fill) · 위치별 햇빛(accurateSun) · 노을 그림자(low-sun shadow) · 먼 구름 가림(farSun) · 지형 대기 진단 ·
흐린 날 밝기 · 운량 격자 0/1/2(macro) · **물리 밀도(physics, 기본 켬)** · 얼음 무리(physicsIce) · 흐름(flow) · 층별 바람(flowUv) · 연속 형태(morph) · 산란 자르기(clampInscatter) · 박명 조도(irradianceLogMu) · 촬영 화면 볼륨.

## 설정 저장
`skySettings` 는 zustand persist 의 partialize 에 **없음** → 앱을 다시 켜면 코드 기본값. 기본값은 `SkyScene3D.tsx` 와 `useCelestialStore.ts` 두 곳에 있음(둘 다 바꿀 것).

## 기기에 보낼 확인 요청 요령
- 같은 시각 · 같은 방향에서 칩 하나만 끄고 켜서 두 장. 구름이 있는 시각(시간 막대)과 구름이 많이 보이는 방향.
- 계산 과정의 **구름 모양** 화면(종류 · 운량 · 높이 · 바람)을 함께 — 하네스 재현 입력.
- 사진은 EXIF 시각을 확인(앱 화면과 시각이 다르면 비교가 틀림 — 07:33 사진 대 08:13 화면).

## 출처
`docs/SANDBOX_MODE_PLAN.md §25.5~§25.9`, `src/components/SkyScreen/DevTuningPanel.tsx`, `src/components/SkyScene3D/SkyScene3D.tsx`.


## 텍스처 단위 한도(MAX_TEXTURE_IMAGE_UNITS 16) — 2026-11-26
- 증상: 구름 그늘이 사라지고 M 품질에서 화면이 검은 · 흰 블록으로 깨짐. 개발 패널 VOL 줄 끝 `텍스처 N/16` 에서 N 이 16 을 넘음(L 18, M `?`).
- 원인: 구름 패스(CloudsMaterial)와 대기 합성(EffectMaterial)의 조각 셰이더가 쓰는 샘플러가 기기 한도를 넘음. 하네스(SwiftShader)는 한도가 커서 재현 안 됨 — **진짜 GPU 에서는 `FRAGMENT shader texture image units count exceeds MAX_TEXTURE_IMAGE_UNITS(16)`**(맥북 M4 에서 재현).
- 고침: 세포 RGB + 가장자리 A 한 장(`noiseTile`), 거시 문턱 표 `vec4[64]` uniform, 거시 A|B 가로 한 장(`macroPairTexture`), 깊이 판 읽기 제거(장면이 비어 늘 "없음"). H(17)는 한도 16 이면 M 으로.
- 점검: 새 텍스처를 구름 · 합성 셰이더에 더하면 **하네스 샘플러 수**(`run-desktop.js` 가 장면마다 찍음)가 L · M 16 이하인지 확인. 데스크탑(진짜 GPU)에서 돌릴 것.

## 맥북 ↔ 폰 경로 차이 (2026-11-30)
같은 볼륨 코드라도 아래 층이 다름. 폰 Chrome 실험(`serve-phone.js`)이 ①과 ②~④를 가름.
| 층 | 맥북 하네스 | 폰 앱 | 상태 |
|---|---|---|---|
| ① GPU · 드라이버 · 셰이더 컴파일러 | Apple M4, ANGLE→Metal | Adreno 840, Qualcomm GLES 드라이버 직접 | **원인 층으로 확정(11-30 폰 Chrome 재현)** |
| ② GL 바인딩 | 브라우저 WebGL2(검증 · 확장 정직) | expo-gl JSI(float_linear 가짜 '있음', pixelStorei 일부만, 일부 함수 미구현) | float 표 흉내는 무변 |
| ③ JS 엔진 | V8 | Hermes(CPU 에서 만드는 잡음 · 날씨 · 파동 텍스처, 반정밀 변환) | 미확인 — state-hash 로 비교 가능 |
| ④ 앱 층 | 하네스 entry(블릿 · sRGB) | SceneComposer 누적 · 자동 해상도 · 측광 노출 · 개발 번들 여부 | 웹 앱 경로(맥북 Chrome)는 정상 → 코드 자체는 무죄, 기기 환경과의 조합만 남음 |
| ⑤ 화면 | Chrome 캔버스 | Android TextureView 합성 · 화면 색공간 · 폰 밝기 | 스크린샷은 합성 전 값이라 대부분 제외 |

### 폰 하얀 구름 결론 (2026-11-30)
- 가르는 도구: `serve-phone.js` + 폰 Chrome `?jobUrl=/jobs.json&jobIndex=N`(잡 `jobs-device-1130/phone-chrome.json`, 그림 아래 GL 정보 · 셰이더 해시 · 균일변수 되읽기). 진단 보기는 `main` 끝에서 출력을 쓰는 것(6 · 9 · 10)만 폰에서 믿을 만함 — 행진 안에서 radiance 를 바꾸는 보기(1~5 · 7 · 8)는 폰에서 거의 안 보였고, 행진 안에 기록 줄을 더하면(옛 11 · 12) 폰에서 구름이 통째로 사라짐.
- 원인 층: Adreno 840 드라이버(폰 Chrome 재현, expo-gl · Hermes 무관). 물리 빛 `genusMarchSun` 이 해 쪽 두께 ≈ 0. 옛 빛 · takram 기본은 정상. 셰이더 변형 `?sunMarch=1~4`(루프 상한 · gLite · 가벼운 밀도 · 고른 걸음)는 모두 효과 없음.
- 우회: `takramSun` 'auto'(Adreno 면 해 쪽 두께만 takram `marchOpticalDepth` + 그림자 지도). 점 격자 = 시간 업스케일(끄면 사라짐)은 별개 문제.

### 폰 GPU 크래시 · 버벅임 로그 분석 (2026-12-01)
- 증상: 핀치 줌 중 앱(`com.pplaner.beforeglow`)이 포그라운드에서 강제 종료(`signal 9 (Killed)`), 드래그·핀치 1~3초 멈춤, 시간 슬라이드 후 0.5~0.9초 멈춤.
- 로그 확정 원인:
  1. **GPU 과부하 타임아웃:** 핀치 프레임 **3.4초**(`Davey! duration=3394ms`, 세션 최대 6.1초, `waitForever`) → `Adreno-GSL: log_gpu_snapshot` 3회 · 동기화 객체 생성 실패 직후 종료. `volTex` 1~3초 구간에 `volCompile` 없음(셰이더 재컴파일이 아닌 순수 GPU 대기).
  2. **부하 급증 배경:** 이전엔 Adreno에서 `genusMarchSun`이 0을 반환해 가벼웠으나, `takramSun` 우회로 `marchOpticalDepth`가 표본당 `sampleMedia` 6회(3D fetch · billow · 비경량 `sampleWeather`)를 실제로 돌리며 GPU 과부하 발생 + 건물 그림자(14~16걸음 × 해+달)가 추가됨.
  3. **시간 변경 CPU 멈춤(별개):** `updateContinuousScene` 485~857ms + `volTexAlloc:2` (`cldRebuild`는 9~18ms).
- 대응 1·2단계 완료(2026-12-02):
  - `takramSunLite` 폰 Chrome(Adreno 840) 실측(컴파일 제외 steady): 기존 6걸음 **175.1ms/f** → 경량 6걸음 **21.8ms/f** → 경량 4걸음(`[4, 160, 2.0]`) **16.1ms/f**(10.9배) · 3걸음 **15.9ms/f**. 음영 정상 → Adreno 기본 4걸음 확정.
  - GPU 안전장치(`reportRenderMs`): 컴파일 제외 단일 렌더 250ms/700ms 초과 시 즉시 해상도·걸음 하강(level 1/2), 80ms 이하 90프레임 연속 시 복구. 상세는 [성능](performance.md).

### 앱 검은 하늘 — 앱이 자기를 웹으로 착각 (2026-12-23)
- 증상: 지형 · 건물 · 해 길은 나오는데 하늘과 구름만 새까맘. 로그 `[SkyScene] 볼륨 하늘 생성 실패: … EXGL: fenceSync() isn't implemented yet!`
- 원인: `expo-three` → `@expo/browser-polyfill` 이 앱에도 `window.document` 를 만듦. `typeof document !== 'undefined'` 로 웹을 가리던 곳이 앱에서도 참이 되어 웹 전용 길(`fenceSync` 대기, 비동기 컴파일)을 탐. 대기 표를 새로 구울 때 터짐(2026-12-22 의 fenceSync 도입 뒤 빌드).
- 고침: `src/utils/browserRuntime.ts` 의 `isBrowserRuntime()` 하나로 모음(React Native 실행기 전역이 있으면 앱). **엔진 · utils 에서 `typeof document` 로 웹을 가리지 말 것.** 컴포넌트는 `Platform.OS` 를 씀.
- 맥 하네스는 진짜 브라우저라 이 버그를 못 봄. 재현은 에뮬레이터로: `emulator -avd Medium_Phone_API_36.1 -read-only -no-window -gpu host`, 기존 릴리스 APK 의 `assets/index.android.bundle` 만 갈아 끼우면(expo export:embed → hermesc → zipalign → apksigner, `META-INF` 는 `.SF` · `.RSA` · `MANIFEST.MF` 만 삭제) 전체 빌드 없이 2분 안에 확인.
- 에뮬레이터 GPU 는 맥이라 Adreno 드라이버 문제 · 폰 프레임은 못 봄. 전후 그림: `docs/evidence/app-black-sky-1223.jpg`(이전 · 수정 · 수정 + 유리 켬)
