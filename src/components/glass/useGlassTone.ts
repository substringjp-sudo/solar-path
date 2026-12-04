/**
 * useGlassTone.ts — 하늘 위 조작부(막 · 유리 · 글자)가 쓰는 "지금 하늘 밝기"(docs/wiki/ui-guide.md).
 * 값은 SkyScreen 이 해 고도로 정해 스토어에 넣고, 가운데 패널 · 촬영 화면은 `GlassToneProvider value={0}` 로 어둡게 고정합니다.
 */
import React from 'react';
import { useCelestialStore } from '../../store/useCelestialStore';
import { glassInk, type GlassInk } from '../../theme/glassTokens';

const ToneOverride = React.createContext<number | null>(null);
export const GlassToneProvider: React.FC<{ value: number; children?: React.ReactNode }> = ({ value, children }) =>
  React.createElement(ToneOverride.Provider, { value }, children);

export function useGlassInk(): GlassInk {
  const forced = React.useContext(ToneOverride);
  const stored = useCelestialStore(s => s.skyTone);
  // 0.04 단위로 양자화해 불필요한 다시 그리기를 줄입니다.
  const t = Math.round((forced ?? stored) * 25) / 25;
  return React.useMemo(() => glassInk(t), [t]);
}
