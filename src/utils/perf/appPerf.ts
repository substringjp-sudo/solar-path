/**
 * appPerf.ts — 앱 전체 성능 계측(시작 · 날짜 로딩 · 화면/모드 전환 · 기능 실행).
 *
 * 쓰는 법
 *  - 단발 표식:      perfMark('앱:첫화면')                      → 프로세스 시작부터 경과(ms)
 *  - 구간(수동):     const id = perfBegin('날짜변경'); … perfEnd(id)
 *  - 구간(자동끝):   perfAction('탭:하늘→배우기')               → 화면이 가라앉으면(상호작용 끝 + 2프레임) 자동 종료
 *  - 구간(이름끝):   perfBegin('날짜로딩'); … perfEndByName('날짜로딩')
 *
 * 구간이 열려 있는 동안만 JS 프레임 감시(requestAnimationFrame)를 돌려 fps · 느린 프레임 · 최대 프레임 간격을 함께 기록합니다
 * (구간이 없으면 감시도 멈춰 비용 0).  로그는 `[성능]` 접두 한 줄 — `adb logcat -s ReactNativeJS | grep 성능`.
 * 전체 요약: `globalThis.__perfReport()` (구간별 횟수 · 평균 · p95 · 최대, 가장 느린 순) / 마지막 N줄: `__perfLines`.
 *
 * 카메라 회전·줌 프레임별 단계 계측은 `cameraPerfTrace.ts`, 상승(우주) 구간은 `ascentTrace.ts` 가 따로 맡습니다.
 */
import { InteractionManager } from 'react-native';

const SLOW_FRAME_MS = 33.5;
const JANK_FRAME_MS = 100;
const AUTO_END_CAP_MS = 6000;
const MAX_LINES = 3000;

type Meta = Record<string, string | number | boolean | null | undefined>;

interface Span {
  id: number;
  name: string;
  t0: number;
  meta?: Meta;
  frames: number;
  slow: number;
  jank: number;
  maxDt: number;
  sumDt: number;
  /** 구간이 열려 있는 동안 이 JS 프레임 감시 시작 시각 */
  f0: number;
}

interface Stat { n: number; sum: number; max: number; list: number[]; slowFrames: number; frames: number; }

const IS_DEV = typeof __DEV__ !== 'undefined' && __DEV__;
const DEV_PANEL = typeof process !== 'undefined' && process.env?.EXPO_PUBLIC_DEV_PANEL === '1';
const PERF_ALLOWED = IS_DEV || DEV_PANEL;
let enabled = PERF_ALLOWED;
let seq = 0;
const open = new Map<number, Span>();
const stats = new Map<string, Stat>();
const lines: string[] = [];

const rawNow = (): number => {
  const p = (globalThis as any).performance;
  return p && typeof p.now === 'function' ? p.now() : Date.now();
};
/** 이 모듈이 처음 불린 시점(= JS 번들 시작 직후)을 0 으로 둡니다. */
const T0 = rawNow();
const nowMs = (): number => rawNow();
const sinceT0 = (): number => rawNow() - T0;

// ── JS 프레임 감시: 열린 구간이 있을 때만 rAF 를 돈다 ──────────────────────────
let rafId: number | null = null;
let lastFrameTs = 0;
function frameTick(): void {
  rafId = null;
  if (open.size === 0) { lastFrameTs = 0; return; }
  const t = nowMs();
  if (lastFrameTs > 0) {
    const dt = t - lastFrameTs;
    open.forEach((s) => {
      s.frames++;
      s.sumDt += dt;
      if (dt > s.maxDt) s.maxDt = dt;
      if (dt > SLOW_FRAME_MS) s.slow++;
      if (dt > JANK_FRAME_MS) s.jank++;
    });
  }
  lastFrameTs = t;
  rafId = requestAnimationFrame(frameTick);
}
function ensureFrameLoop(): void {
  if (rafId == null && typeof requestAnimationFrame === 'function') {
    lastFrameTs = 0;
    rafId = requestAnimationFrame(frameTick);
  }
}

