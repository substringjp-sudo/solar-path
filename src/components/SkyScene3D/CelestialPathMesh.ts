/**
 * CelestialPathMesh.ts
 *
 * 태양·달의 하루 궤적을 AR 가이드처럼 보이는 리본으로 렌더합니다.
 *
 * Why THREE.Line을 버렸나: 이전 구현은 LineBasicMaterial의 `linewidth: 2`를 썼는데,
 * 이 값은 WebGL/ANGLE에서 **완전히 무시됩니다.** 어떤 값을 넣어도 항상 1px
 * 헤어라인이 나옵니다. 궤적선이 초라해 보이던 직접적인 원인이 이것이었습니다.
 *
 * 대신 카메라를 향해 펼쳐지는 리본을 정점 셰이더에서 만듭니다. 화면상 두께가
 * 일정하게 유지되고, 다음 정보를 색으로 실어 나릅니다.
 *   - 지나간 구간은 흐리게, 앞으로 올 구간은 진하게
 *   - 현재 시각 위치에 밝은 마커
 *   - 정시마다 눈금
 *   - 지평선 아래 구간은 점선으로 (실제로는 보이지 않는 경로임을 알림)
 */
import * as THREE from 'three';
import { getSunPath, getMoonPath } from '../../utils/astronomy/celestial';
import { getApparentAltitude } from '../../utils/weather/sunsetPhysics';

// ⚠ 지형 링(475) 뒤, 태양(490) 앞에 위치하도록 반경을 478로 설정합니다.
// 이렇게 해야 지형 산 능선과 지면 뒤로 경로가 자연스럽게 차폐됩니다.
const PATH_RADIUS = 478;
/** 리본 반폭 (월드 단위). 반경 478에서 ±3.4면 약 0.8° — AR 가이드로 읽히는 두께입니다. */
const RIBBON_HALF_WIDTH = 3.4;

/**
 * 실제 태양·달 원반 근처에서 리본을 지우는 폭 (시간 단위).
 * FRAG의 nearMask 주석 참고 — 15°/시간 근사로 각도를 시간차로 바꿉니다.
 */
export const NEAR_FADE_INNER_HOURS = 0.12; // 약 1.8° 안쪽은 완전히 투명
export const NEAR_FADE_OUTER_HOURS = 0.4;  // 약 6° 밖에서 완전히 복귀

const VERT = `
precision highp float;

attribute float aSide;      // -1 / +1 (리본 좌우)
attribute float aHours;     // 자정 기준 경과 시간 0~24
attribute float aAltDeg;    // 그 지점의 고도각

uniform float uWidth;
uniform float uNowHours;

varying float vHours;
varying float vAltDeg;
varying float vAcross;

void main() {
  // 이웃 정점 방향을 쓰지 않고, 카메라 기준 접선의 수직으로 펼칩니다.
  // (경로가 구면 위에 있으므로 반경 방향과 접선의 외적이 곧 리본 폭 방향)
  vec3 p = position;
  vec3 radial = normalize(p);

  // 접선은 CPU에서 넣어준 다음 정점과의 차이 대신, 구면 상 근사로 구합니다.
  // normal 속성에 접선을 담아 전달했습니다.
  vec3 tangent = normalize(normal);
  vec3 side = normalize(cross(radial, tangent));

  vec3 worldPos = p + side * (aSide * uWidth);

  vHours = aHours;
  vAltDeg = aAltDeg;
  vAcross = aSide;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
}
`;

