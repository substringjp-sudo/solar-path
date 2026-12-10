/**
 * skyScene3DShared.ts — SkyScene3D 단계 함수들이 같이 쓰는 모듈 수준 코드(지연 로더 · 광선 벡터)와 첫 입력 타입.
 * SkyScene3D.tsx 에서 그대로 옮긴 것(2026-12-09 분해). 렌더 고정 시험: tools/audit/golden-sky-screen.js --real3d.
 */
import type { ForwardedRef } from 'react';
import { perfSpan } from '../../utils/perf/appPerf';
import * as THREE from 'three';
import { VOLUMETRIC_SKY_ENABLED } from '../../engine/scene/SkyScene3DHelpers';
import { type SkyScene3DHandle, type SkyScene3DProps } from './SkyScene3DTypes';

let cachedVolumetric: typeof import('../../engine/volumetric/volumetricScene') | null | undefined;
let cachedLiveScene: typeof import('../../engine/volumetric/liveScene') | null | undefined;
let cachedSceneKey: typeof import('../../engine/volumetric/sceneKey') | null | undefined;

export const loadVolumetric = (): typeof import('../../engine/volumetric/volumetricScene') | null => {
  if (!VOLUMETRIC_SKY_ENABLED) return null;
  if (cachedVolumetric === undefined) {
    cachedVolumetric = perfSpan('모듈로드:volumetricScene', () => require('../../engine/volumetric/volumetricScene'));
  }
  return cachedVolumetric ?? null;
};
export const loadLiveScene = (): typeof import('../../engine/volumetric/liveScene') | null => {
  if (!VOLUMETRIC_SKY_ENABLED) return null;
  if (cachedLiveScene === undefined) {
    cachedLiveScene = perfSpan('모듈로드:liveScene', () => require('../../engine/volumetric/liveScene'));
  }
  return cachedLiveScene ?? null;
};
// §165 장면 캐시 키(순수 모듈) — liveScene 과 같은 이유로 게을리 불러옵니다.
export const loadSceneKey = (): typeof import('../../engine/volumetric/sceneKey') | null => {
  if (!VOLUMETRIC_SKY_ENABLED) return null;
  if (cachedSceneKey === undefined) {
    cachedSceneKey = perfSpan('모듈로드:sceneKey', () => require('../../engine/volumetric/sceneKey'));
  }
  return cachedSceneKey ?? null;
};

/** 박명광선의 기준점. 렌더 루프에서 매 프레임 다시 채웁니다. */
export const sunDirRayVec = new THREE.Vector3();
/**
 * 볼륨 구름 정착 뒤 다듬기 프레임 수. 시간 업스케일(1/16) 에서 화소마다 표본이 16 프레임에 하나 → 96 프레임이면 화소당 표본 ~6 개를
 * 더 얻어 누적(cloudAccum 0.25)이 행진 지터 잡음을 평균합니다. 30 fps 에서 ~3 초, 손을 대면 멈춥니다.
 */
/** 조각구름 3차원 확산광 배율(volumetricScene `cloudDiffuse3d`) — 하네스 비교(2026-12-02): 0.7 이상은 구름 속이 고르게 하얘져 대비를 잃음, 0.4 가 계조 · 대비 균형. */

/** 단계 함수들의 첫 입력 — 컴포넌트가 받은 props(기본값 적용 뒤) + ref. */
export type C0 = Omit<SkyScene3DProps, 'layers' | 'fullScreen' | 'skySettings' | 'timeline' | 'isActive' | 'isSliding' | 'registerPrimary' | 'disableGestures' | 'hideHudOverlay' | 'hideCompassBar' | 'telephotoX' | 'showLensInfo' | 'topInset' | 'bottomInset' | 'exposureScale' | 'shutterS' | 'pickEnabled' | 'pickedTarget'> & { [K in 'layers' | 'fullScreen' | 'skySettings' | 'timeline' | 'isActive' | 'isSliding' | 'registerPrimary' | 'disableGestures' | 'hideHudOverlay' | 'hideCompassBar' | 'telephotoX' | 'showLensInfo' | 'topInset' | 'bottomInset' | 'exposureScale' | 'shutterS' | 'pickEnabled' | 'pickedTarget']-?: Exclude<SkyScene3DProps[K], undefined> } & { ref: ForwardedRef<SkyScene3DHandle> };
