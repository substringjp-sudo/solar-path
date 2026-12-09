/**
 * persistentCache.ts
 *
 * **날씨·지형 캐시를 저장장치에 둡니다.**
 *
 * ## 왜 zustand `persist` 에 안 얹었나 — 재서 정했습니다
 *
 * 스토어에는 이미 `persist` 가 붙어 있고 AsyncStorage 에 암호화까지 합니다.
 * 거기에 캐시를 얹는 게 한 줄로 끝나 보이지만, **한 덩어리로 쓴다**는 것이
 * 문제입니다. `partialize` 에 든 값이 **하나라도** 바뀌면 덩어리 전체를 다시
 * 직렬화하고 다시 암호화합니다.
 *
 * 실제 크기를 쟀습니다(2026-09-22, 35점·24시간·변수 11개):
 *
 * ```
 *   날씨 1칸   64 KB      10칸 가득이면  0.63 MB
 *   지형 1칸  1.3 KB      10칸 가득이면    13 KB     ← 날씨의 1/51
 * ```
 *
 * 지도에서 핀만 옮겨도 `location` 이 바뀌어 덩어리가 다시 써집니다. 거기에
 * 날씨 0.63MB 가 얹혀 있으면 **핀을 옮길 때마다 0.63MB 를 다시 암호화**합니다.
 * 그래서 캐시는 **자기 열쇠**에 따로 둡니다.
 *
 * 덤으로 나뉘는 것이 하나 더 있습니다 — `solar-path-storage` 는 사용자의
 * 것(위치·저장한 곳·사진)이고 여기는 **언제 버려도 되는 것**입니다. 캐시만
 * 통째로 비울 수 있습니다.
 *
 * ⚠ 그래도 암호화는 합니다. 캐시 항목이 위경도를 들고 있어서, 이게 평문이면
 * 사용자가 어디 있었는지가 그대로 남습니다.
 */

import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { encryptData, decryptData } from '../security';
import {
  CACHE_SCHEMA_VERSION, MAX_CACHE_ENTRIES, MAX_RING_ENTRIES, CacheEntry, weatherTwinOfRingFile,
} from './cachePolicy';
import { perfLog, perfStart, perfEnd } from '../perf/perfTrace';

const WEATHER_KEY = 'solar-path-cache-weather';
const TERRAIN_KEY = 'solar-path-cache-terrain';
const RING_KEY = 'solar-path-cache-ring';

