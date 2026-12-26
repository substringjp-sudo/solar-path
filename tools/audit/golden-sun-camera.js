#!/usr/bin/env node
/**
 * golden-sun-camera.js — `SunCamera`(src/components/AstroCamera/SunCamera.tsx)의 **렌더 고정 시험**.
 * 거대 컴포넌트를 쪼갤 때 같은 화면(DOM)과 같은 스토어 반영이 나오는지 봅니다.
 * react-native-web + 크롬(playwright)에서 실제로 마운트 → 효과 · 상태 변화가 끝나길 기다린 뒤, 장면마다 DOM · 글자 · 스토어를 해시.
 * 3D 장면(SkyScene3D)과 네이티브 모듈은 껍데기로 바꾸고, 시계 · 난수 · 네트워크는 고정합니다.
 *
 *   node tools/audit/golden-sun-camera.js --record   # 지금 렌더를 tools/audit/golden-sun-camera.json 에 적음(고치기 전에 한 번)
 *   node tools/audit/golden-sun-camera.js            # 적어 둔 것과 같은지 비교
 *
 * 준비: playwright-core · esbuild 가 필요합니다(저장소엔 없음 → `mkdir /tmp/pw && cd /tmp/pw && npm i playwright-core esbuild@0.28.2`, PW_DIR 로 위치 지정 가능).
 * 크롬은 설치된 Google Chrome(`channel: 'chrome'`). 없으면 건너뜁니다(exit 0).
 */
const path = require('path'), fs = require('fs'), http = require('http'), os = require('os');
const REPO = path.resolve(__dirname, '../..');
const REAL3D = process.argv.includes('--real3d');   // SkyScene3D 를 껍데기 대신 진짜로(GL 문맥만 없이) 올립니다
const GOLD = path.join(__dirname, REAL3D ? 'golden-sun-camera-real3d.json' : 'golden-sun-camera.json');
const bases = [REPO, process.env.PW_DIR, '/tmp/pw', '/tmp/gs'].filter(Boolean);
function load(names) {
  for (const base of bases) for (const name of names) { try { return require(require.resolve(name, { paths: [base] })); } catch { /* 다음 */ } }
  return null;
}
const pw = load(['playwright', 'playwright-core']);
const esbuild = load(['esbuild']);
if (!pw || !esbuild) { console.log('건너뜀 — playwright / esbuild 가 없습니다(머리말 참고).'); process.exit(0); }
const { chromium } = pw;
const S = path.join(__dirname, 'web-stubs');

