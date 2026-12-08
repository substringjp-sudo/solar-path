// C++ 캔버스 커널(canvas_bake.h, ARM NEON + parallelFor)이 JS 참조 구현과
// float32 / uint8 바이트 단위로 0 차이인지 맥북에서 검증.
// 사용: node tools/precompute/verify-canvas.js
const fs = require('fs');
const path = require('path');
const Module = require('module');
const cp = require('child_process');
const os = require('os');

const ts = require(path.join(__dirname, '../../node_modules/typescript'));
Module._extensions['.png'] = (m) => { m.exports = 0; };
Module._extensions['.jpg'] = (m) => { m.exports = 0; };
Module._extensions['.bin'] = (m) => { m.exports = 0; };
Module._extensions['.ts'] = (m, filename) => {
  const out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  m._compile(out.outputText, filename);
};

// 앱 전용 네이티브 모듈 스텁 (순수 JS 참조 함수만 로드).
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (
    request === 'react-native' ||
    request.startsWith('expo') ||
    request === '@shopify/react-native-skia'
  ) {
    return {
      Platform: { OS: 'node' },
      NativeModules: {},
      requireOptionalNativeModule: () => null,
      Skia: {},
      AlphaType: { Unpremul: 0, Opaque: 1 },
      ColorType: { RGBA_8888: 0 },
      BlendMode: { Lighten: 0 },
      ImageFormat: { JPEG: 0 },
      FilterMode: { Linear: 0 },
      MipmapMode: { None: 0 },
      TileMode: { Clamp: 0 },
      rect: (x, y, w, h) => ({ x, y, w, h }),
    };
  }
  return origLoad.call(this, request, ...rest);
};

const root = path.join(__dirname, '../..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-canvas-'));
const bin = path.join(tmpDir, 'canvas_main');

cp.execFileSync(
  'clang++',
  [
    '-std=c++17',
    '-O3',
    '-fno-fast-math',
    '-ffp-contract=off',
    '-pthread',
    path.join(root, 'modules/native-bake/test/canvas_main.cpp'),
    '-o',
    bin,
  ],
  { stdio: 'inherit' },
);

const infoStr = cp.execFileSync(bin, ['info'], { encoding: 'utf8' }).trim();
console.log(`[canvas_main] ${infoStr}`);

const fc = require(path.join(root, 'src/utils/photo/frameComposite.ts'));
const sc = require(path.join(root, 'src/components/SkyScene3D/SceneComposer.ts'));
const ctv = require(path.join(root, 'src/components/SkyScene3D/CloudTopView.ts'));
const csm = require(path.join(root, 'src/utils/weather/cloudShadowMap.ts'));
const skyCol = require(path.join(root, 'src/utils/weather/skyColumn.ts'));
const pp = require(path.join(root, 'src/utils/photo/photoPipeline.ts'));

function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function writeTmp(name, typed) {
  const p = path.join(tmpDir, name);
  fs.writeFileSync(p, Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength));
  return p;
}

function compareFloat32(name, jsArr, cppBuf, msJs) {
  const cppArr = new Float32Array(cppBuf.buffer, cppBuf.byteOffset, cppBuf.byteLength / 4);
  if (jsArr.length !== cppArr.length) {
    console.log(`FAIL ${name}: length mismatch JS=${jsArr.length} CPP=${cppArr.length}`);
    return 1;
  }
  const jsBytes = new Uint8Array(jsArr.buffer, jsArr.byteOffset, jsArr.byteLength);
  const cppBytes = new Uint8Array(cppArr.buffer, cppArr.byteOffset, cppArr.byteLength);
  let diffCells = 0;
  let diffBytes = 0;
  let maxDiff = 0;
  for (let i = 0; i < jsBytes.length; i++) {
    if (jsBytes[i] !== cppBytes[i]) diffBytes++;
  }
  for (let i = 0; i < jsArr.length; i++) {
    const a = jsArr[i], b = cppArr[i];
    if (Number.isNaN(a) && Number.isNaN(b)) continue;
    if (a !== b) {
      diffCells++;
      maxDiff = Math.max(maxDiff, Math.abs(a - b));
    }
  }
  const tag = diffCells === 0 && diffBytes === 0 ? 'PASS' : 'FAIL';
  console.log(`${tag} ${name}: JS ${msJs}ms, 다른 칸 ${diffCells}/${jsArr.length}, 다른 바이트 ${diffBytes}/${jsBytes.length}, 최대 차이 ${maxDiff}`);
  return diffCells === 0 && diffBytes === 0 ? 0 : 1;
}

