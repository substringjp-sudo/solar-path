#!/usr/bin/env node
/* 박명 하늘 비교 몽타주(display-path-design §23). 사용: SKY_SHOTS_DIR=/tmp/sky-ozX 로 만든 폴더들을 모아 격자 PNG 로.
 *   node tools/audit/sky-montage.js <outPrefix> <sun|zen> <dir:라벨> [<dir:라벨> …]   — 행=해 고도, 열=폴더×(컴포저 톤 | 색도 보존 .5) */
const fs = require('fs'), path = require('path');
const REPO = path.resolve(__dirname, '..', '..');
let pw; for (const b of [REPO, process.env.PW_DIR, '/tmp/pw'].filter(Boolean)) { try { pw = require(require.resolve('playwright-core', { paths: [b] })); break; } catch { try { pw = require(require.resolve('playwright', { paths: [b] })); break; } catch {} } }
if (!pw) { console.error('playwright 없음'); process.exit(1); }
const [outPrefix, view, ...specs] = process.argv.slice(2);
const ALTS = [35, 10, 5, 3, 1, -2, -5], TW = 240, TH = 160, LW = 70, HH = 34;
const cols = []; for (const sp of specs) { const [d, l] = sp.split(':'); for (const [c, n] of [['c', '컴포저 톤'], ['t', '색도 보존 .5']]) cols.push({ d, c, label: `${l} · ${n}` }); }
(async () => {
  const data = {}; for (const a of ALTS) for (const col of cols) { const f = path.join(col.d, `a${a}_${view}_${col.c}.png`); data[`${a}|${col.d}|${col.c}`] = 'data:image/png;base64,' + fs.readFileSync(f).toString('base64'); }
  const browser = await pw.chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: LW + cols.length * TW, height: HH + ALTS.length * TH } });
  await page.setContent('<body style="margin:0;background:#111"><canvas id=c></canvas></body>');
  await page.evaluate(async ({ ALTS, cols, data, TW, TH, LW, HH }) => {
    const cv = document.getElementById('c'); cv.width = LW + cols.length * TW; cv.height = HH + ALTS.length * TH; const g = cv.getContext('2d');
    g.fillStyle = '#111'; g.fillRect(0, 0, cv.width, cv.height); g.fillStyle = '#ddd'; g.font = '12px sans-serif';
    cols.forEach((c, i) => g.fillText(c.label, LW + i * TW + 6, 20));
    for (let r = 0; r < ALTS.length; r++) { g.fillText('해 ' + ALTS[r] + '°', 8, HH + r * TH + 20);
      for (let i = 0; i < cols.length; i++) { const im = new Image(); await new Promise(res => { im.onload = res; im.src = data[`${ALTS[r]}|${cols[i].d}|${cols[i].c}`]; }); g.drawImage(im, LW + i * TW, HH + r * TH, TW - 2, TH - 2); } }
  }, { ALTS, cols, data, TW, TH, LW, HH });
  const url = await page.evaluate(() => document.getElementById('c').toDataURL('image/png'));
  fs.writeFileSync(outPrefix + '_' + view + '.png', Buffer.from(url.split(',')[1], 'base64')); await browser.close(); console.log('저장', outPrefix + '_' + view + '.png');
})();
