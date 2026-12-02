// 이미지 윗 60 % (FULL=1 이면 전체)의 평균 · 중앙값 · 95 % 선형 휘도(0~1)와 포화(>0.98) 화소 비율 — 노출 · 하늘 밝기 판정용(roadmap §4).
// 사용: NODE_PATH=/tmp/pwtool/node_modules node tools/metrics/mean-lum.js <png> [<png> ...]   (시스템 Chrome 필요)
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const b = await chromium.launch({ channel: 'chrome' });
  const p = await b.newPage();
  for (const f of process.argv.slice(2)) {
    const url = 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');
    const r = await p.evaluate(async ([u, full]) => {
      const img = new Image(); img.src = u; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const h = full ? img.height : Math.floor(img.height * 0.6);
      const d = g.getImageData(0, 0, img.width, h).data;
      const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      const ys = []; let sat = 0;
      for (let i = 0; i < d.length; i += 4) {
        const y = 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]);
        ys.push(y); if (y > 0.98) sat++;
      }
      ys.sort((a, b2) => a - b2);
      const mean = ys.reduce((s, v) => s + v, 0) / ys.length;
      return { mean, med: ys[Math.floor(ys.length * 0.5)], p95: ys[Math.floor(ys.length * 0.95)], sat: sat / ys.length };
    }, [url, !!process.env.FULL]);
    console.log(f.split('/').pop(), JSON.stringify(r, (k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v)));
  }
  await b.close();
})();
