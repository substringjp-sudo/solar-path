/**
 * wxTileDecoder.ts — WX1 바이너리 기상 타일 디코더 및 쌍선형 샘플러.
 *
 * tools/weather/build-wx-tiles.py 가 생성하는 리틀 엔디언 WX1 v1 포맷을 파싱합니다.
 * - gzip 압축 해제된 ArrayBuffer / Uint8Array 를 입력으로 받습니다 (Node/Web/RN 공용).
 * - 기존 HourlyCloudData / SpatialThermoField 어댑터에서 바로 쓸 수 있도록
 *   단일 시각 쌍선형 보간(sampleWxTile)과 시계열 추출(sampleWxPointSeries)을 제공합니다.
 */

export const WX_HEADER_BYTES = 32;
export const WX_DESC_BYTES = 16;

export const WX_FLAG_GZIP = 1 << 0;
export const WX_FLAG_MISSING_SENTINEL = 1 << 1;

export const WX_DTYPE = {
  UINT8: 0,
  INT16: 1,
  UINT16: 2,
} as const;
export type WxDtype = (typeof WX_DTYPE)[keyof typeof WX_DTYPE];

export const WX_TIER = {
  SFC: 0,
  THREED: 1,
  AQ: 2,
} as const;
export type WxTier = (typeof WX_TIER)[keyof typeof WX_TIER];

/** tools/weather/build-wx-tiles.py 의 VarSpec.var_id 와 1:1 일치. */
export const WX_VAR_ID = {
  // Tier 0: wx_sfc
  CLOUD_COVER: 1,
  CLOUD_COVER_LOW: 2,
  CLOUD_COVER_MID: 3,
  CLOUD_COVER_HIGH: 4,
  TEMPERATURE_2M: 5,
  DEW_POINT_2M: 6,
  VISIBILITY: 7,
  PRECIPITATION: 8,
  SNOWFALL: 9,
  SNOW_DEPTH: 10,
  BOUNDARY_LAYER_HEIGHT: 11,
  PRESSURE_MSL: 12,
  SHORTWAVE_RADIATION: 13,
  DIRECT_NORMAL_IRRADIANCE: 14,
  TOTAL_COLUMN_WATER_VAPOUR: 15,
  WIND_GUSTS_10M: 16,
  WEATHER_CODE: 17,

  // Tier 1: wx_3d
  WIND_U: 101,
  WIND_V: 102,
  PROFILE_CLOUD_COVER: 103,
  PROFILE_GEOPOTENTIAL_HEIGHT: 104,
  PROFILE_TEMPERATURE: 105,
  PROFILE_RELATIVE_HUMIDITY: 106,
  CAPE: 107,
  CIN: 108,
  FREEZING_LEVEL_HEIGHT: 109,

  // Tier 2: wx_aq
  AOD550: 201,
  DUST: 202,
  PM2_5: 203,
  PM10: 204,
  OZONE: 205,
  NO2: 206,
} as const;
export type WxVarId = (typeof WX_VAR_ID)[keyof typeof WX_VAR_ID];

export interface WxVarDesc {
  readonly varId: number;
  readonly dtype: WxDtype;
  readonly levelHpa: number;
  readonly scale: number;
  readonly offset: number;
  /** 디코딩된 뷰 (SoA: [hour][y][x]) */
  readonly data: Uint8Array | Int16Array | Uint16Array;
}

export interface WxTileHeader {
  readonly version: number;
  readonly tier: WxTier;
  readonly varCount: number;
  readonly hours: number;
  readonly nx: number;
  readonly ny: number;
  readonly latMin: number;
  readonly lonMin: number;
  readonly resDeg: number;
  readonly flags: number;
  readonly runEpochMin: number;
  readonly dayEpochDays: number;
}

export interface WxTile {
  readonly header: WxTileHeader;
  readonly vars: readonly WxVarDesc[];
  readonly varIndex: ReadonlyMap<string, WxVarDesc>;
}

