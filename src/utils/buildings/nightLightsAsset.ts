/**
 * nightLightsAsset.ts — 앱에 담은 밤 불빛 지도(assets/nightlights/lights_01deg.png, 0.1° 세계, 약 730 KB)를 한 번 읽어 풉니다.
 * 3600×1800 을 푸는 데 기기에서 수백 ms — 한 번만, 비동기로. 실패하면 null(도시 불빛은 사방 고르게).
 * 하네스(웹 묶기)는 react-native·expo 를 대체 모듈로 바꾸므로 이 파일은 앱(SkyScene3D)에서만 부릅니다.
 */
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { File as ExpoFile } from 'expo-file-system';
import {
  cityLightField,
  decodeGrayPng,
  getPrehydratedCityLightField,
  primeCityLightFieldCache,
  setCityLightFieldPersister,
  type CityLightField,
  type NightLights,
} from './cityLightMap';
import { setMvtDiskCacheAdapter } from '../cache/binaryCache';
import { fromBase64, toBase64 } from '../base64';
import { nativeDecodePngRgbaAsync } from '../../../modules/native-bake';
import { setNoiseDiskCacheAdapter, setStbnDiskCacheAdapter } from '../../engine/volumetric/volumetricCache';
import { perfStart, perfEnd } from '../perf/perfTrace';

export { fromBase64 };

const { Asset } = require('expo-asset') as {
  Asset: {
    fromModule: (moduleId: number) => {
      downloadAsync: () => Promise<void>;
      localUri: string | null;
      uri: string;
    };
  };
};



const DISK_WRITE_CHUNK_BYTES = 65536;
const pendingBinaryWrites = new Map<string, Uint8Array>();
let binaryWriteQueue: Promise<void> = Promise.resolve();

/**
 * ExpoFile.write(bytes)는 JSI 동기 호출이라 256KB~3MB 바이너리 캐시를 한 번에 쓰면 JS 스레드가 수십~수백 ms 정지합니다.
 * 직렬 큐에서 64KB 청크 단위로 이벤트 루프에 양보하며 .tmp 파일에 기록한 뒤 원자적으로 교체하고,
 * 쓰기 대기·진행 중 같은 경로를 읽으면 메모리 사본을 즉시 반환해 반쪽 파일 읽기를 방지합니다.
 */
function enqueueChunkedBinaryWrite(
  targetPath: string,
  bytes: Uint8Array,
  ensureDir?: () => Promise<unknown>,
): void {
  pendingBinaryWrites.set(targetPath, bytes);
  binaryWriteQueue = binaryWriteQueue.then(async () => {
    const latest = pendingBinaryWrites.get(targetPath);
    if (latest !== bytes) return;
    try {
      if (ensureDir) await ensureDir();
      await new Promise<void>(r => setTimeout(r, 0));
      if (pendingBinaryWrites.get(targetPath) !== bytes) return;

      const tmpPath = `${targetPath}.tmp`;
      const tmpFile = new ExpoFile(tmpPath);
      tmpFile.create({ overwrite: true });
      if (bytes.byteLength <= DISK_WRITE_CHUNK_BYTES || typeof tmpFile.open !== 'function') {
        tmpFile.write(bytes);
      } else {
        const handle = tmpFile.open();
        try {
          for (let off = 0; off < bytes.byteLength; off += DISK_WRITE_CHUNK_BYTES) {
            const end = Math.min(bytes.byteLength, off + DISK_WRITE_CHUNK_BYTES);
            handle.writeBytes(bytes.subarray(off, end));
            if (end < bytes.byteLength) {
              await new Promise<void>(r => setTimeout(r, 0));
            }
          }
        } finally {
          handle.close();
        }
      }
      const targetFile = new ExpoFile(targetPath);
      if (targetFile.exists) {
        try { targetFile.delete(); } catch { /* ignore */ }
      }
      tmpFile.move(targetFile);
    } catch {
      // ignore disk cache write failure
    } finally {
      if (pendingBinaryWrites.get(targetPath) === bytes) {
        pendingBinaryWrites.delete(targetPath);
      }
    }
  });
}

