/**
 * SkyCloudLayersTable.tsx — 데이터 페이지 최상단 `지금` 하늘의 층별 구름량과 주된 구름 형태 그림 표.
 */
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { L3, type Language } from '../../utils/ui/i18n';
import { mono, space, type } from '../../theme/tokens';
import { makeStyles, useThemeColors } from '../../theme/useTheme';
import { classifyGenus, type ForecastGenus } from '../../utils/weather/cloudGenusForecast';
import type { CloudData } from '../../utils/weather/weatherTypes';
import type { ProfileLevel } from '../../utils/weather/cloudProfile';

interface Props {
  obs: CloudData | undefined;
  language: Language;
  sunAltDeg: number;
  groundM: number;
}

type LayerKey = 'high' | 'mid' | 'low';
type CloudIconCode = ForecastGenus | 'clear';

const GENUS_LABEL: Record<Language, Record<CloudIconCode, string>> = {
  ko: {
    ci: '권운 (새털구름)', cs: '권층운 (햇무리)', ac: '고적운 (양떼구름)', as: '고층운 (회색 막)',
    cu: '적운 (뭉게구름)', cg: '웅대적운 (솟은 적운)', cb: '적란운 (소나기구름)',
    sc: '층적운 (두루마리)', st: '층운 (낮은 안개구름)', ns: '난층운 (비구름)', clear: '맑음',
  },
  en: {
    ci: 'Cirrus (wispy)', cs: 'Cirrostratus (veil)', ac: 'Altocumulus (dappled)', as: 'Altostratus (sheet)',
    cu: 'Cumulus (puffy)', cg: 'Congestus (towering)', cb: 'Cumulonimbus (storm)',
    sc: 'Stratocumulus (rolls)', st: 'Stratus (low deck)', ns: 'Nimbostratus (rain)', clear: 'Clear',
  },
  ja: {
    ci: '巻雲 (すじ雲)', cs: '巻層雲 (うす雲)', ac: '高積雲 (ひつじ雲)', as: '高層雲 (おぼろ雲)',
    cu: '積雲 (わた雲)', cg: '雄大積雲 (入道雲)', cb: '積乱雲 (雷雲)',
    sc: '層積雲 (うね雲)', st: '層雲 (きり雲)', ns: '乱層雲 (雨雲)', clear: '快晴',
  },
};

/** 56×28 픽셀 아트 스타일 구름 형태 일러스트 (10종 WMO 구름 + 맑음). */
const CloudGenusIllustration: React.FC<{
  code: CloudIconCode;
  layer: LayerKey;
  coverPct: number;
}> = ({ code, layer, coverPct }) => {
  const color = useThemeColors();
  const skyBg = layer === 'high' ? '#162844' : layer === 'mid' ? '#1D2F4C' : '#22344A';
  const hi = '#E2E8F0';
  const mid = '#94A3B8';
  const dark = '#64748B';
  const rain = '#60A5FA';
  const alpha = code === 'clear' ? 1 : Math.max(0.45, Math.min(1, 0.4 + (coverPct / 100) * 0.6));

  return (
    <View style={{ width: 56, height: 28, borderWidth: 1, borderColor: color.border, backgroundColor: skyBg }}>
      <Svg width={54} height={26} viewBox="0 0 54 26">
        {code === 'clear' && (
          <>
            <Rect x={24} y={9} width={6} height={6} fill="#FBBF24" />
            <Rect x={26} y={5} width={2} height={2} fill="#FDE68A" />
            <Rect x={26} y={17} width={2} height={2} fill="#FDE68A" />
            <Rect x={20} y={11} width={2} height={2} fill="#FDE68A" />
            <Rect x={32} y={11} width={2} height={2} fill="#FDE68A" />
            <Rect x={8} y={7} width={2} height={2} fill="#93C5FD" opacity={0.5} />
            <Rect x={44} y={17} width={2} height={2} fill="#93C5FD" opacity={0.5} />
          </>
        )}
        {code === 'ci' && (
          <Path d="M4 17h12v2H4zM10 15h14v2H10zM18 13h16v2H18zM28 11h14v2H28zM36 9h10v2H36zM8 20h10v2H8zM24 18h14v2H24z" fill={hi} opacity={alpha} />
        )}
        {code === 'cs' && (
          <>
            <Rect x={2} y={10} width={50} height={8} fill={hi} opacity={alpha * 0.35} />
            <Path d="M4 12h46v2H4zM8 15h38v2H8z" fill={hi} opacity={alpha * 0.72} />
            <Rect x={24} y={9} width={6} height={6} fill="#FDE68A" opacity={0.65} />
          </>
        )}
        {code === 'ac' && (
          <>
            <Path d="M6 12h8v4H6zM18 10h10v4H18zM32 12h8v4H32zM42 14h8v4H42zM10 17h10v4H10zM26 16h12v4H26z" fill={hi} opacity={alpha} />
            <Path d="M8 15h6v2H8zM20 13h8v2H20zM34 15h6v2H34zM12 20h8v2H12zM28 19h10v2H28z" fill={mid} opacity={alpha} />
          </>
        )}
        {code === 'as' && (
          <>
            <Rect x={2} y={8} width={50} height={11} fill={mid} opacity={alpha * 0.85} />
            <Rect x={2} y={8} width={50} height={3} fill={hi} opacity={alpha * 0.75} />
            <Rect x={2} y={17} width={50} height={2} fill={dark} opacity={alpha * 0.9} />
          </>
        )}
        {code === 'cu' && (
          <>
            <Path d="M18 10h10v4H18zM14 14h20v4H14zM10 18h28v4H10zM34 15h8v3H34z" fill={hi} opacity={alpha} />
            <Rect x={10} y={20} width={32} height={2} fill={mid} opacity={alpha} />
          </>
        )}
        {code === 'cg' && (
          <>
            <Path d="M22 4h10v4H22zM18 8h18v4H18zM14 12h26v5H14zM10 17h34v5H10z" fill={hi} opacity={alpha} />
            <Path d="M12 20h30v2H12zM30 10h6v6H30z" fill={mid} opacity={alpha} />
          </>
        )}
        {code === 'cb' && (
          <>
            <Path d="M10 3h34v4H10zM16 7h22v4H16zM14 11h26v5H14zM10 16h34v4H10z" fill={hi} opacity={alpha} />
            <Rect x={10} y={17} width={34} height={3} fill={dark} opacity={alpha} />
            <Path d="M16 21h2v4h-2zM22 21h2v4h-2zM28 21h2v4h-2zM34 21h2v4h-2z" fill={rain} />
          </>
        )}
        {code === 'sc' && (
          <>
            <Path d="M4 13h14v5H4zM16 11h16v7H16zM30 13h14v5H30zM40 14h10v4H40z" fill={hi} opacity={alpha} />
            <Rect x={4} y={17} width={46} height={3} fill={mid} opacity={alpha} />
          </>
        )}
        {code === 'st' && (
          <>
            <Rect x={2} y={14} width={50} height={8} fill={mid} opacity={alpha * 0.9} />
            <Rect x={2} y={14} width={50} height={2} fill={hi} opacity={alpha * 0.65} />
            <Rect x={6} y={20} width={42} height={2} fill={dark} opacity={alpha} />
          </>
        )}
        {code === 'ns' && (
          <>
            <Rect x={2} y={6} width={50} height={12} fill={dark} opacity={alpha} />
            <Rect x={2} y={6} width={50} height={3} fill={mid} opacity={alpha} />
            <Path d="M10 19h2v5h-2zM18 20h2v5h-2zM26 19h2v5h-2zM34 20h2v5h-2zM42 19h2v5h-2z" fill={rain} />
          </>
        )}
      </Svg>
    </View>
  );
};

