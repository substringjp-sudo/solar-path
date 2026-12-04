/**
 * 설정창 · 데이터창 이미지 뽑기(UI 정리용). 사용: node tools/web-repro/shoot-surfaces.js .harness/web-repro .harness/ui-audit [이름,이름…] [lang]
 * 필요: Playwright (맥북은 /tmp/pwtool, channel chrome).
 */
let chromium; try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/tmp/pwtool/node_modules/playwright')); }
const http = require('http'), fs = require('fs'), path = require('path');
const [dir, out, only, lang = 'ko'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const types = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png', '.bin': 'application/octet-stream' };
const server = http.createServer((req, res) => { const f = path.join(dir, decodeURIComponent(req.url.split('?')[0].split('#')[0])); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); }).listen(0);
const ALL = { settings: 844, layers: 844, devpanel: 844, bag: 844, scenesheet: 844, 'shoot-photo': 760, 'shoot-astro': 760, 'shoot-timelapse': 760, 'space-layers': 520, learn: 7000 };
(async () => {
  let b; try { b = await chromium.launch({ channel: 'chrome' }); } catch { b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] }); }
  for (const name of (only ? only.split(',') : Object.keys(ALL))) {
    const vp = { width: 390, height: ALL[name] || 844 };
    const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 2 });
    const p = await ctx.newPage();
    p.on('pageerror', e => console.log(name, 'PAGEERROR', String(e).slice(0, 160)));
    await p.goto(`http://localhost:${server.address().port}/repro.html#${encodeURIComponent(JSON.stringify({ surfaces: 1, name, w: vp.width, h: vp.height, lang }))}`);
    await p.waitForTimeout(name === 'learn' ? 9000 : 3500);
    const clip = process.env.CLIP ? process.env.CLIP.split(',').map(Number) : null; // CLIP=y,h (CSS px) — 긴 화면을 잘라 보기
    await p.screenshot({ path: path.join(out, `${name}${lang === 'ko' ? '' : '-' + lang}${clip ? '-y' + clip[0] : ''}.png`), ...(clip ? { clip: { x: 0, y: clip[0], width: vp.width, height: clip[1] } } : {}) });
    console.log('shot', name);
    await ctx.close();
  }
  await b.close(); server.close();
})();