const FRAG = `
precision highp float;

uniform vec3  uColor;
uniform float uNowHours;
uniform float uOpacity;
uniform float uNearFadeInner;   // 이 시간차(시) 안쪽은 완전히 투명
uniform float uNearFadeOuter;   // 이 시간차 밖에서 완전히 보임

varying float vHours;
varying float vAltDeg;
varying float vAcross;

void main() {
  // 리본 단면 — 가운데가 진하고 가장자리로 부드럽게 사라짐
  float core = 1.0 - smoothstep(0.35, 1.0, abs(vAcross));

  // 지나간 시간은 흐리게, 다가올 시간은 진하게
  float dt = vHours - uNowHours;
  float past = smoothstep(-3.5, 0.0, dt);      // 과거일수록 0
  float timeFade = mix(0.28, 1.0, past);

  /**
   * **실제 태양·달 원반 근처를 투명하게.**
   *
   * 리본은 그 순간의 실제 위치를 지나므로, uNowHours 부근(dt≈0)에서
   * 태양·달 원반과 정확히 겹칩니다. 각지름이 리본 폭과 비슷해(둘 다
   * 약 0.5~0.8°) 원반을 거의 덮어버립니다.
   *
   * dt(시간차)를 각도의 대용으로 씁니다 — 태양·달의 겉보기 이동은 대략
   * 15°/시간이므로, uNearFadeInner=0.12h → 약 1.8°(원반 지름의 3~4배)
   * 안쪽은 완전히 비우고, uNearFadeOuter=0.4h → 약 6° 밖에서 완전히
   * 되살아납니다. 정확한 각거리가 아니라 근사치입니다 — 실제 이동 속도는
   * 위도·계절·시각에 따라 달라지지만, 이미 timeFade 등 다른 효과도 같은
   * 시간 기준을 쓰고 있어 일관됩니다.
   */
  float nearMask = smoothstep(uNearFadeInner, uNearFadeOuter, abs(dt));

  // 정시 눈금
  float tick = smoothstep(0.93, 1.0, abs(fract(vHours) * 2.0 - 1.0));

  // 이동 방향 화살표 (> > >) 마커 — 태양이 진행하는 방향(미래)으로 뾰족하게 가리킴
  float arrowFrac = fract(vHours * 1.5);
  float vShape = (1.0 - abs(vAcross)) * 0.16; // 리본 중앙이 미래 방향으로 뾰족한 V자
  float arrowLine = smoothstep(0.04, 0.0, abs(arrowFrac - vShape - 0.4)) * smoothstep(0.05, 0.2, 1.0 - abs(vAcross));

  // 지평선 아래 구간은 점선 처리 (보이지 않는 경로)
  float below = step(vAltDeg, 0.0);
  float dash = step(0.5, fract(vHours * 6.0));
  float belowMask = mix(1.0, dash * 0.45, below);

  float a = core * timeFade * belowMask * uOpacity;
  a += tick * core * 0.35;
  a += arrowLine * 0.75;
  // 근접 마스크는 마지막에 한 번만 곱합니다 — "현재 위치" 발광 마커도
  // 여기 포함해 실제 원반과 겹치는 밝은 점 자체를 없앱니다.
  a *= nearMask;

  if (a <= 0.004) discard;

  vec3 col = uColor + vec3(1.0) * (tick * 0.25 + arrowLine * 0.6);
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
}
`;

export interface PathRibbon {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
}

export interface CelestialPathsGroup {
  sun: PathRibbon;
  moon: PathRibbon;
  /** 관측자 발밑에서 태양 반대쪽으로 늘어나는 바닥 그림자 */
  groundShadowMesh: THREE.Mesh;
  containerGroup: THREE.Group;
  dispose: () => void;
}

function createRibbon(color: THREE.Color, maxPoints: number): PathRibbon {
  // 정점은 (경로점 × 2). 실제 값은 update에서 채웁니다.
  const count = maxPoints * 2;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geometry.setAttribute('aSide', new THREE.BufferAttribute(new Float32Array(count), 1));
  geometry.setAttribute('aHours', new THREE.BufferAttribute(new Float32Array(count), 1));
  geometry.setAttribute('aAltDeg', new THREE.BufferAttribute(new Float32Array(count), 1));

  const indices: number[] = [];
  for (let i = 0; i < maxPoints - 1; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  geometry.setIndex(indices);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: color },
      uWidth: { value: RIBBON_HALF_WIDTH },
      uNowHours: { value: 12 },
      uOpacity: { value: 0.85 },
      uNearFadeInner: { value: NEAR_FADE_INNER_HOURS },
      uNearFadeOuter: { value: NEAR_FADE_OUTER_HOURS },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  // 지면(-0.45) 및 지형(-0.35)보다 먼저 렌더링되어 지형 산/대지에 의해 깊이 차폐되도록 설정
  mesh.renderOrder = -0.5;

  return { mesh, material };
}

