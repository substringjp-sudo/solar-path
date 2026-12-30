/**
 * wxTileAdapter.ts — 디코딩된 WX1 타일(sfc / 3d / aq)을 기존 앱 타입으로 변환하는 어댑터.
 *
 * liveScene.ts, satelliteCloud.ts, gpuWeatherSim.ts 등 기존 소비자를 건드리지 않고
 * WX1 2D 격자 타일을 CloudPathData[] / HourlyCloudData / SpatialThermoAnchorHourly /
 * RegionalAirAnchorHourly 모양으로 바로 공급합니다.
 */

import { OUTER_THERMO_ANCHORS } from './spatialThermoField';
import { REGION_ANCHORS } from './regionalAir';
import { calculateDestination } from './weatherGeo';
import { extractProfile, layerAltitudes, lowDeck } from './cloudProfile';
import {
  WX_VAR_ID,
  sampleWxPointSeries,
  type WxTile,
} from './wxTileDecoder';
import type {
  CloudPathData,
  HourlyCloudData,
  RegionKey,
  RegionalAirAnchorHourly,
  SpatialThermoAnchorHourly,
} from './weatherTypes';

const PROFILE_LEVELS = [1000, 975, 950, 925, 900, 850, 800, 750, 700, 600, 500, 400, 300, 250, 200] as const;
const THERMO_RH_LEVELS = [1000, 975, 950, 925, 900, 850, 800, 750, 700, 600, 500, 400, 300] as const;
const RING_DISTANCES_KM = [8, 28, 80, 180, 360] as const;
const RING_AZIMUTHS_OCT = [0, 45, 90, 135, 180, -135, -90, -45] as const;
const SHOWER_CODES = new Set([80, 81, 82, 85, 86, 95, 96, 99]);

export interface WxTileSet {
  readonly sfc: WxTile;
  readonly threed?: WxTile | null;
  readonly aq?: WxTile | null;
}

function buildUtcTimeAxis(dayEpochDays: number, hours: number): { time: string[]; timeMs: number[] } {
  const baseMs = dayEpochDays * 86_400_000;
  const time: string[] = new Array(hours);
  const timeMs: number[] = new Array(hours);
  for (let h = 0; h < hours; h++) {
    const ms = baseMs + h * 3_600_000;
    timeMs[h] = ms;
    time[h] = new Date(ms).toISOString().slice(0, 16);
  }
  return { time, timeMs };
}

const toNumArr = (src: Float32Array, fallback = NaN): number[] => {
  const out = new Array<number>(src.length);
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    out[i] = Number.isFinite(v) ? v : fallback;
  }
  return out;
};

const toNullableArr = (src: Float32Array): (number | null)[] => {
  const out = new Array<number | null>(src.length);
  for (let i = 0; i < src.length; i++) {
    const v = src[i];
    out[i] = Number.isFinite(v) ? v : null;
  }
  return out;
};

/** 기온·이슬점(°C) → 상대습도(%) Magnus 근사식 */
function rhFromTempDew(t2mC: number, td2mC: number): number {
  if (!Number.isFinite(t2mC) || !Number.isFinite(td2mC)) return NaN;
  return 100 * Math.min(1, Math.exp((17.625 * td2mC) / (243.04 + td2mC) - (17.625 * t2mC) / (243.04 + t2mC)));
}

function sampleCloudLayerAt(sfc: WxTile, lat: number, lon: number, time: string[], timeMs: number[]): HourlyCloudData {
  return {
    time,
    timeMs,
    low: toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.CLOUD_COVER_LOW, lat, lon), 0),
    mid: toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.CLOUD_COVER_MID, lat, lon), 0),
    high: toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.CLOUD_COVER_HIGH, lat, lon), 0),
    total: toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.CLOUD_COVER, lat, lon), 0),
  };
}

