/**
 * webGpuBakeCache.ts — 웹 환경에서 3D 구름 노이즈·대기 산란표(LUT) 바이너리를
 * IndexedDB에 보관해 재접속 시 GPU 재굽기를 건너뛰게 합니다.
 */

const DB_NAME = 'beforeglow_gpu_bake_cache';
const STORE_NAME = 'blobs';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => resolve(null);
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

export async function readWebGpuBakeCache(name: string): Promise<Uint8Array | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(name);
      req.onsuccess = () => {
        const val = req.result;
        if (val instanceof Uint8Array && val.byteLength > 0) {
          resolve(val);
        } else if (val instanceof ArrayBuffer && val.byteLength > 0) {
          resolve(new Uint8Array(val));
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function writeWebGpuBakeCache(name: string, bytes: Uint8Array): void {
  if (!bytes || bytes.byteLength === 0) return;
  void openDb().then((db) => {
    if (!db) return;
    try {
      // 호출자가 이후 버퍼를 재사용해도 안전하도록 독립 복사본을 저장
      const copy = new Uint8Array(bytes);
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(copy, name);
    } catch {
      // 시크릿 모드·용량 초과 등 저장 실패는 무시하고 다음 실행에 재굽기
    }
  });
}
