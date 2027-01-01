/**
 * 같은 것을 동시에 여러 곳이 부르면 한 번만 받아 나눠 줍니다.
 * 부른 쪽이 취소하면 그쪽만 끊기고, 기다리는 곳이 하나도 없을 때만 받기를 멈춥니다.
 */
export function createInFlightShare<T>() {
  const jobs = new Map<string, { promise: Promise<T>; ctl: AbortController; waiting: number }>();
  const abortError = () => { const e = new Error('Aborted'); e.name = 'AbortError'; return e; };

  return (key: string, signal: AbortSignal | undefined, start: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    if (signal?.aborted) return Promise.reject(abortError());
    let job = jobs.get(key);
    if (!job) {
      const ctl = new AbortController();
      const made = { ctl, waiting: 0, promise: start(ctl.signal).finally(() => { if (jobs.get(key) === made) jobs.delete(key); }) };
      made.promise.catch(() => {});   // 모두 떠난 뒤의 실패가 처리 안 된 오류로 남지 않게
      jobs.set(key, made);
      job = made;
    }
    const mine = job;
    mine.waiting++;
    return new Promise<T>((resolve, reject) => {
      let left = false;
      const leave = () => {
        if (left) return;
        left = true;
        signal?.removeEventListener('abort', onAbort);
        if (--mine.waiting === 0 && jobs.get(key) === mine) { jobs.delete(key); mine.ctl.abort(); }
      };
      const onAbort = () => { leave(); reject(abortError()); };
      signal?.addEventListener('abort', onAbort, { once: true });
      mine.promise.then((v) => { leave(); resolve(v); }, (e) => { leave(); reject(e); });
    });
  };
}
