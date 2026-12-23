/**
 * cloudData.ts — 자체 구름 층 모델(CloudLayer), 절차적 3D 구름 노이즈(NativeCloudShape, 144³),
 * 및 경량 구름 상태 객체(NativeCloudState) 모듈.
 * @takram/three-clouds 의 CloudsEffect/CloudLayer/CloudShape 를 완전 대체합니다.
 */
import {
  BufferAttribute,
  BufferGeometry,
  GLSL3,
  LinearFilter,
  Matrix4,
  Mesh,
  NoColorSpace,
  OrthographicCamera,
  RawShaderMaterial,
  RedFormat,
  RepeatWrapping,
  Scene,
  Sphere,
  Uniform,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  WebGL3DRenderTarget,
  type Data3DTexture,
  type DataTexture,
  type Texture,
  type WebGLRenderer,
} from 'three';

export const CLOUD_SHAPE_TEXTURE_SIZE = 144;
export const CLOUD_SHAPE_DETAIL_TEXTURE_SIZE = 32;
export const STBN_TEXTURE_WIDTH = 128;
export const STBN_TEXTURE_HEIGHT = 128;
export const STBN_TEXTURE_DEPTH = 64;

export interface CloudDensityProfile {
  expTerm: number;
  exponent: number;
  linearTerm: number;
  constantTerm: number;
}

export interface CloudLayerOptions {
  channel?: 'r' | 'g' | 'b' | 'a';
  altitude?: number;
  height?: number;
  densityScale?: number;
  shapeAmount?: number;
  shapeDetailAmount?: number;
  weatherExponent?: number;
  shapeAlteringBias?: number;
  coverageFilterWidth?: number;
  densityProfile?: Partial<CloudDensityProfile>;
  shadow?: boolean;
}

export class CloudLayer {
  channel: 'r' | 'g' | 'b' | 'a';
  altitude: number;
  height: number;
  densityScale: number;
  shapeAmount: number;
  shapeDetailAmount: number;
  weatherExponent: number;
  shapeAlteringBias: number;
  coverageFilterWidth: number;
  densityProfile: CloudDensityProfile;
  shadow: boolean;

  constructor(opts: CloudLayerOptions = {}) {
    this.channel = opts.channel ?? 'r';
    this.altitude = opts.altitude ?? 750;
    this.height = opts.height ?? 1000;
    this.densityScale = opts.densityScale ?? 0.2;
    this.shapeAmount = opts.shapeAmount ?? 1;
    this.shapeDetailAmount = opts.shapeDetailAmount ?? 0.2;
    this.weatherExponent = opts.weatherExponent ?? 1;
    this.shapeAlteringBias = opts.shapeAlteringBias ?? 0.35;
    this.coverageFilterWidth = opts.coverageFilterWidth ?? 0.6;
    this.densityProfile = {
      expTerm: opts.densityProfile?.expTerm ?? 0,
      exponent: opts.densityProfile?.exponent ?? 0,
      linearTerm: opts.densityProfile?.linearTerm ?? 0.75,
      constantTerm: opts.densityProfile?.constantTerm ?? 0.25,
    };
    this.shadow = opts.shadow ?? false;
  }
}

