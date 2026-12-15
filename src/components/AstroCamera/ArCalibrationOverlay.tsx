/**
 * ArCalibrationOverlay.tsx — AR 카메라 방위각 위치보정 마법사.
 *
 * 현재 조건에서 가능한 보정 방법을 우선순위로 제안합니다:
 *  1. 태양 / 달 중앙 지시선 맞추기 (고도 3°~68°일 때)
 *  2. 반투명 3D 능선·건물 윤곽 드래그 맞추기 (전천후 ±0.5°)
 *  3. 미니맵에서 눈앞 목표물(건물·봉우리·도로) 찍기 (±1~2°)
 *  4. 정북 바라보고 안정화 대기 (수평 레벨 + 정지 감지)
 *  5. 자동 화면 보정 (기존 비전 능선·천체 인식)
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  Vibration,
  View,
} from 'react-native';
import Svg, { Circle, Line, Rect } from 'react-native-svg';
import {
  Check,
  ChevronLeft,
  Compass,
  MapPin,
  Moon,
  MoveHorizontal,
  RotateCcw,
  Sparkles,
  Sun,
  X,
} from '../ui/icons';
import { GlassSurface } from '../glass/GlassSurface';
import { ChamferBorder } from '../glass/ChamferBorder';
import { DotIcon } from '../glass/pixelIcons';
import { PressScale } from '../ui';
import { color, radius, space } from '../../theme/tokens';
import { TEXT } from '../../theme/glassTokens';

const TEXT_MUTED = color.textDim;
import { L3, type Language } from '../../utils/ui/i18n';
import { wrap360 } from '../../utils/math';

export type ArCalMode = 'choose' | 'sun' | 'moon' | 'drag' | 'map' | 'north';

export interface ArCalibrationOverlayProps {
  visible: boolean;
  language: Language;
  topInset: number;
  bottomInset: number;
  latitude: number;
  longitude: number;
  sunAzDeg: number;
  sunAltDeg: number;
  moonAzDeg: number;
  moonAltDeg: number;
  deviceAzDeg: number;
  devicePitchDeg: number;
  deviceRollDeg: number;
  angularSpeedRef: React.MutableRefObject<number>;
  hFovDeg: number;
  stageWidth: number;
  manualLocked: boolean;
  isVisionRunning: boolean;
  onPreviewDragYaw: (deltaDeg: number) => void;
  onRequestBlendForDrag: (active: boolean) => void;
  onCommitHeading: (trueAzDeg: number, methodLabel: string) => void;
  onRunVisionAuto: () => Promise<void>;
  onResetToCompass: () => void;
  onClose: () => void;
}

const TILE_PX = 256;
const MAP_H = 196;
const NORTH_HOLD_MS = 1200;

function lonLatToWorldPx(lon: number, lat: number, zoom: number): { x: number; y: number } {
  const n = Math.pow(2, zoom);
  const x = ((lon + 180) / 360) * n * TILE_PX;
  const latRad = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  const y =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) *
    n *
    TILE_PX;
  return { x, y };
}

function compassLabel(deg: number, lang: Language): string {
  const dirsKo = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
  const dirsEn = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const dirsJa = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'];
  const idx = Math.round(wrap360(deg) / 45) % 8;
  return lang === 'ko' ? dirsKo[idx] : lang === 'ja' ? dirsJa[idx] : dirsEn[idx];
}

export const ArCalibrationOverlay: React.FC<ArCalibrationOverlayProps> = ({
  visible,
  language,
  topInset,
  bottomInset,
  latitude,
  longitude,
  sunAzDeg,
  sunAltDeg,
  moonAzDeg,
  moonAltDeg,
  deviceAzDeg,
  devicePitchDeg,
  deviceRollDeg,
  angularSpeedRef,
  hFovDeg,
  stageWidth,
  manualLocked,
  isVisionRunning,
  onPreviewDragYaw,
  onRequestBlendForDrag,
  onCommitHeading,
  onRunVisionAuto,
  onResetToCompass,
  onClose,
}) => {
  const [mode, setMode] = useState<ArCalMode>('choose');
  const [dragYaw, setDragYaw] = useState(0);
  const dragYawRef = useRef(0);
  const dragStartRef = useRef(0);
  const hFovRef = useRef(hFovDeg);
  hFovRef.current = hFovDeg;
  const stageWRef = useRef(stageWidth);
  stageWRef.current = stageWidth;

  // 미니맵 상태
  const [mapZoom, setMapZoom] = useState<15 | 13>(15);
  const [mapWidth, setMapWidth] = useState(Math.max(240, stageWidth - 48));
  const [mapTap, setMapTap] = useState<{ dx: number; dy: number; bearingDeg: number; distM: number } | null>(null);

  // 정북 안정화 진행률 (0..1)
  const [northProgress, setNorthProgress] = useState(0);
  const northHoldMsRef = useRef(0);
  const rollRef = useRef(deviceRollDeg);
  rollRef.current = deviceRollDeg;
  const northCommittedRef = useRef(false);

  const canSun = sunAltDeg >= 3 && sunAltDeg <= 68;
  const canMoon = moonAltDeg >= 3 && moonAltDeg <= 68;

  // 열릴 때 초기화
  useEffect(() => {
    if (!visible) {
      setMode('choose');
      setDragYaw(0);
      dragYawRef.current = 0;
      onPreviewDragYaw(0);
      onRequestBlendForDrag(false);
      setMapTap(null);
      setNorthProgress(0);
      northHoldMsRef.current = 0;
      northCommittedRef.current = false;
    }
  }, [visible, onPreviewDragYaw, onRequestBlendForDrag]);

  // 드래그 모드 진입/해제 시 3D 겹쳐보기 자동 연동
  useEffect(() => {
    const active = visible && mode === 'drag';
    onRequestBlendForDrag(active);
    if (!active) {
      dragYawRef.current = 0;
      setDragYaw(0);
      onPreviewDragYaw(0);
    }
  }, [visible, mode, onRequestBlendForDrag, onPreviewDragYaw]);

  // 정북 안정화 루프: 수평(|roll| < 18°) & 정지(angularSpeed < 0.35) 시 1.2초 후 자동 확정
  useEffect(() => {
    if (!visible || mode !== 'north') {
      northHoldMsRef.current = 0;
      northCommittedRef.current = false;
      setNorthProgress(0);
      return;
    }
    let lastTs = Date.now();
    const timer = setInterval(() => {
      if (northCommittedRef.current) return;
      const now = Date.now();
      const dt = Math.min(120, now - lastTs);
      lastTs = now;
      const steady = angularSpeedRef.current < 0.35 && Math.abs(rollRef.current) < 18;
      if (steady) {
        northHoldMsRef.current = Math.min(NORTH_HOLD_MS, northHoldMsRef.current + dt);
      } else {
        northHoldMsRef.current = Math.max(0, northHoldMsRef.current - dt * 1.5);
      }
      const p = northHoldMsRef.current / NORTH_HOLD_MS;
      setNorthProgress(p);
      if (p >= 1) {
        northCommittedRef.current = true;
        Vibration.vibrate(35);
        onCommitHeading(0, L3(language, '정북 보정', 'True North', '真北補正'));
      }
    }, 50);
    return () => clearInterval(timer);
  }, [visible, mode, angularSpeedRef, language, onCommitHeading]);

  // 드래그 보정 PanResponder
  const dragPan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, gs) => Math.abs(gs.dx) > 2,
        onPanResponderGrant: () => {
          dragStartRef.current = dragYawRef.current;
        },
        onPanResponderMove: (_, gs) => {
          const degPerPx = hFovRef.current / Math.max(1, stageWRef.current);
          const next = Math.max(-180, Math.min(180, dragStartRef.current - gs.dx * degPerPx));
          dragYawRef.current = next;
          setDragYaw(next);
          onPreviewDragYaw(next);
        },
      }),
    [onPreviewDragYaw],
  );

  const nudgeDrag = useCallback(
    (delta: number) => {
      const next = Math.max(-180, Math.min(180, dragYawRef.current + delta));
      dragYawRef.current = next;
      setDragYaw(next);
      onPreviewDragYaw(next);
    },
    [onPreviewDragYaw],
  );

  // 미니맵 3×3 OSM 타일 계산
  const mapTiles = useMemo(() => {
    if (mode !== 'map' || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    const world = lonLatToWorldPx(longitude, latitude, mapZoom);
    const centerTx = Math.floor(world.x / TILE_PX);
    const centerTy = Math.floor(world.y / TILE_PX);
    const maxT = Math.pow(2, mapZoom);
    const tiles: Array<{ key: string; url: string; left: number; top: number }> = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const tx = ((centerTx + dx) % maxT + maxT) % maxT;
        const ty = centerTy + dy;
        if (ty < 0 || ty >= maxT) continue;
        tiles.push({
          key: `${mapZoom}/${tx}/${ty}`,
          url: `https://tile.openstreetmap.org/${mapZoom}/${tx}/${ty}.png`,
          left: (centerTx + dx) * TILE_PX - world.x + mapWidth / 2,
          top: ty * TILE_PX - world.y + MAP_H / 2,
        });
      }
    }
    const mPerPx = (156543.03392 * Math.cos((latitude * Math.PI) / 180)) / Math.pow(2, mapZoom);
    return { tiles, mPerPx };
  }, [mode, latitude, longitude, mapZoom, mapWidth]);

  if (!visible) return null;

  const isCelestial = mode === 'sun' || mode === 'moon';
  const targetBodyAz = mode === 'sun' ? sunAzDeg : moonAzDeg;
  const targetBodyAlt = mode === 'sun' ? sunAltDeg : moonAltDeg;
  const pitchDiff = targetBodyAlt - devicePitchDeg;
  const pitchAligned = Math.abs(pitchDiff) <= 4.5;

  const renderHeader = (title: string) => (
    <View style={[s.topBar, { top: topInset + 4 }]}>
      {mode !== 'choose' ? (
        <PressScale style={s.iconBtn} onPress={() => setMode('choose')}>
          <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.28)" fill="rgba(12, 16, 26, 0.72)" />
          <ChevronLeft size={18} color={TEXT} />
        </PressScale>
      ) : (
        <View style={s.iconBtnPlaceholder} />
      )}
      <GlassSurface blurred style={s.titlePill}>
        <DotIcon Icon={Compass} size={14} color={color.accent} />
        <Text style={s.titleText}>{title}</Text>
      </GlassSurface>
      <PressScale style={s.iconBtn} onPress={onClose}>
        <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.28)" fill="rgba(12, 16, 26, 0.72)" />
        <X size={16} color={TEXT} />
      </PressScale>
    </View>
  );

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {/* ── 1. 보정 방식 선택 화면 ── */}
      {mode === 'choose' && (
        <View style={s.chooseBackdrop}>
          {renderHeader(L3(language, 'AR 방향 보정', 'AR Heading Calibration', 'AR 方位補正'))}
          <GlassSurface blurred style={[s.chooseSheet, { marginBottom: Math.max(20, bottomInset * 0.45) }]}>
            <View style={s.sheetHead}>
              <Text style={s.sheetTitle}>
                {L3(language, '지금 가능한 보정 방법을 고르세요', 'Pick a calibration method', '今できる補正方法を選んでください')}
              </Text>
              <Text style={s.sheetSub}>
                {manualLocked
                  ? L3(language, '보정이 잠겨 있어 자이로로 안정 추적 중입니다.', 'Heading is locked to gyro tracking.', '方位がロックされジャイロで安定追従中です。')
                  : L3(language, '한 번 맞추면 나침반 간섭을 잠그고 자이로로 유지합니다.', 'Once aligned, compass drift is locked out using the gyro.', '一度合わせると磁気干渉を遮断しジャイロで維持します。')}
              </Text>
            </View>

            <ScrollView style={s.optionList} contentContainerStyle={s.optionListContent} showsVerticalScrollIndicator={false}>
              {canSun && (
                <PressScale style={s.optionCard} onPress={() => setMode('sun')}>
                  <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.07)" />
                  <View style={s.optionIcon}>
                    <ChamferBorder strokeWidth={2} color="rgba(255,196,70,0.45)" fill="rgba(255, 196, 70, 0.20)" />
                    <DotIcon Icon={Sun} size={18} color={color.sun} />
                  </View>
                  <View style={s.optionBody}>
                    <View style={s.optionTitleRow}>
                      <Text style={s.optionTitle}>{L3(language, '태양 중앙 맞추기', 'Align Sun to reticle', '太陽を中央に合わせる')}</Text>
                      <Text style={s.badgeGood}>{L3(language, `고도 ${Math.round(sunAltDeg)}° · ±0.5°`, `Alt ${Math.round(sunAltDeg)}° · ±0.5°`, `高度 ${Math.round(sunAltDeg)}°`)}</Text>
                    </View>
                    <Text style={s.optionDesc}>
                      {L3(language, '태양이 보이면 화면 가운데 원에 맞추고 확정합니다.', 'Center the visible Sun in the reticle and confirm.', '太陽が見えたら画面中央の円に合わせて確定します。')}
                    </Text>
                  </View>
                </PressScale>
              )}

              {canMoon && (
                <PressScale style={s.optionCard} onPress={() => setMode('moon')}>
                  <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.07)" />
                  <View style={s.optionIcon}>
                    <ChamferBorder strokeWidth={2} color="rgba(170,205,255,0.45)" fill="rgba(170, 205, 255, 0.20)" />
                    <DotIcon Icon={Moon} size={18} color={color.moon} />
                  </View>
                  <View style={s.optionBody}>
                    <View style={s.optionTitleRow}>
                      <Text style={s.optionTitle}>{L3(language, '달 중앙 맞추기', 'Align Moon to reticle', '月を中央に合わせる')}</Text>
                      <Text style={s.badgeGood}>{L3(language, `고도 ${Math.round(moonAltDeg)}° · ±0.5°`, `Alt ${Math.round(moonAltDeg)}° · ±0.5°`, `高度 ${Math.round(moonAltDeg)}°`)}</Text>
                    </View>
                    <Text style={s.optionDesc}>
                      {L3(language, '달이 보이면 화면 가운데 원에 맞추고 확정합니다.', 'Center the visible Moon in the reticle and confirm.', '月が見えたら画面中央の円に合わせて確定します。')}
                    </Text>
                  </View>
                </PressScale>
              )}

              <PressScale style={s.optionCard} onPress={() => setMode('drag')}>
                <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.07)" />
                <View style={s.optionIcon}>
                  <ChamferBorder strokeWidth={2} color="rgba(94,212,255,0.45)" fill="rgba(94, 212, 255, 0.20)" />
                  <DotIcon Icon={MoveHorizontal} size={18} color={color.accent} />
                </View>
                <View style={s.optionBody}>
                  <View style={s.optionTitleRow}>
                    <Text style={s.optionTitle}>{L3(language, '능선·건물 윤곽 드래그 맞추기', 'Drag 3D skyline & buildings', '稜線・建物の輪郭をドラッグ合わせ')}</Text>
                    {!canSun && !canMoon && (
                      <Text style={s.badgeRec}>{L3(language, '추천', 'Best', 'おすすめ')}</Text>
                    )}
                  </View>
                  <Text style={s.optionDesc}>
                    {L3(language, '3D 산·건물 윤곽을 좌우로 밀어 실사에 겹칩니다. 밤·흐린 날에도 정확해요.', 'Slide 3D buildings & ridges onto the camera view. Works day or night.', '3Dの山や建物を左右に動かして実写に重ねます。夜間や曇天でも正確です。')}
                  </Text>
                </View>
              </PressScale>

              <PressScale style={s.optionCard} onPress={() => setMode('map')}>
                <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.07)" />
                <View style={s.optionIcon}>
                  <ChamferBorder strokeWidth={2} color="rgba(130,224,150,0.45)" fill="rgba(130, 224, 150, 0.20)" />
                  <DotIcon Icon={MapPin} size={18} color="#7CE396" />
                </View>
                <View style={s.optionBody}>
                  <View style={s.optionTitleRow}>
                    <Text style={s.optionTitle}>{L3(language, '지도에서 눈앞 목표 찍기', 'Tap landmark on mini-map', '地図で目の前の目標をタップ')}</Text>
                    <Text style={s.badgeSub}>±1~2°</Text>
                  </View>
                  <Text style={s.optionDesc}>
                    {L3(language, '눈앞의 큰 건물·봉우리를 중앙선에 두고 지도에서 탭합니다.', 'Aim at a visible landmark, then tap it on the map.', '目の前の建物や山頂を中央線に合わせ、地図上でタップします。')}
                  </Text>
                </View>
              </PressScale>

              <PressScale style={s.optionCard} onPress={() => setMode('north')}>
                <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.07)" />
                <View style={s.optionIcon}>
                  <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.28)" fill="rgba(255, 255, 255, 0.12)" />
                  <DotIcon Icon={Compass} size={18} color={TEXT} />
                </View>
                <View style={s.optionBody}>
                  <View style={s.optionTitleRow}>
                    <Text style={s.optionTitle}>{L3(language, '정북 바라보고 맞추기', 'Face True North & hold', '真北を向いて合わせる')}</Text>
                    <Text style={s.badgeSub}>{L3(language, '간편', 'Quick', '簡単')}</Text>
                  </View>
                  <Text style={s.optionDesc}>
                    {L3(language, '정북을 알고 있다면 폰을 수평으로 정북에 대고 잠시 멈춥니다.', 'Hold the phone level facing True North until the ring fills.', '真北が分かる場合、水平にして真北を向き少し静止します。')}
                  </Text>
                </View>
              </PressScale>

              <PressScale
                style={s.optionCard}
                disabled={isVisionRunning}
                onPress={() => {
                  void onRunVisionAuto().then(() => onClose());
                }}
              >
                <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.07)" />
                <View style={s.optionIcon}>
                  <ChamferBorder strokeWidth={2} color="rgba(195,160,255,0.45)" fill="rgba(195, 160, 255, 0.20)" />
                  {isVisionRunning ? <ActivityIndicator size="small" color="#D2B6FF" /> : <DotIcon Icon={Sparkles} size={18} color="#D2B6FF" />}
                </View>
                <View style={s.optionBody}>
                  <Text style={s.optionTitle}>{L3(language, '자동 화면 보정 (한 장 촬영)', 'Auto-align from camera', '自動画面補正 (1枚解析)')}</Text>
                  <Text style={s.optionDesc}>
                    {L3(language, '산 능선·해·달을 자동으로 인식해 방위를 맞춥니다.', 'Detects ridgelines or Sun/Moon automatically.', '山の稜線や太陽・月を自動認識して方位を合わせます。')}
                  </Text>
                </View>
              </PressScale>
            </ScrollView>

            <View style={s.sheetFooter}>
              {manualLocked ? (
                <PressScale
                  style={s.footerGhostBtn}
                  onPress={() => {
                    onResetToCompass();
                    onClose();
                  }}
                >
                  <DotIcon Icon={RotateCcw} size={14} color={TEXT_MUTED} />
                  <Text style={s.footerGhostText}>{L3(language, '나침반 자동 복귀', 'Reset to compass', 'コンパスに戻す')}</Text>
                </PressScale>
              ) : (
                <View />
              )}
              <PressScale style={s.footerSkipBtn} onPress={onClose}>
                <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.26)" fill="rgba(255,255,255,0.10)" />
                <Text style={s.footerSkipText}>{L3(language, '건너뛰기', 'Skip', 'スキップ')}</Text>
              </PressScale>
            </View>
          </GlassSurface>
        </View>
      )}

      {/* ── 2. 태양 / 달 중앙 지시선 맞추기 ── */}
      {isCelestial && (
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
          {renderHeader(
            mode === 'sun'
              ? L3(language, '태양 중앙 맞추기', 'Align Sun', '太陽合わせ')
              : L3(language, '달 중앙 맞추기', 'Align Moon', '月合わせ'),
          )}
          <View style={s.reticleCenter} pointerEvents="none">
            <View style={[s.reticleRing, pitchAligned && s.reticleRingOk]}>
              <View style={s.reticleLineH} />
              <View style={s.reticleLineV} />
              <View style={[s.reticleDot, { backgroundColor: mode === 'sun' ? color.sun : color.moon }]} />
            </View>
            <GlassSurface blurred style={s.pitchPill}>
              <Text style={[s.pitchPillText, pitchAligned && { color: '#7CE396' }]}>
                {pitchAligned
                  ? L3(language, `고도 일치 (${Math.round(targetBodyAlt)}°)`, `Altitude matched (${Math.round(targetBodyAlt)}°)`, `高度一致 (${Math.round(targetBodyAlt)}°)`)
                  : pitchDiff > 0
                    ? L3(language, `카메라를 ${Math.abs(Math.round(pitchDiff))}° 위로 올리세요`, `Tilt up ${Math.abs(Math.round(pitchDiff))}°`, `${Math.abs(Math.round(pitchDiff))}° 上に向けてください`)
                    : L3(language, `카메라를 ${Math.abs(Math.round(pitchDiff))}° 아래로 내리세요`, `Tilt down ${Math.abs(Math.round(pitchDiff))}°`, `${Math.abs(Math.round(pitchDiff))}° 下に向けてください`)}
              </Text>
            </GlassSurface>
          </View>

          <GlassSurface blurred style={[s.actionDock, { bottom: Math.max(24, bottomInset * 0.45) }]}>
            <Text style={s.dockHint}>
              {mode === 'sun'
                ? L3(language, '태양을 가운데 원에 맞추고 아래 버튼을 누르세요.', 'Place the Sun inside the center circle and tap confirm.', '太陽を中央の円に合わせて確定を押してください。')
                : L3(language, '달을 가운데 원에 맞추고 아래 버튼을 누르세요.', 'Place the Moon inside the center circle and tap confirm.', '月を中央の円に合わせて確定を押してください。')}
            </Text>
            <PressScale
              style={s.primaryBtn}
              onPress={() => {
                Vibration.vibrate(30);
                onCommitHeading(
                  wrap360(targetBodyAz),
                  mode === 'sun'
                    ? L3(language, '태양 중앙 보정', 'Sun reticle', '太陽補正')
                    : L3(language, '달 중앙 보정', 'Moon reticle', '月補正'),
                );
              }}
            >
              <ChamferBorder strokeWidth={2} color={color.onAccent} fill={color.accent} />
              <DotIcon Icon={Check} size={16} color={color.onAccent} />
              <Text style={s.primaryBtnText}>
                {L3(language, `중앙에 맞췄어요 (${Math.round(wrap360(targetBodyAz))}°)`, `Confirm alignment (${Math.round(wrap360(targetBodyAz))}°)`, `合わせました (${Math.round(wrap360(targetBodyAz))}°)`)}
              </Text>
            </PressScale>
          </GlassSurface>
        </View>
      )}

      {/* ── 3. 반투명 3D 능선·건물 윤곽 드래그 맞추기 ── */}
      {mode === 'drag' && (
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
          {/* 전체 화면 좌우 드래그 영역 */}
          <View style={StyleSheet.absoluteFill} {...dragPan.panHandlers} />
          {renderHeader(L3(language, '능선·건물 윤곽 맞추기', 'Align 3D Skyline', '輪郭ドラッグ補正'))}

          <View style={s.dragGuideBadge} pointerEvents="none">
            <GlassSurface blurred style={s.pitchPill}>
              <MoveHorizontal size={14} color={color.accent} />
              <Text style={s.pitchPillText}>
                {L3(language, '화면을 좌우로 밀어 3D 건물·산 능선을 겹치세요', 'Drag left/right to match 3D buildings & ridges', '左右にドラッグして3D建物・稜線を重ねてください')}
              </Text>
            </GlassSurface>
          </View>

          <GlassSurface blurred style={[s.actionDock, { bottom: Math.max(24, bottomInset * 0.45) }]}>
            <View style={s.dragReadoutRow}>
              <Text style={s.dragReadoutLabel}>{L3(language, '방위 보정값', 'Yaw offset', '方位オフセット')}</Text>
              <Text style={s.dragReadoutVal}>
                {`${dragYaw >= 0 ? '+' : ''}${dragYaw.toFixed(1)}°`}
              </Text>
            </View>
            <View style={s.nudgeRow}>
              <PressScale style={s.nudgeBtn} onPress={() => nudgeDrag(-1)}><ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.10)" /><Text style={s.nudgeText}>-1°</Text></PressScale>
              <PressScale style={s.nudgeBtn} onPress={() => nudgeDrag(-0.2)}><ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.10)" /><Text style={s.nudgeText}>-0.2°</Text></PressScale>
              <PressScale style={s.nudgeBtn} onPress={() => nudgeDrag(-dragYawRef.current)}><ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.10)" /><Text style={s.nudgeText}>0°</Text></PressScale>
              <PressScale style={s.nudgeBtn} onPress={() => nudgeDrag(0.2)}><ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.10)" /><Text style={s.nudgeText}>+0.2°</Text></PressScale>
              <PressScale style={s.nudgeBtn} onPress={() => nudgeDrag(1)}><ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.10)" /><Text style={s.nudgeText}>+1°</Text></PressScale>
            </View>
            <PressScale
              style={s.primaryBtn}
              onPress={() => {
                Vibration.vibrate(30);
                onCommitHeading(
                  wrap360(deviceAzDeg + dragYawRef.current),
                  L3(language, '3D 윤곽 보정', '3D skyline align', '3D輪郭補正'),
                );
              }}
            >
              <ChamferBorder strokeWidth={2} color={color.onAccent} fill={color.accent} />
              <DotIcon Icon={Check} size={16} color={color.onAccent} />
              <Text style={s.primaryBtnText}>{L3(language, '이 위치로 확정', 'Lock alignment', 'この位置で確定')}</Text>
            </PressScale>
          </GlassSurface>
        </View>
      )}

      {/* ── 4. 지도에서 눈앞 목표 찍기 ── */}
      {mode === 'map' && (
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
          {renderHeader(L3(language, '지도 목표 찍기', 'Tap Map Landmark', '地図目標合わせ'))}
          {/* 상단 카메라 시야 중앙 수직 지시선 */}
          <View style={s.mapSightWrap} pointerEvents="none">
            <View style={s.mapSightLine} />
            <View style={s.mapSightCenterDot} />
          </View>

          <GlassSurface blurred style={[s.mapDock, { bottom: Math.max(18, bottomInset * 0.35) }]}>
            <View style={s.mapDockHead}>
              <Text style={s.dockHintLeft}>
                {L3(language, '눈앞 건물·봉우리를 중앙선에 맞추고 지도에서 탭하세요', 'Aim at a landmark, then tap it on the map', '目の前の目標を中央線に合わせ、地図でタップ')}
              </Text>
              <PressScale
                style={s.zoomToggleBtn}
                onPress={() => {
                  setMapZoom(z => (z === 15 ? 13 : 15));
                  setMapTap(null);
                }}
              >
                <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.26)" fill="rgba(255,255,255,0.12)" />
                <Text style={s.zoomToggleText}>
                  {mapZoom === 15
                    ? L3(language, '넓게 2km', 'Wide 2km', '広域 2km')
                    : L3(language, '근처 500m', 'Near 500m', '周辺 500m')}
                </Text>
              </PressScale>
            </View>

            <Pressable
              style={s.mapViewport}
              onLayout={e => {
                const w = e.nativeEvent.layout.width;
                if (w > 40) setMapWidth(w);
              }}
              onPress={e => {
                const { locationX, locationY } = e.nativeEvent;
                const dx = locationX - mapWidth / 2;
                const dy = locationY - MAP_H / 2;
                if (Math.hypot(dx, dy) < 10) return;
                const bearingDeg = wrap360((Math.atan2(dx, -dy) * 180) / Math.PI);
                const distM = Math.round(Math.hypot(dx, dy) * (mapTiles?.mPerPx ?? 4));
                setMapTap({ dx, dy, bearingDeg, distM });
              }}
            >
              {mapTiles?.tiles.map(t => (
                <Image
                  key={t.key}
                  source={{ uri: t.url, headers: { 'User-Agent': 'ForeScape-AR/1.0' } }}
                  style={{ position: 'absolute', left: t.left, top: t.top, width: TILE_PX, height: TILE_PX }}
                />
              ))}
              <Svg width={mapWidth} height={MAP_H} style={StyleSheet.absoluteFill} pointerEvents="none">
                {mapTap && (
                  <Line
                    x1={mapWidth / 2}
                    y1={MAP_H / 2}
                    x2={mapWidth / 2 + mapTap.dx}
                    y2={MAP_H / 2 + mapTap.dy}
                    stroke={color.accent}
                    strokeWidth={2.5}
                    strokeDasharray="5,4"
                  />
                )}
                {/* 내 위치 */}
                <Circle cx={mapWidth / 2} cy={MAP_H / 2} r={9} fill="rgba(59, 130, 246, 0.28)" />
                <Circle cx={mapWidth / 2} cy={MAP_H / 2} r={4.5} fill="#3B82F6" stroke="#FFFFFF" strokeWidth={1.8} />
                {mapTap && (
                  <Circle
                    cx={mapWidth / 2 + mapTap.dx}
                    cy={MAP_H / 2 + mapTap.dy}
                    r={6.5}
                    fill={color.accent}
                    stroke="#0A1018"
                    strokeWidth={2}
                  />
                )}
              </Svg>
              <View style={s.mapNorthBadge} pointerEvents="none">
                <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.26)" fill="rgba(10,16,24,0.78)" />
                <Text style={s.mapNorthText}>N</Text>
              </View>
              <ChamferBorder strokeWidth={2} bevel="inset" color="rgba(241,245,249,0.22)" />
            </Pressable>

            <PressScale
              style={[s.primaryBtn, !mapTap && s.primaryBtnDisabled]}
              disabled={!mapTap}
              onPress={() => {
                if (!mapTap) return;
                Vibration.vibrate(30);
                onCommitHeading(
                  mapTap.bearingDeg,
                  L3(language, '지도 목표 보정', 'Map landmark', '地図目標補正'),
                );
              }}
            >
              <ChamferBorder strokeWidth={2} color={color.onAccent} fill={color.accent} />
              <DotIcon Icon={Check} size={16} color={color.onAccent} />
              <Text style={s.primaryBtnText}>
                {mapTap
                  ? L3(
                      language,
                      `${compassLabel(mapTap.bearingDeg, language)} ${Math.round(mapTap.bearingDeg)}° (${mapTap.distM >= 1000 ? `${(mapTap.distM / 1000).toFixed(1)}km` : `${mapTap.distM}m`})로 확정`,
                      `Lock ${compassLabel(mapTap.bearingDeg, language)} ${Math.round(mapTap.bearingDeg)}°`,
                      `${compassLabel(mapTap.bearingDeg, language)} ${Math.round(mapTap.bearingDeg)}° で確定`,
                    )
                  : L3(language, '지도에서 앞 목표를 탭하세요', 'Tap a landmark on the map', '地図上の目標をタップしてください')}
              </Text>
            </PressScale>
          </GlassSurface>
        </View>
      )}

      {/* ── 5. 정북 바라보고 안정화 ── */}
      {mode === 'north' && (
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
          {renderHeader(L3(language, '정북 맞추기', 'Face True North', '真北合わせ'))}
          <View style={s.reticleCenter} pointerEvents="none">
            <View style={s.northRingWrap}>
              {/* 24칸 도트 블록 프로그레스 링 */}
              <Svg width={132} height={132} viewBox="0 0 132 132">
                {Array.from({ length: 24 }, (_, i) => {
                  const ang = ((i / 24) * 360 - 90) * (Math.PI / 180);
                  const cx = Math.round((66 + Math.cos(ang) * 54) / 2) * 2 - 3;
                  const cy = Math.round((66 + Math.sin(ang) * 54) / 2) * 2 - 3;
                  const filled = i / 24 < northProgress;
                  return (
                    <Rect
                      key={i}
                      x={cx}
                      y={cy}
                      width={6}
                      height={6}
                      fill={filled ? color.accent : 'rgba(255,255,255,0.22)'}
                    />
                  );
                })}
              </Svg>
              <View style={s.northCenterTextWrap}>
                <Text style={s.northN}>N</Text>
                <Text style={s.northSub}>0°</Text>
              </View>
            </View>
            {/* 수평 기울기 버블 */}
            <GlassSurface blurred style={s.levelBar}>
              <View style={s.levelCenterMark} />
              <View
                style={[
                  s.levelBubble,
                  {
                    transform: [{ translateX: Math.max(-46, Math.min(46, deviceRollDeg * 2.2)) }],
                    backgroundColor: Math.abs(deviceRollDeg) < 6 ? '#7CE396' : color.warning,
                  },
                ]}
              />
            </GlassSurface>
            <GlassSurface blurred style={s.pitchPill}>
              <Text style={s.pitchPillText}>
                {Math.abs(deviceRollDeg) >= 18
                  ? L3(language, '폰을 수평으로 세워 주세요', 'Hold the phone level', 'スマホを水平にしてください')
                  : northProgress > 0.05
                    ? L3(language, `정북 유지 중… ${Math.round(northProgress * 100)}%`, `Holding steady… ${Math.round(northProgress * 100)}%`, `静止中… ${Math.round(northProgress * 100)}%`)
                    : L3(language, '정북을 향해 잠시 멈춰 주세요', 'Point toward True North and hold still', '真北を向いて少し静止してください')}
              </Text>
            </GlassSurface>
          </View>

          <GlassSurface blurred style={[s.actionDock, { bottom: Math.max(24, bottomInset * 0.45) }]}>
            <PressScale
              style={s.primaryBtn}
              onPress={() => {
                Vibration.vibrate(30);
                onCommitHeading(0, L3(language, '정북 보정', 'True North', '真北補正'));
              }}
            >
              <ChamferBorder strokeWidth={2} color={color.onAccent} fill={color.accent} />
              <DotIcon Icon={Check} size={16} color={color.onAccent} />
              <Text style={s.primaryBtnText}>{L3(language, '지금 정북(0°)으로 확정', 'Confirm True North (0°)', '今すぐ真北(0°)で確定')}</Text>
            </PressScale>
          </GlassSurface>
        </View>
      )}
    </View>
  );
};

