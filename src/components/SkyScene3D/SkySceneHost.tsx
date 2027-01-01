/**
 * SkySceneHost.tsx — 웹 전용 WebGPU / 기존 WebGL2 렌더러 라우터.
 *
 * - 네이티브(Android/iOS): 분기 오버헤드 없이 즉시 기존 `SkyScene3D`(expo-gl)를 마운트합니다.
 * - 웹: `webRenderBackend` 설정(+ `?renderer=` URL 오버라이드)과 브라우저의 WebGPU 지원 여부를
 *   확인해 `SkySceneWebGPU` 또는 `SkyScene3D`(WebGL2)를 선택하며, WebGPU 초기화 실패·디바이스 손실 시
 *   자동으로 WebGL2로 폴백합니다.
 */
import { forwardRef, useCallback, useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import {
  getCachedWebGpuCapability,
  probeWebGpuCapability,
  readUrlRendererOverride,
  resolveWebRenderBackend,
  type WebGpuCapability,
} from '../../engine-webgpu';
import { useAfterFirstPaint } from '../../hooks/useAfterFirstPaint';
import { useCelestialStore } from '../../store/useCelestialStore';
import { SkyScene3D } from './SkyScene3D';
import { SkySceneWebGPU } from './SkySceneWebGPU';
import type { SkyScene3DHandle, SkyScene3DProps } from './SkyScene3DTypes';

export const SkySceneHost = forwardRef<SkyScene3DHandle, SkyScene3DProps>((props, ref) => {
  const webRenderBackend = useCelestialStore((s) => s.webRenderBackend);
  const [capability, setCapability] = useState<WebGpuCapability | null>(() => getCachedWebGpuCapability());
  const [runtimeFallback, setRuntimeFallback] = useState(false);

  const mountScene = useAfterFirstPaint();   // 웹: 글자 · 단추를 먼저 그리고 3D 는 다음 차례에(시작 멈춤 나누기)

  const effectivePref = Platform.OS === 'web'
    ? (readUrlRendererOverride() ?? webRenderBackend)
    : 'webgl';

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    if (effectivePref === 'webgl') return;
    if (capability) return;
    let cancelled = false;
    void probeWebGpuCapability().then((cap) => {
      if (!cancelled) setCapability(cap);
    });
    return () => { cancelled = true; };
  }, [effectivePref, capability]);

  // 사용자가 설정을 다시 바꾸면 런타임 폴백 상태 해제
  useEffect(() => {
    setRuntimeFallback(false);
  }, [effectivePref]);

  const handleFallbackToWebGL = useCallback((reason: string) => {
    console.warn('[SkySceneHost] WebGPU → WebGL2 자동 폴백:', reason);
    setRuntimeFallback(true);
  }, []);

  if (Platform.OS !== 'web') {
    return <SkyScene3D ref={ref} {...props} />;
  }

  if (!mountScene) return <View style={props.fullScreen ? { flex: 1, width: '100%', height: '100%' } : null} />;

  const resolved = runtimeFallback
    ? 'webgl'
    : resolveWebRenderBackend(webRenderBackend, capability);

  if (resolved === 'webgpu') {
    return (
      <SkySceneWebGPU
        ref={ref}
        {...props}
        onFallbackToWebGL={handleFallbackToWebGL}
      />
    );
  }

  return <SkyScene3D ref={ref} {...props} />;
});
