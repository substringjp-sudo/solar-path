/**
 * TabNavigator.tsx
 *
 * 평면 2탭(01 데이터 · 02 하늘) 컨텐츠 스위처.
 * - 모바일/좁은 화면: 기존 가로 스와이프 트랙 유지 (`TAB_ORDER` 기준)
 * - 데스크탑 웹(`width >= 1024`): 좌측 접이식 데이터 패널 + 우측 풀스크린 3D 하늘 분할 레이아웃
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View, Animated, PanResponder, TouchableOpacity, Text } from 'react-native';
import { useCelestialStore } from '../store/useCelestialStore';
import { SkyScreen } from './SkyScreen/SkyScreen';
import { LearnScreen } from './LearnScreen/LearnScreen';
import { TAB_ORDER, type AppTab } from './AppHeader';
import { contentInsetTop, HEADER_HEIGHT } from '../utils/ui/headerLayout';
import type { LearnEntry } from '../utils/learn/learnSections';
import { springTo } from '../theme/motion';
import type { AppMode } from '../utils/ui/modeStrip';
import { FixedDockOutlet, FixedDockProvider } from './glass/FixedDockHost';
import { useLayoutMode } from '../hooks/useLayoutMode';
import { L3 } from '../utils/ui/i18n';

interface TabNavigatorProps {
  activeTab: AppTab;
  setActiveTab: (tab: AppTab) => void;
  contentOpacity: Animated.Value;
  contentTranslateX: Animated.Value;
  events: any;
  theme: any;
  dynamicTheme: any;
  currentTime: Date;
  setCurrentTime: (time: Date) => void;
  isTimeMachineEnabled: boolean;
  setTimeMachineEnabled: (enabled: boolean) => void;
  myPhotos: any[];
  setMapVisible: (visible: boolean) => void;
  onCameraPress?: () => void;
  /** 하단 막대의 날짜 글자를 누르면 여는 달력 창 */
  onOpenDatePicker?: () => void;
  isSuspended?: boolean;
  isCameraOverlayActive?: boolean;
}

interface DesktopSplitLayoutProps {
  activeTab: AppTab;
  sidePanelWidth: number;
  sideOpen: boolean;
  onToggleSide: () => void;
  theme: any;
  language: 'ko' | 'en' | 'ja';
  learnEl: React.ReactNode;
  skyEl: React.ReactNode;
}

const DesktopSplitLayout: React.FC<DesktopSplitLayoutProps> = ({
  activeTab,
  sidePanelWidth,
  sideOpen,
  onToggleSide,
  theme,
  language,
  learnEl,
  skyEl,
}) => (
  <View collapsable={false} style={styles.desktopRow}>
    {/* 3D 뷰포트는 항상 전체 폭을 유지하여 좌측 데이터 드로어를 여닫아도 캔버스 리사이즈/재렌더링이 일어나지 않습니다. */}
    <View collapsable={false} style={[styles.desktopStage, { paddingTop: contentInsetTop('sky') }]}>
      {skyEl}
      <View pointerEvents="box-none" style={styles.desktopDockWrap}>
        <View pointerEvents="box-none" style={styles.desktopDockInner}>
          <FixedDockOutlet activeTab={activeTab} overlayOnly />
        </View>
      </View>
    </View>
    {sideOpen && (
      <View
        collapsable={false}
        style={[
          styles.desktopSide,
          {
            width: sidePanelWidth,
            backgroundColor: theme.bg,
            borderColor: theme.border,
          },
        ]}
      >
        {learnEl}
      </View>
    )}
    <TouchableOpacity
      activeOpacity={0.8}
      onPress={onToggleSide}
      accessibilityLabel={
        sideOpen
          ? L3(language, '데이터 패널 접기', 'Collapse data panel', 'データパネルを閉じる')
          : L3(language, '데이터 패널 열기', 'Open data panel', 'データパネルを開く')
      }
      style={[
        styles.sideToggleBtn,
        {
          left: sideOpen ? sidePanelWidth + 16 : 0,
          backgroundColor: 'rgba(11, 18, 32, 0.86)',
          borderColor: theme.border,
        },
      ]}
    >
      <Text style={styles.sideToggleText}>{sideOpen ? '‹' : '›'}</Text>
    </TouchableOpacity>
  </View>
);

