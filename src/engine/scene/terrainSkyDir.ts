/**
 * **지형 하늘빛을 방위별로 적분합니다** (2026-12-17, 폰 하코다테 노을: 해 앞 역광 지형이 창백함).
 *
 * ## 왜
 *
 * 예전 하늘빛 몫은 `하늘 보임 평균 V × (0.5 + 0.5·n.y)` 였습니다 — 하늘이 모든 방향에서 똑같이 밝다는 가정.
 * DEM 굽기(terrainAmbient.ts)는 이미 8방위 지평선을 훑고도 평균 하나로 합쳐 방위 정보를 버렸습니다.
 * 해가 낮으면 해 쪽 하늘이 반대쪽보다 몇 배 밝아서, 해를 등진 사면(역광 실루엣)이나 해 쪽 하늘이 큰 산에
 * 막힌 자리는 하늘빛을 훨씬 덜 받아야 하는데 그대로 밝았습니다.
 *
 * ## 무엇을 하나
 *
 * - 굽기: 방위 8개마다 지평선 앙각을 아틀라스 칸 1·2 에 남깁니다(새 샘플러 없음).
 * - CPU(프레임마다, 해가 움직일 때만): 방위 8 × 고도 띠 3(0–15°, 15–40°, 40–90°)의 하늘 휘도를 맑은 하늘
 *   모형(`skyRadiance`)과 CIE 흐린 하늘 분포(1+2·sinθ)/3 를 운량으로 섞어 구하고, **평지 · 막힘 없음 = 1** 로 맞춥니다.
 * - 셰이더: 띠마다 지평선 위로 보이는 부분 × 그 방향 휘도 × 사면 법선 코사인을 더합니다.
 *   지형 · 사면 아래로 막힌 몫은 **기존 땅 반사(1 − uLookHemi)를 그대로** 받습니다 — 하늘이 균일하고
 *   막힘이 없으면 예전 식 `1 − uLookHemi·(1 − n.y)/2` 와 정확히 같습니다. 바뀌는 것은 방위 비대칭과 실제 가림뿐.
 *   땅 → 구름 밑면 반사 경로는 건드리지 않습니다.
 * - **색(2026-12-18)**: 칸마다 하늘 색(휘도로 나눈 RGB)을 구하고, 24칸 색이 늘어선 주축(가중 주성분) 위 위치 t(0..1)를
 *   셰이더가 휘도 × 코사인 가중으로 적분해 거리 판 A(8비트)에 적습니다. 합성(volumetricShaders)은
 *   `vtSky × 색(t) / 색(t_평지)` — 평지 · 막힘 없음이면 정확히 1, 해 쪽 사면은 해 쪽 하늘 색(노을이면 주황), 반대쪽은 푸른빛.
 *   흐림 몫은 평지 평균 색(무채 기울기 없음), 깊은 밤은 색 기울기 없음.
 */
import { Vector3 } from 'three';
import { skyRadiance } from '../../utils/weather/atmosphereSky';
import type { AtmosphereParams } from '../../utils/weather/atmosphereParams';

/** 띠 경계(라디안) — 0, 15°, 40°, 90°. 셰이더와 CPU 가 같은 값을 씁니다. */
const BAND_EDGES = [0, (15 * Math.PI) / 180, (40 * Math.PI) / 180, Math.PI / 2];
const SECTOR = Math.PI / 4;

/** 균일한 하늘 · 수평면 · 막힘 없음의 같은 구적(띠 가운데 한 점) 합 — 정규화 기준. */
const UNIFORM_FLAT = (() => {
  let s = 0;
  for (let b = 0; b < 3; b++) {
    const lo = BAND_EDGES[b], hi = BAND_EDGES[b + 1];
    s += 8 * SECTOR * (Math.sin(hi) - Math.sin(lo)) * Math.sin(0.5 * (lo + hi));
  }
  return s;
})();

