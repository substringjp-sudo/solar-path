import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { Check, LocateFixed, MapPin, Save, Star, Trash2, X } from '../ui/icons';
import { DotIcon, PixelIcon } from '../glass/pixelIcons';
import { ChamferBorder } from '../glass/ChamferBorder';
import { GlassSurface } from '../glass/GlassSurface';
import { PressScale, DotSpinner } from '../ui';
import { useCelestialStore } from '../../store/useCelestialStore';
import { useAdministrativeArea } from '../../utils/reverseGeocode';
import { useThemeColors } from '../../theme/useTheme';
import { RING } from '../../theme/glassTokens';
import { labelFor, mono, tint, type } from '../../theme/tokens';
import { L3, t } from '../../utils/ui/i18n';

const TILE_SIZE = 256;

function latLonToWorldPx(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const sinLat = Math.sin((clampedLat * Math.PI) / 180);
  const x = ((lon + 180) / 360) * scale;
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

function worldPxToLatLon(x: number, y: number, zoom: number): { lat: number; lon: number } {
  const scale = TILE_SIZE * Math.pow(2, zoom);
  const wrappedX = ((x % scale) + scale) % scale;
  const lon = (wrappedX / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * Math.max(0, Math.min(scale, y))) / scale;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return { lat, lon };
}

interface WebSlippyMapProps {
  lat: number;
  lon: number;
  height: number;
  accentColor: string;
  borderColor: string;
  isLocating: boolean;
  onChangeCenter: (lat: number, lon: number) => void;
  onDragStateChange?: (dragging: boolean) => void;
  onLocateMe: () => void;
}

const WebSlippyMap: React.FC<WebSlippyMapProps> = ({
  lat,
  lon,
  height,
  accentColor,
  borderColor,
  isLocating,
  onChangeCenter,
  onDragStateChange,
  onLocateMe,
}) => {
  const [zoom, setZoom] = useState(12);
  const [viewport, setViewport] = useState({ width: 480, height });
  const [isDragging, setIsDragging] = useState(false);
  const mapDivRef = useRef<HTMLDivElement | null>(null);
  const onChangeCenterRef = useRef(onChangeCenter);
  onChangeCenterRef.current = onChangeCenter;
  const onDragStateChangeRef = useRef(onDragStateChange);
  onDragStateChangeRef.current = onDragStateChange;
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    worldX: number;
    worldY: number;
    zoom: number;
    moved: boolean;
  } | null>(null);
  const wheelAccumRef = useRef(0);
  const lastWheelAtRef = useRef(0);
  const lastZoomStepAtRef = useRef(0);

  const centerWorld = useMemo(() => latLonToWorldPx(lat, lon, zoom), [lat, lon, zoom]);
  const maxTiles = Math.pow(2, zoom);

  const tiles = useMemo(() => {
    const halfW = viewport.width / 2;
    const halfH = height / 2;
    const minTx = Math.floor((centerWorld.x - halfW) / TILE_SIZE) - 1;
    const maxTx = Math.floor((centerWorld.x + halfW) / TILE_SIZE) + 1;
    const minTy = Math.max(0, Math.floor((centerWorld.y - halfH) / TILE_SIZE) - 1);
    const maxTy = Math.min(maxTiles - 1, Math.floor((centerWorld.y + halfH) / TILE_SIZE) + 1);
    const list: Array<{ key: string; url: string; left: number; top: number }> = [];
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        const wrapX = ((tx % maxTiles) + maxTiles) % maxTiles;
        list.push({
          key: `${zoom}-${tx}-${ty}`,
          url: `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${zoom}/${ty}/${wrapX}`,
          left: tx * TILE_SIZE - centerWorld.x + halfW,
          top: ty * TILE_SIZE - centerWorld.y + halfH,
        });
      }
    }
    return list;
  }, [centerWorld.x, centerWorld.y, height, maxTiles, viewport.width, zoom]);

  // 드래그 중 커서가 지도 밖으로 나가거나 브라우저 포커스를 잃어도 안전하게 추적·종료
  useEffect(() => {
    if (!isDragging || typeof window === 'undefined') return;
    const finishDrag = (ev?: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (ev && ev.pointerId !== d.pointerId) return;
      dragRef.current = null;
      setIsDragging(false);
      onDragStateChangeRef.current?.(false);
      if (ev && ev.type === 'pointerup' && !d.moved && mapDivRef.current) {
        const rect = mapDivRef.current.getBoundingClientRect();
        if (
          ev.clientX >= rect.left &&
          ev.clientX <= rect.right &&
          ev.clientY >= rect.top &&
          ev.clientY <= rect.bottom
        ) {
          const dx = ev.clientX - (rect.left + rect.width / 2);
          const dy = ev.clientY - (rect.top + rect.height / 2);
          const picked = worldPxToLatLon(d.worldX + dx, d.worldY + dy, d.zoom);
          onChangeCenterRef.current(picked.lat, picked.lon);
        }
      }
    };
    const onWinMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d || ev.pointerId !== d.pointerId) return;
      if (ev.pointerType === 'mouse' && ev.buttons === 0) {
        finishDrag(ev);
        return;
      }
      const dx = ev.clientX - d.startX;
      const dy = ev.clientY - d.startY;
      if (!d.moved && Math.hypot(dx, dy) < 5) return;
      d.moved = true;
      const next = worldPxToLatLon(d.worldX - dx, d.worldY - dy, d.zoom);
      onChangeCenterRef.current(next.lat, next.lon);
    };
    const onBlur = () => finishDrag();
    window.addEventListener('pointermove', onWinMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointermove', onWinMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      window.removeEventListener('blur', onBlur);
    };
  }, [isDragging]);

  // passive: false 네이티브 wheel 리스너로 터치패드 연속 스크롤을 누적해 1단계씩 부드럽게 줌
  useEffect(() => {
    const el = mapDivRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const now = performance.now();
      if (now - lastWheelAtRef.current > 180) wheelAccumRef.current = 0;
      lastWheelAtRef.current = now;

      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 24;
      else if (e.deltaMode === 2) dy *= 240;
      if (e.ctrlKey) dy *= 3.5;

      if (wheelAccumRef.current !== 0 && Math.sign(dy) !== Math.sign(wheelAccumRef.current)) {
        wheelAccumRef.current = 0;
      }
      wheelAccumRef.current += dy;

      const THRESHOLD = 120;
      if (Math.abs(wheelAccumRef.current) < THRESHOLD) return;
      const dir = wheelAccumRef.current > 0 ? -1 : 1;
      wheelAccumRef.current = 0;
      if (now - lastZoomStepAtRef.current < 110) return;
      lastZoomStepAtRef.current = now;
      setZoom((z) => Math.max(2, Math.min(18, z + dir)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const handlePointerDown = (e: any) => {
    if (typeof e.button === 'number' && e.button !== 0) return;
    e.preventDefault?.();
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      worldX: centerWorld.x,
      worldY: centerWorld.y,
      zoom,
      moved: false,
    };
    setIsDragging(true);
    onDragStateChange?.(true);
  };

  return (
    <View
      style={[styles.mapWrapper, { height }]}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (w > 0) setViewport({ width: w, height });
      }}
    >
      <div
        ref={mapDivRef}
        onPointerDown={handlePointerDown}
        style={{
          position: 'absolute',
          inset: 0,
          backgroundColor: '#0B1220',
          cursor: isDragging ? 'grabbing' : 'grab',
          overflow: 'hidden',
          touchAction: 'none',
          userSelect: 'none',
        }}
      >
        {tiles.map((tile) => (
          <img
            key={tile.key}
            src={tile.url}
            alt=""
            draggable={false}
            style={{ position: 'absolute', left: tile.left, top: tile.top, width: TILE_SIZE, height: TILE_SIZE, userSelect: 'none', pointerEvents: 'none' }}
          />
        ))}
      </div>

      <View style={styles.crosshair} pointerEvents="none">
        <View style={[styles.crosshairH, { backgroundColor: accentColor }]} />
        <View style={[styles.crosshairV, { backgroundColor: accentColor }]} />
        <View style={[styles.crosshairRing, { borderColor: accentColor }]} />
      </View>

      <View style={styles.zoomCol}>
        <PressScale onPress={() => setZoom((z) => Math.min(18, z + 1))} style={styles.zoomBtn}>
          <ChamferBorder strokeWidth={2} color={borderColor} fill="rgba(11, 18, 32, 0.86)" />
          <Text style={styles.zoomBtnText}>+</Text>
        </PressScale>
        <PressScale onPress={() => setZoom((z) => Math.max(2, z - 1))} style={styles.zoomBtn}>
          <ChamferBorder strokeWidth={2} color={borderColor} fill="rgba(11, 18, 32, 0.86)" />
          <Text style={styles.zoomBtnText}>−</Text>
        </PressScale>
      </View>

      <PressScale onPress={onLocateMe} disabled={isLocating} style={styles.locateMeBtn}>
        <ChamferBorder strokeWidth={2} color={borderColor} fill="rgba(11, 18, 32, 0.86)" />
        {isLocating ? <DotSpinner size={16} color={accentColor} /> : <DotIcon Icon={LocateFixed} size={18} color={accentColor} />}
      </PressScale>
    </View>
  );
};

