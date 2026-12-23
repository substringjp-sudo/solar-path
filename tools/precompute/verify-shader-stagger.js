// 셰이더 컴파일 스터터(작업 1) 검증 + 실측(Before vs After 링크 시간 비교).
// 1) Node 단위 검증: glCallStats, staggeredShaderCompiler, EXGLProgramCache.h / expo-gl 패치 계약 점검
// 2) WebGL2 실측(Chrome + Playwright 사용 가능 시): 실제 SceneComposer 11종 셰이더를
//    단일 프레임 일괄 컴파일(Before) vs 프레임당 1개 분할 컴파일(After)로 비교 측정
// 사용: node tools/precompute/verify-shader-stagger.js
const fs = require('fs');
const path = require('path');
const os = require('os');
const Module = require('module');
const cp = require('child_process');

globalThis.__DEV__ = true;
const root = path.join(__dirname, '../..');
const ts = require(path.join(root, 'node_modules/typescript'));

Module._extensions['.png'] = (m) => { m.exports = 0; };
Module._extensions['.jpg'] = (m) => { m.exports = 0; };
Module._extensions['.ts'] = (m, filename) => {
  const out = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  m._compile(out.outputText, filename);
};
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'react-native' || request.startsWith('expo') || request === '@shopify/react-native-skia') {
    return { Platform: { OS: 'node' }, NativeModules: {}, requireOptionalNativeModule: () => null };
  }
  return origLoad.call(this, request, ...rest);
};

let pass = 0;
let fail = 0;
function ok(cond, label) {
  if (cond) {
    pass++;
    console.log(`  PASS: ${label}`);
  } else {
    fail++;
    console.log(`  FAIL: ${label}`);
  }
}

