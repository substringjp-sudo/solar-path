/**
 * volumetricSceneScene.ts — createVolumetricScene 의 한 덩어리: 장면 적용 · 시각 · 연속 갱신.
 *
 * volumetricScene.ts 의 createVolumetricScene 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 여러 단계에 걸쳐 바뀌는 `let` 상태는 `st` 객체의
 * 속성으로 바뀌었고(`x` → `st.x`), 그 밖의 이름은 앞 단계가 돌려준 `c` 에서 받습니다. 그림 고정 시험: tools/audit/golden-volsky.js.
 */
import { DataTexture, Matrix4, Texture, Vector3, Vector4 } from 'three';
import { CloudLayer, Ellipsoid, Geodetic, getAltitudeCorrectionOffset, radians } from '../atmosphere';
import { sharedWaveCpuCache, sharedWeatherCpuCache, type MacroBand } from './volumetricCache';
import { genusEnvelope, genusLayerShape, setGenusFrame, setGenusDiffuse, setGenusLightFloors, setGenusPhysics, setGenusSkeleton, setGenusUniforms, setGrainKnobs, withDeferredVariantRefresh } from './cloudGenusShaders';
import { flowCamCellOffsetKm, flowCoverIn, makeGenusWeather, mergeFlowOpts, GENUS } from './cloudGenus';
import { setCellUniforms } from './cloudCells';
import { cancelNativeBake, isNativeBakeGenStale, nextNativeBakeGen } from '../../../modules/native-bake';
import { PREWARM_SLICE_MS, PREWARM_SLICE_MS_STARTUP, isStartupPrewarmBoost } from '../../utils/time/sliderSettle';
import { volumetricStats } from '../../utils/perf/volumetricGovernor';
import { BILLOW_DEFAULT, setBillowUniforms, type BillowParams } from './cloudBillow';
import { bakeWaveField, prefetchWaveRaw, setWaveDrift, setWaveUniforms, type WaveParams } from './cloudWave';
import type { TsunBuildInput, TsunLaneInput } from './tsunAtlas';
import { GENUS_FLOW } from './cloudFlow';
import { layerPhysics, particleOpticalLane, type LayerPhysics } from './cloudPhysics';
import { flowParam, setFlowUniforms, setGenusDrift, setGenusLife, setSkeletonTilt } from './cloudFlowShader';
import { makeMacroLutTexture, macroThresholdTable, setMacroDrift, setMacroMix, setMacroUniforms } from './macroShader';
import { analyticalMacroThresholdTable, gpuTileDPowOf } from './gpuWeatherTile';
import { stepMacroState } from '../../utils/weather/macroField';
import { perfBegin, perfEnd } from '../../utils/perf/appPerf';
import type { VolC3 } from './volumetricSceneWeather';
import { VolumetricSceneInput, WeatherPlan, VolumetricLayerInput, physRenderComp, GENUS_TILE_KM, waveKey, bandOfInput, makeWeather, getOrBakeWeatherCpu, getOrBakeWaveCpu, shouldUseGpuWeatherTile, VolumetricPreset, presetToInput } from './volumetricSceneCore';

