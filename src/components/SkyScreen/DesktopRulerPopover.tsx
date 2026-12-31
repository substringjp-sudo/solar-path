/**
 * DesktopRulerPopover.tsx — 데스크탑 웹 하단 바 스텝퍼 드래그/휠 시 칩 위에 뜨는 가로 눈금바 팝오버.
 * 줌(배율 + 35mm 환산 초점거리) · 고도(지상/상승·각도고정/위성/우주 4구간) · 노출(EV 양방향 바).
 */
import React from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { mono as monoFont } from '../../theme/tokens';
import { clamp01 } from '../../utils/math';
import { L3, type Language } from '../../utils/ui/i18n';
import {
  RAIL_ZONES,
  T_GROUND_LOCK,
  T_GROUND_MAX,
  T_MAX,
  T_SAT_MAX,
  labelForProgress,
  zoneOfT,
  type ZoneId,
} from './AltitudeEdgeRail';

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 20;
const ZOOM_LOG_SPAN = Math.log(ZOOM_MAX / ZOOM_MIN);
const ZOOM_TICKS = [0.5, 1, 2, 3, 5, 10, 20] as const;

const EV_MIN = -3;
const EV_MAX = 3;
const EV_TICKS = [-3, -2, -1, 0, 1, 2, 3] as const;

const ZONE_THUMB_COLOR: Record<ZoneId, string> = {
  ground: '#F1F5F9',
  lock: '#F87171',
  satellite: '#38BDF8',
  space: '#FBBF24',
};

const PopoverCard: React.FC<{ width: number; children: React.ReactNode }> = ({ width, children }) => (
  <View pointerEvents="none" style={[styles.popoverWrap, { width, marginLeft: -width / 2 }]}>
    <View style={styles.card}>{children}</View>
    <View style={styles.caret} />
  </View>
);

export const ZoomRulerPopover: React.FC<{ teleX: number; language: Language }> = ({ teleX, language }) => {
  const safeX = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, teleX));
  const t = clamp01(Math.log(safeX / ZOOM_MIN) / ZOOM_LOG_SPAN);
  const focalMm = Math.round(24 * safeX);
  const lensHint =
    focalMm < 20
      ? L3(language, '초광각', 'Ultra-wide', '超広角')
      : focalMm <= 35
        ? L3(language, '광각', 'Wide', '広角')
        : focalMm <= 70
          ? L3(language, '표준', 'Standard', '標準')
          : focalMm <= 200
            ? L3(language, '망원', 'Telephoto', '望遠')
            : L3(language, '초망원', 'Super-tele', '超望遠');

  return (
    <PopoverCard width={256}>
      <View style={styles.header}>
        <Text style={styles.valueMain}>{`${safeX.toFixed(1)}×`}</Text>
        <View style={[styles.pill, styles.pillCyan]}>
          <Text style={[styles.pillText, styles.pillTextCyan]}>{`${focalMm}mm · ${lensHint}`}</Text>
        </View>
      </View>
      <View style={styles.trackArea}>
        <View style={styles.baseTrack}>
          <View style={[styles.fillBar, { width: `${t * 100}%`, backgroundColor: 'rgba(56, 189, 248, 0.72)' }]} />
        </View>
        {ZOOM_TICKS.map((zx) => {
          const tx = Math.log(zx / ZOOM_MIN) / ZOOM_LOG_SPAN;
          const showLabel = zx !== 3;
          return (
            <View key={zx} style={[styles.tickWrap, { left: `${tx * 100}%` }]}>
              <View style={[styles.tick, zx === 1 && styles.tickStrong]} />
              {showLabel && (
                <Text style={[styles.tickLabel, zx === 1 && styles.tickLabelStrong]}>{`${Math.round(24 * zx)}`}</Text>
              )}
            </View>
          );
        })}
        <View style={[styles.thumb, styles.thumbCyan, { left: `${t * 100}%` }]} />
      </View>
      <View style={styles.footerRow}>
        <Text style={styles.footerHint}>{L3(language, '35mm 환산 초점거리(mm)', '35mm eq. focal length (mm)', '35mm換算 焦点距離(mm)')}</Text>
      </View>
    </PopoverCard>
  );
};

