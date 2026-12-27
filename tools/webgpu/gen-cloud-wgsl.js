#!/usr/bin/env node
/**
 * gen-cloud-wgsl.js — 구름 분포를 만드는 앱(WebGL2) GLSL 을 WebGPU 용 WGSL 로 옮김. **식은 GLSL 한 벌**이고 WGSL 은 손대지 않음.
 *
 *   node tools/webgpu/gen-cloud-wgsl.js           # 다시 만들기(변환기 naga-wasm 을 .harness/naga 에 받음)
 *   node tools/webgpu/gen-cloud-wgsl.js --check   # GLSL 이 바뀌었는데 다시 만들지 않았으면 실패(npm run verify 가 부름, 변환기 불필요)
 *
 * 옮기는 것: 날씨 타일(gpuWeatherTile) · 넓은 운량 장(gpuWeatherSim) · 분포 지도(customCloudDistBake) · 구름 한 표본의 빛(customCloudLight) · 측광과 톤 곡선(exposureMeter · volWebComposer).
 * 균일변수는 vec4 배열 하나로 모으고(이름 → 칸 번호 표를 함께 내보냄), 쓰지 않는 함수 · 균일변수는 뺌.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(ROOT, 'src/engine-webgpu/shaders/cloudWeather.generated.ts');
const NAGA = 'naga-wasm@31.1.0';
const STUB = './tools/genus-ruler/volsky/stubs';

function sources() {
  const file = path.join(ROOT, '.harness/webgpu-glsl/sources.cjs');
  execFileSync('npx', ['--yes', 'esbuild@0.28.2', 'tools/webgpu/glsl-sources.ts', '--bundle', '--format=cjs', '--platform=node', '--log-level=error', `--outfile=${file}`,
    '--define:__DEV__=false', `--alias:react-native=${STUB}/react-native.js`, `--alias:expo-file-system=${STUB}/expo-file-system`, `--alias:expo=${STUB}/expo.js`, '--loader:.png=empty'],
  { cwd: ROOT, stdio: 'inherit' });
  return require(file);
}

/** 괄호 짝 자리. open 은 여는 괄호의 번호. */
function closing(s, open, a = '(', b = ')') {
  let n = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === a) n++;
    else if (s[i] === b && --n === 0) return i;
  }
  throw new Error('괄호 짝이 없음');
}

