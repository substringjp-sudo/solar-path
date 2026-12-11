import React from 'react';
import { View, Text } from 'react-native';

import { type Attitude } from '../../utils/photo/arVision';
import { Camera } from '../ui/icons';
import { styles } from './SunCamera.styles';


import { t, L3 } from '../../utils/ui/i18n';
import { PressScale } from '../ui';
import { color } from '../../theme/tokens';

import { stopAstroSessionAsync } from '../../../modules/astro-camera';


import { AstroCaptureNightOverlay } from './AstroCaptureNightOverlay';
import { AstroResultView } from './AstroResultView';




import { ScreenOffCover } from './RunExtras';






import { VirtualCameraBagModal } from './VirtualCameraBagModal';




import { useSunBase, useSunGesture } from './SunCameraBase';
import { useSunSense } from './SunCameraSense';
import { useSunWeather } from './SunCameraWeather';
import { useSunVision } from './SunCameraVision';
import { useSunPlan } from './SunCameraPlan';
import { useSunShoot, useSunAstro } from './SunCameraShoot';
import { useSunLens } from './SunCameraLens';
import { type C0, type SunCameraProps } from './SunCameraShared';
import { SunCameraPreview } from './SunCameraPreview';
import { SunCameraStageLayers, SunCameraStageHud, SunCameraDock } from './SunCameraLive';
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
  const { androidStatusBarH, rootH, setRootH, stageLayoutH, setStageLayoutH, language, cameraPermGranted, cameraPermPending, requestCameraPermission, viewMode, isInteracting, gearBag, setGearBag, gearBagOpen, setGearBagOpen, timeShiftAnchor, setTimeShiftAnchor, setIsCapturing, astroSettings, setAstroSettings, astroNightPhase, setAstroNightPhase, astroCountdownSec, astroProgress, astroMonochromeRed, astroStopEarlyReq, setAstroStopEarlyReq, astroAbortRef, astroStopEarlyRef, astroCountdownSkipRef, astroResult, setAstroResult, astroResultIso, astroSaving, astroSaved, setAstroSaved, screenOff, setScreenOff, timelapse, previewUri, simPreviewUri, setSimPreviewUri, simPreviewError, setSimPreviewError, displayAz, displayEl, displayRoll, tzHours, astroShotSummary, markerEvent, handleCapture, handleAstroToggleRed, handleSaveAstroPng, scrubDayStartRef } = c9;

  if (!visible) return null;

  if (cameraPermPending) {
    return <View style={[styles.overlayRoot, androidStatusBarH > 0 && { top: androidStatusBarH }]} />;
  }

  if (!cameraPermGranted) {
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
  const jk = { ...c9, hhmmAt, localNowMs, dayStartUtcMs, countdown, overlayAttitude, handleCapturePress, isTransparentStage };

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
          <SunCameraPreview k={{ ...jk, previewUri }} />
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
              <SunCameraStageLayers k={jk} />

              <SunCameraStageHud k={jk} />
            </View>

            <SunCameraDock k={jk} />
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
