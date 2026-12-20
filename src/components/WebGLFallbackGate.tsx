/**
 * WebGLFallbackGate.tsx — 웹 브라우저에서 WebGL을 사용할 수 없을 때 표시하는 전용 안내 화면.
 *
 * - 네이티브(Android/iOS) 앱에서는 `isWebGLAvailable()`가 항상 true를 반환하므로 전혀 영향을 주지 않습니다.
 * - `expo-gl` 마운트 전에 WebGL 컨텍스트 생성 가능 여부를 먼저 확인해 크래시/날것 경고를 막고,
 *   브라우저별 그래픽 가속 활성화 방법을 안내합니다.
 */
import React, { useCallback } from 'react';
import { Image, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Download, RefreshCw } from './ui/icons';
import { L3 } from '../utils/ui/i18n';

const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.pplaner.forescape';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const APP_ICON = require('../../assets/icon.png');

export function isWebGLAvailable(): boolean {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return true;
  try {
    const canvas = document.createElement('canvas');
    const ctx =
      canvas.getContext('webgl2') ||
      canvas.getContext('webgl') ||
      canvas.getContext('experimental-webgl');
    if (!ctx) return false;
    try {
      (ctx as WebGLRenderingContext).getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      // ignore
    }
    return true;
  } catch {
    return false;
  }
}

function detectWebLang(): 'ko' | 'en' | 'ja' {
  if (typeof navigator === 'undefined') return 'ko';
  const raw = (navigator.language || 'ko').toLowerCase();
  if (raw.startsWith('ja')) return 'ja';
  if (raw.startsWith('en')) return 'en';
  return 'ko';
}

type BrowserKind = 'edge' | 'chrome' | 'firefox' | 'safari' | 'other';

