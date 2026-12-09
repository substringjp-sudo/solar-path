/**
 * skyScene3DGlShared.ts — onContextCreate 단계 함수들이 같이 쓰는 타입(첫 입력 · 루프 변수 상자).
 * skyScene3DContext.tsx 에서 옮김(2026-12-09 분해). GL 그림 시험: tools/audit/golden-sky-gl.js.
 */
import type { ExpoWebGLRenderingContext } from 'expo-gl';
import type { C3 } from './skyScene3DSync';

/** onContextCreate 단계 함수들의 첫 입력 — 훅이 받은 문맥 + updateScene + GL 문맥. */
export type GK0 = C3 & { updateScene: (evalDate?: Date) => void; gl: ExpoWebGLRenderingContext };

/** 여러 단계가 같이 읽고 쓰는 렌더 루프 변수(예전엔 onContextCreate 안의 let). */
export type GlState = {
  contextLost: boolean;
  consecutiveErrors: number;
};