const SHAPE_VERT = /* glsl */ `
precision highp float;
in vec2 position;
out vec2 vUv;
void main() {
  vUv = position * 0.5 + 0.5;
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

/**
 * 144³ 이음매 없는(tileable) 3D Perlin-Worley 구름 형상 노이즈 셰이더.
 * 3D 주기 해시 기반 Perlin FBM + 다중 옥타브 역 Worley F1 을 결합해
 * 평균 ~0.7906, 표준편차 ~0.0785 범위로 정규화하여 customCloudPass 의 tShape 와 완벽히 호환됩니다.
 */
const SHAPE_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform float layer;
uniform int uWorleyCount;
out vec4 outColor;

// sin() 없는 순수 곱셈-덧셈 3D 해시: GPU 벤더(NVIDIA/AMD/Intel/Apple) 간 결과 일관성 +
// Windows ANGLE/D3D11 ALU 부하 대폭 절감.
vec3 hash33(vec3 p, float period) {
  p = mod(p, period);
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

float tileableValue3D(vec3 uvw, float period) {
  vec3 p = uvw * period;
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);

  float n000 = hash33(i + vec3(0.0, 0.0, 0.0), period).x;
  float n100 = hash33(i + vec3(1.0, 0.0, 0.0), period).x;
  float n010 = hash33(i + vec3(0.0, 1.0, 0.0), period).x;
  float n110 = hash33(i + vec3(1.0, 1.0, 0.0), period).x;
  float n001 = hash33(i + vec3(0.0, 0.0, 1.0), period).x;
  float n101 = hash33(i + vec3(1.0, 0.0, 1.0), period).x;
  float n011 = hash33(i + vec3(0.0, 1.0, 1.0), period).x;
  float n111 = hash33(i + vec3(1.0, 1.0, 1.0), period).x;

  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  float nxy0 = mix(nx00, nx10, u.y);
  float nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z);
}

float tileableWorley3D(vec3 uvw, float period) {
  vec3 p = uvw * period;
  vec3 i = floor(p);
  vec3 f = fract(p);
  float minD = 1.0;
  // uniform 상한(uWorleyCount=27)으로 Windows FXC 컴파일러의 3×27 정적 루프 언롤링 폭주를 방지합니다.
  for (int k = 0; k < 27; k++) {
    if (k >= uWorleyCount) break;
    int x = (k % 3) - 1;
    int y = ((k / 3) % 3) - 1;
    int z = (k / 9) - 1;
    vec3 g = vec3(float(x), float(y), float(z));
    vec3 o = hash33(i + g, period);
    vec3 diff = g + o - f;
    minD = min(minD, dot(diff, diff));
  }
  return 1.0 - clamp(sqrt(minD), 0.0, 1.0);
}

float remap01(float v, float lo, float hi) {
  return clamp((v - lo) / max(hi - lo, 1e-4), 0.0, 1.0);
}

void main() {
  vec3 uvw = vec3(vUv, layer);
  // 다중 옥타브 Perlin-style FBM
  float fbm =
    tileableValue3D(uvw, 4.0) * 0.50 +
    tileableValue3D(uvw, 8.0) * 0.25 +
    tileableValue3D(uvw, 16.0) * 0.15 +
    tileableValue3D(uvw, 32.0) * 0.10;

  // 다중 옥타브 Worley F1 (뭉게구름 덩어리 + 외곽 깎임)
  float w1 = tileableWorley3D(uvw, 4.0);
  float w2 = tileableWorley3D(uvw, 8.0);
  float w3 = tileableWorley3D(uvw, 16.0);
  float worleyFbm = w1 * 0.625 + w2 * 0.25 + w3 * 0.125;

  // Perlin-Worley 결합 후 구름 패스가 기대하는 분포(평균 0.7906, SD 0.0785)로 표준화합니다.
  // x 의 실측(144³ 전층): 평균 0.1868, SD 0.0488 — 예전 선형식(0.62 + 0.34x)은 평균 0.684 · SD 0.017 로 폭이 4.7배 좁고 낮아
  // 패스의 (shape - 0.7906) / 0.157 침식이 전 영역에서 음수가 되어 적운·권운이 통째로 지워졌습니다.
  float pw = remap01(fbm, 1.0 - worleyFbm * 0.65, 1.0);
  float x = pw * 0.62 + worleyFbm * 0.38;
  float combined = clamp(0.7906 + 0.0785 * (x - 0.1868) / 0.0488, 0.0, 1.0);
  outColor = vec4(combined, combined, combined, 1.0);
}
`;

/**
 * 자체 GPU 절차적 3D 구름 형상 노이즈 (144³).
 * prebakeProcedural3DSliced 및 saveNoise 와 호환되는 인터페이스를 제공합니다.
 */
export class NativeCloudShape {
  readonly size: number;
  readonly renderTarget: WebGL3DRenderTarget;
  readonly texture: Texture;
  readonly material: RawShaderMaterial;
  readonly mesh: Mesh;
  readonly scene: Scene;
  readonly camera: OrthographicCamera;
  needsRender = true;

