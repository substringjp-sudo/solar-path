/**
 * 위성 적외 구름 동화(`src/utils/weather/satelliteCloud.ts`) 합격 판정 — esbuild 로 순수 모듈만 묶음(네이티브 굽기 모듈은 빈 껍데기).
 *   node tools/shader-preview/verify-sat-cloud.js
 *  [1] 회색값 → 밝기온도 표: 끝점·단조 감소, 직선 구간(29.6 − 0.3633 g).
 *  [2] 타일 좌표: 서울 둘레 768 km 상자가 z5 타일 2~4 장, 관측점 화소가 그 안.
 *  [3] 인공 격자: 상층(−50 °C) 반쪽 · 저층(+5 °C) 띠 · 맑음(+15 °C) — 꼭대기 높이 판정과 층별 비율.
 *  [4] 관측점 항: 예보 맑음 + 위성 상층 구름 → 동화 후 상층 운량이 올라감; 위성 맑음 → 예보 흐림이 내려감; 2 시간 지난 영상은 거의 안 바뀜.
 *  [5] 고리 동화: 위성이 동쪽만 흐림 → 동쪽 고리 점만 올라가고 서쪽은 내려감; 상층 아래 저층은 예보 유지(가림).
 *  [6] 습한 밤 저층 "맑음"은 무게가 줄어 예보 저층을 덜 지움.
 */
