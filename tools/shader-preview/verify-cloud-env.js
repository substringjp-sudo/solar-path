/**
 * 구름 환경 질감(실험, `src/engine/volumetric/cloudEnvTexture.ts`) 합격 판정.
 *   node tools/shader-preview/verify-cloud-env.js
 *  [1] Twomey: AOD 기준 0.25 → 배율 1, 1.0 → 4^(1/6), 0.05 → 0.2^(1/6), AOD 없음 · 얼음 운종 → 1.
 *  [2] 결빙: 가운데 −21 °C 고층운 → iceFraction(−25), 따뜻한 적운 → 0, 권운 → 1.
 *  [3] 건조 침식: 층 가운데 RH 40 % → 1.48, 80 % → 1, 95 % → 0.82, RH 없음 → 1. 같은 입력은 캐시.
 */
const path = require('path'); const os = require('os'); const fs = require('fs');
const ROOT = path.resolve(__dirname, '..', '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS: ' + m); } else { fail++; console.log('  FAIL: ' + m); } };
const near = (a, b, e = 1e-3) => Math.abs(a - b) < e;
(async () => {
  let esbuild = null;
  for (const b of [ROOT, process.env.PW_DIR, '/tmp/pw', '/tmp/gs'].filter(Boolean)) { try { esbuild = require(require.resolve('esbuild', { paths: [b] })); break; } catch { /* next */ } }
  if (!esbuild) { console.error('오류 — esbuild 를 찾지 못했습니다(/tmp/pw 또는 PW_DIR 확인).'); process.exit(1); }
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cenv-')), 'cenv.mjs');
  await esbuild.build({
    stdin: { contents: "export * from './src/engine/volumetric/cloudEnvTexture'; export { iceFraction } from './src/engine/volumetric/cloudPhysics';", resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error',
  });
  const S = await import('file://' + out);
  // 지상 15 °C, 6.5 K/km 단면(기압은 정역학 근사)
  const levels = [0, 1500, 3000, 5000, 6000, 9000].map(z => ({ zM: z, tC: 15 - 6.5 * z / 1000, pHPa: 1013 * Math.exp(-z / 8000) }));
  const th = (o = {}) => ({ groundM: 0, t2mC: 15, td2mC: 8, levels, ...o });

  console.log('[1] 에어로졸 → Twomey');
  const d = (aod, g = 'sc') => S.cloudEnvFactors(g, 1000, 500, th({ aod550: aod })).densMul;
  ok(near(d(0.25), 1) && near(d(1.0), Math.pow(4, 1 / 6)) && near(d(0.05), Math.pow(0.2, 1 / 6)), `AOD 0.25 → ${d(0.25).toFixed(3)} · 1.0 → ${d(1.0).toFixed(3)} · 0.05 → ${d(0.05).toFixed(3)}`);
  ok(near(S.cloudEnvFactors('sc', 1000, 500, th()).densMul, 1) && near(d(1.0, 'ci'), 1), 'AOD 없음 · 권운 → 1');

  console.log('[2] 결빙(층 가운데 기온)');
  { const as = S.cloudEnvFactors('as', 5000, 1000, th()).iceFrac, want = S.iceFraction(15 - 6.5 * 5.5), cu = S.cloudEnvFactors('cu', 800, 1000, th()).iceFrac, ci = S.cloudEnvFactors('ci', 9000, 500, th()).iceFrac;
    ok(near(as, want) && as > 0.5 && cu === 0 && ci === 1, `고층운 가운데 ${(15 - 35.75).toFixed(0)} °C → ${as.toFixed(2)} (iceFraction ${want.toFixed(2)}) · 적운 ${cu} · 권운 ${ci}`); }

  console.log('[3] 건조 공기 → 가장자리 침식');
  const e = (rh) => S.cloudEnvFactors('cu', 800, 1000, th({ rhLevels: [{ zM: 200, rhPct: 90 }, { zM: 1300, rhPct: rh }, { zM: 3000, rhPct: 30 }] })).erodeMul;
  ok(near(e(40), 1.48) && near(e(80), 1) && near(e(95), 0.82) && near(S.cloudEnvFactors('cu', 800, 1000, th()).erodeMul, 1), `RH 40 → ${e(40).toFixed(2)} · 80 → ${e(80).toFixed(2)} · 95 → ${e(95).toFixed(2)} · 없음 → 1`);
  { const lanes = S.createCloudEnvLanes(), t = th({ aod550: 0.6 }), a = lanes(0, 'sc', 1000, 500, t), b = lanes(0, 'sc', 1000.2, 500, t), c = lanes(0, 'sc', 1000, 500, th({ aod550: 0.6 }));
    ok(a === b && a !== c, '레인 캐시: 같은 열역학 객체 · 높이면 같은 결과 객체, 새 객체면 다시 셈'); }

  console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — ${pass} pass / ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
