# 앱 구조 점검 (폴더 · 파일 · 함수 · 호출 · 번들)

최적화가 한 고비 넘긴 시점의 정적 점검. 코드는 바꾸지 않았고, 숫자는 `tools/audit/*.js` 로 다시 뽑을 수 있다.
갱신: 2026-12-08 · 기준 커밋 `bc61c0c` · 범위: 정적 분석(import 그래프 · AST · 번들 소스맵). **실행 중 호출 빈도는 범위 밖**(아래 남은 일).

## 지금 상태 — 멀쩡한 것
- `tsc` 0 오류(5초). 값(런타임) import 순환은 **2파일짜리 3쌍**뿐(아래 ⑩).
- 도달 불가 파일은 `index.js` 에서 9개(그중 3개는 `.web`/`.native` 플랫폼 파일이라 정상). 비밀값 패턴 0건. `firestore.rules` · `storage.rules` 는 소유자 · 크기 · 형식 제한이 걸려 있음.
- 스토어 구독: 선택자 있음 165 / 통째 구독 3(`MapPicker` · `PermissionRequestView` · `SettingsModal`). `any` 238개(그중 스토어 57), `TODO` 1개.
- 레이어 방향은 대체로 맞음: components→utils 433, components→theme 166, engine→utils 44 … 거꾸로 가는 import 는 6건(⑧).
- 네이티브 모듈 3개(`native-bake` · `astro-camera` · `mp4-encoder`)는 같은 모양(`expo-module.config.json` + `index.ts` + `android/`). `native-bake` 는 JNI 25 · Kotlin 함수 38 · TS 브리지 45, 바이트 비교 스크립트가 붙어 있음.

## 핵심 수치
| 항목 | 값 |
|---|---|
| 추적 파일 | 1,536개 · 78.7 MB (`tools` 952 · `src` 343 · `docs` 110 · `modules` 43) |
| `src` | TS/TSX 343개 · 124,270줄 |
| 번들(release, 최소화 뒤) | 12.6 MB · 모듈 약 4,020 · 자체 코드 3.5 MB(30.6 %) |
| 화면 하나가 끌고 오는 모듈 | App 335 · SkyScreen 263 · SunCamera 262 · Learn 226 · 설정 201 · 지도 197 |
| 최상위 함수 2,130개 길이 | ≥300줄 32개 · 150~299 46개 · 80~149 89개 |
| 불필요 export | 어디서도 안 쓰이는 export 30개(진짜 죽은 것) · 파일 안에서만 쓰는데 export 만 된 것 969개 |

## 문제와 권고 (우선순위순)

