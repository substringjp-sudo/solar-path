import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  StyleSheet,
  View,
  Text,
  Modal,
  TextInput,
  ScrollView,
  Dimensions,
  Animated,
  PanResponder,
  Keyboard,
  Platform,
  Easing,
} from 'react-native';
import MapView, { PROVIDER_GOOGLE } from 'react-native-maps';
import Svg, { Rect } from 'react-native-svg';
import { MapPin, X, LocateFixed, Save, Trash2, Star, Check } from '../ui/icons';
import { DotIcon, PixelIcon } from '../glass/pixelIcons';
import { ChamferBorder } from '../glass/ChamferBorder';
import * as Location from 'expo-location';
import { useCelestialStore } from '../../store/useCelestialStore';
import { t, L3 } from '../../utils/ui/i18n';
import { radius, mono, type, tint, labelFor } from '../../theme/tokens';
import { useThemeColors } from '../../theme/useTheme';
import { RING } from '../../theme/glassTokens';
import { GlassSurface } from '../glass/GlassSurface';
import { PressScale, DotSpinner } from '../ui';
import { springTo, timeTo } from '../../theme/motion';
import { useAdministrativeArea } from '../../utils/reverseGeocode';

const { height: INITIAL_WINDOW_HEIGHT } = Dimensions.get('window');

