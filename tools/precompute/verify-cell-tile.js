// 미리 계산한 세포 타일(cellTileData.ts)이 지금 생성기 결과와 바이트 단위로 같은지 확인.
const fs = require('fs'), path = require('path'), Module = require('module');
const ts = require(path.join(__dirname, '../../node_modules/typescript'));
Module._extensions['.ts'] = (m, filename) => {
  const out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } });
  m._compile(out.outputText, filename);
};
const root = path.join(__dirname, '../../src/components/VolumetricProbe');
const cells = require(path.join(root, 'cloudCells.ts'));
const edge = require(path.join(root, 'cloudEdge.ts'));
let t = Date.now();
const tex = cells.noiseTile();
const msPre = Date.now() - t;
const fresh = cells.makeCellTileData();
const ea = edge.makeEdgeNoiseData();
for (let i = 0; i < ea.length; i++) fresh[i * 4 + 3] = ea[i];
const got = tex.image.data;
let diff = 0;
for (let i = 0; i < fresh.length; i++) if (got[i] !== fresh[i]) diff++;
console.log(`미리 계산 불러오기 ${msPre}ms, 길이 ${got.length}/${fresh.length}, 다른 바이트 ${diff}`);
process.exit(diff === 0 && got.length === fresh.length ? 0 : 1);
