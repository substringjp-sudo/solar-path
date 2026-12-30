/**
 * AppHeader.tsx
 *
 * 앱 맨 위 한 줄 — **위치(장소 이름) · 통합 나침반/방위/각도(또는 추적·선택 배지) · 설정**.
 * 하늘 탭에서는 하나의 프로스트 블러 헤더 바로 통합되며, 테두리 없이 은은한 회색 아이콘을 씁니다.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View, Text } from 'react-native'; import { DEV_PANEL_ENABLED } from '../utils/devPanelFlag';
import { ChevronDown, ChevronUp, Clock, Compass, MapPin, Moon, RefreshCw, Settings, SlidersHorizontal, Sun, Target, X } from './ui/icons';
import { DotIcon } from './glass/pixelIcons';
import { useCelestialStore } from '../store/useCelestialStore';
import { useAppActive } from '../hooks/useAppActive';
import { t, L3 } from '../utils/ui/i18n';
import { mono as monoFont, space, TOUCH } from '../theme/tokens';
import type { SavedLocation } from '../store/useCelestialStore';
import { PressScale } from './ui';
import { GlassSurface, glassTextShadow } from './glass/GlassSurface';
import { TEXT as TEXT_DARK, RING } from '../theme/glassTokens';
import { useGlassInk } from './glass/useGlassTone';
import { MiniNorthCompass } from './glass/MiniNorthCompass';
import { HEADER_HEIGHT, HEADER_PAD_BOTTOM, HEADER_PAD_TOP } from '../utils/ui/headerLayout';
import { ForceScheme, makeStyles } from '../theme/useTheme';
import { useAdministrativeArea } from '../utils/reverseGeocode';
import { fmtAz, fmtEl, viewDiffers, type ViewAzEl } from '../utils/scene/sandboxDials';
import { AnimatedHeaderCenter, CollapsibleHeaderSlot, type HeaderCenterMode } from './AppHeaderTransitions';
import { useEngineActivityLevel, type EngineLoadLevel } from '../hooks/useEngineActivityLevel';
import { useLayoutMode } from '../hooks/useLayoutMode';

/** 상단 계기판 3칸 2px 픽셀 CPU/GPU 연산 LED. 유휴 시 타이머·리렌더 비용 0. */
const HeaderActivityLed: React.FC = React.memo(() => {
  const frameLvl = useEngineActivityLevel();
  const storeBusy = useCelestialStore((s) => s.isSimulationLoading);
  const level: EngineLoadLevel = frameLvl === 2 ? 2 : (frameLvl === 1 || storeBusy ? 1 : 0);
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (level === 0) return undefined;
    const id = setInterval(() => {
      setStep((v) => (v + 1) % 3);
    }, level === 2 ? 110 : 150);
    return () => clearInterval(id);
  }, [level]);

  const activeColor = level === 2 ? '#F59E0B' : '#38BDF8';
  return (
    <View
      pointerEvents="none"
      style={activityLedStyles.row}
      accessibilityLabel={level === 0 ? undefined : 'Calculating'}
    >
      {[0, 1, 2].map((i) => {
        const isHead = level > 0 && step === i;
        const isTail = level > 0 && (step + 2) % 3 === i;
        return (
          <View
            key={i}
            style={[
              activityLedStyles.dot,
              level === 0
                ? activityLedStyles.dotIdle
                : {
                    backgroundColor: activeColor,
                    opacity: isHead ? 1 : isTail ? 0.48 : 0.18,
                  },
            ]}
          />
        );
      })}
    </View>
  );
});

const activityLedStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2.5,
    marginRight: 6,
    height: 16,
  },
  dot: {
    width: 4,
    height: 4,
    borderRadius: Platform.OS === 'web' ? 2 : 0,
  },
  dotIdle: {
    backgroundColor: 'rgba(241, 245, 249, 0.16)',
  },
});

/** 앱의 최상위 화면. 데이터(-1 왼쪽) · 하늘(메인). */
export type AppTab = 'learn' | 'sky';

