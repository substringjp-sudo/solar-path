#!/usr/bin/env node
/**
 * 월별 운량 기후값(12 장을 한 장에) — NASA GIBS MODIS Terra 일일 운량(낮) WMS 를 달마다 3 일(5 · 15 · 25 일) 받아 평균(2026-12-02).
 *   node tools/globe-preview/make-cloud-clim.js <캐시 폴더> assets/earth/cloud_clim_2024.png [2024]           — 평균(5 · 15 · 25 일, Terra)
 *   node tools/globe-preview/make-cloud-clim.js <캐시 폴더> assets/earth/cloud_snap_2024.png 2024 snap      — 스냅샷(15 일 하루, Terra + Aqua 합침)
 * 스냅샷: 평균은 그날의 저기압 · 전선 · 맑은 구역을 지움 → 달마다 실제 하루의 배치(1° 칸)를 그대로. 극궤도 띠 사이 빈칸은 같은 날
 *   오전(Terra) · 오후(Aqua) 영상이 서로 메우고, 남으면 주변 값으로.
 * 출력: 회색 PNG 1440×540 = 4 열 × 3 행(1 월이 왼쪽 위, 행 우선), 칸마다 360×180 정거원통(첫 행 = 북), 값 = 운량 × 255.
 * 위성 띠 사이 빈칸(투명)은 3 일 겹침으로 대부분 메워지고, 남으면 주변 값을 번져 채움.
 * 출처: NASA GIBS(https://gibs.earthdata.nasa.gov), 층 MODIS_Terra_Cloud_Fraction_Day, 색표 MODIS_Cloud_Fraction.xml.
 */
const fs = require('fs'), path = require('path'), https = require('https');
const { PNG } = require(path.join(__dirname, '../qr-report/node_modules/pngjs'));
const [cache, out, year = '2024', mode = 'mean'] = process.argv.slice(2);
const SOURCES = mode === 'snap' ? [[15, 'MODIS_Terra_Cloud_Fraction_Day'], [15, 'MODIS_Aqua_Cloud_Fraction_Day']]
  : [[5, 'MODIS_Terra_Cloud_Fraction_Day'], [15, 'MODIS_Terra_Cloud_Fraction_Day'], [25, 'MODIS_Terra_Cloud_Fraction_Day']];
fs.mkdirSync(cache, { recursive: true });
const get = (url, file) => new Promise((res, rej) => {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return res();
  https.get(url, { headers: { 'User-Agent': 'globe-preview/1.0' } }, r => {
    if (r.statusCode !== 200) return rej(new Error(url + ' ' + r.statusCode));
    const ws = fs.createWriteStream(file); r.pipe(ws); ws.on('finish', res);
  }).on('error', rej);
});
const SW = 720, SH = 360, CW = 360, CH = 180;
(async () => {
  const cmapFile = path.join(cache, 'MODIS_Cloud_Fraction.xml');
  await get('https://gibs.earthdata.nasa.gov/colormaps/v1.3/MODIS_Cloud_Fraction.xml', cmapFile);
  // 색표: rgb → 값(구간 가운데). 투명 · 자료 없음은 건너뜀.
  const xml = fs.readFileSync(cmapFile, 'utf8');
  const cmap = new Map();
  for (const m of xml.matchAll(/<ColorMapEntry([^>]*)\/?>/g)) {
    const a = m[1], rgb = /rgb="([^"]+)"/.exec(a), tr = /transparent="true"/.test(a), val = /value="([^"]+)"/.exec(a);
    if (!rgb || tr || !val) continue;
    const nums = val[1].replace(/[\[\]()]/g, '').split(',').map(Number).filter(Number.isFinite);
    if (!nums.length) continue;
    const v = nums.length > 1 ? (nums[0] + nums[1]) / 2 : nums[0];
    cmap.set(rgb[1].split(',').map(Number).join(','), v);
  }
  const vmax = Math.max(...cmap.values());
  console.log(`색표 ${cmap.size} 항목, 최댓값 ${vmax}`);
  const atlas = new PNG({ width: CW * 4, height: CH * 3, colorType: 0, inputColorType: 0, bitDepth: 8, inputHasAlpha: false });
  atlas.data = Buffer.alloc(CW * 4 * CH * 3);
  for (let mo = 1; mo <= 12; mo++) {
    const sum = new Float64Array(SW * SH), cnt = new Uint16Array(SW * SH);
    for (const [d, layer] of SOURCES) {
      const date = `${year}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const f = path.join(cache, layer === 'MODIS_Terra_Cloud_Fraction_Day' ? `cf_${date}.png` : `cf_${layer}_${date}.png`);
      await get(`https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${layer}&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=${SW}&HEIGHT=${SH}&FORMAT=image/png&TIME=${date}`, f);
      const p = PNG.sync.read(fs.readFileSync(f));
      let hit = 0, miss = 0;
      for (let i = 0; i < SW * SH; i++) {
        if (p.data[i * 4 + 3] < 128) continue;
        const v = cmap.get(`${p.data[i * 4]},${p.data[i * 4 + 1]},${p.data[i * 4 + 2]}`);
        if (v === undefined) { miss++; continue; }
        sum[i] += v / vmax; cnt[i]++; hit++;
      }
      if (miss > hit * 0.05) console.warn(`${date}: 색표에 없는 색 ${miss} (맞은 ${hit})`);
    }
    // 평균 → 360×180(2×2 합), 빈칸은 주변으로 번져 채움.
    let v = new Float64Array(CW * CH), ok = new Uint8Array(CW * CH);
    for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
      let s = 0, c = 0;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const i = (2 * y + dy) * SW + 2 * x + dx; s += sum[i]; c += cnt[i]; }
      if (c) { v[y * CW + x] = s / c; ok[y * CW + x] = 1; }
    }
    let holes = 0; for (let i = 0; i < CW * CH; i++) holes += 1 - ok[i];
    const holes0 = holes;
    for (let it = 0; it < 200 && holes > 0; it++) {
      const nv = v.slice(), nok = ok.slice();
      for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
        const i = y * CW + x; if (ok[i]) continue;
        let s = 0, c = 0;
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          const xx = (x + dx + CW) % CW, yy = y + dy; if (yy < 0 || yy >= CH) continue;
          const j = yy * CW + xx; if (ok[j]) { s += v[j]; c++; }
        }
        if (c) { nv[i] = s / c; nok[i] = 1; holes--; }
      }
      v = nv; ok = nok;
    }
    const ox = ((mo - 1) % 4) * CW, oy = Math.floor((mo - 1) / 4) * CH;
    let mean = 0;
    for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
      const val = Math.max(0, Math.min(1, v[y * CW + x])); mean += val;
      atlas.data[(oy + y) * CW * 4 + ox + x] = Math.round(val * 255);
    }
    console.log(`${mo}월 평균 운량 ${(mean / (CW * CH)).toFixed(2)} · 자료 없는 칸 ${(100 * holes0 / (CW * CH)).toFixed(1)}% → 채움 뒤 ${holes}`);
  }
  fs.writeFileSync(out, PNG.sync.write(atlas, { colorType: 0, inputColorType: 0, inputHasAlpha: false }));
  console.log(`${out} ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
})().catch(e => { console.error(e); process.exit(1); });
