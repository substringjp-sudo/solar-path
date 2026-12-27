import React, { useState, useEffect, useRef } from 'react';
import { View, Text, ScrollView, StyleSheet, Linking, Animated, Dimensions, PanResponder, Pressable, Platform, Alert } from 'react-native';
import { X, Shield, Info, Bell, Camera, MapPin, CheckCircle2, AlertCircle, Image, ExternalLink, Sunset, Sunrise, Sparkles, Sun, SunDim, Moon, MoonStar, Milestone, Star, Code2, Trash2, RefreshCw } from '../ui/icons';
import { DotIcon } from '../glass/pixelIcons';
import { useCelestialStore } from '../../store/useCelestialStore';
import { t, L3 } from '../../utils/ui/i18n';
import { PressScale, Chip } from '../ui';
import { Segmented } from '../ui/SettingsKit';
import { GenericSlider } from '../GenericSlider';
import { GlassSurface } from '../glass/GlassSurface';
import { OptionToggleTile } from '../glass/OptionToggleTile';
import { ChamferBorder } from '../glass/ChamferBorder';
import { DEFAULT_NOTIF_PREFS, LEAD_OPTIONS, type NotifPrefs } from '../../utils/notify/notificationPlan';
import { hasNotificationPermission } from '../../utils/notify/notificationScheduler';
import { PRIVACY_URL } from '../../config/links';
import { API_DATA_ATTRIBUTIONS, ALGORITHM_CREDITS, OPEN_SOURCE_LICENSES, type AttributionEntry } from '../../config/attributions';
import Constants from 'expo-constants';
import { springTo, timeTo } from '../../theme/motion';
import { dataColor as DARK_DATA, tint, labelFor } from '../../theme/tokens';
import { useThemeColors } from '../../theme/useTheme';
import { useStyles } from './SettingsModal.styles';
import { RING } from '../../theme/glassTokens';
import {
  clearCachedStorage,
  formatStorageBytes,
  measureCachedStorage,
  type ClearCacheScope,
  type StorageCacheStats,
} from '../../utils/cache/storageCleanup';
import { LAYER } from '../../theme/layers'; import { DEV_PANEL_ENABLED } from '../../utils/devPanelFlag';
import { riversOn, setRiversOverride } from '../../utils/terrain/riverTrial';
import { roads3dOn, setRoads3dOverride } from '../../utils/terrain/roadTrial';
import { natureOn, nearDetailOn, setNatureOverride, setNearOverride } from '../../engine/scene/terrainLook';

