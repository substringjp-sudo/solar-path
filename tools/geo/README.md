# ForeScape 자체 지리·건물 타일(PMTiles) 테스트 가이드

앱은 `EXPO_PUBLIC_GEO_MANIFEST_URL` 환경변수에 `manifest.json` 주소를 지정하면 해당 권역의 `.pmtiles`를 HTTP Range 요청으로 먼저 읽고, 권역 밖이거나 실패하면 기존 OpenFreeMap / AWS Terrarium으로 자동 폴백합니다.

## 1. 샘플 PMTiles 생성 (서울 광화문·시청 테스트)

```bash
bash tools/geo/build-kr-sample-pmtiles.sh --demo dist/web/geo /geo
```

실제 국토정보(GIS건물통합정보 SHP)를 변환할 때는 `ogr2ogr`로 WGS84 GeoJSON으로 먼저 바꾼 뒤 같은 스크립트에 넣으면 됩니다.

```bash
ogr2ogr -f GeoJSON -t_srs EPSG:4326 seoul_buildings.geojson AL_D010_11_20260101.shp
bash tools/geo/build-kr-sample-pmtiles.sh seoul_buildings.geojson /tmp/forescape-geo-out
```

## 2. Firebase로 테스트하기

### 방법 A: Firebase Hosting (`dist/web/geo/`)으로 빠르게 테스트
1. 위 `--demo` 명령으로 `dist/web/geo/kr_buildings_v1.pmtiles`와 `dist/web/geo/manifest.json` 생성
2. `.env`에 `EXPO_PUBLIC_GEO_MANIFEST_URL=/geo/manifest.json` 추가 후 웹 빌드 및 배포

### 방법 B: Firebase Storage 버킷에 업로드 (수백 MB 한국 전체 테스트)
1. `kr_buildings_v1.pmtiles`와 `manifest.json`을 Storage 버킷 `geo/` 폴더에 업로드
2. 버킷 CORS에 `GET`, `HEAD` 및 `Range`, `If-None-Match` 헤더 허용
3. `.env`에 `EXPO_PUBLIC_GEO_MANIFEST_URL=https://firebasestorage.googleapis.com/v0/b/<BUCKET>/o/geo%2Fmanifest.json?alt=media` 설정

추후 Cloudflare R2로 이전할 때는 파일만 복사하고 `EXPO_PUBLIC_GEO_MANIFEST_URL` 주소 한 줄만 바꾸면 됩니다.
