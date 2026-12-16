# Terrain Engine 아키텍처 설계안 (`TERRAIN_ENGINE_PLAN`)

> 작성일: 2026-12-16
> 대상: `ForeScape` (`solar-path`) 지형·수계·도로·건물·기상 지표 통합 파이프라인

---

## 1. 배경 및 현재 구조의 한계

현재 지형 파이프라인은 기능이 점진적으로 추가되면서 다음 다섯 가지 구조적 병목을 안고 있습니다.

1. **GPU ↔ CPU 왕복 스톨 (`demTiles.ts` → `demBuildingFlatten.ts`)**
   - AWS Terrarium PNG를 OS 디코더로 GPU 텍스처에 올린 뒤 `WebGLRenderTarget`에 합치고, 다시 `readRenderTargetPixels`로 CPU로 긁어와 C++(`terrain_bake.h`)에서 평탄화·바다 BFS를 수행한 뒤 `DataTexture`로 재업로드합니다.
2. **관측자 위치 종속 캐시 (`dem_flat_v3_...`, `urban_mask_v4_...`)**
   - 캐시 키에 `observerU / observerV` 또는 `lat / lon`이 포함돼 있어, 같은 동네에서 수백 미터만 이동해도 캐시 미스가 발생해 깎기·래스터화를 처음부터 다시 수행합니다.
3. **단일 모놀리식 마스크·평탄화 (`urban_bake.h` `UMK2` + `terrain_bake.h`)**
   - 건물·도로·수계(바다·호수·넓은 강·좁은 개울)가 하나의 버퍼와 함수에 묶여 있어, 하천 폭 하나만 수정해도 건물·도로 캐시까지 무효화되고 서로 다른 물리 규칙이 충돌하기 쉽습니다.
4. **3단계로 분리된 LOD (`dem` z13 / `demFar` z9 / `FarHorizonField` 3~400 km)**
   - 근거리·광역·초원거리가 서로 다른 패치 구조와 메시로 나뉘어 있어, 줌 확대 시 원거리 산 품질 향상이나 연속 LOD 전환을 일관되게 제어하기 어렵습니다.
5. **프래그먼트 셰이더의 매 프레임 기상 재계산 (`TerrainFieldShaders.ts`)**
   - `FIELD_FRAG`가 매 프레임·매 픽셀마다 설선, 골짜기 눈줄기, 다중 옥타브 적설 노이즈를 반복 계산해 모바일 GPU 부하를 키우고, 건물 지붕·도로와 기상 상태를 공유하지 못합니다.

---

## 2. 목표 아키텍처 — 3계층 `TerrainEngine`

`skyScene3DEffects.tsx`의 `useEffect` 체인에 흩어진 지형 제어 로직을 아래 3계층으로 통합합니다.

```text
[원본 타일: Terrarium PNG + OpenFreeMap MVT .pbf]
                        │
                        ▼
┌───────────────────────────────────────────────────────────┐
│ Layer 1: TerrainCore (C++ Native — modules/native-bake)   │
│  - 경량 PNG 디코드 + 저줌 despike                          │
│  - 도메인별 피처 추출: Hydrology / Transport / Buildings   │
│  - 고정 우선순위 Height Composer (타일 단위 지형 깎기)      │
│  - 타일 단위 Baked Binary(TBK1) 디스크 캐시                │
│  - Clipmap 링 스티칭 + 원거리 가시성 프루닝                │
└──────────────────────────┬────────────────────────────────┘
                           │ (단일 바이너리 번들, GPU 업로드 1회)
                           ▼
┌───────────────────────────────────────────────────────────┐
│ Layer 2: TerrainBaker (GPU FBO Pass Manager — TS/GLSL)    │
│  - 정적 파생맵 (패치 교체 시 1회): uAmbTex (AO/곡률/기울기) │
│  - 동적 파생맵 (더티 시 1회):                              │
│      uBakedShadeTex (산 그림자), uBldShadeTex (건물 그림자)│
│      uSurfaceWeatherTex (적설·젖음·구름그림자·거칠기)       │
└──────────────────────────┬────────────────────────────────┘
                           │ (공용 텍스처 핸들)
                           ▼
┌───────────────────────────────────────────────────────────┐
│ Layer 3: Thin Renderers                                   │
│  - TerrainField (지형 높이장)                              │
│  - SeaPlane / Hydrology Water (바다·호수·강)               │
│  - BuildingField (3D 건물 — 공용 높이·기상맵 참조)         │
│  - VolumetricSky (대기 산란·SSR — 공용 거리/수면맵 참조)    │
└───────────────────────────────────────────────────────────┘
```

