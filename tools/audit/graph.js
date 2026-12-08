// 읽기 전용 구조 점검 스크립트(docs/wiki/structure-audit.md). 산출물 폴더: $AUDIT_OUT 또는 <임시폴더>/solar-audit
const OUT = process.env.AUDIT_OUT || require('path').join(require('os').tmpdir(), 'solar-audit');
require('fs').mkdirSync(OUT, { recursive: true });
// 읽기 전용 정적 분석: import 그래프, 순환, 고아 파일, 미사용 export
const fs = require('fs'), path = require('path');
const ROOT = require('path').resolve(__dirname, '..', '..');
const exts = ['.ts', '.tsx', '.js', '.jsx', '.json'];
function walk(d, out) {
  for (const n of fs.readdirSync(d, { withFileTypes: true })) {
    if (n.name === 'node_modules' || n.name.startsWith('.') ) continue;
    const p = path.join(d, n.name);
    if (n.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(n.name) && !n.name.endsWith('.d.ts')) out.push(p);
  }
}
const files = [];
walk(path.join(ROOT, 'src'), files);
for (const f of ['App.tsx', 'index.js']) files.push(path.join(ROOT, f));
// native-bake TS 브리지
walk(path.join(ROOT, 'modules'), files);
const set = new Set(files);
function resolve(from, spec) {
  let base;
  if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else if (spec.startsWith('@/')) base = path.join(ROOT, 'src', spec.slice(2));
  else return null;
  const cands = [base, ...exts.map(e => base + e), ...exts.map(e => path.join(base, 'index' + e))];
  for (const c of cands) if (set.has(c) && fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  return null;
}
const reImp = /(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g;
const edges = new Map(), rev = new Map(), srcOf = new Map();
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8'); srcOf.set(f, src);
  const out = new Set();
  let m; reImp.lastIndex = 0;
  while ((m = reImp.exec(src))) { const s = m[1] || m[2] || m[3]; const r = resolve(f, s); if (r) out.add(r); }
  edges.set(f, out);
  for (const t of out) { if (!rev.has(t)) rev.set(t, new Set()); rev.get(t).add(f); }
}
const rel = p => path.relative(ROOT, p);
// 도달 가능성(index.js 에서)
const seen = new Set(); const stack = [path.join(ROOT, 'index.js')];
while (stack.length) { const x = stack.pop(); if (seen.has(x)) continue; seen.add(x); for (const t of (edges.get(x) || [])) stack.push(t); }
const orphans = files.filter(f => !seen.has(f) && f.startsWith(path.join(ROOT, 'src')));
console.log('files analysed:', files.length, ' reachable from index.js:', seen.size);
console.log('\n=== ORPHANS (src, index.js 에서 도달 불가):', orphans.length);
for (const o of orphans) console.log('  ', rel(o), (rev.get(o) ? ' ← imported by: ' + [...rev.get(o)].map(rel).join(', ') : ''));
// Tarjan SCC
let idx = 0; const st = [], on = new Set(), id = new Map(), low = new Map(), sccs = [];
function sc(v) {
  id.set(v, idx); low.set(v, idx); idx++; st.push(v); on.add(v);
  for (const w of (edges.get(v) || [])) {
    if (!id.has(w)) { sc(w); low.set(v, Math.min(low.get(v), low.get(w))); }
    else if (on.has(w)) low.set(v, Math.min(low.get(v), id.get(w)));
  }
  if (low.get(v) === id.get(v)) { const c = []; let w; do { w = st.pop(); on.delete(w); c.push(w); } while (w !== v); if (c.length > 1) sccs.push(c); }
}
for (const f of files) if (!id.has(f)) sc(f);
console.log('\n=== CIRCULAR import groups:', sccs.length);
for (const c of sccs.sort((a, b) => b.length - a.length)) console.log('  [' + c.length + ']', c.map(rel).join(' ⇄ '));
// fan-in / fan-out
const fin = [...files].map(f => [f, (rev.get(f) || new Set()).size]).sort((a, b) => b[1] - a[1]).slice(0, 15);
const fout = [...files].map(f => [f, (edges.get(f) || new Set()).size]).sort((a, b) => b[1] - a[1]).slice(0, 15);
console.log('\n=== FAN-IN top 15 (가장 많이 불려오는 파일)'); fin.forEach(([f, n]) => console.log('  ', String(n).padStart(3), rel(f)));
console.log('\n=== FAN-OUT top 15 (가장 많이 가져오는 파일)'); fout.forEach(([f, n]) => console.log('  ', String(n).padStart(3), rel(f)));
// 계층 위반: utils → components, engine → components
function layer(f) { const r = rel(f); if (r.startsWith('src/components')) return 'components'; if (r.startsWith('src/engine')) return 'engine'; if (r.startsWith('src/utils')) return 'utils'; if (r.startsWith('src/hooks')) return 'hooks'; if (r.startsWith('src/store')) return 'store'; if (r.startsWith('src/widgets')) return 'widgets'; if (r.startsWith('src/theme')) return 'theme'; if (r.startsWith('src/config')) return 'config'; if (r.startsWith('modules')) return 'modules'; return 'root'; }
const matrix = {};
for (const [f, outs] of edges) for (const t of outs) { const a = layer(f), b = layer(t); if (a === b) continue; const k = a + ' → ' + b; matrix[k] = (matrix[k] || 0) + 1; }
console.log('\n=== 레이어 간 import 수'); Object.entries(matrix).sort((a, b) => b[1] - a[1]).forEach(([k, n]) => console.log('  ', String(n).padStart(4), k));
console.log('\n=== 거꾸로 향하는 import(하위가 상위를 부름) 예시');
const bad = [];
for (const [f, outs] of edges) for (const t of outs) {
  const a = layer(f), b = layer(t);
  if ((a === 'utils' && (b === 'components' || b === 'hooks' || b === 'store')) || (a === 'engine' && (b === 'components' || b === 'hooks' || b === 'store')) || (a === 'theme' && b === 'components')) bad.push(rel(f) + ' → ' + rel(t));
}
console.log('  총', bad.length); bad.slice(0, 40).forEach(x => console.log('   ', x));
// 직렬화해서 다음 단계가 재사용
fs.writeFileSync(OUT + '/graph.json', JSON.stringify({ edges: [...edges].map(([f, s]) => [rel(f), [...s].map(rel)]) }));
