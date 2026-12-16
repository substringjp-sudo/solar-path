/**
 * StartupLastFrameOverlay.tsx — 마지막 3D 프레임 스냅샷을 0.2초 만에 띄우는 경량 시작 오버레이.
 *
 * 캐시된 마지막 프레임이 있을 때 정적 사진 스플래시 대신 실제 직전 하늘 화면을 전체화면으로 표시하고,
 * 하단에 최소한의 진행 배지만 띄운 뒤 실시간 볼륨 씬이 준비되는 즉시 교차 페이드합니다.
 */
import React, { useEffect, useState } from 'react';
import { Animated, Image, SafeAreaView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { loadLastFrameSnapshot } from '../utils/cache/lastFrameCache';
import { LAYER } from '../theme/layers';

export function useStartupLastFrameUri(): string | null {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => { loadLastFrameSnapshot().then(s => { if (s) setUri(s.uri); }); }, []);
  return uri;
}

export interface StartupLastFrameOverlayProps {
  uri: string;
  opacity: Animated.Value;
  progressVal: Animated.Value;
  statusLabel: string;
  pointerEvents: 'auto' | 'none';
}

export function StartupLastFrameOverlay({
  uri,
  opacity,
  progressVal,
  statusLabel,
  pointerEvents,
}: StartupLastFrameOverlayProps) {
  return (
    <Animated.View
      style={[styles.root, { opacity }]}
      pointerEvents={pointerEvents}
    >
      <StatusBar translucent backgroundColor="transparent" barStyle="light-content" />
      <Image
        source={{ uri }}
        style={StyleSheet.absoluteFillObject}
        resizeMode="cover"
        fadeDuration={0}
      />
      <SafeAreaView style={styles.footerWrap} pointerEvents="none">
        <View style={styles.pill}>
          <View style={styles.barBg}>
            <Animated.View
              style={[
                styles.barFill,
                {
                  width: progressVal.interpolate({
                    inputRange: [0, 1],
                    outputRange: ['0%', '100%'],
                  }),
                },
              ]}
            />
          </View>
          <Text style={styles.label} numberOfLines={1}>{statusLabel}</Text>
        </View>
      </SafeAreaView>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    zIndex: LAYER.startup,
    backgroundColor: '#000000',
  },
  footerWrap: {
    flex: 1,
    justifyContent: 'flex-end',
    alignItems: 'center',
    paddingBottom: 56,
    paddingHorizontal: 32,
  },
  pill: {
    width: '100%',
    maxWidth: 260,
    backgroundColor: 'rgba(9, 13, 24, 0.72)',
    borderRadius: 0,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    paddingVertical: 10,
    paddingHorizontal: 14,
    alignItems: 'center',
  },
  barBg: {
    width: '100%',
    height: 3,
    borderRadius: 0,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    backgroundColor: '#38BDF8',
    borderRadius: 0,
  },
  label: {
    color: 'rgba(241, 245, 249, 0.85)',
    fontSize: 11,
    fontWeight: '600',
    marginTop: 7,
    letterSpacing: 0.3,
  },
});
