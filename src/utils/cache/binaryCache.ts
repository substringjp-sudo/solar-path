/**
 * binaryCache.ts — MVT 타일·도시 마스크·평탄화 DEM 패치 등 공용 바이너리 디스크 캐시 어댑터.
 *
 * 기존에 mvtTiles.ts 내부에 섞여 있던 공용 바이너리 캐시 인터페이스를 분리해
 * demBuildingFlatten.ts 등 다른 모듈이 mvtTiles.ts 에 불필요하게 결합되지 않도록 합니다.
 */
export type BinaryDiskCacheAdapter = {
  read(key: string): Promise<Uint8Array | null>;
  write(key: string, bytes: Uint8Array): void;
};

let diskCacheAdapter: BinaryDiskCacheAdapter | null = null;

/** 앱 기동 시 네이티브 파일시스템 기반 바이너리 디스크 캐시를 연결합니다(Node 하네스 호환 유지). */
export function setMvtDiskCacheAdapter(adapter: BinaryDiskCacheAdapter | null): void {
  diskCacheAdapter = adapter;
}

export function getMvtDiskCacheAdapter(): BinaryDiskCacheAdapter | null {
  return diskCacheAdapter;
}

export async function readAuxBinaryCache(key: string): Promise<Uint8Array | null> {
  if (!diskCacheAdapter) return null;
  try {
    return await diskCacheAdapter.read(key);
  } catch {
    return null;
  }
}

export function writeAuxBinaryCache(key: string, bytes: Uint8Array): void {
  if (!diskCacheAdapter) return;
  try {
    diskCacheAdapter.write(key, bytes);
  } catch {
    // ignore disk cache write failure
  }
}
