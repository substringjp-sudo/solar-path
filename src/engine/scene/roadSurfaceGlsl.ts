/**
 * roadSurfaceGlsl.ts — 도로 메시(`roadSurfaceMesh.ts` · `farRoads.ts`)를 땅 셰이더에 얹는 GLSL 조각.
 *
 * 도로는 땅 격자 뒤에 붙은 정점이라 땅 셰이더가 그대로 칠합니다(빛 · 안개 · 그림자가 땅과 같음).
 * 차선 · 정지선 · 횡단보도는 정점에 실린 자료에서 화소마다 계산합니다. WGSL 쪽 같은 규칙은 `roads.wgsl.ts`.
 *
 * rdRoad = (높이, 조각 크기 + 층 × ROAD_LAYER) · 조각 크기 0 = 땅 격자. 자리는 도시 지도 기준이라 눈 쪽으로 옮깁니다.
 * vIsRoad = 이 화소에서 도로가 차지하는 몫(0 = 땅, 1 = 가까운 도로, 사이 = 화소보다 가는 먼 도로).
 */
import { LANES_OF_FIELD } from '../../utils/buildings/roadLampAlign';
import { ROAD_CODE, ROAD_DRAPE_BASE, ROAD_DRAPE_T, ROAD_LAYER, ROAD_SPAN_T } from '../../utils/buildings/roadSurfaceMesh';
import { ROAD_UNPACK_GLSL } from '../../utils/buildings/meshVerts';
import { RADIUS_FAR, RADIUS_NEAR, RADIUS_REF_FAR_M, RADIUS_REF_NEAR_M } from './groundProjection';

const f = (v: number) => v.toFixed(1);

/** 먼 지형 자료에 없는 인공섬 · 매립지는 깊은 바다 바닥으로 읽힘 → 길 · 건물이 이만큼 아래면 수면에 놓음(m). 바다보다 낮은 간척지(-7 m 까지)는 그대로 */
export const SEABED_M = [-8, -12] as const;
/** 길이 놓이는 높이. hGround = 땅, lift = 땅에서 띄움(m). 다리(ROAD_SPAN_T 초과)는 물 위에서만 수면부터 띄우고 땅에서는 땅에 붙음. WGSL 짝: roads.wgsl.ts */
/** 물 위 먼 다리의 최소 옆면 두께: 화면 높이의 1/450. 얇은 판이라 비스듬히 보면 한 화소가 안 돼 점선으로 끊김 */
export const SPAN_SIDE_TAN = 0.0044;
const ROAD_SEAT_GLSL = /* glsl */ `
float rd_seat(float hGround, float lift) {
  if (lift > ${f(ROAD_SPAN_T)}) return max(hGround, 0.0) + mix(lift, 0.6, smoothstep(0.0, 4.0, hGround));
  return mix(hGround, 0.0, smoothstep(${f(-SEABED_M[0])}, ${f(-SEABED_M[1])}, -hGround)) + lift;
}
`;

export const ROAD_VERT_HEAD = /* glsl */ `${ROAD_UNPACK_GLSL}${ROAD_SEAT_GLSL}uniform vec2 uUrbanEyeOffset;
varying float vIsRoad;
varying vec4 vRoadAttr;
invariant gl_Position;
`;