export const APP_TABS: { id: AppTab; code: string; label: string }[] = [
  { id: 'learn', code: '01', label: 'DATA' },
  { id: 'sky', code: '02', label: 'SKY' },
];

const CARDINAL_DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
function azCardinal(az: number): string {
  const norm = ((az % 360) + 360) % 360;
  return CARDINAL_DIRS[Math.round(norm / 45) % 8];
}

const HeaderCompassReadout: React.FC<{
  getView?: () => { az: number; el: number; fov?: number } | null;
  isDesktopWeb?: boolean;
}> = React.memo(({ getView, isDesktopWeb = false }) => {
  const getRef = useRef(getView);
  getRef.current = getView;
  const ink = useGlassInk(isDesktopWeb);
  const appActive = useAppActive();
  const [v, setV] = useState<ViewAzEl | null>(() => {
    const cur = getRef.current?.();
    return cur ? { az: cur.az, el: cur.el, fov: cur.fov ?? 60 } : null;
  });

  useEffect(() => {
    if (!appActive) return undefined;
    const tick = () => {
      const cur = getRef.current?.();
      const next: ViewAzEl | null = cur ? { az: cur.az, el: cur.el, fov: cur.fov ?? 60 } : null;
      setV((prev) => (viewDiffers(prev, next) ? next : prev));
    };
    tick();
    const id = setInterval(tick, 120);
    return () => clearInterval(id);
  }, [appActive]);

  const fovVal = v?.fov;
  const fovText = typeof fovVal === 'number' && Number.isFinite(fovVal)
    ? (fovVal < 10 ? fovVal.toFixed(1) : String(Math.round(fovVal)))
    : null;
  const label = v
    ? isDesktopWeb && fovText
      ? `${azCardinal(v.az)} ${fmtAz(v.az)}° · ${fmtEl(v.el)}° · FOV ${fovText}°`
      : `${azCardinal(v.az)} ${fmtAz(v.az)}° · ${fmtEl(v.el)}°`
    : isDesktopWeb
      ? '—° · —° · FOV —°'
      : '—° · —°';

  return (
    <View testID="hdr-compass" style={compassStyles.row} pointerEvents="none">
      <MiniNorthCompass azDeg={v?.az ?? null} size={17} />
      <Text
        style={[
          compassStyles.text,
          isDesktopWeb ? compassStyles.compassTextDesktop : compassStyles.compassText,
          { color: isDesktopWeb ? '#F1F5F9' : ink.text },
          !isDesktopWeb && glassTextShadow,
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  );
});

const compassStyles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
  text: { fontFamily: monoFont, fontSize: 11.5, fontWeight: '700', letterSpacing: 0.2 },
  // 방위·각도 자릿수 변화로 나침반 아이콘이 좌우로 밀리지 않도록 최소 폭 확보 (웹 모노폰트 폭 차이로 "NW 359.9° · -89.9°"가 …로 잘리는 현상 방지)
  compassText: {
    minWidth: Platform.OS === 'web' ? 162 : 138,
    flexShrink: 0,
    textAlign: 'left',
    fontVariant: ['tabular-nums'],
    ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : null),
  },
  compassTextDesktop: { minWidth: 214, textAlign: 'left', fontVariant: ['tabular-nums'] },
});

