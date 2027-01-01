/**
 * netGate.ts — 동시 요청 수 제한 + 우선순위(2026-12-13).
 * 위성 49장 + 고도 49장 + 미리 받기 고리가 한꺼번에 나가면 Android(호스트당 5~6 연결)에서 대기열이 길어져 지금 필요한 블록이 늦어진다.
 * 'hi'(지금 보려는 블록)는 'lo'(미리 받기)보다 먼저 나가고, 같은 키가 대기 중일 때 'hi' 로 다시 부르면 앞으로 당긴다.
 */
type Prio = 'hi' | 'lo';
interface Entry<T = unknown> { key: string; fn: () => Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void; promise: Promise<T>; }

export class NetGate {
  private active = 0;
  private hi: Entry[] = [];
  private lo: Entry[] = [];
  private queued = new Map<string, Entry>();
  constructor(private readonly max: number) {}

  run<T>(key: string, prio: Prio, fn: () => Promise<T>): Promise<T> {
    const q = this.queued.get(key) as Entry<T> | undefined;
    if (q) {
      if (prio === 'hi') {
        const i = this.lo.indexOf(q as Entry);
        if (i >= 0) { this.lo.splice(i, 1); this.hi.push(q as Entry); }
      }
      return q.promise;
    }
    let resolve!: (v: T) => void, reject!: (e: unknown) => void;
    const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
    const e: Entry<T> = { key, fn, resolve, reject, promise };
    this.queued.set(key, e as Entry);
    (prio === 'hi' ? this.hi : this.lo).push(e as Entry);
    this.pump();
    return promise;
  }

  /** 대기 중이면 앞으로 당긴다(이미 나간 요청이면 무시). */
  bump(key: string): void {
    const q = this.queued.get(key);
    const i = q ? this.lo.indexOf(q) : -1;
    if (q && i >= 0) { this.lo.splice(i, 1); this.hi.push(q); }
  }

  /** 대기 중인 '지금' 요청을 모두 미리 받기로 낮춘다(보려던 곳이 바뀜). 다시 필요한 것은 run('hi') · bump 가 앞으로 당긴다. */
  demoteHigh(): void {
    this.lo = this.hi.concat(this.lo);
    this.hi = [];
  }

  /** 대기 중인 미리 받기를 모두 버린다(시점이 크게 바뀐 뒤 낡은 요청 정리). */
  dropLow(): void {
    for (const e of this.lo) { this.queued.delete(e.key); e.reject(new Error('dropped')); }
    this.lo = [];
  }

  private pump(): void {
    while (this.active < this.max) {
      const e = this.hi.shift() ?? this.lo.shift();
      if (!e) return;
      this.queued.delete(e.key);
      this.active++;
      e.fn().then(e.resolve, e.reject).finally(() => { this.active--; this.pump(); });
    }
  }
}
