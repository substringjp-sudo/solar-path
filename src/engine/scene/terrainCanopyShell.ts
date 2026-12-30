/** terrainCanopyShell.ts — 숲 덮개 메시 셋(화면 · 거리 판 · 빛 판)과 그 자료. 셰이더는 `terrainCanopyShellGlsl.ts`. */
import * as THREE from 'three';
import { buildCanopyCover, COVER_SIZE, crownTile, CROWN_TILE_SIZE } from '../../utils/terrain/canopyField';
import { NATURE_SIZE } from '../../utils/terrain/landcoverTiles';
import { PAVE_SDF_HALF_PX, type UrbanMaskResult } from '../../utils/buildings/mvtTiles';
import { LAYER_TERRAIN_DIST, LAYER_TERRAIN_LIT } from './SceneComposer';
import { CANOPY_FAR_M, CANOPY_NEAR_M, CANOPY_SHELL_FRAG, CANOPY_SHELL_VERT } from './terrainCanopyShellGlsl';
import { terrainDefines } from './terrainLook';
import { pushVisibleSectors } from '../../utils/terrain/viewCells';
import { drawVisibleRanges } from './viewCulling';

export interface CanopyShell {
  mesh: THREE.Mesh; distMesh: THREE.Mesh; litMesh: THREE.Mesh;
  /** 숲 지도를 새로 굽습니다(나눠 구움). 다 되면 onReady — 화면을 다시 그려야 보입니다. */
  setMask: (mask: UrbanMaskResult | null, onReady?: () => void) => void;
  follow: (camera: THREE.Camera, visible: boolean) => void;
  dispose: () => void;
}

/** 덮개가 닿는 고리 [처음, 끝) — 격자 정점은 고리 → 살 차례. */
function shellRings(grid: THREE.BufferGeometry, spokes: number): [number, number] {
  const pos = grid.getAttribute('position'), dist = (ring: number) => Math.hypot(pos.getX(ring * spokes), pos.getZ(ring * spokes));
  let a = 0, b = grid.index!.count / (spokes * 6);
  while (a < b && dist(a) < CANOPY_NEAR_M * 0.5) a++;
  while (b > a && dist(b - 1) > CANOPY_FAR_M) b--;
  return [a, b];
}

export function createCanopyShell(grid: THREE.BufferGeometry, spokes: number, terrainUniforms: Record<string, THREE.IUniform>): CanopyShell {
  const geometry = new THREE.BufferGeometry(), [r0, r1] = shellRings(grid, spokes);
  geometry.setAttribute('position', grid.getAttribute('position'));
  geometry.setIndex(grid.index);
  geometry.boundingSphere = grid.boundingSphere;
  const crownTex = new THREE.DataTexture(new Uint8Array(CROWN_TILE_SIZE * CROWN_TILE_SIZE * 4), CROWN_TILE_SIZE, CROWN_TILE_SIZE, THREE.RGBAFormat);
  crownTex.wrapS = crownTex.wrapT = THREE.RepeatWrapping;
  crownTex.magFilter = THREE.LinearFilter;
  crownTex.minFilter = THREE.LinearMipmapLinearFilter;
  crownTex.generateMipmaps = true;
  let crownReady = false, job = 0;
  let coverTex: THREE.DataTexture | null = null;
  const pixRad = { value: 0.0015 };
  const uniforms = { ...terrainUniforms, uCrownTex: { value: crownTex }, uCanopyCoverTex: { value: null as THREE.Texture | null }, uCanopyPixRad: pixRad };

  const make = (name: string, defines: Record<string, number>): THREE.Mesh => {
    const m = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      uniforms: {}, vertexShader: CANOPY_SHELL_VERT, fragmentShader: CANOPY_SHELL_FRAG, side: THREE.DoubleSide,
      transparent: false, blending: THREE.NoBlending, defines: { ...terrainDefines(), ...defines },
    }));
    (m.material as THREE.ShaderMaterial).uniforms = uniforms;
    (m.material as THREE.ShaderMaterial).name = `terrainField:${name}`;
    m.name = name;
    m.frustumCulled = false;
    m.visible = false;
    return m;
  };
  const mesh = make('canopyShell', { CANOPY_STEPS: 28 });
  const distMesh = make('canopyShellDist', { TERRAIN_DIST_OUT: 1, CANOPY_STEPS: 20 });
  const litMesh = make('canopyShellLit', { TERRAIN_LIT_OUT: 1, CANOPY_STEPS: 28 });
  distMesh.layers.set(LAYER_TERRAIN_DIST);
  litMesh.layers.set(LAYER_TERRAIN_LIT);
  const all = [mesh, distMesh, litMesh];
  const size = new THREE.Vector2();
  for (const m of all) {
    drawVisibleRanges(m, (w, out) => pushVisibleSectors(grid.index!.count, spokes, r0, r1, w, out));
    const pick = m.onBeforeRender;
    m.onBeforeRender = (r, s, cam, ...rest) => {
      pick.call(m, r, s, cam, ...rest);
      const t = r.getRenderTarget();
      const h = t ? t.height : r.getDrawingBufferSize(size).y;
      pixRad.value = 2 / Math.max(1, h * (cam as THREE.PerspectiveCamera).projectionMatrix.elements[5]);
    };
  }

  return {
    mesh, distMesh, litMesh,
    setMask: (mask, onReady) => {
      const mine = ++job;   // 굽는 사이에 자리가 바뀌거나 치워지면 버림
      coverTex?.dispose();
      coverTex = uniforms.uCanopyCoverTex.value = null;
      if (!mask) return;
      void (async () => {
        const data = await buildCanopyCover(mask, NATURE_SIZE, PAVE_SDF_HALF_PX);
        if (!data || mine !== job) return;
        const crown = await crownTile();
        if (mine !== job) return;
        if (!crownReady) {
          crownTex.image.data = crown;
          crownTex.needsUpdate = crownReady = true;
        }
        coverTex = new THREE.DataTexture(data, COVER_SIZE, COVER_SIZE * 2, THREE.RedFormat);
        coverTex.magFilter = coverTex.minFilter = THREE.LinearFilter;
        coverTex.needsUpdate = true;
        uniforms.uCanopyCoverTex.value = coverTex;
        onReady?.();
      })();
    },
    follow: (camera, visible) => {
      for (const m of all) { m.position.copy(camera.position); m.visible = visible && coverTex !== null; }
    },
    dispose: () => {
      job++;
      geometry.dispose(); crownTex.dispose(); coverTex?.dispose();
      for (const m of all) (m.material as THREE.Material).dispose();
    },
  };
}
