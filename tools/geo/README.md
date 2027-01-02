# ForeScape 자체 지리·건물·도로·수계·지형·위성 타일(PMTiles) 가이드

앱은 `EXPO_PUBLIC_GEO_MANIFEST_URL` 환경변수에 `manifest.json` 주소를 지정하면 해당 권역의 `.pmtiles`를 HTTP Range 요청으로 먼저 읽고, 권역 밖이거나 실패하면 기존 OpenFreeMap / AWS Terrarium / Esri World Imagery로 자동 폴백합니다.

모든 빌더는 같은 출력 폴더의 `manifest.json`에 자신의 레이어(`mvt` / `dem` / `satellite`)를 병합하므로, 세 빌더를 순서와 상관없이 실행해도 서로 덮어쓰지 않습니다.

## 1. 통합 벡터 MVT PMTiles 생성 (건물 + 도로 + 수계 + 공원/토지피복)

ForeScape `mvtTiles.ts`가 파싱하는 `building`, `transportation`, `water`, `waterway`, `park`, `landuse`, `landcover` 레이어를 단일 `.pmtiles` 파일로 패킹합니다.

- 실제 OSM 자동 추출(추가 도구 설치 불필요, Overpass API + `tippecanoe`):
```bash
python3 tools/geo/build-kr-osm-pmtiles.py --overpass --region seoul-central --out dist/web/geo --base-url /geo
python3 tools/geo/build-kr-osm-pmtiles.py --overpass --region seoul --out dist/web/geo --base-url /geo
```

- 한국 전역 Geofabrik OSM PBF 고속 변환(`brew install osmium-tool` 필요):
```bash
python3 tools/geo/build-kr-osm-pmtiles.py --pbf --download-pbf --out dist/web/geo --base-url /geo
```

- 국토정보 SHP 폴더 일괄 변환(`brew install gdal` 필요):
```bash
python3 tools/geo/build-kr-osm-pmtiles.py --shp-dir ~/Downloads/kr_shp --out dist/web/geo --base-url /geo
```

- 오프라인 데모(서울 광화문·시청·세종대로·을지로·한강·청계천·남산):
```bash
bash tools/geo/build-kr-sample-pmtiles.sh --demo dist/web/geo /geo
```

- 이미 보유한 개별 GeoJSON 일괄 패킹:
```bash
bash tools/geo/build-kr-sample-pmtiles.sh \
  --buildings seoul_buildings.geojson \
  --roads seoul_roads.geojson \
  --water seoul_water.geojson \
  --park seoul_parks.geojson \
  --landuse seoul_landuse.geojson \
  --out dist/web/geo --base-url /geo
```

## 2. 지형 DEM PMTiles 생성 (Terrarium PNG, 순수 Python)

외부 CLI나 pip 패키지 없이 `python3` 표준 라이브러리만으로 256×256 Terrarium RGB PNG 타일을 PMTiles v3로 패킹하고 `manifest.json`에 `kind: "dem"` 레이어를 자동 병합합니다.

- 오프라인 데모 지형(서울 남산·북한산·관악산, z=12~13):
```bash
python3 tools/geo/build-kr-dem-pmtiles.py --demo --out dist/web/geo
```

- 실제 Copernicus GLO-30 (30m Float32) 자동 다운로드 후 서울/수도권 또는 한국 전역 빌드:
```bash
python3 tools/geo/build-kr-dem-pmtiles.py --copernicus --region seoul --min-zoom 12 --max-zoom 13 --out dist/web/geo
python3 tools/geo/build-kr-dem-pmtiles.py --copernicus --region kr --min-zoom 11 --max-zoom 13 --out dist/web/geo
```

- 로컬 GeoTIFF(국토지리정보원 5m/10m EPSG:4326 변환본 등) 직접 변환:
```bash
python3 tools/geo/build-kr-dem-pmtiles.py --geotiff my_dem.tif --min-zoom 12 --max-zoom 14 --out dist/web/geo
```

