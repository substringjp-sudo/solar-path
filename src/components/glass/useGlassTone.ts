/**
 * useGlassTone.ts — 하늘 위 조작부(칩 · 단추 · 아래 막대 · 패널)가 쓰는 매트 재질의 색(docs/wiki/ui-guide.md).
 * 테마(밝게 · 어둡게 · 시스템)를 따르고, 촬영 화면은 `ForceScheme dark` 로 어둡게 고정합니다. `forceDark` 로도 고정할 수 있습니다.
 */
import React from 'react';
import { shellInk, type GlassInk } from '../../theme/glassTokens';
import { palettes } from '../../theme/tokens';
import { useScheme } from '../../theme/useTheme';

export function useGlassInk(forceDark = false): GlassInk {
  const s = useScheme();
  const scheme = forceDark ? 'dark' : s;
  return React.useMemo(() => shellInk(palettes[scheme].color, scheme), [scheme]);
}
