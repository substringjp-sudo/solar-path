/**
 * useAppLoadingProgress — 스토어의 preloadStatus · isAppReady 를 읽어 통합 로딩 진행률 훅에 넘기는 얇은 껍데기.
 * (utils/perf/loadingProgress 가 store 를 거꾸로 가져오지 않게 하려고 이쪽으로 뺐습니다.)
 */
import { useCelestialStore } from '../store/useCelestialStore';
import { useLoadingProgress } from '../utils/perf/loadingProgress';

export function useAppLoadingProgress(weatherLoading = false, enabled = true) {
  const preloadStatus = useCelestialStore(s => (enabled ? s.preloadStatus : 'simulationReady'));
  const sceneRendered = useCelestialStore(s => (enabled ? s.isAppReady : true));
  return useLoadingProgress(weatherLoading, enabled, preloadStatus, sceneRendered);
}
