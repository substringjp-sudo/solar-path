/**
 * satTileCache.ts — Esri World Imagery 위성 타일 로컬 디스크 캐시 및 인접 줌 DEM·메시·위성 선제 프리패치.
 */
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { esriWorldImageryUrl } from './satelliteBridgeTiles';
import { fetchCustomSatTileBytes } from '../geo/geoTileRouter';
import {
  REGIONAL_BLOCK_SIDE,
  REGIONAL_GRID_H,
  REGIONAL_GRID_W,
  buildRegionalBlockSpecAtZoom,
  isRegionalMeshCached,
  loadRegionalTerrainMesh,
  regionalZoomForLonDelta,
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
const MAX_WEB_SAT_BLOBS = 256;

let dirEnsured = false;
let savesSincePrune = 0;
let pruneRunning = false;
const inFlightDownload = new Map<string, Promise<string>>();
const webSatBlobCache = new Map<string, string>();
const prewarmMeshInFlight = new Set<string>();

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function uint8ToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  let out = '';
  for (let i = 0; i < len; i += 3) {
    const a = bytes[i];
    const b = i + 1 < len ? bytes[i + 1] : 0;
    const c = i + 2 < len ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64_CHARS[(n >> 18) & 63];
    out += B64_CHARS[(n >> 12) & 63];
    out += i + 1 < len ? B64_CHARS[(n >> 6) & 63] : '=';
    out += i + 2 < len ? B64_CHARS[n & 63] : '=';
  }
  return out;
}

