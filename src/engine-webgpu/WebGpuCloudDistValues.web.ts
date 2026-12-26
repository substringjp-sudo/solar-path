/**
 * WebGpuCloudDistValues.web.ts — 구름 분포 셰이더에 넣는 값. 앱(WebGL2)이 재질에 값을 넣는 함수들을 **그대로** 불러 같은 숫자를 만듦.
 */
import { Vector2, Vector3, Vector4, type Texture } from 'three';
import type { MacroBand } from '../engine/volumetric/volumetricCache';
import type { GenusLayer } from '../engine/volumetric/cloudGenusParams';
import { setGenusUniforms } from '../engine/volumetric/cloudGenusShaders';
import { GENUS_LS_AMT, flowParam, setFlowUniforms, setGenusDrift, setGenusLife } from '../engine/volumetric/cloudFlowShader';
import { setCellUniforms, type cellLanes } from '../engine/volumetric/cloudCells';
import { createDistBakeUniforms } from '../engine/volumetric/customCloudDistBake';
import { macroMixAt } from '../engine/volumetric/macroInput';
import { GENUS_TILE_KM } from '../engine/volumetric/volumetricSceneCore';
import type { GeneratedPass } from './shaders/cloudWeather.generated';

export type Lane4<T> = [T, T, T, T];

/** 층 목록에서 바로 나오는 값(매 분 바뀜). */
export interface CloudDistLayers {
  gl: (GenusLayer | null)[];
  density: Lane4<number>;
  profile: Lane4<readonly [number, number, number, number]>;
  minM: Lane4<number>;
  maxM: Lane4<number>;
  ice: Lane4<number>;
  densPow: Lane4<number>;
  turbulence: Lane4<number>;
  band: Lane4<MacroBand | null>;
  driftKm: Lane4<[number, number] | null>;
  cells: ReturnType<typeof cellLanes>;
  waveOn: boolean;
  moisture: number;
  convection: number;
}

/** 넓은 운량 장의 입력(시간 칸마다 바뀜). */
export interface CloudDistMacro {
  key: string;
  /** A|B 를 나란히 놓은 2n × n RGBA8 */
  pair: Uint8Array;
  n: number;
  /** 레인별 운량 → 문턱 표 */
  lut: Uint8Array;
  extentKm: number;
  spanMs?: [number, number];
  bands: readonly MacroBand[];
  thermo: { n: number; rgba: Uint8Array } | null;
}

type U = { value: unknown };
const V4 = [
  'genusOn', 'genusMode', 'genusBase', 'genusTop', 'genusEdge', 'genusAO', 'genusThru', 'genusBeamTransmittance', 'genusBeamTop',
  'genusFloor', 'genusWisp', 'genusThin', 'genusTauVar', 'genusErode', 'genusCarve', 'genusDriftU', 'genusDriftV', 'genusDriftKmU', 'genusDriftKmV',
  'genusLife', 'genusCycle', 'genusCycleAmp', 'cellAmp', 'cellLamKm', 'cellDir',
] as const;

const set4 = (u: U, v: readonly number[]) => (u.value as Vector4).set(v[0], v[1], v[2], v[3]);

