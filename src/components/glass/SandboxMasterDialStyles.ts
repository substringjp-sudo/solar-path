/** SandboxMasterDial 스타일 — 코드 그대로, 파일만 나눔. */
import { StyleSheet } from 'react-native';
import { color as DARK, mono } from '../../theme/tokens';
import { ACTIVE_CHIP_TEXT as ACTIVE_DARK, GLASS, RING, TEXT as TEXT_DARK } from '../../theme/glassTokens';
import { TRACK_H } from './SandboxMasterDialBase';

export const styles = StyleSheet.create({
  wrap: {
    alignSelf: 'stretch',
    paddingTop: 2,
  },
  paramStrip: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    marginBottom: 2,
    minHeight: 42,
  },
  paramStripRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6.5,
    minHeight: 42,
  },
  paramStripExiting: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  },
  paramTab: { minHeight: 42, alignItems: 'stretch', justifyContent: 'center' },
  tabRing: { flexGrow: 1, borderWidth: 0, borderRadius: 0, overflow: 'hidden' },
  tabCore: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 2, borderRadius: 0, gap: 1, overflow: 'hidden' },
  ditherClip: { position: 'absolute', top: 2, bottom: 2, left: 2, right: 2, overflow: 'hidden' },
  tabLayer: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 1 },
  tabLayerSel: { flexDirection: 'row', gap: 5, paddingHorizontal: 6 },
  tabWatermark: { position: 'absolute', right: -18, bottom: -14 },
  paramValueSmall: { fontFamily: mono, fontSize: 9.5, fontWeight: '700' },
  paramTabFixed: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', width: 60 },
  paramTrailingCorner: { position: 'absolute', right: 10, top: -2, alignItems: 'flex-end' },
  paramLabel: {
    fontSize: 9,
    fontWeight: '600',
    color: 'rgba(241,245,249,0.58)',
    letterSpacing: 0.2,
  },
  paramLabelActive: {
    color: ACTIVE_DARK,
    fontWeight: '800',
  },
  paramLabelModified: {
    color: DARK.accent,
  },
  paramValue: {
    fontFamily: mono,
    fontSize: 10,
    fontWeight: '600',
    color: TEXT_DARK,
    marginTop: 1,
  },
  paramValueActive: {
    color: ACTIVE_DARK,
    fontWeight: '800',
  },
  paramValueModified: {
    color: DARK.accent,
  },
  readoutRow: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 2,
    flexDirection: 'row',
    alignItems: 'center',
    height: 24,
    paddingHorizontal: 12,
  },
  leftActions: {
    flexDirection: 'row',
    alignItems: 'center',
    zIndex: 2,
  },
  centerReadout: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headlineText: {
    fontFamily: mono,
    fontSize: 13.5,
    fontWeight: '700',
    color: TEXT_DARK,
    letterSpacing: 0.3,
  },
  headlineLive: {
    color: DARK.accent,
  },
  rightActions: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    zIndex: 2,
  },
  track: {
    height: TRACK_H,
    overflow: 'hidden',
    justifyContent: 'center',
  },
  dialRimTop: {
    position: 'absolute',
    top: 3,
    left: 28,
    right: 28,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(241,245,249,0.12)',
  },
  dialRimBottom: {
    position: 'absolute',
    bottom: 2,
    left: 28,
    right: 28,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(241,245,249,0.16)',
  },
  tick: {
    position: 'absolute',
    borderRadius: 0,
  },
  tickLabel: {
    position: 'absolute',
    bottom: 10,
    width: 48,
    textAlign: 'center',
    fontFamily: mono,
    fontSize: 10.5,
    fontWeight: '800',
    color: TEXT_DARK,
  },
  band: { position: 'absolute', bottom: 20, height: 4, borderRadius: 0, backgroundColor: DARK.glow },
  pin: { position: 'absolute', top: 1, width: 12, borderRadius: 0, borderWidth: RING.stroke, padding: RING.gap, alignItems: 'center' },
  pinCore: { flex: 1, width: 4, borderRadius: 0 },
  sunset: { position: 'absolute', bottom: 18, width: 8, height: 8, borderRadius: 4, backgroundColor: DARK.sun },
  sunsetLabel: { position: 'absolute', bottom: 9, width: 90, fontSize: 9.5, fontWeight: '800' },

});
