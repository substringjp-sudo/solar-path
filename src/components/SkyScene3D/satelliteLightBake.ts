/**
 * satelliteLightBake.ts — 위성 브릿지 지형 조명 미리 굽기(2026-12-13).
 *
 * 지형 그림자(해 쪽 18걸음) · 골짜기 어둠 · 볼록함은 해 방향 · 고도 · 세로 과장에만 달려 있어 프레임마다 다시 구할 필요가 없다.
 * 슬롯마다 512² 조명 텍스처(R = 해 빛 0..1, G = 골짜기 어둠, B = 볼록함(cavity)/1.2)에 한 번 구워 두고, 지형 셰이더는 한 번 읽기만 한다.
 * 다시 굽는 때: 메시(고도) 교체 · 해 방향 변화 · 세로 과장 4% 이상 변화. 폰 GPU 가 발열로 느려져도 한 프레임 비용이 크게 늘지 않게 하는 것이 목적
 * (2026-12-13 Adreno GPU 행 → 앱 강제 종료).
 */
import * as THREE from 'three';
/** 굽기에 필요한 슬롯 부분(SatelliteBridgeSlotPool 의 TerrainSlot 과 같은 모양 — 순환 import 를 피하려고 따로 적음). */
export interface BakeSlot { mat: THREE.ShaderMaterial; lightTarget: THREE.WebGLRenderTarget; meshVer: number; block: unknown; }

/** 지형 셰이더와 굽기 셰이더가 같이 쓰는 함수(유니폼은 쓰는 쪽에서 선언). */
export const TERRAIN_LIGHT_GLSL = /* glsl */ `
float sampleDemElevM(vec2 uv) {
  if (uHiValid > 0.5) {
    vec2 hg = texture2D(uHiElevTex, uv).rg;
    return (hg.r * 255.0 + hg.g) * (9000.0 / 256.0);
  }
  vec2 rg = texture2D(uElevTex, uv).rg;
  return (rg.r * 255.0 + rg.g) * (9000.0 / 256.0);
}

float computeTerrainShadow(vec2 uv, float baseElevM, vec3 L) {
  if (uElevValid < 0.5 || L.y <= 0.015) return 0.0;
  vec2 horiz = vec2(L.x, L.z);
  float hLen = length(horiz);
  if (hLen < 0.005) return 1.0;

  vec2 uvDir = horiz / hLen;
  float slopeMPerUv = (L.y / hLen) * (uSpanKm * 1000.0) / max(0.5, uVertExag);
  float maxRayUv = clamp((3800.0 / max(150.0, slopeMPerUv)), 0.015, 0.16);

  float occ = 0.0;
  float startElev = max(0.0, baseElevM);
  for (int i = 1; i <= 18; i++) {
    float f = float(i) / 18.0;
    float dUv = maxRayUv * (f * f * 0.75 + f * 0.25);
    vec2 sUv = uv + uvDir * dUv;
    if (sUv.x < 0.0 || sUv.x > 1.0 || sUv.y < 0.0 || sUv.y > 1.0) break;
    float h = sampleDemElevM(sUv);
    float rayH = startElev + slopeMPerUv * dUv;
    float excess = h - rayH;
    if (excess > 0.0) {
      float penumbra = clamp(excess / max(45.0, dUv * slopeMPerUv * 0.45), 0.0, 1.0);
      occ = max(occ, penumbra);
      if (occ > 0.96) break;
    }
  }
  return 1.0 - occ;
}

void terrainOcclusion(vec2 vUv, float h0, float texStep, out float valleyAO, out float cavity) {
    // 골짜기 · 능선 구분(하늘이 얼마나 열려 있나): 두 반경(≈1 · 3 km 급)에서 주변 고도가 중심보다 얼마나 높은지.
    // 정오처럼 해가 높아 음영 대비가 약할 때도 산의 형태(능선 밝게 · 골짜기 어둡게)가 읽히게 한다.
    float r1 = (uHiValid > 0.5 ? 4.0 : 1.0) * texStep;
    float r2 = (uHiValid > 0.5 ? 13.0 : 3.0) * texStep;
    float d1M = r1 * uSpanKm * 1000.0;
    float d2M = r2 * uSpanKm * 1000.0;
    float s1 = sampleDemElevM(clamp(vUv + vec2(r1, 0.0), 0.0, 1.0));
    float s2 = sampleDemElevM(clamp(vUv + vec2(-r1, 0.0), 0.0, 1.0));
    float s3 = sampleDemElevM(clamp(vUv + vec2(0.0, r1), 0.0, 1.0));
    float s4 = sampleDemElevM(clamp(vUv + vec2(0.0, -r1), 0.0, 1.0));
    float q1 = sampleDemElevM(clamp(vUv + vec2(r2, r2) * 0.7071, 0.0, 1.0));
    float q2 = sampleDemElevM(clamp(vUv + vec2(-r2, r2) * 0.7071, 0.0, 1.0));
    float q3 = sampleDemElevM(clamp(vUv + vec2(r2, -r2) * 0.7071, 0.0, 1.0));
    float q4 = sampleDemElevM(clamp(vUv + vec2(-r2, -r2) * 0.7071, 0.0, 1.0));
    float exg = max(1.0, uVertExag);
    float occ = (clamp((s1 - h0) / d1M * exg * 1.8, 0.0, 1.0) + clamp((s2 - h0) / d1M * exg * 1.8, 0.0, 1.0)
               + clamp((s3 - h0) / d1M * exg * 1.8, 0.0, 1.0) + clamp((s4 - h0) / d1M * exg * 1.8, 0.0, 1.0)
               + clamp((q1 - h0) / d2M * exg * 1.8, 0.0, 1.0) + clamp((q2 - h0) / d2M * exg * 1.8, 0.0, 1.0)
               + clamp((q3 - h0) / d2M * exg * 1.8, 0.0, 1.0) + clamp((q4 - h0) / d2M * exg * 1.8, 0.0, 1.0)) * 0.125;
    float convex = (clamp((h0 - s1) / d1M * exg * 1.8, 0.0, 1.0) + clamp((h0 - s2) / d1M * exg * 1.8, 0.0, 1.0)
                  + clamp((h0 - s3) / d1M * exg * 1.8, 0.0, 1.0) + clamp((h0 - s4) / d1M * exg * 1.8, 0.0, 1.0)) * 0.25;
    valleyAO = clamp(1.0 - 0.62 * occ, 0.32, 1.0);
    cavity = clamp(1.0 - 0.50 * occ + 0.22 * convex, 0.45, 1.18);
}
`;

