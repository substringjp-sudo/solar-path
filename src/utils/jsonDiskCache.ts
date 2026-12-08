/**
 * jsonDiskCache.ts — 보조 API(TileJSON·역지오코딩·수계·기상/위성/METAR/오로라)용 TTL 바이너리 JSON 디스크 캐시.
 *
 * 공용 binaryCache 어댑터를 통해 디스크에 UTF-8 바이트로 저장하고(Node 하네스에서는 안전하게 no-op),
 * 기온 단면 등 NaN 값을 포함한 구조체도 JSON 왕복 후 NaN/null 이 뒤바뀌지 않게 보존합니다.
 */
import { readAuxBinaryCache, writeAuxBinaryCache } from './binaryCache';

const CACHE_VERSION = 1;
const NAN_SENTINEL = '__NaN__';

const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;

function encodeUtf8(str: string): Uint8Array {
  if (textEncoder) return textEncoder.encode(str);
  const encoded = unescape(encodeURIComponent(str));
  const out = new Uint8Array(encoded.length);
  for (let i = 0; i < encoded.length; i++) out[i] = encoded.charCodeAt(i);
  return out;
}

function decodeUtf8(bytes: Uint8Array): string {
  if (textDecoder) return textDecoder.decode(bytes);
  let raw = '';
  for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]);
  return decodeURIComponent(escape(raw));
}

function nanReplacer(_key: string, val: unknown): unknown {
  return typeof val === 'number' && Number.isNaN(val) ? NAN_SENTINEL : val;
}

function nanReviver(_key: string, val: unknown): unknown {
  return val === NAN_SENTINEL ? Number.NaN : val;
}

interface DiskJsonEnvelope<T> {
  v: number;
  exp: number;
  data: T;
}

export async function readJsonDiskCache<T>(key: string): Promise<T | null> {
  try {
    const bytes = await readAuxBinaryCache(key);
    if (!bytes || bytes.byteLength === 0) return null;
    const text = decodeUtf8(bytes);
    const parsed = JSON.parse(text, nanReviver) as Partial<DiskJsonEnvelope<T>> | null;
    if (!parsed || parsed.v !== CACHE_VERSION || typeof parsed.exp !== 'number') return null;
    if (Date.now() > parsed.exp) return null;
    if (!('data' in parsed) || parsed.data === undefined) return null;
    return parsed.data as T;
  } catch {
    return null;
  }
}

export function writeJsonDiskCache<T>(key: string, data: T, ttlMs: number): void {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return;
  try {
    const envelope: DiskJsonEnvelope<T> = {
      v: CACHE_VERSION,
      exp: Date.now() + ttlMs,
      data,
    };
    const json = JSON.stringify(envelope, nanReplacer);
    writeAuxBinaryCache(key, encodeUtf8(json));
  } catch {
    // ignore serialization or disk write errors
  }
}
