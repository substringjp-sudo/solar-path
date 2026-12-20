/**
 * DayNightTerminatorCard.tsx — 데이터 페이지 하단 `낮과 밤의 경계` 실시간 도해 SVG · 핵심 수치 · 3단계 해설.
 */
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import { getSubsolarPoint, getSunDeclinationAndEquationOfTime, getSunPosition } from '../../utils/astronomy/celestial';
import { L3, type Language } from '../../utils/ui/i18n';
import { mono, space, type } from '../../theme/tokens';
import { makeStyles, useThemeColors } from '../../theme/useTheme';

interface Props {
  date: Date;
  lat: number;
  lon: number;
  language: Language;
}

const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

const MAP_W = 320;
const MAP_H = 152;
const CELL = 4;

/** 320×152 정거 원통 도법(lon -180..180, lat 90..-90) 간략 대륙 윤곽. */
const CONTINENT_PATHS = [
  // 북미
  'M22 24 L54 18 L94 26 L104 42 L82 62 L70 72 L60 68 L54 54 L36 44 Z',
  // 남미
  'M84 74 L106 82 L116 98 L104 128 L92 134 L86 112 L80 90 Z',
  // 그린란드
  'M114 12 L136 10 L138 24 L120 28 Z',
  // 유럽·아시아
  'M148 28 L176 20 L226 18 L286 24 L298 40 L276 56 L262 72 L242 74 L224 66 L206 72 L192 60 L178 58 L164 48 L148 44 Z',
  // 아프리카
  'M146 56 L176 56 L192 72 L198 92 L182 120 L166 122 L156 96 L142 74 Z',
  // 호주
  'M256 96 L284 96 L290 114 L274 122 L254 114 Z',
];

function lonToX(lonDeg: number): number {
  const w = ((((lonDeg + 180) % 360) + 360) % 360);
  return (w / 360) * MAP_W;
}

function latToY(latDeg: number): number {
  return ((90 - Math.max(-90, Math.min(90, latDeg))) / 180) * MAP_H;
}

