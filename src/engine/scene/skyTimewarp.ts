/**
 * skyTimewarp.ts — 하늘용 회전·줌 재투영(Sky Timewarp).
 *
 * 카메라 위치(눈 좌표·고도)가 고정된 순수 회전(드래그·자이로·추적)이나 FOV 줌에서는
 * 모든 깊이(구름·지형·건물)의 시차(parallax)가 수학적으로 0입니다.
 * 따라서 직전 볼륨 프레임의 투영·회전 행렬(K_prev, R_prev)과 현재 카메라의 (K_cur, R_cur)로
 * 단일 3×3 호모그래피 H = K_prev · R_prev · R_cur^T · K_cur^-1 을 계산하면,
 * 볼륨 렌더(15~18fps) 사이의 중간 프레임(60fps)을 픽셀 오차 없이 재투영할 수 있습니다.
 */
import * as THREE from 'three';

/** 볼륨 재렌더 없이 재투영을 유지하는 최대 시간(ms) — ~16~18fps 볼륨 갱신. */
export const TIMEWARP_MAX_AGE_MS = 64;
/** 가장자리 클램핑이 눈에 띄기 전에 강제 재렌더를 트리거하는 최대 누적 회전각(°). */
export const TIMEWARP_MAX_ANGLE_DEG = 9.5;
/** 강제 재렌더를 트리거하는 최대 FOV 변화율(12%). */
export const TIMEWARP_MAX_FOV_RATIO = 0.12;

export interface TimewarpState {
  hasRef: boolean;
  refK: THREE.Matrix3;
  refR: THREE.Matrix3;
  refTimeMs: number;
  refAz: number;
  refEl: number;
  refFov: number;
  refAltM: number;
  refEyeKey: string;
  refVolKey: string;
  warpH: THREE.Matrix3;
  curK: THREE.Matrix3;
  curKInv: THREE.Matrix3;
  curR: THREE.Matrix3;
  curRT: THREE.Matrix3;
  tmpA: THREE.Matrix3;
  tmpB: THREE.Matrix3;
  warpedFrames: number;
}

export function createTimewarpState(): TimewarpState {
  return {
    hasRef: false,
    refK: new THREE.Matrix3(),
    refR: new THREE.Matrix3(),
    refTimeMs: 0,
    refAz: 0,
    refEl: 0,
    refFov: 60,
    refAltM: 1.6,
    refEyeKey: '',
    refVolKey: '',
    warpH: new THREE.Matrix3(),
    curK: new THREE.Matrix3(),
    curKInv: new THREE.Matrix3(),
    curR: new THREE.Matrix3(),
    curRT: new THREE.Matrix3(),
    tmpA: new THREE.Matrix3(),
    tmpB: new THREE.Matrix3(),
    warpedFrames: 0,
  };
}

/**
 * 원근 투영 행렬 P(열 우선)에서 시선 방향 d=(dx,dy,dz) → 동차 NDC (x,y,w) 매핑 3×3 행렬 K 를 뽑습니다.
 * setViewOffset(viewCenterOffsetYFrac) 오프셋 항(e[8], e[9])까지 그대로 보존합니다.
 */
function extractRayK(proj: THREE.Matrix4, out: THREE.Matrix3): void {
  const e = proj.elements;
  out.set(
    e[0], e[4], e[8],
    e[1], e[5], e[9],
    e[3], e[7], e[11],
  );
}

/** 새 볼륨 프레임이 렌더된 직후 기준 카메라 행렬과 메타데이터를 기록합니다. */
export function recordTimewarpReference(
  st: TimewarpState,
  camera: THREE.PerspectiveCamera,
  meta: { nowMs: number; az: number; el: number; fov: number; altM: number; eyeKey: string; volKey: string },
): void {
  camera.updateMatrixWorld();
  extractRayK(camera.projectionMatrix, st.refK);
  st.refR.setFromMatrix4(camera.matrixWorldInverse);
  st.refTimeMs = meta.nowMs;
  st.refAz = meta.az;
  st.refEl = meta.el;
  st.refFov = meta.fov;
  st.refAltM = meta.altM;
  st.refEyeKey = meta.eyeKey;
  st.refVolKey = meta.volKey;
  st.hasRef = true;
}

export function invalidateTimewarp(st: TimewarpState): void {
  st.hasRef = false;
}

export interface TimewarpEvalInput {
  nowMs: number;
  az: number;
  el: number;
  fov: number;
  altM: number;
  eyeKey: string;
  volKey: string;
  isInteracting: boolean;
  motion: number;
  canWarp: boolean;
}

/**
 * 이번 프레임을 볼륨 재렌더 없이 회전·줌 호모그래피로 재투영할 수 있으면 `st.warpH` 를 채워 돌려줍니다.
 * 조건을 벗어나면 `null` 을 돌려줘 일반 볼륨 렌더 경로로 즉시 폴백합니다.
 */
export function tryComputeTimewarp(
  st: TimewarpState,
  camera: THREE.PerspectiveCamera,
  inp: TimewarpEvalInput,
): THREE.Matrix3 | null {
  if (!inp.canWarp || !st.hasRef) return null;
  if (!inp.isInteracting && inp.motion < 0.02) return null;
  if (inp.volKey !== st.refVolKey || inp.eyeKey !== st.refEyeKey) return null;
  if (Math.abs(inp.altM - st.refAltM) > 0.25) return null;

  const ageMs = inp.nowMs - st.refTimeMs;
  if (ageMs < 0 || ageMs >= TIMEWARP_MAX_AGE_MS) return null;

  const dAz = ((inp.az - st.refAz + 540) % 360) - 180;
  const cosEl = Math.max(0.2, Math.cos((inp.el * Math.PI) / 180));
  const dEl = inp.el - st.refEl;
  const angleDeg = Math.hypot(dAz * cosEl, dEl);
  const fovRatio = Math.abs(inp.fov - st.refFov) / Math.max(1, st.refFov);
  const maxAngleDeg = Math.min(TIMEWARP_MAX_ANGLE_DEG, Math.max(4.5, inp.fov * 0.16));
  if (angleDeg > maxAngleDeg || fovRatio > TIMEWARP_MAX_FOV_RATIO) return null;

  // H = K_prev · R_prev · R_cur^T · K_cur^-1
  camera.updateMatrixWorld();
  extractRayK(camera.projectionMatrix, st.curK);
  if (Math.abs(st.curK.determinant()) < 1e-8) return null;
  st.curKInv.copy(st.curK).invert();
  st.curR.setFromMatrix4(camera.matrixWorldInverse);
  st.curRT.copy(st.curR).transpose();

  st.tmpA.multiplyMatrices(st.refK, st.refR);
  st.tmpB.multiplyMatrices(st.curRT, st.curKInv);
  st.warpH.multiplyMatrices(st.tmpA, st.tmpB);
  st.warpedFrames++;
  return st.warpH;
}
