/**
 * StageDataSwitch.tsx — LearnScreen 상단 3단계(지상 하늘 · 위성 지도 · 우주) 전환 칩과 비지상 뷰 래퍼.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { L3, type Language } from '../../utils/ui/i18n';
import { radius } from '../../theme/tokens';
import { makeStyles, useThemeColors } from '../../theme/useTheme';
import { PressScale } from '../ui';
import { ChamferBorder } from '../glass/ChamferBorder';
import { useCelestialStore } from '../../store/useCelestialStore';
import type { ViewStage } from '../../utils/scene/stageDialConfig';
import { SatelliteDataView } from './SatelliteDataView';
import { SpaceDataView } from './SpaceDataView';

export const StageDataBar: React.FC<{
  language: Language;
  dataStage: ViewStage;
  onSelect: (s: ViewStage) => void;
}> = ({ language, dataStage, onSelect }) => {
  const color = useThemeColors();
  const styles = useStyles();
  const tabs: ReadonlyArray<readonly [ViewStage, string]> = [
    ['ground', L3(language, '지상 하늘', 'Ground Sky', '地上の空')],
    ['satellite', L3(language, '위성 지도', 'Satellite Map', '衛星地図')],
    ['space', L3(language, '우주', 'Space', '宇宙')],
  ];
  return (
    <View style={styles.stageBar}>
      {tabs.map(([stageId, label]) => {
        const active = dataStage === stageId;
        return (
          <PressScale
            key={stageId}
            style={styles.stagePill}
            onPress={() => onSelect(stageId)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
          >
            <ChamferBorder
              cut={4}
              strokeWidth={1.5}
              color={active ? color.onAccent : color.borderStrong}
              fill={active ? color.accent : color.panel}
            />
            <Text style={[styles.stagePillText, active && { color: color.bg, fontWeight: '800' }]}>{label}</Text>
          </PressScale>
        );
      })}
    </View>
  );
};

export const NonGroundDataView: React.FC<{
  stage: 'satellite' | 'space';
  language: Language;
  lat: number;
  lon: number;
  date: Date;
  tzHours: number;
}> = ({ stage, language, lat, lon, date, tzHours }) => {
  const telemetry = useCelestialStore((s) => s.stageTelemetry);
  const auroraInfo = useCelestialStore((s) => s.auroraInfo);
  const globalCloudLayerOn = useCelestialStore((s) => s.spaceLayers.globalCloud);
  if (stage === 'satellite') {
    return (
      <SatelliteDataView
        language={language}
        telemetry={telemetry}
        fallbackLat={lat}
        fallbackLon={lon}
        date={date}
        tzHours={tzHours}
      />
    );
  }
  return (
    <SpaceDataView
      language={language}
      telemetry={telemetry}
      lat={lat}
      lon={lon}
      date={date}
      tzHours={tzHours}
      auroraInfo={auroraInfo}
      globalCloudLayerOn={globalCloudLayerOn}
    />
  );
};

const useStyles = makeStyles((color) => ({
  stageBar: { flexDirection: 'row', gap: 6, marginTop: 4 },
  stagePill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 0,
    backgroundColor: 'transparent',
  },
  stagePillText: { fontSize: 12, fontWeight: '600', color: color.textDim },
}));
