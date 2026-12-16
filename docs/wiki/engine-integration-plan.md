# 엔진 통합 작업계획서

자체 구름 엔진(takram 제거 뒤)을 "네 엔진(대기 · 볼륨 구름 · 지형 장면 · 지형 베이커)을 React 가 이어 붙인 상태"에서 **하나의 엔진**으로 묶는 계획. 진행하며 체크박스를 고친다. 상태는 2026-12-16 기준(`71836159` 직후).

범례: `[x]` 됨 · `[~]` 일부 · `[ ]` 안 됨. 기본 규칙: 동작이 바뀌는 건 기본 꺼짐, 단계마다 커밋, 위키 log 한 줄.

## 진단(분석 요지)
- 진입점이 하나가 아니다: volumetric 24,121줄 · scene 18,926 · atmosphere 2,556 · terrain 933. 영역끼리 거의 참조 안 하고, 연결은 `src/components/SkyScene3D`(12,255줄)가 한다(DEM 전달 `skyScene3DGlVolStep.tsx:437`, 지형 거리, 그림자 굽기 `skyScene3DContext.tsx`, 흐림·적설·젖음 `skySurfaceUniforms.ts`).
- 공유 데이터가 takram 재질 uniform 묶음(`clouds.cloudsPass.currentMaterial.uniforms` 100여 개)이고 타입 검사가 없다. 회귀 5건이 이 구조에서 나왔다.
- 같은 물리를 두 벌로 계산한다: 구름 분포(GPU PDE vs CPU 격자), 대기(Bruneton LUT vs 지면 `atm_*`), 지표 날씨, 노출.

## 진행 순서 (2026-12-16 사용자 결정)
안정화(구조 정리)는 **맨 마지막**: 뒷작업(DEM · 조율 · 진입점 · 자원 예산)이 구조체 · 이름 경계를 다시 정하므로 먼저 하면 재작업. 순서:
1. **안전망 복구**(앞): 낡은 골든 원인 확인 후 재기록 · `npm run verify` 실패군 정리 — 설계와 무관한 측정 도구.
2. 자원 예산 확인(샘플러 14/16 · 15/16 이 설계를 제한).
3. 3단계(DEM 단일화 → 조율 로직 엔진 안으로 → 진입점 통합 → 지표 날씨) → 4단계 고유 기능 둘.
4. **마지막 안정화**: 타입 구조체 · takram 이름 제거 · 기대값 상수 · GLSL 패치 정리(아래 1단계의 해당 항목).
둘 중 어느 쪽이 나은지 비교할 수 없어 사용자 판단이 필요한 경우만 멈추고, 아니면 다음 단계로 진행한다.