/** 지평선 앙각 8개(라디안)를 받는 몸통 — 굽기가 없는 먼 지형은 0 을 넣음(가림 없이 방위 휘도 × 법선만). */
export const TERRAIN_SKY_DIR_CORE_GLSL = /* glsl */ `
uniform vec4 uSkyAzL[6];   // 방위 i · 띠 b 의 상대 휘도, 칸 k = i*3+b (평지 · 막힘 없음 = 1 로 정규화, terrainSkyDir.ts)
uniform vec4 uSkyAzT[6]; uniform float uSkyTFlat;   // 칸별 하늘 색의 주축 위치 t(0..1)와 평지 값
// 방위별 하늘빛: skyR = 보이는 하늘(휘도 × 법선 코사인) / 평지 기준, gndB = 지형 · 사면 아래로 막힌 코사인 몫(0..1).
void terrainSkyDirCore(float hz[8], vec3 n, out float skyR, out float gndB, out float skyT) {
  float be[4] = float[4](0.0, ${BAND_EDGES[1].toFixed(7)}, ${BAND_EDGES[2].toFixed(7)}, 1.5707963);
  float sR = 0.0, sU = 0.0, sT = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = (float(i) + 0.5) * 0.7853982;
    float dn = n.x * cos(a) + n.z * sin(a);   // 굽기와 같은 (동, 남) 방위
    for (int b = 0; b < 3; b++) {
      float lo = max(be[b], hz[i]), hi = be[b + 1];
      if (hi <= lo) continue;
      float th = 0.5 * (lo + hi);
      float w = 0.7853982 * (sin(hi) - sin(lo)) * max(0.0, n.y * sin(th) + dn * cos(th));
      int k = i * 3 + b;
      sR += w * uSkyAzL[k >> 2][k & 3];
      sT += w * uSkyAzL[k >> 2][k & 3] * uSkyAzT[k >> 2][k & 3];
      sU += w;
    }
  }
  skyR = sR / ${UNIFORM_FLAT.toFixed(6)};
  gndB = clamp(1.0 - sU / ${UNIFORM_FLAT.toFixed(6)}, 0.0, 1.0);
  skyT = sR > 1e-5 ? sT / sR : uSkyTFlat;   // 받은 하늘빛의 휘도 가중 색 위치
}
/** 하늘 몫(skyR)과 땅 반사 몫(gnd, 색 기울기 없음 = 평지 값)을 섞은 색 위치 — 거리 판 A 에 적음. */
float terrainSkyTint(float skyR, float skyT, float gnd) { return clamp((skyR * skyT + gnd * uSkyTFlat) / max(skyR + gnd, 1e-5), 0.0, 1.0); }
`;

/** 가까운 지형: DEM 굽기 아틀라스 칸 1·2 의 지평선 앙각을 읽음(uAmbTex · ambTileUv 가 앞에 있어야 함). */
export const TERRAIN_SKY_DIR_GLSL = TERRAIN_SKY_DIR_CORE_GLSL + /* glsl */ `
void terrainSkyDir(vec2 demUv, vec3 n, float fade, out float skyR, out float gndB, out float skyT) {
  vec4 hA = texture2D(uAmbTex, ambTileUv(demUv, 1.0)) * (1.5707963 * fade);
  vec4 hB = texture2D(uAmbTex, ambTileUv(demUv, 2.0)) * (1.5707963 * fade);
  terrainSkyDirCore(float[8](hA.x, hA.y, hA.z, hA.w, hB.x, hB.y, hB.z, hB.w), n, skyR, gndB, skyT);
}
`;

const lum = (c: { r: number; g: number; b: number }) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const D = Math.PI / 180;
let lastKey = '';
const table = new Float32Array(24).fill(1);
const tintT = new Float32Array(24).fill(0.5);
/** 합성(volumetricShaders)과 같이 쓰는 색 끝점 · 평지 위치 — 균일변수가 이 객체를 그대로 붙잡습니다. */
export const SKY_TINT = { a: new Vector3(1, 1, 1), b: new Vector3(1, 1, 1), flat: { value: 0.5 } };

