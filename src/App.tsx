import React, { useEffect } from 'react';
import { StyleSheet, View, Text, TouchableOpacity, SafeAreaView, StatusBar, Animated, Platform, Modal, ScrollView, Linking, AppState } from 'react-native';
import Constants from 'expo-constants';
import { MapPin, Star, Trash2, X } from './components/ui/icons';
import * as SplashScreen from 'expo-splash-screen';

import { useCelestialApp } from './hooks/useCelestialApp';
import { AppHeader, type AppTab } from './components/AppHeader';
import { TabNavigator } from './components/TabNavigator';
import { AdaptiveDatePicker } from './components/AdaptiveDatePicker/AdaptiveDatePicker';
import { MapPicker } from './components/MapPicker';
import { SunCamera, type CameraViewMode } from './components/AstroCamera/SunCamera';
import { SettingsModal as NativeSettingsModal } from './components/SettingsModal/SettingsModal'; import { WebSettingsModal } from './components/SettingsModal/WebSettingsModal';
import { Onboarding } from './components/Onboarding/Onboarding';
import { PermissionRequestView } from './components/PermissionRequestView';
import { useCelestialStore } from './store/useCelestialStore';
import { parseTeleportUrl } from './utils/navigation/teleport';
import { isSharedPlaceUrl, resolveSharedPlaceLocation } from './utils/navigation/sharedPlace';
import { t, L3 } from './utils/ui/i18n';
import { loadingStageLabel } from './utils/perf/loadingProgress';
import { useAfterFirstPaint } from './hooks/useAfterFirstPaint';
import { useAppLoadingProgress } from './hooks/useAppLoadingProgress';
import { PressScale } from './components/ui';
import { perfMark } from './utils/perf/appPerf';
import { captureException } from './utils/perf/crashReporting';
import { setStartupPrewarmBoost } from './utils/time/sliderSettle';
import { glCallMark } from './utils/perf/glCallStats';
import { startPerfWatch } from './utils/perf/perfWatch';
import { springTo, timeTo } from './theme/motion';
import { motion } from './theme/tokens';
import { StartupLastFrameOverlay, useStartupLastFrameUri } from './components/StartupLastFrameOverlay';
import { StartupLoadingOverlay, STARTUP_LOAD_IMAGES } from './components/StartupLoadingOverlay'; import { HeavyWorkOverlay } from './components/ui/HeavyWorkOverlay';
import { MobileWebGate, shouldShowMobileWebGate } from './components/MobileWebGate';
import { WebGLFallbackGate, isWebGLAvailable } from './components/WebGLFallbackGate';
import { makeStyles, useThemeColors, ForceScheme } from './theme/useTheme';
import { LAYER } from './theme/layers';

/** 가운데 창은 94% 에서 스프링으로 커지며 나타납니다(docs/DESIGN_SYSTEM.md §7). */
const POP_FROM = motion.popFrom;
/** 시작 로딩 상한(ms) — 날씨 수신 · GPU 가 막혀도 이 뒤에는 준비된 만큼만 보여 줍니다. */
const STARTUP_LOADING_CAP_MS = 25000;
/** 핵심 하늘 준비 뒤 셰이더 · 지형 · 건물 추가 대기 상한(ms) — 오프라인/느린 망에서도 무한 대기를 막습니다. */
const STARTUP_ASSETS_CAP_MS = 6000;

// 앱 초기 기동 시 Native Splash Screen을 유지하도록 고정합니다.
SplashScreen.preventAutoHideAsync().catch(() => {});

const AnimatedSafeAreaView = Animated.createAnimatedComponent(SafeAreaView);