  private readonly geo: BufferGeometry;

  constructor(size = CLOUD_SHAPE_TEXTURE_SIZE) {
    this.size = size;
    this.renderTarget = new WebGL3DRenderTarget(size, size, size, {
      format: RedFormat,
      type: UnsignedByteType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      wrapS: RepeatWrapping,
      wrapT: RepeatWrapping,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    this.renderTarget.texture.wrapR = RepeatWrapping;
    this.renderTarget.texture.colorSpace = NoColorSpace;
    this.texture = this.renderTarget.texture;

    this.geo = new BufferGeometry();
    this.geo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 3, -1, -1, 3]), 2));
    // 2차원 위치라 자동 계산은 NaN 경고를 내므로 무한 구로 고정
    this.geo.boundingSphere = new Sphere(new Vector3(), Infinity);
    this.material = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: SHAPE_VERT,
      fragmentShader: SHAPE_FRAG,
      uniforms: { layer: new Uniform(0), uWorleyCount: new Uniform(27) },
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new Mesh(this.geo, this.material);
    this.mesh.frustumCulled = false;
    this.scene = new Scene();
    this.scene.add(this.mesh);
    this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  render(renderer: WebGLRenderer): void {
    if (!this.needsRender) return;
    this.needsRender = false;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    for (let z = 0; z < this.size; z++) {
      this.material.uniforms.layer.value = z / this.size;
      renderer.setRenderTarget(this.renderTarget, z);
      renderer.render(this.scene, this.camera);
    }
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  dispose(): void {
    this.renderTarget.dispose();
    this.material.dispose();
    this.geo.dispose();
  }
}

export type CloudQualityPreset = 'low' | 'medium' | 'high';