function buildSpatialThermoFromTiles(
  sfc: WxTile,
  threed: WxTile,
  lat: number,
  lon: number,
  time: string[],
): SpatialThermoAnchorHourly[] {
  return OUTER_THERMO_ANCHORS.map(a => {
    const dest = calculateDestination(lat, lon, a.distKm, a.azDeg);
    const rad = (a.azDeg * Math.PI) / 180;
    return {
      distance: a.distKm,
      azimuthOffset: a.azDeg,
      xKm: a.distKm * Math.sin(rad),
      yKm: a.distKm * Math.cos(rad),
      time,
      t2mC: toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.TEMPERATURE_2M, dest.latitude, dest.longitude)),
      td2mC: toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.DEW_POINT_2M, dest.latitude, dest.longitude)),
      t925C: toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_TEMPERATURE, dest.latitude, dest.longitude, 925)),
      t850C: toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_TEMPERATURE, dest.latitude, dest.longitude, 850)),
      t700C: toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_TEMPERATURE, dest.latitude, dest.longitude, 700)),
      t500C: toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_TEMPERATURE, dest.latitude, dest.longitude, 500)),
      rh925: toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_RELATIVE_HUMIDITY, dest.latitude, dest.longitude, 925)),
      rh850: toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_RELATIVE_HUMIDITY, dest.latitude, dest.longitude, 850)),
      rh700: toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_RELATIVE_HUMIDITY, dest.latitude, dest.longitude, 700)),
      rh500: toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_RELATIVE_HUMIDITY, dest.latitude, dest.longitude, 500)),
    };
  });
}

function buildRegionalAirFromTiles(
  sfc: WxTile,
  threed: WxTile | null | undefined,
  aq: WxTile | null | undefined,
  lat: number,
  lon: number,
  time: string[],
): RegionalAirAnchorHourly[] {
  const n = time.length;
  const emptyNan = () => new Array<number>(n).fill(NaN);
  return REGION_ANCHORS.map((a, index) => {
    const dest = calculateDestination(lat, lon, a.distKm, a.azDeg);
    const la = dest.latitude;
    const lo = dest.longitude;
    const snowM = sampleWxPointSeries(sfc, WX_VAR_ID.SNOW_DEPTH, la, lo);
    const snowDepthCm = new Array<number>(n);
    for (let i = 0; i < n; i++) snowDepthCm[i] = Number.isFinite(snowM[i]) ? snowM[i] * 100 : NaN;

    const v: Record<RegionKey, number[]> = {
      aod550: aq ? toNumArr(sampleWxPointSeries(aq, WX_VAR_ID.AOD550, la, lo)) : emptyNan(),
      dust: aq ? toNumArr(sampleWxPointSeries(aq, WX_VAR_ID.DUST, la, lo)) : emptyNan(),
      pm25: aq ? toNumArr(sampleWxPointSeries(aq, WX_VAR_ID.PM2_5, la, lo)) : emptyNan(),
      pm10: aq ? toNumArr(sampleWxPointSeries(aq, WX_VAR_ID.PM10, la, lo)) : emptyNan(),
      ozone: aq ? toNumArr(sampleWxPointSeries(aq, WX_VAR_ID.OZONE, la, lo)) : emptyNan(),
      no2: aq ? toNumArr(sampleWxPointSeries(aq, WX_VAR_ID.NO2, la, lo)) : emptyNan(),
      visibility: toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.VISIBILITY, la, lo)),
      pblM: toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.BOUNDARY_LAYER_HEIGHT, la, lo)),
      t2mC: toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.TEMPERATURE_2M, la, lo)),
      td2mC: toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.DEW_POINT_2M, la, lo)),
      snowDepthCm,
      precipitation: toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.PRECIPITATION, la, lo)),
      rh1000: threed ? toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_RELATIVE_HUMIDITY, la, lo, 1000)) : emptyNan(),
      rh975: threed ? toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_RELATIVE_HUMIDITY, la, lo, 975)) : emptyNan(),
      rh950: threed ? toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_RELATIVE_HUMIDITY, la, lo, 950)) : emptyNan(),
      rh925: threed ? toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_RELATIVE_HUMIDITY, la, lo, 925)) : emptyNan(),
    };
    return { index, lat: la, lon: lo, elevationM: 0, time, v };
  });
}

