#!/usr/bin/env node
/**
 * compare-cloud-engines.js — ForeScape 자체(2패스) 구름 엔진 프리셋별 '직전 실행 대 이번 실행' 비교 및 벤치마크.
 * (legacy 제거 후 'Legacy' 열은 의미가 없어, 같은 출력 폴더에 남은 직전 실행을 기준으로 바꿨습니다 — 코드를 고칠 때마다 돌려 전후를 봅니다.)
 *
 * 동일한 volsky 하네스(tools/genus-ruler/volsky/entry.ts)에서 5개 대표 운종·조명 프리셋
 * (정오 적운·고적운 세포·노을 복합/권운·권운 단독·흐림/비구름 파동장)을
 * `cloudEngine: 'custom'` 으로 렌더링하고, 출력 폴더에 남아 있던 직전 실행(summary.json · PNG)과 견주어:
 *  1) 순수 GPU steady ms/f 및 속도 배수 비교
 *  2) 구름 면적(알파≥15%), 평균 밝기(sRGB 루마), 직전 실행 대비 RGB/Alpha MAE 측정(직전 실행이 없으면 0)
 *  3) 나란히 비교할 수 있는 PNG + HTML 리포트(`tools/audit/out-cloud-compare/index.html`) 및 `summary.json` 저장
 *
 * 사용법:
 *   node tools/audit/compare-cloud-engines.js
 *   GPU=swiftshader node tools/audit/compare-cloud-engines.js
 *   PRESETS=cirrus_only,rain_wave_deck SIZE=390x584 FRAMES=16 node tools/audit/compare-cloud-engines.js
 *   node tools/audit/compare-cloud-engines.js --out /tmp/cloud-cmp
 */
const path = require('path');
const fs = require('fs');
const http = require('http');
const os = require('os');

const REPO = path.resolve(__dirname, '../..');
const V = path.join(REPO, 'tools/genus-ruler/volsky');
const bases = [REPO, process.env.PW_DIR, '/tmp/pw', '/tmp/gs'].filter(Boolean);
const load = (names) => {
  for (const b of bases) {
    for (const n of names) {
      try { return require(require.resolve(n, { paths: [b] })); } catch { /* next */ }
    }
  }
  return null;
};
const pw = load(['playwright', 'playwright-core']);
const esbuild = load(['esbuild']);
if (!pw || !esbuild) {
  console.error('오류 — playwright / esbuild 를 찾지 못했습니다(/tmp/pw 또는 PW_DIR 확인).');
  process.exit(1);
}

const argVal = (flag, fallback) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const OUT_DIR = path.resolve(argVal('--out', path.join(__dirname, 'out-cloud-compare')));
const [W, H] = (process.env.SIZE || '390x584').split('x').map(Number);
const FRAMES = Number(process.env.FRAMES || 16);
const QUALITY = process.env.QUALITY || 'medium';
const RES = Number(process.env.RES || 0.5);

