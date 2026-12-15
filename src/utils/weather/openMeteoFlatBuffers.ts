/**
 * Zero-dependency Open-Meteo FlatBuffers (`&format=flatbuffers`) binary decoder.
 *
 * Open-Meteo v1 API endpoints (`forecast`, `historical-forecast`, `archive`, `air-quality`)
 * return a stream of size-prefixed FlatBuffers `WeatherApiResponse` messages when
 * `&format=flatbuffers` is appended.
 *
 * Schema reference (`open-meteo/sdk` `flatbuffers/weather_api.fbs`):
 * - `WeatherApiResponse` vtable offsets:
 *     4: latitude (float32)
 *     6: longitude (float32)
 *     8: elevation (float32)
 *    10: generation_time_milliseconds (float32)
 *    12: location_id (int64)
 *    14: model (uint8)
 *    16: utc_offset_seconds (int32)
 *    26: hourly (VariablesWithTime table)
 * - `VariablesWithTime` vtable offsets:
 *     4: time (int64, UTC Unix seconds)
 *     6: time_end (int64, UTC Unix seconds, exclusive)
 *     8: interval (int32, seconds)
 *    10: variables ([VariableWithValues] vector)
 * - `VariableWithValues` vtable offsets:
 *     4: variable (uint8)
 *     6: unit (uint8)
 *     8: value (float32)
 *    10: values ([float32] vector, NaN = missing)
 *
 * Advantages over JSON:
 * - ~50–65% smaller wire payload (binary float32 instead of ASCII text + repeated keys)
 * - Zero `JSON.parse` overhead
 * - Multi-model blending (`ecmwf_ifs025` + `icon_seamless`) happens directly on
 *   `Float32Array` buffers without allocating intermediate model-suffixed objects.
 *
 * Works identically in React Native (Hermes), Web, and Node without external packages.
 */

export const FLATBUFFERS_FORMAT_PARAM = '&format=flatbuffers';

const SPREAD_VARS = new Set([
  'cloud_cover',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
]);

export interface DecodedOpenMeteoLocation {
  latitude: number;
  longitude: number;
  elevation: number;
  utc_offset_seconds: number;
  hourly: Record<string, any>;
}

interface RawFlatLocationModel {
  latitude: number;
  longitude: number;
  elevation: number;
  locationId: number;
  model: number;
  utcOffsetSeconds: number;
  timeStartSec: number;
  timeEndSec: number;
  intervalSec: number;
  variables: (Float32Array | null)[];
}

// ── Low-level FlatBuffers table readers (little-endian, no BigInt required) ──

function fbFieldPos(dv: DataView, tablePos: number, voffset: number): number {
  const vtableRel = dv.getInt32(tablePos, true);
  const vtablePos = tablePos - vtableRel;
  const vtableLen = dv.getUint16(vtablePos, true);
  if (voffset >= vtableLen) return 0;
  const rel = dv.getUint16(vtablePos + voffset, true);
  return rel !== 0 ? tablePos + rel : 0;
}

function fbReadFloat32(dv: DataView, tablePos: number, voffset: number, fallback = 0): number {
  const p = fbFieldPos(dv, tablePos, voffset);
  return p !== 0 ? dv.getFloat32(p, true) : fallback;
}

function fbReadInt32(dv: DataView, tablePos: number, voffset: number, fallback = 0): number {
  const p = fbFieldPos(dv, tablePos, voffset);
  return p !== 0 ? dv.getInt32(p, true) : fallback;
}

function fbReadUint8(dv: DataView, tablePos: number, voffset: number, fallback = 0): number {
  const p = fbFieldPos(dv, tablePos, voffset);
  return p !== 0 ? dv.getUint8(p) : fallback;
}

/**
 * Reads a signed 64-bit integer as a JS number (exact up to 2^53 - 1, safe for Unix timestamps and location IDs).
 * Avoids `DataView.getBigInt64` for broad Hermes/older JS engine compatibility.
 */