const BAKE_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy * 2.0, 0.0, 1.0); }
`;

const BAKE_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uElevTex;
uniform float uElevValid;
uniform sampler2D uHiElevTex;
uniform float uHiValid;
uniform float uVertExag;
uniform float uSpanKm;
uniform vec3 uSunDir;
varying vec2 vUv;
${TERRAIN_LIGHT_GLSL}
void main() {
  float h0 = sampleDemElevM(vUv);
  float texStep = 1.0 / (uHiValid > 0.5 ? 896.0 : 159.0);
  float valleyAO = 1.0, cavity = 1.0;
  if (uElevValid > 0.5) terrainOcclusion(vUv, h0, texStep, valleyAO, cavity);
  float lit = computeTerrainShadow(vUv, h0, normalize(uSunDir));
  gl_FragColor = vec4(lit, valleyAO, cavity / 1.2, 1.0);
}
`;

interface BakeState { ver: number; sun: THREE.Vector3; exag: number; mat: THREE.ShaderMaterial; }

export class LightBaker {
  private states = new WeakMap<BakeSlot, BakeState>();
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1));
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);

  constructor() { this.quad.frustumCulled = false; this.scene.add(this.quad); }

  /** 바뀐 슬롯만 다시 굽는다. 하나라도 구웠으면 true. */
  bakeIfNeeded(renderer: THREE.WebGLRenderer, slots: BakeSlot[]): boolean {
    let did = false;
    for (const slot of slots) {
      const u = slot.mat.uniforms;
      if (!slot.block || u.uElevValid.value < 0.5) continue;
      let st = this.states.get(slot);
      if (!st) {
        const mat = new THREE.ShaderMaterial({
          vertexShader: BAKE_VERT, fragmentShader: BAKE_FRAG, depthTest: false, depthWrite: false,
          uniforms: { uElevTex: u.uElevTex, uElevValid: u.uElevValid, uHiElevTex: u.uHiElevTex, uHiValid: u.uHiValid, uVertExag: u.uVertExag, uSpanKm: u.uSpanKm, uSunDir: u.uSunDir },
        });
        st = { ver: -1, sun: new THREE.Vector3(), exag: 0, mat };
        this.states.set(slot, st);
      }
      const sun = u.uSunDir.value as THREE.Vector3;
      const exag = u.uVertExag.value as number;
      if (st.ver === slot.meshVer && st.sun.distanceToSquared(sun) < 1e-6 && Math.abs(exag / Math.max(1e-3, st.exag) - 1) < 0.04) continue;
      this.quad.material = st.mat;
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(slot.lightTarget);
      renderer.render(this.scene, this.cam);
      renderer.setRenderTarget(prev);
      st.ver = slot.meshVer; st.sun.copy(sun); st.exag = exag;
      u.uLightValid.value = 1;
      did = true;
    }
    return did;
  }

  dispose(): void { this.quad.geometry.dispose(); }
}
