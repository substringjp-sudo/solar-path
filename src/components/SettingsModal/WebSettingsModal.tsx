/**
 * WebSettingsModal.tsx — 데스크탑 웹 전용 라운드 설정 다이얼로그.
 *
 * 모바일 전용 항목(상단 알림바 아이콘, 저화질 도트 모드, 지터/그레인, 푸시 알림,
 * 카메라/미디어 권한, 시스템 설정 이동, 드래그 핸들/참퍼 테두리)을 제거하고
 * 웹 환경에 필요한 언어·테마·렌더링 해상도·캐시·앱 정보만 깔끔하게 제공합니다.
 */
import React, { useEffect, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Constants from 'expo-constants';
import { Code2, ExternalLink, Info, RefreshCw, Trash2, X } from '../ui/icons';
import { useCelestialStore } from '../../store/useCelestialStore';
import { getCachedWebGpuCapability, probeWebGpuCapability, type WebGpuCapability } from '../../engine-webgpu';
import { L3, t } from '../../utils/ui/i18n';
import { GenericSlider } from '../GenericSlider';
import { PRIVACY_URL } from '../../config/links';
import { ALGORITHM_CREDITS, API_DATA_ATTRIBUTIONS, OPEN_SOURCE_LICENSES, type AttributionEntry } from '../../config/attributions';
import { clearCachedStorage, formatStorageBytes, measureCachedStorage, type ClearCacheScope, type StorageCacheStats } from '../../utils/cache/storageCleanup';
import { LAYER } from '../../theme/layers';
import { DEV_PANEL_ENABLED } from '../../utils/devPanelFlag';
import { riversOn, setRiversOverride } from '../../utils/terrain/riverTrial';
import { roads3dOn, setRoads3dOverride } from '../../utils/terrain/roadTrial';
import { natureOn, nearDetailOn, setNatureOverride, setNearOverride } from '../../engine/scene/terrainLook';
import { mono as monoFont } from '../../theme/tokens';

type Lang = 'ko' | 'en' | 'ja';

export interface WebSettingsModalProps {
  visible: boolean;
  onClose: () => void;
  theme: any;
  dynamicTheme?: any;
}

function WebSegmentRow<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (next: T) => void;
}) {
  return (
    <View style={styles.segmentTrack}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <TouchableOpacity
            key={opt.value}
            activeOpacity={0.78}
            onPress={() => onChange(opt.value)}
            style={[styles.segmentBtn, active && styles.segmentBtnActive]}
          >
            <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{opt.label}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const WebLicensesAccordion: React.FC<{ language: Lang; groups: ReadonlyArray<{ title: string; items: readonly AttributionEntry[] }> }> = ({
  language,
  groups,
}) => {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.licensesWrap}>
      <TouchableOpacity activeOpacity={0.75} onPress={() => setOpen((v) => !v)} style={styles.rowItem}>
        <View style={styles.rowLeft}>
          <Info size={14} color="#CBD5E1" />
          <Text style={styles.rowLabel}>{t('openSourceLicenses', language)}</Text>
        </View>
        <Text style={styles.linkAction}>{open ? L3(language, '접기', 'Hide', '閉じる') : L3(language, '보기', 'Show', '表示')}</Text>
      </TouchableOpacity>
      {open && (
        <View style={styles.licensesBody}>
          {groups.map((group, gIdx) => (
            <View key={group.title} style={gIdx > 0 ? { marginTop: 12 } : undefined}>
              <Text style={styles.licenseGroupTitle}>{group.title}</Text>
              {group.items.map((lib, idx) => (
                <TouchableOpacity
                  key={lib.name}
                  activeOpacity={0.75}
                  onPress={() => Linking.openURL(lib.url)}
                  style={[styles.licenseItem, idx < group.items.length - 1 && styles.rowDivider]}
                >
                  <View style={styles.licenseItemHeader}>
                    <Text style={styles.libName} numberOfLines={1}>{lib.name}</Text>
                    <Text style={styles.libMeta}>{lib.meta}</Text>
                  </View>
                  <Text style={styles.libLicense}>{lib.license}</Text>
                </TouchableOpacity>
              ))}
            </View>
          ))}
        </View>
      )}
    </View>
  );
};

