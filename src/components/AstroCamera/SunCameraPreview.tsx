/**
 * SunCameraPreview.tsx — SunCamera 화면 조각: 촬영 뒤 미리보기 · 평가 화면.
 *
 * SunCamera.tsx 의 JSX 에서 **그대로** 옮긴 조각 컴포넌트(2026-12-09 분해). 값은 `k`(JK) 하나로 받습니다. 렌더 고정 시험: tools/audit/golden-sun-camera.js.
 */
import { View, Text, ActivityIndicator, ScrollView } from 'react-native';
import { Sun, Check, RefreshCw, Star, QrCode } from 'lucide-react-native';
import { styles } from './SunCamera.styles';
import { SimReportQR } from '../SkyScreen/SimReportQR';
import { useCelestialStore } from '../../store/useCelestialStore';
import { t, translateSunsetDesc, L3 } from '../../utils/ui/i18n';
import { PressScale } from '../ui';
import { color } from '../../theme/tokens';
import { ResultCompare } from '../ResultCompare';
import { forecastLine } from '../../utils/photo/resultCompare';
import { ZoneSystemBar } from './ViewfinderOpticsOverlay';
import { QR_RESULT_SIZE_PT } from './SunCameraShared';
import type { JK } from './SunCameraViewTypes';

export function SunCameraPreview({ k }: { k: JK & { previewUri: string } }) {
  const { language, simPreviewUri, previewUri, capturedSunXY, capturedWeatherInfo, capturedSimSample, currentTime, onClose, simNotReady, simPreviewError, simBufferMean, capturedZoneHist, capturedQrData, setLandscapeScore, landscapeScore, setWeatherScore, weatherScore, setPreviewUri, setSimPreviewUri, setCapturedQrData, setCapturedZoneHist, isUploading, handleUpload } = k;
  return (
    <View style={{ flex: 1, backgroundColor: color.bg }}>
            <ScrollView 
              contentContainerStyle={styles.previewScrollContent} 
              showsVerticalScrollIndicator={false}
            >
              <Text style={styles.previewTitle}>{t('recordSunset', language)}</Text>
              
              {/* 이미지 비교 영역: 크게 비교하기(반씩 · 겹침 · 위아래) + 차이 짚기 + 그때 예보 한 줄 (계획 8.7, 목업 5).
                  ⚠ 칸을 **조용히 지우지 않습니다.** 예전에는 simPreviewUri 가 없으면 이 칸을 통째로 안 그려서, 화면에서는 아무 설명 없이
                  시뮬레이터 썸네일만 사라졌습니다. 이제 자리를 지키고 왜 없는지 적습니다. */}
              <View style={{ position: 'relative' }}>
              <ResultCompare
                language={language}
                photoUri={previewUri}
                simUri={simPreviewUri}
                sunXY={capturedSunXY}
                forecast={forecastLine(
                  capturedWeatherInfo ? translateSunsetDesc(capturedWeatherInfo.description, language) : '',
                  capturedSimSample ? capturedSimSample.sunAltitude : NaN,
                  capturedSimSample ? capturedSimSample.sunAzimuth : NaN,
                  language,
                )}
                onOpenCalc={() => {
                  useCelestialStore.getState().requestOpenLearn({
                    section: 'why',
                    topic: 'score',
                    at: currentTime.getTime(),
                  });
                  onClose();
                }}
                missing={(
                  <View style={styles.compareImageMissing}>
                    <Text style={styles.compareImageMissingText}>
                      {simNotReady
                        ? L3(language, '3D 준비 중', '3D not ready', '3D準備中')
                        : L3(language, '3D 스냅샷을 못 찍었습니다', '3D snapshot unavailable', '3Dスナップショットを取得できませんでした')}
                    </Text>
                    {simPreviewError ? (
                      <Text style={styles.compareImageMissingReason} numberOfLines={3}>
                        {simPreviewError}
                      </Text>
                    ) : null}
                  </View>
                )}
              />
              {/* ⚠ 썸네일이 검게 나올 때를 가르는 단서. 스냅샷 직전 GL 버퍼의 가운데 밝기입니다 — 0 에 가까우면 그린 것 자체가 검은 것이고,
                  0 이 아닌데 그림이 검으면 스냅샷 경로가 잃는 것입니다. 원인을 못 박으면 지웁니다. */}
              {simBufferMean >= 0 && (
                <View style={styles.simBufBadge} pointerEvents="none">
                  <Text style={styles.simBufBadgeText}>GL {simBufferMean.toFixed(0)}</Text>
                </View>
              )}
              </View>

              {capturedZoneHist && (
                <ZoneSystemBar histogram={capturedZoneHist} language={language} />
              )}

              {/* 날씨 정보 QR 리포트 카드 */}
              {capturedQrData && (
                <View style={styles.weatherQrCard}>
                  <View style={styles.weatherQrHeader}>
                    <QrCode size={15} color={color.accent} />
                    <Text style={styles.weatherQrTitle}>
                      {L3(language, '기상 분석 리포트 QR', 'Weather report QR', '気象レポートQR')}
                    </Text>
                  </View>
                  <View style={styles.weatherQrBody}>
                    <View style={styles.qrPlateWrapper}>
                      <SimReportQR data={capturedQrData} size={QR_RESULT_SIZE_PT} />
                    </View>
                    <View style={styles.weatherQrMetaList}>
                      <View style={styles.metaRow}>
                        <Text style={styles.metaLabel}>{L3(language, '기상 상태', 'Sky', '空の状態')}</Text>
                        <Text style={styles.metaValue}>
                          {capturedWeatherInfo ? translateSunsetDesc(capturedWeatherInfo.description, language) : 'Clear'}
                        </Text>
                      </View>
                      <View style={styles.metaRow}>
                        <Text style={styles.metaLabel}>{L3(language, '습도 / 초미세먼지', 'Hum / PM2.5', '湿度 / PM2.5')}</Text>
                        <Text style={styles.metaValue}>
                          {capturedWeatherInfo?.humidity ?? 50}% · {capturedWeatherInfo?.pm25 != null ? `${capturedWeatherInfo.pm25}㎍` : '—'}
                        </Text>
                      </View>
                      <View style={styles.metaRow}>
                        <Text style={styles.metaLabel}>{L3(language, '태양 고도 / 방위', 'Sun Alt / Az', '太陽高度 / 方位')}</Text>
                        <Text style={styles.metaValue}>
                          {capturedSimSample ? `${Math.round(capturedSimSample.sunAltitude)}° / ${Math.round(capturedSimSample.sunAzimuth)}°` : '-'}
                        </Text>
                      </View>
                      <Text style={styles.qrExplanationText}>
                        {L3(language,
                          'QR 코드로 촬영 당시의 관측 기상과 3D 물리 파라미터를 그대로 복원할 수 있습니다.',
                          'Scan the QR to restore the exact weather input and solar angles.',
                          'QRコードで撮影時の気象と3Dの物理パラメータをそのまま復元できます。')}
                      </Text>
                    </View>
                  </View>
                </View>
              )}
  
              {/* 별점 평가 카드 */}
              <View style={styles.scoreCard}>
                <View style={styles.scoreRow}>
                  <Text style={styles.scoreLabel}>{t('landscapeScoreLabel', language)}</Text>
                  <View style={styles.starsContainer}>
                    {[1, 2, 3, 4, 5].map((num) => (
                      <PressScale key={num} onPress={() => setLandscapeScore(num)}>
                        <Star
                          size={28}
                          color={num <= landscapeScore ? color.sun : color.borderStrong}
                          fill={num <= landscapeScore ? color.sun : 'transparent'}
                        />
                      </PressScale>
                    ))}
                  </View>
                  <Text style={styles.scoreNumberText}>{landscapeScore} / 5</Text>
                </View>
  
                <View style={styles.scoreRow}>
                  <Text style={styles.scoreLabel}>{t('weatherScoreLabel', language)}</Text>
                  <View style={styles.starsContainer}>
                    {[1, 2, 3, 4, 5].map((num) => (
                      <PressScale key={num} onPress={() => setWeatherScore(num)}>
                        <Sun
                          size={28}
                          color={num <= weatherScore ? '#FF7043' : color.borderStrong}
                          fill={num <= weatherScore ? '#FF7043' : 'transparent'}
                        />
                      </PressScale>
                    ))}
                  </View>
                  <Text style={styles.scoreNumberText}>{weatherScore} / 5</Text>
                </View>
                
                {capturedWeatherInfo && (
                  <View style={styles.weatherSummary}>
                    <Text style={styles.weatherSummaryText}>
                      {t('humidityLabel', language)} {capturedWeatherInfo.humidity}%  |  {t('dustLabel', language)} {capturedWeatherInfo.pm25 != null ? `${capturedWeatherInfo.pm25}㎍` : '—'}  |  {t('weatherLabel', language)} {translateSunsetDesc(capturedWeatherInfo.description, language)}
                    </Text>
                  </View>
                )}
              </View>
  
              {/* 제어 버튼 영역 */}
              <View style={styles.previewBtnRow}>
                <PressScale 
                  style={styles.previewRetakeBtn} 
                  onPress={() => {
                    setPreviewUri(null);
                    setSimPreviewUri(null);
                    setCapturedQrData(null);
                    setCapturedZoneHist(null);
                  }}
                  disabled={isUploading}
                >
                  <RefreshCw size={18} color={color.text} style={{ marginRight: 8 }} />
                  <Text style={styles.previewRetakeText}>{t('retake', language)}</Text>
                </PressScale>
  
                <PressScale 
                  style={styles.previewUploadBtn} 
                  onPress={handleUpload}
                  disabled={isUploading}
                >
                  {isUploading ? (
                    <ActivityIndicator size="small" color="#000" />
                  ) : (
                    <>
                      <Check size={18} color="#000" style={{ marginRight: 8 }} />
                      <Text style={styles.previewUploadText}>
                        {L3(language, '기기에 저장', 'Save to device', '端末に保存')}
                      </Text>
                    </>
                  )}
                </PressScale>
              </View>
            </ScrollView>
          </View>
  );
}