async function readBinaryFileAsync(path: string): Promise<Uint8Array | null> {
  const pending = pendingBinaryWrites.get(path);
  if (pending) return pending;
  try {
    const f = new ExpoFile(path);
    if (!f.exists || !f.size) return null;
    return await f.bytes();
  } catch {
    return null;
  }
}

const STBN_BIN_FILE = Platform.OS !== 'web' && FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}stbn_3d_v1.bin`
  : null;
const STBN_LEGACY_B64_FILE = Platform.OS !== 'web' && FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}stbn_3d_v1.b64`
  : null;

if (STBN_BIN_FILE) {
  setStbnDiskCacheAdapter({
    read: async () => {
      try {
        const hit = await readBinaryFileAsync(STBN_BIN_FILE);
        if (hit && hit.byteLength > 0) return hit;
        if (STBN_LEGACY_B64_FILE) {
          const info = await FileSystem.getInfoAsync(STBN_LEGACY_B64_FILE);
          if (info.exists && info.size) {
            const b64 = await FileSystem.readAsStringAsync(STBN_LEGACY_B64_FILE);
            if (b64) {
              const decoded = fromBase64(b64);
              enqueueChunkedBinaryWrite(STBN_BIN_FILE, decoded);
              return decoded;
            }
          }
        }
        return null;
      } catch {
        return null;
      }
    },
    write: (bytes: Uint8Array) => {
      enqueueChunkedBinaryWrite(STBN_BIN_FILE, bytes);
    },
  });
}

// 구름 3D 노이즈(약 3MB) · 대기 표(수십 MB) 굽기 결과 — 첫 실행에 GPU 에서 읽어 저장, 다음 실행부터 그대로 올림(volumetricScene.ts).
// 크기가 커서 base64 대신 바이트 그대로 읽고 씁니다.
if (Platform.OS !== 'web' && FileSystem.documentDirectory) {
  const dir = `${FileSystem.documentDirectory}gpu_bake_cache/`;
  let dirPromise: Promise<unknown> | null = null;
  const ensureNoiseDir = () => {
    if (!dirPromise) dirPromise = FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
    return dirPromise;
  };
  setNoiseDiskCacheAdapter({
    read: async (name: string) => readBinaryFileAsync(dir + name),
    write: (name: string, bytes: Uint8Array) => {
      enqueueChunkedBinaryWrite(dir + name, bytes, ensureNoiseDir);
    },
  });
}

const MVT_CACHE_DIR = Platform.OS !== 'web' && FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}mvt_tiles/`
  : null;
let mvtDirPromise: Promise<unknown> | null = null;
const ensureMvtDir = () => {
  if (!MVT_CACHE_DIR) return Promise.resolve();
  if (!mvtDirPromise) mvtDirPromise = FileSystem.makeDirectoryAsync(MVT_CACHE_DIR, { intermediates: true }).catch(() => {});
  return mvtDirPromise;
};
const sanitizeCacheKey = (key: string) => key.replace(/[^a-zA-Z0-9._-]/g, '_');

if (MVT_CACHE_DIR) {
  setMvtDiskCacheAdapter({
    read: async (key: string) => {
      const safe = sanitizeCacheKey(key);
      try {
        const binPath = `${MVT_CACHE_DIR}${safe}.bin`;
        const hit = await readBinaryFileAsync(binPath);
        if (hit && hit.byteLength > 0) return hit;
        // 구버전 .b64 파일 호환 읽기
        const legacyPath = `${MVT_CACHE_DIR}${safe}.b64`;
        const info = await FileSystem.getInfoAsync(legacyPath);
        if (info.exists && info.size) {
          const b64 = await FileSystem.readAsStringAsync(legacyPath);
          return b64 ? fromBase64(b64) : null;
        }
        return null;
      } catch {
        return null;
      }
    },
    write: (key: string, bytes: Uint8Array) => {
      const safe = sanitizeCacheKey(key);
      enqueueChunkedBinaryWrite(`${MVT_CACHE_DIR}${safe}.bin`, bytes, ensureMvtDir);
    },
  });
}

const FIELD_CACHE_FILE = Platform.OS !== 'web' && FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}nightlights_field_v1.json`
  : null;
