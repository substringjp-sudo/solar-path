/**
 * 지형 산악파 연직속도(`src/utils/weather/terrainWave.ts`, Smith 1980 선형 이론) 합격 판정.
 *   node tools/shader-preview/verify-terrain-wave.js
 *  [1] FFT: 정방향 → 역방향이 원래 값.
 *  [2] z = 0 의 w 가 지금 지면 항 U · ∇h(중앙 차분)와 같음 — 새 항이 옛 항을 포함.
 *  [3] 넓은 Agnesi 능선(정역학): 해석해(Queney) w(x, z) 와 상관 0.95 이상 · 진폭 맞음, 변위 η 마루가 높이에 따라 풍상으로 기욺, w = U∂η/∂x.
 *  [4] 좁은 언덕(a ≪ U/N): 파가 위로 못 가고 줄어듦 — 2 km 위 진폭이 지면의 10 % 아래.
 *  [5] 바람과 나란한 능선은 w ≈ 0, N 추정(표준 감률 ≈ 0.011, 역전층은 큼), 128² · 높이 4 개 계산 시간.
 *  [6] 장면 연결(terrainWaveField): DEM 블록 → 관측점 중심 높이장 방향(북 · 동), 테이퍼, 바람 → η 텍스처, 무풍 막힘 → 0, 같은 바람은 다시 안 계산.
 */
