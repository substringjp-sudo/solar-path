#!/usr/bin/env node
/**
 * verify-structure.js — 파일·폴더 구조, 파일 크기, 함수 크기·형태·위치 자동 검증 게이트.
 *
 * 기존에 큰 파일·함수는 `tools/audit/structure-budget.json`에 현재 크기로 래칫(ratchet) 동결해
 * 더 커지는 것(회귀)과 새 거대 파일/함수 생성을 즉시 차단합니다.
 *
 * 사용법:
 *   node tools/audit/verify-structure.js           # 검증 실행 (위반 시 exit 1)
 *   node tools/audit/verify-structure.js --record  # 현재 상태 기준으로 structure-budget.json 생성/갱신
 *   node tools/audit/verify-structure.js --ratchet # 줄어든 항목의 예산 상한만 자동으로 낮춤
 */
'use strict';

const fs = require('fs');
const path = require('path');
const ts = require(path.resolve(__dirname, '..', '..', 'node_modules', 'typescript'));

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'src');
const BUDGET_PATH = path.join(__dirname, 'structure-budget.json');

const ARGS = new Set(process.argv.slice(2));
const MODE_RECORD = ARGS.has('--record');
const MODE_RATCHET = ARGS.has('--ratchet');

// ── 기본 기준치 ─────────────────────────────────────────────────────────────
const LIMITS = {
  /** 일반 TS/TSX 파일 기본 줄 수 상한 */
  fileLines: 600,
  /** 최상위 함수·컴포넌트 기본 줄 수 상한 */
  funcLines: 200,
  /** 함수 매개변수 개수 상한 (초과 시 옵션 객체로 묶기 권장) */
  funcParams: 8,
  /** 제어문 블록 최대 중첩 깊이 상한 */
  funcNesting: 7,
};

const ALLOWED_SRC_DIRS = new Set([
  'assets',
  'components',
  'config',
  'engine',
  'hooks',
  'store',
  'theme',
  'utils',
  'widgets',
]);
const ALLOWED_SRC_ROOT_FILES = new Set(['App.tsx']);

const REACT_HOOK_RE = /^use[A-Z]/;
const PASCAL_RE = /^[A-Z][A-Za-z0-9_]*$/;
const BUILTIN_HOOKS = new Set([
  'useState', 'useEffect', 'useRef', 'useMemo', 'useCallback',
  'useContext', 'useReducer', 'useLayoutEffect', 'useImperativeHandle',
]);

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

function walkTs(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTs(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function layerOf(r) {
  if (r.startsWith('src/components/')) return 'components';
  if (r.startsWith('src/engine/')) return 'engine';
  if (r.startsWith('src/utils/')) return 'utils';
  if (r.startsWith('src/hooks/')) return 'hooks';
  if (r.startsWith('src/store/')) return 'store';
  if (r.startsWith('src/widgets/')) return 'widgets';
  if (r.startsWith('src/theme/')) return 'theme';
  if (r.startsWith('src/config/')) return 'config';
  if (r.startsWith('modules/')) return 'modules';
  return 'root';
}

function resolveImport(fromFile, spec, fileSet) {
  let base;
  if (spec.startsWith('.')) base = path.resolve(path.dirname(fromFile), spec);
  else if (spec.startsWith('@/')) base = path.join(SRC_DIR, spec.slice(2));
  else return null;
  const exts = ['.ts', '.tsx', '.js', '.jsx', '.json'];
  const cands = [base, ...exts.map((e) => base + e), ...exts.map((e) => path.join(base, 'index' + e))];
  for (const plat of ['.native', '.web', '.android', '.ios']) {
    for (const e of exts) cands.push(base + plat + e);
  }
  for (const c of cands) {
    if (fileSet.has(c)) return c;
  }
  return null;
}

/** React.memo / forwardRef 래퍼 안쪽의 실제 함수 노드를 꺼냄 */
function unwrapFunctionLike(expr) {
  if (!expr) return null;
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) return { fn: expr, wrappedComponent: false };
  if (ts.isCallExpression(expr)) {
    const callee = expr.expression.getText();
    if (/^(React\.)?(memo|forwardRef)$/.test(callee) && expr.arguments.length > 0) {
      const inner = unwrapFunctionLike(expr.arguments[0]);
      if (inner) return { fn: inner.fn, wrappedComponent: true };
    }
  }
  return null;
}

function isControlStatement(n) {
  return (
    ts.isIfStatement(n) ||
    ts.isForStatement(n) ||
    ts.isForInStatement(n) ||
    ts.isForOfStatement(n) ||
    ts.isWhileStatement(n) ||
    ts.isDoStatement(n) ||
    ts.isSwitchStatement(n) ||
    ts.isTryStatement(n)
  );
}

function analyzeFunctionBody(fnNode, sf) {
  let maxDepth = 0;
  let hasJsx = false;
  let callsHook = false;

  function visit(n, depth) {
    if (n !== fnNode && (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n))) {
      // 중첩 콜백 내부의 JSX/깊이는 별도 경계로 취급하되, JSX 반환 여부는 렌더링 함수 감지를 위해 1단계까지 확인
      if (ts.isJsxElement(n.body) || ts.isJsxSelfClosingElement(n.body) || ts.isJsxFragment(n.body)) {
        hasJsx = true;
      }
      return;
    }
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
      hasJsx = true;
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && BUILTIN_HOOKS.has(n.expression.text)) {
      callsHook = true;
    }
    const nextDepth = isControlStatement(n) ? depth + 1 : depth;
    if (nextDepth > maxDepth) maxDepth = nextDepth;
    ts.forEachChild(n, (c) => visit(c, nextDepth));
  }

  if (fnNode.body) visit(fnNode.body, 0);
  const startLine = sf.getLineAndCharacterOfPosition(fnNode.getStart(sf)).line + 1;
  const endLine = sf.getLineAndCharacterOfPosition(fnNode.end).line + 1;
  return {
    startLine,
    lines: endLine - startLine + 1,
    params: fnNode.parameters ? fnNode.parameters.length : 0,
    maxDepth,
    hasJsx,
    callsHook,
  };
}

