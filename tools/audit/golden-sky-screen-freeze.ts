// 렌더 시험 전용 — 시계 · 난수 · 네트워크를 고정합니다(앱 모듈보다 먼저 불러야 함).
const FIXED = Date.UTC(2026, 5, 21, 9, 30, 0); // 2026-06-21 18:30 KST — 해 지기 전 맑은 저녁
const RealDate = Date;
let tick = 0;
class FrozenDate extends RealDate {
  constructor(...a: any[]) { if (a.length === 0) super(FIXED + tick); else super(...(a as [any])); }
  static now() { return FIXED + tick; }
}
(globalThis as any).Date = FrozenDate;
let seed = 12345;
Math.random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
(window as any).__fetchLog = [] as string[];
// 날씨 요청은 그럴듯한 합성 응답(고정 값)으로, 나머지는 끊김으로 답합니다 — 성공 경로와 실패 경로를 모두 시험하려고 시나리오가 켜고 끕니다.
(window as any).__weatherOk = true;
function fakeHourly(url: string, i: number) {
  const m = url.match(/[?&]hourly=([^&]+)/);
  const vars = m ? m[1].split(',') : [];
  const d = (url.match(/start_date=([\d-]+)/) || [])[1] || '2026-06-21';
  const time = Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`);
  const hourly: Record<string, any> = { time };
  vars.forEach((v, vi) => {
    hourly[v] = time.map((_, h) => {
      const base = Math.abs(Math.sin((i + 1) * 1.7 + vi * 0.9 + h * 0.31));
      if (/cloud_cover/.test(v)) return Math.round(base * 100);
      if (v === 'relative_humidity_2m') return Math.round(40 + base * 50);
      if (v === 'pressure_msl') return Math.round(1008 + base * 10);
      if (v === 'visibility') return Math.round(8000 + base * 20000);
      if (/irradiance|radiation/.test(v)) return h > 5 && h < 19 ? Math.round(base * 600) : 0;
      if (v === 'precipitation') return base > 0.9 ? 0.4 : 0;
      if (v === 'temperature_2m') return Math.round((12 + base * 14) * 10) / 10;
      return Math.round(base * 100) / 10;
    });
  });
  return { latitude: 37.5, longitude: 127, utc_offset_seconds: 32400, timezone: 'Asia/Seoul', elevation: 38, hourly };
}
(globalThis as any).fetch = (u: any) => {
  const url = String(u);
  (window as any).__fetchLog.push(url.slice(0, 140));
  const ok = (body: any) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  if ((window as any).__weatherOk && /api\.open-meteo\.com\/v1\/forecast/.test(url)) {
    const lat = (url.match(/latitude=([^&]+)/) || [])[1] || '';
    const n = lat.split(',').length;
    return ok(n > 1 ? Array.from({ length: n }, (_, i) => fakeHourly(url, i)) : fakeHourly(url, 0));
  }
  if ((window as any).__weatherOk && /v1\/elevation/.test(url)) {
    const n = ((url.match(/latitude=([^&]+)/) || [])[1] || '').split(',').length;
    return ok({ elevation: Array.from({ length: n }, (_, i) => 30 + (i % 7) * 12) });
  }
  return Promise.reject(new Error('offline(golden)'));
};
(window as any).__advanceClock = (ms: number) => { tick += ms; };
// 고정 시계에서도 타이머는 진짜로 돕니다(효과 · 지연 호출이 끝나도록).
(window as any).requestAnimationFrame = (cb: any) => setTimeout(() => cb(FIXED + tick), 16);
// SkyScene3D 의 ref 핸들을 붙잡아 둡니다(진짜 장면을 올린 시험에서 getter · setter 를 찔러 봄).
import * as ReactNS from 'react';
const R: any = (ReactNS as any).default ?? ReactNS;
(window as any).__handles = [] as any[];
const origUIH = R.useImperativeHandle;
R.useImperativeHandle = (ref: any, create: any, deps: any) => origUIH(ref, () => { const h = create(); if (h && typeof h.getRenderState === 'function') (window as any).__handles.push(h); return h; }, deps);
export {};
