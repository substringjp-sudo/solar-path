/**
 * roadPits.ts — 지하차도 어귀 구덩이를 땅 셰이더에 넘기는 형식과 판정식(WebGL · WebGPU 공용). 목록은 roadMask.ts 가 만듭니다.
 */
/** 구멍이 노면 밖으로 나가는 폭(옹벽 두께 안) */
export const PIT_MARGIN_M = 0.3;
/** 지도 G 가 이보다 작으면 둘레에 구덩이가 없음(roadMask.ts PIT_NEAR 아래) */
const PIT_GATE = 0.385;
/** 셰이더에 좌표로 넘기는 구덩이 선분 수(가까운 순). 넘치는 먼 것은 지도 칸으로만 뚫음 */
export const PIT_MAX = 20;
export const PIT_VEC4S = PIT_MAX + PIT_MAX / 4;
/**
 * vec4s: 앞 PIT_MAX 칸 = 선분 (ax, az, bx, bz), 뒤 PIT_MAX/4 칸 = 반폭 + 64 · (시작이 반듯한 끝) + 128 · (끝이 반듯한 끝). 0 = 없음.
 * reachM 보다 먼 곳은 선분 목록에 빠진 것이 있을 수 있음.
 */
export interface PitList { vec4s: Float32Array; reachM: number }

/** 구덩이 안인가: g = 지도 중심에서 잰 자리(동, 남 m), mark = 지도 G(0 ~ 1). uPits · uPitReach 를 씀 */
export const PIT_GLSL = /* glsl */ `
bool rm_inPit(vec2 g, float mark) {
  if (mark < ${PIT_GATE}) return false;
  if (dot(g, g) > uPitReach * uPitReach) return mark > 0.90;
  for (int i = 0; i < ${PIT_MAX}; i++) {
    float c = uPits[${PIT_MAX} + i / 4][i - (i / 4) * 4];
    if (c <= 0.0) break;
    float tail = step(128.0, c); c -= 128.0 * tail;
    float head = step(64.0, c); c -= 64.0 * head;
    vec4 s = uPits[i];
    vec2 e = s.zw - s.xy, q = g - s.xy;
    float l = max(length(e), 1e-3);
    e /= l;
    float t = dot(q, e), over = max(-t, t - l), w = abs(q.x * e.y - q.y * e.x);
    bool flatEnd = (t < 0.0 ? head : tail) > 0.5;
    if (over <= 0.0 ? w < c : (flatEnd ? (over < ${PIT_MARGIN_M.toFixed(1)} && w < c) : length(vec2(w, over)) < c)) return true;
  }
  return false;
}
`;
/** 같은 식(WGSL). terrainExtra.pits · pitReach 를 씀 */
export const PIT_WGSL = /* wgsl */ `
fn rmInPit(g: vec2<f32>, mark: f32) -> bool {
  if (mark < ${PIT_GATE}) { return false; }
  let reach = terrainExtra.pitReach.x;
  if (dot(g, g) > reach * reach) { return mark > 0.90; }
  for (var i = 0; i < ${PIT_MAX}; i++) {
    var c = terrainExtra.pits[${PIT_MAX} + i / 4][i % 4];
    if (c <= 0.0) { break; }
    let tail = step(128.0, c); c -= 128.0 * tail;
    let head = step(64.0, c); c -= 64.0 * head;
    let s = terrainExtra.pits[i];
    let q = g - s.xy;
    let l = max(length(s.zw - s.xy), 1e-3);
    let e = (s.zw - s.xy) / l;
    let t = dot(q, e);
    let over = max(-t, t - l);
    let w = abs(q.x * e.y - q.y * e.x);
    let flatEnd = select(tail, head, t < 0.0) > 0.5;
    let round = length(vec2<f32>(w, over)) < c;
    if (select(select(round, over < ${PIT_MARGIN_M.toFixed(1)} && w < c, flatEnd), w < c, over <= 0.0)) { return true; }
  }
  return false;
}
`;
