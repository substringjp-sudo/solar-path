# 지구본(우주 시점)

한 줄: 샌드박스 "지구본" 화면(`src/components/IsolineMap/EarthGlobeGL.tsx`)의 지표 · 해안 · 대기 · 구름. 목표는 ISS 사진 같은 느낌(완전 일치 아님).

## 지금 상태 (2026-12-02, 브랜치 `claude/globe-real`)
- **땅 색**: NASA Blue Marble Next Generation 2004(퍼블릭 도메인, 위키미디어 공용 `World.topo.2004-06/12.png` 5400×2700)를 2048×1024 JPEG 로 줄여 씀 — `assets/earth/bluemarble_2048_{06,12}.jpg`(각 ~350 KB). 4~9 월 = 6 월 판, 나머지 = 12 월 판. `expo-three loadTextureAsync` 로 네이티브 디코딩, `flipY=false`(첫 행 = 북). 위도 규칙 색은 자료가 없을 때 · 해안 물 색 화소의 대체.
- **해안선**: 같은 위성 영상의 물 색(빨강 ≤ 4 · 초록 ≤ 12 · 합 ≤ 40)에서 뽑은 SDF 4096×2048 — `assets/earth/land_sdf_4096.png`(929 KB, 128 = 해안, 1 화소 = 4 단계). 만드는 법 `node tools/globe-preview/build-land-sdf.js <World.topo PNG> <out> 4096`. 내장 1440×720(Natural Earth 110m)은 첫 그림 · 지형 메시용으로 남김.
- **해저 깊이**: AWS 공개 고도 타일(terrarium z3, 64 장, 앱 DEM 과 같은 출처)을 정거원통 2048×1024 로 다시 투영 — `assets/earth/bathy_2048.png`(603 KB, d = 8000 m · v²). 만드는 법 `node tools/globe-preview/build-bathy.js <타일 캐시 폴더> <out>`. 내장 DEM 256 px 의 네모 얕은 바다 조각이 사라지고 대륙붕(플로리다 서쪽 · 북해 · 황해)이 실제 모양. 해안 SDF 로 얕은 바다를 칠하던 규칙은 해안선 앞 약 2 화소만 남김.
- **원반 대기**: 단일 산란 판(레일리 + 에어로졸 HG, Kasten–Young 공기 질량, 선형 공간) — `uAtmos` **기본 0(끔)**. 지표(특히 바다 팔레트)가 선형으로 너무 어두워(바다 ~0.01, 실제 ~0.05) 켜면 뿌옇게만 보임 → 바다 반사율 보정 뒤에 켤 것.
- 미리보기: `NODE_PATH=/tmp/pwtool/node_modules node tools/globe-preview/run.js tools/globe-preview/scenes.json outDir`(장면 플로리다 · 일본 · 영국 · 전체, 질의 `albedo=0` · `sdf=0` · `atmos=1`).

## 남은 일
- 바다 팔레트를 반사율 단위로(대기 켜기의 선행).
- 대기 켜기(위 바다 보정 뒤), 하늘 화면 takram 대기 표와 색 잇기.
- 구름: 지금 잡음(fbm). 실제 운량(예보 전 지구 격자 또는 위성 구름 영상) · 작은 적운 무리(세포 무늬) · 구름 그림자.
- 바다 반사 세기를 바람(Cox–Munk)으로.
- 더 확대할 때 4096 지표 색.

## 근거
`log.md` 2026-12-02, 미리보기 비교 그림(대화).
