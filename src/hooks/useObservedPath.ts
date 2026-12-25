/**
 * useObservedPath.ts — 화면이 쓰는 예보 고리에 관측 보정을 매답니다(`utils/weather/observedWeather.ts`).
 * 하늘 · 02 예보 · 학습 · 카메라가 모두 이것으로 받은 배열을 쓰므로 같은 시각이면 같은 날씨입니다.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { observationVersion, pullObservations, subscribeObservations } from '../utils/weather/observationStore';
import { observedPath } from '../utils/weather/observedWeather';
import type { CloudPathData } from '../utils/weather/weather';

const REFRESH_MS = 10 * 60_000;

/** 이 자리의 공항 보고를 바로, 그 뒤 10 분마다 받아 둡니다. 여러 화면이 함께 켜도 실제 요청은 하나입니다. */
export function useObservationFeed(lat: number | null | undefined, lon: number | null | undefined, enabled = true): void {
  useEffect(() => {
    if (!enabled || lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    void pullObservations(lat, lon);
    const id = setInterval(() => { if (AppState.currentState === 'active') void pullObservations(lat, lon); }, REFRESH_MS);
    return () => clearInterval(id);
  }, [lat, lon, enabled]);
}

/** 고리마다 보정을 매다는 함수. 관측이 바뀌면 함수도 새것이 됩니다. */
export function useObservePath(lat: number | null | undefined, lon: number | null | undefined, groundM: number | null | undefined, enabled = true) {
  useObservationFeed(lat, lon, enabled);
  const version = useSyncExternalStore(subscribeObservations, observationVersion, observationVersion);
  return useCallback(
    (path: CloudPathData[]): CloudPathData[] => (lat == null || lon == null ? path : observedPath(path, { lat, lon, groundM: groundM ?? 50 })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lat, lon, groundM, version],
  );
}

export function useObservedPath<T extends CloudPathData[] | null>(path: T, lat: number | null | undefined, lon: number | null | undefined, groundM: number | null | undefined, enabled = true): T {
  const observe = useObservePath(lat, lon, groundM, enabled);
  return useMemo(() => (path ? observe(path) as T : path), [path, observe]);
}
