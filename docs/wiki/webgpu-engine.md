# WebGPU 엔진(Windows 웹 기본)

Windows 웹이 기본으로 쓰는 순수 WebGPU 렌더러. 앱 · 맥 웹은 WebGL2 엔진이라 기능이 따로 구현됩니다.

갱신: 2026-12-30

## 지금 상태
- **수면 스크린 공간 반사(SSR) 패스 추가(2026-12-30)**:
  - `WebGpuWaterSsr.web.ts`: `HdrScenePass` 직후 선형 HDR(`sceneHdrTex`) + Reverse-Z 깊이(`depth32float`, `TEXTURE_BINDING`)를 읽어 수면 픽셀(`hdr.a < 0.996`)에 한해 24스텝 지수 레이마치(1.4 m→28 km) + 4스텝 이진 탐색으로 지형(산·능선)·3D 건물(야간 창문 포함)·교각·다리·상판·원거리 실루엣을 실제 HDR 휘도 그대로 수면에 반사.
  - `terrainSea.wgsl.ts`가 수면 픽셀 알파에 `1 - ssrStrength`를 기록하고 `WebGpuRoads.web.ts` 알파 블렌드를 `one / one-minus-src-alpha`로 정합해 수면 위 교각·상판이 비수면(`a = 1`)으로 정상 마스킹되도록 보장. 비수면 픽셀은 첫 `textureLoad` 직후 즉시 통과.
- **하늘·구름 해상도 대폭 개선 및 60Hz 가버너 고착 수정(2026-12-30)**:
  - `WebGpuGovernor.ts`: 60Hz 모니터(`16.67 ms`)에서 `UP_EMA_MS = 13.8 ms` 조건이 수학적으로 도달 불가해 로딩 중 1회 스파이크(`DOWN_SPIKE_MS = 85 ms`)만 발생해도 `resScale = 0.60 × cloudScale = 0.35`(구름 `0.21×` 선형 해상도)에 영구 고착되던 원웨이 래칫 버그를 수정. `DOWN_SPIKE_MS` 제거, `WARMUP_FRAMES = 45`, `DOWN_EMA_MS = 32.0`, `UP_EMA_MS = 18.5`(60Hz VSync 정상 복구)로 조정하고 티어를 `resScale 1.0/1.0/0.92/0.80` · `cloudScale 1.0/0.80/0.68/0.58`(고화질 원해상도 구름, 기존 대비 최대 4×~22× 픽셀)로 상향.
  - `volumetricClouds.wgsl.ts` `CLOUD_COMPOSITE_WGSL`: 기존 `±0.75` 텍셀 4-tap 박스 블러(구름 경계 7~14px 뭉개짐)를 `±0.5` 텍셀 5-tap 투과율 보존 양방향 필터(`exp(-abs(ci.a - c0.a) * 14.0)`)로 교체해 구름 윤곽을 선명하게 유지하면서 내부 IGN 지터 잡음만 정돈.
  - `WebGpuCloudNoise3d.web.ts`: 3D 구름 노이즈 볼륨을 `64³` → `128³`(4옥타브 주기 8/16/32/64 + 세부 48)로 상향해 적운 가장자리 나이퀴스트 뭉개짐 해소.
  - `postProcess.wgsl.ts`: 8-bit sRGB 출력 직전 삼각 IGN 디더링(`±0.75/255`)을 추가해 맑은 하늘·박명 그라데이션 밴딩 억제.
- **물리 태양 원반 · 태양/달 궤도 가이드 리본 추가(2026-12-30)**:
  - `skyAtmosphere.wgsl.ts`: 기존 레거시 `* 0.00045` 감쇠(11스톱 이상 어두워져 저노출에서도 원형 태양이 안 보이던 원인)를 제거해 물리 태양 복사휘도(`GetSolarRadiance`, fp16 안전 상한 `48000`) + `length(rd - sunDir)` 정밀 각거리 + 에딩턴 주연감광 + 픽셀 AA 가장자리를 적용하고, `WebGpuSkyLight.web.ts` `exposureScale` 하한을 `0.015 → 0.0005`로 확장.
  - `WebGpuCelestialPaths.web.ts`: WebGL2 `CelestialPathMesh.ts`와 동일한 태양(황금)·달(하늘색) 하루 궤도 가이드 리본(과거 옅음→미래 진함, 현재 원반 비움, 정시 눈금, 방향 화살표 `>`, 지평선 아래 점선, Reverse-Z `d=90 km` 지형·건물 뒤 차폐, `layers.paths` 연동) 구현.
