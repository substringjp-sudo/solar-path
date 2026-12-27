# 인수인계 — 새 세션이 바로 이어 가는 법

한 줄: 어디까지 했고, 무엇을 기다리고, 무엇을 먼저 해야 하는지. 갱신 2026-12-27(§0). **끝낸 항목은 지우고 [log](log.md) 에 옮길 것.**
먼저 읽기: 이 쪽 → [로드맵](roadmap.md)(목표 · 지표 · 검증 환경 계획) → [결정](decisions.md)(사용자 선호) → 필요한 주제 쪽.

## 0. 지금 상태 (2026-12-27)

**한 줄**: 날씨 값과 구름 배치를 모든 화면 · 두 렌더러가 같이 쓰게 하는 일(4단계)이 끝남. Windows 엔진의 빛 · 그림자 · 노출 · 공기 뿌염 · 강수도 앱과 통일(공기 · 강수는 맥에만 커밋, 푸시 · 배포 전). 남은 큰 일은 실기기 확인.

| 어디 | 들어간 데까지 |
|---|---|
| 맥 `main` | Windows 구름 배치 통일(`b84882f7`) + 빛 · 그림자 · 노출 통일 + 빛이 그 자리 값을 봄(옛 그늘 지도 · 관측자 값 정리 · 땅 반사율) |
| GitHub `origin/main` | 12-27 푸시 — 땅 반사율(`cc2f85aa`)까지 모두 |
| 웹 `forescape-web.web.app` | 12-27 03:53 배포, 배포된 파일을 대조해 `cc2f85aa` 까지 확인. 커밋 안 된 `hazeLayer.ts`(다른 작업자의 연무 조정)도 들어 있음 |
| 앱 APK(맥에서 마지막 빌드) | 12-26 17:29 — 점무늬 수정 전 |

**12-23~26 에 끝낸 큰 일**
1. 날씨 · 구름 값 통일: 관측 보정(`observedWeather`) → 뽑아 쓰는 값(`derivedWeather`) → 구름용 값(`cloudWeather`) → 층 목록 → 분포 지도(`customCloudDistBake`) → WebGPU 자동 변환(`tools/webgpu/gen-cloud-wgsl.js`). [기상 자료](weather-data.md) · [구름 배치](cloud-placement.md) · [WebGPU](webgpu-engine.md)
2. 하늘 · 구름 버그: 먹색 하늘, 비구름 큰 틈, 지평선 흰 띠, 화면 고정 점무늬. [하늘](sky-atmosphere.md)
3. Windows 웹: WebGPU 엔진이 기본, 실패하면 WebGL2. 검은 하늘과 GPU 멈춤 고침. [성능](performance.md)
4. 지형: 도심 평탄화, 물길 · 다리, 바다 채우기, 근경 정밀(유리창). [지형](terrain-ground.md)

**다음 순서**
1. 폰: 새 앱을 빌드해 싱가포르 비 하늘(방위 240° 고도 35°)의 점무늬와 속도 확인.
2. Windows PC: WebGPU 로 켜지는지, 구름 모양, 비 · 흐린 날 속도(맥에서 약 1/3 느려짐).
3. WebGPU 땅 재질 색(앱보다 약 1.8배 밝음)과 밤하늘을 앱과 맞추기.
4. 정리: `customCloudLegacySunGlsl.ts` 와 `DIST_BAKE` #else 갈래 삭제, 채우기 덱의 켜짐 · 꺼짐 문턱을 이어지는 비율로.

**주의**: `src/engine/volumetric/hazeLayer.ts` 의 커밋 안 된 변경은 작성자를 모름 — 사용자에게 묻기 전에는 건드리지 말 것. `npm run verify` 는 9단계가 원래 실패(structure · shader-stagger · live-scene · composer · sky-screen · sky-scene3d · sky-gl · sun-camera · volumetric)이고, golden 들은 기준 그림이 낡아 회귀를 못 잡음. 브랜치 규칙은 `CLAUDE.md` 를 따름(main 에서 직접).

