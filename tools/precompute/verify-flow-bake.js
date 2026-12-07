// C++ flow_bake.h (흐름핵 · 템플릿 · 합성 · 순위 · 번짐 · 통합 RGBA) 가 JS(cloudFlow + cloudGenus) 와 0 칸 차이인지 맥북에서 비교.
// 사용: node tools/precompute/verify-flow-bake.js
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
const bin = path.join(os.tmpdir(), 'flow_bake_main');
cp.execFileSync('clang++', ['-std=c++17', '-O3', '-fno-fast-math', '-ffp-contract=off', '-pthread', path.join(root, 'modules/native-bake/test/flow_bake_main.cpp'), '-o', bin], { stdio: 'inherit' });

const cf = require(path.join(root, 'src/components/VolumetricProbe/cloudFlow.ts'));
const cg = require(path.join(root, 'src/components/VolumetricProbe/cloudGenus.ts'));

const GENUS_IDX = { cu: 0, cg: 1, cb: 2, ci: 3, cs: 4, st: 5, as: 6, ns: 7, sc: 8, ac: 9, cbanvil: 10 };
let bad = 0;

function compareF32(name, jsArr, cppArr) {
  let diff = 0, maxd = 0;
  for (let i = 0; i < jsArr.length; i++) {
    if (jsArr[i] !== cppArr[i]) {
      diff++;
      maxd = Math.max(maxd, Math.abs(jsArr[i] - cppArr[i]));
    }
  }
  console.log(`${name}: 다른 칸 ${diff}/${jsArr.length}, 최대 차이 ${maxd}`);
  if (diff) bad++;
}

// 1. FlowCore cases (qMode 0, 1, 2, s90 gate)
const coreCases = [
  { name: 'flowCore qMode=0 n=64', p: { ...cf.FLOW_DEFAULTS, seed: 12345, n: 64, steps: 20, hours: 0.5, vrms: 2.2, windDeg: 245, aniso: 1.4, qMode: 0 }, tileKm: 24 },
  { name: 'flowCore qMode=1 n=64 qN=128', p: { ...cf.FLOW_DEFAULTS, seed: 54321, n: 64, steps: 16, hours: 0.45, vrms: 1.8, windDeg: 90, aniso: 2.1, qMode: 1, qN: 128, qH: 0.5 }, tileKm: 24 },
  { name: 'flowCore qMode=2 n=64 qN=128 spectralSigma', p: { ...cf.FLOW_DEFAULTS, seed: 99999, n: 64, steps: 14, hours: 0.4, vrms: 2.5, windDeg: 310, aniso: 1.2, qMode: 2, qN: 128, qH: 0.5, qC1: 0.12, qA: 0.6, qLog: 0.5, spectralSigmaKm: 0.8 }, tileKm: 24 },
  { name: 'flowCore qMode=0 n=64 s90 gate', p: { ...cf.FLOW_DEFAULTS, seed: 777, n: 64, steps: 20, hours: 0.5, vrms: 2.8, windDeg: 180, aniso: 1.8, s90: 2.2, hoursMin: 0.15, hoursMax: 1.0 }, tileKm: 24 },
];

