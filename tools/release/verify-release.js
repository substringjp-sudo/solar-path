#!/usr/bin/env node
/**
 * verify-release.js — 스토어 출시 전 원스톱 자동 검증 게이트 (`npm run verify:release`).
 *
 * 검사 단계:
 *   1. TypeScript 타입 검사 (`tsc --noEmit`)
 *   2. Expo 환경 진단 (`npx expo-doctor`) — peer dependency 누락은 FAIL, 패치 버전 차이는 WARN
 *   3. 다국어·문구 무결성 (`tools/release/extract-copy.js --check`)
 *   4. 하드코딩 한국어 UI(JSX/Alert) 누출 검사
 *   5. Android 권한·매니페스트 정책 점검 (`SYSTEM_ALERT_WINDOW`, `RECORD_AUDIO`, `READ_MEDIA_*` 등)
 *   6. 릴리즈 위생·보안 스캔 (`DEV_PANEL_ENABLED`, unguarded `console.log`, 하드코딩 시크릿, Sentry DSN)
 *   7. 정적 `require()` 에셋 무결성 및 `assets/` 용량 점검
 *   8. 웹 정책 문서(`public/privacy.html`, `public/delete-account.html`) 정합성 점검
 *   9. Android Gradle 릴리즈 최적화(R8 minify/shrink, 64-bit ABI) 점검
 *  10. (선택 `--bundle`) Android 릴리즈 JS 번들 생성 검증 (`expo export:embed --dev false`)
 *
 * 사용법:
 *   node tools/release/verify-release.js            # 빠른 정적 출시 게이트 (~10초)
 *   node tools/release/verify-release.js --bundle   # Android 릴리즈 번들 생성까지 포함 (~40초)
 */
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ts = require(path.resolve(__dirname, '..', '..', 'node_modules', 'typescript'));

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'src');
const ARGS = new Set(process.argv.slice(2));
const WITH_BUNDLE = ARGS.has('--bundle');

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

function walkFiles(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, predicate, out);
    else if (predicate(full)) out.push(full);
  }
  return out;
}

