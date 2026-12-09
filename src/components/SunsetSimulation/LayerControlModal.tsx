/**
 * LayerControlModal.tsx
 *
 * 3D 시뮬레이션 뷰의 천체 및 환경 레이어(해, 달, 별, 은하수, 행성, 구름, 궤적/그림자)를
 * 각각 ON/OFF 선택하고, 도트 모드와 별의 밝기·한계등급을 조절하는 팝업 컴포넌트.
 */
import React from 'react';
import { StyleSheet, View, Text, Modal, ScrollView, Alert } from 'react-native';
import type { LayerState, SkySettings } from '../../engine/scene/skySettingsTypes';
import type { FarStatus } from '../SkyScreen/SandboxPanel';
import { SheetHeader, ToggleRow, type ToggleGlyph } from '../ui/SettingsKit';
import { GenericSlider } from '../GenericSlider';
import { useCelestialStore } from '../../store/useCelestialStore';
import { t, L3, type Language } from '../../utils/ui/i18n';
import { Sun, Moon, Sparkles, Star, Cloud, Navigation, X, Milestone, Building, Building2, Info } from 'lucide-react-native';
import { color as DARK, dataColor as DARK_DATA, radius, mono, tint } from '../../theme/tokens';
import { PressScale } from '../ui';
import { OVERLAY_THEME, makeStyles, useThemeColors } from '../../theme/useTheme';
import { RING } from '../../theme/glassTokens';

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

const fmtMB = (b: number) => `${(b / 1048576).toFixed(b >= 10485760 ? 0 : 1)} MB`;