export const MapPicker = ({
  visible,
  onClose,
  onSelect,
  location,
  savedLocations = [],
  addSavedLocation,
  removeSavedLocation,
}: any) => {
  const color = useThemeColors();
  const { language, homeCoords, setHomeCoords } = useCelestialStore();
  const [windowHeight, setWindowHeight] = useState(Dimensions.get('window').height || INITIAL_WINDOW_HEIGHT);
  const [overlayHeight, setOverlayHeight] = useState(windowHeight);
  const baseOverlayHeightRef = useRef(windowHeight);
  const slideAnim = useRef(new Animated.Value(windowHeight)).current;
  const keyboardPadAnim = useRef(new Animated.Value(0)).current;
  const rawKeyboardHeightRef = useRef(0);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);
  const focusedTargetRef = useRef<'coords' | 'saveName' | null>(null);

  const mapRef = useRef<MapView>(null);
  const scrollRef = useRef<ScrollView>(null);

  const [latInput, setLatInput] = useState(location?.coords?.latitude?.toFixed(6) || '37.566500');
  const [lonInput, setLonInput] = useState(location?.coords?.longitude?.toFixed(6) || '126.978000');
  const coordBackupRef = useRef<{ lat: string; lon: string }>({
    lat: location?.coords?.latitude?.toFixed(6) || '37.566500',
    lon: location?.coords?.longitude?.toFixed(6) || '126.978000',
  });
  const [saveName, setSaveName] = useState('');
  const [isLocating, setIsLocating] = useState(false);
  const [isEditingCoords, setIsEditingCoords] = useState(false);
  const isEditingCoordsRef = useRef(false);
  const [popup, setPopup] = useState<{ title: string; message: string; tone?: 'accent' | 'danger' } | null>(null);

  const parsedLat = useMemo(() => {
    const v = parseFloat(latInput);
    return Number.isFinite(v) ? v : undefined;
  }, [latInput]);
  const parsedLon = useMemo(() => {
    const v = parseFloat(lonInput);
    return Number.isFinite(v) ? v : undefined;
  }, [lonInput]);
  const pickedAdminName = useAdministrativeArea(parsedLat, parsedLon, language);

  const modalBaseHeight = Math.min(Math.round(windowHeight * 0.88), 760);
  // 헤더(~74px) + 하단 저장/선택 도크(~132px)를 제외한 스크롤뷰 초기 가시 높이에서
  // 지도 아래에 저장된 장소 목록이 첫 1~2개(약 115px)만 보이도록 지도 높이를 큼지막하게 배분합니다.
  const scrollViewportH = Math.max(360, modalBaseHeight - 206);
  const mapHeight = Math.round(Math.max(265, Math.min(395, scrollViewportH - 155)));

  const syncKeyboardOffset = (kbHeight: number, currentOverlayH: number, durationMs = 220) => {
    // 상단 위경도 입력 중일 때는 입력칸이 이미 뷰 최상단에 있으므로 화면을 위로 올리지 않습니다.
    if (isEditingCoordsRef.current || focusedTargetRef.current === 'coords') {
      Animated.timing(keyboardPadAnim, {
        toValue: 0,
        duration: Math.max(100, durationMs),
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }).start();
      return;
    }
    // 하단 장소 이름 입력 중일 때만 하단 도크를 키보드 위로 올립니다.
    const shrunkByLayout = Math.max(0, baseOverlayHeightRef.current - currentOverlayH);
    const maxAllowedLift = Math.max(0, modalBaseHeight - 240);
    const effectiveOffset = Math.min(maxAllowedLift, Math.max(0, kbHeight - shrunkByLayout));
    Animated.timing(keyboardPadAnim, {
      toValue: effectiveOffset,
      duration: Math.max(120, durationMs),
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  };

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEvent, (e) => {
      const kbH = e.endCoordinates?.height ?? 0;
      rawKeyboardHeightRef.current = kbH;
      const shouldLiftBottomDock = !isEditingCoordsRef.current && focusedTargetRef.current !== 'coords';
      setIsKeyboardOpen(kbH > 0 && shouldLiftBottomDock);
      syncKeyboardOffset(kbH, overlayHeight, e.duration ?? 220);
    });

    const hideSub = Keyboard.addListener(hideEvent, (e) => {
      rawKeyboardHeightRef.current = 0;
      setIsKeyboardOpen(false);
      syncKeyboardOffset(0, overlayHeight, e?.duration ?? 180);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [overlayHeight]);

  const handleClose = () => {
    Keyboard.dismiss();
    isEditingCoordsRef.current = false;
    focusedTargetRef.current = null;
    setIsEditingCoords(false);
    setPopup(null);
    timeTo(slideAnim, windowHeight, 'base', 'exit').start(onClose);
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gestureState) => {
        return Math.abs(gestureState.dy) > 10 && gestureState.dy > 0;
      },
      onPanResponderMove: (_, gestureState) => {
        if (gestureState.dy > 0) {
          slideAnim.setValue(gestureState.dy);
        }
      },
      onPanResponderRelease: (_, gestureState) => {
        if (gestureState.dy > 120 || gestureState.vy > 0.5) {
          handleClose();
        } else {
          springTo(slideAnim, 0, 'sheet').start();
        }
      },
    }),
  ).current;

  useEffect(() => {
    if (visible) {
      const curWinH = Dimensions.get('window').height || INITIAL_WINDOW_HEIGHT;
      setWindowHeight(curWinH);
      baseOverlayHeightRef.current = curWinH;
      rawKeyboardHeightRef.current = 0;
      focusedTargetRef.current = null;
      isEditingCoordsRef.current = false;
      setIsKeyboardOpen(false);
      setIsEditingCoords(false);
      setPopup(null);
      keyboardPadAnim.setValue(0);

      slideAnim.setValue(curWinH);
      springTo(slideAnim, 0, 'sheet').start();

      const lat = location?.coords?.latitude ?? 37.5665;
      const lon = location?.coords?.longitude ?? 126.9780;
      setLatInput(lat.toFixed(6));
      setLonInput(lon.toFixed(6));
      coordBackupRef.current = { lat: lat.toFixed(6), lon: lon.toFixed(6) };

      setTimeout(() => {
        scrollRef.current?.scrollTo({ y: 0, animated: false });
        mapRef.current?.animateToRegion(
          {
            latitude: lat,
            longitude: lon,
            latitudeDelta: 0.012,
            longitudeDelta: 0.012,
          },
          1,
        );
      }, 240);
    }
  }, [visible, location]);

  const handleJumpToLocation = (lat: number, lon: number, applyNow = false) => {
    setLatInput(lat.toFixed(6));
    setLonInput(lon.toFixed(6));
    coordBackupRef.current = { lat: lat.toFixed(6), lon: lon.toFixed(6) };
    mapRef.current?.animateToRegion(
      {
        latitude: lat,
        longitude: lon,
        latitudeDelta: 0.012,
        longitudeDelta: 0.012,
      },
      380,
    );
    if (applyNow) {
      onSelect({
        coords: {
          latitude: lat,
          longitude: lon,
          altitude: 0,
          accuracy: 0,
          altitudeAccuracy: 0,
          heading: 0,
          speed: 0,
        },
        timestamp: Date.now(),
      });
    }
  };

  const handleStartEditingCoords = () => {
    coordBackupRef.current = { lat: latInput, lon: lonInput };
    focusedTargetRef.current = 'coords';
    isEditingCoordsRef.current = true;
    setIsKeyboardOpen(false);
    keyboardPadAnim.setValue(0);
    setIsEditingCoords(true);
  };

  const handleSyncTypedCoordsToMap = () => {
    Keyboard.dismiss();
    isEditingCoordsRef.current = false;
    if (focusedTargetRef.current === 'coords') {
      focusedTargetRef.current = null;
    }
    setIsEditingCoords(false);
    const lat = parseFloat(latInput);
    const lon = parseFloat(lonInput);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      const latFixed = lat.toFixed(6);
      const lonFixed = lon.toFixed(6);
      setLatInput(latFixed);
      setLonInput(lonFixed);
      coordBackupRef.current = { lat: latFixed, lon: lonFixed };
      mapRef.current?.animateToRegion(
        {
          latitude: lat,
          longitude: lon,
          latitudeDelta: 0.012,
          longitudeDelta: 0.012,
        },
        320,
      );
    } else {
      setLatInput(coordBackupRef.current.lat);
      setLonInput(coordBackupRef.current.lon);
    }
  };

  const handleCancelEditingCoords = () => {
    Keyboard.dismiss();
    isEditingCoordsRef.current = false;
    if (focusedTargetRef.current === 'coords') {
      focusedTargetRef.current = null;
    }
    setLatInput(coordBackupRef.current.lat);
    setLonInput(coordBackupRef.current.lon);
    setIsEditingCoords(false);
  };

  const handleCurrentLocation = async () => {
    if (isLocating) return;
    setIsLocating(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        if (homeCoords) {
          handleJumpToLocation(homeCoords.latitude, homeCoords.longitude, true);
          return;
        }
        setPopup({
          title: t('permissionDenied', language),
          message: t('permissionDeniedMsg', language),
          tone: 'danger',
        });
        return;
      }

      // 1) 즉시 반응하도록 최근 캐시 위치나 앱 기동 시 측정한 homeCoords로 먼저 지도 중심 이동
      const lastKnown = await Location.getLastKnownPositionAsync({}).catch(() => null);
      const quickCoords = lastKnown?.coords ?? homeCoords;
      if (quickCoords) {
        handleJumpToLocation(quickCoords.latitude, quickCoords.longitude, true);
      }

      // 2) 실내 GPS 무한 대기를 막기 위해 3.5초 타임아웃으로 실시간 측위 시도
      const gpsPromise = Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      const timeoutPromise = new Promise<null>((res) => setTimeout(() => res(null), 3500));
      const fresh = await Promise.race([gpsPromise, timeoutPromise]).catch(() => null);

      if (fresh?.coords) {
        setHomeCoords({ latitude: fresh.coords.latitude, longitude: fresh.coords.longitude });
        handleJumpToLocation(fresh.coords.latitude, fresh.coords.longitude, true);
      } else if (!quickCoords) {
        setPopup({
          title: t('error', language),
          message: t('failedGetLocation', language),
          tone: 'danger',
        });
      }
    } catch (error) {
      if (homeCoords) {
        handleJumpToLocation(homeCoords.latitude, homeCoords.longitude, true);
      } else {
        console.error('Error getting location:', error);
        setPopup({
          title: t('error', language),
          message: t('failedGetLocation', language),
          tone: 'danger',
        });
      }
    } finally {
      setIsLocating(false);
    }
  };

  const handleManualSelect = () => {
    const lat = parseFloat(latInput);
    const lon = parseFloat(lonInput);
    if (!isNaN(lat) && !isNaN(lon)) {
      onSelect({
        coords: {
          latitude: lat,
          longitude: lon,
          altitude: 0,
          accuracy: 0,
          altitudeAccuracy: 0,
          heading: 0,
          speed: 0,
        },
        timestamp: Date.now(),
      });
      handleClose();
    }
  };

  const handleSaveLocation = () => {
    const lat = parseFloat(latInput);
    const lon = parseFloat(lonInput);
    if (isNaN(lat) || isNaN(lon)) {
      setPopup({
        title: t('error', language),
        message: t('invalidCoordsAlert', language),
        tone: 'danger',
      });
      return;
    }
    const finalName = saveName.trim() || pickedAdminName || '';
    if (!finalName) {
      setPopup({
        title: t('notification', language),
        message: t('enterPlaceNameAlert', language),
        tone: 'accent',
      });
      return;
    }

    addSavedLocation(finalName, lat, lon);
    setSaveName('');
    Keyboard.dismiss();
    setPopup({
      title: t('success', language),
      message: L3(language, `'${finalName}' 장소를 저장했습니다.`, `Saved '${finalName}'.`, `「${finalName}」を保存しました。`),
      tone: 'accent',
    });
  };

  const handleSelectSaved = (saved: any) => {
    handleJumpToLocation(saved.latitude, saved.longitude, true);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  };

  const isCloseTo = (latA: number, lonA: number) => {
    if (parsedLat == null || parsedLon == null) return false;
    return Math.hypot(latA - parsedLat, lonA - parsedLon) < 0.003;
  };

  return (
    <Modal
      visible={visible}
      animationType="fade"
      transparent={true}
      onRequestClose={() => {
        if (popup) {
          setPopup(null);
        } else {
          handleClose();
        }
      }}
    >
      <View
        style={styles.modalOverlay}
        onLayout={(e) => {
          const h = e.nativeEvent.layout.height;
          if (h > 0) {
            if (rawKeyboardHeightRef.current === 0 && h > baseOverlayHeightRef.current) {
              baseOverlayHeightRef.current = h;
            }
            setOverlayHeight(h);
            if (rawKeyboardHeightRef.current > 0) {
              syncKeyboardOffset(rawKeyboardHeightRef.current, h, 140);
            }
          }
        }}
      >
        <PressScale
          style={[StyleSheet.absoluteFill, { backgroundColor: color.scrim }]}
          activeOpacity={1}
          onPress={() => {
            if (isEditingCoords) {
              handleSyncTypedCoordsToMap();
            } else {
              handleClose();
            }
          }}
        />

        <Animated.View
          style={[
            styles.modalContainer,
            {
              height: modalBaseHeight,
              maxHeight: Math.max(300, overlayHeight - 16),
              transform: [{ translateY: slideAnim }],
            },
          ]}
        >
          <GlassSurface blurred solid style={styles.sheetGlass}>
          <View style={styles.dragHandleWrapper} {...panResponder.panHandlers}>
            <View style={[styles.dragHandle, { backgroundColor: tint(color.text, 0.28) }]} />
          </View>

          {/* 상단 헤더 (좌표 텍스트를 탭하면 인라인으로 직접 입력 가능, 입력 중에는 창 닫기 X 대신 입력 완료/취소 버튼 표시) */}
          <View style={[styles.header, { borderBottomColor: tint(color.text, 0.12) }]}>
            <View style={styles.headerTextCol}>
              <Text style={[styles.headerTitle, { color: color.text }]}>{t('changeLocation', language)}</Text>
              {isEditingCoords ? (
                <View style={styles.headerCoordEditRow}>
                  <View style={styles.coordInputWrap}>
                    <ChamferBorder strokeWidth={2} bevel="inset" color={tint(color.text, 0.22)} fill={tint(color.text, 0.08)} />
                    <TextInput
                      style={[styles.coordInput, { color: color.text }]}
                      value={latInput}
                      onFocus={() => {
                        focusedTargetRef.current = 'coords';
                        isEditingCoordsRef.current = true;
                        syncKeyboardOffset(0, overlayHeight, 100);
                      }}
                      onChangeText={(val) => setLatInput(val.replace(/[^0-9.-]/g, ''))}
                      onSubmitEditing={handleSyncTypedCoordsToMap}
                      placeholder={t('latitude', language)}
                      placeholderTextColor={color.textMute}
                      keyboardType="decimal-pad"
                      returnKeyType="done"
                      autoFocus
                    />
                  </View>
                  <View style={styles.coordInputWrap}>
                    <ChamferBorder strokeWidth={2} bevel="inset" color={tint(color.text, 0.22)} fill={tint(color.text, 0.08)} />
                    <TextInput
                      style={[styles.coordInput, { color: color.text }]}
                      value={lonInput}
                      onFocus={() => {
                        focusedTargetRef.current = 'coords';
                        isEditingCoordsRef.current = true;
                        syncKeyboardOffset(0, overlayHeight, 100);
                      }}
                      onChangeText={(val) => setLonInput(val.replace(/[^0-9.-]/g, ''))}
                      onSubmitEditing={handleSyncTypedCoordsToMap}
                      placeholder={t('longitude', language)}
                      placeholderTextColor={color.textMute}
                      keyboardType="decimal-pad"
                      returnKeyType="done"
                    />
                  </View>
                  <PressScale
                    onPress={handleSyncTypedCoordsToMap}
                    style={styles.coordConfirmBtn}
                    activeOpacity={0.8}
                  >
                    <ChamferBorder strokeWidth={2} color={color.onAccent} fill={color.accent} />
                    <DotIcon Icon={Check} size={14} color={color.onAccent} />
                    <Text style={[styles.coordConfirmBtnText, { color: color.onAccent }]}>
                      {L3(language, '완료', 'Done', '完了')}
                    </Text>
                  </PressScale>
                  <PressScale
                    onPress={handleCancelEditingCoords}
                    style={styles.coordCancelBtn}
                    activeOpacity={0.75}
                  >
                    <ChamferBorder strokeWidth={2} color={tint(color.text, 0.22)} fill={tint(color.text, 0.08)} />
                    <X size={15} color={color.textDim} strokeWidth={RING.stroke} />
                  </PressScale>
                </View>
              ) : (
                <PressScale onPress={handleStartEditingCoords} activeOpacity={0.7}>
                  <Text style={[styles.headerSub, { color: color.textDim }]} numberOfLines={1}>
                    {pickedAdminName
                      ? `${pickedAdminName} · ${parsedLat?.toFixed(4) ?? ''}, ${parsedLon?.toFixed(4) ?? ''}`
                      : `${parsedLat?.toFixed(4) ?? ''}, ${parsedLon?.toFixed(4) ?? ''}`}
                  </Text>
                </PressScale>
              )}
            </View>
            {!isEditingCoords && (
              <PressScale onPress={handleClose} style={styles.closeBtn}>
                <ChamferBorder strokeWidth={2} color={tint(color.text, 0.24)} fill={tint(color.text, 0.08)} />
                <X size={16} color={color.text} strokeWidth={RING.stroke} />
              </PressScale>
            )}
          </View>

          {/* 메인 스크롤뷰: 1. 상단 큼지막한 지도 -> 2. 저장된 장소 목록 (첫 1~2개 노출, 스크롤 시 지도와 함께 스크롤) */}
          <ScrollView
            ref={scrollRef}
            style={styles.scrollContent}
            contentContainerStyle={styles.scrollPadding}
            showsVerticalScrollIndicator={true}
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            onScrollBeginDrag={() => {
              if (isEditingCoords) {
                handleSyncTypedCoordsToMap();
              }
            }}
          >
            {/* 1. 상단: 큼지막한 지도 (내 위치 버튼은 지도 우측 하단 하나로 통합) */}
            <View
              style={[styles.mapCard, { backgroundColor: tint(color.text, 0.06) }]}
              onTouchStart={() => {
                if (isEditingCoords) {
                  handleSyncTypedCoordsToMap();
                }
              }}
            >
              <View style={[styles.mapWrapper, { height: mapHeight }]}>
                <MapView
                  ref={mapRef}
                  provider={PROVIDER_GOOGLE}
                  userInterfaceStyle="dark"
                  style={StyleSheet.absoluteFillObject}
                  initialRegion={{
                    latitude: location?.coords?.latitude || 37.5665,
                    longitude: location?.coords?.longitude || 126.9780,
                    latitudeDelta: 0.012,
                    longitudeDelta: 0.012,
                  }}
                  onPress={(e) => {
                    const coord = e.nativeEvent?.coordinate;
                    if (!coord || !Number.isFinite(coord.latitude) || !Number.isFinite(coord.longitude)) return;
                    const latStr = coord.latitude.toFixed(6);
                    const lonStr = coord.longitude.toFixed(6);
                    setLatInput(latStr);
                    setLonInput(lonStr);
                    coordBackupRef.current = { lat: latStr, lon: lonStr };
                    mapRef.current?.animateCamera(
                      { center: { latitude: coord.latitude, longitude: coord.longitude } },
                      { duration: 220 },
                    );
                  }}
                  onRegionChangeComplete={(region) => {
                    if (!isEditingCoordsRef.current) {
                      const latStr = region.latitude.toFixed(6);
                      const lonStr = region.longitude.toFixed(6);
                      setLatInput(latStr);
                      setLonInput(lonStr);
                      coordBackupRef.current = { lat: latStr, lon: lonStr };
                    }
                  }}
                  showsUserLocation={true}
                  showsMyLocationButton={false}
                />

                {/* 중앙 2px 픽셀 격자 십자선 오버레이 */}
                <View style={styles.crosshairContainer} pointerEvents="none">
                  <Svg width="36" height="36" viewBox="0 0 36 36" fill="none">
                    {/* 외곽 2px 픽셀 사각 링 (모서리 2px 비움) */}
                    <Rect x={12} y={10} width={12} height={2} fill={color.accent} />
                    <Rect x={12} y={24} width={12} height={2} fill={color.accent} />
                    <Rect x={10} y={12} width={2} height={12} fill={color.accent} />
                    <Rect x={24} y={12} width={2} height={12} fill={color.accent} />
                    {/* 중앙 2×2 도트 */}
                    <Rect x={17} y={17} width={2} height={2} fill={color.accent} />
                    {/* 상하좌우 2px 십자선 */}
                    <Rect x={17} y={2} width={2} height={6} fill={color.accent} />
                    <Rect x={17} y={28} width={2} height={6} fill={color.accent} />
                    <Rect x={2} y={17} width={6} height={2} fill={color.accent} />
                    <Rect x={28} y={17} width={6} height={2} fill={color.accent} />
                  </Svg>
                </View>

                {/* 지도 안 내 위치 플로팅 버튼 */}
                <PressScale
                  onPress={handleCurrentLocation}
                  disabled={isLocating}
                  style={styles.locateMeBtn}
                  activeOpacity={0.75}
                >
                  <ChamferBorder strokeWidth={2} color={tint(color.text, 0.28)} fill="rgba(11, 18, 32, 0.84)" />
                  {isLocating ? (
                    <DotSpinner size={16} color={color.accent} />
                  ) : (
                    <DotIcon Icon={LocateFixed} size={18} color={color.accent} />
                  )}
                </PressScale>
              </View>
              <ChamferBorder strokeWidth={2} bevel="inset" color={tint(color.text, 0.22)} />
            </View>

            {/* 2. 지도 아래: 저장된 장소 목록 (초기 화면에 첫 1~2개 노출, 스크롤 시 지도와 함께 전체 목록 탐색) */}
            <View style={styles.section}>
              <View style={styles.sectionHeaderRow}>
                <Text style={[styles.sectionTitle, labelFor(language), { color: color.textDim }]}>
                  {savedLocations.length > 0
                    ? `${t('savedPlaces', language)} · ${savedLocations.length}`
                    : t('savedPlaces', language)}
                </Text>
                {savedLocations.length > 2 && (
                  <Text style={[styles.scrollHintText, { color: color.textMute }]}>
                    {L3(language, '아래로 스크롤하여 더 보기', 'Scroll for more', 'スクロールしてさらに表示')}
                  </Text>
                )}
              </View>

              {savedLocations.length === 0 ? (
                <View style={styles.emptyCard}>
                  <ChamferBorder strokeWidth={2} color={tint(color.text, 0.20)} fill={tint(color.text, 0.06)} />
                  <DotIcon Icon={Star} size={14} color={color.textMute} />
                  <Text style={[styles.emptyText, { color: color.textDim }]}>{t('noSavedPlaces', language)}</Text>
                </View>
              ) : (
                <View style={styles.card}>
                  <ChamferBorder strokeWidth={2} color={tint(color.text, 0.20)} fill={tint(color.text, 0.06)} />
                  {savedLocations.map((loc: any, idx: number) => {
                    const selected = isCloseTo(loc.latitude, loc.longitude);
                    return (
                      <View
                        key={loc.id}
                        style={[
                          styles.savedRow,
                          idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: tint(color.text, 0.12) },
                          selected && { backgroundColor: tint(color.accent, 0.14) },
                        ]}
                      >
                        <PressScale style={styles.savedRowMain} onPress={() => handleSelectSaved(loc)}>
                          <View style={styles.savedIconBox}>
                            <ChamferBorder
                              strokeWidth={2}
                              color={selected ? color.onAccent : tint(color.text, 0.20)}
                              fill={selected ? color.accent : tint(color.text, 0.08)}
                            />
                            <DotIcon Icon={MapPin} size={14} color={selected ? color.onAccent : color.accent} />
                          </View>
                          <View style={styles.savedTextCol}>
                            <Text
                              style={[
                                styles.savedName,
                                { color: selected ? color.accent : color.text },
                              ]}
                              numberOfLines={1}
                            >
                              {loc.name}
                            </Text>
                            <Text style={[styles.savedCoords, { color: color.textDim }]} numberOfLines={1}>
                              {`${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)}`}
                            </Text>
                          </View>
                        </PressScale>
                        <PressScale
                          style={styles.applySavedChip}
                          onPress={() => {
                            onSelect({
                              coords: {
                                latitude: loc.latitude,
                                longitude: loc.longitude,
                                altitude: 0,
                                accuracy: 0,
                                altitudeAccuracy: 0,
                                heading: 0,
                                speed: 0,
                              },
                              timestamp: Date.now(),
                            });
                            handleClose();
                          }}
                        >
                          <ChamferBorder strokeWidth={2} color={tint(color.accent, 0.45)} fill={tint(color.accent, 0.18)} />
                          <Text style={[styles.applySavedChipText, { color: color.accent }]}>
                            {L3(language, '이동', 'Go', '移動')}
                          </Text>
                        </PressScale>
                        <PressScale style={styles.deleteBtn} onPress={() => removeSavedLocation(loc.id)}>
                          <DotIcon Icon={Trash2} size={15} color={color.danger} />
                        </PressScale>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          </ScrollView>

          {/* 3. 하단 고정 도크: 선택된 장소 이름 입력·저장 + 이 위치 선택 (하단 이름 입력 시에만 이 도크가 키보드 위로 자연스럽게 올라감) */}
          <Animated.View
            style={[
              styles.footerBar,
              {
                backgroundColor: tint(color.text, 0.05),
                borderTopColor: tint(color.text, 0.12),
                paddingBottom: isKeyboardOpen ? 10 : 14,
                marginBottom: keyboardPadAnim,
              },
            ]}
          >
            <View style={styles.saveRow}>
              <View style={styles.nameInputWrap}>
                <ChamferBorder strokeWidth={2} bevel="inset" color={tint(color.text, 0.22)} fill={tint(color.text, 0.08)} />
                <TextInput
                  style={[styles.nameInput, { color: color.text }]}
                  placeholder={
                    pickedAdminName
                      ? `${pickedAdminName} (${t('enterPlaceName', language)})`
                      : t('enterPlaceName', language)
                  }
                  placeholderTextColor={color.textMute}
                  value={saveName}
                  onFocus={() => {
                    if (isEditingCoordsRef.current) {
                      isEditingCoordsRef.current = false;
                      setIsEditingCoords(false);
                    }
                    focusedTargetRef.current = 'saveName';
                    if (rawKeyboardHeightRef.current > 0) {
                      setIsKeyboardOpen(true);
                      syncKeyboardOffset(rawKeyboardHeightRef.current, overlayHeight, 160);
                    }
                  }}
                  onBlur={() => {
                    if (focusedTargetRef.current === 'saveName') {
                      focusedTargetRef.current = null;
                    }
                  }}
                  onChangeText={setSaveName}
                  onSubmitEditing={handleSaveLocation}
                  returnKeyType="done"
                />
              </View>
              <PressScale
                style={styles.saveBtn}
                onPress={handleSaveLocation}
              >
                <ChamferBorder strokeWidth={2} color={tint(color.accent, 0.45)} fill={tint(color.accent, 0.18)} />
                <DotIcon Icon={Save} size={15} color={color.accent} />
                <Text style={[styles.saveBtnText, { color: color.accent }]}>
                  {L3(language, '장소 저장', 'Save', '保存')}
                </Text>
              </PressScale>
            </View>

            <PressScale
              onPress={handleManualSelect}
              style={styles.confirmBtn}
            >
              <ChamferBorder strokeWidth={2} color={color.onAccent} fill={color.accent} />
              <PixelIcon kind="goArrow" size={16} color={color.onAccent} />
              <Text style={[styles.confirmBtnText, { color: color.onAccent }]} numberOfLines={1}>
                {pickedAdminName
                  ? `${pickedAdminName} · ${t('selectThisLocation', language)}`
                  : t('selectThisLocation', language)}
              </Text>
            </PressScale>
          </Animated.View>
          </GlassSurface>
        </Animated.View>

        {popup && (
          <View style={styles.popupOverlay} accessibilityViewIsModal>
            <PressScale
              style={[StyleSheet.absoluteFill, { backgroundColor: color.scrim }]}
              activeOpacity={1}
              onPress={() => setPopup(null)}
            />
            <View style={styles.popupCard}>
              <ChamferBorder
                strokeWidth={2}
                color={popup.tone === 'danger' ? color.danger : color.borderStrong}
                fill={color.panelRaised}
              />
              <View style={styles.popupHeadRow}>
                <View style={styles.popupIconBox}>
                  <ChamferBorder
                    strokeWidth={2}
                    color={tint(popup.tone === 'danger' ? color.danger : color.accent, 0.5)}
                    fill={tint(popup.tone === 'danger' ? color.danger : color.accent, 0.16)}
                  />
                  <DotIcon
                    Icon={popup.tone === 'danger' ? X : Check}
                    size={14}
                    color={popup.tone === 'danger' ? color.danger : color.accent}
                  />
                </View>
                <Text style={[styles.popupTitle, { color: color.text }]} numberOfLines={1}>
                  {popup.title}
                </Text>
              </View>
              <Text style={[styles.popupMessage, { color: color.textDim }]}>{popup.message}</Text>
              <PressScale style={styles.popupConfirmBtn} onPress={() => setPopup(null)}>
                <ChamferBorder
                  strokeWidth={2}
                  color={popup.tone === 'danger' ? color.danger : color.onAccent}
                  fill={popup.tone === 'danger' ? tint(color.danger, 0.2) : color.accent}
                />
                <Text
                  style={[
                    styles.popupConfirmText,
                    { color: popup.tone === 'danger' ? color.danger : color.onAccent },
                  ]}
                >
                  {L3(language, '확인', 'OK', '確認')}
                </Text>
              </PressScale>
            </View>
          </View>
        )}
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalOverlay: { flex: 1, backgroundColor: 'transparent', justifyContent: 'flex-end' },
  modalContainer: {
    backgroundColor: 'transparent',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.32,
    shadowRadius: 16,
    elevation: 20,
  },
  sheetGlass: { flex: 1, borderRadius: 0, borderTopLeftRadius: 0, borderTopRightRadius: 0, overflow: 'hidden' },
  dragHandleWrapper: { width: '100%', height: 20, justifyContent: 'center', alignItems: 'center', paddingTop: 6 },
  dragHandle: { width: 36, height: 4, borderRadius: 0 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  headerTextCol: {
    flex: 1,
    minWidth: 0,
  },
  headerTitle: {
    ...type.title,
  },
  headerSub: {
    fontSize: 11,
    marginTop: 2,
    fontFamily: mono,
  },
  headerCoordEditRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 5,
  },
  coordConfirmBtn: {
    height: 30,
    paddingHorizontal: 10,
    borderRadius: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  coordConfirmBtnText: {
    ...type.label,
    fontWeight: '700',
  },
  coordCancelBtn: {
    width: 30,
    height: 30,
    borderRadius: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scrollContent: {
    flex: 1,
  },
  scrollPadding: {
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 22,
    gap: 14,
  },
  section: {
    gap: 6,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  sectionTitle: {
    ...type.label,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    paddingLeft: 2,
  },
  scrollHintText: {
    fontSize: 11,
  },
  mapCard: {
    borderRadius: 0,
    overflow: 'hidden',
  },
  mapWrapper: {
    position: 'relative',
    width: '100%',
    overflow: 'hidden',
  },
  crosshairContainer: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    marginLeft: -18,
    marginTop: -18,
    width: 36,
    height: 36,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 10,
  },
  locateMeBtn: {
    position: 'absolute',
    bottom: 10,
    right: 10,
    width: 38,
    height: 38,
    borderRadius: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  coordInputWrap: {
    flex: 1,
    height: 30,
    justifyContent: 'center',
  },
  coordInput: {
    flex: 1,
    height: 30,
    paddingHorizontal: 8,
    paddingVertical: 0,
    fontSize: 12,
    fontFamily: mono,
    fontWeight: '700',
  },
  card: {
    borderRadius: 0,
    overflow: 'hidden',
  },
  emptyCard: {
    height: 44,
    borderRadius: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  emptyText: {
    fontSize: 12,
    fontWeight: '500',
  },
  savedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 8,
  },
  savedRowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minWidth: 0,
  },
  savedIconBox: {
    width: 30,
    height: 30,
    borderRadius: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  savedTextCol: {
    flex: 1,
    minWidth: 0,
  },
  savedName: {
    ...type.bodyStrong,
  },
  savedCoords: {
    fontSize: 11,
    fontFamily: mono,
    marginTop: 1,
  },
  applySavedChip: {
    paddingHorizontal: 10,
    height: 28,
    borderRadius: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  applySavedChipText: {
    ...type.label,
  },
  deleteBtn: {
    width: 30,
    height: 30,
    justifyContent: 'center',
    alignItems: 'center',
  },
  footerBar: {
    paddingHorizontal: 14,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  saveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  nameInputWrap: {
    flex: 1,
    height: 38,
    justifyContent: 'center',
  },
  nameInput: {
    flex: 1,
    height: 38,
    paddingHorizontal: 11,
    fontSize: 13,
  },
  saveBtn: {
    height: 38,
    paddingHorizontal: 12,
    borderRadius: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  saveBtnText: {
    ...type.label,
  },
  confirmBtn: {
    height: 44,
    borderRadius: 0,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
  },
  confirmBtnText: {
    ...type.bodyStrong,
  },
  popupOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 50,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  popupCard: {
    width: '100%',
    maxWidth: 320,
    padding: 18,
    gap: 12,
  },
  popupHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  popupIconBox: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  popupTitle: {
    flex: 1,
    ...type.title,
  },
  popupMessage: {
    ...type.body,
    lineHeight: 20,
  },
  popupConfirmBtn: {
    height: 40,
    marginTop: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  popupConfirmText: {
    ...type.bodyStrong,
  },
});
