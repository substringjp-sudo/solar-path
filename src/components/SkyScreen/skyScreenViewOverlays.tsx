/**
 * skyScreenViewOverlays.tsx — SkyScreen 화면 조각: 고른 대상 상세 · 장면 시트 · 발견 힌트 · 튜닝 닫기 · 대체 하늘 · 연산 진행 · 백그라운드 pill · 날씨 실패 · 샌드박스 상시 오버레이.
 *
 * SkyScreen.tsx 의 JSX 에서 **그대로** 옮긴 조각 컴포넌트(2026-12-09 분해). 값은 `k`(JK) 하나로 받습니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js.
 */
import { Platform, View, Text } from 'react-native';
import { SlidersVertical, CloudOff, RefreshCw } from '../ui/icons';
import { useCelestialStore } from '../../store/useCelestialStore';
import { loadingStageLabel } from '../../utils/perf/loadingProgress';
import { moonSemidiameterDeg } from '../../utils/astronomy/moonPosition';
import { t, L3 } from '../../utils/ui/i18n';
import { color, color as DARK } from '../../theme/tokens';
import { PressScale, OverlayButton, Reveal, DotProgressBar, DotSpinner } from '../ui';
import { ChamferBorder } from '../glass/ChamferBorder';

import { GlassChip } from '../glass/GlassChip';
import { GlassSurface } from '../glass/GlassSurface';
import { SceneSheet } from './SceneSheet';
import { targetPointOf } from '../../utils/terrain/pickedTarget';
import { MoveStick } from './SandboxDials';
import { AltitudeEdgeRail } from './AltitudeEdgeRail';
import { ObjectInfoPanel } from './ObjectInfoPanel';
import { WebContextMenu } from './WebContextMenu';
import { snapBuildingTarget } from '../../utils/terrain/demPick';
import { TELE_MIN } from '../SkyScene3D/SkyScene3DTypes';
import { overlayStyles } from './SkyScreen.styles';
import { ALIGN_VIEW_OFFSET_Y } from './skyScreenShared';
import type { C9 } from './skyScreenSheet';
import { useLayoutMode } from '../../hooks/useLayoutMode';

