import { Platform, Image } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { fetchCustomDemTileBytes } from '../geo/geoTileRouter';
import { RIVER_CACHE_TAG } from './riverTrial';
/** 타일 한 장의 원격 URL(캐시가 내려받는 주소라 여기에 둠 — demTiles 가 다시 내보냄). */
export const demTileUrl = (z: number, x: number, y: number): string =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

/** 디스크 캐시 디렉토리 (OS 캐시 관리 및 iOS iCloud 백업 제외를 위해 cacheDirectory 우선 사용) */
const CACHE_DIR = Platform.OS !== 'web' && typeof FileSystem.cacheDirectory === 'string' && FileSystem.cacheDirectory.length > 0
  ? `${FileSystem.cacheDirectory}dem_tiles/`
  : (Platform.OS !== 'web' && typeof FileSystem.documentDirectory === 'string' && FileSystem.documentDirectory.length > 0
      ? `${FileSystem.documentDirectory}dem_tiles/`
      : null);

const LEGACY_CACHE_DIR = Platform.OS !== 'web'
  && typeof FileSystem.cacheDirectory === 'string' && FileSystem.cacheDirectory.length > 0
  && typeof FileSystem.documentDirectory === 'string' && FileSystem.documentDirectory.length > 0
  ? `${FileSystem.documentDirectory}dem_tiles/`
  : null;

const MAX_DEM_DISK_TILES = 800;
const PRUNE_EVERY_SAVES = 30;

let dirEnsured = false;
let savesSincePrune = 0;
let pruneRunning = false;
export function resetDemCacheDirFlag(): void {
  dirEnsured = false;
  savesSincePrune = 0;
}
async function ensureCacheDir(): Promise<void> {
  if (!CACHE_DIR || dirEnsured) return;
  try {
    const info = await FileSystem.getInfoAsync(CACHE_DIR);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(CACHE_DIR, { intermediates: true });
    }
    dirEnsured = true;
  } catch (err) {
    if (__DEV__) console.warn('[DemCache] Failed to create cache directory:', err);
  }
}

async function pruneDemDiskCacheIfNeeded(): Promise<void> {
  if (!CACHE_DIR || pruneRunning) return;
  pruneRunning = true;
  try {
    const names = await FileSystem.readDirectoryAsync(CACHE_DIR);
    if (names.length <= MAX_DEM_DISK_TILES) return;
    const entries: Array<{ uri: string; mtime: number }> = [];
    for (let i = 0; i < names.length; i++) {
      const uri = `${CACHE_DIR}${names[i]}`;
      try {
        const info = await FileSystem.getInfoAsync(uri);
        if (info.exists && !info.isDirectory) {
          entries.push({ uri, mtime: (info as { modificationTime?: number }).modificationTime ?? 0 });
        }
      } catch { /* ignore */ }
    }
    if (entries.length <= MAX_DEM_DISK_TILES) return;
    entries.sort((a, b) => a.mtime - b.mtime);
    const keepCount = Math.floor(MAX_DEM_DISK_TILES * 0.85);
    const removeCount = entries.length - keepCount;
    for (let i = 0; i < removeCount; i++) {
      await FileSystem.deleteAsync(entries[i].uri, { idempotent: true }).catch(() => {});
    }
  } catch { /* ignore */ }
  finally { pruneRunning = false; }
}

/** 앱에 내장된 전 지구 베이스 타일 (줌 0, 약 103KB) */
export const BASE_DEM_ASSET = require('../../../assets/dem/base_terrarium_z0.png');

const TILE_DOWNLOAD_TIMEOUT_MS = 12_000;
const inFlightDownloads = new Map<string, Promise<string>>();

function demTileLocalUri(z: number, x: number, y: number): string | null {
  if (Platform.OS === 'web' || !CACHE_DIR) return null;
  return `${CACHE_DIR}${RIVER_CACHE_TAG}${z}_${x}_${y}.png`;
}

/** 손상된 로컬 DEM 타일 캐시를 제거해 다음 요청에서 정상 재다운로드되도록 합니다. */
export async function invalidateDemTileCache(z: number, x: number, y: number): Promise<void> {
  const localUri = demTileLocalUri(z, x, y);
  if (localUri) {
    try { await FileSystem.deleteAsync(localUri, { idempotent: true }); } catch { /* ignore */ }
  }
  if (LEGACY_CACHE_DIR) {
    try { await FileSystem.deleteAsync(`${LEGACY_CACHE_DIR}${RIVER_CACHE_TAG}${z}_${x}_${y}.png`, { idempotent: true }); } catch { /* ignore */ }
  }
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function uint8ToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const a = bytes[i];
    const b = i + 1 < len ? bytes[i + 1] : 0;
    const c = i + 2 < len ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    parts.push(
      B64_CHARS[(n >> 18) & 63],
      B64_CHARS[(n >> 12) & 63],
      i + 1 < len ? B64_CHARS[(n >> 6) & 63] : '=',
      i + 2 < len ? B64_CHARS[n & 63] : '=',
    );
  }
  return parts.join('');
}