/** 칸 색(휘도 1 로 맞춘 RGB 24개)을 가중 주성분 축에 투영 → t(0..1) · 끝점 색 · 평지 t. */
function fitTintAxis(ch: Float64Array, w: Float64Array): void {
  let ws = 0; const m = [0, 0, 0];
  for (let k = 0; k < 24; k++) { ws += w[k]; for (let c = 0; c < 3; c++) m[c] += w[k] * ch[k * 3 + c]; }
  for (let c = 0; c < 3; c++) m[c] /= Math.max(ws, 1e-12);
  const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k < 24; k++) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i * 3 + j] += w[k] * (ch[k * 3 + i] - m[i]) * (ch[k * 3 + j] - m[j]);
  let ax = [0.6, 0.1, -0.8];
  for (let it = 0; it < 24; it++) {
    const nx = [0, 1, 2].map(i => C[i * 3] * ax[0] + C[i * 3 + 1] * ax[1] + C[i * 3 + 2] * ax[2]);
    const l = Math.hypot(nx[0], nx[1], nx[2]);
    if (l < 1e-14) break;
    ax = nx.map(v => v / l);
  }
  let lo = Infinity, hi = -Infinity; const sp = new Float64Array(24);
  for (let k = 0; k < 24; k++) { sp[k] = (ch[k * 3] - m[0]) * ax[0] + (ch[k * 3 + 1] - m[1]) * ax[1] + (ch[k * 3 + 2] - m[2]) * ax[2]; lo = Math.min(lo, sp[k]); hi = Math.max(hi, sp[k]); }
  if (!(hi - lo > 2e-4)) { tintT.fill(0.5); SKY_TINT.a.set(1, 1, 1); SKY_TINT.b.set(1, 1, 1); SKY_TINT.flat.value = 0.5; return; }
  let tf = 0;
  for (let k = 0; k < 24; k++) { tintT[k] = (sp[k] - lo) / (hi - lo); tf += w[k] * tintT[k]; }
  SKY_TINT.a.set(m[0] + ax[0] * lo, m[1] + ax[1] * lo, m[2] + ax[2] * lo);
  SKY_TINT.b.set(m[0] + ax[0] * hi, m[1] + ax[1] * hi, m[2] + ax[2] * hi);
  SKY_TINT.flat.value = tf / Math.max(ws, 1e-12);
}

