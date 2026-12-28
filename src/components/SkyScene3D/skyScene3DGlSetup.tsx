/**
 * skyScene3DGlSetup.tsx — SkyScene3D onContextCreate 의 한 덩어리: GL 문맥 · 장면 · 카메라 · 지형 · 건물 · 바다 · 해달 별 · 합성기 만들기.
 *
 * skyScene3DContext.tsx 의 onContextCreate 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 앞 단계의 이름은 인자 `k` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다(렌더 루프 변수 let 은 `gst` 상자 속성). GL 그림 시험: tools/audit/golden-sky-gl.js.
 */
import { perfMark } from '../../utils/perf/appPerf';
import { instrumentGlCalls } from '../../utils/perf/glCallStats';
import { createStaggeredShaderCompiler } from '../../utils/perf/staggeredShaderCompiler';
import { initWebglCapabilities } from '../../utils/perf/webglCapabilities';
import { PixelRatio, Platform } from 'react-native';
import { Renderer } from 'expo-three';
import * as THREE from 'three';
import { createTerrainBands, createGroundPlane } from '../../engine';
import { createSun } from '../../engine';
import { createMoonGroup, setMoonSurfaceTexture } from '../../engine';
import { attachMoonSurfaceTexture } from './loadMoonTexture';
import { createWaterMask2DTexture } from '../../utils/terrain/waterMask';
import { clearDemCache } from '../../utils/terrain/demTiles';
import { createTerrainField, FAR_FIELD_FAR_M, FAR_FIELD_RINGS, FIELD_RINGS } from '../../engine';
import { createFarHorizonField } from '../../engine';
import { createBuildingField } from '../../engine';
import { cancelNativeBake } from '../../../modules/native-bake';
import { createSeaPlane } from '../../engine';
import { createStarField } from '../../engine';
import { createMilkyWayBand } from '../../engine';
import { createCelestialPathsGroup } from '../../engine';
import { createSceneComposer, assignLayer, DEFAULT_SOFT_SCALE, LAYER_MID, LAYER_FRONT, LAYER_CELESTIAL, LAYER_TERRAIN_DIST, LAYER_TERRAIN_LIT } from '../../engine';
import { attachPrecipitationField, attachToyboxField, type GK0, type GlState } from './skyScene3DGlShared';

