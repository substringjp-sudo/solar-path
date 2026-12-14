/**
 * GL "막히는 호출" · 셰이더 컴파일/링크 계측 — expo-gl 에서 값을 돌려받는 호출(get*, readPixels 등)과
 * 셰이더 컴파일·링크(compileShader, linkProgram)의 횟수·소요 ms·프레임당 최대 링크 수를 셉니다.
 * 동작은 바꾸지 않고 시간과 링크 분포만 잽니다.
 */
import { perfMark } from './appPerf';

type Stat = { n: number; ms: number; max: number };
export interface GlLinkStatsSnapshot {
  compiles: number;
  links: number;
  syncMs: number;
  waitMs: number;
  totalMs: number;
  maxLinkMs: number;
  maxLinksInFrame: number;
  framesWithLinks: number;
  byContext: Record<string, { links: number; syncMs: number; waitMs: number; maxLinkMs: number; maxLinksInFrame: number }>;
}

const IS_DEV = typeof __DEV__ !== 'undefined' && __DEV__;

const stats = new Map<string, Stat>();
/** 50ms 넘게 막은 호출을 부른 쪽(함수 이름 사슬)별로 모음. */
const slow = new Map<string, Stat>();
const instrumented = new WeakSet<object>();

const nowMs = (): number => {
  const p = (globalThis as { performance?: { now?: () => number } }).performance;
  return p && typeof p.now === 'function' ? p.now() : Date.now();
};

interface CtxLinkTracker {
  label: string;
  links: number;
  syncMs: number;
  waitMs: number;
  maxLinkMs: number;
  maxLinksInFrame: number;
  curFrameLinks: number;
  pendingCount: number;
  pendingProgs: Map<unknown, { tLink: number; syncMs: number }>;
}

const linkTrackers: CtxLinkTracker[] = [];
let totalCompiles = 0;
let totalLinks = 0;
let totalLinkSyncMs = 0;
let totalLinkWaitMs = 0;
let maxSingleLinkMs = 0;
let maxLinksInFrameGlobal = 0;
let totalFramesWithLinks = 0;

function flushFrameCounter(tr: CtxLinkTracker): void {
  if (tr.curFrameLinks > 0) {
    totalFramesWithLinks++;
    if (tr.curFrameLinks > tr.maxLinksInFrame) tr.maxLinksInFrame = tr.curFrameLinks;
    if (tr.curFrameLinks > maxLinksInFrameGlobal) maxLinksInFrameGlobal = tr.curFrameLinks;
    tr.curFrameLinks = 0;
  }
}

function recordPendingLinkWait(tr: CtxLinkTracker, prog: unknown | undefined, waitDt: number): void {
  if (tr.pendingCount <= 0) return;
  if (prog !== undefined && tr.pendingProgs.has(prog)) {
    const entry = tr.pendingProgs.get(prog)!;
    tr.pendingProgs.delete(prog);
    tr.pendingCount = tr.pendingProgs.size;
    tr.waitMs += waitDt;
    totalLinkWaitMs += waitDt;
    const total = entry.syncMs + waitDt;
    if (total > tr.maxLinkMs) tr.maxLinkMs = total;
    if (total > maxSingleLinkMs) maxSingleLinkMs = total;
    return;
  }
  // Batch-flushing blocking call (e.g. getError / readPixels / endFrameEXP) drains all queued links.
  if (tr.pendingProgs.size > 0) {
    const n = tr.pendingProgs.size;
    const perProgWait = waitDt / n;
    for (const entry of tr.pendingProgs.values()) {
      const total = entry.syncMs + perProgWait;
      if (total > tr.maxLinkMs) tr.maxLinkMs = total;
      if (total > maxSingleLinkMs) maxSingleLinkMs = total;
    }
    tr.waitMs += waitDt;
    totalLinkWaitMs += waitDt;
    tr.pendingProgs.clear();
    tr.pendingCount = 0;
  }
}

