// 읽기 전용 구조 점검 스크립트(docs/wiki/structure-audit.md). 산출물 폴더: $AUDIT_OUT 또는 <임시폴더>/solar-audit
const OUT = process.env.AUDIT_OUT || require('path').join(require('os').tmpdir(), 'solar-audit');
require('fs').mkdirSync(OUT, { recursive: true });
// 읽기 전용: TypeScript AST 로 함수 구조 · 중복 · 미사용 export 분석
const ts = require(require('path').resolve(__dirname, '..', '..', 'node_modules', 'typescript'));
const fs = require('fs'), path = require('path');
const ROOT = require('path').resolve(__dirname, '..', '..');
const rel = p => path.relative(ROOT, p);
function walk(d, out, skipDirs) {
  for (const n of fs.readdirSync(d, { withFileTypes: true })) {
    if (n.name === 'node_modules' || n.name.startsWith('.') || (skipDirs && skipDirs.includes(n.name))) continue;
    const p = path.join(d, n.name);
    if (n.isDirectory()) walk(p, out, skipDirs);
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(n.name) && !n.name.endsWith('.d.ts')) out.push(p);
  }
}
const srcFiles = []; walk(path.join(ROOT, 'src'), srcFiles); srcFiles.push(path.join(ROOT, 'App.tsx'), path.join(ROOT, 'index.js'));
walk(path.join(ROOT, 'modules'), srcFiles, ['android', 'wasm', 'test', 'ios', 'build']);
const toolFiles = []; walk(path.join(ROOT, 'tools'), toolFiles);
if (fs.existsSync(path.join(ROOT, 'functions'))) walk(path.join(ROOT, 'functions'), toolFiles); // 포털 정리로 functions/ 는 없어질 수 있음
const all = [...srcFiles, ...toolFiles];
const exts = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const fileSet = new Set(all);
function resolve(from, spec) {
  let base; if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else if (spec.startsWith('@/')) base = path.join(ROOT, 'src', spec.slice(2)); else return null;
  for (const c of [base, ...exts.map(e => base + e), ...exts.map(e => path.join(base, 'index' + e))]) if (fileSet.has(c)) return c;
  // 플랫폼 접미사 (.native/.web/.android/.ios)
  for (const plat of ['.native', '.web', '.android', '.ios']) for (const e of exts) { const c = base + plat + e; if (fileSet.has(c)) return c; }
  return null;
}
const funcs = []; const exportsOf = new Map(); const usedNames = new Map(); const nsUsed = new Set(); const typeOnlyCycleEdges = [];
const valueEdges = new Map();
function addUse(file, name) { if (!usedNames.has(file)) usedNames.set(file, new Set()); usedNames.get(file).add(name); }
const bodyHash = new Map();
for (const f of all) {
  const text = fs.readFileSync(f, 'utf8');
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.ESNext, true, f.endsWith('x') ? ts.ScriptKind.TSX : (f.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS));
  const ex = new Set(); exportsOf.set(f, ex);
  const lineOf = pos => sf.getLineAndCharacterOfPosition(pos).line + 1;
  function hasExport(n) { return n.modifiers && n.modifiers.some(m => m.kind === ts.SyntaxKind.ExportKeyword); }
  function hasDefault(n) { return n.modifiers && n.modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword); }
  function recordFn(name, node, exported) {
    const start = lineOf(node.getStart(sf)), end = lineOf(node.end);
    funcs.push({ file: f, name, start, lines: end - start + 1, exported });
    if (node.body && ts.isBlock(node.body) && end - start >= 5) {
      const norm = node.body.getText(sf).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');
      if (norm.length > 120) { const k = norm; if (!bodyHash.has(k)) bodyHash.set(k, []); bodyHash.get(k).push({ file: f, name, line: start, lines: end - start + 1 }); }
    }
  }
  function visit(n, top) {
    if (ts.isImportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const tgt = resolve(f, n.moduleSpecifier.text);
      if (tgt) {
        const ic = n.importClause; const isType = ic && ic.isTypeOnly;
        if (!isType) { if (!valueEdges.has(f)) valueEdges.set(f, new Set()); 
          // 값 import 가 하나라도 있는지(전부 type 지정자면 제외)
          let anyValue = !ic || !!ic.name || (ic.namedBindings && ts.isNamespaceImport(ic.namedBindings)) || (ic.namedBindings && ts.isNamedImports(ic.namedBindings) && ic.namedBindings.elements.some(e => !e.isTypeOnly));
          if (anyValue) valueEdges.get(f).add(tgt); }
        if (ic) {
          if (ic.name) addUse(tgt, 'default');
          if (ic.namedBindings) { if (ts.isNamespaceImport(ic.namedBindings)) nsUsed.add(tgt); else for (const e of ic.namedBindings.elements) addUse(tgt, (e.propertyName || e.name).text); }
        } else { nsUsed.add(tgt); }
      }
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const tgt = resolve(f, n.moduleSpecifier.text);
      if (tgt) { if (!n.exportClause) nsUsed.add(tgt); else if (ts.isNamedExports(n.exportClause)) for (const e of n.exportClause.elements) addUse(tgt, (e.propertyName || e.name).text);
        else nsUsed.add(tgt);
        if (!valueEdges.has(f)) valueEdges.set(f, new Set()); if (!n.isTypeOnly) valueEdges.get(f).add(tgt); 
        // 재export 한 이름도 노출
        if (n.exportClause && ts.isNamedExports(n.exportClause)) for (const e of n.exportClause.elements) ex.add(e.name.text); }
    } else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) {
      const tgt = resolve(f, n.arguments[0].text); if (tgt) nsUsed.add(tgt);
    } else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'require' && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) {
      const tgt = resolve(f, n.arguments[0].text); if (tgt) nsUsed.add(tgt);
    }
    if (top) {
      if (ts.isFunctionDeclaration(n) && n.name) { const e = hasExport(n); recordFn(n.name.text, n, e); if (e) ex.add(hasDefault(n) ? 'default' : n.name.text); }
      else if (ts.isVariableStatement(n)) {
        const e = hasExport(n);
        for (const d of n.declarationList.declarations) {
          if (ts.isIdentifier(d.name)) {
            if (d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) recordFn(d.name.text, d.initializer, e);
            if (e) ex.add(d.name.text);
          }
        }
      } else if ((ts.isClassDeclaration(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isEnumDeclaration(n)) && n.name && hasExport(n)) ex.add(hasDefault(n) ? 'default' : n.name.text);
      else if (ts.isExportAssignment(n)) ex.add('default');
      else if (ts.isExportDeclaration(n) && !n.moduleSpecifier && n.exportClause && ts.isNamedExports(n.exportClause)) for (const e of n.exportClause.elements) ex.add(e.name.text);
    }
    ts.forEachChild(n, c => visit(c, n === sf));
  }
  visit(sf, true);
}
// 같은 파일 안에서의 사용 여부는 식별자 등장 횟수로 보조
const identCount = new Map();
for (const f of srcFiles) {
  const text = fs.readFileSync(f, 'utf8'); const m = new Map();
  for (const t of text.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) || []) m.set(t, (m.get(t) || 0) + 1);
  identCount.set(f, m);
}
// 결과 1: 가장 긴 함수
funcs.sort((a, b) => b.lines - a.lines);
console.log('=== 가장 긴 함수/컴포넌트 TOP 30 (src, modules)');
for (const x of funcs.filter(x => srcFiles.includes(x.file)).slice(0, 30)) console.log('  ', String(x.lines).padStart(5), rel(x.file) + ':' + x.start, x.name, x.exported ? '(export)' : '');
const srcFn = funcs.filter(x => srcFiles.includes(x.file));
const buckets = { '>=300': 0, '150-299': 0, '80-149': 0, '40-79': 0 };
for (const x of srcFn) { if (x.lines >= 300) buckets['>=300']++; else if (x.lines >= 150) buckets['150-299']++; else if (x.lines >= 80) buckets['80-149']++; else if (x.lines >= 40) buckets['40-79']++; }
console.log('\n함수 길이 분포(최상위 함수 ' + srcFn.length + '개):', JSON.stringify(buckets));
// 결과 2: 중복 함수 본문
console.log('\n=== 같은 본문의 함수가 여러 파일에(복붙 후보) — src+modules 내');
let dupN = 0;
for (const [k, arr] of bodyHash) {
  const inSrc = arr.filter(a => srcFiles.includes(a.file)); const files = new Set(inSrc.map(a => a.file));
  if (inSrc.length >= 2 && files.size >= 2) { dupN++; if (dupN <= 25) console.log('  ', inSrc.map(a => rel(a.file) + ':' + a.line + ' ' + a.name + ' (' + a.lines + '줄)').join('  |  ')); }
}
console.log('  → 중복 묶음 총', dupN);
// 결과 3: 미사용 export (src/modules 안 export 중 어디서도 import 안 됨)
console.log('\n=== 어디서도 import 되지 않는 export (src, modules; tools 에서의 사용은 제외하지 않음)');
const unused = [];
for (const f of srcFiles) {
  if (/\.d\.ts$/.test(f) || f.endsWith('index.js') || f.endsWith('App.tsx')) continue;
  if (nsUsed.has(f)) continue;
  const used = usedNames.get(f) || new Set();
  const names = [...(exportsOf.get(f) || [])].filter(n => !used.has(n));
  if (names.length) unused.push([f, names]);
}
unused.sort((a, b) => b[1].length - a[1].length);
let totalUnused = 0; for (const [, n] of unused) totalUnused += n.length;
console.log('  미사용 export 총', totalUnused, '개 /', unused.length, '개 파일');
for (const [f, n] of unused.slice(0, 40)) console.log('  ', String(n.length).padStart(3), rel(f), '→', n.slice(0, 8).join(', ') + (n.length > 8 ? ' …' : ''));
// 파일 통째로 아무도 안 부르는 것(namespace/dynamic 포함 도달 못함) 은 graph.js 쪽에서
fs.writeFileSync(OUT + '/unused.json', JSON.stringify(unused.map(([f, n]) => [rel(f), n])));
// 결과 4: 값 import 만으로 순환
const rev = null;
let idx = 0; const st = [], on = new Set(), id = new Map(), low = new Map(), sccs = [];
function sc(v) { id.set(v, idx); low.set(v, idx); idx++; st.push(v); on.add(v);
  for (const w of (valueEdges.get(v) || [])) { if (!srcFiles.includes(w)) continue; if (!id.has(w)) { sc(w); low.set(v, Math.min(low.get(v), low.get(w))); } else if (on.has(w)) low.set(v, Math.min(low.get(v), id.get(w))); }
  if (low.get(v) === id.get(v)) { const c = []; let w; do { w = st.pop(); on.delete(w); c.push(w); } while (w !== v); if (c.length > 1) sccs.push(c); } }
for (const f of srcFiles) if (!id.has(f)) sc(f);
console.log('\n=== 런타임(값) import 순환 — type import 제외:', sccs.length, '묶음');
for (const c of sccs) {
  console.log('  [' + c.length + ']', c.map(rel).join(' ⇄ '));
  const cs = new Set(c);
  for (const a of c) for (const b of (valueEdges.get(a) || [])) if (cs.has(b)) console.log('       ', rel(a), '→', rel(b));
}