const path = require('path'); const os = require('os'); const fs = require('fs');
const ROOT = path.resolve(__dirname, '..', '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS: ' + m); } else { fail++; console.log('  FAIL: ' + m); } };
(async () => {
  let esbuild = null;
  for (const b of [ROOT, process.env.PW_DIR, '/tmp/pw', '/tmp/gs'].filter(Boolean)) { try { esbuild = require(require.resolve('esbuild', { paths: [b] })); break; } catch { /* next */ } }
  if (!esbuild) { console.error('오류 — esbuild 를 찾지 못했습니다(/tmp/pw 또는 PW_DIR 확인).'); process.exit(1); }
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'satc-')), 'satc.mjs');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/utils/weather/satelliteCloud.ts')], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error',
    plugins: [{ name: 'stub-native', setup(b) { b.onResolve({ filter: /modules\/native-bake$/ }, () => ({ path: 'nb', namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const nativeAssimilateMacroRingSync = () => null;', loader: 'js' })); } }],
  });
  const S = await import('file://' + out);
  console.log('[1] 회색값 → 밝기온도');
  ok(Math.abs(S.himawariTbbC(0) - 29.6) < 1e-6 && Math.abs(S.himawariTbbC(255) + 72) < 1e-6, '끝점 29.6 / −72 °C');
  let mono = true; for (let g = 1; g < 256; g++) if (!(S.himawariTbbC(g) < S.himawariTbbC(g - 1))) mono = false;
  ok(mono, '단조 감소');
  ok(Math.abs(S.himawariTbbC(100) - (29.6 - 0.3633 * 100)) < 0.1, `g100 → ${S.himawariTbbC(100).toFixed(2)} °C (직선 −6.7)`);
  console.log('[2] 타일');
  const tiles = S.satTilesFor(37.5, 127.0);
  ok(tiles.length >= 1 && tiles.length <= 4, `서울 768 km 상자 → z5 타일 ${tiles.length} 장 ${JSON.stringify(tiles)}`);
  const [px, py] = S.lonLatToGlobalPx(127.0, 37.5);
  ok(tiles.some(([x, y]) => Math.floor(px / 256) === x && Math.floor(py / 256) === y), `관측점 화소 (${px.toFixed(0)}, ${py.toFixed(0)}) 가 타일 안`);
  ok(S.satCoversLocation(37.5, 127) && S.satCoversLocation(35, 139) && !S.satCoversLocation(48, 2) && !S.satCoversLocation(40, -74), 'Himawari 범위: 서울·도쿄 ○ / 파리·뉴욕 ×');
  console.log('[3] 인공 격자 판정');
  const n = 128, cell = 6;
  // 동쪽 절반(x>0)은 상층 −50 °C, 서쪽 x<−120 km 띠는 저층 +5 °C, 나머지 맑음 +15 °C
  const mk = (f) => { const tbb = new Float32Array(n * n); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const x = (i - n / 2 + 0.5) * cell, y = (j - n / 2 + 0.5) * cell; tbb[j * n + i] = f(x, y); } return { lat: 37.5, lon: 127, timeMs: Date.UTC(2026, 11, 17, 3, 0), n, cellKm: cell, tbb }; };
  const g = mk((x) => (x > 0 ? -50 : x < -120 ? 5 : 15));
  const H = [110, 320, 540, 760, 990, 1460, 1950, 2470, 3010, 4200, 5570, 7180, 9160, 10360, 11780];
  const T = H.map(h => 16 - 6.5 * h / 1000);
  const obs = (o = {}) => ({ low: 10, mid: 10, high: 0, t2mC: 16, humidity: 60, profileHeightM: H, profileTempC: T, windULow: 0, windVLow: 0, windUMid: 0, windVMid: 0, windUHigh: 0, windVHigh: 0, ...o });
  const ctx = S.satContext(g, obs(), 0);
  ok(ctx && Math.abs(ctx.tClearC - 15) < 1.5, `맑은 기준 ${ctx && ctx.tClearC.toFixed(1)} °C (≈15)`);
  const hHigh = S.cloudTopAglM(-50, ctx), hLow = S.cloudTopAglM(5, ctx);
  ok(hHigh > 6500 && hHigh < 11000, `−50 °C 꼭대기 ${Math.round(hHigh)} m (상층)`);
  ok(hLow > 800 && hLow < 2000, `+5 °C 꼭대기 ${Math.round(hLow)} m (저층)`);
  const fe = S.satFootprint(g, ctx, 200, 0, 20), fw = S.satFootprint(g, ctx, -200, 0, 20), fc = S.satFootprint(g, ctx, -60, 0, 20);
  ok(fe.high > 0.95 && fe.low < 0.05, `동 200 km: 상층 ${fe.high.toFixed(2)}`);
  ok(fw.low > 0.95 && fw.high < 0.05, `서 200 km: 저층 ${fw.low.toFixed(2)}`);
  ok(fc.low + fc.mid + fc.high < 0.05, `서 60 km: 맑음 (${(fc.low + fc.mid + fc.high).toFixed(2)})`);
  console.log('[4] 관측점 항 + 변분 동화');
  const DA = S;   // dataAssimilation 은 satelliteCloud 묶음 안에 같이 있음 — 직접 내보내지 않으므로 solve 결과는 고리로 봅니다
  const gHigh = mk(() => -50), gClear = mk(() => 15);
  const tHigh = S.satObserverTerms(gHigh, obs({ high: 0 }), 0, gHigh.timeMs, false);
  ok(tHigh && tHigh.high.length === 1 && tHigh.mid.length === 0 && tHigh.low.length === 0, '전부 상층 → 상층 항만(중·저층은 가려 보이지 않음)');
  const tClear = S.satObserverTerms(gClear, obs({ low: 90, mid: 60 }), 0, gClear.timeMs, false);
  ok(tClear && tClear.low.length === 1 && tClear.mid.length === 1 && tClear.high.length === 1, '전부 맑음 → 세 층 모두 항');
  const old = S.satObserverTerms(gClear, obs({ low: 90 }), 0, gClear.timeMs + 4 * 3600_000, false);
  ok(old === null, '4 시간 지난 영상 → 항 없음');
  const w2 = S.satTimeWeight(gClear.timeMs + 2 * 3600_000, gClear.timeMs);
  ok(w2 > 0.15 && w2 < 0.25, `2 시간 무게 ${w2.toFixed(3)} (e^−1.6)`);
  console.log('[5] 고리 동화');
  const ring = (cover) => { const r = { low: [], mid: [], high: [] }; for (const d of [30, 120, 250]) for (const az of [0, 90, 180, 270]) for (const b of ['low', 'mid', 'high']) r[b].push({ distance: d, azimuthOffset: az, cover: cover[b] }); return r; };
  const res = S.assimilateSatRing(ring({ low: 0.3, mid: 0.3, high: 0.3 }), g, obs(), 0, g.timeMs, false);
  const at = (b, d, az) => res.ring[b].find(p => p.distance === d && p.azimuthOffset === az).cover;
  ok(at('high', 250, 90) > 0.8, `동 250 km 상층 0.30 → ${at('high', 250, 90).toFixed(2)}`);
  ok(at('high', 250, 270) < 0.1, `서 250 km 상층 0.30 → ${at('high', 250, 270).toFixed(2)}`);
  ok(at('low', 250, 270) > 0.8, `서 250 km 저층 0.30 → ${at('low', 250, 270).toFixed(2)}`);
  ok(Math.abs(at('low', 250, 90) - 0.3) < 0.03, `동 250 km 저층(상층에 가림) 0.30 → ${at('low', 250, 90).toFixed(2)} (유지)`);
  ok(at('low', 30, 270) < 0.15 && at('mid', 30, 270) < 0.15, `서 30 km 맑음: 저 ${at('low', 30, 270).toFixed(2)} · 중 ${at('mid', 30, 270).toFixed(2)}`);
  ok(res.used > 0, `사용 점 ${res.used}`);
  console.log('[6] 습한 밤 저층');
  const rDay = S.assimilateSatRing(ring({ low: 0.9, mid: 0, high: 0 }), gClear, obs({ humidity: 95 }), 0, gClear.timeMs, false);
  const rNight = S.assimilateSatRing(ring({ low: 0.9, mid: 0, high: 0 }), gClear, obs({ humidity: 95 }), 0, gClear.timeMs, true);
  const lowAt = (r) => r.ring.low.find(p => p.distance === 120 && p.azimuthOffset === 0).cover;
  ok(lowAt(rNight) > lowAt(rDay) + 0.1, `저층 0.9 · 위성 맑음: 낮 ${lowAt(rDay).toFixed(2)} / 습한 밤 ${lowAt(rNight).toFixed(2)}`);
  void DA;
  // [7] 실제 타일(있으면): 하네스와 같은 기상청 영상으로 격자를 만들어 범위를 봅니다 — 네트워크가 없으면 건너뜀
  const fixture = process.env.SAT_FIXTURE_DIR;
  if (fixture && fs.existsSync(fixture)) {
    console.log('[7] 실제 타일');
    const { PNG } = require(require.resolve('pngjs', { paths: [ROOT, process.env.PW_DIR, '/tmp/pw'].filter(Boolean) }));
    const tiles2 = S.satTilesFor(37.5, 127.0);
    const gray = new Map();
    for (const [tx, ty] of tiles2) { const f = path.join(fixture, `${tx}_${ty}.png`); if (!fs.existsSync(f)) continue; const p = PNG.sync.read(fs.readFileSync(f)); const a = new Uint8Array(65536); for (let i = 0; i < 65536; i++) a[i] = p.data[i * 4]; gray.set(`${tx},${ty}`, a); }
    const real = S.buildSatCloudGrid(37.5, 127.0, Date.now(), (x, y) => gray.get(`${x},${y}`) ?? null);
    let m = 0, lo = 99, hi = -99; for (const t of real.tbb) if (Number.isFinite(t)) { m++; lo = Math.min(lo, t); hi = Math.max(hi, t); }
    ok(m === n * n, `격자 채움 ${m}/${n * n}, TBB ${lo.toFixed(1)} ~ ${hi.toFixed(1)} °C, 서명 ${S.satCloudSignature(real)}`);
  }
  console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — ${pass} pass / ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
