/**
 * attributions.ts — 외부 API 데이터 출처, 천문·렌더링 알고리즘 크레딧, 오픈소스 라이브러리 라이선스 명세.
 * SettingsModal과 ATTRIBUTION.md의 단일 기준 데이터로 사용합니다.
 */

export interface AttributionEntry {
  name: string;
  meta: string;
  license: string;
  url: string;
}

export const API_DATA_ATTRIBUTIONS: readonly AttributionEntry[] = [
  {
    name: 'Open-Meteo API',
    meta: 'Weather, Cloud & Elevation',
    license: 'CC BY 4.0 (Free API: Non-Commercial Use)',
    url: 'https://open-meteo.com',
  },
  {
    name: 'Copernicus Atmosphere Monitoring Service (CAMS)',
    meta: 'Air quality via Open-Meteo',
    license: 'Contains modified Copernicus Atmosphere Monitoring Service information',
    url: 'https://atmosphere.copernicus.eu',
  },
  {
    name: 'MODIS Land Surface Albedo (WRF static data)',
    meta: 'Ground reflectance map',
    license: 'NASA MODIS · NCAR/UCAR WRF Preprocessing System (public data)',
    url: 'https://www2.mmm.ucar.edu/wrf/users/download/get_sources_wps_geog.html',
  },
  {
    name: 'OpenStreetMap & Overpass API',
    meta: 'Buildings, Roads & Water Masks',
    license: '© OpenStreetMap contributors (ODbL 1.0)',
    url: 'https://www.openstreetmap.org/copyright',
  },
  {
    name: 'OpenFreeMap',
    meta: 'Vector Map Tiles',
    license: '© OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors',
    url: 'https://openfreemap.org',
  },
  {
    name: 'Esri World Imagery',
    meta: 'Satellite Imagery Tiles',
    license: 'Powered by Esri · Sources: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    url: 'https://www.esri.com',
  },
  {
    name: 'ESA WorldCover 2021',
    meta: 'Global 10 m Land Cover (Natural Terrain, experimental)',
    license: '© ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium (CC BY 4.0)',
    url: 'https://esa-worldcover.org',
  },
  {
    name: 'AWS Open Data / Mapzen Terrarium DEM',
    meta: 'Global Elevation & Bathymetry Tiles',
    license: 'Public Domain / CC BY / ODbL (SRTM, GMTED, NED, ETOPO1)',
    url: 'https://registry.opendata.aws/terrain-tiles/',
  },
  {
    name: 'Mapterhorn · 国土地理院 (GSI Japan)',
    meta: 'Japan Bare-Earth Elevation',
    license: '© Mapterhorn · 国土地理院 基盤地図情報 数値標高モデル · 測量法に基づく国土地理院長承認（使用）R 8JHs 131',
    url: 'https://mapterhorn.com/attribution',
  },
  {
    name: '国土地理院最適化ベクトルタイル (GSI Japan)',
    meta: 'Japan Levee & Quay Shorelines (processed)',
    license: '出典：国土地理院最適化ベクトルタイル (PDL1.0) · 加工して作成',
    url: 'https://github.com/gsi-cyberjapan/optimal_bvmap',
  },
  {
    name: 'NASA Blue Marble & MODIS GIBS',
    meta: 'Seasonal Earth Albedo, Night Lights & Cloud Snapshots',
    license: 'NASA Earth Observatory (Public Domain)',
    url: 'https://visibleearth.nasa.gov',
  },
  {
    name: '기상청 API허브 · 천리안위성 2A호',
    meta: 'GEO-KOMPSAT-2A Surface Solar Radiation (Korea)',
    license: '출처: 기상청 (공공누리 제1유형)',
    url: 'https://apihub.kma.go.kr',
  },
  {
    name: '気象庁 (Japan Meteorological Agency) Himawari',
    meta: 'Himawari-9 Band 13 IR Brightness Temperature (Cloud Map, experimental)',
    license: '出典: 気象庁ホームページ (政府標準利用規約 準拠)',
    url: 'https://www.jma.go.jp/bosai/map.html#contents=himawari',
  },
  {
    name: 'NOAA Space Weather Prediction Center (SWPC)',
    meta: 'Planetary K-index (Aurora Forecast)',
    license: 'U.S. Government Public Domain',
    url: 'https://www.swpc.noaa.gov',
  },
  {
    name: 'AviationWeather.gov (METAR)',
    meta: 'Surface Weather Observations',
    license: 'NOAA / NWS Public Domain',
    url: 'https://aviationweather.gov',
  },
  {
    name: 'Google Maps Platform',
    meta: 'Map Picker SDK',
    license: 'Google Maps Terms of Service',
    url: 'https://developers.google.com/maps',
  },
  {
    name: 'OpenStreetMap Nominatim',
    meta: 'Web Reverse Geocoding',
    license: '© OpenStreetMap contributors (ODbL 1.0)',
    url: 'https://nominatim.openstreetmap.org',
  },
];

