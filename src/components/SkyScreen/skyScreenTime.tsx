/**
 * skyScreenTime.tsx — SkyScreen 의 한 덩어리: 날짜 · 시간 끌기와 하늘 단계(지도 · 우주) 전환 효과.
 *
 * SkyScreen.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js.
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import { type CloudPathData } from '../../utils/weather/weather';
import { sameBucket } from '../../utils/cache/cachePolicy';
import type { C2 } from './skyScreenData';
import { type ScrubKind } from './skyScreenShared';

export function useSkyTime(c: C2) {
  const { isDateSlidingRef, updateSlidingState, weatherDebounceTimerRef, weatherAbortControllerRef, setIsWeatherLoading, weatherCacheList, latitude, longitude, setPathData, fallbackRetryRef, usingFallbackSky, isAstroMode, loadWeather, pathData, setCurrentTime, isTimeSlidingRef, skippedAstroDateRef, currentDateStr, isCacheHydrated, prevIsAstroRef, setWeatherRefreshError } = c;
  const handleDateSlidingStart = useCallback(() => {
    isDateSlidingRef.current = true;
    updateSlidingState();
    // 1) 2초 타이머 즉시 취소
    if (weatherDebounceTimerRef.current) {
      clearTimeout(weatherDebounceTimerRef.current);
      weatherDebounceTimerRef.current = null;
    }
    // 2) 진행 중이던 기존 날씨 요청 즉시 중단
    if (weatherAbortControllerRef.current) {
      weatherAbortControllerRef.current.abort();
      weatherAbortControllerRef.current = null;
      setIsWeatherLoading(false);
    }
  }, [updateSlidingState]);

  /**
   * 날짜 손잡이를 끄는 동안 — 남아 있는 날씨 요청·타이머를 끊고, 받아 둔 날씨가 있으면 그 날의 하늘로 바로 바꿉니다.
   * (시각은 하단 막대가 이미 정해 `newDate` 로 넘깁니다.)
   */
  const handleDateScrubPreview = useCallback((newDate: Date) => {
    if (weatherDebounceTimerRef.current) {
      clearTimeout(weatherDebounceTimerRef.current);
      weatherDebounceTimerRef.current = null;
    }
    if (weatherAbortControllerRef.current) {
      weatherAbortControllerRef.current.abort();
      weatherAbortControllerRef.current = null;
      setIsWeatherLoading(false);
    }
    const newDateStr = `${newDate.getFullYear()}-${String(newDate.getMonth() + 1).padStart(2, '0')}-${String(newDate.getDate()).padStart(2, '0')}`;
    const cached = weatherCacheList.find(c =>
      c.key.includes(newDateStr) && sameBucket(c.latitude, c.longitude, latitude, longitude)
    );
    if (cached?.data && Array.isArray(cached.data) && cached.data.length > 0) {
      setPathData(prev => (prev === cached.data ? prev : (cached.data as CloudPathData[])));
    }
  }, [weatherCacheList, latitude, longitude]);

  useEffect(() => {
    const st = fallbackRetryRef.current;
    if (st.timer) { clearTimeout(st.timer); st.timer = null; }
    if (!usingFallbackSky || isAstroMode) { st.n = 0; return; }
    const waitMs = Math.min(300_000, 60_000 * 2 ** st.n);
    st.timer = setTimeout(() => {
      st.timer = null;
      st.n += 1;
      loadWeather(false);
    }, waitMs);
    return () => { if (st.timer) { clearTimeout(st.timer); st.timer = null; } };
  }, [usingFallbackSky, isAstroMode, pathData, loadWeather]);

  /** 하단 막대가 고른 시각. 날짜 손잡이를 끄는 중이면 위 정리를 먼저 하고 시각을 반영합니다. */
  const handleBarPick = useCallback((time: Date, meta?: { scrub?: ScrubKind }) => {
    if (meta?.scrub === 'date') handleDateScrubPreview(time);
    setCurrentTime(time);
  }, [handleDateScrubPreview, setCurrentTime]);

  const handleBarSlidingStart = useCallback((kind: ScrubKind) => {
    if (kind === 'date') handleDateSlidingStart();
    else { isTimeSlidingRef.current = true; updateSlidingState(); }
  }, [handleDateSlidingStart, updateSlidingState]);

  /** 하늘을 떠나 지도·구 단계에 있는지 — 그때는 "지도로" 버튼 대신 지도 위 "착륙"이 돌아오는 길입니다. */
  const [ascended, setAscended] = useState(false);
  const [spaceMode, setSpaceMode] = useState(false);
  const spaceModeRef = useRef(false);
  // 샌드박스는 지상 단계에서만 수동 노출을 적용하고, 상공·우주로 올라가면 일반 시뮬레이션 노출('metered')을 씁니다.
  const prevWasAscendedRef = useRef(false);

  const handleDateSlidingComplete = useCallback(() => {
    isDateSlidingRef.current = false;
    updateSlidingState();
    if (weatherDebounceTimerRef.current) {
      clearTimeout(weatherDebounceTimerRef.current);
      weatherDebounceTimerRef.current = null;
    }
    if (isAstroMode || ascended) {
      skippedAstroDateRef.current = true;
      return;
    }
    // 스크롤을 떼고 250ms 뒤에 검증 및 로드 (기존 2초에서 대폭 단축하여 즉각 반응)
    weatherDebounceTimerRef.current = setTimeout(() => {
      weatherDebounceTimerRef.current = null;
      loadWeather(false);
    }, 250);
  }, [updateSlidingState, loadWeather, isAstroMode, ascended]);

  const handleBarSlidingComplete = useCallback((kind: ScrubKind) => {
    if (kind === 'date') handleDateSlidingComplete();
    else { isTimeSlidingRef.current = false; updateSlidingState(); }
  }, [handleDateSlidingComplete, updateSlidingState]);

  const prevDateStrRef = useRef(currentDateStr);
  const prevLatLonRef = useRef(`${latitude?.toFixed(4)},${longitude?.toFixed(4)}`);
  const isMountedRef = useRef(false);

  useEffect(() => {
    // 디스크 캐시 로딩이 끝나지 않았으면 대기
    if (!isCacheHydrated) return;

    const latLonStr = `${latitude?.toFixed(4)},${longitude?.toFixed(4)}`;
    const isDateChanged = prevDateStrRef.current !== currentDateStr;
    const isLocChanged = prevLatLonRef.current !== latLonStr;
    const wasAstroMode = prevIsAstroRef.current;
    const wasAscended = prevWasAscendedRef.current;

    prevDateStrRef.current = currentDateStr;
    prevLatLonRef.current = latLonStr;
    prevIsAstroRef.current = isAstroMode;
    prevWasAscendedRef.current = ascended;

    // 슬라이더 스크롤 중일 때는 즉시 로드하지 않고 타이머에 위임
    if (isDateSlidingRef.current || isTimeSlidingRef.current) {
      if (weatherDebounceTimerRef.current) {
        clearTimeout(weatherDebounceTimerRef.current);
        weatherDebounceTimerRef.current = null;
      }
      if (weatherAbortControllerRef.current) {
        weatherAbortControllerRef.current.abort();
        weatherAbortControllerRef.current = null;
        setIsWeatherLoading(false);
      }
      return;
    }

    // 마운트 시 (또는 isCacheHydrated 완료 직후): 캐시 먼저 확인
    if (!isMountedRef.current) {
      isMountedRef.current = true;
      const cached = weatherCacheList.find(c =>
        c.key.includes(currentDateStr) && sameBucket(c.latitude, c.longitude, latitude, longitude)
      );
      if (cached?.data && Array.isArray(cached.data) && cached.data.length > 0) {
        setPathData(prev => (prev === cached.data ? prev : (cached.data as CloudPathData[])));
        return;
      }
      if (pathData.length === 0) {
        loadWeather(false);
      }
      return;
    }

    const resumedFromAstro = ((wasAstroMode && !isAstroMode) || (wasAscended && !ascended)) && skippedAstroDateRef.current;

    if (isDateChanged || isLocChanged || resumedFromAstro) {
      setWeatherRefreshError(null);
      // 캐시에 데이터가 있으면 즉시 교체
      const cached = weatherCacheList.find(c =>
        c.key.includes(currentDateStr) && sameBucket(c.latitude, c.longitude, latitude, longitude)
      );
      if (cached?.data && Array.isArray(cached.data) && cached.data.length > 0) {
        setPathData(prev => (prev === cached.data ? prev : (cached.data as CloudPathData[])));
      }

      if (weatherAbortControllerRef.current) {
        weatherAbortControllerRef.current.abort();
        weatherAbortControllerRef.current = null;
        setIsWeatherLoading(false);
      }
      if (weatherDebounceTimerRef.current) {
        clearTimeout(weatherDebounceTimerRef.current);
        weatherDebounceTimerRef.current = null;
      }

      // 천체 모드 또는 우주/지도 모드에서 날짜만 바뀐 경우 날씨 서버 요청을 건너뜁니다
      if ((isAstroMode || ascended) && isDateChanged && !isLocChanged) {
        skippedAstroDateRef.current = true;
        return;
      }

      skippedAstroDateRef.current = false;
      // 날짜나 위치가 변경된 경우: 250ms 디바운스
      weatherDebounceTimerRef.current = setTimeout(() => {
        weatherDebounceTimerRef.current = null;
        loadWeather(false);
      }, 250);
      return;
    }
  }, [isCacheHydrated, latitude, longitude, currentDateStr, isAstroMode, ascended, loadWeather, pathData.length, weatherCacheList]);

  useEffect(() => {
    return () => {
      if (weatherDebounceTimerRef.current) clearTimeout(weatherDebounceTimerRef.current);
      if (weatherAbortControllerRef.current) weatherAbortControllerRef.current.abort();
    };
  }, []);

  // ── 하루치 사전 계산 ─────────────────────────────────────────────────────
  //
  // "새로 만들기"를 누르면 그 장소·그 날짜의 하늘을 통째로 계산합니다.
  // 그 뒤로는 시간을 아무리 움직여도 네트워크도, fBm도 다시 돌지 않고
  // 키프레임 사이 보간만 합니다 (utils/skyTimeline.ts).

  return { handleDateSlidingStart, handleDateScrubPreview, handleBarPick, handleBarSlidingStart, ascended, setAscended, spaceMode, setSpaceMode, spaceModeRef, prevWasAscendedRef, handleDateSlidingComplete, handleBarSlidingComplete, prevDateStrRef, prevLatLonRef, isMountedRef };
}
export type C3 = C2 & ReturnType<typeof useSkyTime>;
