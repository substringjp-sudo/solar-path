/**
 * volumetricSceneWeather.ts — createVolumetricScene 의 한 덩어리: 날씨 · 거대 격자 · 카메라 · 달/도시/노출 · 먼 2D.
 *
 * volumetricScene.ts 의 createVolumetricScene 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 여러 단계에 걸쳐 바뀌는 `let` 상태는 `st` 객체의
 * 속성으로 바뀌었고(`x` → `st.x`), 그 밖의 이름은 앞 단계가 돌려준 `c` 에서 받습니다. 그림 고정 시험: tools/audit/golden-volsky.js.
 */
import { ClampToEdgeWrapping, DataUtils, DataTexture, HalfFloatType, LinearFilter, Matrix4, NoColorSpace, RedFormat, RGBAFormat, Texture, Uniform, UnsignedByteType, Vector2, Vector3, Vector4 } from 'three';
import { packSpatialThermoRgba } from '../../utils/weather/spatialThermoField';
import { cityLightField, CITY_REF_LOCAL, getPrehydratedCityLightField } from '../../utils/buildings/cityLightMap';
import { getMoonPositionPrecise } from '../../utils/astronomy/moonPosition';
import { getApparentAltitude } from '../../utils/weather/sunsetPhysics';
import { seaHorizonDipDeg } from '../../utils/earth';
import { Ellipsoid, getAltitudeCorrectionOffset, getMoonDirectionECEF, getSunDirectionECEF, radians } from '../atmosphere';
import { sharedWeatherCpuCache, textureToWeatherCpuEntry, touchWeatherCpuCache, weatherCpuEntryToTexture, writeWeatherDiskCache, type MacroBand } from './volumetricCache';
import { type GenusLayer, GENUS } from './cloudGenus';
import { cellLanes } from './cloudCells';
import { createExposureMeter, hdrAutoExposure, meterSmooth } from './exposureMeter';
import { effectiveCapeJkg, type ThermoInput } from './cloudPhysics'; import { createCloudEnvLanes } from './cloudEnvTexture';
import { flowParam } from './cloudFlowShader';
import { macroLutVectors, makeMacroTexture, makeMacroTextureFromBytes } from './macroShader';
import { buildMacroCoverOnly, buildMacroField, samplesFromRing, type MacroSample } from '../../utils/weather/macroField';
import { nativeBarnesMacroAsync, nativeBarnesMacroSync } from '../../../modules/native-bake';
import { perfMark } from '../../utils/perf/appPerf';
import type { VolC2 } from './volumetricSceneBake';
import { createUnifiedFrameState } from './unifiedFrame';
import { MacroRingPoint, VolumetricSceneInput, LightningTriggerOptions, autoExposure, cityTimeScaleOf, horizontalIlluminance, MANUAL_EXPOSURE_BASE, NOON_SCENE_LUM, WeatherPlan, weatherPlanForOptions, GENUS_TILE_KM, bandOfInput } from './volumetricSceneCore';