const WebStorageSection: React.FC<{
  language: Lang;
  cacheStats: StorageCacheStats | null;
  clearingScope: ClearCacheScope | null;
  onReloadCity: () => void;
  onClearStorage: (scope: ClearCacheScope) => void;
}> = ({ language, cacheStats, clearingScope, onReloadCity, onClearStorage }) => (
  <View style={styles.section}>
    <Text style={styles.sectionTitle}>{L3(language, '저장 데이터', 'Stored Data', '保存データ')}</Text>
    <View style={styles.card}>
      <View style={[styles.rowItem, styles.rowDivider]}>
        <Text style={styles.rowSub}>{L3(language, '위성 · 지형 · 건물', 'Satellite · Terrain · Buildings', '衛星・地形・建物')}</Text>
        <Text style={styles.rowVal}>{cacheStats ? formatStorageBytes(cacheStats.mapTerrainBytes) : '—'}</Text>
      </View>
      <View style={[styles.rowItem, styles.rowDivider]}>
        <Text style={styles.rowSub}>{L3(language, '날씨 · 렌더링 · 임시', 'Weather · Render · Temp', '天気・描画・一時')}</Text>
        <Text style={styles.rowVal}>{cacheStats ? formatStorageBytes(cacheStats.renderWeatherBytes) : '—'}</Text>
      </View>
      <View style={styles.rowItem}>
        <Text style={styles.rowSub}>{L3(language, '캐시 합계', 'Total cache', 'キャッシュ合計')}</Text>
        <Text style={[styles.rowVal, { color: '#38BDF8', fontWeight: '800' }]}>{cacheStats ? formatStorageBytes(cacheStats.totalBytes) : '—'}</Text>
      </View>
      <TouchableOpacity activeOpacity={0.78} onPress={onReloadCity} style={styles.reloadBtn}>
        <RefreshCw size={13} color="#38BDF8" />
        <Text style={styles.reloadBtnText}>{L3(language, '현재 지역 도시·건물 다시 불러오기', 'Reload current area buildings & map', '現在地の建物・地図を再取得')}</Text>
      </TouchableOpacity>
      <View style={styles.clearRow}>
        <TouchableOpacity
          activeOpacity={0.75}
          disabled={clearingScope !== null || !cacheStats || cacheStats.mapTerrainBytes === 0}
          onPress={() => onClearStorage('map')}
          style={[styles.clearBtn, (clearingScope !== null || !cacheStats || cacheStats.mapTerrainBytes === 0) && styles.btnDisabled]}
        >
          <Trash2 size={13} color="#CBD5E1" />
          <Text style={styles.clearBtnText}>{clearingScope === 'map' ? L3(language, '정리 중...', 'Clearing...', '削除中...') : L3(language, '위성·지형 비우기', 'Clear map', 'マップ削除')}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          activeOpacity={0.75}
          disabled={clearingScope !== null || !cacheStats || cacheStats.totalBytes === 0}
          onPress={() => onClearStorage('all')}
          style={[styles.clearBtnDanger, (clearingScope !== null || !cacheStats || cacheStats.totalBytes === 0) && styles.btnDisabled]}
        >
          <Trash2 size={13} color="#F87171" />
          <Text style={styles.clearBtnDangerText}>{clearingScope === 'all' ? L3(language, '정리 중...', 'Clearing...', '削除中...') : L3(language, '전체 캐시 비우기', 'Clear all', 'すべて削除')}</Text>
        </TouchableOpacity>
      </View>
    </View>
  </View>
);