/** 눈 높이 식(eyeM)을 받아 자리 · 깊이 · 고도를 정합니다. 앞에 g, r 이 있어야 하고 d, h 를 만듭니다. */
export const roadVertMain = (eyeM: string): string => /* glsl */ `
  vIsRoad = 0.0;
  vRoadAttr = vec4(0.0);
  float rdFull = 0.0, rdSide = 0.0;
  if (rdRoad.y > 0.0) {
    vRoadAttr = rdAttr;
    vIsRoad = 1.0;
    g -= uUrbanEyeOffset;
    float rRailBit = rdAttr.w >= ${f(ROAD_CODE.RAIL)} ? ${f(ROAD_CODE.RAIL)} : 0.0;
    float rBaseCode = rdAttr.w - rRailBit;
    if (rBaseCode >= ${f(ROAD_CODE.FAR)}) {
      // 먼 리본: 정점이 가운데 줄에 겹쳐 있어 옆으로 벌립니다. 화소보다 가늘면 화소만큼 넓히고 그 몫만큼 옅게.
      float fade = floor(rBaseCode / 64.0) - ${f(ROAD_CODE.FAR / 64)};
      vec2 side = vec2(cos(rdAttr.y), sin(rdAttr.y));
      float dc = max(length(g), 1.0), rad = dot(side, g / dc), up = clamp(${eyeM} / dc, 0.004, 1.0);
      float seen = sqrt(max(0.0, 1.0 - rad * rad) + rad * rad * up * up);
      float widen = clamp(0.0014 * dc / (projectionMatrix[1][1] * max(1.0, abs(rdAttr.x)) * seen), 1.0, 16.0);
      rdSide = max(0.0, rad * sign(rdAttr.x)) * ${SPAN_SIDE_TAN} * dc / projectionMatrix[1][1];
      g += side * rdAttr.x * widen;
      rdFull = clamp(fade / 63.0, 0.0, 1.0);
      vIsRoad = rdFull / widen;
      vRoadAttr.w = rBaseCode - 64.0 * fade + rRailBit;
    }
  }
  float d = max(length(g), 0.001);
  if (rdRoad.y > 0.0) {
    // 깊이는 거리의 로그라, 큰 삼각형 가운데는 실제보다 멀게 잡힙니다. 그 오차 상한(반경 폭/8 · (크기/거리)²)만큼 앞으로 당깁니다.
    float rk = ${((RADIUS_FAR - RADIUS_NEAR) / Math.log(RADIUS_REF_FAR_M / RADIUS_REF_NEAR_M)).toFixed(3)};
    r = clamp(${f(RADIUS_NEAR)} + rk * log(max(d, ${RADIUS_REF_NEAR_M.toFixed(2)}) / ${RADIUS_REF_NEAR_M.toFixed(2)}), ${f(RADIUS_NEAR)}, ${f(RADIUS_FAR)});
    float rl = floor(rdRoad.y / ${f(ROAD_LAYER)});   // 겹치는 도로끼리의 층
    float rs = (rdRoad.y - rl * ${f(ROAD_LAYER)}) / d;
    r -= min(0.25 * r, 0.045 + 0.025 * rl + rk * 0.04 * rs * rs * (1.0 + 0.25 * rl));
  }
  float h = rdRoad.y > 0.0 ? (rdRoad.x < ${f(ROAD_DRAPE_T)} ? rd_seat(fieldElev(g), rdRoad.x - (${f(ROAD_DRAPE_BASE)})) : rdRoad.x) : fieldElev(g);
  // 물 위의 다리: 옅게 섞을 땅색이 없으므로 화소를 그대로 채우고, 먼 쪽 가장자리를 세워 옆면 두께를 줌
  if (rdRoad.y > 0.0 && rdRoad.x < ${f(ROAD_DRAPE_T)} && rdRoad.x - (${f(ROAD_DRAPE_BASE)}) > ${f(ROAD_SPAN_T)} && h - (rdRoad.x - (${f(ROAD_DRAPE_BASE)})) < 0.01) { vIsRoad = rdFull; h += rdSide; }
`;

/** 큰 삼각형에서도 자리(vGround)가 원근대로 이어지게 w 를 실제 거리로 — 화면 자리와 깊이는 그대로입니다. */
export const ROAD_VERT_PERSP = '  if (rdRoad.y > 0.0) gl_Position *= vSlantM / r;\n';

const bit = (n: number) => `(mod(floor(c / ${f(n)}), 2.0) > 0.5)`;