function AppContent() {
  const color = useThemeColors(); const styles = useStyles();
  const language = useCelestialStore(s => s.language);
  const preloadInitialData = useCelestialStore(s => s.preloadInitialData);
  const setTeleportTarget = useCelestialStore(s => s.setTeleportTarget);
  const statusBarIcon = useCelestialStore(s => s.statusBarIcon);
  const {
    showDatePicker,
    setShowDatePicker,
    isMapVisible,
    setMapVisible,
    isSavedListVisible,
    setSavedListVisible,
    isSettingsVisible,
    setSettingsVisible,
    activeTab,
    setActiveTab,
    isSunCameraVisible,
    setSunCameraVisible,
    contentOpacity,
    contentTranslateX,
    currentTime,
    location,
    locationPermission,
    isTimeMachineEnabled,
    savedLocations,
    setLocation,
    removeSavedLocation,
    addSavedLocation,
    myPhotos,
    
    isDay,
    events,
    dynamicTheme,
    theme,
    goldenTimeInfo,
    
    handleToggleTimeMachine,
    handleTimeChange,
    handleDateChange,
    datePickerValue,
    handleSelectSavedLocation,
    defaultCoords,
  } = useCelestialApp();

  // 앱 마운트 시 백그라운드 데이터(날씨, 지형 캐시 등) 프리로드 실행
  React.useEffect(() => {
    if (__DEV__) startPerfWatch();
    perfMark('앱:첫 마운트(AppContent)');
    preloadInitialData();
  }, [preloadInitialData]);
  const startupLocationSettled = useCelestialStore(s => s.startupLocationSettled);

  // 앱 마운트 시 즉시 네이티브 스플래시 화면을 숨기고 하이브리드 로딩 화면을 노출합니다.
  React.useEffect(() => {
    SplashScreen.hideAsync().catch(() => {});
    perfMark('앱:네이티브 스플래시 닫음');
  }, []);

  // 다른 앱으로 전환하거나 홈 화면으로 내려갔을 때 3D 렌더링·백그라운드 프리워밍을 즉시 멈춥니다.
  const [isAppActive, setIsAppActive] = React.useState(
    () => AppState.currentState !== 'background' && AppState.currentState !== 'inactive',
  );
  // 백그라운드에서 돌아올 때마다 올라가는 번호 — 상단 HUD(위치·설정 버튼)를 새로 붙입니다. 복귀 뒤 헤더가 사라지는 증상 대비.
  const [resumeKey, setResumeKey] = React.useState(0);
  React.useEffect(() => {
    let wasBackground = false;
    const sub = AppState.addEventListener('change', (nextState) => {
      const bg = nextState === 'background' || nextState === 'inactive';
      setIsAppActive(!bg);
      if (bg) wasBackground = true;
      else if (wasBackground) { wasBackground = false; setResumeKey(k => k + 1); }
    });
    return () => sub.remove();
  }, []);

  const bodyReady = useAfterFirstPaint();
  const progressVal = React.useRef(new Animated.Value(0.05)).current;
  const contentFade = React.useRef(new Animated.Value(0)).current;

  const [isSplashDismissed, setIsSplashDismissed] = React.useState(false);
  const lastFrameUri = useStartupLastFrameUri(), isAppReady = useCelestialStore(s => s.isAppReady);
  const loading = useAppLoadingProgress(false, !isSplashDismissed);
  const [splashTimedOut, setSplashTimedOut] = React.useState(false);
  const [assetsTimedOut, setAssetsTimedOut] = React.useState(false);
  const coreSceneReady = loading.coreReady || (Boolean(lastFrameUri) && isAppReady && loading.vol.summary != null && !loading.vol.buildingScene);
  React.useEffect(() => { if (loading.startupDone) return; const id = setTimeout(() => setSplashTimedOut(true), STARTUP_LOADING_CAP_MS); return () => clearTimeout(id); }, [loading.startupDone]);
  React.useEffect(() => { if (!coreSceneReady || loading.assetsReady || isSplashDismissed) return; const id = setTimeout(() => setAssetsTimedOut(true), STARTUP_ASSETS_CAP_MS); return () => clearTimeout(id); }, [coreSceneReady, loading.assetsReady, isSplashDismissed]);
  const splashReady = Platform.OS === 'web'
    // 웹: 위치 프리로드(수 초~십수 초)를 기다리지 않고 3D 첫 프레임 + 지형·건물 요청 완료 시점에 로딩창을 걷습니다.
    ? (isAppReady && loading.assetsReady) || splashTimedOut
    : loading.startupDone || splashTimedOut || (coreSceneReady && (loading.assetsReady || assetsTimedOut));
  React.useEffect(() => { if (loading.startupDone) perfMark('앱:시작 로딩 완료(startupDone)', { stage: loading.stage }); }, [loading.startupDone]);
  React.useEffect(() => {
    if (splashTimedOut && !loading.startupDone) {
      perfMark('앱:시작 로딩 상한 초과', { stage: loading.stage });
    }
  }, [splashTimedOut, loading.startupDone]);

  const splashFadeAnim = React.useRef(new Animated.Value(1)).current;
  React.useEffect(() => {
    if (Platform.OS === 'web') setStartupPrewarmBoost(false);
  }, []);

  // 처음 실행 안내(목업 8번): 처음 한 번은 앱이 준비되는 대로, 이후에는 설정의 "안내 다시 보기"로. 마치거나 건너뛰면 다시 안 뜹니다.
  const onboardingSeen = useCelestialStore((s) => s.onboardingSeen);
  const setOnboardingSeen = useCelestialStore((s) => s.setOnboardingSeen);
  const goodOnly = useCelestialStore((s) => !!s.notifPrefs?.goodOnly);
  const setNotifPref = useCelestialStore((s) => s.setNotifPref);
  const [guideReopened, setGuideReopened] = React.useState(false);
  // 저장된 값이 올라오기 전의 기본값(false)으로 이미 본 사람에게 안내가 번쩍 뜨지 않게, 저장소가 올라온 뒤에만 처음 실행 여부를 봅니다.
  const [storeHydrated, setStoreHydrated] = React.useState(() => useCelestialStore.persist?.hasHydrated?.() ?? true);
  React.useEffect(() => {
    const persistApi = useCelestialStore.persist;
    if (!persistApi?.onFinishHydration) return;
    if (persistApi.hasHydrated()) setStoreHydrated(true);
    return persistApi.onFinishHydration(() => setStoreHydrated(true));
  }, []);
  const showGuide = Platform.OS !== 'web' && ((isSplashDismissed && storeHydrated && !onboardingSeen) || guideReopened);

  React.useEffect(() => {
    if (isSplashDismissed) return;
    if (splashReady) {
      timeTo(splashFadeAnim, 0, 'fast', 'exit', { keepWhenReduced: true }).start(() => { setIsSplashDismissed(true); setStartupPrewarmBoost(false); perfMark('앱:스플래시 페이드 끝(첫 화면 노출)'); glCallMark('스플래시 끝'); });
    }
  }, [splashReady, isSplashDismissed]);

  React.useEffect(() => {
    if (!splashReady) {
      timeTo(contentFade, 1, 'slow', 'enter', { keepWhenReduced: true }).start();
    }
  }, [splashReady]);

  // 날씨·대기·구름·주변 시간 프리워밍이 하나의 바로 이어지도록 통합 진행률을 그대로 따라갑니다(뒤로 줄지 않음).
  React.useEffect(() => {
    if (isSplashDismissed) return;
    const target = Math.max(0.03, loading.pct);
    Animated.timing(progressVal, {
      toValue: target,
      duration: 60,
      useNativeDriver: false,
    }).start();
  }, [isSplashDismissed, loading.pct, progressVal]);

  // 커스텀 고급 팝업 애니메이션 효과용 상태
  const savedListScale = React.useRef(new Animated.Value(POP_FROM)).current;
  const savedListOpacity = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    if (isSavedListVisible) {
      savedListScale.setValue(POP_FROM);
      savedListOpacity.setValue(0);
      Animated.parallel([
        springTo(savedListScale, 1, 'sheet'),
        timeTo(savedListOpacity, 1, 'fast', 'enter', { keepWhenReduced: true }),
      ]).start();
    }
  }, [isSavedListVisible]);

  // 앱 숏컷 및 외부 딥링크 처리 (beforeglow://camera, beforeglow://teleport 등)
  //
  // ⚠ 현재 시각은 ref 로 읽습니다. 예전에는 effect 의존성에 currentTime 이 있어, 텔레포트가 시각을 바꾸면
  //   effect 가 다시 돌고 → getInitialURL 이 **같은 주소**를 또 돌려주고 → 다시 시각을 바꾸는 고리가 돌아
  //   "Maximum update depth exceeded" 로 멈췄습니다(웹에서 ?teleport 주소로 열 때). 처음 주소는 한 번만 처리합니다.
  // ⚠ 처음 주소는 **프리로드가 시작 위치를 정한 뒤에**(startupLocationSettled) 처리합니다. 시작할 때 위치를
  //   정하는 길(프리로드의 GPS, 권한이 생기면 넣는 기본 위치)이 텔레포트보다 늦게 끝나 텔레포트 위치를
  //   덮어썼습니다 — 위의 고리가 그걸 계속 다시 덮어써서 가려져 있었습니다. isAppReady 로는 모자랍니다:
  //   3D 가 첫 장을 그리면 켜져서, 웹에서 재 보니 준비 3.5초 · 프리로드의 GPS 6.6초였습니다. 프리로드가 다
  //   끝나기까지(날씨·지형, 웹 13초) 기다릴 까닭은 없습니다.
  const currentTimeRef = React.useRef(currentTime);
  currentTimeRef.current = currentTime;
  const initialUrlHandledRef = React.useRef(false);
  const handleUrlRef = React.useRef<((event: { url: string }) => void) | null>(null);
  React.useEffect(() => {
    const handleUrl = (event: { url: string }) => {
      const url = event.url;
      if (!url) return;

      if (url.toLowerCase().includes('beforeglow://camera')) {
        if (Platform.OS !== 'web') setSunCameraVisible(true);
        return;
      }

      const closeAllToSky = () => {
        setMapVisible(false); setSavedListVisible(false); setShowDatePicker(false); setSettingsVisible(false); setSunCameraVisible(false); setActiveTab('sky');
      };

      const teleportData = parseTeleportUrl(url, currentTimeRef.current);
      if (teleportData) {
        closeAllToSky();
        if (teleportData.location) setLocation(teleportData.location);
        if (teleportData.time) handleTimeChange(teleportData.time);
        if (teleportData.camera) setTeleportTarget(teleportData.camera);
        return;
      }

      if (isSharedPlaceUrl(url)) {
        resolveSharedPlaceLocation(url).then((resolved) => {
          if (!resolved) return;
          closeAllToSky();
          setLocation(resolved.location);
        }).catch(() => {});
      }
    };

    const subscription = Linking.addEventListener('url', handleUrl);
    handleUrlRef.current = handleUrl;

    return () => {
      subscription.remove();
    };
  }, [setLocation, handleTimeChange, setTeleportTarget, setActiveTab, setSunCameraVisible, setMapVisible, setSavedListVisible, setShowDatePicker, setSettingsVisible]);

  React.useEffect(() => {
    if (!startupLocationSettled || initialUrlHandledRef.current) return;
    initialUrlHandledRef.current = true;
    Linking.getInitialURL().then((url) => {
      if (url) {
        handleUrlRef.current?.({ url });
      }
    });
  }, [startupLocationSettled]);

  // 앱 세션별 랜덤 로딩 이미지 지정
  const randomImageRef = React.useRef(STARTUP_LOAD_IMAGES[Math.floor(Math.random() * STARTUP_LOAD_IMAGES.length)]);
  const [cameraViewMode, setCameraViewMode] = React.useState<CameraViewMode>('camera');

  useEffect(() => {
    if (!isSunCameraVisible) {
      setCameraViewMode('camera');
    }
  }, [isSunCameraVisible]);

  const [manualWithoutGps, setManualWithoutGps] = React.useState(false);
  const handleContinueWithoutGps = React.useCallback(() => {
    if (!location) {
      const fb = language === 'ja'
        ? { latitude: 35.6762, longitude: 139.6503 }
        : language === 'en'
          ? { latitude: 40.7128, longitude: -74.006 }
          : defaultCoords;
      setLocation({
        coords: { latitude: fb.latitude, longitude: fb.longitude, altitude: 0, accuracy: 100, altitudeAccuracy: null, heading: null, speed: null },
        timestamp: Date.now(),
      });
    }
    useCelestialStore.setState({ isAppReady: true, startupLocationSettled: true, isCacheHydrated: true, preloadStatus: 'simulationReady' });
    setManualWithoutGps(true);
    setMapVisible(true);
  }, [location, language, defaultCoords, setLocation, setMapVisible]);

  // 권한 체크 후 권한 거부 시 권한 요청 화면 렌더링 (직접 위치 선택 시 GPS 없이 진입 허용)
  if (locationPermission !== 'granted' && locationPermission !== null && !manualWithoutGps) {
    return <PermissionRequestView onContinueWithoutGps={handleContinueWithoutGps} />;
  }

  // 프리로더 완료 전 임시 대비책
  if (!location) {
    return null;
  }


  return (
    <Animated.View style={{ flex: 1, backgroundColor: '#000000' }}>
      <AnimatedSafeAreaView style={[styles.container, { backgroundColor: '#000000' }]}>
        <StatusBar
          barStyle={statusBarIcon === 'dark' ? 'dark-content' : 'light-content'}
          translucent
          backgroundColor="#000000"
        />
        
        <Animated.View style={[styles.mainContent, { backgroundColor: '#000000' }]}>
        {bodyReady && <TabNavigator
          activeTab={activeTab as AppTab}
          setActiveTab={setActiveTab}
          contentOpacity={contentOpacity}
          contentTranslateX={contentTranslateX}
          events={events}
          theme={theme}
          dynamicTheme={dynamicTheme}
          currentTime={currentTime}
          setCurrentTime={handleTimeChange}
          isTimeMachineEnabled={isTimeMachineEnabled}
          setTimeMachineEnabled={handleToggleTimeMachine}
          myPhotos={myPhotos}
          setMapVisible={setMapVisible}
          onCameraPress={Platform.OS === 'web' ? undefined : () => {
            setActiveTab('sky');
            setSunCameraVisible(true);
          }}
          onOpenDatePicker={() => setShowDatePicker(true)}
          isCameraOverlayActive={isSunCameraVisible}
          isSuspended={!isAppActive || (isSunCameraVisible && cameraViewMode === 'camera') || isMapVisible || isSettingsVisible || isSavedListVisible || showGuide}
        />}
        </Animated.View>

      {showDatePicker && (
        <AdaptiveDatePicker
          value={datePickerValue}
          onChange={handleDateChange}
          onClose={() => setShowDatePicker(false)}
        />
      )}

      <MapPicker
        visible={isMapVisible}
        onClose={() => setMapVisible(false)}
        onSelect={(loc: any) => setLocation(loc)}
        theme={theme}
        location={location}
        currentTime={currentTime}
        isDay={isDay}
        savedLocations={savedLocations}
        addSavedLocation={addSavedLocation}
        removeSavedLocation={removeSavedLocation}
      />

      <Modal
        visible={isSavedListVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setSavedListVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <Animated.View style={[
            styles.savedModal, 
            { 
              backgroundColor: theme.bg, 
              borderColor: theme.border,
              opacity: savedListOpacity,
              transform: [{ scale: savedListScale }]
            }
          ]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: theme.text }]}>{t('savedPlaces', language)}</Text>
              <PressScale onPress={() => setSavedListVisible(false)} style={styles.closeBtn}>
                <X size={20} color={theme.subText} />
              </PressScale>
            </View>
            
            <ScrollView style={styles.savedScroll}>
              {savedLocations.length === 0 ? (
                <View style={styles.emptySaved}>
                  <Star size={40} color={theme.border} style={{ marginBottom: 10 }} />
                  <Text style={{ color: theme.subText }}>{t('noSavedPlaces', language)}</Text>
                </View>
              ) : (
                savedLocations.map((loc) => (
                  <View key={loc.id} style={[styles.savedItem, { borderBottomColor: theme.border }]}>
                    <PressScale 
                      style={styles.savedItemLeft} 
                      onPress={() => handleSelectSavedLocation(loc)}
                    >
                      <MapPin size={16} color={theme.accent} />
                      <View style={{ marginLeft: 12 }}>
                        <Text style={[styles.savedName, { color: theme.text }]}>{loc.name}</Text>
                        <Text style={[styles.savedCoords, { color: theme.subText }]}>
                          {loc.latitude.toFixed(4)}, {loc.longitude.toFixed(4)}
                        </Text>
                      </View>
                    </PressScale>
                    <PressScale 
                      onPress={() => removeSavedLocation(loc.id)}
                      style={styles.deleteBtn}
                    >
                      <Trash2 size={16} color={color.danger} />
                    </PressScale>
                  </View>
                ))
              )}
            </ScrollView>
          </Animated.View>
        </View>
      </Modal>

      </AnimatedSafeAreaView>

      {/* AR 노을·천체 촬영 카메라 (단일 스테이지 오버레이 — 3D 씬을 공유하여 끊김 없이 전환) */}
      {Platform.OS !== 'web' && isSunCameraVisible && (
        <ForceScheme scheme="dark"><SunCamera
          visible={isSunCameraVisible}
          onClose={() => setSunCameraVisible(false)}
          latitude={location?.coords.latitude || defaultCoords.latitude}
          longitude={location?.coords.longitude || defaultCoords.longitude}
          currentTime={currentTime}
          onTimeChange={handleTimeChange}
          isTimeMachineEnabled={isTimeMachineEnabled}
          onResetTime={() => handleToggleTimeMachine(false)}
          goldenTimeInfo={goldenTimeInfo!}
          onViewModeChange={setCameraViewMode}
          onOpenData={() => { setActiveTab('learn'); setSunCameraVisible(false); }}
        /></ForceScheme>
      )}

      {/* 앱 전체 단일 상단 HUD 인스턴스 (데이터 · 시뮬레이션 · 샌드박스 · 카메라 통합) */}
      <SafeAreaView key={`hud-${resumeKey}`} style={styles.hudLayer} pointerEvents="box-none">
        <View style={styles.mainContent} pointerEvents="box-none">
          <AppHeader
            activeTab={activeTab as AppTab}
            setActiveTab={setActiveTab}
            setSettingsVisible={setSettingsVisible}
            setMapVisible={setMapVisible}
            isCameraActive={isSunCameraVisible}
          />
        </View>
      </SafeAreaView>

      {/* 설정 모달 (웹: 데스크탑 전용 라운드 다이얼로그, 모바일: 기존 하단 시트) */}
      {React.createElement(Platform.OS === 'web' ? WebSettingsModal : NativeSettingsModal, {
        visible: isSettingsVisible, onClose: () => setSettingsVisible(false), theme, dynamicTheme,
        ...(Platform.OS === 'web' ? {} : {
          onOpenGuide: () => {
            setSettingsVisible(false); useCelestialStore.getState().resetHints(); useCelestialStore.getState().restoreSampleScenes();
            setTimeout(() => setGuideReopened(true), 150);
          },
        }),
      })}
      {Platform.OS !== 'web' && (
        <Onboarding
          visible={showGuide} language={language} goodOnly={goodOnly}
          onToggleGoodOnly={(next) => { setNotifPref('goodOnly', next); if (next) { setNotifPref('sunsetForecast', true); setNotifPref('sunriseForecast', true); } }}
          onDone={() => { setOnboardingSeen(true); setGuideReopened(false); }}
        />
      )}

      <HeavyWorkOverlay active={Platform.OS !== 'web' && isSplashDismissed && !showGuide} language={language} />
      {!isSplashDismissed && lastFrameUri && <StartupLastFrameOverlay uri={lastFrameUri} opacity={splashFadeAnim} progressVal={progressVal} statusLabel={`${loadingStageLabel(loading.stage, language, loading.vol.prewarm, loading.vol)} (${Math.round(loading.pct * 100)}%)`} pointerEvents={splashReady ? 'none' : 'auto'} />}
      {!isSplashDismissed && !lastFrameUri && <StartupLoadingOverlay image={randomImageRef.current} opacity={splashFadeAnim} contentFade={contentFade} progressVal={progressVal} statusLabel={`${loadingStageLabel(loading.stage, language, loading.vol.prewarm, loading.vol)} (${Math.round(loading.pct * 100)}%)`} language={language} pointerEvents={splashReady ? 'none' : 'auto'} />}
    </Animated.View>
  );
}

