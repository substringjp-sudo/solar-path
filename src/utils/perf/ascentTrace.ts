/**
 * ascentTrace.ts — 우주로 올라가는(상공 상승) 중간 단계 버벅임 계측.
 *
 * 진행도(p) 구간별로 세 가지를 모아, 손을 떼고 0.7초 뒤 한 번에 `[상승계측]` 줄로 찍습니다(adb logcat / Metro 로그).
 *  - gl    : 3D 렌더 루프의 프레임 간격(ms) — 3D 가 돌고 있는 동안만(≥ P_HANDOFF 에서는 멈춤).
 *  - call  : `applyZoomProgress` 호출 간격(ms) — 핀치 이벤트가 JS 에 들어오는 박자(JS 스레드가 막히면 벌어짐).
 *  - cost  : `applyZoomProgress` 한 번이 쓴 시간(ms) — 지도/구 setView · React 상태 갱신 포함 동기 비용.
 *  - state : 그 구간에서 React 상태(단계)를 실제로 갱신한 횟수.
 * 구간: ground(≤1.0) · lift(1.0~1.05) · mount(1.05~1.3, 지도·구 미리 뜸) · fade(1.3~1.38, 지도가 3D 위로 겹침) · map(≥1.38, 3D 멈춤).
 * 계측 자체 비용은 프레임당 덧셈 몇 번뿐이라 늘 켜 둡니다. 상공(p>0.9) 근처가 아니면 기록하지 않습니다.
 */
import { P_FOV_END, P_FADE_START, P_HANDOFF, P_GLOBE_FADE_START } from '../navigation/zoomContinuum';

type Kind = 'gl' | 'call' | 'cost';
const BAND_NAMES = ['ground', 'lift', 'fade', 'bridge', 'globe'] as const;

interface Acc { n: number; sum: number; max: number; slow: number }
const mk = (): Acc => ({ n: 0, sum: 0, max: 0, slow: 0 });
let bands = BAND_NAMES.map(() => ({ gl: mk(), call: mk(), cost: mk(), state: 0 }));
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;

const bandOf = (p: number): number => (p <= P_FOV_END ? 0 : p <= P_FADE_START ? 1 : p < P_HANDOFF ? 2 : p < P_GLOBE_FADE_START ? 3 : 4);

const IS_DEV = typeof __DEV__ !== 'undefined' && __DEV__;

export function recordAscent(kind: Kind, p: number, ms: number): void {
  if (!IS_DEV || p < 0.9 || !Number.isFinite(ms) || ms < 0) return;
  const a = bands[bandOf(p)][kind];
  a.n += 1; a.sum += ms; if (ms > a.max) a.max = ms; if (ms > 33) a.slow += 1;
  arm();
}

export function recordAscentState(p: number): void {
  if (!IS_DEV || p < 0.9) return;
  bands[bandOf(p)].state += 1;
}

function arm() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(flushAscent, 700);
}

const f = (n: number) => n.toFixed(1);
const fmt = (a: Acc) => (a.n ? `n=${a.n} avg=${f(a.sum / a.n)} max=${f(a.max)} >33ms=${a.slow}` : 'n=0');

export function flushAscent(): void {
  if (!IS_DEV) return;
  idleTimer = null;
  const lines: string[] = [];
  bands.forEach((b, i) => {
    if (!b.gl.n && !b.call.n && !b.cost.n) return;
    lines.push(`  ${BAND_NAMES[i]}: gl{${fmt(b.gl)}} call{${fmt(b.call)}} cost{${fmt(b.cost)}} state=${b.state}`);
  });
  bands = BAND_NAMES.map(() => ({ gl: mk(), call: mk(), cost: mk(), state: 0 }));
  if (!lines.length) return;
  seq += 1;
  const text = `[상승계측] #${seq}\n${lines.join('\n')}`;
  console.log(text);
  (globalThis as any).__ascentTraceLast = text;
}
