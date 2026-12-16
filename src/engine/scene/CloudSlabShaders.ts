/**
 * CloudSlabShaders.ts — 볼륨 구름 슬랩 · 지평선 굽기 · 노이즈 GLSL 셰이더 모듈.
 */
import { EARTH_RADIUS_KM_GLSL } from '../../utils/earth';
import { ATMOSPHERE_GLSL, SOLAR_BEAM_SCALE } from '../../utils/weather/atmosphere';
import { DEM_GLSL, demGlsl } from '../../utils/terrain/demTiles';
import { FIELD_RINGS, FIELD_SPOKES, FAR_FIELD_RINGS, FAR_FIELD_FAR_M } from './TerrainField';
import { FIELD_FOOT_M, FIELD_HINGE_M, FIELD_INNER_RINGS } from './groundProjection';
import { TERRAIN_DIST_GLSL } from './SceneComposer';
import { BEAM_LUT_N, BEAM_LUT_SPAN, HORIZON_BINS, CIRRUS_FALL_DEPTH_KM, CIRRUS_FALL_SPEED_MPS, CLOUD_SLAB_GLSL, SLAB_TERRAIN_GLSL, HORIZON_LO_DEG, HORIZON_SPAN_DEG } from './CloudSlabCommon';
import { SLAB_FRAG_1 } from './CloudSlabFrag1';
import { SLAB_FRAG_2 } from './CloudSlabFrag2';
import { SLAB_FRAG_3 } from './CloudSlabFrag3';
export { BEAM_LUT_N, BEAM_LUT_SPAN, HORIZON_BINS, CLOUD_SLAB_GLSL, SLAB_TERRAIN_GLSL, HORIZON_LO_DEG, HORIZON_SPAN_DEG };


// ⚠ 깊이는 **먼 쪽**(≈1)에 둡니다(§96). 한 번에 그리는 경로(배율 1)에서 지형은 불투명 큐라
//   renderOrder 와 상관없이 구름보다 먼저 그려집니다. 하늘 구름 판이 깊이 검사를 켜고 가장
//   먼 깊이에 서 있으면, 지형이 그려진 화소에서 저절로 빠집니다(산이 구름 앞). 운해 판
//   (meshBelow)은 깊이 검사를 끄고 지형 위에 얹습니다.
export const SLAB_VERT = `
void main(){ gl_Position = vec4(position.xy, 0.99999, 1.0); }
`;


/**
 * **지형 지평선 굽기** (§84) — 방위마다 땅이 올라오는 가장 높은 고도각.
 *
 * 올려다보는 하늘의 가림(tBlockSky)은 화소마다 DEM 을 80걸음 걷습니다. 하늘
 * 전부를 걸으면 슬랩 한 장이 32% 무거워졌습니다(측정). 그런데 걸어서 막힐 수
 * 있는 화소는 **땅의 지평선 아래**뿐입니다. 그래서 패치를 받을 때 한 번,
 * 방위 512칸마다 지평선을 굽고, 그 위의 화소는 걷지 않습니다.
 *
 * 한 줄짜리 렌더 타깃에 굽습니다(RGBA8 — 모바일에 부동소수 타깃이 없을 수
 * 있음). 고도각 −20°~70° 를 16비트로 R·G 에 싣습니다.
 */