- **중·원거리 건물 실루엣·3D 랜드마크 승격 수정(2026-12-30)**:
  - `farCity.wgsl.ts`가 `FAR_BLD[0] = 3800 m`로 하드코딩해 1.2~3.8 km 중거리 실루엣을 통째로 버리던 공백을 제거: `@group(1)` 공용 `buildingShadowBindGroup`(`farCityMeta` + `bldHeightTex`)을 `farSilPipeline`에 연결해 `detailEndM` 기반 동적 시작 거리(`~950 m`) 및 근거리 3D 건물 발자국 겹침 차단(`bf_hasDetailBuildingAt` 정합)을 적용.
  - WebGL2 `BuildingFieldShadersFar`와 동일한 최소 화면 각폭 하한(`pxDiam`/`halfRad`/`zoomInv`/`minPxScale`)을 추가해 4~30 km 서브픽셀 실루엣 소실 방지 및 첨탑 폭 보존.
  - `SkySceneWebGPU.web.tsx`에 야간 불빛 지도 기반 `keepTile` 필터, 점진 웨이브 표시(`4 → 12 → +12` 타일), `promoteComplex3DMaxDistM: 9000` + `promotedFarMeshAsync` + `mergeBuildingsAsync`(1~9 km 초고층·복합 랜드마크 3D 승격) 및 근거리 `onNearReady` 즉시 반영 추가.
- **Windows WebGPU 초기 로딩·조작 멈춤 해소(2026-12-30)**:
  - **전 파이프라인 비동기 병렬 컴파일(`webgpuPipelineAsync.web.ts`)**: Windows D3D12/DXC에서 메인 스레드를 15초 가까이 막던 25+개 동기 `createRenderPipeline`/`createComputePipeline` 호출을 모두 `createRenderPipelineAsync`/`createComputePipelineAsync`로 전환. 핵심 경로(`WebGpuAtmosphereLut` 7개 컴퓨트 + `skyPipeline` → `postPipeline` + `WebGpuSkyLight`)만 병렬 대기해 첫 화면 진입을 앞당기고, 지형·건물·도로·다리·가로등·먼 불빛·구름·그림자 베이크 파이프라인은 백그라운드 Dawn 워커 스레드에서 병렬 컴파일(준비된 레이어부터 자동 표시). 강수(`precipPipeline`)·장노출(`accumPipeline`)은 실제 필요 시 지연 비동기 컴파일.
  - **도로 셰이더 슬림화(`terrainSea.wgsl.ts` `TERRAIN_SHARED_WGSL` · `roads.wgsl.ts`)**: 도로 타일 도착 직후 메인 스레드를 5초 이상 멈추게 하던 `WebGpuRoads.setRoads()` 동기 컴파일을 비동기로 바꾸고, `ROADS_WGSL`이 `TERRAIN_SEA_WGSL` 전체(64 KB) 대신 공용부 `TERRAIN_SHARED_WGSL`(8.7 KB)만 포함하도록 분리해 셰이더 크기 86% 감축.
  - **Web Worker C++ WASM 멀티코어 풀(`modules/native-bake/wasm/wasmWorkerPool.web.ts` · `wasmAdapter.ts`)**: 기존 메인 스레드 동기 실행이던 C++17 WASM(`native_bake_wasm.cjs`, `-O3 -msimd128`)을 `COOP/COEP` 없이 브라우저 Web Worker 풀(최대 4코어, 지연 증설, `Transferable ArrayBuffer` 제로카피)로 이전. `buildBuildings` · `flattenDemPatch` · `rasterizeUrbanMaskFromPbf` · `waveBakeProfile` · `bakeWeather` · `horizonProfileAsync` 등 20종 비동기 C++ 커널이 백그라운드에서 동시 병렬 실행되며 UI 메인 스레드를 막지 않음(`build-web-app.sh`가 `/wasm/native_bake_wasm.js` 배포, 실패 시 메인 스레드 자동 폴백).
  - **DEM 도착 후 CPU 멈춤 분산(`skySceneWebGpuHelpers.ts` `buildHorizonProfileAsync`)**: 360°×30 km 지평선 프로필을 24° 청크로 나눠 이벤트 루프에 양보하고, 30 km+ 불빛 점·원거리 건물 로드를 250~450 ms 분산.
