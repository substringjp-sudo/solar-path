/**
 * WebContextMenu.tsx — 웹 3D 하늘 뷰포트 우클릭 컨텍스트 메뉴.
 *
 * 커서 위치에 드롭다운 메뉴를 띄워 [객체 선택] · [해당 위치로 이동]을 선택할 수 있게 합니다.
 * 화면 바깥 클릭, 스크롤, Escape 키 또는 항목 선택 시 자동으로 닫힙니다.
 */
import React, { useEffect } from 'react';
import { Platform, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Navigation, Target } from '../ui/icons';
import { color as DARK, mono } from '../../theme/tokens';
import { LAYER } from '../../theme/layers';
import { L3 } from '../../utils/ui/i18n';
import { targetPointOf } from '../../utils/terrain/pickedTarget';
import type { PickedTarget } from '../../utils/terrain/demPick';
import type { SkyContextMenuPick } from '../SkyScene3D/SkyScene3DTypes';

interface Props {
  menu: SkyContextMenuPick;
  language: 'ko' | 'en' | 'ja';
  onSelectObject: (target: PickedTarget) => void;
  onMoveToLocation: (target: PickedTarget) => void;
  onClose: () => void;
}

const MENU_W = 224;
const MENU_H = 128;

const fmtDist = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} km` : `${Math.round(m)} m`);

export const WebContextMenu: React.FC<Props> = ({
  menu,
  language,
  onSelectObject,
  onMoveToLocation,
  onClose,
}) => {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onWheel = () => onClose();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', onWheel);
    };
  }, [onClose]);

  if (Platform.OS !== 'web') return null;

  const target = menu.target;
  const movePt = target ? targetPointOf(target) : null;
  const b = target?.kind === 'building' ? target.building : undefined;

  const maxLeft = Math.max(8, (menu.containerW || 400) - MENU_W - 8);
  const maxTop = Math.max(8, (menu.containerH || 400) - MENU_H - 8);
  const left = Math.max(8, Math.min(maxLeft, menu.x));
  const top = Math.max(8, Math.min(maxTop, menu.y));

  const headerText = target
    ? b
      ? `${L3(language, '건물', 'Building', '建物')} ${Math.round(b.heightM)}m · ${fmtDist(target.distM)}`
      : `${L3(language, '지형 지점', 'Terrain', '地形')} · ${fmtDist(target.distM)}`
    : L3(language, '선택할 지형·건물 없음', 'No terrain or building here', '選択できる地形・建物なし');

  return (
    <View style={styles.root} pointerEvents="box-none">
      <Pressable
        style={styles.backdrop}
        onPress={onClose}
        {...({
          onContextMenu: (e: any) => {
            e?.preventDefault?.();
            onClose();
          },
        } as any)}
      />
      <View style={[styles.menu, { left, top }]}>
        <View style={styles.header}>
          <Text style={styles.headerText} numberOfLines={1}>
            {headerText}
          </Text>
        </View>

        <TouchableOpacity
          style={[styles.item, !target && styles.itemDisabled]}
          disabled={!target}
          activeOpacity={0.75}
          onPress={() => {
            if (target) onSelectObject(target);
          }}
        >
          <Target size={14} color={target ? '#38BDF8' : '#475569'} />
          <View style={styles.itemBody}>
            <Text style={[styles.itemLabel, !target && styles.itemLabelDisabled]}>
              {L3(language, '객체 선택', 'Select object', 'オブジェクト選択')}
            </Text>
            <Text style={styles.itemSub} numberOfLines={1}>
              {target
                ? L3(language, '우측에 상세 정보·해달 걸기 표시', 'Open detailed info on the right', '右側に詳細情報・太陽/月合わせ')
                : L3(language, '지형이나 건물 위에서 우클릭하세요', 'Right-click on terrain or a building', '地形や建物の上で右クリック')}
            </Text>
          </View>
        </TouchableOpacity>

        <View style={styles.divider} />

        <TouchableOpacity
          style={[styles.item, !movePt && styles.itemDisabled]}
          disabled={!movePt}
          activeOpacity={0.75}
          onPress={() => {
            if (target && movePt) onMoveToLocation(target);
          }}
        >
          <Navigation size={14} color={movePt ? '#34D399' : '#475569'} />
          <View style={styles.itemBody}>
            <Text style={[styles.itemLabel, !movePt && styles.itemLabelDisabled]}>
              {L3(language, '해당 위치로 이동', 'Move to this location', 'この場所へ移動')}
            </Text>
            <Text style={styles.itemSub} numberOfLines={1}>
              {movePt
                ? `${movePt.latitude.toFixed(4)}, ${movePt.longitude.toFixed(4)}`
                : L3(language, '이동 가능한 지면 좌표 없음', 'No ground coordinates here', '移動可能な地表座標なし')}
            </Text>
          </View>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    zIndex: LAYER.dialog,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  menu: {
    position: 'absolute',
    width: MENU_W,
    backgroundColor: 'rgba(11, 18, 32, 0.94)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.28)',
    borderRadius: 11,
    overflow: 'hidden',
    ...(Platform.OS === 'web'
      ? ({
          backdropFilter: 'blur(18px)',
          boxShadow: '0 14px 36px rgba(0, 0, 0, 0.56)',
        } as any)
      : null),
  },
  header: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(148, 163, 184, 0.16)',
  },
  headerText: {
    fontFamily: mono,
    fontSize: 11,
    fontWeight: '700',
    color: DARK.textDim,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : null),
  },
  itemDisabled: {
    opacity: 0.48,
    ...(Platform.OS === 'web' ? ({ cursor: 'default' } as any) : null),
  },
  itemBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  itemLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#F1F5F9',
  },
  itemLabelDisabled: {
    color: '#64748B',
  },
  itemSub: {
    fontFamily: mono,
    fontSize: 10,
    color: '#94A3B8',
  },
  divider: {
    height: 1,
    backgroundColor: 'rgba(148, 163, 184, 0.14)',
  },
});
