/**
 * volumetricSceneShared.ts — createVolumetricScene 단계 함수들이 같이 쓰는 인자 타입(옵션 · 첫 입력).
 * volumetricScene.ts 에서 그대로 옮긴 것(2026-12-09 분해). 그림 고정 시험: tools/audit/golden-volsky.js.
 */
import { WebGLRenderer } from 'three';
import type { VolumetricOptions } from './volumetricSceneCore';

export type CreateVolumetricOptions = Partial<VolumetricOptions> & {
    /** 하네스 전용 — 미리 만든 대기 표(takram PrecomputedTexturesLoader). 없으면 기기에서 만듭니다. */
    precomputed?: Record<string, unknown>;
    /**
     * §128 대기 표를 파장 15개로(Bruneton 의 휘도 미리 계산). 3파장 표는 박명 하늘이 자주색이 됩니다(spectralAtmosphere.ts).
     * 기본 켬. 미리 만든 표(`precomputed`, takram 자산 = 3파장)를 넘기면 끕니다.
     */
    spectral?: boolean;
    /**
     * §128 해 직달빛·대기 원근 투과율을 태양 분광 × 등색 함수 가중 평균으로(기본 켬). 끄면 원 모형처럼 680·550·440nm 인데,
     * 휘도 표에서 그 투과율을 빼는 대기 원근이 먼 구름 아래 지평선을 청록색으로 남깁니다.
     */
    effectiveTransmittance?: boolean;
    /**
     * 진단 전용(2026-11-30, 기본 없음): 폰 GL 차이를 맥북에서 흉내. expo-gl 은 드라이버와 무관하게 OES_texture_float_linear 를 '있음'으로
     * 끼워 넣어(EXGLNativeContext.cpp) takram 이 대기 표를 RGBA32F + 선형으로 만듦. 드라이버가 실제로 32비트 선형을 못 하면 최근접 표본 또는 불완전 텍스처(0).
     *  'half' 정직한 경로(RGBA16F 표) · 'nearest' 32비트 표를 최근접으로 표본.
     */
    debugAtmosLut?: 'half' | 'nearest';
    /** 진단(2026-11-30): 해 쪽 추적 셰이더 변형(cloudGenus `SunMarchVariant`) — 폰 Adreno 가르기용. */
    debugSunMarch?: 0 | 1 | 2 | 3 | 4;
  };

/** 단계 함수들의 첫 입력 — createVolumetricScene 이 받은 인자. */
export interface VolC0 { renderer: WebGLRenderer; width: number; height: number; options: CreateVolumetricOptions; }
