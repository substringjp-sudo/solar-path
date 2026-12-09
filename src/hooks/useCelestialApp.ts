import { perfAction } from '../utils/perf/appPerf';

/** 창 열기/닫기 setter 에 전환 계측을 입힙니다. */
function tracedSetter(set: (v: any) => void, name: string) {
  return (v: any) => { if (typeof v === 'boolean') perfAction(`화면:${name} ${v ? '열기' : '닫기'}`); set(v); };
}
import { perfBeginLoad } from '../utils/perf/perfWatch';
import { useThemeColors, useScheme } from '../theme/useTheme';
import { useEffect, useState, useRef, useMemo } from 'react';
import { Dimensions, Animated, Platform } from 'react-native';
import { useCelestialStore } from '../store/useCelestialStore';
import { getCelestialEvents } from '../utils/astronomy/celestial';
import { localDayKey, clampMs } from '../utils/time/timeBar';
import { getGoldenTimeInfo } from '../utils/photo/sunCamera';
import { TAB_ORDER, type AppTab } from '../components/AppHeader';
import { getLocalTimeAtLocation, getSystemTimeFromLocationTime } from '../utils/timezone';

import { springTo, timeTo } from '../theme/motion';
import { DEFAULT_NOTIF_PREFS } from '../utils/notify/notificationPlan';



import { useSkyNotifications } from './celestialAppNotifications';
import { usePermissionSync, useCompassHeading, useClockSync, saveCurrentLocation } from './celestialAppEffects';