function preprocess(src, defines) {
  const out = [];
  const stack = [];
  const test = (e) => {
    const js = e.replace(/defined\s*\(\s*(\w+)\s*\)/g, (_, n) => (n in defines ? '1' : '0')).replace(/\b[A-Za-z_]\w*/g, (n) => String(defines[n] ?? 0));
    if (!/^[\d\s()!&|=<>+*-]*$/.test(js)) throw new Error('모르는 전처리 조건: ' + e);
    return Boolean(Function(`return (${js});`)());
  };
  for (const line of src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').split('\n')) {
    const m = line.match(/^\s*#\s*(\w+)\s*(.*)$/);
    if (!m) { if (stack.every((x) => x.on)) out.push(line); continue; }
    const open = (on) => stack.push({ on, done: on });
    const top = stack[stack.length - 1];
    if (m[1] === 'ifdef') open(m[2].trim() in defines);
    else if (m[1] === 'ifndef') open(!(m[2].trim() in defines));
    else if (m[1] === 'if') open(test(m[2]));
    else if (m[1] === 'elif') { top.on = !top.done && test(m[2]); top.done ||= top.on; }
    else if (m[1] === 'else') { top.on = !top.done; top.done = true; }
    else if (m[1] === 'endif') stack.pop();
    else if (m[1] === 'define') continue; // 옮기는 함수들은 매크로를 쓰지 않음 — 쓰게 되면 변환기가 모르는 이름으로 실패
    else throw new Error('모르는 전처리 줄: ' + line);
  }
  return out.join('\n');
}

/** GENUS_TYPE 컴파일 시 분기 → 실행 시 분기(레인 넷을 셰이더 하나로). */
function genusBranches(src) {
  let inside = false;
  return src.split('\n').map((l) => {
    const m = l.match(/^#(if|elif) GENUS_TYPE == (\d+)/);
    if (m) { inside = true; return `${m[1] === 'if' ? '' : '} else '}if (uGenusType == ${m[2]}.0) {`; }
    if (inside && /^#else/.test(l)) return '} else {';
    if (inside && /^#endif/.test(l)) { inside = false; return '}'; }
    return l;
  }).join('\n');
}

const SIZE = { float: 1, vec2: 2, vec3: 3, vec4: 4 };
const SWZ = ['', '.x', '.xy', '.xyz', ''];

function toGlsl450(src, o) {
  let s = (preprocess(src, o.defines ?? {}) + (o.extra ?? ''))
    .replace(/\b(lowp|mediump|highp)\s+/g, '')
    .replace(/^\s*precision[^;]*;/gm, '')
    .replace(/^\s*(varying|in)\s+vec2\s+vUv\s*;/gm, '')
    .replace(/^\s*layout\([^)]*\)\s*out[^;]*;/gm, '')
    .replace(/\bgl_FragColor\b/g, 'fragColor')
    .replace(/\btexture2D\b/g, 'texture2Dlod0');
  for (let i; (i = s.indexOf('texture2Dlod0(')) >= 0;) {
    const open = i + 'texture2Dlod0'.length, end = closing(s, open);
    s = s.slice(0, i) + 'textureLod(' + s.slice(open + 1, end) + ', 0.0)' + s.slice(end + 1);
  }
  const uniforms = {};
  const textures = [];
  s = s.replace(/^\s*uniform\s+(\w+)\s+(\w+)\s*(\[[^\]]*\])?\s*;/gm, (_, type, name, arr) => {
    if (type.startsWith('sampler')) textures.push({ name, type });
    else if (SIZE[type] && !arr) uniforms[name] = SIZE[type];
    return '';
  });
  for (const [n, k] of Object.entries(o.extraUniforms ?? {})) uniforms[n] = k;

  // main 에서 닿지 않는 함수는 뺌
  const fns = [];
  const head = /(^|\n)\s*(?:void|bool|float|int|uint|[iu]?vec[234]|mat[234])\s+(\w+)\s*\(/g;
  let rest = '', at = 0, m;
  while ((m = head.exec(s))) {
    const start = m.index + m[1].length, argEnd = closing(s, m.index + m[0].length - 1);
    if (!/^\s*\{/.test(s.slice(argEnd + 1))) continue;
    const end = closing(s, s.indexOf('{', argEnd), '{', '}') + 1;
    fns.push({ name: m[2], text: s.slice(start, end) });
    rest += s.slice(at, start);
    at = head.lastIndex = end;
  }
  rest += s.slice(at);
  const keep = new Set();
  const visit = (name) => {
    for (const f of fns) if (f.name === name && !keep.has(f)) { keep.add(f); for (const g of fns) if (new RegExp(`\\b${g.name}\\s*\\(`).test(f.text)) visit(g.name); }
  };
  visit('main');
  let body = rest.replace(/\n\s*\n+/g, '\n') + '\n' + fns.filter((f) => keep.has(f)).map((f) => f.text.trim()).join('\n') + '\n' + (o.append ?? '');
  body = body.replace(/\bvoid main\(\)/, 'void bodyMain()').replace('@@MAIN@@', 'void main()');
  if (!o.append) body += '\nvoid main() { bodyMain(); }\n';
  for (const [a, b] of o.rename ?? []) body = body.replace(new RegExp(`\\b${a}\\b`, 'g'), b);

  const used = (n) => new RegExp(`\\b${n}\\b`).test(body);
  const slots = {};
  let n = 0;
  for (const [name, size] of Object.entries(uniforms)) if (used(name)) {
    slots[name] = [n, size];
    const idx = o.perLane ? `gL * SLOTS + ${n}` : `${n}`;
    body = body.replace(new RegExp(`\\b${name}\\b`, 'g'), `ub.u[${idx}]${SWZ[size]}`);
    n++;
  }
  body = body.replace(/\bSLOTS\b/g, String(n));
  const tex = {};
  let decl = '';
  const base = o.binding ?? 0;
  let b = base + 1;
  for (const { name, type } of textures) if (used(name)) {
    if (type !== 'sampler2D') throw new Error('2D 가 아닌 텍스처: ' + name);
    tex[name] = b;
    decl += `layout(set = 0, binding = ${b}) uniform texture2D ${name};\nlayout(set = 0, binding = ${b + 1}) uniform sampler ${name}_s;\n`;
    body = body.replace(new RegExp(`\\b${name}\\b(?!_s)`, 'g'), `sampler2D(${name}, ${name}_s)`);
    b += 2;
  }
  const count = n * (o.perLane ? 4 : 1);
  const uv = /\bvUv\b/.test(body) ? 'layout(location = 0) in vec2 vUv;\n' : '';
  const glsl = `#version 450\n${uv}layout(location = 0) out vec4 fragColor;\n${n ? `layout(std140, set = 0, binding = ${base}) uniform UB { vec4 u[${count}]; } ub;\n` : ''}${decl}${body}`;
  return { glsl, slots, tex, count, stride: n };
}

const LANES = `
int gL;
vec4 gOut;
@@MAIN@@ {
  vec4 o = vec4(0.0);
  gL = 0; if (uCover > 0.001) { bodyMain(); o.x = gOut.x; }
  gL = 1; if (uCover > 0.001) { bodyMain(); o.y = gOut.x; }
  gL = 2; if (uCover > 0.001) { bodyMain(); o.z = gOut.x; }
  gL = 3; if (uCover > 0.001) { bodyMain(); o.w = gOut.x; }
  fragColor = o;
}
`;

/**
 * 지도 읽기(구름 행진 셰이더에 끼워 넣음) — 앱의 cloudDistMap · cloudCells · farColumnDens 그대로.
 *   cloudLane     x: 운량(세포까지) · y: 두 무늬판 차 · z: 얇은 층의 투명도 배율
 *   cloudShadeDens 위층이 해를 가리는 평균 밀도(1/m)
 *   cloudSunCarve  해 쪽 표본의 깎기(잡음 평균)
 *   cloudFarDens  층 가운데 운량의 연직 평균 밀도(1/m) — 먼 지평선 구름
 */
const READ_LIB = `
vec4 laneMask(int k) { return vec4(k == 0 ? 1.0 : 0.0, k == 1 ? 1.0 : 0.0, k == 2 ? 1.0 : 0.0, k == 3 ? 1.0 : 0.0); }
vec3 cloudLane(vec2 planeM, float h, int k, float footM, float wantThin) {
  vec4 m = laneMask(k), cov, sd;
  cloudDistMap(planeM, vec4(h), m, cov, sd);
  float thin = dot(uThin, m);
  float mul = 1.0;
  if (wantThin > 0.5) mul = mix(1.0 - thin, 1.0, dot(cloudThinKMap(planeM), m));
  // 해 쪽 표본: 투명도 무늬 · 두께 출렁임의 평균(앱 evalSunDensity 와 같음)
  else mul = (1.0 - thin * (1.0 - smoothstep(0.08, 0.6, dot(cov, m)))) * exp(-0.35 * dot(uTauVar, m));
  return vec3(dot(footM > 0.0 ? cloudCells(planeM * 0.001, cov, m, footM) : cov, m), dot(sd, m), mul);
}
float cloudFarDens(vec2 planeM, int k, float footM) {
  vec4 m = laneMask(k);
  float cov = cloudCovLane(planeM, m, footM);
  return cov <= 0.003 ? 0.0 : farColumnDens(cov, m, dot(uDensityScales, m));
}
float cloudCov(vec2 planeM, int k, float footM) { return cloudCovLane(planeM, laneMask(k), footM); }
float cloudShadeDens(vec2 planeM, int k, float footM) {
  vec4 m = laneMask(k);
  float cov = cloudCovLane(planeM, m, footM);
  return cov <= 0.02 ? 0.0 : cloudUpperShade(cov, dot(uDensPow, m), dot(uIceFrac, m)) * dot(uDensityScales, m);
}
float cloudSunCarve(float dens, float h, float heightM, int k) {
  vec4 m = laneMask(k);
  vec4 lo = cloudCarveLo(m, dens, smoothstep(0.45, 0.85, dot(uIceFrac, m)), smoothstep(5200.0, 8200.0, heightM), vec4(h), 1.0);
  return dot(cloudCarveMean(m * dens, lo), m);
}
float cloudViewCarve(float dens, float h, float heightM, float footM, float shapeN, int k) {
  vec4 m = laneMask(k);
  return dot(cloudErodeCarve(m * dens, m, dens, smoothstep(0.45, 0.85, dot(uIceFrac, m)), smoothstep(5200.0, 8200.0, heightM), vec4(h), footM, vec4(shapeN)), m);
}
void main() { fragColor = vec4(cloudLane(gl_FragCoord.xy, 0.5, 0, 1.0, 1.0), cloudFarDens(gl_FragCoord.xy, 0, 1.0) + cloudCov(gl_FragCoord.xy, 0, 1.0) + cloudShadeDens(gl_FragCoord.xy, 0, 1.0) + cloudSunCarve(gl_FragCoord.x, 0.5, 1.0, 0) + cloudViewCarve(gl_FragCoord.x, 0.5, 1.0, 1.0, 0.5, 0)); }
`;
const READ_FNS = ['cloudCov', 'cloudLane', 'cloudFarDens', 'cloudShadeDens', 'cloudSunCarve', 'cloudViewCarve'];

/** 구름 한 표본의 빛(customCloudLight) — 함수만 옮기면 되므로 진입점은 가지치기를 피하는 몫. */
const LIGHT_LIB = `
void main() {
  vec4 p = vec4(cloudPhase(gl_FragCoord.x, 1.0, 0.0));
  vec3 a = cloudSampleLit(gl_FragCoord.xyz, gl_FragCoord.xyz, 0.5, 0.5, 0.5, 0.5, p, p, 1.0, 1.0, 1.0, 1.0, 0.5, 1.0, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0, 0.0, vec3(1.0));
  fragColor = vec4(a + cloudFarLit(gl_FragCoord.xyz, gl_FragCoord.xyz, 0.5, 0.5, 0.5, p, p, 1.0, 1.0, 1.0, 0.0, 1.0, 1.0, 0.0, vec3(1.0)) * cloudGroundAlb(cloudGroundSteps(gl_FragCoord, 0.1), 0.1, 1.0), 1.0);
}
`;
const LIGHT_FNS = ['cloudPhase', 'cloudSampleLit', 'cloudFarLit', 'cloudGroundSteps', 'cloudGroundAlb'];

/** 구름 아래 땅 · 연무가 받는 빛(customCloudLight 의 CLOUD_GROUND_GLSL) */
const GROUND_LIB = `
void main() { fragColor = vec4(cloudGroundSky(gl_FragCoord.xyz, 0.5, 0.5) + cloudUnderSky(gl_FragCoord.xyz, gl_FragCoord.xyz, 0.5, 0.5), cloudGroundTrans(0.5, 1.0, 1.0, 0.0, 0.5) + cloudGroundSkyMul(0.5) + cloudGroundFillMul(0.5) + volRegSeg(gl_FragCoord, gl_FragCoord.xy, 0.0, 1.0).x + volRegAz(gl_FragCoord.xy).x); }
`;
const GROUND_FNS = ['cloudGroundTrans', 'cloudGroundSky', 'cloudGroundSkyMul', 'cloudGroundFillMul', 'cloudUnderSky', 'volRegSeg', 'volRegAz'];

/** 끼워 넣을 조각으로: 진입점을 떼고, 다른 셰이더와 겹치지 않게 전역 이름에 머리말(dm_ 등)을 붙임(keep 은 그대로). */
function asLibrary(wgsl, { prefix, keep }) {
  let s = wgsl.replace(/@fragment[\s\S]*$/, '').replace(/fn (?:main_1|bodyMain)\([\s\S]*?\n}\n/g, '').replace(/struct FragmentOutput[\s\S]*?\n}\n/, '')
    .replace(/var<private>[^\n]*\n/g, '');
  const names = new Set([...s.matchAll(/^(?:fn|struct|const|var(?:<[^>]*>)?)\s+(\w+)/gm)].map((m) => m[1]));
  if (/gl_FragCoord/.test(s)) throw new Error('지도 읽기 조각에 진입점이 남음');
  for (const n of names) if (!keep.includes(n)) s = s.replace(new RegExp(`\\b${n}\\b`, 'g'), `${prefix}${n}`);
  return s;
}

/** 함수보다 먼저 선언돼야 하는 전역을 앞으로. */
const hoist = (r, names) => {
  for (const d of names) r.glsl = r.glsl.replace(`\n${d}\n`, '\n').replace(/(layout\(location = 0\) out vec4 fragColor;\n)/, `$1${d}\n`);
  return r;
};

/** main 을 뺀 행진 셰이더(필요한 함수만 남도록 뒤에서 가지치기). */
function preprocessedNoMain(src) {
  const s = preprocess(src, { DIST_BAKE: 1 });
  const i = s.search(/\bvoid main\(\)/);
  return s.slice(0, i) + s.slice(closing(s, s.indexOf('{', i), '{', '}') + 1);
}

function shaders(src) {
  const tile = genusBranches(src.WEATHER_TILE_FRAG);
  const lane = { append: LANES, perLane: true, extraUniforms: { uGenusType: 1 } };
  const laneOf = (defines) => {
    const r = toGlsl450(tile.replace(/\bgl_FragColor\b/g, 'gOut'), { ...lane, defines });
    return hoist(r, ['int gL;', 'vec4 gOut;']);
  };
  const dist = toGlsl450(src.CLOUD_DIST_BAKE_FRAG, {
    // 장 넷을 한 번에 그림: 장 번호는 화소 줄에서
    extraUniforms: { uDistBakeSize: 2 },
    rename: [['uDistBakeTile', 'gTile']],
    append: `
vec4 gTile;
@@MAIN@@ {
  float t = floor(gl_FragCoord.y / uDistBakeSize.y);
  gTile = vec4(t, uDistBakeSize, t * uDistBakeSize.y);
  bodyMain();
}
`,
  });
  return {
    WEATHER_TILE_RAW: laneOf({ RAW_PASS: 1 }),
    WEATHER_TILE: laneOf({}),
    WEATHER_CDF_ROW: toGlsl450(src.WEATHER_CDF_ROW_FRAG, {}),
    WEATHER_CDF_COL: toGlsl450(src.WEATHER_CDF_COL_FRAG, {}),
    MACRO_SIM: toGlsl450(src.PDE_STEP_FRAG, {}),
    CLOUD_DIST: hoist(dist, ['vec4 gTile;']),
    CLOUD_DIST_READ: { ...toGlsl450(preprocessedNoMain(src.CLOUD_RAYMARCH_FRAG), { extra: READ_LIB, binding: 7 }), library: { prefix: 'dm_', keep: READ_FNS } },
    CLOUD_LIGHT: { ...toGlsl450(`${src.CLOUD_LIGHT_CONST_GLSL}\n${src.CLOUD_LIGHT_GLSL}${LIGHT_LIB}`, { binding: 13 }), library: { prefix: 'cl_', keep: LIGHT_FNS } },
    CLOUD_GROUND: { ...toGlsl450(src.CLOUD_GROUND_GLSL + GROUND_LIB, { binding: 13 }), library: { prefix: 'cg_', keep: GROUND_FNS } },
    METER_CODES: toGlsl450(src.METER_CODES_FRAG, {}),
    METER_STEP: toGlsl450(src.METER_STEP_FRAG, {}),
    TONE_MAP: { ...toGlsl450(src.TONE_COMMON_GLSL + '\nvoid main() { gl_FragColor = vec4(volLinearToSrgb(volToneChromaMap(gl_FragCoord.xyz)), 1.0); }', { binding: 3 }), library: { prefix: 'tm_', keep: ['volToneChromaMap', 'volLinearToSrgb'] } },
  };
}

async function main() {
  const src = sources();
  const all = shaders(src);
  const hash = crypto.createHash('sha256').update(JSON.stringify(all)).digest('hex').slice(0, 16);
  if (process.argv.includes('--check')) {
    const ok = fs.existsSync(OUT) && fs.readFileSync(OUT, 'utf8').includes(`원문 ${hash}`);
    console.log(ok ? `✓ WGSL 이 앱 GLSL 과 같은 판(${hash})` : `✗ 구름 분포 GLSL 이 바뀜(${hash}) — node tools/webgpu/gen-cloud-wgsl.js 로 WGSL 을 다시 만드세요`);
    process.exit(ok ? 0 : 1);
  }
  const dir = path.join(ROOT, '.harness/naga');
  if (!fs.existsSync(path.join(dir, 'node_modules/naga-wasm'))) {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('npm', ['install', '--prefix', dir, '--ignore-scripts', '--no-audit', '--no-fund', NAGA], { stdio: 'inherit' });
  }
  const naga = await import(pathToFileURL(path.join(dir, 'node_modules/naga-wasm/dist/node.js')).href);
  let ts = `/** 자동으로 만든 파일 — 고치지 말 것. 앱 GLSL 에서 tools/webgpu/gen-cloud-wgsl.js 가 옮김. 원문 ${hash} */\n
/** uniforms: 이름 → [vec4 칸, 성분 수]. stride: 레인마다 칸 수(레인 넷짜리만 count > stride). textures: 이름 → 바인딩(표본기는 +1). */
export interface GeneratedPass {
  wgsl: string;
  uniforms: Record<string, readonly [number, number]>;
  count: number;
  stride: number;
  textures: Record<string, number>;
}\n`;
  for (const [name, r] of Object.entries(all)) {
    fs.writeFileSync(path.join(ROOT, `.harness/webgpu-glsl/${name}.glsl`), r.glsl);
    let wgsl;
    try {
      wgsl = naga.translate({ from: 'glsl', to: 'wgsl', source: r.glsl, parseOptions: { stage: 'fragment', defines: {} } });
    } catch (e) {
      console.error(`✗ ${name}\n${e.formatted ?? e}`);
      process.exitCode = 1;
      continue;
    }
    if (r.library) wgsl = asLibrary(wgsl, r.library);
    ts += `\nexport const ${name}: GeneratedPass = {\n  uniforms: ${JSON.stringify(r.slots)},\n  count: ${r.count},\n  stride: ${r.stride},\n  textures: ${JSON.stringify(r.tex)},\n  wgsl: ${'/* wgsl */'} \`${wgsl.replace(/[`\\$]/g, '\\$&')}\`,\n};\n`;
    console.log(`✓ ${name} ${(wgsl.length / 1024).toFixed(1)} KB, 균일변수 ${r.count}칸, 텍스처 ${Object.keys(r.tex).join(' ') || '-'}`);
  }
  if (!process.exitCode) fs.writeFileSync(OUT, ts);
}
main().catch((e) => { console.error(e); process.exit(1); });