## 1단계 — 안정화 (⚠ 구조 정리 항목은 위 순서상 맨 마지막, 안전망 항목은 먼저)
- [x] uniform 계약 검증기 `tools/audit/verify-cloud-state-contract.js` (99개 이름, 5/0)
- [~] 죽은 patch 함수 제거: 5개(−244줄) 제거. GLSL 문자열 패치 ~3,000줄(`cloudGenusShaders` 1,444 · `volumetricShaders` 1,104 · `cloudFlowShader` 517) 남음 — 구름 판정 3종(light/edge/cells)이 읽으므로 검증기부터 옮겨야 함 → **검증기 이동 완료(2026-12-16)**: 공용 `tools/shader-preview/src-read.js`(`engineVolSrc()` = `src/engine/volumetric/*.ts` 전체 이어 붙임)로 "볼륨 엔진 어딘가에 있다" 확인을 바꿔, 파일을 쪼개거나 옮겨도 판정이 안 깨짐(26/16/17 그대로). 특정 파일이어야 뜻이 있는 확인(cloudEdge.ts 앵커·레인 수, cloudCells↔cloudFlowShader 앵커 동일 글자)만 파일 지정 유지 — 그 패치들을 지울 때 함께 정리
- [~] 타입 있는 구조체 — **1차(2026-12-16)**: `NativeCloudState.uniforms` 를 `Record<string,…>` 에서 **키가 고정된 `CloudUniforms`**(기본값 팩토리 `makeCloudUniforms` 에서 유도, 값은 any)로 바꾸고, 소비자 13곳의 `as unknown as Record<…>` 캐스트를 `clouds.uniforms` 로 교체 → 오타·없는 uniform 이름이 이제 tsc 에서 막힘(교체 시 신규 오류 0 = 기존 접근이 모두 유효했음을 확인). 남은 것: 값 타입 구체화(텍스처·벡터·수) · `tsunBuildInputOf` 의 동적 키 접근 · `CloudParams`/`AtmosphereState`/`TerrainState` 로 묶기 · 구름 패스 셰이더가 구조체만 읽게. 원래 항목: 타입 있는 구조체(`CloudParams` · `AtmosphereState` · `TerrainState`)로 `NativeCloudState` uniform 묶음 대체, 구름 패스는 구조체만 읽기
- [~] takram 이름 제거 — **식별자·값 완료(2026-12-16)**: src·tools 56파일에서 `takram*`→`legacy*`(`legacySun`·`legacySunLite`·`LEGACY_SUN_LITE_*`·`setLegacySunLite`·엔진 값 `'legacy'` 등) 기계 치환, `@takram/…` 패키지 언급(교체 이력 주석)은 유지. 옛 저장값 `'takram'` 은 `resolveVolumetricCloudEngine` 에서 `legacy` 로 읽는 별칭. 남은 것: `cloudsPass`/`shadowPass` 이름(takram 라이브러리 용어 그대로), 하네스 문서(RULER*.md 는 기록이라 그대로). 알려진 선행 문제: `tools/shader-preview/verify-tsun-ref.js` 는 기준 트리 e0f93f2 경로가 없어 stash 전에도 실패(이번 변경과 무관). 원래 항목: `src/engine` 안 31개 파일 · 212곳, `cloudsPass`/`shadowPass` 이름
- [~] 구름 패스 기대값 — **생산 쪽 검증기 추가(2026-12-16, `tools/audit/verify-noise-stats.js`, verify 25번째 단계)**: 가장자리 잡음 평균 0.5000 · σ 0.1600 · 0..255 · 결정론 + **맥북에서 미리 계산해 박은 세포 타일(`cellTileData.ts`)이 지금 코드로 다시 계산한 값과 바이트 동일**(낡으면 폰이 옛 무늬를 조용히 씀) 6/0. 설계 판단: 슬랩·위에서 본 그림의 `SHAPE_MEAN`·`*_SIG_RATIO` 는 상수가 아니라 `fit-cover-area-avg.js`·`build-cloud-top-view.js` 가 **역산해 맞추는 보정값**(화소 크기·운량장에 묶임)이라 한 파일로 옮기면 두 도구의 되쓰기 경로만 위험 — 이동하지 않고 각 도구가 이미 단일 출처. 남은 것: 보정값이 낡았는지 보는 검사(`verify-cover-area-avg.js` 가 이미 담당). 원래 항목: 노이즈 정규화 등 "구름 패스 기대값" 상수 하나로 묶어 생산·소비 공유
- [~] 엔진 단위 검증: uniform 계약 ✓ · Bruneton 청크 `verify-bruneton-chunk.js`(21/0) ✓ · 골든 재생성 ✓(2026-12-16) · 노이즈 분포 테스트 ✓(위) · 시뮬 결정론 테스트 ✗
- [~] `compare:clouds`: takram 열 제거, "직전 대 이번"으로 변경 ✓(`70c5a989`) · 자체 엔진 단독 지표 ✗
- [x] 박명 과노출 원인: km/m 단위 버그(`bottomRadiusM/topRadiusM`)로 해결(`2c6da308`, 지평선 행·박명 밝기 기준선 복귀)
- [x] `npm run verify` 실패군 정리(2026-12-16: 24/24 통과 — structure 기준선 재기록 · shader-stagger 상한 조정 · sun-camera 시나리오 다이얼 대응 · 골든 6종 재기록(live-scene · composer · sky-screen · sky-scene3d · sky-gl · sun-camera · volumetric), 각 2회 재실행 안정). 골든은 12-09~11 기록 뒤 의도된 변경으로 낡은 것이라 새 기준선(회귀 감시는 지금부터)

