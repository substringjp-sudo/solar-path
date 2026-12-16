/**
 * src/engine/terrain/bakeFrame.ts — 프레임마다 지형 굽기(그림자 · 환경광 · 지표 날씨)를 돌리고
 * 지표 날씨 결과를 건물에게 넘기는 한 단계.
 * 연결 코드가 `bakeAll` 과 `setSurfaceWeather` 를 짝으로 직접 부르던 것을 한 곳으로 모았습니다(짝이 깨지면 건물만 마른 땅).
 */
import type * as THREE from 'three';

export interface BakeFrameTerrain {
  mesh: { visible: boolean };
  bakeAll: (renderer: THREE.WebGLRenderer, skipShadeBake?: boolean) => void;
  surfaceWeather: () => { texture: THREE.Texture | null; valid: boolean | number };
}
export interface BakeFrameBuilding {
  setSurfaceWeather: (tex: any, valid: any) => void;
}

/** 굽지 않았으면 null, 구웠으면 걸린 ms. `fast` 면 음영 굽기를 건너뜀(끌기 · 추적 중). */
export function bakeTerrainFrame(renderer: THREE.WebGLRenderer | null, terrain: BakeFrameTerrain | null | undefined, building: BakeFrameBuilding | null | undefined, fast: boolean): number | null {
  if (!terrain?.mesh.visible || !renderer) return null;
  const t0 = performance.now();
  terrain.bakeAll(renderer, fast);
  const sw = terrain.surfaceWeather();
  building?.setSurfaceWeather(sw.texture, sw.valid);
  return performance.now() - t0;
}
