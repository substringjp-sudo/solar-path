# 로드맵 — 3대 목표 · 현황 · 방향 · 검증 환경

한 줄: 구름 재현 · 빛 재현 · 카메라 고도화의 현재 위치와 다음 방향, 그리고 사용자가 직접 확인하는 일(MH)을 줄이는 검증 환경 계획. 작성 2026-11-30 · 갱신 2026-12-09.
읽는 법: 새 세션은 이 쪽 → [결정](decisions.md) → 해당 주제 쪽 순서로. 숫자 · 상태는 아래 "근거"를 따라 확인하고, 틀리면 이 쪽을 고칠 것.
주의: 구름 · 빛은 이번 주(11-26~30) 작업 기록에서 직접 썼고, **카메라는 커밋 제목과 위키로만 썼음(본문 대조 필요)**.

## 0. 지금 가장 큰 문제 한 줄
**맥북 하네스에서는 되는 구름 음영(해 반대편 밑면이 어둡고 해 쪽 가장자리만 밝음)이 폰에서는 안 나온다.** 입력 · 옵션 · 노출 · 앱 코드 경로는 같음을 확인했고, 남은 것은 폰 GPU · 드라이버 · 렌더 환경 차이다.
그래서 구름 · 빛 개선은 "하네스에서 좋아 보임"이 아니라 **"기기에서 같은 지표가 나옴"**이 합격 기준이어야 하고, 이를 사람 손 없이 재는 환경이 먼저다(§4).

## 1. 구름 재현
**현황**
- 배치: 종류 모형(genus) · 층별 운량 · 거시 격자(macro, 예보 고리 + 공항 METAR 다점 융합) · 세포(cells) · 흐름(flow, 바람 · 전단) · 수명(`lifeSec`, 종류별 배율). 종류 · 층 · 두께는 열역학 + 미세물리(τ)로 정함.
- 이번 주 고친 것: METAR 다점 융합(`fusedSkyFromReports`), 박무 시정 → 연무, 구름 속도 · 수명 칩, 측광 상한(맑은 날 구름 과다 · 어두움).
- 모양 규칙성(줄 맞춘 손가락 모양 틈) 보고: 원인 **미확인**. 같은 장면을 맥북 · 웹으로 돌렸을 때는 재현 안 됨 → 폰 쪽 가능성.
- 폰 점 격자(검은 · 밝은 점): 저해상도(×0.25) + 시간 누적이 덜 찬 화소. 맥북 1프레임 렌더와 같고 누적 16프레임이면 사라짐. 성능 문제.
**열린 문제**(→ [배치](cloud-placement.md) · [모양](cloud-shape.md) · [남은 일](open-issues.md))
- 해 뜰 무렵 고적운이 큰 덩어리로 붙음(사진은 작은 세포 · 틈). 가장자리 거칠기 · 운량-면적 재보정. 구름 크기 변화 속도(시간 진화). 층 종류 규칙 한계. 얇은 판(`st` τ215) 같은 이상 두께 값.
**방향**
1. 규칙성 · 점 격자를 **지표로 재는 판정**(이미지 푸리에 피크 · 고립 점 수)을 만들어 원인을 가를 것 — 사람이 "이상하다"로 보고하지 않아도 되게.
2. 운량 · 면적을 METAR · 위성과 자동 대조(`tools/weather-truth`, `photo-ref`).
3. 기기 해상도(자동 ×0.25) 하한 · 정착 시 해상도 올리기(멈추면 ×0.5~1 로 다듬기)를 성능 예산과 함께 검토.