function metaText(m?: Meta): string {
  if (!m) return '';
  const parts: string[] = [];
  for (const k of Object.keys(m)) {
    const v = m[k];
    if (v === undefined || v === null) continue;
    parts.push(`${k}=${typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(2)) : v}`);
  }
  return parts.length ? ` | ${parts.join(' ')}` : '';
}

function emit(line: string): void {
  lines.push(line);
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    // eslint-disable-next-line no-console
    console.log(line);
  }
}

function record(name: string, ms: number, frames: number, slow: number): void {
  let st = stats.get(name);
  if (!st) { st = { n: 0, sum: 0, max: 0, list: [], slowFrames: 0, frames: 0 }; stats.set(name, st); }
  st.n++; st.sum += ms; if (ms > st.max) st.max = ms;
  st.list.push(ms); if (st.list.length > 200) st.list.shift();
  st.frames += frames; st.slowFrames += slow;
}

// ── 공개 API ─────────────────────────────────────────────────────────────────
export function setPerfTraceEnabled(on: boolean): void { enabled = PERF_ALLOWED && on; }
export function isPerfTraceEnabled(): boolean { return enabled; }

/** 프로세스(JS 엔진) 시작부터 경과(ms). */
export function perfSinceStart(): number { return sinceT0(); }

/** 단발 표식 — 앱 시작 단계처럼 "몇 ms 에 여기까지 왔다"를 남깁니다. */
export function perfMark(name: string, meta?: Meta): void {
  if (!enabled) return;
  emit(`[성능] ◆ ${name} +${Math.round(sinceT0())}ms${metaText(meta)}`);
}

export function perfBegin(name: string, meta?: Meta): number {
  if (!enabled) return 0;
  const id = ++seq;
  open.set(id, { id, name, t0: nowMs(), meta, frames: 0, slow: 0, jank: 0, maxDt: 0, sumDt: 0, f0: nowMs() });
  ensureFrameLoop();
  return id;
}

export function perfEnd(id: number, extra?: Meta): number | null {
  const s = open.get(id);
  if (!s) return null;
  open.delete(id);
  const ms = nowMs() - s.t0;
  const fps = s.sumDt > 0 ? (s.frames * 1000) / s.sumDt : 0;
  const frameTxt = s.frames >= 3
    ? ` | ${fps.toFixed(0)}fps 느림${s.slow}/${s.frames} 최대${Math.round(s.maxDt)}ms${s.jank ? ` 끊김${s.jank}` : ''}`
    : '';
  emit(`[성능] ${s.name} ${ms < 10 ? ms.toFixed(1) : Math.round(ms)}ms${frameTxt}${metaText({ ...s.meta, ...extra })}`);
  record(s.name, ms, s.frames, s.slow);
  return ms;
}

/** 같은 이름으로 열린 구간 중 가장 오래된 것부터 끝냅니다(없으면 무시). */
export function perfEndByName(name: string, extra?: Meta): number | null {
  let pick: Span | null = null;
  open.forEach((s) => { if (s.name === name && (!pick || s.t0 < pick.t0)) pick = s; });
  return pick ? perfEnd((pick as Span).id, extra) : null;
}

export function perfIsOpen(name: string): boolean {
  let hit = false;
  open.forEach((s) => { if (s.name === name) hit = true; });
  return hit;
}

/**
 * 사용자 동작 한 번 — 호출 시점에 시작해 화면이 가라앉으면(진행 중 애니메이션/상호작용 끝 + 2프레임) 끝냅니다.
 * 같은 이름이 이미 열려 있으면 새로 열지 않습니다(연타로 구간이 쌓이는 것 방지).
 */
export function perfAction(name: string, meta?: Meta): void {
  if (!enabled || perfIsOpen(name)) return;
  lastAction = name;
  const id = perfBegin(name, meta);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    requestAnimationFrame(() => requestAnimationFrame(() => { perfEnd(id); }));
  };
  InteractionManager.runAfterInteractions(finish);
  setTimeout(() => { if (!done) { done = true; perfEnd(id, { 상한: '초과' }); } }, AUTO_END_CAP_MS);
}

