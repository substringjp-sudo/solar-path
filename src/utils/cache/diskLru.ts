/**
 * diskLru.ts — 디스크 캐시를 용량으로 묶고, 넘치면 오래 안 쓴 것부터 지우는 장부.
 *
 * 파일을 읽을 때마다 디스크에 적지 않습니다. 쓴 때는 시간(hour) 단위로 메모리에 두었다가 모아서 한 번에 저장합니다.
 * 파일이 실제로 어디 있는지는 `LruStore` 가 압니다(앱 = 폴더, 웹 = IndexedDB).
 */
export interface LruEntry { name: string; size: number; /** 마지막으로 쓴 때(1970년부터 몇 시간) */ used: number }

export interface LruStore {
  /** 저장된 장부. 실제로 있는 파일과 맞춘 것 */
  load(): Promise<LruEntry[]>;
  /** 바뀐 것을 저장. `all` 은 전체, `dirty` 는 지난번 저장 뒤 쓴 이름 */
  save(all: ReadonlyMap<string, LruEntry>, dirty: ReadonlySet<string>): Promise<void>;
  remove(names: string[]): Promise<void>;
  /** 이 캐시가 쓸 수 있는 가장 큰 용량(바이트). `held` = 지금 쓰는 양 */
  limit(held: number): Promise<number>;
}

const hourNow = () => Math.floor(Date.now() / 3_600_000);
/** 꽉 차면 이만큼까지 비움 — 한 장 쓸 때마다 지우지 않게 */
const KEEP = 0.9;
const LOAD_DELAY_MS = 12_000, SAVE_DELAY_MS = 20_000;
const MB = 1024 * 1024;

/** 빈 공간(쓰고 있는 것 포함)의 몫과 정한 최대 중 작은 쪽. 아무리 좁아도 `floor` 는 씀 */
export function fitLimit(max: number, room: number, share: number, floor: number): number {
  return Math.max(floor, Math.min(max, Number.isFinite(room) ? room * share : max));
}

export class DiskLru {
  private entries = new Map<string, LruEntry>();
  private dirty = new Set<string>();
  private total = 0;
  private loaded: Promise<void> | null = null;
  private ready = false;
  private epoch = 0;
  private checkAt = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private pruning: Promise<void> | null = null;

  constructor(private store: LruStore, private delayMs = LOAD_DELAY_MS) {}

  /** 읽었음 */
  touch(name: string): void {
    const e = this.entries.get(name), used = hourNow();
    if (e) {
      if (e.used === used) return;
      e.used = used;
    } else if (this.ready) return;   // 장부에 없는 이름: 방금 지웠거나 다른 탭이 씀
    else this.entries.set(name, { name, size: -1, used });   // 크기는 장부를 읽을 때 채움
    this.mark(name);
  }

  /** 새로 썼음 */
  wrote(name: string, size: number): void {
    const old = this.entries.get(name);
    this.total += size - Math.max(0, old?.size ?? 0);
    this.entries.set(name, { name, size, used: hourNow() });
    this.mark(name);
    if (this.ready && this.total >= this.checkAt) void this.prune();
  }

  /** 모두 지웠음(설정의 캐시 비우기) */
  reset(): void {
    this.epoch++;
    this.entries.clear();
    this.dirty.clear();
    this.total = 0;
    this.checkAt = 0;
  }

  get bytes(): number { return this.total; }

  private mark(name: string): void {
    this.dirty.add(name);
    if (!this.ready) { void this.open(); return; }
    this.saveTimer ??= setTimeout(() => { this.saveTimer = null; void this.flush(); }, SAVE_DELAY_MS);
  }

  /** 장부를 읽음. 첫 화면이 바쁠 때를 피해 조금 뒤에 */
  open(): Promise<void> {
    return this.loaded ??= (async () => {
      if (this.delayMs > 0) await new Promise<void>((r) => setTimeout(r, this.delayMs));
      const epoch = this.epoch;
      const saved = await this.store.load().catch(() => [] as LruEntry[]);
      if (epoch === this.epoch) {
        for (const s of saved) {
          const now = this.entries.get(s.name);
          if (!now) this.entries.set(s.name, s);
          else if (now.size < 0) now.size = s.size;
        }
      }
      this.total = 0;
      for (const [name, e] of this.entries) { if (e.size < 0) this.entries.delete(name); else this.total += e.size; }
      this.ready = true;
      await this.prune();
      await this.flush();
    })();
  }

  async flush(): Promise<void> {
    if (!this.ready || !this.dirty.size) return;
    const dirty = this.dirty;
    this.dirty = new Set();
    await this.store.save(this.entries, dirty).catch(() => {});
  }

  /** 한도를 넘었으면 오래 안 쓴 것부터 지움. `target` 을 주면 거기까지 */
  prune(target?: number): Promise<void> {
    return this.pruning ??= (async () => {
      try {
        const limit = await this.store.limit(this.total).catch(() => 200 * MB);
        this.checkAt = Math.max(limit, target === undefined ? 0 : target);
        const goal = target ?? (this.total > limit ? limit * KEEP : Infinity);
        if (this.total <= goal) return;
        const byHour = new Map<number, LruEntry[]>();
        for (const e of this.entries.values()) {
          const g = byHour.get(e.used);
          if (g) g.push(e); else byHour.set(e.used, [e]);
        }
        const out: string[] = [];
        for (const h of [...byHour.keys()].sort((a, b) => a - b)) {
          for (const e of byHour.get(h)!) {
            if (this.total <= goal) break;
            this.entries.delete(e.name);
            this.dirty.delete(e.name);
            this.total -= e.size;
            out.push(e.name);
          }
        }
        await this.store.remove(out).catch(() => {});
        await this.store.save(this.entries, new Set()).catch(() => {});
      } finally { this.pruning = null; }
    })();
  }
}