### P1 — 시작 속도 · 번들 크기 (효과 미측정: 적용 전후 `앱:JS번들시작` → 마운트 시간으로 확인)
1. **`inlineRequires` 꺼짐.** `metro.config.js` 가 Expo 기본값을 그대로 쓰고, 그 기본이 `inlineRequires: false`. `App.tsx` 가 `SunCamera` · `MapPicker` · `SettingsModal` 을(`TabNavigator` 경유로 `LearnScreen` 도) 정적으로 import 해서 앱이 뜰 때 화면 전부의 모듈(335개 + 그들의 npm 의존)이 한꺼번에 평가된다. → 켜고 측정. 위험: 모듈 최상위 부작용의 순서(`SplashScreen.preventAutoHideAsync` 등은 `App.tsx` 최상위라 영향이 작을 것으로 보이나 기기 확인 필요).
2. **`lucide-react-native` 1.19 MB(번들의 10.4 %).** 42개 파일이 배럴(`from 'lucide-react-native'`)로 가져와서 아이콘 라이브러리 전체가 들어가고, `inlineRequires` 가 꺼져 있어 시작 때 전부 평가된다. → 쓰는 아이콘(수십 개)만 개별 경로로 가져오거나 한 파일(`src/components/ui/icons.ts`)에서 재수출.
3. **지운 포털 기능의 잔재.** 커밋 `839619e`(계정 · 포털 기능 삭제) 뒤에도 남은 것: ① Firebase `auth · firestore · storage` 가 번들 0.63 MB(5.5 %)에 있고 `config/firebase.ts` 가 시작 때 `initializeAuth` 까지 실행 ② 어디에도 안 붙은 UI 파일 `PostDetailModal`(808줄) · `CompareChips` · `reportContent` · `snsShare` · `SettingsAccountSection`(281줄) · `SceneBar` · `accountDeletion` 중 `PRIVACY_URL` 이외 ③ 스토어의 클라우드 사진 코드(`currentUser` · `togglePhotoVisibility` · `removeGlobalPhoto` · 빈 `syncGlobalPhotos`/`syncSavedLocations`) ④ 이것들이 `useCelestialApp` 반환(67멤버) → `App.tsx` → `TabNavigator` props 로 계속 흘러감 ⑤ `functions/` · `firestore.rules` · `storage.rules`. → **사용자 결정 필요**(계정 삭제 · 신고 UI 는 스토어 정책과 엮였던 기능이라 지울지 되살릴지 먼저 정할 것). `tools/shader-preview/verify-record-ui.js` · `verify-result-ui.js` · `verify-scene-ui.js` 도 이 파일들을 읽으므로 같이 정리.
4. **`expo-three` 가 끌어오는 폴리필 약 1.2 MB** — `expo-2d-context` 0.66 + `text-encoding` 0.52 + `@expo/browser-polyfill`. 코드가 쓰는 건 `Renderer` · `loadTextureAsync` 두 개(3개 파일). 대체 구현(`new THREE.WebGLRenderer({context})` + 직접 텍스처 로더)이 가능하지만 three 가 `document`/`canvas` 를 찾는 경로가 있어 기기 확인이 필수 → 후순위 후보.
5. **`react-native-reanimated` 0.65 MB** — `src` 는 직접 안 씀. `@shopify/react-native-skia` 의 선택 의존으로 번들에 들어온 것으로 보임(확인 필요). 지우기 전에 skia 가 reanimated 경로를 실제로 타는지 확인.
6. **직접 쓰지 않는 의존성**: `expo-image-picker` · `expo-status-bar` · `react-native-view-shot` · `expo-dev-client`(다른 패키지가 요구하지도 않음), 웹용 `react-dom` · `react-native-web`(웹 하네스가 쓰는지 확인). 네이티브 코드 · 권한이 APK 에 같이 들어감.

### P2 — 구조
7. **거대 함수 · 컴포넌트(상태가 한 함수에 몰림).**
   | 함수 | 줄 | 특징 |
   |---|---|---|
   | `SkyScene3D` (컴포넌트) | 4,990 | `useRef` 243 · `useEffect` 43 · 훅 329 · 중첩 깊이 42 |
   | `createVolumetricScene` | ~~2,860~~ → 426(단계 함수 4개 + Core + Shared, 2026-12-09 분해) | 최상위 `let` 89 · `const` 138 · 반환 객체 51멤버 |
   | `SunCamera` | ~~2,788~~ → 훅 본문을 단계 훅 9개로 분해(2026-12-09), 본체 839줄(JSX 포함) | `useState` 67 · `useMemo` 37 · 훅 211 |
   | `SkyScreen` | 2,217 | `useState` 46 · 훅 181 |
   | `createSceneComposer` | ~~1,100~~ → 본 함수 140줄 + 단계 함수 4개(2026-12-09 분해) | `let` 33 → `vst` 객체 · 반환 객체 37멤버 |
   | `useCelestialApp` | 767 | 반환 객체 67멤버(포털 잔재 포함, ③) |
   → 한 번에 가르기보다 **상태 덩어리별로 훅 · 서브 팩토리로 뽑기**(예: `SkyScene3D` 의 제스처 · 오버레이는 이미 `useSkyGestures` · `useSkyGlobeOverlays` 로 일부 분리됨). 기능은 그대로 두고 `tsc` + 하네스 판정으로 확인.
