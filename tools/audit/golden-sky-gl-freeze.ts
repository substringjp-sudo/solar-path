// GL 시험 전용 — 프레임 시계를 사람이 돌립니다: rAF 는 대기열에 쌓고, 시험이 한 번에 한 프레임씩(16ms) 부릅니다.
// performance.now 도 프레임 수로만 움직여 적응형 화질(걸린 시간 기준)이 컴퓨터 속도와 무관하게 같게 합니다.
const __perfNow = performance.now.bind(performance);
(window as any).__realNow = __perfNow;
(globalThis as any).__realNow = __perfNow;
let pnow = 1000;
(performance as any).now = () => pnow;
const q: any[] = [];
(window as any).requestAnimationFrame = (cb: any) => { q.push(cb); return q.length; };
(window as any).cancelAnimationFrame = () => {};
(window as any).__pumpFrame = () => { pnow += 16; (window as any).__advanceClock?.(0); const cbs = q.splice(0); for (const cb of cbs) { try { cb(pnow); } catch (e) { (window as any).__frameErr = String(e && (e as any).stack || e).slice(0, 600); } } return cbs.length; };
export {};
