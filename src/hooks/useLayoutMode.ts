import { Platform, useWindowDimensions } from 'react-native';

export type LayoutMode = 'mobile' | 'tablet' | 'desktop';

export interface LayoutMetrics {
  mode: LayoutMode;
  isWeb: boolean;
  isDesktop: boolean;
  width: number;
  height: number;
  sidePanelWidth: number;
}

/**
 * 화면 폭과 플랫폼에 따라 모바일 / 태블릿 / 데스크탑 레이아웃 모드를 판정합니다.
 * 브라우저 리사이즈에 즉시 반응하며, 네이티브(Android/iOS)에서는 항상 모바일 쉘을 유지합니다.
 */
export function useLayoutMode(): LayoutMetrics {
  const { width, height } = useWindowDimensions();
  const isWeb = Platform.OS === 'web';
  const mode: LayoutMode = !isWeb
    ? 'mobile'
    : width >= 1024
      ? 'desktop'
      : width >= 768
        ? 'tablet'
        : 'mobile';

  return {
    mode,
    isWeb,
    isDesktop: mode === 'desktop',
    width,
    height,
    sidePanelWidth: width >= 1440 ? 400 : 360,
  };
}
