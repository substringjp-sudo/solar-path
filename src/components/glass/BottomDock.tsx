/**
 * BottomDock.tsx — 시뮬레이션 · 샌드박스 · 사진 · 천체 · 타임랩스가 함께 쓰는 단일 하단 컨트롤러.
 *
 * 구조(위에서 아래로 모든 모드 100% 동일한 높이 · 모양):
 *  1. 손잡이 줄 (`DockSheet` handle) + 펼침 시트 (`expanded`)
 *  2. 1줄 칩 슬롯 (`chips-row`, 높이 28px 고정 — 배율 다이얼 + 칩들)
 *  3. 시간 자 (`TimeRuler` — 왼쪽 날짜 휠 `dateShort` · 가운데 시각 `HH:mm` · 오른쪽 `지금`)
 *  4. 셔터 줄 (`shutter-row` — 왼쪽 48×48 원형 유리 버튼 · 가운데 78×78 아이콘 셔터 또는 조이스틱 · 오른쪽 48×48 원형 유리 버튼)
 *  5. 모드 줄 (`ModeStrip` — 데이터 · 시뮬레이션 · 샌드박스 · 사진 · 천체 · 타임랩스)
 */
import React from 'react';
import { Animated, Easing, Pressable, StyleSheet, View } from 'react-native';
import { DockCollapseContext, DockSheet } from './DockSheet';
import { SunsetShutterGlyph, type SunsetShutterVariant } from './SunsetShutterGlyph';
import { useGlassInk } from './useGlassTone';
import { RingButton, type OrnamentSubject } from '../ui/RingParts';
import { CHIP_MIN_H, GlassChip } from './GlassChip';
import { DockRulerSlideWrap, DockSlideSlot } from './DockSlideSlot';
import { getLastModeSlideDir, ModeStrip } from './ModeStrip';
import { TimeRuler } from './TimeRuler';
import { ZoomDialPill } from './ZoomDialPill';
import { color as DARK } from '../../theme/tokens';
import { RING } from '../../theme/glassTokens';

const SHUTTER_INNER_SIZE = 78 - 2 * (RING.stroke + RING.gap);
import type { DockStage } from '../../utils/ui/dockStages';
import type { AppMode } from '../../utils/ui/modeStrip';
import { dateShort, shiftDays, type ScoreSample } from '../../utils/time/timeRuler';
import type { Language } from '../../utils/ui/i18n';

export interface BottomDockChip {
  id: string;
  testID?: string;
  label: string;
  icon?: React.ReactNode;
  mono?: boolean;
  active?: boolean;
  expanded?: boolean;
  accessibilityLabel?: string;
  onPress: () => void;
}

export interface BottomDockRulerProps {
  timeMs: number;
  tz: number;
  nowMs: number;
  onDragStart?: () => void;
  onChange: (ms: number) => void;
  onCommit?: (ms: number) => void;
  onDayShift?: (nextMs: number) => void;
  onDayDragStart?: () => void;
  onDayPreview?: (ms: number) => void;
  onDayCommit?: (ms: number) => void;
  onDatePress?: () => void;
  sunsetMs?: number | null;
  sunsetLabel?: string;
  scoreSamples?: readonly ScoreSample[] | null;
  showNow?: boolean;
  onNow?: () => void;
  live?: boolean;
}

export interface BottomDockSideAction {
  testID?: string;
  icon: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  /** 값의 주제를 알려 주는 모서리 장식. */
  ornament?: OrnamentSubject;
  accessibilityLabel: string;
  onPress?: () => void;
}