- **WebGL2 → WebGPU 기능 패리티 2차(2026-12-30)**:
  - **기후·적설·사막·4계절·지형 알베도 정합(`terrainSea.wgsl.ts` · `roads.wgsl.ts` · `buildings.wgsl.ts` · `bridgeDecks.wgsl.ts`)**: `computeSurfaceClimate`를 연결해 실제 적설·설선·4계절(봄/여름/가을/겨울)·실제 강수 젖은 도로(`rainWetness`, 기존 그늘×연무 근사 대체)를 지형·도로·다리·건물 지붕에 반영. `TerrainFieldFrag3.ts` 선형 알베도로 정합해 WebGPU 지형 ~1.8× 과밝음 해소, 사막/화산/열대/아한대 바이옴, OSM 12종 세분 구역(`urbanTex.a`), `TERRAIN_LOOK.stylized` IGN 디더 바닥 셰이딩 추가.
  - **밤하늘 색감 정합(`skyAtmosphere.wgsl.ts` · `worldCommon.wgsl.ts`)**: `airglow`·`moonSky`·`starAmb`·`moonAmb`를 WebGL2 `STARLIGHT_SKY_COLOR (0.76, 0.88, 1.16)` 비율·휘도에 맞춤.
  - **수면 건물·야간 창문 반사(`terrainSea.wgsl.ts`)**: `sampleWaterBuildingRefl`로 기존 `bldHeightTex`(±1200 m)를 반사 방향 `R`로 10스텝 추적해 낮 건물 실루엣과 밤 창문 불빛을 수면에 합성.
  - **30~330 km 원거리 도시 밤 불빛 점(`WebGpuFarCityLights.web.ts`)**: `buildCityLightPoints`(NLB1)를 단일 인스턴스 드로우콜(32 B/인스턴스, Reverse-Z, 지구 지평선 가림)로 렌더링. (낮 원거리 도시 땅색 · 벽은 2027-01-01 이식: 불빛 지도 `cityPatchTex` 를 정점에서 읽어 픽셀 텍스처 16/16 한도를 피함. 실제 GPU 화면 미확인.)
  - **카메라·피킹·HUD·우주/위성 전환 패리티(`SkySceneWebGPU.web.tsx` · `skySceneWebGpuHelpers.ts`)**: `telephotoX` 줌·`Shift+휠` 시간 스크럽·키보드(WASD/화살표/+/-/0), 단클릭 3D 지형·건물 피킹(`onPickTarget`/`pickedTarget` 링)·우클릭 메뉴(`onContextMenuPick`), `ViewfinderOverlay`·`OffscreenSunEdgeIndicator`·`BottomCompassRuler`·`trackingTarget`(해/달 추적), `SatelliteBridge`·`MapGlobe` 위성/우주 전환(우주 모드 시 WebGPU rAF 절전 정지), `getHorizonProfile`·`getSkyline`·`targetFromLatLon` 구현. `tsc`·`graph`·`verify-cloud-state-contract`·`expo export --platform web` 통과, Windows Chrome 실기 확인 대기.
