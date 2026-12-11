/**
 * LayerControlModal.tsx
 *
 * 3D 시뮬레이션 뷰의 천체 · 대기 · 도시 · 안내 레이어를 다이얼 탭 스타일의 ON/OFF 타일로
 * 제어하고, 별(별 밝기) · 주변 건물(먼 건물 불러오기)은 활성화된 상자 안에서 확장 조절하는 시트.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, View, Text, Modal, ScrollView, Alert } from 'react-native';
import type { LayerState, SkySettings } from '../../engine/scene/skySettingsTypes';
import type { FarStatus } from '../SkyScreen/SandboxPanel';
import { SheetHeader, SectionLabel } from '../ui/SettingsKit';
import { GenericSlider } from '../GenericSlider';
import { GlassSurface } from '../glass/GlassSurface';
import { useCelestialStore } from '../../store/useCelestialStore';
import { t, L3 } from '../../utils/ui/i18n';
import { Sun, Moon, Sparkles, Star, Cloud, Navigation, Milestone, Building, Building2, Info, type LucideIcon } from '../ui/icons';
import { dataColor as DARK_DATA, radius, mono, tint } from '../../theme/tokens';
import { RING } from '../../theme/glassTokens';
import { PressScale } from '../ui';
import { OVERLAY_THEME, makeStyles, useThemeColors } from '../../theme/useTheme';

interface LayerControlModalProps {
  visible: boolean;
  onClose: () => void;
  layers: LayerState;
  onToggleLayer: (key: keyof LayerState) => void;
  skySettings: SkySettings;
  onChangeSkySettings: (next: Partial<SkySettings>) => void;
  far?: { status: FarStatus | null; onLoad: () => void };
  theme: any;
}

interface LayerTileDef {
  key: keyof LayerState;
  label: string;
  Icon: LucideIcon;
  tone: string;
  fullWidth?: boolean;
}

interface ToneInk {
  text: string;
  subText: string;
  watermark: string;
  divider: string;
  innerBg: string;
  btnBg: string;
  btnText: string;
  sliderFill: string;
  sliderKnob: string;
}

const fmtMB = (b: number) => `${(b / 1048576).toFixed(b >= 10485760 ? 0 : 1)} MB`;
const BRIGHT_MIN = 0.2;
const BRIGHT_MAX = 2.0;

/** 배경색(hex)의 밝기에 맞춰 글자·워터마크·내부 컨트롤 대비색을 결정합니다. */
function toneContrast(hex: string): ToneInk {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum > 0.42) {
    return {
      text: '#0B1220',
      subText: 'rgba(11, 18, 32, 0.72)',
      watermark: lum > 0.72 ? 'rgba(11, 18, 32, 0.14)' : 'rgba(255, 255, 255, 0.34)',
      divider: 'rgba(11, 18, 32, 0.14)',
      innerBg: 'rgba(11, 18, 32, 0.10)',
      btnBg: '#0B1220',
      btnText: '#F8FAFC',
      sliderFill: '#0B1220',
      sliderKnob: '#0B1220',
    };
  }
  return {
    text: '#F8FAFC',
    subText: 'rgba(248, 250, 252, 0.78)',
    watermark: 'rgba(255, 255, 255, 0.26)',
    divider: 'rgba(255, 255, 255, 0.20)',
    innerBg: 'rgba(0, 0, 0, 0.18)',
    btnBg: '#F8FAFC',
    btnText: '#0B1220',
    sliderFill: '#F8FAFC',
    sliderKnob: '#F8FAFC',
  };
}

