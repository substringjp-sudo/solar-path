/**
 * panPredictor.ts — 지도를 빠르게 끌 때 "곧 있을 자리"를 미리 추정한다(2026-12-13).
 * 블록 고르기가 현재 시점이 아니라 0.9초 뒤 예상 위치를 보게 해 새 블록 · 고도를 일찍 받기 시작하고, 미리 받기도 이동 방향으로 일찍 건다.
 */
export class PanPredictor {
  private lat = 0; private lon = 0; private t = 0;
  private vLat = 0; private vLon = 0; // °/s, 지수 평활
  private lastPrefetchMs = 0;

  /** 새 시점을 기록하고 평활 속도를 갱신. */
  update(lat: number, lon: number, nowMs: number): void {
    const dt = (nowMs - this.t) / 1000;
    if (this.t > 0 && dt > 0.004 && dt < 0.5) {
      const dLon = ((lon - this.lon + 540) % 360) - 180;
      const k = Math.min(1, dt / 0.15);
      this.vLat += ((lat - this.lat) / dt - this.vLat) * k;
      this.vLon += (dLon / dt - this.vLon) * k;
    } else if (dt >= 0.5) { this.vLat = 0; this.vLon = 0; }
    this.lat = lat; this.lon = lon; this.t = nowMs;
  }

  /** `horizonSec` 뒤 예상 위치. 한 블록 폭의 `maxFrac` 를 넘지 않게 자른다. */
  predict(lat: number, lon: number, horizonSec: number, maxDeg: number): { lat: number; lon: number } {
    const idle = (Date.now() - this.t) / 1000;
    const f = idle > 0.3 ? 0 : horizonSec;
    const dLat = Math.max(-maxDeg, Math.min(maxDeg, this.vLat * f));
    const dLon = Math.max(-maxDeg, Math.min(maxDeg, this.vLon * f));
    return { lat: Math.max(-82, Math.min(82, lat + dLat)), lon: ((lon + dLon + 540) % 360) - 180 };
  }

  /** 이동 방향(화면 기준 x=동, y=남) — prefetchRing 용. */
  dir(): { x: number; y: number } { return { x: this.vLon, y: -this.vLat }; }

  /** 미리 받기를 너무 자주 걸지 않게 0.4초에 한 번만 true. */
  prefetchDue(nowMs: number): boolean {
    if (nowMs - this.lastPrefetchMs < 400) return false;
    this.lastPrefetchMs = nowMs;
    return true;
  }
}