const varKey = (varId: number, levelHpa: number): string => `${varId}:${levelHpa}`;

function dtypeByteSize(dtype: WxDtype): number {
  if (dtype === WX_DTYPE.UINT8) return 1;
  return 2;
}

function isMissingRaw(raw: number, dtype: WxDtype, useSentinel: boolean): boolean {
  if (!useSentinel) return false;
  if (dtype === WX_DTYPE.UINT8) return raw === 255;
  if (dtype === WX_DTYPE.INT16) return raw === -32768;
  return raw === 65535;
}

function readTypedCopy(
  bytes: Uint8Array,
  byteOffset: number,
  count: number,
  dtype: WxDtype,
): Uint8Array | Int16Array | Uint16Array {
  const byteLen = count * dtypeByteSize(dtype);
  const sliced = bytes.slice(byteOffset, byteOffset + byteLen);
  if (dtype === WX_DTYPE.UINT8) return sliced;
  if (dtype === WX_DTYPE.INT16) return new Int16Array(sliced.buffer, sliced.byteOffset, count);
  return new Uint16Array(sliced.buffer, sliced.byteOffset, count);
}

/**
 * WX1 바이너리(압축 해제됨)를 파싱합니다.
 * gzip 매직(0x1f 0x8b)이 그대로 들어오면 명시적 오류를 던집니다.
 */
export function decodeWxTile(input: ArrayBuffer | Uint8Array): WxTile {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    throw new Error('WX1: gzip 압축된 버퍼입니다. 먼저 압축을 해제한 뒤 decodeWxTile()을 호출하세요.');
  }
  if (bytes.byteLength < WX_HEADER_BYTES) {
    throw new Error(`WX1: 헤더가 너무 짧습니다 (${bytes.byteLength} bytes).`);
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    dv.getUint8(0) !== 0x57 || // W
    dv.getUint8(1) !== 0x58 || // X
    dv.getUint8(2) !== 0x31 || // 1
    dv.getUint8(3) !== 0x00
  ) {
    throw new Error('WX1: 잘못된 magic bytes 입니다.');
  }

  const version = dv.getUint8(4);
  if (version !== 1) {
    throw new Error(`WX1: 지원하지 않는 버전입니다 (${version}).`);
  }

  const header: WxTileHeader = {
    version,
    tier: dv.getUint8(5) as WxTier,
    varCount: dv.getUint8(6),
    hours: dv.getUint8(7),
    nx: dv.getUint16(8, true),
    ny: dv.getUint16(10, true),
    latMin: dv.getInt16(12, true) / 100,
    lonMin: dv.getInt16(14, true) / 100,
    resDeg: dv.getUint16(16, true) / 1000,
    flags: dv.getUint16(18, true),
    runEpochMin: dv.getUint32(20, true),
    dayEpochDays: dv.getUint32(24, true),
  };

  const descEnd = WX_HEADER_BYTES + header.varCount * WX_DESC_BYTES;
  if (bytes.byteLength < descEnd) {
    throw new Error(`WX1: 디스크립터 테이블이 잘렸습니다 (${bytes.byteLength} < ${descEnd}).`);
  }

  const gridCount = header.hours * header.nx * header.ny;
  let dataCursor = descEnd;
  const vars: WxVarDesc[] = [];
  const varIndex = new Map<string, WxVarDesc>();

  for (let i = 0; i < header.varCount; i++) {
    const off = WX_HEADER_BYTES + i * WX_DESC_BYTES;
    const varId = dv.getUint16(off, true);
    const dtype = dv.getUint8(off + 2) as WxDtype;
    const levelHpa = dv.getUint16(off + 4, true);
    const scale = dv.getFloat32(off + 8, true);
    const offset = dv.getFloat32(off + 12, true);
    const byteLen = gridCount * dtypeByteSize(dtype);
    if (dataCursor + byteLen > bytes.byteLength) {
      throw new Error(`WX1: 변수 ${varId}@${levelHpa} 데이터가 잘렸습니다.`);
    }
    const data = readTypedCopy(bytes, dataCursor, gridCount, dtype);
    dataCursor += byteLen;

    const desc: WxVarDesc = { varId, dtype, levelHpa, scale, offset, data };
    vars.push(desc);
    varIndex.set(varKey(varId, levelHpa), desc);
  }

  return { header, vars, varIndex };
}

