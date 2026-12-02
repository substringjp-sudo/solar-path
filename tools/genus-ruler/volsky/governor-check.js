// §127 해상도 자동 조절 판정(브라우저 없음). esbuild 로 묶어 node 로 돌립니다:
//   npx esbuild src/utils/volumetricGovernor.ts --format=cjs --outfile=.harness/volsky/gov.cjs && node tools/genus-ruler/volsky/governor-check.js
const { createResolutionGovernor } = require('../../../.harness/volsky/gov.cjs');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log('  PASS: ' + l); } else { fail++; console.log('  FAIL: ' + l); } };
const run = (g, ms, n) => { const ch = []; for (let i = 0; i < n; i++) { const r = g.sample(ms); if (r != null) ch.push(r); } return ch; };
{ const g = createResolutionGovernor(); ok(g.scale === 0.5, `시작 = 설정 최대 0.5 (${g.scale})`);
  ok(run(g, 30, 500).length === 0, '30ms(33fps) 는 그대로'); }
{ const g = createResolutionGovernor(); const ch = run(g, 80, 200); ok(ch[0] === 0.35 && g.scale === 0.25, `80ms(12fps) 가 이어지면 0.5 → 0.35 → 0.25 (${ch.join(',')})`);
  ok(run(g, 80, 200).length === 0, '최소 0.25 아래로는 안 내려감'); }
{ const g = createResolutionGovernor(); run(g, 80, 200); const ch = run(g, 16, 1000); ok(g.scale === 0.5 && ch.length === 2, `빨라지면 천천히 최대 0.5 까지만 올라감 (${ch.join(',')})`); }
{ const g = createResolutionGovernor(); ok(run(g, 400, 300).length === 0 && g.emaMs === 0, '쉬었다 그린 프레임(400ms)은 세지 않음'); }
{ const g = createResolutionGovernor(); let n = 0; for (let i = 0; i < 1000; i++) { if (g.sample(i % 2 ? 60 : 20) != null) n++; } ok(n === 0, `들쭉날쭉해도 평균(40ms)이 띠 안이면 그대로 (바꾼 횟수 ${n})`); }
{ const g = createResolutionGovernor(); const r = g.setMax(1); ok(r === null && g.scale === 0.5, `최대를 1 로 올려도 지금 0.5 유지 (${g.scale})`);
  run(g, 10, 2000); ok(g.scale === 1, `빠르면 새 최대 1 까지 (${g.scale})`);
  const r2 = g.setMax(0.35); ok(r2 === 0.35 && g.scale === 0.35, `최대를 0.35 로 내리면 곧바로 (${r2})`); }
// GPU 안전장치(2026-12-02): 단일 프레임 250ms 이상 즉시 1계단 하강, 700ms 이상 즉시 최소 해상도 + level 2, 정상 연속 시 복구.
{ const g = createResolutionGovernor();
  const w = g.reportRenderMs(300);
  ok(w.scale === 0.35 && w.guardLevel === 1 && w.guardChanged && g.scale === 0.35, `300ms 스톨 1회에 즉시 0.5 → 0.35 · level 1 (${w.scale}, L${w.guardLevel})`);
  const c = g.reportRenderMs(850);
  ok(c.scale === 0.25 && c.guardLevel === 2 && c.guardChanged && g.scale === 0.25, `850ms 비상 스톨 1회에 즉시 최소 0.25 · level 2 (${c.scale}, L${c.guardLevel})`);
  // 쿨다운 동안은 빠른 프레임이어도 해상도 업스케일 억제
  ok(run(g, 16, 150).length === 0 && g.scale === 0.25, '스톨 쿨다운 중 해상도 조기 복귀 억제');
  // 정상 렌더(20ms) 90프레임 → level 2→1, 다시 90프레임 → level 1→0
  let r1 = null; for (let i = 0; i < 90; i++) r1 = g.reportRenderMs(20);
  ok(r1.guardLevel === 1 && r1.guardChanged, `정상 90프레임 후 level 2 → 1 복구 (L${r1.guardLevel})`);
  let r2 = null; for (let i = 0; i < 90; i++) r2 = g.reportRenderMs(20);
  ok(r2.guardLevel === 0 && r2.guardChanged, `추가 정상 90프레임 후 level 1 → 0 복구 (L${r2.guardLevel})`); }
console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — pass ${pass} / fail ${fail}`);
process.exit(fail ? 1 : 0);
