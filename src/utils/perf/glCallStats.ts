/**
 * GL "막히는 호출" 계측 — expo-gl 에서 값을 돌려받는 호출(get*, readPixels 등)은 JS 가 GL 스레드의 밀린 일을 다 끝낼 때까지 멈춥니다.
 * 어떤 호출이 몇 번 · 총 몇 ms 막았는지 세어, three.js 의 프로그램 정보 조회(유니폼 · 속성 위치)가 숨은 비용인지 가립니다.
 * 동작은 바꾸지 않고 시간만 잽니다.
 */
import { perfMark } from './appPerf';

type Stat = { n: number; ms: number; max: number };
const stats = new Map<string, Stat>();
/** 50ms 넘게 막은 호출을 부른 쪽(함수 이름 사슬)별로 모음. */
const slow = new Map<string, Stat>();
let installed = false;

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

export function instrumentGlCalls(gl: unknown): void {
  if (installed || !gl) return;
  installed = true;
  const g = gl as Record<string, unknown>;
  for (const name of BLOCKING) {
    const orig = g[name];
    if (typeof orig !== 'function') continue;
    const fn = orig as (...a: unknown[]) => unknown;
    try {
      g[name] = function (this: unknown, ...args: unknown[]) {
        const t0 = Date.now();
        try {
          return fn.apply(this, args);
        } finally {
          const dt = Date.now() - t0;
          let s = stats.get(name);
          if (!s) { s = { n: 0, ms: 0, max: 0 }; stats.set(name, s); }
          s.n++; s.ms += dt; if (dt > s.max) s.max = dt;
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

let lastTotal = { n: 0, ms: 0 };
/** 지금까지의 합계(구간 표식에 붙이는 용도): 직전 호출 이후 늘어난 횟수 · ms. */
export function glCallDelta(): { 막힘호출: number; 막힘ms: number } {
  let n = 0, ms = 0;
  for (const s of stats.values()) { n += s.n; ms += s.ms; }
  const d = { 막힘호출: n - lastTotal.n, 막힘ms: ms - lastTotal.ms };
  lastTotal = { n, ms };
  return d;
}

/** 메서드별 요약(많이 막은 순). */
export function glCallReport(): string {
  const rows = Array.from(stats.entries()).sort((a, b) => b[1].ms - a[1].ms);
  if (!rows.length) return '[GL막힘호출] (계측 없음)';
  let n = 0, ms = 0;
  for (const [, s] of rows) { n += s.n; ms += s.ms; }
  const out = [`[GL막힘호출] 합계 ${n}회 ${ms}ms | 이름 | 횟수 | 총ms | 최대ms`];
  for (const [name, s] of rows) out.push(`  ${name} | ${s.n} | ${s.ms} | ${s.max}`);
  const sl = Array.from(slow.entries()).sort((a, b) => b[1].ms - a[1].ms).slice(0, 14);
  if (sl.length) {
    out.push('[GL막힘호출:50ms 넘게 막은 곳] 호출@부른쪽<… | 횟수 | 총ms | 최대ms');
    for (const [k, s] of sl) out.push(`  ${k} | ${s.n} | ${s.ms} | ${s.max}`);
  }
  return out.join('\n');
}

/** 시작 로딩이 끝날 때 한 번 로그로. */
export function glCallMark(label: string): void {
  let n = 0, ms = 0;
  for (const s of stats.values()) { n += s.n; ms += s.ms; }
  perfMark(`GL막힘호출:${label}`, { 횟수: n, ms });
}
