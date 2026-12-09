import React from 'react';
import { StyleSheet, View, Text, Platform, ActivityIndicator, ScrollView, Pressable, Vibration } from 'react-native';
import { CameraView } from 'expo-camera';
import { apparentAltitude, type Attitude } from '../../utils/photo/arVision';
import { X, Camera, RotateCcw, Sun, Check, RefreshCw, Star, QrCode, Moon, Lock, Unlock, Layers, Compass, Timer } from 'lucide-react-native';
import { styles } from './SunCamera.styles';
import { SimReportQR } from '../SkyScreen/SimReportQR';
import { useCelestialStore } from '../../store/useCelestialStore';
import { t, translateSunsetDesc, L3 } from '../../utils/ui/i18n';
import { PressScale } from '../ui';
import { color, space } from '../../theme/tokens';
import { SunPathOverlay } from '../SunPathOverlay';
import { stopAstroSessionAsync } from '../../../modules/astro-camera';
import { AstroForecastBanner } from './AstroForecastBanner';
import { AstroSettingsPanel } from './AstroSettingsPanel';
import { AstroCaptureNightOverlay } from './AstroCaptureNightOverlay';
import { AstroResultView } from './AstroResultView';
import { DirectionGuideOverlay } from './DirectionGuideOverlay';
import { captureKeyFor } from '../../utils/ui/modeStrip';
import { TimelapsePanel, autoStackSize, kindLabel as timelapseKindLabel } from './TimelapsePanel';
import { ResultCompare } from '../ResultCompare';
import { forecastLine } from '../../utils/photo/resultCompare';
import { clockLabel, planTimelapse, savedSoFar } from '../../utils/photo/timelapsePlan';
import { RunExtras, ScreenOffCover } from './RunExtras';
import { TimelapseRunCard } from './TimelapseRunCard';
import { GlassSurface } from '../glass/GlassSurface';
import { sceneSummary } from '../../utils/scene/savedScenes';
import { CameraFrame } from './CameraFrame';
import { SandboxMasterDial } from '../glass/SandboxMasterDial';
import { RING } from '../../theme/glassTokens';
import { VirtualCameraBagModal } from './VirtualCameraBagModal';
import { ViewfinderOpticsOverlay, ZoneSystemBar } from './ViewfinderOpticsOverlay';
import { Scrim } from '../glass/Scrim';
import { GlassChip } from '../glass/GlassChip';
import { TEXT } from '../../theme/glassTokens';
import { EclipseCard } from './EclipseCard';
import { useSunBase, useSunGesture } from './SunCameraBase';
import { useSunSense } from './SunCameraSense';
import { useSunWeather } from './SunCameraWeather';
import { useSunVision } from './SunCameraVision';
import { useSunPlan } from './SunCameraPlan';
import { useSunShoot, useSunAstro } from './SunCameraShoot';
import { useSunLens } from './SunCameraLens';
import { CAMERA_STRIP_MODES, CAMERA_STRIP_MODES_EVENT, QR_RESULT_SIZE_PT, CAM_PHOTO_HIDDEN, CAM_SPECIAL_HIDDEN, type C0, type SunCameraProps } from './SunCameraShared';
export type { CameraViewMode } from './SunCameraShared';

