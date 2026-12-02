# 지구본(우주 시점)

한 줄: 샌드박스 "지구본" 화면(`src/components/IsolineMap/EarthGlobeGL.tsx`)의 지표 · 해안 · 대기 · 구름. 목표는 ISS 사진 같은 느낌(완전 일치 아님).

## 지금 상태 (2026-12-02, 브랜치 `claude/globe-real`)
- **땅 색**: NASA Blue Marble Next Generation 2004(퍼블릭 도메인, 위키미디어 공용 `World.topo.2004-06/12.png` 5400×2700)를 2048×1024 JPEG 로 줄여 씀 — `assets/earth/bluemarble_2048_{06,12}.jpg`(각 ~350 KB). 4~9 월 = 6 월 판, 나머지 = 12 월 판. `expo-three loadTextureAsync` 로 네이티브 디코딩, `flipY=false`(첫 행 = 북). 위도 규칙 색은 자료가 없을 때 · 해안 물 색 화소의 대체.
- **해안선**: 같은 위성 영상의 물 색(빨강 ≤ 4 · 초록 ≤ 12 · 합 ≤ 40)에서 뽑은 SDF 4096×2048 — `assets/earth/land_sdf_4096.png`(929 KB, 128 = 해안, 1 화소 = 4 단계). 만드는 법 `node tools/globe-preview/build-land-sdf.js <World.topo PNG> <out> 4096`. 내장 1440×720(Natural Earth 110m)은 첫 그림 · 지형 메시용으로 남김.
- **해저 깊이**: AWS 공개 고도 타일(terrarium z3, 64 장, 앱 DEM 과 같은 출처)을 정거원통 2048×1024 로 다시 투영 — `assets/earth/bathy_2048.png`(603 KB, d = 8000 m · v²). 만드는 법 `node tools/globe-preview/build-bathy.js <타일 캐시 폴더> <out>`. 내장 DEM 256 px 의 네모 얕은 바다 조각이 사라지고 대륙붕(플로리다 서쪽 · 북해 · 황해)이 실제 모양. 해안 SDF 로 얕은 바다를 칠하던 규칙은 해안선 앞 약 2 화소만 남김.
- **구름 분포**: 월별 운량 기후값 — NASA GIBS(MODIS Terra 일일 운량, 낮) 2024 년 달마다 3 일(5 · 15 · 25 일) 평균, 4×3 칸 회색 지도 `assets/earth/cloud_clim_2024.png`(608 KB). 만드는 법 `node tools/globe-preview/build-cloud-clim.js <캐시> <out> 2024`(36 장 · 약 3.8 MB 받음). 전 지구 평균 0.64~0.69(관측 ~0.67). 날짜로 앞뒤 달 보간(`uCloudMonth`). 운량 f = 칸 면적 중 구름 비율 → 잡음이 1 − f 문턱을 넘는 곳만, 넘은 정도로 두께가 늘어(얇은 권운까지 센 운량이라 반투명 섞임). 위도별 가중치 규칙은 실측이 대신. 출처 표기 필요(NASA GIBS).
- **구름 모양 — 여러 축척 하나의 장**(`cloudFieldN`): ~1700 km → ~1.5 km 최대 11 단계 값 잡음(게인 0.72), 화소보다 작은 단계는 뺌. 실측 운량 f 로 문턱(정규 누적으로 고르게 편 값이 1 − f 를 넘는 곳) → 판 · 부서진 가장자리 · 적운장이 한 장에서 이어짐. 문턱 넘은 정도 → 광학두께 3·ex² → 불투명도, 두께로 밝기(얇으면 0.78). 바람 결: 대표 순환 u = −cos 3φ 방향으로 중간 축척(15~400 km) 단계만 세 점 평균(선 적분 — 좌표 압축은 긁힌 줄무늬). 스펙트럼 기울기(`tools/photo-ref/sky-stats.js angularSpectrum`): ISS 사진 2.1~2.6, 렌더 2.6~3.2(게인 0.65 에서 무역풍 3.5). 이전 시도: 4 km · 25 km 셀룰러 낱알은 큰 구름과 따로 놀아 쌀알처럼 보여 버림.
- **원반 대기 + 카메라 처리**: 단일 산란 판(레일리 + 에어로졸 550 nm 0.06 HG, Kasten–Young 공기 질량)을 선형에서 계산 → 노출(`uExposure` 1.4) → ACES → 화면 감마. `uAtmos` 기본 1(켬). 물리 대기만 더하면 실제 대기권 밖 영상처럼 뿌옇다(바다 반사율은 오히려 실제보다 약간 밝음 — 파랑 ~0.08 vs 실제 0.02~0.04) — ISS 사진은 카메라 대비 · 검은점 처리를 거침 → 하늘 화면과 같은 노출 + ACES 로 맞춤(대기 세기는 손대지 않음). 노출은 0.8 · 1.4 · 2.2 비교에서 1.4.
- 미리보기: `NODE_PATH=/tmp/pwtool/node_modules node tools/globe-preview/run.js tools/globe-preview/scenes.json outDir`(장면 플로리다 · 일본 · 영국 · 전체, 질의 `albedo=0` · `sdf=0` · `bathy=0` · `atmos=0` · `exp=`).

## 남은 일
- 바다 팔레트를 반사율 단위로(지금 손 팔레트, 파랑이 실제보다 약간 밝음).
- 하늘 화면 takram 대기 표와 색 잇기 · 노출을 화면 평균 측광으로(지금 고정 1.4).
- 구름: **지구 전체 화면이 위장 무늬처럼 고르게 얼룩짐**(1700 km 아래 축척만 → 저기압 소용돌이 · 전선 띠 같은 종관 구조 없음) — 다음. 해 쪽 음영(입체감) · 낮은 해의 땅 그림자 · 폰에서 11 단계 비용 확인. 사용자 주변은 예보 운량(하늘 화면과 맞춤). 최근 며칠은 위성 실제 구름(GIBS 일일) — 미래는 기후값으로 서서히.
- 바다 반사 세기를 바람(Cox–Munk)으로.
- 더 확대할 때 4096 지표 색.

## 근거
`log.md` 2026-12-02, 미리보기 비교 그림(대화).
