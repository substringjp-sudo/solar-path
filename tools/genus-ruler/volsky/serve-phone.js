#!/usr/bin/env node
/**
 * 폰 Chrome 진단 서버(2026-11-30): 맥북 하네스 번들(.harness/volsky-desktop)을 같은 와이파이로 내보내 폰 Chrome 에서 엽니다.
 * 같은 Adreno GPU 에서 expo-gl · Hermes · React Native 만 뺀 경로라, 폰 앱과 맥북 사이의 차이를 반으로 가릅니다.
 *   node tools/genus-ruler/volsky/run-desktop.js <jobs.json> /tmp/x 390 844   (먼저 한 번 — 번들 만들기)
 *   node tools/genus-ruler/volsky/serve-phone.js <jobs.json> [포트=8765]
 * 폰에서 출력된 주소를 엶. 그림 아래에 GL 정보(렌더러 · float_linear · float_blend …)가 적힘 — 스크린샷 한 장.
 */
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const ROOT = path.join(__dirname, '../../../.harness/volsky-desktop');
const [jobsFile, port = '8765'] = process.argv.slice(2);
if (!jobsFile || !fs.existsSync(path.join(ROOT, 'app.js'))) { console.error('사용: serve-phone.js <jobs.json> [포트] (먼저 run-desktop.js 로 번들)'); process.exit(1); }
fs.writeFileSync(path.join(ROOT, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="background:#000"><script type="module" src="app.js"></script></body></html>');
http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const f = u === '/jobs.json' ? path.resolve(jobsFile) : path.join(ROOT, u);
  if (!f.startsWith(ROOT) && f !== path.resolve(jobsFile) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  const ct = f.endsWith('.js') ? 'text/javascript' : f.endsWith('.json') ? 'application/json' : f.endsWith('.html') ? 'text/html' : 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': ct }); fs.createReadStream(f).pipe(res);
}).listen(+port, '0.0.0.0');
const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
for (const ip of ips) console.log(`폰에서 열기: http://${ip}:${port}/index.html?w=390&h=844&jobUrl=/jobs.json`);