8. **엔진과 컴포넌트의 경계가 반쯤만 정리됨.** `components/SkyScene3D` 32개 중 React 를 쓰는 건 7개뿐이고, 나머지 25개(약 15,100줄: `SceneComposer` · `CloudSlab` · `TerrainField` · `BuildingField` · `TerrainRing` · `StarField` · `MoonMesh` · 각 `*Shaders` …)는 순수 three.js · GLSL 이다. → `src/engine/` 으로 옮기는 게 이름에 맞음. 이미 거꾸로 가는 import 6건: `engine/volumetric/volumetricShaders.ts` → `SceneComposer` · `TerrainField` · `terrainLook`(3건), `utils/perf/loadingProgress` · `utils/ui/snsShare` · `utils/ui/teleport` → `store`(3건). 이동 + 상수(`TERRAIN_DIST_GLSL` 등) 위치 정리로 해소.
9. **타입 위치 때문에 생기는 7파일 순환(타입 한정).** `useCelestialStore.ts` 가 `LayerState` · `SkySettings` 를 `components/SkyScene3D/SkyScene3D` 에서 가져오는데 실제 정의는 `SkyScene3DHelpers.ts`. → store 가 정의 파일(`SkyScene3DHelpers.ts`)에서 직접 가져오거나 두 타입을 `SkyScene3DTypes.ts` 로 옮기면 `MapGlobe ⇄ useSkyGestures ⇄ … ⇄ SkyScene3D ⇄ store` 순환이 끊김. 엔진 쪽 6파일 타입 순환(`cloudGenus` ⇄ `cloudFlow` ⇄ `cloudMorph` ⇄ `cloudPhysics` ⇄ `cloudSkeleton` ⇄ `cloudGenusShaders`)도 공유 타입 파일로 풀 수 있음.
10. **값(런타임) 순환 3쌍**: `utils/terrain/presetTerrains` ⇄ `utils/weather/weather` · `demTileCache` ⇄ `demTiles` · `cloudGenus` ⇄ `cloudGenusShaders`. 지금 동작은 하지만 모듈 평가 순서에 기대는 상태(특히 `inlineRequires` 를 켜면 드러날 수 있음 → ①과 같이 처리).
11. **폴더 · 이름 정리.** `utils/photo`(24) vs `utils/photoAlgorithms`(6) 구분이 모호, `utils/ui`(35)에 계산 · 데이터가 섞임(`calcSteps` · `learnNoteData` · `timeBriefing`), 캐시 모듈 5개(`binaryCache` · `jsonDiskCache` · `persistentCache` · `cachePolicy` · `debouncedPersist`)가 `utils/` 루트에 흩어짐, `components/` 루트에 `SunCamera.tsx` + `.styles.ts` + `Stamp.ts`(2,956줄 기능이 폴더 없이) · `SettingsModal*` · `PostDetailModal` 등.
12. **작은 헬퍼 중복. (2026-12-09 본문이 같은 것은 정리, 나머지는 의도적으로 남김 — log.md 참고)** `clamp` 14개 파일 · `clamp01` 5 · `wrap180` 4 · `wrap360` 3 · `norm360` 3 · `nowMs` 5 · `lerp` 3 · `gauss` 3 … `utils/math.ts` 가 이미 있음. 단, `engine/volumetric` 안의 복사는 JS ↔ C++ **바이트 동일 검증** 때문에 의도된 것일 수 있어 그쪽은 손대기 전에 검증 스크립트로 확인. (같은 본문의 큰 함수 복붙은 0건.)
13. **죽은 export 30개**(`cloudGenus.ts` 12 — `MULTI_SCATTER_ORIG` · `GENUS_LIGHT_DECL` · `SUN_BAKE_*` 등, `mvtTiles.ts` 4, `appPerf.ts` 3 …). 과한 export 969개는 가치가 낮아 둠.

### P3 — 위생 · 문서
14. **문서 낡음.** `WORKSPACE_GUIDE.md` 는 `engine/` · `hooks/` · `widgets/` 를 모르고, 없는 파일 5개(`CelestialChart.tsx` · `TimeSlider.tsx` · `SunsetSimulation.tsx` …)를 적어 둠. 위키 4쪽(`overview` · `cloud-lighting` · `cloud-microphysics` · `next-for-antigravity`)에 옛 경로 `VolumetricProbe` 가 남음.
15. **스토어**: 한 스토어에 멤버 114개(상태 53 · 액션 61), `persist` 에 `version` · `migrate` 가 없음(저장 형식을 바꾸면 이전 설치와 충돌할 수 있음), `any` 57.
16. **저장소 정리.** ① 루트의 이상한 폴더 `file:/Users/…`(`.harness` 산출물이 `file://` 경로로 잘못 써진 흔적, git 은 무시) ② `tools/` 에 추적 중인 로그 · 산출물 4개(`*.log` · `*.out`) ③ `.gitignore` 의 전역 `*.txt` 규칙에 예외가 계속 늘어남 ④ `google-services.json` 이 `.gitignore` 에 있는데도 추적됨(비밀값 패턴은 없었음) ⑤ `scratch/`(2개) · `tools/legacy/`(9개) 보관 파일.
17. **자동 검증.** CI 없음(`.github` 없음) · 린터 없음(그런데 `eslint-disable` 주석 31개) · 한 번에 도는 검증 명령 없음(`verify:sky` 하나뿐, `verify-*.js` 는 CLAUDE.md 에 흩어져 있음). → `npm run verify` 로 `tsc` + 구름 판정 3종 + 바이트 비교(`verify-stratiform` · `verify-flow-bake` · `verify-wave` · `verify-canvas` · `verify-cancel` · `verify-shader-stagger`)를 묶기.
18. **`tools/` 952개**(`genus-ruler` 501 · `shader-preview` 368). 자료 폴더라 문제는 아니나, 앱 구조 점검에서는 제외하고 색인만 유지.

