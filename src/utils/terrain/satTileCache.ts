/**
 * satTileCache.ts — Esri World Imagery 위성 타일 로컬 디스크 캐시 및 인접 줌 DEM·메시·위성 선제 프리패치.
 */
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { esriWorldImageryUrl } from './satelliteBridgeTiles';
import {
  REGIONAL_BLOCK_SIDE,
  REGIONAL_GRID_H,
  REGIONAL_GRID_W,
  buildRegionalBlockSpecAtZoom,
  isRegionalMeshCached,
  loadRegionalTerrainMesh,
  type RegionalBlockSpec,
} from './regionalReliefMesh';

const SAT_CACHE_DIR = Platform.OS !== 'web' && typeof FileSystem.cacheDirectory === 'string' && FileSystem.cacheDirectory.length > 0
  ? `${FileSystem.cacheDirectory}sat_tiles/`
  : (Platform.OS !== 'web' && typeof FileSystem.documentDirectory === 'string' && FileSystem.documentDirectory.length > 0
      ? `${FileSystem.documentDirectory}sat_tiles/`
      : null);

const LEGACY_SAT_CACHE_DIR = Platform.OS !== 'web'
  && typeof FileSystem.cacheDirectory === 'string' && FileSystem.cacheDirectory.length > 0
  && typeof FileSystem.documentDirectory === 'string' && FileSystem.documentDirectory.length > 0
  ? `${FileSystem.documentDirectory}sat_tiles/`
  : null;

const MAX_SAT_DISK_TILES = 1200;
const PRUNE_EVERY_SAVES = 40;

let dirEnsured = false;
let savesSincePrune = 0;
let pruneRunning = false;
const inFlightDownload = new Map<string, Promise<string>>();
const prewarmMeshInFlight = new Set<string>();

export function resetSatCacheDirFlag(): void {
  dirEnsured = false;
  savesSincePrune = 0;
}

async function ensureSatCacheDir(): Promise<void> {
  if (!SAT_CACHE_DIR || dirEnsured) return;
  try {
    const info = await FileSystem.getInfoAsync(SAT_CACHE_DIR);
    if (!info.exists) await FileSystem.makeDirectoryAsync(SAT_CACHE_DIR, { intermediates: true });
    dirEnsured = true;
  } catch { /* ignore */ }
}

async function pruneSatDiskCacheIfNeeded(): Promise<void> {
  if (!SAT_CACHE_DIR || pruneRunning) return;
  pruneRunning = true;
  try {
    const names = await FileSystem.readDirectoryAsync(SAT_CACHE_DIR);
    if (names.length <= MAX_SAT_DISK_TILES) return;
    const entries: Array<{ uri: string; mtime: number }> = [];
    for (let i = 0; i < names.length; i++) {
      const uri = `${SAT_CACHE_DIR}${names[i]}`;
      try {
        const info = await FileSystem.getInfoAsync(uri);
        if (info.exists && !info.isDirectory) {
          entries.push({ uri, mtime: (info as { modificationTime?: number }).modificationTime ?? 0 });
        }
      } catch { /* ignore */ }
    }
    if (entries.length <= MAX_SAT_DISK_TILES) return;
    entries.sort((a, b) => a.mtime - b.mtime);
    const keepCount = Math.floor(MAX_SAT_DISK_TILES * 0.85);
    const removeCount = entries.length - keepCount;
    for (let i = 0; i < removeCount; i++) {
      await FileSystem.deleteAsync(entries[i].uri, { idempotent: true }).catch(() => {});
    }
  } catch { /* ignore */ }
  finally { pruneRunning = false; }
}

const SAT_DOWNLOAD_TIMEOUT_MS = 10_000;
let satTmpSeq = 0;

function downloadWithTimeout(remoteUrl: string, targetUri: string, timeoutMs: number): Promise<FileSystem.FileSystemDownloadResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`sat tile download timeout (${timeoutMs}ms)`));
    }, timeoutMs);
    FileSystem.downloadAsync(remoteUrl, targetUri).then(
      (res) => { if (!settled) { settled = true; clearTimeout(timer); resolve(res); } },
      (err) => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } },
    );
  });
}

