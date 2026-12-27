/**
 * gpuFarSun.ts — 모바일 GPU FBO 기반 곡면 지구 원거리 태양광 추적기 (`64×64` RGBA HalfFloat).
 *
 * 기존 CPU/C++ `farSun.ts` 는 정적인 3층 운량 격자만 보고, 저고도(< 12°)에서만 비동기/동기 갱신됐습니다.
 * 이 모듈은 `64×64` 단일 FBO 패스(샘플러 2개: `uMacroTex`, `uDemTex`, readPixels 0회)에서
 * 실시간 `gpuWeatherSim` PDE 구름장과 `TerrainField` 광역 DEM 산맥 고도를 함께 추적해:
 *  - CPU↔GPU 업로드 없이 타임라인 스크럽 중에도 매끄럽게 갱신되고,
 *  - 서쪽 100~420 km 밖 산맥 능선·비구름 전선이 저고도 태양빛을 가로막아
 *    머리 위 고적운·권운에 노을 잔광과 그림자 띠를 실시간으로 드리웁니다.
 *
 * 출력 RGBA 채널은 `farSun.ts` 와 1:1 호환:
 *  - R: 저층(low) 태양 투과율 T_low
 *  - G: 중층(mid) 태양 투과율 T_mid
 *  - B: 상층(high) 태양 투과율 T_high
 *  - A: 지표 0.3 km 공기 태양 투과율 T_air
 */
