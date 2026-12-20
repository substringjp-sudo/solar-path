/**
 * ToyboxField.ts — 샌드박스 토이박스 5종 주기적 3D 하늘 이벤트 렌더러.
 *
 * 1. 유성우 (meteor)    : 밤/박명 복사점 방향성 유성 꼬리 스트릭
 * 2. 비행기 (airplane)  : 상공 여객기 항법등(적/녹/점멸 스트로브) + 기상 연동 비행운 리본
 * 3. 불꽃놀이 (fireworks): 시야 전방 중거리 발사·방사/버들 폭발 파티클(지형·건물 깊이 가림)
 * 4. 번개 (lightning)   : 구름→지면 지그재그 분기 낙뢰 + 다중 재방전 깜빡임 + 구름 섬광
 * 5. 무지개 (rainbow)   : 대일점(antisolar) 기준 42° 주무지개 + 51° 부무지개 물리 셰이더 돔
 *
 * 모든 버퍼는 생성 시 1회 사전 할당하여 프레임당 GC 할당을 0으로 유지합니다.
 */
import * as THREE from 'three';
import {
  computeContrailStrength,
  evaluateToyboxAvailability,
  type ToyboxMode,
  type ToyboxWeatherInput,
} from './ToyboxTypes';

export interface ToyboxUpdateArgs {
  mode: ToyboxMode;
  obs: ToyboxWeatherInput | null | undefined;
  sunAltDeg: number;
  sunAzDeg: number;
  cameraAzDeg: number;
  cameraY: number;
  dtSec: number;
  enabled: boolean;
  exposureRel?: number;
}

export interface ToyboxFieldHandle {
  group: THREE.Group;
  update: (args: ToyboxUpdateArgs) => boolean;
  isActive: () => boolean;
  dispose: () => void;
}

const DEG2RAD = Math.PI / 180;
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const randRange = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);

/** 방위각(°, 북=0 동=90) · 고도각(°) → 단위 방향 벡터(+X 동, +Y 위, -Z 북) */
function azElToDir(azDeg: number, elDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const az = azDeg * DEG2RAD;
  const el = elDeg * DEG2RAD;
  const c = Math.cos(el);
  return out.set(c * Math.sin(az), Math.sin(el), -c * Math.cos(az));
}

// ── 1. 유성우 셰이더 ──────────────────────────────────────────────────────────
const METEOR_VERT = /* glsl */ `
precision highp float;
attribute vec2 aUv;
attribute vec4 aColor;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vUv = aUv;
  vColor = aColor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const METEOR_FRAG = /* glsl */ `