## 2단계 — 빛 통일
- [~] 지형이 Bruneton LUT 사용: 구운 3D 표(거리 × 해와의 각 × 시선 고도, 샘플러 1개)로 지형 · 바다 · 먼 수평선 · 건물 공기원근 ✓(기본 꺼짐 '지면 LUT 공기원근'). 링(`TerrainRing`) · 건물 램프 연무 · 건물 다른 변형 ✗. 주변광(`uAmbTex`) 같은 복사조도에서 계산 ✗
- [x] 끝색 기준 통일(A안) 지면 전체: 지형 · 바다 · 먼 수평선 · 건물(본 프래그먼트)이 같은 `uLutSkyGain`(공유 GLSL 청크로 이동)을 읽음 — 개발 패널 '지형 끝색 LUT 하늘'(기본 꺼짐) 하나로 같이 켜짐. 바다는 `uHazeRadiance` 대신 LUT 하늘 끝색. 링 · 건물 램프/다른 변형 ✗
- [~] 4면 켜기/끄기 비교(`compare:terrain-aerial`, 끔 · LUT만 · A안, 해 45/3/0/−2°, 합성 능선 · 상자 건물 · 평평한 바다): 이미지 `tools/audit/out-terrain-lut-ab/s??_*.png` + index.html. **결과**: 지형 · 바다는 세 모드가 거의 같음(끝색 A안은 이 면들엔 사실상 영향 없음). **먼 수평선 · 건물**은 해가 낮을수록(3°·0°·−2°) LUT 공기원근을 켜면 어두워지고 하늘과의 이음이 나빠짐(먼 수평선 면/하늘 0.943→0.910, 0.740→0.628, 0.739→0.591) — 원인은 끝색(A안)이 아니라 **LUT 산란 비율(frac)이 옛 1−T 보다 작아 먼 능선이 덜 뿌옇게** 나오는 것. A안 끝색은 0°·−2° 에서 조금 되돌리고 3° 에서는 조금 더 나쁘게 함. 그래서 승격 보류.
- [x] frac 기준 점검(`frac.json`: 구운 표 frac · T 대 옛 1−T, 해 3/45° · mu 0.003/0.03/0.09 · 해 쪽/반대): **frac 기준(muRef · 거리 간격)은 문제 아님** — 원인은 LUT 가 엔진 고정 에어로졸이라 날씨 β 를 몰라 옛 식보다 맑은 것(50 km 투과율 B 0.19 대 0.15). 날씨 연무 하한 `terrainAerialFetchW`(Tx = 옛 T ÷ LUT T 를 T · frac 에 얹음, 4면 공통) 추가 → 먼 수평선 0°·−2° 이음이 끔 이상으로 회복(0.740→0.759, 0.739→0.760), 3° A안은 0.906 대 끔 0.943 으로 아직 약간 낮음(끝색 환산 3° 보정 점검 남음)
- [x] 3° 끝색 환산 점검(`gainChk`, 해 −3°~45° · 고도 행 · 방위 열): **환산 배율 오류 아님.** ①전하늘 평균 `skyGain` 은 지평선 띠(0.5~8°) 값보다 해 3° 에서 ~15% 큼(10.2 대 8.4~9.2; 해 0° 는 7.2 대 4.7~7.0) — 천정 쪽 배율이 크기 때문. ②배율은 **방위에 크게 의존**: 해 3° 에서 해 쪽 14~19 · 옆 7~9 · 반대 7, 해 0° 에서 해 쪽 3~4 · 반대 9~10 → atm 하늘(앞 모델)과 LUT 하늘(Bruneton, Mie g=0.8)의 **해 방향 앞산란 모양이 다름**(위상함수 차이). 그래서 어느 한 배율로도 두 하늘을 다 못 맞춤. ③해 3° 해 쪽에서 A안이 끔보다 낮게(0.906 대 0.943) 나오는 것은 끔의 atm 끝색이 해 쪽에서 LUT×배율보다 밝은 탓(14.5 대 10.2)이고, A안은 하네스 배경(LUT×같은 배율)에 맞춰 두었으므로 이음 기준으로는 정상(남는 차이는 먼 능선 frac<1 로 땅 몫이 보이는 것). 코드 변경 없음(진단 `gainByElev` · `gainGrid` 만 추가). 근본 해결은 두 하늘 모델의 위상함수 통일 → '빛 통일' 항목
- [x] 위상함수 실험(진단 코드는 실험 뒤 되돌림): 지면 atm 의 에어로졸 위상을 Henyey-Greenstein 에서 LUT 와 같은 Cornette-Shanks 로 바꿔 환산 배율의 방위 의존을 재 봄 → **줄지 않음**(해 3° 행5 해 쪽 14.5→16.2, 반대 7.2 그대로, 최대/최소 2.03→2.27; 해 10° 3.56→3.95). **위상함수가 원인이 아님.** 진짜 원인은 **에어로졸 양**: LUT 의 Mie 는 고정(소광 0.00444/km · 척도고도 1.2 km → 연직 AOD ≈ 0.005, 앱 날씨와 무관)인데 atm 은 날씨 β(맑은 날 0.08, 연직 AOD 전체)를 쓴다 — 연직 에어로졸이 ~15배, 지면 소광은 2배(0.0095 대 0.00444/km, 50 km 에서 τ 0.48 대 0.22). 해 반대쪽(레일리 지배)은 배율 ~7 로 일정하고 해 쪽(Mie 앞산란 지배)에서만 커지는 모양이 정확히 이 설명. 따라서 '하늘 모델 통일'의 실체 = LUT 에어로졸을 날씨(β · 시정)와 같은 양으로 만드는 일(LUT 재생성 또는 구름 패스 연무 덧씌움과의 합산). 아래 새 항목으로
- [x] **LUT 에어로졸 = 날씨 β → 엔진 연무 덧씌움**(기본 꺼짐, 패널 '지면 연무 엔진 기준' `terrainLutHazeEngine`, '지면 LUT 공기원근'이 켜져 있을 때): 엔진은 하늘 · 구름을 'LUT(AOD≈0.005) + 모형 기준 `HAZE_BACKGROUND_AOD`=0.12 를 넘는 초과분(`hazeP`)' 으로 그리므로(기준 연무는 사진 노출 · 색 보정에 묻힘) 지면도 같은 규약을 쓰되, 지면 공기원근은 눈에 보이는 거리 연무라 **기준 연무를 소광으로 더해** 줌: `uLutFogExtKm = surfaceFogExtinctionKm(초과분 ÷ 1.5 km) + 0.12 ÷ 1.5 km`, 방식은 `terrainAerialFetchW` 의 `uLutHazeSrc`=1(T' = T·exp(−k·d), frac' = frac·Tx + 1 − Tx). 하네스 5모드(끔 · LUT만 · A안 · A안+엔진연무 0 · A안+엔진연무 0.07/km): 맑은 순수 LUT(연무 0)는 먼 능선이 또렷해 이음이 나쁨(먼 수평선 면/하늘 0.88·0.68·0.64) — **0.07/km(≈ 기준 연무)에서 능선이 하늘에 녹아 이음 최고**(3° 0.98 · 0° 0.952 · −2° 0.964, 건물도 0.859·0.747·0.775 로 최고). 날씨 β 하한 방식은 그대로 선택지로 남김. 남음: 엔진 연무 기준 + A안을 합친 조합 폰 실기 · 승격 판단은 사용자 검증 뒤
- [~] **노출 · 톤 경로 단일화**(끝색 단일화 완료 · 해 고도별 환산 배율 `skyGain` 은 날씨 변화마다 재보정 · 아래 남은 것)(하늘·구름 = 컴포저 톤맵, 지면 = `atm_display_ground`): 측광 단계 하나에서 노출을 정하고 모든 패스가 같은 값. 막힌 점: 두 하늘 모델 휘도비가 해 고도별로 0.026~0.154로 달라 스칼라로 안 맞음 → LUT 를 기준으로 삼는 A안을 전 지면으로 확장 + 해 고도·날씨별 환산 지속
- [x] 표시 경로 통일 **설계** 완료 → [display-path-design.md](display-path-design.md) (두 길 비교 · 단계 D0 측정 → D1 공유 노출 uniform → D2 공유 톤 청크 → D3 환산 유도 → D4 해 각도별 채도). **D0 측정 완료**(해 ≥6° 에서 `skyGain` ≈ 노출 비 ±5%, 20°·3° 는 지면 눈 순응 차이, 0° 아래는 박명 모형 차이 — §6). D1 구현(기본 꺼짐 '지면 노출 하늘과 공유') — 단독은 이중 계산(§7)이라 **D3 스칼라형과 묶음**(§8, `DISP_SHARED_GAIN = 노출비 × SKY_GAIN_REF_45 / skyGain`, 해 −1° 아래는 옛 식): 3°/0° 지면 −7%/−5%, 앱 확인 필요. D2 첫 단계 완료(`atm_toneSat` 공유, 화면 동일 검증 §9) · D2-b 완료(§10): 컴포저 ACES(Hill+행렬) ≠ 지면 Narkowicz → `DISP_TONE_COMPOSER` 로 같은 곡선(같은 칩 안, 기본 꺼짐), 해 0~−2° 이음비 개선 · 노을 파랑 회복 · 대비 단계는 사용자 판단 대기. 판정 5종 영향 정리 §11(하네스가 컨테이너 전용이라 실행은 보류) — D1 켜면 눈 순응 상쇄 코드(연무·바다 되비침 6곳)가 어긋나던 구멍은 `atm_groundEyeAdaptEff` 로 **수정 완료**(§12, 먼 수평선 0°/3° 면/하늘 0.995/1.046). D4 미착수.
- [~] 새 척도 1단계 ✓(§14: 먼 수평선 색조 · 파랑 · 밝기 12항목, 기본 '끔' 8/12 → 컴포저 톤 켠 모드 **11/12**, −2° 만 실패 — §15: 3° 실패는 하네스 하늘이 옛 곡선이었던 척도 오류였고 띠 대신 가장자리 바로 옆으로 판정) · 바다 · 해와의 각별 채도 · 블룸 포화는 미착수
- [ ] 하네스 지표 교체(ridge/sky 휘도비는 좋음 척도로 부적합), 하네스 지면 조명을 앱 `groundLighting` 으로
- [~] 구름 그림자 → GPU 밀도장 기반: `gpuGroundShadow`(매크로 운량장 · CPU 지도와 같은 식 · 기본 꺼짐 '땅 구름그림자 GPU', `c5da0db1`) ✓ · 값 일치 측정 ✗ · 프레임마다 갱신(지금은 구름 재빌드 주기) ✗ · 매크로 없을 때 CPU 지도 폴백 ✗

