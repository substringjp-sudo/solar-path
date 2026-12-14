import { useEffect, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

export function isAppForeground(state: AppStateStatus | undefined = AppState?.currentState): boolean {
  return state !== 'background' && state !== 'inactive';
}

/**
 * 앱이 포그라운드 상태가 될 때까지 대기합니다.
 * 이미 포그라운드면 즉시 resolve 되며, 백그라운드 중에는 이벤트를 기다립니다.
 */
export function waitForAppActive(): Promise<void> {
  if (isAppForeground(AppState?.currentState) || !AppState?.addEventListener) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      sub.remove();
      resolve();
    };
    const sub = AppState.addEventListener('change', (nextState) => {
      if (isAppForeground(nextState)) finish();
    });
    if (isAppForeground(AppState.currentState)) finish();
  });
}

/**
 * 앱이 포그라운드(active) 상태인지 추적합니다.
 * 백그라운드/비활성 전환 시 폴링·애니메이션·루프를 정지하는 데 사용합니다.
 */
export function useAppActive(): boolean {
  const [active, setActive] = useState<boolean>(() => isAppForeground(AppState?.currentState));

  useEffect(() => {
    if (!AppState?.addEventListener) return undefined;
    setActive(isAppForeground(AppState.currentState));
    const sub = AppState.addEventListener('change', (nextState) => {
      setActive(isAppForeground(nextState));
    });
    return () => sub.remove();
  }, []);

  return active;
}
