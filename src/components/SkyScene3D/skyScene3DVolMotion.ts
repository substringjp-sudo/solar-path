/**
 * skyScene3DVolMotion.ts — 볼륨 하늘의 카메라 회전 속도 추정(#12 잔상 억제),
 * 우주 상승 구간 임시 해상도 상한(#1 전환 버벅임 완화),
 * 맑은 날 거버너 하한 상향 및 정착 시 해상도 승격(#11 구름·그림자 도트 밀도 개선) 도우미.
 */
import { Platform } from 'react-native';
import type { VolumetricScene } from '../../engine';
import {
  clearSkyMinScale,
  type ResolutionGovernor,
} from '../../utils/perf/volumetricGovernor';

export interface VolMotionState {
  prevAz: number;
  prevEl: number;
  prevFov: number;
  motion: number;
  savedAscentRes: number | null;
  renderEmaMs: number;
  promotedRes: number | null;
}

export function createVolMotionState(): VolMotionState {
  return {
    prevAz: Number.NaN,
    prevEl: Number.NaN,
    prevFov: Number.NaN,
    motion: 0,
    savedAscentRes: null,
    renderEmaMs: 0,
    promotedRes: null,
  };
}

/** 셰이더 컴파일이 없는 일반 프레임의 실측 프레임·볼륨 렌더 시간(ms) 지수 평균을 갱신합니다. */
export function recordVolRenderMs(state: VolMotionState, renderMs: number, compiled: boolean): void {
  if (compiled || !(renderMs > 0) || !Number.isFinite(renderMs) || renderMs > 2500) return;
  const clamped = Math.min(renderMs, 500);
  state.renderEmaMs = state.renderEmaMs === 0 ? clamped : state.renderEmaMs + (clamped - state.renderEmaMs) * 0.15;
}

/**
 * 프레임당 카메라 각속도·시야각 변화량을 0..1 `camMotion` 으로 변환해 볼륨 구름 resolve 패스에 전달하고,
 * 우주 상승 구간(`isAscending`) 해상도 캡(#1)과 맑은 날 거버너 하한 상향·정착 해상도 승격(#11)을 조율합니다.
 */
export function syncVolMotionAndAscent(
  vol: VolumetricScene,
  state: VolMotionState,
  opts: {
    az: number;
    el: number;
    fov: number;
    dtSec: number;
    isAscending: boolean;
    isEyeMoving?: boolean;
    isLowSpec: boolean;
    userMaxRes: number;
    isInteracting?: boolean;
    isSettled?: boolean;
    autoRes?: boolean;
    cloudCover?: number;
    gov?: ResolutionGovernor | null;
    surfaceScale?: number;
  },
): boolean {
  const {
    az, el, fov, dtSec, isAscending, isEyeMoving = false, isLowSpec, userMaxRes,
    isInteracting = false, isSettled = false, autoRes = true, cloudCover = 1, gov = null,
    surfaceScale = 1,
  } = opts;
  let resChanged = false;
  const effSurfScale = Math.max(0.25, Math.min(1, surfaceScale));
  const toCloudScale = (screenScale: number) => Math.max(0.25, Math.min(1, screenScale / effSurfScale));
  const curScreenScale = () => Math.min(1, vol.resolutionScale() * effSurfScale);
  const setRes = (nextScreen: number) => {
    const nextCloud = toCloudScale(nextScreen);
    if (Math.abs(vol.resolutionScale() - nextCloud) > 1e-3) {
      vol.setResolutionScale(nextCloud);
      resChanged = true;
    }
  };

  let instant = 0;
  if (Number.isFinite(state.prevAz)) {
    const dAzRaw = ((az - state.prevAz + 540) % 360) - 180;
    const cosEl = Math.max(0.2, Math.cos((el * Math.PI) / 180));
    const dEl = el - state.prevEl;
    const dFov = Math.abs(fov - state.prevFov);
    const degStep = Math.hypot(dAzRaw * cosEl, dEl) + dFov * 0.7;
    // 0.35°/frame 이하 미세 움직임은 0, 3.0°/frame 이상 빠른 회전은 1.0
    instant = Math.max(0, Math.min(1, (degStep - 0.35) / 2.65));
    // 손에서 뗀 직후 카메라가 실제로 멈췄으면(instant < 0.05) camMotion을 즉시 0으로 내려 시간 업스케일 이력 누적을 바로 복구합니다.
    if (!isInteracting && instant < 0.05) {
      state.motion = 0;
    } else {
      const decay = Math.exp(-Math.max(0.008, dtSec) / 0.14);
      state.motion = instant > state.motion ? instant : state.motion * decay;
      if (state.motion < 0.01) state.motion = 0;
    }
  }
  state.prevAz = az;
  state.prevEl = el;
  state.prevFov = fov;
  vol.setCamMotion?.(isAscending ? Math.max(state.motion, 0.75) : state.motion);

  if (isLowSpec) {
    state.savedAscentRes = null;
    state.promotedRes = null;
    return resChanged;
  }

  // 1) 우주 상승 · 모바일 지상/비행 이동 중 임시 해상도 캡 — 멈추면 원래 해상도로 복원
  const mobileEyeMoveCap = isEyeMoving && Platform.OS !== 'web';
  if (isAscending || mobileEyeMoveCap) {
    state.promotedRes = null;
    if (state.savedAscentRes === null) {
      state.savedAscentRes = gov ? gov.scale : curScreenScale();
    }
    const capTarget = isAscending ? (Platform.OS === 'web' ? 0.75 : 0.3) : 0.32;
    const capped = Math.min(state.savedAscentRes, capTarget);
    if (curScreenScale() > capped + 1e-3) setRes(capped);
    return resChanged;
  }
  if (state.savedAscentRes !== null) {
    const restore = Math.min(userMaxRes, gov ? gov.scale : state.savedAscentRes);
    state.savedAscentRes = null;
    setRes(restore);
  }

  // 2) 맑은 날 거버너 하한 상향만 유지하고, 정지 시 해상도 승격↔드래그 시 강등 왕복(이력 초기화·5초 정착 연쇄)은 비활성화합니다.
  if (!gov || !autoRes) {
    state.promotedRes = null;
    return resChanged;
  }
  const minFloor = clearSkyMinScale(cloudCover, gov.guardLevel);
  const minNext = gov.setMin(Platform.OS === 'web' ? Math.max(0.5, minFloor) : minFloor);
  if (minNext != null && state.promotedRes === null) setRes(minNext);
  if (state.promotedRes !== null) {
    state.promotedRes = null;
    setRes(gov.scale);
  }
  return resChanged;
}