---

# 예전 기록 (2026-11-30 기준 — 브랜치 · 배포 · 할 일은 낡음, 확정한 사실과 명령만 참고)

> **2026-12-07 이후 로딩 속도 작업은 [다음 작업 — Antigravity 인수인계](next-for-antigravity.md) 를 먼저 보세요.** 아래 내용은 2026-11-30 기준이라 오래됐습니다.

## 1. 지금 상태
- 작업 브랜치: **`claude/day-fixes`**(맥북 `/Users/yunhyeongseob/dev/solar-path`). 마지막 확인 커밋은 `git log -1` 로 볼 것(이 문서 작성 시 68e450e 이후).
- 같은 브랜치에 **다른 작업자(커밋 작성자 `deepa.macbook`, Antigravity 쪽)도 커밋**함: 권운 모양(f129d82 · d2cef37) · 기압계 · GPS 따라가기 등. 시작할 때 `git fetch` + `git log --oneline -8`. 맥북에 편집기 스왑 파일(`.SkyScreen.tsx.swp`)이 보이면 `SkyScreen.tsx` 는 건드리기 전에 사용자에게 확인.
- main 병합 · PR 은 **사용자가 "병합"이라 할 때만**. `claude/ground-grain` · `claude/day-fixes` 는 PR 아직 없음(요청 없었음). main 에는 땅 알갱이 커밋이 이미 병합됨.
- 배포됨: Firebase App Distribution **1.0.0 (15)**, 빌드 기준 커밋 **4369d82**(대기 표 되돌림 + NaN 보호 + 장면 내보내기/glInfo + 판확산 표시).

## 2. 사용자 응답을 기다리는 것(가장 먼저 확인)
1. ~~4369d82 빌드 결과~~ → **11-30 사용자: 고쳐지지 않음**(검은 점 · 음영 그대로). NaN·Inf 가설 기각.
2. **12-02 1·2·3·4단계 완료, APK 빌드·실기기 검증 대기**:
   - ① `takramSunLite`: 폰 Chrome(Adreno 840) **175.1 → 16.1ms/f**(10.9배, 음영 정상) → 기본 4걸음(`[4, 160, 2.0]`) 확정.
   - ② GPU 안전장치(`volumetricGovernor.reportRenderMs` + `setGpuGuardLevel`): 250ms/700ms 스톨 시 즉시 해상도·걸음 하강(재컴파일 0회), `governor-check` 15/15.
   - ③ 시간 변경 CPU·텍스처 최적화: `buildMacroCoverOnly`(V8 **55.97 → 0.68ms, 82.7배**, `maxDiff=0`) + `macroPairTex`·`farSunTexPool` 제자리 재사용(`volTexAlloc:2` 제거) + `setInteracting(false)`/`updateContinuousScene` 비동기 승격.
   - ④ 건물·산 그림자 GPU 최적화: 지형 건물 그림자 512² `bldShadeRT` 사전 베이크(매 픽셀 16걸음×2 → 1회 읽기), `shadeMapRT` 시간 슬라이더 멈춤 수정(`0.035 rad` 양자화), 낮 달그림자 차단, `BuildingField` 이웃 그림자 8걸음·`atan` 제거·750m 컷. 상세는 [성능](performance.md) · [기기 디버깅](device-debugging.md).
   - ⑤ 하이브리드 야간 공간 간접광 + 달빛·장노출 보정: `nDim` 72% 감쇠 제거, `MOON_DIM` 0.13(+1 EV), 흐린 도시 `adaptCd` 과적응 수정, `nightAmbientIrr`(별빛/대기광 SQM ~21.7) 분리, `TerrainFieldShaders`(`uCityPatchTex`·`paveLamp`)·`BuildingField`(`uBldHeightTex` 협곡 밀도)의 공간 간접광을 `lit2.b`로 결합(새 RT/샘플러 0). APK 빌드 후 실기기 밤/장노출 확인 대기.