- **Windows GPU 핵심 성능 최적화 1차(2026-12-30)**:
  - **지형 그림자·하늘 차폐·접지 AO GPU 사전 베이크(`WebGpuTerrainShade.web.ts`)**: `terrainSea` · `roads`에서 픽셀마다 최대 32회 DEM 읽기 + 9회 AO 샘플을 돌리던 것을 `1024×1024 rgba8unorm` 워프드 맵(중심 ~2.3 m/px ~ ±8 km) 1회 읽기로 대체. DEM/건물 변경 시 즉시, 태양 이동 시 0.015 rad(조작 중 0.035 rad) 양자화 갱신.
  - **건물 높이맵 GPU 래스터화(`WebGpuSceneWorld.web.ts`)**: 건물 로드 시 메인 스레드를 점유하던 CPU 512² 삼각형 래스터화(`rasterizeBuildingHeightTex`)를 `r16float` 직교 투영 `max`-블렌드 GPU 패스로 이전.
  - **구름 3D 노이즈 텍스처 베이크 + 빈 공간 스킵(`WebGpuCloudNoise3d.web.ts` · `volumetricClouds.wgsl.ts`)**: 시작 시 1회 컴퓨트 셰이더로 타일 가능 `64³ rgba8unorm` 3D 텍스처(R: 4옥타브 `fbm3`+세부, G: `waveNoise`)를 구워 표본당 40회 해시 연산을 1회 삼선형 읽기로 대체. 저층·중상층 레이마치에 되감기 보호 2× 빈 공간 스킵 추가.
  - **매 프레임 GPU 바인드그룹·뷰·배열 재할당 제거**: `WebGpuAtmosphereEffects`(공유 명시적 `cloudBindGroupLayout`, `postBindGroup`·`toneData` 캐시), `WebGpuSkyLight`(`stepBindGroups`·`codesBindGroup`·`codesView`·`stepData` 캐시), `WebGpuSkyEngine`(`depthView`·`biomeMeta`·`roofRegion` 캐시), `WebGpuCloudDist`(`readData`·`mapData`·`simData` 재사용).
  - **동적 해상도 가버너 + 정지 절전 페이싱(`WebGpuGovernor.ts` · `SkySceneWebGPU.web.tsx`)**: 4K/고DPI 백버퍼 화소 상한(2560×1440 ≈ 3.68M px), 활성 프레임 EMA 기반 4단계 해상도(`1.0..0.60`)·구름 배율(`0.50..0.35`) 자동 조절, 정지 시 ~30fps 절전 페이싱(입력·강수 시 즉시 풀 주사율 복귀). `tsc` · `graph` · `verify-cloud-state-contract` · `expo export --platform web` 통과. 실제 Windows Chrome 실측 확인 대기.
- **공기 뿌염 · 안개 · 강수 통일(2026-12-27)**: 연무 · 안개 양은 앱 `hazeFromObs`(장면 입력 `input.haze`) 그대로(`WebGpuHaze.web.ts`), 흩어지는 식은 앱 GLSL(`hazeLayer.ts` · `groundFog.ts`)을 불러올 때 WGSL 로 옮김(`shaders/airHaze.wgsl.ts`) → 앱 식을 고치면 Windows 도 바뀜. 하늘 · 구름 앞 · 땅 · 건물 · 가로등이 같은 식. 비 · 눈 양과 비율은 `engine/scene/precipitationState.ts` 를 함께 씀. 흩어져 내려온 햇빛은 구름 그늘만큼 줄임. 화면 비교(앱 / 전 / 후): [비 · 눈 · 황사 · 안개 · 맑음](../evidence/webgpu-air-1227.jpg) — 맥 크롬, 55~60 fps. 실제 Windows PC 는 아직.
- **구름 분포 통일(2026-12-26)**: 구름을 자르고 채우는 식을 앱 GLSL 에서 자동으로 옮긴 WGSL(`tools/webgpu/gen-cloud-wgsl.js` → `shaders/cloudWeather.generated.ts`)로 바꿈. 날씨 채널 → 24 km 타일 → 거시 운량 고리(768 km) + 성장 계산 → 분포 지도(방위 2048 × 거리 512, 0~420 km) 순서와 갱신 주기까지 앱과 같은 코드(`macroInput` · `weatherTileChannels` · `createWeatherSimClock` · `createDistBakeSchedule`)를 쓰고, 구름 셰이더는 지도를 읽기만 함. 같은 값을 넣으면 지도 차이는 평균 0.06/255 이하 · 최대 7(여러 층 · 저층 · 상층 · 비 4장면). **앱 식을 고치면 생성기를 다시 돌릴 것** — 검사 `cloud-wgsl` 이 어긋나면 실패함. 그림 [전 · 후 · 앱](../evidence/webgpu-dist-unify-1226.jpg).
- **빛 · 그림자 · 노출 통일(2026-12-26)**: 세 가지를 앱과 같은 식 · 같은 값으로 바꿈. 식은 앱 GLSL 한 곳에 있고 WGSL 은 자동 생성(`npm run verify` 의 `cloud-wgsl` 이 어긋남을 잡음).
  - 노출: 해 높이로 정하는 노출 + 화면 측광(16×16 → 1×1)을 앱과 같은 식으로(`skyLight.ts` · `exposureMeter.ts` → `WebGpuSkyLight.web.ts`). 구름 그늘(`shade`) · 투과(`deckT`)도 같은 값.
  - 구름 빛: `customCloudLight.ts` 의 `CLOUD_LIGHT_GLSL`(위상 · 여러 번 산란 · 하늘빛). 침식 · 깎기도 앱 식(`cloudErodeCarve`), 3D 잡음만 WebGPU 것이고 크기는 앱 무늬에 맞춤(`SHAPE_KM` 0.833 km — 예전 값은 너무 잘아 머리 위 작은 구름이 통째로 깎여 사라졌음).
  - 땅 그림자: 구름 분포에서 구운 그림자 지도(`fsShadow`, 1024², 눈에서 65 km, 가운데 한 칸 약 23 m, 0.5초마다 · 해나 날씨가 바뀌면 바로) → 땅 · 물 · 건물 · 다리 · 가로등이 읽음(group 0 binding 12). 그늘의 하늘빛 · 확산광, 구름 아래 공기빛은 `CLOUD_GROUND_GLSL`. 잡음으로 만들던 옛 그림자는 삭제.
  - 비교 그림(전 / 후 / 앱): [낮](../evidence/webgpu-light-day-1226.jpg) · [해질녘 · 밤](../evidence/webgpu-light-dusk-1226.jpg)