export const AltitudeRulerPopover: React.FC<{ progressT: number; language: Language }> = ({ progressT, language }) => {
  const c = clamp01(progressT);
  const zoneId = zoneOfT(c);
  const thumbColor = ZONE_THUMB_COLOR[zoneId];
  const readout = labelForProgress(c, language);

  const zoneDesc =
    zoneId === 'ground'
      ? L3(language, '지상 · 각도 자유', 'Ground · Free pitch', '地上・角度自由')
      : zoneId === 'lock'
        ? L3(language, '상승 · 각도 고정', 'Ascent · Pitch locked', '上昇・角度固定')
        : zoneId === 'satellite'
          ? L3(language, '위성 시점', 'Satellite view', '衛星ビュー')
          : L3(language, '우주 · 지구본', 'Space · Globe', '宇宙・地球儀');

  const pillBg =
    zoneId === 'lock'
      ? 'rgba(239, 68, 68, 0.22)'
      : zoneId === 'satellite'
        ? 'rgba(56, 189, 248, 0.2)'
        : zoneId === 'space'
          ? 'rgba(251, 191, 36, 0.2)'
          : 'rgba(148, 163, 184, 0.18)';

  const pillBorder =
    zoneId === 'lock'
      ? 'rgba(248, 113, 113, 0.65)'
      : zoneId === 'satellite'
        ? 'rgba(56, 189, 248, 0.6)'
        : zoneId === 'space'
          ? 'rgba(251, 191, 36, 0.6)'
          : 'rgba(203, 213, 225, 0.35)';

  return (
    <PopoverCard width={296}>
      <View style={styles.header}>
        <Text style={styles.valueMain}>{readout}</Text>
        <View style={[styles.pill, { backgroundColor: pillBg, borderColor: pillBorder }]}>
          <Text style={[styles.pillText, { color: thumbColor }]}>{zoneDesc}</Text>
        </View>
      </View>

      <View style={styles.zoneLabelRow}>
        {RAIL_ZONES.map((z) => {
          const isActive = z.id === zoneId;
          const widthPct = (z.tEnd - z.tStart) * 100;
          return (
            <View key={z.id} style={{ width: `${widthPct}%`, alignItems: 'center' }}>
              <Text
                style={[
                  styles.zoneTag,
                  { color: z.labelColor, opacity: isActive ? 1 : 0.6, fontWeight: isActive ? '700' : '600' },
                ]}
                numberOfLines={1}
              >
                {z.label(language)}
              </Text>
            </View>
          );
        })}
      </View>

      <View style={styles.altTrackArea}>
        {RAIL_ZONES.map((z) => {
          const leftPct = z.tStart * 100;
          const widthPct = (z.tEnd - z.tStart) * 100;
          const isActive = z.id === zoneId;
          return (
            <View
              key={z.id}
              style={[
                styles.altSegment,
                {
                  left: `calc(${leftPct}% + 1px)` as any,
                  width: `calc(${widthPct}% - 2px)` as any,
                  backgroundColor: z.barColor,
                  opacity: isActive ? 1 : 0.58,
                },
              ]}
            />
          );
        })}
        <View style={[styles.altAnchorTick, { left: `${T_GROUND_LOCK * 100}%`, backgroundColor: '#F87171' }]} />
        <View style={[styles.altAnchorTick, { left: `${T_GROUND_MAX * 100}%`, backgroundColor: '#38BDF8' }]} />
        <View style={[styles.altAnchorTick, { left: `${T_SAT_MAX * 100}%`, backgroundColor: '#FBBF24' }]} />
        <View
          style={[
            styles.thumb,
            {
              left: `${c * 100}%`,
              top: 3,
              backgroundColor: thumbColor,
              borderColor: '#0B1220',
            },
          ]}
        />
      </View>

      <View style={styles.altTicksRow}>
        <Text style={[styles.altTickText, { left: '0%' }]}>1.6m</Text>
        <Text style={[styles.altTickTextCenter, { left: `${T_GROUND_LOCK * 100}%`, color: '#FCA5A5' }]}>300m</Text>
        <Text style={[styles.altTickTextCenter, { left: `${T_GROUND_MAX * 100}%`, color: '#7DD3FC' }]}>20km</Text>
        <Text style={[styles.altTickTextCenter, { left: `${T_SAT_MAX * 100}%`, color: '#FCD34D' }]}>200km</Text>
        <Text style={[styles.altTickTextRight, { left: `${T_MAX * 100}%` }]}>40k</Text>
      </View>
    </PopoverCard>
  );
};