// HORIZON_BINS 는 아래 export 된 상수를 사용합니다
export const HORIZON_BAKE_FRAG = `
precision highp float;
const float SLAB_R_EARTH = ${EARTH_RADIUS_KM_GLSL};
${SLAB_TERRAIN_GLSL}
const float HB = ${HORIZON_BINS}.0;
// 앱 TerrainField 격자(SkyScene3D: rings = FIELD_RINGS + FAR_FIELD_RINGS, farM = FAR_FIELD_FAR_M,
// 살 FIELD_SPOKES)와 groundProjection.ringDistanceM 의 두 구간 로그 간격.
const float MESH_SPOKES = ${FIELD_SPOKES}.0;
const int   MESH_RINGS_I = ${FIELD_RINGS + FAR_FIELD_RINGS};
const float MESH_RINGS = ${FIELD_RINGS + FAR_FIELD_RINGS}.0;
const float MESH_INNER = ${FIELD_INNER_RINGS}.0;
const float MESH_FOOT = ${FIELD_FOOT_M};
const float MESH_HINGE = ${FIELD_HINGE_M}.0;
const float MESH_FAR = ${FAR_FIELD_FAR_M}.0;
void main(){
  float az = (floor(gl_FragCoord.x) + 0.5) / HB * 6.2831853;
  vec2 hz = vec2(sin(az), -cos(az));          // (동, 남) — 북이 −z
  float eyeM = slab_terrainM(vec2(0.0)) + uEyeHeightM;
  float best = -1.5;                          // 라디안, 아주 낮게 시작
  // 0.5m ~ 70km 로그 간격 512걸음 — 간격이 거리의 2.4% 라 줌 9 화소보다 촘촘합니다.
  for (int i = 0; i < 512; i++){
    float d = 0.5 * pow(140000.0, float(i) / 511.0);
    float h = slab_terrainM(hz * d);
    if (h < -1e3) continue;
    float drop = d * d / (2.0 * SLAB_R_EARTH * 1000.0);
    best = max(best, atan(h - eyeM - drop, d));
  }
  // ── 그려진 지형 격자의 능선 (§94) ─────────────────────────────────────────
  // 앱의 TerrainField 는 고리 × 살 **꼭짓점**에서만 높이를 읽고 그 사이를 곧게
  // 잇습니다. 봉우리가 꼭짓점 사이에 걸리면 그려진 능선이 자료보다 낮습니다
  // (요네자와 해 뜨는 쪽 최대 0.35°). 자료 능선으로 구름을 자르면 그 틈에서
  // 구름도 산도 없는 하늘이 드러났습니다 — 그래서 같은 꼭짓점으로 한 번 더 굽습니다.
  float jf = az / 6.2831853 * MESH_SPOKES;
  float j0 = floor(jf), tj = jf - j0;
  float a0 = j0 / MESH_SPOKES * 6.2831853, a1 = (j0 + 1.0) / MESH_SPOKES * 6.2831853;
  vec2 hz0 = vec2(sin(a0), -cos(a0)), hz1 = vec2(sin(a1), -cos(a1));
  float mesh = -1.5;
  for (int k = 0; k < MESH_RINGS_I; k++){
    float kf = float(k);
    float d = kf < MESH_INNER
      ? MESH_FOOT * pow(MESH_HINGE / MESH_FOOT, kf / MESH_INNER)
      : MESH_HINGE * pow(MESH_FAR / MESH_HINGE, (kf - MESH_INNER) / (MESH_RINGS - MESH_INNER - 1.0));
    float h0 = slab_terrainM(hz0 * d), h1 = slab_terrainM(hz1 * d);
    if (h0 < -1e3 || h1 < -1e3) continue;
    float drop = d * d / (2.0 * SLAB_R_EARTH * 1000.0);
    mesh = max(mesh, mix(atan(h0 - eyeM - drop, d), atan(h1 - eyeM - drop, d), tj));
  }
  float v = clamp((degrees(best) - (${HORIZON_LO_DEG})) / ${HORIZON_SPAN_DEG}, 0.0, 1.0) * 65535.0;
  float hi = floor(v / 256.0);
  float vm = clamp((degrees(mesh) - (${HORIZON_LO_DEG})) / ${HORIZON_SPAN_DEG}, 0.0, 1.0) * 65535.0;
  float him = floor(vm / 256.0);
  gl_FragColor = vec4(hi / 255.0, (v - hi * 256.0) / 255.0, him / 255.0, (vm - him * 256.0) / 255.0);
}
`;

export const SLAB_FRAG = SLAB_FRAG_1 + SLAB_FRAG_2 + SLAB_FRAG_3;

