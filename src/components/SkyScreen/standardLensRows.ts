/**
 * standardLensRows.ts — 표준 렌즈의 하위 설정 줄(초점거리 · 조리개 · 초점 · 노출 · 셔터 · ISO · 화이트밸런스)을 한 곳에서 정의합니다.
 *
 * 촬영 시트 · 왼쪽 빠른 트레이 · 데스크탑 광학 탭이 모두 이 줄을 받아 자기 모양의 칩으로만 그립니다 — 값이나 고를 수 있는 단계를 바꾸려면 여기만 고칩니다.
 * 노출 · 셔터 · ISO · WB 와 초점거리(배줌)는 바깥 다이얼과 **같은 상태**라 어느 쪽에서 바꿔도 함께 움직입니다.
 */
import { L3, type Language } from '../../utils/ui/i18n';
import { equivalentFocalMm, groundVFovDeg, teleForFocalMm } from '../../utils/photo/lensInfo';
import {
  PHOTO_ISO_CHOICES, PHOTO_SHUTTER_CHOICES, PHOTO_WB_CHOICES, photoWbLabel, shutterLabel, APERTURE_N,
  type ExposureAdvice, type PhotoWbPreset,
} from '../../utils/photo/exposureAdvice';
import {
  STD_APERTURE_CHOICES, STD_FOCAL_CHOICES, STD_FOCUS_CHOICES, focusLabel, type StandardLensState,
} from '../../utils/photo/standardLens';
import { TELE_MAX, TELE_MIN } from '../SkyScene3D/SkyScene3DTypes';

/** 표준 렌즈 줄이 읽고 바꾸는 상태 묶음(skyScreenStudio 가 만들어 세 화면에 넘김). */
export interface StandardLensControls {
  lens: StandardLensState;
  onChangeLens: (patch: Partial<StandardLensState>) => void;
  /** 화면 가운데에 보이는 땅 · 건물까지의 거리로 초점을 맞춥니다. */
  onFocusCenter: () => void;
  /** 화면 가로 ÷ 세로 */
  aspect: number;
  teleX: number;
  onChangeTeleX: (x: number) => void;
  exposure: number;
  onChangeExposure: (ev: number) => void;
  iso: number | null;
  onChangeIso: (iso: number | null) => void;
  shutterS: number | null;
  onChangeShutter: (s: number | null) => void;
  wb: PhotoWbPreset | null;
  onChangeWb: (wb: PhotoWbPreset | null) => void;
  /** 지금 조리개에서의 자동 노출 */
  advice: ExposureAdvice | null;
  /** 조리개 흐림을 그리는가. 'web' = 사진 후처리(Skia)가 없어 초점 줄을 빼고 조리개는 노출에만, 'lowSpec' = 조리개 · 초점 줄을 뺌. */
  blur: 'on' | 'web' | 'lowSpec';
}

export interface LensRowChip { key: string; label: string; active: boolean; onPress: () => void }
export interface LensRow { key: string; title: string; value: string; chips: LensRowChip[] }

const EV_CHOICES = [-2, -1, -0.5, 0, 0.5, 1, 2] as const;
const near = (a: number, b: number, rel = 0.02): boolean => Math.abs(a - b) <= Math.abs(b) * rel;

export function buildStandardLensRows(c: StandardLensControls, lang: Language): LensRow[] {
  const auto = L3(lang, '자동', 'Auto', '自動');
  const mm = equivalentFocalMm(groundVFovDeg(c.teleX), c.aspect);
  const { apertureF, focusM } = c.lens;
  const rows: LensRow[] = [{
    key: 'focal',
    title: L3(lang, '초점거리', 'Focal length', '焦点距離'),
    value: `${Math.round(mm)}mm`,
    chips: STD_FOCAL_CHOICES
      .map(f => ({ f, x: teleForFocalMm(f, c.aspect) }))
      .filter(o => o.x >= TELE_MIN && o.x <= TELE_MAX)
      .map(o => ({ key: `mm${o.f}`, label: `${o.f}`, active: near(mm, o.f), onPress: () => c.onChangeTeleX(o.x) })),
  }];
  if (c.blur !== 'lowSpec') {
    rows.push({
      key: 'aperture',
      title: L3(lang, '조리개', 'Aperture', '絞り'),
      value: apertureF == null ? `${auto} f/${APERTURE_N}` : `f/${apertureF}`,
      chips: [
        { key: 'fa', label: auto, active: apertureF == null, onPress: () => c.onChangeLens({ apertureF: null }) },
        ...STD_APERTURE_CHOICES.map(f => ({ key: `f${f}`, label: `f/${f}`, active: apertureF === f, onPress: () => c.onChangeLens({ apertureF: f }) })),
      ],
    });
  }
  if (c.blur === 'on') {
    rows.push({
      key: 'focus',
      title: L3(lang, '초점', 'Focus', 'ピント'),
      value: focusLabel(focusM),
      chips: [
        { key: 'center', label: L3(lang, '가운데 맞춤', 'Center AF', '中央AF'), active: false, onPress: c.onFocusCenter },
        { key: 'inf', label: '∞', active: focusM == null, onPress: () => c.onChangeLens({ focusM: null }) },
        ...STD_FOCUS_CHOICES.map(m => ({ key: `m${m}`, label: focusLabel(m), active: focusM === m, onPress: () => c.onChangeLens({ focusM: m }) })),
      ],
    });
  }
  rows.push({
    key: 'ev',
    title: L3(lang, '노출', 'Exposure', '露出'),
    value: `${c.exposure > 0 ? '+' : ''}${Math.round(c.exposure * 10) / 10} EV`,
    chips: EV_CHOICES.map(ev => ({ key: `ev${ev}`, label: `${ev > 0 ? '+' : ''}${ev}`, active: Math.abs(c.exposure - ev) < 0.05, onPress: () => c.onChangeExposure(ev) })),
  }, {
    key: 'shutter',
    title: L3(lang, '셔터', 'Shutter', 'シャッター'),
    value: c.shutterS == null ? `${auto}${c.advice ? ` ${shutterLabel(Math.min(1, c.advice.shutterS))}` : ''}` : shutterLabel(c.shutterS),
    chips: [
      { key: 'sa', label: auto, active: c.shutterS == null, onPress: () => c.onChangeShutter(null) },
      ...PHOTO_SHUTTER_CHOICES.map(s => ({ key: `s${s}`, label: shutterLabel(s), active: c.shutterS != null && near(c.shutterS, s), onPress: () => c.onChangeShutter(s) })),
    ],
  }, {
    key: 'iso',
    title: 'ISO',
    value: c.iso == null ? `${auto}${c.advice ? ` ${c.advice.iso}` : ''}` : `${c.iso}`,
    chips: [
      { key: 'ia', label: auto, active: c.iso == null, onPress: () => c.onChangeIso(null) },
      ...PHOTO_ISO_CHOICES.map(i => ({ key: `i${i}`, label: `${i}`, active: c.iso === i, onPress: () => c.onChangeIso(i) })),
    ],
  }, {
    key: 'wb',
    title: L3(lang, '화이트밸런스', 'White balance', 'ホワイトバランス'),
    value: photoWbLabel(c.wb, lang),
    chips: PHOTO_WB_CHOICES.map(w => ({
      key: `wb${w}`, label: photoWbLabel(w, lang), active: w === 'auto' ? c.wb == null || c.wb === 'auto' : c.wb === w,
      onPress: () => c.onChangeWb(w === 'auto' ? null : w),
    })),
  });
  return rows;
}