export function glStage0(k: GK0) {
  const { gl, glRef, animFrameRef, isLoopRunningRef, rendererRef, demPatchRef, demMaskPatchRef, demLoadedKeyRef, demLoadingKeyRef, farHorizonFieldRef, farHorizonKeyRef, urbanLoadedKeyRef, buildingLoadedKeyRef, buildingRetryCountRef, cloudShadowTexRef, cloudShadowKeyRef, prewarmCancelRef, prewarmedDayKeyRef, clearVolBakeDebounce, volBuildSeqRef, volRef, volBusyRef, volFailedRef, volHasSceneRef, volPendingRef, volKeyRef, volQualityRef, volSizeRef, volViewRef, lastAppliedTuningRef, lastCityLightValRef, lastVolCityLightRef, layoutSizeRef, glScaleRef, syncGlDrawingBufferSize, bufSizeRef, sceneRef, fovRef, cameraRef, groundRef, terrainFieldRef, buildingFieldRef, setBuildingSyncTick, seaPlaneRef, compassGroupRef, simRef, terrainBandsRef, locationRef, waterMaskHandleRef, waterTexRef, sunRef, moonRef, milkyWayRef, starFieldRef, pixelRatioRef, sceneWidthRef, celestialPathsRef, composerRef, updateScene } = k;
  const gst = {} as GlState;

    perfMark('GL:컨텍스트 받음');
    instrumentGlCalls(gl, 'sky');
    // GL 컨텍스트를 **다시** 받는 경우(앱을 내렸다 올렸을 때, SurfaceTexture 재생성 등):
    // 1) 이전 컨텍스트 루프를 즉시 중단하고
    // 2) 옛 렌더러에 묶여 있던 DEM 패치(demPatchRef)·볼륨 하늘(volRef)·구름 그림자·튜닝 캐시를 모두 비워
    //    새 GL 컨텍스트에서 높이장과 볼륨 하늘이 정상 재생성되게 합니다.
    //    (demPatchRef 나 volRef 가 남으면 loadDemForRef 가 blockCovers 조기 반환으로 새 terrainField 에 패치를
    //     안 꽂아 평면 원반만 남고, volRef 는 죽은 컨텍스트의 텍스처를 반환해 하늘이 검게 됩니다.)
    if (glRef.current && (glRef.current as any).__contextLostRef) {
      (glRef.current as any).__contextLostRef(true);
    }
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = 0;
    }
    isLoopRunningRef.current = false;
    if (rendererRef.current) clearDemCache(rendererRef.current);
    demPatchRef.current = null;
    demMaskPatchRef.current = null;
    demLoadedKeyRef.current = null;
    demLoadingKeyRef.current = null;
    farHorizonKeyRef.current = null;
    urbanLoadedKeyRef.current = null;
    buildingLoadedKeyRef.current = null;
    buildingRetryCountRef.current = 0;
    cloudShadowTexRef.current = null;
    cloudShadowKeyRef.current = '';
    prewarmCancelRef.current?.();
    prewarmedDayKeyRef.current = '';
    clearVolBakeDebounce();
    ++volBuildSeqRef.current;
    cancelNativeBake(['weather', 'wave', 'canvas', 'buildings', 'dem', 'urban']);
    volRef.current = null;
    volBusyRef.current = false;
    volFailedRef.current = null;
    volHasSceneRef.current = false;
    volPendingRef.current = false;
    volKeyRef.current = '';
    volQualityRef.current = '';
    volSizeRef.current = '';
    volViewRef.current = '';
    lastAppliedTuningRef.current = null;
    lastCityLightValRef.current = -1;
    lastVolCityLightRef.current = -1;
    glRef.current = gl;
    const glCaps = initWebglCapabilities(gl as unknown as WebGL2RenderingContext);
    if (Platform.OS === 'web') {
      type ForescapeCanvas = HTMLCanvasElement & {
        __forescapeContextLostHooked?: boolean;
        __forescapeOnContextLost?: () => void;
        __forescapeOnContextRestored?: () => void;
        __forescapeRecoveryTimes?: number[];
      };
      const canvas = (gl as unknown as { canvas?: ForescapeCanvas }).canvas;
      if (canvas) {
        const nowRec = Date.now();
        const times = (canvas.__forescapeRecoveryTimes ?? []).filter((t) => nowRec - t < 20_000);
        times.push(nowRec);
        canvas.__forescapeRecoveryTimes = times;
        if (times.length > 2) {
          // 20초 내 3회 이상 컨텍스트 재생성 시 무한 GPU 크래시 루프(및 Chromium WebGL 영구 차단)를 막습니다.
          console.error('[ForeScape WebGL] 반복 컨텍스트 손실 감지 — 추가 재시도를 중단합니다.');
          gst.contextLost = true;
        }
        canvas.__forescapeOnContextLost = () => { gst.contextLost = true; };
        canvas.__forescapeOnContextRestored = () => { gst.contextLost = false; };
        if (!canvas.__forescapeContextLostHooked) {
          canvas.__forescapeContextLostHooked = true;
          canvas.addEventListener('webglcontextlost', (e: Event) => {
            e.preventDefault();
            console.error(`[ForeScape WebGL Diag:contextlost] t=${Math.round(performance.now())}ms`);
            canvas.__forescapeOnContextLost?.();
          }, false);
          canvas.addEventListener('webglcontextrestored', () => {
            canvas.__forescapeOnContextRestored?.();
          }, false);
        }
      }
    }
    const probeWebglCompile = (glCtx: WebGLRenderingContext, glsl3 = false): boolean => {
      try {
        const vs = glCtx.createShader(glCtx.VERTEX_SHADER);
        const fs = glCtx.createShader(glCtx.FRAGMENT_SHADER);
        const pr = glCtx.createProgram();
        if (!vs || !fs || !pr) return false;
        const vCode = glsl3
          ? '#version 300 es\nvoid main(){gl_Position=vec4(0.0,0.0,0.0,1.0);}'
          : 'void main(){gl_Position=vec4(0.0,0.0,0.0,1.0);}';
        const fCode = glsl3
          ? '#version 300 es\nprecision mediump float;out vec4 o;void main(){o=vec4(1.0);}'
          : 'precision mediump float;void main(){gl_FragColor=vec4(1.0);}';
        glCtx.shaderSource(vs, vCode);
        glCtx.compileShader(vs);
        glCtx.shaderSource(fs, fCode);
        glCtx.compileShader(fs);
        glCtx.attachShader(pr, vs);
        glCtx.attachShader(pr, fs);
        glCtx.linkProgram(pr);
        const ok = Boolean(glCtx.getProgramParameter(pr, glCtx.LINK_STATUS));
        glCtx.deleteProgram(pr);
        glCtx.deleteShader(vs);
        glCtx.deleteShader(fs);
        return ok;
      } catch {
        return false;
      }
    };
    let trivialShaderOk = true;
    let trivialGlsl3Ok = true;
    if (Platform.OS === 'web' && !gst.contextLost) {
      const gl2 = gl as unknown as WebGLRenderingContext;
      trivialShaderOk = probeWebglCompile(gl2, false);
      trivialGlsl3Ok = probeWebglCompile(gl2, true);
    }
    if (layoutSizeRef.current.w > 0 && gl.drawingBufferWidth > 0) glScaleRef.current = gl.drawingBufferWidth / layoutSizeRef.current.w;
    else if (layoutSizeRef.current.h > 0 && gl.drawingBufferHeight > 0) glScaleRef.current = gl.drawingBufferHeight / layoutSizeRef.current.h;
    else glScaleRef.current = PixelRatio.get() || 1;
    if (Platform.OS === 'web') glScaleRef.current = Math.min(glCaps.isSoftwareRenderer ? 1.0 : 1.5, glScaleRef.current);
    syncGlDrawingBufferSize(gl);

    const shaderSrcMap = Platform.OS === 'web' ? new WeakMap<WebGLShader, string>() : null;
    if (Platform.OS === 'web' && shaderSrcMap) {
      const gl2 = gl as unknown as WebGLRenderingContext;
      const origShaderSource = gl2.shaderSource.bind(gl2);
      gl2.shaderSource = (shader: WebGLShader, source: string) => {
        shaderSrcMap.set(shader, source);
        return origShaderSource(shader, source);
      };
    }
    const renderer = new Renderer({ gl });
    // 웹: 화면 출력도 렌더 타깃과 같은 선형 색공간 — 다르면 three 가 같은 재질을 두 번 컴파일합니다(미리 컴파일이 헛돌고 첫 장면에서 동기 링크).
    // 자체 셰이더는 영향 없고 내장 재질(방위 링 등)만 폰(축소 캔버스=선형)과 같아집니다. 네이티브는 postprocessing 이 이 값을 읽어 그대로 둡니다.
    if (Platform.OS === 'web') renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    // 네이티브(expo-gl)에서는 링크 직후 동기 블로킹을 피하기 위해 끄고, 웹에서는 WebGL2 셰이더 컴파일/링크 오류를 콘솔에 노출합니다.
    renderer.debug.checkShaderErrors = Platform.OS === 'web';
    let webShaderErrCount = 0;
    if (Platform.OS === 'web') {
      renderer.debug.onShaderError = (
        glCtx: WebGLRenderingContext,
        program: WebGLProgram,
        glVertexShader: WebGLShader,
        glFragmentShader: WebGLShader,
      ) => {
        webShaderErrCount++;
        if (webShaderErrCount > 6) return;
        const errCode = glCtx.getError();
        const lost = glCtx.isContextLost();
        const vOk = glCtx.getShaderParameter(glVertexShader, glCtx.COMPILE_STATUS);
        const fOk = glCtx.getShaderParameter(glFragmentShader, glCtx.COMPILE_STATUS);
        const probeNow = webShaderErrCount === 1 ? probeWebglCompile(glCtx, false) : undefined;
        const programLog = glCtx.getProgramInfoLog(program)?.trim() || '(empty)';
        const vertLog = glCtx.getShaderInfoLog(glVertexShader)?.trim() || '(empty)';
        const fragLog = glCtx.getShaderInfoLog(glFragmentShader)?.trim() || '(empty)';
        const vSrc = shaderSrcMap?.get(glVertexShader) ?? glCtx.getShaderSource(glVertexShader) ?? '';
        const fSrc = shaderSrcMap?.get(glFragmentShader) ?? glCtx.getShaderSource(glFragmentShader) ?? '';
        const vLines = vSrc ? vSrc.split('\n').length : 0;
        const fLines = fSrc ? fSrc.split('\n').length : 0;
        const defs = fSrc
          .split('\n')
          .filter((l) => l.startsWith('#define TERRAIN_') || l.startsWith('#define SEA_') || l.startsWith('#define WEB_'))
          .slice(0, 4)
          .join(', ');
        const tag = (fSrc.match(/void\s+main\s*\([\s\S]{0,120}/)?.[0] ?? '').replace(/\s+/g, ' ').slice(0, 80);
        console.error(
          `[ForeScape WebGL ShaderError #${webShaderErrCount}] t=${Math.round(performance.now())}ms err=${errCode} lost=${lost} trivial1=${trivialShaderOk} trivial3=${trivialGlsl3Ok}${probeNow !== undefined ? ` probeNow=${probeNow}` : ''} vOk=${vOk} fOk=${fOk} lines=${vLines}/${fLines}${defs ? ` [${defs}]` : ''} renderer="${glCaps.unmaskedRenderer}"\n` +
          `  fragMain: ${tag}\n  programLog: ${programLog}\n  vertLog: ${vertLog}\n  fragLog: ${fragLog}`,
        );
      };
    }
    renderer.setSize(gl.drawingBufferWidth, gl.drawingBufferHeight);
    if (Platform.OS === 'web') {
      const gl2 = gl as unknown as WebGLRenderingContext;
      const postSetupOk = probeWebglCompile(gl2, false);
      const isWebGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl2 instanceof WebGL2RenderingContext;
      const maxVertTex = gl2.getParameter(gl2.MAX_VERTEX_TEXTURE_IMAGE_UNITS);
      const maxTex = gl2.getParameter(gl2.MAX_TEXTURE_IMAGE_UNITS);
      console.warn(
        `[ForeScape WebGL Diag:setup] t=${Math.round(performance.now())}ms dw=${gl.drawingBufferWidth} dh=${gl.drawingBufferHeight} webgl2=${isWebGL2} lost=${gl2.isContextLost()} err=${gl2.getError()} pre1=${trivialShaderOk} pre3=${trivialGlsl3Ok} postSetup=${postSetupOk} maxTex=${maxTex} maxVertTex=${maxVertTex} renderer="${glCaps.unmaskedRenderer}"`,
      );
    }
    bufSizeRef.current = `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`;
    renderer.setClearColor(0x000000, 1);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    // 씬 최대 반경이 스카이돔(500)이고 최소 눈높이가 0.5m이므로 near=0.5, far=600으로 잡아
    // 원거리(r=470) 24비트 깊이 정밀도를 5배 높여(1 ULP ≈ 0.026) 지형·실루엣·불빛 Z-fighting을 방지합니다.
    const camera = new THREE.PerspectiveCamera(
      fovRef.current,
      gl.drawingBufferWidth / gl.drawingBufferHeight,
      0.5,
      600
    );
    // 지면 위 160cm(1.6 유닛) 사람 눈높이 시점
    camera.position.set(0, 1.6, 0);
    cameraRef.current = camera;

    // 2a. Ground Plane (3D 대지 원반) — 지금은 근거리(0~3km)의 **대비책**입니다.
    // DEM 이 없거나 아직 못 받았을 때, 그리고 3km 밖에서 계속 이 자리를
    // 채웁니다. 아래 2a′ 가 그 위에 실제 지형을 얹습니다.
    const ground = createGroundPlane();
    scene.add(ground);
    assignLayer(ground, LAYER_MID);
    groundRef.current = ground;

    // 2a′. DEM 높이장 근거리 지형 · 해수면 (docs/COASTLINE_PLAN.md).
    //
    // ⚠ **원반보다 나중에** 그립니다 (−0.48 / −0.47 > 원반 −0.5).
    //
    // 처음엔 반대로 짰습니다 — 원반보다 **먼저**(−0.6/−0.55) 두고 "깊이로
    // 겨루니 있는 곳에서는 새 메시가 이긴다"고 적었습니다. 틀렸습니다.
    // 원반은 눈 아래 0.5 에 놓인 **평평한 판**이라, 내려다보는 각 θ 에서
    // 깊이가 `0.5/sin θ` 입니다 — θ=1° 에서 29, θ=7° 에서 4.1. 새 지형과
    // 해수면은 반지름 120~470 의 각도 돔 위에 있으니 **거의 언제나 원반이
    // 더 가깝습니다.** 원반은 depthWrite:false 라 깊이를 안 쓰지만
    // depthTest:true 로 이겨서 **색을 덮어씁니다.**
    //
    // 그래서 실기에서 새 지형이 거의 안 보였습니다: 수평선 바로 아래
    // 얇은 띠(polygonOffset 이 스치는 각에서 크게 밀어 주는 자리)만 남고
    // 나머지는 평평한 원반이었습니다. 사용자가 "내가 선 자리 둘레 땅이
    // 전부 해발 0 처럼 평평하고 물이 고여 있다"고 본 것이 이것입니다.
    // 하네스로 재 보니 원반을 빼는 것만으로 보이는 바다가 675 → 5,307화소
    // (마니산 정상에서는 1,328 → 14,740화소, 띠 0.31° → 8.58°)였습니다.
    //
    // 고침은 순서 하나입니다. 원반이 **먼저** 배경을 칠하고, 새 메시가 그
    // 위에 그립니다. 새 메시가 없거나 버리는 자리(뭍의 물, 3km 밖)에는
    // 원반이 그대로 남아 이어받습니다. 하늘 천체(은하수 −0.6, 해·달
    // −0.55, 별 −0.5)와 원반의 앞뒤는 **건드리지 않습니다** — 그걸 뒤집으면
    // 지평선 아래로 진 해가 땅 위에 뜹니다.
    // ⚠ **격자는 하나입니다** (구조 개편 ②). 예전에는 근거리(0.6m~3km, 줌 13)와
    //   먼 지형(3km~55km, 줌 9) 둘이었고 3km 에서 딱 맞닿았습니다 — 서로 다른
    //   자료로 그려진 하드 이음매였습니다. 이제 한 메시가 발밑부터 55km 까지
    //   맡고, 촘촘한 패치가 보장하는 반지름의 30% 지점부터 가장자리까지
    //   부드럽게 성긴 자료로 넘깁니다.
    //
    //   섞는 폭 0.30 은 훑어서 골랐습니다. 좁히면 나빠집니다 — 섞는 구간의
    //   가짜 기울기가 w'(r)·Δh 인데 두 자료가 10.9m 어긋나므로, 폭이 좁으면
    //   그 어긋남이 한 자리에 몰립니다(0.75 에서 이음매 0.84 → 1.35).
    //
    //   ⚠ 이음매가 **좋아지지는 않습니다** — 두 격자와 비슷합니다(평균 0.838
    //     대 0.818). 얻는 것은 메시가 하나가 되는 것입니다: 자료 경계가
    //     구조적으로 사라지고 드로우 콜이 하나 줄고, 실루엣 정확도는 동률
    //     입니다(절대중앙 0.0872). verify-unified-field.js 참고.
    const terrainField = createTerrainField({
      observerElevM: simRef.current?.terrain?.observerElevation ?? 0,
      eyeHeightM: 1.6,
      farM: FAR_FIELD_FAR_M,
      rings: Platform.OS === 'web' ? FIELD_RINGS + FAR_FIELD_RINGS + 48 : FIELD_RINGS + FAR_FIELD_RINGS, ...(Platform.OS === 'web' ? { spokes: 384 } : {}),
    });
    terrainField.mesh.renderOrder = -0.48;
    // DEM 도착 전에도 55km 평면 대비책(uDemValid=0, uObsElevM)으로 표시해 볼륨 하늘·건물 깊이·연무와 어우러지게 합니다.
    // (숨기고 옛 480m 원반으로 물러나면 고도 300m 에서 −32° 원형 절단·저해상도 물띠·3D 건물 덮어쓰기가 발생합니다.)
    terrainField.mesh.visible = true;
    scene.add(terrainField.mesh);
    assignLayer(terrainField.mesh, LAYER_MID);
    // §117 — 지형 거리 판의 쌍둥이(합성기가 구름 해상도로 따로 그림). 보임은 격자를 따라갑니다.
    terrainField.distMesh.visible = true;
    scene.add(terrainField.distMesh);
    assignLayer(terrainField.distMesh, LAYER_TERRAIN_DIST);
    // §129 — 지형 빛 판의 쌍둥이(볼륨 하늘일 때만 합성기가 그림).
    terrainField.litMesh.visible = true;
    scene.add(terrainField.litMesh);
    assignLayer(terrainField.litMesh, LAYER_TERRAIN_LIT);
    // 근·중거리 산림 3겹 인스턴스 캐노피 쉘 (지형 직후, 건물·빌보드와 깊이 경쟁)
    terrainField.canopyShellMesh.renderOrder = -0.478;
    terrainField.canopyShellMesh.visible = true;
    scene.add(terrainField.canopyShellMesh);
    assignLayer(terrainField.canopyShellMesh, LAYER_MID);
    terrainField.canopyShellLitMesh.visible = true;
    scene.add(terrainField.canopyShellLitMesh);
    assignLayer(terrainField.canopyShellLitMesh, LAYER_TERRAIN_LIT);
    // 2026-11-18 가로등 빛 웅덩이(더하기) — 지형·건물 깊이 뒤에.
    terrainField.lampMesh.renderOrder = -0.47;
    scene.add(terrainField.lampMesh);
    assignLayer(terrainField.lampMesh, LAYER_MID);
    terrainFieldRef.current = terrainField;

    // 원거리 적응형 지평선 실루엣 (52~400km, 도트 모드 3~400km) — TerrainField·SeaPlane 뒤, 하늘돔 앞.
    const farHorizonField = createFarHorizonField();
    farHorizonField.mesh.renderOrder = -0.49;
    scene.add(farHorizonField.mesh);
    assignLayer(farHorizonField.mesh, LAYER_MID);
    scene.add(farHorizonField.distMesh);
    assignLayer(farHorizonField.distMesh, LAYER_TERRAIN_DIST);
    scene.add(farHorizonField.litMesh);
    assignLayer(farHorizonField.litMesh, LAYER_TERRAIN_LIT);
    farHorizonFieldRef.current = farHorizonField;

    const buildingField = createBuildingField({ eyeHeightM: 1.6 });
    buildingField.mesh.renderOrder = -0.475;
    scene.add(buildingField.mesh);
    assignLayer(buildingField.mesh, LAYER_MID);
    // 원거리 건물 실루엣(depthWrite: true)을 원거리 도로(farRoadMesh)·3D 창문(windowMesh)·원거리 불빛 점보다 먼저 그려,
    // 볼륨 하늘 모드(colorWrite: false)에서도 앞쪽 건물이 뒤쪽 도로·창문·불빛을 깊이 버퍼로 정확히 가리게 합니다.
    buildingField.forestClumpGroup.renderOrder = -0.471;
    scene.add(buildingField.forestClumpGroup);
    assignLayer(buildingField.forestClumpGroup, LAYER_MID);
    buildingField.farLightSilhouettes.renderOrder = -0.470;
    scene.add(buildingField.farLightSilhouettes);
    assignLayer(buildingField.farLightSilhouettes, LAYER_MID);
    // 주간 중·원거리 도로 리본(depthTest, depthWrite 끔, r - 0.04)은 원거리 건물 실루엣(-0.470) 뒤에 그려 가려진 도로가 건물 위로 튀어나오지 않게 합니다.
    buildingField.farRoadMesh.renderOrder = -0.468;
    scene.add(buildingField.farRoadMesh);
    assignLayer(buildingField.farRoadMesh, LAYER_MID);
    buildingField.lampMesh3D.renderOrder = -0.467;
    scene.add(buildingField.lampMesh3D);
    // 근거리 3D 가로등·신호등·가로수는 거리 판(LAYER_TERRAIN_DIST)에 들어가지 않으므로, extFrontQuad(하늘·구름 안개 덮기) 이후 LAYER_FRONT에서
    // 기존 깊이 버퍼(depthTest: true)를 유지한 채 자기 거리(vDistM)의 안개 투과율로 균일하게 블렌딩합니다.
    assignLayer(buildingField.lampMesh3D, LAYER_FRONT);
    buildingField.signalMesh3D.renderOrder = -0.467;
    scene.add(buildingField.signalMesh3D);
    assignLayer(buildingField.signalMesh3D, LAYER_FRONT);
    buildingField.treeMesh3D.renderOrder = -0.467;
    scene.add(buildingField.treeMesh3D);
    assignLayer(buildingField.treeMesh3D, LAYER_FRONT);
    buildingField.windowMesh.renderOrder = -0.466;
    scene.add(buildingField.windowMesh);
    assignLayer(buildingField.windowMesh, LAYER_MID);
    buildingField.farLightSilhouettesWindows.renderOrder = -0.466;
    scene.add(buildingField.farLightSilhouettesWindows);
    assignLayer(buildingField.farLightSilhouettesWindows, LAYER_MID);
    buildingField.lampPoints.renderOrder = -0.465;
    scene.add(buildingField.lampPoints);
    assignLayer(buildingField.lampPoints, LAYER_MID);
    buildingField.farLightPoints.renderOrder = -0.464;
    scene.add(buildingField.farLightPoints);
    assignLayer(buildingField.farLightPoints, LAYER_MID);
    buildingField.cityLightPoints.renderOrder = -0.463;
    scene.add(buildingField.cityLightPoints);
    assignLayer(buildingField.cityLightPoints, LAYER_MID);
    scene.add(buildingField.distMesh);
    assignLayer(buildingField.distMesh, LAYER_TERRAIN_DIST);
    scene.add(buildingField.litMesh);
    assignLayer(buildingField.litMesh, LAYER_TERRAIN_LIT);
    scene.add(buildingField.forestClumpLitGroup);
    assignLayer(buildingField.forestClumpLitGroup, LAYER_TERRAIN_LIT);
    scene.add(buildingField.farLightSilhouettesLit);
    assignLayer(buildingField.farLightSilhouettesLit, LAYER_TERRAIN_LIT);
    scene.add(buildingField.farLightShadowsLit);
    assignLayer(buildingField.farLightShadowsLit, LAYER_TERRAIN_LIT);
    buildingFieldRef.current = buildingField;
    setBuildingSyncTick(t => t + 1);

    const seaPlane = createSeaPlane({ eyeHeightM: 1.6 });
    seaPlane.mesh.renderOrder = -0.47;
    seaPlane.mesh.visible = false;
    scene.add(seaPlane.mesh);
    assignLayer(seaPlane.mesh, LAYER_MID);
    // §129 — 바다도 거리 판(바다 표시)·빛 판에 쌍둥이를 둡니다(볼륨 하늘이 되비침을 칠함).
    scene.add(seaPlane.distMesh);
    assignLayer(seaPlane.distMesh, LAYER_TERRAIN_DIST);
    scene.add(seaPlane.litMesh);
    assignLayer(seaPlane.litMesh, LAYER_TERRAIN_LIT);
    seaPlaneRef.current = seaPlane;
    // 하네스 전용(tools/web-repro) — 지형·해수면 손잡이를 열어 한쪽만 끄거나 균일변수를 바꿔 원인을 가릅니다. 기기에서는 정의되지 않습니다.
    if ((globalThis as unknown as { __volCreateOpts?: unknown }).__volCreateOpts) (globalThis as unknown as Record<string, unknown>).__skyDebug = { terrainField: terrainFieldRef.current, seaPlane };

    // 2b. 3D 지평선 파란 원형 선·방위 점 제거 — 뷰 영역 하단 방위 눈금자(BottomCompassRuler)로 대체
    const compassGroup: THREE.Group | null = null;
    compassGroupRef.current = null;

    // 2c. 거리대별 능선.
    //
    // 예전에는 `createTerrainRing(panoramicAngles)` 하나였습니다. 그 배열은
    // 5·15·40km 지형각의 **최댓값**이라 "가까운 언덕 뒤에 먼 산"이 사라지고,
    // 게다가 재질이 FrontSide여서 안쪽에서 보면 통째로 컬링돼 **한 번도
    // 화면에 안 나왔습니다** (docs/GROUND_PLAN.md 3단계).
    const bandAngles = simRef.current?.terrain?.bandAngles;
    const bandDist = simRef.current?.terrain?.bandDistancesKm;
    if (bandAngles && bandDist && bandAngles.length > 0) {
      const bands = createTerrainBands(
        bandAngles,
        bandDist,
        undefined,
        simRef.current?.terrain?.waterFrac,
        simRef.current?.terrain?.observerElevation ?? 50
      );
      scene.add(bands.group);
      assignLayer(bands.group, LAYER_MID);
      terrainBandsRef.current = bands;
    }

    // 초기 2D 수역 마스크(해안선·만·반도·강·호수) 즉시 생성
    const initLat = locationRef.current?.coords?.latitude ?? 37.5;
    const initLng = locationRef.current?.coords?.longitude ?? 127.0;
    const initWaterHandle = createWaterMask2DTexture({
      latitude: initLat,
      longitude: initLng,
      observerElevation: simRef.current?.terrain?.observerElevation ?? 50,
      elevations: (simRef.current?.terrain as any)?.elevations,
      waterFrac: simRef.current?.terrain?.waterFrac,
    });
    waterMaskHandleRef.current = initWaterHandle;
    waterTexRef.current = initWaterHandle.texture;

    // 3. Sun
    const sun = createSun();
    scene.add(sun.mesh);
    assignLayer(sun.mesh, LAYER_CELESTIAL);   // 구름 아래 (§94)
    sunRef.current = sun;

    // 4. Moon
    const moon = createMoonGroup();
    scene.add(moon.group);
    assignLayer(moon.group, LAYER_CELESTIAL);   // 구름 아래 (§94)
    moonRef.current = moon; attachMoonSurfaceTexture(moon, moonRef, setMoonSurfaceTexture);

    // 5a. 은하수
    const milkyWay = createMilkyWayBand();
    scene.add(milkyWay.mesh);
    assignLayer(milkyWay.mesh, LAYER_CELESTIAL);   // 구름 아래 (§94)
    milkyWayRef.current = milkyWay;

    // 5b. 항성 + 행성
    const starField = createStarField(8);
    scene.add(starField.points);
    // 별은 점 광원이라 **반드시 원해상도**입니다 (SceneComposer 주석).
    assignLayer(starField.points, LAYER_CELESTIAL);   // 구름 아래 (§94)
    assignLayer(starField.trails, LAYER_CELESTIAL);
    starFieldRef.current = starField;

    pixelRatioRef.current = Math.max(
      1,
      gl.drawingBufferWidth / Math.max(1, sceneWidthRef.current)
    );

    // 6. Celestial Paths & Standard Gnomon Shadow Pole (160cm/100cm)
    const celPaths = createCelestialPathsGroup();
    scene.add(celPaths.containerGroup);
    assignLayer(celPaths.containerGroup, LAYER_FRONT);
    celestialPathsRef.current = celPaths;

    // ── 분리 해상도 합성 (docs 배율 훑기 결과) ──────────────────────────
    //
    // 하늘돔과 구름 덱만 절반 해상도로 그린 뒤 화면에 얹습니다. 별·태양·
    // 지형·빌보드는 원해상도 그대로입니다 — 별은 점 광원이라 해상도를
    // 낮추면 흐려지고 깜빡입니다.
    //
    // 프래그먼트 부하도 그 두 층에서 1/4이 됩니다.
    const composer = createSceneComposer(
      gl.drawingBufferWidth,
      gl.drawingBufferHeight,
      DEFAULT_SOFT_SCALE
    );
    composer.setStaggeredCompile?.(true);
    composerRef.current = composer;
    // §117·§127 지형 거리 판 — 볼륨 하늘이 이 판으로 구름 행진을 지형에서 멈춥니다(vol.setTerrainDistance).
    // ⚠ 슬랩 전용이 아닙니다. 꺼지면 빈 판(0km)이 넘어가 하늘 전체가 "지형"으로 칠해져 검어집니다.
    composer.setTerrainDistance(true);

    // 씬 셰이더 분할 사전 컴파일: 지형·건물·바다·천체 셰이더를 프레임당 1개씩 나누어 링크합니다.
    const sceneShaderCompiler = createStaggeredShaderCompiler('SkyScene3D');
    sceneShaderCompiler.enqueueMany([
      { id: 'ter:lit', label: 'terrain:lit', object: terrainField.litMesh, camera, targetScene: scene, priority: 10 },
      { id: 'ter:dist', label: 'terrain:dist', object: terrainField.distMesh, camera, targetScene: scene, priority: 11 },
      { id: 'ter:mesh', label: 'terrain:mesh', object: terrainField.mesh, camera, targetScene: scene, priority: 12 },
      { id: 'ter:shellLit', label: 'terrain:shellLit', object: terrainField.canopyShellLitMesh, camera, targetScene: scene, priority: 12 },
      { id: 'ter:shell', label: 'terrain:shell', object: terrainField.canopyShellMesh, camera, targetScene: scene, priority: 13 },
      { id: 'ter:lamp', label: 'terrain:lamp', object: terrainField.lampMesh, camera, targetScene: scene, priority: 13 },
      { id: 'farh:lit', label: 'farHorizon:lit', object: farHorizonField.litMesh, camera, targetScene: scene, priority: 13 },
      { id: 'farh:dist', label: 'farHorizon:dist', object: farHorizonField.distMesh, camera, targetScene: scene, priority: 13 },
      { id: 'farh:mesh', label: 'farHorizon:mesh', object: farHorizonField.mesh, camera, targetScene: scene, priority: 13 },
      { id: 'sea:lit', label: 'sea:lit', object: seaPlane.litMesh, camera, targetScene: scene, priority: 14 },
      { id: 'sea:dist', label: 'sea:dist', object: seaPlane.distMesh, camera, targetScene: scene, priority: 15 },
      { id: 'sea:mesh', label: 'sea:mesh', object: seaPlane.mesh, camera, targetScene: scene, priority: 16 },
      { id: 'bld:lit', label: 'bld:lit', object: buildingField.litMesh, camera, targetScene: scene, priority: 20 },
      { id: 'bld:dist', label: 'bld:dist', object: buildingField.distMesh, camera, targetScene: scene, priority: 21 },
      { id: 'bld:mesh', label: 'bld:mesh', object: buildingField.mesh, camera, targetScene: scene, priority: 22 },
      { id: 'bld:win', label: 'bld:window', object: buildingField.windowMesh, camera, targetScene: scene, priority: 23 },
      { id: 'bld:lamp3d', label: 'bld:lamp3d', object: buildingField.lampMesh3D, camera, targetScene: scene, priority: 24 },
      { id: 'bld:sig3d', label: 'bld:sig3d', object: buildingField.signalMesh3D, camera, targetScene: scene, priority: 24 },
      { id: 'bld:tree3d', label: 'bld:tree3d', object: buildingField.treeMesh3D, camera, targetScene: scene, priority: 24 },
      { id: 'bld:clump', label: 'bld:clump', object: buildingField.forestClumpGroup, camera, targetScene: scene, priority: 24 },
      { id: 'bld:clumpLit', label: 'bld:clumpLit', object: buildingField.forestClumpLitGroup, camera, targetScene: scene, priority: 24 },
      { id: 'bld:farRoad', label: 'bld:farRoad', object: buildingField.farRoadMesh, camera, targetScene: scene, priority: 25 },
      { id: 'bld:farSil', label: 'bld:farSil', object: buildingField.farLightSilhouettes, camera, targetScene: scene, priority: 25 },
      { id: 'bld:farSilLit', label: 'bld:farSilLit', object: buildingField.farLightSilhouettesLit, camera, targetScene: scene, priority: 25 },
      { id: 'bld:farSilWin', label: 'bld:farSilWin', object: buildingField.farLightSilhouettesWindows, camera, targetScene: scene, priority: 26 },
      { id: 'bld:farShdLit', label: 'bld:farShdLit', object: buildingField.farLightShadowsLit, camera, targetScene: scene, priority: 25 },
      { id: 'bld:lampPt', label: 'bld:lampPt', object: buildingField.lampPoints, camera, targetScene: scene, priority: 26 },
      { id: 'bld:farPt', label: 'bld:farPt', object: buildingField.farLightPoints, camera, targetScene: scene, priority: 27 },
      { id: 'bld:cityPt', label: 'bld:cityPt', object: buildingField.cityLightPoints, camera, targetScene: scene, priority: 28 },
    ]);

    attachPrecipitationField(gst, scene, camera, sceneShaderCompiler);
    attachToyboxField(gst, scene, camera, sceneShaderCompiler);
    updateScene();

  return { renderer, scene, camera, ground, terrainField, buildingField, seaPlane, compassGroup, bandAngles, bandDist, initLat, initLng, initWaterHandle, sun, moon, milkyWay, starField, celPaths, composer, sceneShaderCompiler, gst };
}
export type GK1 = GK0 & ReturnType<typeof glStage0>;