## 제안 순서
1. **측정부터**: ①(`inlineRequires`)과 ②(아이콘 배럴)는 파일 몇 개만 건드리고 효과가 클 가능성이 높음 → 적용 전후 JS 번들 평가 시간과 번들 크기를 같은 방법으로 비교.
2. **잔재 정리(③)는 사용자 결정 후** — 계정 · 신고 기능을 되살릴지 완전히 접을지에 따라 지우는 범위가 달라짐.
3. **기계적 구조 정리**: ⑨ 타입 위치 → ⑩ 값 순환 → ⑧ 엔진 파일 이동 → ⑪ 폴더 이름. 동작이 안 바뀌고 `tsc` · 하네스로 확인 가능.
4. **큰 분해(⑦)는 점진적으로**, 한 번에 한 덩어리씩.
5. 위생(⑭~⑰)은 틈날 때. `npm run verify` 묶음은 구조 정리 전에 먼저 만들어 두면 안전망이 됨.

## 진행 — 0단계(안전망 · 기준값) 2026-12-09
- `npm run verify`(`tools/verify-all.js`) 추가: 13단계(`--bundle` 포함) 약 28초, 종료 코드 = 실패 단계 수.
- 판정 스크립트가 옛 글자 모양을 찾던 4건을 현재 코드에 맞춤(의미는 같음 확인): `verify-cloud-edge` 2건(레인 블록 꼴 · 맑은 칸 `eRamp`), `verify-cloud-cells` 1건(레인 넣는 경로 3곳), `verify-cloud-light` 1건(해 직사광 줄 치환이 배열 join 꼴).
- **남은 실패 1건은 실제 코드 변경**: `verify-cloud-light` "노을색은 직사광 몫에만" — 커밋 `23a04ff`(제목은 cityTimeScale 분리 리팩터)가 `gWarmChroma`(노을색을 직사광 몫에만 곱하는 보정)와 함께 `649d1da` 의 역광 감쇠(`gDiff3DBack` · `gDiffBacklit`) · 세로 주변광(`gVertAmb`)을 지움. → **2026-12-09 해결**: 의도된 변경(노을색은 계산으로만)으로 확인하고 판정을 바꿈([구름 빛](cloud-lighting.md)).
- 기준값(커밋 `cd7c05c` 기준): Android 번들 12.61 MB(소스맵 귀속 11.45 MiB — 자체 코드 3.51 · `lucide-react-native` 1.19 · `three` 1.05 · `react-native` 0.66 · `expo-2d-context` 0.66 · `react-native-reanimated` 0.65 · `text-encoding` 0.52 · Firebase 계열 0.63). 폰 시작 시간 기준값은 이 커밋 이후 빌드의 로딩 로그로 받을 것(대기).