const s = StyleSheet.create({
  chooseBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(6, 10, 18, 0.42)',
    justifyContent: 'flex-end',
    paddingHorizontal: space.md,
  },
  topBar: {
    position: 'absolute',
    left: space.md,
    right: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    zIndex: 20,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnPlaceholder: { width: 36, height: 36 },
  titlePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 0,
  },
  titleText: {
    color: TEXT,
    fontSize: 13,
    fontWeight: '700',
  },
  chooseSheet: {
    borderRadius: 0,
    padding: space.md,
    maxHeight: '76%',
  },
  sheetHead: {
    marginBottom: space.sm,
  },
  sheetTitle: {
    color: TEXT,
    fontSize: 16,
    fontWeight: '700',
  },
  sheetSub: {
    color: TEXT_MUTED,
    fontSize: 12,
    marginTop: 4,
    lineHeight: 17,
  },
  optionList: {
    maxHeight: 380,
  },
  optionListContent: {
    gap: 8,
    paddingVertical: 4,
  },
  optionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 0,
  },
  optionIcon: {
    width: 38,
    height: 38,
    borderRadius: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionBody: {
    flex: 1,
  },
  optionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  optionTitle: {
    color: TEXT,
    fontSize: 14,
    fontWeight: '700',
  },
  optionDesc: {
    color: TEXT_MUTED,
    fontSize: 11.5,
    marginTop: 3,
    lineHeight: 16,
  },
  badgeGood: {
    color: color.sun,
    fontSize: 11,
    fontWeight: '700',
  },
  badgeRec: {
    color: color.accent,
    fontSize: 11,
    fontWeight: '700',
  },
  badgeSub: {
    color: TEXT_MUTED,
    fontSize: 11,
    fontWeight: '600',
  },
  sheetFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: space.sm,
    paddingTop: space.xs,
  },
  footerGhostBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  footerGhostText: {
    color: TEXT_MUTED,
    fontSize: 12.5,
    fontWeight: '600',
  },
  footerSkipBtn: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 0,
  },
  footerSkipText: {
    color: TEXT,
    fontSize: 13,
    fontWeight: '600',
  },
  reticleCenter: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  reticleRing: {
    width: 88,
    height: 88,
    borderRadius: 0,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.82)',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.12)',
  },
  reticleRingOk: {
    borderColor: '#7CE396',
  },
  reticleLineH: {
    position: 'absolute',
    width: 116,
    height: 2,
    backgroundColor: 'rgba(255,255,255,0.45)',
  },
  reticleLineV: {
    position: 'absolute',
    width: 2,
    height: 116,
    backgroundColor: 'rgba(255,255,255,0.45)',
  },
  reticleDot: {
    width: 8,
    height: 8,
    borderRadius: 0,
  },
  pitchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 0,
  },
  pitchPillText: {
    color: TEXT,
    fontSize: 12.5,
    fontWeight: '600',
  },
  dragGuideBadge: {
    position: 'absolute',
    top: '20%',
    left: space.md,
    right: space.md,
    alignItems: 'center',
  },
  actionDock: {
    position: 'absolute',
    left: space.md,
    right: space.md,
    borderRadius: 0,
    padding: space.md,
    gap: 10,
  },
  dockHint: {
    color: TEXT_MUTED,
    fontSize: 12.5,
    textAlign: 'center',
  },
  dockHintLeft: {
    color: TEXT_MUTED,
    fontSize: 12,
    flex: 1,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 12,
    borderRadius: 0,
  },
  primaryBtnDisabled: {
    opacity: 0.45,
  },
  primaryBtnText: {
    color: color.onAccent,
    fontSize: 14,
    fontWeight: '700',
  },
  dragReadoutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  dragReadoutLabel: {
    color: TEXT_MUTED,
    fontSize: 12.5,
    fontWeight: '600',
  },
  dragReadoutVal: {
    color: color.accent,
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  nudgeRow: {
    flexDirection: 'row',
    gap: 6,
  },
  nudgeBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 0,
    alignItems: 'center',
  },
  nudgeText: {
    color: TEXT,
    fontSize: 12.5,
    fontWeight: '700',
  },
  mapSightWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: MAP_H + 140,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mapSightLine: {
    width: 2,
    height: '72%',
    backgroundColor: 'rgba(94, 212, 255, 0.78)',
  },
  mapSightCenterDot: {
    position: 'absolute',
    width: 10,
    height: 10,
    borderRadius: 0,
    borderWidth: 2,
    borderColor: color.accent,
    backgroundColor: 'rgba(10,16,24,0.6)',
  },
  mapDock: {
    position: 'absolute',
    left: space.md,
    right: space.md,
    borderRadius: 0,
    padding: space.sm,
    gap: 8,
  },
  mapDockHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  zoomToggleBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 0,
  },
  zoomToggleText: {
    color: TEXT,
    fontSize: 11.5,
    fontWeight: '700',
  },
  mapViewport: {
    height: MAP_H,
    borderRadius: 0,
    overflow: 'hidden',
    backgroundColor: '#16202C',
  },
  mapNorthBadge: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 24,
    height: 24,
    borderRadius: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mapNorthText: {
    color: TEXT,
    fontSize: 11,
    fontWeight: '800',
  },
  northRingWrap: {
    width: 132,
    height: 132,
    alignItems: 'center',
    justifyContent: 'center',
  },
  northCenterTextWrap: {
    position: 'absolute',
    alignItems: 'center',
  },
  northN: {
    color: TEXT,
    fontSize: 28,
    fontWeight: '800',
  },
  northSub: {
    color: color.accent,
    fontSize: 12,
    fontWeight: '700',
  },
  levelBar: {
    width: 120,
    height: 18,
    borderRadius: 0,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  levelCenterMark: {
    position: 'absolute',
    width: 2,
    height: 12,
    backgroundColor: 'rgba(255,255,255,0.55)',
  },
  levelBubble: {
    width: 12,
    height: 12,
    borderRadius: 0,
  },
});
