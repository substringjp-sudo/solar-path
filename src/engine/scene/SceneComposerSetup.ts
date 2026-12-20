/**
 * SceneComposerSetup.ts — createSceneComposer 의 한 덩어리: 크기 · 상태 · 렌더 타깃 · 재질 · 선분 사각형.
 *
 * SceneComposer.ts 의 createSceneComposer 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 여러 단계에 걸쳐 바뀌는 `let` 상태는 `st` 객체의
 * 속성으로 바뀌었고(`x` → `st.x`), 그 밖의 이름은 앞 단계가 돌려준 `c` 에서 받습니다. 그림 고정 시험: tools/audit/golden-volsky.js.
 */
import * as THREE from 'three';
import { createComposerMaterials } from './SceneComposerMaterials';
import type { CmpC0 } from './SceneComposerShared';
import { BloomConfig, GodRayConfig, DEFAULT_DITHER, BLIT_FRAG, EXT_MASK_FRAG, EXT_FRONT_FRAG, UPSCALE_FRAG } from './SceneComposerCore';

export function runCmpStage0(c: CmpC0) {
  const { width, height, softScale, bloomCfg, rayCfg, ditherAmount } = c;
  const vst = {} as {
  fullW: number;
  fullH: number;
  pixelRows: number;
  pixelFactor: number;
  renderScale: number;
  w: number;
  h: number;
  terrainScale: number;
  scale: number;
  dither: number;
  antiAlias: boolean;
  sunDirWorld: THREE.Vector3 | null;
  sunAltDeg: number;
  rayGain: number;
  terrainDistOn: boolean;
  terrainLitOn: boolean;
  volumetricDenoise: boolean;
  interacting: boolean;
  baseCatmull: number;
  lastTerrainPassKey: string;
  lastTerrainLitState: boolean;
  externalSky: THREE.Texture | null;
  staggeredCompile: boolean;
  hasRenderedToScreen: boolean;
  deferredLastFrame: boolean;
  shimmerAmt: number;
  shimmerTime: number;
  distPrepared: boolean;
};

  // 화면(드로잉 버퍼) 크기와, 실제로 그리는 **내부** 크기. 도트 모드(§97)가 꺼져 있으면 같습니다.
  vst.fullW = Math.max(1, Math.floor(width));
  vst.fullH = Math.max(1, Math.floor(height));
  vst.pixelRows = 0;
  vst.pixelFactor = 1;
  vst.renderScale = 1;
  vst.w = vst.fullW;
  vst.h = vst.fullH;
  vst.terrainScale = 1;
  // 도트 한 칸 = 화면 **정수** 화소(pixelFactor). 화면 높이가 줄 수의 배수가 아니면 그냥 늘릴 때
  // 도트가 4·5화소로 섞여 줄무늬가 생깁니다. 줄 수는 요청에 가장 가까운 정수 배율에서 나옵니다.
  // 도트 모드가 아니고 renderScale < 1 이면 전체 씬을 축소 캔버스(fullW*renderScale × fullH*renderScale)에 그린 뒤 지터 확대합니다.
  const fitInternal = () => {
    if (vst.pixelRows > 0 && vst.pixelRows < vst.fullH) {
      vst.pixelFactor = Math.max(2, Math.round(vst.fullH / vst.pixelRows));
      vst.h = Math.ceil(vst.fullH / vst.pixelFactor);
      vst.w = Math.ceil(vst.fullW / vst.pixelFactor);
    } else if (vst.renderScale < 0.995) {
      vst.pixelFactor = 1;
      vst.w = Math.max(1, Math.round(vst.fullW * vst.renderScale));
      vst.h = Math.max(1, Math.round(vst.fullH * vst.renderScale));
    } else {
      vst.pixelFactor = 1;
      vst.w = vst.fullW; vst.h = vst.fullH;
    }
  };
  vst.scale = Math.max(1, softScale);
  const bloom: BloomConfig = { ...bloomCfg };
  const rays: GodRayConfig = { ...rayCfg };
  vst.dither = Math.max(0, ditherAmount);
  vst.antiAlias = false;

  vst.sunDirWorld = null;
  vst.sunAltDeg = 90;
  vst.rayGain = 0;
  const sunPoint = new THREE.Vector3();
  const sunView = new THREE.Vector3();

  const rtOptions: THREE.RenderTargetOptions = {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
  };

  const softW = () => Math.max(1, Math.round(vst.w / vst.scale));
  const softH = () => Math.max(1, Math.round(vst.h / vst.scale));

  const bloomW = () => Math.max(1, Math.round(vst.w / Math.max(1, bloom.scale)));
  const bloomH = () => Math.max(1, Math.round(vst.h / Math.max(1, bloom.scale)));

  const rtSky = new THREE.WebGLRenderTarget(softW(), softH(), rtOptions);
  const rtCloud = new THREE.WebGLRenderTarget(softW(), softH(), rtOptions);
  const rtCloudBelow = new THREE.WebGLRenderTarget(softW(), softH(), rtOptions);
  // §117 지형 거리 판 — 부호화한 거리를 담으므로 걸러 섞으면 안 됩니다(최근접). 지형 격자는 한 메시 안에서
  // 앞뒤 능선이 겹치므로 깊이 버퍼로 가장 가까운 것을 남깁니다. **원해상도**입니다 — 구름(저해상도)은 제 화소
  // 가운데에서 읽고, 구름을 늘리는 합성이 원해상도 화소마다 같은 쪽 표본을 고를 때도 씁니다.
  const rtDist = new THREE.WebGLRenderTarget(vst.w, vst.h, {
    ...rtOptions, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true,
  });
  vst.terrainDistOn = false;
  // §129 지형 빛 판(알베도·햇빛 몫, 8비트 — 값이 0~1). 거리 판과 같은 원해상도·최근접·깊이 버퍼(앞 능선이 이김).
  // §157 + TBDR 최적화: 출력이 **셋**입니다(count: 3) — 0: sqrt(알베도)·해 몫, 1: 하늘빛 몫·젖음·구름 투과(terrainLook.ts LIT2_ENCODE_GLSL),
  //   2: 지형 거리(terrainDistEncode). 볼륨 하늘에서 지형 빛 판을 켤 때 별도 rtDist 패스 없이 MRT×3 단일 패스로 거리까지 함께 그립니다.
  const rtLit = new THREE.WebGLRenderTarget(vst.w, vst.h, {
    ...rtOptions, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true, count: 3,
  });
  vst.terrainLitOn = false;
  const activeDistTex = () => (vst.terrainLitOn ? rtLit.textures[2] : rtDist.texture);
  // §140 볼륨 하늘 알갱이 지우기 — 원해상도 externalSky 에서는 중복 필터를 건너뛰어 기본 끔.
  vst.volumetricDenoise = false;
  vst.interacting = false;
  vst.baseCatmull = 1;
  vst.lastTerrainPassKey = '';
  vst.lastTerrainLitState = false;
  /** §126.7 밖에서 그린 하늘(선형 색 + 알파 = 구름 불투명도, §127). null 이면 하늘돔 층을 그립니다. */
  vst.externalSky = null;
  /**
   * 블룸을 켜면 씬을 화면이 아니라 여기에 그립니다 — 밝은 부분을 뽑으려면
   * 완성된 그림을 **다시 읽어야** 하는데, 기본 프레임버퍼는 그럴 수
   * 없습니다. 블룸이 꺼져 있으면 이 버퍼는 쓰이지 않습니다.
   */
  /**
   * ⚠ **씬 버퍼만 깊이를 가집니다.**
   *
   * 나머지 버퍼는 전면 사각형을 한 번 칠할 뿐이라 깊이가 필요 없습니다.
   * 그런데 씬 버퍼는 다릅니다 — 여기에 지형·태양·달·별이 함께 그려집니다.
   *
   * 깊이 없이 두면 순서가 **화가 알고리즘뿐**인데, three.js 는 불투명을
   * 전부 그린 뒤 투명을 그리고 `renderOrder` 는 각 큐 안에서만 정렬합니다.
   * 태양은 `transparent: true` 이고 지형은 불투명이므로, 태양의
   * `renderOrder = -0.55`("지형보다 뒤에 그려야 땅 뒤에서 솟아오릅니다")가
   * **의도대로 동작한 적이 없었습니다.** 태양의 `depthTest: true` 도 깊이
   * 버퍼가 없어 무의미했습니다.
   *
   * 잰 것(`verify-terrain-occlusion.js`, 8° 능선 아래 5.98° 태양):
   * 산이 있으나 없으나 태양 밝기가 248.25 로 **같았습니다.**
   *
   * 깊이를 켜면 `depthTest: true` 인 것들(태양·달·빌보드·천체경로)이 지형과
   * 제대로 겨룹니다 — 이 파일 머리말이 원래 그렇게 적고 있습니다
   * ("빌보드는 `depthTest: true`라 지형과 깊이 비교를 합니다").
   */
  const rtSceneOptions: THREE.RenderTargetOptions = { ...rtOptions, depthBuffer: true };
  const rtScene = new THREE.WebGLRenderTarget(vst.w, vst.h, rtSceneOptions);
  const rtBloomA = new THREE.WebGLRenderTarget(bloomW(), bloomH(), rtOptions);
  const rtBloomB = new THREE.WebGLRenderTarget(bloomW(), bloomH(), rtOptions);
  /**
   * 광선 버퍼. 블룸의 흐리기가 `rtBloomA`를 덮어쓰기 때문에 따로 둡니다 —
   * 광선은 **흐려지기 전의** 밝은 부분에서 뽑아야 살이 살아 있습니다.
   */
  const rtRay = new THREE.WebGLRenderTarget(bloomW(), bloomH(), rtOptions);

  const {
    quad, blitCam, opaqueMat, overMat, extMaskMat, extFrontMat,
    brightMat, blurMat, rayMat, bloomMat, fxaaMat, opaqueQuad,
    overQuad, extMaskQuad, extFrontQuad, fxaaQuad, copyMat, copyQuad,
    brightQuad, blurQuad, rayQuad, bloomQuad, accumBlendMat, accumResolveMat,
    accumBlendQuad, accumResolveQuad,
  } = createComposerMaterials({ bloom, rays, dither: vst.dither, defaultDither: DEFAULT_DITHER, frag: { BLIT_FRAG, EXT_MASK_FRAG, EXT_FRONT_FRAG, UPSCALE_FRAG }, w: vst.w, h: vst.h });

  /**
   * **도트 모드**(§97) — 장면 전체를 세로 `pixelRows` 화소로 그리고, 화면에는 **최근접**으로
   * 늘려 네모 화소 그대로 올립니다. 분석용 판(320px)을 크게 볼 때의 그 느낌입니다.
   * 합성 경로의 마지막 출력(원래 화면)을 이 버퍼로 돌리고, 끝에서 한 번 늘립니다.
   * 지형·태양이 여기 직접 그려질 수 있으므로 깊이가 필요합니다.
   */
  const rtPixel = new THREE.WebGLRenderTarget(vst.w, vst.h, {
    ...rtOptions, depthBuffer: true,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
  });

  const blitScene = new THREE.Scene();

  return { fitInternal, bloom, rays, sunPoint, sunView, rtOptions, softW, softH, bloomW, bloomH, rtSky, rtCloud, rtCloudBelow, rtDist, rtLit, activeDistTex, rtSceneOptions, rtScene, rtBloomA, rtBloomB, rtRay, quad, blitCam, opaqueMat, overMat, extMaskMat, extFrontMat, brightMat, blurMat, rayMat, bloomMat, fxaaMat, opaqueQuad, overQuad, extMaskQuad, extFrontQuad, fxaaQuad, copyMat, copyQuad, brightQuad, blurQuad, rayQuad, bloomQuad, accumBlendMat, accumResolveMat, accumBlendQuad, accumResolveQuad, rtPixel, blitScene, vst };
}
export type CmpC1 = CmpC0 & ReturnType<typeof runCmpStage0>;
