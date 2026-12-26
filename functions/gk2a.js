'use strict';

/**
 * gk2a.js — 기상청 API허브 "천리안2A호 기상산출물 지점 조회"(nph_sun_sat_txt, DSR = 지면 하향 단파복사)를 하루 낮 10분 값으로.
 * 명세: https://apihub.kma.go.kr/specs/13-industry-specific/01-energy/01-solar-power/05-gk2a-products-point.yml
 * 인증키는 본인만 쓸 수 있어 앱에 넣지 않고 서버 비밀값(KMA_API_KEY)에만 둠.
 */

/** API 가 받는 범위 */
const BOX = { south: 33, north: 43, west: 124, east: 132 };
const KST_MS = 9 * 3600_000;
const FIRST_DAY = '20190725';
/** 낮만 청함(한국 시각). 자료 한 칸마다 위성 파일을 읽는 API 라 밤을 빼 줄임 */
const DAY_START_H = 5, DAY_END_H = 20;

const stamp = (ms) => new Date(ms).toISOString().replace(/\D/g, '').slice(0, 12);

/** 요청 인자를 확인하고 0.05° 칸 · 10분 눈금으로 맞춤. 틀리면 null. tm2 < tm1 이면 아직 청할 낮이 없음. */
function gk2aQuery(q, nowMs) {
  const lat = Number(q.lat), lon = Number(q.lon), day = String(q.day || '');
  if (!q.lat || !q.lon || !(lat >= BOX.south && lat <= BOX.north && lon >= BOX.west && lon <= BOX.east) || !/^\d{8}$/.test(day)) return null;
  const midnight = Date.parse(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00Z`) - KST_MS;
  if (!Number.isFinite(midnight) || stamp(midnight + KST_MS).slice(0, 8) !== day || day < FIRST_DAY || midnight > nowMs) return null;
  const from = midnight + DAY_START_H * 3600_000, end = midnight + DAY_END_H * 3600_000;
  const to = Math.min(end, Math.floor(nowMs / 600_000) * 600_000);
  return { lat: (Math.round(lat * 20) / 20).toFixed(2), lon: (Math.round(lon * 20) / 20).toFixed(2), from, to, past: nowMs - end > 6 * 3600_000 };
}

const isStamp = (t) => /^20\d{10}$/.test(t) && Number(t.slice(4, 6)) <= 12 && Number(t.slice(8, 10)) < 24;

/**
 * 응답 글 → [시각(UTC ms), W/m²][]. 명세의 출력 변수(TMFC, VAR, LON, LAT, 시각별 값)만 공개돼 있어
 * 시각이 머리줄에 늘어선 표와 줄마다 시각이 하나인 표를 모두 읽음. 음수 · 1500 초과는 결측.
 */
function parseGk2aPoint(text) {
  const out = new Map();
  let cols = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const head = /TMFC|\bLAT\b|\bLON\b/i.test(raw) || raw.trimStart().startsWith('#');
    const tok = raw.replace(/^[#\s]+/, '').split(/[\s,=]+/).filter(Boolean);
    const at = tok.filter(isStamp);
    if (head) { if (at.length && /TMFC|\bLAT\b|\bLON\b/i.test(raw)) cols = at; continue; }
    if (!tok.length) continue;
    const pairs = cols.length ? cols.map((t, i) => [t, tok[tok.length - cols.length + i]]) : at.length ? [[at[at.length - 1], tok[tok.length - 1]]] : [];
    for (const [t, s] of pairs) {
      const v = Number(s);
      if (s === undefined || isStamp(s) || !Number.isFinite(v)) continue;
      const ms = Date.parse(`${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(8, 10)}:${t.slice(10)}:00Z`);
      if (Number.isFinite(ms)) out.set(ms, v >= 0 && v <= 1500 ? Math.round(v * 10) / 10 : null);
    }
  }
  return [...out].sort((a, b) => a[0] - b[0]);
}

async function handleGk2a(req, res, fetchWithTimeout, key) {
  const q = gk2aQuery(req.query, Date.now());
  if (!q) { res.status(400).json({ error: 'Invalid lat/lon/day' }); return; }
  if (!key) { res.status(503).json({ error: 'KMA key not configured' }); return; }
  let points = [];
  if (q.to >= q.from) {
    const up = await fetchWithTimeout(
      `https://apihub.kma.go.kr/api/typ01/cgi-bin/url/nph_sun_sat_txt?tm1=${stamp(q.from)}&tm2=${stamp(q.to)}&int=10&varn=DSR&lat=${q.lat}&lon=${q.lon}&authKey=${encodeURIComponent(key)}`,
      { method: 'GET' }, 15000);
    const body = await up.text();
    points = up.ok ? parseGk2aPoint(body) : [];
    if (!points.length) {
      // 형식이 바뀌었거나 활용신청 전. 원문 앞부분만 서버 기록에 남김(키는 응답에 없음)
      console.error('gk2a upstream', up.status, body.slice(0, 400));
      res.set('Cache-Control', 'public, max-age=60, s-maxage=300');
      res.status(502).json({ error: 'GK2A upstream error' });
      return;
    }
  }
  res.set('Cache-Control', q.past ? 'public, max-age=3600, s-maxage=86400' : 'public, max-age=120, s-maxage=600');
  res.status(200).json({ lat: Number(q.lat), lon: Number(q.lon), unit: 'W/m2', points });
}

module.exports = { gk2aQuery, parseGk2aPoint, handleGk2a };
