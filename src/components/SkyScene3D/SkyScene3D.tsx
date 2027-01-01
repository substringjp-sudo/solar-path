import { forwardRef } from 'react';
import { View, StyleSheet, Text, TouchableOpacity, Animated } from 'react-native';
import { GLView } from 'expo-gl';
import { Target } from '../ui/icons';
import { GlassSurface } from '../glass/GlassSurface';
import { PIXEL_ART_CHOICES, resolveCelestialLabelY, type LayerState, type SkySettings, type LongExposureSimMode, type LongExposureSimOptions, type LongExposureSimResult, type EyeState, type FarBuildingsResult, type VolumetricPhaseOf, type VolumetricSceneState, type SkyRenderState } from '../../engine';
import { styles } from './SkyScene3D.styles';
import { DEFAULT_LAYERS, DEFAULT_SKY_SETTINGS, type SkyScene3DHandle, type SkyScene3DProps } from './SkyScene3DTypes';
import { ViewfinderOverlay } from './ViewfinderOverlay';
import { OffscreenSunEdgeIndicator } from './OffscreenSunEdgeIndicator';
import { BottomCompassRuler } from './BottomCompassRuler';
import { PickedOutlineOverlay } from './PickedOutlineOverlay';
import { SatelliteBridge } from './SatelliteBridge';
import { MapGlobe } from '../IsolineMap/MapGlobe';
import { P_FOV_END, P_HANDOFF } from '../../utils/navigation/zoomContinuum';
import { L3 } from '../../utils/ui/i18n';
import { useSky3D0 } from './skyScene3DState';
import { useSky3D1 } from './skyScene3DHandle';
import { useSky3D2 } from './skyScene3DSync';
import { useSky3D3 } from './skyScene3DContext';
import { useSky3D4, useSky3D5 } from './skyScene3DEffects';
import type { C0 } from './skyScene3DShared';
export {
  PIXEL_ART_CHOICES,
  type LayerState,
  type SkySettings,
  type LongExposureSimMode,
  type LongExposureSimOptions,
  type LongExposureSimResult,
  type EyeState,
  type FarBuildingsResult,
  type VolumetricPhaseOf,
  type VolumetricSceneState,
  type SkyRenderState,
};
export { DEFAULT_SKY_SETTINGS, TELE_MIN, TELE_MAX, type SkyScene3DHandle } from './SkyScene3DTypes';

