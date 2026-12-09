/**
 * celestialAppEffects.ts — useCelestialApp 안에 있던 독립 효과 · 동작(2026-12-09 분해; 본문은 줄 그대로).
 *   usePermissionSync · useCompassHeading · useClockSync
 * 각 훅은 예전 효과가 있던 자리에서 그대로 부르므로 효과 실행 순서는 같습니다.
 */
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import * as Location from 'expo-location';
import { followClock } from '../utils/time/liveClock';

/** AppState 리스너: 포그라운드 복귀 시 권한 실시간 동기화 */
export function usePermissionSync(checkPermissions: () => void) {
  useEffect(() => {
    checkPermissions();
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'active') {
        checkPermissions();
      }
    });
    return () => {
      subscription.remove();
    };
  }, [checkPermissions]);
}

/** 나침반: OS 보정 방위 → 저역통과 스무딩 → 사용자 회전각. */
export function useCompassHeading(isGyroEnabled: boolean, setUserRotation: (v: number) => void) {
  const lastHeading = useRef(0);

  useEffect(() => {
    let headingSubscription: any = null;

    if (isGyroEnabled) {
      const startWatching = async () => {
        try {
          headingSubscription = await Location.watchHeadingAsync((data) => {
            const heading = data.trueHeading !== -1 ? data.trueHeading : data.magHeading;
            
            // 보정된 회전각을 기기 물리 회전 방향과 일치하게 반전
            let finalHeading = (360 - heading) % 360;

            // Low-pass filter 스무딩
            const prev = lastHeading.current;
            const diff = ((finalHeading - prev + 540) % 360) - 180;
            
            if (Math.abs(diff) < 0.2) return;

            const smoothed = (prev + diff * 0.15 + 360) % 360;
            const finalVal = Math.round(smoothed * 10) / 10;

            lastHeading.current = finalVal;
            setUserRotation(finalVal);
          });
        } catch (err) {
          console.error('Failed to start compass heading watch:', err);
        }
      };
      startWatching();
    }

    return () => {
      if (headingSubscription) {
        headingSubscription.remove();
      }
    };
  }, [isGyroEnabled, setUserRotation]);
}

/** 시계 맞추기: followClock(1분 + 앱 활성화) 과 분 정각 정렬 두 효과. */
export function useClockSync(syncClock: () => void, isTimeMachineEnabled: boolean) {
  useEffect(() => {
    const onActive = (fn: () => void) => {
      const subscription = AppState.addEventListener('change', (nextAppState) => {
        if (nextAppState === 'active') fn();
      });
      return () => subscription.remove();
    };
    return followClock(syncClock, onActive);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- syncClock 은 ref 와 고정된 updateTime 만 읽습니다
  }, []);

  // followClock 의 1분 간격과 별개로, LIVE 모드에서는 실제 분 정각(:00초)에 맞춰 스토어 시각을 정렬합니다.
  useEffect(() => {
    if (isTimeMachineEnabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNextMinute = () => {
      const delay = 60_000 - (Date.now() % 60_000) + 20;
      timer = setTimeout(() => {
        syncClock();
        scheduleNextMinute();
      }, delay);
    };
    scheduleNextMinute();
    return () => {
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTimeMachineEnabled]);
}