function fbReadInt64AsNumber(dv: DataView, tablePos: number, voffset: number, fallback = 0): number {
  const p = fbFieldPos(dv, tablePos, voffset);
  if (p === 0) return fallback;
  const lo = dv.getUint32(p, true);
  const hi = dv.getInt32(p + 4, true);
  return hi * 4294967296 + lo;
}

function fbReadTablePos(dv: DataView, tablePos: number, voffset: number): number {
  const p = fbFieldPos(dv, tablePos, voffset);
  return p !== 0 ? p + dv.getUint32(p, true) : 0;
}

function fbReadFloat32Vector(bytes: Uint8Array, dv: DataView, tablePos: number, voffset: number): Float32Array | null {
  const p = fbFieldPos(dv, tablePos, voffset);
  if (p === 0) return null;
  const vecPos = p + dv.getUint32(p, true);
  const len = dv.getUint32(vecPos, true);
  if (len === 0) return new Float32Array(0);
  const dataOffset = vecPos + 4;
  const byteOffset = bytes.byteOffset + dataOffset;
  if (dataOffset + len * 4 > bytes.byteLength) return null;
  // Zero-copy view when 4-byte aligned (standard for FlatBuffers float vectors on LE platforms)
  if ((byteOffset & 3) === 0) {
    return new Float32Array(bytes.buffer, byteOffset, len);
  }
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = dv.getFloat32(dataOffset + i * 4, true);
  return out;
}

/**
 * Decodes all size-prefixed `WeatherApiResponse` messages from a FlatBuffers binary buffer.
 */
export function decodeRawFlatBuffersStream(buffer: ArrayBuffer | Uint8Array): RawFlatLocationModel[] {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const totalLen = bytes.byteLength;
  const messages: RawFlatLocationModel[] = [];

  let pos = 0;
  while (pos + 4 <= totalLen) {
    const msgSize = dv.getUint32(pos, true);
    if (msgSize === 0 || pos + 4 + msgSize > totalLen) break;

    const rootBase = pos + 4;
    const rootRel = dv.getUint32(rootBase, true);
    const rootPos = rootBase + rootRel;
    if (rootPos >= rootBase + msgSize) break;

    const latitude = fbReadFloat32(dv, rootPos, 4, 0);
    const longitude = fbReadFloat32(dv, rootPos, 6, 0);
    const elevation = fbReadFloat32(dv, rootPos, 8, 0);
    const locationId = fbReadInt64AsNumber(dv, rootPos, 12, 0);
    const model = fbReadUint8(dv, rootPos, 14, 0);
    const utcOffsetSeconds = fbReadInt32(dv, rootPos, 16, 0);

    const hourlyPos = fbReadTablePos(dv, rootPos, 26);
    let timeStartSec = 0;
    let timeEndSec = 0;
    let intervalSec = 3600;
    const variables: (Float32Array | null)[] = [];

    if (hourlyPos !== 0) {
      timeStartSec = fbReadInt64AsNumber(dv, hourlyPos, 4, 0);
      timeEndSec = fbReadInt64AsNumber(dv, hourlyPos, 6, 0);
      intervalSec = fbReadInt32(dv, hourlyPos, 8, 3600) || 3600;

      const varsField = fbFieldPos(dv, hourlyPos, 10);
      if (varsField !== 0) {
        const vecPos = varsField + dv.getUint32(varsField, true);
        const varCount = dv.getUint32(vecPos, true);
        for (let k = 0; k < varCount; k++) {
          const elemField = vecPos + 4 + k * 4;
          const elemTablePos = elemField + dv.getUint32(elemField, true);
          variables.push(fbReadFloat32Vector(bytes, dv, elemTablePos, 10));
        }
      }
    }

    messages.push({
      latitude,
      longitude,
      elevation,
      locationId,
      model,
      utcOffsetSeconds,
      timeStartSec,
      timeEndSec,
      intervalSec,
      variables,
    });

    pos += 4 + msgSize;
  }

  return messages;
}

