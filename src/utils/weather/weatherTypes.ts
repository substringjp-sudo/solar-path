/** 날씨 자료 형(weather.ts 에서 분리) — 형만 있어 순환을 만들지 않습니다. */
import type { WeatherOrigin } from './weatherSource';

export type RegionKey =
  | 'aod550'
  | 'dust'
  | 'pm25'
  | 'pm10'
  | 'ozone'
  | 'no2'
  | 'visibility'
  | 'pblM'
  | 't2mC'
  | 'td2mC'
  | 'snowDepthCm'
  | 'precipitation'
  | 'rh1000'
  | 'rh975'
  | 'rh950'
  | 'rh925';
export interface CloudData {
  low: number;
  mid: number;
  high: number;
  /** 모델이 스스로 낸 총운량(%). `HourlyCloudData.total` 주석 참고. */
  total?: number;
  /** 다중 수치예보 모델(ECMWF·ICON) 간 1σ 운량 불일치(%p). 자료동화 배경오차 공분산(B_ens)에 사용. */
  spreadLow?: number;
  spreadMid?: number;
  spreadHigh?: number;
  /** 층별 실제 높이(km). 관측점에서만 채워집니다. */
  layerAltLowKm?: number;
  layerAltMidKm?: number;
  layerAltHighKm?: number;
  /** 저층 덱 밑면·윗면(km, 해발, §82). 관측점에서만. 저층이 비면 없음. */
  lowDeckBaseKm?: number;
  lowDeckTopKm?: number;
  /** 관측(METAR)으로 옮긴 저 · 중층 덱 목표 밑면(km, 해발) — 단면 덱과 장면 덱 밑면이 따름(`deckBaseObs`, 2026-12-18). */
  metarBaseKm?: { low?: number; mid?: number };
  /**
   * 그 시각의 기압면 단면(§93) — `PROFILE_LEVELS` 순서의 높이(m)·운량(%).
   * 관측점에서만. 산 위가 구름 속인지(`cloudProfile.cloudAround`)를 여기서 봅니다.
   */
  profileHeightM?: number[];
  profileCoverPct?: number[];
  /**
   * §135 열역학 입력 — 관측점에서만(`fetchThermoProfile`). 빈 칸·받지 못한 값은 NaN/undefined 이고
   * 아카이브(5일 넘은 과거)는 CAPE·결빙고도·기압면 기온·습도를 주지 않습니다. 소비자는 Number.isFinite 로 거릅니다.
   */
  t2mC?: number;
  td2mC?: number;
  capeJkg?: number;
  /** 대류 억제 에너지 CIN(J/kg, Open-Meteo convective_inhibition). 실효 CAPE 감쇠에 사용. */
  cinJkg?: number;
  freezingLevelM?: number;
  pblM?: number;
  /** 10 m 돌풍(km/h)·소나기 여부(날씨 코드 80~82·95~99 → 1, 그 밖 0; 보간값 0~1)·원본 WMO 날씨 코드 */
  gustKmh?: number;
  showers?: number;
  weatherCode?: number;
  /** `THERMO_TEMP_LEVELS` / `THERMO_RH_LEVELS` 순서의 기온(°C)·상대습도(%) */
  profileTempC?: number[];
  profileRhPct?: number[];
  distance: number;
  azimuthOffset: number;
  /** Surface visibility in meters. Only populated for the observer point. */
  visibility?: number;
  /** 공항 METAR 로 잰 주변 시정(m, 거리 · 시간 무게 평균) — 예보 시정과 달리 관측값. 있으면 박무 · 안개 두께를 이것으로 올림(liveScene). */
  visibilityObs?: number;
  /** 공항 METAR 시정의 거리 · 시간 신뢰도 무게(0~1). 1 에서 0 으로 서서히 줄어들며 예보 AOD 와 연속 보간됩니다. */
  visibilityObsWeight?: number;
  /** 주변 공항 시정이 모두 계기 상한(9999 / 6+ SM / CAVOK = '10km 이상 맑음')이면 true — 실제 10km 박무로 오인해 AOD 를 올리지 않도록 구분. */
  visibilityObsCapped?: boolean;
  /** 2 m relative humidity in percent. Only populated for the observer point. */
  humidity?: number;
  /** 해면기압(hPa, Open-Meteo `pressure_msl`). 관측점에서만. 기압센서 고도 보정용. */
  pressureMsl?: number;
  /**
   * 대기질(CAMS, Open-Meteo 대기질 API). 관측점에서만. 받지 못한 시각은 undefined — 지어내지 않습니다.
   * aod550: 에어로졸 광학두께(550nm, 무차원) · dust·pm25·pm10: 지표 농도(µg/m³).
   */
  aod550?: number;
  dust?: number;
  pm25?: number;
  pm10?: number;
  /** 지표 오존(O₃)·이산화질소(NO₂) 농도(µg/m³, CAMS). */
  ozone?: number;
  no2?: number;
  directNormalIrradiance?: number;
  /** 예보 전천 일사(GHI, W/m², 직전 한 시간 평균). 관측점에서만. */
  shortwaveRadiation?: number;
  /** §160 위성 관측 일사(W/m²). 관측점에서만, 관측이 있는 시각만. τ 는 이것이 있으면 이것으로(`pickDni`). */
  satDirectNormalIrradiance?: number;
  satShortwaveRadiation?: number;
  totalColumnWaterVapour?: number;
  precipitation?: number;
  /** 관측점 누적 적설량(cm). Open-Meteo snow_depth(m→cm) 및 시간별 강설·융설 수지 적분값. */
  snowDepthCm?: number;
  /**
   * 층별 바람 (km/h), **동/북 성분**. 관측점에서만 채워집니다.
   *
   * 방향이 아니라 성분으로 나르는 이유: 시간 보간이 선형이라 350°와 10°를
   * 각도로 섞으면 180°를 거쳐 반대로 돕니다. 성분은 그런 문제가 없고,
   * 약한 바람이 방향을 홱 바꿀 때도 자연스럽게 크기가 줄어듭니다.
   */
  windULow?: number;
  windVLow?: number;
  windUMid?: number;
  windVMid?: number;
  windUHigh?: number;
  windVHigh?: number;
  /** 다지점 × 고도별 공간 열역학 앵커(외곽 8점, 보간된 현시각 스냅샷). 관측점에서만 채워집니다. */
  spatialThermo?: SpatialThermoPoint[];
  /** 둘레 16곳의 대기질 · 시정 · 습도(그 시각). 관측점에서만. `regionalAir.ts`. */
  regionalAir?: RegionalAirPoint[];
}