const LayerTile: React.FC<{
  item: LayerTileDef;
  active: boolean;
  onToggle: () => void;
  onInfo?: () => void;
  children?: React.ReactNode;
}> = ({ item, active, onToggle, onInfo, children }) => {
  const DARK = useThemeColors();
  const styles = useStyles();
  const Icon = item.Icon;
  const toneInk = toneContrast(item.tone);

  // 색 · 여백 · 펼침 높이(레이아웃 속성이라 JS 구동) / 배경 아이콘 · 눌림(변형만이라 네이티브 구동)을 나눠 둡니다.
  const sel = useRef(new Animated.Value(active ? 1 : 0)).current;
  const pop = useRef(new Animated.Value(active ? 1 : 0)).current;
  const press = useRef(new Animated.Value(0)).current;
  const hasBody = !!children;
  const [bodyH, setBodyH] = useState(0);
  const [bodyMounted, setBodyMounted] = useState(active && hasBody);
  useEffect(() => {
    if (active && hasBody) setBodyMounted(true);
    Animated.timing(sel, {
      toValue: active ? 1 : 0,
      duration: active ? 320 : 240,
      easing: active ? Easing.out(Easing.cubic) : Easing.inOut(Easing.cubic),
      useNativeDriver: false,
    }).start(({ finished }) => { if (finished && !active) setBodyMounted(false); });
    // 켤 때는 통통 튀며 들어오고, 끌 때는 빠르게 빠져나감
    if (active) Animated.spring(pop, { toValue: 1, friction: 6, tension: 70, useNativeDriver: true }).start();
    else Animated.timing(pop, { toValue: 0, duration: 200, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start();
  }, [active, hasBody, sel, pop]);
  const onPressIn = () => Animated.spring(press, { toValue: 1, friction: 7, tension: 160, useNativeDriver: true }).start();
  const onPressOut = () => Animated.spring(press, { toValue: 0, friction: 5, tension: 120, useNativeDriver: true }).start();

  const pad = sel.interpolate({ inputRange: [0, 1], outputRange: [0, RING.gap] });
  const off = sel.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
  const offX = sel.interpolate({ inputRange: [0, 1], outputRange: [0, -10] });
  const onX = sel.interpolate({ inputRange: [0, 1], outputRange: [10, 0] });
  const bodyHeight = sel.interpolate({ inputRange: [0, 1], outputRange: [0, bodyH] });
  const markScale = pop.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] });
  const markX = pop.interpolate({ inputRange: [0, 1], outputRange: [-90, 0] });
  const markY = pop.interpolate({ inputRange: [0, 1], outputRange: [16, 0] });
  const markRot = pop.interpolate({ inputRange: [0, 1], outputRange: ['-24deg', '0deg'] });
  const markOpacity = pop.interpolate({ inputRange: [0, 0.35, 1], outputRange: [0, 0.6, 1], extrapolate: 'clamp' });
  const tileScale = press.interpolate({ inputRange: [0, 1], outputRange: [1, 0.965] });

  return (
    <Animated.View style={[styles.tileOuter, item.fullWidth && styles.tileFullWidth, { transform: [{ scale: tileScale }] }]}>
      <Animated.View
        style={[
          styles.tileRing,
          {
            backgroundColor: tint(DARK.text, 0.08),
            borderColor: active ? tint(item.tone, 0.50) : tint(DARK.text, 0.12),
            padding: pad,
          },
        ]}
      >
        <View style={styles.tileCore}>
          <Animated.View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, { backgroundColor: item.tone, opacity: sel }]}
          />
          <Animated.View
            pointerEvents="none"
            style={[
              styles.tileWatermark,
              { opacity: markOpacity, transform: [{ translateX: markX }, { translateY: markY }, { rotate: markRot }, { scale: markScale }] },
            ]}
          >
            <Icon size={58} color={toneInk.watermark} strokeWidth={1.6} />
          </Animated.View>

          <Pressable
            testID={`layer-tile-${item.key}`}
            onPress={onToggle}
            onPressIn={onPressIn}
            onPressOut={onPressOut}
            accessibilityRole="switch"
            accessibilityState={{ checked: active }}
            accessibilityLabel={item.label}
            style={({ pressed }) => [styles.tileHeader, pressed && { opacity: 0.86 }]}
          >
            <View style={styles.tileTitleSlot}>
              <Animated.View pointerEvents="none" style={[styles.tileTitleOff, { opacity: off, transform: [{ translateX: offX }] }]}>
                <Icon size={15} color={DARK.textMute} strokeWidth={RING.stroke} />
                <Text style={[styles.tileLabel, { color: DARK.textMute }]} numberOfLines={1}>
                  {item.label}
                </Text>
              </Animated.View>
              <Animated.View pointerEvents="none" style={[styles.tileTitleOn, { opacity: sel, transform: [{ translateX: onX }] }]}>
                <Text style={[styles.tileLabelOn, { color: toneInk.text }]} numberOfLines={1}>
                  {item.label}
                </Text>
              </Animated.View>
            </View>
            {onInfo ? (
              <PressScale
                onPress={onInfo}
                hitSlop={8}
                style={[styles.infoBtn, active && { backgroundColor: toneInk.innerBg }]}
              >
                <Info size={13} color={active ? toneInk.text : DARK.textDim} />
              </PressScale>
            ) : null}
          </Pressable>

          {bodyMounted && children ? (
            // 펼침: 안쪽 내용 높이를 재서 0 ↔ 높이로 부드럽게(다른 타일도 같이 밀려 내려감)
            <Animated.View style={{ height: bodyH ? bodyHeight : undefined, opacity: sel, overflow: 'hidden' }}>
              <View
                onLayout={e => { const h = Math.ceil(e.nativeEvent.layout.height); if (h > 0 && Math.abs(h - bodyH) > 1) setBodyH(h); }}
                style={[styles.tileBody, { borderTopColor: toneInk.divider, backgroundColor: toneInk.innerBg }, bodyH ? styles.tileBodyMeasured : null]}
              >
                {children}
              </View>
            </Animated.View>
          ) : null}
        </View>
      </Animated.View>
    </Animated.View>
  );
};

