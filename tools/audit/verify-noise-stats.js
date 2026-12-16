#!/usr/bin/env node
/**
 * verify-noise-stats.js — 구름 패스가 읽는 잡음 타일의 "기대값"(생산 쪽 약속)을 실제로 재서 확인.
 *
 *  1) `makeEdgeNoiseData`(가장자리 거칠기 잡음, 소비 쪽은 평균 0.5 · σ 0.16 을 가정): 평균 · 표준편차 · 값 범위, 같은 시드 두 번 = 같은 바이트(결정론).
 *  2) 맥북에서 미리 계산해 박아 둔 타일(`cellTileData.ts`)이 지금 코드로 다시 계산한 것과 같은가
 *     — 다르면 미리 계산이 낡은 것(시드 · 매개변수가 바뀌었는데 재생성을 잊음; 폰은 낡은 무늬를 조용히 씀).
 *
 * 사용: node tools/audit/verify-noise-stats.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const REPO = path.resolve(__dirname, '../..');
const bases = [REPO, process.env.PW_DIR, '/tmp/pw', '/tmp/gs'].filter(Boolean);
let esbuild = null;
for (const b of bases) { try { esbuild = require(require.resolve('esbuild', { paths: [b] })); break; } catch { /* next */ } }
if (!esbuild) { console.error('오류 — esbuild 를 찾지 못했습니다(/tmp/pw 또는 PW_DIR 확인).'); process.exit(1); }

let pass = 0, fail = 0;
const check = (ok, name, detail) => { if (ok) { pass++; return; } fail++; console.log(`  FAIL: ${name}${detail ? ' — ' + detail : ''}`); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'noisestats-'));
const entry = path.join(dir, 'entry.ts');
fs.writeFileSync(entry, `
export { makeEdgeNoiseData } from ${JSON.stringify(path.join(REPO, 'src/engine/volumetric/cloudEdge'))};
export { makeCellTileData, CELL_TILE_PX } from ${JSON.stringify(path.join(REPO, 'src/engine/volumetric/cloudCells'))};
export { CELL_TILE_B64, CELL_TILE_PX_PRECOMPUTED } from ${JSON.stringify(path.join(REPO, 'src/engine/volumetric/cellTileData'))};
export { fromBase64 } from ${JSON.stringify(path.join(REPO, 'src/utils/base64'))};
`);
const out = path.join(dir, 'entry.cjs');
esbuild.buildSync({ entryPoints: [entry], bundle: true, format: 'cjs', platform: 'node', outfile: out, logLevel: 'error', define: { __DEV__: 'false' } });
const M = require(out);

// 1) 가장자리 잡음 통계
const e = M.makeEdgeNoiseData();
let sum = 0, sq = 0, lo = 255, hi = 0;
for (const v of e) { sum += v; sq += v * v; if (v < lo) lo = v; if (v > hi) hi = v; }
const mean = sum / e.length / 255;
const sd = Math.sqrt(sq / e.length / 255 / 255 - mean * mean);
console.log(`edge noise: n=${e.length} mean=${mean.toFixed(4)} sd=${sd.toFixed(4)} min=${lo} max=${hi}`);
check(Math.abs(mean - 0.5) <= 0.01, '가장자리 잡음 평균 ≈ 0.5(소비 쪽 가정)', `mean=${mean.toFixed(4)}`);
check(Math.abs(sd - 0.16) <= 0.015, '가장자리 잡음 σ ≈ 0.16(±3σ ≈ 0..1 가정; 잘림으로 약간 작아짐 허용)', `sd=${sd.toFixed(4)}`);
check(lo < 30 && hi > 225, '값이 0..1 범위를 폭넓게 씀', `min=${lo} max=${hi}`);
const e2 = M.makeEdgeNoiseData();
check(e.length === e2.length && e.every((v, i) => v === e2[i]), '같은 시드 → 같은 바이트(결정론)');

// 2) 미리 계산한 세포 타일이 낡지 않았는가
const px = M.CELL_TILE_PX;
check(M.CELL_TILE_PX_PRECOMPUTED === px, '미리 계산 타일 크기 = 코드의 CELL_TILE_PX', `${M.CELL_TILE_PX_PRECOMPUTED} vs ${px}`);
if (M.CELL_TILE_PX_PRECOMPUTED === px) {
  const pre = M.fromBase64(M.CELL_TILE_B64);
  const fresh = M.makeCellTileData();
  for (let i = 0; i < e.length; i++) fresh[i * 4 + 3] = e[i];
  let diff = 0;
  const n = Math.min(pre.length, fresh.length);
  for (let i = 0; i < n; i++) if (pre[i] !== fresh[i]) diff++;
  check(pre.length === fresh.length && diff === 0, '미리 계산한 세포 타일 = 지금 코드로 다시 계산한 값', `길이 ${pre.length}/${fresh.length}, 다른 바이트 ${diff}`);
}

console.log(`[verify-noise-stats] pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