/** 구름 패스 공용 uniform 기본값(키 목록이 곧 계약 — 타입 `CloudUniforms` 가 여기서 나옵니다). */
const makeCloudUniforms = () => ({
    terrainDistBuffer: { value: null },
    terrainDistOn: { value: 0 },
    weatherLodOn: { value: 0 },
    weatherLodBias: { value: 0 },
    weatherPixelAngle: { value: 0.003 },
    weatherTexelM: { value: 46.875 },
    cloudAirShadeC: { value: 0 },
    cloudSkyTC: { value: 1 },
    cloudHazeP: { value: new Vector2(0, 1) },
    cloudHazeL: { value: new Vector4(0, 1, 0.1, 1.5) },
    cloudHazeG: { value: new Vector4(1, 0, 0, 0) },
    cityUp: { value: new Vector3() },
    cityTex: { value: null },
    cityTexOn: { value: 0 },
    cityExtentM: { value: 120000 },
    cityShiftM: { value: new Vector2() },
    genusSunMaxM: { value: 40000 },
    genusOrigin: { value: new Vector3() },
    genusEast: { value: new Vector3(1, 0, 0) },
    genusNorth: { value: new Vector3(0, 1, 0) },
    genusTileM: { value: 24000 },
    genusPlanar: { value: 0 },
    genusOn: { value: new Vector4() },
    // legacy CloudsMaterial 기본값(1)과 같아야 합니다 — 구름 패스의 소광 단위(uExtUnit)가 여기서 나옵니다.
    scatteringCoefficient: { value: 1 },
    absorptionCoefficient: { value: 0 },
    shapeRepeat: { value: new Vector3(3e-4, 3e-4, 3e-4) },
    shapeOffset: { value: new Vector3() },
    noiseTile: { value: null },
    waveOn: { value: 0 },
    waveTex: { value: null },
    waveBox: { value: new Vector4(15000, 0, 1000, 0) },
    waveP: { value: new Vector4(0, 0, 3, 0) },
    waveDriftM: { value: new Vector2() },
    billowLanes: { value: new Vector4() },
    billowP: { value: new Vector4(400, 0.3, 0, 1) },
    cellAmp: { value: new Vector4() },
    cellLamKm: { value: new Vector4(1, 1, 1, 1) },
    cellDir: { value: new Vector4() },
    genusDriftU: { value: new Vector4() },
    genusDriftV: { value: new Vector4() },
    genusDriftKmU: { value: new Vector4() },
    genusDriftKmV: { value: new Vector4() },
    genusMacroDriftU: { value: new Vector4() },
    genusMacroDriftV: { value: new Vector4() },
    genusMacroMix: { value: 0 },
    genusMacroTexAB: { value: null },
    genusLife: { value: new Vector4() },
    genusLifeW: { value: 0 },
    genusCycle: { value: new Vector4() },
    genusCycleAmp: { value: new Vector4() },
    genusSheetOn: { value: 1 },
    genusLsAmt: { value: 0.45 },
    genusMode: { value: new Vector4() },
    genusBase: { value: new Vector4(0.15, 0.15, 0.15, 0.15) },
    genusTop: { value: new Vector4(1, 1, 1, 1) },
    genusEdge: { value: new Vector4(4, 4, 4, 4) },
    genusAO: { value: new Vector4(1, 1, 1, 1) },
    genusFloor: { value: new Vector4() },
    genusThin: { value: new Vector4() },
    genusTauVar: { value: new Vector4() },
    genusBeamTransmittance: { value: new Vector4(1, 1, 1, 1) },
    genusBeamTop: { value: new Vector4(1, 1, 1, 1) },
    genusThru: { value: new Vector4() },
    genusSunTopN: { value: 0 },
    genusSkyPhys: { value: 0 },
    genusDeckOn: { value: 0 },
    genusDeckW: { value: new Vector4() },
    genusDebugView: { value: 0 },
    genusErode: { value: new Vector4(0.45, 0.45, 0.45, 0.45) },
    genusCarve: { value: new Vector4() },
    genusWisp: { value: new Vector4() },
    genusGrain: { value: new Vector4(1, 1, 1, 1) },
    genusGrainDir: { value: new Vector4() },
    genusDiff3D: { value: 0 },
    edgePixelRad: { value: 0.003 },
    farSunTex: { value: null },
    farSunOn: { value: 0 },
    farOn: { value: 0 },
    farTex: { value: null },
    farExtentM: { value: 300000 },
    farLaneCh: { value: new Vector4(0, 1, 2, 2) },
    billowOn: { value: 0 },
    billowDir: { value: Array.from({ length: 36 }, () => new Vector4(1, 0, 0, 0)) },
    waveK: { value: Array.from({ length: 36 }, () => new Vector4()) },
    waveAmp: { value: [0, 0, 0] },
    edgeRough: { value: 0 },
    cloudAccum: { value: 1 },
    camMotion: { value: 0 },
    genusFlow: { value: new Vector4() },
    genusDensPow: { value: new Vector4() },
    genusTiltU: { value: new Vector4() },
    genusTiltV: { value: new Vector4() },
    genusTauRef: { value: new Vector4(4, 4, 4, 4) },
    genusMacroGradX: { value: new Vector4() },
    genusMacroGradY: { value: new Vector4() },
    genusUvOn: { value: 0 },
    genusTexelM: { value: 24000 / 512 },
    genusMacroOn: { value: 0 },
    genusMacroTexOn: { value: 0 },
    genusMacroExtentKm: { value: 768 },
    genusMacroLane: { value: new Matrix4() },
    genusMacroLutU: { value: Array.from({ length: 64 }, () => new Vector4()) },
    erodePixelAngle: { value: 0.1 },
    genusHalo: { value: new Vector4() },
    genusPowderW: { value: new Vector4(1, 1, 1, 1) },
    genusPhysOn: { value: 0 },
    genusSkel: { value: new Vector4() },
    genusBakeMode: { value: 0 },
    genusBakeOn: { value: 0 },
    genusBakeLane: { value: 0 },
    genusBakeGeom: { value: new Vector4() },
    genusBakeCfg: { value: new Vector4() },
});
/** 키는 고정, 값은 any(텍스처·벡터·수 섞임). 오타 키는 컴파일에서 막힙니다. */
export type CloudUniforms = { [K in keyof ReturnType<typeof makeCloudUniforms>]: { value: any } };

