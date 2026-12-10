/**
 * PrecipitationField.ts — 기상 데이터(강수량·기온·결빙고도·바람) 연동 3D 비·눈 파티클 필드.
 *
 * - InstancedBufferGeometry 단일 드로우콜(CPU 정점 업로드 0) + 카메라 중심 토로이달 볼륨 순환.
 * - 강수량 < 0.05 mm/h 이거나 우주/구름 위 상승 시 자동 비활성화(드로우콜 0).
 * - 기온(습구 근사)·결빙고도·신적설로부터 비(0) ↔ 진눈깨비(혼합) ↔ 눈(1)을 연속 판정.
 */
import * as THREE from 'three';

export const PRECIP_MIN_MM_H = 0.05;
export const PRECIP_MAX_PARTICLES = 1400;
export const PRECIP_LOW_SPEC_PARTICLES = 700;

const BOX_XZ_M = 34.0;
const BOX_Y_M = 24.0;
const RAIN_FALL_MPS = 10.5;
const SNOW_FALL_MPS = 1.35;
const SURFACE_WIND_SCALE = 0.45;
const MAX_SURFACE_WIND_MPS = 14.0;

export interface PrecipitationWeatherInput {
  precipitation?: number | null;
  snowfallCm?: number | null;
  t2mC?: number | null;
  td2mC?: number | null;
  freezingLevelM?: number | null;
  windULow?: number | null;
  windVLow?: number | null;
  gustKmh?: number | null;
  lowDeckBaseKm?: number | null;
  layerAltLowKm?: number | null;
}

export interface PrecipitationState {
  active: boolean;
  /** 0..1 overall visual intensity */
  intensity: number;
  /** 0 = pure rain, 0.5 = sleet/mixed, 1 = pure snow */
  snowFrac: number;
  /** Effective precipitation rate (mm/h equivalent) */
  rateMmH: number;
  /** Near-surface horizontal wind in Three.js world (+X East, +Z South), m/s */
  windX: number;
  windZ: number;
  /** Altitude / cloud-base visibility fade (0..1) */
  altFade: number;
  /** Active instanced particle count */
  particleCount: number;
}

export interface PrecipitationUpdateArgs {
  obs: PrecipitationWeatherInput | null | undefined;
  altitudeM: number;
  observerElevM: number;
  cameraY: number;
  sunAltDeg: number;
  dtSec: number;
  enabled: boolean;
  lowSpec?: boolean;
  cityLightBoost?: number;
  fogExtKm?: number;
  exposureRel?: number;
}

export interface PrecipitationFieldHandle {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  update: (args: PrecipitationUpdateArgs) => PrecipitationState;
  isActive: () => boolean;
  lastState: () => PrecipitationState;
  dispose: () => void;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const fin = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);

/**
 * 기상 관측/예보 + 관측 고도로부터 강수 활성 여부, 강도, 비/진눈깨비/눈 비율, 지표 바람을 계산합니다.
 * liveScene.ts::hazeFromObs 와 동일한 기온·결빙고도 기준을 사용해 파티클과 시정 연무가 일치합니다.
 */
