/**
 * SunCameraLive.tsx — SunCamera 화면 조각: 무대 층(카메라 · 겹쳐보기 · 노출 틴트 · 손놀림 막) · 무대 위 스크림 · 보조 패널 · 카메라의 새 틀(막대).
 *
 * SunCamera.tsx 의 JSX 에서 **그대로** 옮긴 조각 컴포넌트(2026-12-09 분해). 값은 `k`(JK) 하나로 받습니다. 렌더 고정 시험: tools/audit/golden-sun-camera.js.
 */
import { StyleSheet, View, Text, Platform, ActivityIndicator, Pressable, Vibration } from 'react-native';
import { CameraView } from 'expo-camera';
import { apparentAltitude } from '../../utils/photo/arVision';
import { X, RotateCcw, Sun, Moon, Lock, Unlock, Layers, Compass, Timer } from '../ui/icons';
import { DotIcon } from '../glass/pixelIcons';
import { styles } from './SunCamera.styles';
import { useCelestialStore } from '../../store/useCelestialStore';
import { t, L3 } from '../../utils/ui/i18n';
import { PressScale } from '../ui';
import { color, space } from '../../theme/tokens';
import { SunPathOverlay } from '../SunPathOverlay';
import { AstroForecastBanner } from './AstroForecastBanner';
import { AstroSettingsPanel } from './AstroSettingsPanel';
import { DirectionGuideOverlay } from './DirectionGuideOverlay';
import { captureKeyFor } from '../../utils/ui/modeStrip';
import { TimelapsePanel, autoStackSize, kindLabel as timelapseKindLabel } from './TimelapsePanel';
import { clockLabel, planTimelapse, savedSoFar } from '../../utils/photo/timelapsePlan';
import { RunExtras } from './RunExtras';
import { TimelapseRunCard } from './TimelapseRunCard';
import { GlassSurface } from '../glass/GlassSurface';
import { sceneSummary } from '../../utils/scene/savedScenes';
import { CameraFrame } from './CameraFrame';
import { SandboxMasterDial } from '../glass/SandboxMasterDial';
import { RING } from '../../theme/glassTokens';
import { ViewfinderOpticsOverlay } from './ViewfinderOpticsOverlay';
import { Scrim } from '../glass/Scrim';
import { GlassChip } from '../glass/GlassChip';
import { TEXT } from '../../theme/glassTokens';
import { EclipseCard } from './EclipseCard';
import { ArCalibrationOverlay } from './ArCalibrationOverlay';
import { CAMERA_STRIP_MODES, CAMERA_STRIP_MODES_EVENT, CAM_PHOTO_HIDDEN, CAM_SPECIAL_HIDDEN } from './SunCameraShared';
import type { JK } from './SunCameraViewTypes';

