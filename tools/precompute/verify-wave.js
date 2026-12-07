// C++ wave_bake.h (waveRaw) 가 cloudWave.ts/skyWorklet.ts JS 원시 파동 합성과 0 칸 차이인지 맥북에서 비교.
// 사용: node tools/precompute/verify-wave.js
const fs = require('fs'), path = require('path'), Module = require('module'), cp = require('child_process'), os = require('os');
const ts = require(path.join(__dirname, '../../node_modules/typescript'));
Module._extensions['.ts'] = (m, filename) => {
  const out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } });
  m._compile(out.outputText, filename);
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'react-native' || request.startsWith('expo')) return { Platform: { OS: 'node' }, NativeModules: {}, requireOptionalNativeModule: () => null };
  return origLoad.call(this, request, ...rest);
};
const root = path.join(__dirname, '../..');
const bin = path.join(os.tmpdir(), 'wave_main');
cp.execFileSync('clang++', ['-std=c++17', '-O3', '-fno-fast-math', '-ffp-contract=off', '-pthread', path.join(root, 'modules/native-bake/test/wave_main.cpp'), '-o', bin], { stdio: 'inherit' });

const cw = require(path.join(root, 'src/components/VolumetricProbe/cloudWave.ts'));

function packWaveInput(setup) {
  const { half, zb, zMin, zMax, nWarp, nAll, wKx, wKy, wKz, wPh, wAmp, wPhWarp, wEx, wEy, wEz } = setup;
  const arr = new Float64Array(4 + nWarp * 9 + (nAll - nWarp) * 5);
  let idx = 0;
  arr[idx++] = half; arr[idx++] = zb; arr[idx++] = zMin; arr[idx++] = zMax;
  for (let m = 0; m < nWarp; m++) {
    arr[idx++] = wKx[m]; arr[idx++] = wKy[m]; arr[idx++] = wKz[m];
    arr[idx++] = wPh[m]; arr[idx++] = wAmp[m];
    arr[idx++] = wPhWarp[m]; arr[idx++] = wEx[m]; arr[idx++] = wEy[m]; arr[idx++] = wEz[m];
  }
  for (let m = nWarp; m < nAll; m++) {
    arr[idx++] = wKx[m]; arr[idx++] = wKy[m]; arr[idx++] = wKz[m];
    arr[idx++] = wPh[m]; arr[idx++] = wAmp[m];
  }
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

// JS 참조 계산 (cloudWave.ts bakeWaveFieldSteps 내부 packed 생성과 동일)
function runJsRawWave(setup) {
  const { n, nz, half, zb, zMin, zMax, nWarp, nAll, wKx, wKy, wKz, wPh, wPhWarp, wEx, wEy, wEz, wAmp } = setup;
  const n2 = n * n;
  const packed = new Float32Array(n2 * (nz + 1));
  const spanXY = 2 * half, dx = spanXY / n, x0 = -half + 0.5 * dx, invN = 1 / n, invNz = 1 / nz, spanZ = zMax - zMin;
  const warpCosD = new Float64Array(nWarp), warpSinD = new Float64Array(nWarp);
  for (let m = 0; m < nWarp; m++) { const d = wKx[m] * dx; warpCosD[m] = Math.cos(d); warpSinD[m] = Math.sin(d); }
  const bigCosD = new Float64Array(nAll), bigSinD = new Float64Array(nAll);
  for (let m = 0; m < nAll; m++) { const d = wKx[m] * dx; bigCosD[m] = Math.cos(d); bigSinD[m] = Math.sin(d); }
  const wxRow = new Float64Array(n), wyRow = new Float64Array(n), wzRow = new Float64Array(n), fRow = new Float64Array(n);
  const evalRow = (y, z, dstOff) => {
    wxRow.fill(0); wyRow.fill(0); wzRow.fill(0);
    for (let m = 0; m < nWarp; m++) {
      const ang0 = wKx[m] * x0 + wKy[m] * y + wKz[m] * z + wPhWarp[m];
      let s = Math.sin(ang0), c = Math.cos(ang0);
      const cd = warpCosD[m], sd = warpSinD[m], ex = wEx[m], ey = wEy[m], ez = wEz[m];
      for (let ix = 0; ix < n; ix++) {
        wxRow[ix] += s * ex; wyRow[ix] += s * ey; wzRow[ix] += s * ez;
        const ns = s * cd + c * sd; c = c * cd - s * sd; s = ns;
      }
    }
    fRow.fill(0);
    for (let m = 0; m < nAll; m++) {
      const kx = wKx[m], ky = wKy[m], kz = wKz[m], amp = wAmp[m], cd = bigCosD[m], sd = bigSinD[m];
      const p0 = kx * x0 + ky * y + kz * z + wPh[m];
      let c = Math.cos(p0), s = Math.sin(p0);
      for (let ix = 0; ix < n; ix++) {
        const eps = kx * wxRow[ix] + ky * wyRow[ix] + kz * wzRow[ix], eps2 = eps * eps;
        fRow[ix] += amp * ((1 - 0.5 * eps2) * c - eps * (1 - 0.16666667 * eps2) * s);
        const nc = c * cd - s * sd; s = s * cd + c * sd; c = nc;
      }
    }
    for (let ix = 0; ix < n; ix++) packed[dstOff + ix] = fRow[ix];
  };
  for (let iy = 0; iy < n; iy++) evalRow(-half + (iy + 0.5) * invN * spanXY, zb, iy * n);
  for (let iz = 0; iz < nz; iz++) {
    const z = zMin + (iz + 0.5) * invNz * spanZ, sliceOff = n2 + iz * n2;
    for (let iy = 0; iy < n; iy++) evalRow(-half + (iy + 0.5) * invN * spanXY, z, sliceOff + iy * n);
  }
  return packed;
}

const waveCases = [
  {
    name: 'sc 층적운 (n=128, nz=32)',
    input: {
      seed: 1234, ziM: 1200, baseM: 1200, thickM: 900, cover: 0.65, chi: 0.35, nxy: 128, nz: 32, halfM: 12000,
      shearDeg: 250, shear: 0.008, N: 0.01, wStar: 1.5, vstretch: 1, warp: 0.3, spec: 0.85,
      profile: [{ zM: 1200, cover: 0.4 }, { zM: 1650, cover: 0.65 }, { zM: 2100, cover: 0.25 }],
    },
  },
  {
    name: 'cu 적운 (n=128, nz=48)',
    input: {
      seed: 5678, ziM: 1800, baseM: 900, thickM: 1800, cover: 0.45, chi: 0.85, nxy: 128, nz: 48, halfM: 12000,
      shearDeg: 110, shear: 0.004, N: 0.012, wStar: 2.2, vstretch: 1.4, warp: 0.4, spec: 0.65,
      profile: [{ zM: 900, cover: 0.35 }, { zM: 1800, cover: 0.45 }, { zM: 2700, cover: 0.15 }],
    },
  },
  {
    name: 'ac 고적운 (n=96, nz=24)',
    input: {
      seed: 9012, ziM: 1000, baseM: 4500, thickM: 700, cover: 0.52, chi: 0.2, nxy: 96, nz: 24, halfM: 12000,
      shearDeg: 310, shear: 0.014, N: 0.015, wStar: 1.1, vstretch: 0.8, warp: 0.25, spec: 1.0,
      profile: [{ zM: 4500, cover: 0.52 }, { zM: 5200, cover: 0.2 }],
    },
  },
];

let bad = 0;
for (const c of waveCases) {
  const setup = cw.buildWaveSetupForTest(c.input);
  const t0 = Date.now();
  const js = runJsRawWave(setup);
  const jsMs = Date.now() - t0;

  const inPath = path.join(os.tmpdir(), 'wave_in.bin');
  const outPath = path.join(os.tmpdir(), 'wave_out.bin');
  fs.writeFileSync(inPath, packWaveInput(setup));
  cp.execFileSync(bin, [
    inPath, outPath,
    String(setup.n), String(setup.nz), String(setup.nWarp), String(setup.nAll),
  ], { stdio: ['ignore', 'ignore', 'inherit'] });

  const buf = fs.readFileSync(outPath);
  const cpp = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  let diff = 0, maxd = 0;
  for (let i = 0; i < js.length; i++) {
    if (js[i] !== cpp[i]) { diff++; maxd = Math.max(maxd, Math.abs(js[i] - cpp[i])); }
  }
  console.log(`${c.name}: JS ${jsMs}ms(node), 다른 칸 ${diff}/${js.length}, 최대 차이 ${maxd}`);
  if (diff) bad++;
}
process.exit(bad ? 1 : 0);
