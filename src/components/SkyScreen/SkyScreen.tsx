import { perfAction } from '../../utils/perf/appPerf';
import React from 'react';
import { StyleSheet, View, Text, ActivityIndicator, Image, Dimensions } from 'react-native';
import { SlidersVertical, CloudOff, RefreshCw, Play, Square } from 'lucide-react-native';
import { SkyScene3D } from '../SkyScene3D/SkyScene3D';
import { LayerControlModal } from '../SunsetSimulation/LayerControlModal';
import { HEADER_HEIGHT } from '../../utils/ui/headerLayout';
import { useCelestialStore } from '../../store/useCelestialStore';
import { DevTuningPanel } from './DevTuningPanel';
import { loadingStageLabel } from '../../utils/perf/loadingProgress';
import { moonSemidiameterDeg } from '../../utils/astronomy/moonPosition';
import { t, L3 } from '../../utils/ui/i18n';
import { color, color as DARK } from '../../theme/tokens';
import { OVERLAY_THEME } from '../../theme/useTheme';
import { PressScale, OverlayButton, Reveal } from '../ui';
import { distanceM } from '../../utils/terrain/geoMove';
import { SkyFrame, LiveReadout } from './SkyFrame';
import { GlassChip } from '../glass/GlassChip';
import { GlassSurface } from '../glass/GlassSurface';
import { SandboxMasterDial } from '../glass/SandboxMasterDial';
import { SandboxQuickOpticsButtons } from './SandboxQuickOpticsButtons';
import { SceneSheet } from './SceneSheet';
import { SpaceLayersPanel } from './SpaceLayersPanel';
import { targetPointOf } from '../../utils/terrain/pickedTarget';
import { MoveStick } from './SandboxDials';
import { SimWeatherStrip } from './SimWeatherStrip';
import { ObjectInfoPanel } from './ObjectInfoPanel';
import { snapBuildingTarget } from '../../utils/terrain/demPick';
import { computeManualEvOffset, wbTintColor } from '../../utils/photo/exposureAdvice';
import { planTimelapse } from '../../utils/photo/timelapsePlan';
import { VirtualCameraBagModal } from '../AstroCamera/VirtualCameraBagModal';
import { ViewfinderOpticsOverlay, ZoneSystemBar } from '../AstroCamera/ViewfinderOpticsOverlay';
import { overlayStyles } from './SkyScreen.styles';
import { useSkyHead, useSkyData } from './skyScreenData';
import { useSkyTime } from './skyScreenTime';
import { useSkyScene } from './skyScreenScene';
import { useSkyStudioA, useSkyStudioB, useSkyStudioC } from './skyScreenStudio';
import { useSkyForecast, useSkySheet } from './skyScreenSheet';
import { ALIGN_VIEW_OFFSET_Y, SIM_HIDDEN_PARAMS, type C0, type SkyScreenProps } from './skyScreenShared';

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
  const { sceneRef, styles, expertMode, setExpertMode, teleX, setTeleX, eyeH, setEyeH, userChangedEyeRef, homeCoords, picked, setPicked, pickedDetailOpen, location, language, isLayerModalVisible, setLayerModalVisible, trackingTarget, setTrackingTarget, layers, setSkyLayers, skySettings, setSkySettings, latitude, longitude, terrainData, sunAltitude, sunAzimuth, moonPos, moonAltitude, moonAzimuth, isWeatherLoading, weatherError, loading, bgWorkText, showBgPill, simObj, tz, isSliding, sandboxShootMode, usingFallbackSky, loadWeather, handleBarPick, handleBarSlidingStart, ascended, setAscended, spaceMode, setSpaceMode, spaceModeRef, handleBarSlidingComplete, isDevPanelOpen, setDevPanelOpen, alignedViewRef, alignedBodyRef, farStatus, glide, savedScenes, seenHints, markHintSeen, restoreSampleScenes, sceneSheetOpen, setSceneSheetOpen, pendingSceneTargetRef, readScene, aimHere, sandboxExposure, setSandboxExposure, sandboxIso, setSandboxIso, sandboxShutterS, setSandboxShutterS, sceneSkySettings, sandboxWb, sandboxGearBag, setSandboxGearBag, sandboxGearBagOpen, setSandboxGearBagOpen, sandboxZoneHist, setSandboxZoneHist, sandboxSkyline, sandboxLiveView, graphicsQuality, effectiveSandboxGearBag, sandboxGearActive, sandboxGearBadge, sandboxTlPlan, collapseNonce, setCollapseNonce, sandboxLongExpUri, setSandboxLongExpUri, sandboxLongExpBusy, sandboxLongExpProgress, sandboxTlPreviewing, sandboxTlClock, stopSandboxTlPreview, startSandboxTlPreview, interpolatedWeather, buildArHorizon, sandboxWindLayers, sandboxOptics, sandboxExpoAdvice, wantPhotoLongExp, setSandboxSheetOpen, shootScene, saveScene, openScene, loadFarBuildings, timeline, timelineValid, prediction, isSunriseSide, scoreGraph, sheetOpen, setSheetOpen, sunsetText, learnAt, cloudCaption, panelC, glassInk, glassLineRGB, goNow, sheetContent, shutterMoveDriver, dockInset, setDockInset, frameGetView, frameSandbox } = c9;

  return (
    <View style={styles.container}>
      {/* ── 3D 돔: 화면을 꽉 채웁니다 ───────────────────────────────────── */}
      {/* 무대 — 씬은 아래에서 PEEK_HEIGHT 만큼 비켜 고정, 시트는 그 위로 떠서 올라옵니다(찌그러짐 없음). */}
      <View style={styles.stage}>
      <View style={styles.sceneWrapper}>
        <SkyScene3D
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
          telephotoX={expertMode ? teleX : 1}
          onChangeTelephoto={setTeleX}
          showLensInfo={expertMode}
          eyeHeightM={eyeH}
          exposureScale={
            expertMode && !ascended && sandboxShootMode === 'photo'
              ? Math.pow(2, sandboxExposure + computeManualEvOffset(sandboxExpoAdvice, sandboxIso, sandboxShutterS))
              : 1
          }
          shutterS={
            expertMode && !ascended && sandboxShootMode === 'photo'
              ? (sandboxShutterS ?? sandboxExpoAdvice?.shutterS ?? null)
              : null
          }
          pickEnabled={expertMode && !isCameraOverlayActive}
          onPickTarget={(t) => { pendingSceneTargetRef.current = null; setPicked(t); }}
          pickedTarget={picked}
          trackingTarget={trackingTarget}
          onSelectTrackingTarget={setTrackingTarget}
          fullScreen={true}
          timeline={timelineValid ? timeline : null}
          isActive={isActive}
          isSliding={isSliding}
          disableGestures={isCameraOverlayActive}
          hideHudOverlay={isCameraOverlayActive}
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

          {/* 샌드박스 좌측 상단 작은 원형 확장 버튼 (현재 설정값 줄 아래: 효과렌즈 · 필터 · 필름 빠른 선택 — 일반/천체/타임랩스 공통) */}
          {expertMode && !isCameraOverlayActive && !ascended && (
            <SandboxQuickOpticsButtons
              language={language}
              top={HEADER_HEIGHT + 38}
              left={12}
              teleX={teleX}
              onChangeTeleX={setTeleX}
              gearBag={sandboxGearBag}
              onChangeGearBag={setSandboxGearBag}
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

          {/* 샌드박스 라이브 뷰파인더 광학 가이드 오버레이 (일반/천체/타임랩스 공통) */}
          {expertMode && !isCameraOverlayActive && !ascended && (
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

          {/* 샌드박스 천체/광학 자동 합성 상태 & 타임랩스 메인화면 재생 컨트롤 */}
          {expertMode && !isCameraOverlayActive && (sandboxLongExpBusy || sandboxLongExpUri || sandboxShootMode === 'timelapse') && (
            <View style={overlayStyles.previewBannerWrap} pointerEvents="box-none">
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
                      <View
                        style={{
                          height: 4,
                          borderRadius: 2,
                          backgroundColor: `rgba(${glassLineRGB},0.16)`,
                          overflow: 'hidden',
                        }}
                      >
                        <View
                          style={{
                            height: '100%',
                            width: `${Math.min(100, Math.max(4, Math.round((sandboxLongExpProgress.step / Math.max(1, sandboxLongExpProgress.total)) * 100)))}%`,
                            borderRadius: 2,
                            backgroundColor: sandboxShootMode === 'astro' ? panelC.moon : glassInk.accent,
                          }}
                        />
                      </View>
                    </View>
                  ) : (
                    <>
                      <ActivityIndicator size="small" color={sandboxShootMode === 'astro' ? panelC.moon : glassInk.accent} />
                      <Text style={[overlayStyles.previewBannerText, { color: glassInk.text }]}>
                        {L3(language, `광학 렌즈·필터 시뮬레이션 중… (${sandboxGearBadge})`, `Simulating optics… (${sandboxGearBadge})`, `光学シミュレーション中… (${sandboxGearBadge})`)}
                      </Text>
                    </>
                  )
                ) : sandboxLongExpUri ? (
                  <>
                    <Text style={[overlayStyles.previewBannerText, { color: glassInk.text }]}>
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

          {/* 고른 대상 상세 정보 (전문가 모드, 헤더 배지를 탭해 펼침) */}
          {!isCameraOverlayActive && expertMode && !ascended && picked && pickedDetailOpen && (
            <View style={overlayStyles.objectPanelTop} pointerEvents="box-none">
              <ObjectInfoPanel
                language={language}
                target={picked}
                sun={{ azDeg: sunAzimuth, altDeg: sunAltitude }}
                moon={{ azDeg: moonAzimuth, altDeg: moonAltitude }}
                moonDiskDeg={2 * moonSemidiameterDeg(moonPos.distance)}
                onCalc={() => learnAt(currentTime, isSunriseSide ? 'sunrise' : 'sunset', 'why', 'score')}
                observer={{ latitude, longitude, fromMs: currentTime.getTime() }}
                getSkyline={() => sceneRef.current?.getSkyline?.() ?? null}
                onAlign={(hit) => {
                  // 그 시각으로 가서 시선을 대상에 맞춥니다. 화각은 원반이 보일 만큼 좁히고, 시야 중심은 위로 올려
                  // (패널이 아래쪽을 덮으므로) 대상과 그 곁의 해·달이 패널 위에 보이게 합니다.
                  setCurrentTime(new Date(hit.timeMs));
                  alignedViewRef.current = true;
                  alignedBodyRef.current = hit.body;
                  sceneRef.current?.setCameraView?.(picked.azDeg, picked.elDeg, 14, { centerOffsetYFrac: ALIGN_VIEW_OFFSET_Y });
                }}
                onSnap={(top) => setPicked(p => (p ? snapBuildingTarget(p, top) : p))}
                onGo={() => {
                  const pt = targetPointOf(picked);
                  if (pt) glide.start({ latitude: pt.latitude, longitude: pt.longitude });
                }}
                onClear={() => { pendingSceneTargetRef.current = null; setPicked(null); }}
              />
            </View>
          )}

          <SceneSheet
            visible={sceneSheetOpen}
            language={language}
            scenes={savedScenes}
            draft={sceneSheetOpen ? readScene('') : null}
            nowMs={Date.now()}
            tzHours={tz}
            onSave={saveScene}
            onOpen={openScene}
            onRename={(id, n) => useCelestialStore.getState().renameSavedScene(id, n)}
            onRemove={(id) => useCelestialStore.getState().removeSavedScene(id)}
            onRestoreSamples={restoreSampleScenes}
            onClose={() => setSceneSheetOpen(false)}
          />

          {/* 맥락 기반 1회성 핵심 기능 발견 힌트 배너 (샌드박스 건물 피킹 · 해/달 걸기 · 우주 모드) */}
          {!isCameraOverlayActive && !ascended && !picked && !weatherError && !isWeatherLoading && (
            expertMode && !seenHints?.sandboxPick ? (
              <View style={overlayStyles.previewBannerWrap} pointerEvents="box-none">
                <GlassSurface style={overlayStyles.previewBanner}>
                  <Text style={[overlayStyles.previewBannerText, { flexShrink: 1, color: glassInk.text }]} numberOfLines={2}>
                    {L3(language, '건물·능선을 탭해 해·달을 걸거나 두 손가락 축소로 우주까지 나가 보세요', 'Tap a building/ridge to align Sun/Moon, or pinch out to space', '建物・稜線をタップして太陽・月を重ねるか、ピンチアウトで宇宙へ')}
                  </Text>
                  <GlassChip
                    label={L3(language, '추천 장면', 'Samples', 'サンプル')}
                    active
                    onPress={() => {
                      markHintSeen('sandboxPick');
                      setSceneSheetOpen(true);
                    }}
                  />
                  <GlassChip
                    label="✕"
                    onPress={() => markHintSeen('sandboxPick')}
                  />
                </GlassSurface>
              </View>
            ) : !expertMode && !seenHints?.spaceZoom ? (
              <View style={overlayStyles.previewBannerWrap} pointerEvents="box-none">
                <GlassSurface style={overlayStyles.previewBanner}>
                  <Text style={[overlayStyles.previewBannerText, { flexShrink: 1, color: glassInk.text }]} numberOfLines={2}>
                    {L3(language, '두 손가락으로 화면을 축소하면 지도·우주로 나갑니다', 'Pinch out to zoom out to map & space', '2本指で縮小すると地図・宇宙へ出ます')}
                  </Text>
                  <GlassChip
                    label="✕"
                    onPress={() => markHintSeen('spaceZoom')}
                  />
                </GlassSurface>
              </View>
            ) : null
          )}

          {/* 개발자 튜닝 패널이 켜졌을 때만 닫기 버튼 표시 (지도·레이어 버튼은 AppHeader 상단 줄로 통합) */}
          {!isCameraOverlayActive && isDevPanelOpen && (
            <View style={overlayStyles.sceneOverlayButtons}>
              <OverlayButton active onPress={() => setDevPanelOpen(false)}>
                <SlidersVertical size={14} color={DARK.accent} />
              </OverlayButton>
            </View>
          )}

          {/* 2026-11-18 예보 대신 맑은 하늘 대체 자료(요청 한도 429 등)를 쓰는 중 — 예전에는 아무 표시 없이 구름 0 % 로 그려
              실제로 구름이 많은 날도 맑게 보였음(사용자 보고, 서울 11/19 일출). 알리고 뒤에서 다시 받습니다. */}
          {!weatherError && !isWeatherLoading && usingFallbackSky && (
            <View style={[overlayStyles.buildBanner, overlayStyles.bannerTop]} pointerEvents="none">
              <Text style={overlayStyles.buildLabel} numberOfLines={1}>
                {L3(language, '구름 예보를 받지 못해 맑은 하늘로 보여 주는 중', 'No cloud forecast yet — showing a clear sky', '雲予報を取得できず晴天で表示中')}
              </Text>
              <Text style={overlayStyles.buildHint} numberOfLines={1}>
                {L3(language, '예보 서버 요청 한도에 걸렸어요. 잠시 뒤 자동으로 다시 받아요', 'Forecast server rate limit — retrying automatically', '予報サーバーの制限中です。自動で再取得します')}
              </Text>
            </View>
          )}

          {/* 날씨·하늘 연산 진행 배너 (터치 통과): 초기 장면 빌드 때만 크게 표시, 이후 백그라운드 작업은 아래 작은 pill 로 표시 */}
          {!weatherError && loading.busy && (!loading.startupDone || !loading.vol.summary) && (
            <View style={[overlayStyles.buildBanner, overlayStyles.bannerTop]} pointerEvents="none">
              <Text style={overlayStyles.buildLabel} numberOfLines={1}>
                {L3(language, `하늘 준비 중 · ${Math.round(loading.pct * 100)}%`, `Preparing the sky · ${Math.round(loading.pct * 100)}%`, `空を準備中 · ${Math.round(loading.pct * 100)}%`)}
              </Text>
              <View style={overlayStyles.progressTrack}>
                <View style={[overlayStyles.progressFill, { width: `${Math.round(loading.pct * 100)}%` }]} />
              </View>
              <Text style={overlayStyles.buildHint} numberOfLines={1}>{loadingStageLabel(loading.stage, language, loading.vol.prewarm)}</Text>
            </View>
          )}

          {/* 백그라운드 작업 표시 pill (Option A): 300ms 이상 이어지는 후속 계산(날씨/구름/프리워밍/우주 지도)을 조용히 알림 */}
          {!isCameraOverlayActive && showBgPill && bgWorkText && (
            <View style={overlayStyles.bgStatusPillWrap} pointerEvents="none">
              <View style={overlayStyles.bgStatusPill}>
                <ActivityIndicator size="small" color={color.text} style={overlayStyles.bgStatusSpinner} />
                <Text style={overlayStyles.bgStatusText} numberOfLines={1}>{bgWorkText}</Text>
              </View>
            </View>
          )}

          {/* 날씨 수신 실패 배너 및 재시도 버튼 */}
          {weatherError && (
            <Reveal style={[overlayStyles.weatherErrorBanner, overlayStyles.bannerTop]}>
              <View style={overlayStyles.weatherErrorHeader}>
                <CloudOff size={15} color="#F87171" />
                <View style={{ flex: 1, marginLeft: 8 }}>
                  <Text style={overlayStyles.weatherErrorTitle}>
                    {t('weatherLoadFailed', language)}
                  </Text>
                  <Text style={overlayStyles.weatherErrorDesc} numberOfLines={1}>
                    {weatherError}
                  </Text>
                </View>
                <PressScale
                  style={overlayStyles.weatherRetryButton}
                  onPress={() => loadWeather(true)}
                  disabled={isWeatherLoading}
                  activeOpacity={0.7}
                >
                  {isWeatherLoading ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <View style={overlayStyles.weatherRetryContent}>
                      <RefreshCw size={11} color="#FFFFFF" style={{ marginRight: 4 }} />
                      <Text style={overlayStyles.weatherRetryText}>
                        {t('retry', language)}
                      </Text>
                    </View>
                  )}
                </PressScale>
              </View>
            </Reveal>
          )}

          {/* 샌드박스 상시 오버레이: stage 안에 두어 SkyFrame 설정 시트/배경막 아래에 놓이도록 배치 (높이·줌은 하단 통합 다이얼로 이동) */}
          {!isCameraOverlayActive && expertMode && !ascended && (
            <View style={[overlayStyles.floatingJoystick, { bottom: dockInset + 12 }]}>
              <MoveStick
                language={language}
                size={88}
                relative
                onStick={shutterMoveDriver.onStick}
                onNudge={shutterMoveDriver.nudge}
              />
            </View>
          )}
        </View>

      </View>

      {/* ── 새 화면 틀(실험): 시간 자 · 칩 · 셔터 · 모드 줄이 한 막대에 ─────────── */}
      {!isCameraOverlayActive && (
        <SkyFrame
          language={language}
          tz={tz}
          nowMs={Date.now()}
          timeMs={currentTime.getTime()}
          onSlideStart={handleBarSlidingStart}
          onPick={(ms, kind) => handleBarPick(new Date(ms), { scrub: kind })}
          onSlideEnd={handleBarSlidingComplete}
          showNow={
            isTimeMachineEnabled
            || Math.abs(currentTime.getTime() - Date.now()) > 60_000
            || (homeCoords != null && distanceM(homeCoords, { latitude, longitude }) > 20)
          }
          live={
            !expertMode
            && !isTimeMachineEnabled
            && Math.abs(currentTime.getTime() - Date.now()) <= 60_000
          }
          onNow={goNow}
          sunsetMs={events?.sunset ? events.sunset.getTime() : null}
          sunsetLabel={`${L3(language, '일몰', 'Sunset', '日没')} ${sunsetText}`}
          scoreSamples={scoreGraph ? scoreGraph.points : null}
          mode={expertMode ? 'sandbox' : 'simulation'}
          onSwitch={(sw) => {
            if (sw.mode === 'data') { onOpenData?.(); return; }
            if (sw.mode === 'simulation' || sw.mode === 'sandbox') { setExpertMode(sw.mode === 'sandbox'); return; }
            // 모드 줄로 카메라에 들어가면 방향 · 세팅을 고정하지 않습니다(촬영 버튼을 누를 때만 고정).
            useCelestialStore.getState().setCameraScene(null);
            useCelestialStore.getState().setCameraHandoff(null);
            onCameraPress?.();
          }}
          getView={frameGetView}
          readout={<LiveReadout language={language} getView={() => { const v = sceneRef.current?.getRenderState?.()?.view; return v ? { az: v.az, el: v.el, fov: v.fov } : null; }} />}
          simBody={sheetOpen && spaceMode ? (
            <SpaceLayersPanel language={language} />
          ) : sheetOpen ? (
            <>
              {cloudCaption ? (
                <View style={{ alignItems: 'flex-start' }}>
                  <GlassChip label={cloudCaption} onPress={() => learnAt(currentTime, isSunriseSide ? 'sunrise' : 'sunset', 'why', 'cloud')} accessibilityLabel={`${cloudCaption} — ${L3(language, '구름 모양 계산 과정 보기', 'See how the cloud shapes are decided', '雲の形の計算過程を見る')}`} />
                </View>
              ) : null}
              {sheetContent}
            </>
          ) : null}
          sandbox={frameSandbox}
          sandboxOverride={spaceMode ? <SpaceLayersPanel language={language} /> : undefined}
          collapseNonce={collapseNonce}
          onDockHeight={setDockInset}
          onShoot={() => { if (readScene('')) shootScene(); else onCameraPress?.(); }}
          onSaveScene={() => setSceneSheetOpen(true)}
          onAimHere={aimHere}
          onOpenCalendar={onOpenDatePicker}
          onSimBodyOpenChange={setSheetOpen}
          onSandboxSheetOpenChange={setSandboxSheetOpen}
          customRuler={
            <SandboxMasterDial
              language={language}
              timeMs={currentTime.getTime()}
              tz={tz}
              nowMs={Date.now()}
              live={
                !expertMode
                && !isTimeMachineEnabled
                && Math.abs(currentTime.getTime() - Date.now()) <= 60_000
              }
              onOpenCalendar={onOpenDatePicker}
              onNow={goNow}
              paramTrailing={expertMode ? undefined : <SimWeatherStrip language={language} obs={interpolatedWeather?.[0]} />}
              onTimeDragStart={() => handleBarSlidingStart('time')}
              onTimeChange={(ms) => handleBarPick(new Date(ms), { scrub: 'time' })}
              onTimeCommit={() => handleBarSlidingComplete('time')}
              onDateDragStart={() => handleBarSlidingStart('date')}
              onDatePreview={(ms) => handleBarPick(new Date(ms), { scrub: 'date' })}
              onDateCommit={() => handleBarSlidingComplete('date')}
              sunriseMs={events?.sunrise ? events.sunrise.getTime() : null}
              sunriseLabel={`${L3(language, '일출', 'Sunrise', '日の出')} ${events?.sunrise ? `${String(events.sunrise.getHours()).padStart(2, '0')}:${String(events.sunrise.getMinutes()).padStart(2, '0')}` : '--:--'}`}
              sunsetMs={events?.sunset ? events.sunset.getTime() : null}
              sunsetLabel={`${L3(language, '일몰', 'Sunset', '日没')} ${sunsetText}`}
              scoreSamples={scoreGraph ? scoreGraph.points : null}
              exposure={sandboxExposure}
              onExposureChange={setSandboxExposure}
              zoomX={teleX}
              onZoomChange={setTeleX}
              eyeHeightM={eyeH}
              onEyeHeightChange={(h) => { userChangedEyeRef.current = true; setEyeH(h); }}
              manualIso={sandboxIso}
              onIsoChange={setSandboxIso}
              manualShutterS={sandboxShutterS}
              onShutterChange={setSandboxShutterS}
              expoAdvice={sandboxExpoAdvice}
              shutterDisabled={sandboxShootMode !== 'photo'}
              hiddenParams={expertMode ? undefined : SIM_HIDDEN_PARAMS}
              initialParam="time"
              autoResetToTimeMs={5000}
            />
          }
          />
        )}

      <DevTuningPanel visible={isDevPanelOpen} onClose={() => setDevPanelOpen(false)} />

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
        far={expertMode ? { status: farStatus, onLoad: loadFarBuildings } : undefined}
        theme={theme}
      />
    </View>
  );
};
