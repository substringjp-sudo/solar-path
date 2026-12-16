#!/usr/bin/env node
/**
 * terrain-lut-aerial-ab.js — 지형 공기원근 A/B: 옛 atm_* 해석식(uUseLutAerial=0) 대 Bruneton LUT(=1).
 * 합성 산맥 DEM 위에 실제 TerrainField 셰이더를 그려 시나리오마다 두 장 + 통계를 냅니다(맥북 실제 GPU 권장).
 *   node tools/audit/terrain-lut-aerial-ab.js [--out dir]      GPU=swiftshader 로 소프트웨어 렌더
 * 산출: <out>/*.png, summary.json, index.html (기본 tools/audit/out-terrain-lut-ab)
 */
const path = require('path'), fs = require('fs'), http = require('http'), os = require('os');
const REPO = path.resolve(__dirname, '..', '..');
const V = path.join(REPO, 'tools/genus-ruler/volsky');
const bases = [REPO, process.env.PW_DIR, '/tmp/pw', '/tmp/gs'].filter(Boolean);
const load = (names) => { for (const b of bases) for (const n of names) { try { return require(require.resolve(n, { paths: [b] })); } catch { /* next */ } } return null; };
const pw = load(['playwright', 'playwright-core']), esbuild = load(['esbuild']);
if (!pw || !esbuild) { console.error('playwright / esbuild 를 찾지 못했습니다(/tmp/pw 또는 PW_DIR).'); process.exit(1); }
const ai = process.argv.indexOf('--out');
const OUT = path.resolve(ai >= 0 ? process.argv[ai + 1] : path.join(__dirname, 'out-terrain-lut-ab'));
const [W, H] = (process.env.SIZE || '360x240').split('x').map(Number);

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terrain-lut-ab-'));
  await esbuild.build({
    entryPoints: [path.join(REPO, 'tools/audit/terrain-lut-ab/entry.ts')], bundle: true, format: 'esm', outfile: path.join(dir, 'app.js'),
    absWorkingDir: REPO, logLevel: 'error', define: { __DEV__: 'false' }, loader: { '.png': 'empty' }, external: ['node:*'],
    alias: { 'react-native': path.join(V, 'stubs/react-native.js'), 'expo-file-system': path.join(V, 'stubs/expo-file-system'), expo: path.join(V, 'stubs/expo.js') },
  });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html><body><script type="module" src="app.js"></script></body></html>');
  const server = http.createServer((req, res) => {
    const f = path.join(dir, decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'));
    if (!f.startsWith(dir) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }); fs.createReadStream(f).pipe(res);
  }).listen(0);
  const soft = process.env.GPU === 'swiftshader';
  const opts = { headless: true, args: soft ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-webgl'] };
  if (!soft && !process.env.CHROME_PATH) opts.channel = 'chrome';
  if (process.env.CHROME_PATH) opts.executablePath = process.env.CHROME_PATH;
  const browser = await pw.chromium.launch(opts);
  const page = await browser.newPage({ viewport: { width: W + 40, height: H + 40 } });
  const pageErrors = []; page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
  await page.goto(`http://localhost:${server.address().port}/index.html?w=${W}&h=${H}`, { waitUntil: 'commit', timeout: 120000 });
  await page.waitForFunction(() => /^DONE::/.test(document.title), null, { timeout: 480000, polling: 500 }).catch(() => {});
  const out = await page.evaluate(() => window.__out || null);
  const title = await page.title();
  await browser.close(); server.close();
  if (!out || out.fatal) { console.error('실패:', out && out.fatal, title, pageErrors.slice(0, 5)); process.exit(2); }
  const summary = { glError: out.glError, errors: out.errors, pageErrors, dbg: out.dbg, compileCheck: out.compileCheck, skyCompare: out.skyCompare, ridge: (out.ridge || []).map((r) => ({ label: r.label, gain: r.gain, stats: r.stats })), scen: [] };
  let html = '<!doctype html><meta charset="utf-8"><body style="background:#111;color:#ddd;font:12px monospace"><h3>지형 공기원근 A/B — 왼쪽 옛(atm_*) · 오른쪽 LUT</h3>';
  out.scen.forEach((s, i) => {
    const wr = (tag, url) => { const f = `${String(i).padStart(2, '0')}_${tag}.png`; fs.writeFileSync(path.join(OUT, f), Buffer.from(url.split(',')[1], 'base64')); return f; };
    const fa = wr('old', s.a), fb = wr('lut', s.b);
    summary.scen.push({ label: s.label, ...s.stats });
    html += `<p>${s.label} — ${JSON.stringify(s.stats)}</p><img src="${fa}"> <img src="${fb}">`;
  });
  html += '<h3>해 −3°~3° 능선–하늘 앞뒤 (앞=현재 앱 · 중간=LUT 공기원근만 · 뒤=A안)</h3>';
  (out.ridge || []).forEach((r, i) => {
    html += `<p>${r.label} · 환산배율 ${r.gain} — ${JSON.stringify(r.stats)}</p>`;
    for (const [name, url] of Object.entries(r.imgs)) {
      const f = `r${String(i).padStart(2, '0')}_${name}.png`; fs.writeFileSync(path.join(OUT, f), Buffer.from(url.split(',')[1], 'base64'));
      html += `<img src="${f}" title="${name}"> `;
    }
  });
  html += '<h3>4면 켜기/끄기 (끔=현재 앱 · 켬=LUT 공기원근 + A안 끝색)</h3>';
  (out.surfaces || []).forEach((r, i) => {
    html += `<p>${r.label} · 환산배율 ${r.gain}</p>`;
    for (const [name, url] of Object.entries(r.imgs)) {
      const f = `s${String(i).padStart(2, '0')}_${name}.png`; fs.writeFileSync(path.join(OUT, f), Buffer.from(url.split(',')[1], 'base64'));
      html += `<img src="${f}" title="${name}"> `;
    }
    html += `<pre>${JSON.stringify(r.stats)}</pre>`;
  });
  summary.surfaces = (out.surfaces || []).map((r) => ({ label: r.label, gain: r.gain, stats: r.stats }));
  console.log('\n[4면 켜기/끄기] 평균휘도 · 면/하늘 휘도비(1에 가까울수록 이음)');
  for (const r of out.surfaces || []) {
    console.log(' ', r.label, '배율', r.gain);
    for (const [n, v] of Object.entries(r.stats)) console.log('     ', n.padEnd(10), `화소 ${v.화소} · 휘도 ${v.평균휘도} · 면/하늘 ${v.면_하늘_휘도비}`);
  }
  console.log('\n[능선–하늘 이음] 휘도비(능선/하늘, 1에 가까울수록 이음) · 색차(작을수록 이음)');
  for (const r of out.ridge || []) {
    console.log(' ', r.label.padEnd(14), '배율', String(r.gain).padEnd(7));
    for (const [n, v] of Object.entries(r.stats)) console.log('     ', n.padEnd(16), `휘도비 ${v.능선_하늘_휘도비} (산포 ${v.휘도비_산포}) · 색차 B/R ${v.색차_파랑대빨강} R/G ${v.색차_빨강대초록}`);
  }
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1));
  fs.writeFileSync(path.join(OUT, 'index.html'), html);
  summary.fracChk = out.fracChk; fs.writeFileSync(path.join(OUT, 'frac.json'), JSON.stringify(out.fracChk, null, 1));
  console.log('\n[끝색 환산: 전하늘 평균 대 고도별]'); for (const [k, v] of Object.entries(out.gainChk || {})) console.log(' ', k.padEnd(7), '전하늘', v.전하늘, '|', v.고도별);
  summary.gainChk = out.gainChk;
  console.log('\n[D0 표시 노출: 하늘 E_sky · 지면 G · 비 R · skyGain, 마지막 열은 skyGain÷(R·기준@45°) — 1이면 skyGain 이 노출 비로 설명됨]'); for (const r of out.dispChk || []) console.log(' ', JSON.stringify(r));
  summary.dispChk = out.dispChk;
  console.log('컴파일 점검:', JSON.stringify(out.compileCheck));
  console.log('\n[하늘 모델 대 하늘 모델] LUT(Bruneton) ÷ 지면 atm_skyRadiance');
  for (const [k, v] of Object.entries(out.skyCompare || {})) console.log(' ', k.padEnd(8), JSON.stringify(v));
  console.log(`GL오류=${out.glError} 콘솔오류=${out.errors.length + pageErrors.length}`);
  for (const s of summary.scen) console.log(s.label.padEnd(24), `바뀐 ${(s.바뀐비율 * 100).toFixed(0)}% · 평균차 ${s.바뀐화소_평균차} · 휘도 ${s.휘도A}→${s.휘도B} · 색조(B/R) ${s.색조A_BR}→${s.색조B_BR}`);
  console.log('저장:', OUT);
})();