export function runVolStage3(c: VolC3) {
  const { cancelRefine, invalidateBake, placeCamera, sunAltAt, aerial, sun, clouds, opt, applySunLight, CFW, applyCastMask, genusMats, applyLightingFix, applyTsun, atmosphereParams, cellLanesOf, waveCacheGet, waveCachePut, syncBillowInteractionUniform, applyFarSun, disposeMacro, macroRingSamplesOf, getOrBuildCachedMacroTex, macroBuildFields, macroMixAt, getMacroPairTex, gpuWeatherSim, gpuWeatherTile, gpuCloudGrowthSim, customCloudPass, baseWeatherRepeat, applyFar2DState, updateCity, exposureFor, exposureMeter, applyHaze, applyCloudAir, renderer, weatherPlan, cacheGet, cachePut, weatherCache, waveCacheMap, MACRO_STEP_SEC, syncFar2DDrift, applyFarSunAsync, getOrBuildCachedMacroTexAsync, hasCachedMacroTex, ckpt, vst } = c;
  const canUseGpuWeatherTile = (plan: WeatherPlan) => gpuWeatherTile.active && shouldUseGpuWeatherTile(opt, plan);

  /** 날씨가 준비된 뒤 장면을 한 번에 겁니다(층·종류 균일변수·날씨·노출). */
  const applyScene = (p: VolumetricSceneInput, plan: WeatherPlan, tex: Texture) => {
    cancelRefine();
    customCloudPass.resetHistory();
    gpuCloudGrowthSim.reset();
    vst.lastInput = p;
    // §179 새 장면 — 아틀라스 틀(종류 원점)·운량장이 바뀌므로 걸린 아틀라스를 버립니다(하네스는 setScene 뒤에 짓고 겁니다).
    vst.sceneSerial++;
    invalidateBake();
    vst.tsunAtlas = null;   // 텍스처는 부른 쪽(하네스) 소유
    const position = new Geodetic(radians(p.lon), radians(p.lat), p.heightM).toECEF();
    const nue = Ellipsoid.WGS84.getNorthUpEastFrame(position, new Matrix4());
    vst.curPos = position; vst.curNue = nue;
    placeCamera(p);

    // 해가 지평선 근처면 층 그림자 지도(BSM)가 NaN 을 내 화면이 통째로 검어집니다(웹 시제품에서 해 1.1° 에서 확인).
    // 구름 자신의 그늘은 해 쪽 2차 행진이 따로 셉니다.
    const sunAltDeg = sunAltAt(p.date);
    aerial.sunDirection.copy(sun);
    clouds.sunDirection.copy(sun);
    const shadow = sunAltDeg > opt.shadowMinSunDeg;
    vst.lastShadow = shadow;
    vst.lastSunAltForLight = sunAltDeg;
    applySunLight();

    // RULER-grain §8.2 손잡이 값 점검(층을 지우기 전에 throw) — 정해진 값만: '2'·true·3 같은 값이 조용히 다른 팔(E3b → E3 등)이 되지 않게,
    // E3c 층 배율은 유한한 0 이상 수만(null·NaN 이 층 소광을 조용히 0·NaN 으로 만들지 않게).
    const knobOf = <T extends number>(k: 'refineOnHit' | 'sunLowpass' | 'erodeCentered' | 'jitterMode', allowed: readonly T[]): T => {
      const x = opt[k] as unknown;
      if (!allowed.includes(x as T)) throw new Error('volumetricScene: ' + k + ' must be one of ' + allowed.join('/') + ', got ' + JSON.stringify(x));
      return x as T;
    };
    const grainKnobs = { refine: knobOf('refineOnHit', [0, 1] as const), sunLowpass: knobOf('sunLowpass', [0, 1] as const), erode: knobOf('erodeCentered', [0, 1, 2] as const), jitter: knobOf('jitterMode', [0, 1] as const) };
    const densityMul = opt.debugDensityMul;
    if (typeof densityMul !== 'number' || !Number.isFinite(densityMul) || densityMul < 0) throw new Error('volumetricScene: debugDensityMul must be a finite number >= 0, got ' + densityMul);
    clouds.cloudLayers.length = 0;
    const eligible: boolean[] = [];
    // 층 4개(채널 r·g·b·a). 입력이 모자라면 빈 층으로 채웁니다 — 셰이더는 늘 4층을 받습니다.
    const CH = ['r', 'g', 'b', 'a'] as const;
    const { inputs, gl, useGenus } = plan;
    const flowDens = !!plan.flow && opt.flowDensity, flowUv = !!plan.flow && opt.flowUv;
    const physLanes: (LayerPhysics | null)[] = [null, null, null, null];
    // 종류 없는 층의 두께·밀도: 층 띠(없으면 밑면 높이)로 저·중·상을 가릅니다(이전 프리셋 값과 같음).
    const bandOf = (L: VolumetricLayerInput) => L.band ?? (L.baseKm >= 7 ? 'high' : L.baseKm >= 2 ? 'mid' : 'low');
    const bandShape = (b: 'low' | 'mid' | 'high') => (b === 'high' ? { height: 400, densityScale: 0.003, shapeAmount: 0.4, shapeDetailAmount: 0 }
      : b === 'mid' ? { height: 900 } : { height: 1200 });
    for (let i = 0; i < 4; i++) {
      const L = inputs[i];
      // 입력이 없는 채널만 빈 층. 운량 0 인 층도 층 높이는 그대로 둡니다 — 층 높이 범위가 하늘빛 보간·행진 구간에 들어갑니다.
      if (!L) { eligible.push(false); clouds.cloudLayers.push(new CloudLayer({ channel: CH[i], altitude: 0, height: 0, densityScale: 0 })); continue; }
      const g = useGenus ? gl[i] : null;
      const shape = g ? genusLayerShape(g, flowDens) : bandShape(bandOf(L));
      if (L.thicknessM) shape.height = L.thicknessM;
      // §139 뼈대(K0h·K1·K2): 층 밑면·두께는 뼈대 값이 최종(예보 덱 두께·physBaseKm 보다 우선). 뚜껑 층은 밀도 단면 평평(밑면이 가장 옅지 않게).
      const skg = g?.opts?.skeleton ?? g?.opts?.skelGeom;
      if (skg) shape.height = skg.heightM;
      // 상층(권운류)은 얇고 멀어 층 그림자 지도를 쓰지 않습니다(이전과 같음). 종류 권운 층은 설계상 드리움(§177.6 g3 — 그대로 둠).
      const canCast = !(bandOf(L) === 'high' && !g);
      eligible.push(canCast);
      const layerShadow = canCast ? shadow : undefined;
      // §136 물리: 종류 층의 소광·세로 단면을 기온·기압에서(cloudPhysics). 꺼져 있으면 CloudLayer 에 아무것도 더하지 않습니다(이전과 같은 바이트).
      // 단, 습한 막(mist) 등 호출자가 명시적 densityScale(광학두께 τ 맞춤)을 지정한 경우 물리 단열 밀도(betaTop=0.028, τ≈6)로 덮어쓰지 않고 지정된 밀도를 보존합니다.
      const explicitDs = typeof L.opts?.densityScale === 'number' && Number.isFinite(L.opts.densityScale) ? L.opts.densityScale : undefined;
      const physRaw = g && opt.physics ? layerPhysics(g.genus, (L.physBaseKm ?? L.baseKm) * 1000, shape.height ?? 0, p.thermo, genusEnvelope(g)) : null;
      // 입력이 깨져(NaN) 값이 유한하지 않으면 그 층은 손값 그대로 — 구름이 조용히 사라지지 않게.
      const phys = physRaw && Number.isFinite(physRaw.betaTop) && physRaw.betaTop >= 0 && physRaw.profile.every(Number.isFinite) ? physRaw : null;
      physLanes[i] = phys;
      const altitude = skg ? skg.baseM : (phys && L.physBaseKm != null ? L.physBaseKm : L.baseKm) * 1000;
      const physShape = phys ? { densityScale: explicitDs ?? (phys.betaTop * (opt.physicsRenderComp ? physRenderComp(g!.genus) : 1)), densityProfile: { expTerm: phys.profile[0], exponent: phys.profile[1], linearTerm: phys.profile[2], constantTerm: phys.profile[3] } }
        : g?.opts?.skeleton?.mode === 3 ? { densityProfile: { expTerm: 0, exponent: 0, linearTerm: 0, constantTerm: 1 } }
          : g && (opt.profileBase ?? g.opts?.profileBase ?? GENUS[g.genus].profileBase) != null
            ? { densityProfile: { expTerm: 0, exponent: 0, linearTerm: 1 - (opt.profileBase ?? g.opts?.profileBase ?? GENUS[g.genus].profileBase)!, constantTerm: (opt.profileBase ?? g.opts?.profileBase ?? GENUS[g.genus].profileBase)! } }
            : {};
      const layer = new CloudLayer({ channel: CH[i], altitude, ...shape, ...physShape, coverageFilterWidth: CFW, shadow: layerShadow });
      // RULER-grain E3c 진단: 층 소광 배율(균일변수가 아니라 층 값 — legacy 이 매 프레임 재포장해도 남음). 기본 1 이면 손대지 않음.
      if (densityMul !== 1) layer.densityScale *= densityMul;
      clouds.cloudLayers.push(layer);
    }
    vst.lastPhysics = physLanes.some(Boolean) ? physLanes : null;
    // §178 g2 자격을 기억하고(setDate 가 다시 씀) 같은 규칙으로 한 번 겁니다 — 층 값은 위 생성자와 같고, 드리우는 층이 없으면 꼭대기를 0 으로.
    vst.castEligible = eligible;
    applyCastMask(shadow);
    // §136·§137 얼음·입자 광학 레인: physics+physicsIce 면 물리 값, 아니면 입자 물리 광학 레인(particleOpticalLane) 또는 손값 레인.
    const physIce = opt.physics && opt.physicsIce;
    const handIce = !physIce && (opt.iceHalo || opt.icePowderOff);
    const iceLanes = physIce ? physLanes
      : [0, 1, 2, 3].map(i => (useGenus && gl[i]
        ? particleOpticalLane(
          gl[i]!.genus,
          gl[i]!.opts as { haloWeight?: number; powderWeight?: number } | undefined,
          handIce ? { halo: opt.iceHalo, powderOff: opt.icePowderOff } : undefined,
        )
        : null));
    const iceOn = physIce || handIce || iceLanes.some(Boolean);
    // RULER-grain §8.2 셰이더 손잡이 — 종류 모형 여부와 무관하게 두 재질 모두(구름 패스 전용 손잡이는 그림자 패스에서 아무것도 안 함).
    for (const m of genusMats) setGrainKnobs(m, grainKnobs, opt.erodePixelAngleDeg);
    applyLightingFix();
    applyTsun();
    if (useGenus) {
      // §124: 층마다 종류별 무늬·단면. 종류가 없는 층은 기본 잡음을 같은 텍스처의 다른 채널에 둡니다.
      const north = new Vector3(), up = new Vector3(), east = new Vector3();
      nue.extractBasis(north, up, east);
      clouds.localWeatherRepeat.setScalar(1);
      // §131 K: 관측점을 국소 운량 ≈ 전역 운량인 칸으로(타일 바이트는 그대로). 장면 입력이 오프셋을 주면 그것이 우선.
      const hasCpuData = tex instanceof DataTexture && tex.image?.data instanceof Uint8Array;
      const camKm = hasCpuData && plan.flow && opt.flowCamCell && !p.weatherOffsetKm ? flowCamCellOffsetKm(tex.image.data as Uint8Array, tex.image.width, gl, GENUS_TILE_KM) : null;
      vst.lastCamKm = camKm;
      // §173 legacy 은 광선을 '고도 보정' 공간(ECEF + altitudeCorrection, 타원체 → 구)에서 걷습니다. 날씨 좌표 원점도 같은 공간에 둬야
      // 관측점이 무늬 원점에 놓입니다 — 보정 벡터의 북쪽 성분이 위도 36° 에서 ~20 km 라, 예전에는 거시 격자(고리 자료)가 그만큼 남쪽에 그려졌습니다.
      const altCorr = getAltitudeCorrectionOffset(position, atmosphereParams.bottomRadiusM, Ellipsoid.WGS84, new Vector3());
      const driftSec = vst.driftSecOverride ?? p.date.getTime() / 1000;
      withDeferredVariantRefresh(genusMats, () => {
        for (const m of genusMats) {
          setGenusUniforms(m, gl);
          setGenusSkeleton(m, gl, opt.skeleton >= 2);
          setGenusPhysics(m, iceLanes, iceOn, opt.keepIceShaderLoaded);
          setGenusLightFloors(m, opt.debugLightFloors);
          setGenusDiffuse(m, opt.diffuse);
          setFlowUniforms(m, gl, { density: flowDens, uv: flowUv, macroGrad: opt.macroGrad }, GENUS_TILE_KM);
          setCellUniforms(m, cellLanesOf(gl, p));
          setGenusDrift(m, gl, driftSec - p.date.getTime() / 1000, GENUS_TILE_KM, p.layers.slice(0, 4).map(L => L?.driftKm));
          setGenusLife(m, driftSec, gl);
          setWaveDrift(m, gl[0] ? flowParam(gl[0], 'windU', 0) : 0, gl[0] ? flowParam(gl[0], 'windV', 0) : 0, driftSec - p.date.getTime() / 1000, p.layers[0]?.driftKm);
          // 거시 격자는 표본 시각(장면 시각)에 자리가 맞으므로 그때부터 흐른 시간만큼만(km, 감싸지 않음)
          setMacroDrift(m, gl, driftSec - p.date.getTime() / 1000);
          if (opt.skeleton === 3) setSkeletonTilt(m, gl, opt.skeletonTiltScale);   // 드리프트 뒤(드리프트 0 으로 덮음)
          const [ox, oy] = p.weatherOffsetKm ?? camKm ?? [0, 0];
          vst.tsunObsKm = [ox, oy];   // §179 WP2 아틀라스 중심(종류 평면 km)
          const origin = position.clone().add(altCorr).addScaledVector(east, -ox * 1000).addScaledVector(north, -oy * 1000);
          setGenusFrame(m, { origin, east, north, tileM: GENUS_TILE_KM * 1000 });
        }
      });
      {
        const wp = (gl[0]?.opts as { wave?: WaveParams } | undefined)?.wave;
        if (wp) {
          const key = waveKey(wp);
          let wf = waveCacheGet(key);
          if (!wf) {
            wf = bakeWaveField(wp);
            waveCachePut(key, wf, true, true);
          }
          vst.activeWaveField = wf;
          // 2026-11-12 관측 일사 맞춤: 기둥 τ = densityScale × 레인 높이 × colMean 이 tauTarget 이 되게 레인 0 의 densityScale 을 바꿈(구름·그림자 패스 공용 층).
          const L0 = clouds.cloudLayers[0];
          const tauModel = L0 ? L0.densityScale * L0.height * wf.colMean : 0;
          let tauUsed = tauModel;
          if (L0 && wp.tauTarget && wp.tauTarget > 0 && tauModel > 0) { L0.densityScale *= wp.tauTarget / tauModel; tauUsed = wp.tauTarget; }
          vst.lastWaveInfo = { bakeMs: wf.bakeMs, tau: wf.tau, ...wf.stats, colMean: wf.colMean, tauModel, tauUsed };
        } else {
          vst.activeWaveField = null;
          vst.lastWaveInfo = null;
        }
        for (const m of genusMats) setWaveUniforms(m, wp ? vst.activeWaveField : null, wp?.baseM ?? 0, wp?.thickM ?? 1000);
        const bp = gl.map(L => (L?.opts as { billow?: BillowParams } | undefined)?.billow
          ?? (opt.billow && L && (L.genus === 'cu' || L.genus === 'cg' || L.genus === 'cb') ? BILLOW_DEFAULT : null));   // 2026-11-13 sc 뺌: 둥근 혹이 매끈한 덩어리에 종기처럼 붙음 — 층적운 결은 흐름 깎기(flowCarve·flowGrain)가 맡음
        const bFirst = bp.find(x => x) ?? null;
        const bLanes = bp.map(x => (x ? 1 : 0));
        vst.activeBillowOn = !!bFirst && bLanes.some(x => x > 0);
        for (const m of genusMats) setBillowUniforms(m, bFirst, bLanes);
        syncBillowInteractionUniform();
        if (vst.isInteracting) vst.farSunDirtyWhileInteracting = true; else applyFarSun(p, sunAltDeg);
      }
      // §156 거시 운량 격자 — 띠마다 고리 표본 → 격자(Barnes [+ 잡음]) → 텍스처, 타일 바이트 히스토그램(또는 GPU 타일 해석적 역함수) → 레인별 문턱 표.
      const getCachedMacroTable = (t: Texture, ch: number) => {
        if (t instanceof DataTexture && t.image?.data instanceof Uint8Array) {
          const ud = (t.userData ?? (t.userData = {})) as { macroTables?: (Float32Array | null)[] };
          if (!ud.macroTables) ud.macroTables = [null, null, null, null];
          if (!ud.macroTables[ch]) ud.macroTables[ch] = macroThresholdTable(t.image.data as Uint8Array, t.image.width, ch);
          return ud.macroTables[ch];
        }
        const g = gl[ch];
        const cover = g ? g.cover : (plan.plain[ch] ?? 0);
        return analyticalMacroThresholdTable(cover, gpuTileDPowOf(g, !!plan.flow));
      };
      if (opt.macro > 0 && p.macro) {
        const laneBand = [0, 1, 2, 3].map(i => (inputs[i] ? bandOfInput(inputs[i]) : null));
        disposeMacro();
        const samples = macroRingSamplesOf(p.macro);
        const samplesNext = p.macroNext ? macroRingSamplesOf(p.macroNext) : {};
        if (Object.keys(samples).length) {
          const n = opt.macroN, extentKm = 768;
          const useCachedDual = opt.macro === 1;
          const m: NonNullable<(typeof vst)['macro']> = {
            samples, states: {}, fields: {},
            texA: null as unknown as DataTexture, texB: null as unknown as DataTexture, lut: null as unknown as DataTexture,
            laneBand, n, extentKm, lastSec: vst.driftSecOverride,
            spanMs: p.macroSpanMs,
            cachedTex: useCachedDual,
          };
          if (useCachedDual) {
            m.texA = getOrBuildCachedMacroTex(samples, n, extentKm);
            m.texB = Object.keys(samplesNext).length ? getOrBuildCachedMacroTex(samplesNext, n, extentKm) : m.texA;
          } else {
            const tex0 = macroBuildFields(m, opt.macro === 2);
            m.texA = tex0; m.texB = tex0;
          }
          m.lut = makeMacroLutTexture([0, 1, 2, 3].map(i => (inputs[i] && laneBand[i] && samples[laneBand[i]!] ? getCachedMacroTable(tex, i) : null)));
          vst.macro = m;
          const initMix = useCachedDual ? macroMixAt(p.date, p.macroSpanMs) : 0;
          const pairTex = getMacroPairTex(m.texA, m.texB, n);
          gpuWeatherSim.reset();
          for (const mm of genusMats) setMacroUniforms(mm, { texA: m.texA, texB: m.texB, mix: initMix, extentKm, laneBand, lut: m.lut, pairTex });
        }
      } else {
        disposeMacro();
        gpuWeatherSim.reset();
      }
      if (!vst.macro) for (const mm of genusMats) setMacroUniforms(mm, null);
    } else {
      disposeMacro();
      for (const mm of genusMats) setMacroUniforms(mm, null);
      clouds.localWeatherRepeat.copy(baseWeatherRepeat);
      for (const m of genusMats) setWaveUniforms(m, null);
      vst.activeBillowOn = false;
      for (const m of genusMats) setBillowUniforms(m, null, []);
      withDeferredVariantRefresh(genusMats, () => {
        for (const m of genusMats) { setGenusUniforms(m, []); setGenusSkeleton(m, [], false); setGenusPhysics(m, [], false, opt.keepIceShaderLoaded); setGenusLightFloors(m, opt.debugLightFloors); setGenusDiffuse(m, opt.diffuse); setFlowUniforms(m, [], { density: false, uv: false }, GENUS_TILE_KM); setCellUniforms(m, null); setGenusFrame(m, null); }
      });
    }
    vst.weather = tex;
    clouds.localWeatherTexture = tex;
    vst.genLayers = gl; vst.genDate = p.date; vst.genUv = flowUv;
    applyFar2DState(plan, tex, nue, position);
    updateCity(p, p.date);
    const exposure = exposureFor(sunAltDeg, p);
    applyHaze(p.haze);
    applyCloudAir(p);
    renderer.toneMappingExposure = exposure;
    vst.last = { sunAltDeg, exposure };
  };
  const setScene = (p: VolumetricSceneInput) => {
    vst.sceneToken++;   // 진행 중인 비동기 생성은 버립니다
    cancelNativeBake(['weather', 'wave']);
    const plan = weatherPlan(p, false);
    if (canUseGpuWeatherTile(plan)) {
      const t0 = performance.now();
      const gpuTex = gpuWeatherTile.render(renderer, plan, opt.weatherPeriod);
      if (gpuTex) {
        vst.weatherMs = Math.max(0, performance.now() - t0);
        applyScene(p, plan, gpuTex);
        return;
      }
    }
    let tex = cacheGet(plan.key);
    if (!tex) {
      const t0 = Date.now();
      tex = plan.useGenus ? makeGenusWeather(plan.gl, plan.S, GENUS_TILE_KM, 7, plan.plain, plan.flow) : makeWeather(plan.plain, opt);
      vst.weatherMs = Date.now() - t0;
      cachePut(plan.key, tex, true, true);
    }
    applyScene(p, plan, tex);
  };
  /**
   * §127 하늘 화면용 — 날씨를 잘라 만들고(그동안 이전 장면을 계속 그림) 다 되면 장면을 바꿉니다. 더 새 호출이 오면
   * 이전 것은 버려지고 false 를 돌려줍니다. 날씨가 캐시에 있으면 곧바로 바꿉니다.
   * isFast 가 참이면 드래그 중 S=128 초고속 모드(30~50ms)로 생성합니다.
   */
  const setSceneAsync = async (p: VolumetricSceneInput, isFast = false, sliceMs = 12, onProgress?: (frac: number) => void, gen?: number): Promise<boolean> => {
    const my = ++vst.sceneToken;
    const activeGen = gen && gen > 0 ? gen : nextNativeBakeGen(['weather', 'wave']);
    const isCancelledWx = () => my !== vst.sceneToken || vst.disposed || isNativeBakeGenStale('weather', activeGen);
    const isCancelledWv = () => my !== vst.sceneToken || vst.disposed || isNativeBakeGenStale('wave', activeGen);
    const planFull = weatherPlan(p, false);
    const useGpuTile = canUseGpuWeatherTile(planFull);
    const plan = useGpuTile ? planFull : (isFast && (weatherCache.has(planFull.key) || sharedWeatherCpuCache.has(planFull.key)) ? planFull : weatherPlan(p, isFast));
    const wp = (plan.gl?.[0]?.opts as { wave?: WaveParams } | undefined)?.wave;
    const needWave = !!(wp && !waveCacheGet(waveKey(wp)));
    const tileShare = needWave ? 0.72 : 1.0;
    // 원시 파동은 다른 스레드에서 계산되므로 날씨 굽기와 동시에 시작(결과·화면 같음).
    if (needWave && wp) prefetchWaveRaw(wp);
    // 시작 로딩 화면이 떠 있는 동안은 조각을 키워 빨리 굽기(화면 열리면 원래 조각).
    const sliceEff = () => (isStartupPrewarmBoost() ? Math.max(sliceMs, PREWARM_SLICE_MS_STARTUP) : sliceMs);
    let tex: Texture | null = null;
    if (useGpuTile) {
      const t0 = performance.now();
      tex = gpuWeatherTile.render(renderer, plan, opt.weatherPeriod);
      if (tex) {
        vst.weatherMs = Math.max(0, performance.now() - t0);
        onProgress?.(tileShare);
      }
    }
    if (!tex) {
      tex = cacheGet(plan.key);
      if (!tex) {
        const t0 = Date.now();
        const pWx = perfBegin('구름굽기:날씨 텍스처');
        const cpuEntry = await getOrBakeWeatherCpu(plan, opt, sliceEff, isCancelledWx, isFast, undefined, f => onProgress?.(f * tileShare), activeGen);
        perfEnd(pWx, { 빠른모드: isFast });
        if (!cpuEntry) return false;
        if (isCancelledWx()) return false;
        tex = cacheGet(plan.key);
        if (!tex) return false;
        vst.weatherMs = Date.now() - t0;
      } else {
        onProgress?.(tileShare);
      }
    }
    if (my !== vst.sceneToken || vst.disposed) return false;
    // 파동 장(흐린 날 채우기 등)은 굽는 데 수 초 — 여기서 조각내 미리 구워 두면 applyScene 이 캐시를 씁니다.
    if (wp) {
      const key = waveKey(wp);
      if (!waveCacheGet(key)) {
        const t0 = Date.now();
        onProgress?.(0.78);
        const pWv = perfBegin('구름굽기:파동장');
        const waveCpu = await getOrBakeWaveCpu(wp, key, sliceEff, isCancelledWv, isFast, undefined, activeGen);
        perfEnd(pWv);
        if (!waveCpu) return false;
        if (isCancelledWv()) return false;
        if (!waveCacheGet(key)) return false;
        vst.weatherMs += Date.now() - t0;
      }
    }
    onProgress?.(1);
    const pAp = perfBegin('구름굽기:applyScene');
    applyScene(p, plan, tex);
    perfEnd(pAp);
    return true;
  };
  const hasCachedScene = (p: VolumetricSceneInput, isFast = false): boolean => {
    const planFull = weatherPlan(p, false);
    const useGpuTile = canUseGpuWeatherTile(planFull);
    const plan = useGpuTile ? planFull : (isFast && (weatherCache.has(planFull.key) || sharedWeatherCpuCache.has(planFull.key)) ? planFull : weatherPlan(p, isFast));
    if (!useGpuTile && !weatherCache.has(plan.key) && !sharedWeatherCpuCache.has(plan.key)) return false;
    const wp = (plan.gl?.[0]?.opts as { wave?: WaveParams } | undefined)?.wave;
    if (wp) {
      const wKey = waveKey(wp);
      if (!waveCacheMap.has(wKey) && !sharedWaveCpuCache.has(wKey)) return false;
    }
    return true;
  };
  const prewarmScenesAsync = async (
    inputs: VolumetricSceneInput[],
    shouldAbort?: () => boolean,
    onProgress?: (done: number, total: number, bucketFrac?: number) => void,
    shouldPause?: () => boolean,
    allowWhileInteracting = false,
  ): Promise<number> => {
    let doneCount = 0;
    const total = inputs.length;
    const seenKeys = new Set<string>();
    const seenWaveKeys = new Set<string>();
    const isPaused = () => (vst.isInteracting && !allowWhileInteracting) || !!shouldPause?.();
    const sliceNow = () => (vst.isInteracting ? PREWARM_SLICE_MS.interacting : isStartupPrewarmBoost() ? PREWARM_SLICE_MS_STARTUP : PREWARM_SLICE_MS.idle);
    for (let idx = 0; idx < inputs.length; idx++) {
      const p = inputs[idx];
      while (isPaused() && !shouldAbort?.() && !vst.disposed) {
        await new Promise(r => setTimeout(r, 80));
      }
      if (shouldAbort?.() || vst.disposed) return doneCount;
      const plan = weatherPlan(p, false);
      const useGpuTile = canUseGpuWeatherTile(plan);
      const wp = (plan.gl?.[0]?.opts as { wave?: WaveParams } | undefined)?.wave;
      const wKeyCheck = wp ? waveKey(wp) : '';
      const needWave = !!(wp && !waveCacheMap.has(wKeyCheck) && !sharedWaveCpuCache.has(wKeyCheck));
      const tileShare = needWave ? 0.72 : 1.0;
      if (needWave && wp) prefetchWaveRaw(wp);
      let didWork = false;
      if (!useGpuTile && !seenKeys.has(plan.key)) {
        seenKeys.add(plan.key);
        if (!weatherCache.has(plan.key) && !sharedWeatherCpuCache.has(plan.key)) {
          didWork = true;
          const pwGen = nextNativeBakeGen('weather');
          const baked = await getOrBakeWeatherCpu(plan, opt, sliceNow, () => !!shouldAbort?.() || vst.disposed || isNativeBakeGenStale('weather', pwGen), false, isPaused, f => onProgress?.(idx, total, f * tileShare), pwGen);
          if (!baked || shouldAbort?.() || vst.disposed) {
            return doneCount;
          }
        }
      }
      if (wp) {
        const wKey = waveKey(wp);
        if (!seenWaveKeys.has(wKey)) {
          seenWaveKeys.add(wKey);
          if (!waveCacheMap.has(wKey) && !sharedWaveCpuCache.has(wKey)) {
            didWork = true;
            onProgress?.(idx, total, 0.78);
            const pwvGen = nextNativeBakeGen('wave');
            const fieldCpu = await getOrBakeWaveCpu(wp, wKey, () => (isStartupPrewarmBoost() ? PREWARM_SLICE_MS_STARTUP : PREWARM_SLICE_MS.interacting), () => !!shouldAbort?.() || vst.disposed || isNativeBakeGenStale('wave', pwvGen), false, isPaused, pwvGen);
            if (!fieldCpu || shouldAbort?.() || vst.disposed) {
              return doneCount;
            }
          }
        }
      }
      if (didWork) {
        await new Promise(r => setTimeout(r, 0));
      }
      doneCount++;
      onProgress?.(idx + 1, total, 1);
    }
    return doneCount;
  };
  vst.disposed = false;
  const setPreset = (p: VolumetricPreset) => setScene(presetToInput(p));
  vst.viewOffsetYFrac = 0;
  /** 눈의 가로 자리(m, 북 · 동) — `setEyeOffset`. */
  vst.eyeNorthM = 0, vst.eyeEastM = 0;
  const setView = (az: number, el: number, fov: number, altitudeM?: number, rollDeg?: number, offsetYFrac?: number) => {
    if (offsetYFrac !== undefined && Number.isFinite(offsetYFrac)) vst.viewOffsetYFrac = Math.max(-0.45, Math.min(0.45, offsetYFrac));
    if (!vst.lastInput) return;
    vst.lastInput = {
      ...vst.lastInput,
      az,
      el,
      fov,
      rollDeg: rollDeg !== undefined ? rollDeg : vst.lastInput.rollDeg,
      altitudeM: altitudeM !== undefined ? altitudeM : vst.lastInput.altitudeM,
    };
    placeCamera(vst.lastInput);
  };
  /**
   * §155 드리프트 시계 — 하늘 화면이 씬 시각과 따로 주는 바람 드리프트 시각(초). 시각을 고정해 둔(SIM) 동안에도 구름이 실제 시간으로
   * 흘러가게, 부르는 쪽이 "씬 시각 + 그 시각을 고른 뒤 흐른 실제 시간" 을 넘깁니다. 없으면 씬 시각(하네스 렌더는 그대로 결정적).
   */
  const setDate = (date: Date, driftSec?: number) => {
    vst.driftSecOverride = driftSec ?? null;
    if (!vst.lastInput) return;
    vst.lastInput = { ...vst.lastInput, date };
    const prevTrueSunAlt = vst.lastTrueSunAlt;
    const sunAltDeg = sunAltAt(date);
    // 시간 이동(슬라이더 드래그 포함)으로 해 고도가 바뀌면 이전 시간대의 측광 배율(meterGain)을 로그 공간에서 1.0 쪽으로 연속 감쇠해 과노출·저노출 이월을 막습니다.
    const dAlt = Math.abs(vst.lastTrueSunAlt - prevTrueSunAlt);
    if (dAlt > 0.05 && Math.abs(vst.meterGain - 1) > 1e-3) {
      const decayK = Math.exp(-dAlt / 4.0);
      vst.meterGain = Math.exp(Math.log(vst.meterGain) * decayK);
      exposureMeter.gpuDecay(renderer, decayK);
      volumetricStats.meterGain = vst.meterGain;
    }
    if ((sunAltDeg > opt.shadowMinSunDeg) !== vst.lastShadow) {
      vst.lastShadow = sunAltDeg > opt.shadowMinSunDeg;
      // 씬 전체를 동기 재생성(makeGenusWeather)하면 슬라이더 드래그 중 ANR이 발생하므로
      // 구름 레이어의 그림자 플래그만 안전하게 갱신합니다 — §178 g2: applyScene 이 정한 자격(castEligible)만.
      applyCastMask(vst.lastShadow);
    }
    aerial.sunDirection.copy(sun);
    clouds.sunDirection.copy(sun);
    vst.lastSunAltForLight = sunAltDeg;
    applySunLight();
    if (opt.farSun && vst.lastInput) { if (vst.isInteracting) vst.farSunDirtyWhileInteracting = true; else applyFarSun(vst.lastInput, sunAltDeg); }
    // §179 T_sun: 해 12° 건넘에 글자 넣기·빼기, 아치 무게 w(θ) 갱신(끄면 아무것도 안 함).
    if (opt.tsun === 1 || opt.tsunRef !== 0) applyTsun();
    // §130 C3 층별 바람 드리프트 — 두 재질 모두(빠뜨리면 해 > 12° 의 층 그림자가 시간이 가며 구름에서 떨어집니다).
    if (vst.genLayers) {
      const driftSec = vst.driftSecOverride ?? date.getTime() / 1000;
      // macroSpanMs 가 있으면 거시 격자는 이미 date 시각으로 오일러 보간되어 있으므로 실제 경과 드리프트(driftSec - date)만 밀어 정시 점프를 없앱니다.
      const macroRefSec = (vst.macro?.spanMs ? date : (vst.genDate ?? date)).getTime() / 1000;
      const macroSec = driftSec - macroRefSec;
      const w0 = vst.genLayers[0];
      const wu0 = w0 ? flowParam(w0, 'windU', 0) : 0;
      const wv0 = w0 ? flowParam(w0, 'windV', 0) : 0;
      for (const m of genusMats) { setGenusLife(m, driftSec, vst.genLayers); setGenusDrift(m, vst.genLayers, driftSec - (vst.genDate ?? date).getTime() / 1000, GENUS_TILE_KM, vst.lastInput.layers.slice(0, 4).map(L => L?.driftKm)); setWaveDrift(m, wu0, wv0, driftSec - (vst.genDate ?? date).getTime() / 1000, vst.lastInput.layers[0]?.driftKm); setMacroDrift(m, vst.genLayers, macroSec); }
      if (vst.macro && opt.macro === 1 && vst.macro.spanMs) {
        const mix = macroMixAt(date, vst.macro.spanMs);
        for (const m of genusMats) setMacroMix(m, mix);
      } else if (vst.macro && opt.macro === 2) {
        // §156 거시 격자 시간 걸음(AR(1)) — 1 분마다 새 장을 B 에, 이전 B 를 A 로; 그 사이는 mix 로 섞습니다.
        if (vst.macro.lastSec == null) vst.macro.lastSec = driftSec;
        const elapsed = driftSec - vst.macro.lastSec;
        if (elapsed >= MACRO_STEP_SEC || elapsed < 0) {
          const dt = Math.min(3600, Math.max(0, elapsed));
          for (const b of ['low', 'mid', 'high'] as MacroBand[]) { const st = vst.macro.states[b]; if (st) stepMacroState(st, dt); }
          const next = macroBuildFields(vst.macro, true);
          if (vst.macro.texA !== vst.macro.texB) vst.macro.texA.dispose();
          vst.macro.texA = vst.macro.texB; vst.macro.texB = next; vst.macro.lastSec = driftSec;
          const pairTex = getMacroPairTex(vst.macro.texA, vst.macro.texB, vst.macro.n);
          for (const m of genusMats) setMacroUniforms(m, { texA: vst.macro.texA, texB: vst.macro.texB, mix: 0, extentKm: vst.macro.extentKm, laneBand: vst.macro.laneBand, lut: vst.macro.lut, pairTex });
        } else {
          for (const m of genusMats) setMacroMix(m, elapsed / MACRO_STEP_SEC);
        }
      }
      syncFar2DDrift();
    }
    updateCity(vst.lastInput, date);
    const exposure = exposureFor(sunAltDeg, vst.lastInput);
    applyHaze(vst.lastInput.haze);
    applyCloudAir(vst.lastInput);
    renderer.toneMappingExposure = exposure;
    vst.last = { sunAltDeg, exposure };
  };
  const scheduleAsyncRefine = () => {
    cancelRefine();
    if (vst.disposed || vst.isInteracting) return;
    const tok = vst.refineToken;
    const isStale = () => vst.disposed || vst.isInteracting || tok !== vst.refineToken;
    const needMacro = vst.macroDirtyWhileInteracting || !!(vst.macro && opt.macro === 1 && vst.lastInput?.macro && (vst.macro.texA.image.width < vst.macro.n || vst.macro.texB.image.width < vst.macro.n));
    const needFar = !!(opt.farSun && vst.lastInput && (vst.farMap?.draft || vst.farSunDirtyWhileInteracting));
    if (!needMacro && !needFar) return;
    const stepFarAsync = async () => {
      if (isStale() || !vst.lastInput) return;
      if (opt.farSun && (vst.farMap?.draft || vst.farSunDirtyWhileInteracting)) {
        vst.farSunDirtyWhileInteracting = false;
        await applyFarSunAsync(vst.lastInput, vst.lastSunAltForLight, isStale);
      }
    };
    if (!needMacro) {
      vst.refineTimer = setTimeout(() => { vst.refineTimer = null; void stepFarAsync(); }, 0);
      return;
    }
    const smA = macroRingSamplesOf(vst.lastInput!.macro);
    const smB = vst.lastInput!.macroNext ? macroRingSamplesOf(vst.lastInput!.macroNext) : {};
    const hasA = Object.keys(smA).length > 0;
    const hasB = Object.keys(smB).length > 0;
    if (!hasA) {
      if (needFar) vst.refineTimer = setTimeout(() => { vst.refineTimer = null; void stepFarAsync(); }, 0);
      return;
    }
    vst.refineTimer = setTimeout(() => {
      vst.refineTimer = null;
      void (async () => {
        if (isStale() || !vst.macro || !vst.lastInput) return;
        const fullA = await getOrBuildCachedMacroTexAsync(smA, vst.macro.n, vst.macro.extentKm, vst.macro.n);
        if (isStale() || !vst.macro || !vst.lastInput) return;
        const fullB = hasB ? await getOrBuildCachedMacroTexAsync(smB, vst.macro.n, vst.macro.extentKm, vst.macro.n) : fullA;
        if (isStale() || !vst.macro || !vst.lastInput) return;
        vst.macro.texA = fullA;
        vst.macro.texB = fullB;
        vst.macroDirtyWhileInteracting = false;
        const mix = macroMixAt(vst.lastInput.date, vst.macro.spanMs);
        const pairTex = getMacroPairTex(vst.macro.texA, vst.macro.texB, vst.macro.n);
        for (const mm of genusMats) setMacroUniforms(mm, { texA: vst.macro.texA, texB: vst.macro.texB, mix, extentKm: vst.macro.extentKm, laneBand: vst.macro.laneBand, lut: vst.macro.lut, pairTex });
        syncFar2DDrift();
        if (opt.farSun && vst.lastInput && (vst.farMap?.draft || vst.farSunDirtyWhileInteracting)) {
          await stepFarAsync();
        }
      })();
    }, 0);
  };
  const updateContinuousScene = (cont: VolumetricSceneInput) => {
    if (!vst.lastInput || !vst.weather) return;
    cancelRefine();
    const densityMul = opt.debugDensityMul;
    const flowDens = !!opt.flow && opt.genus && opt.flowDensity;
    const bandOf = (L: VolumetricLayerInput) => L.band ?? (L.baseKm >= 7 ? 'high' : L.baseKm >= 2 ? 'mid' : 'low');
    const bandShape = (b: 'low' | 'mid' | 'high') => (b === 'high' ? { height: 400, densityScale: 0.003 } : b === 'mid' ? { height: 900, densityScale: 0.015 } : { height: 1200, densityScale: 0.02 });
    const useFlow = opt.flow && opt.genus;
    for (let i = 0; i < 4; i++) {
      const cl = clouds.cloudLayers[i];
      const cL = cont.layers[i];
      const g = vst.genLayers[i];
      if (!cl || !cL) continue;
      if (g && cL.genus) {
        const origCover = Math.max(0, Math.min(1, cL.cover));
        // genus 가 바뀔 때(예: farOnly sc -> mist st) 이전 genus 의 GENUS_FLOW 기본값(ao: 3.5, flowMode: 2, thru: 0 등)이 남지 않도록 새 genus 기준으로 다시 병합하고 visCover 도 갱신합니다.
        const baseMerged = useFlow && g.genus !== cL.genus
          ? mergeFlowOpts({ genus: cL.genus, cover: flowCoverIn(cL.genus, origCover), opts: { ...cL.opts } }).opts
          : { ...g.opts, ...cL.opts };
        let nextOpts = { ...baseMerged, ...cL.opts };
        const rawCarve = (cL.opts as { flowCarve?: number } | undefined)?.flowCarve
          ?? (GENUS_FLOW[cL.genus] as { flowCarve?: number } | undefined)?.flowCarve
          ?? (nextOpts as { flowCarve?: number }).flowCarve;
        if (typeof rawCarve === 'number' && rawCarve > 0) {
          const tCarve = Math.max(0, Math.min(1, (origCover - 0.55) / 0.41));
          const carveScale = 1 - tCarve * tCarve * (3 - 2 * tCarve);
          nextOpts = { ...nextOpts, flowCarve: Math.round(rawCarve * carveScale * 100) / 100 };
        } else if (typeof rawCarve === 'number') {
          nextOpts = { ...nextOpts, flowCarve: rawCarve };
        }
        if (cL.genus !== 'ci') {
          const tFl = Math.max(0, Math.min(1, (origCover - 0.55) / 0.41));
          const autoFl = Math.round(tFl * tFl * (3 - 2 * tFl) * 0.36 * 20) / 20;
          const curFl = (nextOpts as { flowFloor?: number }).flowFloor ?? 0;
          if (autoFl > curFl) nextOpts = { ...nextOpts, flowFloor: autoFl };
        }
        vst.genLayers[i] = { ...g, genus: cL.genus, cover: origCover, visCover: origCover, opts: nextOpts };
      }
      const shape = vst.genLayers[i] ? genusLayerShape(vst.genLayers[i]!, flowDens) : bandShape(bandOf(cL));
      const height = cL.thicknessM ?? shape.height ?? cl.height;
      const skg = vst.genLayers[i]?.opts?.skeleton ?? vst.genLayers[i]?.opts?.skelGeom;
      const effHeight = skg ? skg.heightM : height;
      const explicitDs = typeof cL.opts?.densityScale === 'number' && Number.isFinite(cL.opts.densityScale) ? cL.opts.densityScale : undefined;
      const physRaw = vst.genLayers[i] && opt.physics
        ? layerPhysics(vst.genLayers[i]!.genus, (cL.physBaseKm ?? cL.baseKm) * 1000, effHeight, cont.thermo ?? vst.lastInput.thermo, genusEnvelope(vst.genLayers[i]!))
        : null;
      const phys = physRaw && Number.isFinite(physRaw.betaTop) && physRaw.betaTop >= 0 && physRaw.profile.every(Number.isFinite) ? physRaw : null;
      if (vst.lastPhysics) vst.lastPhysics[i] = phys;
      cl.altitude = skg ? skg.baseM : (phys && cL.physBaseKm != null ? cL.physBaseKm : cL.baseKm) * 1000;
      cl.height = effHeight;
      if (phys && cl.densityProfile) {
        cl.densityProfile.expTerm = phys.profile[0];
        cl.densityProfile.exponent = phys.profile[1];
        cl.densityProfile.linearTerm = phys.profile[2];
        cl.densityProfile.constantTerm = phys.profile[3];
      }
      if (!vst.activeWaveField || i > 0) {
        const physDs = phys ? phys.betaTop * (opt.physicsRenderComp ? physRenderComp(vst.genLayers[i]!.genus) : 1) : undefined;
        const ds = (explicitDs ?? physDs ?? shape.densityScale ?? cl.densityScale) * densityMul;
        if (Number.isFinite(ds) && ds >= 0) cl.densityScale = ds;
      }
    }
    if (vst.genLayers.some(Boolean)) {
      const physIce = opt.physics && opt.physicsIce;
      const handIce = !physIce && (opt.iceHalo || opt.icePowderOff);
      const contIceLanes = physIce && vst.lastPhysics ? vst.lastPhysics
        : [0, 1, 2, 3].map(i => (vst.genLayers[i]
          ? particleOpticalLane(
            vst.genLayers[i]!.genus,
            vst.genLayers[i]!.opts as { haloWeight?: number; powderWeight?: number } | undefined,
            handIce ? { halo: opt.iceHalo, powderOff: opt.icePowderOff } : undefined,
          )
          : null));
      const contIceOn = physIce || handIce || contIceLanes.some(Boolean);
      withDeferredVariantRefresh(genusMats, () => {
        for (const m of genusMats) {
          setGenusUniforms(m, vst.genLayers);
          setGenusPhysics(m, contIceLanes, contIceOn, opt.keepIceShaderLoaded);
          setGenusDiffuse(m, opt.diffuse);
          setFlowUniforms(m, vst.genLayers, { density: flowDens, uv: vst.genUv, macroGrad: opt.macroGrad }, GENUS_TILE_KM);
          setCellUniforms(m, cellLanesOf(vst.genLayers, cont));
        }
      });
    }
    let needRefine = false;
    if (vst.macro && opt.macro === 1 && cont.macro) {
      const smA = macroRingSamplesOf(cont.macro);
      const smB = cont.macroNext ? macroRingSamplesOf(cont.macroNext) : {};
      if (Object.keys(smA).length) {
        const hasB = Object.keys(smB).length > 0;
        const fullCached =
          hasCachedMacroTex(smA, vst.macro.n, vst.macro.extentKm) &&
          (!hasB || hasCachedMacroTex(smB, vst.macro.n, vst.macro.extentKm));
        const syncN = fullCached ? vst.macro.n : Math.min(vst.macro.n, 64);
        const draftCached =
          fullCached ||
          (hasCachedMacroTex(smA, syncN, vst.macro.extentKm) &&
            (!hasB || hasCachedMacroTex(smB, syncN, vst.macro.extentKm)));
        if (vst.isInteracting && !draftCached) {
          vst.macroDirtyWhileInteracting = true;
          needRefine = true;
        } else {
          if (syncN < vst.macro.n) {
            needRefine = true;
          } else {
            vst.macroDirtyWhileInteracting = false;
          }
          const texA = getOrBuildCachedMacroTex(smA, vst.macro.n, vst.macro.extentKm, syncN);
          const texB = hasB ? getOrBuildCachedMacroTex(smB, vst.macro.n, vst.macro.extentKm, syncN) : texA;
          const spanChanged = !vst.macro.spanMs || !cont.macroSpanMs || vst.macro.spanMs[0] !== cont.macroSpanMs[0] || vst.macro.spanMs[1] !== cont.macroSpanMs[1];
          if (spanChanged || texA !== vst.macro.texA || texB !== vst.macro.texB) {
            vst.macro.samples = smA;
            vst.macro.texA = texA;
            vst.macro.texB = texB;
            vst.macro.spanMs = cont.macroSpanMs;
            const mix = macroMixAt(cont.date, vst.macro.spanMs);
            const pairTex = getMacroPairTex(vst.macro.texA, vst.macro.texB, vst.macro.n);
            for (const mm of genusMats) setMacroUniforms(mm, { texA: vst.macro.texA, texB: vst.macro.texB, mix, extentKm: vst.macro.extentKm, laneBand: vst.macro.laneBand, lut: vst.macro.lut, pairTex });
          }
        }
      }
    }
    vst.genDate = cont.date;
    vst.lastInput = {
      ...vst.lastInput,
      date: cont.date,
      layers: cont.layers,
      haze: cont.haze,
      thermo: cont.thermo ?? vst.lastInput.thermo,
      macro: cont.macro ?? vst.lastInput.macro,
      macroNext: cont.macroNext ?? vst.lastInput.macroNext,
      macroSpanMs: cont.macroSpanMs ?? vst.lastInput.macroSpanMs,
      tileCoverEnvelope: cont.tileCoverEnvelope ?? vst.lastInput.tileCoverEnvelope,
    };
    // 연속 갱신(updateContinuousScene)에서도 2D 원거리 지평선 고리 덱(farBaseKm, farThickKm, farTauV, farCoverFb)과 드리프트를 동기화해 천장(3D)과 지평선 고리 덱(2D)의 단절을 막습니다.
    const contPlan = weatherPlan(vst.lastInput, false);
    applyFar2DState(contPlan, vst.weather, vst.curNue, vst.curPos);
    if (opt.farSun) {
      if (vst.isInteracting) {
        vst.farSunDirtyWhileInteracting = true;
      } else {
        vst.farSunDirtyWhileInteracting = false;
        applyFarSun(vst.lastInput, vst.lastSunAltForLight, true);
      }
    }
    applyHaze(vst.lastInput.haze);
    applyCloudAir(vst.lastInput);
    if (!vst.isInteracting && (needRefine || vst.farMap?.draft)) scheduleAsyncRefine();
  };

  /**
   * §179 WP2 구축기 입력 — 셰이더가 쓰는 값 그대로 읽음: 종류 평면 틀(genusOrigin·East·North·TileM 균일변수, §173 보정 원점), 해(clouds.sunDirection),
   * 층 높이(CloudLayer altitude·height = minLayerHeights·maxLayerHeights), 타일 운량(makeGenusWeather 입력 = 고정표 운량축), 거시 격자 바이트·mix·이류
   * (genusMacroMix·DriftU/V 균일변수). halfKm = maxRayKm + 4(설계 v2 §4.3, 없으면 400 으로 자름 — tsunAtlas 결정 A6).
   */
  const tsunBuildInputOf = (): TsunBuildInput | null => {
    const mat = clouds.cloudsPass.currentMaterial as unknown as { uniforms: Record<string, { value: unknown } | undefined> };
    const U = mat.uniforms;
    if (!(U.genusPlanar && (U.genusPlanar.value as number) > 0.5)) return null;
    type TK = 'genusOrigin' | 'genusEast' | 'genusNorth' | 'genusTileM'; if ((['genusOrigin', 'genusEast', 'genusNorth', 'genusTileM'] as TK[]).some(k => !U[k])) return null; /* 균일변수가 빠지면 `!` 로 터지지 않고 건너뜀 */ const v3 = (k: TK): [number, number, number] => { const v = U[k]!.value as Vector3; return [v.x, v.y, v.z]; };
    const warnings: string[] = [];
    let maxRay = opt.maxRayKm;
    if (maxRay == null) { maxRay = Math.min(400, vst.baseMaxRay / 1000); warnings.push(`maxRayKm null — halfKm from legacy maxRayDistance capped at 400 km (${maxRay} km)`); }
    const dU = U.genusMacroDriftU?.value as Vector4 | undefined, dV = U.genusMacroDriftV?.value as Vector4 | undefined;
    const mixU = (U.genusMacroMix?.value as number | undefined) ?? 0;
    const lanes: (TsunLaneInput | null)[] = [0, 1, 2, 3].map(i => {
      const g = vst.genLayers[i], layer = clouds.cloudLayers[i];
      if (!g || !layer || !(layer.height > 0) || !(layer.densityScale > 0)) return null;
      const band = vst.macro?.laneBand[i] ?? null;
      const comp = (v: Vector4 | undefined) => (v ? [v.x, v.y, v.z, v.w][i] : 0);
      return {
        genus: g.genus, tileCover: g.cover, baseKm: layer.altitude / 1000, topKm: (layer.altitude + layer.height) / 1000, densityScale: layer.densityScale,
        macro: vst.macro && band ? {
          n: vst.macro.n, extentKm: vst.macro.extentKm, dataA: vst.macro.texA.image.data as Uint8Array, dataB: vst.macro.texB === vst.macro.texA ? null : (vst.macro.texB.image.data as Uint8Array),
          mix: mixU, channel: (band === 'low' ? 0 : band === 'mid' ? 1 : 2) as 0 | 1 | 2, driftKm: [comp(dU), comp(dV)] as [number, number],
        } : null,
      };
    });
    return {
      frame: { originM: v3('genusOrigin'), eastM: v3('genusEast'), northM: v3('genusNorth'), tileM: U.genusTileM!.value as number },
      centerKm: [vst.tsunObsKm[0], vst.tsunObsKm[1]], sunDir: [clouds.sunDirection.x, clouds.sunDirection.y, clouds.sunDirection.z],
      bottomRadiusKm: atmosphereParams.bottomRadiusM / 1000, n: opt.tsunN, halfKm: maxRay + 4, rangeKm: opt.tsunRangeKm, arch: opt.archLight === 1, lanes, warnings,
    };
  };
  // §179 만들 때 tsun 1 이면 샘플러 한도를 여기서 점검(장면 전이라 글자는 아직 넣지 않음). 끄면 아무것도 안 함.
  applyTsun();
  ckpt('끝(객체 조립)');

  return { applyScene, setScene, setSceneAsync, hasCachedScene, prewarmScenesAsync, setPreset, setView, setDate, scheduleAsyncRefine, updateContinuousScene, tsunBuildInputOf };
}
export type VolC4 = VolC3 & ReturnType<typeof runVolStage3>;
