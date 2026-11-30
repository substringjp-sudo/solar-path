const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const dir = path.resolve('.harness/web-repro'); const out = process.argv[2]; fs.mkdirSync(out, { recursive: true });
const times = process.argv.slice(3);
const types = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png', '.bin': 'application/octet-stream' };
const server = http.createServer((req, res) => { const f = path.join(dir, decodeURIComponent(req.url.split('?')[0].split('#')[0])); if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); }).listen(0);
(async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--ignore-gpu-blocklist', '--enable-gpu'] });
  const ctx = await b.newContext({ viewport: { width: 390, height: +(process.env.VH||640) }, deviceScaleFactor: 1 });
  await ctx.route(/aviationweather\.gov/, async (route) => { const t = Math.floor(Date.parse((process.env.DAY || '2026-11-27') + 'T' + (process.argv[3].length > 5 ? process.argv[3] : process.argv[3] + ':00') + 'Z') / 1000) - 600; const mk = (id, la, lo, cov, base) => ({ icaoId: id, lat: la, lon: lo, obsTime: t, clouds: [{ cover: cov, base }], visib: '6+', temp: 8, dewp: 2, rawOb: id + ' ' + cov }); await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(JSON.parse(process.env.METAR || '[]').map(a => mk(...a)).concat(t > 0 ? [] : [])) }); });
  const CACHE = path.join(os.tmpdir(), 'solar-path-demcache'); fs.mkdirSync(CACHE, { recursive: true });
  await ctx.route(/elevation-tiles-prod/, async (route) => { const url = route.request().url(); const m = url.match(/terrarium\/(\d+)\/(\d+)\/(\d+)\.png/); const f = path.join(CACHE, m ? `${m[1]}_${m[2]}_${m[3]}.png` : 'x.png'); try { if (!fs.existsSync(f)) execFileSync('curl', ['-sS', '--fail', '--max-time', '25', '-o', f, url]); await route.fulfill({ status: 200, body: fs.readFileSync(f), headers: { 'access-control-allow-origin': '*', 'content-type': 'image/png' } }); } catch (e) { await route.fulfill({ status: 404, body: '' }); } });
  for (const t of times) {
    const p = await ctx.newPage();
    const hash = JSON.stringify({ ...(process.env.EXTRA ? JSON.parse(process.env.EXTRA) : {}), t: (process.env.DAY || '2026-11-27') + `T${t.length > 5 ? t : t + ':00'}Z`, lat: 37.5665, lon: 126.978, elevM: +(process.env.ELEV||300), view: process.env.VIEW ? JSON.parse(process.env.VIEW) : { az: 254, el: -6, fov: 60 }, vol: 1, ring: 1, w: 390, h: +(process.env.VH||640) });
    await p.goto(`http://localhost:${server.address().port}/repro.html#${encodeURIComponent(hash)}`);
    await p.waitForTimeout(+(process.env.WAIT || 25000));
    const sun = await p.evaluate(() => JSON.stringify({ lum: globalThis.__volStats?.meterLum, gain: globalThis.__volStats?.meterGain, dbg: globalThis.__meterDbg, sync: globalThis.__meterSync }));
    const f = path.join(out, `t${t.replace(/:/g, '')}.png`);
    await p.screenshot({ path: f });
    const lum = await p.evaluate(async (src) => 0, f);
    console.log(t, sun);
    await p.close();
  }
  await b.close(); server.close();
})();