export const ALGORITHM_CREDITS: readonly AttributionEntry[] = [
  {
    name: 'Precomputed Atmospheric Scattering',
    meta: 'Eric Bruneton & Fabrice Neyret (2008 / 2017)',
    license: 'BSD-3-Clause Reference Model',
    url: 'https://ebruneton.github.io/precomputed_atmospheric_scattering/',
  },
  {
    name: 'Volumetric Cloud Rendering',
    meta: 'Christopher Kulla (Sony Pictures Imageworks) & ForeScape Native Engine',
    license: 'Algorithm Reference (Physically Based Sky & Clouds)',
    url: 'https://www.guerrilla-games.com/read/the-real-time-volumetric-cloudscapes-of-horizon-zero-dawn',
  },
  {
    name: 'Astronomical Algorithms',
    meta: 'Jean Meeus (2nd Ed.)',
    license: 'Solar, Lunar, Eclipse & Planetary Ephemeris Reference',
    url: 'https://www.willbell.com',
  },
  {
    name: 'Yale Bright Star Catalog (BSC5)',
    meta: 'Yale University Observatory',
    license: 'Public Domain',
    url: 'http://tdc-www.harvard.edu/catalogs/bsc5.html',
  },
];

export const OPEN_SOURCE_LICENSES: readonly AttributionEntry[] = [
  { name: 'React & React DOM', meta: 'v19.1.0', license: 'MIT', url: 'https://react.dev' },
  { name: 'React Native', meta: 'v0.81.5', license: 'MIT', url: 'https://reactnative.dev' },
  { name: 'React Native Web', meta: 'v0.21.2', license: 'MIT', url: 'https://necolas.github.io/react-native-web/' },
  { name: 'Expo SDK & Expo Modules', meta: 'v54.0.35', license: 'MIT', url: 'https://expo.dev' },
  { name: 'Three.js', meta: 'v0.185.1', license: 'MIT', url: 'https://threejs.org' },
  { name: 'postprocessing', meta: 'v6.39.5', license: 'Zlib', url: 'https://github.com/pmndrs/postprocessing' },
  { name: 'expo-three', meta: 'v8.0.0', license: 'MIT', url: 'https://github.com/expo/expo-three' },
  { name: '@shopify/react-native-skia', meta: 'v2.2.12', license: 'MIT', url: 'https://github.com/shopify/react-native-skia' },
  { name: 'd3-geo', meta: 'v3.1.1', license: 'ISC', url: 'https://d3js.org/d3-geo' },
  { name: 'topojson-client', meta: 'v3.1.0', license: 'ISC', url: 'https://github.com/topojson/topojson-client' },
  { name: 'fflate', meta: 'v0.8.3', license: 'MIT', url: 'https://github.com/101arrowz/fflate' },
  { name: 'SunCalc', meta: 'v1.9.0', license: 'BSD-2-Clause', url: 'https://github.com/mourner/suncalc' },
  { name: 'Zustand', meta: 'v5.0.3', license: 'MIT', url: 'https://zustand-demo.pmnd.rs' },
  { name: 'date-fns', meta: 'v4.1.0', license: 'MIT', url: 'https://date-fns.org' },
  { name: 'lucide-react-native', meta: 'v0.473.0', license: 'ISC', url: 'https://lucide.dev' },
  { name: 'qrcode-generator', meta: 'v2.0.4', license: 'MIT', url: 'https://github.com/kazuhikoarase/qrcode-generator' },
  { name: 'react-native-maps', meta: 'v1.20.1', license: 'MIT', url: 'https://github.com/react-native-maps/react-native-maps' },
  { name: 'react-native-svg', meta: 'v15.12.1', license: 'MIT', url: 'https://github.com/software-mansion/react-native-svg' },
  { name: 'react-native-webview', meta: 'v13.15.0', license: 'MIT', url: 'https://github.com/react-native-webview/react-native-webview' },
  { name: 'react-native-android-widget', meta: 'v0.21.0', license: 'MIT', url: 'https://github.com/sAleksovski/react-native-android-widget' },
  { name: '@react-native-async-storage/async-storage', meta: 'v2.2.0', license: 'MIT', url: 'https://github.com/react-native-async-storage/async-storage' },
  { name: '@react-native-community/datetimepicker', meta: 'v8.4.4', license: 'MIT', url: 'https://github.com/react-native-datetimepicker/datetimepicker' },
  { name: '@react-native-community/netinfo', meta: 'v11.4.1', license: 'MIT', url: 'https://github.com/react-native-netinfo/react-native-netinfo' },
  { name: 'expo-dynamic-app-icon', meta: 'v1.2.0', license: 'MIT', url: 'https://github.com/howincodes/expo-dynamic-app-icon' },
];