## 2. 빛 재현
**현황**
- 직사광: 해 쪽 직선 추적(`genusMarchSun`) · 위치별 햇빛(accurateSun) · 먼 구름 가림(farSun). 하늘빛: 위쪽 기둥 두께의 두-흐름 확산(2π 단위 확정). 확산광: 판 확산 `deckWeight`. 대기: 15파장 표.
- 이번 주 원인 규명: ① 판 확산 가중치가 "매크로 타일 덮임(≈1)"으로 계산돼 모든 층이 판 취급 → `visCover`(보이는 덮임) + 바닥 0.4 + 하늘빛 바닥 2.0 — **하네스에서 효과 확인, 폰에서는 `판확산 0.40` 반영 확인**. ② 대기 표 계산 도중 양보(485d159)가 폰에서만 표를 망가뜨림 → 되돌림(25833b2), **폰 화면에서 음영 일부 회복 확인**. ③ 폰 GL 정보(Adreno 840)는 능력 부족 없음 → 모바일 컴파일러 수학 차이 가설로 NaN·Inf 비트 보호(4369d82), **폰 효과 미확인**.
**열린 문제**
- 해 반대편 어두움 대비가 사진만큼 안 남(폰). 두꺼운 저층 cu 역광이 거의 검음(하네스, 바닥값을 올려도 둔감). 빔 투과율 가파름. 해 쪽 하늘 비대칭. 노을색 곱하기 임시 항. 해 둘레 구름 τ 확인.
**방향**
1. 폰에서 구름 빛 계산의 **중간값(직사광 · 하늘빛 · 확산 · 투과율)을 색으로 찍는 진단 모드** → 맥북과 같은 장면에서 단계별 비교(§4 기기 루프 위에서).
2. 합격 기준을 **사진에서 측정**해 동결: 해 반대편 밑면 / 해 쪽 가장자리 휘도비, 밑면 색(회청), 윗면 흰색(오늘 고속도로 사진 같은 기준 사진 세트, EXIF 시각 · 방위 포함).
3. "두꺼운 구름 속 다중 산란"을 판 가중치 바닥이 아니라 구름 두께(τ)로 연속화(결정: 일반 물리 · 특수 스위치 금지).

## 3. 카메라 고도화 (확인 필요)
**현황(커밋 · 위키 기준)**: 샌드박스 촬영 패널 · 광학 장비 가방(렌즈) · 빠른 필름 선택 · 보케 가장자리 보호 · 아나모픽 플레어 · 실시간 장노출 시뮬레이션과 셔터 조절 · 촬영 프레임 · 타임랩스 유리 · 월식 카드 · 장면 저장 · 조이스틱 연속 이동 · 기압계 눈높이 · GPS 따라가기. 웹 하네스 판정(`tools/web-repro/verify-*.js` 9개: 카메라 프레임 · 시선 · 조이스틱 · 장면 시트 · 타임랩스 등).
**열린 문제**: 목록화 안 됨. 아래 방향의 첫 일이 그것.
**방향**
1. **현황 감사**: 기능별로 기기 확인 여부 · 알려진 문제를 표로(§3 이 비어 있는 것이 현재 가장 큰 구멍).
2. 노출 삼각형(ISO · 셔터 · 조리개) ↔ 볼륨 `exposureScale` 일관성 판정, 장노출 합성 정확성, 촬영 화면 볼륨 품질.
3. 실제 사진 ↔ 앱 촬영 결과 대조 장면 세트(같은 위치 · 시각 · 설정)로 회귀 방지.

## 4. 검증 환경 개선 — 사용자 손을 줄이는 계획
**원칙**: 사용자는 최종 감상만. 재현 · 비교 · 판정은 자동. 지표 문턱은 사진에서 측정해 **동결**하고 렌더를 보고 바꾸지 않는다(RULER 방식).
**4단계**
| 단계 | 무엇 | 상태 |
|---|---|---|
| A 식 · 셰이더 글자 | `tools/shader-preview/verify-*.js` 213개. 알려진 실패: verify-cloud-edge/cells 각 1, verify-tsun-*, verify-cirrus-fast | 있음 |
| B 맥북 실GPU 하네스 | `run-desktop.js` 잡(JSON). 장면당 ~2초 | 있음, **자동 지표 없음**(사람이 PNG 를 봄) |
| C 앱 경로(웹) | `tools/web-repro` + `__volInputOverride`(폰 입력 주입) | 있음(이번 주 추가) |
| D 기기 | `teleport.sh`(adb 로 위치 · 시각 · 시선 이동 + 스크린샷), 개발 패널 "장면 내보내기"(JSON · glInfo) | **부분**: 내보내기는 사람이 눌러야 함, 비교 · 지표 없음 |
**새로 만들 것(우선순서)**
1. `tools/metrics/`: 이미지 → 지표(음영 대비 · 구름 화소 비율 · 점 격자 · 푸리에 규칙성 · 평균 휘도/색). 하네스 PNG · 폰 스크린샷 · 사진에 같은 코드를 적용.
2. 기기 루프 `tools/device-loop.sh`: 딥링크로 장면 이동 → 안정 대기 → `screencap` + 앱이 `console.log` 로 내보낸 장면 JSON(`adb logcat`) 수집 → 같은 장면을 맥북 하네스에서 렌더 → 지표 비교표 자동 출력. 앱 쪽 추가: 딥링크 `dev=export` 처리(장면 JSON 을 logcat 으로, 화면 정착 신호 포함). 사용자 손 0회가 목표.
3. 기준 사진 세트 + 동결 문턱(`tools/genus-ruler/RULER-*`): 사진 · EXIF 시각 · 위치 · 방위 · 설정을 한 폴더에, 측정값을 JSON 으로 고정.
4. `tools/verify-all.sh`: A(알려진 실패 제외) + B 지표 + C 한 장 → 한 줄 요약. 새 작업의 시작 · 끝에 돌림.
**기기 연결 메모**: 지금은 `adb devices` 가 비어 있음. `teleport.sh` 는 무선 adb(`192.168.0.228:<포트>`)로 재연결을 시도하는데 포트가 바뀌므로, 루프 스크립트가 `adb mdns` 또는 사용자가 한 번 `adb pair/connect` 하도록 안내.