/**
 * Formats local wall-clock ISO strings (`YYYY-MM-DDTHH:MM`) matching Open-Meteo JSON `timezone=auto`.
 */
function buildLocalTimeStrings(startSec: number, endSec: number, intervalSec: number, utcOffsetSec: number): string[] {
  if (intervalSec <= 0 || endSec <= startSec) return [];
  const count = Math.floor((endSec - startSec) / intervalSec);
  const out = new Array<string>(count);
  for (let i = 0; i < count; i++) {
    const localMs = (startSec + i * intervalSec + utcOffsetSec) * 1000;
    out[i] = new Date(localMs).toISOString().slice(0, 16);
  }
  return out;
}

/**
 * Decodes an Open-Meteo FlatBuffers binary response and blends multi-model series
 * directly from `Float32Array` buffers into JSON-equivalent `DecodedOpenMeteoLocation[]`.
 *
 * @param buffer Raw `ArrayBuffer` or `Uint8Array` from `fetch(...&format=flatbuffers)`
 * @param varNames Exact ordered list of `hourly=` variable names requested in the URL
 * @param includeSpread Whether to emit `*_spread` (1σ inter-model std) for cloud cover variables
 */
export function decodeOpenMeteoFlatBuffers(
  buffer: ArrayBuffer | Uint8Array,
  varNames: readonly string[],
  includeSpread = true,
): DecodedOpenMeteoLocation[] {
  const rawMessages = decodeRawFlatBuffersStream(buffer);
  if (rawMessages.length === 0) return [];

  // Group messages by locationId while preserving encounter order
  const byLoc = new Map<number, RawFlatLocationModel[]>();
  const locOrder: number[] = [];
  for (let i = 0; i < rawMessages.length; i++) {
    const m = rawMessages[i];
    let group = byLoc.get(m.locationId);
    if (!group) {
      group = [];
      byLoc.set(m.locationId, group);
      locOrder.push(m.locationId);
    }
    group.push(m);
  }

  // Share local time string arrays across locations that share identical time axes
  const timeCache = new Map<string, string[]>();
  const getTimeStrings = (m: RawFlatLocationModel): string[] => {
    const k = `${m.timeStartSec}:${m.timeEndSec}:${m.intervalSec}:${m.utcOffsetSeconds}`;
    let arr = timeCache.get(k);
    if (!arr) {
      arr = buildLocalTimeStrings(m.timeStartSec, m.timeEndSec, m.intervalSec, m.utcOffsetSeconds);
      timeCache.set(k, arr);
    }
    return arr;
  };

  const results: DecodedOpenMeteoLocation[] = new Array(locOrder.length);

  for (let locIdx = 0; locIdx < locOrder.length; locIdx++) {
    const group = byLoc.get(locOrder[locIdx])!;
    const first = group[0];
    const time = getTimeStrings(first);
    const len = time.length;
    const hourly: Record<string, any> = { time };

    for (let vIdx = 0; vIdx < varNames.length; vIdx++) {
      const name = varNames[vIdx];

      // Collect Float32Arrays for this variable across models that have at least one finite value
      const parts: Float32Array[] = [];
      for (let g = 0; g < group.length; g++) {
        const vec = group[g].variables[vIdx];
        if (!vec || vec.length === 0) continue;
        for (let i = 0; i < vec.length; i++) {
          if (Number.isFinite(vec[i])) {
            parts.push(vec);
            break;
          }
        }
      }

      if (parts.length === 0) {
        const nulls = new Array<null>(len);
        for (let i = 0; i < len; i++) nulls[i] = null;
        hourly[name] = nulls;
        continue;
      }

      if (parts.length === 1) {
        const src = parts[0];
        const n = Math.min(len, src.length);
        const arr = new Array<number | null>(len);
        for (let i = 0; i < n; i++) {
          const v = src[i];
          arr[i] = Number.isFinite(v) ? v : null;
        }
        for (let i = n; i < len; i++) arr[i] = null;
        hourly[name] = arr;
        continue;
      }

      const wantSpread = includeSpread && SPREAD_VARS.has(name);
      const merged = new Array<number | null>(len);
      const spread = wantSpread ? new Array<number | null>(len) : null;

      if (parts.length === 2) {
        const a0 = parts[0];
        const a1 = parts[1];
        const n0 = a0.length;
        const n1 = a1.length;
        for (let i = 0; i < len; i++) {
          const v0 = i < n0 ? a0[i] : NaN;
          const v1 = i < n1 ? a1[i] : NaN;
          const ok0 = Number.isFinite(v0);
          const ok1 = Number.isFinite(v1);
          if (ok0 && ok1) {
            merged[i] = 0.5 * (v0 + v1);
            if (spread) spread[i] = Math.round(Math.abs(v0 - v1) * 5) / 10;
          } else if (ok0) {
            merged[i] = v0;
            if (spread) spread[i] = null;
          } else if (ok1) {
            merged[i] = v1;
            if (spread) spread[i] = null;
          } else {
            merged[i] = null;
            if (spread) spread[i] = null;
          }
        }
      } else {
        for (let i = 0; i < len; i++) {
          let sum = 0;
          let count = 0;
          for (let p = 0; p < parts.length; p++) {
            const v = i < parts[p].length ? parts[p][i] : NaN;
            if (Number.isFinite(v)) {
              sum += v;
              count++;
            }
          }
          const mean = count > 0 ? sum / count : null;
          merged[i] = mean;
          if (spread) {
            if (mean != null && count >= 2) {
              let sq = 0;
              for (let p = 0; p < parts.length; p++) {
                const v = i < parts[p].length ? parts[p][i] : NaN;
                if (Number.isFinite(v)) sq += (v - mean) * (v - mean);
              }
              spread[i] = Math.round(Math.sqrt(sq / count) * 10) / 10;
            } else {
              spread[i] = null;
            }
          }
        }
      }

      hourly[name] = merged;
      if (spread) hourly[`${name}_spread`] = spread;
    }

    results[locIdx] = {
      latitude: first.latitude,
      longitude: first.longitude,
      elevation: first.elevation,
      utc_offset_seconds: first.utcOffsetSeconds,
      hourly,
    };
  }

  return results;
}