const BASE_DIR = Platform.OS !== 'web' && FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}weather_store/`
  : null;

interface Envelope<T> {
  v: number;
  entries: CacheEntry<T>[];
}

interface FileEnvelope<T> {
  v: number;
  entry: CacheEntry<T>;
}

const MAX_STORAGE_CHARS = 1_400_000; // Web/AsyncStorage 폴백용 행 크기 상한
const HARD_STORAGE_CHARS = 1_800_000;
const writtenTimestamps = new Map<string, number>();

const decodeText = (raw: string): string => {
  try {
    return decryptData(raw);
  } catch {
    return raw; // 암호화 전에 쓰인 것이 있으면 그대로 읽어 봅니다
  }
};

const safeFileName = (entryKey: string): string =>
  `${entryKey.replace(/[^a-zA-Z0-9._-]/g, '_')}.dat`;

const ensureDir = async (dir: string): Promise<void> => {
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
};

const readAsyncStorage = async <T>(key: string, max = MAX_CACHE_ENTRIES): Promise<CacheEntry<T>[]> => {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return [];
    const env = JSON.parse(decodeText(raw)) as Envelope<T>;
    // ⚠ 형식이 다르면 **읽지 않고 버립니다.** 모양이 달라진 캐시를 화면에
    //   먹이면 조용히 망가지는데, 다시 받으면 되는 것이라 버리는 값이 0입니다.
    if (!env || env.v !== CACHE_SCHEMA_VERSION || !Array.isArray(env.entries)) return [];
    return env.entries.slice(0, max);
  } catch (e) {
    console.warn(`[Cache] ${key} 를 못 읽었습니다:`, e);
    await AsyncStorage.removeItem(key).catch(() => {});
    return [];
  }
};

const writeAsyncStorage = async <T>(key: string, entries: CacheEntry<T>[]): Promise<void> => {
  try {
    let trimmed = entries;
    let encrypted = encryptData(JSON.stringify({ v: CACHE_SCHEMA_VERSION, entries: trimmed } as Envelope<T>));
    while (encrypted.length > MAX_STORAGE_CHARS && trimmed.length > 1) {
      trimmed = trimmed.slice(0, -1);
      encrypted = encryptData(JSON.stringify({ v: CACHE_SCHEMA_VERSION, entries: trimmed } as Envelope<T>));
    }
    if (encrypted.length > HARD_STORAGE_CHARS) {
      console.warn(`[Cache] ${key} 크기가 한도를 초과해 쓰기를 건너뜁니다 (${encrypted.length} chars)`);
      return;
    }
    await AsyncStorage.setItem(key, encrypted);
  } catch (e) {
    // 캐시 쓰기 실패는 **치명적이지 않습니다** — 다음에 다시 받으면 됩니다.
    // 앱을 멈추지 않고 넘어갑니다.
    console.warn(`[Cache] ${key} 를 못 썼습니다:`, e);
  }
};

const readFiles = async <T>(bucket: string, legacyKey: string, max = MAX_CACHE_ENTRIES, skip?: (fileName: string) => boolean): Promise<CacheEntry<T>[]> => {
  if (!BASE_DIR) return readAsyncStorage<T>(legacyKey, max);
  const dir = `${BASE_DIR}${bucket}/`;
  try {
    const tTotal = perfStart('Cache', `readFiles(${bucket})`);
    await ensureDir(dir);
    const files = (await FileSystem.readDirectoryAsync(dir)).filter(f => f.endsWith('.dat') && !(skip && skip(f)));
    let totalChars = 0;
    let cryptoParseMs = 0;
    // 파일은 하나씩이 아니라 한꺼번에 읽습니다(저장장치 읽기를 겹침). 복호화는 JS 스레드에서 차례로 돕니다.
    const results = await Promise.all(files.map(async (file): Promise<CacheEntry<T> | null> => {
      const path = `${dir}${file}`;
      try {
        const raw = await FileSystem.readAsStringAsync(path);
        totalChars += raw.length;
        const tDec = Date.now();
        const env = JSON.parse(decodeText(raw)) as FileEnvelope<T>;
        cryptoParseMs += Date.now() - tDec;
        if (env?.v === CACHE_SCHEMA_VERSION && env.entry?.key) {
          writtenTimestamps.set(path, env.entry.timestamp);
          return env.entry;
        }
        await FileSystem.deleteAsync(path, { idempotent: true });
      } catch {
        await FileSystem.deleteAsync(path, { idempotent: true });
      }
      return null;
    }));
    const loaded: CacheEntry<T>[] = results.filter((e): e is CacheEntry<T> => e != null);
    loaded.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
    perfEnd(tTotal, `${files.length} files, ${Math.round(totalChars / 1024)}KB, decrypt+parse=${cryptoParseMs}ms`);
    if (loaded.length > 0) {
      await AsyncStorage.removeItem(legacyKey).catch(() => {});
      return loaded.slice(0, max);
    }

    // 기존 AsyncStorage 에 남아있던 항목이 있으면 파일 저장소로 1회 이관
    const legacy = await readAsyncStorage<T>(legacyKey, max);
    if (legacy.length > 0) {
      await writeFiles(bucket, legacyKey, legacy);
      await AsyncStorage.removeItem(legacyKey).catch(() => {});
    }
    return legacy;
  } catch (e) {
    console.warn(`[Cache] ${bucket} 파일 저장소를 못 읽었습니다:`, e);
    return [];
  }
};

const writeFiles = async <T>(bucket: string, legacyKey: string, entries: CacheEntry<T>[], pruneUnlisted = true): Promise<void> => {
  if (!BASE_DIR) return writeAsyncStorage<T>(legacyKey, entries);
  const dir = `${BASE_DIR}${bucket}/`;
  try {
    await ensureDir(dir);
    const keepNames = new Set<string>();
    for (const entry of entries) {
      const name = safeFileName(entry.key);
      keepNames.add(name);
      const path = `${dir}${name}`;
      // 이미 같은 timestamp 로 저장된 파일은 다시 암호화·기록하지 않습니다.
      if (writtenTimestamps.get(path) === entry.timestamp) continue;
      const tSer = Date.now();
      const body = JSON.stringify({ v: CACHE_SCHEMA_VERSION, entry } as FileEnvelope<T>);
      const enc = encryptData(body);
      const serMs = Date.now() - tSer;
      await FileSystem.writeAsStringAsync(path, enc);
      perfLog('Cache', `writeFiles(${bucket})`, serMs, `${name}, ${Math.round(enc.length / 1024)}KB encrypt+stringify`);
      writtenTimestamps.set(path, entry.timestamp);
    }
    if (pruneUnlisted) {
      const existing = await FileSystem.readDirectoryAsync(dir);
      for (const file of existing) {
        if (!keepNames.has(file)) {
          const path = `${dir}${file}`;
          await FileSystem.deleteAsync(path, { idempotent: true });
          writtenTimestamps.delete(path);
        }
      }
    }
  } catch (e) {
    console.warn(`[Cache] ${bucket} 파일 저장소에 못 썼습니다:`, e);
  }
};

let fullWeatherCacheHydrated = false;

export const loadWeatherCache = async <T = any>(): Promise<CacheEntry<T>[]> => {
  const res = await readFiles<T>('weather', WEATHER_KEY, MAX_CACHE_ENTRIES);
  fullWeatherCacheHydrated = true;
  return res;
};
export const loadTerrainCache = <T = any>() => readAsyncStorage<T>(TERRAIN_KEY);

/**
 * 초기 기동 시 당장 화면에 그릴 현재 위치·날짜의 단일 캐시 파일 1개만 먼저 읽어 복호화합니다.
 * 10~13개 전체 캐시 파일(약 2.8MB)은 첫 화면이 뜬 뒤 유휴 시간에 적재합니다.
 */
export const loadPriorityWeatherEntry = async <T = any>(entryKey: string): Promise<CacheEntry<T> | null> => {
  if (!BASE_DIR) {
    const all = await readAsyncStorage<T>(WEATHER_KEY, MAX_CACHE_ENTRIES);
    return all.find(e => e.key === entryKey) ?? null;
  }
  const tOne = perfStart('Cache', `readPriority(${entryKey})`);
  const candidates: Array<{ bucket: string; name: string }> = [
    { bucket: 'weather', name: safeFileName(entryKey) },
  ];
  if (entryKey.startsWith('w_')) {
    candidates.push({ bucket: 'ring', name: safeFileName(`ring_${entryKey.slice(2)}`) });
  }
  for (const c of candidates) {
    const path = `${BASE_DIR}${c.bucket}/${c.name}`;
    try {
      const info = await FileSystem.getInfoAsync(path);
      if (!info.exists) continue;
      const raw = await FileSystem.readAsStringAsync(path);
      const env = JSON.parse(decodeText(raw)) as FileEnvelope<T>;
      if (env?.v === CACHE_SCHEMA_VERSION && env.entry?.key) {
        writtenTimestamps.set(path, env.entry.timestamp);
        perfEnd(tOne, `hit(${c.bucket}, ${Math.round(raw.length / 1024)}KB)`);
        return env.entry;
      }
    } catch {
      // ignore corrupted single file
    }
  }
  perfEnd(tOne, 'miss');
  return null;
};
/**
 * 링 캐시는 칸을 3 개만 읽습니다(`MAX_RING_ENTRIES`) — 한 칸이 100~200 KB 라 10 칸을 다 읽으면 켤 때 복호화만으로 한참 걸립니다.
 * 같은 날 · 같은 격자의 날씨 캐시(`w_…`) 파일이 있으면 그 링 파일은 건너뜁니다: 켤 때 둘을 `primeRingCache` 에 넣으면 같은 키는 날씨가 이기기 때문입니다.
 * (건너뛴 파일은 지우지 않습니다. 다음 링 저장 때 상한에 걸려 정리됩니다.)
 */
export const loadRingCache = async <T = any>(): Promise<CacheEntry<T>[]> => {
  let weatherFiles: Set<string> | null = null;
  if (BASE_DIR) {
    try {
      const wdir = `${BASE_DIR}weather/`;
      const info = await FileSystem.getInfoAsync(wdir);
      if (info.exists) weatherFiles = new Set(await FileSystem.readDirectoryAsync(wdir));
    } catch { weatherFiles = null; }
  }
  return readFiles<T>('ring', RING_KEY, MAX_RING_ENTRIES, weatherFiles ? (f) => {
    const twin = weatherTwinOfRingFile(f);
    return twin != null && weatherFiles!.has(twin);
  } : undefined);
};
export const saveWeatherCache = <T = any>(e: CacheEntry<T>[]) => writeFiles('weather', WEATHER_KEY, e, fullWeatherCacheHydrated);
export const saveTerrainCache = <T = any>(e: CacheEntry<T>[]) => writeAsyncStorage(TERRAIN_KEY, e);
export const saveRingCache = <T = any>(e: CacheEntry<T>[]) => writeFiles('ring', RING_KEY, e.slice(0, MAX_RING_ENTRIES));
