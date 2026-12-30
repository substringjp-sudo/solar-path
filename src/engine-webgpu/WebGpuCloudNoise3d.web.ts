/**
 * WebGpuCloudNoise3d.web.ts — 구름 레이마치용 128³ 타일 가능 3D 노이즈 텍스처 GPU 1회 베이크.
 *
 * 기존 `volumetricClouds.wgsl.ts`는 저층 구름 표본마다 4옥타브 `fbm3` + `noise3`(해시 40회),
 * 채우기 덱 표본마다 `waveNoise`(해시 최대 24회)를 절차 계산했습니다.
 * 시작 시 1회 컴퓨트 셰이더로 `128×128×128 rgba8unorm`(8 MB, <4 ms) 3D 텍스처를 구워
 * 나이퀴스트 뭉개짐 없이 4옥타브 세부 적운 윤곽을 유지하면서 런타임 삼선형 읽기 1회로 대체합니다.
 *
 * - R 채널: 4옥타브 타일 가능 fbm3 × 0.78 + 세부 노이즈 × 0.22 (주기 = 8.0 → UV = samplePos * 0.125)
 * - G 채널: 단일 옥타브 타일 가능 value noise3 (주기 = 16.0 → UV = p * 0.5, 기존 noise3(p * 8.0) 정합)
 */
import { createComputePipelineAsyncSafe } from './webgpuPipelineAsync.web';
import {
  GPU_TEXTURE_USAGE,
  type MinimalGPUDevice,
  type MinimalGPUTexture,
} from './webgpuTypes';

const NOISE_3D_SIZE = 128;

const BAKE_CLOUD_NOISE_3D_WGSL = /* wgsl */ `
@group(0) @binding(0) var outTex: texture_storage_3d<rgba8unorm, write>;

fn periodicHash31(ip: vec3<i32>, per: i32) -> f32 {
  let m = vec3<f32>(
    f32(((ip.x % per) + per) % per),
    f32(((ip.y % per) + per) % per),
    f32(((ip.z % per) + per) % per),
  );
  var q = fract(m * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn periodicNoise3(uvw: vec3<f32>, per: i32) -> f32 {
  let p = uvw * f32(per);
  let i = vec3<i32>(floor(p));
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let n000 = periodicHash31(i + vec3<i32>(0, 0, 0), per);
  let n100 = periodicHash31(i + vec3<i32>(1, 0, 0), per);
  let n010 = periodicHash31(i + vec3<i32>(0, 1, 0), per);
  let n110 = periodicHash31(i + vec3<i32>(1, 1, 0), per);
  let n001 = periodicHash31(i + vec3<i32>(0, 0, 1), per);
  let n101 = periodicHash31(i + vec3<i32>(1, 0, 1), per);
  let n011 = periodicHash31(i + vec3<i32>(0, 1, 1), per);
  let n111 = periodicHash31(i + vec3<i32>(1, 1, 1), per);
  let nx00 = mix(n000, n100, u.x);
  let nx10 = mix(n010, n110, u.x);
  let nx01 = mix(n001, n101, u.x);
  let nx11 = mix(n011, n111, u.x);
  let nxy0 = mix(nx00, nx10, u.y);
  let nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z);
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= ${NOISE_3D_SIZE}u || id.y >= ${NOISE_3D_SIZE}u || id.z >= ${NOISE_3D_SIZE}u) {
    return;
  }
  let uvw = (vec3<f32>(id) + vec3<f32>(0.5)) / ${NOISE_3D_SIZE}.0;

  // R: 기존 fbm3(samplePos) * 0.78 + noise3(samplePos * 3.1 + off) * 0.22 와 동일한 스펙트럼/평균(≈0.48)
  let o0 = periodicNoise3(uvw, 8);
  let o1 = periodicNoise3(uvw + vec3<f32>(0.17, 0.31, 0.53), 16);
  let o2 = periodicNoise3(uvw + vec3<f32>(0.43, 0.11, 0.79), 32);
  let o3 = periodicNoise3(uvw + vec3<f32>(0.67, 0.59, 0.23), 64);
  let fbm = o0 * 0.52 + o1 * 0.2496 + o2 * 0.1198 + o3 * 0.0575;
  let detail = periodicNoise3(uvw + vec3<f32>(0.525, 0.7375, 0.0875), 48);
  let shaped = clamp(fbm * 0.78 + detail * 0.22, 0.0, 1.0);

  // G: 기존 waveNoise(p) = noise3(p * 8.0) 정합 (주기 16 → UV = p * 0.5)
  let wave = periodicNoise3(uvw + vec3<f32>(0.13, 0.29, 0.47), 16);

  textureStore(outTex, vec3<i32>(id), vec4<f32>(shaped, wave, 0.0, 1.0));
}
`;

export interface CloudNoise3dResources {
  tex: MinimalGPUTexture;
  view: unknown;
  sampler: unknown;
  isReady: () => boolean;
}

export function createCloudNoise3d(device: MinimalGPUDevice): CloudNoise3dResources {
  const tex = device.createTexture({
    label: 'ForeScape.CloudShape3D',
    size: [NOISE_3D_SIZE, NOISE_3D_SIZE, NOISE_3D_SIZE],
    dimension: '3d',
    format: 'rgba8unorm',
    usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.STORAGE_BINDING,
  });
  const view = tex.createView();
  const sampler = device.createSampler({
    label: 'ForeScape.CloudShape3DSampler',
    addressModeU: 'repeat',
    addressModeV: 'repeat',
    addressModeW: 'repeat',
    magFilter: 'linear',
    minFilter: 'linear',
  });

  const mod = device.createShaderModule({
    label: 'ForeScape.BakeCloudNoise3DWGSL',
    code: BAKE_CLOUD_NOISE_3D_WGSL,
  });
  let baked = false;
  void createComputePipelineAsyncSafe(device, {
    label: 'ForeScape.BakeCloudNoise3DPipeline',
    layout: 'auto',
    compute: { module: mod, entryPoint: 'main' },
  }).then((pipeRaw) => {
    const pipe = pipeRaw as { getBindGroupLayout: (index: number) => unknown };
    const bg = device.createBindGroup({
      label: 'ForeScape.BakeCloudNoise3DBG',
      layout: pipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: view }],
    });
    const enc = device.createCommandEncoder({ label: 'ForeScape.BakeCloudNoise3DEncoder' });
    const pass = enc.beginComputePass();
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bg);
    const wg = NOISE_3D_SIZE / 4;
    pass.dispatchWorkgroups(wg, wg, wg);
    pass.end();
    device.queue.submit([enc.finish()]);
    baked = true;
  }).catch((err) => {
    console.warn('[WebGpuCloudNoise3d] 3D 노이즈 베이크 실패:', err);
  });

  return { tex, view, sampler, isReady: () => baked };
}