precision highp float;
uniform float uExposure;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  // vUv.x: 0(꼬리 끝) -> 1(유성 머리), vUv.y: -1..1(폭)
  float across = exp(-vUv.y * vUv.y * 5.2);
  float along = pow(clamp(vUv.x, 0.0, 1.0), 2.1);
  float head = smoothstep(0.86, 1.0, vUv.x) * exp(-vUv.y * vUv.y * 2.2) * 1.4;
  float alpha = (along * across + head) * vColor.a;
  if (alpha < 0.008) discard;
  vec3 col = mix(vColor.rgb, vec3(1.0, 0.99, 0.96), clamp(head, 0.0, 1.0));
  gl_FragColor = vec4(col * (1.0 + head * 0.8) * uExposure, clamp(alpha, 0.0, 1.0));
}
`;

// ── 2. 비행운 리본 셰이더 ─────────────────────────────────────────────────────
const CONTRAIL_VERT = /* glsl */ `
precision highp float;
attribute vec2 aUv;
attribute float aAlpha;
varying vec2 vUv;
varying float vAlpha;
void main() {
  vUv = aUv;
  vAlpha = aAlpha;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const CONTRAIL_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uColor;
uniform float uExposure;
varying vec2 vUv;
varying float vAlpha;
void main() {
  // 이중 엔진 비행운 느낌(살짝 퍼진 가우시안 단면)
  float d = abs(vUv.y);
  float core = exp(-d * d * 4.2);
  float wisp = 0.82 + 0.18 * sin(vUv.x * 28.0 + vUv.y * 3.0);
  float a = core * wisp * vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(clamp(uColor * uExposure, 0.0, 1.5), clamp(a, 0.0, 0.88));
}
`;

// ── 3. 불꽃놀이 · 항공기 항법등 공용 글로우 포인트 셰이더 ─────────────────────
const GLOW_POINTS_VERT = /* glsl */ `
precision highp float;
attribute vec4 aColor;
attribute float aSize;
varying vec4 vColor;
void main() {
  vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float dist = max(10.0, -mv.z);
  gl_PointSize = clamp(aSize * (320.0 / dist), 1.5, 42.0);
  gl_Position = projectionMatrix * mv;
}
`;

const GLOW_POINTS_FRAG = /* glsl */ `
precision highp float;
uniform float uExposure;
varying vec4 vColor;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  float core = exp(-r2 * 6.5);
  float halo = exp(-r2 * 2.2) * 0.55;
  float a = (core + halo) * vColor.a;
  if (a < 0.01) discard;
  vec3 col = mix(vColor.rgb, vec3(1.0), core * 0.55);
  gl_FragColor = vec4(col * uExposure, clamp(a, 0.0, 1.0));
}
`;

// ── 4. 번개 볼트 리본 셰이더 ──────────────────────────────────────────────────
const BOLT_VERT = /* glsl */ `
precision highp float;
attribute float aAcross;
attribute float aIntensity;
varying float vAcross;
varying float vIntensity;
void main() {
  vAcross = aAcross;
  vIntensity = aIntensity;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const BOLT_FRAG = /* glsl */ `
precision highp float;
uniform float uFlash;
uniform float uExposure;
varying float vAcross;
varying float vIntensity;
void main() {
  float d = abs(vAcross);
  float core = exp(-d * d * 14.0);
  float halo = exp(-d * d * 2.6) * 0.65;
  float a = (core + halo) * vIntensity * uFlash;
  if (a < 0.01) discard;
  vec3 outerCol = vec3(0.58, 0.72, 1.0);
  vec3 coreCol = vec3(0.97, 0.98, 1.0);
  vec3 col = mix(outerCol, coreCol, clamp(core * 1.4, 0.0, 1.0));
  gl_FragColor = vec4(col * (1.1 + core * 0.9) * uExposure, clamp(a, 0.0, 1.0));
}
`;

const FLASH_VERT = /* glsl */ `
precision highp float;
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FLASH_FRAG = /* glsl */ `
precision highp float;
uniform float uFlash;
uniform float uExposure;
varying vec2 vUv;
void main() {
  vec2 c = vUv * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  float glow = exp(-r2 * 3.4) * uFlash * 0.42;
  if (glow < 0.005) discard;
  gl_FragColor = vec4(vec3(0.75, 0.84, 1.0) * uExposure, glow);
}
`;

// ── 5. 물리 무지개 셰이더 (대일점 42° 주무지개 + 51° 부무지개) ────────────────
const RAINBOW_VERT = /* glsl */ `
precision highp float;
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const RAINBOW_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uAntisolarDir;
uniform float uIntensity;
uniform float uExposure;
varying vec3 vDir;

vec3 spectrum(float t) {
  // t: 0.0(보라, 안쪽) -> 1.0(빨강, 바깥쪽)
  float r = smoothstep(0.45, 0.88, t) + 0.22 * exp(-pow((t - 0.08) / 0.14, 2.0));
  float g = exp(-pow((t - 0.50) / 0.25, 2.0));
  float b = exp(-pow((t - 0.18) / 0.20, 2.0));
  return vec3(clamp(r, 0.0, 1.0), clamp(g, 0.0, 1.0), clamp(b, 0.0, 1.0));
}

void main() {
  vec3 d = normalize(vDir);
  float horizonFade = smoothstep(-0.015, 0.055, d.y);
  if (horizonFade < 0.004 || uIntensity < 0.004) discard;

  float cosT = clamp(dot(d, normalize(uAntisolarDir)), -1.0, 1.0);
  float thetaDeg = degrees(acos(cosT));

  // 주무지개: 40.3°(보라) ~ 42.5°(빨강)
  float pT = (thetaDeg - 40.3) / 2.2;
  float pEnv = exp(-pow((pT - 0.5) * 2.15, 2.0)) * smoothstep(-0.18, 0.08, pT) * (1.0 - smoothstep(0.92, 1.18, pT));
  vec3 pCol = spectrum(clamp(pT, 0.0, 1.0)) * pEnv;

  // 부무지개: 49.7°(빨강) ~ 52.6°(보라), 색 역순
  float sT = 1.0 - (thetaDeg - 49.7) / 2.9;
  float sEnv = exp(-pow((sT - 0.5) * 2.1, 2.0)) * smoothstep(-0.18, 0.08, sT) * (1.0 - smoothstep(0.92, 1.18, sT));
  vec3 sCol = spectrum(clamp(sT, 0.0, 1.0)) * sEnv * 0.28;

  vec3 col = (pCol + sCol) * uIntensity * horizonFade * uExposure;
  float lum = max(col.r, max(col.g, col.b));
  if (lum < 0.004) discard;
  gl_FragColor = vec4(col, clamp(lum * 0.92, 0.0, 0.72));
}
`;

// ── 내부 시뮬레이션 상수 ──────────────────────────────────────────────────────
const MAX_METEORS = 6;
const R_METEOR = 460;

const MAX_TRAIL_PTS = 96;
const R_PLANE = 410;

const MAX_FW_SHELLS = 3;
const MAX_FW_PARTICLES = 420;
const FW_PALETTES: readonly [number, number, number][] = [
  [1.0, 0.84, 0.36], // 골드 버들
  [1.0, 0.32, 0.38], // 크림슨
  [0.36, 0.86, 1.0], // 시안
  [0.82, 0.45, 1.0], // 바이올렛
  [0.38, 0.96, 0.62], // 에메랄드
  [1.0, 0.62, 0.26], // 앰버
];

const MAX_BOLT_SEGS = 96;
const R_RAINBOW = 450;

interface MeteorSlot {
  active: boolean;
  age: number;
  life: number;
  startDir: THREE.Vector3;
  velDir: THREE.Vector3;
  speedRad: number;
  tailLenRad: number;
  width: number;
  r: number;
  g: number;
  b: number;
}

interface FireworkShell {
  active: boolean;
  phase: 'ascent' | 'done';
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  fuseSec: number;
  palIdx: number;
  trailAccum: number;
}

interface FireworkParticle {
  active: boolean;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  drag: number;
  gravity: number;
  size: number;
  r: number;
  g: number;
  b: number;
  twinklePhase: number;
}

interface BoltSegment {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  width: number;
  intensity: number;
}

export function createToyboxField(): ToyboxFieldHandle {
  const group = new THREE.Group();
  group.name = 'ToyboxField';
  group.frustumCulled = false;

  // 공용 스크래치 벡터 (프레임당 할당 0)
  const vTmpA = new THREE.Vector3();
  const vTmpB = new THREE.Vector3();
  const vTmpC = new THREE.Vector3();
  const vTmpD = new THREE.Vector3();
  const vUp = new THREE.Vector3(0, 1, 0);

  // ── 1. 유성우 메시 ──────────────────────────────────────────────────────────
  const meteorPos = new Float32Array(MAX_METEORS * 4 * 3);
  const meteorUv = new Float32Array(MAX_METEORS * 4 * 2);
  const meteorCol = new Float32Array(MAX_METEORS * 4 * 4);
  const meteorIdx: number[] = [];
  for (let i = 0; i < MAX_METEORS; i++) {
    const b = i * 4;
    meteorIdx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    // 0: tail-L, 1: tail-R, 2: head-R, 3: head-L
    meteorUv.set([0, -1, 0, 1, 1, 1, 1, -1], i * 8);
  }
  const meteorGeo = new THREE.BufferGeometry();
  meteorGeo.setAttribute('position', new THREE.BufferAttribute(meteorPos, 3));
  meteorGeo.setAttribute('aUv', new THREE.BufferAttribute(meteorUv, 2));
  meteorGeo.setAttribute('aColor', new THREE.BufferAttribute(meteorCol, 4));
  meteorGeo.setIndex(meteorIdx);
  const meteorMat = new THREE.ShaderMaterial({
    vertexShader: METEOR_VERT,
    fragmentShader: METEOR_FRAG,
    uniforms: { uExposure: { value: 1 } },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const meteorMesh = new THREE.Mesh(meteorGeo, meteorMat);
  meteorMesh.frustumCulled = false;
  meteorMesh.renderOrder = -0.32;
  meteorMesh.userData.toyboxLayer = 'celestial';
  meteorMesh.visible = false;
  group.add(meteorMesh);

  const meteors: MeteorSlot[] = Array.from({ length: MAX_METEORS }, () => ({
    active: false,
    age: 0,
    life: 0.7,
    startDir: new THREE.Vector3(0, 1, 0),
    velDir: new THREE.Vector3(1, 0, 0),
    speedRad: 0.35,
    tailLenRad: 0.14,
    width: 1.4,
    r: 1,
    g: 0.96,
    b: 0.88,
  }));
  let meteorCooldown = 0;

  // ── 2. 여객기 + 비행운 메시 ────────────────────────────────────────────────
  const trailPos = new Float32Array(MAX_TRAIL_PTS * 2 * 3);
  const trailUv = new Float32Array(MAX_TRAIL_PTS * 2 * 2);
  const trailAlpha = new Float32Array(MAX_TRAIL_PTS * 2);
  const trailIdx: number[] = [];
  for (let i = 0; i < MAX_TRAIL_PTS - 1; i++) {
    const a = i * 2;
    trailIdx.push(a, a + 1, a + 3, a, a + 3, a + 2);
  }
  const contrailGeo = new THREE.BufferGeometry();
  contrailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
  contrailGeo.setAttribute('aUv', new THREE.BufferAttribute(trailUv, 2));
  contrailGeo.setAttribute('aAlpha', new THREE.BufferAttribute(trailAlpha, 1));
  contrailGeo.setIndex(trailIdx);
  contrailGeo.setDrawRange(0, 0);
  const contrailColor = new THREE.Color(0.95, 0.96, 0.99);
  const contrailMat = new THREE.ShaderMaterial({
    vertexShader: CONTRAIL_VERT,
    fragmentShader: CONTRAIL_FRAG,
    uniforms: { uColor: { value: contrailColor }, uExposure: { value: 1 } },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
  });
  const contrailMesh = new THREE.Mesh(contrailGeo, contrailMat);
  contrailMesh.frustumCulled = false;
  contrailMesh.renderOrder = -0.34;
  contrailMesh.userData.toyboxLayer = 'celestial';
  contrailMesh.visible = false;
  group.add(contrailMesh);

  // 항법등 4개 (좌 적색, 우 녹색, 꼬리/동체 백색 스트로브, 주간 기체 반사광)
  const NAV_COUNT = 4;
  const navPos = new Float32Array(NAV_COUNT * 3);
  const navCol = new Float32Array(NAV_COUNT * 4);
  const navSize = new Float32Array(NAV_COUNT);
  const navGeo = new THREE.BufferGeometry();
  navGeo.setAttribute('position', new THREE.BufferAttribute(navPos, 3));
  navGeo.setAttribute('aColor', new THREE.BufferAttribute(navCol, 4));
  navGeo.setAttribute('aSize', new THREE.BufferAttribute(navSize, 1));
  const navMat = new THREE.ShaderMaterial({
    vertexShader: GLOW_POINTS_VERT,
    fragmentShader: GLOW_POINTS_FRAG,
    uniforms: { uExposure: { value: 1 } },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const navPoints = new THREE.Points(navGeo, navMat);
  navPoints.frustumCulled = false;
  navPoints.renderOrder = -0.31;
  navPoints.userData.toyboxLayer = 'celestial';
  navPoints.visible = false;
  group.add(navPoints);

  const trailDirX = new Float32Array(MAX_TRAIL_PTS);
  const trailDirY = new Float32Array(MAX_TRAIL_PTS);
  const trailDirZ = new Float32Array(MAX_TRAIL_PTS);
  const trailAge = new Float32Array(MAX_TRAIL_PTS);
  const trailMaxAge = new Float32Array(MAX_TRAIL_PTS);
  let trailCount = 0;

  let planeActive = false;
  let planeAge = 0;
  let planeDuration = 24;
  let planeCooldown = 0;
  let planeSampleAccum = 0;
  let planeStrobeTime = 0;
  const planeStartDir = new THREE.Vector3();
  const planeAxis = new THREE.Vector3();
  const planeCurDir = new THREE.Vector3();
  const planeTangent = new THREE.Vector3();
  const planeSide = new THREE.Vector3();
  let planeArcRad = 1.1;

  // ── 3. 불꽃놀이 메시 ────────────────────────────────────────────────────────
  const fwPos = new Float32Array(MAX_FW_PARTICLES * 3);
  const fwCol = new Float32Array(MAX_FW_PARTICLES * 4);
  const fwSize = new Float32Array(MAX_FW_PARTICLES);
  const fwGeo = new THREE.BufferGeometry();
  fwGeo.setAttribute('position', new THREE.BufferAttribute(fwPos, 3));
  fwGeo.setAttribute('aColor', new THREE.BufferAttribute(fwCol, 4));
  fwGeo.setAttribute('aSize', new THREE.BufferAttribute(fwSize, 1));
  fwGeo.setDrawRange(0, 0);
  const fwMat = new THREE.ShaderMaterial({
    vertexShader: GLOW_POINTS_VERT,
    fragmentShader: GLOW_POINTS_FRAG,
    uniforms: { uExposure: { value: 1 } },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const fwPoints = new THREE.Points(fwGeo, fwMat);
  fwPoints.frustumCulled = false;
  fwPoints.renderOrder = 0.24;
  fwPoints.userData.toyboxLayer = 'front';
  fwPoints.visible = false;
  group.add(fwPoints);

  const fwShells: FireworkShell[] = Array.from({ length: MAX_FW_SHELLS }, () => ({
    active: false,
    phase: 'done',
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    age: 0,
    fuseSec: 1.1,
    palIdx: 0,
    trailAccum: 0,
  }));
  const fwParticles: FireworkParticle[] = Array.from({ length: MAX_FW_PARTICLES }, () => ({
    active: false,
    px: 0,
    py: 0,
    pz: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    age: 0,
    life: 1,
    drag: 1.2,
    gravity: 16,
    size: 6,
    r: 1,
    g: 1,
    b: 1,
    twinklePhase: 0,
  }));
  let fwCooldown = 0;

  // ── 4. 번개 메시 ────────────────────────────────────────────────────────────
  const boltPos = new Float32Array(MAX_BOLT_SEGS * 4 * 3);
  const boltAcross = new Float32Array(MAX_BOLT_SEGS * 4);
  const boltIntensity = new Float32Array(MAX_BOLT_SEGS * 4);
  const boltIdx: number[] = [];
  for (let i = 0; i < MAX_BOLT_SEGS; i++) {
    const b = i * 4;
    boltIdx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    boltAcross[b] = -1;
    boltAcross[b + 1] = 1;
    boltAcross[b + 2] = 1;
    boltAcross[b + 3] = -1;
  }
  const boltGeo = new THREE.BufferGeometry();
  boltGeo.setAttribute('position', new THREE.BufferAttribute(boltPos, 3));
  boltGeo.setAttribute('aAcross', new THREE.BufferAttribute(boltAcross, 1));
  boltGeo.setAttribute('aIntensity', new THREE.BufferAttribute(boltIntensity, 1));
  boltGeo.setIndex(boltIdx);
  boltGeo.setDrawRange(0, 0);
  const boltMat = new THREE.ShaderMaterial({
    vertexShader: BOLT_VERT,
    fragmentShader: BOLT_FRAG,
    uniforms: { uFlash: { value: 0 }, uExposure: { value: 1 } },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const boltMesh = new THREE.Mesh(boltGeo, boltMat);
  boltMesh.frustumCulled = false;
  boltMesh.renderOrder = 0.25;
  boltMesh.userData.toyboxLayer = 'front';
  boltMesh.visible = false;
  group.add(boltMesh);

  const flashGeo = new THREE.PlaneGeometry(160, 110);
  const flashMat = new THREE.ShaderMaterial({
    vertexShader: FLASH_VERT,
    fragmentShader: FLASH_FRAG,
    uniforms: { uFlash: { value: 0 }, uExposure: { value: 1 } },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const flashMesh = new THREE.Mesh(flashGeo, flashMat);
  flashMesh.frustumCulled = false;
  flashMesh.renderOrder = 0.24;
  flashMesh.userData.toyboxLayer = 'front';
  flashMesh.visible = false;
  group.add(flashMesh);

  const boltSegments: BoltSegment[] = [];
  let boltActive = false;
  let boltAge = 0;
  let boltDuration = 0.38;
  let boltCooldown = 0;

  // ── 5. 물리 무지개 돔 메시 ──────────────────────────────────────────────────
  const rainbowGeo = new THREE.SphereGeometry(R_RAINBOW, 48, 28);
  const antisolarVec = new THREE.Vector3(0, -0.3, 1);
  const rainbowMat = new THREE.ShaderMaterial({
    vertexShader: RAINBOW_VERT,
    fragmentShader: RAINBOW_FRAG,
    uniforms: {
      uAntisolarDir: { value: antisolarVec },
      uIntensity: { value: 0 },
      uExposure: { value: 1 },
    },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
  });
  const rainbowMesh = new THREE.Mesh(rainbowGeo, rainbowMat);
  rainbowMesh.frustumCulled = false;
  rainbowMesh.renderOrder = -0.35;
  rainbowMesh.userData.toyboxLayer = 'celestial';
  rainbowMesh.visible = false;
  group.add(rainbowMesh);

  let rainbowFade = 0;
  let prevMode: ToyboxMode = null;
  let activeNow = false;

  // ── 리셋 헬퍼 ───────────────────────────────────────────────────────────────
  const clearAll = () => {
    for (const m of meteors) m.active = false;
    meteorMesh.visible = false;

    planeActive = false;
    trailCount = 0;
    contrailGeo.setDrawRange(0, 0);
    contrailMesh.visible = false;
    navPoints.visible = false;

    for (const s of fwShells) s.active = false;
    for (const p of fwParticles) p.active = false;
    fwGeo.setDrawRange(0, 0);
    fwPoints.visible = false;

    boltActive = false;
    boltSegments.length = 0;
    boltGeo.setDrawRange(0, 0);
    boltMesh.visible = false;
    flashMesh.visible = false;

    rainbowFade = 0;
    rainbowMat.uniforms.uIntensity.value = 0;
    rainbowMesh.visible = false;
  };

  // ── 1. 유성우 스폰 & 업데이트 ──────────────────────────────────────────────
  const spawnMeteor = (camAzDeg: number) => {
    const slot = meteors.find(m => !m.active);
    if (!slot) return;
    const startAz = camAzDeg + randRange(-38, 38);
    const startEl = randRange(24, 68);
    azElToDir(startAz, startEl, slot.startDir).normalize();

    // 복사점 방향성: 대각선 아래로 흐르도록 접선 방향 구성
    const right = vTmpA.crossVectors(slot.startDir, vUp);
    if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
    else right.normalize();
    const down = vTmpB.crossVectors(slot.startDir, right).normalize();
    const tilt = randRange(-0.65, 0.65);
    slot.velDir
      .copy(down)
      .multiplyScalar(0.85)
      .addScaledVector(right, tilt)
      .normalize();

    slot.active = true;
    slot.age = 0;
    slot.life = randRange(0.48, 0.95);
    slot.speedRad = randRange(0.28, 0.52);
    slot.tailLenRad = randRange(0.09, 0.2);
    slot.width = randRange(1.0, 1.9);
    // 은은한 청백~연녹~금백 색조
    const tint = Math.random();
    if (tint < 0.55) {
      slot.r = 0.92; slot.g = 0.97; slot.b = 1.0;
    } else if (tint < 0.8) {
      slot.r = 0.78; slot.g = 1.0; slot.b = 0.88;
    } else {
      slot.r = 1.0; slot.g = 0.91; slot.b = 0.76;
    }
  };

  const updateMeteors = (dt: number, camAzDeg: number) => {
    meteorCooldown -= dt;
    if (meteorCooldown <= 0) {
      spawnMeteor(camAzDeg);
      if (Math.random() < 0.25) spawnMeteor(camAzDeg);
      meteorCooldown = randRange(1.4, 3.6);
    }

    let any = false;
    for (let i = 0; i < MAX_METEORS; i++) {
      const m = meteors[i];
      const baseV = i * 4;
      if (!m.active) {
        for (let k = 0; k < 4; k++) meteorCol[(baseV + k) * 4 + 3] = 0;
        continue;
      }
      m.age += dt;
      if (m.age >= m.life) {
        m.active = false;
        for (let k = 0; k < 4; k++) meteorCol[(baseV + k) * 4 + 3] = 0;
        continue;
      }
      any = true;
      const t = m.age / m.life;
      const alpha = smoothstep(0, 0.14, t) * (1 - smoothstep(0.58, 1.0, t));
      const headAngle = m.age * m.speedRad;
      const tailAngle = Math.max(0, headAngle - m.tailLenRad * smoothstep(0, 0.3, t));

      // 머리 · 꼬리 방향 벡터 (원호 보간)
      const headPos = vTmpA
        .copy(m.startDir)
        .multiplyScalar(Math.cos(headAngle))
        .addScaledVector(m.velDir, Math.sin(headAngle))
        .normalize()
        .multiplyScalar(R_METEOR);
      const tailPos = vTmpB
        .copy(m.startDir)
        .multiplyScalar(Math.cos(tailAngle))
        .addScaledVector(m.velDir, Math.sin(tailAngle))
        .normalize()
        .multiplyScalar(R_METEOR);

      // 시선 기준 수직 폭 벡터
      const dirSeg = vTmpC.subVectors(headPos, tailPos);
      const side = vTmpD.crossVectors(headPos, dirSeg);
      if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
      else side.normalize();

      const hwHead = m.width * 0.55;
      const hwTail = m.width * 0.18;

      // 0: tail-L, 1: tail-R, 2: head-R, 3: head-L
      meteorPos.set(
        [
          tailPos.x - side.x * hwTail, tailPos.y - side.y * hwTail, tailPos.z - side.z * hwTail,
          tailPos.x + side.x * hwTail, tailPos.y + side.y * hwTail, tailPos.z + side.z * hwTail,
          headPos.x + side.x * hwHead, headPos.y + side.y * hwHead, headPos.z + side.z * hwHead,
          headPos.x - side.x * hwHead, headPos.y - side.y * hwHead, headPos.z - side.z * hwHead,
        ],
        baseV * 3,
      );
      for (let k = 0; k < 4; k++) {
        const ci = (baseV + k) * 4;
        meteorCol[ci] = m.r;
        meteorCol[ci + 1] = m.g;
        meteorCol[ci + 2] = m.b;
        meteorCol[ci + 3] = alpha;
      }
    }

    meteorMesh.visible = any;
    if (any) {
      (meteorGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (meteorGeo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
    }
  };

  // ── 2. 여객기 + 비행운 스폰 & 업데이트 ─────────────────────────────────────
  const spawnAirplane = (camAzDeg: number) => {
    // 현재 시선 방향 상공을 대각선으로 가로지르는 대원 항로
    const dirSign = Math.random() < 0.5 ? 1 : -1;
    const startAz = camAzDeg - dirSign * randRange(36, 52);
    const startEl = randRange(18, 44);
    const endAz = camAzDeg + dirSign * randRange(36, 54);
    const endEl = clamp(startEl + randRange(-10, 14), 14, 58);

    azElToDir(startAz, startEl, planeStartDir).normalize();
    const endDir = azElToDir(endAz, endEl, vTmpA).normalize();
    planeAxis.crossVectors(planeStartDir, endDir);
    if (planeAxis.lengthSq() < 1e-4) planeAxis.set(0, 1, 0);
    else planeAxis.normalize();

    planeArcRad = Math.acos(clamp(planeStartDir.dot(endDir), -1, 1));
    planeDuration = clamp(planeArcRad / randRange(0.042, 0.058), 16, 26);
    planeAge = 0;
    planeSampleAccum = 0;
    planeActive = true;
    trailCount = 0;
  };

  const updateAirplane = (dt: number, camAzDeg: number, sunAltDeg: number, obs: ToyboxWeatherInput | null | undefined) => {
    planeStrobeTime += dt;
    const contrailStr = computeContrailStrength(obs);
    const maxTrailLife = 5.5 + contrailStr * 18.0; // 건조하면 ~10s, 습하면 ~23.5s

    // 상층 바람에 의한 비행운 미세 표류
    const windU = obs?.windUHigh ?? obs?.windULow ?? 12;
    const windV = obs?.windVHigh ?? obs?.windVLow ?? 4;
    const driftX = clamp(windU * 0.00018, -0.004, 0.004) * dt;
    const driftZ = clamp(-windV * 0.00018, -0.004, 0.004) * dt;

    if (!planeActive) {
      planeCooldown -= dt;
      if (planeCooldown <= 0 && trailCount === 0) {
        spawnAirplane(camAzDeg);
      }
    }

    if (planeActive) {
      planeAge += dt;
      const frac = clamp(planeAge / planeDuration, 0, 1);
      const angle = frac * planeArcRad;

      // Rodrigues 회전으로 현재 항로 방향 계산
      planeCurDir
        .copy(planeStartDir)
        .applyAxisAngle(planeAxis, angle)
        .normalize();
      planeTangent.crossVectors(planeAxis, planeCurDir).normalize();
      planeSide.crossVectors(planeCurDir, planeTangent).normalize();

      planeSampleAccum += dt;
      if (planeSampleAccum >= 0.16 || trailCount === 0) {
        planeSampleAccum = 0;
        if (trailCount >= MAX_TRAIL_PTS) {
          // 가장 오래된 점 밀어내기
          trailDirX.copyWithin(0, 1, MAX_TRAIL_PTS);
          trailDirY.copyWithin(0, 1, MAX_TRAIL_PTS);
          trailDirZ.copyWithin(0, 1, MAX_TRAIL_PTS);
          trailAge.copyWithin(0, 1, MAX_TRAIL_PTS);
          trailMaxAge.copyWithin(0, 1, MAX_TRAIL_PTS);
          trailCount = MAX_TRAIL_PTS - 1;
        }
        trailDirX[trailCount] = planeCurDir.x;
        trailDirY[trailCount] = planeCurDir.y;
        trailDirZ[trailCount] = planeCurDir.z;
        trailAge[trailCount] = 0;
        trailMaxAge[trailCount] = maxTrailLife;
        trailCount++;
      }

      // 항법등 갱신 (좌적 · 우녹 · 점멸 백색 스트로브 · 기체 반사광)
      const cx = planeCurDir.x * R_PLANE;
      const cy = planeCurDir.y * R_PLANE;
      const cz = planeCurDir.z * R_PLANE;
      const wingSpan = 1.6;
      const nightBoost = 1 - smoothstep(-2, 10, sunAltDeg);
      const strobePhase = planeStrobeTime % 1.15;
      const strobeOn = (strobePhase < 0.07 || (strobePhase > 0.15 && strobePhase < 0.22)) ? 1 : 0;

      // 0: Port (Red)
      navPos.set([cx - planeSide.x * wingSpan, cy - planeSide.y * wingSpan, cz - planeSide.z * wingSpan], 0);
      navCol.set([1.0, 0.22, 0.18, 0.45 + 0.55 * nightBoost], 0);
      navSize[0] = 5.5 + 3.0 * nightBoost;
      // 1: Starboard (Green)
      navPos.set([cx + planeSide.x * wingSpan, cy + planeSide.y * wingSpan, cz + planeSide.z * wingSpan], 3);
      navCol.set([0.22, 1.0, 0.42, 0.45 + 0.55 * nightBoost], 4);
      navSize[1] = 5.5 + 3.0 * nightBoost;
      // 2: White Strobe
      navPos.set([cx - planeTangent.x * 1.4, cy - planeTangent.y * 1.4, cz - planeTangent.z * 1.4], 6);
      navCol.set([1.0, 0.99, 0.95, strobeOn * (0.65 + 0.35 * nightBoost)], 8);
      navSize[2] = strobeOn ? (11.0 + 5.0 * nightBoost) : 0.1;
      // 3: Fuselage sunlight glint (day/twilight)
      const glintAlpha = smoothstep(-4, 8, sunAltDeg) * 0.85;
      navPos.set([cx, cy, cz], 9);
      navCol.set([1.0, 0.97, 0.9, glintAlpha], 12);
      navSize[3] = 6.5;

      navPoints.visible = true;
      (navGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (navGeo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
      (navGeo.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;

      if (frac >= 1) {
        planeActive = false;
        planeCooldown = randRange(4.5, 8.5);
        navPoints.visible = false;
      }
    } else {
      navPoints.visible = false;
    }

    // 기존 비행운 점 나이/표류 업데이트 및 만료 점 정리
    let writeIdx = 0;
    for (let i = 0; i < trailCount; i++) {
      const nextAge = trailAge[i] + dt;
      if (nextAge < trailMaxAge[i]) {
        const dx = trailDirX[i] + driftX;
        const dy = trailDirY[i];
        const dz = trailDirZ[i] + driftZ;
        const invL = 1 / Math.max(1e-5, Math.hypot(dx, dy, dz));
        trailDirX[writeIdx] = dx * invL;
        trailDirY[writeIdx] = dy * invL;
        trailDirZ[writeIdx] = dz * invL;
        trailAge[writeIdx] = nextAge;
        trailMaxAge[writeIdx] = trailMaxAge[i];
        writeIdx++;
      }
    }
    trailCount = writeIdx;

    // 비행운 리본 정점 빌드
    if (trailCount >= 2) {
      // 태양 고도에 따른 비행운 색조 (낮=순백, 노을=따뜻한 분홍/주황, 밤=은은한 청회색)
      const dayT = smoothstep(-4, 14, sunAltDeg);
      const sunsetT = smoothstep(-6, 0, sunAltDeg) * (1 - smoothstep(4, 16, sunAltDeg));
      const r = 0.24 * (1 - dayT) + 0.95 * dayT + 0.16 * sunsetT;
      const g = 0.28 * (1 - dayT) + 0.96 * dayT - 0.14 * sunsetT;
      const b = 0.38 * (1 - dayT) + 0.99 * dayT - 0.28 * sunsetT;
      contrailColor.setRGB(clamp(r, 0.14, 1), clamp(g, 0.14, 1), clamp(b, 0.18, 1));

      const baseOpacity = (0.28 + 0.52 * contrailStr) * (0.22 + 0.78 * smoothstep(-8, 6, sunAltDeg));
      for (let i = 0; i < trailCount; i++) {
        const px = trailDirX[i] * R_PLANE;
        const py = trailDirY[i] * R_PLANE;
        const pz = trailDirZ[i] * R_PLANE;
        const prev = Math.max(0, i - 1);
        const next = Math.min(trailCount - 1, i + 1);
        vTmpA.set(
          trailDirX[next] - trailDirX[prev],
          trailDirY[next] - trailDirY[prev],
          trailDirZ[next] - trailDirZ[prev],
        );
        vTmpB.set(trailDirX[i], trailDirY[i], trailDirZ[i]);
        vTmpC.crossVectors(vTmpB, vTmpA);
        if (vTmpC.lengthSq() < 1e-6) vTmpC.set(1, 0, 0);
        else vTmpC.normalize();

        const ageFrac = clamp(trailAge[i] / Math.max(0.1, trailMaxAge[i]), 0, 1);
        // 시간이 지날수록 살짝 퍼지고 부드럽게 사라짐
        const halfW = 0.75 + ageFrac * (2.6 + contrailStr * 2.4);
        const headFade = smoothstep(0, 0.04, ageFrac);
        const tailFade = 1 - smoothstep(0.35, 1.0, ageFrac);
        const alpha = baseOpacity * headFade * tailFade;

        const vi = i * 2;
        trailPos[vi * 3 + 0] = px - vTmpC.x * halfW;
        trailPos[vi * 3 + 1] = py - vTmpC.y * halfW;
        trailPos[vi * 3 + 2] = pz - vTmpC.z * halfW;
        trailPos[(vi + 1) * 3 + 0] = px + vTmpC.x * halfW;
        trailPos[(vi + 1) * 3 + 1] = py + vTmpC.y * halfW;
        trailPos[(vi + 1) * 3 + 2] = pz + vTmpC.z * halfW;

        const uAlong = i / Math.max(1, trailCount - 1);
        trailUv[vi * 2 + 0] = uAlong;
        trailUv[vi * 2 + 1] = -1;
        trailUv[(vi + 1) * 2 + 0] = uAlong;
        trailUv[(vi + 1) * 2 + 1] = 1;

        trailAlpha[vi] = alpha;
        trailAlpha[vi + 1] = alpha;
      }

      contrailGeo.setDrawRange(0, (trailCount - 1) * 6);
      (contrailGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (contrailGeo.attributes.aUv as THREE.BufferAttribute).needsUpdate = true;
      (contrailGeo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
      contrailMesh.visible = true;
    } else {
      contrailGeo.setDrawRange(0, 0);
      contrailMesh.visible = false;
    }
  };

  // ── 3. 불꽃놀이 스폰 & 업데이트 ────────────────────────────────────────────
  const allocFwParticle = (): FireworkParticle | null => {
    for (let i = 0; i < MAX_FW_PARTICLES; i++) {
      if (!fwParticles[i].active) return fwParticles[i];
    }
    return null;
  };

  const launchFirework = (camAzDeg: number) => {
    const shell = fwShells.find(s => !s.active);
    if (!shell) return;
    const dist = randRange(240, 330);
    const az = camAzDeg + randRange(-26, 26);
    const baseEl = randRange(2.5, 5.5);
    const burstEl = randRange(18, 33);

    azElToDir(az, baseEl, shell.pos).multiplyScalar(dist);
    const target = azElToDir(az + randRange(-3, 3), burstEl, vTmpA).multiplyScalar(dist);
    const fuse = randRange(0.95, 1.3);
    const grav = 24;
    shell.vel.set(
      (target.x - shell.pos.x) / fuse,
      (target.y - shell.pos.y + 0.5 * grav * fuse * fuse) / fuse,
      (target.z - shell.pos.z) / fuse,
    );
    shell.active = true;
    shell.phase = 'ascent';
    shell.age = 0;
    shell.fuseSec = fuse;
    shell.palIdx = Math.floor(Math.random() * FW_PALETTES.length);
    shell.trailAccum = 0;
  };

  const burstFirework = (shell: FireworkShell) => {
    const [pr, pg, pb] = FW_PALETTES[shell.palIdx];
    const [sr, sg, sb] = FW_PALETTES[(shell.palIdx + 2) % FW_PALETTES.length];
    const isWillow = Math.random() < 0.35;
    const count = isWillow ? 92 : 108;
    const baseSpeed = isWillow ? randRange(34, 46) : randRange(42, 58);

    for (let i = 0; i < count; i++) {
      const p = allocFwParticle();
      if (!p) break;
      // 구면 균등 분포
      const u = Math.random() * 2 - 1;
      const phi = Math.random() * Math.PI * 2;
      const rad = Math.sqrt(Math.max(0, 1 - u * u));
      const spd = baseSpeed * randRange(0.68, 1.12);
      p.active = true;
      p.px = shell.pos.x;
      p.py = shell.pos.y;
      p.pz = shell.pos.z;
      p.vx = rad * Math.cos(phi) * spd;
      p.vy = u * spd;
      p.vz = rad * Math.sin(phi) * spd;
      p.age = 0;
      p.life = isWillow ? randRange(2.1, 2.9) : randRange(1.5, 2.35);
      p.drag = isWillow ? 1.55 : 1.15;
      p.gravity = isWillow ? 22 : 16;
      p.size = isWillow ? randRange(5.5, 8.5) : randRange(6.5, 10.5);
      const useSec = i % 5 === 0;
      p.r = useSec ? sr : pr;
      p.g = useSec ? sg : pg;
      p.b = useSec ? sb : pb;
      p.twinklePhase = Math.random() * 6.283;
    }
  };

  const updateFireworks = (dt: number, camAzDeg: number, sunAltDeg: number) => {
    fwCooldown -= dt;
    if (fwCooldown <= 0) {
      launchFirework(camAzDeg);
      if (Math.random() < 0.28) launchFirework(camAzDeg);
      fwCooldown = randRange(2.3, 4.2);
    }

    // 로켓 상승 갱신
    for (const s of fwShells) {
      if (!s.active) continue;
      s.age += dt;
      s.vel.y -= 24 * dt;
      s.pos.addScaledVector(s.vel, dt);
      s.trailAccum += dt;
      if (s.trailAccum >= 0.025) {
        s.trailAccum = 0;
        const tp = allocFwParticle();
        if (tp) {
          tp.active = true;
          tp.px = s.pos.x;
          tp.py = s.pos.y;
          tp.pz = s.pos.z;
          tp.vx = randRange(-2.5, 2.5);
          tp.vy = randRange(-4, 0);
          tp.vz = randRange(-2.5, 2.5);
          tp.age = 0;
          tp.life = randRange(0.28, 0.45);
          tp.drag = 2.0;
          tp.gravity = 8;
          tp.size = 5.5;
          tp.r = 1.0;
          tp.g = 0.85;
          tp.b = 0.48;
          tp.twinklePhase = 0;
        }
      }
      if (s.age >= s.fuseSec) {
        burstFirework(s);
        s.active = false;
      }
    }

    // 파티클 물리 갱신 및 버퍼 패킹
    const duskDim = 1 - 0.35 * smoothstep(-2, 6, sunAltDeg);
    let drawCount = 0;
    for (let i = 0; i < MAX_FW_PARTICLES; i++) {
      const p = fwParticles[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp;
      p.vy = p.vy * damp - p.gravity * dt;
      p.vz *= damp;
      p.px += p.vx * dt;
      p.py += p.vy * dt;
      p.pz += p.vz * dt;

      const t = p.age / p.life;
      const fade = 1 - smoothstep(0.45, 1.0, t);
      const twinkle = t > 0.55 ? (0.65 + 0.35 * Math.sin(p.age * 28 + p.twinklePhase)) : 1;
      const alpha = fade * twinkle * duskDim;

      fwPos[drawCount * 3 + 0] = p.px;
      fwPos[drawCount * 3 + 1] = p.py;
      fwPos[drawCount * 3 + 2] = p.pz;
      fwCol[drawCount * 4 + 0] = p.r;
      fwCol[drawCount * 4 + 1] = p.g;
      fwCol[drawCount * 4 + 2] = p.b;
      fwCol[drawCount * 4 + 3] = alpha;
      fwSize[drawCount] = p.size * (1 - 0.35 * t);
      drawCount++;
    }

    fwGeo.setDrawRange(0, drawCount);
    fwPoints.visible = drawCount > 0;
    if (drawCount > 0) {
      (fwGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (fwGeo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
      (fwGeo.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
    }
  };

  // ── 4. 번개 생성 & 업데이트 ────────────────────────────────────────────────
  const spawnLightning = (camAzDeg: number) => {
    boltSegments.length = 0;
    const dist = randRange(230, 340);
    const az = camAzDeg + randRange(-30, 30);
    const topEl = randRange(24, 38);
    const botEl = randRange(-2.5, 2.0);

    const topPt = azElToDir(az, topEl, vTmpA).multiplyScalar(dist).clone();
    const botPt = azElToDir(az + randRange(-6, 6), botEl, vTmpB).multiplyScalar(dist).clone();
    const right = vTmpC.crossVectors(topPt, vUp);
    if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
    else right.normalize();

    // 주 줄기 (22개 지그재그 세그먼트)
    const mainSteps = 22;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= mainSteps; i++) {
      const t = i / mainSteps;
      const pt = new THREE.Vector3().lerpVectors(topPt, botPt, t);
      if (i > 0 && i < mainSteps) {
        const jitter = (1 - Math.abs(t - 0.5) * 1.4) * randRange(-14, 14);
        pt.addScaledVector(right, jitter);
        pt.y += randRange(-3, 3);
      }
      pts.push(pt);
    }

    for (let i = 0; i < mainSteps; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      boltSegments.push({
        ax: a.x, ay: a.y, az: a.z,
        bx: b.x, by: b.y, bz: b.z,
        width: 2.2 - (i / mainSteps) * 0.6,
        intensity: 1.0,
      });

      // 중간 지점에서 3~5개 분기(가지) 생성
      if (i >= 3 && i <= 15 && Math.random() < 0.28 && boltSegments.length < MAX_BOLT_SEGS - 8) {
        const branchSteps = Math.floor(randRange(4, 8));
        const bSide = Math.random() < 0.5 ? -1 : 1;
        let cur = a.clone();
        for (let k = 0; k < branchSteps && boltSegments.length < MAX_BOLT_SEGS; k++) {
          const next = cur.clone();
          next.addScaledVector(right, bSide * randRange(4.5, 11.5));
          next.y -= randRange(5.5, 10.5);
          boltSegments.push({
            ax: cur.x, ay: cur.y, az: cur.z,
            bx: next.x, by: next.y, bz: next.z,
            width: Math.max(0.55, 1.25 - k * 0.14),
            intensity: Math.max(0.32, 0.78 - k * 0.08),
          });
          cur = next;
        }
      }
    }

    // 세그먼트 → 카메라 향하는 쿼드 정점 변환
    const count = Math.min(MAX_BOLT_SEGS, boltSegments.length);
    for (let i = 0; i < count; i++) {
      const s = boltSegments[i];
      vTmpA.set(s.bx - s.ax, s.by - s.ay, s.bz - s.az);
      vTmpB.set(s.ax, s.ay, s.az);
      vTmpC.crossVectors(vTmpB, vTmpA);
      if (vTmpC.lengthSq() < 1e-5) vTmpC.set(1, 0, 0);
      else vTmpC.normalize();

      const hw = s.width;
      const b = i * 4;
      boltPos.set(
        [
          s.ax - vTmpC.x * hw, s.ay - vTmpC.y * hw, s.az - vTmpC.z * hw,
          s.ax + vTmpC.x * hw, s.ay + vTmpC.y * hw, s.az + vTmpC.z * hw,
          s.bx + vTmpC.x * hw, s.by + vTmpC.y * hw, s.bz + vTmpC.z * hw,
          s.bx - vTmpC.x * hw, s.by - vTmpC.y * hw, s.bz - vTmpC.z * hw,
        ],
        b * 3,
      );
      boltIntensity[b] = s.intensity;
      boltIntensity[b + 1] = s.intensity;
      boltIntensity[b + 2] = s.intensity;
      boltIntensity[b + 3] = s.intensity;
    }

    boltGeo.setDrawRange(0, count * 6);
    (boltGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (boltGeo.attributes.aIntensity as THREE.BufferAttribute).needsUpdate = true;

    // 구름 섬광 빌보드 배치
    flashMesh.position.copy(topPt);
    flashMesh.lookAt(0, 0, 0);

    boltActive = true;
    boltAge = 0;
    boltDuration = randRange(0.32, 0.44);
  };

  const updateLightning = (dt: number, camAzDeg: number) => {
    if (!boltActive) {
      boltCooldown -= dt;
      if (boltCooldown <= 0) {
        spawnLightning(camAzDeg);
      } else {
        boltMesh.visible = false;
        flashMesh.visible = false;
        return;
      }
    }

    boltAge += dt;
    if (boltAge >= boltDuration) {
      boltActive = false;
      boltMesh.visible = false;
      flashMesh.visible = false;
      boltCooldown = randRange(3.2, 6.8);
      return;
    }

    // 다중 재방전 깜빡임 곡선 (1차 강타 → 짧은 틈 → 2차 재방전 → 잔광)
    const t = boltAge / boltDuration;
    let flash = 0;
    if (t < 0.22) {
      flash = 1.0 - t * 1.4;
    } else if (t < 0.36) {
      flash = 0.14;
    } else if (t < 0.62) {
      flash = 0.92 * (1 - (t - 0.36) / 0.26);
    } else if (t < 0.78) {
      flash = 0.48 * (1 - (t - 0.62) / 0.16);
    } else {
      flash = 0.22 * (1 - (t - 0.78) / 0.22);
    }
    flash = clamp(flash, 0, 1);

    boltMat.uniforms.uFlash.value = flash;
    flashMat.uniforms.uFlash.value = flash;
    boltMesh.visible = flash > 0.01;
    flashMesh.visible = flash > 0.01;
  };

  // ── 5. 물리 무지개 업데이트 ────────────────────────────────────────────────
  const updateRainbow = (dt: number, sunAltDeg: number, sunAzDeg: number, obs: ToyboxWeatherInput | null | undefined) => {
    // 대일점(antisolar): 태양 반대 방위(sunAz + 180°), 음의 고도(-sunAlt)
    azElToDir(sunAzDeg + 180, -sunAltDeg, antisolarVec).normalize();

    const precip = obs?.precipitation ?? 0;
    const hum = obs?.humidity ?? 55;
    const wetBoost = precip >= 0.05 ? clamp(0.65 + precip * 0.25, 0.65, 1.0) : clamp((hum - 70) / 25, 0.4, 0.72);
    const sunEnv = smoothstep(0, 3.5, sunAltDeg) * (1 - smoothstep(37, 42, sunAltDeg));
    const targetIntensity = 0.58 * wetBoost * sunEnv;

    rainbowFade += (targetIntensity - rainbowFade) * Math.min(1, dt * 2.4);
    rainbowMat.uniforms.uIntensity.value = rainbowFade;
    rainbowMesh.visible = rainbowFade > 0.004;
  };

  // ── 매 프레임 통합 업데이트 ────────────────────────────────────────────────
  const update = (args: ToyboxUpdateArgs): boolean => {
    const dt = clamp(Number.isFinite(args.dtSec) ? args.dtSec : 1 / 60, 0, 0.1);
    const mode = args.enabled ? args.mode : null;

    if (mode !== prevMode) {
      clearAll();
      prevMode = mode;
      // 선택 즉시 첫 이벤트가 나타나도록 짧은 초기 대기 설정
      meteorCooldown = 0.12;
      planeCooldown = 0.05;
      fwCooldown = 0.1;
      boltCooldown = 0.25;
    }

    if (!mode) {
      activeNow = false;
      return false;
    }

    const avail = evaluateToyboxAvailability(args.obs, args.sunAltDeg)[mode].available;
    if (!avail) {
      if (activeNow) clearAll();
      activeNow = false;
      return false;
    }

    group.position.set(0, Number.isFinite(args.cameraY) ? args.cameraY : 1.6, 0);

    const expRel = Number.isFinite(args.exposureRel) ? Math.max(0.05, args.exposureRel as number) : 1;
    const expGain = clamp(Math.pow(expRel, 0.45), 0.3, 2.4);
    meteorMat.uniforms.uExposure.value = expGain;
    contrailMat.uniforms.uExposure.value = expGain;
    navMat.uniforms.uExposure.value = expGain;
    fwMat.uniforms.uExposure.value = expGain;
    boltMat.uniforms.uExposure.value = expGain;
    flashMat.uniforms.uExposure.value = expGain;
    rainbowMat.uniforms.uExposure.value = expGain;

    switch (mode) {
      case 'meteor':
        updateMeteors(dt, args.cameraAzDeg);
        break;
      case 'airplane':
        updateAirplane(dt, args.cameraAzDeg, args.sunAltDeg, args.obs);
        break;
      case 'fireworks':
        updateFireworks(dt, args.cameraAzDeg, args.sunAltDeg);
        break;
      case 'lightning':
        updateLightning(dt, args.cameraAzDeg);
        break;
      case 'rainbow':
        updateRainbow(dt, args.sunAltDeg, args.sunAzDeg, args.obs);
        break;
    }

    activeNow = true;
    return true;
  };

  const dispose = () => {
    meteorGeo.dispose();
    meteorMat.dispose();
    contrailGeo.dispose();
    contrailMat.dispose();
    navGeo.dispose();
    navMat.dispose();
    fwGeo.dispose();
    fwMat.dispose();
    boltGeo.dispose();
    boltMat.dispose();
    flashGeo.dispose();
    flashMat.dispose();
    rainbowGeo.dispose();
    rainbowMat.dispose();
  };

  return {
    group,
    update,
    isActive: () => activeNow,
    dispose,
  };
}
