// C++ 판구름 원시장(stratiform.h)이 cloudGenus.stratiformField(JS)와 같은 float32 값을 내는지 맥북에서 비교.
// 사용: node tools/precompute/verify-stratiform.js
const fs = require('fs'), path = require('path'), Module = require('module'), cp = require('child_process'), os = require('os');
const ts = require(path.join(__dirname, '../../node_modules/typescript'));
Module._extensions['.ts'] = (m, filename) => {
  const out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } });
  m._compile(out.outputText, filename);
};
// 앱 전용 모듈(react-native · expo-*)은 이 비교에 필요 없으니 빈 객체로 대신.
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'react-native' || request.startsWith('expo')) return { Platform: { OS: 'node' }, NativeModules: {}, requireOptionalNativeModule: () => null };
  return origLoad.call(this, request, ...rest);
};
const root = path.join(__dirname, '../..');
const bin = path.join(os.tmpdir(), 'stratiform_main');
cp.execFileSync('clang++', ['-std=c++17', '-O3', '-fno-fast-math', '-ffp-contract=off', '-pthread', path.join(root, 'modules/native-bake/test/stratiform_main.cpp'), '-o', bin], { stdio: 'inherit' });
const g = require(path.join(root, 'src/components/VolumetricProbe/cloudGenus.ts'));
const cases = [
  { name: 'ns 약풍', S: 256, tileKm: 24, seed: 1234, o: { shearU: 4, shearV: 2, shearDzKm: 2, flowN: 0.01, windU: 10, windV: -5 } },
  { name: 'as 강풍 제트', S: 256, tileKm: 24, seed: 987654, o: { shearU: 60, shearV: -40, shearDzKm: 1.5, flowN: 0.012, windU: 80, windV: 30 } },
  { name: '기본값(옵션 없음)', S: 256, tileKm: 24, seed: 55, o: {} },
  { name: 'S=128 타일 12km', S: 128, tileKm: 12, seed: 77777, o: { shearU: 20, shearV: 20, windU: 25, windV: 5 } },
  { name: '큰 시드', S: 256, tileKm: 24, seed: 16777215 + 3 * 101, o: { shearU: 9, shearV: -30, shearDzKm: 3, flowN: 0.02, windU: -12, windV: 40 } },
];
let bad = 0;
for (const c of cases) {
  const L = { genus: 'ns', cover: 0.8, opts: c.o };
  let t = Date.now();
  const js = g.stratiformRawJs(c.S, c.tileKm, c.seed, L);
  const msJs = Date.now() - t;
  const out = path.join(os.tmpdir(), 'strat_out.bin');
  const o = c.o;
  cp.execFileSync(bin, [out, c.S, c.tileKm, c.seed, o.shearU ?? 0, o.shearV ?? 0, o.shearDzKm ?? 2, o.flowN ?? 0.01, o.windU ?? 0, o.windV ?? 0], { stdio: ['ignore', 'ignore', 'pipe'] });
  const buf = fs.readFileSync(out);
  const cpp = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  let diff = 0, maxd = 0;
  for (let i = 0; i < js.length; i++) { if (js[i] !== cpp[i]) { diff++; maxd = Math.max(maxd, Math.abs(js[i] - cpp[i])); } }
  console.log(`${c.name}: JS ${msJs}ms(node), 다른 칸 ${diff}/${js.length}, 최대 차이 ${maxd}`);
  if (diff) bad++;
}
const ciCases = [
  { name: 'ci 약풍·낮은 베일', S: 256, tileKm: 24, seed: 4242, o: { shearU: 12, shearV: 6, shearDzKm: 2, flowN: 0.01, windU: 18, windV: -8, flowVeil: 0.1 } },
  { name: 'ci 강풍 제트·중간 베일', S: 256, tileKm: 24, seed: 987654, o: { shearU: 60, shearV: -40, shearDzKm: 1.5, flowN: 0.012, windU: 80, windV: 30, flowVeil: 0.35 } },
  { name: 'ci 기본값(옵션 없음)', S: 256, tileKm: 24, seed: 55, o: {} },
  { name: 'ci 완전 베일(veil=1)', S: 256, tileKm: 24, seed: 31415, o: { shearU: -25, shearV: 45, windU: 40, windV: 20, flowVeil: 1.0 } },
];
for (const c of ciCases) {
  const L = { genus: 'ci', cover: 0.6, opts: c.o };
  let t = Date.now();
  const js = g.stratiformRawJs(c.S, c.tileKm, c.seed, L);
  const msJs = Date.now() - t;
  const out = path.join(os.tmpdir(), 'strat_out.bin');
  const o = c.o;
  cp.execFileSync(bin, ['ci', out, c.S, c.tileKm, c.seed, o.shearU ?? 0, o.shearV ?? 0, o.shearDzKm ?? 2, o.flowN ?? 0.01, o.windU ?? 0, o.windV ?? 0, o.windDeg ?? 30, o.flowVeil ?? 0.25], { stdio: ['ignore', 'ignore', 'pipe'] });
  const buf = fs.readFileSync(out);
  const cpp = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  let diff = 0, maxd = 0;
  for (let i = 0; i < js.length; i++) { if (js[i] !== cpp[i]) { diff++; maxd = Math.max(maxd, Math.abs(js[i] - cpp[i])); } }
  console.log(`${c.name}: JS ${msJs}ms(node), 다른 칸 ${diff}/${js.length}, 최대 차이 ${maxd}`);
  if (diff) bad++;
}
process.exit(bad ? 1 : 0);
