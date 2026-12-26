// USB 로 연결한 안드로이드 폰의 Chrome 에서 볼륨 하네스를 돌려 화면과 속도를 잼(앱은 건드리지 않음).
//   먼저 run-desktop.js 로 .harness/volsky-desktop/app.js 를 빌드한 뒤:
//   node tools/genus-ruler/volsky/run-phone.js jobs.json outDir 390 844 [되풀이] 이름:질의 ...
//   예) node … jobs.json /tmp/out 390 844 2 'map:sunBake=0&distBake=1&cloudSplit=0' 'off:sunBake=0&distBake=0&cloudSplit=0'
// 결과: outDir/이름/<장면>.png · results.json(warmMs = 되풀이 중 가장 빠른 값). 새 탭 하나만 열고 끝나면 닫음. 폰 화면이 켜져 있어야 함.
// 폰이 여러 대면 ANDROID_SERIAL 을 줌.
const http = require('http'), fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');
const [jobsFile, outRoot, W, H, ...rest] = process.argv.slice(2);
const reps = /^\d+$/.test(rest[0] ?? '') ? +rest.shift() : 1;
if (!jobsFile || !rest.length) { console.error('사용법은 파일 머리말 참고'); process.exit(1); }
const ROOT = path.resolve(__dirname, '../../../.harness/volsky-desktop'), PORT = 8791, DEVTOOLS = 9333;
const MIME = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json' };
const adb = (...a) => execFileSync('adb', a).toString();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cleanup = () => {
  for (const a of [['reverse', '--remove', `tcp:${PORT}`], ['forward', '--remove', `tcp:${DEVTOOLS}`]]) try { adb(...a); } catch { /* 이미 없음 */ }
};
const heat = () => {
  const t = adb('shell', 'dumpsys', 'thermalservice'), now = t.slice(t.indexOf('Current temperatures'));
  return `${(now.match(/mValue=([\d.]+), mType=3/) || [])[1]}°C 단계 ${(t.match(/Thermal Status: (\d)/) || [])[1]}`;
};
const server = http.createServer((q, r) => {
  const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { 'Content-Type': MIME[path.extname(f)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(r);
});

async function runConfig(cfg, rep, jobs) {
  const cut = cfg.indexOf(':'), name = cfg.slice(0, cut), out = path.join(outRoot, name);
  fs.mkdirSync(out, { recursive: true });
  const tag = `run${Date.now()}`;
  adb('shell', `am start -a android.intent.action.VIEW -d 'http://localhost:${PORT}/index.html?w=${W}&h=${H}&${cfg.slice(cut + 1)}&tag=${tag}' -p com.android.chrome`);
  let tab;
  for (let i = 0; i < 30 && !tab; i++) {
    await sleep(1000);
    // 내 주소의 탭만 고름(다른 탭은 출력 · 저장하지 않음).
    try { tab = (await (await fetch(`http://127.0.0.1:${DEVTOOLS}/json/list`)).json()).find(x => x.url.includes(tag)); } catch { /* Chrome 시작 중 */ }
  }
  if (!tab) throw new Error('폰 Chrome 에서 하네스 탭을 찾지 못함');
  const ws = new WebSocket(tab.webSocketDebuggerUrl), wait = {};
  let id = 0;
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) wait[m.id]?.(m); };
  const send = (method, params = {}) => new Promise(ok => { wait[++id] = ok; ws.send(JSON.stringify({ id, method, params })); });
  const ev = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 600));
    return r.result.result.value;
  };
  try {
    for (let i = 0; i < 300 && !/^READY/.test(await ev('document.title')); i++) await sleep(1000);
    await ev(`navigator.wakeLock?.request('screen').then(() => 1, () => 0)`);
    const file = path.join(out, 'results.json'), all = rep ? JSON.parse(fs.readFileSync(file)) : {}, line = [];
    for (const j of jobs) {
      const r = await ev(`window.__job(${JSON.stringify(j)}).then(r => ({ rgb: ${rep === 0} ? r.rgb : 0, warmMs: r.warmMs, firstMs: r.firstMs, glError: r.glError }))`);
      if (r.rgb) fs.writeFileSync(path.join(out, `${j.name}.png`), Buffer.from(r.rgb.split(',')[1], 'base64'));
      const o = all[j.name];
      all[j.name] = { warmMs: Math.min(r.warmMs, o?.warmMs ?? 1e9), firstMs: Math.max(r.firstMs, o?.firstMs ?? 0), glError: r.glError };
      line.push(r.warmMs.toFixed(0));
    }
    fs.writeFileSync(file, JSON.stringify(all, null, 1));
    console.log(rep, name.padEnd(10), line.join(' '), 'ms |', heat());
  } finally {
    ws.close();
    await fetch(`http://127.0.0.1:${DEVTOOLS}/json/close/${tab.id}`).catch(() => {});
    await sleep(4000);
  }
}

(async () => {
  const jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8'));
  await new Promise(ok => server.listen(PORT, '127.0.0.1', ok));
  adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`);
  adb('forward', `tcp:${DEVTOOLS}`, 'localabstract:chrome_devtools_remote');
  for (let rep = 0; rep < reps; rep++) for (const c of rest) await runConfig(c, rep, jobs);
})().then(() => 0, e => { console.error(e); return 1; }).then(code => { cleanup(); process.exit(code); });
