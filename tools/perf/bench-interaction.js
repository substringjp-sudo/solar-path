#!/usr/bin/env node
'use strict';
/**
 * tools/perf/bench-interaction.js
 *
 * 시간 변경(Time Scrub) · 카메라 회전/줌(Camera Drag/Flick/Pinch)의
 * 프레임 드랍 원인을 기기 빌드 전에 미리 측정하는 사전 벤치마크.
 *
 * 실행:
 *   node tools/perf/bench-interaction.js
 *   node tools/perf/bench-interaction.js --json
 */
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const THREE = require('three');

const ROOT = path.resolve(__dirname, '../..');
const JSON_OUT = process.argv.includes('--json');

// ── TS 모듈 즉석 번들 로더 (esbuild 우선, 없으면 tsc) ──────────────────────
function findEsbuild() {
  for (const base of [ROOT, process.env.PW_DIR, '/tmp/pw', '/tmp/pwtool'].filter(Boolean)) {
    try {
      return require(require.resolve('esbuild', { paths: [base] }));
    } catch {}
  }
  return null;
}

const esbuild = findEsbuild();
if (!esbuild) {
  console.error('esbuild not found in repo or /tmp/pw');
  process.exit(1);
}

const tmpBundle = path.join('/tmp', `solar-path-bench-interaction-${process.pid}.cjs`);
const entryCode = `
export { tryComputeTimewarp, recordTimewarpReference, createTimewarpState, TIMEWARP_MAX_AGE_MS, TIMEWARP_MAX_ANGLE_DEG, TIMEWARP_MAX_FOV_RATIO } from './src/engine/scene/skyTimewarp.ts';
export { createVolMotionState, syncVolMotionAndAscent, recordVolRenderMs } from './src/components/SkyScene3D/skyScene3DVolMotion.ts';
export { evaluateVolDateSync } from './src/utils/time/sliderSettle.ts';
export { createResolutionGovernor, clearSkyMinScale, settlePromoteScale } from './src/utils/perf/volumetricGovernor.ts';
export { computeSkyAtmosphereMeans, computeMoonGroundLighting } from './src/engine/scene/SkyScene3DHelpers.ts';
export { makeAtmosphereParams, beamAtAltitude, groundLighting } from './src/utils/weather/atmosphere.ts';
export { sunPosition } from './src/utils/astronomy/solarPosition.ts';
export { getMoonPositionPrecise } from './src/utils/astronomy/moonPosition.ts';
export { sunVisibility } from './src/utils/weather/sunVisibility.ts';
export { buildFarCoverGrids, buildFarSunMap } from './src/engine/volumetric/farSun.ts';
export { buildMacroCoverOnly, samplesFromRing } from './src/utils/weather/macroField.ts';
export { getInterpolatedWeather } from './src/utils/weather/weather.ts';
export { buildLiveScene } from './src/engine/volumetric/liveScene.ts';
export { effectiveVolSceneKey } from './src/engine/volumetric/sceneKey.ts';
`;

