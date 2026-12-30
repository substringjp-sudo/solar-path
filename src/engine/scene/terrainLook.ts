import { OPTICS_RATIOS } from '../volumetric/opticsRatios';

/**
 * **지형의 보임새 손잡이** (§157) — 볼륨 하늘 경로에서 땅을 하늘과 같은 빛으로 칠할 때 쓰는 값들.
 *
 * 값을 셰이더에 박지 않고 한 곳에 둔 까닭: 하네스(`tools/web-repro`)가 같은 페이지에서 값을 바꿔 가며 찍어
 * A/B 를 하고, 개발 패널이 나중에 같은 값을 만지게 하려는 것입니다. 지형·해수면 재질이 만들어질 때
 * `bindTerrainLook` 으로 균일변수를 등록하면, `setTerrainLook` 이 등록된 곳 전부에 값을 밀어 넣습니다.
 *
 * 전부 **볼륨 하늘 경로(지형 빛 판)** 에만 걸립니다. 이전 대기 모형으로 직접 칠하는 경로(`TerrainField` 의
 * 색 출력)는 이 값을 읽지 않으므로 기존 판정이 그대로 유효합니다.
 */
export interface TerrainLook {
  /**
   * 하늘이 보이는 몫(지평선 가림)을 하늘빛에 얼마나 반영하나 (0~1). 0 이면 예전처럼 어디나 열린 하늘.
   * 골짜기·절벽 밑·섬 사이가 어두워지고 능선·벌판이 밝아져 **형태**가 읽힙니다.
   */
  ao: number;
  /**
   * 사면이 하늘을 향한 정도 `(1 + n.y) / 2` 를 하늘빛에 얼마나 반영하나 (0~1).
   * 직달이 없는 흐린 날에는 이것이 사면의 향을 보여 주는 거의 유일한 단서입니다.
   */
  hemi: number;
  /** 위 둘이 평균을 낮추는 만큼의 보정 — 평평한 벌판의 밝기는 예전 그대로 두려는 값. */
  ambGain: number;
  /**
   * 구름이 해를 가린 땅에 **구름을 뚫고 흩어진 햇빛**이 닿는 몫(직달 대비, 0~1).
   * 예전에는 구름 그늘의 땅이 하늘빛(맑은 하늘 모형)만 받아 흐린 날 땅이 검은 판이 됐습니다. 두꺼운 층운의
   * 확산 투과율은 0.1~0.3 입니다.
   */
  cloudFill: number;
  /** 젖은 갯벌·모래의 하늘 되비침 세기 (0~1). 0 이면 끔. */
  sheen: number;
  /** 땅 알베도의 얼룩(풀·흙·마른 갯벌) 세기. 0 이면 끔. 평균 밝기는 그대로입니다. */
  mottle: number;
  /** 자료 아래 미세 기복(0.5~4m 요철)의 법선 세기. 0 이면 끔. 낮은 해가 스칠 때 땅의 결로 읽힙니다. */
  micro: number;
  /**
   * 근경 정밀(기본 1, 2026-12-23 켬): 유리창 하늘 되비침 · 실제 치수 도로 선 · 접촉 그늘 · 사진 마무리(`nearDetailGlsl.ts`).
   * 재질을 만들 때 한 번 읽습니다(실행 중에 바꿔도 이미 만든 재질에는 안 걸림). 웹 주소 `?near=1`, 앱 시험판은 `EXPO_PUBLIC_NEAR_DETAIL=1`.
   */
  near: number;
  /**
   * 자연 지형(실험, 기본 0): 위성 땅 종류 지도(`landcoverTiles.ts`)로 숲 · 논밭 · 모래 · 황무지를 가르고 종류별 무늬를 그림(`natureGlsl.ts`).
   * near 처럼 재질을 만들 때 한 번 읽음. 웹 `?nature=1`, 앱 시험판 `EXPO_PUBLIC_NATURE=1`. 구운 지역 밖은 예전 그대로.
   */
  nature: number;
  /**
   * 단색 면 + 디더 경계 + 계조 음영 지터링(젤다 스타일, 기본 1).
   * 근접 노이즈·텍스처 매핑을 끄고 화면 공간 `ditherNoise`로 지형 경계와 음영 그라데이션을 흩어
   * 줌·근접 품질 저하 없이 하늘과 같은 공기로 통일합니다.
   */
  stylized: number;
}

// 근경 정밀·자연 지형은 기본 켬(고성능 모드). 끄려면 웹 `?near=0`/`?nature=0`, 개발자 옵션(`localStorage`), 앱 빌드 `EXPO_PUBLIC_NEAR_DETAIL=0`/`EXPO_PUBLIC_NATURE=0` 또는 설정에서 최적화 모드 선택.
const NEAR_STORAGE_KEY = 'fs_dev_near';
const NATURE_STORAGE_KEY = 'fs_dev_nature';

function readFlag(queryKey: string, storageKey: string, envVal: string | undefined, defaultVal: number): number {
  if (typeof window !== 'undefined') {
    const q = window.location?.search ?? '';
    if (new RegExp(`[?&]${queryKey}=1`).test(q)) return 1;
    if (new RegExp(`[?&]${queryKey}=0`).test(q)) return 0;
    try {
      const saved = window.localStorage?.getItem(storageKey);
      if (saved === '1') return 1;
      if (saved === '0') return 0;
    } catch { /* ignore */ }
  }
  if (envVal === '0') return 0;
  if (envVal === '1') return 1;
  return defaultVal;
}

let nearDefault = readFlag('near', NEAR_STORAGE_KEY, typeof process !== 'undefined' ? process.env.EXPO_PUBLIC_NEAR_DETAIL : undefined, 1);
let natureDefault = readFlag('nature', NATURE_STORAGE_KEY, typeof process !== 'undefined' ? process.env.EXPO_PUBLIC_NATURE : undefined, 1);

