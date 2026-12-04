/**
 * useSvgClock.ts — react-native-svg 다이어그램용 경량 ~24fps 애니메이션 클럭 훅.
 *
 * Android/Web의 react-native-svg에서 Animated.Value를 SVG 속성에 직접 바인딩할 때
 * 갱신이 누락되는 문제를 피하기 위해, 목표 fps로 스로틀링된 경과 시간(초)을 제공합니다.
 */
import { useEffect, useState } from 'react';

export function useSvgClock(fps = 24, active = true): number {
  const [t, setT] = useState(0);

  useEffect(() => {
    if (!active) return undefined;
    let raf = 0;
    let start: number | null = null;
    let lastEmit = -Infinity;
    const minStepMs = 1000 / Math.max(1, fps);

    const tick = (now: number) => {
      if (start === null) start = now;
      if (now - lastEmit >= minStepMs) {
        lastEmit = now;
        setT((now - start) / 1000);
      }
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [fps, active]);

  return t;
}

/** 주기(periodSec)에 맞춰 [min, max] 범위로 부드럽게 사인 왕복합니다. */
export function osc(
  t: number,
  periodSec: number,
  min = 0,
  max = 1,
  phase = 0,
): number {
  const s = 0.5 + 0.5 * Math.sin((t / periodSec) * Math.PI * 2 + phase);
  return min + (max - min) * s;
}

/** 음수 입력에서도 [0, span) 범위로 순환시키는 양수 모듈로. */
export function wrap(v: number, span: number): number {
  if (span <= 0) return 0;
  return ((v % span) + span) % span;
}
