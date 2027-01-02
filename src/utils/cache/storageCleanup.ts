/**
 * storageCleanup.ts — 재다운로드·재생성 가능한 디스크 캐시(위성·지형·건물·날씨·셰이더·임시파일) 용량 측정 및 정리 유틸.
 *
 * 사용자 설정·저장 위치·촬영 사진은 건드리지 않습니다.
 */
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { resetSatCacheDirFlag } from '../terrain/satTileCache';
import { resetDemCacheDirFlag } from '../terrain/demTileCache';
import { resetMvtCacheDirFlag } from '../buildings/nightLightsAsset';
import { lruIndexFiles } from './nativeDiskLru';
import { clearWebBinaryCache, webBinaryCacheBytes } from './webBinaryCache';
import { clearRegionalMeshCache } from '../terrain/regionalReliefMesh';

export interface StorageCacheStats {
  totalBytes: number;
  mapTerrainBytes: number;
  renderWeatherBytes: number;
  fileCount: number;
}

export type ClearCacheScope = 'map' | 'all';

const TEMP_CACHE_FILE_RE = /^(stamped_photo_|timelapse_|compare_|cloud-top-)/;

function getCacheTargets(): {
  mapDirs: string[];
  renderDirs: string[];
  renderFiles: string[];
  cacheDir: string | null;
} {
  if (Platform.OS === 'web') {
    return { mapDirs: [], renderDirs: [], renderFiles: [], cacheDir: null };
  }
  const docDir = typeof FileSystem.documentDirectory === 'string' && FileSystem.documentDirectory.length > 0
    ? FileSystem.documentDirectory
    : null;
  const cacheDir = typeof FileSystem.cacheDirectory === 'string' && FileSystem.cacheDirectory.length > 0
    ? FileSystem.cacheDirectory
    : null;

  const mapDirs: string[] = [];
  if (cacheDir) {
    mapDirs.push(`${cacheDir}sat_tiles/`, `${cacheDir}dem_tiles/`, `${cacheDir}mvt_tiles/`);
  }
  if (docDir) {
    mapDirs.push(`${docDir}sat_tiles/`, `${docDir}dem_tiles/`, `${docDir}mvt_tiles/`);
  }

  const renderDirs: string[] = [];
  const renderFiles: string[] = [];
  if (cacheDir) {
    renderDirs.push(`${cacheDir}gpu_bake_cache/`, `${cacheDir}exgl_programs/`);
    renderFiles.push(
      `${cacheDir}stbn_3d_v1.bin`,
      `${cacheDir}nightlights_3600x1800_v1.bin`,
      `${cacheDir}nightlights_field_v1.json`,
    );
  }
  if (docDir) {
    renderDirs.push(`${docDir}weather_store/`, `${docDir}gpu_bake_cache/`);
    renderFiles.push(
      `${docDir}stbn_3d_v1.bin`,
      `${docDir}stbn_3d_v1.b64`,
      `${docDir}nightlights_3600x1800_v1.bin`,
      `${docDir}nightlights_field_v1.json`,
    );
  }
  return { mapDirs, renderDirs, renderFiles, cacheDir };
}

async function measureEntry(uri: string): Promise<{ bytes: number; files: number }> {
  try {
    const info = await FileSystem.getInfoAsync(uri);
    if (!info.exists) return { bytes: 0, files: 0 };
    if (!info.isDirectory) {
      return { bytes: info.size ?? 0, files: 1 };
    }
    const dirUri = uri.endsWith('/') ? uri : `${uri}/`;
    const names = await FileSystem.readDirectoryAsync(dirUri);
    return { bytes: info.size ?? 0, files: names.length };   // 폴더 크기는 네이티브가 안쪽까지 합쳐 줌(파일 수만 개를 하나씩 묻지 않게)
  } catch {
    return { bytes: 0, files: 0 };
  }
}

async function listTempCacheFiles(cacheDir: string | null): Promise<string[]> {
  if (!cacheDir) return [];
  try {
    const names = await FileSystem.readDirectoryAsync(cacheDir);
    return names.filter((n) => TEMP_CACHE_FILE_RE.test(n)).map((n) => `${cacheDir}${n}`);
  } catch {
    return [];
  }
}

/** 현재 앱이 디스크에 보관 중인 캐시 용량(바이트)을 측정합니다. */
export async function measureCachedStorage(): Promise<StorageCacheStats> {
  if (Platform.OS === 'web') {
    const { bytes, files } = await webBinaryCacheBytes();
    return { totalBytes: bytes, mapTerrainBytes: bytes, renderWeatherBytes: 0, fileCount: files };
  }
  const { mapDirs, renderDirs, renderFiles, cacheDir } = getCacheTargets();
  const tempFiles = await listTempCacheFiles(cacheDir);

  const [mapRes, renderDirRes, renderFileRes] = await Promise.all([
    Promise.all(mapDirs.map(measureEntry)),
    Promise.all(renderDirs.map(measureEntry)),
    Promise.all([...renderFiles, ...tempFiles].map(measureEntry)),
  ]);

  let mapTerrainBytes = 0;
  let renderWeatherBytes = 0;
  let fileCount = 0;

  for (const r of mapRes) {
    mapTerrainBytes += r.bytes;
    fileCount += r.files;
  }
  for (const r of renderDirRes) {
    renderWeatherBytes += r.bytes;
    fileCount += r.files;
  }
  for (const r of renderFileRes) {
    renderWeatherBytes += r.bytes;
    fileCount += r.files;
  }

  return {
    totalBytes: mapTerrainBytes + renderWeatherBytes,
    mapTerrainBytes,
    renderWeatherBytes,
    fileCount,
  };
}

/** 지정한 범위(`map` = 위성·지형·건물, `all` = 전체 캐시)의 디스크 캐시를 비우고 남은 용량을 반환합니다. */
export async function clearCachedStorage(scope: ClearCacheScope): Promise<StorageCacheStats> {
  const { mapDirs, renderDirs, renderFiles, cacheDir } = getCacheTargets();
  const targets = [...mapDirs, ...lruIndexFiles(mapDirs)];

  clearRegionalMeshCache();
  resetSatCacheDirFlag();
  resetDemCacheDirFlag();
  resetMvtCacheDirFlag();
  if (Platform.OS === 'web') await clearWebBinaryCache();

  if (scope === 'all') {
    const tempFiles = await listTempCacheFiles(cacheDir);
    targets.push(...renderDirs, ...renderFiles, ...tempFiles);
  }

  await Promise.all(
    targets.map((uri) => FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {})),
  );

  return measureCachedStorage();
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}