import {
  ClampToEdgeWrapping,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NoColorSpace,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Texture,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import type { GpuWeatherDemConfig } from './gpuWeatherSim';

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FAR_SUN_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform sampler2D uMacroTex;    // 1. 실시간 gpuWeatherSim PDE (N×N) 또는 NWP 쌍 (2N×N)
uniform sampler2D uDemTex;      // 2. 광역 TerrainField DEM (Terrarium RGB 또는 정규화 R)

uniform float uMacroOn;
uniform float uMacroMix;
uniform vec2 uMacroTexInfo;     // (isPair 0/1, halfTexel 0.5/H)
uniform float uMacroExtentKm;   // 매크로 도메인 폭 (기본 768 km)
uniform vec3 uObsCover;         // 매크로 없을 때 관측점 기본 운량 (low, mid, high)

uniform float uExtentKm;        // farSun 맵 폭 (기본 300 km)
uniform float uNearKm;          // 근거리 시작점 (기본 12 km)
uniform float uMaxKm;           // 원거리 상한 (기본 420 km)
uniform vec2 uSunHoriz;         // (sin(az), cos(az)), +x=동, +y=북
uniform float uTanEl;           // tan(sunAltRad)

uniform vec4 uChanHeightsKm;    // (hLow, hMid, hHigh, 0.3)
uniform vec2 uBandLow;          // (loKm, hiKm)
uniform vec2 uBandMid;
uniform vec2 uBandHigh;

// 광역 DEM 매핑 (gpuWeatherSim.ts 와 동일 Web Mercator 규약)
uniform float uDemOn;
uniform float uDemScaleM;
uniform vec2 uDemObs;
uniform float uDemSpanKm;
uniform float uDemBlock;

vec3 sampleMacroKm(vec2 pKm) {
  if (uMacroOn < 0.5) return uObsCover;
  vec2 muv = pKm / max(1.0, uMacroExtentKm) + 0.5;
  vec2 c = clamp(muv, vec2(uMacroTexInfo.y), vec2(1.0 - uMacroTexInfo.y));
  if (uMacroTexInfo.x < 0.5) {
    return texture2D(uMacroTex, c).rgb;
  }
  vec3 a = texture2D(uMacroTex, vec2(c.x * 0.5, c.y)).rgb;
  vec3 b = texture2D(uMacroTex, vec2(c.x * 0.5 + 0.5, c.y)).rgb;
  return mix(a, b, clamp(uMacroMix, 0.0, 1.0));
}

float sampleDemKm(vec2 pKm, out float insideW) {
  insideW = 0.0;
  if (uDemOn < 0.5) return 0.0;
  vec2 demUv;
  if (uDemSpanKm > 0.01 && uDemBlock > 0.5) {
    demUv = (uDemObs + vec2(pKm.x, -pKm.y) / uDemSpanKm) / uDemBlock;
    vec2 e = min(demUv, 1.0 - demUv);
    insideW = smoothstep(0.01, 0.06, min(e.x, e.y));
    if (insideW <= 1e-4) return 0.0;
  } else {
    demUv = pKm / max(1.0, uMacroExtentKm) + 0.5;
    vec2 e = min(demUv, 1.0 - demUv);
    insideW = smoothstep(0.01, 0.06, min(e.x, e.y));
    if (insideW <= 1e-4) return 0.0;
  }
  vec4 d = texture2D(uDemTex, clamp(demUv, vec2(0.002), vec2(0.998)));
  if (uDemScaleM > 0.0) return max(0.0, d.r * uDemScaleM) * 0.001;
  vec3 c = floor(d.rgb * 255.0 + 0.5);
  float hM = c.r * 256.0 + c.g + c.b / 256.0 - 32768.0;
  return max(0.0, hM) * 0.001;
}

void main() {
  vec2 p0Km = (vUv - 0.5) * uExtentKm;
  // 곡면 지구 보정: p0Km 위치의 지역 태양 고도 기울기(해 반대편 동쪽은 더 낮고, 해 쪽 서쪽은 더 높음)
  float localTanEl = uTanEl + dot(p0Km, uSunHoriz) * (1.0 / 6371.0);
  // 해가 지평선 아래일 때는 근지점 저층 구름·산맥 가림을 놓치지 않도록 4km 부터 추적
  float sStart = localTanEl < 0.0 ? min(uNearKm, 4.0) : uNearKm;
  float spanKm = max(10.0, uMaxKm - sStart);
  const int STEPS = 36;
  float ds = spanKm / float(STEPS);

  vec4 tau = vec4(0.0);
  vec4 blocked = vec4(0.0);

  for (int i = 0; i < STEPS; i++) {
    float s = sStart + (float(i) + 0.5) * ds;
    // 지구 곡률 반영 고도: z(s) = h + s·tan(e) + s^2 / (2R), 2R = 12742 km
    float dz = s * localTanEl + (s * s) * (1.0 / 12742.0);
    vec4 z = uChanHeightsKm + vec4(dz);

    // 4개 채널 모두 12.5 km 위(대류권계면 상단)에 도달하면 조기 종료
    float zMin = min(min(z.x, z.y), min(z.z, z.w));
    if (zMin > 12.5) break;

    vec2 pKm = p0Km + uSunHoriz * s;

    // 1) 지구 곡면 + 실제 DEM 산맥 능선 차폐 (저고도 < 8.9km 일 때만 DEM 조회)
    float hTerKm = 0.0;
    if (uDemOn > 0.5 && zMin < 8.9) {
      float inW = 0.0;
      hTerKm = sampleDemKm(pKm, inW) * inW;
    }
    float groundKm = max(0.16, hTerKm + 0.025);
    float hasRidge = smoothstep(0.08, 0.25, hTerKm);
    float penHi = mix(0.85, groundKm + 0.09, hasRidge);
    float penLo = mix(-0.25, groundKm - 0.05, hasRidge);
    blocked = max(blocked, vec4(1.0) - smoothstep(penLo, penHi, z));

    // 2) 3층 구름대 광학두께 적분 (farSun.ts KAPPA 일치: low 0.10, mid 0.075, high 0.01)
    vec4 inL = step(vec4(uBandLow.x), z) * step(z, vec4(uBandLow.y));
    vec4 inM = step(vec4(uBandMid.x), z) * step(z, vec4(uBandMid.y));
    vec4 inH = step(vec4(uBandHigh.x), z) * step(z, vec4(uBandHigh.y));
    if (dot(inL + inM + inH, vec4(1.0)) > 0.5) {
      float wScale = (localTanEl < 0.0 && s < uNearKm) ? 0.5 : 1.0;
      vec3 cov = sampleMacroKm(pKm);
      tau += (inL * (0.10 * cov.r) + inM * (0.075 * cov.g) + inH * (0.01 * cov.b)) * (ds * wScale);
    }

    if (min(min(tau.x, tau.y), min(tau.z, tau.w)) > 12.0) break;
  }

  vec4 T = exp(-min(tau, vec4(14.0))) * (vec4(1.0) - blocked);
  gl_FragColor = clamp(T, vec4(0.0), vec4(1.0));
}
`;

export interface GpuFarSunRenderParams {
  macroTex: Texture | null;
  macroMix: number;
  macroExtentKm: number;
  obsCover: [number, number, number];
  bands: {
    low: [number, number];
    mid: [number, number];
    high: [number, number];
  };
  sunAzDeg: number;
  sunAltDeg: number;
  extentKm?: number;
  nearKm?: number;
  maxKm?: number;
}

export interface GpuFarSun {
  readonly active: boolean;
  readonly hasDem: boolean;
  readonly texture: Texture | null;
  setDemTexture(tex: Texture | null, opts?: number | GpuWeatherDemConfig): void;
  render(renderer: WebGLRenderer, params: GpuFarSunRenderParams): Texture | null;
  dispose(): void;
}

export function createGpuFarSun(renderer: WebGLRenderer, size = 64): GpuFarSun {
  const mapSize = Math.max(32, Math.min(128, Math.round(size)));
  let active = false;
  let rendered = false;
  let hasDem = false;

  let rt: WebGLRenderTarget | null = null;
  let scene: Scene | null = null;
  let cam: OrthographicCamera | null = null;
  let mat: ShaderMaterial | null = null;
  let quad: Mesh | null = null;

  try {
    const hasHalfFloat = renderer.extensions.has('EXT_color_buffer_half_float') || renderer.extensions.has('EXT_color_buffer_float');
    const texType = hasHalfFloat ? HalfFloatType : UnsignedByteType;
    rt = new WebGLRenderTarget(mapSize, mapSize, {
      format: RGBAFormat,
      type: texType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    rt.texture.colorSpace = NoColorSpace;

    cam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    scene = new Scene();
    mat = new ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FAR_SUN_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uMacroTex: { value: null },
        uDemTex: { value: null },
        uMacroOn: { value: 0 },
        uMacroMix: { value: 0 },
        uMacroTexInfo: { value: new Vector2(0, 0.004) },
        uMacroExtentKm: { value: 768 },
        uObsCover: { value: new Vector3(0, 0, 0) },
        uExtentKm: { value: 300 },
        uNearKm: { value: 12 },
        uMaxKm: { value: 420 },
        uSunHoriz: { value: new Vector2(0, 1) },
        uTanEl: { value: 0 },
        uChanHeightsKm: { value: new Vector4(1.6, 4.2, 9.0, 0.3) },
        uBandLow: { value: new Vector2(0.8, 2.5) },
        uBandMid: { value: new Vector2(2.5, 6.0) },
        uBandHigh: { value: new Vector2(7.0, 11.0) },
        uDemOn: { value: 0 },
        uDemScaleM: { value: 0 },
        uDemObs: { value: new Vector2(1.5, 1.5) },
        uDemSpanKm: { value: 0 },
        uDemBlock: { value: 0 },
      },
    });
    quad = new Mesh(new PlaneGeometry(2, 2), mat);
    quad.frustumCulled = false;
    scene.add(quad);
    active = true;
  } catch {
    active = false;
    rt?.dispose();
    rt = null;
  }

  return {
    get active() {
      return active;
    },
    get hasDem() {
      return hasDem;
    },
    get texture() {
      return active && rendered ? (rt?.texture ?? null) : null;
    },
    setDemTexture(tex, opts = 0) {
      hasDem = !!tex;
      if (!mat) return;
      const u = mat.uniforms;
      u.uDemTex.value = tex;
      u.uDemOn.value = tex ? 1 : 0;
      if (typeof opts === 'object' && opts !== null) {
        u.uDemScaleM.value = opts.scaleM ?? 0;
        (u.uDemObs.value as Vector2).set(opts.observerU ?? 1.5, opts.observerV ?? 1.5);
        u.uDemSpanKm.value = Math.max(0, opts.tileSpanKm ?? 0);
        u.uDemBlock.value = Math.max(0, opts.blockTiles ?? 0);
      } else {
        u.uDemScaleM.value = opts ?? 0;
        u.uDemSpanKm.value = 0;
        u.uDemBlock.value = 0;
      }
    },
    render(r, params) {
      if (!active || !rt || !scene || !cam || !mat) return null;
      const u = mat.uniforms;
      u.uMacroTex.value = params.macroTex;
      u.uMacroOn.value = params.macroTex ? 1 : 0;
      u.uMacroMix.value = Math.max(0, Math.min(1, params.macroMix));
      const mImg = params.macroTex?.image as { width?: number; height?: number } | undefined;
      const mW = mImg?.width ?? 1;
      const mH = Math.max(1, mImg?.height ?? 1);
      (u.uMacroTexInfo.value as Vector2).set(mW > mH ? 1 : 0, 0.5 / mH);
      u.uMacroExtentKm.value = Math.max(64, params.macroExtentKm);
      (u.uObsCover.value as Vector3).set(params.obsCover[0], params.obsCover[1], params.obsCover[2]);

      u.uExtentKm.value = params.extentKm ?? 300;
      u.uNearKm.value = params.nearKm ?? 12;
      u.uMaxKm.value = params.maxKm ?? 420;
      const azRad = (params.sunAzDeg * Math.PI) / 180;
      (u.uSunHoriz.value as Vector2).set(Math.sin(azRad), Math.cos(azRad));
      const elClamped = Math.max(-18, Math.min(60, params.sunAltDeg));
      u.uTanEl.value = Math.tan((elClamped * Math.PI) / 180);

      const lo = params.bands.low, mi = params.bands.mid, hi = params.bands.high;
      (u.uChanHeightsKm.value as Vector4).set(
        0.5 * (lo[0] + lo[1]),
        0.5 * (mi[0] + mi[1]),
        0.5 * (hi[0] + hi[1]),
        0.3,
      );
      (u.uBandLow.value as Vector2).set(lo[0], lo[1]);
      (u.uBandMid.value as Vector2).set(mi[0], mi[1]);
      (u.uBandHigh.value as Vector2).set(hi[0], hi[1]);

      const prevTarget = r.getRenderTarget();
      const prevAutoClear = r.autoClear;
      r.autoClear = false;
      r.setRenderTarget(rt);
      r.render(scene, cam);
      r.setRenderTarget(prevTarget);
      r.autoClear = prevAutoClear;

      rendered = true;
      return rt.texture;
    },
    dispose() {
      active = false;
      rendered = false;
      hasDem = false;
      rt?.dispose();
      quad?.geometry.dispose();
      mat?.dispose();
      rt = null;
      quad = null;
      mat = null;
      scene = null;
      cam = null;
    },
  };
}