## 5. 작업 방식(컨텍스트가 커졌을 때)
- 주제 하나 = 브랜치 하나 = 위키 한 쪽 갱신. 시작은 이 쪽 + 해당 쪽만 읽음(원본 계획 문서는 필요한 절만).
- 실험은 옵션 · 기본 끔. 확정된 결론만 위키로. 진단용 임시 코드는 별도 브랜치.
- 사용자 확인이 필요한 일은 "무엇을 · 어떤 화면에서 · 합격 기준"을 한 번에 묶어 요청.
- 다른 작업자(Antigravity 쪽 커밋)와 같은 브랜치를 쓰므로, 시작 때 `git fetch` + 마지막 커밋 확인, `SkyScreen.tsx` 같은 편집 중 파일은 건드리기 전에 확인.

## 6. 리팩토링 이후 장기 개선 백로그 (2026-12-09 확정)
큰 성능 병목과 구조 정리를 마친 뒤, 실사용에서 체감된 14개 과제를 **영향도·리스크·모듈 의존성** 기준으로 4단계로 나눈다.

| 단계 | 초점 | 포함 과제 | 주요 대상 |
|---|---|---|---|
| **1단계** | UI·조작 체감 즉시 개선 | #9 하단 메뉴 터치 누락 · #6 시뮬레이션 줌 스크롤 · #7 최소 줌/우주 전환 안내 UI · #10 레이어 뷰 디자인 개선 · #3 유리 형태 블러 배경 | `components/` · `hooks/` (엔진 무변경) |
| **2단계** | 전환·렌더링 글리치 안정화 | #1 우주 전환 시점 버벅임 · #12 빠른 회전 시 외곽 잔상 · #4 밤에 과하게 어두운 지역 · #11 맑은 날 구름·그림자 도트 밀도 | `engine/` · `volumetricGovernor` |
| **3단계** | 도시 정합·강수 표현 확장 | #2 빈 낮은 건물 · #5 도로-가로등 위치 불일치 · #8 비·눈 구현 | `utils/buildings/` · `engine/scene/` |
| **4단계** | 광학·실카메라 파이프라인 고도화 | #13 시뮬레이션 가상 렌즈 효과 엄밀화 · #14 실제 카메라 결과 퀄리티 고도화 | `engine/` 광학 패스 · `modules/astro-camera` |

