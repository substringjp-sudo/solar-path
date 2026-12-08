// 읽기 전용 구조 점검 스크립트(docs/wiki/structure-audit.md). 산출물 폴더: $AUDIT_OUT 또는 <임시폴더>/solar-audit
const OUT = process.env.AUDIT_OUT || require('path').join(require('os').tmpdir(), 'solar-audit');
require('fs').mkdirSync(OUT, { recursive: true });
const fs = require('fs'), path = require('path'), cp = require('child_process');
const ROOT = require('path').resolve(__dirname, '..', '..');
const tracked = cp.execSync('git ls-files', { cwd: ROOT, maxBuffer: 1e8 }).toString().split('\n').filter(f => /^(src|modules)\/.*\.(ts|tsx)$/.test(f));
const stat = { any: 0, asAny: 0, tsIgnore: 0, tsExpect: 0, todo: 0, consoleLog: 0, consoleWarn: 0, eslintDisable: 0, nonNull: 0 };
const perFile = [];
const compHooks = [];
for (const f of tracked) {
  const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
  const c = (re) => (t.match(re) || []).length;
  const a = c(/:\s*any\b|<any>|as any\b/g);
  stat.any += a; stat.tsIgnore += c(/@ts-ignore/g); stat.tsExpect += c(/@ts-expect-error/g);
  stat.todo += c(/\b(TODO|FIXME|HACK|XXX)\b/g); stat.consoleLog += c(/console\.log\(/g); stat.consoleWarn += c(/console\.(warn|error)\(/g);
  stat.eslintDisable += c(/eslint-disable/g);
  perFile.push([f, a, c(/console\.log\(/g), c(/\b(TODO|FIXME|HACK)\b/g), c(/@ts-ignore|@ts-expect-error/g)]);
  const hk = { useState: c(/\buseState\b/g), useRef: c(/\buseRef\b/g), useEffect: c(/\buseEffect\b/g), useCallback: c(/\buseCallback\b/g), useMemo: c(/\buseMemo\b/g), store: c(/useCelestialStore\(/g) };
  if (hk.useState + hk.useRef + hk.useEffect > 40) compHooks.push([f, hk, t.split('\n').length]);
}
console.log('=== 코드 위생(src+modules TS 전체)'); console.log(JSON.stringify(stat));
console.log('\n=== any 가장 많은 파일'); perFile.sort((a, b) => b[1] - a[1]).slice(0, 8).forEach(x => console.log('  ', String(x[1]).padStart(4), x[0]));
console.log('\n=== console.log 가장 많은 파일'); perFile.sort((a, b) => b[2] - a[2]).slice(0, 8).forEach(x => x[2] && console.log('  ', String(x[2]).padStart(4), x[0]));
console.log('\n=== TODO/FIXME/HACK'); perFile.sort((a, b) => b[3] - a[3]).slice(0, 8).forEach(x => x[3] && console.log('  ', String(x[3]).padStart(4), x[0]));
console.log('\n=== 상태·효과 훅이 40개를 넘는 파일(상태 분산 정도)');
compHooks.sort((a, b) => (b[1].useState + b[1].useRef + b[1].useEffect) - (a[1].useState + a[1].useRef + a[1].useEffect)).slice(0, 12).forEach(([f, h, n]) => console.log('  ', f.padEnd(52), n + '줄', JSON.stringify(h)));
// 스토어 구독 방식: 선택자 없이 통째 구독 vs 선택자
let bare = 0, sel = 0; const bareFiles = [];
for (const f of tracked) { const t = fs.readFileSync(path.join(ROOT, f), 'utf8'); const b = (t.match(/useCelestialStore\(\s*\)/g) || []).length; const s = (t.match(/useCelestialStore\(\s*(\(|[A-Za-z_$])/g) || []).length; bare += b; sel += s; if (b) bareFiles.push([f, b]); }
console.log('\n=== useCelestialStore 구독: 선택자 있음', sel, ' / 통째 구독(리렌더 폭증 위험)', bare); bareFiles.forEach(([f, b]) => console.log('  ', b, f));