export function computePrecipitationState(
  obs: PrecipitationWeatherInput | null | undefined,
  altitudeM: number,
  observerElevM: number,
  maxParticles: number = PRECIP_MAX_PARTICLES,
): PrecipitationState {
  const precipMmH = obs && fin(obs.precipitation) ? Math.max(0, obs.precipitation) : 0;
  const snowfallCmH = obs && fin(obs.snowfallCm) ? Math.max(0, obs.snowfallCm) : 0;
  const rateMmH = Math.max(precipMmH, snowfallCmH);

  // 고도 감쇠: 상공 상승(우주 전환) 및 저층 운저(cloud base) 위에서는 강수 소멸
  const alt = Math.max(0, Number.isFinite(altitudeM) ? altitudeM : 1.6);
  const elev = Number.isFinite(observerElevM) ? observerElevM : 0;
  let altFade = 1 - smoothstep(120, 420, alt);
  const baseKm = obs && fin(obs.lowDeckBaseKm) ? obs.lowDeckBaseKm : (obs && fin(obs.layerAltLowKm) ? obs.layerAltLowKm - 0.3 : null);
  if (baseKm != null) {
    const cloudBaseAglM = Math.max(180, baseKm * 1000 - elev);
    altFade *= 1 - smoothstep(cloudBaseAglM - 80, cloudBaseAglM + 40, alt);
  }

  if (rateMmH < PRECIP_MIN_MM_H || altFade <= 0.01) {
    return { active: false, intensity: 0, snowFrac: 0, rateMmH, windX: 0, windZ: 0, altFade: 0, particleCount: 0 };
  }

  // 비 ↔ 진눈깨비 ↔ 눈 상전이 (기온 습구 근사 + 고도 감률 6.5°C/km + 결빙고도 + 신적설)
  const lapseC = alt * 0.0065;
  const hasT = obs && fin(obs.t2mC);
  const hasTd = obs && fin(obs.td2mC);
  const tAir = hasT ? obs!.t2mC! - lapseC : NaN;
  const tWet = hasT ? (hasTd ? tAir * 0.68 + (obs!.td2mC! - lapseC) * 0.32 : tAir) : NaN;
  const tempSnow = Number.isFinite(tWet) ? clamp((2.2 - tWet) / 2.6, 0, 1) : NaN;

  const hasFz = obs && fin(obs.freezingLevelM);
  const fzAboveEye = hasFz ? obs!.freezingLevelM! - (elev + alt) : NaN;
  const fzSnow = Number.isFinite(fzAboveEye) ? clamp((650 - fzAboveEye) / 450, 0, 1) : NaN;

  let snowFrac = 0;
  if (Number.isFinite(tempSnow) && Number.isFinite(fzSnow)) {
    snowFrac = tempSnow * 0.65 + fzSnow * 0.35;
  } else if (Number.isFinite(tempSnow)) {
    snowFrac = tempSnow;
  } else if (Number.isFinite(fzSnow)) {
    snowFrac = fzSnow;
  }
  if (snowfallCmH > 0) {
    snowFrac = Math.max(snowFrac, clamp(snowfallCmH / Math.max(0.1, rateMmH), 0, 1));
  }
  snowFrac = clamp(snowFrac, 0, 1);

  // 저층 바람(동/북 km/h) → Three.js 월드 지표풍(+X 동, +Z 남, m/s)
  const uMps = obs && fin(obs.windULow) ? (obs.windULow / 3.6) * SURFACE_WIND_SCALE : 0;
  const vMps = obs && fin(obs.windVLow) ? (obs.windVLow / 3.6) * SURFACE_WIND_SCALE : 0;
  const wMag = Math.hypot(uMps, vMps);
  const wScale = wMag > MAX_SURFACE_WIND_MPS ? MAX_SURFACE_WIND_MPS / wMag : 1;
  const windX = uMps * wScale;
  const windZ = -vMps * wScale;

  const rawIntensity = clamp(Math.pow(rateMmH / 6.0, 0.55), 0.14, 1.0);
  const intensity = rawIntensity * altFade;
  const particleCount = Math.max(1, Math.min(maxParticles, Math.round(intensity * maxParticles)));

  return { active: true, intensity, snowFrac, rateMmH, windX, windZ, altFade, particleCount };
}

/** 태양 고도·도시 불빛·노출로부터 강수 입자의 자연 조명 색상을 계산합니다. */
function updateLightColor(out: THREE.Color, sunAltDeg: number, cityLightBoost: number, exposureRel: number): void {
  const dayT = smoothstep(-6, 12, sunAltDeg);
  const twilightT = smoothstep(-10, -1, sunAltDeg) * (1 - smoothstep(2, 12, sunAltDeg));
  const nightBase = 0.16 + 0.16 * clamp(cityLightBoost, 0, 1);
  const expMul = clamp(Math.pow(Math.max(0.25, exposureRel), 0.25), 0.72, 1.35);

  const r = (nightBase * (1 + 0.14 * cityLightBoost) * (1 - dayT) + 0.88 * dayT + 0.12 * twilightT) * expMul;
  const g = (nightBase * (1 + 0.06 * cityLightBoost) * (1 - dayT) + 0.91 * dayT + 0.04 * twilightT) * expMul;
  const b = (nightBase * (1 - 0.04 * cityLightBoost) * (1 - dayT) + 0.96 * dayT + 0.02 * twilightT) * expMul;
  out.setRGB(clamp(r, 0.08, 1.2), clamp(g, 0.08, 1.2), clamp(b, 0.08, 1.25));
}