/** 값을 돌려받는(=막히는) 메서드들. */
const BLOCKING = [
  'getActiveUniform', 'getUniformLocation', 'getActiveAttrib', 'getAttribLocation',
  'getProgramParameter', 'getProgramInfoLog', 'getShaderParameter', 'getShaderInfoLog', 'getShaderSource',
  'getUniformBlockIndex', 'getActiveUniformBlockParameter', 'getActiveUniformBlockName', 'getActiveUniforms',
  'getError', 'getParameter', 'getExtension', 'getSupportedExtensions', 'getShaderPrecisionFormat',
  'getContextAttributes', 'checkFramebufferStatus', 'readPixels', 'getFramebufferAttachmentParameter',
  'getRenderbufferParameter', 'getTexParameter', 'getBufferParameter', 'getInternalformatParameter',
  'getUniform', 'getVertexAttrib', 'isProgram', 'isShader', 'isTexture', 'isBuffer', 'isFramebuffer', 'isRenderbuffer',
  'clientWaitSync', 'getSyncParameter', 'fenceSync',
] as const;

const PROGRAM_QUERY_METHODS = new Set<string>([
  'getProgramParameter', 'getProgramInfoLog', 'getActiveUniform', 'getUniformLocation',
  'getActiveAttrib', 'getAttribLocation',
]);

export function instrumentGlCalls(gl: unknown, contextLabel = 'sky'): void {
  if (!IS_DEV) return;
  if (!gl || typeof gl !== 'object') return;
  if (instrumented.has(gl)) return;
  instrumented.add(gl);

  const g = gl as Record<string, unknown>;
  const tr: CtxLinkTracker = {
    label: contextLabel,
    links: 0,
    syncMs: 0,
    waitMs: 0,
    maxLinkMs: 0,
    maxLinksInFrame: 0,
    curFrameLinks: 0,
    pendingCount: 0,
    pendingProgs: new Map(),
  };
  linkTrackers.push(tr);

  // compileShader 계측
  const origCompile = g.compileShader;
  if (typeof origCompile === 'function') {
    const fn = origCompile as (...a: unknown[]) => unknown;
    try {
      g.compileShader = function (this: unknown, ...args: unknown[]) {
        totalCompiles++;
        return fn.apply(this, args);
      };
    } catch { /* ignore read-only */ }
  }

  // linkProgram 계측 (동기 링크 시간 + 프레임당 링크 수 + 대기 중 프로그램 등록)
  const origLink = g.linkProgram;
  if (typeof origLink === 'function') {
    const fn = origLink as (...a: unknown[]) => unknown;
    try {
      g.linkProgram = function (this: unknown, ...args: unknown[]) {
        const t0 = nowMs();
        try {
          return fn.apply(this, args);
        } finally {
          const dt = nowMs() - t0;
          totalLinks++;
          tr.links++;
          tr.curFrameLinks++;
          tr.syncMs += dt;
          totalLinkSyncMs += dt;
          if (dt > tr.maxLinkMs) tr.maxLinkMs = dt;
          if (dt > maxSingleLinkMs) maxSingleLinkMs = dt;
          if (tr.curFrameLinks > tr.maxLinksInFrame) tr.maxLinksInFrame = tr.curFrameLinks;
          if (tr.curFrameLinks > maxLinksInFrameGlobal) maxLinksInFrameGlobal = tr.curFrameLinks;
          const prog = args[0];
          if (prog !== undefined) {
            tr.pendingProgs.set(prog, { tLink: t0, syncMs: dt });
            tr.pendingCount = tr.pendingProgs.size;
          }
          let s = stats.get('linkProgram');
          if (!s) { s = { n: 0, ms: 0, max: 0 }; stats.set('linkProgram', s); }
          s.n++; s.ms += dt; if (dt > s.max) s.max = dt;
        }
      };
    } catch { /* ignore read-only */ }
  }

  // endFrameEXP 프레임 경계에서 프레임당 링크 수 집계
  const origEndFrame = g.endFrameEXP;
  if (typeof origEndFrame === 'function') {
    const fn = origEndFrame as (...a: unknown[]) => unknown;
    try {
      g.endFrameEXP = function (this: unknown, ...args: unknown[]) {
        const t0 = nowMs();
        try {
          return fn.apply(this, args);
        } finally {
          const dt = nowMs() - t0;
          if (tr.pendingCount > 0 && dt >= 1) {
            recordPendingLinkWait(tr, undefined, dt);
          }
          flushFrameCounter(tr);
        }
      };
    } catch { /* ignore read-only */ }
  }

  for (const name of BLOCKING) {
    const orig = g[name];
    if (typeof orig !== 'function') continue;
    const fn = orig as (...a: unknown[]) => unknown;
    try {
      g[name] = function (this: unknown, ...args: unknown[]) {
        const t0 = nowMs();
        try {
          return fn.apply(this, args);
        } finally {
          const dt = nowMs() - t0;
          let s = stats.get(name);
          if (!s) { s = { n: 0, ms: 0, max: 0 }; stats.set(name, s); }
          s.n++; s.ms += dt; if (dt > s.max) s.max = dt;
          if (tr.pendingCount > 0) {
            if (PROGRAM_QUERY_METHODS.has(name)) {
              recordPendingLinkWait(tr, args[0], dt);
            } else if (name === 'getError' || name === 'readPixels' || name === 'checkFramebufferStatus') {
              recordPendingLinkWait(tr, undefined, dt);
            }
          }
          // 오래 막은 호출(≥50ms)은 부른 쪽을 함수 이름 몇 개로 남깁니다(누가 GPU 를 기다리게 했는지).
          if (dt >= 50) {
            let who = '?';
            try {
              const fr = (new Error().stack ?? '').split('\n').slice(2, 7)
                .map(l => (l.trim().replace(/^at\s+/, '').split(' ')[0] || '?'));
              who = fr.join('<');
            } catch { /* 스택을 못 읽어도 무시 */ }
            const key = `${name}@${who}`;
            let c = slow.get(key);
            if (!c) { c = { n: 0, ms: 0, max: 0 }; slow.set(key, c); }
            c.n++; c.ms += dt; if (dt > c.max) c.max = dt;
          }
        }
      };
    } catch { /* 바꿀 수 없는 속성은 건너뜀 */ }
  }
}

