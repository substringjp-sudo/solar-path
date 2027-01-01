# Attribution & Open Source Licenses

**ForeScape**는 오픈소스 소프트웨어, 공공 데이터, 학술 대기·천문 모델을 활용하여 제작되었습니다. 기여해주신 모든 데이터 공급사와 오픈소스 개발자분들께 감사드립니다.

## 1. 외부 API 및 공공 데이터 출처 고지 (API & Data Attribution)

### Open-Meteo API
* **제공 데이터**: 기상 예측 데이터(운량, 시정, 습도, 강수, 대기 프로파일), 대기질, 고도 데이터
* **라이선스 및 준수**: 데이터 자체는 Creative Commons Attribution 4.0 International (**CC BY 4.0**) 라이선스로 제공되며, 무료 API는 비상업적 용도 및 공정 사용 정책을 준수해야 합니다(상업화 시 Commercial Plan 계약 필요)
* **출처**: Weather and elevation data provided by [Open-Meteo.com](https://open-meteo.com/)

### Copernicus Atmosphere Monitoring Service (CAMS)
* **제공 데이터**: Open-Meteo 경유 대기질(에어로졸·미세먼지) 데이터
* **출처**: Contains modified Copernicus Atmosphere Monitoring Service information ([atmosphere.copernicus.eu](https://atmosphere.copernicus.eu))

### 기상청 API허브 · 천리안위성 2A호
* **제공 데이터**: 지면 하향 단파복사(한국 일사량)
* **출처**: 기상청, 공공누리 제1유형 ([apihub.kma.go.kr](https://apihub.kma.go.kr))

### MODIS Land Surface Albedo (WRF static data)
* **제공 데이터**: 땅 반사율 · 적설 반사율 · 녹지 비율(가공해 `assets/ground/albedo_v1.bin` 으로 포함)
* **출처**: NASA MODIS, NCAR/UCAR WRF Preprocessing System ([www2.mmm.ucar.edu](https://www2.mmm.ucar.edu/wrf/users/download/get_sources_wps_geog.html))

### OpenStreetMap & Overpass API
* **제공 데이터**: 주변 건물 외곽선·높이, 수역(강·호수·해안선) 마스크 데이터
* **라이선스**: Open Database License (**ODbL 1.0**)
* **출처**: © OpenStreetMap contributors ([openstreetmap.org/copyright](https://www.openstreetmap.org/copyright))

### OpenFreeMap
* **제공 데이터**: 벡터 지도 타일(MVT)
* **출처**: © OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors ([openfreemap.org](https://openfreemap.org))

### Esri World Imagery
* **제공 데이터**: 위성 브릿지 고해상도 위성 타일 영상
* **출처**: Powered by Esri · Sources: Esri, Maxar, Earthstar Geographics, and the GIS User Community ([esri.com](https://www.esri.com))

### ESA WorldCover 2021
* **제공 데이터**: 자연 지형(실험) 10 m 토지 피복 지도
* **라이선스**: Creative Commons Attribution 4.0 International (**CC BY 4.0**)
* **출처**: © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium ([esa-worldcover.org](https://esa-worldcover.org))

### Mapterhorn · 国土地理院 (GSI Japan)
* **제공 데이터**: 일본의 건물 · 나무를 뺀 땅 높이(1 · 5 · 10 m 수치표고모형을 묶은 것)
* **출처**: © [Mapterhorn](https://mapterhorn.com/attribution) · 国土地理院 基盤地図情報 数値標高モデル · 測量法に基づく国土地理院長承認（使用）R 8JHs 131

### AWS Open Data / Mapzen Terrarium DEM
* **제공 데이터**: 전 지구 및 지역 지형 고도(DEM)·해저 수심 타일
* **출처**: Public Domain / CC BY / ODbL (SRTM, GMTED, NED, ETOPO1) via [AWS Registry of Open Data](https://registry.opendata.aws/terrain-tiles/)

### NASA Blue Marble Next Generation & MODIS GIBS
* **제공 데이터**: 우주 모드 월별 지표 알베도, 야간 불빛, 구름 스냅샷
* **출처**: NASA Earth Observatory (Public Domain, [visibleearth.nasa.gov](https://visibleearth.nasa.gov))

### NOAA Space Weather Prediction Center (SWPC)
* **제공 데이터**: 지구 자기장 Kp 지수(오로라 예보)
* **출처**: U.S. Government Public Domain ([swpc.noaa.gov](https://www.swpc.noaa.gov))

### AviationWeather.gov (METAR)
* **제공 데이터**: 공항 지상 기상 관측(METAR)
* **출처**: NOAA / NWS Public Domain ([aviationweather.gov](https://aviationweather.gov))

### Google Maps Platform
* **제공 데이터**: 장소 선택 지도 SDK
* **라이선스**: Google Maps Terms of Service ([developers.google.com/maps](https://developers.google.com/maps))

### BigDataCloud Reverse Geocoding
* **제공 데이터**: 웹 환경 클라이언트 역지오코딩
* **출처**: [BigDataCloud Free Client API](https://www.bigdatacloud.com)

## 2. 대기 · 천문 알고리즘 및 카탈로그 크레딧 (Algorithms & Catalogs)

* **Precomputed Atmospheric Scattering** — Eric Bruneton & Fabrice Neyret (2008 / 2017, BSD-3-Clause Reference Model)
* **Volumetric Clouds & Atmosphere** — Takram Geospatial (`@takram/three-atmosphere`, `@takram/three-clouds`, MIT) & Christopher Kulla (Sony Pictures Imageworks)
* **Astronomical Algorithms** — Jean Meeus (*Astronomical Algorithms*, 2nd Ed.)
* **Yale Bright Star Catalog (BSC5)** — Yale University Observatory (Public Domain)

## 3. 오픈소스 소프트웨어 라이선스 (Open Source Licenses)

### Core Frameworks
* **React & React DOM** (v19.1.0) — MIT — [https://react.dev](https://react.dev)
* **React Native** (v0.81.5) — MIT — [https://reactnative.dev](https://reactnative.dev)
* **React Native Web** (v0.21.2) — MIT — [https://necolas.github.io/react-native-web/](https://necolas.github.io/react-native-web/)
* **Expo SDK & Expo Modules** (v54.0.35; `expo-gl`, `expo-camera`, `expo-location`, `expo-sensors`, `expo-file-system`, `expo-notifications`, `expo-media-library`, `expo-updates`, `expo-blur`, `expo-haptics`, `expo-battery`, `expo-brightness`, `expo-clipboard`, `expo-constants`, `expo-image-manipulator`, `expo-keep-awake`, `expo-splash-screen`) — MIT — [https://expo.dev](https://expo.dev)

### 3D Rendering, Shaders & Graphics
* **Three.js** (v0.185.1) — MIT — [https://threejs.org](https://threejs.org)
* **@takram/three-atmosphere** (v0.19.1) — MIT — [https://github.com/takram-design-engineering/three-geospatial](https://github.com/takram-design-engineering/three-geospatial)
* **@takram/three-clouds** (v0.7.6) — MIT — [https://github.com/takram-design-engineering/three-geospatial](https://github.com/takram-design-engineering/three-geospatial)
* **@takram/three-geospatial** (v0.9.1) — MIT — [https://github.com/takram-design-engineering/three-geospatial](https://github.com/takram-design-engineering/three-geospatial)
* **postprocessing** (v6.39.5) — Zlib — [https://github.com/pmndrs/postprocessing](https://github.com/pmndrs/postprocessing)
* **expo-three** (v8.0.0) — MIT — [https://github.com/expo/expo-three](https://github.com/expo/expo-three)
* **@shopify/react-native-skia** (v2.2.12) — MIT — [https://github.com/shopify/react-native-skia](https://github.com/shopify/react-native-skia)

### Maps, Geospatial, Compression & Astronomy
* **d3-geo** (v3.1.1) — ISC — [https://d3js.org/d3-geo](https://d3js.org/d3-geo)
* **topojson-client** (v3.1.0) — ISC — [https://github.com/topojson/topojson-client](https://github.com/topojson/topojson-client)
* **fflate** (v0.8.3) — MIT — [https://github.com/101arrowz/fflate](https://github.com/101arrowz/fflate)
* **SunCalc** (v1.9.0) — BSD-2-Clause — [https://github.com/mourner/suncalc](https://github.com/mourner/suncalc)
* **react-native-maps** (v1.20.1) — MIT — [https://github.com/react-native-maps/react-native-maps](https://github.com/react-native-maps/react-native-maps)

### UI, State & Utilities
* **Zustand** (v5.0.3) — MIT — [https://zustand-demo.pmnd.rs](https://zustand-demo.pmnd.rs)
* **date-fns** (v4.1.0) — MIT — [https://date-fns.org](https://date-fns.org)
* **lucide-react-native** (v0.473.0) — ISC — [https://lucide.dev](https://lucide.dev)
* **qrcode-generator** (v2.0.4) — MIT — [https://github.com/kazuhikoarase/qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)
* **react-native-svg** (v15.12.1) — MIT — [https://github.com/software-mansion/react-native-svg](https://github.com/software-mansion/react-native-svg)
* **react-native-webview** (v13.15.0) — MIT — [https://github.com/react-native-webview/react-native-webview](https://github.com/react-native-webview/react-native-webview)
* **react-native-android-widget** (v0.21.0) — MIT — [https://github.com/sAleksovski/react-native-android-widget](https://github.com/sAleksovski/react-native-android-widget)
* **@react-native-async-storage/async-storage** (v2.2.0) — MIT — [https://github.com/react-native-async-storage/async-storage](https://github.com/react-native-async-storage/async-storage)
* **@react-native-community/datetimepicker** (v8.4.4) — MIT — [https://github.com/react-native-datetimepicker/datetimepicker](https://github.com/react-native-datetimepicker/datetimepicker)
* **@react-native-community/netinfo** (v11.4.1) — MIT — [https://github.com/react-native-netinfo/react-native-netinfo](https://github.com/react-native-netinfo/react-native-netinfo)
* **expo-dynamic-app-icon** (v1.2.0) — MIT — [https://github.com/howincodes/expo-dynamic-app-icon](https://github.com/howincodes/expo-dynamic-app-icon)
