/**
 * ObjectInfoPanel.tsx — 샌드박스에서 고른 대상의 정보 (docs/SANDBOX_MODE_PLAN.md 2.2 "객체 정보").
 * 하늘 위에 떠 있는 것이라 화면 모드와 상관없이 어두운 재질(overlay)을 씁니다.
 *
 * - 모바일(기본, `sidePanel=false`): 상단 요약 줄 + 펼침 시 8칸 빽빽한 그리드.
 * - 웹(`sidePanel=true`): 우측에 넓고 자세하게 펼쳐지는 전용 사이드 패널(좌표·방위·시야·고도·천체 이격·건물 제원·해달 걸기·이동).
 */
import React, { useEffect, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Building, Navigation, X } from '../ui/icons';
import { OverlayButton } from '../ui';
import { color as DARK, mono, radius } from '../../theme/tokens';
import { L3 } from '../../utils/ui/i18n';
import { angularSeparationDeg, type PickedTarget } from '../../utils/terrain/demPick';
import type { AlignHit } from '../../utils/astronomy/alignSearch';
import { AlignFinder } from './AlignFinder';

interface Props {
  language: 'ko' | 'en' | 'ja';
  target: PickedTarget;
  sun: { azDeg: number; altDeg: number };
  moon: { azDeg: number; altDeg: number };
  /** 서 있는 자리와 지금 시뮬레이션 시각 — 있으면 "해·달 걸기" 찾기가 붙습니다. */
  observer?: { latitude: number; longitude: number; fromMs: number };
  onAlign?: (hit: AlignHit) => void;
  /** 눈에서 본 땅 스카이라인(방위 → 앙각). 해·달이 능선 뒤에 가리는지 알리는 데 씁니다. */
  getSkyline?: () => ((azDeg: number) => number | null) | null;
  /** 건물 대상의 점을 꼭대기(true)나 누른 곳(false)으로 바꿉니다. */
  onSnap?: (snapTop: boolean) => void;
  /** 지금 달의 겉보기 지름(°). 모르면 평균 0.52°. "달 대비" 칸에 씁니다. */
  moonDiskDeg?: number;
  /** "계산 과정" 단추. 없으면 단추를 그리지 않습니다. */
  onCalc?: () => void;
  /** "여기로 가기" 단추: 이 점까지 눈을 부드럽게 옮깁니다. 없으면 그리지 않습니다. */
  onGo?: () => void;
  /** 웹 전용: 우측 넓은 상세 패널 모드로 렌더링합니다. */
  sidePanel?: boolean;
  onClear: () => void;
}