/**
 * 자체 볼륨 구름 파이프라인용 경량 상태 컨테이너.
 * 기존 Legacy CloudsEffect(GPU 패스·FBO·셰이더 패치 포함)를 완전히 대체하며,
 * GPU 비용 0으로 층 파라미터 · 품질 설정 · 공용 유니폼 저장소 역할만 수행합니다.
 */
export class NativeCloudState {
  cloudLayers: CloudLayer[] = [];
  sunDirection = new Vector3(0, 1, 0);
  worldToECEFMatrix = new Matrix4();
  localWeatherTexture: Texture | DataTexture | null = null;
  localWeatherRepeat = new Vector2(1, 1);
  shapeTexture: NativeCloudShape | Data3DTexture | Texture | null = null;
  shapeDetailTexture: Data3DTexture | Texture | null = null;
  turbulenceTexture: DataTexture | Texture | null = null;
  stbnTexture: Data3DTexture | Texture | null = null;
  readonly layerUniforms = { shadowTopHeight: new Uniform(0), shadowBottomHeight: new Uniform(0) };
  readonly events = { addEventListener(_type: string, _cb: () => void): void {} };
  resolutionScale = 0.5;
  temporalUpscale = true;
  skyLightScale = 1.0;
  groundBounceScale = 1.0;
  coverage = 0.2;
  lightShafts = false;
  scatterAnisotropy1 = 0.85;
  scatterAnisotropy2 = -0.32;
  scatterAnisotropyMix = 0.28;

  private _qualityPreset: CloudQualityPreset = 'low';

  readonly clouds = {
    maxIterationCount: 200,
    minStepSize: 50,
    maxRayDistance: 100000,
    maxIterationCountToSun: 6,
    minSecondaryStepSize: 100,
    secondaryStepScale: 2,
    accurateSunSkyLight: false,
  };

  readonly shadow = {
    maxFar: 100000,
    temporalPass: true,
  };

  /**
   * 기존 volumetricSceneWeather/Scene/Setup 이 공유 상태를 기록하는 평범한 유니폼 사전.
   * GPU 셰이더 컴파일이나 FBO 생성 없이 customCloudPass 에 값을 전달합니다.
   */
  readonly uniforms: CloudUniforms = makeCloudUniforms();

  /** 기존 코드의 `clouds.cloudsPass.currentMaterial.uniforms` 접근 호환용 경량 뷰. */
  readonly cloudsPass = {
    currentMaterial: { uniforms: this.uniforms, fragmentShader: '', vertexShader: '', needsUpdate: false },
    resolveMaterial: { uniforms: this.uniforms, fragmentShader: '', vertexShader: '', needsUpdate: false },
    setSize(_w: number, _h: number): void {},
    update(): void {},
  };
  readonly shadowPass = {
    currentMaterial: { uniforms: this.uniforms, fragmentShader: '', vertexShader: '', needsUpdate: false },
    resolveMaterial: { uniforms: this.uniforms, fragmentShader: '', vertexShader: '', needsUpdate: false },
    setSize(_w: number, _h: number, _d?: number): void {},
    update(): void {},
  };
  setSize(_w: number, _h: number): void {}

  get qualityPreset(): CloudQualityPreset {
    return this._qualityPreset;
  }

  set qualityPreset(q: CloudQualityPreset) {
    this._qualityPreset = q;
    if (q === 'low') {
      this.clouds.maxIterationCount = 200;
      this.clouds.minStepSize = 50;
      this.clouds.maxRayDistance = 100000;
      this.clouds.accurateSunSkyLight = false;
      this.lightShafts = false;
    } else if (q === 'medium') {
      this.clouds.maxIterationCount = 300;
      this.clouds.minStepSize = 50;
      this.clouds.maxRayDistance = 150000;
      this.clouds.accurateSunSkyLight = false;
      this.lightShafts = false;
    } else {
      this.clouds.maxIterationCount = 400;
      this.clouds.minStepSize = 40;
      this.clouds.maxRayDistance = 200000;
      this.clouds.accurateSunSkyLight = true;
      this.lightShafts = true;
    }
  }

  dispose(): void {
    this.cloudLayers.length = 0;
  }
}
