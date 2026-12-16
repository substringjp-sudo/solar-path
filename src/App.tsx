import React, { useEffect } from 'react';
import { StyleSheet, View, Text, TouchableOpacity, SafeAreaView, StatusBar, Animated, Platform, Modal, ScrollView, Image, Dimensions, Linking, AppState } from 'react-native';
import Constants from 'expo-constants';
import { MapPin, Star, Trash2, X } from './components/ui/icons';
import * as SplashScreen from 'expo-splash-screen';

import { useCelestialApp } from './hooks/useCelestialApp';
import { AppHeader, type AppTab } from './components/AppHeader';
import { TabNavigator } from './components/TabNavigator';
import { AdaptiveDatePicker } from './components/AdaptiveDatePicker/AdaptiveDatePicker';
import { MapPicker } from './components/MapPicker';
import { SunCamera, type CameraViewMode } from './components/AstroCamera/SunCamera';
import { SettingsModal } from './components/SettingsModal/SettingsModal';
import { Onboarding } from './components/Onboarding/Onboarding';
import { PermissionRequestView } from './components/PermissionRequestView';
import { useCelestialStore } from './store/useCelestialStore';
import { parseTeleportUrl } from './utils/navigation/teleport';
import { isSharedPlaceUrl, resolveSharedPlaceLocation } from './utils/navigation/sharedPlace';
import { t, L3 } from './utils/ui/i18n';
import { loadingStageLabel } from './utils/perf/loadingProgress';
import { useAppLoadingProgress } from './hooks/useAppLoadingProgress';
import { PressScale } from './components/ui';
import { perfMark } from './utils/perf/appPerf';
import { setStartupPrewarmBoost } from './utils/time/sliderSettle';
import { glCallMark } from './utils/perf/glCallStats';
import { startPerfWatch } from './utils/perf/perfWatch';
import { springTo, timeTo } from './theme/motion';
import { motion } from './theme/tokens';
import { StartupLastFrameOverlay, useStartupLastFrameUri } from './components/StartupLastFrameOverlay';
import { makeStyles, useThemeColors, ForceScheme } from './theme/useTheme';
import { LAYER } from './theme/layers';

/** 가운데 창은 94% 에서 스프링으로 커지며 나타납니다(docs/DESIGN_SYSTEM.md §7). */
const POP_FROM = motion.popFrom;
/** 시작 로딩 상한(ms) — 날씨 수신 · GPU 가 막혀도 이 뒤에는 준비된 만큼만 보여 줍니다. */
const STARTUP_LOADING_CAP_MS = 25000;

// 앱 초기 기동 시 Native Splash Screen을 유지하도록 고정합니다.
SplashScreen.preventAutoHideAsync().catch(() => {});

const AnimatedSafeAreaView = Animated.createAnimatedComponent(SafeAreaView);

// 로딩 화면 순회용 대표 노을 사진 목록 (EXIF 제거본)
const LOAD_IMAGES = [
  {
    source: require('../assets/photos_clean/20251019_174521.jpg'),
    location: {
      ko: '서울특별시, 대한민국',
      en: 'Seoul, South Korea'
    },
    sunX: 0.5
  },
  {
    source: require('../assets/photos_clean/20220130_174222.jpg'),
    location: {
      ko: '홍성군, 대한민국',
      en: 'Hongseong, South Korea'
    },
    sunX: 0.5
  },
  {
    source: require('../assets/photos_clean/20221014_174506.jpg'),
    location: {
      ko: '평창군 미탄면, 대한민국',
      en: 'Mitan, South Korea'
    },
    sunX: 0.5
  },
  {
    source: require('../assets/photos_clean/20240516_192636.jpg'),
    location: {
      ko: '수사미초, 일본',
      en: 'Susami, Japan'
    },
    sunX: 0.5
  },
  {
    source: require('../assets/photos_clean/20191209_065429.jpg'),
    location: {
      ko: '방콕, 태국',
      en: 'Bangkok, Thailand'
    },
    sunX: 0.5
  }
];