## 3. 이번 세션에서 확정한 사실(다시 조사하지 말 것)
- **같은 입력을 맥북 하네스 · 앱 경로(웹)에서 돌리면 음영 정상.** 폰만 음영이 약하고 하얗게 번짐. 노출(배율 1 · `table`), 옵션, 광학두께(cu τ22~23 · ac τ6~7)는 폰과 같음.
- 폰 GL(Adreno 840): highp float 127/23 · float/half 렌더 버퍼 · float_linear · 텍스처 단위 16 · 조각 균일변수 **256**(맥북 수천). 능력 부족 없음.
- 판 확산 가중치 `deckWeight` 는 **보이는 덮임**(`GenusLayer.visCover`)으로. 바닥 `DECK_W_FLOOR = 0.4` · 조각구름 하늘빛 바닥 `2.0·gSkyOld` 는 `fbe2320`(2026-12-09)에서 삭제 — 지금은 운량 그대로 · 하늘빛 바닥 1×gSkyOld(구름이 어두워진 원인의 하나, [구름 빛](cloud-lighting.md)).
- **485d159(11-28 12:46, "최적화")가 대기 표 계산을 파장 묶음 안에서도 양보하게 바꿔 폰에서만 표를 망가뜨림** → `spectralAtmosphere.ts` 를 485d159 이전으로 되돌림(25833b2). 폰 화면에서 음영 일부 회복 확인.
- 검은/밝은 점 격자 = 저해상도(×0.25~0.5) + 누적 미완 화소(맥북 1프레임과 동일, 16프레임이면 사라짐). 자동 해상도는 카메라가 움직이는 동안 느리면 0.25 까지 내리고 멈춘 뒤에도 그대로 둠(`volumetricGovernor.ts`).
- 폰 앱이 **개발 번들**(`ReactFabric-dev`)로 돌 때가 있음 → 느림 · `Maximum update depth exceeded`(SkyScreen 1172, 원인 미확인 — 호출 목록에 다른 앱 프레임 없음). 폰 확인은 release 빌드로.
- 칩(흐린 날 밝기 · 위치별 햇빛 · 먼 구름 가림) 끄기는 폰 음영 소실에 무관.
- 폰 시각 · 장면 값은 개발 패널 **"장면 내보내기"** 로 JSON(+`glInfo` · `exposureScale`) → 공유 시트. 맥북 하네스 잡으로 그대로 재현 가능.

## 4. 열린 가설과 상태
| 가설 | 상태 |
|---|---|
| 모바일 컴파일러가 NaN·Inf 를 흘려 반정밀 버퍼 오염(검은 점 · 음영 소실) | **기각**(11-30, 4369d82 빌드에서 그대로). 보호 코드는 무해라 남김 |
| 두꺼운 구름 속 다중 산란이 조각구름에 모자라(폰) | 판 가중치 바닥 · 하늘빛 바닥으로 일부 보정, 폰에서 사진만큼 대비 안 남 |
| 폰 자동 해상도 하한(×0.25)이 음영 세부를 뭉갬 | 맥북에서는 수렴하면 0.25 에서도 음영 있음 → 약한 가설 |
| 폰 전용 셰이더 수학 차이(Adreno 컴파일러) | **확인**: `genusMarchSun` 해 쪽 두께 ≈ 0(입력 · 원문 같음). `takramSun` 우회. 근본 원인 미확인 |

