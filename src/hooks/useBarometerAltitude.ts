import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import { Barometer } from 'expo-sensors';

/** 표준 기압고도 공식으로 해발 고도(m)를 계산합니다. */
export function barometricAltitudeM(pressureHpa: number, seaLevelHpa = 1013.25): number {
  const p0 = Number.isFinite(seaLevelHpa) && seaLevelHpa > 850 && seaLevelHpa < 1100 ? seaLevelHpa : 1013.25;
  return 44330 * (1 - Math.pow(Math.max(100, pressureHpa) / p0, 0.190295));
}

/**
 * 기기 기압센서로 초기 기압(hPa)을 최대 3표본 평균해 1회 취득한 뒤 즉시 구독 해제합니다.
 * 웹이나 기압센서 미지원 기기에서는 null 을 반환합니다.
 */
export function useBarometerPressure(): number | null {
  const [pressure, setPressure] = useState<number | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    let active = true;
    let sub: { remove: () => void } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const samples: number[] = [];

    const finish = () => {
      if (!active) return;
      active = false;
      sub?.remove();
      sub = null;
      if (timer) { clearTimeout(timer); timer = null; }
      if (samples.length > 0) {
        const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
        setPressure(avg);
      }
    };

    Barometer.isAvailableAsync()
      .then((available) => {
        if (!active || !available) return;
        Barometer.setUpdateInterval(200);
        sub = Barometer.addListener(({ pressure: p }) => {
          if (!active || !Number.isFinite(p) || p < 300 || p > 1100) return;
          samples.push(p);
          if (samples.length >= 3) finish();
        });
        timer = setTimeout(finish, 3000);
      })
      .catch(() => {});

    return () => {
      active = false;
      sub?.remove();
      if (timer) clearTimeout(timer);
    };
  }, []);

  return pressure;
}
