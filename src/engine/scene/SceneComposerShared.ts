/**
 * SceneComposerShared.ts — createSceneComposer 단계 함수들이 같이 쓰는 첫 입력 타입.
 * SceneComposer.ts 에서 그대로 옮긴 것(2026-12-09 분해). 그림 고정 시험: tools/audit/golden-composer.js.
 */
import type { BloomConfig, GodRayConfig } from './SceneComposerCore';

/** 단계 함수들의 첫 입력 — createSceneComposer 가 받은 인자. */
export interface CmpC0 { width: number; height: number; softScale: number; bloomCfg: BloomConfig; rayCfg: GodRayConfig; ditherAmount: number; }
