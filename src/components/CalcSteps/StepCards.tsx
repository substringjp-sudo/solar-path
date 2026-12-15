/**
 * StepCards.tsx — 계산 과정의 **단계 카드**와 그 안의 그림 둘(스카이라인 단면 · 주변 구름 지도).
 *
 * 처음에는 `CalcStepsModal`(왜 그런가요 창) 안에 있었고, 학습 페이지(`LearnScreen/WhySection`)가 같은 카드를 접는 줄 안에 그리면서
 * 두 곳이 함께 쓰도록 꺼냈습니다. 값은 `utils/calcSteps.ts` 가 앱의 실제 계산에서 가져오고, 이 부품은 그리기만 합니다.
 *
 * `inset` 은 카드가 이미 패널 위(접는 줄 안)에 놓일 때 쓰는 모양입니다. 패널과 같은 배경이면 카드가 구분되지 않아 은은한 칠 + 테두리로 바꿉니다.
 */
import React from 'react';
import { Text, View } from 'react-native';
import Svg, { Circle, ClipPath, Defs, Ellipse, G, Line, LinearGradient, Path, RadialGradient, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { makeStyles } from '../../theme/useTheme';
import { mono } from '../../theme/tokens';
import { L3 } from '../../utils/ui/i18n';
import { sunLineGap, type SkyMap, type SkyPicture, type StepCard } from '../../utils/learn/calcSteps';
import { osc, useSvgClock, wrap } from '../LearnScreen/useSvgClock';

type Lang = 'ko' | 'en' | 'ja';

export const StepCardView: React.FC<{ index: number; card: StepCard; language: Lang; inset?: boolean }> = ({ index, card, language, inset }) => {
  const styles = useStyles();
  const box = [styles.card, inset && styles.cardInset];
  if (card.shape === 'result') {
    return (
      <View style={box}>
        <View style={styles.cardRow}>
          <Text style={styles.num}>{index}</Text>
          <Text style={styles.cardTitleFlex}>{card.title}</Text>
          <Text style={styles.resultText}>{card.result}</Text>
        </View>
        {card.rows && card.rows.length > 0 && (
          <View style={[styles.rowsLine, styles.resultRows]}>
            {card.rows.map(r => <Text key={r.label} style={styles.rowText}>{r.label} {r.value}</Text>)}
          </View>
        )}
      </View>
    );
  }
  if (card.shape === 'metric') {
    const tone = card.tone === 'good' ? styles.toneGood : card.tone === 'warn' ? styles.toneWarn : card.tone === 'bad' ? styles.toneBad : card.tone === 'moon' ? styles.toneMoon : styles.tonePlain;
    return (
      <View style={[...box, card.key && styles.cardKey]}>
        <View style={styles.metricRow}>
          <Text style={styles.num}>{index}</Text>
          <View style={styles.cardMain}>
            <Text style={styles.cardTitle}>{card.title}</Text>
            <Text style={styles.note}>{card.note}</Text>
            {card.rows && card.rows.length > 0 && (
              <View style={styles.rowsLine}>
                {card.rows.map(r => <Text key={r.label} style={styles.rowText}>{r.label} {r.value}</Text>)}
              </View>
            )}
          </View>
          <Text style={[styles.metricValue, tone]}>{card.result}</Text>
        </View>
      </View>
    );
  }
  return (
    <View style={[...box, card.key && styles.cardKey]}>
      <View style={styles.cardRowTop}>
        <Text style={styles.num}>{index}</Text>
        <View style={styles.cardMain}>
          <Text style={styles.cardTitle}>{card.title}</Text>
          {card.shape === 'rows' && (
            <View style={styles.rowsLine}>
              {card.rows!.map(r => (
                <Text key={r.label} style={styles.rowText}>{r.label} {r.value}</Text>
              ))}
            </View>
          )}
          {card.shape === 'bar' && card.bar && (
            <View style={styles.barRow}>
              <View style={styles.barTrack}><View style={[styles.barFill, { width: `${Math.max(0, Math.min(1, card.bar.value)) * 100}%` }]} /></View>
              <Text style={styles.barText}>{card.bar.display}</Text>
            </View>
          )}
          {card.shape === 'map' && card.map && (
            <>
              <SkyMapView map={card.map} language={language} />
              <Text style={styles.hint}>{L3(language, '가운데가 관측자, 바깥일수록 먼 곳이며 원이 크고 진할수록 구름이 많습니다. 주황 점선은 해 방향입니다.', 'Center is observer, outer rings are farther away; larger, darker circles mean more cloud. The orange dashed line points toward the sun.', '中央が観測者、外ほど遠方で、円が大きく濃いほど雲が多くなります。オレンジの点線は太陽方向です。')}</Text>
              {card.map.sunLine && card.map.sunLine.length > 1 && <SunLineStrip map={card.map} language={language} />}
            </>
          )}
          {card.shape === 'sky' && card.sky && <SkyPictureView sky={card.sky} language={language} />}
          <Text style={styles.note}>{card.note}</Text>
        </View>
      </View>
    </View>
  );
};

/** 스카이라인 단면: 윤곽 · 평평한 수평선(0°) · 해 둘(평평한 수평선 기준 / 실제로 보이는). 하늘 위에 그리므로 화면 모드와 상관없이 어둡습니다. */
export const SkyPictureView: React.FC<{ sky: SkyPicture; language: Lang }> = ({ sky, language }) => {
  const t = useSvgClock(20);
  const W = 320, H = 96;
  const [az0, az1] = sky.azRange, [el0, el1] = sky.elRange;
  const x = (az: number) => ((az - az0) / (az1 - az0)) * W;
  const y = (el: number) => H - ((el - el0) / (el1 - el0)) * H;
  const ridge = sky.skyline.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join(' ');
  const rPx = Math.max(4, (sky.sunRadiusDeg / (el1 - el0)) * H);
  const label = L3(language, '지평선 단면', 'Horizon section', '地平線の断面');
  const aria = `${label}: ${sky.caption ?? ''}`;
  const haloScale = osc(t, 3.6, 2.3, 2.9);
  const haloOp = osc(t, 3.6, 0.45, 0.8);
  return (
    <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} accessibilityLabel={aria} style={{ borderRadius: 0 }}>
      <Defs>
        <ClipPath id="sc-skypic-clip">
          <Rect x={0} y={0} width={W} height={H} rx={6} />
        </ClipPath>
        <LinearGradient id="sc-skypic-sky" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0%" stopColor="#0B1224" />
          <Stop offset="55%" stopColor="#1D2646" />
          <Stop offset="85%" stopColor="#5C3D4B" />
          <Stop offset="100%" stopColor="#8C4E3C" />
        </LinearGradient>
        <LinearGradient id="sc-skypic-ridge" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0%" stopColor="#263449" />
          <Stop offset="100%" stopColor="#0D1422" />
        </LinearGradient>
        <RadialGradient id="sc-skypic-sun" cx="50%" cy="50%" r="50%">
          <Stop offset="0%" stopColor="#FEF3C7" stopOpacity={0.9} />
          <Stop offset="45%" stopColor="#FBBF24" stopOpacity={0.45} />
          <Stop offset="100%" stopColor="#F97316" stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <G clipPath="url(#sc-skypic-clip)">
        <Rect x={0} y={0} width={W} height={H} fill="url(#sc-skypic-sky)" />
        <Line x1={0} y1={y(0)} x2={W} y2={y(0)} stroke="rgba(255,255,255,0.28)" strokeDasharray="3 3" />
        {sky.suns.map(s => (
          s.kind === 'visible' ? (
            <Circle key={`${s.kind}-halo`} cx={x(s.az)} cy={y(s.el)} r={rPx * haloScale} fill="url(#sc-skypic-sun)" opacity={haloOp} />
          ) : null
        ))}
        <Path d={`${ridge} L${W} ${H} L0 ${H} Z`} fill="url(#sc-skypic-ridge)" />
        <Path d={ridge} fill="none" stroke="rgba(253,186,116,0.28)" strokeWidth={1} />
        {sky.suns.map(s => (
          <React.Fragment key={s.kind}>
            <Circle cx={x(s.az)} cy={y(s.el)} r={rPx} fill={s.kind === 'visible' ? '#FBBF24' : 'none'} stroke="#FBBF24" strokeWidth={s.kind === 'visible' ? 0 : 1} strokeDasharray={s.kind === 'visible' ? undefined : '2 2'} />
            <SvgText x={Math.min(W - 34, Math.max(2, x(s.az) + rPx + 3))} y={y(s.el) + (s.kind === 'visible' ? -rPx - 2 : rPx + 10)} fill="#CBD5E1" fontSize={9} fontFamily={mono}>{s.label}</SvgText>
          </React.Fragment>
        ))}
        <SvgText x={6} y={H - 6} fill="#94A3B8" fontSize={9} fontFamily={mono}>0°</SvgText>
        {sky.caption ? <SvgText x={W - 6} y={12} fill="#CBD5E1" fontSize={9} fontFamily={mono} textAnchor="end">{sky.caption}</SvgText> : null}
      </G>
    </Svg>
  );
};

