/**
 * glassLightingStore.ts — 3D 하늘 장면의 실제 광원(태양 · 달 · 도시빛 · 하늘 환경광)을
 * 카메라 시선 기준의 화면 상대 2D 광원 상태로 변환해 UI 유리(`GlassSurface`)에 공급합니다.
 *
 * - 태양: 강한 단일 점광원 (방향성 스펙큘러 + 날카로운 베벨 림, 고도·구름에 따라 색온도/집중도 변화)
 * - 달: 은은한 점광원 (넓고 부드러운 은청색 스펙큘러 + 얇은 림)
 * - 도시빛: 여러 면에서 함께 올라오는 다면 광원 (하단·좌·우 베벨 림 + 따뜻한 확산 반사)
 *
 * 3D 렌더 루프(60fps)에서 호출돼도 110ms 스로틀 + 변화량 문턱(epsilon)으로
 * UI 리렌더 부담을 최소화하고, 정지 상태에서는 0회 리렌더를 유지합니다.
 */
import { useSyncExternalStore } from 'react';

export interface GlassPointLight {
  /** 화면 상대 방향 X (-1 = 왼쪽, +1 = 오른쪽) */
  dirX: number;
  /** 화면 상대 방향 Y (-1 = 위쪽, +1 = 아래쪽) */
  dirY: number;
  /** 세기 (0..1) */
  intensity: number;
  /** 집중도 (0 = 구름에 넓게 퍼짐, 1 = 맑은 점광원) */
  sharpness: number;
  /** 광원 색 (0..1 RGB) */
  r: number;
  g: number;
  b: number;
}

export interface GlassCityLight {
  /** 도시빛 전체 세기 (0..1) */
  intensity: number;
  /** 카메라 기준 도시 중심 수평 편향 (-1 = 왼쪽, +1 = 오른쪽) */
  dirX: number;
  /** 사방/하단 확산 폭 (0.45..1.0) */
  spread: number;
  /** 따뜻한 나트륨/LED 색 (0..1 RGB) */
  r: number;
  g: number;
  b: number;
}

export interface GlassLightingState {
  sun: GlassPointLight;
  moon: GlassPointLight;
  city: GlassCityLight;
  ambient: { r: number; g: number; b: number; luma: number };
}

