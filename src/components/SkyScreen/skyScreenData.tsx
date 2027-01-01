/**
 * skyScreenData.tsx — SkyScreen 의 한 덩어리: 자리 · 지형 · 날씨 불러오기(스토어 값 · 지형 · 해달 위치 · loadWeather).
 *
 * SkyScreen.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js.
 */
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { type SkyScene3DHandle } from '../SkyScene3D/SkyScene3D';
import type { SkyContextMenuPick } from '../SkyScene3D/SkyScene3DTypes';
import { useBarometerPressure } from '../../hooks/useBarometerAltitude';
import { useCelestialStore } from '../../store/useCelestialStore';
import { fetchTerrainProfile, fetchDayWeatherRing, fetchWeatherCanary, type CloudPathData, type TerrainData } from '../../utils/weather/weather';
import { findPresetTerrain } from '../../utils/terrain/presetTerrains';
import { isCurrentTerrainModel } from '../../utils/terrain/terrainPick';
import { weatherCacheKey, sameBucket, shouldSkipWeatherDownload, canaryPrint } from '../../utils/cache/cachePolicy';
import { hapticError } from '../../utils/ui/haptics';
import { backgroundWorkInfo } from '../../utils/perf/loadingProgress';
import { useObservedPath } from '../../hooks/useObservedPath';
import { useAppLoadingProgress } from '../../hooks/useAppLoadingProgress';
import { getMoonPositionPrecise } from '../../utils/astronomy/moonPosition';
import { sunPosition } from '../../utils/astronomy/solarPosition';
import { perfStart, perfEnd, watchJsStall } from '../../utils/perf/perfTrace';
import { t, L3 } from '../../utils/ui/i18n';
import type { MoveMode } from '../../utils/navigation/joystickMotion';
import { type SandboxShootMode } from './SandboxShootPanel';
import { rebuildPicked, targetPointOf } from '../../utils/terrain/pickedTarget';
import { type PickedTarget } from '../../utils/terrain/demPick';
import { useStyles } from './SkyScreen.styles';
import type { C0 } from './skyScreenShared';