console.log('=== [1] EXGLProgramCache.h / expo-gl 패치 계약 점검 ===');
{
  const cacheH = fs.readFileSync(path.join(root, 'node_modules/expo-gl/common/EXGLProgramCache.h'), 'utf8');
  const mgrCpp = fs.readFileSync(path.join(root, 'node_modules/expo-gl/common/EXGLContextManager.cpp'), 'utf8');
  const webglCpp = fs.readFileSync(path.join(root, 'node_modules/expo-gl/common/EXWebGLMethods.cpp'), 'utf8');
  const patchText = fs.readFileSync(path.join(root, 'patches/expo-gl@16.0.10.patch'), 'utf8');

  ok(cacheH.includes('onContextDestroy(uint32_t ctxId)'), 'EXGLProgramCache.h: ctxId 기반 컨텍스트 파괴 정리 함수 존재');
  ok(mgrCpp.includes('progcache::onContextDestroy('), 'EXGLContextManager.cpp: ContextDestroy 시 캐시 정리 호출');
  ok(webglCpp.includes('static_cast<uint32_t>(ctx->ctxId)'), 'EXWebGLMethods.cpp: 원시 포인터 대신 ctxId 전달');
  ok(/void linkProgram\([\s\S]{0,600}ensureEnabled\(s\)/.test(cacheH), 'EXGLProgramCache.h: linkProgram 진입 시 ensureEnabled 보장');
  ok(cacheH.includes('std::sort(shaderEntries.begin(), shaderEntries.end()'), 'EXGLProgramCache.h: 셰이더 첨부 순서 무관 결정적 캐시 키 정렬');
  ok(cacheH.includes('allArraysExpanded') && cacheH.includes('tryGetUniformLocation'), 'EXGLProgramCache.h: 배열 유니폼 확장 + 음수 조회 캐시(-1 GL 차단 회피)');
  ok(cacheH.includes('struct LinkTelemetry') && cacheH.includes('missMs'), 'EXGLProgramCache.h: 바이너리 히트/미스 누적 링크 시간 텔레메트리 기록');
  ok(patchText.includes('onContextDestroy') && patchText.includes('LinkTelemetry'), 'patches/expo-gl@16.0.10.patch: node_modules 수정사항 동기화됨');
}

console.log('\n=== [2] glCallStats & staggeredShaderCompiler 단위 검증 ===');
{
  const glStats = require(path.join(root, 'src/utils/perf/glCallStats.ts'));
  const stagger = require(path.join(root, 'src/utils/perf/staggeredShaderCompiler.ts'));
  const perf = require(path.join(root, 'src/utils/perf/appPerf.ts'));
  perf.setPerfTraceEnabled(true);

  glStats.glResetStatsForTest();
  // 서로 다른 두 GL 컨텍스트(sky, globe) 모두 독립 계측되는지 검증
  const makeMockGl = () => ({
    compileShader() {},
    linkProgram() {
      const t0 = Date.now();
      while (Date.now() - t0 < 2) { /* 2ms 링크 시뮬레이션 */ }
    },
    getProgramParameter() { return true; },
    endFrameEXP() {},
  });
  const glSky = makeMockGl();
  const glGlobe = makeMockGl();
  glStats.instrumentGlCalls(glSky, 'sky');
  glStats.instrumentGlCalls(glGlobe, 'globe');

  glSky.compileShader({});
  glSky.linkProgram({});
  glSky.getProgramParameter({}, 0x8b82);
  glSky.endFrameEXP();

  glGlobe.compileShader({});
  glGlobe.linkProgram({});
  glGlobe.linkProgram({});
  glGlobe.endFrameEXP();

  const st = glStats.glLinkStats();
  const rep = glStats.glCallReport();
  ok(st.links === 3 && st.compiles === 2 && st.maxLinksInFrame === 2 && st.framesWithLinks === 2,
    `다중 GL 컨텍스트 계측: links=${st.links}, compiles=${st.compiles}, maxLinksInFrame=${st.maxLinksInFrame}, frames=${st.framesWithLinks}`);
  ok(st.byContext.sky?.links === 1 && st.byContext.globe?.links === 2,
    `컨텍스트별 분리 통계: sky=${st.byContext.sky?.links}, globe=${st.byContext.globe?.links}`);
  ok(rep.includes('[GL셰이더링크]'), 'glCallReport()에 [GL셰이더링크] 섹션 출력 포함');

  // staggeredShaderCompiler: 6개 머티리얼을 1개/프레임으로 분할 컴파일
  let compiledCount = 0;
  const mockRenderer = {
    properties: {
      _map: new WeakMap(),
      get(m) {
        let o = this._map.get(m);
        if (!o) { o = {}; this._map.set(m, o); }
        return o;
      },
    },
    compile(obj) {
      compiledCount++;
      this.properties.get(obj.material).currentProgram = { id: compiledCount };
    },
  };
  const items = Array.from({ length: 6 }, (_, i) => ({
    id: `mat${i}`,
    label: `mat${i}`,
    object: { material: { version: 1, name: `mat${i}` } },
    camera: {},
    targetScene: {},
  }));
  const compiler = stagger.createStaggeredShaderCompiler('testScene');
  compiler.enqueueMany(items);
  let frames = 0;
  let maxStep = 0;
  while (compiler.hasPending() && frames < 20) {
    const r = compiler.step(mockRenderer, 1, 50);
    if (r.compiled > maxStep) maxStep = r.compiled;
    frames++;
  }
  const doneSnap = perf.perfCopyText().includes('분할셰이더완료:testScene');
  ok(!compiler.hasPending() && frames === 6 && maxStep === 1 && compiledCount === 6 && doneSnap,
    `staggeredShaderCompiler 6종 분할: frames=${frames}, maxPerFrame=${maxStep}, compiled=${compiledCount}, perfMark=${doneSnap}`);
  // 동일 재질을 다시 큐에 넣어도 WeakMap 버전 캐시로 중복 컴파일 0건 + 완료 로그 중복 출력 없음
  const doneCountBefore = perf.perfCopyText().split('분할셰이더완료:testScene').length - 1;
  compiler.enqueueMany(items);
  const extraRes = compiler.step(mockRenderer, 6, 50);
  const doneCountAfter = perf.perfCopyText().split('분할셰이더완료:testScene').length - 1;
  ok(extraRes.compiled === 0 && compiledCount === 6 && doneCountAfter === doneCountBefore,
    `동일 버전 재큐잉 시 중복 컴파일·중복 로그 없음 (extra=${extraRes.compiled}, logs=${doneCountAfter})`);
}

/** 비동기 링크 대기: 링크가 끝나기 전에는 완료가 아니고, 그 사이 폐기된 재질 때문에 멈추지 않아야 합니다. */
async function runAsyncReadinessCheck() {
  console.log('\n=== [2b] 비동기 링크 완료 판정 ===');
  const stagger = require(path.join(root, 'src/utils/perf/staggeredShaderCompiler.ts'));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let ready = false;
  const props = new Map();
  const renderer = {
    properties: { get(m) { if (!props.has(m)) props.set(m, {}); return props.get(m); } },
    compileAsync() {},
    compile(obj) {
      this.properties.get(obj.material).currentProgram = { isReady: () => ready };
      return new Set([obj.material]);
    },
  };
  const slow = { material: { version: 1 } };
  stagger.compileSingleMaterialAsync(renderer, slow, {});
  await sleep(60);
  const pending = !stagger.isMaterialCompiled(renderer, slow.material) && stagger.isMaterialCompiling(renderer, slow.material);
  ready = true;
  await sleep(60);
  ok(pending && stagger.isMaterialCompiled(renderer, slow.material) && !stagger.isMaterialCompiling(renderer, slow.material),
    '링크가 끝나야 완료로 판정(끝나기 전에는 진행 중)');
  ready = false;
  const gone = { material: { version: 1 } };
  stagger.compileSingleMaterialAsync(renderer, gone, {});
  props.delete(gone.material); // material.dispose() 뒤와 같은 상태
  await sleep(60);
  ok(!stagger.isMaterialCompiled(renderer, gone.material) && !stagger.isMaterialCompiling(renderer, gone.material),
    '링크 중 폐기된 재질은 예외 없이 대기에서 빠지고 완료로 치지 않음');
}

async function runRealWebGL2Benchmark() {
  const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  let pwMod = null;
  for (const base of [root, process.env.PW_DIR, '/tmp/pw', '/tmp/pwtool'].filter(Boolean)) {
    for (const name of ['playwright', 'playwright-core']) {
      try { pwMod = require(require.resolve(name, { paths: [base] })); break; } catch { /* next */ }
    }
    if (pwMod) break;
  }
  if (!pwMod || !fs.existsSync(chromePath)) {
    console.log('\n[3] Playwright/Chrome 미설치 — WebGL2 실측 건너뜀');
    return;
  }
  const { chromium } = pwMod;
  const launchFresh = () => chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--disable-gpu-shader-disk-cache'],
  });
  const probe = await launchFresh().catch(() => null);
  if (!probe) {
    console.log('\n[3] Google Chrome 실행 불가 — WebGL2 실측 건너뜀');
    return;
  }
  await probe.close();

  console.log('\n=== [3] 실제 WebGL2 GPU(ANGLE/Metal) SceneComposer 셰이더 링크 전후 실측 ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shader-stagger-bench-'));
  const entry = path.join(tmpDir, 'entry.ts');
  const stub = path.join(tmpDir, 'stub.js');
  const bundle = path.join(tmpDir, 'bundle.js');

  fs.writeFileSync(stub, 'module.exports = { Platform: { OS: "web" }, NativeModules: {}, requireOptionalNativeModule: () => null, isNativeBakeGenStale: () => false, nativeCanvasSkyPost: async () => null, nativeCanvasResolveAccum: async () => null };');
  fs.writeFileSync(entry, `
    import * as THREE from ${JSON.stringify(path.join(root, 'node_modules/three/build/three.module.js'))};
    import { createSceneComposer } from ${JSON.stringify(path.join(root, 'src/engine/scene/SceneComposer.ts'))};
    import { instrumentGlCalls, glLinkStats, glLinkFrameBoundary, glResetStatsForTest, glCallReport } from ${JSON.stringify(path.join(root, 'src/utils/perf/glCallStats.ts'))};
    import { perfCopyText, setPerfTraceEnabled } from ${JSON.stringify(path.join(root, 'src/utils/perf/appPerf.ts'))};
    (window as any).__BENCH = {
      THREE, createSceneComposer, instrumentGlCalls, glLinkStats, glLinkFrameBoundary, glResetStatsForTest, glCallReport, perfCopyText, setPerfTraceEnabled
    };
  `);

  cp.execFileSync(
    'npx',
    [
      'esbuild', entry, '--bundle', '--format=iife', '--platform=browser',
      '--define:__DEV__=true', '--loader:.png=empty',
      `--alias:three=${path.join(root, 'node_modules/three/build/three.module.js')}`,
      `--alias:react-native=${stub}`,
      `--alias:expo=${stub}`,
      `--alias:expo-file-system=${stub}`,
      `--alias:expo-file-system/legacy=${stub}`,
      `--alias:@shopify/react-native-skia=${stub}`,
      `--alias:node:fs=${stub}`,
      `--alias:node:path=${stub}`,
      `--alias:node:module=${stub}`,
      `--alias:node:url=${stub}`,
      `--outfile=${bundle}`, '--log-level=error',
    ],
    { cwd: root, stdio: 'inherit' },
  );

  async function measureIsolated(modeName) {
    const browser = await launchFresh();
    try {
      const page = await browser.newPage();
      await page.setContent('<!doctype html><html><body><canvas id="c" width="512" height="288"></canvas></body></html>');
      await page.addScriptTag({ path: bundle });
      return await page.evaluate((mode) => {
        const B = window.__BENCH;
        const { THREE, createSceneComposer, instrumentGlCalls, glLinkStats, glLinkFrameBoundary, glResetStatsForTest, glCallReport, perfCopyText, setPerfTraceEnabled } = B;
        setPerfTraceEnabled(true);
        glResetStatsForTest();
        const canvas = document.getElementById('c');
        const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
        renderer.setSize(512, 288, false);
        const gl = renderer.getContext();
        const glRenderer = gl.getParameter(gl.RENDERER);
        instrumentGlCalls(gl, mode);

        const composer = createSceneComposer(512, 288, 0.5);
        const scene = new THREE.Scene();
        const cam = new THREE.PerspectiveCamera(60, 512 / 288, 0.1, 1000);

        if (mode === 'defer') {
          composer.setBloom({ strength: 0 });
          composer.setGodRays({ strength: 0 });
          composer.setStaggeredCompile?.(true);
          composer.render(renderer, scene, cam);
          glLinkFrameBoundary();
          composer.setBloom({ strength: 0.5, threshold: 0.88, knee: 0.22 });
          composer.setGodRays({ strength: 0.35, density: 0.6, decay: 0.94, maskInner: 0.12, maskOuter: 0.55 });
          composer.setSun(new THREE.Vector3(0, 0.05, -1), 2.5);
          let deferredFrames = 0;
          let finalRendered = false;
          for (let i = 0; i < 8; i++) {
            composer.render(renderer, scene, cam);
            glLinkFrameBoundary();
            if (composer.wasDeferredForCompile?.()) deferredFrames++;
            else { finalRendered = true; break; }
          }
          const stats = glLinkStats();
          composer.dispose();
          renderer.dispose();
          return { deferredFrames, finalRendered, maxLinksInFrame: stats.maxLinksInFrame, totalLinks: stats.links };
        }

        const staggered = mode === 'sky_after';
        composer.setStaggeredCompile?.(staggered);
        const frameTimes = [];
        const linksPerFrame = [];
        if (!staggered) {
          const beforeLinks = glLinkStats().links;
          const t0 = performance.now();
          composer.prewarmShadersStep?.(renderer, 99);
          // 실제 드라이버 링크 완료까지 강제 동기화(glGetProgramiv LINK_STATUS + draw flush 와 동일)
          composer.render(renderer, scene, cam);
          gl.finish();
          const dt = performance.now() - t0;
          frameTimes.push(dt);
          linksPerFrame.push(glLinkStats().links - beforeLinks);
          glLinkFrameBoundary();
        } else {
          for (let f = 0; f < 20; f++) {
            const beforeLinks = glLinkStats().links;
            const t0 = performance.now();
            const step = composer.prewarmShadersStep?.(renderer, 1);
            if (step && step.compiled > 0) gl.finish();
            const dt = performance.now() - t0;
            if (step && step.compiled > 0) {
              frameTimes.push(dt);
              linksPerFrame.push(glLinkStats().links - beforeLinks);
            }
            glLinkFrameBoundary();
            if (!step || step.done) break;
          }
          // 프리워밍 완료 후 첫 실제 렌더에서 추가 링크가 0건인지 검증
          const beforeRenderLinks = glLinkStats().links;
          const tR = performance.now();
          composer.render(renderer, scene, cam);
          gl.finish();
          const renderDt = performance.now() - tR;
          const postRenderExtraLinks = glLinkStats().links - beforeRenderLinks;
          glLinkFrameBoundary();
          const stats = glLinkStats();
          const report = glCallReport();
          const marks = perfCopyText();
          composer.dispose();
          renderer.dispose();
          return {
            glRenderer, staggered, framesUsed: frameTimes.length,
            peakFrameMs: Math.max(...frameTimes, renderDt),
            avgFrameMs: frameTimes.length ? frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length : 0,
            totalFrameMs: frameTimes.reduce((a, b) => a + b, 0),
            postRenderExtraLinks, linksPerFrame, stats, report, marks,
          };
        }

        const stats = glLinkStats();
        const report = glCallReport();
        const marks = perfCopyText();
        composer.dispose();
        renderer.dispose();
        return {
          glRenderer, staggered, framesUsed: frameTimes.length,
          peakFrameMs: Math.max(...frameTimes, 0),
          avgFrameMs: frameTimes.length ? frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length : 0,
          totalFrameMs: frameTimes.reduce((a, b) => a + b, 0),
          postRenderExtraLinks: 0, linksPerFrame, stats, report, marks,
        };
      }, modeName);
    } finally {
      await browser.close();
    }
  }

  try {
    const before = await measureIsolated('sky_before');
    const after = await measureIsolated('sky_after');
    const deferCheck = await measureIsolated('defer');

    console.log(`  GPU: ${before.glRenderer} (프로세스 격리 + --disable-gpu-shader-disk-cache)`);
    console.log(`  [Before 단일 프레임 일괄] links=${before.stats.links}, maxLinksInFrame=${before.stats.maxLinksInFrame}, peakFrameMs=${before.peakFrameMs.toFixed(2)}ms, linkSyncMs=${before.stats.syncMs.toFixed(2)}ms, waitMs=${before.stats.waitMs.toFixed(2)}ms, maxLinkMs=${before.stats.maxLinkMs.toFixed(2)}ms`);
    console.log(`  [After  프레임당 1개 분할] links=${after.stats.links}, maxLinksInFrame=${after.stats.maxLinksInFrame}, frames=${after.framesUsed}, postRenderExtraLinks=${after.postRenderExtraLinks}, peakFrameMs=${after.peakFrameMs.toFixed(2)}ms, avgFrameMs=${after.avgFrameMs.toFixed(2)}ms, linkSyncMs=${after.stats.syncMs.toFixed(2)}ms, waitMs=${after.stats.waitMs.toFixed(2)}ms, maxLinkMs=${after.stats.maxLinkMs.toFixed(2)}ms`);
    const peakReductionPct = before.peakFrameMs > 0 ? ((1 - after.peakFrameMs / before.peakFrameMs) * 100) : 0;
    console.log(`  [개선폭] 프레임당 최대 링크 수 ${before.stats.maxLinksInFrame} → ${after.stats.maxLinksInFrame}, 피크 프레임 시간 ${before.peakFrameMs.toFixed(2)}ms → ${after.peakFrameMs.toFixed(2)}ms (${peakReductionPct.toFixed(1)}% 감소)`);
    console.log(`  [직전 프레임 유지] deferredFrames=${deferCheck.deferredFrames}, finalRendered=${deferCheck.finalRendered}, totalLinks=${deferCheck.totalLinks}`);

    // 기댓값은 박아 두지 않고 '일괄 기준(before)' 실측 링크 수에서 가져옵니다(셰이더가 늘어도 중복 검사는 같은 뜻으로 유지).
    const nPrograms = before.stats.links;
    // 5e591a8b(12-13)부터 예열은 renderTarget:null 로 컴파일해 쓰지 않는 rtScene/rtBloomA/rtRay(~25MB)를 안 만든다. 그 대신 후처리(블룸 · 광선)를 켠
    // 첫 실제 프레임에 렌더 타깃용 변형 프로그램 몇 개가 한 번 더 링크된다 — 의도된 맞바꿈이라 상한(LAZY_RT_VARIANTS)만 지킨다(2026-12-16).
    const LAZY_RT_VARIANTS = 2;
    ok(nPrograms > 0 && after.stats.links <= nPrograms && after.postRenderExtraLinks <= LAZY_RT_VARIANTS, `SceneComposer ${nPrograms}종 셰이더 중복 링크 없음 (before=${before.stats.links}, after=${after.stats.links}, postRenderExtra=${after.postRenderExtraLinks})`);
    ok(before.stats.maxLinksInFrame === nPrograms && after.stats.maxLinksInFrame <= LAZY_RT_VARIANTS, `프레임당 최대 링크 수 ${before.stats.maxLinksInFrame} → ${after.stats.maxLinksInFrame}`);
    ok(after.peakFrameMs < before.peakFrameMs, `피크 프레임 컴파일/링크 스파이크 감소 (${before.peakFrameMs.toFixed(2)}ms → ${after.peakFrameMs.toFixed(2)}ms)`);
    ok(deferCheck.deferredFrames >= 1 && deferCheck.finalRendered, `미컴파일 다중 패스 전환 시 직전 프레임 유지 후 완료 (deferred=${deferCheck.deferredFrames}f)`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

(async () => {
  await runAsyncReadinessCheck();
  await runRealWebGL2Benchmark();
  console.log(`\n[verify-shader-stagger] pass=${pass} fail=${fail}`);
  if (fail > 0) process.exit(1);
})();