/**
 * 관측점(lat, lon) 기준 전체 HourlyCloudData 를 WX1 타일 세트에서 조립합니다.
 */
export function buildObserverHourlyFromWxTiles(
  tiles: WxTileSet,
  lat: number,
  lon: number,
): HourlyCloudData {
  const { sfc, threed, aq } = tiles;
  const { time, timeMs } = buildUtcTimeAxis(sfc.header.dayEpochDays, sfc.header.hours);
  const hourly = sampleCloudLayerAt(sfc, lat, lon, time, timeMs);

  const t2mC = toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.TEMPERATURE_2M, lat, lon));
  const td2mC = toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.DEW_POINT_2M, lat, lon));
  const snowM = sampleWxPointSeries(sfc, WX_VAR_ID.SNOW_DEPTH, lat, lon);
  const weatherCode = toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.WEATHER_CODE, lat, lon));

  hourly.t2mC = t2mC;
  hourly.td2mC = td2mC;
  hourly.humidity = t2mC.map((t, i) => rhFromTempDew(t, td2mC[i]));
  hourly.visibility = toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.VISIBILITY, lat, lon));
  hourly.precipitation = toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.PRECIPITATION, lat, lon));
  hourly.snowDepthCm = toNumArr(snowM).map(m => (Number.isFinite(m) ? m * 100 : NaN));
  hourly.pblM = toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.BOUNDARY_LAYER_HEIGHT, lat, lon));
  hourly.pressureMsl = toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.PRESSURE_MSL, lat, lon));
  hourly.shortwaveRadiation = toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.SHORTWAVE_RADIATION, lat, lon));
  hourly.directNormalIrradiance = toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.DIRECT_NORMAL_IRRADIANCE, lat, lon));
  hourly.totalColumnWaterVapour = toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.TOTAL_COLUMN_WATER_VAPOUR, lat, lon));
  hourly.gustKmh = toNumArr(sampleWxPointSeries(sfc, WX_VAR_ID.WIND_GUSTS_10M, lat, lon));
  hourly.weatherCode = weatherCode;
  hourly.showers = weatherCode.map(c => (Number.isFinite(c) ? (SHOWER_CODES.has(Math.round(c)) ? 1 : 0) : NaN));

  if (threed) {
    hourly.windULow = toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.WIND_U, lat, lon, 850), 0);
    hourly.windVLow = toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.WIND_V, lat, lon, 850), 0);
    hourly.windUMid = toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.WIND_U, lat, lon, 600), 0);
    hourly.windVMid = toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.WIND_V, lat, lon, 600), 0);
    hourly.windUHigh = toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.WIND_U, lat, lon, 250), 0);
    hourly.windVHigh = toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.WIND_V, lat, lon, 250), 0);

    hourly.capeJkg = toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.CAPE, lat, lon));
    hourly.cinJkg = toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.CIN, lat, lon));
    hourly.freezingLevelM = toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.FREEZING_LEVEL_HEIGHT, lat, lon));

    const profileHeightM = PROFILE_LEVELS.map(p =>
      toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_GEOPOTENTIAL_HEIGHT, lat, lon, p)),
    );
    const profileCoverPct = PROFILE_LEVELS.map(p =>
      toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_CLOUD_COVER, lat, lon, p)),
    );
    hourly.profileHeightM = profileHeightM;
    hourly.profileCoverPct = profileCoverPct;
    hourly.profileTempC = PROFILE_LEVELS.map(p =>
      toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_TEMPERATURE, lat, lon, p)),
    );
    hourly.profileRhPct = THERMO_RH_LEVELS.map(p =>
      toNumArr(sampleWxPointSeries(threed, WX_VAR_ID.PROFILE_RELATIVE_HUMIDITY, lat, lon, p)),
    );

    // 기압면 단면에서 층별 실제 높이·저층 덱 밑면/윗면 계산 (weather.ts 와 동일 규칙)
    const rawMap: Record<string, number[]> = {};
    PROFILE_LEVELS.forEach((p, idx) => {
      rawMap[`geopotential_height_${p}hPa`] = profileHeightM[idx];
      rawMap[`cloud_cover_${p}hPa`] = profileCoverPct[idx];
    });
    const lo: number[] = [];
    const mi: number[] = [];
    const hi: number[] = [];
    const db: number[] = [];
    const dt: number[] = [];
    for (let i = 0; i < time.length; i++) {
      const prof = extractProfile(rawMap, i);
      const alt = layerAltitudes(prof);
      lo.push(alt.lowKm);
      mi.push(alt.midKm);
      hi.push(alt.highKm);
      const deck = lowDeck(prof);
      db.push(deck ? deck.baseKm : NaN);
      dt.push(deck ? deck.topKm : NaN);
    }
    hourly.layerAltLowKm = lo;
    hourly.layerAltMidKm = mi;
    hourly.layerAltHighKm = hi;
    hourly.lowDeckBaseKm = db;
    hourly.lowDeckTopKm = dt;

    hourly.spatialThermo = buildSpatialThermoFromTiles(sfc, threed, lat, lon, time);
  }

  if (aq) {
    hourly.aod550 = toNullableArr(sampleWxPointSeries(aq, WX_VAR_ID.AOD550, lat, lon));
    hourly.dust = toNullableArr(sampleWxPointSeries(aq, WX_VAR_ID.DUST, lat, lon));
    hourly.pm25 = toNullableArr(sampleWxPointSeries(aq, WX_VAR_ID.PM2_5, lat, lon));
    hourly.pm10 = toNullableArr(sampleWxPointSeries(aq, WX_VAR_ID.PM10, lat, lon));
    hourly.ozone = toNullableArr(sampleWxPointSeries(aq, WX_VAR_ID.OZONE, lat, lon));
    hourly.no2 = toNullableArr(sampleWxPointSeries(aq, WX_VAR_ID.NO2, lat, lon));
  }

  if (aq || threed) {
    hourly.regionalAir = buildRegionalAirFromTiles(sfc, threed, aq, lat, lon, time);
  }

  return hourly;
}

