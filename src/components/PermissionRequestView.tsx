import React from 'react';
import { View, Text, Linking, Platform, SafeAreaView, StatusBar, ScrollView } from 'react-native';
import { MapPin, Camera, Compass, ShieldAlert, CheckCircle2, ChevronRight } from './ui/icons';
import { DotIcon } from './glass/pixelIcons';
import { useCelestialStore } from '../store/useCelestialStore';
import { t } from '../utils/ui/i18n';
import { PressScale } from './ui';
import { makeStyles, useScheme, useThemeColors } from '../theme/useTheme';
import { radius, tint } from '../theme/tokens';

interface PermissionRequestViewProps {
  theme?: any;
  onContinueWithoutGps?: () => void;
}

export const PermissionRequestView: React.FC<PermissionRequestViewProps> = ({ onContinueWithoutGps }) => {
  const color = useThemeColors(); const scheme = useScheme(); const styles = useStyles();
  const {
    locationPermission,
    cameraPermission,
    requestLocationPermission,
    requestCameraPermission,
    language,
  } = useCelestialStore();

  const handleOpenSettings = () => {
    Linking.openSettings();
  };

  const isLocationDenied = locationPermission === 'denied';
  const isCameraDenied = cameraPermission === 'denied';

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle={scheme === 'light' ? 'dark-content' : 'light-content'} backgroundColor={color.bg} />
      <ScrollView contentContainerStyle={styles.scrollContent}>

        {/* Top Branding Section */}
        <View style={styles.header}>
          <View style={styles.logoBadge}>
            <View style={styles.logoIcon}>
              <DotIcon Icon={Compass} size={30} color={color.sun} />
            </View>
          </View>
          <Text style={styles.title}>{t('permissionTitle', language)}</Text>
          <Text style={styles.subtitle}>
            {t('permissionSubtitle', language)}
          </Text>
        </View>

        {/* Permission Cards Container */}
        <View style={styles.cardsContainer}>

          {/* 1. Location Permission Card (Required) */}
          <View style={[styles.card, isLocationDenied && styles.cardDenied]}>
            <View style={styles.cardHeader}>
              <View style={[styles.iconContainer, { backgroundColor: 'rgba(245, 158, 11, 0.14)' }]}>
                <DotIcon Icon={MapPin} size={20} color={color.sun} />
              </View>
              <View style={styles.cardTitleInfo}>
                <View style={styles.row}>
                  <Text style={styles.cardTitle}>{t('realtimeLocation', language)}</Text>
                  <View style={styles.requiredBadge}>
                    <Text style={styles.requiredBadgeText}>{t('recommended', language)}</Text>
                  </View>
                </View>
                <Text style={styles.cardDesc}>
                  {t('locationDesc', language)}
                </Text>
              </View>
            </View>

            <View style={styles.cardFooter}>
              {locationPermission === 'granted' ? (
                <View style={styles.statusGranted}>
                  <CheckCircle2 size={16} color={color.success} />
                  <Text style={styles.statusTextGranted}>{t('granted', language)}</Text>
                </View>
              ) : isLocationDenied ? (
                <PressScale style={styles.actionBtnSettings} onPress={handleOpenSettings}>
                  <Text style={styles.actionBtnSettingsText}>{t('settingsAllow', language)}</Text>
                  <ChevronRight size={14} color={color.danger} />
                </PressScale>
              ) : (
                <PressScale style={styles.actionBtn} onPress={requestLocationPermission}>
                  <Text style={styles.actionBtnText}>{t('requestPermission', language)}</Text>
                  <ChevronRight size={14} color="#04121C" />
                </PressScale>
              )}
            </View>
          </View>

          {/* 2. Camera Permission Card (Optional) */}
          <View style={[styles.card, isCameraDenied && styles.cardDenied]}>
            <View style={styles.cardHeader}>
              <View style={[styles.iconContainer, { backgroundColor: color.fill }]}>
                <Camera size={20} color={color.text} />
              </View>
              <View style={styles.cardTitleInfo}>
                <View style={styles.row}>
                  <Text style={styles.cardTitle}>{t('arCameraGallery', language)}</Text>
                  <View style={styles.optionalBadge}>
                    <Text style={styles.optionalBadgeText}>{t('optional', language)}</Text>
                  </View>
                </View>
                <Text style={styles.cardDesc}>
                  {t('cameraDesc', language)}
                </Text>
              </View>
            </View>

            <View style={styles.cardFooter}>
              {cameraPermission === 'granted' ? (
                <View style={styles.statusGranted}>
                  <CheckCircle2 size={16} color={color.success} />
                  <Text style={styles.statusTextGranted}>{t('granted', language)}</Text>
                </View>
              ) : isCameraDenied ? (
                <PressScale style={styles.actionBtnSettings} onPress={handleOpenSettings}>
                  <Text style={styles.actionBtnSettingsText}>{t('settingsAllow', language)}</Text>
                  <ChevronRight size={14} color={color.danger} />
                </PressScale>
              ) : (
                <PressScale style={[styles.actionBtn, styles.actionBtnSecondary]} onPress={requestCameraPermission}>
                  <Text style={styles.actionBtnTextSecondary}>{t('requestPermission', language)}</Text>
                  <ChevronRight size={14} color={color.text} />
                </PressScale>
              )}
            </View>
          </View>
        </View>

        {/* Dynamic Warning Notification */}
        {isLocationDenied && (
          <View style={styles.warningAlert}>
            <ShieldAlert size={18} color={color.danger} />
            <Text style={styles.warningText}>
              {t('locationDeniedAlert', language)}
            </Text>
          </View>
        )}

        {/* Global Action Button */}
        {!isLocationDenied && locationPermission !== 'granted' && (
          <PressScale style={styles.primaryLaunchBtn} onPress={requestLocationPermission}>
            <Text style={styles.primaryLaunchBtnText}>{t('startApp', language)}</Text>
          </PressScale>
        )}

        {isLocationDenied && (
          <PressScale style={[styles.primaryLaunchBtn, styles.settingsLaunchBtn]} onPress={handleOpenSettings}>
            <Text style={styles.primaryLaunchBtnText}>{t('goToSettings', language)}</Text>
          </PressScale>
        )}

        {onContinueWithoutGps && (
          <PressScale testID="permission-continue-manual" style={styles.manualLaunchBtn} onPress={onContinueWithoutGps}>
            <Text style={styles.manualLaunchBtnText}>{t('startWithoutGps', language)}</Text>
          </PressScale>
        )}
      </ScrollView>
    </SafeAreaView>
  );
};