function resolveBaseFallbackUri(remoteUrl: string): string {
  try {
    const source = Image.resolveAssetSource(BASE_DEM_ASSET);
    if (source && source.uri) {
      return source.uri;
    }
  } catch (fallbackErr) {
    if (__DEV__) console.warn('[DemCache] Base tile fallback failed:', fallbackErr);
  }
  return remoteUrl;
}

/**
 * 타일 로컬 URI 획득 (로컬 캐시 확인 -> 없으면 타임아웃·원자적 저장으로 다운로드 후 캐싱 -> 실패 시 베이스 타일 폴백)
 */
export async function getDemTileUri(z: number, x: number, y: number): Promise<string> {
  const remoteUrl = demTileUrl(z, x, y);

  // 웹(Web) 환경은 브라우저 캐시에 위임
  const localUri = demTileLocalUri(z, x, y);
  if (!localUri) {
    return remoteUrl;
  }

  await ensureCacheDir();

  // 1. 이미 로컬에 캐시된 유효 파일이 있는지 확인 (손상된 초소형 오류 본문 배제)
  try {
    const info = await FileSystem.getInfoAsync(localUri);
    if (info.exists && info.size && info.size >= 100) {
      return localUri;
    }
    if (info.exists) {
      await FileSystem.deleteAsync(localUri, { idempotent: true }).catch(() => {});
    }
    if (LEGACY_CACHE_DIR) {
      const legacyUri = `${LEGACY_CACHE_DIR}${RIVER_CACHE_TAG}${z}_${x}_${y}.png`;
      const legacyInfo = await FileSystem.getInfoAsync(legacyUri);
      if (legacyInfo.exists && legacyInfo.size && legacyInfo.size >= 100) {
        return legacyUri;
      }
    }
  } catch { /* ignore */ }

  // 2. 동일 타일 동시 다운로드 중복 제거 + 임시 파일 원자적 쓰기 + 타임아웃
  const existing = inFlightDownloads.get(localUri);
  if (existing) return existing;

  const task = (async (): Promise<string> => {
    const tmpUri = `${localUri}.tmp.${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const customCtl = new AbortController();
      const customTimer = setTimeout(() => customCtl.abort(), TILE_DOWNLOAD_TIMEOUT_MS);
      let customBytes: Uint8Array | null = null;
      try {
        customBytes = await fetchCustomDemTileBytes(z, x, y, customCtl.signal);
      } catch {
        customBytes = null;
      } finally {
        clearTimeout(customTimer);
      }
      if (customBytes && customBytes.byteLength >= 100) {
        await FileSystem.writeAsStringAsync(tmpUri, uint8ToBase64(customBytes), {
          encoding: FileSystem.EncodingType.Base64,
        });
        await FileSystem.deleteAsync(localUri, { idempotent: true }).catch(() => {});
        await FileSystem.moveAsync({ from: tmpUri, to: localUri });
        if (++savesSincePrune >= PRUNE_EVERY_SAVES) {
          savesSincePrune = 0;
          void pruneDemDiskCacheIfNeeded();
        }
        return localUri;
      }

      const downloadPromise = FileSystem.downloadAsync(remoteUrl, tmpUri);
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('DEM tile download timeout')), TILE_DOWNLOAD_TIMEOUT_MS);
      });
      const result = await Promise.race([downloadPromise, timeoutPromise]);
      if (timer) { clearTimeout(timer); timer = null; }

      if (result.status === 200) {
        const tmpInfo = await FileSystem.getInfoAsync(tmpUri);
        if (tmpInfo.exists && tmpInfo.size && tmpInfo.size >= 100) {
          await FileSystem.deleteAsync(localUri, { idempotent: true }).catch(() => {});
          await FileSystem.moveAsync({ from: tmpUri, to: localUri });
          if (++savesSincePrune >= PRUNE_EVERY_SAVES) {
            savesSincePrune = 0;
            void pruneDemDiskCacheIfNeeded();
          }
          return localUri;
        }
      }
      await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
    } catch (err) {
      if (timer) { clearTimeout(timer); timer = null; }
      await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
      if (__DEV__) {
        console.log(`[DemCache] Offline or tile fetch failed for ${z}/${x}/${y}, using fallback`);
      }
    }
    return resolveBaseFallbackUri(remoteUrl);
  })();

  inFlightDownloads.set(localUri, task);
  try {
    return await task;
  } finally {
    if (inFlightDownloads.get(localUri) === task) {
      inFlightDownloads.delete(localUri);
    }
  }
}