export const SkyScene3D = forwardRef<SkyScene3DHandle, SkyScene3DProps>((
  {
    sim,
    currentTime,
    sunAltitude,
    sunAzimuth,
    prediction,
    location,
    interpolatedWeather,
    theme,
    layers = DEFAULT_LAYERS,
    fullScreen = false,
    skySettings = DEFAULT_SKY_SETTINGS,
    trackingTarget,
    onSelectTrackingTarget,
    timeline = null,
    isActive = true,
    isSliding = false,
    cameraAzimuthProp,
    registerPrimary = false,
    cameraElevationProp,
    fovProp,
    disableGestures = false,
    hideHudOverlay = false,
    hideCompassBar = false,
    onAscendedChange,
    onSpaceModeChange,
    telephotoX = 1,
    onChangeTelephoto,
    onPinchZoomState,
    onZoomMinLimit,
    showLensInfo = false,
    topInset = 0,
    bottomInset = 0,
    eyeHeightM,
    onChangeEyeHeight,
    exposureScale = 1,
    shutterS = null,
    toyboxMode = null,
    pickEnabled = false,
    onPickTarget,
    onContextMenuPick,
    pickedTarget = null,
    previewTarget = null,
  },
  ref
) => {
  const c0: C0 = { sim, currentTime, sunAltitude, sunAzimuth, prediction, location, interpolatedWeather, theme, layers, fullScreen, skySettings, trackingTarget, onSelectTrackingTarget, timeline, isActive, isSliding, cameraAzimuthProp, registerPrimary, cameraElevationProp, fovProp, disableGestures, hideHudOverlay, hideCompassBar, onAscendedChange, onSpaceModeChange, telephotoX, onChangeTelephoto, onPinchZoomState, onZoomMinLimit, onChangeEyeHeight, showLensInfo, topInset, bottomInset, eyeHeightM, exposureScale, shutterS, toyboxMode, pickEnabled, onPickTarget, onContextMenuPick, pickedTarget, previewTarget, ref };
  const c1 = { ...c0, ...useSky3D0(c0) };
  const c2 = { ...c1, ...useSky3D1(c1) };
  const c3 = { ...c2, ...useSky3D2(c2) };
  const c4 = { ...c3, ...useSky3D3(c3) };
  const c5 = { ...c4, ...useSky3D4(c4) };
  const c6 = { ...c5, ...useSky3D5(c5) };
  const { width, height, SCENE_WIDTH, SCENE_HEIGHT, cameraAzimuth, cameraElevation, cameraFov, celestialLabels, glRef, altitudeMState, zoomProgressState, viewAdjusting, divingLocation, pendingPick, setPendingPick, mapGlobeRef, satelliteBridgeRef, onGlobeReadyChange, glOpacityAnim, bridgeOpacityAnim, mapOpacityAnim, cardRadiusAnim, sceneWidthRef, layoutSizeRef, syncGlDrawingBufferSize, requestRender, sunEdgeRef, compassRulerRef, language, startDivingLanding, globeCelestialData, allTerminators, cloudRing, cloudRingCenter, panResponder, skyContainerRef, onContextCreate, sceneW, sceneH, curLat, curLon, mapMounted, globeVisible, bridgeMounted, bridgeStart, isGlobeMode, globeStart, onMapLongPress, confirmPick, atMapStage, hintOn, pickPin, onGlobeViewChanging, onBridgeViewChanging, onGlobeViewChange } = c6;

  // 선택·프리뷰 테두리 투영용 실시간 카메라·눈 해발(m MSL) 및 실제 GL 뷰포트 크기
  // (주의: groundYRef 는 해수평선 부각 씬 Y 오프셋이므로 지반 해발에 절대 쓰면 안 됩니다)
  const outlineAltM = Math.max(0.5, c6.eyeHeightRef.current ?? eyeHeightM ?? altitudeMState ?? 1.6);
  const outlineActiveTarget = pickedTarget ?? previewTarget;
  const outlineGroundMsl = (() => {
    const tu = c6.terrainFieldRef.current?.material?.uniforms;
    if (Number(tu?.uEyeGroundValid?.value ?? 0) > 0.5 && Number.isFinite(Number(tu?.uEyeGroundElevM?.value))) {
      return Number(tu!.uEyeGroundElevM.value);
    }
    if (c6.eyeGroundElevRef.current != null && Number.isFinite(c6.eyeGroundElevRef.current)) {
      return c6.eyeGroundElevRef.current;
    }
    if (outlineActiveTarget) {
      return outlineActiveTarget.eyeElevM - outlineAltM;
    }
    return sim?.terrain?.observerElevation ?? 0;
  })();
  const outlineW = c6.pickedOutlineCam?.w ?? (layoutSizeRef.current.w > 0 ? layoutSizeRef.current.w : sceneW);
  const outlineH = c6.pickedOutlineCam?.h ?? (layoutSizeRef.current.h > 0 ? layoutSizeRef.current.h : sceneH);
  const outlineCam = c6.pickedOutlineCam ?? {
    az: c6.cameraAzRef.current,
    el: c6.cameraElevRef.current,
    fov: c6.fovRef.current,
    eyeElevM: outlineGroundMsl + outlineAltM,
    offsetYFrac: c6.viewCenterOffsetYFracRef?.current ?? 0,
    rollDeg: c6.cameraRollRef?.current ?? 0,
  };

  return (
    <View ref={skyContainerRef} collapsable={false}
      style={[
        styles.container,
        fullScreen ? { flex: 1, width: '100%', height: '100%' } : { width: SCENE_WIDTH, height: SCENE_HEIGHT },
      ]}
      onLayout={(e) => {
        const lw = e.nativeEvent.layout.width;
        const lh = e.nativeEvent.layout.height;
        if (lw > 0) sceneWidthRef.current = lw;
        if (lw > 0 && lh > 0) {
          layoutSizeRef.current = { w: lw, h: lh };
          syncGlDrawingBufferSize(glRef.current);
        }
        requestRender(4);
      }}
      {...panResponder.panHandlers}
    >
      {/* 지도가 3D 위로 겹쳐 오르는 동안 3D 는 불투명 그대로(둘 다 반투명이면 가운데가 어두워짐).
             지도가 다 덮으면(넘기는 점) 숨기고 렌더 루프도 쉽니다. */}
      <Animated.View collapsable={false} style={[styles.glView, { opacity: glOpacityAnim }]} pointerEvents={zoomProgressState < P_HANDOFF ? 'auto' : 'none'}>
        <GLView
          style={styles.glView}
          onContextCreate={onContextCreate}
        />
      </Animated.View>

      {/* ── 하늘 위 눈금: 방위 한 줄(늘) + 고도·시야각(손으로 바꾸는 동안만) ── */}
      {!hideHudOverlay && !hideCompassBar && zoomProgressState <= P_FOV_END + 0.1 && (
        <ViewfinderOverlay
          cameraAzimuth={cameraAzimuth}
          cameraElevation={cameraElevation}
          cameraFov={cameraFov}
          theme={theme}
          adjusting={viewAdjusting}
          lensAspect={showLensInfo ? width / Math.max(1, height) : undefined}
          topInset={topInset}
        />
      )}

      {/* ── 화면 밖 천체 방향 테두리 인디케이터 · 뷰 하단 방위 눈금자 ── */}
      {!hideHudOverlay && zoomProgressState <= P_FOV_END + 0.1 && (
        <><OffscreenSunEdgeIndicator ref={sunEdgeRef} /><BottomCompassRuler ref={compassRulerRef} /></>
      )}

      {/* 선택된 건물·산/지형 파란 외곽 띠 + 웹 우클릭 초록 프리뷰 (지상 관측 뷰) */}
      {pickedTarget && zoomProgressState <= P_FOV_END + 0.05 && (
        <PickedOutlineOverlay
          picked={pickedTarget}
          width={outlineW}
          height={outlineH}
          cam={outlineCam}
          tone="selected"
        />
      )}
      {previewTarget && zoomProgressState <= P_FOV_END + 0.05 && (
        <PickedOutlineOverlay
          picked={previewTarget}
          width={outlineW}
          height={outlineH}
          cam={outlineCam}
          tone="preview"
        />
      )}

      {/* 3D 천체 위치 2D 스크린 오버레이 라벨 핀 (지상 관측 뷰에서만 표시) */}
      {layers?.labels !== false && zoomProgressState <= P_FOV_END + 0.05 && (() => {
        const LBL_W = 84;
        const LBL_H = 24;
        const maxY = Math.max(120, sceneH - 48);
        const placed: Array<{ x: number; y: number; w: number; h: number }> = [];

        return celestialLabels.map(lbl => {
          if (lbl.id === 'pick') {
            if (!pickedTarget) return null;
            return (
              <TouchableOpacity
                key="pick"
                activeOpacity={0.75}
                hitSlop={{ top: 14, bottom: 14, left: 14, right: 14 }}
                onPress={() => onPickTarget?.(null)}
                style={[styles.pickRing, { left: lbl.x - 15, top: lbl.y - 15 }]}
              >
                <View style={styles.pickDot} />
              </TouchableOpacity>
            );
          }
          const isTrackingThis = trackingTarget === lbl.id;
          const rawX = Math.max(8, Math.min(sceneW - LBL_W - 8, lbl.x - 18));
          const preferredY = lbl.y >= 46 ? lbl.y - 34 : lbl.y + 18;
          const rawY = Math.max(8, Math.min(maxY - LBL_H - 6, preferredY));
          const finalY = resolveCelestialLabelY(rawX, rawY, placed, maxY, LBL_W, LBL_H);
          placed.push({ x: rawX, y: finalY, w: LBL_W, h: LBL_H });

          return (
            <TouchableOpacity
              key={lbl.id}
              activeOpacity={0.8}
              onPress={() => onSelectTrackingTarget?.(isTrackingThis ? null : lbl.id)}
              style={[
                styles.celestialLabelPin,
                {
                  left: rawX,
                  top: finalY,
                  backgroundColor: isTrackingThis ? 'rgba(56, 189, 248, 0.35)' : 'rgba(15, 23, 42, 0.58)',
                },
              ]}
            >
              <View style={[styles.labelDot, { backgroundColor: lbl.color }]} />
              <Text style={styles.labelText}>{lbl.name}</Text>
              {isTrackingThis && <Target size={10} color="#38BDF8" style={{ marginLeft: 3 }} />}
            </TouchableOpacity>
          );
        });
      })()}

      {bridgeMounted && <SatelliteBridge ref={satelliteBridgeRef} homeLat={curLat} homeLon={curLon} width={sceneW} height={sceneH} sunAltitude={sunAltitude} sunAzimuth={sunAzimuth} selectedDateMs={currentTime.getTime()} opacity={bridgeOpacityAnim} initialLat={bridgeStart.lat} initialLon={bridgeStart.lon} initialLonDelta={bridgeStart.lonDelta} initialYawDeg={bridgeStart.yawDeg} interactive={atMapStage && !globeVisible && !divingLocation} pickPin={pickPin} onViewChanging={onBridgeViewChanging} onViewChange={onGlobeViewChange} onSelectLocation={onMapLongPress} />}
      {mapMounted && globeCelestialData && (
        <Animated.View style={[StyleSheet.absoluteFillObject, { opacity: mapOpacityAnim, borderRadius: cardRadiusAnim, overflow: 'hidden', backgroundColor: '#02040A' }]} pointerEvents={globeVisible ? 'auto' : 'none'}>
          <MapGlobe
            ref={mapGlobeRef} subsolar={globeCelestialData.subsolar} terminator={globeCelestialData.terminator} allTerminators={allTerminators} sublunar={globeCelestialData.sublunar} moonFraction={globeCelestialData.moonFraction}
            visible={globeVisible} lat={curLat} lon={curLon} hasLocation={!!location} theme={theme} isActive={isActive && mapMounted} interactive={globeVisible} width={sceneW} height={sceneH}
            initialCenter={globeStart.center} initialRadius={globeStart.radius} initialMorph={globeStart.morph} minRadius={40} maxRadius={1e7}
            onSelectLocation={onMapLongPress} onViewChange={onGlobeViewChange} onViewChanging={onGlobeViewChanging} onGlobeReadyChange={onGlobeReadyChange}
            pickPin={pickPin} cloudRing={cloudRing} cloudRingCenter={cloudRingCenter} selectedDate={globeCelestialData.date}
          />
        </Animated.View>
      )}
      {(zoomProgressState > P_FOV_END + 0.1 || divingLocation) && (
        <GlassSurface blurred style={[styles.radarHudPill, { bottom: Math.max(16, bottomInset + 12) }]}>
          <View style={[styles.radarHudDot, isGlobeMode && { backgroundColor: '#F59E0B' }]} />
          <Text style={styles.radarHudTitle}>
            {divingLocation
              ? L3(language, `(${divingLocation.latitude.toFixed(2)}°, ${divingLocation.longitude.toFixed(2)}°) 착륙 중`, `Landing at (${divingLocation.latitude.toFixed(2)}°, ${divingLocation.longitude.toFixed(2)}°)`, `(${divingLocation.latitude.toFixed(2)}°, ${divingLocation.longitude.toFixed(2)}°) に着陸中`)
              : isGlobeMode
              ? L3(language, '지구본 · 노을 등시선', 'Globe · sunset isolines', '地球儀 · 夕焼け等時線')
              : (() => {
                  const alt = altitudeMState >= 1000 ? `${(altitudeMState / 1000).toFixed(1)}km` : `${Math.round(altitudeMState)}m`;
                  return zoomProgressState >= P_HANDOFF
                    ? L3(language, `상공 ${alt} · 위성 지도`, `${alt} up · satellite view`, `上空 ${alt} · 衛星マップ`)
                    : L3(language, `상공 ${alt} · 구름 레이더`, `${alt} up · cloud radar`, `上空 ${alt} · 雲レーダー`);
                })()}
          </Text>
          <TouchableOpacity
            style={styles.radarHudResetBtn}
            hitSlop={10}
            onPress={() => {
              const cLat = location?.coords?.latitude ?? 37.5;
              const cLon = location?.coords?.longitude ?? 127.0;
              startDivingLanding(cLat, cLon);
            }}
          >
            <Text style={styles.radarHudResetText}>{L3(language, '착륙', 'Land', '着陸')}</Text>
          </TouchableOpacity>
        </GlassSurface>
      )}

      {/* 길게 눌러 고른 자리 — 확인해야 옮깁니다 */}
      {pendingPick && atMapStage && !divingLocation && (
        <View style={[styles.pickCard, { bottom: Math.max(68, bottomInset + 64) }]}>
          <Text style={styles.pickTitle}>
            {pendingPick.latitude.toFixed(2)}°, {pendingPick.longitude.toFixed(2)}°
          </Text>
          <Text style={styles.pickSub}>
            {pendingPick.sameCell
              ? L3(language, '지금 위치와 같은 날씨 칸입니다', 'Same weather cell as your location', '現在地と同じ天気のマスです')
              : L3(language, '이 위치의 날씨를 새로 받아 착륙합니다', 'Fetches weather here, then lands', 'ここの天気を取得して着陸します')}
          </Text>
          <View style={styles.pickRow}>
            <TouchableOpacity style={styles.pickCancel} onPress={() => setPendingPick(null)}>
              <Text style={styles.pickCancelText}>{L3(language, '취소', 'Cancel', 'キャンセル')}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.pickGo} onPress={confirmPick}>
              <Text style={styles.pickGoText}>{L3(language, '여기로 이동', 'Go here', 'ここへ移動')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* 안내 — 지도 단계에 들어올 때 잠깐만 */}
      {hintOn && !pendingPick && !divingLocation && (
        <View style={[styles.radarHintToast, { bottom: Math.max(68, bottomInset + 64) }]} pointerEvents="none">
          <Text style={styles.radarHintText}>
            {L3(language, '길게 눌러 위치를 고르면, 확인 후 그곳으로 이동합니다', 'Long-press to pick a place, then confirm to go there', '長押しで場所を選び、確認するとそこへ移動します')}
          </Text>
        </View>
      )}
    </View>
  );
});