interface RootErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/** 루트 렌더 예외로 앱 전체가 하얀 화면으로 죽지 않도록 복구 화면을 제공합니다. */
class RootErrorBoundary extends React.Component<{ children: React.ReactNode }, RootErrorBoundaryState> {
  state: RootErrorBoundaryState = { hasError: false, errorMessage: '' };

  static getDerivedStateFromError(error: unknown): RootErrorBoundaryState {
    const message = error instanceof Error ? error.message : String(error ?? 'Unknown error');
    return { hasError: true, errorMessage: message };
  }

  componentDidCatch(error: unknown) {
    console.error('[RootErrorBoundary]', error);
    captureException(error, { source: 'RootErrorBoundary' });
  }

  private handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (this.state.hasError) {
      const language = useCelestialStore.getState().language;
      return (
        <View style={{ flex: 1, backgroundColor: '#0A0E17', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <Text style={{ color: '#F8FAFC', fontSize: 18, fontWeight: '700', marginBottom: 8, textAlign: 'center' }}>
            {L3(
              language,
              '화면을 표시하는 중 문제가 생겼습니다',
              'Something went wrong while rendering the screen',
              '画面の表示中に問題が発生しました',
            )}
          </Text>
          <Text style={{ color: '#94A3B8', fontSize: 13, textAlign: 'center', marginBottom: 20 }} numberOfLines={3}>
            {this.state.errorMessage}
          </Text>
          <TouchableOpacity
            onPress={this.handleReset}
            activeOpacity={0.8}
            style={{ backgroundColor: '#2563EB', paddingHorizontal: 20, paddingVertical: 11, borderRadius: 0 }}
          >
            <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '600' }}>
              {L3(language, '다시 불러오기', 'Reload', '再読み込み')}
            </Text>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [mobileGate, setMobileGate] = React.useState(() => shouldShowMobileWebGate());
  const [webglOk] = React.useState(() => isWebGLAvailable());
  return (
    <RootErrorBoundary>
      {mobileGate ? <MobileWebGate onContinueWeb={() => setMobileGate(false)} /> : !webglOk ? <WebGLFallbackGate /> : <AppContent />}
    </RootErrorBoundary>
  );
}

const useStyles = makeStyles((color) => ({
  container: {
    flex: 1,
    paddingTop: Platform.OS === 'android' ? Constants.statusBarHeight : 0,
  },
  mainContent: {
    flex: 1,
  },
  hudLayer: {
    ...StyleSheet.absoluteFillObject,
    zIndex: LAYER.header,
    // Android 는 elevation 이 zIndex 보다 먼저 겹침 순서를 정합니다 — 높이가 있는 다른 뷰가 헤더를 덮지 못하게.
    elevation: Platform.OS === 'android' ? 100 : 0,
    paddingTop: Platform.OS === 'android' ? Constants.statusBarHeight : 0,
  },
  centered: {
    flex: 1,
    backgroundColor: '#000',
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    color: color.textDim,
    marginTop: 15,
    fontSize: 13,
  },
  errorText: {
    color: color.danger,
    textAlign: 'center',
    padding: 20,
    fontSize: 16,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: color.scrim,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  savedModal: {
    width: '100%',
    maxHeight: '75%',
    borderRadius: 0,
    borderWidth: 1,
    overflow: 'hidden',
    padding: 18,
    elevation: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: color.border,
    paddingBottom: 10,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  savedScroll: {
    flexGrow: 0,
  },
  savedItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
  },
  savedItemLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  savedName: {
    fontSize: 13,
    fontWeight: '800',
    marginBottom: 2,
  },
  savedCoords: {
    fontSize: 11,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  deleteBtn: {
    padding: 6,
  },
  emptySaved: {
    alignItems: 'center',
    paddingVertical: 32,
  },
  closeBtn: {
    padding: 4,
  },
}));
