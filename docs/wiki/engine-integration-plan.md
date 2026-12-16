# 엔진 통합 작업계획서

자체 구름 엔진(takram 제거 뒤)을 "네 엔진(대기 · 볼륨 구름 · 지형 장면 · 지형 베이커)을 React 가 이어 붙인 상태"에서 **하나의 엔진**으로 묶는 계획. 진행하며 체크박스를 고친다. 상태는 2026-12-16 기준(`71836159` 직후).

범례: `[x]` 됨 · `[~]` 일부 · `[ ]` 안 됨. 기본 규칙: 동작이 바뀌는 건 기본 꺼짐, 단계마다 커밋, 위키 log 한 줄.

## 진단(분석 요지)
- 진입점이 하나가 아니다: volumetric 24,121줄 · scene 18,926 · atmosphere 2,556 · terrain 933. 영역끼리 거의 참조 안 하고, 연결은 `src/components/SkyScene3D`(12,255줄)가 한다(DEM 전달 `skyScene3DGlVolStep.tsx:437`, 지형 거리, 그림자 굽기 `skyScene3DContext.tsx`, 흐림·적설·젖음 `skySurfaceUniforms.ts`).
- 공유 데이터가 takram 재질 uniform 묶음(`clouds.cloudsPass.currentMaterial.uniforms` 100여 개)이고 타입 검사가 없다. 회귀 5건이 이 구조에서 나왔다.
- 같은 물리를 두 벌로 계산한다: 구름 분포(GPU PDE vs CPU 격자), 대기(Bruneton LUT vs 지면 `atm_*`), 지표 날씨, 노출.

## 1단계 — 안정화
- [x] uniform 계약 검증기 `tools/audit/verify-cloud-state-contract.js` (99개 이름, 5/0)
- [~] 죽은 patch 함수 제거: 5개(−244줄) 제거. GLSL 문자열 패치 ~3,000줄(`cloudGenusShaders` 1,444 · `volumetricShaders` 1,104 · `cloudFlowShader` 517) 남음 — 구름 판정 3종(light/edge/cells)이 읽으므로 검증기부터 옮겨야 함
- [ ] 타입 있는 구조체(`CloudParams` · `AtmosphereState` · `TerrainState`)로 `NativeCloudState` uniform 묶음 대체, 구름 패스는 구조체만 읽기
- [ ] takram 이름 제거: `src/engine` 안 31개 파일 · 212곳, `cloudsPass`/`shadowPass` 이름
- [ ] 노이즈 정규화 등 "구름 패스 기대값" 상수 하나로 묶어 생산·소비 공유
- [~] 엔진 단위 검증: uniform 계약 ✓ · Bruneton 청크 `verify-bruneton-chunk.js`(21/0) ✓ · 노이즈 분포 테스트 ✗ · 시뮬 결정론 테스트 ✗ · 자체 엔진 골든 재생성 ✗(골든 stale, 검토 후에만)
- [~] `compare:clouds`: takram 열 제거, "직전 대 이번"으로 변경 ✓(`70c5a989`) · 자체 엔진 단독 지표 ✗
- [x] 박명 과노출 원인: km/m 단위 버그(`bottomRadiusM/topRadiusM`)로 해결(`2c6da308`, 지평선 행·박명 밝기 기준선 복귀)
- [ ] `npm run verify` 실패군 정리(구조 검증기 106건, shader-stagger 2, sun-camera, gpu-meter)