function AppContent() {
  const color = useThemeColors(); const styles = useStyles();
  const { width: screenWidth, height: screenHeight } = Dimensions.get('window');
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

  const progressVal = React.useRef(new Animated.Value(0.05)).current;
  const contentFade = React.useRef(new Animated.Value(0)).current;

  const [isSplashDismissed, setIsSplashDismissed] = React.useState(false);
  const lastFrameUri = useStartupLastFrameUri(), isAppReady = useCelestialStore(s => s.isAppReady);
  const loading = useAppLoadingProgress(false, !isSplashDismissed);
  const [splashTimedOut, setSplashTimedOut] = React.useState(false);
  React.useEffect(() => { if (loading.startupDone) return; const id = setTimeout(() => setSplashTimedOut(true), STARTUP_LOADING_CAP_MS); return () => clearTimeout(id); }, [loading.startupDone]);
  const splashReady = loading.startupDone || splashTimedOut || (Boolean(lastFrameUri) && isAppReady && loading.vol.summary != null && !loading.vol.buildingScene);
  React.useEffect(() => { if (loading.startupDone) perfMark('앱:시작 로딩 완료(startupDone)', { stage: loading.stage }); }, [loading.startupDone]);
  React.useEffect(() => {
    if (splashTimedOut && !loading.startupDone) {
      perfMark('앱:시작 로딩 상한 초과', { stage: loading.stage });
    }
  }, [splashTimedOut, loading.startupDone]);

  const splashFadeAnim = React.useRef(new Animated.Value(1)).current;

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
  const showGuide = (isSplashDismissed && storeHydrated && !onboardingSeen) || guideReopened;

  React.useEffect(() => {
    if (splashReady) {
      timeTo(splashFadeAnim, 0, 'fast', 'exit', { keepWhenReduced: true }).start(() => { setIsSplashDismissed(true); setStartupPrewarmBoost(false); perfMark('앱:스플래시 페이드 끝(첫 화면 노출)'); glCallMark('스플래시 끝'); });
    }
  }, [splashReady]);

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
        setSunCameraVisible(true);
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
  const randomImageRef = React.useRef(LOAD_IMAGES[Math.floor(Math.random() * LOAD_IMAGES.length)]);
  const [cameraViewMode, setCameraViewMode] = React.useState<CameraViewMode>('camera');

  useEffect(() => {
    if (!isSunCameraVisible) {
      setCameraViewMode('camera');
    }
  }, [isSunCameraVisible]);

  // 권한 체크 후 권한 거부 시 권한 요청 화면 렌더링
  if (locationPermission !== 'granted' && locationPermission !== null) {
    return <PermissionRequestView />;
  }

  // 프리로더 완료 전 임시 대비책
  if (!location) {
    return null;
  }

  const imageAspect = 4 / 3;
  const scaledWidth = screenHeight * imageAspect;
  const sunX = randomImageRef.current.sunX ?? 0.5;
  const sunPositionInImage = scaledWidth * sunX;
  let leftOffset = (screenWidth / 2) - sunPositionInImage;
  leftOffset = Math.max(screenWidth - scaledWidth, Math.min(0, leftOffset));

  return (
    <Animated.View style={{ flex: 1, backgroundColor: '#000000' }}>
      <AnimatedSafeAreaView style={[styles.container, { backgroundColor: '#000000' }]}>
        <StatusBar
          barStyle={statusBarIcon === 'dark' ? 'dark-content' : 'light-content'}
          translucent
          backgroundColor="#000000"
        />
        
        <Animated.View style={[styles.mainContent, { backgroundColor: '#000000' }]}>
        <TabNavigator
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
          onCameraPress={() => {
            setActiveTab('sky');
            setSunCameraVisible(true);
          }}
          onOpenDatePicker={() => setShowDatePicker(true)}
          isCameraOverlayActive={isSunCameraVisible}
          isSuspended={!isAppActive || (isSunCameraVisible && cameraViewMode === 'camera') || isMapVisible || isSettingsVisible || isSavedListVisible || showGuide}
        />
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
      {isSunCameraVisible && (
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

      {/* 설정 모달 */}
      <SettingsModal
        visible={isSettingsVisible}
        onClose={() => setSettingsVisible(false)}
        theme={theme}
        dynamicTheme={dynamicTheme}
        onOpenGuide={() => {
          setSettingsVisible(false);
          useCelestialStore.getState().resetHints();
          useCelestialStore.getState().restoreSampleScenes();
          setGuideReopened(true);
        }}
      />

      {/* 처음 실행 안내 (3장) */}
      <Onboarding
        visible={showGuide}
        language={language}
        goodOnly={goodOnly}
        onToggleGoodOnly={(next) => {
          setNotifPref('goodOnly', next);
          // 켜면 노을 · 일출 예보도 켭니다 — 거를 알림이 있어야 합니다(하늘 화면의 같은 스위치와 같은 동작).
          if (next) { setNotifPref('sunsetForecast', true); setNotifPref('sunriseForecast', true); }
        }}
        onDone={() => { setOnboardingSeen(true); setGuideReopened(false); }}
      />

      {!isSplashDismissed && lastFrameUri && <StartupLastFrameOverlay uri={lastFrameUri} opacity={splashFadeAnim} progressVal={progressVal} statusLabel={`${loadingStageLabel(loading.stage, language, loading.vol.prewarm)} (${Math.round(loading.pct * 100)}%)`} pointerEvents={splashReady ? 'none' : 'auto'} />}
      {!isSplashDismissed && !lastFrameUri && (
        <Animated.View
          style={[
            styles.loadingContainer,
            {
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: LAYER.startup,
              opacity: splashFadeAnim,
            },
          ]}
          pointerEvents={splashReady ? 'none' : 'auto'}
        >
          <StatusBar translucent backgroundColor="transparent" barStyle="light-content" />
          <Image
            source={randomImageRef.current.source}
            style={{
              position: 'absolute',
              width: scaledWidth,
              height: screenHeight,
              left: leftOffset,
              top: 0,
            }}
            resizeMode="cover"
          />

          <View style={styles.paperOverlay} />

          <SafeAreaView style={styles.loadingOverlay}>
            <Animated.View style={[styles.loadingHeader, { opacity: contentFade }]}>
              <Text style={styles.appNameText}>ForeScape</Text>
              <Text style={styles.appSubtitleText}>The Solar & Sunset Tracker</Text>
            </Animated.View>

            <Animated.View style={[styles.loadingFooter, { opacity: contentFade }]}>
              <View style={styles.glassContainer}>
                <View style={styles.progressBarBg}>
                  <Animated.View
                    style={[
                      styles.progressBarFill,
                      {
                        width: progressVal.interpolate({
                          inputRange: [0, 1],
                          outputRange: ['0%', '100%'],
                        }),
                      },
                    ]}
                  />
                </View>
                <Text style={styles.preloadStatusText}>
                  {`${loadingStageLabel(loading.stage, language, loading.vol.prewarm)} (${Math.round(loading.pct * 100)}%)`}
                </Text>

                <Text style={styles.capturedText}>
                  {L3(language,
                    `${randomImageRef.current.location.ko}에서 촬영된 노을`,
                    `Sunset captured in ${randomImageRef.current.location.en}`,
                    `${randomImageRef.current.location.en}で撮影された夕焼け`)}
                </Text>
              </View>
            </Animated.View>
          </SafeAreaView>
        </Animated.View>
      )}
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
  return (
    <RootErrorBoundary>
      <AppContent />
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
  loadingContainer: {
    flex: 1,
    backgroundColor: color.bg,
  },
  loadingOverlay: {
    flex: 1,
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 64,
  },
  loadingHeader: {
    alignItems: 'center',
    marginTop: 40,
  },
  appNameText: {
    color: color.text,
    fontSize: 32,
    fontWeight: '800',
    letterSpacing: 4,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    textShadowColor: color.accentLine,
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 12,
  },
  appSubtitleText: {
    color: color.accent,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 2.5,
    marginTop: 8,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    opacity: 0.9,
    textTransform: 'uppercase',
  },
  loadingFooter: {
    alignItems: 'center',
    width: '100%',
    paddingHorizontal: 40,
    marginBottom: 40,
  },
  glassContainer: {
    width: '100%',
    backgroundColor: 'rgba(9, 13, 24, 0.88)',
    borderRadius: 0,
    borderWidth: 1,
    borderColor: color.borderStrong,
    paddingVertical: 16,
    paddingHorizontal: 18,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 4,
  },
  progressBarBg: {
    width: '100%',
    height: 4,
    backgroundColor: color.border,
    borderRadius: 0,
    overflow: 'hidden',
  },
  progressBarFill: {
    height: '100%',
    backgroundColor: color.accent,
    borderRadius: 0,
    shadowColor: '#38BDF8',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.8,
    shadowRadius: 4,
    elevation: 2,
  },
  preloadStatusText: {
    color: color.textDim,
    fontSize: 11,
    fontWeight: '700',
    marginTop: 14,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    letterSpacing: 0.5,
  },
  paperOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'transparent',
  },
  capturedText: {
    color: 'rgba(255, 255, 255, 0.75)',
    fontSize: 11,
    fontWeight: '500',
    marginTop: 8,
    letterSpacing: 0.5,
  },
}));
