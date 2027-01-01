/**
 * skyScreenViewScene.tsx — SkyScreen 화면 조각: 3D 돔 · 수동 WB 틴트 · 샌드박스 겹침(빠른 렌즈 · 장노출 미리보기 · 뷰파인더 · Zone 막대 · 합성 상태).
 *
 * SkyScreen.tsx 의 JSX 에서 **그대로** 옮긴 조각 컴포넌트(2026-12-09 분해). 값은 `k`(JK) 하나로 받습니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js.
 */
import { perfAction } from '../../utils/perf/appPerf';
import { Platform, StyleSheet, View, Text, Image, Dimensions } from 'react-native';
import { Play, Square } from '../ui/icons';
import { SkySceneHost } from '../SkyScene3D/SkySceneHost';
import type { PickedTarget } from '../../utils/terrain/demPick';
import { targetPointOf } from '../../utils/terrain/pickedTarget';
import { HEADER_HEIGHT } from '../../utils/ui/headerLayout';
import { L3 } from '../../utils/ui/i18n';

import { OVERLAY_THEME } from '../../theme/useTheme';
import { DotProgressBar, DotSpinner } from '../ui';
import { GlassChip } from '../glass/GlassChip';
import { GlassSurface } from '../glass/GlassSurface';
import { SandboxQuickOpticsButtons } from './SandboxQuickOpticsButtons';
import { wbTintColor } from '../../utils/photo/exposureAdvice';
import { planTimelapse } from '../../utils/photo/timelapsePlan';
import { hasViewfinderOpticsOverlay, ViewfinderOpticsOverlay, ZoneSystemBar } from '../AstroCamera/ViewfinderOpticsOverlay';
import { overlayStyles } from './SkyScreen.styles';
import { useLayoutMode } from '../../hooks/useLayoutMode';
import type { C9 } from './skyScreenSheet';

function isSamePickedTarget(a: PickedTarget | null, b: PickedTarget | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'building' && b.kind === 'building') {
    const ba = a.building;
    const bb = b.building;
    if (ba && bb) {
      const sameHeight = Math.abs(ba.heightM - bb.heightM) < 0.25 && Math.abs(ba.baseElevM - bb.baseElevM) < 0.5;
      const distTop = Math.hypot(ba.topPoint.eastM - bb.topPoint.eastM, ba.topPoint.southM - bb.topPoint.southM);
      if (sameHeight && distTop < 3) return true;
    }
    return Math.hypot(a.eastM - b.eastM, a.southM - b.southM) < 4;
  }
  const dAz = Math.abs((((a.azDeg - b.azDeg) + 540) % 360) - 180);
  const dEl = Math.abs(a.elDeg - b.elDeg);
  return Math.hypot(dAz, dEl) < 1.8;
}

