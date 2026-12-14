import { Platform, Image } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
/** 타일 한 장의 원격 URL(캐시가 내려받는 주소라 여기에 둠 — demTiles 가 다시 내보냄). */
export const demTileUrl = (z: number, x: number, y: number): string =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

/** 디스크 캐시 디렉토리 (영구 보관을 위해 documentDirectory 사용) */
const CACHE_DIR = Platform.OS !== 'web' && FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}dem_tiles/`
  : null;

let dirEnsured = false;
export function resetDemCacheDirFlag(): void {
  dirEnsured = false;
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

/** 앱에 내장된 전 지구 베이스 타일 (줌 0, 약 103KB) */
export const BASE_DEM_ASSET = require('../../../assets/dem/base_terrarium_z0.png');

const TILE_DOWNLOAD_TIMEOUT_MS = 12_000;
const inFlightDownloads = new Map<string, Promise<string>>();

function demTileLocalUri(z: number, x: number, y: number): string | null {
  if (Platform.OS === 'web' || !CACHE_DIR) return null;
  return `${CACHE_DIR}${z}_${x}_${y}.png`;
}

/** 손상된 로컬 DEM 타일 캐시를 제거해 다음 요청에서 정상 재다운로드되도록 합니다. */
export async function invalidateDemTileCache(z: number, x: number, y: number): Promise<void> {
  const localUri = demTileLocalUri(z, x, y);
  if (!localUri) return;
  try {
    await FileSystem.deleteAsync(localUri, { idempotent: true });
  } catch { /* ignore */ }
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
  } catch { /* ignore */ }

  // 2. 동일 타일 동시 다운로드 중복 제거 + 임시 파일 원자적 쓰기 + 타임아웃
  const existing = inFlightDownloads.get(localUri);
  if (existing) return existing;

  const task = (async (): Promise<string> => {
    const tmpUri = `${localUri}.tmp.${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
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