/**
 * Decodes an HTTP `Response` from Open-Meteo that was requested with `&format=flatbuffers`,
 * automatically falling back to JSON parsing if the response is JSON (e.g. error payloads,
 * proxy responses, or mocked JSON unit tests).
 *
 * Returns `{ data, preBlended }`:
 * - When decoded from FlatBuffers, `preBlended === true` (multi-model blending is already done).
 * - When decoded from JSON, `preBlended === false` (caller should run `blendHourly` as usual).
 */
export async function parseOpenMeteoResponse(
  response: Response,
  varNames: readonly string[],
  includeSpread = true,
): Promise<{ data: any; preBlended: boolean }> {
  const contentType = response.headers?.get?.('content-type') ?? '';
  const hasArrayBuffer = typeof response.arrayBuffer === 'function';

  if (!hasArrayBuffer || contentType.includes('application/json') || contentType.includes('text/')) {
    return { data: await response.json(), preBlended: false };
  }

  const buf = await response.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (bytes.byteLength === 0) {
    return { data: null, preBlended: false };
  }

  // Guard against JSON payloads returned without an application/json Content-Type header
  const firstByte = bytes[0];
  if (firstByte === 0x7b /* '{' */ || firstByte === 0x5b /* '[' */) {
    let text = '';
    if (typeof TextDecoder !== 'undefined') {
      text = new TextDecoder('utf-8').decode(bytes);
    } else {
      for (let i = 0; i < bytes.byteLength; i++) text += String.fromCharCode(bytes[i]);
    }
    return { data: JSON.parse(text), preBlended: false };
  }

  const decoded = decodeOpenMeteoFlatBuffers(bytes, varNames, includeSpread);
  return {
    data: decoded.length === 1 ? decoded[0] : decoded,
    preBlended: true,
  };
}
