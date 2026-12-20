/**
 * SunLineVisual.tsx — 해 방향 빛 통로 옆모습 도해: 현재 태양의 실제 고도·방위와 거리별 실측 운량을 바탕으로
 * 해→관측자 방향 광선 투과/감쇠를 직접 추적해 낮(직달·산란·그림자) / 노을·여명(밑면 붉게 물듦·먼 구름 가림 회색 음영) /
 * 밤(지평선 아래 · 별빛 가림/도시광 반사) 상호작용을 그림과 설명 모두에 일치시켜 표현합니다.
 */
import React from 'react';
import { Text, View } from 'react-native';
import Svg, { Circle, ClipPath, Defs, Ellipse, G, Line, LinearGradient, Path, RadialGradient, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { L3, type Language as Lang } from '../../utils/ui/i18n';
import { mono } from '../../theme/tokens';
import { makeStyles } from '../../theme/useTheme';
import { sunLineGap, type SkyMap, type SunLinePoint } from '../../utils/learn/calcSteps';
import { osc, useSvgClock, wrap } from '../LearnScreen/useSvgClock';

const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

const SUNLINE_DITHER = (() => {
  const w = 320, h = 122, c = 2;
  let d = '';
  for (let y = 0; y < h; y += c) {
    const r = (y / c) & 3;
    for (let x = 0; x < w; x += c) {
      if ((BAYER4[r][(x / c) & 3] + 0.5) / 16 < 0.16) d += `M${x} ${y}h${c}v${c}h${-c}z`;
    }
  }
  return d;
})();

const W = 320;
const H = 122;
const X0 = 24;
const X1 = 296;
const GY = 94;
const CY = 54;

type SunMode = 'day' | 'twilight' | 'night';

interface LightTrace {
  incoming: number[];
  avgCover: number;
  maxCover: number;
  blockerIdx: number;
  litIndices: number[];
  shadowIndices: number[];
  clearFarIndices: number[];
}

function sunPositionOnStrip(altDeg: number): { x: number; y: number; mode: SunMode } {
  if (altDeg >= 12) {
    const frac = Math.max(0, Math.min(1, (altDeg - 12) / 78));
    const angle = (12 + frac * 78) * (Math.PI / 180);
    return { x: X0 + 266 * Math.cos(angle), y: 42 - 26 * Math.sin((frac * Math.PI) / 2), mode: 'day' };
  }
  if (altDeg >= -6) {
    const frac = (altDeg + 6) / 18;
    return { x: 294, y: GY + 3 - frac * 48, mode: 'twilight' };
  }
  const below = Math.min(14, (-altDeg - 6) * 0.28);
  return { x: 292, y: Math.min(H - 10, GY + 8 + below), mode: 'night' };
}

/** 먼 해 쪽(오른쪽 끝)에서 관측자(왼쪽)로 빛이 통과하며 감쇠되는 정도를 실제 운량으로 추적 */
function traceSunLine(line: readonly SunLinePoint[]): LightTrace {
  const n = line.length;
  const farStart = Math.max(1, Math.floor(n / 2));
  const incoming: number[] = new Array(n).fill(1);
  let beam = 1;
  let blockerIdx = -1;
  for (let i = n - 1; i >= 0; i--) {
    incoming[i] = beam;
    const c = line[i].cover;
    const isFar = i >= farStart;
    // 먼 지평선 구름이 두꺼울수록 지구 곡률 접선 위의 낮은 햇빛을 강하게 차단
    const atten = isFar ? (c >= 0.75 ? 0.74 : 0.62) : 0.34;
    if (isFar && blockerIdx < 0 && c >= 0.6) blockerIdx = i;
    beam *= 1 - c * atten;
  }
  const litIndices: number[] = [];
  const shadowIndices: number[] = [];
  const clearFarIndices: number[] = [];
  for (let i = 0; i < n; i++) {
    const c = line[i].cover;
    if (c >= 0.2) {
      if (incoming[i] >= 0.42) litIndices.push(i);
      else shadowIndices.push(i);
    } else if (i >= farStart) {
      clearFarIndices.push(i);
    }
  }
  const avgCover = n ? line.reduce((s, p) => s + p.cover, 0) / n : 0;
  const maxCover = n ? Math.max(...line.map(p => p.cover)) : 0;
  return { incoming, avgCover, maxCover, blockerIdx, litIndices, shadowIndices, clearFarIndices };
}

function fmtRangeKm(line: readonly SunLinePoint[], indices: number[]): string {
  if (!indices.length) return '';
  const a = Math.round(line[indices[0]].distKm);
  const b = Math.round(line[indices[indices.length - 1]].distKm);
  return a === b ? `${a}km` : `${a}–${b}km`;
}

function buildExplanation(mode: SunMode, altDeg: number, line: readonly SunLinePoint[], tr: LightTrace, lang: Lang): string {
  const altStr = `${altDeg >= 0 ? '+' : ''}${Math.round(altDeg)}°`;
  const avgPct = Math.round(tr.avgCover * 100);
  if (mode === 'day') {
    if (tr.avgCover < 0.25) {
      return L3(lang, `해 고도 ${altStr} · 해 쪽 경로 평균 운량 ${avgPct}%로 맑아 햇빛이 지면까지 직달광으로 곧바로 닿습니다.`, `Sun at ${altStr} · ${avgPct}% avg cloud toward the sun; direct sunlight reaches the ground cleanly.`, `太陽高度 ${altStr}・平均雲量 ${avgPct}% と晴れており、直射日光がそのまま地上に届きます。`);
    }
    if (tr.avgCover < 0.65) {
      return L3(lang, `해 고도 ${altStr} · 평균 운량 ${avgPct}%로 맑은 틈은 직달광이 내려오고, 두꺼운 구름 윗면은 밝게 산란되며 아래엔 그림자가 집니다.`, `Sun at ${altStr} · ${avgPct}% avg cloud: sunbeams pass through openings while thicker clouds scatter light on top and cast shadows below.`, `高度 ${altStr}・平均雲量 ${avgPct}%。雲間から直射光が届き、厚い雲は上面が明るく下に影を落とします。`);
    }
    return L3(lang, `해 고도 ${altStr} · 평균 운량 ${avgPct}%의 두꺼운 구름이 직사광을 막아 윗면에서 산란된 흐린 확산광만 지면에 닿습니다.`, `Sun at ${altStr} · thick clouds (${avgPct}% avg) block direct rays, leaving soft diffuse light on the ground.`, `高度 ${altStr}・平均雲量 ${avgPct}% の厚い雲が直射光を遮り、拡散光だけが地上に届きます。`);
  }
  if (mode === 'night') {
    if (tr.avgCover < 0.25) {
      return L3(lang, `해가 지평선 아래 ${Math.abs(Math.round(altDeg))}° · 평균 운량 ${avgPct}%로 구름이 적어 별빛이 곧바로 내려옵니다.`, `Sun ${Math.abs(Math.round(altDeg))}° below horizon · ${avgPct}% avg cloud leaves a clear path for starlight.`, `太陽は地平線下 ${Math.abs(Math.round(altDeg))}°・平均雲量 ${avgPct}% で雲が少なく星明かりが届きます。`);
    }
    return L3(lang, `해가 지평선 아래 ${Math.abs(Math.round(altDeg))}° · 평균 운량 ${avgPct}%의 구름이 별빛을 가리고 밑면에 도시 불빛이 은은히 반사됩니다.`, `Sun ${Math.abs(Math.round(altDeg))}° below horizon · ${avgPct}% cloud dims stars and softly reflects city glow underneath.`, `太陽は地平線下 ${Math.abs(Math.round(altDeg))}°・雲(${avgPct}%)が星を隠し、雲底に街明かりが反射します。`);
  }
  if (tr.maxCover < 0.2) {
    return L3(lang, `해 고도 ${altStr} · 해 쪽 경로가 전반적으로 맑아(평균 ${avgPct}%) 붉게 물들 구름 없이 지평선만 은은히 물듭니다.`, `Sun at ${altStr} · path is mostly clear (${avgPct}% avg), warming the horizon without clouds to paint red.`, `高度 ${altStr}・太陽方向はほぼ快晴(平均${avgPct}%)で、雲は少なく地平線のみ穏やかに染まります。`);
  }
  if (tr.shadowIndices.length > 0 && tr.blockerIdx >= 0) {
    const blk = line[tr.blockerIdx];
    const blkPct = Math.round(blk.cover * 100);
    const shRange = fmtRangeKm(line, tr.shadowIndices);
    return L3(lang, `해 쪽 ${Math.round(blk.distKm)}km의 두꺼운 구름(${blkPct}%)이 고도 ${altStr}의 낮은 빛을 먼저 가로막아, 안쪽 ${shRange} 구름은 붉게 물들지 못하고 회색으로 어둡게 보입니다.`, `Thick clouds (${blkPct}%) at ${Math.round(blk.distKm)} km intercept low rays (${altStr}), leaving nearer clouds (${shRange}) shadowed and grey.`, `太陽方向 ${Math.round(blk.distKm)}km の厚い雲(${blkPct}%)が高度 ${altStr} の低い光を遮り、手前(${shRange})の雲は赤く染まらず暗い灰色に見えます。`);
  }
  const litRange = fmtRangeKm(line, tr.litIndices);
  if (tr.clearFarIndices.length > 0 && tr.litIndices.length > 0) {
    const farRange = fmtRangeKm(line, tr.clearFarIndices);
    return L3(lang, `해 쪽 먼 하늘(${farRange})이 트여 있어 고도 ${altStr}의 낮은 붉은 빛이 ${litRange} 구름 밑면을 선명하게 물들입니다.`, `Distant sky (${farRange}) toward the sun is open, letting low ${altStr} red light paint cloud bases at ${litRange}.`, `太陽側の遠方(${farRange})が開けており、高度 ${altStr} の低い赤い光が ${litRange} の雲底を鮮やかに染めます。`);
  }
  return L3(lang, `해 고도 ${altStr} · 평균 운량 ${avgPct}%의 구름 사이로 빛이 통과해 ${litRange || `${Math.round(line[0]?.distKm ?? 0)}km`} 부근 구름 밑면이 은은히 붉게 물듭니다.`, `Sun at ${altStr} · light filters through ${avgPct}% avg clouds to softly tint cloud undersides around ${litRange || `${Math.round(line[0]?.distKm ?? 0)}km`}.`, `高度 ${altStr}・平均雲量 ${avgPct}% の雲間を光が抜け、${litRange || `${Math.round(line[0]?.distKm ?? 0)}km`} 付近の雲底が穏やかに赤く染まります。`);
}

function cloudFillColor(mode: SunMode, isShadowed: boolean, isBlocker: boolean, isLitRed: boolean, isDayThick: boolean): string {
  if (mode === 'night') return '#475569';
  if (isShadowed) return '#64748B';
  if (isBlocker) return '#7C8798';
  if (isLitRed) return '#F8E3D8';
  return isDayThick ? '#CBD5E1' : '#E2E8F0';
}

interface CloudBandProps {
  line: readonly SunLinePoint[];
  mode: SunMode;
  tr: LightTrace;
  xAt: (idx: number) => number;
  pitch: number;
  t: number;
  pulseOp: number;
}

const CloudBand: React.FC<CloudBandProps> = ({ line, mode, tr, xAt, pitch, t, pulseOp }) => (
  <>
    {line.map((p, idx) => {
      if (p.cover < 0.04) return null;
      const cxp = xAt(idx);
      const hw = Math.min(24, pitch * 0.43);
      const sc = 0.55 + 0.5 * p.cover;
      const op = Math.min(0.95, 0.18 + 0.77 * p.cover);
      const dx = osc(t, 7 + (idx % 3), -1.2, 1.2, idx * 0.9);
      const isShadowed = mode === 'twilight' && tr.shadowIndices.includes(idx);
      const isLitRed = mode === 'twilight' && tr.litIndices.includes(idx);
      const isBlocker = mode === 'twilight' && idx === tr.blockerIdx && tr.shadowIndices.length > 0;
      const isDayThick = mode === 'day' && p.cover >= 0.5;
      const fill = cloudFillColor(mode, isShadowed, isBlocker, isLitRed, isDayThick);
      return (
        <G key={p.distKm} transform={`translate(${dx}, 0)`}>
          <Path
            d={`M ${cxp - hw} ${CY + 1} C ${cxp - hw} ${CY - 2 - 6 * sc} ${cxp - hw * 0.45} ${CY - 6 - 8 * sc} ${cxp - hw * 0.15} ${CY - 4 - 5 * sc} C ${cxp + hw * 0.1} ${CY - 10 - 8 * sc} ${cxp + hw * 0.55} ${CY - 8 - 6 * sc} ${cxp + hw * 0.72} ${CY - 4 - 3 * sc} C ${cxp + hw * 1.05} ${CY - 3 - 2 * sc} ${cxp + hw} ${CY + 1} ${cxp + hw * 0.9} ${CY + 2} L ${cxp - hw * 0.9} ${CY + 2} Z`}
            fill={fill}
            opacity={op}
          />
          {isLitRed && (
            <>
              <Ellipse cx={cxp} cy={CY + 3} rx={hw * 0.95} ry={4.6} fill="#EF4444" opacity={0.34 * pulseOp} />
              <Ellipse cx={cxp} cy={CY + 2.2} rx={hw * 0.84} ry={2.7} fill="#FB923C" opacity={0.92 * pulseOp} />
            </>
          )}
          {isBlocker && <Ellipse cx={cxp + hw * 0.7} cy={CY - 1} rx={3.2} ry={5.5} fill="#FB923C" opacity={0.55} />}
          {isShadowed && (
            <>
              <Ellipse cx={cxp} cy={CY + 2.2} rx={hw * 0.84} ry={2.4} fill="#1E293B" opacity={0.78} />
              <Rect x={cxp - hw * 0.8} y={CY + 4} width={hw * 1.6} height={GY - CY - 4} fill="#020617" opacity={0.20} />
            </>
          )}
          {mode === 'day' && p.cover >= 0.3 && <Ellipse cx={cxp} cy={CY - 7.5 * sc} rx={hw * 0.72} ry={2.3} fill="#FEF9C3" opacity={0.85} />}
          {isDayThick && <Ellipse cx={cxp} cy={CY + 2.2} rx={hw * 0.8} ry={2} fill="#475569" opacity={0.62} />}
          {mode === 'night' && p.cover >= 0.4 && <Ellipse cx={cxp} cy={CY + 2.5} rx={hw * 0.65} ry={1.8} fill="#F59E0B" opacity={0.3} />}
        </G>
      );
    })}
  </>
);

export const SunLineStrip: React.FC<{ map: SkyMap; language: Lang }> = ({ map, language }) => {
  const t = useSvgClock(24);
  const styles = useStyles();
  const line = map.sunLine ?? [];
  const altDeg = map.sunAltDeg ?? 0;
  const sun = sunPositionOnStrip(altDeg);
  const tr = traceSunLine(line);
  const gap = sunLineGap(line);

  const colStart = X0 + 26;
  const colEnd = X1 - 14;
  const xAt = (idx: number) => (line.length <= 1 ? (colStart + colEnd) / 2 : colStart + (idx / (line.length - 1)) * (colEnd - colStart));
  const xByKm = (km: number) => {
    const idx = line.findIndex(p => Math.abs(p.distKm - km) < 1e-3);
    return idx >= 0 ? xAt(idx) : colEnd;
  };
  const pitch = line.length > 1 ? (colEnd - colStart) / (line.length - 1) : 48;

  const rayFlow = wrap(t * 22, 14);
  const sunGlow = osc(t, 3.2, 12, 16);
  const pulseOp = osc(t, 3.2, 0.65, 0.96);

  const skyStops = sun.mode === 'day'
    ? ['#0C2548', '#1D4E89', '#3B82C4']
    : sun.mode === 'night'
      ? ['#050914', '#0B1328', '#131D36']
      : tr.shadowIndices.length > 0
        ? ['#0D1320', '#1E2538', '#4A3333']
        : ['#0F172A', '#2B2446', '#9A3F2B'];

  const dirBadge = `${map.sunDirLabel ? `${map.sunDirLabel} ` : ''}${Math.round(map.sunAzDeg)}° · ${L3(language, '고도', 'Alt', '高度')} ${altDeg >= 0 ? '+' : ''}${Math.round(altDeg)}°`;
  const badgeW = Math.min(182, Math.max(124, [...dirBadge].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? 8.5 : 5.4), 0) + 12));
  const badgeX = sun.x < badgeW + 24 ? W - badgeW - 6 : 6;
  const explain = buildExplanation(sun.mode, altDeg, line, tr, language);
  const aria = L3(language, '해 방향 빛과 구름 단면', 'Cross-section of sunlight and clouds toward the sun', '太陽方向の光と雲の断面図');

  const sunOriginY = Math.min(GY - 3, Math.max(16, sun.y));
  const twilightTargetX = tr.shadowIndices.length > 0 && tr.blockerIdx >= 0
    ? xAt(tr.blockerIdx) + Math.min(20, pitch * 0.36)
    : tr.litIndices.length > 0
      ? xAt(tr.litIndices[0])
      : X0 + 8;

  return (
    <View style={{ gap: 4 }}>
      <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} accessibilityLabel={aria} style={{ borderRadius: 0 }}>
        <Defs>
          <ClipPath id="sc-sunline-clip"><Rect x={0} y={0} width={W} height={H} /></ClipPath>
          <LinearGradient id="sc-sunline-sky" x1="0" y1="0" x2="1" y2="0.85">
            <Stop offset="0%" stopColor={skyStops[0]} />
            <Stop offset="62%" stopColor={skyStops[1]} />
            <Stop offset="100%" stopColor={skyStops[2]} />
          </LinearGradient>
          <RadialGradient id="sc-sunline-sun" cx="50%" cy="50%" r="50%">
            <Stop offset="0%" stopColor="#FEF08A" stopOpacity={0.95} />
            <Stop offset="50%" stopColor={sun.mode === 'day' ? '#FDE047' : '#F97316'} stopOpacity={0.48} />
            <Stop offset="100%" stopColor="#F97316" stopOpacity={0} />
          </RadialGradient>
          <LinearGradient id="sc-twilight-cone" x1="1" y1="0.85" x2="0" y2="0.25">
            <Stop offset="0%" stopColor="#FB923C" stopOpacity={0.48} />
            <Stop offset="60%" stopColor="#F97316" stopOpacity={0.22} />
            <Stop offset="100%" stopColor="#EF4444" stopOpacity={0.05} />
          </LinearGradient>
        </Defs>
        <G clipPath="url(#sc-sunline-clip)">
          <Rect x={0} y={0} width={W} height={H} fill="url(#sc-sunline-sky)" />

          {/* 밤: 구름이 적은 구간 위에서 별빛이 선명하게 보임 */}
          {sun.mode === 'night' && line.map((p, idx) => (
            <G key={`st-${p.distKm}`} opacity={Math.max(0.1, 0.92 - p.cover * 0.82)}>
              <Rect x={xAt(idx) - 8} y={18 + (idx % 2) * 8} width={2} height={2} fill="#E2E8F0" />
              <Rect x={xAt(idx) + 9} y={24 - (idx % 2) * 6} width={1.5} height={1.5} fill="#CBD5E1" />
            </G>
          ))}

          {/* 낮: 태양에서 각 거리로 내려오는 직달광 + 두꺼운 구름 아래 그림자 */}
          {sun.mode === 'day' && line.map((p, idx) => {
            const cxp = xAt(idx);
            const blocked = p.cover >= 0.5;
            return (
              <G key={`ray-${p.distKm}`}>
                <Line
                  x1={sun.x} y1={sun.y} x2={cxp} y2={blocked ? CY - 10 : GY - 2}
                  stroke="#FDE68A" strokeWidth={blocked ? 1.15 : 1.5} strokeDasharray="4 4" strokeDashoffset={-rayFlow}
                  opacity={blocked ? 0.52 : 0.82}
                />
                {blocked ? (
                  <Rect x={cxp - pitch * 0.34} y={CY + 3} width={pitch * 0.68} height={GY - CY - 3} fill="#020617" opacity={0.28 * p.cover} />
                ) : (
                  <Ellipse cx={cxp} cy={GY - 1} rx={pitch * 0.26} ry={2.4} fill="#FDE68A" opacity={0.46} />
                )}
              </G>
            );
          })}

          {/* 노을·여명: 빛 부채꼴과 광선 (통과 시 가까운 구름 밑면까지, 가림 시 막는 구름 앞에서 차단) */}
          {sun.mode === 'twilight' && (
            <>
              <Path
                d={`M ${sun.x} ${sunOriginY} L ${twilightTargetX} ${CY - 2} L ${twilightTargetX} ${CY + 9} Z`}
                fill="url(#sc-twilight-cone)"
                opacity={tr.shadowIndices.length > 0 ? 0.45 : pulseOp}
              />
              <Line
                x1={sun.x} y1={sunOriginY} x2={twilightTargetX} y2={CY + 3}
                stroke={tr.shadowIndices.length > 0 ? '#FDBA74' : '#FB923C'}
                strokeWidth={tr.shadowIndices.length > 0 ? 1.4 : 2}
                strokeDasharray="5 4" strokeDashoffset={rayFlow}
                opacity={tr.shadowIndices.length > 0 ? 0.72 : 0.95}
              />
              {tr.shadowIndices.length > 0 && tr.blockerIdx >= 0 && (
                <Line
                  x1={twilightTargetX - 1} y1={CY - 12} x2={twilightTargetX - 1} y2={CY + 8}
                  stroke="#94A3B8" strokeWidth={1.4} strokeDasharray="2 2" opacity={0.75}
                />
              )}
            </>
          )}

          {/* 구름 띠: 실제 광선 도달 여부에 따라 붉은 밑면 / 어두운 회색 흐림 / 밝은 윗면 표현 */}
          <CloudBand line={line} mode={sun.mode} tr={tr} xAt={xAt} pitch={pitch} t={t} pulseOp={pulseOp} />

          {sun.mode === 'twilight' && gap && tr.litIndices.length > 0 && tr.shadowIndices.length === 0 && (
            <Rect
              x={xByKm(gap.fromKm) - pitch * 0.44} y={CY - 18}
              width={xByKm(gap.toKm) - xByKm(gap.fromKm) + pitch * 0.88} height={23}
              rx={2} fill="none" stroke="#4ADE80" strokeWidth={1.1} strokeDasharray="3 2" opacity={pulseOp}
            />
          )}

          {/* 지평선 / 지면 */}
          <Path d={`M 0 ${GY} Q 80 ${GY - 3} 170 ${GY - 1} Q 250 ${GY + 2} ${W} ${GY - 2} L ${W} ${H} L 0 ${H} Z`} fill="#141E30" />
          <Line x1={0} y1={GY} x2={W} y2={GY} stroke="rgba(148,163,184,0.28)" strokeWidth={0.8} strokeDasharray="3 3" />

          {/* 태양 */}
          {sun.mode === 'night' ? (
            <Circle cx={sun.x} cy={sun.y} r={4.5} fill="none" stroke="#94A3B8" strokeWidth={1.2} strokeDasharray="2 2" opacity={0.78} />
          ) : (
            <>
              <Circle cx={sun.x} cy={sun.y} r={sunGlow} fill="url(#sc-sunline-sun)" />
              <Circle cx={sun.x} cy={sun.y} r={5} fill="#FDE047" />
            </>
          )}

          {/* 관측자 · 거리 눈금 · 방위/고도 배지 */}
          <Circle cx={X0} cy={GY - 2} r={3} fill="#38BDF8" />
          <Rect x={badgeX} y={5} width={badgeW} height={14} fill="#090F1D" opacity={0.82} />
          <SvgText x={badgeX + 5} y={15} fill="#FDE68A" fontSize={8.5} fontFamily={mono}>{dirBadge}</SvgText>
          <SvgText x={X0} y={H - 6} fill="#94A3B8" fontSize={8} fontFamily={mono} textAnchor="middle">{L3(language, '나', 'You', '自分')}</SvgText>
          {line.map((p, idx) => (
            <SvgText key={`lbl-${p.distKm}`} x={xAt(idx)} y={H - 6} fill="#778699" fontSize={7.5} fontFamily={mono} textAnchor="middle">
              {idx === line.length - 1 ? `${p.distKm}km` : `${p.distKm}`}
            </SvgText>
          ))}
          <Path d={SUNLINE_DITHER} fill="#020617" opacity={0.16} />
        </G>
      </Svg>
      <Text style={styles.hint}>{explain}</Text>
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  hint: { fontSize: 11.5, lineHeight: 17, color: color.textDim },
}));