const path = require('path'); const os = require('os'); const fs = require('fs');
const ROOT = path.resolve(__dirname, '..', '..');
let pass = 0, fail = 0;
const halfToFloat = (h) => { const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff; return e === 0 ? s * 2 ** -14 * (f / 1024) : e === 31 ? (f ? NaN : s * Infinity) : s * 2 ** (e - 15) * (1 + f / 1024); };
const ok = (c, m) => { if (c) { pass++; console.log('  PASS: ' + m); } else { fail++; console.log('  FAIL: ' + m); } };
(async () => {
  let esbuild = null;
  for (const b of [ROOT, process.env.PW_DIR, '/tmp/pw', '/tmp/gs'].filter(Boolean)) { try { esbuild = require(require.resolve('esbuild', { paths: [b] })); break; } catch { /* next */ } }
  if (!esbuild) { console.error('오류 — esbuild 를 찾지 못했습니다(/tmp/pw 또는 PW_DIR 확인).'); process.exit(1); }
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'twave-')), 'tw.mjs');
  await esbuild.build({ entryPoints: [path.join(ROOT, 'src/utils/weather/terrainWave.ts')], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
  const S = await import('file://' + out);

  console.log('[1] FFT 왕복');
  { const n = 64, re = new Float64Array(n * n), im = new Float64Array(n * n), o = new Float64Array(n * n);
    for (let i = 0; i < n * n; i++) { re[i] = Math.sin(i * 0.37) + (i % 7); o[i] = re[i]; }
    S.fft2d(re, im, n, false); S.fft2d(re, im, n, true);
    let e = 0; for (let i = 0; i < n * n; i++) e = Math.max(e, Math.abs(re[i] - o[i]), Math.abs(im[i]));
    ok(e < 1e-9, `최대 오차 ${e.toExponential(1)}`); }

  const n = 128, cell = 1000;
  const grid = (f) => { const h = new Float64Array(n * n); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = f((i - n / 2) * cell, (j - n / 2) * cell); return h; };
  const corr = (a, b) => { let sa = 0, sb = 0, sab = 0, saa = 0, sbb = 0; const m = a.length; for (let i = 0; i < m; i++) { sa += a[i]; sb += b[i]; } const ma = sa / m, mb = sb / m; for (let i = 0; i < m; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; } return sab / Math.sqrt(saa * sbb + 1e-30); };

  console.log('[2] z = 0 은 U · ∇h');
  { const U = 12, V = -5, N = 0.011;
    const h = grid((x, y) => 900 * Math.exp(-(x * x + y * y) / (2 * 8000 * 8000)) + 300 * Math.exp(-((x - 15000) ** 2 + (y + 9000) ** 2) / (2 * 4000 * 4000)));
    const [w0] = S.waveWAtHeights(S.terrainSpectrum(h, n, cell), U, V, N, [0]);
    const fd = new Float64Array(n * n), sp = new Float64Array(n * n); let k = 0;
    for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) { const id = j * n + i; fd[k] = U * (h[id + 1] - h[id - 1]) / (2 * cell) + V * (h[id + n] - h[id - n]) / (2 * cell); sp[k] = w0[id]; k++; }
    const c = corr(fd.subarray(0, k), sp.subarray(0, k));
    let mx = 0, mf = 0; for (let i = 0; i < k; i++) { mx = Math.max(mx, Math.abs(sp[i])); mf = Math.max(mf, Math.abs(fd[i])); }
    ok(c > 0.995 && Math.abs(mx / mf - 1) < 0.05, `상관 ${c.toFixed(4)}, 최대 w ${mx.toFixed(3)} vs 차분 ${mf.toFixed(3)} m/s`); }

  console.log('[3] Agnesi 능선 해석해(정역학, Queney)');
  { const U = 10, N = 0.01, a = 10000, h0 = 400, ll = N / U;
    // 2 차원: y 로 균일한 능선(x 에 대해 Agnesi) — 주기 영역 256 km, a = 10 km ≫ U/N = 1 km
    const h = grid((x) => (h0 * a * a) / (x * x + a * a));
    const spec = S.terrainSpectrum(h, n, cell);
    const zq = Math.PI / (2 * ll);   // λz/4 ≈ 1.57 km
    const [w0, wq, wh] = S.waveWAtHeights(spec, U, 0, N, [0, zq, 2 * zq]);
    // 해석해: η = h0 a (a cos(lz) − x sin(lz)) / (x² + a²), w = U ∂η/∂x
    const wAn = (x, z) => { const c = Math.cos(ll * z), s = Math.sin(ll * z), d = x * x + a * a; return U * h0 * a * ((-s) * d - (a * c - x * s) * 2 * x) / (d * d); };
    const row = (w) => { const r = new Float64Array(n); for (let i = 0; i < n; i++) r[i] = w[(n / 2) * n + i]; return r; };
    const xs = Array.from({ length: n }, (_, i) => (i - n / 2) * cell);
    for (const [w, z, nm] of [[w0, 0, '지면'], [wq, zq, 'λz/4'], [wh, 2 * zq, 'λz/2']]) {
      const an = Float64Array.from(xs.map(x => wAn(x, z))), r = row(w);
      const c = corr(r, an); const am = Math.max(...an.map(Math.abs)), rm = Math.max(...r.map(Math.abs));
      ok(c > 0.95 && Math.abs(rm / am - 1) < 0.15, `${nm} (z = ${(z / 1000).toFixed(2)} km): 상관 ${c.toFixed(3)}, 진폭 ${rm.toFixed(3)} / 해석 ${am.toFixed(3)} m/s`);
    }
    // 위상선 풍상 기욺: 변위 η(구름 자리)의 마루가 높이에 따라 풍상으로 — 지면은 꼭대기(x=0), λz/4 에서 x ≈ −a(해석해 마루)
    const [e0, eq] = S.waveEtaAtHeights(spec, U, 0, N, [0, zq]);
    const argmax = (r) => { let b = 0; for (let i = 1; i < n; i++) if (r[i] > r[b]) b = i; return xs[b]; };
    const etaAn = Float64Array.from(xs.map(x => h0 * a * (-x) / (x * x + a * a)));
    const xe0 = argmax(row(e0)), xeq = argmax(row(eq));
    ok(Math.abs(xe0) <= cell && Math.abs(xeq + a) <= 2 * cell && corr(row(eq), etaAn) > 0.95, `η 마루: 지면 x = ${(xe0 / 1000).toFixed(0)} km → λz/4 x = ${(xeq / 1000).toFixed(0)} km(풍상 기욺, 해석 −10), 상관 ${corr(row(eq), etaAn).toFixed(3)}`);
    // 정상 파: w = U ∂η/∂x
    const dEta = new Float64Array(n); for (let i = 1; i < n - 1; i++) dEta[i] = U * (eq[(n / 2) * n + i + 1] - eq[(n / 2) * n + i - 1]) / (2 * cell);
    ok(corr(dEta.subarray(1, n - 1), row(wq).subarray(1, n - 1)) > 0.99, 'w = U · ∂η/∂x (셰이더가 η 로 w 를 구함)');
  }

  console.log('[4] 좁은 언덕은 줄어듦(비정역학)');
  { const U = 15, N = 0.01, a = 400;   // U/N = 1.5 km ≫ a
    const cellS = 200, nS = 128;
    const h = new Float64Array(nS * nS); for (let j = 0; j < nS; j++) for (let i = 0; i < nS; i++) { const x = (i - nS / 2) * cellS, y = (j - nS / 2) * cellS; h[j * nS + i] = 150 * Math.exp(-(x * x + y * y) / (2 * a * a)); }
    const [w0, w2] = S.waveWAtHeights(S.terrainSpectrum(h, nS, cellS), U, 0, N, [0, 2000]);
    const m0 = Math.max(...w0.map(Math.abs)), m2 = Math.max(...w2.map(Math.abs));
    ok(m2 < 0.1 * m0, `2 km 위 ${m2.toFixed(3)} / 지면 ${m0.toFixed(3)} m/s = ${(100 * m2 / m0).toFixed(1)} %`); }

  console.log('[5] 나란한 능선 · N · 시간');
  { const h = grid((x) => 500 * Math.exp(-(x * x) / (2 * 6000 * 6000)));   // 남북 능선
    const [w] = S.waveWAtHeights(S.terrainSpectrum(h, n, cell), 0, 12, 0.01, [1500]);   // 남풍(능선과 나란)
    ok(Math.max(...w.map(Math.abs)) < 1e-6, `남북 능선 + 남풍 → 최대 |w| ${Math.max(...w.map(Math.abs)).toExponential(1)}`); }
  { const hs = [0, 1000, 2000, 3000], std = hs.map(z => 15 - 6.5 * z / 1000), inv = hs.map(z => 5 + 2 * z / 1000);
    const nStd = S.buoyancyFrequency(hs, std, 0), nInv = S.buoyancyFrequency(hs, inv, 0), nDef = S.buoyancyFrequency(undefined, undefined, 0);
    ok(Math.abs(nStd - 0.0115) < 0.001 && nInv > 0.02 && Math.abs(nDef - nStd) < 0.001, `N 표준 ${nStd.toFixed(4)} · 역전 ${nInv.toFixed(4)} · 없음 ${nDef.toFixed(4)} /s`); }
  { const h = grid((x, y) => 800 * Math.exp(-(x * x + y * y) / (2 * 9000 * 9000)));
    const t0 = process.hrtime.bigint();
    const spec = S.terrainSpectrum(h, n, cell); S.waveWAtHeights(spec, 10, 3, 0.011, [500, 1500, 3500, 7000]);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    ok(ms < 400, `128² 정방향 + 높이 4 개 ${ms.toFixed(1)} ms (노드, 지형 · 바람이 바뀔 때만)`); }

  console.log('[6] 장면 연결(terrainWaveField)');
  { const out2 = out.replace(/tw\.mjs$/, 'twf.mjs');
    await esbuild.build({ entryPoints: [path.join(ROOT, 'src/engine/volumetric/terrainWaveField.ts')], bundle: true, format: 'esm', platform: 'node', outfile: out2, logLevel: 'error' });
    const F = await import('file://' + out2);
    const block = 3, tileM = 40000, size = 192, rgba = new Uint8Array(size * size * 4);
    const hill = (xKm, yKm) => 1800 * Math.exp(-(((xKm - 10) ** 2 + (yKm - 20) ** 2) / (2 * 6 * 6)));   // 관측점 동 10 · 북 20 km
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {   // 행 0 = 북쪽
      const xKm = ((c + 0.5) / size * block - 1.5) * 40, yKm = -((r + 0.5) / size * block - 1.5) * 40;
      const v = hill(xKm, yKm) + 32768, k = (r * size + c) * 4;
      rgba[k] = Math.floor(v / 256); rgba[k + 1] = Math.floor(v % 256); rgba[k + 2] = Math.floor((v % 1) * 256); rgba[k + 3] = 255;
    }
    const patch = { rawRgba: rgba, texture: {}, observerU: 1.5, observerV: 1.5, tileSpanM: tileM, blockTiles: block };
    const { h, spanKm } = F.demHeightsForWave(rgba, size, patch, 128);
    let am = 0; for (let i = 1; i < h.length; i++) if (h[i] > h[am]) am = i;
    const pi = am % 128, pj = Math.floor(am / 128), ei = (10 / spanKm + 0.5) * 128, ej = (20 / spanKm + 0.5) * 128;
    ok(spanKm === 80 && Math.abs(pi - ei) <= 1.5 && Math.abs(pj - ej) <= 1.5 && Math.abs(h[am] - 1800) < 60, `영역 ${spanKm} km · 산 꼭대기 칸 (${pi}, ${pj}) 기대 (${ei.toFixed(0)}, ${ej.toFixed(0)}) · 높이 ${h[am].toFixed(0)} m`);
    const ht = Float64Array.from(h), { mean, peak } = F.taperHeights(ht, 128);
    let edge = 0; for (let i = 0; i < 128; i++) edge = Math.max(edge, Math.abs(ht[i]), Math.abs(ht[127 * 128 + i]), Math.abs(ht[i * 128]), Math.abs(ht[i * 128 + 127]));
    ok(edge < 1e-9 && Math.abs(peak - (1800 - mean)) < 60, `테이퍼: 가장자리 ${edge.toExponential(1)} · 평균 ${mean.toFixed(0)} m · 꼭대기(평균 위) ${peak.toFixed(0)} m`);
    const fld = F.createTerrainWaveField(); fld.setEnabled(true); fld.setDem(patch, {});
    const half = () => { const d = fld.uniforms.uWaveTex.value.image.data; let mx = 0; for (let i = 1; i < d.length; i += 4) mx = Math.max(mx, Math.abs(halfToFloat(d[i]))); return mx; };
    fld.tick([54, 0], [0, 0], { levels: [] });   // 서풍 15 m/s
    const on1 = fld.uniforms.uWaveOn.value, eta15 = half(), ver = fld.uniforms.uWaveTex.value.version;
    fld.tick([53.8, 0.1], [0, 0], { levels: [] });
    const same = fld.uniforms.uWaveTex.value.version === ver;
    fld.tick([0, 0], [0, 0], { levels: [] });
    const calm = half();
    ok(on1 === 1 && eta15 > 300 && eta15 < 2000 && same && calm < 1, `서풍 15 m/s: 1.5 km 높이 최대 |η| ${eta15.toFixed(0)} m · 같은 바람 다시 안 계산 ${same} · 무풍(막힘) ${calm.toFixed(1)} m`);
    fld.setEnabled(false); ok(fld.uniforms.uWaveOn.value === 0, '끄면 uWaveOn = 0(셰이더 옛 항 그대로)');
    fld.dispose(); }

  console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — ${pass} pass / ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