export function SkySceneLayer({ k }: { k: C9 }) {
  const { sceneRef, setAscended, spaceModeRef, setSpaceMode, simObj, currentTime, sunAltitude, sunAzimuth, prediction, location, interpolatedWeather, layers, sceneSkySettings, expertMode, teleX, setTeleX, handlePinchZoomState, triggerMinZoomFlash, eyeH, ascended, sandboxShootMode, sandboxExposure, sandboxExpoAdvice, sandboxShutterS, toyboxMode, isCameraOverlayActive, pendingSceneTargetRef, setPicked, setWebContextMenu, picked, trackingTarget, setTrackingTarget, timeline, timelineValid, isActive, isSliding, dockInset, sandboxWb , sheetOpen, sandboxSheetOpen, graphicsQuality } = k;
  return (
    <>
        <SkySceneHost
          key={graphicsQuality}
          ref={sceneRef}
          onAscendedChange={setAscended}
          onSpaceModeChange={(v: boolean) => { if (v !== spaceModeRef.current) { spaceModeRef.current = v; perfAction(v ? '카메라:우주 진입' : '카메라:우주 복귀'); } setSpaceMode(v); }}
          sim={simObj}
          currentTime={currentTime}
          sunAltitude={sunAltitude}
          sunAzimuth={sunAzimuth}
          prediction={prediction}
          location={location}
          interpolatedWeather={interpolatedWeather}
          theme={OVERLAY_THEME}
          layers={layers}
          skySettings={sceneSkySettings}
          telephotoX={teleX}
          onChangeTelephoto={setTeleX}
          onPinchZoomState={handlePinchZoomState}
          onZoomMinLimit={triggerMinZoomFlash}
          showLensInfo={expertMode}
          eyeHeightM={eyeH}
          onChangeEyeHeight={(m) => { k.userChangedEyeRef.current = true; k.setEyeH(m); }}
          exposureScale={
            expertMode && !ascended && sandboxShootMode === 'photo'
              ? Math.pow(
                  2,
                  sandboxExposure +
                    k.sandboxManualEv,
                )
              : 1
          }
          shutterS={
            expertMode && !ascended && sandboxShootMode === 'photo'
              ? (sandboxShutterS ?? sandboxExpoAdvice?.shutterS ?? null)
              : null
          }
          toyboxMode={expertMode && !ascended && !isCameraOverlayActive ? toyboxMode : null}
          pickEnabled={expertMode && !isCameraOverlayActive}
          onPickTarget={(t) => {
            pendingSceneTargetRef.current = null;
            k.setPickedDetailOpen(false);
            setPicked((prev) => (t && isSamePickedTarget(prev, t) ? null : t));
          }}
          onContextMenuPick={Platform.OS === 'web' && !isCameraOverlayActive ? (info) => setWebContextMenu(info) : undefined}
          pickedTarget={picked}
          previewTarget={Platform.OS === 'web' && !isCameraOverlayActive && !ascended ? (k.webContextMenu?.target ?? null) : null}
          pickQuickActions={
            Platform.OS !== 'web' && picked && !k.pickedDetailOpen && !isCameraOverlayActive && !ascended
              ? {
                  moveLabel: L3(k.language, '이동하기', 'Move here', 'ここへ移動'),
                  detailLabel: L3(k.language, '상세보기', 'Details', '詳細'),
                  onMove: () => {
                    const pt = targetPointOf(picked);
                    if (pt) {
                      k.setPickedDetailOpen(false);
                      k.glide.start({ latitude: pt.latitude, longitude: pt.longitude });
                    }
                  },
                  onDetail: () => k.setPickedDetailOpen(true),
                  onClear: () => {
                    pendingSceneTargetRef.current = null;
                    k.setPickedDetailOpen(false);
                    setPicked(null);
                  },
                }
              : null
          }
          trackingTarget={trackingTarget}
          onSelectTrackingTarget={setTrackingTarget}
          fullScreen={true}
          timeline={timelineValid ? timeline : null}
          isActive={isActive}
          isSliding={isSliding}
          disableGestures={isCameraOverlayActive}
          hideHudOverlay={isCameraOverlayActive || sheetOpen || sandboxSheetOpen}
          hideCompassBar
          topInset={HEADER_HEIGHT}
          bottomInset={dockInset}
          registerPrimary
        />

        {/* 샌드박스 수동 WB 미리보기 틴트 (노출 EV·ISO·셔터는 SkyScene3D exposureScale 로 직접 반영) */}
        {expertMode && !isCameraOverlayActive && !ascended && sandboxShootMode === 'photo' && (() => {
          const wbTint = wbTintColor(sandboxWb);
          if (!wbTint) return null;
          return (
            <View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, { backgroundColor: wbTint }]}
            />
          );
        })()}
    </>
  );
}

