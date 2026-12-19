#!/usr/bin/env node
/**
 * extract-copy.js — 앱 전체 다국어 문구(i18n.ts + L3()) 자동 추출 및 출시 전 퇴고 감사 도구.
 *
 * 사용법:
 *   node tools/release/extract-copy.js            # 콘솔 요약 + docs/release/copy-audit-report.md 생성
 *   node tools/release/extract-copy.js --check    # 치명적 오류(누락·한글누출·구브랜드·개발자용어·플레이스홀더)만 검사 후 exit code 반환
 *   node tools/release/extract-copy.js --json     # JSON 카탈로그도 함께 출력(docs/release/copy-catalog.json)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const ts = require(path.resolve(__dirname, '..', '..', 'node_modules', 'typescript'));

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'src');
const OUT_DIR = path.join(ROOT, 'docs', 'release');
const ARGS = new Set(process.argv.slice(2));
const CHECK_ONLY = ARGS.has('--check');
const WRITE_JSON = ARGS.has('--json');

const HANGUL_RE = /[\uAC00-\uD7A3]/;
const OLD_BRAND_RE = /\bbeforeglow\b/i;
const DEV_JARGON_RE = /(굽기|구워|굽는|ベイク|\bbak(e|ing)\b|\bTODO\b|\bFIXME\b|\bTBD\b)/i;
const JA_GRAMMAR_RE = /(やり直しください|しください)/;
const PLACEHOLDER_RE = /\{[a-zA-Z0-9_]+\}|%[sdif]/g;

function rel(p) {
  return path.relative(ROOT, p).replace(/\\/g, '/');
}

function getStringText(node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function placeholders(str) {
  return (str.match(PLACEHOLDER_RE) || []).sort().join(',');
}

/** 1) src/utils/ui/i18n.ts 에서 ko/en/ja 키-값 추출 */
function parseI18n() {
  const file = path.join(SRC_DIR, 'utils', 'ui', 'i18n.ts');
  const code = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const maps = { ko: {}, en: {}, ja: {} };

  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'translations' &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      for (const prop of node.initializer.properties) {
        if (ts.isPropertyAssignment(prop) && ts.isObjectLiteralExpression(prop.initializer)) {
          const lang = prop.name.getText(sf).replace(/['"]/g, '');
          if (!maps[lang]) maps[lang] = {};
          for (const kv of prop.initializer.properties) {
            if (!ts.isPropertyAssignment(kv)) continue;
            const key = kv.name.getText(sf).replace(/['"]/g, '');
            const line = sf.getLineAndCharacterOfPosition(kv.getStart(sf)).line + 1;
            const text = getStringText(kv.initializer);
            maps[lang][key] = { text: text ?? kv.initializer.getText(sf), isLiteral: text !== null, line };
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);

  const entries = [];
  const allKeys = new Set([...Object.keys(maps.ko), ...Object.keys(maps.en), ...Object.keys(maps.ja)]);
  for (const key of allKeys) {
    entries.push({
      source: 'i18n',
      file: 'src/utils/ui/i18n.ts',
      line: maps.ko[key]?.line ?? maps.en[key]?.line ?? maps.ja[key]?.line ?? 1,
      key,
      ko: maps.ko[key]?.text ?? null,
      en: maps.en[key]?.text ?? null,
      ja: maps.ja[key]?.text ?? null,
      isLiteral: (maps.ko[key]?.isLiteral ?? true) && (maps.en[key]?.isLiteral ?? true) && (maps.ja[key]?.isLiteral ?? true),
    });
  }
  return { maps, entries };
}

/** 2) src/ 전체에서 L3(...) 호출 추출 (4인자 전역 L3 및 3인자 로컬 L3 클로저 지원) */
function parseL3Calls() {
  const entries = [];
  const malformed = [];

  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(ent.name)) continue;
      const code = fs.readFileSync(full, 'utf8');
      if (!code.includes('L3(')) continue;

      const sf = ts.createSourceFile(full, code, ts.ScriptTarget.Latest, true);
      const isDevOnlyFile = /DevTuning|DevPanel|__tests__/.test(full);

      function visit(node) {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'L3') {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          const args = node.arguments;
          const hasSpread = args.some((a) => ts.isSpreadElement(a));
          if (hasSpread) {
            // 튜플 전개 L3(lang, ...TUPLE) — 정적 문자열 검사는 튜플 정의에서 다룸
          } else if (args.length === 4 || args.length === 3) {
            const offset = args.length === 4 ? 1 : 0;
            const ko = getStringText(args[offset]);
            const en = getStringText(args[offset + 1]);
            const ja = getStringText(args[offset + 2]);
            entries.push({
              source: 'L3',
              file: rel(full),
              line,
              key: null,
              ko,
              en,
              ja,
              isDevOnly: isDevOnlyFile,
              rawKo: args[offset].getText(sf),
              rawEn: args[offset + 1].getText(sf),
              rawJa: args[offset + 2].getText(sf),
            });
          } else {
            malformed.push(`${rel(full)}:${line} — L3 인자 개수 이상 (${args.length}개)`);
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(sf);
    }
  }
  walk(SRC_DIR);
  return { entries, malformed };
}

/** 3) 추출된 전체 문구에 대해 출시 치명 오류(errors)와 퇴고 후보(warnings) 분류 */
function auditEntries(i18nEntries, l3Entries, malformed) {
  const errors = [...malformed];
  const warnings = [];

  for (const e of i18nEntries) {
    const loc = `${e.file}:${e.line} (${e.key})`;
    if (e.ko === null || e.en === null || e.ja === null) {
      errors.push(`[키 누락] ${loc} — ko=${e.ko !== null}, en=${e.en !== null}, ja=${e.ja !== null}`);
      continue;
    }
    if (HANGUL_RE.test(e.en)) errors.push(`[EN 한글 누출] ${loc}: ${e.en}`);
    if (HANGUL_RE.test(e.ja)) errors.push(`[JA 한글 누출] ${loc}: ${e.ja}`);
    if (OLD_BRAND_RE.test(`${e.ko} ${e.en} ${e.ja}`)) errors.push(`[구 브랜드명 Beforeglow] ${loc}`);
    if (placeholders(e.ko) !== placeholders(e.en) || placeholders(e.ko) !== placeholders(e.ja)) {
      errors.push(`[플레이스홀더 불일치] ${loc}: ko(${placeholders(e.ko)}) en(${placeholders(e.en)}) ja(${placeholders(e.ja)})`);
    }
    if (DEV_JARGON_RE.test(`${e.ko} ${e.en} ${e.ja}`) && !/debug|dev/i.test(e.key)) {
      warnings.push(`[개발자/전문 용어 후보] ${loc}: ${e.ko} / ${e.en} / ${e.ja}`);
    }
    if (JA_GRAMMAR_RE.test(e.ja)) {
      errors.push(`[JA 문법 오류] ${loc}: ${e.ja}`);
    }
  }

  for (const e of l3Entries) {
    const loc = `${e.file}:${e.line}`;
    if (e.en !== null && HANGUL_RE.test(e.en)) errors.push(`[EN 한글 누출] ${loc}: ${e.en}`);
    if (e.ja !== null && HANGUL_RE.test(e.ja)) errors.push(`[JA 한글 누출] ${loc}: ${e.ja}`);
    if (e.ja !== null && JA_GRAMMAR_RE.test(e.ja)) errors.push(`[JA 문법 오류] ${loc}: ${e.ja}`);

    const joined = `${e.ko ?? ''} ${e.en ?? ''} ${e.ja ?? ''}`;
    if (OLD_BRAND_RE.test(joined)) errors.push(`[구 브랜드명 Beforeglow] ${loc}: ${joined.slice(0, 90)}`);

    if (!e.isDevOnly && DEV_JARGON_RE.test(joined)) {
      errors.push(`[개발자 용어 노출] ${loc}: ${joined.slice(0, 90)}`);
    }

    // 한쪽만 빈 문자열(의도된 접미사 등일 수 있어 경고로 분류)
    const empties = [e.ko === '' ? 'ko' : null, e.en === '' ? 'en' : null, e.ja === '' ? 'ja' : null].filter(Boolean);
    if (empties.length > 0 && empties.length < 3) {
      warnings.push(`[일부 언어 빈 문자열(${empties.join(',')})] ${loc}: ko=${JSON.stringify(e.ko)} en=${JSON.stringify(e.en)} ja=${JSON.stringify(e.ja)}`);
    }

    // 짧은 UI 라벨인데 EN/JA가 극단적으로 긴 경우(버튼 줄바꿈·잘림 후보)
    if (e.ko && e.en && e.ko.length >= 2 && e.ko.length <= 6 && e.en.length > e.ko.length * 4.5 && e.en.length >= 18) {
      warnings.push(`[EN 길이 과다(잘림 후보)] ${loc}: "${e.ko}" → "${e.en}"`);
    }
    if (e.ko && e.ja && e.ko.length >= 2 && e.ko.length <= 6 && e.ja.length > e.ko.length * 3.5 && e.ja.length >= 14) {
      warnings.push(`[JA 길이 과다(잘림 후보)] ${loc}: "${e.ko}" → "${e.ja}"`);
    }

    // 동일 파일 외 ko와 en이 완전히 같은 긴 문장(번역 누락 의심 — 고유명사/숫자 제외)
    if (e.ko && e.en && e.ko === e.en && HANGUL_RE.test(e.ko)) {
      errors.push(`[EN 미번역] ${loc}: ${e.ko}`);
    }
  }

  return { errors, warnings };
}

function writeReport(i18nEntries, l3Entries, errors, warnings) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const mdPath = path.join(OUT_DIR, 'copy-audit-report.md');

  // 파일별 L3 개수 집계
  const byFile = new Map();
  for (const e of l3Entries) {
    byFile.set(e.file, (byFile.get(e.file) || 0) + 1);
  }
  const topFiles = [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);

  const lines = [
    '# ForeScape 다국어 문구 자동 퇴고 리포트',
    '',
    `- 생성 시각: ${new Date().toISOString()}`,
    `- \`i18n.ts\` 키: **${i18nEntries.length}개** (ko / en / ja)`,
    `- 인라인 \`L3()\` 호출: **${l3Entries.length}개**`,
    `- 치명 오류(출시 차단): **${errors.length}건**`,
    `- 퇴고 검토 후보(경고): **${warnings.length}건**`,
    '',
    '## 1. 치명 오류 (0건이어야 통과)',
    ...(errors.length ? errors.map((x) => `- ❌ ${x}`) : ['- ✅ 없음']),
    '',
    '## 2. 퇴고 검토 후보 (잘림·빈 문자열·전문 용어)',
    ...(warnings.length ? warnings.map((x) => `- ⚠️ ${x}`) : ['- ✅ 없음']),
    '',
    '## 3. 문구가 많은 주요 화면/모듈 Top 15',
    '| 파일 | L3 문구 수 |',
    '|---|---:|',
    ...topFiles.map(([f, n]) => `| \`${f}\` | ${n} |`),
    '',
  ];
  fs.writeFileSync(mdPath, lines.join('\n'), 'utf8');

  if (WRITE_JSON) {
    const jsonPath = path.join(OUT_DIR, 'copy-catalog.json');
    fs.writeFileSync(
      jsonPath,
      JSON.stringify({ generatedAt: new Date().toISOString(), i18n: i18nEntries, l3: l3Entries }, null, 2),
      'utf8',
    );
  }
  return mdPath;
}

function main() {
  const { entries: i18nEntries } = parseI18n();
  const { entries: l3Entries, malformed } = parseL3Calls();
  const { errors, warnings } = auditEntries(i18nEntries, l3Entries, malformed);

  if (!CHECK_ONLY) {
    const mdPath = writeReport(i18nEntries, l3Entries, errors, warnings);
    console.log(`리포트 생성: ${rel(mdPath)}`);
  }

  console.log(
    `[copy-audit] i18n=${i18nEntries.length} L3=${l3Entries.length} errors=${errors.length} warnings=${warnings.length}`,
  );
  if (errors.length) {
    errors.slice(0, 30).forEach((e) => console.log(`  FAIL: ${e}`));
  }
  if (!CHECK_ONLY && warnings.length) {
    console.log(`  (경고 상위 15건 — 전체는 docs/release/copy-audit-report.md 참고)`);
    warnings.slice(0, 15).forEach((w) => console.log(`  WARN: ${w}`));
  }
  process.exit(errors.length > 0 ? 1 : 0);
}

main();