const HeaderDataTimeReadout: React.FC<{
  timeLabel: string; isCustomPicked: boolean; onResetTime?: () => void;
  language: 'ko' | 'en' | 'ja'; pillStyle: any; isDesktopWeb?: boolean;
}> = React.memo(({ timeLabel, isCustomPicked, onResetTime, language, pillStyle, isDesktopWeb = false }) => {
  const ink = useGlassInk(isDesktopWeb);
  const textColor = isDesktopWeb ? '#F1F5F9' : ink.text;
  const iconColor = isDesktopWeb ? '#CBD5E1' : ink.icon;
  const shadowStyle = isDesktopWeb ? [] : [glassTextShadow, { textShadowColor: ink.shadow.color }];
  if (isCustomPicked && onResetTime) {
    return (
      <PressScale testID="hdr-data-time" onPress={onResetTime} style={pillStyle} accessibilityLabel={L3(language, '선택 시각 초기화', 'Reset selected time', '選択時刻をリセット')} accessibilityRole="button">
        {!isDesktopWeb && <GlassSurface active style={StyleSheet.absoluteFill} />}
        <DotIcon Icon={Clock} size={12} strokeWidth={RING.stroke} color={textColor} />
        <Text style={[compassStyles.text, { color: textColor }, ...shadowStyle]} numberOfLines={1}>{timeLabel}</Text>
        <X size={11} strokeWidth={RING.stroke} color={iconColor} />
      </PressScale>
    );
  }
  return (
    <View testID="hdr-data-time" style={compassStyles.row} pointerEvents="none">
      <DotIcon Icon={Clock} size={12} strokeWidth={RING.stroke} color={iconColor} />
      <Text style={[compassStyles.text, { color: textColor }, ...shadowStyle]} numberOfLines={1}>{timeLabel}</Text>
    </View>
  );
});

/**
 * 헤더 위치 버튼에 적을 이름.
 * 1. 저장한 장소와 1km 안이면 그 이름(별칭)
 * 2. 행정구역 이름(시/도/구/동, 해외 도시명)
 * 3. 역지오코딩 전이거나 실패 시 짧은 좌표
 */
export function placeLabel(
  lat: number | undefined,
  lon: number | undefined,
  saved: SavedLocation[],
  adminName?: string | null,
): string | null {
  if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const kmPerDegLat = 111.32;
  const kmPerDegLon = 111.32 * Math.cos((lat * Math.PI) / 180);
  let best: { name: string; d: number } | null = null;
  for (const s of saved) {
    const d = Math.hypot((s.latitude - lat) * kmPerDegLat, (s.longitude - lon) * kmPerDegLon);
    if (d <= 1 && (!best || d < best.d)) best = { name: s.name, d };
  }
  if (best) return best.name;
  if (adminName) return adminName;
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
}

/** 스와이프 순서 = 탭 순서. 둘이 어긋날 수 없도록 같은 배열에서 유도합니다. */
export const TAB_ORDER: AppTab[] = APP_TABS.map(t2 => t2.id);

interface AppHeaderProps {
  activeTab: AppTab;
  setActiveTab: (tab: AppTab) => void;
  setSettingsVisible: (visible: boolean) => void;
  setMapVisible?: (visible: boolean) => void;
  isCameraActive?: boolean;
}