const CARDINAL_16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'] as const;
const fmtCardinal = (az: number) => CARDINAL_16[Math.round((((az % 360) + 360) % 360) / 22.5) % 16];
const fmtDist = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} km` : `${Math.round(m)} m`);
const fmtDeg = (d: number, digits = 1) => `${d.toFixed(digits)}°`;
const fmtSigned = (m: number) => `${m >= 0 ? '+' : '−'}${Math.abs(Math.round(m))} m`;
const fmtCoord = (lat?: number | null, lon?: number | null) => {
  if (lat == null || lon == null) return null;
  const latStr = `${Math.abs(lat).toFixed(5)}° ${lat >= 0 ? 'N' : 'S'}`;
  const lonStr = `${Math.abs(lon).toFixed(5)}° ${lon >= 0 ? 'E' : 'W'}`;
  return `${latStr}, ${lonStr}`;
};

export const ObjectInfoPanel: React.FC<Props> = ({
  language,
  target,
  sun,
  moon,
  observer,
  onAlign,
  getSkyline,
  onSnap,
  moonDiskDeg = 0.52,
  onCalc,
  onGo,
  sidePanel = false,
  onClear,
}) => {
  const [expanded, setExpanded] = useState(Boolean(sidePanel));
  useEffect(() => {
    setExpanded(Boolean(sidePanel));
  }, [target.latitude, target.longitude, target.kind, sidePanel]);

  const sunSep = angularSeparationDeg(target.azDeg, target.elDeg, sun.azDeg, sun.altDeg);
  const moonSep = angularSeparationDeg(target.azDeg, target.elDeg, moon.azDeg, moon.altDeg);
  const b = target.kind === 'building' ? target.building : undefined;
  const heightAng = b ? b.angularHeightDeg : null;
  const moonRatio = heightAng != null && moonDiskDeg > 0 ? heightAng / moonDiskDeg : null;
  const toneColor = (t?: string) => (t === 'good' ? DARK.success : t === 'bad' ? DARK.danger : t === 'sun' ? DARK.sun : t === 'moon' ? DARK.moon : DARK.text);

  // ── 웹 우측 넓은 상세 패널 ────────────────────────────────────────────────
  if (sidePanel) {
    const coordStr = fmtCoord(target.latitude, target.longitude);
    const baseElevM = b ? Math.round(b.topElevM - b.heightM) : null;
    const elevDiffM = target.elevM - target.eyeElevM;

    return (
      <View style={sideStyles.panel}>
        <View style={sideStyles.header}>
          <View style={sideStyles.headerLeft}>
            <View style={sideStyles.badgeRow}>
              <View style={[sideStyles.typeBadge, b ? sideStyles.typeBadgeBuilding : sideStyles.typeBadgeTerrain]}>
                {b ? <Building size={11} color="#7DD3FC" /> : null}
                <Text style={sideStyles.typeBadgeText}>
                  {b ? L3(language, '건물', 'Building', '建物') : L3(language, '지형 지점', 'Terrain', '地形')}
                </Text>
              </View>
              <View style={[sideStyles.sightBadge, target.visible ? sideStyles.sightClear : sideStyles.sightHidden]}>
                <Text style={[sideStyles.sightBadgeText, { color: target.visible ? DARK.success : DARK.danger }]}>
                  {target.visible
                    ? L3(language, '시야 트임', 'Clear sight', '視界開')
                    : `${L3(language, '가려짐', 'Hidden', '遮られ')} ${Math.round(-target.marginM)} m`}
                </Text>
              </View>
            </View>
            <Text style={sideStyles.title} numberOfLines={1}>
              {b
                ? `${L3(language, '건물', 'Building', '建物')} · ${Math.round(b.heightM)} m`
                : `${L3(language, '지형 지점', 'Terrain Point', '地形ポイント')} · ${fmtDist(target.distM)}`}
            </Text>
            {coordStr ? <Text style={sideStyles.coordText}>{coordStr}</Text> : null}
          </View>
          <TouchableOpacity
            onPress={onClear}
            style={sideStyles.closeBtn}
            activeOpacity={0.75}
            accessibilityLabel={L3(language, '고른 대상 지우기', 'Clear target', '選択を消す')}
          >
            <X size={15} color="#CBD5E1" />
          </TouchableOpacity>
        </View>

        <ScrollView style={sideStyles.scroll} contentContainerStyle={sideStyles.scrollContent} showsVerticalScrollIndicator={false}>
          {/* 1. 기본 위치 · 시선 기하 */}
          <View style={sideStyles.section}>
            <Text style={sideStyles.sectionTitle}>
              {L3(language, '위치 · 시선 정보', 'Position & Geometry', '位置・視線情報')}
            </Text>
            <View style={sideStyles.grid2}>
              <View style={sideStyles.card}>
                <Text style={sideStyles.cardLabel}>{L3(language, '직선 거리', 'Distance', '距離')}</Text>
                <Text style={sideStyles.cardVal}>{fmtDist(target.distM)}</Text>
                <Text style={sideStyles.cardSub}>
                  {L3(language, '관측자 눈 기준', 'From observer eye', '観測者の目基準')}
                </Text>
              </View>
              <View style={sideStyles.card}>
                <Text style={sideStyles.cardLabel}>{L3(language, '방위각', 'Azimuth', '方位角')}</Text>
                <Text style={sideStyles.cardVal}>{`${fmtCardinal(target.azDeg)} ${fmtDeg(target.azDeg)}`}</Text>
                <Text style={sideStyles.cardSub}>
                  {L3(language, '진북 기준 시계방향', 'True North CW', '真北基準')}
                </Text>
              </View>
              <View style={sideStyles.card}>
                <Text style={sideStyles.cardLabel}>{L3(language, '겉보기 앙각', 'Apparent Elevation', '見かけの仰角')}</Text>
                <Text style={sideStyles.cardVal}>{fmtDeg(target.elDeg, 2)}</Text>
                <Text style={sideStyles.cardSub}>
                  {L3(language, '지구 곡률·대기 굴절 반영', 'Curvature & refraction', '曲率・大気屈折込み')}
                </Text>
              </View>
              <View style={sideStyles.card}>
                <Text style={sideStyles.cardLabel}>{L3(language, '해발 · 눈 대비', 'ASL · vs Eye', '標高・目との差')}</Text>
                <Text style={sideStyles.cardVal}>{`${Math.round(target.elevM)} m`}</Text>
                <Text style={sideStyles.cardSub}>
                  {`${L3(language, '눈 대비', 'vs eye', '目との差')} ${fmtSigned(elevDiffM)}`}
                </Text>
              </View>
            </View>
          </View>

          {/* 2. 해 · 달과의 각도 및 겉보기 크기 */}
          <View style={sideStyles.section}>
            <Text style={sideStyles.sectionTitle}>
              {L3(language, '해 · 달 이격 및 크기 비교', 'Sun & Moon Separation', '太陽・月との離角')}
            </Text>
            <View style={sideStyles.grid2}>
              <View style={sideStyles.card}>
                <Text style={sideStyles.cardLabel}>{L3(language, '해까지 각거리', 'Angle to Sun', '太陽までの角度')}</Text>
                <Text style={[sideStyles.cardVal, { color: DARK.sun }]}>
                  {sun.altDeg > -1 ? fmtDeg(sunSep) : '—'}
                </Text>
                <Text style={sideStyles.cardSub}>
                  {`${L3(language, '현재 태양 고도', 'Sun alt', '太陽高度')} ${fmtDeg(sun.altDeg)}`}
                </Text>
              </View>
              <View style={sideStyles.card}>
                <Text style={sideStyles.cardLabel}>{L3(language, '달까지 각거리', 'Angle to Moon', '月までの角度')}</Text>
                <Text style={[sideStyles.cardVal, { color: DARK.moon }]}>
                  {moon.altDeg > -1 ? fmtDeg(moonSep) : '—'}
                </Text>
                <Text style={sideStyles.cardSub}>
                  {`${L3(language, '현재 달 고도', 'Moon alt', '月高度')} ${fmtDeg(moon.altDeg)}`}
                </Text>
              </View>
              <View style={sideStyles.card}>
                <Text style={sideStyles.cardLabel}>{L3(language, '겉보기 높이각', 'Angular Height', '見かけの高さ角')}</Text>
                <Text style={sideStyles.cardVal}>
                  {heightAng != null ? fmtDeg(heightAng, heightAng < 1 ? 2 : 1) : '—'}
                </Text>
                <Text style={sideStyles.cardSub}>
                  {b
                    ? L3(language, '건물 밑동~꼭대기', 'Base to top', '底面〜頂上')
                    : L3(language, '건물 선택 시 표시', 'Buildings only', '建物選択時のみ')}
                </Text>
              </View>
              <View style={sideStyles.card}>
                <Text style={sideStyles.cardLabel}>{L3(language, '달 지름 대비', 'vs Moon Disk', '月直径比')}</Text>
                <Text style={[sideStyles.cardVal, { color: DARK.moon }]}>
                  {moonRatio != null ? `${moonRatio.toFixed(moonRatio < 10 ? 1 : 0)}×` : '—'}
                </Text>
                <Text style={sideStyles.cardSub}>
                  {`${L3(language, '달 시직경', 'Moon Ø', '月視直径')} ${moonDiskDeg.toFixed(2)}°`}
                </Text>
              </View>
            </View>
          </View>

          {/* 3. 건물 상세 제원 (건물일 때만) */}
          {b && (
            <View style={sideStyles.section}>
              <Text style={sideStyles.sectionTitle}>
                {L3(language, '건물 상세 제원', 'Building Details', '建物詳細')}
              </Text>
              <View style={sideStyles.grid2}>
                <View style={sideStyles.card}>
                  <Text style={sideStyles.cardLabel}>{L3(language, '건물 높이 (지도)', 'Height (map)', '建物高さ(地図)')}</Text>
                  <Text style={sideStyles.cardVal}>{`${Math.round(b.heightM)} m`}</Text>
                </View>
                <View style={sideStyles.card}>
                  <Text style={sideStyles.cardLabel}>{L3(language, '꼭대기 해발', 'Top ASL', '頂上標高')}</Text>
                  <Text style={sideStyles.cardVal}>{`${Math.round(b.topElevM)} m`}</Text>
                </View>
                <View style={sideStyles.card}>
                  <Text style={sideStyles.cardLabel}>{L3(language, '바닥 해발', 'Base ASL', '地面標高')}</Text>
                  <Text style={sideStyles.cardVal}>{`${baseElevM ?? '—'} m`}</Text>
                </View>
                <View style={sideStyles.card}>
                  <Text style={sideStyles.cardLabel}>{L3(language, '발자국 크기', 'Footprint', '底面サイズ')}</Text>
                  <Text style={sideStyles.cardVal}>{`${Math.round(b.longM)}×${Math.round(b.shortM)} m`}</Text>
                </View>
              </View>
              <View style={sideStyles.snapRow}>
                <Text style={sideStyles.snapLabel}>{L3(language, '조준 기준점', 'Target point', '基準点')}</Text>
                <View style={sideStyles.snapBtns}>
                  {([true, false] as const).map((top) => {
                    const active = b.snapped === top;
                    return (
                      <TouchableOpacity
                        key={String(top)}
                        style={[sideStyles.snapBtn, active && sideStyles.snapBtnActive]}
                        activeOpacity={0.75}
                        onPress={() => onSnap?.(top)}
                      >
                        <Text style={[sideStyles.snapBtnText, active && sideStyles.snapBtnTextActive]}>
                          {top ? L3(language, '꼭대기', 'Top', '頂上') : L3(language, '클릭한 곳', 'Clicked spot', 'クリック位置')}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            </View>
          )}

          {/* 4. 해 · 달 걸기 */}
          {observer && onAlign && (
            <View style={sideStyles.section}>
              <Text style={sideStyles.sectionTitle}>
                {L3(language, '해 · 달 걸기', 'Sun & Moon Alignment', '太陽・月合わせ')}
              </Text>
              <AlignFinder
                language={language}
                latitude={observer.latitude}
                longitude={observer.longitude}
                eyeElevM={target.eyeElevM}
                azDeg={target.azDeg}
                elDeg={target.elDeg}
                fromMs={observer.fromMs}
                onPick={onAlign}
                getSkyline={getSkyline}
              />
            </View>
          )}
        </ScrollView>

        {/* 하단 액션 바 */}
        <View style={sideStyles.footer}>
          {onGo && (
            <TouchableOpacity style={sideStyles.primaryBtn} activeOpacity={0.8} onPress={onGo}>
              <Navigation size={13} color="#0F172A" />
              <Text style={sideStyles.primaryBtnText}>
                {L3(language, '해당 위치로 이동', 'Move here', 'ここへ移動')}
              </Text>
            </TouchableOpacity>
          )}
          <View style={sideStyles.footerSubRow}>
            {onCalc && (
              <TouchableOpacity style={sideStyles.secondaryBtn} activeOpacity={0.75} onPress={onCalc}>
                <Text style={sideStyles.secondaryBtnText}>
                  {L3(language, '계산 과정', 'How computed', '計算の過程')}
                </Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={sideStyles.secondaryBtn} activeOpacity={0.75} onPress={onClear}>
              <Text style={sideStyles.secondaryBtnText}>
                {L3(language, '선택 해제', 'Clear', '選択解除')}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    );
  }

  // ── 모바일(기존 상단 요약 바 + 펼침 8칸 그리드) ──────────────────────────
  const cells: Array<{ label: string; value: string; tone?: 'good' | 'bad' | 'sun' | 'moon' }> = [
    { label: L3(language, '거리', 'Distance', '距離'), value: fmtDist(target.distM) },
    { label: L3(language, '방위', 'Azimuth', '方位'), value: fmtDeg(target.azDeg) },
    { label: L3(language, '앙각', 'Elevation', '仰角'), value: fmtDeg(target.elDeg, 2) },
    { label: L3(language, '높이각', 'Height ∠', '高さ角'), value: heightAng != null ? fmtDeg(heightAng, heightAng < 1 ? 2 : 1) : '—' },
    { label: L3(language, '달 대비', 'vs moon', '月比'), value: moonRatio != null ? `${moonRatio.toFixed(moonRatio < 10 ? 1 : 0)}×` : '—', tone: 'moon' },
    { label: L3(language, '달까지', 'To moon', '月まで'), value: moon.altDeg > -1 ? fmtDeg(moonSep) : '—', tone: 'moon' },
    { label: L3(language, '해까지', 'To sun', '太陽まで'), value: sun.altDeg > -1 ? fmtDeg(sunSep) : '—', tone: 'sun' },
    {
      label: L3(language, '시야', 'Sight', '視界'),
      value: target.visible ? L3(language, '트임', 'Clear', '開') : `${L3(language, '가려짐', 'Hidden', '遮られ')} ${Math.round(-target.marginM)} m`,
      tone: target.visible ? 'good' : 'bad',
    },
  ];
  const buildingCells: Array<{ label: string; value: string }> = b ? [
    { label: L3(language, '높이(지도)', 'Height (map)', '高さ(地図)'), value: `${Math.round(b.heightM)} m` },
    { label: L3(language, '꼭대기 해발', 'Top ASL', '頂上標高'), value: `${Math.round(b.topElevM)} m` },
    { label: L3(language, '발자국', 'Footprint', '底面'), value: `${Math.round(b.longM)}×${Math.round(b.shortM)} m` },
  ] : [];
  const shortTitle = b
    ? `${L3(language, '건물', 'Building', '建物')} ${Math.round(b.heightM)}m · ${fmtDist(target.distM)}${moonRatio != null ? ` · ${L3(language, '달', 'Moon', '月')} ${moonRatio.toFixed(moonRatio < 10 ? 1 : 0)}×` : ''}`
    : `${L3(language, '지형', 'Terrain', '地形')} · ${fmtDist(target.distM)} · ${fmtDeg(target.elDeg, 1)}`;

  if (!expanded) {
    return (
      <View style={styles.summaryBar}>
        <View style={styles.summaryLeft}>
          <Text style={styles.title} numberOfLines={1}>{shortTitle}</Text>
          <Text style={styles.summarySub} numberOfLines={1}>
            {`${target.visible ? L3(language, '시야 트임', 'Clear', '視界開') : `${L3(language, '가려짐', 'Hidden', '遮られ')} ${Math.round(-target.marginM)}m`}${sun.altDeg > -1 ? ` · ${L3(language, '해까지', 'Sun', '太陽')} ${fmtDeg(sunSep)}` : ''}`}
          </Text>
        </View>
        <View style={styles.summaryActions}>
          {onGo && (
            <OverlayButton onPress={onGo} style={styles.compactBtn}>
              <Text style={styles.compactBtnText}>{L3(language, '여기로', 'Go', 'ここへ')}</Text>
            </OverlayButton>
          )}
          <OverlayButton onPress={() => setExpanded(true)} style={styles.compactBtn}>
            <Text style={[styles.compactBtnText, { color: DARK.accent }]}>{L3(language, '상세 ▾', 'Details ▾', '詳細 ▾')}</Text>
          </OverlayButton>
          <OverlayButton onPress={onClear} accessibilityLabel={L3(language, '고른 대상 지우기', 'Clear target', '選択を消す')} style={styles.close}>
            <X size={14} color={DARK.text} />
          </OverlayButton>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <View style={styles.head}>
        <Text style={styles.title} numberOfLines={1}>
          {b ? `${L3(language, '건물', 'Building', '建物')} · ${Math.round(b.heightM)} m` : L3(language, '지형 지점', 'Terrain point', '地形の点')}
          {target.latitude != null && target.longitude != null ? `  ·  ${target.latitude.toFixed(4)}, ${target.longitude.toFixed(4)}` : ''}
        </Text>
        <OverlayButton onPress={() => setExpanded(false)} style={styles.compactBtn}>
          <Text style={styles.compactBtnText}>{L3(language, '접기 ▴', 'Hide ▴', '閉じる ▴')}</Text>
        </OverlayButton>
        <OverlayButton onPress={onClear} accessibilityLabel={L3(language, '고른 대상 지우기', 'Clear target', '選択を消す')} style={styles.close}>
          <X size={14} color={DARK.text} />
        </OverlayButton>
      </View>
      <View style={styles.grid}>
        {cells.map(c => (
          <View key={c.label} style={styles.cell}>
            <Text style={styles.cellLabel}>{c.label}</Text>
            <Text style={[styles.cellValue, { color: toneColor(c.tone) }]} numberOfLines={1}>{c.value}</Text>
          </View>
        ))}
        <Text style={styles.elevLine} numberOfLines={1}>
          {`${L3(language, '해발', 'ASL', '標高')} ${Math.round(target.elevM)} m · ${L3(language, '눈 대비', 'vs eye', '目との差')} ${fmtSigned(target.elevM - target.eyeElevM)}`}
        </Text>
        {buildingCells.map(c => (
          <View key={c.label} style={styles.cell}>
            <Text style={styles.cellLabel}>{c.label}</Text>
            <Text style={[styles.cellValue, { color: DARK.text }]} numberOfLines={1}>{c.value}</Text>
          </View>
        ))}
      </View>
      {b && (
        <View style={styles.snapRow}>
          <Text style={styles.snapLabel}>{L3(language, '대상 점', 'Target point', '対象点')}</Text>
          {([true, false] as const).map(top => (
            <OverlayButton
              key={String(top)}
              active={b.snapped === top}
              onPress={() => onSnap?.(top)}
              accessibilityLabel={top ? L3(language, '꼭대기를 대상으로', 'Target the top', '頂上を対象に') : L3(language, '누른 곳을 대상으로', 'Target the tapped spot', 'タップ位置を対象に')}
              style={styles.snapBtn}
            >
              <Text style={[styles.snapText, b.snapped === top && { color: DARK.accent }]}>
                {top ? L3(language, '꼭대기', 'Top', '頂上') : L3(language, '누른 곳', 'Tapped spot', 'タップ位置')}
              </Text>
            </OverlayButton>
          ))}
        </View>
      )}
      {observer && onAlign && (
        <AlignFinder
          language={language}
          latitude={observer.latitude}
          longitude={observer.longitude}
          eyeElevM={target.eyeElevM}
          azDeg={target.azDeg}
          elDeg={target.elDeg}
          fromMs={observer.fromMs}
          onPick={onAlign}
          getSkyline={getSkyline}
        />
      )}
      {(onCalc || onGo) && (
        <View style={styles.actions}>
          {onGo && (
            <OverlayButton onPress={onGo} accessibilityLabel={L3(language, '여기로 가기: 이 점까지 눈을 부드럽게 옮기기', 'Go here: glide the eye to this point', 'ここへ行く: この点まで目をなめらかに移動')} style={styles.actionBtn}>
              <Text style={styles.actionText}>{L3(language, '여기로 가기', 'Go here', 'ここへ行く')}</Text>
            </OverlayButton>
          )}
          {onCalc && (
            <OverlayButton onPress={onCalc} accessibilityLabel={L3(language, '계산 과정 보기', 'How this is computed', '計算の過程を見る')} style={styles.actionBtn}>
              <Text style={styles.actionText}>{L3(language, '계산 과정', 'How computed', '計算の過程')}</Text>
            </OverlayButton>
          )}
        </View>
      )}
    </View>
  );
};

const sideStyles = StyleSheet.create({
  panel: {
    flex: 1,
    maxHeight: '100%',
    backgroundColor: 'rgba(11, 18, 32, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.24)',
    borderRadius: 14,
    overflow: 'hidden',
    ...(Platform.OS === 'web'
      ? ({
          backdropFilter: 'blur(18px)',
          boxShadow: '0 14px 36px rgba(0, 0, 0, 0.48)',
        } as any)
      : null),
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(148, 163, 184, 0.16)',
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  typeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  typeBadgeBuilding: {
    backgroundColor: 'rgba(56, 189, 248, 0.14)',
    borderColor: 'rgba(56, 189, 248, 0.35)',
  },
  typeBadgeTerrain: {
    backgroundColor: 'rgba(148, 163, 184, 0.14)',
    borderColor: 'rgba(148, 163, 184, 0.32)',
  },
  typeBadgeText: {
    fontFamily: mono,
    fontSize: 10,
    fontWeight: '700',
    color: '#E2E8F0',
  },
  sightBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  sightClear: {
    backgroundColor: 'rgba(52, 211, 153, 0.12)',
    borderColor: 'rgba(52, 211, 153, 0.34)',
  },
  sightHidden: {
    backgroundColor: 'rgba(248, 113, 113, 0.12)',
    borderColor: 'rgba(248, 113, 113, 0.34)',
  },
  sightBadgeText: {
    fontFamily: mono,
    fontSize: 10,
    fontWeight: '700',
  },
  title: {
    fontSize: 15,
    fontWeight: '800',
    color: '#F8FAFC',
    marginTop: 2,
  },
  coordText: {
    fontFamily: mono,
    fontSize: 11,
    color: '#94A3B8',
    fontVariant: ['tabular-nums'],
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(30, 41, 59, 0.78)',
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 14,
    gap: 16,
  },
  section: {
    gap: 8,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: '#94A3B8',
    letterSpacing: 0.5,
  },
  grid2: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  card: {
    width: '48%',
    flexGrow: 1,
    backgroundColor: 'rgba(30, 41, 59, 0.58)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.14)',
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 2,
  },
  cardLabel: {
    fontSize: 10.5,
    fontWeight: '600',
    color: '#94A3B8',
  },
  cardVal: {
    fontFamily: mono,
    fontSize: 15,
    fontWeight: '800',
    color: '#F1F5F9',
    fontVariant: ['tabular-nums'],
  },
  cardSub: {
    fontFamily: mono,
    fontSize: 10,
    color: '#64748B',
    fontVariant: ['tabular-nums'],
  },
  snapRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 2,
  },
  snapLabel: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#CBD5E1',
  },
  snapBtns: {
    flexDirection: 'row',
    gap: 6,
  },
  snapBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: 'rgba(30, 41, 59, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.18)',
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  snapBtnActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.2)',
    borderColor: '#38BDF8',
  },
  snapBtnText: {
    fontFamily: mono,
    fontSize: 11,
    fontWeight: '700',
    color: '#94A3B8',
  },
  snapBtnTextActive: {
    color: '#7DD3FC',
  },
  footer: {
    padding: 12,
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(148, 163, 184, 0.16)',
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
  },
  primaryBtn: {
    height: 36,
    borderRadius: 9,
    backgroundColor: '#38BDF8',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  primaryBtnText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  footerSubRow: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryBtn: {
    flex: 1,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(30, 41, 59, 0.8)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.2)',
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  secondaryBtnText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#CBD5E1',
  },
});

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: DARK.overlay,
    borderWidth: 0,
    borderRadius: radius.md,
    padding: 10,
    gap: 6,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, minWidth: 0, fontFamily: mono, fontSize: 11, fontWeight: '700', color: DARK.text },
  close: { width: 28, height: 28 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  cell: { width: '24%', flexGrow: 1, backgroundColor: DARK.fill, borderRadius: 0, paddingHorizontal: 6, paddingVertical: 5 },
  cellLabel: { fontFamily: mono, fontSize: 9, color: DARK.textMute },
  cellValue: { fontFamily: mono, fontSize: 13, fontWeight: '700' },
  elevLine: { width: '100%', fontFamily: mono, fontSize: 10, color: DARK.textMute },
  actions: { flexDirection: 'row', gap: 6 },
  actionBtn: { width: 'auto', flexGrow: 1, height: 36, paddingHorizontal: 10 },
  actionText: { fontFamily: mono, fontSize: 12, fontWeight: '700', color: DARK.text },
  snapRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  snapLabel: { fontFamily: mono, fontSize: 9, color: DARK.textMute },
  snapBtn: { width: 'auto', minWidth: 60, height: 28, paddingHorizontal: 8 },
  snapText: { fontFamily: mono, fontSize: 11, fontWeight: '700', color: DARK.text },
  summaryBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    backgroundColor: DARK.overlay, borderWidth: 0,
    borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8,
  },
  summaryLeft: { flex: 1, minWidth: 0, gap: 2 },
  summarySub: { fontFamily: mono, fontSize: 10, color: DARK.textDim },
  summaryActions: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  compactBtn: { width: 'auto', height: 28, paddingHorizontal: 8 },
  compactBtnText: { fontFamily: mono, fontSize: 11, fontWeight: '700', color: DARK.text },
});
