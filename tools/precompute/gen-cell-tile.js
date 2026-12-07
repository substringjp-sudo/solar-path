// 세포·가장자리 잡음 타일(256²·RGBA)을 맥북에서 미리 계산해 base64 모듈로 저장합니다.
// 폰(Hermes)에서는 이 계산이 1.4초라 시작 로딩에 들어 있었습니다(2026-12-07 패치별 계측).
// 사용: node tools/precompute/gen-cell-tile.js   (입력이 없는 순수 함수라 한 번 만들면 끝. 생성기 매개변수를 바꾸면 다시 실행)
const fs = require('fs'), path = require('path'), Module = require('module');
const ts = require(path.join(__dirname, '../../node_modules/typescript'));
const origTs = Module._extensions['.ts'];
Module._extensions['.ts'] = (m, filename) => {
  const out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } });
  m._compile(out.outputText, filename);
};
const root = path.join(__dirname, '../../src');
const cells = require(path.join(root, 'components/VolumetricProbe/cloudCells.ts'));
const edge = require(path.join(root, 'components/VolumetricProbe/cloudEdge.ts'));
const edgeA = edge.makeEdgeNoiseData();
const data = cells.makeCellTileData();
for (let i = 0; i < edgeA.length; i++) data[i * 4 + 3] = edgeA[i];
const b64 = Buffer.from(data).toString('base64');
const dest = path.join(root, 'components/VolumetricProbe/cellTileData.ts');
fs.writeFileSync(dest, `// 자동 생성 — tools/precompute/gen-cell-tile.js. 직접 고치지 않음.\n// cloudCells.makeCellTileData() + cloudEdge.makeEdgeNoiseData() 결과(256×256 RGBA, ${data.length} 바이트)의 base64.\nexport const CELL_TILE_PX_PRECOMPUTED = ${cells.CELL_TILE_PX};\nexport const CELL_TILE_B64 = '${b64}';\n`);
console.log('wrote', dest, data.length, 'bytes', b64.length, 'chars');
