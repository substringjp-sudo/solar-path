/**
 * cachedRangeSource.ts — 서버 묶음 파일(PMTiles)에서 읽은 조각을 기기에 남김.
 *
 * 서버 파일은 한 번 올리면 바뀌지 않고 새로 구우면 이름의 판 번호가 오르므로(`tools/geo/publish-r2.py`), 파일 이름과 자리만으로 저장합니다.
 * 머리말 · 목차는 늘 남기고, 타일은 `keepTiles` 일 때만(따로 저장하는 종류를 두 번 남기지 않게).
 */
import type { RangeResponse, Source } from 'pmtiles';
import { readAuxBinaryCache, writeAuxBinaryCache } from '../cache/binaryCache';

const HEADER_BYTES = 127;
/** 새로고침 · 깨진 조각을 만난 뒤 이 시각까지는 서버부터 읽음 */
let serverFirstUntil = 0;
export function preferServer(ms: number): void { serverFirstUntil = Math.max(serverFirstUntil, Date.now() + ms); }

export class CachedRangeSource implements Source {
  private netErrors = new WeakSet<object>();
  /** 머리말에 적힌 타일 자리의 시작. 이보다 앞은 목차 */
  private tilesAt = 0;
  private name: string;

  constructor(private inner: Source, url: string, private keepTiles: boolean) {
    this.name = url.split(/[?#]/)[0].split('/').pop()!.replace(/\W+/g, '_');
  }

  getKey(): string { return this.inner.getKey(); }
  /** 서버에서 못 받은 것인가(아니면 받은 내용이 깨진 것) */
  isNetError(err: unknown): boolean { return typeof err === 'object' && err !== null && this.netErrors.has(err); }

  async getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
    const keep = this.keepTiles || offset === 0 || offset < this.tilesAt;
    const key = `rng1/${this.name}/${offset}_${length}`;
    const load = async () => {
      const kept = keep ? await readAuxBinaryCache(key) : null;
      return kept && this.whole(kept, offset, length) ? kept : null;
    };
    const serverFirst = Date.now() < serverFirstUntil;
    if (keep && !serverFirst) {
      const kept = await load();
      if (kept) return { data: this.seen(kept, offset) };
    }
    try {
      const got = await this.inner.getBytes(offset, length, signal, etag);
      const bytes = new Uint8Array(got.data);
      if (offset === 0) this.seen(bytes, 0);
      if (keep && this.whole(bytes, offset, length)) writeAuxBinaryCache(key, bytes.slice());
      return got;
    } catch (err) {
      const kept = serverFirst && !signal?.aborted ? await load() : null;
      if (kept) return { data: this.seen(kept, offset) };
      if (typeof err === 'object' && err !== null) this.netErrors.add(err);
      throw err;
    }
  }

  /** 잘리지 않은 온전한 조각인가. 첫 조각은 파일이 더 작으면 짧을 수 있음 */
  private whole(b: Uint8Array, offset: number, length: number): boolean {
    if (offset === 0) return b.byteLength > HEADER_BYTES && b.byteLength <= length && b[0] === 0x50 && b[1] === 0x4d;
    return b.byteLength === length;
  }

  private seen(b: Uint8Array, offset: number): ArrayBuffer {
    if (offset === 0 && b.byteLength > HEADER_BYTES) {
      const v = new DataView(b.buffer, b.byteOffset);
      this.tilesAt = v.getUint32(56, true) + v.getUint32(60, true) * 2 ** 32;
    }
    return b.slice().buffer as ArrayBuffer;
  }
}
