/**
 * ForecastSection.tsx — 데이터 페이지 **③ 앞으로 16일** 7열 달력 구역.
 *
 * - 7열(월~일) 달력 각 칸에 **일출 · 일몰 점수 둘 다**와 밤 **별 점수**를 함께 보입니다.
 * - 날짜를 한눈에 훑어보는 읽기 전용 달력으로, 탭해도 페이지의 현재 시각·날짜는 바뀌지 않습니다.
 */
import React, { useMemo } from 'react';
import { Platform, Switch, Text, View } from 'react-native';
import { RotateCw } from '../ui/icons';
import { DotIcon } from '../glass/pixelIcons';
import { ChamferBorder } from '../glass/ChamferBorder';
import { useCelestialStore } from '../../store/useCelestialStore';
import { L3, type Language } from '../../utils/ui/i18n';
import { mono, space, type, TOUCH } from '../../theme/tokens';
import { makeStyles, useDataColors, useThemeColors } from '../../theme/useTheme';
import { PressScale, DotSpinner } from '../ui';
import type { ForecastDay } from '../../utils/weather/sunForecast';
import type { CloudPathData } from '../../utils/weather/weather';
import type { ForecastLoadState } from '../../hooks/useForecastDays';
import type { AccuracyTier } from '../../utils/time/timeBar';
import type { LearnPick } from '../../utils/learn/learnSections';
import { buildCalendarDays, type CalendarDayCell } from '../../utils/learn/learnNoteData';

interface Props {
  days: ForecastDay[];
  load: ForecastLoadState;
  hasForecast: boolean;
  onRetry: () => void;
  pick?: LearnPick | null;
  onPick?: (p: LearnPick) => void;
  tz: number;
  language: Language;
  forecast?: CloudPathData[] | null;
  ringFor?: (d: Date) => CloudPathData[] | null;
  lat?: number;
  lon?: number;
  elevM?: number;
  lightPollutionMag?: number | null;
}

const WEEKDAYS_FULL: Record<'ko' | 'en' | 'ja', string[]> = {
  ko: ['일', '월', '화', '수', '목', '금', '토'],
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  ja: ['日', '月', '火', '水', '木', '金', '土'],
};

const DOW_HEADERS: Record<'ko' | 'en' | 'ja', string[]> = {
  ko: ['월', '화', '수', '목', '금', '토', '일'],
  en: ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
  ja: ['月', '火', '水', '木', '金', '土', '日'],
};

/** 관측지 현지 날짜 "10/27 (화)" */
export const dayLabel = (noonMs: number, tz: number, language: Language) => {
  const l = new Date(noonMs + tz * 3_600_000);
  const wd = WEEKDAYS_FULL[language === 'ko' ? 'ko' : language === 'ja' ? 'ja' : 'en'][l.getUTCDay()];
  return `${l.getUTCMonth() + 1}/${l.getUTCDate()} (${wd})`;
};

export const showsScore = (tier: AccuracyTier) => tier === 'high' || tier === 'past';

