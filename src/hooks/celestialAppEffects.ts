/**
 * celestialAppEffects.ts — useCelestialApp 안에 있던 독립 효과 · 동작(2026-12-09 분해; 본문은 줄 그대로).
 *   usePermissionSync · useCompassHeading · useClockSync · saveCurrentLocation
 * 각 훅은 예전 효과가 있던 자리에서 그대로 부르므로 효과 실행 순서는 같습니다.
 */
import { useEffect, useRef } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import * as Location from 'expo-location';
import { fetchTerrainProfile } from '../utils/weather/weather';
import { followClock } from '../utils/time/liveClock';
import type { useCelestialStore } from '../store/useCelestialStore';

type StoreState = ReturnType<typeof useCelestialStore.getState>;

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

/** "이 장소 저장" 동작 — 이미 저장됐는지 보고, 지형을 조용히 받아 두고, 이름을 물어 저장합니다. */
export async function saveCurrentLocation(p: {
  location: StoreState['location'];
  savedLocations: StoreState['savedLocations'];
  addSavedLocation: StoreState['addSavedLocation'];
}) {
  const { location, savedLocations, addSavedLocation } = p;
    if (!location) return;
    
    // Check if already saved
    const isAlreadySaved = savedLocations.some(
      loc => loc.latitude === location.coords.latitude && loc.longitude === location.coords.longitude
    );
    
    if (isAlreadySaved) {
      Alert.alert('Notification', 'This location is already saved.');
      return;
    }

    // 백그라운드 지형 데이터 조용히 패치 (약 0.5초 소요)
    let terrainData: any = undefined;
    try {
      terrainData = await fetchTerrainProfile(
        location.coords.latitude,
        location.coords.longitude,
        0,
        360
      );
    } catch (err) {
      console.warn('Failed to fetch silent terrain profile during location save:', err);
    }

    const defaultName = `Place ${savedLocations.length + 1}`;

    if (Platform.OS === 'web') {
      const name = window.prompt('Please enter a name for this place.', defaultName);
      if (name !== null) {
        const finalName = name.trim() || defaultName;
        addSavedLocation(finalName, location.coords.latitude, location.coords.longitude, terrainData);
        Alert.alert('Success', 'Place saved successfully!');
      }
    } else if (Platform.OS === 'ios') {
      Alert.prompt(
        'Save Place',
        'Please enter a name for this place.',
        [
          { text: 'Cancel', style: 'cancel' },
          { 
            text: 'Save', 
            onPress: (name: string | undefined) => {
              const finalName = name?.trim() || defaultName;
              addSavedLocation(finalName, location.coords.latitude, location.coords.longitude, terrainData);
            } 
          }
        ],
        'plain-text',
        defaultName
      );
    } else {
      // Android does not support Alert.prompt.
      addSavedLocation(defaultName, location.coords.latitude, location.coords.longitude, terrainData);
      Alert.alert('Save Place', `Place saved as '${defaultName}'!`);
    }
}
