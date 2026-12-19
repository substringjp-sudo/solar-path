/**
 * Onboarding.tsx — ForeScape 처음 실행 가이드 (6단계 주요 기능 안내).
 *
 * 처음 실행할 때(저장하는 `onboardingSeen`) 앱이 준비되는 대로 뜨고, 설정의 "안내 다시 보기"로 언제든 다시 엽니다.
 * 6장 구성:
 *  1) 3D 하늘 · 위성 · 우주 연속 이동 (핀치 줌아웃 · 길게 눌러 착륙)
 *  2) 타임라인 시간 이동 & 16일 노을 점수 · 데이터
 *  3) 샌드박스(눈높이·화각·노출) & 3D 레이어
 *  4) AR 카메라 촬영 · 상황별 모드 추천 · 장면 저장
 *  5) 홈 화면 하늘 위젯 (1×1 ~ 직사각형 일출·일몰 시각)
 *  6) 첫 실행 · 새 지역 사전 캐시 굽기 & 진행 바 안내
 */
import React, { useEffect, useState } from 'react';
import { Modal, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Line, Path, Rect, Stop } from 'react-native-svg';
import { Check } from '../ui/icons';
import { ChamferBorder } from '../glass/ChamferBorder';
import { color as DARK, dataColor, mono } from '../../theme/tokens';
import { L3 } from '../../utils/ui/i18n';

type Lang = 'ko' | 'en' | 'ja';

/** 안내 장 수 */
export const GUIDE_STEPS = 6;

export interface OnboardingProps {
  visible: boolean;
  language: Lang;
  /** 노을 알림이 켜져 있는가 */
  goodOnly: boolean;
  onToggleGoodOnly: (next: boolean) => void;
  /** 마쳤거나 건너뜀 */
  onDone: () => void;
}

interface Step {
  tag: string;
  title: string;
  sub: string;
}