/** 로컬 디스크 캐시에서 위성 타일 URI를 반환(없으면 다운로드 후 영구 캐싱). */
export async function getSatTileUri(z: number, tx: number, ty: number): Promise<string> {
  const remoteUrl = esriWorldImageryUrl(z, tx, ty);
  if (!SAT_CACHE_DIR) return remoteUrl;

  const key = `${z}_${tx}_${ty}`;
  const existing = inFlightDownload.get(key);
  if (existing) return existing;

  const job = (async () => {
    const localUri = `${SAT_CACHE_DIR}${key}.jpg`;
    const tmpUri = `${SAT_CACHE_DIR}.tmp_${key}_${++satTmpSeq}.jpg`;
    try {
      await ensureSatCacheDir();
      const info = await FileSystem.getInfoAsync(localUri);
      if (info.exists && info.size && info.size > 512) return localUri;
      if (LEGACY_SAT_CACHE_DIR) {
        const legacyUri = `${LEGACY_SAT_CACHE_DIR}${key}.jpg`;
        const legacyInfo = await FileSystem.getInfoAsync(legacyUri);
        if (legacyInfo.exists && legacyInfo.size && legacyInfo.size > 512) return legacyUri;
      }
      const res = await downloadWithTimeout(remoteUrl, tmpUri, SAT_DOWNLOAD_TIMEOUT_MS);
      if (res.status === 200) {
        const saved = await FileSystem.getInfoAsync(tmpUri);
        if (saved.exists && saved.size && saved.size > 512) {
          await FileSystem.deleteAsync(localUri, { idempotent: true }).catch(() => {});
          await FileSystem.moveAsync({ from: tmpUri, to: localUri });
          if (++savesSincePrune >= PRUNE_EVERY_SAVES) {
            savesSincePrune = 0;
            void pruneSatDiskCacheIfNeeded();
          }
          return localUri;
        }
      }
      await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
    } catch {
      await FileSystem.deleteAsync(tmpUri, { idempotent: true }).catch(() => {});
    } finally {
      inFlightDownload.delete(key);
    }
    return remoteUrl;
  })();

  inFlightDownload.set(key, job);
  return job;
}

/** 지정된 위성 타일 목록을 동시성 제한(기본 4)으로 조용히 디스크 캐시에 워밍합니다. */
export function prefetchSatTilesToDisk(
  tiles: Array<{ z: number; tx: number; ty: number }>,
  concurrency = 4,
): void {
  if (!SAT_CACHE_DIR || tiles.length === 0) return;
  let cursor = 0;
  const worker = async () => {
    while (cursor < tiles.length) {
      const item = tiles[cursor++];
      await getSatTileUri(item.z, item.tx, item.ty);
    }
  };
  const count = Math.min(concurrency, tiles.length);
  for (let i = 0; i < count; i++) void worker();
}

/** 현재 시점 기준 인접 줌(zoom+1, zoom-1) 블록의 DEM과 C++ 지형 메시를 백그라운드에서 미리 구워 캐시에 올립니다. */
export function prefetchZoomNeighborBlocks(block: RegionalBlockSpec, centerLat: number, centerLon: number): void {
  const clampedLat = Math.max(-82, Math.min(82, centerLat));
  const candidates: number[] = [];
  if (block.zoom < 12) candidates.push(block.zoom + 1);
  if (block.zoom > 7) candidates.push(block.zoom - 1);
  for (const z of candidates) {
    const spec = buildRegionalBlockSpecAtZoom(clampedLat, centerLon, z);
    const cacheKey = `${spec.key}_${REGIONAL_GRID_W}x${REGIONAL_GRID_H}_1.0`;
    if (isRegionalMeshCached(cacheKey) || prewarmMeshInFlight.has(cacheKey)) continue;
    prewarmMeshInFlight.add(cacheKey);
    void loadRegionalTerrainMesh(spec, { vertExag: 1.0 })
      .catch(() => {})
      .finally(() => { prewarmMeshInFlight.delete(cacheKey); });
  }
}

/** 지상 유휴 시점에 위성 브릿지 진입용 주요 줌(z=9, z=10, 기반 z=8)의 DEM·C++ 메시 및 위성 타일을 미리 구워둡니다. */
export function prewarmRegionalBridge(lat: number, lon: number): void {
  const clampedLat = Math.max(-82, Math.min(82, lat));
  const tiles: Array<{ z: number; tx: number; ty: number }> = [];
  for (const z of [9, 10]) {
    const spec = buildRegionalBlockSpecAtZoom(clampedLat, lon, z);
    const n = Math.pow(2, z);
    for (let dy = 1; dy <= REGIONAL_BLOCK_SIDE - 2; dy++) {
      const ty = Math.max(0, Math.min(n - 1, spec.originTileY + dy));
      for (let dx = 1; dx <= REGIONAL_BLOCK_SIDE - 2; dx++) {
        tiles.push({ z, tx: (((spec.originTileX + dx) % n) + n) % n, ty });
      }
    }
  }
  prefetchSatTilesToDisk(tiles, 4);

  void (async () => {
    for (const z of [9, 10, 8]) {
      const spec = buildRegionalBlockSpecAtZoom(clampedLat, lon, z);
      const cacheKey = `${spec.key}_${REGIONAL_GRID_W}x${REGIONAL_GRID_H}_1.0`;
      if (isRegionalMeshCached(cacheKey) || prewarmMeshInFlight.has(cacheKey)) continue;
      prewarmMeshInFlight.add(cacheKey);
      try { await loadRegionalTerrainMesh(spec, { vertExag: 1.0 }); }
      catch { /* ignore */ }
      finally { prewarmMeshInFlight.delete(cacheKey); }
    }
  })();
}