## 3단계 — 지형 · 기후 결합
- [~] 높이 자료(DEM) 단일화 — **1차 완료(2026-12-16)**: 구름 쪽(기상 PDE · 성장 · 원거리 일사)은 이미 `volumetricScene.setTerrainDem` 하나였고, 지형 · 건물 · 해수면의 `setPatch` 세 줄 되풀이(연결 코드 3곳)를 `engine/terrain/demService.ts`(`createDemService().publish`)로 합침. 남은 것: 건물 전용 `setPatch` 호출 6곳 · `CloudSlab.setDemPatches` · 구름 쪽 `demFarPatch` 를 서비스로 흡수, 베이커가 서비스에서 직접 읽기. 원래 항목: 엔진의 지형 서비스 하나(베이커 · 클립맵 · 기상 PDE · 성장 · 원거리 일사 공유)
- [~] 조율 로직을 엔진 안으로 — 1건 완료(2026-12-16): DEM→기상PDE·성장·원거리일사 연결(키 비교·옵션 조립)을 `vol.setTerrainDemPatch(patch, serial)` 로 이동(`volumetricDemLink.ts`), 옛 `setTerrainDem` 제거. 2건째: 지형 거리 패스 재그리기 키(해 방향 · 달 · 눈 · 건물/도시/DEM serial)를 `engine/terrain/terrainPassKey.ts` 로 이동. 3건째: 지표 상태(적설 · 젖음 · 계절 위상 · 생물군계) 계산과 uniform 쓰기를 `engine/terrain/surfaceClimate.ts`(`computeSurfaceClimate`/`applySurfaceClimate`)로 이동 — 다음 '지표 날씨' 단계에서 성장 시뮬 강수·기온을 받을 자리가 한 곳. 4건째: 프레임 굽기(`bakeAll` + 건물 `setSurfaceWeather` 짝)를 `engine/terrain/bakeFrame.ts` 로. 남은 것: 노출(밝기 미터 · 톤 — 4단계 '노출·톤 단일화'와 같은 일이라 안정화 전에 묶어서). 원래 항목: DEM 전달 · 지형 거리 · 그림자 · 지표 날씨 · 노출을 `stepUnifiedFrame` 단계로
- [~] 엔진 진입점 통합 — **1차(2026-12-16)**: `src/engine/index.ts` 공개 입구 신설(지형 서비스 · 볼륨 · 장면 필드 · 합성기 · 설정 타입, 이름 충돌 0). components · store 의 71곳(22파일) import 를 `engine` 한 곳으로 바꿈 — 의미 변화 없음, verify 24/24. 남은 것: `components` 의 깊은 import(SkyScene3DHelpers 12 · 노출 · 구름 속(genus) · 파동 등 ~10곳), `utils/*` 에서 engine 으로 들어가는 import(utils↔engine 쌍방향: 순환 위험이라 배럴 대신 타입·상태만 분리 필요), 4개 진입점(volumetric/scene/atmosphere/terrain)을 `createEngine()` 하나로 묶는 2차. 원래 항목: 엔진 진입점 통합(지금 4개 + React 이음)
- [x] 지표 날씨 **점검(2026-12-16)**: 적설선 · 젖음은 이미 기온(`t2mC` + 기온감률 0.0065K/m + 위도·계절 기후값 혼합) · 강수 · 지면 적설 깊이 · METAR 로 물리 계산 중(`computeSeasonalSnowState`/`computeSurfaceRainWetness`, 지금은 `engine/terrain/surfaceClimate.ts` 한 곳). 성장 시뮬(`gpuCloudGrowthSim`)은 qv·qc·w·m 만 갖고 강수·기온 장이 없으며 `readPixels 0회` 원칙이라 되읽을 수도 없음. 따라서 '성장 시뮬 기반'은 **공간 변화(구름 아래만 젖음·비그림자)** 기능이고, 강수 장(GPU 상주 텍스처)이 필요 → 4단계 고유 기능과 묶어서(미착수). 원래 항목: 지표 날씨(젖음 · 적설선)를 성장 시뮬레이션 강수·기온 기반으로
- [x] 자원 예산 **확인**(2026-12-16, 읽기만): 구름 패스는 소스에 샘플러 이름 18개(`tCity tCurrent tCurrentDepth tFarSun tGrowth tHistory tHistoryDepth tIrradiance tMacro tMacroLut tNoiseTile tTerrainDist tTransmittance tWeather tScattering tShape tSingleMieScattering tWave`) 중 한 변형이 실제로 14 개를 링크(volsky 실측 14/16), 지형 필드는 11개 이름(`uAmbTex uBakedShadeTex uBldHeightTex uBldShadeTex uCityPatchTex uLandcoverTex uPaveTex uSunShadowTex uSurfaceWeatherTex uTerrainAttrTex uUrbanTex`) + 공기원근 표 등으로 15/16. 폰 한도 16. **판단**: 3단계 DEM 단일화는 구름 쪽에 `tDem` 한 개(14→15)만 더하므로 아틀라스 없이 진행 가능. 4단계(지형 알베도 → 구름 아랫면)는 16/16 에 닿으므로 **그 전에** 같은 해상도 2D 장(`tCity` · `tWave` · `tGrowth` 등) 아틀라스가 먼저 필요 — 실기기 `perfMark` 비교 뒤에만 기본값 승격(아래 원칙 그대로).
- [ ] (옛 항목, 위 확인으로 대체) 자원 예산: 구름 패스 샘플러 14/16 · 지형 15/16 — 같은 해상도 2D 장(성장 · 도시 · 파동) 아틀라스. 실기기 `perfMark` 비교 후에만 기본값 승격