const PRECIP_VERT = /* glsl */ `
precision highp float;

attribute vec2 aCorner;
attribute vec4 aSeed;
attribute vec2 aParam;

uniform vec3 uOffsetRain;
uniform vec3 uOffsetSnow;
uniform float uFlutterTime;
uniform float uCameraY;
uniform vec2 uWindXZ;
uniform float uSnowFrac;
uniform float uFogExtKm;

varying vec2 vUv;
varying float vIsSnow;
varying float vAlpha;

void main() {
  float isSnow = step(aSeed.w, uSnowFrac);
  float spdMul = mix(0.82, 1.22, aParam.x);
  vec3 off = mix(uOffsetRain, uOffsetSnow, isSnow) * spdMul;
  vec3 uvw = fract(aSeed.xyz + off);

  vec3 worldPos = vec3(
    (uvw.x - 0.5) * ${BOX_XZ_M.toFixed(1)},
    uCameraY + (uvw.y - 0.5) * ${BOX_Y_M.toFixed(1)},
    (uvw.z - 0.5) * ${BOX_XZ_M.toFixed(1)}
  );

  // 눈송이 수평 흔들림(난류 팔랑임)
  float fl = uFlutterTime * mix(1.1, 2.2, aParam.x) + aParam.y * 6.2831853;
  worldPos.x += isSnow * sin(fl) * 0.45;
  worldPos.z += isSnow * cos(fl * 0.83 + 1.3) * 0.45;

  vec3 camPos = vec3(0.0, uCameraY, 0.0);
  vec3 toP = worldPos - camPos;
  float dist = max(0.001, length(toP));
  vec3 viewDir = toP / dist;

  // 낙하 속도 벡터(바람 기울기 반영)
  vec3 vel = vec3(
    uWindXZ.x * mix(0.45, 0.75, isSnow),
    -mix(${RAIN_FALL_MPS.toFixed(1)}, ${SNOW_FALL_MPS.toFixed(2)}, isSnow) * spdMul,
    uWindXZ.y * mix(0.45, 0.75, isSnow)
  );
  vec3 velDir = normalize(vel);

  vec3 right = cross(viewDir, velDir);
  float rLen = length(right);
  right = rLen > 0.001 ? right / rLen : vec3(1.0, 0.0, 0.0);
  vec3 camUp = normalize(cross(right, viewDir));
  vec3 upAxis = mix(velDir, camUp, isSnow);

  float distBoost = 1.0 + dist * 0.035;
  float rainW = mix(0.013, 0.021, aParam.x) * distBoost;
  float rainH = mix(0.24, 0.44, aParam.x) * (1.0 + dist * 0.015);
  float snowR = mix(0.032, 0.062, aParam.x) * (1.0 + dist * 0.02);

  float halfW = mix(rainW, snowR, isSnow);
  float halfH = mix(rainH, snowR, isSnow);

  vec3 finalPos = worldPos + right * (aCorner.x * halfW) + upAxis * (aCorner.y * halfH);

  // 카메라 근접 클리핑 방지 + 외곽 상자 경계 부드러운 페이드 + 안개 투과
  float nearFade = smoothstep(0.9, 2.5, dist);
  float farFade = 1.0 - smoothstep(10.5, 16.5, dist);
  float yFade = smoothstep(0.0, 0.12, uvw.y) * smoothstep(1.0, 0.88, uvw.y);
  float fogT = exp(-max(0.0, uFogExtKm) * dist * 0.001);

  vUv = aCorner;
  vIsSnow = isSnow;
  vAlpha = nearFade * farFade * yFade * fogT * mix(0.75, 1.0, aParam.y);

  gl_Position = projectionMatrix * modelViewMatrix * vec4(finalPos, 1.0);
}
`;

const PRECIP_FRAG = /* glsl */ `
precision highp float;

uniform vec3 uLightColor;
uniform float uOpacityScale;

varying vec2 vUv;
varying float vIsSnow;
varying float vAlpha;

void main() {
  float shape;
  vec3 tint;
  if (vIsSnow < 0.5) {
    // 빗줄기: 중앙이 선명하고 양 끝이 가늘어지는 모션 블러 프로파일
    float coreX = exp(-vUv.x * vUv.x * 5.0);
    float taperY = max(0.0, 1.0 - vUv.y * vUv.y);
    shape = coreX * taperY * 0.42;
    tint = uLightColor * vec3(0.88, 0.93, 1.0);
  } else {
    // 눈송이: 부드러운 원형 결정 코어
    float r = length(vUv);
    if (r > 1.0) discard;
    float disc = smoothstep(1.0, 0.15, r);
    shape = disc * disc * 0.82;
    tint = uLightColor * vec3(0.96, 0.98, 1.0);
  }

  float a = shape * vAlpha * uOpacityScale;
  if (a < 0.01) discard;
  gl_FragColor = vec4(tint, clamp(a, 0.0, 0.92));
}
`;

