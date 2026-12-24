import { Platform, StyleSheet } from 'react-native';
import { color, color as DARK, radius, mono, type } from '../../theme/tokens';
import { makeStyles } from '../../theme/useTheme';
import { belowHeader } from '../../utils/ui/headerLayout';
import { RING } from '../../theme/glassTokens';
import { LAYER } from '../../theme/layers';

/** 하늘 위의 떠 있는 것 — 화면 모드와 상관없이 어둡습니다(모듈의 어두운 `color`). */
export const overlayStyles = StyleSheet.create({
  sceneOverlayButtons: {
    position: 'absolute',
    top: belowHeader(12),
    right: 12,
    gap: 8,
    zIndex: LAYER.hud,
    alignItems: 'flex-end',
  },
  sandboxPanel: { position: 'absolute', left: 12, top: belowHeader(108), zIndex: LAYER.hud },
  objectPanel: { position: 'absolute', left: 12, right: 12, bottom: 12, zIndex: LAYER.hud + 2 },
  // 새 화면 틀: 아래는 유리 막대가 쓰므로 고른 대상 정보는 위(읽음 줄 아래)에 둡니다.
  objectPanelTop: { position: 'absolute', left: 12, right: 12, top: belowHeader(42), zIndex: LAYER.hud + 9 },
  // 웹 전용: 객체 선택 시 우측에 넓고 자세한 사이드 패널로 표시합니다.
  objectPanelRight: {
    position: 'absolute',
    right: 16,
    top: belowHeader(16),
    bottom: 124,
    width: 376,
    maxWidth: '44%' as any,
    zIndex: 38,
    justifyContent: 'flex-start',
  },
  // 고른 대상이 없을 때의 장면 저장 줄: 도구 열었을 때 하단 툴독 위에 배치
  sceneBar: { position: 'absolute', left: 12, right: 12, bottom: 72, zIndex: LAYER.hud + 2 },
  sandboxDock: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 10, paddingTop: 8, paddingBottom: Platform.OS === 'android' ? 20 : 8,
    backgroundColor: DARK.panel, borderTopWidth: 1, borderColor: DARK.text,
  },
  sandboxDockBtn: { width: 'auto', flex: 1, height: 38, paddingHorizontal: 6, gap: 4 },
  sandboxDockText: { fontFamily: mono, fontSize: 11, fontWeight: '700', color: DARK.text },
  expertBtn: { width: 'auto', minWidth: 32, paddingHorizontal: 10 },
  expertBtnText: { fontFamily: mono, fontSize: 11, fontWeight: '700', color: DARK.text },
  overlayButton: {
    width: 32,
    height: 32,
    borderRadius: radius.xs,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  // 새 화면 틀: 아래는 유리 막대가 쓰므로 알림 줄은 위(읽음 줄 아래)로 올립니다.
  bannerTop: { bottom: undefined, top: belowHeader(56) },
  previewBannerWrap: { position: 'absolute', left: 16, right: 16, top: belowHeader(38), alignItems: 'center', zIndex: LAYER.hud + 8 },
  opticsBannerWrap: { position: 'absolute', left: 110, right: 14, alignItems: 'flex-end', zIndex: LAYER.hud + 6 },
  bottomSpaceCueWrap: { position: 'absolute', left: 16, right: 16, alignItems: 'center', zIndex: LAYER.hud + 8 },
  floatingJoystick: { position: 'absolute', left: 14, zIndex: 1 },
  floatingDials: { position: 'absolute', right: 10, zIndex: 15 },
  previewBanner: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 0, maxWidth: '100%' },
  previewBannerText: { fontSize: 11, fontWeight: '600', color: '#F1F5F9' },
  buildBanner: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 14,
    backgroundColor: color.overlay,
    borderRadius: radius.md,
    borderWidth: 0,
    paddingHorizontal: 12,
    paddingVertical: 9,
    zIndex: LAYER.hud + 5,
    gap: 6,
  },
  buildBannerDesktop: {
    left: undefined,
    right: undefined,
    alignSelf: 'center',
    width: 320,
    maxWidth: '90%' as any,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.24)',
    backgroundColor: 'rgba(11, 18, 32, 0.86)',
  },
  buildLabel: {
    fontSize: 11,
    fontWeight: '800',
    color: color.text,
  },
  buildHint: {
    fontSize: 9,
    fontWeight: '700',
    color: color.textMute,
  },
  buildError: {
    fontSize: 11,
    fontWeight: '700',
    color: '#FCA5A5',
  },
  bgStatusPillWrap: {
    position: 'absolute',
    left: 16,
    right: 16,
    top: belowHeader(44),
    alignItems: 'center',
    zIndex: LAYER.hud + 4,
  },
  bgStatusPill: {
    minWidth: 196,
    maxWidth: 268,
    backgroundColor: 'transparent',
    borderRadius: 0,
    borderWidth: 0,
    paddingHorizontal: 11,
    paddingVertical: 7,
    gap: 5,
  },
  bgStatusHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  bgStatusBarWrap: {
    width: '100%',
  },
  bgStatusSpinner: {
    transform: [{ scale: 0.65 }],
    marginHorizontal: -4,
  },
  bgStatusText: {
    fontSize: 11,
    fontWeight: '700',
    color: color.text,
    flexShrink: 1,
  },
  bgStatusDetail: {
    fontSize: 10.5,
    fontWeight: '700',
    color: color.success,
    fontVariant: ['tabular-nums'],
  },
  progressTrack: {
    height: 4,
    borderRadius: radius.xs,
    backgroundColor: 'rgba(148, 163, 184, 0.25)',
    overflow: 'hidden',
  },
  progressFill: {
    height: 4,
    borderRadius: radius.xs,
    backgroundColor: color.success,
  },
  weatherErrorBanner: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 14,
    backgroundColor: 'rgba(23, 23, 23, 0.92)',
    borderRadius: radius.xs,
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.4)',
    paddingHorizontal: 12,
    paddingVertical: 10,
    zIndex: LAYER.hud + 5,
  },
  weatherErrorHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  weatherErrorTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#F87171',
  },
  weatherErrorDesc: {
    fontSize: 11,
    fontWeight: '700',
    color: color.textMute,
    marginTop: 2,
  },
  weatherRetryButton: {
    backgroundColor: 'rgba(239, 68, 68, 0.85)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.xs,
    justifyContent: 'center',
    alignItems: 'center',
    marginLeft: 10,
  },
  weatherRetryContent: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  weatherRetryText: {
    fontSize: 11,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  trackingBadge: {
    position: 'absolute',
    top: belowHeader(12),
    left: 12,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(11, 19, 43, 0.85)',
    borderColor: color.accent,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.xs,
    zIndex: LAYER.hud,
    gap: 4,
  },
  trackingText: {
    fontSize: 11,
    fontWeight: '800',
    color: color.text,
    fontFamily: mono,
  },
  trackingCancel: {
    fontSize: 11,
    fontWeight: '800',
    color: color.accent,
  },
});