/** 한 층의 바람. `bearingDeg` 는 기상 관례대로 **불어오는 쪽** 방위입니다. */
export interface LayerWind {
  speedKmh: number;
  bearingDeg: number;
}

export type LayerWinds = Record<'low' | 'mid' | 'high', LayerWind>;

export interface RawWeatherSnapshot {
  fetchedAt: number;
  latitude: number;
  longitude: number;
  targetDate: string;
  sourceUrl?: string;
  mainForecast?: any;
  winds?: any;
  airQuality?: any;
  thermo?: any;
}

export interface HourlyCloudData {
  time: string[];
  /** time[] pre-parsed to epoch ms; kept in sync with `time` so interpolation
   *  doesn't have to re-parse on every slider tick. */
  timeMs: number[];
  low: number[];
  mid: number[];
  high: number[];
  /**
   * 모델이 스스로 낸 **총운량**(%). 층을 합친 값이 아닙니다.
   *
   * 위성 관측과 견줘 보니 총량을 만드는 네 방식 중 이것이 가장 맞습니다(§60):
   * 모델 총량 τ오차 16.5 · 무작위 겹침 17.5 · 최대 겹침 19.1 ·
   * 앱의 `cloudWeight`(0.95/0.55/0.25 가중합) 24.3.
   */
  total?: number[];
  /** 다중 모델(ECMWF·ICON) 간 1σ 운량 불일치(%p). 관측점에서만 채워집니다. */
  spreadLow?: (number | null)[];
  spreadMid?: (number | null)[];
  spreadHigh?: (number | null)[];
  /** 층별 실제 높이(km). `LayerWindHourly.layerAltLowKm` 주석 참고. */
  layerAltLowKm?: number[];
  layerAltMidKm?: number[];
  layerAltHighKm?: number[];
  /** 저층 덱 밑면·윗면(km). `cloudProfile.lowDeck`. 빈 시각은 NaN/null. */
  lowDeckBaseKm?: number[];
  lowDeckTopKm?: number[];
  /** 기압면 단면 [면][시각] — `LayerWindHourly.profileHeightM` 주석 참고. */
  profileHeightM?: number[][];
  profileCoverPct?: number[][];
  /** §135 열역학 입력 [시각] / [면][시각] — `ThermoHourly` 주석 참고. */
  t2mC?: number[];
  td2mC?: number[];
  capeJkg?: number[];
  cinJkg?: number[];
  freezingLevelM?: number[];
  pblM?: number[];
  gustKmh?: number[];
  showers?: number[];
  weatherCode?: number[];
  profileTempC?: number[][];
  profileRhPct?: number[][];
  visibility?: number[];
  humidity?: number[];
  pressureMsl?: number[];
  /** 대기질(CAMS). 관측점에서만. 받지 못한 시각은 null. `CloudData.aod550` 주석 참고. */
  aod550?: (number | null)[];
  dust?: (number | null)[];
  pm25?: (number | null)[];
  pm10?: (number | null)[];
  ozone?: (number | null)[];
  no2?: (number | null)[];
  directNormalIrradiance?: number[];
  /** 예보 전천 일사(GHI, W/m², 직전 한 시간 평균). 관측점에서만. */
  shortwaveRadiation?: number[];
  /** §160 위성 **관측** 일사(W/m², 직전 한 시간 평균). 관측점에서만, 관측 없는 시각은 null. `satelliteIrradiance.ts`. */
  satDirectNormalIrradiance?: (number | null)[];
  satShortwaveRadiation?: (number | null)[];
  totalColumnWaterVapour?: number[];
  precipitation?: number[];
  /** 시간별 누적 적설량(cm). 관측점에서만 채워집니다. */
  snowDepthCm?: number[];
  /** 층별 바람의 동/북 성분 (km/h). 관측점에서만 채워집니다. */
  windULow?: number[];
  windVLow?: number[];
  windUMid?: number[];
  windVMid?: number[];
  windUHigh?: number[];
  windVHigh?: number[];
  /** 다지점 × 고도별 공간 열역학 앵커 시계열(외곽 8점). 관측점에서만 채워집니다. */
  spatialThermo?: SpatialThermoAnchorHourly[];
  /** 둘레 16곳의 대기질 · 시정 · 습도 시계열. 관측점에서만. */
  regionalAir?: RegionalAirAnchorHourly[];
}