export const AppHeader: React.FC<AppHeaderProps> = ({
  activeTab,
  setSettingsVisible,
  setMapVisible,
  isCameraActive = false,
}) => {
  const { isDesktop } = useLayoutMode();
  const isDesktopWeb = isDesktop && Platform.OS === 'web';
  const styles = useStyles();
  const ink = useGlassInk(!!isCameraActive);
  const TEXT = ink.text;
  const ICON = ink.icon;
  const ACTIVE_CHIP_TEXT = ink.text;
  const language = useCelestialStore(s => s.language);
  const location = useCelestialStore(s => s.location);
  const savedLocations = useCelestialStore(s => s.savedLocations);
  const expertMode = useCelestialStore(s => s.expertMode);
  const skyHeaderActions = useCelestialStore(s => s.skyHeaderActions);
  const learnHeaderActions = useCelestialStore(s => s.learnHeaderActions);
  const cameraHud = useCelestialStore(s => s.cameraHud);
  const adminName = useAdministrativeArea(
    location?.coords?.latitude,
    location?.coords?.longitude,
    language,
    { debounceMs: 0 },
  );
  const place = useMemo(
    () => placeLabel(location?.coords?.latitude, location?.coords?.longitude, savedLocations, adminName),
    [location?.coords?.latitude, location?.coords?.longitude, savedLocations, adminName],
  );

  // 단일 루트 HUD: 카메라 오버레이가 권한/결과 미리보기 등을 덮을 때만 숨김
  if (isCameraActive && (!cameraHud || cameraHud.hidden)) return null;

  const showCamera = !!isCameraActive && !!cameraHud;
  const isSkyTab = activeTab === 'sky';
  const unifiedBar = !showCamera;
  const placeLabelText = `${L3(language, '위치 변경', 'Change location', '位置を変更')}${place ? ` — ${place}` : ''}`;

  const renderLeft = () => {
    if (showCamera) {
      return (
        <PressScale
          testID="hdr-az"
          onPress={cameraHud.onToggleTopInfo}
          style={[styles.pillBtn, styles.cameraAzPill]}
          accessibilityLabel={L3(language, '촬영 정보 펼치기/접기', 'Toggle capture info', '撮影情報を開閉')}
          accessibilityRole="button"
        >
          <GlassSurface blurred active={cameraHud.topInfoExpanded || cameraHud.frozenActive} style={StyleSheet.absoluteFill} />
          <MiniNorthCompass azDeg={cameraHud.azDeg} size={18} />
          {cameraHud.isAstro ? <Moon size={12} color={ICON} /> : <Sun size={12} color={ICON} />}
          <Text style={[styles.pillText, { color: TEXT }, glassTextShadow]} numberOfLines={1}>
            {`AZ ${Math.round(cameraHud.azDeg)}° · ${cameraHud.elDeg >= 0 ? '+' : ''}${cameraHud.elDeg.toFixed(0)}°`}
          </Text>
          {cameraHud.topInfoExpanded ? <ChevronUp size={13} color={ICON} /> : <ChevronDown size={13} color={ICON} />}
        </PressScale>
      );
    }

    return setMapVisible ? (
      <PressScale
        testID="hdr-place"
        onPress={() => setMapVisible(true)}
        style={[styles.pillBtn, styles.barSlotBtn, isDesktopWeb && styles.desktopPlacePill]}
        accessibilityLabel={placeLabelText}
        accessibilityRole="button"
      >
        <DotIcon Icon={MapPin} size={13} color={isDesktopWeb ? '#7DD3FC' : ICON} />
        <Text
          style={[styles.pillText, { color: isDesktopWeb ? '#F1F5F9' : TEXT }, !isDesktopWeb && glassTextShadow, !isDesktopWeb && { textShadowColor: ink.shadow.color }]}
          numberOfLines={1}
        >
          {place ?? L3(language, '위치', 'Place', '場所')}
        </Text>
        {isDesktopWeb ? <Text style={styles.desktopKbdHint}>M</Text> : null}
      </PressScale>
    ) : <View />;
  };

  const isLearnTab = activeTab === 'learn';
  const centerMode: HeaderCenterMode = unifiedBar && isSkyTab && skyHeaderActions?.trackingLabel
    ? 'tracking'
    : unifiedBar && isSkyTab && skyHeaderActions?.pickedLabel
      ? 'picked'
      : unifiedBar && isSkyTab && skyHeaderActions?.getView
        ? 'compass'
        : unifiedBar && isLearnTab && learnHeaderActions?.timeLabel
          ? 'dataTime'
          : 'none';
  const centerContentKey = centerMode === 'tracking'
    ? skyHeaderActions?.trackingLabel ?? null
    : centerMode === 'picked'
      ? skyHeaderActions?.pickedLabel ?? null
      : centerMode === 'dataTime'
        ? `${learnHeaderActions?.isCustomPicked ? 'p' : 'n'}:${learnHeaderActions?.timeLabel ?? ''}`
        : null;
  const showLayersBtn = !!(!isDesktop && unifiedBar && isSkyTab && expertMode && skyHeaderActions?.openLayers);
  const showLearnRefresh = !!(unifiedBar && isLearnTab && learnHeaderActions?.onRefresh);

  const rowContent = (
    <>
      {renderLeft()}
      <AnimatedHeaderCenter mode={centerMode} contentKey={centerContentKey} style={styles.centerSlot}>
        {centerMode === 'tracking' && skyHeaderActions?.trackingLabel ? (
          <PressScale testID="hdr-tracking" onPress={skyHeaderActions.onClearTracking} style={[styles.centerPill, isDesktopWeb && styles.desktopCenterPill]} accessibilityLabel={`${skyHeaderActions.trackingLabel} — ${t('trackRelease', language)}`} accessibilityRole="button">
            {!isDesktopWeb && <GlassSurface active style={StyleSheet.absoluteFill} />}
            <Target size={11} color={isDesktopWeb ? '#7DD3FC' : ACTIVE_CHIP_TEXT} />
            <Text style={[styles.centerPillText, { color: isDesktopWeb ? '#F1F5F9' : TEXT }, !isDesktopWeb && glassTextShadow, !isDesktopWeb && { textShadowColor: ink.shadow.color }]} numberOfLines={1}>{skyHeaderActions.trackingLabel}</Text>
            <X size={11} strokeWidth={RING.stroke} color={isDesktopWeb ? '#94A3B8' : ICON} />
          </PressScale>
        ) : centerMode === 'picked' && skyHeaderActions?.pickedLabel ? (
          <View style={styles.centerPillGroup} pointerEvents="box-none">
            <PressScale testID="hdr-picked" onPress={skyHeaderActions.onTogglePickedDetail} style={[styles.centerPill, isDesktopWeb && styles.desktopCenterPill]} accessibilityLabel={skyHeaderActions.pickedLabel} accessibilityRole="button">
              {!isDesktopWeb && <GlassSurface active={!!skyHeaderActions.pickedDetailOpen} style={StyleSheet.absoluteFill} />}
              <Text style={[styles.centerPillText, { color: isDesktopWeb ? '#F1F5F9' : TEXT }, !isDesktopWeb && glassTextShadow, !isDesktopWeb && { textShadowColor: ink.shadow.color }]} numberOfLines={1}>{skyHeaderActions.pickedLabel}</Text>
              {skyHeaderActions.pickedDetailOpen ? <ChevronUp size={12} color={isDesktopWeb ? '#94A3B8' : ICON} /> : <ChevronDown size={12} color={isDesktopWeb ? '#94A3B8' : ICON} />}
            </PressScale>
            {skyHeaderActions.onClearPicked ? (
              <PressScale testID="hdr-picked-clear" onPress={skyHeaderActions.onClearPicked} style={[styles.centerCloseBtn, isDesktopWeb && styles.desktopCenterCloseBtn]} accessibilityLabel={L3(language, '고른 대상 지우기', 'Clear target', '選択を消す')} accessibilityRole="button">
                {!isDesktopWeb && <GlassSurface style={StyleSheet.absoluteFill} />}
                <X size={12} strokeWidth={RING.stroke} color={isDesktopWeb ? '#94A3B8' : ICON} />
              </PressScale>
            ) : null}
          </View>
        ) : centerMode === 'compass' && skyHeaderActions?.getView ? (
          <HeaderCompassReadout getView={skyHeaderActions.getView} isDesktopWeb={isDesktopWeb} />
        ) : centerMode === 'dataTime' && learnHeaderActions ? (
          <HeaderDataTimeReadout timeLabel={learnHeaderActions.timeLabel} isCustomPicked={learnHeaderActions.isCustomPicked} onResetTime={learnHeaderActions.onResetTime} language={language} pillStyle={[styles.centerPill, isDesktopWeb && styles.desktopCenterPill]} isDesktopWeb={isDesktopWeb} />
        ) : null}
      </AnimatedHeaderCenter>

      {/* 우측 슬롯: CPU/GPU 연산 LED + 아이콘 버튼 */}
      <View style={styles.rightButtons} pointerEvents="box-none">
        <HeaderActivityLed />
        {showCamera && (
          <>
            <PressScale testID="hdr-align" onPress={cameraHud.onToggleAlignMenu} style={[styles.circleBtn, styles.rightBtnGap]} accessibilityLabel={L3(language, '화면·방위 보정', 'Align & Heading', '画面・キャリブレーション')} accessibilityRole="button">
              <GlassSurface blurred active={cameraHud.alignMenuOpen} style={StyleSheet.absoluteFill} />
              <DotIcon Icon={Compass} size={15} color={cameraHud.alignMenuOpen ? ACTIVE_CHIP_TEXT : ICON} />
              {cameraHud.alignDotColor ? <View style={[styles.dotBadge, { backgroundColor: cameraHud.alignDotColor }]} /> : null}
            </PressScale>
            {cameraHud.canSwitchCamera && (
              <PressScale testID="cam-switch" onPress={cameraHud.onSwitchCamera} style={[styles.circleBtn, styles.rightBtnGap]} accessibilityLabel={L3(language, '앞뒤 카메라 바꾸기', 'Switch camera', 'カメラ切替')} accessibilityRole="button">
                <GlassSurface blurred style={StyleSheet.absoluteFill} />
                <RefreshCw size={16} strokeWidth={RING.stroke} color={ICON} />
              </PressScale>
            )}
          </>
        )}

        <CollapsibleHeaderSlot visible={showLayersBtn} width={34} marginRight={4}>
          <PressScale testID="hdr-layers" onPress={skyHeaderActions?.openLayers} onLongPress={DEV_PANEL_ENABLED ? skyHeaderActions?.openDev : undefined} style={[styles.circleBtn, styles.barIconBtn]} accessibilityLabel={t('layerTitle', language)} accessibilityRole="button">
            <DotIcon Icon={SlidersHorizontal} size={16} strokeWidth={RING.stroke} color={ICON} />
          </PressScale>
        </CollapsibleHeaderSlot>

        <CollapsibleHeaderSlot visible={showLearnRefresh} width={34} marginRight={4}>
          <PressScale testID="hdr-refresh" onPress={learnHeaderActions?.onRefresh} disabled={!!learnHeaderActions?.refreshing} style={[styles.circleBtn, styles.barIconBtn, isDesktopWeb && styles.desktopIconBtn, learnHeaderActions?.refreshing ? { opacity: 0.45 } : undefined]} accessibilityLabel={learnHeaderActions?.fetchedClock ? `${L3(language, '새로고침', 'Refresh', '更新')} · ${learnHeaderActions.fetchedClock}` : L3(language, '새로고침', 'Refresh', '更新')} accessibilityRole="button">
            <RefreshCw size={15} strokeWidth={RING.stroke} color={isDesktopWeb ? '#E2E8F0' : ICON} />
          </PressScale>
        </CollapsibleHeaderSlot>

        <PressScale
          testID="hdr-settings"
          onPress={() => setSettingsVisible(true)}
          style={isDesktopWeb ? styles.desktopSettingsPill : [styles.circleBtn, unifiedBar ? styles.barIconBtn : undefined]}
          accessibilityLabel={t('settings', language)}
          accessibilityRole="button"
        >
          {showCamera ? <GlassSurface blurred style={StyleSheet.absoluteFill} /> : null}
          <DotIcon Icon={Settings} size={isDesktopWeb ? 14 : 16} strokeWidth={RING.stroke} color={isDesktopWeb ? '#E2E8F0' : ICON} />
          {isDesktopWeb ? <Text style={styles.desktopSettingsText}>{t('settings', language)}</Text> : null}
        </PressScale>
      </View>
    </>
  );

  const headerEl = (
    <View style={[styles.header, isDesktopWeb && styles.desktopHeader]} pointerEvents="box-none">
      {unifiedBar ? (
        isDesktopWeb ? (
          <View style={styles.desktopUnifiedBar}>
            <View style={styles.desktopHeaderRow} pointerEvents="box-none">
              {rowContent}
            </View>
          </View>
        ) : (
          <GlassSurface blurred style={styles.unifiedHeaderBar}>
            <View style={styles.headerTop} pointerEvents="box-none">
              {rowContent}
            </View>
          </GlassSurface>
        )
      ) : (
        <View style={styles.headerTop} pointerEvents="box-none">
          {rowContent}
        </View>
      )}
    </View>
  );
  return (showCamera || isDesktopWeb) ? <ForceScheme scheme="dark">{headerEl}</ForceScheme> : headerEl;
};