function detectBrowser(): BrowserKind {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  if (/Edg\//i.test(ua)) return 'edge';
  if (/Firefox\//i.test(ua)) return 'firefox';
  if (/Chrome\//i.test(ua) || /CriOS/i.test(ua)) return 'chrome';
  if (/Safari\//i.test(ua)) return 'safari';
  return 'other';
}

function getGuideSteps(browser: BrowserKind, lang: 'ko' | 'en' | 'ja'): string[] {
  if (browser === 'edge') {
    return [
      L3(lang, '주소창에 edge://settings/system 입력', 'Open edge://settings/system in the address bar', 'アドレスバーに edge://settings/system を入力'),
      L3(lang, '「사용 가능한 경우 그래픽 가속 사용」 항목 켜기', 'Turn on "Use graphics acceleration when available"', '「使用可能な場合はグラフィック アクセラレーションを使用する」をオン'),
      L3(lang, '브라우저를 완전히 종료한 뒤 다시 열어 새로고침', 'Restart Edge completely and reload this page', 'Edgeを完全に再起動してこのページを再読み込み'),
    ];
  }
  if (browser === 'firefox') {
    return [
      L3(lang, '설정 → 일반 → 성능 메뉴로 이동', 'Open Settings → General → Performance', '設定 → 一般 → パフォーマンスを開く'),
      L3(lang, '「권장 성능 설정 사용」 또는 「하드웨어 가속 사용」 켜기', 'Enable "Use recommended performance settings" or hardware acceleration', '「推奨のパフォーマンス設定を使用する」またはハードウェアアクセラレーションをオン'),
      L3(lang, 'Firefox를 재시작한 뒤 다시 접속', 'Restart Firefox and reload this page', 'Firefoxを再起動して再読み込み'),
    ];
  }
  return [
    L3(lang, '주소창에 chrome://settings/system 입력', 'Open chrome://settings/system in the address bar', 'アドレスバーに chrome://settings/system を入力'),
    L3(lang, '「가능한 경우 그래픽 가속 사용」 항목 켜기', 'Turn on "Use graphics acceleration when available"', '「グラフィック アクセラレーションが使用可能な場合は使用する」をオン'),
    L3(lang, '브라우저를 완전히 종료한 뒤 다시 열어 새로고침', 'Restart your browser completely and reload this page', 'ブラウザを完全に再起動してこのページを再読み込み'),
  ];
}

export const WebGLFallbackGate: React.FC = () => {
  const lang = detectWebLang();
  const browser = detectBrowser();
  const steps = getGuideSteps(browser, lang);

  const handleReload = useCallback(() => {
    if (typeof window !== 'undefined') window.location.reload();
  }, []);

  const handleOpenStore = useCallback(() => {
    if (typeof window !== 'undefined') window.open(PLAY_STORE_URL, '_blank', 'noopener,noreferrer');
  }, []);

  return (
    <View style={styles.root}>
      <View style={styles.card}>
        <Image source={APP_ICON} style={styles.icon} resizeMode="cover" />
        <Text style={styles.badge}>WebGL</Text>
        <Text style={styles.title}>
          {L3(
            lang,
            '브라우저에서 3D 그래픽(WebGL)을 사용할 수 없습니다',
            '3D Graphics (WebGL) is unavailable in this browser',
            'このブラウザでは3Dグラフィック(WebGL)を利用できません',
          )}
        </Text>
        <Text style={styles.subtitle}>
          {L3(
            lang,
            'ForeScape의 실시간 3D 하늘·구름·지형 시뮬레이션을 보려면 브라우저의 그래픽 가속(WebGL)이 켜져 있어야 합니다.',
            'ForeScape requires browser graphics acceleration (WebGL) to render the real-time 3D sky, clouds, and terrain.',
            'ForeScapeのリアルタイム3D空・雲・地形シミュレーションにはブラウザのグラフィックアクセラレーション(WebGL)が必要です。',
          )}
        </Text>

        <View style={styles.stepsBox}>
          <Text style={styles.stepsTitle}>
            {L3(lang, '해결 방법', 'How to enable', '有効化の手順')}
          </Text>
          {steps.map((step, idx) => (
            <View key={idx} style={styles.stepRow}>
              <Text style={styles.stepNum}>{idx + 1}.</Text>
              <Text style={styles.stepText}>{step}</Text>
            </View>
          ))}
          <Text style={styles.hintText}>
            {L3(
              lang,
              '원격 데스크톱(RDP)·가상머신 환경이거나 그래픽 드라이버가 미설치된 PC에서는 WebGL이 제한될 수 있습니다.',
              'WebGL may also be disabled in Remote Desktop (RDP), virtual machines, or PCs without GPU drivers.',
              'リモートデスクトップ(RDP)・仮想マシン環境やGPUドライバ未導入のPCではWebGLが制限される場合があります。',
            )}
          </Text>
        </View>

        <TouchableOpacity style={styles.primaryBtn} activeOpacity={0.82} onPress={handleReload}>
          <RefreshCw size={16} color="#0F172A" />
          <Text style={styles.primaryBtnText}>
            {L3(lang, '다시 확인 (새로고침)', 'Retry (Reload)', '再確認 (再読み込み)')}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.secondaryBtn} activeOpacity={0.8} onPress={handleOpenStore}>
          <Download size={15} color="#CBD5E1" />
          <Text style={styles.secondaryBtnText}>
            {L3(lang, '모바일 앱 (Google Play) 보기', 'View Mobile App (Google Play)', 'モバイルアプリ (Google Play)')}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#070A12',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingVertical: 28,
    ...(Platform.OS === 'web'
      ? ({ backgroundImage: 'radial-gradient(circle at 50% 18%, rgba(56, 189, 248, 0.14), rgba(15, 23, 42, 0.94) 55%, #070A12 100%)' } as any)
      : null),
  },
  card: {
    width: '100%',
    maxWidth: 440,
    borderRadius: 22,
    paddingHorizontal: 26,
    paddingVertical: 28,
    alignItems: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.86)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.24)',
    ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(18px)', boxShadow: '0 20px 50px rgba(0, 0, 0, 0.55)' } as any) : null),
  },
  icon: {
    width: 60,
    height: 60,
    borderRadius: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  badge: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
    color: '#F59E0B',
    backgroundColor: 'rgba(245, 158, 11, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.35)',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    marginBottom: 10,
    overflow: 'hidden',
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    color: '#F8FAFC',
    textAlign: 'center',
    lineHeight: 25,
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 20,
    color: '#CBD5E1',
    textAlign: 'center',
    marginBottom: 18,
  },
  stepsBox: {
    width: '100%',
    borderRadius: 14,
    padding: 15,
    backgroundColor: 'rgba(30, 41, 59, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.18)',
    marginBottom: 18,
  },
  stepsTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: '#94A3B8',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: 10,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 7,
  },
  stepNum: {
    width: 18,
    fontSize: 13,
    fontWeight: '700',
    color: '#38BDF8',
    lineHeight: 19,
  },
  stepText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    color: '#E2E8F0',
  },
  hintText: {
    fontSize: 11.5,
    lineHeight: 17,
    color: '#94A3B8',
    marginTop: 6,
  },
  primaryBtn: {
    width: '100%',
    height: 46,
    borderRadius: 12,
    backgroundColor: '#38BDF8',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 10,
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  primaryBtnText: { fontSize: 14.5, fontWeight: '800', color: '#0F172A' },
  secondaryBtn: {
    width: '100%',
    height: 42,
    borderRadius: 12,
    backgroundColor: 'rgba(30, 41, 59, 0.85)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  secondaryBtnText: { fontSize: 13.5, fontWeight: '700', color: '#CBD5E1' },
});