export function SunCameraStageLayers({ k }: { k: JK }) {
  const { viewMode, astroNightPhase, astroResult, previewUri, nativePhotoBusy, cameraRef, cameraFacing, cameraViewZoom, activeLensId, setIosLenses, selectedLensId, setSelectedLensId, effectivePreviewExposure, cameraTab, manualWbTint, stagePanResponder, W, stageLayoutH, optics, overlayAttitude, sunDayPathPts, sunPos, language, markerEvent, hhmmAt, dockInset, RULER_FROM_BOTTOM, gearBag, horizonRef, terrainSamplerRef, cameraSimState, camWindLayers, timeShiftAnchor, liveAnchorMatch, frozenView } = k;
  return (
    <>
              {viewMode !== 'sim' && astroNightPhase === null && !astroResult && !previewUri && !nativePhotoBusy && (
                <View style={[StyleSheet.absoluteFill, viewMode === 'blend' && { opacity: 0.45 }]} pointerEvents="none">
                  <CameraView
                    ref={cameraRef}
                    style={StyleSheet.absoluteFill}
                    facing={cameraFacing}
                    zoom={cameraViewZoom}
                    selectedLens={Platform.OS === 'ios' && activeLensId ? activeLensId : undefined}
                    onAvailableLensesChanged={e => {
                      const list = e?.lenses ?? [];
                      setIosLenses(list);
                      if (list.length > 0 && !selectedLensId) {
                        setSelectedLensId(list.includes('builtInWideAngleCamera') ? 'builtInWideAngleCamera' : list[0]);
                      }
                    }}
                  />
                </View>
              )}
              {/* 소프트웨어 노출(밝기 부스트) 및 수동 WB 틴트 — 카메라/겹쳐보기 그림에만 */}
              {effectivePreviewExposure !== 0 && (
                <View
                  style={[
                    StyleSheet.absoluteFill,
                    {
                      backgroundColor:
                        effectivePreviewExposure < 0
                          ? `rgba(0, 0, 0, ${Math.abs(effectivePreviewExposure) * 0.7})`
                          : `rgba(255, 255, 255, ${effectivePreviewExposure * (cameraTab === 'astro' ? 0.28 : 0.4)})`,
                    },
                  ]}
                  pointerEvents="none"
                />
              )}
              {manualWbTint && viewMode !== 'sim' && (
                <View
                  style={[StyleSheet.absoluteFill, { backgroundColor: manualWbTint }]}
                  pointerEvents="none"
                />
              )}
              <View style={StyleSheet.absoluteFill} {...stagePanResponder.panHandlers} pointerEvents="auto" />
              {cameraFacing === 'back' && viewMode !== 'sim' && (
                <SunPathOverlay
                  width={W}
                  height={stageLayoutH}
                  optics={optics}
                  attitude={overlayAttitude}
                  path={sunDayPathPts}
                  sun={{ az: sunPos.azimuth, alt: apparentAltitude(sunPos.altitude) }}
                  sunLabel={`${L3(language, '태양', 'Sun', '太陽')} ${apparentAltitude(sunPos.altitude) >= 0 ? '+' : ''}${apparentAltitude(sunPos.altitude).toFixed(1)}°`}
                  event={markerEvent ? { az: markerEvent.az, label: `${t(markerEvent.type, language)} ${hhmmAt(markerEvent.at)}` } : null}
                  rulerY={stageLayoutH - dockInset - RULER_FROM_BOTTOM}
                />
              )}
              {cameraFacing === 'back' && viewMode !== 'sim' && (
                <ViewfinderOpticsOverlay
                  width={W}
                  height={stageLayoutH}
                  gear={gearBag}
                  optics={optics}
                  attitude={overlayAttitude}
                  horizon={horizonRef.current ?? terrainSamplerRef.current?.horizon ?? null}
                  elev={terrainSamplerRef.current?.elev ?? null}
                  eyeElevM={terrainSamplerRef.current?.eyeElevM ?? (Number(cameraSimState.terrain?.observerElevation) || 35)}
                  sunAzDeg={sunPos.azimuth}
                  sunAltDeg={sunPos.altitude}
                  windLayers={camWindLayers}
                  timeShiftAnchor={timeShiftAnchor?.anchor ?? null}
                  anchorMatch={liveAnchorMatch}
                  language={language}
                />
              )}

              {/* 폰 연동 vs 손가락 수동 조작 시각 구분 프레임 */}
              {viewMode !== 'camera' && (
                frozenView ? (
                  <View style={styles.manualFrameOverlay} pointerEvents="none">
                    <View style={[styles.cornerBracket, styles.cornerTL]} />
                    <View style={[styles.cornerBracket, styles.cornerTR]} />
                    <View style={[styles.cornerBracket, styles.cornerBL]} />
                    <View style={[styles.cornerBracket, styles.cornerBR]} />
                  </View>
                ) : (
                  <View style={styles.liveCrosshairWrap} pointerEvents="none">
                    <View style={styles.liveCrosshairH} />
                    <View style={styles.liveCrosshairV} />
                    <View style={styles.liveCrosshairDot} />
                  </View>
                )
              )}
    </>
  );
}