const stepsOf = (lang: Lang): Step[] => [
  {
    tag: L3(lang, '3D · 위성 · 우주', '3D · SATELLITE · SPACE', '3D・衛星・宇宙'),
    title: L3(lang, '땅에서 우주까지 한 번에 탐색', 'Explore from ground to space', '地上から宇宙までシームレスに探索'),
    sub: L3(
      lang,
      '화면을 드래그해 360° 하늘·지형·구름을 둘러보고, 두 손가락으로 줌아웃하면 위성 지형과 우주 지구본까지 이어집니다. 위성·우주에서 원하는 곳을 길게 누르면 바로 착륙해 그 자리의 하늘을 볼 수 있어요.',
      'Drag to look around 360° terrain and clouds, or pinch out to ascend seamlessly to 3D satellite relief and the space globe. Long-press any spot in satellite or space view to land right there.',
      'ドラッグで360°の空・地形・雲を見渡し、ピンチアウトで3D衛星地形から宇宙グローブまで連続移動できます。衛星や宇宙で好きな場所を長押しすると、そのスポットへすぐ着陸できます。',
    ),
  },
  {
    tag: L3(lang, '타임라인 · 데이터', 'TIMELINE · DATA', 'タイムライン・データ'),
    title: L3(lang, '시간 이동 & 16일 노을 점수', 'Time scrub & 16-day glow score', 'タイムライン移動＆16日夕焼けスコア'),
    sub: L3(
      lang,
      '하단 다이얼로 날짜와 시간을 밀어 오늘과 미래의 하늘을 미리 확인하세요. 왼쪽 데이터 탭에서는 16일 노을 점수, 저·중·상층 구름, 시정, 별·달·행성 정보를 한눈에 볼 수 있습니다.',
      'Slide the bottom dial across dates and hours to preview upcoming skies. Switch to the Data tab for 16-day sunset scores, cloud layers, visibility, and moon/planet forecasts.',
      '下部ダイヤルで日付・時刻を動かして未来の空をプレビュー。左のデータタブでは16日間の夕焼けスコア、下・中・上層雲、視程、月・惑星情報をまとめて確認できます。',
    ),
  },
  {
    tag: L3(lang, '샌드박스 · 레이어', 'SANDBOX · LAYERS', 'サンドボックス・レイヤー'),
    title: L3(lang, '샌드박스 구도 설계 & 3D 레이어', 'Sandbox optics & 3D layers', 'サンドボックス構図設計＆3Dレイヤー'),
    sub: L3(
      lang,
      '하단 모드 줄을 밀어 샌드박스로 전환하면 눈높이(고도), 렌즈 화각(줌), 노출·ISO·셔터 속도를 자유롭게 실험할 수 있습니다. 상단 레이어 버튼으로 별·은하수·행성·건물·천체 궤적을 켜고 꺼 보세요.',
      'Swipe the mode strip to Sandbox to experiment with eye altitude, focal zoom, exposure, ISO, and shutter speed. Use the top Layers button to toggle stars, Milky Way, planets, buildings, and paths.',
      '下部モードバーでサンドボックスへ切り替えると、視点高度・ズーム・露出・ISO・シャッター速度を自由に調整できます。上部レイヤーから星・天の川・惑星・建物・軌道も切り替えられます。',
    ),
  },
  {
    tag: L3(lang, 'AR 카메라 · 저장', 'AR CAMERA · SAVE', 'ARカメラ・保存'),
    title: L3(lang, 'AR 궤적 가이드 촬영 & 장면 저장', 'AR guide shooting & scene bookmarks', 'AR軌道ガイド撮影＆シーン保存'),
    sub: L3(
      lang,
      '시뮬레이션에서 맞춘 구도 그대로 촬영 버튼을 누르면 AR 카메라로 태양·달 궤적 가이드에 맞춰 찍을 수 있습니다. 맑은 밤에는 별 장노출·타임랩스를 추천하며, 오른쪽 북마크로 구도를 저장해 둘 수 있어요.',
      'Tap Shoot to carry your simulated framing straight into the AR camera with live sun/moon path guides. Clear nights suggest star long exposure or timelapse, and the bookmark button saves favorite scenes.',
      'シミュレーションで決めた構図のまま撮影ボタンを押すと、ARカメラの太陽・月軌道ガイドに合わせて撮影可能。晴れた夜は星の長時間露光やタイムラプスも提案し、ブックマークで構図を保存できます。',
    ),
  },
  {
    tag: L3(lang, '홈 화면 위젯', 'HOME WIDGET', 'ホームウィジェット'),
    title: L3(lang, '홈 화면에서 바로 보는 하늘 위젯', 'Live sky dome on your home screen', 'ホーム画面で空を見るウィジェット'),
    sub: L3(
      lang,
      '안드로이드 홈 화면에 ForeScape 하늘 위젯을 추가해 보세요. 1×1 초소형 하늘 원부터 2×2 전천구, 일출·일몰·여명·박명 시각이 함께 나오는 직사각형까지 원하는 크기로 조절할 수 있습니다. 밤에는 달 위상과 별밤 모드로 자동 전환돼요.',
      'Add the ForeScape Sky widget to your Android home screen. Resize freely from a compact 1×1 sky dome to a 2×2 full dome or a wide/tall card with sunrise, sunset, dawn, and dusk times. At night it switches to moon phase and starry sky mode.',
      'Androidホーム画面にForeScape空ウィジェットを追加できます。1×1のミニ空ドームから2×2全天球、日の出・日の入り・薄明時刻付きの横長・縦長まで自由にリサイズ可能。夜は月相・星空モードへ自動切替します。',
    ),
  },
  {
    tag: L3(lang, '사전 캐시 굽기', 'PRE-BAKING CACHE', '事前ベイク・キャッシュ'),
    title: L3(lang, '첫 방문 지역은 미리 구워 저장합니다', 'First visits pre-bake local caches', '初訪問スポットは事前ベイクして保存'),
    sub: L3(
      lang,
      '앱 첫 실행이나 처음 방문하는 지역에서는 위치·날씨 정보 외에도 나중에 빠르게 볼 수 있도록 지형·건물·시간대별 구름 데이터를 미리 구워서 저장합니다. 이 과정 때문에 첫 방문에는 시간이 다소 걸릴 수 있으며, 상단 진행 바에서 상태를 실시간으로 확인할 수 있습니다. 저장 후에는 같은 지역이 훨씬 빠르게 열려요.',
      'On first launch or when visiting a new area for the first time, ForeScape pre-bakes and caches terrain, buildings, and hourly cloud data alongside location and weather. The first visit may take a bit longer—track live progress in the top bar—and future visits load much faster.',
      '初回起動や初めて訪れるスポットでは、位置・天気情報に加えて次回を高速化するための地形・建物・時間帯別の雲データを事前にベイクして保存します。初回は少し時間がかかりますが、上部のプログレスバーで進行状況を確認でき、保存後は素早く開きます。',
    ),
  },
];