function compareUint8(name, jsArr, cppBuf, msJs) {
  const cppArr = new Uint8Array(cppBuf.buffer, cppBuf.byteOffset, cppBuf.byteLength);
  if (jsArr.length !== cppArr.length) {
    console.log(`FAIL ${name}: length mismatch JS=${jsArr.length} CPP=${cppArr.length}`);
    return 1;
  }
  let diff = 0;
  let maxDiff = 0;
  for (let i = 0; i < jsArr.length; i++) {
    if (jsArr[i] !== cppArr[i]) {
      diff++;
      maxDiff = Math.max(maxDiff, Math.abs(jsArr[i] - cppArr[i]));
    }
  }
  const tag = diff === 0 ? 'PASS' : 'FAIL';
  console.log(`${tag} ${name}: JS ${msJs}ms, 다른 바이트 ${diff}/${jsArr.length}, 최대 차이 ${maxDiff}`);
  return diff === 0 ? 0 : 1;
}

let bad = 0;
const rng = mulberry32(20261208);

// ── 1. frameComposite: compositeFrameStepJs vs canvasCompositeFrameStep ──
{
  const cases = [
    { name: 'frameComposite average count=0 (odd 137x89)', n: 137 * 89, mode: 'average', count: 0 },
    { name: 'frameComposite average count=1 (137x89)', n: 137 * 89, mode: 'average', count: 1 },
    { name: 'frameComposite average count=7 (640x480)', n: 640 * 480, mode: 'average', count: 7 },
    { name: 'frameComposite lighten count=3 (321x199)', n: 321 * 199, mode: 'lighten', count: 3 },
  ];
  for (const c of cases) {
    const src = new Uint8Array(c.n * 4);
    for (let i = 0; i < src.length; i++) src[i] = Math.floor(rng() * 256);
    const acc = c.count > 0 ? new Float32Array(c.n * 4) : null;
    if (acc) for (let i = 0; i < acc.length; i++) acc[i] = rng() * 255;

    const t0 = Date.now();
    const jsOut = fc.compositeFrameStepJs(c.n, c.mode, c.count, acc, src);
    const msJs = Date.now() - t0;

    const srcP = writeTmp('fc_src.bin', src);
    const accP = acc ? writeTmp('fc_acc.bin', acc) : 'none';
    const outP = path.join(tmpDir, 'fc_out.bin');
    cp.execFileSync(bin, ['composite', outP, c.n, c.mode === 'lighten' ? 1 : 0, c.count, accP, srcP], { stdio: ['ignore', 'ignore', 'pipe'] });
    bad += compareFloat32(c.name, jsOut, fs.readFileSync(outP), msJs);
  }
}

// ── 2a. frameComposite: floatCanvasToRgba8Js vs canvasFloatToRgba8 ──
{
  const w = 257, h = 131;
  const acc = new Float32Array(w * h * 4);
  const edgeVals = [-5, -0.1, 0, 0.49, 0.5, 0.51, 127.5, 254.5, 255, 260];
  for (let i = 0; i < acc.length; i++) {
    acc[i] = i < edgeVals.length ? edgeVals[i] : rng() * 256 - 0.5;
  }
  const t0 = Date.now();
  const jsOut = fc.floatCanvasToRgba8Js(w, h, acc);
  const msJs = Date.now() - t0;
  const accP = writeTmp('f2u8_acc.bin', acc);
  const outP = path.join(tmpDir, 'f2u8_out.bin');
  cp.execFileSync(bin, ['f2u8', outP, w, h, accP], { stdio: ['ignore', 'ignore', 'pipe'] });
  bad += compareUint8('floatCanvasToRgba8 (257x131+경계값)', jsOut, fs.readFileSync(outP), msJs);
}

