/**
 * gpuGroundShadow.ts — 땅에 지는 구름 그림자 지도를 GPU 에서 굽습니다 (96×96 RGBA HalfFloat, readPixels 0회).
 *
 * `utils/weather/cloudShadowMap.ts` 의 CPU 지도와 **같은 식**입니다. 다만 구름 덮임 출처만 다릅니다.
 *  - CPU 지도: 하늘 기둥의 (방위 × 고도각) 표본 격자 — 해가 바뀌어야만 다시 굽습니다.
 *  - 이 지도: `gpuWeatherSim` PDE 가 흘리는 매크로 운량장(`uMacroTex`) — 구름이 흐르면 그림자도 같이 흐릅니다.
 *
 * 지상 점 p 에 해가 닿는 길은 각 층 높이 H 를 `s = H / tan(태양고도)` (지구 곡률 항 포함) 만큼 해 쪽으로
 * 간 자리 q 를 지납니다. 그 q 의 운량 c 와 층 연직 광학두께 τ 로 층 투과율은
 *
 *     T_층 = 1 − c · (1 − exp(−τ))
 *
 * 이고 세 층을 곱합니다. 출력은 CPU 지도와 같은 규약(관측자 발밑 대비, 0~4 를 0~1 로 담음)이라
 * `CLOUD_SHADOW_GLSL` 이 그대로 읽습니다.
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
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D uMacroTex;
uniform float uMacroOn;
uniform float uMacroMix;
uniform vec2 uMacroTexInfo;     // (isPair 0/1, halfTexel)
uniform float uMacroExtentKm;
uniform vec3 uObsCover;
uniform float uHalfKm;          // 지도 반경 (km)
uniform vec2 uSunHoriz;         // (sin az, cos az): +x 동, +y 북
uniform float uTanEl;
uniform vec3 uLayerHKm;         // 층 대표 고도 (low, mid, high)
uniform vec3 uTau;              // 층 연직 광학두께

vec3 sampleMacroKm(vec2 pKm) {
  if (uMacroOn < 0.5) return uObsCover;
  vec2 muv = pKm / max(1.0, uMacroExtentKm) + 0.5;
  vec2 c = clamp(muv, vec2(uMacroTexInfo.y), vec2(1.0 - uMacroTexInfo.y));
  if (uMacroTexInfo.x < 0.5) return texture2D(uMacroTex, c).rgb;
  vec3 a = texture2D(uMacroTex, vec2(c.x * 0.5, c.y)).rgb;
  vec3 b = texture2D(uMacroTex, vec2(c.x * 0.5 + 0.5, c.y)).rgb;
  return mix(a, b, clamp(uMacroMix, 0.0, 1.0));
}

// 지표에서 해 쪽으로 높이 h(km) 에 닿는 수평 거리: s²/12742 + s·tanEl = h
float reachKm(float h) {
  float k = 1.0 / 12742.0;
  return (-uTanEl + sqrt(uTanEl * uTanEl + 4.0 * k * h)) / (2.0 * k);
}

float transmittanceAt(vec2 gKm) {
  vec3 tl = vec3(reachKm(uLayerHKm.x), reachKm(uLayerHKm.y), reachKm(uLayerHKm.z));
  float t = 1.0;
  vec3 th = exp(-clamp(uTau, 0.0, 8.0));
  vec3 c0 = sampleMacroKm(gKm + uSunHoriz * tl.x);
  vec3 c1 = sampleMacroKm(gKm + uSunHoriz * tl.y);
  vec3 c2 = sampleMacroKm(gKm + uSunHoriz * tl.z);
  t *= 1.0 - clamp(c0.r, 0.0, 1.0) * (1.0 - th.x);
  t *= 1.0 - clamp(c1.g, 0.0, 1.0) * (1.0 - th.y);
  t *= 1.0 - clamp(c2.b, 0.0, 1.0) * (1.0 - th.z);
  return t;
}

void main() {
  // 행은 남쪽 축 (CPU 지도와 같음): v 가 클수록 남.
  vec2 gKm = vec2((vUv.x - 0.5) * 2.0 * uHalfKm, (0.5 - vUv.y) * 2.0 * uHalfKm);
  float t = 1.0;
  float obs = 1.0;
  if (uTanEl > 0.0087) {   // 해가 지평선 0.5° 위일 때만
    t = transmittanceAt(gKm);
    obs = max(0.05, transmittanceAt(vec2(0.0)));
  }
  float rel = clamp(t / obs, 0.0, 4.0) * 0.25;
  gl_FragColor = vec4(rel, rel, rel, 1.0);
}
`;

export interface GpuGroundShadowParams {
  macroTex: Texture | null;
  macroMix: number;
  macroExtentKm: number;
  obsCover: [number, number, number];
  /** 층 대표 고도 (km): low, mid, high. */
  layerKm: [number, number, number];
  /** 층 연직 광학두께. */
  tau: [number, number, number];
  sunAzDeg: number;
  sunAltDeg: number;
  halfM: number;
}

