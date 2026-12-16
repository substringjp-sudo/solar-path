#!/usr/bin/env node
/**
 * verify-bruneton-chunk.js — Bruneton LUT 조회 GLSL 공용 조각(src/engine/atmosphere/brunetonLutGlsl.ts) 점검.
 *
 * 점검:
 *  1) 공용 조각을 구름 패스 이름으로 치환하면 3개 함수(투과율 · 조도 · 4D 산란)가 모두 나오고,
 *     구름 패스 셰이더 템플릿이 그 조각을 호출한다(중복 정의가 다시 생기지 않음).
 *  2) 조각이 요구하는 이름 4개(earthRadiusM · atmosTopM · transmittance · irradiance)가 모두 치환되어 남는 `${n.` 가 없다.
 *  3) 다른 이름(예: 지형)으로 치환해도 유효한 GLSL 식별자만 들어가고 구름 패스 이름이 새지 않는다.
 *
 * esbuild 로 TS 모듈을 묶어 실제로 실행합니다(정규식 추정이 아니라 생성 결과를 검사).
 * 사용: node tools/audit/verify-bruneton-chunk.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '../..');
const bases = [REPO, process.env.PW_DIR, '/tmp/pw', '/tmp/gs'].filter(Boolean);
let esbuild = null;
for (const b of bases) {
  try { esbuild = require(require.resolve('esbuild', { paths: [b] })); break; } catch { /* next */ }
}
if (!esbuild) { console.error('오류 — esbuild 를 찾지 못했습니다(/tmp/pw 또는 PW_DIR 확인).'); process.exit(1); }

let pass = 0;
let fail = 0;
const check = (ok, name, detail) => {
  if (ok) { pass++; return; }
  fail++;
  console.log(`  FAIL: ${name}${detail ? ' — ' + detail : ''}`);
};

const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bchunk-')), 'chunk.cjs');
esbuild.buildSync({
  entryPoints: [path.join(REPO, 'src/engine/atmosphere/brunetonLutGlsl.ts')],
  bundle: true, format: 'cjs', platform: 'node', outfile: out, logLevel: 'error',
});
const { brunetonLutGlsl, CLOUD_PASS_LUT_NAMES } = require(out);

const FUNCS = ['sampleTransmittanceLut', 'sampleIrradianceLut', 'sampleScattering4D'];
const cloud = brunetonLutGlsl(CLOUD_PASS_LUT_NAMES);
for (const f of FUNCS) check(new RegExp(`\\b${f}\\s*\\(`).test(cloud), `구름 패스 이름 치환 결과에 ${f} 정의 있음`);
check(!cloud.includes('${'), '치환 뒤 남은 ${…} 없음(구름 패스 이름)');
for (const id of ['uEarthRadiusM', 'uAtmosTopM', 'tTransmittance', 'tIrradiance']) {
  check(cloud.includes(id), `구름 패스 이름 ${id} 가 조각에 쓰임`);
}

// 구름 패스 소스가 조각을 호출하고, 같은 함수를 다시 정의하지 않는다
const pass_ = fs.readFileSync(path.join(REPO, 'src/engine/volumetric/customCloudPass.ts'), 'utf8') + '\n' + ['customCloudPassGlsl','customCloudRaymarch1','customCloudRaymarch2','customCloudRaymarch3','customCloudRaymarch4'].map(n => fs.readFileSync(path.join(REPO, 'src/engine/volumetric/' + n + '.ts'), 'utf8')).join('\n');
check(pass_.includes('brunetonLutGlsl(CLOUD_PASS_LUT_NAMES)'), '구름 패스 셰이더가 공용 조각을 호출');
for (const f of FUNCS) {
  const defs = pass_.match(new RegExp(`^\\s*mediump vec3 ${f}\\s*\\(`, 'gm')) || [];
  check(defs.length === 0, `구름 패스에 ${f} 중복 정의 없음`, `${defs.length}개`);
}

// 지형 같은 다른 소비자 이름으로도 유효
const other = brunetonLutGlsl({ earthRadiusM: 'uGroundR', atmosTopM: 'uTopR', transmittance: 'uLutT', irradiance: 'uLutE' });
check(!other.includes('${'), '다른 이름 치환 뒤 남은 ${…} 없음');
for (const leak of ['uEarthRadiusM', 'uAtmosTopM', 'tTransmittance', 'tIrradiance']) {
  check(!other.includes(leak), `다른 이름 치환 결과에 구름 패스 이름 ${leak} 이 새지 않음`);
}
for (const id of ['uGroundR', 'uTopR', 'uLutT', 'uLutE']) check(other.includes(id), `다른 이름 ${id} 가 조각에 쓰임`);

console.log(`\n[verify-bruneton-chunk] pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