export function useSkyHead(c: C0) {
  const { currentTime } = c;
  const sceneRef = useRef<SkyScene3DHandle>(null);
  // 해·달 걸기로 시선을 옮겼다면(시야 중심을 올려 둠) 고른 대상을 지울 때 되돌립니다.
  const styles = useStyles();
  // 2026-11-19 초보자 화면 덜어내기(docs/SANDBOX_MODE_PLAN.md 2.4): 꺼짐이 기본, 켜면 지금까지의 모든 조작.
  const expertMode = useCelestialStore(s => s.expertMode);
  const setExpertMode = useCelestialStore(s => s.setExpertMode);
  // 새 화면 틀(실험, 설정의 "실험"): 켜면 아래 시트 · 시간 막대 · 샌드박스 조작부 대신 유리 막대(SkyFrame)가 서고, 그 안에 같은 조작부가 칩 · 펼침으로 들어갑니다.
  // 샌드박스 망원 배율(전문가 모드만) — 1 이면 지금까지처럼 지상 시야각 30~120°, 20 이면 1.5~6°(달 사진용).
  const [teleX, setTeleX] = useState(1);
  const [pinchZoomActive, setPinchZoomActive] = useState(false);
  const [pinchZoomNonce, setPinchZoomNonce] = useState(0);
  const [minZoomFlashNonce, setMinZoomFlashNonce] = useState(0);
  const handlePinchZoomState = useCallback((active: boolean) => {
    setPinchZoomActive(active);
    if (active) setPinchZoomNonce(n => n + 1);
  }, []);
  const triggerMinZoomFlash = useCallback(() => {
    setMinZoomFlashNonce(n => n + 1);
  }, []);
  // 샌드박스 눈 높이(m)와 이동 모드(걷기 · 자전거 · 차 · 비행). 전문가 모드가 꺼지면 씬에는 눈 높이를 넘기지 않아 원래(1.6 m)로 돌아갑니다.
  const [eyeH, setEyeHState] = useState(1.6);
  const userChangedEyeRef = useRef(false);
  const eyeCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (eyeCommitTimerRef.current) clearTimeout(eyeCommitTimerRef.current); }, []);
  const setEyeH = useCallback((m: number) => {
    if (eyeCommitTimerRef.current) { clearTimeout(eyeCommitTimerRef.current); eyeCommitTimerRef.current = null; }
    sceneRef.current?.setEyeHeight?.(m);
    setEyeHState(m);
  }, []);
  /** 눈금 · 다이얼이 부르는 눈 높이. 끄는 동안(final=false)은 3D 장면에만 바로 넣고, 놓거나 잠깐 멈추면 화면 상태로 확정합니다(끌 때마다 화면 전체를 다시 그리지 않게). */
  const dragEyeH = useCallback((m: number, final: boolean) => {
    userChangedEyeRef.current = true;
    const live = sceneRef.current?.setEyeHeight;
    if (final || !live) { setEyeH(m); return; }
    live(m);
    if (eyeCommitTimerRef.current) clearTimeout(eyeCommitTimerRef.current);
    eyeCommitTimerRef.current = setTimeout(() => setEyeH(m), 250);
  }, [setEyeH]);
  const baroPressureHpa = useBarometerPressure();
  const [moveMode, setMoveMode] = useState<MoveMode>('bike');
  const homeCoords = useCelestialStore(s => s.homeCoords);
  // 샌드박스에서 화면을 탭해 고른 대상(지형 지점). 전문가 모드를 끄거나 위치가 바뀌면 지웁니다.
  const [picked, setPicked] = useState<PickedTarget | null>(null);
  const [pickedDetailOpen, setPickedDetailOpen] = useState(false);
  const [webContextMenu, setWebContextMenu] = useState<SkyContextMenuPick | null>(null);
  useEffect(() => { if (!expertMode) setPicked(null); }, [expertMode]);
  useEffect(() => { if (!picked) setPickedDetailOpen(false); }, [picked]);
  const goodOnly = useCelestialStore(s => !!s.notifPrefs?.goodOnly);
  const setNotifPref = useCelestialStore(s => s.setNotifPref);
  const toggleGoodOnly = (next: boolean) => {
    setNotifPref('goodOnly', next);
    // 켜면 노을 · 일출 예보도 켭니다 — 거를 알림이 있어야 합니다(02 학습의 "좋음 이상 알림"과 같은 동작).
    if (next) { setNotifPref('sunsetForecast', true); setNotifPref('sunriseForecast', true); }
  };
  const location = useCelestialStore(s => s.location);
  const weatherCacheList = useCelestialStore(s => s.weatherCacheList);
  const terrainCacheList = useCelestialStore(s => s.terrainCacheList);
  const addTerrainCache = useCelestialStore(s => s.addTerrainCache);
  const addWeatherCache = useCelestialStore(s => s.addWeatherCache);
  const language = useCelestialStore(s => s.language);
  const timezoneOffsetHours = useCelestialStore(s => s.timezoneOffsetHours);
  const isCacheHydrated = useCelestialStore(s => s.isCacheHydrated);
  const [isLayerModalVisible, setLayerModalVisible] = useState(false);
  const [trackingTarget, setTrackingTarget] = useState<string | null>(null);
  // 레이어·하늘 설정은 스토어에 둡니다 — 촬영하기(카메라)의 3D 가 같은 값으로 그리게.
  const layers = useCelestialStore(s => s.skyLayers);
  const setSkyLayers = useCelestialStore(s => s.setSkyLayers);
  const skySettings = useCelestialStore(s => s.skySettings);
  const setSkySettings = useCelestialStore(s => s.setSkySettings);

  const latitude = location?.coords.latitude ?? 37.5665;
  const longitude = location?.coords.longitude ?? 126.9780;
  const pickedRef = useRef<PickedTarget | null>(null);
  pickedRef.current = picked;
  useEffect(() => {
    const cur = pickedRef.current;
    if (!cur) return;
    const pt = targetPointOf(cur);
    if (!pt) { setPicked(null); return; }
    const tp = sceneRef.current?.targetFromLatLon?.(pt.latitude, pt.longitude, pt.elevM);
    if (!tp || tp.distM > 50_000) { setPicked(null); return; }
    setPicked(rebuildPicked(cur.kind, cur.building, tp));
  }, [latitude, longitude]);   // 자리 이동 후 고른 대상을 새 눈 기준으로 다시 계산(너무 멀어지면 해제)

  const currentDateStr = useMemo(
    () => `${currentTime.getFullYear()}-${String(currentTime.getMonth() + 1).padStart(2, '0')}-${String(currentTime.getDate()).padStart(2, '0')}`,
    [currentTime]
  );

  // 3D 지형 실루엣 및 사용자 해발 고도 State (프리셋 및 캐시 우선 초기화)
  const initialTerrain: TerrainData = useMemo(() => {
    const preset = findPresetTerrain(latitude, longitude);
    if (preset) return preset;

    const cached = terrainCacheList.find(c => Math.abs(c.latitude - latitude) < 0.05 && Math.abs(c.longitude - longitude) < 0.05 && isCurrentTerrainModel(c.data));
    if (cached?.data && Array.isArray((cached.data as any).panoramicAngles)) {
      const d = cached.data as any;
      return {
        panoramicAngles: d.panoramicAngles ?? [],
        farAngles: d.farAngles ?? [],
        bandAngles: d.bandAngles ?? [],
        bandDistancesKm: d.bandDistancesKm ?? [5, 15, 40],
        waterFrac: d.waterFrac ?? [],
        minAz: d.minAz ?? 0,
        maxAz: d.maxAz ?? 360,
        observerElevation: d.observerElevation ?? location?.coords?.altitude ?? 50,
        elevations: d.elevations ?? [],
      };
    }
    return {
      panoramicAngles: [],
      farAngles: [],
      bandAngles: [],
      bandDistancesKm: [5, 15, 40],
      waterFrac: [],
      minAz: 0,
      maxAz: 360,
      observerElevation: location?.coords.altitude ?? 50,
      elevations: [],
    };
  }, [terrainCacheList, latitude, longitude, location?.coords.altitude]);

  const [terrainData, setTerrainData] = useState<TerrainData>(initialTerrain);
  const lastFetchedCoordRef = useRef<{ lat: number; lon: number } | null>(null);

  useEffect(() => {
    if (!isCacheHydrated || !latitude || !longitude) return;

    const isDifferentLocation =
      !lastFetchedCoordRef.current ||
      Math.abs(lastFetchedCoordRef.current.lat - latitude) > 0.05 ||
      Math.abs(lastFetchedCoordRef.current.lon - longitude) > 0.05;

    if (isDifferentLocation) {
      lastFetchedCoordRef.current = { lat: latitude, lon: longitude };

      // 1. 오프라인 고정밀 프리셋 지형 우선 확인 (0ms 즉시 로드)
      const preset = findPresetTerrain(latitude, longitude);
      if (preset) {
        setTerrainData(preset);
        return;
      }

      // 2. 캐시 목록에서 탐색 (0.05° 허용치 적용)
      const cached = terrainCacheList.find(
        (item) => Math.abs(item.latitude - latitude) < 0.05 && Math.abs(item.longitude - longitude) < 0.05 && isCurrentTerrainModel(item.data)
      );

      if (cached && cached.data?.bandAngles?.length > 0) {
        setTerrainData(cached.data);
        return;
      }

      // 3. 캐시가 없으면 Open-Meteo 지형 고도 API 호출
      const reqLat = latitude;
      const reqLon = longitude;
      fetchTerrainProfile(reqLat, reqLon, 0, 360)
        .then((tData) => {
          if (
            !lastFetchedCoordRef.current ||
            Math.abs(lastFetchedCoordRef.current.lat - reqLat) > 0.05 ||
            Math.abs(lastFetchedCoordRef.current.lon - reqLon) > 0.05
          ) {
            return;
          }
          if (tData.isFallback) return;
          if (tData && Array.isArray(tData.panoramicAngles) && tData.panoramicAngles.length > 0) {
            setTerrainData(tData);
            addTerrainCache({
              key: `terrain_${reqLat.toFixed(3)}_${reqLon.toFixed(3)}`,
              latitude: reqLat,
              longitude: reqLon,
              data: tData,
              timestamp: Date.now(),
            });
          }
        })
        .catch((err) => {
          if (__DEV__) console.log('3D terrain profile fetch error:', err);
        });
    }
  }, [isCacheHydrated, latitude, longitude, terrainCacheList, addTerrainCache]);


  return { sceneRef, styles, expertMode, setExpertMode, teleX, setTeleX, pinchZoomActive, pinchZoomNonce, handlePinchZoomState, minZoomFlashNonce, triggerMinZoomFlash, eyeH, setEyeH, dragEyeH, userChangedEyeRef, baroPressureHpa, moveMode, setMoveMode, homeCoords, picked, setPicked, pickedDetailOpen, setPickedDetailOpen, webContextMenu, setWebContextMenu, goodOnly, setNotifPref, toggleGoodOnly, location, weatherCacheList, terrainCacheList, addTerrainCache, addWeatherCache, language, timezoneOffsetHours, isCacheHydrated, isLayerModalVisible, setLayerModalVisible, trackingTarget, setTrackingTarget, layers, setSkyLayers, skySettings, setSkySettings, latitude, longitude, pickedRef, currentDateStr, initialTerrain, terrainData, setTerrainData, lastFetchedCoordRef };
}
export type C1 = C0 & ReturnType<typeof useSkyHead>;