function buildProfileLevels(obs: CloudData | undefined): ProfileLevel[] {
  const hs = obs?.profileHeightM;
  const cs = obs?.profileCoverPct;
  if (!hs || !cs || hs.length === 0) return [];
  const out: ProfileLevel[] = [];
  const n = Math.min(hs.length, cs.length);
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(hs[i]) && Number.isFinite(cs[i])) {
      out.push({ pressureHPa: 0, heightM: hs[i], coverPct: cs[i] });
    }
  }
  return out;
}

export const SkyCloudLayersTable: React.FC<Props> = ({ obs, language, sunAltDeg, groundM }) => {
  const color = useThemeColors();
  const styles = useStyles();

  const rows = useMemo(() => {
    const low = Math.round(obs?.low ?? 0);
    const mid = Math.round(obs?.mid ?? 0);
    const high = Math.round(obs?.high ?? 0);
    const g = classifyGenus({
      low,
      mid,
      high,
      profile: buildProfileLevels(obs),
      groundM,
      precipitationMm: obs?.precipitation ?? null,
      humidityPct: obs?.humidity ?? null,
      tempC: obs?.t2mC ?? null,
      dewC: obs?.td2mC ?? null,
      capeJkg: obs?.capeJkg ?? null,
      weatherCode: obs?.weatherCode ?? null,
      isDay: sunAltDeg > -3,
    });

    const fmtAlt = (km: number | undefined | null, fallback: string) =>
      km != null && Number.isFinite(km) ? `${km.toFixed(1)} km` : fallback;

    const list: Array<{
      key: LayerKey;
      layerTitle: string;
      altText: string;
      coverPct: number;
      code: CloudIconCode;
      codeBadge: string;
      name: string;
      barColor: string;
    }> = [
      {
        key: 'high',
        layerTitle: L3(language, '상층운', 'High', '上層雲'),
        altText: fmtAlt(obs?.layerAltHighKm ?? g.highBaseKm, '6–12 km'),
        coverPct: high,
        code: g.high ?? 'clear',
        codeBadge: g.high ? g.high.toUpperCase() : '—',
        name: GENUS_LABEL[language][g.high ?? 'clear'],
        barColor: '#93C5FD',
      },
      {
        key: 'mid',
        layerTitle: L3(language, '중층운', 'Mid', '中層雲'),
        altText: fmtAlt(obs?.layerAltMidKm ?? g.midBaseKm, '2–6 km'),
        coverPct: mid,
        code: g.mid ?? 'clear',
        codeBadge: g.mid ? g.mid.toUpperCase() : '—',
        name: GENUS_LABEL[language][g.mid ?? 'clear'],
        barColor: '#F59E0B',
      },
      {
        key: 'low',
        layerTitle: L3(language, '하층운', 'Low', '下層雲'),
        altText: fmtAlt(obs?.layerAltLowKm ?? g.lowBaseKm, '0.5–2 km'),
        coverPct: low,
        code: g.low ?? 'clear',
        codeBadge: g.low ? g.low.toUpperCase() : '—',
        name: GENUS_LABEL[language][g.low ?? 'clear'],
        barColor: '#CBD5E1',
      },
    ];
    return list;
  }, [obs, language, sunAltDeg, groundM]);

  if (!obs) return null;

  const totalCloud = Math.round(
    obs.total != null && Number.isFinite(obs.total) ? obs.total : Math.max(obs.low, obs.mid, obs.high),
  );
  const dominant = [...rows].sort((a, b) => b.coverPct - a.coverPct)[0];

  return (
    <View style={styles.card}>
      <View style={styles.headRow}>
        <Text style={styles.title}>
          {L3(language, '층별 구름량 · 주된 구름 형태', 'Cloud layers & main types', '層別の雲量・主な雲の形')}
        </Text>
        <View style={styles.totalBadge}>
          <Text style={styles.totalBadgeText}>
            {L3(language, `총 ${totalCloud}%`, `Total ${totalCloud}%`, `全雲量 ${totalCloud}%`)}
          </Text>
        </View>
      </View>

      <View style={styles.tableHead}>
        <Text style={[styles.th, styles.colLayer]}>{L3(language, '층 / 고도', 'Layer', '層 / 高度')}</Text>
        <Text style={[styles.th, styles.colType]}>{L3(language, '그림 · 주된 형태', 'Type', '図・主な雲形')}</Text>
        <Text style={[styles.th, styles.colPct]}>{L3(language, '구름량', 'Cover', '雲量')}</Text>
      </View>

      {rows.map((r, idx) => {
        const isDom = dominant && r.key === dominant.key && r.coverPct >= 15;
        return (
          <View key={r.key} style={[styles.tr, idx < rows.length - 1 && styles.trBorder]}>
            <View style={styles.colLayer}>
              <Text style={styles.layerName}>{r.layerTitle}</Text>
              <Text style={styles.layerAlt}>{r.altText}</Text>
            </View>
            <View style={styles.colType}>
              <CloudGenusIllustration code={r.code} layer={r.key} coverPct={r.coverPct} />
              <View style={styles.typeTextWrap}>
                <View style={styles.typeNameRow}>
                  <Text style={[styles.typeName, isDom && { color: color.accent }]} numberOfLines={1}>
                    {r.name}
                  </Text>
                </View>
                <Text style={styles.codeSub}>
                  {r.code === 'clear'
                    ? L3(language, '구름 거의 없음', 'Mostly clear', '雲ほぼなし')
                    : `${r.codeBadge}${isDom ? L3(language, ' · 주된 층', ' · main', ' · 主層') : ''}`}
                </Text>
              </View>
            </View>
            <View style={styles.colPct}>
              <Text style={styles.pctVal}>{`${r.coverPct}%`}</Text>
              <View style={styles.barTrack}>
                <View style={[styles.barFill, { width: `${Math.max(0, Math.min(100, r.coverPct))}%`, backgroundColor: r.barColor }]} />
              </View>
            </View>
          </View>
        );
      })}
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  card: {
    backgroundColor: color.fill,
    borderWidth: 1,
    borderColor: color.border,
    padding: space.sm + 2,
    gap: 6,
  },
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  title: { ...type.bodyStrong, fontSize: 13, color: color.text, flexShrink: 1 },
  totalBadge: {
    backgroundColor: color.panel,
    borderWidth: 1,
    borderColor: color.border,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  totalBadgeText: { fontFamily: mono, fontSize: 11, fontWeight: '700', color: color.accent },
  tableHead: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: color.borderStrong,
    paddingBottom: 4,
    gap: 6,
  },
  th: { fontSize: 10.5, fontWeight: '700', color: color.textMute },
  tr: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    gap: 6,
  },
  trBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.border,
  },
  colLayer: { width: 58 },
  layerName: { fontSize: 12, fontWeight: '700', color: color.text },
  layerAlt: { fontFamily: mono, fontSize: 9.5, color: color.textMute, marginTop: 1 },
  colType: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  typeTextWrap: { flex: 1, minWidth: 0 },
  typeNameRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  typeName: { fontSize: 12, fontWeight: '700', color: color.text },
  codeSub: { fontFamily: mono, fontSize: 10, color: color.textDim, marginTop: 1 },
  colPct: { width: 56, alignItems: 'flex-end', gap: 4 },
  pctVal: { fontFamily: mono, fontSize: 12, fontWeight: '800', color: color.text },
  barTrack: {
    width: 50,
    height: 5,
    backgroundColor: color.panel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.border,
    overflow: 'hidden',
  },
  barFill: { height: '100%' },
}));