export const ExposureRulerPopover: React.FC<{ exposureEv: number; language: Language }> = ({ exposureEv, language }) => {
  const safeEv = Math.max(EV_MIN, Math.min(EV_MAX, exposureEv));
  const t = clamp01((safeEv - EV_MIN) / (EV_MAX - EV_MIN));
  const zeroPct = 50;
  const fillLeft = Math.min(zeroPct, t * 100);
  const fillWidth = Math.abs(t * 100 - zeroPct);
  const hint =
    Math.abs(safeEv) < 0.05
      ? L3(language, '기본 노출', 'Neutral', '標準')
      : safeEv > 0
        ? L3(language, '밝게', 'Brighter', '明るめ')
        : L3(language, '어둡게', 'Darker', '暗め');

  return (
    <PopoverCard width={232}>
      <View style={styles.header}>
        <Text style={styles.valueMain}>{`${safeEv >= 0 ? '+' : ''}${safeEv.toFixed(1)} EV`}</Text>
        <View style={styles.pill}>
          <Text style={styles.pillText}>{hint}</Text>
        </View>
      </View>
      <View style={styles.trackArea}>
        <View style={styles.baseTrack}>
          <View
            style={[
              styles.fillBar,
              {
                left: `${fillLeft}%`,
                width: `${fillWidth}%`,
                backgroundColor: safeEv >= 0 ? 'rgba(251, 191, 36, 0.8)' : 'rgba(96, 165, 250, 0.8)',
              },
            ]}
          />
        </View>
        {EV_TICKS.map((ev) => {
          const tx = (ev - EV_MIN) / (EV_MAX - EV_MIN);
          return (
            <View key={ev} style={[styles.tickWrap, { left: `${tx * 100}%` }]}>
              <View style={[styles.tick, ev === 0 && styles.tickStrong]} />
              <Text style={[styles.tickLabel, ev === 0 && styles.tickLabelStrong]}>
                {ev > 0 ? `+${ev}` : `${ev}`}
              </Text>
            </View>
          );
        })}
        <View
          style={[
            styles.thumb,
            {
              left: `${t * 100}%`,
              backgroundColor: Math.abs(safeEv) < 0.05 ? '#F1F5F9' : safeEv > 0 ? '#FBBF24' : '#60A5FA',
              borderColor: '#0B1220',
            },
          ]}
        />
      </View>
    </PopoverCard>
  );
};

