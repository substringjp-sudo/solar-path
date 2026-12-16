// 렌더 시험의 장면 목록 — 스토어 · props 변형과 몇 가지 눌러 보기.
export interface Scenario { name: string; store?: Record<string, any>; props?: Record<string, any>; settleMs?: number; offline?: boolean; steps?: Array<(host: HTMLElement) => Promise<void> | void>; }
const text = (host: HTMLElement, t: string, idx = -1) => {
  const all = Array.from(host.querySelectorAll('*')).filter(e => (e.textContent || '').trim() === t);
  if (!all.length) throw new Error('버튼 글자를 못 찾음: ' + t);
  return (idx < 0 ? all[all.length - 1] : all[Math.min(idx, all.length - 1)]) as HTMLElement;
};
const click = (t: string, idx = -1) => (host: HTMLElement) => { const el = text(host, t, idx); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); };
// 다이얼(가로 스크롤)로 바뀐 컨트롤은 글자가 아니라 testID(web 에서 data-testid)로 누른다.
const clickId = (id: string) => (host: HTMLElement) => { const el = host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null; if (!el) throw new Error('testID 를 못 찾음: ' + id); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); };
// 날씨 모듈의 메모리 캐시가 장면 사이에 남으므로, 끊김 시험은 다른 자리(부산)에서 합니다.
const BUSAN = { location: { coords: { latitude: 35.1796, longitude: 129.0756, altitude: 10, accuracy: 5, altitudeAccuracy: 5, heading: 0, speed: 0 }, timestamp: 0 } };
const EXP = { isCacheHydrated: true, expertMode: true };
const H = { isCacheHydrated: true };
const GOLD = { isActive: true, type: 'sunset', eventTime: new Date(Date.UTC(2026, 5, 21, 10, 0, 0)), minutesToEvent: -30 };
const scenarios: Scenario[] = [
  { name: 'default' },
  { name: 'hydrated', store: H },
  { name: 'expert', store: EXP },
  { name: 'hidden', props: { visible: false } },
  { name: 'timeMachine', props: { isTimeMachineEnabled: true }, store: H },
  { name: 'golden', props: { goldenTimeInfo: GOLD }, store: H },
  { name: 'english', store: { ...H, language: 'en' } },
  { name: 'japanese-expert', store: { ...EXP, language: 'ja' } },
  { name: 'astro', store: EXP, steps: [click('천체', 0)] },
  { name: 'timelapse', store: EXP, steps: [click('타임랩스', 0)] },
  { name: 'sandbox', store: EXP, steps: [click('샌드박스')] },
  { name: 'photo', store: EXP, steps: [click('사진')] },
  { name: 'simulation', store: EXP, steps: [click('시뮬레이션')] },
  { name: 'data', store: H, steps: [click('데이터')] },
  { name: 'sim-then-astro', store: EXP, steps: [click('시뮬레이션'), click('천체', 0)] },
  { name: 'astro-then-photo', store: EXP, steps: [click('천체', 0), click('사진')] },
  { name: 'offline', store: { ...H, location: BUSAN.location }, offline: true },
  { name: 'ev-up', store: H, steps: [click('1.5×', 0), click('2×', 0)] },
  { name: 'astro-iso', store: EXP, steps: [click('천체', 0), clickId('astro-iso-dial')] },
  { name: 'astro-startrack', store: EXP, steps: [click('천체', 0), click('별 추적'), click('RAW 16bit')] },
  { name: 'timelapse-params', store: EXP, steps: [click('타임랩스', 0), clickId('tl-duration-dial'), clickId('tl-video-dial')] },
  { name: 'timelapse-astro', store: EXP, steps: [click('타임랩스', 0), click('천체', 1)] },
  { name: 'zoom-5x', store: H, steps: [click('5×', 0)] },
  { name: 'lens-wide', store: H, steps: [click('0.5×')] },
  { name: 'lens-menu', store: EXP, steps: [click('광학 렌즈·필터 ▾')] },
];
export default scenarios;