## 진행 — 포털 잔재 정리(③) 2026-12-09
사용자 결정: 포털 정리, 필요하면 나중에 다시 추가(삭제 커밋 `839619e` · 이번 정리 커밋이 git 기록에 남아 있음).
- 지운 것: 소스 7개(`PostDetailModal` · `SettingsAccountSection` · `CompareChips` · `reportContent` · `snsShare` · `accountDeletion` · `config/firebase.ts`), 의존성 `firebase`(pnpm), 서버 쪽 `functions/` · `firestore.rules` · `storage.rules`, `eas.json` 의 `EXPO_PUBLIC_FIREBASE_*` 환경 변수(구글 지도 키는 그대로).
- 스토어: Firebase import · `GlobalPhoto` · `currentUser` · `globalPhotos` · 신고 · 차단 상태와 빈 동기화 함수들 · `togglePhotoVisibility` · `publishGlobalPhoto` · `removeGlobalPhoto` · `initializePendingUploads` · `uploadTimers` 삭제. `setPhotoFeedback` · `setPhotoCompare` 는 로컬 저장만 남김. `useCelestialApp` · `App` · `TabNavigator` 의 `globalPhotos` · `removeGlobalPhoto` 전달도 삭제.
- 남긴 것: 설정 창의 개인정보 링크(`PRIVACY_URL` → `config/links.ts`), `firebase.json` 의 **hosting**(`public/` — 개인정보 · 계정 삭제 안내 페이지), `.firebaserc`, `google-services.json` + Gradle 플러그인(Firebase App Distribution 배포용으로 보여 건드리지 않음).
- 판정: `verify-record-ui`(칩 · 상세 판정 삭제, 저장소 판정은 서버 쓰기 없음으로) · `verify-result-ui`(상세 판정 삭제, 의존 목록 정규식은 낡아 있던 것을 현재 모양에 맞춤).
- 결과: `tsc` 0 오류 · `npm run verify --bundle` 13/13 · Android 번들 **12.62 → 11.78 MB**(−0.84 MB).
- 남은 것: `i18n.ts` 의 계정 · 신고 문구와 `SettingsModal.styles.ts` 의 계정 스타일(쓰이지 않음, 그대로 둠), `useCelestialApp` 반환 멤버 수 줄이기, 스토어 `persist` 의 옛 키(`hiddenPhotoIds` 등)는 이전 설치에 남아 있어도 해가 없음.

## 기준값 — 폰 시작 시간(2026-12-09, 빌드 1.0.0 (42) = `ec44531`, Adreno 840, 개발 패널 "로딩 로그 복사")
| 구간 | 첫 실행(셰이더 miss 4) | 두 번째 실행(miss 0) |
|---|---|---|
| JS 번들 시작 → 첫 마운트 | 0.19 s → 0.26 s | 0.18 s → 0.27 s |
| GL 컨텍스트 받음 | 0.37 s | 0.68 s |
| 장면 생성(`하늘:장면생성`) | 1.29 s | 1.22 s |
| 시작 로딩 완료(startupDone) | 13.29 s | **6.09 s** |
| 첫 화면 노출(스플래시 끝) | 13.64 s | **6.27 s** |
| 셰이더 링크 대기 합 | 7.59 s(miss 4 = 6.9 s, 최대 5.2 s) | 0.54 s(hit 65 = 95 ms) |
- 셰이더 캐시는 소스 해시로 찾으므로 **셰이더를 고친 빌드는 첫 실행에 miss 비용(약 7 s)을 한 번 낸다**(이번엔 구름 패스 211 KB 5.2 s · 142 KB 둘 0.8 s씩). 설치 뒤 두 번째 실행부터 기준값.
- 두 번째 실행의 남은 시간(startupDone 6.1 s): `하늘:프리워밍` 3.97 s(4 fps, 최대 1.86 s 멈춤) · 합성기(`EffectComposer`) 만들기 0.73 s(JS 계산, GL 대기 3 ms) · 대기 표 복원 0.27 s · 첫 볼륨 프레임 0.76 s · 첫 `파동장` 네이티브 0.84 s(보통 20 ms).
- **번들 평가는 시작 시간의 병목이 아님**: JS 번들 시작 0.18 s · 첫 마운트 0.27 s. `inlineRequires` · 아이콘 묶음은 번들 크기 · 다운로드에는 도움이 되나 시작 시간은 많아야 0.1 s 안팎 → 우선순위를 뒤로.
- 의문(원인 미확인): ① 첫 화면 뒤 +9.35 s 에 `파동장` 네이티브 2.84 s · JS 2.75 s 멈춤(진행 중 표식 없음) ② `파동장` 네이티브 계산이 16~20 s 에 약 0.3 s 간격으로 되풀이(1회 7~30 ms, 가끔 JS 0.4~0.7 s 멈춤) — 의도된 갱신인지 불필요한 재굽기인지 확인 필요 ③ 시작 직후 볼륨 프레임 0.44~0.76 s.