const STUB_RE = /^(expo($|[-/])|@expo\/|react-native-|@react-native|three\/examples|@shopify\/|lottie|lucide-react-native)/;
// 소스에서 이 껍데기들로 가져다 쓰는 이름을 모아 ESM 껍데기의 export 로 만듭니다(CJS 껍데기는 esbuild 가 이름을 못 찾음).
function stubNames() {
  const names = new Set();
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(f); continue; }
    if (!/\.(ts|tsx)$/.test(e.name)) continue;
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/import\s+(?!type\b)([^;]*?)\s+from\s+['"]([^'"]+)['"]/gs)) {
      if (!STUB_RE.test(m[2]) || /^react-native-web/.test(m[2])) continue;
      const brace = m[1].match(/\{([^}]*)\}/);
      if (brace) for (const part of brace[1].split(',')) { const n = part.trim().replace(/^type\s+.*/, '').split(/\s+as\s+/)[0].trim(); if (/^[A-Za-z_$][\w$]*$/.test(n)) names.add(n); }
    }
  } };
  walk(path.join(REPO, 'src')); walk(path.join(REPO, 'modules'));
  for (const n of ['usePermissions', 'useCameraPermissions', 'requestPermissionsAsync', 'saveToLibraryAsync', 'createAssetAsync']) names.add(n);
  return [...names];
}
const stubPlugin = {
  name: 'sky-stubs',
  setup(b) {
    b.onResolve({ filter: /^react-native$/ }, () => b.resolve('react-native-web', { resolveDir: REPO, kind: 'import-statement' }));
    b.onResolve({ filter: /^react-native\/Libraries\// }, () => ({ path: path.join(S, 'empty.js') }));
    if (!REAL3D) b.onResolve({ filter: /SkyScene3D\/SkyScene3D$/ }, () => ({ path: path.join(S, 'SkyScene3D.tsx') }));
    b.onResolve({ filter: /^@react-native-async-storage\/async-storage$/ }, () => ({ path: path.join(REPO, 'tools/genus-ruler/shape/async-storage-stub.js') }));
    // 아이콘은 `ui/icons.ts` 가 개별 파일 경로(lucide-react-native/dist/esm/icons/x.js)에서 default 로 가져온다 →
    // 파일 이름을 앱이 쓰는 이름(AlertCircle …)으로 되돌려 예전과 같은 `data-stub` 를 낸다.
    b.onResolve({ filter: /^lucide-react-native\/dist\/esm\/icons\// }, (a) => ({ path: 'icon:' + a.path, namespace: 'sky-stub' }));
    b.onResolve({ filter: STUB_RE }, (a) => (/^react-native-web($|\/)/.test(a.path) ? undefined : { path: 'stub', namespace: 'sky-stub' }));
    b.onLoad({ filter: /.*/, namespace: 'sky-stub' }, (args) => {
      if (args.path.startsWith('icon:')) {
        const iconsSrc = fs.readFileSync(path.join(REPO, 'src/components/ui/icons.ts'), 'utf8');
        const hit = [...iconsSrc.matchAll(/default as (\w+) \} from '([^']+)'/g)].find((m) => m[2] === args.path.slice(5));
        const nm = hit ? hit[1] : 'Icon';
        return { contents: `import React from 'react';\nconst C = (props) => React.createElement('div', { 'data-stub': ${JSON.stringify(nm)} }, props && props.children);\nC.displayName = ${JSON.stringify(nm)};\nexport default C;`, loader: 'js', resolveDir: REPO };
      }
      const names = stubNames();
      const body = `import React from 'react';
const cache = {};
const inertFn = () => undefined;
function make(k) {
  if (/^[A-Z]/.test(k)) { const C = (props) => React.createElement('div', { 'data-stub': k }, props && props.children); C.displayName = k; return new Proxy(C, { get(t, p) { if (p in t) return t[p]; if (typeof p === 'symbol') return undefined; return () => ({ remove() {}, then(f) { return f && f(false); } }); } }); }
  if (/Permissions$/.test(k) && /^use/.test(k)) return () => [{ granted: true, status: 'granted', canAskAgain: true }, async () => ({ granted: true, status: 'granted' })];
  if (/^use[A-Z]/.test(k)) return () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 });
  return inertFn;
}
${names.map((n) => `export const ${n} = make(${JSON.stringify(n)});`).join('\n')}
const D = (props) => React.createElement('div', { 'data-stub': 'default' }, props && props.children);
export default D;`;
      return { contents: body, loader: 'js', resolveDir: REPO };
    });
  },
};

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-sky-'));
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'golden-sun-camera-entry.tsx')], bundle: true, format: 'esm', outfile: path.join(dir, 'app.js'),
    define: { global: 'globalThis', __DEV__: 'false', 'process.env.NODE_ENV': process.env.GS_DEV ? '"development"' : '"production"' }, loader: { '.png': 'empty', '.bin': 'empty', '.jpg': 'empty', '.js': 'jsx' }, jsx: 'automatic',
    external: ['node:*'], plugins: [stubPlugin], logLevel: 'error', absWorkingDir: REPO,
  });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module" src="app.js"></script></body></html>');
  const server = http.createServer((req, res) => {
    const f = path.join(dir, decodeURIComponent(req.url.split('?')[0]));
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : 'text/html' });
    fs.createReadStream(f).pipe(res);
  }).listen(0);
  const b = await chromium.launch({ headless: true, channel: 'chrome' }).catch(() => null);
  if (!b) { console.log('건너뜀 — Google Chrome 을 열 수 없습니다.'); server.close(); process.exit(0); }
  const p = await b.newPage({ viewport: { width: 390, height: 780 } });
  const errs = [];
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 1200)); });
  p.on('pageerror', e => errs.push(String(e).slice(0, 1200)));
  await p.goto(`http://localhost:${server.address().port}/index.html`);
  await p.waitForFunction(() => document.title === 'DONE', null, { timeout: 120000 }).catch(() => {});
  const fatal = await p.evaluate(() => window.__fatal);
  const golden = await p.evaluate(() => window.__golden); if (process.env.SHOW_FETCH) console.log(await p.evaluate(() => [...new Set(window.__fetches.map(u => u.replace(/[0-9.-]{6,}/g, 'N')))]));
  await b.close(); server.close();
  if (fatal || !golden) { console.log('실패 — 렌더가 끝나지 않음', fatal || '', errs.slice(0, 5)); process.exit(1); }
  const html = golden.__html; delete golden.__html; const callLog = golden.__calls; delete golden.__calls;
  if (process.env.DUMP_CALLS) fs.writeFileSync(process.env.DUMP_CALLS, JSON.stringify(callLog, null, 1));
  if (process.env.DUMP_HTML) fs.writeFileSync(process.env.DUMP_HTML, JSON.stringify(html, null, 1));
  if (errs.length) console.log('콘솔 오류(참고):', [...new Set(errs)].slice(0, 5));
  if (process.argv.includes('--record')) { fs.writeFileSync(GOLD, JSON.stringify(golden, null, 1) + '\n'); console.log(`기록 ${Object.keys(golden).length}건`); return; }
  const gold = JSON.parse(fs.readFileSync(GOLD, 'utf8'));
  const diff = Object.keys({ ...gold, ...golden }).filter(k => JSON.stringify(golden[k]) !== JSON.stringify(gold[k]));
  console.log(diff.length ? `실패 — ${diff.length}/${Object.keys(golden).length} 항목이 다름: ${diff.slice(0, 8).join(', ')}` : `모두 통과 — ${Object.keys(gold).length}건 렌더 동일`);
  process.exit(diff.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