for (const c of coreCases) {
  const p = c.p;
  const out = cf.newFlowCore(p.n, undefined, p.qMode ? (p.qN ?? 128) : p.n);
  const t0 = Date.now();
  const it = cf.flowCoreSteps(p, c.tileKm, out);
  while (!it.next().done) {}
  const jsMs = Date.now() - t0;

  const outPath = path.join(os.tmpdir(), 'fc_out.bin');
  const args = [
    'core', outPath,
    p.seed, p.n, p.steps, p.hours, p.vrms, p.specPow, p.kmax, p.psiEvery,
    p.windDeg, p.aniso, p.rollDeg ?? 0, p.qPow, p.kq, p.qCorr,
    p.qMode ?? 0, p.qN ?? 128, p.qH ?? 0.5, p.qC1 ?? 0.1, p.qA ?? 0.6, p.qLog ?? 0.5,
    p.s90 ?? 0, p.hoursMin ?? 0.25, p.hoursMax ?? 1.2, p.spectralSigmaKm ?? 0, c.tileKm,
  ].map(String);
  cp.execFileSync(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const buf = fs.readFileSync(outPath);
  const f32 = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  const n2 = p.n * p.n, qn2 = out.q0.length;
  compareF32(`${c.name} dx (${jsMs}ms)`, out.dx, f32.subarray(0, n2));
  compareF32(`${c.name} dy`, out.dy, f32.subarray(n2, 2 * n2));
  compareF32(`${c.name} z0n`, out.z0n, f32.subarray(2 * n2, 3 * n2));
  compareF32(`${c.name} q0`, out.q0, f32.subarray(3 * n2, 3 * n2 + qn2));
  const s90Cpp = f32[3 * n2 + qn2];
  if (Math.abs(out.s90 - s90Cpp) > 1e-5) {
    console.log(`${c.name} s90 mismatch: JS ${out.s90} vs C++ ${s90Cpp}`);
    bad++;
  }
}

// 2. 통합 weather RGBA 비교 (층 여러 조합 + 번짐 + plainCover + ci + as + sc + ac + cu)
function packWeatherInput(layers, S, tileKm, seed, plainCover, flow) {
  const scalars = new Float64Array(27 + 4 * 32);
  scalars[0] = tileKm;
  scalars[1] = seed;
  scalars[2] = flow ? 1 : 0;
  if (flow) {
    scalars[3] = flow.seed;
    scalars[4] = flow.n;
    scalars[5] = flow.steps;
    scalars[6] = flow.hours;
    scalars[7] = flow.vrms;
    scalars[8] = flow.specPow;
    scalars[9] = flow.kmax;
    scalars[10] = flow.psiEvery;
    scalars[11] = flow.windDeg;
    scalars[12] = flow.aniso;
    scalars[13] = flow.rollDeg ?? 0;
    scalars[14] = flow.qPow;
    scalars[15] = flow.kq;
    scalars[16] = flow.qCorr;
    scalars[17] = flow.qMode ?? 0;
    scalars[18] = flow.qN ?? 128;
    scalars[19] = flow.qH ?? 0.5;
    scalars[20] = flow.qC1 ?? 0.1;
    scalars[21] = flow.qA ?? 0.6;
    scalars[22] = flow.qLog ?? 0.5;
    scalars[23] = flow.s90 ?? 0;
    scalars[24] = flow.hoursMin ?? 0.25;
    scalars[25] = flow.hoursMax ?? 1.2;
    scalars[26] = flow.spectralSigmaKm ?? 0;
  }
  const fp = (L, key) => L.opts?.[key] ?? cf.GENUS_FLOW[L.genus]?.[key];
  const param = (L, key) => L.opts?.[key] ?? cg.GENUS[L.genus][key];
  for (let k = 0; k < 4; k++) {
    const off = 27 + k * 32;
    const L = layers[k] ?? null;
    scalars[off + 3] = plainCover[k] ?? 0;
    scalars[off + 5] = L ? 1 : 0;
    if (!L || !(L.cover > 0)) continue;
    const useFlow = !!flow && (fp(L, 'flow') ?? 0) > 0;
    const laminar = useFlow && (fp(L, 'flowLaminar') ?? 0) > 0;
    const isSkel = !!(L.opts?.skeleton && (L.genus === 'cu' || L.genus === 'cg'));
    const mode = isSkel ? 4 : (laminar ? (L.genus === 'ci' ? 2 : 1) : (useFlow ? 3 : 4));
    const o = L.opts ?? {};
    const tGenus = o.tileGenus ?? L.genus;
    const lseed = o.seed ?? (seed + k * 1000);
    const tSeed = ((lseed % 4) + 4) % 4;
    const w = cf.flowLayerWeightsOf(o, L.genus, tileKm, 0, o.shearDzKm ?? 2);
    scalars[off + 0] = mode;
    scalars[off + 1] = GENUS_IDX[tGenus] ?? 0;
    scalars[off + 2] = L.cover;
    scalars[off + 4] = useFlow ? 1 : 0;
    scalars[off + 6] = lseed;
    scalars[off + 7] = tSeed;
    scalars[off + 8] = fp(L, 'flowSeed') ?? seed;
    scalars[off + 9] = o.shearU ?? 0;
    scalars[off + 10] = o.shearV ?? 0;
    scalars[off + 11] = o.shearDzKm ?? 2;
    scalars[off + 12] = o.flowN ?? 0.01;
    scalars[off + 13] = o.windU ?? 0;
    scalars[off + 14] = o.windV ?? 0;
    scalars[off + 15] = param(L, 'windDeg') ?? 30;
    scalars[off + 16] = fp(L, 'flowVeil') ?? 0.25;
    scalars[off + 17] = Math.max(64, Math.round(fp(L, 'flowTemplateRes') ?? 128));
    scalars[off + 18] = w.wQ;
    scalars[off + 19] = w.wZ;
    scalars[off + 20] = w.wT;
    scalars[off + 21] = w.wW;
    scalars[off + 22] = w.lag;
    scalars[off + 23] = w.disp ?? 1;
    scalars[off + 24] = w.waveK[0];
    scalars[off + 25] = w.waveK[1];
    scalars[off + 26] = w.wavePhase;
    scalars[off + 27] = fp(L, 'flowDPow') ?? cf.FLOW_D_POW;
    scalars[off + 28] = param(L, 'domePow');
    scalars[off + 29] = param(L, 'topQuantile') ?? 0.997;
    scalars[off + 30] = param(L, 'absolute') ? 1 : 0;
    scalars[off + 31] = (L.genus === 'ci' || L.genus === 'cs') ? 1 : 0;
  }
  return Buffer.from(scalars.buffer, scalars.byteOffset, scalars.byteLength);
}

const weatherCases = [
  {
    name: '4층 복합(sc + ac + ci + plain)',
    S: 256, tileKm: 24, seed: 7, plain: [0, 0, 0, 0.35],
    layers: [
      { genus: 'sc', cover: 0.62, opts: { flowSeed: 5511, windU: 22, windV: -12, shearU: 8, shearV: 4 } },
      { genus: 'ac', cover: 0.45, opts: { flowSeed: 5511, windU: 40, windV: 10, shearU: 15, shearV: -10 } },
      { genus: 'ci', cover: 0.55, opts: { flowSeed: 5511, windU: 80, windV: 25, shearU: 45, shearV: -20, flowVeil: 0.2 } },
      null,
    ],
    flow: { ...cf.FLOW_DEFAULTS, seed: 5511, windDeg: 290, aniso: 1.4 },
  },
  {
    name: '고운량 번짐(cu 0.85 + ns 0.9 + cg 0.78)',
    S: 256, tileKm: 24, seed: 9, plain: [],
    layers: [
      { genus: 'cu', cover: 0.85, opts: { flowSeed: 8822, windU: 12, windV: 8 } },
      { genus: 'ns', cover: 0.9, opts: { flowSeed: 8822, windU: 30, windV: -15, shearU: 25, shearV: 5 } },
      { genus: 'cg', cover: 0.78, opts: { flowSeed: 8822, windU: 16, windV: -6 } },
      { genus: 'as', cover: 1.0, opts: { flowSeed: 8822, windU: 55, windV: 20, shearU: 35, shearV: -12 } },
    ],
    flow: { ...cf.FLOW_DEFAULTS, seed: 8822, qMode: 1, qN: 128, s90: 2.0 },
  },
];

for (const wc of weatherCases) {
  const t0 = Date.now();
  const tex = cg.makeGenusWeather(wc.layers, wc.S, wc.tileKm, wc.seed, wc.plain, wc.flow);
  const jsMs = Date.now() - t0;
  const jsBytes = tex.image.data;

  const inPath = path.join(os.tmpdir(), 'wb_in.bin');
  const outPath = path.join(os.tmpdir(), 'wb_out.bin');
  fs.writeFileSync(inPath, packWeatherInput(wc.layers, wc.S, wc.tileKm, wc.seed, wc.plain, wc.flow));
  cp.execFileSync(bin, ['weather', outPath, inPath, String(wc.S)], { stdio: ['ignore', 'ignore', 'pipe'] });
  const buf = fs.readFileSync(outPath);
  const len = wc.S * wc.S * 4;
  const cppBytes = new Uint8Array(buf.buffer, buf.byteOffset, len);
  const mask = buf[len];

  let diff = 0, maxd = 0;
  for (let i = 0; i < len; i++) {
    if (jsBytes[i] !== cppBytes[i]) {
      diff++;
      maxd = Math.max(maxd, Math.abs(jsBytes[i] - cppBytes[i]));
    }
  }
  console.log(`${wc.name} (mask=${mask.toString(2)}, JS ${jsMs}ms): 다른 바이트 ${diff}/${len}, 최대 차이 ${maxd}`);
  if (diff || mask !== 15) bad++;
}

process.exit(bad ? 1 : 0);