function useDesktopSideToggleKey(isDesktop: boolean, setDesktopSideOpen: React.Dispatch<React.SetStateAction<boolean>>) {
  useEffect(() => {
    if (!isDesktop || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      if (e.key === 'b' || e.key === 'B') { e.preventDefault(); setDesktopSideOpen((v) => !v); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDesktop, setDesktopSideOpen]);
}

export const TabNavigator: React.FC<TabNavigatorProps> = ({
  activeTab,
  setActiveTab,
  contentTranslateX,
  events,
  theme,
  currentTime,
  setCurrentTime,
  isTimeMachineEnabled,
  setTimeMachineEnabled,
  setMapVisible,
  onCameraPress,
  onOpenDatePicker,
  isSuspended = false,
  isCameraOverlayActive = false,
}) => {
  const { width, height, isDesktop, sidePanelWidth } = useLayoutMode();
  const language = useCelestialStore((s) => s.language);
  // 데이터 패널은 기본 닫힘 — 화면 폭이 매우 넓을 때(1680px 이상)만 자동으로 엽니다.
  const isUltraWide = isDesktop && width >= 1680;
  const [desktopSideOpen, setDesktopSideOpen] = useState(() => isUltraWide);
  const prevUltraWideRef = useRef(isUltraWide);
  useEffect(() => {
    if (prevUltraWideRef.current !== isUltraWide) {
      prevUltraWideRef.current = isUltraWide;
      setDesktopSideOpen(isUltraWide);
    }
  }, [isUltraWide]);
  useDesktopSideToggleKey(isDesktop, setDesktopSideOpen);

  const activeIndex = TAB_ORDER.indexOf(activeTab);
  const [learnEntry, setLearnEntry] = useState<LearnEntry | null>(null);
  const entryCount = useRef(0);
  const openLearn = (e: Omit<LearnEntry, 'nonce'>) => {
    entryCount.current += 1;
    setLearnEntry({ ...e, nonce: entryCount.current });
    if (isDesktop) setDesktopSideOpen(true);
    setActiveTab('learn');
  };
  const pendingLearnEntry = useCelestialStore((s) => s.pendingLearnEntry);
  const requestOpenLearn = useCelestialStore((s) => s.requestOpenLearn);
  useEffect(() => {
    if (!pendingLearnEntry) return;
    openLearn(pendingLearnEntry);
    requestOpenLearn(null);
  }, [pendingLearnEntry]);

  const widthRef = useRef(width);
  const heightRef = useRef(height);
  widthRef.current = width;
  heightRef.current = height;

  const startX = useRef(0);
  const activeTabRef = useRef(activeTab);
  const activeIndexRef = useRef(activeIndex);
  const setActiveTabRef = useRef(setActiveTab);
  activeTabRef.current = activeTab;
  activeIndexRef.current = activeIndex;
  setActiveTabRef.current = setActiveTab;

  // 창 폭 변경·데스크탑↔모바일 전환 시에만 트랙 위치를 보정합니다.
  // activeIndex 를 의존성에 넣으면 탭 전환 직후 진행 중인 네이티브 springTo 애니메이션을 setValue 로 중단시켜
  // 모바일에서 데이터 탭이 열리다 끊기거나 멈추는 회귀가 발생합니다.
  const prevTrackWidthRef = useRef(width);
  const prevTrackDesktopRef = useRef(isDesktop);
  useEffect(() => {
    const widthChanged = prevTrackWidthRef.current !== width;
    const desktopChanged = prevTrackDesktopRef.current !== isDesktop;
    prevTrackWidthRef.current = width;
    prevTrackDesktopRef.current = isDesktop;
    if (!isDesktop && (widthChanged || desktopChanged)) {
      contentTranslateX.setValue(-activeIndexRef.current * width);
    }
  }, [width, isDesktop, contentTranslateX]);

  // 탭 전환 시 이전 탭의 언마운트된 제스처 응답기가 isGestureBlocked 를 true 로 남기는 데드락 방지
  useEffect(() => {
    useCelestialStore.getState().setGestureBlocked(false);
  }, [activeTab]);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (evt, gestureState) => {
        if (useCelestialStore.getState().isGestureBlocked) return false;
        const { pageY } = evt.nativeEvent;
        if (pageY > heightRef.current - 200) return false;
        const isHorizontal = Math.abs(gestureState.dx) > Math.abs(gestureState.dy) * 1.6;
        return isHorizontal && Math.abs(gestureState.dx) > 18;
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        startX.current = -activeIndexRef.current * widthRef.current;
      },
      onPanResponderMove: (_evt, gestureState) => {
        let dx = gestureState.dx;
        if (
          (activeIndexRef.current === 0 && dx > 0) ||
          (activeIndexRef.current === TAB_ORDER.length - 1 && dx < 0)
        ) {
          dx = dx * 0.35;
        }
        contentTranslateX.setValue(startX.current + dx);
      },
      onPanResponderRelease: (_evt, gestureState) => {
        const swipeThreshold = widthRef.current * 0.25;
        const velocityThreshold = 0.3;
        const { dx, vx } = gestureState;
        let target: AppTab | null = null;
        if (dx < -swipeThreshold || vx < -velocityThreshold) {
          if (activeIndexRef.current < TAB_ORDER.length - 1) target = TAB_ORDER[activeIndexRef.current + 1];
        } else if (dx > swipeThreshold || vx > velocityThreshold) {
          if (activeIndexRef.current > 0) target = TAB_ORDER[activeIndexRef.current - 1];
        }
        if (target && target !== activeTabRef.current) {
          setActiveTabRef.current(target);
        } else {
          springTo(contentTranslateX, startX.current, 'page').start();
        }
      },
      onPanResponderTerminate: () => {
        springTo(contentTranslateX, startX.current, 'page').start();
      },
    }),
  ).current;

  const onCameraPressRef = useRef(onCameraPress);
  onCameraPressRef.current = onCameraPress;
  const learnEl = useMemo(
    () => (
      <LearnScreen
        isActive={(isDesktop ? desktopSideOpen : activeTab === 'learn') && !isSuspended}
        setCurrentTime={setCurrentTime}
        onOpenSky={() => setActiveTabRef.current('sky')}
        onPickMode={(m: AppMode) => {
          if (m === 'data') {
            if (isDesktop) setDesktopSideOpen(true);
            return;
          }
          if (m === 'simulation') { useCelestialStore.getState().setExpertMode(false); setActiveTabRef.current('sky'); return; }
          if (m === 'sandbox') { useCelestialStore.getState().setExpertMode(true); setActiveTabRef.current('sky'); return; }
          useCelestialStore.getState().setCameraScene(null);
          useCelestialStore.getState().setCameraHandoff(null);
          setActiveTabRef.current('sky');
          onCameraPressRef.current?.();
        }}
        entry={learnEntry}
      />
    ),
    [activeTab, desktopSideOpen, isDesktop, isSuspended, setCurrentTime, learnEntry],
  );

  const skyEl = (
    <SkyScreen
      theme={theme}
      currentTime={currentTime}
      setCurrentTime={setCurrentTime}
      isTimeMachineEnabled={isTimeMachineEnabled}
      setTimeMachineEnabled={setTimeMachineEnabled}
      events={events}
      setMapVisible={setMapVisible}
      onCameraPress={onCameraPress}
      onOpenDatePicker={onOpenDatePicker}
      isActive={(isDesktop || activeTab === 'sky') && !isSuspended}
      isCameraOverlayActive={isCameraOverlayActive}
      onOpenLearn={openLearn}
      onOpenData={() => {
        if (isDesktop) setDesktopSideOpen(true);
        setActiveTabRef.current('learn');
      }}
    />
  );

  if (isDesktop) {
    return (
      <FixedDockProvider>
        <DesktopSplitLayout
          activeTab="sky"
          sidePanelWidth={sidePanelWidth}
          sideOpen={desktopSideOpen}
          onToggleSide={() => setDesktopSideOpen((v) => !v)}
          theme={theme}
          language={language}
          learnEl={learnEl}
          skyEl={skyEl}
        />
      </FixedDockProvider>
    );
  }

  return (
    <FixedDockProvider>
      <View collapsable={false} style={styles.container} {...panResponder.panHandlers}>
        <Animated.View
          collapsable={false}
          style={[
            styles.track,
            { width: width * TAB_ORDER.length, transform: [{ translateX: contentTranslateX }] },
          ]}
        >
          <View
            collapsable={false}
            pointerEvents={activeTab === 'learn' ? 'auto' : 'none'}
            style={[styles.page, { width, backgroundColor: theme.bg, paddingTop: contentInsetTop('learn') }]}
          >
            {learnEl}
          </View>
          <View
            collapsable={false}
            style={[styles.page, { width, paddingTop: contentInsetTop('sky') }]}
          >
            {skyEl}
          </View>
        </Animated.View>
        <FixedDockOutlet activeTab={activeTab} />
      </View>
    </FixedDockProvider>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: 'hidden',
  },
  track: {
    flex: 1,
    flexDirection: 'row',
  },
  page: {
    height: '100%',
    flexShrink: 0,
  },
  desktopRow: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: '#000000',
  },
  desktopSide: {
    position: 'absolute',
    left: 16,
    top: HEADER_HEIGHT + 16,
    bottom: 124,
    borderWidth: 1,
    borderRadius: 14,
    overflow: 'hidden',
    zIndex: 45,
    ...(Platform.OS === 'web' ? ({ boxShadow: '0 12px 32px rgba(0, 0, 0, 0.45)' } as any) : null),
  },
  desktopStage: {
    flex: 1,
    width: '100%',
    height: '100%',
    position: 'relative',
    overflow: 'hidden',
  },
  sideToggleBtn: {
    position: 'absolute',
    left: 0,
    top: '50%',
    marginTop: -54,
    width: 22,
    height: 48,
    borderTopWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 46,
  },
  sideToggleText: {
    color: '#E2E8F0',
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 20,
  },
  desktopDockWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    top: 0,
    alignItems: 'center',
  },
  desktopDockInner: {
    flex: 1,
    width: '100%',
    maxWidth: 720,
  },
});
