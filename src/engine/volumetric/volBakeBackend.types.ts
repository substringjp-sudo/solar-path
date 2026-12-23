/**
 * volBakeBackend.types.ts — 볼륨 굽기·동기화·파이프라인·컴파일 플랫폼 백엔드 공통 타입.
 */
import type { Camera, Material, Scene, Texture, TextureDataType, Uniform, WebGLRenderer } from 'three';
import type { EffectComposer, EffectPass } from 'postprocessing';
import type { NativeAerialPerspectiveEffect, NativeCloudState } from '../atmosphere';
import type { LightingFixFlags } from './lightingFix';
import type { VolSurfacePass } from './volSurfacePass';
import type { LayerReader } from './volumetricBakeSave';
import type { VolWebComposer } from './volWebComposer';

export type VolPassTarget = {
  label: string;
  scene: Scene;
  camera: Camera;
  material: Material;
  /** 첫 화면은 이 패스 없이 먼저 그려도 됨(구름 행진 · 정리). */
  deferrable?: boolean;
};

export type PrecompileStepResult = {
  compiled: number;
  remaining: number;
  done: boolean;
};

export type VolDiagState = {
  on: boolean;
  frames: number;
  acc: Record<string, number>;
};

export type VolPipelineInput = {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: Camera;
  width: number;
  height: number;
  composerBufType: TextureDataType;
  aerial: NativeAerialPerspectiveEffect;
  clouds: NativeCloudState;
  customCloudTexture: Texture | null;
  lightingFlags: LightingFixFlags;
  inlineToneMapping: unknown;
  toneMapping: unknown;
  inlineToneOn: Uniform<number>;
  meterGainTex: Uniform<Texture | null>;
  meterGainOn: Uniform<number>;
  uToneChroma: Uniform<number>;
  uToneSunAlt: Uniform<number>;
  volDiag: VolDiagState;
  ckpt: (label: string) => void;
};

export type VolPipelineResult = {
  composer: EffectComposer | null;
  mainEffectPass: EffectPass | null;
  tonePass: EffectPass | null;
  volSurfacePass: VolSurfacePass | null;
  volWebComposer: VolWebComposer | null;
};

export interface VolBakeBackend {
  readonly name: 'web' | 'native';
  readonly saveDiskBakeCache: boolean;
  /** 구운 노이즈·대기 표를 저장하려고 GPU 에서 읽는 방식(웹: PBO 비동기, 앱: 동기). */
  readonly readLayers: LayerReader;
  logDiag(stage: string): void;
  isContextLost(gl: WebGL2RenderingContext | WebGLRenderingContext | null | undefined): boolean;
  yieldGpuFrame(): Promise<void>;
  prebakeProcedural3DSliced(renderer: WebGLRenderer, proc: unknown, layersPerSlice: number): Promise<void>;
  createPipeline(input: VolPipelineInput): VolPipelineResult;
  precompileStep(renderer: WebGLRenderer, targets: VolPassTarget[], maxPerFrame?: number): PrecompileStepResult;
}
