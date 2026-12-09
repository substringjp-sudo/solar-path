/**
 * 노출 측광(`exposureMeter.ts`) 순수 함수 판정 — 2026-11-27.
 * 기기: 해가 지평선 아래로 내려갈 때 화면 전체가 도리어 밝아짐(자동 노출 표가 해 고도만 보고 노출을 키움). 시뮬레이션은 화면 평균 휘도를 재서 보정하고, 샌드박스는 수동 고정.
 *  1. 목표 범위 안의 휘도는 보정 1(표 그대로), 아래면 올리고 위면 내림.
 *  2. 보정은 [GAIN_MIN, GAIN_MAX] 안(±2 EV).
 *  3. 어두울수록 보정이 단조 증가.
 *  4. 칸 값(sqrt 평균 휘도, 8 비트)을 평균 휘도로 되돌림 — 전부 같은 칸이면 그 값², 0 이면 0.
 *  5. 로그 시정수 따라가기: dt 0 이면 그대로, 오래 지나면 목표, 중간은 사이(단조).
 *  6. 소스: 샌드박스(manual)는 표 · 측광을 부르지 않고 고정값 × 2^EV, 시뮬레이션 기본은 측광, 읽기 실패해도 표 노출로 안전.
 */
const path = require('path'), fs = require('fs'), os = require('os');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..', '..');
let pass = 0, fail = 0;
const ok = (c, l) => { if (c) { pass++; console.log('  PASS: ' + l); } else { fail++; console.log('  FAIL: ' + l); } };
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'meter-v-'));
const entry = path.join(work, 'e.ts'), out = path.join(work, 'e.cjs');
fs.writeFileSync(entry, `import * as M from ${JSON.stringify(path.join(ROOT, 'src/engine/volumetric/exposureMeter.ts'))}; (globalThis as any).__M = M;`);
execFileSync('npx', ['esbuild', entry, '--bundle', '--platform=node', '--format=cjs', `--outfile=${out}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit' });
require(out);
const M = globalThis.__M;
console.log('[1] 범위');
ok(M.meterTargetGain(0.15) === 1 && M.meterTargetGain(M.METER_LUM_LO) === 1 && M.meterTargetGain(M.METER_LUM_HI) === 1, '범위 안(0.1~0.4)은 보정 1');
ok(M.meterTargetGain(0.05) > 1, '어두우면 올림');
// 2026-12-02 상한 1 → 0.4: 해 쪽 한낮(0.39~0.47)은 최대 −0.25 EV 정도만, 일출 직전 날아간 화면(전체 0.6 안팎)은 확실히 깎음(맑은 하늘 하네스 7:31 전체 평균 0.63).
ok(M.meterTargetGain(0.4) === 1 && M.meterTargetGain(0.39) === 1, '한낮 맑은 하늘 · 0.4 이하는 깎지 않음');
ok(M.meterTargetGain(0.47) > 0.87 && M.meterTargetGain(0.5) > 0.8, '해 쪽 한낮 장면(0.5 안팎)은 조금만 깎음(기기 2026-11-28 회귀: ×0.52 였음)');
ok(M.meterTargetGain(0.63) < 0.7 && M.meterTargetGain(0.9) < 0.55, '일출 직전 날아간 화면(0.6 이상)은 확실히 깎음');
ok(M.METER_GAIN_MIN <= 0.125, '날아간 화면을 충분히 깎을 최소 배율');
ok(M.meterTargetGain(3) < 1, '범위(1)를 넘는 극단은 내림');
console.log('[2] 제한');
ok(M.meterTargetGain(1e-9) === M.METER_GAIN_MAX && M.meterTargetGain(0) === M.METER_GAIN_MAX, '아주 어두워도 최대 ' + M.METER_GAIN_MAX);
ok(M.meterTargetGain(1000) === M.METER_GAIN_MIN, '아주 밝아도 최소 ' + M.METER_GAIN_MIN);
console.log('[3] 단조');
let mono = true, prev = Infinity;
for (const l of [0.001, 0.003, 0.01, 0.03, 0.06, 0.1, 0.2, 0.3, 0.6, 2]) { const g = M.meterTargetGain(l); if (g > prev + 1e-12) mono = false; prev = g; }
ok(mono, '밝을수록 보정이 줄어듦(비증가)');
console.log('[4] 부호화');
const same = new Uint8Array(16 * 16 * 4).fill(128);
ok(Math.abs(M.meterLumOf(same) - (128 / 255) ** 2) < 1e-9, '전부 128 이면 (128/255)²');
ok(M.meterLumOf(new Uint8Array(1024)) === 0, '전부 0 이면 0');
console.log('[5] 따라가기');
ok(M.meterSmooth(1, 3, 0) === 1, 'dt 0 이면 그대로');
ok(Math.abs(M.meterSmooth(1, 3, 1000) - 3) < 1e-6, '오래 지나면 목표');
const mid = M.meterSmooth(1, 3, 0.9); ok(mid > 1 && mid < 3, '중간은 사이');
console.log('[6] 소스');
const src = ['volumetricScene','volumetricSceneCore','volumetricSceneShared','volumetricSceneSetup','volumetricSceneBake','volumetricSceneWeather','volumetricSceneScene'].map(n => fs.readFileSync(path.join(ROOT, 'src/engine/volumetric/' + n + '.ts'), 'utf8')).join('\n');
ok(/if \(p\.exposure == null && (?:vst\.)?exposureMode === 'manual'\) return (?:vst\.)?manualExposure \* scale;/.test(src), '수동은 표 대신 고정값 × 배율');
ok(/(?:vst\.)?exposureMode !== 'manual' && (?:vst\.)?lastInput && (?:vst\.)?lastInput\.exposure == null/.test(src), '수동이면 측광 안 함');
ok(/(?:let exposureMode: 'metered' \| 'table' \| 'manual'|exposureMode: 'metered' \| 'table' \| 'manual';[\s\S]*?vst\.exposureMode) = 'metered'|exposureMode: 'metered' \| 'table' \| 'manual'/.test(src), '시뮬레이션 기본은 측광');
const sk = ['SkyScene3D.tsx', 'skyScene3DShared.ts', 'skyScene3DState.tsx', 'skyScene3DHandle.tsx', 'skyScene3DSync.tsx', 'skyScene3DContext.tsx', 'skyScene3DGlShared.ts', 'skyScene3DGlSetup.tsx', 'skyScene3DGlFrame.tsx', 'skyScene3DGlVolPrep.tsx', 'skyScene3DGlVolStep.tsx', 'skyScene3DGlRender.tsx', 'skyScene3DGlLoop.tsx', 'skyScene3DUpdShared.ts', 'skyScene3DUpdBase.tsx', 'skyScene3DUpdSky.tsx', 'skyScene3DEffects.tsx'].map((f) => fs.readFileSync(path.join(ROOT, 'src/components/SkyScene3D', f), 'utf8')).join('\\n');
ok(/sandboxManualExposure/.test(sk) && /vol\.setExposureMode\?\./.test(sk), '장면이 샌드박스 플래그를 읽어 노출 방식을 정함');
const sc = ['SkyScreen.tsx', 'SkyScreen.styles.ts', 'skyScreenShared.ts', 'skyScreenData.tsx', 'skyScreenTime.tsx', 'skyScreenScene.tsx', 'skyScreenStudio.tsx', 'skyScreenSheet.tsx', 'skyScreenViewScene.tsx', 'skyScreenViewOverlays.tsx', 'skyScreenViewFrame.tsx'].map((f) => fs.readFileSync(path.join(ROOT, 'src/components/SkyScreen', f), 'utf8')).join('\n');
ok(/\.\.\.skySettings, sandboxManualExposure: true, sandboxAutoMeter: sandboxIso == null && sandboxShutterS == null/.test(sc), '샌드박스에서만 플래그를 켬(ISO · 셔터 둘 다 자동일 때 측광)');
ok(/!skySettingsRef\.current\.sandboxAutoMeter/.test(sk), '자동(A)이면 샌드박스도 측광, 수동이면 고정 노출');
console.log(`\n${pass} PASS / ${fail} FAIL`); process.exit(fail ? 1 : 0);
