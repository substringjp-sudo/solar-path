/**
 * skyScreenViewFrame.tsx — SkyScreen 화면 조각: 새 화면 틀(SkyFrame) 연결.
 *
 * SkyScreen.tsx 의 JSX 에서 **그대로** 옮긴 조각 컴포넌트(2026-12-09 분해). 값은 `k`(JK) 하나로 받습니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js.
 */
import { View } from 'react-native';
import { useCelestialStore } from '../../store/useCelestialStore';
import { useLayoutMode } from '../../hooks/useLayoutMode';
import { L3 } from '../../utils/ui/i18n';
import { getLocalTimeAtLocation } from '../../utils/timezone';
import { distanceM } from '../../utils/terrain/geoMove';
import { SkyFrame } from './SkyFrame';
import { DesktopSkyHud } from './DesktopSkyHud';
import { GlassChip } from '../glass/GlassChip';
import { SandboxMasterDial } from '../glass/SandboxMasterDial';
import { SpaceLayersPanel } from './SpaceLayersPanel';
import { SimWeatherStrip } from './SimWeatherStrip';
import { hiddenParamsForStage } from '../../utils/scene/stageDialConfig';
import type { C9 } from './skyScreenSheet';

export function SkyFrameLayer({ k }: { k: C9 }) {
  const { isDesktop } = useLayoutMode();
  const viewStage = useCelestialStore(s => s.viewStage);
  const stageTelemetry = useCelestialStore(s => s.stageTelemetry);
  const { isCameraOverlayActive, language, tz, currentTime, handleBarSlidingStart, handleBarPick, handleBarSlidingComplete, isTimeMachineEnabled, homeCoords, latitude, longitude, expertMode, goNow, events, sunsetText, scoreGraph, onOpenData, setExpertMode, onCameraPress, frameGetView, sceneRef, sheetOpen, spaceMode, cloudCaption, learnAt, isSunriseSide, sheetContent, frameSandbox, collapseNonce, setDockInset, readScene, shootScene, setSceneSheetOpen, aimHere, onOpenDatePicker, setSheetOpen, setSandboxSheetOpen, interpolatedWeather, sandboxExposure, setSandboxExposure, teleX, setTeleX, pinchZoomActive, pinchZoomNonce, triggerMinZoomFlash, eyeH, userChangedEyeRef, setEyeH, sandboxIso, setSandboxIso, sandboxShutterS, setSandboxShutterS, sandboxExpoAdvice, sandboxShootMode } = k;
  const hiddenDialParams = hiddenParamsForStage(viewStage, expertMode);

  if (isDesktop) {
    return !isCameraOverlayActive ? <DesktopSkyHud k={k} /> : null;
  }
  return (
    <>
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
            if (sw.mode === 'simulation' || sw.mode === 'sandbox') {
              const nextExpert = sw.mode === 'sandbox';
              if (nextExpert && !isTimeMachineEnabled) k.setTimeMachineEnabled?.(true);
              setExpertMode(nextExpert);
              return;
            }
            // 모드 줄로 카메라에 들어가면 방향 · 세팅을 고정하지 않습니다(촬영 버튼을 누를 때만 고정).
            useCelestialStore.getState().setCameraScene(null);
            useCelestialStore.getState().setCameraHandoff(null);
            onCameraPress?.();
          }}
          getView={frameGetView}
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
          weatherObs={interpolatedWeather?.[0]}
          rightExtra={!expertMode && viewStage === 'ground' ? <SimWeatherStrip language={language} obs={interpolatedWeather?.[0]} /> : undefined}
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
              onTimeDragStart={() => handleBarSlidingStart('time')}
              onTimeChange={(ms) => handleBarPick(new Date(ms), { scrub: 'time' })}
              onTimeCommit={() => handleBarSlidingComplete('time')}
              onDateDragStart={() => handleBarSlidingStart('date')}
              onDatePreview={(ms) => handleBarPick(new Date(ms), { scrub: 'date' })}
              onDateCommit={() => handleBarSlidingComplete('date')}
              sunriseMs={events?.sunrise ? events.sunrise.getTime() : null}
              sunriseLabel={`${L3(language, '일출', 'Sunrise', '日の出')} ${events?.sunrise ? (() => { const local = getLocalTimeAtLocation(events.sunrise, tz); return `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`; })() : '--:--'}`}
              sunsetMs={events?.sunset ? events.sunset.getTime() : null}
              sunsetLabel={`${L3(language, '일몰', 'Sunset', '日没')} ${sunsetText}`}
              scoreSamples={scoreGraph ? scoreGraph.points : null}
              exposure={sandboxExposure}
              onExposureChange={setSandboxExposure}
              zoomX={teleX}
              onZoomChange={setTeleX}
              externalZoomPinching={pinchZoomActive}
              externalZoomPinchNonce={pinchZoomNonce}
              onZoomMinLimit={triggerMinZoomFlash}
              onEnterSpace={() => sceneRef.current?.enterSpace?.()}
              onEnterSpaceFromSatellite={() => sceneRef.current?.enterSpaceFromSatellite?.()}
              onLandToGround={() => sceneRef.current?.landToGround?.()}
              stageTelemetry={stageTelemetry}
              onSatelliteDial={(patch) => sceneRef.current?.setSatelliteDial?.(patch)}
              onGlobeDial={(patch) => sceneRef.current?.setGlobeDial?.(patch)}
              eyeHeightM={eyeH}
              onEyeHeightChange={(h) => { userChangedEyeRef.current = true; setEyeH(h); }}
              manualIso={sandboxIso}
              onIsoChange={setSandboxIso}
              manualShutterS={sandboxShutterS}
              onShutterChange={setSandboxShutterS}
              expoAdvice={sandboxExpoAdvice}
              shutterDisabled={sandboxShootMode !== 'photo'}
              hiddenParams={hiddenDialParams}
              initialParam="time"
              autoResetToTimeMs={5000}
            />
          }
          />
        )}

    </>
  );
}