const MAX_POINTS = 128;

export function createCelestialPathsGroup(): CelestialPathsGroup {
  const containerGroup = new THREE.Group();
  containerGroup.name = 'celestialPathsGroup';

  const sun = createRibbon(new THREE.Color(1.0, 0.72, 0.25), MAX_POINTS);
  sun.mesh.name = 'sunPathRibbon';
  const moon = createRibbon(new THREE.Color(0.62, 0.78, 1.0), MAX_POINTS);
  moon.mesh.name = 'moonPathRibbon';
  moon.material.uniforms.uOpacity.value = 0.6;

  containerGroup.add(sun.mesh);
  containerGroup.add(moon.mesh);

  // 더미 바닥 그림자 메시 (사용자 요청으로 사각형 폴리곤 비활성화)
  const shadowGeo = new THREE.BufferGeometry();
  const shadowMat = new THREE.MeshBasicMaterial({ visible: false });
  const groundShadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
  groundShadowMesh.name = 'groundShadowMesh';
  groundShadowMesh.visible = false;

  return {
    sun,
    moon,
    groundShadowMesh,
    containerGroup,
    dispose: () => {
      [sun, moon].forEach(r => {
        r.mesh.geometry.dispose();
        r.material.dispose();
      });
      groundShadowMesh.geometry.dispose();
      (groundShadowMesh.material as THREE.Material).dispose();
    },
  };
}

const _v = new THREE.Vector3();
const _next = new THREE.Vector3();

function toVec(altDeg: number, azDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const a = (altDeg * Math.PI) / 180;
  const z = (azDeg * Math.PI) / 180;
  return out.set(
    PATH_RADIUS * Math.cos(a) * Math.sin(z),
    PATH_RADIUS * Math.sin(a),
    -PATH_RADIUS * Math.cos(a) * Math.cos(z)
  );
}

const RIBBON_T0 = new WeakMap<object, number>();

function fillRibbon(
  ribbon: PathRibbon,
  pts: { altitude: number; azimuth: number; time: Date }[],
  nowHours: number
): void {
  const geo = ribbon.mesh.geometry;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const side = geo.getAttribute('aSide') as THREE.BufferAttribute;
  const hrs = geo.getAttribute('aHours') as THREE.BufferAttribute;
  const alt = geo.getAttribute('aAltDeg') as THREE.BufferAttribute;

  const n = Math.min(pts.length, MAX_POINTS);
  if (n === 0) {
    geo.setDrawRange(0, 0);
    return;
  }
  const t0 = pts[0].time.getTime();
  RIBBON_T0.set(ribbon, t0);

  for (let i = 0; i < n; i++) {
    const p = pts[i];
    toVec(p.altitude, p.azimuth, _v);
    // 접선: 다음 점 방향 (마지막은 이전 점 기준)
    const j = i < n - 1 ? i + 1 : i - 1;
    const q = pts[Math.max(0, j)];
    toVec(q.altitude, q.azimuth, _next);
    if (i === n - 1) _next.sub(_v).multiplyScalar(-1).add(_v);
    const tangent = _next.clone().sub(_v).normalize();
    if (!isFinite(tangent.x) || tangent.lengthSq() < 1e-8) tangent.set(0, 1, 0);

    // 경로 시작(그 지역의 자정)부터 흐른 시간. UTC 시각을 쓰면 UTC+9 같은
    // 지역에서 궤적 한가운데에 23→0 불연속이 생겨 과거/미래 페이드가 뒤집힙니다.
    const hour = (p.time.getTime() - t0) / 3600000;

    for (const s of [0, 1]) {
      const idx = i * 2 + s;
      pos.setXYZ(idx, _v.x, _v.y, _v.z);
      nrm.setXYZ(idx, tangent.x, tangent.y, tangent.z);
      side.setX(idx, s === 0 ? -1 : 1);
      hrs.setX(idx, hour);
      alt.setX(idx, p.altitude);
    }
  }

  // 남는 정점은 마지막 점에 겹쳐 숨김
  for (let i = n; i < MAX_POINTS; i++) {
    for (const s of [0, 1]) {
      const idx = i * 2 + s;
      const prev = (n - 1) * 2 + s;
      pos.setXYZ(idx, pos.getX(prev), pos.getY(prev), pos.getZ(prev));
      nrm.setXYZ(idx, 0, 1, 0);
      side.setX(idx, 0);
      hrs.setX(idx, 0);
      alt.setX(idx, -90);
    }
  }

  geo.setDrawRange(0, (n - 1) * 6);
  pos.needsUpdate = true;
  nrm.needsUpdate = true;
  side.needsUpdate = true;
  hrs.needsUpdate = true;
  alt.needsUpdate = true;

  ribbon.material.uniforms.uNowHours.value = nowHours;
}

