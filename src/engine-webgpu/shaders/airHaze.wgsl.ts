/**
 * airHaze.wgsl.ts — 눈앞 공기의 연무 · 안개가 가리는 몫과 더하는 빛. 하늘 · 구름 · 땅 셰이더가 같이 씁니다.
 * 산란 식은 앱의 GLSL(`HAZE_EVAL_REGION_GLSL` · `GROUND_FOG_GLSL`)을 **그 자리에서** WGSL 로 옮겨 쓰므로 앱 쪽을 고치면 여기도 바뀝니다(2026-12-27).
 */
import { HAZE_EVAL_REGION_GLSL } from '../../engine/volumetric/airRegion';
import { GROUND_FOG_GLSL } from '../../engine/volumetric/groundFog';
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { FOG_G } from '../../utils/weather/sunVisibility';

const NIGHT_W = PIPELINE_THRESHOLDS.sun.nightW;

const T: Record<string, string> = { float: 'f32', vec2: 'vec2<f32>', vec3: 'vec3<f32>', vec4: 'vec4<f32>' };
const topSplit = (s: string): string[] => {
  const out: string[] = []; let depth = 0, from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++; else if (s[i] === ')') depth--;
    else if (s[i] === ',' && depth === 0) { out.push(s.slice(from, i)); from = i + 1; }
  }
  return [...out, s.slice(from)];
};

