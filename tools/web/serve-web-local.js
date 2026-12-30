#!/usr/bin/env node
'use strict';

/**
 * serve-web-local.js — `dist/web` 정적 파일 + `/api/*` 로컬 프록시 서버.
 *
 * `npx serve dist/web`은 정적 파일만 서빙해서 `/api/metar`, `/api/himawari/*`, `/api/overpass`가
 * 404를 반환합니다. 이 스크립트는 Firebase Hosting + Cloud Functions(`apiProxy`) 배포 전에도
 * 로컬 브라우저에서 모든 API를 CORS·404 없이 그대로 테스트할 수 있게 해줍니다.
 *
 * 사용법:
 *   npm run serve:web
 *   PORT=4000 npm run serve:web
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const DIST_DIR = path.join(ROOT, 'dist', 'web');
const PORT = Number(process.env.PORT || 3000);
const USER_AGENT = 'ForeScape-LocalWebProxy/1.0';

const BBOX_RE = /^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/;
const HIMAWARI_TILE_RE = /^\d{14}\/fd\/\d{14}\/B13\/TBB\/\d{1,2}\/\d{1,3}\/\d{1,3}\.jpg$/;
const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.bin': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

async function fetchWithTimeout(url, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'GET',
      signal: ctl.signal,
      headers: { 'User-Agent': USER_AGENT },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function handleApi(req, res, parsedUrl) {
  const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  try {
    if (pathname === '/api/health') {
      sendJson(res, 200, { ok: true, mode: 'local-proxy' });
      return;
    }

    if (pathname === '/api/metar') {
      const bbox = String(parsedUrl.searchParams.get('bbox') || '').trim();
      const hoursRaw = Number(parsedUrl.searchParams.get('hours') || 6);
      const hours = Number.isFinite(hoursRaw) ? Math.max(1, Math.min(24, Math.round(hoursRaw))) : 6;
      if (!BBOX_RE.test(bbox)) {
        sendJson(res, 400, { error: 'Invalid bbox parameter' });
        return;
      }
      const upstream = `https://aviationweather.gov/api/data/metar?bbox=${encodeURIComponent(bbox)}&format=json&hours=${hours}`;
      const upRes = await fetchWithTimeout(upstream, 9000);
      const body = await upRes.text();
      res.writeHead(upRes.status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=180',
      });
      res.end(body);
      return;
    }

    if (pathname.startsWith('/api/himawari/')) {
      const subpath = pathname.slice('/api/himawari/'.length);
      const isTimes = subpath === 'targetTimes_fd.json';
      if (!isTimes && !HIMAWARI_TILE_RE.test(subpath)) {
        sendJson(res, 400, { error: 'Unsupported Himawari path' });
        return;
      }
      const upstream = `https://www.jma.go.jp/bosai/himawari/data/satimg/${subpath}`;
      const upRes = await fetchWithTimeout(upstream, 10000);
      if (!upRes.ok) {
        sendJson(res, upRes.status, { error: `Himawari HTTP ${upRes.status}` });
        return;
      }
      const buf = Buffer.from(await upRes.arrayBuffer());
      res.writeHead(200, {
        'Content-Type': isTimes ? 'application/json; charset=utf-8' : 'image/jpeg',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': isTimes ? 'public, max-age=120' : 'public, max-age=3600',
      });
      res.end(buf);
      return;
    }

    if (pathname === '/api/overpass') {
      const dataParam = String(parsedUrl.searchParams.get('data') || '');
      if (!dataParam || dataParam.length > 4096) {
        sendJson(res, 400, { error: 'Invalid or missing Overpass query' });
        return;
      }
      let lastStatus = 502;
      for (const base of OVERPASS_MIRRORS) {
        try {
          const upRes = await fetchWithTimeout(`${base}?data=${encodeURIComponent(dataParam)}`, 12000);
          lastStatus = upRes.status;
          if (!upRes.ok) continue;
          const body = await upRes.text();
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'public, max-age=3600',
          });
          res.end(body);
          return;
        } catch {
          // 다음 미러 시도
        }
      }
      sendJson(res, lastStatus >= 400 ? lastStatus : 502, { error: 'All Overpass mirrors failed' });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    const msg = err && err.name === 'AbortError' ? 'Upstream timeout' : 'Proxy request failed';
    sendJson(res, 504, { error: msg });
  }
}

function serveStatic(req, res, parsedUrl) {
  let relPath = decodeURIComponent(parsedUrl.pathname);
  if (relPath === '/') relPath = '/index.html';
  if (relPath === '/wasm/native_bake_wasm.js') {
    const distWasm = path.join(DIST_DIR, 'wasm', 'native_bake_wasm.js');
    const srcWasm = path.join(ROOT, 'modules', 'native-bake', 'wasm', 'native_bake_wasm.cjs');
    const wasmFile = fs.existsSync(distWasm) ? distWasm : srcWasm;
    if (fs.existsSync(wasmFile)) {
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(wasmFile).pipe(res);
      return;
    }
  }
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(DIST_DIR, safePath);

  if (!filePath.startsWith(DIST_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // 정적 에셋 요청이 없으면 404, SPA 라우트면 index.html 폴백
    if (path.extname(safePath)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    filePath = path.join(DIST_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': safePath.startsWith('/_expo/static/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  console.error(`[serve-web-local] ${DIST_DIR}/index.html not found. Run "npm run build:web" first.`);
  process.exit(1);
}

const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url || '/', `http://localhost:${PORT}`);
  if (parsedUrl.pathname.startsWith('/api/')) {
    void handleApi(req, res, parsedUrl);
    return;
  }
  serveStatic(req, res, parsedUrl);
});

server.listen(PORT, () => {
  console.log(`[serve-web-local] ForeScape web + API proxy running at http://localhost:${PORT}`);
  console.log(`[serve-web-local] Serving static files from ${DIST_DIR}`);
});
