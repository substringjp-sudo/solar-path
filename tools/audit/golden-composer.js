#!/usr/bin/env node
/**
 * golden-composer.js — `createSceneComposer`(src/engine/scene/SceneComposer.ts)의 **그림 고정 시험**.
 * 거대 함수를 쪼갤 때 합성기가 같은 화소를 내는지 봅니다(설정 20여 가지 + 장노출 누적 3가지의 화면 해시 · 반환 API 이름).
 *
 *   node tools/audit/golden-composer.js --record   # 지금 그림을 tools/audit/golden-composer.json 에 적음(고치기 전에 한 번)
 *   node tools/audit/golden-composer.js            # 지금 그림이 적어 둔 것과 같은지 비교
 *
 * 같은 기계(같은 GPU · 크롬)에서만 비교합니다 — 화소 해시는 GPU 마다 다를 수 있음. 없으면 건너뜁니다(exit 0 + 안내).
 * 준비: playwright 가 필요합니다. 저장소에는 없음(pnpm 저장소라 `npm install` 금지) → `mkdir /tmp/pw && cd /tmp/pw && npm i playwright-core`
 *       (PW_DIR=<그 폴더> 로 위치를 줄 수 있음). 크롬은 설치된 Google Chrome(`channel: 'chrome'`)을 씁니다. GPU=swiftshader 면 소프트웨어 GPU.
 */
const path = require('path'), fs = require('fs'), http = require('http'), os = require('os');
const { execFileSync } = require('child_process');
const REPO = path.resolve(__dirname, '../..');
const GOLD = path.join(__dirname, 'golden-composer.json');
let chromium;
for (const base of [REPO, process.env.PW_DIR, '/tmp/pw'].filter(Boolean)) {
  for (const name of ['playwright', 'playwright-core']) {
    try { ({ chromium } = require(require.resolve(name, { paths: [base] }))); break; } catch { /* 다음 */ }
  }
  if (chromium) break;
}
if (!chromium) { console.log('건너뜀 — playwright 가 없습니다(머리말 참고).'); process.exit(0); }

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-composer-'));
  const stub = path.join(REPO, 'tools/genus-ruler/volsky/stubs');
  execFileSync('npx', ['--yes', 'esbuild@0.28.2', path.join(__dirname, 'golden-composer-entry.ts'), '--bundle', '--format=esm', '--outfile=' + path.join(dir, 'app.js'),
    '--define:__DEV__=false', '--alias:react-native=' + stub + '/react-native.js', '--alias:expo-file-system=' + stub + '/expo-file-system', '--alias:expo=' + stub + '/expo.js',
    '--loader:.png=empty', '--external:node:*', '--log-level=error'], { cwd: REPO, stdio: 'inherit' });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module" src="app.js"></script></body></html>');
  const server = http.createServer((req, res) => {
    const f = path.join(dir, decodeURIComponent(req.url.split('?')[0]));
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : 'text/html' });
    fs.createReadStream(f).pipe(res);
  }).listen(0);
  const soft = process.env.GPU === 'swiftshader';
  const opts = { headless: true, args: soft ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : ['--ignore-gpu-blocklist', '--enable-webgl'] };
  if (!soft) opts.channel = 'chrome';
  const b = await chromium.launch(opts).catch(() => null);
  if (!b) { console.log('건너뜀 — Google Chrome 을 열 수 없습니다.'); server.close(); process.exit(0); }
  const p = await b.newPage({ viewport: { width: 200, height: 160 } });
  const errs = [];
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
  p.on('pageerror', e => errs.push(String(e).slice(0, 200)));
  await p.goto(`http://localhost:${server.address().port}/index.html`);
  await p.waitForFunction(() => document.title === 'DONE', null, { timeout: 120000 }).catch(() => {});
  const golden = await p.evaluate(() => window.__golden);
  const gpu = await p.evaluate(() => { const c = document.createElement('canvas').getContext('webgl2'); const e = c && c.getExtension('WEBGL_debug_renderer_info'); return e ? c.getParameter(e.UNMASKED_RENDERER_WEBGL) : '?'; });
  await b.close(); server.close();
  if (!golden) { console.log('실패 — 장면이 끝나지 않음', errs.slice(0, 3)); process.exit(1); }
  if (errs.length) console.log('콘솔 오류:', errs.slice(0, 3));
  const out = { __gpu: soft ? 'swiftshader' : gpu, ...golden };
  if (process.argv.includes('--record')) { fs.writeFileSync(GOLD, JSON.stringify(out, null, 1) + '\n'); console.log(`기록 ${Object.keys(golden).length}건 (GPU: ${out.__gpu}) → ${path.relative(REPO, GOLD)}`); return; }
  const gold = JSON.parse(fs.readFileSync(GOLD, 'utf8'));
  if (gold.__gpu !== out.__gpu) { console.log(`건너뜀 — 기록한 GPU(${gold.__gpu})와 다른 기계(${out.__gpu})`); return; }
  const diff = Object.keys(out).filter(k => JSON.stringify(out[k]) !== JSON.stringify(gold[k]));
  console.log(diff.length ? `실패 — ${diff.length}/${Object.keys(out).length} 항목이 다름: ${diff.slice(0, 8).join(', ')}` : `모두 통과 — ${Object.keys(golden).length}건 그림 동일 (GPU: ${out.__gpu})`);
  process.exit(diff.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