/** 시트·아래 패널 — 화면 모드를 따릅니다. */
export const useStyles = makeStyles((color) => ({
  container: {
    flex: 1,
  },
  stage: {
    flex: 1,
    position: 'relative',
  },
  sceneWrapper: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    overflow: 'hidden',
  },

  // ── peek 시트 요약 한 줄 ──────────────────────────────────────────────
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  summaryVerdict: {
    fontSize: 16,
    fontWeight: '800',
  },
  summaryScore: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.3,
    fontFamily: mono,
  },
  summaryLabel: {
    fontSize: 13,
    fontWeight: '500',
    flexShrink: 1,
  },
  summaryValue: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: mono,
  },
  summaryDot: {
    fontSize: 13,
    fontWeight: '700',
    opacity: 0.5,
  },

  // ── 시트 본문 ────────────────────────────────────────────────────────
  sheetScroll: {
    paddingBottom: 16,
    gap: 10,
  },
  numberFrame: {
    borderRadius: radius.md,
    padding: 10,
    borderWidth: 0,
    backgroundColor: color.fill,
  },
  frameHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 4,
    marginBottom: 6,
    gap: 6,
  },
  frameLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
    fontFamily: mono,
  },
  numberGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },

  eventSection: {
    gap: 6,
  },
  upcomingLabel: { ...type.micro, marginBottom: 2 },
  alertRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    borderBottomWidth: 1,
    marginBottom: 4,
  },
  alertLabel: { ...type.body, flex: 1, minWidth: 0 },
  // 02 학습으로 가는 줄(시트의 이벤트 목록 · 기상 정보 탭은 학습 페이지로 모였습니다).
  learnLink: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 11,
    borderRadius: radius.xs,
    borderWidth: 1,
  },
  learnLinkText: { ...type.body, flex: 1, minWidth: 0 },

  bottomPanel: {
    paddingTop: 3,
    paddingBottom: Platform.OS === 'android' ? 20 : 6,
    borderTopWidth: 1,
    borderColor: color.text,
  },
}));