const RAW_BIN_CACHE_FILE = Platform.OS !== 'web' && FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}nightlights_3600x1800_v1.bin`
  : null;
const MAX_PERSISTED_FIELDS = 24;

interface SerializedCityField {
  n: number;
  halfKm: number;
  maxPatch: number;
  local: number;
  walker: number;
  skyGlow: number;
  pollution: number;
  magLimit: number;
  azGain: number[];
  patch: number[];
}

let persistedFieldsMap: Record<string, SerializedCityField> = {};
let fieldCacheHydratedPromise: Promise<void> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleSaveFieldCache(): void {
  if (!FIELD_CACHE_FILE) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    FileSystem.writeAsStringAsync(FIELD_CACHE_FILE, JSON.stringify(persistedFieldsMap)).catch(() => {});
  }, 1200);
}

setCityLightFieldPersister((key, field) => {
  if (!FIELD_CACHE_FILE) return;
  const keys = Object.keys(persistedFieldsMap);
  if (!persistedFieldsMap[key] && keys.length >= MAX_PERSISTED_FIELDS) {
    delete persistedFieldsMap[keys[0]];
  }
  persistedFieldsMap[key] = {
    n: field.n,
    halfKm: field.halfKm,
    maxPatch: field.maxPatch,
    local: field.local,
    walker: field.walker,
    skyGlow: field.skyGlow,
    pollution: field.pollution,
    magLimit: field.magLimit,
    azGain: Array.from(field.azGain, v => Math.round(v * 10000) / 10000),
    patch: Array.from(field.patch, v => Math.round(v * 10000) / 10000),
  };
  scheduleSaveFieldCache();
});

/** 디스크에 영구 저장된 위치별 밤 불빛 계산 결과(CityLightField)를 읽어 메모리에 적재합니다(약 1~2ms). */
export function hydrateNightLightsFieldCache(): Promise<void> {
  if (!FIELD_CACHE_FILE) return Promise.resolve();
  if (!fieldCacheHydratedPromise) {
    fieldCacheHydratedPromise = (async () => {
      try {
        const info = await FileSystem.getInfoAsync(FIELD_CACHE_FILE);
        if (!info.exists) return;
        const raw = await FileSystem.readAsStringAsync(FIELD_CACHE_FILE);
        const parsed = JSON.parse(raw) as Record<string, SerializedCityField>;
        if (!parsed || typeof parsed !== 'object') return;
        persistedFieldsMap = parsed;
        const hydrated: Record<string, CityLightField> = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (!v || !Array.isArray(v.azGain) || !Array.isArray(v.patch)) continue;
          hydrated[k] = {
            n: v.n,
            halfKm: v.halfKm,
            maxPatch: v.maxPatch,
            local: v.local,
            walker: v.walker,
            skyGlow: v.skyGlow,
            pollution: v.pollution,
            magLimit: v.magLimit,
            azGain: new Float32Array(v.azGain),
            patch: new Float32Array(v.patch),
          };
        }
        primeCityLightFieldCache(hydrated);
      } catch {
        // ignore corrupted cache
      }
    })();
  }
  return fieldCacheHydratedPromise;
}

let cache: Promise<NightLights | null> | null = null;
let resolvedCache: NightLights | null = null;
const PREHYDRATED_STUB: NightLights = { w: 3600, h: 1800, data: new Uint8Array(0) };

/**
 * 해당 위치(lat, lon)의 밤 불빛 계산 결과가 디스크 캐시에 있으면 3600×1800 PNG 디코딩을 아예 생략하고 즉시 반환합니다.
 * 캐시에 없는 새 위치로 이동했을 때만 원본 밤지도를 로드해 계산·영구 저장합니다.
 */
export async function ensureNightLightsForLocation(lat: number, lon: number): Promise<CityLightField | null> {
  const tAll = perfStart('NightLights', `ensure(${lat.toFixed(2)},${lon.toFixed(2)})`);
  await hydrateNightLightsFieldCache();
  const hit = getPrehydratedCityLightField(lat, lon);
  if (hit) {
    if (!resolvedCache) resolvedCache = PREHYDRATED_STUB;
    perfEnd(tAll, 'diskCacheHit');
    return hit;
  }
  const map = await loadNightLights();
  if (!map) { perfEnd(tAll, 'mapNull'); return null; }
  const tField = perfStart('NightLights', 'cityLightField');
  const field = cityLightField(map, lat, lon);
  perfEnd(tField);
  perfEnd(tAll, 'computed');
  return field;
}

/** 이미 로드가 끝난 밤 불빛 지도가 있으면 동기로 반환합니다. */
export function getCachedNightLights(): NightLights | null {
  return resolvedCache;
}

export function loadNightLights(): Promise<NightLights | null> {
  if (!cache) {
    cache = (async () => {
      try {
        await hydrateNightLightsFieldCache();
        if (RAW_BIN_CACHE_FILE) {
          try {
            const rf = new ExpoFile(RAW_BIN_CACHE_FILE);
            if (rf.exists && rf.size === 3600 * 1800) {
              const raw = await rf.bytes();
              if (raw.length === 3600 * 1800) {
                resolvedCache = { w: 3600, h: 1800, data: raw };
                return resolvedCache;
              }
            }
          } catch { /* fallback to PNG asset */ }
        }
        const tAsset = perfStart('NightLights', 'asset+readBin');
        const asset = Asset.fromModule(require('../../../assets/nightlights/lights_01deg.png'));
        await asset.downloadAsync();
        const uri = asset.localUri ?? asset.uri;
        let bytes: Uint8Array;
        if (Platform.OS === 'web') {
          bytes = new Uint8Array(await (await fetch(uri)).arrayBuffer());
        } else {
          const af = new ExpoFile(uri);
          bytes = af.exists
            ? await af.bytes()
            : fromBase64(await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 }));
        }
        perfEnd(tAsset, `${Math.round(bytes.length / 1024)}KB`);
        // 네이티브 BitmapFactory 비동기 디코드 우선, 실패 시 JS 디코더 폴백
        await new Promise(r => setTimeout(r, 0));
        const tPng = perfStart('NightLights', 'decodeGrayPng(3600x1800)');
        let decoded: NightLights | null = null;
        if (Platform.OS !== 'web') {
          const rgbaRes = await nativeDecodePngRgbaAsync(bytes);
          if (rgbaRes && rgbaRes.w > 0 && rgbaRes.h > 0) {
            const n = rgbaRes.w * rgbaRes.h;
            const gray = new Uint8Array(n);
            const rgba = rgbaRes.rgba;
            for (let i = 0; i < n; i++) gray[i] = rgba[i * 4];
            decoded = { w: rgbaRes.w, h: rgbaRes.h, data: gray };
          }
        }
        if (!decoded) decoded = decodeGrayPng(bytes);
        resolvedCache = decoded;
        perfEnd(tPng);
        if (RAW_BIN_CACHE_FILE && resolvedCache && resolvedCache.data.length === 3600 * 1800) {
          enqueueChunkedBinaryWrite(RAW_BIN_CACHE_FILE, resolvedCache.data);
        }
        return resolvedCache;
      } catch (e) {
        if (__DEV__) console.warn('[nightLights] load failed', e);
        return null;
      }
    })();
  }
  return cache;
}