광역 바다 수심 판정(`z <= 10`)은 기존 AWS Terrarium으로 자동 폴백되도록 `min-zoom >= 11`을 권장합니다.

## 3. 위성사진 PMTiles 생성 (EOX Sentinel-2 Cloudless, 순수 Python)

ForeScape 위성 브릿지(`satelliteBridgeTiles.ts`, 기본 줌 `6, 8, 10`)용 256×256 위성 타일을 단일 PMTiles v3로 패킹하고 `manifest.json`에 `kind: "satellite"` 레이어를 자동 병합합니다. 한국 전역(`kr`, `z=6,8,10`) 기준 약 430장(약 10~20MB)으로 한 번에 빠르게 생성됩니다.

- 오프라인 데모 위성 타일(서울/한국 합성, z=6,8,10):
```bash
python3 tools/geo/build-kr-sat-pmtiles.py --demo --region seoul --out dist/web/geo
```

- 한국 전역 Sentinel-2 Cloudless 2016 (CC BY 4.0 상업 이용 가능, 출처 표기 필수):
```bash
python3 tools/geo/build-kr-sat-pmtiles.py --sentinel2 --year 2016 --region kr --out dist/web/geo
```

- 최신 연도(2024/2025, 비상업 CC BY-NC-SA 4.0) 테스트:
```bash
python3 tools/geo/build-kr-sat-pmtiles.py --sentinel2 --year 2024 --region kr --out dist/web/geo
```

## 3-0. 바다 채우기 (`add_sea.py`)

OSM 에는 바다 도형이 없어(해안선만 있음) 지도 타일을 구운 뒤 따로 채웁니다. `build-region.py … --layers mvt` 가 자동으로 부릅니다. 바다 도형(약 900 MB)은 처음 한 번만 받습니다.
R2 는 같은 이름의 파일을 1년간 캐시하므로 내용을 바꾸면 파일 이름의 번호(`_v2`)를 올립니다.

## 3-1. 지형 다듬기 — 건물 · 도로 · 물길 한 번에 (`shape_terrain.py`)

건물 지우기(`bare_earth.py`) → 도로 다듬기(`grade_roads.py`) → 물길 깎기(`carve_rivers.py`)를 차례로 돌려 바뀐 타일만 담은 PMTiles 한 개를 냅니다.
```bash
# regions.json 에 있는 지역(kr-seoul, kr-busan, hk …)
uv run --with numpy --with scipy --with pillow python tools/geo/shape_terrain.py kr-seoul
# 새 지역: 지도 · 건물 자료를 빌릴 나라(--from)와 범위만
uv run --with numpy --with scipy --with pillow python tools/geo/shape_terrain.py kr-daegu --from kr --bbox 128.4,35.7,128.8,36.0
```
- 필요한 것: `osmium`, 그 권역의 건물 타일(`build-region.py <권역> --layers mvt`). OSM 원본은 없으면 받습니다.
- 한 번에 도시권 하나(서울권 1.0°×0.6° 의 두 배 남짓까지). 결과는 `.cache/geo-trial/`, R2 업로드는 따로.
- `--steps buildings,roads,rivers` 로 단계를 고릅니다.

## 3-2. 모든 지역 한 번에 (`update-all.py`)

일본 전역(9개 권역 + 주요 도시 26곳), 한국(전국 + 12개 도시), 싱가포르, 홍콩, 대만(전국 + 4개 도시)을 지금 방식으로 맞춥니다. 아래의 도구를 차례로 부르므로 보통은 이것만 씁니다.

```bash
python3 tools/geo/update-all.py --status                  # 무엇이 모자라고 왜, 얼마나 걸리는지
python3 tools/geo/update-all.py --upload                  # 모자란 것을 굽고 한 곳이 끝날 때마다 올림. 멈추면 같은 명령으로 이어서
python3 tools/geo/update-all.py --only sg,hk,tw --upload  # 몇 곳만. 묶음: kr · kr-cities · jp · jp-major · jp-cities
python3 tools/geo/update-all.py --only kr --refresh 30 --upload   # 한 달 넘은 지도 · 도로를 새 OSM 자료로
```

