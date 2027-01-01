/**
 * useAfterFirstPaint.ts — 웹에서 무거운 부분을 첫 화면(로딩 그림)이 그려진 다음 차례에 붙이는 신호.
 *
 * 처음엔 false, 한 번 그려지면 true. startTransition 이라 그 뒤의 그리기는 React 가 짧게 나눠 하고, 그 안의 effect 는 또 다른 차례에 돕니다.
 * 폰은 네이티브 스플래시가 첫 화면을 맡으므로 처음부터 true.
 */
import { startTransition, useEffect, useState } from 'react';
import { Platform } from 'react-native';

export function useAfterFirstPaint(): boolean {
  const [ready, setReady] = useState(Platform.OS !== 'web');
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    let done = false;
    const go = () => { if (!done) { done = true; startTransition(() => setReady(true)); } };
    const raf = requestAnimationFrame(() => { setTimeout(go, 0); });
    const late = setTimeout(go, 250);   // 가려진 탭에서는 requestAnimationFrame 이 돌지 않음
    return () => { done = true; cancelAnimationFrame(raf); clearTimeout(late); };
  }, []);
  return ready;
}