/** 수동 프레임 경계 통지(endFrameEXP 가 없는 WebGL / 테스트 환경용). */
export function glLinkFrameBoundary(): void {
  if (!IS_DEV) return;
  for (const tr of linkTrackers) flushFrameCounter(tr);
}

export function glLinkStats(): GlLinkStatsSnapshot {
  const byContext: GlLinkStatsSnapshot['byContext'] = {};
  for (const tr of linkTrackers) {
    const curMax = Math.max(tr.maxLinksInFrame, tr.curFrameLinks);
    const prev = byContext[tr.label];
    if (!prev) {
      byContext[tr.label] = {
        links: tr.links,
        syncMs: tr.syncMs,
        waitMs: tr.waitMs,
        maxLinkMs: tr.maxLinkMs,
        maxLinksInFrame: curMax,
      };
    } else {
      prev.links += tr.links;
      prev.syncMs += tr.syncMs;
      prev.waitMs += tr.waitMs;
      prev.maxLinkMs = Math.max(prev.maxLinkMs, tr.maxLinkMs);
      prev.maxLinksInFrame = Math.max(prev.maxLinksInFrame, curMax);
    }
  }
  const activeFrames = linkTrackers.reduce((acc, tr) => acc + (tr.curFrameLinks > 0 ? 1 : 0), 0);
  return {
    compiles: totalCompiles,
    links: totalLinks,
    syncMs: totalLinkSyncMs,
    waitMs: totalLinkWaitMs,
    totalMs: totalLinkSyncMs + totalLinkWaitMs,
    maxLinkMs: maxSingleLinkMs,
    maxLinksInFrame: maxLinksInFrameGlobal,
    framesWithLinks: totalFramesWithLinks + activeFrames,
    byContext,
  };
}

export function glLinkMark(label: string, extra?: Record<string, string | number | boolean>): void {
  if (!IS_DEV) return;
  const s = glLinkStats();
  perfMark(`GL셰이더링크:${label}`, {
    링크수: s.links,
    동기ms: Number(s.syncMs.toFixed(1)),
    대기ms: Number(s.waitMs.toFixed(1)),
    총ms: Number(s.totalMs.toFixed(1)),
    최대링크ms: Number(s.maxLinkMs.toFixed(1)),
    프레임당최대링크: s.maxLinksInFrame,
    링크프레임수: s.framesWithLinks,
    ...extra,
  });
}