export interface BottomDockProps {
  language: Language;
  stage: DockStage;
  onStageChange: (s: DockStage) => void;
  expanded?: React.ReactNode | ((maxH: number) => React.ReactNode);
  midMaxH?: number;
  fitContent?: boolean;
  /** true 면 손잡이와 펼침/접기 제스처를 숨겨 하단 네비게이터를 항상 고정합니다. */
  hideHandle?: boolean;
  screenH?: number;
  onDockHeight?: (h: number) => void;
  onDraggingChange?: (dragging: boolean) => void;
  /** 1줄 칩 왼쪽에 놓을 배율 슬라이더(카메라 모드) */
  zoomDial?: {
    magnification: number;
    onChange: (mag: number) => void;
  } | null;
  /** 1줄 칩 목록(모든 모드에서 1줄 유지) */
  chips: readonly BottomDockChip[];
  /** 시간 자(모든 하늘/카메라 모드에서 동일한 모양으로 표시, customRuler 제공 시 생략 가능) */
  ruler?: BottomDockRulerProps;
  /** 샌드박스 통합 다이얼 등 기본 TimeRuler 를 대체할 커스텀 슬라이더 */
  customRuler?: React.ReactNode;
  /** 셔터 줄 왼쪽 48×48 원형 유리 버튼 */
  leftAction: BottomDockSideAction;
  /** 현재위치 버튼(leftAction) 왼쪽 여백에 놓는 보조 정보(기온·습도·날씨 등) */
  leftExtra?: React.ReactNode;
  /** 셔터 줄 오른쪽 48×48 원형 유리 버튼 */
  rightAction: BottomDockSideAction;
  /** 장면 저장 버튼(rightAction) 오른쪽 여백에 놓는 보조 정보(구름·미세·초미세 등) */
  rightExtra?: React.ReactNode;
  shutterLabel: string;
  shutterInner: React.ReactNode;
  shutterColor?: string;
  shutterBusy?: boolean;
  /** 'sunset' 이면 원형 링·안쪽 원 대신 노을 모양(SunsetShutterGlyph)으로 그립니다. */
  shutterShape?: 'circle' | 'sunset';
  shutterVariant?: SunsetShutterVariant;
  onShutter: () => void;
  stripMode: AppMode;
  stripModes: readonly AppMode[];
  onPickMode: (m: AppMode) => void;
}

export interface DockSnapshot {
  mode: AppMode;
  hasChips: boolean;
  chipsNode: React.ReactNode;
  leftNode: React.ReactNode;
  rightNode: React.ReactNode;
  shutterNode: React.ReactNode;
}

let lastDockSnapshot: DockSnapshot | null = null;

/** CameraFrame 등 별도 하단 독에서 데이터/하늘 탭으로 넘어올 때도 버튼 전환 애니메이션이 이어지도록 직전 스냅샷을 기록합니다. */
export function recordExternalDockSnapshot(snapshot: DockSnapshot): void {
  lastDockSnapshot = snapshot;
}