/**
 * 주변 구름 지도(북쪽이 위): 관측점에서 본 방위·거리의 구름을 칸마다 구름 덩어리로(구름이 많을수록 크고 진하게), 거리 고리와
 * 해 방향 점선을 함께. 거리는 √ 눈금이라 가까운 곳이 너무 좁아지지 않습니다. 하늘 위에 그리므로 화면 모드와 상관없이 어둡습니다.
 */
const STEP_BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

function buildStepBayerDither(vw: number, vh: number): string {
  const cell = 2;
  const cols = Math.ceil(vw / cell);
  const rows = Math.ceil(vh / cell);
  let d = '';
  for (let r = 0; r < rows; r++) {
    for (let q = 0; q < cols; q++) {
      const th = (STEP_BAYER4[r & 3][q & 3] + 0.5) / 16;
      const u = (r / rows) * 0.42 + 0.10;
      if (th < u) d += `M${q * cell} ${r * cell}h${cell}v${cell}h${-cell}z`;
    }
  }
  return d;
}

const STEP_SKYMAP_DITHER = buildStepBayerDither(320, 150);
const STEP_SUNLINE_DITHER = buildStepBayerDither(320, 84);

export const SkyMapView: React.FC<{ map: SkyMap; language: Lang }> = ({ map, language }) => {
  const t = useSvgClock(20);
  const W = 320, H = 150, cx = W / 2, cy = H / 2, R = 62;
  const BG = '#0F1625';
  const pos = (distKm: number, azDeg: number): [number, number] => {
    const r = R * Math.sqrt(distKm / map.maxKm);
    const a = (azDeg * Math.PI) / 180;
    return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  };
  const [sx, sy] = pos(map.maxKm, map.sunAzDeg);
  const aria = L3(language, '주변 구름 지도', 'Cloud map around you', '周りの雲の地図');
  const sunLabel = L3(language, '해 쪽', 'Sun', '太陽側');
  const sa = (map.sunAzDeg * Math.PI) / 180;
  const sunAnchor: 'start' | 'middle' | 'end' = Math.sin(sa) > 0.35 ? 'start' : Math.sin(sa) < -0.35 ? 'end' : 'middle';
  const sunLx = cx + (R + 17) * Math.sin(sa);
  const sunLy = Math.min(H - 5, Math.max(20, cy - (R + 14) * Math.cos(sa) + 3));
  const sunLabelW = [...sunLabel].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? 9 : 5.4), 0) + 4;
  const sunLabelX = sunAnchor === 'start' ? sunLx - 2 : sunAnchor === 'end' ? sunLx - sunLabelW + 2 : sunLx - sunLabelW / 2;
  const labelRings: { km: number; y: number }[] = [];
  let lastLabelY = -Infinity;
  for (const km of map.ringsKm) {
    const ry = cy + R * Math.sqrt(km / map.maxKm);
    if (ry - lastLabelY >= 9) { labelRings.push({ km, y: ry }); lastLabelY = ry; }
  }
  const youRingR = osc(t, 2.8, 5, 10);
  const youRingOp = osc(t, 2.8, 0.65, 0.12);
  const dashFlow = -wrap(t * 14, 12);
  return (
    <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} accessibilityLabel={aria} style={{ borderRadius: 0 }}>
      <Defs>
        <ClipPath id="sc-skymap-clip">
          <Rect x={0} y={0} width={W} height={H} />
        </ClipPath>
        <RadialGradient id="sc-skymap-bg" cx="50%" cy="50%" r="60%">
          <Stop offset="0%" stopColor="#16213A" />
          <Stop offset="100%" stopColor="#0B111E" />
        </RadialGradient>
      </Defs>
      <G clipPath="url(#sc-skymap-clip)">
        <Rect x={0} y={0} width={W} height={H} fill="url(#sc-skymap-bg)" />
        {map.ringsKm.map(km => <Circle key={km} cx={cx} cy={cy} r={R * Math.sqrt(km / map.maxKm)} fill="none" stroke="rgba(255,255,255,0.12)" />)}
        {map.cells.map((c, i) => {
          const [px, py] = pos(c.distKm, c.azDeg);
          const puffR = 3.2 + 6.8 * c.cover;
          const op = Number((0.12 + 0.5 * c.cover).toFixed(2));
          const dx = osc(t, 7 + (i % 4), -1.2, 1.2, i * 0.7);
          const dy = osc(t, 8 + (i % 3), -0.8, 0.8, i * 1.1);
          return (
            <G key={i} transform={`translate(${dx}, ${dy})`} opacity={op}>
              <Ellipse cx={px} cy={py} rx={puffR * 1.2} ry={puffR * 0.72} fill="#E2E8F0" />
              <Circle cx={px - puffR * 0.45} cy={py - puffR * 0.15} r={puffR * 0.62} fill="#F1F5F9" />
              <Circle cx={px + puffR * 0.38} cy={py - puffR * 0.22} r={puffR * 0.55} fill="#CBD5E1" />
            </G>
          );
        })}
        <Line x1={cx} y1={cy} x2={sx} y2={sy} stroke="#F97316" strokeWidth={1.6} strokeDasharray="4 3" strokeDashoffset={dashFlow} />
        <Circle cx={sx} cy={sy} r={3.5} fill="#FBBF24" opacity={0.9} />
        <Circle cx={cx} cy={cy} r={youRingR} fill="none" stroke="#38BDF8" strokeWidth={1.1} opacity={youRingOp} />
        <Circle cx={cx} cy={cy} r={3.2} fill="#38BDF8" />
        <Rect x={sunLabelX} y={sunLy - 9} width={sunLabelW} height={12} rx={3} fill={BG} opacity={0.85} />
        <SvgText x={sunLx} y={sunLy} fill="#F97316" fontSize={9} fontFamily={mono} textAnchor={sunAnchor}>{sunLabel}</SvgText>
        <SvgText x={cx} y={11} fill="#94A3B8" fontSize={9} fontFamily={mono} textAnchor="middle">N</SvgText>
        {labelRings.map(({ km, y: ry }) => {
          const w = String(km).length * 5 + 4;
          return (
            <React.Fragment key={`l${km}`}>
              <Rect x={cx - w / 2} y={ry - 5} width={w} height={10} rx={2} fill={BG} opacity={0.85} />
              <SvgText x={cx} y={ry + 3} fill="#9AA8BA" fontSize={8} fontFamily={mono} textAnchor="middle">{km}</SvgText>
            </React.Fragment>
          );
        })}
        <SvgText x={W - 4} y={H - 5} fill="#778699" fontSize={8} fontFamily={mono} textAnchor="end">km</SvgText>
        <Path d={STEP_SKYMAP_DITHER} fill="#020617" opacity={0.22} />
      </G>
    </Svg>
  );
};

