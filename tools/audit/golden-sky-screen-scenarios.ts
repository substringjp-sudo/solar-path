// 렌더 시험의 장면 목록 — 스토어 · props 변형과 몇 가지 눌러 보기.
import { useCelestialStore } from '../../src/store/useCelestialStore';
export interface Scenario { name: string; store?: Record<string, any>; props?: Record<string, any>; settleMs?: number; offline?: boolean; steps?: Array<(host: HTMLElement) => Promise<void> | void>; }
const text = (host: HTMLElement, t: string, idx = -1) => {
  const all = Array.from(host.querySelectorAll('*')).filter(e => (e.textContent || '').trim() === t);
  if (!all.length) throw new Error('버튼 글자를 못 찾음: ' + t);
  return (idx < 0 ? all[all.length - 1] : all[Math.min(idx, all.length - 1)]) as HTMLElement;
};
const click = (t: string, idx = -1) => (host: HTMLElement) => { const el = text(host, t, idx); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); };
// 날씨 모듈의 메모리 캐시가 장면 사이에 남으므로, 끊김 시험은 다른 자리(부산)에서 합니다.
const BUSAN = { location: { coords: { latitude: 35.1796, longitude: 129.0756, altitude: 10, accuracy: 5, altitudeAccuracy: 5, heading: 0, speed: 0 }, timestamp: 0 } };
const EXP = { isCacheHydrated: true, expertMode: true };
const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const until = async (what: string, f: () => boolean, ms = 8000) => { for (let t = 0; t < ms; t += 50) { if (f()) return; await wait(50); } throw new Error('기다려도 안 됨: ' + what); };
/** 높이 다이얼을 끝까지 올리고 위성 버튼으로 나갔다가 착륙 — 눈높이 1.6 m · 줌 1× 로 돌아와야 합니다(3D 를 껍데기로 바꾼 시험에서는 건너뜀). */
const travelAndLand = async (host: HTMLElement) => {
  const w = window as any, h = w.__handles?.[w.__handles.length - 1];
  if (!h?.landToGround) return;
  const stage = () => useCelestialStore.getState().viewStage;
  const has = (re: RegExp) => re.test(host.querySelector('[data-testid="sandbox-master-dial"]')?.textContent || '');
  const drag = async (el: Element, dx: number) => {
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const fire = (t: string, cx: number) => el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, clientX: cx, clientY: y, screenX: cx, screenY: y, button: 0, buttons: t === 'mouseup' ? 0 : 1 }));
    fire('mousedown', x); for (let i = 1; i <= 12; i++) { fire('mousemove', x + (dx * i) / 12); await wait(20); } fire('mouseup', x + dx);
  };
  text(host, '높이').dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await until('위성 버튼', () => !!host.querySelector('[data-testid="dial-enter-satellite"]'));
  await drag(host.querySelector('[data-testid="ruler-track"]')!, -400);
  await until('눈높이 400 m', () => has(/400 ?m/));
  host.querySelector('[data-testid="dial-enter-satellite"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await until('위성 단계', () => stage() === 'satellite');
  await wait(2500);
  text(host, '착륙').dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await until('지상 단계', () => stage() === 'ground');
  await wait(2500);
  if (!has(/1\.6 ?m/) || !has(/1(\.0)?×/)) throw new Error('착륙 뒤 눈높이 · 줌이 지상 기본값이 아님: ' + host.querySelector('[data-testid="sandbox-master-dial"]')?.textContent);
};
const scenarios: Scenario[] = [
  { name: 'default' },
  { name: 'weatherOffline', store: { isCacheHydrated: true, ...BUSAN }, offline: true },
  { name: 'hydrated', store: { isCacheHydrated: true } },
  { name: 'expert', store: { isCacheHydrated: true, expertMode: true } },
  { name: 'expert-astro', store: EXP, steps: [click('천체', 0)] },
  { name: 'expert-timelapse', store: EXP, steps: [click('타임랩스', 0)] },
  { name: 'expert-gearBag', store: EXP, steps: [click('상세 가방')] },
  { name: 'expert-astro-then-photo', store: EXP, steps: [click('천체', 0), click('일반', 0)] },
  { name: 'expert-sandbox', store: EXP, steps: [click('샌드박스')] },
  { name: 'expert-simulation', store: EXP, steps: [click('시뮬레이션')] },
  { name: 'data-click', store: { isCacheHydrated: true }, steps: [click('데이터')] },
  { name: 'retry-offline', store: { isCacheHydrated: true, ...BUSAN }, offline: true, steps: [click('다시 시도')] },
  { name: 'inactive', props: { isActive: false } },
  { name: 'timeMachineOff', props: { isTimeMachineEnabled: false }, store: { isCacheHydrated: true } },
  { name: 'english', store: { isCacheHydrated: true, language: 'en' } },
  { name: 'japanese-expert', store: { isCacheHydrated: true, language: 'ja', expertMode: true } },
  { name: 'lowGraphics', store: { isCacheHydrated: true, graphicsQuality: 'low' } },
  { name: 'satellite-and-land', store: { isCacheHydrated: true }, steps: [travelAndLand] },
];
export default scenarios;