// ── 2b. SceneComposer: resolveAccumCanvasJs vs canvasResolveAccumF32 ──
{
  const cases = [
    { name: 'resolveAccum Asinh+fixedGround+dither (131x73)', w: 131, h: 73, enc: false, fix: true, gain: 2.4, asinhK: 10, lift: 0.08, dither: 1 },
    { name: 'resolveAccum ACES linear halfFloat (128x96)', w: 128, h: 96, enc: true, fix: false, gain: 1.6, asinhK: 0, lift: 0.03, dither: 1 },
    { name: 'resolveAccum Asinh no-dither (256x144)', w: 256, h: 144, enc: true, fix: true, gain: 3.1, asinhK: 14, lift: 0, dither: 0 },
  ];
  for (const c of cases) {
    const acc = new Float32Array(c.w * c.h * 4);
    const base = new Float32Array(c.w * c.h * 4);
    for (let i = 0; i < acc.length; i++) {
      acc[i] = (i % 4 === 3) ? 1 : rng() * 1.4 - 0.05;
      base[i] = (i % 4 === 3) ? (rng() > 0.5 ? 1 : 0) : rng();
    }
    const t0 = Date.now();
    const jsOut = sc.resolveAccumCanvasJs({
      w: c.w, h: c.h, encodeAccum: c.enc, useFixedGround: c.fix,
      gain: c.gain, asinhK: c.asinhK, shadowLift: c.lift, dither: c.dither,
      accumIn: acc, baseIn: c.fix ? base : null,
    });
    const msJs = Date.now() - t0;
    const accP = writeTmp('res_acc.bin', acc);
    const baseP = c.fix ? writeTmp('res_base.bin', base) : 'none';
    const outP = path.join(tmpDir, 'res_out.bin');
    cp.execFileSync(bin, [
      'resolve', outP, c.w, c.h, c.enc ? 1 : 0, c.fix ? 1 : 0,
      c.gain, c.asinhK, c.lift, c.dither, accP, baseP,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    bad += compareFloat32(c.name, jsOut, fs.readFileSync(outP), msJs);
  }
}

// ── 3. SceneComposer: composeSkyPostCanvasJs vs canvasSkyPostProcess ──
{
  const cases = [
    { name: 'skyPost full bloom+ray+sRGB+dither (131x73)', w: 131, h: 73, bw: 33, bh: 19, srgb: true, hasRay: true, bStr: 0.5, thr: 0.88, knee: 0.22, rStr: 0.35, dither: 1 },
    { name: 'skyPost bloom-only linear (256x144)', w: 256, h: 144, bw: 64, bh: 36, srgb: false, hasRay: false, bStr: 0.5, thr: 0.72, knee: 0.18, rStr: 0, dither: 0 },
    { name: 'skyPost ray-only bloomOff sRGB+dither (99x61)', w: 99, h: 61, bw: 25, bh: 15, srgb: true, hasRay: true, bStr: 0, thr: 0.88, knee: 0.22, rStr: 0.42, dither: 1 },
  ];
  for (const c of cases) {
    const scene = new Float32Array(c.w * c.h * 4);
    for (let i = 0; i < scene.length; i++) scene[i] = (i % 4 === 3) ? 1 : rng() * 1.35;
    const ray = c.hasRay ? new Float32Array(c.w * c.h) : null;
    if (ray) for (let i = 0; i < ray.length; i++) ray[i] = rng();
    const t0 = Date.now();
    const jsOut = sc.composeSkyPostCanvasJs({
      w: c.w, h: c.h, bloomW: c.bw, bloomH: c.bh, encodeSrgb: c.srgb,
      bloomStrength: c.bStr, threshold: c.thr, knee: c.knee, rayStrength: c.rStr, dither: c.dither,
      sceneIn: scene, rayIn: ray,
    });
    const msJs = Date.now() - t0;
    const scP = writeTmp('sp_scene.bin', scene);
    const rayP = ray ? writeTmp('sp_ray.bin', ray) : 'none';
    const outP = path.join(tmpDir, 'sp_out.bin');
    cp.execFileSync(bin, [
      'skypost', outP, c.w, c.h, c.bw, c.bh, c.srgb ? 1 : 0, c.hasRay ? 1 : 0,
      c.bStr, c.thr, c.knee, c.rStr, c.dither, scP, rayP,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    bad += compareFloat32(c.name, jsOut, fs.readFileSync(outP), msJs);
  }
}

// ── 4. CloudTopView: downsamplePremulRgba2x2Js vs canvasDownsamplePremul2x2 ──
{
  for (const size of [192, 67]) {
    const big = size * 2;
    const raw = new Uint8Array(big * big * 4);
    for (let i = 0; i < raw.length; i++) {
      // 투명(a=0)과 반투명·완전불투명 섞기
      raw[i] = (i % 4 === 3 && rng() < 0.15) ? 0 : Math.floor(rng() * 256);
    }
    const jsOut = new Uint8Array(size * size * 4);
    const t0 = Date.now();
    ctv.downsamplePremulRgba2x2Js(raw, jsOut, size);
    const msJs = Date.now() - t0;
    const rawP = writeTmp('ds_raw.bin', raw);
    const outP = path.join(tmpDir, 'ds_out.bin');
    cp.execFileSync(bin, ['ds2x2', outP, size, rawP], { stdio: ['ignore', 'ignore', 'pipe'] });
    bad += compareUint8(`downsamplePremul2x2 (size=${size})`, jsOut, fs.readFileSync(outP), msJs);
  }
}

// ── 5. cloudShadowMap: computeCloudShadowMapJs vs canvasCloudShadowMap ──
{
  const azSteps = 24;
  const elevs = skyCol.elevationGrid(8);
  const makeSamples = (layers) => {
    const out = [];
    for (const layer of layers) {
      for (let a = 0; a < azSteps; a++) {
        for (let e = 0; e < elevs.length; e++) {
          out.push({
            layer,
            azimuthDeg: (a * 360) / azSteps,
            elevationDeg: elevs[e],
            distanceKm: 10,
            cover: rng(),
            confidence: 1,
            precipMmH: 0,
            humidityPct: 60,
            lowPct: 50,
            highPct: 20,
          });
        }
      }
    }
    return out;
  };
  const cases = [
    { name: 'cloudShadow 낮 35° (px=96)', px: 96, halfM: 12000, alt: 35, az: 215, layers: ['low', 'mid', 'high'], tau: { low: 4.5, mid: 2.2, high: 0.7 } },
    { name: 'cloudShadow 노을 3.5° (px=96)', px: 96, halfM: 12000, alt: 3.5, az: 268, layers: ['low', 'mid', 'high'], tau: { low: 6.0, mid: 3.0, high: 1.2 } },
    { name: 'cloudShadow 밤 -2° (px=65)', px: 65, halfM: 12000, alt: -2.0, az: 310, layers: ['low', 'high'], tau: { low: 5.0, mid: 0.0, high: 1.0 } },
    { name: 'cloudShadow 중층없음 홀수 (px=65)', px: 65, halfM: 8000, alt: 14.2, az: 112.5, layers: ['low', 'high'], tau: { low: 3.8, mid: 1.5, high: 0.9 } },
  ];
  for (const c of cases) {
    const samples = makeSamples(c.layers);
    const input = { samples, azSteps, elevs, sunAltDeg: c.alt, sunAzDeg: c.az, tauFor: (l) => c.tau[l] };
    const t0 = Date.now();
    const jsRes = csm.computeCloudShadowMapJs(input, c.px, c.halfM);
    const msJs = Date.now() - t0;
    const packed = csm.packCloudShadowCovers(samples, azSteps, elevs.length);
    const elevP = writeTmp('sh_el.bin', Float64Array.from(elevs));
    const covP = writeTmp('sh_cv.bin', Float64Array.from(packed.covers));
    const outP = path.join(tmpDir, 'sh_out.bin');
    cp.execFileSync(bin, [
      'shadow', outP, c.px, azSteps, elevs.length,
      packed.hasLayer[0] ? 1 : 0, packed.hasLayer[1] ? 1 : 0, packed.hasLayer[2] ? 1 : 0,
      c.halfM, c.alt, c.az, c.tau.low, c.tau.mid, c.tau.high, elevP, covP,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    const rawBuf = fs.readFileSync(outP);
    const rgbaLen = c.px * c.px * 4;
    bad += compareUint8(`${c.name} [RGBA8]`, jsRes.rgba, rawBuf.subarray(0, rgbaLen), msJs);
    bad += compareFloat32(`${c.name} [relTrans f32]`, jsRes.relTrans, rawBuf.subarray(rgbaLen), msJs);
  }
}

// ── 6a. photoPipeline: rgbaToLumaFloat32Js vs canvasRgbaToLumaF32 ──
{
  for (const n of [64 * 64, 96 * 72, 1003, 512 * 512]) {
    const rgba = new Uint8Array(n * 4);
    for (let i = 0; i < rgba.length; i++) rgba[i] = Math.floor(rng() * 256);
    const t0 = Date.now();
    const jsOut = pp.rgbaToLumaFloat32Js(rgba, n);
    const msJs = Date.now() - t0;
    const inP = writeTmp('lm_in.bin', rgba);
    const outP = path.join(tmpDir, 'lm_out.bin');
    cp.execFileSync(bin, ['luma', outP, n, inP], { stdio: ['ignore', 'ignore', 'pipe'] });
    bad += compareFloat32(`rgbaToLumaF32 (n=${n})`, jsOut, fs.readFileSync(outP), msJs);
  }
}

// ── 6b. photoPipeline: packOpticalMasksJs vs canvasPackOpticalMasks ──
{
  const cases = [
    { name: 'packOpticalMasks 전체옵션 (48x36+NaN/Inf)', gw: 48, gh: 36, cols: 72, all: true },
    { name: 'packOpticalMasks 부분옵션 홀수 (67x51)', gw: 67, gh: 51, cols: 72, all: false },
  ];
  for (const c of cases) {
    const n = c.gw * c.gh;
    const horizonYNorm = new Float32Array(c.cols);
    for (let i = 0; i < c.cols; i++) horizonYNorm[i] = i % 17 === 0 ? NaN : 0.25 + rng() * 0.5;
    const gndGrid = new Float32Array(n);
    const cplGrid = c.all ? new Float32Array(n) : null;
    const dehazeEffT = c.all ? new Float32Array(n) : null;
    const ridgeBandIndex = c.all ? new Float32Array(n) : null;
    const ridgeEdgeStrength = c.all ? new Float32Array(n) : null;
    const lpWeightGrid = new Float32Array(n);
    const dollyUvOffset = c.all ? new Float32Array(n * 2) : null;
    const cocGrid = c.all ? new Float32Array(n) : null;
    const depthGrid = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      gndGrid[i] = rng() * 1.1 - 0.05;
      if (cplGrid) cplGrid[i] = rng();
      if (dehazeEffT) dehazeEffT[i] = 0.18 + rng() * 0.82;
      if (ridgeBandIndex) ridgeBandIndex[i] = rng() < 0.2 ? -1 : Math.floor(rng() * 5);
      if (ridgeEdgeStrength) ridgeEdgeStrength[i] = rng();
      lpWeightGrid[i] = rng();
      if (dollyUvOffset) { dollyUvOffset[i * 2] = (rng() - 0.5) * 0.6; dollyUvOffset[i * 2 + 1] = (rng() - 0.5) * 0.6; }
      if (cocGrid) cocGrid[i] = (rng() - 0.5) * 0.07;
      depthGrid[i] = rng() < 0.4 ? Infinity : 200 + rng() * 15000;
    }
    const t0 = Date.now();
    const jsRes = pp.packOpticalMasksJs({
      gridW: c.gw, gridH: c.gh, horizonYNorm, gndGrid,
      cplGrid, dehazeEffT, ridgeBandIndex, ridgeEdgeStrength,
      lpWeightGrid, dollyUvOffset, cocGrid, depthGrid,
    });
    const msJs = Date.now() - t0;

    let flags = 0;
    const grids = new Float32Array(n * 10);
    grids.set(gndGrid, 0);
    if (cplGrid) { flags |= 1; grids.set(cplGrid, n); }
    if (dehazeEffT) { flags |= 2; grids.set(dehazeEffT, n * 2); }
    if (ridgeBandIndex && ridgeEdgeStrength) { flags |= 4; grids.set(ridgeBandIndex, n * 3); grids.set(ridgeEdgeStrength, n * 4); }
    if (lpWeightGrid) { flags |= 8; grids.set(lpWeightGrid, n * 5); }
    if (dollyUvOffset) { flags |= 16; for (let i = 0; i < n; i++) { grids[n * 6 + i] = dollyUvOffset[i * 2]; grids[n * 7 + i] = dollyUvOffset[i * 2 + 1]; } }
    if (cocGrid) { flags |= 32; grids.set(cocGrid, n * 8); }
    if (depthGrid) { flags |= 64; grids.set(depthGrid, n * 9); }

    const hP = writeTmp('mk_h.bin', horizonYNorm);
    const gP = writeTmp('mk_g.bin', grids);
    const outP = path.join(tmpDir, 'mk_out.bin');
    cp.execFileSync(bin, ['masks', outP, c.gw, c.gh, c.cols, flags, hP, gP], { stdio: ['ignore', 'ignore', 'pipe'] });
    const rawBuf = fs.readFileSync(outP);
    const jsPacked = new Uint8Array(n * 12);
    jsPacked.set(jsRes.maskA, 0);
    jsPacked.set(jsRes.maskB, n * 4);
    jsPacked.set(jsRes.geom, n * 8);
    bad += compareUint8(c.name, jsPacked, rawBuf, msJs);
  }
}

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(bad === 0 ? '\n모두 통과 (0 바이트 차이)' : `\n실패 ${bad}건`);
process.exit(bad ? 1 : 0);
