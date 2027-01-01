/**
 * zipWorker.ts — 웹 gzip · gunzip 을 전용 Web Worker 에서.
 *
 * 브라우저 `CompressionStream` / `DecompressionStream` 은 **부른 스레드에서** 돕니다(별도 스레드 아님) — 큰 건물 메시를
 * 화면 스레드에서 압축하면 3~4초 통째로 멈췄습니다. 굽기용 WASM 워커와 따로 두어 긴 압축이 굽기를 막지 않게 하고,
 * 압축 · 풀기도 워커를 나눠 긴 압축 뒤에 타일 풀기가 줄 서지 않게 합니다.
 * 워커를 못 쓰는 곳(폰 · Node · 막힌 브라우저)은 null — 호출 측이 예전 길로 갑니다.
 */
export type ZipKind = 'gzip' | 'gunzip';

const SCRIPT = `
'use strict';
self.onmessage = async (ev) => {
  const { id, kind, buf } = ev.data;
  try {
    const S = kind === 'gzip' ? new CompressionStream('gzip') : new DecompressionStream('gzip');
    const out = await new Response(new Blob([buf]).stream().pipeThrough(S)).arrayBuffer();
    self.postMessage({ id, buf: out }, [out]);
  } catch (e) {
    self.postMessage({ id, buf: null });
  }
};
`;

interface ZipWorker { worker: Worker; waiting: Map<number, (v: Uint8Array | null) => void> }
const workers: Partial<Record<ZipKind, ZipWorker | null>> = {};
let nextId = 1;

function workerFor(kind: ZipKind): ZipWorker | null {
  const have = workers[kind];
  if (have !== undefined) return have;
  if (typeof window === 'undefined' || typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL?.createObjectURL !== 'function'
    || typeof (kind === 'gzip' ? globalThis.CompressionStream : globalThis.DecompressionStream) !== 'function') return (workers[kind] = null);
  try {
    const url = URL.createObjectURL(new Blob([SCRIPT], { type: 'application/javascript' }));
    const w: ZipWorker = { worker: new Worker(url), waiting: new Map() };
    w.worker.onmessage = (ev: MessageEvent) => {
      const done = w.waiting.get(ev.data?.id);
      w.waiting.delete(ev.data?.id);
      done?.(ev.data.buf instanceof ArrayBuffer ? new Uint8Array(ev.data.buf) : null);
    };
    w.worker.onerror = () => {   // 워커를 못 띄움 · 죽음 → 기다리던 것은 예전 길로, 다시 띄우지 않음
      workers[kind] = null;
      w.waiting.forEach((done) => done(null));
      w.waiting.clear();
      w.worker.terminate();
    };
    return (workers[kind] = w);
  } catch {
    return (workers[kind] = null);
  }
}

/** 보통은 bytes 를 복사해 보냅니다(워커가 실패하면 호출 측이 그대로 다시 씀). `give` 면 복사 없이 넘겨 bytes 가 비게 됩니다. */
export function zipInWorker(kind: ZipKind, bytes: Uint8Array, give = false): Promise<Uint8Array | null> {
  const w = workerFor(kind);
  if (!w) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = nextId++;
    w.waiting.set(id, resolve);
    try {
      w.worker.postMessage({ id, kind, buf: bytes }, give ? [bytes.buffer as ArrayBuffer] : []);
    } catch {
      w.waiting.delete(id);
      resolve(null);
    }
  });
}
