# WebGPU 엔진(Windows 웹 기본)

Windows 웹이 기본으로 쓰는 순수 WebGPU 렌더러. 앱 · 맥 웹은 WebGL2 엔진이라 기능이 따로 구현됩니다.

갱신: 2026-12-24

## 지금 상태
- 고르는 법: `?renderer=webgpu` / `?renderer=webgl`. 실패하면 WebGL2 로 자동 전환.
- **중 · 상층 구름(12-24)**: WebGL2 와 같은 층 목록(`buildLiveScene`)과 같은 방식으로 구운 24 km 날씨 타일을 읽어 얇은 층을 행진. 물방울 층은 문턱 밀도 + 세포 무늬 + 깎기, 빙정 층은 문턱 없는 밀도 + 바람결. 소광 · 단면은 `layerPhysics`. 바람으로 흘러감.
- **가로등(12-24)**: 400 m 안은 기둥 · 팔 · 갓 · 전구 입체, 밤 240 m ~ 30 km 는 빛점. 모양 · 크기 식은 WebGL2 와 같음. 다리 상판 위 가로등은 상판 높이로 올림(`deckAB` · `deckT`, 36 B 인스턴스).
- **다리 상판(12-24, `783956e6`)**: `riversOn()` 일 때만 활성. WebGL2 와 같은 `buildDeckMesh` 기하(72 B 인터리브 정점) · Reverse-Z pull · 차선/중앙선/인도/교대/교각 재질 · 가까운 24개 가로등 빛웅덩이(group 1 uniform).
- 저층 구름은 예전 잡음 행진 그대로(WebGL2 분포와 다름).
- 비교 그림: `docs/evidence/webgpu-clouds-1224.jpg`, `docs/evidence/webgpu-lamps-1224.jpg`(맥북 크롬).

## 핵심 수치
- 맥북, 2560×1440, 건물 없음, 프레임 제한 끔: 맑음 558 fps · 저층 60 % 133 · 중층 50 + 고층 60 % 63 · 중층 95 % 78. 1000×620 에서는 54~60 fps(제한 켬).
- 분포 굽기 약 50 ms(WASM). 처음 도착하면 1.5초에 걸쳐 나타남.

## 코드
- `src/engine-webgpu/WebGpuCloudWeather.web.ts`(층 값 · 타일), `shaders/volumetricClouds.wgsl.ts`(`marchLane` · `laneDensity`), `WebGpuAtmosphereEffects.web.ts`(`setCloudWeather`)
- `src/engine-webgpu/WebGpuStreetLamps.web.ts`, `shaders/streetLamps.wgsl.ts`
- `src/engine-webgpu/WebGpuBridgeDecks.web.ts`, `shaders/bridgeDecks.wgsl.ts`
- `src/components/SkyScene3D/SkySceneWebGPU.web.tsx`(자료 불러오기)
- 시험: 웹 재현 페이지 `tools/web-repro` 에 `"gpu":1`

## 결정과 이유
- 거시 운량 고리(macro)와 흐린 날 채우기(파동 장)는 안 옮김 — 구름 자리가 WebGL2 와 똑같지는 않음.
- 캔버스 크기는 스왑체인 텍스처를 얻기 **전에** 바꿈. 반대 순서면 창 크기를 바꿀 때마다 GPU 오류가 나고 3번이면 WebGL2 로 떨어졌음.
- 먼 도시 캐시에 가로등 없이 저장하던 것을 고침(같은 캐시를 쓰는 WebGL2 의 먼 가로등도 사라질 수 있었음).

## 바다 (2026-12-24)
- 코드: `src/engine-webgpu/shaders/terrainSea.wgsl.ts` `shadeWaterSurface`. 그림 [전후](../evidence/webgpu-sea-fix-1224.jpg).
- DEM 의 바다는 대부분 0 m(수심 모름)라 **수심으로 물가를 찾으면 안 됨** — 포말은 지도 물 마스크(`pave.b`) 가장자리에만, 마스크 테두리 앞에서는 끔.
- 물 판별은 화소마다. 외해 마스크와 지도 물 마스크를 하나의 물로 칠하고, 바다 · 강의 차이는 고도로 이어 줌.
- 파도는 깊은 물 분산의 갈래 5개(저사양 3개), 화소보다 잘아지면 사라짐.

## 남은 일
[남은 일](open-issues.md)의 WebGPU 항목.