function buildPresets() {
  const sunsetJobs = JSON.parse(fs.readFileSync(path.join(V, 'jobs-sunset-1209.json'), 'utf8'));
  const deckJobs = JSON.parse(fs.readFileSync(path.join(V, 'jobs-deck-1209.json'), 'utf8'));
  const byName = (arr, name) => {
    const found = arr.find((j) => j.name === name);
    if (!found) throw new Error(`기준 잡을 찾지 못했습니다: ${name}`);
    return JSON.parse(JSON.stringify(found));
  };

  const noonBase = byName(sunsetJobs, 'S5_noon_+29.8_fix');
  const sunsetFace = byName(sunsetJobs, 'S1_face_+5.7_fix');
  const twilightFace = byName(sunsetJobs, 'S4_face_-2.9_fix');
  const deckNoon = byName(deckJobs, 'D3_deck_noon');

  // 1. 정오 뭉게구름(적운 billow + 고적운 cells)
  const cumulusNoon = {
    id: 'cumulus_noon',
    label: '정오 뭉게구름 (cu billow + ac cells)',
    job: { ...noonBase, frames: FRAMES, quality: QUALITY, res: RES, out: 'both' },
  };

  // 2. 권운 단독(고층 빙정 구름, 노을 전 사선 태양)
  const cirrusJob = JSON.parse(JSON.stringify(sunsetFace));
  cirrusJob.name = 'cirrus_only';
  cirrusJob.frames = FRAMES;
  cirrusJob.quality = QUALITY;
  cirrusJob.res = RES;
  cirrusJob.out = 'both';
  cirrusJob.input.el = 18;
  cirrusJob.input.layers = cirrusJob.input.layers
    .filter((l) => l.genus === 'ci')
    .map((l) => ({ ...l, cover: 0.55 }));
  if (cirrusJob.input.macro) {
    cirrusJob.input.macro.low = cirrusJob.input.macro.low.map((p) => ({ ...p, cover: 0 }));
    cirrusJob.input.macro.mid = cirrusJob.input.macro.mid.map((p) => ({ ...p, cover: 0 }));
    cirrusJob.input.macro.high = cirrusJob.input.macro.high.map((p) => ({ ...p, cover: 0.65 }));
  }
  const cirrusOnly = {
    id: 'cirrus_only',
    label: '권운 단독 (ci 빙정 9.8km)',
    job: cirrusJob,
  };

  // 3. 노을 3층 복합(적운 + 고적운 + 권운, 태양 고도 +5.7°)
  const sunsetMulti = {
    id: 'sunset_multi',
    label: '노을 3층 복합 (태양 +5.7°)',
    job: { ...sunsetFace, frames: FRAMES, quality: QUALITY, res: RES, out: 'both' },
  };

  // 4. 흐림/비구름 3D 파동장(wave 활성 + 강수량 6.5mm)
  const rainWaveJob = JSON.parse(JSON.stringify(deckNoon));
  rainWaveJob.name = 'rain_wave_deck';
  rainWaveJob.frames = FRAMES;
  rainWaveJob.quality = QUALITY;
  rainWaveJob.res = RES;
  rainWaveJob.out = 'both';
  if (rainWaveJob.input.thermo) rainWaveJob.input.thermo.precipMm = 6.5;
  if (rainWaveJob.input.layers && rainWaveJob.input.layers[0]) {
    rainWaveJob.input.layers[0].genus = 'ns';
    rainWaveJob.input.layers[0].cover = 0.98;
    rainWaveJob.input.layers[0].thicknessM = 2400;
    if (rainWaveJob.input.layers[0].opts) rainWaveJob.input.layers[0].opts.tileGenus = 'ns';
  }
  const rainWaveDeck = {
    id: 'rain_wave_deck',
    label: '비구름 3D 파동장 (ns wave, 6.5mm/h)',
    job: rainWaveJob,
  };

  // 5. 박명 저고도 역광(태양 고도 -2.9°, 고노출 다중산란)
  const twilightLow = {
    id: 'twilight_low',
    label: '박명 저고도 역광 (태양 -2.9°)',
    job: { ...twilightFace, frames: FRAMES, quality: QUALITY, res: RES, out: 'both' },
  };

  const all = [cumulusNoon, cirrusOnly, sunsetMulti, rainWaveDeck, twilightLow];
  const filter = process.env.PRESETS ? new Set(process.env.PRESETS.split(',').map((s) => s.trim())) : null;
  return filter ? all.filter((p) => filter.has(p.id)) : all;
}

function writeDataUrlPng(dataUrl, filePath) {
  if (!dataUrl) return;
  const buf = Buffer.from(dataUrl.split(',')[1], 'base64');
  fs.writeFileSync(filePath, buf);
}