/** 결정론적 시드 난수 생성기(프레임/세션 간 일관된 입자 분포). */
function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createPrecipitationField(): PrecipitationFieldHandle {
  const geom = new THREE.InstancedBufferGeometry();

  // 단위 쿼드 (4정점, 2삼각형)
  const corners = new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]);
  const positions = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('aCorner', new THREE.BufferAttribute(corners, 2));
  geom.setIndex([0, 1, 2, 0, 2, 3]);

  const rand = mulberry32(0x50524543);
  const seeds = new Float32Array(PRECIP_MAX_PARTICLES * 4);
  const params = new Float32Array(PRECIP_MAX_PARTICLES * 2);
  for (let i = 0; i < PRECIP_MAX_PARTICLES; i++) {
    seeds[i * 4 + 0] = rand();
    seeds[i * 4 + 1] = rand();
    seeds[i * 4 + 2] = rand();
    seeds[i * 4 + 3] = rand();
    params[i * 2 + 0] = rand();
    params[i * 2 + 1] = rand();
  }
  geom.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  geom.setAttribute('aParam', new THREE.InstancedBufferAttribute(params, 2));
  geom.instanceCount = 0;

  const lightColor = new THREE.Color(0.85, 0.9, 0.95);
  const offsetRain = new THREE.Vector3();
  const offsetSnow = new THREE.Vector3();
  const windXZ = new THREE.Vector2();

  const material = new THREE.ShaderMaterial({
    vertexShader: PRECIP_VERT,
    fragmentShader: PRECIP_FRAG,
    uniforms: {
      uOffsetRain: { value: offsetRain },
      uOffsetSnow: { value: offsetSnow },
      uFlutterTime: { value: 0 },
      uCameraY: { value: 1.6 },
      uWindXZ: { value: windXZ },
      uSnowFrac: { value: 0 },
      uFogExtKm: { value: 0 },
      uLightColor: { value: lightColor },
      uOpacityScale: { value: 0 },
    },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
  });

  const mesh = new THREE.Mesh(geom, material);
  mesh.name = 'PrecipitationField';
  mesh.frustumCulled = false;
  mesh.renderOrder = 0.15;
  mesh.visible = false;

  let active = false;
  let flutterTime = 0;
  let last: PrecipitationState = {
    active: false, intensity: 0, snowFrac: 0, rateMmH: 0, windX: 0, windZ: 0, altFade: 0, particleCount: 0,
  };

  const wrap01 = (v: number): number => v - Math.floor(v);

  const update = (args: PrecipitationUpdateArgs): PrecipitationState => {
    const maxP = args.lowSpec ? PRECIP_LOW_SPEC_PARTICLES : PRECIP_MAX_PARTICLES;
    const st = args.enabled
      ? computePrecipitationState(args.obs, args.altitudeM, args.observerElevM, maxP)
      : { active: false, intensity: 0, snowFrac: 0, rateMmH: 0, windX: 0, windZ: 0, altFade: 0, particleCount: 0 };

    last = st;
    active = st.active;
    mesh.visible = st.active;
    geom.instanceCount = st.particleCount;
    if (!st.active) return st;

    const dt = clamp(Number.isFinite(args.dtSec) ? args.dtSec : 1 / 60, 0, 0.1);
    offsetRain.set(
      wrap01(offsetRain.x + (st.windX * 0.45 * dt) / BOX_XZ_M),
      wrap01(offsetRain.y - (RAIN_FALL_MPS * dt) / BOX_Y_M),
      wrap01(offsetRain.z + (st.windZ * 0.45 * dt) / BOX_XZ_M),
    );
    offsetSnow.set(
      wrap01(offsetSnow.x + (st.windX * 0.75 * dt) / BOX_XZ_M),
      wrap01(offsetSnow.y - (SNOW_FALL_MPS * dt) / BOX_Y_M),
      wrap01(offsetSnow.z + (st.windZ * 0.75 * dt) / BOX_XZ_M),
    );
    flutterTime = (flutterTime + dt) % 628.31853;

    windXZ.set(st.windX, st.windZ);
    updateLightColor(lightColor, args.sunAltDeg, args.cityLightBoost ?? 0, args.exposureRel ?? 1);

    const u = material.uniforms;
    u.uFlutterTime.value = flutterTime;
    u.uCameraY.value = Number.isFinite(args.cameraY) ? args.cameraY : 1.6;
    u.uSnowFrac.value = st.snowFrac;
    u.uFogExtKm.value = Math.max(0, args.fogExtKm ?? 0);
    u.uOpacityScale.value = clamp(0.45 + 0.55 * st.intensity, 0, 1) * st.altFade;

    return st;
  };

  const dispose = () => {
    geom.dispose();
    material.dispose();
  };

  return {
    mesh,
    material,
    update,
    isActive: () => active,
    lastState: () => last,
    dispose,
  };
}