export function useCelestialApp() {
  const { width } = Dimensions.get('window');
  
  const defaultCoords = { latitude: 37.5665, longitude: 126.9780 }; 
  const currentTime = useCelestialStore(s => s.currentTime);
  const location = useCelestialStore(s => s.location);
  const timezoneOffsetHours = useCelestialStore(s => s.timezoneOffsetHours);
  const timezoneLabel = useCelestialStore(s => s.timezoneLabel);
  const isTimeMachineEnabled = useCelestialStore(s => s.isTimeMachineEnabled);
  const userRotation = useCelestialStore(s => s.userRotation);
  const isGyroEnabled = useCelestialStore(s => s.isGyroEnabled);
  const errorMsg = useCelestialStore(s => s.errorMsg);
  const savedLocations = useCelestialStore(s => s.savedLocations);
  const myPhotos = useCelestialStore(s => s.myPhotos);
  const locationPermission = useCelestialStore(s => s.locationPermission);
  const cameraPermission = useCelestialStore(s => s.cameraPermission);
  const isSimulationLoading = useCelestialStore(s => s.isSimulationLoading);
  const language = useCelestialStore(s => s.language);
  const isAppReady = useCelestialStore(s => s.isAppReady);
  const initialTab = useCelestialStore(s => s.initialTab);
  const isCacheHydrated = useCelestialStore(s => s.isCacheHydrated);
  const setCurrentTime = useCelestialStore(s => s.setCurrentTime);
  const setLocation = useCelestialStore(s => s.setLocation);
  const setTimeMachineEnabled = useCelestialStore(s => s.setTimeMachineEnabled);
  const setUserRotation = useCelestialStore(s => s.setUserRotation);
  const setGyroEnabled = useCelestialStore(s => s.setGyroEnabled);
  const resetRotation = useCelestialStore(s => s.resetRotation);
  const setErrorMsg = useCelestialStore(s => s.setErrorMsg);
  const updateTime = useCelestialStore(s => s.updateTime);
  const pinTime = useCelestialStore(s => s.pinTime);
  const addSavedLocation = useCelestialStore(s => s.addSavedLocation);
  const removeSavedLocation = useCelestialStore(s => s.removeSavedLocation);
  const addMyPhoto = useCelestialStore(s => s.addMyPhoto);
  const removeMyPhoto = useCelestialStore(s => s.removeMyPhoto);
  const uploadAndPostPhoto = useCelestialStore(s => s.uploadAndPostPhoto);
  const checkPermissions = useCelestialStore(s => s.checkPermissions);
  const requestLocationPermission = useCelestialStore(s => s.requestLocationPermission);
  const requestCameraPermission = useCelestialStore(s => s.requestCameraPermission);
  const storedNotifPrefs = useCelestialStore(s => s.notifPrefs);
  // 저장된 설정에 새 항목이 없을 수 있어(앱 업데이트) 기본값 위에 얹습니다.
  const notifPrefs = { ...DEFAULT_NOTIF_PREFS, ...storedNotifPrefs };



  // 현지 기준 가상 시간 계산 (실제 법정 오프셋 반영)
  const currentTimeLocal = useMemo(() => {
    return getLocalTimeAtLocation(currentTime, timezoneOffsetHours);
  }, [currentTime, timezoneOffsetHours]);

  const [animating, setAnimating] = useState(false);
  const animatingRef = useRef(animating);
  animatingRef.current = animating;
  // 시계를 따라가는 중이면 지금으로 맞춥니다 — 사용자가 고른(붙든) 시각은 `updateTime` 이 그대로 둡니다
  // (utils/liveClock.ts). "지금" 애니메이션 중에는 그것이 시각을 옮기고 있으니 건드리지 않습니다.
  const syncClock = () => {
    if (!animatingRef.current) updateTime();
  };
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [isMapVisible, setMapVisible] = useState(false);
  const [isSavedListVisible, setSavedListVisible] = useState(false);
  const [isSettingsVisible, setSettingsVisible] = useState(false);
  const [activeTab, setActiveTabState] = useState<AppTab>('sky');

  const hasInitializedTab = useRef(false);
  useEffect(() => {
    if (isAppReady && !hasInitializedTab.current) {
      hasInitializedTab.current = true;
      // 앱 진입 시 기본 페이지는 항상 시뮬레이션('sky', expertMode: false)으로 엽니다.
      const startTab: AppTab = initialTab === 'learn' ? 'learn' : 'sky';
      if (startTab === 'sky') useCelestialStore.getState().setExpertMode(false);
      setActiveTabState(startTab);
      const toIdx = tabOrder.indexOf(startTab);
      contentTranslateX.setValue(-Math.max(0, toIdx) * width);
    }
  }, [isAppReady, initialTab, width]);

  const setActiveTab = (tab: AppTab) => {
    if (tab !== prevTabRef.current) perfAction(`화면:탭 ${prevTabRef.current}→${tab}`);
    setActiveTabState(tab as any);
    animateContent(tab);
  };
  const [isSunCameraVisible, setSunCameraVisibleState] = useState(false);
  /**
   * 카메라는 **지금** 하늘에 3D 를 겹쳐 찍고, 그 3D 는 스토어의 `currentTime` 으로 그립니다. 시계를 따라가는
   * 중이면 여는 순간 지금으로 맞춥니다 — 멈춘 시각으로 그려, 후쿠이 21:02 기록에 17시대 노을이 담겼습니다.
   * 사용자가 고른(붙든) 시각은 그대로 둡니다.
   */
  const setSunCameraVisible = (visible: boolean) => {
    perfAction(visible ? '화면:카메라 열기' : '화면:카메라 닫기');
    if (visible) syncClock();
    setSunCameraVisibleState(visible);
  };
  const contentOpacity = useRef(new Animated.Value(1)).current;
  const prevTabRef = useRef(activeTab);

  // Theme Logic (Forced to true to default to Light Theme as requested)
  const isDay = true;
  const themeAnim = useRef(new Animated.Value(0)).current;

  // ⚠ 해·달 위치(`sunPos`·`moonPos`)와 하루 경로(`sunPath`·`moonPath`)는 여기서 세지 않습니다. 하늘 화면이 필요한 값을
  //   스스로 세고, 이 훅의 반환값을 받는 App 은 쓰지 않았습니다 — 그런데 시간 슬라이더를 움직일 때마다(루트라서 앱
  //   전체가 다시 그려지며) 해 경로 49점 + 달 경로 25점을 매번 다시 세고 있었습니다.
  const lat0 = location?.coords.latitude || defaultCoords.latitude;
  const lon0 = location?.coords.longitude || defaultCoords.longitude;

  useEffect(() => {
    // 낮↔밤 배경색 — 색이라 동작 줄이기에서도 남깁니다.
    timeTo(themeAnim, isDay ? 0 : 1, 'slow', 'standard', { useNativeDriver: false, keepWhenReduced: true }).start();
  }, [isDay]);

  // 현지 타임존 기준의 당일 정오(12:00) 시스템 시각 계산
  const targetSystemNoon = useMemo(() => {
    const localTime = getLocalTimeAtLocation(currentTime, timezoneOffsetHours);
    const localNoon = new Date(Date.UTC(
      localTime.getUTCFullYear(),
      localTime.getUTCMonth(),
      localTime.getUTCDate(),
      12, 0, 0, 0
    ));
    return getSystemTimeFromLocationTime(localNoon, timezoneOffsetHours);
  }, [currentTime, timezoneOffsetHours]);

  // 일출·일몰·월출·월몰은 **하루 단위**입니다 — 시각이 아니라 그 지역 날짜가 바뀔 때만 다시 셉니다.
  // (예전에는 렌더마다 셌고, 월출·월몰(`moonRiseSet`)이 위치 계산을 수십 번 부르는 가장 무거운 호출입니다.)
  const eventsDayKey = localDayKey(currentTime.getTime(), timezoneOffsetHours);
  const events = useMemo(
    () => getCelestialEvents(targetSystemNoon, lat0, lon0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [eventsDayKey, lat0, lon0],
  );

  // 골든타임 활성 여부 (일출/일몰 전후 2.5시간) - 시간 흐름 및 타임머신 조작에 연동
  // 카메라(SunCamera)만 씁니다 — 열려 있을 때만 셉니다(슬라이더를 움직일 때마다 사흘치 일출·일몰을 세지 않게).
  const minuteKey = Math.floor(currentTime.getTime() / 60000);
  const goldenTimeInfo = useMemo(() => {
    if (!isSunCameraVisible) return null;
    return getGoldenTimeInfo(currentTime, lat0, lon0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSunCameraVisible, lat0, lon0, minuteKey]);

  // 탭 전환 시 시각 처리 (탭이 실제로 바뀔 때만 — 이전 탭을 기억합니다)
  //
  // ⚠ 하늘 탭에 들어올 때 그날 일출·일몰로 옮기던 것(예전 sim 탭의 동작)은 뺐습니다. 하늘 탭은 이제 기본
  //   탭이라 지도·기록에 다녀오면 메인 화면이 노을 시각으로 바뀌었고, 그 시각이 머문 것도 1분 타이머가
  //   하늘 탭에서 꺼져 있었기 때문입니다. 타이머가 돌면 1분 안에 튕겨 돌아가고, 붙들면 다녀올 때마다 메인
  //   화면이 멈춥니다(utils/liveClock.ts). 그날 일출·일몰은 하늘 시트의 이벤트 칩이 한 번에 옮깁니다.
  useEffect(() => {
    if (prevTabRef.current !== activeTab) {
      prevTabRef.current = activeTab;
    }
  }, [activeTab]);

  // AppState 리스너: 포그라운드 복귀 시 권한 실시간 동기화
  usePermissionSync(checkPermissions);

  const isAndroid = Platform.OS === 'android';

  // ⚠ 테마는 `src/theme/tokens.ts` 에서 옵니다(2026-09-29 디자인 정리). 예전에는 강조색이 낮엔 주황,
  //   밤엔 하늘색으로 바뀌어 "누를 수 있는 것" 의 색이 시간대마다 달랐습니다. 이제 조작은 늘 하늘색이고,
  //   주황·호박은 해·노을 **데이터**의 색입니다. 낮/밤에는 바닥 밝기만 아주 조금 달라집니다.
  // 패널·창·헤더가 쓰는 테마 — 화면 모드(어둡게 · 밝게 · 시스템)를 따릅니다. 하늘·지도 위의 떠 있는 것은
  // 이 `theme` 이 아니라 `OVERLAY_THEME`(늘 어두움, theme/useTheme.ts)을 씁니다(docs/DESIGN_SYSTEM.md §4.1).
  const C = useThemeColors();
  const scheme = useScheme();
  const baseBg = scheme === 'light' ? C.bg : '#0A0E18';
  const dynamicTheme = {
    bg: themeAnim.interpolate({ inputRange: [0, 1], outputRange: [baseBg, C.bg] }),
    card: C.panel,
    glass: C.panel,
    text: C.text,
    subText: C.textDim,
    border: C.border,
    accent: C.accent,
  };

  const theme = {
    bg: isDay ? baseBg : C.bg,
    card: C.panel,
    glass: C.panel,
    text: C.text,
    subText: C.textDim,
    mute: C.textMute,
    border: C.border,
    accent: C.accent,
    overlay: C.overlay,
    scheme,
  };

  // Compass Sync Logic with OS-Compensated Heading

  useCompassHeading(isGyroEnabled, setUserRotation);

  const contentTranslateX = useRef(new Animated.Value(-Dimensions.get('window').width)).current;
  // 스와이프·애니메이션 순서는 헤더의 탭 순서(TAB_ORDER) 하나에서 나옵니다.
  // 예전에는 여기와 TabNavigator가 각자 배열을 들고 있어 서로 어긋났습니다.
  const tabOrder = TAB_ORDER;

  const animateContent = (toTab?: AppTab) => {
    const screenWidth = Dimensions.get('window').width;
    if (!toTab) return;
    const toIdx = tabOrder.indexOf(toTab as any);
    const targetX = -(toIdx >= 0 ? toIdx : 0) * screenWidth;

    springTo(contentTranslateX, targetX, 'page').start();
  };

  // "지금" 되돌림(애니메이션 + 850ms 뒤 시계 잡기)을 끊을 수 있게 — 애니메이션 차례 번호와 그 타이머.
  const animTokenRef = useRef(0);
  const nowReturnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const animateTimeTo = (targetDate: Date, duration: number = 600) => {
    const token = ++animTokenRef.current;
    setAnimating(true);
    const startTime = Date.now();
    const startVal = currentTime.getTime();
    const endVal = targetDate.getTime();

    const step = () => {
      if (token !== animTokenRef.current) return; // 끊겼습니다 — 사용자가 시각을 골랐거나 새 애니메이션
      const now = Date.now();
      const progress = Math.min(1, (now - startTime) / duration);
      const ease = 1 - Math.pow(1 - progress, 3);
      const currentVal = startVal + (endVal - startVal) * ease;
      setCurrentTime(new Date(currentVal));
      if (progress < 1) {
        requestAnimationFrame(step);
      } else {
        setAnimating(false);
      }
    };
    requestAnimationFrame(step);
  };

  const handleToggleTimeMachine = (enabled: boolean) => {
    if (!enabled) {
      animateTimeTo(new Date(), 800);
      if (nowReturnTimerRef.current) clearTimeout(nowReturnTimerRef.current);
      nowReturnTimerRef.current = setTimeout(() => {
        nowReturnTimerRef.current = null;
        setTimeMachineEnabled(false);
      }, 850);
    } else {
      setTimeMachineEnabled(true);
    }
  };

  /**
   * 사용자가 직접 고른 시각 — 붙들어서 시계가 덮지 않게 합니다(utils/liveClock.ts).
   * ⚠ "지금" 되돌림이 아직 진행 중이면 끊습니다. 안 끊으면 "지금" 을 누르고 1초 안에 고른 시각을 애니메이션이
   *   프레임마다 덮고, 850ms 타이머가 다시 지금으로 돌려놓습니다.
   */
  const pickTime = (time: Date) => {
    animTokenRef.current++;
    if (nowReturnTimerRef.current) {
      clearTimeout(nowReturnTimerRef.current);
      nowReturnTimerRef.current = null;
    }
    if (animatingRef.current) setAnimating(false);
    pinTime(time);
  };

  // 슬라이더·이벤트 칩(SkyScreen) — 예전에는 시각만 바꿔, 칩으로 옮긴 시각은 LIVE 로 남았습니다.
  const handleTimeChange = (newTime: Date) => {
    perfBeginLoad('시각');
    pickTime(newTime);
  };

  /**
   * 달력에서 고른 날 — `picked` 는 **기기 지역 기준** 년·월·일이 고른 날입니다(`datePickerValue` 가 지역 날짜를 그렇게 실어
   * 보냅니다). 시각은 지금 보던 **관측지 시각**을 그대로 두고 날짜만 바꿉니다.
   * ⚠ 예전에는 `setHours(currentTimeLocal.getHours())` 로 기기 지역 getter 에 관측지 시각을 섞어, 기기와 관측지 시간대가
   *   다르면 시각이 어긋났습니다.
   */
  const handleDateChange = (picked: Date) => {
    const l = getLocalTimeAtLocation(currentTime, timezoneOffsetHours);
    const ms = Date.UTC(picked.getFullYear(), picked.getMonth(), picked.getDate(), l.getUTCHours(), l.getUTCMinutes(), 0, 0)
      - timezoneOffsetHours * 3600000;
    perfBeginLoad('날짜');
    perfAction('기능:날짜 선택');
    animateContent();
    pickTime(new Date(clampMs(ms)));
  };
  /** 달력에 처음 보일 날 — 관측지 지역 날짜를 기기 지역 정오로 옮겨 실은 값. */
  const datePickerValue = (() => {
    const l = getLocalTimeAtLocation(currentTime, timezoneOffsetHours);
    return new Date(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate(), 12);
  })();

  const handleCameraPress = () => {
    if (isSimulationLoading) return;
    setSunCameraVisible(true);
  };

  const handleCameraLongPress = () => {
    if (isSimulationLoading) return;
    setSunCameraVisible(true);
  };

  const handleSaveLocation = () => saveCurrentLocation({ location, savedLocations, addSavedLocation });

  const handleSelectSavedLocation = (saved: any) => {
    perfBeginLoad('장소');
    perfAction('기능:저장 장소 선택');
    setLocation({
      coords: {
        latitude: saved.latitude,
        longitude: saved.longitude,
        altitude: 0,
        accuracy: 0,
        altitudeAccuracy: 0,
        heading: 0,
        speed: 0
      },
      timestamp: Date.now()
    });
    setSavedListVisible(false);
    animateContent();
  };

  // 위치 초기화는 preloadInitialData / requestLocationPermission 의 실제 GPS 결과를 유지합니다.
  // (예전 에뮬레이터용 서울 시청 좌표 덮어쓰기는 실기 GPS 위치를 덮어 재다운로드를 유발해 제거했습니다.)

  // 시계를 따라가는 중이면 1분마다, 그리고 앱이 다시 활성화될 때 지금으로 맞춥니다(utils/liveClock.ts).
  // ⚠ 탭을 묻지 않습니다 — 예전 `activeTab !== 'sky'` 조건 때문에 기본 탭에서 시계가 멈췄습니다.
  //   사용자가 고른 시각은 `isTimeMachineEnabled` 가 지킵니다.
  useClockSync(syncClock, isTimeMachineEnabled);

  // 오늘의 스마트 노을 및 내일의 일출 알림 스케줄링 (+ 동적 앱아이콘 업데이트 연동)
  useSkyNotifications({ isCacheHydrated, location, events, notifPrefs, language, timezoneOffsetHours });

  return {
    width,
    animating,
    setAnimating,
    showDatePicker,
    setShowDatePicker: tracedSetter(setShowDatePicker, '날짜 선택창'),
    isMapVisible,
    setMapVisible: tracedSetter(setMapVisible, '지도'),
    isSavedListVisible,
    setSavedListVisible,
    isSettingsVisible,
    setSettingsVisible: tracedSetter(setSettingsVisible, '설정'),
    activeTab,
    setActiveTab,
    isSunCameraVisible,
    setSunCameraVisible,
    contentOpacity,
    contentTranslateX,
    currentTime,
    currentTimeLocal,
    timezoneLabel,
    location,
    isTimeMachineEnabled,
    userRotation,
    isGyroEnabled,
    errorMsg,
    savedLocations,
    setCurrentTime,
    setLocation,
    setTimeMachineEnabled,
    setUserRotation,
    setGyroEnabled,
    resetRotation,
    setErrorMsg,
    updateTime,
    addSavedLocation,
    removeSavedLocation,
    myPhotos,
    addMyPhoto,
    removeMyPhoto,
    uploadAndPostPhoto,
    locationPermission,
    cameraPermission,
    isSimulationLoading,
    checkPermissions,
    requestLocationPermission,
    requestCameraPermission,
    
    isDay,
    themeAnim,
    events,
    goldenTimeInfo,
    isAndroid,
    dynamicTheme,
    theme,
    
    animateContent,
    animateTimeTo,
    handleToggleTimeMachine,
    handleTimeChange,
    handleDateChange,
    datePickerValue,
    handleCameraPress,
    handleCameraLongPress,
    handleSaveLocation,
    handleSelectSavedLocation,
    defaultCoords,
  };
}