/** 방위 × 띠 상대 휘도 24개(평지 · 막힘 없음 = 1). 해 · 운량이 거의 안 바뀌면 지난 값을 돌려줍니다. */
export function terrainSkyDirTable(sunAltDeg: number, sunAzDeg: number, overcast: number, p: AtmosphereParams): Float32Array {
  const key = `${sunAltDeg.toFixed(1)}|${(sunAzDeg / 0.5).toFixed(0)}|${overcast.toFixed(2)}`;
  if (key === lastKey) return table;
  lastKey = key;
  // 깊은 밤(−10° → −16°)은 해 쪽 비대칭이 사라지므로 균일로 넘깁니다(달 · 도시 빛은 다른 항).
  const clearW = Math.min(1, Math.max(0, (sunAltDeg + 16) / 6));
  const ovc = Math.min(1, Math.max(0, overcast));
  const sS = Math.sin(sunAltDeg * D), cS = Math.cos(sunAltDeg * D);
  let clearSum = 0, ovcSum = 0;
  const clear = new Float64Array(24), cie = new Float64Array(24), chC = new Float64Array(72), wF = new Float64Array(24);
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * SECTOR;
    const azDeg = Math.atan2(Math.cos(a), -Math.sin(a)) / D;   // (동, 남) → 나침반 방위
    for (let b = 0; b < 3; b++) {
      const lo = BAND_EDGES[b], hi = BAND_EDGES[b + 1], th = 0.5 * (lo + hi);
      const wFlat = SECTOR * (Math.sin(hi) - Math.sin(lo)) * Math.sin(th);
      const cg = Math.sin(th) * sS + Math.cos(th) * cS * Math.cos((azDeg - sunAzDeg) * D);
      const gamma = Math.acos(Math.max(-1, Math.min(1, cg))) / D;
      const k = i * 3 + b;
      const rad = skyRadiance(th / D, gamma, sunAltDeg, p, 0);
      clear[k] = Math.max(0, lum(rad)); wF[k] = wFlat;
      const inv = clear[k] > 1e-12 ? 1 / clear[k] : 0;
      chC[k * 3] = inv > 0 ? Math.max(0, rad.r) * inv : 1; chC[k * 3 + 1] = inv > 0 ? Math.max(0, rad.g) * inv : 1; chC[k * 3 + 2] = inv > 0 ? Math.max(0, rad.b) * inv : 1;
      cie[k] = (1 + 2 * Math.sin(th)) / 3;
      clearSum += clear[k] * wFlat; ovcSum += cie[k] * wFlat;
    }
  }
  // 각각 평지 기준 1 로 맞춘 뒤 섞음 — 맑은 하늘의 분포와 흐린 하늘의 분포를 운량만큼.
  for (let k = 0; k < 24; k++) {
    const c = clearSum > 1e-12 ? (clear[k] * UNIFORM_FLAT) / clearSum : 1;
    const o = (cie[k] * UNIFORM_FLAT) / ovcSum;
    table[k] = 1 + clearW * ((1 - ovc) * c + ovc * o - 1);
  }
  // 색: 맑은 몫은 그 칸의 하늘 색, 흐린 몫 · 밤 몫은 평지 평균 색(기울기 없음). 가중 = 평지 코사인 × 휘도.
  const mC = [0, 0, 0]; let mW = 0;
  for (let k = 0; k < 24; k++) { const ww = wF[k] * clear[k]; mW += ww; for (let c = 0; c < 3; c++) mC[c] += ww * chC[k * 3 + c]; }
  for (let c = 0; c < 3; c++) mC[c] = mW > 1e-12 ? mC[c] / mW : 1;
  const ch = new Float64Array(72), wT = new Float64Array(24);
  for (let k = 0; k < 24; k++) {
    const c = clearSum > 1e-12 ? (clear[k] * UNIFORM_FLAT) / clearSum : 0;
    const wc = clearW * (1 - ovc) * c, wo = Math.max(0, table[k] - wc);
    for (let j = 0; j < 3; j++) ch[k * 3 + j] = (wc * chC[k * 3 + j] + wo * mC[j]) / Math.max(wc + wo, 1e-9);
    wT[k] = wF[k] * table[k];
  }
  fitTintAxis(ch, wT);
  return table;
}

/** 지형 재질 균일변수(`uSkyAzL`, vec4×6)에 넣습니다. */
/** `overcast` = 구름 덱이 하늘을 덮은 정도(1 − 덱 투과). 직달 막힘(해가 지면 1)을 섞은 값을 넣으면 늘 흐린 하늘 분포가 됨. */
export function updateTerrainSkyDir(u: Record<string, { value: unknown }>, sunAltDeg: number, sunAzDeg: number, overcast: number, p: AtmosphereParams): void {
  const arr = u.uSkyAzL?.value as Array<{ set: (x: number, y: number, z: number, w: number) => void }> | undefined;
  if (!arr) return;
  const t = terrainSkyDirTable(sunAltDeg, sunAzDeg, overcast, p);
  for (let j = 0; j < 6; j++) arr[j].set(t[j * 4], t[j * 4 + 1], t[j * 4 + 2], t[j * 4 + 3]);
  const at = u.uSkyAzT?.value as typeof arr | undefined;
  if (at) for (let j = 0; j < 6; j++) at[j].set(tintT[j * 4], tintT[j * 4 + 1], tintT[j * 4 + 2], tintT[j * 4 + 3]);
  if (u.uSkyTFlat) u.uSkyTFlat.value = SKY_TINT.flat.value;
}