export function SkySandboxOverlays({ k }: { k: C9 }) {
  const { isDesktop } = useLayoutMode();
  const { expertMode, isCameraOverlayActive, ascended, picked, pickedDetailOpen, language, teleX, setTeleX, sandboxGearBag, setSandboxGearBag, toyboxMode, setToyboxMode, interpolatedWeather, graphicsQuality, sandboxLongExpUri, sandboxLongExpProgress, effectiveSandboxGearBag, sandboxOptics, sandboxLiveView, buildArHorizon, terrainData, eyeH, sunAzimuth, sunAltitude, sandboxWindLayers, sandboxSkyline, sandboxZoneHist, dockInset, sandboxLongExpBusy, sandboxShootMode, glassInk, glassLineRGB, panelC, sandboxGearBadge, wantPhotoLongExp, sandboxGearActive, setSandboxLongExpUri, setSandboxZoneHist, sandboxTlPreviewing, sandboxTlClock, stopSandboxTlPreview, sandboxTlPlan, currentTime, setCollapseNonce, startSandboxTlPreview , sheetOpen, sandboxSheetOpen } = k;
  return (
    <>
          {/* 샌드박스 좌측 상단 작은 원형 확장 버튼 (데스크탑은 인스펙터 광학 탭으로 통합되어 숨김) */}
          {!isDesktop && expertMode && !isCameraOverlayActive && !ascended && !sheetOpen && !sandboxSheetOpen && !(picked && pickedDetailOpen) && (
            <SandboxQuickOpticsButtons
              language={language}
              top={HEADER_HEIGHT + 38}
              left={12}
              teleX={teleX}
              onChangeTeleX={setTeleX}
              gearBag={sandboxGearBag}
              onChangeGearBag={setSandboxGearBag}
              lensControls={k.sandboxLensControls}
              toyboxMode={toyboxMode}
              onChangeToyboxMode={setToyboxMode}
              sunAltitude={sunAltitude}
              weatherObs={interpolatedWeather?.[0] ?? null}
              isLowSpec={graphicsQuality === 'low'}
            />
          )}

          {/* 샌드박스 천체 장노출 / 광학 렌즈·필터 3D 미리보기 (스텝 누적 중에는 아래 3D 캔버스의 실시간 누적 화면을 직접 노출) */}
          {expertMode && !isCameraOverlayActive && sandboxLongExpUri && !sandboxLongExpProgress && (
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <Image
                source={{ uri: sandboxLongExpUri }}
                style={StyleSheet.absoluteFill}
                resizeMode="cover"
                fadeDuration={120}
              />
            </View>
          )}

          {/* 샌드박스 라이브 뷰파인더 광학 가이드 오버레이 — 실제 광학 가이드가 켜진 경우에만 마운트·지평선 계산 */}
          {expertMode && !isCameraOverlayActive && !ascended && hasViewfinderOpticsOverlay(effectiveSandboxGearBag) && (
            <ViewfinderOpticsOverlay
              width={Dimensions.get('window').width}
              height={Dimensions.get('window').height}
              gear={effectiveSandboxGearBag}
              optics={sandboxOptics}
              attitude={{ yawDeg: sandboxLiveView.az, pitchDeg: sandboxLiveView.el, rollDeg: sandboxLiveView.roll }}
              horizon={buildArHorizon()}
              elev={null}
              eyeElevM={(Number(terrainData?.observerElevation) || 35) + eyeH}
              sunAzDeg={sunAzimuth}
              sunAltDeg={sunAltitude}
              windLayers={sandboxWindLayers}
              refinedSkyline={sandboxSkyline}
              hideAnamorphicBars={Boolean(sandboxLongExpUri && !sandboxLongExpProgress)}
              language={language}
            />
          )}

          {/* Zone System 흑백 모드 활성 시 11단계 Zone 0~X 분포 막대 */}
          {expertMode && !isCameraOverlayActive && !ascended && sandboxGearBag.filmBack === 'monoZone' && sandboxZoneHist && sandboxLongExpUri && (
            <View
              pointerEvents="none"
              style={{ position: 'absolute', left: 16, right: 16, bottom: dockInset + 104, zIndex: 24 }}
            >
              <ZoneSystemBar histogram={sandboxZoneHist} language={language} />
            </View>
          )}

          {/* 샌드박스 천체/광학 자동 합성 상태 & 타임랩스 메인화면 재생 컨트롤 (상단 광학 레일·객체 상세와 겹치지 않게 하단 우측 배치) */}
          {expertMode && !isCameraOverlayActive && (sandboxLongExpBusy || sandboxLongExpUri || sandboxShootMode === 'timelapse') && (
            <View style={[overlayStyles.opticsBannerWrap, { bottom: dockInset + 16 }, ascended && { left: 16, right: 16, alignItems: 'center' }]} pointerEvents="box-none">
              <GlassSurface style={overlayStyles.previewBanner}>
                {sandboxLongExpBusy ? (
                  sandboxLongExpProgress ? (
                    <View style={{ minWidth: 168, gap: 5, paddingVertical: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                        <Text style={[overlayStyles.previewBannerText, { color: glassInk.text }]}>
                          {L3(
                            language,
                            `장노출 합성 중 ${sandboxLongExpProgress.step} / ${sandboxLongExpProgress.total}장`,
                            `Stacking ${sandboxLongExpProgress.step} / ${sandboxLongExpProgress.total}`,
                            `長露光合成中 ${sandboxLongExpProgress.step} / ${sandboxLongExpProgress.total}枚`,
                          )}
                        </Text>
                        <Text style={[overlayStyles.previewBannerText, { color: glassInk.text, opacity: 0.8 }]}>
                          {`${Math.round((sandboxLongExpProgress.step / Math.max(1, sandboxLongExpProgress.total)) * 100)}%`}
                        </Text>
                      </View>
                      <DotProgressBar
                        progress={sandboxLongExpProgress.step / Math.max(1, sandboxLongExpProgress.total)}
                        fillColor={sandboxShootMode === 'astro' ? panelC.moon : glassInk.accent}
                        trackColor={`rgba(${glassLineRGB},0.22)`}
                        dotSize={3}
                        gap={2}
                        rows={2}
                      />
                    </View>
                  ) : (
                    <>
                      <DotSpinner size={14} color={sandboxShootMode === 'astro' ? panelC.moon : glassInk.accent} />
                      <Text style={[overlayStyles.previewBannerText, { flexShrink: 1, color: glassInk.text }]} numberOfLines={1}>
                        {L3(language, `광학 렌즈·필터 시뮬레이션 중… (${sandboxGearBadge})`, `Simulating optics… (${sandboxGearBadge})`, `光学シミュレーション中… (${sandboxGearBadge})`)}
                      </Text>
                    </>
                  )
                ) : sandboxLongExpUri ? (
                  <>
                    <Text style={[overlayStyles.previewBannerText, { flexShrink: 1, color: glassInk.text }]} numberOfLines={1}>
                      {sandboxShootMode === 'astro' || (wantPhotoLongExp && !sandboxGearActive)
                        ? L3(language, '장노출 합성 결과', 'Long-exposure preview', '長露光プレビュー')
                        : `${L3(language, '광학 시뮬레이션', 'Optical preview', '光学プレビュー')}${sandboxGearBadge ? ` · ${sandboxGearBadge}` : ''}`}
                    </Text>
                    <GlassChip
                      label={L3(language, '해제', 'Clear', '解除')}
                      onPress={() => {
                        setSandboxLongExpUri(null);
                        setSandboxZoneHist(null);
                      }}
                    />
                  </>
                ) : sandboxTlPreviewing ? (
                  <>
                    <Text style={[overlayStyles.previewBannerText, { color: glassInk.text }]}>
                      {`${L3(language, '타임랩스 재생 중', 'Playing timelapse', 'タイムラプス再生中')} · ${sandboxTlClock}`}
                    </Text>
                    <GlassChip
                      label={L3(language, '멈추기', 'Stop', '停止')}
                      icon={<Square size={11} color={glassInk.text} fill={glassInk.text} />}
                      onPress={stopSandboxTlPreview}
                    />
                  </>
                ) : (
                  <GlassChip
                    testID="sb-tl-play"
                    label={L3(language, '재생하기', 'Play', '再生する')}
                    icon={<Play size={12} color={glassInk.text} fill={glassInk.text} />}
                    active
                    onPress={() => {
                      const plan = sandboxTlPlan ?? planTimelapse({ totalMin: 60, videoSec: 10, fps: 30, kind: 'plain', stackSize: 1 });
                      const startMs = currentTime.getTime();
                      const endMs = startMs + plan.totalMin * 60000;
                      setCollapseNonce(n => n + 1);
                      startSandboxTlPreview(plan, startMs, endMs);
                    }}
                  />
                )}
              </GlassSurface>
            </View>
          )}

    </>
  );
}