### 단계별 방향
- **1단계 (#9, #6, #7, #10, #3)**:
  - ~~#9~~ (완료 2026-12-09): `ModeStrip` 드래그 임계값(5→12px)·로컬 드래그 가드 분리·`hitSlop` 확장 및 `DockSheet` 세로 캡처 임계값 상향(10→14px)으로 하단 메뉴 탭 누락 해소.
  - ~~#6·#7~~ (완료 2026-12-09): 시뮬레이션 모드 하단 다이얼에 `줌`(0.5×~20×) 탭 노출 및 `SkyScene3D` `telephotoX` 연동, 최소 줌(0.5×) 도달 시 우주 전환 안내 배지 + 원탭/다이얼 초과 스와이프 우주 진입(`enterSpace`) 추가.
  - ~~#10·#3~~ (완료 2026-12-09): `GlassSurface` 네이티브 프로스트 블러(`expo-blur` + Android `dimezisBlurView`)·드래그/저사양 폴백 복원 및 `DockSheet` 적용, `LayerControlModal` 카테고리별 2열 글래스 타일 그리드 + `SpaceLayersPanel` 그룹별 글래스 카드로 개편.
- **2단계 (#1, #12, #4, #11)**:
  - ~~#1~~ (완료 2026-12-09): 우주 상승 전환(`P_FOV_END..P_HANDOFF`) 중 볼륨 상호작용 저비용 모드 활성화·해상도 `<= 0.30` 캡(`skyScene3DVolMotion.ts`), 전환 구간 중 셰이더 분할 프리컴파일·천체 라벨 갱신 억제(`skyScene3DGlLoop.tsx`), `EarthGlobeGL` 카메라 선동기화 시점을 `P_FADE_START - 0.04`로 지연 및 전환 완료 후 불필요한 `requestRender` 차단(`skyScene3DState.tsx`).
  - ~~#12~~ (완료 2026-12-09): `cloudTemporalPatch.ts`로 takram `CloudsResolveMaterial`에 `camMotion`(0..1) 런타임 유니폼 패치(셰이더 재컴파일 0)를 주입하고, `skyScene3DVolMotion.ts`에서 프레임당 `Δaz/Δel/Δfov` 각속도를 추적해 빠른 회전 시 외곽 disocclusion 패딩 확장·과대 모션 벡터 기각·분산 클리핑(`varianceGamma`) 강화 및 TAA 현재 프레임 가중치 즉시 상향 적용.
  - ~~#4~~ (완료 2026-12-10): `exposureMeter.ts`(CPU/GPU 동시)에 인간 시각 암순응 하한(`HDR_KEY_SCOTOPIC = 0.055`)을 도입하고, `volumetricSceneWeather.ts`의 자연 야간 대기광·별빛 기본 조도(`STAR_SKY_CD`, `STAR_TERRAIN_CD`) 및 암순응 하한(`ADAPT_NATURAL_CD = 0.00085`)을 물리 경로로 보정하며 `volumetricShaders.ts` 원거리 지형에 야간 대기광 공기원근을 추가해 비도심 암부 실루엣 확보(도심 밝기 불변).
  - ~~#11~~ (완료 2026-12-10): `volumetricGovernor.ts`에 `setMin`·`clearSkyMinScale`(맑은 날 하한 `0.25 → 0.35`)·`settlePromoteScale`(정착·GPU 여유 시 `0.5 → 0.75`, `0.35 → 0.5`)을 추가하고 `skyScene3DVolMotion.ts`·`skyScene3DGlVolStep.tsx`에 연동해 구름·그림자 및 지면 알갱이(`groundGrainCell`) 도트 밀도 개선.
- **3단계 (#2, #5, #8)**:
  - ~~#2~~ (완료 2026-12-10): `src/utils/buildings/buildingHeightInfer.ts` 순수 모듈을 신설해 높이·층수 태그 누락/5m 플랫 센티널 저층 건물의 면적·건물 유형·100m 격자 주변 밀도·주변 태그 건물 중앙값 기반 자연 높이 추론(4~32m 상한, 75m 랜드마크 계층 분리)을 `buildingTiles.ts`(캐시 `bldmesh_v2_`)와 `farBuildingsLoad.ts`에 연동.
  - ~~#5~~ (완료 2026-12-10): `src/utils/buildings/roadLampAlign.ts` 단일 소스(SSOT) 오프셋을 도입하고 `urban_bake.h`(WASM 재빌드 · 캐시 `urban_mask_v3_`)의 가로등 배치를 아스팔트 안쪽에서 인도(`w/2 + 0.65m`)로 정합·전구 돌출 위치(`+1.45m`)에 `lampPool` 투사, `BuildingField`·`BuildingFieldShaders`·`SkyScene3D`에 `uUrbanEyeOffset` 및 `aLampFrame`을 도입해 `urbanCenterRef` vs `bldCenterRef` 원점 불일치로 인한 도로-가로등 표류 해소.
  - ~~#8~~ (완료 2026-12-10): `src/engine/scene/PrecipitationField.ts` 독립 모듈(`InstancedBufferGeometry` 단일 드로우콜 · 카메라 중심 토로이달 순환)을 신설해 강수량·습구 기온·결빙고도·바람 연동 3D 비·진눈깨비·눈 파티클과 고도/운저 컷오프를 구현하고 `SkyScene3D` `LAYER_FRONT`·정지 시 볼륨 텍스처 재사용 경로 및 `liveScene.ts::hazeFromObs` 에어로졸 미수신 강수 연무 AOD 폴백을 연동.
- **4단계 (#13, #14)**:
  - ~~#13~~ (완료 2026-12-10): `src/utils/photo/algorithms/lensOpticsModel.ts` 단일 물리·광학 모델(SSOT: 초점거리·조리개·센서 크기)을 신설하고, `terrainMasks.ts`(박막 렌즈 CoC), `opticalFilters.ts`(조리개·초점거리 회절 선스타·고스트 스케일), `photoPipeline.ts` + `photoPipelineShaders.ts`(Brown-Conrady 방사 왜곡 · 자연 $\cos^4\theta$+기계적 비네팅 SkSL 패스), `exposureAdvice.ts` + `skyScreenViewScene.tsx`(조리개 포함 노출 삼각형 EV100 ↔ `exposureScale`)에 통합 및 `tools/audit/verify-lens-optics.mjs` 기준 장면 회귀 시험 고정.
  - ~~#14~~ (완료 2026-12-10): `src/utils/photo/algorithms/cameraQualityProfiles.ts` SSOT(장면별 5종 프로파일 `daylight_hdr`/`sunset_hdr`/`night_handheld`/`astro_tracked`/`astro_trails` · 로버스트 MFNR · 색상 보존형 Asinh+ACES HDR 톤매핑)를 신설하고, `AstroStackAccumulator.kt` + `AstroCameraModule.kt`(온라인 분산 기반 MFNR 아웃라이어/핫픽셀/위성 거부 · 에지-보존 암부 크로마 디노이즈 · 색보존 HDR 톤매핑), `photoBurstShaders.ts` + `photoPipeline.ts`(IMU+서브픽셀 정합 · Huber 고스트 억제/Mertens HDR 융합 SkSL), `astroCapturePipeline.ts` + `SunCameraShoot.tsx`(야간 핸드헬드 3~4프레임 MFNR 연사 · 천체 모드별 프로파일 자동 연동) 및 `tools/audit/verify-camera-quality.mjs` 회귀 시험 고정.

### 구조 유지 및 재발 방지 원칙
1. **단방향 레이어 고정**: `components/` → `hooks/` → `engine/` → `utils/` 유지. 새 기능(#8, #13 등)은 독립 모듈로 분리해 `SkyScene3D`·`SkyScreen` 본체를 다시 키우지 않는다.
2. **작업 끝마다 자동 검증**: `npx tsc --noEmit`, `npm run verify:structure`(`tools/audit/verify-structure.js` — 폴더·파일 구조, 파일/함수 크기·형태·위치 래칫, 순환 0·역방향 0), `npm run verify`(또는 해당 `verify-*.js`) 통과를 완료 조건으로 고정.
3. **성능 예산 준수**: GPU/JS 비용이 늘 수 있는 항목(#1, #3, #8, #11)은 실기기 `perfMark`/프레임 로그 비교 후 기본값 승격. 동기 `readPixels`·JS 동기 파일 쓰기·불필요한 셰이더 재컴파일 재도입 금지.
4. **물리·광학 일관성**: 야간 밝기(#4)·구름(#11)·렌즈(#13)에 임의 매직 넘버 보정 항을 덧대지 않고 단일 물리·광학 경로로 해결.
5. **1주제 = 1작은 작업 + 위키 동기화**: 한 번에 1~2개 과제만 진행하고, 완료 시 `open-issues.md`와 해당 주제 위키를 함께 갱신.

## 근거
`log.md`(2026-11-26~12-09), `open-issues.md`, `structure-audit.md`, 이번 세션 대화(맥북 하네스 · 폰 스크린샷 · 내보낸 장면 값 · GL 정보 · 14개 장기 백로그), `teleport.sh`, `tools/web-repro`, git log(카메라 관련 커밋 제목).