const useStyles = makeStyles((color) => ({
  header: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 100,
    height: HEADER_HEIGHT,
    paddingTop: HEADER_PAD_TOP,
    paddingBottom: HEADER_PAD_BOTTOM,
    paddingHorizontal: space.md,
  },
  unifiedHeaderBar: {
    height: TOUCH,
    borderRadius: 0,
    paddingHorizontal: 4,
    justifyContent: 'center',
  },
  headerTop: {
    height: TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  rightButtons: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  rightBtnGap: {
    marginRight: 4,
  },
  centerSlot: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerPillGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    maxWidth: '100%',
  },
  centerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    height: 32,
    minHeight: 32,
    maxWidth: '100%',
    flexShrink: 1,
    paddingHorizontal: 10,
    borderRadius: 0,
    overflow: 'hidden',
  },
  centerPillText: {
    fontSize: 11.5,
    lineHeight: 14,
    fontWeight: '800',
    includeFontPadding: false,
    color: TEXT_DARK,
    flexShrink: 1,
  },
  centerCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 0,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    height: TOUCH,
    minHeight: TOUCH,
    minWidth: TOUCH,
    maxWidth: 132,
    flexShrink: 1,
    paddingHorizontal: 10,
    borderRadius: 0,
    overflow: 'hidden',
  },
  barSlotBtn: {
    height: 34,
    minHeight: 34,
    maxWidth: 164,
    paddingHorizontal: 8,
  },
  cameraAzPill: {
    maxWidth: 184,
    paddingLeft: 8,
    paddingRight: 10,
  },
  pillText: { fontSize: 11.5, lineHeight: 14, fontWeight: '700', includeFontPadding: false, color: color.text, flexShrink: 1 },
  tempText: { fontFamily: monoFont, fontSize: 10.5, lineHeight: 13, fontWeight: '700', opacity: 0.82, includeFontPadding: false, flexShrink: 0 },
  circleBtn: {
    width: TOUCH,
    height: TOUCH,
    borderRadius: 0,
    overflow: 'hidden',
    justifyContent: 'center',
    alignItems: 'center',
  },
  barIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 0,
  },
  solidSurface: {
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.panel,
  },
  dotBadge: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 6,
    height: 6,
    borderRadius: 0,
  },
  desktopHeader: { height: undefined, paddingTop: 12, paddingBottom: 0, paddingHorizontal: 16, alignItems: 'center' },
  desktopUnifiedBar: {
    width: '100%', maxWidth: 1220, height: 44, borderRadius: 14, paddingHorizontal: 10, justifyContent: 'center',
    backgroundColor: 'rgba(11, 18, 32, 0.78)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.24)',
    ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(16px)', boxShadow: '0 10px 28px rgba(0, 0, 0, 0.36)' } as any) : null),
  },
  desktopHeaderRow: { height: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  desktopPlacePill: {
    height: 30, minHeight: 30, maxWidth: 260, paddingHorizontal: 10, borderRadius: 9,
    backgroundColor: 'rgba(30, 41, 59, 0.72)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.18)',
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  desktopKbdHint: {
    fontFamily: monoFont, fontSize: 10, fontWeight: '700', color: '#94A3B8',
    backgroundColor: 'rgba(15, 23, 42, 0.55)', paddingHorizontal: 4, paddingVertical: 1, borderRadius: 4, marginLeft: 2,
  },
  desktopCenterPill: {
    height: 30, minHeight: 30, borderRadius: 9, backgroundColor: 'rgba(30, 41, 59, 0.78)', borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.38)', ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  desktopCenterCloseBtn: {
    width: 30, height: 30, borderRadius: 9, backgroundColor: 'rgba(30, 41, 59, 0.78)', borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.2)', ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  desktopIconBtn: {
    width: 30, height: 30, borderRadius: 9, backgroundColor: 'rgba(30, 41, 59, 0.72)', borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.18)', ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  desktopSettingsPill: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, height: 30, paddingHorizontal: 10,
    borderRadius: 9, backgroundColor: 'rgba(30, 41, 59, 0.72)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.2)',
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  desktopSettingsText: { fontSize: 11.5, fontWeight: '700', color: '#E2E8F0' },
}));
