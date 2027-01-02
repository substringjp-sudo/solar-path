/**
 * webBinaryCache.ts — 웹 환경에서 MVT 타일·도시 마스크·건물 메시·평탄화 DEM(TBK1)·DEM PNG·JSON 보조 캐시를
 * IndexedDB에 보관해 재방문·재로딩 시 네트워크 다운로드와 CPU 재계산을 건너뛰게 합니다.
 * 용량으로 묶고, 넘치면 오래 안 쓴 것부터 지웁니다(`diskLru.ts`).
 */
import { DiskLru, fitLimit, type LruEntry } from './diskLru';

const OLD_DB_NAME = 'beforeglow_web_binary_cache';
const DB_NAME = 'beforeglow_web_cache_v2';
const DATA = 'data', META = 'meta';
const MB = 1024 * 1024;
/** 브라우저가 허락한 양의 절반까지, 많아도 이만큼 */
const WEB_CACHE_MAX = 1024 * MB, QUOTA_SHARE = 0.5, WEB_CACHE_MIN = 50 * MB;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(DATA);
        req.result.createObjectStore(META, { keyPath: 'name' });
        try { indexedDB.deleteDatabase(OLD_DB_NAME); } catch { /* ignore */ }   // 500칸짜리 옛 캐시(판 번호가 없어 쓸 수 없음)
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => { dbPromise = null; resolve(null); };
      req.onblocked = () => resolve(null);
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

const finished = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = tx.onabort = () => reject(tx.error);
});

const lru = new DiskLru({
  async load() {
    const db = await openDb();
    if (!db) return [];
    return new Promise<LruEntry[]>((resolve) => {
      const req = db.transaction(META, 'readonly').objectStore(META).getAll();
      req.onsuccess = () => resolve(req.result as LruEntry[]);
      req.onerror = () => resolve([]);
    });
  },
  async save(all, dirty) {
    const db = dirty.size ? await openDb() : null;
    if (!db) return;
    const tx = db.transaction(META, 'readwrite'), store = tx.objectStore(META);
    for (const name of dirty) { const e = all.get(name); if (e) store.put(e); }
    await finished(tx);
  },
  async remove(names) {
    const db = names.length ? await openDb() : null;
    if (!db) return;
    for (let i = 0; i < names.length; i += 200) {
      const tx = db.transaction([DATA, META], 'readwrite');
      for (const n of names.slice(i, i + 200)) { tx.objectStore(DATA).delete(n); tx.objectStore(META).delete(n); }
      await finished(tx).catch(() => {});
    }
  },
  async limit(held) {
    const est = await navigator.storage?.estimate?.().catch(() => null);
    return fitLimit(WEB_CACHE_MAX, est?.quota ? est.quota - (est.usage ?? 0) + held : 400 * MB, QUOTA_SHARE, WEB_CACHE_MIN);
  },
});

export async function readWebBinaryCache(key: string): Promise<Uint8Array | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(DATA, 'readonly').objectStore(DATA).get(key);
      req.onsuccess = () => {
        const val = req.result as Uint8Array | undefined;
        if (!(val instanceof Uint8Array) || val.byteLength === 0) { resolve(null); return; }
        lru.touch(key);
        resolve(val);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function writeWebBinaryCache(key: string, bytes: Uint8Array): void {
  if (!bytes || bytes.byteLength === 0) return;
  void openDb().then(async (db) => {
    if (!db) return;
    try {
      // put 이 그 자리에서 복사하므로 따로 복사하지 않음. 큰 버퍼의 일부만 가리키면 버퍼 전체가 저장되니 그때만 잘라 냄
      const whole = bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice(), size = whole.byteLength;
      const tx = db.transaction([DATA, META], 'readwrite');
      tx.objectStore(DATA).put(whole, key);
      tx.objectStore(META).put({ name: key, size, used: Math.floor(Date.now() / 3_600_000) } satisfies LruEntry);
      await finished(tx);
      lru.wrote(key, size);
    } catch (err) {
      // 브라우저가 공간을 더 주지 않음 → 절반을 비워 다음 것부터 저장. 그 밖의 실패(시크릿 모드 등)는 무시
      if ((err as DOMException | null)?.name === 'QuotaExceededError') void lru.open().then(() => lru.prune(lru.bytes / 2));
    }
  });
}

/** 웹 설정의 캐시 비우기 */
export async function clearWebBinaryCache(): Promise<void> {
  lru.reset();
  const db = await openDb();
  if (!db) return;
  const tx = db.transaction([DATA, META], 'readwrite');
  tx.objectStore(DATA).clear();
  tx.objectStore(META).clear();
  await finished(tx).catch(() => {});
}
export async function webBinaryCacheBytes(): Promise<{ bytes: number; files: number }> {
  const db = await openDb();
  if (!db) return { bytes: 0, files: 0 };
  return new Promise((resolve) => {
    const req = db.transaction(META, 'readonly').objectStore(META).getAll();
    req.onsuccess = () => { const all = req.result as LruEntry[]; resolve({ bytes: all.reduce((s, e) => s + e.size, 0), files: all.length }); };
    req.onerror = () => resolve({ bytes: 0, files: 0 });
  });
}
