# ForeScape 자체 지리·건물·지형 타일(PMTiles) 테스트 가이드

앱은 `EXPO_PUBLIC_GEO_MANIFEST_URL` 환경변수에 `manifest.json` 주소를 지정하면 해당 권역의 `.pmtiles`를 HTTP Range 요청으로 먼저 읽고, 권역 밖이거나 실패하면 기존 OpenFreeMap / AWS Terrarium으로 자동 폴백합니다.

## 1. 건물 MVT PMTiles 생성 (서울 광화문·시청 테스트)

```bash
bash tools/geo/build-kr-sample-pmtiles.sh --demo dist/web/geo /geo
```

실제 국토정보(GIS건물통합정보 SHP)를 변환할 때는 `ogr2ogr`로 WGS84 GeoJSON으로 먼저 바꾼 뒤 같은 스크립트에 넣으면 됩니다.

```bash
ogr2ogr -f GeoJSON -t_srs EPSG:4326 seoul_buildings.geojson AL_D010_11_20260101.shp
bash tools/geo/build-kr-sample-pmtiles.sh seoul_buildings.geojson /tmp/forescape-geo-out
```

## 2. 지형 DEM PMTiles 생성 (Terrarium PNG, 순수 Python)

외부 CLI나 pip 패키지 없이 `python3` 표준 라이브러리만으로 256×256 Terrarium RGB PNG 타일을 PMTiles v3로 패킹하고 `manifest.json`에 `kind: "dem"` 레이어를 자동 병합합니다.

- 오프라인 데모 지형(서울 남산·북한산·관악산, z=12~13):
```bash
python3 tools/geo/build-kr-dem-pmtiles.py --demo --out dist/web/geo
```

- 실제 Copernicus GLO-30 (30m Float32) 자동 다운로드 후 서울/수도권 빌드:
```bash
python3 tools/geo/build-kr-dem-pmtiles.py --copernicus --region seoul --min-zoom 12 --max-zoom 13 --out dist/web/geo
```

- 로컬 GeoTIFF(국토지리정보원 5m/10m EPSG:4326 변환본 등) 직접 변환:
```bash
python3 tools/geo/build-kr-dem-pmtiles.py --geotiff my_dem.tif --min-zoom 12 --max-zoom 14 --out dist/web/geo
```

광역 바다 수심 판정(`z <= 10`)은 기존 AWS Terrarium으로 자동 폴백되도록 `min-zoom >= 11`을 권장합니다.

## 3. Firebase로 테스트하기

### 방법 A: Firebase Hosting (`dist/web/geo/`)으로 빠르게 테스트
1. 위 건물/지형 빌더로 `dist/web/geo/`에 `.pmtiles`와 `manifest.json` 생성
2. `EXPO_PUBLIC_GEO_MANIFEST_URL=/geo/manifest.json npm run build:web` 후 `firebase deploy --only hosting:web-app --project p-plan`

### 방법 B: Firebase Storage 버킷에 업로드 (수백 MB 한국 전체 테스트)
1. `.pmtiles`와 `manifest.json`을 Storage 버킷 `geo/` 폴더에 업로드
2. 버킷 CORS에 `GET`, `HEAD` 및 `Range`, `If-None-Match` 헤더 허용
3. `.env`에 `EXPO_PUBLIC_GEO_MANIFEST_URL=https://firebasestorage.googleapis.com/v0/b/<BUCKET>/o/geo%2Fmanifest.json?alt=media` 설정

추후 Cloudflare R2로 이전할 때는 파일만 복사하고 `EXPO_PUBLIC_GEO_MANIFEST_URL` 주소 한 줄만 바꾸면 됩니다.
