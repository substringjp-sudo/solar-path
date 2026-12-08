// 읽기 전용 구조 점검 스크립트(docs/wiki/structure-audit.md). 산출물 폴더: $AUDIT_OUT 또는 <임시폴더>/solar-audit
const OUT = process.env.AUDIT_OUT || require('path').join(require('os').tmpdir(), 'solar-audit');
require('fs').mkdirSync(OUT, { recursive: true });
// 읽기 전용: 어디서도 import 안 되고 자기 파일 안에서도 쓰이지 않는 export(= 진짜 죽은 코드) 와 흔한 헬퍼 중복
const fs = require('fs'), path = require('path');
const ROOT = require('path').resolve(__dirname, '..', '..');
const unused = JSON.parse(fs.readFileSync(OUT + '/unused.json', 'utf8'));
function allText() { // tools/functions 에서의 참조도 확인(이름 기준)
  const out = []; (function w(d) { for (const n of fs.readdirSync(d, { withFileTypes: true })) { if (n.name === 'node_modules' || n.name.startsWith('.') || n.name === 'audit') continue; const p = path.join(d, n.name); if (n.isDirectory()) w(p); else if (/\.(js|mjs|cjs|ts|tsx|json)$/.test(n.name) && fs.statSync(p).size < 4e6) out.push(p); } })(path.join(ROOT, 'tools'));
  return out.map(p => fs.readFileSync(p, 'utf8')).join('\n');
}
const toolsText = allText();
let dead = 0, deadByFile = [], exportedButInternal = 0, usedByTools = 0;
for (const [f, names] of unused) {
  const text = fs.readFileSync(path.join(ROOT, f), 'utf8'); const m = new Map();
  for (const t of text.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || []) m.set(t, (m.get(t) || 0) + 1);
  const d = [];
  for (const n of names) {
    if (n === 'default') continue;
    const c = m.get(n) || 0;
    if (c <= 1) { if (new RegExp('\\b' + n + '\\b').test(toolsText)) usedByTools++; else d.push(n); }
    else exportedButInternal++;
  }
  if (d.length) { dead += d.length; deadByFile.push([f, d]); }
}
deadByFile.sort((a, b) => b[1].length - a[1].length);
console.log('진짜 죽은 export(자기 파일 안에서도 선언 말고 안 쓰임, tools 에서도 안 씀):', dead, '개 /', deadByFile.length, '개 파일');
console.log('필요 없이 export 만 된 것(파일 내부에서는 씀):', exportedButInternal, '개 · tools 에서만 쓰이는 것:', usedByTools, '개');
for (const [f, d] of deadByFile.slice(0, 45)) console.log('  ', String(d.length).padStart(3), f, '→', d.slice(0, 10).join(', ') + (d.length > 10 ? ' …' : ''));
fs.writeFileSync(OUT + '/dead.json', JSON.stringify(deadByFile));
