/**
 * GPU 안 노출 결정(GLSL) ↔ CPU 읽기 경로 그림 견주기(2026-12-09).
 * 같은 장면 · 같은 프레임 수로 두 번 그립니다 — `?gpumeter=0`(CPU: 16×16 읽어 JS 가 결정) 과 기본(GPU: 셰이더가 결정, 읽기 없음).
 * 부동소수 · 8비트 반올림 차이뿐이어야 합니다: 평균 절대 차 < 0.05/255, 최대 ≤ 3/255, GPU 경로가 실제로 켜져 있어야 함(`__gpuMeter`).
 * 같은 기계(진짜 GPU)에서만 의미가 있습니다 — 부동소수 렌더 타깃이 없으면 GPU 경로가 안 켜져 "건너뜀".
 * 준비는 golden-volsky.js 와 같음(/tmp/pw 에 playwright-core · esbuild).
 */
const path = require('path'), fs = require('fs'), http = require('http'), os = require('os');
const REPO = path.resolve(__dirname, '../..');
const bases = [REPO, process.env.PW_DIR, '/tmp/pw', '/tmp/gs'].filter(Boolean);
const load = (names) => { for (const b of bases) for (const n of names) { try { return require(require.resolve(n, { paths: [b] })); } catch { /* 다음 */ } } return null; };
const pw = load(['playwright', 'playwright-core']), esbuild = load(['esbuild']);
if (!pw || !esbuild) { console.log('건너뜀 — playwright / esbuild 가 없습니다.'); process.exit(0); }
const V = path.join(REPO, 'tools/genus-ruler/volsky');
const [W, H] = (process.env.SIZE || '390x584').split('x');
const PICK = (process.env.JOBS_PICK || 'a-10_side,a+2_side,a+6_side').split(',');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-gpu-meter-'));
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
    res.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : 'text/html' });
    fs.createReadStream(f).pipe(res);
  }).listen(0);
  const soft = process.env.GPU === 'swiftshader';
  const opts = { headless: true, args: soft ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-webgl'] };
  if (!soft) opts.channel = 'chrome';
  const b = await pw.chromium.launch(opts).catch(() => null);
  if (!b) { console.log('건너뜀 — Google Chrome 을 열 수 없습니다.'); server.close(); process.exit(0); }
  const jobs = JSON.parse(fs.readFileSync(path.join(V, 'jobs-exposure-1209.json'), 'utf8')).filter(j => PICK.includes(j.name));
  const run = async (flag) => {
    const p = await b.newPage({ viewport: { width: +W, height: +H } });
    await p.goto(`http://localhost:${server.address().port}/index.html?w=${W}&h=${H}${flag}`, { waitUntil: 'commit', timeout: 120000 });
    await p.waitForFunction(() => /^READY::/.test(document.title), null, { timeout: 900000, polling: 500 });
    const gpuOn = await p.evaluate(() => window.__gpuMeter);
    const imgs = [];
    for (const job of jobs) { const r = await p.evaluate(j => window.__job(j), job); imgs.push(r.rgb); }
    await p.close();
    return { gpuOn, imgs };
  };
  const cpu = await run('&gpumeter=0'), gpu = await run('');
  if (cpu.gpuOn) { console.log('실패 — gpumeter=0 인데 GPU 경로가 켜짐'); process.exit(1); }
  if (!gpu.gpuOn) { console.log('건너뜀 — 이 GPU 는 부동소수 렌더 타깃이 없어 GPU 결정이 꺼져 있음(CPU 경로 그대로)'); await b.close(); server.close(); return; }
  const page = await b.newPage();
  const stats = await page.evaluate(async ([A, B]) => {
    const dec = async (u) => { const im = await createImageBitmap(await (await fetch(u)).blob()); const c = new OffscreenCanvas(im.width, im.height); const x = c.getContext('2d'); x.drawImage(im, 0, 0); return x.getImageData(0, 0, im.width, im.height).data; };
    const out = [];
    for (let i = 0; i < A.length; i++) {
      const a = await dec(A[i]), c = await dec(B[i]); let sum = 0, mx = 0, n = 0;
      for (let k = 0; k < a.length; k += 4) for (let ch = 0; ch < 3; ch++) { const d = Math.abs(a[k + ch] - c[k + ch]); sum += d; if (d > mx) mx = d; n++; }
      out.push({ mean: sum / n, max: mx });
    }
    return out;
  }, [cpu.imgs, gpu.imgs]);
  await b.close(); server.close();
  let bad = 0;
  stats.forEach((s, i) => { const ok = s.mean < 0.05 && s.max <= 3; if (!ok) bad++; console.log(`  ${ok ? 'PASS' : 'FAIL'}: ${jobs[i].name} 평균차 ${s.mean.toFixed(5)} 최대차 ${s.max}`); });
  console.log(bad ? `실패 — ${bad}/${stats.length}` : `통과 — GPU 결정 ≈ CPU 결정 (${stats.length}장)`);
  process.exit(bad ? 1 : 0);
})();