/** 동기 함수 소요 시간(JS 스레드 점유). */
export function perfSpan<T>(name: string, fn: () => T, meta?: Meta): T {
  if (!enabled) return fn();
  const t0 = nowMs();
  try { return fn(); } finally {
    const ms = nowMs() - t0;
    record(name, ms, 0, 0);
    if (ms >= 1) emit(`[성능] ${name} ${Math.round(ms)}ms (동기)${metaText(meta)}`);
  }
}

// ── 상시 JS 정지 감시: 100ms 타이머가 150ms 이상 밀리면 한 줄(어떤 동작 중이었는지 함께) ──
let stallStarted = false;
let lastAction = '';
export function perfNoteAction(name: string): void { lastAction = name; }
export function perfStartStallWatch(): void {
  if (!IS_DEV || !enabled || stallStarted) return;
  stallStarted = true;
  const STEP = 100;
  let last = nowMs();
  setInterval(() => {
    const t = nowMs();
    const lag = t - last - STEP;
    last = t;
    if (!enabled || lag < 150) return;
    const names: string[] = [];
    open.forEach((sp) => names.push(sp.name));
    emit(`[성능] ⚠ JS정지 ${Math.round(lag)}ms | 진행중=${names.slice(0, 4).join(',') || '-'} 직전동작=${lastAction || '-'}`);
    record('JS정지', lag, 0, 0);
  }, STEP);
}

// ── 긴 작업 추적: setTimeout/setInterval/rAF 콜백이 200ms 넘게 돌면 예약한 곳의 호출 스택을 함께 찍음 ──
let taskPatched = false;
const TASK_LONG_MS = 200;
function shortStack(st: string | undefined): string {
  if (!st) return '';
  return st.split('\n').slice(2, 7).map(l => l.trim().replace(/^at /, '').slice(0, 90)).join(' < ');
}
export function perfPatchTimersForLongTasks(): void {
  if (!IS_DEV || !enabled || taskPatched) return;
  taskPatched = true;
  const g = globalThis as any;
  const wrap = (kind: string, orig: any) => (fn: any, ...rest: any[]) => {
    if (typeof fn !== 'function' || !enabled) return orig(fn, ...rest);
    let where = '';
    try { where = shortStack(new Error().stack); } catch { where = ''; }
    const wrapped = function (this: any, ...a: any[]) {
      const t = nowMs();
      try { return fn.apply(this, a); } finally {
        const ms = nowMs() - t;
        if (ms >= TASK_LONG_MS) emit(`[성능] ⚠ 긴작업(${kind}) ${Math.round(ms)}ms | ${fn.name || '익명'} | 예약처=${where}`);
      }
    };
    return orig(wrapped, ...rest);
  };
  g.setTimeout = wrap('setTimeout', g.setTimeout.bind(g));
  g.setImmediate = g.setImmediate ? wrap('setImmediate', g.setImmediate.bind(g)) : g.setImmediate;
  const origRaf = g.requestAnimationFrame?.bind(g);
  if (origRaf) g.requestAnimationFrame = wrap('rAF', origRaf);
}

// ── 요약 ─────────────────────────────────────────────────────────────────────
export function perfReport(): string {
  const rows = Array.from(stats.entries()).map(([name, s]) => {
    const sorted = s.list.slice().sort((a, b) => a - b);
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
    return { name, n: s.n, avg: s.sum / s.n, p95, max: s.max, slowPct: s.frames ? (100 * s.slowFrames) / s.frames : 0 };
  }).sort((a, b) => b.avg - a.avg);
  const out = ['[성능요약] 이름 | 횟수 | 평균ms | p95 | 최대 | 느린프레임%'];
  for (const r of rows) out.push(`  ${r.name} | ${r.n} | ${Math.round(r.avg)} | ${Math.round(r.p95)} | ${Math.round(r.max)} | ${r.slowPct.toFixed(0)}`);
  const text = out.join('\n');
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    // eslint-disable-next-line no-console
    console.log(text);
  }
  return text;
}

/** 개발 패널 복사용: 앱 시작부터 지금까지 쌓인 성능 로그 + 요약. */
export function perfCopyText(): string {
  return `${lines.join('\n')}\n\n${perfReport()}`;
}

if (IS_DEV) {
  (globalThis as any).__perfReport = perfReport;
  (globalThis as any).__perfLines = lines;
}
