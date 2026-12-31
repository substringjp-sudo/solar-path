/**
 * DesktopInspectorDrawer.tsx — 데스크탑 웹 전용 우측 접이식 인스펙터 드로어.
 *
 * 기본은 접혀 있어 넓은 3D 뷰포트를 유지하고, 'I' 키 또는 하단 버튼으로 엽니다.
 * 2탭 구성: [시점 · 레이어] (줌·눈높이·노출·지상/우주·레이어·저장 장면·단축키) | [광학 · 효과] (렌즈·필터·필름·토이박스)
 */
import { EYE_RANGE } from '../../utils/scene/sandboxDials';
import React from 'react';
import { Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { LayerState, SkySettings, ToyboxMode, ToyboxWeatherInput } from '../../engine';
import type { FarStatus } from './SandboxPanel';
import type { SavedScene } from '../../utils/scene/savedScenes';
import type { CameraGearBagState } from '../../utils/photo/algorithms/cameraGearBag';
import { Bookmark, Building, Building2, Cloud, Milestone, Moon, Navigation, RefreshCw, Sparkles, Star, Sun, X } from '../ui/icons';
import { L3, t } from '../../utils/ui/i18n';
import { mono as monoFont } from '../../theme/tokens';
import { HEADER_HEIGHT } from '../../utils/ui/headerLayout';
import type { StandardLensControls } from './standardLensRows';
import { DesktopInspectorOpticsTab } from './DesktopInspectorOpticsTab';
import { DesktopInspectorShootTab, type DesktopInspectorShootTabProps } from './DesktopInspectorShootTab';

type Lang = 'ko' | 'en' | 'ja';
export type DesktopInspectorTab = 'general' | 'shoot' | 'optics';

import type { ViewStage } from '../../utils/scene/stageDialConfig';

export interface DesktopInspectorDrawerProps {
  visible: boolean;
  activeTab: DesktopInspectorTab;
  onChangeTab: (tab: DesktopInspectorTab) => void;
  shootActive: boolean;
  opticsActive: boolean;
  shootProps: Omit<DesktopInspectorShootTabProps, 'language'>;
  language: Lang;
  teleX: number;
  eyeH: number;
  exposureEv: number;
  spaceMode: boolean;
  viewStage: ViewStage;
  layers: LayerState;
  skySettings: SkySettings;
  farStatus: FarStatus | null;
  savedScenes: SavedScene[];
  gearBag: CameraGearBagState;
  onChangeGearBag: React.Dispatch<React.SetStateAction<CameraGearBagState>>;
  lensControls: StandardLensControls | null;
  toyboxMode: ToyboxMode;
  onChangeToyboxMode: (next: ToyboxMode) => void;
  sunAltitude: number;
  weatherObs: ToyboxWeatherInput | null;
  isLowSpec: boolean;
  onOpenCameraBag: () => void;
  onClose: () => void;
  onChangeZoom: (next: number) => void;
  onChangeEyeH: (next: number) => void;
  onChangeExposure: (next: number) => void;
  onEnterSatellite: () => void;
  onEnterSpace: () => void;
  onLandToGround: () => void;
  onToggleLayer: (key: keyof LayerState) => void;
  onChangeSkySettings: (next: Partial<SkySettings>) => void;
  onLoadFarBuildings: () => void;
  onOpenScene: (scene: SavedScene) => void;
  onOpenSceneSheet: () => void;
}

const RangeRow: React.FC<{
  label: string;
  valueText: string;
  min: number;
  max: number;
  step: number;
  value: number;
  presets?: { label: string; value: number }[];
  onChange: (next: number) => void;
}> = ({ label, valueText, min, max, step, value, presets, onChange }) => (
  <View style={styles.sliderBlock}>
    <View style={styles.sliderHeader}>
      <Text style={styles.sliderLabel}>{label}</Text>
      <Text style={styles.sliderVal}>{valueText}</Text>
    </View>
    {Platform.OS === 'web'
      ? React.createElement('input', {
          type: 'range',
          min,
          max,
          step,
          value,
          onChange: (e: any) => onChange(Number(e.target.value)),
          style: { width: '100%', accentColor: '#38BDF8', cursor: 'pointer', height: 18, margin: 0 },
        })
      : null}
    {presets && presets.length > 0 ? (
      <View style={styles.presetRow}>
        {presets.map((p) => {
          const active = Math.abs(value - p.value) < step * 1.1;
          return (
            <TouchableOpacity key={p.label} style={[styles.presetBtn, active && styles.presetBtnActive]} activeOpacity={0.75} onPress={() => onChange(p.value)}>
              <Text style={[styles.presetText, active && styles.presetTextActive]}>{p.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
    ) : null}
  </View>
);

const LAYER_DEFS: { key: keyof LayerState; i18nKey: any; Icon: any; color: string }[] = [
  { key: 'sun', i18nKey: 'sunLabel', Icon: Sun, color: '#FBBF24' },
  { key: 'moon', i18nKey: 'moonLabel', Icon: Moon, color: '#CBD5E1' },
  { key: 'clouds', i18nKey: 'layerClouds', Icon: Cloud, color: '#93C5FD' },
  { key: 'stars', i18nKey: 'layerStars', Icon: Sparkles, color: '#E2E8F0' },
  { key: 'milkyway', i18nKey: 'layerMilky', Icon: Milestone, color: '#C4B5FD' },
  { key: 'planets', i18nKey: 'layerPlanets', Icon: Star, color: '#FDE68A' },
  { key: 'cityLights', i18nKey: 'layerCity', Icon: Building2, color: '#FDBA74' },
  { key: 'buildings', i18nKey: 'layerBuildings', Icon: Building, color: '#94A3B8' },
  { key: 'paths', i18nKey: 'layerPaths', Icon: Navigation, color: '#38BDF8' },
];

const GeneralTabContent: React.FC<DesktopInspectorDrawerProps> = ({
  language, teleX, eyeH, exposureEv, viewStage, layers, skySettings, farStatus, savedScenes,
  onChangeZoom, onChangeEyeH, onChangeExposure, onEnterSatellite, onEnterSpace, onLandToGround,
  onToggleLayer, onChangeSkySettings, onLoadFarBuildings, onOpenScene, onOpenSceneSheet,
}) => {
  const farLoading = farStatus?.state === 'loading';
  return (
    <>
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{L3(language, '시점 · 광학', 'Camera & View', '視点・カメラ')}</Text>
        <RangeRow
          label={L3(language, '줌 배율', 'Zoom', 'ズーム')}
          valueText={`${teleX.toFixed(1)}×`}
          min={0.5} max={20} step={0.1} value={teleX}
          presets={[{ label: '0.5×', value: 0.5 }, { label: '1×', value: 1 }, { label: '2×', value: 2 }, { label: '5×', value: 5 }, { label: '10×', value: 10 }]}
          onChange={onChangeZoom}
        />
        <RangeRow
          label={L3(language, '눈높이', 'Eye Height', '目線の高さ')}
          valueText={`${eyeH >= 10 ? Math.round(eyeH) : eyeH.toFixed(1)} m`}
          min={EYE_RANGE.min} max={EYE_RANGE.max} step={1} value={eyeH}
          presets={[{ label: '1.6m', value: 1.6 }, { label: '15m', value: 15 }, { label: '50m', value: 50 }, { label: '150m', value: 150 }]}
          onChange={onChangeEyeH}
        />
        <RangeRow
          label={L3(language, '노출 보정', 'Exposure EV', '露出補正')}
          valueText={`${exposureEv >= 0 ? '+' : ''}${exposureEv.toFixed(1)} EV`}
          min={-3} max={3} step={0.1} value={exposureEv}
          presets={[{ label: '-1.5', value: -1.5 }, { label: '0.0', value: 0 }, { label: '+1.5', value: 1.5 }]}
          onChange={onChangeExposure}
        />
        <View style={styles.stageRow}>
          <TouchableOpacity style={[styles.stageBtn, viewStage === 'ground' && styles.stageBtnActive]} activeOpacity={0.75} onPress={onLandToGround}>
            <Text style={[styles.stageBtnText, viewStage === 'ground' && styles.stageBtnTextActive]}>{L3(language, '지상', 'Ground', '地上')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.stageBtn, viewStage === 'satellite' && styles.stageBtnActive]} activeOpacity={0.75} onPress={onEnterSatellite}>
            <Text style={[styles.stageBtnText, viewStage === 'satellite' && styles.stageBtnTextActive]}>{L3(language, '위성', 'Sat', '衛星')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.stageBtn, viewStage === 'space' && styles.stageBtnActive]} activeOpacity={0.75} onPress={onEnterSpace}>
            <Sparkles size={12} color={viewStage === 'space' ? '#0F172A' : '#CBD5E1'} />
            <Text style={[styles.stageBtnText, viewStage === 'space' && styles.stageBtnTextActive]}>{L3(language, '우주', 'Space', '宇宙')}</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{L3(language, '레이어', 'Layers', 'レイヤー')}</Text>
        <View style={styles.layerGrid}>
          {LAYER_DEFS.map(({ key, i18nKey, Icon, color }) => {
            const active = Boolean(layers[key]);
            return (
              <TouchableOpacity key={key} style={[styles.layerChip, active && styles.layerChipActive]} activeOpacity={0.75} onPress={() => onToggleLayer(key)}>
                <Icon size={13} color={active ? color : '#64748B'} />
                <Text style={[styles.layerText, active && styles.layerTextActive]} numberOfLines={1}>{t(i18nKey, language)}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
        {layers.stars ? (
          <RangeRow label={t('starBrightness', language)} valueText={`×${skySettings.starBrightness.toFixed(2)}`} min={0.2} max={2.0} step={0.05} value={skySettings.starBrightness} onChange={(v) => onChangeSkySettings({ starBrightness: v })} />
        ) : null}
        {layers.buildings ? (
          <TouchableOpacity style={styles.reloadBtn} activeOpacity={0.75} disabled={farLoading} onPress={onLoadFarBuildings}>
            <RefreshCw size={12} color="#CBD5E1" />
            <Text style={styles.reloadText}>
              {farLoading ? L3(language, '건물 정보 불러오는 중…', 'Loading buildings…', '建物取得中…') : L3(language, '주변 건물 새로 받기', 'Reload nearby buildings', '周辺建物を再取得')}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>

      <View style={styles.section}>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionTitle}>{L3(language, '저장된 장면', 'Saved Scenes', '保存シーン')}</Text>
          <TouchableOpacity style={styles.manageBtn} activeOpacity={0.75} onPress={onOpenSceneSheet}>
            <Bookmark size={11} color="#38BDF8" />
            <Text style={styles.manageBtnText}>{L3(language, '관리 / 저장', 'Manage', '管理')}</Text>
          </TouchableOpacity>
        </View>
        {savedScenes.length === 0 ? (
          <Text style={styles.emptyText}>{L3(language, '저장된 장면이 아직 없습니다.', 'No saved scenes yet.', '保存されたシーンはありません。')}</Text>
        ) : (
          <View style={styles.sceneList}>
            {savedScenes.slice(0, 6).map((sc) => (
              <TouchableOpacity key={sc.id} style={styles.sceneItem} activeOpacity={0.75} onPress={() => onOpenScene(sc)}>
                <Text style={styles.sceneName} numberOfLines={1}>{sc.name}</Text>
                <Text style={styles.sceneMeta}>{`${Math.round(sc.azDeg)}° · ${sc.elDeg >= 0 ? '+' : ''}${Math.round(sc.elDeg)}°`}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
      </View>

      <View style={styles.shortcutBox}>
        <Text style={styles.shortcutTitle}>{L3(language, '키보드 · 마우스 단축키', 'Shortcuts', 'ショートカット')}</Text>
        <Text style={styles.shortcutLine}>
          {L3(
            language,
            '드래그 / 방향키: 시선 · WASD(Shift): 위치 이동\n휠: 줌 · Shift+휠 / [ ]: 시간 이동\n, . : 날짜 이동 · Space: 재생 · N: 지금\nB: 데이터 · I: 시점 · C: 촬영 · O: 광학 · M: 지도',
            'Drag / Arrows: Look · WASD(Shift): Move\nWheel: Zoom · Shift+Wheel / [ ]: Time\n, . : Prev/Next day · Space: Play · N: Now\nB: Data · I: View · C: Shoot · O: Optics · M: Map',
            'ドラッグ / 矢印: 視点 · WASD(Shift): 位置移動\nホイール: ズーム · Shift+ホイール / [ ]: 時刻\n, . : 日付 · Space: 再生 · N: 現在\nB: データ · I: 視点 · C: 撮影 · O: 光学 · M: 地図',
          )}
        </Text>
      </View>
    </>
  );
};

export const DesktopInspectorDrawer: React.FC<DesktopInspectorDrawerProps> = (props) => {
  const { visible, activeTab, onChangeTab, shootActive, opticsActive, shootProps, language, onClose } = props;
  if (!visible) return null;

  return (
    <View style={styles.drawer}>
      <View style={styles.header}>
        <View style={styles.tabSwitch}>
          <TouchableOpacity style={[styles.tabBtn, activeTab === 'general' && styles.tabBtnActive]} activeOpacity={0.75} onPress={() => onChangeTab('general')}>
            <Text style={[styles.tabText, activeTab === 'general' && styles.tabTextActive]}>
              {L3(language, '시점', 'View', '視点')}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.tabBtn, activeTab === 'shoot' && styles.tabBtnActive]} activeOpacity={0.75} onPress={() => onChangeTab('shoot')}>
            <Text style={[styles.tabText, activeTab === 'shoot' && styles.tabTextActive]}>
              {L3(language, '촬영', 'Shoot', '撮影')}
            </Text>
            {shootActive ? <View style={styles.activeDot} /> : null}
          </TouchableOpacity>
          <TouchableOpacity style={[styles.tabBtn, activeTab === 'optics' && styles.tabBtnActive]} activeOpacity={0.75} onPress={() => onChangeTab('optics')}>
            <Text style={[styles.tabText, activeTab === 'optics' && styles.tabTextActive]}>
              {L3(language, '광학', 'Optics', '光学')}
            </Text>
            {opticsActive ? <View style={styles.activeDot} /> : null}
          </TouchableOpacity>
        </View>
        <TouchableOpacity onPress={onClose} style={styles.closeBtn} activeOpacity={0.7}>
          <X size={15} color="#CBD5E1" />
        </TouchableOpacity>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {activeTab === 'general' ? (
          <GeneralTabContent {...props} />
        ) : activeTab === 'shoot' ? (
          <DesktopInspectorShootTab language={props.language} {...shootProps} />
        ) : (
          <DesktopInspectorOpticsTab
            language={props.language}
            gearBag={props.gearBag}
            onChangeGearBag={props.onChangeGearBag}
            lensControls={props.lensControls}
            toyboxMode={props.toyboxMode}
            onChangeToyboxMode={props.onChangeToyboxMode}
            sunAltitude={props.sunAltitude}
            weatherObs={props.weatherObs}
            isLowSpec={props.isLowSpec}
            onOpenCameraBag={props.onOpenCameraBag}
          />
        )}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  drawer: {
    position: 'absolute', top: HEADER_HEIGHT + 16, right: 16, bottom: 124, width: 312,
    backgroundColor: 'rgba(11, 18, 32, 0.88)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.24)', borderRadius: 14, overflow: 'hidden', zIndex: 36,
    ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(18px)', boxShadow: '0 12px 32px rgba(0, 0, 0, 0.45)' } as any) : null),
  },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    paddingHorizontal: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: 'rgba(148, 163, 184, 0.16)',
  },
  tabSwitch: { flex: 1, flexDirection: 'row', gap: 4, backgroundColor: 'rgba(15, 23, 42, 0.65)', padding: 3, borderRadius: 8 },
  tabBtn: { flex: 1, height: 26, borderRadius: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
  tabBtnActive: { backgroundColor: 'rgba(56, 189, 248, 0.22)' },
  tabText: { fontSize: 11.5, fontWeight: '700', color: '#94A3B8' },
  tabTextActive: { color: '#7DD3FC' },
  activeDot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#38BDF8' },
  closeBtn: { width: 26, height: 26, borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(30, 41, 59, 0.7)' },
  scroll: { flex: 1 },
  scrollContent: { padding: 14, gap: 16 },
  section: { gap: 10 },
  sectionHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionTitle: { fontSize: 11, fontWeight: '800', color: '#94A3B8', textTransform: 'uppercase', letterSpacing: 0.6 },
  sliderBlock: { gap: 5 },
  sliderHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sliderLabel: { fontSize: 12, fontWeight: '600', color: '#E2E8F0' },
  sliderVal: { fontFamily: monoFont, fontSize: 12, fontWeight: '700', color: '#38BDF8', fontVariant: ['tabular-nums'] },
  presetRow: { flexDirection: 'row', gap: 4, flexWrap: 'wrap' },
  presetBtn: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, backgroundColor: 'rgba(30, 41, 59, 0.72)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.16)' },
  presetBtnActive: { backgroundColor: 'rgba(56, 189, 248, 0.2)', borderColor: '#38BDF8' },
  presetText: { fontFamily: monoFont, fontSize: 10.5, fontWeight: '700', color: '#94A3B8' },
  presetTextActive: { color: '#7DD3FC' },
  stageRow: { flexDirection: 'row', gap: 6, marginTop: 2 },
  stageBtn: { flex: 1, height: 30, borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, backgroundColor: 'rgba(30, 41, 59, 0.75)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.18)' },
  stageBtnActive: { backgroundColor: '#38BDF8', borderColor: '#7DD3FC' },
  stageBtnText: { fontSize: 11.5, fontWeight: '700', color: '#CBD5E1' },
  stageBtnTextActive: { color: '#0F172A' },
  layerGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  layerChip: { width: '48%', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 9, height: 32, borderRadius: 8, backgroundColor: 'rgba(30, 41, 59, 0.55)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.14)' },
  layerChipActive: { backgroundColor: 'rgba(30, 41, 59, 0.95)', borderColor: 'rgba(148, 163, 184, 0.36)' },
  layerText: { fontSize: 11.5, fontWeight: '600', color: '#64748B', flexShrink: 1 },
  layerTextActive: { color: '#F1F5F9' },
  reloadBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 32, borderRadius: 8, backgroundColor: 'rgba(30, 41, 59, 0.8)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.22)' },
  reloadText: { fontSize: 11.5, fontWeight: '700', color: '#CBD5E1' },
  manageBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, backgroundColor: 'rgba(56, 189, 248, 0.12)' },
  manageBtnText: { fontSize: 11, fontWeight: '700', color: '#38BDF8' },
  emptyText: { fontSize: 11.5, color: '#64748B' },
  sceneList: { gap: 5 },
  sceneItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, backgroundColor: 'rgba(30, 41, 59, 0.65)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.14)' },
  sceneName: { fontSize: 12, fontWeight: '600', color: '#E2E8F0', flex: 1, marginRight: 8 },
  sceneMeta: { fontFamily: monoFont, fontSize: 10.5, color: '#94A3B8', fontVariant: ['tabular-nums'] },
  shortcutBox: { padding: 10, borderRadius: 8, backgroundColor: 'rgba(15, 23, 42, 0.65)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.14)', gap: 5 },
  shortcutTitle: { fontSize: 10.5, fontWeight: '800', color: '#94A3B8' },
  shortcutLine: { fontFamily: monoFont, fontSize: 10.5, lineHeight: 16, color: '#CBD5E1' },
});
