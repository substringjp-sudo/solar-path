// 읽기 전용 구조 점검 스크립트(docs/wiki/structure-audit.md). 산출물 폴더: $AUDIT_OUT 또는 <임시폴더>/solar-audit
const OUT = process.env.AUDIT_OUT || require('path').join(require('os').tmpdir(), 'solar-audit');
require('fs').mkdirSync(OUT, { recursive: true });
const ts = require(require('path').resolve(__dirname, '..', '..', 'node_modules', 'typescript')); const fs = require('fs');
const R = require('path').resolve(__dirname, '..', '..') + '/';
const targets = [['src/engine/volumetric/volumetricScene.ts', 'createVolumetricScene'], ['src/components/AstroCamera/SunCamera.tsx', 'SunCamera'], ['src/components/SkyScreen/SkyScreen.tsx', 'SkyScreen'], ['src/engine/scene/SceneComposer.ts', 'createSceneComposer'], ['src/hooks/useCelestialApp.ts', 'useCelestialApp'], ['src/engine/volumetric/liveScene.ts', 'buildLiveSceneImpl'], ['src/components/SkyScene3D/SkyScene3D.tsx', 'SkyScene3D']];
for (const [f, name] of targets) {
  const text = fs.readFileSync(R + f, 'utf8'); const sf = ts.createSourceFile(f, text, ts.ScriptTarget.ESNext, true, f.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let fn = null;
  (function v(n) { if (fn) return; if (ts.isFunctionDeclaration(n) && n.name && n.name.text === name) fn = n; else if (ts.isVariableDeclaration(n) && n.name.getText(sf) === name && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) fn = n.initializer; else if (ts.isVariableDeclaration(n) && n.name.getText(sf) === name && n.initializer && ts.isCallExpression(n.initializer)) { const a = n.initializer.arguments.find(x => ts.isArrowFunction(x) || ts.isFunctionExpression(x)); if (a) fn = a; } ts.forEachChild(n, v); })(sf);
  if (!fn) { console.log(f, name, '(함수 못 찾음)'); continue; }
  const body = fn.body; let letN = 0, constN = 0, inner = 0, effects = 0, hooks = 0, refs = 0, states = 0; let maxDepth = 0;
  (function v(n, d) { maxDepth = Math.max(maxDepth, d);
    if (ts.isVariableDeclarationList(n)) { const k = n.flags & ts.NodeFlags.Let ? 'let' : n.flags & ts.NodeFlags.Const ? 'const' : 'var'; if (n.parent && n.parent.parent === body) { if (k === 'let') letN += n.declarations.length; else constN += n.declarations.length; } }
    if ((ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && n !== fn) { if (n.parent && (n.parent.parent === body || n.parent === body)) inner++; }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) { const id = n.expression.text; if (id === 'useEffect') effects++; if (id === 'useRef') refs++; if (id === 'useState') states++; if (/^use[A-Z]/.test(id)) hooks++; }
    ts.forEachChild(n, c => v(c, d + 1)); })(body, 0);
  // 반환 객체 멤버 수
  let ret = 0; for (const s of body.statements || []) if (ts.isReturnStatement(s) && s.expression && ts.isObjectLiteralExpression(s.expression)) ret = s.expression.properties.length;
  console.log(f.split('/').pop().padEnd(22), name.padEnd(22), '줄', String((fn.getEnd() && sf.getLineAndCharacterOfPosition(fn.getEnd()).line - sf.getLineAndCharacterOfPosition(fn.getStart(sf)).line + 1)).padStart(5), '| 최상위 let', String(letN).padStart(3), 'const', String(constN).padStart(3), '내부함수', String(inner).padStart(3), '| 훅', hooks, '(state', states, 'ref', refs, 'effect', effects + ')', '| 반환 객체 멤버', ret, '| 최대 중첩', maxDepth);
}
