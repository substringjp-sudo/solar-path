/**
 * volumetricScene.ts — `createVolumetricScene` 의 본 함수(단계 함수 연결 + 공개 API 객체).
 * 2026-12-09 분해: 모듈 수준 코드(타입 · 상수 · 도우미)는 `volumetricSceneCore.ts`(여기서 다시 내보냄), 본문은 `volumetricScene{Setup,Bake,Weather,Scene}.ts` 단계 함수.
 * 아래는 원래 머리말.
 */
/**
 * volumetricScene.ts — **볼륨 구름 시험판** (2026-10-03, 문서 §123).
 *
 * 지금 하늘은 층마다 두께 한 장을 그리는 2.5D 판(CloudSlab)이라 아래에서 본 "흰 꼭대기·잿빛 밑동"을 원리적으로
 * 못 그립니다(§122, 가나자와 10/03). 업계 표준인 미리 계산한 대기(Bruneton) + 볼륨 레이마칭 구름을
 * three.js 로 구현한 legacy three-geospatial 을 **휴대폰(expo-gl)에서** 돌릴 수 있는지 재려는 판입니다.
 *
 * 앱 용량을 늘리지 않으려고 자산 파일을 싣지 않습니다:
 *  - 대기 표(25MB)는 기기 GPU 에서 PrecomputedTexturesGenerator 로 만듭니다 — float 렌더 타깃이 되는지가
 *    그 자체로 시험입니다.
 *  - 구름 모양·잔모양·난류는 legacy 의 절차 텍스처로, 지역 날씨는 여기서 잡음으로 만듭니다.
 *  - 시공간 청색 잡음(STBN, 1MB)은 백색 잡음으로 대신합니다(조금 더 거칩니다).
 *
 * 하네스(웹)와 앱이 같은 이 파일을 씁니다.
 */
import { cloudBeamOf, cloudDiscOf } from './cloudBeam';
import { createDemPatchLink } from './volumetricDemLink'; import type { DemPatch } from '../../utils/terrain/demTiles';
import { Texture, Uniform, Vector4, WebGLRenderer } from 'three';
import { type NightLights } from '../../utils/buildings/cityLightMap';
import { atmosGeneratorCache } from './volumetricCache';
import { setGenusDiffuse, setGenusPhysics, setGrainKnobs, withDeferredVariantRefresh } from './cloudGenusShaders';
import { setCellUniforms } from './cloudCells';
import { hdrAutoExposure, meterSmooth } from './exposureMeter';
import { FOG_G } from '../../utils/weather/sunVisibility'; import { groundFogAt } from './groundFog'; import { hazeLayerParams, hazeMeanExtKm } from './hazeLayer';
import { isMaterialCompiled } from '../../utils/perf/staggeredShaderCompiler';
import { cancelNativeBake } from '../../../modules/native-bake';
import { volumetricStats } from '../../utils/perf/volumetricGovernor';
import { BILLOW_DEFAULT, setBillowUniforms, type BillowParams } from './cloudBillow';
import { setCloudsCamMotion } from './cloudTemporalPatch';
import { checkTsunSamplerBudget, TSUN_OPTIONS_OFF, validateTsunAtlas, validateTsunOptions } from './cloudTsun';
import { perfMark } from '../../utils/perf/appPerf';
export * from './volumetricSceneCore';
import type { VolumetricScene } from './volumetricSceneCore';
import { readGlInfo, VolumetricQuality, HIGH_QUALITY_MIN_UNITS, LOW_MIN_STEP_M, VolumetricOptions, MANUAL_EXPOSURE_BASE } from './volumetricSceneCore';
import type { CreateVolumetricOptions, VolC0 } from './volumetricSceneShared';
import { runVolStage0 } from './volumetricSceneSetup';
import { runVolStage1 } from './volumetricSceneBake';
import { runVolStage2 } from './volumetricSceneWeather';
import { runVolStage3 } from './volumetricSceneScene';
import { getDefaultEngineProfile } from './engineProfile';

