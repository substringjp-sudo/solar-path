#!/usr/bin/env node
/**
 * verify-dem-ring.js — 가까운 땅 둘레의 31 m 고리(`demRing.ts`)가 제자리에 붙는지. 네트워크 · 브라우저 없음.
 *   알려진 땅(매끈한 식)을 줌 13 · 12 타일로 만들어 합친 뒤, 타일 번호가 짝 · 홀인 네 경우에
 *   1. 안쪽은 줌 13 값 그대로  2. 고리는 식과 0.1 m 안  3. 이음매에서 식보다 더 튀지 않음(0.1 m 안)  4. 빈 타일은 빈 칸으로 남음
 */
const path = require('path'), os = require('os'), fs = require('fs');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), PX = 256;
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ring-')), 'm.cjs');
execFileSync('npx', ['esbuild', path.join(ROOT, 'src/utils/terrain/demRing.ts'), '--bundle', '--format=cjs', '--platform=node', `--outfile=${out}`, '--log-level=error'], { cwd: ROOT });
const { composeDemRing } = require(out);
// 줌 13 전체 화소 좌표에서의 높이. 255 · 256 m 를 여러 번 넘어 자리올림도 시험.
const H = (x, y) => 300 + 200 * Math.sin(x / 190) + 90 * Math.cos(y / 140);
const block = (z, ox, oy, lift) => {
  const n = 3 * PX, a = new Uint8Array(n * n * 4), s = 2 ** (13 - z);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const v = Math.round((H((ox * PX + i + 0.5) * s, (oy * PX + j + 0.5) * s) + lift + 32768) * 256), o = (j * n + i) * 4;
    a[o] = v >> 16; a[o + 1] = (v >> 8) & 255; a[o + 2] = v & 255; a[o + 3] = 255;
  }
  return a;
};
let bad = 0;
const say = (ok, name, m) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name} — ${m}`); };
for (const [ix, iy] of [[100, 200], [101, 200], [100, 201], [101, 201]]) {
  const cx = Math.floor(ix / 2) - 1, cy = Math.floor(iy / 2) - 1, n = 5 * PX, inner = block(13, ix - 1, iy - 1, 0), outer = block(12, cx, cy, 0);
  const r = composeDemRing(inner, outer, ix - 2, iy - 2, cx, cy);
  const at = (i, j) => { const o = (j * n + i) * 4; return r[o] * 256 + r[o + 1] + r[o + 2] / 256 - 32768; };
  let core = 0, ring = 0;
  for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) {   // 맨 바깥 한 칸은 이웃이 없어 반 칸 밀림(화면은 98 % 안쪽만 씀)
    const e = Math.abs(at(i, j) - H((ix - 2) * PX + i + 0.5, (iy - 2) * PX + j + 0.5)), q = Math.min(i, j, n - 1 - i, n - 1 - j) - PX;
    if (q >= 16) core = Math.max(core, e); else ring = Math.max(ring, e);
  }
  say(core < 0.003 && ring < 0.1, `타일 (${ix}, ${iy})`, `안쪽 오차 ${core.toFixed(4)} m, 고리 · 이음매 오차 ${ring.toFixed(3)} m`);
  if (ix === 100 && iy === 200) {
    // 줌 12 가 안쪽과 10 m 어긋나도 이음매는 서서히
    const s = composeDemRing(inner, block(12, cx, cy, 10), ix - 2, iy - 2, cx, cy);
    const d = (i) => { const o = (640 * n + i) * 4; return s[o] * 256 + s[o + 1] + s[o + 2] / 256 - 32768 - H((ix - 2) * PX + i + 0.5, (iy - 2) * PX + 640.5); };
    let step = 0;
    for (let i = 240; i < 300; i++) step = Math.max(step, Math.abs(d(i + 1) - d(i)));
    say(step < 0.8 && Math.abs(d(200) - 10) < 0.1 && Math.abs(d(400)) < 0.01, '10 m 어긋난 이음매', `한 칸에 가장 크게 ${step.toFixed(2)} m`);
    const hole = outer.slice();
    for (let j = 0; j < PX; j++) hole.fill(0, j * 3 * PX * 4, (j * 3 * PX + PX) * 4);
    const g = composeDemRing(inner, hole, ix - 2, iy - 2, cx, cy);
    say(g[3] === 0 && g[(640 * n + 640) * 4 + 3] === 255, '빈 타일', '빈 칸으로 남음');
  }
}
const t0 = process.hrtime.bigint();
composeDemRing(block(13, 1, 1, 0), block(12, 0, 0, 0), 0, 0, 0, 0);
console.log(`합치기 포함 시간 ${(Number(process.hrtime.bigint() - t0) / 1e6).toFixed(0)} ms(시험 타일 만들기 포함)`);
process.exit(bad ? 1 : 0);