export const WebSettingsModal: React.FC<WebSettingsModalProps> = ({ visible, onClose, theme }) => {
  const language = useCelestialStore((s) => s.language);
  const setLanguage = useCelestialStore((s) => s.setLanguage);
  const themeMode = useCelestialStore((s) => s.themeMode);
  const setThemeMode = useCelestialStore((s) => s.setThemeMode);
  const graphicsQuality = useCelestialStore((s) => s.graphicsQuality);
  const setGraphicsQuality = useCelestialStore((s) => s.setGraphicsQuality);
  const webRenderBackend = useCelestialStore((s) => s.webRenderBackend);
  const setWebRenderBackend = useCelestialStore((s) => s.setWebRenderBackend);
  const simResolution = useCelestialStore((s) => s.simResolution);
  const setSimResolution = useCelestialStore((s) => s.setSimResolution);
  const isDebugMode = useCelestialStore((s) => s.isDebugMode);
  const setDebugMode = useCelestialStore((s) => s.setDebugMode);
  const requestCityReload = useCelestialStore((s) => s.requestCityReload);

  const [cacheStats, setCacheStats] = useState<StorageCacheStats | null>(null);
  const [clearingScope, setClearingScope] = useState<ClearCacheScope | null>(null);
  const [webGpuCap, setWebGpuCap] = useState<WebGpuCapability | null>(() => getCachedWebGpuCapability());
  const [devRivers, setDevRivers] = useState(() => riversOn());
  const [devRoads3d, setDevRoads3d] = useState(() => roads3dOn());
  const [devNear, setDevNear] = useState(() => nearDetailOn());
  const [devNature, setDevNature] = useState(() => natureOn());

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    measureCachedStorage().then((stats) => { if (!cancelled) setCacheStats(stats); }).catch(() => {});
    probeWebGpuCapability().then((cap) => { if (!cancelled) setWebGpuCap(cap); }).catch(() => {});
    return () => { cancelled = true; };
  }, [visible]);

  useEffect(() => {
    if (!visible || Platform.OS !== 'web' || typeof window === 'undefined') return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, onClose]);

  const handleClearStorage = (scope: ClearCacheScope) => {
    if (clearingScope) return;
    const message = scope === 'map'
      ? L3(language, '저장된 위성사진, 지형 고도(DEM), 건물 캐시를 삭제할까요? 저장한 장소와 설정은 유지됩니다.', 'Clear cached satellite, terrain (DEM), and building data? Saved places and settings are kept.', 'キャッシュされた衛星写真・地形・建物データを削除しますか？保存した場所と設定は維持されます。')
      : L3(language, '모든 캐시 데이터(지도·지형·날씨·렌더링)를 삭제할까요? 저장한 장소와 설정은 유지됩니다.', 'Clear all cached data (map, terrain, weather, render)? Saved places and settings are kept.', 'すべてのキャッシュデータを削除しますか？保存した場所と設定は維持されます。');
    const confirmed = typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(message) : true;
    if (!confirmed) return;
    setClearingScope(scope);
    void clearCachedStorage(scope).then((next) => setCacheStats(next)).finally(() => setClearingScope(null));
  };

  if (!visible) return null;

  const attributionGroups: ReadonlyArray<{ title: string; items: readonly AttributionEntry[] }> = [
    { title: L3(language, '외부 API · 공공 데이터', 'APIs & Public Data', '外部API・公開データ'), items: API_DATA_ATTRIBUTIONS },
    { title: L3(language, '알고리즘 · 천문 카탈로그', 'Algorithms & Catalogs', 'アルゴリズム・星表'), items: ALGORITHM_CREDITS },
    { title: L3(language, '오픈소스 라이브러리', 'Open Source Libraries', 'オープンソースライブラリ'), items: OPEN_SOURCE_LICENSES },
  ];

  const resPct = Math.round(simResolution * 100);
  const resPresets = [0.5, 0.75, 1.0];

  return (
    <View style={[StyleSheet.absoluteFill, styles.root]} pointerEvents="box-none">
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={L3(language, '닫기', 'Close', '閉じる')} />
      <View style={styles.dialogWrap} pointerEvents="box-none">
        <View style={styles.dialog}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>{t('settings', language)}</Text>
            <TouchableOpacity activeOpacity={0.75} onPress={onClose} style={styles.closeBtn}>
              <X size={16} color="#CBD5E1" />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator>
            {/* 1. 언어 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>{t('languageSetting', language)}</Text>
              <View style={styles.card}>
                <WebSegmentRow
                  value={language}
                  onChange={setLanguage}
                  options={[
                    { value: 'ko', label: '한국어' },
                    { value: 'en', label: 'English' },
                    { value: 'ja', label: '日本語' },
                  ]}
                />
              </View>
            </View>

            {/* 2. 화면 모드 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>{L3(language, '화면 모드', 'Appearance', '表示モード')}</Text>
              <View style={styles.card}>
                <WebSegmentRow
                  value={themeMode}
                  onChange={setThemeMode}
                  options={[
                    { value: 'dark', label: L3(language, '어둡게', 'Dark', 'ダーク') },
                    { value: 'light', label: L3(language, '밝게', 'Light', 'ライト') },
                    { value: 'system', label: L3(language, '시스템', 'System', 'システム') },
                  ]}
                />
                <Text style={styles.hint}>
                  {L3(language, '3D 하늘과 지도는 시인성을 위해 항상 어두운 톤으로 유지됩니다.', '3D sky and map views always remain dark for legibility.', '3Dの空と地図は視認性のため常にダーク表示になります。')}
                </Text>
              </View>
            </View>

            {/* 3. 시뮬레이션 품질 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>{L3(language, '시뮬레이션 품질', 'Simulation Quality', 'シミュレーション品質')}</Text>
              <View style={styles.card}>
                <WebSegmentRow
                  value={graphicsQuality}
                  onChange={setGraphicsQuality}
                  options={[
                    { value: 'high', label: L3(language, '고성능', 'High performance', '高性能') },
                    { value: 'low', label: L3(language, '최적화', 'Optimized', '最適化') },
                  ]}
                />
                <Text style={styles.hint}>
                  {L3(language, '고성능은 근거리 정밀 표현(건물 창문·도로 차선)과 자연 지형 디테일을 활성화합니다. 최적화는 이를 꺼서 GPU 부하와 데이터 사용을 줄입니다.', 'High performance enables near detail (windows & road markings) and natural terrain detail. Optimized disables them to reduce GPU load and data usage.', '高性能は近景ディテールと自然地形の表現を有効にします。最適化はこれらをオフにして負荷とデータ通信を抑えます。')}
                </Text>
              </View>
            </View>

            {/* 3-2. 웹 렌더링 엔진 (WebGPU / WebGL2) */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>{L3(language, '렌더링 엔진 (웹)', 'Render Engine (Web)', '描画エンジン (Web)')}</Text>
              <View style={styles.card}>
                <WebSegmentRow
                  value={webRenderBackend}
                  onChange={setWebRenderBackend}
                  options={[
                    { value: 'webgl', label: 'WebGL2' },
                    { value: 'auto', label: L3(language, '자동', 'Auto', '自動') },
                    { value: 'webgpu', label: 'WebGPU' },
                  ]}
                />
                <Text style={styles.hint}>
                  {webGpuCap == null
                    ? L3(language, '브라우저 WebGPU 지원 여부를 확인 중입니다...', 'Checking browser WebGPU support...', 'WebGPU対応を確認しています...')
                    : webGpuCap.supported
                      ? L3(
                          language,
                          `WebGPU 지원 (${webGpuCap.adapterName ?? 'GPU'}${webGpuCap.isFallbackAdapter ? ' · 소프트웨어' : ''}). 자동 모드는 Windows 하드웨어 WebGPU를 우선 사용하고 그 외 환경은 WebGL2를 유지합니다. 미지원·오류 시 자동으로 WebGL2로 폴백됩니다.`,
                          `WebGPU supported (${webGpuCap.adapterName ?? 'GPU'}${webGpuCap.isFallbackAdapter ? ' · software' : ''}). Auto prefers hardware WebGPU on Windows and keeps WebGL2 elsewhere, with automatic fallback to WebGL2 on error.`,
                          `WebGPU対応 (${webGpuCap.adapterName ?? 'GPU'}${webGpuCap.isFallbackAdapter ? ' · ソフトウェア' : ''})。自動モードはWindowsのハードウェアWebGPUを優先し、その他の環境ではWebGL2を維持します。`,
                        )
                      : L3(
                          language,
                          `이 브라우저에서는 WebGPU를 사용할 수 없어 WebGL2로 동작합니다 (${webGpuCap.reason}).`,
                          `WebGPU is unavailable in this browser; running on WebGL2 (${webGpuCap.reason}).`,
                          `このブラウザではWebGPUを利用できないためWebGL2で動作します (${webGpuCap.reason})。`,
                        )}
                </Text>
              </View>
            </View>

            {/* 4. 렌더링 해상도 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>{L3(language, '렌더링 해상도', 'Render Resolution', 'レンダリング解像度')}</Text>
              <View style={styles.card}>
                <View style={styles.resHeader}>
                  <Text style={styles.rowSub}>{L3(language, '내부 3D 버퍼 배율', 'Internal 3D buffer scale', '内部3Dバッファ倍率')}</Text>
                  <Text style={styles.resValue}>{resPct}%</Text>
                </View>
                <View style={styles.presetRow}>
                  {resPresets.map((p) => {
                    const active = Math.abs(simResolution - p) < 0.03;
                    return (
                      <TouchableOpacity key={p} activeOpacity={0.75} onPress={() => setSimResolution(p)} style={[styles.presetChip, active && styles.presetChipActive]}>
                        <Text style={[styles.presetText, active && styles.presetTextActive]}>{Math.round(p * 100)}%</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <View style={{ marginTop: 8 }}>
                  <GenericSlider thin theme={theme} value={((Math.max(0.5, simResolution) - 0.5) / 0.5) * 100} onChange={(v) => setSimResolution(0.5 + (v / 100) * 0.5)}>
                    <Text style={{ color: '#F8FAFC', fontSize: 10.5, fontWeight: '700' }}>{resPct}%</Text>
                  </GenericSlider>
                </View>
              </View>
            </View>

            {/* 4. 저장 데이터 */}
            <WebStorageSection
              language={language}
              cacheStats={cacheStats}
              clearingScope={clearingScope}
              onReloadCity={() => { requestCityReload(); onClose(); }}
              onClearStorage={handleClearStorage}
            />

            {/* 5. 앱 정보 */}
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>{t('aboutApp', language)}</Text>
              <View style={styles.card}>
                <View style={[styles.rowItem, styles.rowDivider]}>
                  <Text style={styles.rowSub}>{t('version', language)}</Text>
                  <Text style={styles.rowVal}>{Constants.expoConfig?.version ?? '—'}</Text>
                </View>
                <TouchableOpacity activeOpacity={0.75} onPress={() => Linking.openURL(PRIVACY_URL)} style={[styles.rowItem, styles.rowDivider]}>
                  <Text style={styles.rowSub}>{L3(language, '개인정보처리방침', 'Privacy policy', 'プライバシーポリシー')}</Text>
                  <ExternalLink size={14} color="#94A3B8" />
                </TouchableOpacity>
                <WebLicensesAccordion language={language} groups={attributionGroups} />
              </View>
            </View>

            {/* 6. 개발자 옵션 */}
            {DEV_PANEL_ENABLED && (
              <View style={styles.section}>
                <Text style={styles.sectionTitle}>{t('developerOptions', language)}</Text>
                <View style={{ gap: 8 }}>
                  {([
                    { label: t('simulationDebugMode', language), active: Boolean(isDebugMode), onToggle: () => setDebugMode(!isDebugMode) },
                    { label: L3(language, '물길 · 강깎기 (river)', 'River carve (river)', '河川掘削 (river)'), active: devRivers, onToggle: () => { const n = !devRivers; setRiversOverride(n); setDevRivers(n); } },
                    { label: L3(language, '입체 도로 (roads3d)', '3D roads (roads3d)', '立体道路 (roads3d)'), active: devRoads3d, onToggle: () => { const n = !devRoads3d; setRoads3dOverride(n); setDevRoads3d(n); } },
                    { label: L3(language, '근경 정밀 (near)', 'Near detail (near)', '近景精細 (near)'), active: devNear, onToggle: () => { const n = !devNear; setNearOverride(n); setDevNear(n); } },
                    { label: L3(language, '자연 지형 (nature)', 'Nature terrain (nature)', '自然地形 (nature)'), active: devNature, onToggle: () => { const n = !devNature; setNatureOverride(n); setDevNature(n); } },
                  ] as const).map((item) => (
                    <TouchableOpacity
                      key={item.label}
                      activeOpacity={0.78}
                      onPress={item.onToggle}
                      style={[styles.devBtn, item.active && styles.devBtnActive]}
                    >
                      <View style={styles.rowLeft}>
                        <Code2 size={15} color={item.active ? '#38BDF8' : '#94A3B8'} />
                        <Text style={[styles.rowLabel, item.active && { color: '#7DD3FC' }]}>{item.label}</Text>
                      </View>
                      <View style={[styles.togglePill, item.active && styles.togglePillOn]}>
                        <View style={[styles.toggleThumb, item.active && styles.toggleThumbOn]} />
                      </View>
                    </TouchableOpacity>
                  ))}
                  <Text style={styles.hint}>
                    {L3(
                      language,
                      'river · roads3d · near · nature 변경은 페이지 새로고침 후 완전히 반영됩니다.',
                      'Changes to river, roads3d, near, and nature take full effect after reloading the page.',
                      'river・roads3d・near・nature の変更はページ再読み込み後に反映されます。',
                    )}
                  </Text>
                </View>
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { zIndex: LAYER.sheet + 10 },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(2, 6, 23, 0.62)',
    ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(6px)' } as any) : null),
  },
  dialogWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  dialog: {
    width: '100%',
    maxWidth: 540,
    maxHeight: '86%',
    borderRadius: 16,
    backgroundColor: 'rgba(15, 23, 42, 0.96)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.24)',
    overflow: 'hidden',
    ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(20px)', boxShadow: '0 24px 60px rgba(0, 0, 0, 0.55)' } as any) : null),
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 15,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(148, 163, 184, 0.16)',
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#F8FAFC',
    letterSpacing: -0.2,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(30, 41, 59, 0.85)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.2)',
  },
  scroll: { flexShrink: 1 },
  scrollContent: { padding: 18, gap: 16 },
  section: { gap: 7 },
  sectionTitle: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#94A3B8',
    letterSpacing: 0.3,
    paddingLeft: 2,
  },
  card: {
    backgroundColor: 'rgba(30, 41, 59, 0.58)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.16)',
    padding: 12,
  },
  segmentTrack: {
    flexDirection: 'row',
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    borderRadius: 9,
    padding: 3,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    height: 32,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentBtnActive: {
    backgroundColor: '#38BDF8',
  },
  segmentText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#94A3B8',
  },
  segmentTextActive: {
    color: '#0F172A',
  },
  hint: {
    marginTop: 8,
    fontSize: 11.5,
    lineHeight: 16,
    color: '#94A3B8',
  },
  resHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  resValue: {
    fontFamily: monoFont,
    fontSize: 13,
    fontWeight: '800',
    color: '#38BDF8',
    fontVariant: ['tabular-nums'],
  },
  presetRow: {
    flexDirection: 'row',
    gap: 6,
  },
  presetChip: {
    flex: 1,
    height: 28,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.16)',
  },
  presetChipActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.18)',
    borderColor: '#38BDF8',
  },
  presetText: {
    fontFamily: monoFont,
    fontSize: 11.5,
    fontWeight: '700',
    color: '#CBD5E1',
  },
  presetTextActive: {
    color: '#7DD3FC',
  },
  rowItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
  },
  rowDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(148, 163, 184, 0.16)',
  },
  rowLeft: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowLabel: { fontSize: 13, fontWeight: '700', color: '#F1F5F9' },
  rowSub: { fontSize: 12.5, fontWeight: '600', color: '#CBD5E1' },
  rowVal: { fontFamily: monoFont, fontSize: 12.5, fontWeight: '700', color: '#E2E8F0', fontVariant: ['tabular-nums'] },
  linkAction: { fontSize: 12, fontWeight: '800', color: '#38BDF8' },
  reloadBtn: {
    marginTop: 10,
    height: 36,
    borderRadius: 9,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    backgroundColor: 'rgba(56, 189, 248, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.34)',
  },
  reloadBtnText: { fontSize: 12.5, fontWeight: '700', color: '#7DD3FC' },
  clearRow: { flexDirection: 'row', gap: 8, marginTop: 8 },
  clearBtn: {
    flex: 1,
    height: 34,
    borderRadius: 9,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.2)',
  },
  clearBtnText: { fontSize: 12, fontWeight: '700', color: '#E2E8F0' },
  clearBtnDanger: {
    flex: 1,
    height: 34,
    borderRadius: 9,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(248, 113, 113, 0.34)',
  },
  clearBtnDangerText: { fontSize: 12, fontWeight: '700', color: '#FCA5A5' },
  btnDisabled: { opacity: 0.42 },
  licensesWrap: { marginTop: 2 },
  licensesBody: {
    marginTop: 6,
    padding: 10,
    borderRadius: 9,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
  },
  licenseGroupTitle: { fontSize: 11, fontWeight: '800', color: '#38BDF8', marginBottom: 6 },
  licenseItem: { paddingVertical: 6 },
  licenseItemHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  libName: { flex: 1, fontSize: 12, fontWeight: '700', color: '#F1F5F9' },
  libMeta: { fontFamily: monoFont, fontSize: 11, color: '#94A3B8' },
  libLicense: { fontSize: 11, color: '#94A3B8', marginTop: 2 },
  devBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: 'rgba(30, 41, 59, 0.58)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.16)',
  },
  devBtnActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.12)',
    borderColor: 'rgba(56, 189, 248, 0.4)',
  },
  togglePill: {
    width: 38,
    height: 22,
    borderRadius: 11,
    padding: 2,
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    justifyContent: 'center',
  },
  togglePillOn: { backgroundColor: '#38BDF8' },
  toggleThumb: { width: 18, height: 18, borderRadius: 9, backgroundColor: '#94A3B8' },
  toggleThumbOn: { alignSelf: 'flex-end', backgroundColor: '#0F172A' },
});