## 2단계 — 빛 통일
- [~] 지형이 Bruneton LUT 사용: 구운 3D 표(거리 × 해와의 각 × 시선 고도, 샘플러 1개)로 지형 · 바다 · 먼 수평선 · 건물 공기원근 ✓(기본 꺼짐 '지면 LUT 공기원근'). 링(`TerrainRing`) · 건물 램프 연무 · 건물 다른 변형 ✗. 주변광(`uAmbTex`) 같은 복사조도에서 계산 ✗
- [x] 끝색 기준 통일(A안) 지면 전체: 지형 · 바다 · 먼 수평선 · 건물(본 프래그먼트)이 같은 `uLutSkyGain`(공유 GLSL 청크로 이동)을 읽음 — 개발 패널 '지형 끝색 LUT 하늘'(기본 꺼짐) 하나로 같이 켜짐. 바다는 `uHazeRadiance` 대신 LUT 하늘 끝색. 링 · 건물 램프/다른 변형 ✗
- [~] 4면 켜기/끄기 비교(`compare:terrain-aerial`, 끔 · LUT만 · A안, 해 45/3/0/−2°, 합성 능선 · 상자 건물 · 평평한 바다): 이미지 `tools/audit/out-terrain-lut-ab/s??_*.png` + index.html. **결과**: 지형 · 바다는 세 모드가 거의 같음(끝색 A안은 이 면들엔 사실상 영향 없음). **먼 수평선 · 건물**은 해가 낮을수록(3°·0°·−2°) LUT 공기원근을 켜면 어두워지고 하늘과의 이음이 나빠짐(먼 수평선 면/하늘 0.943→0.910, 0.740→0.628, 0.739→0.591) — 원인은 끝색(A안)이 아니라 **LUT 산란 비율(frac)이 옛 1−T 보다 작아 먼 능선이 덜 뿌옇게** 나오는 것. A안 끝색은 0°·−2° 에서 조금 되돌리고 3° 에서는 조금 더 나쁘게 함. 그래서 승격 보류.
- [x] frac 기준 점검(`frac.json`: 구운 표 frac · T 대 옛 1−T, 해 3/45° · mu 0.003/0.03/0.09 · 해 쪽/반대): **frac 기준(muRef · 거리 간격)은 문제 아님** — 원인은 LUT 가 엔진 고정 에어로졸이라 날씨 β 를 몰라 옛 식보다 맑은 것(50 km 투과율 B 0.19 대 0.15). 날씨 연무 하한 `terrainAerialFetchW`(Tx = 옛 T ÷ LUT T 를 T · frac 에 얹음, 4면 공통) 추가 → 먼 수평선 0°·−2° 이음이 끔 이상으로 회복(0.740→0.759, 0.739→0.760), 3° A안은 0.906 대 끔 0.943 으로 아직 약간 낮음(끝색 환산 3° 보정 점검 남음)
- [~] **노출 · 톤 경로 단일화**(끝색 단일화 완료 · 해 고도별 환산 배율 `skyGain` 은 날씨 변화마다 재보정 · 아래 남은 것)(하늘·구름 = 컴포저 톤맵, 지면 = `atm_display_ground`): 측광 단계 하나에서 노출을 정하고 모든 패스가 같은 값. 막힌 점: 두 하늘 모델 휘도비가 해 고도별로 0.026~0.154로 달라 스칼라로 안 맞음 → LUT 를 기준으로 삼는 A안을 전 지면으로 확장 + 해 고도·날씨별 환산 지속
- [ ] 하네스 지표 교체(ridge/sky 휘도비는 좋음 척도로 부적합), 하네스 지면 조명을 앱 `groundLighting` 으로
- [~] 구름 그림자 → GPU 밀도장 기반: `gpuGroundShadow`(매크로 운량장 · CPU 지도와 같은 식 · 기본 꺼짐 '땅 구름그림자 GPU', `c5da0db1`) ✓ · 값 일치 측정 ✗ · 프레임마다 갱신(지금은 구름 재빌드 주기) ✗ · 매크로 없을 때 CPU 지도 폴백 ✗

## 3단계 — 지형 · 기후 결합
- [ ] 높이 자료(DEM) 단일화: 엔진의 지형 서비스 하나(베이커 · 클립맵 · 기상 PDE · 성장 · 원거리 일사 공유)
- [ ] 조율 로직을 엔진 안으로: DEM 전달 · 지형 거리 · 그림자 · 지표 날씨 · 노출을 `stepUnifiedFrame` 단계로
- [ ] 엔진 진입점 통합(지금 4개 + React 이음)
- [ ] 지표 날씨(젖음 · 적설선)를 성장 시뮬레이션 강수·기온 기반으로
- [ ] 자원 예산: 구름 패스 샘플러 14/16 · 지형 15/16 — 같은 해상도 2D 장(성장 · 도시 · 파동) 아틀라스. 실기기 `perfMark` 비교 후에만 기본값 승격

## 4단계 — 고유 기능
- [ ] 햇빛 받는 사면(`TerrainBaker` 음영) → 성장 시뮬레이션 상승·불안정 항(오후 산 적운)
- [ ] 지형 알베도(토지피복 · 적설) → 구름 아랫면 반사광(`groundBounceScale` 상수 대체)

## 별도 보류(예전 과제)
- [ ] 날씨 · 파동장 굽기 결과 디스크 캐시 + 장면 생성과 겹치기
- [ ] 3D 노이즈 · 대기 LUT 디스크 캐시

## 검증 규칙
- 매 단계: `npx tsc --noEmit -p .` · 구름 판정 3종 · `verify-cloud-state-contract` · `verify-bruneton-chunk` · 해당 하네스.
- 최종 검증(전체 `npm run verify` · 비교 하네스 · 폰 실기)은 사용자가 모든 작업 뒤에 한다. push · 빌드 · 배포 · 골든 재기준은 요청 때만.