const BRIGHT_MIN = 0.2;
const BRIGHT_MAX = 2.0;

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
  const language = useCelestialStore(st => st.language);
  const expertMode = useCelestialStore(st => st.expertMode);

  const GLYPH: Partial<Record<keyof LayerState, ToggleGlyph>> = {
    sun: { Icon: Sun, color: DARK.sun },
    moon: { Icon: Moon, color: DARK.moon, Deco: Star },
    stars: { Icon: Star, color: '#facc15' },
    milkyway: { Icon: Milestone, color: DARK_DATA.milkyway },
    planets: { Icon: Star, color: DARK_DATA.planets },
    clouds: { Icon: Cloud, color: '#38bdf8' },
    cityLights: { Icon: Building2, color: DARK_DATA.cityLights },
    buildings: { Icon: Building, color: DARK_DATA.qOvercast },
    paths: { Icon: Navigation, color: DARK_DATA.paths },
  };
  const layerItems: { key: keyof LayerState; label: string; icon: any; iconBg: string; glyph?: ToggleGlyph }[] = [
    { key: 'sun', label: t('sunLabel', language), icon: <Sun size={16} color={DARK.sun} />, iconBg: tint(DARK.sun, 0.14) },
    { key: 'moon', label: t('moonLabel', language), icon: <Moon size={16} color={DARK.moon} />, iconBg: tint(DARK.moon, 0.14) },
    { key: 'stars', label: t('layerStars', language), icon: <Sparkles size={16} color={DARK_DATA.stars} />, iconBg: tint(DARK_DATA.stars, 0.14) },
    { key: 'milkyway', label: t('layerMilky', language), icon: <Milestone size={16} color={DARK_DATA.milkyway} />, iconBg: tint(DARK_DATA.milkyway, 0.14) },
    { key: 'planets', label: t('layerPlanets', language), icon: <Star size={16} color={DARK_DATA.planets} />, iconBg: tint(DARK_DATA.planets, 0.14) },
    { key: 'clouds', label: t('layerClouds', language), icon: <Cloud size={16} color={DARK.cloud} />, iconBg: tint(DARK.cloud, 0.14) },
    { key: 'cityLights', label: t('layerCity', language), icon: <Building2 size={16} color={DARK_DATA.cityLights} />, iconBg: tint(DARK_DATA.cityLights, 0.14) },
    { key: 'buildings', label: t('layerBuildings', language), icon: <Building size={16} color={DARK_DATA.qOvercast} />, iconBg: tint(DARK_DATA.qOvercast, 0.14) },
    { key: 'paths', label: t('layerPaths', language), icon: <Navigation size={16} color={DARK_DATA.paths} />, iconBg: tint(DARK_DATA.paths, 0.14) },
  ];

  const brightnessPct = ((skySettings.starBrightness - BRIGHT_MIN) / (BRIGHT_MAX - BRIGHT_MIN)) * 100;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        {/* 배경 닫기 영역은 형제로 분리: 패널을 터치 가능 부모로 감싸면 목록 스크롤이 토글 영역에서만 먹힙니다 */}
        <PressScale style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View style={styles.modalContainer}>
          <SheetHeader title={t('layerTitle', language)} subtitle={t('layerSubtitle', language)} onClose={onClose} />

          {/* ON/OFF 레이어 항목 리스트 (고정 높이 내 스크롤) */}
          <View style={styles.layerListContainer}>
            <ScrollView style={styles.layerScrollList} showsVerticalScrollIndicator={true} nestedScrollEnabled={true}>
              <View style={styles.list}>
                {layerItems.map((item) => {
                  const isOn = layers[item.key];
                  return (
                    <React.Fragment key={item.key}>
                      <ToggleRow
                        glyph={GLYPH[item.key]}
                        compact
                        dimWhenOff
                        label={item.label}
                        value={!!isOn}
                        onChange={() => onToggleLayer(item.key)}
                        labelExtra={item.key === 'buildings' ? (
                          <PressScale
                            onPress={() => {
                              Alert.alert(
                                item.label,
                                L3(
                                  language,
                                  '대략적인 건물 분포를 확인하기 위한 참고용 기능입니다. 주요 건물 위주로 표시될 수 있으며, 실제 건물의 형태·높이와는 다를 수 있습니다.',
                                  'This is a reference view for approximate building distribution. Only major buildings may appear, and shapes or heights may differ from reality.',
                                  'おおよその建物分布を確認するための参考表示です。主要な建物のみ表示される場合があり、実際の建物の形や高さとは異なることがあります。',
                                ),
                              );
                            }}
                            hitSlop={8}
                            style={{ marginLeft: 6, padding: 2 }}
                          >
                            <Info size={14} color={DARK.textDim} />
                          </PressScale>
                        ) : undefined}
                      />
                      {item.key === 'stars' && isOn && (
                        <View style={styles.farCard}>
                          <Text style={styles.sliderLabel}>{t('starBrightness', language)}</Text>
                          <GenericSlider
                            value={Math.max(0, Math.min(100, brightnessPct))}
                            onChange={(p: number) =>
                              onChangeSkySettings({
                                starBrightness: BRIGHT_MIN + (p / 100) * (BRIGHT_MAX - BRIGHT_MIN),
                              })
                            }
                            theme={OVERLAY_THEME}
                            fillColor={DARK.accent}
                            knobColor={DARK.accent}
                            thin
                          >
                            <Text style={styles.knobText}>×{skySettings.starBrightness.toFixed(2)}</Text>
                          </GenericSlider>
                        </View>
                      )}
                      {item.key === 'buildings' && isOn && expertMode && far && (
                        <View style={styles.farCard}>
                          <View style={styles.farTopRow}>
                            <Text style={styles.farTitle}>
                              {L3(language, '먼 건물 (1~30 km)', 'Far buildings (1–30 km)', '遠くの建物 (1〜30 km)')}
                            </Text>
                            <PressScale
                              onPress={far.status?.state === 'loading' ? undefined : far.onLoad}
                              activeOpacity={0.7}
                              style={[
                                styles.farBtn,
                                {
                                  backgroundColor: far.status?.state === 'loading' ? DARK.fill : DARK.accent,
                                },
                              ]}
                            >
                              <Text style={[styles.farBtnText, { color: far.status?.state === 'loading' ? DARK.textDim : DARK.onAccent }]}>
                                {far.status?.state === 'loading'
                                  ? L3(language, '받는 중…', 'Loading…', '読込中…')
                                  : far.status?.state === 'done'
                                    ? (far.status.truncated
                                      ? L3(language, '더 불러오기', 'Load more', 'さらに読む')
                                      : L3(language, '다시 받기', 'Reload', '再読込'))
                                    : L3(language, '보는 방향 불러오기', 'Load view', '視線方向を読む')}
                              </Text>
                            </PressScale>
                          </View>
                          <Text style={styles.farStatus} numberOfLines={2}>
                            {far.status?.state === 'loading' && `${far.status.tilesDone}/${far.status.tilesTotal}${L3(language, '장', ' tiles', '枚')} · ${fmtMB(far.status.bytes)}`}
                            {far.status?.state === 'done' && `${L3(language, '건물', 'Buildings', '建物')} ${far.status.buildings ?? 0}${L3(language, '채', '', '棟')} · ${fmtMB(far.status.bytes)}${far.status.truncated ? ` · ${L3(language, '한도에서 멈춤 (다시 누르면 이어 받아요)', 'paused at limit (tap again to continue)', '上限で停止（もう一度押すと続きを読みます）')}` : ''}${far.status.failed ? ` · ${L3(language, `실패 ${far.status.failed}장`, `${far.status.failed} failed`, `失敗${far.status.failed}枚`)}` : ''}`}
                            {far.status?.state === 'off' && L3(language, '지형을 아직 못 받았어요', 'Terrain is not loaded yet', '地形をまだ受信していません')}
                            {far.status?.state === 'error' && L3(language, '받지 못했어요', 'Could not load', '読み込めませんでした')}
                            {!far.status && L3(language, '샌드박스 전용 · 현재 보는 방향의 먼 랜드마크를 불러옵니다', 'Sandbox only · loads distant landmarks in the current view direction', 'サンドボックス専用・現在の視線方向の遠いランドマークを読み込みます')}
                          </Text>
                        </View>
                      )}
                    </React.Fragment>
                  );
                })}
              </View>
            </ScrollView>
          </View>

        </View>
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
    maxHeight: '88%',
    backgroundColor: DARK.panel,
    borderColor: DARK.text,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: 16,
    paddingBottom: 24,
    borderWidth: RING.thin,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.45,
    shadowRadius: 24,
    elevation: 14,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  title: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.2,
    color: DARK.text,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: radius.md,
    backgroundColor: DARK.fill,
    borderWidth: RING.thin,
    borderColor: DARK.text,
    justifyContent: 'center',
    alignItems: 'center',
  },
  subTitle: {
    fontSize: 12,
    color: DARK.textDim,
    marginTop: 4,
    marginBottom: 12,
    lineHeight: 16,
  },
  layerListContainer: {
    maxHeight: 560,
  },
  layerScrollList: {
    flexGrow: 0,
  },
  list: {
    gap: 8,
    paddingRight: 4,
  },
  sliderSection: {
    gap: 6,
  },
  layerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  dotRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: radius.md,
    borderWidth: RING.thin,
    borderColor: DARK.text,
    backgroundColor: DARK.fill,
  },
  rowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconChip: {
    width: 30,
    height: 30,
    borderRadius: radius.sm,
    justifyContent: 'center',
    alignItems: 'center',
  },
  layerLabel: {
    fontSize: 13,
    color: DARK.text,
  },
  segment: {
    flexDirection: 'row',
    gap: 4,
  },
  segmentBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.sm,
  },
  togglePill: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: radius.sm,
  },
  toggleOn: {
    backgroundColor: DARK.accent,
  },
  toggleOff: {
    backgroundColor: DARK.fill,
    borderWidth: RING.thin,
    borderColor: DARK.text,
  },
  toggleText: {
    fontSize: 11,
    fontWeight: '800',
    fontFamily: mono,
  },
  divider: {
    height: 1,
    backgroundColor: DARK.border,
    marginTop: 14,
    marginBottom: 12,
  },
  sliderBlock: {
    marginTop: 8,
  },
  sliderHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  sliderLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: DARK.text,
  },
  sliderValue: {
    fontSize: 13,
    fontWeight: '700',
    fontFamily: mono,
    color: DARK.textDim,
  },
  sliderHint: {
    fontSize: 11,
    color: DARK.textDim,
    marginTop: 4,
    lineHeight: 15,
  },
  knobText: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: mono,
    letterSpacing: -0.2,
    color: DARK.accent,
  },
  farCard: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: radius.md,
    borderWidth: RING.thin,
    borderColor: DARK.text,
    backgroundColor: DARK.fill,
    gap: 6,
  },
  farTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  farTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: DARK.text,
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
    color: DARK.textDim,
  },
}));