---

## 3. 도메인별 피처 레이어 분리 및 Height Composer

지형 높이맵을 여러 개로 쪼개는 대신, **피처 데이터·규칙·캐시는 도메인별로 분리**하고 **단일 C++ `TerrainHeightComposer`가 원본 DEM 위에 고정 우선순위로 합성**합니다.

### 3.1 도메인 모듈

| 모듈 | 입력 데이터 | 지형 깎기(Height) 규칙 | 렌더링 출력 |
| :--- | :--- | :--- | :--- |
| **Base DEM** | Terrarium PNG (향후 Int16/Float16 바이너리) | 저줌 R채널 스파이크 제거(despike)만 수행. 원본 불변 | 기준 고도장 |
| **Hydrology (수계)** | DEM + MVT `water`, `waterway` | - **바다**: 외해 연결 BFS (0 m)<br>- **호수·저수지**: 연결 성분 단일 수위(낮은 분위수) 고정 + 제방 경사<br>- **넓은 강(`water` 폴리곤)**: 하류 단조 하강 평탄화 + 제방 경사<br>- **좁은 개울(`waterway` 선형)**: **깎지 않음** (자연 사면 추종) | `SeaMask`, `WaterPolyMask`, `WaterHiRibbon` (향후 대형 호수·강 평탄 수면 메시 확장 가능) |
| **Transport (도로)** | MVT `transportation`, `aeroway` | - **일반 도로**: 진행 방향 노면 다림질<br>- **교량(`bridge`)·터널(`tunnel`)**: 지형 깎기 제외 | `PaveSDF` (시멘트/아스팔트/연석), 가로등 위치(`LampPool`) |
| **Buildings (건물)** | MVT `building`, `landuse` | 1) 건물 밀도 구역 SRTM 레이더 솟음 제거<br>2) 개별 발자국 바닥을 주변 마른 땅 높이에 맞춤 | 3D 메시(`BuildingField`), 그림자용 `bldHeightTex` |

### 3.2 Height Composer 고정 우선순위

```text
RawHeight (despiked)
  ├─ Pass 1: Buildings 밀도 형태학 필터 (SRTM 레이더 건물·수목 솟음 제거 → 맨땅 기준선)
  ├─ Pass 2: Hydrology 레벨링 (바다 → 닫힌 호수 단일 수위 → 넓은 강 하류 평탄화, 개울 제외)
  ├─ Pass 3: Transport 도로 다림질 (교량·터널 제외, Pass 2 수면 영역 침범 금지)
  └─ Pass 4: Buildings 발자국 평탄화 (주변 마른 땅 고리 기준, 수위 이하 침하 방지)
```

- 수계는 중력 법칙(수평·단조 하강)을 따르므로 깎기 작업 중 최상위 권한을 가집니다.
- 각 피처 레이어가 독립 캐시되므로, 호수 제방·강 깎기 로직만 수정해도 MVT 건물·도로 파싱이나 원본 DEM 다운로드 없이 Composer만 재실행하면 됩니다.

---

## 4. 타일 단위 Baked Terrain Binary (`TBK1`) 캐시 전략

### 4.1 관측자 종속 캐시 → 표준 타일 `(z, x, y)` 캐시

기존 `dem_flat_v3_{z}_{ox}_{oy}_..._{obsU}_{obsV}` 대신 표준 Slippy 타일 좌표 `(z, x, y)` 단위로 깎인 결과를 영구 보관합니다.

- **경계 연속성 확보**: 타일 `(z, x, y)`를 처음 구울 때 인접 8방향 타일(1타일 마진, 또는 필요한 필터 반폭 64~96 px 보더)을 함께 읽어 형태학·수면 평탄화를 수행한 뒤, 중앙 `256×256` 타일 영역만 잘라 저장합니다.
- **재사용성**: 관측자가 인접 지역으로 이동하거나 나중에 같은 지역을 재방문할 때 이미 구워진 타일은 100% 재사용되며, 깎기 연산을 건너뛰고 디스크 로드 + 압축 해제만으로 수십 ms 안에 GPU에 올라갑니다.