async function loadMod() {
await esbuild.build({
  stdin: { contents: entryCode, resolveDir: ROOT, loader: 'ts' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: tmpBundle,
  external: ['react-native', 'expo-*', '@react-native-*'],
  define: { __DEV__: 'false' },
  logLevel: 'silent',
  plugins: [{
    name: 'stub-rn-and-native',
    setup(build) {
      build.onResolve({ filter: /^three$/ }, () => ({ path: require.resolve('three', { paths: [ROOT] }), external: true }));
      build.onResolve({ filter: /^react-native$/ }, () => ({ path: 'rn-stub', namespace: 'stub' }));
      build.onResolve({ filter: /modules\/native-bake/ }, () => ({ path: 'native-bake-stub', namespace: 'stub' }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
        if (args.path === 'rn-stub') {
          return { contents: 'module.exports = { Platform: { OS: "android" }, PixelRatio: { get: () => 2 } };' };
        }
        return {
          contents: `module.exports = {
            hasNativeFarSunMap: () => false,
            nativeFarSunMapSync: () => null,
            nativeFarSunMapAsync: async () => null,
            nativeBarnesMacroSync: () => null,
            nativeBarnesMacroAsync: async () => null,
            cancelNativeBake: () => {},
            isNativeBakeGenStale: () => false,
            nextNativeBakeGen: () => 1,
          };`,
        };
      });
    },
  }],
});

const loaded = require(tmpBundle);
try { fs.unlinkSync(tmpBundle); } catch {}
return loaded;
}
let mod;

// ── 통계 유틸 ────────────────────────────────────────────────────────────────
function stats(arr) {
  if (!arr.length) return { count: 0, mean: 0, p50: 0, p95: 0, max: 0, sum: 0 };
  const s = [...arr].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  const pick = (q) => s[Math.min(s.length - 1, Math.floor(s.length * q))];
  return {
    count: s.length,
    mean: +(sum / s.length).toFixed(3),
    p50: +pick(0.5).toFixed(3),
    p95: +pick(0.95).toFixed(3),
    max: +s[s.length - 1].toFixed(3),
    sum: +sum.toFixed(2),
  };
}

// ── 현실적인 24시간 서울 예보 + 12방위×3거리 매크로 고리 생성 ──────────────
function makeSyntheticPathData(baseDateMs) {
  const distances = [30, 120, 260];
  const azOffsets = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
  const pts = [{ distance: 0, azimuthOffset: 0 }];
  for (const d of distances) for (const a of azOffsets) pts.push({ distance: d, azimuthOffset: a });

  const hourlyTimes = [];
  for (let h = 0; h < 25; h++) {
    hourlyTimes.push(new Date(baseDateMs + h * 3600000).toISOString().slice(0, 16));
  }

  return pts.map((p, idx) => {
    const phase = idx * 0.37;
    const hourly = {
      time: hourlyTimes,
      cloud_cover: hourlyTimes.map((_, h) => Math.round(45 + 35 * Math.sin(h * 0.35 + phase))),
      cloud_cover_low: hourlyTimes.map((_, h) => Math.round(30 + 25 * Math.sin(h * 0.3 + phase))),
      cloud_cover_mid: hourlyTimes.map((_, h) => Math.round(25 + 20 * Math.cos(h * 0.28 + phase))),
      cloud_cover_high: hourlyTimes.map((_, h) => Math.round(20 + 20 * Math.sin(h * 0.22 + phase))),
      temperature_2m: hourlyTimes.map((_, h) => 16 + 6 * Math.sin((h - 8) * Math.PI / 12)),
      relative_humidity_2m: hourlyTimes.map((_, h) => 55 + 15 * Math.cos((h - 8) * Math.PI / 12)),
      dew_point_2m: hourlyTimes.map(() => 9),
      surface_pressure: hourlyTimes.map(() => 1013),
      wind_speed_10m: hourlyTimes.map(() => 14),
      wind_direction_10m: hourlyTimes.map(() => 260),
      wind_speed_80m: hourlyTimes.map(() => 22),
      wind_direction_80m: hourlyTimes.map(() => 265),
      wind_speed_120m: hourlyTimes.map(() => 28),
      wind_direction_120m: hourlyTimes.map(() => 270),
      visibility: hourlyTimes.map(() => 18000),
      precipitation: hourlyTimes.map(() => 0),
      weather_code: hourlyTimes.map(() => 2),
    };
    return {
      distance: p.distance,
      azimuthOffset: p.azimuthOffset,
      lat: 37.5665 + (p.distance / 111) * Math.cos((p.azimuthOffset * Math.PI) / 180),
      lon: 126.978 + (p.distance / 88) * Math.sin((p.azimuthOffset * Math.PI) / 180),
      hourly,
    };
  });
}

// ── 시나리오 A: 시간 변경(Time Scrub) 120프레임 측정 ─────────────────────────
function benchTimeScrub() {
  const lat = 37.5665, lon = 126.978, elevM = 45;
  // 서울 일몰 구간(15:00 ~ 20:00 KST = 06:00 ~ 11:00 UTC)을 120프레임(2초 @ 60fps) 동안 스크럽
  const dayStartMs = Date.UTC(2026, 9, 15, 0, 0, 0);
  const scrubStartMs = Date.UTC(2026, 9, 15, 6, 0, 0);
  const scrubSpanMs = 5 * 3600000; // 5시간 (해 고도 ~25° → -15° 통과)
  const frames = 120;
  const pathData = makeSyntheticPathData(dayStartMs);
  const atm = mod.makeAtmosphereParams({
    visibilityM: 18000, humidityPct: 60, aod550: 0.14, observerElevM: elevM, latitude: lat, dayOfYear: 288,
  });

  // 실제 skyScene3DGlLoop.tsx + skyScene3DGlVolStep.tsx + volumetricSceneScene.ts 조건을 그대로 반영
  const updLoopSrc = fs.readFileSync(path.join(ROOT, 'src/components/SkyScene3D/skyScene3DGlLoop.tsx'), 'utf8');
  const volSceneSrc = fs.readFileSync(path.join(ROOT, 'src/engine/volumetric/volumetricSceneScene.ts'), 'utf8');
  const volStepSrc = fs.readFileSync(path.join(ROOT, 'src/components/SkyScene3D/skyScene3DGlVolStep.tsx'), 'utf8');

  // 정적 코드 패턴 확인: 실제 현재 코드에서 어떤 쓰로틀이 켜져 있는지 그대로 따라감
  const setDateDefersFarSun = /if\s*\(\s*opt\.farSun\s*&&\s*vst\.lastInput\s*\)\s*\{\s*if\s*\(\s*vst\.isInteracting\s*\)/.test(volSceneSrc)
    || /setDate[\s\S]{0,1800}vst\.isInteracting[\s\S]{0,180}farSunDirtyWhileInteracting/.test(volSceneSrc);
  const updThrottledOnSlide = /isSlidingRef\.current\s*&&\s*\([\s\S]{0,200}lastUpdateScene/.test(updLoopSrc);
  const dateThrottledOnSlide = /setDate[\s\S]{0,120}lastVolDateWallMs/.test(volStepSrc) || /SLIDE_DATE_INTERVAL_MS/.test(volStepSrc);

  let lastSkyMeanAlt = -999, lastSkyMeanAz = -999;
  let moonCache = null;
  let lastContMin = -1, lastContWall = -1e9;
  let lastUpdWall = -1e9;
  let lastDateWall = -1e9;
  let lastFarKey = '';
  let farCoverCache = null;
  let farSunTex = null;
  let lastBucketKey = '';

  const updateSceneMs = [];
  const contBuildMs = [];
  const farSunMs = [];
  const totalCpuMs = [];
  let updateSceneCalls = 0;
  let skyMeanCalls = 0;
  let contCalls = 0;
  let farSunCalls = 0;
  let farCoverRebuilds = 0;
  let bucketCrossings = 0;

  for (let f = 0; f < frames; f++) {
    const nowWall = f * 16.67;
    const tMs = scrubStartMs + (scrubSpanMs * f) / (frames - 1);
    const frameDate = new Date(tMs);
    let frameCpu = 0;

    // 1. updateScene(frameDate) — 현재 skyScene3DGlLoop.tsx 는 isSliding 시 매 프레임 호출
    const runUpdateScene = !updThrottledOnSlide || (nowWall - lastUpdWall >= 45);
    if (runUpdateScene) {
      lastUpdWall = nowWall;
      updateSceneCalls++;
      const t0 = performance.now();
      const sp = mod.sunPosition(frameDate, lat, lon);
      const sunAlt = (sp.altitude * 180) / Math.PI;
      const sunAz = (sp.azimuth * 180) / Math.PI + 180;
      if (Math.abs(sunAlt - lastSkyMeanAlt) > 0.04 || Math.abs(sunAz - lastSkyMeanAz) > 0.04) {
        lastSkyMeanAlt = sunAlt;
        lastSkyMeanAz = sunAz;
        skyMeanCalls++;
        mod.computeSkyAtmosphereMeans(sunAlt, sunAz, atm);
      }
      const mp = mod.getMoonPositionPrecise(frameDate, lat, lon, elevM);
      const mAlt = (mp.altitude * 180) / Math.PI;
      const mAz = (mp.azimuth * 180) / Math.PI + 180;
      const mLit = mod.computeMoonGroundLighting({
        sunAltDeg: sunAlt, mAltDeg: mAlt, mAzDeg: mAz, seaDipDeg: 0.1,
        moonFraction: 0.65, overcast: 0.4, atmosphere: atm, cache: moonCache,
      });
      moonCache = mLit.nextCache;
      const beam = mod.beamAtAltitude(sunAlt, 0, atm);
      mod.groundLighting(sunAlt, { r: 0.1, g: 0.15, b: 0.25 }, beam, 0.7, 0.8);
      mod.sunVisibility(sunAlt, elevM, { aod: 0.14, alpha: 1.3, g: 0.64, omega: 0.95 });
      const dt = performance.now() - t0;
      updateSceneMs.push(dt);
      frameCpu += dt;
    }

    // 2. 버킷 교차 확인
    const vBucketMs = Math.floor(tMs / 3600000) * 3600000 + 1800000;
    const bKey = String(vBucketMs);
    if (bKey !== lastBucketKey) {
      lastBucketKey = bKey;
      bucketCrossings++;
    }

    // 3. updateContinuousScene (250ms 쓰로틀)
    const curMin = Math.floor(tMs / 60000);
    let lastBuilt = null;
    if (curMin !== lastContMin && nowWall - lastContWall >= 250) {
      lastContMin = curMin;
      lastContWall = nowWall;
      contCalls++;
      const t0 = performance.now();
      const wx = mod.getInterpolatedWeather(pathData, frameDate);
      lastBuilt = mod.buildLiveScene({
        lat, lon, heightM: elevM, date: frameDate, pathData,
        obs: wx[0] ?? null, interpolatedWeather: wx,
        az: 250, el: 12, fov: 60, altitudeM: 2,
        metar: null, metars: [], cloudSpeed: 1, cloudLife: 1, fill: true,
      });
      const dt = performance.now() - t0;
      contBuildMs.push(dt);
      frameCpu += dt;
    }

    // 4. vol.setDate → applyFarSun (해 < 12° 구간에서 동기 실행 여부)
    const runDate = !dateThrottledOnSlide || (nowWall - lastDateWall >= 45);
    if (runDate) {
      lastDateWall = nowWall;
      const sp = mod.sunPosition(frameDate, lat, lon);
      const sunAlt = (sp.altitude * 180) / Math.PI;
      const sunAz = (sp.azimuth * 180) / Math.PI + 180;
      if (!setDateDefersFarSun && sunAlt < 12) {
        const azQ = Math.round(sunAz / 3);
        const altQ = Math.round(sunAlt / 1.5);
        const fKey = `${azQ}|${altQ}|${bKey}`;
        if (fKey !== lastFarKey) {
          lastFarKey = fKey;
          farSunCalls++;
          const wx = mod.getInterpolatedWeather(pathData, frameDate);
          const built = lastBuilt ?? mod.buildLiveScene({
            lat, lon, heightM: elevM, date: frameDate, pathData,
            obs: wx[0] ?? null, interpolatedWeather: wx,
            az: 250, el: 12, fov: 60, altitudeM: 2,
            metar: null, metars: [], cloudSpeed: 1, cloudLife: 1, fill: true,
          });
          if (built.input.macro) {
            const t0 = performance.now();
            const obsCover = { low: 0.4, mid: 0.3, high: 0.2 };
            if (!farCoverCache || farCoverCache.bKey !== bKey) {
              farCoverRebuilds++;
              farCoverCache = { bKey, grids: mod.buildFarCoverGrids(built.input.macro, obsCover, 300, 420, 40) };
            }
            const map = mod.buildFarSunMap(
              { ring: built.input.macro, bands: { low: [0.8, 2.5], mid: [2.5, 6], high: [7, 11] }, sunAzDeg: sunAz, sunAltDeg: sunAlt, obsCover },
              24, 300, 12, 420, 12, farCoverCache.grids, farSunTex,
            );
            farSunTex = map.tex;
            const dt = performance.now() - t0;
            farSunMs.push(dt);
            frameCpu += dt;
          }
        }
      }
    }

    totalCpuMs.push(frameCpu);
  }

  return {
    frames,
    flags: { updThrottledOnSlide, setDateDefersFarSun, dateThrottledOnSlide },
    counts: { updateSceneCalls, skyMeanCalls, contCalls, farSunCalls, farCoverRebuilds, bucketCrossings },
    updateSceneMs: stats(updateSceneMs),
    contBuildMs: stats(contBuildMs),
    farSunMs: stats(farSunMs),
    totalCpuMs: stats(totalCpuMs),
  };
}

// ── 시나리오 B: 카메라 회전/플릭/줌 + 손 뗀 뒤 정착 측정 ───────────────────
function benchCameraGesture(name, frames, stepFn, opts = {}) {
  const cam = new THREE.PerspectiveCamera(60, 390 / 844, 1, 1e6);
  const tw = mod.createTimewarpState();
  const vm = mod.createVolMotionState();
  const gov = mod.createResolutionGovernor({ maxScale: 0.5, minScale: 0.25 });

  let az = 180, el = 14, fov = 60;
  let lastSync = { targetMs: Date.UTC(2026, 9, 15, 6, 0, 0), wallMs: 0 };
  let driftAnchor = { sceneMs: lastSync.targetMs, wallMs: 0 };
  const isLiveClock = opts.isLiveClock ?? true;

  let curRes = 0.5;
  let volRenders = 0;
  let timewarpHits = 0;
  let liveDriftInterrupts = 0;
  let resChanges = 0;
  const mockVol = {
    resolutionScale: () => curRes,
    setResolutionScale: (s) => { if (Math.abs(s - curRes) > 1e-4) { curRes = s; resChanges++; } },
    setCamMotion: () => {},
  };

  // 초기 기준 프레임
  cam.fov = fov;
  cam.updateProjectionMatrix();
  cam.lookAt(0, 0, -100);
  cam.updateMatrixWorld();
  mod.recordTimewarpReference(tw, cam, { nowMs: 0, az, el, fov, altM: 2, eyeKey: 'k', volKey: 'v' });

  const twEvalMs = [];
  const simVolRenderMs = opts.simVolRenderMs ?? 19; // Adreno 840 실측 ~19ms/vol frame
  const simTerrainMrtMs = opts.simTerrainMrtMs ?? 6;
  const simWarpComposerMs = 4; // Timewarp 프레임 합성 비용
  const estFrameMs = [];

  for (let f = 1; f <= frames; f++) {
    const nowMs = f * 16.67;
    const step = stepFn(f, az, el, fov);
    az = step.az; el = step.el; fov = step.fov;
    const isInteracting = step.isInteracting;

    const azR = (az * Math.PI) / 180, elR = (el * Math.PI) / 180;
    cam.fov = fov;
    cam.updateProjectionMatrix();
    cam.lookAt(100 * Math.cos(elR) * Math.sin(azR), 100 * Math.sin(elR), -100 * Math.cos(elR) * Math.cos(azR));
    cam.updateMatrixWorld();

    const syncDec = mod.evaluateVolDateSync({
      targetMs: lastSync.targetMs,
      overrideActive: false,
      renderedMs: lastSync.targetMs + nowMs,
      nowWall: nowMs,
      lastSync,
      driftAnchor,
      volPending: false,
      isInteracting,
      volSettleRemaining: 0,
      isLiveClock,
    });
    lastSync = syncDec.nextLastSync;
    driftAnchor = syncDec.nextAnchor;
    if (isInteracting && syncDec.shouldCallSetDate) liveDriftInterrupts++;

    const canWarp = !syncDec.shouldCallSetDate;
    const t0 = performance.now();
    const warpH = mod.tryComputeTimewarp(tw, cam, {
      nowMs, az, el, fov, altM: 2, eyeKey: 'k', volKey: 'v',
      isInteracting, motion: vm.motion, canWarp,
    });
    twEvalMs.push(performance.now() - t0);

    if (warpH) {
      timewarpHits++;
      estFrameMs.push(simWarpComposerMs);
    } else {
      volRenders++;
      mod.syncVolMotionAndAscent(mockVol, vm, {
        az, el, fov, dtSec: 1 / 60, isAscending: false, isLowSpec: false,
        userMaxRes: 0.5, isInteracting, isSettled: true, autoRes: true, cloudCover: 0.5, gov,
      });
      mod.recordVolRenderMs(vm, simVolRenderMs, false);
      mod.recordTimewarpReference(tw, cam, { nowMs, az, el, fov, altM: 2, eyeKey: 'k', volKey: 'v' });
      estFrameMs.push(simVolRenderMs + simTerrainMrtMs + simWarpComposerMs);
    }
  }

  const totalEst = estFrameMs.reduce((a, b) => a + b, 0);
  const avgFrameMs = totalEst / frames;
  const estFps = Math.min(60, 1000 / Math.max(16.67, avgFrameMs));

  return {
    name,
    frames,
    timewarpHits,
    volRenders,
    hitRatePct: +((timewarpHits / frames) * 100).toFixed(1),
    liveDriftInterrupts,
    resChanges,
    estAvgFrameMs: +avgFrameMs.toFixed(2),
    estFps: +estFps.toFixed(1),
    twEvalMs: stats(twEvalMs),
  };
}

function runAll() {
  const timeScrub = benchTimeScrub();
  const camSlow = benchCameraGesture('slow_drag_1.5deg', 120, (f, az, el, fov) => ({
    az: (az + 1.5) % 360, el, fov, isInteracting: true,
  }));
  const camNormal = benchCameraGesture('normal_swipe_3.2deg', 120, (f, az, el, fov) => ({
    az: (az + 3.2) % 360, el, fov, isInteracting: true,
  }));
  const camFlick = benchCameraGesture('fast_flick_6.0deg', 120, (f, az, el, fov) => ({
    az: (az + 6.0) % 360, el, fov, isInteracting: true,
  }));
  const camPinch = benchCameraGesture('pinch_zoom', 60, (f, az, el, fov) => ({
    az, el, fov: Math.max(25, 60 - f * 0.55), isInteracting: true,
  }));
  const camSettle = benchCameraGesture('drag_then_release', 90, (f, az, el, fov) => ({
    az: f <= 60 ? (az + 3.2) % 360 : az, el, fov, isInteracting: f <= 60,
  }));

  const report = {
    timewarpConfig: {
      maxAgeMs: mod.TIMEWARP_MAX_AGE_MS,
      maxAngleDeg: mod.TIMEWARP_MAX_ANGLE_DEG,
      maxFovRatio: mod.TIMEWARP_MAX_FOV_RATIO,
    },
    timeScrub,
    camera: [camSlow, camNormal, camFlick, camPinch, camSettle],
  };

  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log('=== [1] 시간 변경 (Time Scrub 120프레임 / 5시간 일몰 통과) ===');
  console.log('  옵션 상태:', JSON.stringify(timeScrub.flags));
  console.log('  호출 횟수:', JSON.stringify(timeScrub.counts));
  console.log(`  updateScene CPU : mean=${timeScrub.updateSceneMs.mean}ms p95=${timeScrub.updateSceneMs.p95}ms max=${timeScrub.updateSceneMs.max}ms sum=${timeScrub.updateSceneMs.sum}ms`);
  console.log(`  contBuild CPU   : mean=${timeScrub.contBuildMs.mean}ms p95=${timeScrub.contBuildMs.p95}ms max=${timeScrub.contBuildMs.max}ms sum=${timeScrub.contBuildMs.sum}ms`);
  console.log(`  farSun 동기 CPU : mean=${timeScrub.farSunMs.mean}ms p95=${timeScrub.farSunMs.p95}ms max=${timeScrub.farSunMs.max}ms sum=${timeScrub.farSunMs.sum}ms (calls=${timeScrub.counts.farSunCalls}, gridRebuilds=${timeScrub.counts.farCoverRebuilds})`);
  console.log(`  프레임 합계 CPU : mean=${timeScrub.totalCpuMs.mean}ms p95=${timeScrub.totalCpuMs.p95}ms max=${timeScrub.totalCpuMs.max}ms sum=${timeScrub.totalCpuMs.sum}ms`);

  console.log('\n=== [2] 카메라 회전/줌 (Timewarp 적중률 & 추정 프레임 비용) ===');
  console.log(`  Timewarp 설정: maxAge=${report.timewarpConfig.maxAgeMs}ms, maxAngle=${report.timewarpConfig.maxAngleDeg}°, maxFovRatio=${report.timewarpConfig.maxFovRatio}`);
  for (const c of report.camera) {
    console.log(
      `  ${c.name.padEnd(20)} | warp=${String(c.timewarpHits).padStart(3)}/${c.frames} (${String(c.hitRatePct).padStart(5)}%) | volRender=${String(c.volRenders).padStart(3)} | driftCut=${c.liveDriftInterrupts} | estAvg=${c.estAvgFrameMs}ms (~${c.estFps}fps)`,
    );
  }
}

(async () => {
  mod = await loadMod();
  runAll();
})().catch((e) => { console.error(e); process.exit(1); });
