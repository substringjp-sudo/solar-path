
import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View, Platform } from 'react-native';
import { LAYER } from '../../theme/layers';

import { LayerControlModal } from '../SunsetSimulation/LayerControlModal';


import { DevTuningPanel } from './DevTuningPanel'; import { DEV_PANEL_ENABLED } from '../../utils/devPanelFlag';
import { FixedOverlayPortal } from '../glass/FixedDockHost';
















import { VirtualCameraBagModal } from '../AstroCamera/VirtualCameraBagModal';

import { useSkyHead, useSkyData } from './skyScreenData';
import { useSkyTime } from './skyScreenTime';
import { useSkyScene } from './skyScreenScene';
import { useSkyStudioA, useSkyStudioB, useSkyStudioC } from './skyScreenStudio';
import { useSkyForecast, useSkySheet } from './skyScreenSheet';
import { SkySceneLayer, SkySandboxOverlays } from './skyScreenViewScene';
import { SkyPickedAndHints, SkyStatusBanners, SkySandboxAlways } from './skyScreenViewOverlays';
import { SkyFrameLayer } from './skyScreenViewFrame';
import { type C0, type SkyScreenProps } from './skyScreenShared';

export const SkyScreen: React.FC<SkyScreenProps> = ({
  theme,
  currentTime,
  setCurrentTime,
  isTimeMachineEnabled = true,
  setTimeMachineEnabled,
  events,
  setMapVisible,
  isActive = true,
  onCameraPress,
  onOpenDatePicker,
  isCameraOverlayActive = false,
  onOpenLearn,
  onOpenData,
}) => {
  const c0: C0 = { theme, currentTime, setCurrentTime, isTimeMachineEnabled, setTimeMachineEnabled, events, setMapVisible, isActive, onCameraPress, onOpenDatePicker, isCameraOverlayActive, onOpenLearn, onOpenData };
  const c1 = { ...c0, ...useSkyHead(c0) };
  const c2 = { ...c1, ...useSkyData(c1) };
  const c3 = { ...c2, ...useSkyTime(c2) };
  const c4 = { ...c3, ...useSkyScene(c3) };
  const c5 = { ...c4, ...useSkyStudioA(c4) };
  const c6 = { ...c5, ...useSkyStudioB(c5) };
  const c7 = { ...c6, ...useSkyStudioC(c6) };
  const c8 = { ...c7, ...useSkyForecast(c7) };
  const c9 = { ...c8, ...useSkySheet(c8) };
  const { styles, expertMode, language, isLayerModalVisible, setLayerModalVisible, layers, setSkyLayers, skySettings, setSkySettings, isDevPanelOpen, setDevPanelOpen, farStatus, sandboxGearBag, setSandboxGearBag, sandboxGearBagOpen, setSandboxGearBagOpen, loadFarBuildings, minZoomFlashNonce } = c9;
  const minZoomBorderOpacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (minZoomFlashNonce <= 0) return;
    minZoomBorderOpacity.stopAnimation();
    minZoomBorderOpacity.setValue(0);
    Animated.sequence([
      Animated.timing(minZoomBorderOpacity, {
        toValue: 0.9,
        duration: 90,
        easing: Easing.out(Easing.quad),
        useNativeDriver: Platform.OS !== 'web',
      }),
      Animated.timing(minZoomBorderOpacity, {
        toValue: 0,
        duration: 460,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: Platform.OS !== 'web',
      }),
    ]).start();
  }, [minZoomFlashNonce, minZoomBorderOpacity]);

  return (
    <View style={styles.container}>
      {/* ── 3D 돔: 화면을 꽉 채웁니다 ───────────────────────────────────── */}
      {/* 무대 — 씬은 아래에서 PEEK_HEIGHT 만큼 비켜 고정, 시트는 그 위로 떠서 올라옵니다(찌그러짐 없음). */}
      <View style={styles.stage}>
      <View style={styles.sceneWrapper}>
        <SkySceneLayer k={c9} />

          <SkySandboxOverlays k={c9} />
          <SkyPickedAndHints k={c9} />
          <SkyStatusBanners k={c9} />
          <SkySandboxAlways k={c9} />
          <Animated.View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFillObject,
              {
                borderWidth: 3.5,
                borderColor: '#EF4444',
                opacity: minZoomBorderOpacity,
                zIndex: LAYER.hud + 20,
              },
            ]}
          />
        </View>

      </View>

      <SkyFrameLayer k={c9} />
      {DEV_PANEL_ENABLED ? (
        <FixedOverlayPortal>
          <DevTuningPanel visible={isDevPanelOpen} onClose={() => setDevPanelOpen(false)} />
        </FixedOverlayPortal>
      ) : null}

      <VirtualCameraBagModal
        visible={sandboxGearBagOpen}
        language={language}
        gear={sandboxGearBag}
        onChange={setSandboxGearBag}
        onClose={() => setSandboxGearBagOpen(false)}
      />

      <LayerControlModal
        visible={isLayerModalVisible}
        onClose={() => setLayerModalVisible(false)}
        layers={layers}
        onToggleLayer={(key) => setSkyLayers(prev => {
          // paths 토글 시 labels도 동기화
          if (key === 'paths') {
            return { ...prev, paths: !prev.paths, labels: !prev.paths };
          }
          return { ...prev, [key]: !prev[key] };
        })}
        skySettings={skySettings}
        onChangeSkySettings={(next) => setSkySettings(next)}
        far={{ status: farStatus, onLoad: loadFarBuildings }}
        theme={theme}
      />
    </View>
  );
};