### 4.2 `TBK1` 바이너리 타일 레이아웃 (z13 기준, 타일 1장)

| 섹션 | 크기(비압축) | 인코딩 | 용도 |
| :--- | :--- | :--- | :--- |
| Header (`TBK1`) | 32 B | magic, version, z/x/y, heightScale/Offset, flags | 무결성·버전 관리 |
| Baked Height | 128 KB (`256×256×2 B`) | `int16` (예: `0.1 m` 또는 `0.25 m` 양자화, 해저~에베레스트 커버) | 깎인 최종 고도장 (하드웨어 보간 가능) |
| Surface Mask | 64 KB (`256×256×1 B` 또는 512² 패킹) | 비트/채널: `urban`, `waterPoly`, `sea`, `slopeHint` | 재질·반사·바다 판정 |
| **합계 (gzip/zstd)** | **약 45 ~ 80 KB / 타일** | C++ `nativeGzip`/`zstd` | 디스크 영구 캐시 |

- 고해상도 도로 SDF(`pave`)와 얇은 개울(`waterHi`)은 근거리(z13~z14)에서만 필요하므로 별도 타일 캐시(`PBK1`, 512² RGBA)로 분리 저장해 원거리 타일 용량을 아낍니다.
- 깎기가 완료된 타일은 원본 Terrarium PNG나 중간 작업 버퍼를 유지할 필요가 없어 저장 공간 관리도 단순해집니다.

---

## 5. 고해상도·저해상도 유기적 통합 (Nested Clipmap Ring)

근거리(`dem`), 광역(`demFar`), 초원거리(`FarHorizonField`)를 하나의 **관측자 중심 동심원 링 피라미드**로 통합합니다.

| 링 레벨 | 타일 줌 | 커버 반경 | 해상도(중위도) | 용도 |
| :--- | :--- | :--- | :--- | :--- |
| `L0` | `z14` (또는 `z13`) | ±1.5 ~ 3 km | 7.5 ~ 15 m/px | 발밑·도심·도로·건물·개울 |
| `L1` | `z12` | ±6 km | ~30 m/px | 근교 산·중형 호수 |
| `L2` | `z10` | ±25 km | ~120 m/px | 광역 산맥·해안선 |
| `L3` | `z8` | ±100 km | ~480 m/px | 원거리 고봉(후지산 등) |
| `L4` | `z6` | ±400 km | ~1.9 km/px | 초원거리 지평선 실루엣 |

- **토로이달 스크롤**: 관측자 이동 시 전체 링을 다시 굽지 않고 새로 진입한 가장자리 1~2줄 타일만 교체합니다.
- **가시성 프루닝 연동**: 1단계에서 구현한 Front-to-Back 지평선 프루닝을 `L2 → L3 → L4`에 적용해, 계곡·도심처럼 앞산에 가린 방위는 바깥 링 타일 요청 자체를 생략합니다.
- **줌-인 고해상도 스트리밍**: 망원 줌 시 현재 카메라 FOV 안쪽 섹터만 한 단계 높은 줌 타일을 스트리밍해 원거리 봉우리 실루엣을 보강합니다.
- **연속 LOD 블렌딩**: 셰이더에서 거리 `d`에 따라 `lod = log2(d / d0)`로 인접 두 링만 보간해 이음매·별도 메시 분기를 제거합니다.

---

## 6. GPU 기상·음영 사전 굽기 (`uSurfaceWeatherTex`)

현재 `FIELD_FRAG`에서 매 프레임 계산하는 기상·적설 항을 **지형 위 2D 상태맵(`512×512 RGBA8`)**으로 분리해 GPU FBO에서 더티 시에만 굽습니다.

- **채널 구성**:
  - `R`: 적설 커버리지 (설선 + 응달/북사면 보정 + 오목 골짜기 눈줄기 + 급경사 암벽 탈락 + 차도 제설 반영)
  - `G`: 노면·지표 젖음 / 물웅덩이 (강수량 + 배수/경사 + 조간대)
  - `B`: 구름 직달 투과율 (구름 그림자 맵 투영)
  - `A`: 지표 거칠기·알베도 보정 계수