- 아직 다른 것: 가까운 곳 성장 계산 없음, 낮은 구름보다 높은 산꼭대기에도 그 구름 그림자가 짐, 달 LRO 실사진 텍스처/실측 별 카탈로그는 아직 절차식. (구름 원해상도/양방향 합성/128³ 노이즈, 지형 ~1.8× 밝기·밤하늘 색감·눈/사막·수면 건물 반사·30 km+ 밤 불빛 점은 2026-12-30 반영 완료, Windows 실기 확인 대기.)
- **층 목록 통일(2026-12-25)**: 합치기까지 끝난 층 목록(`buildLiveScene().input.layers`)을 앱과 같은 인자로 만들어 **그대로** 그림(`webGpuLayersOf`, 예전엔 `fill: false` 로 따로 받아 비 오는 날 종류가 달랐음). ① 흐린 날 채우기 덱은 앱과 같은 파동 장(96×96×24, `getOrBakeWaveCpu`) · 같은 밀도 · 덱 빛 식(`marchWave`), 두께는 일사로 잰 τ ② 층 값을 매 분 갱신(`advanceWebGpuCloudLayers` = 앱 `updateContinuousScene`, 예전엔 1시간에 한 번) ③ 목록에 없는 저층을 운량만으로 그리던 임시 잡음 구름은 목록이 도착하기 전에만. 검사 `cloud-layers`: 합성 192장면 · 실제 예보 96시각에서 종류 · 운량 차이 0. [비교](../evidence/2026-12-25-cloud-layers-shared.jpg)
- **지평선 보라 띠(2026-12-25, 고침)**: 투과율 표가 지평선 근처에서 파란 성분이 0 으로 잘려 두 값을 나눈 구간 투과율이 틀렸음 → 연직 광학두께 차 × 비스듬한 비율(`airToCloud`). 덱 아래 공기빛은 맑은 하늘빛 대신 덱 밑면 빛.
- **비구름 닫기 · 예약어(2026-12-25)**: 비 내리는 판구름(ns · st · sc · as 중 가장 짙은 한 층)은 목표 운량을 강수량만큼 1 로 올리고, 거의 닫힌 층에서만 남은 틈을 채움(`CloudLane.macroCover` 음수 문턱). WGSL 예약어(`macro` 등)는 이름으로 쓰지 말 것 — tsc 로 안 잡히고 실행 때 WebGL2 로 되돌아감.
- 고르는 법: `?renderer=webgpu` / `?renderer=webgl`. 실패하면 WebGL2 로 자동 전환.
- **중 · 상층 구름(12-24)**: WebGL2 와 같은 층 목록(`buildLiveScene`)과 같은 방식으로 구운 24 km 날씨 타일을 읽어 얇은 층을 행진. 물방울 층은 문턱 밀도 + 세포 무늬 + 깎기, 빙정 층은 문턱 없는 밀도 + 바람결. 소광 · 단면은 `layerPhysics`.
  - **12-25 패리티 보정(`0c355c9a`)**: `advanceCloudClock` 으로 첫 프레임부터 연속 1× 드리프트 + `subscribeScrubTime` 구독. `macro: 1` + `tileCoverEnvelope` 폴백(0.96) 으로 베이스 타일 운량 고정(시간 변화 시 같은 자리에서 크기만 커졌다 작아지던 것 해소), `macroThresholdTable` 캐싱 · 2상 `uLife` 교차 샘플링 · `genusLsField` · `cycleField` 추가.