export interface GpuGroundShadow {
  readonly active: boolean;
  readonly texture: Texture | null;
  render(renderer: WebGLRenderer, p: GpuGroundShadowParams): Texture | null;
  dispose(): void;
}

export function createGpuGroundShadow(renderer: WebGLRenderer, size = 96): GpuGroundShadow {
  let active = false;
  let rendered = false;
  let rt: WebGLRenderTarget | null = null;
  let scene: Scene | null = null;
  let cam: OrthographicCamera | null = null;
  let mat: ShaderMaterial | null = null;
  let quad: Mesh | null = null;
  try {
    const half = renderer.extensions.has('EXT_color_buffer_half_float') || renderer.extensions.has('EXT_color_buffer_float');
    rt = new WebGLRenderTarget(size, size, {
      format: RGBAFormat,
      type: half ? HalfFloatType : UnsignedByteType,
      minFilter: LinearFilter, magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping,
      depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
    });
    rt.texture.colorSpace = NoColorSpace;
    cam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    scene = new Scene();
    mat = new ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        uMacroTex: { value: null }, uMacroOn: { value: 0 }, uMacroMix: { value: 0 },
        uMacroTexInfo: { value: new Vector2(0, 0.004) }, uMacroExtentKm: { value: 768 },
        uObsCover: { value: new Vector3() }, uHalfKm: { value: 12 },
        uSunHoriz: { value: new Vector2(0, 1) }, uTanEl: { value: 0 },
        uLayerHKm: { value: new Vector3(1.5, 4.2, 9) }, uTau: { value: new Vector3() },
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
    get active() { return active; },
    get texture() { return active && rendered ? (rt?.texture ?? null) : null; },
    render(r, p) {
      if (!active || !rt || !scene || !cam || !mat) return null;
      const u = mat.uniforms;
      u.uMacroTex.value = p.macroTex;
      u.uMacroOn.value = p.macroTex ? 1 : 0;
      u.uMacroMix.value = Math.max(0, Math.min(1, p.macroMix));
      const img = p.macroTex?.image as { width?: number; height?: number } | undefined;
      const w = img?.width ?? 1;
      const h = Math.max(1, img?.height ?? 1);
      (u.uMacroTexInfo.value as Vector2).set(w > h ? 1 : 0, 0.5 / h);
      u.uMacroExtentKm.value = Math.max(64, p.macroExtentKm);
      (u.uObsCover.value as Vector3).set(p.obsCover[0], p.obsCover[1], p.obsCover[2]);
      u.uHalfKm.value = p.halfM / 1000;
      const az = (p.sunAzDeg * Math.PI) / 180;
      (u.uSunHoriz.value as Vector2).set(Math.sin(az), Math.cos(az));
      u.uTanEl.value = Math.tan((Math.max(-18, Math.min(60, p.sunAltDeg)) * Math.PI) / 180);
      (u.uLayerHKm.value as Vector3).set(p.layerKm[0], p.layerKm[1], p.layerKm[2]);
      (u.uTau.value as Vector3).set(p.tau[0], p.tau[1], p.tau[2]);
      const prevT = r.getRenderTarget();
      const prevAC = r.autoClear;
      r.autoClear = false;
      r.setRenderTarget(rt);
      r.render(scene, cam);
      r.setRenderTarget(prevT);
      r.autoClear = prevAC;
      rendered = true;
      return rt.texture;
    },
    dispose() {
      active = false; rendered = false;
      rt?.dispose(); quad?.geometry.dispose(); mat?.dispose();
      rt = null; quad = null; mat = null; scene = null; cam = null;
    },
  };
}