interface WorldLightingInput {
  sunAzDeg: number;
  sunAltDeg: number;
  sunBeamRGB: { r: number; g: number; b: number };
  sunTransmittance: number;
  overcast: number;
  moonAzDeg: number;
  moonAltDeg: number;
  moonGain: number;
  cityLocalNorm: number;
  citySkyGlow: number;
  cityDirX: number;
  cityDirZ: number;
  cityNightFade: number;
  cityTimeScale: number;
  cityCloudBounce: number;
  cityLightsOn: boolean;
  skyMeanRGB: { r: number; g: number; b: number };
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

const DEFAULT_LIGHTING: GlassLightingState = {
  sun: { dirX: -0.62, dirY: -0.78, intensity: 0.55, sharpness: 0.72, r: 1, g: 0.97, b: 0.92 },
  moon: { dirX: 0.5, dirY: -0.7, intensity: 0, sharpness: 0.35, r: 0.78, g: 0.87, b: 1 },
  city: { intensity: 0, dirX: 0, spread: 0.7, r: 1, g: 0.82, b: 0.58 },
  ambient: { r: 0.78, g: 0.86, b: 0.98, luma: 0.5 },
};

let worldState: WorldLightingInput | null = null;
let camAzDeg = 180;
let camElevDeg = 13;
let camFovDeg = 60;

let currentState: GlassLightingState = DEFAULT_LIGHTING;
let lastNotifyMs = 0;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
const THROTTLE_MS = 110;

const listeners = new Set<() => void>();

function wrapDeltaDeg(target: number, base: number): number {
  let d = ((target - base) % 360 + 540) % 360 - 180;
  if (d < -180) d += 360;
  return d;
}

function projectToScreenDir(
  targetAzDeg: number,
  targetAltDeg: number,
  cAzDeg: number,
  cElevDeg: number,
  fovDeg: number,
): { dirX: number; dirY: number; facing: number } {
  const dAz = wrapDeltaDeg(targetAzDeg, cAzDeg);
  const dEl = targetAltDeg - cElevDeg;
  const azRad = (dAz * Math.PI) / 180;
  const elRad = (dEl * Math.PI) / 180;
  const halfFov = Math.max(20, Math.min(75, fovDeg * 0.65));

  // 카메라 정면(+1) ~ 측면(0) ~ 등 뒤(-1) 연속 투영
  const sinAz = Math.sin(azRad);
  const cosAz = Math.cos(azRad);
  const normX = clamp(dAz / halfFov, -1, 1);
  const rawX = cosAz >= 0 ? normX : Math.sign(sinAz || 1) * (0.75 + 0.25 * Math.abs(sinAz));
  const rawY = clamp(-dEl / Math.max(18, halfFov * 0.85), -1, 1);

  const len = Math.hypot(rawX, rawY);
  const scale = len > 1 ? 1 / len : 1;
  // 광원이 화면 앞에 있을 때 가장 강하고, 등 뒤에 있어도 측면 반사로 약간 남김
  const facing = 0.28 + 0.72 * clamp(0.5 + 0.5 * cosAz * Math.cos(elRad * 0.6), 0, 1);
  return { dirX: rawX * scale, dirY: rawY * scale, facing };
}

function normalizeColor(r: number, g: number, b: number, fallback: [number, number, number]): [number, number, number] {
  const m = Math.max(r, g, b);
  if (!Number.isFinite(m) || m < 1e-4) return fallback;
  // 너무 과한 원색이 되지 않도록 흰색 쪽으로 살짝 블렌딩해 유리 반사 톤 유지
  const nr = clamp(r / m, 0, 1);
  const ng = clamp(g / m, 0, 1);
  const nb = clamp(b / m, 0, 1);
  return [
    0.22 + 0.78 * nr,
    0.22 + 0.78 * ng,
    0.22 + 0.78 * nb,
  ];
}

function computeNextLighting(): GlassLightingState {
  if (!worldState) return DEFAULT_LIGHTING;
  const w = worldState;

  // 1) 태양 (강한 단일 점광원)
  const sunProj = projectToScreenDir(w.sunAzDeg, w.sunAltDeg, camAzDeg, camElevDeg, camFovDeg);
  const sunElevFactor = smoothstep(-5.5, 10.0, w.sunAltDeg);
  const sunClear = clamp(w.sunTransmittance, 0, 1);
  const sunIntensity = clamp(sunElevFactor * (0.28 + 0.72 * sunClear) * sunProj.facing, 0, 1);
  const sunSharpness = clamp(0.24 + 0.76 * (1 - clamp(w.overcast, 0, 1)) * smoothstep(-2, 12, w.sunAltDeg), 0.15, 1);
  const [sr, sg, sb] = normalizeColor(w.sunBeamRGB.r, w.sunBeamRGB.g, w.sunBeamRGB.b, [1, 0.96, 0.90]);

  // 2) 달 (부드럽고 은은한 점광원)
  const moonProj = projectToScreenDir(w.moonAzDeg, w.moonAltDeg, camAzDeg, camElevDeg, camFovDeg);
  const moonElevFactor = smoothstep(-2.0, 12.0, w.moonAltDeg);
  const nightMask = smoothstep(4.0, -7.0, w.sunAltDeg);
  const moonCloudFade = 1 - 0.65 * clamp(w.overcast, 0, 1);
  const moonStrengthRaw = clamp(Math.pow(clamp(w.moonGain * 2.4, 0, 1), 0.65), 0, 1);
  const moonIntensity = clamp(moonElevFactor * nightMask * moonCloudFade * (0.22 + 0.78 * moonStrengthRaw) * moonProj.facing, 0, 0.85);

  // 3) 도시빛 (하단·좌·우 여러 면에서 함께 비치는 다면 광원)
  let cityIntensity = 0;
  let cityDirX = 0;
  let citySpread = 0.72;
  if (w.cityLightsOn) {
    const urbanFactor = clamp(Math.max(w.cityLocalNorm * 0.92, w.citySkyGlow * 0.85), 0, 1.15);
    const bounce = clamp(w.cityCloudBounce, 1, 1.7);
    cityIntensity = clamp(urbanFactor * w.cityNightFade * (0.55 + 0.45 * w.cityTimeScale) * (0.78 + 0.22 * bounce), 0, 1);
    const cityAzDeg = ((Math.atan2(w.cityDirX, -w.cityDirZ) * 180) / Math.PI + 360) % 360;
    const dCityAz = wrapDeltaDeg(cityAzDeg, camAzDeg);
    cityDirX = clamp(Math.sin((dCityAz * Math.PI) / 180), -1, 1);
    // 도심 한가운데이거나 구름이 많을수록 사방으로 고르게 퍼짐
    citySpread = clamp(0.55 + 0.30 * clamp(w.cityLocalNorm, 0, 1) + 0.15 * clamp(w.overcast, 0, 1), 0.48, 1);
  }

  // 4) 하늘 환경광
  const [ar, ag, ab] = normalizeColor(w.skyMeanRGB.r, w.skyMeanRGB.g, w.skyMeanRGB.b, [0.76, 0.84, 0.96]);
  const skyLuma = clamp(
    (0.2126 * w.skyMeanRGB.r + 0.7152 * w.skyMeanRGB.g + 0.0722 * w.skyMeanRGB.b) * 1.4,
    0.04,
    1,
  );

  return {
    sun: {
      dirX: sunProj.dirX,
      dirY: sunProj.dirY,
      intensity: sunIntensity,
      sharpness: sunSharpness,
      r: sr,
      g: sg,
      b: sb,
    },
    moon: {
      dirX: moonProj.dirX,
      dirY: moonProj.dirY,
      intensity: moonIntensity,
      sharpness: 0.34,
      r: 0.78,
      g: 0.87,
      b: 1.0,
    },
    city: {
      intensity: cityIntensity,
      dirX: cityDirX,
      spread: citySpread,
      r: 1.0,
      g: 0.83,
      b: 0.58,
    },
    ambient: { r: ar, g: ag, b: ab, luma: skyLuma },
  };
}

function hasMeaningfulChange(a: GlassLightingState, b: GlassLightingState): boolean {
  const eps = 0.018;
  return (
    Math.abs(a.sun.dirX - b.sun.dirX) > eps ||
    Math.abs(a.sun.dirY - b.sun.dirY) > eps ||
    Math.abs(a.sun.intensity - b.sun.intensity) > eps ||
    Math.abs(a.sun.sharpness - b.sun.sharpness) > eps ||
    Math.abs(a.sun.r - b.sun.r) > eps ||
    Math.abs(a.sun.g - b.sun.g) > eps ||
    Math.abs(a.moon.dirX - b.moon.dirX) > eps ||
    Math.abs(a.moon.dirY - b.moon.dirY) > eps ||
    Math.abs(a.moon.intensity - b.moon.intensity) > eps ||
    Math.abs(a.city.intensity - b.city.intensity) > eps ||
    Math.abs(a.city.dirX - b.city.dirX) > eps ||
    Math.abs(a.ambient.luma - b.ambient.luma) > 0.03
  );
}

function flushNotify(): void {
  pendingTimer = null;
  const next = computeNextLighting();
  if (!hasMeaningfulChange(currentState, next)) return;
  currentState = next;
  lastNotifyMs = Date.now();
  listeners.forEach((fn) => fn());
}

function scheduleUpdate(): void {
  if (listeners.size === 0) return;
  const now = Date.now();
  const wait = THROTTLE_MS - (now - lastNotifyMs);
  if (wait <= 0) {
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    flushNotify();
  } else if (!pendingTimer) {
    pendingTimer = setTimeout(flushNotify, wait);
  }
}

export function updateGlassWorldLighting(input: WorldLightingInput): void {
  worldState = input;
  scheduleUpdate();
}

let isCameraInteracting = false;

export function updateGlassCameraView(azDeg: number, elevDeg: number, fovDeg: number, interacting = false): void {
  if (!Number.isFinite(azDeg) || !Number.isFinite(elevDeg)) return;
  const wasInteracting = isCameraInteracting;
  isCameraInteracting = interacting;
  if (interacting) {
    // 드래그·관성 회전 중에는 최신 각도만 기록하고 유리 UI 전체 리렌더를 보류합니다.
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    camAzDeg = azDeg;
    camElevDeg = elevDeg;
    if (Number.isFinite(fovDeg)) camFovDeg = fovDeg;
    return;
  }
  if (
    !wasInteracting &&
    Math.abs(wrapDeltaDeg(azDeg, camAzDeg)) < 4.0 &&
    Math.abs(elevDeg - camElevDeg) < 4.0 &&
    Math.abs(fovDeg - camFovDeg) < 4.0
  ) {
    return;
  }
  camAzDeg = azDeg;
  camElevDeg = elevDeg;
  if (Number.isFinite(fovDeg)) camFovDeg = fovDeg;
  scheduleUpdate();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function getSnapshot(): GlassLightingState {
  return currentState;
}

function noopSubscribe(): () => void {
  return () => {};
}

function getDefaultSnapshot(): GlassLightingState {
  return DEFAULT_LIGHTING;
}

/**
 * 실시간 유리 광원 상태 구독 훅. `enabled=false`(저사양 모드 등)일 때는 구독하지 않고 고정 기본값을 반환합니다.
 */
export function useGlassLighting(enabled: boolean): GlassLightingState {
  return useSyncExternalStore(
    enabled ? subscribe : noopSubscribe,
    enabled ? getSnapshot : getDefaultSnapshot,
    getDefaultSnapshot,
  );
}
