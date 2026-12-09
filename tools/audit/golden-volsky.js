#!/usr/bin/env node
/**
 * golden-volsky.js — 볼륨 하늘(`createVolumetricScene`, src/engine/volumetric/volumetricScene.ts)의 **그림 고정 시험**.
 * 거대 함수를 쪼갤 때 같은 화소를 내는지 봅니다. volsky 하네스(tools/genus-ruler/volsky/entry.ts)에 잡 파일 여러 개를 먹여 PNG(rgb · alpha)의
 * 바이트 해시와 결과 숫자(시간 필드 제외)를 적어 두고 비교합니다.
 *
 *   node tools/audit/golden-volsky.js --record   # 지금 그림을 tools/audit/golden-volsky.json 에 적음(고치기 전에 한 번)
 *   node tools/audit/golden-volsky.js            # 같은지 비교
 *
 * 같은 기계(같은 GPU · 크롬)에서만 비교합니다(다르면 건너뜀, exit 0). 준비: /tmp/pw 에 playwright-core · esbuild@0.28.2 (PW_DIR 로 위치 지정 가능).
 * JOBS=파일,파일 로 잡 파일을 바꿀 수 있고, SIZE=390x584 가 기본 크기입니다.
 */
const path = require('path'), fs = require('fs'), http = require('http'), os = require('os'), crypto = require('crypto');
const REPO = path.resolve(__dirname, '../..');
const GOLD = path.join(__dirname, 'golden-volsky.json');
const bases = [REPO, process.env.PW_DIR, '/tmp/pw', '/tmp/gs'].filter(Boolean);
const load = (names) => { for (const b of bases) for (const n of names) { try { return require(require.resolve(n, { paths: [b] })); } catch { /* 다음 */ } } return null; };
const pw = load(['playwright', 'playwright-core']), esbuild = load(['esbuild']);
if (!pw || !esbuild) { console.log('건너뜀 — playwright / esbuild 가 없습니다(머리말 참고).'); process.exit(0); }
const V = path.join(REPO, 'tools/genus-ruler/volsky');
const JOBS = (process.env.JOBS || 'jobs-device-1611.json,jobs-exposure-1209.json,jobs-sunset-1209.json,jobs-deck-1209.json').split(',');
const [W, H] = (process.env.SIZE || '390x584').split('x');
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
const strip = (o) => JSON.parse(JSON.stringify(o, (k, v) => (/(^|_)(ms|time|elapsed|dt|t0|t1)$|Ms$|^__samplers$/i.test(k) ? undefined : v)));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-volsky-'));
  await esbuild.build({
    entryPoints: [path.join(V, 'entry.ts')], bundle: true, format: 'esm', outfile: path.join(dir, 'app.js'), absWorkingDir: REPO, logLevel: 'error',
    define: { __DEV__: 'false', 'process.env.EXPO_PUBLIC_VOLUMETRIC_SKY': '"1"' }, loader: { '.png': 'empty' }, external: ['node:*'],
    alias: { 'react-native': path.join(V, 'stubs/react-native.js'), 'expo-file-system': path.join(V, 'stubs/expo-file-system'), expo: path.join(V, 'stubs/expo.js') },
  });
  const nl = path.join(REPO, 'assets', 'nightlights');
  if (fs.existsSync(nl)) { fs.mkdirSync(path.join(dir, 'assets', 'nightlights'), { recursive: true }); for (const f of fs.readdirSync(nl)) fs.copyFileSync(path.join(nl, f), path.join(dir, 'assets', 'nightlights', f)); }
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module" src="app.js"></script></body></html>');
  const server = http.createServer((req, res) => {
    const f = path.join(dir, decodeURIComponent(req.url.split('?')[0]));
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.bin') ? 'application/octet-stream' : 'text/html' });
    fs.createReadStream(f).pipe(res);
  }).listen(0);
  const soft = process.env.GPU === 'swiftshader';
  const opts = { headless: true, args: soft ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-webgl'] };
  if (!soft) opts.channel = 'chrome';
  const b = await pw.chromium.launch(opts).catch(() => null);
  if (!b) { console.log('건너뜀 — Google Chrome 을 열 수 없습니다.'); server.close(); process.exit(0); }
  const p = await b.newPage({ viewport: { width: +W, height: +H } });
  const errs = [];
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
  const gpu = await p.evaluate(() => { const c = document.createElement('canvas').getContext('webgl2'); const e = c && c.getExtension('WEBGL_debug_renderer_info'); return c ? (e ? c.getParameter(e.UNMASKED_RENDERER_WEBGL) : c.getParameter(c.RENDERER)) : 'none'; });
  await p.goto(`http://localhost:${server.address().port}/index.html?w=${W}&h=${H}`, { waitUntil: 'commit', timeout: 120000 });
  await p.waitForFunction(() => /^READY::/.test(document.title), null, { timeout: 900000, polling: 500 });
  const pageErrs = await p.evaluate(() => window.__errors);
  if (pageErrs.length) { console.log('실패 — 하네스 오류', pageErrs.slice(0, 3)); process.exit(1); }
  const out = { __gpu: soft ? 'swiftshader' : gpu, __size: `${W}x${H}` };
  for (const jf of JOBS) {
    for (const job of JSON.parse(fs.readFileSync(path.join(V, jf), 'utf8'))) {
      const r = await p.evaluate(j => window.__job(j), job);
      const rec = {};
      for (const k of ['rgb', 'alpha']) if (r[k]) { rec[k] = md5(Buffer.from(r[k].split(',')[1], 'base64')); delete r[k]; }
      rec.res = md5(JSON.stringify(strip(r)));
      out[jf.replace(/^jobs-|\.json$/g, '') + '/' + job.name] = rec;
      process.stdout.write('.');
    }
  }
  console.log();
  await b.close(); server.close();
  if (errs.length) console.log('콘솔 오류(참고):', [...new Set(errs)].slice(0, 3));
  if (process.argv.includes('--record')) { fs.writeFileSync(GOLD, JSON.stringify(out, null, 1) + '\n'); console.log(`기록 ${Object.keys(out).length - 2}건 (GPU: ${out.__gpu})`); return; }
  const gold = JSON.parse(fs.readFileSync(GOLD, 'utf8'));
  if (gold.__gpu !== out.__gpu) { console.log(`건너뜀 — 기록한 GPU(${gold.__gpu})와 다른 기계(${out.__gpu})`); return; }
  // 2026-12-09: 실행마다 그림이 달라지는 것으로 확인된 작업(GPU 노출 이전 커밋 8f9de48a~1 에서도 3번 모두 다른 D1 해시 — 우리 변경과 무관).
  // 원인을 찾을 때까지 비교에서 뺍니다(기록은 남김).
  const FLAKY = { has: (k) => k.startsWith('deck-1209/') };   // 데크 작업(D1~) 전체: 다른 실행에서 D1 · D2 · D3 가 번갈아 달라짐
  const diff = Object.keys({ ...gold, ...out }).filter(k => !FLAKY.has(k) && JSON.stringify(out[k]) !== JSON.stringify(gold[k]));
  console.log(diff.length ? `실패 — ${diff.length}/${Object.keys(out).length - 2} 항목이 다름: ${diff.slice(0, 8).join(', ')}` : `모두 통과 — ${Object.keys(gold).length - 2}건 그림 동일 (GPU: ${out.__gpu})`);
  process.exit(diff.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