const styles = StyleSheet.create({
  popoverWrap: {
    position: 'absolute',
    bottom: '100%',
    left: '50%',
    marginBottom: 10,
    zIndex: 60,
    alignItems: 'center',
  },
  card: {
    width: '100%',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingTop: 9,
    paddingBottom: 9,
    backgroundColor: 'rgba(11, 18, 32, 0.94)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.3)',
    gap: 6,
    ...(Platform.OS === 'web'
      ? ({ backdropFilter: 'blur(16px)', boxShadow: '0 10px 28px rgba(0, 0, 0, 0.52)' } as any)
      : null),
  },
  caret: {
    width: 8,
    height: 8,
    marginTop: -4,
    backgroundColor: 'rgba(11, 18, 32, 0.94)',
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.3)',
    transform: [{ rotate: '45deg' }],
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  valueMain: {
    fontFamily: monoFont,
    fontSize: 13,
    fontWeight: '700',
    color: '#F8FAFC',
    fontVariant: ['tabular-nums'],
  },
  pill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
    backgroundColor: 'rgba(148, 163, 184, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.28)',
  },
  pillCyan: {
    backgroundColor: 'rgba(56, 189, 248, 0.16)',
    borderColor: 'rgba(56, 189, 248, 0.45)',
  },
  pillText: {
    fontFamily: monoFont,
    fontSize: 10,
    fontWeight: '700',
    color: '#CBD5E1',
  },
  pillTextCyan: {
    color: '#7DD3FC',
  },
  trackArea: {
    position: 'relative',
    height: 28,
    justifyContent: 'flex-start',
    paddingTop: 6,
  },
  baseTrack: {
    position: 'relative',
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(148, 163, 184, 0.26)',
    overflow: 'hidden',
  },
  fillBar: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderRadius: 2,
  },
  tickWrap: {
    position: 'absolute',
    top: 10,
    alignItems: 'center',
    ...(Platform.OS === 'web' ? ({ transform: 'translateX(-50%)' } as any) : null),
  },
  tick: {
    width: 1,
    height: 4,
    backgroundColor: 'rgba(203, 213, 225, 0.45)',
  },
  tickStrong: {
    width: 1.5,
    height: 6,
    backgroundColor: 'rgba(241, 245, 249, 0.88)',
  },
  tickLabel: {
    marginTop: 2,
    fontFamily: monoFont,
    fontSize: 8.5,
    fontWeight: '600',
    color: '#94A3B8',
    fontVariant: ['tabular-nums'],
  },
  tickLabelStrong: {
    color: '#E2E8F0',
    fontWeight: '700',
  },
  thumb: {
    position: 'absolute',
    top: 2,
    width: 12,
    height: 12,
    marginLeft: -6,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#0B1220',
    backgroundColor: '#F8FAFC',
    ...(Platform.OS === 'web' ? ({ boxShadow: '0 0 10px rgba(255, 255, 255, 0.35)' } as any) : null),
  },
  thumbCyan: {
    backgroundColor: '#38BDF8',
    ...(Platform.OS === 'web' ? ({ boxShadow: '0 0 10px rgba(56, 189, 248, 0.7)' } as any) : null),
  },
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    marginTop: -2,
  },
  footerHint: {
    fontSize: 9,
    color: '#64748B',
    fontWeight: '600',
  },
  zoneLabelRow: {
    flexDirection: 'row',
    width: '100%',
    marginBottom: -3,
  },
  zoneTag: {
    fontSize: 9,
    letterSpacing: 0.1,
  },
  altTrackArea: {
    position: 'relative',
    height: 18,
  },
  altSegment: {
    position: 'absolute',
    top: 6,
    height: 6,
    borderRadius: 3,
  },
  altAnchorTick: {
    position: 'absolute',
    top: 4,
    width: 1.5,
    height: 10,
    marginLeft: -0.75,
    borderRadius: 1,
  },
  altTicksRow: {
    position: 'relative',
    height: 12,
    marginTop: -4,
  },
  altTickText: {
    position: 'absolute',
    top: 0,
    fontFamily: monoFont,
    fontSize: 8.5,
    fontWeight: '600',
    color: '#94A3B8',
    fontVariant: ['tabular-nums'],
  },
  altTickTextCenter: {
    position: 'absolute',
    top: 0,
    fontFamily: monoFont,
    fontSize: 8.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    ...(Platform.OS === 'web' ? ({ transform: 'translateX(-50%)' } as any) : null),
  },
  altTickTextRight: {
    position: 'absolute',
    top: 0,
    fontFamily: monoFont,
    fontSize: 8.5,
    fontWeight: '600',
    color: '#94A3B8',
    fontVariant: ['tabular-nums'],
    ...(Platform.OS === 'web' ? ({ transform: 'translateX(-100%)' } as any) : null),
  },
});