/**
 * fetchDayWeatherRing() 과 동일한 출력 구조(CloudPathData[])를 WX1 타일 세트에서 생성합니다.
 * 기존 체스판 근사 보간 대신 2D sfc 타일 격자를 직접 쌍선형 샘플링합니다.
 */
export function buildWeatherRingFromWxTiles(
  tiles: WxTileSet,
  lat: number,
  lon: number,
): CloudPathData[] {
  const { sfc } = tiles;
  const { time, timeMs } = buildUtcTimeAxis(sfc.header.dayEpochDays, sfc.header.hours);
  const out: CloudPathData[] = [
    {
      distance: 0,
      azimuthOffset: 0,
      hourly: buildObserverHourlyFromWxTiles(tiles, lat, lon),
      source: 'standard',
      // utcOffsetSeconds 는 넣지 않습니다 — 타일은 관측지 시간대를 모릅니다(0 을 넣으면 앱 시계가 UTC 가 됨).
    },
  ];

  for (const distKm of RING_DISTANCES_KM) {
    for (const azDeg of RING_AZIMUTHS_OCT) {
      const dest = calculateDestination(lat, lon, distKm, azDeg);
      out.push({
        distance: distKm,
        azimuthOffset: azDeg,
        hourly: sampleCloudLayerAt(sfc, dest.latitude, dest.longitude, time, timeMs),
        source: 'standard',
      });
    }
  }

  for (const p of out.filter(item => item.azimuthOffset === 180)) {
    out.push({ ...p, azimuthOffset: -180 });
  }
  return out;
}
