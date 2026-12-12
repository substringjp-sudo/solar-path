#!/usr/bin/env node
/**
 * 위성 브릿지 미리보기 렌더(맥북 Chrome 실 GPU). 장면 목록(JSON: [{name, lat, lon, ld, tilt, yaw, salt, saz, w, h}]) → outDir/name.png
 *   NODE_PATH=/tmp/pwtool/node_modules node tools/bridge-preview/run.js tools/bridge-preview/scenes.json outDir
 */
let chromium; try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/tmp/pwtool/node_modules/playwright')); }
const { execFileSync } = require('child_process');
const http = require('http'), fs = require('fs'), path = require('path');
const REPO = path.resolve(__dirname, '../..'), ROOT = path.join(REPO, '.harness/bridge-preview');
const [scenesFile, outDir] = process.argv.slice(2);
fs.mkdirSync(ROOT, { recursive: true }); fs.mkdirSync(outDir, { recursive: true });
const gs = './tools/globe-preview/stubs', st = './tools/bridge-preview/stubs', vs = './tools/bridge-preview/stubs';
execFileSync('npx', ['--yes', 'esbuild@0.28.2', 'tools/bridge-preview/entry.ts', '--bundle', '--format=esm', `--outfile=${path.join(ROOT, 'app.js')}`,
  '--define:__DEV__=false', `--alias:react-native=${gs}/react-native.js`, `--alias:expo-gl=${gs}/expo-gl.js`, `--alias:expo-three=${st}/expo-three.js`, `--alias:expo-asset=${gs}/expo-asset.js`,
  `--alias:expo=${st}/expo.js`, `--alias:expo-file-system=${vs}/expo-file-system`, '--loader:.png=file', '--loader:.jpg=file', '--asset-names=[name]', '--external:node:*', '--log-level=warning'], { cwd: REPO, stdio: 'inherit' });
fs.writeFileSync(path.join(ROOT, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module" src="app.js"></script></body></html>');
const server = http.createServer((req, res) => {
  const f = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }); fs.createReadStream(f).pipe(res);
}).listen(0);
(async () => {
  const b = await chromium.launch({ channel: 'chrome', args: ['--ignore-gpu-blocklist', '--enable-webgl'] });
  const scenes = JSON.parse(fs.readFileSync(scenesFile, 'utf8'));
  for (const s of scenes) {
    const p = await b.newPage({ viewport: { width: s.w ?? 540, height: s.h ?? 1170 } });
    p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('console:', m.text().slice(0, 400)); });
    const q = Object.entries({ w: 540, h: 1170, ...s }).filter(([k]) => k !== 'name').map(([k, v]) => `${k}=${v}`).join('&');
    await p.goto(`http://localhost:${server.address().port}/index.html?${q}`);
    await p.waitForFunction(() => document.title === 'READY', null, { timeout: 90000 });
    await (await p.$('canvas')).screenshot({ path: path.join(outDir, s.name + '.png') });
    await p.close(); console.log(s.name);
  }
  await b.close(); server.close();
})();
