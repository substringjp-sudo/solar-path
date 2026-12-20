import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Camera } from '../ui/icons';
import { PressScale } from '../ui';
import { useCelestialStore } from '../../store/useCelestialStore';
import { L3, t } from '../../utils/ui/i18n';
import { color, type } from '../../theme/tokens';
import type { SunCameraProps } from './SunCameraShared';

export type { CameraViewMode } from './SunCameraShared';

/**
 * 데스크탑/웹 환경용 SunCamera 대체 뷰.
 * 네이티브 전용 모듈(expo-camera, @shopify/react-native-skia, astro-camera)을
 * 웹 번들에서 격리하고, 3D 시뮬레이션 화면으로 돌아갈 수 있는 안내를 제공합니다.
 */
export const SunCamera: React.FC<SunCameraProps> = ({ visible, onClose }) => {
  const language = useCelestialStore((s) => s.language);
  if (!visible) return null;

  return (
    <View style={styles.root}>
      <View style={styles.card}>
        <Camera size={48} color={color.sun} />
        <Text style={styles.title}>
          {L3(
            language,
            'AR 카메라는 모바일 앱에서 지원됩니다',
            'AR Camera is available on the mobile app',
            'ARカメラはモバイルアプリで利用できます',
          )}
        </Text>
        <Text style={styles.desc}>
          {L3(
            language,
            '웹에서는 3D 하늘 시뮬레이션과 샌드박스 모드로 시간·구도·렌즈 화각을 자유롭게 확인할 수 있습니다.',
            'On desktop web, use 3D Sky Simulation and Sandbox mode to explore time, framing, and lens views.',
            'ウェブ版では3D空シミュレーションとサンドボックスで時刻・構図・画角を確認できます。',
          )}
        </Text>
        <PressScale style={styles.btn} onPress={onClose}>
          <Text style={styles.btnText}>{t('close', language)}</Text>
        </PressScale>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 90,
    backgroundColor: 'rgba(7, 10, 18, 0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#0F172A',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    padding: 28,
    alignItems: 'center',
    gap: 14,
  },
  title: {
    ...type.title,
    color: '#F8FAFC',
    textAlign: 'center',
  },
  desc: {
    ...type.body,
    color: '#94A3B8',
    textAlign: 'center',
    lineHeight: 21,
  },
  btn: {
    marginTop: 6,
    backgroundColor: '#F97316',
    paddingHorizontal: 22,
    paddingVertical: 10,
  },
  btnText: {
    ...type.bodyStrong,
    color: '#0B1220',
  },
});