export function runVolStage2(c: VolC2) {
  const { profile, clouds, camera, opt, aerial, applyInteractionLod, applyPrimaryMarch, updateLod, sun, renderer, getMacroPairTex, gpuWeatherSim, terrainWave, gpuFarSun, gpuGroundShadow, gpuCloudGrowthSim, customCloudPass, volSurfacePass, atmosTextures, genusMats, atmosphereParams, stepSunBake, bakeEnabled, vst } = c;
  const uFrame = createUnifiedFrameState(customCloudPass.texture, sun, atmosphereParams.solarIrradiance);


  vst.weather = null;
  /** 마지막 날씨 생성 시간(ms) — 시험 화면 표시용. */
  vst.weatherMs = 0;
  // §130 C3 층별 드리프트 — 장면을 건 층·시각(setDate 가 경과 시간만큼 uv 를 밈).
  vst.genLayers = [], vst.genDate = null, vst.genUv = false;
  /**
   * §156 거시 격자 상태 — 띠마다 표본·잡음 상태·장, 텍스처 두 장(A 이전 → B 지금, 1 분에 한 번 갈아 끼우며 mix 로 섞음), 문턱 표.
   */
  vst.macro = null;
  const MACRO_STEP_SEC = 60;
  perfMark('장면생성:매크로 캐시 선언');
  const macroTexCache = new Map<string, DataTexture>();
  const MACRO_TEX_CACHE_MAX = 16;
  const macroRingSamplesOf = (ring?: Partial<Record<MacroBand, MacroRingPoint[]>>): Partial<Record<MacroBand, MacroSample[]>> => {
    const samples: Partial<Record<MacroBand, MacroSample[]>> = {};
    if (!ring) return samples;
    for (const b of ['low', 'mid', 'high'] as MacroBand[]) {
      const pts = ring[b];
      if (pts && pts.length >= 12) samples[b] = samplesFromRing(pts.map(q => ({ distance: q.distance, azimuthOffset: q.azimuthOffset, cover: q.cover * 100 })));
    }
    return samples;
  };
  const macroSigOf = (samples: Partial<Record<MacroBand, MacroSample[]>>, effN: number, extentKm: number): string => {
    let sig = `${effN}|${extentKm}`;
    for (const b of ['low', 'mid', 'high'] as MacroBand[]) {
      const sm = samples[b];
      sig += `|${b}:`;
      if (sm) for (let i = 0; i < sm.length; i++) sig += `${Math.round(sm[i].cover * 1000)},`;
    }
    return sig;
  };
  const hasCachedMacroTex = (samples: Partial<Record<MacroBand, MacroSample[]>>, effN: number, extentKm: number): boolean =>
    macroTexCache.has(macroSigOf(samples, effN, extentKm));
  const getOrBuildCachedMacroTex = (samples: Partial<Record<MacroBand, MacroSample[]>>, n: number, extentKm: number, overrideN?: number): DataTexture => {
    const effN = overrideN ?? (vst.isInteracting ? Math.min(n, 64) : n);
    const sig = macroSigOf(samples, effN, extentKm);
    const hit = macroTexCache.get(sig);
    if (hit) {
      macroTexCache.delete(sig);
      macroTexCache.set(sig, hit);
      return hit;
    }
    const natRgba = nativeBarnesMacroSync(effN, extentKm / effN, samples);
    let tex: DataTexture;
    if (natRgba) {
      tex = makeMacroTextureFromBytes(effN, natRgba);
    } else {
      const fields: Partial<Record<MacroBand, Float32Array>> = {};
      for (const b of ['low', 'mid', 'high'] as MacroBand[]) {
        const sm = samples[b];
        if (!sm) continue;
        fields[b] = buildMacroCoverOnly(sm, { n: effN, cellKm: extentKm / effN });
      }
      tex = makeMacroTexture(effN, { low: fields.low, mid: fields.mid, high: fields.high });
    }
    macroTexCache.set(sig, tex);
    for (const [k, old] of macroTexCache) {
      if (macroTexCache.size <= MACRO_TEX_CACHE_MAX) break;
      if (vst.macro && (old === vst.macro.texA || old === vst.macro.texB)) continue;
      macroTexCache.delete(k);
      old.dispose();
    }
    return tex;
  };
  const getOrBuildCachedMacroTexAsync = async (samples: Partial<Record<MacroBand, MacroSample[]>>, n: number, extentKm: number, overrideN?: number): Promise<DataTexture> => {
    const effN = overrideN ?? (vst.isInteracting ? Math.min(n, 64) : n);
    const sig = macroSigOf(samples, effN, extentKm);
    const hit = macroTexCache.get(sig);
    if (hit) {
      macroTexCache.delete(sig);
      macroTexCache.set(sig, hit);
      return hit;
    }
    const natRgba = await nativeBarnesMacroAsync(effN, extentKm / effN, samples);
    const hitAfter = macroTexCache.get(sig);
    if (hitAfter) return hitAfter;
    let tex: DataTexture;
    if (natRgba) {
      tex = makeMacroTextureFromBytes(effN, natRgba);
    } else {
      const fields: Partial<Record<MacroBand, Float32Array>> = {};
      for (const b of ['low', 'mid', 'high'] as MacroBand[]) {
        const sm = samples[b];
        if (!sm) continue;
        fields[b] = buildMacroCoverOnly(sm, { n: effN, cellKm: extentKm / effN });
      }
      tex = makeMacroTexture(effN, { low: fields.low, mid: fields.mid, high: fields.high });
    }
    macroTexCache.set(sig, tex);
    for (const [k, old] of macroTexCache) {
      if (macroTexCache.size <= MACRO_TEX_CACHE_MAX) break;
      if (vst.macro && (old === vst.macro.texA || old === vst.macro.texB)) continue;
      macroTexCache.delete(k);
      old.dispose();
    }
    return tex;
  };
  const macroMixAt = (date: Date, spanMs?: [number, number]): number => {
    if (!spanMs) return 0;
    const [t0, t1] = spanMs;
    if (!(t1 > t0)) return 0;
    return Math.min(1, Math.max(0, (date.getTime() - t0) / (t1 - t0)));
  };
  let spatialThermoTex: DataTexture | null = null;
  let spatialThermoSig = '';
  const getSpatialThermoTex = (): DataTexture | null => {
    const sf = vst.lastInput?.spatialThermo ?? null;
    if (!sf) {
      if (spatialThermoTex) { spatialThermoTex.dispose(); spatialThermoTex = null; spatialThermoSig = ''; }
      return null;
    }
    if (spatialThermoTex && spatialThermoSig === sf.signature) return spatialThermoTex;
    const rgba = packSpatialThermoRgba(sf);
    if (!spatialThermoTex || spatialThermoTex.image.width !== sf.n || spatialThermoTex.image.height !== sf.n) {
      spatialThermoTex?.dispose();
      spatialThermoTex = new DataTexture(rgba, sf.n, sf.n, RGBAFormat, UnsignedByteType);
      spatialThermoTex.minFilter = LinearFilter;
      spatialThermoTex.magFilter = LinearFilter;
      spatialThermoTex.wrapS = ClampToEdgeWrapping;
      spatialThermoTex.wrapT = ClampToEdgeWrapping;
      spatialThermoTex.colorSpace = NoColorSpace;
    } else {
      (spatialThermoTex.image.data as Uint8Array).set(rgba);
    }
    spatialThermoTex.needsUpdate = true;
    spatialThermoSig = sf.signature;
    return spatialThermoTex;
  };
  const disposeMacro = () => {
    if (spatialThermoTex) {
      spatialThermoTex.dispose();
      spatialThermoTex = null;
      spatialThermoSig = '';
    }
    if (!vst.macro) return;
    if (!vst.macro.cachedTex) {
      vst.macro.texA.dispose();
      if (vst.macro.texB !== vst.macro.texA) vst.macro.texB.dispose();
    }
    vst.macro.lut.dispose();
    vst.macro = null;
  };
  const macroBuildFields = (m: NonNullable<(typeof vst)['macro']>, noise: boolean) => {
    for (const b of ['low', 'mid', 'high'] as MacroBand[]) {
      const sm = m.samples[b]; if (!sm) continue;
      const fld = buildMacroField(sm, { n: m.n, cellKm: m.extentKm / m.n, noise }, m.states[b] ?? null);
      m.fields[b] = fld; m.states[b] = fld.state;
    }
    return makeMacroTexture(m.n, { low: m.fields.low?.cover, mid: m.fields.mid?.cover, high: m.fields.high?.cover });
  };
  /** §155 하늘 화면이 준 드리프트 시각(초) — `setDate` 의 두 번째 인자. 없으면 씬 시각. */
  vst.driftSecOverride = null;
  /** §131 K 가 고른 관측점 오프셋(km) — 진단·하네스 출력용 */
  vst.lastCamKm = null;
  vst.lastWaveInfo = null;
  vst.lastFarInfo = null;
  vst.lastAirShade = 0;
  /** §136 마지막 장면의 층별 물리 값(진단·하네스 출력용) — 물리가 꺼져 있으면 null */
  vst.lastPhysics = null;


  vst.lastInput = null;
  vst.last = null;
  vst.curPos = new Vector3(), vst.curNue = new Matrix4();
  vst.lastShadow = null;
  /**
   * §178 g2 — applyScene 이 정한 층별 그림자 지도(BSM) 드리움 자격(해 고도와 무관: 종류 없는 상층·빈 채널은 false). setDate 가 해 12° 를 넘을 때
   * 이것만 다시 겁니다 — 예전에는 `layer.shadow !== undefined`(CloudLayer.shadow 기본 false 라 늘 참)로 모든 층을 켜서, 다시 만들지 않고 해가 12° 를
   * 위로 넘으면 운량 0·상층·빈 채널까지 드리워 그림자 지도 꼭대기가 5.4 → 10.4 km 로 뛰고 low 25 걸음 행진이 저층을 놓쳤습니다(§177.6).
   * 기록: 자격은 applyScene 규칙 그대로라 운량 0 인 중·저층은 여전히 드리우고(꼭대기 5.4 km — 빈 BSM 비용뿐), 종류 권운 층도 설계상 드리웁니다
   * (g3, 꼭대기 9.8 km — 바꾸지 않음). 이 마스크·꼭대기 0 은 clampInscatter·irradianceLogMu 와 달리 스위치가 없습니다.
   */
  vst.castEligible = [];
  const layerU = (clouds as unknown as { layerUniforms: { shadowTopHeight: Uniform<number>; shadowBottomHeight: Uniform<number> } }).layerUniforms;
  /** 자격 × 해 고도 조건으로 층 그림자를 겁니다. 아무 층도 드리우지 않으면 그림자 지도 꼭대기·밑을 0 으로 — legacy(Ht)은 이때 꼭대기를 지우지 않아 낡은 값이 남았습니다. */
  const applyCastMask = (on: boolean) => {
    let any = false;
    clouds.cloudLayers.forEach((layer, i) => { const c = on && !!vst.castEligible[i]; layer.shadow = c; if (c && layer.height > 0) any = true; });
    if (!any) { layerU.shadowTopHeight.value = 0; layerU.shadowBottomHeight.value = 0; }
  };
  const rollAxis = new Vector3();
  const applyRollToUp = (fwd: Vector3, rollDeg?: number) => {
    if (!rollDeg || Math.abs(rollDeg) <= 1e-4) return;
    rollAxis.copy(fwd).normalize();
    camera.up.applyAxisAngle(rollAxis, radians(rollDeg));
  };
  const placeCamera = (p: VolumetricSceneInput) => {
    const az = radians(p.az), el = radians(p.el);
    const cosEl = Math.cos(el), sinEl = Math.sin(el), cosAz = Math.cos(az), sinAz = Math.sin(az);
    const position = vst.curPos, nue = vst.curNue;
    camera.fov = p.fov;
    const alt = p.altitudeM ?? 2;
    let worldToECEF: Matrix4;
    if (opt.frame === 'ecef') {
      // legacy 기본: 장면 좌표 = ECEF. 카메라를 관측점에 두고, 위쪽을 그 자리의 연직으로(Zero-GC 스크래치 재사용).
      worldToECEF = uFrame.worldToEcefTmp.identity();
      nue.extractBasis(uFrame.north, uFrame.up, uFrame.east);
      uFrame.viewDirEcef.copy(uFrame.north).multiplyScalar(cosEl * cosAz)
        .addScaledVector(uFrame.up, sinEl).addScaledVector(uFrame.east, cosEl * sinAz);
      camera.position.copy(position).addScaledVector(uFrame.up, alt).addScaledVector(uFrame.north, vst.eyeNorthM).addScaledVector(uFrame.east, vst.eyeEastM);
      // 직하향 탑다운(레이더 뷰)일 때 up 벡터가 dir과 평행해지는 짐벌락 방지 -> 지도 북쪽을 화면 위로 정렬
      if (sinEl < -0.98) {
        camera.up.copy(uFrame.north);
      } else {
        camera.up.copy(uFrame.up);
      }
      applyRollToUp(uFrame.viewDirEcef, p.rollDeg);
      uFrame.lookTargetTmp.copy(camera.position).add(uFrame.viewDirEcef);
      camera.lookAt(uFrame.lookTargetTmp);
    } else {
      // 장면 좌표는 북·위·동(NUE).
      worldToECEF = nue;
      camera.position.set(vst.eyeNorthM, alt, vst.eyeEastM);
      if (sinEl < -0.98) {
        camera.up.set(1, 0, 0); // 북쪽(X축)
      } else {
        camera.up.set(0, 1, 0);
      }
      uFrame.viewDirEcef.set(cosEl * cosAz, sinEl, cosEl * sinAz);
      applyRollToUp(uFrame.viewDirEcef, p.rollDeg);
      camera.lookAt(vst.eyeNorthM + uFrame.viewDirEcef.x, alt + uFrame.viewDirEcef.y, vst.eyeEastM + uFrame.viewDirEcef.z);
    }
    aerial.worldToECEFMatrix.copy(worldToECEF);
    clouds.worldToECEFMatrix.copy(worldToECEF);
    // 2026-11-18 하늘 화면 카메라의 화면 중심 이동(setViewOffset)을 종횡비(aspect)까지 똑같이 맞춥니다.
    if (Math.abs(vst.viewOffsetYFrac) > 1e-4) {
      const aw = 1000 * (camera.aspect || 1);
      camera.setViewOffset(aw, 1000, 0, vst.viewOffsetYFrac * 1000, aw, 1000);
    } else if (camera.view?.enabled) {
      camera.clearViewOffset();
    }
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    uFrame.invalidateCamera();
    const prevHighAlt = vst.lastViewAltM > 250;
    vst.lastViewElDeg = p.el;
    vst.lastViewAltM = alt;
    if ((vst.lastViewAltM > 250) !== prevHighAlt) {
      applyInteractionLod();
    } else {
      applyPrimaryMarch();
    }
    updateLod();
  };
  /**
   * 빛의 방향·고도(°). 기본은 해. 밤(해 −10° 아래)에 달이 떠 있으면 달(2026-11-13 달빛): 달빛은 햇빛을 반사한 빛이라 스펙트럼이 거의 같고
   * 세기만 다름 — 같은 대기·구름 계산에 방향만 달로 두고 노출을 그 세기만큼 올림(moonGain). 해 원반은 달 자리에 둥근 달로 그려짐(위상 모양은 없음).
   *   세기 = 2.5·10⁻⁶(보름달/해, 14 등급) × 10^(−0.4·(0.026α + 4·10⁻⁹α⁴)), α = 위상각 ≈ 180° − 이각(Allen).
   */
  const moonVec = new Vector3();
  const altInvNue = new Matrix4();
  const altLocalVec = new Vector3();
  const altOf = (v: Vector3) => {
    altInvNue.copy(vst.curNue).invert();
    altLocalVec.copy(v).transformDirection(altInvNue);
    return (Math.asin(Math.max(-1, Math.min(1, altLocalVec.y))) * 180) / Math.PI;
  };
  vst.lastTrueSunAlt = 90;
  let rawMoonGain = 0;
  let rawMoonAlt = -90;
  let curHdrBufGain = 1;
  let curMoonLightW = 0;
  const BUF_TARGET_LUM = 5e-4;
  const scaledSunRadToLum = new Vector3();
  const scaledSkyRadToLum = new Vector3();
  const MOON_SKY_COLOR = new Vector3(0.0075, 0.0120, 0.0235);
  const MOON_TERRAIN_COLOR = new Vector3(0.0065, 0.0098, 0.0175);
  const MOON_CLOUD_COLOR = new Vector3(0.0120, 0.0160, 0.0240);
  const TWILIGHT_SKY_COLOR = new Vector3(0.0045, 0.0078, 0.0165);
  const TWILIGHT_TERRAIN_COLOR = new Vector3(0.0038, 0.0062, 0.0125);
  const TWILIGHT_CLOUD_COLOR = new Vector3(0.0060, 0.0090, 0.0160);
  const sunAltAt = (date: Date) => {
    getSunDirectionECEF(date, sun);
    const sunAlt = altOf(sun);
    vst.lastTrueSunAlt = sunAlt;
    const refT = Math.max(0, Math.min(1, (sunAlt + 3.0) / 2.5));
    const refW = refT * refT * (3 - 2 * refT);
    if (refW > 0) {
      const appAlt = sunAlt + (getApparentAltitude(sunAlt) - sunAlt) * refW;
      const dAltRad = ((appAlt - sunAlt) * Math.PI) / 180;
      if (Math.abs(dAltRad) > 1e-5) {
        altInvNue.copy(vst.curNue).invert();
        altLocalVec.copy(sun).transformDirection(altInvNue);
        const hLen = Math.hypot(altLocalVec.x, altLocalVec.z);
        if (hLen > 1e-6) {
          const appRad = (appAlt * Math.PI) / 180;
          const c = Math.cos(appRad) / hLen;
          altLocalVec.set(altLocalVec.x * c, Math.sin(appRad), altLocalVec.z * c).transformDirection(vst.curNue).normalize();
          sun.copy(altLocalVec);
        }
      }
    }
    rawMoonGain = 0;
    rawMoonAlt = -90;
    // 해는 항상 실제 태양 방향을 유지하고, 달 방향과 물리 조도비(rawMoonGain)를 각도 문턱 없이 동시 계산합니다.
    if (opt.moonLight) {
      const obsElevM = vst.lastInput ? Math.max(0, (vst.lastInput.heightM ?? 0) + (vst.lastInput.altitudeM ?? 2)) : 0;
      let distKm = 384400;
      if (vst.lastInput) {
        const mp = getMoonPositionPrecise(date, vst.lastInput.lat, vst.lastInput.lon, obsElevM);
        distKm = mp.distance || 384400;
        const mAlt = mp.altitude;
        const mAz = mp.azimuth + Math.PI;
        moonVec.set(
          Math.cos(mAlt) * Math.cos(mAz),
          Math.sin(mAlt),
          Math.cos(mAlt) * Math.sin(mAz),
        ).transformDirection(vst.curNue).normalize();
      } else {
        getMoonDirectionECEF(date, moonVec);
      }
      const moonAlt = altOf(moonVec);
      const horizonDipDeg = seaHorizonDipDeg(obsElevM);
      const elong = (Math.acos(Math.max(-1, Math.min(1, sun.dot(moonVec)))) * 180) / Math.PI;
      const a = 180 - elong;
      const distScale = Math.pow(384400 / Math.max(350000, distKm), 2);
      const earthR = (Math.asin(Math.min(1, 6371 / distKm)) * 180) / Math.PI, moonR = (Math.asin(Math.min(1, 1737.4 / distKm)) * 180) / Math.PI;
      const ruDeg = Math.max(0.1, earthR * 1.02 - 0.267), rpDeg = earthR + 0.267 + moonR;
      const ecT = Math.max(0, Math.min(1, (a - ruDeg) / Math.max(0.1, rpDeg - ruDeg)));
      const rawGain = 2.5e-6 * Math.pow(10, -0.4 * (0.026 * a + 4e-9 * a ** 4)) * distScale * (0.004 + 0.996 * ecT * ecT * (3 - 2 * ecT));
      const horT = Math.max(0, Math.min(1, (moonAlt + horizonDipDeg + 1.5) / 1.4));
      const horVis = horT * horT * (3 - 2 * horT);
      const phT = Math.max(0, Math.min(1, (150 - a) / 25));
      const phaseVis = phT * phT * (3 - 2 * phT);
      const gain = rawGain * horVis * phaseVis;
      if (gain > 1e-10) {
        rawMoonGain = gain;
        rawMoonAlt = moonAlt;
      }
    }
    aerial.moonDirection.copy(moonVec);
    return sunAlt;
  };
  const MOON_FULL = 2.5e-6;
  const MOON_DIM = 0.0315;
  const ADAPT_NATURAL_CD = 0.00085;
  const moonExposureOf = (mAlt: number, mGain: number, cityA: number) => {
    if (mGain <= 0) return 0;
    const La = MOONLIT_CLOUD_CD * (mGain / MOON_FULL) + cityA + ADAPT_NATURAL_CD;
    const moonAltT = Math.max(0, Math.min(1, (mAlt + 0.5) / 12.0));
    const moonAltDim = 0.22 + 0.78 * moonAltT * moonAltT * (3 - 2 * moonAltT);
    return autoExposure(Math.max(15, mAlt)) * MOON_DIM * moonAltDim * (mGain / MOON_FULL) * Math.sqrt(MOONLIT_CLOUD_CD / Math.max(La, 1e-4));
  };
  /** 물리 총 조도(해 + 달 + 별빛·도시)와 fp16 언더플로 방지용 연속 HDR 버퍼 이득(bufGain >= 1). 각도 문턱 없음. */
  const physLightingAt = (sunAlt: number, cityArtCd: number) => {
    const e0 = horizontalIlluminance(75);
    const eSun = horizontalIlluminance(Math.max(-18, Math.min(90, sunAlt)));
    const sunSkyLum = eSun && e0 && e0.sky > 0
      ? NOON_SCENE_LUM * (eSun.sky / e0.sky)
      : (sunAlt > -6 ? NOON_SCENE_LUM * Math.max(0, Math.sin((Math.max(0, sunAlt) * Math.PI) / 180)) : 0);
    const eMoon = rawMoonGain > 0 ? horizontalIlluminance(Math.max(-18, Math.min(90, rawMoonAlt))) : null;
    const moonSkyLum = eMoon && e0 && e0.sky > 0 ? NOON_SCENE_LUM * (eMoon.sky / e0.sky) * rawMoonGain : 0;
    const nightFloorLum = (STAR_SKY_CD + cityArtCd * 0.5) * CD_TO_RENDER;
    const totalPhysLum = Math.max(1e-12, sunSkyLum + moonSkyLum + nightFloorLum);
    const r = BUF_TARGET_LUM / totalPhysLum;
    const r2 = r * r;
    const bufGain = Math.pow(1 + r2 * r2, 0.25);
    return { sunSkyLum, moonSkyLum, nightFloorLum, totalPhysLum, bufGain };
  };
  /** 현재 HDR 버퍼 휘도 → 실제 물리(태양 단위) 휘도 환산 배율: 연속 버퍼 이득의 역수(각도 분기 없음). */
  const meterPhysScaleFor = (_tableExp: number) => 1 / Math.max(1, curHdrBufGain);
  /** 도시 불빛(2026-11-13): SQM ≈ 14.5 + 1.08·(6.5 − 3.5c), 렌더 단위 = cd/m² × 4.3e-6 ÷ g. */
  const CD_TO_RENDER = 4.3e-6;
  const MOONLIT_CLOUD_CD = 0.056;   // 보름달이 비춘 구름 휘도(0.25 lux × 0.7 / π)
  const CITY_COLOR = new Vector3(1.22, 0.96, 0.70);   // 흰빛에 가까운 호박색(휘도 1) — 옛 슬랩 §13-D 색
  const STARLIGHT_SKY_COLOR = new Vector3(0.76, 0.88, 1.16);
  const STARLIGHT_TERRAIN_COLOR = new Vector3(0.78, 0.90, 1.14);
  const STAR_SKY_CD = 0.00032;      // 자연 야간 대기광(OH/O₂ airglow) + 별빛 하늘 기본 휘도
  const STAR_TERRAIN_CD = 0.00048;  // 반구 별빛·대기광·황도광 지표 기본 조도(~0.0015 lux)
  vst.cityLight = 0;
  vst.cityTerrainExpScale = 1;
  vst.cityMap = null;
  vst.cityField = null;
  const cityUpPure = new Vector3();
  const nightCloudAmb = new Vector3();
  let cityLocalFallback = 0;
  const applyCityMap = (p: VolumetricSceneInput) => {
    const au = (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms;
    const cu = clouds.uniforms;
    const mapHasData = Boolean(vst.cityMap && vst.cityMap.data.length > 0);
    const preField = !mapHasData ? getPrehydratedCityLightField(p.lat, p.lon) : null;
    if (!mapHasData && !preField) {
      vst.cityField?.tex.dispose();
      vst.cityField = null;
      au.get('cityAzOn')!.value = 0;
      cu.cityTexOn.value = 0;
      return;
    }
    const key = `${p.lat.toFixed(2)},${p.lon.toFixed(2)}`;
    if (!vst.cityField || vst.cityField.key !== key) {
      vst.cityField?.tex.dispose();
      const f = preField ?? cityLightField(vst.cityMap!, p.lat, p.lon);
      const half = new Uint16Array(f.n * f.n);
      for (let i = 0; i < half.length; i++) half[i] = DataUtils.toHalfFloat(f.patch[i]);
      const tex = new DataTexture(half, f.n, f.n, RedFormat, HalfFloatType);
      tex.minFilter = LinearFilter; tex.magFilter = LinearFilter; tex.wrapS = ClampToEdgeWrapping; tex.wrapT = ClampToEdgeWrapping; tex.needsUpdate = true;
      vst.cityField = { key, f, tex };
    }
    if (profile.capabilities.useCityAzTexture) {
      const azTex = au.get('cityAzTex')?.value as DataTexture | undefined;
      if (azTex?.image?.data) {
        const azHalf = azTex.image.data as Uint16Array;
        for (let i = 0; i < 36; i++) azHalf[i] = DataUtils.toHalfFloat(vst.cityField.f.azGain[i]);
        azTex.needsUpdate = true;
      }
    } else {
      const az = au.get('cityAz')?.value as number[] | undefined;
      if (az) {
        for (let i = 0; i < 36; i++) az[i] = vst.cityField.f.azGain[i];
      }
    }
    au.get('cityAzOn')!.value = 1;
    const e = vst.curNue.elements;
    (au.get('cityNorth')!.value as Vector3).set(e[0], e[1], e[2]).normalize();
    (au.get('cityEast')!.value as Vector3).set(e[8], e[9], e[10]).normalize();
    cu.cityTex.value = vst.cityField.tex;
    cu.cityTexOn.value = 1;
    cu.cityExtentM.value = vst.cityField.f.halfKm * 2000;
    (cu.cityShiftM.value as Vector2).set(vst.tsunObsKm[0] * 1000, vst.tsunObsKm[1] * 1000);
  };
  vst.cityState = null;
  const cityTimeF = (date: Date, lonDeg: number) =>
    cityTimeScaleOf(date.getUTCHours() + date.getUTCMinutes() / 60 + lonDeg / 15);
  const updateCity = (p: VolumetricSceneInput | null, date: Date) => {
    const au = (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms;
    const cu = clouds.uniforms;
    if (!p) {
      vst.cityState = null; au.get('cityAirOn')!.value = 0; (au.get('cityTerrainIrr')!.value as Vector3).set(0, 0, 0); (au.get('cityUplightIrr')!.value as Vector3).set(0, 0, 0); (au.get('nightAmbientIrr')!.value as Vector3).set(0, 0, 0); (cu.cityUp.value as Vector3).set(0, 0, 0); (au.get('farCityUp')!.value as Vector3).set(0, 0, 0); cityUpPure.set(0, 0, 0); nightCloudAmb.set(0, 0, 0); cityLocalFallback = 0; return;
    }
    const hasCity = vst.cityLight > 0.01;
    if (hasCity) applyCityMap(p);
    else { au.get('cityAzOn')!.value = 0; cu.cityTexOn.value = 0; }
    const f = hasCity ? (vst.cityField?.f ?? null) : null;
    const cityActive = hasCity && (!f || f.skyGlow > 1e-4 || f.maxPatch > 1e-4);
    const m = 6.5 - 3.5 * vst.cityLight, sqm = 14.5 + 1.08 * m;
    const timeF = cityTimeF(date, p.lon);
    const peakArtCd = cityActive ? Math.max(0, 10.8e4 * (Math.pow(10, -0.4 * sqm) - Math.pow(10, -0.4 * 21.6))) : 0;
    const refArtCd = peakArtCd * timeF;
    const refBaseCd = 8 * refArtCd;
    const glowScale = cityActive ? (f ? f.skyGlow : 1) : 0;
    const cloudLocalScale = cityActive ? (f ? Math.min(1.25, Math.max(0, f.local / CITY_REF_LOCAL)) : 1) : 0;
    const artCd = refArtCd * glowScale;
    const baseCd = refBaseCd * cloudLocalScale;
    const low = p.layers.filter(L => L && L.cover > 0 && (L.band ?? (L.baseKm < 2 ? 'low' : 'mid')) === 'low').reduce((a, L) => Math.max(a, Math.min(1, L.cover)), 0);
    // 암순응 기준 휘도(adaptCd)는 시간대(timeF)를 빼고 지역 피크 기준으로 고정하되, 구름 반사에 의한 과적응(8× → 2×)은 억제해 흐린 도시가 맑은 밤보다 어두워지지 않게 함
    const peakLocalArt = peakArtCd * glowScale;
    const adaptCd = peakLocalArt * (1 + 1.0 * low);
    vst.cityState = cityActive ? { artCd, baseCd, adaptCd, timeF } : null;
    const cloudBounce = 1 + 1.15 * low;
    // 도시 하늘빛·구름 밑면·지표면 간접광·별빛을 실제 물리 휘도(cd/m² × CD_TO_RENDER × hdrBufGain) 그대로 넣습니다.
    // 낮에는 태양 복사량이 수십만 배 크므로 각도 곡선(sunsetFade·dawnMoonFade·twRise·twFade) 없이도 자연히 묻히고 밤에 연속 드러납니다.
    const pl = physLightingAt(vst.lastTrueSunAlt, artCd);
    curHdrBufGain = p.exposure != null ? 1 : pl.bufGain;
    curMoonLightW = pl.moonSkyLum / pl.totalPhysLum;
    const scaleC = CD_TO_RENDER * curHdrBufGain;
    const tier3ArtCd = cityActive ? Math.max(0, 10.8e4 * (Math.pow(10, -0.4 * 17.74) - Math.pow(10, -0.4 * 21.6))) * timeF : 0;
    const userCityGain = f ? Math.min(1.2, Math.max(0, vst.cityLight / Math.max(0.08, f.pollution))) : 1;
    const cloudCityBaseCd = f ? (8 * tier3ArtCd * userCityGain) : refBaseCd;
    cityUpPure.copy(CITY_COLOR).multiplyScalar(cloudCityBaseCd * 0.45 * scaleC);
    nightCloudAmb
      .copy(STARLIGHT_SKY_COLOR).multiplyScalar(STAR_SKY_CD * 6.5 * scaleC)
      .addScaledVector(CITY_COLOR, artCd * 0.26 * scaleC);
    cityLocalFallback = cloudLocalScale;
    (cu.cityUp.value as Vector3).copy(cityUpPure).add(nightCloudAmb);
    (au.get('farCityUp')!.value as Vector3)
      .copy(CITY_COLOR).multiplyScalar(cloudCityBaseCd * glowScale * 0.45 * scaleC)
      .add(nightCloudAmb);
    (au.get('cityAir')!.value as Vector3)
      .copy(CITY_COLOR).multiplyScalar(artCd * 1.35 * scaleC)
      .addScaledVector(STARLIGHT_SKY_COLOR, STAR_SKY_CD * scaleC);
    (au.get('cityTerrainIrr')!.value as Vector3)
      .copy(CITY_COLOR).multiplyScalar(artCd * 16.0 * cloudBounce * vst.cityTerrainExpScale * scaleC);
    (au.get('nightAmbientIrr')!.value as Vector3)
      .copy(STARLIGHT_TERRAIN_COLOR).multiplyScalar(STAR_TERRAIN_CD * 6.5 * scaleC);
    const localUplightCd = refArtCd * Math.pow(Math.max(0, cloudLocalScale), 1.35);
    (au.get('cityUplightIrr')!.value as Vector3)
      .copy(CITY_COLOR).multiplyScalar(localUplightCd * 34.0 * cloudBounce * vst.cityTerrainExpScale * scaleC);
    au.get('hdrBufGain')!.value = curHdrBufGain;
    au.get('moonIrrRatio')!.value = rawMoonGain;
    au.get('cityAirOn')!.value = (pl.nightFloorLum / pl.totalPhysLum) > 1e-4 ? 1 : 0;
    au.get('moonLightW')!.value = curMoonLightW;
  };
  /**
   * 노출. 해: 해 고도 표. 밤(달 또는 도시 불빛): 눈이 맞춘 휘도 L_a(달빛 구름 + 도시)로 낮 노출 × MOON_DIM × (g/보름)·√(0.056/L_a)
   * — 달만이면 위의 달빛 식과 같음. 달 없이 도시만이면 해 −12° 아래에서 보름 세기 눈금으로(도시 빛은 −12° → −14° 에서 켜짐).
   */
  /**
   * 흐린 날 노출 보정(2026-11-13). 노출 표는 맑은 하늘에 맞춘 것. 구름층 아래 하늘 휘도 ∝ 확산 투과율 T × 맑은 날 수평면 일사,
   * 맑은 하늘 휘도 ∝ 그 일사의 확산 몫 f(해 고도: 높으면 약 0.12, 지평선에서 1 에 가까움). 비 R = T/f 가 1 보다 작으면(해가 낮은 흐린 날)
   * 눈·카메라처럼 R^−0.7 만큼(최대 4 배) 밝힘. 한낮(τ 21: T 0.30, f 0.12 → R 2.5)은 그대로 — 위성 일사로 맞춘 흐린 날 밝기를 건드리지 않음.
   * 신발타 11월 2일 16:32(해 1.2°, 비) 재현: 구름층 20/255(맑은 하늘 120~190) → 약 4 배.
   * T = Π(1 − 운량·(1 − T_종류)), 파동 장(흐린 날 채우기)은 그 기둥 τ 로 T = 1/(1 + 0.75·0.15·τ).
   */
  const TD_GENUS: Record<string, number> = { ns: 0.12, cb: 0.08, cbanvil: 0.3, cg: 0.3, st: 0.3, as: 0.35, sc: 0.45, cu: 0.5, ac: 0.6, cs: 0.8, ci: 0.9 };
  vst.lastDeckT = 1;
  const overcastGain = (p: VolumetricSceneInput, sunAlt: number) => {
    let T = 1;
    p.layers.forEach((L, i) => {
      if (!L || !L.genus || !(L.cover > 0)) return;
      const waveTau = i === 0 && (L.opts as { wave?: unknown } | undefined)?.wave ? vst.lastWaveInfo?.tauUsed : undefined;
      const explicitTau = L.opts?.densityScale != null
        ? L.opts.densityScale * (L.thicknessM ?? GENUS[L.genus].height) * 0.04
        : undefined;
      const tau = waveTau ?? explicitTau;
      const tdGenus = TD_GENUS[L.genus] ?? 0.5;
      const td = tau != null && Number.isFinite(tau)
        ? Math.max(0.05, 1 / (1 + 0.1125 * tau))
        : tdGenus;
      T *= 1 - Math.min(1, L.cover) * (1 - td);
    });
    vst.lastDeckT = T;
    (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms.get('cloudSkyT')!.value = Math.max(0.05, T);
    clouds.uniforms.cloudSkyTC.value = Math.max(0.05, T);
    // 물리적 직사광 비중 wDir(α) = sin(α)/(sin(α) + 0.015) 와 구름 차폐율 (1 - T)^2 를 결합한 연속 노출 보정:
    // 맑음·조각구름(T 0.65~1.0)은 직사광이 지면에 닿으므로 보정을 1.0~1.1× 로 억제해 낮 태양빛 과노출을 막고,
    // 두꺼운 전천 흐림(T < 0.3)에서만 연속적으로 노출을 올립니다.
    const sinSun = Math.max(0, Math.sin((sunAlt * Math.PI) / 180));
    const wDir = sinSun / (sinSun + 0.015);
    const occ = Math.pow(Math.max(0, 1 - Math.max(0.05, Math.min(1, T))), 2.0);
    const tEff = Math.max(0.05, 1 - wDir * occ);
    return Math.min(7, Math.pow(tEff, -0.78));
  };
  vst.exposureScale = 1;
  const baseExposureFor = (lightAlt: number, p: VolumetricSceneInput) => {
    const au = (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms;
    if (p.exposure != null) {
      curHdrBufGain = 1;
      au.get('hdrBufGain')!.value = 1;
      au.get('moonIrrRatio')!.value = rawMoonGain;
      return p.exposure;
    }
    const ovGain = overcastGain(p, vst.lastTrueSunAlt);
    const pl = physLightingAt(lightAlt, vst.cityState?.artCd ?? 0);
    curHdrBufGain = pl.bufGain;
    curMoonLightW = pl.moonSkyLum / pl.totalPhysLum;
    au.get('hdrBufGain')!.value = curHdrBufGain;
    au.get('moonIrrRatio')!.value = rawMoonGain;
    au.get('moonLightW')!.value = curMoonLightW;
    au.get('nightDark')!.value = 1 / (1 + pl.sunSkyLum / 2e-4);
    return hdrAutoExposure(pl.totalPhysLum * curHdrBufGain, 1 / curHdrBufGain) * ovGain;
  };
  // 노출 방식: 'metered' = 표 노출 × 화면 평균 휘도 측광 보정(시뮬레이션 기본), 'table' = 표만(옛 방식), 'manual' = 고정값(샌드박스: 사용자가 정함).
  vst.exposureMode = 'metered';
  vst.manualExposure = MANUAL_EXPOSURE_BASE;
  vst.meterGain = 1;
  const exposureMeter = createExposureMeter(6, 'hdr');
  // 노출 결정을 GPU 안에서(2026-12-09): 부동소수 렌더 타깃이 되면 측광 → 순응 곡선 → 부드럽게를 셰이더가 하고 톤맵이 배율 텍스처를 곱합니다.
  // 안 되면 attachGpu 가 false → 기존 CPU 읽기 경로(readPixels)를 그대로 씁니다.
  exposureMeter.attachGpu(renderer, c.meterGainTex, c.meterGainOn);
  // 해 쪽 확대 점측광(2026-12-03): 해를 크게 당겨 보면 카메라는 해 쪽을 재서 노출을 내린다 — 해 원반만 진해지고 둘레 공기 · 구름은
  // 그대로이면 어색(사용자). 노출 자체를 내리면 해 둘레 눈부심이 붉게 달아오르고 구름 테두리가 타듯 자글거린다. 화각(18°→4°) 과
  // 해-시선 각도의 부드러운 함수(분기 없음)로 최대 ×0.3(≈1.7 EV).
  vst.spotGain = 1;
  const SPOT_MIN = 0.3;
  const sunSpotGoal = () => {
    const fov = camera.fov;
    const tz = Math.max(0, Math.min(1, (18 - fov) / 14));
    const t = tz * tz * (3 - 2 * tz);
    // 시선 방향을 해(sun)와 같은 ECEF 틀로: 공유 기저(uFrame)로 방위·고도에서 Zero-GC 계산.
    vst.curNue.extractBasis(uFrame.north, uFrame.up, uFrame.east);
    const azR = radians(vst.lastInput ? vst.lastInput.az : 0), elR = radians(vst.lastInput ? vst.lastInput.el : 0);
    const cosEl = Math.cos(elR);
    uFrame.viewDirEcef.copy(uFrame.north).multiplyScalar(cosEl * Math.cos(azR)).addScaledVector(uFrame.up, Math.sin(elR)).addScaledVector(uFrame.east, cosEl * Math.sin(azR));
    const ang = (Math.acos(Math.max(-1, Math.min(1, uFrame.viewDirEcef.dot(sun)))) * 180) / Math.PI;
    const wAng = Math.exp(-0.5 * Math.pow(ang / Math.max(0.5, 0.5 * fov), 2));
    const wSun = Math.max(0, Math.min(1, (vst.lastTrueSunAlt + 2) / 4));
    const wClearSky = Math.max(0, Math.min(1, (vst.lastDeckT - 0.15) / 0.55));
    return Math.exp(Math.log(SPOT_MIN) * t * wAng * wSun * wClearSky);
  };
  const exposureFor = (lightAlt: number, p: VolumetricSceneInput) => {
    const scale = Math.max(0.015, Math.min(64, vst.exposureScale)) * vst.spotGain;
    const table = baseExposureFor(lightAlt, p);   // 밤 균일변수 등 부수효과가 있어 수동에서도 부릅니다
    const metered = p.exposure == null && vst.exposureMode === 'metered';
    // GPU 결정이면 배율은 톤맵 셰이더가 곱하므로 여기서는 뺍니다(두 번 곱하지 않게).
    c.meterGainOn.value = exposureMeter.gpu && metered ? 1 : 0;
    if (p.exposure == null && vst.exposureMode === 'manual') return vst.manualExposure * scale;
    return table * scale * (metered && !exposureMeter.gpu ? vst.meterGain : 1);
  };
  const stepSunSpot = (dt: number) => {
    if (!vst.lastInput || vst.lastInput.exposure != null || vst.exposureMode === 'manual') return;
    const next = meterSmooth(vst.spotGain, sunSpotGoal(), Math.max(dt, 0.03), 0.10);
    if (Math.abs(next - vst.spotGain) < 1e-3) return;
    vst.spotGain = next;
    const exposure = exposureFor(vst.lastSunAltForLight, vst.lastInput);
    renderer.toneMappingExposure = exposure;
    vst.last = { sunAltDeg: vst.lastSunAltForLight, exposure };
  };
  // §127 날씨 텍스처 캐시 — 날씨는 층(종류·운량·손잡이)만으로 정해지고 시각·시선과 무관합니다. 시간 막대를 앞뒤로
  // 움직이거나 그림자 지도 문턱(해 12°)을 넘나들 때마다 CPU 로 다시 만들던 것(적운 512² 크롬 1.3초)을 건너뜁니다.
  // 운량은 1% 눈금으로 묶습니다(예보 보간값의 소수점 차이로 다시 만들지 않게).
  perfMark('장면생성:날씨 캐시 선언');
  const weatherCache = new Map<string, DataTexture>();
  // 세포 무늬 레인: 흐름 모형일 때만. 운량은 예보 운량(흐린 날 보호), 두께는 입력 두께 또는 종류 기본값.
  const cellLanesOf = (gl: (GenusLayer | null)[], p: VolumetricSceneInput) => (opt.cells && opt.flow
    ? cellLanes(gl, [0, 1, 2, 3].map(i => p.layers[i]?.cover ?? 1), [0, 1, 2, 3].map(i => p.layers[i]?.thicknessM ?? (gl[i] ? GENUS[gl[i]!.genus].height : 500)))
    : null);
  const weatherPlan = (p: VolumetricSceneInput, isFast = false): WeatherPlan => weatherPlanForOptions(opt, p, isFast);
  // GPU 에는 최근 5장의 DataTexture 만 상주시키고, 나머지(최대 32장)는 공용 CPU 바이트 배열 + 디스크 슬롯으로 보존해 VRAM·syncobj 부하를 차단합니다.
  const GPU_WEATHER_TEX_MAX = 5;
  const cacheGet = (key: string): DataTexture | null => {
    const gpuHit = weatherCache.get(key);
    if (gpuHit) {
      weatherCache.delete(key);
      weatherCache.set(key, gpuHit);
      const cpuHit = sharedWeatherCpuCache.get(key);
      if (cpuHit) touchWeatherCpuCache(key, cpuHit);
      return gpuHit;
    }
    const cpuEntry = sharedWeatherCpuCache.get(key);
    if (!cpuEntry) return null;
    touchWeatherCpuCache(key, cpuEntry);
    const t = weatherCpuEntryToTexture(cpuEntry);
    weatherCache.set(key, t);
    for (const [k, old] of weatherCache) {
      if (weatherCache.size <= GPU_WEATHER_TEX_MAX) break;
      if (old === vst.weather || k === key) continue;
      weatherCache.delete(k);
      old.dispose();
    }
    return t;
  };
  const cachePut = (key: string, t: DataTexture, keepOnGpu = true, persistDisk = false) => {
    const entry = textureToWeatherCpuEntry(t);
    touchWeatherCpuCache(key, entry);
    if (persistDisk && entry.S >= 256) void writeWeatherDiskCache(key, entry);
    if (!keepOnGpu && t !== vst.weather) {
      t.dispose();
      return;
    }
    weatherCache.set(key, t);
    for (const [k, old] of weatherCache) {
      if (weatherCache.size <= GPU_WEATHER_TEX_MAX) break;
      if (old === vst.weather || k === key) continue;
      weatherCache.delete(k);
      old.dispose();
    }
  };
  vst.sceneToken = 0;
  /*
   * 바람 드리프트(2026-11-13): 장면 시각까지 밀려간 거리는 층의 driftKm(그날 지방 자정부터 시간별 바람 적분), 그 뒤는 지금 바람 × 흐른 시간.
   * 예전에는 1970 년부터의 초(약 1.8·10⁹)에 지금 바람을 곱해 타일 소수부만 남겨, 바람이 5 km/h 만 달라도 구름 자리가 아무 데로나 튐 —
   * 시간 막대 미리보기와 손을 뗀 뒤 장면이 전혀 다른 배치로 보이던 원인. 적분이면 시각이 바뀔 때 이동이 이어짐.
   */
  let farSortedLanes: number[] = [-1, -1, -1, -1];
  const syncFar2DDrift = () => {
    const au = (aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms;
    if (!au) return;
    const cu = clouds.uniforms;
    const gdu = cu.genusDriftU?.value as Vector4 | undefined;
    const gdv = cu.genusDriftV?.value as Vector4 | undefined;
    const mdu = cu.genusMacroDriftU?.value as Vector4 | undefined;
    const mdv = cu.genusMacroDriftV?.value as Vector4 | undefined;
    const pick = (v: Vector4 | undefined, i: number) =>
      !v || i < 0 ? 0 : i === 0 ? v.x : i === 1 ? v.y : i === 2 ? v.z : v.w;
    const s = farSortedLanes;
    (au.get('farDriftU')!.value as Vector4).set(pick(gdu, s[0]), pick(gdu, s[1]), pick(gdu, s[2]), pick(gdu, s[3]));
    (au.get('farDriftV')!.value as Vector4).set(pick(gdv, s[0]), pick(gdv, s[1]), pick(gdv, s[2]), pick(gdv, s[3]));
    const kdu = cu.genusDriftKmU?.value as Vector4 | undefined, kdv = cu.genusDriftKmV?.value as Vector4 | undefined;
    if (cu.genusLife) { (au.get('farLife')!.value as Vector4).copy(cu.genusLife.value as Vector4); au.get('farLifeW')!.value = cu.genusLifeW.value as number; }
    (au.get('farDriftKmU')!.value as Vector4).set(pick(kdu, s[0]), pick(kdu, s[1]), pick(kdu, s[2]), pick(kdu, s[3]));
    (au.get('farDriftKmV')!.value as Vector4).set(pick(kdv, s[0]), pick(kdv, s[1]), pick(kdv, s[2]), pick(kdv, s[3]));
    (au.get('farMacroDriftU')!.value as Vector4).set(pick(mdu, s[0]), pick(mdu, s[1]), pick(mdu, s[2]), pick(mdu, s[3]));
    (au.get('farMacroDriftV')!.value as Vector4).set(pick(mdv, s[0]), pick(mdv, s[1]), pick(mdv, s[2]), pick(mdv, s[3]));
    const simTex = gpuWeatherSim.active && opt.macro === 1 ? gpuWeatherSim.texture : null;
    au.get('farMacroTexAB')!.value = vst.macro ? (simTex ?? getMacroPairTex(vst.macro.texA, vst.macro.texB, vst.macro.n)) : null;
    au.get('farMacroMix')!.value = (cu.genusMacroMix?.value as number | undefined) ?? 0;
    au.get('farMacroLutU')!.value = macroLutVectors(vst.macro ? vst.macro.lut : null);
    au.get('farMacroOn')!.value = vst.macro ? 1 : 0;
    au.get('farMacroExtentKm')!.value = vst.macro ? vst.macro.extentKm : 768;
    const growthTex = opt.cloudEngine === 'custom' && gpuCloudGrowthSim.active ? gpuCloudGrowthSim.texture : null;
    if (au.get('farGrowthTex')) au.get('farGrowthTex')!.value = growthTex;
    if (au.get('farGrowthOn')) au.get('farGrowthOn')!.value = growthTex ? 1 : 0;
    if (au.get('farGrowthExtentKm')) au.get('farGrowthExtentKm')!.value = GENUS_TILE_KM;
    if (au.get('farGrowthStrength')) au.get('farGrowthStrength')!.value = 0.55;
    if (au.get('farGrowthLane')) (au.get('farGrowthLane')!.value as Vector4).set(s[0], s[1], s[2], s[3]);
  };
  const fillBandWind = (band: MacroBand, out: [number, number]) => {
    out[0] = 0;
    out[1] = 0;
    for (let i = 0; i < 4; i++) {
      if (vst.macro?.laneBand[i] === band && vst.genLayers[i]) {
        out[0] = flowParam(vst.genLayers[i]!, 'windU', 0);
        out[1] = flowParam(vst.genLayers[i]!, 'windV', 0);
        return;
      }
    }
  };
  // Zero-GC 열역학 수증기/불안정도 변환 스크래치 (동화된 VolumetricSceneInput.thermo → GPU PDE 입력)
  const thermoScratch = { moisture: 0.55, instability: 0.25 };
  const thermoMoistureOf = (th?: ThermoInput) => {
    if (!th) {
      thermoScratch.moisture = 0.55;
      thermoScratch.instability = 0.25;
      return thermoScratch;
    }
    let qSum = 0;
    let qW = 0;
    if (typeof th.t2mC === 'number' && typeof th.td2mC === 'number' && Number.isFinite(th.t2mC) && Number.isFinite(th.td2mC)) {
      const spread = Math.max(0, th.t2mC - th.td2mC);
      const rhSurf = Math.exp(-spread / 18.0);
      qSum += rhSurf * 0.45;
      qW += 0.45;
    }
    if (th.rhLevels && th.rhLevels.length > 0) {
      let rhAcc = 0;
      let rhN = 0;
      for (let i = 0; i < th.rhLevels.length; i++) {
        const v = th.rhLevels[i];
        if (typeof v === 'number' && Number.isFinite(v)) {
          rhAcc += v > 1.5 ? v / 100 : v;
          rhN++;
        }
      }
      if (rhN > 0) {
        qSum += (rhAcc / rhN) * 0.55;
        qW += 0.55;
      }
    }
    let moisture = qW > 0 ? qSum / qW : 0.55;
    if (typeof th.precipMm === 'number' && Number.isFinite(th.precipMm) && th.precipMm > 0) {
      moisture = Math.min(1, moisture + Math.min(0.22, th.precipMm * 0.045));
    }
    const cape = typeof th.capeJkg === 'number' && Number.isFinite(th.capeJkg) ? effectiveCapeJkg(th.capeJkg, th.cinJkg) : 200;
    thermoScratch.moisture = Math.max(0.08, Math.min(1, moisture));
    thermoScratch.instability = Math.max(0, Math.min(1, cape / 1800));
    return thermoScratch;
  };
  /** 매 프레임 GPU 핑퐁 FBO 에서 2D 중규모 기상 PDE(이류·확산·NWP 너징·지형·수증기 A) 1스텝을 실행하고 통합 프레임 상태(uFrame)와 매크로 텍스처를 갱신합니다. */
  const stepGpuWeather = (dtSec: number, forceReset = false) => {
    if (!vst.macro || !vst.lastInput) {
      uFrame.macroTex = null;
      uFrame.macroMix = 0;
      uFrame.macroOn = false;
      return;
    }
    const mix = vst.macro.spanMs ? macroMixAt(vst.lastInput.date, vst.macro.spanMs) : 0;
    uFrame.macroMix = mix;
    uFrame.macroExtentM = vst.macro.extentKm * 1000;
    if (!gpuWeatherSim.active || opt.macro !== 1) {
      uFrame.macroTex = getMacroPairTex(vst.macro.texA, vst.macro.texB, vst.macro.n);
      uFrame.macroOn = !!uFrame.macroTex;
      return;
    }
    if (!forceReset && vst.isInteracting && profile.budget.skipSimWhileInteracting) {
      uFrame.macroTex = gpuWeatherSim.texture ?? getMacroPairTex(vst.macro.texA, vst.macro.texB, vst.macro.n);
      uFrame.macroOn = !!uFrame.macroTex;
      return;
    }
    const pairTex = getMacroPairTex(vst.macro.texA, vst.macro.texB, vst.macro.n);
    fillBandWind('low', uFrame.windLow);
    fillBandWind('mid', uFrame.windMid);
    fillBandWind('high', uFrame.windHigh);
    const tm = thermoMoistureOf(vst.lastInput.thermo); if (terrainWave.tick(uFrame.windLow, uFrame.windMid, vst.lastInput.thermo)) { gpuWeatherSim.reset(); gpuCloudGrowthSim.reset(); } (globalThis as { __twaveSim?: unknown }).__twaveSim = { simActive: gpuWeatherSim.active, macroMode: opt.macro, rh: tm.moisture, n: vst.macro.n };
    const simTex = gpuWeatherSim.step(renderer, {
      nwpPairTex: pairTex,
      nwpMix: mix,
      extentKm: vst.macro.extentKm,
      dtSec,
      simTimeSec: vst.lastInput.date.getTime() * 0.001,
      windLow: uFrame.windLow,
      windMid: uFrame.windMid,
      windHigh: uFrame.windHigh,
      baseMoisture: tm.moisture,
      instability: tm.instability,
      thermoTex: getSpatialThermoTex(),
      forceReset,
    });
    if (!simTex) {
      uFrame.macroTex = pairTex;
      uFrame.macroOn = !!pairTex;
      return;
    }
    uFrame.macroTex = simTex;
    uFrame.macroOn = true;
    for (const mm of genusMats) {
      const u = (mm as unknown as { uniforms?: Record<string, { value: unknown }> }).uniforms;
      if (u?.genusMacroTexAB) u.genusMacroTexAB.value = simTex;
    }
    const au = (aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms;
    if (au?.get('farMacroTexAB')) au.get('farMacroTexAB')!.value = simTex;
  };
  // Zero-GC 스크래치 버퍼 (4층 근거리 구름 성장 연속 열역학 PDE 입력용)
  const growthWindU: [number, number, number, number] = [0, 0, 0, 0];
  const growthWindV: [number, number, number, number] = [0, 0, 0, 0];
  const growthShearU: [number, number, number, number] = [0, 0, 0, 0];
  const growthShearV: [number, number, number, number] = [0, 0, 0, 0];
  const growthStability: [number, number, number, number] = [0.5, 0.5, 0.5, 0.5];
  const growthIceFrac: [number, number, number, number] = [0, 0, 0, 0];
  const growthCover: [number, number, number, number] = [0, 0, 0, 0];
  const growthActive: [number, number, number, number] = [0, 0, 0, 0];
  /** 매 프레임 GPU 핑퐁 FBO(2×2 아틀라스)에서 4층 근거리 구름 성장 연속 PDE 를 실행합니다 (readPixels 0회). */
  const stepGpuCloudGrowth = (dtSec: number, forceReset = false) => {
    const au = (aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms;
    if (opt.cloudEngine !== 'custom' || !gpuCloudGrowthSim.active || !vst.weather || !vst.lastInput) {
      if (au?.get('farGrowthOn')) au.get('farGrowthOn')!.value = 0;
      return;
    }
    if (!forceReset && vst.isInteracting && profile.budget.skipSimWhileInteracting) return;
    const th = vst.lastInput.thermo;
    const tm = thermoMoistureOf(th);
    const tSurfC = (typeof th?.t2mC === 'number' && Number.isFinite(th.t2mC)) ? th.t2mC : 15.0;
    const fx = vst.customFx;
    let convPhase = 0.5;
    if (fx.convectionPhase === 'auto') {
      const d = vst.lastInput.date;
      const solarH = ((d.getUTCHours() + d.getUTCMinutes() / 60 + vst.lastInput.lon / 15) % 24 + 24) % 24;
      convPhase = 0.25 + 0.70 * Math.exp(-Math.pow((solarH - 15.0) / 4.2, 2));
    } else if (Number.isFinite(fx.convectionPhase)) {
      convPhase = Math.max(0, Math.min(1, fx.convectionPhase));
    }
    let anyActive = false;
    for (let i = 0; i < 4; i++) {
      const cl = clouds.cloudLayers[i];
      const inp = vst.lastInput.layers[i];
      const g = opt.genus ? vst.genLayers[i] : null;
      const act = !!(cl && inp && cl.height > 0 && cl.densityScale > 0 && inp.cover > 0);
      growthActive[i] = act ? 1 : 0;
      if (!act) {
        growthWindU[i] = 0; growthWindV[i] = 0; growthShearU[i] = 0; growthShearV[i] = 0;
        growthStability[i] = 0.2; growthIceFrac[i] = 0; growthCover[i] = 0;
        continue;
      }
      anyActive = true;
      const wu = g ? flowParam(g, 'windU', 0) : 0;
      const wv = g ? flowParam(g, 'windV', 0) : 0;
      growthWindU[i] = wu;
      growthWindV[i] = wv;
      // 상층 바람과의 연속 연직 시어 (2→7 km 고도 연속 보간으로 모루·권운결의 풍하측 연신 구동)
      const midAltKm = (cl.altitude + 0.5 * cl.height) * 0.001; terrainWave.uniforms.uWaveLaneZKm.value.setComponent(i, midAltKm);
      const shearAltT = Math.max(0, Math.min(1, (midAltKm - 2.0) / 5.0));
      const shearAltW = shearAltT * shearAltT * (3 - 2 * shearAltT);
      const upperU = uFrame.windMid[0] + (uFrame.windHigh[0] - uFrame.windMid[0]) * shearAltW;
      const upperV = uFrame.windMid[1] + (uFrame.windHigh[1] - uFrame.windMid[1]) * shearAltW;
      growthShearU[i] = Math.max(-40, Math.min(40, (upperU - wu) * 0.45));
      growthShearV[i] = Math.max(-40, Math.min(40, (upperV - wv) * 0.45));
      growthCover[i] = Math.max(0, Math.min(1, inp.cover));
      // 연속 온도 기반 빙정 분율 (표준 감률 6.5°C/km, 0°C → -38°C Wegener-Bergeron-Findeisen 전이)
      const tLayerC = tSurfC - 6.5 * midAltKm;
      const iceT = Math.max(0, Math.min(1, -tLayerC / 38.0));
      growthIceFrac[i] = iceT * iceT * (3 - 2 * iceT);
      // 연속 대류 불안정도: CAPE 기반 대기 불안정도 + 구름 연직 두께(발달 깊이)로 연속 산출 (운종 if 분기 제거)
      const depthInstab = Math.max(0, Math.min(1, (cl.height - 600) / 5200));
      const lowBaseW = 1 - Math.max(0, Math.min(1, (midAltKm - 1.5) / 6.5));
      growthStability[i] = Math.max(0.05, Math.min(1, 0.35 * tm.instability + 0.45 * depthInstab + 0.20 * lowBaseW * tm.instability));
    }
    if (!anyActive) {
      if (au?.get('farGrowthOn')) au.get('farGrowthOn')!.value = 0;
      return;
    }
    const macroTex = uFrame.macroOn ? uFrame.macroTex : (vst.macro ? getMacroPairTex(vst.macro.texA, vst.macro.texB, vst.macro.n) : null);
    const macroMix = uFrame.macroOn ? uFrame.macroMix : (vst.macro?.spanMs ? macroMixAt(vst.lastInput.date, vst.macro.spanMs) : 0);
    const macroExtentKm = vst.macro ? vst.macro.extentKm : 768;
    const gTex = gpuCloudGrowthSim.step(renderer, {
      seedTex: vst.weather, seedDriftU: clouds.uniforms.genusDriftU?.value, seedDriftV: clouds.uniforms.genusDriftV?.value, seedLife: clouds.uniforms.genusLife?.value, seedLifeW: Number(clouds.uniforms.genusLifeW?.value ?? 0),
      macroTex,
      macroMix,
      macroExtentKm,
      tileKm: GENUS_TILE_KM,
      dtSec,
      simTimeSec: vst.lastInput.date.getTime() * 0.001,
      baseMoisture: tm.moisture,
      instability: tm.instability,
      thermoTex: getSpatialThermoTex(),
      convectionPhase: convPhase,
      windU: growthWindU,
      windV: growthWindV,
      shearU: growthShearU,
      shearV: growthShearV,
      stability: growthStability,
      iceFrac: growthIceFrac,
      targetCover: growthCover,
      activeLanes: growthActive,
      forceReset,
      prewarmSteps: 12,
    });
    if (au?.get('farGrowthTex')) au.get('farGrowthTex')!.value = gTex;
    if (au?.get('farGrowthOn')) au.get('farGrowthOn')!.value = gTex ? 1 : 0;
  };
  // Zero-GC 스크래치 버퍼 (매 프레임 GPU 원거리 광선 추적기 입력용)
  const envLanes = createCloudEnvLanes(), envErode = new Vector4(1, 1, 1, 1), envErodeOut = new Vector4(); const farSunInvNue = new Matrix4();
  const farSunSl = new Vector3();
  const farSunObs: [number, number, number] = [0, 0, 0];
  const farSunBands: { low: [number, number]; mid: [number, number]; high: [number, number] } = {
    low: [0.8, 2.5],
    mid: [2.5, 6.0],
    high: [7.0, 11.0],
  };
  /** 각도 컷오프(12°) 없이 GPU FBO(64×64)에서 실시간 PDE 구름 + 광역 DEM 산맥 차폐를 연속 추적합니다 (readPixels 0회). */
  const stepGpuFarSun = () => {
    if (opt.cloudEngine !== 'custom' || !opt.farSun || !gpuFarSun.active || !vst.lastInput) return;
    if (vst.isInteracting && profile.budget.skipSimWhileInteracting && gpuFarSun.texture) return;
    const macroTex = uFrame.macroOn ? uFrame.macroTex : (vst.macro ? getMacroPairTex(vst.macro.texA, vst.macro.texB, vst.macro.n) : null);
    if (!macroTex && !gpuFarSun.hasDem) return;

    const ls = vst.lastInput.layers;
    let lo0 = Infinity, hi0 = -Infinity;
    let lo1 = Infinity, hi1 = -Infinity;
    let lo2 = Infinity, hi2 = -Infinity;
    farSunObs[0] = 0; farSunObs[1] = 0; farSunObs[2] = 0;
    const lim = Math.min(4, ls.length);
    for (let i = 0; i < lim; i++) {
      const x = ls[i];
      if (!x || !(x.cover > 0)) continue;
      const cov = Math.min(1, Math.max(0, x.cover));
      const top = x.baseKm + (x.thicknessM ?? 1000) / 1000;
      const b = x.band ?? bandOfInput(x);
      if (b === 'low') {
        if (cov > farSunObs[0]) farSunObs[0] = cov;
        if (x.baseKm < lo0) lo0 = x.baseKm;
        if (top > hi0) hi0 = top;
      } else if (b === 'mid') {
        if (cov > farSunObs[1]) farSunObs[1] = cov;
        if (x.baseKm < lo1) lo1 = x.baseKm;
        if (top > hi1) hi1 = top;
      } else if (b === 'high') {
        if (cov > farSunObs[2]) farSunObs[2] = cov;
        if (x.baseKm < lo2) lo2 = x.baseKm;
        if (top > hi2) hi2 = top;
      }
    }
    farSunBands.low[0] = lo0 <= hi0 ? lo0 : 0.8; farSunBands.low[1] = lo0 <= hi0 ? hi0 : 2.5;
    farSunBands.mid[0] = lo1 <= hi1 ? lo1 : 2.5; farSunBands.mid[1] = lo1 <= hi1 ? hi1 : 6.0;
    farSunBands.high[0] = lo2 <= hi2 ? lo2 : 7.0; farSunBands.high[1] = lo2 <= hi2 ? hi2 : 11.0;

    farSunInvNue.copy(vst.curNue).invert();
    farSunSl.copy(sun).transformDirection(farSunInvNue);
    const sunAz = ((Math.atan2(farSunSl.z, farSunSl.x) * 180) / Math.PI + 360) % 360;

    gpuFarSun.render(renderer, {
      macroTex,
      macroMix: uFrame.macroOn ? uFrame.macroMix : (vst.macro?.spanMs ? macroMixAt(vst.lastInput.date, vst.macro.spanMs) : 0),
      macroExtentKm: vst.macro ? vst.macro.extentKm : 768,
      obsCover: farSunObs,
      bands: farSunBands,
      sunAzDeg: sunAz,
      sunAltDeg: vst.lastSunAltForLight,
    });
  };
  /**
   * 땅에 지는 구름 그림자 지도를 GPU 에서 굽습니다 (CPU `buildCloudShadowTexture` 의 대안, 같은 규약).
   * 구름 덮임은 실시간 매크로 운량장에서 읽어 구름이 흐르면 그림자도 흐릅니다. 매크로가 없으면 null(CPU 지도 유지).
   */
  const renderGroundCloudShadow = (p: { tau: [number, number, number]; layerKm: [number, number, number]; sunAzDeg: number; sunAltDeg: number; halfM: number }) => {
    if (!gpuGroundShadow.active || !vst.lastInput) return null;
    const macroTex = uFrame.macroOn ? uFrame.macroTex : (vst.macro ? getMacroPairTex(vst.macro.texA, vst.macro.texB, vst.macro.n) : null);
    if (!macroTex) return null;
    return gpuGroundShadow.render(renderer, {
      macroTex,
      macroMix: uFrame.macroOn ? uFrame.macroMix : (vst.macro?.spanMs ? macroMixAt(vst.lastInput.date, vst.macro.spanMs) : 0),
      macroExtentKm: vst.macro ? vst.macro.extentKm : 768,
      obsCover: [0, 0, 0],
      ...p,
    });
  };
  /** 구름 내부 3D 번개 점광원을 관측점 기준 방위·거리·고도(또는 기본 적란운 중심)에 발현합니다. */
  const triggerLightningImpl = (opts?: LightningTriggerOptions) => {
    const ls = vst.lightningState;
    const inp = vst.lastInput;
    const azDeg = opts?.azimuthDeg ?? (inp ? inp.az + (Math.random() - 0.5) * 34 : 0);
    const distM = (opts?.distanceKm ?? (6.5 + Math.random() * 9.0)) * 1000;
    let altM = opts?.altitudeM;
    if (altM == null) {
      altM = 3400;
      for (let i = 0; i < 4; i++) {
        const g = vst.genLayers[i];
        const cl = clouds.cloudLayers[i];
        if (g && (g.genus === 'cb' || g.genus === 'cbanvil') && cl && cl.height > 0) {
          altM = cl.altitude + cl.height * (0.42 + Math.random() * 0.28);
          break;
        }
      }
    }
    const azRad = radians(azDeg);
    vst.curNue.extractBasis(uFrame.north, uFrame.up, uFrame.east);
    uFrame.north.normalize(); uFrame.up.normalize(); uFrame.east.normalize();
    ls.posEcef.copy(uFrame.originM)
      .addScaledVector(uFrame.north, Math.cos(azRad) * distM)
      .addScaledVector(uFrame.east, Math.sin(azRad) * distM)
      .addScaledVector(uFrame.up, altM);
    ls.radiusM = Math.max(600, opts?.radiusM ?? (1800 + Math.random() * 1400));
    ls.intensity = Math.max(0.2, opts?.intensity ?? (3.6 + Math.random() * 2.4));
    ls.ageSec = 0;
    ls.durationSec = 0.28 + Math.random() * 0.22;
    ls.flashesLeft = Math.random() < 0.65 ? 1 : 0;
    ls.active = true;
  };
  /** opt.cloudEngine === 'custom' 일 때 공유 프레임 상태(uFrame)를 이용해 자체 2패스 볼륨 구름 렌더러를 Zero-GC 로 실행하고 aerial.overlay 를 갱신합니다. */
  const stepCustomClouds = (dtSec: number) => {
    if (opt.cloudEngine !== 'custom' || !vst.lastInput) return;
    const cu = clouds.uniforms;
    const au = (aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms;
    const rawShape = clouds.shapeTexture as unknown as ({ texture?: Texture } & Texture) | null;
    const shapeTex: Texture | null = rawShape ? (rawShape.texture ?? rawShape) : null;
    if (!shapeTex) return;

    const ox = opt.genus ? vst.tsunObsKm[0] : 0;
    const oy = opt.genus ? vst.tsunObsKm[1] : 0;
    if (
      uFrame.camViewSerial !== uFrame.lastSyncedSerial ||
      uFrame.lastObsKmX !== ox ||
      uFrame.lastObsKmY !== oy ||
      uFrame.lastFrameRef !== opt.frame
    ) {
      uFrame.camToEcef.multiplyMatrices(aerial.worldToECEFMatrix, camera.matrixWorld);
      uFrame.camPosEcef.setFromMatrixPosition(uFrame.camToEcef);
      getAltitudeCorrectionOffset(uFrame.camPosEcef, atmosphereParams.bottomRadiusM, Ellipsoid.WGS84, uFrame.altCorr);
      uFrame.camPosEcef.add(uFrame.altCorr);
      uFrame.invProj.copy(camera.projectionMatrixInverse);
      uFrame.ecefToWorld.copy(aerial.worldToECEFMatrix).invert();
      uFrame.altCorrMat.makeTranslation(-uFrame.altCorr.x, -uFrame.altCorr.y, -uFrame.altCorr.z);
      uFrame.viewProjEcef.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(uFrame.ecefToWorld).multiply(uFrame.altCorrMat);

      vst.curNue.extractBasis(uFrame.north, uFrame.up, uFrame.east);
      uFrame.north.normalize();
      uFrame.east.normalize();
      getAltitudeCorrectionOffset(vst.curPos, atmosphereParams.bottomRadiusM, Ellipsoid.WGS84, uFrame.altCorr);
      uFrame.originM.copy(vst.curPos).add(uFrame.altCorr).addScaledVector(uFrame.east, -ox * 1000).addScaledVector(uFrame.north, -oy * 1000);

      uFrame.lastSyncedSerial = uFrame.camViewSerial;
      uFrame.lastObsKmX = ox;
      uFrame.lastObsKmY = oy;
      uFrame.lastFrameRef = opt.frame;
    } else {
      uFrame.cameraCacheHits++;
    }

    const gdu = cu.genusDriftU?.value as Vector4 | undefined;
    const gdv = cu.genusDriftV?.value as Vector4 | undefined; envErode.set(1, 1, 1, 1);
    for (let i = 0; i < 4; i++) {
      const cl = clouds.cloudLayers[i];
      const inp = vst.lastInput.layers[i];
      const g = opt.genus ? vst.genLayers[i] : null;
      const active = !!(cl && inp && cl.height > 0 && cl.densityScale > 0 && inp.cover > 0);
      uFrame.minH.setComponent(i, active ? cl.altitude : 0);
      uFrame.maxH.setComponent(i, active ? cl.altitude + cl.height : 0);
      uFrame.dens.setComponent(i, active ? cl.densityScale : 0);
      const dp = cl?.densityProfile;
      uFrame.profExpTerms.setComponent(i, dp ? dp.expTerm : 0);
      uFrame.profExponents.setComponent(i, dp ? dp.exponent : 0);
      uFrame.profLinearTerms.setComponent(i, dp ? dp.linearTerm : 0.75);
      uFrame.profConstTerms.setComponent(i, dp ? dp.constantTerm : 0.25);
      const dpPow = g ? (opt.flow && flowParam(g, 'flow', 0) > 0 ? flowParam(g, 'densPow', 0.7) : (GENUS[g.genus]?.domePow ?? 0.7)) : 0.7;
      uFrame.densPow.setComponent(i, dpPow);
      const isIce = g && (g.genus === 'ci' || g.genus === 'cs' || g.genus === 'cbanvil') ? 1 : (!g && inp && bandOfInput(inp) === 'high' ? 1 : 0);
      uFrame.ice.setComponent(i, isIce); if (opt.cloudEnv && active && g) { const e = envLanes(i, g.genus, cl.altitude, cl.height, vst.lastInput.thermo); uFrame.dens.setComponent(i, cl.densityScale * e.densMul); uFrame.ice.setComponent(i, Math.max(isIce, e.iceFrac)); envErode.setComponent(i, e.erodeMul); }   // 실험 구름 환경 질감(cloudEnvTexture)
      uFrame.driftU.setComponent(i, gdu ? gdu.getComponent(i) : 0);
      uFrame.driftV.setComponent(i, gdv ? gdv.getComponent(i) : 0);
      const band = vst.macro?.laneBand[i] ?? null;
      const hasBand = !!(vst.macro && band && vst.macro.samples[band]);
      uFrame.macroBand.setComponent(i, hasBand ? (band === 'low' ? 0 : band === 'mid' ? 1 : 2) : -1);
      const turbVal = g?.opts?.turbulence;
      uFrame.turbulence.setComponent(i, typeof turbVal === 'number' && Number.isFinite(turbVal) ? turbVal : 0.45);
    }

    const macroTex = uFrame.macroOn ? uFrame.macroTex : (vst.macro ? getMacroPairTex(vst.macro.texA, vst.macro.texB, vst.macro.n) : null);
    const macroMix = uFrame.macroOn ? uFrame.macroMix : (vst.macro?.spanMs ? macroMixAt(vst.lastInput.date, vst.macro.spanMs) : 0);
    const terrainDistTex = Number(cu.terrainDistOn?.value ?? 0) > 0.5 ? (cu.terrainDistBuffer?.value as Texture | null) : null;
    // 각도 문턱(12°) 없이 연속 투과율 맵 적용: gpuFarSun 은 고고도에서 자연히 T → 1.0 으로 수렴합니다.
    const gpuFarTex = gpuFarSun.active && (uFrame.macroOn || gpuFarSun.hasDem) ? gpuFarSun.texture : null;
    const cpuFarT = Math.min(1, Math.max(0, (12 - vst.lastSunAltForLight) / 4.0));
    const farSunTex = opt.farSun ? (gpuFarTex ?? (cpuFarT > 0 && vst.farMap ? vst.farMap.map.tex : null)) : null;
    const farSunWeight = farSunTex ? (gpuFarTex ? 1.0 : cpuFarT * cpuFarT * (3 - 2 * cpuFarT)) : 0;
    uFrame.cityUp.copy(cityUpPure);
    uFrame.nightCloudAmb.copy(nightCloudAmb);
    if (cu.cloudHazeP?.value) uFrame.hazeP.copy(cu.cloudHazeP.value as Vector2);
    else uFrame.hazeP.set(0, 1);

    const extUnit = Number(cu.scatteringCoefficient?.value ?? 1) + Number(cu.absorptionCoefficient?.value ?? 0);

    const ci = uFrame.cloudInput;
    ci.earthRadiusM = atmosphereParams.bottomRadiusM;
    ci.atmosTopM = atmosphereParams.topRadiusM;
    ci.tileM = GENUS_TILE_KM * 1000;
    ci.macroExtentM = (vst.macro ? vst.macro.extentKm : 768) * 1000;
    ci.macroOn = !!vst.macro && !!macroTex;
    ci.macroMix = macroMix;
    ci.macroLutTex = vst.macro?.lut ?? null;
    ci.macroDriftU = cu.genusMacroDriftU?.value as Vector4 | undefined;
    ci.macroDriftV = cu.genusMacroDriftV?.value as Vector4 | undefined;
    ci.weatherTex = vst.weather;
    ci.macroTex = macroTex;
    ci.shapeTex = shapeTex;
    ci.terrainDistTex = terrainDistTex;
    ci.farSunTex = farSunTex;
    ci.farSunWeight = farSunWeight;
    ci.farSunHalfM = 150000;
    ci.transmittanceTex = (atmosTextures.transmittanceTexture as Texture | null | undefined) ?? null;
    ci.irradianceTex = (atmosTextures.irradianceTexture as Texture | null | undefined) ?? null;
    ci.scatteringTex = (atmosTextures.scatteringTexture as Texture | null | undefined) ?? null;
    ci.singleMieScatteringTex = (atmosTextures.singleMieScatteringTexture as Texture | null | undefined) ?? null;
    ci.noiseTileTex = (cu.noiseTile?.value as Texture | null | undefined) ?? null;
    ci.waveTex = Number(cu.waveOn?.value ?? 0) > 0.5 ? ((cu.waveTex?.value as Texture | null | undefined) ?? null) : null;
    ci.cityTex = Number(cu.cityTexOn?.value ?? 0) > 0.5 ? (vst.cityField?.tex ?? null) : null;
    ci.cityTexOn = !!ci.cityTex;
    ci.cityExtentM = vst.cityField ? vst.cityField.f.halfKm * 2000 : 120000;
    uFrame.cityShiftM.set(vst.tsunObsKm[0] * 1000, vst.tsunObsKm[1] * 1000);
    ci.cityShiftM = uFrame.cityShiftM;
    ci.cityFallback = cityLocalFallback;
    ci.profExpTerms = uFrame.profExpTerms;
    ci.profExponents = uFrame.profExponents;
    ci.profLinearTerms = uFrame.profLinearTerms;
    ci.profConstTerms = uFrame.profConstTerms;
    ci.extUnit = Number.isFinite(extUnit) && extUnit > 0 ? extUnit : 1;
    ci.shapeRepeat = cu.shapeRepeat?.value as Vector3 | undefined;
    ci.shapeOffset = cu.shapeOffset?.value as Vector3 | undefined;
    ci.thin = cu.genusThin?.value as Vector4 | undefined;
    ci.tauVar = cu.genusTauVar?.value as Vector4 | undefined;
    ci.driftKmU = cu.genusDriftKmU?.value as Vector4 | undefined;
    ci.driftKmV = cu.genusDriftKmV?.value as Vector4 | undefined;
    ci.life = cu.genusLife?.value as Vector4 | undefined; ci.lifeW = Number(cu.genusLifeW?.value ?? 0);
    ci.cycle = cu.genusCycle?.value as Vector4 | undefined; ci.cycleAmp = cu.genusCycleAmp?.value as Vector4 | undefined;
    ci.sheetOn = Number(cu.genusSheetOn?.value ?? 1) > 0.5;
    ci.lsAmt = Number(cu.genusLsAmt?.value ?? 0.45);
    ci.genusOn = cu.genusOn?.value as Vector4 | undefined;
    ci.genusMode = cu.genusMode?.value as Vector4 | undefined;
    ci.genusBase = cu.genusBase?.value as Vector4 | undefined;
    ci.genusTop = cu.genusTop?.value as Vector4 | undefined;
    ci.genusEdge = cu.genusEdge?.value as Vector4 | undefined;
    ci.genusAO = cu.genusAO?.value as Vector4 | undefined;
    ci.genusFloor = cu.genusFloor?.value as Vector4 | undefined;
    ci.beamTrans = cu.genusBeamTransmittance?.value as Vector4 | undefined;
    ci.erode = opt.cloudEnv && cu.genusErode ? envErodeOut.copy(cu.genusErode.value as Vector4).multiply(envErode) : cu.genusErode?.value as Vector4 | undefined;
    ci.carve = cu.genusCarve?.value as Vector4 | undefined;
    ci.wisp = cu.genusWisp?.value as Vector4 | undefined;
    ci.grain = cu.genusGrain?.value as Vector4 | undefined;
    ci.grainDir = cu.genusGrainDir?.value as Vector4 | undefined;
    ci.cellAmp = cu.cellAmp?.value as Vector4 | undefined;
    ci.cellLamKm = cu.cellLamKm?.value as Vector4 | undefined;
    ci.cellDir = cu.cellDir?.value as Vector4 | undefined;
    ci.billowOn = Number(cu.billowOn?.value ?? 0) > 0.5;
    ci.billowLanes = cu.billowLanes?.value as Vector4 | undefined;
    ci.billowP = cu.billowP?.value as Vector4 | undefined;
    ci.waveOn = Number(cu.waveOn?.value ?? 0) > 0.5;
    ci.waveBox = cu.waveBox?.value as Vector4 | undefined;
    ci.waveP = cu.waveP?.value as Vector4 | undefined;
    ci.waveDriftM = cu.waveDriftM?.value as Vector2 | undefined;
    ci.pixelAngleRad = Number(cu.weatherPixelAngle?.value ?? 0.0015);
    const baseSunR2L = au?.get('SUN_SPECTRAL_RADIANCE_TO_LUMINANCE')?.value as Vector3 | undefined;
    const baseSkyR2L = au?.get('SKY_SPECTRAL_RADIANCE_TO_LUMINANCE')?.value as Vector3 | undefined;
    ci.sunRadToLum = baseSunR2L ? scaledSunRadToLum.copy(baseSunR2L).multiplyScalar(curHdrBufGain) : undefined;
    ci.skyRadToLum = baseSkyR2L ? scaledSkyRadToLum.copy(baseSkyR2L).multiplyScalar(curHdrBufGain) : undefined;
    ci.cloudAirShade = Number(au?.get('cloudAirShade')?.value ?? 0);
    ci.cloudSkyT = Number(au?.get('cloudSkyT')?.value ?? 1);
    ci.moonLightW = curMoonLightW;
    uFrame.moonDir.copy(moonVec);
    ci.moonDir = uFrame.moonDir;
    ci.moonIrrRatio = rawMoonGain;
    ci.diff3D = Number(cu.genusDiff3D?.value ?? 0);
    ci.skyLightScale = clouds.skyLightScale;
    ci.groundBounceScale = clouds.groundBounceScale;
    // ── 네이티브 +@ 볼륨 물리 파라미터 갱신 (Zero-GC, 기본 프리셋 호환) ──
    const fx = vst.customFx;
    const wCode = vst.lastInput.thermo?.weatherCode; const hasThunder = wCode === 95 || wCode === 96 || wCode === 99;
    let hasCb = hasThunder; let hasRainLayer = Boolean(ci.waveOn) || hasThunder;
    let lowestRainBaseM = 1400;
    let maxCover = 0;
    for (let i = 0; i < 4; i++) {
      const g = opt.genus ? vst.genLayers[i] : null;
      const cl = clouds.cloudLayers[i];
      const inp = vst.lastInput.layers[i];
      const activeL = !!(cl && inp && cl.height > 0 && cl.densityScale > 0 && inp.cover > 0);
      const anvilW = activeL && g ? ((g.genus === 'cb' || g.genus === 'cbanvil') ? 1.0 : (g.genus === 'cg' ? 0.35 : 0)) : 0;
      uFrame.anvilLanes.setComponent(i, anvilW);
      if (activeL) {
        if (inp.cover > maxCover) maxCover = inp.cover;
        if (g && (g.genus === 'cb' || g.genus === 'cbanvil')) hasCb = true;
        if (g && (g.genus === 'ns' || g.genus === 'cb')) {
          hasRainLayer = true;
          lowestRainBaseM = Math.min(lowestRainBaseM, Math.max(250, cl.altitude));
        }
      }
    }
    if (ci.waveOn && ci.waveBox && ci.waveBox.y > 100) {
      lowestRainBaseM = Math.min(lowestRainBaseM, ci.waveBox.y);
    }

    // 일중 대류 위상 (오후 15시 태양시 정점, 0..1)
    let convPhase = 0.5;
    if (fx.convectionPhase === 'auto') {
      const d = vst.lastInput.date;
      const solarH = ((d.getUTCHours() + d.getUTCMinutes() / 60 + vst.lastInput.lon / 15) % 24 + 24) % 24;
      convPhase = 0.25 + 0.70 * Math.exp(-Math.pow((solarH - 15.0) / 4.2, 2));
    } else if (Number.isFinite(fx.convectionPhase)) {
      convPhase = Math.max(0, Math.min(1, fx.convectionPhase));
    }

    // 구름 틈 빛내림 (God Rays): 태양 고도(1.5°..48°) + 조각/산재 구름(0.14..0.92)에서 자동 발현
    let godRayInt = 0;
    if (fx.godRays === 'auto') {
      const sa = vst.lastTrueSunAlt;
      if (sa > 1.5 && sa < 48.0 && maxCover > 0.14 && maxCover < 0.92 && vst.lastDeckT > 0.10 && vst.lastDeckT < 0.95) {
        const sunW = Math.min(1, (sa - 1.5) / 5.5) * Math.min(1, (48.0 - sa) / 16.0);
        const gapW = Math.sin(Math.min(1, Math.max(0, (maxCover - 0.14) / 0.78)) * Math.PI);
        const aod = Math.max(0, uFrame.hazeP.x);
        const hazeW = 0.72 + 0.48 * Math.min(1, Math.max(0, (aod - 0.03) / 0.32));
        godRayInt = Math.min(0.85, 0.78 * sunW * gapW * hazeW);
      }
    } else if (Number.isFinite(fx.godRays)) {
      godRayInt = Math.max(0, Math.min(2.0, fx.godRays));
    }

    // 구름 아래 비기둥/미류운 (Rain Shafts / Virga)
    let rainInt = 0;
    if (fx.rainShafts === 'auto') {
      if (hasRainLayer) rainInt = ci.waveOn ? 0.32 : 0.38;
    } else if (Number.isFinite(fx.rainShafts)) {
      rainInt = Math.max(0, Math.min(2.0, fx.rainShafts));
    }

    // 지형 계곡 운해 + 산악 모자구름
    uFrame.orographicP.set(
      Math.max(0, Math.min(1.5, fx.seaOfClouds)),
      Math.max(60, Math.min(2500, fx.seaOfCloudsCeilingM)),
      Math.max(0, Math.min(1.5, fx.orographicCap)),
      Math.max(120, Math.min(900, fx.orographicCapThickM)),
    );

    // 구름 내부 3D 번개 점광원 자동 트리거 및 이중 깜빡임 감쇠
    const ls = vst.lightningState;
    const dtC = Math.max(0, Math.min(0.25, dtSec));
    if (hasCb && fx.lightningAuto && !ls.active) {
      ls.nextAutoSec -= dtC;
      if (ls.nextAutoSec <= 0) {
        triggerLightningImpl();
        ls.nextAutoSec = 5.0 + Math.random() * 9.0;
      }
    }
    let boltLum = 0;
    if (ls.active) {
      ls.ageSec += dtC;
      const tN = ls.ageSec / Math.max(0.08, ls.durationSec);
      if (tN >= 1.0) {
        if (ls.flashesLeft > 0) {
          ls.flashesLeft--;
          ls.ageSec = 0;
          ls.durationSec = 0.16 + Math.random() * 0.12;
          ls.intensity *= 0.72;
          boltLum = ls.intensity;
        } else {
          ls.active = false;
          boltLum = 0;
        }
      } else {
        // 급격한 섬광 상승 + 지수 감쇠 + 미세 깜빡임
        const rise = Math.min(1, tN / 0.08);
        const decay = Math.exp(-4.5 * tN);
        const flicker = 0.78 + 0.22 * Math.sin(tN * 38.0);
        boltLum = ls.intensity * rise * decay * flicker;
      }
    }
    uFrame.lightningPos.set(ls.posEcef.x, ls.posEcef.y, ls.posEcef.z, ls.radiusM);
    uFrame.lightningColor.set(0.78, 0.88, 1.0, boltLum);

    ci.godRayIntensity = godRayInt;
    ci.rainShaftIntensity = rainInt;
    ci.rainBaseM = lowestRainBaseM;
    ci.convectionPhase = convPhase;
    ci.growthTex = gpuCloudGrowthSim.active ? gpuCloudGrowthSim.texture : null;
    ci.growthOn = !!ci.growthTex;
    ci.growthExtentM = GENUS_TILE_KM * 1000;
    ci.growthStrength = 0.55;
    ci.fastScrub = vst.isScrubbing;

    // 시간 스크러빙 및 카메라 회전 중에는 레이마치·햇빛 스텝을 줄여 기준 프레임 GPU 비용을 낮추고, 정지 즉시 원복합니다.
    const b = profile.budget;
    const baseMaxSteps = Math.max(b.maxStepsFloor, Math.min(b.maxStepsCeil, Math.round(clouds.clouds.maxIterationCount * b.maxStepsRatio)));
    ci.maxRayM = clouds.clouds.maxRayDistance;
    ci.minStepM = Math.max(40, clouds.clouds.minStepSize);
    ci.maxSteps = vst.isScrubbing ? Math.max(b.scrubStepsFloor, Math.round(baseMaxSteps * b.scrubStepsRatio)) : (vst.isInteracting && b.useInteractStepDrop) ? Math.max(b.interactStepsFloor, Math.round(baseMaxSteps * b.interactStepsRatio)) : baseMaxSteps;
    ci.sunSteps = (b.sunStepsInteract != null && (vst.isScrubbing || vst.isInteracting)) ? b.sunStepsInteract : (vst.gpuGuardLevel >= 2 ? b.sunStepsGuard : b.sunStepsBase);
    ci.temporalUpscale = clouds.temporalUpscale;
    ci.temporalAlpha = vst.accumActive ? Math.max(0.06, Math.min(0.4, opt.cloudAccum)) : 0.25;
    ci.camMotion = vst.customCamMotion;
    ci.sunBake = bakeEnabled;

    const aspect = Math.max(0.25, Math.min(4, vst.viewW / Math.max(1, vst.viewH)));
    uFrame.jitterGrid.set(Math.round(480 * aspect), 480);
    ci.jitterGrid = uFrame.jitterGrid;

    const outTex = customCloudPass.render(renderer, ci);
    uFrame.overlay.map = outTex;
    aerial.overlay = uFrame.overlay;
    aerial.shadow = null;
    aerial.shadowLength = null;
  };
  const SSR_KM_TO_M = new Vector3(1000, 1000, 1000);
  const syncSsrMatrix = () => {
    if (uFrame.lastSsrSerial === uFrame.camViewSerial) return;
    const au = (aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms;
    const uSsr = au?.get('ssrViewProjKm')?.value as Matrix4 | undefined;
    if (!uSsr) return;
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    uFrame.camRelTmp.copy(camera.matrixWorldInverse);
    uFrame.camRelTmp.elements[12] = 0;
    uFrame.camRelTmp.elements[13] = 0;
    uFrame.camRelTmp.elements[14] = 0;
    uFrame.ecefToWorld.copy(aerial.worldToECEFMatrix).invert();
    uFrame.ecefToWorld.elements[12] = 0;
    uFrame.ecefToWorld.elements[13] = 0;
    uFrame.ecefToWorld.elements[14] = 0;
    uFrame.camRelTmp.multiply(uFrame.ecefToWorld).scale(SSR_KM_TO_M);
    uSsr.multiplyMatrices(camera.projectionMatrix, uFrame.camRelTmp);
    uFrame.lastSsrSerial = uFrame.camViewSerial;
  };
  /** 단일 통합 프레임 단계: 해 굽기 → 점측광 → GPU 중규모 기상 PDE → 4층 구름 성장 PDE → 원거리 일사 → 자체 볼륨 구름 패스 → 웹 표면 셰이딩 패스. */
  const stepUnifiedFrame = (dt: number) => {
    syncSsrMatrix();
    stepSunBake();
    stepSunSpot(dt);
    stepGpuWeather(dt);
    stepGpuCloudGrowth(dt);
    stepGpuFarSun();
    stepCustomClouds(dt);
    volSurfacePass?.render(renderer);
  };
  const far2dNorth = new Vector3();
  const far2dUp = new Vector3();
  const far2dEast = new Vector3();
  const far2dAltCorr = new Vector3();
  const far2dOrigin = new Vector3();
  const applyFar2DState = (plan: WeatherPlan, tex: Texture, nue: Matrix4, position: Vector3) => {
    const au = (aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms;
    if (!au) return;
    nue.extractBasis(far2dNorth, far2dUp, far2dEast);
    getAltitudeCorrectionOffset(position, atmosphereParams.bottomRadiusM, Ellipsoid.WGS84, far2dAltCorr);
    const [ox, oy] = plan.useGenus ? vst.tsunObsKm : [0, 0];
    far2dOrigin.copy(position).add(far2dAltCorr).addScaledVector(far2dEast, -ox * 1000).addScaledVector(far2dNorth, -oy * 1000);
    (au.get('farOriginKm')!.value as Vector3).copy(far2dOrigin).multiplyScalar(0.001);
    (au.get('farEast')!.value as Vector3).copy(far2dEast).normalize();
    (au.get('farNorth')!.value as Vector3).copy(far2dNorth).normalize();
    au.get('farTileKm')!.value = GENUS_TILE_KM;
    au.get('farWeatherTex')!.value = tex ?? null;
    au.get('farWeatherOn')!.value = tex ? 1 : 0;
    au.get('farCutKm')!.value = clouds.clouds.maxRayDistance / 1000;

    type FarSlot = {
      lane: number; baseKm: number; thickKm: number; tauV: number;
      densPow: number; isIce: number; coverFb: number; lutCol: number; macroRow: number; macroOnly: boolean;
    };
    const active: FarSlot[] = [];
    for (let i = 0; i < 4; i++) {
      const cl = clouds.cloudLayers[i];
      const inp = plan.inputs[i];
      if (!cl || !inp) continue;
      const band = vst.macro?.laneBand[i] ?? null;
      const bandSamples = band ? vst.macro?.samples[band] : undefined;
      const hasBandMacro = !!(vst.macro && band && bandSamples);
      const macroRow = hasBandMacro ? (band === 'low' ? 0 : band === 'mid' ? 1 : 2) : -1;
      const hasLocal = cl.height > 0 && cl.densityScale > 0 && inp.cover > 0;
      if (!hasLocal) {
        // 관측점(0 km) 운량이 0이어도 원거리(40~360 km) 매크로 고리에 구름이 있으면 지평선 2D 슬롯(macroOnly)으로 살려 먼 수평선 습기·저층 구름 띠를 표현합니다.
        let farMaxCov = 0;
        if (bandSamples) {
          for (let k = 0; k < bandSamples.length; k++) {
            const cVal = bandSamples[k].cover;
            if (cVal > farMaxCov) farMaxCov = cVal;
          }
        }
        if (hasBandMacro && farMaxCov > 0.04) {
          const bKm = cl.altitude > 0 ? cl.altitude / 1000 : (inp.baseKm > 0 ? inp.baseKm : (band === 'low' ? 1.4 : band === 'mid' ? 4.2 : 9.5));
          const thKm = cl.height > 0 ? cl.height / 1000 : (band === 'low' ? 0.9 : band === 'mid' ? 0.7 : 0.55);
          const tauV = band === 'low' ? 1.35 : band === 'mid' ? 0.95 : 0.35;
          active.push({
            lane: i,
            baseKm: bKm,
            thickKm: thKm,
            tauV,
            densPow: band === 'low' ? 1.05 : 1.15,
            isIce: band === 'high' ? 1 : 0,
            coverFb: 0,
            lutCol: -1,
            macroRow,
            macroOnly: true,
          });
        }
        continue;
      }
      const g = plan.useGenus ? plan.gl[i] : null;
      const baseKm = cl.altitude / 1000;
      const thickKm = cl.height / 1000;
      const tauV = Math.min(8, 0.04 * cl.densityScale * cl.height);
      const densPow = g ? (plan.flow && flowParam(g, 'flow', 0) > 0 ? flowParam(g, 'densPow', 0.7) : (GENUS[g.genus]?.domePow ?? 0.7)) : 0.7;
      const isIce = g && (g.genus === 'ci' || g.genus === 'cs' || g.genus === 'cbanvil') ? 1 : (!g && bandOfInput(inp) === 'high' ? 1 : 0);
      active.push({ lane: i, baseKm, thickKm, tauV, densPow, isIce, coverFb: inp.cover, lutCol: hasBandMacro ? i : -1, macroRow, macroOnly: false });
    }
    // 높은 층 → 낮은 층(원→근) 내림차순 정렬: 반투명 적층 순서 보장
    active.sort((a, b) => b.baseKm - a.baseKm);

    const bV = [-1, -1, -1, -1], tV = [0, 0, 0, 0], tau = [0, 0, 0, 0], dp = [0.7, 0.7, 0.7, 0.7], ice = [0, 0, 0, 0], fb = [0, 0, 0, 0], lut = [-1, -1, -1, -1];
    const wMask = (au.get('farWeatherMask')!.value as Matrix4).elements; wMask.fill(0);
    const mMask = (au.get('farMacroMask')!.value as Matrix4).elements; mMask.fill(0);
    farSortedLanes = [-1, -1, -1, -1];
    for (let s = 0; s < active.length && s < 4; s++) {
      const x = active[s];
      farSortedLanes[s] = x.lane;
      bV[s] = x.baseKm; tV[s] = x.thickKm; tau[s] = x.tauV; dp[s] = x.densPow; ice[s] = x.isIce; fb[s] = x.coverFb; lut[s] = x.lutCol;
      if (!x.macroOnly) wMask[s * 4 + x.lane] = 1;
      if (x.macroRow >= 0) mMask[s * 4 + x.macroRow] = 1;
      else mMask[s * 4 + 3] = 1;
    }
    (au.get('farBaseKm')!.value as Vector4).set(bV[0], bV[1], bV[2], bV[3]);
    (au.get('farThickKm')!.value as Vector4).set(tV[0], tV[1], tV[2], tV[3]);
    (au.get('farTauV')!.value as Vector4).set(tau[0], tau[1], tau[2], tau[3]);
    (au.get('farDensPow')!.value as Vector4).set(dp[0], dp[1], dp[2], dp[3]);
    (au.get('farIce')!.value as Vector4).set(ice[0], ice[1], ice[2], ice[3]);
    (au.get('farCoverFb')!.value as Vector4).set(fb[0], fb[1], fb[2], fb[3]);
    (au.get('farLutCol')!.value as Vector4).set(lut[0], lut[1], lut[2], lut[3]);
    syncFar2DDrift();
  };

  return { MACRO_STEP_SEC, macroTexCache, MACRO_TEX_CACHE_MAX, macroRingSamplesOf, macroSigOf, hasCachedMacroTex, getOrBuildCachedMacroTex, getOrBuildCachedMacroTexAsync, macroMixAt, disposeMacro, macroBuildFields, layerU, applyCastMask, rollAxis, applyRollToUp, placeCamera, moonVec, altOf, MOON_SKY_COLOR, MOON_TERRAIN_COLOR, MOON_CLOUD_COLOR, TWILIGHT_SKY_COLOR, TWILIGHT_TERRAIN_COLOR, TWILIGHT_CLOUD_COLOR, sunAltAt, MOON_FULL, MOON_DIM, moonExposureOf, meterPhysScaleFor, CD_TO_RENDER, MOONLIT_CLOUD_CD, CITY_COLOR, STARLIGHT_SKY_COLOR, STARLIGHT_TERRAIN_COLOR, STAR_SKY_CD, STAR_TERRAIN_CD, applyCityMap, cityTimeF, updateCity, TD_GENUS, overcastGain, baseExposureFor, exposureMeter, SPOT_MIN, sunSpotGoal, exposureFor, stepSunSpot, weatherCache, cellLanesOf, weatherPlan, GPU_WEATHER_TEX_MAX, cacheGet, cachePut, syncFar2DDrift, stepGpuWeather, triggerLightningImpl, renderGroundCloudShadow, stepCustomClouds, stepUnifiedFrame, uFrame, applyFar2DState };
}
export type VolC3 = VolC2 & ReturnType<typeof runVolStage2>;