export const TERRAIN_LOOK: TerrainLook = {
  ao: 0.85,
  hemi: 0.65,
  ambGain: 1.15,
  cloudFill: OPTICS_RATIOS.surface.cloudFill,
  sheen: 0.65,
  mottle: 0.0,
  micro: 0.0,
  near: nearDefault,
  nature: natureDefault,
  stylized: 1.0,
};

/** 설정의 그래픽 품질(고성능 / 최적화)에 맞춰 근경 정밀과 자연 지형 플래그를 동기화합니다. */
export function syncTerrainLookQuality(quality: 'high' | 'low'): void {
  const high = quality === 'high';
  TERRAIN_LOOK.near = high ? nearDefault : 0;
  TERRAIN_LOOK.nature = high ? natureDefault : 0;
}

/** 개발자 옵션 토글에서 근경 정밀(`near`) 기본값을 바꿉니다(셰이더 반영은 재진입/새로고침 필요). */
export function setNearOverride(next: boolean): void {
  nearDefault = next ? 1 : 0;
  TERRAIN_LOOK.near = nearDefault;
  if (typeof window !== 'undefined') {
    try { window.localStorage?.setItem(NEAR_STORAGE_KEY, next ? '1' : '0'); } catch { /* ignore */ }
  }
}

/** 개발자 옵션 토글에서 자연 지형(`nature`) 기본값을 바꿉니다(셰이더 반영은 재진입/새로고침 필요). */
export function setNatureOverride(next: boolean): void {
  natureDefault = next ? 1 : 0;
  TERRAIN_LOOK.nature = natureDefault;
  if (typeof window !== 'undefined') {
    try { window.localStorage?.setItem(NATURE_STORAGE_KEY, next ? '1' : '0'); } catch { /* ignore */ }
  }
}

/** 근경 정밀(실험)이 켜졌나. 셰이더 정의(`NEAR_DETAIL`)와 자료 굽기가 함께 봅니다. */
export const nearDetailOn = (): boolean => TERRAIN_LOOK.near > 0;
export const nearDetailDefines = (): Record<string, number> => (nearDetailOn() ? { NEAR_DETAIL: 1 } : {});
export const natureOn = (): boolean => TERRAIN_LOOK.nature > 0;
/** 지형 재질의 실험 정의(근경 정밀 + 자연 지형). */
export const terrainDefines = (): Record<string, number> => ({ ...nearDetailDefines(), ...(natureOn() ? { NATURE: 1 } : {}) });

type Uniforms = Record<string, { value: unknown }>;
const bound = new Set<Uniforms>();

function apply(u: Uniforms): void {
  const put = (k: string, v: number) => { if (u[k]) u[k].value = v; };
  put('uLookAo', TERRAIN_LOOK.ao);
  put('uLookHemi', TERRAIN_LOOK.hemi);
  put('uLookAmbGain', TERRAIN_LOOK.ambGain);
  put('uLookFill', TERRAIN_LOOK.cloudFill);
  put('uLookSheen', TERRAIN_LOOK.sheen);
  put('uLookMottle', TERRAIN_LOOK.mottle);
  put('uLookMicro', TERRAIN_LOOK.micro);
  put('uLookStylized', TERRAIN_LOOK.stylized);
}

/** 재질의 균일변수 객체를 등록합니다. 돌려주는 함수로 등록을 풉니다(재질을 버릴 때). */
export function bindTerrainLook(u: Uniforms): () => void {
  bound.add(u);
  apply(u);
  return () => { bound.delete(u); };
}

/** 값을 바꾸고 등록된 모든 재질에 밀어 넣습니다. */
export function setTerrainLook(p: Partial<TerrainLook>): void {
  Object.assign(TERRAIN_LOOK, p);
  bound.forEach(apply);
}

/** 재질이 만들어질 때 쓸 균일변수 초기값. */
export function makeTerrainLookUniforms(): Uniforms {
  return {
    uLookAo: { value: TERRAIN_LOOK.ao },
    uLookHemi: { value: TERRAIN_LOOK.hemi },
    uLookAmbGain: { value: TERRAIN_LOOK.ambGain },
    uLookFill: { value: TERRAIN_LOOK.cloudFill },
    uLookSheen: { value: TERRAIN_LOOK.sheen },
    uLookMottle: { value: TERRAIN_LOOK.mottle },
    uLookMicro: { value: TERRAIN_LOOK.micro },
    uLookStylized: { value: TERRAIN_LOOK.stylized },
  };
}

/**
 * 지형 빛 판 둘째 출력의 부호화(8비트) — 지형·해수면 쌍둥이가 쓰고, 볼륨 하늘의 대기 효과가 읽습니다(volumetricScene).
 *   R: 하늘빛 몫(AO × 반구 × 보정, 0~1.25 를 0~1 로) · G: 젖은 면의 하늘 되비침 가중 · B: 구름을 뚫은 햇빛이 그 면에 닿는 몫(밤에는 도시빛 몫) ·
 *   A: 0(유리창만 방위각을 적음 — nearDetailGlsl). 구름에 가린 정도는 여기 적지 않음: 합성이 그 자리의 실제 구름에서 구함.
 */
export const LIT2_AMB_RANGE = 1.25;
export const LIT2_ENCODE_GLSL = /* glsl */ `
vec4 lit2Encode(float amb, float wet, float fill) {
  return vec4(clamp(amb / ${LIT2_AMB_RANGE.toFixed(2)}, 0.0, 1.0), clamp(wet, 0.0, 1.0), clamp(fill, 0.0, 1.0), 0.0);
}
`;
