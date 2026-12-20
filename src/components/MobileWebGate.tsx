/**
 * MobileWebGate.tsx — 모바일 브라우저 접속 시 네이티브 앱 실행 또는 앱 설치로 유도하는 웹 전용 게이트.
 *
 * - 데스크탑 웹과 네이티브(Android/iOS) 앱에서는 전혀 렌더링되지 않습니다.
 * - 진입 시 `beforeglow://` 딥링크로 설치된 앱 실행을 자동 시도하고, 미설치 시 스토어 설치 화면을 안내합니다.
 * - URL의 텔레포트 쿼리(`?lat=...&lon=...` 등)는 그대로 앱 딥링크로 전달됩니다.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Image, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Download, ExternalLink } from './ui/icons';
import { L3 } from '../utils/ui/i18n';

const APP_SCHEME = 'beforeglow';
const ANDROID_PACKAGE = 'com.pplaner.forescape';
const PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`;
// iOS App Store 출시 후 URL을 채우면 iOS 설치 버튼이 자동으로 활성화됩니다.
const IOS_APP_STORE_URL: string | null = null;
const CONTINUE_WEB_KEY = 'forescape_mobile_web_continue';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const APP_ICON = require('../../assets/icon.png');

type MobileOs = 'android' | 'ios' | 'other';

function detectMobileOs(): MobileOs | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/webOS|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua)) return 'other';
  return null;
}

export function shouldShowMobileWebGate(): boolean {
  if (!detectMobileOs()) return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('web') === '1') return false;
    if (window.sessionStorage?.getItem(CONTINUE_WEB_KEY) === '1') return false;
  } catch {
    // storage 접근 불가 환경은 무시
  }
  return true;
}

function detectWebLang(): 'ko' | 'en' | 'ja' {
  if (typeof navigator === 'undefined') return 'ko';
  const raw = (navigator.language || 'ko').toLowerCase();
  if (raw.startsWith('ja')) return 'ja';
  if (raw.startsWith('en')) return 'en';
  return 'ko';
}

function buildDeepLinkParts(): { hostPath: string; schemeUrl: string; androidIntentUrl: string } {
  const search = typeof window !== 'undefined' ? window.location.search || '' : '';
  const hasTeleport = /teleport|warp|preset|lat=|loc=|place=/i.test(search);
  const hostPath = hasTeleport ? `teleport${search}` : 'open';
  const schemeUrl = `${APP_SCHEME}://${hostPath}`;
  const fallback = encodeURIComponent(PLAY_STORE_URL);
  const androidIntentUrl = `intent://${hostPath}#Intent;scheme=${APP_SCHEME};package=${ANDROID_PACKAGE};S.browser_fallback_url=${fallback};end`;
  return { hostPath, schemeUrl, androidIntentUrl };
}

export const MobileWebGate: React.FC<{ onContinueWeb: () => void }> = ({ onContinueWeb }) => {
  const os = detectMobileOs() ?? 'other';
  const lang = detectWebLang();
  const [tryingLaunch, setTryingLaunch] = useState(true);
  const [launchMissed, setLaunchMissed] = useState(false);

  const openApp = useCallback((preferIntent: boolean) => {
    if (typeof window === 'undefined') return;
    const { schemeUrl, androidIntentUrl } = buildDeepLinkParts();
    setTryingLaunch(true);
    setLaunchMissed(false);
    const targetUrl = os === 'android' && preferIntent ? androidIntentUrl : schemeUrl;
    window.location.href = targetUrl;
    window.setTimeout(() => {
      if (typeof document !== 'undefined' && !document.hidden) {
        setTryingLaunch(false);
        setLaunchMissed(true);
      }
    }, 1400);
  }, [os]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    let settled = false;
    const onHide = () => { settled = true; setTryingLaunch(false); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);

    const { schemeUrl } = buildDeepLinkParts();
    const launchTimer = window.setTimeout(() => {
      try { window.location.href = schemeUrl; } catch { /* ignore */ }
    }, 120);
    const fallbackTimer = window.setTimeout(() => {
      if (!settled && !document.hidden) {
        setTryingLaunch(false);
        setLaunchMissed(true);
      }
    }, 1500);

    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
      window.clearTimeout(launchTimer);
      window.clearTimeout(fallbackTimer);
    };
  }, []);

  const handleInstall = useCallback(() => {
    const url = os === 'ios' ? IOS_APP_STORE_URL : PLAY_STORE_URL;
    if (url && typeof window !== 'undefined') window.location.href = url;
  }, [os]);

  const handleContinueWeb = useCallback(() => {
    try { window.sessionStorage?.setItem(CONTINUE_WEB_KEY, '1'); } catch { /* ignore */ }
    onContinueWeb();
  }, [onContinueWeb]);

  const storeUrl = os === 'ios' ? IOS_APP_STORE_URL : PLAY_STORE_URL;
  const storeLabel = os === 'ios'
    ? L3(lang, 'App Store에서 설치', 'Download on App Store', 'App Storeで入手')
    : L3(lang, 'Google Play에서 설치', 'Get it on Google Play', 'Google Playで入手');

  return (
    <View style={styles.root}>
      <View style={styles.card}>
        <Image source={APP_ICON} style={styles.icon} resizeMode="cover" />
        <Text style={styles.title}>ForeScape</Text>
        <Text style={styles.subtitle}>
          {L3(
            lang,
            '모바일에서는 ForeScape 앱으로 더 부드러운 3D 하늘 시뮬레이션과 AR 카메라를 사용할 수 있습니다.',
            'For smooth 3D sky simulation and AR camera on mobile, open the ForeScape app.',
            'モバイルではForeScapeアプリでより滑らかな3D空シミュレーションとARカメラを利用できます。',
          )}
        </Text>

        <View style={styles.statusRow}>
          <View style={[styles.statusDot, tryingLaunch ? styles.statusDotTrying : styles.statusDotReady]} />
          <Text style={styles.statusText}>
            {tryingLaunch
              ? L3(lang, '설치된 ForeScape 앱을 확인하는 중…', 'Checking for ForeScape app…', 'ForeScapeアプリを確認中…')
              : launchMissed
                ? L3(lang, '앱이 열리지 않았다면 아래 버튼으로 실행하거나 설치해 주세요.', 'If the app did not open, launch or install it below.', 'アプリが開かない場合は下から起動またはインストールしてください。')
                : L3(lang, '앱으로 이동했습니다.', 'Opened in ForeScape app.', 'アプリで開きました。')}
          </Text>
        </View>

        <TouchableOpacity style={styles.primaryBtn} activeOpacity={0.82} onPress={() => openApp(true)}>
          <ExternalLink size={17} color="#0F172A" />
          <Text style={styles.primaryBtnText}>
            {L3(lang, 'ForeScape 앱 열기', 'Open ForeScape App', 'ForeScapeアプリを開く')}
          </Text>
        </TouchableOpacity>

        {storeUrl ? (
          <TouchableOpacity style={styles.secondaryBtn} activeOpacity={0.8} onPress={handleInstall}>
            <Download size={16} color="#E2E8F0" />
            <Text style={styles.secondaryBtnText}>{storeLabel}</Text>
          </TouchableOpacity>
        ) : (
          <View style={styles.comingSoonPill}>
            <Text style={styles.comingSoonText}>
              {L3(lang, 'iOS 앱은 App Store 출시 준비 중입니다', 'iOS App Store release coming soon', 'iOSアプリはApp Store公開準備中です')}
            </Text>
          </View>
        )}

        <TouchableOpacity style={styles.webLinkBtn} activeOpacity={0.7} onPress={handleContinueWeb}>
          <Text style={styles.webLinkText}>
            {L3(lang, '모바일 웹으로 계속 보기', 'Continue in mobile web', 'モバイルWebで続ける')}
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
      ? ({ backgroundImage: 'radial-gradient(circle at 50% 18%, rgba(249, 115, 22, 0.18), rgba(15, 23, 42, 0.92) 55%, #070A12 100%)' } as any)
      : null),
  },
  card: {
    width: '100%',
    maxWidth: 380,
    borderRadius: 22,
    paddingHorizontal: 24,
    paddingVertical: 28,
    alignItems: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.84)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.24)',
    ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(18px)', boxShadow: '0 20px 50px rgba(0, 0, 0, 0.55)' } as any) : null),
  },
  icon: {
    width: 72,
    height: 72,
    borderRadius: 18,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  title: { fontSize: 22, fontWeight: '800', color: '#F8FAFC', letterSpacing: 0.3, marginBottom: 8 },
  subtitle: { fontSize: 13.5, lineHeight: 20, color: '#CBD5E1', textAlign: 'center', marginBottom: 18 },
  statusRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: 'rgba(30, 41, 59, 0.7)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.16)',
    marginBottom: 16,
  },
  statusDot: { width: 7, height: 7, borderRadius: 4, flexShrink: 0 },
  statusDotTrying: { backgroundColor: '#F59E0B' },
  statusDotReady: { backgroundColor: '#38BDF8' },
  statusText: { flex: 1, fontSize: 12, lineHeight: 17, color: '#94A3B8' },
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
  primaryBtnText: { fontSize: 15, fontWeight: '800', color: '#0F172A' },
  secondaryBtn: {
    width: '100%',
    height: 44,
    borderRadius: 12,
    backgroundColor: 'rgba(30, 41, 59, 0.9)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.28)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 14,
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  secondaryBtnText: { fontSize: 14, fontWeight: '700', color: '#E2E8F0' },
  comingSoonPill: {
    width: '100%',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: 'rgba(30, 41, 59, 0.55)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.16)',
    alignItems: 'center',
    marginBottom: 14,
  },
  comingSoonText: { fontSize: 12, fontWeight: '600', color: '#94A3B8' },
  webLinkBtn: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  webLinkText: { fontSize: 12.5, fontWeight: '600', color: '#94A3B8', textDecorationLine: 'underline' },
});
