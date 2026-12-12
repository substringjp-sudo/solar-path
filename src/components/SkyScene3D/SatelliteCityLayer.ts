/**
 * SatelliteCityLayer.ts — 위성 브릿지의 도시 높이 격자(cityHeightRaster)를 시점 따라 받아 GPU 텍스처로 올리고, 미세 슬롯 셰이더에 창 위치를 알려 준다.
 * 줌 10 이상(땅이 가까울 때)에서만 켠다. 창(약 7.7 km) 가운데 두 타일 밖으로 시점이 나가면 새로 받는다.
 */
import * as THREE from 'three';
import { CITY_PX, CITY_TILES, CITY_Z, buildCityRaster, cityTileFrac, cityWindowOrigin } from '../../utils/buildings/cityHeightRaster';
import { REGIONAL_BLOCK_SIDE } from '../../utils/terrain/regionalReliefMesh';
import type { TerrainSlot } from './SatelliteBridgeSlotPool';

const CITY_MIN_ZOOM = 10;

export class SatelliteCityLayer {
  public readonly tex: THREE.DataTexture;
  private win: { x: number; y: number } | null = null;
  private loading = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor() {
    this.tex = new THREE.DataTexture(new Uint8Array(CITY_PX * CITY_PX * 4), CITY_PX, CITY_PX, THREE.RGBAFormat);
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.magFilter = THREE.LinearFilter;
    this.tex.wrapS = THREE.ClampToEdgeWrapping;
    this.tex.wrapT = THREE.ClampToEdgeWrapping;
    this.tex.generateMipmaps = false;
    this.tex.flipY = false;
  }

  /** 시점이 창 가운데 안이 아니면 새 창을 받고, 슬롯 셰이더에 창 위치를 반영한다. */
  public sync(lat: number, lon: number, fineZoom: number, slots: TerrainSlot[], onChanged: () => void): void {
    this.apply(slots, fineZoom);
    if (this.disposed || this.loading || fineZoom < CITY_MIN_ZOOM) return;
    const f = cityTileFrac(lat, lon);
    const m = CITY_TILES / 2 - 1;
    if (this.win && f.x >= this.win.x + m && f.x <= this.win.x + m + 2 && f.y >= this.win.y + m && f.y <= this.win.y + m + 2) return;
    // 손을 움직이는 동안에는 받지 않고, 0.7 초 멈춘 뒤 한 번만 받는다(JS 스레드를 지형 불러오기에 양보).
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.load(lat, lon, fineZoom, slots, onChanged); }, 700);
  }

  private load(lat: number, lon: number, fineZoom: number, slots: TerrainSlot[], onChanged: () => void): void {
    if (this.disposed || this.loading) return;
    const o = cityWindowOrigin(lat, lon);
    this.loading = true;
    void buildCityRaster(o.winX, o.winY, lat).then((r) => {
      this.loading = false;
      if (this.disposed || !r) return;
      (this.tex.image.data as Uint8Array).set(r.rgba);
      this.tex.needsUpdate = true;
      this.win = { x: r.winX, y: r.winY };
      this.apply(slots, fineZoom);
      onChanged();
    }).catch(() => { this.loading = false; });
  }

  private apply(slots: TerrainSlot[], _fineZoom: number): void {
    for (const s of slots) {
      const b = s.block;
      const u = s.mat.uniforms;
      u.uCityTex.value = this.tex;
      if (!b || !this.win || b.zoom < CITY_MIN_ZOOM || b.zoom > CITY_Z) { u.uCityOn.value = 0; continue; }
      const scale = Math.pow(2, CITY_Z - b.zoom);
      u.uCityWin.value.set(
        (this.win.x / scale - b.originTileX) / REGIONAL_BLOCK_SIDE,
        (this.win.y / scale - b.originTileY) / REGIONAL_BLOCK_SIDE,
        CITY_TILES / scale / REGIONAL_BLOCK_SIDE,
      );
      u.uCityOn.value = 1;
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.tex.dispose();
  }
}