function buildHtml(meta, rows) {
  const cards = rows.map((r) => `
    <section class="card">
      <div class="head">
        <h2>${r.id} <span class="sub">${r.label}</span></h2>
        <div class="badges">
          <span class="badge speed">${r.legacy.warmMs.toFixed(1)} → ${r.custom.warmMs.toFixed(1)} ms/f (직전 → 이번)</span>
          <span class="badge">첫프레임 ${r.legacy.firstMs.toFixed(0)} → ${r.custom.firstMs.toFixed(0)} ms</span>
          <span class="badge">RGB MAE ${(r.diff.rgbMae * 100).toFixed(1)}%</span>
          <span class="badge">Alpha MAE ${(r.diff.alphaMae * 100).toFixed(1)}%</span>
          <span class="badge">구름면적 ${(r.legacy.stats.cloudFrac * 100).toFixed(0)}% vs ${(r.custom.stats.cloudFrac * 100).toFixed(0)}%</span>
          <span class="badge">평균밝기 ${(r.legacy.stats.meanLuma * 100).toFixed(1)}% vs ${(r.custom.stats.meanLuma * 100).toFixed(1)}%</span>
        </div>
      </div>
      <div class="grid">
        <figure><img src="${r.id}_legacy_rgb.png" /><figcaption>직전 실행 RGB (${r.legacy.warmMs.toFixed(1)} ms/f)</figcaption></figure>
        <figure><img src="${r.id}_custom_rgb.png" /><figcaption>이번 실행 RGB (${r.custom.warmMs.toFixed(1)} ms/f)</figcaption></figure>
        <figure><img src="${r.id}_legacy_alpha.png" /><figcaption>직전 실행 Alpha (면적 ${(r.legacy.stats.cloudFrac * 100).toFixed(0)}%)</figcaption></figure>
        <figure><img src="${r.id}_custom_alpha.png" /><figcaption>이번 실행 Alpha (면적 ${(r.custom.stats.cloudFrac * 100).toFixed(0)}%)</figcaption></figure>
      </div>
    </section>
  `).join('\n');

  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <title>ForeScape 구름 엔진 직전 대 이번 비교</title>
  <style>
    body { margin: 0; padding: 24px; background: #0f172a; color: #e2e8f0; font: 14px/1.5 -apple-system, BlinkMacSystemFont, sans-serif; }
    h1 { margin: 0 0 6px; font-size: 20px; }
    .meta { color: #94a3b8; margin-bottom: 20px; font-size: 13px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 16px; margin-bottom: 20px; }
    .head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 12px; }
    h2 { margin: 0; font-size: 16px; }
    .sub { color: #94a3b8; font-weight: 400; font-size: 13px; margin-left: 6px; }
    .badges { display: flex; flex-wrap: wrap; gap: 6px; }
    .badge { background: #0f172a; border: 1px solid #475569; border-radius: 999px; padding: 3px 10px; font-size: 12px; }
    .badge.speed { border-color: #10b981; color: #6ee7b7; font-weight: 600; }
    .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
    figure { margin: 0; background: #020617; border-radius: 8px; overflow: hidden; border: 1px solid #334155; }
    img { width: 100%; display: block; }
    figcaption { padding: 6px 8px; font-size: 12px; color: #cbd5e1; text-align: center; }
  </style>
</head>
<body>
  <h1>ForeScape 구름 엔진 — 직전 실행 vs 이번 실행 (자체 2패스)</h1>
  <div class="meta">GPU: ${meta.gpu} · 크기: ${meta.size} · 품질: ${meta.quality} (res=${meta.res}) · 프레임: ${meta.frames} · 생성: ${meta.generatedAt}</div>
  ${cards}
</body>
</html>`;
}

(async () => {
  const presets = buildPresets();
  if (!presets.length) {
    console.error('실행할 프리셋이 없습니다.');
    process.exit(1);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-cloud-'));
  await esbuild.build({
    entryPoints: [path.join(V, 'entry.ts')],
    bundle: true,
    format: 'esm',
    outfile: path.join(dir, 'app.js'),
    absWorkingDir: REPO,
    logLevel: 'error',
    define: { __DEV__: 'false', 'process.env.EXPO_PUBLIC_VOLUMETRIC_SKY': '"1"' },
    loader: { '.png': 'empty' },
    external: ['node:*'],
    alias: {
      'react-native': path.join(V, 'stubs/react-native.js'),
      'expo-file-system': path.join(V, 'stubs/expo-file-system'),
      expo: path.join(V, 'stubs/expo.js'),
    },
  });
  const nl = path.join(REPO, 'assets', 'nightlights');
  if (fs.existsSync(nl)) {
    fs.mkdirSync(path.join(dir, 'assets', 'nightlights'), { recursive: true });
    for (const f of fs.readdirSync(nl)) fs.copyFileSync(path.join(nl, f), path.join(dir, 'assets', 'nightlights', f));
  }
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module" src="app.js"></script></body></html>',
  );

  const server = http.createServer((req, res) => {
    const reqPath = decodeURIComponent(req.url.split('?')[0]);
    if (reqPath === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    const f = path.join(dir, reqPath);
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.bin') ? 'application/octet-stream' : 'text/html',
    });
    fs.createReadStream(f).pipe(res);
  }).listen(0);

  const soft = process.env.GPU === 'swiftshader';
  const launchOpts = {
    headless: true,
    args: soft
      ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
      : ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-webgl'],
  };
  if (!soft && !process.env.CHROME_PATH) launchOpts.channel = 'chrome';
  if (process.env.CHROME_PATH) launchOpts.executablePath = process.env.CHROME_PATH;

  let launchErr1 = null;
  let browser = await pw.chromium.launch(launchOpts).catch((e) => { launchErr1 = e; return null; });
  let usedGpuMode = soft ? 'swiftshader' : 'chrome';
  let launchErr2 = null;
  if (!browser && !soft) {
    const fbOpts = {
      headless: true,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    };
    if (process.env.CHROME_PATH) fbOpts.executablePath = process.env.CHROME_PATH;
    browser = await pw.chromium.launch(fbOpts).catch((e) => { launchErr2 = e; return null; });
    usedGpuMode = 'swiftshader-fallback';
  }
  if (!browser) {
    console.error('오류 — Chromium / Chrome 을 실행할 수 없습니다.');
    if (launchErr1) console.error('  1차 시도:', launchErr1.message.split('\n')[0]);
    if (launchErr2) console.error('  폴백 시도:', launchErr2.message.split('\n')[0]);
    server.close();
    process.exit(1);
  }

  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const consoleErrs = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrs.push(m.text().slice(0, 400));
  });

  const gpuName = await page.evaluate(() => {
    const c = document.createElement('canvas').getContext('webgl2');
    const e = c && c.getExtension('WEBGL_debug_renderer_info');
    return c ? (e ? c.getParameter(e.UNMASKED_RENDERER_WEBGL) : c.getParameter(c.RENDERER)) : 'none';
  });

  await page.goto(`http://localhost:${server.address().port}/index.html?w=${W}&h=${H}`, { waitUntil: 'commit', timeout: 120000 });
  await page.waitForFunction(() => /^READY::/.test(document.title), null, { timeout: 900000, polling: 500 });
  const pageErrs = await page.evaluate(() => window.__errors || []);
  if (pageErrs.length) {
    console.error('하네스 초기화 오류:', pageErrs);
    await browser.close();
    server.close();
    process.exit(1);
  }

  // 브라우저 내 2D 캔버스로 PNG 픽셀 통계 및 A/B MAE 계산 헬퍼 주입
  await page.evaluate(() => {
    window.__imgMetrics = async (rgbA, rgbB, alphaA, alphaB) => {
      const decode = (url) => new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const cv = document.createElement('canvas');
          cv.width = img.width;
          cv.height = img.height;
          const ctx = cv.getContext('2d');
          ctx.drawImage(img, 0, 0);
          resolve(ctx.getImageData(0, 0, img.width, img.height).data);
        };
        img.onerror = reject;
        img.src = url;
      });
      const [ra, rb, aa, ab] = await Promise.all([decode(rgbA), decode(rgbB), decode(alphaA), decode(alphaB)]);
      const n = ra.length / 4;
      const stats = (rgb, alp) => {
        let lumaSum = 0;
        let cloudCnt = 0;
        let maxRgb = 0;
        for (let i = 0; i < rgb.length; i += 4) {
          const r = rgb[i] / 255, g = rgb[i + 1] / 255, b = rgb[i + 2] / 255;
          const a = alp[i] / 255;
          lumaSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
          if (a >= 0.15) cloudCnt++;
          if (r > maxRgb) maxRgb = r;
          if (g > maxRgb) maxRgb = g;
          if (b > maxRgb) maxRgb = b;
        }
        return { meanLuma: lumaSum / n, cloudFrac: cloudCnt / n, maxRgb };
      };
      let rgbErr = 0;
      let alphaErr = 0;
      for (let i = 0; i < ra.length; i += 4) {
        rgbErr += (Math.abs(ra[i] - rb[i]) + Math.abs(ra[i + 1] - rb[i + 1]) + Math.abs(ra[i + 2] - rb[i + 2])) / (3 * 255);
        alphaErr += Math.abs(aa[i] - ab[i]) / 255;
      }
      return {
        legacyStats: stats(ra, aa),
        customStats: stats(rb, ab),
        rgbMae: rgbErr / n,
        alphaMae: alphaErr / n,
      };
    };
  });

  const rows = [];
  console.log(`\n[구름 엔진 A/B 비교] GPU=${gpuName} (${usedGpuMode}), SIZE=${W}x${H}, QUALITY=${QUALITY}, FRAMES=${FRAMES}\n`);
  console.log('프리셋'.padEnd(18) + ' | 직전(ms/f) | 이번(ms/f) | 배수   | 첫프레임(전/후) | 구름면적(전/후) | 밝기(전/후) | RGB MAE | Alpha MAE | GL오류');
  console.log('-'.repeat(130));

  // 직전 실행(같은 출력 폴더)을 기준으로 삼기 위해 먼저 옮겨 둡니다.
  let prevRows = {};
  try {
    const ps = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'summary.json'), 'utf8'));
    for (const r of ps.rows || []) prevRows[r.id] = r.custom;
  } catch { /* 첫 실행 */ }

  for (const preset of presets) {
    const jobC = JSON.parse(JSON.stringify(preset.job));
    jobC.options = { ...(jobC.options || {}), cloudEngine: 'custom' };
    const resC = await page.evaluate((j) => window.__job(j), jobC);

    // 직전 이미지 보존(`_legacy_` 이름은 리포트 호환용으로 남김) 후 이번 결과 기록
    const cur = (k) => path.join(OUT_DIR, `${preset.id}_custom_${k}.png`);
    const old = (k) => path.join(OUT_DIR, `${preset.id}_legacy_${k}.png`);
    const hadPrev = fs.existsSync(cur('rgb')) && fs.existsSync(cur('alpha')) && prevRows[preset.id];
    if (hadPrev) { fs.copyFileSync(cur('rgb'), old('rgb')); fs.copyFileSync(cur('alpha'), old('alpha')); }
    writeDataUrlPng(resC.rgb, cur('rgb'));
    writeDataUrlPng(resC.alpha, cur('alpha'));
    if (!hadPrev) { fs.copyFileSync(cur('rgb'), old('rgb')); fs.copyFileSync(cur('alpha'), old('alpha')); }
    const toUrl = (f) => 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');

    const metrics = await page.evaluate(
      ([ra, rb, aa, ab]) => window.__imgMetrics(ra, rb, aa, ab),
      [toUrl(old('rgb')), toUrl(cur('rgb')), toUrl(old('alpha')), toUrl(cur('alpha'))],
    );
    const pv = hadPrev ? prevRows[preset.id] : { warmMs: resC.warmMs, firstMs: resC.firstMs, glError: 0, waveInfo: resC.waveInfo, stats: metrics.legacyStats };

    const speedup = resC.warmMs > 0 ? pv.warmMs / resC.warmMs : 0;
    const row = {
      id: preset.id,
      label: preset.label,
      speedup,
      legacy: { warmMs: pv.warmMs, firstMs: pv.firstMs, glError: pv.glError || 0, waveInfo: pv.waveInfo, stats: metrics.legacyStats },
      custom: { warmMs: resC.warmMs, firstMs: resC.firstMs, glError: resC.glError, waveInfo: resC.waveInfo, stats: metrics.customStats },
      diff: { rgbMae: metrics.rgbMae, alphaMae: metrics.alphaMae },
    };
    rows.push(row);

    const firstStr = `${pv.firstMs.toFixed(0)}/${resC.firstMs.toFixed(0)}ms`;
    const areaStr = `${(row.legacy.stats.cloudFrac * 100).toFixed(0)}%/${(row.custom.stats.cloudFrac * 100).toFixed(0)}%`;
    const lumaStr = `${(row.legacy.stats.meanLuma * 100).toFixed(1)}%/${(row.custom.stats.meanLuma * 100).toFixed(1)}%`;
    console.log(
      preset.id.padEnd(18) +
      ` | ${pv.warmMs.toFixed(1).padStart(10)} | ${resC.warmMs.toFixed(1).padStart(10)} | ${(speedup.toFixed(2) + 'x').padStart(6)} | ${firstStr.padStart(15)} | ${areaStr.padStart(15)} | ${lumaStr.padStart(11)} | ${(metrics.rgbMae * 100).toFixed(1).padStart(6)}% | ${(metrics.alphaMae * 100).toFixed(1).padStart(8)}% | ${resC.glError}`,
    );
  }

  const meta = {
    gpu: gpuName,
    gpuMode: usedGpuMode,
    size: `${W}x${H}`,
    quality: QUALITY,
    res: RES,
    frames: FRAMES,
    generatedAt: new Date().toISOString(),
    consoleErrors: [...new Set(consoleErrs)].slice(0, 10),
  };

  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify({ meta, rows }, null, 2) + '\n');
  fs.writeFileSync(path.join(OUT_DIR, 'index.html'), buildHtml(meta, rows));

  if (consoleErrs.length) {
    console.log('\n[콘솔 오류]');
    for (const e of [...new Set(consoleErrs)].slice(0, 5)) console.log(' -', e);
  }
  console.log(`\n리포트 저장 완료: ${path.join(OUT_DIR, 'index.html')}`);

  await browser.close();
  server.close();

  const glFailed = rows.some((r) => r.custom.glError !== 0);
  process.exit(glFailed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