// ── 1. 파일 수집 및 src 루트 구조 점검 ──────────────────────────────────────
const hardErrors = [];

for (const entry of fs.readdirSync(SRC_DIR, { withFileTypes: true })) {
  if (entry.name.startsWith('.')) continue;
  if (entry.isDirectory()) {
    if (!ALLOWED_SRC_DIRS.has(entry.name)) {
      hardErrors.push(`[폴더 구조] 허용되지 않은 src 하위 폴더: src/${entry.name}`);
    }
  } else if (!ALLOWED_SRC_ROOT_FILES.has(entry.name)) {
    hardErrors.push(`[폴더 구조] src 루트에 허용되지 않은 파일: src/${entry.name}`);
  }
}

const srcFiles = walkTs(SRC_DIR);
const modFiles = fs.existsSync(path.join(ROOT, 'modules')) ? walkTs(path.join(ROOT, 'modules')) : [];
const allFiles = [...srcFiles, ...modFiles];
const fileSet = new Set(allFiles);

// ── 2. 파일별 순회: import 그래프 · 크기 · 함수 분석 ───────────────────────
const edges = new Map();
const fileLinesOver = {};
const funcLinesOver = {};
const funcParamsOver = {};
const funcNestingOver = {};
const bareStoreCalls = [];
const layerViolations = [];
const placementViolations = [];
const shapeViolations = [];

let totalFuncs = 0;