/**
 * 해 방향 옆모습 띠: 나(왼쪽)에서 해 쪽으로 거리별 구름을 옆에서 본 그림. 먼 곳에 구름 틈이 있으면 낮은 해의 빛이 그 틈으로 들어와
 * 가까운 구름의 밑면을 비춥니다(그림의 주황 선). 틈이 없으면 선이 없고 글이 그렇다고 말합니다. 하늘 위에 그리므로 화면 모드와 상관없이 어둡습니다.
 */
export const SunLineStrip: React.FC<{ map: SkyMap; language: Lang }> = ({ map, language }) => {
  const t = useSvgClock(24);
  const styles = useStyles();
  const line = map.sunLine ?? [];
  const W = 320, H = 84, X0 = 24, X1 = 300, GY = 70;
  const x = (km: number) => X0 + (km / map.maxKm) * (X1 - X0);
  const gap = sunLineGap(line);
  const pitch = line.length > 1 ? (x(line[line.length - 1].distKm) - x(line[0].distKm)) / (line.length - 1) : 30;
  const nearThick = line.find(p => p.cover >= 0.6);
  const aria = L3(language, '해 방향 거리별 구름 옆모습', 'Side view of clouds toward the sun by distance', '太陽方向の距離別の雲の横から見た図');
  const rayFlow = wrap(t * 24, 16);
  const sunGlow = osc(t, 3.2, 13, 17);
  const redBaseOp = osc(t, 3.2, 0.6, 0.95);
  return (
    <View>
      <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} accessibilityLabel={aria} style={{ borderRadius: 0 }}>
        <Defs>
          <ClipPath id="sc-sunline-clip">
            <Rect x={0} y={0} width={W} height={H} />
          </ClipPath>
          <LinearGradient id="sc-sunline-sky" x1="0" y1="0" x2="1" y2="0.8">
            <Stop offset="0%" stopColor="#0F172A" />
            <Stop offset="65%" stopColor="#262845" />
            <Stop offset="100%" stopColor="#7C3F2C" />
          </LinearGradient>
          <RadialGradient id="sc-sunline-sun" cx="50%" cy="50%" r="50%">
            <Stop offset="0%" stopColor="#FEF08A" stopOpacity={0.95} />
            <Stop offset="50%" stopColor="#F97316" stopOpacity={0.45} />
            <Stop offset="100%" stopColor="#F97316" stopOpacity={0} />
          </RadialGradient>
          <LinearGradient id="sc-sunline-beam" x1="1" y1="0.8" x2="0" y2="0.2">
            <Stop offset="0%" stopColor="#FDBA74" stopOpacity={0.45} />
            <Stop offset="100%" stopColor="#FB7185" stopOpacity={0.08} />
          </LinearGradient>
        </Defs>
        <G clipPath="url(#sc-sunline-clip)">
          <Rect x={0} y={0} width={W} height={H} fill="url(#sc-sunline-sky)" />
          {gap && nearThick ? (
            <>
              <Path
                d={`M ${W - 8} ${GY - 4} L ${x(nearThick.distKm) + pitch * 0.3} 33 L ${x(nearThick.distKm) - pitch * 0.4} 35 Z`}
                fill="url(#sc-sunline-beam)"
                opacity={redBaseOp}
              />
              <Line
                x1={W - 8}
                y1={GY - 4}
                x2={x(nearThick.distKm)}
                y2={34}
                stroke="#FB923C"
                strokeWidth={1.7}
                strokeDasharray="5 5"
                strokeDashoffset={rayFlow}
              />
            </>
          ) : null}
          {line.map((p, idx) => {
            const cxp = x(p.distKm);
            const hw = pitch * 0.48;
            const sc = 0.65 + 0.45 * p.cover;
            const op = Math.min(0.92, 0.1 + 0.82 * p.cover);
            const dx = osc(t, 7 + (idx % 3), -1.8, 1.8, idx * 0.9);
            const litBase = !!(gap && nearThick && Math.abs(p.distKm - nearThick.distKm) < 1e-3);
            return (
              <G key={p.distKm} transform={`translate(${dx}, 0)`}>
                <Path
                  d={`M ${cxp - hw} 33 C ${cxp - hw} ${30 - 6 * sc} ${cxp - hw * 0.45} ${26 - 8 * sc} ${cxp - hw * 0.15} ${28 - 5 * sc} C ${cxp + hw * 0.1} ${22 - 8 * sc} ${cxp + hw * 0.55} ${24 - 6 * sc} ${cxp + hw * 0.72} ${28 - 3 * sc} C ${cxp + hw * 1.05} ${29 - 2 * sc} ${cxp + hw} 33 ${cxp + hw * 0.9} 34 L ${cxp - hw * 0.9} 34 Z`}
                  fill="#E2E8F0"
                  opacity={op}
                />
                {litBase && (
                  <Ellipse cx={cxp} cy={34.5} rx={hw * 0.8} ry={2.2} fill="#F97316" opacity={redBaseOp} />
                )}
              </G>
            );
          })}
          {gap && nearThick ? (
            <Rect
              x={x(gap.fromKm) - pitch / 2}
              y={14}
              width={x(gap.toKm) - x(gap.fromKm) + pitch}
              height={23}
              rx={3}
              fill="none"
              stroke="#4ADE80"
              strokeWidth={1.2}
              strokeDasharray="3 2"
              opacity={osc(t, 2.8, 0.6, 1.0)}
            />
          ) : null}
          <Path d={`M 0 ${GY} Q 80 ${GY - 4} 170 ${GY - 1} Q 250 ${GY + 2} ${W} ${GY - 3} L ${W} ${H} L 0 ${H} Z`} fill="#162033" />
          <Circle cx={W - 8} cy={GY - 4} r={sunGlow} fill="url(#sc-sunline-sun)" />
          <Circle cx={W - 8} cy={GY - 4} r={5} fill="#FDE047" />
          <Circle cx={X0} cy={GY - 3} r={3} fill="#38BDF8" />
          <SvgText x={X0} y={H - 3} fill="#94A3B8" fontSize={8} fontFamily={mono} textAnchor="middle">{L3(language, '나', 'You', '自分')}</SvgText>
          <SvgText x={W - 8} y={H - 3} fill="#94A3B8" fontSize={8} fontFamily={mono} textAnchor="end">{`${map.maxKm} km`}</SvgText>
          <Path d={STEP_SUNLINE_DITHER} fill="#020617" opacity={0.20} />
        </G>
      </Svg>
      <Text style={styles.hint}>
        {gap && nearThick
          ? L3(language, `해 쪽 ${gap.fromKm}–${gap.toKm} km 구간에 구름 틈이 있어 낮은 해의 빛이 가까운 구름 밑면을 비춥니다.`, `There is a gap ${gap.fromKm}–${gap.toKm} km toward the sun. Low sunlight passes through and lights the underside of the nearer clouds.`, `太陽方向${gap.fromKm}〜${gap.toKm} kmに雲の切れ間があり、低い太陽の光が近くの雲の底を照らします。`)
          : L3(language, '해 쪽에 빛이 들어올 구름 틈이 없어 구름이 빛을 가려 회색으로 보입니다.', 'There is no gap toward the sun for light to come through. Cloud blocks the light and looks grey.', '太陽方向に光が入る切れ間がなく、雲が光を遮って灰色に見えます。')}
      </Text>
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  card: { backgroundColor: color.panel, borderRadius: 0, padding: 10 },
  cardInset: { backgroundColor: color.fill },
  cardKey: { backgroundColor: color.accentSoft },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardRowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  cardMain: { flex: 1, minWidth: 0, gap: 6 },
  num: { width: 14, fontFamily: mono, fontSize: 11, color: color.textMute },
  cardTitle: { fontSize: 13, fontWeight: '700', color: color.text },
  cardTitleFlex: { flex: 1, fontSize: 13, fontWeight: '700', color: color.text },
  rowsLine: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2 },
  rowText: { fontFamily: mono, fontSize: 11, color: color.text },
  resultRows: { marginTop: 6, marginLeft: 24 },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  barTrack: { flex: 1, height: 6, borderRadius: 0, backgroundColor: color.border, overflow: 'hidden' },
  barFill: { height: 6, borderRadius: 0, backgroundColor: color.accent },
  barText: { fontFamily: mono, fontSize: 13, fontWeight: '700', color: color.text },
  note: { fontSize: 11, color: color.textDim },
  hint: { fontSize: 11, color: color.textMute },
  resultText: { fontFamily: mono, fontSize: 16, fontWeight: '700', color: color.sun },
  metricRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  metricValue: { fontFamily: mono, fontSize: 13, fontWeight: '700', textAlign: 'right', maxWidth: 96 },
  tonePlain: { color: color.text },
  toneGood: { color: color.success },
  toneWarn: { color: color.warning },
  toneBad: { color: color.danger },
  toneMoon: { color: color.moon },
}));