let lastTotal = { n: 0, ms: 0 };
/** 지금까지의 합계(구간 표식에 붙이는 용도): 직전 호출 이후 늘어난 횟수 · ms. */
export function glCallDelta(): { 막힘호출: number; 막힘ms: number } {
  let n = 0, ms = 0;
  for (const s of stats.values()) { n += s.n; ms += s.ms; }
  const d = { 막힘호출: n - lastTotal.n, 막힘ms: Math.round(ms - lastTotal.ms) };
  lastTotal = { n, ms };
  return d;
}

/** 메서드별 요약(많이 막은 순) + 셰이더 링크 통계. */
export function glCallReport(): string {
  const rows = Array.from(stats.entries()).sort((a, b) => b[1].ms - a[1].ms);
  const ls = glLinkStats();
  const out: string[] = [];
  if (!rows.length && ls.links === 0) return '[GL막힘호출] (계측 없음)';
  let n = 0, ms = 0;
  for (const [, s] of rows) { n += s.n; ms += s.ms; }
  out.push(`[GL막힘호출] 합계 ${n}회 ${Math.round(ms)}ms | 이름 | 횟수 | 총ms | 최대ms`);
  for (const [name, s] of rows) out.push(`  ${name} | ${s.n} | ${s.ms.toFixed(1)} | ${s.max.toFixed(1)}`);
  if (ls.links > 0) {
    out.push(
      `[GL셰이더링크] 링크=${ls.links} 컴파일=${ls.compiles} 동기=${ls.syncMs.toFixed(1)}ms 대기=${ls.waitMs.toFixed(1)}ms 합=${ls.totalMs.toFixed(1)}ms 최대=${ls.maxLinkMs.toFixed(1)}ms 프레임당최대=${ls.maxLinksInFrame} (${ls.framesWithLinks}프레임)`,
    );
    for (const [ctxLabel, c] of Object.entries(ls.byContext)) {
      if (c.links > 0) {
        out.push(`  ctx:${ctxLabel} | 링크=${c.links} | 동기=${c.syncMs.toFixed(1)}ms | 대기=${c.waitMs.toFixed(1)}ms | 최대=${c.maxLinkMs.toFixed(1)}ms | 프레임최대=${c.maxLinksInFrame}`);
      }
    }
  }
  const sl = Array.from(slow.entries()).sort((a, b) => b[1].ms - a[1].ms).slice(0, 14);
  if (sl.length) {
    out.push('[GL막힘호출:50ms 넘게 막은 곳] 호출@부른쪽<… | 횟수 | 총ms | 최대ms');
    for (const [k, s] of sl) out.push(`  ${k} | ${s.n} | ${s.ms.toFixed(1)} | ${s.max.toFixed(1)}`);
  }
  return out.join('\n');
}

/** 시작 로딩이 끝날 때 한 번 로그로. */
export function glCallMark(label: string): void {
  if (!IS_DEV) return;
  let n = 0, ms = 0;
  for (const s of stats.values()) { n += s.n; ms += s.ms; }
  perfMark(`GL막힘호출:${label}`, { 횟수: n, ms: Math.round(ms) });
  const ls = glLinkStats();
  if (ls.links > 0) glLinkMark(label);
}

/** 테스트/벤치마크 전용 통계 초기화. */
export function glResetStatsForTest(): void {
  stats.clear();
  slow.clear();
  lastTotal = { n: 0, ms: 0 };
  totalCompiles = 0;
  totalLinks = 0;
  totalLinkSyncMs = 0;
  totalLinkWaitMs = 0;
  maxSingleLinkMs = 0;
  maxLinksInFrameGlobal = 0;
  totalFramesWithLinks = 0;
  for (const tr of linkTrackers) {
    tr.links = 0;
    tr.syncMs = 0;
    tr.waitMs = 0;
    tr.maxLinkMs = 0;
    tr.maxLinksInFrame = 0;
    tr.curFrameLinks = 0;
    tr.pendingCount = 0;
    tr.pendingProgs.clear();
  }
}