- **숲 덮개(12-30)**: `WebGpuCanopy.web.ts` — 앱과 같은 숲 지도 · 나무갓 자료. 내용은 [지형](terrain-ground.md).
- **지형 토지피복 매핑(12-25, `6ec2a878`)**: `@group(0)` 호환성을 유지한 채 지형 전용 `@group(1)`(`landcoverTex` · `natureTex`)을 추가해 MVT 4채널 + ESA WorldCover 3겹 위성 토지피복 아틀라스(`loadNatureAtlas` 비동기 부착) 기반 알베도(숲/초원/논밭/모래/황무지/암반/설원) 및 절차 미세 결을 그림. 법선 유한차분 스팬을 `8→3 m` 로 줄이고 근경 미세 요철 · 급경사 Triplanar 절벽 지층 법선을 더함.
- **안개 · 일출/일몰 노출(12-25, `d8c35e2b`)**: 물방울 안개(`fogExtKm`)를 에어로졸 색 편향에서 분리해 파장 중립 소광, 태양 경로 안개 감쇠(Chapman airmass), 지형 · 건물 앞 전방 산란 피크 억제, `skyAtmosphere` 지평선 `tauSky` 포화 완화 및 등방성 안개 글로우 수렴. `postProcess` 일출 · 일몰 노출 스파이크(23.4×)를 완화하고 5-tap 휘도 연동 자동 트림 · 블룸 억제를 추가.
- **가로등(12-24)**: 400 m 안은 기둥 · 팔 · 갓 · 전구 입체, 밤 240 m ~ 30 km 는 빛점. 모양 · 크기 식은 WebGL2 와 같음. 다리 상판 위 가로등은 상판 높이로 올림(`deckAB` · `deckT`, 36 B 인스턴스).
- **가로등 셰이더 예약어(12-29 고침)**: `streetLamps.wgsl.ts` 가 WGSL 예약어 `meta` 를 변수 이름으로 써서 엔진 전체가 WebGL2 로 물러나던 것을 `seedInfo` 로 바꿈.
- **다리 상판(12-24, `783956e6` · 12-29 도로망 띠로 바뀜, [지형](terrain-ground.md))**: `riversOn()` 일 때만 활성. WebGL2 와 같은 `buildDeckMesh` 기하(72 B 인터리브 정점) · Reverse-Z pull · 차선/중앙선/인도/교대/교각 재질 · 가까운 24개 가로등 빛웅덩이(group 1 uniform).
- **저층 구름(12-25, `f07cc505`)**: 24 km 날씨 타일 채널 0(R) + `layerPhysics`(`lowLane`, `CloudUniforms` 672 B) 기반 `sampleLowWeatherDensity`(`weatherLife` · `macro`/`cycleField` · 평평한 밑면 단면 + `fbm3` 3D 조각). 타일 도착 전엔 기존 절차 폴백 유지.
- **수면 · 해안선(12-25, `bdf52499`)**: 5-tap/4-tap 스무딩 + sub-pixel AA 로 모래사장 톱니를 완화하고 조간대 젖은 모래 Fresnel sheen 추가. 해안 근접도/외해 마스크로 바다↔강 물빛을 자연스럽게 잇고 `cloudSunTrans` 기반 흐린 날 하늘 반사 완화 · 마이크로 글리터 감쇠.
- **건물 · 원거리 도시 · 박명 하늘(12-25, `cb1508fd`)**: 유리 반사(`F0`/`reflMix`) 흐린 날·저고도 해 완화, 실내 깊이/색온도 변이, 지붕/벽면 AO 및 난색/한색 바운스. 원거리 실루엣 밝기 정합 + 불빛 태양 고도 연속 페이드. 맑은 박명 한정 여명 아치 · 비너스의 띠 · 지구 그림자(안개 적화 억제 유지).
- **원거리 2D 구름 셸(12-25, `20d7e45f`)**: `evalFarShellLane` 으로 레인별 중간 고도 구면 셸 교차, 지구 곡률·근/원거리 페이드, `weatherLife`·`macro` 임계 샘플링, Bruneton 공기원근 합성(3D 행진 뒤 `rd.y 0..0.35`).
- **15파장 분광 Bruneton LUT(12-25, `33833a43`)**: `spectralAtmosphere.ts` 의 360~830 nm 15파장 5×3 배치 · fp16 안전 스케일(`DELTA_GAIN 4096`, `TABLE_GAIN 128`)을 `WebGpuAtmosphereLut` · `brunetonCompute.wgsl` 에 이식하고 `clampSpectralRadiance` 로 박명 색역/마젠타 보정.
- **수평선 공기원근 안정화 · `toneChroma`(12-25, `7893cfbe`)**: `computeHorizonStableAerial`(50 m 리프트, 8구간 중점 적분, `rSpec`, `L_hor` 클램프) 및 이중 곱셈 `(1 - totalTrans)` 제거. `postProcess.wgsl` 에 `toneChromaMap`(강도 `0.4`, 해 15°→35° 페이드) 추가.
- **DEM 능선 그림자 · 8방위 하늘 차폐(12-25, `1d89cf72`)**: 새 텍스처 · 패스 없이 `sampleTerrainSunShadow`(8스텝 지수 25~3200 m, 지구 곡률 · 소프트 페넘브라) + `sampleSkyHorizonOcc`(8방위 600 m 링, 코사인 가중, 하한 0.38)를 지형 · 건물에 연결.
- **구름 0.5× 반해상도 패스 · 조작 중 LOD(12-25, `ec981ed2`)**: `cloudHalfTex`(`rgba16float` 0.5×, 깊이 다운샘플링 불필요) + `CLOUD_COMPOSITE_WGSL`(`one`, `src-alpha` 프리멀티플라이드 합성) 및 `interacting` 플래그 연동 `highQ` 스텝 LOD.
- **건물 캐스트 섀도(12-25, `ddbab1e0`)**: `512×512 r16float bldHeightTex`(±1200 m, CPU 삼각형 max-height 래스터, 로컬 높이 저장 + 셰이더 `sampleDemElevM + bldH` → DEM 순서 무관)를 `terrain`/`buildings` `@group(1)` 에 바인드해 도로 · 지형 · 이웃 건물에 8스텝 그림자 적용.
- **수면 구름 반사 · 젖은 아스팔트 반사(12-25, `299e2c5b`)**: `cloudHalfTex` 를 `terrain` `@group(1) @binding(4)`(`13/16`, `bldHeightMeta.w` 플래그)에 붙여 반사 벡터 `R` 클립 공간 투영 1샘플로 수면 구름 반사를 합성하고, 흐림/안개 조건(`roadWetness`)에서 젖은 아스팔트 프레넬 · 가로등 반사를 증폭.
- **야간 도심 광공해 돔 · 구름 도시광 바운스(12-25, `dd25b3aa`)**: 기존 미사용 슬롯(`frame.obs.y`, `cloud.lifeParams.zw`)으로 `urbanGlow` · `hazeExt` 를 넘겨(새 버퍼/바인딩 0) 야간 노출 `48.0` 정합 난색 스카이글로우 돔(`0.0016`) · 저고도 별 감쇠 · 저층 구름 밑면 바운스(`0.0018`) 추가.
- **근경 도로 표식 · 건물 접지 AO(12-25, `5b40842b`)**: 도로 표식은 12-29 부터 도로 메시(`WebGpuRoads.web.ts` · `roads.wgsl.ts`, [지형](terrain-ground.md))가 그림(`computeRoadMarks` 제거). `sampleBuildingContactAo`(`bldHeightTex` 이중선형 2링 4방향, `skyVis` 에만 곱함) 추가.
- 비교 그림: `docs/evidence/webgpu-clouds-1224.jpg`, `docs/evidence/webgpu-lamps-1224.jpg`(맥북 크롬).

