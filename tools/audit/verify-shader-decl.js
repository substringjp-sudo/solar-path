#!/usr/bin/env node
/**
 * verify-shader-decl.js — 땅 · 건물 · 바다 셰이더의 모든 변형(#define 조합)에서, 읽는 uniform 이 선언돼 있는지. 브라우저 없이 글만 봅니다.
 * 폰(expo-gl)은 셰이더 오류 검사를 꺼 두어(링크 대기 방지) 선언이 빠져도 그 판이 조용히 안 그려집니다.
 * 실제로 2026-12-27 ~ 2027-01-01 에 땅의 기본판 · 거리 판이 그랬습니다(`uCityPatchTex`).
 */
const path = require('path'), os = require('os'), fs = require('fs');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(process.env.SHADER_ROOT || path.join(__dirname, '../..'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decl-')), entry = path.join(dir, 'e.ts'), out = path.join(dir, 'm.cjs'), stub = path.join(dir, 'stub.cjs');
fs.writeFileSync(stub, `const P = new Proxy(function () {}, { get: (t, k) => (k === 'prototype' ? t.prototype : k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : P), apply: () => P, construct: () => ({}) });
const o = { Platform: { OS: 'android', select: (x) => x.android ?? x.default }, NativeModule: class {}, SharedObject: class {}, EventEmitter: class {} };
for (const k of ['requireNativeModule', 'requireOptionalNativeModule', 'NativeModules', 'NativeEventEmitter', 'AppState', 'InteractionManager', 'PixelRatio', 'Dimensions', 'StyleSheet', 'Asset']) o[k] = P;
module.exports = o;`);
const SC = `${ROOT}/src/engine/scene`;
fs.writeFileSync(entry, ['TerrainFieldShaders', 'SeaPlaneShaders', 'BuildingFieldShadersMain', 'BuildingFieldShadersFar'].map((f) => `export * as ${f} from '${SC}/${f}';`).join('\n'));
execFileSync('npx', ['esbuild', entry, '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:@=${ROOT}/src`,
  ...['expo', 'react-native', 'expo-modules-core', 'expo-asset', 'expo-constants'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', '--loader:.png=empty', '--loader:.bin=empty', `--outfile=${out}`, '--log-level=error'],
{ cwd: path.resolve(__dirname, '../..'), stdio: 'inherit', env: { ...process.env, NODE_PATH: path.resolve(__dirname, '../../node_modules') } });

/** GLSL 앞처리: 조건부 블록만 풉니다(매크로 치환은 안 함). */
function preprocess(src, defs) {
  const D = new Set(defs), st = [], res = [];
  const ev = (e) => Function(`return !!(${e.replace(/defined\s*\(?\s*(\w+)\s*\)?/g, (_, n) => (D.has(n) ? 1 : 0)).replace(/\b[A-Za-z_]\w*\b/g, (n) => (D.has(n) ? 1 : 0))})`)();
  for (const line of src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, '').split('\n')) {
    const on = st.every((s) => s.on), m = line.match(/^\s*#\s*(\w+)\s*(.*)$/);
    if (!m) { if (on) res.push(line); continue; }
    const [, k, a] = m, push = (v) => st.push({ on: v, done: v }), top = st[st.length - 1];
    if (k === 'ifdef') push(D.has(a.trim())); else if (k === 'ifndef') push(!D.has(a.trim())); else if (k === 'if') push(ev(a));
    else if (k === 'elif') { top.on = !top.done && ev(a); top.done = top.done || top.on; } else if (k === 'else') { top.on = !top.done; top.done = true; } else if (k === 'endif') st.pop();
    else if (k === 'define' && on) { D.add(a.match(/^\w+/)[0]); res.push(a.replace(/^\w+(\([^)]*\))?/, '')); }
  }
  return res.join('\n');
}
const OUTS = ['', 'TERRAIN_DIST_OUT', 'TERRAIN_LIT_OUT', 'TERRAIN_LAMP_OUT', 'TERRAIN_WINDOW_OUT', 'SEA_DIST_OUT', 'SEA_LIT_OUT'], EXTRA = [[], ['NEAR_DETAIL'], ['NEAR_DETAIL', 'NATURE'], ['WEB_LIGHT_VERT', 'NEAR_DETAIL', 'NATURE']];
const mods = require(out); let bad = 0, n = 0;
for (const [mod, ex] of Object.entries(mods)) for (const [name, src] of Object.entries(ex)) {
  if (typeof src !== 'string' || !/void\s+main\s*\(/.test(src)) continue;
  const miss = new Map();
  for (const o of OUTS) for (const x of EXTRA) {
    if (o && !src.includes(o)) continue;
    const t = preprocess(src, [o, ...x].filter(Boolean)), decl = new Set(); n++;
    for (const m of t.matchAll(/\b(?:uniform|varying|in|out|attribute|const)\s+(?:(?:lowp|mediump|highp)\s+)?\w+\s+([^;]+);/g)) for (const d of m[1].split(',')) decl.add(d.trim().match(/^\w*/)[0]);
    for (const [u] of t.matchAll(/\bu[A-Z]\w*/g)) if (!decl.has(u) && !new RegExp(`\\b(?:float|int|bool|vec[234]|mat[234])\\s+${u}\\b`).test(t)) miss.set(u, [...(miss.get(u) ?? []), [o, ...x].filter(Boolean).join('+') || '기본']);
  }
  if (miss.size) { bad++; console.log(`FAIL ${mod}.${name}`); for (const [u, v] of miss) console.log(`   ${u} 선언 없음: ${v.slice(0, 4).join(' | ')}`); } else console.log(`PASS ${mod}.${name}`);
}
console.log(`변형 ${n}개 검사`);
process.exit(bad || !n ? 1 : 0);