export interface RegionalAirPoint { index: number; lat: number; lon: number; elevationM: number; v: Record<RegionKey, number> }
export interface RegionalAirAnchorHourly { index: number; lat: number; lon: number; elevationM: number; time: string[]; v: Record<RegionKey, number[]> }

export interface SpatialThermoPoint {
  xKm: number;
  yKm: number;
  t2mC: number;
  td2mC: number;
  t925C: number;
  t850C: number;
  t700C: number;
  t500C: number;
  rh925: number;
  rh850: number;
  rh700: number;
  rh500: number;
}

export interface SpatialThermoAnchorHourly {
  distance: number;
  azimuthOffset: number;
  xKm: number;
  yKm: number;
  time: string[];
  t2mC: number[];
  td2mC: number[];
  t925C: number[];
  t850C: number[];
  t700C: number[];
  t500C: number[];
  rh925: number[];
  rh850: number[];
  rh700: number[];
  rh500: number[];
}

export interface CloudPathData {
  distance: number;
  azimuthOffset: number;
  hourly: HourlyCloudData;
  source: 'standard' | 'ultra-short'; // 'standard' (Global/Open-Meteo), 'ultra-short' (Regional High-res/Nowcast)
  isFallback?: boolean;
  /** §163 자료원(RULER-source): forecast(past_days 포함)·historical·historical-icon·archive·archive-fallback·synthetic. 없으면 옛 캐시(legacy). */
  origin?: WeatherOrigin;
  /** Open-Meteo `utc_offset_seconds` (관측점 distance === 0 에만 채워짐). */
  utcOffsetSeconds?: number;
}