export const BottomDock: React.FC<BottomDockProps> = ({
  language,
  stage,
  onStageChange,
  expanded,
  midMaxH,
  fitContent = true,
  hideHandle = false,
  screenH,
  onDockHeight,
  onDraggingChange,
  zoomDial = null,
  chips,
  ruler,
  customRuler,
  leftAction,
  leftExtra,
  rightAction,
  rightExtra,
  shutterLabel,
  shutterInner,
  shutterColor,
  shutterBusy = false,
  shutterShape = 'circle',
  shutterVariant = 'sun',
  onShutter,
  stripMode,
  stripModes,
  onPickMode,
}) => {
  const SHUTTER_SLIDE_PX = 76;
  const [chipsW, setChipsW] = React.useState(360);
  const slideAnim = React.useRef(new Animated.Value(0)).current;
  const ink = useGlassInk();
  const curShutterBg = shutterColor ?? DARK.accent;
  const chipsContent = (
    <>
      {zoomDial ? (
        <ZoomDialPill
          magnification={zoomDial.magnification}
          onChange={zoomDial.onChange}
          language={language}
        />
      ) : null}
      {chips.map(c => (
        <GlassChip
          key={c.id}
          testID={c.testID ?? `chip-${c.id}`}
          label={c.label}
          icon={c.icon}
          mono={c.mono}
          active={c.active}
          expanded={c.expanded}
          accessibilityLabel={c.accessibilityLabel}
          onPress={c.onPress}
        />
      ))}
    </>
  );

  const leftBtnNode = (
    <RingButton
      testID={leftAction.testID}
      active={leftAction.active}
      icon={leftAction.icon}
      ornament={leftAction.ornament}
      accessibilityLabel={leftAction.accessibilityLabel}
      onPress={leftAction.disabled ? undefined : leftAction.onPress}
    />
  );
  const rightBtnNode = (
    <RingButton
      testID={rightAction.testID}
      active={rightAction.active}
      icon={rightAction.icon}
      ornament={rightAction.ornament}
      accessibilityLabel={rightAction.accessibilityLabel}
      onPress={rightAction.disabled ? undefined : rightAction.onPress}
    />
  );
  const shutterVisual = shutterShape === 'sunset' ? (
    <SunsetShutterGlyph variant={shutterVariant} busy={shutterBusy} />
  ) : (
    <View style={[styles.shutterRing, { borderColor: `rgba(${ink.lineRGB.map(Math.round).join(',')},0.9)` }]}>
      <View style={[styles.shutterInner, { backgroundColor: curShutterBg }]}>
        {shutterInner}
      </View>
    </View>
  );

  const [slideState, setSlideState] = React.useState<{
    dir: -1 | 1;
    prevMode: AppMode;
    hasPrevChips: boolean;
    prevChips: React.ReactNode;
    prevLeft: React.ReactNode;
    prevRight: React.ReactNode;
    prevShutter: React.ReactNode;
  } | null>(null);
  const hasChips = Boolean(zoomDial || chips.length > 0);
  const latestRef = React.useRef({ mode: stripMode, hasChips, chipsContent, leftBtnNode, rightBtnNode, shutterVisual });
  latestRef.current = { mode: stripMode, hasChips, chipsContent, leftBtnNode, rightBtnNode, shutterVisual };

  React.useLayoutEffect(() => {
    const prev = lastDockSnapshot;
    const cur = latestRef.current;
    const isSimSandboxToggle =
      prev != null &&
      !prev.hasChips &&
      !cur.hasChips &&
      ((prev.mode === 'simulation' && stripMode === 'sandbox') ||
        (prev.mode === 'sandbox' && stripMode === 'simulation'));
    if (prev && prev.mode !== stripMode && !isSimSandboxToggle) {
      const prevIdx = stripModes.indexOf(prev.mode);
      const curIdx = stripModes.indexOf(stripMode);
      const dir: -1 | 0 | 1 =
        prevIdx >= 0 && curIdx >= 0 && prevIdx !== curIdx
          ? (curIdx > prevIdx ? 1 : -1)
          : getLastModeSlideDir();
      if (dir !== 0) {
        setSlideState({
          dir,
          prevMode: prev.mode,
          hasPrevChips: prev.hasChips,
          prevChips: prev.chipsNode,
          prevLeft: prev.leftNode,
          prevRight: prev.rightNode,
          prevShutter: prev.shutterNode,
        });
        slideAnim.stopAnimation();
        slideAnim.setValue(0);
        Animated.timing(slideAnim, {
          toValue: 1,
          duration: 420,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }).start(({ finished }) => {
          if (finished) setSlideState(null);
        });
      }
    }
    lastDockSnapshot = {
      mode: cur.mode,
      hasChips: cur.hasChips,
      chipsNode: cur.chipsContent,
      leftNode: cur.leftBtnNode,
      rightNode: cur.rightBtnNode,
      shutterNode: cur.shutterVisual,
    };
  }, [stripMode, stripModes, slideAnim]);

  if (lastDockSnapshot && lastDockSnapshot.mode === stripMode) {
    lastDockSnapshot = {
      mode: stripMode,
      hasChips,
      chipsNode: chipsContent,
      leftNode: leftBtnNode,
      rightNode: rightBtnNode,
      shutterNode: shutterVisual,
    };
  }

  const handleDayShift = (deltaDays: number) => {
    if (!ruler) return;
    const nextMs = shiftDays(ruler.timeMs, deltaDays);
    if (ruler.onDayShift) { ruler.onDayShift(nextMs); return; }
    ruler.onDragStart?.(); ruler.onChange(nextMs); ruler.onCommit?.(nextMs);
  };

  return (
    <DockSheet
      stage={stage}
      onStageChange={onStageChange}
      language={language}
      expanded={expanded}
      midMaxH={midMaxH}
      fitContent={fitContent}
      hideHandle={hideHandle}
      screenH={screenH}
      onFixedHeight={onDockHeight}
      onDraggingChange={onDraggingChange}
    >
      <DockCollapseContext.Consumer>
        {(collapseCtx) => (
          <>
            {(hasChips || slideState?.hasPrevChips) ? (
              <Animated.View
                testID="chips-row"
                pointerEvents={collapseCtx.collapsed ? 'none' : 'auto'}
                style={[
                  styles.chipsRow,
                  {
                    opacity: collapseCtx.collapseFadeOpacity,
                    transform: [{ translateY: collapseCtx.aboveTranslateY }],
                  },
                ]}
                onLayout={(e) => {
                  const w = e.nativeEvent.layout.width;
                  const h = e.nativeEvent.layout.height;
                  if (w > 0 && Math.abs(w - chipsW) > 4) setChipsW(w);
                  collapseCtx.reportChipsH(h);
                }}
              >
                {slideState ? (
                  <Animated.View
                    pointerEvents="none"
                    style={[
                      styles.chipsSlideSlot,
                      styles.chipsRowInner,
                      {
                        transform: [{
                          translateX: slideAnim.interpolate({
                            inputRange: [0, 1],
                            outputRange: [0, -slideState.dir * chipsW],
                          }),
                        }],
                        opacity: slideAnim.interpolate({
                          inputRange: [0, 0.75, 1],
                          outputRange: [1, 0.2, 0],
                        }),
                      },
                    ]}
                  >
                    {slideState.prevChips}
                  </Animated.View>
                ) : null}
                <Animated.View
                  style={[
                    styles.chipsRowInner,
                    slideState
                      ? {
                          transform: [{
                            translateX: slideAnim.interpolate({
                              inputRange: [0, 1],
                              outputRange: [slideState.dir * chipsW, 0],
                            }),
                          }],
                          opacity: slideAnim.interpolate({
                            inputRange: [0, 0.25, 1],
                            outputRange: [0, 0.85, 1],
                          }),
                        }
                      : null,
                  ]}
                >
                  {chipsContent}
                </Animated.View>
              </Animated.View>
            ) : null}

            {customRuler ? (
              <DockRulerSlideWrap slideAnim={slideAnim} dir={slideState && (slideState.prevMode === 'data' || stripMode === 'data') ? slideState.dir : null}>
                {customRuler}
              </DockRulerSlideWrap>
            ) : ruler ? (
              <TimeRuler
                timeMs={ruler.timeMs}
                tz={ruler.tz}
                nowMs={ruler.nowMs}
                language={language}
                live={ruler.live}
                onDragStart={ruler.onDragStart}
                onChange={ruler.onChange}
                onCommit={ruler.onCommit}
                sunsetMs={ruler.sunsetMs}
                sunsetLabel={ruler.sunsetLabel}
                scoreSamples={ruler.scoreSamples}
                dateText={dateShort(ruler.timeMs, ruler.tz, language)}
                onDatePress={ruler.onDatePress}
                onDayShift={handleDayShift}
                onDayDragStart={ruler.onDayDragStart}
                onDayPreview={ruler.onDayPreview}
                onDayCommit={ruler.onDayCommit}
                showNow={ruler.showNow}
                onNow={ruler.onNow}
              />
            ) : null}

            <Animated.View
              pointerEvents={collapseCtx.collapsed ? 'none' : 'auto'}
              style={{ opacity: collapseCtx.collapseFadeOpacity, gap: 2 }}
              onLayout={(e) => collapseCtx.reportBelowRulerH(e.nativeEvent.layout.height)}
            >
              {(() => {
                const hasSideExtra = Boolean(leftExtra || rightExtra);
                return (
                  <View testID="shutter-row" style={[styles.shutterRow, hasSideExtra ? styles.shutterRowWithExtra : null]}>
                    {hasSideExtra ? (
                      <View style={styles.sideSlotLeft}>
                        <View style={styles.leftExtraWrap}>{leftExtra}</View>
                        <DockSlideSlot size={48} slidePx={26} minScale={0.78} slideAnim={slideAnim} dir={slideState?.dir ?? null} prevNode={slideState?.prevLeft} disabled={leftAction.disabled}>
                          {leftBtnNode}
                        </DockSlideSlot>
                      </View>
                    ) : (
                      <DockSlideSlot size={48} slidePx={26} minScale={0.78} slideAnim={slideAnim} dir={slideState?.dir ?? null} prevNode={slideState?.prevLeft} disabled={leftAction.disabled}>
                        {leftBtnNode}
                      </DockSlideSlot>
                    )}

                    <Pressable
                      testID="shutter"
                      accessibilityRole="button"
                      accessibilityLabel={shutterLabel}
                      disabled={shutterBusy}
                      onPress={onShutter}
                      style={[styles.shutterSunset, shutterBusy && styles.disabled]}
                    >
                      {shutterShape === 'sunset' ? (
                        shutterVisual
                      ) : (
                        <DockSlideSlot size={78} slidePx={SHUTTER_SLIDE_PX * 0.58} minScale={0.8} slideAnim={slideAnim} dir={slideState?.dir ?? null} prevNode={slideState?.prevShutter} rounded>
                          {shutterVisual}
                        </DockSlideSlot>
                      )}
                    </Pressable>

                    {hasSideExtra ? (
                      <View style={styles.sideSlotRight}>
                        <DockSlideSlot size={48} slidePx={26} minScale={0.78} slideAnim={slideAnim} dir={slideState?.dir ?? null} prevNode={slideState?.prevRight} disabled={rightAction.disabled}>
                          {rightBtnNode}
                        </DockSlideSlot>
                        <View style={styles.rightExtraWrap}>{rightExtra}</View>
                      </View>
                    ) : (
                      <DockSlideSlot size={48} slidePx={26} minScale={0.78} slideAnim={slideAnim} dir={slideState?.dir ?? null} prevNode={slideState?.prevRight} disabled={rightAction.disabled}>
                        {rightBtnNode}
                      </DockSlideSlot>
                    )}
                  </View>
                );
              })()}

              <ModeStrip mode={stripMode} modes={stripModes} language={language} onPick={onPickMode} />
            </Animated.View>
          </>
        )}
      </DockCollapseContext.Consumer>
    </DockSheet>
  );
};

