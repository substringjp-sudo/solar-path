// 읽기 전용 구조 점검 스크립트(docs/wiki/structure-audit.md). 산출물 폴더: $AUDIT_OUT 또는 <임시폴더>/solar-audit
const OUT = process.env.AUDIT_OUT || require('path').join(require('os').tmpdir(), 'solar-audit');
require('fs').mkdirSync(OUT, { recursive: true });
const fs = require('fs'), path = require('path'), cp = require('child_process');
const ROOT = require('path').resolve(__dirname, '..', '..');
function listTracked() { return cp.execSync('git ls-files', { cwd: ROOT, maxBuffer: 1e8 }).toString().split('\n').filter(Boolean); }
const tracked = listTracked();
// 1) 고아 후보의 참조를 전체 저장소 텍스트에서 이름으로 확인
const cands = ['PostDetailModal', 'SettingsAccountSection', 'SceneBar', 'MapCanvas', 'CompareChips', 'reportContent', 'snsShare', 'AdaptiveDatePicker'];
const textFiles = tracked.filter(f => /\.(ts|tsx|js|mjs|cjs|json|md|kt|gradle|sh)$/.test(f) && !/^(docs|node_modules|tools\/.*\.json)/.test(f) && !/pnpm-lock/.test(f));
console.log('=== 고아 후보가 코드/설정 어디서든 참조되는지(자기 파일·docs 제외)');
for (const c of cands) {
  const hits = [];
  for (const f of textFiles) { if (path.basename(f).replace(/\.(native|web)?\.?(tsx|ts)$/, '') === c) continue; try { const t = fs.readFileSync(path.join(ROOT, f), 'utf8'); if (new RegExp('\\b' + c + '\\b').test(t)) hits.push(f); } catch (e) {} }
  console.log('  ', c.padEnd(24), hits.length ? hits.slice(0, 5).join(', ') : '(참조 없음)');
}
// 2) 같은 이름의 최상위 함수가 여러 파일에 있는 경우
const defs = new Map();
const re = /^(?:export\s+)?(?:async\s+)?(?:function\s+([A-Za-z_$][\w$]*)|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>)/gm;
const srcTracked = tracked.filter(f => /^(src|modules)\/.*\.(ts|tsx)$/.test(f));
for (const f of srcTracked) { const t = fs.readFileSync(path.join(ROOT, f), 'utf8'); let m; re.lastIndex = 0; while ((m = re.exec(t))) { const n = m[1] || m[2]; if (!defs.has(n)) defs.set(n, new Set()); defs.get(n).add(f); } }
const dup = [...defs].filter(([n, s]) => s.size >= 3 && n.length >= 3).sort((a, b) => b[1].size - a[1].size);
console.log('\n=== 같은 이름의 최상위 함수가 3개 이상 파일에 따로 정의됨 (헬퍼 중복 후보):', dup.length);
for (const [n, s] of dup.slice(0, 30)) console.log('  ', String(s.size).padStart(3), n.padEnd(22), [...s].slice(0, 3).join(', ') + (s.size > 3 ? ' …' : ''));
// 3) 쓰이지 않는 npm 의존성
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const code = srcTracked.concat(['index.js', 'App.tsx', 'app.config.js', 'babel.config.js', 'metro.config.js'].filter(f => fs.existsSync(path.join(ROOT, f)))).map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
const cfgText = ['app.config.js', 'babel.config.js', 'metro.config.js', 'eas.json'].filter(f => fs.existsSync(path.join(ROOT, f))).map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
console.log('\n=== dependencies 중 src/설정 어디서도 import·언급되지 않는 것');
const unusedDeps = [];
for (const d of Object.keys(pkg.dependencies || {})) {
  const re2 = new RegExp("['\"`]" + d.replace(/[/@.-]/g, m => '\\' + m) + "(['\"`/])");
  if (!re2.test(code) && !cfgText.includes(d)) unusedDeps.push(d);
}
console.log('  ', unusedDeps.join(', ') || '(없음)');
console.log('\n=== devDependencies:', Object.keys(pkg.devDependencies || {}).join(', '));
// 4) 추적 파일 중 큰 것
const sizes = tracked.map(f => { try { return [f, fs.statSync(path.join(ROOT, f)).size]; } catch (e) { return [f, 0]; } }).sort((a, b) => b[1] - a[1]);
console.log('\n=== 추적(커밋) 중인 큰 파일 TOP 20');
for (const [f, s] of sizes.slice(0, 20)) console.log('  ', (s / 1048576).toFixed(2).padStart(7), 'MB', f);
let tot = 0; for (const [, s] of sizes) tot += s; console.log('  추적 파일 총', (tot / 1048576).toFixed(1), 'MB /', tracked.length, '개');
// 5) 확장자별 추적 파일 수 (tools)
const toolsExt = {}; for (const f of tracked.filter(f => f.startsWith('tools/'))) { const e = path.extname(f) || '(none)'; toolsExt[e] = (toolsExt[e] || 0) + 1; }
console.log('\n=== tools/ 확장자별 개수:', JSON.stringify(toolsExt));
const toolsDirs = {}; for (const f of tracked.filter(f => f.startsWith('tools/'))) { const d = f.split('/')[1]; toolsDirs[d] = (toolsDirs[d] || 0) + 1; }
console.log('=== tools/ 하위 폴더별:', Object.entries(toolsDirs).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ':' + v).join('  '));
