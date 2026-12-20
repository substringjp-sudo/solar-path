/**
 * SunCamera.web.tsx
 *
 * 웹 환경에서는 카메라 기능을 배제하므로 렌더링하지 않는 no-op 스텁으로 유지합니다.
 * (`expo-camera`, `@shopify/react-native-skia`, `modules/astro-camera` 네이티브 의존성 격리 유지)
 */
import type React from 'react';
import type { SunCameraProps } from './SunCameraShared';

export type { CameraViewMode } from './SunCameraShared';

export const SunCamera: React.FC<SunCameraProps> = () => null;