function fmtCoord(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(1)}°${ns} · ${Math.abs(lon).toFixed(1)}°${ew}`;
}

export const DayNightTerminatorCard: React.FC<Props> = ({ date, lat, lon, language }) => {
  const color = useThemeColors();
  const styles = useStyles();

  const astro = useMemo(() => {
    const sub = getSubsolarPoint(date);
    const { declination } = getSunDeclinationAndEquationOfTime(date);
    const declinationDeg = declination * (180 / Math.PI);
    const sunPos = getSunPosition(date, lat, lon);
    const sunAltDeg = sunPos.altitude;

    const declRad = declination;
    const sinD = Math.sin(declRad);
    const cosD = Math.cos(declRad);

    let nightD = '';
    let twilightD = '';
    let goldenD = '';
    let sunlitWeight = 0;
    let totalWeight = 0;

    const cols = MAP_W / CELL;
    const rows = MAP_H / CELL;
    for (let r = 0; r < rows; r++) {
      const cellLat = 90 - ((r + 0.5) / rows) * 180;
      const latRad = (cellLat * Math.PI) / 180;
      const sinL = Math.sin(latRad);
      const cosL = Math.cos(latRad);
      const th = (BAYER4[r & 3][0] + 0.5) / 16;
      void th;
      for (let q = 0; q < cols; q++) {
        const cellLon = -180 + ((q + 0.5) / cols) * 360;
        const dLonRad = ((cellLon - sub.longitude) * Math.PI) / 180;
        const sinAlt = sinL * sinD + cosL * cosD * Math.cos(dLonRad);
        const altDeg = (Math.asin(Math.max(-1, Math.min(1, sinAlt))) * 180) / Math.PI;
        totalWeight += cosL;
        if (altDeg >= -0.83) sunlitWeight += cosL;

        const bTh = (BAYER4[r & 3][q & 3] + 0.5) / 16;
        const x = q * CELL;
        const y = r * CELL;
        if (altDeg < -12) {
          if (bTh < 0.88) nightD += `M${x} ${y}h${CELL}v${CELL}h${-CELL}z`;
        } else if (altDeg < -6) {
          if (bTh < 0.72) twilightD += `M${x} ${y}h${CELL}v${CELL}h${-CELL}z`;
        } else if (altDeg < 2) {
          if (bTh < 0.82) goldenD += `M${x} ${y}h${CELL}v${CELL}h${-CELL}z`;
        }
      }
    }

    const phaseLabel =
      sunAltDeg >= 0
        ? L3(language, '낮', 'Daytime', '昼')
        : sunAltDeg >= -6
          ? L3(language, '시민박명 · 노을', 'Civil twilight', '市民薄明・夕焼け')
          : sunAltDeg >= -12
            ? L3(language, '항해박명 · 블루아워', 'Nautical twilight', '航海薄明・ブルーアワー')
            : sunAltDeg >= -18
              ? L3(language, '천문박명 · 별 시작', 'Astronomical twilight', '天文薄明・星空開始')
              : L3(language, '밤 · 천문 야간', 'Astronomical night', '夜・天文薄明終了');

    return {
      sub,
      declinationDeg,
      sunAltDeg,
      daylightPct: totalWeight > 0 ? (sunlitWeight / totalWeight) * 100 : 50.5,
      phaseLabel,
      nightD,
      twilightD,
      goldenD,
      subX: lonToX(sub.longitude),
      subY: latToY(sub.latitude),
      myX: lonToX(lon),
      myY: latToY(lat),
    };
  }, [date, lat, lon, language]);

  return (
    <View style={styles.wrap}>
      <View style={styles.headRow}>
        <Text style={styles.sectionTitle} accessibilityRole="header">
          {L3(language, '낮과 밤의 경계', 'Day and night boundary', '昼と夜の境目')}
        </Text>
        <Text style={styles.phasePill}>{`${astro.phaseLabel} (${astro.sunAltDeg >= 0 ? '+' : ''}${astro.sunAltDeg.toFixed(1)}°)`}</Text>
      </View>

      {/* 실시간 낮·박명·밤 지구 도해 SVG */}
      <View style={styles.mapFrame}>
        <Svg width="100%" height={156} viewBox={`0 0 ${MAP_W} ${MAP_H}`} preserveAspectRatio="xMidYMid meet">
          {/* 낮 영역 바탕 */}
          <Rect x={0} y={0} width={MAP_W} height={MAP_H} fill="#1E3A5F" />
          {/* 대륙 윤곽 */}
          {CONTINENT_PATHS.map((d, i) => (
            <Path key={i} d={d} fill="#3B6E8C" opacity={0.62} />
          ))}
          {/* 적도·회귀선 격자 */}
          <Line x1={0} y1={MAP_H / 2} x2={MAP_W} y2={MAP_H / 2} stroke="#93C5FD" strokeWidth={0.75} strokeDasharray="3 3" opacity={0.45} />
          <Line x1={MAP_W / 2} y1={0} x2={MAP_W / 2} y2={MAP_H} stroke="#93C5FD" strokeWidth={0.5} opacity={0.25} />
          {/* 밤 · 항해박명 · 시민박명(노을 띠) 디더 오버레이 */}
          <Path d={astro.nightD} fill="#060B18" opacity={0.84} />
          <Path d={astro.twilightD} fill="#1E2952" opacity={0.78} />
          <Path d={astro.goldenD} fill="#F97316" opacity={0.68} />
          {/* 태양 직하점 */}
          <Circle cx={astro.subX} cy={astro.subY} r={7} fill="#FBBF24" opacity={0.28} />
          <Rect x={astro.subX - 3} y={astro.subY - 3} width={6} height={6} fill="#FDE047" />
          {/* 내 위치 핀 */}
          <Circle cx={astro.myX} cy={astro.myY} r={6} stroke="#38BDF8" strokeWidth={1.5} fill="none" />
          <Rect x={astro.myX - 2} y={astro.myY - 2} width={4} height={4} fill="#F8FAFC" />
        </Svg>
        <View style={styles.legendRow}>
          <View style={styles.legItem}><View style={[styles.legSw, { backgroundColor: '#FDE047' }]} /><Text style={styles.legText}>{L3(language, '태양 직하점', 'Subsolar', '太陽直下点')}</Text></View>
          <View style={styles.legItem}><View style={[styles.legSw, { backgroundColor: '#F97316' }]} /><Text style={styles.legText}>{L3(language, '노을·여명 띠', 'Twilight belt', '薄明帯')}</Text></View>
          <View style={styles.legItem}><View style={[styles.legSw, { backgroundColor: '#38BDF8' }]} /><Text style={styles.legText}>{L3(language, '내 위치', 'Here', '現在地')}</Text></View>
          <Text style={styles.legArrow}>{L3(language, '← 동에서 서로 이동', '← Moves E to W', '← 東から西へ移動')}</Text>
        </View>
      </View>

      {/* 실시간 천문 수치 3칸 */}
      <View style={styles.metricGrid}>
        <View style={styles.metricCell}>
          <Text style={styles.metricLabel}>{L3(language, '태양 직하점', 'Subsolar point', '太陽直下点')}</Text>
          <Text style={styles.metricVal}>{fmtCoord(astro.sub.latitude, astro.sub.longitude)}</Text>
        </View>
        <View style={styles.metricCell}>
          <Text style={styles.metricLabel}>{L3(language, '태양 적위(계절)', 'Declination', '太陽赤緯')}</Text>
          <Text style={styles.metricVal}>{`${astro.declinationDeg >= 0 ? '+' : ''}${astro.declinationDeg.toFixed(1)}°`}</Text>
        </View>
        <View style={styles.metricCell}>
          <Text style={styles.metricLabel}>{L3(language, '낮인 지구 면적', 'Sunlit Earth', '昼の面積')}</Text>
          <Text style={styles.metricVal}>{`${astro.daylightPct.toFixed(1)}%`}</Text>
        </View>
      </View>

      {/* 쉽게 읽히는 3단계 원리 설명 */}
      <View style={styles.explainList}>
        <View style={styles.explainItem}>
          <Text style={styles.explainTitle}>{L3(language, '1. 왜 경계선에서 노을이 붉어질까?', '1. Why sunsets turn red along the boundary', '1. なぜ境目で空が赤く染まるのか')}</Text>
          <Text style={styles.explainBody}>
            {L3(
              language,
              '낮과 밤의 경계선(터미네이터)에서는 태양빛이 지평선을 스치며 대기를 낮보다 수십 배 길게 통과합니다. 파장이 짧은 파란빛은 도중에 산란되고 파장이 긴 붉은·주황빛만 구름 아래면에 닿아 노을이 생깁니다.',
              'Along the terminator, sunlight skims the horizon and travels through far more atmosphere than at noon. Short blue wavelengths scatter away, leaving warm red and orange light to illuminate clouds from below.',
              '昼夜の境目では太陽光が地平線すれすれに大気を長く通過します。短い青い光は途中で散乱され、長い赤・オレンジ色の光だけが雲底に届いて夕焼けになります。',
            )}
          </Text>
        </View>
        <View style={styles.explainItem}>
          <Text style={styles.explainTitle}>{L3(language, '2. 주황 띠 안의 박명 3단계', '2. Three stages of twilight', '2. 薄明の3段階')}</Text>
          <Text style={styles.explainBody}>
            {L3(
              language,
              '해가 지평선 아래 0°~-6°는 시민박명(노을 절정), -6°~-12°는 항해박명(깊은 블루아워), -12°~-18°는 천문박명(별과 은하수가 본격적으로 보이기 시작)입니다.',
              'Sun altitude 0° to -6° is civil twilight (peak sunset glow), -6° to -12° is nautical twilight (deep blue hour), and -12° to -18° is astronomical twilight (stars & Milky Way emerge).',
              '太陽高度 0°〜-6° が市民薄明（夕焼けのピーク）、-6°〜-12° が航海薄明（ブルーアワー）、-12°〜-18° が天文薄明（星や天の川が見え始める時間帯）です。',
            )}
          </Text>
        </View>
        <View style={styles.explainItem}>
          <Text style={styles.explainTitle}>{L3(language, '3. 계절별 기울기와 지구본 보기', '3. Seasonal tilt & 3D Globe view', '3. 季節の傾きと3D地球儀')}</Text>
          <Text style={styles.explainBody}>
            {L3(
              language,
              '지구 자전축(23.4°) 때문에 하지·동지에는 경계선이 크게 휘어 고위도 낮 길이가 달라지며, 적도 기준 시속 약 1,670km로 동→서로 이동합니다. 하늘 화면에서 두 손가락을 오므리면 3D 지구본 위에서 경계선을 직접 돌려볼 수 있어요.',
              'Earth’s 23.4° tilt bends the terminator sharply near solstices, changing high-latitude day length, while sweeping east-to-west at ~1,670 km/h at the equator. Pinch out on the Sky screen to spin the 3D globe directly.',
              '地軸の23.4°の傾きにより夏至・冬至には境目が大きく曲がり、赤道では時速約1,670kmで東から西へ移動します。空画面で2本指縮小すると3D地球儀で直接確認できます。',
            )}
          </Text>
        </View>
      </View>
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  wrap: { gap: space.sm + 2 },
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, flexWrap: 'wrap' },
  sectionTitle: { ...type.title, color: color.text },
  phasePill: {
    fontFamily: mono,
    fontSize: 11,
    fontWeight: '700',
    color: color.accent,
    backgroundColor: color.accentSoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  mapFrame: {
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: '#0A1224',
    padding: 6,
    gap: 6,
  },
  legendRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, paddingHorizontal: 2 },
  legItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  legSw: { width: 7, height: 7 },
  legText: { fontSize: 10.5, color: color.textDim },
  legArrow: { fontFamily: mono, fontSize: 10, color: color.textMute, marginLeft: 'auto' },
  metricGrid: { flexDirection: 'row', gap: 6 },
  metricCell: {
    flex: 1,
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.fill,
    padding: 8,
    gap: 2,
  },
  metricLabel: { fontSize: 10, color: color.textMute },
  metricVal: { fontFamily: mono, fontSize: 11, fontWeight: '700', color: color.text },
  explainList: { gap: 8 },
  explainItem: {
    borderLeftWidth: 2,
    borderLeftColor: color.borderStrong,
    paddingLeft: 10,
    gap: 2,
  },
  explainTitle: { fontSize: 12.5, fontWeight: '700', color: color.text },
  explainBody: { fontSize: 12, lineHeight: 18, color: color.textDim },
}));