export const LayerControlModal: React.FC<LayerControlModalProps> = ({
  visible,
  onClose,
  layers,
  onToggleLayer,
  skySettings,
  onChangeSkySettings,
  far,
}) => {
  const DARK = useThemeColors();
  const styles = useStyles();
  const language = useCelestialStore((st) => st.language);
  const expertMode = useCelestialStore((st) => st.expertMode);

  const groups: { id: string; title: string; items: LayerTileDef[] }[] = [
    {
      id: 'celestial',
      title: L3(language, '천체', 'Celestial', '天体'),
      items: [
        { key: 'sun', label: t('sunLabel', language), Icon: Sun, tone: DARK.sun },
        { key: 'moon', label: t('moonLabel', language), Icon: Moon, tone: DARK.moon },
        { key: 'milkyway', label: t('layerMilky', language), Icon: Milestone, tone: DARK_DATA.milkyway },
        { key: 'planets', label: t('layerPlanets', language), Icon: Star, tone: DARK_DATA.planets },
        { key: 'stars', label: t('layerStars', language), Icon: Sparkles, tone: DARK_DATA.stars, fullWidth: true },
      ],
    },
    {
      id: 'environment',
      title: L3(language, '대기 · 도시', 'Atmosphere & City', '大気・都市'),
      items: [
        { key: 'clouds', label: t('layerClouds', language), Icon: Cloud, tone: DARK.cloud },
        { key: 'cityLights', label: t('layerCity', language), Icon: Building2, tone: DARK_DATA.cityLights },
        { key: 'buildings', label: t('layerBuildings', language), Icon: Building, tone: DARK_DATA.qOvercast, fullWidth: true },
      ],
    },
    {
      id: 'guides',
      title: L3(language, '안내', 'Guides', 'ガイド'),
      items: [
        { key: 'paths', label: t('layerPaths', language), Icon: Navigation, tone: DARK_DATA.paths, fullWidth: true },
      ],
    },
  ];

  const allKeys = groups.flatMap((g) => g.items.map((it) => it.key));
  const activeCount = allKeys.filter((k) => Boolean(layers[k])).length;
  const brightnessPct = ((skySettings.starBrightness - BRIGHT_MIN) / (BRIGHT_MAX - BRIGHT_MIN)) * 100;
  const starsInk = toneContrast(DARK_DATA.stars);
  const buildingsInk = toneContrast(DARK_DATA.qOvercast);

  const enableAll = () => {
    for (const k of allKeys) {
      if (!layers[k]) onToggleLayer(k);
    }
  };

  const showBuildingInfo = () => {
    Alert.alert(
      t('layerBuildings', language),
      L3(
        language,
        '대략적인 건물 분포를 확인하기 위한 참고용 기능입니다. 주요 건물 위주로 표시될 수 있으며, 실제 건물의 형태·높이와는 다를 수 있습니다.',
        'This is a reference view for approximate building distribution. Only major buildings may appear, and shapes or heights may differ from reality.',
        'おおよその建物分布を確認するための参考表示です。主要な建物のみ表示される場合があり、実際の建物の形や高さとは異なることがあります。',
      ),
    );
  };

  const renderTileExtra = (key: keyof LayerState): React.ReactNode => {
    if (key === 'stars') {
      return (
        <View style={styles.innerControl}>
          <View style={styles.innerHeader}>
            <Text style={[styles.innerTitle, { color: starsInk.text }]}>{t('starBrightness', language)}</Text>
            <Text style={[styles.innerValue, { color: starsInk.text }]}>×{skySettings.starBrightness.toFixed(2)}</Text>
          </View>
          <GenericSlider
            value={Math.max(0, Math.min(100, brightnessPct))}
            onChange={(p: number) =>
              onChangeSkySettings({
                starBrightness: BRIGHT_MIN + (p / 100) * (BRIGHT_MAX - BRIGHT_MIN),
              })
            }
            theme={OVERLAY_THEME}
            fillColor={starsInk.sliderFill}
            knobColor={starsInk.sliderKnob}
            thin
          >
            <Text style={[styles.knobText, { color: starsInk.btnText }]}>×{skySettings.starBrightness.toFixed(2)}</Text>
          </GenericSlider>
        </View>
      );
    }
    if (key === 'buildings' && expertMode && far) {
      const loading = far.status?.state === 'loading';
      return (
        <View style={styles.innerControl}>
          <View style={styles.farTopRow}>
            <Text style={[styles.innerTitle, { color: buildingsInk.text }]}>
              {L3(language, '먼 건물 (1~30 km)', 'Far buildings (1–30 km)', '遠くの建物 (1〜30 km)')}
            </Text>
            <PressScale
              onPress={loading ? undefined : far.onLoad}
              activeOpacity={0.7}
              style={[
                styles.farBtn,
                { backgroundColor: loading ? buildingsInk.divider : buildingsInk.btnBg },
              ]}
            >
              <Text style={[styles.farBtnText, { color: loading ? buildingsInk.subText : buildingsInk.btnText }]}>
                {loading
                  ? L3(language, '받는 중…', 'Loading…', '読込中…')
                  : far.status?.state === 'done'
                    ? (far.status.truncated
                      ? L3(language, '더 불러오기', 'Load more', 'さらに読む')
                      : L3(language, '다시 받기', 'Reload', '再読込'))
                    : L3(language, '보는 방향 불러오기', 'Load view', '視線方向を読む')}
              </Text>
            </PressScale>
          </View>
          <Text style={[styles.farStatus, { color: buildingsInk.subText }]} numberOfLines={2}>
            {far.status?.state === 'loading' && `${far.status.tilesDone}/${far.status.tilesTotal}${L3(language, '장', ' tiles', '枚')} · ${fmtMB(far.status.bytes)}`}
            {far.status?.state === 'done' && `${L3(language, '건물', 'Buildings', '建物')} ${far.status.buildings ?? 0}${L3(language, '채', '', '棟')} · ${fmtMB(far.status.bytes)}${far.status.truncated ? ` · ${L3(language, '한도에서 멈춤 (다시 누르면 이어 받아요)', 'paused at limit (tap again to continue)', '上限で停止（もう一度押すと続きを読みます）')}` : ''}${far.status.failed ? ` · ${L3(language, `실패 ${far.status.failed}장`, `${far.status.failed} failed`, `失敗${far.status.failed}枚`)}` : ''}`}
            {far.status?.state === 'off' && L3(language, '지형을 아직 못 받았어요', 'Terrain is not loaded yet', '地形をまだ受信していません')}
            {far.status?.state === 'error' && L3(language, '받지 못했어요', 'Could not load', '読み込めませんでした')}
            {!far.status && L3(language, '샌드박스 전용 · 현재 보는 방향의 먼 랜드마크를 불러옵니다', 'Sandbox only · loads distant landmarks in the current view direction', 'サンドボックス専用・現在の視線方向の遠いランドマークを読み込みます')}
          </Text>
        </View>
      );
    }
    return null;
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        {/* 배경 닫기 영역은 형제로 분리: 패널을 터치 가능 부모로 감싸면 목록 스크롤이 토글 영역에서만 먹힙니다 */}
        <PressScale style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <GlassSurface blurred style={styles.modalContainer}>
          <View style={styles.grabber} />
          <SheetHeader
            title={t('layerTitle', language)}
            subtitle={t('layerSubtitle', language)}
            onClose={onClose}
            right={(
              <View style={styles.headerMeta}>
                <View style={styles.countBadge}>
                  <Text style={styles.countText}>{activeCount}/{allKeys.length}</Text>
                </View>
                {activeCount < allKeys.length ? (
                  <PressScale onPress={enableAll} style={styles.allOnBtn}>
                    <Text style={styles.allOnText}>{L3(language, '모두 켜기', 'All on', 'すべてON')}</Text>
                  </PressScale>
                ) : null}
              </View>
            )}
          />

          <View style={styles.layerListContainer}>
            <ScrollView style={styles.layerScrollList} showsVerticalScrollIndicator={false} nestedScrollEnabled>
              {groups.map((group, idx) => (
                <View key={group.id} style={idx === 0 ? styles.firstSection : undefined}>
                  <SectionLabel
                    trailing={`${group.items.filter((it) => layers[it.key]).length}/${group.items.length}`}
                  >
                    {group.title}
                  </SectionLabel>
                  <View style={styles.grid}>
                    {group.items.map((item) => (
                      <LayerTile
                        key={item.key}
                        item={item}
                        active={Boolean(layers[item.key])}
                        onToggle={() => onToggleLayer(item.key)}
                        onInfo={item.key === 'buildings' ? showBuildingInfo : undefined}
                      >
                        {renderTileExtra(item.key)}
                      </LayerTile>
                    ))}
                  </View>
                </View>
              ))}
            </ScrollView>
          </View>
        </GlassSurface>
      </View>
    </Modal>
  );
};