export function getWxVar(tile: WxTile, varId: WxVarId | number, levelHpa = 0): WxVarDesc | undefined {
  return tile.varIndex.get(varKey(varId, levelHpa));
}

function readRealAt(
  v: WxVarDesc,
  idx: number,
  useSentinel: boolean,
): number {
  const raw = v.data[idx];
  if (isMissingRaw(raw, v.dtype, useSentinel)) return NaN;
  return raw * v.scale + v.offset;
}

/**
 * (lat, lon, hour) 위치의 값을 샘플링하여 반환합니다.
 * - 범주형 변수(WEATHER_CODE)는 평균하면 잘못된 코드가 되므로 최인접(nearest) 격자점을 반환합니다.
 * - 연속형 변수는 쌍선형 보간하며, 일부 꼭짓점이 결측이면 유효한 꼭짓점만으로 가중 평균합니다.
 * 타일 경계 밖은 가장자리 값으로 클램프됩니다.
 */
export function sampleWxTile(
  tile: WxTile,
  varId: WxVarId | number,
  lat: number,
  lon: number,
  hour: number,
  levelHpa = 0,
): number {
  const v = getWxVar(tile, varId, levelHpa);
  if (!v) return NaN;

  const { nx, ny, hours, latMin, lonMin, resDeg, flags } = tile.header;
  if (nx <= 0 || ny <= 0 || hours <= 0 || resDeg <= 0) return NaN;

  const h = Math.max(0, Math.min(hours - 1, Math.round(hour)));
  const fx = Math.max(0, Math.min(nx - 1, (lon - lonMin) / resDeg));
  const fy = Math.max(0, Math.min(ny - 1, (lat - latMin) / resDeg));

  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(nx - 1, x0 + 1);
  const y1 = Math.min(ny - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const base = h * nx * ny;
  const useSentinel = (flags & WX_FLAG_MISSING_SENTINEL) !== 0;

  const corners = [
    { val: readRealAt(v, base + y0 * nx + x0, useSentinel), w: (1 - tx) * (1 - ty) },
    { val: readRealAt(v, base + y0 * nx + x1, useSentinel), w: tx * (1 - ty) },
    { val: readRealAt(v, base + y1 * nx + x0, useSentinel), w: (1 - tx) * ty },
    { val: readRealAt(v, base + y1 * nx + x1, useSentinel), w: tx * ty },
  ];

  // 범주형 WMO 날씨 코드는 가중치가 가장 큰(최인접) 유효 격자점을 그대로 반환
  if (varId === WX_VAR_ID.WEATHER_CODE) {
    let bestVal = NaN;
    let bestW = -1;
    for (const c of corners) {
      if (Number.isFinite(c.val) && c.w > bestW) {
        bestW = c.w;
        bestVal = c.val;
      }
    }
    return bestVal;
  }

  let wSum = 0;
  let vSum = 0;
  for (const c of corners) {
    if (Number.isFinite(c.val) && c.w > 0) {
      wSum += c.w;
      vSum += c.val * c.w;
    }
  }
  return wSum > 0 ? vSum / wSum : NaN;
}

/**
 * 한 지점(lat, lon)의 전체 시간대(0..hours-1) 시계열을 Float32Array 로 반환합니다.
 */
export function sampleWxPointSeries(
  tile: WxTile,
  varId: WxVarId | number,
  lat: number,
  lon: number,
  levelHpa = 0,
): Float32Array {
  const { hours } = tile.header;
  const out = new Float32Array(hours);
  for (let h = 0; h < hours; h++) {
    out[h] = sampleWxTile(tile, varId, lat, lon, h, levelHpa);
  }
  return out;
}
