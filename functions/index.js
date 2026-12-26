'use strict';

/**
 * ForeScape Web API Proxy (Firebase Cloud Functions v2)
 *
 * 브라우저 CORS 제한을 우회하고 Firebase Hosting CDN(`s-maxage`) 공유 캐시를 활용하기 위한
 * 엄격한 화이트리스트 기반 프록시입니다.
 *
 * 지원 경로:
 * - GET /api/health
 * - GET /api/metar?bbox=...&format=json&hours=6
 * - GET /api/himawari/targetTimes_fd.json
 * - GET /api/himawari/<basetime>/fd/<validtime>/B13/TBB/<z>/<x>/<y>.jpg
 * - GET /api/overpass?data=...
 * - GET /api/gk2a?lat=37.55&lon=127.00&day=20261227 (천리안 2A 일사, 한국 날짜)
 */
const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { handleGk2a } = require('./gk2a');

/** 기상청 API허브 인증키. 넣는 법: firebase functions:secrets:set KMA_API_KEY --project p-plan */
const KMA_API_KEY = defineSecret('KMA_API_KEY');

const REGION = 'asia-northeast3';
const USER_AGENT = 'ForeScape-WebProxy/1.0';

const BBOX_RE = /^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/;
const HIMAWARI_TILE_RE = /^\d{14}\/fd\/\d{14}\/B13\/TBB\/\d{1,2}\/\d{1,3}\/\d{1,3}\.jpg$/;

const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

function setCorsHeaders(res) {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: ctl.signal,
      headers: {
        'User-Agent': USER_AGENT,
        ...(options && options.headers ? options.headers : {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function handleMetar(req, res) {
  const bbox = String(req.query.bbox || '').trim();
  const hoursRaw = Number(req.query.hours || 6);
  const hours = Number.isFinite(hoursRaw) ? Math.max(1, Math.min(24, Math.round(hoursRaw))) : 6;

  if (!BBOX_RE.test(bbox)) {
    res.status(400).json({ error: 'Invalid bbox parameter' });
    return;
  }

  const upstream = `https://aviationweather.gov/api/data/metar?bbox=${encodeURIComponent(bbox)}&format=json&hours=${hours}`;
  const upRes = await fetchWithTimeout(upstream, { method: 'GET' }, 9000);
  const body = await upRes.text();

  if (!upRes.ok) {
    res.status(upRes.status).type('application/json').send(body || JSON.stringify({ error: 'METAR upstream error' }));
    return;
  }

  res.set('Cache-Control', 'public, max-age=180, s-maxage=300');
  res.status(200).type('application/json').send(body);
}

async function handleHimawari(req, res, subpath) {
  const isTimes = subpath === 'targetTimes_fd.json';
  const isTile = HIMAWARI_TILE_RE.test(subpath);

  if (!isTimes && !isTile) {
    res.status(400).json({ error: 'Unsupported Himawari path' });
    return;
  }

  const upstream = `https://www.jma.go.jp/bosai/himawari/data/satimg/${subpath}`;
  const upRes = await fetchWithTimeout(upstream, { method: 'GET' }, 10000);

  if (!upRes.ok) {
    res.status(upRes.status).json({ error: `Himawari upstream HTTP ${upRes.status}` });
    return;
  }

  const buf = Buffer.from(await upRes.arrayBuffer());
  const contentType = isTimes ? 'application/json; charset=utf-8' : 'image/jpeg';
  const cacheControl = isTimes
    ? 'public, max-age=120, s-maxage=180'
    : 'public, max-age=3600, s-maxage=86400, immutable';

  res.set('Cache-Control', cacheControl);
  res.status(200).type(contentType).send(buf);
}

async function handleOverpass(req, res) {
  const dataParam =
    typeof req.query.data === 'string'
      ? req.query.data
      : typeof req.body === 'string'
        ? req.body
        : req.body && typeof req.body.data === 'string'
          ? req.body.data
          : '';

  if (!dataParam || dataParam.length > 4096) {
    res.status(400).json({ error: 'Invalid or missing Overpass query' });
    return;
  }

  let lastStatus = 502;
  for (const base of OVERPASS_MIRRORS) {
    try {
      const upstream = `${base}?data=${encodeURIComponent(dataParam)}`;
      const upRes = await fetchWithTimeout(upstream, { method: 'GET' }, 12000);
      lastStatus = upRes.status;
      if (!upRes.ok) continue;

      const body = await upRes.text();
      res.set('Cache-Control', 'public, max-age=3600, s-maxage=86400');
      res.status(200).type('application/json').send(body);
      return;
    } catch {
      // 다음 Overpass 미러 시도
    }
  }

  res.status(lastStatus >= 400 ? lastStatus : 502).json({ error: 'All Overpass mirrors failed' });
}

exports.apiProxy = onRequest(
  {
    region: REGION,
    memory: '256MiB',
    timeoutSeconds: 30,
    maxInstances: 20,
    secrets: [KMA_API_KEY],
  },
  async (req, res) => {
    setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }

    const reqPath = (req.path || '/').replace(/\/+$/, '') || '/';

    try {
      if (reqPath === '/api/health') {
        res.set('Cache-Control', 'no-store');
        res.status(200).json({ ok: true, service: 'forescape-api-proxy', region: REGION });
        return;
      }

      if (reqPath === '/api/metar') {
        await handleMetar(req, res);
        return;
      }

      if (reqPath.startsWith('/api/himawari/')) {
        const subpath = reqPath.slice('/api/himawari/'.length);
        await handleHimawari(req, res, subpath);
        return;
      }

      if (reqPath === '/api/gk2a') {
        await handleGk2a(req, res, fetchWithTimeout, KMA_API_KEY.value());
        return;
      }

      if (reqPath === '/api/overpass') {
        await handleOverpass(req, res);
        return;
      }

      res.status(404).json({ error: 'Not found' });
    } catch (err) {
      const message = err && err.name === 'AbortError' ? 'Upstream timeout' : 'Proxy request failed';
      res.status(504).json({ error: message });
    }
  },
);