export function useSkyData(c: C1) {
  const { currentTime, latitude, longitude, weatherCacheList, currentDateStr, language, terrainData, timezoneOffsetHours, expertMode, addWeatherCache } = c;
  const sunPos = sunPosition(currentTime, latitude, longitude);
  const sunAltitude = (sunPos.altitude * 180) / Math.PI;
  const sunAzimuth = (sunPos.azimuth * 180) / Math.PI + 180;

  const moonPos = getMoonPositionPrecise(currentTime, latitude, longitude);
  const moonAltitude = (moonPos.altitude * 180) / Math.PI;
  const moonAzimuth = (moonPos.azimuth * 180) / Math.PI + 180;

  // ── 실제 기상 데이터 (스플래시 캐시 및 저장된 캐시 우선 초기화) ──────────────────────────
  const matchedWeatherCache = useMemo(() => {
    return weatherCacheList.find(c =>
      c.key.includes(currentDateStr) &&
      sameBucket(c.latitude, c.longitude, latitude, longitude)
    ) ?? null;
  }, [weatherCacheList, currentDateStr, latitude, longitude]);

  const initialWeather = useMemo(() => {
    if (matchedWeatherCache?.data && Array.isArray(matchedWeatherCache.data)) {
      return matchedWeatherCache.data as CloudPathData[];
    }
    return [];
  }, [matchedWeatherCache]);

  // 상태에는 받은 예보 원본을 두고, 화면에는 관측 보정이 매달린 고리를 넘깁니다(하늘 · 땅 · 비 · 점수가 같은 날씨를 읽게).
  const [forecastPath, setPathData] = useState<CloudPathData[]>(initialWeather);
  const pathData = useObservedPath(forecastPath, latitude, longitude, terrainData.observerElevation);
  const [isWeatherLoading, setIsWeatherLoading] = useState(false);
  const [weatherError, setWeatherError] = useState<string | null>(null);
  // 값은 더 이상 화면에 쓰이지 않고(옛 화면의 새로고침 줄) 설정자만 흐름 정리에 남습니다.
  const [, setIsForceRefreshing] = useState(false);
  const [, setWeatherRefreshError] = useState<string | null>(null);
  const loading = useAppLoadingProgress(isWeatherLoading);
  const bgWork =
    !weatherError && loading.startupDone && !!loading.vol.summary
      ? backgroundWorkInfo(loading.vol, isWeatherLoading, language)
      : null;
  const bgWorkText = bgWork ? (bgWork.detail ? `${bgWork.label} ${bgWork.detail}` : bgWork.label) : null;
  const hasBgWork = bgWork != null;
  const [showBgPill, setShowBgPill] = useState(false);
  useEffect(() => {
    if (!hasBgWork) {
      setShowBgPill(false);
      return;
    }
    const id = setTimeout(() => setShowBgPill(true), 300);
    return () => clearTimeout(id);
  }, [hasBgWork]);

  const simObj = useMemo(() => ({
    terrain: terrainData,
    pathData,
  }), [terrainData, pathData]);

  // 비동기 스토어 캐시 로드 후 initialWeather가 생기면 즉시 화면 상태 동기화
  useEffect(() => {
    if (initialWeather.length > 0 && pathData.length === 0) {
      setPathData(initialWeather);
    }
  }, [initialWeather, pathData.length]);

  // 관측점 Open-Meteo 응답의 utcOffsetSeconds(DST·반시간대 포함)로 경도 기반 폴백 타임존을 정확한 공식 타임존으로 동기화
  useEffect(() => {
    const obsPt = pathData.find(p => p.distance === 0);
    if (!obsPt || obsPt.isFallback) return;
    const utcOffsetSec = obsPt.utcOffsetSeconds;
    if (typeof utcOffsetSec !== 'number' || !Number.isFinite(utcOffsetSec)) return;
    const offsetHours = utcOffsetSec / 3600;
    const currentTz = useCelestialStore.getState().timezoneOffsetHours;
    if (Math.abs(currentTz - offsetHours) > 1e-4) {
      useCelestialStore.getState().setTimezone(offsetHours);
    }
  }, [pathData]);

  // ── 날짜 슬라이더 및 계절 마커 (맵뷰와 동일한 1년 슬라이더) ─────────────
  const tz = timezoneOffsetHours ?? 0;

  // 날짜/시간 스크롤 상태 — 스크롤 중에는 날씨 호출 차단 및 3D 볼륨 씬 재생성 보류
  const [isSliding, setIsSliding] = useState(false);
  const isDateSlidingRef = useRef(false);
  const isTimeSlidingRef = useRef(false);
  const updateSlidingState = useCallback(() => {
    setIsSliding(isDateSlidingRef.current || isTimeSlidingRef.current);
  }, []);
  const weatherDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const weatherAbortControllerRef = useRef<AbortController | null>(null);
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;
  const [sandboxShootMode, setSandboxShootMode] = useState<SandboxShootMode>('photo');
  const isAstroMode = expertMode && sandboxShootMode === 'astro';
  const skippedAstroDateRef = useRef(false);
  const prevIsAstroRef = useRef(isAstroMode);
  // 맑은 하늘 대체 자료(429 등)를 쓰는 중인지 — 알림을 띄우고 뒤에서 다시 받습니다(1·2·4·5 분 간격).
  const usingFallbackSky = Boolean((pathData as any)?.[0]?.isFallback);
  const fallbackRetryRef = useRef<{ timer: ReturnType<typeof setTimeout> | null; n: number }>({ timer: null, n: 0 });

  /**
   * 360° 전방위 날씨 로드 함수 (태양 방위와 무관)
   * 1개 지점의 초경량 카나리아 지문을 먼저 조회하여 기상청 모델 갱신 여부를 확인하고,
   * 모델 런이 같으면 대용량 요청을 100% 스킵하고 저장된 캐시를 그대로 사용합니다.
   */
  const loadWeather = useCallback(async (forceRefresh: boolean = false) => {
    if (!latitude || !longitude) return;

    if (forceRefresh && weatherDebounceTimerRef.current) {
      clearTimeout(weatherDebounceTimerRef.current);
      weatherDebounceTimerRef.current = null;
    }

    // 이전 진행 중이던 요청이 있으면 즉시 중단(Abort)
    if (weatherAbortControllerRef.current) {
      weatherAbortControllerRef.current.abort();
      weatherAbortControllerRef.current = null;
    }

    const controller = new AbortController();
    weatherAbortControllerRef.current = controller;

    const reqLat = latitude, reqLon = longitude;
    const reqTime = currentTimeRef.current;
    const reqDate = currentDateStr;
    const tLoadAll = perfStart('WeatherLoad', `${reqDate} @ ${reqLat.toFixed(2)},${reqLon.toFixed(2)} (force=${forceRefresh})`);
    watchJsStall('WeatherLoad', 5000);

    // 1) 캐시 조회 (동일 격자, 동일 날짜)
    const existingCache = weatherCacheList.find(c =>
      c.key.includes(reqDate) &&
      sameBucket(c.latitude, c.longitude, reqLat, reqLon)
    );
    const hasValidCache = Boolean(
      existingCache?.data &&
      Array.isArray(existingCache.data) &&
      existingCache.data.length > 0 &&
      !(existingCache.data as any)[0]?.isFallback
    );

    if (forceRefresh) {
      setIsForceRefreshing(true);
      setWeatherRefreshError(null);
    }

    // 2) 이미 유효한 캐시 데이터가 있고 강제 새로고침이 아닌 경우 -> 즉시 화면에 반영(SWR)하고 백그라운드에서 카나리아 지문만 재검증
    if (!forceRefresh && hasValidCache && existingCache) {
      const storedCanary = (existingCache as any)?.canaryPrint as string | undefined;
      setPathData(prev => (prev === existingCache.data ? prev : (existingCache.data as CloudPathData[])));
      setIsWeatherLoading(false);
      setWeatherError(null);
      perfEnd(tLoadAll, storedCanary ? 'cacheHitSWR' : 'cacheHitNoCanary');

      if (storedCanary) {
        void (async () => {
          try {
            const canarySeries = await fetchWeatherCanary(reqLat, reqLon, reqTime, controller.signal);
            if (controller.signal.aborted) return;
            const decision = shouldSkipWeatherDownload({
              hasValidCache,
              forceRefresh: false,
              storedCanary,
              canarySeries,
            });
            if (decision.skip) return;
            if (__DEV__) {
              console.log('[Weather] 백그라운드 카나리아: 새 모델 런 감지 — 360° 날씨 조용히 갱신');
            }
            const freshRing = await fetchDayWeatherRing(reqLat, reqLon, reqTime, true, controller.signal);
            if (controller.signal.aborted || !Array.isArray(freshRing) || freshRing.length === 0 || (freshRing as any)[0]?.isFallback) {
              return;
            }
            setPathData(freshRing);
            addWeatherCache({
              key: weatherCacheKey(reqLat, reqLon, reqDate),
              data: freshRing,
              timestamp: Date.now(),
              latitude: reqLat,
              longitude: reqLon,
              canaryPrint: canarySeries ? canaryPrint(canarySeries) : undefined,
            } as any);
          } catch {
            // 백그라운드 재검증 실패 시 이미 적용된 유효 캐시를 그대로 유지
          }
        })();
      }
      return;
    }

    // 3) 캐시가 없거나, 강제 새로고침이거나, 카나리아 지문이 갈린 경우:
    //    360° 전방위 고리 날씨를 1회 수신
    setIsWeatherLoading(true);
    setWeatherError(null);

    try {
      const tRing = perfStart('WeatherLoad', 'fetchDayWeatherRing');
      const ringData = await fetchDayWeatherRing(reqLat, reqLon, reqTime, forceRefresh, controller.signal);
      perfEnd(tRing, ringData ? `len=${ringData.length}` : 'null');

      if (controller.signal.aborted) return;

      if (!Array.isArray(ringData) || ringData.length === 0) {
        throw new Error(t('weatherLoadFailed', language));
      }

      const returnedFallback = Boolean((ringData as any)[0]?.isFallback);
      if (returnedFallback && hasValidCache && existingCache?.data) {
        // 강제 갱신 중 API 한도(429)로 폴백이 내려온 경우 기존 실제 캐시를 유지하고 사용자에게 알립니다.
        setPathData(prev => (prev === existingCache.data ? prev : (existingCache.data as CloudPathData[])));
        setWeatherRefreshError(
          L3(
            language,
            '요청 한도(429)로 새 수신을 못해 기존 캐시를 유지했습니다',
            'Rate limited (429) — kept existing cached weather',
            'リクエスト制限(429)のため既存キャッシュを維持しました',
          )
        );
        return;
      }

      const downloadedAt = Date.now();
      // 링 수신 직후 화면에 바로 반영하고, 카나리아 지문 조회는 뒤에서 순차 실행해 연결 경쟁을 피합니다.
      setPathData(ringData);
      setWeatherError(null);
      setWeatherRefreshError(null);
      setIsWeatherLoading(false);

      if (!returnedFallback) {
        const cacheKeyStr = weatherCacheKey(reqLat, reqLon, reqDate);
        addWeatherCache({
          key: cacheKeyStr,
          data: ringData,
          timestamp: downloadedAt,
          latitude: reqLat,
          longitude: reqLon,
        } as any);
        // 카나리아 지문 조회는 응답 완료를 막지 않고 백그라운드에서 보강합니다.
        void (async () => {
          const tPostCan = perfStart('WeatherLoad', 'bgPostRingCanary');
          const canarySeries = await fetchWeatherCanary(reqLat, reqLon, reqTime, controller.signal).catch(() => null);
          perfEnd(tPostCan, canarySeries ? 'ok' : 'null');
          if (controller.signal.aborted) return;
          if (canarySeries) {
            addWeatherCache({
              key: cacheKeyStr,
              data: ringData,
              timestamp: downloadedAt,
              latitude: reqLat,
              longitude: reqLon,
              canaryPrint: canaryPrint(canarySeries),
            } as any);
          }
        })();
      }
      perfEnd(tLoadAll, 'fetched');
    } catch (err: any) {
      if (controller.signal.aborted) return;
      const isTimeout = err?.name === 'AbortError';
      const msg = isTimeout
        ? L3(language, '날씨 서버 응답 시간이 초과되었습니다', 'Weather server request timed out', '天気サーバーの応答がタイムアウトしました')
        : (err?.message || t('weatherLoadFailed', language));
      console.warn(`3D weather fetch error: ${msg}`);
      if (pathData.length === 0) {
        setWeatherError(msg);
      } else if (forceRefresh) {
        setWeatherRefreshError(msg);
      }
      if (forceRefresh) hapticError();
    } finally {
      if (weatherAbortControllerRef.current === controller) {
        weatherAbortControllerRef.current = null;
        setIsWeatherLoading(false);
        setIsForceRefreshing(false);
      }
    }
  }, [latitude, longitude, currentDateStr, weatherCacheList, addWeatherCache, language, pathData.length]);


  return { sunPos, sunAltitude, sunAzimuth, moonPos, moonAltitude, moonAzimuth, matchedWeatherCache, initialWeather, pathData, setPathData, isWeatherLoading, setIsWeatherLoading, weatherError, setWeatherError, setIsForceRefreshing, setWeatherRefreshError, loading, bgWork, bgWorkText, showBgPill, setShowBgPill, simObj, tz, isSliding, setIsSliding, isDateSlidingRef, isTimeSlidingRef, updateSlidingState, weatherDebounceTimerRef, weatherAbortControllerRef, currentTimeRef, sandboxShootMode, setSandboxShootMode, isAstroMode, skippedAstroDateRef, prevIsAstroRef, usingFallbackSky, fallbackRetryRef, loadWeather };
}
export type C2 = C1 & ReturnType<typeof useSkyData>;
