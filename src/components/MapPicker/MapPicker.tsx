import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  StyleSheet,
  View,
  Text,
  Modal,
  TextInput,
  ScrollView,
  Dimensions,
  Alert,
  Animated,
  PanResponder,
  ActivityIndicator,
  Keyboard,
  Platform,
  Easing,
} from 'react-native';
import MapView, { PROVIDER_GOOGLE } from 'react-native-maps';
import Svg, { Circle, Line } from 'react-native-svg';
import { MapPin, X, Navigation, LocateFixed, Save, Trash2, Star } from 'lucide-react-native';
import * as Location from 'expo-location';
import { useCelestialStore } from '../../store/useCelestialStore';
import { t, L3 } from '../../utils/i18n';
import { color as DARK, radius, mono, type } from '../../theme/tokens';
import { PressScale } from '../ui';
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
  const color = DARK;
  const { language, homeCoords, setHomeCoords } = useCelestialStore();
  const [windowHeight, setWindowHeight] = useState(Dimensions.get('window').height || INITIAL_WINDOW_HEIGHT);
  const [overlayHeight, setOverlayHeight] = useState(windowHeight);
  const baseOverlayHeightRef = useRef(windowHeight);
  const slideAnim = useRef(new Animated.Value(windowHeight)).current;
  const keyboardPadAnim = useRef(new Animated.Value(0)).current;
  const rawKeyboardHeightRef = useRef(0);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);

  const mapRef = useRef<MapView>(null);
  const scrollRef = useRef<ScrollView>(null);

  const [latInput, setLatInput] = useState(location?.coords?.latitude?.toFixed(6) || '37.566500');
  const [lonInput, setLonInput] = useState(location?.coords?.longitude?.toFixed(6) || '126.978000');
  const [saveName, setSaveName] = useState('');
  const [isLocating, setIsLocating] = useState(false);

  const parsedLat = useMemo(() => {
    const v = parseFloat(latInput);
    return Number.isFinite(v) ? v : undefined;
  }, [latInput]);
  const parsedLon = useMemo(() => {
    const v = parseFloat(lonInput);
    return Number.isFinite(v) ? v : undefined;
  }, [lonInput]);
  const pickedAdminName = useAdministrativeArea(parsedLat, parsedLon);

  const modalBaseHeight = Math.min(Math.round(windowHeight * 0.88), 760);
  // 헤더(~74px) + 하단 저장/선택 도크(~132px)를 제외한 스크롤뷰 초기 가시 높이에서
  // 지도 아래에 저장된 장소 목록이 첫 1~2개(약 105px)만 보이도록 지도 높이를 큼지막하게 배분합니다.
  const scrollViewportH = Math.max(360, modalBaseHeight - 206);
  const mapHeight = Math.round(Math.max(245, Math.min(360, scrollViewportH - 220)));

  const syncKeyboardOffset = (kbHeight: number, currentOverlayH: number, durationMs = 220) => {
    // Android adjustResize 등으로 모달 오버레이 자체가 이미 줄어든 양을 차감해 이중 상승을 방지합니다.
    const shrunkByLayout = Math.max(0, baseOverlayHeightRef.current - currentOverlayH);
    const effectiveOffset = Math.max(0, kbHeight - shrunkByLayout);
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
      setIsKeyboardOpen(kbH > 0);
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
      setIsKeyboardOpen(false);
      keyboardPadAnim.setValue(0);

      slideAnim.setValue(curWinH);
      springTo(slideAnim, 0, 'sheet').start();

      const lat = location?.coords?.latitude ?? 37.5665;
      const lon = location?.coords?.longitude ?? 126.9780;
      setLatInput(lat.toFixed(6));
      setLonInput(lon.toFixed(6));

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

  const handleSyncTypedCoordsToMap = () => {
    const lat = parseFloat(latInput);
    const lon = parseFloat(lonInput);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      mapRef.current?.animateToRegion(
        {
          latitude: lat,
          longitude: lon,
          latitudeDelta: 0.012,
          longitudeDelta: 0.012,
        },
        320,
      );
    }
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
        Alert.alert(t('permissionDenied', language), t('permissionDeniedMsg', language));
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
        Alert.alert(t('error', language), t('failedGetLocation', language));
      }
    } catch (error) {
      if (homeCoords) {
        handleJumpToLocation(homeCoords.latitude, homeCoords.longitude, true);
      } else {
        console.error('Error getting location:', error);
        Alert.alert(t('error', language), t('failedGetLocation', language));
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
      Alert.alert(t('error', language), t('invalidCoordsAlert', language));
      return;
    }
    const finalName = saveName.trim() || pickedAdminName || '';
    if (!finalName) {
      Alert.alert(t('notification', language), t('enterPlaceNameAlert', language));
      return;
    }

    addSavedLocation(finalName, lat, lon);
    setSaveName('');
    Keyboard.dismiss();
    Alert.alert(
      t('success', language),
      L3(language, `'${finalName}' 장소를 저장했습니다.`, `Saved '${finalName}'.`, `「${finalName}」を保存しました。`),
    );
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
    <Modal visible={visible} animationType="fade" transparent={true} onRequestClose={handleClose}>
      <Animated.View
        style={[styles.modalOverlay, { paddingBottom: keyboardPadAnim }]}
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
          onPress={handleClose}
        />

        <Animated.View
          style={[
            styles.modalContainer,
            {
              height: modalBaseHeight,
              maxHeight: Math.max(300, overlayHeight - 16),
              backgroundColor: color.panelRaised,
              borderColor: color.borderStrong,
              transform: [{ translateY: slideAnim }],
            },
          ]}
        >
          <View style={styles.dragHandleWrapper} {...panResponder.panHandlers}>
            <View style={styles.dragHandle} />
          </View>

          {/* 상단 헤더 */}
          <View style={[styles.header, { borderBottomColor: color.border }]}>
            <View style={styles.headerTextCol}>
              <Text style={[styles.headerTitle, { color: color.text }]}>{t('changeLocation', language)}</Text>
              <Text style={[styles.headerSub, { color: color.textDim }]} numberOfLines={1}>
                {pickedAdminName
                  ? `${pickedAdminName} · ${parsedLat?.toFixed(4) ?? ''}, ${parsedLon?.toFixed(4) ?? ''}`
                  : t('pickOnMap', language)}
              </Text>
            </View>
            <PressScale onPress={handleClose} style={[styles.closeBtn, { backgroundColor: color.fill, borderColor: color.border }]}>
              <X size={18} color={color.text} />
            </PressScale>
          </View>

          {/* 메인 스크롤뷰: 1. 상단 큼지막한 지도 + 좌표 바 -> 2. 저장된 장소 목록 (첫 1~2개 노출, 스크롤 시 지도와 함께 스크롤) */}
          <ScrollView
            ref={scrollRef}
            style={styles.scrollContent}
            contentContainerStyle={styles.scrollPadding}
            showsVerticalScrollIndicator={true}
            keyboardShouldPersistTaps="handled"
          >
            {/* 1. 상단: 큼지막한 지도에서 직접 고르기 */}
            <View style={styles.section}>
              <View style={styles.sectionHeaderRow}>
                <Text style={[styles.sectionTitle, { color: color.textDim }]}>
                  {L3(language, '지도에서 선택', 'PICK ON MAP', '地図から選択')}
                </Text>
                <PressScale
                  onPress={handleCurrentLocation}
                  disabled={isLocating}
                  style={[styles.myLocChip, { backgroundColor: color.accentSoft, borderColor: color.accentLine }]}
                >
                  {isLocating ? (
                    <ActivityIndicator size="small" color={color.accent} style={{ transform: [{ scale: 0.7 }] }} />
                  ) : (
                    <LocateFixed size={12} color={color.accent} />
                  )}
                  <Text style={[styles.myLocChipText, { color: color.accent }]}>{t('myLocation', language)}</Text>
                </PressScale>
              </View>

              <View style={[styles.mapCard, { backgroundColor: color.panel, borderColor: color.border }]}>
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
                    onRegionChangeComplete={(region) => {
                      setLatInput(region.latitude.toFixed(6));
                      setLonInput(region.longitude.toFixed(6));
                    }}
                    showsUserLocation={true}
                    showsMyLocationButton={false}
                  />

                  {/* 중앙 십자선 오버레이 */}
                  <View style={styles.crosshairContainer} pointerEvents="none">
                    <Svg width="36" height="36" viewBox="0 0 40 40" fill="none">
                      <Circle cx="20" cy="20" r="8" stroke={color.accent} strokeWidth="2.5" opacity={0.85} />
                      <Circle cx="20" cy="20" r="1.8" fill={color.accent} />
                      <Line x1="20" y1="2" x2="20" y2="9" stroke={color.accent} strokeWidth="2.5" strokeLinecap="round" />
                      <Line x1="20" y1="31" x2="20" y2="38" stroke={color.accent} strokeWidth="2.5" strokeLinecap="round" />
                      <Line x1="2" y1="20" x2="9" y2="20" stroke={color.accent} strokeWidth="2.5" strokeLinecap="round" />
                      <Line x1="31" y1="20" x2="38" y2="20" stroke={color.accent} strokeWidth="2.5" strokeLinecap="round" />
                    </Svg>
                  </View>

                  {/* 지도 위 내 위치 플로팅 버튼 */}
                  <PressScale
                    onPress={handleCurrentLocation}
                    disabled={isLocating}
                    style={[
                      styles.locateMeBtn,
                      {
                        backgroundColor: color.panelRaised,
                        borderColor: color.borderStrong,
                      },
                    ]}
                    activeOpacity={0.75}
                  >
                    {isLocating ? (
                      <ActivityIndicator size="small" color={color.accent} />
                    ) : (
                      <LocateFixed size={18} color={color.accent} />
                    )}
                  </PressScale>
                </View>

                {/* 지도 하단 일체형 좌표(LAT / LON) 미세 조정 바 */}
                <View style={[styles.coordStrip, { borderTopColor: color.border, backgroundColor: color.panel }]}>
                  <View style={styles.coordField}>
                    <Text style={[styles.fieldLabel, { color: color.textMute }]}>LAT</Text>
                    <TextInput
                      style={[styles.coordInput, { color: color.text, borderColor: color.borderStrong, backgroundColor: color.fill }]}
                      value={latInput}
                      onChangeText={(val) => setLatInput(val.replace(/[^0-9.-]/g, ''))}
                      onEndEditing={handleSyncTypedCoordsToMap}
                      onSubmitEditing={handleSyncTypedCoordsToMap}
                      placeholder={t('latitude', language)}
                      placeholderTextColor={color.textMute}
                      keyboardType="decimal-pad"
                      returnKeyType="done"
                    />
                  </View>
                  <View style={styles.coordField}>
                    <Text style={[styles.fieldLabel, { color: color.textMute }]}>LON</Text>
                    <TextInput
                      style={[styles.coordInput, { color: color.text, borderColor: color.borderStrong, backgroundColor: color.fill }]}
                      value={lonInput}
                      onChangeText={(val) => setLonInput(val.replace(/[^0-9.-]/g, ''))}
                      onEndEditing={handleSyncTypedCoordsToMap}
                      onSubmitEditing={handleSyncTypedCoordsToMap}
                      placeholder={t('longitude', language)}
                      placeholderTextColor={color.textMute}
                      keyboardType="decimal-pad"
                      returnKeyType="done"
                    />
                  </View>
                </View>
              </View>
            </View>

            {/* 2. 지도 아래: 저장된 장소 목록 (초기 화면에 첫 1~2개 노출, 스크롤 시 지도와 함께 전체 목록 탐색) */}
            <View style={styles.section}>
              <View style={styles.sectionHeaderRow}>
                <Text style={[styles.sectionTitle, { color: color.textDim }]}>
                  {savedLocations.length > 0
                    ? `${t('savedPlaces', language)} · ${savedLocations.length}`
                    : t('savedPlaces', language)}
                </Text>
                {savedLocations.length > 2 && (
                  <Text style={[styles.scrollHintText, { color: color.textMute }]}>
                    {L3(language, '아래로 스크롤하여 더 보기', 'Scroll for more', 'スクロールして 더 보기')}
                  </Text>
                )}
              </View>

              {savedLocations.length === 0 ? (
                <View style={[styles.emptyCard, { backgroundColor: color.panel, borderColor: color.border }]}>
                  <Star size={14} color={color.textMute} />
                  <Text style={[styles.emptyText, { color: color.textDim }]}>{t('noSavedPlaces', language)}</Text>
                </View>
              ) : (
                <View style={[styles.card, { backgroundColor: color.panel, borderColor: color.border }]}>
                  {savedLocations.map((loc: any, idx: number) => {
                    const selected = isCloseTo(loc.latitude, loc.longitude);
                    return (
                      <View
                        key={loc.id}
                        style={[
                          styles.savedRow,
                          idx > 0 && { borderTopWidth: 1, borderTopColor: color.border },
                          selected && { backgroundColor: color.accentSoft },
                        ]}
                      >
                        <PressScale style={styles.savedRowMain} onPress={() => handleSelectSaved(loc)}>
                          <View
                            style={[
                              styles.savedIconBox,
                              {
                                backgroundColor: selected ? color.accent : color.fill,
                                borderColor: selected ? color.accent : color.border,
                              },
                            ]}
                          >
                            <MapPin size={14} color={selected ? color.onAccent : color.accent} />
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
                          <Text style={[styles.applySavedChipText, { color: color.accent }]}>
                            {L3(language, '이동', 'Go', '移動')}
                          </Text>
                        </PressScale>
                        <PressScale style={styles.deleteBtn} onPress={() => removeSavedLocation(loc.id)}>
                          <Trash2 size={15} color={color.danger} />
                        </PressScale>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          </ScrollView>

          {/* 3. 하단 고정 도크: 선택된 장소 이름 입력·저장 + 이 위치 선택 (키보드 상승 시 함께 자연스럽게 올라감) */}
          <View
            style={[
              styles.footerBar,
              {
                backgroundColor: color.panelRaised,
                borderTopColor: color.border,
                paddingBottom: isKeyboardOpen ? 10 : 14,
              },
            ]}
          >
            <View style={styles.saveRow}>
              <TextInput
                style={[styles.nameInput, { color: color.text, borderColor: color.borderStrong, backgroundColor: color.fill }]}
                placeholder={
                  pickedAdminName
                    ? `${pickedAdminName} (${t('enterPlaceName', language)})`
                    : t('enterPlaceName', language)
                }
                placeholderTextColor={color.textMute}
                value={saveName}
                onChangeText={setSaveName}
                onSubmitEditing={handleSaveLocation}
                returnKeyType="done"
              />
              <PressScale
                style={[styles.saveBtn, { backgroundColor: color.accentSoft, borderColor: color.accentLine }]}
                onPress={handleSaveLocation}
              >
                <Save size={15} color={color.accent} />
                <Text style={[styles.saveBtnText, { color: color.accent }]}>
                  {L3(language, '장소 저장', 'Save', '保存')}
                </Text>
              </PressScale>
            </View>

            <PressScale
              onPress={handleManualSelect}
              style={[styles.confirmBtn, { backgroundColor: color.accent }]}
            >
              <Navigation size={16} color={color.onAccent} />
              <Text style={[styles.confirmBtnText, { color: color.onAccent }]} numberOfLines={1}>
                {pickedAdminName
                  ? `${pickedAdminName} · ${t('selectThisLocation', language)}`
                  : t('selectThisLocation', language)}
              </Text>
            </PressScale>
          </View>
        </Animated.View>
      </Animated.View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'transparent',
    justifyContent: 'flex-end',
  },
  modalContainer: {
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.35,
    shadowRadius: 12,
    elevation: 20,
    overflow: 'hidden',
  },
  dragHandleWrapper: {
    width: '100%',
    height: 20,
    justifyContent: 'center',
    alignItems: 'center',
    paddingTop: 6,
  },
  dragHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.28)',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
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
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: radius.md,
    borderWidth: 1,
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
  myLocChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    height: 28,
    borderRadius: radius.sm,
    borderWidth: 1,
  },
  myLocChipText: {
    ...type.label,
  },
  mapCard: {
    borderRadius: radius.md,
    borderWidth: 1,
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
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 4,
  },
  coordStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderTopWidth: 1,
  },
  coordField: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  fieldLabel: {
    ...type.micro,
    width: 24,
  },
  coordInput: {
    flex: 1,
    height: 30,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 0,
    fontSize: 12,
    fontFamily: mono,
    fontWeight: '700',
  },
  card: {
    borderRadius: radius.md,
    borderWidth: 1,
    overflow: 'hidden',
  },
  emptyCard: {
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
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
    borderRadius: radius.sm,
    borderWidth: 1,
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
    paddingHorizontal: 8,
    height: 26,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: DARK.accentLine,
    backgroundColor: DARK.accentSoft,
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
    borderTopWidth: 1,
    gap: 8,
  },
  saveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  nameInput: {
    flex: 1,
    height: 38,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: 11,
    fontSize: 13,
  },
  saveBtn: {
    height: 38,
    paddingHorizontal: 12,
    borderRadius: radius.sm,
    borderWidth: 1,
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
    borderRadius: radius.md,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
  },
  confirmBtnText: {
    ...type.bodyStrong,
  },
});
