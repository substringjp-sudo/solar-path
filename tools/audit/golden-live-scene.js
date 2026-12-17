#!/usr/bin/env node
/**
 * golden-live-scene.js — `buildLiveScene`(liveScene.ts)의 **출력 고정 시험**. 거대 함수를 쪼갤 때 동작이 한 비트도 안 바뀌었는지 보는 안전망.
 *
 *   node tools/audit/golden-live-scene.js --record   # 지금 출력의 md5 를 tools/audit/golden-live-scene.json 에 적음(고치기 전에 한 번)
 *   node tools/audit/golden-live-scene.js            # 지금 출력이 적어 둔 것과 같은지 비교(다르면 어느 사례인지 알려 줌)
 *
 * 입력은 시드 고정 난수로 만든 합성 장면 N 개(맑음 · 적운 · 층적운 · 비 · 적란운 · 얇은 상층 · 두꺼운 상층 시트 · 습한 막 · 산 위 · 공항 관측…).
 * 같은 코드 → 같은 출력이어야 하므로 날짜 · 난수는 모두 고정. 출력은 JSON(NaN · undefined 는 글자로 바꿈)의 md5.
 */
const path = require('path'), os = require('os'), fs = require('fs'), crypto = require('crypto');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
const GOLD = path.join(__dirname, 'golden-live-scene.json');
const N = 360;

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-live-'));
  const entry = path.join(dir, 'entry.ts'), out = path.join(dir, 'live.mjs');
  fs.writeFileSync(entry, [
    `export { buildLiveScene } from '${ROOT}/src/engine/volumetric/liveScene';`,
    `export { getInterpolatedWeather, PROFILE_LEVELS, THERMO_TEMP_LEVELS, THERMO_RH_LEVELS } from '${ROOT}/src/utils/weather/weather';`,
  ].join('\n'));
  const stub = path.join(__dirname, 'rn-stub.cjs');
  execFileSync('npx', ['esbuild', entry, '--bundle', '--format=esm', '--platform=node', '--define:__DEV__=false', '--alias:react-native=' + stub, '--alias:expo-file-system/legacy=' + stub, '--alias:@react-native-async-storage/async-storage=' + path.join(ROOT, 'tools/genus-ruler/shape/async-storage-stub.js'), '--log-level=error', '--outfile=' + out], { cwd: ROOT, stdio: 'inherit' });
  const L = await import('file://' + out);
  const wrap = a => (a > 180 ? a - 360 : a);
  const ringPts = [{ distance: 0, azimuthOffset: 0 }];
  for (const a of [0, 60, 120, 180, -120, -60]) ringPts.push({ distance: 5, azimuthOffset: a });
  for (const d of [10, 30, 70, 130, 200, 280, 380]) for (let a = 0; a < 360; a += 30) ringPts.push({ distance: d, azimuthOffset: wrap(a) });

  const SCEN = ['clear', 'fairCu', 'mist', 'mist', 'sc', 'overcastRain', 'cb', 'thinCi', 'thickCi', 'mist', 'mountain', 'highMid', 'drizzleSt', 'snow'];
  const cases = [];
  for (let i = 0; i < N; i++) {
    const r = rng(1000 + i);
    const U = (a, b) => a + (b - a) * r();
    const kind = SCEN[i % SCEN.length];
    const hasPath = r() < 0.7;
    const day = Date.UTC(2026, Math.floor(U(0, 12)), Math.floor(U(1, 28)), 0, 0);
    const lat = U(-40, 60), lon = U(-170, 170);
    const hr = U(0, 24);                       // 세계시 시각(밤 · 낮 · 박명 모두)
    const date = new Date(day + hr * 3600000);
    const heightM = kind === 'mountain' ? U(900, 2400) : U(0, 120);
    // 종류별 운량 · 상태
    let low = 0, mid = 0, high = 0, precip = 0, rh = U(35, 80), dni = U(0, 800), cape = U(0, 150), vis = 24000, t2 = U(-5, 30), dew = t2 - U(2, 12), aod = U(0.05, 0.4), showers = 0;
    switch (kind) {
      case 'fairCu': low = U(10, 60); mid = U(0, 20); high = U(0, 30); cape = U(100, 500); break;
      case 'sc': low = U(55, 95); mid = U(0, 40); high = U(0, 60); break;
      case 'overcastRain': low = U(85, 100); mid = U(70, 100); high = U(50, 100); precip = U(0.1, 4); rh = U(88, 99); dew = t2 - U(0, 1.5); dni = U(0, 40); break;
      case 'cb': low = U(70, 100); mid = U(50, 100); high = U(40, 100); cape = U(900, 2500); showers = 1; precip = U(0.5, 6); break;
      case 'thinCi': high = U(1, 40); low = U(0, 8); mid = U(0, 8); break;
      case 'thickCi': high = U(80, 100); mid = U(0, 60); low = U(0, 20); dni = U(5, 60); break;
      case 'mist': low = 0; mid = 0; high = U(0, 10); rh = U(88, 99); dew = t2 - U(0.3, 1.5); vis = U(800, 6000); aod = U(0.3, 1.2); dni = U(40, 300); break;
      case 'highMid': mid = U(40, 100); high = U(20, 90); low = U(0, 40); break;
      case 'drizzleSt': low = U(90, 100); mid = U(0, 50); precip = U(0.02, 0.4); rh = U(90, 99); dew = t2 - U(0, 2); break;
      case 'snow': low = U(80, 100); mid = U(40, 100); precip = U(0.1, 2); t2 = U(-12, 1); dew = t2 - U(0, 2); break;
      case 'mountain': low = U(60, 100); mid = U(30, 100); precip = U(0, 1); rh = U(85, 99); break;
      default: break;
    }
    const total = Math.min(100, Math.max(low, mid, high) + U(0, 10));
    const hrs = Array.from({ length: 24 }, (_, k) => k);
    const t0 = day - 3 * 3600000;
    const timeMs = hrs.map(h => t0 + h * 3600000), time = timeMs.map(ms => new Date(ms).toISOString().slice(0, 13) + ':00');
    const prof = (base) => L.PROFILE_LEVELS.map((_, k) => Math.max(0, Math.min(100, base * (0.4 + 1.2 * rng(2000 + i * 31 + k)()))));
    const profH = L.PROFILE_LEVELS.map((p, k) => Math.round(44330 * (1 - Math.pow(p / 1013, 0.1903))));
    const profTemp = L.THERMO_TEMP_LEVELS.map((p, k) => t2 - 6.5 * (profH[k] ?? 0) / 1000 + (k === 3 && kind === 'mist' ? 4 : 0));
    const profRh = L.THERMO_RH_LEVELS.map((p, k) => kind === 'mist' ? (k <= 1 ? Math.min(100, rh + 2) : 20 + k) : Math.max(5, Math.min(100, rh - k * 4 + (kind === 'overcastRain' ? 5 : 0))));
    const wind = (s) => hrs.map(() => s);
    const wu = U(-60, 60), wv = U(-40, 40);
    const mk = (p, scale) => ({
      distance: p.distance, azimuthOffset: p.azimuthOffset, source: 'standard', origin: 'forecast',
      hourly: {
        time, timeMs,
        low: hrs.map(h => Math.max(0, Math.min(100, low * scale(p) * (0.9 + 0.2 * Math.sin(h * 0.5))))),
        mid: hrs.map(() => Math.max(0, Math.min(100, mid * scale(p)))),
        high: hrs.map(() => Math.max(0, Math.min(100, high * scale(p)))),
        total: hrs.map(() => total),
        directNormalIrradiance: hrs.map(() => dni),
        shortwaveRadiation: hrs.map(() => dni * 0.6),
        visibility: hrs.map(() => vis), humidity: hrs.map(() => rh), precipitation: hrs.map(() => precip),
        t2mC: hrs.map(() => t2), td2mC: hrs.map(() => dew), capeJkg: hrs.map(() => cape), showers: hrs.map(() => showers),
        gustKmh: hrs.map(() => U(5, 70)), aod550: hrs.map(() => aod), freezingLevelM: hrs.map(() => 2500 + (t2 - 10) * 150),
        profileHeightM: hrs.map(() => profH), profileCoverPct: hrs.map(() => prof(Math.max(low, mid, high))),
        profileTempC: hrs.map(() => profTemp), profileRhPct: hrs.map(() => profRh),
        layerAltLowKm: hrs.map(() => 1.2), layerAltMidKm: hrs.map(() => 4.2), layerAltHighKm: hrs.map(() => 9),
        windULow: wind(wu * 0.3), windVLow: wind(wv * 0.3), windUMid: wind(wu * 0.6), windVMid: wind(wv * 0.6), windUHigh: wind(wu), windVHigh: wind(wv),
      },
    });
    const jit = (p) => (p.distance === 0 ? 1 : Math.max(0, Math.min(1.6, 0.4 + 1.2 * rng(3000 + i * 131 + Math.round(p.distance) * 7 + Math.round(p.azimuthOffset))())));
    const pathData = hasPath ? ringPts.map(p => mk(p, jit)) : undefined;
    const obsPoint = mk(ringPts[0], () => 1);
    let iw;
    if (pathData) iw = L.getInterpolatedWeather(pathData, date);
    // 단일 관측(경로 없음) 장면: 시각에 맞는 단일 점 값
    const flat = (o, h) => Object.fromEntries(Object.entries(o.hourly).map(([k, v]) => [k, Array.isArray(v) ? v[h] : v]));
    const obsDirect = pathData ? undefined : { distance: 0, azimuthOffset: 0, ...flat(obsPoint, 12) };
    const mkMetar = (icao, dk) => ({ icao, lat: lat + 0.1 * dk, lon: lon + 0.1 * dk, distanceKm: 12 * dk, timeMs: date.getTime() - 20 * 60000, raw: icao, layers: [{ cover: r() < 0.5 ? 'BKN' : 'OVC', baseFtAgl: Math.round(U(300, 3000)) }], clearBelowM: null, wx: precip > 0 ? 'RA' : null, tempC: t2, dewC: dew, visM: Math.round(U(1500, 9999)), visCapped: r() < 0.3 });
    const metarOn = r() < 0.25, metar = metarOn ? mkMetar('RKSS', 1) : undefined, metars = metarOn && r() < 0.6 ? [mkMetar('RKSS', 1), mkMetar('RKSI', 2), mkMetar('RKSO', 3)] : undefined;
    cases.push({
      name: `${String(i).padStart(3, '0')}-${kind}${hasPath ? '' : '-nopath'}`,
      args: {
        lat, lon, heightM, date, pathData, obs: obsDirect, interpolatedWeather: iw,
        az: r() < 0.5 ? U(0, 360) : undefined, el: r() < 0.5 ? U(0, 60) : undefined, fov: r() < 0.5 ? U(20, 90) : undefined,
        cloudSpeed: r() < 0.3 ? U(0, 1.5) : undefined, cloudLife: r() < 0.3 ? U(0.3, 5) : undefined, fill: r() < 0.9 ? undefined : false,
        metar, metars,
      },
    });
  }

  const norm = (v) => JSON.stringify(v, (k, x) => (typeof x === 'number' && !Number.isFinite(x) ? `#${x}` : x === undefined ? '#undef' : x instanceof Date ? `#date${x.getTime()}` : x));
  const result = {};
  const cov = {};
  const tally = (b) => { const bump = (k) => { cov[k] = (cov[k] || 0) + 1; }; for (const L2 of b.input.layers || []) if (L2.genus) bump('층:' + L2.genus); if (/채우기/.test(b.summary)) bump('채우기'); if (/습한 막/.test(b.summary)) bump('습한막'); if (/METAR|공항/.test(b.summary)) bump('공항'); if (b.input.macro) bump('거시고리'); if (!b.obs) bump('관측없음'); };
  let errs = 0;
  for (const c of cases) {
    let s;
    try { const b = L.buildLiveScene(c.args); s = norm(b); tally(b); } catch (e) { s = 'ERR ' + String(e && e.message); errs++; }
    result[c.name] = crypto.createHash('md5').update(s).digest('hex') + (s.startsWith('ERR') ? ' ' + s.slice(0, 60) : '');
  }
  const errCases = Object.entries(result).filter(([, v]) => v.includes('ERR')).length;
  if (process.argv.includes('--record')) {
    fs.writeFileSync(GOLD, JSON.stringify(result, null, 0).replace(/,"/g, ',\n"') + '\n');
    console.log(`기록 ${Object.keys(result).length}건 (예외 ${errCases}건) → ${path.relative(ROOT, GOLD)}`);
    console.log('분기 덮음:', JSON.stringify(cov));
    return;
  }
  const gold = JSON.parse(fs.readFileSync(GOLD, 'utf8'));
  const diff = Object.keys(result).filter(k => result[k] !== gold[k]);
  if (diff.length) { const noM = diff.filter(k => !cases.find(c => c.name === k)?.args.metar); console.log(`  다른 사례 중 METAR 없는 것 ${noM.length}건${noM.length ? ': ' + noM.slice(0, 8).join(', ') : ''}`); }
  console.log(diff.length ? `실패 — ${diff.length}/${Object.keys(result).length} 사례가 다름: ${diff.slice(0, 8).join(', ')}` : `모두 통과 — ${Object.keys(result).length}건 출력 동일 (예외 ${errCases}건)`);
  process.exit(diff.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