export function SunCameraStageHud({ k }: { k: JK }) {
  const { alignMenuOpen, TOP_INSET, viewMode, setAlignMenuOpen, handleVisionCalibrate, isVisionRunning, language, visionCalibratorRef, handleCalibrate, eclipseOn, eclipseEvent, tzHours, topInfoExpanded, cameraTab, optics, countdown, astroAnalysis, astroSettings, cameraScene, sceneFitLine, autoState, setAutoStartAt, autoStartAt, runScheduledCapture, setLockedTarget, timelapse, runPred, runActual, runBattery, setScreenOff, hasInterference, headingStatus, visionStatus, measuredHfov, lockedTarget, guideState, overlayAttitude, vibrationGuideOn, setVibrationGuideOn, W, stageLayoutH, dockInset, latitude, longitude, sunPos, moonPos, displayAz, displayEl, displayRoll, angularSpeedRef, handlePreviewDragYaw, handleRequestBlendForDrag, handleCommitArCalibration, arCalDoneRef } = k;
  return (
    <>
              {/* 무대 위 상단 스크림 및 보조 패널 (상단 줄 자체는 루트 단일 AppHeader 가 담당) */}
              <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
                <Scrim edge="top" height={180} />

                <View style={[styles.statusCol, { top: TOP_INSET + 38 + space.sm }]} pointerEvents="box-none">
                  {eclipseOn && eclipseEvent ? (
                    <EclipseCard event={eclipseEvent} language={language} tzHours={tzHours} />
                  ) : null}
                  {topInfoExpanded && viewMode !== 'camera' && (
                    <View style={styles.badge}>
                      <DotIcon Icon={Layers} size={12} color={cameraTab === 'astro' ? color.moon : color.accent} />
                      <Text style={[styles.badgeText, cameraTab === 'astro' && { color: color.moon }]}>
                        {L3(language, '카메라+3D 겹침', 'Camera + 3D Blend', 'カメラ+3D')}
                      </Text>
                      <Text style={styles.microText}>
                        {`FOV ${Math.round(optics.vFovDeg)}°`}
                      </Text>
                    </View>
                  )}

                  {topInfoExpanded && cameraTab === 'sunset' && countdown && (
                    <View style={styles.countdownInline}>
                      <View style={[styles.dot, { backgroundColor: color.sun }]} />
                      <Text style={styles.countdownInlineLabel}>{countdown.label}</Text>
                      <Text style={styles.countdownInlineVal}>{countdown.value}</Text>
                    </View>
                  )}

                  {topInfoExpanded && cameraTab === 'astro' && (
                    <AstroForecastBanner
                      analysis={astroAnalysis}
                      durationSec={astroSettings.durationSec}
                      language={language}
                    />
                  )}
                  {cameraScene && (
                    <View style={styles.banner} accessibilityRole="summary">
                      <Text style={styles.bannerText} numberOfLines={3}>
                        {`${L3(language, '장면', 'Scene', 'シーン')} · ${cameraScene.name} · ${sceneSummary(cameraScene, { nowMs: Date.now(), tzHours, lang: language })}${sceneFitLine ? `\n${sceneFitLine}` : ''}`}
                      </Text>
                      {autoState && autoState.kind !== 'far' && (
                        <Pressable
                          onPress={() => {
                            if (autoState.kind === 'wait') setAutoStartAt(autoStartAt == null ? cameraScene.timeMs : null);
                            else runScheduledCapture();
                          }}
                          accessibilityRole="button"
                          accessibilityState={{ selected: autoStartAt != null }}
                          accessibilityLabel={autoState.kind === 'wait' ? L3(language, '자동 촬영 예약 켜고 끄기', 'Toggle auto capture', '自動撮影予約の切替') : L3(language, '지금 촬영', 'Start now', '今すぐ開始')}
                          hitSlop={8}
                        >
                          <Text style={[styles.bannerText, { color: color.accent }]}>
                            {autoState.kind === 'wait'
                              ? `${autoStartAt != null ? L3(language, '예약됨', 'Scheduled', '予約中') : L3(language, '자동 촬영 예약', 'Schedule auto', '自動撮影予約')} ${autoState.text}`
                              : L3(language, '지금 시작', 'Start now', '今すぐ開始')}
                          </Text>
                        </Pressable>
                      )}
                      <Pressable
                        onPress={() => { Vibration.cancel(); setAutoStartAt(null); setLockedTarget(null); useCelestialStore.getState().setCameraScene(null); useCelestialStore.getState().setCameraHandoff(null); }}
                        accessibilityRole="button"
                        accessibilityLabel={L3(language, '장면 지우기', 'Clear scene', 'シーンを消す')}
                        hitSlop={8}
                      >
                        <X size={14} strokeWidth={RING.stroke} color={color.text} />
                      </Pressable>
                    </View>
                  )}
                  {timelapse.run && timelapse.progress && (
                    // 목업 12(유리 카드, 2026-11-21): 제목 · 시작 · 지금 · REC, 값 칸(찍은 장 · 남은 시간 · 앨범), 밝기 곡선 · 배터리 · 화면 끄고 계속, 마치기. 끝나거나 멈추면 REC 는 사라지고 결과 글이 보입니다.
                    <TimelapseRunCard
                      language={language}
                      title={`${L3(language, '타임랩스', 'Timelapse', 'タイムラプス')} · ${timelapseKindLabel(timelapse.run.plan.kind, language)}`}
                      subtitle={`${clockLabel(timelapse.run.startMs, tzHours)} ${L3(language, '시작', 'started', '開始')} · ${L3(language, '지금', 'now', '今')} ${clockLabel(Date.now(), tzHours)}`}
                      running={timelapse.run.running}
                      error={timelapse.run.error}
                      taken={timelapse.run.taken}
                      frames={timelapse.run.plan.frames}
                      remaining={`${Math.floor(timelapse.progress.remainingS / 60)}:${String(timelapse.progress.remainingS % 60).padStart(2, '0')}`}
                      saved={savedSoFar(timelapse.run.plan, timelapse.run.taken)}
                      onFinish={timelapse.stop}
                      onDismiss={timelapse.dismiss}
                    >
                      <RunExtras
                        language={language}
                        pred={runPred}
                        actual={runActual}
                        battery={runBattery}
                        running={timelapse.run.running}
                        onScreenOff={() => setScreenOff(true)}
                      />
                    </TimelapseRunCard>
                  )}
                  {hasInterference && viewMode !== 'sim' && !headingStatus?.manualLocked && (
                    <View style={styles.banner}>
                      <Text style={[styles.bannerText, { color: color.warning }]}>
                        {L3(language, '자기 간섭! 폰을 8자로 움직여 주세요', 'Magnetic interference! Move the phone in a figure 8', '磁気干渉!スマホを8の字に動かしてください')}
                      </Text>
                    </View>
                  )}
                  {visionStatus && (
                    <View style={styles.banner}>
                      <Text style={styles.bannerText}>
                        {`${visionStatus}${measuredHfov ? ` · ${L3(language, '카메라 화각', 'Camera FOV', 'カメラ画角')} ${measuredHfov.toFixed(0)}°` : ''}`}
                      </Text>
                    </View>
                  )}
                </View>

                {/* 목표 방향 각도 맞추기 진동·원형 타깃 가이드 HUD */}
                {lockedTarget && guideState && viewMode === 'camera' && !alignMenuOpen && (
                  <DirectionGuideOverlay
                    target={lockedTarget}
                    guide={guideState}
                    optics={optics}
                    attitude={overlayAttitude}
                    vibrationEnabled={vibrationGuideOn}
                    onToggleVibration={() => setVibrationGuideOn(v => !v)}
                    onClearTarget={() => {
                      Vibration.cancel();
                      setLockedTarget(null);
                    }}
                    stageWidth={W}
                    stageHeight={stageLayoutH}
                    bottomInset={dockInset}
                    language={language}
                  />
                )}

                <ArCalibrationOverlay
                  visible={alignMenuOpen}
                  language={language}
                  topInset={TOP_INSET}
                  bottomInset={dockInset}
                  latitude={latitude}
                  longitude={longitude}
                  sunAzDeg={sunPos.azimuth}
                  sunAltDeg={apparentAltitude(sunPos.altitude)}
                  moonAzDeg={moonPos.azimuth}
                  moonAltDeg={moonPos.altitude}
                  deviceAzDeg={displayAz}
                  devicePitchDeg={displayEl}
                  deviceRollDeg={displayRoll}
                  angularSpeedRef={angularSpeedRef}
                  hFovDeg={optics.hFovDeg}
                  stageWidth={W}
                  manualLocked={!!headingStatus?.manualLocked}
                  isVisionRunning={isVisionRunning}
                  onPreviewDragYaw={handlePreviewDragYaw}
                  onRequestBlendForDrag={handleRequestBlendForDrag}
                  onCommitHeading={handleCommitArCalibration}
                  onRunVisionAuto={handleVisionCalibrate}
                  onResetToCompass={() => {
                    visionCalibratorRef.current.reset();
                    arCalDoneRef.current = false;
                    handleCalibrate();
                  }}
                  onClose={() => {
                    arCalDoneRef.current = true;
                    setAlignMenuOpen(false);
                  }}
                />

              </View>
    </>
  );
}

