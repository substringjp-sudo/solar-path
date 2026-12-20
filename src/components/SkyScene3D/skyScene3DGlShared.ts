/**
 * skyScene3DGlShared.ts — onContextCreate 단계 함수들이 같이 쓰는 타입(첫 입력 · 루프 변수 상자).
 * skyScene3DContext.tsx 에서 옮김(2026-12-09 분해). GL 그림 시험: tools/audit/golden-sky-gl.js.
 */
import type * as THREE from 'three';
import type { ExpoWebGLRenderingContext } from 'expo-gl';
import { assignLayer, LAYER_CELESTIAL, LAYER_FRONT } from '../../engine';
import { createPrecipitationField, type PrecipitationFieldHandle } from '../../engine';
import { createToyboxField, type ToyboxFieldHandle } from '../../engine';
import type { C3 } from './skyScene3DSync';

/** onContextCreate 단계 함수들의 첫 입력 — 훅이 받은 문맥 + updateScene + GL 문맥. */
export type GK0 = C3 & { updateScene: (evalDate?: Date) => void; gl: ExpoWebGLRenderingContext };

/** 여러 단계가 같이 읽고 쓰는 렌더 루프 변수(예전엔 onContextCreate 안의 let). */
export type GlState = {
  contextLost: boolean;
  consecutiveErrors: number;
  precipitationField?: PrecipitationFieldHandle;
  lastPrecipPerfMs?: number;
  toyboxField?: ToyboxFieldHandle;
  lastToyboxPerfMs?: number;
};

/** 3D 비·눈 파티클 필드를 LAYER_FRONT 에 붙이고 분할 셰이더 사전 컴파일 큐에 등록합니다. */
export function attachPrecipitationField(
  gst: GlState,
  scene: THREE.Scene,
  camera: THREE.Camera,
  shaderCompiler: { enqueueMany: (items: { id: string; label: string; object: THREE.Object3D; camera: THREE.Camera; targetScene: THREE.Scene; priority: number }[]) => void },
): void {
  const field = createPrecipitationField();
  scene.add(field.mesh);
  assignLayer(field.mesh, LAYER_FRONT);
  gst.precipitationField = field;
  gst.lastPrecipPerfMs = 0;
  shaderCompiler.enqueueMany([
    { id: 'precip', label: 'precip', object: field.mesh, camera, targetScene: scene, priority: 29 },
  ]);
}

/** 샌드박스 토이박스 3D 이벤트 그룹을 역할별 레이어(상층 하늘=LAYER_CELESTIAL, 구름 아래=LAYER_FRONT)에 붙이고 사전 컴파일 큐에 등록합니다. */
export function attachToyboxField(
  gst: GlState,
  scene: THREE.Scene,
  camera: THREE.Camera,
  shaderCompiler: { enqueueMany: (items: { id: string; label: string; object: THREE.Object3D; camera: THREE.Camera; targetScene: THREE.Scene; priority: number }[]) => void },
): void {
  const field = createToyboxField();
  scene.add(field.group);
  field.group.layers.set(LAYER_FRONT);
  for (const child of field.group.children) {
    const targetLayer = child.userData?.toyboxLayer === 'celestial' ? LAYER_CELESTIAL : LAYER_FRONT;
    assignLayer(child, targetLayer);
  }
  gst.toyboxField = field;
  gst.lastToyboxPerfMs = 0;
  shaderCompiler.enqueueMany([
    { id: 'toybox', label: 'toybox', object: field.group, camera, targetScene: scene, priority: 30 },
  ]);
}
