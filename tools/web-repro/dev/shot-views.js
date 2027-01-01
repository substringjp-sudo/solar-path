/**
 * 앱 화면(web-repro)을 맥북 Chrome GPU 로 띄워 시선 여러 개를 찍습니다(2026-12-17 지평선 보라 띠 재현에 씀).
 *   sh tools/web-repro/build.sh
 *   node tools/web-repro/dev/shot-views.js /tmp/out/name '{"t":"2026-12-17T02:43:00Z","lat":37.45,"lon":127.145,"elevM":60,"eyeH":1.6,"sunAlt":29,"sunAz":176,"vol":1,"ring":1,"w":390,"h":640,"shots":[{"az":90,"el":1,"fov":60},{"az":300,"el":1,"fov":60}]}' [기다림 ms=40000]
 * → /tmp/out/name-0.png, -1.png … (shots 순서). 셰이더 항 가리기: 번들(.harness/web-repro/_expo/static/js/web/*.js) 안 GLSL 문자열을 잠깐 바꿔 찍음(저장소 코드는 그대로).
 * DEM_DIR=폴더 면 그 폴더의 z_x_y.png 를 고도 타일 대신 씁니다(`tools/geo/bare_earth.py` 확인용).
 * GEO_DIR=폴더 면 그 폴더의 PMTiles 층을 함께 씁니다(예: `.cache/geo-trial`, look:{"nature":1} 자연 지형 실험).
 * QS='?demring=1' 처럼 주소 스위치를 붙입니다. CHROME_BIN=실행 파일(컨테이너).
 * look:{"near":1} 이면 근경 정밀(실험)로 찍음(`terrainLook.near`).
 */
const { chromium } = require((process.env.PW_DIR || '/tmp/pw') + '/node_modules/playwright-core');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const dir = require('path').resolve(__dirname, '../../../.harness/web-repro');
const [out, hashJson, waitMs = '40000'] = process.argv.slice(2);
const types = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png', '.bin': 'application/octet-stream' };
const server = http.createServer((req, res) => { const f = path.join(dir, decodeURIComponent(req.url.split('?')[0].split('#')[0])); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); }).listen(0);
(async () => {
  const b = await chromium.launch({ ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' }), headless: true, args: ['--ignore-gpu-blocklist', '--enable-gpu'] });
  const Q = JSON.parse(hashJson);
  const ctx = await b.newContext({ viewport: { width: Q.w, height: Q.h }, deviceScaleFactor: 1 });
  const CACHE = path.join(os.tmpdir(), 'solar-path-demcache'); fs.mkdirSync(CACHE, { recursive: true });
  await ctx.route(/elevation-tiles-prod/, async (route) => { const url = route.request().url(); const m = url.match(/terrarium\/(\d+)\/(\d+)\/(\d+)\.png/); const f = path.join(CACHE, m ? `${m[1]}_${m[2]}_${m[3]}.png` : 'x.png'); const o = process.env.DEM_DIR && path.join(process.env.DEM_DIR, path.basename(f)); if (o && fs.existsSync(o)) { await route.fulfill({ status: 200, contentType: 'image/png', body: fs.readFileSync(o), headers: { 'access-control-allow-origin': '*' } }); return; } try { if (!fs.existsSync(f)) execFileSync('curl', ['-sS', '--fail', '--max-time', '25', '-o', f, url]); await route.fulfill({ status: 200, body: fs.readFileSync(f), headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' } }); } catch (e) { await route.fulfill({ status: 404, body: '' }); } });
  // GEO_DIR=폴더 — 그 폴더 manifest.json 의 층을 실제 목록에 더하고 PMTiles 를 로컬에서 줌(올리기 전 확인용)
  if (process.env.GEO_DIR) await ctx.route(/geo\.pplaner\.com\/geo\//, async (route) => {
    const req = route.request(), name = path.basename(new URL(req.url()).pathname), f = path.join(process.env.GEO_DIR, name);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*' };
    if (name === 'manifest.json') {
      const live = JSON.parse(execFileSync('curl', ['-sS', '--fail', '--max-time', '20', 'https://geo.pplaner.com/geo/manifest.json']).toString());
      live.layers.push(...JSON.parse(fs.readFileSync(f, 'utf8')).layers);
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(live) });
    }
    if (!fs.existsSync(f)) return route.continue();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers().range || ''), size = fs.statSync(f).size;
    const from = m ? +m[1] : 0, to = Math.min(m ? +m[2] : size - 1, size - 1), buf = Buffer.alloc(to - from + 1), fd = fs.openSync(f, 'r');
    fs.readSync(fd, buf, 0, buf.length, from); fs.closeSync(fd);
    return route.fulfill({ status: 206, headers: { ...cors, 'content-range': `bytes ${from}-${to}/${size}`, 'content-type': 'application/octet-stream' }, body: buf });
  });
  // 대기질(AOD · PM) — 하네스에선 브라우저 요청이 502/CORS 로 막혀 연무가 꺼진 채 찍혔음(2026-12-18). curl 로 대신 받아 넘김.
  await ctx.route(/air-quality-api\.open-meteo\.com/, async (route) => { try { const body = execFileSync('curl', ['-sS', '--fail', '--max-time', '25', route.request().url()]); await route.fulfill({ status: 200, body, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' } }); } catch (e) { await route.fulfill({ status: 502, body: '' }); } });
  // METAR_FIXTURE=파일.json — aviationweather.gov METAR 요청(하네스에선 CORS 로 막힘)에 이 JSON(같은 형식 배열)을 돌려줌
  if (process.env.METAR_FIXTURE) { const body = fs.readFileSync(process.env.METAR_FIXTURE, 'utf8'); await ctx.route(/(aviationweather\.gov\/api\/data|\/api)\/metar/, (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body })); }
  const p = await ctx.newPage();
  const logs = [];
  p.on('console', m => { if (m.type() === 'error') logs.push(m.text().slice(0, 200)); });
  p.on('pageerror', e => logs.push('PAGEERROR ' + (e.message).slice(0, 300)));
  await p.goto(`http://localhost:${server.address().port}/repro.html${process.env.QS || ''}#${encodeURIComponent(hashJson)}`);
  await p.waitForTimeout(+waitMs);
  const views = Q.shots || [Q.view];
  for (let i = 0; i < views.length; i++) {
    // 첫 장도 shots[0] 방향으로(예전엔 hash 의 view 가 없으면 기본 시선으로 찍혀 고도각이 무시됐음, 2026-12-18)
    if (i > 0 || (Q.shots && !Q.view)) { await p.evaluate((v) => globalThis.__set({ view: v }), views[i]); await p.waitForTimeout(6000); }
    await p.screenshot({ path: `${out}-${i}.png` });
  }
  console.log(JSON.stringify({ logs: logs.slice(0, 6), ring: await p.evaluate(() => globalThis.__ringReady), sat: await p.evaluate(() => globalThis.__sat), twave: await p.evaluate(() => globalThis.__twave), twaveSim: await p.evaluate(() => globalThis.__twaveSim), airFog: await p.evaluate(() => globalThis.__airFog) }));
  await b.close(); server.close();
})();
