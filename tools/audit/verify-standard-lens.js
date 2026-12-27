/**
 * 표준 렌즈 하위 설정의 식: 초점거리 ↔ 배줌, 조리개에 따른 자동 노출, 손 값의 밝기 차, 착란원, 화면 거리 격자.
 * 기준은 손계산(각 줄에 적음). 실행: node tools/audit/verify-standard-lens.js
 */
const path = require('path'); const os = require('os'); const fs = require('fs');
const ROOT = path.resolve(__dirname, '../..');
const { execFileSync } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stdlens-'));
const FILES = ['photo/lensInfo', 'photo/standardLens', 'photo/exposureAdvice', 'terrain/viewDepthGrid', 'buildings/buildingPick'];
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc', { paths: [ROOT] }), '--outDir', dir, '--rootDir', path.join(ROOT, 'src/utils'),
  '--module', 'commonjs', '--target', 'es2020', '--moduleResolution', 'node', '--ignoreDeprecations', '5.0', '--skipLibCheck', '--strict',
  ...FILES.map(f => path.join(ROOT, 'src/utils', `${f}.ts`))], { stdio: 'inherit' });
const M = Object.assign({}, ...FILES.map(f => require(path.join(dir, `${f}.js`))));
let fail = 0, n = 0;
const ok = (c, m, v) => { n++; if (!c) fail++; console.log(`  ${c ? 'PASS' : 'FAIL'}: ${m}${v === undefined ? '' : ` (${v})`}`); };
const near = (a, b, e) => Math.abs(a - b) <= e;

// 1) 초점거리: 세로 60° 는 18/tan30° = 31.18 mm, 왕복
ok(near(M.equivalentFocalMm(M.groundVFovDeg(1), 0.46), 31.18, 0.02), '세로 화면 1× = 31.2 mm');
for (const a of [0.46, 1.78]) for (const mm of [24, 50, 200]) {
  const back = M.equivalentFocalMm(M.groundVFovDeg(M.teleForFocalMm(mm, a)), a);
  ok(near(back, mm, mm * 0.001), `비율 ${a}: ${mm} mm 왕복`, back.toFixed(2));
}
// 2) 노출: 둘 다 자동이면 0. f/1.8 → f/3.6 은 정확히 2 단.
const ref = M.adviseExposure(5, { maxShutterS: 1 }), at = N => M.adviseExposure(5, { maxShutterS: 1, apertureN: N });
ok(M.manualExposureEv(ref, at(16), 16, null, null) === 0, '자동 노출: 조리개를 바꿔도 밝기 그대로');
ok(near(M.manualExposureEv(ref, at(3.6), 3.6, ref.iso, ref.shutterS), -2, 1e-6), '셔터 · ISO 고정, f/3.6 = −2 EV');
ok(near(M.manualExposureEv(ref, at(1.8), 1.8, ref.iso * 2, null), 1, 1e-6), 'f/1.8, ISO 두 배 = +1 EV');
ok(near(Math.log2(at(3.6).shutterS * at(3.6).iso / (ref.shutterS * ref.iso)), 2, 0.2), 'f/3.6 의 자동 셔터 × ISO 는 네 배(표준값 반올림 안)');
ok(M.effectiveApertureN('scheimpflug', 2.8, { apertureF: 8, focusM: null }) === 2.8, '틸트시프트는 그 렌즈의 조리개');
// 3) 착란원: 50 mm f/2, 초점 5 m, 무한대 = f²/(N(s−f)) = 2500/(2·4950) = 0.2525 mm → ÷36 ÷2 = 0.003507(정사각 화면)
const coc = (d, f, N, s, w = 100, h = 100) => M.standardLensCocGrid(new Float32Array([d]), f, N, s, w, h)[0];
ok(near(coc(Infinity, 50, 2, 5), 0.003507, 2e-5), '50 mm f/2 초점 5 m: 하늘 흐림 0.0035', coc(Infinity, 50, 2, 5).toFixed(5));
ok(Math.abs(coc(5, 50, 2, 5)) < 1e-6 && coc(2, 50, 2, 5) < 0, '초점 거리는 0, 앞은 음수');
ok(near(coc(Infinity, 50, 4, 5) * 2, coc(Infinity, 50, 2, 5), 1e-6), '두 단 조이면 흐림 반');
ok(Math.abs(coc(Infinity, 50, 1.4, null)) < 1e-6, '초점 ∞ 면 하늘은 선명');
ok(near(coc(Infinity, 50, 2, 5, 100, 200), 2 * coc(Infinity, 50, 2, 5), 1e-6), '세로 화면은 폭의 몫이라 두 배');
// 4) 거리: 평평한 땅 1.6 m 위, 10° 아래 = 1.6/sin10° = 9.21 m. 20 m 앞 높이 30 m 건물.
const ray = el => () => ({ azDeg: 0, elDeg: el });
const g = (o) => M.computeViewDepthGrid({ gridW: 1, gridH: 1, sample: () => 0, eyeM: 1.6, eyeAbovePlaneM: 1.6, ...o })[0];
ok(near(g({ ray: ray(-10) }), 9.214, 0.02), '땅 10° 아래 9.21 m', g({ ray: ray(-10) }).toFixed(2));
ok(near(g({ ray: ray(-10), sample: null }), 9.214, 0.02), '높이 자료가 없으면 평평한 땅');
ok(near(g({ ray: ray(-35) }), 2.79, 0.02), '발밑 35° 아래 2.79 m', g({ ray: ray(-35) }).toFixed(2));
ok(g({ ray: ray(10) }) === Infinity, '하늘은 무한대');
const b = M.createPickIndexBuilder(); const box = (x, z) => [{ x: x - 5, z: z - 5 }, { x: x + 5, z: z - 5 }, { x: x + 5, z: z + 5 }, { x: x - 5, z: z + 5 }];
b.add(0, 80, 30, -1, box(0, 80)); b.add(0, -25, 30, -1, box(0, -25));
ok(near(g({ ray: ray(10), buildings: b.finish() }), 20 / Math.cos(Math.PI / 18), 0.02), '20 m 앞 건물 벽(뒤쪽 건물은 걸러짐)');
fs.rmSync(dir, { recursive: true, force: true });
console.log(`${n - fail} 통과 / ${fail} 실패`);
process.exit(fail ? 1 : 0);
