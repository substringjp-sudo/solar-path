/**
 * SunCameraViewTypes.ts — SunCamera 화면 조각 컴포넌트들이 받는 값 묶음 `JK`.
 * 단계 훅들의 결과(C9) + 일찍 나가기 뒤 본체에서 계산하는 값들. SunCamera.tsx 에서 옮김(2026-12-09 분해).
 */
import type { Attitude } from '../../utils/photo/arVision';
import type { C9 } from './SunCameraLens';

export type JK = C9 & {
  hhmmAt: (d: Date) => string;
  localNowMs: number;
  dayStartUtcMs: number;
  countdown: { label: string; value: string } | null;
  overlayAttitude: Attitude;
  handleCapturePress: C9['handleCapture'];
  isTransparentStage: boolean;
};