export function createCloudDistValues() {
  const g: Record<string, U> = { genusLifeW: { value: 0 } };
  for (const k of V4) g[k] = { value: new Vector4() };
  const mat = { uniforms: g } as never;
  const vec = (): U => ({ value: new Vector4() });
  const u: Record<string, U> = {
    ...createDistBakeUniforms(null as unknown as Texture),
    uGenusOn: g.genusOn, uGenusMode: g.genusMode, uGenusBase: g.genusBase, uGenusTop: g.genusTop, uGenusEdge: g.genusEdge,
    uGenusFloor: g.genusFloor, uWisp: g.genusWisp, uThin: g.genusThin, uTauVar: g.genusTauVar, uErode: g.genusErode, uCarve: g.genusCarve,
    uDriftU: g.genusDriftU, uDriftV: g.genusDriftV, uDriftKmU: g.genusDriftKmU, uDriftKmV: g.genusDriftKmV,
    uLife: g.genusLife, uLifeW: g.genusLifeW, uCycle: g.genusCycle, uCycleAmp: g.genusCycleAmp,
    uCellAmp: g.cellAmp, uCellLamKm: g.cellLamKm, uCellDir: g.cellDir,
    uDensityScales: vec(), uIceFrac: vec(), uDensPow: vec(), uTurbulence: vec(), uMacroBandIdx: vec(),
    uMinHeightsM: vec(), uMaxHeightsM: vec(), uProfExpTerms: vec(), uProfExponents: vec(), uProfLinearTerms: vec(), uProfConstTerms: vec(),
    // 예보 시각(장면 시각)에 자리가 맞는 격자를 시간으로 섞어 쓰므로 더 밀지 않음(앱의 macroSpanMs 경로와 같음)
    uMacroDriftU: vec(), uMacroDriftV: vec(),
    uMacroOn: { value: 0 }, uMacroMix: { value: 0 }, uMacroExtentM: { value: 768000 }, uMacroTexInfo: { value: new Vector2(0, 0) },
    uTileM: { value: GENUS_TILE_KM * 1000 }, uSheetOn: { value: 1 }, uLsAmt: { value: GENUS_LS_AMT }, uWaveOn: { value: 0 },
    uPixelAngle: { value: 0.0015 }, uOriginM: { value: new Vector3() }, uDistBakeSize: { value: new Vector2() },
    tWeather: { value: null }, tMacro: { value: null }, tMacroLut: { value: null },
  };
  const winds: Record<MacroBand, [number, number]> = { low: [0, 0], mid: [0, 0], high: [0, 0] };

  return {
    u,
    winds,
    /** 층 값(매 분). */
    setLayers(L: CloudDistLayers, macro: CloudDistMacro | null) {
      setGenusUniforms(mat, L.gl);
      setFlowUniforms(mat, L.gl, { density: true, uv: true }, GENUS_TILE_KM);
      setCellUniforms(mat, L.cells);
      set4(u.uDensityScales, L.density);
      set4(u.uIceFrac, L.ice);
      set4(u.uDensPow, L.densPow);
      set4(u.uTurbulence, L.turbulence);
      set4(u.uMinHeightsM, L.minM);
      set4(u.uMaxHeightsM, L.maxM);
      set4(u.uProfExpTerms, L.profile.map((p) => p[0]));
      set4(u.uProfExponents, L.profile.map((p) => p[1]));
      set4(u.uProfLinearTerms, L.profile.map((p) => p[2]));
      set4(u.uProfConstTerms, L.profile.map((p) => p[3]));
      set4(u.uMacroBandIdx, L.band.map((b) => (b && macro?.bands.includes(b) ? (b === 'low' ? 0 : b === 'mid' ? 1 : 2) : -1)));
      u.uWaveOn.value = L.waveOn ? 1 : 0;
      u.uMacroOn.value = macro ? 1 : 0;
      if (macro) u.uMacroExtentM.value = macro.extentKm * 1000;
      for (const b of ['low', 'mid', 'high'] as const) {
        const i = L.gl.findIndex((x, k) => x && L.band[k] === b);
        winds[b] = i < 0 ? [0, 0] : [flowParam(L.gl[i]!, 'windU', 0), flowParam(L.gl[i]!, 'windV', 0)];
      }
    },
    /** 시각에 따라 움직이는 값(매 프레임). */
    setTime(L: CloudDistLayers, macro: CloudDistMacro | null, sceneMs: number, dateMs: number) {
      setGenusDrift(mat, L.gl, (dateMs - sceneMs) / 1000, GENUS_TILE_KM, L.driftKm);
      setGenusLife(mat, dateMs / 1000, L.gl);
      u.uMacroMix.value = macro ? macroMixAt(new Date(dateMs), macro.spanMs) : 0;
    },
  };
}
export type CloudDistValues = ReturnType<typeof createCloudDistValues>;

/** 이름으로 찾은 값을 셰이더 칸에 채움(레인 넷짜리는 lane 번째 묶음). */
export function packUniforms(pass: GeneratedPass, get: (name: string) => unknown, out: Float32Array, lane = 0): Float32Array {
  for (const [name, [slot, size]] of Object.entries(pass.uniforms)) {
    const v = get(name);
    const o = (lane * pass.stride + slot) * 4;
    if (typeof v === 'number') out[o] = v;
    else {
      const a = Array.isArray(v) ? (v as number[]) : (v as { toArray(): number[] } | undefined)?.toArray();
      if (!a) throw new Error(`구름 분포 값이 없음: ${name}`);
      for (let i = 0; i < size; i++) out[o + i] = a[i];
    }
  }
  return out;
}
