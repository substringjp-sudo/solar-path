/**
 * skyScene3DUpdShared.ts — updateScene 단계 함수들이 같이 쓰는 타입(첫 입력 · 변수 상자).
 * skyScene3DContext.tsx 에서 옮김(2026-12-09 분해). GL 그림 시험: tools/audit/golden-sky-gl.js.
 */
import type { syncDemAndSeaUniformsImpl } from './skySurfaceUniforms';
import type { SampledSky } from '../../utils/weather/skyTimeline';
import type { C3 } from './skyScene3DSync';

/** updateScene 단계 함수들의 첫 입력 — 훅이 받은 문맥 + 그 함수 인자 · 이웃 함수. */
export type UK0 = C3 & { evalDate?: Date; syncDemAndSeaUniforms: (args: Parameters<typeof syncDemAndSeaUniformsImpl>[1]) => void; rebuildCloudsForDate: (targetDate: Date, sampled?: SampledSky | null) => void };

/** 여러 단계가 같이 읽고 쓰는 변수 상자. */
export type UKState = {

};