/** 프래그먼트 공용. */
export const ROAD_FRAG_GLSL = /* glsl */ `
varying float vIsRoad;
varying vec4 vRoadAttr;
float rs_line(float x, float c, float w, float fw) {
  return clamp((min(x + 0.5 * fw, c + 0.5 * w) - max(x - 0.5 * fw, c - 0.5 * w)) / max(fw, 1e-3), 0.0, 1.0);
}
float rs_span(float x, float lo, float hi, float fw) { return rs_line(x, 0.5 * (lo + hi), hi - lo, fw); }
// 점선: 주기 per 안에서 앞 on 만큼. 화소가 주기보다 크면 평균.
float rs_dash(float x, float on, float per, float fw) {
  return mix(rs_line(mod(x, per), 0.5 * on, on, fw), on / per, smoothstep(0.5 * per, per, fw));
}
float rs_code() {
  float c = floor(vRoadAttr.w + 0.5);
  return c >= ${f(ROAD_CODE.RAIL)} ? c - ${f(ROAD_CODE.RAIL)} : c;
}
bool rs_isRail() { return floor(vRoadAttr.w + 0.5) >= ${f(ROAD_CODE.RAIL)}; }
/** x = 아스팔트, y = 보도 · 콘크리트, z = 연석(셋의 합 1). px = 가로 화소 발자국(m). */
vec3 rs_cover(float px) {
  float c = rs_code();
  if (c < 0.5) return vec3(0.0, 1.0, 0.0);
  if (!${bit(ROAD_CODE.WALK)}) return vec3(1.0, 0.0, 0.0);
  if (c >= ${f(ROAD_CODE.FAR)}) return vec3(0.0, 1.0, 0.0);
  float k = 1.0 - rs_span(abs(vRoadAttr.x) - vRoadAttr.z, 0.24, 1e4, px);
  return vec3(0.0, 1.0 - k, k);
}
/** 차선: x = 흰 칠, y = 노란 칠, z = 연석까지 거리(m, 차도 안 > 0 · 보도 < 0 · 모름 100). fw = (가로, 진행) 화소 발자국(m). */
vec3 rs_marks(vec2 fw) {
  float c = rs_code();
  if (c >= ${f(ROAD_CODE.FAR)} || c < 0.5) return vec3(0.0, 0.0, 100.0);
  float off = vRoadAttr.x, d = vRoadAttr.y, half_ = vRoadAttr.z, ao = abs(off);
  if (${bit(ROAD_CODE.JUNCTION)}) return vec3(0.0, 0.0, 100.0);
  if (${bit(ROAD_CODE.WALK)}) return vec3(0.0, 0.0, half_ - ao);
  float laneBits = floor(mod(c, 64.0) / 8.0), lanes = ${LANES_OF_FIELD.glsl('laneBits')}, fo = max(fw.x, 0.01), fa = max(fw.y, 0.01);
  bool oneway = ${bit(ROAD_CODE.ONEWAY)}, cross_ = ${bit(ROAD_CODE.CROSS)}, stop = ${bit(ROAD_CODE.STOP)}, warm = ${bit(ROAD_CODE.YELLOW)};
  bool open = off > 0.0 ? ${bit(ROAD_CODE.OPEN_POS)} : ${bit(ROAD_CODE.OPEN_NEG)};
  float white = 0.0, yellow = 0.0;
  float cw = cross_ ? (half_ > 7.0 ? 5.0 : 3.6) : 0.0;   // 횡단보도 길이(진행 방향)
  float stopAt = cw + (cross_ ? 2.0 : 0.6);
  // 횡단보도: 폭 50 cm, 간격 50 cm
  if (cross_) white = rs_dash(off + 0.25, 0.5, 1.0, fo) * rs_span(ao, -1.0, half_ - 0.35, fo) * rs_span(d, 0.3, cw, fa);
  if (stop && (off > 0.0 ? ${bit(ROAD_CODE.APPROACH_POS)} : ${bit(ROAD_CODE.APPROACH_NEG)}))
    white = max(white, rs_span(ao, oneway ? -1.0 : 0.15, half_ - 0.35, fo) * rs_line(d, stopAt + 0.22, 0.45, fa));
  if (lanes > 1.5) {
    float body = stop || cross_ ? rs_span(d, stopAt + 0.45, 1e4, fa) : 1.0;
    float laneW = (2.0 * half_ - 1.0) / lanes;
    // 가장자리선(실선 15 cm). 일방통행 차도의 왼쪽은 중앙선 쪽이라 노란색
    float edge = open ? 0.0 : body * rs_line(ao, half_ - 0.45, 0.15, fo);
    if (oneway && warm && lanes > 2.5 && off < 0.0) yellow = edge; else white = max(white, edge);
    // 중앙선: 4차로 이상 두 줄, 2차로 한 줄
    if (!oneway) {
      float ctr = body * (lanes > 3.5 ? rs_line(ao, 0.17, 0.14, fo) : rs_line(off, 0.0, 0.15, fo));
      if (warm) yellow = max(yellow, ctr); else white = max(white, ctr);
    }
    // 차로 경계: 3 m 칠 · 5 m 빈 점선, 정지선 앞 25 m 는 실선
    float k = oneway ? abs(fract(off / laneW + 0.5 * lanes + 0.5) - 0.5) * laneW : abs(fract(ao / laneW + 0.5) - 0.5) * laneW;
    float inner = step(0.5 * laneW, half_ - 0.5 - ao) * (oneway ? 1.0 : step(0.5 * laneW, ao));
    float solid = stop || cross_ ? 1.0 - smoothstep(25.0, 25.5, d - stopAt) : 0.0;
    white = max(white, body * inner * rs_line(k, 0.0, 0.15, fo) * max(rs_dash(d, 3.0, 8.0, fa), solid));
  }
  return vec3(white, yellow, open ? 100.0 : half_ - ao);
}
`;