## 4단계 — 고유 기능
- [~] 햇빛 받는 사면 → 성장 시뮬 상승 항(오후 산 적운) — **구현(2026-12-16, 실험·기본 끔)**: `gpuCloudGrowthSim` 셰이더에 `wSun`(DEM 사면 법선·해 방향 내적의 평지 대비 초과분 × 대류 가중 × 해 고도 문턱)을 `wOro` 옆에 더함. 샘플러 0개(DEM 은 이미 연결). `vol.setSolarSlope(강도, 해고도, 해방위)`, 칩 '햇빛 사면 상승(산 적운)'(skySettings.solarSlopeLift, 강도 0.6). **한계: 이웃 지형이 드리우는 그림자(TerrainBaker 음영)는 아직 안 씀 — 사면 방향만**. 화면 효과는 하네스에 DEM 이 없어 비교 이미지 못 만듦(셰이더 컴파일·verify 24/24 만 확인) → 폰에서 산 지형 + 오후 + 칩 켜고 확인 필요.
- [~] 지형 알베도 → 구름 아랫면 반사광 — **스칼라판 구현(2026-12-16, 실험·기본 끔)**: `meanGroundAlbedo`(생물군계 기본 · 적설→0.8 · 젖음 ×0.75)/0.14(셰이더 암묵 알베도) → `vol.setGroundBounceScale`, 칩 '구름 밑면 지표 반사'(skySettings.groundBounceAlbedo). 샘플러 0개라 16/16 문제 없음. 하네스 비교 `jobs-groundbounce.json`(배율 1 / 2.5 / 5.7=눈): 5.7 에서 구름 밑면이 눈에 띄게 밝고 푸르스름하게 풀림. **남은 것: 공간 변화(구름 아래 지표가 시야 방향마다 다름) = 2D 알베도 장은 `tCity` 를 RGBA 로 넓혀 GBA 채널에 싣는 방식(샘플러 0개 추가)이 아틀라스보다 값쌈**. 폰에서 눈 덮인 날 확인 필요.

## 별도 보류(예전 과제)
- [ ] 날씨 · 파동장 굽기 결과 디스크 캐시 + 장면 생성과 겹치기
- [ ] 3D 노이즈 · 대기 LUT 디스크 캐시

## 검증 규칙
- 매 단계: `npx tsc --noEmit -p .` · 구름 판정 3종 · `verify-cloud-state-contract` · `verify-bruneton-chunk` · 해당 하네스.
- 최종 검증(전체 `npm run verify` · 비교 하네스 · 폰 실기)은 사용자가 모든 작업 뒤에 한다. push · 빌드 · 배포 · 골든 재기준은 요청 때만.
