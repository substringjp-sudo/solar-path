/**
 * 고도 단계의 자세: 눈높이 300 m 까지 자유 · 300→400 m 에서 수직 아래로, 위성으로 오르내릴 때 높이 · 시야각 · 시선이 끊기지 않는가.
 * 실행: node tools/audit/verify-altitude-stage.js
 */
const path = require('path'); const os = require('os'); const fs = require('fs');
const ROOT = path.resolve(__dirname, '../..');
const { execFileSync } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'altstage-'));
const FILES = ['navigation/zoomContinuum', 'scene/sandboxDials'];
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc', { paths: [ROOT] }), '--outDir', dir, '--rootDir', path.join(ROOT, 'src/utils'),
  '--module', 'commonjs', '--target', 'es2020', '--moduleResolution', 'node', '--ignoreDeprecations', '5.0', '--skipLibCheck', '--strict',
  ...FILES.map(f => path.join(ROOT, 'src/utils', `${f}.ts`))], { stdio: 'inherit' });
const M = Object.assign({}, ...FILES.map(f => require(path.join(dir, `${f}.js`))));
let fail = 0, n = 0;
const ok = (c, m, v) => { n++; if (!c) fail++; console.log(`  ${c ? 'PASS' : 'FAIL'}: ${m}${v === undefined ? '' : ` (${v})`}`); };
const LAT = 37.5, ASPECT = 390 / 844, BASE = (60 - 30) / 90, EL = 12, AZ = 200;
const pose = (p, eye, fov = 60) => M.cameraPoseForProgress(p, EL, AZ, LAT, ASPECT, fov, eye);

// 1) 지상 눈높이
for (const h of [1.6, 100, 300]) ok(pose(BASE, h).elevDeg === EL && !M.isPitchLocked(BASE, h), `${h} m: 시선 자유`);
ok(Math.abs(pose(BASE, 350).elevDeg - (EL - 90) / 2) < 1e-9 && M.isPitchLocked(BASE, 350), '350 m: 절반만큼 숙임(부드러운 곡선의 가운데)', pose(BASE, 350).elevDeg.toFixed(1));
ok(pose(BASE, 400).elevDeg === -90, '400 m: 수직 아래');
ok(M.EYE_RANGE.max === 400 && M.EYE_TICKS[M.EYE_TICKS.length - 1] === 400, '높이 조절 상한 400 m');
// 2) 오르내림: 출발 자세 = 지상 자세, 걸음마다 끊김 없음, 고도는 늘 올라감
for (const [eye, fov] of [[1.6, 60], [300, 60], [400, 60], [400, 6], [1.6, 120]]) {
  const g = pose(BASE, eye, fov), s = pose(M.P_ASCENT_START, eye, fov);
  ok(Math.abs(Math.log(s.altitudeM / g.altitudeM)) < 0.01 && Math.abs(s.fovDeg - g.fovDeg) < 0.05 && Math.abs(s.elevDeg - g.elevDeg) < 0.05,
    `눈 ${eye} m · 시야각 ${fov}°: 지상 자세에서 그대로 출발`, `${s.altitudeM.toFixed(2)} m · ${s.fovDeg.toFixed(1)}° · ${s.elevDeg.toFixed(1)}°`);
  let up = true, dA = 0, dF = 0, dE = 0, q = s;
  for (let p = M.P_ASCENT_START + 5e-4; p <= M.P_HANDOFF; p += 5e-4) {
    const r = pose(p, eye, fov); if (r.altitudeM < q.altitudeM) up = false;
    dA = Math.max(dA, Math.log(r.altitudeM / q.altitudeM)); dF = Math.max(dF, Math.abs(r.fovDeg - q.fovDeg)); dE = Math.max(dE, Math.abs(r.elevDeg - q.elevDeg)); q = r;
  }
  ok(up && dA < 0.03 && dF < 0.5 && dE < 0.6, '  고도 단조, 0.0005 걸음마다 튐 없음', `로그 고도 ${dA.toFixed(3)} · 시야각 ${dF.toFixed(2)}° · 시선 ${dE.toFixed(2)}°`);
  for (const p of [M.P_TILT_END, M.P_FADE_START, M.P_HANDOFF]) {
    const r = pose(p, eye, fov);
    if (Math.abs(r.altitudeM / M.altitudeForProgress(p, LAT, ASPECT) - 1) > 1e-9 || Math.abs(r.fovDeg - M.NADIR_FOV_DEG) > 1e-9 || Math.abs(r.elevDeg + 90) > 1e-9) ok(false, `  지도와 겹치는 구간(${p})은 눈높이와 무관해야 함`);
  }
}
ok(M.P_SATELLITE_MAX < M.P_GLOBE_FADE_START, '위성 단계 손짓은 지구본 앞에서 멈춤');
console.log(`${n - fail} 통과 / ${fail} 실패`);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
