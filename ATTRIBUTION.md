# Attribution & Open Source Licenses

이 애플리케이션은 오픈소스 소프트웨어와 공공 데이터를 활용하여 제작되었습니다. 서비스의 제공에 기여해주신 데이터 공급사와 개발진분들께 감사드립니다.

---

## 1. 외부 API 및 지리·기상 데이터 출처 고지 (Data Attribution)

### OpenStreetMap (Overpass / Vector & Building Data)
* **제공 데이터**: 건물 형상·높이, 수역, 도로 및 지명 데이터
* **라이선스 및 준수**:
  * **Open Database License (ODbL 1.0)** 하에 제공됩니다.
  * 출처 표기: "© OpenStreetMap contributors ([openstreetmap.org/copyright](https://www.openstreetmap.org/copyright))"

### Open-Meteo API
* **제공 데이터**: 기상 예측 데이터(Cloud Cover, Visibility, Humidity, Precipitation), 대기질 및 디지털 지형 표고 프로파일 데이터(Elevation profile)
* **라이선스 및 준수**: 
  * Open-Meteo API 데이터는 **Creative Commons Attribution 4.0 International (CC BY 4.0)** 라이선스([open-meteo.com/en/licence](https://open-meteo.com/en/licence)) 하에 제공됩니다.
  * 무료 API 엔드포인트(`api.open-meteo.com`)는 Open-Meteo 이용 약관([open-meteo.com/en/terms](https://open-meteo.com/en/terms))의 **비상업적 이용(Non-Commercial Use)** 및 공정 사용 정책(Fair Use)을 준수하여 사용합니다. (상업적 배포 시 유료 플랜 전환 필요)
  * 출처 표기: "Weather and elevation data provided by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0)"

### Google Maps API (Google Maps Platform)
* **제공 데이터**: 지도 시각화 뷰포트 SDK 및 위치 기반 주소 지정(Geocoding) 서비스
* **라이선스 및 준수**:
  * Google Maps Platform 이용 약관(Terms of Service)을 준수합니다.
  * 본 앱 내의 지도 오버레이 및 상호작용은 Google Maps SDK를 통해 합법적으로 로드 및 표기됩니다.
  * 출처 표기: "Map tiles and geocoding services provided by Google"

### Esri World Imagery
* **제공 데이터**: 위성 영상 타일 (지형 및 해안선 시각화)
* **라이선스 및 준수**: Esri Master License Agreement / ArcGIS Online 이용 약관을 준수합니다. (Sources: Esri, Maxar, Earthstar Geographics, and the GIS User Community)

### OpenFreeMap
* **제공 데이터**: 오픈 벡터 지도 타일
* **라이선스 및 준수**: OpenFreeMap ([openfreemap.org](https://openfreemap.org/)) 및 OpenStreetMap 데이터(ODbL) 출처 표기 규정을 준수합니다.

### AWS / Mapzen Terrarium Terrain Tiles
* **제공 데이터**: 디지털 표고 모델(DEM) 지형 타일
* **라이선스 및 준수**: AWS Open Data Registry의 Terrain Tiles (Mapzen / Tilezen 및 원천 DEM 데이터셋별 라이선스 준수)

### NASA Blue Marble / GIBS
* **제공 데이터**: 전 지구 위성 배경 영상 및 지구 관측 타일(GIBS)
* **라이선스 및 준수**: NASA Open Data Policy (Public Domain, 출처: NASA Earth Observatory / NASA GIBS)

### NOAA SWPC (Space Weather Prediction Center)
* **제공 데이터**: 지자기(Kp 지수) 및 오로라 예보 데이터
* **라이선스 및 준수**: 미국 연방정부 공공 데이터 (U.S. Government Public Domain, NOAA/SWPC)

### AviationWeather.gov (METAR)
* **제공 데이터**: 공항 실시간 기상 관측 전문(METAR)
* **라이선스 및 준수**: 미국 국립기상청 항공기상센터 공공 데이터 (NOAA/NWS Aviation Weather Center, Public Domain)

### Copernicus Atmosphere Monitoring Service (CAMS)
* **제공 데이터**: 대기 에어로졸(AOD) 및 대기질 분석·예보 데이터
* **라이선스 및 준수**: Copernicus License 준수 ("Generated using Copernicus Atmosphere Monitoring Service information")

### BigDataCloud
* **제공 데이터**: 좌표 기반 역지오코딩(Reverse Geocoding) 행정구역 정보
* **라이선스 및 준수**: BigDataCloud API 이용 약관 준수

---

## 2. 사용 중인 주요 오픈소스 소프트웨어 명세 (Licenses)

### Core Frameworks
* **React** (v19.1.0)
  * License: MIT License
  * Project: [https://react.dev](https://react.dev)
* **React Native** (v0.81.5)
  * License: MIT License
  * Project: [https://reactnative.dev](https://reactnative.dev)
* **Expo SDK** (v54.0.35)
  * License: MIT License
  * Project: [https://expo.dev](https://expo.dev)

### UI & Icons
* **Lucide React Native** (v0.473.0)
  * License: ISC License
  * Project: [https://lucide.dev](https://lucide.dev)
* **@shopify/react-native-skia** (v2.2.12)
  * License: MIT License
  * Project: [https://github.com/shopify/react-native-skia](https://github.com/shopify/react-native-skia)

### State Management & Utilities
* **Zustand** (v5.0.3)
  * License: MIT License
  * Project: [https://github.com/pmndrs/zustand](https://github.com/pmndrs/zustand)
* **SunCalc** (v1.9.0)
  * License: BSD-2-Clause License
  * Project: [https://github.com/mourner/suncalc](https://github.com/mourner/suncalc)
* **Date-fns** (v4.1.0)
  * License: MIT License
  * Project: [https://date-fns.org](https://date-fns.org)