const styles = StyleSheet.create({
  chipsRow: {
    minHeight: CHIP_MIN_H,
    position: 'relative',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  chipsRowInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexWrap: 'nowrap',
    gap: 6,
    paddingHorizontal: 10,
  },
  chipsSlideSlot: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  },
  shutterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
  },
  shutterRowWithExtra: {
    paddingHorizontal: 12,
  },
  sideSlotLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingRight: 10,
  },
  leftExtraWrap: {
    flex: 1,
    minWidth: 0,
    alignItems: 'flex-start',
    justifyContent: 'center',
    paddingRight: 8,
  },
  sideSlotRight: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    paddingLeft: 10,
  },
  rightExtraWrap: {
    flex: 1,
    minWidth: 0,
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingLeft: 8,
  },
  sideWrap: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  sideInner: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  slotAbs: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterStage: {
    width: 78,
    height: 78,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  round48: {
    width: 48,
    minHeight: 48,
    borderRadius: 0,
    paddingHorizontal: 0,
  },
  shutterRing: {
    width: 78,
    height: 78,
    borderRadius: 39,
    borderWidth: RING.stroke,
    borderColor: 'rgba(255,255,255,0.9)',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  shutterSunset: { width: 78, height: 78, alignItems: 'center', justifyContent: 'center' },
  shutterClip: {
    width: SHUTTER_INNER_SIZE,
    height: SHUTTER_INNER_SIZE,
    borderRadius: SHUTTER_INNER_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  shutterInner: {
    width: SHUTTER_INNER_SIZE,
    height: SHUTTER_INNER_SIZE,
    borderRadius: SHUTTER_INNER_SIZE / 2,
    backgroundColor: DARK.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterCircleAbs: {
    position: 'absolute',
  },
  disabled: {
    opacity: 0.45,
  },
});
