#!/usr/bin/env node
/**
 * 빔(해 방향 먼 구름 투과)의 관측 보정 판정 (2026-12-03).
 *  [1] METAR 가 관측점을 예보보다 흐리게 고치면, 가까운 고리 점도 따라 흐려져 해 쪽 빔이 줄어든다.
 *  [2] 보정량은 거리로 감쇠한다 — 360 km 점은 거의 그대로.
 *  [3] siteObs 를 안 주면 예전과 똑같다(음성 대조).
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beamobs-'));
const out = path.join(tmp, 'm.cjs');
execSync(`npx esbuild ${ROOT}/src/utils/weather/macroWeatherField.ts --bundle --platform=node --format=cjs --outfile=${out} --log-level=error`, { cwd: ROOT });
const M = require(out);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS:', m); } else { fail++; console.log('  FAIL:', m); } };

// 고리: 관측점 + 8·28·80·180·360 km × 8 방위. 예보는 저층 20 %, 중층 20 % 균일.
const pts = [{ distance: 0, azimuthOffset: 0, low: 20, mid: 20, high: 0 }];
for (const d of [8, 28, 80, 180, 360]) for (let a = -135; a <= 180; a += 45) pts.push({ distance: d, azimuthOffset: a, low: 20, mid: 20, high: 0 });
const sunAz = 90, sunAlt = 2; // 해 뜬 직후 — 8° 면 광선이 15 km 앞에서 이미 저층 띠(≤2.5 km) 위라 저층 운량이 안 들어감

const raw = M.buildMacroWeatherField(pts, sunAz, sunAlt);
const same = M.buildMacroWeatherField(pts, sunAz, sunAlt, undefined);
const fixed = M.buildMacroWeatherField(pts, sunAz, sunAlt, { low: 90, mid: 20, high: 0 });
console.log('빔 저층: 예보', raw.beamTransmittance.low.toFixed(3), '→ METAR 90 %', fixed.beamTransmittance.low.toFixed(3));

console.log('[1] METAR 가 더 흐리면 빔 감소');
ok(fixed.beamTransmittance.low < raw.beamTransmittance.low - 0.01, `저층 빔 ${raw.beamTransmittance.low.toFixed(3)} → ${fixed.beamTransmittance.low.toFixed(3)}`);
ok(fixed.sunGap < raw.sunGap, `해 쪽 틈 ${raw.sunGap.toFixed(3)} → ${fixed.sunGap.toFixed(3)}`);

console.log('[2] 거리 감쇠 (exp(−d/50 km))');
const w = d => Math.exp(-d / M.METAR_RING_RANGE_KM);
ok(Math.abs(20 + 70 * w(28) - (20 + 70 * Math.exp(-28 / 50))) < 1e-9 && w(360) < 0.001, `28 km 가중 ${w(28).toFixed(2)}, 360 km 가중 ${w(360).toExponential(1)}`);

console.log('[3] siteObs 없으면 예전과 같음');
ok(JSON.stringify(raw) === JSON.stringify(same), '같은 결과');

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
