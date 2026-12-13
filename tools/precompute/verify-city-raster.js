// C++ city_raster_bake.h(fillCityShapesCpp)가 JS fillCityShapes(cityHeightRaster.ts)와 0 바이트 차이인지 맥북에서 비교.
// 입력: 실제 OpenFreeMap 타일 1장(강남, fixtures/city-raster) + 합성 다각형(구멍 · 창 밖 · 수평 변 · 큰 다각형).
// 사용: node tools/precompute/verify-city-raster.js
const fs = require('fs'), path = require('path'), Module = require('module'), cp = require('child_process'), os = require('os');
const ts = require(path.join(__dirname, '../../node_modules/typescript'));
Module._extensions['.ts'] = (m, filename) => {
  const out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } });
  m._compile(out.outputText, filename);
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'react-native' || request.startsWith('expo')) return { Platform: { OS: 'node' }, NativeModules: {}, requireOptionalNativeModule: () => null, Paths: {}, File: class {}, Directory: class {} };
  return origLoad.call(this, request, ...rest);
};
const root = path.join(__dirname, '../..');
const bin = path.join(os.tmpdir(), 'city_raster_main');
cp.execFileSync('clang++', ['-std=c++17', '-O2', '-fno-fast-math', '-ffp-contract=off', path.join(root, 'modules/native-bake/test/city_raster_main.cpp'), '-o', bin], { stdio: 'inherit' });

const cr = require(path.join(root, 'src/utils/buildings/cityHeightRaster.ts'));
const mvt = require(path.join(root, 'src/utils/buildings/mvtTiles.ts'));

function compare(name, px, shapes) {
  const polys = new Float32Array(shapes.polys), roads = new Float32Array(shapes.roads);
  const js = new Uint8Array(px * px * 4);
  for (let i = 3; i < js.length; i += 4) js[i] = 255;
  const t0 = Date.now();
  cr.fillCityShapes(px, polys, roads, js);
  const jsMs = Date.now() - t0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cityr-'));
  fs.writeFileSync(path.join(dir, 'p.f32'), Buffer.from(polys.buffer));
  fs.writeFileSync(path.join(dir, 'r.f32'), Buffer.from(roads.buffer));
  const cppMs = cp.execFileSync(bin, [String(px), path.join(dir, 'p.f32'), path.join(dir, 'r.f32'), path.join(dir, 'o.rgba')]).toString().trim();
  const cpp = fs.readFileSync(path.join(dir, 'o.rgba'));
  let diff = 0, filled = 0;
  for (let i = 0; i < js.length; i++) { if (js[i] !== cpp[i]) diff++; if ((i & 3) === 0 && js[i] > 0) filled++; }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`${diff === 0 ? 'PASS' : 'FAIL'}: ${name} — 다른 바이트 ${diff}/${js.length}, 건물 칸 ${filled}, JS ${jsMs}ms, C++ ${cppMs}ms`);
  return diff === 0 && filled > 0;
}

let ok = true;
// 1) 실제 타일(창 원점 13972, 6346 기준 (2,1) 자리)
const raw = new Uint8Array(fs.readFileSync(path.join(__dirname, 'fixtures/city-raster/13974_6347.pbf')));
const shapes = { polys: [], roads: [] };
cr.collectCityTile({ z: 14, x: 13974, y: 6347 }, mvt.decodeMvtTile(raw, new Set(['building', 'transportation'])), 13972, 6346, 7.58, shapes);
ok = compare('강남 실제 타일', cr.CITY_PX, shapes) && ok;
// 2) 합성: 구멍 있는 사각형, 창 밖으로 걸친 삼각형, 수평 변, 창 밖 전체, 큰 오목 다각형, 도로
const syn = { polys: [], roads: [] };
const poly = (val, rings) => { syn.polys.push(rings.length, val); for (const r of rings) { syn.polys.push(r.length / 2, ...r); } };
poly(40, [[10.3, 10.7, 90.2, 10.7, 90.2, 80.9, 10.3, 80.9], [30.5, 30.5, 60.1, 30.5, 60.1, 55.2, 30.5, 55.2]]);
poly(255, [[-20.5, 5.25, 50.75, -30.1, 70.3, 120.6]]);
poly(9, [[200, 200, 260.5, 200, 260.5, 200, 230.2, 260.9]]);
poly(80, [[-100, -100, -50, -100, -60, -40]]);
poly(120, [[300.1, 300.2, 500.7, 310.4, 410.3, 380.8, 495.9, 470.1, 305.5, 460.6, 380.25, 390.75]]);
syn.roads.push(3, 2.4, 5.5, 500.5, 300.25, 420.75, 511.5, 100.1);
syn.roads.push(2, 0.7, 100.5, 100.5, 100.5, 100.5);
ok = compare('합성 경계 사례', 512, syn) && ok;
console.log(ok ? '모두 통과' : '실패 있음');
process.exit(ok ? 0 : 1);