interface WebSavedPlacesProps {
  savedLocations: any[];
  language: 'ko' | 'en' | 'ja';
  color: ReturnType<typeof useThemeColors>;
  onFocusSaved: (lat: number, lon: number) => void;
  onApplySaved: (lat: number, lon: number) => void;
  onRemoveSaved: (id: string) => void;
}

const WebSavedPlaces: React.FC<WebSavedPlacesProps> = ({
  savedLocations,
  language,
  color,
  onFocusSaved,
  onApplySaved,
  onRemoveSaved,
}) => (
  <View style={styles.section}>
    <Text style={[styles.sectionTitle, labelFor(language), { color: color.textDim }]}>
      {savedLocations.length > 0 ? `${t('savedPlaces', language)} · ${savedLocations.length}` : t('savedPlaces', language)}
    </Text>
    {savedLocations.length === 0 ? (
      <View style={styles.emptyCard}>
        <ChamferBorder strokeWidth={2} color={tint(color.text, 0.2)} fill={tint(color.text, 0.06)} />
        <DotIcon Icon={Star} size={14} color={color.textMute} />
        <Text style={[styles.emptyText, { color: color.textDim }]}>{t('noSavedPlaces', language)}</Text>
      </View>
    ) : (
      <View style={styles.card}>
        <ChamferBorder strokeWidth={2} color={tint(color.text, 0.2)} fill={tint(color.text, 0.06)} />
        {savedLocations.map((loc: any, idx: number) => (
          <View
            key={loc.id}
            style={[
              styles.savedRow,
              idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: tint(color.text, 0.12) },
            ]}
          >
            <PressScale style={styles.savedMain} onPress={() => onFocusSaved(loc.latitude, loc.longitude)}>
              <DotIcon Icon={MapPin} size={14} color={color.accent} />
              <View style={styles.savedTextCol}>
                <Text style={[styles.savedName, { color: color.text }]} numberOfLines={1}>{loc.name}</Text>
                <Text style={[styles.savedCoords, { color: color.textDim }]}>
                  {`${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)}`}
                </Text>
              </View>
            </PressScale>
            <PressScale style={styles.goChip} onPress={() => onApplySaved(loc.latitude, loc.longitude)}>
              <ChamferBorder strokeWidth={2} color={tint(color.accent, 0.45)} fill={tint(color.accent, 0.18)} />
              <Text style={[styles.goChipText, { color: color.accent }]}>{L3(language, '이동', 'Go', '移動')}</Text>
            </PressScale>
            <PressScale style={styles.delBtn} onPress={() => onRemoveSaved(loc.id)}>
              <DotIcon Icon={Trash2} size={15} color={color.danger} />
            </PressScale>
          </View>
        ))}
      </View>
    )}
  </View>
);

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
  const language = useCelestialStore((s) => s.language);
  const { width: winW, height: winH } = useWindowDimensions();

  const [latInput, setLatInput] = useState(location?.coords?.latitude?.toFixed(6) || '37.566500');
  const [lonInput, setLonInput] = useState(location?.coords?.longitude?.toFixed(6) || '126.978000');
  const [saveName, setSaveName] = useState('');
  const [isLocating, setIsLocating] = useState(false);
  const [isEditingCoords, setIsEditingCoords] = useState(false);
  const [isDraggingMap, setIsDraggingMap] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setIsDraggingMap(false);
      return;
    }
    setLatInput((location?.coords?.latitude ?? 37.5665).toFixed(6));
    setLonInput((location?.coords?.longitude ?? 126.978).toFixed(6));
    setIsEditingCoords(false);
    setIsDraggingMap(false);
    setNotice(null);
  }, [visible, location]);

  const parsedLat = useMemo(() => (Number.isFinite(parseFloat(latInput)) ? parseFloat(latInput) : 37.5665), [latInput]);
  const parsedLon = useMemo(() => (Number.isFinite(parseFloat(lonInput)) ? parseFloat(lonInput) : 126.978), [lonInput]);
  // 드래그 중에는 중간 좌표의 역지오코딩 요청을 생략하고, 손을 놓는 즉시(debounce 0 ms) 목적지 행정구역을 조회
  const [settledCoords, setSettledCoords] = useState<{ lat: number; lon: number }>({ lat: parsedLat, lon: parsedLon });
  useEffect(() => {
    if (!visible || isDraggingMap) return;
    setSettledCoords({ lat: parsedLat, lon: parsedLon });
  }, [visible, isDraggingMap, parsedLat, parsedLon]);
  const pickedAdminName = useAdministrativeArea(
    visible ? settledCoords.lat : undefined,
    visible ? settledCoords.lon : undefined,
    language,
    { debounceMs: isEditingCoords ? 220 : 0 },
  );

  const isDesktop = winW >= 768;
  const modalH = Math.min(Math.round(winH * 0.86), 740);
  const mapH = Math.round(Math.max(260, Math.min(380, modalH - 340)));

  const emitLocation = (lat: number, lon: number) => {
    onSelect({
      coords: { latitude: lat, longitude: lon, altitude: 0, accuracy: 0, altitudeAccuracy: 0, heading: 0, speed: 0 },
      timestamp: Date.now(),
    });
  };

  const handleCurrentLocation = () => {
    if (isLocating || typeof navigator === 'undefined' || !navigator.geolocation) return;
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLatInput(pos.coords.latitude.toFixed(6));
        setLonInput(pos.coords.longitude.toFixed(6));
        emitLocation(pos.coords.latitude, pos.coords.longitude);
        setIsLocating(false);
      },
      () => {
        setNotice(t('failedGetLocation', language));
        setIsLocating(false);
      },
      { timeout: 5000 },
    );
  };

  const handleSave = () => {
    const finalName = saveName.trim() || pickedAdminName || '';
    if (!finalName) {
      setNotice(t('enterPlaceNameAlert', language));
      return;
    }
    addSavedLocation(finalName, parsedLat, parsedLon);
    setSaveName('');
    setNotice(L3(language, `'${finalName}' 장소를 저장했습니다.`, `Saved '${finalName}'.`, `「${finalName}」を保存しました。`));
  };

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={[styles.overlay, isDesktop && styles.overlayDesktop]}>
        <PressScale style={[StyleSheet.absoluteFill, { backgroundColor: color.scrim }]} activeOpacity={1} onPress={onClose} />
        <View style={[styles.dialog, isDesktop && styles.dialogDesktop, { height: modalH }]}>
          <GlassSurface blurred solid style={styles.sheetGlass}>
            <View style={[styles.header, { borderBottomColor: tint(color.text, 0.12) }]}>
              <View style={styles.headerTextCol}>
                <Text style={[styles.headerTitle, { color: color.text }]}>{t('changeLocation', language)}</Text>
                {isEditingCoords ? (
                  <View style={styles.coordRow}>
                    <TextInput
                      style={[styles.coordInput, { color: color.text, borderColor: tint(color.text, 0.24) }]}
                      value={latInput}
                      onChangeText={(v) => setLatInput(v.replace(/[^0-9.-]/g, ''))}
                      placeholder={t('latitude', language)}
                      placeholderTextColor={color.textMute}
                    />
                    <TextInput
                      style={[styles.coordInput, { color: color.text, borderColor: tint(color.text, 0.24) }]}
                      value={lonInput}
                      onChangeText={(v) => setLonInput(v.replace(/[^0-9.-]/g, ''))}
                      placeholder={t('longitude', language)}
                      placeholderTextColor={color.textMute}
                    />
                    <PressScale onPress={() => setIsEditingCoords(false)} style={styles.coordDoneBtn}>
                      <ChamferBorder strokeWidth={2} color={color.onAccent} fill={color.accent} />
                      <DotIcon Icon={Check} size={14} color={color.onAccent} />
                    </PressScale>
                  </View>
                ) : (
                  <PressScale onPress={() => setIsEditingCoords(true)}>
                    <Text style={[styles.headerSub, { color: color.textDim }]} numberOfLines={1}>
                      {pickedAdminName
                        ? `${pickedAdminName} · ${parsedLat.toFixed(4)}, ${parsedLon.toFixed(4)}`
                        : `${parsedLat.toFixed(4)}, ${parsedLon.toFixed(4)}`}
                    </Text>
                  </PressScale>
                )}
              </View>
              <PressScale onPress={onClose} style={styles.closeBtn}>
                <ChamferBorder strokeWidth={2} color={tint(color.text, 0.24)} fill={tint(color.text, 0.08)} />
                <X size={16} color={color.text} strokeWidth={RING.stroke} />
              </PressScale>
            </View>

            <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollPad}>
              <View style={styles.mapCard}>
                <WebSlippyMap
                  lat={parsedLat}
                  lon={parsedLon}
                  height={mapH}
                  accentColor={color.accent}
                  borderColor={tint(color.text, 0.28)}
                  isLocating={isLocating}
                  onChangeCenter={(la, lo) => {
                    setLatInput(la.toFixed(6));
                    setLonInput(lo.toFixed(6));
                  }}
                  onDragStateChange={setIsDraggingMap}
                  onLocateMe={handleCurrentLocation}
                />
                <ChamferBorder strokeWidth={2} bevel="inset" color={tint(color.text, 0.22)} />
              </View>
              {notice ? <Text style={[styles.noticeText, { color: color.accent }]}>{notice}</Text> : null}
              <WebSavedPlaces
                savedLocations={savedLocations}
                language={language}
                color={color}
                onFocusSaved={(la, lo) => {
                  setLatInput(la.toFixed(6));
                  setLonInput(lo.toFixed(6));
                }}
                onApplySaved={(la, lo) => {
                  emitLocation(la, lo);
                  onClose();
                }}
                onRemoveSaved={removeSavedLocation}
              />
            </ScrollView>

            <View style={[styles.footer, { borderTopColor: tint(color.text, 0.12), backgroundColor: tint(color.text, 0.05) }]}>
              <View style={styles.saveRow}>
                <TextInput
                  style={[styles.nameInput, { color: color.text, borderColor: tint(color.text, 0.22), backgroundColor: tint(color.text, 0.08) }]}
                  placeholder={pickedAdminName ? `${pickedAdminName} (${t('enterPlaceName', language)})` : t('enterPlaceName', language)}
                  placeholderTextColor={color.textMute}
                  value={saveName}
                  onChangeText={setSaveName}
                  onSubmitEditing={handleSave}
                />
                <PressScale style={styles.saveBtn} onPress={handleSave}>
                  <ChamferBorder strokeWidth={2} color={tint(color.accent, 0.45)} fill={tint(color.accent, 0.18)} />
                  <DotIcon Icon={Save} size={15} color={color.accent} />
                  <Text style={[styles.saveBtnText, { color: color.accent }]}>{L3(language, '장소 저장', 'Save', '保存')}</Text>
                </PressScale>
              </View>
              <PressScale
                onPress={() => {
                  emitLocation(parsedLat, parsedLon);
                  onClose();
                }}
                style={styles.confirmBtn}
              >
                <ChamferBorder strokeWidth={2} color={color.onAccent} fill={color.accent} />
                <PixelIcon kind="goArrow" size={16} color={color.onAccent} />
                <Text style={[styles.confirmBtnText, { color: color.onAccent }]} numberOfLines={1}>
                  {pickedAdminName ? `${pickedAdminName} · ${t('selectThisLocation', language)}` : t('selectThisLocation', language)}
                </Text>
              </PressScale>
            </View>
          </GlassSurface>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end' },
  overlayDesktop: { justifyContent: 'center', alignItems: 'center', padding: 24 },
  dialog: { width: '100%' },
  dialogDesktop: { maxWidth: 640 },
  sheetGlass: { flex: 1, overflow: 'hidden' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  headerTextCol: { flex: 1, minWidth: 0 },
  headerTitle: { ...type.title },
  headerSub: { fontSize: 12, marginTop: 2, fontFamily: mono },
  coordRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  coordInput: { flex: 1, height: 30, paddingHorizontal: 8, fontSize: 12, fontFamily: mono, borderWidth: 1 },
  coordDoneBtn: { width: 32, height: 30, alignItems: 'center', justifyContent: 'center' },
  closeBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  scroll: { flex: 1 },
  scrollPad: { padding: 14, gap: 14 },
  mapCard: { overflow: 'hidden' },
  mapWrapper: { position: 'relative', width: '100%', overflow: 'hidden' },
  crosshair: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    width: 28,
    height: 28,
    marginLeft: -14,
    marginTop: -14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  crosshairH: { position: 'absolute', width: 24, height: 2 },
  crosshairV: { position: 'absolute', width: 2, height: 24 },
  crosshairRing: { width: 12, height: 12, borderWidth: 2 },
  zoomCol: { position: 'absolute', top: 10, right: 10, gap: 6 },
  zoomBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
  zoomBtnText: { color: '#F8FAFC', fontSize: 18, fontWeight: '700', lineHeight: 20 },
  locateMeBtn: { position: 'absolute', bottom: 10, right: 10, width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  noticeText: { fontSize: 12, fontWeight: '600' },
  section: { gap: 6 },
  sectionTitle: { ...type.label, textTransform: 'uppercase', letterSpacing: 0.8 },
  card: { overflow: 'hidden' },
  emptyCard: { height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  emptyText: { fontSize: 12 },
  savedRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 9, gap: 8 },
  savedMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 },
  savedTextCol: { flex: 1, minWidth: 0 },
  savedName: { ...type.bodyStrong },
  savedCoords: { fontSize: 11, fontFamily: mono },
  goChip: { paddingHorizontal: 10, height: 28, justifyContent: 'center', alignItems: 'center' },
  goChipText: { ...type.label },
  delBtn: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  footer: { padding: 14, borderTopWidth: StyleSheet.hairlineWidth, gap: 8 },
  saveRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  nameInput: { flex: 1, height: 38, paddingHorizontal: 11, fontSize: 13, borderWidth: 1 },
  saveBtn: { height: 38, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 5 },
  saveBtnText: { ...type.label },
  confirmBtn: { height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  confirmBtnText: { ...type.bodyStrong },
});