export function SunCameraDock({ k }: { k: JK }) {
  const { language, timelapseMode, timelapse, lensZoomSection, goldenTimeInfo, currentTime, tzHours, tlPeak, tlLowCloud, tlSunAltAt, tlPlan, activeTlPlanRef, setTlPlan, onClose, setCamStage, cameraTab, astroSettings, setAstroSettings, astroShotSummary, astroCaps, exposure, setExposure, currentMagnification, setMagnification, manualPhotoIso, setManualPhotoIso, manualPhotoShutterS, setManualPhotoShutterS, expoAdvice, viewMode, setViewMode, lockedTarget, frozenView, handleToggleFreeze, isCapturing, startTimelapse, gearBagRef, handleAstroStart, handleCapturePress, camStage, eclipseOn, eclipseBase, onOpenData, pickMode, setDockInset, arCalDoneRef, headingStatus, setAlignMenuOpen } = k;
  return (
    <>
            {/* 카메라의 새 틀: 실시간 촬영 전용 — 확장 막대(핸들 바) 하나로 해당 모드의 설정 패널(렌즈·배율 포함)을 여닫습니다 */}
            <CameraFrame
              language={language}
              zoomDial={null}
              chips={[]}
              panels={
                timelapseMode
                  ? {
                      timelapse: (
                        <>
                          {lensZoomSection}
                          <TimelapsePanel
                            inline
                            visible
                            language={language}
                            events={{
                              sunrise: goldenTimeInfo.type === 'sunrise' && goldenTimeInfo.eventTime ? goldenTimeInfo.eventTime.getTime() : null,
                              sunset: goldenTimeInfo.type === 'sunset' && goldenTimeInfo.eventTime ? goldenTimeInfo.eventTime.getTime() : null,
                            }}
                            nowMs={currentTime.getTime()}
                            tzHours={tzHours}
                            peak={tlPeak}
                            lowCloud={tlLowCloud}
                            sunAltAt={tlSunAltAt}
                            initialPlan={tlPlan}
                            onPlanChange={(p) => {
                              activeTlPlanRef.current = p;
                              setTlPlan(prev => (
                                prev.totalMin === p.totalMin
                                && prev.targetVideoSec === p.targetVideoSec
                                && prev.kind === p.kind
                                  ? prev
                                  : p
                              ));
                            }}
                            onClose={() => setCamStage('min')}
                          />
                        </>
                      ),
                    }
                  : cameraTab === 'astro'
                    ? {
                        astro: (
                          <>
                            {lensZoomSection}
                            <AstroSettingsPanel settings={astroSettings} onChange={setAstroSettings} summary={astroShotSummary} caps={astroCaps} language={language} />
                          </>
                        ),
                      }
                    : {
                        exposure: (
                          <>
                            {lensZoomSection}
                          </>
                        ),
                      }
              }
              ruler={null}
              customRuler={(() => {
                const isAstroTab = cameraTab === 'astro' && !timelapseMode;
                const updateTlPlan = (patch: { totalMin?: number; videoSec?: number }) => {
                  setTlPlan(prev => {
                    const totalMin = patch.totalMin ?? prev.totalMin;
                    const videoSec = patch.videoSec ?? prev.targetVideoSec;
                    const stackSize = prev.kind === 'stacked' ? autoStackSize(totalMin, videoSec, 30) : 1;
                    const next = planTimelapse({ totalMin, videoSec, fps: 30, kind: prev.kind, stackSize });
                    activeTlPlanRef.current = next;
                    return next;
                  });
                };
                return (
                  <SandboxMasterDial
                    language={language}
                    timeMs={currentTime.getTime()}
                    tz={tzHours}
                    nowMs={Date.now()}
                    live={false}
                    showNow={false}
                    onTimeChange={() => {}}
                    onDatePreview={() => {}}
                    exposure={exposure}
                    onExposureChange={(ev) => setExposure(Math.max(-1, Math.min(1, ev)))}
                    zoomX={currentMagnification}
                    onZoomChange={setMagnification}
                    eyeHeightM={1.6}
                    onEyeHeightChange={() => {}}
                    manualIso={isAstroTab ? astroSettings.iso : manualPhotoIso}
                    onIsoChange={
                      isAstroTab
                        ? (iso) => setAstroSettings(s => ({ ...s, iso: iso ?? 1600 }))
                        : setManualPhotoIso
                    }
                    manualShutterS={manualPhotoShutterS}
                    onShutterChange={setManualPhotoShutterS}
                    expoAdvice={expoAdvice}
                    shutterDisabled={false}
                    hiddenParams={isAstroTab || timelapseMode ? CAM_SPECIAL_HIDDEN : CAM_PHOTO_HIDDEN}
                    initialParam="zoom"
                    astroDurationSec={isAstroTab ? astroSettings.durationSec : undefined}
                    onAstroDurationChange={
                      isAstroTab
                        ? (durationSec) => setAstroSettings(s => ({ ...s, durationSec }))
                        : undefined
                    }
                    astroSubShutterSec={isAstroTab ? astroSettings.manualSubExposureSec : undefined}
                    astroAutoSubShutterSec={isAstroTab ? astroShotSummary.autoRecommendedSec : undefined}
                    onAstroSubShutterChange={
                      isAstroTab
                        ? (manualSubExposureSec) => setAstroSettings(s => ({ ...s, manualSubExposureSec }))
                        : undefined
                    }
                    tlDurationMin={timelapseMode ? tlPlan.totalMin : undefined}
                    onTlDurationChange={timelapseMode ? (totalMin) => updateTlPlan({ totalMin }) : undefined}
                    tlVideoSec={timelapseMode ? tlPlan.targetVideoSec : undefined}
                    onTlVideoSecChange={timelapseMode ? (videoSec) => updateTlPlan({ videoSec }) : undefined}
                  />
                );
              })()}
              left={
                <GlassChip
                  label=""
                  active={viewMode !== 'camera'}
                  icon={<DotIcon Icon={Layers} size={20} strokeWidth={RING.stroke} color={TEXT} />}
                  accessibilityLabel={L3(language, '실사 / 겹침 전환', 'Toggle live / AR blend', '実写 / 重ね表示切替')}
                  onPress={() => {
                    Vibration.cancel();
                    const nextMode = viewMode === 'camera' ? 'blend' : 'camera';
                    setViewMode(nextMode);
                    if (nextMode === 'blend' && !arCalDoneRef.current && !headingStatus?.manualLocked) {
                      setAlignMenuOpen(true);
                    }
                  }}
                  style={{ width: 48, minHeight: 48, borderRadius: 24, paddingHorizontal: 0 }}
                />
              }
              right={(() => {
                const isAngleLocked = viewMode === 'camera' ? !!lockedTarget : !!frozenView;
                return (
                  <GlassChip
                    label=""
                    active={isAngleLocked}
                    icon={isAngleLocked ? (viewMode === 'camera' ? <Unlock size={20} strokeWidth={RING.stroke} color={TEXT} /> : <DotIcon Icon={Compass} size={20} color={TEXT} />) : <Lock size={20} strokeWidth={RING.stroke} color={TEXT} />}
                    accessibilityLabel={
                      viewMode === 'camera'
                        ? lockedTarget
                          ? L3(language, '저장한 목표 각도 해제', 'Clear saved camera angle', '保存した角度を解除')
                          : L3(language, '현재 본 각도를 저장해 두고 다시 맞추기', 'Save current angle to re-aim later', '現在の角度を記憶')
                        : frozenView
                          ? L3(language, '방향 고정 해제 — 실시간 폰 각도로 돌아가기', 'Unfreeze direction — return to live phone angle', '方向固定を解除')
                          : L3(language, '현재 방향 고정하기', 'Freeze current direction', '現在の方向を固定')
                    }
                    onPress={handleToggleFreeze}
                    style={{ width: 48, minHeight: 48, borderRadius: 24, paddingHorizontal: 0 }}
                  />
                );
              })()}
              shutterLabel={L3(language, '셔터', 'Shutter', 'シャッター')}
              shutterColor={cameraTab === 'astro' ? color.moon : undefined}
              shutterShape="sunset"
              shutterVariant={timelapseMode ? 'timelapse' : cameraTab === 'astro' ? 'astro' : 'sun'}
              shutterBusy={isCapturing}
              shutterInner={
                isCapturing ? (
                  <ActivityIndicator size="small" color={color.onAccent} />
                ) : timelapseMode ? (
                  <DotIcon Icon={Timer} size={22} color={color.onAccent} />
                ) : cameraTab === 'astro' ? (
                  <Moon size={22} color={color.onAccent} />
                ) : null
              }
              onShutter={() => {
                Vibration.cancel();
                if (timelapseMode) {
                  if (timelapse.run?.running) {
                    timelapse.stop();
                  } else {
                    const plan = activeTlPlanRef.current ?? planTimelapse({ totalMin: 60, videoSec: 10, fps: 30, kind: 'plain', stackSize: 1 });
                    setCamStage('min');
                    startTimelapse(plan);
                  }
                  return;
                }
                if (cameraTab === 'astro' || gearBagRef.current.filmBack === 'astroDual') handleAstroStart();
                else handleCapturePress();
              }}
              stage={camStage}
              onStageChange={setCamStage}
              stripMode={timelapseMode ? 'timelapse' : eclipseOn ? 'event' : cameraTab === 'astro' ? 'astro' : 'photo'}
              stripModes={eclipseBase ? CAMERA_STRIP_MODES_EVENT : CAMERA_STRIP_MODES}
              onPickMode={(m) => {
                if (m === 'data') { onOpenData?.(); onClose(); return; }
                if (m === 'simulation' || m === 'sandbox') { useCelestialStore.getState().setExpertMode(m === 'sandbox'); onClose(); return; }
                const key = captureKeyFor(m);
                if (key) pickMode(key);
              }}
              onDockHeight={setDockInset}
            />
    </>
  );
}