export async function createVolumetricScene(
  renderer: WebGLRenderer, width: number, height: number,
  options: CreateVolumetricOptions = {},
): Promise<VolumetricScene> {
  const c0: VolC0 = { renderer, width, height, options };
  const c1 = { ...c0, ...(await runVolStage0(c0)) };
  const c2 = { ...c1, ...(await runVolStage1(c1)) };
  const c3 = { ...c2, ...(runVolStage2(c2)) };
  const c4 = { ...c3, ...(runVolStage3(c3)) };
  const { uToneChroma, uToneSunAlt, meterGainOn, inlineToneOn, mainEffectPass, clouds, toneMapping, sunAltAt, updateCity, exposureFor, opt, baseMarch, applySunMarch, applyPrimaryMarch, updateLod, camera, setPreset, setScene, setSceneAsync, hasCachedScene, prewarmScenesAsync, cancelRefine, precompileVolStep, setView, placeCamera, setDate, updateContinuousScene, maxTextureUnits, bakeEnabled, applyMaxRay, applySunLight, applyInteractionLod, applyTsun, scheduleAsyncRefine, genusMats, applyCloudLight, applyLightingFix, lightingFlags, cellLanesOf, syncBillowInteractionUniform, exposureMeter, aerial, releaseBakeRTs, shrinkLegacyBuffers, syncEngineResources, triggerLightningImpl, stepUnifiedFrame, uFrame, gpuWeatherSim, terrainWave, gpuWeatherTile, gpuFarSun, gpuCloudGrowthSim, customCloudPass, volSurfacePass, volWebComposer, tonePass, setCloudAlphaOut, composer, collectVolPassTargets, volDiag, baseExposureFor, meterPhysScaleFor, probeSamplers, setTerrainDistance, setWaterWind, tsunBuildInputOf, disposeMacro, macroTexCache, farSunTexPool, weatherCache, waveCacheMap, waveGpuLru, vst } = c4;
  /** GPU 결정일 때 거울(배율)을 한 번 읽어 vst.meterGain 에 맞춥니다 — 내보내기·측정처럼 정확한 값이 필요한 곳 앞에서만. */
  const syncMeterMirror = () => {
    if (!exposureMeter.gpu) return;
    const m = exposureMeter.gpuMirror(renderer);
    if (m) vst.meterGain = m.gain;
  };
  let surfaceWaitingNow = false;

  return {
    debug: { clouds, toneMapping, cloudPass: customCloudPass },
    spectral: vst.spectral,
    weatherMs: () => vst.weatherMs,
    waveInfo: () => vst.lastWaveInfo,
    farInfo: () => vst.lastFarInfo,
    airShade: () => vst.lastAirShade,
    cityInfo: () => vst.cityState,
    setCityMap: (m: NightLights | null) => {
      vst.cityMap = m;
      vst.cityField?.tex.dispose(); vst.cityField = null;
      if (vst.lastInput) {
        vst.lastSunAltForLight = sunAltAt(vst.lastInput.date);
        updateCity(vst.lastInput, vst.lastInput.date);
        const exposure = exposureFor(vst.lastSunAltForLight, vst.lastInput);
        renderer.toneMappingExposure = exposure;
        vst.last = { sunAltDeg: vst.lastSunAltForLight, exposure };
      }
    },
    setCityLight: (v: number) => {
      const c = Math.max(0, Math.min(1, v));
      if (Math.abs(c - vst.cityLight) < 1e-3) return;
      vst.cityLight = c;
      if (!vst.lastInput) return;
      const d = vst.lastInput.date;
      vst.lastSunAltForLight = sunAltAt(d);
      updateCity(vst.lastInput, d);
      const exposure = exposureFor(vst.lastSunAltForLight, vst.lastInput);
      renderer.toneMappingExposure = exposure;
      vst.last = { sunAltDeg: vst.lastSunAltForLight, exposure };
    },
    setCityTerrainExpScale: (s: number) => {
      const next = Number.isFinite(s) ? Math.max(0.1, Math.min(2, s)) : 1;
      if (Math.abs(next - vst.cityTerrainExpScale) < 1e-3) return;
      vst.cityTerrainExpScale = next;
      if (vst.lastInput) updateCity(vst.lastInput, vst.lastInput.date);
    },
    setAccumulating: (active: boolean) => {
      if (vst.isAccumulating === active) return;
      vst.isAccumulating = active;
      if (active) {
        vst.savedAccumResScale = clouds.resolutionScale;
        clouds.resolutionScale = Math.min(vst.savedAccumResScale, 0.28);
        clouds.clouds.minStepSize = Math.max(vst.baseMinStepSize, 120);
        clouds.clouds.maxIterationCountToSun = Math.min(opt.sunMarch?.[0] ?? baseMarch.n ?? 6, 4);
      } else {
        if (vst.savedAccumResScale !== null) {
          clouds.resolutionScale = vst.savedAccumResScale;
          vst.savedAccumResScale = null;
        }
        applyInteractionLod();
      }
      clouds.temporalUpscale = active ? false : opt.temporalUpscale;
      clouds.shadow.temporalPass = active ? false : opt.shadowTemporal;
      if (opt.cloudEngine === 'custom') {
        customCloudPass.setSize(vst.viewW, vst.viewH, clouds.resolutionScale);
        shrinkLegacyBuffers();
      }
      if (active) applyPrimaryMarch();
      updateLod();
    },
    exposureRel: () => Math.max(0.015, Math.min(64, vst.exposureScale)) * vst.spotGain * (vst.exposureMode === 'metered' && !(vst.lastInput && vst.lastInput.exposure != null) ? vst.meterGain : 1),
    setExposureScale: (s: number) => {
      const next = Number.isFinite(s) ? Math.max(0.015, Math.min(64, s)) : 1;
      if (Math.abs(next - vst.exposureScale) < 1e-4) return;
      vst.exposureScale = next;
      if (!vst.lastInput) return;
      const exposure = exposureFor(vst.lastSunAltForLight, vst.lastInput);
      renderer.toneMappingExposure = exposure;
      vst.last = { sunAltDeg: vst.lastSunAltForLight, exposure };
    },
    flowInfo: () => {
      const st = (vst.weather?.userData as { flow?: { s90?: number; hoursUsed?: number } } | undefined)?.flow;
      return { s90: st?.s90 ?? null, hoursUsed: st?.hoursUsed ?? null, camKm: vst.lastCamKm };
    },
    physicsInfo: () => vst.lastPhysics,
    camera,
    setPreset,
    setScene,
    setSceneAsync,
    hasCachedScene,
    prewarmScenesAsync,
    cancelAsync: () => {
      vst.sceneToken++;
      cancelRefine();
      cancelNativeBake(['weather', 'wave']);
    },
    setStaggeredCompile: (enabled: boolean) => { vst.staggeredVolCompile = !!enabled; },
    precompileStep: precompileVolStep,
    setView,
    exportJob: () => (vst.lastInput && (syncMeterMirror(), true) ? JSON.stringify({ name: 'phone', glInfo: readGlInfo(renderer.getContext() as WebGL2RenderingContext), input: vst.lastInput, options: opt, exposureScale: vst.exposureScale * (vst.lastInput.exposure == null && vst.exposureMode === 'metered' ? vst.meterGain : 1), exposureInfo: { scale: vst.exposureScale, meterGain: vst.meterGain, mode: vst.exposureMode } }) : null),
    setEyeGround: (groundM: number | null) => {
      const g = groundM != null && Number.isFinite(groundM) ? groundM : null;
      if (g === vst.eyeGroundM) return;
      vst.eyeGroundM = g;
      if (vst.lastInput) placeCamera(vst.lastInput);
    },
    setEyeOffset: (northM: number, eastM: number) => {
      const n = Number.isFinite(northM) ? northM : 0, e = Number.isFinite(eastM) ? eastM : 0;
      if (n === vst.eyeNorthM && e === vst.eyeEastM) return;
      vst.eyeNorthM = n; vst.eyeEastM = e;
      if (vst.lastInput) placeCamera(vst.lastInput);
    },
    setDate,
    updateContinuousScene,
    lastScene: () => vst.last,
    // 품질 단계가 2차 행진 값을 덮어쓰므로 다시 겁니다.
    setQuality: q0 => {
      // 기기 텍스처 단위가 모자라면 H 를 M 으로(구름 패스가 H 에서 17 개 — 한도 16 이면 셰이더가 안 만들어져 화면이 깨짐. 하네스 측정 2026-11-26).
      const units = maxTextureUnits();
      const q: VolumetricQuality = q0 === 'high' && typeof units === 'number' && units > 0 && units < HIGH_QUALITY_MIN_UNITS ? 'medium' : q0;
      // §179 T_sun 이 켜져 있으면 새 단계의 샘플러 한도를 바꾸기 전에 점검(넘으면 throw — 상태를 바꾸지 않음).
      if (opt.tsun === 1) checkTsunSamplerBudget(q, maxTextureUnits());
      vst.curQuality = q;
      // §169 legacy 품질 단계는 resolutionScale 까지 1 로 덮어씁니다. 하늘 화면은 해상도를 품질 다음에 다시 걸지 않아
      // (자동 조절기가 값이 그대로면 null) 기기가 설정 0.5 대신 1.0 으로 그렸습니다 — 하네스는 품질 뒤에 해상도를 걸어 0.5.
      const res = clouds.resolutionScale;
      clouds.qualityPreset = q;
      if (bakeEnabled) clouds.lightShafts = false;   // 굽기는 그림자 지도 샘플러를 빌려 씀 — 빛줄기(그림자 지도 패스)와 같이 못 씀
      clouds.resolutionScale = res;
      // §140 low 프리셋의 1차 행진 최소 보폭 100 m 는 모양 잡음(수백 m 주기)을 성기게 떠서 텍셀마다 투과율이 3~4 텍셀 덩어리로 흔들립니다
      // (기기 캡처의 흰 점·알갱이; 하네스 low 렌더 알파 편차 0.0070 → 0.0044, medium 0.0045). 보폭만 medium 과 같은 50 m 로 — 반복 수 200·종료 투과율 0.1 은 그대로.
      if (q === 'low') clouds.clouds.minStepSize = LOW_MIN_STEP_M;
      vst.baseMinStepSize = clouds.clouds.minStepSize;
      vst.baseMaxIter = clouds.clouds.maxIterationCount;
      vst.baseMaxRay = clouds.clouds.maxRayDistance;
      applyMaxRay();
      vst.baseAccurate = clouds.clouds.accurateSunSkyLight;
      applySunLight();
      baseMarch.n = clouds.clouds.maxIterationCountToSun;
      baseMarch.step = clouds.clouds.minSecondaryStepSize;
      baseMarch.scale = clouds.clouds.secondaryStepScale;
      applyInteractionLod();
      applyTsun();
      if (opt.cloudEngine === 'custom') shrinkLegacyBuffers();
    },
    setGpuGuardLevel: level => {
      if (vst.gpuGuardLevel === level) return;
      vst.gpuGuardLevel = level;
      applyInteractionLod();
    },
    setInteracting: (active, deferFarSun = false) => {
      if (vst.isInteracting === active) return;
      vst.isInteracting = active;
      applyInteractionLod();
      if (active) {
        cancelRefine();
      } else if (!deferFarSun) {
        scheduleAsyncRefine();
      }
    },
    setOptions: (o, reapply = true) => {
      // §179 합친 값으로 먼저 점검 — throw 하면 옵션을 바꾸지 않음. 하늘 화면은 매 프레임 부르므로 T_sun 이 꺼져 있고 관련 키(T_sun 손잡이·genus·diffuse)를
      // 건드리지 않으면 건너뜀(이미 점검한 값 그대로).
      if (opt.tsun === 1 || opt.tsunRef !== 0 || Object.keys(o).some(k => k in TSUN_OPTIONS_OFF || k === 'genus' || k === 'diffuse')) {
        const next = { ...opt, ...o } as VolumetricOptions;
        validateTsunOptions(next);
        if (next.tsun === 1) checkTsunSamplerBudget(vst.curQuality, maxTextureUnits());
      }
      const isoptChangedDetail = ('billow' in o && o.billow !== opt.billow) || ('cells' in o && o.cells !== opt.cells);
      const engineChanged = 'cloudEngine' in o && o.cloudEngine !== opt.cloudEngine;
      Object.assign(opt, o);
      if (engineChanged) {
        customCloudPass.resetHistory();
        syncEngineResources();
      }
      withDeferredVariantRefresh(genusMats, () => {
        applyInteractionLod();
        updateLod();
        clouds.temporalUpscale = opt.temporalUpscale;
        clouds.shadow.temporalPass = opt.shadowTemporal;
        applySunLight();
        applyMaxRay();
        applyLightingFix();
        volWebComposer?.syncAerialShader();
        volSurfacePass?.setLightingFlags(lightingFlags());
        if (opt.keepIceShaderLoaded && !vst.lastInput) {
          const initGrain = { refine: opt.refineOnHit, sunLowpass: opt.sunLowpass, erode: opt.erodeCentered, jitter: opt.jitterMode };
          for (const m of genusMats) {
            setGrainKnobs(m, initGrain, opt.erodePixelAngleDeg);
            setGenusDiffuse(m, opt.diffuse);
            setGenusPhysics(m, [], false, true);
          }
        }
        applyTsun();
      });
      if (opt.cloudEngine === 'custom') shrinkLegacyBuffers();
      if (isoptChangedDetail && vst.lastInput && vst.genLayers) {
        const bp = vst.genLayers.map(L => (L?.opts as { billow?: BillowParams } | undefined)?.billow
          ?? (opt.billow && L && (L.genus === 'cu' || L.genus === 'cg' || L.genus === 'cb') ? BILLOW_DEFAULT : null));
        const bFirst = bp.find(x => x) ?? null;
        const bLanes = bp.map(x => (x ? 1 : 0));
        vst.activeBillowOn = !!bFirst && bLanes.some(x => x > 0);
        for (const m of genusMats) {
          setBillowUniforms(m, bFirst, bLanes);
          setCellUniforms(m, cellLanesOf(vst.genLayers, vst.lastInput));
        }
        syncBillowInteractionUniform();
      }
      // §130 하늘 화면은 reapply=false 로 부르고 제 키를 비워 setSceneAsync 로 다시 만듭니다(흐름 날씨를 동기로 만들면 수 초 멈춤).
      if (vst.lastInput && reapply) setScene(vst.lastInput);
    },
    setCloudAccumActive: on => {
      if (vst.accumActive === on) return; vst.accumActive = on;
      const rmU = clouds.uniforms;
      if (rmU.cloudAccum) rmU.cloudAccum.value = on ? Math.max(0.02, Math.min(1, opt.cloudAccum)) : 1;
    },
    setCamMotion: m => {
      setCloudsCamMotion(clouds, m);
      vst.customCamMotion = Number.isFinite(m) ? Math.max(0, Math.min(1, m)) : 0;
    },
    setExposureMode: (mode, ev = 0) => {
      const man = MANUAL_EXPOSURE_BASE * Math.pow(2, Math.max(-8, Math.min(14, Number.isFinite(ev) ? ev : 0)));
      if (mode === vst.exposureMode && Math.abs(man - vst.manualExposure) < 1e-6) return;
      vst.exposureMode = mode; vst.manualExposure = man;
      if (mode !== 'metered') { vst.meterGain = 1; exposureMeter.reset(); exposureMeter.gpuReset(renderer); }
      if (!vst.lastInput) return;
      const exposure = exposureFor(vst.lastSunAltForLight, vst.lastInput);
      renderer.toneMappingExposure = exposure;
      vst.last = { sunAltDeg: vst.lastSunAltForLight, exposure };
    },
    setGroundGrain: mode => {
      const au = (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms;
      au.get('groundGrain')!.value = mode;
    },
    setResolutionScale: s => { clouds.resolutionScale = s; customCloudPass.setSize(vst.viewW, vst.viewH, s); if (opt.cloudEngine === 'custom') shrinkLegacyBuffers(); updateLod(); },
    resolutionScale: () => clouds.resolutionScale,
    atmosphereLuts: () => {
      const a = aerial as unknown as { transmittanceTexture: Texture | null; irradianceTexture: Texture | null; scatteringTexture: Texture | null; singleMieScatteringTexture: Texture | null; atmosphere: { bottomRadiusM: number; topRadiusM: number } };
      if (!a.transmittanceTexture || !a.scatteringTexture || !a.irradianceTexture || !a.singleMieScatteringTexture) return null;
      return { transmittance: a.transmittanceTexture, irradiance: a.irradianceTexture, scattering: a.scatteringTexture, singleMie: a.singleMieScatteringTexture, earthRadiusM: a.atmosphere.bottomRadiusM, atmosTopM: a.atmosphere.topRadiusM };
    },
    surfaceFogExtinctionKm: () => {
      const au = (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms;
      const hazeOnV = Number(au.get('hazeOn')?.value ?? 0) > 0.5;
      const hazePV = au.get('hazeP')?.value as Vector4 | undefined;
      const aod = hazeOnV && hazePV ? Math.max(0, hazePV.x) : 0;
      // 땅~눈 평균 연무 소광(셰이더 연무와 같은 연직 분포). 눈이 땅 가까이면 지표 소광.
      const kHaze = hazeMeanExtKm(hazeLayerParams(vst.lastInput?.haze, (vst.lastInput?.heightM ?? 0) / 1000), aod, Math.max(0, vst.lastInput?.altitudeM ?? 0) / 1000);
      const sm = (v: number, e0: number, e1: number) => {
        const t = Math.max(0, Math.min(1, (v - e0) / Math.max(1e-6, e1 - e0)));
        return t * t * (3 - 2 * t);
      };
      const shade = Math.max(0, Math.min(1, Math.max(Number(au.get('cloudAirShade')?.value ?? 0), Number(au.get('farAirShade')?.value ?? 0))));
      const baseRelKm = Number(au.get('cloudAirBaseRelKm')?.value ?? 50);
      const inCloud = Math.max(
        1.0 - sm(baseRelKm, -0.08, 0.015),
        (1.0 - sm(baseRelKm, 0.015, 0.42)) * sm(shade, 0.42, 0.85) * 0.85,
      ) * shade;
      const kCloud = inCloud * 1.85;
      return kHaze + kCloud + groundFogAt(vst.lastInput).extKm;
    },
    surfaceSunTransmittance: () => {
      const au = (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms;
      const sinAlt = Math.max(0.06, Math.sin((Math.max(0, vst.lastTrueSunAlt) * Math.PI) / 180));
      const layers = vst.lastInput?.layers ?? [], waveTau = vst.lastWaveInfo?.tauUsed;
      const tFar = Math.max(0, Math.min(1, 1 - vst.farAirShadeV));
      const cloudDirect = cloudBeamOf(layers, vst.lastSunAltForLight, waveTau) * tFar, disc = cloudDiscOf(layers, vst.lastTrueSunAlt, waveTau) * tFar;
      const hazeOnV = Number(au.get('hazeOn')?.value ?? 0) > 0.5;
      const hazePV = au.get('hazeP')?.value as Vector4 | undefined;
      const aod = hazeOnV && hazePV ? Math.max(0, hazePV.x) : 0;
      const aodEff = aod * (1 - 0.52 * Math.max(0, Math.min(1, hazePV?.w ?? 0.95)) * Math.pow(Math.max(0, Math.min(0.95, hazePV?.z ?? 0.7)), 2));
      const tHaze = Math.exp(-Math.min(20, aodEff / sinAlt));
      const tFog = Math.exp(-(1 - FOG_G * FOG_G) * groundFogAt(vst.lastInput).tauAbove / sinAlt);
      return { direct: Math.max(0, Math.min(1, cloudDirect * tHaze * tFog)), cloudDirect, disc, diffuse: Math.max(0.05, Math.min(1, vst.lastDeckT)) };
    },
    setToneChroma: s => { uToneChroma.value = Math.max(0, Math.min(1, s)); }, setHazeDiag: m => { const fx = aerial as unknown as { uniforms: Map<string, Uniform>; defines: Map<string, string>; setChanged(): void }; const v = Math.max(0, Math.min(8, Math.round(m))); const u = fx.uniforms.get('hazeDiag'); if (u) u.value = v; if ((v > 0) !== fx.defines.has('HAZE_DIAG')) { if (v > 0) fx.defines.set('HAZE_DIAG', '1'); else fx.defines.delete('HAZE_DIAG'); fx.setChanged(); volWebComposer?.syncAerialShader(); } }, // 진단 끔이면 셰이더에서 통째로 빠짐(끔에도 곱셈·분기가 남아 2.5~3 ms 들던 것, 2026-12-19) setSolarSlope: (k, alt, az) => gpuCloudGrowthSim.setSolarSlope(k, alt, az), setTerrainWave: on => terrainWave.setEnabled(on),
    render: dt => {
      stepUnifiedFrame(dt);
      uToneSunAlt.value = vst.lastSunAltForLight;
      // GPU 측광 배율 텍스처(meterGainOn)가 꺼져 있으면 대기+ACES 톤매핑을 단일 패스로 병합(샘플러 추가 0, HDR FBO 1패스 생략).
      const needSplitTone = meterGainOn.value > 0.5;
      if (volWebComposer) {
        setCloudAlphaOut(false);
        volWebComposer.render(dt, needSplitTone, true);
        if (needSplitTone) uFrame.splitToneFrames++;
        else uFrame.mergedToneFrames++;
      } else if (composer && mainEffectPass && tonePass) {
        if (needSplitTone) {
          inlineToneOn.value = 0;
          tonePass.enabled = true;
          mainEffectPass.renderToScreen = false;
          tonePass.renderToScreen = true;
          setCloudAlphaOut(false);
          composer.render(dt);
          uFrame.splitToneFrames++;
        } else {
          inlineToneOn.value = 1;
          tonePass.enabled = false;
          mainEffectPass.renderToScreen = true;
          setCloudAlphaOut(false);
          composer.render(dt);
          uFrame.mergedToneFrames++;
        }
      }
    },
    // 마지막 패스를 화면 대신 출력 버퍼로 — 병합 프레임(tonePass 비활성)은 outputBuffer, 측광용 분할 프레임은 inputBuffer 에 결과가 담깁니다.
    // postprocessing 은 렌더러의 autoClear 를 끕니다 — 하늘 화면 합성기는 제 몫을 스스로 정하지만, 다른 직접 그리기
    // 경로(스냅샷 등)가 놀라지 않게 되돌립니다.
    renderToTexture: dt => {
      // 분할 컴파일 활성 상태이고 직전 볼륨 결과 텍스처가 이미 있으면,
      // 2개 이상 패스가 재컴파일(needsUpdate)되어야 할 때 이번 프레임에 링크를 진행하고 직전 텍스처를 유지합니다.
      if (vst.staggeredVolCompile && (vst.lastVolOutTex || getDefaultEngineProfile().capabilities.useAsyncCompile)) {
        const targets = collectVolPassTargets();
        const pending = targets.filter(t => !isMaterialCompiled(renderer, t.material));
        const surfaceMat = volSurfacePass?.getCompileTarget().material ?? null;
        const surfaceWait = Boolean(surfaceMat && pending.some(t => t.material === surfaceMat));
        const cloudTargets = customCloudPass.getCompileTargets();
        const cloudsWait = !customCloudPass.marched && cloudTargets.some(ct => pending.some(p => p.material === ct.material));
        surfaceWaitingNow = surfaceWait;
        customCloudPass.setWaiting(cloudsWait);
        if (pending.length > 0) {
          const stepRes = precompileVolStep(1);
          const hasNonDeferrable = pending.some(t => !t.deferrable);
          if (hasNonDeferrable && (stepRes.compiled > 0 || !stepRes.done)) return vst.lastVolOutTex;
        }
      } else {
        surfaceWaitingNow = false;
        customCloudPass.setWaiting(false);
      }
      const dgT0 = performance.now();
      stepUnifiedFrame(dt, surfaceWaitingNow);
      if (volDiag.on) volDiag.acc['해굽기·해점'] = performance.now() - dgT0;
      const meterActive =
        vst.exposureMode === 'metered' &&
        vst.lastInput &&
        vst.lastInput.exposure == null &&
        !vst.isAccumulating &&
        vst.renderedFrames >= 2;
      if (meterActive && exposureMeter.gpu) {
        // GPU 안 결정: 직전 프레임에 구워 둔 16×16 을 셰이더가 측광 → 곡선 → 부드럽게(읽기 없음). 톤맵 셰이더가 결과 텍스처를 곱합니다.
        meterGainOn.value = 1;
        const tableExp = Math.max(1e-4, baseExposureFor(vst.lastSunAltForLight, vst.lastInput!));
        const physScale = meterPhysScaleFor(tableExp);
        const stepped = exposureMeter.gpuStep(renderer, { tableExp, physScale, w: 1, dt: Math.max(dt, 0.08), tau: 0.20 });
        // 화면 표시(개발 패널)·해 원반 밝기용 거울: 조작 중에는 건너뛰고 초기 안정화 뒤 느슨한 주기로 4바이트 읽기.
        if (stepped && !vst.isInteracting && vst.renderedFrames >= 240 && exposureMeter.gpuMirrorDue(24)) {
          const m = exposureMeter.gpuMirror(renderer);
          if (m) {
            vst.meterGain = m.gain;
            volumetricStats.hdrLum = m.hdrLum; volumetricStats.meterGain = m.gain;
            const exposure = exposureFor(vst.lastSunAltForLight, vst.lastInput!);
            volumetricStats.meterLum = Math.min(1, m.hdrLum * exposure * m.gain);
            renderer.toneMappingExposure = exposure;
            vst.last = { sunAltDeg: vst.lastSunAltForLight, exposure };
          }
        }
      } else if (meterActive) {
        // 직전 프레임에 구워 둔 16×16 톤맵 전 순수 HDR 로그 휘도(L_hdr)를 읽어, 낮·박명·달밤·무월야 단일 물리 시각 순응 곡선(hdrAutoExposure)으로 노출을 연속 결정합니다.
        const dgR0 = performance.now();
        exposureMeter.readPending(renderer);
        if (volDiag.on) volDiag.acc['측광읽기'] = performance.now() - dgR0;
        const hdrLum = exposureMeter.lastLum();
        if (hdrLum != null && exposureMeter.takeFresh()) {
          const tableExp = Math.max(1e-4, baseExposureFor(vst.lastSunAltForLight, vst.lastInput!));
          const physScale = meterPhysScaleFor(tableExp);
          const physExp = hdrAutoExposure(hdrLum, physScale);
          volumetricStats.hdrLum = hdrLum;
          const ratio = Math.max(0.15, Math.min(2.0, physExp / tableExp));
          vst.meterGain = meterSmooth(vst.meterGain, ratio, Math.max(dt, 0.08), 0.20);
          volumetricStats.meterGain = vst.meterGain;
          const exposure = exposureFor(vst.lastSunAltForLight, vst.lastInput!);
          volumetricStats.meterLum = Math.min(1, hdrLum * exposure);
          renderer.toneMappingExposure = exposure;
          vst.last = { sunAltDeg: vst.lastSunAltForLight, exposure };
        }
      }
      // 진단 전용: expo-gl/Adreno 에서 gl.getParameter/getActiveUniform 호출이 GPU 전체 flush(~1.9s)를 유발하므로 명시적 플래그일 때만 실행.
      if ((globalThis as { __volProbeSamplers?: boolean }).__volProbeSamplers && !vst.isInteracting && (vst.samplerProbeN++ & 127) === 0) {
        probeSamplers();
      }
      const aspect = Math.max(0.25, Math.min(4, vst.viewW / Math.max(1, vst.viewH)));
    uFrame.jitterGrid.set(Math.round(480 * aspect), 480);
    const auNow = (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms;
    auNow.get('groundGrainCell')!.value = 1.0;
    (auNow.get('jitterGrid')!.value as { copy(v: typeof uFrame.jitterGrid): void }).copy(uFrame.jitterGrid);
      const meterEvery = vst.isInteracting ? 6 : undefined;
      const webToneReady = !volWebComposer || volWebComposer.getCompileTargets().every(t => t.label !== 'vol:webTonePass' || isMaterialCompiled(renderer, t.material));
      const needSplitTone = Boolean(meterActive && webToneReady && (exposureMeter.gpu || exposureMeter.willCapture(meterEvery)));
      const prevAutoClear = renderer.autoClear;
      let outTex: Texture;
      let hdrTex: Texture;
      if (volWebComposer) {
        const surfOnU = auNow.get('surfaceShadingOn');
        const terLitU = auNow.get('terrainLitOn');
        const prevTerLit = terLitU ? terLitU.value : 0;
        if (surfOnU) surfOnU.value = surfaceWaitingNow ? 0 : 1;
        if (surfaceWaitingNow && terLitU) terLitU.value = 0;
        try {
          setCloudAlphaOut(true);
          volWebComposer.render(dt, needSplitTone, false);
        } finally {
          if (surfaceWaitingNow && terLitU) terLitU.value = prevTerLit;
        }
        if (needSplitTone) uFrame.splitToneFrames++;
        else uFrame.mergedToneFrames++;
        outTex = volWebComposer.getOutputTexture(needSplitTone);
        hdrTex = volWebComposer.getHdrTexture();
      } else {
        if (needSplitTone) {
          // GPU 측광 배율 텍스처 적용 또는 측광 HDR 캡처 프레임: 순수 HDR(outputBuffer) 보존 후 tonePass 로 LDR(inputBuffer) 생성
          inlineToneOn.value = 0;
          tonePass!.enabled = true;
          mainEffectPass!.renderToScreen = false;
          tonePass!.renderToScreen = false;
          setCloudAlphaOut(true);
          composer!.render(dt);
          uFrame.splitToneFrames++;
        } else {
          // 비측광 전체 + CPU 측광 5/6 프레임: 대기+ACES 톤매핑을 mainEffectPass 단일 패스로 병합(샘플러 추가 0, outputBuffer)
          inlineToneOn.value = 1;
          tonePass!.enabled = false;
          mainEffectPass!.renderToScreen = false;
          setCloudAlphaOut(true);
          composer!.render(dt);
          uFrame.mergedToneFrames++;
        }
        outTex = ((needSplitTone ? composer!.inputBuffer : composer!.outputBuffer) as unknown as { texture: Texture }).texture;
        hdrTex = (composer!.outputBuffer as unknown as { texture: Texture }).texture;
      }
      renderer.autoClear = prevAutoClear;
      vst.lastVolOutTex = outTex;
      vst.renderedFrames++;
      if (volDiag.on) {
        const o: Record<string, number> = { 프레임: vst.renderedFrames };
        for (const k of Object.keys(volDiag.acc)) o[k] = Math.round(volDiag.acc[k]);
        perfMark('볼륨패스GPU', o);
        volDiag.acc = {};
        if (++volDiag.frames >= 10) volDiag.on = false;
      }
      if (meterActive) {
        exposureMeter.capture(renderer, hdrTex, meterEvery);
      }
      return outTex;
    },
    getLastOutputTexture: () => vst.lastVolOutTex,
    cloudsWaiting: () => customCloudPass.waiting,
    surfaceWaiting: () => surfaceWaitingNow,
    getCloudDepthTexture: () => (opt.cloudEngine === 'custom' ? customCloudPass.depthTexture : null),
    setCustomCloudFx: fx => { Object.assign(vst.customFx, fx); },
    triggerLightning: opts => { triggerLightningImpl(opts); },
    setScrubbing: active => { vst.isScrubbing = !!active; },
    setTerrainDistance,
    setTerrainDemPatch: ((link) => (patch: Parameters<typeof link>[0], serial: number) => { const a = link(patch, serial); if (!a) return; gpuWeatherSim.setDemTexture(a.tex, a.opts); gpuFarSun.setDemTexture(a.tex, a.opts); gpuCloudGrowthSim.setDemTexture(a.tex, a.opts); terrainWave.setDem(patch as DemPatch | null, renderer); })(createDemPatchLink()),
    setWaterWind,
    setTsunAtlas: atlas => {
      if (atlas) validateTsunAtlas(atlas, opt, vst.sceneSerial);
      vst.tsunAtlas = atlas;   // 텍스처는 부른 쪽 소유(dispose 하지 않음)
      applyTsun();
    },
    tsunBuildInput: () => tsunBuildInputOf(),
    tsunSceneSerial: () => vst.sceneSerial,
    tsunInfo: () => ({
      enabled: opt.tsun === 1, injected: (opt.tsun === 1 || opt.tsunRef !== 0) && vst.lastShadow === false, arch: opt.archLight === 1,
      ref: opt.tsunRef, debug: opt.tsunDebug,
      belowShadow: vst.lastShadow === null ? null : !vst.lastShadow, atlasValid: opt.tsun === 1 && vst.tsunAtlasValid, reason: vst.tsunReason,
      archW: vst.tsunArchW, samplers: vst.tsunSamplers, sceneSerial: vst.sceneSerial, atlasMeta: vst.tsunAtlas?.meta ?? null,
    }),
    setSize: (w, h) => {
      camera.aspect = w / h; camera.updateProjectionMatrix();
      uFrame.invalidateCamera();
      volWebComposer ? volWebComposer.setSize(w, h) : composer?.setSize(w, h);
      vst.viewW = w; vst.viewH = h;
      customCloudPass.setSize(w, h, clouds.resolutionScale);
      volSurfacePass?.setSize(w, h);
      if (opt.cloudEngine === 'custom') shrinkLegacyBuffers();
      updateLod();
    },
    dispose: () => {
      cancelRefine();
      cancelNativeBake(['weather', 'wave']);
      releaseBakeRTs();
      disposeMacro();
      gpuWeatherSim.dispose();
      gpuWeatherTile.dispose();
      gpuFarSun.dispose();
      gpuCloudGrowthSim.dispose(); terrainWave.dispose();
      customCloudPass.dispose();
      volSurfacePass?.dispose();
      volWebComposer?.dispose();
      ((aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms?.get('cityAzTex')?.value as { dispose?: () => void } | undefined)?.dispose?.();
      vst.macroPairTex?.dispose(); vst.macroPairTex = null;
      for (const t of macroTexCache.values()) t.dispose();
      macroTexCache.clear();
      for (const t of farSunTexPool.values()) t.dispose();
      farSunTexPool.clear();
      vst.farMap = null; vst.farCover = null;
      vst.tsunAtlas = null;   // §179 아틀라스 텍스처는 부른 쪽 소유(dispose 하지 않음)
      vst.disposed = true;
      composer?.dispose();
      clouds.dispose();
      aerial.dispose();
      // generator 는 atmosGeneratorCache (WeakMap<WebGLRenderer, ...>) 에 공유 캐시되어 재사용되므로 여기서 dispose 하지 않습니다.
      for (const t of weatherCache.values()) t.dispose();
      weatherCache.clear();
      for (const f of waveCacheMap.values()) f.tex.dispose();
      waveCacheMap.clear();
      waveGpuLru.clear();
      vst.activeWaveField = null;
    },
  };
}
