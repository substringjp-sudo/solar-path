/**
 * volumetricSceneBake.ts — createVolumetricScene 의 한 덩어리: 해 쪽 굽기 · 3D 잡음 캐시 · 대기 표 · 합성기 · 컴파일.
 *
 * volumetricScene.ts 의 createVolumetricScene 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 여러 단계에 걸쳐 바뀌는 `let` 상태는 `st` 객체의
 * 속성으로 바뀌었고(`x` → `st.x`), 그 밖의 이름은 앞 단계가 돌려준 `c` 에서 받습니다. 그림 고정 시험: tools/audit/golden-volsky.js.
 */
import { Camera, Texture, Data3DTexture, DataTexture, FloatType, HalfFloatType, LinearFilter, LinearMipMapLinearFilter, Material, NearestFilter, NoColorSpace, PerspectiveCamera, RedFormat, RepeatWrapping, RGBAFormat, Scene, Uniform, UnsignedByteType, WebGLRenderer, WebGLArrayRenderTarget } from 'three';
import { EffectComposer, EffectPass, RenderPass, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import {
  CLOUD_SHAPE_DETAIL_TEXTURE_SIZE,
  CLOUD_SHAPE_TEXTURE_SIZE,
  NativeAtmosphereLutGenerator,
  NativeCloudShape,
  type NativeAtmosphereLutTextures,
} from '../atmosphere';
import { atmosGeneratorCache, cloudNoiseCache, getNoiseDiskCacheAdapter, hashString32, LUT_CACHE_VERSION, LUT_MAGIC, LUT_RT_FIELDS, NOISE_CACHE_HEADER, NOISE_CACHE_MAGIC, NOISE_CACHE_NAME, restoreLutTextures } from './volumetricCache';
import { patchSpectralGenerator, renderAtmosphere, spectralBatches } from './spectralAtmosphere';
import { setTsunShader, setTsunUniforms } from './cloudGenusShaders';
import { measureIlluminance } from './illuminanceProbe';
import { glLinkMark } from '../../utils/perf/glCallStats';
import { compileSingleMaterial, compileSingleMaterialAsync, isMaterialCompiled, isMaterialCompiling } from '../../utils/perf/staggeredShaderCompiler';
import { isStartupPrewarmBoost } from '../../utils/time/sliderSettle';
import { volumetricStats } from '../../utils/perf/volumetricGovernor';
import { archWeight, checkTsunSamplerBudget, tsunUniformValues, validateTsunAtlas } from './cloudTsun';
import { perfMark, perfBegin, perfEnd } from '../../utils/perf/appPerf';
import { initWebglCapabilities, pickRenderTargetType } from '../../utils/perf/webglCapabilities';
import type { VolC1 } from './volumetricSceneSetup';
import { illuminanceTable, setIlluminanceTable } from './volumetricSceneCore';
import { HAZE_SCALE_HEIGHT_KM } from '../../utils/weather/sunVisibility';
import { createVolSurfacePass, type VolSurfacePass } from './volSurfacePass';
import { createVolWebComposer, type VolWebComposer } from './volWebComposer';

export async function runVolStage1(c: VolC1) {
  const { clouds, bakeActive, applySunMarch, applyCloudLight, bakeEnabled, opt, renderer, ptimeReport, ckpt, options, atmosphereParams, aerial, scene, camera, width, height, physLight, customCloudPass, lightingFlags, vst } = c;

  // §179 T_sun(하네스 전용, 기본 끔) — 구름 패스 재질만. 글자는 tsun 1 이고 해 ≤ shadowMinSunDeg(lastShadow === false)일 때만 들어갑니다(v2.1 eng m2:
  // 위에서는 C0ps 글자와 바이트 같음). 아틀라스는 setTsunAtlas 로 받고, 없거나 옵션과 안 맞으면 gTsunOn 0(= C0ps 빛) — 하네스가 tsunInfo 로 확인.
  vst.tsunAtlas = null;
  vst.tsunAtlasValid = false;
  vst.tsunReason = null;
  vst.tsunSamplers = null;
  vst.tsunArchW = 0;
  /** applyScene 마다 1 씩 — 다른 장면에서 지은 아틀라스를 걸지 않게(cloudTsun.ts D11). */
  vst.sceneSerial = 0;
  /** §173 관측점의 종류 평면 좌표(km) = weatherOffsetKm ?? camKm ?? 0 — 아틀라스 중심(하네스 구축 입력). */
  vst.tsunObsKm = [0, 0];
  /** 2026-11-26 기기 진단 — 구름 패스 프로그램의 활성 샘플러 수와 기기 한도(개발 패널에 표시). 한도를 넘으면 기기마다 그림이 깨지거나 엉뚱한 텍스처를 읽습니다. */

  // 자체 2패스 엔진 전용 모드: Legacy SunBake / ShadowPass 몽키패치 제거 (VolC2 호환 no-op 유지)
  const bakeUniformRe = /^$/;
  const bakeSignature = (): string => '';
  const bakeFlip = () => {};
  const invalidateBake = () => {};
  const releaseBakeRTs = () => {};
  const stepSunBake = () => {};
  vst.samplerProbeN = 0;
  const probeSamplers = () => {
    try {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      volumetricStats.texUnits = Number(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)) || 0;
      const props = (renderer as unknown as { properties: { get(o: object): { currentProgram?: { program?: WebGLProgram } } } }).properties;
      const targetMat = opt.cloudEngine === 'custom'
        ? (customCloudPass.getCompileTargets()[0]?.material as unknown as object)
        : (clouds.cloudsPass.currentMaterial as unknown as object);
      const prog = targetMat ? props.get(targetMat)?.currentProgram?.program : undefined;
      if (!prog) return;
      const n = Number(gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS)) || 0;
      const samplerTypes: number[] = [gl.SAMPLER_2D, gl.SAMPLER_3D, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_CUBE, gl.SAMPLER_2D_SHADOW];
      let c = 0;
      for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(prog, i); if (u && samplerTypes.includes(u.type)) c += u.size; }
      volumetricStats.cloudSamplers = c;
    } catch { /* 진단 전용 — 실패해도 그리기에는 영향 없음 */ }
  };
  const maxTextureUnits = () => (renderer.capabilities as unknown as { maxTextures?: number } | undefined)?.maxTextures;
  const applyTsun = () => {
    const mat = clouds.cloudsPass.currentMaterial as never;
    if (opt.tsun !== 1 && opt.tsunRef !== 0) {
      // §179 WP6 REF 팔(REF_v2·REF_val): 아틀라스·텍스처·샘플러 없음 — gTsunOn 1, 무차별 행진 보폭·끝은 균일변수. 글자는 T 팔과 같은 불리언(해 ≤ shadowMinSunDeg).
      vst.tsunSamplers = null; vst.tsunAtlasValid = false; vst.tsunReason = null; vst.tsunArchW = 0;
      setTsunUniforms(mat, tsunUniformValues(null, 0, 0, { stepM: opt.tsunRefStepM, rangeKm: opt.tsunRangeKm }));
      setTsunShader(mat, vst.lastShadow === false ? { arch: false, ref: opt.tsunRef, debug: opt.tsunDebug === 1 ? 1 : 0 } : null);
      return;
    }
    if (opt.tsun !== 1) {
      vst.tsunSamplers = null; vst.tsunAtlasValid = false; vst.tsunReason = 'tsun 0'; vst.tsunArchW = 0;
      setTsunShader(mat, null);
      return;
    }
    // WP0: 정적 샘플러 수 + 1 > MAX_TEXTURE_IMAGE_UNITS 면 throw(하네스 — 조용히 끄지 않음).
    vst.tsunSamplers = checkTsunSamplerBudget(vst.curQuality, maxTextureUnits());
    let atlas = vst.tsunAtlas;
    vst.tsunReason = atlas ? null : 'no atlas';
    if (atlas) {
      try { validateTsunAtlas(atlas, opt, vst.sceneSerial); } catch (e) { atlas = null; vst.tsunReason = (e as Error).message; }
    }
    vst.tsunAtlasValid = !!atlas;
    vst.tsunArchW = opt.archLight === 1 ? archWeight(vst.lastSunAltForLight) : 0;
    setTsunUniforms(mat, tsunUniformValues(atlas, vst.tsunArchW, opt.archNoT));   // 값 먼저 — 글자를 넣을 때 이 값으로 균일변수를 만듦
    setTsunShader(mat, vst.lastShadow === false ? { arch: opt.archLight === 1, ...(opt.tsunDebug === 1 ? { debug: 1 as const } : {}) } : null);
  };
  const baseWeatherRepeat = clouds.localWeatherRepeat.clone();
  ptimeReport();
  ckpt('셰이더 패치 끝');
  const isWebEnv = typeof window !== 'undefined' && typeof document !== 'undefined';
  const yieldGpuFrame = () =>
    isWebEnv && typeof requestAnimationFrame === 'function'
      ? new Promise<void>(r => {
          let done = false;
          const fin = () => { if (!done) { done = true; r(); } };
          requestAnimationFrame(fin);
          setTimeout(fin, 64);
        })
      : new Promise<void>(r => setTimeout(r, 16));
  const waitWebGpuFence = async (gl: WebGL2RenderingContext | null | undefined) => {
    if (!gl || gl.isContextLost?.()) return;
    if (typeof gl.fenceSync !== 'function' || typeof gl.getSyncParameter !== 'function') {
      gl.flush?.();
      await yieldGpuFrame();
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!sync) {
      await yieldGpuFrame();
      return;
    }
    try {
      const deadline = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 1800;
      while (true) {
        await yieldGpuFrame();
        if (gl.isContextLost?.()) return;
        const status = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (status === gl.SIGNALED) return;
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (now >= deadline) return;
      }
    } finally {
      try { gl.deleteSync(sync); } catch { /* ignore */ }
    }
  };
  // CloudShape(144³) · CloudShapeDetail(32³) 는 기본 render() 가 한 프레임에 144번의 3D 노이즈 드로우콜을 몰아서 던져
  // 첫 렌더 프레임에서 Adreno GPU 큐가 2~3초 멈추거나(HWUI Davey!) Windows D3D11 TDR을 유발합니다. 프레임 단위로 잘라 미리 구워 둡니다.
  const prebakeProcedural3DSliced = async (proc: unknown, layersPerSlice = 16) => {
    const p = proc as {
      size?: number;
      needsRender?: boolean;
      material?: { uniforms?: { layer?: { value: number } } };
      mesh?: unknown;
      scene?: unknown;
      renderTarget?: unknown;
      camera?: unknown;
    };
    if (
      !p || !p.needsRender || typeof p.size !== 'number' || !p.material?.uniforms?.layer ||
      (!p.scene && !p.mesh) || !p.renderTarget || !p.camera || typeof renderer.getRenderTarget !== 'function'
    ) {
      return;
    }
    p.needsRender = false;
    const gl = renderer.getContext?.() as WebGL2RenderingContext | undefined;
    if (isWebEnv) await yieldGpuFrame();
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      let step = Math.max(1, layersPerSlice);
      let sinceFence = 0;
      let chunkStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
      for (let layer = 0; layer < p.size; layer++) {
        if (gl?.isContextLost?.()) {
          throw new Error('WebGL context lost during 3D cloud noise prebake');
        }
        p.material.uniforms.layer.value = layer / p.size;
        renderer.setRenderTarget(p.renderTarget as never, layer);
        renderer.render((p.scene ?? p.mesh) as never, p.camera as never);
        sinceFence++;
        const isLast = layer + 1 >= p.size;
        if (sinceFence >= step || (isWebEnv && isLast)) {
          renderer.setRenderTarget(prevTarget);
          renderer.autoClear = prevAutoClear;
          if (isWebEnv) {
            await waitWebGpuFence(gl);
            const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - chunkStart;
            if (elapsed > 150 && step > 1) step = Math.max(1, step >> 1);
            chunkStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
          } else {
            gl?.flush?.();
            await yieldGpuFrame();
          }
          sinceFence = 0;
          if (!isLast) renderer.autoClear = false;
        }
      }
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
    }
  };

  /** 파일에서 복원: 기존(144³+32³+128²) 또는 경량(144³ 단독) 캐시 모두 지원. */
  const restoreNoise = (bytes: Uint8Array) => {
    const S = CLOUD_SHAPE_TEXTURE_SIZE, D = CLOUD_SHAPE_DETAIL_TEXTURE_SIZE, T = 128;
    const nS = S * S * S, nD = D * D * D, nT = T * T * 4;
    const isLegacy = bytes.length === NOISE_CACHE_HEADER + nS + nD + nT;
    const isShapeOnly = bytes.length === NOISE_CACHE_HEADER + nS;
    if (!isLegacy && !isShapeOnly) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, true) !== NOISE_CACHE_MAGIC || dv.getUint32(4, true) !== S) return null;
    const t = new Data3DTexture(bytes.slice(NOISE_CACHE_HEADER, NOISE_CACHE_HEADER + nS), S, S, S);
    t.format = RedFormat; t.type = UnsignedByteType;
    t.minFilter = LinearFilter; t.magFilter = LinearFilter;
    t.wrapS = t.wrapT = t.wrapR = RepeatWrapping;
    t.colorSpace = NoColorSpace; t.needsUpdate = true;
    return { shape: t };
  };
  /** 144³ 3D 구름 노이즈를 디스크에 저장(첫 실행 한 번). */
  const saveNoise = async (shape: NativeCloudShape) => {
    const noiseDiskCacheAdapter = getNoiseDiskCacheAdapter();
    if (!noiseDiskCacheAdapter) return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const S = shape.size;
    const nS = S * S * S;
    const out = new Uint8Array(NOISE_CACHE_HEADER + nS);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, NOISE_CACHE_MAGIC, true); dv.setUint32(4, S, true); dv.setUint32(8, 0, true); dv.setUint32(12, 0, true);
    const prev = renderer.getRenderTarget();
    const tmp = new Uint8Array(S * S * 4);
    for (let layer = 0; layer < S; layer++) {
      renderer.setRenderTarget(shape.renderTarget as never, layer);
      gl.readPixels(0, 0, S, S, gl.RGBA, gl.UNSIGNED_BYTE, tmp);
      const base = NOISE_CACHE_HEADER + layer * S * S;
      for (let i = 0, k = 0; i < S * S; i++, k += 4) out[base + i] = tmp[k];
      if ((layer + 1) % 24 === 0) {
        renderer.setRenderTarget(prev);
        await yieldGpuFrame();
      }
    }
    renderer.setRenderTarget(prev);
    noiseDiskCacheAdapter.write(NOISE_CACHE_NAME, out);
    perfMark('장면생성:3D 노이즈 파일에 저장', { MB: out.byteLength / 1048576 });
  };

  /** 방금 만든 대기 표를 렌더 타깃에서 읽어 파일에 저장(첫 실행 한 번). */
  const saveLutTextures = async (gen: NativeAtmosphereLutGenerator, name: string) => {
    const noiseDiskCacheAdapter = getNoiseDiskCacheAdapter();
    if (!noiseDiskCacheAdapter) return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const g = gen as unknown as Record<string, { width: number; height: number; depth?: number; isWebGL3DRenderTarget?: boolean } | undefined> & { type: number };
    const isHalf = g.type === HalfFloatType;
    const glType = isHalf ? 0x140b : gl.FLOAT;
    const entries: { slot: number; rt: { width: number; height: number; depth?: number; isWebGL3DRenderTarget?: boolean } }[] = [];
    LUT_RT_FIELDS.forEach((f, slot) => { const rt = g[f]; if (rt) entries.push({ slot, rt }); });
    const total = entries.reduce((a, e) => a + e.rt.width * e.rt.height * (e.rt.isWebGL3DRenderTarget ? (e.rt.depth ?? 1) : 1) * 4 * (isHalf ? 2 : 4), 0);
    const headLen = 12 + entries.length * 28;
    const out = new Uint8Array(headLen + total);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, LUT_MAGIC, true); dv.setUint32(4, isHalf ? 1 : 2, true); dv.setUint32(8, entries.length, true);
    const prev = renderer.getRenderTarget();
    let off = headLen;
    try {
      for (let k = 0; k < entries.length; k++) {
        const { slot, rt } = entries[k];
        const is3D = !!rt.isWebGL3DRenderTarget;
        const w = rt.width, h = rt.height, d = is3D ? (rt.depth ?? 1) : 1;
        const per = w * h * 4;
        const len = per * d * (isHalf ? 2 : 4);
        const e = 12 + k * 28;
        dv.setUint32(e, slot, true); dv.setUint32(e + 4, is3D ? 1 : 0, true);
        dv.setUint32(e + 8, w, true); dv.setUint32(e + 12, h, true); dv.setUint32(e + 16, d, true); dv.setUint32(e + 20, len, true);
        const view = isHalf ? new Uint16Array(out.buffer, off, per * d) : new Float32Array(out.buffer, off, per * d);
        for (let layer = 0; layer < d; layer++) {
          if (is3D) renderer.setRenderTarget(rt as never, layer); else renderer.setRenderTarget(rt as never);
          if (layer === 0) {
            const fmt = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT), typ = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE);
            if (isHalf && (fmt !== gl.RGBA || typ !== 0x140b)) { renderer.setRenderTarget(prev); return; }
          }
          const sub = view.subarray(layer * per, (layer + 1) * per);
          gl.readPixels(0, 0, w, h, gl.RGBA, glType, sub as ArrayBufferView);
          if (is3D && (layer + 1) % 8 === 0) { renderer.setRenderTarget(prev); await yieldGpuFrame(); }
        }
        off += len;
      }
    } finally {
      renderer.setRenderTarget(prev);
    }
    noiseDiskCacheAdapter.write(name, out);
    perfMark('장면생성:대기 표 파일에 저장', { MB: out.byteLength / 1048576 });
  };

  ckpt('노이즈 전');
  let cachedNoise = cloudNoiseCache.get(renderer);
  if (!cachedNoise) {
    const pNoise = perfBegin('장면생성:3D 노이즈 굽기');
    let restored: ReturnType<typeof restoreNoise> = null;
    const noiseDiskCacheAdapter = getNoiseDiskCacheAdapter();
    if (noiseDiskCacheAdapter) {
      try {
        const bytes = await noiseDiskCacheAdapter.read(NOISE_CACHE_NAME);
        if (bytes) restored = restoreNoise(bytes);
      } catch { /* 읽기 실패 → 굽기 */ }
    }
    if (restored) {
      cachedNoise = restored;
      cloudNoiseCache.set(renderer, cachedNoise);
      perfMark('장면생성:3D 노이즈 파일에서 복원');
    } else {
      const shape = new NativeCloudShape();
      const glCaps = initWebglCapabilities(renderer.getContext?.() as WebGL2RenderingContext);
      if (isWebEnv) console.log('[ForeScape WebGL Diag:vol-stage] noise-start');
      await prebakeProcedural3DSliced(shape, isWebEnv ? (glCaps.isSoftwareRenderer ? 1 : 4) : 16);
      await yieldGpuFrame();
      cachedNoise = { shape };
      cloudNoiseCache.set(renderer, cachedNoise);
      // 웹(Windows ANGLE/D3D11)에서는 144회 동기 gl.readPixels 리드백이 로딩을 크게 지연시키므로 저장을 생략합니다.
      if (!isWebEnv) { try { await saveNoise(shape); } catch { /* 저장 실패는 무시 */ } }
      if (isWebEnv) console.log('[ForeScape WebGL Diag:vol-stage] noise-done');
    }
    perfEnd(pNoise);
  }
  const ensureLegacyAuxNoise = () => {};
  clouds.shapeTexture = cachedNoise.shape;

  ckpt('노이즈 뒤');
  // 대기 표: 기기 GPU 에서 만듭니다(자산 25MB 를 싣지 않으려고). 하네스는 legacy 의 미리 만든 표를 넘겨 비교할 수 있습니다.
  // 한 번 만든 표는 파일에 보관해 다음 실행부터는 그대로 올립니다(위 LUT_CACHE_VERSION 설명).
  let generator: NativeAtmosphereLutGenerator | null = null;
  let lutTextures: NativeAtmosphereLutTextures | null = null;
  if (!options.precomputed) {
    const effTrans = options.effectiveTransmittance ?? true;
    const cacheKey = `${vst.spectral ? '15w' : '3w'}_${effTrans ? '1' : '0'}`;
    let mapForRenderer = atmosGeneratorCache.get(renderer);
    if (!mapForRenderer) {
      mapForRenderer = new Map();
      atmosGeneratorCache.set(renderer, mapForRenderer);
    }
    const cached = mapForRenderer.get(cacheKey);
    if (cached) {
      generator = cached.generator;
      lutTextures = cached.textures;
      if (!cached.spectral && vst.spectral) {
        vst.spectral = false;
        atmosphereParams.skyRadianceToRelativeLuminance.copy(renderAtmosphere(false).skyRadianceToRelativeLuminance);
      }
    } else {
      const wantSpectral = vst.spectral;
      let lutName = '';
      const noiseDiskCacheAdapter = getNoiseDiskCacheAdapter();
      if (noiseDiskCacheAdapter && !options.debugAtmosLut) {
        try {
          const sig = JSON.stringify([LUT_CACHE_VERSION, cacheKey, renderAtmosphere(wantSpectral), wantSpectral ? spectralBatches().map(b => [b.lambdas, b.transmittanceWeights, b.luminanceFromRadiance]) : 0]);
          lutName = `atmos_lut_${cacheKey}_${hashString32(sig)}.bin`;
          const bytes = await noiseDiskCacheAdapter.read(lutName);
          if (bytes) lutTextures = restoreLutTextures(bytes);
        } catch { /* 읽기 실패 → 새로 만듦 */ }
      }
      if (lutTextures) {
        mapForRenderer.set(cacheKey, { generator: null, textures: lutTextures, spectral: vst.spectral });
        perfMark('장면생성:대기 표 파일에서 복원');
      } else {
        const useHalfLut = options.debugAtmosLut === 'half' || (isWebEnv && !options.debugAtmosLut && (() => {
          const lutCaps = initWebglCapabilities(renderer.getContext() as WebGL2RenderingContext);
          return lutCaps.canRenderHalfFloat && lutCaps.canHalfFloatLinear;
        })());
        generator = useHalfLut ? new NativeAtmosphereLutGenerator(renderer, { type: HalfFloatType }) : new NativeAtmosphereLutGenerator(renderer);
        if (vst.spectral && !patchSpectralGenerator(generator, { effectiveTransmittance: effTrans })) {
          vst.spectral = false;
          atmosphereParams.skyRadianceToRelativeLuminance.copy(renderAtmosphere(false).skyRadianceToRelativeLuminance);
          console.warn('[volumetric] legacy 표 생성기 내부가 달라 3파장 표로 만듭니다');
        }
        const pLut = perfBegin('장면생성:대기 표(LUT) 생성');
        if (isWebEnv) console.log('[ForeScape WebGL Diag:vol-stage] lut-start');
        await generator.update();
        perfEnd(pLut);
        if (isWebEnv) console.log('[ForeScape WebGL Diag:vol-stage] lut-done');
        lutTextures = generator.textures;
        mapForRenderer.set(cacheKey, { generator, textures: lutTextures, spectral: vst.spectral });
        await yieldGpuFrame();
        // 웹(Windows ANGLE/D3D11)에서는 98회 Float32 3D readPixels(~50MB)이 로딩을 수십 초 지연시키므로 생략합니다.
        if (!isWebEnv && lutName && vst.spectral === wantSpectral) {
          try { await saveLutTextures(generator, lutName); } catch { /* 저장 실패는 무시 */ }
        }
        if (isWebEnv) console.log('[ForeScape WebGL Diag:vol-stage] lut-saved');
      }
    }
  }
  ckpt('대기 표 뒤');
  const atmosTextures = options.precomputed ?? lutTextures!;
  if (options.debugAtmosLut === 'nearest') {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    for (const t of Object.values(atmosTextures) as unknown as Texture[]) {
      if (!t || !(t as { isTexture?: boolean }).isTexture) continue;
      const wt = (renderer.properties.get(t) as { __webglTexture?: WebGLTexture }).__webglTexture;
      if (!wt) continue;
      const tgt = (t as { isData3DTexture?: boolean; isTexture3D?: boolean }).isData3DTexture || (t.image as { depth?: number })?.depth ? gl.TEXTURE_3D : gl.TEXTURE_2D;
      gl.bindTexture(tgt, wt);
      gl.texParameteri(tgt, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(tgt, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindTexture(tgt, null);
      t.minFilter = NearestFilter; t.magFilter = NearestFilter;
    }
    renderer.state.reset();
  }
  Object.assign(aerial, atmosTextures);
  // 노출 근사식(autoExposure)이 쓸 해 고도별 수평 조도 — 그리는 대기 표와 같은 함수로 한 번 잽니다.
  {
    const tab = measureIlluminance(renderer, (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms);
    if (tab) setIlluminanceTable(tab);
    else console.warn('[volumetric] 조도 표가 없어 이전 표(또는 대체 근사)로 노출을 정합니다');
  }

  // 표시 곡선(§125): 사진 밝기비 자에서 AgX 1/4 · ACES 2/4 · Neutral 2/4, 노을 '가장 붉은 곳의 색'에서
  // AgX 3/4 · ACES 3/4 · Neutral 1/4 → ACES. AgX 는 햇빛 받은 구름을 하늘의 4.2배 → 2.4배로 눌렀습니다.
  if (!options.precomputed && generator !== null) await yieldGpuFrame();
  perfMark('장면생성:합성기(EffectComposer) 만들기 전');
  const toneMapping = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
  // GPU 노출(2026-12-09): 측광기가 1×1 부동소수 텍스처에 쓴 배율을 톤맵 셰이더가 직접 곱합니다(읽기 없음).
  // 꺼져 있으면(uMeterOn=0) 배율 1 — 기존 경로(renderer.toneMappingExposure 에 배율을 곱함)가 그대로 쓰입니다.
  const meterGainTex = new Uniform<Texture | null>(null);
  const meterGainOn = new Uniform(0);
  // 통합 파이프라인(2026-12-15): 측광 HDR 캡처가 필요 없는 프레임(render 전체 + renderToTexture 의 5/6)에서는
  // 대기(aerial)와 ACES 톤매핑을 단일 EffectPass 안에서 인라인 처리해 전체화면 HalfFloat HDR FBO 쓰기·읽기 1패스를 제거합니다.
  const inlineToneOn = new Uniform(0);
  const inlineToneMapping = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
  // 채도 보존형 톤(display-path-design §20, 기본 0 = 꺼짐): ACES 가 밝은 곳에서 색을 흰색으로 데려가는 만큼을 되돌린다 —
  // 톤맵된 휘도는 그대로, 색도(RGB 비율)는 입력 그대로인 색을 uToneChroma 만큼 섞고, 해가 높으면(15→35°) 서서히 끔. 지면 atm_toneSat 과 같은 식.
  const uToneChroma = new Uniform(0);
  const uToneSunAlt = new Uniform(45);
  const TONE_CHROMA_GLSL = 'uniform float uToneChroma;\nuniform float uToneSunAlt;\nvec3 toneChromaMap(vec3 hdr){\n  vec3 t = ACESFilmicToneMapping(hdr);\n  float w = uToneChroma * (1.0 - smoothstep(15.0, 35.0, uToneSunAlt));\n  if (w <= 0.0) return t;\n  const vec3 LW = vec3(0.2126, 0.7152, 0.0722);\n  vec3 h = max(hdr, vec3(0.0));\n  vec3 cP = h * (dot(t, LW) / max(dot(h, LW), 1e-6));\n  cP /= max(1.0, max(cP.r, max(cP.g, cP.b)));\n  return mix(t, cP, min(w, 1.0));\n}\n';
  {
    const ph = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    ph.needsUpdate = true;
    meterGainTex.value = ph;
    const fx = toneMapping as any;
    fx.uniforms.set('tMeterGain', meterGainTex);
    fx.uniforms.set('uMeterOn', meterGainOn);
    fx.uniforms.set('uToneChroma', uToneChroma); fx.uniforms.set('uToneSunAlt', uToneSunAlt);
    // 값이 함수 이름으로 시작하면 EffectPass 의 접두사 치환(앞 글자 1개 필요)이 못 잡아 정의와 이름이 어긋난다 → 괄호로 감싼다.
    fx.defines.set('toneMapping(texel)', '(toneChromaMap(applyMeterGain(texel)))');
    fx.fragmentShader = String(fx.fragmentShader).replace(
      'void mainImage(',
      TONE_CHROMA_GLSL + 'uniform sampler2D tMeterGain;\nuniform float uMeterOn;\nvec3 applyMeterGain(vec3 c){ float g = texture2D(tMeterGain, vec2(0.5)).r; return uMeterOn > 0.5 ? c * g : c; }\nvoid mainImage(',
    );

    const ifx = inlineToneMapping as any;
    // mainEffectPass 는 Legacy 구름·대기 조합 시 16/16 텍스처 유닛을 모두 쓰므로,
    // 인라인 톤매핑에는 추가 sampler2D(tMeterGain)를 넣지 않고 순수 ACES 만 수행(샘플러 증가 0).
    ifx.uniforms.set('uInlineToneOn', inlineToneOn);
    ifx.uniforms.set('uToneChroma', uToneChroma); ifx.uniforms.set('uToneSunAlt', uToneSunAlt);
    ifx.defines.set('toneMapping(texel)', '(uInlineToneOn > 0.5 ? toneChromaMap(texel) : texel)');
    ifx.fragmentShader = String(ifx.fragmentShader).replace(
      'void mainImage(',
      TONE_CHROMA_GLSL + 'uniform float uInlineToneOn;\nvoid mainImage(',
    );
  }
  const glCtx = renderer.getContext?.();
  if (!glCtx || glCtx.isContextLost?.() || !glCtx.getContextAttributes?.()) {
    throw new Error('WebGL context lost before EffectComposer');
  }
  const composerBufType = pickRenderTargetType(glCtx as WebGL2RenderingContext, opt.bufferType === 'float' ? 'float' : 'half', { needLinear: true });
  const volDiag = { on: Boolean((globalThis as { __volDiagGpu?: boolean }).__volDiagGpu), frames: 0, acc: {} as Record<string, number> };
  let composer: EffectComposer | null = null;
  let mainEffectPass: EffectPass | null = null;
  let tonePass: EffectPass | null = null;
  if (!isWebEnv) {
    composer = new EffectComposer(renderer, { frameBufferType: composerBufType, multisampling: 0 });
    ckpt('합성기:EffectComposer 만든 뒤');
    composer.addPass(new RenderPass(scene, camera));
    ckpt('합성기:RenderPass 뒤');
    mainEffectPass = new EffectPass(camera, aerial, inlineToneMapping);
    ckpt('합성기:EffectPass(구름·대기·인라인톤맵) 만든 뒤');
    // 진단: addPass 안의 단계별 시간(구름·대기 효과 initialize, 패스 updateMaterial)
    {
      const timed = (obj: any, name: string, label: string) => {
        const orig = obj[name];
        if (typeof orig !== 'function') return;
        obj[name] = function (...a: any[]) {
          const t = Date.now();
          try { return orig.apply(this, a); } finally { perfMark(`합성기:${label}`, { ms: Date.now() - t }); }
        };
      };
      timed(clouds, 'initialize', 'CloudsEffect.initialize');
      timed(aerial, 'initialize', 'AerialPerspectiveEffect.initialize');
      timed(mainEffectPass, 'updateMaterial', 'EffectPass.updateMaterial');
      timed((clouds as any).shadowPass, 'initialize', 'shadowPass.initialize');
      timed((clouds as any).cloudsPass, 'initialize', 'cloudsPass.initialize');
    }
    composer.addPass(mainEffectPass);
    ckpt('합성기:구름·대기 패스 추가 뒤');
    tonePass = new EffectPass(camera, toneMapping);
    composer.addPass(tonePass);
    // 진단 전용: 패스마다 1픽셀 readPixels 로 GPU 완료 대기를 재면 초기 10프레임이 크게 멈추므로(최대 ~138ms/프레임)
    // 평소에는 끄고 `globalThis.__volDiagGpu = true` 일 때만 활성화합니다.
    if (volDiag.on) {
      const diagBuf = new Uint8Array(4);
      const wrapSync = (obj: any, name: string, label: string) => {
        const orig = obj?.[name];
        if (typeof orig !== 'function') return;
        obj[name] = function (...a: any[]) {
          if (!volDiag.on) return orig.apply(this, a);
          const t0 = performance.now();
          const r = orig.apply(this, a);
          const t1 = performance.now();
          try { const g = renderer.getContext() as WebGL2RenderingContext; g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, diagBuf); } catch { /* 무시 */ }
          const t2 = performance.now();
          volDiag.acc[`${label}:제출`] = (volDiag.acc[`${label}:제출`] ?? 0) + (t1 - t0);
          volDiag.acc[`${label}:GPU대기`] = (volDiag.acc[`${label}:GPU대기`] ?? 0) + (t2 - t1);
          return r;
        };
      };
      (composer as any).passes.forEach((p: any, i: number) => wrapSync(p, 'render', `패스${i}(${p.constructor?.name ?? '?'})`));
      wrapSync((clouds as any).shadowPass, 'render', '구름그림자');
      wrapSync((clouds as any).cloudsPass, 'render', '구름본체');
    }
    ckpt('합성기:톤맵 패스 뒤');
    composer.setSize(width, height);
  }
  const shrinkLegacyBuffers = () => {};
  const syncEngineResources = () => {
    volumetricStats.cloudEngine = 'custom';
    const au = (aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms;
    if (au?.get('farHorizonOn')) au.get('farHorizonOn')!.value = 0;
    customCloudPass.setActive(true);
    customCloudPass.setSize(vst.viewW, vst.viewH, clouds.resolutionScale);
  };
  syncEngineResources();
  // 웹(Windows ANGLE/FXC) 전용 2-패스 분리: 지형·건물·바다·SSR·구름그림자 셰이딩을 독립 Pass 1(VolSurfacePass)로 실행하고
  // Pass 2(VolWebComposer)는 postprocessing EffectPass 래퍼 없이 직결 ShaderMaterial로 실행해 FXC 컴파일 폭주/TDR을 근본 제거합니다.
  const volSurfacePass: VolSurfacePass | null = isWebEnv
    ? createVolSurfacePass(renderer, aerial, width, height, HAZE_SCALE_HEIGHT_KM, lightingFlags())
    : null;
  if (volSurfacePass) {
    const au = (aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms;
    if (au?.get('surfaceShadingTex')) au.get('surfaceShadingTex')!.value = volSurfacePass.texture;
    if (au?.get('surfaceShadingOn')) au.get('surfaceShadingOn')!.value = 1;
  }
  if (isWebEnv) {
    // 프리컴파일 시점부터 HAS_OVERLAY 매크로가 확정되도록 선연결(첫 프레임 재컴파일 방지)
    aerial.overlay = { map: customCloudPass.texture };
  }
  const volWebComposer: VolWebComposer | null = isWebEnv
    ? createVolWebComposer(renderer, aerial, width, height, composerBufType, { inlineToneOn, meterGainTex, meterGainOn, uToneChroma, uToneSunAlt })
    : null;
  ckpt('합성기 뒤');

  // 볼륨 합성기 패스 분할 컴파일: 웹에서는 compileAsync(KHR_parallel_shader_compile)로 백그라운드 병렬 컴파일하고,
  // 네이티브에서는 프레임당 1개씩 동기 분할 링크해 GL 스레드 스터터를 방지합니다.
  vst.staggeredVolCompile = false;
  vst.lastVolOutTex = null;
  type VolPassTarget = { label: string; scene: Scene; camera: Camera; material: Material };
  const collectVolPassTargets = (): VolPassTarget[] => {
    const out: VolPassTarget[] = [];
    const addPass = (label: string, p: unknown, explicitMat?: unknown) => {
      const obj = p as { scene?: Scene; camera?: Camera; fullscreenMaterial?: Material } | null | undefined;
      const mat = (explicitMat as Material | undefined) ?? obj?.fullscreenMaterial;
      if (obj?.scene && obj?.camera && mat) {
        out.push({ label, scene: obj.scene, camera: obj.camera, material: mat });
      }
    };
    for (const t of customCloudPass.getCompileTargets()) out.push(t);
    if (volSurfacePass) out.push(volSurfacePass.getCompileTarget());
    if (volWebComposer) {
      for (const t of volWebComposer.getCompileTargets()) out.push(t);
    } else {
      addPass('vol:aerialEffect', mainEffectPass);
      addPass('vol:tonePass', tonePass);
    }
    return out;
  };
  const precompileVolStep = (maxPerFrame = 1): { compiled: number; remaining: number; done: boolean } => {
    const targets = collectVolPassTargets();
    if (isWebEnv) {
      // Windows ANGLE/FXC에서 대형 볼륨 셰이더 2개가 동시에 링크되지 않도록 1개씩 순차 비동기 컴파일합니다.
      const cap = 1;
      let activeCompiling = 0;
      for (let i = 0; i < targets.length; i++) {
        if (isMaterialCompiling(renderer, targets[i].material)) activeCompiling++;
      }
      const slots = Math.max(0, cap - activeCompiling);
      let started = 0;
      let syncCompiled = 0;
      for (let i = 0; i < targets.length && started < slots; i++) {
        const t = targets[i];
        if (isMaterialCompiled(renderer, t.material) || isMaterialCompiling(renderer, t.material)) continue;
        try {
          const res = compileSingleMaterialAsync(renderer, t.scene, t.camera, t.scene, t.material, undefined, t.label);
          if (res.started) {
            started++;
            if (res.syncCompiled) syncCompiled++;
            perfMark(`볼륨비동기링크:${t.label}`, { 킥ms: Number(res.ms.toFixed(1)) });
          }
        } catch { /* ignore mock renderer */ }
      }
      let remaining = 0;
      for (let i = 0; i < targets.length; i++) {
        const m = targets[i].material;
        if (!isMaterialCompiled(renderer, m) || isMaterialCompiling(renderer, m)) remaining++;
      }
      if (remaining === 0 && (started > 0 || syncCompiled > 0)) {
        glLinkMark('볼륨패스분할완료');
      }
      return { compiled: started, remaining, done: remaining === 0 };
    }
    const pending = targets.filter(t => !isMaterialCompiled(renderer, t.material));
    const cap = Math.max(1, maxPerFrame);
    let compiled = 0;
    for (let i = 0; i < pending.length && compiled < cap; i++) {
      const t = pending[i];
      try {
        const res = compileSingleMaterial(renderer, t.scene, t.camera, t.scene, t.material);
        if (res.compiled) {
          compiled++;
          perfMark(`볼륨분할링크:${t.label}`, { 동기ms: Number(res.ms.toFixed(1)), 남음: pending.length - compiled });
        }
      } catch { /* ignore mock renderer */ }
    }
    const remaining = Math.max(0, pending.length - compiled);
    if (compiled > 0 && remaining === 0) {
      glLinkMark('볼륨패스분할완료');
    }
    return { compiled, remaining, done: remaining === 0 };
  };
  if (!options.precomputed && !isStartupPrewarmBoost()) await new Promise<void>(r => setTimeout(r, 0));

  return { uToneChroma, uToneSunAlt, bakeUniformRe, bakeSignature, bakeFlip, invalidateBake, releaseBakeRTs, stepSunBake, ensureLegacyAuxNoise, shrinkLegacyBuffers, syncEngineResources, probeSamplers, maxTextureUnits, applyTsun, baseWeatherRepeat, yieldGpuFrame, prebakeProcedural3DSliced, restoreNoise, saveNoise, saveLutTextures, atmosTextures, toneMapping, meterGainTex, meterGainOn, inlineToneOn, composer, mainEffectPass, tonePass, volSurfacePass, volWebComposer, volDiag, collectVolPassTargets, precompileVolStep };
}
export type VolC2 = VolC1 & Awaited<ReturnType<typeof runVolStage1>>;