- **갱신 주기**: 기상 파라미터(기온·적설선·강수)·구름 이동·태양 고도가 일정 임계치 이상 변할 때만 1회 FBO 렌더. 카메라 회전 중 재계산 0.
- **효과**:
  1. `FIELD_FRAG`의 다중 옥타브 적설 노이즈 제거 → 모바일 GPU 프레임·발열 개선.
  2. `TerrainField`, `BuildingField`(지붕 적설/젖음), `FarHorizonField`가 동일한 `uSurfaceWeatherTex`를 공유해 시각적 일관성 확보.

---

## 7. 단계별 구현 로드맵

### Phase 1 — C++ 원스톱 DEM 디코드 + `readPixels` 제거 + `TBK1` 타일 캐시
- **목표**: GPU↔CPU 왕복 제거, 관측자 이동 시에도 재사용되는 타일 단위 깎인 지형 캐시 구축.
- **주요 작업**:
  - `modules/native-bake/android/src/main/cpp/`에 경량 PNG 디코더(`stb_image` 또는 `miniz` 기반) 도입 → Terrarium PNG 바이트를 C++에서 직접 디코드·스티칭·despike.
  - `terrain_bake.h`에 타일 `(z, x, y)` + 보더 마진 기반 `bakeTerrainTileTBK1` 추가.
  - `demTiles.ts`·`demBuildingFlatten.ts`에서 `WebGLRenderTarget` + `readRenderTargetPixels` 경로 제거, C++ 결과 버퍼를 `DataTexture`로 1회 업로드.
- **검증**: 동일 지역 내 500 m 이동 시 캐시 히트율, 초기 로딩 시간(`perfTrace`), 기존 해안선/건물 바닥 정합성 유지.

### Phase 2 — 수계 / 도로 / 건물 레이어 분리 및 호수·강 제방 고도화
- **목표**: `urban_bake.h`와 `terrain_bake.h`의 결합 해소, 큰 호수·강 테두리 사면 올라탐 해결.
- **주요 작업**:
  - `hydrology_bake.h`, `transport_bake.h`, `building_pad_bake.h`, `terrain_compose.h`로 C++ 모듈 분리.
  - 수계 레벨링 고도화: 닫힌 호수·넓은 강 폴리곤 수위 고정 + 경계 외곽 완만 제방(bank bevel) vs 절벽 경사 구분, 도로 `bridge` 태그 지형 깎기 제외.
- **검증**: 후지노미야 호수/하천·도심 하천 교량·산간 개울 실기 확인.

### Phase 3 — `uSurfaceWeatherTex` GPU 사전 굽기 및 `TerrainBaker` 도입
- **목표**: `TerrainFieldShaders.ts` 경량화 및 지형·건물 기상 표현 통일.
- **주요 작업**:
  - `src/engine/terrain/TerrainBaker.ts` 신설 (`uAmbTex`, `uBakedShadeTex`, `uBldShadeTex`, `uSurfaceWeatherTex` 통합 관리).
  - `FIELD_FRAG`의 실시간 적설/노이즈 계산을 `TERRAIN_WEATHER_BAKE_FRAG`로 이전.
- **검증**: 겨울/강설/흐림 프리셋 프레임 타임 비교 및 시각적 동등성 확인.

### Phase 4 — Nested Clipmap Ring 통합 및 줌-인 스트리밍
- **목표**: `dem` + `demFar` + `FarHorizonField`를 단일 `TerrainEngine` 링 피라미드로 통합.
- **주요 작업**:
  - 링 피라미드 텍스처 매니저 + 토로이달 타일 스트리머 구현.
  - 기존 `farHorizonScanner.ts`의 Front-to-Back 프루닝을 링 단위 가시성 컬링으로 승격.
  - 망원 줌 시 FOV 섹터 고해상도 타일 업그레이드 연동.
- **검증**: 가마쿠라→후지산(74 km), 히말라야 협곡(프루닝 0 타일), 고배율 줌-인 실루엣 품질 확인.