export const ForecastSection: React.FC<Props> = ({
  days,
  load,
  hasForecast,
  onRetry,
  tz,
  language,
  forecast = null,
  ringFor = () => null,
  lat,
  lon,
  elevM = 0,
  lightPollutionMag = null,
}) => {
  const color = useThemeColors();
  const dataColor = useDataColors();
  const styles = useStyles();
  const goodOnly = useCelestialStore(s => !!s.notifPrefs?.goodOnly);
  const setNotifPref = useCelestialStore(s => s.setNotifPref);

  const cal = useMemo(() => {
    if (lat == null || lon == null || days.length === 0) {
      return { cells: [] as CalendarDayCell[], leadingBlanks: 0, topDates: [] as CalendarDayCell[] };
    }
    return buildCalendarDays({
      days,
      forecast,
      ringFor,
      lat,
      lon,
      elevM,
      tzHours: tz,
      lightPollutionMag,
      language,
    });
  }, [days, forecast, ringFor, lat, lon, elevM, tz, lightPollutionMag, language]);

  const toggleGoodOnly = () => {
    const next = !goodOnly;
    setNotifPref('goodOnly', next);
    if (next) {
      setNotifPref('sunsetForecast', true);
      setNotifPref('sunriseForecast', true);
    }
  };

  // 7열 달력 행으로 분할
  const calendarRows = useMemo(() => {
    const slots: Array<CalendarDayCell | null> = [
      ...Array.from({ length: cal.leadingBlanks }, () => null),
      ...cal.cells,
    ];
    while (slots.length % 7 !== 0) slots.push(null);
    const rows: Array<Array<CalendarDayCell | null>> = [];
    for (let i = 0; i < slots.length; i += 7) rows.push(slots.slice(i, i + 7));
    return rows;
  }, [cal.cells, cal.leadingBlanks]);

  const dowHeaders = DOW_HEADERS[language === 'ko' ? 'ko' : language === 'ja' ? 'ja' : 'en'];
  const topHeadline =
    cal.topDates.length > 0
      ? L3(
          language,
          `좋은 날 ${cal.topDates.map(d => `${d.label}(${d.dowLabel})`).join(' · ')}`,
          `Best days ${cal.topDates.map(d => `${d.label} (${d.dowLabel})`).join(' · ')}`,
          `おすすめの日は ${cal.topDates.map(d => `${d.label}(${d.dowLabel})`).join(' · ')}`,
        )
      : L3(language, '앞으로 16일 일출 · 일몰 · 별 흐름', '16-day sunrise, sunset & star outlook', 'これから16日の日の出・日の入り・星');

  const riseShort = L3(language, '출', 'R', '出');
  const setShort = L3(language, '몰', 'S', '入');

  return (
    <View style={styles.wrap}>
      <Text style={styles.headline}>{topHeadline}</Text>

      {load.kind === 'loading' && !hasForecast && (
        <View style={styles.status}>
          <DotSpinner size={14} color={color.textDim} />
          <Text style={styles.statusText}>{L3(language, '16일 예보를 받는 중', 'Fetching the 16-day forecast', '16日予報を取得中')}</Text>
        </View>
      )}
      {load.kind === 'error' && (
        <View style={styles.status}>
          <Text style={[styles.statusText, { flex: 1 }]}>
            {load.rateLimited
              ? L3(language, '요청이 많아 지금은 받지 못했습니다.', 'Rate limited right now.', 'リクエストが多く取得できませんでした。')
              : L3(language, '16일 예보를 받지 못했습니다.', "Couldn't fetch the 16-day forecast.", '16日予報を取得できませんでした。')}
          </Text>
          <PressScale style={styles.retry} onPress={onRetry} accessibilityRole="button">
            <ChamferBorder strokeWidth={2} color={color.borderStrong} fill={color.fill} />
            <DotIcon Icon={RotateCw} size={14} color={color.text} />
            <Text style={styles.retryText}>{L3(language, '다시 받기', 'Retry', '再取得')}</Text>
          </PressScale>
        </View>
      )}

      {/* 7열 달력 그리드 */}
      {calendarRows.length > 0 && (
        <View style={styles.calGrid}>
          <View style={styles.calRow}>
            {dowHeaders.map((h, i) => (
              <Text key={i} style={styles.dowCell}>{h}</Text>
            ))}
          </View>

          {calendarRows.map((row, ri) => (
            <View key={`wk-${ri}`} style={styles.calRow}>
              {row.map((cell, ci) => {
                if (!cell) return <View key={`empty-${ri}-${ci}`} style={styles.cellEmpty} />;
                const confOp = cell.tier === 'high' ? 1 : cell.tier === 'medium' ? 0.72 : 0.48;
                const rVal = cell.sunrise?.score != null ? Math.round(cell.sunrise.score) : null;
                const sVal = cell.sunset?.score != null ? Math.round(cell.sunset.score) : null;
                const tintOp = cell.maxGlowScore != null ? Math.min(0.32, (cell.maxGlowScore / 100) * 0.26 * confOp + (cell.isTop ? 0.1 : 0.05)) : 0.05;

                return (
                  <View
                    key={cell.noonMs}
                    style={styles.cell}
                    accessibilityLabel={`${cell.label} ${riseShort} ${rVal ?? '-'} ${setShort} ${sVal ?? '-'}`}
                  >
                    <ChamferBorder
                      strokeWidth={2}
                      color={cell.isToday ? color.accent : color.borderStrong}
                      fill={`rgba(165, 180, 252, ${tintOp.toFixed(2)})`}
                    />
                    <Text style={[styles.cellDate, cell.isToday && { color: color.accent, fontWeight: '700' }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                      {cell.label}
                    </Text>

                    <View style={[styles.dualScoreRow, { opacity: confOp }]}>
                      <Text style={[styles.dualVal, { color: dataColor.sunrise }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                        {`${riseShort}${rVal ?? '—'}`}
                      </Text>
                      <Text style={[styles.dualVal, { color: dataColor.sunset }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                        {`${setShort}${sVal ?? '—'}`}
                      </Text>
                    </View>

                    <View style={styles.starMiniRow}>
                      <View
                        style={[
                          styles.starDot,
                          {
                            backgroundColor: color.moon,
                            opacity: cell.starScore != null ? 0.3 + (cell.starScore / 100) * 0.7 : 0.2,
                          },
                        ]}
                      />
                      <Text style={styles.starMiniVal} numberOfLines={1}>
                        {cell.starScore != null ? cell.starScore : '—'}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </View>
          ))}
        </View>
      )}

      {/* 좋음 이상 알림 스위치 1줄 (모바일 전용) */}
      {Platform.OS !== 'web' && (
        <View style={styles.swRow}>
          <Text style={styles.swLabel}>
            {L3(language, '좋음 이상(점수 60↑) 알림', 'Alert on good days (60+)', '「良い」以上(60点↑)で通知')}
          </Text>
          <Switch
            value={goodOnly}
            onValueChange={toggleGoodOnly}
            trackColor={{ false: color.borderStrong, true: color.moon }}
            thumbColor={color.panelRaised}
            accessibilityLabel={L3(language, '좋음 이상 알림', 'Good-or-better alerts', '「良い」以上で通知')}
          />
        </View>
      )}
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  wrap: { gap: space.sm + 2 },
  headline: { fontSize: 17, fontWeight: '700', lineHeight: 24, color: color.text },

  status: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: TOUCH },
  statusText: { ...type.body, color: color.textDim },
  retry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    height: TOUCH,
    paddingHorizontal: space.md,
    borderRadius: 0,
    backgroundColor: 'transparent',
  },
  retryText: { ...type.bodyStrong, color: color.text },

  calGrid: { gap: 4 },
  calRow: { flexDirection: 'row', gap: 4 },
  dowCell: { flex: 1, textAlign: 'center', fontSize: 10.5, fontWeight: '600', color: color.textMute, paddingVertical: 2 },
  cellEmpty: { flex: 1 },
  cell: {
    flex: 1,
    minWidth: 0,
    borderRadius: 0,
    paddingVertical: 5,
    paddingHorizontal: 2,
    alignItems: 'center',
    gap: 2,
  },
  cellDate: { fontFamily: mono, fontSize: 10, color: color.textDim },
  dualScoreRow: { alignItems: 'center', gap: 1 },
  dualVal: { fontFamily: mono, fontSize: 10.5, fontWeight: '700', lineHeight: 13 },
  starMiniRow: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 1 },
  starDot: { width: 5, height: 5, borderRadius: 0 },
  starMiniVal: { fontFamily: mono, fontSize: 9.5, color: color.textDim },

  swRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    paddingVertical: 2,
  },
  swLabel: { fontSize: 13, color: color.text, fontWeight: '600' },
}));