export function SkyPickedAndHints({ k }: { k: C9 }) {
  const { isDesktop } = useLayoutMode();
  const { isCameraOverlayActive, expertMode, setExpertMode, ascended, picked, pickedDetailOpen, setPickedDetailOpen, webContextMenu, setWebContextMenu, language, sunAzimuth, sunAltitude, moonAzimuth, moonAltitude, moonPos, learnAt, currentTime, isSunriseSide, latitude, longitude, sceneRef, setCurrentTime, alignedViewRef, alignedBodyRef, setPicked, glide, pendingSceneTargetRef, sceneSheetOpen, savedScenes, readScene, tz, saveScene, openScene, restoreSampleScenes, setSceneSheetOpen, weatherError, isWeatherLoading, seenHints, glassInk, markHintSeen, teleX } = k;
  const atMinZoom = teleX <= TELE_MIN + 0.02;
  const isWeb = Platform.OS === 'web';
  return (
    <>
          {/* 웹 우클릭 컨텍스트 메뉴: 객체 선택 / 해당 위치로 이동 */}
          {isWeb && !isCameraOverlayActive && !ascended && webContextMenu && (
            <WebContextMenu
              menu={webContextMenu}
              language={language}
              onSelectObject={(target) => {
                if (!expertMode) setExpertMode(true);
                pendingSceneTargetRef.current = null;
                setPicked(target);
                setPickedDetailOpen(true);
                setWebContextMenu(null);
              }}
              onMoveToLocation={(target) => {
                const pt = targetPointOf(target);
                if (pt) {
                  pendingSceneTargetRef.current = null;
                  setPicked(target);
                  setPickedDetailOpen(false);
                  glide.start({ latitude: pt.latitude, longitude: pt.longitude });
                }
                setWebContextMenu(null);
              }}
              onClose={() => setWebContextMenu(null)}
            />
          )}

          {/* 고른 대상 상세 정보 (웹: 우측 넓은 상세 패널 / 모바일: 상단 바) */}
          {!isCameraOverlayActive && expertMode && !ascended && picked && pickedDetailOpen && (
            <View style={isWeb ? overlayStyles.objectPanelRight : overlayStyles.objectPanelTop} pointerEvents="box-none">
              <ObjectInfoPanel
                sidePanel={isWeb}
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
                  if (pt) {
                    setPickedDetailOpen(false);
                    glide.start({ latitude: pt.latitude, longitude: pt.longitude });
                  }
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
          {Platform.OS !== 'web' && !isDesktop && !isCameraOverlayActive && !ascended && !atMinZoom && !picked && !weatherError && !isWeatherLoading && (
            expertMode && !seenHints?.sandboxPick ? (
              <View style={overlayStyles.previewBannerWrap} pointerEvents="box-none">
                <GlassSurface style={overlayStyles.previewBanner}>
                  <Text style={[overlayStyles.previewBannerText, { flexShrink: 1, color: glassInk.text }]} numberOfLines={2}>
                    {L3(language, '건물·능선을 탭해 해·달을 걸거나, 다이얼의 높이 칸에서 위성 버튼으로 우주까지 나가 보세요', 'Tap a building/ridge to align Sun/Moon, or press Satellite on the height dial to go up', '建物・稜線をタップして太陽・月を重ねるか、高さダイヤルの衛星ボタンで宇宙へ')}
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
                    {L3(language, '오른쪽 고도 레일을 위로 밀면 위성·우주로 나갑니다', 'Slide the altitude rail on the right up to reach satellite & space', '右の高度レールを上へ動かすと衛星・宇宙へ出ます')}
                  </Text>
                  <GlassChip
                    label="✕"
                    onPress={() => markHintSeen('spaceZoom')}
                  />
                </GlassSurface>
              </View>
            ) : null
          )}

    </>
  );
}

export function SkyStatusBanners({ k }: { k: C9 }) {
  const { isDesktop } = useLayoutMode();
  const { isCameraOverlayActive, isDevPanelOpen, setDevPanelOpen, weatherError, isWeatherLoading, usingFallbackSky, language, loading, showBgPill, bgWork, loadWeather } = k;
  return (
    <>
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
            <View style={[overlayStyles.buildBanner, overlayStyles.bannerTop, isDesktop && overlayStyles.buildBannerDesktop]} pointerEvents="none">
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
            <View style={[overlayStyles.buildBanner, overlayStyles.bannerTop, isDesktop && overlayStyles.buildBannerDesktop]} pointerEvents="none">
              <Text style={overlayStyles.buildLabel} numberOfLines={1}>
                {L3(language, `하늘 준비 중 · ${Math.round(loading.pct * 100)}%`, `Preparing the sky · ${Math.round(loading.pct * 100)}%`, `空を準備中 · ${Math.round(loading.pct * 100)}%`)}
              </Text>
              <DotProgressBar
                progress={loading.pct}
                fillColor={color.success}
                trackColor="rgba(148, 163, 184, 0.26)"
                dotSize={3}
                gap={2}
                rows={2}
              />
              <Text style={overlayStyles.buildHint} numberOfLines={1}>{loadingStageLabel(loading.stage, language, loading.vol.prewarm)}</Text>
            </View>
          )}

          {/* 백그라운드 캐시 굽기·후속 계산 프로그레스 카드: 300ms 이상 이어지는 작업을 진행률 바와 함께 표시 */}
          {!isCameraOverlayActive && showBgPill && bgWork && (
            <View style={overlayStyles.bgStatusPillWrap} pointerEvents="none">
              <View style={overlayStyles.bgStatusPill}>
                <ChamferBorder strokeWidth={2} color={color.borderStrong} fill={color.overlay} />
                <View style={overlayStyles.bgStatusHeader}>
                  {bgWork.progress == null && <DotSpinner size={12} color={color.text} />}
                  <Text style={overlayStyles.bgStatusText} numberOfLines={1}>{bgWork.label}</Text>
                  {bgWork.detail && (
                    <Text style={overlayStyles.bgStatusDetail} numberOfLines={1}>{bgWork.detail}</Text>
                  )}
                </View>
                {bgWork.progress != null && (
                  <View style={overlayStyles.bgStatusBarWrap}>
                    <DotProgressBar
                      progress={bgWork.progress}
                      fillColor={color.success}
                      trackColor="rgba(148, 163, 184, 0.28)"
                      dotSize={3}
                      gap={2}
                      rows={1}
                    />
                  </View>
                )}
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
                    <DotSpinner size={14} color="#FFFFFF" />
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

    </>
  );
}

export function SkySandboxAlways({ k }: { k: C9 }) {
  const { isDesktop } = useLayoutMode();
  const viewStage = useCelestialStore(s => s.viewStage);
  const stageTelemetry = useCelestialStore(s => s.stageTelemetry);
  const { isCameraOverlayActive, expertMode, ascended, dockInset, language, shutterMoveDriver, sheetOpen, sandboxSheetOpen, sceneRef, eyeH, dragEyeH } = k;
  return (
    <>
          {/* 샌드박스 상시 오버레이: stage 안에 두어 SkyFrame 설정 시트/배경막 아래에 놓이도록 배치 (높이·줌은 하단 통합 다이얼로 이동) */}
          {!isDesktop && !isCameraOverlayActive && expertMode && !ascended && !sheetOpen && !sandboxSheetOpen && (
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
          {!isCameraOverlayActive && !sheetOpen && !sandboxSheetOpen && (
            <AltitudeEdgeRail
              language={language}
              eyeH={eyeH}
              onChangeEyeH={dragEyeH}
              viewStage={viewStage}
              satAltKm={stageTelemetry.satAltKm}
              globeDistKm={stageTelemetry.globeDistKm}
              dockInset={isDesktop ? Math.max(48, dockInset - 28) : dockInset}
              onEnterSpace={() => sceneRef.current?.enterSpace?.()}
              onEnterSpaceFromSatellite={() => sceneRef.current?.enterSpaceFromSatellite?.()}
              onLandToGround={() => sceneRef.current?.landToGround?.()}
              onSatelliteDial={(patch) => sceneRef.current?.setSatelliteDial?.(patch)}
              onGlobeDial={(patch) => sceneRef.current?.setGlobeDial?.(patch)}
            />
          )}
    </>
  );
}
