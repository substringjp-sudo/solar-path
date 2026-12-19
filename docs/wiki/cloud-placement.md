# 구름 배치 — 종류 · 층 · 운량 · 흐름 · 세포

한 줄: 예보 층별 운량 → 종류(genus) 판정 → 층 높이 · 두께 → 흐름 모형이 그린 날씨 무늬 → 세포 · 가장자리로 쪼갬. 갱신: 2026-12-19

## 지금 상태
- **층**: 저 · 중 · 상 3층(+ 흐린 날 채우기 fill · 모루 cbanvil 채널). 층 높이는 예보 단면에서(§67, 박아 둔 1.5/4.5/10 km 폐기). 저층 덱 두께는 예보 clamp 300~3000 m. 층적운(cu↔sc 보간) 두께 상한 2026-12-03 낮춤: sc 쪽 200 + 400·c^0.75 m(50 % 440, 100 % 600; 예전 320 + 680·c^0.75). 실제 층적운 200~700 m, 예전 상한은 50 % 날에도 3 km 세포 혹 · 벽(.harness/thick_cmp.png).
- **종류 판정**: 예보 변수 → `renderGenusFor` 등(liveScene). 규칙은 자(RULER-genus2)를 못 넘은 상태로 일부만 고침(§159). 예: 상층 100 % 인데 맑게 그리던 것은 DNI 로 두께 보정(§158).
- **운량 → 면적**: 예보 운량이 화면 면적이 되도록 자(§54 · §127 운량-면적 자, `cover-area-avg` 판정).
- **흐름 모형(flow, 기본 켬)**: 기압장을 삼각함수로 합성해 한 장의 날씨 무늬(§130). 층별 바람 표류 · 시어 기울임(flowUv). 2회차: 수분장 간헐성 · 프랙탈 해안선(§131).
- **거시 운량 격자(macro)**: 고리 예보 → 연속 운량 격자(스펙트럼 다운스케일링, §156). 좌표 20 km 남쪽 버그 고침(§173). 매듭 고리 캐시는 예보 자료 배열을 키로(2026-12-19 — 예전 키에 위치가 없어 같은 날 저층 0 인 다른 곳 고리를 재사용).
- **세포 무늬(cells, 기본 켬, PR #162)**: 고적운 · 층적운을 세포로 끊음. 8×8 주기 Voronoi 타일을 셰이더에서 읽음. 파장 λ = 2.75 × 층 두께, 운량 0.7→0.95 에서 사라짐(흐린 날 손대지 않음). 2026-12-03: 저층은 시트성(sheetW, 비 · 층운성)만큼 연속으로 약해짐(`opts.cellScale = 1 − sheetW`) — 운량 70 % 비 오는 날 3 km 세포가 1 km 높이 벽 · 매달린 혹으로 보이던 것(12-03 10:20 수원 내보내기, 하네스 `.harness/cells2_compare.png`).
- **뼈대(skeleton)**: 종류별 발생 원리 → 밑면 · 꼭대기 · 열기둥 자리(§139). **연속 형태(morph)**, **파동 장(wave)**, **표면 혹(billow)**: 하네스 시제품, 기본 끔(billow 는 기기 설정 켬).
- **시간에 따른 변화**: 무늬 씨앗은 하루 하나(지방 태양시 자정, 정시마다 통째로 바뀌던 것 2026-11-13 막음) + 바람 이동(driftKm). 그 위에 ① 무늬 섞기(`setGenusLife`, 첫 층 수명 × 종류 배율마다 타일 읽는 자리를 새로 뽑아 하늘 전체가 함께 넘어감) ② **덩어리 생애**(2026-12-17, 기본 켬): 세포 파장 λ 격자점마다 난수 위상 · 속도(0.7~1.3배)로 sin 생애 곡선을 돌려 매크로 컷 전 무늬 값을 ±0.25 × 진폭만큼 올리고 내림 → 덩어리마다 다른 때 생기고 흩어짐. 시계 = 시각 / 덩어리 수명(`cellLifeSec`, 종류 배율 전 물리 수명), 진폭 `GENUS_CYCLE_AMP`(대류운 1 · sc/ac 0.7 · ci 0.5 · 판 구름 0.25). 13분 차이 두 장면이 거의 같던 것(나가사키) — 비교 `docs/evidence/2026-12-17-cloud-cycle.jpg`.
- **GPU 날씨 타일(기본, `gpuWeatherTile` auto)**: 2026-12-15 부터 자체 엔진은 CPU 흐름 타일 대신 `gpuWeatherTile.ts` 가 종류별 무늬를 GPU 에서 그림. 순위 변환을 2026-12-19 에 실측 누적분포로 바꿈 — raw 패스(64×64) → 누적분포 패스(128칸, 4채널 동시) → 본 패스가 표를 읽음. 예전 종별 추정 평균·표준편차 정규화는 덮인 넓이가 운량과 크게 어긋났음(권운 0.5 → 11 %, 0.7 → 44 %; 적운 0.1 → 22 %; 층운 0.1 → 1 %). 지금 8종 모두 ±2 % 이내. readPixels 없음, 구름 패스 샘플러 그대로. 비교 `docs/evidence/2026-12-19-gpu-tile-exact-cover.jpg`.
- **중층 습도 거르기**(2026-12-19, `midHumidityGate`, liveSceneHaze): 예보 중층 운량을 중층 띠(저층 꼭대기~중층 꼭대기) 최대 상대습도(0 °C 아래는 얼음 기준)의 Sundqvist 운량(RHc 0.8)으로 거름. 관측 동화 몫(칼만 이득 K)은 그대로 남김: 남는 비율 = K + (1−K)·Sundqvist. 서울 12-19 12:37: 30 % → 18 %.
  **거시 고리에도 같은 비(12-19 오후)**: 화면의 중층 넓이는 층 운량이 아니라 거시 운량장(주변 41곳 고리 → 문턱표)이 정함 — 천정 덮임 고리 30 % → 24 %, 18 % → 15 %, 5 % → 11 %(하네스). 거르기가 관측점 운량에만 걸려 정박 반경(σ 18 km) 밖은 걸러지지 않은 30 % 가 그려졌음(폰 14:19: 중 5 % 인데 고적운 가득). `midKeep`(거른 비)을 고리 중층 전체에 곱함(liveScene macroRingStage). docs/evidence/2026-12-19-mid-ring-gate.jpg
- **흐린 날**: 덱 구멍 · 빌보드 예산 문제를 풀고 fill 층으로 채움(OVERCAST_DESIGN). 판 구름(st · as · ns)은 판 확산.

## 코드
`liveScene.ts`(buildLiveScene: 예보 → 층), `cloudGenus.ts`(GENUS 표 · patchGenusShader), `cloudFlow.ts`/`cloudFlowShader.ts`(GENUS_FLOW 표 — flowErode · flowCarve · flowWisp …),
`cloudCells.ts`, `cloudFlowShader.ts` setGenusLife · setGenusCycle + `customCloudRaymarch1/2.ts` cycleField, `macroShader.ts` + `src/utils/macroField.ts`, `cloudSkeleton.ts`, `cloudMorph.ts`, `cloudWave.ts`, `cloudBillow.ts`.

## 남은 일
- 덩어리 생애: 폰 프레임 영향 확인(표본마다 격자 4점 해시 · sin). 먼 경로(customCloudRaymarch4 · volSurfaceCloud)는 생애를 안 씀 — 발자국이 λ 를 넘는 곳은 어차피 평균(0)으로 꺼짐.
- 해 뜰 무렵 사진은 고적운이 작은 세포 · 틈으로 나뉘는데 앱은 큰 덩어리로 붙음(§25.8 남은 차이).
- 종류 규칙은 자를 못 넘음 — 신뢰도 낮음(§159).
- 가장자리 거칠기가 옅은 막을 문턱 위로 올려 면적이 조금 늘어남(§26) — 운량-면적 자로 다시 맞출 것.

## 출처
`docs/SKY_REBUILD_PLAN.md §5 · §18 · §19 · §21 · §25 · §41 · §54 · §67 · §109 · §124 · §126 · §127 · §130 · §131 · §135 · §139 · §141 · §144 · §147 · §155 · §156 · §158 · §159 · §172 · §173`,
`docs/CLOUD_VARIETY_PLAN.md`, `docs/OVERCAST_DESIGN.md`, `docs/MORPH_PLAN.md`, `docs/WAVE_FIELD_DESIGN.md`, `docs/FLOW_CHEAP_MATH_SURVEY.md`, `docs/ATMOS_DYNAMICS_SURVEY.md`, `docs/SANDBOX_MODE_PLAN.md §24`.
(§130 이전 절 다수는 목차 요약 — 본문 미확인)
