import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import * as Location from 'expo-location';

export interface LiveGpsOptions {
  /** 활성화 여부(포그라운드 + 화면 활성 등). */
  enabled: boolean;
  /** 유효 GPS 좌표 수신 시 콜백(정확도 60m 이하만 전달). */
  onPosition: (coords: { latitude: number; longitude: number; accuracy: number | null }) => void;
}

/**
 * 포그라운드 활성 상태에서만 기기 GPS 이동을 구독합니다(3m / 2초 간격, 정확도 60m 초과 표본 무시).
 * 권한이 없거나 웹 환경에서는 조용히 비활성화됩니다.
 */
export function useLiveGpsFollow({ enabled, onPosition }: LiveGpsOptions): void {
  const cbRef = useRef(onPosition);
  cbRef.current = onPosition;

  useEffect(() => {
    if (!enabled || Platform.OS === 'web') return;
    let active = true;
    let sub: Location.LocationSubscription | null = null;

    const stopWatch = () => {
      sub?.remove();
      sub = null;
    };

    const startWatch = async () => {
      if (!active || sub) return;
      try {
        const perm = await Location.getForegroundPermissionsAsync();
        if (!active || perm.status !== 'granted') return;
        sub = await Location.watchPositionAsync(
          {
            accuracy: Location.Accuracy.Balanced,
            distanceInterval: 3,
            timeInterval: 2000,
          },
          (loc) => {
            if (!active) return;
            const { latitude, longitude, accuracy } = loc.coords;
            if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
            if (accuracy != null && accuracy > 60) return;
            cbRef.current({ latitude, longitude, accuracy: accuracy ?? null });
          },
        );
      } catch {
        // 위치 서비스 꺼짐/권한 거부 등은 무시
      }
    };

    if (AppState.currentState === 'active') void startWatch();
    const appSub = AppState.addEventListener('change', (next) => {
      if (next === 'active') void startWatch();
      else stopWatch();
    });

    return () => {
      active = false;
      appSub.remove();
      stopWatch();
    };
  }, [enabled]);
}