## 측정 — 구조 점검 뒤 빌드(1.0.0 (42) = `09d31d89`, Adreno 840, 셰이더 캐시 hit 63 · miss 0)
| 구간 | 기준값(`ec44531` 두 번째 실행) | 이번 |
|---|---|---|
| JS 번들 시작 → 첫 마운트 | 0.18 s → 0.27 s | 0 → **0.021 s** |
| GL 컨텍스트 받음 | 0.68 s | 0.47 s |
| `하늘:장면생성` | 1.22 s | **0.38 s**(합성기 만들기 0.73 → 0.04 s · 대기 표 0.27 → 0.09 s) |
| `하늘:프리워밍` | 3.97 s(4 fps) | 2.77 s(4 fps · 최대 1.27 s 멈춤) |
| 시작 로딩 완료(startupDone) | 6.09 s | **3.82 s** |
| 첫 화면 노출 | 6.27 s | **3.99 s** |
| 셰이더 링크 대기 합 | 0.54 s | 0.12 s |
- 해석 주의: 기준값 빌드(`ec44531`) 뒤로 구조 정리 말고도 시작 경로 변경이 같이 들어갔을 수 있어 **`inlineRequires` 단독 효과로 못 박지 않는다**. 다만 "JS 번들 시작 → 첫 마운트" 0.27 → 0.02 s 는 지연 평가(`inlineRequires`)와 아이콘 개별 경로가 가리키는 방향과 같다(앞의 "번들 평가는 병목 아님" 판단은 이 구간에 한해 틀렸음 — 모듈 평가가 0.25 s 였다).
- 남은 병목(이번 로그): ① `readPixels` 80회 1.67 s(`stepVolumetricScene → readPending` 7회 0.77 s, 최대 355 ms · `buildConnectedSeaTexture` 92 ms) ② 프리워밍 중 합성 942 ms 프레임 + JS 정지 1.19 s ③ 첫 화면 뒤 +7.8 s 볼륨 렌더 357 ms ④ `구름굽기:날씨 디스크캐시 복원`이 13.5 s 에야 나옴(날씨 굽기 네이티브는 0.78 s 에 이미 돎 → 작업 #3 과 관련) ⑤ `파동장` 네이티브가 첫 화면 뒤에도 약 0.3 s 간격으로 되풀이(1회 8~26 ms) — 앞의 의문 ② 여전히 미확인.
- **남은 병목 5개 조사 결과(2026-12-09, 코드 읽기 — 기기 재측정은 아직)**:
  - ① `readPixels` 1.67 s: 범인은 `exposureMeter.readPending`(16×16 측광 읽기)이 GPU 가 바쁠 때 한 번에 100~355 ms 씩 막는 것. expo-gl 은 PBO 오프셋 · `fenceSync` 를 지원하지 않아 비동기 읽기가 불가능하고, 읽기를 늦춰도 GL 큐 순서상 더 나아지지 않음(이미 "직전 프레임만 기다리는" 최소 위치). → **느리게 읽혔으면(>40 ms) 걸린 시간의 4배(최대 2 s) 동안 다음 측광을 미룸**(`setExposureMeterAdaptive`, 앱에서만 켬 · 하네스는 꺼서 결정적). 화면 평균은 천천히 변하는 값이라 GPU 가 한가하면 예전과 같음. 근본 해결은 노출을 GPU 안에서 결정하는 것(측광 CPU 읽기 제거) — 노출 곡선(JS) 이식이 필요해 따로.
  - ④ `날씨 디스크캐시 복원`이 13.5 s: **버그 아님** — "주변 시간 프리워밍" 루프(`prewarmScenesAsync`)가 이웃 시각마다 날씨 · 파동장을 디스크 캐시에서 복원 · 굽는 것(날씨 256² = 262 KB, 파동장 디스크 읽기도 ms 단위).
  - ⑤ `파동장` 네이티브가 0.3 s 간격: **의도된 동작** — 같은 루프가 이웃 시각마다(키가 달라) 파동장을 한 번씩 굽는 것(1회 8~26 ms, 디스크에 저장). 불필요한 재굽기가 아님.
  - ② 프리워밍 4 fps · 942 ms 합성 프레임 · ③ +7.8 s 볼륨 렌더 357 ms: 첫 볼륨 프레임들의 새 셰이더 · 텍스처 첫 사용 비용(`새셰이더=5 새텍스처=20`)과, 지구본(두 번째 GL 문맥, +6.2 s 시작)이 GPU 를 같이 쓰는 시점이 겹친 것으로 보임. 소스만으로는 못 줄임 — 기기에서 Perfetto/Adreno 프로파일 필요.

## 진행 — 순환 import 정리(⑨ ⑩) 2026-12-09
- 순환 그룹 **7파일 타입 순환 + 값 · 타입 5그룹 → 0그룹**(`node tools/audit/graph.js` 의 CIRCULAR 0).
- 방법은 한 가지: **정의를 import 없는 작은 파일로 옮기고, 옛 파일이 그대로 다시 내보낸다**(옛 import 경로 호환). `skySettingsTypes.ts`(`LayerState` · `SkySettings`) · `weather/terrainData.ts`(`TerrainData`) · `cloudPresets`(`LayerKey`) · `demTileCache`(`demTileUrl`) · `cloudGenusKey.ts`(`GenusKey`) · `primarySky` 는 핸들 타입을 정의 파일에서.
- 예외 하나: `cloudGenus` 가 `cloudGenusShaders` 를 **다시 내보내던 것은 지움**(값 순환의 유일한 간선) — 가져다 쓰던 `volumetricScene` · `SkyScene3DTypes` 와 도구 스크립트 3개를 `cloudGenusShaders` 직접 import 로 바꿈. 앞으로 셰이더 함수는 `cloudGenusShaders` 에서 가져온다.
- 효과: 지금은 동작 변화 0. `inlineRequires` 를 켤 때 모듈 평가 순서에 기대던 곳이 없어짐(① 선행 조건 충족).
- ⑧ 끝(같은 날): 순수 three.js · GLSL 23개를 `components/SkyScene3D` → `engine/scene/`(`git mv`). 앱 import · `verify` 3종 · 도구 118개 경로 · 위키 1곳 고침. 남은 `components/SkyScene3D` = React/UI + 공용 타입. 엔진 → 컴포넌트 거꾸로 import 5 → 2건(`utils` → `store` 두 건만 남음).
- ⑬ 끝(같은 날): 진짜 죽은 export 19 → 9개(지운 것은 `mvtTiles` 상수 4 · `TSUN_ATLAS_MARK` · `BLUR_INTENSITY` · `BILLOW_SUN_MARCH` · 동기 `flattenDemForBuildings` · 폴더 `index.ts` 의 타입 재수출 2). **일부러 남긴 9개와 이유**:
  - `appPerf` 의 `isPerfTraceEnabled` · `perfSinceStart` · `perfNoteAction`, `cameraPerfTrace.isCameraPerfEnabled` — 계측 모듈의 작은 공개 접근자. 특히 `perfNoteAction` 은 호출하는 곳이 없어 긴 정지 로그의 `직전동작` 이 늘 `-` 임(쓰이게 하려면 호출을 심어야 하는 **미완 연결**, 지우면 안 됨).
  - `cloudGenusShaders` 의 `MULTI_SCATTER_ORIG`(takram 원문 — 위 FAST 판이 무엇을 줄였는지의 기준 문서) · `CLOUD_DEBUG_VIEW_COUNT`(위 디버그 보기 번호 설명 주석의 끝).
  - `SceneComposer.resolveAccumCanvasAsync` — 장노출 누적 해소의 **C++ 우선 · JS 폴백** 진입점. **확인 끝(2026-12-09): 앱 미연결, 일부러 참조 구현으로 둠.** 앱의 장노출 누적 해소는 GPU(`composer.resolveAccumulation` + `ACCUM_RESOLVE_FRAG`)가 하고, CPU 캔버스 경로는 필요 없다. 네이티브 C++/Kotlin/JNI 와 JS 참조(`resolveAccumCanvasJs`)는 `verify-canvas` §2b 가 바이트 일치를 검증한다. `composeSkyPostCanvasAsync` 도 같은 처지(앱 미호출). CPU 폴백이 필요해질 때 연결한다.
  - `globalWindCirculation.getGlobalWindAtlasTexture` — 동기판, 하네스 · 시험용으로 일부러 둠(앱은 `loadGlobalWindAtlasTexture`).
  - `AdaptiveDatePicker.web.tsx` 의 `AdaptiveDatePicker` — 웹 전용 플랫폼 파일(번들러가 `.web` 로 고름), 죽은 것 아님.
- 남은 구조 일: ⑦ 진행 중(끝: liveScene `buildLiveSceneImpl` 716줄 → 단계 16개, `createSceneComposer` 1100 → 773줄, `useCelestialApp` → 훅 3개로 분리, `SkyScreen` 2,672 → 584줄 + 단계 훅 5파일 · 렌더 고정 시험, `SkyScene3D` 5,256 → 287줄 + 단계 훅 6파일) · ⑪ 폴더 이름(일부 끝: `utils/cache/` · `utils/photo/algorithms/`; `components/` 루트 나머지는 앱 공용 6개라 그대로: AppHeader · TabNavigator · InfoCard · GenericSlider · PermissionRequestView · ResultCompare · SunPathOverlay) · ⑦ 거대 함수 분해 · ⑫ 헬퍼 중복 · 거꾸로 import 2건.

## 다시 돌리기
`node tools/audit/graph.js`(고아 · 순환 · 팬인/아웃 · 레이어) · `ast.js`(긴 함수 · 중복 본문 · 미사용 export · 값 순환 — `unused.json` 을 만듦) · `dead.js`(진짜 죽은 export, `ast.js` 뒤에) · `misc.js`(고아 후보 참조 · 헬퍼 중복 · 미사용 의존성 · 큰 추적 파일) · `hygiene.js`(`any` · 로그 · 스토어 구독) · `giants.js`(거대 함수 내부) · `who.js`(진입점별 도달 모듈 · `graph.js` 뒤에) · `bundle-size.js`(번들 소스맵 귀속 — 먼저 `npx expo export:embed --platform android --dev false --entry-file index.js --bundle-output "$AUDIT_OUT/bundle.js" --sourcemap-output "$AUDIT_OUT/bundle.map" --bundle-encoding utf8 --assets-dest "$AUDIT_OUT/assets"`). 산출물 폴더는 `AUDIT_OUT`(기본: 임시 폴더 `solar-audit`). 모두 읽기 전용.

## 남은 일
- **실행 중 호출 빈도**(어떤 함수가 몇 번 · 몇 ms 도는지)는 정적 분석으로 못 봄 → 기기에서 `앱:JS번들시작` · `날씨굽기` · `하늘:장면생성` 계측 로그([성능](performance.md) · [기기 디버깅](device-debugging.md))로 확인.
- ①~⑥ 적용 후 번들 크기 · 시작 시간 전후 비교.
- ③ 결정(계정 · 신고 UI 를 되살릴지 접을지).
- ⑪ 끝(같은 날): `utils`→`store` 역방향 import 2건(`teleport.ts` · `loadingProgress.ts`) 제거 — 타입은 utils 로, store 구독은 `hooks/useAppLoadingProgress.ts` 로. `src/utils` 에서 store 를 가져오는 곳 0.
- ⑭ 끝(같은 날): `WORKSPACE_GUIDE.md` 새로 씀 · 위키 옛 경로 정리. ⑯ ② 끝: 추적 중 로그 · 산출물 4개 추적 해제. 남은 ⑯: `google-services.json`(ignore 인데 추적됨 — 빌드에 쓰는지 사용자 확인 필요) · 루트 `file:` 폴더(ignore 됨) · `scratch/`. ⑮ 스토어 `persist` `version`/`migrate` 는 저장 형식 변경이라 사용자 결정 후.
- 마무리(2026-12-09): ① `inlineRequires` 켬 · ② 아이콘 개별 경로(번들 11.78 → 10.22 MB) · ③ 포털 잔재(i18n · 스타일 · 훅 반환 · 죽은 액션) 정리 · ⑮ `persist` version/migrate. **남은 것**: ⑥ 안 쓰는 의존성 6개 제거(`pnpm remove expo-image-picker expo-status-bar react-native-view-shot expo-dev-client react-native-reanimated react-native-worklets` — 코드·설정·android 참조 없음 확인, `gradle.properties` 의 `libworklets.so` pickFirst 한 줄도 같이) · ④ expo-three 폴리필(기기 확인 필요, 보류) · `google-services.json` 은 Gradle 플러그인이 써서 유지.

## 출처
`tools/audit/*.js` 실행 결과(2026-12-08, 맥북). 포털 기능 삭제 커밋 `839619e`, 구조 리팩터 `05b3faf`, Expo 기본 `inlineRequires: false`(`@expo/metro-config` `ExpoMetroConfig.js`).