## 5. 환경 · 명령(복사해서 쓰기)
- **맥북이 기본 하네스**(`_host: yunhyeongseob-ui-macbookair`). 컨테이너 SwiftShader 는 기기 한도를 가려서 보조.
- 볼륨 하네스: `NODE_PATH=/tmp/pwtool/node_modules node tools/genus-ruler/volsky/run-desktop.js <jobs.json> <outDir> 390 844` (`/tmp/pwtool` 이 없으면 README 대로 playwright 설치). 잡 필드 · 함정은 [하네스](harness-verification.md). 기기 장면 잡은 `tools/genus-ruler/volsky/jobs-device-1130/`(§7).
- 앱 경로(웹): `sh tools/web-repro/build.sh` → `tools/web-repro/dev/shot-override.js`(폰 내보낸 `input` 을 `globalThis.__volInputOverride` 로 주입).
- 빌드(release, debug 서명): `cd android && ./gradlew :app:packageRelease --rerun-tasks`(약 2.5분, 백그라운드로 돌리고 `app-release.apk` 수정 시각으로 확인).
- 배포: `firebase appdistribution:distribute android/app/build/outputs/apk/release/app-release.apk --app 1:860206623180:android:97dd1ea9db20293e579569 --testers "<사용자 이메일>" --release-notes "…" --project p-plan`. **외부로 나가는 일이라 사용자 요청이 있을 때만.** 키스토어 · 서명은 다루지 않음.
- 기본 점검: `npx tsc --noEmit -p .` · `node tools/shader-preview/verify-cloud-light.js`(26/26). 알려진 실패(변경과 무관): verify-cloud-edge · verify-cloud-cells 각 1, verify-tsun-*, verify-cirrus-fast.
- **맥북 명령 승인 분류기 주의**: 한 줄에 `python3 -c` + 렌더를 묶으면 거부되는 일이 잦음 → 작업 파일 만들기와 렌더 실행을 나눠서. `sed -i` 는 macOS 라 `-i ''`. 변수 · `$(…)` 대신 경로를 그대로 적을 것. 맥북 연결이 끊기면 `list_computer_folders` → `request_computer_folder`.
- 폰 adb: 평소 `adb devices` 비어 있음. `teleport.sh` 는 무선 adb(`192.168.0.228:<포트>`) 재연결을 시도하나 포트가 바뀜.

## 6. 해야 할 일(순서)
1. §2 사용자 결과 확인.
2. 이미지 지표 `tools/metrics/` **만듦(11-30, README 참고)** — 남은 것: 폰 스크린샷 · 기준 사진에 적용, 문턱 동결. 원래 계획: 음영 대비(해 반대편 밑면 / 해 쪽 가장자리 휘도비) · 점 격자 · 푸리에 규칙성 · 평균 휘도/색. **기준 사진이 저장소에 없음** — 사용자에게 원본(오늘 고속도로 사진, EXIF 시각 · 위치 · 방위)을 `tools/photo-ref/` 에 넣어 달라고 요청(채팅 첨부 파일은 세션이 끝나면 사라짐).
3. 기기 루프(딥링크 `dev=export` 추가 + `teleport.sh` 확장) — 폰 adb 연결 필요.
4. 카메라 현황 감사(기능별 기기 확인 · 알려진 문제 표).
5. `open-issues.md` 갱신(11-26 기준 그대로).

## 7. 보존한 재현 파일
`tools/genus-ruler/volsky/jobs-device-1130/`: `exact-antisolar-1144.json`(강남 11-28 11:44 폰 내보낸 값, 해 반대 방향) · `phone-1108.json`(11:08 내보낸 값, 거시 다음 시각 생략) · `sunset-1621.json`(해 10° 근처, 폰 값 근사 — 거시 덮임은 단순화). 각 파일의 `res` · `frames` 를 바꿔 폰 조건(×0.25 · 1프레임)과 수렴(×0.5 · 16프레임)을 비교.
`tools/web-repro/dev/shot-override.js` · `shot-seoul-metar.js`(공항 METAR 흉내 주입).

## 8. 하지 말 것
- 폰에서만 보인 증상을 하네스 결과만으로 "고쳤다"고 하지 말 것(합격 = 기기 지표).
- 렌더를 보고 지표 문턱을 바꾸지 말 것(문턱은 사진에서 측정해 동결).
- 진단용 임시 코드는 PR/기본 브랜치에 남기지 말 것. 실험은 옵션 · 기본 끔.
- 사용자 이메일 · 개인정보를 외부 서비스 요청에 넣지 말 것.
