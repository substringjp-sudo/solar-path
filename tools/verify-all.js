#!/usr/bin/env node
/**
 * verify-all.js — 구조 정리 · 최적화 때 "동작이 그대로인가"를 한 번에 확인하는 안전망(`npm run verify`).
 *
 * 묶는 것(docs/wiki/structure-audit.md 0단계):
 *  - 타입: `tsc --noEmit -p .`
 *  - 구름 판정 3종: verify-cloud-light / edge / cells (셰이더 원문 · 수식 판정)
 *  - 바이트 비교: 미리 계산한 세포 타일, C++ ↔ JS(판구름 · 흐름 · 파동 · 캔버스), 취소 토큰, 분할 컴파일, WASM 커널
 *  - (선택) `--bundle`: Android release 번들을 실제로 만들어 성공 여부와 크기를 봄(약 30초)
 *
 * 사용:
 *   node tools/verify-all.js            전부(번들 제외)
 *   node tools/verify-all.js --bundle   번들까지
 *   node tools/verify-all.js cloud      이름에 이 글자가 든 단계만
 *
 * 종료 코드 = 실패한 단계 수(0 이면 전부 통과). 실패한 단계는 FAIL 줄(없으면 끝 15줄)을 펼쳐 보여 줌.
 * C++ 비교 단계는 clang++ 가 필요(맥북 Xcode 명령줄 도구).
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const withBundle = args.includes('--bundle');
const filters = args.filter((a) => !a.startsWith('--'));

const node = (script, ...extra) => ({ cmd: process.execPath, args: [script, ...extra] });
const STEPS = [
  { name: 'tsc', ...{ cmd: 'npx', args: ['tsc', '--noEmit', '-p', '.'] } },
  { name: 'structure', ...node('tools/audit/verify-structure.js') },
  { name: 'cloud-state(계약)', ...node('tools/audit/verify-cloud-state-contract.js') },
  { name: 'bruneton-chunk', ...node('tools/audit/verify-bruneton-chunk.js') },
  { name: 'noise-stats', ...node('tools/audit/verify-noise-stats.js') },
  { name: 'cloud-light', ...node('tools/shader-preview/verify-cloud-light.js') },
  { name: 'cloud-edge', ...node('tools/shader-preview/verify-cloud-edge.js') },
  { name: 'cloud-cells', ...node('tools/shader-preview/verify-cloud-cells.js') },
  { name: 'sat-cloud', ...node('tools/shader-preview/verify-sat-cloud.js') },
  { name: 'deck-base', ...node('tools/shader-preview/verify-deck-base.js') },
  { name: 'terrain-wave', ...node('tools/shader-preview/verify-terrain-wave.js') },
  { name: 'surface-thermo', ...node('tools/shader-preview/verify-surface-thermo.js') },
  { name: 'observed-weather', ...node('tools/audit/verify-observed-weather.js') },
  { name: 'road-grade', ...node('tools/audit/verify-road-grade.js') },
  { name: 'coast', ...node('tools/audit/verify-coast.js') },
  { name: 'scene-seams', ...node('tools/audit/verify-scene-seams.js') },
  { name: 'shader-decl', ...node('tools/audit/verify-shader-decl.js') },
  { name: 'dem-ring', ...node('tools/audit/verify-dem-ring.js') },
  { name: 'bare-terrain', ...node('tools/audit/verify-bare-terrain.js') },
  { name: 'geo-update', cmd: 'python3', args: ['tools/audit/verify-geo-update.py'] },
  { name: 'pontoon', ...node('tools/audit/verify-pontoon.js') },
  { name: 'view-cells', ...node('tools/audit/verify-view-cells.js') },
  { name: 'standard-lens', ...node('tools/audit/verify-standard-lens.js') },
  { name: 'altitude-stage', ...node('tools/audit/verify-altitude-stage.js') },
  { name: 'city-structure', ...node('tools/audit/verify-city-structure.js') },
  { name: 'cloud-layers', ...node('tools/audit/verify-cloud-layers.js') },
  { name: 'cloud-weather', ...node('tools/audit/verify-cloud-weather.js') },
  { name: 'cloud-wgsl', ...node('tools/webgpu/gen-cloud-wgsl.js', '--check') },
  { name: 'cloud-env', ...node('tools/shader-preview/verify-cloud-env.js') },
  { name: 'cell-tile', ...node('tools/precompute/verify-cell-tile.js') },
  { name: 'stratiform(C++↔JS)', ...node('tools/precompute/verify-stratiform.js') },
  { name: 'flow-bake(C++↔JS)', ...node('tools/precompute/verify-flow-bake.js') },
  { name: 'wave(C++↔JS)', ...node('tools/precompute/verify-wave.js') },
  { name: 'canvas(C++↔JS)', ...node('tools/precompute/verify-canvas.js') },
  { name: 'city-raster(C++↔JS)', ...node('tools/precompute/verify-city-raster.js') },
  { name: 'deck-mesh(C++↔JS)', ...node('tools/precompute/verify-deck-mesh.js') },
  { name: 'baked-buildings', ...node('tools/precompute/verify-baked-buildings.js') },
  { name: 'far-overlap', ...node('tools/precompute/verify-far-overlap.js') },
  { name: 'near-buildings', ...node('tools/precompute/verify-near-buildings.js') },
  { name: 'road-mesh(C++↔JS)', ...node('tools/precompute/verify-road-mesh.js') },
  { name: 'building-height(C++↔JS)', ...node('tools/precompute/verify-building-height.js') },
  { name: 'far-select(C++↔JS)', ...node('tools/precompute/verify-far-select.js') },
  { name: 'far-landmarks(C++↔JS)', ...node('tools/precompute/verify-far-landmarks.js') },
  { name: 'far-lights(C++↔JS)', ...node('tools/precompute/verify-far-lights.js') },
  { name: 'near-walls(C++↔JS)', ...node('tools/precompute/verify-near-walls.js') },
  { name: 'far-dem(C++↔JS)', ...node('tools/precompute/verify-far-dem.js') },
  { name: 'building-pack(C++↔JS)', ...node('tools/precompute/verify-building-pack.js') },
  { name: 'far-verts(건물 24 B 정점)', ...node('tools/precompute/verify-far-verts.js') },
  { name: 'lite-mvt', ...node('tools/precompute/verify-lite-mvt.js') },
  { name: 'disk-cache', ...node('tools/precompute/verify-disk-cache.js') },
  { name: 'cancel', ...node('tools/precompute/verify-cancel.js') },
  { name: 'shader-stagger', ...node('tools/precompute/verify-shader-stagger.js') },
  { name: 'wasm', ...node('modules/native-bake/wasm/verify-wasm.mjs') },
  { name: 'live-scene(golden)', ...node('tools/audit/golden-live-scene.js') },
  { name: 'composer(golden)', ...node('tools/audit/golden-composer.js') },
  { name: 'sky-screen(golden)', ...node('tools/audit/golden-sky-screen.js') },
  { name: 'sky-scene3d(golden)', ...node('tools/audit/golden-sky-screen.js', '--real3d') },
  { name: 'sky-gl(golden)', ...node('tools/audit/golden-sky-gl.js') },
  { name: 'sun-camera(golden)', ...node('tools/audit/golden-sun-camera.js') },
  { name: 'volumetric(golden)', ...node('tools/audit/golden-volsky.js') },
  { name: 'gpu-meter(parity)', ...node('tools/audit/verify-gpu-meter.js') },
];

if (withBundle) {
  const out = path.join(os.tmpdir(), 'solar-verify-bundle');
  fs.mkdirSync(out, { recursive: true });
  STEPS.push({
    name: 'bundle(android)',
    cmd: 'npx',
    args: ['expo', 'export:embed', '--platform', 'android', '--dev', 'false', '--entry-file', 'index.js',
      '--bundle-output', path.join(out, 'index.android.bundle'), '--bundle-encoding', 'utf8', '--assets-dest', path.join(out, 'assets')],
    after: () => {
      const f = path.join(out, 'index.android.bundle');
      return fs.existsSync(f) ? `번들 ${(fs.statSync(f).size / 1e6).toFixed(2)} MB` : '';
    },
  });
}

const steps = filters.length ? STEPS.filter((s) => filters.some((f) => s.name.includes(f))) : STEPS;
let failed = 0;
const rows = [];
for (const s of steps) {
  const t0 = Date.now();
  const r = spawnSync(s.cmd, s.args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  const ok = r.status === 0;
  const lines = text.trim().split('\n').filter(Boolean);
  let summary = lines.length ? lines[lines.length - 1] : (ok ? '(출력 없음 = 통과)' : '');
  if (ok && s.after) summary = s.after() || summary;
  rows.push(`${ok ? 'PASS' : 'FAIL'}  ${s.name.padEnd(20)} ${String(sec).padStart(5)}s  ${summary.slice(0, 120)}`);
  if (!ok) {
    failed++;
    const fails = lines.filter((l) => /FAIL|error TS|Error:|실패/.test(l));
    rows.push(...(fails.length ? fails : lines.slice(-15)).slice(0, 20).map((l) => `        │ ${l.slice(0, 160)}`));
  }
  console.log(rows.splice(0).join('\n'));
}
console.log(`\n${failed === 0 ? '모두 통과' : `실패 ${failed} 단계`} — ${steps.length} 단계`);
process.exit(failed);