## 핵심 수치
- 빛 통일 전 → 후(맥북 크롬, 1000×620, 초당 장수): 여러 층 234 → 176 · 저층 309 → 252 · 상층 383 → 296 · 비 221 → 159 · 흐림 223 → 150 · 해질녘 207 → 129 · 맑음 711 → 654 · 밤 277 → 220.
- 분포 통일 전 → 후(맥북 크롬, 1000×620, 프레임 제한 끔, 초당 장수): 여러 층 229 → 238 · 저층 338 → 297 · 상층 311 → 398 · 비 336 → 215 · 흐림 321 → 207 · 해질녘 216 → 208. 비 · 흐림이 느려진 것은 구름 결을 놓치지 않으려고 걸음 수를 늘렸기 때문.
- 비구름 장면(하네다 12-25 13:00, 1280×1600, 맥북) 제출→완료 중앙값 12.8 → 9.0 ms(판구름 여러 층 대신 덱 하나).
- 맥북, 2560×1440, 건물 없음, 프레임 제한 끔: 맑음 558 fps · 저층 60 % 133 · 중층 50 + 고층 60 % 63 · 중층 95 % 78. 1000×620 에서는 54~60 fps(제한 켬).
- 분포 굽기 약 50 ms(WASM). 처음 도착하면 1.5초에 걸쳐 나타남.

