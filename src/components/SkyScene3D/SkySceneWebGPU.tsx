/**
 * SkySceneWebGPU.tsx — 네이티브(Android/iOS)용 스텁.
 *
 * WebGPU 경로는 웹 전용(.web.tsx)이므로 네이티브 번들에는
 * WebGPU 엔진이나 WGSL 코드가 전혀 포함되지 않습니다.
 */
import { forwardRef } from 'react';
import type { SkyScene3DHandle, SkyScene3DProps } from './SkyScene3DTypes';

export interface SkySceneWebGPUProps extends SkyScene3DProps {
  onFallbackToWebGL?: (reason: string) => void;
}

export const SkySceneWebGPU = forwardRef<SkyScene3DHandle, SkySceneWebGPUProps>((_props, _ref) => null);