function detectSatImageType(bytes: Uint8Array): { mime: string; ext: string } {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (bytes.length >= 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return { mime: 'image/jpeg', ext: 'jpg' };
}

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

/** 로컬 디스크 캐시(또는 웹 PMTiles 블롭 캐시)에서 위성 타일 URI를 반환(없으면 자체 PMTiles → Esri 순으로 조회). */
export async function getSatTileUri(z: number, tx: number, ty: number): Promise<string> {
  const remoteUrl = esriWorldImageryUrl(z, tx, ty);
  const key = `${z}_${tx}_${ty}`;

  if (!SAT_CACHE_DIR) {
    const cachedBlob = webSatBlobCache.get(key);
    if (cachedBlob) return cachedBlob;
    const existingWeb = inFlightDownload.get(key);
    if (existingWeb) return existingWeb;

    const webJob = (async () => {
      try {
        const customBytes = await fetchCustomSatTileBytes(z, tx, ty);
        if (customBytes && customBytes.byteLength > 256 && typeof URL !== 'undefined' && typeof Blob !== 'undefined') {
          const { mime } = detectSatImageType(customBytes);
          const copy = new Uint8Array(customBytes.byteLength);
          copy.set(customBytes);
          const blobUrl = URL.createObjectURL(new Blob([copy.buffer], { type: mime }));
          if (webSatBlobCache.size >= MAX_WEB_SAT_BLOBS) {
            const oldestKey = webSatBlobCache.keys().next().value;
            if (oldestKey !== undefined) {
              const oldestUrl = webSatBlobCache.get(oldestKey);
              webSatBlobCache.delete(oldestKey);
              if (oldestUrl) URL.revokeObjectURL(oldestUrl);
            }
          }
          webSatBlobCache.set(key, blobUrl);
          return blobUrl;
        }
      } catch { /* fallback to Esri */ }
      finally {
        inFlightDownload.delete(key);
      }
      return remoteUrl;
    })();
    inFlightDownload.set(key, webJob);
    return webJob;
  }

  const existing = inFlightDownload.get(key);
  if (existing) return existing;

  const job = (async () => {
    const localJpgUri = `${SAT_CACHE_DIR}${key}.jpg`;
    const localPngUri = `${SAT_CACHE_DIR}${key}.png`;
    const tmpUri = `${SAT_CACHE_DIR}.tmp_${key}_${++satTmpSeq}.jpg`;
    try {
      await ensureSatCacheDir();
      const infoJpg = await FileSystem.getInfoAsync(localJpgUri);
      if (infoJpg.exists && infoJpg.size && infoJpg.size > 512) return localJpgUri;
      const infoPng = await FileSystem.getInfoAsync(localPngUri);
      if (infoPng.exists && infoPng.size && infoPng.size > 512) return localPngUri;
      if (LEGACY_SAT_CACHE_DIR) {
        const legacyUri = `${LEGACY_SAT_CACHE_DIR}${key}.jpg`;
        const legacyInfo = await FileSystem.getInfoAsync(legacyUri);
        if (legacyInfo.exists && legacyInfo.size && legacyInfo.size > 512) return legacyUri;
      }

      // 1) 자체 PMTiles 위성 타일 우선 조회
      try {
        const customBytes = await fetchCustomSatTileBytes(z, tx, ty);
        if (customBytes && customBytes.byteLength > 256) {
          const { ext } = detectSatImageType(customBytes);
          const targetUri = ext === 'png' ? localPngUri : localJpgUri;
          const customTmp = `${SAT_CACHE_DIR}.tmp_${key}_${++satTmpSeq}.${ext}`;
          await FileSystem.writeAsStringAsync(customTmp, uint8ToBase64(customBytes), {
            encoding: FileSystem.EncodingType.Base64,
          });
          await FileSystem.deleteAsync(targetUri, { idempotent: true }).catch(() => {});
          await FileSystem.moveAsync({ from: customTmp, to: targetUri });
          if (++savesSincePrune >= PRUNE_EVERY_SAVES) {
            savesSincePrune = 0;
            void pruneSatDiskCacheIfNeeded();
          }
          return targetUri;
        }
      } catch { /* fallback to Esri */ }

      // 2) 미커버 권역·줌은 기존 Esri World Imagery로 자동 폴백
      const res = await downloadWithTimeout(remoteUrl, tmpUri, SAT_DOWNLOAD_TIMEOUT_MS);
      if (res.status === 200) {
        const saved = await FileSystem.getInfoAsync(tmpUri);
        if (saved.exists && saved.size && saved.size > 512) {
          await FileSystem.deleteAsync(localJpgUri, { idempotent: true }).catch(() => {});
          await FileSystem.moveAsync({ from: tmpUri, to: localJpgUri });
          if (++savesSincePrune >= PRUNE_EVERY_SAVES) {
            savesSincePrune = 0;
            void pruneSatDiskCacheIfNeeded();
          }
          return localJpgUri;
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
    void loadRegionalTerrainMesh(spec, { vertExag: 1.0, prio: 'lo' })
      .catch(() => {})
      .finally(() => { prewarmMeshInFlight.delete(cacheKey); });
  }
}

/** 위성으로 오르기 직전, 오르는 동안 실제로 보게 될 확대 폭(`lonDeltas`)의 블록과 그 아래 기반 블록(줌 −2)을 미리 받아 둡니다. */
export function prewarmRegionalBridge(lat: number, lon: number, lonDeltas: number[]): void {
  const clampedLat = Math.max(-82, Math.min(82, lat));
  const tiles: Array<{ z: number; tx: number; ty: number }> = [];
  const fine = [...new Set(lonDeltas.map((d) => regionalZoomForLonDelta(d)))];
  const zooms = [...new Set([...fine, ...fine.map((z) => Math.max(6, z - 2))])];
  for (const z of fine) {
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
    for (const z of zooms) {
      const spec = buildRegionalBlockSpecAtZoom(clampedLat, lon, z);
      const cacheKey = `${spec.key}_${REGIONAL_GRID_W}x${REGIONAL_GRID_H}_1.0`;
      if (isRegionalMeshCached(cacheKey) || prewarmMeshInFlight.has(cacheKey)) continue;
      prewarmMeshInFlight.add(cacheKey);
      try { await loadRegionalTerrainMesh(spec, { vertExag: 1.0, prio: 'lo' }); }
      catch { /* ignore */ }
      finally { prewarmMeshInFlight.delete(cacheKey); }
    }
  })();
}