/** 1. TypeScript */
function checkTsc() {
  const r = spawnSync('npx', ['tsc', '--noEmit', '-p', '.'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status === 0) return { status: 'PASS', detail: '타입 오류 0건' };
  const out = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split('\n').slice(0, 12);
  return { status: 'FAIL', detail: 'TypeScript 컴파일 오류', lines: out };
}

/** 2. Expo Doctor */
function checkExpoDoctor() {
  const r = spawnSync('npx', ['expo-doctor'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  if (r.status === 0) return { status: 'PASS', detail: '모든 Expo 검사 통과' };

  const missingPeer = /Missing peer dependency:/i.test(text);
  const failedChecks = text
    .split('\n')
    .filter((l) => l.includes('✖') || /Missing peer dependency:|out of date/i.test(l))
    .map((l) => l.trim());

  if (missingPeer) {
    return { status: 'FAIL', detail: '필수 peer dependency 누락', lines: failedChecks };
  }
  // 패치 버전 불일치만 있으면 WARN (출시 전 검토 권장, 강제 차단 X)
  const onlyVersionMismatch = failedChecks.every(
    (l) => /match versions|out of date/i.test(l),
  );
  return {
    status: onlyVersionMismatch ? 'WARN' : 'FAIL',
    detail: onlyVersionMismatch ? 'SDK 패치 버전 차이(기능 정상, 업그레이드 검토)' : 'expo-doctor 오류',
    lines: failedChecks.slice(0, 12),
  };
}

/** 3. 다국어·문구 무결성 */
function checkCopy() {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'extract-copy.js'), '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const lines = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split('\n').filter(Boolean);
  const summary = lines[0] || '';
  if (r.status === 0) return { status: 'PASS', detail: summary };
  return { status: 'FAIL', detail: summary, lines: lines.slice(1, 20) };
}

/** 4. 하드코딩 한국어 JSX / 미번역 Alert 스캔 */
function checkHardcodedKorean() {
  const hangulRe = /[\uAC00-\uD7A3]/;
  const hits = [];
  const files = walkFiles(SRC_DIR, (p) => /\.(ts|tsx)$/.test(p) && !/DevTuning|DevPanel|__tests__/.test(p));

  for (const file of files) {
    const code = fs.readFileSync(file, 'utf8');
    const isTsx = file.endsWith('.tsx');
    if (!isTsx && !code.includes('Alert.alert')) continue;
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const fn = node.expression.getText(sf);
        if (fn === 'L3' || fn.startsWith('perf') || fn.startsWith('console.')) return;
        if (fn === 'Alert.alert') {
          for (const a of node.arguments.slice(0, 2)) {
            if (ts.isStringLiteral(a) && a.text.trim().length >= 3) {
              const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
              hits.push(`${rel(file)}:${line} [미번역 Alert]: ${a.text.slice(0, 60)}`);
            }
          }
        }
      }
      if (!isTsx) { ts.forEachChild(node, visit); return; }
      if ((ts.isBinaryExpression(node) || ts.isConditionalExpression(node)) && /language\s*===|lang\s*===/.test(node.getText(sf))) {
        return;
      }
      if (ts.isJsxText(node)) {
        const txt = node.getText(sf).trim();
        if (hangulRe.test(txt)) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          hits.push(`${rel(file)}:${line} [JSX]: ${txt.slice(0, 60)}`);
        }
      } else if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer)) {
        const prop = node.name.getText(sf);
        if (['accessibilityLabel', 'accessibilityHint', 'placeholder', 'title', 'label'].includes(prop) && hangulRe.test(node.initializer.text)) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          hits.push(`${rel(file)}:${line} [prop:${prop}]: ${node.initializer.text.slice(0, 60)}`);
        }
      } else if (ts.isJsxExpression(node) && node.expression && (ts.isStringLiteral(node.expression) || ts.isNoSubstitutionTemplateLiteral(node.expression))) {
        if (hangulRe.test(node.expression.text)) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          hits.push(`${rel(file)}:${line} [JSXExpr]: ${node.expression.text.slice(0, 60)}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  if (hits.length === 0) return { status: 'PASS', detail: `UI TSX ${files.length}개 파일 한글 하드코딩 0건` };
  return { status: 'FAIL', detail: `하드코딩 한국어 ${hits.length}건`, lines: hits.slice(0, 20) };
}

/** 5. Android 권한·매니페스트 정책 점검 */
function checkAndroidPermissions() {
  const manifestPath = path.join(ROOT, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  const forbidden = [
    'android.permission.SYSTEM_ALERT_WINDOW',
    'android.permission.RECORD_AUDIO',
    'android.permission.READ_MEDIA_IMAGES',
    'android.permission.READ_MEDIA_VIDEO',
    'android.permission.READ_MEDIA_AUDIO',
    'android.permission.ACTIVITY_RECOGNITION',
    'android.permission.ACCESS_BACKGROUND_LOCATION',
  ];
  const issues = [];

  if (fs.existsSync(manifestPath)) {
    const xml = fs.readFileSync(manifestPath, 'utf8');
    const permLines = xml.split('\n').filter((l) => l.includes('<uses-permission'));
    for (const perm of forbidden) {
      const bad = permLines.find((l) => l.includes(perm) && !l.includes('tools:node="remove"'));
      if (bad) issues.push(`AndroidManifest.xml 에 민감/미사용 권한 잔존: ${perm}`);
    }
  }

  const appCfg = fs.readFileSync(path.join(ROOT, 'app.config.js'), 'utf8');
  if (!appCfg.includes('SYSTEM_ALERT_WINDOW')) {
    issues.push('app.config.js 에 SYSTEM_ALERT_WINDOW 제거 플러그인 누락');
  }
  if (!appCfg.includes('"expo-asset"') && !appCfg.includes("'expo-asset'")) {
    issues.push('app.config.js plugins 에 expo-asset 미등록');
  }

  if (issues.length === 0) return { status: 'PASS', detail: '민감·불필요 권한 제거 확인 완료' };
  return { status: 'FAIL', detail: `권한/설정 위반 ${issues.length}건`, lines: issues };
}

/** 6. 릴리즈 위생·보안 점검 */
function checkHygieneAndSecurity() {
  const fails = [];
  const warns = [];

  // 6a. DEV_PANEL_ENABLED 기본값 확인
  const devFlag = fs.readFileSync(path.join(SRC_DIR, 'utils', 'devPanelFlag.ts'), 'utf8');
  if (!/__DEV__/.test(devFlag) || /export const DEV_PANEL_ENABLED[^=]*=\s*true\b/.test(devFlag)) {
    fails.push('src/utils/devPanelFlag.ts: 릴리즈에서 DEV_PANEL_ENABLED 가 강제 true 로 설정됨');
  }

  // 6b. 시크릿/개인키 패턴 스캔 (src/ 전체)
  const secretPatterns = [
    { name: 'Private Key', re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
    { name: 'Google API Key', re: /AIza[0-9A-Za-z\-_]{35}/ },
    { name: 'OpenAI/Stripe Secret', re: /\bsk-[A-Za-z0-9]{24,}\b/ },
    { name: 'GitHub PAT', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  ];
  const srcFiles = walkFiles(SRC_DIR, (p) => /\.(ts|tsx|js|jsx)$/.test(p));
  const unguardedLogs = [];

  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    for (const sp of secretPatterns) {
      if (sp.re.test(content)) fails.push(`[시크릿 의심: ${sp.name}] ${rel(file)}`);
    }
    const fileHasDevConst = /\bconst\s+IS_DEV\b|typeof __DEV__/.test(content);
    const lines = content.split('\n');
    lines.forEach((l, i) => {
      if (/\bconsole\.(log|debug|info)\s*\(/.test(l) && !/^\s*\/\//.test(l)) {
        const ctx = lines.slice(Math.max(0, i - 35), i + 1).join('\n');
        const guarded = /__DEV__|IS_DEV|if\s*\(\s*enabled\s*\)|if\s*\(\s*tStart\s*>\s*0\s*\)/.test(ctx);
        if (!guarded && !(fileHasDevConst && /const log\s*=/.test(l))) {
          unguardedLogs.push(`${rel(file)}:${i + 1}: ${l.trim().slice(0, 80)}`);
        }
      }
    });
  }
  if (unguardedLogs.length > 0) {
    warns.push(`__DEV__ 가드 없는 console.log ${unguardedLogs.length}건 (첫 항목: ${unguardedLogs[0]})`);
  }

  // 6c. Sentry DSN 확인
  const easText = fs.existsSync(path.join(ROOT, 'eas.json')) ? fs.readFileSync(path.join(ROOT, 'eas.json'), 'utf8') : '';
  const envText = fs.existsSync(path.join(ROOT, '.env')) ? fs.readFileSync(path.join(ROOT, '.env'), 'utf8') : '';
  if (!/EXPO_PUBLIC_SENTRY_DSN/.test(easText) && !/EXPO_PUBLIC_SENTRY_DSN/.test(envText)) {
    warns.push('EXPO_PUBLIC_SENTRY_DSN 미설정 — EAS Secret 또는 프로덕션 env에 등록하면 출시 크래시 자동 수집 가능');
  }
  if (/AIza[0-9A-Za-z\-_]{35}/.test(easText)) {
    warns.push('eas.json 에 Google Maps 키 포함 — GCP 콘솔에서 패키지명(com.pplaner.forescape) + 릴리즈 SHA-1 제한 필수 확인');
  }

  if (fails.length > 0) return { status: 'FAIL', detail: `보안/위생 위반 ${fails.length}건`, lines: [...fails, ...warns] };
  if (warns.length > 0) return { status: 'WARN', detail: `시크릿 0건 · 출시 전 확인 ${warns.length}건`, lines: warns };
  return { status: 'PASS', detail: '시크릿·디버그 플래그·로그 모두 양호' };
}

/** 7. 정적 에셋 무결성 & 크기 점검 */
function checkAssets() {
  const missing = [];
  const srcFiles = walkFiles(SRC_DIR, (p) => /\.(ts|tsx)$/.test(p));
  const reqRe = /require\(\s*['"]([^'"]+\.(?:png|jpe?g|webp|gif|svg|ttf|otf|json|bin))['"]\s*\)/g;
  let checked = 0;

  for (const file of srcFiles) {
    const code = fs.readFileSync(file, 'utf8');
    let m;
    while ((m = reqRe.exec(code)) !== null) {
      const target = m[1];
      if (!target.startsWith('.')) continue;
      checked++;
      const resolved = path.resolve(path.dirname(file), target);
      if (!fs.existsSync(resolved)) {
        missing.push(`${rel(file)} → ${target} (파일 없음)`);
      }
    }
  }

  let totalBytes = 0;
  for (const f of walkFiles(path.join(ROOT, 'assets'), () => true)) {
    totalBytes += fs.statSync(f).size;
  }
  const totalMb = totalBytes / 1e6;
  if (missing.length > 0) return { status: 'FAIL', detail: `누락된 에셋 ${missing.length}건`, lines: missing };
  if (totalMb > 35) return { status: 'WARN', detail: `에셋 ${checked}건 존재 · assets 총 ${totalMb.toFixed(1)} MB (35MB 초과)` };
  return { status: 'PASS', detail: `정적 에셋 ${checked}건 모두 존재 · assets 총 ${totalMb.toFixed(2)} MB` };
}

/** 8. 웹 정책 문서(privacy.html / delete-account.html) 정합성 */
function checkPolicyDocs() {
  const issues = [];
  const privacyPath = path.join(ROOT, 'public', 'privacy.html');
  const deletePath = path.join(ROOT, 'public', 'delete-account.html');

  for (const [name, p] of [['privacy.html', privacyPath], ['delete-account.html', deletePath]]) {
    if (!fs.existsSync(p)) {
      issues.push(`public/${name} 파일 없음`);
      continue;
    }
    const html = fs.readFileSync(p, 'utf8');
    // 도메인 bglow.pplaner.com 은 허용하되, 가시 텍스트에 구 브랜드명 Beforeglow 잔존 검사
    const textOnly = html.replace(/<[^>]+>/g, ' ');
    if (/\bbeforeglow\b/i.test(textOnly)) issues.push(`public/${name} 에 구 브랜드명 Beforeglow 잔존`);
  }

  if (fs.existsSync(privacyPath) && fs.existsSync(deletePath)) {
    const priv = fs.readFileSync(privacyPath, 'utf8');
    const del = fs.readFileSync(deletePath, 'utf8');
    if (priv.includes('회원가입이나 로그인 없이') && del.includes('설정 → 계정 →')) {
      issues.push('delete-account.html 이 구 계정 삭제 경로(설정 → 계정)를 안내하고 있어 privacy.html 과 모순');
    }
  }

  if (issues.length === 0) return { status: 'PASS', detail: 'privacy.html / delete-account.html 정합성 통과' };
  return { status: 'FAIL', detail: `정책 문서 불일치 ${issues.length}건`, lines: issues };
}

/** 9. Android Gradle 릴리즈 설정 */
function checkGradleRelease() {
  const propsPath = path.join(ROOT, 'android', 'gradle.properties');
  if (!fs.existsSync(propsPath)) return { status: 'WARN', detail: 'android/gradle.properties 미생성(prebuild 전)' };
  const props = fs.readFileSync(propsPath, 'utf8');
  const issues = [];
  if (!/android\.enableMinifyInReleaseBuilds=true/.test(props)) issues.push('R8 minify(enableMinifyInReleaseBuilds=true) 꺼짐');
  if (!/android\.enableShrinkResourcesInReleaseBuilds=true/.test(props)) issues.push('리소스 축소(enableShrinkResourcesInReleaseBuilds=true) 꺼짐');
  if (!/arm64-v8a/.test(props)) issues.push('64-bit ABI(arm64-v8a) 누락 — Google Play 필수 요건');

  const appCfg = fs.readFileSync(path.join(ROOT, 'app.config.js'), 'utf8');
  const stringsPath = path.join(ROOT, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml');
  const warns = [];
  const cfgRt = appCfg.match(/runtimeVersion:\s*["']([^"']+)["']/)?.[1] ?? null;
  if (!cfgRt) {
    issues.push('bare workflow 에서는 app.config.js 의 runtimeVersion 을 문자열(예: "1.0.0")로 명시해야 EAS 빌드가 성공합니다');
  } else if (fs.existsSync(stringsPath)) {
    const xml = fs.readFileSync(stringsPath, 'utf8');
    const xmlRt = xml.match(/name="expo_runtime_version">([^<]+)</)?.[1] ?? null;
    if (xmlRt && xmlRt !== cfgRt) {
      issues.push(`runtimeVersion 불일치: app.config.js("${cfgRt}") !== strings.xml("${xmlRt}")`);
    }
  }

  if (issues.length > 0) return { status: 'FAIL', detail: `Gradle 릴리즈 설정 위반 ${issues.length}건`, lines: issues };
  if (warns.length > 0) return { status: 'WARN', detail: 'R8 minify · 리소스 축소 · arm64-v8a 활성화됨', lines: warns };
  return { status: 'PASS', detail: 'R8 minify · 리소스 축소 · arm64-v8a 활성화됨' };
}

/** 10. (선택) Android 릴리즈 번들 생성 테스트 */
function checkAndroidBundle() {
  const outDir = path.join(os.tmpdir(), 'forescape-release-bundle');
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const bundleFile = path.join(outDir, 'index.android.bundle');
  const r = spawnSync(
    'npx',
    [
      'expo', 'export:embed',
      '--platform', 'android',
      '--dev', 'false',
      '--entry-file', 'index.js',
      '--bundle-output', bundleFile,
      '--bundle-encoding', 'utf8',
      '--assets-dest', path.join(outDir, 'assets'),
    ],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (r.status !== 0 || !fs.existsSync(bundleFile)) {
    const tail = `${r.stdout || ''}\n${r.stderr || ''}`.trim().split('\n').slice(-15);
    return { status: 'FAIL', detail: 'Android 릴리즈 번들 생성 실패', lines: tail };
  }
  const mb = (fs.statSync(bundleFile).size / 1e6).toFixed(2);
  const assetCount = walkFiles(path.join(outDir, 'assets'), () => true).length;
  return { status: 'PASS', detail: `번들 ${mb} MB · 내장 에셋 ${assetCount}개` };
}

const GATES = [
  { name: '1. tsc', fn: checkTsc },
  { name: '2. expo-doctor', fn: checkExpoDoctor },
  { name: '3. copy-i18n', fn: checkCopy },
  { name: '4. hardcoded-ko', fn: checkHardcodedKorean },
  { name: '5. android-perms', fn: checkAndroidPermissions },
  { name: '6. hygiene-sec', fn: checkHygieneAndSecurity },
  { name: '7. assets', fn: checkAssets },
  { name: '8. policy-docs', fn: checkPolicyDocs },
  { name: '9. gradle-rel', fn: checkGradleRelease },
];
if (WITH_BUNDLE) GATES.push({ name: '10. bundle(and)', fn: checkAndroidBundle });

let failCount = 0;
let warnCount = 0;
console.log('=== ForeScape 출시 전 자동 검증 게이트 (verify:release) ===\n');
for (const g of GATES) {
  const t0 = Date.now();
  const res = g.fn();
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  if (res.status === 'FAIL') failCount++;
  if (res.status === 'WARN') warnCount++;
  console.log(`${res.status.padEnd(4)}  ${g.name.padEnd(18)} ${sec.padStart(5)}s  ${res.detail}`);
  if (res.lines && res.lines.length > 0) {
    res.lines.forEach((l) => console.log(`      │ ${l}`));
  }
}
console.log(`\n결과: ${failCount === 0 ? '출시 게이트 통과' : `차단 실패 ${failCount}건`} (경고 ${warnCount}건 / 총 ${GATES.length}단계)`);
process.exit(failCount > 0 ? 1 : 0);