for (const absPath of srcFiles) {
  const r = rel(absPath);
  const layer = layerOf(r);
  const text = fs.readFileSync(absPath, 'utf8');
  const lines = text.split('\n').length;

  // 2a. .tsx 위치 제한
  if (r.endsWith('.tsx') && layer !== 'components' && layer !== 'widgets' && r !== 'src/App.tsx') {
    placementViolations.push(`[파일 위치] .tsx 파일은 components/·widgets/에만 허용: ${r}`);
  }

  // 2b. 파일 줄 수
  if (lines > LIMITS.fileLines) {
    fileLinesOver[r] = lines;
  }

  // 2c. 통째 store 구독 체크
  const bareMatches = text.match(/useCelestialStore\(\s*\)/g);
  if (bareMatches && bareMatches.length > 0) {
    bareStoreCalls.push(`${r} (${bareMatches.length}건)`);
  }

  // 2d. AST 파싱
  const sf = ts.createSourceFile(
    r,
    text,
    ts.ScriptTarget.ESNext,
    true,
    r.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  const outEdges = new Set();
  edges.set(absPath, outEdges);

  for (const stmt of sf.statements) {
    // import/export 그래프 + 순수 계층 React 금지
    if (
      (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text;
      const tgt = resolveImport(absPath, spec, fileSet);
      if (tgt) {
        outEdges.add(tgt);
        const tgtLayer = layerOf(rel(tgt));
        const isReverse =
          (layer === 'utils' && (tgtLayer === 'components' || tgtLayer === 'hooks' || tgtLayer === 'store')) ||
          (layer === 'engine' && (tgtLayer === 'components' || tgtLayer === 'hooks' || tgtLayer === 'store')) ||
          (layer === 'theme' && tgtLayer === 'components');
        if (isReverse) {
          layerViolations.push(`[레이어 역방향] ${r} → ${rel(tgt)}`);
        }
      }
      if ((layer === 'utils' || layer === 'engine') && (spec === 'react' || spec === 'react-native')) {
        const isTypeOnly = ts.isImportDeclaration(stmt) && stmt.importClause && stmt.importClause.isTypeOnly;
        if (!isTypeOnly) {
          placementViolations.push(`[계층 순수성] ${layer}/ 에서 런타임 ${spec} import 금지: ${r}`);
        }
      }
    }

    // 최상위 함수·컴포넌트 분석
    const isExported = Boolean(stmt.modifiers && stmt.modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
    const foundFns = [];

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      foundFns.push({ name: stmt.name.text, fn: stmt, exported: isExported, wrappedComponent: false });
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const unwrapped = unwrapFunctionLike(decl.initializer);
        if (unwrapped) {
          foundFns.push({
            name: decl.name.text,
            fn: unwrapped.fn,
            exported: isExported,
            wrappedComponent: unwrapped.wrappedComponent,
          });
        }
      }
    }

    for (const item of foundFns) {
      totalFuncs++;
      const info = analyzeFunctionBody(item.fn, sf);
      const key = `${r}::${item.name}`;

      if (info.lines > LIMITS.funcLines) funcLinesOver[key] = info.lines;
      if (info.params > LIMITS.funcParams) funcParamsOver[key] = info.params;
      if (info.maxDepth > LIMITS.funcNesting) funcNestingOver[key] = info.maxDepth;

      // 함수 위치: export된 use* 훅은 utils/·engine/ 금지
      if (item.exported && REACT_HOOK_RE.test(item.name) && (layer === 'utils' || layer === 'engine')) {
        placementViolations.push(`[함수 위치] ${layer}/ 에 훅 export 금지: ${key}`);
      }

      // 함수 형태: 내장 React 훅 호출은 PascalCase 컴포넌트, memo/forwardRef, 또는 use* 훅 안에서만 허용
      const isHookOrComponent =
        REACT_HOOK_RE.test(item.name) ||
        PASCAL_RE.test(item.name) ||
        item.wrappedComponent ||
        info.hasJsx;
      if (info.callsHook && !isHookOrComponent) {
        shapeViolations.push(`[함수 형태] 일반 함수(${item.name}) 내부에서 React 훅 호출: ${r}:${info.startLine}`);
      }
    }
  }
}

// ── 3. 순환 import 검사 (Tarjan SCC) ────────────────────────────────────────
let sccIdx = 0;
const sccStack = [];
const onStack = new Set();
const ids = new Map();
const low = new Map();
const cycles = [];

function strongConnect(v) {
  ids.set(v, sccIdx);
  low.set(v, sccIdx);
  sccIdx++;
  sccStack.push(v);
  onStack.add(v);
  for (const w of edges.get(v) || []) {
    if (!ids.has(w)) {
      strongConnect(w);
      low.set(v, Math.min(low.get(v), low.get(w)));
    } else if (onStack.has(w)) {
      low.set(v, Math.min(low.get(v), ids.get(w)));
    }
  }
  if (low.get(v) === ids.get(v)) {
    const group = [];
    let w;
    do {
      w = sccStack.pop();
      onStack.delete(w);
      group.push(rel(w));
    } while (w !== v);
    if (group.length > 1) cycles.push(group);
  }
}
for (const f of srcFiles) if (!ids.has(f)) strongConnect(f);

// ── 4. 예산(Ratchet) 기록 또는 비교 ────────────────────────────────────────
const sortObj = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

const allLegacyCandidates = [
  ...bareStoreCalls.map((b) => `[스토어 형태] 선택자 없는 useCelestialStore() 통째 구독 금지: ${b}`),
  ...placementViolations,
];

const currentBudget = {
  limits: LIMITS,
  fileLines: sortObj(fileLinesOver),
  funcLines: sortObj(funcLinesOver),
  funcParams: sortObj(funcParamsOver),
  funcNesting: sortObj(funcNestingOver),
  legacyViolations: sortObj(Object.fromEntries(allLegacyCandidates.map((m) => [m, true]))),
};

if (MODE_RECORD) {
  fs.writeFileSync(BUDGET_PATH, JSON.stringify(currentBudget, null, 2) + '\n');
  console.log(
    `기준선 기록 완료 (${rel(BUDGET_PATH)}): ` +
    `파일>${LIMITS.fileLines}줄 ${Object.keys(fileLinesOver).length}개, ` +
    `함수>${LIMITS.funcLines}줄 ${Object.keys(funcLinesOver).length}개, ` +
    `매개변수>${LIMITS.funcParams} ${Object.keys(funcParamsOver).length}개, ` +
    `중첩>${LIMITS.funcNesting} ${Object.keys(funcNestingOver).length}개, ` +
    `기존 유예 ${allLegacyCandidates.length}건`,
  );
  process.exit(0);
}

const budget = fs.existsSync(BUDGET_PATH)
  ? JSON.parse(fs.readFileSync(BUDGET_PATH, 'utf8'))
  : { limits: LIMITS, fileLines: {}, funcLines: {}, funcParams: {}, funcNesting: {}, legacyViolations: {} };

const failures = [
  ...hardErrors,
  ...layerViolations,
  ...shapeViolations,
];

for (const c of cycles) {
  failures.push(`[순환 import] ${c.join(' ⇄ ')}`);
}
const legacyAllowed = budget.legacyViolations || {};
let legacyActive = 0;
for (const msg of allLegacyCandidates) {
  if (legacyAllowed[msg]) {
    legacyActive++;
    continue;
  }
  failures.push(msg);
}
const legacyCleaned = Object.keys(legacyAllowed).filter((k) => !allLegacyCandidates.includes(k)).length;

function checkRatchet(label, unit, currentMap, budgetMap, limit) {
  const ratcheted = {};
  let tightened = 0;
  for (const [k, cur] of Object.entries(currentMap)) {
    const allowed = budgetMap[k];
    if (allowed === undefined) {
      failures.push(`[${label} 초과] ${k}: ${cur}${unit} (기준 ${limit}${unit} 초과 — 새 파일/함수)`);
    } else if (cur > allowed) {
      failures.push(`[${label} 증가] ${k}: ${cur}${unit} > 동결 상한 ${allowed}${unit} (+${cur - allowed}${unit})`);
    } else {
      ratcheted[k] = cur;
      if (cur < allowed) tightened++;
    }
  }
  for (const k of Object.keys(budgetMap)) {
    if (!(k in currentMap)) tightened++;
  }
  return { ratcheted: sortObj(ratcheted), tightened };
}

const rFile = checkRatchet('파일 크기', '줄', fileLinesOver, budget.fileLines || {}, LIMITS.fileLines);
const rFunc = checkRatchet('함수 크기', '줄', funcLinesOver, budget.funcLines || {}, LIMITS.funcLines);
const rParams = checkRatchet('매개변수 수', '개', funcParamsOver, budget.funcParams || {}, LIMITS.funcParams);
const rNest = checkRatchet('중첩 깊이', '단계', funcNestingOver, budget.funcNesting || {}, LIMITS.funcNesting);

if (MODE_RATCHET && failures.length === 0) {
  const nextBudget = {
    limits: LIMITS,
    fileLines: rFile.ratcheted,
    funcLines: rFunc.ratcheted,
    funcParams: rParams.ratcheted,
    funcNesting: rNest.ratcheted,
    legacyViolations: sortObj(
      Object.fromEntries(Object.keys(legacyAllowed).filter((k) => allLegacyCandidates.includes(k)).map((k) => [k, true])),
    ),
  };
  fs.writeFileSync(BUDGET_PATH, JSON.stringify(nextBudget, null, 2) + '\n');
  console.log(`래칫 갱신 완료 — 상한 축소 ${rFile.tightened + rFunc.tightened + rParams.tightened + rNest.tightened + legacyCleaned}건`);
}

if (failures.length > 0) {
  console.log(`FAIL — 구조·크기·함수 검증 위반 ${failures.length}건:`);
  for (const f of failures.slice(0, 40)) console.log('  • ' + f);
  if (failures.length > 40) console.log(`  … 외 ${failures.length - 40}건`);
  process.exit(1);
}

const shrunk = rFile.tightened + rFunc.tightened + rParams.tightened + rNest.tightened + legacyCleaned;
console.log(
  `PASS — 파일 ${srcFiles.length}개 · 함수 ${totalFuncs}개 · 순환 0 · 역방향 0 · 신규 위반 0 (기존 유예 ${legacyActive}건)` +
  (shrunk > 0 ? ` [예산 축소 가능 ${shrunk}건: --ratchet]` : ''),
);
process.exit(0);