interface SettingsModalProps {
  visible: boolean;
  onClose: () => void;
  theme: any;
  dynamicTheme: any;
  /** "안내 다시 보기" — 처음 실행 안내(8번 화면)를 다시 엽니다. 없으면 이 줄을 그리지 않습니다. */
  onOpenGuide?: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  visible,
  onClose,
  theme,
  dynamicTheme,
  onOpenGuide,
}) => {
  const color = useThemeColors(); const styles = useStyles();
  const [windowHeight] = useState(Dimensions.get('window').height);
  const slideAnim = useRef(new Animated.Value(windowHeight)).current;

  const handleClose = () => {
    timeTo(slideAnim, windowHeight, 'base', 'exit').start(onClose);
  };

  // 드래그 제스처로 닫기 위한 PanResponder
  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gestureState) => {
        // 아래로 드래그하는 경향이 뚜렷할 때 제스처 획득 (dy > 10)
        return Math.abs(gestureState.dy) > 10 && gestureState.dy > 0;
      },
      onPanResponderMove: (_, gestureState) => {
        if (gestureState.dy > 0) {
          slideAnim.setValue(gestureState.dy);
        }
      },
      onPanResponderRelease: (_, gestureState) => {
        if (gestureState.dy > 120 || gestureState.vy > 0.5) {
          // 120px 이상 쓸어내렸거나 빠르게 휙 내렸을 때 닫기 실행
          handleClose();
        } else {
          // 덜 내렸으면 원래 위치로 통통 복귀
          springTo(slideAnim, 0, 'sheet').start();
        }
      },
    })
  ).current;

  useEffect(() => {
    if (visible) {
      slideAnim.setValue(windowHeight);
      springTo(slideAnim, 0, 'sheet').start();
    }
  }, [visible, windowHeight]);

  const { 
    locationPermission,
    cameraPermission,
    mediaPermission,
    checkPermissions,
    requestLocationPermission,
    requestCameraPermission,
    requestMediaPermission,
    isDebugMode,
    setDebugMode,
    language,
    setLanguage,
    themeMode,
    setThemeMode,
    statusBarIcon,
    setStatusBarIcon,
    graphicsQuality,
    setGraphicsQuality,
    simResolution,
    setSimResolution,
    notifPrefs: storedNotifPrefs,
    setNotifPref,
    requestCityReload,
  } = useCelestialStore();
  const notifPrefs: NotifPrefs = { ...DEFAULT_NOTIF_PREFS, ...storedNotifPrefs };
  const [notifGranted, setNotifGranted] = useState<boolean | null>(null);
  useEffect(() => {
    if (visible) hasNotificationPermission(false).then(setNotifGranted);
  }, [visible]);
  const toggleNotif = async (key: keyof Omit<NotifPrefs, 'leadMin'>) => {
    const next = !notifPrefs[key];
    setNotifPref(key, next);
    // 켤 때 권한을 묻습니다(이미 허용이면 조용히 지나감).
    if (next) setNotifGranted(await hasNotificationPermission(true));
  };

  const [showLicenses, setShowLicenses] = useState(false);
  const [cacheStats, setCacheStats] = useState<StorageCacheStats | null>(null);
  const [clearingScope, setClearingScope] = useState<ClearCacheScope | null>(null);
  const [devRivers, setDevRivers] = useState(() => riversOn());
  const [devRoads3d, setDevRoads3d] = useState(() => roads3dOn());
  const [devNear, setDevNear] = useState(() => nearDetailOn());
  const [devNature, setDevNature] = useState(() => natureOn());

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    measureCachedStorage().then((stats) => {
      if (!cancelled) setCacheStats(stats);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [visible]);

  const handleClearStorage = (scope: ClearCacheScope) => {
    if (clearingScope) return;
    const title = scope === 'map'
      ? L3(language, '위성·지형 캐시 비우기', 'Clear map & terrain cache', '衛星・地形キャッシュを削除')
      : L3(language, '전체 캐시 비우기', 'Clear all cached data', 'すべてのキャッシュを削除');
    const message = scope === 'map'
      ? L3(
          language,
          '저장된 위성사진, 지형 고도(DEM), 건물·지형 메시 캐시를 삭제합니다. 저장한 장소와 설정은 유지됩니다.',
          'Deletes cached satellite imagery, terrain elevation (DEM), and building/terrain meshes. Saved places and settings are kept.',
          'キャッシュされた衛星写真、地形標高(DEM)、建物・地形メッシュを削除します。保存した場所と設定は維持されます。',
        )
      : L3(
          language,
          '위성사진, 지형·건물, 날씨, 셰이더, 임시 캐시 파일을 모두 삭제합니다. 저장한 장소와 설정은 유지되며 다음 실행 시 필요한 데이터만 다시 받습니다.',
          'Deletes all cached satellite, terrain, building, weather, shader, and temporary files. Saved places and settings are kept.',
          '衛星写真、地形・建物、天気、シェーダー、一時ファイルをすべて削除します。保存した場所と設定は維持されます。',
        );
    Alert.alert(title, message, [
      { text: L3(language, '취소', 'Cancel', 'キャンセル'), style: 'cancel' },
      {
        text: L3(language, '비우기', 'Clear', '削除'),
        style: 'destructive',
        onPress: () => {
          setClearingScope(scope);
          void clearCachedStorage(scope)
            .then((next) => setCacheStats(next))
            .finally(() => setClearingScope(null));
        },
      },
    ]);
  };

  const handleLocationPress = () => {
    if (locationPermission === 'granted') return;
    if (locationPermission === 'denied') {
      Linking.openSettings();
    } else {
      requestLocationPermission();
    }
  };

  const handleCameraPress = () => {
    if (cameraPermission === 'granted') return;
    if (cameraPermission === 'denied') {
      Linking.openSettings();
    } else {
      requestCameraPermission();
    }
  };

  const handleMediaPress = () => {
    if (mediaPermission === 'granted') return;
    if (mediaPermission === 'denied') {
      Linking.openSettings();
    } else {
      requestMediaPermission();
    }
  };

  useEffect(() => {
    if (visible) {
      checkPermissions();
    }
  }, [visible, checkPermissions]);

  const lbl = labelFor(language);

  const openSystemSettings = () => {
    Linking.openSettings();
  };

  const attributionGroups: ReadonlyArray<{ title: string; items: readonly AttributionEntry[] }> = [
    { title: L3(language, '외부 API · 공공 데이터', 'APIs & Public Data', '外部API・公開データ'), items: API_DATA_ATTRIBUTIONS },
    { title: L3(language, '알고리즘 · 천문 카탈로그', 'Algorithms & Catalogs', 'アルゴリズム・星表'), items: ALGORITHM_CREDITS },
    { title: L3(language, '오픈소스 라이브러리', 'Open Source Libraries', 'オープンソースライブラリ'), items: OPEN_SOURCE_LICENSES },
  ];

  // 별도 팝업이 아니라, 아래 패널(독)이 그대로 위로 높아지는 모양: 어둡게 덮는 막 없이 같은 매트 판 · 같은 두꺼운 윗선.
  if (!visible) return null;
  return (
    <View
      style={[StyleSheet.absoluteFill, { zIndex: LAYER.sheet, elevation: Platform.OS === 'android' ? 110 : 0 }]}
      pointerEvents="box-none"
    >
      <View style={styles.overlay}>
        <Pressable
          style={[StyleSheet.absoluteFill, { backgroundColor: color.scrim }]}
          onPress={handleClose}
          accessibilityLabel={L3(language, '닫기', 'Close', '閉じる')}
        />
        <Animated.View style={[styles.modalWrap, { transform: [{ translateY: slideAnim }] }]}>
          <GlassSurface blurred solid style={styles.modalContainer}>
            {/* 드래그 닫기 핸들 바 */}
            <View style={styles.dragHandleWrapper} {...panResponder.panHandlers}>
              <View style={[styles.dragHandle, { backgroundColor: tint(color.text, 0.28) }]} />
            </View>

            {/* Header */}
            <View style={[styles.header, { borderBottomColor: tint(color.text, 0.12), paddingTop: 4 }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Text style={[styles.headerTitle, { color: color.text }]}>
                  {t('settings', language)}
                </Text>
              </View>
              <PressScale onPress={handleClose} style={styles.closeBtn}>
                <X size={18} color={color.text} strokeWidth={RING.stroke} />
                <ChamferBorder cut={4} strokeWidth={1.5} color={color.borderStrong} />
              </PressScale>
            </View>

            <ScrollView
              style={styles.scrollContent}
              contentContainerStyle={styles.scrollPadding}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
            >
              {/* 1. 언어 — 가장 자주 바꾸는 것부터(디자인 정리 2026-09-29) */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, lbl, { color: color.textDim }]}>{t('languageSetting', language)}</Text>
                <View style={styles.card}>
                  <Segmented value={language} onChange={setLanguage} options={[{ value: 'ko', label: '한국어', icon: 'langKo' }, { value: 'en', label: 'English', icon: 'langEn' }, { value: 'ja', label: '日本語', icon: 'langJa' }]} />
                </View>
              </View>

              {/* 1-b. 화면 모드 — 밝게는 패널·창·기록 탭·헤더만 밝힙니다. 하늘·지도 위와 촬영 화면은 늘 어둡습니다. */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, lbl, { color: color.textDim }]}>{L3(language, '화면 모드', 'Appearance', '表示モード')}</Text>
                <View style={styles.card}>
                  <Segmented value={themeMode} onChange={setThemeMode} options={[
                    { value: 'dark', label: L3(language, '어둡게', 'Dark', 'ダーク'), icon: 'moon' },
                    { value: 'light', label: L3(language, '밝게', 'Light', 'ライト'), icon: 'sun' },
                    { value: 'system', label: L3(language, '시스템', 'System', 'システム'), icon: 'device' },
                  ]} />
                </View>
                <Text style={[styles.modeHint, { color: color.textDim }]}>
                  {L3(language,
                    '하늘·지도·카메라 화면은 시인성을 위해 항상 어둡게 유지됩니다.',
                    'The sky, map, and camera views stay dark for legibility.',
                    '空・地図・カメラ画面は視認性のため常にダーク表示になります。')}
                </Text>
              </View>

              {/* 1-b2. 상단 알림바 아이콘 색 (배경은 검은색 고정) */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, lbl, { color: color.textDim }]}>{L3(language, '상단 알림바 아이콘', 'Status bar icons', 'ステータスバーアイコン')}</Text>
                <View style={styles.card}>
                  <Segmented value={statusBarIcon} onChange={setStatusBarIcon} options={[
                    { value: 'light', label: L3(language, '흰색 (밝게)', 'White', '白 (明るく)'), icon: 'sun' },
                    { value: 'dark', label: L3(language, '검은색 (어둡게)', 'Black', '黒 (暗く)'), icon: 'moon' },
                  ]} />
                </View>
              </View>

              {/* 1-b3. 시뮬레이션 품질 (고성능 / 최적화) */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, lbl, { color: color.textDim }]}>{L3(language, '시뮬레이션 품질', 'Simulation quality', 'シミュレーション品質')}</Text>
                <View style={styles.card}>
                  <Segmented value={graphicsQuality} onChange={setGraphicsQuality} options={[
                    { value: 'high', label: L3(language, '고성능', 'High performance', '高性能'), icon: 'stars' },
                    { value: 'low', label: L3(language, '최적화', 'Optimized', '最適化'), icon: 'device' },
                  ]} />
                  <View style={{ marginTop: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: tint(color.text, 0.1) }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <Text style={[styles.notifDesc, { color: color.textDim }]}>
                        {L3(language, '렌더링 해상도', 'Render resolution', 'レンダリング解像度')}
                      </Text>
                      <Text style={{ color: color.accent, fontSize: 12, fontWeight: '700' }}>
                        {Math.round(simResolution * 100)}%
                      </Text>
                    </View>
                    <GenericSlider
                      thin
                      theme={theme}
                      value={((simResolution - 0.25) / 0.75) * 100}
                      onChange={(v) => setSimResolution(0.25 + (v / 100) * 0.75)}
                    >
                      <Text style={{ color: color.text, fontSize: 11, fontWeight: '700' }}>
                        {Math.round(simResolution * 100)}%
                      </Text>
                    </GenericSlider>
                  </View>
                </View>
                <Text style={[styles.modeHint, { color: color.textDim }]}>
                  {L3(
                    language,
                    '고성능은 근거리 정밀 표현(건물 창문·도로 차선)과 자연 지형 디테일을 활성화합니다. 최적화는 이를 꺼서 발열·배터리·데이터 사용을 줄입니다.',
                    'High performance enables near detail (windows & road markings) and natural terrain detail. Optimized disables them to save battery and data.',
                    '高性能は近景ディテール（建物の窓・道路標示）と自然地形の表現を有効にします。最適化はこれらをオフにして負荷とデータ通信を抑えます。',
                  )}
                </Text>
              </View>

              {/* 1-c. 알림 — 공용 OptionToggleTile 그리드 */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, lbl, { color: color.textDim }]}>{L3(language, '알림', 'Notifications', '通知')}</Text>
                <View style={styles.tileGrid}>
                  {([
                    ['sunsetForecast', L3(language, '노을 예보', 'Sunset forecast', '夕焼け予報'), L3(language, '일몰 2시간 전 예측', '2 h before sunset', '日没2時間前予測'), Sunset, color.sun, false],
                    ['sunriseForecast', L3(language, '일출 예보', 'Sunrise forecast', '日の出予報'), L3(language, '전날 밤 10시 예측', '10 pm night before', '前夜22時予測'), Sunrise, color.sun, false],
                    ['goodOnly', L3(language, '좋음 이상만', 'Good days only', '良い日だけ'), L3(language, '좋음 이상 판정된 날만', 'Rated Good or better', '「良い」以上の日だけ'), Sparkles, '#10B981', true],
                    ['golden', L3(language, '골든아워', 'Golden hour', 'ゴールデンアワー'), L3(language, '일출 · 저녁 해 6°', 'Sunrise · sun at 6°', '日の出・夕方6°'), Sun, '#F59E0B', false],
                    ['blue', L3(language, '블루아워', 'Blue hour', 'ブルーアワー'), L3(language, '해 전후 푸른 하늘', 'Before/after sun', '前後青い空'), SunDim, '#38BDF8', false],
                    ['moonrise', L3(language, '월출', 'Moonrise', '月の出'), L3(language, '달이 뜰 때 알림', 'When Moon rises', '月が昇るとき'), Moon, color.moon, false],
                    ['crescent', L3(language, '가는 달', 'Thin crescent', '細い月'), L3(language, '초승달 · 그믐달', 'Thin crescent', '三日月・有明月'), MoonStar, color.moon, false],
                    ['milkyway', L3(language, '은하수', 'Milky Way', '天の川'), L3(language, '달 없는 어두운 밤', 'Moonless dark sky', '月明かりない夜'), Milestone, DARK_DATA.milkyway, false],
                    ['planets', L3(language, '보이는 행성', 'Planets up', '見える惑星'), L3(language, '박명 뒤 떠 있는 행성', 'Visible after dusk', '薄明後の惑星'), Star, DARK_DATA.planets, false],
                  ] as const).map(([key, title, desc, Icon, tone, full]) => (
                    <OptionToggleTile
                      key={key}
                      label={title}
                      subtitle={desc}
                      Icon={Icon}
                      tone={tone}
                      fullWidth={full}
                      active={!!notifPrefs[key]}
                      onPress={() => toggleNotif(key)}
                    />
                  ))}
                </View>
                <View style={[styles.card, { marginTop: 4 }]}>
                  <View style={[styles.notifLeadRow, { borderTopWidth: 0 }]}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <Text style={[styles.notifDesc, { color: color.textDim }]}>
                        {L3(language, '하늘 이벤트 알림 시점', 'Sky event alerts', '空のイベント通知のタイミング')}
                      </Text>
                      <Text style={{ color: color.accent, fontSize: 12, fontWeight: '700' }}>
                        {notifPrefs.leadMin === 0
                          ? L3(language, '정각', 'On time', '時刻どおり')
                          : notifPrefs.leadMin === 60
                            ? L3(language, '1시간 전', '1 h before', '1時間前')
                            : L3(language, `${notifPrefs.leadMin}분 전`, `${notifPrefs.leadMin} min before`, `${notifPrefs.leadMin}分前`)}
                      </Text>
                    </View>
                    <GenericSlider
                      thin
                      theme={theme}
                      value={(Math.max(0, LEAD_OPTIONS.indexOf(notifPrefs.leadMin as (typeof LEAD_OPTIONS)[number])) / (LEAD_OPTIONS.length - 1)) * 100}
                      onChange={(v) => {
                        const idx = Math.min(LEAD_OPTIONS.length - 1, Math.max(0, Math.round((v / 100) * (LEAD_OPTIONS.length - 1))));
                        setNotifPref('leadMin', LEAD_OPTIONS[idx]);
                      }}
                    >
                      <Text style={{ color: color.text, fontSize: 10.5, fontWeight: '700' }}>
                        {notifPrefs.leadMin === 0 ? L3(language, '정각', '0m', '定刻') : `${notifPrefs.leadMin}m`}
                      </Text>
                    </GenericSlider>
                  </View>
                </View>
                {notifGranted === false && (
                  <PressScale onPress={() => Linking.openSettings()} style={[styles.notifWarn, { backgroundColor: color.dangerSoft }]}>
                    <Bell size={13} color={color.danger} />
                    <Text style={[styles.notifDesc, { color: color.danger, flex: 1 }]}>
                      {L3(language, '알림 권한이 꺼져 있어 알림이 오지 않습니다. 눌러서 시스템 설정을 엽니다.', 'Notifications are off for this app. Tap to open system settings.', '通知が許可されていません。タップしてシステム設定を開きます。')}
                    </Text>
                  </PressScale>
                )}
              </View>

              {/* 2. 앱 권한 */}
              <View style={styles.section}>
                <View style={styles.sectionHeaderRow}>
                  <Text style={[styles.sectionTitle, lbl, { color: color.textDim }]}>{t('appPermissions', language)}</Text>
                </View>

                <View style={styles.card}>
                  {/* Camera Permission */}
                  <PressScale 
                    style={[styles.permissionRow, { borderBottomColor: tint(color.text, 0.1), borderBottomWidth: StyleSheet.hairlineWidth }]}
                    onPress={handleCameraPress}
                    activeOpacity={0.7}
                  >
                    <View style={styles.permIconContainer}>
                      <DotIcon Icon={Camera} size={16} color={color.text} />
                      <Text style={[styles.permLabel, { color: color.text }]}>{t('camera', language)}</Text>
                    </View>
                    <View style={styles.statusRow}>
                      {cameraPermission === 'granted' ? (
                        <View style={styles.badgeGranted}>
                          <CheckCircle2 size={12} color={color.success} />
                          <Text style={styles.badgeTextGranted}>{t('granted', language)}</Text>
                        </View>
                      ) : (
                        <View style={styles.badgeDenied}>
                          <AlertCircle size={12} color={color.danger} />
                          <Text style={styles.badgeTextDenied}>
                            {cameraPermission === 'denied' ? t('denied', language) : t('notGranted', language)}
                          </Text>
                        </View>
                      )}
                    </View>
                  </PressScale>

                  {/* Storage & Media Permission */}
                  <PressScale 
                    style={[styles.permissionRow, { borderBottomColor: tint(color.text, 0.1), borderBottomWidth: StyleSheet.hairlineWidth }]}
                    onPress={handleMediaPress}
                    activeOpacity={0.7}
                  >
                    <View style={styles.permIconContainer}>
                      <DotIcon Icon={Image} size={16} color={color.text} />
                      <Text style={[styles.permLabel, { color: color.text }]}>{t('storageMedia', language)}</Text>
                    </View>
                    <View style={styles.statusRow}>
                      {mediaPermission === 'granted' ? (
                        <View style={styles.badgeGranted}>
                          <CheckCircle2 size={12} color={color.success} />
                          <Text style={styles.badgeTextGranted}>{t('granted', language)}</Text>
                        </View>
                      ) : (
                        <View style={styles.badgeDenied}>
                          <AlertCircle size={12} color={color.danger} />
                          <Text style={styles.badgeTextDenied}>
                            {mediaPermission === 'denied' ? t('denied', language) : t('notGranted', language)}
                          </Text>
                        </View>
                      )}
                    </View>
                  </PressScale>

                  {/* 마이크 줄은 뺐습니다 — 앱은 소리를 녹음하지 않고, 매니페스트에서도 RECORD_AUDIO 를
                      지웠습니다(app.config.js, 점검 2026-09-29). */}
                  {/* Location Permission */}
                  <PressScale 
                    style={styles.permissionRow}
                    onPress={handleLocationPress}
                    activeOpacity={0.7}
                  >
                    <View style={styles.permIconContainer}>
                      <DotIcon Icon={MapPin} size={16} color={color.text} />
                      <Text style={[styles.permLabel, { color: color.text }]}>{t('location', language)}</Text>
                    </View>
                    <View style={styles.statusRow}>
                      {locationPermission === 'granted' ? (
                        <View style={styles.badgeGranted}>
                          <CheckCircle2 size={12} color={color.success} />
                          <Text style={styles.badgeTextGranted}>{t('granted', language)}</Text>
                        </View>
                      ) : (
                        <View style={styles.badgeDenied}>
                          <AlertCircle size={12} color={color.danger} />
                          <Text style={styles.badgeTextDenied}>
                            {locationPermission === 'denied' ? t('denied', language) : t('notGranted', language)}
                          </Text>
                        </View>
                      )}
                    </View>
                  </PressScale>

                  {/* System Settings Button */}
                  <PressScale 
                    onPress={openSystemSettings}
                    style={[styles.settingsBtn, { backgroundColor: tint(color.text, 0.08) }]}
                  >
                    <DotIcon Icon={Shield} size={14} color={color.text} />
                    <Text style={[styles.settingsBtnText, { color: color.text }]}>{t('manageSystemSettings', language)}</Text>
                  </PressScale>
                </View>
              </View>

              {/* 3. 저장 데이터 정리 */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, lbl, { color: color.textDim }]}>
                  {L3(language, '저장 데이터', 'Stored Data', '保存データ')}
                </Text>
                <View style={styles.card}>
                  <View style={[styles.infoRow, { borderBottomColor: tint(color.text, 0.1), borderBottomWidth: StyleSheet.hairlineWidth }]}>
                    <Text style={[styles.infoLabel, { color: color.textDim }]}>
                      {L3(language, '위성 · 지형 · 건물', 'Satellite · Terrain · Buildings', '衛星・地形・建物')}
                    </Text>
                    <Text style={[styles.infoValue, { color: color.text }]}>
                      {cacheStats ? formatStorageBytes(cacheStats.mapTerrainBytes) : '—'}
                    </Text>
                  </View>
                  <View style={[styles.infoRow, { borderBottomColor: tint(color.text, 0.1), borderBottomWidth: StyleSheet.hairlineWidth }]}>
                    <Text style={[styles.infoLabel, { color: color.textDim }]}>
                      {L3(language, '날씨 · 렌더링 · 임시', 'Weather · Render · Temp', '天気・描画・一時')}
                    </Text>
                    <Text style={[styles.infoValue, { color: color.text }]}>
                      {cacheStats ? formatStorageBytes(cacheStats.renderWeatherBytes) : '—'}
                    </Text>
                  </View>
                  <View style={[styles.infoRow, { borderBottomColor: tint(color.text, 0.1), borderBottomWidth: StyleSheet.hairlineWidth }]}>
                    <Text style={[styles.infoLabel, { color: color.textDim }]}>
                      {L3(language, '캐시 합계', 'Total cache', 'キャッシュ合計')}
                    </Text>
                    <Text style={[styles.infoValue, { color: color.accent, fontWeight: '800' }]}>
                      {cacheStats ? formatStorageBytes(cacheStats.totalBytes) : '—'}
                    </Text>
                  </View>
                  <PressScale
                    testID="settings-reload-current-city"
                    onPress={() => {
                      requestCityReload();
                      handleClose();
                    }}
                    style={[
                      styles.storageActionBtn,
                      {
                        flex: 0,
                        marginTop: 10,
                        backgroundColor: tint(color.accent, 0.14),
                        borderColor: tint(color.accent, 0.36),
                      },
                    ]}
                  >
                    <DotIcon Icon={RefreshCw} size={13} color={color.accent} />
                    <Text style={[styles.storageActionText, { color: color.accent }]}>
                      {L3(language, '현재 지역 도시·건물 다시 불러오기', 'Reload current area buildings & map', '現在地の建物・地図を再取得')}
                    </Text>
                  </PressScale>
                  <View style={styles.storageActionsRow}>
                    <PressScale
                      testID="settings-clear-map-cache"
                      onPress={() => handleClearStorage('map')}
                      disabled={clearingScope !== null || !cacheStats || cacheStats.mapTerrainBytes === 0}
                      style={[
                        styles.storageActionBtn,
                        {
                          backgroundColor: tint(color.text, 0.08),
                          borderColor: tint(color.text, 0.14),
                          opacity: clearingScope !== null || !cacheStats || cacheStats.mapTerrainBytes === 0 ? 0.45 : 1,
                        },
                      ]}
                    >
                      <DotIcon Icon={Trash2} size={13} color={color.text} />
                      <Text style={[styles.storageActionText, { color: color.text }]}>
                        {clearingScope === 'map'
                          ? L3(language, '정리 중...', 'Clearing...', '削除中...')
                          : L3(language, '위성·지형 비우기', 'Clear map', 'マップ削除')}
                      </Text>
                    </PressScale>
                    <PressScale
                      testID="settings-clear-all-cache"
                      onPress={() => handleClearStorage('all')}
                      disabled={clearingScope !== null || !cacheStats || cacheStats.totalBytes === 0}
                      style={[
                        styles.storageActionBtn,
                        {
                          backgroundColor: color.dangerSoft,
                          borderColor: tint(color.danger, 0.28),
                          opacity: clearingScope !== null || !cacheStats || cacheStats.totalBytes === 0 ? 0.45 : 1,
                        },
                      ]}
                    >
                      <DotIcon Icon={Trash2} size={13} color={color.danger} />
                      <Text style={[styles.storageActionText, { color: color.danger }]}>
                        {clearingScope === 'all'
                          ? L3(language, '정리 중...', 'Clearing...', '削除中...')
                          : L3(language, '전체 캐시 비우기', 'Clear all', 'すべて削除')}
                      </Text>
                    </PressScale>
                  </View>
                </View>
                <Text style={[styles.modeHint, { color: color.textDim }]}>
                  {L3(
                    language,
                    '저장한 장소와 앱 설정은 유지되며, 지운 위성·지형·날씨 데이터는 다시 볼 때 자동으로 내려받습니다.',
                    'Saved places and settings are kept. Cleared map, weather, and render data will re-download automatically when needed.',
                    '保存した場所と設定は維持され、削除したデータは再度表示する際に自動で再取得されます。',
                  )}
                </Text>
              </View>

              {/* 4. 앱 정보 */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, lbl, { color: color.textDim }]}>{t('aboutApp', language)}</Text>
                <View style={styles.card}>
                  {/* 처음 실행 튜토리얼을 다시 엽니다 */}
                  {onOpenGuide && (
                    <PressScale
                      style={[styles.infoRow, { borderBottomColor: tint(color.text, 0.1), borderBottomWidth: StyleSheet.hairlineWidth }]}
                      onPress={onOpenGuide}
                      accessibilityLabel={L3(language, '튜토리얼 다시 보기', 'Replay tutorial', 'チュートリアルをもう一度見る')}
                    >
                      <Text style={[styles.infoLabel, { color: color.text, fontWeight: '700' }]}>
                        {L3(language, '튜토리얼 다시 보기', 'Replay tutorial', 'チュートリアルをもう一度見る')}
                      </Text>
                      <Text style={{ color: color.accent, fontSize: 13, fontWeight: '800' }}>{L3(language, '열기', 'Open', '開く')}</Text>
                    </PressScale>
                  )}
                  <View style={[styles.infoRow, { borderBottomColor: tint(color.text, 0.1), borderBottomWidth: StyleSheet.hairlineWidth }]}>
                    <Text style={[styles.infoLabel, { color: color.textDim }]}>{t('version', language)}</Text>
                    <Text style={[styles.infoValue, { color: color.text }]}>{Constants.expoConfig?.version ?? '—'}</Text>
                  </View>

                  <View style={[styles.infoRow, { borderBottomColor: tint(color.text, 0.1), borderBottomWidth: StyleSheet.hairlineWidth }]}>
                    <Text style={[styles.infoLabel, { color: color.textDim }]}>{t('identifier', language)}</Text>
                    <Text style={[styles.infoValue, { color: color.text }]}>com.pplaner.forescape</Text>
                  </View>

                  {/* 개인정보처리방침(웹) — 스토어 등록 정보와 같은 주소 */}
                  <PressScale style={styles.infoRow} onPress={() => Linking.openURL(PRIVACY_URL)}>
                    <Text style={[styles.infoLabel, { color: color.textDim }]}>{L3(language, '개인정보처리방침', 'Privacy policy', 'プライバシーポリシー')}</Text>
                    <ExternalLink size={14} color={color.textDim} />
                  </PressScale>

                  {/* Open Source Licenses Trigger */}
                  <PressScale 
                    onPress={() => setShowLicenses(prev => !prev)}
                    style={[styles.licensesToggle, { borderTopColor: tint(color.text, 0.1), borderTopWidth: StyleSheet.hairlineWidth }]}
                  >
                    <View style={styles.licensesLabelRow}>
                      <Info size={14} color={color.text} />
                      <Text style={[styles.licensesToggleText, { color: color.text }]}>{t('openSourceLicenses', language)}</Text>
                    </View>
                    <Text style={{ color: color.accent, fontSize: 11, fontWeight: '700' }}>
                      {showLicenses ? L3(language, '접기', 'HIDE', '閉じる') : L3(language, '보기', 'SHOW', '表示')}
                    </Text>
                  </PressScale>

                  {/* Licenses & Attributions Accordion */}
                  {showLicenses && (
                    <View style={[styles.licensesContainer, { backgroundColor: tint(color.text, 0.05) }]}>
                      {attributionGroups.map((group, gIdx) => (
                        <View key={group.title} style={gIdx > 0 ? { marginTop: 12 } : undefined}>
                          <Text style={[styles.sectionTitle, lbl, { color: color.accent, marginBottom: 4, fontSize: 11 }]}>
                            {group.title}
                          </Text>
                          {group.items.map((lib, idx) => (
                            <PressScale
                              key={lib.name}
                              onPress={() => Linking.openURL(lib.url)}
                              style={[
                                styles.licenseItem,
                                idx < group.items.length - 1 && { borderBottomColor: tint(color.text, 0.1), borderBottomWidth: StyleSheet.hairlineWidth },
                              ]}
                            >
                              <View style={styles.licenseItemHeader}>
                                <Text style={[styles.libName, { color: color.text, flex: 1, marginRight: 8 }]}>{lib.name}</Text>
                                <Text style={[styles.libVersion, { color: color.textDim }]}>{lib.meta}</Text>
                              </View>
                              <Text style={styles.libLicense}>{lib.license}</Text>
                            </PressScale>
                          ))}
                        </View>
                      ))}
                    </View>
                  )}
                </View>
              </View>

              {/* 개발자 옵션 — 개발 빌드 또는 EXPO_PUBLIC_DEV_PANEL=1 빌드에서만, 맨 아래 */}
              {DEV_PANEL_ENABLED && (
                <View style={styles.section}>
                  <Text style={[styles.sectionTitle, lbl, { color: color.textDim }]}>{t('developerOptions', language)}</Text>
                  <View style={styles.tileGrid}>
                    <OptionToggleTile
                      label={t('simulationDebugMode', language)}
                      Icon={Code2}
                      tone={color.accent}
                      fullWidth
                      active={Boolean(isDebugMode)}
                      onPress={() => setDebugMode(!isDebugMode)}
                    />
                    <OptionToggleTile
                      label={L3(language, '물길 · 강깎기 (river)', 'River carve (river)', '河川掘削 (river)')}
                      Icon={Code2}
                      tone="#38BDF8"
                      active={devRivers}
                      onPress={() => { const next = !devRivers; setRiversOverride(next); setDevRivers(next); }}
                    />
                    <OptionToggleTile
                      label={L3(language, '입체 도로 (roads3d)', '3D roads (roads3d)', '立体道路 (roads3d)')}
                      Icon={Code2}
                      tone="#38BDF8"
                      active={devRoads3d}
                      onPress={() => { const next = !devRoads3d; setRoads3dOverride(next); setDevRoads3d(next); }}
                    />
                    <OptionToggleTile
                      label={L3(language, '근경 정밀 (near)', 'Near detail (near)', '近景精細 (near)')}
                      Icon={Code2}
                      tone="#10B981"
                      active={devNear}
                      onPress={() => { const next = !devNear; setNearOverride(next); setDevNear(next); }}
                    />
                    <OptionToggleTile
                      label={L3(language, '자연 지형 (nature)', 'Nature terrain (nature)', '自然地形 (nature)')}
                      Icon={Code2}
                      tone="#10B981"
                      active={devNature}
                      onPress={() => { const next = !devNature; setNatureOverride(next); setDevNature(next); }}
                    />
                  </View>
                  <Text style={[styles.modeHint, { color: color.textDim }]}>
                    {L3(
                      language,
                      'river · roads3d · near · nature 전환은 지역 다시 불러오기 또는 앱 재시작 후 완전히 반영됩니다.',
                      'Changes to river, roads3d, near, and nature take full effect after reloading the area or restarting.',
                      'river・roads3d・near・nature の変更は地域の再読み込みまたは再起動後に反映されます。',
                    )}
                  </Text>
                </View>
              )}
            </ScrollView>
          </GlassSurface>
        </Animated.View>
      </View>
    </View>
  );
};
