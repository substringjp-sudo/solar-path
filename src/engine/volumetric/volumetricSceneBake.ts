/**
 * volumetricSceneBake.ts — createVolumetricScene 의 한 덩어리: 해 쪽 굽기 · 3D 잡음 캐시 · 대기 표 · 합성기 · 컴파일.
 *
 * volumetricScene.ts 의 createVolumetricScene 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 여러 단계에 걸쳐 바뀌는 `let` 상태는 `st` 객체의
 * 속성으로 바뀌었고(`x` → `st.x`), 그 밖의 이름은 앞 단계가 돌려준 `c` 에서 받습니다. 그림 고정 시험: tools/audit/golden-volsky.js.
 */
import { Camera, Texture, Data3DTexture, DataTexture, FloatType, HalfFloatType, LinearFilter, LinearMipMapLinearFilter, Material, NearestFilter, NoColorSpace, PerspectiveCamera, RedFormat, RepeatWrapping, RGBAFormat, Scene, Uniform, UnsignedByteType, WebGLRenderer, WebGLArrayRenderTarget } from 'three';
import { EffectComposer, EffectPass, RenderPass, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import { AerialPerspectiveEffect, PrecomputedTexturesGenerator } from '@takram/three-atmosphere';
import { CLOUD_SHAPE_DETAIL_TEXTURE_SIZE, CLOUD_SHAPE_TEXTURE_SIZE, CloudShape, CloudShapeDetail, CloudsEffect, Turbulence } from '@takram/three-clouds';
import { atmosGeneratorCache, cloudNoiseCache, getNoiseDiskCacheAdapter, hashString32, LUT_CACHE_VERSION, LUT_MAGIC, LUT_RT_FIELDS, makeWhiteNoise3D, makeWhiteNoise3DAsync, NOISE_CACHE_HEADER, NOISE_CACHE_MAGIC, NOISE_CACHE_NAME, restoreLutTextures } from './volumetricCache';
import { patchSpectralGenerator, renderAtmosphere, spectralBatches } from './spectralAtmosphere';
import { patchSunBake, SUN_BAKE_N, SUN_BAKE_S, setTsunShader, setTsunUniforms } from './cloudGenusShaders';
import { measureIlluminance } from './illuminanceProbe';
import { glLinkMark } from '../../utils/perf/glCallStats';
import { compileSingleMaterial, isMaterialCompiled } from '../../utils/perf/staggeredShaderCompiler';
import { isStartupPrewarmBoost } from '../../utils/time/sliderSettle';
import { volumetricStats } from '../../utils/perf/volumetricGovernor';
import { archWeight, checkTsunSamplerBudget, tsunUniformValues, validateTsunAtlas } from './cloudTsun';
import { perfMark, perfBegin, perfEnd } from '../../utils/perf/appPerf';
import type { VolC1 } from './volumetricSceneSetup';
import { illuminanceTable, setIlluminanceTable } from './volumetricSceneCore';

export async function runVolStage1(c: VolC1) {
  const { clouds, bakeActive, applySunMarch, applyCloudLight, bakeEnabled, opt, renderer, ptimeReport, ckpt, options, atmosphereParams, aerial, scene, camera, width, height, physLight, customCloudPass, vst } = c;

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

  // ── 해 쪽 두께 굽기(2026-12-02) — patchSunBake. 해 · 장면 · 날씨 · 구름 이동이 바뀔 때만 굽고(여러 프레임에 나눠), 카메라가 돌아도 다시 굽지 않음. ──
  let bakeRTs: WebGLArrayRenderTarget[] | null = null;
  let bakeFront = 0;
  let bakeSig = '';
  let bakeBuildSig = '';
  let bakeChunk = -1;
  let bakeLastDoneMs = 0;
  const bakeUniformRe = /^(genus(?!Bake|Debug|SunTopN|SkyPhys|DeckOn|DeckW|SunMaxM)|localWeather|weatherExponents|coverage|densityScales|minLayerHeights|maxLayerHeights|sunDirection|shapeAmounts|shapeAltering|cell|macro|edge|absorption|scattering|layerDensity|densityProfile|profile)/;
  const bakeSignature = (): string => {
    const u = (clouds.cloudsPass.currentMaterial as unknown as { uniforms: Record<string, { value: unknown }> }).uniforms;
    const q = (v: number, k: number) => Math.round(v * k) / k;
    const out: string[] = [];
    for (const k of Object.keys(u)) {
      if (!bakeUniformRe.test(k)) continue;
      const v = u[k].value as unknown;
      if (typeof v === 'number') out.push(k + ':' + q(v, k === 'sunDirection' ? 1000 : 200));
      else if (v && typeof v === 'object') {
        const o = v as { x?: number; y?: number; z?: number; w?: number; uuid?: string };
        if (typeof o.uuid === 'string') out.push(k + ':' + o.uuid);
        else if (typeof o.x === 'number') out.push(k + ':' + [o.x, o.y, o.z, o.w].map(c => (typeof c === 'number' ? q(c, k === 'sunDirection' ? 1000 : 200) : '')).join(','));
      }
    }
    return out.join('|');
  };
  const bakeFlip = () => {
    const bu = (clouds.cloudsPass.currentMaterial as unknown as { uniforms: Record<string, { value: unknown }> }).uniforms;
    if (bu.genusBakeOn) bu.genusBakeOn.value = bakeActive() ? 1 : 0;
    applySunMarch();
    applyCloudLight();
  };
  const invalidateBake = () => {
    if (!bakeEnabled) return;
    bakeSig = '';
    bakeChunk = -1;
    if (vst.bakeReady) { vst.bakeReady = false; bakeFlip(); }
  };
  const releaseBakeRTs = () => {
    if (bakeRTs) {
      for (const rt of bakeRTs) rt.dispose();
      bakeRTs = null;
    }
    bakeSig = '';
    bakeChunk = -1;
    if (vst.bakeReady) { vst.bakeReady = false; bakeFlip(); }
  };
  /** 굽기를 한 걸음(레인 하나) 진행 — 4 프레임에 나눠 한 번 굽고, 다 되면 앞 · 뒤 버퍼를 바꿈. */
  const stepSunBake = () => {
    if (opt.cloudEngine === 'custom' || !bakeEnabled || !(opt.cloudLight === 'physical' && opt.genus) || clouds.lightShafts || !vst.lastInput) return;
    const mat = clouds.cloudsPass.currentMaterial as unknown as { uniforms: Record<string, { value: unknown }> };
    if (!mat.uniforms.genusBakeMode || (mat.uniforms.genusPlanar?.value as number) < 0.5) return;
    if (bakeChunk < 0) {
      const now = Date.now();
      const sig = bakeSignature();
      if (sig === bakeSig || now - bakeLastDoneMs < 350) return;
      bakeBuildSig = sig;
      bakeChunk = 0;
      if (!bakeRTs) {
        bakeRTs = [0, 1].map(() => {
          const rt = new WebGLArrayRenderTarget(SUN_BAKE_N, SUN_BAKE_N * SUN_BAKE_S, 4, { depthBuffer: false });
          rt.texture.type = HalfFloatType;
          rt.texture.minFilter = LinearFilter;
          rt.texture.magFilter = LinearFilter;
          rt.texture.generateMipmaps = false;
          return rt;
        });
      }
    }
    const back = bakeRTs![1 - bakeFront];
    const pass = clouds.cloudsPass.currentPass as unknown as { scene: Scene; camera: PerspectiveCamera };
    const prevTarget = renderer.getRenderTarget();
    // 처음(굽기가 아직 없을 때)은 네 레인을 한 번에 — 흰 구름이 보이는 프레임을 없앰. 이후 갱신은 프레임당 레인 하나(GPU 시간 분산).
    let todo = vst.bakeReady ? 1 : 4 - bakeChunk;
    while (todo-- > 0 && bakeChunk < 4) {
      mat.uniforms.genusBakeMode.value = 1;
      mat.uniforms.genusBakeLane.value = bakeChunk;
      try {
        renderer.setRenderTarget(back, bakeChunk);
        renderer.render(pass.scene, pass.camera);
      } finally {
        mat.uniforms.genusBakeMode.value = 0;
        renderer.setRenderTarget(prevTarget);
      }
      bakeChunk++;
    }
    if (bakeChunk >= 4) {
      bakeFront = 1 - bakeFront;
      bakeSig = bakeBuildSig;
      bakeChunk = -1;
      bakeLastDoneMs = Date.now();
      if (!vst.bakeReady) { vst.bakeReady = true; bakeFlip(); }
    }
  };
  {
    // 굽은 값은 shadowBuffer 샘플러를 빌려 읽음 — CloudsEffect.update 가 매 프레임 그림자 지도 출력으로 덮어쓰므로 구름 패스 직전에 다시 건다.
    const cp = clouds.cloudsPass as unknown as { update: (r: unknown, f: number, d: number) => void };
    const origUpdate = cp.update.bind(cp);
    cp.update = (r, f, d) => {
      if (opt.cloudEngine === 'custom') return;
      if (bakeEnabled && bakeActive() && bakeRTs) {
        const bu = (clouds.cloudsPass.currentMaterial as unknown as { uniforms: Record<string, { value: unknown }> }).uniforms;
        bu.shadowBuffer.value = bakeRTs[bakeFront].texture;
      }
      origUpdate(r, f, d);
    };
    // 자체 2패스 엔진 활성 시 Takram CloudsEffect.update 전체(shadowPass FBO 재확장·CSM 행렬·구름/그림자 패스)를 건너뜁니다.
    const origCloudsUpdate = clouds.update.bind(clouds);
    clouds.update = (r, inputBuffer, dt) => {
      if (opt.cloudEngine === 'custom') return;
      origCloudsUpdate(r, inputBuffer, dt);
    };
  }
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
  const yieldGpuFrame = () => new Promise<void>(r => setTimeout(r, 16));
  // CloudShape(144³) · CloudShapeDetail(32³) 는 기본 render() 가 한 프레임에 144번의 3D 노이즈 드로우콜을 몰아서 던져
  // 첫 렌더 프레임에서 Adreno GPU 큐가 2~3초 멈추는(HWUI Davey!) 원인이 됩니다. 16층씩 프레임 단위로 잘라 미리 구워 둡니다.
  const prebakeProcedural3DSliced = async (proc: unknown, layersPerSlice = 16) => {
    const p = proc as {
      size?: number;
      needsRender?: boolean;
      material?: { uniforms?: { layer?: { value: number } } };
      mesh?: unknown;
      renderTarget?: unknown;
      camera?: unknown;
    };
    if (
      !p || !p.needsRender || typeof p.size !== 'number' || !p.material?.uniforms?.layer ||
      !p.mesh || !p.renderTarget || !p.camera || typeof renderer.getRenderTarget !== 'function'
    ) {
      return;
    }
    p.needsRender = false;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    for (let layer = 0; layer < p.size; layer++) {
      p.material.uniforms.layer.value = layer / p.size;
      renderer.setRenderTarget(p.renderTarget as never, layer);
      renderer.render(p.mesh as never, p.camera as never);
      if ((layer + 1) % layersPerSlice === 0 && layer + 1 < p.size) {
        renderer.setRenderTarget(prevTarget);
        renderer.autoClear = prevAutoClear;
        await yieldGpuFrame();
        renderer.autoClear = false;
      }
    }
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  };

  /** 파일에서 복원: 크기가 맞고 머리표가 맞을 때만. */
  const restoreNoise = (bytes: Uint8Array) => {
    const S = CLOUD_SHAPE_TEXTURE_SIZE, D = CLOUD_SHAPE_DETAIL_TEXTURE_SIZE, T = 128;
    const nS = S * S * S, nD = D * D * D, nT = T * T * 4;
    if (bytes.length !== NOISE_CACHE_HEADER + nS + nD + nT) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (dv.getUint32(0, true) !== NOISE_CACHE_MAGIC || dv.getUint32(4, true) !== S || dv.getUint32(8, true) !== D || dv.getUint32(12, true) !== T) return null;
    const o = NOISE_CACHE_HEADER;
    const mk3 = (n: number, off: number, len: number) => {
      const t = new Data3DTexture(bytes.slice(off, off + len), n, n, n);
      t.format = RedFormat; t.type = UnsignedByteType;
      t.minFilter = LinearFilter; t.magFilter = LinearFilter;
      t.wrapS = t.wrapT = t.wrapR = RepeatWrapping;
      t.colorSpace = NoColorSpace; t.needsUpdate = true;
      return t;
    };
    const turb = new DataTexture(bytes.slice(o + nS + nD, o + nS + nD + nT), T, T, RGBAFormat, UnsignedByteType);
    turb.generateMipmaps = true; turb.minFilter = LinearMipMapLinearFilter; turb.magFilter = LinearFilter;
    turb.wrapS = turb.wrapT = RepeatWrapping; turb.colorSpace = NoColorSpace; turb.needsUpdate = true;
    return { shape: mk3(S, o, nS), shapeDetail: mk3(D, o + nS, nD), turbulence: turb };
  };
  /** 구워 둔 렌더 타깃을 읽어 파일에 저장(첫 실행 한 번). 층마다 읽고 몇 층마다 프레임을 양보합니다. */
  const saveNoise = async (shape: CloudShape, detail: CloudShapeDetail, turb: Turbulence) => {
    const noiseDiskCacheAdapter = getNoiseDiskCacheAdapter();
    if (!noiseDiskCacheAdapter) return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const S = shape.size, D = detail.size, T = turb.size;
    const nS = S * S * S, nD = D * D * D, nT = T * T * 4;
    const out = new Uint8Array(NOISE_CACHE_HEADER + nS + nD + nT);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, NOISE_CACHE_MAGIC, true); dv.setUint32(4, S, true); dv.setUint32(8, D, true); dv.setUint32(12, T, true);
    const prev = renderer.getRenderTarget();
    const read3 = async (proc: { size: number; renderTarget: unknown }, off: number) => {
      const n = proc.size;
      const tmp = new Uint8Array(n * n * 4);
      for (let layer = 0; layer < n; layer++) {
        renderer.setRenderTarget(proc.renderTarget as never, layer);
        gl.readPixels(0, 0, n, n, gl.RGBA, gl.UNSIGNED_BYTE, tmp);
        const base = off + layer * n * n;
        for (let i = 0, k = 0; i < n * n; i++, k += 4) out[base + i] = tmp[k];
        if ((layer + 1) % 24 === 0) {
          renderer.setRenderTarget(prev);
          await yieldGpuFrame();
        }
      }
    };
    await read3(shape as never, NOISE_CACHE_HEADER);
    await read3(detail as never, NOISE_CACHE_HEADER + nS);
    renderer.setRenderTarget(prev);
    renderer.readRenderTargetPixels((turb as unknown as { renderTarget: never }).renderTarget, 0, 0, T, T, out.subarray(NOISE_CACHE_HEADER + nS + nD));
    renderer.setRenderTarget(prev);
    noiseDiskCacheAdapter.write(NOISE_CACHE_NAME, out);
    perfMark('장면생성:3D 노이즈 파일에 저장', { MB: out.byteLength / 1048576 });
  };

  /** 방금 만든 대기 표를 렌더 타깃에서 읽어 파일에 저장(첫 실행 한 번). 읽기 형식이 맞지 않으면 저장하지 않음. */
  const saveLutTextures = async (gen: PrecomputedTexturesGenerator, name: string) => {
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
  const needTakramAuxAtBoot = opt.cloudEngine !== 'custom';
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
      const stbn = needTakramAuxAtBoot ? await makeWhiteNoise3DAsync() : undefined;
      cachedNoise = { ...restored, stbn };
      cloudNoiseCache.set(renderer, cachedNoise);
      perfMark('장면생성:3D 노이즈 파일에서 복원');
    } else {
      const shape = new CloudShape();
      await prebakeProcedural3DSliced(shape, 16);
      await yieldGpuFrame();
      if (needTakramAuxAtBoot) {
        const shapeDetail = new CloudShapeDetail();
        await prebakeProcedural3DSliced(shapeDetail, 16);
        const turbulence = new Turbulence();
        (turbulence as unknown as { render(r: WebGLRenderer, d: number): void }).render(renderer, 0);
        const stbn = await makeWhiteNoise3DAsync();
        await yieldGpuFrame();
        cachedNoise = { shape, shapeDetail, turbulence, stbn };
        cloudNoiseCache.set(renderer, cachedNoise);
        try { await saveNoise(shape, shapeDetail, turbulence); } catch { /* 저장 실패는 무시 */ }
      } else {
        // 자체 2패스 엔진은 144³ shape 노이즈만 사용 — Takram 전용 shapeDetail/turbulence/stbn 생성은 전환 시 지연 할당합니다.
        cachedNoise = { shape };
        cloudNoiseCache.set(renderer, cachedNoise);
      }
    }
    perfEnd(pNoise);
  } else if (needTakramAuxAtBoot && (!cachedNoise.shapeDetail || !cachedNoise.turbulence || !cachedNoise.stbn)) {
    if (!cachedNoise.shapeDetail) {
      const shapeDetail = new CloudShapeDetail();
      await prebakeProcedural3DSliced(shapeDetail, 16);
      cachedNoise.shapeDetail = shapeDetail;
    }
    if (!cachedNoise.turbulence) {
      const turbulence = new Turbulence();
      (turbulence as unknown as { render(r: WebGLRenderer, d: number): void }).render(renderer, 0);
      cachedNoise.turbulence = turbulence;
    }
    if (!cachedNoise.stbn) {
      cachedNoise.stbn = await makeWhiteNoise3DAsync();
    }
  }
  const ensureTakramAuxNoise = () => {
    if (!cachedNoise) return;
    if (!cachedNoise.shapeDetail) cachedNoise.shapeDetail = new CloudShapeDetail();
    if (!cachedNoise.turbulence) cachedNoise.turbulence = new Turbulence();
    if (!cachedNoise.stbn) cachedNoise.stbn = makeWhiteNoise3D();
    clouds.shapeDetailTexture = cachedNoise.shapeDetail;
    clouds.turbulenceTexture = cachedNoise.turbulence;
    clouds.stbnTexture = cachedNoise.stbn;
  };
  clouds.shapeTexture = cachedNoise.shape;
  if (cachedNoise.shapeDetail) clouds.shapeDetailTexture = cachedNoise.shapeDetail;
  if (cachedNoise.turbulence) clouds.turbulenceTexture = cachedNoise.turbulence;
  if (cachedNoise.stbn) clouds.stbnTexture = cachedNoise.stbn;

  ckpt('노이즈 뒤');
  // 대기 표: 기기 GPU 에서 만듭니다(자산 25MB 를 싣지 않으려고). 하네스는 takram 의 미리 만든 표를 넘겨 비교할 수 있습니다.
  // 한 번 만든 표는 파일에 보관해 다음 실행부터는 그대로 올립니다(위 LUT_CACHE_VERSION 설명).
  let generator: PrecomputedTexturesGenerator | null = null;
  let lutTextures: PrecomputedTexturesGenerator['textures'] | null = null;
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
        generator = options.debugAtmosLut === 'half' ? new PrecomputedTexturesGenerator(renderer, { type: HalfFloatType }) : new PrecomputedTexturesGenerator(renderer);
        if (vst.spectral && !patchSpectralGenerator(generator, { effectiveTransmittance: effTrans })) {
          vst.spectral = false;
          atmosphereParams.skyRadianceToRelativeLuminance.copy(renderAtmosphere(false).skyRadianceToRelativeLuminance);
          console.warn('[volumetric] takram 표 생성기 내부가 달라 3파장 표로 만듭니다');
        }
        const pLut = perfBegin('장면생성:대기 표(LUT) 생성');
        await generator.update();
        perfEnd(pLut);
        lutTextures = generator.textures;
        mapForRenderer.set(cacheKey, { generator, textures: lutTextures, spectral: vst.spectral });
        await yieldGpuFrame();
        if (lutName && vst.spectral === wantSpectral) {
          try { await saveLutTextures(generator, lutName); } catch { /* 저장 실패는 무시 */ }
        }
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
  Object.assign(clouds, atmosTextures);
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
  {
    const ph = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    ph.needsUpdate = true;
    meterGainTex.value = ph;
    const fx = toneMapping as any;
    fx.uniforms.set('tMeterGain', meterGainTex);
    fx.uniforms.set('uMeterOn', meterGainOn);
    fx.defines.set('toneMapping(texel)', 'ACESFilmicToneMapping(applyMeterGain(texel))');
    fx.fragmentShader = String(fx.fragmentShader).replace(
      'void mainImage(',
      'uniform sampler2D tMeterGain;\nuniform float uMeterOn;\nvec3 applyMeterGain(vec3 c){ return uMeterOn > 0.5 ? c * texture2D(tMeterGain, vec2(0.5)).r : c; }\nvoid mainImage(',
    );

    const ifx = inlineToneMapping as any;
    // mainEffectPass 는 Takram 구름·대기 조합 시 16/16 텍스처 유닛을 모두 쓰므로,
    // 인라인 톤매핑에는 추가 sampler2D(tMeterGain)를 넣지 않고 순수 ACES 만 수행(샘플러 증가 0).
    ifx.uniforms.set('uInlineToneOn', inlineToneOn);
    ifx.defines.set('toneMapping(texel)', '(uInlineToneOn > 0.5 ? ACESFilmicToneMapping(texel) : texel)');
    ifx.fragmentShader = String(ifx.fragmentShader).replace(
      'void mainImage(',
      'uniform float uInlineToneOn;\nvoid mainImage(',
    );
  }
  const composer = new EffectComposer(renderer, { frameBufferType: opt.bufferType === 'float' ? FloatType : HalfFloatType, multisampling: 0 });
  ckpt('합성기:EffectComposer 만든 뒤');
  composer.addPass(new RenderPass(scene, camera));
  ckpt('합성기:RenderPass 뒤');
  const mainEffectPass = new EffectPass(camera, clouds, aerial, inlineToneMapping);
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
  const tonePass = new EffectPass(camera, toneMapping);
  composer.addPass(tonePass);
  // 진단 전용: 패스마다 1픽셀 readPixels 로 GPU 완료 대기를 재면 초기 10프레임이 크게 멈추므로(최대 ~138ms/프레임)
  // 평소에는 끄고 `globalThis.__volDiagGpu = true` 일 때만 활성화합니다.
  const volDiag = { on: Boolean((globalThis as { __volDiagGpu?: boolean }).__volDiagGpu), frames: 0, acc: {} as Record<string, number> };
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
  const shrinkTakramBuffers = () => {
    clouds.cloudsPass.setSize(1, 1);
    clouds.shadowPass.setSize(1, 1, 1);
    const ci = clouds as unknown as { shadowCascadeCount?: number; shadowMapSize?: { set(x: number, y: number): void } };
    ci.shadowCascadeCount = 0;
    ci.shadowMapSize?.set(0, 0);
  };
  const syncEngineResources = () => {
    volumetricStats.cloudEngine = opt.cloudEngine;
    const au = (aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms;
    if (au?.get('farHorizonOn')) au.get('farHorizonOn')!.value = opt.cloudEngine === 'custom' ? 0 : 1;
    if (opt.cloudEngine === 'custom') {
      releaseBakeRTs();
      shrinkTakramBuffers();
      customCloudPass.setActive(true);
      customCloudPass.setSize(vst.viewW, vst.viewH, clouds.resolutionScale);
    } else {
      c.ensureTakramShadowPatched();
      customCloudPass.setActive(false);
      ensureTakramAuxNoise();
      clouds.setSize(vst.viewW, vst.viewH);
      const ci = clouds as unknown as { shadowCascadeCount?: number; shadowMapSize?: { set(x: number, y: number): void } };
      ci.shadowCascadeCount = 0;
      ci.shadowMapSize?.set(0, 0);
      aerial.overlay = clouds.atmosphereOverlay;
      aerial.shadow = opt.atmosphereShadow ? clouds.atmosphereShadow : null;
      aerial.shadowLength = opt.atmosphereShadow ? clouds.atmosphereShadowLength : null;
    }
  };
  volumetricStats.cloudEngine = opt.cloudEngine;
  if (opt.cloudEngine === 'custom') {
    syncEngineResources();
  }
  ckpt('합성기 뒤');

  // 볼륨 합성기 패스 분할 컴파일: 여러 대형 GLSL 패스(구름·그림자·해소·대기·톤매핑)를 프레임당 1개씩 링크하고,
  // 재컴파일 도중에는 직전 출력 텍스처(lastVolOutTex)를 유지해 GL 스레드 스터터를 방지합니다.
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
    if (opt.cloudEngine === 'custom') {
      for (const t of customCloudPass.getCompileTargets()) out.push(t);
    } else {
      const cp = clouds.cloudsPass as unknown as {
        currentPass?: unknown; currentMaterial?: unknown;
        resolvePass?: unknown; resolveMaterial?: unknown;
      };
      const sp = clouds.shadowPass as unknown as {
        currentPass?: unknown; currentMaterial?: unknown;
        resolvePass?: unknown; resolveMaterial?: unknown;
      };
      addPass('vol:cloudsCurrent', cp.currentPass, cp.currentMaterial);
      addPass('vol:cloudsResolve', cp.resolvePass, cp.resolveMaterial);
      if (!(physLight() && !clouds.lightShafts)) {
        addPass('vol:shadowCurrent', sp.currentPass, sp.currentMaterial);
        addPass('vol:shadowResolve', sp.resolvePass, sp.resolveMaterial);
      }
    }
    addPass('vol:aerialEffect', mainEffectPass);
    addPass('vol:tonePass', tonePass);
    return out;
  };
  const precompileVolStep = (maxPerFrame = 1): { compiled: number; remaining: number; done: boolean } => {
    const targets = collectVolPassTargets();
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

  return { bakeUniformRe, bakeSignature, bakeFlip, invalidateBake, releaseBakeRTs, stepSunBake, ensureTakramAuxNoise, shrinkTakramBuffers, syncEngineResources, probeSamplers, maxTextureUnits, applyTsun, baseWeatherRepeat, yieldGpuFrame, prebakeProcedural3DSliced, restoreNoise, saveNoise, saveLutTextures, atmosTextures, toneMapping, meterGainTex, meterGainOn, inlineToneOn, composer, mainEffectPass, tonePass, volDiag, collectVolPassTargets, precompileVolStep };
}
export type VolC2 = VolC1 & Awaited<ReturnType<typeof runVolStage1>>;