const useStyles = makeStyles((DARK) => ({
  backdrop: {
    flex: 1,
    backgroundColor: DARK.scrim,
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  modalContainer: {
    width: '100%',
    maxWidth: 520,
    maxHeight: '86%',
    borderRadius: 0,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 24,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -8 },
    shadowOpacity: 0.35,
    shadowRadius: 20,
    elevation: 14,
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: tint(DARK.text, 0.28),
    marginBottom: 10,
  },
  headerMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  countBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: tint(DARK.text, 0.08),
    borderWidth: 1,
    borderColor: tint(DARK.text, 0.14),
  },
  countText: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: mono,
    color: DARK.textDim,
  },
  allOnBtn: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radius.pill,
    backgroundColor: tint(DARK.accent, 0.18),
    borderWidth: 1,
    borderColor: tint(DARK.accent, 0.45),
  },
  allOnText: {
    fontSize: 11,
    fontWeight: '700',
    color: DARK.accent,
  },
  layerListContainer: {
    maxHeight: 540,
  },
  layerScrollList: {
    flexGrow: 0,
  },
  firstSection: {
    marginTop: -8,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  tileOuter: {
    width: '48.6%',
    flexGrow: 1,
    minWidth: 136,
  },
  tileFullWidth: {
    width: '100%',
  },
  tileRing: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: 'hidden',
  },
  tileCore: {
    borderRadius: 11,
    overflow: 'hidden',
  },
  tileWatermark: {
    position: 'absolute',
    right: -14,
    top: -8,
  },
  tileHeader: {
    minHeight: 48,
    paddingHorizontal: 13,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  tileTitleSlot: {
    flex: 1,
    minHeight: 20,
    justifyContent: 'center',
  },
  tileTitleOff: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  tileTitleOn: {
    ...StyleSheet.absoluteFillObject,
    flexDirection: 'row',
    alignItems: 'center',
  },
  tileLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  tileLabelOn: {
    fontSize: 13.5,
    fontWeight: '800',
    letterSpacing: -0.1,
  },
  infoBtn: {
    padding: 4,
    borderRadius: radius.pill,
    zIndex: 2,
  },
  tileBodyMeasured: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
  },
  tileBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  innerControl: {
    gap: 6,
  },
  innerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  innerTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  innerValue: {
    fontSize: 12,
    fontWeight: '800',
    fontFamily: mono,
  },
  knobText: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: mono,
    letterSpacing: -0.2,
  },
  farTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  farBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.sm,
  },
  farBtnText: {
    fontSize: 11,
    fontWeight: '800',
  },
  farStatus: {
    fontSize: 11,
    lineHeight: 15,
  },
}));
