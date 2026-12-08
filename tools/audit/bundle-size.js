// 읽기 전용 구조 점검 스크립트(docs/wiki/structure-audit.md). 산출물 폴더: $AUDIT_OUT 또는 <임시폴더>/solar-audit
const OUT = process.env.AUDIT_OUT || require('path').join(require('os').tmpdir(), 'solar-audit');
require('fs').mkdirSync(OUT, { recursive: true });
// 소스맵으로 번들 바이트를 패키지/폴더별로 귀속 (읽기 전용)
const fs = require('fs'); const path = require('path');
const ROOT = require('path').resolve(__dirname, '..', '..');
const bundle = fs.readFileSync(OUT + '/bundle.js', 'utf8');
const map = JSON.parse(fs.readFileSync(OUT + '/bundle.map', 'utf8'));
const lines = bundle.split('\n');
// 자체 VLQ 디코더(source-map 의존 없이)
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; const dec = {}; for (let i = 0; i < 64; i++) dec[B64[i]] = i;
function vlq(str) { const out = []; let shift = 0, val = 0; for (const ch of str) { let d = dec[ch]; const cont = d & 32; d &= 31; val += d << shift; if (cont) shift += 5; else { out.push(val & 1 ? -(val >> 1) : val >> 1); val = 0; shift = 0; } } return out; }
const bytes = new Map(); let total = 0;
// sections 형태(metro index map) 처리
const parts = map.sections ? map.sections.map(s => ({ off: s.offset, m: s.map })) : [{ off: { line: 0, column: 0 }, m: map }];
for (const { off, m } of parts) {
  const src = m.sources; const mapLines = m.mappings.split(';');
  let sIdx = 0;
  for (let li = 0; li < mapLines.length; li++) {
    const gl = li + off.line; const text = lines[gl]; if (text == null) continue;
    let gcol = 0; const segs = mapLines[li] ? mapLines[li].split(',') : []; const dsegs = [];
    for (const sg of segs) { if (!sg) continue; const v = vlq(sg); gcol += v[0]; if (v.length >= 4) { sIdx += v[1]; dsegs.push([gcol, sIdx]); } else dsegs.push([gcol, -1]); }
    for (let k = 0; k < dsegs.length; k++) { const start = dsegs[k][0], end = k + 1 < dsegs.length ? dsegs[k + 1][0] : text.length; const len = Math.max(0, end - start); const sidx = dsegs[k][1]; const key = sidx >= 0 ? src[sidx] : '(unmapped)'; bytes.set(key, (bytes.get(key) || 0) + len); total += len; }
  }
}
function group(p) {
  p = p.replace(/^(\.\.\/)+/, '');
  if (p === '(unmapped)') return '(unmapped / 런타임 래퍼)';
  const nm = p.indexOf('node_modules/'); 
  if (nm >= 0) { let rest = p.slice(nm + 13); if (rest.startsWith('.pnpm/')) { rest = rest.slice(6); const i = rest.indexOf('/node_modules/'); rest = rest.slice(i + 14); } const seg = rest.split('/'); return 'npm:' + (seg[0].startsWith('@') ? seg[0] + '/' + seg[1] : seg[0]); }
  let rel = p.replace(/^(\.\.\/)+/, ''); rel = rel.startsWith('/') ? path.relative(ROOT, rel) : rel; if (rel.startsWith('src/')) { const s = rel.split('/'); return 'src/' + s[1] + (s[1] === 'components' || s[1] === 'utils' || s[1] === 'engine' ? '/' + s[2].replace(/\.[a-z]+$/, '') : ''); }
  if (rel.startsWith('modules')) return 'modules'; return rel.split('/')[0];
}
const g = new Map(); for (const [k, v] of bytes) { const n = group(k); g.set(n, (g.get(n) || 0) + v); }
const arr = [...g].sort((a, b) => b[1] - a[1]);
console.log('번들 총 귀속 바이트(압축 전, 최소화 후):', (total / 1048576).toFixed(2), 'MB');
console.log('\n=== 패키지/폴더별 상위 35');
for (const [n, v] of arr.slice(0, 35)) console.log('  ', (v / 1048576).toFixed(2).padStart(6), 'MB', (100 * v / total).toFixed(1).padStart(5) + '%', n);
const fb = arr.filter(([n]) => /npm:(firebase|@firebase)/.test(n)).reduce((a, [, v]) => a + v, 0);
console.log('\nfirebase 계열 합계:', (fb / 1048576).toFixed(2), 'MB (', (100 * fb / total).toFixed(1), '%)');
const three = arr.filter(([n]) => /npm:three/.test(n)).reduce((a, [, v]) => a + v, 0); console.log('three 합계:', (three / 1048576).toFixed(2), 'MB');
const srcT = arr.filter(([n]) => n.startsWith('src/') || n === 'modules').reduce((a, [, v]) => a + v, 0); console.log('자체 코드(src+modules) 합계:', (srcT / 1048576).toFixed(2), 'MB');
const big = [...bytes].filter(([k]) => !/node_modules/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 15);
console.log('\n=== 자체 코드 단일 파일 상위 15(최소화 후 바이트)'); for (const [k, v] of big) console.log('  ', (v / 1024).toFixed(0).padStart(6), 'KB', path.relative(ROOT, k));
