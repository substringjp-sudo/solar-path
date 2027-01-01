/**
 * webBinaryCache.ts — 웹 환경에서 MVT 타일·도시 마스크·건물 메시·평탄화 DEM(TBK1)·DEM PNG·JSON 보조 캐시를
 * IndexedDB에 영구 보관(LRU 상한 적용)해 재방문·재로딩 시 네트워크 다운로드와 CPU 재계산을 건너뛰게 합니다.
 */

const DB_NAME = 'beforeglow_web_binary_cache';
const STORE_NAME = 'entries';
const DB_VERSION = 1;
const MAX_ENTRIES = 500;
const PRUNE_EVERY_WRITES = 40;

interface CacheRecord {
  key: string;
  ts: number;
  bytes: Uint8Array;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
let writesSincePrune = 0;
let pruneRunning = false;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('ts', 'ts', { unique: false });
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

async function pruneOldEntriesIfNeeded(db: IDBDatabase): Promise<void> {
  if (pruneRunning) return;
  pruneRunning = true;
  try {
    const count = await new Promise<number>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).count();
        req.onsuccess = () => resolve(typeof req.result === 'number' ? req.result : 0);
        req.onerror = () => resolve(0);
      } catch {
        resolve(0);
      }
    });
    if (count <= MAX_ENTRIES) return;
    const toRemove = count - Math.floor(MAX_ENTRIES * 0.85);
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const idx = tx.objectStore(STORE_NAME).index('ts');
        let removed = 0;
        const curReq = idx.openCursor();
        curReq.onsuccess = () => {
          const cursor = curReq.result;
          if (!cursor || removed >= toRemove) {
            resolve();
            return;
          }
          cursor.delete();
          removed++;
          cursor.continue();
        };
        curReq.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  } finally {
    pruneRunning = false;
  }
}

export async function readWebBinaryCache(key: string): Promise<Uint8Array | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const rec = req.result as Partial<CacheRecord> | undefined;
        const val = rec?.bytes;
        if (val instanceof Uint8Array && val.byteLength > 0) {
          resolve(val);
        } else if (val && (val as unknown) instanceof ArrayBuffer && (val as unknown as ArrayBuffer).byteLength > 0) {
          resolve(new Uint8Array(val as unknown as ArrayBuffer));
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

export function writeWebBinaryCache(key: string, bytes: Uint8Array): void {
  if (!bytes || bytes.byteLength === 0) return;
  void openDb().then((db) => {
    if (!db) return;
    try {
      // put 이 그 자리에서 복사하므로 따로 복사하지 않음. 큰 버퍼의 일부만 가리키면 버퍼 전체가 저장되니 그때만 잘라 냄
      const whole = bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ key, ts: Date.now(), bytes: whole } as CacheRecord);
      if (++writesSincePrune >= PRUNE_EVERY_WRITES) {
        writesSincePrune = 0;
        void pruneOldEntriesIfNeeded(db);
      }
    } catch {
      // 시크릿 모드·용량 초과 등 저장 실패 무시
    }
  });
}
