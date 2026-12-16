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
  await page.goto(`http://localhost:${server.address().port}/index.html?w=${W}&h=${H}${process.env.ATM_QS || ''}`, { waitUntil: 'commit', timeout: 120000 });
  await page.waitForFunction(() => /^DONE::/.test(document.title), null, { timeout: 480000, polling: 500 }).catch(() => {});
  const out = await page.evaluate(() => window.__out || null);
  const title = await page.title();
  await browser.close(); server.close();
  if (!out || out.fatal) { console.error('실패:', out && out.fatal, title, pageErrors.slice(0, 5)); process.exit(2); }
  const summary = { glError: out.glError, errors: out.errors, pageErrors, dbg: out.dbg, compileCheck: out.compileCheck, skyCompare: out.skyCompare, ridge: (out.ridge || []).map((r) => ({ label: r.label, gain: r.gain, stats: r.stats })), scen: [] };
  if (process.env.SKY_SHOTS_DIR) {
    fs.mkdirSync(process.env.SKY_SHOTS_DIR, { recursive: true });
    for (const k of out.skyShots || []) fs.writeFileSync(path.join(process.env.SKY_SHOTS_DIR, `a${k.alt}_${k.view === '해 쪽' ? 'sun' : 'zen'}_${k.cfg === '컴포저 톤' ? 'c' : 't'}.png`), Buffer.from(k.url.split(',')[1], 'base64'));
  }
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
  // ── 새 척도(§14): 지면 면이 뒤 하늘로 잦아드는가 — 현재 하늘(볼륨 백드롭) 기준. 합격선은 옛 판정의 성질을 가져옴 ──
  //   색조 어긋남 |면 B/R − 하늘 B/R| ≤ 0.05(verify-haze) · 면이 하늘보다 더 파랗지 않음(면 B/R ≤ 하늘 + 0.05)
  //   · 먼 수평선·바다는 면/하늘 휘도비 ≤ 1.02(verify-glitter 의 '거울이 원본보다 밝지 않다' · haze 의 '먼 산 ≤ 뒤 하늘')
  console.log('\n[새 척도] 이음 띠 색조 어긋남(≤0.05) · 면 더 파람(≤+0.05) · 휘도비(먼 수평선·바다 ≤1.02)   ✓통과 ✗실패');
  const verdict = [];
  for (const r of out.surfaces || []) {
    console.log(' ', r.label);
    for (const [n, v] of Object.entries(r.stats)) {
      const [face] = n.split('_'); if (face === '지형' || !v.이음띠) { if (!v.이음띠) continue; }
      // 판정은 **가장자리 바로 옆(k=2)** 의 면 대 하늘 — 띠 전체(k=2~6)는 하늘 자체의 지평선 기울기(해 가까이 B/R 이 5화소에 0.04~0.08 변함)가 섞여 거짓 어긋남이 생김.
      const z = v.이음띠, d = +(z.가까이_면BR - z.가까이_하늘BR).toFixed(3), ad = Math.abs(d);
      const needBright = face === '먼수평선' || face === '바다';
      const okHue = ad <= 0.05, okBlue = d <= 0.05, okBright = !needBright || v.면_하늘_선형휘도비 == null || v.면_하늘_선형휘도비 <= 1.02;   // 선형 휘도 기준(§21), 옛 부호화 값 휘도비는 `휘도비부호화` 로 참고
      verdict.push({ 가까이: z.가까이_면BR != null ? +(z.가까이_면BR - z.가까이_하늘BR).toFixed(3) : null, 하늘기울기: z.멀리_하늘BR != null ? +(z.멀리_하늘BR - z.가까이_하늘BR).toFixed(3) : null, 장면: r.label, 면: n, 어긋남: ad, 더파람: d, 휘도비: v.면_하늘_선형휘도비, 휘도비부호화: v.면_하늘_휘도비, 색조: okHue, 파랑: okBlue, 밝기: okBright });
      console.log('     ', n.padEnd(34), `가장자리 면B/R ${z.가까이_면BR} 하늘B/R ${z.가까이_하늘BR} 차 ${d >= 0 ? '+' : ''}${d} (띠 전체 ${(z.면BR - z.하늘BR).toFixed(3)})`, okHue ? '색조✓' : '색조✗', okBlue ? '파랑✓' : '파랑✗', needBright ? (okBright ? '밝기✓' : `밝기✗(${v.면_하늘_휘도비})`) : '');
    }
  }
  summary.새척도 = verdict;
  // 합격 판정은 **먼 수평선만**(옛 verify-haze 의 대조 항목: 가까운 지형·건물은 제 흙색을 지켜야 하므로 어긋나도 정상 — 참고용 표시).
  const modes = [...new Set(verdict.filter(v => v.면.startsWith('먼수평선')).map(v => v.면.slice('먼수평선_'.length)))];
  console.log('\n[새 척도 요약 — 먼 수평선만 합격 판정] 모드별 통과 수(해 4각도 × 항목 색조 · 파랑 · 밝기 = 12)');
  summary.새척도요약 = {};
  for (const m of modes) {
    const rows = verdict.filter(v => v.면 === '먼수평선_' + m);
    const pass = rows.reduce((a, v) => a + (v.색조 ? 1 : 0) + (v.파랑 ? 1 : 0) + (v.밝기 ? 1 : 0), 0);
    const fails = rows.filter(v => !(v.색조 && v.파랑 && v.밝기)).map(v => v.장면.replace(' · 해 쪽', ''));
    // 완화 판정(§24): 밝기 한도만 1.02 → RELAX(기본 1.17)로 넓힘 — 해 곁 3°·0° 면이 하늘보다 조금 밝은 건 색도 보존 톤의 표시 범위 맞바꿈
    const RELAX = +(process.env.BRIGHT_RELAX || 1.17);
    const passR = rows.reduce((a, v) => a + (v.색조 ? 1 : 0) + (v.파랑 ? 1 : 0) + (v.휘도비 <= RELAX ? 1 : 0), 0);
    summary.새척도요약[m] = { 통과: pass, 실패장면: fails, 완화통과: passR };
    console.log('  ', m.padEnd(30), `${pass}/12`, `(완화 ${passR}/12)`, fails.length ? '실패 장면: ' + fails.join(', ') : '전부 통과');
  }
  // 해 곁 하늘 채도(§19) — 옛 verify-sun-angle-sat 의 자: ① 낮(35°) 36–46° ≥ 1.5×3–8° ② 낮 단조(앞 구간보다 0.02 넘게 안 떨어짐) ③ 노을(1°) 28–36° ≤ 0.5×3–8°
  {
    const BIN = ['3–8', '8–14', '14–20', '20–28', '28–36', '36–46'];
    console.log('\n[해 곁 하늘 채도] 해와의 각 구간별 표시 채도 — 참고(사진): 낮 맑음 0.29→0.63 · 노을 0.43→0.05');
    summary.해곁채도 = [];
    for (const r of out.sunSat || []) {
      const c = r.채도; const f = (i) => (c[i] == null ? NaN : c[i]);
      let verdictTxt;
      if (r.해 === 35) {
        const r1 = f(5) / f(0); let mono = true; for (let i = 1; i < 6; i++) if (f(i) < f(i - 1) - 0.02) mono = false;
        verdictTxt = `① 36–46/3–8 = ${r1.toFixed(2)} (≥1.5 ${r1 >= 1.5 ? '✓' : '✗'}) · ② 단조 ${mono ? '✓' : '✗'}`;
        summary.해곁채도.push({ 해: r.해, 모드: r.모드, 채도: c, 비: +r1.toFixed(2), 비통과: r1 >= 1.5, 단조: mono });
      } else {
        const r3 = f(4) / f(0);
        verdictTxt = `③ 28–36/3–8 = ${r3.toFixed(2)} (≤0.5 ${r3 <= 0.5 ? '✓' : '✗'})`;
        summary.해곁채도.push({ 해: r.해, 모드: r.모드, 채도: c, 비: +r3.toFixed(2), 비통과: r3 <= 0.5 });
      }
      console.log('  ', `해 ${r.해}°`, r.모드.padEnd(22), c.map((v, i) => BIN[i] + ':' + (v == null ? '-' : v)).join(' '), '|', verdictTxt);
    }
  }
  // 바다 이음(§18): 같은 척도를 바다에도 — 가장자리는 바다 수평선(면=물, 하늘=그 위). 참고 판정(물은 제 색이 있어 항목별 해석은 문서).
  const modesSea = [...new Set(verdict.filter(v => v.면.startsWith('바다')).map(v => v.면.slice('바다_'.length)))];
  console.log('\n[새 척도 요약 — 바다(참고)] 모드별 통과 수(12)');
  summary.새척도요약_바다 = {};
  for (const m of modesSea) {
    const rows = verdict.filter(v => v.면 === '바다_' + m);
    const pass = rows.reduce((a, v) => a + (v.색조 ? 1 : 0) + (v.파랑 ? 1 : 0) + (v.밝기 ? 1 : 0), 0);
    const detail = rows.map(v => `${v.장면.slice(0, 5).trim()} 차${v.더파람 >= 0 ? '+' : ''}${v.더파람} 밝기${v.휘도비}`).join(' | ');
    const passR = rows.reduce((a, v) => a + (v.색조 ? 1 : 0) + (v.파랑 ? 1 : 0) + (v.휘도비 <= +(process.env.BRIGHT_RELAX || 1.17) ? 1 : 0), 0);   // 완화 판정(§24-b): 45° 윤슬은 해 반사가 더한 밝기라 하늘 백드롭보다 밝은 게 맞다
    summary.새척도요약_바다[m] = { 통과: pass, 완화통과: passR, 항목: detail };
    console.log('  ', m.padEnd(30), `${pass}/12`, `(완화 ${passR}/12)`, detail);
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