const useStyles = makeStyles((color) => ({
  container: {
    flex: 1,
    backgroundColor: color.bg,
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 20,
    paddingTop: Platform.OS === 'android' ? 40 : 20,
    paddingBottom: 36,
    justifyContent: 'center',
  },
  header: {
    alignItems: 'center',
    marginBottom: 32,
  },
  logoBadge: {
    width: 56,
    height: 56,
    borderRadius: 0,
    backgroundColor: 'rgba(245, 158, 11, 0.14)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 14,
  },
  logoIcon: {
    transform: [{ rotate: '45deg' }],
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
    color: color.text,
    letterSpacing: 0.2,
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 13.5,
    color: color.textDim,
    textAlign: 'center',
    lineHeight: 20,
    paddingHorizontal: 12,
  },
  cardsContainer: {
    gap: 12,
    marginBottom: 24,
  },
  card: {
    backgroundColor: color.panel,
    borderRadius: radius.lg,
    padding: 16,
  },
  cardDenied: {
    backgroundColor: color.dangerSoft,
  },
  cardHeader: {
    flexDirection: 'row',
    gap: 12,
  },
  iconContainer: {
    width: 40,
    height: 40,
    borderRadius: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cardTitleInfo: {
    flex: 1,
    gap: 4,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  cardTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    color: color.text,
  },
  requiredBadge: {
    backgroundColor: 'rgba(245, 158, 11, 0.18)',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  requiredBadgeText: {
    color: '#F59E0B',
    fontSize: 10.5,
    fontWeight: '700',
  },
  optionalBadge: {
    backgroundColor: tint(color.text, 0.08),
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  optionalBadgeText: {
    color: color.textDim,
    fontSize: 10.5,
    fontWeight: '600',
  },
  cardDesc: {
    fontSize: 13,
    color: color.textDim,
    lineHeight: 18.5,
    marginTop: 2,
  },
  cardFooter: {
    marginTop: 14,
    borderTopWidth: 1,
    borderTopColor: color.border,
    paddingTop: 12,
    alignItems: 'flex-end',
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#F59E0B',
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
  },
  actionBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#04121C',
  },
  actionBtnSecondary: {
    backgroundColor: tint(color.text, 0.08),
  },
  actionBtnTextSecondary: {
    color: color.text,
    fontSize: 12,
    fontWeight: '700',
  },
  actionBtnSettings: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: color.dangerSoft,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
  },
  actionBtnSettingsText: {
    fontSize: 12,
    fontWeight: '700',
    color: color.danger,
  },
  statusGranted: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
  },
  statusTextGranted: {
    color: '#34D399',
    fontSize: 12,
    fontWeight: '700',
  },
  warningAlert: {
    flexDirection: 'row',
    gap: 10,
    backgroundColor: color.dangerSoft,
    padding: 14,
    borderRadius: radius.md,
    marginBottom: 20,
  },
  warningText: {
    flex: 1,
    fontSize: 12,
    color: color.danger,
    lineHeight: 18,
    fontWeight: '600',
  },
  primaryLaunchBtn: {
    backgroundColor: color.accent,
    height: 48,
    borderRadius: radius.pill,
    justifyContent: 'center',
    alignItems: 'center',
  },
  primaryLaunchBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: color.onAccent,
  },
  settingsLaunchBtn: {
    backgroundColor: color.danger,
  },
  manualLaunchBtn: {
    marginTop: 10,
    height: 44,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.border,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: color.panel,
  },
  manualLaunchBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: color.textDim,
  },
}));
