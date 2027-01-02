#!/usr/bin/env node
/**
 * measure-metar-okta.js — 공항(METAR) 운량 등급의 대표값(`metar.ts` OKTA_PCT)을 위성 일사로 되재는 자.
 *
 *   PW_DIR=<esbuild 가 든 폴더> node tools/weather-truth/measure-metar-okta.js [자료 저장 폴더] [시작 끝]
 *
 * 공항 자리의 예보(ecmwf + icon 평균)를 그 공항의 직전 보고로 동화(`assimilateObserverWeather` — 앱 코드 그대로)한 뒤,
 * 총운량 → 하늘 투과 τ 를 같은 시각 위성 일사의 τ(맑은 날 = 상위 5 %)와 견줍니다. BKN 값을 바꿔 가며 치우침(평균 차)과 오차(RMS)를 찍습니다.
 * 한국은 2026-11-20 뒤 위성 일사가 비어 있어 기본 기간은 2026-10-01 ~ 11-19.
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
const [dir = fs.mkdtempSync(path.join(os.tmpdir(), 'okta-')), d0 = '2026-10-01', d1 = '2026-11-19'] = process.argv.slice(2);
const ST = { RKTU: [36.717, 127.499], RKSS: [37.558, 126.791], RKSI: [37.469, 126.451], RKJK: [35.904, 126.616], RKPK: [35.18, 128.938], RKTN: [35.894, 128.659], RKJJ: [35.126, 126.809], RJFF: [33.585, 130.451], RJTT: [35.553, 139.781], RJOO: [34.786, 135.438], RJCC: [42.775, 141.692], RJSS: [38.14, 140.917] };
const ids = Object.keys(ST), la = ids.map(i => ST[i][0]), lo = ids.map(i => ST[i][1]);

const get = (name, url) => {
  const f = path.join(dir, name);
  if (!fs.existsSync(f)) execFileSync('curl', ['-sSf', '--max-time', '120', '-o', f, url], { stdio: 'inherit' });
  return fs.readFileSync(f, 'utf8');
};
(async () => {
  fs.mkdirSync(dir, { recursive: true });
  const at = `latitude=${la}&longitude=${lo}&start_date=${d0}&end_date=${d1}&timezone=GMT`, [y0, m0, a0] = d0.split('-'), [y1, m1, a1] = d1.split('-');
  const csv = get('metar.csv', `https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?${ids.map(i => 'station=' + i).join('&')}&data=metar&year1=${y0}&month1=${+m0}&day1=${+a0}&year2=${y1}&month2=${+m1}&day2=${+a1}&tz=Etc/UTC&format=onlycomma&latlon=yes`);
  const fc = JSON.parse(get('fc.json', `https://historical-forecast-api.open-meteo.com/v1/forecast?${at}&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,precipitation&models=ecmwf_ifs025,icon_seamless`));
  const sat = JSON.parse(get('sat.json', `https://satellite-api.open-meteo.com/v1/archive?${at}&hourly=shortwave_radiation&models=satellite_radiation_seamless`));

  const entry = path.join(dir, 'entry.ts'), out = path.join(dir, 'app.mjs'), stub = path.join(ROOT, 'tools/audit/rn-stub.cjs');
  fs.writeFileSync(entry, ["{ assimilateObserverWeather } from '#/weather/dataAssimilation'", "{ tauFromCover, clearSkyGHIMean, MIN_CLEAR_GHI } from '#/weather/satelliteBias'", "{ parseMetarItem, OKTA_PCT } from '#/weather/metar'", "{ sunPosition } from '#/astronomy/solarPosition'"].map(l => 'export ' + l.replace('#', ROOT + '/src/utils') + ';').join('\n'));
  const bin = process.env.PW_DIR ? path.join(process.env.PW_DIR, 'node_modules/.bin/esbuild') : 'esbuild';
  execFileSync(bin, [entry, '--bundle', '--format=esm', '--platform=node', '--define:__DEV__=false', '--alias:react-native=' + stub, '--alias:expo-file-system/legacy=' + stub, '--alias:expo-file-system=' + stub, '--alias:@react-native-async-storage/async-storage=' + path.join(ROOT, 'tools/genus-ruler/shape/async-storage-stub.js'), '--loader:.png=empty', '--external:@shopify/react-native-skia', '--log-level=error', '--outfile=' + out], { cwd: ROOT, stdio: 'inherit' });
  const A = await import('file://' + out);

  const M = {};
  for (const l of csv.split('\n').slice(1)) {
    const [id, t, lon, lat, ...r] = l.split(',');
    if (!r.length) continue;
    const raw = r.join(',').split(/ (?:TEMPO|BECMG|RMK)/)[0];
    (M[id] ??= []).push({ icaoId: id, lat: +lat, lon: +lon, obsTime: Date.parse(t.replace(' ', 'T') + 'Z') / 1000, rawOb: raw, clouds: [...raw.matchAll(/\b(FEW|SCT|BKN|OVC|VV)(\d{3})/g)].map(m => ({ cover: m[1], base: +m[2] * 100 })), wxString: (raw.match(/ ([-+]?(?:SH|TS|FZ)?(?:RA|SN|DZ)+)(?= )/) || [])[1] ?? null });
  }
  const jobs = [];
  ids.forEach((id, i) => {
    const h = fc[i].hourly, s = sat[i].hourly, cz = ms => Math.sin(A.sunPosition(new Date(ms), la[i], lo[i]).altitude);
    const raw = s.time.map((t, k) => { const cs = A.clearSkyGHIMean(Date.parse(t + 'Z'), cz), v = s.shortwave_radiation[k]; return cs >= A.MIN_CLEAR_GHI && v != null ? v / cs : null; });
    const so = raw.filter(x => x != null).sort((a, b) => a - b), scale = so[Math.floor(0.95 * (so.length - 1))];
    s.time.forEach((t, k) => {
      if (raw[k] == null || k < 1) return;
      const ms = Date.parse(t + 'Z') - 1800e3;   // 일사는 직전 한 시간 평균 → 가운데 시각
      const q = v => ['ecmwf_ifs025', 'icon_seamless'].map(m => [h[`${v}_${m}`][k - 1], h[`${v}_${m}`][k]]), ok = a => a.flat().every(Number.isFinite), mean = a => a.flat().reduce((x, y) => x + y, 0) / 4, spread = a => Math.abs(a[0][0] + a[0][1] - a[1][0] - a[1][1]) / 4;
      const [L, Mi, H, T] = ['cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'cloud_cover'].map(q);
      const rep = (M[id] ?? []).filter(m => m.obsTime * 1e3 <= ms && m.obsTime * 1e3 > ms - 3600e3).at(-1), metar = rep && A.parseMetarItem(rep, la[i], lo[i]);
      if (!metar || ![L, Mi, H, T].every(ok)) return;
      const rank = { FEW: 1, SCT: 2, BKN: 3, OVC: 4, VV: 4 }, cls = Math.max(0, ...metar.layers.filter(l => l.baseFtAgl == null || l.baseFtAgl < 6560).map(l => rank[l.cover]));
      jobs.push({ id, cls, tau: Math.min(1, raw[k] / scale), args: { obs: { low: mean(L), mid: mean(Mi), high: mean(H), total: mean(T), spreadLow: spread(L), spreadMid: spread(Mi), spreadHigh: spread(H), precipitation: h.precipitation_ecmwf_ifs025[k], windULow: 0, windVLow: 0, distance: 0, azimuthOffset: 0 }, lat: la[i], lon: lo[i], groundM: 10, sceneMs: ms, sunAltDeg: 30, metars: [metar] } });
    });
  });
  const stat = (js, f) => { const e = js.map(j => f(j) - j.tau), b = e.reduce((a, x) => a + x, 0) / e.length; return `${Math.sqrt(e.reduce((a, x) => a + x * x, 0) / e.length).toFixed(4)} (${b >= 0 ? '+' : ''}${b.toFixed(3)})`; };
  const sets = { 전체: jobs, BKN: jobs.filter(j => j.cls === 3), 'BKN 한국': jobs.filter(j => j.cls === 3 && j.id[1] === 'K'), 'BKN 일본': jobs.filter(j => j.cls === 3 && j.id[1] === 'J'), 'BKN 예보≥80': jobs.filter(j => j.cls === 3 && j.args.obs.low >= 80) };
  console.log('오차 RMS(치우침 +면 실제보다 맑게 읽음) — ' + Object.entries(sets).map(([k, v]) => `${k} ${v.length}시간`).join(' · '));
  const row = (name, f) => console.log(name.padEnd(8), Object.entries(sets).map(([k, v]) => `${k} ${stat(v, f)}`).join('  '));
  row('예보만', j => A.tauFromCover(j.args.obs.total));
  const now = A.OKTA_PCT.BKN;
  for (const v of [75, 80, 85, 90]) { A.OKTA_PCT.BKN = v; row(`BKN ${v}${v === now ? '*' : ''}`, j => A.tauFromCover(A.assimilateObserverWeather(j.args).obs.total)); }
  console.log('* = 앱이 쓰는 값');
})();