## 코드
- 빛: `src/engine/volumetric/customCloudLight.ts` · `skyLight.ts`(앱 · WebGPU 공용 식) → `src/engine-webgpu/WebGpuSkyLight.web.ts`, 그림자 지도 `WebGpuAtmosphereEffects.encodeCloudShadow` · `worldCommon.wgsl.ts` `sampleCloudShadow`
- `src/engine-webgpu/WebGpuCloudDist.web.ts` · `WebGpuCloudDistValues.web.ts`(타일 · 성장 · 분포 지도 굽기), `WebGpuCloudWeather.web.ts`(층 값 · 날씨 채널), `shaders/volumetricClouds.wgsl.ts`(`marchLane` · `laneDensity` · `marchWave`), `WebGpuAtmosphereEffects.web.ts`(`setCloudWeather`)
- `src/engine-webgpu/WebGpuStreetLamps.web.ts`, `shaders/streetLamps.wgsl.ts`
- `src/engine-webgpu/WebGpuBridgeDecks.web.ts`, `shaders/bridgeDecks.wgsl.ts`
- `src/components/SkyScene3D/SkySceneWebGPU.web.tsx`(자료 불러오기)
- 시험: 웹 재현 페이지 `tools/web-repro` 에 `"gpu":1`

## 결정과 이유
- 층 목록과 채우기 덱은 앱과 같음. 거시 운량 고리와 자르고 채우는 식도 같음(12-26) — 덩어리 자리가 WebGL2 와 같음. 노출 · 구름 빛 · 땅 그림자도 앱 식(12-26).
- 캔버스 크기는 스왑체인 텍스처를 얻기 **전에** 바꿈. 반대 순서면 창 크기를 바꿀 때마다 GPU 오류가 나고 3번이면 WebGL2 로 떨어졌음.
- 먼 도시 캐시에 가로등 없이 저장하던 것을 고침(같은 캐시를 쓰는 WebGL2 의 먼 가로등도 사라질 수 있었음).

## 바다 (2026-12-24)
- 코드: `src/engine-webgpu/shaders/terrainSea.wgsl.ts` `shadeWaterSurface`. 그림 [전후](../evidence/webgpu-sea-fix-1224.jpg).
- DEM 의 바다는 대부분 0 m(수심 모름)라 **수심으로 물가를 찾으면 안 됨** — 포말은 지도 물 마스크(`pave.b`) 가장자리에만, 마스크 테두리 앞에서는 끔.
- 가까운 땅은 앱과 같은 `shapeTerrainRgba` 로 다듬음(12-27): 고도를 먼저 띄우고, 지도가 오면 다듬은 고도로 바꿔 끼움. [지형](terrain-ground.md)
- 물 판별은 화소마다. 외해 마스크와 지도 물 마스크를 하나의 물로 칠하고, 바다 · 강의 차이는 고도로 이어 줌.
- 파도는 깊은 물 분산의 갈래 5개(저사양 3개), 화소보다 잘아지면 사라짐.

## 남은 일
[남은 일](open-issues.md)의 WebGPU 항목.