- **할 일은 서버 목록이 정함**: 없는 층, 옛 방식, 범위가 바뀐 층, 바탕이 바뀐 층만 굽습니다. 구운 층에는 무엇으로 언제 구웠는지(`bake`)를 목록에 적습니다. 굽는 방식을 바꾸면 스크립트 위쪽 `RECIPE` 의 숫자를 올립니다.
- **메모리**: 한 번에 한 단계. 일꾼 수는 코어와 메모리로 정하고(16 GB = 4), 메모리가 바닥나면 그 단계를 멈추고 일꾼 1개로 한 번 더 합니다.
- **디스크**: 단계 앞에서 빈자리를 보고, 모자라면 중간 타일 → 서버에 같은 크기로 있는 결과물 → 받아 둔 원본 순으로 지웁니다. 서버에 없는 결과물은 지우지 않습니다.
- **올리기**: 지도 쪽은 한 곳이 끝날 때마다. 땅 높이와 그 권역 도시의 도로는 모두 끝난 뒤 함께(따로 바뀌면 도로가 뜨거나 묻힘). 올리기에 실패한 것은 다음에 같은 명령을 돌리면 올라갑니다.
- **땅을 올리기 전에 앱 · 웹부터 배포**: 옛 앱은 이미 본 곳의 옛 땅을 저장해 두고 그 위에 새 도로를 얹습니다(2027-01-02 뒤 앱은 땅의 판을 보고 다시 받음).
- 로컬 목록보다 서버 목록이 기준입니다. 이 스크립트가 굽지 않은 로컬 전용 층은 목록에서 빠집니다(파일과 옛 목록 `.cache/manifest-backup` 은 남음).
- 일본 권역은 네모가 아니라 OSM 원본을 자른 선(`.poly`, `region_cells.py`)대로 굽습니다. 오가사와라 · 다이토 제도는 빠집니다.
- 도로 타일은 `regions.json` 의 `cities` 와 한국 도시 · 홍콩 · 싱가포르만. 나머지는 앱이 벡터 지도로 도로를 만듭니다. 도시나 큰 다리를 더하려면 `cities` 에 한 줄. 두 권역에 걸친 다리는 `"with": ["다른 권역"]`.
- 먼 산 고도의 물가(`far` · `coast` 단계, `fix-far-coast.py`)는 나라를 가리지 않는 한 파일. 지역 땅 높이가 정한 뭍 · 바다로 먼 거리 고도를 맞추고, 그 뒤 나라별 먼 산(`fardem`)을 다시 굽습니다.
- 한국 건물을 새로 구울 때만 `~/Downloads/download` 의 `AL_D010` 압축 파일이 있어야 합니다(`--kr-buildings`).
- 기록은 `.cache/update/update.log`. 점검은 `python3 tools/audit/verify-geo-update.py`.

## 4. Firebase로 테스트하기

### 방법 A: Firebase Hosting (`dist/web/geo/`)으로 빠르게 테스트
1. 위 1~3 빌더로 `dist/web/geo/`에 `.pmtiles` 3종과 통합 `manifest.json` 생성
2. `EXPO_PUBLIC_GEO_MANIFEST_URL=/geo/manifest.json npm run build:web` 후 `firebase deploy --only hosting:web-app --project p-plan`

### 방법 B: Firebase Storage 버킷에 업로드 (수백 MB 한국 전체 테스트)
1. `.pmtiles` 3종과 `manifest.json`을 Storage 버킷 `geo/` 폴더에 업로드
2. 버킷 CORS에 `GET`, `HEAD` 및 `Range`, `If-None-Match` 헤더 허용
3. `.env`에 `EXPO_PUBLIC_GEO_MANIFEST_URL=https://firebasestorage.googleapis.com/v0/b/<BUCKET>/o/geo%2Fmanifest.json?alt=media` 설정

추후 Cloudflare R2로 이전할 때는 파일만 복사하고 `EXPO_PUBLIC_GEO_MANIFEST_URL` 주소 한 줄만 바꾸면 됩니다.