export interface LayerWindHourly {
  time: string[];
  windULow: number[]; windVLow: number[];
  windUMid: number[]; windVMid: number[];
  windUHigh: number[]; windVHigh: number[];
  /**
   * 예보 단면에서 뽑은 **층별 실제 높이**(km). 시각마다 다릅니다.
   *
   * 앱은 예전에 `{1.5, 4.5, 10.0}` 을 박아 썼습니다. 실기에서 상층운이
   * 9,652m 에 있는데 10,000m 에 그렸고, 같은 "상층운" 이 7,556m 이거나
   * 12,400m 여도 늘 10km 였습니다(§66.1). 구름이 없는 층은 예전 상수로
   * 물러납니다 — 그릴 것이 없으면 높이도 뜻이 없습니다.
   */
  layerAltLowKm?: number[];
  layerAltMidKm?: number[];
  layerAltHighKm?: number[];
  /** 저층 덱 밑면·윗면(km, 해발) — 운해의 윗면(§82). 빈 시각은 NaN. */
  lowDeckBaseKm?: number[];
  lowDeckTopKm?: number[];
  /**
   * 기압면 단면 그대로 — [면 (`PROFILE_LEVELS` 순서)][시각]. 높이(m)·운량(%).
   * 빈 칸은 NaN. 산 위 관측자가 구름 속인지는 관측 고도를 알아야 풀 수 있어서
   * (DEM 은 앱에서 옵니다) 요약하지 않고 통째로 싣습니다(§93).
   */
  profileHeightM?: number[][];
  profileCoverPct?: number[][];
  /**
   * 시정(m). 바람과 상관없지만 **여기 얹혀 옵니다.**
   *
   * 큰 팬 요청은 ecmwf+icon 을 쓰는데 둘 다 시정을 null 로 줍니다. 그것 하나
   * 때문에 큰 요청에 best_match 를 더하면 변수가 8→24 가 되어 호출 수가
   * 2.4배로 셉니다(Open-Meteo 는 변수 10개 초과분을 곱해 셉니다).
   * 이 요청은 관측점 1점 · 변수 6개라 하나 더 실어도 10 미만 — 공짜입니다.
   * 그리고 시정은 원래 **관측점에서만** 쓰입니다.
   */
  visibility?: number[];
}

export interface AirQualityHourly {
  time: string[];
  aod550: (number | null)[];
  dust: (number | null)[];
  pm25: (number | null)[];
  pm10: (number | null)[];
  ozone?: (number | null)[];
  no2?: (number | null)[];
}

export interface ThermoHourly {
  time: string[];
  /** 지상 2 m 기온·이슬점(°C) */
  t2mC: number[]; td2mC: number[];
  /** CAPE(J/kg) · CIN(J/kg) · 결빙고도(m, 해발) · 경계층 높이(m). 없으면 NaN. */
  capeJkg: number[]; cinJkg?: number[]; freezingLevelM: number[]; pblM: number[];
  /** 10 m 돌풍(km/h) · 소나기 여부(0/1) · 원본 WMO 날씨 코드. 없으면 NaN. */
  gustKmh: number[]; showers: number[]; weatherCode?: number[];
  /** 모델 적설 깊이(m, snow_depth) 및 시간당 신적설(cm, snowfall). 없으면 NaN. */
  snowDepthM?: number[]; snowfallCm?: number[];
  /** [면 (`THERMO_TEMP_LEVELS` 순서)][시각] 기온(°C) / [면 (`THERMO_RH_LEVELS` 순서)][시각] 상대습도(%). 빈 칸 NaN. */
  profileTempC: number[][];
  profileRhPct: number[][];
}