/** 분기 · 반복 없는 GLSL 함수 하나를 WGSL 로. out 인자는 구조체로 돌려줌. 모르는 모양이면 던짐(조용히 틀린 그림을 만들지 않게). */
export function glslFnToWgsl(src: string, name: string): string {
  const m = new RegExp(`(void|float|vec3) ${name}\\(([^)]*)\\) \\{([\\s\\S]*?)\\n?\\}(?:\\n|$)`).exec(src);
  if (!m) throw new Error(`airHaze: ${name} 을 찾지 못함`);
  const args = m[2]!.split(',').map((a) => a.trim().split(/\s+/));
  const outs = args.filter((a) => a[0] === 'out').map((a) => [a[1]!, a[2]!]);
  const ins = args.filter((a) => a[0] !== 'out').map(([t, n]) => `${n}: ${T[t!]}`).join(', ');
  const body = m[3]!.replace(/\/\/.*$/gm, '').replace(/\bhighp /g, '');
  if (/[?{}]|\b(for|while|if)\b/.test(body)) throw new Error(`airHaze: ${name} 에 옮기지 못하는 문장이 있음`);
  const lines = body.split(';').map((s) => s.trim()).filter(Boolean).map((s) => {
    const d = /^(float|vec2|vec3|vec4) (.+)$/s.exec(s);
    return d ? topSplit(d[2]!).map((x) => { const e = /^\s*(\w+)\s*(?:=\s*([\s\S]+))?$/.exec(x)!; return `var ${e[1]}: ${T[d[1]!]}${e[2] ? ` = ${e[2]}` : ''};`; }).join(' ') : `${s};`;
  }).join('\n  ').replace(/\bvec([234])\(/g, 'vec$1<f32>(');
  if (!outs.length) return `fn ${name}(${ins}) -> ${T[m[1]!]} {\n  ${lines}\n}\n`;
  return `struct ${name}Out { ${outs.map(([t, n]) => `${n}: ${T[t!]}`).join(', ')} };
fn ${name}(${ins}) -> ${name}Out {
  ${outs.map(([t, n]) => `var ${n}: ${T[t!]};`).join(' ')}
  ${lines}
  return ${name}Out(${outs.map(([, n]) => n).join(', ')});
}
`;
}

/** 균일변수에 붙는 네 칸(WebGpuHaze.web.ts 의 writeHaze) */
export const AIR_HAZE_FIELDS = /* wgsl */ `
  // 연무 — p: 기둥 두께 · 색 지수 · 비대칭 · ω, l: 혼합층 몫/두께 · 꼭대기 · 번짐 · 위쪽 지수 높이(km), g: 지수 몫 · 땅(해발 km) · 지표 · 해 쪽 비율
  hazeP: vec4<f32>,
  hazeL: vec4<f32>,
  hazeG: vec4<f32>,
  // 땅 안개 — 소광(1/km) · 꼭대기(해발 km) · 번짐(km) · 연직 두께
  hazeF: vec4<f32>,`;

/** `u` 는 위 네 칸을 가진 균일변수 이름. CLOUD_GROUND(cloudUnderSky) · BRUNETON_COMMON · 대기 표 묶음 뒤에 둡니다. */
export function airHazeWgsl(u: string): string {
  const evalHaze = glslFnToWgsl(
    HAZE_EVAL_REGION_GLSL.replace(/void volEvalHaze\(/, 'void volEvalHaze(float airShadeR, float airSkyTR, float moonLightW, ')
      .replace(/hdKeep\([\d.]+\)/g, '1.0').replace(/\bhazeP\b/g, `${u}.hazeP`), 'volEvalHaze');
  const fog = GROUND_FOG_GLSL.replace(/\bfogP\b/g, `${u}.hazeF`);
  const D = (1 - FOG_G * FOG_G).toFixed(4);
  return /* wgsl */ `
${evalHaze}
${glslFnToWgsl(fog, 'volFogF')}
${glslFnToWgsl(fog, 'volFogFlux')}
fn hazeSoftplus(x: f32) -> f32 { return max(x, 0.0) + log(1.0 + exp(-abs(x))); }
// 해발 z(km) 위로 남은 연무 기둥 비율(앱 volHazeA) · 그 비율의 높이 미분(앱 volHazeN)
fn hazeAbove(z: f32) -> f32 {
  return ${u}.hazeL.x * ${u}.hazeL.z * hazeSoftplus((${u}.hazeL.y - z) / ${u}.hazeL.z)
       + ${u}.hazeG.x * exp(-(z - ${u}.hazeG.y) / ${u}.hazeL.w);
}
fn hazeDensity(z: f32) -> f32 {
  return ${u}.hazeL.x / (1.0 + exp(clamp((z - ${u}.hazeL.y) / ${u}.hazeL.z, -40.0, 40.0)))
       + ${u}.hazeG.x / ${u}.hazeL.w * exp(-(z - ${u}.hazeG.y) / ${u}.hazeL.w);
}
// 파장별(640 · 550 · 460 nm) 배율 — 비 · 눈 · 안개 물방울은 색 지수가 작아 회색
fn hazeTint(alpha: f32) -> vec3<f32> { return pow(vec3<f32>(640.0, 550.0, 460.0) / 550.0, vec3<f32>(-alpha)); }

struct AirHaze { trans: vec3<f32>, light: vec3<f32> };
// 오르는 시선이 높이 zEnd(해발 km)까지 지나는 (연무 대기질량, 끝점 위로 남은 기둥, 안개 두께)
fn hazePathUp(zE: f32, s: f32, zEnd: f32) -> vec3<f32> {
  let sp = max(s, 0.0);
  let aEnd = hazeAbove(max(zEnd, zE));
  var fog = 0.0;
  let dT = ${u}.hazeF.y + 6.0 * ${u}.hazeF.z - zE;
  if (${u}.hazeF.x > 0.0 && dT > 0.0) {
    let L = (sqrt(sp * sp + dT / 3180.0) - sp) * 6360.0;
    fog = min(${u}.hazeF.x * L * clamp((volFogF(zE + dT) - volFogF(zE)) / dT, 0.0, 1.0), 60.0);
  }
  return vec3<f32>((hazeAbove(zE) - aEnd) / (sp + 0.045 * exp(-18.0 * sp)), aEnd, fog);
}
// air = 그 시선 공기의 (구름 그늘, 확산광 몫). dirScale 0 = 땅 · 건물 앞(해 둘레 앞산란이 물체를 뚫고 빛나지 않게)
fn airHaze(rd: vec3<f32>, sunDir: vec3<f32>, r0: f32, zE: f32, path: vec3<f32>, air: vec2<f32>, nightE: vec3<f32>, dirScale: f32) -> AirHaze {
  let up = vec3<f32>(0.0, 1.0, 0.0);
  let muS = clampCosine(sunDir.y);
  let sunTop = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transmittanceTex, linearSamp, r0, muS)
             * atm.sunRadToLum.xyz * smoothstep(-0.04, 0.06, sunDir.y);
  let skyTop = sampleIrradiance2D(atm, irradianceTex, linearSamp, r0, muS) * atm.skyRadToLum.xyz;
  let sunE = sunTop * (1.0 - air.x);
  let skyE = cloudUnderSky(sunTop * max(sunDir.y, 0.0), skyTop, air.x, air.y) + nightE;
  let h = volEvalHaze(air.x, air.y, 0.0, rd, up, sunDir, sunE, skyE, path.xy, hazeAbove(zE), dirScale);
  var o: AirHaze;
  o.trans = h.outT;
  o.light = h.outL;
  if (path.z > 0.001) {
    let fT = exp(-path.z);
    let above = smoothstep(0.0, 0.5, (zE - ${u}.hazeF.y) * ${u}.hazeF.x / max(${u}.hazeF.w, 1e-4));
    let f = volFogFlux(zE, sunDir.y, 1.0, sunE, skyE);
    let cosS = dot(rd, sunDir);
    let mv = max(-rd.y, 0.0) / max(sunDir.y, 0.06) * above;
    let wide = ${D} * f.dirT * (0.0627 / pow(1.2116 - 0.92 * cosS, 1.5)) / (1.0 + ${D} * mv);
    let peak = (1.0 - ${D}) * pow(f.dirT, 1.0 / ${D}) * (0.01075 / pow(1.8649 - 1.86 * cosS, 1.5)) / (1.0 + mv) * dirScale;
    let fogL = mix(f.fluxU, f.fluxD, clamp(0.5 + 0.75 * rd.y, 0.0, 1.0)) * 0.3183 + sunE * (wide + peak);
    o.light = o.light * fT + fogL * mix(vec3<f32>(1.0), h.outT, above) * (1.0 - fT);
    o.trans *= fT;
  }
  return o;
}
// 밤 공기빛 · 달빛이 연무에 주는 조도(하늘 셰이더의 밤하늘 밝기와 같은 값)
fn hazeNightE(sunAlt: f32, moonY: f32, moonFrac: f32) -> vec3<f32> {
  let nightW = 1.0 - smoothstep(${NIGHT_W[0].toFixed(2)}, ${NIGHT_W[1].toFixed(2)}, sunAlt);
  let moonUp = smoothstep(-0.02, 0.08, moonY) * moonFrac;
  return PI * (vec3<f32>(0.00045, 0.00068, 0.00115) * (0.5 * nightW) + vec3<f32>(0.00095, 0.00130, 0.00200) * (0.6 * moonUp));
}
`;
}
