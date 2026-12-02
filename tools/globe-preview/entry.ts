/**
 * 지구본(EarthGlobeGL) 미리보기 — 앱과 같은 셰이더 · 지형 · 육지 마스크를 브라우저에서 그려 우주 사진과 견줌(2026-12-02).
 * ?w=&h=&lon=&lat=&slat=&slon=&r=  (r: 반지름 px, 화면 가운데에 lon/lat 이 오도록 d3 정사영 회전)
 */
import * as THREE from 'three';
import { EARTH_FRAG, EARTH_VERT, getBaseDemSync, getEarthTerrainGeometry, getLandMaskSync, loadEarthAlbedoTexture, loadEarthBathyTexture, loadEarthCloudClimTexture, loadEarthLandSdfTexture, cloudMonthOf, sunEarthOf, createAtmosphereShell, updateAtmosphereShell, loadEarthElevTexture, GLOBE_VERT_EXAG } from '../../src/components/IsolineMap/EarthGlobeGL';

const Q = new URLSearchParams(location.search);
const W = +(Q.get('w') ?? 600), H = +(Q.get('h') ?? 600);
const lon = +(Q.get('lon') ?? 0), lat = +(Q.get('lat') ?? 0);
const sLat = +(Q.get('slat') ?? 0), sLon = +(Q.get('slon') ?? 0);
const R = +(Q.get('r') ?? Math.min(W, H) * 0.45);
// 지구 중심을 화면 가운데에서 옮김(화소, y 아래로 +) — 지평선 근처를 크게 볼 때.
const OX = +(Q.get('ox') ?? 0), OY = +(Q.get('oy') ?? 0);
const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
document.body.style.margin = '0'; document.body.style.background = '#000'; document.body.appendChild(canvas);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(1); renderer.setSize(W, H, false); renderer.setClearColor(0x000000, 1);
const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, 0.1, Math.max(100, R * 8));
camera.position.set(0, 0, Math.max(10, R * 4));
const r0 = -lon, r1 = -lat, r2 = 0, RAD = Math.PI / 180;
const camDirOf = (latDeg: number, lonDeg: number) => {
  const dLon = (lonDeg + r0) * RAD, sl = latDeg * RAD, cLat = -r1 * RAD;
  const sx = Math.cos(sl) * Math.sin(dLon);
  const sy0 = Math.cos(cLat) * Math.sin(sl) - Math.sin(cLat) * Math.cos(sl) * Math.cos(dLon);
  const sz = Math.sin(cLat) * Math.sin(sl) + Math.cos(cLat) * Math.cos(sl) * Math.cos(dLon);
  return [sx, sy0, sz] as const;
};
const dem = getBaseDemSync()!, lm = getLandMaskSync();
const mat = new THREE.ShaderMaterial({
  vertexShader: EARTH_VERT, fragmentShader: EARTH_FRAG, transparent: true, depthTest: true, depthWrite: true,
  uniforms: {
    uMorph: { value: 1 }, uSizePx: { value: new THREE.Vector2(W, H) }, uCenterPx: { value: new THREE.Vector2(W / 2 + OX, H / 2 + OY) },
    uRadiusPx: { value: R }, uRotateDeg: { value: new THREE.Vector3(r0, r1, r2) },
    uSunDir: { value: new THREE.Vector3(...camDirOf(sLat, sLon)).normalize() },
    uDemTex: { value: null }, uDemValid: { value: 0 }, uLandTex: { value: null }, uLandValid: { value: 0 },
    uNightTex: { value: null }, uNightValid: { value: 0 }, uOpacity: { value: 1 },
    uSunDeclDeg: { value: sLat }, uTimeHours: { value: +(Q.get('t') ?? 10) }, uAtmos: { value: +(Q.get('atmos') ?? 1) }, uExposure: { value: +(Q.get('exp') ?? 1.4) }, uAlbedoTex: { value: null }, uAlbedoValid: { value: 0 }, uBathyTex: { value: null }, uBathyValid: { value: 0 }, uCloudClimTex: { value: null }, uCloudClimValid: { value: 0 }, uCloudMonth: { value: cloudMonthOf(new Date(Q.get('date') ?? '2026-06-15T00:00:00Z')) }, uSunEarth: { value: sunEarthOf(sLat, sLon) }, uEarthToCam: { value: new THREE.Matrix3() }, uWindTex: { value: null }, uWindValid: { value: 0 }, uCloudsOn: { value: +(Q.get('clouds') ?? 1) }, uCloudLess: { value: +(Q.get('less') ?? 0.6) }, uLod: { value: +(Q.get('lod') ?? 0) }, uMoonValid: { value: Q.get('mlat') != null ? 1 : 0 }, uMoonLit: { value: +(Q.get('mlit') ?? 0.5) }, uMoonEarth: { value: sunEarthOf(+(Q.get('mlat') ?? 0), +(Q.get('mlon') ?? 0)) }, uMoonDir: { value: new THREE.Vector3(...camDirOf(+(Q.get('mlat') ?? 0), +(Q.get('mlon') ?? 0))).normalize() }, uAuroraKp: { value: +(Q.get('kp') ?? 3) }, uAuroraOn: { value: 1 }, uElevTex: { value: null }, uElevValid: { value: 0 }, uVertExag: { value: +(Q.get('exag') ?? GLOBE_VERT_EXAG) },
  },
});
const mk = (d: { w: number; h: number; rgba: Uint8Array }, nearest: boolean) => {
  const t = new THREE.DataTexture(d.rgba, d.w, d.h, THREE.RGBAFormat);
  t.colorSpace = THREE.NoColorSpace; t.minFilter = t.magFilter = nearest ? THREE.NearestFilter : THREE.LinearFilter;
  t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping; t.needsUpdate = true; return t;
};
mat.uniforms.uDemTex.value = mk(dem, true); mat.uniforms.uDemValid.value = 1;
if (lm) { mat.uniforms.uLandTex.value = mk(lm, false); mat.uniforms.uLandValid.value = 1; }
const mesh = new THREE.Mesh(getEarthTerrainGeometry(dem, lm), mat);
mesh.position.set(OX, -OY, 0); mesh.scale.setScalar(R); mesh.rotation.order = 'ZXY'; mesh.rotation.set(-r1 * RAD, r0 * RAD, r2 * RAD);
scene.add(mesh);
mesh.updateMatrixWorld();
(mat.uniforms.uEarthToCam.value as THREE.Matrix3).setFromMatrix4(new THREE.Matrix4().extractRotation(mesh.matrixWorld));
if (Q.get('shell') !== '0') {
  const shell = createAtmosphereShell();
  scene.add(shell.mesh);
  updateAtmosphereShell(shell, { x: OX, y: -OY, z: -Math.max(10, R * 2), radius: R, sunCam: mat.uniforms.uSunDir.value as THREE.Vector3, opacity: 1, exposure: mat.uniforms.uExposure.value as number, morph: 1 });
}
(async () => {
  if (Q.get('albedo') !== '0') {
    const t = await loadEarthAlbedoTexture(new Date(Q.get('date') ?? '2026-06-15T00:00:00Z'));
    if (t) { mat.uniforms.uAlbedoTex.value = t; mat.uniforms.uAlbedoValid.value = 1; }
  }
  if (Q.get('elev') !== '0') {
    const t = await loadEarthElevTexture();
    if (t) { mat.uniforms.uElevTex.value = t; mat.uniforms.uElevValid.value = 1; }
  }
  if (Q.get('clim') !== '0') {
    const t = await loadEarthCloudClimTexture();
    if (t) { mat.uniforms.uCloudClimTex.value = t; mat.uniforms.uCloudClimValid.value = 1; }
  }
  if (Q.get('bathy') !== '0') {
    const t = await loadEarthBathyTexture();
    if (t) { mat.uniforms.uBathyTex.value = t; mat.uniforms.uBathyValid.value = 1; }
  }
  if (Q.get('sdf') !== '0') {
    const t = await loadEarthLandSdfTexture();
    if (t) { mat.uniforms.uLandTex.value = t; mat.uniforms.uLandValid.value = 1; }
  }
  renderer.render(scene, camera);
  document.title = 'READY';
})();
