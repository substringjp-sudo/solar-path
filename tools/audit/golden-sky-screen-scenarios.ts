// 렌더 시험의 장면 목록 — 스토어 · props 변형과 몇 가지 눌러 보기.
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
  { name: 'expert-photo', store: EXP, steps: [click('사진')] },
  { name: 'expert-simulation', store: EXP, steps: [click('시뮬레이션')] },
  { name: 'data-click', store: { isCacheHydrated: true }, steps: [click('데이터')] },
  { name: 'retry-offline', store: { isCacheHydrated: true, ...BUSAN }, offline: true, steps: [click('다시 시도')] },
  { name: 'inactive', props: { isActive: false } },
  { name: 'timeMachineOff', props: { isTimeMachineEnabled: false }, store: { isCacheHydrated: true } },
  { name: 'english', store: { isCacheHydrated: true, language: 'en' } },
  { name: 'japanese-expert', store: { isCacheHydrated: true, language: 'ja', expertMode: true } },
  { name: 'lowGraphics', store: { isCacheHydrated: true, graphicsQuality: 'low' } },
];
export default scenarios;