export const Onboarding: React.FC<OnboardingProps> = ({ visible, language, goodOnly, onToggleGoodOnly, onDone }) => {
  const [step, setStep] = useState(0);
  useEffect(() => { if (visible) setStep(0); }, [visible]);
  const steps = stepsOf(language);
  const last = step >= GUIDE_STEPS - 1;
  const great = dataColor.qGreat;
  const next = () => { if (last) onDone(); else setStep(step + 1); };
  const prev = () => { if (step > 0) setStep(step - 1); };
  const upcoming = steps.map((s, i) => ({ s, i })).filter(({ i }) => i > step).slice(0, 2);

  return (
    <Modal visible={visible} animationType="fade" onRequestClose={onDone} statusBarTranslucent>
      <View style={styles.root}>
        <Svg style={StyleSheet.absoluteFill} width="100%" height="62%" preserveAspectRatio="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Defs>
            <LinearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#1b2a4a" />
              <Stop offset="0.5" stopColor="#3a3f6b" />
              <Stop offset="0.86" stopColor="#b8603a" />
              <Stop offset="0.96" stopColor="#f0a050" />
              <Stop offset="1" stopColor={DARK.bg} />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#sky)" />
        </Svg>
        <View style={styles.scrim} />

        <SafeAreaView style={styles.safe}>
          <View style={styles.top}>
            <View style={styles.dots} accessibilityLabel={`${step + 1} / ${GUIDE_STEPS}`}>
              {Array.from({ length: GUIDE_STEPS }, (_, i) => (
                <Pressable key={i} onPress={() => setStep(i)} hitSlop={8} accessibilityRole="button">
                  <View style={[styles.dot, i === step && styles.dotOn, i < step && styles.dotDone]} />
                </Pressable>
              ))}
            </View>
            <View style={{ flex: 1 }} />
            <Pressable onPress={onDone} accessibilityRole="button" accessibilityLabel={L3(language, '건너뛰기', 'Skip', 'スキップ')} style={styles.skip}>
              <Text style={styles.skipText}>{L3(language, '건너뛰기', 'Skip', 'スキップ')}</Text>
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
            <View style={styles.card}>
              <ChamferBorder strokeWidth={2} color={DARK.borderStrong} fill={DARK.panelRaised} />
              <View style={styles.cardHeader}>
                <Text style={styles.tag}>{steps[step].tag}</Text>
                <Text style={styles.count}>{step + 1} / {GUIDE_STEPS}</Text>
              </View>
              <Text style={styles.title}>{steps[step].title}</Text>

              {/* 1) 지상 → 위성 → 우주 줌 연속체 */}
              {step === 0 && (
                <View style={styles.example}>
                  <View style={styles.stageRow}>
                    <View style={styles.stageChip}>
                      <Text style={styles.stageChipTitle}>{L3(language, '지상 3D', 'Ground 3D', '地上 3D')}</Text>
                      <Text style={styles.stageChipSub}>{L3(language, '하늘·건물·구름', 'Sky · Bldgs', '空・建物・雲')}</Text>
                    </View>
                    <Text style={styles.stageArrow}>→</Text>
                    <View style={styles.stageChip}>
                      <Text style={styles.stageChipTitle}>{L3(language, '위성 3D', 'Satellite', '衛星 3D')}</Text>
                      <Text style={styles.stageChipSub}>{L3(language, '광역 지형', 'Relief map', '広域地形')}</Text>
                    </View>
                    <Text style={styles.stageArrow}>→</Text>
                    <View style={styles.stageChip}>
                      <Text style={styles.stageChipTitle}>{L3(language, '우주 지구본', 'Space', '宇宙')}</Text>
                      <Text style={styles.stageChipSub}>{L3(language, '등시선·오로라', 'Globe · Aurora', '等時線・オーロラ')}</Text>
                    </View>
                  </View>
                  <Text style={styles.exampleSub}>
                    {L3(language, '핀치 줌아웃으로 상승 · 원하는 지점을 길게 눌러 착륙', 'Pinch out to ascend · Long-press anywhere to land', 'ピンチアウトで上昇・好きな地点を長押しで着陸')}
                  </Text>
                </View>
              )}

              {/* 2) 타임라인 & 16일 노을 점수 */}
              {step === 1 && (
                <View style={styles.example}>
                  <View style={styles.exampleRow}>
                    <View style={styles.bars} accessibilityLabel={L3(language, '다섯 칸 중 네 칸', 'Four of five bars', '5マス中4マス')}>
                      {[0, 1, 2, 3, 4].map(i => <View key={i} style={[styles.bar, { backgroundColor: i < 4 ? great : DARK.border }]} />)}
                    </View>
                    <Text style={[styles.verdict, { color: great }]}>{L3(language, '좋음', 'Good', '良い')}</Text>
                    <Text style={styles.score}>72</Text>
                    <View style={{ flex: 1 }} />
                    <Text style={styles.exampleSubMono}>17:04</Text>
                  </View>
                  <Svg width="100%" height={42} viewBox="0 0 300 42" preserveAspectRatio="none" accessibilityLabel={L3(language, '시간대별 점수 그래프', 'Score graph by hour', '時間帯別の点数グラフ')}>
                    <Path d="M0 38 L36 36 L72 34 L108 29 L144 32 L180 24 L210 8 L234 6 L252 18 L282 32 L300 36 L300 42 L0 42 Z" fill="rgba(249,115,22,0.22)" />
                    <Path d="M0 38 L36 36 L72 34 L108 29 L144 32 L180 24 L210 8 L234 6 L252 18 L282 32 L300 36" fill="none" stroke="#F97316" strokeWidth={1.5} />
                    <Line x1="210" y1="0" x2="210" y2="42" stroke={DARK.accent} strokeWidth={2} />
                  </Svg>
                  <Text style={styles.exampleSub}>
                    {L3(language, '그래프가 높을수록 붉은 노을 가능성 ↑ · 데이터 탭에서 16일 예보', 'Higher peaks mean better glow · 16-day forecast in Data tab', '山が高いほど夕焼け期待度↑・データタブで16日予報')}
                  </Text>
                </View>
              )}

              {/* 3) 샌드박스 & 3D 레이어 */}
              {step === 2 && (
                <View style={styles.example}>
                  <View style={styles.chipGrid}>
                    {[
                      L3(language, '눈높이 120m', 'Alt 120m', '高度 120m'),
                      L3(language, '줌 2.5×', 'Zoom 2.5×', 'ズーム 2.5×'),
                      L3(language, 'EV -0.7', 'EV -0.7', 'EV -0.7'),
                      L3(language, '별 · 은하수', 'Stars · Milky', '星・天の川'),
                      L3(language, '3D 건물', '3D Bldgs', '3D建物'),
                      L3(language, '태양·달 궤적', 'Sun/Moon path', '太陽・月軌道'),
                    ].map((txt) => (
                      <View key={txt} style={styles.miniChip}>
                        <Text style={styles.miniChipText}>{txt}</Text>
                      </View>
                    ))}
                  </View>
                  <Text style={styles.exampleSub}>
                    {L3(language, '하단 모드 줄을 밀어 샌드박스 진입 · 상단 슬라이더로 레이어 제어', 'Swipe mode strip to Sandbox · Toggle layers from top bar', '下部モードバーでサンドボックスへ・上部ボタンでレイヤー切替')}
                  </Text>
                </View>
              )}

              {/* 4) AR 카메라 촬영 & 장면 저장 */}
              {step === 3 && (
                <View style={styles.example}>
                  <View style={styles.shootRow}>
                    <View style={styles.shootPill}>
                      <Text style={styles.shootHint}>{L3(language, 'AR 궤적 가이드', 'AR Path Guide', 'AR 軌道ガイド')}</Text>
                    </View>
                    <View style={styles.shootBtn}><Text style={styles.shootBtnText}>{L3(language, '촬영', 'Shoot', '撮影')}</Text></View>
                    <View style={styles.shootPill}>
                      <Text style={[styles.shootHint, { color: DARK.moon }]}>{L3(language, '별 장노출 · 북마크', 'Astro · Bookmark', '星露光・保存')}</Text>
                    </View>
                  </View>
                  <Text style={styles.exampleSub}>
                    {L3(language, '시뮬레이션 구도 → AR 카메라 즉시 연동 · 오른쪽 북마크로 장면 저장', 'Simulated framing syncs to AR camera · Save scenes with bookmark', 'シミュレーション構図をARカメラへ連携・ブックマークで構図保存')}
                  </Text>
                </View>
              )}

              {/* 5) 홈 화면 하늘 위젯 */}
              {step === 4 && (
                <View style={styles.example}>
                  <View style={styles.widgetPreviewRow}>
                    <Svg width={66} height={66} viewBox="0 0 66 66">
                      <Rect x="1" y="1" width="64" height="64" fill="#EFF6FF" stroke="#94A3B8" strokeWidth="1.5" />
                      <Circle cx="33" cy="33" r="22" fill="#3B82F6" stroke="#1E3A5F" strokeWidth="1.5" />
                      <Circle cx="33" cy="33" r="10" fill="#1D4ED8" />
                      <Path d="M15 39 Q33 21 51 39" fill="none" stroke="#F59E0B" strokeWidth="1.5" strokeDasharray="2 2" />
                      <Circle cx="42" cy="30" r="3.5" fill="#FBBF24" stroke="#0F172A" strokeWidth="1" />
                    </Svg>
                    <View style={styles.widgetInfoCol}>
                      <Text style={styles.widgetInfoTitle}>{L3(language, 'ForeScape 하늘 위젯', 'ForeScape Sky Widget', 'ForeScape 空ウィジェット')}</Text>
                      <Text style={styles.widgetInfoLine}>{L3(language, '1×1 미니 천구 · 2×2 전천구', '1×1 mini · 2×2 full sky dome', '1×1 ミニ · 2×2 全天球')}</Text>
                      <Text style={styles.widgetInfoLine}>{L3(language, '직사각형: 일출·일몰·여명·박명', 'Wide/Tall: Sunrise & sunset times', '横長・縦長：日の出・日の入り時刻')}</Text>
                      <Text style={[styles.widgetInfoLine, { color: DARK.moon }]}>{L3(language, '야간 자동 달 위상·별밤 전환', 'Auto moon phase & stars at night', '夜間は月相・星空モード自動切替')}</Text>
                    </View>
                  </View>
                </View>
              )}

              {/* 6) 첫 방문 지역 사전 캐시 굽기 */}
              {step === 5 && (
                <View style={styles.example}>
                  <View style={styles.bakeRow}>
                    <Text style={styles.bakeLabel}>
                      {L3(language, '지형 · 건물 · 시간대별 하늘 캐시 생성', 'Baking terrain · buildings · hourly sky', '地形・建物・時間帯別の空キャッシュ作成')}
                    </Text>
                    <Text style={styles.bakePct}>68%</Text>
                  </View>
                  <View style={styles.bakeDots}>
                    {Array.from({ length: 16 }, (_, i) => (
                      <View key={i} style={[styles.bakeDot, i < 11 && styles.bakeDotOn]} />
                    ))}
                  </View>
                  <Text style={styles.exampleSub}>
                    {L3(language, '상단 진행 바에서 준비 상태를 실시간으로 확인할 수 있어요.', 'Track live progress in the top bar while caching.', '上部のプログレスバーで進行状況をリアルタイム確認できます。')}
                  </Text>
                </View>
              )}

              <Text style={styles.text}>{steps[step].sub}</Text>
            </View>

            {upcoming.length > 0 && (
              <View style={styles.nextBox}>
                <Text style={styles.nextLabel}>{L3(language, '다음 카드 (탭해서 이동)', 'UP NEXT (TAP TO JUMP)', '次のカード（タップで移動）')}</Text>
                <View style={styles.nextGrid}>
                  {upcoming.map(({ s, i }) => (
                    <Pressable key={i} onPress={() => setStep(i)} style={styles.nextCard} accessibilityRole="button">
                      <ChamferBorder strokeWidth={1.5} color={DARK.borderStrong} fill={DARK.panelRaised} />
                      <Text style={styles.nextCount}>{i + 1} / {GUIDE_STEPS}</Text>
                      <Text style={styles.nextTitle} numberOfLines={2}>{s.title}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}
          </ScrollView>

          <View style={styles.bottom}>
            <Pressable
              onPress={() => onToggleGoodOnly(!goodOnly)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: goodOnly }}
              accessibilityLabel={L3(language, '노을 알림', 'Sunset alert', '夕焼け通知')}
              style={styles.checkRow}
            >
              <View style={[styles.box, goodOnly && styles.boxOn]}>{goodOnly && <Check size={14} color={DARK.onAccent} />}</View>
              <Text style={styles.checkText}>{L3(language, '노을 알림', 'Sunset alert', '夕焼け通知')}</Text>
            </Pressable>
            <View style={styles.ctaRow}>
              {step > 0 && (
                <Pressable onPress={prev} accessibilityRole="button" accessibilityLabel={L3(language, '이전', 'Back', '戻る')} style={styles.prevBtn}>
                  <ChamferBorder strokeWidth={2} color={DARK.borderStrong} fill={DARK.panelRaised} />
                  <Text style={styles.prevBtnText}>{L3(language, '이전', 'Back', '戻る')}</Text>
                </Pressable>
              )}
              <Pressable onPress={next} accessibilityRole="button" accessibilityLabel={last ? L3(language, '시작하기', 'Get started', 'はじめる') : L3(language, '다음', 'Next', '次へ')} style={styles.cta}>
                <ChamferBorder strokeWidth={2} color={DARK.onAccent} fill={DARK.accent} />
                <Text style={styles.ctaText}>{last ? L3(language, '시작하기', 'Get started', 'はじめる') : L3(language, '다음', 'Next', '次へ')}</Text>
              </Pressable>
            </View>
          </View>
        </SafeAreaView>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(3,5,10,0.68)' },
  safe: { flex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingTop: 16 },
  dots: { flexDirection: 'row', gap: 5, alignItems: 'center' },
  dot: { width: 8, height: 4, borderRadius: 0, backgroundColor: DARK.borderStrong },
  dotDone: { backgroundColor: 'rgba(249,115,22,0.45)' },
  dotOn: { width: 22, backgroundColor: DARK.accent },
  skip: { minHeight: 44, paddingHorizontal: 6, justifyContent: 'center' },
  skipText: { fontSize: 13, color: DARK.textDim },
  body: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 16, gap: 14 },
  card: { backgroundColor: 'transparent', padding: 20, gap: 12 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tag: { fontFamily: mono, fontSize: 10, fontWeight: '700', letterSpacing: 0.8, color: DARK.accent },
  count: { fontFamily: mono, fontSize: 11, color: DARK.textMute },
  title: { fontSize: 20, fontWeight: '800', color: DARK.text, lineHeight: 26 },
  example: { backgroundColor: DARK.panel, padding: 12, gap: 8, borderWidth: 1, borderColor: DARK.border },
  exampleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  bars: { flexDirection: 'row', gap: 3 },
  bar: { width: 10, height: 15, borderRadius: 0 },
  verdict: { fontSize: 15, fontWeight: '800' },
  score: { fontFamily: mono, fontSize: 15, fontWeight: '700', color: DARK.text },
  exampleSub: { fontSize: 11.5, color: DARK.textDim, lineHeight: 17 },
  exampleSubMono: { fontFamily: mono, fontSize: 12, fontWeight: '700', color: DARK.textDim },
  text: { fontSize: 13, color: DARK.textDim, lineHeight: 20 },
  stageRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 4 },
  stageChip: { flex: 1, backgroundColor: DARK.panelRaised, borderWidth: 1, borderColor: DARK.borderStrong, paddingVertical: 8, paddingHorizontal: 6, alignItems: 'center', gap: 2 },
  stageChipTitle: { fontSize: 11.5, fontWeight: '800', color: DARK.text },
  stageChipSub: { fontSize: 9.5, color: DARK.textDim },
  stageArrow: { fontFamily: mono, fontSize: 12, fontWeight: '800', color: DARK.accent },
  chipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  miniChip: { backgroundColor: DARK.panelRaised, borderWidth: 1, borderColor: DARK.borderStrong, paddingHorizontal: 8, paddingVertical: 4 },
  miniChipText: { fontFamily: mono, fontSize: 10.5, fontWeight: '700', color: DARK.text },
  shootRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  shootPill: { flex: 1, alignItems: 'center' },
  shootHint: { fontSize: 11, fontWeight: '700', color: DARK.textDim, textAlign: 'center' },
  shootBtn: { minHeight: 34, paddingHorizontal: 16, backgroundColor: DARK.accent, alignItems: 'center', justifyContent: 'center' },
  shootBtnText: { fontSize: 13, fontWeight: '800', color: DARK.onAccent },
  widgetPreviewRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  widgetInfoCol: { flex: 1, gap: 3 },
  widgetInfoTitle: { fontSize: 12.5, fontWeight: '800', color: DARK.text },
  widgetInfoLine: { fontSize: 11, color: DARK.textDim, lineHeight: 15 },
  bakeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  bakeLabel: { fontSize: 12, fontWeight: '700', color: DARK.text, flex: 1 },
  bakePct: { fontFamily: mono, fontSize: 12, fontWeight: '700', color: DARK.success },
  bakeDots: { flexDirection: 'row', gap: 3, marginVertical: 2 },
  bakeDot: { flex: 1, height: 6, backgroundColor: DARK.border },
  bakeDotOn: { backgroundColor: DARK.success },
  nextBox: { gap: 6 },
  nextLabel: { fontFamily: mono, fontSize: 9.5, letterSpacing: 0.8, color: DARK.textDim },
  nextGrid: { flexDirection: 'row', gap: 8 },
  nextCard: { flex: 1, minWidth: 0, backgroundColor: 'transparent', padding: 10, gap: 4 },
  nextCount: { fontFamily: mono, fontSize: 10.5, color: DARK.textMute },
  nextTitle: { fontSize: 12.5, fontWeight: '700', color: DARK.text, lineHeight: 17 },
  bottom: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 20, gap: 10 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 38 },
  box: { width: 18, height: 18, borderRadius: 0, borderWidth: 1.5, borderColor: DARK.text, alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: DARK.accent, borderColor: DARK.accent },
  checkText: { fontSize: 13, color: DARK.text },
  ctaRow: { flexDirection: 'row', gap: 10 },
  prevBtn: { width: 88, minHeight: 48, backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  prevBtnText: { fontSize: 15, fontWeight: '700', color: DARK.text },
  cta: { flex: 1, minHeight: 48, backgroundColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  ctaText: { fontSize: 16, fontWeight: '800', color: DARK.onAccent },
});