export const SunCamera: React.FC<SunCameraProps> = ({
  visible,
  onClose,
  latitude,
  longitude,
  currentTime,
  onTimeChange,
  isTimeMachineEnabled = false,
  onResetTime,
  goldenTimeInfo,
  onViewModeChange,
  onOpenData,
}) => {
  const c0: C0 = { visible, onClose, latitude, longitude, currentTime, onTimeChange, isTimeMachineEnabled, onResetTime, goldenTimeInfo, onViewModeChange, onOpenData };
  const c1 = { ...c0, ...useSunBase(c0) };
  const c2 = { ...c1, ...useSunGesture(c1) };
  const c3 = { ...c2, ...useSunSense(c2) };
  const c4 = { ...c3, ...useSunWeather(c3) };
  const c5 = { ...c4, ...useSunVision(c4) };
  const c6 = { ...c5, ...useSunPlan(c5) };
  const c7 = { ...c6, ...useSunShoot(c6) };
  const c8 = { ...c7, ...useSunAstro(c7) };
  const c9 = { ...c8, ...useSunLens(c8) };
  const { W, androidStatusBarH, TOP_INSET, rootH, setRootH, dockInset, setDockInset, stageLayoutH, setStageLayoutH, RULER_FROM_BOTTOM, language, cameraPermission, requestCameraPermission, cameraRef, cameraFacing, currentMagnification, exposure, setExposure, manualPhotoIso, setManualPhotoIso, manualPhotoShutterS, setManualPhotoShutterS, nativePhotoBusy, viewMode, setViewMode, frozenView, isInteracting, astroCaps, setIosLenses, selectedLensId, setSelectedLensId, setMagnification, cameraViewZoom, measuredHfov, optics, stagePanResponder, hasInterference, handleCalibrate, horizonRef, terrainSamplerRef, gearBag, setGearBag, gearBagRef, gearBagOpen, setGearBagOpen, capturedZoneHist, setCapturedZoneHist, timeShiftAnchor, setTimeShiftAnchor, visionStatus, isVisionRunning, visionCalibratorRef, isCapturing, setIsCapturing, cameraTab, astroSettings, setAstroSettings, astroNightPhase, setAstroNightPhase, astroCountdownSec, astroProgress, astroMonochromeRed, astroStopEarlyReq, setAstroStopEarlyReq, astroAbortRef, astroStopEarlyRef, astroCountdownSkipRef, astroResult, setAstroResult, astroResultIso, astroSaving, astroSaved, setAstroSaved, lockedTarget, setLockedTarget, cameraScene, tlPlan, setTlPlan, activeTlPlanRef, topInfoExpanded, alignMenuOpen, setAlignMenuOpen, timelapseMode, camStage, setCamStage, eclipseOn, screenOff, setScreenOff, timelapse, runBattery, startTimelapse, pickMode, vibrationGuideOn, setVibrationGuideOn, guideState, previewUri, setPreviewUri, simPreviewUri, setSimPreviewUri, simPreviewError, setSimPreviewError, simNotReady, simBufferMean, capturedQrData, setCapturedQrData, landscapeScore, setLandscapeScore, weatherScore, setWeatherScore, isUploading, capturedWeatherInfo, capturedSimSample, capturedSunXY, sunPos, eclipseBase, eclipseEvent, cameraSimState, handleVisionCalibrate, handleSunSnap, displayAz, displayEl, displayRoll, tzHours, tlPeak, tlLowCloud, tlSunAltAt, runPred, runActual, astroShotSummary, astroAnalysis, handleToggleFreeze, sunDayPathPts, markerEvent, handleCapture, expoAdvice, effectivePreviewExposure, manualWbTint, activeLensId, handleAstroToggleRed, handleAstroStart, handleSaveAstroPng, handleUpload, scrubDayStartRef, autoStartAt, setAutoStartAt, runScheduledCapture, autoState, sceneFitLine, camWindLayers, liveAnchorMatch, lensZoomSection } = c9;

  if (!visible) return null;

  if (!cameraPermission?.granted) {
    return (
      <View style={[styles.overlayRoot, androidStatusBarH > 0 && { top: androidStatusBarH }]}>
        <View style={styles.permissionContainer}>
          <Camera size={64} color={color.sun} />
          <Text style={styles.permissionTitle}>{L3(language, '카메라 권한이 필요합니다', 'Camera permission required', 'カメラの許可が必要です')}</Text>
          <Text style={styles.permissionDesc}>
            {L3(language, '카메라 위에 해 경로를 겹쳐 보여 주려면 카메라가 필요합니다.', 'The camera is needed to show the Sun’s path over the live view.', 'カメラ映像に太陽の軌道を重ねるにはカメラが必要です。')}
          </Text>
          <PressScale style={styles.permissionBtn} onPress={requestCameraPermission}>
            <Text style={styles.permissionBtnText}>{L3(language, '허용하기', 'Allow', '許可する')}</Text>
          </PressScale>
          <PressScale style={styles.closeTextBtn} onPress={onClose}>
            <Text style={styles.closeTextBtnText}>{t('close', language)}</Text>
          </PressScale>
        </View>
      </View>
    );
  }

  const hhmmAt = (d: Date) => {
    const l = new Date(d.getTime() + tzHours * 3_600_000);
    return `${String(l.getUTCHours()).padStart(2, '0')}:${String(l.getUTCMinutes()).padStart(2, '0')}`;
  };
  const localNowMs = currentTime.getTime() + tzHours * 3_600_000;
  const dayStartUtcMs = Math.floor(localNowMs / 86_400_000) * 86_400_000 - tzHours * 3_600_000;
  if (!isInteracting || scrubDayStartRef.current === 0) scrubDayStartRef.current = dayStartUtcMs;
  // 위쪽 가운데 — "일몰까지 31분". 세 시간 넘게 남았으면 출몰 시각만.
  const countdown = (() => {
    if (!markerEvent) return null;
    const word = t(markerEvent.type, language);
    const m = Math.round((markerEvent.at.getTime() - currentTime.getTime()) / 60_000);
    const a = Math.abs(m);
    if (a >= 180) return { label: word, value: hhmmAt(markerEvent.at) };
    const h = Math.floor(a / 60), mm = a % 60;
    const value = h === 0
      ? L3(language, `${a}분`, `${a} min`, `${a}分`)
      : L3(language, `${h}시간 ${mm}분`, `${h} h ${mm} m`, `${h}時間${mm}分`);
    const label = m >= 0
      ? L3(language, `${word}까지`, `${word} in`, `${word}まで`)
      : L3(language, `${word} 뒤`, `Since ${word.toLowerCase()}`, `${word}から`);
    return { label, value };
  })();
  // 카메라 자세 — 방위·앙각·기울기는 현재 표시 시선(고정 시 frozenView, 아니면 실시간 센서)
  const overlayAttitude: Attitude = { yawDeg: displayAz, pitchDeg: displayEl, rollDeg: displayRoll };

  const handleCapturePress = handleCapture;
  const isTransparentStage = viewMode !== 'camera';

  return (
    <View
      style={[
        styles.overlayRoot,
        androidStatusBarH > 0 && { top: androidStatusBarH },
        isTransparentStage && !astroResult && astroNightPhase === null && !previewUri && { backgroundColor: 'transparent' },
      ]}
      onLayout={(e) => {
        const h = e.nativeEvent.layout.height;
        if (h > 0 && Math.abs(h - rootH) > 1) setRootH(h);
      }}
    >
      <View style={[styles.container, isTransparentStage && !astroResult && astroNightPhase === null && !previewUri && { backgroundColor: 'transparent' }]}>
        {astroResult ? (
          <AstroResultView
            result={astroResult}
            simPreviewUri={simPreviewUri}
            simError={simPreviewError}
            isoUsed={astroResultIso}
            isSaving={astroSaving}
            hasSaved={astroSaved}
            onSavePng={handleSaveAstroPng}
            onRetake={() => {
              setAstroResult(null);
              setSimPreviewUri(null);
              setSimPreviewError(null);
              setAstroSaved(false);
            }}
            language={language}
          />
        ) : astroNightPhase !== null ? (
          <AstroCaptureNightOverlay
            phase={astroNightPhase}
            mode={astroSettings.mode}
            summary={astroShotSummary}
            totalTargetDurationSec={astroSettings.durationSec}
            countdownRemainingSec={astroCountdownSec}
            progress={astroProgress}
            monochromeRed={astroMonochromeRed}
            onToggleMonochromeRed={handleAstroToggleRed}
            onSkipCountdown={() => { astroCountdownSkipRef.current = true; }}
            onStopEarlyAndSave={() => {
              astroStopEarlyRef.current = true;
              setAstroStopEarlyReq(true);
            }}
            onCancelAbort={() => {
              astroAbortRef.current = true;
              stopAstroSessionAsync().catch(() => {});
              setAstroNightPhase(null);
              setIsCapturing(false);
            }}
            stopEarlyRequested={astroStopEarlyReq}
            language={language}
          />
        ) : previewUri ? (
          // 촬영 후 미리보기 & 평가 입력 화면
          <View style={{ flex: 1, backgroundColor: color.bg }}>
            <ScrollView 
              contentContainerStyle={styles.previewScrollContent} 
              showsVerticalScrollIndicator={false}
            >
              <Text style={styles.previewTitle}>{t('recordSunset', language)}</Text>
              
              {/* 이미지 비교 영역: 크게 비교하기(반씩 · 겹침 · 위아래) + 차이 짚기 + 그때 예보 한 줄 (계획 8.7, 목업 5).
                  ⚠ 칸을 **조용히 지우지 않습니다.** 예전에는 simPreviewUri 가 없으면 이 칸을 통째로 안 그려서, 화면에서는 아무 설명 없이
                  시뮬레이터 썸네일만 사라졌습니다. 이제 자리를 지키고 왜 없는지 적습니다. */}
              <View style={{ position: 'relative' }}>
              <ResultCompare
                language={language}
                photoUri={previewUri}
                simUri={simPreviewUri}
                sunXY={capturedSunXY}
                forecast={forecastLine(
                  capturedWeatherInfo ? translateSunsetDesc(capturedWeatherInfo.description, language) : '',
                  capturedSimSample ? capturedSimSample.sunAltitude : NaN,
                  capturedSimSample ? capturedSimSample.sunAzimuth : NaN,
                  language,
                )}
                onOpenCalc={() => {
                  useCelestialStore.getState().requestOpenLearn({
                    section: 'why',
                    topic: 'score',
                    at: currentTime.getTime(),
                  });
                  onClose();
                }}
                missing={(
                  <View style={styles.compareImageMissing}>
                    <Text style={styles.compareImageMissingText}>
                      {simNotReady
                        ? L3(language, '3D 준비 중', '3D not ready', '3D準備中')
                        : L3(language, '3D 스냅샷을 못 찍었습니다', '3D snapshot unavailable', '3Dスナップショットを取得できませんでした')}
                    </Text>
                    {simPreviewError ? (
                      <Text style={styles.compareImageMissingReason} numberOfLines={3}>
                        {simPreviewError}
                      </Text>
                    ) : null}
                  </View>
                )}
              />
              {/* ⚠ 썸네일이 검게 나올 때를 가르는 단서. 스냅샷 직전 GL 버퍼의 가운데 밝기입니다 — 0 에 가까우면 그린 것 자체가 검은 것이고,
                  0 이 아닌데 그림이 검으면 스냅샷 경로가 잃는 것입니다. 원인을 못 박으면 지웁니다. */}
              {simBufferMean >= 0 && (
                <View style={styles.simBufBadge} pointerEvents="none">
                  <Text style={styles.simBufBadgeText}>GL {simBufferMean.toFixed(0)}</Text>
                </View>
              )}
              </View>

              {capturedZoneHist && (
                <ZoneSystemBar histogram={capturedZoneHist} language={language} />
              )}

              {/* 날씨 정보 QR 리포트 카드 */}
              {capturedQrData && (
                <View style={styles.weatherQrCard}>
                  <View style={styles.weatherQrHeader}>
                    <QrCode size={15} color={color.accent} />
                    <Text style={styles.weatherQrTitle}>
                      {L3(language, '기상 분석 리포트 QR', 'Weather report QR', '気象レポートQR')}
                    </Text>
                  </View>
                  <View style={styles.weatherQrBody}>
                    <View style={styles.qrPlateWrapper}>
                      <SimReportQR data={capturedQrData} size={QR_RESULT_SIZE_PT} />
                    </View>
                    <View style={styles.weatherQrMetaList}>
                      <View style={styles.metaRow}>
                        <Text style={styles.metaLabel}>{L3(language, '기상 상태', 'Sky', '空の状態')}</Text>
                        <Text style={styles.metaValue}>
                          {capturedWeatherInfo ? translateSunsetDesc(capturedWeatherInfo.description, language) : 'Clear'}
                        </Text>
                      </View>
                      <View style={styles.metaRow}>
                        <Text style={styles.metaLabel}>{L3(language, '습도 / 초미세먼지', 'Hum / PM2.5', '湿度 / PM2.5')}</Text>
                        <Text style={styles.metaValue}>
                          {capturedWeatherInfo?.humidity ?? 50}% · {capturedWeatherInfo?.pm25 != null ? `${capturedWeatherInfo.pm25}㎍` : '—'}
                        </Text>
                      </View>
                      <View style={styles.metaRow}>
                        <Text style={styles.metaLabel}>{L3(language, '태양 고도 / 방위', 'Sun Alt / Az', '太陽高度 / 方位')}</Text>
                        <Text style={styles.metaValue}>
                          {capturedSimSample ? `${Math.round(capturedSimSample.sunAltitude)}° / ${Math.round(capturedSimSample.sunAzimuth)}°` : '-'}
                        </Text>
                      </View>
                      <Text style={styles.qrExplanationText}>
                        {L3(language,
                          'QR 코드로 촬영 당시의 관측 기상과 3D 물리 파라미터를 그대로 복원할 수 있습니다.',
                          'Scan the QR to restore the exact weather input and solar angles.',
                          'QRコードで撮影時の気象と3Dの物理パラメータをそのまま復元できます。')}
                      </Text>
                    </View>
                  </View>
                </View>
              )}
  
              {/* 별점 평가 카드 */}
              <View style={styles.scoreCard}>
                <View style={styles.scoreRow}>
                  <Text style={styles.scoreLabel}>{t('landscapeScoreLabel', language)}</Text>
                  <View style={styles.starsContainer}>
                    {[1, 2, 3, 4, 5].map((num) => (
                      <PressScale key={num} onPress={() => setLandscapeScore(num)}>
                        <Star
                          size={28}
                          color={num <= landscapeScore ? color.sun : color.borderStrong}
                          fill={num <= landscapeScore ? color.sun : 'transparent'}
                        />
                      </PressScale>
                    ))}
                  </View>
                  <Text style={styles.scoreNumberText}>{landscapeScore} / 5</Text>
                </View>
  
                <View style={styles.scoreRow}>
                  <Text style={styles.scoreLabel}>{t('weatherScoreLabel', language)}</Text>
                  <View style={styles.starsContainer}>
                    {[1, 2, 3, 4, 5].map((num) => (
                      <PressScale key={num} onPress={() => setWeatherScore(num)}>
                        <Sun
                          size={28}
                          color={num <= weatherScore ? '#FF7043' : color.borderStrong}
                          fill={num <= weatherScore ? '#FF7043' : 'transparent'}
                        />
                      </PressScale>
                    ))}
                  </View>
                  <Text style={styles.scoreNumberText}>{weatherScore} / 5</Text>
                </View>
                
                {capturedWeatherInfo && (
                  <View style={styles.weatherSummary}>
                    <Text style={styles.weatherSummaryText}>
                      {t('humidityLabel', language)} {capturedWeatherInfo.humidity}%  |  {t('dustLabel', language)} {capturedWeatherInfo.pm25 != null ? `${capturedWeatherInfo.pm25}㎍` : '—'}  |  {t('weatherLabel', language)} {translateSunsetDesc(capturedWeatherInfo.description, language)}
                    </Text>
                  </View>
                )}
              </View>
  
              {/* 제어 버튼 영역 */}
              <View style={styles.previewBtnRow}>
                <PressScale 
                  style={styles.previewRetakeBtn} 
                  onPress={() => {
                    setPreviewUri(null);
                    setSimPreviewUri(null);
                    setCapturedQrData(null);
                    setCapturedZoneHist(null);
                  }}
                  disabled={isUploading}
                >
                  <RefreshCw size={18} color={color.text} style={{ marginRight: 8 }} />
                  <Text style={styles.previewRetakeText}>{t('retake', language)}</Text>
                </PressScale>
  
                <PressScale 
                  style={styles.previewUploadBtn} 
                  onPress={handleUpload}
                  disabled={isUploading}
                >
                  {isUploading ? (
                    <ActivityIndicator size="small" color="#000" />
                  ) : (
                    <>
                      <Check size={18} color="#000" style={{ marginRight: 8 }} />
                      <Text style={styles.previewUploadText}>
                        {L3(language, '기기에 저장', 'Save to device', '端末に保存')}
                      </Text>
                    </>
                  )}
                </PressScale>
              </View>
            </ScrollView>
          </View>
        ) : (
          // 전체 화면 카메라(2026-10-25, 디자인 2단). 예전에는 카메라와 3D 시뮬을 위아래 4:3 상자로 나눠 둘 다 작았고
          // 카메라 위에 해 경로가 없었습니다. 이제 카메라가 화면을 채우고 그 위에 해 경로를 겹칩니다(`SunPathOverlay`).
          // 3D 예측은 **같은 크기로 늘 붙어 있고**(GL 버퍼 크기를 바꾸지 않게) 평소에는 "예측 보기" 단추 안으로 줄여 둡니다.
          <View style={[styles.liveRoot, isTransparentStage && { backgroundColor: 'transparent' }]}>
            <View
              style={[styles.stage, isTransparentStage && { backgroundColor: 'transparent' }]}
              onLayout={(e) => {
                const h = e.nativeEvent.layout.height;
                if (h > 0 && Math.abs(h - stageLayoutH) > 1) setStageLayoutH(h);
              }}
            >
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

              {/* 무대 위 상단 스크림 및 보조 패널 (상단 줄 자체는 루트 단일 AppHeader 가 담당) */}
              <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
                <Scrim edge="top" height={180} />

                {alignMenuOpen && (
                  <GlassSurface blurred style={[styles.alignPopover, { top: TOP_INSET + 46 }]}>
                    {viewMode !== 'sim' && (
                      <PressScale
                        style={styles.alignPopoverBtn}
                        onPress={() => { setAlignMenuOpen(false); handleVisionCalibrate(); }}
                        onLongPress={() => { setAlignMenuOpen(false); handleSunSnap(); }}
                        disabled={isVisionRunning}
                      >
                        {isVisionRunning ? <ActivityIndicator size="small" color={TEXT} /> : <Sun size={14} color={TEXT} />}
                        <Text style={styles.alignPopoverText}>
                          {L3(language, '화면 보정 (길게: 해 맞춤)', 'Auto-align (hold: Sun)', '画面補正 (長押し: 太陽)')}
                        </Text>
                      </PressScale>
                    )}
                    <PressScale
                      style={styles.alignPopoverBtn}
                      onPress={() => { setAlignMenuOpen(false); visionCalibratorRef.current.reset(); handleCalibrate(); }}
                    >
                      <RotateCcw size={14} color={TEXT} />
                      <Text style={styles.alignPopoverText}>
                        {L3(language, '방위 맞춤 (나침반)', 'Calibrate heading', '方位補正')}
                      </Text>
                    </PressScale>
                  </GlassSurface>
                )}

                <View style={[styles.statusCol, { top: TOP_INSET + 38 + space.sm }]} pointerEvents="box-none">
                  {eclipseOn && eclipseEvent ? (
                    <EclipseCard event={eclipseEvent} language={language} tzHours={tzHours} />
                  ) : null}
                  {topInfoExpanded && viewMode !== 'camera' && (
                    <View style={styles.badge}>
                      <Layers size={12} color={cameraTab === 'astro' ? color.moon : color.accent} />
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
                  {hasInterference && viewMode !== 'sim' && (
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
                {lockedTarget && guideState && viewMode === 'camera' && (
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

              </View>
            </View>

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
                  icon={<Layers size={20} strokeWidth={RING.stroke} color={TEXT} />}
                  accessibilityLabel={L3(language, '실사 / 겹침 전환', 'Toggle live / AR blend', '実写 / 重ね表示切替')}
                  onPress={() => {
                    Vibration.cancel();
                    setViewMode(viewMode === 'camera' ? 'blend' : 'camera');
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
                    icon={isAngleLocked ? (viewMode === 'camera' ? <Unlock size={20} strokeWidth={RING.stroke} color={TEXT} /> : <Compass size={20} strokeWidth={RING.stroke} color={TEXT} />) : <Lock size={20} strokeWidth={RING.stroke} color={TEXT} />}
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
                  <Timer size={22} color={color.onAccent} />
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
          </View>
        )}

        {/* 가상 광학 가방 (렌즈 · 전면 필터 · 필름 모드 선택 팝업) */}
        <VirtualCameraBagModal
          visible={gearBagOpen}
          language={language}
          gear={gearBag}
          onChange={(next) => {
            setGearBag(prev => {
              const resolved = typeof next === 'function' ? next(prev) : next;
              if (resolved.filmBack === 'astroDual' && prev.filmBack !== 'astroDual') {
                setAstroSettings(s => ({ ...s, mode: 'tracked', keepFixedGround: true }));
              }
              return resolved;
            });
          }}
          hasTimeShiftAnchor={!!timeShiftAnchor}
          onClearTimeShiftAnchor={() => setTimeShiftAnchor(null)}
          onClose={() => setGearBagOpen(false)}
        />
      </View>
      {screenOff && timelapse.run?.running && (
        <ScreenOffCover language={language} taken={timelapse.run.taken} frames={timelapse.run.plan.frames} onWake={() => setScreenOff(false)} />
      )}
    </View>
  );
};
