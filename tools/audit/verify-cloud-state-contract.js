#!/usr/bin/env node
/**
 * verify-cloud-state-contract.js — 구름 상태 uniform 계약 점검(정적, 렌더 없음).
 *
 * 배경: legacy 제거 뒤 구름 재질은 `NativeCloudState`(src/engine/atmosphere/cloudData.ts)의 uniform 묶음이고,
 * 장면 setter(cloudFlowShader · cloudBillow · cloudCells · cloudEdge · cloudWave · cloudGenusShaders · macroShader …)와
 * 구름 패스 입력(volumetricSceneWeather `cu.*`)이 이 묶음에 이름으로 값을 읽고 씁니다.
 * 이름이 묶음에 없으면 `undefined.value` 로 장면 갱신이 죽고(2026-12-16 genusFlow · billowDir 회귀),
 * 배열 길이가 셰이더/setter 와 다르면 `cur[i].copy` 가 죽습니다.
 *
 * 점검:
 *  1) setter 가 쓰는 uniform 이름이 NativeCloudState 에 모두 있다.
 *  2) 구름 패스 입력(`cu.NAME`)이 읽는 이름이 NativeCloudState 에 모두 있다(없으면 조용히 기본값으로 떨어져 구름이 사라짐).
 *  3) 배열 uniform 길이: billowDir = PER*OCT, genusMacroLutU = macroLutVectors 길이, waveK = NSMALL.
 *
 * 사용: node tools/audit/verify-cloud-state-contract.js     (실패 시 종료코드 1)
 */
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');
const V = 'src/engine/volumetric';

let pass = 0;
let fail = 0;
const check = (ok, name, detail) => {
  if (ok) { pass++; return; }
  fail++;
  console.log(`  FAIL: ${name}${detail ? ' — ' + detail : ''}`);
};

// ── 네이티브 상태의 uniform 키 ───────────────────────────────────────────────
const stateSrc = read('src/engine/atmosphere/cloudData.ts');
const start = stateSrc.indexOf('uniforms');
const keys = new Set();
{
  // `    name: { value: ... }` 형태의 한 줄 항목(4칸 들여쓰기)
  const re = /^ {4}([A-Za-z_][A-Za-z0-9_]*):\s*\{\s*value:/gm;
  let m;
  while ((m = re.exec(stateSrc)) !== null) keys.add(m[1]);
}
check(keys.size > 100, '네이티브 상태 uniform 키 수집', `수집 ${keys.size}개(너무 적음 — 정규식/형식 확인)`);

// ── setter 가 쓰는 이름 ─────────────────────────────────────────────────────
const SETTER_FILES = [
  'cloudFlowShader.ts', 'cloudBillow.ts', 'cloudCells.ts', 'cloudEdge.ts', 'cloudWave.ts',
  'cloudGenusShaders.ts', 'macroShader.ts', 'farSun.ts',
].map((f) => `${V}/${f}`).filter((f) => fs.existsSync(path.join(REPO, f)));

const IGNORE = new Set(['value', 'needsUpdate', 'fragmentShader', 'length']);
const used = new Map(); // name → Set(file)
const add = (name, file) => {
  if (IGNORE.has(name)) return;
  if (!used.has(name)) used.set(name, new Set());
  used.get(name).add(path.basename(file));
};
for (const f of SETTER_FILES) {
  const src = read(f);
  let m;
  // mat.uniforms.NAME / u.NAME.value / U.NAME.value (uniform 묶음 별칭들)
  const reDot = /\b(?:mat\.uniforms|m\.uniforms|u|U|cu|uu)\.([A-Za-z_][A-Za-z0-9_]*)\s*(?:\.value|=\s*\{|\?\.value)/g;
  while ((m = reDot.exec(src)) !== null) add(m[1], f);
  // mat.uniforms['NAME'] / uniforms['NAME']
  const reIdx = /uniforms\[\s*'([A-Za-z_][A-Za-z0-9_]*)'\s*\]/g;
  while ((m = reIdx.exec(src)) !== null) add(m[1], f);
  // set('NAME', …) — cloudFlowShader 의 Vector4 setter 헬퍼
  const reSet = /\bset\(\s*'([A-Za-z_][A-Za-z0-9_]*)'/g;
  while ((m = reSet.exec(src)) !== null) add(m[1], f);
}
// 구름 패스 입력이 읽는 이름
{
  const f = `${V}/volumetricSceneWeather.ts`;
  const src = read(f);
  const re = /\bcu\??\.([A-Za-z_][A-Za-z0-9_]*)\??\.value/g;
  let m;
  while ((m = re.exec(src)) !== null) add(m[1], f);
}

// 패스 자체의 uniform(uXxx · tXxx)이나 지역 변수와 이름이 겹쳐 오탐이 날 수 있는 접두사는 제외
const missing = [...used.entries()].filter(([name]) => !keys.has(name) && !/^(uTex|uMode)$/.test(name));
check(
  missing.length === 0,
  'setter · 구름 패스 입력이 쓰는 uniform 이 모두 NativeCloudState 에 있음',
  missing.length ? `${missing.length}개 누락: ` + missing.map(([n, fs_]) => `${n}(${[...fs_].join(',')})`).join(', ') : '',
);

// ── 배열 길이 계약 ──────────────────────────────────────────────────────────
const arrLen = (key) => {
  const m = new RegExp(`\\b${key}:\\s*\\{\\s*value:\\s*Array\\.from\\(\\{\\s*length:\\s*(\\d+)\\s*\\}`).exec(stateSrc);
  return m ? Number(m[1]) : null;
};
{
  const billow = read(`${V}/cloudBillow.ts`);
  const per = Number(/const PER = (\d+)/.exec(billow)?.[1]);
  const oct = Number(/OCT = (\d+)/.exec(billow)?.[1]);
  const want = per * oct;
  const got = arrLen('billowDir');
  check(Number.isFinite(want) && got === want, 'billowDir 길이 = PER × OCT', `상태 ${got} / 셰이더 ${want}`);
}
{
  const macro = fs.existsSync(path.join(REPO, `${V}/macroShader.ts`)) ? read(`${V}/macroShader.ts`) : '';
  const m = /(?:LUT_N|LUT_SIZE|MACRO_LUT_N)\s*=\s*(\d+)/.exec(macro);
  const got = arrLen('genusMacroLutU');
  if (m) check(got === Number(m[1]), 'genusMacroLutU 길이 = 매크로 LUT 크기', `상태 ${got} / 셰이더 ${m[1]}`);
  else check(got !== null && got > 0, 'genusMacroLutU 길이 존재', `상태 ${got}`);
}
{
  const wave = read(`${V}/cloudWave.ts`);
  // `const OCT = 6, PER = 12, NSMALL = 3 * PER;` — 식(곱)이라 PER 를 대입해 계산합니다.
  const per = Number(/\bPER\s*=\s*(\d+)/.exec(wave)?.[1]);
  const em = /NSMALL\s*=\s*(?:(\d+)\s*\*\s*PER|PER\s*\*\s*(\d+)|(\d+))\s*[;,]/.exec(wave);
  const want = em ? (em[1] ? Number(em[1]) * per : em[2] ? per * Number(em[2]) : Number(em[3])) : NaN;
  const got = arrLen('waveK');
  check(Number.isFinite(want) && got === want, 'waveK 길이 = NSMALL', `상태 ${got} / 셰이더 ${want}`);
}

console.log(`\n[verify-cloud-state-contract] pass=${pass} fail=${fail}  (상태 키 ${keys.size}개 · 사용 이름 ${used.size}개)`);
process.exit(fail ? 1 : 0);