/**
 * 태양·달 궤적 리본 + 바닥 그림자 갱신.
 */
export function updateCelestialPaths(
  paths: CelestialPathsGroup,
  date: Date,
  lat: number,
  lng: number,
  sunAltitude: number,
  sunAzimuth: number
): void {
  // getSunPath/getMoonPath는 그 지역 자정부터 24시간을 훑으므로,
  // "지금"도 같은 기준(자정 이후 경과 시간)으로 맞춰야 합니다.
  fillRibbon(
    paths.sun,
    getSunPath(date, lat, lng).map(p => ({ ...p, altitude: getApparentAltitude(p.altitude) })),
    0
  );
  fillRibbon(paths.moon, getMoonPath(date, lat, lng), 0);
  setCelestialPathsNow(paths, date);

  // 바닥 그림자 비활성화
  const shadow = paths.groundShadowMesh;
  shadow.visible = false;
}

/**
 * 리본의 "지금" 시각(태양·달 원반 둘레를 비우는 기준)을 갱신합니다. 매 프레임 불러도 됩니다(균일변수 두 개).
 * ⚠ 예전에는 궤적을 다시 채울 때(1시간 넘게 바뀔 때)만 갱신해, 시간 슬라이더를 움직이면 비움 자리가
 * 실제 태양에서 최대 1시간(≈15°) 떨어져 있었습니다. 기준도 기기 시계(getHours)가 아니라 궤적이 시작한
 * 그 지역 자정(리본 정점의 시간과 같은 기준)에서 잰 시간으로 맞춥니다.
 */
export function setCelestialPathsNow(paths: CelestialPathsGroup, date: Date): void {
  for (const ribbon of [paths.sun, paths.moon]) {
    const t0 = RIBBON_T0.get(ribbon);
    if (t0 == null) continue;
    ribbon.material.uniforms.uNowHours.value = (date.getTime() - t0) / 3600000;
  }
}

/** 태양 둘레 비움 반지름(시간 단위: 15°/h 로 환산한 각)을 바꿉니다 — 보이는 태양 원반이 커졌을 때 함께 키움. */
export function setCelestialPathsNearFade(paths: CelestialPathsGroup, innerHours: number): void {
  const u = paths.sun.material.uniforms;   // 달 원반은 키우지 않으므로 태양 리본만
  u.uNearFadeInner.value = innerHours;
  u.uNearFadeOuter.value = innerHours + (NEAR_FADE_OUTER_HOURS - NEAR_FADE_INNER_HOURS);
}
